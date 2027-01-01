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

import * as fs from 'fs';
import {createRequire} from 'module';
import * as os from 'os';
import * as path from 'path';
import {pathToFileURL} from 'url';
import * as zlib from 'zlib';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
    console.log(`   ✅ [PASS] ${msg}`);
  } else {
    failed++;
    console.error(`   ❌ [FAIL] ${msg}`);
  }
}

function findRepoRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'three-live', 'package.json'))
    ) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  return process.cwd();
}

async function main(): Promise<void> {
  console.log(
    '=== Testing Bundler-Friendly (three-external) ESM Entry & ModelViewerElement Types ===',
  );

  const root = findRepoRoot();
  const bundlerEntry = path.join(
    root,
    'three-live',
    'dist',
    'three-live-viewer.bundler.mjs',
  );
  const bundlerDts = path.join(
    root,
    'three-live',
    'dist',
    'three-live-viewer.bundler.d.mts',
  );
  const rootDts = path.join(root, 'three-live.d.ts');

  // 1. Artifact existence, size, external imports & hygiene checks
  assert(
    fs.existsSync(bundlerEntry),
    'three-live/dist/three-live-viewer.bundler.mjs exists after build',
  );
  assert(
    fs.existsSync(bundlerDts),
    'three-live/dist/three-live-viewer.bundler.d.mts exists after build',
  );

  const code = fs.readFileSync(bundlerEntry, 'utf8');
  const gzKb =
    zlib.gzipSync(Buffer.from(code, 'utf8'), {level: 9}).length / 1024;
  console.log(
    `   ℹ️  three-live-viewer.bundler.mjs: ${(code.length / 1024).toFixed(1)} KB raw, ${gzKb.toFixed(1)} KB gz`,
  );

  // scripts/build.js applies AST-verified private mangling (when typescript +
  // three are present) and re-minifies with terser when installed (skipped
  // with a warning otherwise, e.g. in mirrors without devDependencies).
  const reqRoot = createRequire(path.join(root, 'package.json'));
  let hasTerser = false;
  try {
    reqRoot.resolve('terser');
    hasTerser = process.env.THREE_LIVE_NO_TERSER !== '1';
  } catch {
    hasTerser = false;
  }
  let hasPrivMangle = false;
  try {
    reqRoot.resolve('typescript');
    const {hasThreeJsFiles} = reqRoot(
      path.join(root, 'scripts', 'mangle-privates.js'),
    );
    hasPrivMangle =
      process.env.THREE_LIVE_NO_MANGLE_PRIVATES !== '1' &&
      hasThreeJsFiles(root);
  } catch {
    hasPrivMangle = false;
  }
  // Ratcheted with `three-live-viewer.min.js` after Viewer Slim Tier 3 (118.2 KB gz),
  // + ~0.8 KB gz for Orbit keyboard pan/dolly (WASD+Q/E), modifier guard, & focus routing (119.8 KB gz),
  // + ~1.5 KB gz for self-contained `scenes[0].extras.threeLive` defaults & sanitizer (121.3 KB gz),
  // + ~0.7 KB gz for tight light-space directional shadow AABB fitting & hardware slope bias (123.2 KB gz).
  const bundlerBudgetKb = hasTerser
    ? hasPrivMangle
      ? 124
      : 127
    : hasPrivMangle
      ? 128
      : 131;
  assert(
    gzKb < bundlerBudgetKb,
    `three-live-viewer.bundler.mjs is ultra-lean (< ${bundlerBudgetKb} KB gz, got ${gzKb.toFixed(1)} KB gz)`,
  );
  assert(
    /from\s*["']three["']/.test(code),
    'bundler entry preserves bare ES module import from "three"',
  );
  assert(
    /from\s*["']three\/examples\/jsm\/loaders\/GLTFLoader\.js["']/.test(code),
    'bundler entry preserves bare ES module import from "three/examples/jsm/loaders/GLTFLoader.js"',
  );
  assert(
    !/isWebGLRenderer\s*=\s*(?:true|!0)/.test(code) &&
      !/class\s+WebGLRenderer/.test(code),
    'bundler entry does NOT inline Three.js WebGLRenderer',
  );
  assert(
    !/three-module-entry|three\/src\/|LightShadow/.test(code),
    'bundler entry leaks zero internal three-module-entry / three/src/ / LightShadow references',
  );

  // 2. Real bundler consumer test via package.json "exports" + runtime execution + sideEffects
  {
    const req = createRequire(path.join(root, 'package.json'));
    const esbuild = req('esbuild');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-bundler-test-'));
    try {
      // Link node_modules/three-live and node_modules/three so esbuild resolves
      // bare package specifier 'three-live/viewer/bundler' through package.json exports.
      const nm = path.join(tmpDir, 'node_modules');
      fs.mkdirSync(nm, {recursive: true});
      fs.symlinkSync(
        path.join(root, 'three-live'),
        path.join(nm, 'three-live'),
        'dir',
      );
      fs.symlinkSync(
        path.join(root, 'node_modules', 'three'),
        path.join(nm, 'three'),
        'dir',
      );

      const appEntry = path.join(tmpDir, 'app.mjs');
      const outFile = path.join(tmpDir, 'bundle.mjs');
      fs.writeFileSync(
        appEntry,
        [
          `import * as THREE from 'three';`,
          `import {ThreeLiveElement, defineModelViewer} from 'three-live/viewer/bundler';`,
          `export function runSmoke() {`,
          `  return { rev: THREE.REVISION, hasEl: typeof ThreeLiveElement === 'function', hasDefine: typeof defineModelViewer === 'function' };`,
          `}`,
        ].join('\n'),
      );

      const res = esbuild.buildSync({
        entryPoints: [appEntry],
        bundle: true,
        format: 'esm',
        target: 'es2020',
        minify: false,
        metafile: true,
        outfile: outFile,
      });

      assert(
        res.errors.length === 0 && fs.existsSync(outFile),
        'real esbuild consumer app resolves and bundles three + three-live/viewer/bundler cleanly',
      );

      const inputs = Object.keys(res.metafile?.inputs || {});
      const threeEntries = inputs.filter((k) =>
        /(?:^|\/)three\/build\/three\.module\.js$/.test(k.replace(/\\/g, '/')),
      );
      assert(
        threeEntries.length === 1,
        `consumer bundle deduplicates three to a single copy (found ${threeEntries.length})`,
      );

      const bundledText = fs.readFileSync(outFile, 'utf8');
      const webglRendererMatches =
        bundledText.match(/isWebGLRenderer\s*=\s*(?:true|!0)/g) || [];
      assert(
        webglRendererMatches.length === 1,
        `consumer bundle contains exactly 1 WebGLRenderer implementation (found ${webglRendererMatches.length})`,
      );

      // Runtime execution test with minimal DOM stub
      const registered = new Map<string, unknown>();
      const prevCE = (globalThis as any).customElements;
      const prevHTMLEl = (globalThis as any).HTMLElement;
      const prevDoc = (globalThis as any).document;
      try {
        (globalThis as any).HTMLElement = class {};
        (globalThis as any).customElements = {
          get: (tag: string) => registered.get(tag),
          define: (tag: string, ctor: unknown) => registered.set(tag, ctor),
        };
        (globalThis as any).document = {querySelectorAll: () => []};

        const mod = await import(pathToFileURL(outFile).href);
        const smoke = mod.runSmoke();
        assert(
          typeof smoke.rev === 'string' &&
            smoke.rev.length > 0 &&
            smoke.hasEl === true &&
            smoke.hasDefine === true,
          `bundled consumer executes at runtime (THREE r${smoke.rev})`,
        );
        assert(
          registered.has('three-live') && registered.has('model-viewer'),
          'bundled consumer registers both <three-live> and <model-viewer> custom elements',
        );
      } finally {
        (globalThis as any).customElements = prevCE;
        (globalThis as any).HTMLElement = prevHTMLEl;
        (globalThis as any).document = prevDoc;
      }

      // Side-effect-only import preservation check (treeShaking + minify)
      const sideEffectEntry = path.join(tmpDir, 'side-effect.mjs');
      const sideEffectOut = path.join(tmpDir, 'side-effect.bundle.mjs');
      fs.writeFileSync(
        sideEffectEntry,
        `import 'three-live/viewer/bundler';\n`,
      );
      esbuild.buildSync({
        entryPoints: [sideEffectEntry],
        bundle: true,
        format: 'esm',
        target: 'es2020',
        treeShaking: true,
        minify: true,
        outfile: sideEffectOut,
      });
      const sideEffectBundle = fs.readFileSync(sideEffectOut, 'utf8');
      assert(
        sideEffectBundle.includes('model-viewer') &&
          sideEffectBundle.includes('three-live'),
        'side-effect-only import preserves <three-live> & <model-viewer> registration under treeShaking + minify',
      );
    } finally {
      fs.rmSync(tmpDir, {recursive: true, force: true});
    }
  }

  // 3. Package exports & TypeScript type-check (including real tsc check when installed)
  {
    const rootPkg = JSON.parse(
      fs.readFileSync(path.join(root, 'package.json'), 'utf8'),
    );
    const tlPkg = JSON.parse(
      fs.readFileSync(path.join(root, 'three-live', 'package.json'), 'utf8'),
    );
    assert(
      rootPkg.exports?.['./viewer/bundler']?.import ===
        './three-live/dist/three-live-viewer.bundler.mjs',
      'root package.json exports ./viewer/bundler (.mjs)',
    );
    assert(
      tlPkg.exports?.['./viewer/bundler']?.import ===
        './dist/three-live-viewer.bundler.mjs',
      'three-live/package.json exports ./viewer/bundler (.mjs)',
    );
    assert(
      tlPkg.sideEffects?.includes('dist/*.mjs'),
      'three-live/package.json sideEffects covers dist/*.mjs',
    );
    assert(
      tlPkg.peerDependencies?.three === '>=0.162.0' &&
        tlPkg.peerDependenciesMeta?.three?.optional === true,
      'three-live/package.json declares optional peerDependency on three >=0.162.0',
    );

    const dts = fs.readFileSync(rootDts, 'utf8');
    const distDts = fs.readFileSync(bundlerDts, 'utf8');
    assert(
      !/\.\/three-live\/src\//.test(distDts),
      'three-live-viewer.bundler.d.mts is self-contained with zero relative ./three-live/src/ imports',
    );
    assert(
      /export\s+type\s+ModelViewerElement\s*=\s*ThreeLiveElement\s*;/.test(
        dts,
      ) &&
        /export\s+type\s+ModelViewerElement\s*=\s*ThreeLiveElement\s*;/.test(
          distDts,
        ),
      'root three-live.d.ts and dist three-live-viewer.bundler.d.mts export ModelViewerElement',
    );
    assert(
      /'model-viewer'\s*:\s*ModelViewerElement\s*;/.test(dts) &&
        /'model-viewer'\s*:\s*ModelViewerElement\s*;/.test(distDts),
      "both declarations register HTMLElementTagNameMap['model-viewer']",
    );
    assert(
      /'model-viewer'\s*:\s*ModelViewerAttributes\s*;/.test(dts) &&
        /'model-viewer'\s*:\s*ModelViewerAttributes\s*;/.test(distDts),
      "both declarations register JSX.IntrinsicElements['model-viewer']",
    );

    // Real TypeScript compiler check if typescript is available
    let ts: any = null;
    try {
      const req = createRequire(path.join(root, 'package.json'));
      ts = req('typescript');
    } catch {
      ts = null;
    }
    if (ts) {
      const tmpTs = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-ts-check-'));
      try {
        const consumerTs = path.join(tmpTs, 'consumer.ts');
        fs.writeFileSync(
          consumerTs,
          [
            `import type {CaptureOptions, EffectComposerInterface, ExtraModelElement, Material, ModelViewerElement, RendererInterface, RGB} from ${JSON.stringify(bundlerEntry)};`,
            `const el: ModelViewerElement = document.createElement('model-viewer');`,
            `const capOpts: CaptureOptions = {scale: 2, maxDimension: 4096, mimeType: 'image/webp', quality: 0.85, idealAspect: false};`,
            `const capUrl: string = el.toDataURL(capOpts); const capBlob: Promise<Blob> = el.toBlob(capOpts);`,
            `const extra: ExtraModelElement = document.createElement('extra-model');`,
            `const src: string | null = el.src;`,
            `const extras = el.extraModels;`,
            `const usdzP: Promise<string> = el.prepareUSDZ();`,
            `const usdzCap: string = el.arUsdzMaxTextureSize; el.arUsdzMaxTextureSize = '512'; el.arUsdzMaxTextureSize = 256; el.arUsdzMaxTextureSize = null;`,
            `const composer: EffectComposerInterface = {render() {}}; el.registerEffectComposer(composer); el.unregisterEffectComposer();`,
            `const extR: RendererInterface = {async load() { return {framedRadius: 1, fieldOfViewAspect: 1}; }, render() {}, resize() {}}; el.registerRenderer(extR); el.unregisterRenderer();`,
            `const mat: Material | undefined = el.model?.materials[0];`,
            `const ef: RGB | undefined = mat?.emissiveFactor;`,
            `mat?.setClearcoatFactor(0.8); mat?.setIor(1.6); mat?.setAnisotropyRotation(0.5);`,
            `const badCheck: number = el.src;`, // intentional error proving el.src is NOT `any`
            `export {src, extra, extras, usdzP, usdzCap, ef, capUrl, capBlob, badCheck};`,
          ].join('\n'),
        );
        const prog = ts.createProgram([consumerTs], {
          target: ts.ScriptTarget.ES2020,
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          lib: ['lib.es2020.d.ts', 'lib.dom.d.ts'],
          strict: true,
          noEmit: true,
          skipLibCheck: false,
        });
        const diags = ts.getPreEmitDiagnostics(prog);
        const ts2307 = diags.filter((d: any) => d.code === 2307);
        const typeMismatch = diags.filter(
          (d: any) =>
            d.code === 2322 &&
            ts
              .flattenDiagnosticMessageText(d.messageText, ' ')
              .includes('string | null'),
        );
        assert(
          ts2307.length === 0,
          'TypeScript compiles three-live-viewer.bundler.d.mts with zero TS2307 unresolved module errors',
        );
        assert(
          typeMismatch.length === 1,
          "document.createElement('model-viewer').src resolves to strict `string | null` (not `any`)",
        );
      } finally {
        fs.rmSync(tmpTs, {recursive: true, force: true});
      }
    }
  }

  // 5. Built three-live/author bundle auto-registers scriptHost & meshTransformsHost
  {
    const authorCjs = path.join(root, 'three-live', 'dist', 'three-author.cjs');
    const req = createRequire(path.join(root, 'package.json'));
    const gAny = globalThis as Record<string, any>;
    const prevReg = gAny.__THREE_LIVE_REGISTRY__;
    const prevScriptHost = prevReg?.scriptHost;
    const prevUpdateMesh = prevReg?.updateMeshTransforms;
    if (prevReg) {
      delete prevReg.scriptHost;
      delete prevReg.updateMeshTransforms;
    }
    try {
      delete req.cache[req.resolve(authorCjs)];
      req(authorCjs);
      const reg = (globalThis as Record<string, any>).__THREE_LIVE_REGISTRY__;
      assert(
        typeof reg?.scriptHost?.executeScript === 'function' &&
          typeof reg?.updateMeshTransforms === 'function',
        'three-live/author (dist/three-author.cjs) registers scriptHost and updateMeshTransforms on import',
      );
    } finally {
      const reg = (globalThis as Record<string, any>).__THREE_LIVE_REGISTRY__;
      if (reg && prevScriptHost) reg.scriptHost = prevScriptHost;
      if (reg && prevUpdateMesh) reg.updateMeshTransforms = prevUpdateMesh;
    }
  }

  console.log(
    `Bundler ESM & ModelViewerElement tests: ${passed} passed, ${failed} failed`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
