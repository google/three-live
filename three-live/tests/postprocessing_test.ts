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
  HOST_BLOOM_DEFAULT_RADIUS,
  HOST_BLOOM_DEFAULT_THRESHOLD,
} from '../src/constants';
import {getSharedRegistry} from '../src/plugin';
import {
  computeOutlineClipOffset,
  evaluateKawaseBloom,
  isHostOutlineStagingMesh,
  parseHexRgb,
  parseHostOutlineAttribute,
  resolveMeshOutline,
  resolveViewerBloom,
} from '../src/postprocessing';
import {installPostProcessing} from '../src/postprocessing-plugin';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import * as THREE from 'three';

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

function approx(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

function makeMockContainer(attrs: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(attrs));
  return {
    getAttribute: (k: string) => (map.has(k) ? map.get(k)! : null),
    hasAttribute: (k: string) => map.has(k),
    setAttribute: (k: string, v: string) => map.set(k, v),
    removeAttribute: (k: string) => map.delete(k),
    getBoundingClientRect: () => ({width: 640, height: 480}),
    appendChild: () => {},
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
  console.log('=== Testing ThreeJsView Post-Processing (Bloom & Outline) ===');

  // 1. parseHexRgb
  {
    const [r1, g1, b1] = parseHexRgb('#ff0080');
    assert(
      approx(r1, 1) && approx(g1, 0) && approx(b1, 128 / 255),
      'parseHexRgb parses 6-digit hex',
    );
    const [r2, g2, b2] = parseHexRgb('#0f8');
    assert(
      approx(r2, 0) && approx(g2, 1) && approx(b2, 0x88 / 255),
      'parseHexRgb parses 3-digit hex',
    );
    const [r3, g3, b3] = parseHexRgb('invalid', [0.1, 0.2, 0.3]);
    assert(
      approx(r3, 0.1) && approx(g3, 0.2) && approx(b3, 0.3),
      'parseHexRgb uses fallback on invalid input',
    );
  }

  // 2. evaluateKawaseBloom
  {
    const zero = evaluateKawaseBloom([1, 1, 1], 0, 0.8);
    assert(zero[0] === 0 && zero[1] === 0 && zero[2] === 0, 'strength=0 yields zero bloom');
    const below = evaluateKawaseBloom([0.2, 0.2, 0.2], 0.5, 0.8, 0.5);
    assert(below[0] === 0 && below[1] === 0 && below[2] === 0, 'dark sample below soft knee yields zero bloom');
    const bright = evaluateKawaseBloom([1.0, 0.5, 0.2], 0.5, 0.6, 0.5);
    assert(bright[0] > 0.1 && bright[0] > bright[1] && bright[1] > bright[2], 'bright sample preserves chromatic ratio');
  }

  // 3. computeOutlineClipOffset
  {
    const [dx, dy] = computeOutlineClipOffset([1, 0], 2.0, 4, [640, 480]);
    assert(
      approx(dx, (4 * 2.0 * 2.0) / 640) && approx(dy, 0),
      'computeOutlineClipOffset scales pixels into NDC/clip space',
    );
    const [zdx, zdy] = computeOutlineClipOffset([0, 0], 2.0, 4, [640, 480]);
    assert(zdx === 0 && zdy === 0, 'degenerate normal yields zero clip offset');
  }

  // 4. parseHostOutlineAttribute & isHostOutlineStagingMesh
  {
    assert(parseHostOutlineAttribute(null, '#38bdf8') === null, 'null outline attr returns null');
    assert(parseHostOutlineAttribute('false', '#38bdf8') === null, 'outline="false" returns null');
    assert(parseHostOutlineAttribute('0', '#38bdf8') === null, 'outline="0" returns null');
    assert(parseHostOutlineAttribute('none', '#38bdf8') === null, 'outline="none" returns null');

    const empty = parseHostOutlineAttribute('', '#ff0066');
    assert(
      empty !== null && empty.color === '#ff0066' && approx(empty.thickness, 3.5) && !empty.pulse,
      'bare outline attr inherits outline-color and default thickness',
    );

    const parsed = parseHostOutlineAttribute('#22c55e 5 pulse', '#38bdf8');
    assert(
      parsed !== null && parsed.color === '#22c55e' && approx(parsed.thickness, 5) && parsed.pulse === true,
      'outline attr parses hex color, px thickness, and pulse token',
    );

    assert(isHostOutlineStagingMesh('floor_01'), 'skips floor_01 staging mesh');
    assert(isHostOutlineStagingMesh('GroundPlane'), 'skips camelCase GroundPlane');
    assert(isHostOutlineStagingMesh('pedestal_main'), 'skips pedestal_main');
    assert(!isHostOutlineStagingMesh('Tablet'), 'does not skip Tablet (table substring)');
    assert(!isHostOutlineStagingMesh('Keypad'), 'does not skip Keypad (pad substring)');
    assert(!isHostOutlineStagingMesh('HeroCube'), 'does not skip HeroCube');
  }

  // 5. resolveViewerBloom
  {
    const el = makeMockContainer({bloom: ''});
    const b1 = resolveViewerBloom({container: el, meshes: []});
    assert(
      b1 !== null &&
        approx(b1.strength, 0.35) &&
        approx(b1.threshold, HOST_BLOOM_DEFAULT_THRESHOLD) &&
        approx(b1.radius, HOST_BLOOM_DEFAULT_RADIUS),
      'bare bloom attribute resolves host default strength/threshold/radius',
    );

    const el2 = makeMockContainer({
      bloom: '0.75',
      'bloom-threshold': '0.5',
      'bloom-radius': '0.9',
    });
    const b2 = resolveViewerBloom({container: el2, meshes: []});
    assert(
      b2 !== null && approx(b2.strength, 0.75) && approx(b2.threshold, 0.5) && approx(b2.radius, 0.9),
      'explicit bloom, bloom-threshold, bloom-radius attributes respected',
    );

    const elOff = makeMockContainer({bloom: 'false'});
    const bOff = resolveViewerBloom({
      container: elOff,
      meshes: [{name: 'Lamp', visible: true, userData: {xr: {bloom: {strength: 1.2}}}}],
    });
    assert(bOff === null, 'host bloom="false" overrides mesh userData.xr.bloom');

    const bTrait = resolveViewerBloom({
      container: makeMockContainer({}),
      meshes: [
        {name: 'HiddenLamp', visible: false, userData: {xr: {bloom: {strength: 2.0}}}},
        {name: 'DimLamp', visible: true, extras: {xr: {bloom: {strength: 0.4, threshold: 0.9}}}},
        {name: 'BrightLamp', visible: true, userData: {xr: {bloom: {strength: 1.1, threshold: 0.7}}}},
      ],
    });
    assert(
      bTrait !== null && approx(bTrait.strength, 1.1) && approx(bTrait.threshold, 0.7),
      'picks highest-strength visible mesh bloom trait',
    );
  }

  // 6. resolveMeshOutline (node trait, host override, single & multi selection, staging skip)
  {
    const hero = {name: 'HeroBox', visible: true, extras: {xr: {outline: {color: '#ffaa00', thickness: 4}}}};
    const plain = {name: 'PlainBox', visible: true};
    const floor = {name: 'floor_01', visible: true};

    assert(
      resolveMeshOutline({container: makeMockContainer({outline: 'false'})}, hero) === null,
      'host outline="false" suppresses node outline trait',
    );
    const nodeOut = resolveMeshOutline({container: makeMockContainer({})}, hero);
    assert(
      nodeOut !== null && nodeOut.color === '#ffaa00' && approx(nodeOut.thickness, 4),
      'node extras.xr.outline resolves color and thickness',
    );

    const selViewer = {
      container: makeMockContainer({'outline-selected': '', 'outline-color': '#f43f5e'}),
      getSelectedMeshes: () => ['PlainBox', 'floor_01'],
    };
    const selPlain = resolveMeshOutline(selViewer, plain);
    const selFloor = resolveMeshOutline(selViewer, floor);
    const selOther = resolveMeshOutline(selViewer, {name: 'Unselected', visible: true});
    assert(
      selPlain !== null && selPlain.color === '#f43f5e' && selFloor !== null && selOther === null,
      'outline-selected outlines all multi-selected meshes and excludes unselected ones',
    );

    const hostViewer = {
      container: makeMockContainer({outline: '#38bdf8 4'}),
      getSelectedMeshes: () => [],
    };
    assert(resolveMeshOutline(hostViewer, plain) !== null, 'host outline outlines non-staging mesh');
    assert(resolveMeshOutline(hostViewer, floor) === null, 'host outline skips staging floor mesh');
  }

  // 7. ThreeJsView integration (isolated outlineScene, multi-select, bloom + stereoSBS bypass)
  {
    const scene = new THREE.Scene();
    const heroMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0x38bdf8, emissive: 0xffffff, emissiveIntensity: 1.5}),
    );
    heroMesh.name = 'HeroCube';
    scene.add(heroMesh);
    const floorMesh = new THREE.Mesh(
      new THREE.BoxGeometry(4, 0.1, 4),
      new THREE.MeshStandardMaterial({color: 0x334155}),
    );
    floorMesh.name = 'floor_01';
    floorMesh.position.y = -0.6;
    scene.add(floorMesh);

    const glb = sceneToGLB(scene);
    const container = makeMockContainer({});
    const canvas = makeMockCanvas();
    const view = new ThreeJsView(container, canvas);
    await view.loadGLB(glb);

    let sceneMeshCountBefore = 0;
    view.scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) sceneMeshCountBefore++;
    });

    view.render();
    assert(view.getActiveOutlineCount() === 0, 'no outlines active by default');
    assert(view.getActiveBloom() === null, 'no bloom active by default');

    container.setAttribute('outline-selected', '');
    container.setAttribute('outline-color', '#f43f5e');
    view.setSelectedMeshes(['HeroCube']);
    view.render();
    assert(view.getActiveOutlineCount() === 1, 'outline-selected activates 1 outline for HeroCube');

    let sceneMeshCountAfter = 0;
    view.scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) sceneMeshCountAfter++;
    });
    assert(
      sceneMeshCountAfter === sceneMeshCountBefore,
      'outline shells live in isolated outlineScene and never pollute viewer.scene',
    );

    view.setSelectedMeshes(['HeroCube', 'floor_01']);
    view.render();
    assert(view.getActiveOutlineCount() === 2, 'multi-selection outlines both selected meshes');

    view.setSelectedMeshes([]);
    container.removeAttribute('outline-selected');
    container.setAttribute('outline', '#22c55e 4');
    view.render();
    assert(
      view.getActiveOutlineCount() === 1,
      'host outline outlines HeroCube while skipping floor_01 staging mesh',
    );

    container.setAttribute('bloom', '0.6');
    view.render();
    assert(
      view.getActiveBloom() !== null && approx(view.getActiveBloom()!.strength, 0.6),
      'host bloom="0.6" activates bloom pass on mono frame',
    );

    view.setStereoSBS(true);
    view.render();
    assert(view.getActiveBloom() === null, 'bloom automatically bypassed during stereoSBS');
    view.setStereoSBS(false);

    view.clearScene();
    assert(view.getActiveOutlineCount() === 0, 'clearScene resets active outlines');
    view.dispose();

    // 7. Lean viewer graceful no-op before plugin loads + late-load activation after loadGLB
    const reg = getSharedRegistry();
    const savedFactory = reg.createPostProcessingController;
    delete reg.createPostProcessingController;
    try {
      const lateContainer = makeMockContainer({
        'outline-selected': '',
        'outline-color': '#38bdf8',
        bloom: '0.55',
      });
      const lateView = new ThreeJsView(lateContainer, makeMockCanvas());
      await lateView.loadGLB(glb);
      lateView.setSelectedMeshes(['HeroCube']);
      lateView.render();
      assert(
        lateView.getActiveOutlineCount() === 0 && lateView.getActiveBloom() === null,
        'lean viewer without postprocessing plugin safely no-ops bloom & outline without throwing',
      );
      assert(
        lateView.getSelectedMeshes().includes('HeroCube'),
        'lean viewer still retains selection state before postprocessing loads',
      );

      // Idle viewer should automatically wake when postprocessing plugin loads late
      (lateView as any).renderDirty = false;
      assert(
        (lateView as any).renderDirty === false,
        'idle lean viewer starts clean before postprocessing late-load wakeup',
      );

      // Late-load plugin AFTER construction and AFTER initial model load
      installPostProcessing();
      assert(
        (lateView as any).renderDirty === true,
        'installPostProcessing() automatically wakes idle ThreeJsView instances',
      );
      lateView.render();
      assert(
        lateView.getActiveOutlineCount() === 1,
        'late-loaded three-live/postprocessing activates silhouette outline for pre-selected mesh',
      );
      assert(
        lateView.getActiveBloom() !== null &&
          approx(lateView.getActiveBloom()!.strength, 0.55),
        'late-loaded three-live/postprocessing activates pending host bloom="0.55"',
      );
      lateView.dispose();
    } finally {
      reg.createPostProcessingController = savedFactory;
    }
  }

  // Shared-material isolation: selecting one mesh must not tint unrelated meshes
  // sharing the same glTF material, and selecting all sharers must still restore
  // the original emissive color on deselect.
  {
    const sharedMat = new THREE.MeshStandardMaterial({
      name: 'SharedWallPaint',
      color: 0xe5e0d8,
      emissive: 0x000000,
    });
    const scene = new THREE.Scene();
    const door = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.05), sharedMat);
    door.name = 'DoorLeaf';
    const wall = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 0.2), sharedMat);
    wall.name = 'WallPanel';
    wall.position.set(3, 0, 0);
    scene.add(door, wall);

    const view = new ThreeJsView(makeMockContainer({}), makeMockCanvas());
    await view.loadGLB(sceneToGLB(scene));
    const doorObj = view.scene.getObjectByName('DoorLeaf') as THREE.Mesh;
    const wallObj = view.scene.getObjectByName('WallPanel') as THREE.Mesh;
    const origWallMat = wallObj.material as THREE.MeshStandardMaterial;

    view.setSelectedMeshes(['DoorLeaf']);
    const doorMatSel = doorObj.material as THREE.MeshStandardMaterial;
    const wallMatSel = wallObj.material as THREE.MeshStandardMaterial;
    assert(
      approx(doorMatSel.emissive.b, 0.6, 1e-2) && approx(wallMatSel.emissive.b, 0, 1e-4),
      `selecting DoorLeaf does not tint WallPanel sharing SharedWallPaint (door.b=${doorMatSel.emissive.b}, wall.b=${wallMatSel.emissive.b})`,
    );

    view.setSelectedMeshes(['DoorLeaf', 'WallPanel']);
    view.setSelectedMeshes([]);
    const doorMatAfter = doorObj.material as THREE.MeshStandardMaterial;
    const wallMatAfter = wallObj.material as THREE.MeshStandardMaterial;
    assert(
      doorMatAfter === origWallMat &&
        wallMatAfter === origWallMat &&
        approx(origWallMat.emissive.r, 0, 1e-4) &&
        approx(origWallMat.emissive.g, 0, 1e-4) &&
        approx(origWallMat.emissive.b, 0, 1e-4),
      'deselecting restores original shared material instance and emissive color',
    );
    view.dispose();
  }

  // WebGPU bloom swapchain format matching (`bgra8unorm`) & ClippingGroup outline clipping
  {
    const reg = getSharedRegistry();
    const savedProvider = reg.webgpuNodeShaderProvider;
    const savedClippingCtor = reg.webgpuClippingGroupCtor;
    let copiedTex: any = null;
    class FakeClippingGroup extends THREE.Group {
      isClippingGroup = true;
      enabled = false;
      clipShadows = false;
      clippingPlanes: THREE.Plane[] = [];
    }
    reg.webgpuClippingGroupCtor = FakeClippingGroup;
    reg.webgpuNodeShaderProvider = {
      createContactShadowMaterials: () => ({} as any),
      createOutlineMaterial: () => ({material: new THREE.MeshBasicMaterial(), setParams() {}}),
      createBloomMaterials: () => ({
        downMats: [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()],
        upMats: [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()],
        setDownParams() {},
        setUpParams() {},
        dispose() {},
      }),
      createPlanarMirrorMaterial: () => ({} as any),
      createPlanarMirrorFallbackMaterial: () => ({} as any),
    };
    try {
      const pp = reg.createPostProcessingController!(THREE as any);
      const fakeWGRenderer: any = {
        isWebGPURenderer: true,
        autoClear: true,
        backend: {
          isWebGPUBackend: true,
          utils: {getPreferredCanvasFormat: () => 'bgra8unorm'},
        },
        getRenderTarget: () => null,
        setRenderTarget: () => {},
        setScissorTest: () => {},
        copyFramebufferToTexture: (tex: any) => {
          copiedTex = tex;
        },
        render: () => {},
      };
      const viewerLike: any = {
        container: makeMockContainer({bloom: '0.5'}),
        meshes: [],
      };
      const res = pp.renderBloom(viewerLike, fakeWGRenderer, 320, 240, false);
      assert(
        res !== null && copiedTex?.internalFormat === 'bgra8unorm',
        `WebGPU bloom sets FramebufferTexture.internalFormat to preferred swapchain format (got ${copiedTex?.internalFormat})`,
      );
      pp.dispose();
    } finally {
      reg.webgpuNodeShaderProvider = savedProvider;
      reg.webgpuClippingGroupCtor = savedClippingCtor;
    }
  }

  console.log(`Post-processing tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
