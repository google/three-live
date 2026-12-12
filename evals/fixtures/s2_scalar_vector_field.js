// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture S2 (Scalar & Vector Field): Analytic isosurface, 3D vector field
// arrows, streamlines, and 3D coordinate axes with colormap metadata.

const isoMat = new THREE.MeshStandardMaterial({
  color: 0x22d3ee,
  metalness: 0.1,
  roughness: 0.35,
  transparent: true,
  opacity: 0.78,
});
const vecMat = new THREE.MeshStandardMaterial({
  color: 0xf59e0b,
  metalness: 0.25,
  roughness: 0.4,
});
const streamMat = new THREE.MeshStandardMaterial({
  color: 0xa855f7,
  metalness: 0.2,
  roughness: 0.38,
});
const axesMat = new THREE.MeshStandardMaterial({
  color: 0x94a3b8,
  metalness: 0.2,
  roughness: 0.6,
});

const iso = new THREE.Mesh(
  new THREE.Science.IsoSurfaceGeometry({
    preset: 'metaballs',
    resolution: 8,
    isoLevel: 0.5,
    size: 1.4,
  }),
  isoMat,
);
iso.name = 'S2_ScalarIsosurface';
iso.userData = {
  layer: 'isosurface',
  fieldName: 'electron_density',
  unit: 'e/A^3',
  range: [0.0, 1.0],
  colormap: 'viridis',
  isoLevel: 0.5,
};
scene.add(iso);

const vecField = new THREE.Mesh(
  new THREE.Science.VectorFieldGeometry({
    nx: 2,
    ny: 2,
    nz: 2,
    size: 1.4,
    fn: (x, y, z) => [-y, x, 0.25 * z],
  }),
  vecMat,
);
vecField.name = 'S2_VectorField';
vecField.userData = {layer: 'vectors', fieldName: 'velocity', unit: 'm/s'};
scene.add(vecField);

const streamlines = new THREE.Mesh(
  new THREE.Science.StreamlineGeometry({
    preset: 'dipole',
    count: 4,
    steps: 14,
    size: 1.5,
  }),
  streamMat,
);
streamlines.name = 'S2_Streamlines';
streamlines.userData = {layer: 'streamlines', preset: 'dipole'};
scene.add(streamlines);

const axes = new THREE.Mesh(
  new THREE.Science.Axes3DGeometry({size: 1.8}),
  axesMat,
);
axes.name = 'S2_Axes3D';
axes.userData = {layer: 'axes'};
scene.add(axes);
