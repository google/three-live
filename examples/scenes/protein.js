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

// Synthetic 80-residue multi-domain folded protein complex (4 alpha helices,
// 3 antiparallel beta-sheet strands, smooth connecting loops) with a bound
// 23-atom heterocyclic small-molecule ligand (LIG 201), 6 pocket side-chain
// sticks, glowing hydrogen-bond contacts, and a translucent pocket envelope.
// Coordinates are authored in Angstroms and scaled to scene meters (1 A = 0.115 m)
// so the complex spans ~3.3 m centered cleanly at the origin.

const ANGSTROM = 0.115;
const DEG = Math.PI / 180;

// --- Compact 3D vector helpers ---
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const dist = (a, b) => len(sub(a, b));
const lerp3 = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const toScene = (p) => [p[0] * ANGSTROM, p[1] * ANGSTROM, p[2] * ANGSTROM];

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function hexLinear(hex) {
  return [
    srgbToLinear(((hex >> 16) & 255) / 255),
    srgbToLinear(((hex >> 8) & 255) / 255),
    srgbToLinear((hex & 255) / 255),
  ];
}

// --- Secondary-structure geometry builders (Angstroms) ---
// Ideal right-handed alpha helix: 2.3 A radius, ~1.5 A rise/res, 100 deg/res.
function buildHelix(start, end, nRes, phaseDeg, radius = 2.3) {
  const axis = norm(sub(end, start));
  const ref = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = norm(cross(axis, ref));
  const v = norm(cross(axis, u));
  const pts = [];
  const nrms = [];
  for (let i = 0; i < nRes; i++) {
    const t = nRes > 1 ? i / (nRes - 1) : 0;
    const center = lerp3(start, end, t);
    const ang = (phaseDeg + i * 100) * DEG;
    const radial = add(mul(u, Math.cos(ang)), mul(v, Math.sin(ang)));
    pts.push(add(center, mul(radial, radius)));
    nrms.push(radial);
  }
  return { pts, nrms, axis };
}

// Ideal pleated beta strand with subtle concave barrel bow and face normal.
function buildStrand(start, end, nRes, faceDir, pleatAmp = 0.42) {
  const axis = norm(sub(end, start));
  const f = norm(sub(faceDir, mul(axis, dot(faceDir, axis))));
  const pts = [];
  const nrms = [];
  for (let i = 0; i < nRes; i++) {
    const t = nRes > 1 ? i / (nRes - 1) : 0;
    const center = lerp3(start, end, t);
    const pleat = (i % 2 === 0 ? 1 : -1) * pleatAmp;
    const bow = Math.sin(t * Math.PI) * -0.55;
    pts.push(add(center, mul(f, pleat + bow)));
    nrms.push(f);
  }
  return { pts, nrms, axis };
}

// Arc-length uniform cubic Hermite connecting loop with gentle outward arch.
function buildLoop(p0, t0, p1, t1, targetStep, bulge, tScale) {
  const d = dist(p0, p1) * tScale;
  const m0 = mul(norm(t0), d);
  const m1 = mul(norm(t1), d);
  const samples = [];
  const arc = [0];
  const S = 24;
  for (let i = 0; i <= S; i++) {
    const t = i / S;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const p = [
      h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0],
      h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1],
      h00 * p0[2] + h10 * m0[2] + h01 * p1[2] + h11 * m1[2],
    ];
    const q = add(p, mul(bulge, Math.sin(t * Math.PI)));
    if (i > 0) arc.push(arc[i - 1] + dist(samples[i - 1], q));
    samples.push(q);
  }
  const total = arc[S];
  const nInterior = Math.max(2, Math.round(total / targetStep) - 1);
  const pts = [];
  for (let k = 1; k <= nInterior; k++) {
    const tgt = (k / (nInterior + 1)) * total;
    let j = 1;
    while (j < S && arc[j] < tgt) j++;
    const f = (tgt - arc[j - 1]) / Math.max(1e-6, arc[j] - arc[j - 1]);
    pts.push(lerp3(samples[j - 1], samples[j], f));
  }
  return pts;
}

// --- Folded chain A (80 residues): a1 - b1 - b2 - b3 - a2 - a3 - a4 ---
// Arranged around an open-front central binding pocket facing +Z.
const h1 = buildHelix([-11.6, -7.8, 0.2], [-10.8, 7.2, -3.2], 11, 35);
const b1 = buildStrand([-5.6, 8.8, -6.4], [-5.4, -9.2, -6.6], 7, [0.24, 0.0, 0.97], 0.42);
const b2 = buildStrand([0.0, -9.4, -8.6], [0.0, 8.6, -8.6], 7, [0.0, 0.0, 1.0], 0.42);
const b3 = buildStrand([5.6, 8.4, -6.2], [5.4, -9.2, -6.4], 7, [-0.24, 0.0, 0.97], 0.42);
const h2 = buildHelix([11.4, -7.6, -1.8], [11.6, 7.4, 2.8], 11, 150);
const h3 = buildHelix([6.2, 12.2, 4.2], [-6.2, 12.4, 6.2], 10, 45);
const h4 = buildHelix([-10.2, 6.6, 10.6], [-8.8, -7.8, 9.8], 11, 220);

const nTail1 = sub(h1.pts[0], mul(norm(add(h1.axis, [0.2, 0.4, -0.3])), 3.5));
const nTail0 = sub(nTail1, mul(norm([0.3, 0.85, -0.4]), 3.5));
const cTail0 = add(h4.pts[h4.pts.length - 1], mul(norm(add(h4.axis, [0.35, -0.4, 0.2])), 3.5));
const cTail1 = add(cTail0, mul(norm([0.65, -0.65, 0.35]), 3.5));

const ca = [];
const kinds = [];
const normals = [];
const spans = [];
const spanByLabel = {};

function pushSegment(kind, pts, nrms, label) {
  const from = ca.length;
  for (let i = 0; i < pts.length; i++) {
    ca.push(pts[i]);
    kinds.push(kind);
    normals.push(nrms ? nrms[i] : null);
  }
  const spec = { from, to: ca.length - 1, kind };
  spans.push(spec);
  spanByLabel[label] = spec;
}

pushSegment('coil', [nTail0, nTail1], null, 'N');
pushSegment('helix', h1.pts, h1.nrms, 'a1');
pushSegment(
  'coil',
  buildLoop(h1.pts[h1.pts.length - 1], h1.axis, b1.pts[0], b1.axis, 3.4, [-0.8, 1.5, -1.0], 0.9),
  null,
  'L1',
);
pushSegment('sheet', b1.pts, b1.nrms, 'b1');
pushSegment(
  'coil',
  buildLoop(b1.pts[b1.pts.length - 1], b1.axis, b2.pts[0], b2.axis, 3.3, [-0.1, -2.6, -0.6], 1.05),
  null,
  'T1',
);
pushSegment('sheet', b2.pts, b2.nrms, 'b2');
pushSegment(
  'coil',
  buildLoop(b2.pts[b2.pts.length - 1], b2.axis, b3.pts[0], b3.axis, 3.3, [0.1, 2.6, -0.6], 1.05),
  null,
  'T2',
);
pushSegment('sheet', b3.pts, b3.nrms, 'b3');
pushSegment(
  'coil',
  buildLoop(b3.pts[b3.pts.length - 1], b3.axis, h2.pts[0], h2.axis, 3.4, [1.0, -1.6, -0.9], 0.9),
  null,
  'L2',
);
pushSegment('helix', h2.pts, h2.nrms, 'a2');
pushSegment(
  'coil',
  buildLoop(h2.pts[h2.pts.length - 1], h2.axis, h3.pts[0], h3.axis, 3.4, [1.0, 1.0, 0.8], 0.85),
  null,
  'L3',
);
pushSegment('helix', h3.pts, h3.nrms, 'a3');
pushSegment(
  'coil',
  buildLoop(h3.pts[h3.pts.length - 1], h3.axis, h4.pts[0], h4.axis, 3.4, [-1.0, 0.9, 1.0], 0.85),
  null,
  'L4',
);
pushSegment('helix', h4.pts, h4.nrms, 'a4');
pushSegment('coil', [cTail0, cTail1], null, 'C');

// Center backbone bounding box at [0, 0, 0] (Angstroms).
const minB = [Infinity, Infinity, Infinity];
const maxB = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < ca.length; i++) {
  for (let c = 0; c < 3; c++) {
    if (ca[i][c] < minB[c]) minB[c] = ca[i][c];
    if (ca[i][c] > maxB[c]) maxB[c] = ca[i][c];
  }
}
const centerA = [
  (minB[0] + maxB[0]) * 0.5,
  (minB[1] + maxB[1]) * 0.5,
  (minB[2] + maxB[2]) * 0.5,
];
for (let i = 0; i < ca.length; i++) ca[i] = sub(ca[i], centerA);

// --- Layer 1: Cartoon Ribbon ---
// Deeply saturated jewel-toned helices, vivid amber/crimson sheets, cool silver coils
// (kept slightly below peak value so ACES tone mapping preserves saturation).
const COL_HELIX_A = hexLinear(0x0077ff); // vivid sapphire blue
const COL_HELIX_B = hexLinear(0x00a88f); // rich emerald-teal
const COL_SHEET_A = hexLinear(0xf59e0b); // rich amber-gold
const COL_SHEET_B = hexLinear(0xe11d48); // vivid crimson-rose
const COL_COIL = hexLinear(0x94a3b8);    // crisp cool silver-slate

const resColor = kinds.map((k, i) => {
  if (k === 'helix') {
    const t = i >= spanByLabel.a4.from ? 0.85 : i >= spanByLabel.a3.from ? 0.15 : i >= spanByLabel.a2.from ? 0.35 : 0.72;
    return lerp3(COL_HELIX_A, COL_HELIX_B, t);
  }
  if (k === 'sheet') {
    const t = i >= spanByLabel.b3.from ? 0.9 : i >= spanByLabel.b2.from ? 0.48 : 0.08;
    return lerp3(COL_SHEET_A, COL_SHEET_B, t);
  }
  return COL_COIL;
});

// Pre-scale points to scene units so ribbon widths sit in natural meters.
const ribbonGeom = new THREE.Science.RibbonGeometry({
  points: ca.map(toScene),
  spans,
  normals,
  faceCenter: toScene([0.3, -0.3, -0.2]),
  coilRadius: 0.044,
  helixWidth: 0.24,
  helixThickness: 0.056,
  sheetWidth: 0.27,
  sheetThickness: 0.046,
  arrowHeadWidth: 0.44,
  arrowHeadFraction: 0.26,
  subdivisions: 5,
  profileSegments: 12,
  colorScheme: 'secondary',
  scale: 1,
});

// Remap RibbonGeometry vertex colors smoothly along chain parameter uv.x (linear RGB).
const colAttr = ribbonGeom.getAttribute('color');
const uvAttr = ribbonGeom.getAttribute('uv');
if (colAttr && uvAttr) {
  const cArr = colAttr.array;
  const uArr = uvAttr.array;
  const nLast = resColor.length - 1;
  const count = colAttr.count;
  for (let i = 0; i < count; i++) {
    const rawU = uArr[i * 2];
    const u = rawU < 0 ? 0 : rawU > 1 ? 1 : rawU;
    const fIdx = u * nLast;
    const i0 = fIdx | 0;
    const i1 = i0 < nLast ? i0 + 1 : nLast;
    const f = fIdx - i0;
    const w = f * f * (3 - 2 * f);
    const a = resColor[i0];
    const b = resColor[i1];
    const o = i * 3;
    cArr[o] = a[0] + (b[0] - a[0]) * w;
    cArr[o + 1] = a[1] + (b[1] - a[1]) * w;
    cArr[o + 2] = a[2] + (b[2] - a[2]) * w;
  }
  colAttr.needsUpdate = true;
}

const ribbonMat = new THREE.MeshPhysicalMaterial({
  name: 'CartoonRibbonMat',
  color: 0xffffff,
  vertexColors: true,
  roughness: 0.34,
  metalness: 0.04,
  clearcoat: 0.28,
  clearcoatRoughness: 0.24,
});
const ribbon = new THREE.Mesh(ribbonGeom, ribbonMat);
ribbon.name = 'ProteinRibbon';
ribbon.castShadow = true;
ribbon.receiveShadow = true;
ribbon.userData = {
  layer: 'Cartoon Ribbon',
  representation: 'cartoon',
  chain: 'A',
  structureId: 'SYNTHETIC-80',
  residues: ca.map((_, i) => ({ chain: 'A', resSeq: i + 1, ss: kinds[i] })),
};
scene.add(ribbon);

// --- Layer 2: Bound Small-Molecule Ligand (23 atoms, LIG 201) & H-Bonds ---
// Synthetic fluorinated quinazoline-amide heterocycle authored in Angstroms.
const rRing = 1.40;
const rDx = rRing * Math.cos(30 * DEG);
const rDy = rRing * 0.5;
const rawLig = [
  ['C1',  'C', [-2 * rDx,  rDy, 0.0]],
  ['C2',  'C', [-2 * rDx, -rDy, 0.0]],
  ['C3',  'C', [-rDx, -rRing, 0.0]],
  ['C4',  'C', [-rDx,  rRing, 0.0]],
  ['C5',  'C', [0.0,  rDy, 0.0]],
  ['C6',  'C', [0.0, -rDy, 0.0]],
  ['N1',  'N', [rDx, -rRing, 0.0]],
  ['C7',  'C', [2 * rDx, -rDy, 0.0]],
  ['N2',  'N', [2 * rDx,  rDy, 0.0]],
  ['C8',  'C', [rDx,  rRing, 0.0]],
  ['F1',  'F', [-2 * rDx - 1.17, rDy + 0.67, 0.0]],
  ['O1',  'O', [-2 * rDx - 1.19, -rDy - 0.68, 0.0]],
  ['HO1', 'H', [-2 * rDx - 1.19, -rDy - 1.65, 0.18]],
  ['H3',  'H', [-rDx, -rRing - 1.08, 0.0]],
  ['H4',  'H', [-rDx,  rRing + 1.08, 0.0]],
  ['H7',  'H', [2 * rDx + 0.94, -rDy - 0.54, 0.0]],
  ['N3',  'N', [rDx, rRing + 1.38, 0.0]],
  ['HN3', 'H', [rDx - 0.86, rRing + 1.88, 0.22]],
  ['C9',  'C', [rDx + 1.14, rRing + 2.08, 0.34]],
  ['O2',  'O', [rDx + 1.22, rRing + 3.24, 0.78]],
  ['C10', 'C', [rDx + 2.34, rRing + 1.26, 0.14]],
  ['O3',  'O', [rDx + 3.44, rRing + 1.92, 0.68]],
  ['HO3', 'H', [rDx + 4.18, rRing + 1.32, 0.78]],
];
const ligBonds = [
  [0, 1, 2], [1, 2, 1], [2, 3, 2], [3, 4, 1], [4, 5, 2], [5, 0, 1],
  [4, 9, 1], [9, 8, 2], [8, 7, 1], [7, 6, 2], [6, 5, 1],
  [0, 10, 1], [1, 11, 1], [11, 12, 1],
  [2, 13, 1], [3, 14, 1], [7, 15, 1],
  [9, 16, 1], [16, 17, 1], [16, 18, 1], [18, 19, 2], [18, 20, 1], [20, 21, 1], [21, 22, 1],
];

function rotXYZ(p, rx, ry, rz) {
  let x = p[0];
  let y = p[1];
  let z = p[2];
  let c = Math.cos(rx);
  let s = Math.sin(rx);
  let ny = y * c - z * s;
  let nz = y * s + z * c;
  y = ny;
  z = nz;
  c = Math.cos(ry);
  s = Math.sin(ry);
  let nx = x * c + z * s;
  nz = -x * s + z * c;
  x = nx;
  z = nz;
  c = Math.cos(rz);
  s = Math.sin(rz);
  nx = x * c - y * s;
  ny = x * s + y * c;
  return [nx, ny, z];
}

let ligCentroid = [0, 0, 0];
for (let i = 0; i < rawLig.length; i++) ligCentroid = add(ligCentroid, rawLig[i][2]);
ligCentroid = mul(ligCentroid, 1 / rawLig.length);

const LIG_ORIGIN_A = [0.35, -0.4, -0.45];
const LIG_ROT = [20 * DEG, -18 * DEG, 10 * DEG];
const ligLocalAtoms = [];
const ligWorldByName = {};

for (let i = 0; i < rawLig.length; i++) {
  const [atomName, element, rawPos] = rawLig[i];
  const localPos = rotXYZ(sub(rawPos, ligCentroid), LIG_ROT[0], LIG_ROT[1], LIG_ROT[2]);
  const worldPos = add(localPos, LIG_ORIGIN_A);
  ligWorldByName[atomName] = worldPos;
  ligLocalAtoms.push({
    id: `A:LIG201:${atomName}`,
    atomName,
    element,
    chain: 'A',
    resSeq: 201,
    resName: 'LIG',
    recordType: 'HETATM',
    position: localPos,
  });
}

// Convert MoleculeGeometry sRGB CPK vertex colors to linear RGB for vivid,
// renderer-consistent colors (and lift dark carbon slightly for dark studios).
function linearizeCpkColors(geom, carbonLift) {
  const attr = geom.getAttribute('color');
  if (!attr) return;
  const arr = attr.array;
  for (let i = 0; i < arr.length; i += 3) {
    let r = arr[i];
    let g = arr[i + 1];
    let b = arr[i + 2];
    if (carbonLift > 0 && r < 0.25 && g < 0.3 && b < 0.38) {
      r = Math.min(1, r + carbonLift);
      g = Math.min(1, g + carbonLift);
      b = Math.min(1, b + carbonLift);
    }
    arr[i] = srgbToLinear(r);
    arr[i + 1] = srgbToLinear(g);
    arr[i + 2] = srgbToLinear(b);
  }
  attr.needsUpdate = true;
}

const ligMat = new THREE.MeshPhysicalMaterial({
  name: 'LigandCPKMat',
  color: 0xffffff,
  vertexColors: true,
  roughness: 0.16,
  metalness: 0.12,
  clearcoat: 0.82,
  clearcoatRoughness: 0.1,
});

const ligandPivot = new THREE.Group();
ligandPivot.name = 'LigandPivot';
const LIG_ORIGIN_M = toScene(LIG_ORIGIN_A);
ligandPivot.position.set(LIG_ORIGIN_M[0], LIG_ORIGIN_M[1], LIG_ORIGIN_M[2]);
ligandPivot.userData = { layer: 'Ligand & Contacts' };
scene.add(ligandPivot);

const ligandGeom = new THREE.Science.MoleculeGeometry({
  style: 'ball-and-stick',
  atoms: ligLocalAtoms,
  bonds: ligBonds,
  scale: ANGSTROM,
  atomScale: 0.58,
  bondRadius: 0.145 * ANGSTROM,
  sphereSegments: 14,
  vertexColors: true,
});
linearizeCpkColors(ligandGeom, 0.2);

const ligand = new THREE.Mesh(ligandGeom, ligMat);
ligand.name = 'BoundLigand';
ligand.castShadow = true;
ligand.userData = {
  layer: 'Ligand & Contacts',
  recordType: 'HETATM',
  resName: 'LIG',
  resSeq: 201,
  chain: 'A',
  atoms: ligLocalAtoms.map((a, i) => ({ serial: 2001 + i, atomName: a.atomName, element: a.element })),
  interactivity: {
    onSelect: [
      { action: 'toggleTransform', property: 'scale', from: [1, 1, 1], to: [1.18, 1.18, 1.18], duration: 0.32 },
    ],
  },
};
ligandPivot.add(ligand);

// --- Layer 3: Binding Pocket Side-Chain Sticks & Translucent Envelope ---
const contactSpecs = [
  { seg: 'a1', lig: 'O1', resName: 'ASP', tipEl: 'O', branchEl: 'O', hbDist: 2.84 },
  { seg: 'b1', lig: 'F1', resName: 'ASN', tipEl: 'N', branchEl: 'O', hbDist: 2.94 },
  { seg: 'b2', lig: 'N1', resName: 'LYS', tipEl: 'N', branchEl: null, hbDist: 2.82 },
  { seg: 'b3', lig: 'N2', resName: 'GLN', tipEl: 'N', branchEl: 'O', hbDist: 2.88 },
  { seg: 'a2', lig: 'O3', resName: 'THR', tipEl: 'O', branchEl: 'C', hbDist: 2.80 },
  { seg: 'a3', lig: 'O2', resName: 'ASP', tipEl: 'O', branchEl: 'O', hbDist: 2.88 },
];

const scAtoms = [];
const scBonds = [];
const hBondSegments = [];
const pocketResidues = [];

for (let sIdx = 0; sIdx < contactSpecs.length; sIdx++) {
  const spec = contactSpecs[sIdx];
  const sp = spanByLabel[spec.seg];
  const ligPt = ligWorldByName[spec.lig];
  let bestI = sp.from;
  let bestD = Infinity;
  for (let i = sp.from; i <= sp.to; i++) {
    const d = dist(ca[i], ligPt);
    if (d < bestD) {
      bestD = d;
      bestI = i;
    }
  }
  const anchor = ca[bestI];
  const dir = norm(sub(ligPt, anchor));
  const chainSpan = Math.max(2.6, bestD - spec.hbDist);
  const tipPos = add(anchor, mul(dir, chainSpan));
  const nSteps = Math.max(2, Math.min(5, Math.round(chainSpan / 1.48)));

  const ref = Math.abs(dir[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
  const perpU = norm(cross(dir, ref));
  const perpV = norm(cross(dir, perpU));

  let prevIdx = -1;
  let penultIdx = -1;
  let penultPos = anchor;
  for (let k = 0; k <= nSteps; k++) {
    const t = k / nSteps;
    const base = lerp3(anchor, tipPos, t);
    const zig = k > 0 && k < nSteps ? (k % 2 === 0 ? 1 : -1) * 0.44 : 0;
    const pos = add(base, mul(perpU, zig));
    const el = k === nSteps ? spec.tipEl : 'C';
    const idx = scAtoms.length;
    scAtoms.push({
      element: el,
      chain: 'A',
      resSeq: bestI + 1,
      resName: spec.resName,
      atomName: k === 0 ? 'CA' : `S${k}`,
      position: pos,
    });
    if (prevIdx >= 0) scBonds.push([prevIdx, idx, 1]);
    if (k === nSteps - 1) {
      penultIdx = idx;
      penultPos = pos;
    }
    prevIdx = idx;
  }

  // Optional sp2/sp3 terminal side-chain branch (e.g. ASP/ASN/GLN/THR).
  if (spec.branchEl && penultIdx >= 0) {
    const bDir = norm(add(mul(dir, 0.55), mul(perpV, sIdx % 2 === 0 ? 0.84 : -0.84)));
    const bLen = spec.branchEl === 'C' ? 1.50 : 1.26;
    const bIdx = scAtoms.length;
    scAtoms.push({
      element: spec.branchEl,
      chain: 'A',
      resSeq: bestI + 1,
      resName: spec.resName,
      atomName: 'SB',
      position: add(penultPos, mul(bDir, bLen)),
    });
    scBonds.push([penultIdx, bIdx, spec.branchEl === 'O' ? 2 : 1]);
  }

  hBondSegments.push([toScene(tipPos), toScene(ligPt)]);
  pocketResidues.push({ resName: spec.resName, resSeq: bestI + 1, ligandAtom: spec.lig, distanceA: spec.hbDist });
}

const sideChainMat = new THREE.MeshStandardMaterial({
  name: 'PocketSideChainMat',
  color: 0xffffff,
  vertexColors: true,
  roughness: 0.34,
  metalness: 0.14,
});
const sideChainsGeom = new THREE.Science.MoleculeGeometry({
  style: 'licorice',
  atoms: scAtoms,
  bonds: scBonds,
  scale: ANGSTROM,
  bondRadius: 0.16 * ANGSTROM,
  sphereSegments: 10,
  vertexColors: true,
});
linearizeCpkColors(sideChainsGeom, 0.28);

const sideChains = new THREE.Mesh(sideChainsGeom, sideChainMat);
sideChains.name = 'PocketSideChains';
sideChains.castShadow = true;
sideChains.userData = {
  layer: 'Binding Pocket',
  representation: 'licorice',
  chain: 'A',
  contacts: pocketResidues,
};
scene.add(sideChains);

// Glowing dashed hydrogen-bond / polar-contact indicators (Ligand & Contacts layer).
const hBondMat = new THREE.MeshStandardMaterial({
  name: 'HydrogenBondMat',
  color: 0xfef08a,
  emissive: 0xfacc15,
  emissiveIntensity: 1.45,
  roughness: 0.25,
  metalness: 0.08,
});
const hBonds = new THREE.Mesh(
  new THREE.Science.DashedLineGeometry({
    segments: hBondSegments,
    dashLength: 0.048,
    gapLength: 0.032,
    radius: 0.016,
    radialSegments: 8,
    capStyle: 'capsule',
  }),
  hBondMat,
);
hBonds.name = 'HydrogenBonds';
hBonds.userData = {
  layer: 'Ligand & Contacts',
  interaction: 'hydrogen-bond',
  contacts: pocketResidues,
};
scene.add(hBonds);

// Subtle translucent binding-pocket halo / shell.
const pocketMat = new THREE.MeshPhysicalMaterial({
  name: 'PocketEnvelopeMat',
  color: 0x38bdf8,
  emissive: 0x0ea5e9,
  emissiveIntensity: 0.2,
  transparent: true,
  opacity: 0.1,
  roughness: 0.18,
  metalness: 0.04,
  depthWrite: false,
});
const pocketEnvelope = new THREE.Mesh(new THREE.SphereGeometry(0.68, 32, 24), pocketMat);
pocketEnvelope.name = 'PocketEnvelope';
pocketEnvelope.position.set(LIG_ORIGIN_M[0], LIG_ORIGIN_M[1] + 0.04, LIG_ORIGIN_M[2] + 0.02);
pocketEnvelope.scale.set(1.22, 0.96, 0.94);
pocketEnvelope.userData = { layer: 'Binding Pocket', role: 'pocket-envelope' };
scene.add(pocketEnvelope);

// --- Layer 4: Backbone Trace (toggleable licorice C-alpha trace, hidden by default) ---
const caBonds = [];
for (let i = 0; i + 1 < ca.length; i++) caBonds.push([i, i + 1, 1]);
const traceMat = new THREE.MeshStandardMaterial({
  name: 'BackboneTraceMat',
  color: 0xcbd5e1,
  roughness: 0.42,
  metalness: 0.15,
});
const trace = THREE.Science.createMoleculeGroup(
  {
    name: 'CalphaTrace',
    layer: 'Backbone Trace',
    style: 'licorice',
    atoms: ca.map((p) => ({ element: 'C', position: p })),
    bonds: caBonds,
    scale: ANGSTROM,
    bondRadius: 0.16 * ANGSTROM,
    sphereSegments: 8,
    cylinderSegments: 8,
    vertexColors: false,
  },
  { atom: traceMat, bond: traceMat },
);
trace.visible = false;
Object.assign(trace.userData, { layer: 'Backbone Trace', representation: 'calpha', chain: 'A' });
scene.add(trace);

// --- Studio Three-Point + Pocket Accent Lighting ---
// Omit `mood: 'night'` below so neutral studio IBL and these three-point studio
// lights stay active (daylight/night moods mute untagged directional lights and
// drop ambient IBL to near-black).
const keyLight = new THREE.DirectionalLight(0xf8fafc, 1.85);
keyLight.name = 'KeyLight';
keyLight.position.set(3.6, 4.6, 4.8);
keyLight.castShadow = true;
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.0);
rimLight.name = 'RimLight';
rimLight.position.set(-4.2, 2.6, -3.8);
scene.add(rimLight);

const fillLight = new THREE.DirectionalLight(0xfdba74, 0.65);
fillLight.name = 'FillLight';
fillLight.position.set(3.0, -3.2, -2.4);
scene.add(fillLight);

const pocketLight = new THREE.PointLight(0x7dd3fc, 0.9, 3.4);
pocketLight.name = 'PocketLight';
pocketLight.position.set(LIG_ORIGIN_M[0], LIG_ORIGIN_M[1] + 0.1, LIG_ORIGIN_M[2] + 0.45);
scene.add(pocketLight);

// --- Subtle Breathing Animation ---
scene.userData.animate = (t) => {
  const w = (t / 4.0) * Math.PI * 2;
  const s = 1.0 + 0.025 * Math.sin(w);
  pocketEnvelope.scale.set(1.22 * s, 0.96 * s, 0.94 * s);
  ligandPivot.position.set(
    LIG_ORIGIN_M[0],
    LIG_ORIGIN_M[1] + 0.008 * Math.sin(w),
    LIG_ORIGIN_M[2],
  );
};
scene.userData.animationDuration = 4.0;
scene.userData.animationFps = 12;

// --- Embedded Studio Metadata & Curated Camera Bookmarks ---
scene.userData.threeLive = {
  title: 'Protein Complex',
  subtitle: 'Ribbon & Bound Ligand',
  cameraOptions: {
    cameraOrbit: '22deg 76deg 7.2m',
    cameraTarget: '0m 0m 0m',
    fieldOfView: '36deg',
    minFieldOfView: '12deg',
    maxFieldOfView: '60deg',
    autoRotate: true,
    rotationPerSecond: '10deg',
  },
  viewer: {
    autoplay: true,
    toneMapping: 'aces',
    exposure: 'auto',
    iblNeutrality: 0.78,
    shadowMaps: 'auto',
    shadowIntensity: 0.65,
    ambientOcclusion: 'gtao',
    ambientOcclusionIntensity: 0.55,
    bloom: 0.14,
    bloomThreshold: 0.9,
  },
};

scene.userData.bookmarks = [
  {
    name: 'Overview',
    eyePosition: [2.45, 1.55, 6.4],
    target: [0.0, 0.0, 0.0],
  },
  {
    name: 'Binding Pocket',
    eyePosition: [0.35, 0.26, 1.9],
    target: [LIG_ORIGIN_M[0], LIG_ORIGIN_M[1], LIG_ORIGIN_M[2]],
  },
  {
    name: 'Helix Bundle',
    eyePosition: [-5.2, 2.1, 3.0],
    target: [-0.3, 0.05, 0.05],
  },
];
