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

/**
 * Audit-2 (vm slice) regression tests for the Web `InteractivityVM`:
 * per-flow-node value memoization, shared caps that abort instead of
 * substituting defaults, depth-first `flow/sequence`, spec `event/onTick` /
 * `math/quatFromAxisAngle` socket names, drift-free elapsed time, Web hover
 * dispatch through `ThreeJsView`, and the shared C8b golden graph consumed by
 * the Rust sim and Android tests (`testdata/golden/c8b_ontick.glb`).
 *
 * Regenerate the golden after an intentional compiler change with
 * `UPDATE_GOLDEN=1 npm test`.
 */

import fs from 'node:fs';
import path from 'node:path';
import * as THREE from '../src/three-author';
import {parseGLB} from '../src/glb-utils';
import {getSharedRegistry} from '../src/plugin';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {
  getInteractivityVM,
  interactivityPlugin,
  type InteractivityGraph,
  type InteractivityNode,
  InteractivityVM,
  MAX_EVAL_DEPTH,
} from '../src/plugins/interactivity';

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

function assertClose(a: number, b: number, eps: number, msg: string): void {
  assert(
    Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps,
    `${msg} (got ${a}, expected ${b} +- ${eps})`,
  );
}

// tslint:disable-next-line:no-any
type AnyObj = any;

/** Small graph builder (inline `op`s, like hand-authored graphs). */
class G {
  readonly nodes: InteractivityNode[] = [];
  add(op: string, values: AnyObj = {}, extra: AnyObj = {}): number {
    this.nodes.push({op, values, ...extra} as InteractivityNode);
    return this.nodes.length - 1;
  }
  ref(node: number, socket = 'value') {
    return {node, socket};
  }
  flow(from: number, to: number, sock = 'out') {
    const n = this.nodes[from] as AnyObj;
    n.flows = {...(n.flows || {}), [sock]: {node: to, socket: 'in'}};
  }
}

function makeGltf(): AnyObj {
  return {nodes: [{name: 'm', translation: [0, 0, 0]}], materials: []};
}

function makeVM(g: G, gltf: AnyObj, variables: AnyObj[] = []): InteractivityVM {
  const graph: InteractivityGraph = {nodes: g.nodes, variables};
  return new InteractivityVM({meshes: []}, gltf, graph);
}

// ============================================================================
// 1. INTERACT-2 diamond: memoized value sockets give the exact value (was 0).
// ============================================================================
{
  const g = new G();
  const tick = g.add('event/onTick');
  const sin = g.add('math/sin', {a: g.ref(tick, 'timeSinceStart')});
  let a = g.add('math/mul', {a: g.ref(sin), b: {value: 0.5}});
  for (let i = 0; i < 9; i++) {
    const aa = g.add('math/mul', {a: g.ref(a), b: g.ref(a)});
    const aa5 = g.add('math/mul', {a: g.ref(aa), b: {value: 0.5}});
    const a5 = g.add('math/mul', {a: g.ref(a), b: {value: 0.5}});
    a = g.add('math/add', {a: g.ref(aa5), b: g.ref(a5)});
  }
  const xyz = g.add('math/combine3', {a: {value: 0}, b: g.ref(a), c: {value: 0}});
  const set = g.add('pointer/set', {value: g.ref(xyz)}, {configuration: {pointer: '/nodes/0/translation'}});
  g.flow(tick, set);
  const gltf = makeGltf();
  const vm = makeVM(g, gltf);
  for (let i = 0; i < 10; i++) vm.tick(0.1);
  let expected = Math.sin(1.0) * 0.5;
  for (let i = 0; i < 9; i++) expected = expected * expected * 0.5 + expected * 0.5;
  assertClose(gltf.nodes[0].translation[1], expected, 1e-9, '1: diamond graph evaluates exactly');
  assert(vm.getEvalAbortCount() === 0, '1: diamond graph never hits the eval budget');
}

// ============================================================================
// 2. Deep chain within MAX_EVAL_DEPTH is exact; past it the action aborts
//    (no write, no downstream flow) instead of substituting defaults.
// ============================================================================
function chainGraph(len: number): {g: G; set: number; marker: number} {
  const g = new G();
  const tick = g.add('event/onTick');
  let a = g.add('math/mul', {a: g.ref(tick, 'timeSinceStart'), b: {value: 1}});
  for (let i = 0; i < len; i++) a = g.add('math/add', {a: g.ref(a), b: {value: 0.01}});
  const xyz = g.add('math/combine3', {a: {value: 0}, b: g.ref(a), c: {value: 0}});
  const set = g.add('pointer/set', {value: g.ref(xyz)}, {configuration: {pointer: '/nodes/0/translation'}});
  const marker = g.add('variable/set', {value: {value: 1}}, {configuration: {variable: 0}});
  g.flow(tick, set);
  g.flow(set, marker);
  return {g, set, marker};
}
{
  const {g} = chainGraph(60);
  const gltf = makeGltf();
  const vm = makeVM(g, gltf, [{id: 'reached', value: 0}]);
  for (let i = 0; i < 60; i++) vm.tick(0.1);
  assertClose(gltf.nodes[0].translation[1], 6.0 + 0.6, 1e-9, '2: 60-deep chain exact at t=6s');
}
{
  const {g} = chainGraph(MAX_EVAL_DEPTH + 10);
  const gltf = makeGltf();
  gltf.nodes[0].translation = [0, 42, 0];
  const vm = makeVM(g, gltf, [{id: 'reached', value: 0}]);
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    vm.tick(0.1);
  } finally {
    console.warn = origWarn;
  }
  assert(gltf.nodes[0].translation[1] === 42, '2: over-deep chain aborts pointer/set (no default write)');
  assert(vm.getEvalAbortCount() === 1, '2: abort is counted');
  const st = vm.exportState();
  const reached = st.vars.find(([k]) => k === 0)?.[1];
  assert(reached === 0, '2: aborted node does not activate its output flow');
}

// ============================================================================
// 3. PARITY-1: flow/sequence is depth-first (spec): out[0]'s subgraph
//    completes before out[1] fires.
// ============================================================================
{
  const g = new G();
  const start = g.add('event/onStart');
  const seq = g.add('flow/sequence');
  const setV1 = g.add('variable/set', {value: {value: 1}}, {configuration: {variable: 0}});
  const getV = g.add('variable/get', {}, {configuration: {variable: 0}});
  const mul = g.add('math/mul', {a: g.ref(getV), b: {value: 10}});
  const setW = g.add('variable/set', {value: g.ref(mul)}, {configuration: {variable: 1}});
  const setV2 = g.add('variable/set', {value: {value: 2}}, {configuration: {variable: 0}});
  g.flow(start, seq);
  g.flow(seq, setV1, '0');
  g.flow(seq, setV2, '1');
  g.flow(setV1, setW);
  const vm = makeVM(g, makeGltf(), [{id: 'v', value: 0}, {id: 'w', value: 0}]);
  vm.fireOnStart();
  const vars = new Map(vm.exportState().vars);
  assert(vars.get(1) === 10, `3: sequence depth-first gives w=10 (got ${vars.get(1)})`);
  assert(vars.get(0) === 2, '3: sequence still runs out[1] afterwards');
}

// ============================================================================
// 4. INTERACT-11 / INTERACT-15: spec onTick sockets, legacy aliases, real
//    elapsed time (only the delta is clamped), spec quat input names.
// ============================================================================
{
  const g = new G();
  const tick = g.add('event/onTick');
  const xyz = g.add('math/combine3', {
    a: g.ref(tick, 'timeSinceStart'),
    b: g.ref(tick, 'timeSinceLastTick'),
    c: g.ref(tick, 'elapsedTime'),
  });
  const set = g.add('pointer/set', {value: g.ref(xyz)}, {configuration: {pointer: '/nodes/0/translation'}});
  const q = g.add('math/quatFromAxisAngle', {axis: {value: [1, 0, 0]}, angle: {value: Math.PI / 2}});
  const setR = g.add('pointer/set', {value: g.ref(q)}, {configuration: {pointer: '/nodes/0/rotation'}});
  g.flow(tick, set);
  g.flow(set, setR);
  const gltf = makeGltf();
  const vm = makeVM(g, gltf);
  vm.tick(1.0); // a 1 s hitch
  const t = gltf.nodes[0].translation;
  assertClose(t[0], 1.0, 1e-12, '4: timeSinceStart tracks the real clock after a hitch');
  assertClose(t[1], 0.25, 1e-12, '4: timeSinceLastTick is clamped to 0.25 s');
  assertClose(t[2], 1.0, 1e-12, '4: legacy elapsedTime alias still served');
  vm.tick(0.5);
  assertClose(gltf.nodes[0].translation[0], 1.5, 1e-12, '4: no elapsed drift across ticks');
  const r = gltf.nodes[0].rotation;
  assertClose(r[0], Math.SQRT1_2, 1e-9, '4: quatFromAxisAngle reads spec axis/angle (x)');
  assertClose(r[3], Math.SQRT1_2, 1e-9, '4: quatFromAxisAngle reads spec axis/angle (w)');
}

// ============================================================================
// 5. Spec value retention: math/random accessed twice within one flow node is
//    the same value (memoized until the next flow node executes).
// ============================================================================
{
  const g = new G();
  const start = g.add('event/onStart');
  const rnd = g.add('math/random');
  const eq = g.add('math/eq', {a: g.ref(rnd), b: g.ref(rnd)});
  const set = g.add('variable/set', {value: g.ref(eq)}, {configuration: {variable: 0}});
  g.flow(start, set);
  const vm = makeVM(g, makeGltf(), [{id: 'same', value: false}]);
  vm.fireOnStart();
  assert(new Map(vm.exportState().vars).get(0) === true, '5: math/random retained within one flow node');
}

// ============================================================================
// 6. INTERACT-11: the C8b compiler emits spec socket names.
// ============================================================================
{
  const scene = new THREE.Scene();
  const spin = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  spin.name = 'spin';
  scene.add(spin);
  const glb = sceneToGLB(scene, {
    animateFn: function animate(t: number, dt: number) {
      spin.rotation.y += 2.0 * dt;
      spin.position.y = Math.sin(t * 2.0);
    },
  });
  const {gltf} = parseGLB(glb);
  assert(gltf.extensions?.KHR_interactivity, '6: animate(t, dt) lowers to KHR_interactivity');
  const graph = gltf.extensions?.KHR_interactivity?.graphs?.[0] ?? {nodes: [], declarations: []};
  const json = JSON.stringify(graph.nodes);
  assert(json.includes('"timeSinceStart"'), '6: compiler reads onTick timeSinceStart');
  assert(json.includes('"timeSinceLastTick"'), '6: compiler reads onTick timeSinceLastTick');
  assert(!/"(elapsedTime|deltaTime)"/.test(json), '6: compiler no longer emits legacy socket names');
  const quatDecl = graph.declarations.findIndex((d: AnyObj) => d.op === 'math/quatFromAxisAngle');
  const quatNode = graph.nodes.find((n: AnyObj) => n.declaration === quatDecl);
  assert(
    quatNode && 'axis' in quatNode.values && 'angle' in quatNode.values,
    '6: quatFromAxisAngle uses spec axis/angle inputs',
  );
}

// ============================================================================
// 7. INTERACT-3 / PARITY-5: Web hover through ThreeJsView pointermove.
// ============================================================================
{
  const listeners: Record<string, Array<(e: AnyObj) => void>> = {};
  const mockCanvas = {
    width: 300,
    height: 150,
    clientWidth: 300,
    clientHeight: 150,
    style: {},
    getContext: () => null,
    addEventListener: (type: string, fn: (e: AnyObj) => void) => {
      (listeners[type] ||= []).push(fn);
    },
    removeEventListener: () => {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 300, height: 150}),
  } as AnyObj;
  const view = new ThreeJsView(mockCanvas, mockCanvas, {autoStart: false}) as AnyObj;
  // Node 1 ("Button") under x < 150, empty space elsewhere.
  view.raycastFromScreenPoint = (x: number) => (x < 150 ? {nodeIndex: 1} : null);
  const gltf: AnyObj = {
    nodes: [{name: 'Root', children: [1]}, {name: 'Button', translation: [0, 0, 0]}],
    extensions: {
      KHR_interactivity: {
        graphs: [
          {
            declarations: [
              {op: 'pointer/onHoverIn'},
              {op: 'pointer/onHoverOut'},
              {op: 'pointer/set'},
            ],
            nodes: [
              {declaration: 0, configuration: {nodeIndex: {value: [1]}}, flows: {out: {node: 2}}},
              {declaration: 1, configuration: {nodeIndex: {value: [1]}}, flows: {out: {node: 3}}},
              {declaration: 2, configuration: {pointer: {value: '/nodes/1/translation'}}, values: {value: {value: [0, 1, 0]}}},
              {declaration: 2, configuration: {pointer: {value: '/nodes/1/translation'}}, values: {value: {value: [0, 0, 0]}}},
            ],
          },
        ],
      },
    },
  };
  view.gltf = gltf;
  const reg = getSharedRegistry();
  const savedPlugins = reg.plugins.slice();
  const hoverLog: string[] = [];
  const spy = {
    name: '__hover_spy',
    onMeshHover: (_v: unknown, n: number, h: boolean) => hoverLog.push(`${h ? 'in' : 'out'}:${n}`),
  } as AnyObj;
  reg.plugins.splice(0, reg.plugins.length, interactivityPlugin as AnyObj, spy);
  try {
    interactivityPlugin.onLoadModel?.(view, gltf);
    assert(getInteractivityVM(view)?.hasHoverTriggers === true, '7: VM reports hover triggers');
    const move = (x: number, pointerType = 'mouse') => {
      view.lastHoverRaycastMs = -Infinity;
      for (const fn of listeners['pointermove'] || []) {
        fn({clientX: x, clientY: 10, pointerId: 1, pointerType, buttons: 0});
      }
    };
    move(50);
    assert(gltf.nodes[1].translation[1] === 1, '7: pointermove over node fires pointer/onHoverIn');
    move(60);
    assert(hoverLog.join(',') === 'in:1', '7: staying on the node does not re-fire');
    move(250);
    assert(gltf.nodes[1].translation[1] === 0, '7: leaving the node fires pointer/onHoverOut');
    assert(hoverLog.join(',') === 'in:1,out:1', `7: hover in/out order (got ${hoverLog.join(',')})`);
    move(50, 'touch');
    assert(hoverLog.length === 2, '7: touch pointers never hover');
    move(50);
    for (const fn of listeners['pointerleave'] || []) fn({pointerId: 1});
    assert(hoverLog.join(',') === 'in:1,out:1,in:1,out:1', '7: pointerleave fires hover out');
  } finally {
    reg.plugins.splice(0, reg.plugins.length, ...savedPlugins);
    interactivityPlugin.onClearScene?.(view);
  }
}

// ============================================================================
// 8. INTERACT-19 / PARITY-20: shared C8b golden (compiler output) consumed by
//    the Rust sim and Android tests; checked past the 4 s bake window here.
// ============================================================================
{
  const scene = new THREE.Scene();
  const wheel = new THREE.Mesh(
    new THREE.BoxGeometry(1, 0.2, 1),
    new THREE.MeshStandardMaterial({color: 0x336699}),
  );
  wheel.name = 'wheel';
  wheel.rotation.x = 0.5;
  scene.add(wheel);
  const bob = new THREE.Mesh(
    new THREE.SphereGeometry(0.3, 8, 8),
    new THREE.MeshStandardMaterial({color: 0xff8800, emissive: 0x00ffaa, emissiveIntensity: 0.0}),
  );
  bob.name = 'bob';
  bob.position.set(1.5, 1.0, -2.0);
  scene.add(bob);
  const glb = sceneToGLB(scene, {
    animateFn: function animate(t: number, dt: number) {
      wheel.rotation.y += 2.0 * dt;
      bob.position.y = 1.0 + Math.sin(t * 2.0) * 0.25;
      bob.material.emissiveIntensity = 1.5 + Math.sin(t * 3.0) * 0.5;
    },
  });
  const goldenDir = [
    path.resolve(__dirname, '../../../testdata/golden'),
    path.resolve(__dirname, '../../testdata/golden'),
    path.resolve(__dirname, '../testdata/golden'),
    path.resolve(process.cwd(), 'testdata/golden'),
  ].find((d) => fs.existsSync(d));
  assert(Boolean(goldenDir), '8: testdata/golden found');
  if (goldenDir) {
    const goldenPath = path.join(goldenDir, 'c8b_ontick.glb');
    if (process.env['UPDATE_GOLDEN'] === '1' || !fs.existsSync(goldenPath)) {
      fs.writeFileSync(goldenPath, glb);
    }
    const golden = parseGLB(new Uint8Array(fs.readFileSync(goldenPath)).buffer);
    const fresh = parseGLB(glb);
    assert(
      JSON.stringify(golden.gltf.extensions?.KHR_interactivity) ===
        JSON.stringify(fresh.gltf.extensions?.KHR_interactivity),
      '8: testdata/golden/c8b_ontick.glb graph matches the compiler (regenerate with UPDATE_GOLDEN=1)',
    );
    const gltf = golden.gltf;
    const g = gltf.extensions.KHR_interactivity.graphs[gltf.extensions.KHR_interactivity.graph ?? 0];
    const vm = new InteractivityVM({meshes: []}, gltf, g);
    for (let i = 0; i < 60; i++) vm.tick(0.1); // t = 6 s, past the 4 s bake window
    const wi = gltf.nodes.findIndex((n: AnyObj) => n.name === 'wheel');
    const bi = gltf.nodes.findIndex((n: AnyObj) => n.name === 'bob');
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, 12.0, 0, 'XYZ'));
    const r = gltf.nodes[wi].rotation;
    const dot = Math.abs(r[0] * q.x + r[1] * q.y + r[2] * q.z + r[3] * q.w);
    assert(dot > 0.9999, `8: golden wheel rotation at t=6s (dot ${dot})`);
    assertClose(gltf.nodes[bi].translation[1], 1.0 + Math.sin(12.0) * 0.25, 1e-6, '8: golden bob y at t=6s');
  }
}

console.log(`interactivity_vm_audit2_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
