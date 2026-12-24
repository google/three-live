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
 * @fileoverview Headless-Chrome Golden A/B Render-Fidelity Sweep comparing
 * `three-live-viewer.min.js` side-by-side against official
 * `@google/model-viewer` across all upstream `packages/shared-assets/models`
 * (plus optional Khronos glTF-Sample-Assets and staging, neutral/legacy IBL,
 * UltraHDR/HDR/LDR environment & skybox, shadow, tone-mapping, PBR Next live
 * mutation, and `<extra-model>` scenes with differential sanity gates).
 *
 * Usage:
 *   npm run build
 *   node scripts/test-model-viewer-golden-e2e.mjs \
 *     --upstream-dir /path/to/model-viewer \
 *     --official-mv-dir /path/to/@google/model-viewer/dist \
 *     [--khronos-dir /path/to/khronos-models] \
 *     [--out /path/to/results.json] \
 *     [--max-avg-mae 2.5] [--min-avg-iou 0.99] [--min-compared 54] \
 *     [--chrome /usr/bin/google-chrome] [--dry-run]
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import {spawn, execFileSync} from 'child_process';
import {fileURLToPath} from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function argVal(name, envName, fallback = '') {
  const i = process.argv.indexOf(name);
  if (i !== -1 && i + 1 < process.argv.length) return process.argv[i + 1];
  if (envName && process.env[envName]) return process.env[envName];
  return fallback;
}

function findChrome(explicit) {
  if (explicit) return explicit;
  for (const cand of [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'google-chrome',
    'chromium',
  ]) {
    if (cand.startsWith('/') && fs.existsSync(cand)) return cand;
    try {
      const p = execFileSync('which', [cand], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
      if (p) return p;
    } catch {
      // continue searching
    }
  }
  return '/usr/bin/google-chrome';
}

function safeJoin(root, rel) {
  const base = path.resolve(root);
  const full = path.resolve(base, rel.replace(/^\/+/, ''));
  return full === base || full.startsWith(base + path.sep) ? full : null;
}

const DRY_RUN = process.argv.includes('--dry-run');
const UPSTREAM = argVal('--upstream-dir', 'MV_UPSTREAM_DIR');
const OFFICIAL_MV_DIR = argVal('--official-mv-dir', 'OFFICIAL_MV_DIR');
const KHRONOS_DIR = argVal('--khronos-dir', 'KHRONOS_MODELS_DIR');
const OUT_FILE = argVal('--out', 'PARITY_GOLDEN_OUT');
const MAX_AVG_MAE = Number(argVal('--max-avg-mae', 'MAX_AVG_MAE', '2.5'));
const MIN_AVG_IOU = Number(argVal('--min-avg-iou', 'MIN_AVG_IOU', '0.99'));
const MIN_COMPARED = Number(argVal('--min-compared', 'MIN_COMPARED', '54'));
const TIMEOUT_MS = Number(argVal('--timeout', 'PARITY_TIMEOUT_MS', '420000'));
const CHROME_BIN = findChrome(argVal('--chrome', 'CHROME_BIN'));

const VIEWER_BUNDLE = path.join(REPO, 'three-live/dist/three-live-viewer.min.js');
const EXTRA_MODEL_BUNDLE = path.join(REPO, 'three-live/dist/three-live-extra-model.min.js');
const SHARED_MODELS_DIR = UPSTREAM ? path.join(UPSTREAM, 'packages/shared-assets/models') : '';
const SHARED_ENVS_DIR = UPSTREAM ? path.join(UPSTREAM, 'packages/shared-assets/environments') : '';
const DRACO_DIR = path.join(REPO, 'node_modules/three/examples/jsm/libs/draco/gltf');
const BASIS_DIR = path.join(REPO, 'node_modules/three/examples/jsm/libs/basis');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ktx2': 'image/ktx2',
  '.hdr': 'application/octet-stream',
};

function discoverModels() {
  const models = [];
  const walk = (dir, base, prefix) => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, base, prefix);
      } else if (entry.name.endsWith('.glb') || entry.name.endsWith('.gltf')) {
        const rel = path.relative(base, full).replace(/\\/g, '/');
        models.push({
          name: `${prefix === '/khronos/' ? 'khronos/' : ''}${rel}`,
          url: `${prefix}${rel}`,
        });
      }
    }
  };
  walk(SHARED_MODELS_DIR, SHARED_MODELS_DIR, '/shared-models/');
  if (KHRONOS_DIR && fs.existsSync(KHRONOS_DIR)) {
    walk(KHRONOS_DIR, KHRONOS_DIR, '/khronos/');
  }
  models.sort((a, b) => a.name.localeCompare(b.name));
  // Parity feature scenes: staging transforms, built-in legacy/neutral IBL,
  // UltraHDR/HDR/LDR environments, skybox (with & without skybox-height),
  // shadows, tone-mapping curves, PBR Next live mutations, and <extra-model>.
  models.push(
    {name: 'pr2/Astronaut orientation=45deg 0deg 0deg', url: '/shared-models/Astronaut.glb', attrs: {orientation: '45deg 0deg 0deg'}},
    {name: 'pr2/Astronaut scale=1 2 1', url: '/shared-models/Astronaut.glb', attrs: {scale: '1 2 1'}},
    {name: 'pr2/cube.gltf orientation+scale', url: '/shared-models/cube.gltf', attrs: {orientation: '90deg 90deg 90deg', scale: '1 2 3'}},
    {name: 'pr2/Astronaut skybox-height=1m', url: '/shared-models/Astronaut.glb', attrs: {'skybox-image': '/environments/spruit_sunrise_1k_LDR.jpg', 'skybox-height': '1m'}},
    {name: 'pr4b/Astronaut emissive', url: '/shared-models/Astronaut.glb', mutate: 'emissive'},
    {name: 'pr4b/Astronaut baseColor', url: '/shared-models/Astronaut.glb', mutate: 'baseColor'},
    {name: 'pr5/cube+extra-model', url: '/shared-models/cube.gltf', extras: [{src: '/shared-models/cube.gltf', offset: '2m 0m 0m', scale: '0.5 0.5 0.5'}]},
    {name: 'env/reflective-sphere legacy', url: '/shared-models/reflective-sphere.gltf', attrs: {'environment-image': 'legacy'}},
    {name: 'env/Astronaut legacy', url: '/shared-models/Astronaut.glb', attrs: {'environment-image': 'legacy'}},
    {name: 'env/reflective-sphere spruit HDR.jpg', url: '/shared-models/reflective-sphere.gltf', attrs: {'environment-image': '/environments/spruit_sunrise_1k_HDR.jpg'}},
    {name: 'env/reflective-sphere spruit HDR.hdr', url: '/shared-models/reflective-sphere.gltf', attrs: {'environment-image': '/environments/spruit_sunrise_1k_HDR.hdr'}},
    {name: 'env/reflective-sphere spruit LDR.jpg', url: '/shared-models/reflective-sphere.gltf', attrs: {'environment-image': '/environments/spruit_sunrise_1k_LDR.jpg'}},
    {name: 'env/cube spruit HDR.jpg', url: '/shared-models/cube.gltf', attrs: {'environment-image': '/environments/spruit_sunrise_1k_HDR.jpg'}},
    {name: 'env/cube spruit LDR.jpg', url: '/shared-models/cube.gltf', attrs: {'environment-image': '/environments/spruit_sunrise_1k_LDR.jpg'}},
    {name: 'env/Astronaut neutral_HDR.jpg', url: '/shared-models/Astronaut.glb', attrs: {'environment-image': '/environments/neutral_HDR.jpg'}},
    {name: 'env/Astronaut exposure=1.5 HDR.jpg', url: '/shared-models/Astronaut.glb', attrs: {'environment-image': '/environments/spruit_sunrise_1k_HDR.jpg', exposure: '1.5'}},
    {name: 'env/Astronaut skybox LDR', url: '/shared-models/Astronaut.glb', attrs: {'skybox-image': '/environments/spruit_sunrise_1k_LDR.jpg'}},
    {name: 'env/Astronaut skybox whipple HDR.jpg', url: '/shared-models/Astronaut.glb', attrs: {'skybox-image': '/environments/whipple_creek_regional_park_1k_HDR.jpg'}},
    {name: 'env/pbr-spheres skybox HDR.hdr', url: '/shared-models/pbr-spheres.glb', attrs: {'skybox-image': '/environments/spruit_sunrise_1k_HDR.hdr'}},
    {name: 'shadow/Astronaut i=1 s=1', url: '/shared-models/Astronaut.glb', attrs: {'shadow-intensity': '1', 'shadow-softness': '1'}},
    {name: 'shadow/Astronaut i=1 s=0', url: '/shared-models/Astronaut.glb', attrs: {'shadow-intensity': '1', 'shadow-softness': '0'}},
    {name: 'tonemap/Astronaut aces', url: '/shared-models/Astronaut.glb', attrs: {'tone-mapping': 'aces'}},
    {name: 'tonemap/Astronaut agx', url: '/shared-models/Astronaut.glb', attrs: {'tone-mapping': 'agx'}},
    {name: 'pbr/ToyCar transmission+volume', url: '/shared-models/twitter/ToyCar.glb', attrs: {'skybox-image': '/environments/spruit_sunrise_1k_LDR.jpg'}, mutate: 'toycarTransmission'},
    {name: 'pbr/cube transmission+volume', url: '/synthetic/transmissive-cube.gltf', attrs: {'skybox-image': '/environments/spruit_sunrise_1k_HDR.jpg', 'camera-orbit': '25deg 70deg 105%'}, mutate: 'cubeTransmissionVolume'},
  );
  return models;
}

function buildHtml(scriptTag, models) {
  return `<!DOCTYPE html><html><head><style>
    body { margin: 0; background: #fff; }
    model-viewer { width: 400px; height: 400px; display: block; }
  </style>${scriptTag}</head><body>
  <div id="host"></div>
  <script>
  (async () => {
    const mvCtor = customElements.get('model-viewer');
    if (mvCtor) {
      if ('dracoDecoderLocation' in mvCtor) mvCtor.dracoDecoderLocation = '/draco/';
      if ('dracoDecoderPath' in mvCtor) mvCtor.dracoDecoderPath = '/draco/';
      if ('ktx2TranscoderLocation' in mvCtor) mvCtor.ktx2TranscoderLocation = '/basis/';
    }
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 160;
    const ctx = c.getContext('2d');
    const results = {};
    const models = ${JSON.stringify(models)};
    for (const m of models) {
      const host = document.getElementById('host');
      host.innerHTML = '';
      const mv = document.createElement('model-viewer');
      mv.setAttribute('src', m.url);
      mv.setAttribute('camera-orbit', '0deg 75deg 105%');
      for (const [k, v] of Object.entries(m.attrs || {})) mv.setAttribute(k, v);
      for (const ex of (m.extras || [])) {
        const em = document.createElement('extra-model');
        for (const [k, v] of Object.entries(ex)) em.setAttribute(k, v);
        mv.appendChild(em);
      }
      const envAttr = m.attrs?.['environment-image'] || '';
      const skyAttr = m.attrs?.['skybox-image'] || '';
      const isCustomEnv = Boolean(envAttr && envAttr !== 'neutral' && envAttr !== 'legacy');
      const hasAsyncEnv = Boolean(skyAttr || isCustomEnv || envAttr === 'legacy');
      let mvEnvChanged = false;
      let resolveMvEnv = null;
      if (hasAsyncEnv) {
        mv.addEventListener('environment-change', () => {
          mvEnvChanged = true;
          if (resolveMvEnv) resolveMvEnv();
        });
      }
      const capturePixels = async () => {
        const url = mv.toDataURL('image/png');
        const img = new Image();
        img.src = url;
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
        ctx.clearRect(0, 0, 160, 160);
        ctx.drawImage(img, 0, 0, 160, 160);
        const raw = ctx.getImageData(0, 0, 160, 160).data;
        const px = new Array(raw.length);
        for (let i = 0; i < raw.length; i += 4) {
          const a = raw[i + 3] / 255;
          px[i] = Math.round(raw[i] * a + 255 * (1 - a));
          px[i + 1] = Math.round(raw[i + 1] * a + 255 * (1 - a));
          px[i + 2] = Math.round(raw[i + 2] * a + 255 * (1 - a));
          px[i + 3] = raw[i + 3];
        }
        return px;
      };
      host.appendChild(mv);
      try {
        await new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error('timeout')), 15000);
          mv.addEventListener('load', () => { clearTimeout(t); res(); }, {once: true});
          mv.addEventListener('error', (e) => { clearTimeout(t); rej(new Error('load error: ' + (e.detail?.type || e.message || 'unknown'))); }, {once: true});
        });
        if (hasAsyncEnv) {
          if (mv.viewer) {
            // Deterministically wait for three-live's async env/skybox upload & PMREM bake.
            const deadline = Date.now() + 12000;
            while (Date.now() < deadline) {
              const skyOk = !skyAttr || Boolean(mv.viewer.skyboxTexture);
              const envTex = mv.viewer.environmentTexture;
              const envOk = isCustomEnv || (skyAttr && !envAttr)
                ? Boolean(envTex && envTex.name !== 'neutral' && envTex.name !== 'legacy')
                : envAttr === 'legacy'
                  ? envTex?.name === 'legacy'
                  : true;
              if (skyOk && envOk) break;
              await new Promise((r) => setTimeout(r, 50));
            }
          } else if (!mvEnvChanged) {
            // Official <model-viewer>: start wait timer only after load resolves.
            await new Promise((res) => {
              const t = setTimeout(res, 12000);
              resolveMvEnv = () => { clearTimeout(t); res(); };
            });
          }
          await new Promise((r) => setTimeout(r, 400));
        }
        let preMutatePx = null;
        if (m.mutate) {
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          preMutatePx = await capturePixels();
        }
        if (m.mutate === 'emissive') {
          const mat = mv.model.materials[0];
          mat.setEmissiveFactor([1, 0.3, 0]);
          mat.setEmissiveStrength(1.5);
        } else if (m.mutate === 'baseColor') {
          mv.model.materials[0].pbrMetallicRoughness.setBaseColorFactor([0.2, 0.6, 1, 1]);
        } else if (m.mutate === 'toycarTransmission') {
          const glass = mv.model.materials.find((x) => x.name === 'Glass' || (x.isLoaded !== false && x.transmissionFactor > 0));
          if (!glass) throw new Error('missing transmissive Glass material on ToyCar');
          if (glass.ensureLoaded) await glass.ensureLoaded();
          glass.pbrMetallicRoughness.setBaseColorFactor([0.95, 0.95, 1, 1]);
          glass.setTransmissionFactor(0.92);
          glass.setIor(1.65);
          glass.setThicknessFactor(0.2);
          glass.setAttenuationColor([0.1, 0.2, 0.95]);
          glass.setAttenuationDistance(0.05);
        } else if (m.mutate === 'cubeTransmissionVolume') {
          const mat = mv.model.materials[0];
          if (!mat) throw new Error('missing material on transmissive cube');
          if (mat.ensureLoaded) await mat.ensureLoaded();
          mat.pbrMetallicRoughness.setBaseColorFactor([0.95, 1.0, 0.98, 1]);
          mat.pbrMetallicRoughness.setRoughnessFactor(0.08);
          mat.setTransmissionFactor(0.95);
          mat.setIor(1.55);
          mat.setThicknessFactor(1.6);
          mat.setAttenuationColor([0.08, 0.85, 0.42]);
          mat.setAttenuationDistance(0.7);
        }
        await new Promise((r) => setTimeout(r, 300));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const pixels = await capturePixels();
        let mutationMae = null;
        if (preMutatePx) {
          let sum = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            sum += (Math.abs(pixels[i] - preMutatePx[i]) + Math.abs(pixels[i + 1] - preMutatePx[i + 1]) + Math.abs(pixels[i + 2] - preMutatePx[i + 2])) / 3;
          }
          mutationMae = +(sum / (pixels.length / 4)).toFixed(2);
        }
        const dim = mv.getDimensions ? mv.getDimensions() : null;
        const orb = mv.getCameraOrbit ? mv.getCameraOrbit() : null;
        results[m.name] = {
          pixels,
          mutationMae,
          dim: dim ? [+dim.x.toFixed(3), +dim.y.toFixed(3), +dim.z.toFixed(3)] : null,
          radius: orb ? +orb.radius.toFixed(3) : null,
        };
      } catch (err) {
        results[m.name] = {error: String((err && err.message) || err)};
      }
    }
    await fetch('/report', {method: 'POST', body: JSON.stringify(results)});
  })();
  </script></body></html>`;
}

async function runPage(html, timeoutMs) {
  let resolveReport;
  const reportPromise = new Promise((r) => (resolveReport = r));
  const server = http.createServer((req, res) => {
    let urlPath;
    try {
      urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (urlPath === '/report' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          res.writeHead(200);
          res.end('ok');
          resolveReport(parsed);
        } catch (err) {
          res.writeHead(400);
          res.end(String(err));
        }
      });
      return;
    }
    if (urlPath === '/') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      res.end(html);
      return;
    }
    if (urlPath === '/synthetic/transmissive-cube.gltf') {
      try {
        const cubePath = path.join(SHARED_MODELS_DIR, 'cube.gltf');
        const gltf = JSON.parse(fs.readFileSync(cubePath, 'utf8'));
        gltf.extensionsUsed = Array.from(new Set([
          ...(gltf.extensionsUsed || []),
          'KHR_materials_transmission',
          'KHR_materials_volume',
          'KHR_materials_ior',
        ]));
        const mats = Array.isArray(gltf.materials) && gltf.materials.length ? gltf.materials : [{}];
        mats[0] = {
          ...mats[0],
          name: 'VolumeGlass',
          pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.1},
          extensions: {
            KHR_materials_transmission: {transmissionFactor: 0.5},
            KHR_materials_volume: {thicknessFactor: 0.5, attenuationDistance: 2.0, attenuationColor: [1, 1, 1]},
            KHR_materials_ior: {ior: 1.45},
          },
        };
        gltf.materials = mats;
        for (const mesh of gltf.meshes || []) {
          for (const prim of mesh.primitives || []) prim.material = 0;
        }
        for (const item of [...(gltf.buffers || []), ...(gltf.images || [])]) {
          if (item.uri && !item.uri.startsWith('data:') && !item.uri.startsWith('/')) {
            item.uri = '/shared-models/' + item.uri;
          }
        }
        res.writeHead(200, {'Content-Type': 'model/gltf+json'});
        res.end(JSON.stringify(gltf));
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
      return;
    }
    let fp = null;
    if (urlPath === '/three-live-viewer.min.js') {
      fp = VIEWER_BUNDLE;
    } else if (urlPath === '/three-live-extra-model.min.js') {
      fp = EXTRA_MODEL_BUNDLE;
    } else if (urlPath === '/official-model-viewer.min.js') {
      fp = path.join(OFFICIAL_MV_DIR, 'model-viewer.min.js');
    } else if (urlPath.startsWith('/shared-models/')) {
      fp = safeJoin(SHARED_MODELS_DIR, urlPath.slice('/shared-models/'.length));
    } else if (urlPath.startsWith('/environments/')) {
      fp = safeJoin(SHARED_ENVS_DIR, urlPath.slice('/environments/'.length));
    } else if (urlPath.startsWith('/khronos/') && KHRONOS_DIR) {
      fp = safeJoin(KHRONOS_DIR, urlPath.slice('/khronos/'.length));
    } else if (urlPath.startsWith('/draco/')) {
      fp = safeJoin(DRACO_DIR, urlPath.slice('/draco/'.length));
    } else if (urlPath.startsWith('/basis/')) {
      fp = safeJoin(BASIS_DIR, urlPath.slice('/basis/'.length));
    }
    if (fp && fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      const ext = path.extname(fp).toLowerCase();
      res.writeHead(200, {'Content-Type': MIME[ext] || 'application/octet-stream'});
      fs.createReadStream(fp).pipe(res);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const {port} = server.address();
  const proc = spawn(
    CHROME_BIN,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu-sandbox',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--use-gl=angle',
      '--use-angle=swiftshader-webgl',
      '--enable-unsafe-swiftshader',
      '--window-size=600,600',
      `http://127.0.0.1:${port}/`,
    ],
    {stdio: 'ignore'},
  );
  try {
    return await Promise.race([
      reportPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('Chrome run timed out')), timeoutMs)),
    ]);
  } finally {
    proc.kill('SIGKILL');
    server.close();
  }
}

async function main() {
  if (DRY_RUN) {
    console.log(JSON.stringify({
      script: 'test-model-viewer-golden-e2e.mjs',
      repo: REPO,
      viewerBundleExists: fs.existsSync(VIEWER_BUNDLE),
      extraModelBundleExists: fs.existsSync(EXTRA_MODEL_BUNDLE),
      upstreamDir: UPSTREAM || '(required: --upstream-dir or MV_UPSTREAM_DIR)',
      officialMvDir: OFFICIAL_MV_DIR || '(required: --official-mv-dir or OFFICIAL_MV_DIR)',
      khronosDir: KHRONOS_DIR || '(optional)',
      chromeBin: CHROME_BIN,
      timeoutMs: TIMEOUT_MS,
      sceneCount: SHARED_MODELS_DIR && fs.existsSync(SHARED_MODELS_DIR) ? discoverModels().length : null,
      thresholds: {maxAvgMae: MAX_AVG_MAE, minAvgIou: MIN_AVG_IOU, minCompared: MIN_COMPARED},
    }, null, 2));
    process.exit(0);
  }
  if (!fs.existsSync(VIEWER_BUNDLE)) {
    throw new Error(`Missing viewer bundle at ${VIEWER_BUNDLE}. Run "npm run build" first.`);
  }
  if (!fs.existsSync(EXTRA_MODEL_BUNDLE)) {
    throw new Error(`Missing extra-model plugin bundle at ${EXTRA_MODEL_BUNDLE}. Run "npm run build" first.`);
  }
  if (!UPSTREAM || !fs.existsSync(SHARED_MODELS_DIR)) {
    throw new Error('Missing --upstream-dir (or MV_UPSTREAM_DIR) containing packages/shared-assets/models.');
  }
  if (!OFFICIAL_MV_DIR || !fs.existsSync(path.join(OFFICIAL_MV_DIR, 'model-viewer.min.js'))) {
    throw new Error('Missing --official-mv-dir (or OFFICIAL_MV_DIR) containing model-viewer.min.js.');
  }

  const models = discoverModels();
  console.log(`Running A/B Render-Fidelity Sweep across ${models.length} scenes...`);

  // Interleave chunks so heavy async env/skybox, shadow, and transmission scenes balance evenly.
  // Run <extra-model> scenes on an isolated page with the opt-in extra-model plugin so the
  // shared three-live-viewer.min.js pages stay lean and uncontaminated.
  const baseModels = models.filter((m) => !(m.extras && m.extras.length));
  const extraModels = models.filter((m) => m.extras && m.extras.length);
  const tlC1 = baseModels.filter((_, i) => i % 2 === 0);
  const tlC2 = baseModels.filter((_, i) => i % 2 === 1);
  const c1 = models.filter((_, i) => i % 2 === 0);
  const c2 = models.filter((_, i) => i % 2 === 1);

  const [tl1, tl2, tlExtra, mv1, mv2] = await Promise.all([
    runPage(buildHtml('<script src="/three-live-viewer.min.js"></script>', tlC1), TIMEOUT_MS),
    runPage(buildHtml('<script src="/three-live-viewer.min.js"></script>', tlC2), TIMEOUT_MS),
    extraModels.length
      ? runPage(
          buildHtml(
            '<script src="/three-live-viewer.min.js"></script><script src="/three-live-extra-model.min.js"></script>',
            extraModels,
          ),
          TIMEOUT_MS,
        )
      : Promise.resolve({}),
    runPage(buildHtml('<script type="module" src="/official-model-viewer.min.js"></script>', c1), TIMEOUT_MS),
    runPage(buildHtml('<script type="module" src="/official-model-viewer.min.js"></script>', c2), TIMEOUT_MS),
  ]);
  const tlAll = {...tl1, ...tl2, ...tlExtra};
  const mvAll = {...mv1, ...mv2};

  const diffPixels = (pxA, pxB) => {
    let absDiff = 0;
    let sqDiff = 0;
    let fgUnion = 0;
    let fgInter = 0;
    const nPx = pxA.length / 4;
    for (let i = 0; i < pxA.length; i += 4) {
      const dr = Math.abs(pxA[i] - pxB[i]);
      const dg = Math.abs(pxA[i + 1] - pxB[i + 1]);
      const db = Math.abs(pxA[i + 2] - pxB[i + 2]);
      absDiff += (dr + dg + db) / 3;
      sqDiff += (dr * dr + dg * dg + db * db) / 3;
      const aFg = pxA[i + 3] > 12;
      const bFg = pxB[i + 3] > 12;
      if (aFg || bFg) fgUnion++;
      if (aFg && bFg) fgInter++;
    }
    return {
      mae: +(absDiff / nPx).toFixed(2),
      rms: +Math.sqrt(sqDiff / nPx).toFixed(2),
      iou: +(fgUnion > 0 ? fgInter / fgUnion : 1).toFixed(4),
    };
  };

  const rows = [];
  for (const m of models) {
    const tl = tlAll[m.name];
    const mv = mvAll[m.name];
    if (!tl?.pixels || !mv?.pixels) {
      rows.push({name: m.name, tlError: tl?.error || null, mvError: mv?.error || null});
      console.log(`  SKIP/ERR ${m.name.padEnd(40)} TL=${tl?.error || 'ok'}  MV=${mv?.error || 'ok'}`);
      continue;
    }
    const {mae, rms, iou} = diffPixels(tl.pixels, mv.pixels);
    rows.push({name: m.name, mae, rms, iou, tlDim: tl.dim, mvDim: mv.dim, tlRadius: tl.radius, mvRadius: mv.radius});
    const flag = mae > 6 || iou < 0.95 ? '  <-- DELTA' : '';
    console.log(
      `  ${m.name.padEnd(40)} MAE=${String(mae).padStart(5)}/255  RMS=${String(rms).padStart(5)}  IoU=${(iou * 100).toFixed(1).padStart(5)}%  R(TL/MV)=${tl.radius}/${mv.radius}${flag}`,
    );
  }

  // Differential sanity checks guarding against silent no-ops or missing key scenes.
  const sanity = [];
  const checkDiff = (label, aName, bName, op, limit) => {
    if (op !== 'min' && op !== 'max') throw new Error(`Invalid sanity op: ${op}`);
    const a = tlAll[aName]?.pixels;
    const b = tlAll[bName]?.pixels;
    if (!a || !b) {
      const missing = [!a && aName, !b && bName].filter(Boolean);
      sanity.push({label, mae: null, op, limit, pass: false, missing});
      console.log(`  SANITY FAIL ${label}: missing pixels (${missing.join(', ')})`);
      return;
    }
    const {mae} = diffPixels(a, b);
    const pass = op === 'min' ? mae >= limit : mae <= limit;
    sanity.push({label, mae, op, limit, pass});
    console.log(`  SANITY ${pass ? 'PASS' : 'FAIL'} ${label}: MAE=${mae}/255 (${op === 'min' ? '>=' : '<='} ${limit})`);
  };
  const checkMutation = (label, sceneName, limit) => {
    const mae = tlAll[sceneName]?.mutationMae;
    if (typeof mae !== 'number') {
      sanity.push({label, mae: null, op: 'min', limit, pass: false, missing: [sceneName]});
      console.log(`  SANITY FAIL ${label}: missing mutationMae (${sceneName})`);
      return;
    }
    const pass = mae >= limit;
    sanity.push({label, mae, op: 'min', limit, pass});
    console.log(`  SANITY ${pass ? 'PASS' : 'FAIL'} ${label}: mutationMAE=${mae}/255 (>= ${limit})`);
  };
  checkDiff('neutral vs legacy distinct (reflective-sphere)', 'reflective-sphere.gltf', 'env/reflective-sphere legacy', 'min', 5.0);
  checkDiff('UltraHDR JPG matches Radiance HDR (spruit)', 'env/reflective-sphere spruit HDR.jpg', 'env/reflective-sphere spruit HDR.hdr', 'max', 3.0);
  checkDiff('UltraHDR JPG diffuse irradiance distinct from LDR (cube)', 'env/cube spruit HDR.jpg', 'env/cube spruit LDR.jpg', 'min', 5.0);
  checkDiff('exposure=1.5 distinct from 1.0 (HDR)', 'env/Astronaut exposure=1.5 HDR.jpg', 'Astronaut.glb', 'min', 2.0);
  checkDiff('skybox LDR renders background vs unbacked scene', 'env/Astronaut skybox LDR', 'Astronaut.glb', 'min', 20.0);
  checkDiff('shadow i=1 s=1 visible vs unshadowed', 'shadow/Astronaut i=1 s=1', 'Astronaut.glb', 'min', 0.5);
  checkDiff('shadow softness=0 distinct from softness=1', 'shadow/Astronaut i=1 s=0', 'shadow/Astronaut i=1 s=1', 'min', 0.1);
  checkDiff('ACES tone-mapping distinct from neutral', 'Astronaut.glb', 'tonemap/Astronaut aces', 'min', 0.5);
  checkDiff('AgX tone-mapping distinct from neutral', 'Astronaut.glb', 'tonemap/Astronaut agx', 'min', 0.5);
  checkMutation('live emissive mutation changes pixels', 'pr4b/Astronaut emissive', 1.0);
  checkMutation('live baseColor mutation changes pixels', 'pr4b/Astronaut baseColor', 1.0);
  checkMutation('live transmission+volume mutation changes pixels (cube)', 'pbr/cube transmission+volume', 1.0);
  checkDiff('extra-model renders second cube vs single cube.gltf', 'pr5/cube+extra-model', 'cube.gltf', 'min', 0.5);

  const ok = rows.filter((r) => typeof r.mae === 'number');
  const avgMae = +(ok.reduce((s, r) => s + r.mae, 0) / Math.max(1, ok.length)).toFixed(2);
  const avgIouFrac = ok.reduce((s, r) => s + r.iou, 0) / Math.max(1, ok.length);
  const avgIou = +(avgIouFrac * 100).toFixed(1);
  console.log(`\nSummary: ${ok.length}/${models.length} scenes compared | Avg MAE=${avgMae}/255 | Avg IoU=${avgIou}%`);

  if (OUT_FILE) {
    fs.mkdirSync(path.dirname(path.resolve(OUT_FILE)), {recursive: true});
    fs.writeFileSync(
      OUT_FILE,
      JSON.stringify({total: models.length, compared: ok.length, avgMae, avgIou, sanity, rows}, null, 2),
    );
  }

  const failures = [];
  if (ok.length < MIN_COMPARED) failures.push(`compared ${ok.length} < min ${MIN_COMPARED}`);
  if (avgMae > MAX_AVG_MAE) failures.push(`avgMae ${avgMae} > max ${MAX_AVG_MAE}`);
  if (avgIouFrac < MIN_AVG_IOU) failures.push(`avgIou ${avgIou}% < min ${(MIN_AVG_IOU * 100).toFixed(1)}%`);
  for (const s of sanity) {
    if (!s.pass) failures.push(`sanity "${s.label}" MAE=${s.mae} failed ${s.op} ${s.limit}`);
  }
  if (failures.length) {
    console.error('Golden A/B gate FAILED: ' + failures.join('; '));
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
