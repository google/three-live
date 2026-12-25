/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Verification suite for `skills/three-live-architecture/`, the synthetic
 * `examples/architecture/pacific-adu/` packet, and the companion architectural
 * eval fixtures in `evals/`.
 */

import {execFileSync, spawnSync} from 'child_process';
import * as fs from 'fs';
import {createRequire} from 'module';
import * as os from 'os';
import * as path from 'path';

function findRepoRoot(): string {
  for (const start of [path.dirname(process.argv[1] || ''), __dirname, process.cwd()]) {
    let dir = start;
    for (let depth = 0; depth < 6; depth++) {
      if (
        fs.existsSync(path.join(dir, 'skills', 'three-live-architecture', 'SKILL.md')) &&
        fs.existsSync(path.join(dir, 'package.json'))
      ) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error('Could not locate repository root');
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`arch_skill_test failed: ${msg}`);
}

function assertThrows(fn: () => void, re: RegExp, msg: string): void {
  try {
    fn();
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    assert(re.test(text), `${msg} (got "${text}", expected ${re})`);
    return;
  }
  throw new Error(`arch_skill_test failed: expected throw for ${msg}`);
}

/** Build a minimal valid uncompressed GLB 2.0 buffer from JSON + Float32/Uint16 payload. */
function makeGlb(
  gltf: Record<string, unknown>,
  binChunks: Buffer[],
): Buffer {
  const binRaw = Buffer.concat(binChunks);
  const binPad = (4 - (binRaw.length % 4)) % 4;
  const bin = binPad ? Buffer.concat([binRaw, Buffer.alloc(binPad)]) : binRaw;
  const doc = {...gltf, asset: {version: '2.0', ...((gltf.asset as object) || {})}};
  if (bin.length > 0) doc.buffers = [{byteLength: bin.length}];
  const jsonRaw = Buffer.from(JSON.stringify(doc), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const json = jsonPad ? Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]) : jsonRaw;
  const totalLen = 12 + 8 + json.length + (bin.length > 0 ? 8 + bin.length : 0);
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(json.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  json.copy(out, 20);
  if (bin.length > 0) {
    const off = 20 + json.length;
    out.writeUInt32LE(bin.length, off);
    out.writeUInt32LE(0x004e4942, off + 4);
    bin.copy(out, off + 8);
  }
  return out;
}

/** Emit 12-triangle axis-aligned box positions/indices centered at (cx,cy,cz). */
function boxMeshData(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const verts = new Float32Array([
    cx - hx, cy - hy, cz - hz, cx + hx, cy - hy, cz - hz,
    cx + hx, cy + hy, cz - hz, cx - hx, cy + hy, cz - hz,
    cx - hx, cy - hy, cz + hz, cx + hx, cy - hy, cz + hz,
    cx + hx, cy + hy, cz + hz, cx - hx, cy + hy, cz + hz,
  ]);
  const idx = new Uint16Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
    0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ]);
  return {
    verts: Buffer.from(verts.buffer, verts.byteOffset, verts.byteLength),
    idx: Buffer.from(idx.buffer, idx.byteOffset, idx.byteLength),
    min: [cx - hx, cy - hy, cz - hz],
    max: [cx + hx, cy + hy, cz + hz],
  };
}

/** Build a GLB containing a wall (with optional host segments) and a pocket door. */
function makePocketDoorGlb(opts: {
  frameWidth: number;
  leafWidth: number;
  travel: number;
  rotY?: number;
  scale?: [number, number, number];
  biparting?: boolean;
  wrapLeaf?: boolean;
  omitLeafName?: boolean;
  splitGlassLeaf?: boolean;
  includeLeftWall?: boolean;
  includeRightWall?: boolean;
  solar?: Record<string, unknown>;
}): Buffer {
  const chunks: Buffer[] = [];
  const bufferViews: unknown[] = [];
  const accessors: unknown[] = [];
  const meshes: unknown[] = [];
  let byteOffset = 0;

  const pushBoxMesh = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, matIdx: number) => {
    const b = boxMeshData(cx, cy, cz, sx, sy, sz);
    const vBv = bufferViews.length;
    bufferViews.push({buffer: 0, byteOffset, byteLength: b.verts.length});
    chunks.push(b.verts);
    byteOffset += b.verts.length;
    const iBv = bufferViews.length;
    bufferViews.push({buffer: 0, byteOffset, byteLength: b.idx.length});
    chunks.push(b.idx);
    byteOffset += b.idx.length;
    const pad = (4 - (byteOffset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); byteOffset += pad; }
    const vAcc = accessors.length;
    accessors.push({bufferView: vBv, componentType: 5126, count: 8, type: 'VEC3', min: b.min, max: b.max});
    const iAcc = accessors.length;
    accessors.push({bufferView: iBv, componentType: 5123, count: 36, type: 'SCALAR'});
    const mIdx = meshes.length;
    meshes.push({primitives: [{attributes: {POSITION: vAcc}, indices: iAcc, material: matIdx}]});
    return mIdx;
  };

  const rotY = opts.rotY ?? 0;
  const qy = Math.sin(rotY / 2);
  const qw = Math.cos(rotY / 2);
  const rotation = [0, qy, 0, qw];
  const nodes: Record<string, unknown>[] = [];
  const rootChildren: number[] = [];

  // Floor slab (mat 1 = floor) & ceiling slab (mat 2 = ceiling)
  nodes.push({name: 'Floor_Slab', mesh: pushBoxMesh(0, -0.05, 0, 12, 0.1, 12, 1)});
  rootChildren.push(nodes.length - 1);
  nodes.push({name: 'Ceiling_Slab', mesh: pushBoxMesh(0, 2.95, 0, 12, 0.1, 12, 2)});
  rootChildren.push(nodes.length - 1);

  const openW = opts.biparting ? opts.leafWidth * 2 : opts.leafWidth;
  const halfOpen = openW / 2;
  if (opts.includeRightWall !== false) {
    nodes.push({
      name: 'Wall_Right',
      mesh: pushBoxMesh(halfOpen + 1.5, 1.45, 0, 3.0, 2.9, 0.16, 0),
    });
    rootChildren.push(nodes.length - 1);
  }
  if (opts.includeLeftWall) {
    nodes.push({
      name: 'Wall_Left',
      mesh: pushBoxMesh(-(halfOpen + 1.5), 1.45, 0, 3.0, 2.9, 0.16, 0),
    });
    rootChildren.push(nodes.length - 1);
  }

  // Door frame (wider than leaf due to outer casing/trim) + leaf mesh(es)
  const frameIdx = nodes.length;
  nodes.push({name: 'D1_Pocket_frame', mesh: pushBoxMesh(0, 1.05, 0, opts.frameWidth, 2.1, 0.18, 3)});
  const doorChildren = [frameIdx];
  const leaves: Record<string, unknown>[] = [];
  const makeLeafNode = (idx: number, cx: number) => {
    const meshNodeIdx = nodes.length;
    const baseName = opts.omitLeafName ? `D1_Pocket_panel${idx}` : `D1_Pocket_leaf${idx}`;
    nodes.push({name: `${baseName}_mesh`, mesh: pushBoxMesh(cx, 1.05, 0, opts.leafWidth, 2.08, 0.04, 3)});
    const children = [meshNodeIdx];
    if (opts.splitGlassLeaf) {
      const glassIdx = nodes.length;
      nodes.push({name: `${baseName}_mesh_Glass`, mesh: pushBoxMesh(cx, 1.15, 0, opts.leafWidth * 0.6, 1.2, 0.01, 4)});
      children.push(glassIdx);
    }
    let innerChildren = children;
    if (opts.wrapLeaf) {
      const wrapIdx = nodes.length;
      nodes.push({name: `${baseName}_wrapper`, children});
      innerChildren = [wrapIdx];
    }
    const leafNodeIdx = nodes.length;
    nodes.push({name: baseName, children: innerChildren});
    return leafNodeIdx;
  };
  if (opts.biparting) {
    for (let i = 0; i < 2; i++) {
      const sign = i === 0 ? -1 : 1;
      doorChildren.push(makeLeafNode(i, sign * opts.leafWidth * 0.5));
      leaves.push({index: i, operation: 'pocket', motion: 'slide', axis: [sign, 0, 0], travel: opts.travel, pivot: [0, 0, 0]});
    }
  } else {
    doorChildren.push(makeLeafNode(0, 0));
    leaves.push({index: 0, operation: 'pocket', motion: 'slide', axis: [1, 0, 0], travel: opts.travel, pivot: [0, 0, 0]});
  }
  const doorIdx = nodes.length;
  nodes.push({name: 'D1_Pocket', children: doorChildren, extras: {door: {leaves}}});
  rootChildren.push(doorIdx);

  const rootIdx = nodes.length;
  const rootNode: Record<string, unknown> = {name: 'Floor 1', rotation, children: rootChildren, extras: {layer: 'Floor 1'}};
  if (opts.scale) rootNode.scale = opts.scale;
  nodes.push(rootNode);

  const sceneObj: Record<string, unknown> = {nodes: [rootIdx]};
  if (opts.solar) sceneObj.extras = {xr: {solar: opts.solar}};
  return makeGlb(
    {
      scene: 0,
      scenes: [sceneObj],
      nodes,
      meshes,
      materials: [
        {name: 'Int_Wall_Drywall'},
        {name: 'Floor_Oak'},
        {name: 'Ceiling_Drywall'},
        {name: 'Door_Wood'},
        {name: 'Glazing_Clear', alphaMode: 'BLEND'},
      ],
      bufferViews,
      accessors,
    },
    chunks,
  );
}

console.log('=== Starting Architectural Skill & Pacific ADU Tests ===');

const root = findRepoRoot();
const skillDir = path.join(root, 'skills', 'three-live-architecture');
const aduDir = path.join(root, 'examples', 'architecture', 'pacific-adu');
const auditScript = path.join(skillDir, 'scripts', 'core', 'audit_glb.mjs');
const helpersPath = path.join(skillDir, 'scripts', 'core', 'cd_helpers.js');

// 1. Skill layout, line budget, hygiene & relative markdown links
const skillMd = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
const skillLines = skillMd.split('\n').length;
assert(skillLines <= 165, `SKILL.md should stay slim (<=165 lines, got ${skillLines})`);
assert(skillMd.startsWith('---\nname: three-live-architecture\n'), 'SKILL.md has valid frontmatter');
assert(!fs.existsSync(path.join(skillDir, 'templates')), 'retired templates/viewer.html must not exist');

// Generic repo-hygiene guard (never embed personal identifiers or private names).
const bannedRe = /three_live_cli|cd_verify\/|CD_TO_3D_METHODOLOGY|templates\/viewer\.html|\/usr\/local\/google\/home\/|\/Users\/[^/\s]+\/|corp\.google\.com|\bgoogle3\b|\bjetski\b|\bagentapi\b|\bcloudtop\b/i;
const filesToScan = [
  path.join(skillDir, 'SKILL.md'),
  path.join(skillDir, 'references', 'methodology.md'),
  path.join(skillDir, 'references', 'manifest.schema.json'),
  path.join(skillDir, 'references', 'custom-pbr.md'),
  path.join(skillDir, 'references', 'offline-cad-pipeline.md'),
  auditScript,
  helpersPath,
  path.join(skillDir, 'scripts', 'desktop', 'extract_pdf_vectors.py'),
  path.join(skillDir, 'scripts', 'desktop', 'render_ortho_elevations.py'),
  path.join(skillDir, 'scripts', 'desktop', 'overlay_on_sheet.py'),
  path.join(aduDir, 'README.md'),
  path.join(aduDir, 'cd_manifest.json'),
  path.join(aduDir, 'studio.json'),
  path.join(aduDir, 'pacific_adu.js'),
  path.join(aduDir, 'generate_sheets.mjs'),
  path.join(aduDir, 'sheets', 'manifest.json'),
  path.join(root, 'evals', 'fixtures', 'architecture', 'two_bed_ranch.json'),
  path.join(root, 'evals', 'fixtures', 'architecture', 'open_loft.json'),
  path.join(root, 'evals', 'prompts', 'architecture_n3.json'),
];
for (const fp of filesToScan) {
  const txt = fs.readFileSync(fp, 'utf8');
  const m = txt.match(bannedRe);
  assert(!m, `Disallowed token "${m?.[0]}" in ${path.relative(root, fp)}`);
}

for (const mdPath of filesToScan.filter((f) => f.endsWith('.md'))) {
  const txt = fs.readFileSync(mdPath, 'utf8');
  for (const m of txt.matchAll(/\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)/g)) {
    const target = m[1];
    if (/^https?:\/\//.test(target)) continue;
    const resolved = path.resolve(path.dirname(mdPath), target);
    assert(fs.existsSync(resolved), `Broken relative link "${target}" in ${path.relative(root, mdPath)}`);
  }
}
console.log('   [PASS] Skill layout, line budget, hygiene, and markdown links verified');

// 2. JSON validity & eval manifest dimension chains
const nodeRequire = createRequire(__filename);
// tslint:disable-next-line:no-any
const CDHelpers = nodeRequire(helpersPath) as any;

const manifestFiles = [
  path.join(skillDir, 'references', 'manifest.schema.json'),
  path.join(aduDir, 'cd_manifest.json'),
  path.join(root, 'evals', 'fixtures', 'architecture', 'two_bed_ranch.json'),
  path.join(root, 'evals', 'fixtures', 'architecture', 'open_loft.json'),
];
for (const mf of manifestFiles) {
  const data = JSON.parse(fs.readFileSync(mf, 'utf8'));
  assert(Array.isArray(data.levels) && data.levels.length > 0, `levels present in ${path.basename(mf)}`);
  for (const ch of data.dimensionChains || []) {
    CDHelpers.assertClosedChain(ch.name, ch.segments, ch.expectedM, 0.0064);
  }
}
const studioCfg = JSON.parse(fs.readFileSync(path.join(aduDir, 'studio.json'), 'utf8'));
assert(studioCfg.viewer?.solar?.latitude === 37.77, 'pacific-adu studio.json has synthetic latitude');
assert(studioCfg.viewer?.solar?.date === undefined, 'studio.json omits date');
assert(studioCfg.viewer?.solar?.timeOfDay === undefined, 'studio.json omits timeOfDay');
assert(studioCfg.viewer?.solar?.tzOffsetHours === undefined, 'studio.json omits tzOffsetHours');

const evalPrompts = JSON.parse(fs.readFileSync(path.join(root, 'evals', 'prompts', 'architecture_n3.json'), 'utf8'));
assert(evalPrompts.length === 3, 'architecture_n3.json has 3 archetypes');
for (const entry of evalPrompts) {
  assert(fs.existsSync(path.join(root, entry.manifest)), `Missing eval manifest ${entry.manifest}`);
  if (entry.fixture) assert(fs.existsSync(path.join(root, entry.fixture)), `Missing eval fixture ${entry.fixture}`);
  for (const sh of entry.sheets || []) {
    assert(fs.existsSync(path.join(root, sh)), `Missing eval sheet ${sh}`);
  }
}
console.log('   [PASS] Manifests, studio.json defaults, and architecture_n3.json verified');

// 3. cd_helpers.js unit tests
const chain = CDHelpers.assertClosedChain('test', [0.2, 4.93, 0.14, 3.33, 0.2], 8.80);
assert(Math.abs(chain.sum - 8.8) < 1e-9 && chain.offsets.length === 6, 'assertClosedChain offsets');
assertThrows(() => CDHelpers.assertClosedChain('bad', [1.0, 1.0], 2.02), /failed to close/, 'chain mismatch');
assertThrows(() => CDHelpers.assertClosedChain('neg', [1.0, -0.1], 0.9), /invalid/, 'chain negative');

const okP = CDHelpers.checkPocketCavity({
  name: 'D3', wallStart: [0.8, 0.2], wallEnd: [4.3, 0.2],
  slideToward: '+X', openingDistFromStart: 1.325, openingWidth: 0.85, wallThickness: 0.14,
});
assert(okP.ok && okP.slideSide === 'right', 'checkPocketCavity +X passes');
const okRev = CDHelpers.checkPocketCavity({
  name: 'D3_rev', wallStart: [4.3, 0.2], wallEnd: [0.8, 0.2],
  slideToward: '+X', openingDistFromStart: 1.325, openingWidth: 0.85, wallThickness: 0.14,
});
assert(okRev.ok && okRev.slideSide === 'left', 'checkPocketCavity reversed wall resolves left');
const nonStrict = CDHelpers.checkPocketCavity({
  name: 'short', wallStart: [0, 0], wallEnd: [1.5, 0],
  slideToward: '+X', openingDistFromStart: 0.5, openingWidth: 0.85, strict: false,
});
assert(!nonStrict.ok && nonStrict.issues.length === 1, 'checkPocketCavity non-strict reports issue');
assertThrows(() => CDHelpers.checkPocketCavity({
  name: 'short', wallStart: [0, 0], wallEnd: [1.5, 0],
  slideToward: '+X', openingDistFromStart: 0.5, openingWidth: 0.85,
}), /cavity error/, 'pocket shortfall throws');
assertThrows(() => CDHelpers.checkPocketCavity({
  name: 'overlap', wallStart: [0, 0], wallEnd: [4, 0],
  slideToward: '+X', openingDistFromStart: 1.0, openingWidth: 0.8,
  otherOpenings: [{name: 'W1', start: 2.1, width: 1.0}],
}), /overlaps/, 'pocket overlap throws');
assertThrows(() => CDHelpers.checkPocketCavity({
  name: 'thin', wallStart: [0, 0], wallEnd: [4, 0],
  slideToward: '+X', openingDistFromStart: 1.0, openingWidth: 0.8, wallThickness: 0.09,
}), /minimum/, 'thin pocket wall throws');
assertThrows(() => CDHelpers.checkPocketCavity({
  name: 'perp', wallStart: [0, 0], wallEnd: [4, 0],
  slideToward: '+Z', openingDistFromStart: 1.0, openingWidth: 0.8,
}), /not aligned/, 'perpendicular slideToward throws');
assertThrows(() => CDHelpers.checkPocketCavity({
  name: 'oob', wallStart: [0, 0], wallEnd: [2, 0],
  slideToward: '+X', openingDistFromStart: 1.5, openingWidth: 0.8,
}), /outside wall/, 'out-of-bounds opening throws');

const seated = CDHelpers.seatWallVertically('w1', 0, 2.9);
assert(Math.abs(seated.yBot + 0.003) < 1e-9 && Math.abs(seated.height - 2.906) < 1e-9, 'seatWallVertically');
assertThrows(() => CDHelpers.seatWallVertically('bad', 3.0, 2.9), /must exceed/, 'seatWallVertically inverted');
assertThrows(() => CDHelpers.seatWallVertically('neg', 0, 2.9, -0.01), /non-negative/, 'seatWallVertically negative embed');

const placed = CDHelpers.placeVerifiedFixtures([{tag: 'L1', sheetRef: 'A5', pos: [0, 2, 0]}], (fx: {tag: string}) => fx.tag);
assert(placed.length === 1 && placed[0] === 'L1', 'placeVerifiedFixtures valid');
assertThrows(() => CDHelpers.placeVerifiedFixtures([{tag: 'L1', pos: [0, 2, 0]}], () => null), /Uncited/, 'placeVerifiedFixtures missing sheetRef');
assertThrows(() => CDHelpers.placeVerifiedFixtures([{tag: '   ', sheetRef: 'A5', pos: [0, 2, 0]}], () => null), /Uncited/, 'placeVerifiedFixtures blank tag');
assertThrows(() => CDHelpers.placeVerifiedFixtures([{tag: 'L1', sheetRef: 'A5', pos: [NaN, 2, 0]}], () => null), /Uncited/, 'placeVerifiedFixtures NaN pos');
assertThrows(() => CDHelpers.checkPocketCavity(null), /options object/, 'checkPocketCavity null opts');
assertThrows(() => CDHelpers.checkPocketCavity({
  name: 'nan', wallStart: [0, NaN], wallEnd: [4, 0],
  slideToward: '+X', openingDistFromStart: 1, openingWidth: 0.8,
}), /Non-finite/, 'checkPocketCavity NaN wallStart');
assertThrows(() => CDHelpers.checkPocketCavity({
  name: 'bool', wallStart: [0, 0], wallEnd: [4, 0],
  slideToward: '+X', openingDistFromStart: 1, openingWidth: true,
}), /outside wall/, 'checkPocketCavity boolean width');
const ok3d = CDHelpers.checkPocketCavity({
  name: '3d', wallStart: [0, 1.5, 0], wallEnd: [0, 1.5, 4],
  slideToward: [0, 0, 1], openingDistFromStart: 1.0, openingWidth: 0.85, wallThickness: 0.14,
});
assert(ok3d.ok && ok3d.slideSide === 'right', 'checkPocketCavity supports 3D [x,y,z] wall endpoints');
assertThrows(() => CDHelpers.assertClosedChain('nanTol', [1], 999, NaN), /tolMeters/, 'assertClosedChain NaN tol');
assertThrows(() => CDHelpers.assertClosedChain('boolSeg', [{m: true}], 1), /invalid/, 'assertClosedChain boolean seg');
assertThrows(() => CDHelpers.checkPocketCavity({
  name: 'proto', wallStart: [0, 0], wallEnd: [4, 0],
  slideToward: 'constructor', openingDistFromStart: 1, openingWidth: 0.8,
}), /Invalid direction/, 'standalone checkPocketCavity rejects prototype key constructor');
assertThrows(() => CDHelpers.checkPocketCavity({
  name: 'badOther', wallStart: [0, 0], wallEnd: [4, 0],
  slideToward: '+X', openingDistFromStart: 1, openingWidth: 0.8, otherOpenings: {start: 2, width: 0.5},
}), /array/, 'standalone checkPocketCavity rejects non-array otherOpenings');
// Verify delegated branch matches native THREE.Architecture.checkPocketCavity error contracts.
let delegatedCalls = 0;
const prevThree = (globalThis as Record<string, unknown>).THREE;
(globalThis as Record<string, unknown>).THREE = {
  Architecture: {
    checkPocketCavity: (o: unknown) => {
      delegatedCalls++;
      return {ok: Boolean(o), slideSide: 'right', availM: 1, needM: 0.5, issues: []};
    },
  },
};
try {
  const delRes = CDHelpers.checkPocketCavity({
    name: 'del', wallStart: [0, 0], wallEnd: [4, 0],
    slideToward: '+X', openingDistFromStart: 1, openingWidth: 0.8,
  });
  assert(delegatedCalls === 1 && delRes.ok, 'CDHelpers.checkPocketCavity delegates to THREE.Architecture when loaded');
} finally {
  if (prevThree === undefined) delete (globalThis as Record<string, unknown>).THREE;
  else (globalThis as Record<string, unknown>).THREE = prevThree;
}
assertThrows(() => CDHelpers.checkPocketCavity({
  name: 'nanThk', wallStart: [0, 0], wallEnd: [4, 0],
  slideToward: '+X', openingDistFromStart: 1, openingWidth: 0.8, wallThickness: NaN,
}), /invalid wallThickness/, 'checkPocketCavity NaN thickness');
console.log('   [PASS] cd_helpers.js unit tests passed');

// 4. audit_glb.mjs SITE_SOLAR & pocket-door DOOR_MOTION tests
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-arch-skill-'));
try {
  const runAudit = (glbBuf: Buffer, extraArgs: string[], manifestObj?: object) => {
    const sub = fs.mkdtempSync(path.join(tmp, 'run-'));
    const glbPath = path.join(sub, 'm.glb');
    const outDir = path.join(sub, 'out');
    fs.writeFileSync(glbPath, glbBuf);
    const args = [auditScript, '--glb', glbPath, '--out', outDir, ...extraArgs];
    if (manifestObj) {
      const mPath = path.join(sub, 'manifest.json');
      fs.writeFileSync(mPath, JSON.stringify(manifestObj));
      args.push('--manifest', mPath);
    }
    const res = spawnSync(process.execPath, args, {encoding: 'utf8'});
    const report = fs.existsSync(path.join(outDir, 'audit_report.json'))
      ? JSON.parse(fs.readFileSync(path.join(outDir, 'audit_report.json'), 'utf8'))
      : null;
    return {status: res.status, stdout: res.stdout, stderr: res.stderr, report};
  };

  // Stock proud pocket door (900mm nominal, 896mm leaf, 1050mm outer casing, 788mm travel = 88% of leaf, 75% of casing)
  const stockGlb = makePocketDoorGlb({frameWidth: 1.05, leafWidth: 0.896, travel: 0.788});
  const stockRes = runAudit(stockGlb, ['--auto', '--levels', 'F1:0:2.9']);
  const stockDm = (stockRes.report?.findings || []).filter((f: {check: string}) => f.check === 'DOOR_MOTION');
  assert(stockDm.length === 1 && stockDm[0].status === 'PASS', `Stock proud pocket door must PASS: ${JSON.stringify(stockDm)}`);

  // Rotated 45-degree stock proud pocket door (tests tangent projection, not inflated AABB)
  const rotGlb = makePocketDoorGlb({frameWidth: 1.05, leafWidth: 0.896, travel: 0.788, rotY: Math.PI / 4});
  const rotRes = runAudit(rotGlb, ['--auto', '--levels', 'F1:0:2.9']);
  const rotDm = (rotRes.report?.findings || []).filter((f: {check: string}) => f.check === 'DOOR_MOTION');
  assert(rotDm.length === 1 && rotDm[0].status === 'PASS', `Rotated 45° pocket door must PASS: ${JSON.stringify(rotDm)}`);

  // Bi-parting pocket door (2 x 0.80m leaves, 1.75m casing, 0.70m travel each = 87.5%)
  const bpGlb = makePocketDoorGlb({frameWidth: 1.75, leafWidth: 0.80, travel: 0.70, biparting: true, includeLeftWall: true, includeRightWall: true});
  const bpRes = runAudit(bpGlb, ['--auto', '--levels', 'F1:0:2.9']);
  const bpDm = (bpRes.report?.findings || []).filter((f: {check: string}) => f.check === 'DOOR_MOTION');
  assert(bpDm.length === 2 && bpDm.every((f: {status: string}) => f.status === 'PASS'), `Bi-parting pocket door must PASS: ${JSON.stringify(bpDm)}`);

  // Jammed / short-travel pocket door (500mm / 896mm = 56% < 80%)
  const jamGlb = makePocketDoorGlb({frameWidth: 1.05, leafWidth: 0.896, travel: 0.50});
  const jamRes = runAudit(jamGlb, ['--auto', '--levels', 'F1:0:2.9']);
  const jamDm = (jamRes.report?.findings || []).filter((f: {check: string}) => f.check === 'DOOR_MOTION');
  assert(jamRes.status === 1 && jamDm.some((f: {status: string; detail: string}) => f.status === 'FAIL' && /short travel/.test(f.detail)),
    `Short-travel pocket door must FAIL: ${JSON.stringify(jamDm)}`);

  // Deep-nested leaf wrapper + split glass sibling leaf
  const wrapGlb = makePocketDoorGlb({frameWidth: 1.05, leafWidth: 0.896, travel: 0.788, wrapLeaf: true, splitGlassLeaf: true});
  const wrapRes = runAudit(wrapGlb, ['--auto', '--levels', 'F1:0:2.9']);
  const wrapDm = (wrapRes.report?.findings || []).filter((f: {check: string}) => f.check === 'DOOR_MOTION');
  assert(wrapDm.length === 1 && wrapDm[0].status === 'PASS', `Wrapped/split-glass pocket leaf must PASS: ${JSON.stringify(wrapDm)}`);

  // 2x-scaled door node (travel must scale to world units alongside leafWidth)
  const scaledGlb = makePocketDoorGlb({frameWidth: 0.525, leafWidth: 0.448, travel: 0.394, scale: [2, 1, 2]});
  const scaledRes = runAudit(scaledGlb, ['--auto', '--levels', 'F1:0:2.9']);
  const scaledDm = (scaledRes.report?.findings || []).filter((f: {check: string}) => f.check === 'DOOR_MOTION');
  assert(scaledDm.length === 1 && scaledDm[0].status === 'PASS', `2x-scaled pocket door must PASS: ${JSON.stringify(scaledDm)}`);

  // Bi-parting pocket door without *_leafN names (fallback divides widthEst by pocketLeafCount)
  const bpNoNameGlb = makePocketDoorGlb({frameWidth: 1.65, leafWidth: 0.80, travel: 0.72, biparting: true, omitLeafName: true, includeLeftWall: true, includeRightWall: true});
  const bpNoNameRes = runAudit(bpNoNameGlb, ['--auto', '--levels', 'F1:0:2.9']);
  const bpNoNameDm = (bpNoNameRes.report?.findings || []).filter((f: {check: string}) => f.check === 'DOOR_MOTION');
  assert(bpNoNameDm.length === 2 && bpNoNameDm.every((f: {status: string}) => f.status === 'PASS'),
    `Bi-parting fallback without leaf names must PASS: ${JSON.stringify(bpNoNameDm)}`);

  // Flipped pocket door sliding into open air
  const flipGlb = makePocketDoorGlb({frameWidth: 1.05, leafWidth: 0.896, travel: 0.788, includeRightWall: false, includeLeftWall: true});
  const flipRes = runAudit(flipGlb, ['--auto', '--levels', 'F1:0:2.9']);
  const flipDm = (flipRes.report?.findings || []).filter((f: {check: string}) => f.check === 'DOOR_MOTION');
  assert(flipRes.status === 1 && flipDm.some((f: {status: string; detail: string}) => f.status === 'FAIL' && /enclosed/.test(f.detail)),
    `Flipped pocket door must FAIL: ${JSON.stringify(flipDm)}`);

  // CLI argument validation (trailing value flag & unknown flag)
  const trailRes = runAudit(stockGlb, ['--auto', '--studio-config']);
  assert(trailRes.status === 2, `Trailing --studio-config must exit 2, got ${trailRes.status}`);
  const unkRes = runAudit(stockGlb, ['--auto', '--not-a-flag']);
  assert(unkRes.status === 2, `Unknown flag must exit 2, got ${unkRes.status}`);

  // SITE_SOLAR: studio.json, wrong yaw, missing explicit path (no silent fallback), GLB extras.xr.solar, HTML, empty string
  const baseManifest = {
    levels: [{id: 'F1', ffeY: 0, ceilingY: 2.9, planCutY: 1.2, rcpBandMinY: 2.2, rcpBandMaxY: 3.0, boundsXZ: [-6, 6, -6, 6], entrySeedsXZ: [[0, 1]]}],
    siteSolar: {latitudeDeg: 37.77, longitudeDeg: -122.42, northYawDeg: 0, northYawTolDeg: 2.0},
  };
  const emptyGlb = makeGlb({scene: 0, scenes: [{nodes: [], extras: {xr: {solar: {latitude: 37.77, longitude: -122.42, northYawDeg: 0}}}}], nodes: []}, []);
  const glbSolarRes = runAudit(emptyGlb, [], baseManifest);
  const glbSolarF = (glbSolarRes.report?.findings || []).filter((f: {check: string}) => f.check === 'SITE_SOLAR');
  assert(glbSolarF.length >= 4 && glbSolarF.every((f: {status: string}) => f.status === 'PASS'), `GLB extras.xr.solar must PASS: ${JSON.stringify(glbSolarF)}`);

  const missingExplicit = runAudit(emptyGlb, ['--studio-config', path.join(tmp, 'does_not_exist.json')], baseManifest);
  const missF = (missingExplicit.report?.findings || []).filter((f: {check: string}) => f.check === 'SITE_SOLAR');
  assert(missingExplicit.status === 1 && missF.some((f: {status: string}) => f.status === 'FAIL'), 'Missing explicit --studio-config must FAIL');

  const studioOkPath = path.join(tmp, 'studio_ok.json');
  fs.writeFileSync(studioOkPath, JSON.stringify({viewer: {solar: {latitude: 37.77, longitude: -122.42, northYawDeg: 1.5}}}));
  const studioOkRes = runAudit(emptyGlb, ['--studio-config', studioOkPath], baseManifest);
  assert(studioOkRes.status === 0, `studio.json within tol must PASS: ${studioOkRes.stdout}`);

  const studioEmptyPath = path.join(tmp, 'studio_empty.json');
  fs.writeFileSync(studioEmptyPath, JSON.stringify({viewer: {solar: {latitude: 37.77, longitude: -122.42, northYawDeg: ''}}}));
  const studioEmptyRes = runAudit(emptyGlb, ['--studio-config', studioEmptyPath], baseManifest);
  assert(studioEmptyRes.status === 1, 'Empty-string northYawDeg must FAIL (not coerce to 0)');

  const htmlPath = path.join(tmp, 'viewer.html');
  fs.writeFileSync(htmlPath, `<!-- <three-live north-yaw="90"></three-live> --><three-live north-yaw="359" solar-latitude="37.77" solar-longitude="-122.42" cutaway="OFF"></three-live><script>el.setAttribute('solar-tz', '-8')</script>`);
  const htmlRes = runAudit(emptyGlb, ['--viewer', htmlPath], {...baseManifest, siteSolar: {...baseManifest.siteSolar, requireCutawayOff: true}});
  assert(htmlRes.status === 0, `Standalone viewer HTML with wrap/comment/cutaway must PASS: ${htmlRes.stdout}`);

  const studioNullPath = path.join(tmp, 'studio_null.json');
  fs.writeFileSync(studioNullPath, 'null');
  assert(runAudit(emptyGlb, ['--studio-config', studioNullPath], baseManifest).status === 1, 'JSON null studio.json must FAIL');

  const studioStrNumPath = path.join(tmp, 'studio_str.json');
  fs.writeFileSync(studioStrNumPath, JSON.stringify({viewer: {solar: {latitude: '37.77', longitude: -122.42, northYawDeg: 0}}}));
  assert(runAudit(emptyGlb, ['--studio-config', studioStrNumPath], baseManifest).status === 1, 'Stringified numeric latitude in JSON must FAIL');

  const studioWrapPath = path.join(tmp, 'studio_wrap.json');
  fs.writeFileSync(studioWrapPath, JSON.stringify({viewer: {solar: {latitude: 37.77, longitude: -122.42, northYawDeg: -719}}}));
  assert(runAudit(emptyGlb, ['--studio-config', studioWrapPath], baseManifest).status === 0, 'Large negative yaw wrap (-719 vs 0 = 1°) must PASS');

  const htmlWsPath = path.join(tmp, 'viewer_ws.html');
  fs.writeFileSync(htmlWsPath, `<three-live data-north-yaw="0" north-yaw="   " solar-latitude="37.77" solar-longitude="-122.42" solar-tz="-8"></three-live>`);
  assert(runAudit(emptyGlb, ['--viewer', htmlWsPath], baseManifest).status === 1, 'Whitespace north-yaw and data-north-yaw must FAIL');

  const dirRes = runAudit(emptyGlb, ['--studio-config', tmp], baseManifest);
  assert(dirRes.status === 1, 'Directory passed to --studio-config must FAIL cleanly without EISDIR crash');

  const badJsonPath = path.join(tmp, 'bad.json');
  fs.writeFileSync(badJsonPath, '{not json');
  assert(runAudit(emptyGlb, ['--studio-config', badJsonPath], baseManifest).status === 1, 'Malformed studio.json must FAIL');

  const emptyTzPath = path.join(tmp, 'empty_tz.json');
  fs.writeFileSync(emptyTzPath, JSON.stringify({viewer: {solar: {latitude: 37.77, longitude: -122.42, northYawDeg: 0, tzOffsetHours: ''}}}));
  assert(runAudit(emptyGlb, ['--studio-config', emptyTzPath], baseManifest).status === 1, 'Explicit empty-string tzOffsetHours must FAIL');
  console.log('   [PASS] audit_glb.mjs DOOR_MOTION and SITE_SOLAR tests passed');

  // 4b. audit_glb.mjs WALL_PLACE warns on exterior walls sharing one material on both faces
  interface WallBoxSpec {
    cx: number; cy: number; cz: number; sx: number; sy: number; sz: number;
    matIdx?: number; scale?: [number, number, number]; invert?: boolean; name?: string;
  }
  const makeWallGlb = (boxes: WallBoxSpec[], materials?: object[]) => {
    const chunks: Buffer[] = [];
    const bufferViews: unknown[] = [];
    const accessors: unknown[] = [];
    const meshes: unknown[] = [];
    const nodes: unknown[] = [];
    let off = 0;
    boxes.forEach((spec, i) => {
      const b = boxMeshData(spec.cx, spec.cy, spec.cz, spec.sx, spec.sy, spec.sz);
      let idxBuf = b.idx;
      if (spec.invert) {
        const flipped = new Uint16Array(b.idx.byteLength / 2);
        const orig = new Uint16Array(b.idx.buffer, b.idx.byteOffset, flipped.length);
        for (let k = 0; k < orig.length; k += 3) {
          flipped[k] = orig[k]; flipped[k + 1] = orig[k + 2]; flipped[k + 2] = orig[k + 1];
        }
        idxBuf = Buffer.from(flipped.buffer, flipped.byteOffset, flipped.byteLength);
      }
      const vBv = bufferViews.length;
      bufferViews.push({buffer: 0, byteOffset: off, byteLength: b.verts.length});
      chunks.push(b.verts); off += b.verts.length;
      const iBv = bufferViews.length;
      bufferViews.push({buffer: 0, byteOffset: off, byteLength: idxBuf.length});
      chunks.push(idxBuf); off += idxBuf.length;
      const pad = (4 - (off % 4)) % 4;
      if (pad) { chunks.push(Buffer.alloc(pad)); off += pad; }
      const vAcc = accessors.length;
      accessors.push({bufferView: vBv, componentType: 5126, count: 8, type: 'VEC3', min: b.min, max: b.max});
      const iAcc = accessors.length;
      accessors.push({bufferView: iBv, componentType: 5123, count: 36, type: 'SCALAR'});
      const prim: Record<string, unknown> = {attributes: {POSITION: vAcc}, indices: iAcc};
      if (spec.matIdx !== undefined) prim.material = spec.matIdx;
      meshes.push({primitives: [prim]});
      const node: Record<string, unknown> = {name: spec.name || `Ext_Wall_${i}`, mesh: i};
      if (spec.scale) node.scale = spec.scale;
      nodes.push(node);
    });
    nodes.push({name: 'Floor 1', children: boxes.map((_, i) => i), extras: {layer: 'Floor 1'}});
    return makeGlb({
      scene: 0, scenes: [{nodes: [boxes.length]}], nodes, meshes,
      materials: materials || [{name: 'Ext_Stucco'}, {name: 'Int_Drywall'}],
      bufferViews, accessors,
    }, chunks);
  };
  const wallManifest = {
    levels: [{id: 'F1', ffeY: 0, ceilingY: 2.9, planCutY: 1.2, boundsXZ: [-4, 4, -2, 2]}],
    walls: [{id: 'W_EXT', level: 'F1', start: [-3, 0], end: [3, 0], thickness: 0.2, exterior: true}],
  };
  const wpOf = (r: {report?: {findings?: Array<{check: string; status: string; id?: string; detail?: string}>}}, st: string) =>
    (r.report?.findings || []).filter((f) => f.check === 'WALL_PLACE' && f.status === st);

  const sharedRes = runAudit(makeWallGlb([{cx: 0, cy: 1.45, cz: 0, sx: 6, sy: 2.9, sz: 0.2, matIdx: 0}]), [], wallManifest);
  const sharedWarns = wpOf(sharedRes, 'WARN');
  assert(sharedRes.status === 0 && wpOf(sharedRes, 'PASS').length === 1, 'Shared-material exterior wall must PASS placement');
  assert(sharedWarns.length === 1 && sharedWarns[0].id === 'W_EXT:material' && /Ext_Stucco/.test(sharedWarns[0].detail || ''),
    `Expected 1 WALL_PLACE WARN naming Ext_Stucco, got ${JSON.stringify(sharedWarns)}`);

  // Symmetric 100/100 and asymmetric 150/50 + 185/15 split wythes all PASS with 0 WARNs.
  for (const [label, boxes] of [
    ['100/100', [{cx: 0, cy: 1.45, cz: 0.05, sx: 6, sy: 2.9, sz: 0.1, matIdx: 0}, {cx: 0, cy: 1.45, cz: -0.05, sx: 6, sy: 2.9, sz: 0.1, matIdx: 1}]],
    ['150/50', [{cx: 0, cy: 1.45, cz: 0.025, sx: 6, sy: 2.9, sz: 0.15, matIdx: 0}, {cx: 0, cy: 1.45, cz: -0.075, sx: 6, sy: 2.9, sz: 0.05, matIdx: 1}]],
    ['185/15', [{cx: 0, cy: 1.45, cz: 0.0075, sx: 6, sy: 2.9, sz: 0.185, matIdx: 0}, {cx: 0, cy: 1.45, cz: -0.0925, sx: 6, sy: 2.9, sz: 0.015, matIdx: 1}]],
  ] as Array<[string, WallBoxSpec[]]>) {
    const r = runAudit(makeWallGlb(boxes), [], wallManifest);
    assert(r.status === 0 && wpOf(r, 'PASS').length === 1 && wpOf(r, 'WARN').length === 0,
      `Split ${label} exterior wall must PASS with 0 WARNs, got status=${r.status} findings=${JSON.stringify(r.report?.findings)}`);
  }

  // Negative-scale node, inverted-winding doubleSided, and omitted prim.material still WARN.
  const negRes = runAudit(makeWallGlb([{cx: 0, cy: 1.45, cz: 0, sx: 6, sy: 2.9, sz: 0.2, matIdx: 0, scale: [1, 1, -1]}]), [], wallManifest);
  assert(negRes.status === 0 && wpOf(negRes, 'WARN').length === 1, 'Negative-scale shared-material wall must WARN');

  const dsRes = runAudit(
    makeWallGlb([{cx: 0, cy: 1.45, cz: 0, sx: 6, sy: 2.9, sz: 0.2, matIdx: 0, invert: true}], [{name: 'Ext_DS', doubleSided: true}]),
    [], wallManifest,
  );
  assert(dsRes.status === 0 && wpOf(dsRes, 'WARN').length === 1, 'Inverted doubleSided shared-material wall must WARN');

  const undefMatRes = runAudit(makeWallGlb([{cx: 0, cy: 1.45, cz: 0, sx: 6, sy: 2.9, sz: 0.2}]), [], wallManifest);
  const undefWarns = wpOf(undefMatRes, 'WARN');
  assert(undefMatRes.status === 0 && undefWarns.length === 1 && /"default"/.test(undefWarns[0].detail || ''),
    `Omitted prim.material exterior wall must WARN with "default", got ${JSON.stringify(undefWarns)}`);

  // Nearby parallel panel 30mm inside must not override the interior drywall face material.
  const panelRes = runAudit(makeWallGlb([
    {cx: 0, cy: 1.45, cz: 0.05, sx: 6, sy: 2.9, sz: 0.1, matIdx: 0},
    {cx: 0, cy: 1.45, cz: -0.05, sx: 6, sy: 2.9, sz: 0.1, matIdx: 1},
    {cx: 0, cy: 1.45, cz: -0.14, sx: 6, sy: 2.9, sz: 0.02, matIdx: 0, name: 'Feature_Wainscot'},
  ]), [], wallManifest);
  assert(panelRes.status === 0 && wpOf(panelRes, 'WARN').length === 0,
    `Nearby parallel panel must not cause false-positive WARN, got ${JSON.stringify(wpOf(panelRes, 'WARN'))}`);

  const intManifest = {
    ...wallManifest,
    walls: [{id: 'W_INT', level: 'F1', start: [-3, 0], end: [3, 0], thickness: 0.2, exterior: false}],
  };
  const intRes = runAudit(makeWallGlb([{cx: 0, cy: 1.45, cz: 0, sx: 6, sy: 2.9, sz: 0.2, matIdx: 1}]), [], intManifest);
  assert(intRes.status === 0 && wpOf(intRes, 'WARN').length === 0,
    `Interior partition wall sharing one material must emit 0 WARNs, got ${JSON.stringify(wpOf(intRes, 'WARN'))}`);
  console.log('   [PASS] audit_glb.mjs exterior wall material-separation check passed');

  // 5. generate_sheets.mjs SVG determinism + committed PNG/PDF headers
  const gen = path.join(aduDir, 'generate_sheets.mjs');
  const d1 = path.join(tmp, 'svg1');
  const d2 = path.join(tmp, 'svg2');
  execFileSync(process.execPath, [gen, '--svg-only', '--out', d1]);
  execFileSync(process.execPath, [gen, '--svg-only', '--out', d2]);
  const svgs = fs.readdirSync(d1).sort();
  assert(svgs.length === 5, `Expected 5 generated SVGs, got ${svgs.length}`);
  for (const name of svgs) {
    assert(fs.readFileSync(path.join(d1, name), 'utf8') === fs.readFileSync(path.join(d2, name), 'utf8'),
      `Non-deterministic SVG output for ${name}`);
  }
  const sheetManifest = JSON.parse(fs.readFileSync(path.join(aduDir, 'sheets', 'manifest.json'), 'utf8'));
  assert(sheetManifest.sheets.length === 5, 'sheets/manifest.json lists 5 sheets');
  for (const s of sheetManifest.sheets) {
    const buf = fs.readFileSync(path.join(aduDir, 'sheets', s.file));
    assert(buf.subarray(0, 4).toString('hex') === '89504e47', `${s.file} has valid PNG header`);
  }
  const pdfBuf = fs.readFileSync(path.join(aduDir, 'sheets', sheetManifest.pdf));
  assert(pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-', 'combined drawings PDF has valid %PDF- header');
  const pdfText = pdfBuf.toString('latin1');
  for (const dm of pdfText.matchAll(/\/(?:CreationDate|ModDate)\s*\(D:(\d{14})/g)) {
    assert(dm[1] === '20260101000000', `PDF timestamp must be pinned for determinism, got ${dm[1]}`);
  }
  const aduSrc = fs.readFileSync(path.join(aduDir, 'pacific_adu.js'), 'utf8');
  assert(aduSrc.includes('eyePosition:') && !/name:\s*'Living & Kitchen',\s*position:/.test(aduSrc),
    'pacific_adu.js bookmarks must use eyePosition (not foot-height position)');
  console.log('   [PASS] generate_sheets.mjs determinism and PNG/PDF headers verified');

  // 6. JS syntax & Python desktop script py_compile
  for (const jsFile of [auditScript, helpersPath, gen, path.join(aduDir, 'pacific_adu.js')]) {
    execFileSync(process.execPath, ['--check', jsFile]);
  }
  const pyCheck = spawnSync('python3', ['--version'], {stdio: 'ignore'});
  if (pyCheck.status === 0) {
    const pyFiles = fs.readdirSync(path.join(skillDir, 'scripts', 'desktop'))
      .filter((f) => f.endsWith('.py'))
      .map((f) => path.join(skillDir, 'scripts', 'desktop', f));
    assert(pyFiles.length === 3, 'Expected 3 desktop python scripts');
    execFileSync('python3', ['-B', '-m', 'py_compile', ...pyFiles]);
  }
  console.log('   [PASS] JS syntax and Python desktop script compilation verified');
} finally {
  fs.rmSync(tmp, {recursive: true, force: true});
}

console.log('=== All Architectural Skill Tests Passed! ===');
