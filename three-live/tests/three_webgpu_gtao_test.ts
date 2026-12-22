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
import {createWebGPUAOState, getWebGPUAOState, webgpuScreenSpaceAO} from '../src/webgpu-gtao';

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
      s.denoiseNode.updateBeforeType === NodeUpdateType.RENDER &&
      s.denoisePass?.updateBeforeType === NodeUpdateType.RENDER,
    'depth prepass, GTAO, denoise, and RTT denoise pass refresh on every render() call (no stale same-tick AO)',
  );
  check(
    Boolean(s.denoisePass?.isRTTNode) &&
      s.denoisePass.renderTarget?.texture?.format === THREE.RedFormat &&
      s.denoisePass.renderTarget?.texture?.type === THREE.UnsignedByteType,
    'denoise is rendered into an R8 RTTNode so half-res cuts denoise shading work by 4x',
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
  s.denoisePass?.dispose?.();
  s.denoiseNode?.dispose?.();
  s.aoNode?.dispose?.();
  s.scenePass?.dispose?.();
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

  // 3. Resolution scaling: low & medium (default) scale depth/AO/denoise to 0.5x (never 0.25x); high -> 1x.
  const stMed = getWebGPUAOState(viewer)!;
  check(
    stMed.scenePass.getResolutionScale() === 0.5 &&
      stMed.aoNode.resolutionScale === 0.5 &&
      stMed.denoisePass?.getResolutionScale() === 0.5,
    'default medium quality scales scenePass, aoNode, and denoisePass to 0.5x',
  );
  stMed.scenePass.setSize(1920, 1080);
  stMed.aoNode.setSize(1920, 1080);
  stMed.denoisePass.setSize(1920, 1080);
  check(
    stMed.scenePass.renderTarget.width === 960 &&
      stMed.scenePass.renderTarget.height === 540 &&
      stMed.aoNode._aoRenderTarget.width === 960 &&
      stMed.aoNode._aoRenderTarget.height === 540 &&
      stMed.denoisePass.renderTarget.width === 960 &&
      stMed.denoisePass.renderTarget.height === 540 &&
      stMed.aoNode._resolutionScale?.value === 1,
    'all three targets allocate exact 960x540 for 1920x1080 and keep aoNode._resolutionScale=1 (1:1 depth, no 2x2 gather bias)',
  );

  // 4. M8a: 0px drawing buffer skips AO cleanly; 1px dimension clamps scale to 1 (no 0px texture).
  let dbW = 0;
  let dbH = 100;
  let guardRenders = 0;
  const sizedRenderer = {
    isWebGPURenderer: true,
    autoClear: true,
    getDrawingBufferSize: (t: {set(w: number, h: number): unknown}) => t.set(dbW, dbH),
    render() {
      guardRenders++;
    },
  };
  check(
    webgpuScreenSpaceAO.render({viewer, renderer: sizedRenderer, scene, camera, width: 100, height: 100}) === false &&
      guardRenders === 0,
    '0px drawing buffer skips AO render without allocating 0px targets',
  );
  dbW = 1;
  dbH = 100;
  check(
    webgpuScreenSpaceAO.render({viewer, renderer: sizedRenderer, scene, camera, width: 1, height: 100}) === true &&
      stMed.scenePass.getResolutionScale() === 1 &&
      stMed.aoNode.resolutionScale === 1 &&
      stMed.denoisePass.getResolutionScale() === 1,
    '1px drawing buffer forces scale=1 so Math.floor(dim * 0.5) never produces a 0px texture',
  );

  // 5. M9: scenePass.updateBefore executes at most 1x per webgpuScreenSpaceAO.render()
  //    (across nested denoisePass + aoNode renderIds), and refreshes on back-to-back calls.
  const passProto = Object.getPrototypeOf(stMed.scenePass);
  const origProtoUpdateBefore = passProto.updateBefore;
  let depthPrepassCalls = 0;
  passProto.updateBefore = () => {
    depthPrepassCalls++;
  };
  const dedupViewer = {
    container: {getAttribute: (n: string) => (n === 'ambient-occlusion' ? 'gtao' : null)},
    bounds: {radius: 4},
  };
  try {
    const nestedRenderer = {
      isWebGPURenderer: true,
      autoClear: true,
      getDrawingBufferSize: (t: {set(w: number, h: number): unknown}) => t.set(1280, 720),
      render() {
        const s = getWebGPUAOState(dedupViewer)!;
        // Simulate nested denoisePass (renderId N+1) and aoNode (renderId N+2) triggers.
        s.scenePass.updateBefore({renderId: 1});
        s.scenePass.updateBefore({renderId: 2});
      },
    };
    webgpuScreenSpaceAO.render({viewer: dedupViewer, renderer: nestedRenderer, scene, camera, width: 1280, height: 720});
    check(
      depthPrepassCalls === 1,
      `nested denoisePass + aoNode updateBefore triggers run scenePass only 1x per AO render (got ${depthPrepassCalls})`,
    );
    // Back-to-back same-tick AO render (e.g. supersampled capture) refreshes cleanly.
    webgpuScreenSpaceAO.render({viewer: dedupViewer, renderer: nestedRenderer, scene, camera, width: 2560, height: 1440});
    check(
      depthPrepassCalls === 2,
      `second back-to-back same-tick AO render refreshes scenePass (got ${depthPrepassCalls})`,
    );
  } finally {
    passProto.updateBefore = origProtoUpdateBefore;
    webgpuScreenSpaceAO.dispose?.(dedupViewer);
  }

  let quality = 'low';
  const qViewer = {
    container: {
      getAttribute: (n: string) =>
        n === 'ambient-occlusion' ? 'gtao' : n === 'ambient-occlusion-quality' ? quality : null,
    },
    bounds: {radius: 4},
  };
  webgpuScreenSpaceAO.render({viewer: qViewer, renderer: fakeRenderer, scene, camera, width: 1920, height: 1080});
  const stQ = getWebGPUAOState(qViewer)!;
  check(
    stQ.scenePass.getResolutionScale() === 0.5 &&
      stQ.aoNode.resolutionScale === 0.5 &&
      stQ.denoisePass?.getResolutionScale() === 0.5,
    'low quality scales scenePass, aoNode, and denoisePass to 0.5x',
  );
  quality = 'high';
  webgpuScreenSpaceAO.render({viewer: qViewer, renderer: fakeRenderer, scene, camera, width: 1920, height: 1080});
  check(
    stQ.scenePass.getResolutionScale() === 1 &&
      stQ.aoNode.resolutionScale === 1 &&
      stQ.denoisePass?.getResolutionScale() === 1 &&
      stQ.scenePass.updateBeforeType === NodeUpdateType.RENDER &&
      stQ.aoNode.updateBeforeType === NodeUpdateType.RENDER &&
      stQ.denoiseNode.updateBeforeType === NodeUpdateType.RENDER &&
      stQ.denoisePass?.updateBeforeType === NodeUpdateType.RENDER,
    'high quality restores 1.0x across all three stages while preserving NodeUpdateType.RENDER',
  );
  stQ.scenePass.setSize(1920, 1080);
  stQ.aoNode.setSize(1920, 1080);
  stQ.denoisePass.setSize(1920, 1080);
  check(
    stQ.scenePass.renderTarget.width === 1920 &&
      stQ.aoNode._aoRenderTarget.width === 1920 &&
      stQ.denoisePass.renderTarget.width === 1920,
    'high quality allocates full 1920x1080 backing dimensions',
  );

  // F5c adaptive Tier 1: forceHalfRes drops high-quality AO to 0.5x without changing compiled samples (16).
  webgpuScreenSpaceAO.render({
    viewer: qViewer,
    renderer: fakeRenderer,
    scene,
    camera,
    width: 1920,
    height: 1080,
    forceHalfRes: true,
  });
  check(
    stQ.scenePass.getResolutionScale() === 0.5 &&
      stQ.aoNode.resolutionScale === 0.5 &&
      stQ.denoisePass?.getResolutionScale() === 0.5 &&
      stQ.aoNode.samples.value === 16,
    'F5c: forceHalfRes scales high-quality WebGPU GTAO to 0.5x without altering samples (16)',
  );
  webgpuScreenSpaceAO.render({
    viewer: qViewer,
    renderer: fakeRenderer,
    scene,
    camera,
    width: 1920,
    height: 1080,
    resolutionScale: 0.25,
    intensityScale: 0.5,
  });
  check(
    stQ.scenePass.getResolutionScale() === 0.25 &&
      stQ.aoNode.resolutionScale === 0.25 &&
      stQ.denoisePass?.getResolutionScale() === 0.25 &&
      stQ.intensity.value === 0.5 &&
      stQ.aoNode.samples.value === 16,
    'F5c: resolutionScale=0.25 & intensityScale=0.5 scale WebGPU GTAO to quarter-res and half intensity without altering samples',
  );
  webgpuScreenSpaceAO.render({
    viewer: qViewer,
    renderer: fakeRenderer,
    scene,
    camera,
    width: 1920,
    height: 1080,
    forceHalfRes: false,
  });
  check(
    stQ.scenePass.getResolutionScale() === 1 &&
      stQ.aoNode.resolutionScale === 1 &&
      stQ.denoisePass?.getResolutionScale() === 1 &&
      stQ.aoNode.samples.value === 16,
    'F5c: clearing forceHalfRes restores 1.0x high-quality WebGPU GTAO with samples=16',
  );

  webgpuScreenSpaceAO.dispose?.(qViewer);
  webgpuScreenSpaceAO.dispose?.(viewer);
}

// 7. Screen-space contact shadows reuse scenePass depth and lazily allocate csQuad
{
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight(0xffffff, 2.5);
  sun.castShadow = true;
  sun.position.set(3, 4, 0);
  sun.updateMatrixWorld(true);
  sun.target.updateMatrixWorld(true);
  scene.add(sun, sun.target);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.updateMatrixWorld(true);

  const probe = createWebGPUAOState(scene, camera);
  const passProto = Object.getPrototypeOf(probe.scenePass);
  const origProtoUpdateBefore = passProto.updateBefore;
  probe.denoisePass?.dispose?.();
  probe.denoiseNode?.dispose?.();
  probe.aoNode?.dispose?.();
  probe.scenePass?.dispose?.();
  probe.material.dispose();

  const renderedMats: unknown[] = [];
  let depthRuns = 0;
  passProto.updateBefore = () => {
    depthRuns++;
  };
  const csViewer = {
    container: {
      getAttribute: (n: string) =>
        n === 'screen-space-contact-shadows'
          ? 'on'
          : n === 'screen-space-contact-shadow-distance'
            ? '0.4m'
            : n === 'screen-space-contact-shadow-intensity'
              ? '0.6'
              : null,
    },
    bounds: {radius: 5},
  };
  const fakeRenderer = {
    isWebGPURenderer: true,
    autoClear: true,
    getDrawingBufferSize(out: THREE.Vector2) {
      return out.set(1280, 720);
    },
    render(mesh: {material?: unknown}) {
      renderedMats.push(mesh?.material);
      const st = getWebGPUAOState(csViewer);
      if (st) st.scenePass.updateBefore({renderId: renderedMats.length});
    },
  };
  try {
    // Contact-shadows-only skips GTAO quad and builds lazy csQuad.
    const ranOnly = webgpuScreenSpaceAO.render({
      viewer: csViewer,
      renderer: fakeRenderer,
      scene,
      camera,
      width: 1280,
      height: 720,
    });
    const stCs = getWebGPUAOState(csViewer)!;
    check(
      ranOnly &&
        Boolean(stCs?.csQuad) &&
        renderedMats.length === 1 &&
        renderedMats[0] === stCs.csMaterial &&
        depthRuns === 1,
      'WebGPU contact-shadows-only renders csQuad once without running GTAO quad',
    );
    check(
      Math.abs(stCs.csParams.value.x - 0.4) < 1e-6 &&
        Math.abs(stCs.csParams.value.y - 0.6) < 1e-6 &&
        stCs.csParams.value.z === 8 &&
        Math.abs(stCs.csLightDir.value.x - 0.6) < 1e-6 &&
        Math.abs(stCs.csLightDir.value.y - 0.8) < 1e-6 &&
        Math.abs(stCs.csDepthTexel.value.x - 1 / 1280) < 1e-9 &&
        Math.abs(stCs.csDepthTexel.value.y - 1 / 720) < 1e-9,
      'WebGPU contact-shadow uniforms receive distance, intensity, steps, view-space lightDir, and depth texel size',
    );

    // Combined GTAO + contact shadows at default medium (0.5x halfRes) updates csDepthTexel to 1/640 x 1/360.
    csViewer.container = {
      getAttribute: (n: string) =>
        n === 'ambient-occlusion'
          ? 'gtao'
          : n === 'screen-space-contact-shadows'
            ? 'on'
            : null,
    };
    webgpuScreenSpaceAO.render({
      viewer: csViewer,
      renderer: fakeRenderer,
      scene,
      camera,
      width: 1280,
      height: 720,
    });
    check(
      Math.abs(stCs.csDepthTexel.value.x - 1 / 640) < 1e-9 &&
        Math.abs(stCs.csDepthTexel.value.y - 1 / 360) < 1e-9,
      'WebGPU GTAO medium (halfRes) passes 0.5x depth texel step to contact-shadow normal reconstruction',
    );

    // Combined GTAO + contact shadows renders both quads while deduplicating scenePass to 1x.
    renderedMats.length = 0;
    depthRuns = 0;
    csViewer.container = {
      getAttribute: (n: string) =>
        n === 'ambient-occlusion'
          ? 'gtao'
          : n === 'screen-space-contact-shadows'
            ? 'on'
            : n === 'ambient-occlusion-quality'
              ? 'high'
              : null,
    };
    webgpuScreenSpaceAO.render({
      viewer: csViewer,
      renderer: fakeRenderer,
      scene,
      camera,
      width: 1280,
      height: 720,
    });
    check(
      renderedMats.length === 2 &&
        renderedMats[0] === stCs.material &&
        renderedMats[1] === stCs.csMaterial &&
        depthRuns === 1 &&
        stCs.csParams.value.z === 12,
      'WebGPU GTAO + contact shadows share one deduplicated depth prepass and use 12 steps on high quality',
    );
    webgpuScreenSpaceAO.dispose?.(csViewer);
  } finally {
    passProto.updateBefore = origProtoUpdateBefore;
  }
}

console.log(`\n🏆 three_webgpu_gtao_test: ${passed} assertions passed.`);
