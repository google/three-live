// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture S1 (Protein Backbone + HETATM Ligand): SYNTHETIC 22-residue chain A built from
// ideal secondary-structure geometry (alpha helix: 2.3 A radius, 1.5 A rise, 100 deg per
// residue; beta strand: 3.3 A rise) with a bound HETATM ligand (ethanolamine, LIG 201).
// Two protein representations (cartoon ribbon + C-alpha trace) live in separate layers.
// Units: positions are authored in Angstroms; scale 0.1 maps 1 A -> 0.1 scene units (nm).
// Not a real PDB entry: real structures can be exported to glTF by molecular tools and
// referenced via `userData.asset` (see docs/third-party-plugins.md).

const ANGSTROM = 0.1; // scene units per Angstrom
const ribbonMat = new THREE.MeshStandardMaterial({color: 0x38bdf8, metalness: 0.15, roughness: 0.42});
const traceMat = new THREE.MeshStandardMaterial({color: 0x94a3b8, metalness: 0.1, roughness: 0.5});
const ligandMat = new THREE.MeshStandardMaterial({color: 0xffffff, metalness: 0.1, roughness: 0.35});

// --- C-alpha trace (Angstroms) ---
const ca = [];
const kinds = [];
for (let i = 0; i < 10; i++) {
  const a = (i * 100 * Math.PI) / 180;
  ca.push([2.3 * Math.cos(a), i * 1.5, 2.3 * Math.sin(a)]);
  kinds.push('helix');
}
const h = ca[ca.length - 1];
for (let i = 1; i <= 4; i++) {
  ca.push([h[0] + i * 2.6, h[1] + i * 1.2, h[2] + (i % 2 ? 1.4 : -0.6)]);
  kinds.push('coil');
}
const c = ca[ca.length - 1];
for (let i = 1; i <= 8; i++) {
  ca.push([c[0] + (i % 2 ? 0.9 : -0.9), c[1] - i * 3.3, c[2] + 1.0]);
  kinds.push('sheet');
}

const ribbon = new THREE.Mesh(
  new THREE.Science.RibbonGeometry({
    points: ca,
    spans: [
      {from: 0, to: 9, kind: 'helix'},
      {from: 10, to: 13, kind: 'coil'},
      {from: 14, to: 21, kind: 'sheet'},
    ],
    scale: ANGSTROM,
    colorScheme: 'secondary',
  }),
  ribbonMat,
);
ribbon.name = 'S1_ProteinRibbon';
ribbon.userData = {
  layer: 'ribbon',
  representation: 'cartoon',
  chain: 'A',
  structureId: 'SYNTHETIC-S1',
  residues: ca.map((_, i) => ({chain: 'A', resSeq: i + 1, ss: kinds[i]})),
};
scene.add(ribbon);

// Same backbone as a C-alpha licorice trace (toggle against the cartoon via layers).
const caBonds = [];
for (let i = 0; i + 1 < ca.length; i++) caBonds.push([i, i + 1]);
const trace = new THREE.Mesh(
  new THREE.Science.MoleculeGeometry({
    style: 'licorice',
    atoms: ca.map((p) => ({element: 'C', position: p})),
    bonds: caBonds,
    scale: ANGSTROM,
    sphereSegments: 8,
  }),
  traceMat,
);
trace.name = 'S1_CalphaTrace';
trace.visible = true;
trace.userData = {layer: 'trace', representation: 'calpha', chain: 'A'};
scene.add(trace);

// --- HETATM ligand: ethanolamine (HO-CH2-CH2-NH2), heavy atoms + H, Angstroms ---
// C1-C2 1.53 A, C-O 1.43 A, C-N 1.47 A, C-H/O-H/N-H ~1.0-1.1 A.
const ligAtoms = [
  {id: 'A:LIG201:C1', atomName: 'C1', element: 'C', chain: 'A', resSeq: 201, resName: 'LIG', recordType: 'HETATM', position: [0.0, 0.0, 0.0]},
  {id: 'A:LIG201:C2', atomName: 'C2', element: 'C', chain: 'A', resSeq: 201, resName: 'LIG', recordType: 'HETATM', position: [1.53, 0.0, 0.0]},
  {id: 'A:LIG201:O1', atomName: 'O1', element: 'O', chain: 'A', resSeq: 201, resName: 'LIG', recordType: 'HETATM', position: [-0.48, 1.35, 0.0]},
  {id: 'A:LIG201:N1', atomName: 'N1', element: 'N', chain: 'A', resSeq: 201, resName: 'LIG', recordType: 'HETATM', position: [2.02, 1.38, 0.0]},
  {id: 'A:LIG201:HO1', atomName: 'HO1', element: 'H', chain: 'A', resSeq: 201, resName: 'LIG', recordType: 'HETATM', position: [-1.44, 1.32, 0.0]},
  {id: 'A:LIG201:HN1', atomName: 'HN1', element: 'H', chain: 'A', resSeq: 201, resName: 'LIG', recordType: 'HETATM', position: [3.03, 1.38, 0.0]},
  {id: 'A:LIG201:HN2', atomName: 'HN2', element: 'H', chain: 'A', resSeq: 201, resName: 'LIG', recordType: 'HETATM', position: [1.68, 1.86, 0.82]},
];
const ligBonds = [[0, 1], [0, 2], [1, 3], [2, 4], [3, 5], [3, 6]];
const ligand = THREE.Science.createMoleculeGroup(
  {
    name: 'S1_HetatmLigand',
    layer: 'ligand',
    style: 'ball-and-stick',
    atoms: ligAtoms,
    bonds: ligBonds,
    scale: ANGSTROM,
    sphereSegments: 10,
  },
  {atom: ligandMat, bond: ligandMat},
);
// Seat the ligand in the helix groove (Angstroms -> scene units).
const LIG_POS = [0.5 * ANGSTROM, 6.0 * ANGSTROM, 4.2 * ANGSTROM];
ligand.position.set(LIG_POS[0], LIG_POS[1], LIG_POS[2]);
const c1 = ligAtoms[0].position;
const c2 = ligAtoms[1].position;
ligand.userData = {
  layer: 'ligand',
  recordType: 'HETATM',
  resName: 'LIG',
  resSeq: 201,
  chain: 'A',
  atoms: ligAtoms.map((a, i) => ({serial: 2001 + i, atomName: a.atomName, element: a.element})),
  xr: {
    dimensions: {
      unit: 'angstrom',
      // Scene units are nm: multiply by 1e-9 to get meters before formatting.
      scale: 1e-9,
      points: [
        {
          from: [c1[0] * ANGSTROM, c1[1] * ANGSTROM, c1[2] * ANGSTROM],
          to: [c2[0] * ANGSTROM, c2[1] * ANGSTROM, c2[2] * ANGSTROM],
          label: 'C1-C2',
        },
      ],
    },
  },
};
scene.add(ligand);

// Small thermal "trajectory" jitter (+-0.3 A) of the ligand in its pocket.
scene.userData.animate = (t) => {
  const w = t * Math.PI;
  ligand.position.set(
    LIG_POS[0] + 0.3 * ANGSTROM * Math.sin(w),
    LIG_POS[1] + 0.2 * ANGSTROM * Math.sin(2 * w),
    LIG_POS[2],
  );
};
scene.userData.animationDuration = 2.0;
scene.userData.animationFps = 10;
