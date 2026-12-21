// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * @fileoverview Open-source 5-endpoint HTTP/SSE bridge for Three-Live Studio.
 *
 * Implements the POST + GET SSE split:
 *   - GET  /health
 *   - GET  /project
 *   - POST /project/files
 *   - POST /project/patches      -> appends accepted Tier 1 patch to src/patches.js
 *   - POST /edit                 -> 202 { editId, streamUrl }
 *   - GET  /edit/:id/stream      -> SSE stream (replays buffered events)
 *   - GET  /edit/:id             -> JSON job snapshot
 *   - POST /versions/:id/restore -> restores snapshotted version
 *   - GET  /files/*              -> serves project files (?download=1 supported)
 *   - GET  /versions/:id/model.glb
 *
 * Optional static bundle serving via `serveStatic` for same-origin hosting.
 */

import {spawn} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BRIDGE_VERSION = '0.2.0';
const PATCHES_REL_PATH = 'src/patches.js';
const SNAP_PATCHES_FILE = 'patches.json';
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MiB
const MAX_JSON_BYTES = 140 * 1024 * 1024; // base64 headroom for 100 MiB uploads
const MAX_LOG_LINE_LEN = 1200;
const MAX_JOB_HISTORY = 32;
const IGNORED_DIRS = new Set(['.git', '.studio', 'node_modules', '.aether']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.usdz': 'model/vnd.usdz+zip',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.pb': 'application/octet-stream',
  '.dict': 'application/octet-stream',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.hdr': 'application/octet-stream',
  '.exr': 'application/octet-stream',
};

function mimeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

/**
 * Resolves `relPath` strictly inside `rootDir`. Rejects `..`, null bytes,
 * absolute paths, and symlink escapes.
 */
export function safeResolve(rootDir, relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.includes('\0')) {
    throw new HttpError(400, 'Invalid path');
  }
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized === '.') {
    throw new HttpError(400, 'Invalid path');
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new HttpError(400, 'Path traversal is not allowed');
    }
  }
  const rootReal = fs.existsSync(rootDir) ? fs.realpathSync(rootDir) : path.resolve(rootDir);
  const candidate = path.resolve(rootReal, ...segments);
  if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {
    throw new HttpError(403, 'Path escapes root directory');
  }
  if (fs.existsSync(candidate)) {
    const real = fs.realpathSync(candidate);
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
      throw new HttpError(403, 'Symlink escapes root directory');
    }
    return real;
  }
  // Check nearest existing ancestor for symlink escape.
  let ancestor = path.dirname(candidate);
  while (ancestor && ancestor !== rootReal && !fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  if (ancestor && fs.existsSync(ancestor)) {
    const realAncestor = fs.realpathSync(ancestor);
    if (realAncestor !== rootReal && !realAncestor.startsWith(rootReal + path.sep)) {
      throw new HttpError(403, 'Parent symlink escapes root directory');
    }
  }
  return candidate;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sha256File(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function fileMtimeMs(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function fileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

/**
 * Reads only the JSON header chunk of a GLB file to extract generic metadata
 * (`meshCount`, `triCount`, `hasSolar`, `solar`, `hasBookmarks`, `bookmarkNames`).
 */
export function inspectGlbMetadata(glbPath) {
  const empty = {
    meshCount: 0,
    triCount: 0,
    hasSolar: false,
    solar: null,
    hasBookmarks: false,
    bookmarkNames: [],
    layerNames: [],
    cameraOptions: null,
  };
  if (!glbPath || !fs.existsSync(glbPath)) return empty;
  let fd;
  try {
    fd = fs.openSync(glbPath, 'r');
    const header = Buffer.alloc(20);
    if (fs.readSync(fd, header, 0, 20, 0) < 20) return empty;
    const magic = header.readUInt32LE(0);
    const chunkLen = header.readUInt32LE(12);
    const chunkType = header.readUInt32LE(16);
    // 'glTF' = 0x46546C67, 'JSON' = 0x4E4F534A
    if (magic !== 0x46546c67 || chunkType !== 0x4e4f534a || chunkLen === 0 || chunkLen > 32 * 1024 * 1024) {
      return empty;
    }
    const jsonBuf = Buffer.alloc(chunkLen);
    if (fs.readSync(fd, jsonBuf, 0, chunkLen, 20) < chunkLen) return empty;
    const gltf = JSON.parse(jsonBuf.toString('utf8'));
    const scenes = Array.isArray(gltf.scenes) ? gltf.scenes : [];
    const activeScene = scenes[Number.isInteger(gltf.scene) ? gltf.scene : 0] || scenes[0] || {};
    const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
    const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
    let triCount = 0;
    for (const m of meshes) {
      for (const p of Array.isArray(m?.primitives) ? m.primitives : []) {
        if (Number.isInteger(p?.indices) && accessors[p.indices]) {
          triCount += Math.floor((accessors[p.indices].count || 0) / 3);
        } else if (Number.isInteger(p?.attributes?.POSITION) && accessors[p.attributes.POSITION]) {
          triCount += Math.floor((accessors[p.attributes.POSITION].count || 0) / 3);
        }
      }
    }
    const solarRaw =
      activeScene?.extras?.xr?.solar ||
      gltf?.asset?.extras?.xr?.solar ||
      null;
    const hasSolar = Boolean(
      solarRaw && typeof solarRaw === 'object' && typeof solarRaw.latitude === 'number' && Number.isFinite(solarRaw.latitude),
    );
    const bookmarkNames = [];
    const seen = new Set();
    for (const list of [activeScene?.extras?.bookmarks, gltf?.asset?.extras?.bookmarks]) {
      if (!Array.isArray(list)) continue;
      for (const bm of list) {
        const name = typeof bm?.name === 'string' ? bm.name.trim() : '';
        if (name && !seen.has(name)) {
          seen.add(name);
          bookmarkNames.push(name);
        }
      }
    }
    const layerNames = [];
    const layerSeen = new Set();
    for (const nd of Array.isArray(gltf.nodes) ? gltf.nodes : []) {
      const ex = nd && nd.extras;
      const lay = (ex && typeof ex.layer === 'string' && ex.layer.trim()) ||
        (ex && ex.xr && typeof ex.xr.layer === 'string' && ex.xr.layer.trim()) ||
        '';
      if (lay && !layerSeen.has(lay)) {
        layerSeen.add(lay);
        layerNames.push(lay);
      }
    }
    const rawCamOpts =
      activeScene?.extras?.threeLive?.cameraOptions ||
      gltf?.asset?.extras?.threeLive?.cameraOptions ||
      null;
    const cameraOptions = rawCamOpts && typeof rawCamOpts === 'object' ? rawCamOpts : null;
    return {
      meshCount: meshes.length,
      triCount,
      hasSolar,
      solar: hasSolar ? solarRaw : null,
      hasBookmarks: bookmarkNames.length > 0,
      bookmarkNames,
      layerNames,
      cameraOptions,
    };
  } catch {
    return empty;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function resolveRunner(options = {}) {
  const runner = (options.runner || (options.agentCmd ? 'custom' : 'none')).toLowerCase();
  if (runner === 'none') {
    return {id: 'none', label: null, command: null, args: [], shell: false};
  }
  if (runner === 'claude-code' || runner === 'claude') {
    return {
      id: 'claude-code',
      label: 'Claude Code',
      command: 'claude',
      args: ['-p', '--permission-mode', 'acceptEdits'],
      shell: false,
    };
  }
  if (runner === 'gemini-cli' || runner === 'gemini') {
    return {
      id: 'gemini-cli',
      label: 'Gemini CLI',
      command: 'gemini',
      args: ['--yolo', '-p', '-'],
      shell: false,
    };
  }
  if (runner === 'codex') {
    return {
      id: 'codex',
      label: 'Codex CLI',
      command: 'codex',
      args: ['exec', '--full-auto', '-'],
      shell: false,
    };
  }
  if (runner === 'custom') {
    if (!options.agentCmd || !String(options.agentCmd).trim()) {
      throw new Error('--runner custom requires --agent-cmd');
    }
    return {
      id: 'custom',
      label: options.agentLabel || 'Custom Agent',
      command: String(options.agentCmd),
      args: [],
      shell: true,
    };
  }
  throw new Error(`Unsupported runner "${options.runner}". Expected none, claude-code, gemini-cli, codex, or custom.`);
}

function findThreeLiveCli(explicit) {
  if (explicit) return explicit;
  if (process.env.THREE_LIVE_CLI_BIN && fs.existsSync(process.env.THREE_LIVE_CLI_BIN)) {
    return process.env.THREE_LIVE_CLI_BIN;
  }
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const candidates = [
    path.join(repoRoot, 'target', 'release', 'three-live-cli'),
    path.join(repoRoot, 'compiler', 'target', 'release', 'three-live-cli'),
    path.join(repoRoot, 'target', 'debug', 'three-live-cli'),
    path.join(repoRoot, 'bin', 'three-live-cli.js'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'three-live-cli';
}

function classifyFile(relPosix) {
  const ext = path.extname(relPosix).toLowerCase();
  if (ext === '.glb' || ext === '.gltf' || ext === '.usdz') return 'model';
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.ts') return 'source';
  if (ext === '.pdf' || ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.svg') {
    return 'reference';
  }
  return 'other';
}

function listProjectFiles(projectDir, maxDepth = 5, maxFiles = 500) {
  const out = [];
  function walk(dir, depth) {
    if (depth > maxDepth || out.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, {withFileTypes: true});
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (out.length >= maxFiles) break;
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        walk(path.join(dir, ent.name), depth + 1);
      } else if (ent.isFile()) {
        if (ent.name.startsWith('.studio-composed-')) continue;
        const full = path.join(dir, ent.name);
        let st;
        try {
          st = fs.statSync(full);
        } catch {
          continue;
        }
        const rel = toPosix(path.relative(projectDir, full));
        out.push({
          path: rel,
          name: ent.name,
          kind: classifyFile(rel),
          bytes: st.size,
          url: '/files/' + rel.split('/').map(encodeURIComponent).join('/'),
          updatedAt: st.mtime.toISOString(),
        });
      }
    }
  }
  walk(projectDir, 0);
  return out;
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, {recursive: true});
  for (const ent of fs.readdirSync(src, {withFileTypes: true})) {
    if (IGNORED_DIRS.has(ent.name)) continue;
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (ent.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function hashTree(dir) {
  if (!fs.existsSync(dir)) return '';
  const hash = crypto.createHash('sha256');
  function walk(d) {
    const entries = fs.readdirSync(d, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (IGNORED_DIRS.has(ent.name)) continue;
      const full = path.join(d, ent.name);
      const rel = toPosix(path.relative(dir, full));
      if (ent.isDirectory()) {
        hash.update('D:' + rel + '\n');
        walk(full);
      } else if (ent.isFile()) {
        if (ent.name.startsWith('.studio-composed-')) continue;
        hash.update('F:' + rel + '\n');
        hash.update(fs.readFileSync(full));
        hash.update('\n');
      }
    }
  }
  walk(dir);
  return hash.digest('hex');
}

function autoDetectEntry(projectDir) {
  const preferred = ['scene.js', 'main.js', 'src/main.js', 'src/scene.js', 'index.js'];
  for (const rel of preferred) {
    if (fs.existsSync(path.join(projectDir, rel))) return rel;
  }
  const files = listProjectFiles(projectDir, 2, 200).filter((f) => f.path.endsWith('.js'));
  return files.length ? files[0].path : null;
}

function autoDetectModel(projectDir) {
  const preferred = ['model.glb', 'scene.glb', 'build/model.glb', 'build/scene.glb'];
  for (const rel of preferred) {
    if (fs.existsSync(path.join(projectDir, rel))) return rel;
  }
  const files = listProjectFiles(projectDir, 2, 200).filter((f) => f.path.endsWith('.glb'));
  return files.length ? files[0].path : null;
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new HttpError(413, 'Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function formatSseData(payload) {
  // Embed the event in `dynamic_state.__studioSseEvent` so AetherUX's
  // `Aether.subscribe()` (Web + Android + iOS + Flutter) receives every frame
  // via `onStateDelta` alongside plain `EventSource` / `curl` clients.
  // Avoids `event: layout_update` and array `patch` keys so Aether SSE does not
  // treat frames as page reloads or RFC 6902 state patches.
  const envelope = {
    ...payload,
    dynamic_state: {
      __studioSseEvent: JSON.stringify(payload),
    },
  };
  return `data: ${JSON.stringify(envelope)}\n\n`;
}

function runProcess(command, args, opts) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      shell: Boolean(opts.shell),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let outBuf = '';
    let errBuf = '';
    const flushLines = (buf, stream) => {
      const parts = buf.split(/\r?\n/);
      const rest = parts.pop() || '';
      for (const line of parts) {
        const trimmed = line.slice(0, MAX_LOG_LINE_LEN);
        if (trimmed && opts.onLine) opts.onLine(trimmed, stream);
      }
      return rest;
    };
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      outBuf = flushLines(outBuf + text, 'stdout');
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderr += text;
      errBuf = flushLines(errBuf + text, 'stderr');
    });
    child.stdin.on('error', () => {
      // Ignore EPIPE when a fast-exiting child closes stdin before write finishes.
    });
    if (opts.stdin !== undefined && opts.stdin !== null) {
      child.stdin.write(opts.stdin);
    }
    child.stdin.end();
    child.on('error', (err) => {
      resolve({code: 1, stdout, stderr: stderr + '\n' + err.message, error: err});
    });
    child.on('close', (code) => {
      if (outBuf.trim() && opts.onLine) opts.onLine(outBuf.trim().slice(0, MAX_LOG_LINE_LEN), 'stdout');
      if (errBuf.trim() && opts.onLine) opts.onLine(errBuf.trim().slice(0, MAX_LOG_LINE_LEN), 'stderr');
      resolve({code: code ?? 1, stdout, stderr});
    });
  });
}

const TIER2_CUES =
  /\b(move|shift|slide|reposition|relocate|resize|scale\s+whole|rescale|reshape|restructure|refactor|rewrite|rebuild|regenerate|redesign|re-?layout|layout|multi-?file|from\s+pdf|from\s+image|from\s+plan|floor\s*plan|entire|whole\s+scene|all\s+rooms|all\s+walls|rotate\s+the\s+building|import|animation|animate|keyframes|interactivity|wireframe|elevation|section)\b/i;
const TIER1_REMOVE_CUES = /\b(remove|delete|hide|erase|strip|drop|clear)\b/i;
const TIER1_ADD_CUES = /\b(add|place|put|insert|spawn|set\s+down)\b/i;
const TIER1_REPLACE_CUES =
  /\b(replace|swap|recolor|repaint|paint|tint|change\s+color|make\s+.{1,40}\s+(red|blue|green|white|black|gray|grey|brown|yellow|orange|purple|pink|gold|silver|brass|copper|bronze|chrome|steel|wood|oak|walnut|concrete|asphalt|brick|marble|stone|glass|matte|glossy|darker|lighter|brighter))\b/i;

/**
 * Classifies an edit request into Tier 1 (fast sub-node patch via `edits.ts`)
 * or Tier 2 (full script edit / rebuild).
 */
export function classifyEditTier({prompt = '', selection = [], mode = 'auto', hasSource = true} = {}) {
  const normMode = String(mode || 'auto').toLowerCase();
  if (normMode === 'fast' || normMode === 'patch' || normMode === 'tier1') return 'tier1';
  if (normMode === 'full' || normMode === 'tier2') return 'tier2';
  if (!hasSource) return 'tier1';
  const text = String(prompt || '').trim();
  if (!text) return 'tier2';
  const hasSel = Array.isArray(selection) && selection.length > 0;
  if (TIER2_CUES.test(text)) return 'tier2';
  if (hasSel && TIER1_REMOVE_CUES.test(text)) return 'tier1';
  if (hasSel && TIER1_REPLACE_CUES.test(text)) return 'tier1';
  if (TIER1_ADD_CUES.test(text) && text.length <= 200) return 'tier1';
  return 'tier2';
}

function normalizePatchTargets(patch) {
  const raw = Array.isArray(patch?.targets) && patch.targets.length
    ? patch.targets
    : patch?.target !== undefined && patch?.target !== null
      ? (Array.isArray(patch.target) ? patch.target : [patch.target])
      : [];
  return raw.map((t) => String(t || '').trim()).filter(Boolean);
}

/**
 * Renders a self-contained, human-readable JS patch block for `src/patches.js`
 * so accepted Tier 1 sub-node edits stay in sync with Tier 2 full rebuilds.
 */
export function renderPatchSnippet(patch) {
  const op = String(patch?.op || '').trim().toLowerCase();
  if (op !== 'remove' && op !== 'append' && op !== 'replace') {
    throw new HttpError(400, `Unsupported patch op "${patch?.op}". Expected remove, append, or replace.`);
  }
  const targets = normalizePatchTargets(patch);
  if ((op === 'remove' || op === 'replace') && targets.length === 0) {
    throw new HttpError(400, `Patch op "${op}" requires target or targets`);
  }
  const code = typeof patch?.code === 'string' ? patch.code.trim() : '';
  if ((op === 'append' || op === 'replace') && !code) {
    throw new HttpError(400, `Patch op "${op}" requires code`);
  }
  const id = String(patch?.id || `patch_${crypto.randomBytes(4).toString('hex')}`).replace(/[^A-Za-z0-9_-]/g, '_');
  const summary = String(patch?.summary || `${op}${targets.length ? ' ' + targets.join(', ') : ''}`)
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 140);
  const parentName = typeof patch?.parent === 'string' && patch.parent.trim() ? patch.parent.trim() : null;
  const preserveTransform = patch?.preserveTransform !== false;
  const preserveTargetName = patch?.preserveTargetName !== false;
  const transform = patch?.transform && typeof patch.transform === 'object' ? patch.transform : null;

  const lines = [
    `// --- studio-patch: ${id} (${op}) ${summary} ---`,
    '(function(THREE, scene) {',
  ];
  if (op === 'remove') {
    lines.push(`  const __targets = ${JSON.stringify(targets)};`);
    lines.push('  for (const __name of __targets) {');
    lines.push('    let __obj = scene.getObjectByName(__name);');
    lines.push('    while (__obj && __obj.parent) {');
    lines.push('      __obj.parent.remove(__obj);');
    lines.push('      __obj = scene.getObjectByName(__name);');
    lines.push('    }');
    lines.push('  }');
  } else {
    if (op === 'replace') {
      lines.push(`  const __targets = ${JSON.stringify(targets)};`);
      lines.push('  let __savedParent = scene;');
      lines.push('  let __savedPos = null, __savedQuat = null, __savedScale = null;');
      lines.push('  for (const __name of __targets) {');
      lines.push('    let __obj = scene.getObjectByName(__name);');
      lines.push('    if (__obj && !__savedPos) {');
      lines.push('      if (__obj.parent) __savedParent = __obj.parent;');
      lines.push('      __savedPos = __obj.position.clone();');
      lines.push('      __savedQuat = __obj.quaternion.clone();');
      lines.push('      __savedScale = __obj.scale.clone();');
      lines.push('    }');
      lines.push('    while (__obj && __obj.parent) {');
      lines.push('      __obj.parent.remove(__obj);');
      lines.push('      __obj = scene.getObjectByName(__name);');
      lines.push('    }');
      lines.push('  }');
    }
    lines.push('  const __before = new Set(scene.children.slice());');
    lines.push('  (function() {');
    for (const ln of code.split(/\r?\n/)) {
      lines.push('    ' + ln);
    }
    lines.push('  })();');
    lines.push('  const __added = scene.children.filter((__c) => !__before.has(__c));');
    if (op === 'replace') {
      lines.push(`  const __preserveTransform = ${JSON.stringify(preserveTransform)};`);
      lines.push(`  const __preserveName = ${JSON.stringify(preserveTargetName)};`);
      lines.push('  for (let __i = 0; __i < __added.length; __i++) {');
      lines.push('    const __node = __added[__i];');
      lines.push('    if (__preserveName && __targets.length === 1 && __added.length === 1 && !__node.name) {');
      lines.push('      __node.name = __targets[0];');
      lines.push('    }');
      lines.push('    if (__preserveTransform && __savedPos) {');
      lines.push('      __node.position.copy(__savedPos);');
      lines.push('      __node.quaternion.copy(__savedQuat);');
      lines.push('      __node.scale.copy(__savedScale);');
      lines.push('    }');
      lines.push('    if (__savedParent && __savedParent !== scene) {');
      lines.push('      scene.remove(__node);');
      lines.push('      __savedParent.add(__node);');
      lines.push('    }');
      lines.push('  }');
    } else if (parentName || transform) {
      lines.push(`  const __parent = ${parentName ? `scene.getObjectByName(${JSON.stringify(parentName)}) || scene` : 'scene'};`);
      lines.push(`  const __xf = ${JSON.stringify(transform)};`);
      lines.push('  for (const __node of __added) {');
      lines.push('    if (__xf) {');
      lines.push('      if (Array.isArray(__xf.translation) && __xf.translation.length === 3) __node.position.set(__xf.translation[0], __xf.translation[1], __xf.translation[2]);');
      lines.push('      if (Array.isArray(__xf.rotation) && __xf.rotation.length === 4) __node.quaternion.set(__xf.rotation[0], __xf.rotation[1], __xf.rotation[2], __xf.rotation[3]);');
      lines.push('      if (Array.isArray(__xf.scale) && __xf.scale.length === 3) __node.scale.set(__xf.scale[0], __xf.scale[1], __xf.scale[2]);');
      lines.push('      if (Array.isArray(__xf.matrix) && __xf.matrix.length === 16 && typeof THREE.Matrix4 === "function") {');
      lines.push('        const __m = new THREE.Matrix4().fromArray(__xf.matrix);');
      lines.push('        __m.decompose(__node.position, __node.quaternion, __node.scale);');
      lines.push('      }');
      lines.push('    }');
      lines.push('    if (__parent !== scene) {');
      lines.push('      scene.remove(__node);');
      lines.push('      __parent.add(__node);');
      lines.push('    }');
      lines.push('  }');
    }
  }
  lines.push('})(THREE, scene);');
  lines.push(`// --- /studio-patch: ${id} ---`);
  return {id, op, summary, snippet: lines.join('\n') + '\n'};
}

function buildAgentPrompt(editReq, ctx) {
  const lines = [
    'Edit the Three-Live 3D scene in the current project directory.',
    '',
    `Request: ${editReq.prompt}`,
  ];
  if (Array.isArray(editReq.selection) && editReq.selection.length > 0) {
    lines.push('');
    lines.push('Selected target meshes:');
    for (const sel of editReq.selection) {
      const name = typeof sel === 'string' ? sel : sel?.mesh || sel?.name || 'unknown';
      const coords =
        sel && typeof sel.hitX === 'number'
          ? ` at (${sel.hitX.toFixed(3)}, ${sel.hitY.toFixed(3)}, ${sel.hitZ.toFixed(3)})`
          : '';
      lines.push(`- ${name}${coords}`);
    }
  } else if (editReq.hitPoint && typeof editReq.hitPoint.x === 'number') {
    lines.push(
      `Hit point: (${editReq.hitPoint.x.toFixed(3)}, ${editReq.hitPoint.y.toFixed(3)}, ${editReq.hitPoint.z.toFixed(3)})`,
    );
  }
  if (editReq.camera) {
    const c = editReq.camera;
    const parts = [];
    if (c.navigation) parts.push(`mode=${c.navigation}`);
    if (c.orbit) parts.push(`orbit=${c.orbit}`);
    if (c.target) parts.push(`target=${c.target}`);
    if (c.bookmark) parts.push(`bookmark=${c.bookmark}`);
    if (parts.length) lines.push(`Camera: ${parts.join(', ')}`);
  }
  if (ctx.entryFile) lines.push(`Entry script: ${ctx.entryFile}`);
  if (ctx.modelFile) lines.push(`Compiled model: ${ctx.modelFile}`);
  if (ctx.references.length) {
    lines.push(`Reference files: ${ctx.references.join(', ')}`);
  }
  if (ctx.hasPatches) {
    lines.push(`Applied fast patches: ${PATCHES_REL_PATH} (preserve these or fold them cleanly into the main scene source).`);
  }
  if (editReq.mode && editReq.mode !== 'auto') {
    lines.push(`Requested edit mode: ${editReq.mode}`);
  }
  lines.push('');
  if (ctx.tier === 'tier1' && ctx.patchOutFile) {
    lines.push(
      `Fast sub-node patch mode (tier1) is enabled. If this edit only adds a standalone object/prop, removes selected mesh(es), or replaces a selected mesh without changing the surrounding structure, write a single JSON patch object to ${ctx.patchOutFile} (and do NOT modify ${ctx.entryFile || 'project source files'}) so Studio applies it live without recompiling the full model:`,
    );
    lines.push('- Append: {"op":"append","code":"...plain Three.js using THREE and scene; call scene.add(...)...","summary":"short summary"} (optional "parent", "transform":{"translation":[x,y,z],"scale":[1,1,1]})');
    lines.push('- Remove: {"op":"remove","target":"MeshName","summary":"short summary"} (or "targets":["A","B"])');
    lines.push('- Replace: {"op":"replace","target":"MeshName","preserveTransform":true,"preserveTargetName":true,"code":"...plain Three.js...","summary":"short summary"}');
    lines.push('Patch code rules: use only globals THREE and scene; meters (+Y up); no imports, renderer, DOM, network, or timers. You may read the entry script for coordinates/materials, then write only the patch JSON file.');
    lines.push('If the edit genuinely requires modifying existing structural geometry across the main scene, skip the patch file and edit the project source files in place instead (the bridge will rebuild the GLB automatically).');
  } else {
    lines.push('Modify only the necessary project source files in place. The bridge will rebuild the GLB automatically after you finish unless you already updated it.');
  }
  return lines.join('\n');
}

export function createBridgeServer(rawOptions = {}) {
  const projectDir = path.resolve(rawOptions.projectDir || process.cwd());
  fs.mkdirSync(projectDir, {recursive: true});

  // Load optional generic project config (`studio.json` or `--config <path>`).
  let fileConfig = {};
  const configPath = rawOptions.config
    ? path.resolve(rawOptions.config)
    : path.join(projectDir, 'studio.json');
  if (fs.existsSync(configPath) && fs.statSync(configPath).isFile()) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (parsed && typeof parsed === 'object') fileConfig = parsed;
    } catch {
      // Ignore malformed studio.json so the bridge still starts cleanly.
    }
  }

  const runner = resolveRunner(rawOptions);
  const cliBin = findThreeLiveCli(rawOptions.cliBin);
  const buildCmd = rawOptions.buildCmd || fileConfig.buildCmd || null;
  const checkCmd = rawOptions.checkCmd || fileConfig.checkCmd || null;
  const serveStatic = rawOptions.serveStatic ? path.resolve(rawOptions.serveStatic) : null;
  const corsOrigin = rawOptions.corsOrigin || null;
  const engine = rawOptions.engine || 'node';
  const limitsProfile = rawOptions.limitsProfile || 'studio';
  const proceduralTextures = rawOptions.proceduralTextures || 'defer';
  const compress = rawOptions.compress || 'none';
  const batchStatic = rawOptions.batchStatic || 'off';
  const assetDir = rawOptions.assetDir ? path.resolve(rawOptions.assetDir) : null;
  const configExports = Array.isArray(fileConfig.exports) ? fileConfig.exports : [];
  const extraExports = [...configExports, ...(Array.isArray(rawOptions.exports) ? rawOptions.exports : [])];
  const title = rawOptions.title || fileConfig.title || path.basename(projectDir);
  const subtitle = rawOptions.subtitle !== undefined ? rawOptions.subtitle : (fileConfig.subtitle || '');
  const configCamera = fileConfig.camera && typeof fileConfig.camera === 'object' ? fileConfig.camera : {};
  const cliCamera = {
    orbit: rawOptions.cameraOrbit,
    target: rawOptions.cameraTarget,
    fieldOfView: rawOptions.fieldOfView,
    minOrbit: rawOptions.minCameraOrbit,
    maxOrbit: rawOptions.maxCameraOrbit,
  };
  const viewerConfig = fileConfig.viewer && typeof fileConfig.viewer === 'object' ? fileConfig.viewer : {};

  let entryFile = rawOptions.entry
    ? toPosix(rawOptions.entry)
    : fileConfig.entry
      ? toPosix(fileConfig.entry)
      : autoDetectEntry(projectDir);
  let modelFile = rawOptions.model
    ? toPosix(rawOptions.model)
    : fileConfig.model
      ? toPosix(fileConfig.model)
      : autoDetectModel(projectDir);
  let latestChecks = null;

  const studioDir = path.join(projectDir, '.studio');
  const versionsDir = path.join(studioDir, 'versions');
  const manifestPath = path.join(studioDir, 'manifest.json');
  fs.mkdirSync(versionsDir, {recursive: true});

  let manifest = {nextId: 1, activeVersionId: null, versions: []};
  if (fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (parsed && Array.isArray(parsed.versions)) {
        manifest = parsed;
      }
    } catch {
      // Ignore corrupt manifest and start fresh.
    }
  }

  function saveManifest() {
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  }

  function sanitizePatchPayload(patch) {
    if (!patch || typeof patch !== 'object') return null;
    const op = String(patch.op || '').trim().toLowerCase();
    if (op !== 'remove' && op !== 'append' && op !== 'replace') return null;
    const out = {op};
    if (typeof patch.target === 'string' && patch.target) out.target = patch.target;
    if (Array.isArray(patch.targets) && patch.targets.length) {
      out.targets = patch.targets.map(String).filter(Boolean);
    }
    if (typeof patch.parent === 'string' && patch.parent) out.parent = patch.parent;
    if (typeof patch.code === 'string' && patch.code) out.code = patch.code;
    if (typeof patch.replacementTarget === 'string' && patch.replacementTarget) {
      out.replacementTarget = patch.replacementTarget;
    }
    if (typeof patch.copyMaterialFrom === 'string' && patch.copyMaterialFrom) {
      out.copyMaterialFrom = patch.copyMaterialFrom;
    }
    if (typeof patch.preserveTransform === 'boolean') out.preserveTransform = patch.preserveTransform;
    if (typeof patch.preserveTargetName === 'boolean') out.preserveTargetName = patch.preserveTargetName;
    if (patch.transform && typeof patch.transform === 'object') out.transform = patch.transform;
    if (typeof patch.summary === 'string' && patch.summary) out.summary = patch.summary;
    return out;
  }

  function resolveRecordModelVersionId(record) {
    if (!record) return null;
    if (record.hasModel) return record.id;
    return record.modelVersionId || null;
  }

  function readPendingPatches(record) {
    if (!record || !record.hasPendingPatches) return [];
    const p = path.join(versionsDir, record.id, SNAP_PATCHES_FILE);
    if (!fs.existsSync(p)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function createSnapshot(summary, opts = {}) {
    const copyModel = opts.copyModel !== false;
    const id = `v${manifest.nextId++}`;
    const snapDir = path.join(versionsDir, id);
    fs.mkdirSync(snapDir, {recursive: true});
    const record = {
      id,
      label: id,
      createdAt: new Date().toISOString(),
      summary: summary || 'Snapshot',
      entryFile,
      modelFile,
      hasModel: false,
      modelVersionId: copyModel ? null : opts.modelVersionId || null,
      hasSrcDir: false,
      hasPendingPatches: false,
    };
    if (entryFile) {
      const absEntry = path.join(projectDir, entryFile);
      if (fs.existsSync(absEntry)) {
        const dest = path.join(snapDir, 'entry', entryFile);
        fs.mkdirSync(path.dirname(dest), {recursive: true});
        fs.copyFileSync(absEntry, dest);
      }
    }
    const srcDir = path.join(projectDir, 'src');
    if (fs.existsSync(srcDir) && fs.statSync(srcDir).isDirectory()) {
      copyDirRecursive(srcDir, path.join(snapDir, 'src'));
      record.hasSrcDir = true;
    }
    if (Array.isArray(opts.pendingPatches) && opts.pendingPatches.length > 0) {
      fs.writeFileSync(
        path.join(snapDir, SNAP_PATCHES_FILE),
        JSON.stringify(opts.pendingPatches, null, 2) + '\n',
        'utf8',
      );
      record.hasPendingPatches = true;
    }
    if (copyModel && modelFile) {
      const absModel = path.join(projectDir, modelFile);
      if (fs.existsSync(absModel)) {
        fs.copyFileSync(absModel, path.join(snapDir, 'model.glb'));
        record.hasModel = true;
      }
    }
    manifest.versions.push(record);
    manifest.activeVersionId = id;
    saveManifest();
    return record;
  }

  function ensureBaselineSnapshot() {
    if (manifest.versions.length === 0 && (entryFile || modelFile)) {
      createSnapshot('Initial version');
    }
  }

  function restoreSnapshot(versionId) {
    const record = manifest.versions.find((v) => v.id === versionId);
    if (!record) throw new HttpError(404, `Unknown version "${versionId}"`);
    const snapDir = path.join(versionsDir, record.id);
    if (!fs.existsSync(snapDir)) {
      throw new HttpError(404, `Snapshot files for "${versionId}" are missing`);
    }
    if (record.hasSrcDir) {
      const snapSrc = path.join(snapDir, 'src');
      const liveSrc = path.join(projectDir, 'src');
      if (fs.existsSync(liveSrc)) fs.rmSync(liveSrc, {recursive: true, force: true});
      copyDirRecursive(snapSrc, liveSrc);
    } else {
      const livePatches = path.join(projectDir, PATCHES_REL_PATH);
      if (fs.existsSync(livePatches)) {
        fs.unlinkSync(livePatches);
        const liveSrc = path.dirname(livePatches);
        try {
          if (fs.readdirSync(liveSrc).length === 0) fs.rmdirSync(liveSrc);
        } catch {
          // Ignore if non-empty.
        }
      }
    }
    if (record.entryFile) {
      const snapEntry = path.join(snapDir, 'entry', record.entryFile);
      if (fs.existsSync(snapEntry)) {
        const liveEntry = safeResolve(projectDir, record.entryFile);
        fs.mkdirSync(path.dirname(liveEntry), {recursive: true});
        fs.copyFileSync(snapEntry, liveEntry);
      }
      entryFile = record.entryFile;
    }
    if (record.modelFile) {
      const snapModelId = resolveRecordModelVersionId(record);
      const snapModel = snapModelId ? path.join(versionsDir, snapModelId, 'model.glb') : null;
      if (snapModel && fs.existsSync(snapModel)) {
        const liveModel = safeResolve(projectDir, record.modelFile);
        fs.mkdirSync(path.dirname(liveModel), {recursive: true});
        fs.copyFileSync(snapModel, liveModel);
      }
      modelFile = record.modelFile;
    }
    manifest.activeVersionId = record.id;
    saveManifest();
    return record;
  }

  ensureBaselineSnapshot();

  function activeGlbUrl() {
    const active = manifest.versions.find((v) => v.id === manifest.activeVersionId);
    const mvId = resolveRecordModelVersionId(active);
    if (mvId) {
      return `/versions/${encodeURIComponent(mvId)}/model.glb`;
    }
    if (modelFile && fs.existsSync(path.join(projectDir, modelFile))) {
      return '/files/' + modelFile.split('/').map(encodeURIComponent).join('/');
    }
    return null;
  }

  function buildExportsList() {
    const list = [];
    const primaryUrl = activeGlbUrl();
    if (primaryUrl && modelFile) {
      list.push({
        id: 'primary',
        label: 'Export GLB',
        url: primaryUrl + '?download=1',
        filename: path.basename(modelFile),
        bytes: fileSize(path.join(projectDir, modelFile)),
      });
    }
    const seenPaths = new Set();
    for (let i = 0; i < extraExports.length; i++) {
      const spec = extraExports[i];
      if (!spec || !spec.path) continue;
      if (seenPaths.has(spec.path)) continue;
      seenPaths.add(spec.path);
      let abs;
      try {
        abs = safeResolve(projectDir, spec.path);
      } catch {
        continue;
      }
      if (!fs.existsSync(abs)) continue;
      const rel = toPosix(path.relative(projectDir, abs));
      list.push({
        id: `extra-${i}`,
        label: spec.label || path.basename(rel),
        url: '/files/' + rel.split('/').map(encodeURIComponent).join('/') + '?download=1',
        filename: path.basename(rel),
        bytes: fileSize(abs),
      });
    }
    return list;
  }

  function getProjectPayload() {
    const absModel = modelFile ? path.join(projectDir, modelFile) : null;
    const glbMeta = inspectGlbMetadata(absModel);
    const files = listProjectFiles(projectDir);
    const co = glbMeta.cameraOptions || {};
    const camera = {};
    const orbit = cliCamera.orbit || configCamera.orbit || configCamera.cameraOrbit || co.cameraOrbit || '';
    const target = cliCamera.target || configCamera.target || configCamera.cameraTarget || co.cameraTarget || '';
    const fov = cliCamera.fieldOfView || configCamera.fieldOfView || co.fieldOfView || '';
    const minOrbit = cliCamera.minOrbit || configCamera.minOrbit || configCamera.minCameraOrbit || co.minCameraOrbit || '';
    const maxOrbit = cliCamera.maxOrbit || configCamera.maxOrbit || configCamera.maxCameraOrbit || co.maxCameraOrbit || '';
    if (orbit) camera.orbit = orbit;
    if (target) camera.target = target;
    if (fov) camera.fieldOfView = fov;
    if (minOrbit) camera.minOrbit = minOrbit;
    if (maxOrbit) camera.maxOrbit = maxOrbit;
    const viewerSolar = viewerConfig.solar && typeof viewerConfig.solar === 'object' ? viewerConfig.solar : null;
    const mergedSolar = glbMeta.solar || viewerSolar
      ? {...(glbMeta.solar || {}), ...(viewerSolar || {})}
      : null;
    const hasSolar = Boolean(
      mergedSolar && typeof mergedSolar.latitude === 'number' && Number.isFinite(mergedSolar.latitude),
    );
    const activeRecord = manifest.versions.find((v) => v.id === manifest.activeVersionId);
    return {
      title,
      subtitle,
      entryFile,
      modelFile,
      hasPatches: fs.existsSync(path.join(projectDir, PATCHES_REL_PATH)),
      pendingPatches: readPendingPatches(activeRecord),
      modelBytes: absModel ? fileSize(absModel) : 0,
      glbUrl: activeGlbUrl(),
      meshCount: glbMeta.meshCount,
      triCount: glbMeta.triCount,
      camera: Object.keys(camera).length ? camera : null,
      viewer: Object.keys(viewerConfig).length ? viewerConfig : null,
      hasSolar,
      solar: hasSolar ? mergedSolar : null,
      hasBookmarks: glbMeta.hasBookmarks,
      bookmarkNames: glbMeta.bookmarkNames,
      layerNames: glbMeta.layerNames,
      checks: latestChecks,
      exports: buildExportsList(),
      files,
      activeVersionId: manifest.activeVersionId,
      versions: manifest.versions.map((v) => {
        const mvId = resolveRecordModelVersionId(v);
        return {
          id: v.id,
          label: v.label,
          createdAt: v.createdAt,
          summary: v.summary,
          glbUrl: mvId ? `/versions/${encodeURIComponent(mvId)}/model.glb` : null,
          active: v.id === manifest.activeVersionId,
        };
      }),
    };
  }

  function getHealthPayload() {
    const capabilities = ['files', 'versions', 'patches'];
    if (runner.id !== 'none') capabilities.push('coding-agent');
    if (buildCmd || cliBin) capabilities.push('build');
    if (checkCmd) capabilities.push('checks');
    return {
      ok: true,
      service: 'three-live-studio-bridge',
      version: BRIDGE_VERSION,
      runner: runner.id,
      agent: runner.label,
      capabilities,
      title,
    };
  }

  function appendPatchToFile(patch) {
    ensureBaselineSnapshot();
    const rendered = renderPatchSnippet(patch);
    const absPatches = safeResolve(projectDir, PATCHES_REL_PATH);
    fs.mkdirSync(path.dirname(absPatches), {recursive: true});
    const exists = fs.existsSync(absPatches) && fs.readFileSync(absPatches, 'utf8').trim().length > 0;
    const header = exists
      ? '\n'
      : '// Auto-generated by Three-Live Studio (accepted Tier 1 fast patches).\n' +
        '// Included automatically during bridge rebuilds; safe to fold into your entry script.\n\n';
    fs.appendFileSync(absPatches, header + rendered.snippet, 'utf8');
    return rendered;
  }

  async function runBuild(emit) {
    const absPatches = path.join(projectDir, PATCHES_REL_PATH);
    const hasPatches = fs.existsSync(absPatches) && fs.statSync(absPatches).size > 0;
    if (buildCmd) {
      emit({type: 'status', phase: 'build', message: 'Running build command...'});
      const t0 = Date.now();
      const res = await runProcess(buildCmd, [], {
        cwd: projectDir,
        shell: true,
        env: {
          ...process.env,
          STUDIO_PROJECT_DIR: projectDir,
          STUDIO_ENTRY_FILE: entryFile || '',
          STUDIO_MODEL_FILE: modelFile || '',
          STUDIO_PATCHES_FILE: hasPatches ? PATCHES_REL_PATH : '',
          THREE_LIVE_CLI_BIN: cliBin,
        },
        onLine: (line, stream) => emit({type: 'log', stream, line}),
      });
      const buildMs = Date.now() - t0;
      if (res.code !== 0) {
        throw new Error(`Build failed (exit ${res.code})`);
      }
      if (!modelFile) modelFile = autoDetectModel(projectDir);
      return buildMs;
    }
    if (!entryFile) return 0;
    const outRel = modelFile || 'model.glb';
    const absEntry = safeResolve(projectDir, entryFile);
    const absOut = safeResolve(projectDir, outRel);
    fs.mkdirSync(path.dirname(absOut), {recursive: true});

    let buildInput = absEntry;
    let composedTmp = null;
    if (hasPatches && toPosix(entryFile) !== PATCHES_REL_PATH) {
      composedTmp = path.join(
        path.dirname(absEntry),
        `.studio-composed-${crypto.randomBytes(4).toString('hex')}.js`,
      );
      const entrySrc = fs.readFileSync(absEntry, 'utf8');
      const patchesSrc = fs.readFileSync(absPatches, 'utf8');
      fs.writeFileSync(composedTmp, `${entrySrc}\n\n${patchesSrc}`, 'utf8');
      buildInput = composedTmp;
    }

    const args = [
      'convert',
      buildInput,
      '-o',
      absOut,
      '-f',
      'glb',
      '--engine',
      engine,
      '--limits-profile',
      limitsProfile,
      '--procedural-textures',
      proceduralTextures,
    ];
    if (compress && compress !== 'none') args.push('--compress', compress);
    if (batchStatic && batchStatic !== 'off') args.push(`--batch-static=${batchStatic}`);
    if (assetDir) args.push('--asset-dir', assetDir);

    emit({type: 'status', phase: 'build', message: `Building ${path.basename(outRel)}...`});
    const t0 = Date.now();
    const isJsLauncher = cliBin.endsWith('.js') || cliBin.endsWith('.mjs');
    let res;
    try {
      res = await runProcess(isJsLauncher ? process.execPath : cliBin, isJsLauncher ? [cliBin, ...args] : args, {
        cwd: projectDir,
        shell: false,
        env: {...process.env},
        onLine: (line, stream) => emit({type: 'log', stream, line}),
      });
    } finally {
      if (composedTmp) {
        try {
          fs.unlinkSync(composedTmp);
        } catch {
          // Ignore cleanup failure.
        }
      }
    }
    const buildMs = Date.now() - t0;
    if (res.code !== 0) {
      const detail = (res.stderr || res.stdout || '').trim().split('\n').slice(-4).join(' | ');
      throw new Error(`Build failed (exit ${res.code})${detail ? ': ' + detail : ''}`);
    }
    modelFile = outRel;
    return buildMs;
  }

  async function runChecks(emit) {
    if (!checkCmd) return null;
    emit({type: 'status', phase: 'checks', message: 'Running checks...'});
    const resultFile = path.join(studioDir, `check_${Date.now()}.json`);
    const res = await runProcess(checkCmd, [], {
      cwd: projectDir,
      shell: true,
      env: {
        ...process.env,
        STUDIO_PROJECT_DIR: projectDir,
        STUDIO_ENTRY_FILE: entryFile || '',
        STUDIO_MODEL_FILE: modelFile || '',
        STUDIO_CHECK_RESULT_FILE: resultFile,
      },
      onLine: (line, stream) => emit({type: 'log', stream, line}),
    });
    let parsed = null;
    if (fs.existsSync(resultFile)) {
      try {
        parsed = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      } catch {
        // Fallback to stdout/exit code.
      }
      try {
        fs.unlinkSync(resultFile);
      } catch {
        // Ignore cleanup error.
      }
    }
    if (!parsed && res.stdout.trim().startsWith('{')) {
      try {
        parsed = JSON.parse(res.stdout.trim());
      } catch {
        // Not JSON.
      }
    }
    if (parsed && typeof parsed === 'object') {
      const items = Array.isArray(parsed.items) ? parsed.items : [];
      const failed = typeof parsed.failed === 'number'
        ? parsed.failed
        : items.filter((it) => String(it?.status || '').toUpperCase() === 'FAIL').length;
      const passed = typeof parsed.passed === 'number'
        ? parsed.passed
        : items.filter((it) => String(it?.status || '').toUpperCase() === 'PASS').length;
      const total = typeof parsed.total === 'number' ? parsed.total : items.length || passed + failed;
      latestChecks = {
        ok: failed === 0 && res.code === 0,
        passed,
        failed,
        total,
        summary: parsed.summary || `${failed} FAIL · ${total} checks`,
        items,
      };
      return latestChecks;
    }
    latestChecks = {
      ok: res.code === 0,
      passed: res.code === 0 ? 1 : 0,
      failed: res.code === 0 ? 0 : 1,
      total: 1,
      summary: res.code === 0 ? '0 FAIL · 1 check' : '1 FAIL · 1 check',
      items: [
        {
          name: 'Project check',
          status: res.code === 0 ? 'PASS' : 'FAIL',
          detail: (res.stdout || res.stderr || '').trim().slice(0, 400),
        },
      ],
    };
    return latestChecks;
  }

  // Edit job registry (bounded LRU-like insertion order).
  const jobs = new Map();
  let activeEditId = null;
  let activePatch = false;

  function createEditJob(editReq) {
    const editId = `edit_${crypto.randomBytes(6).toString('hex')}`;
    const job = {
      editId,
      status: 'running',
      createdAt: new Date().toISOString(),
      prompt: editReq.prompt,
      events: [],
      subscribers: new Set(),
      seq: 0,
      done: false,
    };
    jobs.set(editId, job);
    while (jobs.size > MAX_JOB_HISTORY) {
      const oldestKey = jobs.keys().next().value;
      if (oldestKey === editId || oldestKey === activeEditId) break;
      jobs.delete(oldestKey);
    }

    const emit = (ev) => {
      const full = {
        ...ev,
        editId,
        seq: ++job.seq,
        timestamp: new Date().toISOString(),
      };
      job.events.push(full);
      const frame = formatSseData(full);
      for (const sub of job.subscribers) {
        try {
          sub.write(frame);
        } catch {
          job.subscribers.delete(sub);
        }
      }
      if (full.type === 'ready' || full.type === 'error') {
        job.done = true;
        job.status = full.type;
        for (const sub of job.subscribers) {
          try {
            sub.end();
          } catch {
            // Ignore closed socket.
          }
        }
        job.subscribers.clear();
      }
    };

    (async () => {
      let tmpDir = null;
      try {
        ensureBaselineSnapshot();
        const references = listProjectFiles(projectDir)
          .filter((f) => f.kind === 'reference')
          .map((f) => f.path);
        const hasPatchesBefore = fs.existsSync(path.join(projectDir, PATCHES_REL_PATH));
        const tier = classifyEditTier({
          prompt: editReq.prompt,
          selection: editReq.selection || [],
          mode: editReq.mode || 'auto',
          hasSource: Boolean(entryFile),
        });

        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'three-live-studio-'));
        const promptFile = path.join(tmpDir, 'prompt.txt');
        const contextFile = path.join(tmpDir, 'context.json');
        const patchOutFile = path.join(tmpDir, 'patch.json');
        const promptText = buildAgentPrompt(editReq, {
          entryFile,
          modelFile,
          references,
          hasPatches: hasPatchesBefore,
          tier,
          patchOutFile,
        });
        fs.writeFileSync(promptFile, promptText, 'utf8');
        fs.writeFileSync(
          contextFile,
          JSON.stringify(
            {
              editId,
              prompt: editReq.prompt,
              selection: editReq.selection || [],
              hitPoint: editReq.hitPoint || null,
              camera: editReq.camera || null,
              mode: editReq.mode || 'auto',
              tier,
              patchOutFile,
              entryFile,
              modelFile,
              references,
              patchesFile: hasPatchesBefore ? PATCHES_REL_PATH : null,
            },
            null,
            2,
          ),
          'utf8',
        );

        const absEntryBefore = entryFile ? path.join(projectDir, entryFile) : null;
        const absModelBefore = modelFile ? path.join(projectDir, modelFile) : null;
        const entryHashBefore = sha256File(absEntryBefore);
        const srcHashBefore = hashTree(path.join(projectDir, 'src'));
        const modelHashBefore = sha256File(absModelBefore);

        emit({type: 'status', phase: 'agent', message: `Running ${runner.label || runner.id}...`});
        const agentRes = await runProcess(runner.command, runner.args, {
          cwd: projectDir,
          shell: runner.shell,
          stdin: promptText,
          env: {
            ...process.env,
            STUDIO_EDIT_ID: editId,
            STUDIO_EDIT_MODE: String(editReq.mode || 'auto'),
            STUDIO_EDIT_TIER: tier,
            STUDIO_PROMPT: editReq.prompt,
            STUDIO_PROMPT_FILE: promptFile,
            STUDIO_CONTEXT_FILE: contextFile,
            STUDIO_PATCH_OUT_FILE: patchOutFile,
            STUDIO_PATCHES_FILE: hasPatchesBefore ? PATCHES_REL_PATH : '',
            STUDIO_PROJECT_DIR: projectDir,
            STUDIO_ENTRY_FILE: entryFile || '',
            STUDIO_MODEL_FILE: modelFile || '',
            THREE_LIVE_CLI_BIN: cliBin,
          },
          onLine: (line, stream) => emit({type: 'log', stream, line}),
        });
        if (agentRes.code !== 0) {
          const tail = (agentRes.stderr || agentRes.stdout || '').trim().split('\n').slice(-4).join(' | ');
          throw new Error(`Agent exited with code ${agentRes.code}${tail ? ': ' + tail : ''}`);
        }

        if (!entryFile) entryFile = autoDetectEntry(projectDir);
        if (!modelFile) modelFile = autoDetectModel(projectDir);

        const absEntryAfter = entryFile ? path.join(projectDir, entryFile) : null;
        const absModelAfter = modelFile ? path.join(projectDir, modelFile) : null;
        const entryChanged = sha256File(absEntryAfter) !== entryHashBefore;
        const srcChangedByAgent = hashTree(path.join(projectDir, 'src')) !== srcHashBefore;
        const modelChangedByAgent = sha256File(absModelAfter) !== modelHashBefore;

        let appliedPatch = null;
        let renderedPatch = null;
        let rawPatch = null;
        if (fs.existsSync(patchOutFile)) {
          try {
            const parsedPatch = JSON.parse(fs.readFileSync(patchOutFile, 'utf8'));
            const cleanPatch = sanitizePatchPayload(parsedPatch);
            if (!cleanPatch) {
              throw new Error('Missing or unsupported patch op');
            }
            // Validate op requirements (targets / code) before emitting or persisting.
            renderPatchSnippet(parsedPatch);
            rawPatch = parsedPatch;
            appliedPatch = cleanPatch;
            const livePayload = {
              ...cleanPatch,
              autoAccept: parsedPatch.autoAccept !== false,
            };
            emit({type: 'patch', phase: 'patch', payload: livePayload});
            if (parsedPatch.persist !== false) {
              renderedPatch = appendPatchToFile(parsedPatch);
            }
          } catch (patchErr) {
            emit({type: 'log', stream: 'stderr', line: `Ignored invalid patch.json: ${patchErr.message}`});
          }
        }

        const normMode = String(editReq.mode || 'auto').toLowerCase();
        const canFastPatch = Boolean(
          appliedPatch &&
            !entryChanged &&
            !srcChangedByAgent &&
            !modelChangedByAgent &&
            absModelAfter &&
            fs.existsSync(absModelAfter) &&
            normMode !== 'full',
        );

        if (canFastPatch) {
          const prevActive = manifest.versions.find((v) => v.id === manifest.activeVersionId);
          const baseModelVersionId = resolveRecordModelVersionId(prevActive);
          const nextPending = readPendingPatches(prevActive);
          nextPending.push(appliedPatch);
          const patchSummary =
            (renderedPatch && renderedPatch.summary) ||
            appliedPatch.summary ||
            editReq.prompt.trim() ||
            'Fast patch';
          const snap = createSnapshot(`Patch: ${patchSummary}`.slice(0, 72), {
            copyModel: false,
            modelVersionId: baseModelVersionId,
            pendingPatches: nextPending,
          });
          const project = getProjectPayload();
          emit({
            type: 'ready',
            phase: 'done',
            message: 'Applied fast patch',
            glbUrl: project.glbUrl,
            versionId: snap.id,
            changed: true,
            fastPatch: true,
            buildMs: 0,
            diffSummary: `Saved ${snap.id} (fast patch)`,
            checks: latestChecks,
            project,
          });
          return;
        }

        const srcChanged = srcChangedByAgent || Boolean(renderedPatch) || Boolean(rawPatch && rawPatch.persist !== false);
        const needsRebuild =
          Boolean(buildCmd && (entryChanged || srcChanged || !modelChangedByAgent)) ||
          Boolean(
            entryFile &&
              (!absModelAfter ||
                !fs.existsSync(absModelAfter) ||
                ((entryChanged || srcChanged) &&
                  (!modelChangedByAgent || fileMtimeMs(absEntryAfter) > fileMtimeMs(absModelAfter)))),
          );

        let buildMs = 0;
        if (needsRebuild) {
          buildMs = await runBuild(emit);
        }

        const checks = await runChecks(emit);

        const modelHashFinal = sha256File(modelFile ? path.join(projectDir, modelFile) : null);
        const changed = entryChanged || srcChanged || modelHashFinal !== modelHashBefore;
        let versionId = manifest.activeVersionId;
        if (changed) {
          const summary = editReq.prompt.trim().slice(0, 72) || 'Edit';
          const snap = createSnapshot(summary);
          versionId = snap.id;
        }
        const project = getProjectPayload();
        emit({
          type: 'ready',
          phase: 'done',
          message: buildMs ? `Updated (${(buildMs / 1000).toFixed(1)} s)` : changed ? 'Updated' : 'No file changes',
          glbUrl: project.glbUrl,
          versionId,
          changed,
          fastPatch: false,
          buildMs,
          diffSummary: changed ? `Saved ${versionId}` : 'Agent completed with no scene changes',
          checks,
          project,
        });
      } catch (err) {
        emit({
          type: 'error',
          phase: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        activeEditId = null;
        if (tmpDir) {
          try {
            fs.rmSync(tmpDir, {recursive: true, force: true});
          } catch {
            // Ignore temp cleanup failure.
          }
        }
      }
    })();

    return job;
  }

  function corsHeaders(req) {
    if (!corsOrigin) return {};
    const origin = req.headers.origin;
    const value = corsOrigin === '*' ? '*' : origin === corsOrigin ? origin : corsOrigin;
    return {
      'Access-Control-Allow-Origin': value,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-File-Name, X-File-Kind',
      Vary: 'Origin',
    };
  }

  function serveFile(res, filePath, extraHeaders = {}, asDownload = false, downloadName = null) {
    const stat = fs.statSync(filePath);
    const headers = {
      'Content-Type': mimeFor(filePath),
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      ...extraHeaders,
    };
    if (asDownload) {
      const safeName = (downloadName || path.basename(filePath)).replace(/[^A-Za-z0-9._-]/g, '_');
      headers['Content-Disposition'] = `attachment; filename="${safeName}"`;
    }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  }

  async function handleRequest(req, res) {
    const cHeaders = corsHeaders(req);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cHeaders);
      res.end();
      return;
    }

    const rawUrl = req.url || '/';
    const qIdx = rawUrl.indexOf('?');
    const rawPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
    const url = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
    let pathname;
    try {
      pathname = decodeURIComponent(rawPath);
    } catch {
      throw new HttpError(400, 'Malformed URL path');
    }
    if (pathname.includes('\0') || pathname.split(/[\\/]/).includes('..')) {
      throw new HttpError(400, 'Path traversal is not allowed');
    }

    if (req.method === 'GET' && pathname === '/health') {
      sendJson(res, 200, getHealthPayload(), cHeaders);
      return;
    }

    if (req.method === 'GET' && pathname === '/project') {
      sendJson(res, 200, getProjectPayload(), cHeaders);
      return;
    }

    if (req.method === 'POST' && pathname === '/project/patches') {
      if (activeEditId || activePatch) {
        throw new HttpError(409, 'Cannot save a patch while an edit is running');
      }
      const raw = await readBody(req, 2 * 1024 * 1024);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
      activePatch = true;
      try {
        ensureBaselineSnapshot();
        const prevActive = manifest.versions.find((v) => v.id === manifest.activeVersionId);
        const absPatches = safeResolve(projectDir, PATCHES_REL_PATH);
        const hadPatches = fs.existsSync(absPatches);
        const prevPatches = hadPatches ? fs.readFileSync(absPatches, 'utf8') : null;
        const hadSrcDir = fs.existsSync(path.dirname(absPatches));
        const rendered = appendPatchToFile(parsed);
        const canRebuild = Boolean(
          buildCmd || (entryFile && fs.existsSync(safeResolve(projectDir, entryFile))),
        );
        let snap;
        let rebuilt = false;
        if (canRebuild) {
          try {
            await runBuild(() => {});
            rebuilt = true;
          } catch (err) {
            if (hadPatches) {
              fs.writeFileSync(absPatches, prevPatches, 'utf8');
            } else {
              if (fs.existsSync(absPatches)) fs.unlinkSync(absPatches);
              if (!hadSrcDir) {
                try {
                  if (fs.readdirSync(path.dirname(absPatches)).length === 0) {
                    fs.rmdirSync(path.dirname(absPatches));
                  }
                } catch {
                  // Ignore if non-empty.
                }
              }
            }
            const prevMvId = resolveRecordModelVersionId(prevActive);
            if (modelFile && prevMvId) {
              const prevModel = path.join(versionsDir, prevMvId, 'model.glb');
              if (fs.existsSync(prevModel)) {
                fs.copyFileSync(prevModel, safeResolve(projectDir, modelFile));
              }
            }
            throw err;
          }
          snap = createSnapshot(`Patch: ${rendered.summary}`.slice(0, 72));
        } else {
          // GLB-only project (no entry script or buildCmd): avoid copying a stale
          // baseline GLB under a new version URL; point at the baseline model
          // snapshot and persist the cumulative structured patch list for reload.
          const baseModelVersionId = resolveRecordModelVersionId(prevActive);
          const nextPending = readPendingPatches(prevActive);
          const cleanPatch = sanitizePatchPayload(parsed);
          if (cleanPatch) nextPending.push(cleanPatch);
          snap = createSnapshot(`Patch: ${rendered.summary}`.slice(0, 72), {
            copyModel: false,
            modelVersionId: baseModelVersionId,
            pendingPatches: nextPending,
          });
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            patchId: rendered.id,
            patchesFile: PATCHES_REL_PATH,
            rebuilt,
            versionId: snap.id,
            project: getProjectPayload(),
          },
          cHeaders,
        );
      } finally {
        activePatch = false;
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/project/files') {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      let items = [];
      let rebuild = url.searchParams.get('rebuild') === '1';

      if (contentType.includes('application/json')) {
        const raw = await readBody(req, MAX_JSON_BYTES);
        let parsed;
        try {
          parsed = JSON.parse(raw.toString('utf8') || '{}');
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
        rebuild = Boolean(parsed.rebuild ?? rebuild);
        items = Array.isArray(parsed.files) ? parsed.files : [parsed];
      } else {
        const raw = await readBody(req, MAX_UPLOAD_BYTES);
        const headerName = String(req.headers['x-file-name'] || 'upload.bin');
        const headerKind = String(req.headers['x-file-kind'] || '');
        items = [{name: headerName, kind: headerKind, buffer: raw, activate: true}];
      }

      if (items.length === 0) {
        throw new HttpError(400, 'No files provided');
      }

      const uploaded = [];
      let touchedScene = false;
      for (const item of items) {
        const rawName = String(item.name || (item.path ? path.basename(item.path) : '')).trim();
        if (!rawName) throw new HttpError(400, 'File name is required');
        const cleanBase = path.basename(rawName.replace(/\\/g, '/'));
        const ext = path.extname(cleanBase).toLowerCase();
        let dataBuf;
        if (Buffer.isBuffer(item.buffer)) {
          dataBuf = item.buffer;
        } else if (typeof item.contentBase64 === 'string') {
          dataBuf = Buffer.from(item.contentBase64, 'base64');
        } else if (typeof item.content === 'string') {
          dataBuf = Buffer.from(item.content, 'utf8');
        } else {
          throw new HttpError(400, `Missing content for "${cleanBase}"`);
        }
        if (dataBuf.length > MAX_UPLOAD_BYTES) {
          throw new HttpError(413, `File "${cleanBase}" exceeds 100 MiB limit`);
        }

        const kind = item.kind || classifyFile(cleanBase);
        let relTarget = item.path ? String(item.path) : null;
        if (!relTarget) {
          relTarget = kind === 'reference' ? `references/${cleanBase}` : cleanBase;
        }
        const absTarget = safeResolve(projectDir, relTarget);
        fs.mkdirSync(path.dirname(absTarget), {recursive: true});
        fs.writeFileSync(absTarget, dataBuf);
        const relPosix = toPosix(path.relative(projectDir, absTarget));
        uploaded.push({path: relPosix, bytes: dataBuf.length, kind: classifyFile(relPosix)});

        const activate = item.activate !== false;
        if (ext === '.js' && (activate || !entryFile)) {
          entryFile = relPosix;
          touchedScene = true;
        } else if (ext === '.glb' && (activate || !modelFile)) {
          modelFile = relPosix;
          touchedScene = true;
        }
      }

      if (rebuild && entryFile) {
        await runBuild(() => {});
        touchedScene = true;
      }
      if (touchedScene) {
        createSnapshot(`Uploaded ${uploaded.map((u) => path.basename(u.path)).join(', ')}`);
      }
      sendJson(res, 200, {ok: true, uploaded, project: getProjectPayload()}, cHeaders);
      return;
    }

    if (req.method === 'POST' && pathname === '/edit') {
      if (runner.id === 'none') {
        throw new HttpError(409, 'No agent runner configured. Start the bridge with --runner claude-code|gemini-cli|codex or --agent-cmd.');
      }
      if (activeEditId || activePatch) {
        throw new HttpError(409, `An edit (${activeEditId || 'patch'}) is already in progress`);
      }
      const raw = await readBody(req, 2 * 1024 * 1024);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
      const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim() : '';
      if (!prompt) {
        throw new HttpError(400, 'prompt is required');
      }
      const job = createEditJob({...parsed, prompt});
      activeEditId = job.editId;
      sendJson(
        res,
        202,
        {
          editId: job.editId,
          streamUrl: `/edit/${encodeURIComponent(job.editId)}/stream`,
        },
        cHeaders,
      );
      return;
    }

    const streamMatch = pathname.match(/^\/edit\/([^/]+)\/stream$/);
    if (req.method === 'GET' && streamMatch) {
      const editId = streamMatch[1];
      const job = jobs.get(editId);
      if (!job) {
        throw new HttpError(404, `Unknown edit "${editId}"`);
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...cHeaders,
      });
      res.write(`event: connected\ndata: ${JSON.stringify({editId, transport: 'sse'})}\n\n`);
      for (const ev of job.events) {
        res.write(formatSseData(ev));
      }
      if (job.done) {
        res.end();
        return;
      }
      job.subscribers.add(res);
      req.on('close', () => {
        job.subscribers.delete(res);
      });
      return;
    }

    const jobMatch = pathname.match(/^\/edit\/([^/]+)$/);
    if (req.method === 'GET' && jobMatch) {
      const job = jobs.get(jobMatch[1]);
      if (!job) throw new HttpError(404, `Unknown edit "${jobMatch[1]}"`);
      sendJson(
        res,
        200,
        {
          editId: job.editId,
          status: job.status,
          done: job.done,
          createdAt: job.createdAt,
          events: job.events,
        },
        cHeaders,
      );
      return;
    }

    const restoreMatch = pathname.match(/^\/versions\/([^/]+)\/restore$/);
    if (req.method === 'POST' && restoreMatch) {
      if (activeEditId) {
        throw new HttpError(409, 'Cannot restore while an edit is running');
      }
      const record = restoreSnapshot(restoreMatch[1]);
      const project = getProjectPayload();
      sendJson(res, 200, {ok: true, versionId: record.id, glbUrl: project.glbUrl, project}, cHeaders);
      return;
    }

    const versionModelMatch = pathname.match(/^\/versions\/([^/]+)\/model\.glb$/);
    if (req.method === 'GET' && versionModelMatch) {
      const versionId = versionModelMatch[1];
      const record = manifest.versions.find((v) => v.id === versionId);
      const mvId = resolveRecordModelVersionId(record);
      if (!record || !mvId) {
        throw new HttpError(404, `Model for version "${versionId}" not found`);
      }
      const snapModel = path.join(versionsDir, mvId, 'model.glb');
      if (!fs.existsSync(snapModel)) {
        throw new HttpError(404, `Snapshot model file missing`);
      }
      const asDownload = url.searchParams.get('download') === '1';
      serveFile(res, snapModel, cHeaders, asDownload, `${record.id}_${path.basename(record.modelFile || 'model.glb')}`);
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/files/')) {
      const rel = pathname.slice('/files/'.length);
      const abs = safeResolve(projectDir, rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new HttpError(404, 'File not found');
      }
      const asDownload = url.searchParams.get('download') === '1';
      serveFile(res, abs, cHeaders, asDownload);
      return;
    }

    if (req.method === 'GET' && serveStatic) {
      if (pathname === '/' || pathname === '') {
        const indexPath = path.join(serveStatic, 'index.html');
        if (fs.existsSync(indexPath)) {
          serveFile(res, indexPath, cHeaders);
          return;
        }
      } else {
        const rel = pathname.replace(/^\/+/, '');
        let abs;
        try {
          abs = safeResolve(serveStatic, rel);
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, 'Invalid static path');
        }
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          serveFile(res, abs, cHeaders);
          return;
        }
        if (!path.extname(rel)) {
          const htmlCandidate = abs + '.html';
          if (fs.existsSync(htmlCandidate) && fs.statSync(htmlCandidate).isFile()) {
            serveFile(res, htmlCandidate, cHeaders);
            return;
          }
          const dirIndex = path.join(abs, 'index.html');
          if (fs.existsSync(dirIndex) && fs.statSync(dirIndex).isFile()) {
            serveFile(res, dirIndex, cHeaders);
            return;
          }
          const fallback = path.join(serveStatic, 'index.html');
          if (fs.existsSync(fallback) && fs.statSync(fallback).isFile()) {
            serveFile(res, fallback, cHeaders);
            return;
          }
        }
      }
    }

    throw new HttpError(404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          // Ignore.
        }
        return;
      }
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof Error ? err.message : 'Internal server error';
      sendJson(res, status, {ok: false, error: message}, corsHeaders(req));
    });
  });

  return {
    server,
    projectDir,
    runner,
    getHealthPayload,
    getProjectPayload,
  };
}
