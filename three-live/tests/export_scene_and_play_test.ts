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

import {packGLBDataToArrayBuffer, type GLBData} from '../src/glb-utils';
import {ThreeLiveElement} from '../src/three-live-element';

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

async function main(): Promise<void> {
  console.log('=== Testing exportScene() & play(options) Edge Cases ===');

  const bin = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const sampleGlbData: GLBData = {
    gltf: {
      asset: {version: '2.0'},
      buffers: [{byteLength: bin.byteLength}],
      materials: [
        {
          name: 'Mat0',
          pbrMetallicRoughness: {
            baseColorFactor: [0.5, 0.5, 0.5, 1],
            metallicFactor: 0.1,
            roughnessFactor: 0.9,
          },
        },
      ],
    },
    bin,
  };
  const sampleBuf = packGLBDataToArrayBuffer(sampleGlbData);

  // 1. Unloaded element rejects exportScene()
  {
    const el = new ThreeLiveElement();
    let threw = false;
    try {
      await el.exportScene();
    } catch {
      threw = true;
    }
    assert(threw, 'exportScene() rejects when no model is loaded');
  }

  // 2. GLBData export (default binary + binary: false with embedded base64 URI + live PBR material sync)
  {
    const el = new ThreeLiveElement() as any;
    el.currentModel = sampleGlbData;
    el.viewer = {
      getModelMaterials: () => [
        {
          pbrMetallicRoughness: {
            baseColorFactor: [1, 0, 0, 1],
            metallicFactor: 0.8,
            roughnessFactor: 0.2,
          },
        },
      ],
    };

    const glbBlob = await el.exportScene();
    assert(
      glbBlob.type === 'model/gltf-binary' && glbBlob.size > 40,
      'exportScene() defaults to valid model/gltf-binary Blob',
    );
    const hdr = new Uint8Array(await glbBlob.slice(0, 4).arrayBuffer());
    assert(
      String.fromCharCode(...hdr) === 'glTF',
      'exportScene() binary Blob starts with glTF magic header',
    );

    const jsonBlob = await el.exportScene({binary: false});
    assert(
      jsonBlob.type === 'model/gltf+json',
      'exportScene({binary: false}) returns model/gltf+json MIME type',
    );
    const parsed = JSON.parse(await jsonBlob.text());
    assert(
      parsed?.asset?.version === '2.0' &&
        typeof parsed?.buffers?.[0]?.uri === 'string' &&
        parsed.buffers[0].uri.startsWith('data:application/octet-stream;base64,'),
      'exportScene({binary: false}) embeds binary buffer as base64 data URI',
    );
    assert(
      parsed?.materials?.[0]?.pbrMetallicRoughness?.baseColorFactor?.[0] === 1 &&
        parsed?.materials?.[0]?.pbrMetallicRoughness?.metallicFactor === 0.8 &&
        parsed?.materials?.[0]?.pbrMetallicRoughness?.roughnessFactor === 0.2,
      'exportScene() syncs live runtime PBR material edits from viewer.getModelMaterials()',
    );
  }

  // 3. ArrayBuffer & Uint8Array currentModel with {binary: false} produces valid JSON (never raw GLB bytes)
  {
    const el = new ThreeLiveElement() as any;
    el.currentModel = sampleBuf;
    const jsonBlob = await el.exportScene({binary: false});
    const parsed = JSON.parse(await jsonBlob.text());
    assert(
      jsonBlob.type === 'model/gltf+json' && parsed?.asset?.version === '2.0',
      'exportScene({binary: false}) normalizes ArrayBuffer currentModel into valid glTF JSON',
    );

    el.currentModel = new Uint8Array(sampleBuf);
    const jsonBlob2 = await el.exportScene({binary: false});
    const parsed2 = JSON.parse(await jsonBlob2.text());
    assert(
      parsed2?.asset?.version === '2.0',
      'exportScene({binary: false}) normalizes Uint8Array currentModel into valid glTF JSON',
    );
  }

  // 4. play(options) forwards repetitions & pingpong to viewer.playAnimation
  {
    const el = new ThreeLiveElement() as any;
    el.getAttribute = () => null;
    let received: any = null;
    el.viewer = {
      playAnimation(name?: string, opts?: any) {
        received = {name, opts};
      },
    };
    el.play({repetitions: 2, pingpong: true});
    assert(
      received?.opts?.repetitions === 2 && received?.opts?.pingpong === true,
      'el.play({repetitions, pingpong}) forwards options to viewer.playAnimation()',
    );
  }

  console.log(`exportScene & play tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
