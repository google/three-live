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

import * as THREE from 'three';
import type {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  CompressionLoaderManager,
  detectCompressionExtensions,
} from '../src/compression-loaders';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

function makeMockHost(capabilitiesAttr: string | null = null) {
  return {
    getAttribute: (k: string) => (k === 'capabilities' ? capabilitiesAttr : null),
    hasAttribute: (k: string) => k === 'capabilities' && capabilitiesAttr !== null,
    setAttribute: () => {},
    removeAttribute: () => {},
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({width: 640, height: 480}),
    appendChild: () => {},
    prepend: () => {},
  } as unknown as HTMLElement;
}

function makeMockCanvas() {
  return {
    width: 640,
    height: 480,
    style: {},
    getBoundingClientRect: () => ({width: 640, height: 480}),
    addEventListener: () => {},
    removeEventListener: () => {},
    getContext: () => null,
  } as unknown as HTMLCanvasElement;
}

function makeMockGltfLoader() {
  let draco: any = null;
  let ktx2: any = null;
  let meshopt: any = null;
  return {
    setDRACOLoader(l: any) {
      draco = l;
      return this;
    },
    setKTX2Loader(l: any) {
      ktx2 = l;
      return this;
    },
    setMeshoptDecoder(d: any) {
      meshopt = d;
      return this;
    },
    getWired: () => ({draco, ktx2, meshopt}),
  };
}

/** Locates `three-live/src` from the compiled test (`dist/tests`) or source. */
function findSrcDir(): string {
  const path = require('path');
  const fs = require('fs');
  for (const start of [__dirname, process.cwd()]) {
    let dir = start;
    for (let i = 0; i < 6; i++) {
      const cand = path.join(dir, 'three-live', 'src', 'decoder-locations.ts');
      if (fs.existsSync(cand)) return path.dirname(cand);
      const local = path.join(dir, 'src', 'decoder-locations.ts');
      if (fs.existsSync(local)) return path.dirname(local);
      dir = path.dirname(dir);
    }
  }
  throw new Error('three-live/src not found');
}

function resetStaticConfig() {
  ThreeLiveElement.meshoptDecoderLocation = null;
  ThreeLiveElement.dracoDecoderPath = null;
  ThreeLiveElement.ktx2TranscoderPath = null;
  ThreeLiveElement.ktx2Loader = null;
  ThreeLiveElement.meshoptDecoder = null;
}

async function run(): Promise<void> {
  console.log('=== Testing Capability-Safe Lazy Compression Loaders ===');

  try {
    // 1. Extension detection
    {
      const plain = detectCompressionExtensions({asset: {version: '2.0'}});
      assert(
        !plain.usesDraco && !plain.usesKtx2 && !plain.usesMeshopt,
        'uncompressed glTF reports all compression flags false',
      );

      const usedOnly = detectCompressionExtensions({
        extensionsUsed: ['KHR_draco_mesh_compression', 'EXT_meshopt_compression'],
      });
      assert(
        usedOnly.usesDraco && !usedOnly.requiresDraco && usedOnly.usesMeshopt && !usedOnly.requiresMeshopt,
        'extensionsUsed sets uses* without requires*',
      );

      const requiredAll = detectCompressionExtensions({
        extensionsRequired: [
          'KHR_draco_mesh_compression',
          'KHR_texture_basisu',
          'EXT_meshopt_compression',
        ],
      });
      assert(
        requiredAll.requiresDraco &&
          requiredAll.usesDraco &&
          requiredAll.requiresKtx2 &&
          requiredAll.usesKtx2 &&
          requiredAll.requiresMeshopt &&
          requiredAll.usesMeshopt,
        'extensionsRequired sets both requires* and uses* flags',
      );
    }

    // 2. Zero overhead on uncompressed GLB even when all decoders are configured
    {
      resetStaticConfig();
      ThreeLiveElement.dracoDecoderPath = 'https://cdn.example.com/draco/';
      ThreeLiveElement.ktx2TranscoderPath = 'https://cdn.example.com/basis/';
      ThreeLiveElement.meshoptDecoder = {ready: Promise.resolve()};

      const host = makeMockHost('remote_content network');
      const view = new ThreeJsView(host, makeMockCanvas(), {});
      const scene = new THREE.Scene();
      scene.add(
        new THREE.Mesh(
          new THREE.BoxGeometry(1, 1, 1),
          new THREE.MeshStandardMaterial(),
        ),
      );
      await view.loadGLB(sceneToGLB(scene));
      const active = view.getActiveCompressionLoaders();
      assert(
        !active.draco && !active.ktx2 && !active.meshopt,
        'uncompressed GLB instantiates zero compression loaders',
      );
      view.dispose();
    }

    // 3. Actionable errors when required extensions lack configured decoders
    {
      resetStaticConfig();
      // `''` opts out of the default gstatic Draco decoder location.
      ThreeLiveElement.dracoDecoderLocation = '';
      const mgr = new CompressionLoaderManager();
      const loader = makeMockGltfLoader();
      const host = makeMockHost('remote_content network');
      const renderer = {} as THREE.WebGLRenderer;

      let dracoErr = '';
      try {
        mgr.prepareForGltf(
          {extensionsRequired: ['KHR_draco_mesh_compression']},
          loader as unknown as GLTFLoader,
          renderer,
          host,
        );
      } catch (e: any) {
        dracoErr = String(e?.message || e);
      }
      assert(
        dracoErr.includes('KHR_draco_mesh_compression') &&
          dracoErr.includes('dracoDecoderPath') &&
          dracoErr.includes('dracoDecoderLocation'),
        'missing Draco config throws actionable diagnostic naming dracoDecoderPath',
      );

      let ktx2Err = '';
      try {
        mgr.prepareForGltf(
          {extensionsRequired: ['KHR_texture_basisu']},
          loader as unknown as GLTFLoader,
          renderer,
          host,
        );
      } catch (e: any) {
        ktx2Err = String(e?.message || e);
      }
      assert(
        ktx2Err.includes('KHR_texture_basisu') && ktx2Err.includes('ktx2TranscoderPath'),
        'missing KTX2 config throws actionable diagnostic naming ktx2TranscoderPath',
      );

      let meshoptErr = '';
      try {
        mgr.prepareForGltf(
          {extensionsRequired: ['EXT_meshopt_compression']},
          loader as unknown as GLTFLoader,
          renderer,
          host,
        );
      } catch (e: any) {
        meshoptErr = String(e?.message || e);
      }
      assert(
        meshoptErr.includes('EXT_meshopt_compression') &&
          meshoptErr.includes('meshoptDecoder'),
        'missing Meshopt config throws actionable diagnostic naming meshoptDecoder',
      );
    }

    // 4. Capability gating for cross-origin vs same-origin Draco & KTX2 paths
    {
      resetStaticConfig();
      const mgr = new CompressionLoaderManager();
      const loader = makeMockGltfLoader();
      const lockedHost = makeMockHost(null); // CAPABILITIES_NONE
      const allowedHost = makeMockHost('remote_content network');
      const renderer = {} as THREE.WebGLRenderer;

      ThreeLiveElement.dracoDecoderPath = 'https://cdn.example.com/draco/';
      let deniedErr = '';
      try {
        mgr.prepareForGltf(
          {extensionsRequired: ['KHR_draco_mesh_compression']},
          loader as unknown as GLTFLoader,
          renderer,
          lockedHost,
        );
      } catch (e: any) {
        deniedErr = String(e?.message || e);
      }
      assert(
        deniedErr.includes('remote_content') && !mgr.hasActiveDracoLoader,
        'cross-origin dracoDecoderPath is blocked without remote_content capability',
      );

      // Granted host lazily instantiates DRACOLoader with configured decoderPath
      mgr.prepareForGltf(
        {extensionsRequired: ['KHR_draco_mesh_compression']},
        loader as unknown as GLTFLoader,
        renderer,
        allowedHost,
      );
      const wiredDraco = loader.getWired().draco;
      assert(
        mgr.hasActiveDracoLoader &&
          (wiredDraco?.decoderPath === 'https://cdn.example.com/draco/' ||
            String(wiredDraco?.decoderPaths?.wasm || '').startsWith(
              'https://cdn.example.com/draco/',
            )),
        'granted host lazily instantiates DRACOLoader with configured path',
      );

      // Same-origin relative path permitted without remote_content
      const prevLocation = (globalThis as any).location;
      (globalThis as any).location = {
        origin: 'https://app.example.com',
        href: 'https://app.example.com/viewer/',
      };
      try {
        const mgrLocal = new CompressionLoaderManager();
        const loaderLocal = makeMockGltfLoader();
        ThreeLiveElement.dracoDecoderPath = '/assets/draco/';
        mgrLocal.prepareForGltf(
          {extensionsRequired: ['KHR_draco_mesh_compression']},
          loaderLocal as unknown as GLTFLoader,
          renderer,
          lockedHost,
        );
        const localDraco = loaderLocal.getWired().draco;
        assert(
          mgrLocal.hasActiveDracoLoader &&
            (localDraco?.decoderPath === '/assets/draco/' ||
              String(localDraco?.decoderPaths?.wasm || '').startsWith(
                '/assets/draco/',
              )),
          'same-origin relative dracoDecoderPath works without remote_content',
        );
        mgrLocal.dispose();
      } finally {
        (globalThis as any).location = prevLocation;
      }

      // KTX2 cross-origin denial + granted factory wiring + dispose cleanup
      let ktx2Disposed = 0;
      let detectedRenderer: unknown = null;
      let appliedTranscoderPath = '';
      class FakeKTX2Loader {
        setTranscoderPath(p: string) {
          appliedTranscoderPath = p;
          return this;
        }
        detectSupport(r: unknown) {
          detectedRenderer = r;
          return this;
        }
        dispose() {
          ktx2Disposed++;
        }
      }
      ThreeLiveElement.ktx2TranscoderPath = 'https://cdn.example.com/basis/';
      ThreeLiveElement.ktx2Loader = FakeKTX2Loader;

      let ktx2Denied = '';
      try {
        mgr.prepareForGltf(
          {extensionsRequired: ['KHR_texture_basisu']},
          loader as unknown as GLTFLoader,
          renderer,
          lockedHost,
        );
      } catch (e: any) {
        ktx2Denied = String(e?.message || e);
      }
      assert(
        ktx2Denied.includes('remote_content') && !mgr.hasActiveKtx2Loader,
        'cross-origin ktx2TranscoderPath is blocked without remote_content capability',
      );

      mgr.prepareForGltf(
        {extensionsRequired: ['KHR_texture_basisu']},
        loader as unknown as GLTFLoader,
        renderer,
        allowedHost,
      );
      assert(
        mgr.hasActiveKtx2Loader &&
          appliedTranscoderPath === 'https://cdn.example.com/basis/' &&
          detectedRenderer === renderer &&
          loader.getWired().ktx2 instanceof FakeKTX2Loader,
        'granted host lazily constructs KTX2Loader, sets transcoderPath, and calls detectSupport',
      );

      // Meshopt lazy wiring
      const fakeMeshopt = {decodeGltfBuffer: () => {}};
      ThreeLiveElement.meshoptDecoder = fakeMeshopt;
      mgr.prepareForGltf(
        {extensionsRequired: ['EXT_meshopt_compression']},
        loader as unknown as GLTFLoader,
        renderer,
        lockedHost,
      );
      assert(
        mgr.hasActiveMeshoptDecoder && loader.getWired().meshopt === fakeMeshopt,
        'meshoptDecoder lazily attaches when EXT_meshopt_compression is present',
      );

      mgr.dispose();
      assert(
        ktx2Disposed === 1 && !mgr.hasActiveDracoLoader && !mgr.hasActiveKtx2Loader,
        'dispose() cleanly releases owned Draco and KTX2 loaders',
      );
    }
    // 5. <model-viewer> v4.4.0 default decoder locations (D3)
    const prevDoc = (globalThis as any).document;
    {
      resetStaticConfig();
      const reg = (globalThis as any).__THREE_LIVE_REGISTRY__;
      assert(
        prevDoc !== undefined ||
          (ThreeLiveElement.dracoDecoderLocation === '' &&
            ThreeLiveElement.ktx2TranscoderLocation === ''),
        'no CDN decoder defaults outside browser contexts (Node / headless tooling)',
      );
      const scripts: any[] = [];
      (globalThis as any).document = prevDoc ?? {
        createElement: () => ({}),
        head: {appendChild: (n: any) => scripts.push(n)},
      };
      assert(
        ThreeLiveElement.dracoDecoderLocation ===
          'https://www.gstatic.com/draco/versioned/decoders/1.5.6/' &&
          ThreeLiveElement.ktx2TranscoderLocation ===
            'https://www.gstatic.com/basis-universal/versioned/1.50.0-three-r183/' &&
          ThreeLiveElement.lottieLoaderLocation ===
            'https://cdn.jsdelivr.net/npm/three@0.149.0/examples/jsm/loaders/LottieLoader.js' &&
          ThreeLiveElement.meshoptDecoderLocation === null,
        'static decoder locations default to the <model-viewer> v4.4.0 URLs',
      );
      ThreeLiveElement.dracoDecoderLocation = '/draco/';
      assert(
        ThreeLiveElement.dracoDecoderPath === '/draco/',
        'dracoDecoderLocation is an alias of dracoDecoderPath',
      );
      resetStaticConfig();

      // No statics: viewer-capability hosts wire the gstatic Draco decoder.
      const allowed = makeMockHost('viewer');
      const mgr = new CompressionLoaderManager();
      const loader = makeMockGltfLoader();
      mgr.prepareForGltf(
        {extensionsRequired: ['KHR_draco_mesh_compression']},
        loader as unknown as GLTFLoader,
        {} as THREE.WebGLRenderer,
        allowed,
      );
      const draco = loader.getWired().draco;
      assert(
        mgr.hasActiveDracoLoader &&
          (draco?.decoderPath ===
            'https://www.gstatic.com/draco/versioned/decoders/1.5.6/' ||
            String(draco?.decoderPaths?.wasm || '').startsWith(
              'https://www.gstatic.com/draco/',
            )),
        'with no statics, Draco loads from the default gstatic location',
      );

      // A <three-live> without remote_content gets a clear capability error.
      let denied = '';
      try {
        new CompressionLoaderManager().prepareForGltf(
          {extensionsRequired: ['KHR_draco_mesh_compression']},
          makeMockGltfLoader() as unknown as GLTFLoader,
          {} as THREE.WebGLRenderer,
          makeMockHost('none'),
        );
      } catch (e: any) {
        denied = String(e?.message || e);
      }
      assert(
        denied.includes("Capability 'remote_content' denied") &&
          denied.includes('www.gstatic.com'),
        'sandboxed host blocks the default CDN Draco fetch with a capability error',
      );

      // Default KTX2Loader (registered by the viewer bundle) + default transcoder.
      let transcoder = '';
      class DefaultKTX2 {
        setTranscoderPath(p: string) {
          transcoder = p;
          return this;
        }
        detectSupport() {
          return this;
        }
        dispose() {}
      }
      const prevDefault = reg.ktx2DefaultLoader;
      reg.ktx2DefaultLoader = () => Promise.resolve(DefaultKTX2);
      try {
        const mgr2 = new CompressionLoaderManager();
        const loader2 = makeMockGltfLoader();
        const gltf = {extensionsRequired: ['KHR_texture_basisu']};
        assert(
          mgr2.preload({asset: {version: '2.0'}}, allowed) === null,
          'preload() is a no-op (null) for uncompressed glTF',
        );
        await mgr2.preload(gltf, allowed);
        mgr2.prepareForGltf(
          gltf,
          loader2 as unknown as GLTFLoader,
          {} as THREE.WebGLRenderer,
          allowed,
        );
        assert(
          mgr2.hasActiveKtx2Loader &&
            loader2.getWired().ktx2 instanceof DefaultKTX2 &&
            transcoder ===
              'https://www.gstatic.com/basis-universal/versioned/1.50.0-three-r183/',
          'with no statics, the default KTX2Loader uses the gstatic transcoder',
        );

        // A host-provided KTX2Loader instance keeps its own transcoder path.
        transcoder = 'host';
        ThreeLiveElement.ktx2Loader = new DefaultKTX2();
        const mgr3 = new CompressionLoaderManager();
        mgr3.prepareForGltf(
          gltf,
          makeMockGltfLoader() as unknown as GLTFLoader,
          {} as THREE.WebGLRenderer,
          makeMockHost('none'),
        );
        assert(
          transcoder === 'host' && mgr3.hasActiveKtx2Loader,
          'host ktx2Loader instances are not re-pointed at the default CDN',
        );
        ThreeLiveElement.ktx2Loader = null;

        // Optional extensions on a sandboxed host skip the default CDN quietly.
        const quiet = new CompressionLoaderManager();
        let optionalErr = '';
        try {
          const g = {extensionsUsed: ['KHR_draco_mesh_compression', 'KHR_texture_basisu']};
          await quiet.preload(g, makeMockHost('none'));
          quiet.prepareForGltf(
            g,
            makeMockGltfLoader() as unknown as GLTFLoader,
            {} as THREE.WebGLRenderer,
            makeMockHost('none'),
          );
        } catch (e: any) {
          optionalErr = String(e?.message || e);
        }
        assert(
          optionalErr === '' && !quiet.hasActiveDracoLoader && !quiet.hasActiveKtx2Loader,
          `optional Draco/KTX2 on a sandboxed host still loads (${optionalErr})`,
        );
        // ...but a host-set location is still enforced.
        ThreeLiveElement.dracoDecoderLocation = 'https://cdn.example.com/draco/';
        let explicitErr = '';
        try {
          quiet.prepareForGltf(
            {extensionsUsed: ['KHR_draco_mesh_compression']},
            makeMockGltfLoader() as unknown as GLTFLoader,
            {} as THREE.WebGLRenderer,
            makeMockHost('none'),
          );
        } catch (e: any) {
          explicitErr = String(e?.message || e);
        }
        assert(explicitErr.includes('remote_content'), 'host-set Draco location is capability-checked');
        ThreeLiveElement.dracoDecoderLocation = null as unknown as string;

        mgr2.dispose();
        // One shared default KTX2Loader for every view (no "Multiple active").
        let constructed = 0;
        let disposed = 0;
        class CountingKTX2 {
          constructor() {
            constructed++;
          }
          setTranscoderPath() {
            return this;
          }
          detectSupport() {
            return this;
          }
          dispose() {
            disposed++;
          }
        }
        reg.ktx2DefaultLoader = () => Promise.resolve(CountingKTX2);
        const mgrs = Array.from({length: 5}, () => new CompressionLoaderManager());
        const wired = new Set<unknown>();
        for (const m of mgrs) {
          const l = makeMockGltfLoader();
          await m.preload(gltf, allowed);
          m.prepareForGltf(gltf, l as unknown as GLTFLoader, {} as THREE.WebGLRenderer, allowed);
          wired.add(l.getWired().ktx2);
        }
        assert(constructed === 1 && wired.size === 1, `5 views share one default KTX2Loader (${constructed})`);
        mgrs.slice(0, 4).forEach((m) => m.dispose());
        assert(disposed === 0, 'shared KTX2Loader survives while a view still uses it');
        mgrs[4].dispose();
        assert(disposed === 1, 'shared KTX2Loader is disposed with the last view');

        // meshoptDecoderLocation: script injection, per-URL cache, denial, optional failure.
        if (!prevDoc) {
          const meshGltf = {extensionsRequired: ['EXT_meshopt_compression']};
          ThreeLiveElement.meshoptDecoderLocation = '/meshopt/decoder.js';
          const fakeDecoder = {ready: Promise.resolve()};
          const m1 = new CompressionLoaderManager();
          const p1 = m1.preload(meshGltf, allowed);
          (globalThis as any).MeshoptDecoder = fakeDecoder;
          scripts[0]?.onload?.();
          await p1;
          const l1 = makeMockGltfLoader();
          m1.prepareForGltf(meshGltf, l1 as unknown as GLTFLoader, {} as THREE.WebGLRenderer, allowed);
          assert(
            scripts.length === 1 && scripts[0].src === '/meshopt/decoder.js' && l1.getWired().meshopt === fakeDecoder,
            'meshoptDecoderLocation injects the decoder script and wires MeshoptDecoder',
          );
          await new CompressionLoaderManager().preload(meshGltf, allowed);
          assert(scripts.length === 1, 'the meshopt script loads once per URL');
          m1.dispose();
          assert((m1 as any).locationMeshopt === null, 'dispose() drops the cached meshopt decoder');

          ThreeLiveElement.meshoptDecoderLocation = 'https://cdn.example.com/meshopt.js';
          let meshDenied = '';
          await new CompressionLoaderManager()
            .preload(meshGltf, makeMockHost('none'))
            ?.catch((e: any) => (meshDenied = String(e?.message || e)));
          assert(meshDenied.includes('remote_content'), 'cross-origin meshoptDecoderLocation needs remote_content');

          ThreeLiveElement.meshoptDecoderLocation = '/meshopt/missing.js';
          const optional = new CompressionLoaderManager().preload(
            {extensionsUsed: ['EXT_meshopt_compression']},
            allowed,
          );
          scripts[scripts.length - 1]?.onerror?.();
          let optionalMeshErr = '';
          await optional?.catch((e: any) => (optionalMeshErr = String(e)));
          assert(optionalMeshErr === '', 'optional meshopt script failure does not reject the load');
          ThreeLiveElement.meshoptDecoderLocation = null;
          delete (globalThis as any).MeshoptDecoder;
        }
      } finally {
        reg.ktx2DefaultLoader = prevDefault;
        (globalThis as any).document = prevDoc;
      }
    }

    // 6. Zstandard stub used by the viewer's bundled KTX2Loader
    {
      const {ZSTDDecoder, ZSTD_UNAVAILABLE_MESSAGE} = await import('../src/zstd-stub');
      const z = new ZSTDDecoder();
      await z.init();
      let msg = '';
      try {
        z.decode();
      } catch (e: any) {
        msg = String(e?.message || e);
      }
      assert(
        msg === ZSTD_UNAVAILABLE_MESSAGE &&
          msg.includes('ThreeLiveElement.ktx2Loader') &&
          msg.includes('ModelViewerElement.ktx2TranscoderLocation') &&
          msg.includes('raw (non-Basis) vkFormat'),
        'zstd stub fails raw-vkFormat KTX2 with an actionable error',
      );
    }

    // 7. THREE_LIVE_DEFAULT_DECODER_LOCATIONS=false compiles CDN defaults out
    {
      const path = require('path');
      const {execFileSync} = require('child_process');
      const srcDir = findSrcDir();
      const build = (on: string) => {
        // Run esbuild's JS API in a child Node process (it cannot be bundled).
        const script =
          `process.stdout.write(require('esbuild').buildSync({entryPoints:[${JSON.stringify(
            path.join(srcDir, 'decoder-locations.ts'),
          )}],bundle:true,format:'cjs',platform:'node',write:false,` +
          `define:{THREE_LIVE_DEFAULT_DECODER_LOCATIONS:'${on}'}}).outputFiles[0].text)`;
        const code = execFileSync(process.execPath, ['-e', script], {
          cwd: path.dirname(srcDir),
          encoding: 'utf8',
        });
        const mod = {exports: {} as any};
        new Function('module', 'exports', 'require', code)(
          mod,
          mod.exports,
          require,
        );
        return mod.exports;
      };
      const off = build('false');
      const on = build('true');
      assert(
        off.DRACO_CDN === '' &&
          off.KTX2_CDN === '' &&
          off.LOTTIE_CDN === '' &&
          on.DRACO_CDN.startsWith('https://www.gstatic.com/'),
        'THREE_LIVE_DEFAULT_DECODER_LOCATIONS=false build has empty decoder defaults',
      );
      // The KTX2Loader rewrite must never land in the published dist/.
      const fs = require('fs');
      assert(
        !fs.existsSync(path.join(srcDir, '..', 'dist', '.gen')),
        'no generated files under three-live/dist/.gen',
      );
    }
  } finally {
    resetStaticConfig();
  }

  console.log(`=== Compression Loader tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
