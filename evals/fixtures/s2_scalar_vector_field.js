// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture S2 (Scalar & Vector Field): analytic fields with verifiable geometry.
// - Scalar: f(x,y,z) = R^2 - (x^2 + y^2 + z^2); the isosurface f = 0 is a sphere of
//   radius R = 0.6, colored by a second scalar (z) with a matching legend bar.
// - Vector: solid-body rotation v = (-y, x, 0) about +Z; streamlines seeded at known
//   radii trace circles that must keep their seed radius.

const ISO_R = 0.6;
const ISO_RES = 16;
const isoMat = new THREE.MeshStandardMaterial({vertexColors: true, metalness: 0.05, roughness: 0.4, transparent: true, opacity: 0.85});
const vecMat = new THREE.MeshStandardMaterial({color: 0xf59e0b, metalness: 0.25, roughness: 0.4});
const streamMat = new THREE.MeshStandardMaterial({vertexColors: true, metalness: 0.2, roughness: 0.38});
const axesMat = new THREE.MeshStandardMaterial({color: 0x94a3b8, metalness: 0.2, roughness: 0.6});
const legendMat = new THREE.MeshBasicMaterial({vertexColors: true});

const iso = new THREE.Mesh(
  new THREE.Science.IsoSurfaceGeometry({
    // Kit convention: the solid side is field > isoLevel, so express the well as
    // R^2 - r^2 >= 0 (inside the sphere) to get a closed sphere instead of a capped box.
    field: (x, y, z) => ISO_R * ISO_R - (x * x + y * y + z * z),
    isoLevel: 0,
    bounds: 1.0,
    resolution: ISO_RES,
    colorField: (x, y, z) => z,
    colormap: 'viridis',
    vertexColors: true,
  }),
  isoMat,
);
iso.name = 'S2_ScalarIsosurface';
iso.userData = {
  layer: 'isosurface',
  fieldName: 'potential',
  expression: 'R^2 - (x^2 + y^2 + z^2)',
  unit: 'm^2',
  isoLevel: 0,
  expectedRadius: ISO_R,
  colorBy: 'z',
  range: [-ISO_R, ISO_R],
  colormap: 'viridis',
  resolution: ISO_RES,
};
scene.add(iso);

// Legend bar: vertical strip colored by the same colormap/domain as the isosurface.
const legendGeom = new THREE.PlaneGeometry(0.06, 1.2, 1, 24);
THREE.Science.applyVertexColormap(legendGeom, (x, y) => (y / 0.6) * ISO_R, {colormap: 'viridis', domain: [-ISO_R, ISO_R]});
const legend = new THREE.Mesh(legendGeom, legendMat);
legend.name = 'S2_ColormapLegend';
legend.position.set(1.35, 0, 0);
legend.userData = {layer: 'annotations', colormap: 'viridis', domain: [-ISO_R, ISO_R], label: 'z (m)'};
scene.add(legend);

const rotation = (x, y, z) => [-y, x, 0];
const vecField = new THREE.Mesh(
  new THREE.Science.VectorFieldGeometry({fn: rotation, grid: [5, 5, 3], span: [2.0, 2.0, 1.0], arrowScale: 0.12}),
  vecMat,
);
vecField.name = 'S2_VectorField';
vecField.userData = {layer: 'vectors', fieldName: 'velocity', expression: '(-y, x, 0)', unit: 'm/s'};
scene.add(vecField);

const SEED_RADII = [0.3, 0.5, 0.8];
const streamlines = new THREE.Mesh(
  new THREE.Science.StreamlineGeometry({
    field: rotation,
    seeds: SEED_RADII.map((r) => [r, 0, 0.0]),
    steps: 120,
    stepSize: 0.05,
    bounds: 1.2,
    radius: 0.008,
    colormap: 'plasma',
  }),
  streamMat,
);
streamlines.name = 'S2_Streamlines';
streamlines.userData = {layer: 'streamlines', seedRadii: SEED_RADII};
scene.add(streamlines);

const axes = new THREE.Mesh(new THREE.Science.Axes3DGeometry({length: 1.2, symmetric: true, ticks: 4}), axesMat);
axes.name = 'S2_Axes3D';
axes.userData = {layer: 'axes'};
scene.add(axes);
