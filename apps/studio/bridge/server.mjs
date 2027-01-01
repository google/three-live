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
import {fileURLToPath, pathToFileURL} from 'node:url';
import {appendPhotoPromptTweak, DEFAULT_IMAGE_MODELS} from '../src/lib/photoreal_prompt.mjs';
import {sanitizeSceneThreeLiveToSidecar} from '../src/lib/sidecar_config.mjs';
import {
  buildAutoFrameSystemPrompt,
  mergeBookmarkNames,
  parseAutoFrameResponse,
  sanitizeCameraRelayPayload,
  sanitizeSavedBookmark,
  upsertSavedBookmark,
} from '../src/lib/camera_framing.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BRIDGE_VERSION = '0.2.0';
const CYCLES_SCRIPT_PATH = path.join(__dirname, 'cycles_render.py');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_CYCLES_PNG_BYTES = 50 * 1024 * 1024;
const MAX_MESHOPT_DECODED_BYTES = 256 * 1024 * 1024;
const MESHOPT_MODES = new Set(['ATTRIBUTES', 'TRIANGLES', 'INDICES']);
const MESHOPT_FILTERS = new Set(['NONE', 'OCTAHEDRAL', 'QUATERNION', 'EXPONENTIAL']);
const MAX_PROCESS_OUTPUT_BYTES = 512 * 1024;
const PATCHES_REL_PATH = 'src/patches.js';
const SNAP_PATCHES_FILE = 'patches.json';
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MiB
const MAX_JSON_BYTES = 140 * 1024 * 1024; // base64 headroom for 100 MiB uploads
const MAX_LOG_LINE_LEN = 1200;
const MAX_JOB_HISTORY = 32;
const MAX_PROJECT_SUBSCRIBERS = 32;
const IGNORED_DIRS = new Set(['.git', '.studio', 'node_modules', '.aether']);
const WATCH_SOURCE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.json']);
const WATCH_EVENT_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.glb', '.gltf', '.json']);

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
  '.bin': 'application/octet-stream',
  '.ktx2': 'image/ktx2',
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
  try {
    if (fs.lstatSync(candidate).isSymbolicLink()) {
      throw new HttpError(403, 'Dangling symlink is not allowed');
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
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
    threeLive: null,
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
    const rawThreeLive =
      activeScene?.extras?.threeLive ||
      gltf?.asset?.extras?.threeLive ||
      null;
    const rawCamOpts =
      rawThreeLive?.cameraOptions ||
      null;
    const cameraOptions = rawCamOpts && typeof rawCamOpts === 'object' ? rawCamOpts : null;
    const threeLive = sanitizeSceneThreeLiveToSidecar(rawThreeLive);
    return {
      meshCount: meshes.length,
      triCount,
      hasSolar,
      solar: hasSolar ? solarRaw : null,
      hasBookmarks: bookmarkNames.length > 0,
      bookmarkNames,
      layerNames,
      cameraOptions,
      threeLive,
    };
  } catch {
    return empty;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore.
      }
    }
  }
}

function mulMat4(a, b) {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function nodeLocalMat4(nd) {
  if (Array.isArray(nd?.matrix) && nd.matrix.length === 16) {
    return Float64Array.from(nd.matrix.map((v) => (Number.isFinite(v) ? v : 0)));
  }
  const t = Array.isArray(nd?.translation) && nd.translation.length >= 3 ? nd.translation : [0, 0, 0];
  const r = Array.isArray(nd?.rotation) && nd.rotation.length >= 4 ? nd.rotation : [0, 0, 0, 1];
  const s = Array.isArray(nd?.scale) && nd.scale.length >= 3 ? nd.scale : [1, 1, 1];
  const [x, y, z, w] = r;
  const [sx, sy, sz] = s;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return Float64Array.from([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t[0], t[1], t[2], 1,
  ]);
}

/**
 * Extracts a compact spatial manifest (named meshes + world-space AABB center & size
 * in meters) from a GLB JSON chunk for AI auto-framing context.
 */
export function extractGlbSceneSummary(glbPath, maxItems = 120) {
  const empty = {bounds: null, items: []};
  if (!glbPath || !fs.existsSync(glbPath)) return empty;
  let fd;
  try {
    fd = fs.openSync(glbPath, 'r');
    const header = Buffer.alloc(20);
    if (fs.readSync(fd, header, 0, 20, 0) < 20) return empty;
    const magic = header.readUInt32LE(0);
    const chunkLen = header.readUInt32LE(12);
    const chunkType = header.readUInt32LE(16);
    if (magic !== 0x46546c67 || chunkType !== 0x4e4f534a || chunkLen === 0 || chunkLen > 32 * 1024 * 1024) {
      return empty;
    }
    const jsonBuf = Buffer.alloc(chunkLen);
    if (fs.readSync(fd, jsonBuf, 0, chunkLen, 20) < chunkLen) return empty;
    const gltf = JSON.parse(jsonBuf.toString('utf8'));
    const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
    const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
    const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
    const parent = new Int32Array(nodes.length).fill(-1);
    for (let i = 0; i < nodes.length; i++) {
      for (const c of Array.isArray(nodes[i]?.children) ? nodes[i].children : []) {
        if (Number.isInteger(c) && c >= 0 && c < nodes.length) parent[c] = i;
      }
    }
    const worldCache = new Array(nodes.length).fill(null);
    const worldOf = (idx, depth = 0) => {
      if (worldCache[idx]) return worldCache[idx];
      const local = nodeLocalMat4(nodes[idx]);
      const p = parent[idx];
      const m = p >= 0 && depth < 64 ? mulMat4(worldOf(p, depth + 1), local) : local;
      worldCache[idx] = m;
      return m;
    };
    const items = [];
    let gMin = [Infinity, Infinity, Infinity];
    let gMax = [-Infinity, -Infinity, -Infinity];
    const r2 = (v) => Number(v.toFixed(2));
    for (let i = 0; i < nodes.length; i++) {
      const nd = nodes[i];
      if (!Number.isInteger(nd?.mesh) || !meshes[nd.mesh]) continue;
      const mesh = meshes[nd.mesh];
      const name = String(nd.name || mesh.name || '').trim();
      const m = worldOf(i);
      let mn = [Infinity, Infinity, Infinity];
      let mx = [-Infinity, -Infinity, -Infinity];
      let hasPos = false;
      for (const prim of Array.isArray(mesh.primitives) ? mesh.primitives : []) {
        const acc = Number.isInteger(prim?.attributes?.POSITION) ? accessors[prim.attributes.POSITION] : null;
        if (!acc || !Array.isArray(acc.min) || !Array.isArray(acc.max) || acc.min.length < 3 || acc.max.length < 3) {
          continue;
        }
        hasPos = true;
        for (let bx = 0; bx < 2; bx++) {
          for (let by = 0; by < 2; by++) {
            for (let bz = 0; bz < 2; bz++) {
              const px = bx ? acc.max[0] : acc.min[0];
              const py = by ? acc.max[1] : acc.min[1];
              const pz = bz ? acc.max[2] : acc.min[2];
              const wx = m[0] * px + m[4] * py + m[8] * pz + m[12];
              const wy = m[1] * px + m[5] * py + m[9] * pz + m[13];
              const wz = m[2] * px + m[6] * py + m[10] * pz + m[14];
              if (wx < mn[0]) mn[0] = wx; if (wy < mn[1]) mn[1] = wy; if (wz < mn[2]) mn[2] = wz;
              if (wx > mx[0]) mx[0] = wx; if (wy > mx[1]) mx[1] = wy; if (wz > mx[2]) mx[2] = wz;
            }
          }
        }
      }
      if (!hasPos) continue;
      for (let k = 0; k < 3; k++) {
        if (mn[k] < gMin[k]) gMin[k] = mn[k];
        if (mx[k] > gMax[k]) gMax[k] = mx[k];
      }
      if (!name || name.startsWith('__') || name.startsWith('Batch_')) continue;
      const sx = Math.max(0, mx[0] - mn[0]);
      const sy = Math.max(0, mx[1] - mn[1]);
      const sz = Math.max(0, mx[2] - mn[2]);
      items.push({
        name: name.slice(0, 64),
        center: [r2((mn[0] + mx[0]) / 2), r2((mn[1] + mx[1]) / 2), r2((mn[2] + mx[2]) / 2)],
        size: [r2(sx), r2(sy), r2(sz)],
        _vol: sx * sy * sz + sx * sy + sy * sz + sx * sz,
      });
    }
    items.sort((a, b) => b._vol - a._vol);
    const trimmed = items.slice(0, Math.max(1, maxItems)).map(({name, center, size}) => ({name, center, size}));
    const bounds = Number.isFinite(gMin[0])
      ? {
          center: [r2((gMin[0] + gMax[0]) / 2), r2((gMin[1] + gMax[1]) / 2), r2((gMin[2] + gMax[2]) / 2)],
          size: [r2(gMax[0] - gMin[0]), r2(gMax[1] - gMin[1]), r2(gMax[2] - gMin[2])],
        }
      : null;
    return {bounds, items: trimmed};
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
  if (runner === 'antigravity' || runner === 'agy') {
    return {
      id: 'antigravity',
      label: 'Antigravity',
      command: 'agy',
      args: ['--mode', 'accept-edits'],
      addDirArg: '--add-dir',
      shell: false,
    };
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
  throw new Error(
    `Unsupported runner "${options.runner}". Expected none, antigravity, claude-code, codex, gemini-cli, or custom.`,
  );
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

function hashWatchSources(rootDir, maxDepth = 5) {
  if (!fs.existsSync(rootDir)) return '';
  const hash = crypto.createHash('sha256');
  function walk(d, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(d, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      if (IGNORED_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
      const full = path.join(d, ent.name);
      const rel = toPosix(path.relative(rootDir, full));
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        if (
          ent.name.startsWith('.studio-composed-') ||
          ent.name.endsWith('~') ||
          ent.name.endsWith('.tmp') ||
          ent.name === 'studio.json' ||
          ent.name.toLowerCase().endsWith('.studio.json') ||
          ent.name === 'package-lock.json'
        ) {
          continue;
        }
        const ext = path.extname(ent.name).toLowerCase();
        if (!WATCH_SOURCE_EXTS.has(ext)) continue;
        try {
          const st = fs.statSync(full);
          if (st.size > 4 * 1024 * 1024) continue;
          hash.update('F:' + rel + '\n');
          hash.update(fs.readFileSync(full));
          hash.update('\n');
        } catch {
          // Ignore file disappearing mid-save.
        }
      }
    }
  }
  walk(rootDir, 0);
  return hash.digest('hex');
}

function isSameOrigin(rawOrigin, reqHost) {
  if (!rawOrigin || !reqHost) return false;
  try {
    const originUrl = new URL(rawOrigin);
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false;
    const hostUrl = new URL(`${originUrl.protocol}//${String(reqHost).trim()}`);
    return originUrl.host.toLowerCase() === hostUrl.host.toLowerCase();
  } catch {
    return false;
  }
}

function requireJsonContentType(req) {
  const ct = String(req.headers['content-type'] || '').trim();
  if (!/^application\/json(?:\s*;|$)/i.test(ct)) {
    throw new HttpError(415, 'Content-Type must be application/json');
  }
}

function autoDetectEntry(projectDir, suppressed = null) {
  const isSuppressed = (rel) => {
    if (!suppressed || suppressed.size === 0) return false;
    const key = toPosix(rel);
    if (!suppressed.has(key)) return false;
    const curHash = sha256File(path.join(projectDir, rel));
    return curHash === suppressed.get(key);
  };
  const preferred = ['scene.js', 'main.js', 'src/main.js', 'src/scene.js', 'index.js'];
  for (const rel of preferred) {
    if (fs.existsSync(path.join(projectDir, rel)) && !isSuppressed(rel)) return rel;
  }
  const files = listProjectFiles(projectDir, 2, 200).filter(
    (f) => f.path.endsWith('.js') && !isSuppressed(f.path),
  );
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
    const timeoutMs =
      opts && typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
        ? Math.floor(opts.timeoutMs)
        : 0;
    const signal = opts && opts.signal ? opts.signal : null;
    const useProcessGroup = process.platform !== 'win32' && (timeoutMs > 0 || Boolean(signal));
    let child;
    try {
      child = spawn(command, args, {
        cwd: opts.cwd,
        env: opts.env,
        shell: Boolean(opts.shell),
        detached: useProcessGroup,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      resolve({
        code: 1,
        stdout: '',
        stderr: msg.slice(-MAX_PROCESS_OUTPUT_BYTES),
        error: err,
        timedOut: false,
        aborted: Boolean(signal && signal.aborted),
      });
      return;
    }
    let stdout = '';
    let stderr = '';
    let outBuf = '';
    let errBuf = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let killTimer = null;
    let closeGraceTimer = null;
    const appendTail = (prev, chunk) => {
      const combined = prev + chunk;
      return combined.length > MAX_PROCESS_OUTPUT_BYTES
        ? combined.slice(-MAX_PROCESS_OUTPUT_BYTES)
        : combined;
    };
    const killTree = (sig) => {
      if (useProcessGroup && child.pid) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          // Fall through to direct child.kill if group already exited.
        }
      }
      try {
        child.kill(sig);
      } catch {
        // Ignore.
      }
    };
    const terminate = () => {
      killTree('SIGTERM');
      if (!killTimer) {
        killTimer = setTimeout(() => {
          killTree('SIGKILL');
          try {
            child.stdout?.destroy();
          } catch {}
          try {
            child.stderr?.destroy();
          } catch {}
        }, 2000);
        if (killTimer.unref) killTimer.unref();
      }
    };
    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (closeGraceTimer) clearTimeout(closeGraceTimer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      resolve(res);
    };
    const onAbort = signal
      ? () => {
          aborted = true;
          terminate();
        }
      : null;
    if (signal && onAbort) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, {once: true});
    }
    const timeoutTimer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          terminate();
        }, timeoutMs)
      : null;
    if (timeoutTimer && timeoutTimer.unref) timeoutTimer.unref();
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
      stdout = appendTail(stdout, text);
      outBuf = flushLines(outBuf + text, 'stdout');
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderr = appendTail(stderr, text);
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
      finish({code: 1, stdout, stderr: appendTail(stderr, '\n' + err.message), error: err, timedOut, aborted});
    });
    child.on('exit', (code) => {
      if ((timedOut || aborted) && !closeGraceTimer) {
        closeGraceTimer = setTimeout(() => {
          try {
            child.stdout?.destroy();
          } catch {}
          try {
            child.stderr?.destroy();
          } catch {}
          finish({code: timedOut ? 124 : (code ?? 1), stdout, stderr, timedOut, aborted});
        }, 500);
        if (closeGraceTimer.unref) closeGraceTimer.unref();
      }
    });
    child.on('close', (code) => {
      if (outBuf.trim() && opts.onLine) opts.onLine(outBuf.trim().slice(0, MAX_LOG_LINE_LEN), 'stdout');
      if (errBuf.trim() && opts.onLine) opts.onLine(errBuf.trim().slice(0, MAX_LOG_LINE_LEN), 'stderr');
      finish({code: timedOut ? 124 : (code ?? 1), stdout, stderr, timedOut, aborted});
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

let cachedMeshoptDecoder = null;
let cachedMeshoptDecoderPromise = null;

async function loadOptionalMeshoptDecoder() {
  if (cachedMeshoptDecoder) return cachedMeshoptDecoder;
  if (cachedMeshoptDecoderPromise) return cachedMeshoptDecoderPromise;
  cachedMeshoptDecoderPromise = (async () => {
    const candidates = [
      'three/examples/jsm/libs/meshopt_decoder.module.js',
      pathToFileURL(
        path.resolve(__dirname, '../../../node_modules/three/examples/jsm/libs/meshopt_decoder.module.js'),
      ).href,
      pathToFileURL(
        path.resolve(process.cwd(), 'node_modules/three/examples/jsm/libs/meshopt_decoder.module.js'),
      ).href,
    ];
    for (const spec of candidates) {
      try {
        const mod = await import(spec);
        const dec = mod && (mod.MeshoptDecoder || mod.default);
        if (dec && typeof dec.decodeGltfBuffer === 'function') {
          if (dec.ready && typeof dec.ready.then === 'function') await dec.ready;
          cachedMeshoptDecoder = dec;
          return dec;
        }
      } catch {
        // Optional dependency; bridge remains zero-dependency when unavailable.
      }
    }
    return null;
  })().finally(() => {
    cachedMeshoptDecoderPromise = null;
  });
  return cachedMeshoptDecoderPromise;
}

/**
 * Validates EXT_meshopt_compression parameters against the glTF extension spec
 * (matching three-live/src/meshopt.ts) before invoking WASM meshopt_decoder,
 * preventing 4x count4 heap amplification and out-of-bounds filter traps.
 */
function isValidMeshoptParams(mode, filter, byteStride, count) {
  if (!Number.isSafeInteger(count) || count < 0) return false;
  if (!Number.isSafeInteger(byteStride) || byteStride <= 0) return false;
  if (!MESHOPT_MODES.has(mode) || !MESHOPT_FILTERS.has(filter)) return false;
  if (mode === 'ATTRIBUTES') {
    if (byteStride < 4 || byteStride > 256 || byteStride % 4 !== 0) return false;
  } else {
    if (byteStride !== 2 && byteStride !== 4) return false;
    if (mode === 'TRIANGLES' && count % 3 !== 0) return false;
    if (filter !== 'NONE') return false;
  }
  if (filter === 'OCTAHEDRAL' && byteStride !== 4 && byteStride !== 8) return false;
  if (filter === 'QUATERNION' && byteStride !== 8) return false;
  if (filter === 'EXPONENTIAL' && byteStride % 4 !== 0) return false;
  return true;
}

function readExactSync(fd, buf, position) {
  let offset = 0;
  while (offset < buf.length) {
    const n = fs.readSync(fd, buf, offset, buf.length - offset, position + offset);
    if (n <= 0) return false;
    offset += n;
  }
  return true;
}

/**
 * Decodes an `EXT_meshopt_compression` GLB into an uncompressed single-buffer
 * GLB using `decoder.decodeGltfBuffer`. Returns `null` when the input does not
 * use meshopt compression or cannot be repacked safely from embedded buffer 0.
 */
export function decompressMeshoptGlb(glbBuf, decoder) {
  if (!Buffer.isBuffer(glbBuf) || glbBuf.byteLength < 20) return null;
  if (glbBuf.readUInt32LE(0) !== 0x46546c67 || glbBuf.readUInt32LE(4) !== 2) return null;
  if (!decoder || typeof decoder.decodeGltfBuffer !== 'function') return null;
  const jlen = glbBuf.readUInt32LE(12);
  const jtype = glbBuf.readUInt32LE(16);
  if (jtype !== 0x4e4f534a || 20 + jlen > glbBuf.byteLength) return null;
  let gltf;
  try {
    gltf = JSON.parse(glbBuf.subarray(20, 20 + jlen).toString('utf8'));
  } catch {
    return null;
  }
  if (!gltf || typeof gltf !== 'object' || Array.isArray(gltf)) return null;
  const buf0 = Array.isArray(gltf.buffers) ? gltf.buffers[0] : null;
  if (
    buf0 &&
    typeof buf0 === 'object' &&
    (buf0.uri !== undefined ||
      (buf0.extensions &&
        typeof buf0.extensions === 'object' &&
        buf0.extensions.EXT_meshopt_compression &&
        buf0.extensions.EXT_meshopt_compression.fallback === true))
  ) {
    return null;
  }
  const bvs = Array.isArray(gltf.bufferViews) ? gltf.bufferViews : [];
  const hasMeshopt =
    bvs.some(
      (bv) =>
        bv &&
        typeof bv === 'object' &&
        bv.extensions &&
        typeof bv.extensions === 'object' &&
        'EXT_meshopt_compression' in bv.extensions,
    ) ||
    (Array.isArray(gltf.extensionsUsed) && gltf.extensionsUsed.includes('EXT_meshopt_compression')) ||
    (Array.isArray(gltf.extensionsRequired) && gltf.extensionsRequired.includes('EXT_meshopt_compression'));
  if (!hasMeshopt) return null;

  const binHdr = 20 + jlen;
  let binBuf = Buffer.alloc(0);
  if (binHdr + 8 <= glbBuf.byteLength) {
    const blen = glbBuf.readUInt32LE(binHdr);
    const btype = glbBuf.readUInt32LE(binHdr + 4);
    if (btype !== 0x004e4942 || binHdr + 8 + blen > glbBuf.byteLength) return null;
    binBuf = glbBuf.subarray(binHdr + 8, binHdr + 8 + blen);
  }

  const chunks = [];
  let curLen = 0;
  for (const bv of bvs) {
    if (!bv || typeof bv !== 'object' || Array.isArray(bv)) return null;
    const pad = (4 - (curLen % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      curLen += pad;
    }
    const hasExtKey =
      bv.extensions && typeof bv.extensions === 'object' && 'EXT_meshopt_compression' in bv.extensions;
    if (hasExtKey) {
      const ext = bv.extensions.EXT_meshopt_compression;
      if (!ext || typeof ext !== 'object' || Array.isArray(ext)) return null;
      const srcBufIdx = ext.buffer === undefined ? 0 : ext.buffer;
      const srcOff = ext.byteOffset === undefined ? 0 : ext.byteOffset;
      const srcLen = ext.byteLength;
      const count = ext.count;
      const byteStride = ext.byteStride;
      const mode = ext.mode;
      const filter = ext.filter === undefined ? 'NONE' : ext.filter;
      if (
        srcBufIdx !== 0 ||
        !Number.isSafeInteger(srcOff) ||
        srcOff < 0 ||
        !Number.isSafeInteger(srcLen) ||
        srcLen < 0 ||
        srcOff + srcLen > binBuf.byteLength ||
        !isValidMeshoptParams(mode, filter, byteStride, count)
      ) {
        return null;
      }
      const outLen = count * byteStride;
      if (!Number.isSafeInteger(outLen) || curLen + outLen > MAX_MESHOPT_DECODED_BYTES) {
        return null;
      }
      const out = new Uint8Array(outLen);
      if (count > 0) {
        const src = new Uint8Array(binBuf.buffer, binBuf.byteOffset + srcOff, srcLen);
        try {
          decoder.decodeGltfBuffer(out, count, byteStride, src, mode, filter);
        } catch {
          return null;
        }
      }
      bv.buffer = 0;
      bv.byteOffset = curLen;
      bv.byteLength = outLen;
      delete bv.extensions.EXT_meshopt_compression;
      if (Object.keys(bv.extensions).length === 0) delete bv.extensions;
      chunks.push(Buffer.from(out.buffer, out.byteOffset, out.byteLength));
      curLen += outLen;
    } else {
      const bufIdx = bv.buffer === undefined ? 0 : bv.buffer;
      const bvOff = bv.byteOffset === undefined ? 0 : bv.byteOffset;
      const bvLen = bv.byteLength;
      if (
        bufIdx !== 0 ||
        !Number.isSafeInteger(bvOff) ||
        bvOff < 0 ||
        !Number.isSafeInteger(bvLen) ||
        bvLen < 0 ||
        bvOff + bvLen > binBuf.byteLength ||
        curLen + bvLen > MAX_MESHOPT_DECODED_BYTES
      ) {
        return null;
      }
      bv.buffer = 0;
      bv.byteOffset = curLen;
      chunks.push(binBuf.subarray(bvOff, bvOff + bvLen));
      curLen += bvLen;
    }
  }
  if (curLen > 0) {
    const endPad = (4 - (curLen % 4)) % 4;
    if (endPad) {
      chunks.push(Buffer.alloc(endPad));
      curLen += endPad;
    }
  }

  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    if (Array.isArray(gltf[key])) {
      const filtered = gltf[key].filter((e) => e !== 'EXT_meshopt_compression');
      if (filtered.length > 0) gltf[key] = filtered;
      else delete gltf[key];
    }
  }
  if (curLen > 0) {
    gltf.buffers = [{byteLength: curLen}];
  } else {
    delete gltf.buffers;
  }

  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jPad = (4 - (jsonBuf.byteLength % 4)) % 4;
  if (jPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jPad, 0x20)]);
  const totalLen = 12 + 8 + jsonBuf.byteLength + (curLen > 0 ? 8 + curLen : 0);
  if (totalLen > 0xffffffff) return null;
  const hdr = Buffer.alloc(12);
  hdr.writeUInt32LE(0x46546c67, 0);
  hdr.writeUInt32LE(2, 4);
  hdr.writeUInt32LE(totalLen, 8);
  const jHdr = Buffer.alloc(8);
  jHdr.writeUInt32LE(jsonBuf.byteLength, 0);
  jHdr.writeUInt32LE(0x4e4f534a, 4);
  if (curLen === 0) return Buffer.concat([hdr, jHdr, jsonBuf]);
  const bHdr = Buffer.alloc(8);
  bHdr.writeUInt32LE(curLen, 0);
  bHdr.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([hdr, jHdr, jsonBuf, bHdr, ...chunks]);
}

async function maybeDecompressMeshoptGlb(glbPath, tmpDir) {
  let fd = null;
  try {
    // Open with O_NOFOLLOW and hold the single fd across the await so a path
    // swap or symlink replacement cannot happen between header peek and read.
    const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    fd = fs.openSync(glbPath, openFlags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size < 20 || stat.size > MAX_MESHOPT_DECODED_BYTES) return glbPath;
    // Fast header peek so uncompressed GLBs avoid reading the entire binary payload.
    const hdr = Buffer.alloc(20);
    if (
      !readExactSync(fd, hdr, 0) ||
      hdr.readUInt32LE(0) !== 0x46546c67 ||
      hdr.readUInt32LE(16) !== 0x4e4f534a
    ) {
      return glbPath;
    }
    const jlen = hdr.readUInt32LE(12);
    if (jlen <= 0 || jlen > 32 * 1024 * 1024 || 20 + jlen > stat.size) return glbPath;
    const jbuf = Buffer.alloc(jlen);
    if (!readExactSync(fd, jbuf, 20) || !jbuf.includes('EXT_meshopt_compression')) return glbPath;

    const decoder = await loadOptionalMeshoptDecoder();
    if (!decoder) return glbPath;
    const statAfter = fs.fstatSync(fd);
    if (!statAfter.isFile() || statAfter.size < 20 || statAfter.size > MAX_MESHOPT_DECODED_BYTES) {
      return glbPath;
    }
    const raw = Buffer.alloc(statAfter.size);
    if (!readExactSync(fd, raw, 0)) return glbPath;
    const decoded = decompressMeshoptGlb(raw, decoder);
    if (!decoded) return glbPath;
    const outPath = path.join(tmpDir, 'input_uncompressed.glb');
    fs.writeFileSync(outPath, decoded);
    return outPath;
  } catch {
    return glbPath;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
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
  const photorealProvider = String(
    rawOptions.photorealProvider || fileConfig.photorealProvider || process.env.STUDIO_PHOTOREAL_PROVIDER || '',
  )
    .trim()
    .toLowerCase();
  const photorealApiKey = String(
    rawOptions.photorealApiKey || process.env.STUDIO_PHOTOREAL_API_KEY || '',
  ).trim();
  const photorealModel = String(
    rawOptions.photorealModel ||
      fileConfig.photorealModel ||
      process.env.STUDIO_PHOTOREAL_MODEL ||
      DEFAULT_IMAGE_MODELS[photorealProvider] ||
      '',
  ).trim();
  const photorealEndpoint = String(
    rawOptions.photorealEndpoint || fileConfig.photorealEndpoint || '',
  ).trim();
  const photorealCmd = String(
    rawOptions.photorealCmd || fileConfig.photorealCmd || process.env.STUDIO_PHOTOREAL_CMD || '',
  ).trim();
  const photorealLabel = String(
    rawOptions.photorealLabel ||
      fileConfig.photorealLabel ||
      process.env.STUDIO_PHOTOREAL_LABEL ||
      (photorealCmd
        ? 'Custom Image AI'
        : photorealModel || (photorealProvider ? DEFAULT_IMAGE_MODELS[photorealProvider] || photorealProvider : '')),
  ).trim();
  const photorealEnabled = Boolean(
    photorealCmd || ((photorealProvider === 'gemini' || photorealProvider === 'openai') && photorealApiKey),
  );
  const frameCmd = String(
    rawOptions.frameCmd || fileConfig.frameCmd || process.env.STUDIO_FRAME_CMD || '',
  ).trim();
  const frameEnabled = Boolean(frameCmd);
  // Cycles command / binary are intentionally restricted to CLI flags and env
  // (never read from project `studio.json`, which can be updated via POST /project/files).
  // Source precedence: explicit rawOptions > process.env.
  const cliCyclesCmd = String(rawOptions.cyclesCmd || '').trim();
  const cliBlenderBin = String(rawOptions.blenderBin || '').trim();
  const envCyclesCmd = String(process.env.STUDIO_CYCLES_CMD || '').trim();
  const envBlenderBin = String(process.env.STUDIO_BLENDER_BIN || '').trim();
  let cyclesCmd = '';
  let blenderBin = '';
  if (cliCyclesCmd || cliBlenderBin) {
    cyclesCmd = cliCyclesCmd;
    blenderBin = cliBlenderBin;
  } else {
    cyclesCmd = envCyclesCmd;
    blenderBin = envBlenderBin;
  }
  const cyclesLabel = String(
    rawOptions.cyclesLabel ||
      process.env.STUDIO_CYCLES_LABEL ||
      (cyclesCmd ? 'Custom Cycles' : 'Blender Cycles'),
  ).trim();
  const cyclesEnabled = Boolean(cyclesCmd || blenderBin);
  let cyclesInFlight = false;
  const serveStatic = rawOptions.serveStatic ? path.resolve(rawOptions.serveStatic) : null;
  const rawCorsOrigin = rawOptions.corsOrigin || fileConfig.corsOrigin || null;
  const displayCorsOrigins = rawCorsOrigin
    ? String(rawCorsOrigin)
        .split(',')
        .map((s) => s.trim().replace(/\/+$/, ''))
        .filter(Boolean)
    : [];
  const allowedCorsOrigins = displayCorsOrigins.map((s) => (s === '*' ? '*' : s.toLowerCase()));
  const watchEnabled = Boolean(rawOptions.watch ?? fileConfig.watch ?? false);
  const engine = rawOptions.engine || 'node';
  const limitsProfile = rawOptions.limitsProfile || 'studio';
  const proceduralTextures = rawOptions.proceduralTextures || 'defer';
  const compress = rawOptions.compress || 'none';
  const batchStatic = rawOptions.batchStatic || 'off';
  const assetDir = rawOptions.assetDir ? path.resolve(rawOptions.assetDir) : null;
  const configExports = Array.isArray(fileConfig.exports) ? fileConfig.exports : [];
  const extraExports = [...configExports, ...(Array.isArray(rawOptions.exports) ? rawOptions.exports : [])];
  const hasExplicitTitle = Boolean(rawOptions.title || fileConfig.title);
  const hasExplicitSubtitle = rawOptions.subtitle !== undefined || fileConfig.subtitle !== undefined;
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
  const contextPath = path.join(studioDir, 'context.json');
  const bookmarksPath = path.join(studioDir, 'bookmarks.json');
  fs.mkdirSync(versionsDir, {recursive: true});

  let savedBookmarks = [];
  if (fs.existsSync(bookmarksPath)) {
    try {
      const parsedBm = JSON.parse(fs.readFileSync(bookmarksPath, 'utf8'));
      if (Array.isArray(parsedBm)) {
        savedBookmarks = parsedBm.map((b) => sanitizeSavedBookmark(b)).filter(Boolean);
      }
    } catch {
      // Ignore malformed bookmarks.json so the bridge still starts cleanly.
    }
  }

  let viewerContext = {
    selection: [],
    hitPoint: null,
    camera: null,
    prompt: '',
    updatedAt: null,
  };
  if (fs.existsSync(contextPath)) {
    try {
      const parsedCtx = JSON.parse(fs.readFileSync(contextPath, 'utf8'));
      if (parsedCtx && typeof parsedCtx === 'object') {
        viewerContext = {
          selection: Array.isArray(parsedCtx.selection) ? parsedCtx.selection.map(String).slice(0, 64) : [],
          hitPoint:
            Array.isArray(parsedCtx.hitPoint) &&
            parsedCtx.hitPoint.length === 3 &&
            parsedCtx.hitPoint.every((v) => typeof v === 'number' && Number.isFinite(v))
              ? parsedCtx.hitPoint
              : null,
          camera: parsedCtx.camera && typeof parsedCtx.camera === 'object' ? parsedCtx.camera : null,
          prompt: typeof parsedCtx.prompt === 'string' ? parsedCtx.prompt.slice(0, 8192) : '',
          updatedAt: typeof parsedCtx.updatedAt === 'string' ? parsedCtx.updatedAt : null,
        };
      }
    } catch {
      // Ignore corrupt context file.
    }
  }

  function sanitizeViewerContext(raw) {
    const obj = raw && typeof raw === 'object' ? raw : {};
    const selection = Array.isArray(obj.selection)
      ? obj.selection
          .map((s) => String(s || '').trim().slice(0, 256))
          .filter(Boolean)
          .slice(0, 64)
      : [];
    let hitPoint = null;
    if (
      Array.isArray(obj.hitPoint) &&
      obj.hitPoint.length === 3 &&
      obj.hitPoint.every((n) => typeof n === 'number' && Number.isFinite(n))
    ) {
      hitPoint = obj.hitPoint.map((n) => Math.round(n * 1e4) / 1e4);
    } else if (
      obj.hitPoint &&
      typeof obj.hitPoint === 'object' &&
      typeof obj.hitPoint.x === 'number' &&
      typeof obj.hitPoint.y === 'number' &&
      typeof obj.hitPoint.z === 'number' &&
      Number.isFinite(obj.hitPoint.x) &&
      Number.isFinite(obj.hitPoint.y) &&
      Number.isFinite(obj.hitPoint.z)
    ) {
      hitPoint = [obj.hitPoint.x, obj.hitPoint.y, obj.hitPoint.z].map((n) => Math.round(n * 1e4) / 1e4);
    }
    let camera = null;
    if (obj.camera && typeof obj.camera === 'object') {
      const cam = {};
      if (typeof obj.camera.orbit === 'string' && obj.camera.orbit.trim()) {
        cam.orbit = obj.camera.orbit.trim().slice(0, 128);
      }
      if (typeof obj.camera.target === 'string' && obj.camera.target.trim()) {
        cam.target = obj.camera.target.trim().slice(0, 128);
      }
      if (typeof obj.camera.fieldOfView === 'string' && obj.camera.fieldOfView.trim()) {
        cam.fieldOfView = obj.camera.fieldOfView.trim().slice(0, 64);
      }
      if (typeof obj.camera.navigation === 'string' && obj.camera.navigation.trim()) {
        cam.navigation = obj.camera.navigation.trim().slice(0, 32);
      }
      if (typeof obj.camera.bookmark === 'string' && obj.camera.bookmark.trim()) {
        cam.bookmark = obj.camera.bookmark.trim().slice(0, 128);
      }
      if (Object.keys(cam).length) camera = cam;
    }
    const prompt = typeof obj.prompt === 'string' ? obj.prompt.slice(0, 8192) : '';
    return {
      selection,
      hitPoint,
      camera,
      prompt,
      updatedAt: new Date().toISOString(),
    };
  }

  function saveViewerContext(nextCtx) {
    viewerContext = nextCtx;
    try {
      fs.writeFileSync(contextPath, JSON.stringify(viewerContext, null, 2) + '\n', 'utf8');
    } catch {
      // Non-fatal if context file cannot be written.
    }
  }

  function persistSavedBookmarks(nextList) {
    savedBookmarks = nextList;
    fs.mkdirSync(studioDir, {recursive: true});
    fs.writeFileSync(bookmarksPath, JSON.stringify(savedBookmarks, null, 2) + '\n', 'utf8');
  }

  const projectSubscribers = new Set();
  const sseKeepaliveTimers = new Set();
  const pendingCaptures = new Map();
  let projectEventSeq = 0;

  function broadcastProjectEvent(ev) {
    const payload = {
      ...ev,
      seq: ++projectEventSeq,
      timestamp: new Date().toISOString(),
    };
    const frame = `data: ${JSON.stringify(payload)}\n\n`;
    for (const sub of projectSubscribers) {
      try {
        sub.write(frame);
      } catch {
        projectSubscribers.delete(sub);
      }
    }
  }

  const suppressedEntries = new Map();
  function recordSuppressedEntries(extraEntry = null) {
    suppressedEntries.clear();
    const preferred = ['scene.js', 'main.js', 'src/main.js', 'src/scene.js', 'index.js'];
    for (const rel of preferred) {
      const abs = path.join(projectDir, rel);
      if (fs.existsSync(abs)) {
        const h = sha256File(abs);
        if (h) suppressedEntries.set(toPosix(rel), h);
      }
    }
    for (const f of listProjectFiles(projectDir, 2, 200)) {
      if (/\.m?js$/i.test(f.path)) {
        const h = sha256File(path.join(projectDir, f.path));
        if (h) suppressedEntries.set(toPosix(f.path), h);
      }
    }
    if (extraEntry) {
      const abs = path.join(projectDir, extraEntry);
      if (fs.existsSync(abs)) {
        const h = sha256File(abs);
        if (h) suppressedEntries.set(toPosix(extraEntry), h);
      }
    }
  }

  function detectEntryIfActive() {
    if (entryFile) return entryFile;
    const detected = autoDetectEntry(projectDir, suppressedEntries);
    if (detected) {
      entryFile = detected;
      suppressedEntries.clear();
    }
    return entryFile;
  }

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
  if (
    manifest.versions.length > 0 &&
    !manifest.versions.some((v) => v && v.id === manifest.activeVersionId)
  ) {
    manifest.activeVersionId = manifest.versions[manifest.versions.length - 1].id;
  }
  if (!rawOptions.entry && !fileConfig.entry && manifest.activeVersionId) {
    const activeRec = manifest.versions.find((v) => v && v.id === manifest.activeVersionId);
    if (activeRec && !activeRec.entryFile && activeRec.modelFile) {
      recordSuppressedEntries(entryFile);
      entryFile = null;
      if (!rawOptions.model && !fileConfig.model) modelFile = activeRec.modelFile;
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
    const parentId = opts.parentId !== undefined ? opts.parentId : (manifest.activeVersionId || null);
    const id = `v${manifest.nextId++}`;
    const snapDir = path.join(versionsDir, id);
    fs.mkdirSync(snapDir, {recursive: true});
    const record = {
      id,
      label: id,
      parentId,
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
      suppressedEntries.clear();
      entryFile = record.entryFile;
    } else {
      recordSuppressedEntries(entryFile);
      entryFile = null;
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
    } else {
      modelFile = null;
    }
    manifest.activeVersionId = record.id;
    saveManifest();
    restartWatchers();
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
    const tl = glbMeta.threeLive || null;
    const tlCam = tl && tl.camera ? tl.camera : {};
    const tlViewer = tl && tl.viewer ? tl.viewer : {};
    const camera = {};
    const orbit = cliCamera.orbit || configCamera.orbit || configCamera.cameraOrbit || co.cameraOrbit || '';
    const target = cliCamera.target || configCamera.target || configCamera.cameraTarget || co.cameraTarget || '';
    const fov = cliCamera.fieldOfView || configCamera.fieldOfView || co.fieldOfView || '';
    const minFov = configCamera.minFieldOfView || co.minFieldOfView || tlCam.minFieldOfView || '';
    const maxFov = configCamera.maxFieldOfView || co.maxFieldOfView || tlCam.maxFieldOfView || '';
    const minOrbit = cliCamera.minOrbit || configCamera.minOrbit || configCamera.minCameraOrbit || co.minCameraOrbit || '';
    const maxOrbit = cliCamera.maxOrbit || configCamera.maxOrbit || configCamera.maxCameraOrbit || co.maxCameraOrbit || '';
    if (orbit) camera.orbit = orbit;
    if (target) camera.target = target;
    if (fov) camera.fieldOfView = fov;
    if (minFov) camera.minFieldOfView = minFov;
    if (maxFov) camera.maxFieldOfView = maxFov;
    if (minOrbit) camera.minOrbit = minOrbit;
    if (maxOrbit) camera.maxOrbit = maxOrbit;
    const mergedViewer = {...tlViewer, ...viewerConfig};
    const viewerSolar = mergedViewer.solar && typeof mergedViewer.solar === 'object' ? mergedViewer.solar : null;
    const mergedSolar = glbMeta.solar || viewerSolar
      ? {...(glbMeta.solar || {}), ...(viewerSolar || {})}
      : null;
    const hasSolar = Boolean(
      mergedSolar && typeof mergedSolar.latitude === 'number' && Number.isFinite(mergedSolar.latitude),
    );
    const activeRecord = manifest.versions.find((v) => v.id === manifest.activeVersionId);
    const effectiveTitle = hasExplicitTitle ? title : ((tl && tl.title) || title);
    const effectiveSubtitle = hasExplicitSubtitle ? subtitle : ((tl && tl.subtitle) || subtitle);
    return {
      title: effectiveTitle,
      subtitle: effectiveSubtitle,
      entryFile,
      modelFile,
      hasPatches: fs.existsSync(path.join(projectDir, PATCHES_REL_PATH)),
      pendingPatches: readPendingPatches(activeRecord),
      modelBytes: absModel ? fileSize(absModel) : 0,
      glbUrl: activeGlbUrl(),
      meshCount: glbMeta.meshCount,
      triCount: glbMeta.triCount,
      camera: Object.keys(camera).length ? camera : null,
      viewer: Object.keys(mergedViewer).length ? mergedViewer : null,
      hasSolar,
      solar: hasSolar ? mergedSolar : null,
      hasBookmarks: glbMeta.hasBookmarks || savedBookmarks.length > 0,
      bookmarkNames: mergeBookmarkNames(glbMeta.bookmarkNames, savedBookmarks),
      savedBookmarks,
      layerNames: glbMeta.layerNames,
      checks: latestChecks,
      exports: buildExportsList(),
      files,
      activeVersionId: manifest.activeVersionId,
      versions: manifest.versions.map((v, idx) => {
        const mvId = resolveRecordModelVersionId(v);
        const parentId =
          v.parentId !== undefined ? v.parentId : (idx > 0 ? manifest.versions[idx - 1].id : null);
        return {
          id: v.id,
          label: v.label,
          parentId,
          createdAt: v.createdAt,
          summary: v.summary,
          glbUrl: mvId ? `/versions/${encodeURIComponent(mvId)}/model.glb` : null,
          active: v.id === manifest.activeVersionId,
        };
      }),
    };
  }

  function getHealthPayload() {
    const capabilities = [
      'files',
      'versions',
      'patches',
      'context',
      'events',
      'rebuild',
      'bookmarks',
      'camera-relay',
    ];
    if (runner.id !== 'none') {
      capabilities.push('coding-agent');
      capabilities.push('scratch-edit');
    }
    if (watchEnabled) capabilities.push('live-watch');
    if (buildCmd || cliBin) capabilities.push('build');
    if (checkCmd) capabilities.push('checks');
    if (photorealEnabled) capabilities.push('photoreal');
    if (frameEnabled) capabilities.push('auto-frame');
    if (cyclesEnabled) capabilities.push('cycles');
    return {
      ok: true,
      service: 'three-live-studio-bridge',
      version: BRIDGE_VERSION,
      runner: runner.id,
      agent: runner.label,
      watch: watchEnabled,
      corsEnabled: allowedCorsOrigins.length > 0,
      capabilities,
      photoreal: photorealEnabled
        ? {
            provider: photorealCmd ? 'custom' : photorealProvider,
            model: photorealCmd ? '' : photorealModel,
            label: photorealLabel,
          }
        : null,
      cycles: cyclesEnabled
        ? {
            provider: cyclesCmd ? 'custom' : 'blender',
            label: cyclesLabel,
          }
        : null,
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
  let activeRebuild = false;

  // Ephemeral scratch directories for editing demo/standalone scenes without
  // touching `projectDir` (bounded LRU, cleaned up on bridge close).
  const MAX_SCRATCH_DIRS = 8;
  const MAX_SCRATCH_SOURCE_BYTES = 2 * 1024 * 1024;
  const scratchDirs = new Map();

  function sanitizeScratchEntryName(raw) {
    const base = path.basename(String(raw || '').trim() || 'scene.js').replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!base || base === '.' || base === '..') return 'scene.js';
    return base.endsWith('.js') ? base : `${base}.js`;
  }

  function resolveScratchDir(scratchId) {
    const key =
      typeof scratchId === 'string' && /^[a-zA-Z0-9_-]{4,64}$/.test(scratchId.trim())
        ? scratchId.trim()
        : null;
    if (key && scratchDirs.has(key)) {
      const existing = scratchDirs.get(key);
      if (fs.existsSync(existing)) {
        scratchDirs.delete(key);
        scratchDirs.set(key, existing);
        return {dir: existing, persistedKey: key};
      }
      scratchDirs.delete(key);
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'three-live-scratch-'));
    if (key) {
      scratchDirs.set(key, dir);
      while (scratchDirs.size > MAX_SCRATCH_DIRS) {
        const oldestKey = scratchDirs.keys().next().value;
        if (oldestKey === key) break;
        const oldestDir = scratchDirs.get(oldestKey);
        scratchDirs.delete(oldestKey);
        try {
          fs.rmSync(oldestDir, {recursive: true, force: true});
        } catch {
          // Ignore scratch cleanup failure.
        }
      }
    }
    return {dir, persistedKey: key};
  }
  let activeUpload = false;

  function isBusy() {
    return Boolean(activeEditId || activePatch || activeRebuild || activeUpload || cyclesInFlight);
  }

  function currentBridgeUrl() {
    try {
      const addr = server.address();
      if (addr && typeof addr === 'object' && addr.port) {
        const rawHost = addr.address === '0.0.0.0' || addr.address === '::' ? '127.0.0.1' : addr.address;
        const host = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost;
        return `http://${host}:${addr.port}`;
      }
    } catch {
      // Server not listening yet.
    }
    return '';
  }

  function computeWorkspaceHashes() {
    const absEntry = entryFile ? path.join(projectDir, entryFile) : null;
    const absModel = modelFile ? path.join(projectDir, modelFile) : null;
    return {
      entryHash: sha256File(absEntry),
      sourceHash: hashWatchSources(projectDir),
      modelHash: sha256File(absModel),
    };
  }
  let lastWatchedHashes = computeWorkspaceHashes();

  async function triggerExternalRebuild(opts = {}) {
    if (isBusy()) {
      throw new HttpError(409, 'Cannot rebuild while another edit, patch, upload, or rebuild is running');
    }
    activeRebuild = true;
    try {
      ensureBaselineSnapshot();
      detectEntryIfActive();
      if (!modelFile) modelFile = autoDetectModel(projectDir);
      const before = lastWatchedHashes;
      const now = computeWorkspaceHashes();
      const entryChanged = now.entryHash !== before.entryHash;
      const sourceChanged = now.sourceHash !== before.sourceHash;
      const modelChanged = now.modelHash !== before.modelHash;
      const force = Boolean(opts.force);
      const summary =
        typeof opts.summary === 'string' && opts.summary.trim()
          ? opts.summary.trim().slice(0, 72)
          : opts.reason === 'watch'
            ? 'Live reload (file edit)'
            : 'External rebuild';

      if (!force && !entryChanged && !sourceChanged && !modelChanged) {
        return {
          ok: true,
          rebuilt: false,
          changed: false,
          buildMs: 0,
          versionId: manifest.activeVersionId,
          glbUrl: activeGlbUrl(),
          checks: latestChecks,
          project: getProjectPayload(),
        };
      }

      const canBuild = Boolean(
        (buildCmd && suppressedEntries.size === 0) ||
          (entryFile && fs.existsSync(safeResolve(projectDir, entryFile))),
      );
      const shouldBuild =
        canBuild && (force || entryChanged || sourceChanged || !modelChanged || !modelFile);
      let buildMs = 0;
      let rebuilt = false;
      if (shouldBuild) {
        buildMs = await runBuild(() => {});
        rebuilt = true;
      }
      const checks = await runChecks(() => {});
      const after = computeWorkspaceHashes();
      lastWatchedHashes = after;
      const changed =
        force ||
        entryChanged ||
        sourceChanged ||
        modelChanged ||
        after.modelHash !== before.modelHash;

      let versionId = manifest.activeVersionId;
      if (changed) {
        const snap = createSnapshot(summary);
        versionId = snap.id;
      }
      const project = getProjectPayload();
      if (changed) {
        broadcastProjectEvent({
          type: 'project_updated',
          reason: opts.reason || 'rebuild',
          summary,
          versionId,
          glbUrl: project.glbUrl,
          buildMs,
          project,
        });
      }
      return {
        ok: true,
        rebuilt,
        changed,
        buildMs,
        versionId,
        glbUrl: project.glbUrl,
        checks,
        project,
      };
    } finally {
      activeRebuild = false;
      drainPendingWatch();
    }
  }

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

    activeEditId = editId;
    (async () => {
      let tmpDir = null;
      let ephemeralScratchDir = null;
      try {
        if (editReq.scratch === true) {
          const hasScratchSource = typeof editReq.sourceCode === 'string' && editReq.sourceCode.trim().length > 0;
          const scratchEntry = hasScratchSource ? sanitizeScratchEntryName(editReq.entryName) : null;
          const resolved = resolveScratchDir(editReq.scratchId);
          const scratchDir = resolved.dir;
          if (!resolved.persistedKey) ephemeralScratchDir = scratchDir;
          const scratchEntryPath = scratchEntry ? path.join(scratchDir, scratchEntry) : null;
          if (scratchEntryPath) {
            fs.writeFileSync(scratchEntryPath, editReq.sourceCode, 'utf8');
          }
          const entryHashBefore = sha256File(scratchEntryPath);
          const tier = classifyEditTier({
            prompt: editReq.prompt,
            selection: editReq.selection || [],
            mode: hasScratchSource ? editReq.mode || 'auto' : 'patch',
            hasSource: hasScratchSource,
          });
          tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'three-live-studio-'));
          const promptFile = path.join(tmpDir, 'prompt.txt');
          const contextFile = path.join(tmpDir, 'context.json');
          const patchOutFile = path.join(tmpDir, 'patch.json');
          const promptText = buildAgentPrompt(editReq, {
            entryFile: scratchEntry,
            modelFile: null,
            references: [],
            hasPatches: false,
            tier,
            patchOutFile,
          });
          fs.writeFileSync(promptFile, promptText, 'utf8');
          fs.writeFileSync(
            contextFile,
            JSON.stringify(
              {
                editId,
                scratch: true,
                title: typeof editReq.title === 'string' ? editReq.title : '',
                prompt: editReq.prompt,
                selection: editReq.selection || [],
                hitPoint: editReq.hitPoint || null,
                camera: editReq.camera || null,
                mode: editReq.mode || 'auto',
                tier,
                patchOutFile,
                entryFile: scratchEntry,
                modelFile: null,
                references: [],
                patchesFile: null,
              },
              null,
              2,
            ),
            'utf8',
          );
          emit({type: 'status', phase: 'agent', message: `Running ${runner.label || runner.id}...`});
          const spawnArgs = runner.addDirArg ? [...runner.args, runner.addDirArg, tmpDir] : runner.args;
          const agentRes = await runProcess(runner.command, spawnArgs, {
            cwd: scratchDir,
            shell: runner.shell,
            stdin: promptText,
            env: {
              ...process.env,
              STUDIO_EDIT_ID: editId,
              STUDIO_EDIT_MODE: String(editReq.mode || 'auto'),
              STUDIO_EDIT_TIER: tier,
              STUDIO_SCRATCH: '1',
              STUDIO_PROMPT: editReq.prompt,
              STUDIO_PROMPT_FILE: promptFile,
              STUDIO_CONTEXT_FILE: contextFile,
              STUDIO_PATCH_OUT_FILE: patchOutFile,
              STUDIO_PATCHES_FILE: '',
              STUDIO_PROJECT_DIR: scratchDir,
              STUDIO_ENTRY_FILE: scratchEntry || '',
              STUDIO_MODEL_FILE: '',
              STUDIO_BRIDGE_URL: currentBridgeUrl(),
              THREE_LIVE_CLI_BIN: cliBin,
            },
            onLine: (line, stream) => emit({type: 'log', stream, line}),
          });
          if (agentRes.code !== 0) {
            const tail = (agentRes.stderr || agentRes.stdout || '').trim().split('\n').slice(-4).join(' | ');
            throw new Error(`Agent exited with code ${agentRes.code}${tail ? ': ' + tail : ''}`);
          }
          const entryChanged = Boolean(scratchEntryPath && sha256File(scratchEntryPath) !== entryHashBefore);
          let appliedPatch = null;
          if (fs.existsSync(patchOutFile)) {
            try {
              const parsedPatch = JSON.parse(fs.readFileSync(patchOutFile, 'utf8'));
              const cleanPatch = sanitizePatchPayload(parsedPatch);
              if (!cleanPatch) throw new Error('Missing or unsupported patch op');
              renderPatchSnippet(parsedPatch);
              appliedPatch = cleanPatch;
              emit({
                type: 'patch',
                phase: 'patch',
                payload: {...cleanPatch, autoAccept: parsedPatch.autoAccept !== false},
              });
            } catch (patchErr) {
              emit({type: 'log', stream: 'stderr', line: `Ignored invalid patch.json: ${patchErr.message}`});
            }
          }
          const normMode = String(editReq.mode || 'auto').toLowerCase();
          if (appliedPatch && !entryChanged && normMode !== 'full') {
            emit({
              type: 'ready',
              phase: 'done',
              scratch: true,
              fastPatch: true,
              changed: true,
              patch: appliedPatch,
              message: 'Applied fast patch (temporary copy)',
            });
            return;
          }
          if (entryChanged && scratchEntryPath && fs.existsSync(scratchEntryPath)) {
            const updatedSource = fs.readFileSync(scratchEntryPath, 'utf8');
            if (Buffer.byteLength(updatedSource, 'utf8') > MAX_SCRATCH_SOURCE_BYTES) {
              throw new Error('Updated scratch script exceeds size limit');
            }
            emit({
              type: 'ready',
              phase: 'done',
              scratch: true,
              fastPatch: false,
              changed: true,
              sourceCode: updatedSource,
              entryName: scratchEntry,
              message: 'Updated temporary copy',
            });
            return;
          }
          emit({
            type: 'ready',
            phase: 'done',
            scratch: true,
            fastPatch: false,
            changed: false,
            message: 'No file changes',
          });
          return;
        }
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
        const sourceHashBefore = hashWatchSources(projectDir);
        const modelHashBefore = sha256File(absModelBefore);

        emit({type: 'status', phase: 'agent', message: `Running ${runner.label || runner.id}...`});
        const spawnArgs = runner.addDirArg ? [...runner.args, runner.addDirArg, tmpDir] : runner.args;
        const agentRes = await runProcess(runner.command, spawnArgs, {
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
            STUDIO_BRIDGE_URL: currentBridgeUrl(),
            THREE_LIVE_CLI_BIN: cliBin,
          },
          onLine: (line, stream) => emit({type: 'log', stream, line}),
        });
        if (agentRes.code !== 0) {
          const tail = (agentRes.stderr || agentRes.stdout || '').trim().split('\n').slice(-4).join(' | ');
          throw new Error(`Agent exited with code ${agentRes.code}${tail ? ': ' + tail : ''}`);
        }

        detectEntryIfActive();
        if (!modelFile) modelFile = autoDetectModel(projectDir);

        const absEntryAfter = entryFile ? path.join(projectDir, entryFile) : null;
        const absModelAfter = modelFile ? path.join(projectDir, modelFile) : null;
        const entryChanged = sha256File(absEntryAfter) !== entryHashBefore;
        const sourceChangedByAgent = hashWatchSources(projectDir) !== sourceHashBefore;
        const modelChangedByAgent = sha256File(absModelAfter) !== modelHashBefore;

        let appliedPatch = null;
        let renderedPatch = null;
        let rawPatch = null;
        const hadSrcDirBeforePatch = fs.existsSync(path.join(projectDir, 'src'));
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
              if (!hadSrcDirBeforePatch) restartWatchers();
            }
          } catch (patchErr) {
            emit({type: 'log', stream: 'stderr', line: `Ignored invalid patch.json: ${patchErr.message}`});
          }
        }

        const normMode = String(editReq.mode || 'auto').toLowerCase();
        const canFastPatch = Boolean(
          appliedPatch &&
            !entryChanged &&
            !sourceChangedByAgent &&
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
          lastWatchedHashes = computeWorkspaceHashes();
          const project = getProjectPayload();
          broadcastProjectEvent({
            type: 'project_updated',
            reason: 'patch',
            editId,
            patch: appliedPatch,
            rebuilt: false,
            versionId: snap.id,
            glbUrl: project.glbUrl,
            project,
          });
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

        const sourceChanged =
          sourceChangedByAgent || Boolean(renderedPatch) || Boolean(rawPatch && rawPatch.persist !== false);
        const needsRebuild =
          Boolean(
            buildCmd &&
              suppressedEntries.size === 0 &&
              (entryChanged || sourceChanged || !modelChangedByAgent),
          ) ||
          Boolean(
            entryFile &&
              (!absModelAfter ||
                !fs.existsSync(absModelAfter) ||
                ((entryChanged || sourceChanged) &&
                  (!modelChangedByAgent || fileMtimeMs(absEntryAfter) > fileMtimeMs(absModelAfter)))),
          );

        let buildMs = 0;
        if (needsRebuild) {
          buildMs = await runBuild(emit);
        }

        const checks = await runChecks(emit);

        const modelHashFinal = sha256File(modelFile ? path.join(projectDir, modelFile) : null);
        const changed = entryChanged || sourceChanged || modelHashFinal !== modelHashBefore;
        lastWatchedHashes = computeWorkspaceHashes();
        let versionId = manifest.activeVersionId;
        if (changed) {
          const summary = editReq.prompt.trim().slice(0, 72) || 'Edit';
          const snap = createSnapshot(summary);
          versionId = snap.id;
        }
        const project = getProjectPayload();
        if (changed) {
          broadcastProjectEvent({
            type: 'project_updated',
            reason: 'edit',
            editId,
            versionId,
            glbUrl: project.glbUrl,
            buildMs,
            project,
          });
        }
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
        if (ephemeralScratchDir) {
          try {
            fs.rmSync(ephemeralScratchDir, {recursive: true, force: true});
          } catch {
            // Ignore scratch cleanup failure.
          }
        }
        if (editReq.scratch !== true) drainPendingWatch();
      }
    })();

    return job;
  }

  function isOriginAllowed(req) {
    const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (!rawOrigin) return true;
    if (isSameOrigin(rawOrigin, req.headers.host)) return true;
    if (!allowedCorsOrigins.length) return false;
    if (allowedCorsOrigins.includes('*')) return true;
    const normOrigin = rawOrigin.replace(/\/+$/, '').toLowerCase();
    return allowedCorsOrigins.includes(normOrigin);
  }

  function corsHeaders(req) {
    if (!allowedCorsOrigins.length) return {};
    const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const normOrigin = rawOrigin.replace(/\/+$/, '').toLowerCase();
    const isWildcard = allowedCorsOrigins.includes('*');
    const isMatchedCorsOrigin = Boolean(normOrigin && allowedCorsOrigins.includes(normOrigin));
    const matchedOrigin = isWildcard
      ? '*'
      : isMatchedCorsOrigin
        ? rawOrigin
        : !normOrigin && displayCorsOrigins.length === 1
          ? displayCorsOrigins[0]
          : null;
    if (!matchedOrigin) {
      return {Vary: 'Origin, Access-Control-Request-Private-Network'};
    }
    const headers = {
      'Access-Control-Allow-Origin': matchedOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-File-Name, X-File-Kind, X-File-Path, X-File-Activate, X-File-Summary',
      Vary: 'Origin, Access-Control-Request-Private-Network',
    };
    const pnaRequested =
      String(req.headers['access-control-request-private-network'] || '').toLowerCase() === 'true';
    if (pnaRequested && (isWildcard || isMatchedCorsOrigin)) {
      headers['Access-Control-Allow-Private-Network'] = 'true';
    }
    return headers;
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
    if (!isOriginAllowed(req)) {
      throw new HttpError(403, 'Origin not allowed');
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

    if (req.method === 'GET' && pathname === '/context') {
      sendJson(
        res,
        200,
        {
          ok: true,
          context: {
            ...viewerContext,
            activeVersionId: manifest.activeVersionId,
          },
          project: {
            title,
            entryFile,
            modelFile,
            activeVersionId: manifest.activeVersionId,
            glbUrl: activeGlbUrl(),
          },
        },
        cHeaders,
      );
      return;
    }

    if (req.method === 'POST' && pathname === '/context') {
      requireJsonContentType(req);
      const raw = await readBody(req, 64 * 1024);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
      const nextCtx = sanitizeViewerContext(parsed);
      saveViewerContext(nextCtx);
      sendJson(res, 200, {ok: true, context: nextCtx}, cHeaders);
      return;
    }

    if (req.method === 'POST' && pathname === '/context/camera') {
      requireJsonContentType(req);
      const raw = await readBody(req, 64 * 1024);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
      const camera = sanitizeCameraRelayPayload(parsed);
      if (Object.keys(camera).length === 0) {
        throw new HttpError(400, 'Camera relay payload contained no valid fields');
      }
      saveViewerContext({
        ...viewerContext,
        camera: {...(viewerContext.camera || {}), ...camera},
        updatedAt: new Date().toISOString(),
      });
      broadcastProjectEvent({type: 'camera', camera});
      sendJson(res, 200, {ok: true, camera}, cHeaders);
      return;
    }

    if (req.method === 'POST' && pathname === '/context/capture') {
      const hasContentType = Boolean(String(req.headers['content-type'] || '').trim());
      if (hasContentType) requireJsonContentType(req);
      if (projectSubscribers.size === 0) {
        throw new HttpError(503, 'No connected Studio viewport subscribed to /events');
      }
      const raw = await readBody(req, 16 * 1024);
      let parsed = {};
      if (raw.length > 0) {
        try {
          parsed = JSON.parse(raw.toString('utf8'));
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
      }
      const maxDimension = Math.max(128, Math.min(2048, Number(parsed.maxDimension) || 768));
      const mimeType = parsed.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      const requestId = crypto.randomBytes(8).toString('hex');
      const captured = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingCaptures.delete(requestId);
          reject(new HttpError(504, 'Timed out waiting for Studio viewport capture'));
        }, 15000);
        timer.unref();
        pendingCaptures.set(requestId, {resolve, reject, timer});
        broadcastProjectEvent({type: 'capture_request', requestId, maxDimension, mimeType});
      });
      sendJson(res, 200, {ok: true, ...captured}, cHeaders);
      return;
    }

    const capResultMatch = req.method === 'POST' && /^\/context\/capture-result\/([a-f0-9]+)$/i.exec(pathname);
    if (capResultMatch) {
      requireJsonContentType(req);
      const reqId = capResultMatch[1];
      const waiter = pendingCaptures.get(reqId);
      const raw = await readBody(req, 15 * 1024 * 1024);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
      if (!waiter) {
        sendJson(res, 404, {ok: false, error: 'Unknown or expired capture request'}, cHeaders);
        return;
      }
      clearTimeout(waiter.timer);
      pendingCaptures.delete(reqId);
      if (parsed.error) {
        waiter.reject(new HttpError(502, String(parsed.error).slice(0, 280)));
      } else {
        const b64 = String(parsed.imageBase64 || '').trim();
        if (!b64) {
          waiter.reject(new HttpError(400, 'imageBase64 is required'));
        } else {
          waiter.resolve({
            imageBase64: b64,
            mimeType: typeof parsed.mimeType === 'string' && parsed.mimeType ? parsed.mimeType : 'image/png',
            width: Number(parsed.width) || 0,
            height: Number(parsed.height) || 0,
            fovDeg: Number(parsed.fovDeg) || 0,
          });
        }
      }
      sendJson(res, 200, {ok: true}, cHeaders);
      return;
    }

    if (req.method === 'GET' && pathname === '/events') {
      if (projectSubscribers.size >= MAX_PROJECT_SUBSCRIBERS) {
        throw new HttpError(503, 'Too many active event stream subscribers');
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...cHeaders,
      });
      res.write(
        `event: connected\ndata: ${JSON.stringify({
          transport: 'sse',
          watch: watchEnabled,
          activeVersionId: manifest.activeVersionId,
        })}\n\n`,
      );
      projectSubscribers.add(res);
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        clearInterval(keepalive);
        sseKeepaliveTimers.delete(keepalive);
        projectSubscribers.delete(res);
      };
      const keepalive = setInterval(() => {
        try {
          res.write(': keepalive\n\n');
        } catch {
          cleanup();
        }
      }, 25000);
      keepalive.unref();
      sseKeepaliveTimers.add(keepalive);
      req.on('close', cleanup);
      res.on('close', cleanup);
      return;
    }

    if (req.method === 'GET' && pathname === '/project/scene-summary') {
      const absModel = modelFile ? path.join(projectDir, modelFile) : null;
      const summary = extractGlbSceneSummary(absModel, 120);
      sendJson(res, 200, {ok: true, ...summary, camera: viewerContext.camera}, cHeaders);
      return;
    }

    if (req.method === 'POST' && pathname === '/project/frame') {
      requireJsonContentType(req);
      if (!frameEnabled) {
        throw new HttpError(
          501,
          'Bridge auto-framing is not configured. Start with --frame-cmd "<cmd>" or configure a Direct API key in AI Settings.',
        );
      }
      const raw = await readBody(req, 20 * 1024 * 1024);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
      const imageBase64 = String(parsed.imageBase64 || '').trim();
      if (!imageBase64) throw new HttpError(400, 'imageBase64 is required');
      const mimeType = parsed.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      const ext = mimeType === 'image/jpeg' ? 'jpg' : 'png';
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-frame-'));
      const inFile = path.join(tmpDir, `input.${ext}`);
      const ctxFile = path.join(tmpDir, 'context.json');
      const outFile = path.join(tmpDir, 'output.json');
      try {
        fs.writeFileSync(inFile, Buffer.from(imageBase64, 'base64'));
        const contextPayload = {
          systemPrompt: buildAutoFrameSystemPrompt(),
          step: Number(parsed.step) || 1,
          maxSteps: Number(parsed.maxSteps) || 4,
          navigation: parsed.navigation || 'orbit',
          orbit: parsed.orbit || '',
          target: parsed.target || '',
          fovDeg: parsed.fovDeg,
          orientation: parsed.orientation === 'portrait' ? 'portrait' : 'landscape',
          aspectRatio:
            typeof parsed.aspectRatio === 'string' && parsed.aspectRatio.trim()
              ? parsed.aspectRatio.trim().slice(0, 16)
              : parsed.orientation === 'portrait'
                ? '3:4'
                : '4:3',
          activeBookmark: parsed.activeBookmark || '',
          selection: Array.isArray(parsed.selection) ? parsed.selection : [],
          history: Array.isArray(parsed.history) ? parsed.history : [],
          sceneSummary: parsed.sceneSummary || null,
        };
        fs.writeFileSync(ctxFile, JSON.stringify(contextPayload, null, 2), 'utf8');
        const result = await runProcess(frameCmd, [], {
          cwd: projectDir,
          shell: true,
          stdin: JSON.stringify(contextPayload),
          env: {
            ...process.env,
            STUDIO_PROJECT_DIR: projectDir,
            STUDIO_FRAME_IN_FILE: inFile,
            STUDIO_FRAME_CONTEXT_FILE: ctxFile,
            STUDIO_FRAME_OUT_FILE: outFile,
            STUDIO_FRAME_MIME_TYPE: mimeType,
          },
        });
        if (result.code !== 0) {
          const errDetail = (result.stderr || result.stdout || `exit code ${result.code}`).trim().slice(0, 280);
          throw new HttpError(502, `Auto-frame command failed: ${errDetail}`);
        }
        const rawOut = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : result.stdout;
        const proposal = parseAutoFrameResponse(String(rawOut || ''));
        sendJson(res, 200, {ok: true, proposal}, cHeaders);
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(502, (err && err.message) || 'Auto-frame failed');
      } finally {
        fs.rmSync(tmpDir, {recursive: true, force: true});
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/project/bookmarks') {
      requireJsonContentType(req);
      const raw = await readBody(req, 64 * 1024);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
      const entry = sanitizeSavedBookmark(parsed);
      if (!entry) {
        throw new HttpError(400, 'Bookmark requires a non-empty name');
      }
      const existed = savedBookmarks.some((b) => b.name.toLowerCase() === entry.name.toLowerCase());
      const next = upsertSavedBookmark(savedBookmarks, entry);
      persistSavedBookmarks(next);
      const absModel = modelFile ? path.join(projectDir, modelFile) : null;
      const glbMeta = inspectGlbMetadata(absModel);
      const bookmarkNames = mergeBookmarkNames(glbMeta.bookmarkNames, savedBookmarks);
      broadcastProjectEvent({type: 'bookmarks', bookmarkNames, savedBookmarks});
      sendJson(res, 200, {ok: true, updated: existed, bookmark: entry, savedBookmarks, bookmarkNames}, cHeaders);
      return;
    }

    if (req.method === 'POST' && pathname === '/project/rebuild') {
      const hasContentType = Boolean(String(req.headers['content-type'] || '').trim());
      if (hasContentType) requireJsonContentType(req);
      const raw = await readBody(req, 64 * 1024);
      let parsed = {};
      if (raw.length > 0) {
        requireJsonContentType(req);
        try {
          parsed = JSON.parse(raw.toString('utf8'));
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
      }
      const result = await triggerExternalRebuild({
        force: parsed.force !== false,
        summary: parsed.summary,
        reason: 'rebuild',
      });
      sendJson(res, 200, result, cHeaders);
      return;
    }

    if (req.method === 'POST' && pathname === '/project/photoreal') {
      requireJsonContentType(req);
      if (!photorealEnabled) {
        throw new HttpError(
          501,
          'Bridge photoreal rendering is not configured. Start with --photoreal-provider gemini|openai and STUDIO_PHOTOREAL_API_KEY, --photoreal-cmd "<cmd>", or configure Image AI in Settings.',
        );
      }
      const raw = await readBody(req, 25 * 1024 * 1024);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
      const imageBase64 = String(parsed.imageBase64 || '').trim();
      const mimeType = String(parsed.mimeType || 'image/png').trim() || 'image/png';
      const prompt = appendPhotoPromptTweak(parsed.prompt, parsed.tweak);
      if (!imageBase64) throw new HttpError(400, 'imageBase64 is required');
      if (!prompt) throw new HttpError(400, 'prompt is required');

      if (photorealCmd) {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-photoreal-'));
        const inFile = path.join(tmpDir, 'input.png');
        const outFile = path.join(tmpDir, 'output.png');
        const promptFile = path.join(tmpDir, 'prompt.txt');
        try {
          fs.writeFileSync(inFile, Buffer.from(imageBase64, 'base64'));
          fs.writeFileSync(promptFile, prompt, 'utf8');
          const result = await runProcess(photorealCmd, [], {
            cwd: projectDir,
            shell: true,
            stdin: prompt,
            env: {
              ...process.env,
              STUDIO_PROJECT_DIR: projectDir,
              STUDIO_PHOTO_IN_FILE: inFile,
              STUDIO_PHOTO_OUT_FILE: outFile,
              STUDIO_PHOTO_PROMPT_FILE: promptFile,
              STUDIO_PHOTO_MIME_TYPE: mimeType,
            },
          });
          if (result.code !== 0) {
            const errDetail = (result.stderr || result.stdout || `exit code ${result.code}`).trim().slice(0, 280);
            throw new HttpError(502, `Photoreal command failed: ${errDetail}`);
          }
          if (!fs.existsSync(outFile)) {
            throw new HttpError(502, 'Photoreal command did not write STUDIO_PHOTO_OUT_FILE');
          }
          const outBuf = fs.readFileSync(outFile);
          if (!outBuf.length) {
            throw new HttpError(502, 'Photoreal command produced an empty image');
          }
          sendJson(
            res,
            200,
            {
              ok: true,
              provider: 'custom',
              model: photorealLabel,
              mimeType: 'image/png',
              imageBase64: outBuf.toString('base64'),
            },
            cHeaders,
          );
        } finally {
          fs.rmSync(tmpDir, {recursive: true, force: true});
        }
        return;
      }

      const model =
        String(parsed.model || '').trim() ||
        photorealModel ||
        DEFAULT_IMAGE_MODELS[photorealProvider];
      let outBase64 = '';
      let outMime = 'image/png';
      if (photorealProvider === 'gemini') {
        const endpoint =
          photorealEndpoint ||
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        const upRes = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': photorealApiKey,
          },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {inlineData: {mimeType, data: imageBase64}},
                  {text: prompt},
                ],
              },
            ],
            generationConfig: {responseModalities: ['IMAGE', 'TEXT']},
          }),
        });
        if (!upRes.ok) {
          const errText = await upRes.text().catch(() => '');
          throw new HttpError(502, `Gemini photoreal HTTP ${upRes.status}: ${errText.slice(0, 240)}`);
        }
        const json = await upRes.json();
        const parts = json?.candidates?.[0]?.content?.parts || [];
        for (const p of parts) {
          const inline = p && (p.inlineData || p.inline_data);
          if (inline && inline.data) {
            outBase64 = String(inline.data);
            outMime = String(inline.mimeType || inline.mime_type || 'image/png');
            break;
          }
        }
        if (!outBase64) {
          throw new HttpError(502, 'Gemini response contained no generated image');
        }
      } else {
        const endpoint = photorealEndpoint || 'https://api.openai.com/v1/images/edits';
        const form = new FormData();
        form.append('model', model);
        form.append('prompt', prompt);
        form.append('image', new Blob([Buffer.from(imageBase64, 'base64')], {type: mimeType}), 'viewport.png');
        const upRes = await fetch(endpoint, {
          method: 'POST',
          headers: {Authorization: `Bearer ${photorealApiKey}`},
          body: form,
        });
        if (!upRes.ok) {
          const errText = await upRes.text().catch(() => '');
          throw new HttpError(502, `OpenAI photoreal HTTP ${upRes.status}: ${errText.slice(0, 240)}`);
        }
        const json = await upRes.json();
        const first = Array.isArray(json?.data) ? json.data[0] : null;
        if (first && first.b64_json) {
          outBase64 = String(first.b64_json);
        } else if (first && first.url) {
          const imgRes = await fetch(first.url);
          if (!imgRes.ok) throw new HttpError(502, `Failed to fetch generated image (${imgRes.status})`);
          outBase64 = Buffer.from(await imgRes.arrayBuffer()).toString('base64');
          outMime = imgRes.headers.get('content-type') || 'image/png';
        } else {
          throw new HttpError(502, 'OpenAI response contained no generated image');
        }
      }
      sendJson(
        res,
        200,
        {ok: true, provider: photorealProvider, model, mimeType: outMime, imageBase64: outBase64},
        cHeaders,
      );
      return;
    }

    if (req.method === 'POST' && pathname === '/project/render-cycles') {
      requireJsonContentType(req);
      if (!cyclesEnabled) {
        throw new HttpError(
          501,
          'Bridge Cycles rendering is not configured. Start with --blender-bin blender (or --cycles-cmd "<cmd>").',
        );
      }
      if (isBusy()) {
        throw new HttpError(
          409,
          cyclesInFlight ? 'A Cycles render is already in progress' : 'Project is busy (edit, rebuild, or upload in progress)',
        );
      }
      const raw = await readBody(req, 1024 * 1024);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new HttpError(400, 'Request body must be a JSON object');
      }
      if (!modelFile) {
        throw new HttpError(400, 'No compiled model is available to render');
      }
      const absModel = safeResolve(projectDir, modelFile);
      if (!fs.existsSync(absModel) || !fs.statSync(absModel).isFile()) {
        throw new HttpError(400, 'Compiled model file does not exist on disk');
      }
      const clampNum = (v, lo, hi, def) => {
        if (v === undefined || v === null || v === '') return def;
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          throw new HttpError(400, 'Numeric Cycles parameter must be a finite number');
        }
        return Math.max(lo, Math.min(hi, v));
      };
      const parseVec3 = (v, name) => {
        if (v === undefined || v === null) return null;
        if (
          !Array.isArray(v) ||
          v.length !== 3 ||
          !v.every((n) => typeof n === 'number' && Number.isFinite(n))
        ) {
          throw new HttpError(400, `${name} must be an array of 3 finite numbers`);
        }
        return [v[0], v[1], v[2]];
      };
      const parseAngleRad = (tok) => {
        const s = String(tok || '').trim().toLowerCase();
        if (!s) return null;
        if (s.endsWith('rad')) {
          const body = s.slice(0, -3).trim();
          if (!body) return null;
          const n = Number(body);
          return Number.isFinite(n) ? n : null;
        }
        if (s.endsWith('deg')) {
          const body = s.slice(0, -3).trim();
          if (!body) return null;
          const n = Number(body);
          return Number.isFinite(n) ? (n * Math.PI) / 180 : null;
        }
        const n = Number(s);
        return Number.isFinite(n) ? (n * Math.PI) / 180 : null;
      };
      const parseMetersTok = (tok) => {
        const s = String(tok || '').trim().toLowerCase();
        if (!s || s === 'auto' || s.endsWith('%')) return null;
        const body = (s.endsWith('m') ? s.slice(0, -1) : s).trim();
        if (!body) return null;
        const n = Number(body);
        return Number.isFinite(n) ? n : null;
      };

      const width = Math.round(clampNum(parsed.width, 64, 4096, 1280));
      const height = Math.round(clampNum(parsed.height, 64, 4096, 960));
      const samples = Math.round(clampNum(parsed.samples, 1, 512, 64));
      const fovDeg = clampNum(parsed.fovDeg, 10, 120, 30);
      const lensShiftY = clampNum(parsed.lensShiftY, -0.5, 0.5, 0);
      const timeoutMs = Math.round(clampNum(parsed.timeoutMs, 1000, 600000, 180000));
      let position = parseVec3(parsed.position, 'position');
      let target = parseVec3(parsed.target, 'target');
      let orbitSpec = null;
      if (!target && typeof parsed.targetStr === 'string') {
        const parts = parsed.targetStr.trim().split(/\s+/).filter(Boolean);
        if (parts.length === 3) {
          const nums = parts.map(parseMetersTok);
          if (nums.every((n) => n !== null)) target = nums;
        }
      }
      if (!position && typeof parsed.orbit === 'string') {
        const parts = parsed.orbit.trim().split(/\s+/).filter(Boolean);
        if (parts.length >= 2) {
          const theta = parseAngleRad(parts[0]);
          const phi = parseAngleRad(parts[1]);
          const r = parts.length >= 3 ? parseMetersTok(parts[2]) : null;
          if (theta !== null && phi !== null) {
            if (target && r !== null && r > 1e-4) {
              position = [
                target[0] + r * Math.sin(phi) * Math.sin(theta),
                target[1] + r * Math.cos(phi),
                target[2] + r * Math.sin(phi) * Math.cos(theta),
              ];
            } else {
              orbitSpec = {theta, phi, radius: r !== null && r > 1e-4 ? r : null};
            }
          }
        }
      }
      let mood = '';
      if (parsed.mood !== undefined && parsed.mood !== null) {
        if (typeof parsed.mood !== 'string') throw new HttpError(400, 'mood must be a string');
        mood = parsed.mood.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
      }
      let timeOfDay = null;
      if (typeof parsed.timeOfDay === 'number' && Number.isFinite(parsed.timeOfDay)) {
        timeOfDay = ((parsed.timeOfDay % 24) + 24) % 24;
      } else if (typeof parsed.timeOfDay === 'string' && parsed.timeOfDay.trim()) {
        timeOfDay = parsed.timeOfDay.trim().slice(0, 40);
      }
      let exposure = null;
      if (typeof parsed.exposure === 'number' && Number.isFinite(parsed.exposure)) {
        exposure = Math.max(0.05, Math.min(8, parsed.exposure));
      }

      if (isBusy()) {
        throw new HttpError(
          409,
          cyclesInFlight ? 'A Cycles render is already in progress' : 'Project is busy (edit, rebuild, or upload in progress)',
        );
      }
      let tmpDir = null;
      const ac = new AbortController();
      const onResClose = () => {
        if (!res.writableEnded) ac.abort();
      };
      res.on('close', onResClose);
      const t0 = Date.now();
      cyclesInFlight = true;
      try {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-cycles-'));
        const reqFile = path.join(tmpDir, 'request.json');
        const outFile = path.join(tmpDir, 'output.png');
        const renderGlbPath = cyclesCmd ? absModel : await maybeDecompressMeshoptGlb(absModel, tmpDir);
        const reqPayload = {
          glbPath: renderGlbPath,
          outputPath: outFile,
          width,
          height,
          samples,
          fovDeg,
          lensShiftY,
          position,
          target,
          orbitSpec,
          mood,
          timeOfDay,
          exposure,
        };
        const reqJson = JSON.stringify(reqPayload, null, 2);
        fs.writeFileSync(reqFile, reqJson, 'utf8');
        let result;
        if (cyclesCmd) {
          result = await runProcess(cyclesCmd, [], {
            cwd: projectDir,
            shell: true,
            timeoutMs,
            signal: ac.signal,
            stdin: reqJson,
            env: {
              ...process.env,
              STUDIO_PROJECT_DIR: projectDir,
              STUDIO_MODEL_FILE: modelFile,
              STUDIO_CYCLES_GLB_FILE: absModel,
              STUDIO_CYCLES_REQUEST_FILE: reqFile,
              STUDIO_CYCLES_OUT_FILE: outFile,
            },
          });
        } else {
          if (!fs.existsSync(CYCLES_SCRIPT_PATH)) {
            throw new HttpError(500, 'cycles_render.py helper script is missing');
          }
          result = await runProcess(
            blenderBin,
            ['-b', '--factory-startup', '--python-exit-code', '1', '-P', CYCLES_SCRIPT_PATH, '--', reqFile],
            {
              cwd: projectDir,
              shell: false,
              timeoutMs,
              signal: ac.signal,
              env: {
                ...process.env,
                STUDIO_PROJECT_DIR: projectDir,
                STUDIO_MODEL_FILE: modelFile,
                STUDIO_CYCLES_GLB_FILE: renderGlbPath,
                STUDIO_CYCLES_REQUEST_FILE: reqFile,
                STUDIO_CYCLES_OUT_FILE: outFile,
              },
            },
          );
        }
        if (result.aborted && res.destroyed) return;
        if (result.timedOut) {
          throw new HttpError(504, `Cycles render timed out after ${Math.round(timeoutMs / 1000)}s`);
        }
        if (result.code !== 0) {
          const errDetail = (result.stderr || result.stdout || `exit code ${result.code}`).trim().slice(-320);
          throw new HttpError(502, `Cycles render failed: ${errDetail}`);
        }
        let stat;
        try {
          stat = fs.lstatSync(outFile);
        } catch {
          throw new HttpError(502, 'Cycles renderer did not write output PNG');
        }
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size < 8) {
          throw new HttpError(502, 'Cycles renderer produced an empty or invalid image');
        }
        if (stat.size > MAX_CYCLES_PNG_BYTES) {
          throw new HttpError(502, 'Cycles render output exceeds 50 MiB limit');
        }
        const outBuf = fs.readFileSync(outFile);
        if (!outBuf.subarray(0, 8).equals(PNG_MAGIC)) {
          throw new HttpError(502, 'Cycles renderer output is not a valid PNG');
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            provider: cyclesCmd ? 'custom' : 'blender',
            label: cyclesLabel,
            mimeType: 'image/png',
            width,
            height,
            samples,
            durationMs: Date.now() - t0,
            imageBase64: outBuf.toString('base64'),
          },
          cHeaders,
        );
      } finally {
        cyclesInFlight = false;
        res.removeListener('close', onResClose);
        if (tmpDir) fs.rmSync(tmpDir, {recursive: true, force: true});
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/project/patches') {
      requireJsonContentType(req);
      if (isBusy()) {
        throw new HttpError(409, 'Cannot save a patch while an edit is running');
      }
      const raw = await readBody(req, 2 * 1024 * 1024);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
      if (isBusy()) {
        throw new HttpError(409, 'Cannot save a patch while an edit is running');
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
        if (!hadSrcDir) restartWatchers();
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
        const nextProject = getProjectPayload();
        lastWatchedHashes = computeWorkspaceHashes();
        broadcastProjectEvent({
          type: 'project_updated',
          reason: 'patch',
          patchId: rendered.id,
          patch: sanitizePatchPayload(parsed),
          versionId: snap.id,
          glbUrl: nextProject.glbUrl,
          rebuilt,
          project: nextProject,
        });
        sendJson(
          res,
          200,
          {
            ok: true,
            patchId: rendered.id,
            patchesFile: PATCHES_REL_PATH,
            rebuilt,
            versionId: snap.id,
            project: nextProject,
          },
          cHeaders,
        );
      } finally {
        activePatch = false;
        drainPendingWatch();
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/project/files') {
      if (isBusy()) {
        throw new HttpError(409, 'Cannot upload files while another operation is running');
      }
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      let items = [];
      let rebuild = url.searchParams.get('rebuild') === '1';
      let uploadSummary = '';

      if (contentType.includes('application/json')) {
        const raw = await readBody(req, MAX_JSON_BYTES);
        let parsed;
        try {
          parsed = JSON.parse(raw.toString('utf8') || '{}');
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
        rebuild = Boolean(parsed.rebuild ?? rebuild);
        if (typeof parsed.summary === 'string' && parsed.summary.trim()) {
          uploadSummary = parsed.summary.trim().slice(0, 72);
        }
        items = Array.isArray(parsed.files) ? parsed.files : [parsed];
      } else {
        const raw = await readBody(req, MAX_UPLOAD_BYTES);
        const headerKind = String(req.headers['x-file-kind'] || '');
        const headerPath = String(req.headers['x-file-path'] || '').trim();
        const headerName = String(
          req.headers['x-file-name'] ||
            (headerPath ? path.basename(headerPath.replace(/\\/g, '/')) : 'upload.bin'),
        );
        const headerActivate = String(req.headers['x-file-activate'] || '').trim().toLowerCase();
        const headerSummary = String(
          req.headers['x-file-summary'] || url.searchParams.get('summary') || '',
        ).trim();
        if (headerSummary) uploadSummary = headerSummary.slice(0, 72);
        items = [
          {
            name: headerName,
            kind: headerKind,
            path: headerPath || undefined,
            buffer: raw,
            activate: headerActivate !== '0' && headerActivate !== 'false',
          },
        ];
      }

      if (items.length === 0) {
        throw new HttpError(400, 'No files provided');
      }
      if (isBusy()) {
        throw new HttpError(409, 'Cannot upload files while another operation is running');
      }
      activeUpload = true;
      const prevEntryFile = entryFile;
      const prevModelFile = modelFile;
      const prevSuppressed = new Map(suppressedEntries);
      const livePatches = path.join(projectDir, PATCHES_REL_PATH);
      const prevPatches = fs.existsSync(livePatches) ? fs.readFileSync(livePatches) : null;
      const fileBackups = new Map();
      const recordBackup = (absPath) => {
        if (fileBackups.has(absPath)) return;
        fileBackups.set(absPath, fs.existsSync(absPath) ? fs.readFileSync(absPath) : null);
      };
      const restoreUploadState = () => {
        for (const [absPath, prevBuf] of fileBackups.entries()) {
          try {
            if (prevBuf !== null) {
              fs.mkdirSync(path.dirname(absPath), {recursive: true});
              fs.writeFileSync(absPath, prevBuf);
            } else if (fs.existsSync(absPath)) {
              fs.unlinkSync(absPath);
            }
          } catch {
            // Ignore cleanup failures during rollback.
          }
        }
        try {
          if (prevPatches !== null) {
            fs.mkdirSync(path.dirname(livePatches), {recursive: true});
            fs.writeFileSync(livePatches, prevPatches);
          } else if (fs.existsSync(livePatches)) {
            fs.unlinkSync(livePatches);
          }
        } catch {
          // Ignore cleanup failures during rollback.
        }
        entryFile = prevEntryFile;
        modelFile = prevModelFile;
        suppressedEntries.clear();
        for (const [k, v] of prevSuppressed.entries()) {
          suppressedEntries.set(k, v);
        }
        lastWatchedHashes = computeWorkspaceHashes();
      };
      try {
        const uploaded = [];
        let touchedScene = false;
        try {
          for (const item of items) {
            const rawName = String(item.name || (item.path ? path.basename(item.path) : '')).trim();
            if (!rawName) throw new HttpError(400, 'File name is required');
            const cleanBase = path.basename(rawName.replace(/\\/g, '/'));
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

            const relTarget = item.path
              ? String(item.path)
              : (item.kind || classifyFile(cleanBase)) === 'reference'
                ? `references/${cleanBase}`
                : cleanBase;
            const absTarget = safeResolve(projectDir, relTarget);
            const relPosix = toPosix(path.relative(projectDir, absTarget));
            if (relPosix === '.studio' || relPosix.startsWith('.studio/')) {
              throw new HttpError(403, 'Cannot overwrite .studio metadata');
            }
            const ext = path.extname(relPosix).toLowerCase();
            recordBackup(absTarget);
            fs.mkdirSync(path.dirname(absTarget), {recursive: true});
            fs.writeFileSync(absTarget, dataBuf);
            uploaded.push({path: relPosix, bytes: dataBuf.length, kind: classifyFile(relPosix)});

            const activate = item.activate !== false;
            if ((ext === '.js' || ext === '.mjs') && activate) {
              const switchingEntry = !entryFile || toPosix(entryFile) !== relPosix;
              const prevEntry = entryFile;
              suppressedEntries.clear();
              entryFile = relPosix;
              if (switchingEntry) {
                // Avoid overwriting an unrelated user-supplied .glb when
                // switching from a binary model or a different script entry.
                const derivedGlb = relPosix.replace(/\.m?js$/i, '.glb');
                if (!modelFile || !prevEntry || toPosix(modelFile) !== toPosix(derivedGlb)) {
                  modelFile = derivedGlb;
                }
                if (fs.existsSync(livePatches)) {
                  try {
                    fs.unlinkSync(livePatches);
                  } catch {
                    // Ignore cleanup failures.
                  }
                }
              }
              touchedScene = true;
            } else if ((ext === '.glb' || ext === '.gltf') && activate) {
              modelFile = relPosix;
              // Switching to an uploaded binary/glTF model must clear any prior
              // JS entry and suppress pre-existing .js files so subsequent
              // rebuilds/--watch/edits never resurrect them and overwrite it.
              recordSuppressedEntries(entryFile);
              entryFile = null;
              if (fs.existsSync(livePatches)) {
                try {
                  fs.unlinkSync(livePatches);
                } catch {
                  // Ignore cleanup failures.
                }
              }
              touchedScene = true;
            }
          }

          if (rebuild && entryFile) {
            const outRel = modelFile || 'model.glb';
            recordBackup(safeResolve(projectDir, outRel));
            try {
              await runBuild(() => {});
            } catch (buildErr) {
              throw new HttpError(
                422,
                buildErr && buildErr.message ? String(buildErr.message) : 'Build failed',
              );
            }
            touchedScene = true;
          }
        } catch (opErr) {
          restoreUploadState();
          throw opErr;
        }
        if (touchedScene) {
          createSnapshot(
            uploadSummary || `Uploaded ${uploaded.map((u) => path.basename(u.path)).join(', ')}`,
          );
        }
        lastWatchedHashes = computeWorkspaceHashes();
        const nextProject = getProjectPayload();
        if (touchedScene) {
          broadcastProjectEvent({
            type: 'project_updated',
            reason: 'upload',
            versionId: manifest.activeVersionId,
            glbUrl: nextProject.glbUrl,
            project: nextProject,
          });
        }
        sendJson(res, 200, {ok: true, uploaded, project: nextProject}, cHeaders);
      } finally {
        activeUpload = false;
        drainPendingWatch();
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/edit') {
      requireJsonContentType(req);
      if (runner.id === 'none') {
        throw new HttpError(
          409,
          'No agent runner configured. Start the bridge with --runner antigravity|claude-code|codex|gemini-cli or --agent-cmd.',
        );
      }
      if (isBusy()) {
        throw new HttpError(409, `An edit (${activeEditId || 'busy'}) is already in progress`);
      }
      const raw = await readBody(req, 4 * 1024 * 1024);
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
      if (parsed.scratch === true) {
        if (parsed.sourceCode !== undefined && typeof parsed.sourceCode !== 'string') {
          throw new HttpError(400, 'sourceCode must be a string');
        }
        if (parsed.sourceCode && Buffer.byteLength(parsed.sourceCode, 'utf8') > MAX_SCRATCH_SOURCE_BYTES) {
          throw new HttpError(413, 'sourceCode exceeds 2 MiB scratch limit');
        }
        if (!String(parsed.sourceCode || '').trim() && String(parsed.mode || '').toLowerCase() === 'full') {
          throw new HttpError(400, 'Open a .js scene script for full edits, or switch Speed to Fast for .glb patches.');
        }
      }
      if (isBusy()) {
        throw new HttpError(409, `An edit (${activeEditId || 'busy'}) is already in progress`);
      }
      const job = createEditJob({...parsed, prompt});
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
      if (isBusy()) {
        throw new HttpError(409, 'Cannot restore while an edit is running');
      }
      const record = restoreSnapshot(restoreMatch[1]);
      lastWatchedHashes = computeWorkspaceHashes();
      const project = getProjectPayload();
      broadcastProjectEvent({
        type: 'project_updated',
        reason: 'restore',
        versionId: record.id,
        glbUrl: project.glbUrl,
        project,
      });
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

  const watchers = [];
  let watchDebounceTimer = null;
  let watchPending = false;

  function isIgnoredWatchPath(filename) {
    if (!filename) return false;
    const norm = toPosix(String(filename));
    const parts = norm.split('/');
    if (parts.some((p) => IGNORED_DIRS.has(p))) return true;
    const base = parts[parts.length - 1] || '';
    if (
      base.startsWith('.studio-composed-') ||
      base.startsWith('.') ||
      base.endsWith('~') ||
      base.endsWith('.tmp') ||
      base === 'studio.json' ||
      base.toLowerCase().endsWith('.studio.json') ||
      base === 'package-lock.json'
    ) {
      return true;
    }
    const ext = path.extname(base).toLowerCase();
    return ext !== '' && !WATCH_EVENT_EXTS.has(ext);
  }

  function drainPendingWatch() {
    if (watchEnabled && watchPending && !isBusy()) {
      watchPending = false;
      scheduleWatchRebuild();
    }
  }

  function scheduleWatchRebuild() {
    if (isBusy()) {
      watchPending = true;
      return;
    }
    if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
    watchDebounceTimer = setTimeout(() => {
      watchDebounceTimer = null;
      if (isBusy()) {
        watchPending = true;
        return;
      }
      triggerExternalRebuild({force: false, reason: 'watch'})
        .catch((err) => {
          broadcastProjectEvent({
            type: 'watch_error',
            message: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => {
          drainPendingWatch();
        });
    }, 300);
    watchDebounceTimer.unref();
  }

  function attachWatcher(dirPath, options, onFsEvent) {
    try {
      const w = options ? fs.watch(dirPath, options, onFsEvent) : fs.watch(dirPath, onFsEvent);
      w.on('error', () => {});
      watchers.push(w);
      return true;
    } catch {
      return false;
    }
  }

  function closeWatchers() {
    while (watchers.length) {
      try {
        watchers.pop().close();
      } catch {
        // Ignore.
      }
    }
  }

  function startWatchers() {
    if (!watchEnabled) return;
    const onFsEvent = (_eventType, filename) => {
      if (isIgnoredWatchPath(filename)) return;
      scheduleWatchRebuild();
    };
    if (attachWatcher(projectDir, {recursive: true}, onFsEvent)) return;
    // Fallback when recursive fs.watch is unavailable: watch project root + non-ignored subdirs.
    const watchSubdirs = (dir, depth) => {
      attachWatcher(dir, null, onFsEvent);
      if (depth >= 3) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, {withFileTypes: true});
      } catch {
        return;
      }
      for (const ent of entries) {
        if (!ent.isDirectory() || IGNORED_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
        watchSubdirs(path.join(dir, ent.name), depth + 1);
      }
    };
    watchSubdirs(projectDir, 0);
  }

  function restartWatchers() {
    if (!watchEnabled) return;
    closeWatchers();
    startWatchers();
  }
  startWatchers();

  function cleanupBridgeResources() {
    if (watchDebounceTimer) {
      clearTimeout(watchDebounceTimer);
      watchDebounceTimer = null;
    }
    closeWatchers();
    for (const t of sseKeepaliveTimers) clearInterval(t);
    sseKeepaliveTimers.clear();
    for (const sub of projectSubscribers) {
      try {
        sub.end();
      } catch {
        // Ignore.
      }
    }
    for (const [, waiter] of pendingCaptures) {
      clearTimeout(waiter.timer);
      waiter.reject(new HttpError(503, 'Bridge closed'));
    }
    pendingCaptures.clear();
    projectSubscribers.clear();
    for (const dir of scratchDirs.values()) {
      try {
        fs.rmSync(dir, {recursive: true, force: true});
      } catch {
        // Ignore scratch cleanup failure.
      }
    }
    scratchDirs.clear();
  }

  server.on('close', cleanupBridgeResources);

  return {
    server,
    projectDir,
    runner,
    watch: watchEnabled,
    corsOrigins: displayCorsOrigins,
    getHealthPayload,
    getProjectPayload,
    triggerExternalRebuild,
    close: cleanupBridgeResources,
  };
}
