/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase G7 end-to-end tests for host-side ecosystem adapters:
 * - `adapters/urdf-to-glb.mjs` (URDF XML -> multi-node `.glb` + `urdfJoint` + `interactivity`, spliced into Fixture I2)
 * - `adapters/tscircuit-to-glb.mjs` (Circuit JSON -> multi-layer `.glb` + `--base-glb` enrichment, spliced into Fixture E1)
 * - `adapters/pdb-to-scene.mjs` (PDB / mmCIF / XYZ -> `THREE.Science.RibbonGeometry` + instanced `createMoleculeGroup`)
 * - Strict isolation guard: zero adapter code leaks into core, kits, or sandbox bundles.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {pathToFileURL} from 'node:url';
import {resolveAssetsInGlb} from '../src/asset-resolver';
import {parseGLB} from '../src/glb-utils';
import {
  industrialKitPlugin,
  scienceKitPlugin,
} from '../src/kits';
import {registerPlugin} from '../src/plugin';
import {THREE} from '../src/three-author';
import {getLastConversionDiagnostics, sceneToGLB} from '../src/three-convert';

registerPlugin(industrialKitPlugin);
registerPlugin(scienceKitPlugin);

const REPO_ROOT = fs.existsSync(path.resolve(__dirname, '../../adapters'))
  ? path.resolve(__dirname, '../..')
  : path.resolve(__dirname, '../../..');
const ASSETS_DIR = path.join(REPO_ROOT, 'evals', 'assets');
const FIXTURES_DIR = path.join(REPO_ROOT, 'evals', 'fixtures');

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

function runSceneScript(script: string): ArrayBuffer {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
  const fn = new Function('THREE', 'scene', 'camera', script);
  fn(THREE, scene, camera);
  return sceneToGLB(scene);
}

async function run(): Promise<void> {
  console.log('\n=== Phase G7: Host-Side Ecosystem Adapters (URDF, tscircuit, PDB/mmCIF) ===\n');

  const urdfMod = await import(
    pathToFileURL(path.join(REPO_ROOT, 'adapters/urdf-to-glb.mjs')).href
  );
  const tsciMod = await import(
    pathToFileURL(path.join(REPO_ROOT, 'adapters/tscircuit-to-glb.mjs')).href
  );
  const pdbMod = await import(
    pathToFileURL(path.join(REPO_ROOT, 'adapters/pdb-to-scene.mjs')).href
  );
  const glbPackMod = await import(
    pathToFileURL(path.join(REPO_ROOT, 'adapters/lib/glb-pack.mjs')).href
  );

  // -------------------------------------------------------------------------
  // 1. URDF adapter + Fixture I2 E2E resolution
  // -------------------------------------------------------------------------
  console.log('1. URDF adapter (`adapters/urdf-to-glb.mjs`) + Fixture I2 E2E');
  const urdfXml = fs.readFileSync(path.join(ASSETS_DIR, 'sample_arm.urdf'), 'utf8');
  const urdfRes = urdfMod.convertUrdfToGlb({urdfXml});
  assert(urdfRes.robotName === 'six_dof_pick_place_arm', 'URDF robotName parsed');
  assert(urdfRes.linkCount === 9, 'URDF parsed all 9 links', `got ${urdfRes.linkCount}`);
  assert(urdfRes.jointCount === 8, 'URDF parsed all 8 joints', `got ${urdfRes.jointCount}`);
  assert(urdfRes.glb.byteLength > 2000, 'URDF generated non-empty GLB');

  const parsedUrdfGlb = parseGLB(
    urdfRes.glb.buffer.slice(urdfRes.glb.byteOffset, urdfRes.glb.byteOffset + urdfRes.glb.byteLength),
  );
  const urdfNodes = (parsedUrdfGlb.gltf as {nodes?: Array<{name?: string; extras?: Record<string, unknown>}>}).nodes ?? [];
  const j1Node = urdfNodes.find((n) => n.name === 'j1_base_yaw');
  const j7Node = urdfNodes.find((n) => n.name === 'j7_gripper_left');
  assert(Boolean(j1Node?.extras?.['urdfJoint']), 'URDF joint j1_base_yaw carries extras.urdfJoint');
  const j1Joint = j1Node?.extras?.['urdfJoint'] as {axis?: number[]; lower?: number; upper?: number};
  assert(
    Array.isArray(j1Joint?.axis) && Math.abs(j1Joint.axis[1] - 1) < 1e-4,
    'URDF ROS Z-up axis [0,0,1] converted to glTF Y-up [0,1,0]',
    JSON.stringify(j1Joint?.axis),
  );
  assert(
    Boolean((j1Node?.extras?.['interactivity'] as {onSelect?: unknown[]})?.onSelect?.length),
    'URDF revolute joint emits onSelect interactivity toggleTransform',
  );
  const j7Toggle = (j7Node?.extras?.['interactivity'] as {onSelect?: Array<{to?: number[]}>})?.onSelect?.[0];
  assert(
    Boolean(j7Toggle && Array.isArray(j7Toggle.to) && j7Toggle.to[0] < 0 && j7Toggle.to[0] >= -0.0351),
    'URDF prismatic joint j7_gripper_left clamps toggleTransform inside [-0.035, 0]',
    JSON.stringify(j7Toggle),
  );
  const assetUrdfMeta = (parsedUrdfGlb.gltf as {asset?: {extras?: {urdf?: {jointCount?: number}}}}).asset?.extras?.urdf;
  assert(assetUrdfMeta?.jointCount === 8, 'URDF asset.extras.urdf summary lists 8 joints');

  // Security & error handling on URDF mesh paths and malformed XML
  assert(urdfMod.isSafeUrdfMeshFilename('meshes/link1.glb') === true, 'Safe relative URDF mesh filename accepted');
  assert(urdfMod.isSafeUrdfMeshFilename('package://pkg/meshes/link1.glb') === true, 'Safe package:// URDF mesh filename accepted');
  assert(urdfMod.isSafeUrdfMeshFilename('../etc/passwd') === false, 'URDF path traversal rejected');
  assert(urdfMod.isSafeUrdfMeshFilename('/abs/path.glb') === false, 'URDF absolute path rejected');
  assert(urdfMod.isSafeUrdfMeshFilename('https://evil.example/m.glb') === false, 'URDF remote URL rejected');
  assert(urdfMod.isSafeUrdfMeshFilename('s3://evil-bucket/m.stl') === false, 'URDF s3:// scheme rejected');
  assert(urdfMod.isSafeUrdfMeshFilename('file:/etc/passwd') === false, 'URDF file: scheme rejected');
  assert(urdfMod.isSafeUrdfMeshFilename('package://') === false, 'URDF empty package:// rejected');

  // Joint limit clamping + prismatic axis rotation under non-zero RPY
  const edgeUrdf = `
    <robot name="edge_arm">
      <link name="base"/>
      <link name="l1"/>
      <link name="l2"/>
      <link name="l3"/>
      <joint name="j_zero" type="revolute">
        <parent link="base"/><child link="l1"/>
        <axis xyz="0 0 1"/><limit lower="0" upper="0"/>
      </joint>
      <joint name="j_offset" type="revolute">
        <parent link="base"/><child link="l2"/>
        <axis xyz="0 0 1"/><limit lower="1.0" upper="1.5"/>
      </joint>
      <joint name="j_prism_rot" type="prismatic">
        <parent link="base"/><child link="l3"/>
        <origin xyz="0 0 0" rpy="0 0 1.57079632679"/>
        <axis xyz="1 0 0"/><limit lower="0" upper="0.1"/>
      </joint>
    </robot>
  `;
  const edgeRes = urdfMod.convertUrdfToGlb({urdfXml: edgeUrdf});
  const edgeNodes = (parseGLB(
    edgeRes.glb.buffer.slice(edgeRes.glb.byteOffset, edgeRes.glb.byteOffset + edgeRes.glb.byteLength),
  ).gltf as {nodes?: Array<{name?: string; extras?: Record<string, unknown>}>}).nodes ?? [];
  const jZero = edgeNodes.find((n) => n.name === 'j_zero');
  const jOffset = edgeNodes.find((n) => n.name === 'j_offset');
  const jPrism = edgeNodes.find((n) => n.name === 'j_prism_rot');
  assert(!jZero?.extras?.['interactivity'], 'Zero-range revolute joint omits interactivity toggle');
  const jOffsetQ = ((jOffset?.extras?.['interactivity'] as {onSelect?: Array<{to?: number[]}>})?.onSelect?.[0]?.to) ?? [0, 0, 0, 1];
  const jOffsetAngle = 2 * Math.acos(Math.min(1, Math.abs(jOffsetQ[3])));
  assert(
    jOffsetAngle >= 0.999 && jOffsetAngle <= 1.501,
    'Offset-range revolute joint [1.0, 1.5] clamps target angle inside bounds',
    `angle=${jOffsetAngle}`,
  );
  const jPrismTo = ((jPrism?.extras?.['interactivity'] as {onSelect?: Array<{to?: number[]}>})?.onSelect?.[0]?.to) ?? [0, 0, 0];
  assert(
    Math.abs(jPrismTo[0]) < 1e-4 && Math.abs(jPrismTo[2] + 0.1) < 1e-4,
    'Prismatic joint rotates local axis by joint origin rpy into parent frame',
    JSON.stringify(jPrismTo),
  );

  let threwMalformed = false;
  try {
    urdfMod.convertUrdfToGlb({urdfXml: '<not-a-robot/>'});
  } catch {
    threwMalformed = true;
  }
  assert(threwMalformed, 'Malformed URDF XML throws structured error');

  // Fixture I2 E2E resolution via AssetResolver using vendored prebuilt GLB
  const i2Script = fs.readFileSync(path.join(FIXTURES_DIR, 'i2_conveyor_cell.js'), 'utf8');
  const i2BaseGlb = runSceneScript(i2Script);
  const prebuiltUrdfBytes = fs.readFileSync(path.join(ASSETS_DIR, 'urdf-6dof-arm.glb'));
  const i2Resolved = await resolveAssetsInGlb(i2BaseGlb, (id) =>
    id === 'urdf-6dof-arm' ? prebuiltUrdfBytes : null,
  );
  assert(i2Resolved.resolved.length === 1, 'I2 resolved 1 URDF asset placeholder');
  assert(i2Resolved.diagnostics.length === 0, 'I2 resolution emitted 0 diagnostics', JSON.stringify(i2Resolved.diagnostics));
  const i2Nodes = (i2Resolved.model.gltf as {nodes?: Array<{name?: string; extras?: Record<string, unknown>}>}).nodes ?? [];
  assert(
    i2Nodes.some((n) => n.name === 'j1_base_yaw' && Boolean(n.extras?.['urdfJoint'])),
    'I2 resolved GLB contains spliced j1_base_yaw with urdfJoint metadata',
  );
  assert(
    i2Nodes.some((n) => n.name === 'j8_gripper_right'),
    'I2 resolved GLB contains spliced j8_gripper_right end-effector joint',
  );
  assert(
    i2Nodes.some((n) => n.name === 'I2_GuardGate'),
    'I2 resolved GLB preserves existing cell nodes (I2_GuardGate)',
  );

  // -------------------------------------------------------------------------
  // 2. tscircuit adapter + `--base-glb` enrichment + Fixture E1 E2E resolution
  // -------------------------------------------------------------------------
  console.log('\n2. tscircuit adapter (`adapters/tscircuit-to-glb.mjs`) + Fixture E1 E2E');
  const circuitJson = JSON.parse(
    fs.readFileSync(path.join(ASSETS_DIR, 'sample_mcu.circuit.json'), 'utf8'),
  );
  const pcbRes = tsciMod.convertCircuitJsonToGlb({circuitJson});
  assert(pcbRes.componentCount === 4, 'Circuit JSON parsed all 4 components');
  assert(pcbRes.traceCount === 4, 'Circuit JSON parsed all 4 traces');
  assert(
    pcbRes.nets.includes('SPI_SCK') && pcbRes.nets.includes('VCC_3V3') && pcbRes.nets.includes('GND'),
    'Circuit JSON extracted expected electrical nets',
    JSON.stringify(pcbRes.nets),
  );
  assert(
    !pcbRes.nets.some((n: string) => n.startsWith('NET_')),
    'Circuit JSON resolved all traces to named nets (no fallback NET_*)',
    JSON.stringify(pcbRes.nets),
  );

  const parsedPcbGlb = parseGLB(
    pcbRes.glb.buffer.slice(pcbRes.glb.byteOffset, pcbRes.glb.byteOffset + pcbRes.glb.byteLength),
  );
  const pcbNodes = (parsedPcbGlb.gltf as {nodes?: Array<{name?: string; extras?: Record<string, unknown>}>}).nodes ?? [];
  const j1Comp = pcbNodes.find((n) => n.name === 'Comp_J1');
  const j1Pins = j1Comp?.extras?.['pins'] as string[] | undefined;
  assert(
    j1Comp?.extras?.['designator'] === 'J1' &&
      j1Comp?.extras?.['pinCount'] === 8 &&
      Array.isArray(j1Pins) &&
      j1Pins.length === 8,
    'Comp_J1 carries designator, pinCount=8, and 8 compact pin tags',
  );
  assert(
    Boolean(j1Pins?.some((p) => p.endsWith(':SPI_SCK'))) && Boolean(j1Pins?.some((p) => p.endsWith(':VCC_3V3'))),
    'Comp_J1 compact pins map to SPI_SCK and VCC_3V3 nets',
  );
  const assetPcbComps = (parsedPcbGlb.gltf as {
    asset?: {extras?: {pcb?: {components?: Array<{designator: string; pins?: Array<{id: string; net: string; position: number[]}>}>}}};
  }).asset?.extras?.pcb?.components;
  const j1Detailed = assetPcbComps?.find((c) => c.designator === 'J1');
  assert(
    Array.isArray(j1Detailed?.pins) && j1Detailed.pins.length === 8 && j1Detailed.pins[0].position.length === 3,
    'asset.extras.pcb preserves full 3D pin coordinates for J1',
  );
  assert(
    pcbNodes.some((n) => n.name === 'Trace_SPI_SCK_0' && n.extras?.['layer'] === 'F.Cu' && n.extras?.['net'] === 'SPI_SCK'),
    'Top copper trace tagged with layer F.Cu and net SPI_SCK',
  );
  assert(
    pcbNodes.some((n) => n.name === 'Pour_B.Cu_GND' && n.extras?.['layer'] === 'B.Cu' && n.extras?.['net'] === 'GND'),
    'Bottom ground pour tagged with layer B.Cu and net GND',
  );
  assert(
    pcbNodes.some((n) => n.name === 'Silk_J1_SPI' && n.extras?.['layer'] === 'F.SilkS'),
    'Silkscreen label tagged with layer F.SilkS',
  );

  // `--base-glb` enrichment pass (wrapping externally exported `tsci export --format glb`)
  const b = new glbPackMod.GlbBuilder('external-tsci-mock/1.0');
  const mat0 = b.addMaterial({name: 'Pkg', color: [0.1, 0.1, 0.1, 1]});
  const mesh0 = b.addMesh('U1_Mesh', glbPackMod.buildBoxMesh(0.01, 0.002, 0.01), mat0);
  b.addNode({name: 'U1', mesh: mesh0});
  const enrichedRes = tsciMod.convertCircuitJsonToGlb({circuitJson, baseGlb: b.toGlb()});
  const enrichedParsed = parseGLB(
    enrichedRes.glb.buffer.slice(
      enrichedRes.glb.byteOffset,
      enrichedRes.glb.byteOffset + enrichedRes.glb.byteLength,
    ),
  );
  const enrichedU1 = (enrichedParsed.gltf as {nodes?: Array<{name?: string; extras?: Record<string, unknown>}>}).nodes?.find(
    (n) => n.name === 'U1',
  );
  assert(
    enrichedU1?.extras?.['designator'] === 'U1' && enrichedU1?.extras?.['layer'] === 'F.Cu',
    '--base-glb enrichment tags external GLB node U1 with designator & F.Cu layer',
  );
  assert(
    Boolean((enrichedParsed.gltf as {asset?: {extras?: {pcb?: {nets?: string[]}}}}).asset?.extras?.pcb?.nets?.includes('SPI_SCK')),
    '--base-glb enrichment attaches asset.extras.pcb metadata',
  );

  // tscircuit PCB E2E resolution via AssetResolver using vendored prebuilt GLB
  const pcbPlaceholderScript = `
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.01, 0.08), new THREE.MeshStandardMaterial());
    base.name = 'EnclosureBase';
    scene.add(base);
    const board = new THREE.Group();
    board.name = 'TscircuitBoard';
    board.userData.asset = {id: 'tscircuit-mcu-board'};
    scene.add(board);
  `;
  const e1BaseGlb = runSceneScript(pcbPlaceholderScript);
  const prebuiltPcbBytes = fs.readFileSync(path.join(ASSETS_DIR, 'tscircuit-mcu-board.glb'));
  const e1Resolved = await resolveAssetsInGlb(e1BaseGlb, (id) =>
    id === 'tscircuit-mcu-board' ? prebuiltPcbBytes : null,
  );
  assert(e1Resolved.resolved.length === 1, 'Resolved 1 tscircuit PCB asset placeholder');
  assert(e1Resolved.diagnostics.length === 0, 'tscircuit resolution emitted 0 diagnostics', JSON.stringify(e1Resolved.diagnostics));
  const e1Nodes = (e1Resolved.model.gltf as {nodes?: Array<{name?: string; extras?: Record<string, unknown>}>}).nodes ?? [];
  assert(
    e1Nodes.some((n) => n.name === 'Comp_U1' && n.extras?.['designator'] === 'U1'),
    'Resolved GLB contains spliced Comp_U1 component',
  );
  assert(
    e1Nodes.some((n) => n.name === 'Pour_B.Cu_GND' && n.extras?.['layer'] === 'B.Cu'),
    'Resolved GLB contains spliced B.Cu ground pour',
  );
  assert(
    e1Nodes.some((n) => n.name === 'EnclosureBase'),
    'Resolved GLB preserves host enclosure base',
  );

  // -------------------------------------------------------------------------
  // 3. PDB / mmCIF / XYZ adapter + `THREE.Science` compilation E2E
  // -------------------------------------------------------------------------
  console.log('\n3. PDB / mmCIF / XYZ adapter (`adapters/pdb-to-scene.mjs`) + Science compilation');
  const pdbText = fs.readFileSync(path.join(ASSETS_DIR, 'sample_hetatm.pdb'), 'utf8');
  const parsedPdb = pdbMod.parseStructure(pdbText, 'pdb');
  assert(parsedPdb.id === '7TL1', 'PDB HEADER ID parsed as 7TL1');
  assert(parsedPdb.chains.length === 1 && parsedPdb.chains[0].caPoints.length === 22, 'PDB parsed 22 CA residues on chain A');
  assert(parsedPdb.chains[0].secondaryStructureExplicit === true, 'PDB flagged explicit HELIX/SHEET records');
  assert(
    parsedPdb.chains[0].spans.some((s: {kind: string}) => s.kind === 'helix') &&
      parsedPdb.chains[0].spans.some((s: {kind: string}) => s.kind === 'sheet'),
    'PDB spans include both explicit helix and sheet regimes',
    JSON.stringify(parsedPdb.chains[0].spans),
  );
  assert(
    parsedPdb.ligands.length === 1 && parsedPdb.ligands[0].resName === 'LIG' && parsedPdb.ligands[0].atoms.length === 8,
    'PDB extracted confirmed HETATM LIG 201 (8 heavy atoms) and filtered HOH waters',
  );
  assert(
    parsedPdb.ligands[0].bonds.length === 7,
    'PDB mapped all 7 CONECT covalent bonds onto HETATM ligand',
  );

  const pdbSceneScript = pdbMod.structureToThreeLiveScript(parsedPdb);
  const pdbScene = new THREE.Scene();
  const pdbCam = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
  new Function('THREE', 'scene', 'camera', pdbSceneScript)(THREE, pdbScene, pdbCam);
  const pdbGlb = sceneToGLB(pdbScene);
  const pdbDiags = getLastConversionDiagnostics();
  assert(
    !pdbDiags.some((d) => d.code === 'TL210' || d.code === 'TL211' || d.severity === 'error'),
    'Compiled PDB-adapted script emits zero TL210/TL211/error diagnostics',
    JSON.stringify(pdbDiags),
  );
  const ribbonObj = pdbScene.getObjectByName('PDB_Ribbon_A') as {geometry?: {userData?: Record<string, unknown>}};
  assert(
    ribbonObj?.geometry?.userData?.['secondaryStructureInferred'] === false,
    'PDB RibbonGeometry marks secondaryStructureInferred === false for explicit spans',
  );
  const parsedPdbGlb = parseGLB(pdbGlb);
  const pdbGlbNodes = (parsedPdbGlb.gltf as {
    nodes?: Array<{
      name?: string;
      extras?: Record<string, unknown>;
      extensions?: Record<string, unknown>;
    }>;
  }).nodes ?? [];
  const hetAtomsNode = pdbGlbNodes.find((n) => n.name === 'PDB_Ligand_LIG_201_ball-and-stick_Atoms');
  assert(
    Boolean(hetAtomsNode?.extensions?.['EXT_mesh_gpu_instancing']),
    'PDB HETATM ligand exports instanced EXT_mesh_gpu_instancing',
  );
  const hetInstanceIds = hetAtomsNode?.extras?.['instanceIds'] as string[] | undefined;
  assert(
    Array.isArray(hetInstanceIds) &&
      hetInstanceIds.length === 8 &&
      hetInstanceIds[0] === 'A:LIG201:P1' &&
      hetInstanceIds[7] === 'A:LIG201:N1',
    'PDB HETATM ligand exports exact atom instanceIds for picking',
    JSON.stringify(hetInstanceIds),
  );

  // mmCIF parsing verification
  const miniCif = `data_MINI
loop_
_struct_conf.conf_type_id
_struct_conf.beg_auth_asym_id
_struct_conf.beg_auth_seq_id
_struct_conf.end_auth_seq_id
HELX_P A 1 3
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_comp_id
_atom_site.auth_asym_id
_atom_site.auth_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
ATOM 1 C CA ALA A 1 0.0 0.0 0.0
ATOM 2 C CA GLY A 2 3.8 0.2 0.1
ATOM 3 C CA VAL A 3 7.6 -0.1 0.3
HETATM 4 P P1 ATP A 101 2.0 3.0 1.0
HETATM 5 O O1 ATP A 101 3.4 3.0 1.0
HETATM 6 O O HOH A 201 9.0 9.0 9.0
`;
  const parsedCif = pdbMod.parseStructure(miniCif);
  assert(parsedCif.format === 'mmcif' && parsedCif.id === 'MINI', 'mmCIF auto-detected and parsed');
  assert(parsedCif.chains.length === 1 && parsedCif.chains[0].caPoints.length === 3, 'mmCIF parsed 3 CA residues');
  assert(parsedCif.chains[0].secondaryStructureExplicit === true, 'mmCIF parsed explicit _struct_conf helix');
  assert(parsedCif.ligands.length === 1 && parsedCif.ligands[0].resName === 'ATP' && parsedCif.ligands[0].atoms.length === 2, 'mmCIF extracted HETATM ATP and filtered HOH');

  // XYZ parsing verification
  const miniXyz = `3\nWater molecule\nO 0.000 0.000 0.000\nH 0.757 0.586 0.000\nH -0.757 0.586 0.000\n`;
  const parsedXyz = pdbMod.parseStructure(miniXyz);
  assert(parsedXyz.format === 'xyz' && parsedXyz.ligands[0].atoms.length === 3, 'XYZ auto-detected and parsed 3 atoms');

  // Security & edge-case guards on PDB/mmCIF adapter (P0 #2 + P1 #8)
  const injectedPdb = `HEADER    TEST                                    12-DEC-26   INJ1\nTITLE     SAFE\u2028globalThis.__PWNED__ = true;//\nHETATM    1  C1  LIG A   1       0.000   0.000   0.000  1.00 10.00           C\nHETATM    2  O1  LIG A   1       1.400   0.000   0.000  1.00 10.00           O\nCONECT    2    1\nEND\n`;
  const parsedInj = pdbMod.parsePdb(injectedPdb);
  assert(
    parsedInj.ligands[0].bonds?.length === 1,
    'One-sided CONECT 2 1 is preserved',
  );
  const injScript = pdbMod.structureToThreeLiveScript(parsedInj);
  assert(!/[\u2028\u2029]/.test(injScript), 'Generated PDB script strips Unicode line terminators');
  delete (globalThis as Record<string, unknown>)['__PWNED__'];
  runSceneScript(injScript);
  assert((globalThis as Record<string, unknown>)['__PWNED__'] === undefined, 'Unicode line separator cannot break out of PDB comment');

  let threwBadScale = false;
  try {
    pdbMod.structureToThreeLiveScript(parsedInj, {scale: -1});
  } catch {
    threwBadScale = true;
  }
  assert(threwBadScale, 'structureToThreeLiveScript rejects non-positive scale');

  // Empty GlbBuilder omits empty arrays & 0-byte buffer
  const emptyGlb = parseGLB(new glbPackMod.GlbBuilder('empty').toGlb().buffer);
  const emptyJson = emptyGlb.gltf as Record<string, unknown>;
  assert(
    emptyJson['buffers'] === undefined && emptyJson['meshes'] === undefined,
    'Empty GlbBuilder omits 0-byte buffers and empty arrays for glTF 2.0 compliance',
  );

  // -------------------------------------------------------------------------
  // 4. Strict architectural boundary: zero adapter leakage in built bundles
  // -------------------------------------------------------------------------
  console.log('\n4. Strict bundle-isolation guard (0 adapter bytes in core/kits/sandbox)');
  const distDir = path.join(REPO_ROOT, 'three-live', 'dist');
  const forbiddenMarkers = [
    'three-live-urdf-adapter',
    'three-live-tscircuit-adapter',
    'adapters/pdb-to-scene.mjs',
    'parseCircuitJson',
    'parseUrdfXml',
  ];
  const bundleCandidates = [
    path.join(distDir, 'three-live.min.js'),
    path.join(distDir, 'three-live-sandbox-engine.min.js'),
    path.join(distDir, 'three-live-kit-industrial.min.js'),
    path.join(distDir, 'three-live-kit-science.min.js'),
  ].filter((p) => fs.existsSync(p));
  assert(bundleCandidates.length === 4, 'Found all 4 built dist bundles to verify isolation', `found ${bundleCandidates.length}`);
  for (const bp of bundleCandidates) {
    const content = fs.readFileSync(bp, 'utf8');
    const leaked = forbiddenMarkers.filter((m) => content.includes(m));
    assert(
      leaked.length === 0,
      `Bundle ${path.basename(bp)} contains zero host-adapter code`,
      leaked.join(', '),
    );
  }

  console.log(`\nPhase G7 results: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
