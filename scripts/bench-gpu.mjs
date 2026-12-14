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
 * @fileoverview Automated 1080p / 1440p / 4K GPU Benchmark Harness for Three-Live.
 *
 * Measures per-frame GPU and CPU render times (p50 / p95 / p99 ms) across a
 * configurable matrix of resolutions, scene complexities (hero product,
 * architectural interior, dense whole-house + instanced foliage), lighting
 * features (baseline, PCF, PCSS, GTAO medium/high, max-dpr caps), and camera
 * motion modes (static vs continuous orbit) in headless Chrome with zero
 * external npm dependencies.
 *
 * Usage:
 *   npm run build
 *   node scripts/bench-gpu.mjs --quick --swiftshader
 *   node scripts/bench-gpu.mjs --res 1080p,1440p,4k --scenes hero,interior,dense --json /tmp/gpu-bench.json
 *   node scripts/bench-gpu.mjs --dry-run
 */

import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

export const RESOLUTION_PRESETS = Object.freeze({
  '1080p': {id: '1080p', width: 1920, height: 1080, dpr: 1},
  '1440p': {id: '1440p', width: 2560, height: 1440, dpr: 1},
  '1440p-2x': {id: '1440p-2x', width: 1280, height: 720, dpr: 2},
  '4k': {id: '4k', width: 3840, height: 2160, dpr: 1},
});

export const FEATURE_PRESETS = Object.freeze({
  baseline: {
    id: 'baseline',
    shadowMaps: 'off',
    ambientOcclusion: 'off',
    ambientOcclusionQuality: 'medium',
    maxDpr: 2,
  },
  pcf: {
    id: 'pcf',
    shadowMaps: 'pcf',
    ambientOcclusion: 'off',
    ambientOcclusionQuality: 'medium',
    maxDpr: 2,
  },
  pcss: {
    id: 'pcss',
    shadowMaps: 'pcss',
    ambientOcclusion: 'off',
    ambientOcclusionQuality: 'medium',
    maxDpr: 2,
  },
  'pcss+gtao-low': {
    id: 'pcss+gtao-low',
    shadowMaps: 'pcss',
    ambientOcclusion: 'gtao',
    ambientOcclusionQuality: 'low',
    maxDpr: 2,
  },
  'pcss+gtao-med': {
    id: 'pcss+gtao-med',
    shadowMaps: 'pcss',
    ambientOcclusion: 'gtao',
    ambientOcclusionQuality: 'medium',
    maxDpr: 2,
  },
  'pcss+gtao-high': {
    id: 'pcss+gtao-high',
    shadowMaps: 'pcss',
    ambientOcclusion: 'gtao',
    ambientOcclusionQuality: 'high',
    maxDpr: 2,
  },
  'pcss+gtao-high-dpr1': {
    id: 'pcss+gtao-high-dpr1',
    shadowMaps: 'pcss',
    ambientOcclusion: 'gtao',
    ambientOcclusionQuality: 'high',
    maxDpr: 1,
  },
});

/** Parses a resolution token like `1440p`, `4k`, `2560x1440`, or `1280x720@2`. */
export function parseResolutionToken(token) {
  const key = String(token || '').trim().toLowerCase();
  if (RESOLUTION_PRESETS[key]) return {...RESOLUTION_PRESETS[key]};
  const m = key.match(/^(\d+)x(\d+)(?:@(\d+(?:\.\d+)?))?$/);
  if (!m) {
    throw new Error(
      `Invalid resolution "${token}". Expected one of ${Object.keys(RESOLUTION_PRESETS).join(', ')} or WxH[@DPR].`,
    );
  }
  const width = Number(m[1]);
  const height = Number(m[2]);
  const dpr = m[3] ? Number(m[3]) : 1;
  if (!(width >= 64 && height >= 64 && dpr > 0 && dpr <= 4)) {
    throw new Error(`Out-of-range resolution "${token}".`);
  }
  return {id: key, width, height, dpr};
}

/** Parses CLI arguments into a normalized benchmark config. */
export function parseArgs(argv = process.argv.slice(2)) {
  const cfg = {
    resolutions: ['1080p', '1440p', '4k'],
    scenes: ['hero', 'interior', 'dense'],
    features: ['baseline', 'pcf', 'pcss', 'pcss+gtao-med', 'pcss+gtao-high'],
    motions: ['static', 'orbit'],
    frames: 24,
    warmup: 5,
    backend: 'webgl2',
    swiftshader: false,
    dryRun: false,
    quick: false,
    jsonOut: null,
    chromeBin: null,
  };

  let explicitRes = false;
  let explicitScenes = false;
  let explicitFeatures = false;
  let explicitFrames = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === '--quick') {
      cfg.quick = true;
    } else if (a === '--swiftshader') {
      cfg.swiftshader = true;
    } else if (a === '--dry-run') {
      cfg.dryRun = true;
    } else if (a === '--res') {
      cfg.resolutions = next().split(',').map((s) => s.trim()).filter(Boolean);
      explicitRes = true;
    } else if (a === '--scenes') {
      cfg.scenes = next().split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      explicitScenes = true;
    } else if (a === '--features') {
      cfg.features = next().split(',').map((s) => s.trim()).filter(Boolean);
      explicitFeatures = true;
    } else if (a === '--motion') {
      cfg.motions = next().split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--frames') {
      cfg.frames = Math.max(1, Number(next()) || 24);
      explicitFrames = true;
    } else if (a === '--warmup') {
      cfg.warmup = Math.max(0, Number(next()) || 0);
    } else if (a === '--backend') {
      const b = next().toLowerCase();
      if (b !== 'webgl2' && b !== 'webgpu') {
        throw new Error(`Unsupported --backend "${b}" (expected webgl2 or webgpu).`);
      }
      cfg.backend = b;
    } else if (a === '--json') {
      cfg.jsonOut = next();
    } else if (a === '--chrome') {
      cfg.chromeBin = next();
    } else if (a === '--help' || a === '-h') {
      cfg.help = true;
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }

  if (cfg.quick) {
    if (!explicitRes) cfg.resolutions = ['1080p', '1440p', '4k'];
    if (!explicitScenes) cfg.scenes = ['hero', 'interior'];
    if (!explicitFeatures) cfg.features = ['baseline', 'pcss', 'pcss+gtao-med', 'pcss+gtao-high'];
    if (!explicitFrames) cfg.frames = 6;
    cfg.warmup = Math.min(cfg.warmup, 2);
  }

  cfg.parsedResolutions = cfg.resolutions.map(parseResolutionToken);
  for (const f of cfg.features) {
    if (!FEATURE_PRESETS[f]) {
      throw new Error(
        `Unknown feature "${f}". Valid presets: ${Object.keys(FEATURE_PRESETS).join(', ')}`,
      );
    }
  }
  for (const m of cfg.motions) {
    if (m !== 'static' && m !== 'orbit') {
      throw new Error(`Unknown motion "${m}" (expected static or orbit).`);
    }
  }
  return cfg;
}

/** Computes a linear-interpolated percentile (0..100) from a numeric array. */
export function percentile(values, p) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const rank = (Math.max(0, Math.min(100, p)) / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const t = rank - lo;
  return sorted[lo] * (1 - t) + sorted[hi] * t;
}

/** Summarizes numeric frame-time samples into mean/p50/p95/p99/min/max. */
export function summarizeSamples(samples) {
  if (!samples || samples.length === 0) {
    return {count: 0, mean: 0, p50: 0, p95: 0, p99: 0, min: 0, max: 0, fpsP50: 0};
  }
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const v of samples) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const p50 = percentile(samples, 50);
  const p95 = percentile(samples, 95);
  const p99 = percentile(samples, 99);
  const mean = sum / samples.length;
  const r2 = (n) => Math.round(n * 100) / 100;
  return {
    count: samples.length,
    mean: r2(mean),
    p50: r2(p50),
    p95: r2(p95),
    p99: r2(p99),
    min: r2(min),
    max: r2(max),
    fpsP50: p50 > 0 ? Math.round((1000 / p50) * 10) / 10 : 0,
  };
}

/** Counts triangles and meshes in a `THREE.Scene` (including `InstancedMesh`). */
function countSceneStats(scene) {
  let triangles = 0;
  let vertices = 0;
  let meshes = 0;
  let instances = 0;
  scene.traverse((obj) => {
    const geom = obj?.geometry;
    const pos = geom?.attributes?.position;
    if (!pos) return;
    meshes++;
    const mult = obj.isInstancedMesh && obj.count > 0 ? obj.count : 1;
    instances += mult;
    vertices += pos.count * mult;
    const idx = geom.index;
    const tris = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    triangles += tris * mult;
  });
  return {triangles, vertices, meshes, instances};
}

/**
 * Builds deterministic benchmark scenes (`hero`, `interior`, `dense`) and
 * compiles them to binary `.glb` buffers using `three-author` + `three-live-kits`.
 */
export async function buildSceneCorpus(sceneIds) {
  const distDir = process.env.THREE_LIVE_DIST_DIR
    ? path.resolve(process.env.THREE_LIVE_DIST_DIR)
    : path.join(ROOT_DIR, 'three-live/dist');
  const authorPath = path.join(distDir, 'three-author.cjs');
  const kitsPath = path.join(distDir, 'three-live-kits.cjs');
  if (!fs.existsSync(authorPath) || !fs.existsSync(kitsPath)) {
    throw new Error(
      'Missing built dist bundles (three-live/dist/three-author.cjs). Run `npm run build` first.',
    );
  }
  const author = require(authorPath);
  const kits = require(kitsPath);
  const {THREE, exportSceneToGLB} = author;
  if (typeof kits.installFrames === 'function') kits.installFrames(THREE);
  kits.installArchitectureKit(THREE);
  kits.installInteriorKit(THREE);
  kits.installLandscapeKit(THREE);
  kits.installFurnitureKit(THREE);
  kits.installMechanicalKit(THREE);

  const builders = {
    hero() {
      const scene = new THREE.Scene();
      const floor = new THREE.Mesh(
        new THREE.CylinderGeometry(2.6, 2.75, 0.14, 64),
        new THREE.MeshStandardMaterial({color: 0x334155, roughness: 0.72, metalness: 0.1}),
      );
      floor.name = 'Pedestal';
      floor.position.y = 0.07;
      floor.receiveShadow = true;
      scene.add(floor);

      const knot = new THREE.Mesh(
        new THREE.TorusKnotGeometry(0.82, 0.24, 180, 32),
        new THREE.MeshPhysicalMaterial({
          color: 0xd97706,
          metalness: 0.85,
          roughness: 0.22,
          clearcoat: 0.9,
          clearcoatRoughness: 0.12,
        }),
      );
      knot.name = 'HeroSculpture';
      knot.position.set(0, 1.32, 0);
      knot.castShadow = true;
      knot.receiveShadow = true;
      scene.add(knot);

      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const orb = new THREE.Mesh(
          new THREE.SphereGeometry(0.22, 32, 24),
          new THREE.MeshStandardMaterial({
            color: i % 2 === 0 ? 0xe2e8f0 : 0x38bdf8,
            metalness: i % 2 === 0 ? 0.1 : 0.7,
            roughness: 0.3,
          }),
        );
        orb.name = `AccentOrb_${i}`;
        orb.position.set(Math.cos(a) * 1.55, 0.36, Math.sin(a) * 1.55);
        orb.castShadow = true;
        orb.receiveShadow = true;
        scene.add(orb);
      }

      const sun = new THREE.DirectionalLight(0xfff5e4, 2.6);
      sun.position.set(4, 7, 5);
      sun.castShadow = true;
      sun.shadow.lightSize = 0.06;
      scene.add(sun);

      const rim = new THREE.PointLight(0x7dd3fc, 2.2, 12);
      rim.position.set(-3.5, 2.8, -2.5);
      scene.add(rim);

      scene.add(new THREE.HemisphereLight(0xe0f2fe, 0x1e293b, 0.65));
      return {scene, orbit: '35deg 65deg 5.2m'};
    },

    interior() {
      const scene = new THREE.Scene();
      const wallMat = new THREE.MeshStandardMaterial({color: 0xf1ece4, roughness: 0.88});
      const floorMat = new THREE.MeshStandardMaterial({color: 0x8b6b4a, roughness: 0.62});
      const floor = new THREE.Mesh(new THREE.BoxGeometry(8, 0.12, 6), floorMat);
      floor.name = 'RoomFloor';
      floor.position.set(0, -0.06, 0);
      floor.receiveShadow = true;
      scene.add(floor);

      const wallSpecs = [
        ['BackWall', 8, 3.0, 0.22, 0, 1.5, -3.0],
        ['LeftWall', 0.22, 3.0, 6.0, -4.0, 1.5, 0],
        ['RightWall', 0.22, 3.0, 6.0, 4.0, 1.5, 0],
        ['DividerWall', 2.6, 3.0, 0.18, 1.2, 1.5, -0.8],
      ];
      for (const [name, w, h, d, x, y, z] of wallSpecs) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d, 8, 6, 2), wallMat);
        m.name = name;
        m.position.set(x, y, z);
        m.castShadow = true;
        m.receiveShadow = true;
        scene.add(m);
      }

      // Furnishings: dense table, chairs, sofa, cabinets, pendant fixtures
      const woodMat = new THREE.MeshStandardMaterial({color: 0x6b4423, roughness: 0.52});
      const fabricMat = new THREE.MeshStandardMaterial({color: 0x475569, roughness: 0.92});
      const brassMat = new THREE.MeshStandardMaterial({color: 0xd4a34a, metalness: 0.85, roughness: 0.25});

      const tableTop = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.08, 1.1, 12, 2, 8), woodMat);
      tableTop.name = 'DiningTable';
      tableTop.position.set(-1.1, 0.76, -0.5);
      tableTop.castShadow = true;
      tableTop.receiveShadow = true;
      scene.add(tableTop);

      for (const [lx, lz] of [[-2.0, -0.9], [-0.2, -0.9], [-2.0, -0.1], [-0.2, -0.1]]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.03, 0.74, 24), woodMat);
        leg.position.set(lx, 0.37, lz);
        leg.castShadow = true;
        scene.add(leg);
      }

      // Curved lounge cushions & decorative vases to reach ~60-80K tris
      const seatGeo = new THREE.SphereGeometry(0.42, 48, 32);
      for (let i = 0; i < 12; i++) {
        const row = Math.floor(i / 4);
        const col = i % 4;
        const m = new THREE.Mesh(seatGeo, i % 3 === 0 ? brassMat : fabricMat);
        m.name = `InteriorProp_${i}`;
        m.scale.set(1.1, 0.65, 1.0);
        m.position.set(-2.6 + col * 1.7, 0.32 + (row === 1 ? 0.58 : 0), -1.8 + row * 1.6);
        m.castShadow = true;
        m.receiveShadow = true;
        scene.add(m);
      }

      const chandelierGeo = new THREE.TorusKnotGeometry(0.28, 0.06, 128, 24);
      for (let i = 0; i < 4; i++) {
        const p = new THREE.Mesh(chandelierGeo, brassMat);
        p.name = `Pendant_${i}`;
        p.position.set(-2.2 + i * 1.45, 2.35, -0.8 + (i % 2) * 1.1);
        p.castShadow = true;
        scene.add(p);
      }

      const sun = new THREE.DirectionalLight(0xfff1d6, 2.4);
      sun.position.set(5, 6, 6);
      sun.castShadow = true;
      sun.shadow.lightSize = 0.08;
      scene.add(sun);

      for (let i = 0; i < 3; i++) {
        const pt = new THREE.PointLight(0xffd6a5, 1.8, 7);
        pt.position.set(-2.0 + i * 2.0, 2.4, -0.6);
        scene.add(pt);
      }
      scene.add(new THREE.HemisphereLight(0xdbeafe, 0x3f2e21, 0.55));
      return {scene, orbit: '28deg 58deg 8.5m'};
    },

    dense() {
      const scene = new THREE.Scene();
      const ground = new THREE.Mesh(
        new THREE.BoxGeometry(28, 0.2, 28, 16, 1, 16),
        new THREE.MeshStandardMaterial({color: 0x3b5239, roughness: 0.94}),
      );
      ground.name = 'SiteGround';
      ground.position.y = -0.1;
      ground.receiveShadow = true;
      scene.add(ground);

      // Multi-volume house massing
      const stucco = new THREE.MeshStandardMaterial({color: 0xe7e2d9, roughness: 0.86});
      const roofMat = new THREE.MeshStandardMaterial({color: 0x334155, roughness: 0.72});
      const houseParts = [
        ['MainVolume', 9.0, 5.4, 7.0, 0, 2.7, 0, stucco],
        ['WingVolume', 5.2, 3.2, 4.6, 6.2, 1.6, 1.4, stucco],
        ['MainRoof', 9.8, 0.35, 7.8, 0, 5.55, 0, roofMat],
        ['WingRoof', 5.8, 0.3, 5.2, 6.2, 3.35, 1.4, roofMat],
      ];
      for (const [name, w, h, d, x, y, z, mat] of houseParts) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d, 8, 6, 8), mat);
        m.name = name;
        m.position.set(x, y, z);
        m.castShadow = true;
        m.receiveShadow = true;
        scene.add(m);
      }

      // Instanced foliage stress test: 180 trees × ~1,400 tris/canopy ≈ 252K instanced tris
      const canopyGeo = new THREE.SphereGeometry(0.95, 28, 25);
      const canopyMat = new THREE.MeshStandardMaterial({color: 0x2d6a4f, roughness: 0.85});
      const trunkGeo = new THREE.CylinderGeometry(0.14, 0.22, 2.2, 12);
      const trunkMat = new THREE.MeshStandardMaterial({color: 0x5c4033, roughness: 0.9});

      const treeCount = 180;
      const canopies = new THREE.InstancedMesh(canopyGeo, canopyMat, treeCount);
      canopies.name = 'InstancedCanopies';
      canopies.castShadow = true;
      canopies.receiveShadow = true;
      const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
      trunks.name = 'InstancedTrunks';
      trunks.castShadow = true;
      trunks.receiveShadow = true;

      const dummy = new THREE.Object3D();
      let idx = 0;
      for (let ring = 0; ring < 3 && idx < treeCount; ring++) {
        const count = 60;
        const rBase = 7.5 + ring * 2.4;
        for (let k = 0; k < count && idx < treeCount; k++, idx++) {
          const a = (k / count) * Math.PI * 2 + ring * 0.27;
          const r = rBase + ((k * 37) % 10) * 0.14;
          const x = Math.cos(a) * r;
          const z = Math.sin(a) * r;
          const s = 0.8 + ((k * 19 + ring * 7) % 10) * 0.06;

          dummy.position.set(x, 1.1 * s, z);
          dummy.scale.set(s, s, s);
          dummy.rotation.set(0, a, 0);
          dummy.updateMatrix();
          trunks.setMatrixAt(idx, dummy.matrix);

          dummy.position.set(x, 2.4 * s, z);
          dummy.scale.set(s * 1.15, s * 1.0, s * 1.15);
          dummy.updateMatrix();
          canopies.setMatrixAt(idx, dummy.matrix);
        }
      }
      canopies.instanceMatrix.needsUpdate = true;
      trunks.instanceMatrix.needsUpdate = true;
      scene.add(trunks);
      scene.add(canopies);

      const sun = new THREE.DirectionalLight(0xfff4df, 2.8);
      sun.position.set(12, 18, 14);
      sun.castShadow = true;
      sun.shadow.lightSize = 0.07;
      scene.add(sun);
      scene.add(new THREE.HemisphereLight(0xbae6fd, 0x263b22, 0.6));
      return {scene, orbit: '38deg 62deg 22m'};
    },

    a1() {
      const fixturePath = path.join(ROOT_DIR, 'evals/fixtures/a1_house.js');
      const code = fs.readFileSync(fixturePath, 'utf8');
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
      new Function('THREE', 'scene', 'camera', code)(THREE, scene, camera);
      return {scene, orbit: '36deg 64deg 18m'};
    },
  };

  const corpus = [];
  for (const id of sceneIds) {
    if (!builders[id]) {
      throw new Error(
        `Unknown scene "${id}". Valid scenes: ${Object.keys(builders).join(', ')}`,
      );
    }
    const {scene, orbit} = builders[id]();
    const stats = countSceneStats(scene);
    const glb = await exportSceneToGLB(scene);
    const glbB64 = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength).toString('base64');
    corpus.push({
      id,
      orbit,
      triangles: stats.triangles,
      vertices: stats.vertices,
      meshes: stats.meshes,
      instances: stats.instances,
      glbBytes: glb.byteLength,
      glbB64,
    });
  }
  return corpus;
}

function resolveChromeBinary(explicitBin) {
  if (explicitBin && fs.existsSync(explicitBin)) return explicitBin;
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(
    'Could not locate Chrome/Chromium binary. Pass --chrome /path/to/chrome or set CHROME_BIN.',
  );
}

function buildHarnessHtml(plan) {
  const planJson = JSON.stringify(plan).replace(/<\//g, '<\\/');
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; overflow: hidden; background: #0f172a; }
  three-live { display: block; }
</style>
<script src="three-live.min.js"></script>
<script src="three-live-studio.min.js"></script>
<script src="three-live-lighting.min.js"></script>
${plan.backend === 'webgpu' ? '<script src="three-live-webgpu.min.js"></script>' : ''}
</head>
<body>
<div id="stage"></div>
<script>
const PLAN = ${planJson};

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function runBenchmark() {
  const stage = document.getElementById('stage');
  const results = [];
  let glRenderer = 'unknown';
  let glVendor = 'unknown';
  let hasTimerQuery = false;

  const sceneBuffers = new Map();
  for (const sc of PLAN.scenes) {
    sceneBuffers.set(sc.id, b64ToBytes(sc.glbB64));
  }

  for (const sc of PLAN.scenes) {
    const glbBytes = sceneBuffers.get(sc.id);
    for (const res of PLAN.resolutions) {
      for (const feat of PLAN.features) {
        const el = document.createElement('three-live');
        el.style.width = res.width + 'px';
        el.style.height = res.height + 'px';
        el.setAttribute('camera-orbit', sc.orbit);
        el.setAttribute('shadow-maps', feat.shadowMaps);
        el.setAttribute('ambient-occlusion', feat.ambientOcclusion);
        el.setAttribute('ambient-occlusion-quality', feat.ambientOcclusionQuality);
        el.setAttribute('max-dpr', String(feat.maxDpr));
        el.setAttribute('renderer', PLAN.backend);
        stage.replaceChildren(el);
        el.loadModel(glbBytes.slice());
        el.jumpCameraToGoal?.();
        const viewer = el.viewer;
        if (!viewer) {
          throw new Error('ThreeLiveElement viewer failed to initialize');
        }
        viewer.autoRotate = false;
        viewer.stop();
        viewer.resize();
        const gl = viewer.getGLContext ? viewer.getGLContext() : null;
        if (gl && glRenderer === 'unknown') {
          const dbg = gl.getExtension('WEBGL_debug_renderer_info');
          glRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
          glVendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
        }
        const tq = gl ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
        if (tq) hasTimerQuery = true;

        const backingW = viewer.canvas ? viewer.canvas.width : res.width;
        const backingH = viewer.canvas ? viewer.canvas.height : res.height;
        const syncPixel = new Uint8Array(4);
        let orbitDeg = 35;
        const advanceOrbit = () => {
          orbitDeg = (orbitDeg + 8) % 360;
          viewer.setCamera?.(orbitDeg);
          viewer.update?.(0.25);
        };

        for (const motion of PLAN.motions) {
          // Warmup frames
          for (let w = 0; w < PLAN.warmup; w++) {
            if (motion === 'orbit') advanceOrbit();
            viewer.render();
            if (gl) {
              gl.finish();
              gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, syncPixel);
            }
          }

          const aoBefore = window.ThreeLiveLighting?.getLightingAOStats?.(viewer) || null;
          const cpuMs = [];
          const syncedMs = [];
          const gpuQueryMs = [];

          for (let f = 0; f < PLAN.frames; f++) {
            if (motion === 'orbit') advanceOrbit();
            let q = null;
            if (gl && tq) {
              q = gl.createQuery();
              gl.beginQuery(tq.TIME_ELAPSED_EXT, q);
            }
            const t0 = performance.now();
            viewer.render();
            const t1 = performance.now();
            if (gl && tq && q) {
              gl.endQuery(tq.TIME_ELAPSED_EXT);
            }
            if (gl) {
              gl.finish();
              gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, syncPixel);
            }
            const t2 = performance.now();
            cpuMs.push(t1 - t0);
            syncedMs.push(t2 - t0);
            if (gl && tq && q) {
              const avail = gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE);
              const disjoint = gl.getParameter(tq.GPU_DISJOINT_EXT);
              if (avail && !disjoint) {
                gpuQueryMs.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
              }
              gl.deleteQuery(q);
            }
          }

          const aoAfter = window.ThreeLiveLighting?.getLightingAOStats?.(viewer) || null;
          results.push({
            scene: sc.id,
            triangles: sc.triangles,
            resolution: res.id,
            cssWidth: res.width,
            cssHeight: res.height,
            dpr: res.dpr,
            backingWidth: backingW,
            backingHeight: backingH,
            feature: feat.id,
            motion,
            cpuMs,
            syncedMs,
            gpuQueryMs,
            aoBackend: aoAfter?.activeBackend || 'off',
            aoWidth: aoAfter?.width || 0,
            aoHeight: aoAfter?.height || 0,
            gtaoPassesDelta: aoAfter && aoBefore ? aoAfter.gtaoPasses - aoBefore.gtaoPasses : 0,
            gtaoCacheHitsDelta: aoAfter && aoBefore ? aoAfter.cacheHits - aoBefore.cacheHits : 0,
          });
        }
        el.remove();
      }
    }
  }

  const out = document.createElement('script');
  out.id = 'bench-report';
  out.type = 'application/json';
  out.textContent = JSON.stringify({
    backend: PLAN.backend,
    glVendor,
    glRenderer,
    hasTimerQuery,
    results,
  });
  document.body.appendChild(out);
}

try {
  runBenchmark();
} catch (err) {
  const out = document.createElement('script');
  out.id = 'bench-report';
  out.type = 'application/json';
  out.textContent = JSON.stringify({error: String((err && err.stack) || err)});
  document.body.appendChild(out);
}
</script>
</body>
</html>`;
}

function runChromeBenchmark(chromeBin, tmpDir, plan, {swiftshader, maxDprWindow, maxWidth, maxHeight}) {
  return new Promise((resolve, reject) => {
    const htmlPath = path.join(tmpDir, 'bench-harness.html');
    fs.writeFileSync(htmlPath, buildHarnessHtml(plan), 'utf8');

    const args = [
      '--headless=new',
      '--no-sandbox',
      '--no-first-run',
      '--disable-extensions',
      '--disable-component-extensions-with-background-pages',
      '--disable-background-networking',
      '--allow-file-access-from-files',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      `--force-device-scale-factor=${maxDprWindow}`,
      `--window-size=${Math.max(maxWidth, 1280)},${Math.max(maxHeight, 720)}`,
      '--dump-dom',
    ];
    if (plan.backend === 'webgpu') {
      args.push('--enable-unsafe-webgpu');
    }
    if (swiftshader) {
      args.push('--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader');
    }
    args.push(`file://${htmlPath}`);

    const child = spawn(chromeBin, args, {stdio: ['ignore', 'pipe', 'pipe']});
    const outChunks = [];
    const errChunks = [];
    child.stdout.on('data', (c) => outChunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', reject);
    child.on('close', (code) => {
      const domOut = Buffer.concat(outChunks).toString('utf8');
      const match = domOut.match(
        /<script id="bench-report" type="application\/json">([\s\S]*?)<\/script>/,
      );
      if (!match || !match[1]) {
        const stderr = Buffer.concat(errChunks).toString('utf8').slice(-800);
        reject(
          new Error(
            `Chrome benchmark exited with code ${code} without bench-report JSON.\n${stderr}`,
          ),
        );
        return;
      }
      const parsed = JSON.parse(match[1]);
      if (parsed.error) {
        reject(new Error(`In-browser benchmark error: ${parsed.error}`));
        return;
      }
      resolve(parsed);
    });
  });
}

/** Formats benchmark rows as a GitHub-flavored Markdown table. */
export function formatMarkdownTable(report) {
  const lines = [
    `### Three-Live GPU Resolution Benchmark (${report.backend.toUpperCase()})`,
    `- **Renderer:** \`${report.glRenderer}\` (${report.glVendor})`,
    `- **Timer Query (\`EXT_disjoint_timer_query_webgl2\`):** ${report.hasTimerQuery ? 'available' : 'unavailable (using gl.finish synced frame time)'}`,
    '',
    '| Scene | Tris | Res (Backing) | Feature | Motion | p50 ms | p95 ms | p99 ms | Est FPS | GTAO Target | GTAO Passes / Hits |',
    '| :--- | ---: | :--- | :--- | :--- | ---: | ---: | ---: | ---: | :--- | ---: |',
  ];
  for (const row of report.rows) {
    const primary = row.gpuQuery.count > 0 ? row.gpuQuery : row.synced;
    const aoTarget = row.aoWidth > 0 ? `${row.aoWidth}×${row.aoHeight}` : '—';
    const aoCounts =
      row.aoBackend !== 'off'
        ? `${row.gtaoPassesDelta} / ${row.gtaoCacheHitsDelta}`
        : '—';
    lines.push(
      `| ${row.scene} | ${row.triangles.toLocaleString('en-US')} | ${row.resolution} (${row.backingWidth}×${row.backingHeight}) | ${row.feature} | ${row.motion} | ${primary.p50.toFixed(2)} | ${primary.p95.toFixed(2)} | ${primary.p99.toFixed(2)} | ${primary.fpsP50.toFixed(1)} | ${aoTarget} | ${aoCounts} |`,
    );
  }
  return lines.join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  const cfg = parseArgs(argv);
  if (cfg.help) {
    console.log(`Usage: node scripts/bench-gpu.mjs [options]
  --res <list>        Comma-separated resolutions (1080p,1440p,1440p-2x,4k,WxH[@DPR])
  --scenes <list>     Comma-separated scenes (hero,interior,dense,a1)
  --features <list>   Comma-separated features (${Object.keys(FEATURE_PRESETS).join(',')})
  --motion <list>     static,orbit (default: static,orbit)
  --frames <n>        Measured frames per cell (default: 24)
  --warmup <n>        Warmup frames per cell (default: 5)
  --backend <name>    webgl2 | webgpu (default: webgl2)
  --swiftshader       Force software ANGLE SwiftShader rasterizer
  --quick             Fast preset (hero+interior, 1080p/1440p/4k, 6 frames)
  --json <path>       Write machine-readable JSON report
  --chrome <path>     Explicit Chrome/Chromium binary path
  --dry-run           Build scenes & validate matrix without launching Chrome`);
    return null;
  }

  const scenes = await buildSceneCorpus(cfg.scenes);
  const features = cfg.features.map((f) => FEATURE_PRESETS[f]);

  if (cfg.dryRun) {
    const summary = {
      dryRun: true,
      backend: cfg.backend,
      scenes: scenes.map(({id, triangles, vertices, meshes, instances, glbBytes}) => ({
        id,
        triangles,
        vertices,
        meshes,
        instances,
        glbBytes,
      })),
      resolutions: cfg.parsedResolutions,
      features: features.map((f) => f.id),
      motions: cfg.motions,
      totalCells: scenes.length * cfg.parsedResolutions.length * features.length * cfg.motions.length,
    };
    console.log(JSON.stringify(summary, null, 2));
    return summary;
  }

  const distDir = process.env.THREE_LIVE_DIST_DIR
    ? path.resolve(process.env.THREE_LIVE_DIST_DIR)
    : path.join(ROOT_DIR, 'three-live/dist');
  const requiredBundles = [
    'three-live.min.js',
    'three-live-studio.min.js',
    'three-live-lighting.min.js',
  ];
  if (cfg.backend === 'webgpu') requiredBundles.push('three-live-webgpu.min.js');
  for (const b of requiredBundles) {
    if (!fs.existsSync(path.join(distDir, b))) {
      throw new Error(`Missing ${b} in ${distDir}. Run \`npm run build\` first.`);
    }
  }

  const chromeBin = resolveChromeBinary(cfg.chromeBin);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-gpu-bench-'));
  try {
    for (const b of requiredBundles) {
      fs.copyFileSync(path.join(distDir, b), path.join(tmpDir, b));
    }

    // Group runs by dpr so Chrome's --force-device-scale-factor matches cleanly.
    const byDpr = new Map();
    for (const r of cfg.parsedResolutions) {
      if (!byDpr.has(r.dpr)) byDpr.set(r.dpr, []);
      byDpr.get(r.dpr).push(r);
    }

    const allRows = [];
    let glVendor = 'unknown';
    let glRenderer = 'unknown';
    let hasTimerQuery = false;

    for (const [dpr, resList] of byDpr.entries()) {
      const maxWidth = Math.max(...resList.map((r) => r.width));
      const maxHeight = Math.max(...resList.map((r) => r.height));
      const plan = {
        backend: cfg.backend,
        scenes,
        resolutions: resList,
        features,
        motions: cfg.motions,
        frames: cfg.frames,
        warmup: cfg.warmup,
      };
      const raw = await runChromeBenchmark(chromeBin, tmpDir, plan, {
        swiftshader: cfg.swiftshader,
        maxDprWindow: dpr,
        maxWidth,
        maxHeight,
      });
      glVendor = raw.glVendor;
      glRenderer = raw.glRenderer;
      hasTimerQuery = hasTimerQuery || raw.hasTimerQuery;
      for (const r of raw.results) {
        allRows.push({
          ...r,
          cpu: summarizeSamples(r.cpuMs),
          synced: summarizeSamples(r.syncedMs),
          gpuQuery: summarizeSamples(r.gpuQueryMs),
        });
      }
    }

    const report = {
      timestamp: new Date().toISOString(),
      backend: cfg.backend,
      swiftshader: cfg.swiftshader,
      glVendor,
      glRenderer,
      hasTimerQuery,
      frames: cfg.frames,
      warmup: cfg.warmup,
      rows: allRows,
    };

    console.log(formatMarkdownTable(report));
    if (cfg.jsonOut) {
      fs.writeFileSync(cfg.jsonOut, JSON.stringify(report, null, 2), 'utf8');
      console.log(`\nWrote JSON report to ${cfg.jsonOut}`);
    }
    return report;
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

const isDirectCli = (() => {
  if (!process.argv[1]) return false;
  const arg = path.resolve(process.argv[1]);
  if (arg === __filename) return true;
  try {
    return fs.realpathSync(arg) === fs.realpathSync(__filename);
  } catch {
    return false;
  }
})();

if (isDirectCli) {
  main().catch((err) => {
    console.error(err?.stack || String(err));
    process.exit(1);
  });
}
