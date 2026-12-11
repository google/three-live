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
import {
  computeContactShadowLayout,
  StudioContactShadow,
} from '../src/contact-shadow';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';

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

function makeMockRenderer() {
  let currentTarget: THREE.WebGLRenderTarget | null = null;
  let clearColor = new THREE.Color(0, 0, 0);
  let clearAlpha = 0;
  let viewport = new THREE.Vector4(0, 0, 640, 480);
  let scissor = new THREE.Vector4(0, 0, 640, 480);
  let scissorTest = false;
  let renderCalls = 0;
  return {
    autoClear: true,
    shadowMap: {enabled: false, type: THREE.PCFSoftShadowMap, autoUpdate: false, needsUpdate: false},
    getRenderTarget: () => currentTarget,
    setRenderTarget: (rt: THREE.WebGLRenderTarget | null) => {
      currentTarget = rt;
    },
    getClearColor: (out: THREE.Color) => out.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: (c: THREE.Color | number, a = 1) => {
      clearColor = c instanceof THREE.Color ? c.clone() : new THREE.Color(c);
      clearAlpha = a;
    },
    getViewport: (out: THREE.Vector4) => out.copy(viewport),
    setViewport: (v: THREE.Vector4) => {
      if (v instanceof THREE.Vector4) viewport.copy(v);
    },
    getScissor: (out: THREE.Vector4) => out.copy(scissor),
    setScissor: (v: THREE.Vector4) => {
      if (v instanceof THREE.Vector4) scissor.copy(v);
    },
    getScissorTest: () => scissorTest,
    setScissorTest: (v: boolean) => {
      scissorTest = v;
    },
    clear: () => {},
    render: () => {
      renderCalls++;
    },
    getRenderCalls: () => renderCalls,
  };
}

function makeMockContainer() {
  return {
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute: () => {},
    removeAttribute: () => {},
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
  console.log('=== Testing Studio Contact Shadows ===');

  // 1. Pure layout calculation
  {
    const bounds = {
      min: [-1, 0, -0.5] as const,
      max: [1, 2, 0.5] as const,
      center: [0, 1, 0] as const,
      radius: 1.5,
    };
    const crisp = computeContactShadowLayout(bounds, 1.0, 0.0);
    const soft = computeContactShadowLayout(bounds, 1.0, 1.0);
    assert(crisp.floorY < bounds.min[1], 'floorY sits slightly below bounds.min[1]');
    assert(soft.halfWidth > crisp.halfWidth, 'higher softness expands shadow footprint');
    assert(soft.blurRadiusPx > crisp.blurRadiusPx, 'higher softness increases blur radius');
    assert(
      Math.abs(crisp.centerX) < 1e-6 && Math.abs(crisp.centerZ) < 1e-6,
      'shadow plane centers on model XZ midpoint',
    );
    const clamped = computeContactShadowLayout(bounds, 99, -5);
    assert(clamped.opacity <= 0.9, 'opacity caps at <= 0.9 even for extreme intensity');
    assert(clamped.blurRadiusPx > 0, 'negative softness clamps cleanly to 0');
  }

  // 2. StudioContactShadow bake caching, invalidation, AR suppression, scene purity
  {
    const shadow = new StudioContactShadow();
    const renderer = makeMockRenderer();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    const scene = new THREE.Scene();
    const modelRoot = new THREE.Group();
    const boxMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial(),
    );
    modelRoot.add(boxMesh);
    scene.add(modelRoot);
    const siblingLight = new THREE.DirectionalLight(0xffffff, 1);
    scene.add(siblingLight);
    scene.updateMatrixWorld(true);

    const bounds = {
      min: [-0.5, -0.5, -0.5] as const,
      max: [0.5, 0.5, 0.5] as const,
      center: [0, 0, 0] as const,
      radius: 0.866,
    };

    // Disabled by default (intensity === 0)
    const renderedOff = shadow.render(
      renderer as unknown as THREE.WebGLRenderer,
      camera,
      scene,
      modelRoot,
      bounds,
      true,
      false,
    );
    assert(!renderedOff, 'does not render when intensity === 0');
    assert(shadow.totalBakeCount === 0, 'zero bakes when disabled');
    assert(renderer.getRenderCalls() === 0, 'zero renderer.render calls when disabled');

    // Enable shadow -> bakes once
    shadow.setParams(1.0, 0.8);
    const childrenBefore = scene.children.length;
    const renderedOn = shadow.render(
      renderer as unknown as THREE.WebGLRenderer,
      camera,
      scene,
      modelRoot,
      bounds,
      true,
      false,
    );
    assert(renderedOn, 'renders when intensity > 0');
    assert(shadow.totalBakeCount === 1, 'bakes once on initial render');
    assert(
      scene.children.length === childrenBefore,
      'viewer.scene remains pure (shadow catcher lives in isolated shadowScene)',
    );
    assert(siblingLight.visible === true, 'sibling visibility restored after bake');
    assert(renderer.getRenderTarget() === null, 'renderTarget restored after bake');

    // Static re-render + turntable rotation -> 0 rebakes
    modelRoot.rotation.y = Math.PI / 3;
    modelRoot.updateMatrixWorld(true);
    shadow.render(
      renderer as unknown as THREE.WebGLRenderer,
      camera,
      scene,
      modelRoot,
      bounds,
      true,
      false,
    );
    assert(
      shadow.totalBakeCount === 1,
      'turntable rotation reuses baked shadow with 0 extra bakes',
    );

    // Intensity-only tweak -> 0 rebakes
    shadow.setParams(0.6);
    shadow.render(
      renderer as unknown as THREE.WebGLRenderer,
      camera,
      scene,
      modelRoot,
      bounds,
      true,
      false,
    );
    assert(shadow.totalBakeCount === 1, 'intensity-only change updates opacity without rebaking');

    // Softness change -> triggers rebake
    shadow.setParams(0.6, 0.2);
    shadow.render(
      renderer as unknown as THREE.WebGLRenderer,
      camera,
      scene,
      modelRoot,
      bounds,
      true,
      false,
    );
    assert(shadow.totalBakeCount === 2, 'softness change triggers rebake');

    // Explicit invalidate -> triggers rebake
    shadow.invalidate();
    shadow.render(
      renderer as unknown as THREE.WebGLRenderer,
      camera,
      scene,
      modelRoot,
      bounds,
      true,
      false,
    );
    assert(shadow.totalBakeCount === 3, 'invalidate() triggers rebake');

    // AR suppression & empty scene suppression
    const renderedAR = shadow.render(
      renderer as unknown as THREE.WebGLRenderer,
      camera,
      scene,
      modelRoot,
      bounds,
      true,
      true,
    );
    assert(!renderedAR, 'automatically suppresses contact shadow in AR mode');
    const renderedEmpty = shadow.render(
      renderer as unknown as THREE.WebGLRenderer,
      camera,
      scene,
      modelRoot,
      bounds,
      false,
      false,
    );
    assert(!renderedEmpty, 'skips contact shadow when scene has no meshes');

    shadow.dispose();
    boxMesh.geometry.dispose();
    boxMesh.material.dispose();
  }

  // 3. ThreeJsView integration (default opt-in off, setShadow, turntable, setNodeTransform)
  {
    const container = makeMockContainer();
    const canvas = makeMockCanvas();
    const view = new ThreeJsView(container, canvas, {});

    // Attach mock render target APIs onto the fallback headless renderer so bake runs
    const mockR = makeMockRenderer();
    Object.assign(view.renderer as unknown as Record<string, unknown>, {
      getRenderTarget: mockR.getRenderTarget,
      setRenderTarget: mockR.setRenderTarget,
      getClearColor: mockR.getClearColor,
      getClearAlpha: mockR.getClearAlpha,
      setClearColor: mockR.setClearColor,
      getViewport: mockR.getViewport,
      setViewport: mockR.setViewport,
      getScissor: mockR.getScissor,
      setScissor: mockR.setScissor,
      getScissorTest: mockR.getScissorTest,
      setScissorTest: mockR.setScissorTest,
      clear: mockR.clear,
    });

    const scene = new THREE.Scene();
    const cube = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0x3b82f6}),
    );
    cube.name = 'hero_cube';
    cube.position.y = 0.5;
    scene.add(cube);
    const glb = sceneToGLB(scene);
    await view.loadGLB(glb);

    assert(
      view.getShadowIntensity() === 0 && view.getContactShadowBakeCount() === 0,
      'ThreeJsView defaults to shadow-intensity=0 with 0 contact shadow bakes',
    );

    const sceneChildCountBefore = view.scene.children.length;
    view.setShadow(1.0, 0.85);
    view.render();
    assert(
      view.getContactShadowBakeCount() === 1,
      'setShadow(1.0, 0.85) bakes studio contact shadow on render',
    );
    assert(
      view.scene.children.length === sceneChildCountBefore,
      'contact shadow does not pollute ThreeJsView.scene.children',
    );

    view.turntableRotation = 0.75;
    view.render();
    assert(
      view.getContactShadowBakeCount() === 1,
      'turntable rotation on ThreeJsView causes 0 contact shadow rebakes',
    );

    view.setNodeTransform('hero_cube', {position: [0, 0.7, 0]});
    assert(
      view.getContactShadowBakeCount() === 2,
      'setNodeTransform invalidates and rebakes contact shadow',
    );

    view.setShadow(0);
    view.render();
    assert(
      view.getContactShadowBakeCount() === 2,
      'setShadow(0) disables contact shadow with no further bakes',
    );

    view.dispose();
  }

  console.log(`=== Contact Shadow tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
