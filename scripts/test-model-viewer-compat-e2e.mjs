#!/usr/bin/env node
/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * @fileoverview Live Headless-Chrome Tier 1 + Tier 2 `<model-viewer>` Drop-In
 * Compatibility E2E Harness.
 *
 * Verifies in real Chromium that swapping ONLY the `<script>` tag to
 * `dist/three-live-viewer.min.js` (zero HTML/CSS/JS edits) satisfies the
 * `<model-viewer>` 2.0 contract across 18 scenarios: auto-registration,
 * cross-origin CORS `.glb` loading, `load`/`progress`/`model-visibility`/`error`
 * events, polar zenith `camera-orbit` + `%` radius + `30deg` default FOV,
 * `auto-rotate`, glTF animations (including paused `animationName` switching),
 * `KHR_materials_variants`, Scene Graph `el.model.materials` (including inactive
 * variant materials), `slot="hotspot-*"` projection, `reveal="manual"` +
 * `poster`, hostile CMS `!important` CSS isolation + `::part(...)`, a11y,
 * `toDataURL`/`toBlob`/`getDimensions`/`getBoundingBoxCenter`, `.hdr` IBL, and
 * full JS property surface.
 *
 * Zero external npm dependencies and zero checked-in binary fixtures: valid
 * glTF 2.0 `.glb`, Radiance `.hdr`, and `.svg` fixtures are synthesized in
 * memory at runtime.
 *
 * Usage:
 *   npm run build
 *   node scripts/test-model-viewer-compat-e2e.mjs --swiftshader
 *   node scripts/test-model-viewer-compat-e2e.mjs --dry-run
 *   node scripts/test-model-viewer-compat-e2e.mjs --swiftshader \
 *     --official-mv /path/to/@google/model-viewer/dist/model-viewer.min.js
 */

import {spawn} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export function parseArgs(argv) {
  const cfg = {
    swiftshader: false,
    dryRun: false,
    esm: false,
    chrome: null,
    officialMv: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--swiftshader') cfg.swiftshader = true;
    else if (a === '--dry-run') cfg.dryRun = true;
    else if (a === '--esm') cfg.esm = true;
    else if (a === '--help' || a === '-h') cfg.help = true;
    else if (a === '--chrome' && argv[i + 1]) cfg.chrome = argv[++i];
    else if (a === '--official-mv' && argv[i + 1]) cfg.officialMv = argv[++i];
  }
  return cfg;
}

export function findChrome(explicitPath) {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

// ---------------------------------------------------------------------------
// In-Memory Procedural Fixture Generators (Zero Checked-In Binaries)
// ---------------------------------------------------------------------------

function buildBoxMeshData(sx, sy, sz, ox = 0, oy = 0, oz = 0) {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;
  const faces = [
    {n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]},
    {n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]},
    {n: [0, 1, 0], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]]},
    {n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]]},
    {n: [1, 0, 0], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]]},
    {n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]]},
  ];
  const positions = [];
  const normals = [];
  const indices = [];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let f = 0; f < faces.length; f++) {
    const base = f * 4;
    const {n, v} = faces[f];
    for (const p of v) {
      const x = p[0] + ox;
      const y = p[1] + oy;
      const z = p[2] + oz;
      positions.push(x, y, z);
      normals.push(n[0], n[1], n[2]);
      if (x < min[0]) min[0] = x;
      if (y < min[1]) min[1] = y;
      if (z < min[2]) min[2] = z;
      if (x > max[0]) max[0] = x;
      if (y > max[1]) max[1] = y;
      if (z > max[2]) max[2] = z;
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
    min,
    max,
  };
}

function packGlb(gltfJson, binBuffer) {
  const jsonBufRaw = Buffer.from(JSON.stringify(gltfJson), 'utf8');
  const jsonPad = (4 - (jsonBufRaw.length % 4)) % 4;
  const jsonBuf = jsonPad ? Buffer.concat([jsonBufRaw, Buffer.alloc(jsonPad, 0x20)]) : jsonBufRaw;

  const binPad = (4 - (binBuffer.length % 4)) % 4;
  const binBuf = binPad ? Buffer.concat([binBuffer, Buffer.alloc(binPad, 0x00)]) : binBuffer;

  const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const out = Buffer.alloc(totalLen);
  let off = 0;
  out.writeUInt32LE(0x46546c67, off); off += 4; // 'glTF'
  out.writeUInt32LE(2, off); off += 4;          // version 2
  out.writeUInt32LE(totalLen, off); off += 4;
  out.writeUInt32LE(jsonBuf.length, off); off += 4;
  out.writeUInt32LE(0x4e4f534a, off); off += 4; // 'JSON'
  jsonBuf.copy(out, off); off += jsonBuf.length;
  out.writeUInt32LE(binBuf.length, off); off += 4;
  out.writeUInt32LE(0x004e4942, off); off += 4; // 'BIN\0'
  binBuf.copy(out, off);
  return out;
}

function createBinBuilder() {
  const chunks = [];
  let byteLength = 0;
  return {
    append(typedArray) {
      const pad = (4 - (byteLength % 4)) % 4;
      if (pad) {
        chunks.push(Buffer.alloc(pad));
        byteLength += pad;
      }
      const byteOffset = byteLength;
      const buf = Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
      chunks.push(buf);
      byteLength += buf.length;
      return {byteOffset, byteLength: buf.length};
    },
    finish() {
      return Buffer.concat(chunks, byteLength);
    },
  };
}

/**
 * Generates an unmistakable asymmetric 4-part colored hero `.glb`:
 *   - Gold pedestal base
 *   - Red +X arm
 *   - Green +Y spire
 *   - Blue +Z nose
 */
function generateAsymmetricHeroGlb() {
  const parts = [
    {name: 'Pedestal', color: [0.85, 0.68, 0.22, 1], box: buildBoxMeshData(1.2, 0.25, 0.8, 0, 0.125, 0)},
    {name: 'RedArmX', color: [0.88, 0.14, 0.14, 1], box: buildBoxMeshData(0.7, 0.25, 0.25, 0.45, 0.45, 0)},
    {name: 'GreenSpireY', color: [0.14, 0.78, 0.22, 1], box: buildBoxMeshData(0.25, 0.9, 0.25, 0, 0.7, 0)},
    {name: 'BlueNoseZ', color: [0.14, 0.36, 0.92, 1], box: buildBoxMeshData(0.25, 0.25, 0.6, 0, 0.45, 0.4)},
  ];
  const bin = createBinBuilder();
  const bufferViews = [];
  const accessors = [];
  const materials = [];
  const meshes = [];
  const nodes = [];

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const posSlice = bin.append(p.box.positions);
    const normSlice = bin.append(p.box.normals);
    const idxSlice = bin.append(p.box.indices);

    const posBv = bufferViews.push({buffer: 0, byteOffset: posSlice.byteOffset, byteLength: posSlice.byteLength, target: 34962}) - 1;
    const normBv = bufferViews.push({buffer: 0, byteOffset: normSlice.byteOffset, byteLength: normSlice.byteLength, target: 34962}) - 1;
    const idxBv = bufferViews.push({buffer: 0, byteOffset: idxSlice.byteOffset, byteLength: idxSlice.byteLength, target: 34963}) - 1;

    const posAcc = accessors.push({bufferView: posBv, componentType: 5126, count: 24, type: 'VEC3', min: p.box.min, max: p.box.max}) - 1;
    const normAcc = accessors.push({bufferView: normBv, componentType: 5126, count: 24, type: 'VEC3'}) - 1;
    const idxAcc = accessors.push({bufferView: idxBv, componentType: 5123, count: 36, type: 'SCALAR'}) - 1;

    const matIdx = materials.push({
      name: `${p.name}Mat`,
      pbrMetallicRoughness: {baseColorFactor: p.color, metallicFactor: 0.15, roughnessFactor: 0.45},
    }) - 1;

    const meshIdx = meshes.push({
      name: p.name,
      primitives: [{attributes: {POSITION: posAcc, NORMAL: normAcc}, indices: idxAcc, material: matIdx}],
    }) - 1;

    nodes.push({name: p.name, mesh: meshIdx});
  }

  const binBuf = bin.finish();
  const gltf = {
    asset: {version: '2.0', generator: 'three-live-mv-compat-e2e'},
    scene: 0,
    scenes: [{nodes: nodes.map((_, i) => i)}],
    nodes,
    meshes,
    materials,
    bufferViews,
    accessors,
    buffers: [{byteLength: binBuf.length}],
  };
  return packGlb(gltf, binBuf);
}

/**
 * Generates a `.glb` with 2 named animations (`Spin` 1.5s, `Bounce` 2.0s)
 * and 3 `KHR_materials_variants` (`Sunset`, `Ocean`, `Forest`).
 */
function generateAnimatedVariantsGlb() {
  const box = buildBoxMeshData(1.0, 1.0, 1.0, 0, 0.5, 0);
  const bin = createBinBuilder();
  const posSlice = bin.append(box.positions);
  const normSlice = bin.append(box.normals);
  const idxSlice = bin.append(box.indices);

  // Spin animation: 0 -> 0.75 -> 1.5s, quaternion Y rotation
  const spinTimes = new Float32Array([0, 0.75, 1.5]);
  const spinQuats = new Float32Array([
    0, 0, 0, 1,
    0, 0.7071068, 0, 0.7071068,
    0, 1, 0, 0,
  ]);
  const spinTimeSlice = bin.append(spinTimes);
  const spinQuatSlice = bin.append(spinQuats);

  // Bounce animation: 0 -> 1.0 -> 2.0s, Y translation
  const bounceTimes = new Float32Array([0, 1.0, 2.0]);
  const bounceTrans = new Float32Array([
    0, 0, 0,
    0, 0.6, 0,
    0, 0, 0,
  ]);
  const bounceTimeSlice = bin.append(bounceTimes);
  const bounceTransSlice = bin.append(bounceTrans);

  const binBuf = bin.finish();
  const gltf = {
    asset: {version: '2.0', generator: 'three-live-mv-compat-e2e'},
    extensionsUsed: ['KHR_materials_variants'],
    extensions: {
      KHR_materials_variants: {
        variants: [{name: 'Sunset'}, {name: 'Ocean'}, {name: 'Forest'}],
      },
    },
    scene: 0,
    scenes: [{nodes: [0]}],
    nodes: [{name: 'HeroCube', mesh: 0}],
    materials: [
      {name: 'PrimaryMat', pbrMetallicRoughness: {baseColorFactor: [0.95, 0.42, 0.18, 1], metallicFactor: 0.2, roughnessFactor: 0.4}},
      {name: 'OceanMat', pbrMetallicRoughness: {baseColorFactor: [0.12, 0.52, 0.88, 1], metallicFactor: 0.3, roughnessFactor: 0.3}},
      {name: 'ForestMat', pbrMetallicRoughness: {baseColorFactor: [0.16, 0.64, 0.28, 1], metallicFactor: 0.1, roughnessFactor: 0.5}},
    ],
    meshes: [
      {
        name: 'HeroCubeMesh',
        primitives: [
          {
            attributes: {POSITION: 0, NORMAL: 1},
            indices: 2,
            material: 0,
            extensions: {
              KHR_materials_variants: {
                mappings: [
                  {material: 0, variants: [0]},
                  {material: 1, variants: [1]},
                  {material: 2, variants: [2]},
                ],
              },
            },
          },
        ],
      },
    ],
    animations: [
      {
        name: 'Spin',
        samplers: [{input: 3, output: 4, interpolation: 'LINEAR'}],
        channels: [{sampler: 0, target: {node: 0, path: 'rotation'}}],
      },
      {
        name: 'Bounce',
        samplers: [{input: 5, output: 6, interpolation: 'LINEAR'}],
        channels: [{sampler: 0, target: {node: 0, path: 'translation'}}],
      },
    ],
    bufferViews: [
      {buffer: 0, byteOffset: posSlice.byteOffset, byteLength: posSlice.byteLength, target: 34962},
      {buffer: 0, byteOffset: normSlice.byteOffset, byteLength: normSlice.byteLength, target: 34962},
      {buffer: 0, byteOffset: idxSlice.byteOffset, byteLength: idxSlice.byteLength, target: 34963},
      {buffer: 0, byteOffset: spinTimeSlice.byteOffset, byteLength: spinTimeSlice.byteLength},
      {buffer: 0, byteOffset: spinQuatSlice.byteOffset, byteLength: spinQuatSlice.byteLength},
      {buffer: 0, byteOffset: bounceTimeSlice.byteOffset, byteLength: bounceTimeSlice.byteLength},
      {buffer: 0, byteOffset: bounceTransSlice.byteOffset, byteLength: bounceTransSlice.byteLength},
    ],
    accessors: [
      {bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: box.min, max: box.max},
      {bufferView: 1, componentType: 5126, count: 24, type: 'VEC3'},
      {bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR'},
      {bufferView: 3, componentType: 5126, count: 3, type: 'SCALAR', min: [0], max: [1.5]},
      {bufferView: 4, componentType: 5126, count: 3, type: 'VEC4'},
      {bufferView: 5, componentType: 5126, count: 3, type: 'SCALAR', min: [0], max: [2.0]},
      {bufferView: 6, componentType: 5126, count: 3, type: 'VEC3'},
    ],
    buffers: [{byteLength: binBuf.length}],
  };
  return packGlb(gltf, binBuf);
}

/** Generates a tiny valid uncompressed 8x4 Radiance RGBE `.hdr` image. */
function generateStudioHdr() {
  const w = 8;
  const h = 4;
  const header = Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`, 'ascii');
  const pixels = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const isSky = y < 2;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      // RGBE encoding: sky ~ (1.5, 1.6, 1.8), floor ~ (0.35, 0.32, 0.28)
      pixels[i] = isSky ? 192 : 180;
      pixels[i + 1] = isSky ? 204 : 164;
      pixels[i + 2] = isSky ? 230 : 144;
      pixels[i + 3] = isSky ? 129 : 127;
    }
  }
  return Buffer.concat([header, pixels]);
}

function generatePosterSvg() {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 180">' +
      '<rect width="240" height="180" fill="#1e293b"/>' +
      '<text x="120" y="96" fill="#f8fafc" font-family="sans-serif" font-size="16" text-anchor="middle">POSTER</text>' +
      '</svg>',
    'utf8',
  );
}

export function generateFixtures() {
  return {
    'asymmetric-hero.glb': {
      contentType: 'model/gltf-binary',
      data: generateAsymmetricHeroGlb(),
    },
    'animated-variants.glb': {
      contentType: 'model/gltf-binary',
      data: generateAnimatedVariantsGlb(),
    },
    'studio.hdr': {
      contentType: 'application/octet-stream',
      data: generateStudioHdr(),
    },
    'poster.svg': {
      contentType: 'image/svg+xml',
      data: generatePosterSvg(),
    },
  };
}

// ---------------------------------------------------------------------------
// Test Harness HTML Page (Identical Markup for Zero-Edit & Official A/B)
// ---------------------------------------------------------------------------

export function buildTestPage({mode, crossOriginBase}) {
  const scriptBlock =
    mode === 'official-mv'
      ? '<script type="module" src="/vendor/model-viewer.min.js"></script>'
      : mode === 'three-live-esm'
        ? '<script type="module" src="/vendor/three-live-viewer.js"></script>'
        : '<script src="/vendor/three-live-viewer.min.js"></script>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Model-Viewer Compat E2E (${mode})</title>
  <style>
    body { margin: 0; background: #ffffff; font-family: sans-serif; }
    model-viewer { width: 240px; height: 180px; display: block; }
    #stage model-viewer { background: #f0f2f5; }

    /* Hostile CMS style block scoped to #hostile-wrap */
    #hostile-wrap * {
      margin: 20px !important;
      padding: 15px !important;
      border: 6px solid rgb(255, 0, 0) !important;
      box-sizing: content-box !important;
    }
    #hostile-wrap canvas {
      width: 30px !important;
      height: 30px !important;
      display: none !important;
    }
    #hostile-wrap button {
      display: none !important;
    }
    #hostile-wrap model-viewer {
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      box-sizing: border-box !important;
      width: 320px;
      height: 240px;
      --poster-color: rgb(34, 51, 68);
      --progress-bar-color: rgb(14, 165, 233);
      --progress-bar-height: 6px;
    }
    #hostile-wrap model-viewer::part(default-ar-button) {
      background-color: rgb(17, 34, 51);
      border-radius: 6px;
    }
    #hostile-wrap model-viewer::part(default-progress-bar) {
      background-color: rgb(14, 165, 233);
    }
    button[slot^="hotspot-"] {
      display: inline-block !important;
      margin: 0 !important;
      padding: 2px 6px !important;
      border: 0 !important;
      background: #0ea5e9 !important;
      color: #fff;
    }
  </style>
  ${scriptBlock}
</head>
<body>
  <div id="stage"></div>
  <div id="hostile-wrap"></div>

  <script type="module">
    const MODE = ${JSON.stringify(mode)};
    const CROSS_ORIGIN = ${JSON.stringify(crossOriginBase)};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    async function waitUpgrade(ms = 4000) {
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        if (customElements.get('model-viewer')) return true;
        await sleep(25);
      }
      return Boolean(customElements.get('model-viewer'));
    }

    function waitForEvent(el, eventName, timeoutMs = 8000) {
      return new Promise((resolve) => {
        let done = false;
        const timer = setTimeout(() => {
          if (!done) { done = true; resolve({fired: false}); }
        }, timeoutMs);
        el.addEventListener(eventName, (e) => {
          if (!done) {
            done = true;
            clearTimeout(timer);
            resolve({fired: true, detail: e.detail ?? null});
          }
        }, {once: true});
      });
    }

    async function settleRender(el) {
      if (typeof el.jumpCameraToGoal === 'function') el.jumpCameraToGoal();
      await sleep(120);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (typeof el.stepFrame === 'function') el.stepFrame(1 / 60);
      await sleep(50);
    }

    async function captureDataUrl(el) {
      try {
        if (typeof el.toDataURL === 'function') {
          const url = el.toDataURL('image/png');
          if (url && url.startsWith('data:image/png')) return url;
        }
      } catch {}
      try {
        const c = el.canvas || el.shadowRoot?.querySelector('canvas');
        if (c && typeof c.toDataURL === 'function') return c.toDataURL('image/png');
      } catch {}
      return null;
    }

    async function runAll() {
      const results = {mode: MODE, upgraded: false, scenarios: {}, screenshots: {}};
      const stage = document.getElementById('stage');
      const hostileWrap = document.getElementById('hostile-wrap');

      const upgraded = await waitUpgrade(4000);
      results.upgraded = upgraded;
      if (!upgraded) {
        results.scenarios.S1_upgrade = {ok: false, error: 'customElements.get("model-viewer") is undefined'};
        await fetch('/report', {
          method: 'POST',
          headers: {'content-type': 'application/json'},
          body: JSON.stringify(results),
        });
        return;
      }

      // S1 + S3 + S13 + S14: Basic Load, Events, Default FOV, A11y, Capture, Dimensions
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/asymmetric-hero.glb');
        el.setAttribute('alt', 'Asymmetric Hero');
        el.setAttribute('camera-controls', '');
        const evCounts = {load: 0, progress: [], modelVisibility: [], error: 0};
        el.addEventListener('load', () => evCounts.load++);
        el.addEventListener('progress', (e) => evCounts.progress.push(e.detail?.totalProgress ?? null));
        el.addEventListener('model-visibility', (e) => evCounts.modelVisibility.push(e.detail?.visible ?? null));
        el.addEventListener('error', () => evCounts.error++);
        const loadP = waitForEvent(el, 'load', 8000);
        stage.appendChild(el);
        const loadRes = await loadP;
        await settleRender(el);

        const defaultFov = el.getFieldOfView?.();
        results.scenarios.S1_basic_load = {
          loaded: loadRes.fired,
          loadedProp: 'loaded' in el ? el.loaded : 'MISSING_PROP',
          modelIsVisible: 'modelIsVisible' in el ? el.modelIsVisible : 'MISSING_PROP',
          defaultFovDeg: defaultFov != null ? +Number(defaultFov).toFixed(2) : null,
          shadowRootMode: el.shadowRoot?.mode ?? null,
          lightDomCanvas: Boolean(el.querySelector('canvas')),
          shadowDomCanvas: Boolean(el.shadowRoot?.querySelector('canvas')),
        };
        results.scenarios.S3_events_load = {
          loadCount: evCounts.load,
          progressFired: evCounts.progress.length > 0,
          progressFinal: evCounts.progress[evCounts.progress.length - 1] ?? null,
          modelVisibilityFired: evCounts.modelVisibility.length > 0,
          modelVisibilityFinal: evCounts.modelVisibility[evCounts.modelVisibility.length - 1] ?? null,
          errorCount: evCounts.error,
        };

        results.screenshots.default_framing = await captureDataUrl(el);

        const canvas = el.shadowRoot?.querySelector('canvas');
        results.scenarios.S13_a11y_touch = {
          altAttr: el.getAttribute('alt'),
          tabindex: el.getAttribute('tabindex'),
          role: el.getAttribute('role'),
          ariaLabel: el.getAttribute('aria-label'),
          touchActionProp: 'touchAction' in el ? el.touchAction : 'MISSING_PROP',
          canvasTouchAction: canvas ? getComputedStyle(canvas).touchAction : null,
        };

        let toBlobOk = false;
        let toBlobSize = 0;
        if (typeof el.toBlob === 'function') {
          try {
            const b = await el.toBlob({idealAspect: false});
            toBlobOk = Boolean(b && b.size > 100);
            toBlobSize = b?.size ?? 0;
          } catch (e) { toBlobOk = 'ERR:' + e.message; }
        }
        const rect = el.getBoundingClientRect();
        let rayHit = null;
        if (typeof el.positionAndNormalFromPoint === 'function') {
          try {
            const h = el.positionAndNormalFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            rayHit = h ? {pos: String(h.position), norm: String(h.normal)} : null;
          } catch (e) { rayHit = 'ERR:' + e.message; }
        }
        const dims = typeof el.getDimensions === 'function' ? el.getDimensions() : null;
        const center = typeof el.getBoundingBoxCenter === 'function' ? el.getBoundingBoxCenter() : null;
        results.scenarios.S14_capture_raycast_dims = {
          toDataURLOk: Boolean(results.screenshots.default_framing && results.screenshots.default_framing.length > 500),
          toBlobOk,
          toBlobSize,
          positionAndNormalFromPoint: rayHit,
          getDimensions: dims ? {x: +dims.x.toFixed(3), y: +dims.y.toFixed(3), z: +dims.z.toFixed(3), str: String(dims)} : null,
          getBoundingBoxCenter: center ? {x: +center.x.toFixed(3), y: +center.y.toFixed(3), z: +center.z.toFixed(3), str: String(center)} : null,
        };
        el.remove();
      }

      // S2: Cross-Origin Remote URL Fetch
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', CROSS_ORIGIN + '/fixtures/asymmetric-hero.glb');
        const loadP = waitForEvent(el, 'load', 8000);
        const errP = waitForEvent(el, 'error', 8000);
        stage.appendChild(el);
        const race = await Promise.race([
          loadP.then((r) => ({which: 'load', ...r})),
          errP.then((r) => ({which: 'error', ...r})),
        ]);
        results.scenarios.S2_cross_origin_src = {
          outcome: race.which,
          fired: race.fired,
          errorMsg: race.detail?.error?.message ?? race.detail?.message ?? null,
        };
        el.remove();
      }

      // S3b: 404 Error Event
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/does-not-exist.glb');
        const errP = waitForEvent(el, 'error', 5000);
        stage.appendChild(el);
        const errRes = await errP;
        results.scenarios.S3b_error_404 = {errorFired: errRes.fired};
        el.remove();
      }

      // S4 + S5: Polar Camera Orbit, % Radius, Target, FOV
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/asymmetric-hero.glb');
        el.setAttribute('camera-controls', '');
        el.setAttribute('camera-orbit', '0deg 75deg 2.5m');
        el.setAttribute('camera-target', '0m 0.5m 0m');
        el.setAttribute('max-field-of-view', '60deg');
        el.setAttribute('field-of-view', '45deg');
        const loadP = waitForEvent(el, 'load', 8000);
        stage.appendChild(el);
        await loadP;
        await settleRender(el);

        const o1 = el.getCameraOrbit?.();
        const t1 = el.getCameraTarget?.();
        const fov1 = el.getFieldOfView?.();
        results.screenshots.orbit_0_75_2_5m = await captureDataUrl(el);

        el.setAttribute('camera-orbit', '90deg 75deg 2.5m');
        await settleRender(el);
        const o2 = el.getCameraOrbit?.();
        results.screenshots.orbit_90_75_2_5m = await captureDataUrl(el);

        el.setAttribute('camera-orbit', '45deg 60deg 105%');
        el.setAttribute('field-of-view', '30deg');
        await settleRender(el);
        const o3 = el.getCameraOrbit?.();
        const fov3 = el.getFieldOfView?.();

        el.setAttribute('camera-orbit', '0deg 0deg 2.5m');
        await settleRender(el);
        const oTop = el.getCameraOrbit?.();

        results.scenarios.S4_S5_camera_orbit_target_fov = {
          orbit_0_75_2_5m: o1 ? {thetaDeg: +(o1.theta * 180 / Math.PI).toFixed(1), phiDeg: +(o1.phi * 180 / Math.PI).toFixed(1), radius: +o1.radius.toFixed(3)} : null,
          target_0_0_5_0: t1 ? {x: +t1.x.toFixed(3), y: +t1.y.toFixed(3), z: +t1.z.toFixed(3)} : null,
          fov_45: fov1 != null ? +Number(fov1).toFixed(2) : null,
          orbit_90_75_2_5m: o2 ? {thetaDeg: +(o2.theta * 180 / Math.PI).toFixed(1), phiDeg: +(o2.phi * 180 / Math.PI).toFixed(1), radius: +o2.radius.toFixed(3)} : null,
          orbit_45_60_105pct: o3 ? {thetaDeg: +(o3.theta * 180 / Math.PI).toFixed(1), phiDeg: +(o3.phi * 180 / Math.PI).toFixed(1), radius: +o3.radius.toFixed(3)} : null,
          fov_30: fov3 != null ? +Number(fov3).toFixed(2) : null,
          orbit_top_0_0: oTop ? {thetaDeg: +(oTop.theta * 180 / Math.PI).toFixed(1), phiDeg: +(oTop.phi * 180 / Math.PI).toFixed(1), radius: +oTop.radius.toFixed(3)} : null,
        };
        el.remove();
      }

      // S6: Auto-rotate & Turntable
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/asymmetric-hero.glb');
        el.setAttribute('auto-rotate', '');
        el.setAttribute('auto-rotate-delay', '0');
        el.setAttribute('rotation-per-second', '90deg');
        const loadP = waitForEvent(el, 'load', 8000);
        stage.appendChild(el);
        await loadP;
        await sleep(300);
        const rotBefore = el.turntableRotation;
        if (typeof el.resetTurntableRotation === 'function') el.resetTurntableRotation(0);
        const rotAfter = el.turntableRotation;
        results.scenarios.S6_auto_rotate = {
          autoRotateProp: el.autoRotate,
          turntableRotationType: typeof rotBefore,
          rotatedDuring300ms: typeof rotBefore === 'number' && Math.abs(rotBefore) > 0.001,
          resetWorked: typeof rotAfter === 'number' && Math.abs(rotAfter) < 0.01,
        };
        el.remove();
      }

      // S7 + S8 + S9: Animations, Variants, Scene Graph Materials
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/animated-variants.glb');
        el.setAttribute('autoplay', '');
        const loadP = waitForEvent(el, 'load', 8000);
        stage.appendChild(el);
        await loadP;
        await settleRender(el);

        const anims = el.availableAnimations ?? null;
        const dur1 = el.duration;
        el.pause?.();
        const pausedAfterPause = 'paused' in el ? el.paused : 'MISSING_PROP';
        el.currentTime = 0.75;
        const ct = el.currentTime;
        el.timeScale = 2.0;
        const ts = el.timeScale;
        el.animationName = 'Bounce';
        await sleep(50);
        const dur2 = el.duration;

        const variants = el.availableVariants ?? null;
        el.variantName = 'Ocean';
        await settleRender(el);
        const activeVariant = el.variantName;

        const mats = el.model?.materials ?? null;
        const primaryMat = el.model?.getMaterialByName?.('PrimaryMat') ?? null;
        const hasPbr = Boolean(primaryMat?.pbrMetallicRoughness);
        const hasSetBaseColor = typeof primaryMat?.pbrMetallicRoughness?.setBaseColorFactor === 'function';
        let setColorWorked = false;
        if (hasSetBaseColor) {
          try {
            primaryMat.pbrMetallicRoughness.setBaseColorFactor([0.1, 0.9, 0.2, 1.0]);
            const after = primaryMat.pbrMetallicRoughness.baseColorFactor;
            setColorWorked = Array.isArray(after) && Math.abs(after[1] - 0.9) < 0.05;
          } catch (e) { setColorWorked = 'ERR:' + e.message; }
        }

        results.scenarios.S7_animations = {
          availableAnimations: anims,
          durationSpin: dur1 != null ? +Number(dur1).toFixed(2) : null,
          pausedPropAfterPause: pausedAfterPause,
          currentTimeAfterSet075: ct != null ? +Number(ct).toFixed(2) : null,
          timeScaleAfterSet2: ts != null ? +Number(ts).toFixed(2) : null,
          durationBounce: dur2 != null ? +Number(dur2).toFixed(2) : null,
        };
        results.scenarios.S8_variants = {
          availableVariants: variants,
          variantNameAfterSetOcean: activeVariant,
        };
        results.scenarios.S9_materials = {
          materialCount: mats?.length ?? null,
          materialNames: mats ? mats.map((m) => m.name) : null,
          getMaterialByNameFound: Boolean(primaryMat),
          hasPbrMetallicRoughness: hasPbr,
          hasSetBaseColorFactor: hasSetBaseColor,
          setBaseColorWorked: setColorWorked,
        };
        el.remove();
      }

      // S10: Hotspots
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/asymmetric-hero.glb');
        el.setAttribute('camera-orbit', '0deg 75deg 2.5m');
        el.setAttribute('camera-target', '0m 0.5m 0m');
        const hs = document.createElement('button');
        hs.setAttribute('slot', 'hotspot-top');
        hs.setAttribute('data-position', '0 0.7 0');
        hs.setAttribute('data-normal', '0 0 1');
        hs.textContent = 'Spire';
        el.appendChild(hs);
        const loadP = waitForEvent(el, 'load', 8000);
        stage.appendChild(el);
        await loadP;
        await settleRender(el);

        const hsRect1 = hs.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const rel1 = {
          x: +(hsRect1.left + hsRect1.width / 2 - elRect.left).toFixed(1),
          y: +(hsRect1.top + hsRect1.height / 2 - elRect.top).toFixed(1),
        };
        const visibleAttr = hs.hasAttribute('data-visible');
        const assignedSlot = hs.assignedSlot?.name ?? null;

        let updateHotspotWorked = false;
        if (typeof el.updateHotspot === 'function') {
          el.updateHotspot({name: 'hotspot-top', position: '0.8 0.45 0'});
          await settleRender(el);
          const hsRect2 = hs.getBoundingClientRect();
          updateHotspotWorked =
            Math.hypot(hsRect2.left - hsRect1.left, hsRect2.top - hsRect1.top) > 5;
        }
        results.scenarios.S10_hotspots = {
          assignedSlot,
          hasDataVisible: visibleAttr,
          projectedRelXY: rel1,
          updateHotspotMovedEl: updateHotspotWorked,
        };
        el.remove();
      }

      // S11: Poster & Reveal="manual"
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/asymmetric-hero.glb');
        el.setAttribute('poster', '/fixtures/poster.svg');
        el.setAttribute('reveal', 'manual');
        let posterDismissed = false;
        el.addEventListener('poster-dismissed', () => { posterDismissed = true; });
        stage.appendChild(el);
        await sleep(150);
        const visibleBefore = el.modelIsVisible;
        const loadP = waitForEvent(el, 'load', 8000);
        el.dismissPoster?.();
        const loadAfter = await loadP;
        await settleRender(el);
        const visibleAfter = el.modelIsVisible;
        el.showPoster?.();
        const visibleAfterShowPoster = el.modelIsVisible;
        results.scenarios.S11_poster_reveal = {
          modelIsVisibleBeforeDismiss: visibleBefore,
          loadedAfterDismiss: loadAfter.fired,
          posterDismissedEventFired: posterDismissed,
          modelIsVisibleAfterDismiss: visibleAfter,
          modelIsVisibleAfterShowPoster: visibleAfterShowPoster,
        };
        el.remove();
      }

      // S12: Hostile CMS CSS + ::part() + CSS custom properties
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/asymmetric-hero.glb');
        el.setAttribute('ar', '');
        const loadP = waitForEvent(el, 'load', 8000);
        hostileWrap.appendChild(el);
        await loadP;
        await settleRender(el);

        const c = el.shadowRoot?.querySelector('canvas');
        const cRect = c?.getBoundingClientRect();
        const cStyle = c ? getComputedStyle(c) : null;
        const arBtn = el.shadowRoot?.querySelector('[part="default-ar-button"]');
        const arStyle = arBtn ? getComputedStyle(arBtn) : null;
        const progBar = el.shadowRoot?.querySelector('[part="default-progress-bar"]');
        const progStyle = progBar ? getComputedStyle(progBar) : null;
        const hostStyle = getComputedStyle(el);

        results.scenarios.S12_hostile_css_parts = {
          canvasWidth: cRect ? Math.round(cRect.width) : null,
          canvasHeight: cRect ? Math.round(cRect.height) : null,
          canvasBorderTop: cStyle?.borderTopWidth ?? null,
          canvasMarginTop: cStyle?.marginTop ?? null,
          hasDefaultArPart: Boolean(arBtn),
          arPartBg: arStyle?.backgroundColor ?? null,
          arPartRadius: arStyle?.borderTopLeftRadius ?? null,
          hasDefaultProgressBarPart: Boolean(progBar),
          progressBarBg: progStyle?.backgroundColor ?? null,
          hostPosterBg: hostStyle.backgroundColor,
        };
        el.remove();
      }

      // S15: HDRI Environment, Exposure, Shadow Intensity, Tone Mapping
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/asymmetric-hero.glb');
        el.setAttribute('environment-image', '/fixtures/studio.hdr');
        el.setAttribute('exposure', '1.2');
        el.setAttribute('shadow-intensity', '1');
        el.setAttribute('shadow-softness', '0.5');
        el.setAttribute('tone-mapping', 'neutral');
        el.setAttribute('camera-orbit', '0deg 75deg 2.5m');
        el.setAttribute('camera-target', '0m 0.5m 0m');
        const loadP = waitForEvent(el, 'load', 8000);
        stage.appendChild(el);
        await loadP;
        await settleRender(el);
        results.screenshots.hdri_shadow_neutral = await captureDataUrl(el);
        results.scenarios.S15_lighting_hdri = {
          exposureProp: el.exposure,
          shadowIntensityProp: el.shadowIntensity,
          shadowSoftnessProp: el.shadowSoftness,
          toneMappingProp: el.toneMapping,
          environmentImageProp: el.environmentImage,
          capturedPng: Boolean(results.screenshots.hdri_shadow_neutral),
        };
        el.remove();
      }

      // S16 + S17: Full 21-Property <model-viewer> Surface
      {
        const el = document.createElement('model-viewer');
        const propsToCheck = [
          'disableZoom',
          'disablePan',
          'disableTap',
          'interactionPrompt',
          'interactionPromptStyle',
          'loading',
          'bounds',
          'interpolationDecay',
          'orbitSensitivity',
          'ar',
          'arModes',
          'arScale',
          'arPlacement',
          'iosSrc',
          'canActivateAR',
          'arStatus',
          'loaded',
          'paused',
          'availableAnimations',
          'availableVariants',
          'model',
        ];
        const present = {};
        for (const p of propsToCheck) {
          present[p] = p in el;
        }
        results.scenarios.S16_S17_property_surface = present;
      }

      // S18: Pointer drag, wheel zoom, disable-zoom, camera-change source
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/asymmetric-hero.glb');
        el.setAttribute('camera-controls', '');
        let camChanges = 0;
        let userSourceSeen = false;
        el.addEventListener('camera-change', (e) => {
          camChanges++;
          if (e.detail?.source === 'user-interaction') userSourceSeen = true;
        });
        const loadP = waitForEvent(el, 'load', 8000);
        stage.appendChild(el);
        await loadP;
        await settleRender(el);

        const oBefore = el.getCameraOrbit();
        const canvas = el.shadowRoot?.querySelector('canvas') || el;
        const rect = canvas.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        canvas.dispatchEvent(new PointerEvent('pointerdown', {clientX: cx, clientY: cy, pointerId: 1, button: 0, bubbles: true, composed: true}));
        canvas.dispatchEvent(new PointerEvent('pointermove', {clientX: cx + 60, clientY: cy - 20, pointerId: 1, buttons: 1, bubbles: true, composed: true}));
        canvas.dispatchEvent(new PointerEvent('pointerup', {clientX: cx + 60, clientY: cy - 20, pointerId: 1, bubbles: true, composed: true}));
        await settleRender(el);
        const oAfterDrag = el.getCameraOrbit();

        const rBeforeWheel = oAfterDrag.radius;
        canvas.dispatchEvent(new WheelEvent('wheel', {deltaY: -200, bubbles: true, composed: true, cancelable: true}));
        await settleRender(el);
        const rAfterWheel = el.getCameraOrbit().radius;

        el.setAttribute('disable-zoom', '');
        const rBeforeDisabled = el.getCameraOrbit().radius;
        canvas.dispatchEvent(new WheelEvent('wheel', {deltaY: -200, bubbles: true, composed: true, cancelable: true}));
        await settleRender(el);
        const rAfterDisabled = el.getCameraOrbit().radius;

        results.scenarios.S18_input_and_camera_change = {
          dragChangedOrbit:
            Math.abs(oAfterDrag.theta - oBefore.theta) > 0.01 ||
            Math.abs(oAfterDrag.phi - oBefore.phi) > 0.01,
          wheelChangedRadius: Math.abs(rAfterWheel - rBeforeWheel) > 0.01,
          disableZoomBlockedWheel: Math.abs(rAfterDisabled - rBeforeDisabled) < 0.001,
          camChanges,
          userSourceSeen,
        };
        el.remove();
      }

      // S19: Dynamic src swap (animated-variants -> asymmetric-hero)
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/animated-variants.glb');
        const p1 = waitForEvent(el, 'load', 8000);
        stage.appendChild(el);
        await p1;
        const anims1 = [...(el.availableAnimations ?? [])];
        const vars1 = [...(el.availableVariants ?? [])];

        const p2 = waitForEvent(el, 'load', 8000);
        el.setAttribute('src', '/fixtures/asymmetric-hero.glb');
        const r2 = await p2;
        await settleRender(el);
        const anims2 = [...(el.availableAnimations ?? [])];
        const vars2 = [...(el.availableVariants ?? [])];
        results.scenarios.S19_dynamic_src_swap = {
          loaded2: r2.fired,
          anims1Count: anims1.length,
          vars1Count: vars1.length,
          anims2Count: anims2.length,
          vars2Count: vars2.length,
        };
        el.remove();
      }

      // S20: Multi-instance 6-viewer product grid
      {
        const els = [];
        const ps = [];
        for (let i = 0; i < 6; i++) {
          const el = document.createElement('model-viewer');
          el.setAttribute('src', '/fixtures/asymmetric-hero.glb');
          el.style.width = '120px';
          el.style.height = '90px';
          el.style.display = 'inline-block';
          ps.push(waitForEvent(el, 'load', 10000));
          stage.appendChild(el);
          els.push(el);
        }
        const rs = await Promise.all(ps);
        results.scenarios.S20_multi_instance_grid = {
          total: els.length,
          loadedCount: rs.filter((r) => r.fired).length,
        };
        for (const el of els) el.remove();
      }

      // S21: play({repetitions: 1}) 'finished' event & exportScene({binary: true}) GLB Blob
      {
        const el = document.createElement('model-viewer');
        el.setAttribute('src', '/fixtures/animated-variants.glb');
        const loadP = waitForEvent(el, 'load', 10000);
        stage.appendChild(el);
        await loadP;
        let finishedFired = false;
        const finP = waitForEvent(el, 'finished', 5000).then((r) => {
          finishedFired = r.fired;
        });
        el.timeScale = 8;
        el.play({repetitions: 1});
        await finP;
        let exportGlbSize = 0;
        let exportGlbMagic = '';
        let exportGlbType = '';
        let exportJsonType = '';
        let exportJsonValid = false;
        let exportJsonHasDataUri = false;
        if (typeof el.exportScene === 'function') {
          const glbBlob = await el.exportScene();
          exportGlbSize = glbBlob.size;
          exportGlbType = glbBlob.type;
          const hdr = new Uint8Array(await glbBlob.slice(0, 4).arrayBuffer());
          exportGlbMagic = String.fromCharCode(...hdr);
          const jsonBlob = await el.exportScene({binary: false});
          exportJsonType = jsonBlob.type;
          const parsed = JSON.parse(await jsonBlob.text());
          exportJsonValid = Boolean(parsed?.asset?.version);
          exportJsonHasDataUri =
            typeof parsed?.buffers?.[0]?.uri === 'string' &&
            parsed.buffers[0].uri.startsWith('data:application/octet-stream;base64,');
        }
        results.scenarios.S21_finished_and_export_scene = {
          finishedFired,
          pausedAfterFinish: Boolean(el.paused),
          exportGlbSize,
          exportGlbMagic,
          exportGlbType,
          exportJsonType,
          exportJsonValid,
          exportJsonHasDataUri,
        };
        el.remove();
      }

      await fetch('/report', {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify(results),
      });
    }

    window.addEventListener('load', runAll);
  </script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Minimal PNG Decoder & A/B Pixel Diff (Zero External Deps)
// ---------------------------------------------------------------------------

function decodePng(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const stride = width * bpp;
  const out = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(stride);
  const curr = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const byte = raw[y * (stride + 1) + 1 + x];
      const a = x >= bpp ? curr[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        val = (byte + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      curr[x] = val;
    }
    for (let x = 0; x < width; x++) {
      const si = x * bpp;
      const di = (y * width + x) * 4;
      out[di] = curr[si];
      out[di + 1] = curr[si + 1];
      out[di + 2] = curr[si + 2];
      out[di + 3] = bpp === 4 ? curr[si + 3] : 255;
    }
    curr.copy(prev);
  }
  return {width, height, data: out};
}

export function analyzeAndDiffPngs(dataUrlA, dataUrlB) {
  if (!dataUrlA || !dataUrlB) return {error: 'missing screenshot'};
  const imgA = decodePng(Buffer.from(dataUrlA.split(',')[1], 'base64'));
  const imgB = decodePng(Buffer.from(dataUrlB.split(',')[1], 'base64'));

  const stats = (img) => {
    let fg = 0;
    const total = img.width * img.height;
    for (let i = 0; i < img.data.length; i += 4) {
      const r = img.data[i];
      const g = img.data[i + 1];
      const b = img.data[i + 2];
      const a = img.data[i + 3];
      const isBg =
        a < 20 || (Math.abs(r - 240) < 12 && Math.abs(g - 242) < 12 && Math.abs(b - 245) < 12);
      if (!isBg) fg++;
    }
    return {
      dims: `${img.width}x${img.height}`,
      fgPct: +((fg / total) * 100).toFixed(1),
    };
  };

  let mae = null;
  if (imgA.width === imgB.width && imgA.height === imgB.height) {
    let diff = 0;
    const n = imgA.width * imgA.height * 3;
    for (let i = 0; i < imgA.data.length; i += 4) {
      const comp = (d, idx) => {
        const a = d[idx + 3] / 255;
        return [
          d[idx] * a + 240 * (1 - a),
          d[idx + 1] * a + 242 * (1 - a),
          d[idx + 2] * a + 245 * (1 - a),
        ];
      };
      const [ra, ga, ba] = comp(imgA.data, i);
      const [rb, gb, bb] = comp(imgB.data, i);
      diff += Math.abs(ra - rb) + Math.abs(ga - gb) + Math.abs(ba - bb);
    }
    mae = +(diff / n).toFixed(2);
  }
  return {official: stats(imgA), threeLive: stats(imgB), maeRgb0to255: mae};
}

// ---------------------------------------------------------------------------
// Strict Zero-Edit Assertions
// ---------------------------------------------------------------------------

export function assertZeroEditCompat(report) {
  const checks = [];
  const check = (name, ok, detail = '') => checks.push({name, ok: Boolean(ok), detail});
  const s = report?.scenarios ?? {};

  check('S1: <model-viewer> auto-registered on script load', report?.upgraded === true);
  check(
    'S1: basic load, loaded/modelIsVisible, open Shadow DOM',
    s.S1_basic_load?.loaded === true &&
      s.S1_basic_load?.loadedProp === true &&
      s.S1_basic_load?.modelIsVisible === true &&
      s.S1_basic_load?.shadowRootMode === 'open' &&
      s.S1_basic_load?.shadowDomCanvas === true &&
      s.S1_basic_load?.lightDomCanvas === false,
    JSON.stringify(s.S1_basic_load),
  );
  check(
    'S1: default FOV matches <model-viewer> (30deg)',
    Math.abs((s.S1_basic_load?.defaultFovDeg ?? 0) - 30) < 0.5,
    `defaultFovDeg=${s.S1_basic_load?.defaultFovDeg}`,
  );
  check(
    'S2: cross-origin CORS .glb loads with zero capabilities edit',
    s.S2_cross_origin_src?.outcome === 'load' && s.S2_cross_origin_src?.fired === true,
    JSON.stringify(s.S2_cross_origin_src),
  );
  check(
    'S3: load, progress(1), model-visibility(true) events fire',
    s.S3_events_load?.loadCount === 1 &&
      s.S3_events_load?.progressFired === true &&
      s.S3_events_load?.progressFinal === 1 &&
      s.S3_events_load?.modelVisibilityFired === true &&
      s.S3_events_load?.modelVisibilityFinal === true &&
      s.S3_events_load?.errorCount === 0,
    JSON.stringify(s.S3_events_load),
  );
  check(
    'S3b: error event fires on 404 src',
    s.S3b_error_404?.errorFired === true,
    JSON.stringify(s.S3b_error_404),
  );

  const cam = s.S4_S5_camera_orbit_target_fov;
  check(
    'S4/S5: polar zenith phi, % radius, camera-target, and FOV',
    cam &&
      Math.abs((cam.orbit_0_75_2_5m?.thetaDeg ?? 999) - 0) < 1 &&
      Math.abs((cam.orbit_0_75_2_5m?.phiDeg ?? 999) - 75) < 1 &&
      Math.abs((cam.orbit_0_75_2_5m?.radius ?? 0) - 2.5) < 0.05 &&
      Math.abs((cam.orbit_90_75_2_5m?.thetaDeg ?? 0) - 90) < 1 &&
      Math.abs((cam.orbit_45_60_105pct?.thetaDeg ?? 0) - 45) < 1 &&
      Math.abs((cam.orbit_45_60_105pct?.phiDeg ?? 0) - 60) < 1 &&
      (cam.orbit_45_60_105pct?.radius ?? 0) > 1.0 &&
      (cam.orbit_top_0_0?.phiDeg ?? 999) <= 5 &&
      Math.abs((cam.target_0_0_5_0?.y ?? 0) - 0.5) < 0.05 &&
      Math.abs((cam.fov_45 ?? 0) - 45) < 0.5 &&
      Math.abs((cam.fov_30 ?? 0) - 30) < 0.5,
    JSON.stringify(cam),
  );

  check(
    'S6: auto-rotate advances turntableRotation and resetTurntableRotation works',
    s.S6_auto_rotate?.autoRotateProp === true &&
      s.S6_auto_rotate?.rotatedDuring300ms === true &&
      s.S6_auto_rotate?.resetWorked === true,
    JSON.stringify(s.S6_auto_rotate),
  );

  check(
    'S7: animations list, paused prop, currentTime, timeScale, paused animationName switch',
    Array.isArray(s.S7_animations?.availableAnimations) &&
      s.S7_animations.availableAnimations.includes('Spin') &&
      s.S7_animations.availableAnimations.includes('Bounce') &&
      Math.abs((s.S7_animations?.durationSpin ?? 0) - 1.5) < 0.05 &&
      s.S7_animations?.pausedPropAfterPause === true &&
      Math.abs((s.S7_animations?.currentTimeAfterSet075 ?? 0) - 0.75) < 0.05 &&
      Math.abs((s.S7_animations?.timeScaleAfterSet2 ?? 0) - 2) < 0.05 &&
      Math.abs((s.S7_animations?.durationBounce ?? 0) - 2.0) < 0.05,
    JSON.stringify(s.S7_animations),
  );

  check(
    'S8: KHR_materials_variants availableVariants and variantName switch',
    Array.isArray(s.S8_variants?.availableVariants) &&
      s.S8_variants.availableVariants.includes('Ocean') &&
      s.S8_variants?.variantNameAfterSetOcean === 'Ocean',
    JSON.stringify(s.S8_variants),
  );

  check(
    'S9: el.model.materials exposes inactive variant materials & setBaseColorFactor works',
    (s.S9_materials?.materialCount ?? 0) === 3 &&
      s.S9_materials?.getMaterialByNameFound === true &&
      s.S9_materials?.hasPbrMetallicRoughness === true &&
      s.S9_materials?.setBaseColorWorked === true,
    JSON.stringify(s.S9_materials),
  );

  check(
    'S10: hotspot slot projection, data-visible, and updateHotspot()',
    s.S10_hotspots?.assignedSlot === 'hotspot-top' &&
      s.S10_hotspots?.hasDataVisible === true &&
      s.S10_hotspots?.updateHotspotMovedEl === true,
    JSON.stringify(s.S10_hotspots),
  );

  check(
    'S11: reveal="manual" poster lifecycle (dismissPoster -> load -> showPoster)',
    s.S11_poster_reveal?.modelIsVisibleBeforeDismiss === false &&
      s.S11_poster_reveal?.loadedAfterDismiss === true &&
      s.S11_poster_reveal?.posterDismissedEventFired === true &&
      s.S11_poster_reveal?.modelIsVisibleAfterDismiss === true &&
      s.S11_poster_reveal?.modelIsVisibleAfterShowPoster === false,
    JSON.stringify(s.S11_poster_reveal),
  );

  check(
    'S12: hostile CMS CSS isolation + ::part(default-ar-button) + ::part(default-progress-bar)',
    s.S12_hostile_css_parts?.canvasWidth === 320 &&
      s.S12_hostile_css_parts?.canvasHeight === 240 &&
      s.S12_hostile_css_parts?.canvasBorderTop === '0px' &&
      s.S12_hostile_css_parts?.canvasMarginTop === '0px' &&
      s.S12_hostile_css_parts?.hasDefaultArPart === true &&
      s.S12_hostile_css_parts?.arPartBg === 'rgb(17, 34, 51)' &&
      s.S12_hostile_css_parts?.hasDefaultProgressBarPart === true &&
      s.S12_hostile_css_parts?.progressBarBg === 'rgb(14, 165, 233)' &&
      s.S12_hostile_css_parts?.hostPosterBg === 'rgb(34, 51, 68)',
    JSON.stringify(s.S12_hostile_css_parts),
  );

  check(
    'S13: a11y attributes and touch-action',
    s.S13_a11y_touch?.altAttr === 'Asymmetric Hero' &&
      s.S13_a11y_touch?.ariaLabel === 'Asymmetric Hero' &&
      s.S13_a11y_touch?.touchActionProp === 'pan-y',
    JSON.stringify(s.S13_a11y_touch),
  );

  check(
    'S14: toDataURL, toBlob, getDimensions, getBoundingBoxCenter',
    s.S14_capture_raycast_dims?.toDataURLOk === true &&
      s.S14_capture_raycast_dims?.toBlobOk === true &&
      (s.S14_capture_raycast_dims?.getDimensions?.x ?? 0) > 1.0 &&
      (s.S14_capture_raycast_dims?.getDimensions?.y ?? 0) > 1.0 &&
      s.S14_capture_raycast_dims?.getBoundingBoxCenter !== null,
    JSON.stringify(s.S14_capture_raycast_dims),
  );

  check(
    'S15: .hdr environment-image, exposure, shadow-intensity, tone-mapping',
    s.S15_lighting_hdri?.exposureProp === 1.2 &&
      s.S15_lighting_hdri?.shadowIntensityProp === 1 &&
      s.S15_lighting_hdri?.shadowSoftnessProp === 0.5 &&
      s.S15_lighting_hdri?.toneMappingProp === 'neutral' &&
      s.S15_lighting_hdri?.capturedPng === true,
    JSON.stringify(s.S15_lighting_hdri),
  );

  const missingProps = Object.entries(s.S16_S17_property_surface ?? {})
    .filter(([, present]) => !present)
    .map(([k]) => k);
  check(
    'S16/S17: all 21 <model-viewer> properties present',
    missingProps.length === 0 && Object.keys(s.S16_S17_property_surface ?? {}).length === 21,
    missingProps.length ? `missing: ${missingProps.join(', ')}` : '21/21 present',
  );

  check(
    'S18: pointer drag, wheel zoom, disable-zoom, and camera-change source="user-interaction"',
    s.S18_input_and_camera_change?.dragChangedOrbit === true &&
      s.S18_input_and_camera_change?.wheelChangedRadius === true &&
      s.S18_input_and_camera_change?.disableZoomBlockedWheel === true &&
      s.S18_input_and_camera_change?.userSourceSeen === true,
    JSON.stringify(s.S18_input_and_camera_change),
  );

  check(
    'S19: dynamic src swap resets old animations/variants and loads new model',
    s.S19_dynamic_src_swap?.loaded2 === true &&
      s.S19_dynamic_src_swap?.anims1Count === 2 &&
      s.S19_dynamic_src_swap?.vars1Count === 3 &&
      s.S19_dynamic_src_swap?.anims2Count === 0 &&
      s.S19_dynamic_src_swap?.vars2Count === 0,
    JSON.stringify(s.S19_dynamic_src_swap),
  );

  check(
    'S20: 6-instance concurrent <model-viewer> grid loads 6/6',
    s.S20_multi_instance_grid?.total === 6 &&
      s.S20_multi_instance_grid?.loadedCount === 6,
    JSON.stringify(s.S20_multi_instance_grid),
  );

  check(
    'S21: play({repetitions: 1}) dispatches "finished" & exportScene() returns valid GLB/glTF Blob',
    s.S21_finished_and_export_scene?.finishedFired === true &&
      s.S21_finished_and_export_scene?.pausedAfterFinish === true &&
      s.S21_finished_and_export_scene?.exportGlbSize > 100 &&
      s.S21_finished_and_export_scene?.exportGlbMagic === 'glTF' &&
      s.S21_finished_and_export_scene?.exportGlbType === 'model/gltf-binary' &&
      s.S21_finished_and_export_scene?.exportJsonType === 'model/gltf+json' &&
      s.S21_finished_and_export_scene?.exportJsonValid === true &&
      s.S21_finished_and_export_scene?.exportJsonHasDataUri === true,
    JSON.stringify(s.S21_finished_and_export_scene),
  );

  return checks;
}

// ---------------------------------------------------------------------------
// Headless Chrome Runner
// ---------------------------------------------------------------------------

async function runBrowserMode({mode, chromeBin, swiftshader, viewerJsPath, officialMvPath, fixtures, crossOriginPort}) {
  let resolveReport;
  const reportPromise = new Promise((r) => { resolveReport = r; });

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/vendor/three-live-viewer.min.js') {
      res.writeHead(200, {'content-type': 'application/javascript; charset=utf-8'});
      res.end(fs.readFileSync(viewerJsPath));
      return;
    }
    if (urlPath === '/vendor/three-live-viewer.js') {
      res.writeHead(200, {'content-type': 'application/javascript; charset=utf-8'});
      res.end(fs.readFileSync(path.join(ROOT_DIR, 'three-live/dist/three-live-viewer.js')));
      return;
    }
    if (urlPath === '/vendor/model-viewer.min.js' && officialMvPath) {
      res.writeHead(200, {'content-type': 'application/javascript; charset=utf-8'});
      res.end(fs.readFileSync(officialMvPath));
      return;
    }
    if (urlPath.startsWith('/fixtures/')) {
      const name = path.basename(urlPath);
      const fx = fixtures[name];
      if (!fx) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, {'content-type': fx.contentType, 'access-control-allow-origin': '*'});
      res.end(fx.data);
      return;
    }
    if (urlPath === '/report' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.writeHead(200);
        res.end('ok');
        try {
          resolveReport(JSON.parse(body));
        } catch (e) {
          resolveReport({error: String(e)});
        }
      });
      return;
    }
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
    res.end(buildTestPage({mode, crossOriginBase: `http://127.0.0.1:${crossOriginPort}`}));
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const {port} = server.address();

  const chromeArgs = [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu-sandbox',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--window-size=900,700',
  ];
  if (swiftshader) {
    chromeArgs.push('--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader');
  }
  chromeArgs.push(`http://127.0.0.1:${port}/`);

  const proc = spawn(chromeBin, chromeArgs, {stdio: ['ignore', 'pipe', 'pipe']});
  let stderr = '';
  proc.stderr.on('data', (d) => (stderr += d.toString()));

  const report = await Promise.race([
    reportPromise,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`Timeout waiting for ${mode} report`)), 45000)),
  ]);

  proc.kill('SIGKILL');
  server.close();
  report._stderrTail = stderr.slice(-400);
  return report;
}

async function main() {
  const cfg = parseArgs(process.argv.slice(2));
  if (cfg.help) {
    console.log(
      'Usage: node scripts/test-model-viewer-compat-e2e.mjs [--swiftshader] [--chrome <path>] [--official-mv <path>] [--dry-run]',
    );
    process.exit(0);
  }

  const fixtures = generateFixtures();
  const viewerJsPath = path.join(ROOT_DIR, 'dist/three-live-viewer.min.js');

  if (cfg.dryRun) {
    const html = buildTestPage({mode: 'three-live-zero-edit', crossOriginBase: 'http://127.0.0.1:9999'});
    const heroMagic = fixtures['asymmetric-hero.glb'].data.subarray(0, 4).toString('ascii');
    const animMagic = fixtures['animated-variants.glb'].data.subarray(0, 4).toString('ascii');
    const hdrHeader = fixtures['studio.hdr'].data.subarray(0, 10).toString('ascii');
    if (heroMagic !== 'glTF' || animMagic !== 'glTF' || hdrHeader !== '#?RADIANCE' || !html.includes('three-live-viewer.min.js')) {
      console.error('Dry-run validation failed');
      process.exit(1);
    }
    console.log(
      `[dry-run] OK: generated asymmetric-hero.glb (${fixtures['asymmetric-hero.glb'].data.length} B), ` +
        `animated-variants.glb (${fixtures['animated-variants.glb'].data.length} B), ` +
        `studio.hdr (${fixtures['studio.hdr'].data.length} B), poster.svg (${fixtures['poster.svg'].data.length} B).`,
    );
    process.exit(0);
  }

  if (!fs.existsSync(viewerJsPath)) {
    console.error(`Missing ${viewerJsPath}. Run \`npm run build\` first.`);
    process.exit(1);
  }
  const chromeBin = findChrome(cfg.chrome);
  if (!chromeBin) {
    console.error('Chrome/Chromium binary not found. Pass --chrome <path> or set CHROME_BIN.');
    process.exit(1);
  }
  if (cfg.officialMv && !fs.existsSync(cfg.officialMv)) {
    console.error(`--official-mv path not found: ${cfg.officialMv}`);
    process.exit(1);
  }

  // Cross-origin CORS fixture server (distinct origin/port)
  const corsServer = http.createServer((req, res) => {
    const name = path.basename((req.url || '').split('?')[0]);
    const fx = fixtures[name];
    if (!fx) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, {'content-type': fx.contentType, 'access-control-allow-origin': '*'});
    res.end(fx.data);
  });
  await new Promise((r) => corsServer.listen(0, '127.0.0.1', r));
  const {port: crossOriginPort} = corsServer.address();

  try {
    const mode = cfg.esm ? 'three-live-esm' : 'three-live-zero-edit';
    console.log(
      `Running Tier 1 zero-edit <model-viewer> compatibility suite (${cfg.esm ? 'ESM <script type="module">' : 'IIFE <script>'}) in headless Chrome...`,
    );
    const tlReport = await runBrowserMode({
      mode,
      chromeBin,
      swiftshader: cfg.swiftshader,
      viewerJsPath,
      officialMvPath: null,
      fixtures,
      crossOriginPort,
    });

    const checks = assertZeroEditCompat(tlReport);
    let failed = 0;
    for (const c of checks) {
      if (c.ok) {
        console.log(`  PASS  ${c.name}`);
      } else {
        failed++;
        console.error(`  FAIL  ${c.name} — ${c.detail}`);
      }
    }
    console.log(`\nTier 1 Summary: ${checks.length - failed}/${checks.length} passed.`);

    if (cfg.officialMv) {
      console.log('\nRunning Tier 2 head-to-head A/B comparison vs. official @google/model-viewer...');
      const mvReport = await runBrowserMode({
        mode: 'official-mv',
        chromeBin,
        swiftshader: cfg.swiftshader,
        viewerJsPath,
        officialMvPath: cfg.officialMv,
        fixtures,
        crossOriginPort,
      });

      const hsA = mvReport.scenarios?.S10_hotspots?.projectedRelXY;
      const hsB = tlReport.scenarios?.S10_hotspots?.projectedRelXY;
      if (hsA && hsB) {
        const dx = Math.abs(hsA.x - hsB.x);
        const dy = Math.abs(hsA.y - hsB.y);
        console.log(`  Hotspot projection: official=(${hsA.x}, ${hsA.y}) vs three-live=(${hsB.x}, ${hsB.y}) [delta=(${dx.toFixed(1)}, ${dy.toFixed(1)})px]`);
      }
      for (const shot of ['default_framing', 'orbit_0_75_2_5m', 'orbit_90_75_2_5m', 'hdri_shadow_neutral']) {
        const diff = analyzeAndDiffPngs(mvReport.screenshots?.[shot], tlReport.screenshots?.[shot]);
        console.log(`  Visual [${shot}]: ${JSON.stringify(diff)}`);
      }
    }

    if (failed > 0) process.exit(1);
  } finally {
    corsServer.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
