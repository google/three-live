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

function resetStaticConfig() {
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
          dracoErr.includes('dracoDecoderPath'),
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
