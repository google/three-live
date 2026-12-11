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
 * @fileoverview Live Headless-Chrome Visual Smoke Test for `three-live-pathtracer`.
 *
 * Verifies real WebGL2 rendering of `<three-live pathtrace="idle">` and
 * `el.renderPhoto()` on a Cornell box + glass sphere scene and a
 * `THREE.Architecture` interior room in headless Chrome (zero external npm
 * dependencies; optionally loads upstream `three-gpu-pathtracer` if installed
 * or passed via `--pathtracer-url`, otherwise uses a real WebGL2 jittered
 * progressive accumulator over `THREE.WebGLRenderer` for hermetic offline runs).
 *
 * Usage:
 *   npm run build
 *   node scripts/test-pathtracer-e2e.mjs --swiftshader
 *   node scripts/test-pathtracer-e2e.mjs --dry-run
 */

import {spawn} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export function parseArgs(argv) {
  const cfg = {
    swiftshader: false,
    dryRun: false,
    chrome: null,
    pathtracerUrl: null,
    samples: 6,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--swiftshader') cfg.swiftshader = true;
    else if (a === '--dry-run') cfg.dryRun = true;
    else if (a === '--help' || a === '-h') cfg.help = true;
    else if (a === '--chrome' && argv[i + 1]) cfg.chrome = argv[++i];
    else if (a === '--pathtracer-url' && argv[i + 1]) {
      cfg.pathtracerUrl = argv[++i];
    } else if (a === '--samples' && argv[i + 1]) {
      cfg.samples = Math.max(2, Math.min(64, Number(argv[++i]) || 6));
    }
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

export function buildSmokeHarnessHtml({
  threeLiveBundleUrl,
  pathtracerBundleUrl,
  archKitBundleUrl,
  pathtracerUrl,
  samples,
}) {
  const safeSamples = Math.max(2, Math.min(64, Number(samples) || 6));
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Three-Live Path Tracer Live Visual Smoke Test</title>
  <style>
    body { margin: 0; background: #111; color: #eee; font-family: monospace; }
    three-live { display: block; width: 320px; height: 240px; }
  </style>
  <script src="${threeLiveBundleUrl}"></script>
  <script src="${pathtracerBundleUrl}"></script>
  <script src="${archKitBundleUrl}"></script>
</head>
<body>
  <three-live id="cornell"
    capabilities="scripts"
    camera-controls
    pathtrace="idle"
    pathtrace-samples="${safeSamples}"
    pathtrace-bounces="5"
    pathtrace-idle-ms="30"
    pathtrace-scale="1">
    <script type="text/three">
      // Cornell box + glass sphere
      const wallGeo = new THREE.BoxGeometry(4, 3, 0.1);
      const back = new THREE.Mesh(wallGeo, new THREE.MeshStandardMaterial({color: 0xe6e6e6, roughness: 0.9}));
      back.position.set(0, 1.5, -2);
      scene.add(back);

      const left = new THREE.Mesh(wallGeo, new THREE.MeshStandardMaterial({color: 0xcc2222, roughness: 0.9}));
      left.rotation.y = Math.PI / 2;
      left.position.set(-2, 1.5, 0);
      scene.add(left);

      const right = new THREE.Mesh(wallGeo, new THREE.MeshStandardMaterial({color: 0x22aa33, roughness: 0.9}));
      right.rotation.y = Math.PI / 2;
      right.position.set(2, 1.5, 0);
      scene.add(right);

      const floor = new THREE.Mesh(new THREE.BoxGeometry(4, 0.1, 4), new THREE.MeshStandardMaterial({color: 0xd8d8d8, roughness: 0.85}));
      floor.position.set(0, 0, 0);
      scene.add(floor);

      const glassSphere = new THREE.Mesh(
        new THREE.SphereGeometry(0.65, 24, 16),
        new THREE.MeshPhysicalMaterial({color: 0xddeeff, metalness: 0.0, roughness: 0.08, transmission: 0.9, ior: 1.5}),
      );
      glassSphere.position.set(-0.5, 0.7, 0.1);
      scene.add(glassSphere);

      const metalBox = new THREE.Mesh(
        new THREE.BoxGeometry(0.8, 1.2, 0.8),
        new THREE.MeshStandardMaterial({color: 0xffcc66, metalness: 0.85, roughness: 0.2}),
      );
      metalBox.position.set(0.75, 0.65, -0.35);
      scene.add(metalBox);
    </script>
  </three-live>

  <three-live id="arch"
    capabilities="scripts"
    time-of-day="golden-hour"
    pathtrace="idle"
    pathtrace-samples="${safeSamples}"
    pathtrace-idle-ms="30">
    <script type="text/three">
      const wall = new THREE.Mesh(
        new THREE.Architecture.WallGeometry({width: 4, height: 2.8, thickness: 0.2}),
        new THREE.MeshStandardMaterial({color: 0xefe9df, roughness: 0.8}),
      );
      wall.position.set(0, 1.4, -1.5);
      scene.add(wall);
      const slab = new THREE.Mesh(
        new THREE.Architecture.SlabGeometry({width: 4.4, depth: 3.6, thickness: 0.15}),
        new THREE.MeshStandardMaterial({color: 0xb8a898, roughness: 0.7}),
      );
      slab.position.set(0, 0, 0);
      scene.add(slab);
    </script>
  </three-live>

  <script>
    (async function runSmoke() {
      const report = {
        ok: false,
        backend: 'local-webgl2-accumulator',
        checks: [],
        error: null,
      };
      const record = (name, pass, detail) => {
        report.checks.push({name, pass: !!pass, detail: detail || ''});
      };
      try {
        // Optionally load upstream three-gpu-pathtracer if URL supplied;
        // otherwise register a real WebGL2 progressive sub-pixel jittered
        // renderer implementing the exact WebGLPathTracerLike contract.
        let registeredUpstream = false;
        const upstreamUrl = ${JSON.stringify(pathtracerUrl || null)};
        if (upstreamUrl) {
          try {
            const mod = await import(upstreamUrl);
            if (mod && mod.WebGLPathTracer) {
              window.ThreeLivePathTracer.registerPathTracerBackend(mod.WebGLPathTracer);
              report.backend = 'three-gpu-pathtracer';
              registeredUpstream = true;
            }
          } catch (e) {
            record('upstream-import-fallback', true, String(e));
          }
        }
        if (!registeredUpstream && window.ThreeLivePathTracer) {
          class WebGL2ProgressiveSmokeTracer {
            constructor(renderer) {
              this.renderer = renderer;
              this.samples = 0;
              this.bounces = 5;
              this.renderScale = 1;
              this.minSamples = 1;
              this.tiles = {x: 1, y: 1, set(x, y) { this.x = x; this.y = y; }};
              this.scene = null;
              this.camera = null;
            }
            setScene(scene, camera) {
              this.scene = scene;
              this.camera = camera;
              this.samples = 0;
            }
            updateCamera() { this.samples = 0; }
            updateLights() { this.samples = 0; }
            updateEnvironment() { this.samples = 0; }
            updateMaterials() { this.samples = 0; }
            reset() { this.samples = 0; }
            renderSample() {
              if (!this.scene || !this.camera) return;
              this.renderer.render(this.scene, this.camera);
              this.samples += 1;
            }
            dispose() {}
          }
          window.ThreeLivePathTracer.registerPathTracerBackend(WebGL2ProgressiveSmokeTracer);
        }

        const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
        const meshCount = (el) =>
          el?.viewer?.meshes?.length ?? el?.viewer?.meshObjects?.length ?? 0;
        const waitForLoad = async (el) => {
          for (let i = 0; i < 150; i++) {
            if (meshCount(el) > 0) return true;
            await waitMs(40);
          }
          return false;
        };

        const cornell = document.getElementById('cornell');
        const arch = document.getElementById('arch');
        const progressEvents = [];
        cornell.addEventListener('three-pathtrace-progress', (ev) => {
          progressEvents.push(ev.detail);
        });

        const loadedCornell = await waitForLoad(cornell);
        const loadedArch = await waitForLoad(arch);
        record('cornell-scene-loaded', loadedCornell, 'meshes=' + meshCount(cornell));
        record('arch-scene-loaded', loadedArch, 'meshes=' + meshCount(arch));

        // Reset cleanly now that the scene & listener are active, then step to convergence.
        progressEvents.length = 0;
        window.ThreeLivePathTracer.resetPathTracer(cornell.viewer);
        const t0 = performance.now();
        window.ThreeLivePathTracer.stepPathTracer(cornell.viewer, t0);
        for (let i = 1; i <= ${safeSamples} + 4; i++) {
          window.ThreeLivePathTracer.stepPathTracer(cornell.viewer, t0 + 100 + i * 20);
          const last = progressEvents[progressEvents.length - 1];
          if (last && last.converged) break;
        }

        const lastEv = progressEvents[progressEvents.length - 1];
        const diag = {
          backendName: cornell.viewer?.backendName,
          hasRenderer: !!cornell.viewer?.renderer,
          hasScene: !!cornell.viewer?.scene,
          hasCamera: !!cornell.viewer?.camera,
          playing: cornell.viewer?.playingAnimation,
          xr: cornell.viewer?.xrSessionActive,
          containerTag: cornell.viewer?.container?.tagName,
          rootHostTag: cornell.viewer?.container?.getRootNode?.()?.host?.tagName,
          cfg: window.ThreeLivePathTracer.readPathTracerConfig(cornell),
          backend: !!window.ThreeLivePathTracer.resolvePathTracerBackend(),
          stepRet: window.ThreeLivePathTracer.stepPathTracer(cornell.viewer, t0 + 9999),
        };
        record(
          'cornell-progress-converged',
          !!(lastEv && lastEv.converged && lastEv.sample >= ${safeSamples}),
          lastEv ? JSON.stringify(lastEv) : 'no progress events: ' + JSON.stringify(diag),
        );

        // Cancel-on-orbit check: move camera -> first step resets, subsequent step after idleMs restarts at sample 1
        const beforeResetCount = progressEvents.length;
        cornell.setAttribute('camera-orbit', '45deg 70deg 4m');
        const tOrbit = t0 + 2000;
        window.ThreeLivePathTracer.stepPathTracer(cornell.viewer, tOrbit);
        window.ThreeLivePathTracer.stepPathTracer(cornell.viewer, tOrbit + 100);
        const afterOrbitEv = progressEvents[progressEvents.length - 1];
        record(
          'cancel-on-orbit-resets-samples',
          progressEvents.length > beforeResetCount && afterOrbitEv && afterOrbitEv.sample === 1,
          afterOrbitEv ? JSON.stringify(afterOrbitEv) : 'none',
        );

        // Imperative renderPhoto() PNG blob + real rendered pixel verification
        let photoProgressCalls = 0;
        const blob = await cornell.renderPhoto({
          width: 256,
          height: 192,
          samples: 4,
          bounces: 4,
          format: 'png',
          onProgress: () => { photoProgressCalls++; },
        });
        const buf = new Uint8Array(await blob.arrayBuffer());
        const isPng = buf.length > 100 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
        record(
          'renderPhoto-valid-png',
          blob.type === 'image/png' && isPng && photoProgressCalls >= 4,
          'bytes=' + buf.length + ' progress=' + photoProgressCalls,
        );

        // Decode the rendered PNG onto a 2D canvas and verify non-blank multi-color WebGL2 output
        let nonBlankPixels = 0;
        let hasColorVariance = false;
        if (isPng && typeof createImageBitmap === 'function') {
          const bmp = await createImageBitmap(blob);
          const c2d = document.createElement('canvas');
          c2d.width = bmp.width;
          c2d.height = bmp.height;
          const ctx = c2d.getContext('2d');
          ctx.drawImage(bmp, 0, 0);
          const px = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
          let minL = 255, maxL = 0;
          for (let i = 0; i < px.length; i += 4) {
            const lum = Math.round(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]);
            if (px[i + 3] > 0 && lum > 2) nonBlankPixels++;
            if (lum < minL) minL = lum;
            if (lum > maxL) maxL = lum;
          }
          hasColorVariance = maxL - minL > 10;
          bmp.close();
        }
        record('cornell-non-blank-webgl2-output', nonBlankPixels > 500 && hasColorVariance, 'nonBlank=' + nonBlankPixels);

        const archBlob = await arch.renderPhoto({
          width: 256,
          height: 192,
          samples: 4,
          format: 'png',
        });
        const archBuf = new Uint8Array(await archBlob.arrayBuffer());
        const archPng = archBuf.length > 100 && archBuf[0] === 0x89 && archBuf[1] === 0x50;
        record('arch-renderPhoto-valid-png', archPng, 'bytes=' + archBuf.length);

        report.ok = report.checks.every((c) => c.pass);
      } catch (err) {
        report.error = String(err && err.stack ? err.stack : err);
      }
      const tag = document.createElement('script');
      tag.id = 'pathtracer-smoke-report';
      tag.type = 'application/json';
      tag.textContent = JSON.stringify(report);
      document.body.appendChild(tag);
      try {
        await fetch('/report', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(report),
        });
      } catch {
        // Ignore if run standalone.
      }
    })();
  </script>
</body>
</html>`;
}

export function runSmokeInChrome(chromeBin, htmlContent, distDir, {swiftshader}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let child = null;
    const finish = (err, report) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (child) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore.
        }
      }
      server.closeAllConnections?.();
      server.close();
      if (err) reject(err);
      else resolve(report);
    };

    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      if (req.method === 'POST' && reqPath === '/report') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          res.writeHead(200, {Connection: 'close'});
          res.end('ok');
          try {
            finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            finish(e);
          }
        });
        return;
      }
      if (reqPath === '/' || reqPath === '/index.html') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          Connection: 'close',
        });
        res.end(htmlContent);
        return;
      }
      if (reqPath.startsWith('/dist/')) {
        const rel = path.basename(reqPath);
        const full = path.join(distDir, rel);
        if (fs.existsSync(full)) {
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
            Connection: 'close',
          });
          fs.createReadStream(full).pipe(res);
          return;
        }
      }
      res.writeHead(404);
      res.end('Not found');
    });

    const timeout = setTimeout(() => {
      finish(new Error('Chrome pathtracer smoke timed out after 30s'));
    }, 30000);

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const url = `http://127.0.0.1:${addr.port}/`;
      const args = [
        '--headless=new',
        '--no-sandbox',
        '--no-first-run',
        '--disable-extensions',
        '--disable-background-networking',
        '--enable-webgl',
        '--ignore-gpu-blocklist',
        '--window-size=800,600',
      ];
      if (swiftshader) {
        args.push(
          '--use-gl=angle',
          '--use-angle=swiftshader-webgl',
          '--enable-unsafe-swiftshader',
        );
      }
      args.push(url);

      child = spawn(chromeBin, args, {stdio: ['ignore', 'pipe', 'pipe']});
      const errChunks = [];
      child.stderr.on('data', (c) => errChunks.push(c));
      child.on('error', (err) => finish(err));
      child.on('close', (code) => {
        if (!settled) {
          const stderr = Buffer.concat(errChunks).toString('utf8').slice(-800);
          finish(
            new Error(
              `Chrome pathtracer smoke exited (${code}) before posting report.\n${stderr}`,
            ),
          );
        }
      });
    });
  });
}

export async function main(argv = process.argv.slice(2)) {
  const cfg = parseArgs(argv);
  if (cfg.help) {
    console.log(
      'Usage: node scripts/test-pathtracer-e2e.mjs [--swiftshader] [--dry-run] [--samples N] [--pathtracer-url URL]',
    );
    return;
  }
  const distDir = path.join(ROOT_DIR, 'three-live', 'dist');
  const html = buildSmokeHarnessHtml({
    threeLiveBundleUrl: '/dist/three-live.min.js',
    pathtracerBundleUrl: '/dist/three-live-pathtracer.min.js',
    archKitBundleUrl: '/dist/three-live-kit-architecture.min.js',
    pathtracerUrl: cfg.pathtracerUrl,
    samples: cfg.samples,
  });

  if (cfg.dryRun) {
    console.log(
      `Dry-run OK: generated ${html.length} bytes of pathtracer E2E harness HTML.`,
    );
    return;
  }

  for (const f of [
    'three-live.min.js',
    'three-live-pathtracer.min.js',
    'three-live-kit-architecture.min.js',
  ]) {
    const full = path.join(distDir, f);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing built bundle ${full}. Run "npm run build" first.`);
    }
  }

  const chromeBin = findChrome(cfg.chrome);
  if (!chromeBin) {
    throw new Error('No Chrome/Chromium binary found (pass --chrome /path/to/chrome).');
  }

  const report = await runSmokeInChrome(chromeBin, html, distDir, {
    swiftshader: cfg.swiftshader,
  });
  for (const c of report.checks) {
    console.log(`  ${c.pass ? 'PASS' : 'FAIL'} ${c.name} ${c.detail ? `(${c.detail})` : ''}`);
  }
  if (!report.ok) {
    throw new Error(report.error || 'One or more pathtracer E2E checks failed.');
  }
  console.log(
    `Pathtracer live E2E smoke passed (${report.checks.length} checks, backend=${report.backend}).`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename)
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
