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

import {
  CompressionLoaderManager,
  detectCompressionExtensions,
} from '../src/compression-loaders';
import {parseGLB} from '../src/glb-utils';
import {
  decodeMeshoptBufferViews,
  disableOfflineMeshoptDecoder,
  enableOfflineMeshoptDecoder,
  isOfflineMeshoptDecoderEnabled,
  offlineMeshoptDecoder,
} from '../src/meshopt';
import {extractMeshesFromGLB, glbToUSDZ} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

// Real 1x2x3 BoxGeometry GLB compressed by `three-live-cli convert --compress meshopt`
// (`KHR_mesh_quantization` + `EXT_meshopt_compression`: TRIANGLES, ATTRIBUTES, OCTAHEDRAL normals).
const RUST_MESHOPT_BOX_GLB_B64 =
  'Z2xURgIAAAB8CQAANAgAAEpTT057ImFjY2Vzc29ycyI6W3siYnVmZmVyVmlldyI6MCwiYnl0ZU9mZnNldCI6MCwiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjM2LCJ0eXBlIjoiU0NBTEFSIn0seyJidWZmZXJWaWV3IjoxLCJieXRlT2Zmc2V0IjowLCJjb21wb25lbnRUeXBlIjo1MTIyLCJjb3VudCI6MjQsIm1heCI6WzEwOTIyLDIxODQ1LDMyNzY3XSwibWluIjpbLTEwOTIyLC0yMTg0NSwtMzI3NjddLCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MiwiYnl0ZU9mZnNldCI6MCwiY29tcG9uZW50VHlwZSI6NTEyMCwiY291bnQiOjI0LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MywiYnl0ZU9mZnNldCI6MCwiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjI0LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMiJ9XSwiYXNzZXQiOnsiZXh0cmFzIjp7ImVudmlyb25tZW50SW50ZW5zaXR5IjoxfSwiZ2VuZXJhdG9yIjoiVGhyZWVMaXZlQ29udmVydCIsInZlcnNpb24iOiIyLjAifSwiYnVmZmVyVmlld3MiOlt7ImJ1ZmZlciI6MSwiYnl0ZUxlbmd0aCI6NzIsImJ5dGVPZmZzZXQiOjAsImV4dGVuc2lvbnMiOnsiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iOnsiYnVmZmVyIjowLCJieXRlTGVuZ3RoIjoyOSwiYnl0ZU9mZnNldCI6MCwiYnl0ZVN0cmlkZSI6MiwiY291bnQiOjM2LCJtb2RlIjoiVFJJQU5HTEVTIn19LCJ0YXJnZXQiOjM0OTYzfSx7ImJ1ZmZlciI6MSwiYnl0ZUxlbmd0aCI6MTkyLCJieXRlT2Zmc2V0Ijo3MiwiYnl0ZVN0cmlkZSI6OCwiZXh0ZW5zaW9ucyI6eyJFWFRfbWVzaG9wdF9jb21wcmVzc2lvbiI6eyJidWZmZXIiOjAsImJ5dGVMZW5ndGgiOjEzNSwiYnl0ZU9mZnNldCI6MzIsImJ5dGVTdHJpZGUiOjgsImNvdW50IjoyNCwibW9kZSI6IkFUVFJJQlVURVMifX0sInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjoxLCJieXRlTGVuZ3RoIjo5NiwiYnl0ZU9mZnNldCI6MjY0LCJieXRlU3RyaWRlIjo0LCJleHRlbnNpb25zIjp7IkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIjp7ImJ1ZmZlciI6MCwiYnl0ZUxlbmd0aCI6NjAsImJ5dGVPZmZzZXQiOjE2OCwiYnl0ZVN0cmlkZSI6NCwiY291bnQiOjI0LCJmaWx0ZXIiOiJPQ1RBSEVEUkFMIiwibW9kZSI6IkFUVFJJQlVURVMifX0sInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjoxLCJieXRlTGVuZ3RoIjo5NiwiYnl0ZU9mZnNldCI6MzYwLCJieXRlU3RyaWRlIjo0LCJleHRlbnNpb25zIjp7IkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIjp7ImJ1ZmZlciI6MCwiYnl0ZUxlbmd0aCI6NjksImJ5dGVPZmZzZXQiOjIyOCwiYnl0ZVN0cmlkZSI6NCwiY291bnQiOjI0LCJtb2RlIjoiQVRUUklCVVRFUyJ9fSwidGFyZ2V0IjozNDk2Mn1dLCJidWZmZXJzIjpbeyJieXRlTGVuZ3RoIjoyOTd9LHsiYnl0ZUxlbmd0aCI6NDU2LCJleHRlbnNpb25zIjp7IkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIjp7ImZhbGxiYWNrIjp0cnVlfX19XSwiZXh0ZW5zaW9uc1JlcXVpcmVkIjpbIktIUl9tZXNoX3F1YW50aXphdGlvbiIsIkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIl0sImV4dGVuc2lvbnNVc2VkIjpbIktIUl9tZXNoX3F1YW50aXphdGlvbiIsIkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIl0sIm1hdGVyaWFscyI6W3siZG91YmxlU2lkZWQiOnRydWUsIm5hbWUiOiIiLCJwYnJNZXRhbGxpY1JvdWdobmVzcyI6eyJiYXNlQ29sb3JGYWN0b3IiOlswLjAzMzEwNDc2NjU2NTE1MjA4NiwwLjEzMjg2ODMyMTU0NDE0NjI3LDAuMzE4NTQ2Nzc4MTE0MzUzNTYsMV0sIm1ldGFsbGljRmFjdG9yIjowLCJyb3VnaG5lc3NGYWN0b3IiOjAuNH19XSwibWVzaGVzIjpbeyJuYW1lIjoiTWVzaG9wdEJveCIsInByaW1pdGl2ZXMiOlt7ImF0dHJpYnV0ZXMiOnsiTk9STUFMIjoyLCJQT1NJVElPTiI6MSwiVEVYQ09PUkRfMCI6M30sImluZGljZXMiOjAsIm1hdGVyaWFsIjowfV19XSwibm9kZXMiOlt7Im1lc2giOjAsIm5hbWUiOiJNZXNob3B0Qm94Iiwic2NhbGUiOlsxLjUsMS41LDEuNV0sInRyYW5zbGF0aW9uIjpbMC4wLDAuMCwwLjBdfV0sInNjZW5lIjowLCJzY2VuZXMiOlt7Im5hbWUiOiJTY2VuZSIsIm5vZGVzIjpbMF19XX0sAQAAQklOAOHwAPAA8ADwAPAA8AAAdodWZ3iphmWJaJgBaQAAAAAAoAUz8/MzqKeop6inqKeop8DAAACopwUz8/MzqqmqqaqpqqmqqcDAAACqqQUMzADAq6yrrAzMAACrrKsFDMwAwKmqqaoMzAAAqaqpCQDAzAwEAwQDBANDBAAAAAAFAIBIBCGSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFbVq6r/fwAAAKAFAMDAAP79wMAAAP4EBQDAAMD+BMAAAAD+AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB/AKAFEhISEhISAAAFEhISEhISAAAFBISEhISEAAAFBISEhISEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';

function decodeBase64(b64: string): Uint8Array {
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function makeLockedHost() {
  return {
    getAttribute: (k: string) => (k === 'capabilities' ? 'none' : null),
    hasAttribute: (k: string) => k === 'capabilities',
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

async function run(): Promise<void> {
  console.log('=== Testing Offline Web EXT_meshopt_compression Decoder ===');

  try {
    // 1. Auto-registration & lifecycle
    assert(
      isOfflineMeshoptDecoderEnabled() &&
        ThreeLiveElement.meshoptDecoder === offlineMeshoptDecoder &&
        offlineMeshoptDecoder.supported,
      'importing three-live/meshopt auto-registers the offline WASM MeshoptDecoder',
    );
    await enableOfflineMeshoptDecoder();
    assert(offlineMeshoptDecoder.isReady, 'offlineMeshoptDecoder.isReady becomes true after ready resolves');

    // 2. KHR_meshopt_compression & EXT_meshopt_compression detection
    {
      const khrUsage = detectCompressionExtensions({
        extensionsUsed: ['KHR_meshopt_compression'],
        extensionsRequired: ['KHR_meshopt_compression'],
      });
      assert(
        khrUsage.usesMeshopt && khrUsage.requiresMeshopt,
        'detectCompressionExtensions recognizes KHR_meshopt_compression alongside EXT_meshopt_compression',
      );
    }

    // 3. Offline ThreeJsView.loadGLB with capabilities="none" (zero network/CDN)
    {
      const glbBytes = decodeBase64(RUST_MESHOPT_BOX_GLB_B64);
      const view = new ThreeJsView(makeLockedHost(), makeMockCanvas(), {autoStart: false} as any);
      await view.loadGLB(glbBytes);
      const active = view.getActiveCompressionLoaders();
      const b = view.bounds;
      const sx = b.max[0] - b.min[0];
      const sy = b.max[1] - b.min[1];
      const sz = b.max[2] - b.min[2];
      assert(
        active.meshopt &&
          view.meshes.length === 1 &&
          Math.abs(sx - 1.0) < 0.02 &&
          Math.abs(sy - 2.0) < 0.02 &&
          Math.abs(sz - 3.0) < 0.02,
        `ThreeJsView decodes Rust-encoded EXT_meshopt_compression GLB offline under capabilities="none" (size=[${sx.toFixed(2)}, ${sy.toFixed(2)}, ${sz.toFixed(2)}])`,
      );
      view.dispose();
    }

    // 4. Offline extractMeshesFromGLB + glbToUSDZ (Quick Look AR path)
    {
      const glbBytes = decodeBase64(RUST_MESHOPT_BOX_GLB_B64);
      const parsed = parseGLB(glbBytes);
      const meshes = extractMeshesFromGLB(parsed);
      assert(
        meshes.length === 1 &&
          meshes[0]!.name === 'MeshoptBox' &&
          meshes[0]!.positions.length === 24 * 3 &&
          meshes[0]!.normals.length === 24 * 3 &&
          meshes[0]!.indices.length === 36,
        `extractMeshesFromGLB decodes meshopt bufferViews offline (verts=${meshes[0]?.positions.length}, tris=${(meshes[0]?.indices.length ?? 0) / 3})`,
      );
      // Verify decoded octahedral normals are unit-length
      const n = meshes[0]!.normals;
      let badNormal = false;
      for (let i = 0; i < n.length; i += 3) {
        const len = Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!);
        if (!Number.isFinite(len) || Math.abs(len - 1.0) > 0.05) badNormal = true;
      }
      assert(!badNormal, 'decoded OCTAHEDRAL meshopt normals are finite unit vectors');

      // Idempotency & fallback buffer / empty extension array cleanup
      assert(
        parsed.gltf.buffers.length === 1 &&
          !parsed.gltf.extensionsUsed?.includes('EXT_meshopt_compression') &&
          !parsed.gltf.extensionsRequired?.includes('EXT_meshopt_compression'),
        'decodeMeshoptBufferViews strips orphaned fallback buffers and meshopt extension entries',
      );
      assert(
        decodeMeshoptBufferViews(parsed.gltf, parsed) === false,
        'decodeMeshoptBufferViews is idempotent once extensions are stripped',
      );

      // Full USDZ transcode from raw compressed GLB bytes
      const usdz = glbToUSDZ(glbBytes);
      assert(
        usdz instanceof Uint8Array &&
          usdz.byteLength > 500 &&
          usdz[0] === 0x50 &&
          usdz[1] === 0x4b,
        `glbToUSDZ produces valid ZIP/USDZ (${usdz.byteLength} B) directly from meshopt-compressed GLB offline`,
      );

      // KHR_meshopt_compression alias + Uint8Array subarray with non-zero byteOffset + mixed uncompressed bufferView
      const parsedKhr = parseGLB(glbBytes);
      for (const bv of parsedKhr.gltf.bufferViews) {
        if (bv.extensions?.EXT_meshopt_compression) {
          bv.extensions = {KHR_meshopt_compression: bv.extensions.EXT_meshopt_compression};
        }
      }
      parsedKhr.gltf.extensionsUsed = ['KHR_meshopt_compression'];
      parsedKhr.gltf.extensionsRequired = ['KHR_meshopt_compression'];
      // Prepend 7 bytes padding + append 5-byte uncompressed bufferView to verify subarray + 4-byte alignment
      const rawBinBytes = new Uint8Array(parsedKhr.bin);
      const paddedBacking = new Uint8Array(7 + rawBinBytes.byteLength + 5);
      paddedBacking.set(rawBinBytes, 7);
      const sentinel = [0xde, 0xad, 0xbe, 0xef, 0x42];
      paddedBacking.set(sentinel, 7 + rawBinBytes.byteLength);
      parsedKhr.gltf.bufferViews.push({
        buffer: 0,
        byteOffset: rawBinBytes.byteLength,
        byteLength: 5,
      });
      const subView = paddedBacking.subarray(7, 7 + rawBinBytes.byteLength + 5);
      parsedKhr.bin = subView as unknown as ArrayBuffer;
      const didDecodeKhr = decodeMeshoptBufferViews(parsedKhr.gltf, parsedKhr);
      const uncompBv = parsedKhr.gltf.bufferViews[parsedKhr.gltf.bufferViews.length - 1];
      const outBytes = new Uint8Array(parsedKhr.bin as ArrayBuffer);
      const copiedSentinel = Array.from(
        outBytes.subarray(uncompBv.byteOffset, uncompBv.byteOffset + 5),
      );
      assert(
        didDecodeKhr &&
          parsedKhr.gltf.extensionsUsed === undefined &&
          parsedKhr.gltf.extensionsRequired === undefined &&
          uncompBv.byteOffset % 4 === 0 &&
          copiedSentinel.join(',') === sentinel.join(','),
        'KHR_meshopt_compression decodes cleanly from non-zero-offset subarray with mixed uncompressed bufferView & deletes empty extension arrays',
      );
    }

    // 5. Security & spec parameter validation in decodeMeshoptBufferViews
    {
      const rejectCases: Array<{name: string; gltf: any; binLen: number}> = [
        {
          name: 'invalid OCTAHEDRAL stride 12',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 48,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 0,
                    byteLength: 4,
                    byteStride: 12,
                    count: 4,
                    mode: 'ATTRIBUTES',
                    filter: 'OCTAHEDRAL',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
        {
          name: 'TRIANGLES count not multiple of 3',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 8,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 0,
                    byteLength: 4,
                    byteStride: 2,
                    count: 4,
                    mode: 'TRIANGLES',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
        {
          name: 'non-NONE filter on TRIANGLES mode',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 12,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 0,
                    byteLength: 4,
                    byteStride: 4,
                    count: 3,
                    mode: 'TRIANGLES',
                    filter: 'OCTAHEDRAL',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
        {
          name: 'non-numeric null count coercion',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 0,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 0,
                    byteLength: 0,
                    byteStride: 4,
                    count: null,
                    mode: 'ATTRIBUTES',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
        {
          name: 'out-of-bounds compressed slice',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 16,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 100,
                    byteLength: 20,
                    byteStride: 4,
                    count: 4,
                    mode: 'ATTRIBUTES',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
        {
          name: 'memory bomb count * stride > 128 MiB',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 200_000_000,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 0,
                    byteLength: 4,
                    byteStride: 16,
                    count: 10_000_000,
                    mode: 'ATTRIBUTES',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
      ];
      for (const tc of rejectCases) {
        let threw = false;
        try {
          decodeMeshoptBufferViews(tc.gltf, {bin: new ArrayBuffer(tc.binLen)});
        } catch {
          threw = true;
        }
        assert(threw, `decodeMeshoptBufferViews rejects ${tc.name}`);
      }

      // Valid count === 0 with omitted byteOffset & filter succeeds cleanly
      const zeroGltf: any = {
        buffers: [{byteLength: 0}],
        bufferViews: [
          {
            buffer: 0,
            byteLength: 0,
            extensions: {
              EXT_meshopt_compression: {
                buffer: 0,
                byteLength: 0,
                byteStride: 4,
                count: 0,
                mode: 'ATTRIBUTES',
              },
            },
          },
        ],
      };
      assert(
        decodeMeshoptBufferViews(zeroGltf, {bin: new ArrayBuffer(0)}) === true &&
          zeroGltf.bufferViews[0].byteLength === 0 &&
          !zeroGltf.bufferViews[0].extensions,
        'decodeMeshoptBufferViews handles count === 0 with omitted byteOffset/filter cleanly',
      );
    }

    // 6. Custom host decoder preservation, failed .ready fallback, & disable/enable toggling
    {
      disableOfflineMeshoptDecoder();
      assert(
        !isOfflineMeshoptDecoderEnabled() && ThreeLiveElement.meshoptDecoder === null,
        'disableOfflineMeshoptDecoder unregisters bundled decoder cleanly',
      );
      const custom = {ready: Promise.resolve(), customTag: true};
      ThreeLiveElement.meshoptDecoder = custom;
      await enableOfflineMeshoptDecoder();
      assert(
        ThreeLiveElement.meshoptDecoder === custom,
        'enableOfflineMeshoptDecoder respects existing host meshoptDecoder unless force=true',
      );
      await enableOfflineMeshoptDecoder({force: true});
      assert(
        ThreeLiveElement.meshoptDecoder === offlineMeshoptDecoder,
        'enableOfflineMeshoptDecoder({force: true}) replaces host meshoptDecoder',
      );

      // preload() awaits decoder.ready when not yet ready, skips when already ready
      const mgr = new CompressionLoaderManager();
      let resolved = false;
      ThreeLiveElement.meshoptDecoder = {
        ready: Promise.resolve().then(() => {
          resolved = true;
        }),
      };
      const p = mgr.preload({extensionsRequired: ['EXT_meshopt_compression']}, makeLockedHost());
      assert(p !== null, 'preload awaits pending in-memory meshoptDecoder.ready');
      await p;
      assert(resolved, 'preload resolved in-memory meshoptDecoder.ready without network');

      // Failed .ready on an OPTIONAL extension must NOT wire the broken decoder into GLTFLoader
      let wiredDecoder: unknown = 'UNSET';
      const fakeLoader = {
        setMeshoptDecoder(d: unknown) {
          wiredDecoder = d;
        },
      };
      ThreeLiveElement.meshoptDecoder = {
        supported: true,
        ready: Promise.reject(new Error('CSP blocked wasm')),
      };
      const optGltf = {extensionsUsed: ['EXT_meshopt_compression']};
      await mgr.preload(optGltf, makeLockedHost());
      mgr.prepareForGltf(optGltf, fakeLoader as any, {} as any, makeLockedHost());
      assert(
        wiredDecoder === null && !mgr.hasActiveMeshoptDecoder,
        'failed meshoptDecoder.ready on optional extension skips wiring so fallback buffer loads cleanly',
      );

      // Failed .ready on a REQUIRED extension rejects preload
      let reqRejected = false;
      try {
        await mgr.preload({extensionsRequired: ['KHR_meshopt_compression']}, makeLockedHost());
      } catch {
        reqRejected = true;
      }
      assert(reqRejected, 'failed meshoptDecoder.ready on required KHR_meshopt_compression rejects preload');
      mgr.dispose();
    }
  } finally {
    disableOfflineMeshoptDecoder();
    ThreeLiveElement.meshoptDecoder = null;
  }

  console.log(`=== Offline Meshopt tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
