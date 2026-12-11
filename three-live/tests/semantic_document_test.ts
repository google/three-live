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
 * @fileoverview Phase N4 Semantic Scene Document tests (store, typed registry,
 * third-party constructors, atomic transactions, stale revision conflict, cycle
 * detection, bounded undo/redo, multi-doc isolation, JSON protocol, and GLB rebuild).
 */

import {
  architectureKitPlugin,
  framesPlugin,
  interiorKitPlugin,
  mechanicalKitPlugin,
} from '../src/kits';
import {registerPlugin} from '../src/plugin';
import {
  executeSemanticDocumentCall,
  resolveSemanticIdFromObject,
  SemanticDocumentStore,
} from '../src/semantic-document';
import {THREE} from '../src/three-author';
import {parseGLB} from '../src/three-view';

registerPlugin(framesPlugin);
registerPlugin(mechanicalKitPlugin);
registerPlugin(architectureKitPlugin);
registerPlugin(interiorKitPlugin);

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail = ''): void {
  if (cond) {
    console.log(`   ✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

console.log('=== Running semantic_document_test.ts (Phase N4 Semantic Scene Document) ===');

const doc = new SemanticDocumentStore('house_doc');

// 1. Built-in types + third-party parametric constructor registration
const listRes = JSON.parse(executeSemanticDocumentCall(doc, JSON.stringify({op: 'listTypes'})));
assert(
  listRes.ok && listRes.result.includes('core.box') && listRes.result.includes('core.cylinder'),
  'listTypes exposes core built-in types',
);

doc.registerType({
  type: 'thirdparty.pedestal',
  typeVersion: 1,
  description: 'Third-party parametric pedestal',
  fields: [
    {name: 'radius', kind: 'number', default: 0.4, min: 0.05, max: 5.0, unit: 'm'},
    {name: 'height', kind: 'number', default: 0.9, min: 0.1, max: 4.0, unit: 'm'},
  ],
  build(_ctx, node, T) {
    const p = node.props as {radius: number; height: number};
    return new T.Mesh(
      new T.CylinderGeometry(p.radius, p.radius * 1.1, p.height, 20),
      new T.MeshStandardMaterial({color: 0xd97706}),
    );
  },
  emitScript(_ctx, node, v) {
    const p = node.props as {radius: number; height: number};
    return `const ${v} = new THREE.Mesh(new THREE.CylinderGeometry(${p.radius}, ${p.radius * 1.1}, ${p.height}, 20), new THREE.MeshStandardMaterial({color: 0xd97706}));`;
  },
});

const descRes = JSON.parse(
  executeSemanticDocumentCall(doc, JSON.stringify({op: 'describeType', type: 'thirdparty.pedestal'})),
);
assert(
  descRes.ok && descRes.result?.fields?.length === 2,
  'describeType returns parse-and-clamp field schema for third-party constructor',
);

// 2. Atomic batch apply + revision bump + lightingStale + ownership
const r1 = JSON.parse(
  executeSemanticDocumentCall(
    doc,
    JSON.stringify({
      op: 'apply',
      baseRevision: 0,
      ops: [
        {op: 'addNode', node: {id: 'room_grp', type: 'core.group', props: {}, layer: 'shell'}},
        {
          op: 'addNode',
          node: {
            id: 'pedestal_1',
            type: 'thirdparty.pedestal',
            props: {radius: 0.5, height: 1.1},
            transform: {position: [1, 0.55, 0]},
            relationships: [{kind: 'containedBy', targetId: 'room_grp'}],
            layer: 'furniture',
          },
        },
        {
          op: 'addNode',
          node: {
            id: 'box_1',
            type: 'core.box',
            props: {width: 0.6, height: 0.4, depth: 0.6},
            transform: {position: [1, 1.3, 0]},
            layer: 'furniture',
          },
        },
      ],
    }),
  ),
);
assert(
  r1.ok && r1.revision === 1 && r1.lightingStale === true && doc.ownsNode('pedestal_1'),
  'atomic batch apply bumps revision, marks lightingStale, and tracks node ownership',
);

// 3. Stale baseRevision rejection
const stale = JSON.parse(
  executeSemanticDocumentCall(
    doc,
    JSON.stringify({
      op: 'apply',
      baseRevision: 0,
      ops: [{op: 'updateProps', id: 'box_1', props: {width: 0.8}}],
    }),
  ),
);
assert(!stale.ok && stale.code === 'CONFLICT', 'stale baseRevision is rejected with CONFLICT');

// 4. Atomic rollback on mid-batch validation error (no partial state)
const badBatch = JSON.parse(
  executeSemanticDocumentCall(
    doc,
    JSON.stringify({
      op: 'apply',
      baseRevision: 1,
      ops: [
        {op: 'updateProps', id: 'box_1', props: {width: 2.0}},
        {op: 'updateProps', id: 'pedestal_1', props: {radius: 999}}, // exceeds max=5.0
      ],
    }),
  ),
);
const boxAfterBad = JSON.parse(
  executeSemanticDocumentCall(doc, JSON.stringify({op: 'get', id: 'box_1'})),
).result;
assert(
  !badBatch.ok && badBatch.code === 'VALIDATION_ERROR' && boxAfterBad.props.width === 0.6,
  'mid-batch failure rolls back completely leaving zero partial state',
);

// 5. Acyclic relationship rejection (containedBy cycle) vs allowed associatedWith cycle
const cyc = JSON.parse(
  executeSemanticDocumentCall(
    doc,
    JSON.stringify({
      op: 'apply',
      baseRevision: 1,
      ops: [
        {
          op: 'setRelationships',
          id: 'room_grp',
          relationships: [{kind: 'containedBy', targetId: 'pedestal_1'}],
        },
      ],
    }),
  ),
);
assert(!cyc.ok && cyc.code === 'CYCLE_ERROR', 'containedBy cycle is rejected with CYCLE_ERROR');

const assoc = JSON.parse(
  executeSemanticDocumentCall(
    doc,
    JSON.stringify({
      op: 'apply',
      baseRevision: 1,
      ops: [
        {op: 'setRelationships', id: 'box_1', relationships: [{kind: 'associatedWith', targetId: 'pedestal_1'}]},
        {
          op: 'setRelationships',
          id: 'pedestal_1',
          relationships: [
            {kind: 'containedBy', targetId: 'room_grp'},
            {kind: 'associatedWith', targetId: 'box_1'},
          ],
        },
      ],
    }),
  ),
);
assert(assoc.ok && assoc.revision === 2, 'associatedWith cycles are permitted');

// 6. Update props + undo + redo
const upd = JSON.parse(
  executeSemanticDocumentCall(
    doc,
    JSON.stringify({
      op: 'apply',
      baseRevision: 2,
      ops: [{op: 'updateProps', id: 'box_1', props: {width: 1.25}}],
    }),
  ),
);
assert(upd.ok && upd.revision === 3, 'updateProps applies cleanly');
const undoRes = JSON.parse(executeSemanticDocumentCall(doc, JSON.stringify({op: 'undo'})));
const afterUndo = JSON.parse(executeSemanticDocumentCall(doc, JSON.stringify({op: 'get', id: 'box_1'}))).result;
assert(undoRes.ok && afterUndo.props.width === 0.6, 'undo restores previous property value');
const redoRes = JSON.parse(executeSemanticDocumentCall(doc, JSON.stringify({op: 'redo'})));
const afterRedo = JSON.parse(executeSemanticDocumentCall(doc, JSON.stringify({op: 'get', id: 'box_1'}))).result;
assert(redoRes.ok && afterRedo.props.width === 1.25, 'redo re-applies property value');

// 7. Find by layer, serialize + reload, and multi-document isolation
const furn = JSON.parse(executeSemanticDocumentCall(doc, JSON.stringify({op: 'find', layer: 'furniture'})));
assert(furn.ok && furn.result.length === 2, 'find(layer="furniture") returns 2 nodes');

const ser = JSON.parse(executeSemanticDocumentCall(doc, JSON.stringify({op: 'serialize'})));
const docB = new SemanticDocumentStore('isolated_doc_b');
docB.registerType({
  type: 'thirdparty.pedestal',
  typeVersion: 1,
  fields: [
    {name: 'radius', kind: 'number', default: 0.4, min: 0.05, max: 5.0},
    {name: 'height', kind: 'number', default: 0.9, min: 0.1, max: 4.0},
  ],
});
const loadRes = JSON.parse(executeSemanticDocumentCall(docB, JSON.stringify({op: 'load', json: ser.json})));
assert(loadRes.ok && loadRes.revision === 3, 'serialize -> load round-trips cleanly');

// Mutating docB with overlapping IDs does not affect doc
executeSemanticDocumentCall(
  docB,
  JSON.stringify({op: 'apply', ops: [{op: 'updateProps', id: 'box_1', props: {width: 4.5}}]}),
);
const origBox = JSON.parse(executeSemanticDocumentCall(doc, JSON.stringify({op: 'get', id: 'box_1'}))).result;
assert(origBox.props.width === 1.25, 'two documents with overlapping IDs stay strictly isolated');

// 8. Build Three.js Scene -> GLB + semantic ID ancestor resolution
const scene = doc.buildScene(THREE);
const pedObj = scene.getObjectByName('pedestal_1');
const childMarker = new THREE.Object3D();
pedObj.add(childMarker);
assert(
  resolveSemanticIdFromObject(childMarker) === 'pedestal_1',
  'resolveSemanticIdFromObject walks ancestor chain to nearest owning semanticId',
);

const glb: Uint8Array = scene.toGLB();
const parsed = parseGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const pedNode = parsed.gltf.nodes.find((n: {name?: string}) => n.name === 'pedestal_1');
assert(
  pedNode?.extras?.semanticId === 'pedestal_1' && pedNode?.extras?.semanticType === 'thirdparty.pedestal',
  'compiled GLB preserves semanticId and semanticType in node.extras',
);

// 9. Phase N5: Domain node types (spurGear, wall + hostedBy window 48"->54", cabinet + attachedTo)
{
  const domDoc = new SemanticDocumentStore('n5_domain_doc');
  const addRes = domDoc.apply({
    baseRevision: 0,
    ops: [
      {op: 'addNode', node: {id: 'wall_south', type: 'architecture.wall', props: {length: 5.0, height: 2.8, thickness: 0.2}}},
      {
        op: 'addNode',
        node: {
          id: 'round_win',
          type: 'architecture.window',
          props: {width: 1.2192, height: 1.2192, sillHeight: 0.9, offsetX: 0.2, style: 'arched', arch: 'semicircular'},
          relationships: [{kind: 'hostedBy', targetId: 'wall_south'}],
        },
      },
      {op: 'addNode', node: {id: 'pinion', type: 'mechanical.spurGear', props: {teeth: 16, module: 0.008}, transform: {position: [-3, 0.5, 0]}}},
      {op: 'addNode', node: {id: 'cab_base', type: 'interior.cabinet', props: {width: 0.8, height: 0.9, depth: 0.6}, transform: {position: [3, 0, 0]}}},
      {
        op: 'addNode',
        node: {
          id: 'cab_adj',
          type: 'interior.cabinet',
          props: {width: 0.6, height: 0.9, depth: 0.6},
          relationships: [{kind: 'attachedTo', targetId: 'cab_base', childFrame: 'left', parentFrame: 'right'}],
        },
      },
    ],
  });
  assert(addRes.ok && addRes.revision === 1, 'N5: adds wall+window(hostedBy), spurGear, and cabinets(attachedTo)');

  const sceneBefore = domDoc.buildScene(THREE);
  const winBefore = sceneBefore.getObjectByName('round_win');
  const wallBefore = sceneBefore.getObjectByName('wall_south');
  const gearBefore = sceneBefore.getObjectByName('pinion');
  assert(
    Math.abs(winBefore.geometry.userData.arch.width - 1.2192) < 1e-4 &&
      wallBefore.geometry.userData.arch.openingCount === 1 &&
      gearBefore.geometry.userData.part.teeth === 16,
    'N5: initial scene builds 48" hosted window in wall opening and 16T spur gear',
  );

  // Resize window 48" (1.2192m) -> 54" (1.3716m) and gear 16T -> 24T
  const editRes = domDoc.apply({
    baseRevision: 1,
    ops: [
      {op: 'updateProps', id: 'round_win', props: {width: 1.3716, height: 1.3716}},
      {op: 'updateProps', id: 'pinion', props: {teeth: 24}},
      {op: 'updateProps', id: 'cab_base', props: {width: 1.1}},
    ],
  });
  assert(editRes.ok && editRes.revision === 2, 'N5: resizes window 48"->54", gear 16T->24T, cabinet 0.8->1.1m');

  const sceneAfter = domDoc.buildScene(THREE);
  sceneAfter.updateMatrixWorld(true);
  const winAfter = sceneAfter.getObjectByName('round_win');
  const gearAfter = sceneAfter.getObjectByName('pinion');
  const cabBaseAfter = sceneAfter.getObjectByName('cab_base');
  const cabAdjAfter = sceneAfter.getObjectByName('cab_adj');
  assert(
    Math.abs(winAfter.geometry.userData.arch.width - 1.3716) < 1e-4 &&
      gearAfter.geometry.userData.part.teeth === 24 &&
      cabAdjAfter.parent === cabBaseAfter,
    'N5: regenerated scene updates window to 54", gear to 24T, and keeps cab_adj attached to cab_base',
  );

  // Undo restores 48" window and 16T gear
  assert(domDoc.undo().ok, 'N5: undo succeeds');
  const sceneUndo = domDoc.buildScene(THREE);
  assert(
    Math.abs(sceneUndo.getObjectByName('round_win').geometry.userData.arch.width - 1.2192) < 1e-4 &&
      sceneUndo.getObjectByName('pinion').geometry.userData.part.teeth === 16,
    'N5: undo restores 48" window and 16T gear',
  );

  const domGlb: Uint8Array = sceneAfter.toGLB();
  assert(domGlb.byteLength > 4000, `N5: domain semantic scene compiles to valid GLB (${domGlb.byteLength} B)`);
}

console.log(`\n🏆 Phase N4 Semantic Document Results: ${passed} Passed, ${failed} Failed.`);
if (failed > 0) {
  process.exit(1);
}
