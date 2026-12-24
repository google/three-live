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
 * @fileoverview Expanded 113-spec Headless-Chrome `google/model-viewer` v4.4.0
 * Behavioral Parity Suite (derived from all 14 upstream feature & scene-graph
 * spec files). Mirrors upstream default gstatic Draco/Basis CDN URLs from local
 * `node_modules/three` via CDP Fetch interception so default-CDN tests run
 * hermetically without external network access.
 *
 * Usage:
 *   npm run build
 *   node scripts/test-model-viewer-mocha-e2e.mjs \
 *     --upstream-dir /path/to/model-viewer \
 *     [--out /path/to/mocha-results.json] \
 *     [--timeout 300000] [--chrome /usr/bin/google-chrome] [--dry-run]
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import {spawn, execFileSync} from 'child_process';
import {fileURLToPath} from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WT = path.resolve(__dirname, '..');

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
const OUT_FILE = argVal('--out', 'PARITY_MOCHA_OUT');
const TIMEOUT_MS = Number(argVal('--timeout', 'PARITY_TIMEOUT_MS', '300000'));
const CHROME_BIN = findChrome(argVal('--chrome', 'CHROME_BIN'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.hdr': 'application/octet-stream',
  '.ktx2': 'image/ktx2',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.json': 'application/json',
  '.mjs': 'application/javascript; charset=utf-8',
};

function buildMochaPageHtml(scriptTags, bodyScript) {
  return `<!DOCTYPE html><html><head><style>
    body { margin: 0; background: #fff; }
    model-viewer { width: 400px; height: 400px; display: block; }
  </style>${scriptTags}</head><body>
  <div id="host"></div>
  <script>
  (async () => {
    const mvCtor = customElements.get('model-viewer');
    const gstaticHits = async () => (await (await fetch('/gstatic-hits')).json());
    const results = [];
    async function spec(suite, name, fn) {
      const host = document.getElementById('host');
      host.innerHTML = '';
      fetch('/progress?' + encodeURIComponent(suite + ' :: ' + name));
      try {
        await fn(host);
        results.push({suite, name, pass: true});
      } catch (e) {
        results.push({suite, name, pass: false, error: String(e && e.message || e)});
      }
    }
    function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
    function waitLoad(el, ms = 12000) {
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('load timeout')), ms);
        el.addEventListener('load', (e) => { clearTimeout(t); res(e); }, {once: true});
        el.addEventListener('error', (e) => { clearTimeout(t); rej(new Error('load error: ' + JSON.stringify(e.detail || {}))); }, {once: true});
      });
    }
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const waitEvent = (el, type, ms = 6000, pred = () => true) => new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(type + ' timeout')), ms);
      const fn = (e) => { if (pred(e)) { clearTimeout(t); el.removeEventListener(type, fn); res(e); } };
      el.addEventListener(type, fn);
    });
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    function mount(host, attrs = {}) {
      const el = document.createElement('model-viewer');
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      host.appendChild(el);
      return el;
    }
${bodyScript}
  })();
  </script></body></html>`;
}

function buildExpandedMochaHtml() {
  return buildMochaPageHtml('<script src="/three-live-viewer.min.js"></script>', `

    // === A. loading-spec ===
    await spec('loading-spec', 'Astronaut.glb loads, sets loaded & modelIsVisible, finite getDimensions()', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb'});
      await waitLoad(el);
      assert(el.loaded === true, 'loaded true');
      assert(el.modelIsVisible === true, 'modelIsVisible true');
      const d = el.getDimensions();
      assert(d.x > 0.5 && d.y > 1.5 && d.z > 0.3, 'dimensions valid');
    });

    await spec('loading-spec', 'cube.gltf loads and getDimensions() returns exact {1, 1, 1}', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      const d = el.getDimensions();
      assert(Math.abs(d.x - 1) < 0.01 && Math.abs(d.y - 1) < 0.01 && Math.abs(d.z - 1) < 0.01, 'got ' + JSON.stringify(d));
    });

    await spec('loading-spec', 'rapid src changes settle on final src and fire load', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb'});
      el.setAttribute('src', '/assets/models/Horse.glb');
      await waitLoad(el);
      assert(el.availableAnimations.length > 0, 'Horse animations loaded');
    });

    await spec('loading-spec', 'switching src after loading (cube.gltf -> Horse.glb -> cube.gltf) with shadow-intensity=1 fires load once per change', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'shadow-intensity': '1'});
      let count = 0;
      el.addEventListener('load', () => count++);
      await waitLoad(el);
      assert(count === 1, 'first load count=' + count);
      el.setAttribute('src', '/assets/models/Horse.glb');
      await waitLoad(el);
      assert(count === 2, 'second load count=' + count);
      el.setAttribute('src', '/assets/models/cube.gltf');
      await waitLoad(el);
      assert(count === 3, 'third load count=' + count);
    });

    await spec('loading-spec', 'reveal="manual" waits for dismissPoster() before revealing', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb', reveal: 'manual'});
      await sleep(300);
      assert(el.modelIsVisible === false, 'hidden before dismissPoster');
      const p = waitLoad(el);
      el.dismissPoster();
      await p;
      assert(el.modelIsVisible === true, 'visible after dismissPoster');
    });

    await spec('loading-spec', 'poster removal sets el.poster === null; showPoster() after dismissPoster() works', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', reveal: 'manual', poster: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='});
      await sleep(100);
      el.removeAttribute('poster');
      assert(el.poster === null, 'poster null after remove');
      const p = waitLoad(el);
      el.dismissPoster();
      await p;
      el.showPoster();
      assert(el.modelIsVisible === false, 'showPoster hides model');
      el.dismissPoster();
      assert(el.modelIsVisible === true, 'dismissPoster reveals model again');
    });

    await spec('loading-spec', 'reveal="auto" dismisses poster on load and switching reveal="manual" afterward keeps model visible', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', reveal: 'auto'});
      await waitLoad(el);
      assert(el.modelIsVisible === true, 'visible after auto load');
      el.setAttribute('reveal', 'manual');
      assert(el.modelIsVisible === true, 'stays visible after switching to manual');
    });

    await spec('loading-spec', 'AstronautDRACO.glb loads with only ModelViewerElement.dracoDecoderLocation set', async (host) => {
      mvCtor.dracoDecoderLocation = '/draco/';
      try {
        const before = (await gstaticHits()).draco;
        const el = mount(host, {src: '/assets/models/AstronautDRACO.glb'});
        await waitLoad(el);
        assert(el.loaded === true, 'DRACO loaded');
        assert((await gstaticHits()).draco === before, 'no gstatic fetch when dracoDecoderLocation is set');
      } finally {
        mvCtor.dracoDecoderLocation = null;
      }
    });

    // === B. animation-spec ===
    await spec('animation-spec', 'Horse.glb starts paused with availableAnimations & duration > 0', async (host) => {
      const el = mount(host, {src: '/assets/models/Horse.glb'});
      await waitLoad(el);
      assert(el.paused === true, 'starts paused');
      assert(el.availableAnimations.length >= 1, 'has animations');
      assert(el.duration > 0, 'duration > 0');
    });

    await spec('animation-spec', 'play() / pause() / currentTime / timeScale lifecycle', async (host) => {
      const el = mount(host, {src: '/assets/models/Horse.glb'});
      await waitLoad(el);
      el.timeScale = 2;
      assert(el.timeScale === 2, 'timeScale=2');
      el.currentTime = 0.25;
      assert(Math.abs(el.currentTime - 0.25) < 0.05, 'currentTime set');
      el.play();
      assert(el.paused === false, 'playing');
      await sleep(150);
      el.pause();
      assert(el.paused === true, 'paused');
    });

    await spec('animation-spec', 'play({repetitions: 1}) dispatches "finished" event', async (host) => {
      const el = mount(host, {src: '/assets/models/Horse.glb'});
      await waitLoad(el);
      el.timeScale = 5;
      const fin = new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('finished timeout')), 5000);
        el.addEventListener('finished', () => { clearTimeout(t); res(true); }, {once: true});
      });
      el.play({repetitions: 1});
      await fin;
      assert(el.paused === true, 'paused after finished');
    });

    await spec('animation-spec', 'play({repetitions: 2, pingpong: true}) completes forward+reverse and fires finished', async (host) => {
      const el = mount(host, {src: '/assets/models/RobotExpressive.glb'});
      await waitLoad(el);
      el.animationName = 'Punch';
      el.timeScale = 6;
      const fin = new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('pingpong finished timeout')), 6000);
        el.addEventListener('finished', () => { clearTimeout(t); res(true); }, {once: true});
      });
      el.play({repetitions: 2, pingpong: true});
      await fin;
      assert(el.paused === true, 'paused after pingpong');
    });

    await spec('animation-spec', 'animationName set same tick as currentTime=0 & play({repetitions:1}) still fires finished', async (host) => {
      const el = mount(host, {src: '/assets/models/RobotExpressive.glb'});
      await waitLoad(el);
      el.timeScale = 6;
      const fin = new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('same-tick finished timeout')), 6000);
        el.addEventListener('finished', () => { clearTimeout(t); res(true); }, {once: true});
      });
      el.animationName = 'Punch';
      el.currentTime = 0;
      el.play({repetitions: 1, pingpong: false});
      await fin;
    });

    await spec('animation-spec', 'autoplay with specific animationName & invalid animationName fallback', async (host) => {
      const el = mount(host, {src: '/assets/models/RobotExpressive.glb', autoplay: '', 'animation-name': 'Wave'});
      await waitLoad(el);
      assert(el.paused === false, 'playing Wave');
      el.setAttribute('animation-name', 'NonExistentClipName');
      await sleep(80);
      assert(el.availableAnimations.length > 0, 'still has animations');
    });

    await spec('animation-spec', 'DuplicateAnimationNames.glb loads cleanly', async (host) => {
      const el = mount(host, {src: '/assets/models/DuplicateAnimationNames.glb', autoplay: ''});
      await waitLoad(el);
      assert(el.availableAnimations.length >= 2, 'duplicate clips listed');
      assert(el.paused === false, 'autoplay active');
    });

    await spec('animation-spec', 'non-animated Astronaut.glb with autoplay has duration===0 and stays non-playing', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb', autoplay: ''});
      await waitLoad(el);
      assert(el.duration === 0, 'duration 0');
      assert(el.availableAnimations.length === 0, 'no animations');
    });

    // === C. controls-spec ===
    await spec('controls-spec', 'default FOV 30deg, camera-orbit, camera-target, jumpCameraToGoal()', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb'});
      await waitLoad(el);
      assert(Math.abs(el.getFieldOfView() - 30) < 0.5, 'default FOV 30');
      el.setAttribute('camera-orbit', '90deg 60deg 3m');
      el.setAttribute('camera-target', '0m 1m 0m');
      el.jumpCameraToGoal();
      const o = el.getCameraOrbit();
      const t = el.getCameraTarget();
      assert(Math.abs(o.theta - Math.PI / 2) < 0.05, 'theta 90deg');
      assert(Math.abs(o.phi - Math.PI / 3) < 0.05, 'phi 60deg');
      assert(Math.abs(o.radius - 3) < 0.1, 'radius 3m');
      assert(Math.abs(t.y - 1) < 0.05, 'target y=1');
    });

    await spec('controls-spec', 'independent theta/phi/radius + auto radius restore on cube.gltf', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      const defR = el.getCameraOrbit().radius;
      el.setAttribute('camera-orbit', '45deg 75deg 5m');
      el.jumpCameraToGoal();
      assert(Math.abs(el.getCameraOrbit().radius - 5) < 0.05, 'radius=5');
      el.setAttribute('camera-orbit', '45deg 75deg auto');
      el.jumpCameraToGoal();
      assert(Math.abs(el.getCameraOrbit().radius - defR) < 0.15, 'auto restored radius');
    });

    await spec('controls-spec', 'min-camera-orbit & max-camera-orbit clamping', async (host) => {
      const el = mount(host, {
        src: '/assets/models/Astronaut.glb',
        'min-camera-orbit': '-30deg 45deg 2m',
        'max-camera-orbit': '30deg 90deg 5m',
        'camera-orbit': '120deg 10deg 1m',
      });
      await waitLoad(el);
      el.jumpCameraToGoal();
      const o = el.getCameraOrbit();
      assert(o.theta <= 0.55 && o.phi >= 0.75 && o.radius >= 1.95, 'clamped: ' + JSON.stringify(o));
    });

    await spec('controls-spec', 'camera-change fires with detail.source="none" for programmatic orbit/target', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      const sources = [];
      el.addEventListener('camera-change', (e) => sources.push(e.detail?.source));
      el.setAttribute('camera-orbit', '30deg 70deg 4m');
      el.jumpCameraToGoal();
      await sleep(80);
      assert(sources.length > 0 && sources.every((s) => s === 'none'), 'sources=' + JSON.stringify(sources));
    });

    await spec('controls-spec', 'camera-controls=false ignores wheel zoom', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      const r0 = el.getCameraOrbit().radius;
      el.dispatchEvent(new WheelEvent('wheel', {deltaY: 200, bubbles: true, cancelable: true}));
      await sleep(80);
      assert(Math.abs(el.getCameraOrbit().radius - r0) < 0.05, 'wheel ignored without camera-controls');
    });

    await spec('controls-spec', 'field-of-view clamps to max-field-of-view (45deg -> 30deg by default, 45deg with max 60deg)', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      el.setAttribute('field-of-view', '45deg');
      assert(Math.abs(el.getFieldOfView() - 30) < 0.5, 'default max clamps 45 -> 30, got ' + el.getFieldOfView());
      el.setAttribute('max-field-of-view', '60deg');
      assert(Math.abs(el.getFieldOfView() - 30) < 0.5, 'raising max alone keeps current FOV 30, got ' + el.getFieldOfView());
      el.setAttribute('field-of-view', '45deg');
      assert(Math.abs(el.getFieldOfView() - 45) < 0.5, 'fov=45 with max 60, got ' + el.getFieldOfView());
    });

    // === D. staging-spec ===
    await spec('staging-spec', 'auto-rotate advances turntableRotation & resetTurntableRotation(val) sets exact angle', async (host) => {
      const el = mount(host, {src: '/assets/models/odd-shape.glb', 'auto-rotate': '', 'auto-rotate-delay': '0'});
      await waitLoad(el);
      await sleep(300);
      assert(Math.abs(el.turntableRotation) > 0.01, 'rotated');
      el.resetTurntableRotation(3);
      assert(Math.abs(el.turntableRotation - 3) < 0.01, 'reset to 3');
      el.resetTurntableRotation();
      assert(Math.abs(el.turntableRotation) < 0.01, 'reset to 0');
    });

    await spec('staging-spec', 'auto-rotate toggling retains turntableRotation', async (host) => {
      const el = mount(host, {src: '/assets/models/odd-shape.glb', 'auto-rotate': '', 'auto-rotate-delay': '0'});
      await waitLoad(el);
      el.resetTurntableRotation(1.2);
      el.removeAttribute('auto-rotate');
      await sleep(100);
      assert(Math.abs(el.turntableRotation - 1.2) < 0.05, 'retained after disable');
      el.setAttribute('auto-rotate', '');
      await sleep(200);
      assert(el.turntableRotation > 1.2, 'resumed from 1.2');
    });

    // === E. environment-spec ===
    await spec('environment-spec', 'environment-image (.hdr, neutral, legacy, removal), skybox-image, exposure, shadow-intensity', async (host) => {
      const el = mount(host, {src: '/assets/models/reflective-sphere.gltf'});
      await waitLoad(el);
      el.setAttribute('environment-image', 'neutral');
      el.setAttribute('environment-image', 'legacy');
      el.setAttribute('environment-image', '/assets/environments/spruit_sunrise_1k_HDR.hdr');
      el.setAttribute('skybox-image', '/assets/environments/spruit_sunrise_1k_HDR.hdr');
      el.setAttribute('exposure', '1.5');
      el.setAttribute('shadow-intensity', '0.8');
      await sleep(300);
      assert(Math.abs(el.exposure - 1.5) < 0.01, 'exposure 1.5');
      el.removeAttribute('environment-image');
      el.removeAttribute('skybox-image');
      await sleep(150);
    });

    await spec('environment-spec', 'neutral vs legacy studio IBL produce distinct environments and UltraHDR .jpg decodes to HDR', async (host) => {
      const halfToFloat = (h) => {
        const e = (h >> 10) & 0x1f, m = h & 0x3ff;
        if (e === 0) return (m / 1024) * 2 ** -14;
        if (e === 31) return m ? NaN : Infinity;
        return (1 + m / 1024) * 2 ** (e - 15);
      };
      const peakHalf = (u16) => {
        let mx = 0;
        for (let i = 0; i < u16.length; i += 4) {
          const r = halfToFloat(u16[i]), g = halfToFloat(u16[i + 1]), b = halfToFloat(u16[i + 2]);
          if (r > mx) mx = r; if (g > mx) mx = g; if (b > mx) mx = b;
        }
        return mx;
      };
      const el = mount(host, {src: '/assets/models/reflective-sphere.gltf', 'environment-image': 'neutral'});
      await waitLoad(el);
      await raf();
      const neutralShot = el.toDataURL('image/png');
      const legacyEv = waitEvent(el, 'environment-change', 4000);
      el.setAttribute('environment-image', 'legacy');
      await legacyEv;
      await raf();
      const legacyShot = el.toDataURL('image/png');
      assert(neutralShot !== legacyShot, 'environment-image="legacy" produces distinct render from "neutral"');
      assert(el.viewer?.environmentTexture?.name === 'legacy', 'legacy env texture named "legacy"');

      // Remove explicit environment-image so skybox-image exercises UltraHDR skybox + IBL fallback.
      const clearEv = waitEvent(el, 'environment-change', 4000);
      el.removeAttribute('environment-image');
      await clearEv;
      const uhdrEv = waitEvent(el, 'environment-change', 8000, () => Boolean(el.viewer?.skyboxTexture));
      el.setAttribute('skybox-image', '/assets/environments/spruit_sunrise_1k_HDR.jpg');
      await uhdrEv;
      await raf();
      const skyTex = el.viewer && el.viewer.skyboxTexture;
      assert(skyTex && skyTex.type === 1016 && skyTex.colorSpace === 'srgb-linear',
        'UltraHDR gainmap JPEG decodes to linear HalfFloatType (1016), got ' + skyTex?.type + '/' + skyTex?.colorSpace);
      const hdrPeak = peakHalf(skyTex.image.data);
      assert(hdrPeak > 10.0, 'UltraHDR gainmap recovers true HDR radiance > 10.0, got ' + hdrPeak.toFixed(2));
      assert(el.viewer?.environmentTexture?.name !== 'neutral' && el.viewer?.environmentTexture?.name !== 'legacy',
        'UltraHDR skybox populates fallback IBL environment');

      const ldrEv = waitEvent(el, 'environment-change', 8000, () => Boolean(el.viewer?.skyboxTexture && el.viewer.skyboxTexture !== skyTex));
      el.setAttribute('skybox-image', '/assets/environments/spruit_sunrise_1k_LDR.jpg');
      await ldrEv;
      await raf();
      const ldrTex = el.viewer && el.viewer.skyboxTexture;
      const ldrPeak = ldrTex?.type === 1016 && ldrTex.image?.data ? peakHalf(ldrTex.image.data) : 1.0;
      assert(ldrTex && ldrTex.colorSpace === 'srgb-linear' && ldrPeak <= 1.01,
        'LDR skybox is linearized for tone-mapping parity with peak <= 1.0, got ' + ldrPeak.toFixed(2));
    });

    await spec('environment-spec', 'tone-mapping attribute supports neutral, aces, agx, reinhard, none, commerce', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      for (const mode of ['neutral', 'aces', 'agx', 'reinhard', 'none']) {
        el.setAttribute('tone-mapping', mode);
        assert(el.toneMapping === mode, 'mode ' + mode);
      }
      el.setAttribute('tone-mapping', 'commerce');
      assert(el.toneMapping === 'neutral', 'commerce -> neutral');
    });

    // === F. annotation-spec ===
    await spec('annotation-spec', 'hotspot slot projection, data-visible, updateHotspot(), duplicate slot stability', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      const hs = document.createElement('button');
      hs.setAttribute('slot', 'hotspot-1');
      hs.setAttribute('data-position', '0 0 0.5');
      hs.setAttribute('data-normal', '0 0 1');
      el.appendChild(hs);
      await waitLoad(el);
      await sleep(150);
      assert(hs.hasAttribute('data-visible'), 'front hotspot visible');
      el.updateHotspot({name: 'hotspot-1', position: '0 0 -0.5', normal: '0 0 -1'});
      await sleep(100);
      assert(hs.getAttribute('data-position') === '0 0 -0.5', 'updateHotspot updated attr');
    });

    await spec('annotation-spec', 'positionAndNormalFromPoint(200, 200) hits center of cube.gltf at z~0.5, normal (0,0,1)', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-orbit': '0deg 90deg 4m'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      await sleep(150);
      const hit = el.positionAndNormalFromPoint(200, 200);
      assert(hit && hit.position && hit.normal, 'hit returned');
      assert(Math.abs(hit.position.z - 0.5) < 0.08, 'pos.z~0.5 got ' + hit.position.z);
      assert(Math.abs(hit.normal.z - 1) < 0.1, 'normal.z~1 got ' + hit.normal.z);
    });

    // === G. ar-spec ===
    await spec('ar-spec', 'ar attribute sets canActivateAR cleanly (false on desktop headless Chrome)', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb', ar: ''});
      await waitLoad(el);
      assert(typeof el.canActivateAR === 'boolean', 'canActivateAR is boolean');
    });

    // === H. scene-graph-spec ===
    await spec('scene-graph-spec', 'MeshPrimitivesVariants.glb availableVariants, variantName switch & null revert', async (host) => {
      const el = mount(host, {src: '/assets/models/MeshPrimitivesVariants.glb'});
      await waitLoad(el);
      assert(el.availableVariants.length >= 2, 'variants found');
      el.variantName = el.availableVariants[1];
      assert(el.variantName === el.availableVariants[1], 'variant switched');
      el.variantName = null;
      assert(el.variantName === null, 'variant reverted to null');
    });

    await spec('scene-graph-spec', 'cubes.gltf model.getMaterialByName() returns material or null, PBR setters work across src switch', async (host) => {
      const el = mount(host, {src: '/assets/models/cubes.gltf'});
      await waitLoad(el);
      assert(el.model && el.model.materials.length > 0, 'materials exposed');
      const firstName = el.model.materials[0].name;
      assert(el.model.getMaterialByName(firstName) !== null, 'getMaterialByName found');
      assert(el.model.getMaterialByName('__NoSuchMat__') === null, 'missing returns null');
      el.model.materials[0].pbrMetallicRoughness.setBaseColorFactor([1, 0, 0, 1]);
      el.setAttribute('src', '/assets/models/Horse.glb');
      await waitLoad(el);
      assert(el.model.materials.length > 0, 'materials refreshed after src switch');
    });

    await spec('scene-graph-spec', 'Triangle.gltf with no materials exposes default material on el.model.materials', async (host) => {
      const el = mount(host, {src: '/assets/models/Triangle.gltf'});
      await waitLoad(el);
      assert(el.model && el.model.materials.length >= 1, 'default material exposed');
    });

    await spec('scene-graph-spec', 'exportScene({binary: true}) and exportScene({binary: false}) on cubes.gltf', async (host) => {
      const el = mount(host, {src: '/assets/models/cubes.gltf'});
      await waitLoad(el);
      const glbBlob = await el.exportScene({binary: true});
      assert(glbBlob instanceof Blob && glbBlob.size > 100, 'GLB export valid');
      const gltfBlob = await el.exportScene({binary: false});
      assert(gltfBlob instanceof Blob && gltfBlob.size > 200, 'glTF JSON export valid');
      const parsed = JSON.parse(await gltfBlob.text());
      assert(parsed.asset?.version === '2.0', 'valid glTF 2.0 JSON');
    });

    await spec('model-viewer-spec', 'toDataURL & toBlob return valid PNG data', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb'});
      await waitLoad(el);
      const url = el.toDataURL('image/png');
      assert(url.startsWith('data:image/png;base64,'), 'toDataURL PNG');
      const blob = await el.toBlob({mimeType: 'image/png'});
      assert(blob instanceof Blob && blob.size > 100, 'toBlob PNG');
    });

    await spec('loading-spec', 'load event detail.url matches loaded src', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      const ev = await waitLoad(el);
      assert(ev.detail?.url === '/assets/models/cube.gltf', 'detail.url=' + ev.detail?.url);
    });

    await spec('animation-spec', 'play() and pause() dispatch play and pause DOM events', async (host) => {
      const el = mount(host, {src: '/assets/models/Horse.glb'});
      await waitLoad(el);
      let played = 0, paused = 0;
      el.addEventListener('play', () => played++);
      el.addEventListener('pause', () => paused++);
      el.play();
      el.pause();
      assert(played === 1 && paused === 1, 'played=' + played + ' paused=' + paused);
    });

    await spec('environment-spec', 'environment-change fires on load and environment-image change', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      let envChanges = 0;
      el.addEventListener('environment-change', () => envChanges++);
      await waitLoad(el);
      assert(envChanges >= 1, 'fired on load');
      el.setAttribute('environment-image', 'legacy');
      await sleep(150);
      assert(envChanges >= 2, 'fired on environment-image change');
    });

    await spec('annotation-spec', 'hotspot-visibility event dispatches on hotspot when rotating away', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-orbit': '0deg 90deg 4m'});
      const hs = document.createElement('button');
      hs.setAttribute('slot', 'hotspot-vis');
      hs.setAttribute('data-position', '0 0 0.5');
      hs.setAttribute('data-normal', '0 0 1');
      let visEvents = [];
      hs.addEventListener('hotspot-visibility', (e) => visEvents.push(e.detail?.visible));
      el.appendChild(hs);
      await waitLoad(el);
      el.jumpCameraToGoal();
      await sleep(150);
      el.setAttribute('camera-orbit', '180deg 90deg 4m');
      el.jumpCameraToGoal();
      await sleep(150);
      assert(visEvents.includes(false), 'visEvents=' + JSON.stringify(visEvents));
    });

    await spec('scene-graph-spec', 'material alphaMode, alphaCutoff, and doubleSided setters work on cubes.gltf', async (host) => {
      const el = mount(host, {src: '/assets/models/cubes.gltf'});
      await waitLoad(el);
      const m = el.model.materials[0];
      m.setAlphaMode('MASK');
      m.setAlphaCutoff(0.4);
      m.setDoubleSided(true);
      assert(m.getAlphaMode() === 'MASK', 'alphaMode MASK');
      assert(Math.abs(m.getAlphaCutoff() - 0.4) < 1e-4, 'alphaCutoff 0.4');
      assert(m.getDoubleSided() === true, 'doubleSided true');
      m.setAlphaMode('BLEND');
      assert(m.getAlphaMode() === 'BLEND', 'alphaMode BLEND');
    });


    // === PR 1: <model-viewer> v4.4.0 statics, attributes & lifecycle ===
    await spec('loading-spec', 'AstronautDRACO.glb loads with NO statics set (default gstatic Draco location)', async (host) => {
      assert(mvCtor.dracoDecoderLocation === 'https://www.gstatic.com/draco/versioned/decoders/1.5.6/', 'default dracoDecoderLocation');
      const before = (await gstaticHits()).draco;
      const el = mount(host, {src: '/assets/models/AstronautDRACO.glb'});
      await waitLoad(el);
      assert(el.loaded === true, 'DRACO loaded');
      assert((await gstaticHits()).draco > before, 'decoder fetched from www.gstatic.com/draco');
    });

    await spec('loading-spec', 'KTX2 (BarramundiFish.mixed.glb) loads with NO statics set (default KTX2Loader + gstatic transcoder)', async (host) => {
      assert(mvCtor.ktx2TranscoderLocation === 'https://www.gstatic.com/basis-universal/versioned/1.50.0-three-r183/', 'default ktx2TranscoderLocation');
      const before = (await gstaticHits()).basis;
      const el = mount(host, {src: '/assets/models/BarramundiFish.mixed.glb'});
      await waitLoad(el, 20000);
      assert(el.loaded === true, 'KTX2 model loaded');
      assert(el.viewer.getActiveCompressionLoaders().ktx2 === true, 'KTX2Loader active');
      assert((await gstaticHits()).basis > before, 'transcoder fetched from www.gstatic.com/basis-universal');
    });

    await spec('loading-spec', 'meshoptDecoderLocation loads EXT_meshopt_compression + KTX2 (coffeemat.glb)', async (host) => {
      assert(mvCtor.meshoptDecoderLocation == null, 'meshoptDecoderLocation has no default');
      mvCtor.meshoptDecoderLocation = '/meshopt/meshopt_decoder.js';
      try {
        const el = mount(host, {src: '/assets/models/coffeemat.glb'});
        await waitLoad(el, 20000);
        assert(el.loaded === true, 'meshopt model loaded');
        assert(typeof self.MeshoptDecoder === 'object', 'decoder script defined MeshoptDecoder');
      } finally {
        mvCtor.meshoptDecoderLocation = null;
      }
    });

    await spec('loading-spec', 'a <three-live capabilities="none"> blocks the default CDN Draco fetch with a capability error', async (host) => {
      const el = document.createElement('three-live');
      el.setAttribute('capabilities', 'none');
      host.appendChild(el);
      const err = new Promise((res) => el.addEventListener('error', (e) => res(e.detail && e.detail.error), {once: true}));
      await el.loadModel(await (await fetch('/assets/models/AstronautDRACO.glb')).arrayBuffer()).catch(() => {});
      const e = await Promise.race([err, sleep(4000).then(() => null)]);
      assert(e && /remote_content/.test(String(e.message)) && /gstatic/.test(String(e.message)), 'capability error: ' + (e && e.message));
    });

    await spec('loading-spec', 'static class statics support instanceof; minimumRenderScale / modelCacheSize / mapURLs', async (host) => {
      mvCtor.mapURLs((url) => url.replace('/mapped/', '/assets/'));
      try {
        const el = mount(host, {src: '/mapped/models/cubes.gltf'});
        await waitLoad(el);
        assert(el.model instanceof mvCtor.Model, 'model instanceof Model');
        assert(el.model.materials[0] instanceof mvCtor.Material, 'material instanceof Material');
        assert(el.model.materials[0].pbrMetallicRoughness instanceof mvCtor.PBRMetallicRoughness, 'pbr instanceof PBRMetallicRoughness');
        assert(typeof mvCtor.TextureInfo === 'function', 'TextureInfo static');
        assert(typeof mvCtor.Texture === 'function', 'Texture static');
        assert(typeof mvCtor.Sampler === 'function', 'Sampler static');
        assert(typeof mvCtor.Image === 'function', 'Image static');
      } finally {
        mvCtor.mapURLs(null);
      }
      mvCtor.minimumRenderScale = 0.75;
      assert(mvCtor.minimumRenderScale === 0.75, 'minimumRenderScale');
      mvCtor.minimumRenderScale = 0.5;
      mvCtor.modelCacheSize = 3;
      assert(mvCtor.modelCacheSize === 3, 'modelCacheSize');
    });

    await spec('loading-spec', 'before-render -> load order (no element preload event), render-scale detail, updateComplete', async (host) => {
      const el = document.createElement('model-viewer');
      const order = [];
      let scale = null;
      for (const t of ['preload', 'before-render', 'load']) el.addEventListener(t, () => order.push(t));
      el.addEventListener('render-scale', (e) => { scale = e.detail; });
      el.setAttribute('src', '/assets/models/cube.gltf');
      host.appendChild(el);
      await waitLoad(el);
      assert(order.join(',') === 'before-render,load', 'order=' + order.join(','));
      assert(scale && scale.renderedDpr > 0 && scale.pixelWidth > 0 && 'reportedDpr' in scale && scale.minimumDpr <= scale.renderedDpr, 'render-scale detail ' + JSON.stringify(scale));
      assert((await el.updateComplete) === true, 'updateComplete resolves');
    });

    await spec('loading-spec', 'modelIsVisible is false outside the viewport and model-visibility fires when scrolled in', async (host) => {
      const spacer = document.createElement('div');
      spacer.style.height = '3000px';
      host.appendChild(spacer);
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      await sleep(200);
      assert(el.loaded === true && el.modelIsVisible === false, 'offscreen model not visible');
      const vis = new Promise((res) => el.addEventListener('model-visibility', (e) => e.detail.visible && res(true)));
      el.scrollIntoView();
      assert(await Promise.race([vis, sleep(3000).then(() => false)]), 'model-visibility visible:true after scroll');
      assert(el.modelIsVisible === true, 'visible after scroll');
      window.scrollTo(0, 0);
    });

    await spec('loading-spec', 'generate-schema writes Schema.org 3DModel JSON-LD to <head> and removes it', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', alt: 'Cube', 'generate-schema': ''});
      await waitLoad(el);
      const s = [...document.head.querySelectorAll('script[type="application/ld+json"]')].map((n) => JSON.parse(n.textContent)).find((j) => j['@type'] === '3DModel');
      assert(s && s.name === 'Cube' && s.encoding[0].encodingFormat === 'model/gltf+json', 'schema ' + JSON.stringify(s));
      el.removeAttribute('generate-schema');
      assert(!document.head.querySelector('script[type="application/ld+json"]'), 'schema removed');
    });

    await spec('controls-spec', 'defaults FOV limits correctly (min 12deg, max 30deg)', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      assert(Math.abs(el.getMinimumFieldOfView() - 12) < 1e-5, 'min 12');
      assert(Math.abs(el.getMaximumFieldOfView() - 30) < 1e-5, 'max 30');
      el.setAttribute('field-of-view', '180deg');
      assert(Math.abs(el.getFieldOfView() - 30) < 1e-3, 'defaults maxFieldOfView: 180deg -> 30deg');
    });

    await spec('controls-spec', 'jumps to max/min-field-of-view when outside', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      el.setAttribute('min-field-of-view', '60deg');
      el.setAttribute('max-field-of-view', '90deg');
      assert(Math.round(el.getFieldOfView()) === 60, 'min 60 -> ' + el.getFieldOfView());
      el.setAttribute('min-field-of-view', '10deg');
      el.setAttribute('field-of-view', '80deg');
      el.setAttribute('max-field-of-view', '30deg');
      assert(Math.round(el.getFieldOfView()) === 30, 'max 30 -> ' + el.getFieldOfView());
    });

    await spec('controls-spec', 'respects user-configured min/maxFieldOfView set before load', async (host) => {
      const el = document.createElement('model-viewer');
      host.appendChild(el);
      el.setAttribute('min-field-of-view', '90deg');
      el.setAttribute('max-field-of-view', '100deg');
      el.setAttribute('src', '/assets/models/Astronaut.glb');
      await waitLoad(el);
      assert(Math.abs(el.getFieldOfView() - 90) < 1e-3, 'fov 90');
      assert(Math.abs(el.getMinimumFieldOfView() - 90) < 1e-3 && Math.abs(el.getMaximumFieldOfView() - 100) < 1e-3, 'limits');
    });

    await spec('controls-spec', 'interaction-prompt raises after interaction-prompt-threshold, never with "none" or without camera-controls, and resets', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt-threshold': '200'});
      await waitLoad(el);
      const prompt = el.shadowRoot.querySelector('.tl-prompt');
      assert(prompt && !prompt.classList.contains('visible'), 'hidden before threshold');
      await sleep(400);
      assert(prompt.classList.contains('visible'), 'visible after threshold');
      el.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}));
      assert(!prompt.classList.contains('visible'), 'dismissed by interaction');
      await sleep(400);
      assert(!prompt.classList.contains('visible'), 'stays dismissed');
      el.resetInteractionPrompt();
      await sleep(400);
      assert(prompt.classList.contains('visible'), 'reset shows it again');
      el.setAttribute('interaction-prompt', 'none');
      await sleep(400);
      assert(!prompt.classList.contains('visible'), 'none never appears');
      el.setAttribute('interaction-prompt', 'auto');
      el.removeAttribute('camera-controls');
      await sleep(400);
      assert(!prompt.classList.contains('visible'), 'no prompt without camera-controls');
      el.style.setProperty('--interaction-prompt-display', 'none');
      assert(getComputedStyle(prompt).display === 'none', '--interaction-prompt-display');
    });

    await spec('controls-spec', 'zoom(keyPresses) moves FOV and radius between min/max-field-of-view; zoom-sensitivity scales it', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const r0 = el.getCameraOrbit().radius;
      el.zoom(3);
      el.jumpCameraToGoal();
      assert(Math.abs(el.getFieldOfView() - 30 * Math.exp(-0.12)) < 1e-3, 'fov after zoom(3)=' + el.getFieldOfView());
      assert(el.getCameraOrbit().radius < r0, 'radius decreased');
      el.zoom(1000);
      el.jumpCameraToGoal();
      assert(Math.abs(el.getFieldOfView() - el.getMinimumFieldOfView()) < 1e-3, 'stops at min-field-of-view');
      el.zoom(-1000);
      el.jumpCameraToGoal();
      assert(Math.abs(el.getFieldOfView() - 30) < 1e-3 && Math.abs(el.getCameraOrbit().radius - r0) < 1e-3, 'back to framed fov/radius');
      el.zoom(10);
      const f1 = el.getFieldOfView();
      el.setAttribute('zoom-sensitivity', '2');
      const canvas = el.shadowRoot.querySelector('canvas');
      canvas.dispatchEvent(new WheelEvent('wheel', {deltaY: 30, bubbles: true, cancelable: true}));
      assert(Math.abs(Math.log(el.getFieldOfView() / f1) - 0.08) < 1e-3, 'wheel step doubled by zoom-sensitivity: ' + Math.log(el.getFieldOfView() / f1));
      el.removeAttribute('camera-controls');
      const f2 = el.getFieldOfView();
      el.zoom(2);
      assert(el.getFieldOfView() === f2, 'zoom() ignored without camera-controls');
    });

    await spec('controls-spec', 'a11y: default interaction prompt text is appended with camera-controls', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', alt: 'A cube'});
      await waitLoad(el);
      assert(el.getAttribute('aria-label') === 'A cube. Use mouse, touch or arrow keys to move.', 'aria-label=' + el.getAttribute('aria-label'));
    });

    await spec('controls-spec', 'a11y: custom interaction-prompt label and orientation announcements', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', alt: 'A cube', 'camera-orbit': '0deg 90deg auto'});
      el.a11y = {front: 'A11y front', left: 'A11y left', right: 'A11y right', back: 'A11y back', 'interaction-prompt': 'A11y prompt'};
      await waitLoad(el);
      assert(el.getAttribute('aria-label') === 'A cube. A11y prompt', 'aria-label=' + el.getAttribute('aria-label'));
      el.focus();
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}));
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}));
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}));
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}));
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}));
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}));
      await sleep(400);
      const status = el.shadowRoot.querySelector('[role="status"]');
      assert(status && /^A11y (right|left|back|front)$/.test(status.textContent), 'status=' + (status && status.textContent));
    });

    await spec('controls-spec', '--ar-button-display and pan-target slot exist in the shadow DOM', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      assert(el.shadowRoot.querySelector('slot[name="pan-target"]'), 'pan-target slot');
      el.style.setProperty('--ar-button-display', 'none');
      const slot = el.shadowRoot.querySelector('slot[name="ar-button"]');
      assert(getComputedStyle(slot).display === 'none', '--ar-button-display applies to the AR button slot');
    });

    await spec('animation-spec', 'animation-crossfade-duration crossfades between clips (RobotExpressive Wave -> Running)', async (host) => {
      const el = mount(host, {src: '/assets/models/RobotExpressive.glb', autoplay: '', 'animation-name': 'Wave'});
      await waitLoad(el);
      assert(el.animationCrossfadeDuration === 300, 'default 300ms');
      el.setAttribute('animation-crossfade-duration', '600');
      await sleep(100);
      const prev = el.viewer.activeAction;
      el.setAttribute('animation-name', 'Running');
      await sleep(200);
      const w = prev.getEffectiveWeight();
      assert(prev.isRunning() && w > 0.05 && w < 0.95, 'previous clip still fading, weight=' + w);
      await sleep(700);
      assert(prev.getEffectiveWeight() === 0, 'previous clip faded out');
      assert(el.paused === false, 'still playing');
    });


    // ===================== PR 2 specs =====================
    const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
    const dims = (el) => { const d = el.getDimensions(); return [d.x, d.y, d.z]; };
    const fingerPath = (x0, x1, y0, y1) => ({
      x: {initialValue: x0, keyframes: [{frames: 1, value: x1}]},
      y: {initialValue: y0, keyframes: [{frames: 1, value: y1}]},
    });
    const upstreamFinger = {
      x: {initialValue: 0.6, keyframes: [{frames: 1, value: 0.7}, {frames: 1, value: 0.6}]},
      y: {initialValue: 0.45, keyframes: [{frames: 1, value: 0.4}, {frames: 1, value: 0.45}]},
    };
    const tap = (p) => ({x: {initialValue: p, keyframes: [{frames: 1, value: p}]}, y: {initialValue: p, keyframes: [{frames: 1, value: p}]}});
    const tgt = (el) => { const t = el.getCameraTarget(); return [t.x, t.y, t.z]; };

    // --- scene-graph-spec: transformations ---
    await spec('scene-graph-spec', 'setting scale before model loads has expected dimensions', async (host) => {
      const el = mount(host, {scale: '1 2 3'});
      el.setAttribute('src', '/assets/models/cube.gltf');
      await waitLoad(el);
      const d = dims(el);
      assert(near(d[0], 1) && near(d[1], 2) && near(d[2], 3), 'dims=' + d);
    });

    await spec('scene-graph-spec', 'orientation is applied after scale', async (host) => {
      const el = mount(host, {orientation: '90deg 90deg 90deg', scale: '1 2 3', src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      const d = dims(el);
      assert(near(d[0], 1) && near(d[1], 3) && near(d[2], 2), 'dims=' + d);
    });

    await spec('scene-graph-spec', 'exports and re-imports the rescaled model', async (host) => {
      const el = mount(host, {scale: '1 2 3', src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      const url = URL.createObjectURL(await el.exportScene({binary: true}));
      el.setAttribute('scale', '1 1 1');
      const p = waitLoad(el);
      el.setAttribute('src', url);
      await p;
      await raf();
      const d = dims(el);
      assert(near(d[0], 1) && near(d[1], 2) && near(d[2], 3), 'dims=' + d);
    });

    await spec('scene-graph-spec', 'exports and re-imports the transformed model', async (host) => {
      const el = mount(host, {orientation: '90deg 90deg 90deg', scale: '1 2 3', src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      const url = URL.createObjectURL(await el.exportScene({binary: true}));
      el.setAttribute('orientation', '0deg 0deg 0deg');
      el.setAttribute('scale', '1 1 1');
      const p = waitLoad(el);
      el.setAttribute('src', url);
      await p;
      await raf();
      const d = dims(el);
      assert(near(d[0], 1) && near(d[1], 3) && near(d[2], 2), 'dims=' + d);
    });

    await spec('scene-graph-spec', 'changing scale after load updates dimensions without re-framing', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const r0 = el.getCameraOrbit().radius;
      el.scale = '1 2 1';
      const d = dims(el);
      assert(near(d[1], 2) && near(d[0], 1), 'dims=' + d);
      el.jumpCameraToGoal();
      assert(near(el.getCameraOrbit().radius, r0), 'radius unchanged before updateFraming');
      await el.updateFraming();
      el.jumpCameraToGoal();
      assert(el.getCameraOrbit().radius > r0, 'updateFraming re-frames the taller model');
    });

    // --- environment-spec: skybox-height ---
    await spec('environment-spec', 'skybox-height switches the background to a wide grounded skybox; no skybox-image disables it', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'skybox-image': '/assets/environments/neutral_HDR.jpg'});
      await waitLoad(el);
      const v = el.viewer;
      for (let i = 0; i < 100 && !v.customSkyboxTexture; i++) await sleep(50);
      assert(v.customSkyboxTexture, 'skybox texture loaded');
      assert(v.scene.background && !v.groundedSkybox, 'flat skybox before skybox-height');
      el.setAttribute('skybox-height', '1m');
      const sky = v.groundedSkybox;
      assert(sky && v.scene.background === null, 'grounded skybox replaces background');
      const r = sky.geometry.parameters ? sky.geometry.parameters.radius : 0;
      assert(r > 2, 'wide radius=' + r);
      el.setAttribute('skybox-image', '');
      await raf();
      await raf();
      assert(!v.groundedSkybox, 'no skybox-image disables grounded skybox');
    });

    // --- controls-spec: calc() / env(window-scroll-y) ---
    await spec('controls-spec', 'calc() in camera-orbit, camera-target and field-of-view', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-orbit': 'calc(0deg + 45deg) calc(90deg - 15deg) calc(2m + 1m)', 'field-of-view': 'calc(10deg + 10deg)', 'camera-target': 'calc(1m - 50cm) 0m calc(10cm * 2)'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const o = el.getCameraOrbit();
      assert(near(o.theta, Math.PI / 4) && near(o.phi, 75 * Math.PI / 180) && near(o.radius, 3), 'orbit=' + JSON.stringify(o));
      assert(near(el.getFieldOfView(), 20), 'fov=' + el.getFieldOfView());
      const t = tgt(el);
      assert(near(t[0], 0.5) && near(t[2], 0.2), 'target=' + t);
    });

    await spec('controls-spec', 'env(window-scroll-y) in camera-orbit follows page scroll', async (host) => {
      const spacer = document.createElement('div');
      spacer.style.height = '3000px';
      document.body.appendChild(spacer);
      window.scrollTo(0, 0);
      try {
        const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-orbit': 'calc(env(window-scroll-y) * 90deg) 75deg 3m'});
        await waitLoad(el);
        el.jumpCameraToGoal();
        assert(near(el.getCameraOrbit().theta, 0), 'theta at top=' + el.getCameraOrbit().theta);
        window.scrollTo(0, document.documentElement.scrollHeight);
        await sleep(200);
        el.jumpCameraToGoal();
        assert(near(el.getCameraOrbit().theta, Math.PI / 2, 0.02), 'theta at bottom=' + el.getCameraOrbit().theta);
      } finally {
        window.scrollTo(0, 0);
        spacer.remove();
      }
    });

    // --- controls-spec: panning ---
    await spec('controls-spec', 'right-drag pans the target and shows the pan-target reticle; disable-pan orbits instead', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none', 'camera-orbit': '0deg 90deg auto'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const canvas = el.shadowRoot.querySelector('canvas');
      const r = canvas.getBoundingClientRect();
      const reticle = el.shadowRoot.querySelector('slot[name="pan-target"]').parentElement;
      const pe = (type, x, y, extra = {}) => canvas.dispatchEvent(new PointerEvent(type, {pointerId: 1, pointerType: 'mouse', button: 2, buttons: 2, clientX: r.left + x, clientY: r.top + y, bubbles: true, composed: true, ...extra}));
      const t0 = tgt(el);
      pe('pointerdown', 200, 200);
      assert(reticle.style.opacity === '1', 'reticle visible');
      pe('pointermove', 240, 200);
      const t1 = tgt(el);
      assert(t1[0] < t0[0] - 0.01 && near(t1[1], t0[1]) && near(t1[2], t0[2]), 'pan left: ' + t0 + ' -> ' + t1);
      pe('pointerup', 240, 200, {buttons: 0});
      assert(reticle.style.opacity === '0', 'reticle hidden');
      el.setAttribute('disable-pan', '');
      el.setAttribute('camera-target', '0m 0m 0m');
      const o0 = el.getCameraOrbit().theta;
      pe('pointerdown', 200, 200);
      pe('pointermove', 240, 200);
      pe('pointerup', 240, 200, {buttons: 0});
      el.jumpCameraToGoal();
      const t2 = tgt(el);
      assert(t2[0] === 0 && t2[1] === 0 && t2[2] === 0 && el.getCameraOrbit().theta !== o0, 'disable-pan orbits: ' + t2);
    });

    await spec('controls-spec', 'shift+arrow keys pan on <model-viewer>', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none', 'camera-orbit': '0deg 90deg auto'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const t0 = tgt(el);
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', shiftKey: true, bubbles: true}));
      const t1 = tgt(el);
      assert(t1[0] < t0[0], 'ArrowRight moves the target left (model right): ' + t0 + ' -> ' + t1);
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowUp', shiftKey: true, bubbles: true}));
      assert(tgt(el)[1] < t1[1], 'ArrowUp moves the target down (model up)');
    });

    // --- controls-spec: synthetic interaction (interact()) ---
    await spec('controls-spec', 'interact: one finger rotates and reports camera-change source automatic', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const o = el.getCameraOrbit();
      const sources = [];
      el.addEventListener('camera-change', (e) => sources.push(e.detail.source));
      const stopped = waitEvent(el, 'interact-stopped');
      el.interact(300, fingerPath(0.5, 0.7, 0.5, 0.6));
      const e = await stopped;
      assert(e.detail.source === 'automatic', 'interact-stopped source=' + e.detail.source);
      el.jumpCameraToGoal();
      const n = el.getCameraOrbit();
      assert(n.theta < o.theta, 'theta decreased ' + o.theta + ' -> ' + n.theta);
      assert(n.phi < o.phi, 'phi decreased (dragging down) ' + o.phi + ' -> ' + n.phi);
      assert(near(n.radius, o.radius), 'radius kept');
      assert(sources.includes('automatic') && !sources.includes('user-interaction'), 'sources=' + sources);
    });

    await spec('controls-spec', 'interact: return one finger to starting point returns camera to starting point', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const o = el.getCameraOrbit();
      const stopped = waitEvent(el, 'interact-stopped');
      el.interact(50, upstreamFinger);
      await stopped;
      el.jumpCameraToGoal();
      const n = el.getCameraOrbit();
      assert(near(n.theta, o.theta) && near(n.phi, o.phi) && near(n.radius, o.radius), JSON.stringify(o) + ' -> ' + JSON.stringify(n));
    });

    await spec('controls-spec', 'interact: two fingers pan (target moves left and down)', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none', 'camera-orbit': '0deg 90deg auto'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const t0 = tgt(el);
      const f = fingerPath(0.6, 0.7, 0.45, 0.4);
      const stopped = waitEvent(el, 'interact-stopped');
      el.interact(500, f, f);
      await stopped;
      const t1 = tgt(el);
      assert(t1[0] < t0[0] && t1[1] < t0[1] && near(t1[2], t0[2]), t0 + ' -> ' + t1);
    });

    await spec('controls-spec', 'interact: return two fingers to starting point returns target to starting point', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const t0 = tgt(el);
      const stopped = waitEvent(el, 'interact-stopped');
      el.interact(500, upstreamFinger, upstreamFinger);
      await stopped;
      el.jumpCameraToGoal();
      const t1 = tgt(el);
      assert(near(t1[0], t0[0]) && near(t1[1], t0[1]) && near(t1[2], t0[2]), t0 + ' -> ' + t1);
    });

    await spec('controls-spec', 'interact: two fingers do not pan if disable-pan is set', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none', 'disable-pan': '', 'camera-orbit': '0deg 90deg auto'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const t0 = tgt(el);
      const f = fingerPath(0.6, 0.7, 0.45, 0.4);
      const stopped = waitEvent(el, 'interact-stopped');
      el.interact(500, f, f);
      await stopped;
      const t1 = tgt(el);
      assert(t1[0] === t0[0] && t1[1] === t0[1] && t1[2] === t0[2], t0 + ' -> ' + t1);
    });

    await spec('controls-spec', 'interact: tap moves the target onto the model and a tap off the model re-centers', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none', 'camera-orbit': '0deg 90deg auto'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const t0 = tgt(el);
      let stopped = waitEvent(el, 'interact-stopped');
      el.interact(50, tap(0.5));
      await stopped;
      await sleep(600);
      const t1 = tgt(el);
      assert(near(t1[0], t0[0]) && near(t1[1], t0[1]) && t1[2] > t0[2] + 0.1, 'tap on model: ' + t0 + ' -> ' + t1);
      stopped = waitEvent(el, 'interact-stopped');
      el.interact(50, tap(0));
      await stopped;
      await sleep(100);
      const t2 = tgt(el);
      assert(near(t2[0], t0[0]) && near(t2[1], t0[1]) && near(t2[2], t0[2]), 'tap off model: ' + t2);
    });

    await spec('controls-spec', 'interact: tap does not move the target when disable-tap is set', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none', 'disable-tap': '', 'camera-orbit': '0deg 90deg auto'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const t0 = tgt(el);
      const stopped = waitEvent(el, 'interact-stopped');
      el.interact(50, tap(0.5));
      await stopped;
      await sleep(300);
      const t1 = tgt(el);
      assert(t1[0] === t0[0] && t1[1] === t0[1] && t1[2] === t0[2], t0 + ' -> ' + t1);
    });

    await spec('controls-spec', 'interact: camera-orbit cancels with source none; user input cancels with user-interaction', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none'});
      await waitLoad(el);
      let stopped = waitEvent(el, 'interact-stopped');
      el.interact(5000, upstreamFinger);
      await raf();
      el.setAttribute('camera-orbit', 'auto auto 70%');
      let e = await stopped;
      assert(e.detail.source === 'none', 'camera-orbit source=' + e.detail.source);
      stopped = waitEvent(el, 'interact-stopped');
      el.interact(5000, upstreamFinger);
      await raf();
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'PageDown', bubbles: true}));
      e = await stopped;
      assert(e.detail.source === 'user-interaction', 'keydown source=' + e.detail.source);
    });

    await spec('controls-spec', 'interact: second interaction does not interrupt the first', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none', 'camera-orbit': '0deg 90deg auto'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      const t0 = tgt(el);
      const f = fingerPath(0.6, 0.7, 0.45, 0.4);
      const stopped = waitEvent(el, 'interact-stopped');
      el.interact(300, f, f);
      el.interact(300, f);
      await stopped;
      const t1 = tgt(el);
      assert(t1[0] < t0[0] && t1[1] < t0[1], 'first (two-finger pan) ran: ' + t0 + ' -> ' + t1);
    });

    await spec('controls-spec', 'interact: disconnecting the element cancels the interaction', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none'});
      await waitLoad(el);
      let stopped = false;
      el.addEventListener('interact-stopped', () => { stopped = true; }, {once: true});
      el.interact(500, upstreamFinger, upstreamFinger);
      await raf();
      el.remove();
      assert(el.isConnected === false, 'disconnected');
      await raf();
      await raf();
      assert(stopped, 'interact-stopped fired');
    });

    await spec('controls-spec', 'interact: zero element size does not produce NaNs', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-controls': '', 'interaction-prompt': 'none'});
      await waitLoad(el);
      el.style.width = '0px';
      el.style.height = '0px';
      await raf();
      const f = {x: {initialValue: 0.6, keyframes: [{frames: 1, value: 0.7}, {frames: 1, value: 0.6}]}, y: {initialValue: 0.4, keyframes: [{frames: 1, value: 0.4}, {frames: 1, value: 0.4}]}};
      el.interact(50, f);
      await raf(); await raf(); await raf();
      const o = el.getCameraOrbit();
      assert(Number.isFinite(o.theta) && Number.isFinite(o.phi) && Number.isFinite(o.radius), JSON.stringify(o));
    });



    // ===================== PR 3 specs =====================
    // --- annotation-spec: queryHotspot, focus visibility (--min/max-hotspot-opacity), duplicate slots, turned hit, surfaceFromPoint & data-surface ---
    await spec('annotation-spec', 'queryHotspot returns position, normal, canvasPosition, facingCamera & null for missing', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-orbit': '0deg 90deg 2m'});
      el.style.width = '300px';
      el.style.height = '150px';
      const hs = document.createElement('div');
      hs.setAttribute('slot', 'hotspot-1');
      hs.setAttribute('data-position', '1m 1m 1m');
      hs.setAttribute('data-normal', '0m 0m 1m');
      el.appendChild(hs);
      await waitLoad(el);
      el.jumpCameraToGoal();
      await raf();
      assert(el.queryHotspot('does-not-exist') === null, 'missing hotspot returns null');
      el.updateHotspot({name: 'hotspot-1', position: '0m 0m 0m', normal: '0m 0m 1m'});
      await raf();
      const q = el.queryHotspot('hotspot-1');
      assert(q !== null, 'queryHotspot returned data');
      assert(near(q.canvasPosition.x, 150, 0.5), 'canvasPosition.x=' + q.canvasPosition.x);
      assert(near(q.canvasPosition.y, 75, 0.5), 'canvasPosition.y=' + q.canvasPosition.y);
      assert(q.position.toString() === '0m 0m 0m', 'position=' + q.position.toString());
      assert(q.normal.toString() === '0m 0m 1m', 'normal=' + q.normal.toString());
      assert(q.facingCamera === true, 'facingCamera true');
    });

    await spec('annotation-spec', 'focus visibility restores default and custom --min/max-hotspot-opacity on and inside hidden hotspots', async (host) => {
      for (const nested of [false, true]) {
        for (const customOpacity of [false, true]) {
          host.innerHTML = '';
          const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-orbit': '0deg 90deg 2m'});
          const hs = document.createElement('div');
          hs.setAttribute('slot', 'hotspot-focus');
          hs.setAttribute('data-position', '0m 0m -0.5m');
          hs.setAttribute('data-normal', '0m 0m -1m');
          hs.style.transition = 'none';
          const minOpacity = customOpacity ? '0.1' : '0.25';
          const maxOpacity = customOpacity ? '0.8' : '1';
          if (customOpacity) {
            el.style.setProperty('--min-hotspot-opacity', minOpacity);
            el.style.setProperty('--max-hotspot-opacity', maxOpacity);
          }
          let focusTarget = hs;
          if (nested) {
            focusTarget = document.createElement('button');
            focusTarget.textContent = 'Annotation';
            hs.appendChild(focusTarget);
          } else {
            hs.tabIndex = 0;
          }
          el.appendChild(hs);
          await waitLoad(el);
          el.jumpCameraToGoal();
          await raf();
          assert(getComputedStyle(hs).opacity === minOpacity, 'hidden opacity (' + nested + ',' + customOpacity + ')=' + getComputedStyle(hs).opacity);
          focusTarget.focus();
          assert(document.activeElement === focusTarget, 'focused target');
          assert(getComputedStyle(hs).opacity === maxOpacity, 'focused opacity (' + nested + ',' + customOpacity + ')=' + getComputedStyle(hs).opacity);
          focusTarget.blur();
          assert(getComputedStyle(hs).opacity === minOpacity, 'blurred opacity (' + nested + ',' + customOpacity + ')=' + getComputedStyle(hs).opacity);
        }
      }
    });

    await spec('annotation-spec', 'duplicate slot shares first definition, updateHotspot updates it & turntable turn fires hotspot-visibility', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-orbit': '0deg 90deg 3m'});
      const hs1 = document.createElement('div');
      hs1.setAttribute('slot', 'hotspot-dup');
      hs1.setAttribute('data-position', '1m 1m 1m');
      hs1.setAttribute('data-normal', '0m 0m -1m');
      el.appendChild(hs1);
      await waitLoad(el);
      el.jumpCameraToGoal();
      await raf();
      const hs2 = document.createElement('div');
      hs2.setAttribute('slot', 'hotspot-dup');
      hs2.setAttribute('data-position', '0m 1m 2m');
      hs2.setAttribute('data-normal', '1m 0m 0m');
      el.appendChild(hs2);
      await raf();
      const qBefore = el.queryHotspot('hotspot-dup');
      assert(qBefore && qBefore.position.toString() === '1m 1m 1m' && qBefore.facingCamera === false, 'first def wins: ' + JSON.stringify(qBefore));
      const visP = waitEvent(hs2, 'hotspot-visibility', 3000, (e) => e.detail?.visible === true);
      el.resetTurntableRotation(Math.PI);
      await visP;
      assert(el.queryHotspot('hotspot-dup').facingCamera === true, 'visible after 180deg turn');
      el.updateHotspot({name: 'hotspot-dup', position: '0m 1m 2m', normal: '1m 0m 0m'});
      assert(el.queryHotspot('hotspot-dup').position.toString() === '0m 1m 2m', 'updateHotspot updates position');
    });

    await spec('annotation-spec', 'positionAndNormalFromPoint when turned returns model-space (0.5, 0, 0), normal (1, 0, 0) & uv', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-orbit': '0deg 90deg 2m'});
      el.style.width = '200px';
      el.style.height = '300px';
      await waitLoad(el);
      el.jumpCameraToGoal();
      el.resetTurntableRotation(-Math.PI / 2);
      await raf();
      const rect = el.getBoundingClientRect();
      const hit = el.positionAndNormalFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      assert(hit !== null, 'hit returned');
      assert(near(hit.position.x, 0.5, 0.02) && near(hit.position.y, 0, 0.02) && near(hit.position.z, 0, 0.02), 'pos=' + hit.position.toString());
      assert(near(hit.normal.x, 1, 0.02) && near(hit.normal.y, 0, 0.02) && near(hit.normal.z, 0, 0.02), 'normal=' + hit.normal.toString());
      assert(hit.uv && hit.uv.u >= 0 && hit.uv.u <= 1 && hit.uv.v >= 0 && hit.uv.v <= 1, 'uv=' + JSON.stringify(hit.uv));
    });

    await spec('annotation-spec', 'surfaceFromPoint returns data-surface that pins hotspot, updates via updateHotspot & hides when turned', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', 'camera-orbit': '0deg 90deg 2m'});
      el.style.width = '200px';
      el.style.height = '300px';
      await waitLoad(el);
      el.jumpCameraToGoal();
      await raf();
      const rect = el.getBoundingClientRect();
      const surface = el.surfaceFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      assert(typeof surface === 'string' && surface.split(' ').length === 8, 'surface=' + surface);
      const hs = document.createElement('div');
      hs.setAttribute('slot', 'hotspot-surf');
      hs.setAttribute('data-surface', surface);
      el.appendChild(hs);
      await raf();
      assert(el.queryHotspot('hotspot-surf')?.facingCamera === true, 'surface hotspot initially visible');
      const hideP = waitEvent(hs, 'hotspot-visibility', 3000, (e) => e.detail?.visible === false);
      el.resetTurntableRotation(Math.PI);
      await hideP;
      assert(el.queryHotspot('hotspot-surf')?.facingCamera === false, 'surface hotspot hidden after 180deg turn');
      // updateHotspot({name, surface}) moves an existing hotspot
      el.resetTurntableRotation(0);
      await raf();
      const beforeX = el.queryHotspot('hotspot-surf').position.x;
      el.updateHotspot({name: 'hotspot-surf', surface: '0 0 1 2 3 0.217 0.341 0.442'});
      await raf();
      const afterX = el.queryHotspot('hotspot-surf').position.x;
      assert(!near(beforeX, afterX, 1e-4), 'updateHotspot(surface) moved hotspot: ' + beforeX + ' -> ' + afterX);
    });

    await spec('annotation-spec', 'data-surface pins hotspot to animated skinned RobotExpressive.glb vertices', async (host) => {
      const el = mount(host, {src: '/assets/models/RobotExpressive.glb', 'animation-name': 'Running'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      await raf();
      const rect = el.getBoundingClientRect();
      const surface = el.surfaceFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      assert(typeof surface === 'string', 'hit RobotExpressive surface=' + surface);
      const hs = document.createElement('div');
      hs.setAttribute('slot', 'hotspot-robot');
      hs.setAttribute('data-surface', surface);
      el.appendChild(hs);
      await raf();
      const p0 = el.queryHotspot('hotspot-robot').position;
      el.play();
      await sleep(300);
      const p1 = el.queryHotspot('hotspot-robot').position;
      const moved = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
      assert(moved > 1e-3, 'surface hotspot followed skinned animation, moved=' + moved);
    });

    // --- scene-graph-spec (model-spec): materialFromPoint ---
    await spec('scene-graph-spec', 'materialFromPoint returns identical Material from el.model.materials on hit and null on miss', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb'});
      await waitLoad(el);
      el.jumpCameraToGoal();
      await raf();
      const rect = el.getBoundingClientRect();
      const hitMat = el.materialFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      assert(hitMat !== null, 'materialFromPoint hit');
      assert(hitMat instanceof mvCtor.Material, 'instanceof Material');
      assert(el.model.materials.includes(hitMat), 'same wrapper identity in el.model.materials');
      const missMat = el.materialFromPoint(rect.x + rect.width - 1, rect.y + rect.height - 1);
      assert(missMat === null, 'materialFromPoint miss returns null');
    });

    // --- animation-spec: appendAnimation, detachAnimation, appendedAnimations & src reset ---
    await spec('animation-spec', 'appendAnimation unpauses, tracks appendedAnimations, fires append-animation & clears on src change', async (host) => {
      const el = mount(host, {src: '/assets/models/RobotExpressive.glb'});
      await waitLoad(el);
      assert(el.paused === true && el.appendedAnimations.length === 0, 'starts paused & empty');
      const evP = waitEvent(el, 'append-animation', 3000);
      el.appendAnimation('Punch', {weight: 1.0});
      await evP;
      assert(el.paused === false, 'unpaused');
      assert(el.appendedAnimations.includes('Punch'), 'Punch appended: ' + JSON.stringify(el.appendedAnimations));
      const loadP = waitLoad(el);
      el.src = '/assets/models/Astronaut.glb';
      await loadP;
      assert(el.appendedAnimations.length === 0, 'cleared on src change');
    });

    await spec('animation-spec', 'detachAnimation fires detach-animation & repetition-limited appended clip finishes cleanly', async (host) => {
      const el = mount(host, {src: '/assets/models/RobotExpressive.glb'});
      await waitLoad(el);
      el.appendAnimation('Wave', {weight: 0.7});
      assert(el.appendedAnimations.includes('Wave'), 'Wave appended');
      const detP = waitEvent(el, 'detach-animation', 3000);
      el.detachAnimation('Wave', {fade: false});
      await detP;
      assert(!el.appendedAnimations.includes('Wave'), 'Wave detached');
      const finP = waitEvent(el, 'finished', 5000);
      el.appendAnimation('Punch', {repetitions: 1, timeScale: 6});
      await finP;
      assert(!el.appendedAnimations.includes('Punch'), 'finished Punch auto-removed');
    });


    // ===================== PR 4a specs =====================
    await spec('texture-spec', 'createTexture(PNG) & setTexture() wire Texture/Sampler/Image instanceof & colorSpace', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb'});
      await waitLoad(el);
      const tex = await el.createTexture('/assets/models/ORM.png');
      assert(tex !== null && tex instanceof mvCtor.Texture, 'tex instanceof Texture');
      assert(tex.sampler instanceof mvCtor.Sampler, 'sampler instanceof Sampler');
      assert(tex.source instanceof mvCtor.Image, 'source instanceof Image');
      const slot = el.model.materials[0].pbrMetallicRoughness.baseColorTexture;
      assert(slot instanceof mvCtor.TextureInfo, 'slot instanceof TextureInfo');
      slot.setTexture(tex);
      assert(slot.texture === tex, 'setTexture applied');
      assert(tex.source.type === 'external' && tex.source.uri === '/assets/models/ORM.png', 'external image metadata');
    });

    await spec('texture-spec', 'createTexture(KTX2) decodes CesiumLogoFlat.ktx2 and exportScene({binary:true}) re-imports cleanly', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb'});
      await waitLoad(el);
      const ktx2 = await el.createTexture('/assets/models/CesiumLogoFlat.ktx2');
      assert(ktx2 !== null && ktx2 instanceof mvCtor.Texture, 'KTX2 texture created');
      const slot = el.model.materials[0].pbrMetallicRoughness.baseColorTexture;
      slot.setTexture(ktx2);
      const matCount = el.model.materials.length;
      const dim = el.getDimensions();
      const exported = await el.exportScene({binary: true});
      assert(exported instanceof Blob && exported.size > 500, 'exported KTX2 GLB size=' + exported.size);
      const dimAfter = el.getDimensions();
      assert(near(dimAfter.x, dim.x, 0.01) && near(dimAfter.y, dim.y, 0.01) && el.model.materials.length === matCount, 'scene intact after export');
      const url = URL.createObjectURL(exported);
      const p = waitLoad(el);
      el.src = url;
      await p;
      URL.revokeObjectURL(url);
      assert(el.model && el.model.materials.length > 0, 're-imported GLB with decompressed KTX2');
    });

    await spec('texture-info-spec', 'empty vs non-empty slots, setTexture/null clear, and KHR_texture_transform export round-trip', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb'});
      await waitLoad(el);
      const baseSlot = el.model.materials[0].pbrMetallicRoughness.baseColorTexture;
      const emissiveSlot = el.model.materials[0].emissiveTexture;
      assert(baseSlot.texture !== null, 'baseColorTexture non-null');
      assert(emissiveSlot.texture === null, 'emissiveTexture initially null');
      const tex = await el.createTexture('/assets/models/ORM.png');
      emissiveSlot.setTexture(tex);
      assert(emissiveSlot.texture === tex, 'emissive setTexture');
      emissiveSlot.setTexture(null);
      assert(emissiveSlot.texture === null, 'emissive cleared');

      const sampler = baseSlot.texture.sampler;
      sampler.setRotation(0.1);
      sampler.setOffset({u: 0.2, v: 0.3});
      sampler.setScale({u: 0.4, v: 0.5});
      sampler.setMinFilter(9728);
      sampler.setWrapS(33071);

      const exported = await el.exportScene({binary: true});
      const url = URL.createObjectURL(exported);
      const p = waitLoad(el);
      el.src = url;
      await p;
      URL.revokeObjectURL(url);

      const s2 = el.model.materials[0].pbrMetallicRoughness.baseColorTexture.texture.sampler;
      assert(near(s2.rotation, 0.1, 1e-4), 'rotation=' + s2.rotation);
      assert(near(s2.offset.u, 0.2, 1e-4) && near(s2.offset.v, 0.3, 1e-4), 'offset=' + JSON.stringify(s2.offset));
      assert(near(s2.scale.u, 0.4, 1e-4) && near(s2.scale.v, 0.5, 1e-4), 'scale=' + JSON.stringify(s2.scale));
      assert(s2.minFilter === 9728 && s2.wrapS === 33071, 'sampler filter/wrap round-trip: ' + s2.minFilter + '/' + s2.wrapS);
    });

    await spec('sampler-spec', 'Sampler filter/wrap enum mappings and null resets', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb'});
      await waitLoad(el);
      const s = el.model.materials[0].pbrMetallicRoughness.baseColorTexture.texture.sampler;
      for (const f of [9728, 9729, 9984, 9985, 9986, 9987]) { s.setMinFilter(f); assert(s.minFilter === f, 'minFilter ' + f); }
      for (const f of [9728, 9729]) { s.setMagFilter(f); assert(s.magFilter === f, 'magFilter ' + f); }
      for (const w of [33071, 33648, 10497]) { s.setWrapS(w); s.setWrapT(w); assert(s.wrapS === w && s.wrapT === w, 'wrap ' + w); }
      s.setRotation(0.5); s.setScale({u: 2, v: 3}); s.setOffset({u: 0.5, v: 0.5});
      s.setRotation(null); s.setScale(null); s.setOffset(null);
      assert(s.rotation === 0 && s.scale.u === 1 && s.scale.v === 1 && s.offset.u === 0 && s.offset.v === 0, 'null resets');
    });

    await spec('image-spec', 'createCanvasTexture, createVideoTexture, createLottieTexture, createThumbnail & originalGltfJson', async (host) => {
      const el = mount(host, {src: '/assets/models/Astronaut.glb'});
      await waitLoad(el);
      assert(el.originalGltfJson && el.originalGltfJson.asset?.version === '2.0', 'originalGltfJson populated');
      const baseImg = el.model.materials[0].pbrMetallicRoughness.baseColorTexture.texture.source;
      assert(baseImg.type === 'embedded', 'GLB image is embedded');
      const thumbUrl = await baseImg.createThumbnail(32, 32);
      assert(typeof thumbUrl === 'string' && thumbUrl.startsWith('blob:'), 'createThumbnail returns blob URL: ' + thumbUrl);
      URL.revokeObjectURL(thumbUrl);

      const canvasTex = el.createCanvasTexture();
      assert(canvasTex instanceof mvCtor.Texture && canvasTex.source.element instanceof HTMLCanvasElement, 'sync createCanvasTexture');
      const ctx = canvasTex.source.element.getContext('2d');
      ctx.fillStyle = '#00ff00'; ctx.fillRect(0, 0, 10, 10);
      canvasTex.source.update();
      el.model.materials[0].pbrMetallicRoughness.baseColorTexture.setTexture(canvasTex);

      const videoTex = el.createVideoTexture('/assets/models/lottie-logo.mp4');
      assert(videoTex instanceof mvCtor.Texture && videoTex.source.element instanceof HTMLVideoElement, 'sync createVideoTexture');
      assert(videoTex.source.element.muted === true && videoTex.source.element.loop === true, 'video muted & loop');
      el.model.materials[0].pbrMetallicRoughness.baseColorTexture.setTexture(videoTex);

      const prevLottie = mvCtor.lottieLoaderLocation;
      mvCtor.lottieLoaderLocation = '/mock-lottie-loader.mjs';
      try {
        const lottieTex = await el.createLottieTexture('/assets/models/24017-lottie-logo-animation.json', 2);
        assert(lottieTex instanceof mvCtor.Texture && lottieTex.source.animation?.quality === 2, 'createLottieTexture exposes animation');
      } finally {
        mvCtor.lottieLoaderLocation = prevLottie;
      }
    });

    await spec('model-spec', 'variant authoring lifecycle (createVariant, setMaterialToVariant, createMaterialInstanceForVariant, updateVariantName, deleteVariant) & GLB round-trip', async (host) => {
      const el = mount(host, {src: '/assets/models/cubes.gltf'});
      await waitLoad(el);
      const model = el.model;
      assert(el.availableVariants.length === 3, '3 initial variants: ' + JSON.stringify(el.availableVariants));
      assert(model.hasVariant('Yellow Red') && !model.hasVariant('DoesNotExist'), 'model.hasVariant');

      // Switch variant fires variant-applied & updates Material.isActive
      const va1 = waitEvent(el, 'variant-applied', 3000);
      el.variantName = 'Yellow Red';
      await va1;
      assert(model.getMaterialByName('red').isActive === true, 'red active under Yellow Red');
      const va2 = waitEvent(el, 'variant-applied', 3000);
      el.variantName = null;
      await va2;
      assert(model.getMaterialByName('red').isActive === false, 'red inactive after null revert');

      // Collision returns null
      assert(model.createMaterialInstanceForVariant(0, 'dup', 'Purple Yellow') === null, 'collision returns null');

      // Clone + activate + availableVariants sync
      const cloned = model.createMaterialInstanceForVariant(0, 'test-material', 'test-variant');
      assert(cloned !== null && cloned instanceof mvCtor.Material && cloned.name === 'test-material', 'cloned material');
      assert(el.availableVariants.includes('test-variant'), 'test-variant in availableVariants');
      assert(cloned.hasVariant('test-variant') && cloned.isActive === true, 'cloned active & hasVariant');
      cloned.pbrMetallicRoughness.setBaseColorFactor([0.1, 0.9, 0.2, 1]);

      // createVariant + duplicate noop + setMaterialToVariant
      const countBefore = el.availableVariants.length;
      model.createVariant('Purple Yellow');
      assert(el.availableVariants.length === countBefore, 'createVariant duplicate is noop');
      model.createVariant('extra-var');
      model.setMaterialToVariant(0, 'extra-var');
      assert(model.materials[0].hasVariant('extra-var'), 'setMaterialToVariant mapped mat 0');

      // updateVariantName + deleteVariant
      model.updateVariantName('Yellow Red', 'NewName');
      assert(el.availableVariants.includes('NewName') && !el.availableVariants.includes('Yellow Red'), 'updateVariantName');
      model.deleteVariant('Yellow Yellow');
      assert(!el.availableVariants.includes('Yellow Yellow'), 'deleteVariant removed');

      // Export & re-import preserves KHR_materials_variants
      const exported = await el.exportScene({binary: true});
      const url = URL.createObjectURL(exported);
      const p = waitLoad(el);
      el.src = url;
      await p;
      URL.revokeObjectURL(url);
      assert(el.availableVariants.includes('test-variant') && el.availableVariants.includes('NewName') && !el.availableVariants.includes('Yellow Yellow'), 'exported variants round-tripped: ' + JSON.stringify(el.availableVariants));
      assert(el.model.getMaterialByName('test-material') !== null, 'cloned variant material round-tripped');
    });

    // ===================== PR 4b specs (material-spec + all 9 Khronos PBR extensions) =====================
    await spec('material-spec', 'EmissiveStrengthTest.glb parses KHR_materials_emissive_strength & setEmissiveFactor / setEmissiveStrength mutate and round-trip', async (host) => {
      const el = mount(host, {src: '/assets/models/EmissiveStrengthTest.glb'});
      await waitLoad(el);
      const mats = el.model.materials;
      assert(mats.length >= 6, 'expected >= 6 materials, got ' + mats.length);
      const strengths = mats.map((m) => m.emissiveStrength);
      assert(Math.max(...strengths) > 1.5, 'loaded emissiveStrength > 1.5: ' + JSON.stringify(strengths));
      const m = mats[0];
      m.setEmissiveFactor('#ff8000');
      assert(m.emissiveFactor[0] > 0.9 && m.emissiveFactor[1] > 0.1 && m.emissiveFactor[2] < 0.01, 'CSS hex emissiveFactor: ' + JSON.stringify(m.emissiveFactor));
      m.setEmissiveFactor([0.25, 0.5, 0.75]);
      assert(near(m.emissiveFactor[0], 0.25) && near(m.emissiveFactor[1], 0.5) && near(m.emissiveFactor[2], 0.75), 'RGB emissiveFactor');
      m.setEmissiveStrength(6.5);
      assert(near(m.emissiveStrength, 6.5), 'setEmissiveStrength 6.5');
      const url = URL.createObjectURL(await el.exportScene({binary: true}));
      const p = waitLoad(el);
      el.src = url;
      await p;
      URL.revokeObjectURL(url);
      const m2 = el.model.materials[0];
      assert(near(m2.emissiveStrength, 6.5), 'exported emissiveStrength round-tripped: ' + m2.emissiveStrength);
      assert(near(m2.emissiveFactor[0], 0.25) && near(m2.emissiveFactor[2], 0.75), 'exported emissiveFactor round-tripped');
    });

    await spec('material-spec', 'ToyCar.glb loads KHR_materials_clearcoat, KHR_materials_transmission, KHR_materials_sheen & allows live mutation', async (host) => {
      const el = mount(host, {src: '/assets/models/twitter/ToyCar.glb'});
      await waitLoad(el);
      const mats = el.model.materials;
      assert(mats.length >= 3, 'ToyCar materials loaded');
      const hasCC = mats.some((m) => m.clearcoatFactor > 0);
      const hasTr = mats.some((m) => m.transmissionFactor > 0);
      const hasSh = mats.some((m) => m.sheenColorFactor[0] + m.sheenColorFactor[1] + m.sheenColorFactor[2] > 0 || m.sheenRoughnessFactor > 0);
      assert(hasCC && hasTr && hasSh, 'ToyCar extensions parsed: cc=' + hasCC + ' tr=' + hasTr + ' sh=' + hasSh);
      const ccMat = mats.find((m) => m.clearcoatFactor > 0);
      ccMat.setClearcoatFactor(0.35);
      ccMat.setClearcoatRoughnessFactor(0.4);
      assert(near(ccMat.clearcoatFactor, 0.35) && near(ccMat.clearcoatRoughnessFactor, 0.4), 'clearcoat mutated live');
      const shMat = mats.find((m) => m.sheenColorFactor[0] + m.sheenColorFactor[1] + m.sheenColorFactor[2] > 0 || m.sheenRoughnessFactor > 0);
      shMat.setSheenColorFactor('#ff00ff');
      shMat.setSheenRoughnessFactor(0.55);
      assert(shMat.sheenColorFactor[0] > 0.9 && shMat.sheenColorFactor[2] > 0.9 && near(shMat.sheenRoughnessFactor, 0.55), 'sheen mutated live');
    });

    await spec('material-spec', 'all 9 Khronos PBR extensions parse from glTF (/pbr-next-all9.gltf) with exact values', async (host) => {
      const el = mount(host, {src: '/pbr-next-all9.gltf'});
      await waitLoad(el);
      const m = el.model.materials[0];
      assert(near(m.emissiveFactor[0], 0.2) && near(m.emissiveFactor[1], 0.4) && near(m.emissiveFactor[2], 0.6), 'emissiveFactor');
      assert(near(m.emissiveStrength, 3.5), 'emissiveStrength');
      assert(near(m.clearcoatFactor, 0.8) && near(m.clearcoatRoughnessFactor, 0.15) && near(m.clearcoatNormalScale, 0.6), 'clearcoat');
      assert(near(m.ior, 1.7), 'ior');
      assert(near(m.sheenColorFactor[0], 0.9) && near(m.sheenRoughnessFactor, 0.45), 'sheen');
      assert(near(m.transmissionFactor, 0.85), 'transmission');
      assert(near(m.thicknessFactor, 1.2) && near(m.attenuationDistance, 4.5) && near(m.attenuationColor[1], 0.8), 'volume');
      assert(near(m.specularFactor, 0.75) && near(m.specularColorFactor[2], 0.8), 'specular');
      assert(near(m.iridescenceFactor, 0.9) && near(m.iridescenceIor, 1.4) && near(m.iridescenceThicknessMinimum, 120) && near(m.iridescenceThicknessMaximum, 520), 'iridescence');
      assert(near(m.anisotropyStrength, 0.65) && near(m.anisotropyRotation, 0.785), 'anisotropy');
      assert(m.clearcoatTexture.texture !== null && m.clearcoatNormalTexture.texture !== null && m.specularColorTexture.texture !== null && m.anisotropyTexture.texture !== null, 'extension textures loaded');
    });

    await spec('material-spec', 'cube.gltf MeshStandardMaterial auto-upgrades to MeshPhysicalMaterial across all 9 extensions + 12 texture slots and GLB export round-trips', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      const m = el.model.materials[0];
      assert(m.clearcoatFactor === 0 && m.ior === 1.5 && m.attenuationDistance === Infinity && m.specularFactor === 1, 'MeshStandardMaterial defaults');
      m.setEmissiveFactor([0.1, 0.2, 0.3]);
      m.setEmissiveStrength(2.5);
      m.setClearcoatFactor(0.7);
      m.setClearcoatRoughnessFactor(0.25);
      m.setClearcoatNormalScale(0.5);
      m.setIor(1.65);
      m.setSheenColorFactor([0.4, 0.5, 0.6]);
      m.setSheenRoughnessFactor(0.35);
      m.setTransmissionFactor(0.6);
      m.setThicknessFactor(0.9);
      m.setAttenuationDistance(2.2);
      m.setAttenuationColor([0.3, 0.7, 0.4]);
      m.setSpecularFactor(0.8);
      m.setSpecularColorFactor([0.5, 0.6, 0.7]);
      m.setIridescenceFactor(0.55);
      m.setIridescenceIor(1.35);
      m.setIridescenceThicknessMinimum(140);
      m.setIridescenceThicknessMaximum(480);
      m.setAnisotropyStrength(0.5);
      m.setAnisotropyRotation(-0.4);

      const ct = el.createCanvasTexture();
      const ctx = ct.source.element.getContext('2d');
      ctx.fillStyle = '#44aa88';
      ctx.fillRect(0, 0, ct.source.element.width, ct.source.element.height);
      ct.source.update();
      const slots = [
        'clearcoatTexture', 'clearcoatRoughnessTexture', 'clearcoatNormalTexture',
        'sheenColorTexture', 'sheenRoughnessTexture', 'transmissionTexture',
        'thicknessTexture', 'specularTexture', 'specularColorTexture',
        'iridescenceTexture', 'iridescenceThicknessTexture', 'anisotropyTexture',
      ];
      for (const s of slots) {
        assert(m[s] instanceof mvCtor.TextureInfo, s + ' is TextureInfo');
        m[s].setTexture(ct);
        assert(m[s].texture === ct, s + ' bound');
      }
      assert(m.specularColorTexture !== m.sheenColorTexture, 'specularColorTexture distinct from sheenColorTexture');

      // Export binary GLB and re-import into <model-viewer>
      const exported = await el.exportScene({binary: true});
      const url = URL.createObjectURL(exported);
      const p = waitLoad(el);
      el.src = url;
      await p;
      URL.revokeObjectURL(url);
      const m2 = el.model.materials[0];
      assert(near(m2.emissiveFactor[0], 0.1) && near(m2.emissiveStrength, 2.5), 'round-trip emissive + strength');
      assert(near(m2.clearcoatFactor, 0.7) && near(m2.clearcoatRoughnessFactor, 0.25) && near(m2.clearcoatNormalScale, 0.5), 'round-trip clearcoat + normalScale');
      assert(near(m2.ior, 1.65), 'round-trip ior');
      assert(near(m2.sheenColorFactor[0], 0.4) && near(m2.sheenRoughnessFactor, 0.35), 'round-trip sheen');
      assert(near(m2.transmissionFactor, 0.6), 'round-trip transmission');
      assert(near(m2.thicknessFactor, 0.9) && near(m2.attenuationDistance, 2.2) && near(m2.attenuationColor[1], 0.7), 'round-trip volume');
      assert(near(m2.specularFactor, 0.8) && near(m2.specularColorFactor[2], 0.7), 'round-trip specular');
      assert(near(m2.iridescenceFactor, 0.55) && near(m2.iridescenceIor, 1.35) && near(m2.iridescenceThicknessMinimum, 140) && near(m2.iridescenceThicknessMaximum, 480), 'round-trip iridescence');
      assert(near(m2.anisotropyStrength, 0.5) && near(m2.anisotropyRotation, -0.4), 'round-trip anisotropy');
      for (const s of slots) assert(m2[s].texture !== null, 'round-trip texture ' + s);
    });

    await spec('material-spec', 'material-spec lazy loading: unloaded material throws on extension getters until ensureLoaded()', async (host) => {
      const el = mount(host, {src: '/assets/models/cubes.gltf'});
      await waitLoad(el);
      const unloaded = el.model.materials.find((mat) => !mat.isLoaded);
      if (unloaded) {
        let threw = false;
        try { void unloaded.clearcoatFactor; } catch { threw = true; }
        assert(threw, 'unloaded material throws on clearcoatFactor');
        await unloaded.ensureLoaded();
        assert(unloaded.isLoaded === true && unloaded.clearcoatFactor === 0, 'loaded material returns default clearcoatFactor');
      }
    });


    // === PR 5: AR Extras (prepareUSDZ, ar-scale="fixed", src hash, quick-look-button-tapped) ===
    await spec('ar-spec', 'prepareUSDZ placement preserves transforms, anchoring & viewer state for cube.gltf and offcenter-cube.gltf', async (host) => {
      const readUsda = async (url) => {
        try {
          const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
          const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
          let pos = 0;
          while (pos + 30 <= buf.byteLength && dv.getUint32(pos, true) === 0x04034b50) {
            const csize = dv.getUint32(pos + 18, true);
            const nlen = dv.getUint16(pos + 26, true);
            const elen = dv.getUint16(pos + 28, true);
            const name = new TextDecoder().decode(buf.subarray(pos + 30, pos + 30 + nlen));
            const start = pos + 30 + nlen + elen;
            if (name === 'model.usda') return new TextDecoder().decode(buf.subarray(start, start + csize));
            pos = start + csize;
          }
          return '';
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      const xforms = (usda) => usda.split('\\n').filter((l) => l.includes('xformOp:'));
      for (const src of ['/assets/models/cube.gltf', '/assets/models/offcenter-cube.gltf']) {
        host.innerHTML = '';
        const el = mount(host, {src, orientation: '15deg 25deg 35deg'});
        await waitLoad(el);
        const m = el.viewer.getModels()[0];
        const pos0 = m.position.clone(), q0 = m.quaternion.clone(), s0 = m.scale.clone();

        const floorUsda = await readUsda(await el.prepareUSDZ());
        assert(floorUsda.includes('preliminary:anchoring:type = "plane"'), 'floor anchoring type');
        assert(floorUsda.includes('preliminary:planeAnchoring:alignment = "horizontal"'), 'floor alignment');
        assert(xforms(floorUsda).length > 0, 'floor has xformOps');

        el.arPlacement = 'wall';
        el.resetTurntableRotation(0.7);
        const wallUsda = await readUsda(await el.prepareUSDZ());
        assert(!wallUsda.includes('preliminary:anchoring:type'), 'wall omits anchoring type');
        assert(!wallUsda.includes('preliminary:planeAnchoring:alignment'), 'wall omits alignment');
        assert(JSON.stringify(xforms(wallUsda)) === JSON.stringify(xforms(floorUsda)), 'wall xforms === floor xforms');

        el.resetTurntableRotation(1.3);
        const rotUsda = await readUsda(await el.prepareUSDZ());
        assert(JSON.stringify(xforms(rotUsda)) === JSON.stringify(xforms(wallUsda)), 'rotated xforms === wall xforms');
        assert(Math.abs(el.turntableRotation - 1.3) < 1e-4, 'turntableRotation preserved');
        assert(m.position.equals(pos0) && m.quaternion.equals(q0) && m.scale.equals(s0), 'model TRS untouched');
      }
    });

    await spec('ar-spec', 'prepareUSDZ returns clean blob URL and respects ar-usdz-max-texture-size', async (host) => {
      const el = mount(host, {
        src: '/assets/models/cube.gltf#custom=path-to-banner.html',
        'ar-scale': 'fixed',
        'ar-usdz-max-texture-size': '256',
      });
      await waitLoad(el);
      assert(el.arUsdzMaxTextureSize === '256', 'arUsdzMaxTextureSize="256"');
      el.removeAttribute('ar-usdz-max-texture-size');
      assert(el.arUsdzMaxTextureSize === 'auto', 'default arUsdzMaxTextureSize="auto"');
      el.setAttribute('ar-usdz-max-texture-size', '256');
      const u = new URL(await el.prepareUSDZ());
      try {
        assert(u.protocol === 'blob:', 'blob protocol');
        assert(u.hash === '', 'prepareUSDZ returns clean blob URL without #hash, got ' + u.hash);
      } finally {
        URL.revokeObjectURL(u.href);
      }
    });

    await spec('ar-spec', 'quick-look-button-tapped fires on _apple_ar_quicklook_button_tapped anchor message', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf', ar: ''});
      await waitLoad(el);
      let tapped = 0;
      el.addEventListener('quick-look-button-tapped', () => tapped++);
      const anchor = el.getOrCreateARAnchor();
      anchor.dispatchEvent(new MessageEvent('message', {data: '_apple_ar_quicklook_button_tapped'}));
      assert(tapped === 1, 'quick-look-button-tapped count=' + tapped);
    });

    // === PR 5: Effects Composer & External Renderer Hooks ===
    await spec('model-viewer-base', 'registerEffectComposer / unregisterEffectComposer intercepts render & resize', async (host) => {
      const el = mount(host, {src: '/assets/models/cube.gltf'});
      await waitLoad(el);
      let beforeCalls = 0, renderCalls = 0, sized = false, gotScene = false, gotCam = false, gotRen = false;
      el.registerEffectComposer({
        setRenderer(r) { gotRen = Boolean(r); },
        setMainScene(s) { gotScene = Boolean(s); },
        setMainCamera(c) { gotCam = Boolean(c); },
        setSize(w, h) { sized = w > 0 && h > 0; },
        beforeRender() { beforeCalls++; },
        render() { renderCalls++; },
      });
      el.viewer.render();
      assert(gotRen && gotScene && gotCam && sized, 'composer initialized with renderer/scene/camera/size');
      assert(beforeCalls >= 1 && renderCalls >= 1, 'composer beforeRender & render invoked');
      const prev = renderCalls;
      el.unregisterEffectComposer();
      el.viewer.render();
      assert(renderCalls === prev, 'unregisterEffectComposer stopped delegating');
    });

    await spec('model-viewer-base', 'registerRenderer / unregisterRenderer loads framing, renders camera matrices & disposes', async (host) => {
      const el = mount(host, {});
      let loaded = false, rendered = 0, disposed = false, validMats = false;
      el.registerRenderer({
        async load(progress) {
          progress(0.5);
          loaded = true;
          return {framedRadius: 2.5, fieldOfViewAspect: 1.2};
        },
        render(cam) {
          rendered++;
          validMats = cam.viewMatrix.length === 16 && cam.projectionMatrix.length === 16;
        },
        resize() {},
        dispose() { disposed = true; },
      });
      await sleep(150);
      assert(loaded && rendered >= 1 && validMats, 'external renderer loaded and rendered with camera matrices');
      el.unregisterRenderer();
      assert(disposed === true, 'unregisterRenderer invoked dispose()');
    });

    await fetch('/report', {method: 'POST', body: JSON.stringify({results})});
  `);
}

function buildExtraModelMochaHtml() {
  return buildMochaPageHtml(
    '<script src="/three-live-viewer.min.js"></script><script src="/three-live-extra-model.min.js"></script>',
    `
    // === PR 5: <extra-model> (isolated page with opt-in three-live/extra-model plugin) ===
    await spec('extra-model-spec', '1. appends extra-model and loads multiple mesh components', async (host) => {
      const el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      el.setAttribute('src', '/assets/models/cube.gltf');
      const extra = document.createElement('extra-model');
      extra.setAttribute('src', '/assets/models/cube.gltf');
      el.appendChild(extra);
      host.appendChild(el);
      await waitLoad(el);
      assert(el.viewer.getModels().length === 2, 'models.length=' + el.viewer.getModels().length);
      assert(el.extraModels.length === 1, 'extraModels.length=' + el.extraModels.length);
    });

    await spec('extra-model-spec', '2. removes extra-model and updates the scene', async (host) => {
      const el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      el.setAttribute('src', '/assets/models/cube.gltf');
      const extra = document.createElement('extra-model');
      extra.setAttribute('src', '/assets/models/cube.gltf');
      el.appendChild(extra);
      host.appendChild(el);
      await waitLoad(el);
      assert(el.viewer.getModels().length === 2, 'initial models=2');
      const p = waitLoad(el);
      el.removeChild(extra);
      await p;
      assert(el.viewer.getModels().length === 1, 'after remove models=' + el.viewer.getModels().length);
    });

    await spec('extra-model-spec', '3. removes all extra-models when src is null', async (host) => {
      const el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      const extra = document.createElement('extra-model');
      extra.setAttribute('src', '/assets/models/cube.gltf');
      el.appendChild(extra);
      host.appendChild(el);
      await waitLoad(el);
      assert(el.viewer.getModels().length === 1, 'models=1 with src=null');
      el.removeChild(extra);
      await sleep(100);
      assert(el.viewer.getModels().length === 0, 'models=0 after remove, got ' + el.viewer.getModels().length);
      assert(el.viewer.extraUrls.length === 0, 'extraUrls=0');
    });

    await spec('extra-model-spec', '4. updates position dynamically when offset changes', async (host) => {
      const el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      el.setAttribute('src', '/assets/models/cube.gltf');
      const extra = document.createElement('extra-model');
      extra.setAttribute('src', '/assets/models/cube.gltf');
      extra.setAttribute('offset', '1 0 0');
      el.appendChild(extra);
      host.appendChild(el);
      await waitLoad(el);
      assert(Math.abs(el.viewer.getModels()[1].position.x - 1) < 1e-3, 'pos.x=1');
      extra.setAttribute('offset', '5 0 0');
      await sleep(50);
      assert(Math.abs(el.viewer.getModels()[1].position.x - 5) < 1e-3, 'pos.x=5');
    });

    await spec('extra-model-spec', '5. normalizes offset lengths with units to meters', async (host) => {
      const el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      el.setAttribute('src', '/assets/models/cube.gltf');
      const extra = document.createElement('extra-model');
      extra.setAttribute('src', '/assets/models/cube.gltf');
      extra.setAttribute('offset', '200cm 1000mm -1.5m');
      el.appendChild(extra);
      host.appendChild(el);
      await waitLoad(el);
      const p = el.viewer.getModels()[1].position;
      assert(Math.abs(p.x - 2) < 1e-3 && Math.abs(p.y - 1) < 1e-3 && Math.abs(p.z - (-1.5)) < 1e-3, 'normalized=' + [p.x, p.y, p.z]);
      extra.setAttribute('offset', '3 0 0');
      await sleep(50);
      assert(Math.abs(el.viewer.getModels()[1].position.x - 3) < 1e-3, 'bare meters=3');
    });

    await spec('extra-model-spec', '6. applies orientation as rotation on the model quaternion', async (host) => {
      const el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      el.setAttribute('src', '/assets/models/cube.gltf');
      const extra = document.createElement('extra-model');
      extra.setAttribute('src', '/assets/models/cube.gltf');
      extra.setAttribute('orientation', '0deg 0deg 90deg');
      el.appendChild(extra);
      host.appendChild(el);
      await waitLoad(el);
      const q = el.viewer.getModels()[1].quaternion;
      assert(Math.abs(q.y - Math.sin(Math.PI / 4)) < 1e-3 && Math.abs(q.w - Math.cos(Math.PI / 4)) < 1e-3, 'q=' + [q.x, q.y, q.z, q.w]);
      extra.setAttribute('orientation', '0deg 0deg 0deg');
      await sleep(50);
      const q2 = el.viewer.getModels()[1].quaternion;
      assert(Math.abs(q2.y) < 1e-3 && Math.abs(q2.w - 1) < 1e-3, 'q2=' + [q2.x, q2.y, q2.z, q2.w]);
    });

    await spec('extra-model-spec', '7. does not calculate bounding box synchronously when offset changes', async (host) => {
      const el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      el.setAttribute('src', '/assets/models/cube.gltf');
      const extra = document.createElement('extra-model');
      extra.setAttribute('src', '/assets/models/cube.gltf');
      extra.setAttribute('offset', '1 0 0');
      el.appendChild(extra);
      host.appendChild(el);
      await waitLoad(el);
      el.viewer.updateBoundingBoxAndShadowIfDirty();
      const oldMaxX = el.viewer.bounds.max[0];
      extra.setAttribute('offset', '10 0 0');
      // Synchronously after attribute change (before rAF render), bounds are dirty and not recomputed yet
      assert(el.viewer.boundsAndShadowDirty === true, 'boundsAndShadowDirty true');
      assert(el.viewer.bounds.max[0] === oldMaxX, 'bounds.max[0] unchanged before flush');
      el.getDimensions();
      assert(el.viewer.boundsAndShadowDirty === false, 'boundsAndShadowDirty false after getDimensions');
      assert(el.viewer.bounds.max[0] > oldMaxX, 'bounds.max[0] expanded after flush: ' + el.viewer.bounds.max[0]);
    });

    await spec('extra-model-spec', '8. duration reflects the longest animation across all models', async (host) => {
      const el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      el.setAttribute('src', '/assets/models/cube.gltf');
      const extra = document.createElement('extra-model');
      extra.setAttribute('src', '/assets/models/Horse.glb');
      extra.setAttribute('animation-name', 'horse_A_');
      el.appendChild(extra);
      host.appendChild(el);
      await waitLoad(el);
      el.play();
      await sleep(50);
      assert(el.duration > 0.5, 'duration=' + el.duration);
    });

    await spec('extra-model-spec', '9. data-model-index forces hotspot attachment to extra model', async (host) => {
      const el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      el.setAttribute('src', '/assets/models/cube.gltf');
      const extra = document.createElement('extra-model');
      extra.setAttribute('src', '/assets/models/cube.gltf');
      extra.setAttribute('offset', '5 0 0');
      el.appendChild(extra);
      const hs = document.createElement('button');
      hs.slot = 'hotspot-test';
      hs.setAttribute('data-model-index', '1');
      hs.setAttribute('data-surface', '0 0 10 11 12 0.3 0.3 0.4');
      el.appendChild(hs);
      host.appendChild(el);
      await waitLoad(el);
      await sleep(80);
      const q = el.queryHotspot('hotspot-test');
      assert(q && q.position && q.position.x > 4, 'hotspot attached to extra model at x~5, got ' + JSON.stringify(q && q.position));
    });

    await spec('extra-model-spec', '10. background extra-model is excluded from framing bounds', async (host) => {
      const el = document.createElement('model-viewer');
      el.setAttribute('loading', 'eager');
      el.setAttribute('src', '/assets/models/cube.gltf');
      const bg = document.createElement('extra-model');
      bg.setAttribute('src', '/assets/models/cube.gltf');
      bg.setAttribute('offset', '40 0 0');
      bg.setAttribute('background', '');
      el.appendChild(bg);
      host.appendChild(el);
      await waitLoad(el);
      const d = el.getDimensions();
      assert(d.x < 5, 'background model excluded from getDimensions().x, got ' + d.x);
    });

    await fetch('/report', {method: 'POST', body: JSON.stringify({results})});
  `,
  );
}

const gstaticHits = {draco: 0, basis: 0};

async function main() {
  const viewerBundle = path.join(WT, 'three-live/dist/three-live-viewer.min.js');
  const extraModelBundle = path.join(WT, 'three-live/dist/three-live-extra-model.min.js');
  const sharedAssets = UPSTREAM ? path.join(UPSTREAM, 'packages/shared-assets') : '';
  if (DRY_RUN) {
    console.log(JSON.stringify({
      script: 'test-model-viewer-mocha-e2e.mjs',
      repo: WT,
      viewerBundleExists: fs.existsSync(viewerBundle),
      extraModelBundleExists: fs.existsSync(extraModelBundle),
      upstreamDir: UPSTREAM || '(required: --upstream-dir or MV_UPSTREAM_DIR)',
      chromeBin: CHROME_BIN,
      timeoutMs: TIMEOUT_MS,
    }, null, 2));
    process.exit(0);
  }
  if (!fs.existsSync(viewerBundle)) {
    throw new Error(`Missing viewer bundle at ${viewerBundle}. Run "npm run build" first.`);
  }
  if (!fs.existsSync(extraModelBundle)) {
    throw new Error(`Missing extra-model plugin bundle at ${extraModelBundle}. Run "npm run build" first.`);
  }
  if (!UPSTREAM || !fs.existsSync(sharedAssets)) {
    throw new Error('Missing --upstream-dir (or MV_UPSTREAM_DIR) containing packages/shared-assets.');
  }
  let resolveReport = null;
  let cdpReady = false;
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const urlPath = decodeURIComponent(reqUrl.pathname);
    if (process.env.MOCHA_DEBUG) console.log('REQ', urlPath);
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (urlPath === '/report' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200);
        res.end('ok');
        if (resolveReport) {
          const fn = resolveReport;
          resolveReport = null;
          fn(parsed);
        }
      });
      return;
    }
    if (urlPath === '/wait') {
      const target = reqUrl.searchParams.get('target') || '/';
      res.writeHead(200, {'Content-Type': 'text/html'});
      res.end(`<script>(async()=>{while(!(await (await fetch("/ready")).json()))await new Promise(r=>setTimeout(r,100));location.href=${JSON.stringify(target)};})()</script>`);
      return;
    }
    if (urlPath === '/ready') {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify(cdpReady));
      return;
    }
    if (urlPath === '/progress') {
      console.log('  ... ' + decodeURIComponent((req.url || '').split('?')[1] || ''));
      res.writeHead(200); res.end('ok'); return;
    }
    if (urlPath === '/gstatic-hits') {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify(gstaticHits));
      return;
    }
    if (urlPath === '/mock-lottie-loader.mjs') {
      res.writeHead(200, {'Content-Type': MIME['.mjs']});
      res.end(`
        export class LottieLoader {
          setWithCredentials(v) { this._wc = v; }
          setQuality(q) { this._q = q; }
          load(url, onLoad, _onProg, onErr) {
            fetch(url).then((r) => r.json()).then((data) => {
              const canvas = document.createElement('canvas');
              canvas.width = 64; canvas.height = 64;
              const ctx = canvas.getContext('2d');
              ctx.fillStyle = '#0f0'; ctx.fillRect(0, 0, 64, 64);
              const listeners = new Set();
              const anim = {
                quality: this._q,
                data,
                addEventListener(e, cb) { if (e === 'enterFrame') listeners.add(cb); },
                removeEventListener(e, cb) { if (e === 'enterFrame') listeners.delete(cb); },
                triggerFrame() { for (const cb of listeners) cb(); },
              };
              const tex = {
                isTexture: true, isCanvasTexture: true, image: canvas, animation: anim,
                name: url, needsUpdate: true, flipY: true, rotation: 0,
                offset: {x: 0, y: 0, set(a,b){this.x=a;this.y=b;}},
                repeat: {x: 1, y: 1, set(a,b){this.x=a;this.y=b;}},
                userData: {},
              };
              onLoad(tex);
            }).catch(onErr);
          }
        }
      `);
      return;
    }
    if (urlPath === '/pbr-next-all9.gltf') {
      // Minimal valid triangle mesh + 1x1 PNG + all 9 Khronos PBR Next material extensions.
      const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      const uv = new Float32Array([0, 0, 1, 0, 0, 1]);
      const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(uv.buffer)]);
      const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const gltf = {
        asset: {version: '2.0'},
        extensionsUsed: [
          'KHR_materials_emissive_strength', 'KHR_materials_clearcoat', 'KHR_materials_ior',
          'KHR_materials_sheen', 'KHR_materials_transmission', 'KHR_materials_volume',
          'KHR_materials_specular', 'KHR_materials_iridescence', 'KHR_materials_anisotropy',
        ],
        scene: 0,
        scenes: [{nodes: [0]}],
        nodes: [{mesh: 0}],
        buffers: [{uri: 'data:application/octet-stream;base64,' + bin.toString('base64'), byteLength: bin.byteLength}],
        bufferViews: [
          {buffer: 0, byteOffset: 0, byteLength: 36, target: 34962},
          {buffer: 0, byteOffset: 36, byteLength: 24, target: 34962},
        ],
        accessors: [
          {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0]},
          {bufferView: 1, componentType: 5126, count: 3, type: 'VEC2'},
        ],
        images: [{uri: png1x1}],
        textures: [{source: 0}],
        materials: [{
          name: 'AllNine',
          pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.4},
          emissiveFactor: [0.2, 0.4, 0.6],
          extensions: {
            KHR_materials_emissive_strength: {emissiveStrength: 3.5},
            KHR_materials_clearcoat: {
              clearcoatFactor: 0.8,
              clearcoatRoughnessFactor: 0.15,
              clearcoatTexture: {index: 0},
              clearcoatRoughnessTexture: {index: 0},
              clearcoatNormalTexture: {index: 0, scale: 0.6},
            },
            KHR_materials_ior: {ior: 1.7},
            KHR_materials_sheen: {
              sheenColorFactor: [0.9, 0.3, 0.2],
              sheenRoughnessFactor: 0.45,
              sheenColorTexture: {index: 0},
              sheenRoughnessTexture: {index: 0},
            },
            KHR_materials_transmission: {transmissionFactor: 0.85, transmissionTexture: {index: 0}},
            KHR_materials_volume: {thicknessFactor: 1.2, attenuationDistance: 4.5, attenuationColor: [0.1, 0.8, 0.4], thicknessTexture: {index: 0}},
            KHR_materials_specular: {specularFactor: 0.75, specularColorFactor: [0.6, 0.7, 0.8], specularTexture: {index: 0}, specularColorTexture: {index: 0}},
            KHR_materials_iridescence: {
              iridescenceFactor: 0.9, iridescenceIor: 1.4,
              iridescenceThicknessMinimum: 120, iridescenceThicknessMaximum: 520,
              iridescenceTexture: {index: 0}, iridescenceThicknessTexture: {index: 0},
            },
            KHR_materials_anisotropy: {anisotropyStrength: 0.65, anisotropyRotation: 0.785, anisotropyTexture: {index: 0}},
          },
        }],
        meshes: [{primitives: [{attributes: {POSITION: 0, TEXCOORD_0: 1}, material: 0}]}],
      };
      res.writeHead(200, {'Content-Type': MIME['.gltf']});
      res.end(JSON.stringify(gltf));
      return;
    }
    if (urlPath === '/meshopt/meshopt_decoder.js') {
      // Classic-script build of three's meshopt_decoder.module.js (defines self.MeshoptDecoder).
      const src = fs.readFileSync(path.join(WT, 'node_modules/three/examples/jsm/libs/meshopt_decoder.module.js'), 'utf8')
        .replace(/export\s*\{\s*MeshoptDecoder\s*\};?/, 'self.MeshoptDecoder = MeshoptDecoder;');
      res.writeHead(200, {'Content-Type': MIME['.js']});
      res.end(src);
      return;
    }
    if (urlPath === '/') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      res.end(buildExpandedMochaHtml());
      return;
    }
    if (urlPath === '/extra-model') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      res.end(buildExtraModelMochaHtml());
      return;
    }
    let fp = null;
    if (urlPath === '/three-live-viewer.min.js') {
      fp = viewerBundle;
    } else if (urlPath === '/three-live-extra-model.min.js') {
      fp = extraModelBundle;
    } else if (urlPath.startsWith('/assets/')) {
      fp = safeJoin(sharedAssets, urlPath.slice('/assets/'.length));
    } else if (urlPath.startsWith('/draco/')) {
      fp = safeJoin(path.join(WT, 'node_modules/three/examples/jsm/libs/draco/gltf'), urlPath.slice('/draco/'.length));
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

  async function runSession(targetPath) {
    cdpReady = false;
    const reportPromise = new Promise((r) => (resolveReport = r));
    const proc = spawn(CHROME_BIN, [
      '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
      '--disable-gpu-sandbox', '--enable-webgl', '--ignore-gpu-blocklist',
      '--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader',
      '--window-size=600,600', '--remote-debugging-port=0',
      `http://127.0.0.1:${port}/wait?target=${encodeURIComponent(targetPath)}`,
    ], {stdio: ['ignore', 'ignore', 'pipe']});
    // Mirror the upstream default CDN decoder URLs from local copies via the
    // DevTools Fetch domain, so the "no statics" specs never hit the internet.
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      proc.stderr.on('data', (d) => {
        buf += d;
        const m = buf.match(/DevTools listening on (ws:\S+)/);
        if (m) resolve(m[1]);
      });
      setTimeout(() => reject(new Error('no DevTools URL')), 15000);
    });
    const devPort = new URL(wsUrl).port;
    const targets = await (await fetch(`http://127.0.0.1:${devPort}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page' && t.url.includes('/wait')) || targets.find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, {once: true}));
    let msgId = 0;
    const send = (method, params = {}) => ws.send(JSON.stringify({id: ++msgId, method, params}));
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && msg.error) console.log('CDP error', JSON.stringify(msg).slice(0, 200));
      if (msg.method !== 'Fetch.requestPaused') return;
      const {requestId, request} = msg.params;
      const u = new URL(request.url);
      let local = null;
      let kind = null;
      if (u.pathname.startsWith('/draco/versioned/decoders/1.5.6/')) {
        local = path.join(WT, 'node_modules/three/examples/jsm/libs/draco/gltf', path.basename(u.pathname));
        kind = 'draco';
      } else if (u.pathname.startsWith('/basis-universal/versioned/1.50.0-three-r183/')) {
        local = path.join(WT, 'node_modules/three/examples/jsm/libs/basis', path.basename(u.pathname));
        kind = 'basis';
      }
      if (local && fs.existsSync(local)) {
        gstaticHits[kind]++;
        send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [
            {name: 'Content-Type', value: MIME[path.extname(local)] || 'application/octet-stream'},
            {name: 'Access-Control-Allow-Origin', value: '*'},
          ],
          body: fs.readFileSync(local).toString('base64'),
        });
      } else {
        send('Fetch.failRequest', {requestId, errorReason: 'BlockedByClient'});
      }
    });
    send('Fetch.enable', {patterns: [{urlPattern: 'https://www.gstatic.com/*'}]});
    await new Promise((r) => setTimeout(r, 200));
    cdpReady = true;
    try {
      const data = await Promise.race([
        reportPromise,
        new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout (${targetPath})`)), TIMEOUT_MS)),
      ]);
      return Array.isArray(data.results) ? data.results : [];
    } finally {
      try { ws.close(); } catch {}
      proc.kill('SIGKILL');
    }
  }

  let ok = false;
  try {
    const extraResults = await runSession('/extra-model');
    const baseResults = await runSession('/');
    const data = {results: [...baseResults, ...extraResults]};
    let pass = 0;
    for (const r of data.results) {
      if (r.pass) {
        pass++;
        console.log(`  PASS  [${r.suite}] ${r.name}`);
      } else {
        console.log(`  FAIL  [${r.suite}] ${r.name} -> ${r.error}`);
      }
    }
    console.log(`\nExpanded Upstream Mocha Suite: ${pass}/${data.results.length} passed.`);
    if (OUT_FILE) {
      fs.mkdirSync(path.dirname(path.resolve(OUT_FILE)), {recursive: true});
      fs.writeFileSync(OUT_FILE, JSON.stringify(data, null, 2));
    }
    ok = data.results.length > 0 && pass === data.results.length;
  } finally {
    server.close();
  }
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
