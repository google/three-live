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
 * @fileoverview Live Headless-Chrome Shadow DOM & Hostile-CSS E2E Smoke Test.
 *
 * Verifies in real Chromium that `<three-live>` (and `<model-viewer>` via
 * `defineModelViewer()`) isolate their internal `<canvas>`, default AR button,
 * poster, and `uiRoot` overlays from aggressive Shopify/WordPress/CMS global
 * CSS resets while supporting `<slot>` projection, dynamic `slot="hotspot-*"`,
 * hidden `slot="spatial"`, and `::part(...)` styling without `!important`.
 *
 * Usage:
 *   npm run build
 *   node scripts/test-shadow-dom-e2e.mjs --swiftshader
 */

import {spawn} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function findChrome(explicitPath) {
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

function buildHtml({bundleUrl}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Three-Live Shadow DOM Hostile-CSS E2E</title>
  <style>
    /* Hostile CMS / Shopify / Tailwind-style global CSS resets */
    * {
      margin: 24px !important;
      padding: 18px !important;
      border: 8px solid rgb(255, 0, 0) !important;
      box-sizing: content-box !important;
    }
    canvas {
      width: 40px !important;
      height: 40px !important;
      display: none !important;
      background: magenta !important;
    }
    button {
      display: none !important;
      background: yellow !important;
    }
    img {
      width: 10px !important;
      height: 10px !important;
      opacity: 0.1 !important;
    }

    /* Author-level host sizing + ::part() styling (NO !important!) */
    three-live, model-viewer {
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      box-sizing: border-box !important;
      width: 400px;
      height: 300px;
      --poster-color: rgb(34, 51, 68);
    }
    three-live::part(default-ar-button),
    model-viewer::part(default-ar-button) {
      background-color: rgb(17, 34, 51);
      border-radius: 6px;
    }
    button[slot^="hotspot-"] {
      display: inline-block !important;
      margin: 0 !important;
      padding: 4px 8px !important;
      border: 0 !important;
      background: #0ea5e9 !important;
      color: #fff;
    }
  </style>
  <script src="${bundleUrl}"></script>
</head>
<body>
  <three-live id="host" capabilities="scripts" camera-controls ar>
    <script type="text/three">
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(1.2, 1.2, 1.2),
        new THREE.MeshStandardMaterial({color: 0x38bdf8, roughness: 0.35, metalness: 0.2})
      );
      scene.add(box);
      const light = new THREE.DirectionalLight(0xffffff, 2.2);
      light.position.set(2, 4, 3);
      scene.add(light);
      scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    </script>
    <button id="hs1" slot="hotspot-1" data-position="0 0.6 0">Top</button>
    <div id="spatial-card" slot="spatial">Offscreen Spatial UI</div>
  </three-live>

  <script>
    async function run() {
      const checks = [];
      const check = (name, ok, detail = '') => checks.push({name, ok: Boolean(ok), detail});

      try {
        // Force AR supported so default AR button is visible in headless Linux
        ThreeLive.ThreeLiveElement.registerAR({
          isSupported: () => true,
          activateAR: async () => ({success: true, mode: 'webxr'}),
        });

        const host = document.getElementById('host');
        await host.whenReady(8000);
        host.stepFrame(1 / 60);
        host.updateARButtonVisibility();

        // 1. Open ShadowRoot & canvas encapsulation
        check('open-shadow-root', host.shadowRoot && host.shadowRoot.mode === 'open');
        check('canvas-in-shadow', host.canvas && host.shadowRoot.contains(host.canvas) && host.querySelector('canvas') === null);

        // 2. Hostile global CSS does not affect Shadow DOM canvas
        const canvasRect = host.canvas.getBoundingClientRect();
        const canvasStyle = getComputedStyle(host.canvas);
        check(
          'canvas-immune-to-hostile-css',
          Math.round(canvasRect.width) === 400 &&
            Math.round(canvasRect.height) === 300 &&
            canvasStyle.display === 'block' &&
            canvasStyle.marginTop === '0px' &&
            canvasStyle.paddingTop === '0px' &&
            canvasStyle.borderTopWidth === '0px',
          JSON.stringify({
            w: canvasRect.width,
            h: canvasRect.height,
            display: canvasStyle.display,
            margin: canvasStyle.marginTop,
            padding: canvasStyle.paddingTop,
            border: canvasStyle.borderTopWidth,
          }),
        );

        // 3. Default AR button visible despite global button{display:none!important}
        //    AND ::part(default-ar-button) overrides cleanly without !important
        const arBtn = host.shadowRoot.querySelector('[part="default-ar-button"]');
        const arStyle = arBtn ? getComputedStyle(arBtn) : null;
        check(
          'ar-button-isolated-and-part-styled',
          Boolean(arStyle) &&
            arStyle.display === 'flex' &&
            arStyle.backgroundColor === 'rgb(17, 34, 51)' &&
            arStyle.borderTopLeftRadius === '6px' &&
            arStyle.marginTop === '0px',
          arStyle
            ? JSON.stringify({
                display: arStyle.display,
                bg: arStyle.backgroundColor,
                radius: arStyle.borderTopLeftRadius,
                margin: arStyle.marginTop,
              })
            : 'missing',
        );

        // 4. --poster-color CSS custom property applies to :host
        const hostStyle = getComputedStyle(host);
        check(
          'poster-color-css-var',
          hostStyle.backgroundColor === 'rgb(34, 51, 68)',
          hostStyle.backgroundColor,
        );

        // 5. Hotspot dynamic slot projection & 2D positioning
        const hs1 = document.getElementById('hs1');
        host.updateHotspots();
        check(
          'hotspot-1-projected',
          hs1.assignedSlot &&
            hs1.assignedSlot.name === 'hotspot-1' &&
            hs1.hasAttribute('data-visible') &&
            hs1.style.transform.includes('translate3d('),
          JSON.stringify({
            slot: hs1.assignedSlot?.name,
            visible: hs1.hasAttribute('data-visible'),
            transform: hs1.style.transform,
          }),
        );

        // 6. Dynamic hotspot add/remove via MutationObserver
        const hs2 = document.createElement('button');
        hs2.setAttribute('slot', 'hotspot-2');
        hs2.setAttribute('data-position', '0.5 0 0');
        hs2.textContent = 'Side';
        host.appendChild(hs2);
        await new Promise((r) => setTimeout(r, 30));
        const hasSlot2AfterAdd = Boolean(host.shadowRoot.querySelector('slot[name="hotspot-2"]'));
        const hs2Assigned = hs2.assignedSlot && hs2.assignedSlot.name === 'hotspot-2';
        hs2.remove();
        await new Promise((r) => setTimeout(r, 30));
        const hasSlot2AfterRemove = Boolean(host.shadowRoot.querySelector('slot[name="hotspot-2"]'));
        check(
          'hotspot-dynamic-slot-lifecycle',
          hasSlot2AfterAdd && hs2Assigned && !hasSlot2AfterRemove,
          JSON.stringify({hasSlot2AfterAdd, hs2Assigned, hasSlot2AfterRemove}),
        );

        // 7. Spatial slot is hidden (zero layout box)
        const spatialEl = document.getElementById('spatial-card');
        const spatialRect = spatialEl.getBoundingClientRect();
        check(
          'spatial-slot-hidden',
          spatialEl.assignedSlot &&
            spatialEl.assignedSlot.name === 'spatial' &&
            spatialRect.width === 0 &&
            spatialRect.height === 0,
          JSON.stringify({
            slot: spatialEl.assignedSlot?.name,
            w: spatialRect.width,
            h: spatialRect.height,
          }),
        );

        // 8. Toast mounts inside el.uiRoot without hostile CSS bleed
        host.showToast('Isolated toast');
        const toast = host.uiRoot.querySelector('.three-live-toast');
        const toastStyle = toast ? getComputedStyle(toast) : null;
        check(
          'toast-in-ui-root-isolated',
          Boolean(toast) &&
            host.shadowRoot.contains(toast) &&
            toast.getAttribute('part') === 'toast' &&
            toastStyle.borderTopColor !== 'rgb(255, 0, 0)',
          toastStyle ? toastStyle.borderTopColor : 'missing',
        );

        // 9. Real WebGL pixels rendered in Shadow DOM canvas
        const dataUrl = host.toDataURL('image/png');
        check(
          'webgl-pixels-captured',
          typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,') && dataUrl.length > 1000,
          'len=' + (dataUrl ? dataUrl.length : 0),
        );

        // 10. defineModelViewer() drop-in alias inherits Shadow DOM + ::part()
        ThreeLive.defineModelViewer();
        const mv = document.createElement('model-viewer');
        mv.setAttribute('ar', '');
        document.body.appendChild(mv);
        mv.updateARButtonVisibility();
        const mvAr = mv.shadowRoot && mv.shadowRoot.querySelector('[part="default-ar-button"]');
        const mvArStyle = mvAr ? getComputedStyle(mvAr) : null;
        check(
          'model-viewer-alias-shadow-dom',
          Boolean(mv.shadowRoot) &&
            Boolean(mv.canvas) &&
            mv.shadowRoot.contains(mv.canvas) &&
            Boolean(mvArStyle) &&
            mvArStyle.backgroundColor === 'rgb(17, 34, 51)',
          mvArStyle ? mvArStyle.backgroundColor : 'missing',
        );
      } catch (err) {
        checks.push({name: 'uncaught-error', ok: false, detail: String(err && err.stack || err)});
      }

      await fetch('/report', {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({checks}),
      });
    }
    window.addEventListener('load', run);
  </script>
</body>
</html>`;
}

async function main() {
  const swiftshader = process.argv.includes('--swiftshader');
  const chromeBin = findChrome();
  if (!chromeBin) {
    console.error('No Chrome/Chromium binary found.');
    process.exit(1);
  }
  const bundlePath = path.join(ROOT_DIR, 'three-live', 'dist', 'three-live.min.js');
  if (!fs.existsSync(bundlePath)) {
    console.error(`Missing bundle: ${bundlePath}. Run "npm run build" first.`);
    process.exit(1);
  }
  const bundleBytes = fs.readFileSync(bundlePath);

  let resolveReport;
  const reportPromise = new Promise((r) => {
    resolveReport = r;
  });

  const server = http.createServer((req, res) => {
    if (req.url === '/three-live.min.js') {
      res.writeHead(200, {'content-type': 'application/javascript; charset=utf-8'});
      res.end(bundleBytes);
      return;
    }
    if (req.url === '/report' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        res.writeHead(200, {'content-type': 'text/plain'});
        res.end('ok');
        try {
          resolveReport(JSON.parse(body));
        } catch (err) {
          resolveReport({checks: [{name: 'invalid-json', ok: false, detail: String(err)}]});
        }
      });
      return;
    }
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
    res.end(buildHtml({bundleUrl: '/three-live.min.js'}));
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const {port} = server.address();
  const url = `http://127.0.0.1:${port}/`;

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
    chromeArgs.push(
      '--use-gl=angle',
      '--use-angle=swiftshader-webgl',
      '--enable-unsafe-swiftshader',
    );
  }
  chromeArgs.push(url);

  const proc = spawn(chromeBin, chromeArgs, {stdio: ['ignore', 'pipe', 'pipe']});
  let stderr = '';
  proc.stderr.on('data', (d) => (stderr += d.toString()));

  const timeout = setTimeout(() => {
    proc.kill('SIGKILL');
    resolveReport({
      checks: [{name: 'timeout', ok: false, detail: stderr.slice(-1000)}],
    });
  }, 25000);

  const report = await reportPromise;
  clearTimeout(timeout);
  proc.kill('SIGTERM');
  server.closeAllConnections?.();
  server.close();

  let failed = 0;
  for (const c of report.checks || []) {
    const icon = c.ok ? '✅' : '❌';
    console.log(`  ${icon} ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
    if (!c.ok) failed++;
  }
  console.log(
    `\nShadow DOM Hostile-CSS E2E: ${(report.checks || []).length - failed} passed, ${failed} failed`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
