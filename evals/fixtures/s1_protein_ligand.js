// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture S1 (Protein Backbone + Confirmed HETATM Ligand): Ribbon representation,
// explicit HETATM ligand atoms/bonds, Angstrom measurement callout, and trajectory.

const ribbonMat = new THREE.MeshStandardMaterial({
  color: 0x38bdf8,
  metalness: 0.15,
  roughness: 0.42,
});
const ligandMat = new THREE.MeshStandardMaterial({
  color: 0xf43f5e,
  metalness: 0.2,
  roughness: 0.35,
});

const backbonePts = [];
for (let i = 0; i < 16; i++) {
  const a = i * 0.55;
  backbonePts.push([Math.cos(a) * 0.35, i * 0.08 - 0.6, Math.sin(a) * 0.35]);
}

const ribbon = new THREE.Mesh(
  new THREE.Science.RibbonGeometry({
    points: backbonePts,
    spans: [
      {start: 0, end: 5, kind: 'helix'},
      {start: 5, end: 10, kind: 'coil'},
      {start: 10, end: 15, kind: 'sheet'},
    ],
    radialSegments: 6,
  }),
  ribbonMat,
);
ribbon.name = 'S1_ProteinRibbon';
ribbon.userData = {
  layer: 'ribbon',
  chain: 'A',
  pdbId: 'SYN-HET1',
};
scene.add(ribbon);

const ligand = new THREE.Mesh(
  new THREE.Science.MoleculeGeometry({
    style: 'ball-and-stick',
    atoms: [
      {element: 'C', position: [0.0, 0.0, 0.0]},
      {element: 'C', position: [0.15, 0.0, 0.0]},
      {element: 'O', position: [0.22, 0.12, 0.0]},
      {element: 'N', position: [-0.08, 0.12, 0.04]},
      {element: 'H', position: [-0.16, 0.15, 0.06]},
    ],
    bonds: [
      [0, 1],
      [1, 2],
      [0, 3],
      [3, 4],
    ],
    sphereSegments: 8,
  }),
  ligandMat,
);
ligand.name = 'S1_HetatmLigand';
ligand.position.set(0.05, 0.02, 0.08);
ligand.userData = {
  layer: 'atoms',
  recordType: 'HETATM',
  resName: 'LIG',
  resSeq: 201,
  chain: 'A',
  xr: {
    dimensions: [
      {
        from: [0.05, 0.02, 0.08],
        to: [0.2, 0.02, 0.08],
        label: 'C-C Bond',
        unit: 'angstrom',
      },
    ],
  },
};
scene.add(ligand);

scene.userData.animate = (t) => {
  const s = Math.sin(t * Math.PI);
  ligand.position.set(0.05 + 0.02 * s, 0.02 + 0.015 * Math.cos(t * Math.PI), 0.08);
};
scene.userData.animationDuration = 2.0;
scene.userData.animationFps = 10;
