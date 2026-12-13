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
 * @fileoverview Phase G8 cross-domain Semantic Scene Document tests:
 * - Industrial: pump, valve, pipeRun (live frame-endpoint routing on move), conveyor
 * - Science: moleculeDataset, representation (ball-and-stick <-> ribbon preserving atomIds), scalarField
 * - Invariants: multi-doc isolation, atomic mid-batch rollback, undo/redo, cycle rejection, serialize/load
 */

import {
  architectureKitPlugin,
  framesPlugin,
  industrialKitPlugin,
  interiorKitPlugin,
  mechanicalKitPlugin,
  scienceKitPlugin,
} from '../src/kits';
import {STANDARD_SEMANTIC_DOMAIN_PACKS} from '../src/kits/semantic-domain-types';
import {registerPlugin} from '../src/plugin';
import {
  executeSemanticDocumentCall,
  SemanticDocumentStore,
} from '../src/semantic-document';
import {
  clearAuthorWarnings,
  getAuthorWarnings,
  THREE,
} from '../src/three-author';
import {parseGLB} from '../src/glb-utils';

registerPlugin(framesPlugin);
registerPlugin(mechanicalKitPlugin);
registerPlugin(architectureKitPlugin);
registerPlugin(interiorKitPlugin);
registerPlugin(industrialKitPlugin);
registerPlugin(scienceKitPlugin);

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

function approxEq(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

function vec3Eq(a: number[], b: number[], eps = 1e-4): boolean {
  return a.length === 3 && b.length === 3 && approxEq(a[0], b[0], eps) && approxEq(a[1], b[1], eps) && approxEq(a[2], b[2], eps);
}

async function compileScriptAndInspect(script: string) {
  clearAuthorWarnings();
  const scene = new THREE.Scene();
  const fn = new Function('THREE', 'scene', script);
  fn(THREE, scene);
  const warnings = getAuthorWarnings();
  const badDiags = warnings.filter(
    (w) => w.includes('TL210') || w.includes('TL211') || w.includes('ERROR'),
  );
  const glb: Uint8Array = scene.toGLB();
  const parsed = parseGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
  return {scene, warnings, badDiags, glb, parsed};
}

async function main() {
  console.log('=== Running semantic_domain_types_g8_test.ts (Phase G8 Domain Semantic Types) ===');

  const doc = new SemanticDocumentStore('g8_all_types', {domainPacks: STANDARD_SEMANTIC_DOMAIN_PACKS});

  // 1. All 7 new domain semantic types registered
  const listRes = JSON.parse(executeSemanticDocumentCall(doc, JSON.stringify({op: 'listTypes'})));
  const expectedTypes = [
    'industrial.pump',
    'industrial.valve',
    'industrial.pipeRun',
    'industrial.conveyor',
    'science.moleculeDataset',
    'science.representation',
    'science.scalarField',
  ];
  assert(
    listRes.ok && expectedTypes.every((t) => listRes.result.includes(t)),
    'all 7 Phase G8 domain semantic types are registered',
    `missing: ${expectedTypes.filter((t) => !listRes.result?.includes(t)).join(', ')}`,
  );

  // 2. Industrial acceptance case: moving pump updates pipeRun start endpoint via frame ref
  const indDoc = new SemanticDocumentStore('g8_industrial', {domainPacks: STANDARD_SEMANTIC_DOMAIN_PACKS});
  const rInd1 = JSON.parse(
    executeSemanticDocumentCall(
      indDoc,
      JSON.stringify({
        op: 'apply',
        baseRevision: 0,
        ops: [
          {op: 'addNode', node: {id: 'skid_grp', type: 'core.group', props: {}, transform: {position: [0.5, 0, 0]}}},
          {
            op: 'addNode',
            node: {
              id: 'pump_1',
              type: 'industrial.pump',
              props: {suctionSize: 'DN80', dischargeSize: 'DN50', motorPowerKw: 11, casingRadius: 0.2},
              transform: {position: [0, 0, 0]},
              relationships: [{kind: 'containedBy', targetId: 'skid_grp'}],
            },
          },
          {
            op: 'addNode',
            node: {
              id: 'valve_1',
              type: 'industrial.valve',
              props: {kind: 'butterfly', size: 'DN50', openFraction: 0.75, includeActuator: true},
              transform: {position: [2.4, 0.7, 0.3]},
            },
          },
          {
            op: 'addNode',
            node: {
              id: 'pipe_1',
              type: 'industrial.pipeRun',
              props: {size: 'DN50', bendRadius: 0.14, flangedEnds: true},
              relationships: [
                {kind: 'attachedTo', targetId: 'pump_1', childFrame: 'start', parentFrame: 'discharge'},
                {kind: 'attachedTo', targetId: 'valve_1', childFrame: 'end', parentFrame: 'inlet'},
              ],
            },
          },
          {
            op: 'addNode',
            node: {
              id: 'conv_1',
              type: 'industrial.conveyor',
              props: {kind: 'roller', length: 2.5, width: 0.55, height: 0.8, sideGuides: true},
              transform: {position: [0, 0, -1.5]},
            },
          },
        ],
      }),
    ),
  );
  assert(rInd1.ok && rInd1.revision === 1, 'industrial batch add succeeds');

  const indScene1 = indDoc.buildScene(THREE);
  const pipeObj1 = indScene1.getObjectByName('pipe_1');
  const startBefore = pipeObj1?.userData?.endpoints?.start as number[];
  const endBefore = pipeObj1?.userData?.endpoints?.end as number[];
  assert(
    Array.isArray(startBefore) && Array.isArray(endBefore),
    'pipe_1 resolves world endpoints from pump discharge & valve inlet',
  );

  // Move pump_1 by [+0.6, +0.2, -0.35]
  const rIndMove = JSON.parse(
    executeSemanticDocumentCall(
      indDoc,
      JSON.stringify({
        op: 'apply',
        baseRevision: 1,
        ops: [{op: 'setTransform', id: 'pump_1', transform: {position: [0.6, 0.2, -0.35]}}],
      }),
    ),
  );
  assert(rIndMove.ok && rIndMove.revision === 2, 'pump_1 setTransform succeeds');

  const indScene2 = indDoc.buildScene(THREE);
  const pipeObj2 = indScene2.getObjectByName('pipe_1');
  const startAfter = pipeObj2?.userData?.endpoints?.start as number[];
  const endAfter = pipeObj2?.userData?.endpoints?.end as number[];
  assert(
    vec3Eq(startAfter, [startBefore[0] + 0.6, startBefore[1] + 0.2, startBefore[2] - 0.35]),
    'moving pump_1 shifts pipe_1 start endpoint by exact delta in buildScene()',
    `before=${JSON.stringify(startBefore)} after=${JSON.stringify(startAfter)}`,
  );
  assert(
    vec3Eq(endAfter, endBefore),
    'pipe_1 end endpoint at valve_1 remains fixed when pump_1 moves',
  );

  // Move ancestor skid_grp to verify world-matrix propagation through containedBy
  executeSemanticDocumentCall(
    indDoc,
    JSON.stringify({
      op: 'apply',
      baseRevision: 2,
      ops: [{op: 'setTransform', id: 'skid_grp', transform: {position: [1.5, 0, 0]}}],
    }),
  );
  const indScene3 = indDoc.buildScene(THREE);
  const startAfterSkid = indScene3.getObjectByName('pipe_1')?.userData?.endpoints?.start as number[];
  assert(
    vec3Eq(startAfterSkid, [startAfter[0] + 1.0, startAfter[1], startAfter[2]]),
    'moving ancestor skid_grp updates contained pump_1 -> pipe_1 world start endpoint',
    `expected x=${startAfter[0] + 1.0} got ${JSON.stringify(startAfterSkid)}`,
  );

  const indCompile = await compileScriptAndInspect(indDoc.toScript());
  assert(
    indCompile.badDiags.length === 0 && indCompile.glb.byteLength > 1000,
    'industrial toScript() compiles to valid GLB with zero TL210/TL211/errors',
    JSON.stringify(indCompile.badDiags),
  );
  const pipeGlbNode = (indCompile.parsed.gltf.nodes ?? []).find((n: {name?: string}) => n.name === 'pipe_1');
  assert(
    vec3Eq(pipeGlbNode?.extras?.endpoints?.start ?? [], startAfterSkid),
    'industrial toScript() GLB matches buildScene() world pipe endpoints',
    `glb=${JSON.stringify(pipeGlbNode?.extras?.endpoints?.start)} build=${JSON.stringify(startAfterSkid)}`,
  );

  // 3. Science acceptance case: switching representation ball-and-stick <-> ribbon preserves atom IDs
  const sciDoc = new SemanticDocumentStore('g8_science', {domainPacks: STANDARD_SEMANTIC_DOMAIN_PACKS});
  const customAtoms = [
    {id: 'A:HEM1:FE', element: 'Fe', position: [0.0, 0.0, 0.0], chain: 'A', resName: 'HEM', resSeq: 1, atomName: 'FE', recordType: 'HETATM'},
    {id: 'A:HEM1:NA', element: 'N', position: [2.0, 0.0, 0.0], chain: 'A', resName: 'HEM', resSeq: 1, atomName: 'NA', recordType: 'HETATM'},
    {id: 'A:HEM1:NB', element: 'N', position: [0.0, 2.0, 0.0], chain: 'A', resName: 'HEM', resSeq: 1, atomName: 'NB', recordType: 'HETATM'},
    {id: 'A:HEM1:NC', element: 'N', position: [-2.0, 0.0, 0.0], chain: 'A', resName: 'HEM', resSeq: 1, atomName: 'NC', recordType: 'HETATM'},
    {id: 'A:HEM1:ND', element: 'N', position: [0.0, -2.0, 0.0], chain: 'A', resName: 'HEM', resSeq: 1, atomName: 'ND', recordType: 'HETATM'},
  ];
  const expectedAtomIds = customAtoms.map((a) => a.id);
  const rSci1 = JSON.parse(
    executeSemanticDocumentCall(
      sciDoc,
      JSON.stringify({
        op: 'apply',
        baseRevision: 0,
        ops: [
          {
            op: 'addNode',
            node: {
              id: 'heme_ds',
              type: 'science.moleculeDataset',
              props: {preset: 'ethanol', structureId: '1MBN-HEM', scale: 0.1},
              dataset: {
                atoms: customAtoms,
                bonds: [[0, 1], [0, 2], [0, 3], [0, 4]],
                caPoints: [[-3, 0, 0], [-1, 1.5, 0.6], [1, -1.2, 0.9], [3, 0.5, 0]],
                spans: [{start: 0, end: 3, kind: 'helix'}],
              },
            },
          },
          {
            op: 'addNode',
            node: {
              id: 'heme_rep',
              type: 'science.representation',
              props: {style: 'ball-and-stick', colorScheme: 'cpk', scale: 0.12},
              relationships: [{kind: 'associatedWith', targetId: 'heme_ds'}],
            },
          },
          {
            op: 'addNode',
            node: {
              id: 'iso_1',
              type: 'science.scalarField',
              props: {preset: 'gyroid', isoLevel: 0.1, resolution: 12, bounds: 0.8, colormap: 'viridis', unit: 'e/A^3'},
              transform: {position: [1.5, 0, 0]},
            },
          },
        ],
      }),
    ),
  );
  assert(rSci1.ok && rSci1.revision === 1, 'science dataset + representation + scalarField add succeeds');

  const sciBsCompile = await compileScriptAndInspect(sciDoc.toScript());
  assert(
    sciBsCompile.badDiags.length === 0,
    'science ball-and-stick toScript() compiles with zero TL210/TL211/errors',
    JSON.stringify(sciBsCompile.badDiags),
  );
  const bsRepNode = (sciBsCompile.parsed.gltf.nodes ?? []).find((n: {name?: string}) => n.name === 'heme_rep');
  const bsAtomsInst = (sciBsCompile.parsed.gltf.nodes ?? []).find(
    (n: {extras?: {role?: string; instanceIds?: string[]}}) =>
      n.extras?.role === 'atoms' && Array.isArray(n.extras?.instanceIds),
  );
  assert(
    JSON.stringify(bsRepNode?.extras?.atomIds) === JSON.stringify(expectedAtomIds) &&
      bsRepNode?.extras?.datasetId === 'heme_ds' &&
      JSON.stringify(bsAtomsInst?.extras?.instanceIds) === JSON.stringify(expectedAtomIds),
    'ball-and-stick preserves exact atomIds on both representation and instanced atoms mesh',
    `rep=${JSON.stringify(bsRepNode?.extras?.atomIds)} inst=${JSON.stringify(bsAtomsInst?.extras?.instanceIds)}`,
  );

  // Switch representation style from ball-and-stick -> ribbon
  const rSciRib = JSON.parse(
    executeSemanticDocumentCall(
      sciDoc,
      JSON.stringify({
        op: 'apply',
        baseRevision: 1,
        ops: [{op: 'updateProps', id: 'heme_rep', props: {style: 'ribbon', colorScheme: 'secondary'}}],
      }),
    ),
  );
  assert(rSciRib.ok && rSciRib.revision === 2, 'switching representation to ribbon succeeds');

  const sciRibCompile = await compileScriptAndInspect(sciDoc.toScript());
  assert(
    sciRibCompile.badDiags.length === 0,
    'science ribbon toScript() compiles with zero TL210/TL211/errors',
    JSON.stringify(sciRibCompile.badDiags),
  );
  const ribRepNode = (sciRibCompile.parsed.gltf.nodes ?? []).find((n: {name?: string}) => n.name === 'heme_rep');
  assert(
    ribRepNode?.extras?.style === 'ribbon' &&
      ribRepNode?.extras?.datasetId === 'heme_ds' &&
      JSON.stringify(ribRepNode?.extras?.atomIds) === JSON.stringify(expectedAtomIds),
    'switching ball-and-stick -> ribbon preserves identical atomIds & datasetId mapping',
    JSON.stringify(ribRepNode?.extras),
  );

  // Switch back to space-filling and verify atomIds & instancing still intact
  executeSemanticDocumentCall(
    sciDoc,
    JSON.stringify({
      op: 'apply',
      baseRevision: 2,
      ops: [{op: 'updateProps', id: 'heme_rep', props: {style: 'space-filling'}}],
    }),
  );
  const sciSfScene = sciDoc.buildScene(THREE);
  const sfObj = sciSfScene.getObjectByName('heme_rep');
  assert(
    sfObj?.userData?.style === 'space-filling' &&
      JSON.stringify(sfObj?.userData?.atomIds) === JSON.stringify(expectedAtomIds),
    'switching ribbon -> space-filling preserves atomIds in buildScene()',
  );

  // 4. Mid-batch atomic rollback, undo/redo, cycle rejection, serialize/load, multi-doc isolation
  const revBeforeFail = indDoc.revision;
  const badBatch = JSON.parse(
    executeSemanticDocumentCall(
      indDoc,
      JSON.stringify({
        op: 'apply',
        baseRevision: revBeforeFail,
        ops: [
          {op: 'updateProps', id: 'valve_1', props: {size: 'DN100'}},
          {op: 'updateProps', id: 'pump_1', props: {motorPowerKw: 99999}}, // exceeds max
        ],
      }),
    ),
  );
  assert(
    !badBatch.ok && badBatch.code === 'VALIDATION_ERROR' && indDoc.revision === revBeforeFail,
    'mid-batch validation error rolls back entire transaction atomically',
  );
  assert(
    indDoc.get('valve_1')?.props.size === 'DN50',
    'rolled-back valve_1 retains original size DN50',
  );

  // Undo moves skid_grp back to [0.5, 0, 0]
  const undoRes = JSON.parse(executeSemanticDocumentCall(indDoc, JSON.stringify({op: 'undo'})));
  assert(
    undoRes.ok && vec3Eq(indDoc.get('skid_grp')?.transform?.position ?? [], [0.5, 0, 0]),
    'undo restores skid_grp transform cleanly',
  );
  const redoRes = JSON.parse(executeSemanticDocumentCall(indDoc, JSON.stringify({op: 'redo'})));
  assert(
    redoRes.ok && vec3Eq(indDoc.get('skid_grp')?.transform?.position ?? [], [1.5, 0, 0]),
    'redo reapplies skid_grp transform cleanly',
  );

  // Cycle rejection
  const cycRes = JSON.parse(
    executeSemanticDocumentCall(
      indDoc,
      JSON.stringify({
        op: 'apply',
        ops: [{op: 'setRelationships', id: 'pump_1', relationships: [{kind: 'containedBy', targetId: 'pipe_1'}]}],
      }),
    ),
  );
  assert(!cycRes.ok && cycRes.code === 'CYCLE_ERROR', 'acyclic cycle is rejected with CYCLE_ERROR');

  // Serialize/load preserves science dataset + multi-doc isolation
  const serSci = JSON.parse(executeSemanticDocumentCall(sciDoc, JSON.stringify({op: 'serialize'})));
  const sciClone = new SemanticDocumentStore('g8_science_clone', {domainPacks: STANDARD_SEMANTIC_DOMAIN_PACKS});
  const loadSci = JSON.parse(executeSemanticDocumentCall(sciClone, JSON.stringify({op: 'load', json: serSci.json})));
  assert(
    loadSci.ok && Array.isArray(sciClone.get('heme_ds')?.dataset?.atoms) && sciClone.get('heme_ds')?.dataset?.atoms?.length === 5,
    'serialize/load round-trips science.moleculeDataset dataset.atoms losslessly',
  );
  executeSemanticDocumentCall(
    sciClone,
    JSON.stringify({op: 'apply', ops: [{op: 'updateProps', id: 'heme_rep', props: {style: 'licorice'}}]}),
  );
  assert(
    sciDoc.get('heme_rep')?.props.style === 'space-filling' &&
      sciClone.get('heme_rep')?.props.style === 'licorice',
    'multi-document isolation: mutating sciClone does not affect sciDoc',
  );

  // 5. Audit regression tests:
  //    (a) reverse associatedWith edge must not invert DAG order or cause TDZ ReferenceError
  //    (b) JS injection via documentId / material.roughness is sanitized / rejected
  //    (c) science.scalarField colormap enum aligns with IsoSurfaceGeometry ('plddt' valid, 'grayscale' rejected)
  const regDoc = new SemanticDocumentStore('g8_reg\nconsole.log("INJECTED");\u2028', {
    domainPacks: STANDARD_SEMANTIC_DOMAIN_PACKS,
  });
  const regApply = JSON.parse(
    executeSemanticDocumentCall(
      regDoc,
      JSON.stringify({
        op: 'apply',
        baseRevision: 0,
        ops: [
          {
            op: 'addNode',
            node: {
              id: 'a_pump',
              type: 'industrial.pump',
              props: {suctionSize: 'DN50', dischargeSize: 'DN50'},
              transform: {position: [1.0, 0.2, 0.0]},
              relationships: [{kind: 'associatedWith', targetId: 'z_pipe'}],
            },
          },
          {
            op: 'addNode',
            node: {
              id: 'b_valve',
              type: 'industrial.valve',
              props: {size: 'DN50'},
              transform: {position: [2.5, 0.5, 0.0]},
            },
          },
          {
            op: 'addNode',
            node: {
              id: 'z_pipe',
              type: 'industrial.pipeRun',
              props: {size: 'DN50'},
              transform: {position: [5, 5, 5]},
              relationships: [
                {kind: 'attachedTo', targetId: 'a_pump', childFrame: 'start', parentFrame: 'discharge'},
                {kind: 'attachedTo', targetId: 'b_valve', childFrame: 'end', parentFrame: 'portA'},
              ],
            },
          },
          {
            op: 'addNode',
            node: {
              id: 'sf_plddt',
              type: 'science.scalarField',
              props: {preset: 'gyroid', resolution: 10, colormap: 'plddt', unit: 'pLDDT'},
            },
          },
        ],
      }),
    ),
  );
  assert(regApply.ok === true, 'regression doc with reverse associatedWith, attachedTo pipeRun, and plddt colormap succeeds');

  const regScript = regDoc.toScript();
  assert(
    !regScript.split('\n')[0].includes('\n') &&
      regScript.startsWith('// SemanticDocument "g8_reg console.log("INJECTED"); "') &&
      !regScript.includes('\u2028'),
    'documentId line breaks / U+2028 are sanitized in toScript() header comment',
  );
  const regCompile = await compileScriptAndInspect(regScript);
  assert(
    regCompile.badDiags.length === 0,
    'reverse associatedWith + attachedTo pipeRun + plddt compiles without TDZ ReferenceError or TL211',
    JSON.stringify(regCompile.badDiags),
  );

  // Material injection & invalid colormap enum rejected
  const badMat = JSON.parse(
    executeSemanticDocumentCall(
      regDoc,
      JSON.stringify({
        op: 'apply',
        ops: [{op: 'setMaterial', id: 'sf_plddt', material: {roughness: '0.5}); evil(); ({'}}],
      }),
    ),
  );
  assert(!badMat.ok && badMat.code === 'VALIDATION_ERROR', 'string injection in material.roughness is rejected');

  const badCm = JSON.parse(
    executeSemanticDocumentCall(
      regDoc,
      JSON.stringify({
        op: 'apply',
        ops: [{op: 'updateProps', id: 'sf_plddt', props: {colormap: 'grayscale'}}],
      }),
    ),
  );
  assert(!badCm.ok && badCm.code === 'VALIDATION_ERROR', 'invalid colormap "grayscale" is rejected by schema');

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
