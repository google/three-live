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

import fs from 'node:fs';
import path from 'node:path';
import {
  createThreeInteractivityRuntime,
  installInteractivity,
  ThreeInteractivityRuntime,
} from '../src/interactivity';
import {mat3NormalFromMat4, mat4Create, resolveNodeWorldMatrices} from '../src/math';
import {getRegisteredPlugins, getSharedRegistry, registerPlugin} from '../src/plugin';
import {ThreeJsView} from '../src/three-js-view';
import {
  getInteractivityVM,
  interactivityPlugin,
  InteractivityVM,
  MAX_GRAPH_NODES,
  MAX_VARIABLES,
  parseSafeGltfPointer,
  sendInteractivityEvent,
} from '../src/plugins/interactivity';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Scene,
} from '../src/three-author';
import {
  compileInteractivityGraph,
  sceneToCanvas3D,
  sceneToGLB,
} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';

registerPlugin(interactivityPlugin);

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string): void {
  if (condition) {
    console.log(`   ✅ [PASS] ${testName}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${testName}`);
    failed++;
  }
}

function approxEqual(a: number, b: number, eps = 1e-3): boolean {
  return Math.abs(a - b) <= eps;
}

// Helper to create a lightweight mock viewer from a GLBData payload
// tslint:disable-next-line:no-any
function createMockViewerFromGLBData(glbData: {gltf: any; bin: ArrayBuffer}) {
  const gltf = glbData.gltf;
  const worldMatrices = resolveNodeWorldMatrices(gltf);
  // tslint:disable-next-line:no-any
  const meshes: any[] = [];
  const nodes = gltf.nodes || [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (typeof n.mesh === 'number' && gltf.meshes?.[n.mesh]) {
      const mDef = gltf.meshes[n.mesh];
      const matIdx = mDef.primitives?.[0]?.material ?? 0;
      const matDef = gltf.materials?.[matIdx];
      const baseColor = matDef?.pbrMetallicRoughness?.baseColorFactor
        ? [...matDef.pbrMetallicRoughness.baseColorFactor]
        : [0.8, 0.8, 0.8, 1.0];
      const metallic = matDef?.pbrMetallicRoughness?.metallicFactor ?? 0.1;
      const roughness = matDef?.pbrMetallicRoughness?.roughnessFactor ?? 0.5;
      const transform = mat4Create();
      transform.set(worldMatrices[i]);
      const normalMatrix = new Float32Array(9);
      mat3NormalFromMat4(normalMatrix, transform);
      meshes.push({
        name: n.name || mDef.name || `Mesh_${meshes.length}`,
        nodeIndex: i,
        transform,
        normalMatrix,
        visible: true,
        primitives: [
          {
            materialIndex: matIdx,
            baseColor,
            metallic,
            roughness,
            pluginData: {
              morph: {
                weights: new Float32Array(8),
                numTargets: 8,
              },
            },
          },
        ],
      });
    }
  }

  // tslint:disable-next-line:no-any
  const dispatchedEvents: Array<{type: string; detail: any}> = [];
  let renderCalls = 0;
  let playingClip: string | null = null;
  let evaluatedTime: number | null = null;

  const viewer = {
    gltf,
    meshes,
    worldMatrices,
    animations: [{name: 'SpinClip', duration: 2.0, channels: []}],
    initialNodeTransforms: nodes.map(
      // tslint:disable-next-line:no-any
      (n: any) => ({
        t: n.translation ? [...n.translation] : [0, 0, 0],
        r: n.rotation ? [...n.rotation] : [0, 0, 0, 1],
        s: n.scale ? [...n.scale] : [1, 1, 1],
      }),
    ),
    container: {
      // tslint:disable-next-line:no-any
      dispatchEvent(ev: any) {
        dispatchedEvents.push({type: ev.type, detail: ev.detail});
        return true;
      },
    },
    render() {
      renderCalls++;
    },
    playAnimation(name?: string) {
      playingClip = name || 'SpinClip';
    },
    pauseAnimation() {
      playingClip = null;
    },
    evaluateAnimation(t: number) {
      evaluatedTime = t;
    },
    getRenderCalls: () => renderCalls,
    getPlayingClip: () => playingClip,
    getEvaluatedTime: () => evaluatedTime,
    dispatchedEvents,
  };

  interactivityPlugin.onLoadModel?.(viewer, gltf);
  return viewer;
}

console.log('=== Running KHR_interactivity Plugin Tests ===');

// ---------------------------------------------------------------------------
// 1. Authoring Sugar (`userData.interactivity`) -> GLB Round-Trip & Toggle
// ---------------------------------------------------------------------------
{
  const scene = new Scene();
  const box = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshStandardMaterial({color: 0xff0000}),
  );
  box.name = 'InteractiveDoor';
  box.userData.interactivity = {
    onStart: {
      action: 'setProperty',
      property: 'scale',
      value: [1.2, 1.2, 1.2],
    },
    onSelect: [
      {
        action: 'toggleTransform',
        property: 'translation',
        from: [0, 0, 0],
        to: [0, 2, 0],
        duration: 0.4,
      },
      {
        action: 'cycleMaterialColor',
        colors: [
          [1, 0, 0, 1],
          [0, 1, 0, 1],
          [0, 0, 1, 1],
        ],
        duration: 0,
      },
    ],
  };
  scene.add(box);

  // Serialize to binary GLB and parse back
  const glbBytes = sceneToGLB(scene);
  const parsed = parseGLB(glbBytes);

  assert(
    Array.isArray(parsed.gltf.extensionsUsed) &&
      parsed.gltf.extensionsUsed.includes('KHR_interactivity'),
    'sceneToGLB includes KHR_interactivity in extensionsUsed',
  );
  assert(
    Boolean(parsed.gltf.extensions?.KHR_interactivity?.graphs?.[0]?.nodes?.length),
    'sceneToGLB populates gltf.extensions.KHR_interactivity.graphs[0]',
  );

  const viewer = createMockViewerFromGLBData(parsed);

  // Verify onStart ran immediately on model load
  assert(
    approxEqual(viewer.gltf.nodes[0].scale[0], 1.2) &&
      approxEqual(viewer.meshes[0].transform[0], 1.2),
    'event/onStart sets initial node scale and syncs GPU mesh transform',
  );

  // First click: toggleTransform interpolates toward [0, 2, 0] and cycleMaterialColor switches to index 1 ([0, 1, 0, 1])
  interactivityPlugin.onMeshSelect?.(viewer, {
    meshIndex: 0,
    meshName: 'InteractiveDoor',
    nodeIndex: 0,
    distance: 2.5,
    hitPoint: [0, 0.5, 0.5],
    normal: [0, 0, 1],
    screenX: 100,
    screenY: 100,
  });

  assert(
    approxEqual(viewer.meshes[0].primitives[0].baseColor[1], 1.0) &&
      approxEqual(viewer.meshes[0].primitives[0].baseColor[0], 0.0),
    'cycleMaterialColor advances material baseColorFactor to green on first select',
  );

  // Advance tween halfway (0.2s of 0.4s -> smoothstep(0.5) = 0.5 -> y = 1.0)
  interactivityPlugin.onUpdate?.(viewer, 0.2);
  assert(
    approxEqual(viewer.gltf.nodes[0].translation[1], 1.0) &&
      approxEqual(viewer.meshes[0].transform[13], 1.0),
    'pointer/interpolate smoothly tweens node translation at midpoint (t=0.5)',
  );

  // Advance tween to completion (another 0.2s -> y = 2.0)
  interactivityPlugin.onUpdate?.(viewer, 0.25);
  assert(
    approxEqual(viewer.gltf.nodes[0].translation[1], 2.0) &&
      approxEqual(viewer.meshes[0].transform[13], 2.0),
    'pointer/interpolate reaches target translation [0, 2, 0] on completion',
  );

  // Second click: toggleTransform interpolates back toward [0, 0, 0] and color cycles to blue ([0, 0, 1, 1])
  interactivityPlugin.onMeshSelect?.(viewer, {
    meshIndex: 0,
    meshName: 'InteractiveDoor',
    nodeIndex: 0,
    distance: 2.5,
    hitPoint: [0, 2.0, 0.5],
    normal: [0, 0, 1],
    screenX: 100,
    screenY: 100,
  });
  interactivityPlugin.onUpdate?.(viewer, 0.25);
  interactivityPlugin.onUpdate?.(viewer, 0.25);

  assert(
    approxEqual(viewer.gltf.nodes[0].translation[1], 0.0) &&
      approxEqual(viewer.meshes[0].primitives[0].baseColor[2], 1.0),
    'Second select toggles translation back to [0, 0, 0] and cycles color to blue',
  );
}

// ---------------------------------------------------------------------------
// 2. Hierarchy Ancestry Matching, Visibility Propagation & Custom Events
// ---------------------------------------------------------------------------
{
  const scene = new Scene();
  const group = new Group();
  group.name = 'CabinetGroup';
  const childMesh = new Mesh(
    new BoxGeometry(0.5, 0.5, 0.5),
    new MeshStandardMaterial({color: 0xffffff}),
  );
  childMesh.name = 'CabinetHandle';
  group.add(childMesh);

  const indicatorMesh = new Mesh(
    new BoxGeometry(0.2, 0.2, 0.2),
    new MeshStandardMaterial({color: 0xffff00}),
  );
  indicatorMesh.name = 'StatusLight';

  // Attach onSelect to the PARENT group and send a custom event to hide StatusLight
  group.userData.interactivity = {
    onSelect: {
      action: 'sendEvent',
      event: 'cabinetClicked',
      values: {sourceNode: 0},
    },
  };
  indicatorMesh.userData.interactivity = {
    onReceive: {
      cabinetClicked: [
        {
          action: 'toggleVisibility',
        },
        {
          action: 'playAnimation',
          animation: 'SpinClip',
        },
      ],
    },
  };

  scene.add(group);
  scene.add(indicatorMesh);

  const canvas3d = sceneToCanvas3D(scene);
  const viewer = createMockViewerFromGLBData(canvas3d);

  // Clicking childMesh (nodeIndex 1, child of group nodeIndex 0) should trigger group's pointer/onSelect!
  interactivityPlugin.onMeshSelect?.(viewer, {
    meshIndex: 0,
    meshName: 'CabinetHandle',
    nodeIndex: 1,
    distance: 1.5,
    hitPoint: [0, 0, 0],
    normal: [0, 0, 1],
    screenX: 50,
    screenY: 50,
  });

  assert(
    viewer.dispatchedEvents.some(
      (e) =>
        e.type === 'interactivityEvent' && e.detail?.id === 'cabinetClicked',
    ),
    'Clicking child mesh triggers parent group pointer/onSelect and dispatches DOM interactivityEvent',
  );
  assert(
    viewer.meshes[1].visible === false,
    'event/receive triggers toggleVisibility on StatusLight mesh',
  );
  assert(
    viewer.getPlayingClip() === 'SpinClip',
    'event/receive triggers animation/start for SpinClip',
  );

  // Trigger custom event externally via sendInteractivityEvent to toggle visibility back on
  const sent = sendInteractivityEvent(viewer, 'cabinetClicked');
  assert(
    sent && viewer.meshes[1].visible === true,
    'sendInteractivityEvent(viewer, eventId) re-triggers event/receive and restores visibility',
  );
}

// ---------------------------------------------------------------------------
// 3. Quaternion Slerp Tween, Delays, doN, for-loop, and Math Opcodes
// ---------------------------------------------------------------------------
{
  const scene = new Scene();
  const rotor = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshStandardMaterial({color: 0x00ffff}),
  );
  scene.add(rotor);

  // Author a raw KHR_interactivity graph on scene.userData.interactivity
  // testing: pointer/interpolate on /nodes/0/rotation (slerp) -> done -> flow/delay(0.2s) -> flow/for(3) -> math/add -> variable/set
  scene.userData.interactivity = {
    declarations: [
      {op: 'event/onStart'}, // 0
      {op: 'pointer/interpolate'}, // 1
      {op: 'flow/delay'}, // 2
      {op: 'flow/for'}, // 3
      {op: 'variable/get'}, // 4
      {op: 'math/add'}, // 5
      {op: 'variable/set'}, // 6
      {op: 'animation/resetAt'}, // 7
    ],
    variables: [{id: 'accum', type: 'int', value: 0}],
    nodes: [
      {
        declaration: 0,
        flows: {out: {node: 1}},
      },
      {
        declaration: 1,
        configuration: {pointer: '/nodes/0/rotation'},
        values: {
          // 90 deg around Y axis: [0, sin(45deg), 0, cos(45deg)]
          value: {value: [0, Math.SQRT1_2, 0, Math.SQRT1_2]},
          duration: {value: 0.2},
        },
        flows: {done: {node: 2}},
      },
      {
        declaration: 2,
        values: {duration: {value: 0.1}},
        flows: {done: {node: 3}},
      },
      {
        declaration: 3,
        values: {
          startIndex: {value: 1},
          endIndex: {value: 5},
          step: {value: 1},
        },
        flows: {
          body: {node: 6},
          completed: {node: 7},
        },
      },
      {
        declaration: 4,
        configuration: {variable: 'accum'},
      },
      {
        declaration: 5,
        values: {
          a: {node: 4, socket: 'value'},
          b: {node: 3, socket: 'index'},
        },
      },
      {
        declaration: 6,
        configuration: {variable: 'accum'},
        values: {value: {node: 5, socket: 'value'}},
      },
      {
        declaration: 7,
        values: {time: {value: 1.25}},
      },
    ],
  };

  const canvas3d = sceneToCanvas3D(scene);
  const viewer = createMockViewerFromGLBData(canvas3d);
  const vm = getInteractivityVM(viewer);
  assert(Boolean(vm), 'getInteractivityVM retrieves active VM for viewer');

  // Step 0.1s: rotation slerp is at t=0.5 (45 deg around Y: sin(22.5deg) ~= 0.38268)
  interactivityPlugin.onUpdate?.(viewer, 0.1);
  const rotMid = viewer.gltf.nodes[0].rotation;
  assert(
    approxEqual(rotMid[1], Math.sin(Math.PI / 8), 1e-2) &&
      approxEqual(Math.hypot(rotMid[0], rotMid[1], rotMid[2], rotMid[3]), 1.0),
    'pointer/interpolate uses unit-quaternion slerp on /nodes/0/rotation',
  );

  // Step 0.15s: rotation tween completes and schedules 0.1s delay
  interactivityPlugin.onUpdate?.(viewer, 0.15);
  // Step 0.15s: delay completes -> runs flow/for(1..4) summing 1+2+3+4 = 10 -> animation/resetAt(1.25)
  interactivityPlugin.onUpdate?.(viewer, 0.15);

  assert(
    viewer.getEvaluatedTime() === 1.25,
    'pointer/interpolate done -> flow/delay -> flow/for -> animation/resetAt chain completes',
  );
}

// ---------------------------------------------------------------------------
// 4. Security & Sandbox Quotas (ISE Compliance)
// ---------------------------------------------------------------------------
{
  // 4a. Prototype pollution rejection in parseSafeGltfPointer and writeScenePointer
  assert(
    parseSafeGltfPointer('/__proto__/polluted') === null &&
      parseSafeGltfPointer('/nodes/0/constructor/prototype') === null &&
      parseSafeGltfPointer('/nodes/0/__proto__/x') === null &&
      parseSafeGltfPointer('nodes/0/translation') === null,
    'parseSafeGltfPointer blocks __proto__, constructor, prototype, and non-rooted paths',
  );

  // 4b. Infinite flow cycle protection (MAX_STEPS_PER_INVOCATION)
  const cyclicGltf = {
    nodes: [{name: 'N0', translation: [0, 0, 0]}],
    extensions: {
      KHR_interactivity: {
        declarations: [
          {op: 'event/onStart'},
          {op: 'flow/sequence'},
          {op: 'flow/sequence'},
        ],
        nodes: [
          {declaration: 0, flows: {out: {node: 1}}},
          {declaration: 1, flows: {'0': {node: 2}}},
          {declaration: 2, flows: {'0': {node: 1}}},
        ],
      },
    },
  };
  const startMs = Date.now();
  const cyclicViewer = createMockViewerFromGLBData({
    gltf: cyclicGltf,
    bin: new ArrayBuffer(0),
  });
  const elapsedMs = Date.now() - startMs;
  assert(
    elapsedMs < 500 && Boolean(cyclicViewer),
    `Cyclic flow graph halts safely at MAX_STEPS_PER_INVOCATION (${elapsedMs}ms)`,
  );

  // 4c. Cyclic value socket evaluation protection
  const cyclicValGltf = {
    nodes: [{name: 'N0', scale: [1, 1, 1]}],
    extensions: {
      KHR_interactivity: {
        declarations: [
          {op: 'event/onStart'},
          {op: 'math/add'},
          {op: 'math/add'},
          {op: 'pointer/set'},
        ],
        nodes: [
          {declaration: 0, flows: {out: {node: 3}}},
          {
            declaration: 1,
            values: {a: {node: 2, socket: 'value'}, b: {value: 1}},
          },
          {
            declaration: 2,
            values: {a: {node: 1, socket: 'value'}, b: {value: 1}},
          },
          {
            declaration: 3,
            configuration: {pointer: '/nodes/0/scale'},
            values: {value: {node: 1, socket: 'value'}},
          },
        ],
      },
    },
  };
  createMockViewerFromGLBData({
    gltf: cyclicValGltf,
    bin: new ArrayBuffer(0),
  });
  assert(true, 'Cyclic value socket graph terminates without stack overflow');

  // 4d. MAX_GRAPH_NODES and MAX_VARIABLES quota enforcement
  let threwMaxNodes = false;
  try {
    const oversizedNodes = new Array(MAX_GRAPH_NODES + 1).fill({
      op: 'flow/sequence',
    });
    // tslint:disable-next-line:no-unused-expression
    new InteractivityVM({}, {}, {nodes: oversizedNodes});
  } catch (e) {
    threwMaxNodes = String(e).includes('MAX_GRAPH_NODES');
  }
  assert(
    threwMaxNodes,
    `InteractivityVM rejects graphs exceeding MAX_GRAPH_NODES (${MAX_GRAPH_NODES})`,
  );

  let threwMaxVars = false;
  try {
    const oversizedVars = new Array(MAX_VARIABLES + 1).fill({
      id: 'v',
      value: 0,
    });
    // tslint:disable-next-line:no-unused-expression
    new InteractivityVM({}, {}, {nodes: [], variables: oversizedVars});
  } catch (e) {
    threwMaxVars = String(e).includes('MAX_VARIABLES');
  }
  assert(
    threwMaxVars,
    `InteractivityVM rejects graphs exceeding MAX_VARIABLES (${MAX_VARIABLES})`,
  );

  // 4e. Nested flow/for amplification bomb shares global MAX_STEPS_PER_INVOCATION budget
  const nestedForBombGltf = {
    nodes: [{name: 'N0', scale: [1, 1, 1]}],
    extensions: {
      KHR_interactivity: {
        declarations: [
          {op: 'event/onStart'},
          {op: 'flow/for'},
          {op: 'flow/for'},
          {op: 'flow/for'},
          {op: 'variable/get'},
          {op: 'math/add'},
          {op: 'variable/set'},
        ],
        variables: [{id: 'ticks', type: 'int', value: 0}],
        nodes: [
          {declaration: 0, flows: {out: {node: 1}}},
          {
            declaration: 1,
            values: {startIndex: {value: 0}, endIndex: {value: 1000}, step: {value: 1}},
            flows: {body: {node: 2}},
          },
          {
            declaration: 2,
            values: {startIndex: {value: 0}, endIndex: {value: 1000}, step: {value: 1}},
            flows: {body: {node: 3}},
          },
          {
            declaration: 3,
            values: {startIndex: {value: 0}, endIndex: {value: 1000}, step: {value: 1}},
            flows: {body: {node: 6}},
          },
          {declaration: 4, configuration: {variable: 'ticks'}},
          {declaration: 5, values: {a: {node: 4, socket: 'value'}, b: {value: 1}}},
          {declaration: 6, configuration: {variable: 'ticks'}, values: {value: {node: 5, socket: 'value'}}},
        ],
      },
    },
  };
  const bombStart = Date.now();
  createMockViewerFromGLBData({gltf: nestedForBombGltf, bin: new ArrayBuffer(0)});
  const bombElapsed = Date.now() - bombStart;
  assert(
    bombElapsed < 500,
    `Nested 1000^3 flow/for bomb halts safely under shared MAX_STEPS_PER_INVOCATION (${bombElapsed}ms)`,
  );
}

{
  // event/send -> event/receive self-loop: must share one step budget instead of
  // starting a fresh 2048-step budget at every nesting level (2048^16).
  const fanOutGltf = {
    asset: {version: '2.0'},
    nodes: [{name: 'n'}],
    extensions: {
      KHR_interactivity: {
        graph: 0,
        graphs: [{
          declarations: [{op: 'event/onStart'}, {op: 'event/receive'}, {op: 'event/send'}, {op: 'flow/sequence'}],
          events: [{id: 'loop'}],
          nodes: [
            {declaration: 0, flows: {out: {node: 2}}},
            {declaration: 1, configuration: {event: {value: [0]}}, flows: {out: {node: 3}}},
            {declaration: 2, configuration: {event: {value: [0]}}},
            {declaration: 3, flows: {a: {node: 2}, b: {node: 2}, c: {node: 2}}},
          ],
        }],
      },
    },
  };
  const t0 = Date.now();
  createMockViewerFromGLBData({gltf: fanOutGltf, bin: new ArrayBuffer(0)});
  assert(Date.now() - t0 < 1000, `send/receive fan-out halts under a shared budget (${Date.now() - t0}ms)`);

  // Diamond value DAG: 60 math/add nodes each reading the previous one twice.
  const decls = [{op: 'event/onStart'}, {op: 'math/add'}, {op: 'variable/set'}];
  const nodes: any[] = [{declaration: 0, flows: {out: {node: 61}}}];
  for (let i = 1; i <= 60; i++) {
    const prev = i === 1 ? {value: 1} : {node: i - 1, socket: 'value'};
    nodes.push({declaration: 1, values: {a: prev, b: prev}});
  }
  nodes.push({declaration: 2, configuration: {variable: 'x'}, values: {value: {node: 60, socket: 'value'}}});
  const diamondGltf = {
    asset: {version: '2.0'},
    nodes: [{name: 'n'}],
    extensions: {KHR_interactivity: {graph: 0, graphs: [{declarations: decls, variables: [{id: 'x', type: 'float', value: 0}], nodes}]}},
  };
  const t1 = Date.now();
  createMockViewerFromGLBData({gltf: diamondGltf, bin: new ArrayBuffer(0)});
  assert(Date.now() - t1 < 1000, `diamond value DAG evaluation is capped (${Date.now() - t1}ms)`);

  // Orbiting nodes respect viewer autoRotate (Start/Pause Spin) state.
  let spinEnabled = true;
  const orbitViewer = {
    getAutoRotate: () => spinEnabled,
    gltf: {
      nodes: [
        {name: 'QuantumCore', translation: [0, 0, 0]},
        {
          name: 'SensorArray_A',
          translation: [1.45, 0.35, 0],
          extras: {
            xr: {
              orbit: {
                target: 'QuantumCore',
                radius: 1.45,
                speed: 1.2,
                height: 0.35,
                phase: 0,
                faceCenter: true,
              },
            },
          },
        },
      ],
    },
    meshes: [
      {
        nodeIndex: 1,
        transform: new Float32Array(16),
        normalMatrix: new Float32Array(9),
      },
    ],
  };
  interactivityPlugin.onLoadModel?.(orbitViewer, orbitViewer.gltf);
  interactivityPlugin.onUpdate?.(orbitViewer, 0.1);
  const posAfterSpin = [...orbitViewer.gltf.nodes[1].translation!];
  assert(
    Math.abs(posAfterSpin[0] - 1.45) > 1e-4 || Math.abs(posAfterSpin[2]) > 1e-4,
    'Orbiting node advances when viewer autoRotate is enabled',
  );
  spinEnabled = false;
  interactivityPlugin.onUpdate?.(orbitViewer, 0.1);
  const posWhilePaused = [...orbitViewer.gltf.nodes[1].translation!];
  assert(
    posWhilePaused[0] === posAfterSpin[0] &&
      posWhilePaused[1] === posAfterSpin[1] &&
      posWhilePaused[2] === posAfterSpin[2],
    'Orbiting node pauses when viewer autoRotate is false',
  );

  // Linked toggleTransform actions across two sibling triggers share one state variable:
  // clicking leaf0 opens BOTH leaves, then clicking leaf1 closes BOTH leaves cleanly.
  const linkedScene = new Scene();
  const doorRoot = new Group();
  doorRoot.name = 'DoubleDoor';
  const openL = [0, -Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)];
  const openR = [0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)];
  const leaf0 = new Mesh(new BoxGeometry(0.8, 2, 0.05), new MeshStandardMaterial());
  leaf0.name = 'DoubleDoor_leaf0';
  leaf0.userData.interactivity = {
    onSelect: [
      {action: 'toggleTransform', property: 'rotation', to: openL, duration: 0},
      {
        action: 'toggleTransform',
        property: 'rotation',
        target: 'DoubleDoor_leaf1',
        to: openR,
        duration: 0,
      },
    ],
  };
  const leaf1 = new Mesh(new BoxGeometry(0.8, 2, 0.05), new MeshStandardMaterial());
  leaf1.name = 'DoubleDoor_leaf1';
  leaf1.userData.interactivity = {
    onSelect: [
      {
        action: 'toggleTransform',
        property: 'rotation',
        target: 'DoubleDoor_leaf0',
        to: openL,
        duration: 0,
      },
      {action: 'toggleTransform', property: 'rotation', to: openR, duration: 0},
    ],
  };
  doorRoot.add(leaf0, leaf1);
  linkedScene.add(doorRoot);
  const linkedViewer = createMockViewerFromGLBData(
    parseGLB(sceneToGLB(linkedScene)),
  );
  const idx0 = linkedViewer.gltf.nodes.findIndex(
    (n: {name?: string}) => n.name === 'DoubleDoor_leaf0',
  );
  const idx1 = linkedViewer.gltf.nodes.findIndex(
    (n: {name?: string}) => n.name === 'DoubleDoor_leaf1',
  );
  const m0 = linkedViewer.meshes.findIndex(
    (m: {nodeIndex?: number}) => m.nodeIndex === idx0,
  );
  const m1 = linkedViewer.meshes.findIndex(
    (m: {nodeIndex?: number}) => m.nodeIndex === idx1,
  );
  // Click leaf0 -> both leaves open.
  interactivityPlugin.onMeshSelect?.(linkedViewer, {
    meshIndex: m0,
    nodeIndex: idx0,
  });
  interactivityPlugin.onUpdate?.(linkedViewer, 0.05);
  const openR0 = linkedViewer.gltf.nodes[idx0].rotation?.[1] ?? 0;
  const openR1 = linkedViewer.gltf.nodes[idx1].rotation?.[1] ?? 0;
  // Click leaf1 -> both leaves close together back to 0!
  interactivityPlugin.onMeshSelect?.(linkedViewer, {
    meshIndex: m1,
    nodeIndex: idx1,
  });
  interactivityPlugin.onUpdate?.(linkedViewer, 0.05);
  const closedR0 = linkedViewer.gltf.nodes[idx0].rotation?.[1] ?? 0;
  const closedR1 = linkedViewer.gltf.nodes[idx1].rotation?.[1] ?? 0;
  assert(
    Math.abs(openR0 - openL[1]) < 1e-3 &&
      Math.abs(openR1 - openR[1]) < 1e-3 &&
      Math.abs(closedR0) < 1e-3 &&
      Math.abs(closedR1) < 1e-3,
    `Linked sibling toggleTransform clicks on leaf0 then leaf1 open and close both leaves in lockstep (${openR0.toFixed(2)},${openR1.toFixed(2)} -> ${closedR0.toFixed(2)},${closedR1.toFixed(2)})`,
  );

  // Pre-opened toggleTransform nodes (translation, rotation incl. -q double-cover, scale) initialize __toggle to true
  // so Click 1 closes back to `from` without reversing `from`/`to`, and Click 2 re-opens to `to`.
  const preScene = new THREE.Scene();
  const sOpen = Math.sin((85 * Math.PI) / 360);
  const cOpen = Math.cos((85 * Math.PI) / 360);
  const preDrawer = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.2, 0.4),
    new THREE.MeshStandardMaterial({color: 0xcccccc}),
  );
  preDrawer.name = 'PreOpenDrawer';
  preDrawer.position.set(0, 0, 0.35);
  preDrawer.userData.interactivity = {
    onSelect: [{action: 'toggleTransform', property: 'translation', from: [0, 0, 0], to: [0, 0, 0.4], duration: 0}],
  };
  const preDoor = new THREE.Mesh(
    new THREE.BoxGeometry(0.9, 2.1, 0.04),
    new THREE.MeshStandardMaterial({color: 0xbb9977}),
  );
  preDoor.name = 'PreOpenDoor';
  // Negated quaternion (-q) represents the exact same rotation as +q (double-cover).
  preDoor.quaternion.set(0, -sOpen, 0, -cOpen);
  preDoor.userData.interactivity = {
    onSelect: [{action: 'toggleTransform', property: 'rotation', from: [0, 0, 0, 1], to: [0, sOpen, 0, cOpen], duration: 0}],
  };
  const preScale = new THREE.Mesh(
    new THREE.BoxGeometry(0.3, 0.3, 0.3),
    new THREE.MeshStandardMaterial({color: 0x33aa66}),
  );
  preScale.name = 'PreExpandedBox';
  preScale.scale.set(1.9, 1.9, 1.9);
  preScale.userData.interactivity = {
    onSelect: [{action: 'toggleTransform', property: 'scale', from: [1, 1, 1], to: [2, 2, 2], duration: 0}],
  };
  const midDoor = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.5, 0.1),
    new THREE.MeshStandardMaterial({color: 0x888888}),
  );
  midDoor.name = 'MidpointDrawer';
  midDoor.position.set(0, 0, 0.2);
  midDoor.userData.interactivity = {
    onSelect: [{action: 'toggleTransform', property: 'translation', from: [0, 0, 0], to: [0, 0, 0.4], duration: 0}],
  };
  const revDoor = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.5, 0.1),
    new THREE.MeshStandardMaterial({color: 0x666666}),
  );
  revDoor.name = 'ReversedAlreadyOpen';
  revDoor.position.set(0, 0, 0.38);
  revDoor.userData.interactivity = {
    // Reversed from/to (like createDoorGroup's startsMostlyOpen): initial pos is closer to `from`, so Click 1 still moves to `to` (0)!
    onSelect: [{action: 'toggleTransform', property: 'translation', from: [0, 0, 0.4], to: [0, 0, 0], duration: 0}],
  };
  const badQuatNode = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 0.2, 0.2),
    new THREE.MeshStandardMaterial({color: 0x999999}),
  );
  badQuatNode.name = 'BadQuatNode';
  badQuatNode.quaternion.set(0, sOpen, 0, cOpen);
  badQuatNode.userData.interactivity = {
    onSelect: [{action: 'toggleTransform', property: 'rotation', from: [0, 0, 0, 0], to: [0, sOpen, 0, cOpen], duration: 0}],
  };
  const badVecNode = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 0.2, 0.2),
    new THREE.MeshStandardMaterial({color: 0x999999}),
  );
  badVecNode.name = 'BadVecNode';
  badVecNode.position.set(0, 0, 0.4);
  badVecNode.userData.interactivity = {
    onSelect: [{action: 'toggleTransform', property: 'translation', from: [null, 0, 0], to: [0, 0, 0.4], duration: 0}],
  };
  preScene.add(preDrawer, preDoor, preScale, midDoor, revDoor, badQuatNode, badVecNode);

  const preGlb = sceneToGLB(preScene);
  const preParsed = parseGLB(preGlb);
  const preGraph =
    preParsed.gltf.extensions?.KHR_interactivity?.graphs?.[0] ??
    preParsed.gltf.extensions?.KHR_interactivity;
  const varVal = (nodeName: string) => {
    const nIdx = preParsed.gltf.nodes.findIndex((n: {name?: string}) => n.name === nodeName);
    return preGraph?.variables?.find((v: {id?: string}) => v.id === `__toggle_${nIdx}_0`)?.value;
  };
  assert(
    varVal('PreOpenDrawer') === true &&
      varVal('PreOpenDoor') === true &&
      varVal('PreExpandedBox') === true &&
      varVal('MidpointDrawer') === false &&
      varVal('ReversedAlreadyOpen') === false &&
      varVal('BadQuatNode') === false &&
      varVal('BadVecNode') === false,
    'toggleTransform initializes __toggle to true iff initial transform is closer to toVal than fromVal (safe against -q, midpoints, and malformed arrays)',
  );

  const preViewer = createMockViewerFromGLBData(preParsed);
  const clickNode = (nodeName: string) => {
    const nIdx = preParsed.gltf.nodes.findIndex((n: {name?: string}) => n.name === nodeName);
    const mIdx = preViewer.meshes.findIndex((m: {nodeIndex?: number}) => m.nodeIndex === nIdx);
    interactivityPlugin.onMeshSelect?.(preViewer, {meshIndex: mIdx, nodeIndex: nIdx});
    interactivityPlugin.onUpdate?.(preViewer, 0.05);
    return preViewer.gltf.nodes[nIdx];
  };
  const d1 = clickNode('PreOpenDrawer');
  const r1 = clickNode('PreOpenDoor');
  const s1 = clickNode('PreExpandedBox');
  const mid1 = clickNode('MidpointDrawer');
  const rev1 = clickNode('ReversedAlreadyOpen');
  assert(
    Math.abs((d1.translation?.[2] ?? 1) - 0) < 1e-4 &&
      Math.abs((r1.rotation?.[1] ?? 1) - 0) < 1e-4 &&
      Math.abs((s1.scale?.[0] ?? 0) - 1) < 1e-4 &&
      Math.abs((mid1.translation?.[2] ?? 0) - 0.4) < 1e-4 &&
      Math.abs((rev1.translation?.[2] ?? 1) - 0) < 1e-4,
    'Click 1 closes pre-opened translation/rotation/scale nodes (and keeps midpoint & reversed from/to behavior)',
  );
  const d2 = clickNode('PreOpenDrawer');
  const r2 = clickNode('PreOpenDoor');
  const s2 = clickNode('PreExpandedBox');
  assert(
    Math.abs((d2.translation?.[2] ?? 0) - 0.4) < 1e-4 &&
      Math.abs((r2.rotation?.[1] ?? 0) - sOpen) < 1e-4 &&
      Math.abs((s2.scale?.[0] ?? 0) - 2) < 1e-4,
    'Click 2 re-opens pre-opened translation/rotation/scale nodes back to `to`',
  );
}

{
  // Viewer rebuild (context restore / pool rehydrate): exportState/importState
  // carries variables, flow counters and scene pointer writes (an opened
  // door stays open) and never lands on a different graph.
  const makeDoorGltf = () => ({
    asset: {version: '2.0'},
    nodes: [{name: 'Door', translation: [0, 0, 0]}],
    extensions: {
      KHR_interactivity: {
        declarations: [
          {op: 'event/onStart'},
          {op: 'pointer/set'},
          {op: 'event/receive'},
          {op: 'variable/set'},
          {op: 'pointer/set'},
          {op: 'flow/doN'},
        ],
        variables: [{id: 'open', type: 'bool', value: false}],
        nodes: [
          {declaration: 0, flows: {out: {node: 1}}},
          {declaration: 1, configuration: {pointer: '/nodes/0/translation'}, values: {value: {value: [0, 0, 0]}}},
          {declaration: 2, configuration: {event: 'open'}, flows: {out: {node: 5}}},
          {declaration: 3, configuration: {variable: 'open'}, values: {value: {value: true}}, flows: {out: {node: 4}}},
          {declaration: 4, configuration: {pointer: '/nodes/0/translation'}, values: {value: {value: [0, 0, 1]}}},
          {declaration: 5, values: {n: {value: 5}}, flows: {out: {node: 3}}},
        ],
      },
    },
  });
  const g1 = makeDoorGltf();
  const v1 = createMockViewerFromGLBData({gltf: g1, bin: new ArrayBuffer(0)});
  sendInteractivityEvent(v1, 'open');
  const vm1 = getInteractivityVM(v1)!;
  const exported = vm1.exportState();
  const varsBefore = new Map(exported.vars);
  assert(varsBefore.get('open') === true && g1.nodes[0].translation[2] === 1, 'door opened before the rebuild');
  const snap = interactivityPlugin.captureViewerState!(v1) as {vm: unknown};
  assert(JSON.parse(JSON.stringify(snap)) !== null && Boolean(snap.vm), 'plugin state is plain, cloneable data');

  const g2 = makeDoorGltf();
  const v2 = createMockViewerFromGLBData({gltf: g2, bin: new ArrayBuffer(0)}); // onStart closes
  assert(g2.nodes[0].translation[2] === 0, 'rebuilt viewer starts closed (onStart)');
  interactivityPlugin.restoreViewerState!(v2, JSON.parse(JSON.stringify(snap)));
  const vm2 = getInteractivityVM(v2)!;
  const after = new Map(vm2.exportState().vars);
  const doN = new Map(vm2.exportState().doN);
  assert(g2.nodes[0].translation[2] === 1 && after.get('open') === true, 'restore replays the door pointer write + variable');
  assert(doN.get(5) === 1, 'restore carries flow/doN counters');

  // Different graph: state is ignored.
  const g3 = makeDoorGltf();
  g3.extensions.KHR_interactivity.nodes.pop();
  g3.extensions.KHR_interactivity.nodes[2] = {declaration: 2, configuration: {event: 'open'}, flows: {out: {node: 3}}};
  const v3 = createMockViewerFromGLBData({gltf: g3, bin: new ArrayBuffer(0)});
  interactivityPlugin.restoreViewerState!(v3, snap);
  assert(g3.nodes[0].translation[2] === 0, 'state from a different graph is not applied');

  // Same op sequence with different variable defaults: different graphKey -> ignored.
  const g3b = makeDoorGltf();
  (g3b.extensions.KHR_interactivity.variables[0] as any).value = true;
  const v3b = createMockViewerFromGLBData({gltf: g3b, bin: new ArrayBuffer(0)});
  interactivityPlugin.restoreViewerState!(v3b, snap);
  assert(g3b.nodes[0].translation[2] === 0, 'graphKey distinguishes config/variable changes');

  // Lossless clone preserves undefined, NaN, and +/-Infinity without JSON corruption.
  const specialSnap = vm1.exportState();
  const withSpecial = {
    ...specialSnap,
    vars: [
      ...specialSnap.vars,
      ['u', undefined],
      ['n', NaN],
      ['posInf', Infinity],
      ['negInf', -Infinity],
    ] as Array<[string | number, any]>,
  };
  vm2.importState(withSpecial);
  const varsAfterSpecial = new Map(vm2.exportState().vars);
  assert(
    varsAfterSpecial.has('u') &&
      varsAfterSpecial.get('u') === undefined &&
      Number.isNaN(varsAfterSpecial.get('n')) &&
      varsAfterSpecial.get('posInf') === Infinity &&
      varsAfterSpecial.get('negInf') === -Infinity,
    'importState/exportState preserves undefined, NaN, and +/-Infinity losslessly',
  );

  // Malformed or over-cap importState is rejected atomically without clearing live state.
  const beforeBad = vm2.exportState();
  vm2.importState({...beforeBad, vars: 'not-an-array'} as any);
  vm2.importState({...beforeBad, tweens: [{pointer: '/nodes/0/translation', done: {node: 999}}]} as any);
  vm2.importState({
    ...beforeBad,
    writes: Array.from({length: 5000}, (_, i) => [`/nodes/${i}/translation`, [0, 0, 0]]),
  } as any);
  const afterBad = new Map(vm2.exportState().vars);
  assert(
    afterBad.get('open') === true && afterBad.get('posInf') === Infinity,
    'malformed or over-cap importState is an atomic no-op',
  );
}

// =========================================================================
// Standalone `three-live/interactivity` bundle, idempotent install,
// cross-bundle getInteractivityVM delegation & late-load ThreeJsView wiring
// =========================================================================
console.log('\n--- Test: Standalone three-live/interactivity plugin & WebGPU/viewer parity ---');
{
  const reg = getSharedRegistry();
  // Idempotent installInteractivity() never duplicates khr-interactivity plugin
  installInteractivity();
  installInteractivity();
  const matches = getRegisteredPlugins().filter((p) => p.name === 'khr-interactivity');
  assert(matches.length === 1, 'installInteractivity() registers khr-interactivity idempotently');
  assert(
    Boolean(reg.interactivityTrsSync),
    'installInteractivity() installs interactivityTrsSync hook on shared registry',
  );
  assert(
    typeof ThreeInteractivityRuntime === 'function' &&
      typeof createThreeInteractivityRuntime === 'function',
    'three-live/interactivity re-exports ThreeInteractivityRuntime adapter',
  );

  // Late-load activation: guard against mid-parse hydration, flush posed clamped anim TRS,
  // avoid re-entrant double render(), wake live viewers, and verify cycle-safe cross-bundle delegation.
  const setPlugins = (next: typeof reg.plugins) => {
    reg.plugins.splice(0, reg.plugins.length, ...next);
  };
  const savedPlugins = reg.plugins.slice();
  const savedTrsSync = reg.interactivityTrsSync;
  const mockCanvas = {
    width: 300,
    height: 150,
    clientWidth: 300,
    clientHeight: 150,
    style: {},
    getContext: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 300, height: 150}),
  } as any;
  const view = new ThreeJsView(mockCanvas, mockCanvas, {autoStart: false});
  const playedAnims: Array<{name?: string; opts?: any; trsAtStart?: number[]}> = [];
  (view as any).playAnimation = (name?: string, opts?: any) => {
    playedAnims.push({name, opts, trsAtStart: (view as any).gltf?.nodes?.[0]?.translation?.slice()});
  };
  (view as any).animations = [{name: 'GarageOpen'}];
  const posedClip = {name: 'GarageOpen', tracks: [{name: 'Door.position'}]};
  (view as any).threeClips = [posedClip];
  (view as any).nodeObjects = [
    {
      name: 'Door',
      matrixAutoUpdate: true,
      position: {x: 1.25, y: 0, z: 0},
      quaternion: {x: 0, y: 0, z: 0, w: 1},
      scale: {x: 1, y: 1, z: 1},
    },
  ];
  (view as any).clampedAnims = new Map([['GarageOpen', {clip: posedClip, running: false}]]);
  (view as any).gltf = {
    nodes: [{name: 'Door', translation: [0, 0, 0]}],
    animations: [{name: 'GarageOpen'}],
    extensions: {
      KHR_interactivity: {
        declarations: [{op: 'event/onStart'}, {op: 'animation/start'}],
        nodes: [
          {declaration: 0, flows: {out: {node: 1, socket: 'in'}}},
          {declaration: 1, values: {animation: {value: 0}, speed: {value: 1}, clamp: {value: true}}},
        ],
      },
    },
  };
  let woken = false;
  const origReqRender = view.requestRender.bind(view);
  (view as any).requestRender = () => {
    woken = true;
    origReqRender();
  };
  try {
    // 1) Mid-parse guard: gltf present WITHOUT gltfRoot/modelReady must NOT hydrate or fire onStart.
    view.render();
    assert(
      getInteractivityVM(view) === undefined && playedAnims.length === 0,
      'mid-parse glTF (no gltfRoot/modelReady) does not prematurely hydrate khr-interactivity',
    );

    // 2) Mark model ready without plugin -> still no VM.
    (view as any).gltfRoot = {isObject3D: true};
    (view as any).modelReady = true;
    setPlugins(savedPlugins.filter((p) => p.name !== 'khr-interactivity'));
    delete reg.interactivityTrsSync;
    view.render();
    assert(
      getInteractivityVM(view) === undefined && playedAnims.length === 0,
      'without khr-interactivity registered, ThreeJsView has no VM',
    );

    // 3) Late installInteractivity() wakes viewer, restores TRS sync, flushes posed clamped anim TRS
    //    into gltf.nodes BEFORE onStart, and hydrates immediately without re-entrant draw.
    let drawCount = 0;
    const spyPlugin = {name: '__interactivity_draw_spy', onBeforeDrawScene: () => { drawCount++; }} as any;
    reg.plugins.push(spyPlugin);
    installInteractivity();
    assert(woken === true, 'late installInteractivity() wakes live idle viewers');
    assert(Boolean(reg.interactivityTrsSync), 'late installInteractivity() restores interactivityTrsSync');
    assert(drawCount === 0, 'late installInteractivity() suppresses synchronous GPU draw during wakeup');
    assert(
      getInteractivityVM(view) !== undefined &&
        playedAnims.length === 1 &&
        playedAnims[0]!.name === 'GarageOpen' &&
        playedAnims[0]!.trsAtStart?.[0] === 1.25,
      'late-registered khr-interactivity flushes posed clamped TRS into gltf.nodes and runs event/onStart + animation/start',
    );
    // Subsequent render runs exactly once and must NOT re-fire onStart.
    view.render();
    assert(
      playedAnims.length === 1 && drawCount === 1,
      'subsequent render after late hydration runs once and fires onStart only once',
    );

    // 4) Direct late registration (bypassing viewerWaker) + render() hydrates with zero nested double draw.
    interactivityPlugin.onClearScene?.(view);
    (view as any).loadedModelPlugins = new WeakSet();
    playedAnims.length = 0;
    drawCount = 0;
    view.render();
    assert(
      playedAnims.length === 1 && drawCount === 1,
      'late hydration triggered inside render() prevents re-entrant double draw pass',
    );

    // 5) Cross-bundle delegation + cycle safety (wrapped clone & reciprocal wrapper never overflow).
    const foreignViewer = {tag: 'foreign'};
    const fakeVm = {id: 'canonical-vm'} as any;
    setPlugins([
      {
        name: 'khr-interactivity',
        getInteractivityVM: (v: unknown) => (v === foreignViewer ? fakeVm : undefined),
      } as any,
    ]);
    assert(
      getInteractivityVM(foreignViewer) === fakeVm,
      'getInteractivityVM() delegates to canonical cross-bundle khr-interactivity plugin',
    );
    setPlugins([{...interactivityPlugin}]);
    assert(
      getInteractivityVM({tag: 'missing'}) === undefined,
      'getInteractivityVM() guards against cloned-plugin self-reference recursion',
    );
    setPlugins([
      {
        name: 'khr-interactivity',
        getInteractivityVM: (v: unknown) => getInteractivityVM(v),
      } as any,
    ]);
    assert(
      getInteractivityVM({tag: 'cycle'}) === undefined,
      'getInteractivityVM() guards against reciprocal cross-bundle delegation cycles',
    );

    // 6) onClearScene disposes VM cleanly.
    setPlugins([interactivityPlugin]);
    interactivityPlugin.onClearScene?.(view);
    assert(getInteractivityVM(view) === undefined, 'onClearScene() disposes active InteractivityVM');
  } finally {
    setPlugins(savedPlugins);
    reg.interactivityTrsSync = savedTrsSync;
    view.dispose();
  }

  // Built-bundle checks: standalone interactivity bundles zero Three.js; webgpu includes VM; viewer stays lean.
  let repoRoot = __dirname;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(repoRoot, 'scripts/build.js'))) break;
    repoRoot = path.dirname(repoRoot);
  }
  const interMin = path.join(repoRoot, 'dist/three-live-interactivity.min.js');
  if (fs.existsSync(interMin)) {
    const code = fs.readFileSync(interMin, 'utf8');
    assert(
      code.includes('khr-interactivity') && code.includes('animation/start'),
      'dist/three-live-interactivity.min.js contains khr-interactivity runtime & animation/start',
    );
    assert(
      !code.includes('WebGLRenderer') &&
        !code.includes('WebGPURenderer') &&
        !code.includes('WGSLNodeBuilder') &&
        !code.includes('BufferGeometry'),
      'dist/three-live-interactivity.min.js bundles zero Three.js code',
    );
  }
  const webgpuMin = path.join(repoRoot, 'dist/three-live-webgpu.min.js');
  if (fs.existsSync(webgpuMin)) {
    const code = fs.readFileSync(webgpuMin, 'utf8');
    assert(
      code.includes('khr-interactivity') && code.includes('animation/start'),
      'dist/three-live-webgpu.min.js includes KHR_interactivity VM out of the box',
    );
  }
  const viewerMin = path.join(repoRoot, 'dist/three-live-viewer.min.js');
  if (fs.existsSync(viewerMin)) {
    const code = fs.readFileSync(viewerMin, 'utf8');
    assert(
      !code.includes('MAX_GRAPH_NODES'),
      'dist/three-live-viewer.min.js stays lean without bundling InteractivityVM',
    );
  }
}

console.log(
  `\n=== KHR_interactivity Tests Summary: ${passed} passed, ${failed} failed ===`,
);
if (failed > 0) {
  process.exit(1);
}
