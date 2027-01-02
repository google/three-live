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
import {packGLBDataToArrayBuffer, type GLBData} from '../src/glb-utils';
import {ThreeJsView} from '../src/three-js-view';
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

  // 5. ThreeJsView.playAnimation preserves scrubbed currentTime on resume & evaluateAnimation honors animationName
  {
    const root = new THREE.Group();
    const box = new THREE.Object3D();
    box.name = 'Gear';
    root.add(box);
    const clipA = new THREE.AnimationClip('Drive', 4.0, [
      new THREE.NumberKeyframeTrack('Gear.position[x]', [0, 4], [0, 4]),
    ]);
    const clipB = new THREE.AnimationClip('Slow', 10.0, [
      new THREE.NumberKeyframeTrack('Gear.position[x]', [0, 10], [0, 10]),
    ]);
    const mixer = new THREE.AnimationMixer(root);
    const view: any = Object.create(ThreeJsView.prototype);
    view.gltfRoot = root;
    view.mixer = mixer;
    view.threeClips = [clipA, clipB];
    view.activeAction = null;
    view.animationName = 'Slow';
    view.animationTimeScale = 1;
    view.animationCurrentTimeSec = 0;
    view.playingAnimation = false;
    view.pointerAnimPlayer = null;
    view.clampedAnims = null;
    view.extraModels = [];
    view.hasActiveInteractivityPlugin = () => false;
    view.superseded = () => false;
    view.syncClipsToGltf = () => {};
    view.syncWorldMatrices = () => {};
    view.invalidateShadowMap = () => {};
    view.requestRender = () => {};
    view.render = () => {};

    // Scrubbing while paused with animationName='Slow' evaluates 'Slow' (not clips[0]) AND updates node transform.
    view.evaluateAnimation(2.5);
    assert(
      view.activeAction?.getClip?.()?.name === 'Slow' &&
        Math.abs(view.activeAction.time - 2.5) < 1e-6 &&
        Math.abs(box.position.x - 2.5) < 1e-6,
      'evaluateAnimation while paused evaluates selected animationName clip and updates transform',
    );

    // M4: Paused setAnimationName('Drive') -> evaluateAnimation(2.0) activates the new clip and updates box.position.x.
    view.setAnimationName('Drive');
    view.evaluateAnimation(2.0);
    assert(
      view.activeAction?.getClip?.()?.name === 'Drive' && Math.abs(box.position.x - 2.0) < 1e-6,
      'paused setAnimationName + evaluateAnimation activates new action and updates transform',
    );

    // M3: Resuming looping playback after enabled=false re-enables the action and preserves scrubbed time.
    view.activeAction.enabled = false;
    view.playAnimation('Drive');
    assert(
      view.playingAnimation === true &&
        view.activeAction.enabled === true &&
        Math.abs(view.activeAction.time - 2.0) < 1e-6,
      'playAnimation (loop) re-enables action and resumes from scrubbed time',
    );

    // M3: Pingpong mid-flight pause/resume preserves loop state without resetting time or direction.
    view.playAnimation('Drive', {repetitions: 2, pingpong: true});
    mixer.update(5.0); // 1s into reverse leg (time=1.0, rendered x=3.0 on 4s clip)
    const xBeforePause = box.position.x;
    view.pauseAnimation();
    view.playAnimation('Drive', {repetitions: 2, pingpong: true});
    mixer.update(0);
    assert(
      Math.abs(box.position.x - xBeforePause) < 1e-5,
      'playAnimation (pingpong) preserves reverse leg across pause/resume without teleporting',
    );

    // One-shot resume mid-clip preserves scrubbed time; one-shot at clip end restarts at 0.
    view.pauseAnimation();
    view.setAnimationName('Slow');
    view.evaluateAnimation(4.0);
    view.playAnimation('Slow', {repetitions: 1});
    assert(
      Math.abs(view.activeAction.time - 4.0) < 1e-6,
      'playAnimation (repetitions: 1) preserves mid-clip scrubbed time',
    );
    view.pauseAnimation();
    view.evaluateAnimation(10.0);
    view.playAnimation('Slow', {repetitions: 1});
    assert(
      Math.abs(view.activeAction.time - 0) < 1e-6,
      'playAnimation (repetitions: 1) restarts from 0 when already at end of clip',
    );

    // m7: Negative timeScale one-shot near 0 restarts from duration.
    view.pauseAnimation();
    view.animationTimeScale = -1;
    view.evaluateAnimation(1e-5);
    view.playAnimation('Slow', {repetitions: 1});
    assert(
      Math.abs(view.activeAction.time - 10.0) < 1e-6,
      'playAnimation (reverse repetitions: 1) restarts from duration when within 1e-4 of 0',
    );
  }

  console.log(`exportScene & play tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
