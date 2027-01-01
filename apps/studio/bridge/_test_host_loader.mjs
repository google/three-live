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
 * Shared zero-dependency test helper for staging the split Web host module tree
 * (`src/host_functions/web.ts`, `src/host_functions/web/*.ts`, and `src/lib/*.mjs`)
 * into an isolated temporary directory as native ESM (Node 20/22/24), and for
 * reading concatenated host source text across `web`, `android`, and `ios`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {deflateRawSync, inflateRawSync} from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_STUDIO_ROOT = path.resolve(__dirname, '..');

function stripHostTsSyntax(src) {
  return src
    .replace(/^import type\b[^\n]*;\s*$/gm, '')
    .replace(/^export type\b[^\n]*;\s*$/gm, '')
    .replace(/^\}\s*satisfies\s+HostFunctions;\s*$/m, '};')
    .replace(
      /(from\s+['"])(\.\.?\/[^'"]+)\.ts(['"])/g,
      '$1$2.mjs$3',
    );
}

/**
 * Inserts `preamble` immediately after the leading block of comments and
 * `import` declarations so ESM imports remain at the top level while every
 * staged host module receives lexically scoped test globals.
 */
function insertAfterImports(src, preamble) {
  if (!preamble) return src;
  const lines = src.split('\n');
  let i = 0;
  let inBlockComment = false;
  let inImport = false;
  let lastImportEnd = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (inBlockComment) {
      if (trimmed.includes('*/')) inBlockComment = false;
      i += 1;
      continue;
    }
    if (inImport) {
      if (/from\s+['"][^'"]+['"]\s*;?\s*$/.test(trimmed)) {
        inImport = false;
        lastImportEnd = i + 1;
      }
      i += 1;
      continue;
    }
    if (trimmed === '' || trimmed.startsWith('//')) {
      i += 1;
      continue;
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true;
      i += 1;
      continue;
    }
    if (/^import\b/.test(trimmed)) {
      if (/;\s*$/.test(trimmed)) {
        lastImportEnd = i + 1;
      } else {
        inImport = true;
      }
      i += 1;
      continue;
    }
    break;
  }
  lines.splice(lastImportEnd, 0, preamble);
  return lines.join('\n');
}

function copyTree(srcDir, dstDir, transform) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, {recursive: true});
  for (const entry of fs.readdirSync(srcDir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    const srcPath = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      copyTree(srcPath, path.join(dstDir, entry.name), transform);
    } else if (entry.isFile()) {
      transform(srcPath, dstDir, entry.name);
    }
  }
}

/**
 * Stages `src/lib/*.mjs`, `src/host_functions/web.ts`, and
 * `src/host_functions/web/*.ts` into a fresh temp directory as `.mjs` files so
 * each test harness gets an isolated ES module graph with zero npm packages.
 */
export function stageWebHostModule({
  studioRoot = DEFAULT_STUDIO_ROOT,
  prefix = 'studio-web-host-test-',
  modulePreamble = '',
  entrySuffix = '',
} = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const libSrc = path.join(studioRoot, 'src', 'lib');
  const libDst = path.join(tmpDir, 'lib');
  copyTree(libSrc, libDst, (srcPath, dstDir, name) => {
    if (name.endsWith('.mjs') || name.endsWith('.js')) {
      fs.copyFileSync(srcPath, path.join(dstDir, name));
    }
  });

  const hostSrc = path.join(studioRoot, 'src', 'host_functions');
  const hostDst = path.join(tmpDir, 'host_functions');
  fs.mkdirSync(hostDst, {recursive: true});

  const webSubSrc = path.join(hostSrc, 'web');
  const webSubDst = path.join(hostDst, 'web');
  copyTree(webSubSrc, webSubDst, (srcPath, dstDir, name) => {
    if (!/\.(?:ts|mjs|js)$/.test(name)) return;
    const raw = fs.readFileSync(srcPath, 'utf8');
    const converted = insertAfterImports(stripHostTsSyntax(raw), modulePreamble);
    const outName = name.endsWith('.ts') ? name.slice(0, -3) + '.mjs' : name;
    fs.writeFileSync(path.join(dstDir, outName), converted, 'utf8');
  });

  const entryRaw = fs.readFileSync(path.join(hostSrc, 'web.ts'), 'utf8');
  const entryConverted =
    insertAfterImports(stripHostTsSyntax(entryRaw), modulePreamble) +
    (entrySuffix ? '\n' + entrySuffix + '\n' : '');
  const entryPath = path.join(hostDst, 'web.mjs');
  fs.writeFileSync(entryPath, entryConverted, 'utf8');

  return {
    tmpDir,
    hostDir: hostDst,
    libDir: libDst,
    entryPath,
    cleanup() {
      fs.rmSync(tmpDir, {recursive: true, force: true});
    },
  };
}

export const S4A_MIGRATED_HANDLERS = [
  'studio.init',
  'studio.connect',
  'studio.setBridgeUrl',
  'studio.selectBridgeRunner',
  'studio.setBackendMode',
  'studio.setEditSpeedMode',
  'studio.onMeshClick',
  'studio.clearSelection',
  'studio.removeSelection',
  'studio.hideSelectedMeshes',
  'studio.onSceneLoaded',
  'studio.onSceneError',
  'studio.loadDemo',
  'studio.closeProject',
  'studio.reopenBridgeProject',
  'studio.openFromUrl',
];

export const S4B_MIGRATED_HANDLERS = [
  'studio.restoreVersion',
  'studio.undoVersion',
  'studio.onBookmarkChange',
  'studio.selectBookmark',
  'studio.saveBookmarkView',
  'studio.shareLink',
  'studio.openCreateDialog',
  'studio.closeCreateDialog',
  'studio.setCreateMediaWorkflow',
  'studio.setCreatePromptWorkflow',
  'studio.loadStarterScript',
  'studio.compilePastedScript',
  'studio.openScriptModal',
  'studio.closeScriptModal',
  'studio.reloadScriptFromDisk',
  'studio.recompileScript',
  'studio.downloadScript',
];

export const S4C_MIGRATED_HANDLERS = [
  'studio.onCameraChange',
  'studio.setNavigation',
  'studio.levelCamera',
  'studio.setLensMm',
  'studio.setEyeHeight',
  'studio.centerOnSelection',
  'studio.squareUpSelection',
  'studio.resetCamera',
  'studio.cancelAutoFrame',
  'studio.undoFrame',
  'studio.dismissFrameError',
  'studio.setTimeOfDay',
  'studio.setViewOption',
  'studio.resetView',
  'studio.copyPrompt',
  'studio.enterPhotoMode',
  'studio.reframePhoto',
  'studio.exitPhotoMode',
  'studio.setPhotoOrientation',
  'studio.openPhotoAiSettings',
  'studio.openAutoFrameAiSettings',
  'studio.dismissPhotoError',
  'studio.activateAR',
  'studio.exportModel',
  'studio.openUrl',
];

export const S5A_MIGRATED_HANDLERS = [
  'studio.selectDirectProvider',
  'studio.saveDirectSettings',
  'studio.selectPhotoProvider',
  'studio.savePhotoAiSettings',
  'studio.shootPhoto',
  'studio.onPhotoCaptured',
  'studio.photorealRender',
  'studio.renderCycles',
  'studio.savePhoto',
  'studio.sharePhoto',
  'studio.autoFrameShot',
];

export const S5B_MIGRATED_HANDLERS = [
  'studio.clearPendingImage',
  'studio.onEditResult',
  'studio.pickFiles',
  'studio.pickCreateFiles',
  'studio.removeCreateFile',
  'studio.submitCreateFiles',
  'studio.loadSampleAduDrawings',
  'studio.sendEdit',
  'studio.submitCreateFromPrompt',
  'studio.submitCreateFromMedia',
  'studio.openOnPhone',
  'studio.setRoomPreview',
];

export const S5B_HOST_PRIMITIVES = [
  'studio.host.init',
  'studio.host.savePref',
  'studio.host.prepareLoad',
  'studio.host.sceneLoaded',
  'studio.host.openScene',
  'studio.host.snapshot',
  'studio.host.viewport',
  'studio.host.files.save',
  'studio.host.image.prepare',
  'studio.host.keys.migrateLegacy',
  'studio.host.pdf.renderPages',
  'studio.host.text.extractJsBlock',
  'studio.host.text.readBlob',
  'studio.host.text.writeBlob',
  'studio.host.qr.encode',
  'studio.host.roomPreview.set',
];

export function createMockHostEvents({win = null} = {}) {
  const MAX_TYPE_BYTES = 256;
  const MAX_PAYLOAD_BYTES = 256 * 1024;
  const MAX_PAYLOAD_DEPTH = 16;
  const MAX_HELD = 64;
  const MAX_HELD_BYTES = 1024 * 1024;
  const held = [];
  let heldBytes = 0;
  const listeners = [];
  let scheduled = false;

  const depthOf = (value) => {
    if (value === null || typeof value !== 'object') return 0;
    let deepest = 0;
    for (const item of Object.values(value)) {
      deepest = Math.max(deepest, depthOf(item));
    }
    return deepest + 1;
  };

  const take = (index) => {
    const [ev] = held.splice(index, 1);
    heldBytes -= ev.bytes;
    return ev;
  };

  const deliverOne = () => {
    const index = held.findIndex((e) => listeners.some((l) => l.active && l.type === e.type));
    if (index < 0) return false;
    const ev = take(index);
    for (const listener of listeners.slice()) {
      if (!listener.active || listener.type !== ev.type) continue;
      try {
        listener.fn(JSON.parse(ev.json));
      } catch {
        // Isolate per-listener errors, matching host_events.ts / boa_bootstrap_js.rs.
      }
    }
    return true;
  };

  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (deliverOne()) schedule();
    });
  };

  const emitHostEvent = (type, payload) => {
    if (typeof type !== 'string' || !type || Buffer.byteLength(type, 'utf8') > MAX_TYPE_BYTES) {
      return false;
    }
    let json;
    let bytes;
    try {
      json = JSON.stringify(payload ?? null) ?? 'null';
      bytes = Buffer.byteLength(json, 'utf8');
      if (bytes > MAX_PAYLOAD_BYTES) return false;
      if (depthOf(JSON.parse(json)) > MAX_PAYLOAD_DEPTH) return false;
    } catch {
      return false;
    }
    bytes += Buffer.byteLength(type, 'utf8');
    held.push({type, json, bytes});
    heldBytes += bytes;
    while (held.length > MAX_HELD || heldBytes > MAX_HELD_BYTES) {
      take(0);
    }
    schedule();
    return true;
  };

  const onHostEvent = (type, fn) => {
    if (typeof type !== 'string' || !type || typeof fn !== 'function') return () => {};
    const entry = {type, fn, active: true};
    listeners.push(entry);
    schedule();
    return () => {
      if (!entry.active) return;
      entry.active = false;
      const idx = listeners.indexOf(entry);
      if (idx >= 0) listeners.splice(idx, 1);
    };
  };

  const flush = async () => {
    while (deliverOne()) {
      await Promise.resolve();
    }
    await Promise.resolve();
    await Promise.resolve();
  };

  const targetWin = win || (typeof globalThis.window !== 'undefined' ? globalThis.window : null);
  if (targetWin && typeof targetWin === 'object') {
    const early = targetWin.__ae_host_events;
    targetWin.__ae_host_events = {
      push: (...events) => {
        for (const ev of events) {
          if (Array.isArray(ev)) emitHostEvent(ev[0], ev[1]);
        }
      },
    };
    if (Array.isArray(early)) targetWin.__ae_host_events.push(...early);
  }

  return {onHostEvent, emitHostEvent, flush, held, listeners};
}

export function createMockSecureStorage({getOrigin = null} = {}) {
  const fallbackMap = new Map();
  const resolveOrigin = () => {
    if (typeof getOrigin === 'function') return String(getOrigin() || '');
    const loc = globalThis.window && globalThis.window.location;
    return loc && loc.origin && loc.origin !== 'null' ? String(loc.origin) : 'http://127.0.0.1:4310';
  };
  const slot = (key) => {
    const origin = resolveOrigin();
    return '__aether_sec__:' + Buffer.byteLength(origin, 'utf8') + ':' + origin + ':' + key;
  };
  const getRaw = (key) => {
    const s = slot(key);
    if (globalThis.localStorage && typeof globalThis.localStorage.getItem === 'function') {
      return globalThis.localStorage.getItem(s);
    }
    return fallbackMap.has(s) ? fallbackMap.get(s) : null;
  };
  const setRaw = (key, val) => {
    const s = slot(key);
    if (globalThis.localStorage && typeof globalThis.localStorage.setItem === 'function') {
      globalThis.localStorage.setItem(s, val);
    } else {
      fallbackMap.set(s, val);
    }
  };
  const delRaw = (key) => {
    const s = slot(key);
    if (globalThis.localStorage && typeof globalThis.localStorage.removeItem === 'function') {
      globalThis.localStorage.removeItem(s);
    } else {
      fallbackMap.delete(s);
    }
  };
  return {
    async set(key, value, options) {
      if (typeof key !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(key)) throw new TypeError('Invalid secret key');
      if (typeof value !== 'string' || !/^[\x20-\x7e]{1,16384}$/.test(value)) throw new TypeError('Invalid secret value');
      if (!options || !Array.isArray(options.allowedHosts) || options.allowedHosts.length === 0) {
        throw new TypeError('allowedHosts required');
      }
      setRaw(key, JSON.stringify({v: value, h: options.allowedHosts.slice()}));
    },
    async has(key) {
      return getRaw(key) !== null;
    },
    async remove(key) {
      delRaw(key);
    },
    _readEntry(key) {
      const raw = getRaw(key);
      if (!raw) return null;
      try {
        const p = JSON.parse(raw);
        return p && typeof p.v === 'string' && Array.isArray(p.h) ? {value: p.v, allowedHosts: p.h} : null;
      } catch {
        return null;
      }
    },
  };
}

export function createMockBlobs({platform = 'web'} = {}) {
  const entries = new Map();
  const released = new Set();
  let seq = 0;
  return {
    entries,
    released,
    async register(data, options = {}) {
      seq += 1;
      const blobId = 'blob_00000000-0000-4000-8000-' + String(seq).padStart(12, '0');
      const mimeType = String((options && options.mimeType) || (data && data.type) || 'application/octet-stream');
      const name = String((options && options.name) || '');
      const blob = data instanceof Blob ? data : new Blob([data], {type: mimeType});
      const handle = {blobId, mimeType, byteLength: blob.size, name};
      entries.set(blobId, {blob, handle});
      return handle;
    },
    async read(blobId) {
      const e = entries.get(String(blobId || ''));
      return e ? e.blob : null;
    },
    async stat(blobId) {
      const e = entries.get(String(blobId || ''));
      return e ? {...e.handle} : null;
    },
    async release(blobId) {
      const id = String(blobId || '');
      if (entries.delete(id)) released.add(id);
    },
    async url(blobId) {
      const e = entries.get(String(blobId || ''));
      if (!e) return null;
      return platform === 'web' ? 'blob:mock/' + e.handle.blobId : 'aether-blob://' + e.handle.blobId;
    },
  };
}

export async function dispatchFetchWithAetherOptions(baseFetch, url, init, {secureStorage, blobs}) {
  const opts = init && typeof init === 'object' ? {...init} : {};
  const headers = opts.headers && typeof opts.headers === 'object' ? {...opts.headers} : {};
  if (Array.isArray(opts.secretHeaders)) {
    const parsedUrl = new URL(String(url));
    const host = parsedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    for (const ref of opts.secretHeaders) {
      const entry = secureStorage && secureStorage._readEntry ? secureStorage._readEntry(ref.secretKey) : null;
      if (!entry) throw new Error(`Missing secret '${ref.secretKey}'`);
      if (!entry.allowedHosts.includes(host)) {
        const err = new Error(`SecurityError: secret '${ref.secretKey}' not allowed for host '${host}'`);
        err.name = 'SecurityError';
        throw err;
      }
      headers[ref.headerName] = (ref.prefix || '') + entry.value;
    }
    delete opts.secretHeaders;
  }
  if (opts.bodyBlobId && typeof opts.bodyBlobId === 'string') {
    const blob = blobs ? await blobs.read(opts.bodyBlobId) : null;
    if (!blob) throw new Error(`fetch: blob '${opts.bodyBlobId}' was not found`);
    opts.body = blob;
    delete opts.bodyBlobId;
  }
  if (opts.bodyBlobSubstitutions && typeof opts.body === 'string') {
    let body = opts.body;
    for (const [placeholder, spec] of Object.entries(opts.bodyBlobSubstitutions)) {
      const blob = blobs ? await blobs.read(spec.blobId) : null;
      if (!blob) throw new Error(`fetch: blob '${spec.blobId}' was not found`);
      const buf = Buffer.from(await blob.arrayBuffer());
      const rep = spec.encoding === 'base64' ? buf.toString('base64') : buf.toString('utf8');
      body = body.split(placeholder).join(rep);
    }
    opts.body = body;
    delete opts.bodyBlobSubstitutions;
  }
  if (Array.isArray(opts.bodyMultipart)) {
    const form = new FormData();
    for (const part of opts.bodyMultipart) {
      if (part.blobId) {
        const blob = blobs ? await blobs.read(part.blobId) : null;
        if (!blob) throw new Error(`fetch: blob '${part.blobId}' was not found`);
        form.append(part.name, new File([blob], part.filename || 'file', {type: blob.type || 'application/octet-stream'}));
      } else {
        form.append(part.name, String(part.value ?? ''));
      }
    }
    opts.body = form;
    delete opts.bodyMultipart;
  }
  const wantsBlob = opts.responseType === 'blob';
  if ('responseType' in opts) delete opts.responseType;
  if ('maxBytes' in opts) delete opts.maxBytes;
  if (Object.keys(headers).length > 0) opts.headers = headers;
  const res = await baseFetch(url, opts);
  if (!wantsBlob) return res;
  const ct = (res.headers && typeof res.headers.get === 'function' && res.headers.get('content-type')) || 'application/octet-stream';
  let bytes;
  if (typeof res.arrayBuffer === 'function') {
    bytes = new Uint8Array(await res.arrayBuffer());
  } else if (typeof res.text === 'function') {
    bytes = new Uint8Array(Buffer.from(await res.text(), 'utf8'));
  } else if (typeof res.json === 'function') {
    bytes = new Uint8Array(Buffer.from(JSON.stringify(await res.json()), 'utf8'));
  } else {
    bytes = new Uint8Array(0);
  }
  const handle = blobs ? await blobs.register(bytes, {mimeType: ct.split(';')[0].trim()}) : null;
  return {ok: Boolean(res.ok), status: Number(res.status), headers: res.headers, blob: handle};
}

const MAX_LINK_SCRIPT_BYTES = 128 * 1024;
const MAX_LINK_DECODE_BYTES = 256 * 1024;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function fmtOrbitNum(n) {
  const rounded = Number(n.toFixed(4));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * In-memory stand-ins for `@aether/three-live`'s `A7` host functions used by
 * Node test harnesses that stage `web.ts` without the browser custom element.
 */
export function createMockThreeLiveHosts({getViewport = null, blobs = null} = {}) {
  const resolveNode = () => {
    if (typeof getViewport === 'function') return getViewport();
    const doc = globalThis.document;
    if (!doc || typeof doc.querySelector !== 'function') return null;
    return doc.querySelector('ae-three-live') || doc.querySelector('three-live') || null;
  };
  return {
    'threeLive.encodeSceneLink': {
      async run({args} = {}) {
        const code = args && typeof args.code === 'string' ? args.code : '';
        const raw = Buffer.from(code, 'utf8');
        if (raw.byteLength > MAX_LINK_SCRIPT_BYTES) {
          throw new Error('Scene exceeds 128 KB.');
        }
        const deflated = deflateRawSync(raw);
        const b64 = deflated.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const payload = 'z:' + b64;
        return {
          param: 's=' + payload,
          hash: '#s=' + payload,
          payload,
          byteLength: raw.byteLength,
          encodedLength: payload.length,
        };
      },
    },
    'threeLive.decodeSceneLink': {
      async run({args} = {}) {
        let str = args && typeof args.payload === 'string' ? args.payload.trim() : '';
        if (str.startsWith('#')) str = str.slice(1);
        if (str.startsWith('s=')) str = str.slice(2);
        if (!str.startsWith('z:')) throw new Error('Expected z: scene link payload.');
        const b64 = str.slice(2).replace(/=+$/, '');
        if (!b64 || b64.length % 4 === 1 || !BASE64URL_RE.test(b64)) {
          throw new Error('Invalid base64url payload.');
        }
        const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
        const compressed = Buffer.from(b64.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
        const inflated = inflateRawSync(compressed, {maxOutputLength: MAX_LINK_DECODE_BYTES});
        const code = inflated.toString('utf8');
        return {code, byteLength: inflated.byteLength};
      },
    },
    'threeLive.readCamera': {
      async run() {
        const node = resolveNode();
        let orbit = '0deg 90deg 3m';
        const o = node && typeof node.getCameraOrbit === 'function' ? node.getCameraOrbit() : null;
        if (o && Number.isFinite(o.theta) && Number.isFinite(o.phi) && Number.isFinite(o.radius)) {
          const thetaDeg = ((((o.theta * 180) / Math.PI) % 360) + 360) % 360;
          orbit =
            fmtOrbitNum(thetaDeg) +
            'deg ' +
            fmtOrbitNum((o.phi * 180) / Math.PI) +
            'deg ' +
            fmtOrbitNum(o.radius) +
            'm';
        }
        let target = '0.0000m 0.0000m 0.0000m';
        const t = node && typeof node.getCameraTarget === 'function' ? node.getCameraTarget() : null;
        if (t && Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.z)) {
          target = t.x.toFixed(4) + 'm ' + t.y.toFixed(4) + 'm ' + t.z.toFixed(4) + 'm';
        }
        const v = node && node.viewer;
        const rawFov = v && v.camera && Number.isFinite(v.camera.fov) ? Number(v.camera.fov) : NaN;
        const fovDeg = Number.isFinite(rawFov)
          ? rawFov
          : node && typeof node.getFieldOfView === 'function' && Number.isFinite(Number(node.getFieldOfView()))
            ? Number(node.getFieldOfView())
            : 30;
        const rawShift = Number(
          v && Number.isFinite(v.cameraLensShift)
            ? v.cameraLensShift
            : node && Number.isFinite(node.cameraLensShift)
              ? node.cameraLensShift
              : node && typeof node.getAttribute === 'function'
                ? node.getAttribute('camera-lens-shift')
                : 0,
        );
        const lensShift = Number.isFinite(rawShift) ? rawShift : 0;
        const navigationMode =
          node && typeof node.getNavigationMode === 'function'
            ? String(node.getNavigationMode() || 'orbit')
            : node && typeof node.getAttribute === 'function'
              ? String(node.getAttribute('navigation') || 'orbit')
              : 'orbit';
        const out = {orbit, target, fovDeg, lensShift, navigationMode};
        const wt = node && node.walkthroughController;
        if (wt && typeof wt.getPose === 'function') {
          const mode = typeof wt.getMode === 'function' ? String(wt.getMode() || '') : navigationMode;
          if (mode === 'walkthrough' || mode === 'fly') {
            const p = wt.getPose();
            if (p && Array.isArray(p.position) && p.position.length >= 3) {
              const eh = Number.isFinite(p.eyeHeight) ? Number(p.eyeHeight) : 1.68;
              out.walkPose = {
                eyePosition: [Number(p.position[0]), Number(p.position[1]) + eh, Number(p.position[2])],
                ...(Number.isFinite(p.yawDeg) ? {yawDeg: Number(p.yawDeg)} : {}),
                ...(Number.isFinite(p.pitchDeg) ? {pitchDeg: Number(p.pitchDeg)} : {}),
                eyeHeight: eh,
              };
            }
          }
        }
        return out;
      },
    },
    'threeLive.getBounds': {
      async run() {
        const node = resolveNode();
        const b = node && node.viewer && node.viewer.bounds;
        if (b && Array.isArray(b.min) && b.min.length >= 3 && Array.isArray(b.max) && b.max.length >= 3) {
          const min = [Number(b.min[0]), Number(b.min[1]), Number(b.min[2])];
          const max = [Number(b.max[0]), Number(b.max[1]), Number(b.max[2])];
          const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
          const center = [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5];
          const radius = Math.hypot(size[0], size[1], size[2]) * 0.5;
          return {min, max, center, size, radius};
        }
        const dims = node && typeof node.getDimensions === 'function' ? node.getDimensions() : null;
        const c = node && typeof node.getBoundingBoxCenter === 'function' ? node.getBoundingBoxCenter() : null;
        if (dims && c) {
          const size = [Number(dims.x) || 0, Number(dims.y) || 0, Number(dims.z) || 0];
          const center = [Number(c.x) || 0, Number(c.y) || 0, Number(c.z) || 0];
          const min = [center[0] - size[0] * 0.5, center[1] - size[1] * 0.5, center[2] - size[2] * 0.5];
          const max = [center[0] + size[0] * 0.5, center[1] + size[1] * 0.5, center[2] + size[2] * 0.5];
          const radius = Math.hypot(size[0], size[1], size[2]) * 0.5;
          return {min, max, center, size, radius};
        }
        throw new Error('No loaded scene bounds available');
      },
    },
    'threeLive.activateAR': {
      async run() {
        const node = resolveNode();
        if (!node || typeof node.activateAR !== 'function') {
          return {supported: false};
        }
        const res = await node.activateAR();
        return {
          supported: true,
          activated: res && res.started === false ? false : true,
          ...(res && res.reason ? {reason: res.reason} : {}),
          ...(res && res.error ? {error: res.error} : {}),
          ...(res && res.status ? {status: res.status} : {}),
        };
      },
    },
    'threeLive.capturePhoto': {
      async run({args} = {}) {
        const node = resolveNode();
        if (!node) throw new Error('3D viewer is still initializing');
        const opts = (args && args.options && typeof args.options === 'object') ? args.options : {};
        let blob = null;
        if (typeof node.toBlob === 'function') {
          blob = await node.toBlob({
            mimeType: opts.mimeType || 'image/png',
            scale: opts.scale || 2,
            supersample: opts.scale || 2,
            maxDimension: opts.maxDimension || 4096,
          });
        }
        if (!blob && typeof node.toDataURL === 'function') {
          const du = node.toDataURL(opts.mimeType || 'image/png');
          if (typeof du === 'string' && du.startsWith('data:')) {
            const comma = du.indexOf(',');
            const m = du.slice(5, comma).split(';')[0] || 'image/png';
            const buf = Buffer.from(du.slice(comma + 1), 'base64');
            blob = new Blob([buf], {type: m});
          }
        }
        if (!blob) throw new Error('Viewer returned empty photo');
        if (!blobs) throw new Error('Aether.blobs unavailable');
        const handle = await blobs.register(blob, {mimeType: blob.type || 'image/png', name: 'photo.png'});
        const fov = node.viewer && node.viewer.camera && Number.isFinite(node.viewer.camera.fov)
          ? Number(node.viewer.camera.fov)
          : (typeof node.getFieldOfView === 'function' ? Number(node.getFieldOfView()) : 30);
        return {
          blobId: handle.blobId,
          mimeType: handle.mimeType,
          byteLength: handle.byteLength,
          width: Number(opts.width) || 1920,
          height: Number(opts.height) || 1440,
          fovDeg: Number.isFinite(fov) && fov > 0 ? fov : 30,
          visibleNames: [],
          walkPose: null,
        };
      },
    },
    'threeLive.exportModel': {
      async run({args} = {}) {
        const node = resolveNode();
        if (!node) throw new Error('No loaded 3D scene to export');
        const fmt = args && args.format === 'usdz' ? 'usdz' : 'glb';
        const mimeType = fmt === 'usdz' ? 'model/vnd.usdz+zip' : 'model/gltf-binary';
        let data = new Uint8Array([0x67, 0x6c, 0x54, 0x46]);
        if (fmt === 'glb' && typeof node.exportScene === 'function') {
          const b = await node.exportScene({binary: true});
          if (b) data = b;
        }
        if (blobs) {
          return await blobs.register(data, {mimeType, name: 'scene.' + fmt});
        }
        return {blobId: 'blob_00000000-0000-4000-8000-000000000001', mimeType, byteLength: data.byteLength || 0, name: 'scene.' + fmt};
      },
    },
  };
}

/**
 * Builds an in-memory `Aether.router` facade backed by a test harness's `loc`,
 * optional `hist` (`pushState`/`replaceState`/`state`), and optional `winListeners`
 * (`'popstate'` / `'hashchange'`). Mirrors AetherUX `A8` web router semantics.
 */
export function createMockAetherRouter({loc, hist = null, doc = null, addWindowListener = null} = {}) {
  const listeners = new Set();
  let curState = hist && 'state' in hist ? hist.state : null;

  const currentLoc = () => {
    const pathname = (loc && typeof loc.pathname === 'string' && loc.pathname) || '/';
    const search = (loc && typeof loc.search === 'string') ? loc.search : '';
    const hash = (loc && typeof loc.hash === 'string') ? loc.hash : '';
    const origin = (loc && typeof loc.origin === 'string') ? loc.origin : '';
    const href = (loc && typeof loc.href === 'string') ? loc.href : origin + pathname + search + hash;
    const state = hist && 'state' in hist ? hist.state : curState;
    return {pathname, search, hash, origin, href, state: state ? JSON.parse(JSON.stringify(state)) : null};
  };

  const applyUpdate = (opts, push) => {
    const o = opts || {};
    const cur = currentLoc();
    const base = cur.href || 'http://127.0.0.1/';
    let nextUrl;
    try {
      const u = new URL(base);
      if (o.query && typeof o.query === 'object') {
        for (const [k, v] of Object.entries(o.query)) {
          if (v === null) u.searchParams.delete(k);
          else if (v !== undefined) u.searchParams.set(k, String(v));
        }
      }
      if (o.hash !== undefined) {
        if (o.hash === null || o.hash === '') u.hash = '';
        else u.hash = String(o.hash).startsWith('#') ? String(o.hash) : '#' + String(o.hash);
      }
      nextUrl = u.pathname + u.search + u.hash;
      if (loc && !hist) {
        loc.href = u.href;
        loc.pathname = u.pathname;
        loc.search = u.search;
        loc.hash = u.hash;
      }
    } catch {
      return;
    }
    const nextState = o.state === undefined ? cur.state : (o.state === null ? null : JSON.parse(JSON.stringify(o.state)));
    curState = nextState;
    const title = typeof o.title === 'string' ? o.title : '';
    if (doc && title) {
      try { doc.title = title; } catch { /* ignore */ }
    }
    if (hist) {
      if (push && typeof hist.pushState === 'function') {
        hist.pushState(nextState, title, nextUrl);
      } else if (typeof hist.replaceState === 'function') {
        hist.replaceState(nextState, title, nextUrl);
      }
    }
    const updated = currentLoc();
    const source = push ? 'push' : 'replace';
    for (const fn of listeners) fn(updated, {source});
  };

  const notifyPop = () => {
    const updated = currentLoc();
    for (const fn of listeners) fn(updated, {source: 'pop'});
  };
  if (typeof addWindowListener === 'function') {
    addWindowListener('popstate', notifyPop);
  }

  return {
    location: currentLoc,
    pushLocation: (opts) => applyUpdate(opts, true),
    replaceLocation: (opts) => applyUpdate(opts, false),
    onLocationChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emitPop: notifyPop,
  };
}

/**
 * Loads the isolated `src/lib/studio_runtime.mjs` controller from `staged.tmpDir`
 * and returns a combined `handlers` map where the 16 migrated `studio.*` keys
 * delegate to the real shared controller backed by `rawHosts['studio.host.*']`.
 */
export async function attachStudioController({
  staged,
  aetherApi,
  rawHosts,
  router = null,
  getFetch = null,
  subscribe = null,
  setHostsRef = null,
  getViewport = null,
  threeLiveHosts = null,
}) {
  const storeMod = await import(pathToFileURL(path.join(staged.libDir, 'studio_store.mjs')).href);
  const runtimeMod = await import(pathToFileURL(path.join(staged.libDir, 'studio_runtime.mjs')).href);
  const navMod = await import(pathToFileURL(path.join(staged.libDir, 'navigation.mjs')).href);
  storeMod.resetStudioControllerState();
  navMod.clearNavSessionCache();

  const secureStorage = aetherApi.secureStorage || createMockSecureStorage();
  const blobs = aetherApi.blobs || createMockBlobs({platform: 'web'});
  const hostEvents = createMockHostEvents();
  if (!aetherApi.secureStorage) aetherApi.secureStorage = secureStorage;
  if (!aetherApi.blobs) aetherApi.blobs = blobs;
  if (typeof aetherApi.onHostEvent !== 'function') aetherApi.onHostEvent = hostEvents.onHostEvent;
  if (typeof aetherApi.emitHostEvent !== 'function') aetherApi.emitHostEvent = hostEvents.emitHostEvent;
  if (typeof aetherApi.openUrl !== 'function') {
    aetherApi.openUrl = (url) => {
      if (typeof globalThis.window?.open === 'function') {
        globalThis.window.open(String(url), '_blank', 'noopener,noreferrer');
      }
    };
  }
  const tlHosts = threeLiveHosts || createMockThreeLiveHosts({getViewport, blobs});
  if (router && !aetherApi.router) aetherApi.router = router;
  const wrappedDevice = {
    async showFilePicker(opts = {}) {
      const dev =
        aetherApi.device ||
        (globalThis.window && globalThis.window.Aether && globalThis.window.Aether.device) ||
        null;
      if (!dev || typeof dev.showFilePicker !== 'function') {
        throw new Error('File picker unavailable');
      }
      const res = await dev.showFilePicker(opts);
      if (Array.isArray(res)) return res;
      if (res && res.status === 'cancelled') return [];
      if (res && res.status === 'unavailable') throw new Error('File picker unavailable');
      if (res && Array.isArray(res.files)) {
        const handles = [];
        for (const f of res.files) {
          if (!f) continue;
          if (f.blobId) {
            handles.push(f);
            continue;
          }
          const src = f.file || f;
          let mime = String(src.type || f.type || f.mimeType || 'application/octet-stream');
          const name = String(f.name || src.name || 'file');
          let data;
          if (src instanceof Blob) {
            data = src;
          } else if (src.bytes || f.bytes) {
            data = src.bytes || f.bytes;
          } else if (typeof src.arrayBuffer === 'function') {
            data = new Uint8Array(await src.arrayBuffer());
          } else if (typeof src.text === 'function') {
            data = await src.text();
          } else if (typeof f.uri === 'string' && f.uri.startsWith('blob:') && typeof globalThis.fetch === 'function') {
            const r = await globalThis.fetch(f.uri);
            if (r && r.ok && typeof r.blob === 'function') {
              data = await r.blob();
              if (data && data.type) mime = data.type;
            } else {
              data = '';
            }
          } else {
            data = '';
          }
          const handle = await blobs.register(data, {mimeType: mime, name});
          const entry = blobs.entries.get(handle.blobId);
          const actualSize =
            typeof src.size === 'number'
              ? src.size
              : data && typeof data.size === 'number'
                ? data.size
                : handle.byteLength;
          if (entry) entry.handle.byteLength = actualSize;
          if (typeof src.size === 'number') {
            handle.byteLength = src.size;
            handles.push({...handle});
          } else if (typeof f.uri === 'string' && f.uri.startsWith('blob:')) {
            // Preserve unknown-size picker handle; `blobs.stat` reveals `actualSize` at submit time.
            handles.push({...handle, byteLength: 0});
          } else {
            handle.byteLength = actualSize;
            handles.push({...handle});
          }
        }
        return handles;
      }
      return [];
    },
  };
  storeMod.setStudioRuntimeAdapter({
    aether: aetherApi,
    router: router || aetherApi.router || null,
    secureStorage,
    blobs,
    device: wrappedDevice,
    share: typeof aetherApi.share === 'function' ? (o) => aetherApi.share(o) : undefined,
    read: (k) => aetherApi.read(k),
    write: (k, v) => aetherApi.write(k, v),
    batch: (fn) => (typeof aetherApi.batch === 'function' ? aetherApi.batch(fn) : fn()),
    host: (name, args) => {
      const fn = rawHosts[name] || tlHosts[name];
      if (!fn) throw new Error(`Unknown host function: ${name}`);
      return fn.run({args: args || {}});
    },
    fetch: (url, init) => {
      const baseFetch = getFetch ? getFetch() : globalThis.fetch;
      return dispatchFetchWithAetherOptions(baseFetch, url, init, {secureStorage, blobs});
    },
    subscribe: (a, b) => {
      if (typeof subscribe === 'function') return subscribe(a, b);
      if (typeof aetherApi.subscribe === 'function') return aetherApi.subscribe(a, b);
      return () => {};
    },
    onHostEvent: (type, fn) => aetherApi.onHostEvent(type, fn),
    openUrl: (url) => aetherApi.openUrl(url),
  });
  if (typeof storeMod.sreg.applyProject !== 'function') {
    runtimeMod.ensureStudioRuntimeWired();
  }

  const drainIfNotLooping = async () => {
    await hostEvents.flush();
  };

  const merged = {};
  for (const [k, v] of Object.entries(rawHosts)) {
    if (k.startsWith('studio.host.')) {
      merged[k] = v;
    } else {
      merged[k] = {
        run: async (ctx) => {
          const r = await v.run(ctx || {});
          await drainIfNotLooping();
          return r;
        },
      };
    }
  }

  const migrated = {
    'studio.init': {run: () => runtimeMod.bootStudio()},
    'studio.connect': {
      run: ({args} = {}) =>
        runtimeMod.connectBridge(args && args.url !== undefined ? args.url : aetherApi.read('bridgeUrl'), false),
    },
    'studio.setBridgeUrl': {
      run: ({args} = {}) => runtimeMod.setBridgeUrl(args && args.url !== undefined ? args.url : ''),
    },
    'studio.selectBridgeRunner': {
      run: ({args} = {}) => runtimeMod.selectBridgeRunner(args && args.runner !== undefined ? args.runner : 'antigravity'),
    },
    'studio.setBackendMode': {
      run: ({args} = {}) => runtimeMod.setBackendMode(args && args.mode !== undefined ? args.mode : 'bridge'),
    },
    'studio.setEditSpeedMode': {
      run: ({args} = {}) => runtimeMod.setEditSpeedMode(args && args.mode !== undefined ? args.mode : 'auto'),
    },
    'studio.onMeshClick': {run: ({args} = {}) => runtimeMod.onMeshClick(args || {})},
    'studio.clearSelection': {run: () => runtimeMod.clearSelection()},
    'studio.removeSelection': {
      run: ({args} = {}) => runtimeMod.removeSelection(args && args.mesh !== undefined ? args.mesh : ''),
    },
    'studio.hideSelectedMeshes': {run: () => runtimeMod.hideSelectedMeshes()},
    'studio.onSceneLoaded': {run: ({args} = {}) => runtimeMod.onSceneLoaded(args || {})},
    'studio.onSceneError': {run: ({args} = {}) => runtimeMod.onSceneError(args || {})},
    'studio.loadDemo': {run: ({args} = {}) => runtimeMod.loadDemoById(args && args.id, true)},
    'studio.closeProject': {run: () => runtimeMod.closeProject()},
    'studio.reopenBridgeProject': {run: () => runtimeMod.reopenBridgeProject()},
    'studio.openFromUrl': {
      run: ({args} = {}) => runtimeMod.openFromUrl(args && args.url !== undefined ? args.url : ''),
    },
    'studio.restoreVersion': {
      run: ({args} = {}) => runtimeMod.restoreVersion(args && args.versionId !== undefined ? args.versionId : ''),
    },
    'studio.undoVersion': {run: () => runtimeMod.undoVersion()},
    'studio.onBookmarkChange': {run: ({args} = {}) => runtimeMod.onBookmarkChange(args || {})},
    'studio.selectBookmark': {
      run: ({args} = {}) => runtimeMod.selectBookmark(args && args.name !== undefined ? args.name : ''),
    },
    'studio.saveBookmarkView': {
      run: ({args} = {}) => runtimeMod.saveBookmarkView(args && args.name !== undefined ? args.name : ''),
    },
    'studio.shareLink': {run: () => runtimeMod.shareLink()},
    'studio.openCreateDialog': {run: ({args} = {}) => runtimeMod.openCreateDialog(args || {})},
    'studio.closeCreateDialog': {run: () => runtimeMod.closeCreateDialog()},
    'studio.setCreateMediaWorkflow': {
      run: ({args} = {}) =>
        runtimeMod.setCreateMediaWorkflow(args && args.workflow !== undefined ? args.workflow : 'general'),
    },
    'studio.setCreatePromptWorkflow': {
      run: ({args} = {}) =>
        runtimeMod.setCreatePromptWorkflow(args && args.workflow !== undefined ? args.workflow : 'general'),
    },
    'studio.loadStarterScript': {run: () => runtimeMod.loadStarterScript()},
    'studio.compilePastedScript': {run: ({args} = {}) => runtimeMod.compilePastedScript(args || {})},
    'studio.openScriptModal': {run: ({args} = {}) => runtimeMod.openScriptModal(args || {})},
    'studio.closeScriptModal': {run: () => runtimeMod.closeScriptModal()},
    'studio.reloadScriptFromDisk': {run: () => runtimeMod.reloadScriptFromDisk()},
    'studio.recompileScript': {run: ({args} = {}) => runtimeMod.recompileScript(args || {})},
    'studio.downloadScript': {run: ({args} = {}) => runtimeMod.downloadScript(args || {})},
    'studio.onCameraChange': {run: ({args} = {}) => runtimeMod.onCameraChange(args || {})},
    'studio.setNavigation': {run: ({args} = {}) => runtimeMod.setNavigation(args && args.mode)},
    'studio.levelCamera': {run: () => runtimeMod.levelCamera()},
    'studio.setLensMm': {run: ({args} = {}) => runtimeMod.setLensMm(args && args.mm)},
    'studio.setEyeHeight': {run: ({args} = {}) => runtimeMod.setEyeHeight(args && args.meters)},
    'studio.centerOnSelection': {run: () => runtimeMod.centerOnSelection()},
    'studio.squareUpSelection': {run: () => runtimeMod.squareUpSelection()},
    'studio.resetCamera': {run: () => runtimeMod.resetCamera()},
    'studio.cancelAutoFrame': {run: () => runtimeMod.cancelAutoFrame()},
    'studio.undoFrame': {run: () => runtimeMod.undoFrame()},
    'studio.dismissFrameError': {run: () => runtimeMod.dismissFrameError()},
    'studio.setTimeOfDay': {run: ({args} = {}) => runtimeMod.setTimeOfDay(args || {})},
    'studio.setViewOption': {run: ({args} = {}) => runtimeMod.setViewOption(args && args.key, args && args.value)},
    'studio.resetView': {run: () => runtimeMod.resetView()},
    'studio.copyPrompt': {run: () => runtimeMod.copyPrompt()},
    'studio.enterPhotoMode': {run: () => runtimeMod.enterPhotoMode()},
    'studio.reframePhoto': {run: () => runtimeMod.reframePhoto()},
    'studio.exitPhotoMode': {run: () => runtimeMod.exitPhotoMode()},
    'studio.setPhotoOrientation': {run: ({args} = {}) => runtimeMod.setPhotoOrientation(args && args.orientation)},
    'studio.openPhotoAiSettings': {run: () => runtimeMod.openPhotoAiSettings()},
    'studio.openAutoFrameAiSettings': {run: () => runtimeMod.openAutoFrameAiSettings()},
    'studio.dismissPhotoError': {run: () => runtimeMod.dismissPhotoError()},
    'studio.activateAR': {run: () => runtimeMod.activateAR()},
    'studio.exportModel': {run: ({args} = {}) => runtimeMod.exportModel(args && args.format)},
    'studio.openUrl': {run: ({args} = {}) => runtimeMod.openUrl(args || {})},
    'studio.selectDirectProvider': {
      run: ({args} = {}) => runtimeMod.selectDirectProvider(args && args.provider !== undefined ? args.provider : 'gemini'),
    },
    'studio.saveDirectSettings': {run: ({args} = {}) => runtimeMod.saveDirectSettings(args || {})},
    'studio.selectPhotoProvider': {
      run: ({args} = {}) => runtimeMod.selectPhotoProvider(args && args.provider !== undefined ? args.provider : 'gemini'),
    },
    'studio.savePhotoAiSettings': {run: ({args} = {}) => runtimeMod.savePhotoAiSettings(args || {})},
    'studio.shootPhoto': {run: ({args} = {}) => runtimeMod.shootPhoto(args || {})},
    'studio.onPhotoCaptured': {run: ({args} = {}) => runtimeMod.onPhotoCaptured(args || {})},
    'studio.photorealRender': {run: ({args} = {}) => runtimeMod.photorealRender(args || {})},
    'studio.renderCycles': {run: ({args} = {}) => runtimeMod.renderCycles(args || {})},
    'studio.savePhoto': {run: ({args} = {}) => runtimeMod.savePhoto(args || {})},
    'studio.sharePhoto': {run: ({args} = {}) => runtimeMod.sharePhoto(args || {})},
    'studio.autoFrameShot': {run: () => runtimeMod.autoFrameShot()},
    'studio.clearPendingImage': {run: () => runtimeMod.clearPendingImage()},
    'studio.onEditResult': {run: ({args} = {}) => runtimeMod.onEditResult(args || {})},
    'studio.pickFiles': {run: ({args} = {}) => runtimeMod.pickFiles(args || {})},
    'studio.pickCreateFiles': {run: ({args} = {}) => runtimeMod.pickCreateFiles(args || {})},
    'studio.removeCreateFile': {run: ({args} = {}) => runtimeMod.removeCreateFile(args || {})},
    'studio.submitCreateFiles': {run: ({args} = {}) => runtimeMod.submitCreateFiles(args || {})},
    'studio.loadSampleAduDrawings': {run: () => runtimeMod.loadSampleAduDrawings()},
    'studio.sendEdit': {run: () => runtimeMod.sendEdit()},
    'studio.submitCreateFromPrompt': {run: ({args} = {}) => runtimeMod.submitCreateFromPrompt(args || {})},
    'studio.submitCreateFromMedia': {run: ({args} = {}) => runtimeMod.submitCreateFromMedia(args || {})},
    'studio.openOnPhone': {run: ({args} = {}) => runtimeMod.openOnPhone(args || {})},
    'studio.setRoomPreview': {run: ({args} = {}) => runtimeMod.setRoomPreview(args || {})},
    ...tlHosts,
  };
  Object.assign(merged, migrated);
  if (typeof setHostsRef === 'function') setHostsRef(merged);
  if (typeof aetherApi.host !== 'function') {
    aetherApi.host = (name, args = {}) => {
      if (!merged[name]) throw new Error(`Unknown host function: ${name}`);
      return merged[name].run({args});
    };
  }

  return {
    hosts: merged,
    rawHosts,
    runtime: runtimeMod,
    store: storeMod,
    nav: navMod,
    drain: drainIfNotLooping,
    dispose() {
      try { runtimeMod.stopHostEventListener?.(); } catch { /* ignore */ }
      try { storeMod.sctx.navUnsub?.(); } catch { /* ignore */ }
      try { storeMod.sctx.activeProjectUnsub?.(); } catch { /* ignore */ }
      try { storeMod.sctx.activeEditUnsub?.(); } catch { /* ignore */ }
      storeMod.resetStudioControllerState();
      navMod.clearNavSessionCache();
      storeMod.setStudioRuntimeAdapter(null);
    },
  };
}

/**
 * Concatenates all `.mjs` files under `src/lib/` for parity source checks.
 */
export function readSharedLibSource(studioRoot = DEFAULT_STUDIO_ROOT) {
  const libRoot = path.join(studioRoot, 'src', 'lib');
  if (!fs.existsSync(libRoot)) return '';
  return fs
    .readdirSync(libRoot)
    .filter((n) => n.endsWith('.mjs'))
    .sort()
    .map((n) => `// --- lib/${n} ---\n${fs.readFileSync(path.join(libRoot, n), 'utf8')}`)
    .join('\n');
}

/**
 * Concatenates the entry file and sorted companion-directory modules for a host
 * platform (`'web'`, `'android'`, or `'ios'`), mirroring `readStudioJsx()`.
 */
export function readHostSource(platform, studioRoot = DEFAULT_STUDIO_ROOT) {
  const spec = {
    web: {entry: 'web.ts', dir: 'web', ext: '.ts'},
    android: {entry: 'android.kt', dir: 'android', ext: '.kt'},
    ios: {entry: 'ios.swift', dir: 'ios', ext: '.swift'},
  }[platform];
  if (!spec) {
    throw new Error(`Unknown host platform: ${platform}`);
  }
  const hostRoot = path.join(studioRoot, 'src', 'host_functions');
  const parts = [`// --- ${spec.entry} ---\n${fs.readFileSync(path.join(hostRoot, spec.entry), 'utf8')}`];
  const subDir = path.join(hostRoot, spec.dir);
  if (fs.existsSync(subDir)) {
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && entry.name.endsWith(spec.ext)) {
          const rel = path.relative(hostRoot, full).replace(/\\/g, '/');
          parts.push(`// --- ${rel} ---\n${fs.readFileSync(full, 'utf8')}`);
        }
      }
    };
    walk(subDir);
  }
  return parts.join('\n');
}
