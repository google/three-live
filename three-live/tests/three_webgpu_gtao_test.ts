/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview WebGPU screen-space AO (`webgpu-gtao.ts`) node graph:
 * depth-only prepass, per-render (not per-frame) AO refresh so same-tick
 * re-renders never composite stale AO, depth-guided denoise, and glass /
 * helper exclusion from the AO prepass (parity with the WebGL `GTAOPass`
 * provider). Pixel output is verified in headless Chrome.
 */

import * as assert from 'assert';
import * as THREE from 'three/webgpu';
import {NodeUpdateType} from 'three/tsl';
import {createWebGPUAOState, webgpuScreenSpaceAO} from '../src/webgpu-gtao';

let passed = 0;
function check(cond: unknown, msg: string): void {
  assert.ok(cond, msg);
  console.log(`   ✅ [PASS] ${msg}`);
  passed++;
}

console.log('=== Testing WebGPU screen-space AO graph ===');

// 1. Graph shape: depth-only prepass -> GTAO -> denoise, all per-render.
{
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  const s = createWebGPUAOState(scene, camera);
  check(s.scenePass.isPassNode && s.scenePass.scope === 'depth', 'AO prepass is depthPass() (PassNode.DEPTH)');
  check(
    s.scenePass.updateBeforeType === NodeUpdateType.RENDER &&
      s.aoNode.updateBeforeType === NodeUpdateType.RENDER &&
      s.denoiseNode.updateBeforeType === NodeUpdateType.RENDER,
    'depth prepass, GTAO, and denoise refresh on every render() call (no stale same-tick AO)',
  );
  check(
    s.denoiseNode.constructor?.type === 'DenoiseNode' || s.denoiseNode.type === 'DenoiseNode' ||
      s.denoiseNode.constructor?.name === 'DenoiseNode',
    'raw GTAO is smoothed by a depth-guided DenoiseNode',
  );
  check(
    s.denoiseNode.textureNode?.value === s.aoNode.getTextureNode().value,
    'denoise reads the GTAO output texture',
  );
  check(
    s.material.blending === THREE.CustomBlending && s.material.blendSrc === THREE.DstColorFactor &&
      s.material.blendDst === THREE.ZeroFactor && s.material.depthTest === false,
    'composite multiplies AO into the frame (DstColor x Zero, no depth test)',
  );
  s.material.dispose();
}

// 2. Provider hides glass/helpers only during the AO render, then restores them.
{
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  const box = new THREE.BoxGeometry(1, 1, 1);
  const wall = new THREE.Mesh(box, new THREE.MeshStandardMaterial());
  const glass = new THREE.Mesh(box, new THREE.MeshStandardMaterial({transparent: true, opacity: 0.2}));
  const leaves = new THREE.Mesh(
    box,
    new THREE.MeshStandardMaterial({transparent: true, opacity: 1, alphaTest: 0.5}),
  );
  const optOut = new THREE.Mesh(box, new THREE.MeshStandardMaterial());
  optOut.userData['noAO'] = true;
  const hiddenAlready = new THREE.Mesh(box, new THREE.MeshStandardMaterial({transparent: true, opacity: 0.1}));
  hiddenAlready.visible = false;
  scene.add(wall, glass, leaves, optOut, hiddenAlready);

  const seen: Array<Record<string, boolean>> = [];
  const fakeRenderer = {
    isWebGPURenderer: true,
    autoClear: true,
    render() {
      seen.push({
        wall: wall.visible,
        glass: glass.visible,
        leaves: leaves.visible,
        optOut: optOut.visible,
        autoClear: fakeRenderer.autoClear,
      });
    },
  };
  const viewer = {
    container: {getAttribute: (n: string) => (n === 'ambient-occlusion' ? 'gtao' : null)},
    bounds: {radius: 4},
  };
  const ok = webgpuScreenSpaceAO.render({
    viewer,
    renderer: fakeRenderer,
    scene,
    camera,
    width: 64,
    height: 64,
  });
  check(ok === true && seen.length === 1, 'provider renders the AO composite once per call');
  check(
    seen[0].wall && seen[0].leaves && !seen[0].glass && !seen[0].optOut && seen[0].autoClear === false,
    'glass and userData.noAO are hidden (opaque + alpha-tested foliage kept) during the AO render',
  );
  check(
    wall.visible && glass.visible && leaves.visible && optOut.visible && !hiddenAlready.visible &&
      fakeRenderer.autoClear === true,
    'visibility and autoClear are restored after the AO render',
  );

  webgpuScreenSpaceAO.render({viewer, renderer: fakeRenderer, scene, camera, width: 32, height: 32});
  check(seen.length === 2, 'a second same-tick render() re-runs the AO composite');
  webgpuScreenSpaceAO.dispose?.(viewer);
}

console.log(`\n🏆 three_webgpu_gtao_test: ${passed} assertions passed.`);
