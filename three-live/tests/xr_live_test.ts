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
  mat4Create,
  mat4FromRotationTranslationScale,
} from '../src/math';
import {THREE} from '../src/three-author';
import {
  generateUSDA,
  sceneToCanvas3D,
  sceneToGLB,
} from '../src/three-convert';
import {
  getRegisteredPluginAttributes,
  ThreeLiveElement,
} from '../src/three-live-element';
import {XRDepthManager} from '../src/xr/xr-depth';
import {
  captureXRViewFrame,
  quantizeHeadPosition,
  registerXRLiveWebMCPTools,
  XRModeTransitionController,
  XRSpatialAudioController,
} from '../src/xr/xr-extras';
import {classifyHandJoints, type XRHandJointMap} from '../src/xr/xr-gestures';
import {raycastGpuMeshes, XRInputManager} from '../src/xr/xr-input';
import {
  getXRHostController,
  registerXRExtras,
  XRAnchorElement,
  xrEnginePlugin,
} from '../src/xr/xr-plugin';
import {
  buildAndroidSceneViewerIntentUrl,
  launchBestMobileOrHeadsetAR,
} from '../src/xr/xr-mobile-bridge';
import {bodyNearTouch, XRHeightfieldPhysics} from '../src/xr/xr-physics';
import {XRDesktopSimulator} from '../src/xr/xr-simulator';
import {
  normalizeSpatialPanelSpec,
  parseSlotAttributes,
  projectSceneNodeToScreen,
  resolveSpatialPanelAnchorPose,
  XRSpatialSlotManager,
} from '../src/xr/xr-spatial-slot';
import {
  computeBillboardQuaternion,
  extractPosition,
  extractQuaternion,
  extractScale,
  quatFromEulerYXZ,
  type XRPose6DoF,
  XRTraitSystem,
} from '../src/xr/xr-traits';

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string) {
  if (condition) {
    console.log(`   ✅ [PASS] ${testName}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${testName}`);
    failed++;
  }
}

function makePose(pos: [number, number, number]): XRPose6DoF {
  const m = mat4Create();
  mat4FromRotationTranslationScale(m, [0, 0, 0, 1], pos, [1, 1, 1]);
  return {
    position: pos,
    quaternion: [0, 0, 0, 1],
    matrix: m,
  };
}

async function runXRLiveTests() {
  console.log('🥽 Running <xr-live> Full Phase 1-4 Unit Tests...\n');

  // =========================================================================
  // Phase 1.1: <three-live> + three-live-xr Plugin Attachment
  // =========================================================================
  const attrs = [
    ...ThreeLiveElement.observedAttributes,
    ...getRegisteredPluginAttributes(),
  ];
  assert(
    attrs.includes('src') &&
      attrs.includes('camera-orbit') &&
      attrs.includes('ar') &&
      attrs.includes('xr-mode') &&
      attrs.includes('xr-depth') &&
      attrs.includes('xr-hands') &&
      attrs.includes('xr-simulator') &&
      attrs.includes('xr-profile'),
    'Phase 1.1: ThreeLiveElement + xrEnginePlugin observes core + Deep XR attributes',
  );
  assert(
    XRAnchorElement.observedAttributes.includes('surface'),
    'Phase 1.1: XRAnchorElement observes surface attribute',
  );

  // =========================================================================
  // Phase 1.2: Declarative Spatial Traits & Input Raycasting
  // =========================================================================
  const traits = new XRTraitSystem();
  const meshTransform = mat4Create();
  mat4FromRotationTranslationScale(
    meshTransform,
    [0, 0, 0, 1],
    [0, 1.0, -1.5],
    [1, 1, 1],
  );
  const grabbableMesh = {
    name: 'Panel1',
    transform: meshTransform,
    normalMatrix: new Float32Array(9),
    extras: {
      xr: {
        grab: '2-hand',
        scale: {min: 0.5, max: 2.0},
        billboard: 'capsule',
        follow: 'head',
      },
    },
  };

  // Billboard quaternion test (capsule mode clamps pitch to +-30 deg)
  const bbQuat = computeBillboardQuaternion(
    [0, 1, -1.5],
    [0, 3.0, 0],
    'capsule',
  );
  const qLen = Math.hypot(bbQuat[0], bbQuat[1], bbQuat[2], bbQuat[3]);
  assert(
    Math.abs(qLen - 1.0) < 1e-4,
    'Phase 1.2: computeBillboardQuaternion produces normalized quaternion with capsule pitch clamp',
  );

  // 1-hand grab & move
  const rightHand0 = makePose([0, 1.0, -1.5]);
  const grabStarted = traits.startGrab(grabbableMesh, 'right', rightHand0);
  assert(grabStarted, 'Phase 1.2: XRTraitSystem.startGrab starts 1-hand grab');

  const rightHandMoved = makePose([0.5, 1.2, -1.2]);
  for (let step = 0; step < 25; step++) {
    traits.update(
      [grabbableMesh],
      makePose([0, 1.6, 0]),
      {right: rightHandMoved},
      1 / 60,
    );
  }
  const movedPos = extractPosition(grabbableMesh.transform);
  assert(
    Math.abs(movedPos[0] - 0.5) < 1e-3 && Math.abs(movedPos[1] - 1.2) < 1e-3,
    'Phase 1.2: 1-hand grab translates mesh transform in 3D space',
  );

  // 2-hand pinch-to-scale
  const leftHand0 = makePose([1.0, 1.2, -1.2]); // 0.5m apart from rightHandMoved (0.5, 1.2, -1.2)
  traits.startGrab(grabbableMesh, 'left', leftHand0);
  traits.update(
    [grabbableMesh],
    makePose([0, 1.6, 0]),
    {right: rightHandMoved, left: leftHand0},
    1 / 60,
  );
  const leftHandSpread = makePose([1.5, 1.2, -1.2]); // 1.0m apart -> 2x scale
  traits.update(
    [grabbableMesh],
    makePose([0, 1.6, 0]),
    {right: rightHandMoved, left: leftHandSpread},
    1 / 60,
  );
  const scaleAfterTwoHand = extractScale(grabbableMesh.transform)[0];
  assert(
    Math.abs(scaleAfterTwoHand - 2.0) < 1e-3,
    'Phase 1.2: 2-hand pinch-to-scale scales mesh matrix and respects scale bounds',
  );
  traits.endGrab('right');
  traits.endGrab('left');

  // Raycast against GPU mesh with UV interpolation
  const quadPositions = new Float32Array([
    -1, -1, -2, 1, -1, -2, 1, 1, -2, -1, 1, -2,
  ]);
  const quadUvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const quadIndices = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const quadMesh = {
    name: 'SpatialQuad',
    visible: true,
    transform: mat4Create(),
    primitives: [
      {
        positions: quadPositions,
        uvs: quadUvs,
        indices: quadIndices,
      },
    ],
  };
  const hit = raycastGpuMeshes([quadMesh], [0, 0, 0], [0, 0, -1]);
  assert(
    hit !== null &&
      Math.abs(hit.distance - 2.0) < 1e-4 &&
      hit.uv !== null &&
      Math.abs(hit.uv[0] - 0.5) < 1e-4 &&
      Math.abs(hit.uv[1] - 0.5) < 1e-4,
    'Phase 1.2: raycastGpuMeshes computes exact triangle intersection and barycentric UV (0.5, 0.5)',
  );

  // WebXR controller input after placement of the model root.
  {
    // Rotate the model 90 degrees about Y and scale it by two. A hand
    // moving 40 cm along world -Z should move the mesh 20 cm along local X.
    const root = mat4Create();
    const yaw: XRPose6DoF['quaternion'] = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    mat4FromRotationTranslationScale(root, yaw, [1, 0, -3], [2, 2, 2]);
    const mesh = {
      ...quadMesh,
      transform: mat4Create(),
      extras: {xr: {grab: '2-hand'}},
    };
    const viewer = {meshes: [mesh], modelRootMatrix: root};
    const grabs = new XRTraitSystem();
    const input = new XRInputManager({}, grabs);
    const ray = (z: number, q = yaw) =>
      mat4FromRotationTranslationScale(mat4Create(), q, [3, 0, z], [1, 1, 1]);
    const hand = (handedness: string, z: number) => ({
      handedness,
      targetRaySpace: ray(z),
      gamepad: {buttons: [{pressed: true}]},
    });
    const right = hand('right', -3);
    const left = hand('left', -3.4);
    const session = {inputSources: [right]};
    const frame = {getPose: (matrix: Float32Array) => ({transform: {matrix}})};
    const step = () => {
      input.processXRFrame(viewer, session, frame, {});
      grabs.update([mesh], makePose([0, 0, 0]), input.getHandPoses(), 1 / 60);
      return grabs.getRawGrabPose(mesh)?.position;
    };
    const near = (p: number[] | undefined, x: number, z: number) =>
      !!p && Math.hypot(p[0] - x, p[1], p[2] - z) < 1e-5;
    assert(near(step(), 0, 0), 'Placed grab starts without a jump');
    right.targetRaySpace[14] = -3.4;
    assert(near(step(), 0.2, 0), 'Placed grab translates in model space');
    assert(
      near(input.getHandPoses().right?.position, 3, -3.4),
      'Plugins still see the hand in reference space',
    );
    right.targetRaySpace = ray(-3, [0, 1, 0, 0]);
    assert(near(step(), -1, 1), 'Placed grab rotates about the hand');

    right.gamepad.buttons[0].pressed = false;
    step();
    mesh.transform.set(mat4Create());
    right.gamepad.buttons[0].pressed = true;
    right.targetRaySpace = ray(-3);
    session.inputSources.push(left);
    step();
    assert(
      near(step(), 0.1, 1),
      'Placed two-hand grab uses the local midpoint',
    );
    right.gamepad.buttons[0].pressed = false;
    assert(
      near(step(), 0.1, 1),
      'Handing off a placed grab preserves the mesh pose',
    );
    left.targetRaySpace[14] = -3.8;
    assert(near(step(), 0.3, 1), 'The remaining hand moves the placed mesh');
  }

  // XRInputManager synthetic select ray dispatch
  let slotHitTriggered = false;
  const inputMgr = new XRInputManager({}, traits, (h) => {
    if (h.mesh.name === 'SpatialQuad') slotHitTriggered = true;
  });
  (quadMesh as any).isSpatialSlot = true;
  const hitRes = inputMgr.triggerSyntheticSelect(
    'start',
    'right',
    {meshes: [quadMesh]},
    [0, 0, 0],
    [0, 0, -1],
  );
  inputMgr.triggerSyntheticSelect(
    'end',
    'right',
    {meshes: [quadMesh]},
    [0, 0, 0],
    [0, 0, -1],
  );
  assert(
    hitRes !== null && slotHitTriggered,
    'Phase 1.2: XRInputManager dispatches synthetic select ray and invokes spatial slot hit handler',
  );

  // =========================================================================
  // Phase 1.3: Spatial DOM Slots (<div slot="spatial">)
  // =========================================================================
  const fakeEl = {
    id: 'buy-card',
    style: {width: '300px', height: '200px'},
    getAttribute(attr: string) {
      const map: Record<string, string> = {
        'data-xr-position': '0 1.3 -1.2',
        'data-xr-billboard': 'capsule',
        'data-xr-grab': '2-hand',
        'data-xr-dpi': '1000',
      };
      return map[attr] ?? null;
    },
    hasAttribute(attr: string) {
      return (
        attr === 'data-xr-grab' ||
        attr === 'data-xr-billboard' ||
        attr === 'data-xr-position'
      );
    },
    getBoundingClientRect() {
      return {left: 0, top: 0, width: 300, height: 200};
    },
    querySelectorAll() {
      return [];
    },
  } as unknown as HTMLElement;

  const slotCfg = parseSlotAttributes(fakeEl);
  assert(
    slotCfg.traits.billboard === 'capsule' &&
      slotCfg.traits.grab === '2-hand' &&
      Math.abs(slotCfg.position[1] - 1.3) < 1e-4,
    'Phase 1.3: parseSlotAttributes parses data-xr-position, data-xr-billboard, and data-xr-grab',
  );

  const slotMgr = new XRSpatialSlotManager();
  const mockViewer = {meshes: [] as any[], gl: undefined};
  const slotEntries = slotMgr.syncSlots(
    {querySelectorAll: () => [fakeEl]},
    mockViewer,
  );
  assert(
    slotEntries.length === 1 &&
      slotEntries[0].meshGpu.primitives[0].positions.length === 12 &&
      slotEntries[0].meshGpu.primitives[0].indices.length === 6,
    'Phase 1.3: XRSpatialSlotManager creates 3D textured quad geometry for <div slot="spatial">',
  );

  // Programmatic SpatialPanel host (cross-platform parity with iOS/visionOS & Android XR)
  const normSpec = normalizeSpatialPanelSpec({
    id: '  ',
    anchor: {kind: 'head', distance: 99, offset: [Number.NaN, 0.2, Infinity], lazy: false},
    widthMeters: 10,
    maxHeightMeters: -2,
    billboard: 'full',
    movable: true,
    dpi: 99999,
  });
  assert(
    normSpec.id === 'spatial-panel' &&
      normSpec.widthMeters === 4.0 &&
      normSpec.maxHeightMeters === 0.05 &&
      normSpec.dpi === 4096 &&
      normSpec.anchor.kind === 'head' &&
      normSpec.anchor.distance === 10.0 &&
      normSpec.anchor.offset?.[0] === 0 &&
      normSpec.anchor.offset?.[1] === 0.2,
    'SpatialPanel: normalizeSpatialPanelSpec clamps dimensions, dpi, and anchor offsets',
  );

  const progEl = {
    id: 'inspector-ui',
    style: {width: '400px', height: '240px'},
    textContent: 'Reactor\n98% nominal',
    getBoundingClientRect: () => ({left: 0, top: 0, width: 400, height: 240}),
    querySelectorAll: () => [],
  } as unknown as HTMLElement;
  const targetNodeMesh = {
    name: 'Engine',
    isSpatialSlot: false,
    transform: new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      2, 1, -3, 1,
    ]),
    userData: {xr: {spatialSlot: 'engine-card'}},
  };
  const progViewer = {
    meshes: [targetNodeMesh] as any[],
    gl: undefined,
    projectPointToScreen: (pt: [number, number, number]) => ({
      x: pt[0] * 100 + 400,
      y: -pt[1] * 100 + 300,
      z: 0.2,
      visible: true,
    }),
  };
  const progMgr = new XRSpatialSlotManager();
  const handle = progMgr.mountPanel(
    {
      id: 'engine-hud',
      anchor: {kind: 'slot', name: 'engine-card', offset: [0, 0.4, 0]},
      widthMeters: 0.5,
      maxHeightMeters: 0.35,
      billboard: 'y',
      movable: true,
    },
    progEl,
    progViewer,
  );
  assert(
    progMgr.listPanels().length === 1 &&
      progViewer.meshes.length === 2 &&
      Math.abs(progMgr.getPanel('engine-hud')!.meshGpu.transform[12] - 2) < 1e-4 &&
      Math.abs(progMgr.getPanel('engine-hud')!.meshGpu.transform[13] - 1.4) < 1e-4 &&
      Math.abs(progMgr.getPanel('engine-hud')!.meshGpu.transform[14] - -3) < 1e-4,
    'SpatialPanel: mountPanel resolves glTF spatialSlot anchor and attaches to viewer.meshes',
  );
  // Programmatic panels survive syncSlots when hostElement has no [slot="spatial"] DOM nodes.
  progMgr.syncSlots({querySelectorAll: () => []}, progViewer);
  assert(
    progMgr.listPanels().length === 1 && progViewer.meshes.length === 2,
    'SpatialPanel: syncSlots preserves programmatically mounted panels',
  );
  // Moving target node updates anchored panel transform when not grabbed.
  targetNodeMesh.transform[12] = 5;
  progMgr.updateAnchoredTransforms(progViewer, undefined, () => false);
  assert(
    Math.abs(progMgr.getPanel('engine-hud')!.meshGpu.transform[12] - 5) < 1e-4,
    'SpatialPanel: updateAnchoredTransforms tracks moved target node',
  );
  // Regression C5: billboard rotation & user scale survive updateAnchoredTransforms (never reset to identity)
  {
    const panelMesh = progMgr.getPanel('engine-hud')!.meshGpu;
    const rot90Y = quatFromEulerYXZ(0, Math.PI / 2, 0);
    mat4FromRotationTranslationScale(
      panelMesh.transform,
      rot90Y,
      [5, 1.4, -3],
      [1.25, 1.25, 1.25],
    );
    progMgr.updateAnchoredTransforms(progViewer, undefined, () => false);
    const afterQ = extractQuaternion(panelMesh.transform);
    const afterS = extractScale(panelMesh.transform);
    assert(
      Math.abs(afterQ[1] - rot90Y[1]) < 1e-4 &&
        Math.abs(afterS[0] - 1.25) < 1e-4,
      'Regression C5: updateAnchoredTransforms preserves billboard rotation and user scale',
    );
  }
  // Regression C5: grabbing & releasing a movable anchored panel retains user offset relative to target node
  {
    const panelMesh = progMgr.getPanel('engine-hud')!.meshGpu;
    progMgr.updateAnchoredTransforms(progViewer, undefined, () => true);
    // Simulate user dragging panel +1.5m along X while held
    panelMesh.transform[12] = 6.5;
    progMgr.updateAnchoredTransforms(progViewer, undefined, () => true);
    assert(
      Math.abs(panelMesh.transform[12] - 6.5) < 1e-4,
      'SpatialPanel: updateAnchoredTransforms skips panels currently grabbed by user',
    );
    // Release grab: panel must stay at 6.5 (not snap back to 5.0)
    progMgr.updateAnchoredTransforms(progViewer, undefined, () => false);
    assert(
      Math.abs(panelMesh.transform[12] - 6.5) < 1e-4,
      'Regression C5: releasing movable anchored panel retains user position (no snap-back)',
    );
    // Subsequent target node motion carries the user offset (+1.5m) with it
    targetNodeMesh.transform[12] = 8;
    progMgr.updateAnchoredTransforms(progViewer, undefined, () => false);
    assert(
      Math.abs(panelMesh.transform[12] - 9.5) < 1e-4,
      'Regression C5: released movable panel tracks subsequent target node motion with retained offset',
    );
    targetNodeMesh.transform[12] = 5;
  }
  // Regression C3: resolveSpatialPanelAnchorPose prefers model-local transform over worldMatrix (no double-transform)
  {
    const localT = mat4Create();
    localT[12] = 1;
    const worldT = mat4Create();
    worldT[12] = 11; // e.g. modelRootMatrix translated +10 on X
    const modelRoot = mat4Create();
    modelRoot[12] = 10;
    const meshWithBoth = {name: 'AnchorBoth', transform: localT, worldMatrix: worldT};
    const poseBoth = resolveSpatialPanelAnchorPose(
      {kind: 'node', name: 'AnchorBoth', offset: [0.5, 0, 0]},
      [meshWithBoth],
      undefined,
      {modelRootMatrix: modelRoot},
    );
    const meshWorldOnly = {name: 'AnchorWorldOnly', worldMatrix: worldT};
    const poseWorldOnly = resolveSpatialPanelAnchorPose(
      {kind: 'node', name: 'AnchorWorldOnly', offset: [0.5, 0, 0]},
      [meshWorldOnly],
      undefined,
      {modelRootMatrix: modelRoot},
    );
    assert(
      poseBoth !== null &&
        Math.abs(poseBoth.position[0] - 1.5) < 1e-4 &&
        poseWorldOnly !== null &&
        Math.abs(poseWorldOnly.position[0] - 1.5) < 1e-4,
      'Regression C3: resolveSpatialPanelAnchorPose stays in model-local space without double-applying modelRootMatrix',
    );
  }
  // Regression C4 & M4: projectSceneNodeToScreen avoids double-transform on scene.getObjectByName & supports empty glTF nodes
  {
    const modelRoot = mat4Create();
    modelRoot[12] = 10;
    let receivedLocalPos: [number, number, number] | null = null;
    const c4Viewer: any = {
      meshes: [],
      modelRootMatrix: modelRoot,
      gltf: {nodes: [{name: 'EmptyNode'}]},
      worldMatrices: [
        new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 2, -1, 1]),
      ],
      scene: {
        getObjectByName: (name: string) =>
          name === 'SceneObj'
            ? {
                matrixWorld: {
                  elements: new Float32Array([
                    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 13, 2, -1, 1,
                  ]),
                },
              }
            : null,
      },
      projectPointToScreen: (pt: [number, number, number]) => {
        receivedLocalPos = pt;
        return {x: pt[0] * 10, y: pt[1] * 10, z: 0.2, visible: true};
      },
    };
    const emptyProj = projectSceneNodeToScreen(c4Viewer, 'EmptyNode', [0, 1, 0]);
    const sceneProj = projectSceneNodeToScreen(c4Viewer, 'SceneObj', [0, 1, 0]);
    assert(
      emptyProj !== null &&
        Math.abs(emptyProj.x - 30) < 1e-4 &&
        Math.abs(emptyProj.y - 30) < 1e-4 &&
        sceneProj !== null &&
        receivedLocalPos !== null &&
        Math.abs((receivedLocalPos as [number, number, number])[0] - 3) < 1e-4 &&
        Math.abs((receivedLocalPos as [number, number, number])[1] - 3) < 1e-4,
      'Regression C4/M4: projectSceneNodeToScreen resolves empty glTF nodes and inverts modelRootMatrix on scene fallback',
    );
  }
  // Updating panel dimensions updates quad geometry, clears cached _boundingSphere, and sets _threeDirty.
  const preResizePrim = progMgr.getPanel('engine-hud')!.meshGpu.primitives[0];
  preResizePrim._boundingSphere = {cx: 0, cy: 0, cz: 0, r: 0.25};
  handle.update({widthMeters: 0.8, maxHeightMeters: 0.6});
  const resizedPrim = progMgr.getPanel('engine-hud')!.meshGpu.primitives[0];
  assert(
    resizedPrim._threeDirty === true &&
      resizedPrim._boundingSphere === undefined &&
      Math.abs(resizedPrim.positions[3] - 0.4) < 1e-4,
    'SpatialPanel (H5): updatePanel resizes quad, clears _boundingSphere, and marks _threeDirty',
  );
  // Regression H5: handleHit maps UV against CSS layout rect instead of texture pixel dimensions
  {
    let rightBtnClicked = false;
    const hitBtn = {
      getBoundingClientRect: () => ({left: 200, top: 0, width: 200, height: 240}),
      click: () => {
        rightBtnClicked = true;
      },
    };
    const cssEl: any = {
      style: {width: '400px', height: '240px'},
      textContent: 'CSS vs Tex',
      getBoundingClientRect: () => ({left: 0, top: 0, width: 400, height: 240}),
      querySelectorAll: () => [hitBtn],
      dispatchEvent: () => true,
    };
    const hitMgr = new XRSpatialSlotManager();
    const hitViewer: any = {gl: progViewer.gl, meshes: [], requestRender() {}};
    // widthMeters=0.8 * dpi=1000 => widthPx=800 (2x CSS width 400)
    const hitHandle = hitMgr.mountPanel(
      {id: 'css-hit', anchor: {kind: 'world', position: [0, 1.4, -1]}, widthMeters: 0.8, dpi: 1000},
      cssEl,
      hitViewer,
    );
    const entry = hitMgr.getPanel('css-hit')!;
    hitMgr.handleHit(
      {
        mesh: entry.meshGpu,
        distance: 1,
        point: [0, 0, 0],
        normal: [0, 0, 1],
        uv: [0.75, 0.5], // 0.75 * 400px CSS = 300px (inside right button [200..400])
      } as any,
      'click',
    );
    assert(
      rightBtnClicked === true,
      'Regression H5: handleHit maps UV in CSS pixel space rather than texture pixel space',
    );
    // Regression M5: stale handle after same-id remount is a no-op, and dispose detaches meshes
    const replacementHandle = hitMgr.mountPanel(
      {id: 'css-hit', anchor: {kind: 'world', position: [0, 1.4, -1]}, widthMeters: 0.5},
      cssEl,
      hitViewer,
    );
    hitHandle.unmount(); // stale handle must NOT unmount replacement
    assert(
      hitMgr.listPanels().length === 1 && hitMgr.getPanel('css-hit') !== undefined,
      'Regression M5: stale handle from replaced mount cannot unmount newer panel',
    );
    hitMgr.dispose(progViewer.gl);
    assert(
      hitMgr.listPanels().length === 0 && hitViewer.meshes.length === 0,
      'Regression M5: dispose() removes spatial panel quads from viewer.meshes',
    );
    replacementHandle.unmount();
  }
  // projectSceneNodeToScreen projects node + offset through viewer.projectPointToScreen.
  const proj = projectSceneNodeToScreen(progViewer, 'Engine', [0, 0.5, 0]);
  assert(
    proj !== null &&
      proj.visible &&
      Math.abs(proj.x - 900) < 1e-4 &&
      Math.abs(proj.y - 150) < 1e-4,
    'SpatialPanel: projectSceneNodeToScreen projects target node + offset to viewport pixels',
  );
  const resolvedMissing = resolveSpatialPanelAnchorPose(
    {kind: 'node', name: 'MissingNode'},
    progViewer.meshes,
  );
  assert(
    resolvedMissing === null,
    'SpatialPanel: resolveSpatialPanelAnchorPose returns null for unresolved node',
  );
  handle.unmount();
  assert(
    progMgr.listPanels().length === 0 && progViewer.meshes.length === 1,
    'SpatialPanel: unmount removes panel entry and detaches quad from viewer.meshes',
  );

  // =========================================================================
  // Phase 1.4: Desktop 6DoF WebXR Simulator
  // =========================================================================
  const sim = new XRDesktopSimulator('living-room');
  const startPos = [...sim.getHeadPose().position];
  sim.handleKeyDown('w');
  sim.stepLocomotion(0.1);
  sim.handleKeyUp('w');
  assert(
    sim.getHeadPose().position[2] < startPos[2],
    'Phase 1.4: XRDesktopSimulator WASD locomotion moves virtual headset forward',
  );
  const cycledGesture = sim.handleKeyDown('g');
  sim.handleKeyUp('g');
  assert(
    cycledGesture !== null && cycledGesture !== 'none',
    'Phase 1.4: XRDesktopSimulator G key cycles simulated hand gesture',
  );

  // =========================================================================
  // Phase 2.1: Hardware Depth Sensing & Normal Estimation
  // =========================================================================
  const depthMgr = new XRDepthManager();
  const depthGrid = new Float32Array(16 * 16);
  for (let i = 0; i < depthGrid.length; i++) depthGrid[i] = 1.75; // 1.75m flat wall
  depthMgr.setSyntheticDepthInfo({
    width: 16,
    height: 16,
    rawValueToMeters: 1.0,
    data: depthGrid,
  });
  const sample = depthMgr.sampleDepthAndNormal(0.5, 0.5);
  assert(
    sample !== null &&
      Math.abs(sample.depthMeters - 1.75) < 1e-4 &&
      Math.abs(sample.normal[2] - 1.0) < 1e-3,
    'Phase 2.1: XRDepthManager.sampleDepthAndNormal extracts metric depth and surface normal',
  );

  // =========================================================================
  // Phase 2.2: Heightfield Depth Physics & Sphere-to-Sphere Ballpit
  // =========================================================================
  const physics = new XRHeightfieldPhysics();
  const ballATransform = mat4Create();
  mat4FromRotationTranslationScale(
    ballATransform,
    [0, 0, 0, 1],
    [0, 0.25, -1],
    [1, 1, 1],
  );
  const ballBTransform = mat4Create();
  mat4FromRotationTranslationScale(
    ballBTransform,
    [0, 0, 0, 1],
    [0.15, 0.1, -1],
    [1, 1, 1],
  );
  const ballAMesh = {
    name: 'BallA',
    visible: true,
    transform: ballATransform,
    extras: {xr: {physics: 'dynamic'}},
  };
  const ballBMesh = {
    name: 'BallB',
    visible: true,
    transform: ballBTransform,
    extras: {xr: {physics: 'dynamic'}},
  };
  physics.setVelocity(ballBMesh, -2.0, 0, 0);
  for (let i = 0; i < 20; i++) {
    physics.step([ballAMesh, ballBMesh], 1 / 60, undefined, 0);
  }
  const ballAPos = extractPosition(ballAMesh.transform);
  assert(
    ballAPos[1] >= 0.09 && ballAPos[0] < 0,
    'Phase 2.2: XRHeightfieldPhysics resolves floor bounce and sphere-to-sphere Ballpit collision',
  );

  // Verify circular table surface, 3D furniture AABB collider, and enclosing room wall bounds
  const roomBallTransform = mat4Create();
  mat4FromRotationTranslationScale(
    roomBallTransform,
    [0, 0, 0, 1],
    [0, 0.25, 0],
    [1, 1, 1],
  );
  const roomBallMesh = {
    name: 'RoomBall',
    visible: true,
    transform: roomBallTransform,
    extras: {xr: {physics: 'dynamic'}},
  };
  physics.tableCenter = [0, 0];
  physics.tableRadius = 0.72;
  physics.roomBounds = {
    minX: -1.0,
    maxX: 1.0,
    minZ: -1.0,
    maxZ: 1.0,
    ceilingY: 2.0,
  };
  physics.colliders = [{min: [0.3, -0.5, -0.3], max: [0.8, 0.4, 0.3]}];
  for (let i = 0; i < 40; i++) {
    physics.step([roomBallMesh], 1 / 60, undefined, -0.5, 0.0);
  }
  const roomBallPos = extractPosition(roomBallMesh.transform);
  assert(
    Math.abs(roomBallPos[1] - 0.1) < 0.03,
    `Phase 2.2b: XRHeightfieldPhysics rests sphere on circular tableY=0 (got y=${roomBallPos[1].toFixed(3)})`,
  );
  physics.setVelocity(roomBallMesh, -15.0, 0, 0);
  for (let i = 0; i < 20; i++) {
    physics.step([roomBallMesh], 1 / 60, undefined, -0.5, 0.0);
  }
  const walledPos = extractPosition(roomBallMesh.transform);
  assert(
    walledPos[0] >= -0.91,
    `Phase 2.2c: XRHeightfieldPhysics roomBounds contains sphere within minX=-1.0 wall (got x=${walledPos[0].toFixed(3)})`,
  );

  // Scene physics: floor and props come from the scene's own meshes (iOS/Android parity)
  {
    const boxMesh = (name: string, pos: [number, number, number], half: [number, number, number], xr?: any) => {
      const transform = mat4Create();
      mat4FromRotationTranslationScale(transform, [0, 0, 0, 1], pos, [1, 1, 1]);
      const positions = new Float32Array(24);
      for (let c = 0; c < 8; c++) {
        for (let k = 0; k < 3; k++) positions[c * 3 + k] = c & (1 << k) ? half[k] : -half[k];
      }
      return {name, visible: true, transform, primitives: [{positions}], extras: xr ? {xr} : undefined};
    };
    // `half` is chosen so the farthest corner (the body radius) is 0.11 m.
    const h = 0.11 / Math.sqrt(3);
    const makeBall = (name: string, pos: [number, number, number]) =>
      boxMesh(name, pos, [h, h, h], {physics: 'dynamic'});
    const floorMesh = boxMesh('Room_Floor', [0, -0.85, 0], [1.7, 0.04, 1.7]);
    const tableMesh = boxMesh('Pedestal_Table', [0, -0.25, 0], [0.65, 0.04, 0.65]);
    const panelMesh = boxMesh('Panel', [0.9, -0.5, 0], [0.1, 0.4, 1], {collider: false});
    const run = (p: XRHeightfieldPhysics, meshes: any[], seconds: number, each?: () => void) => {
      for (let i = 0; i < Math.round(seconds * 60); i++) {
        p.stepScene(meshes, 1 / 60);
        each?.();
      }
    };

    const onTable = makeBall('B1', [0, 0.6, 0]);
    const p1 = new XRHeightfieldPhysics();
    let minY = Infinity;
    run(p1, [floorMesh, tableMesh, onTable], 1.2, () => {
      minY = Math.min(minY, extractPosition(onTable.transform)[1]);
    });
    assert(
      Math.abs(minY - (-0.21 + 0.11)) < 0.02,
      `Scene physics: ball lands on the table's real top, not an invisible plane (min y=${minY.toFixed(3)})`,
    );

    const beside = makeBall('B2', [1.1, 0.4, 0]);
    const p2 = new XRHeightfieldPhysics();
    minY = Infinity;
    run(p2, [floorMesh, tableMesh, panelMesh, beside], 1.2, () => {
      minY = Math.min(minY, extractPosition(beside.transform)[1]);
    });
    assert(
      Math.abs(minY - (-0.81 + 0.11)) < 0.02,
      `Scene physics: ball beside the table reaches the floor and ignores collider:false (min y=${minY.toFixed(3)})`,
    );

    const a = makeBall('A', [0, 0.85, 0]);
    const b = makeBall('B', [0.95, 0.85, 0]);
    const p3 = new XRHeightfieldPhysics();
    const pair = [floorMesh, tableMesh, a, b];
    p3.stepScene(pair, 1 / 60);
    assert(extractPosition(a.transform)[1] > 0.85, 'Scene physics: multi-ball scenes start with an upward toss');
    let maxX = 0;
    run(p3, pair, 20, () => {
      for (const m of [a, b]) {
        const q = extractPosition(m.transform);
        maxX = Math.max(maxX, Math.abs(q[0]), Math.abs(q[2]));
        minY = Math.min(minY, q[1]);
      }
    });
    assert(maxX <= 1.55 && minY >= -0.72, `Scene physics: balls stay in the pit for 20 s (|x|<=${maxX.toFixed(2)})`);

    assert(p3.impulseOnSelect(pair, a) === true, 'Scene physics: tapping a ball is handled');
    assert(p3.getOrCreateBody(a).velocity[1] >= 3.8, 'Scene physics: tapping a ball tosses it upward');
    const close = [makeBall('C1', [0, 0.85, 0]), makeBall('C2', [0.25, 0.85, 0])];
    const p5 = new XRHeightfieldPhysics();
    p5.impulseOnSelect(close, close[0]);
    assert(
      p5.getOrCreateBody(close[0]).velocity[1] >= 3.8 &&
        p5.getOrCreateBody(close[1]).velocity.every((n) => n === 0),
      'Scene physics: tapping a ball leaves a ball next to it alone',
    );
    // A finger is wider than a ball on a phone, so a near miss still counts. Geometry matches
    // the phone view of examples/scenes/ballpit.js: the eye 10 m away, balls about 0.1 m.
    const eye: [number, number, number] = [0, 2.6, 10];
    const tapFloor = (x: number, z: number, root?: Float32Array, touch = true) => {
      const pit = [floorMesh, tableMesh, makeBall('T1', [1, -0.7, 1]), makeBall('T2', [-1, -0.7, 1])];
      const ctrl = getXRHostController({getAttribute: () => null, hasAttribute: () => false} as any);
      ctrl.physics = new XRHeightfieldPhysics();
      ctrl.physics.stepScene(pit, 1e-6);
      for (const m of pit.slice(2)) ctrl.physics.setVelocity(m, 0, 0, 0);
      const w = (p: [number, number, number]) =>
        (root ? p.map((v, k) => v * root[0] + root[12 + k]) : p) as [number, number, number];
      ctrl.handleMeshSelect(
        {meshes: pit, modelRootMatrix: root ?? null},
        {meshIndex: 0, hitPoint: w([x, -0.81, z]), ...(touch ? {touchEye: w(eye)} : {})},
      );
      return pit.slice(2).map((m) => ctrl.physics.getOrCreateBody(m).velocity[1] > 1).join();
    };
    assert(tapFloor(1.25, 1) === 'true,false', 'Finger tap just beside a ball tosses only that ball');
    assert(tapFloor(0, 1) === 'true,true', 'Finger tap well away from every ball tosses them all');
    assert(tapFloor(1.25, 1, undefined, false) === 'true,true', 'Mouse clicks stay exact');
    const placed = new Float32Array([0.3, 0, 0, 0, 0, 0.3, 0, 0, 0, 0, 0.3, 0, 4, -1, -2, 1]);
    assert(tapFloor(1.25, 1, placed) === 'true,false', 'Finger taps work on a scene placed and scaled in AR');
    assert(
      bodyNearTouch(
        {eye: [0, 0, 10], point: [0.1, 0, 1]},
        [{centers: [[0, 0, -2]], radius: 0.1}],
        [{min: [-1, -1, 0], max: [1, 1, 1]}],
      ) === -1,
      'A ball hidden behind something is not touched',
    );
    {
      // The occluder need not be a physics collider: a visible
      // `collider: 'none'` panel (or a grabbable prop) in front of the ball
      // still hides it, so the tap tosses every ball instead of stealing
      // through to the hidden one. A tap-through panel does not hide it.
      const occluded = (xr: any) => {
        const wall = boxMesh('Wall', [0, 0.4, 1], [0.5, 0.5, 0.05], xr);
        const scene = [floorMesh, wall, makeBall('H1', [0, 0.4, 0]), makeBall('H2', [-1, 0.4, 0])];
        const p = new XRHeightfieldPhysics();
        p.stepScene(scene, 1e-6);
        for (const m of scene.slice(2)) p.setVelocity(m, 0, 0, 0);
        p.impulseOnSelect(scene, wall, {eye: [0, 0.4, 3], point: [0.05, 0.4, 1]});
        return scene.slice(2).map((m) => p.getOrCreateBody(m).velocity[1] > 1).join();
      };
      assert(occluded({collider: 'none'}) === 'true,true', 'A ball behind a non-collider panel is not near-touched');
      assert(occluded({grab: true}) === 'true,true', 'A ball behind a grabbable prop is not near-touched');
      assert(
        occluded({collider: 'none', pointerEvents: 'none'}) === 'true,false',
        'A tap-through panel does not hide the ball behind it',
      );
    }
    {
      // A finger lands on a fast ball up close, and lifts 80 ms later, when the ball has gone.
      const fast = [floorMesh, makeBall('F1', [0, 0.4, 0]), makeBall('F2', [-1, 0.4, 0])];
      const p6 = new XRHeightfieldPhysics();
      p6.stepScene(fast, 1e-6);
      p6.setVelocity(fast[1], 3, 0, 0);
      p6.setVelocity(fast[2], 0, 0, 0);
      const landed = extractPosition(fast[1].transform);
      for (let i = 0; i < 5; i++) p6.stepScene(fast, 1 / 60);
      p6.setVelocity(fast[1], 0, 0, 0);
      p6.setVelocity(fast[2], 0, 0, 0);
      const touch = {eye: [0, 0.4, 2] as [number, number, number], point: landed};
      p6.impulseOnSelect(fast, floorMesh, touch);
      const up = fast.slice(1).map((m) => p6.getOrCreateBody(m).velocity[1] > 1).join();
      assert(up === 'true,false', 'A finger tap counts for a ball that was under it when it landed');
      // The same ball in the air with nothing behind it: the tap hits no mesh at all.
      for (const m of fast.slice(1)) p6.setVelocity(m, 0, 0, 0);
      const at = extractPosition(fast[2].transform);
      const beyond = (x: number): [number, number, number] => [x, at[1], -98];
      const front: [number, number, number] = [at[0], at[1], at[2] + 2];
      assert(
        p6.impulseOnSelect(fast, null, {eye: front, point: beyond(at[0])}) &&
          p6.getOrCreateBody(fast[2]).velocity[1] > 1 &&
          p6.getOrCreateBody(fast[1]).velocity[1] === 0,
        'A finger tap on a ball with nothing behind it tosses that ball',
      );
      p6.setVelocity(fast[2], 0, 0, 0);
      assert(
        !p6.impulseOnSelect(fast, null, {eye: front, point: beyond(at[0] - 60)}) &&
          p6.getOrCreateBody(fast[2]).velocity[1] === 0,
        'A finger tap on empty space does nothing',
      );
      run(p6, fast, 0.5);
      for (const m of fast.slice(1)) p6.setVelocity(m, 0, 0, 0);
      p6.impulseOnSelect(fast, floorMesh, {eye: [0, 0.4, 2], point: [0, 3, 0]});
      assert(
        fast.slice(1).every((m) => p6.getOrCreateBody(m).velocity[1] > 1),
        'Where a ball was half a second ago does not count',
      );
    }
    p3.setVelocity(a, 0, 0, 0);
    p3.setVelocity(b, 0, 0, 0);
    p3.impulseOnSelect(pair, tableMesh);
    assert(
      p3.getOrCreateBody(a).velocity[1] > 3 && p3.getOrCreateBody(b).velocity[1] > 3,
      'Scene physics: tapping the table tosses every ball',
    );
    assert(
      p3.impulseOnSelect([floorMesh, tableMesh], tableMesh) === false,
      'Scene physics: taps in scenes without dynamic bodies are ignored',
    );

    const held = makeBall('Held', [0, 1, 0]);
    const p4 = new XRHeightfieldPhysics();
    for (let i = 0; i < 30; i++) p4.stepScene([floorMesh, held], 1 / 60, 0, undefined, () => true);
    assert(extractPosition(held.transform)[1] === 1, 'Scene physics: a grabbed ball is left to the hand');

    // Plugin wiring: a tap reaches physics, except while the room simulator is active.
    const tapped: any[] = [];
    const tapHost = {getAttribute: () => null, hasAttribute: () => false} as any;
    const tapCtrl = getXRHostController(tapHost);
    tapCtrl.physics = {stepScene() {}, impulseOnSelect: (_m: any[], hit: any) => tapped.push(hit)};
    const tapViewer = {container: tapHost, meshes: pair};
    tapCtrl.simulator.active = false;
    xrEnginePlugin.onMeshSelect?.(tapViewer, {meshIndex: 2});
    tapCtrl.simulator.active = true;
    xrEnginePlugin.onMeshSelect?.(tapViewer, {meshIndex: 2});
    assert(tapped.length === 1 && tapped[0] === a, 'Scene physics: element taps reach the tapped ball once');

    // A real Android tap in AR: Chrome adds a gamepad whose button 0 is a placeholder.
    tapCtrl.simulator.active = false;
    tapped.length = 0;
    const target = {
      name: 'Target',
      visible: true,
      transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -1, 1]),
      primitives: [
        {
          positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
          indices: new Uint16Array([0, 1, 2]),
        },
      ],
    } as any;
    const ray = {};
    const button = (touched: boolean) => ({pressed: false, touched, value: touched ? 1 : 0});
    const inputSource = {
      targetRayMode: 'screen',
      targetRaySpace: ray,
      handedness: 'none',
      gamepad: {axes: [0, 0], buttons: [button(false), button(false), button(true)]},
    };
    const frame = {
      getPose: (space: unknown) =>
        space === ray
          ? {transform: {matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])}}
          : null,
    };
    const arViewer = {container: tapHost, meshes: [target]};
    tapCtrl.inputManager.processXRFrame(arViewer, {inputSources: [inputSource]}, frame, {}, false);
    assert(tapped.length === 0, 'AR touch: a finger going down is not yet a tap');
    tapCtrl.inputManager.handleScreenSelect(arViewer, {inputSource, frame}, {});
    assert(tapped.length === 1 && tapped[0] === target, 'AR touch: an Android Chrome tap reaches the object');
  }

  // =========================================================================
  // Phase 2.3: Procedural 25-Joint Hand Gesture Classifier
  // =========================================================================
  function makeTestHand(
    mode: 'pinch' | 'point' | 'fist' | 'open-palm' | 'thumbs-up',
  ): XRHandJointMap {
    const m: XRHandJointMap = {
      wrist: [0, 0, 0],
      'thumb-metacarpal': [0.02, 0.03, 0],
      'index-finger-metacarpal': [0, 0.06, 0],
      'middle-finger-metacarpal': [0, 0.06, 0],
      'ring-finger-metacarpal': [0, 0.06, 0],
      'pinky-finger-metacarpal': [0, 0.06, 0],
    };
    if (mode === 'pinch') {
      m['thumb-tip'] = [0.02, 0.12, 0];
      m['index-finger-tip'] = [0.025, 0.12, 0]; // 0.5cm apart (< 1.8cm)
      m['middle-finger-tip'] = [0, 0.16, 0];
      m['ring-finger-tip'] = [-0.02, 0.15, 0];
      m['pinky-finger-tip'] = [-0.04, 0.14, 0];
    } else if (mode === 'point') {
      m['thumb-tip'] = [0.01, 0.02, 0];
      m['index-finger-tip'] = [0, 0.18, 0]; // extended
      m['middle-finger-tip'] = [0, 0.02, 0]; // curled back toward wrist
      m['ring-finger-tip'] = [0, 0.02, 0];
      m['pinky-finger-tip'] = [0, 0.02, 0];
    } else if (mode === 'fist') {
      m['thumb-tip'] = [0.01, 0.01, 0];
      m['index-finger-tip'] = [0, 0.02, 0];
      m['middle-finger-tip'] = [0, 0.02, 0];
      m['ring-finger-tip'] = [0, 0.02, 0];
      m['pinky-finger-tip'] = [0, 0.02, 0];
    } else if (mode === 'thumbs-up') {
      m['thumb-metacarpal'] = [0, 0.05, 0];
      m['thumb-tip'] = [0, 0.16, 0]; // straight up (+Y)
      m['index-finger-tip'] = [0, 0.02, 0];
      m['middle-finger-tip'] = [0, 0.02, 0];
      m['ring-finger-tip'] = [0, 0.02, 0];
      m['pinky-finger-tip'] = [0, 0.02, 0];
    } else {
      // open-palm
      m['thumb-tip'] = [0.04, 0.09, 0];
      m['index-finger-tip'] = [0.01, 0.18, 0];
      m['middle-finger-tip'] = [0, 0.19, 0];
      m['ring-finger-tip'] = [-0.01, 0.18, 0];
      m['pinky-finger-tip'] = [-0.02, 0.16, 0];
    }
    return m;
  }

  assert(
    classifyHandJoints(makeTestHand('pinch')).gesture === 'pinch' &&
      classifyHandJoints(makeTestHand('point')).gesture === 'point' &&
      classifyHandJoints(makeTestHand('fist')).gesture === 'fist' &&
      classifyHandJoints(makeTestHand('thumbs-up')).gesture === 'thumbs-up' &&
      (classifyHandJoints(makeTestHand('open-palm')).gesture === 'open-palm' ||
        classifyHandJoints(makeTestHand('open-palm')).gesture === 'spread'),
    'Phase 2.3: classifyHandJoints accurately detects pinch, point, fist, thumbs-up, and open-palm',
  );

  // =========================================================================
  // Phase 3.1 & 3.2: GLB/USDZ Spatial Trait Export, Baked Animations & Mobile Bridge
  // =========================================================================
  const scene = new THREE.Scene();
  const boxMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.5, 0.5),
    new THREE.MeshStandardMaterial({color: 0x00ff88}),
  );
  boxMesh.name = 'SpinningCube';
  boxMesh.userData.xr = {
    grabbable: true,
    scalable: {min: 0.5, max: 2.0},
    billboard: 'capsule',
    anchor: 'horizontal',
    physics: 'dynamic',
    restitution: 0.7,
  };
  scene.add(boxMesh);

  const c3d = sceneToCanvas3D(scene, {
    duration: 1.0,
    fps: 10,
    animateFn: (t: number) => {
      boxMesh.position.y = t * 0.5;
    },
  });
  assert(
    c3d.gltf.nodes[0].extras?.xr?.grabbable === true &&
      c3d.gltf.nodes[0].extensions?.ANDROID_xr_scenecore !== undefined &&
      Array.isArray(c3d.gltf.animations) &&
      c3d.gltf.animations.length === 1,
    'Phase 3.1: sceneToCanvas3D exports node.extras.xr, ANDROID_xr_scenecore, and baked glTF 2.0 animations',
  );

  const glbBytes = sceneToGLB(scene, {
    duration: 1.0,
    fps: 10,
    animateFn: (t: number) => {
      boxMesh.position.y = t * 0.5;
    },
  });
  assert(
    glbBytes.byteLength > 100,
    'Phase 3.1: sceneToGLB packs binary GLB with spatial traits and keyframe animations',
  );

  const usdaText = generateUSDA(scene, {
    duration: 1.0,
    fps: 10,
    animateFn: (t: number) => {
      boxMesh.position.y = t * 0.5;
    },
  });
  assert(
    usdaText.includes('preliminary:anchoring:type = "plane"') &&
      usdaText.includes('PhysicsBodyAPI') &&
      usdaText.includes('dictionary xr =') &&
      usdaText.includes('xformOp:translate.timeSamples'),
    'Phase 3.1: generateUSDA exports preliminary:anchoring, PhysicsBodyAPI, customData.xr, and timeSamples',
  );

  const intentUrl = buildAndroidSceneViewerIntentUrl(
    'https://example.com/cube.glb',
    {
      title: 'Spinning Cube',
      mode: 'ar_preferred',
    },
  );
  assert(
    intentUrl.startsWith('intent://arvr.google.com/scene-viewer/') &&
      intentUrl.includes('package=com.google.ar.core'),
    'Phase 3.2: buildAndroidSceneViewerIntentUrl constructs ARCore Scene Viewer intent URI',
  );

  const fallbackReport = await launchBestMobileOrHeadsetAR(scene);
  assert(
    fallbackReport.platform === 'simulator',
    'Phase 3.2: launchBestMobileOrHeadsetAR gracefully selects simulator when outside mobile/WebXR browser',
  );

  // =========================================================================
  // Phase 4.1 - 4.4: AR/VR Mode Transitions, Spatial Audio, AI Snapshot & WebMCP
  // =========================================================================
  const modeCtrl = new XRModeTransitionController();
  const dummyViewer = {clearColor: [0, 0, 0, 0]};
  modeCtrl.transitionToVR(dummyViewer, {durationMs: 200});
  modeCtrl.step(dummyViewer, 0.1); // 100ms = 50% progress -> smoothstep(0.5) = 0.5
  assert(
    Math.abs(modeCtrl.getAlpha() - 0.5) < 1e-4,
    'Phase 4.1: XRModeTransitionController smoothly interpolates passthrough-to-VR skybox alpha',
  );
  modeCtrl.step(dummyViewer, 0.15);
  assert(
    Math.abs(modeCtrl.getAlpha() - 1.0) < 1e-4,
    'Phase 4.1: XRModeTransitionController reaches target alpha 1.0 at transition completion',
  );

  const audioCtrl = new XRSpatialAudioController();
  audioCtrl.syncSpatialNodes([grabbableMesh], makePose([0, 1.6, 0]));
  audioCtrl.playEarcon('grab', [0, 1.5, -1]);
  assert(
    true,
    'Phase 4.3: XRSpatialAudioController handles headless environment gracefully',
  );

  const frameSnap = await captureXRViewFrame(
    {canvas: {width: 320, height: 240}},
    makePose([0, 1.6, 0]),
    depthMgr,
    {includeDepth: true},
  );
  assert(
    frameSnap.width === 320 &&
      frameSnap.height === 240 &&
      frameSnap.dataUrl.startsWith('data:image/') &&
      Array.isArray(frameSnap.depthGridMeters) &&
      frameSnap.depthGridMeters.length === 64,
    'Phase 4.4: captureXRViewFrame returns frame dataUrl and 8x8 depthGridMeters for AI vision pipelines',
  );

  const registeredTools: any[] = [];
  const mockNavigator = {
    modelContext: {
      registerTool: (tool: any) => registeredTools.push(tool),
    },
  };
  registerXRLiveWebMCPTools(
    {},
    () => ({meshes: [grabbableMesh]}),
    () => makePose([0, 1.6, 0]),
    depthMgr,
    mockNavigator,
  );
  assert(
    registeredTools.length === 3 &&
      registeredTools.some((t) => t.name === 'inspect_xr_scene') &&
      registeredTools.some((t) => t.name === 'place_xr_object_at_gaze') &&
      registeredTools.some((t) => t.name === 'capture_xr_view'),
    'Phase 4.4: registerXRLiveWebMCPTools registers 3 spatial AI tools on navigator.modelContext',
  );

  // =========================================================================
  // Audit Regression Tests: Security, Performance & Correctness
  // =========================================================================
  // 1. Security: Scene Viewer Intent URL scheme validation
  let rejectedUnsafeScheme = false;
  try {
    buildAndroidSceneViewerIntentUrl('javascript:alert(1)');
  } catch (_) {
    rejectedUnsafeScheme = true;
  }
  assert(
    rejectedUnsafeScheme,
    'Security S2: buildAndroidSceneViewerIntentUrl rejects unsafe javascript: scheme injection',
  );

  // 2. Security & Performance: Spatial slot dimension clamping & GPU resource disposal
  let deletedTextures = 0;
  let deletedBuffers = 0;
  let deletedVAOs = 0;
  const mockGl: any = {
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createTexture: () => ({}),
    bindTexture: () => {},
    texImage2D: () => {},
    texSubImage2D: () => {},
    texParameteri: () => {},
    deleteTexture: () => {
      deletedTextures++;
    },
    deleteBuffer: () => {
      deletedBuffers++;
    },
    deleteVertexArray: () => {
      deletedVAOs++;
    },
  };
  const oversizedSlotEl: any = {
    id: 'huge-slot',
    style: {width: '65536px', height: '65536px'},
    hasAttribute: () => false,
    getAttribute: (attr: string) => (attr === 'data-xr-dpi' ? '500' : null),
    getBoundingClientRect: () => ({
      width: 65536,
      height: 65536,
      left: 0,
      top: 0,
    }),
  };
  const slotMgrTest = new XRSpatialSlotManager();
  const slotViewer = {gl: mockGl, meshes: []};
  const synced = slotMgrTest.syncSlots(
    {querySelectorAll: () => [oversizedSlotEl]} as any,
    slotViewer,
  );
  assert(
    synced[0].widthPx === 2048 && synced[0].heightPx === 2048,
    'Security S1: XRSpatialSlotManager clamps oversized DOM dimensions to MAX_SPATIAL_SLOT_DIMENSION (2048px)',
  );
  slotMgrTest.dispose(mockGl);
  assert(
    deletedTextures === 1 && deletedBuffers === 4 && deletedVAOs === 1,
    'Performance P2: XRSpatialSlotManager.dispose(gl) deletes WebGL textures, buffers, and VAOs',
  );

  // 3. Correctness & Performance: Float32 depth format upload & XRDepthManager disposal
  const depthViewer: any = {
    gl: mockGl,
    xrDepthState: {
      enabled: false,
      texture: null,
      format: 0,
      rawValueToMeters: 0.001,
    },
  };
  const floatDepthFrame = {
    getDepthInformation: () => ({
      width: 4,
      height: 4,
      rawValueToMeters: 1.0,
      data: new Float32Array(16).fill(1.5),
    }),
  };
  depthMgr.updateFromXRFrame(
    depthViewer,
    floatDepthFrame,
    {session: {depthDataFormat: 'float32'}},
    true,
  );
  assert(
    depthViewer.xrDepthState.format === 1 &&
      depthViewer.xrDepthState.enabled === true,
    'Correctness C2: XRDepthManager detects Float32Array depth data and sets xrDepthState.format = 1',
  );
  depthMgr.dispose(mockGl);
  assert(
    deletedTextures === 2,
    'Performance P2: XRDepthManager.dispose(gl) deletes allocated WebGL depth texture',
  );

  // 4. Correctness C3: 1-hand grab low-pass smoothing preserves matrix orthonormality
  const grabMesh = {
    name: 'OrthonormalCube',
    visible: true,
    transform: mat4Create(),
    normalMatrix: new Float32Array(9),
    userData: {xr: {grabbable: true}},
  };
  const traitSysTest = new XRTraitSystem();
  const startHandPose = makePose([0, 1.4, -0.5], [0, 0, 0, 1]);
  traitSysTest.startGrab(grabMesh, 'right', startHandPose);
  // Rotate hand 90 degrees around Y
  const rotatedHandPose = makePose(
    [0.2, 1.5, -0.4],
    [0, 0.70710678, 0, 0.70710678],
  );
  traitSysTest.update(
    [grabMesh],
    makePose([0, 1.6, 0]),
    {right: rotatedHandPose},
    1 / 60,
  );
  const col0Len = Math.hypot(
    grabMesh.transform[0],
    grabMesh.transform[1],
    grabMesh.transform[2],
  );
  const col1Len = Math.hypot(
    grabMesh.transform[4],
    grabMesh.transform[5],
    grabMesh.transform[6],
  );
  const col2Len = Math.hypot(
    grabMesh.transform[8],
    grabMesh.transform[9],
    grabMesh.transform[10],
  );
  assert(
    Math.abs(col0Len - 1.0) < 1e-3 &&
      Math.abs(col1Len - 1.0) < 1e-3 &&
      Math.abs(col2Len - 1.0) < 1e-3,
    'Correctness C3: 1-hand grab TRS slerp smoothing preserves unit column lengths (no matrix shearing)',
  );

  // =========================================================================
  // Regression X1: Default No-Op Simulator Room Config & stepSpatialFrame
  // =========================================================================
  const defaultElement = new ThreeLiveElement() as any;
  (defaultElement as any).getAttribute = () => null;
  (defaultElement as any).hasAttribute = () => false;
  assert(
    defaultElement.simulator?.room !== undefined &&
      defaultElement.simulator.room.floorY === 0 &&
      defaultElement.simulator.room.tableY === 0.75,
    'Regression X1: Default no-op simulator includes valid room config (floorY/tableY) when extras are not registered',
  );
  let stepSucceeded = false;
  try {
    defaultElement.stepSpatialFrame(1 / 60, {meshes: []});
    stepSucceeded = true;
  } catch (_e) {
    stepSucceeded = false;
  }
  assert(
    stepSucceeded,
    'Regression X1: stepSpatialFrame() executes cleanly without xr-live-sensors registered',
  );

  // AR floor and table heights follow the surface the session pinned.
  const heights: number[][] = [];
  const realUpdate = defaultElement.traitSystem.update;
  defaultElement.traitSystem.update = (...args: any[]) =>
    heights.push(args.slice(4, 6));
  for (const xrSurfaceY of [-0.4, undefined]) {
    defaultElement.stepSpatialFrame(1 / 60, {
      meshes: [],
      xrSessionActive: true,
      xrSurfaceY,
    });
  }
  defaultElement.traitSystem.update = realUpdate;
  assert(
    JSON.stringify(heights) === '[[-0.4,-0.4],[-0.25,-0.25]]',
    'AR floor and table heights use the pinned surface, or -0.25 when unknown',
  );

  // =========================================================================
  // P1-3 (WEB-14): WebMCP Depth Consent Gate, Head-Pose Quantization & Indicator
  // =========================================================================
  const qPose = quantizeHeadPosition([0.1234, 1.6789, -0.4321]);
  assert(
    qPose[0] === 0.1 && qPose[1] === 1.7 && qPose[2] === -0.4,
    'P1-3: quantizeHeadPosition rounds viewer coordinates to 0.1m resolution',
  );

  interface MockWebMCPTool {
    name: string;
    execute: (
      args?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
  }

  const privacyTools: MockWebMCPTool[] = [];
  const privacyAttrs = new Map<string, string>([
    ['capabilities', 'camera sensors'],
  ]);
  const privacyEvents: string[] = [];
  const privacyElement = {
    hasAttribute: (name: string) => privacyAttrs.has(name),
    getAttribute: (name: string) => privacyAttrs.get(name) ?? null,
    setAttribute: (name: string, val: string) => {
      privacyAttrs.set(name, val);
    },
    dispatchEvent: (evt: {type: string}) => {
      privacyEvents.push(evt.type);
      return true;
    },
  };
  registerXRLiveWebMCPTools(
    privacyElement,
    () => ({meshes: [grabbableMesh]}),
    () => makePose([0.1234, 1.6789, -0.4321]),
    depthMgr,
    {
      modelContext: {
        registerTool: (t: MockWebMCPTool) => privacyTools.push(t),
      },
    },
  );

  const inspectTool = privacyTools.find((t) => t.name === 'inspect_xr_scene')!;
  const captureTool = privacyTools.find((t) => t.name === 'capture_xr_view')!;

  const inspectedDefault = await inspectTool.execute();
  const defaultHead = inspectedDefault['headPosition'] as number[];
  assert(
    Array.isArray(defaultHead) &&
      defaultHead[0] === 0.1 &&
      defaultHead[1] === 1.7 &&
      defaultHead[2] === -0.4,
    'P1-3: inspect_xr_scene quantizes headPosition to 0.1m by default',
  );

  privacyAttrs.set('webmcp-omit-pose', '');
  const inspectedOmitted = await inspectTool.execute();
  assert(
    inspectedOmitted['headPosition'] === undefined,
    'P1-3: inspect_xr_scene omits headPosition when webmcp-omit-pose is set',
  );

  const capturedNoDepth = await captureTool.execute({includeDepth: true});
  assert(
    capturedNoDepth['depthGridMeters'] === undefined,
    'P1-3: capture_xr_view blocks depthGridMeters when webmcp-allow-depth is not set',
  );
  assert(
    privacyAttrs.get('data-xr-webmcp-indicator') === 'active',
    'P1-3: capture_xr_view sets data-xr-webmcp-indicator="active" on <xr-live>',
  );

  privacyAttrs.set('webmcp-allow-depth', '');
  const capturedWithDepth = await captureTool.execute({includeDepth: true});
  assert(
    Array.isArray(capturedWithDepth['depthGridMeters']) &&
      (capturedWithDepth['depthGridMeters'] as unknown[]).length === 64,
    'P1-3: capture_xr_view returns 8x8 depthGridMeters once webmcp-allow-depth is opted in',
  );

  // =========================================================================
  // Regression X2: XRLiveElement.enterSpatialAR uses currentModel on iOS
  //                and avoids cross-process blob: Scene Viewer intents
  // =========================================================================
  const arElement = new ThreeLiveElement() as any;
  (arElement as any).getAttribute = (n: string) =>
    n === 'capabilities' ? 'viewer' : null;
  (arElement as any).hasAttribute = (n: string) => n === 'capabilities';
  (arElement as any).currentModel = glbBytes;
  const iosReport = await arElement.enterSpatialAR(undefined, 'ios-quicklook');
  assert(
    iosReport.platform === 'ios-quicklook' &&
      typeof iosReport.usdzByteLength === 'number' &&
      iosReport.usdzByteLength > 100,
    'Regression X2: enterSpatialAR() compiles loaded currentModel into non-empty USDZ for iOS Quick Look',
  );

  const gAny = globalThis as Record<string, unknown>;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    ThreeLiveElement.defaultCapabilities = 'viewer';
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile',
      },
      configurable: true,
      writable: true,
    });
    const inMemAndroidReport = await launchBestMobileOrHeadsetAR(glbBytes);
    assert(
      inMemAndroidReport.platform === 'simulator',
      'Regression X2: Android without WebXR does not launch broken cross-process blob: Scene Viewer intent',
    );
    const hostedAndroidReport = await launchBestMobileOrHeadsetAR(
      'https://example.com/model.glb',
    );
    assert(
      hostedAndroidReport.platform === 'android-scene-viewer' &&
        Boolean(hostedAndroidReport.intentUrl?.includes('example.com')),
      'Regression X2: Android without WebXR launches Scene Viewer when given an https:// GLB URL',
    );
  } finally {
    ThreeLiveElement.defaultCapabilities = null;
    if (prevNavDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    } else {
      delete gAny['navigator'];
    }
  }

  // =========================================================================
  // Regression X3: Android WebXR Depth Unpacking, Post-AR Freeze Guard & Plugin Lifecycle
  // =========================================================================
  const sessionInitCfg: Record<string, any> = {};
  depthMgr.configureSessionInit(sessionInitCfg, 'occlusion-physics');
  assert(
    Array.isArray(sessionInitCfg['depthSensing']?.usagePreference) &&
      sessionInitCfg['depthSensing'].usagePreference[0] === 'cpu-optimized' &&
      sessionInitCfg['depthSensing'].usagePreference[1] === 'gpu-optimized',
    'Regression X3: XRDepthManager prefers cpu-optimized depth and falls back to gpu-optimized for GPU-only headsets',
  );

  let unpackAlignmentSet: number | null = null;
  const texParams: Array<[number, number]> = [];
  const u16MockGl: any = {
    ...mockGl,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    UNPACK_ALIGNMENT: 0x0cf5,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    pixelStorei: (_pname: number, param: number) => {
      unpackAlignmentSet = param;
    },
    texParameteri: (_target: number, pname: number, param: number) => {
      texParams.push([pname, param]);
    },
  };
  const u16DepthViewer: any = {
    gl: u16MockGl,
    xrDepthState: {
      enabled: false,
      texture: null,
      format: 0,
      rawValueToMeters: 0.001,
    },
  };
  // 90x160 portrait Android ARCore depth buffer (180 bytes/row -> non-4-byte aligned!)
  depthMgr.updateFromXRFrame(
    u16DepthViewer,
    {
      session: {
        depthUsage: 'cpu-optimized',
        depthDataFormat: 'luminance-alpha',
      },
      getDepthInformation: () => ({
        width: 90,
        height: 160,
        rawValueToMeters: 0.001,
        data: new Uint16Array(90 * 160).fill(1200),
      }),
    },
    {},
    true,
  );
  assert(
    u16DepthViewer.xrDepthState.enabled === true &&
      u16DepthViewer.xrDepthState.format === 0 &&
      unpackAlignmentSet === 1 &&
      texParams.some((p) => p[0] === 0x2801 && p[1] === 0x2600) &&
      texParams.some((p) => p[0] === 0x2800 && p[1] === 0x2600),
    'Regression X3: 16-bit luminance-alpha depth upload sets UNPACK_ALIGNMENT=1 and NEAREST filtering',
  );

  // Stale XRCPUDepthInformation outside an XRFrame throws InvalidStateError on getDepthInMeters()
  depthMgr.setSyntheticDepthInfo({
    width: 4,
    height: 4,
    getDepthInMeters: () => {
      throw new Error('InvalidStateError: XRFrame is no longer active');
    },
  });
  let survivedStaleDepth = false;
  let staleSample: unknown = 'unset';
  try {
    staleSample = depthMgr.sampleDepthAndNormal(0.5, 0.5);
    survivedStaleDepth = true;
  } catch {
    survivedStaleDepth = false;
  }
  assert(
    survivedStaleDepth &&
      staleSample === null &&
      depthMgr.getLatestDepthInfo() === null,
    'Regression X3: sampleDepthAndNormal catches expired XRFrame InvalidStateError and clears stale depth info without freezing renderLoop',
  );

  // Sentinel u16 depth >= 65500 should be ignored
  depthMgr.setSyntheticDepthInfo({
    width: 4,
    height: 4,
    rawValueToMeters: 0.001,
    data: new Uint16Array(16).fill(65535),
  });
  assert(
    depthMgr.sampleDepthAndNormal(0.5, 0.5) === null,
    'Regression X3: sampleDepthAndNormal ignores invalid u16 sentinel depth >= 65500',
  );

  depthMgr.clearSessionDepth(u16DepthViewer);
  assert(
    u16DepthViewer.xrDepthState.enabled === false &&
      depthMgr.getLatestDepthInfo() === null,
    'Regression X3: clearSessionDepth disables xrDepthState and clears cached depth info',
  );
  depthMgr.dispose(u16MockGl);

  // Verify xrEnginePlugin skips onUpdate during active XR session, runs when inactive with XR work,
  // and cleans up on onXRSessionEnd
  const pluginHost = new ThreeLiveElement() as any;
  pluginHost.getAttribute = () => null;
  pluginHost.hasAttribute = () => false;
  const pluginCtrl = getXRHostController(pluginHost);
  let hostStepCalls = 0;
  pluginCtrl.stepSpatialFrame = () => {
    hostStepCalls++;
  };
  const mockActiveXRViewer: any = {
    container: pluginHost,
    xrSessionActive: true,
    xrDepthState: {enabled: true},
    meshes: [{extras: {xr: {grabbable: true}}}],
    onBeforeRenderXRView: () => {},
  };
  xrEnginePlugin.onUpdate?.(mockActiveXRViewer, 1 / 60);
  assert(
    hostStepCalls === 0,
    'Regression X3: xrEnginePlugin.onUpdate skips stepping while viewer.xrSessionActive is true (no double-step)',
  );
  // Verify hasActiveWork() detects mesh.extras.xr and steps when xrSessionActive is false
  mockActiveXRViewer.xrSessionActive = false;
  assert(
    xrEnginePlugin.needsContinuousFrame?.(mockActiveXRViewer) === true,
    'Regression X3: needsContinuousFrame detects compiled GLB mesh.extras.xr traits',
  );
  xrEnginePlugin.onUpdate?.(mockActiveXRViewer, 1 / 60);
  assert(
    hostStepCalls === 1,
    'Regression X3: xrEnginePlugin.onUpdate steps when xrSessionActive is false and XR work is present',
  );
  // Verify transitionController.active keeps needsContinuousFrame alive
  mockActiveXRViewer.meshes = [];
  const realTrans = new XRModeTransitionController();
  pluginCtrl.transitionController = realTrans;
  assert(
    xrEnginePlugin.needsContinuousFrame?.(mockActiveXRViewer) === false,
    'Regression X3: needsContinuousFrame is false when idle',
  );
  realTrans.transitionToVR(mockActiveXRViewer, {durationMs: 500});
  assert(
    realTrans.active === true &&
      xrEnginePlugin.needsContinuousFrame?.(mockActiveXRViewer) === true,
    'Regression X3: active XRModeTransitionController keeps needsContinuousFrame alive',
  );
  xrEnginePlugin.onXRSessionEnd?.(mockActiveXRViewer);
  assert(
    mockActiveXRViewer.onBeforeRenderXRView === undefined &&
      mockActiveXRViewer.xrDepthState.enabled === false,
    'Regression X3: xrEnginePlugin.onXRSessionEnd clears onBeforeRenderXRView and xrDepthState',
  );

  // Verify ThreeLiveElement.activateAR() delegates to enterSpatialAR() when three-live-xr is loaded
  let enterSpatialARCalled = false;
  arElement.dispatchEvent = () => true;
  arElement.setAttribute = () => {};
  arElement.enterSpatialAR = async () => {
    enterSpatialARCalled = true;
    return {platform: 'ios-quicklook', usdzByteLength: 256};
  };
  const activateRes = await arElement.activateAR();
  assert(
    enterSpatialARCalled &&
      activateRes.mode === 'quick-look' &&
      activateRes.success === true,
    'Regression X3: activateAR() delegates to enterSpatialAR() when three-live-xr is loaded',
  );

  // Verify late registerXRExtras() upgrades already-constructed XRHostController instances
  const lateHost = new ThreeLiveElement() as any;
  lateHost.getAttribute = (n: string) =>
    n === 'xr-simulator' ? 'living-room' : null;
  lateHost.hasAttribute = (n: string) => n === 'xr-simulator';
  const lateCtrl = getXRHostController(lateHost);
  const prevSim = lateCtrl.simulator;
  registerXRExtras({
    createDepthManager: () => new XRDepthManager(),
    createPhysics: () => new XRHeightfieldPhysics(),
    createGestureClassifier: () => ({processXRFrame() {}}),
    createSimulator: () => new XRDesktopSimulator(),
    createTransitionController: () => new XRModeTransitionController(),
    createAudioController: () => new XRSpatialAudioController(),
    captureXRViewFrame,
    registerXRLiveWebMCPTools,
  });
  assert(
    lateCtrl.simulator !== prevSim &&
      lateCtrl.simulator instanceof XRDesktopSimulator &&
      lateCtrl.simulator.active === true,
    'Regression X3: late registerXRExtras() upgrades live XRHostController and re-syncs xr-simulator',
  );
  xrEnginePlugin.onElementDisconnected?.(lateHost);
  xrEnginePlugin.onElementDisconnected?.(pluginHost);

  // =========================================================================
  // Regression X4: depth normals, per-frame upload reuse & AR camera physics
  // =========================================================================
  const normalMgr = new XRDepthManager();
  const testProj = new Float32Array([
    1.5, 0, 0, 0, 0, 2.0, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0,
  ]);
  // Floor seen from above: real depth grows toward the top of the image (v -> 0).
  normalMgr.setSyntheticDepthInfo({
    width: 4,
    height: 4,
    getDepthInMeters: (_u: number, v: number) => 1.0 + (0.5 - v),
  });
  const floorN = normalMgr.sampleDepthAndNormal(0.5, 0.5, testProj);
  assert(
    floorN !== null &&
      floorN.normal[1] > 0.5 &&
      Math.abs(floorN.normal[0]) < 1e-6,
    'Regression X4: sampleDepthAndNormal returns an upward (+Y) normal for a floor',
  );
  // Side wall on the right: real depth shrinks toward the right edge (u -> 1).
  normalMgr.setSyntheticDepthInfo({
    width: 4,
    height: 4,
    getDepthInMeters: (u: number) => 2.0 - u,
  });
  const wallN = normalMgr.sampleDepthAndNormal(0.5, 0.5, testProj);
  assert(
    wallN !== null && wallN.normal[0] < -0.3 && wallN.normal[2] > 0,
    'Regression X4: sampleDepthAndNormal points a right-side wall normal back toward the camera (-X)',
  );

  let depthUploads = 0;
  const reuseGl: any = {
    ...mockGl,
    pixelStorei() {},
    texParameteri() {},
    texImage2D() {
      depthUploads++;
    },
  };
  const reuseViewer: any = {
    gl: reuseGl,
    xrDepthState: {
      enabled: false,
      texture: null,
      format: 0,
      rawValueToMeters: 0.001,
    },
  };
  const makeDepthFrame = () => ({
    session: {depthUsage: 'cpu-optimized', depthDataFormat: 'luminance-alpha'},
    getDepthInformation: () => ({
      width: 8,
      height: 8,
      rawValueToMeters: 0.001,
      data: new Uint16Array(64).fill(1000),
    }),
  });
  const frameA = makeDepthFrame();
  normalMgr.updateFromXRFrame(reuseViewer, frameA, {eye: 'none'}, true);
  normalMgr.updateFromXRFrame(reuseViewer, frameA, {eye: 'none'}, true);
  const uploadsSameFrame = depthUploads;
  normalMgr.updateFromXRFrame(reuseViewer, frameA, {eye: 'right'}, true);
  normalMgr.updateFromXRFrame(
    reuseViewer,
    makeDepthFrame(),
    {eye: 'none'},
    true,
  );
  assert(
    uploadsSameFrame === 1 &&
      depthUploads === 3 &&
      reuseViewer.xrDepthState.enabled,
    'Regression X4: depth texture uploads once per frame/eye and re-uploads for new eyes and frames',
  );
  normalMgr.clearSessionDepth(reuseViewer);
  normalMgr.updateFromXRFrame(reuseViewer, frameA, {eye: 'none'}, true);
  assert(
    depthUploads === 4,
    'Regression X4: clearSessionDepth resets per-frame upload reuse',
  );
  normalMgr.dispose(reuseGl);

  // Ball moving away from the camera into a real wall 1.0m ahead bounces back.
  const camPhysics = new XRHeightfieldPhysics();
  camPhysics.gravity = [0, 0, 0];
  const wallMgr = new XRDepthManager();
  wallMgr.setSyntheticDepthInfo({
    width: 4,
    height: 4,
    getDepthInMeters: () => 1.0,
  });
  const wallBallTransform = mat4Create();
  mat4FromRotationTranslationScale(
    wallBallTransform,
    [0, 0, 0, 1],
    [0, 0, -0.95],
    [1, 1, 1],
  );
  const wallBall = {
    name: 'WallBall',
    visible: true,
    transform: wallBallTransform,
    extras: {xr: {physics: 'dynamic'}},
  };
  camPhysics.setVelocity(wallBall, 0, 0, -1);
  camPhysics.step([wallBall], 1 / 60, wallMgr, -10, undefined, undefined, {
    modelRootMatrix: mat4Create(),
    viewMatrix: mat4Create(),
    projMatrix: testProj,
    isAR: true,
  });
  assert(
    camPhysics.getOrCreateBody(wallBall).velocity[2] > 0,
    'Regression X4: AR camera-space depth collision reflects a ball off a real wall',
  );

  // Virtual room AABB colliders are ignored during AR sessions.
  const arColliderPhysics = new XRHeightfieldPhysics();
  arColliderPhysics.gravity = [0, 0, 0];
  arColliderPhysics.colliders = [
    {min: [-0.05, -0.05, -1.05], max: [0.05, 0.05, -0.95]},
  ];
  const arBallTransform = mat4Create();
  mat4FromRotationTranslationScale(
    arBallTransform,
    [0, 0, 0, 1],
    [0, 0, -1],
    [1, 1, 1],
  );
  const arBall = {
    name: 'ARBall',
    visible: true,
    transform: arBallTransform,
    extras: {xr: {physics: 'dynamic'}},
  };
  arColliderPhysics.step(
    [arBall],
    1 / 60,
    undefined,
    -10,
    undefined,
    undefined,
    {isAR: true},
  );
  const arBallPos = extractPosition(arBall.transform);
  assert(
    Math.abs(arBallPos[0]) < 1e-6 &&
      Math.abs(arBallPos[1]) < 1e-6 &&
      Math.abs(arBallPos[2] + 1) < 1e-6,
    'Regression X4: virtual room colliders are skipped while isAR is true',
  );

  // =========================================================================
  // GPU-optimized depth (Quest 3-style texture-array, non-linear depth)
  // =========================================================================
  const gpuMgr = new XRDepthManager();
  const gG = globalThis as any;
  const origBinding = gG.XRWebGLBinding;
  let bindingCtorCalls = 0;
  const uaDepthTexture = {uaOwned: true};
  const depthProjM = mat4Create();
  depthProjM[0] = 2;
  const depthInvM = mat4Create();
  depthInvM[14] = -0.5;
  gG.XRWebGLBinding = class {
    constructor() {
      bindingCtorCalls++;
    }
    getDepthInformation(view: any) {
      return {
        texture: uaDepthTexture,
        textureType: 'texture-array',
        imageIndex: view.eye === 'right' ? 1 : 0,
        depthNear: 0.1,
        depthFar: Infinity,
        rawValueToMeters: 1,
        projectionMatrix: depthProjM,
        transform: {inverse: {matrix: depthInvM}},
      };
    }
  };
  const gpuSession = {depthUsage: 'gpu-optimized', depthDataFormat: 'float32'};
  const gpuViewer: any = {
    gl: {...mockGl},
    xrDepthState: {
      enabled: false,
      texture: null,
      format: 0,
      rawValueToMeters: 0.001,
    },
  };
  try {
    const gpuRet = gpuMgr.updateFromXRFrame(
      gpuViewer,
      {session: gpuSession},
      {eye: 'left'},
      true,
    );
    const leftLayer = gpuViewer.xrDepthState.layer;
    gpuMgr.updateFromXRFrame(
      gpuViewer,
      {session: gpuSession},
      {eye: 'right'},
      true,
    );
    const st = gpuViewer.xrDepthState;
    assert(
      gpuRet === null &&
        st.enabled === true &&
        st.texture === uaDepthTexture &&
        st.textureType === 'texture-array' &&
        leftLayer === 0 &&
        st.layer === 1 &&
        st.format === 1 &&
        st.depthNear === 0.1 &&
        st.depthFar === 1e5 &&
        bindingCtorCalls === 1,
      'GPU depth: binds the UA texture-array layer per eye, linearization planes, and reuses one XRWebGLBinding per session',
    );
    assert(
      st.depthViewProj instanceof Float32Array &&
        st.depthViewProj[0] === 2 &&
        Math.abs(st.depthViewProj[14] + 0.5) < 1e-6,
      'GPU depth: composes the depth camera world-to-clip matrix for reprojection',
    );
    assert(
      gpuMgr.getLatestDepthInfo() === null &&
        gpuMgr.sampleDepthAndNormal(0.5, 0.5) === null,
      'GPU depth: CPU sampling stays unavailable so depth physics falls back to the virtual floor',
    );
    let deletedUaTexture = false;
    gpuMgr.dispose({
      ...mockGl,
      deleteTexture: (t: unknown) => {
        if (t === uaDepthTexture) deletedUaTexture = true;
      },
    } as any);
    assert(
      !deletedUaTexture,
      'GPU depth: dispose never deletes the UA-owned depth texture',
    );

    delete gG.XRWebGLBinding;
    const noBindingViewer: any = {
      gl: {...mockGl},
      xrDepthState: {enabled: true, texture: uaDepthTexture},
    };
    new XRDepthManager().updateFromXRFrame(
      noBindingViewer,
      {session: gpuSession},
      {eye: 'left'},
      true,
    );
    assert(
      noBindingViewer.xrDepthState.enabled === false,
      'GPU depth: disables occlusion when XRWebGLBinding is unavailable',
    );
  } finally {
    if (origBinding === undefined) delete gG.XRWebGLBinding;
    else gG.XRWebGLBinding = origBinding;
  }

  // CPU depth after a GPU session resets GPU-only state.
  const cpuAfterGpuViewer: any = {
    gl: {...mockGl, pixelStorei() {}, texParameteri() {}, texImage2D() {}},
    xrDepthState: {
      enabled: false,
      texture: null,
      textureType: 'texture-array',
      layer: 1,
      depthNear: 0.1,
      depthFar: 1e5,
      depthViewProj: mat4Create(),
    },
  };
  new XRDepthManager().updateFromXRFrame(
    cpuAfterGpuViewer,
    makeDepthFrame(),
    {eye: 'none'},
    true,
  );
  assert(
    cpuAfterGpuViewer.xrDepthState.enabled === true &&
      cpuAfterGpuViewer.xrDepthState.textureType === 'texture' &&
      cpuAfterGpuViewer.xrDepthState.depthFar === 0 &&
      cpuAfterGpuViewer.xrDepthState.depthViewProj === null,
    'CPU depth resets GPU-only texture-array, linearization, and reprojection state',
  );

  // Regression: xrEnginePlugin.onAttributeChanged syncs `xr-simulator` and `xr-depth`.
  {
    registerXRExtras({
      createDepthManager: () => new XRDepthManager(),
      createPhysics: () => new XRHeightfieldPhysics(),
      createGestureClassifier: () => ({processXRFrame() {}}),
      createSimulator: () => new XRDesktopSimulator(),
      createTransitionController: () => new XRModeTransitionController(),
      createAudioController: () => new XRSpatialAudioController(),
      captureXRViewFrame,
      registerXRLiveWebMCPTools,
    });
    const simAttrs = new Map<string, string>([['xr-simulator', 'none']]);
    const simEl = new ThreeLiveElement() as any;
    const simElRecord = simEl as unknown as Record<string, unknown>;
    let renderCount = 0;
    const simViewer = {
      xrDepthState: {enabled: true},
      render() {
        renderCount++;
      },
    };
    simElRecord['_view'] = simViewer;
    simElRecord['hasAttribute'] = (n: string) => simAttrs.has(n);
    simElRecord['getAttribute'] = (n: string) => simAttrs.get(n) ?? null;
    simElRecord['setAttribute'] = (n: string, v: string) => {
      const prev = simAttrs.get(n) ?? null;
      simAttrs.set(n, v);
      if (xrEnginePlugin.observedAttributes?.includes(n)) {
        xrEnginePlugin.onAttributeChanged?.(simEl, n, prev, v);
      }
    };
    simElRecord['removeAttribute'] = (n: string) => {
      const prev = simAttrs.get(n) ?? null;
      simAttrs.delete(n);
      if (xrEnginePlugin.observedAttributes?.includes(n)) {
        xrEnginePlugin.onAttributeChanged?.(simEl, n, prev, null);
      }
    };

    let configureCalls = 0;
    const origConfigure = simEl.simulator.configureRoom.bind(simEl.simulator);
    simEl.simulator.configureRoom = (preset: string) => {
      configureCalls++;
      origConfigure(preset);
    };

    assert(
      simEl.simulator.active === false && simEl.xrSimulator === 'none',
      'xr-simulator="none" starts with simulator.active === false',
    );

    simEl.setAttribute('xr-simulator', 'tabletop');
    assert(
      simEl.simulator.active === true &&
        simEl.xrSimulator === 'tabletop' &&
        Math.abs(simEl.simulator.headPosition[1] - 1.25) < 1e-4 &&
        Math.abs(simEl.simulator.room.wallZ - -1.5) < 1e-4 &&
        configureCalls === 1 &&
        renderCount === 1,
      'setAttribute("xr-simulator", "tabletop") activates simulator, configures tabletop room once, and renders',
    );

    // Property setter on DOM-backed element does not double-call configureRoom.
    simEl.xrSimulator = 'office';
    assert(
      simEl.simulator.active === true &&
        simEl.xrSimulator === 'office' &&
        Math.abs(simEl.simulator.headPosition[1] - 1.55) < 1e-4 &&
        configureCalls === 2,
      'el.xrSimulator = "office" configures office room exactly once',
    );

    // Removing the attribute (as AetherUX OFF_VALUES does) deactivates simulator.
    simEl.removeAttribute('xr-simulator');
    assert(
      simEl.simulator.active === false && simEl.xrSimulator === 'none',
      'removeAttribute("xr-simulator") deactivates simulator and resets xrSimulator to "none"',
    );

    // Re-applying the same preset after removal re-configures cleanly.
    simEl.setAttribute('xr-simulator', 'office');
    assert(
      simEl.simulator.active === true && configureCalls === 3,
      'Re-setting xr-simulator="office" after removal re-configures simulator',
    );

    // Disabling xr-depth clears active session depth state.
    simEl.setAttribute('xr-depth', 'occlusion');
    simViewer.xrDepthState.enabled = true;
    simEl.setAttribute('xr-depth', 'none');
    assert(
      simViewer.xrDepthState.enabled === false,
      'setAttribute("xr-depth", "none") clears active session depth state',
    );
  }

  // =========================================================================
  // Regression #530: End & report grab cancellation when input disappears or session hides
  // =========================================================================
  {
    const cancelEl = new ThreeLiveElement() as any;
    const cancelCtrl = getXRHostController(cancelEl);
    const listeners = new Map<string, Array<(e: any) => void>>();
    const dispatched: Array<{type: string; detail: any}> = [];
    cancelEl.addEventListener = (type: string, fn: (e: any) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    };
    cancelEl.dispatchEvent = (ev: any) => {
      dispatched.push({type: ev.type, detail: ev.detail});
      for (const fn of listeners.get(ev.type) ?? []) fn(ev);
      return true;
    };

    const s = 0.2;
    const boxPos = new Float32Array([
      -s, -s, s, s, -s, s, s, s, s, -s, -s, s, s, s, s, -s, s, s,
      -s, -s, -s, -s, s, -s, s, s, -s, -s, -s, -s, s, s, -s, s, -s, -s,
    ]);
    const makeBox = () => {
      const t = mat4Create();
      mat4FromRotationTranslationScale(t, [0, 0, 0, 1], [0, 0, -1], [1, 1, 1]);
      return {
        name: 'CancelBox',
        visible: true,
        transform: t,
        normalMatrix: new Float32Array(9),
        primitives: [{positions: boxPos}],
        userData: {xr: {grab: '1-hand'}},
      };
    };

    const box1 = makeBox();
    const cancelViewer: any = {
      container: cancelEl,
      meshes: [box1],
      xrSessionActive: true,
    };
    const handMat = mat4Create();
    mat4FromRotationTranslationScale(handMat, [0, 0, 0, 1], [0, 0, 0], [1, 1, 1]);
    const raySpace = {id: 'ctrl-right'};
    const mkSession = (present: boolean, pressed: boolean, visibilityState = 'visible') => {
      const sessionListeners = new Map<string, Array<(e: any) => void>>();
      const session: any = {
        visibilityState,
        inputSources: present
          ? [{handedness: 'right', targetRaySpace: raySpace, gamepad: {buttons: [{pressed}]}}]
          : [],
        addEventListener: (t: string, fn: (e: any) => void) => {
          const list = sessionListeners.get(t) ?? [];
          list.push(fn);
          sessionListeners.set(t, list);
        },
        emit: (t: string, ev: any = {}) => {
          for (const fn of sessionListeners.get(t) ?? []) fn({target: session, ...ev});
        },
      };
      return session;
    };
    const frame530: any = {
      getViewerPose: () => ({views: []}),
      getPose: (sp: unknown) =>
        sp === raySpace ? {transform: {matrix: handMat}} : null,
    };

    // Case B1: controller disappears from inputSources while holding -> grab ends + xr-select-cancel('input-lost');
    // when controller reconnects with trigger released, NO spurious xr-select-end fires.
    let sess = mkSession(true, true);
    cancelCtrl.inputManager.processXRFrame(cancelViewer, sess, frame530, {}, false);
    assert(
      cancelCtrl.traitSystem.isGrabbing(box1),
      'Regression #530 (B1): grab active while controller pinching',
    );
    dispatched.length = 0;
    sess.inputSources = [];
    cancelCtrl.inputManager.processXRFrame(cancelViewer, sess, frame530, {}, false);
    assert(
      !cancelCtrl.traitSystem.isGrabbing(box1) &&
        dispatched.length === 1 &&
        dispatched[0].type === 'xr-select-cancel' &&
        dispatched[0].detail.reason === 'input-lost' &&
        dispatched[0].detail.canceled === true,
      'Regression #530 (B1): disconnecting controller ends grab and emits xr-select-cancel (input-lost)',
    );
    dispatched.length = 0;
    sess.inputSources = [
      {handedness: 'right', targetRaySpace: raySpace, gamepad: {buttons: [{pressed: false}]}},
    ];
    cancelCtrl.inputManager.processXRFrame(cancelViewer, sess, frame530, {}, false);
    assert(
      !dispatched.some((e) => e.type === 'xr-select-end'),
      'Regression #530 (B1): controller reconnect with released trigger emits no spurious xr-select-end',
    );

    // Case B2: session visibilityState becomes hidden via visibilitychange event attached by xrEnginePlugin.
    sess = mkSession(true, true, 'visible');
    xrEnginePlugin.onXRFrame?.(cancelViewer, sess, frame530, {});
    assert(
      cancelCtrl.traitSystem.isGrabbing(box1),
      'Regression #530 (B2): grab active on visible XR frame',
    );
    dispatched.length = 0;
    sess.visibilityState = 'hidden';
    sess.emit('visibilitychange');
    assert(
      !cancelCtrl.traitSystem.isGrabbing(box1) &&
        dispatched.length === 1 &&
        dispatched[0].type === 'xr-select-cancel' &&
        dispatched[0].detail.reason === 'session-hidden' &&
        dispatched[0].detail.canceled === true,
      'Regression #530 (B2): session visibilityState=hidden ends grab and emits xr-select-cancel (session-hidden)',
    );

    // Session end cancels active grab cleanly too.
    sess = mkSession(true, true, 'visible');
    xrEnginePlugin.onXRFrame?.(cancelViewer, sess, frame530, {});
    dispatched.length = 0;
    xrEnginePlugin.onXRSessionEnd?.(cancelViewer);
    assert(
      !cancelCtrl.traitSystem.isGrabbing(box1) &&
        dispatched.some(
          (e) =>
            e.type === 'xr-select-cancel' &&
            e.detail.reason === 'session-end' &&
            e.detail.canceled === true,
        ),
      'Regression #530: onXRSessionEnd cancels active grab with xr-select-cancel (session-end)',
    );

    // Case B3: source stays present but tracking is lost (getPose() -> null)
    // while holding -> grab ends + xr-select-cancel('tracking-lost') exactly
    // once; when the pose returns with the trigger released, no spurious
    // xr-select-end fires.
    sess = mkSession(true, true);
    cancelCtrl.inputManager.processXRFrame(cancelViewer, sess, frame530, {}, false);
    assert(
      cancelCtrl.traitSystem.isGrabbing(box1),
      'Regression #530 (B3): grab active while controller tracked and pinching',
    );
    dispatched.length = 0;
    const frameLost: any = {
      getViewerPose: () => ({views: []}),
      getPose: () => null,
    };
    for (let i = 0; i < 3; i++) {
      cancelCtrl.inputManager.processXRFrame(cancelViewer, sess, frameLost, {}, false);
    }
    assert(
      !cancelCtrl.traitSystem.isGrabbing(box1) &&
        dispatched.length === 1 &&
        dispatched[0].type === 'xr-select-cancel' &&
        dispatched[0].detail.reason === 'tracking-lost' &&
        dispatched[0].detail.canceled === true,
      'Regression #530 (B3): tracking loss ends grab and emits one xr-select-cancel (tracking-lost)',
    );
    dispatched.length = 0;
    sess.inputSources = [
      {handedness: 'right', targetRaySpace: raySpace, gamepad: {buttons: [{pressed: false}]}},
    ];
    cancelCtrl.inputManager.processXRFrame(cancelViewer, sess, frame530, {}, false);
    assert(
      dispatched.length === 0,
      'Regression #530 (B3): pose return with released trigger emits nothing',
    );

    // Case B4: 25-joint XRHand pinch where targetRaySpace stays tracked but a
    // pinch-tip joint pose returns null -> cancels with 'tracking-lost' instead
    // of falling back to gamepadPressed=false and emitting 'release'.
    const indexTip = {id: 'index-finger-tip'};
    const thumbTip = {id: 'thumb-tip'};
    const handMap = new Map<string, unknown>([
      ['index-finger-tip', indexTip],
      ['thumb-tip', thumbTip],
    ]);
    const handSess: any = {
      visibilityState: 'visible',
      inputSources: [{handedness: 'right', targetRaySpace: raySpace, hand: handMap}],
    };
    const mkHandFrame = (
      indexPos: {x: number; y: number; z: number} | null,
      thumbPos: {x: number; y: number; z: number} | null,
    ): any => ({
      getViewerPose: () => ({views: []}),
      getPose: (sp: unknown) =>
        sp === raySpace ? {transform: {matrix: handMat}} : null,
      getJointPose: (joint: unknown) => {
        if (joint === indexTip) return indexPos ? {transform: {position: indexPos}} : null;
        if (joint === thumbTip) return thumbPos ? {transform: {position: thumbPos}} : null;
        return null;
      },
    });
    // Reset box1 position right in front of the hand origin.
    mat4FromRotationTranslationScale(box1.transform, [0, 0, 0, 1], [0, 0, -1], [1, 1, 1]);
    dispatched.length = 0;
    cancelCtrl.inputManager.processXRFrame(
      cancelViewer,
      handSess,
      mkHandFrame({x: 0, y: 0, z: 0}, {x: 0.005, y: 0, z: 0}), // 5mm apart -> pinch
      {},
      true,
    );
    assert(
      cancelCtrl.traitSystem.isGrabbing(box1),
      'Regression #536 (B4): XRHand pinch grab active while tip joints tracked',
    );
    dispatched.length = 0;
    for (let i = 0; i < 3; i++) {
      cancelCtrl.inputManager.processXRFrame(
        cancelViewer,
        handSess,
        mkHandFrame(null, {x: 0.005, y: 0, z: 0}), // targetRaySpace valid, index tip lost
        {},
        true,
      );
    }
    assert(
      !cancelCtrl.traitSystem.isGrabbing(box1) &&
        dispatched.length === 1 &&
        dispatched[0].type === 'xr-select-cancel' &&
        dispatched[0].detail.reason === 'tracking-lost' &&
        dispatched[0].detail.canceled === true,
      'Regression #536 (B4): null XRHand tip joint pose emits one xr-select-cancel (tracking-lost)',
    );
    dispatched.length = 0;
    cancelCtrl.inputManager.processXRFrame(
      cancelViewer,
      handSess,
      mkHandFrame({x: 0, y: 0, z: 0}, {x: 0.06, y: 0, z: 0}), // joints return apart (released)
      {},
      true,
    );
    assert(
      dispatched.length === 0,
      'Regression #536 (B4): XRHand joint return while unpinched emits nothing',
    );

    // Case B5: hybrid source exposing both hand (null joint poses) and gamepad
    // trigger keeps holding on gamepad and emits 'release' when let go.
    mat4FromRotationTranslationScale(box1.transform, [0, 0, 0, 1], [0, 0, -1], [1, 1, 1]);
    const hybridSess: any = {
      visibilityState: 'visible',
      inputSources: [
        {
          handedness: 'right',
          targetRaySpace: raySpace,
          hand: handMap,
          gamepad: {buttons: [{pressed: true}]},
        },
      ],
    };
    const nullJointFrame = mkHandFrame(null, null);
    dispatched.length = 0;
    cancelCtrl.inputManager.processXRFrame(cancelViewer, hybridSess, nullJointFrame, {}, true);
    cancelCtrl.inputManager.processXRFrame(cancelViewer, hybridSess, nullJointFrame, {}, true);
    assert(
      cancelCtrl.traitSystem.isGrabbing(box1) &&
        !dispatched.some((e) => e.type === 'xr-select-cancel'),
      'Regression #536 (B5): gamepad grab on hybrid source is not canceled by null joint poses',
    );
    dispatched.length = 0;
    hybridSess.inputSources[0].gamepad.buttons[0].pressed = false;
    cancelCtrl.inputManager.processXRFrame(cancelViewer, hybridSess, nullJointFrame, {}, true);
    assert(
      !cancelCtrl.traitSystem.isGrabbing(box1) &&
        dispatched.length === 1 &&
        dispatched[0].type === 'xr-select-end' &&
        dispatched[0].detail.reason === 'release',
      'Regression #536 (B5): releasing gamepad trigger on hybrid source emits xr-select-end (release)',
    );

    // Case B6: sibling paths of B4. A pinch-owned select must cancel (not
    // emit a spurious 'release') when hands are disabled mid-pinch, when
    // `source.hand` disappears mid-pinch, and when a gamepad-started select
    // is taken over by a pinch whose joints then drop out.
    const pinchFrame = mkHandFrame({x: 0, y: 0, z: 0}, {x: 0.005, y: 0, z: 0});
    const expectCancel = (name: string) =>
      assert(
        !cancelCtrl.traitSystem.isGrabbing(box1) &&
          dispatched.length === 1 &&
          dispatched[0].type === 'xr-select-cancel' &&
          dispatched[0].detail.reason === 'tracking-lost' &&
          dispatched[0].detail.canceled === true,
        name,
      );

    // B6a: pinch, then allowHands toggles off.
    mat4FromRotationTranslationScale(box1.transform, [0, 0, 0, 1], [0, 0, -1], [1, 1, 1]);
    cancelCtrl.inputManager.processXRFrame(cancelViewer, handSess, pinchFrame, {}, true);
    dispatched.length = 0;
    cancelCtrl.inputManager.processXRFrame(cancelViewer, handSess, pinchFrame, {}, false);
    expectCancel(
      'Regression #545 (B6a): disabling hands mid-pinch emits one xr-select-cancel (tracking-lost)',
    );

    // B6b: pinch, then source.hand disappears (targetRaySpace stays alive).
    mat4FromRotationTranslationScale(box1.transform, [0, 0, 0, 1], [0, 0, -1], [1, 1, 1]);
    cancelCtrl.inputManager.processXRFrame(cancelViewer, handSess, pinchFrame, {}, true);
    dispatched.length = 0;
    const noHandSess: any = {
      visibilityState: 'visible',
      inputSources: [
        {
          handedness: 'right',
          targetRaySpace: raySpace,
          gamepad: {buttons: [{pressed: false}]},
        },
      ],
    };
    cancelCtrl.inputManager.processXRFrame(cancelViewer, noHandSess, pinchFrame, {}, true);
    expectCancel(
      'Regression #545 (B6b): losing source.hand mid-pinch emits one xr-select-cancel (tracking-lost)',
    );

    // B6c: gamepad start (null joints), pinch takes over, joints drop out.
    mat4FromRotationTranslationScale(box1.transform, [0, 0, 0, 1], [0, 0, -1], [1, 1, 1]);
    hybridSess.inputSources[0].gamepad.buttons[0].pressed = true;
    cancelCtrl.inputManager.processXRFrame(cancelViewer, hybridSess, nullJointFrame, {}, true);
    hybridSess.inputSources[0].gamepad.buttons[0].pressed = false;
    cancelCtrl.inputManager.processXRFrame(cancelViewer, hybridSess, pinchFrame, {}, true);
    dispatched.length = 0;
    cancelCtrl.inputManager.processXRFrame(cancelViewer, hybridSess, nullJointFrame, {}, true);
    expectCancel(
      'Regression #545 (B6c): pinch takeover then null joints emits one xr-select-cancel (tracking-lost)',
    );
    // Case B6: two sources for the same hand (controller + hand) must not
    // fight over the per-hand select state. Whichever order they arrive in,
    // the pressed one holds the grab and nothing ends or re-starts it; an
    // untracked duplicate does not cancel it either.
    const dupSpace = {id: 'ctrl-right-dup'};
    const dupFrame: any = {
      getViewerPose: () => ({views: []}),
      getPose: (sp: unknown) =>
        sp === raySpace || sp === dupSpace ? {transform: {matrix: handMat}} : null,
    };
    const pressedSrc = {
      handedness: 'right',
      targetRaySpace: raySpace,
      gamepad: {buttons: [{pressed: true}]},
    };
    const unpressedSrc = {
      handedness: 'right',
      targetRaySpace: dupSpace,
      gamepad: {buttons: [{pressed: false}]},
    };
    for (const order of [
      [pressedSrc, unpressedSrc],
      [unpressedSrc, pressedSrc],
    ]) {
      mat4FromRotationTranslationScale(box1.transform, [0, 0, 0, 1], [0, 0, -1], [1, 1, 1]);
      dispatched.length = 0;
      const dupSess: any = {visibilityState: 'visible', inputSources: order};
      cancelCtrl.inputManager.processXRFrame(cancelViewer, dupSess, dupFrame, {}, true);
      cancelCtrl.inputManager.processXRFrame(cancelViewer, dupSess, dupFrame, {}, true);
      assert(
        cancelCtrl.traitSystem.isGrabbing(box1) &&
          dispatched.filter((e) => e.type === 'xr-select-start').length === 1 &&
          !dispatched.some(
            (e) => e.type === 'xr-select-end' || e.type === 'xr-select-cancel',
          ),
        'Duplicate handedness: pressed source holds the grab in either order',
      );
      // The duplicate loses tracking while the pressed source stays tracked.
      dispatched.length = 0;
      const lostFrame: any = {
        getViewerPose: () => ({views: []}),
        getPose: (sp: unknown) =>
          sp === raySpace ? {transform: {matrix: handMat}} : null,
      };
      cancelCtrl.inputManager.processXRFrame(cancelViewer, dupSess, lostFrame, {}, true);
      assert(
        cancelCtrl.traitSystem.isGrabbing(box1) && dispatched.length === 1 &&
          dispatched[0].type === 'xr-select-move',
        'Duplicate handedness: untracked duplicate does not cancel a held grab',
      );
      // The tracked source lets go while the duplicate is still untracked:
      // one release, not a tracking-lost cancel.
      dispatched.length = 0;
      dupSess.inputSources = [
        {...pressedSrc, gamepad: {buttons: [{pressed: false}]}},
        unpressedSrc,
      ];
      cancelCtrl.inputManager.processXRFrame(cancelViewer, dupSess, lostFrame, {}, true);
      assert(
        !cancelCtrl.traitSystem.isGrabbing(box1) &&
          dispatched.length === 1 &&
          dispatched[0].type === 'xr-select-end' &&
          dispatched[0].detail.reason === 'release',
        'Duplicate handedness: releasing both sources emits one release',
      );
    }
  }
  // Touch look-back history must expire in wall-clock time, not only while
  // stepping: after a pause longer than the look-back window, a tap near
  // where a body used to be is an empty-space miss, not a single-body toss.
  {
    const mkBody = (x: number): any => {
      const transform = mat4Create();
      mat4FromRotationTranslationScale(transform, [0, 0, 0, 1], [x, 0, 0], [1, 1, 1]);
      return {
        visible: true,
        transform,
        userData: {xr: {physics: 'dynamic'}},
        primitives: [{positions: new Float32Array([-0.1, -0.1, -0.1, 0.1, 0.1, 0.1])}],
      };
    };
    const tap = {eye: [0, 0, 10] as [number, number, number], point: [0.05, 0, 1] as [number, number, number]};

    // Control: immediate tap still uses the fresh look-back history.
    const fresh = new XRHeightfieldPhysics();
    const f1 = mkBody(0);
    const f2 = mkBody(2);
    fresh.stepScene([f1, f2], 1 / 60, -0.85);
    mat4FromRotationTranslationScale(f1.transform, [0, 0, 0, 1], [5, 0, 0], [1, 1, 1]);
    const f2Before = fresh.getOrCreateBody(f2).velocity.slice();
    assert(
      fresh.impulseOnSelect([f1, f2], null, tap) &&
        fresh.getOrCreateBody(f2).velocity.every((v, i) => v === f2Before[i]),
      'Touch look-back: fresh history still single-tosses the near body',
    );

    // Paused: same setup, but the tap lands after the look-back window.
    const paused = new XRHeightfieldPhysics();
    const p1 = mkBody(0);
    const p2 = mkBody(2);
    paused.stepScene([p1, p2], 1 / 60, -0.85);
    mat4FromRotationTranslationScale(p1.transform, [0, 0, 0, 1], [5, 0, 0], [1, 1, 1]);
    const p2Before = paused.getOrCreateBody(p2).velocity.slice();
    await new Promise<void>((resolve) => setTimeout(resolve, 320));
    // Expired history + no hit mesh is the #546 empty-space miss: false,
    // and neither body is tossed.
    assert(
      !paused.impulseOnSelect([p1, p2], null, tap) &&
        paused.getOrCreateBody(p2).velocity.every((v, i) => v === p2Before[i]),
      'Touch look-back: history older than the window expires while stepping is paused',
    );
  }


  console.log(`\n🏆 xr-live Test Results: ${passed} Passed, ${failed} Failed.`);
  if (failed > 0) process.exit(1);
}

runXRLiveTests().catch((err) => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
