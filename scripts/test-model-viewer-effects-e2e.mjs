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
 * @fileoverview Headless-Chrome integration test verifying live compatibility
 * between `three-live-viewer.bundler.mjs` (and optionally official
 * `@google/model-viewer` A/B) and the published `@google/model-viewer-effects`
 * package (`<effect-composer>`, `<color-grade-effect>`, `<pixelate-effect>`,
 * `<bloom-effect>`, `<outline-effect>`, `<selective-bloom-effect>`,
 * `<smaa-effect>`, `<glitch-effect>`, declarative HTML mounting, and clean
 * unmount restoration).
 *
 * Note: `@google/model-viewer-effects@1.5.0` bundles `postprocessing@6.37.1`,
 * which imports `LuminanceFormat` (removed in Three.js r182+). When detected,
 * this harness re-exports `LuminanceFormat = 1024` from the importmap `three`
 * shim (needed equally by official `@google/model-viewer@4.4.0` on r183) and
 * reports whether the shim was required.
 *
 * Usage:
 *   npm run build
 *   node scripts/test-model-viewer-effects-e2e.mjs \
 *     --effects-dir /path/to/@google/model-viewer-effects/dist \
 *     --upstream-dir /path/to/model-viewer \
 *     [--official-mv-dir /path/to/@google/model-viewer/dist] \
 *     [--official-three-dir /path/to/official/node_modules/three] \
 *     [--out /path/to/effects-results.json] \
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
const EFFECTS_DIR = argVal('--effects-dir', 'MV_EFFECTS_DIR');
const UPSTREAM = argVal('--upstream-dir', 'MV_UPSTREAM_DIR');
const OFFICIAL_MV_DIR = argVal('--official-mv-dir', 'OFFICIAL_MV_DIR');
const OFFICIAL_THREE_DIR = argVal(
  '--official-three-dir',
  'OFFICIAL_THREE_DIR',
  OFFICIAL_MV_DIR ? path.resolve(OFFICIAL_MV_DIR, '../../..', 'three') : '',
);
const OUT_FILE = argVal('--out', 'PARITY_EFFECTS_OUT');
const TIMEOUT_MS = Number(argVal('--timeout', 'PARITY_TIMEOUT_MS', '60000'));
const CHROME_BIN = findChrome(argVal('--chrome', 'CHROME_BIN'));

const BUNDLER_BUNDLE = path.join(REPO, 'three-live/dist/three-live-viewer.bundler.mjs');
const STANDALONE_BUNDLE = path.join(REPO, 'three-live/dist/three-live-viewer.min.js');
const TL_THREE_DIR = path.join(REPO, 'node_modules/three');

function needsLuminanceShim(effectsJsPath, threeDir) {
  const effSrc = fs.readFileSync(effectsJsPath, 'utf8');
  if (!/\bLuminanceFormat\b/.test(effSrc)) return false;
  const modSrc =
    fs.readFileSync(path.join(threeDir, 'build/three.module.js'), 'utf8') +
    (fs.existsSync(path.join(threeDir, 'build/three.core.js'))
      ? fs.readFileSync(path.join(threeDir, 'build/three.core.js'), 'utf8')
      : '');
  return !/\bLuminanceFormat\b/.test(modSrc);
}

function buildHtml(useShim) {
  const threeEntry = useShim ? '/three-shim.js' : '/three/build/three.module.js';
  return `<!DOCTYPE html><html><head>
<style>body{margin:0;background:#fff}model-viewer{width:300px;height:300px;display:block}</style>
<script type="importmap">
{
  "imports": {
    "three": "${threeEntry}",
    "three/": "/three/"
  }
}
</script>
</head><body>
<div id="host"></div>
<script type="module">
const errors = [];
const warnings = [];
const origErr = console.error, origWarn = console.warn;
console.error = (...a) => { errors.push(a.map(String).join(' ')); origErr(...a); };
console.warn = (...a) => { warnings.push(a.map(String).join(' ')); origWarn(...a); };
window.addEventListener('error', (e) => errors.push('UNCAUGHT: ' + e.message));
window.addEventListener('unhandledrejection', (e) => errors.push('REJ: ' + ((e.reason && e.reason.message) || e.reason)));

const mode = new URLSearchParams(location.search).get('mode') || 'bundler';
const out = {mode, errors, warnings, checks: {}, frames: {}};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitLoad = (mv) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('load timeout')), 15000);
  mv.addEventListener('load', () => { clearTimeout(t); res(); }, {once: true});
  mv.addEventListener('error', () => { clearTimeout(t); rej(new Error('load error')); }, {once: true});
});
const snap = async (mv, delay = 350) => {
  await sleep(delay);
  const url = mv.toDataURL('image/png');
  const img = new Image();
  img.src = url;
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, 64, 64);
  return Array.from(ctx.getImageData(0, 0, 64, 64).data);
};
const diff = (a, b) => {
  let s = 0, nonZero = 0;
  for (let i = 0; i < a.length; i += 4) {
    const aa = a[i + 3] / 255, ba = b[i + 3] / 255;
    const ar = a[i] * aa + 255 * (1 - aa), ag = a[i + 1] * aa + 255 * (1 - aa), ab = a[i + 2] * aa + 255 * (1 - aa);
    const br = b[i] * ba + 255 * (1 - ba), bg = b[i + 1] * ba + 255 * (1 - ba), bb = b[i + 2] * ba + 255 * (1 - ba);
    s += (Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb)) / 3;
    if (b[i + 3] > 10) nonZero++;
  }
  return {mae: +(s / (a.length / 4)).toFixed(2), nonZeroAlpha: nonZero};
};

try {
  if (mode === 'bundler') {
    const m = await import('/three-live-viewer.bundler.mjs');
    if (!customElements.get('model-viewer') && m.registerModelViewer) m.registerModelViewer();
  } else if (mode === 'standalone') {
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = '/three-live-viewer.min.js';
      s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
  } else {
    await import('/model-viewer-module.min.js');
  }
  await import('/model-viewer-effects.min.js');

  const host = document.getElementById('host');

  // 1. Declarative mounting before load
  host.innerHTML = '<model-viewer src="/Astronaut.glb" camera-orbit="0deg 75deg 105%" tone-mapping="aces"><effect-composer><color-grade-effect saturation="-1" brightness="0.4"></color-grade-effect></effect-composer></model-viewer>';
  const declMv = host.querySelector('model-viewer');
  const declEc = host.querySelector('effect-composer');
  await waitLoad(declMv);
  const declFrame = await snap(declMv);
  out.checks.declarative = {
    selectionSize: declEc.selection ? declEc.selection.size : 0,
    nonZeroAlpha: diff(declFrame, declFrame).nonZeroAlpha,
  };
  declEc.remove();
  const declAfterRm = await snap(declMv);
  out.checks.declarativeAfterRemove = diff(declFrame, declAfterRm);

  // 2. Programmatic attach across all core effects
  host.innerHTML = '';
  const mv = document.createElement('model-viewer');
  mv.setAttribute('src', '/Astronaut.glb');
  mv.setAttribute('camera-orbit', '0deg 75deg 105%');
  host.appendChild(mv);
  await waitLoad(mv);
  const base = await snap(mv);
  out.checks.baseNonZero = diff(base, base).nonZeroAlpha;
  out.frames.base = base;

  const ec = document.createElement('effect-composer');
  const runEffect = async (tag, attrs) => {
    ec.innerHTML = '';
    const fx = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) fx.setAttribute(k, v);
    ec.appendChild(fx);
    if (!ec.isConnected) mv.appendChild(ec);
    const frame = await snap(mv);
    return {frame, delta: diff(base, frame)};
  };

  const cg = await runEffect('color-grade-effect', {saturation: '-1', brightness: '0.4'});
  out.checks.colorGrade = cg.delta;
  out.checks.selectionSize = ec.selection ? ec.selection.size : 0;
  out.frames.colorGrade = cg.frame;

  const px = await runEffect('pixelate-effect', {granularity: '12'});
  out.checks.pixelate = px.delta;
  out.frames.pixelate = px.frame;

  const bl = await runEffect('bloom-effect', {strength: '2'});
  out.checks.bloom = bl.delta;
  out.frames.bloom = bl.frame;

  const ol = await runEffect('outline-effect', {color: 'red', strength: '5'});
  out.checks.outline = ol.delta;
  out.frames.outline = ol.frame;

  const sb = await runEffect('selective-bloom-effect', {strength: '1.5', threshold: '0.5'});
  out.checks.selectiveBloom = sb.delta;

  const sm = await runEffect('smaa-effect', {});
  out.checks.smaa = sm.delta;

  const gl = await runEffect('glitch-effect', {mode: 'constant'});
  out.checks.glitch = gl.delta;

  // 3. Unmount restores clean base render & preserves CSS box size
  ec.remove();
  const afterRm = await snap(mv);
  out.checks.afterRemove = diff(base, afterRm);
  const rect = mv.getBoundingClientRect();
  out.checks.cssSize = [Math.round(rect.width), Math.round(rect.height)];
} catch (e) {
  out.fatal = String((e && (e.stack || e.message)) || e);
}
await fetch('/report', {method: 'POST', body: JSON.stringify(out)});
</script></body></html>`;
}

function frameMaeIou(a, b) {
  let abs = 0, u = 0, inter = 0;
  for (let i = 0; i < a.length; i += 4) {
    const aa = a[i + 3] / 255, ba = b[i + 3] / 255;
    const ar = a[i] * aa + 255 * (1 - aa), ag = a[i + 1] * aa + 255 * (1 - aa), ab = a[i + 2] * aa + 255 * (1 - aa);
    const br = b[i] * ba + 255 * (1 - ba), bg = b[i + 1] * ba + 255 * (1 - ba), bb = b[i + 2] * ba + 255 * (1 - ba);
    abs += (Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb)) / 3;
    const af = a[i + 3] > 12, bf = b[i + 3] > 12;
    if (af || bf) u++;
    if (af && bf) inter++;
  }
  return {
    mae: +(abs / (a.length / 4)).toFixed(2),
    iou: +(u ? (inter / u) * 100 : 100).toFixed(1),
  };
}

async function runMode(mode, threeDir, effectsJsPath, astronautPath) {
  const useShim = needsLuminanceShim(effectsJsPath, threeDir);
  const html = buildHtml(useShim);
  let resolveReport;
  const reportPromise = new Promise((r) => (resolveReport = r));
  const server = http.createServer((req, res) => {
    const u = (req.url || '/').split('?')[0];
    if (u === '/report' && req.method === 'POST') {
      const ch = [];
      req.on('data', (c) => ch.push(c));
      req.on('end', () => {
        res.writeHead(200);
        res.end('ok');
        resolveReport(JSON.parse(Buffer.concat(ch).toString('utf8')));
      });
      return;
    }
    if (u === '/') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      res.end(html);
      return;
    }
    if (u === '/three-shim.js') {
      res.writeHead(200, {'Content-Type': 'application/javascript; charset=utf-8'});
      res.end("export * from '/three/build/three.module.js';\nexport const LuminanceFormat = 1024;\n");
      return;
    }
    let fp = null;
    if (u === '/three-live-viewer.bundler.mjs') fp = BUNDLER_BUNDLE;
    else if (u === '/three-live-viewer.min.js') fp = STANDALONE_BUNDLE;
    else if (u === '/model-viewer-module.min.js' && OFFICIAL_MV_DIR) fp = path.join(OFFICIAL_MV_DIR, 'model-viewer-module.min.js');
    else if (u === '/model-viewer-effects.min.js') fp = effectsJsPath;
    else if (u === '/Astronaut.glb') fp = astronautPath;
    else if (u.startsWith('/three/')) fp = safeJoin(threeDir, u.slice('/three/'.length));
    if (fp && fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      res.writeHead(200, {'Content-Type': fp.endsWith('.glb') ? 'model/gltf-binary' : 'application/javascript; charset=utf-8'});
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
      '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
      '--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader-webgl',
      '--enable-unsafe-swiftshader', '--window-size=400,400',
      `http://127.0.0.1:${port}/?mode=${mode}`,
    ],
    {stdio: 'ignore'},
  );
  try {
    const r = await Promise.race([
      reportPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout in mode ${mode}`)), TIMEOUT_MS)),
    ]);
    r.usedLuminanceFormatShim = useShim;
    return r;
  } finally {
    proc.kill('SIGKILL');
    server.close();
  }
}

async function main() {
  const effectsJs = EFFECTS_DIR ? path.join(EFFECTS_DIR, 'model-viewer-effects.min.js') : '';
  const astronaut = UPSTREAM ? path.join(UPSTREAM, 'packages/shared-assets/models/Astronaut.glb') : '';

  if (DRY_RUN) {
    console.log(JSON.stringify({
      script: 'test-model-viewer-effects-e2e.mjs',
      repo: REPO,
      bundlerBundleExists: fs.existsSync(BUNDLER_BUNDLE),
      standaloneBundleExists: fs.existsSync(STANDALONE_BUNDLE),
      effectsDir: EFFECTS_DIR || '(required: --effects-dir or MV_EFFECTS_DIR)',
      upstreamDir: UPSTREAM || '(required: --upstream-dir or MV_UPSTREAM_DIR)',
      officialMvDir: OFFICIAL_MV_DIR || '(optional for A/B)',
      chromeBin: CHROME_BIN,
    }, null, 2));
    process.exit(0);
  }
  if (!fs.existsSync(BUNDLER_BUNDLE)) throw new Error(`Missing ${BUNDLER_BUNDLE}. Run "npm run build" first.`);
  if (!effectsJs || !fs.existsSync(effectsJs)) throw new Error('Missing --effects-dir containing model-viewer-effects.min.js.');
  if (!astronaut || !fs.existsSync(astronaut)) throw new Error('Missing --upstream-dir containing packages/shared-assets/models/Astronaut.glb.');

  const bundler = await runMode('bundler', TL_THREE_DIR, effectsJs, astronaut);
  const standalone = await runMode('standalone', TL_THREE_DIR, effectsJs, astronaut);
  let official = null;
  if (OFFICIAL_MV_DIR && fs.existsSync(path.join(OFFICIAL_MV_DIR, 'model-viewer-module.min.js'))) {
    const offThree = OFFICIAL_THREE_DIR && fs.existsSync(OFFICIAL_THREE_DIR) ? OFFICIAL_THREE_DIR : TL_THREE_DIR;
    official = await runMode('official', offThree, effectsJs, astronaut);
  }

  const ab = {};
  if (official && !official.fatal && !bundler.fatal) {
    for (const k of ['base', 'colorGrade', 'pixelate', 'bloom', 'outline']) {
      if (bundler.frames[k] && official.frames[k]) {
        ab[k] = frameMaeIou(bundler.frames[k], official.frames[k]);
      }
    }
  }

  const assertions = [];
  const check = (cond, msg) => {
    assertions.push({pass: Boolean(cond), msg});
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  };

  console.log(`=== @google/model-viewer-effects E2E (LuminanceFormat shim: ${bundler.usedLuminanceFormatShim}) ===`);
  check(!bundler.fatal, `bundler: no fatal error (${bundler.fatal || 'ok'})`);
  check(bundler.errors.length === 0, `bundler: zero console/uncaught errors (${JSON.stringify(bundler.errors)})`);
  check(bundler.checks.declarative?.selectionSize >= 1 && bundler.checks.declarative?.nonZeroAlpha > 500, `bundler: declarative <effect-composer> populates selection & renders (${JSON.stringify(bundler.checks.declarative)})`);
  check(bundler.checks.declarativeAfterRemove?.mae > 10, `bundler: removing declarative <color-grade-effect> restores scene (mae=${bundler.checks.declarativeAfterRemove?.mae})`);
  check(bundler.checks.selectionSize >= 1, `bundler: selection populated (${bundler.checks.selectionSize})`);
  check(bundler.checks.colorGrade?.mae > 15, `bundler: <color-grade-effect> modifies pixels (mae=${bundler.checks.colorGrade?.mae})`);
  check(bundler.checks.pixelate?.mae > 2, `bundler: <pixelate-effect> modifies pixels (mae=${bundler.checks.pixelate?.mae})`);
  check(bundler.checks.bloom?.nonZeroAlpha > 500 && bundler.checks.bloom?.mae > 0.5, `bundler: <bloom-effect> renders (mae=${bundler.checks.bloom?.mae})`);
  check(bundler.checks.outline?.mae > 5 && bundler.checks.outline?.nonZeroAlpha > bundler.checks.baseNonZero, `bundler: <outline-effect> draws halo (${bundler.checks.baseNonZero} -> ${bundler.checks.outline?.nonZeroAlpha} px, mae=${bundler.checks.outline?.mae})`);
  check(bundler.checks.selectiveBloom?.nonZeroAlpha > 500, `bundler: <selective-bloom-effect> renders cleanly`);
  check(bundler.checks.smaa?.nonZeroAlpha > 500, `bundler: <smaa-effect> renders cleanly`);
  check(bundler.checks.glitch?.nonZeroAlpha > 100, `bundler: <glitch-effect> (dirtyRender/queueRender) renders cleanly`);
  check(bundler.checks.afterRemove?.mae === 0, `bundler: unmount restores exact baseline frame (mae=${bundler.checks.afterRemove?.mae})`);
  check(bundler.checks.cssSize?.[0] === 300 && bundler.checks.cssSize?.[1] === 300, `bundler: CSS box size preserved (${JSON.stringify(bundler.checks.cssSize)})`);

  check(!standalone.fatal && standalone.errors.length === 0, `standalone: zero console/uncaught errors (${JSON.stringify(standalone.errors)})`);
  check(standalone.checks.colorGrade?.mae > 15 && standalone.checks.outline?.mae > 5 && standalone.checks.afterRemove?.mae === 0, `standalone: effects render & restore cleanly`);

  if (Object.keys(ab).length) {
    console.log('\n=== A/B vs official @google/model-viewer ===');
    for (const [k, v] of Object.entries(ab)) {
      check(v.mae <= 8 && v.iou >= 98, `A/B ${k}: MAE=${v.mae}/255, IoU=${v.iou}%`);
    }
  }

  const passed = assertions.filter((a) => a.pass).length;
  console.log(`\n@google/model-viewer-effects E2E: ${passed}/${assertions.length} passed.`);

  if (OUT_FILE) {
    fs.mkdirSync(path.dirname(path.resolve(OUT_FILE)), {recursive: true});
    const strip = (r) => r && ({mode: r.mode, usedLuminanceFormatShim: r.usedLuminanceFormatShim, errors: r.errors, warnings: r.warnings, checks: r.checks, fatal: r.fatal});
    fs.writeFileSync(OUT_FILE, JSON.stringify({passed, total: assertions.length, ab, bundler: strip(bundler), standalone: strip(standalone), official: strip(official), assertions}, null, 2));
  }
  process.exit(passed === assertions.length ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
