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

// Bounded 3D Float32Array scalar grid: f(x,y,z) = R^2 - (x^2 + y^2 + z^2) over [-1, 1]^3
const N = ISO_RES + 1;
const scalarGridVals = new Float32Array(N * N * N);
for (let iz = 0; iz < N; iz++) {
  const z = -1.0 + (2.0 * iz) / ISO_RES;
  for (let iy = 0; iy < N; iy++) {
    const y = -1.0 + (2.0 * iy) / ISO_RES;
    for (let ix = 0; ix < N; ix++) {
      const x = -1.0 + (2.0 * ix) / ISO_RES;
      scalarGridVals[ix + N * (iy + N * iz)] = ISO_R * ISO_R - (x * x + y * y + z * z);
    }
  }
}

const isoGeom = new THREE.Science.IsoSurfaceGeometry({
  grid: {
    dims: [N, N, N],
    values: scalarGridVals,
    bounds: 1.0,
    unit: 'm^2',
    range: [-ISO_R, ISO_R],
  },
  isoLevel: 0,
  colorField: (x, y, z) => z,
  colormap: 'viridis',
  vertexColors: true,
});
const iso = new THREE.Mesh(isoGeom, isoMat);
iso.name = 'S2_ScalarIsosurface';
iso.userData = {
  layer: 'isosurface',
  fieldName: 'potential',
  expression: 'R^2 - (x^2 + y^2 + z^2)',
  unit: isoGeom.userData.unit,
  isoLevel: 0,
  expectedRadius: ISO_R,
  colorBy: 'z',
  range: isoGeom.userData.range,
  colormap: isoGeom.userData.colormap,
  gridDims: isoGeom.userData.gridDims,
  resolution: ISO_RES,
};
scene.add(iso);

// Legend bar: vertical strip colored by the same colormap/domain inherited from isoGeom.
const legendGeom = new THREE.PlaneGeometry(0.06, 1.2, 1, 24);
THREE.Science.applyVertexColormap(legendGeom, (x, y) => (y / 0.6) * ISO_R, {source: isoGeom});
const legend = new THREE.Mesh(legendGeom, legendMat);
legend.name = 'S2_ColormapLegend';
legend.position.set(1.35, 0, 0);
legend.userData = {
  layer: 'annotations',
  colormap: legendGeom.userData.colormap,
  domain: legendGeom.userData.domain,
  unit: legendGeom.userData.unit,
  label: 'z (m)',
};
scene.add(legend);

const rotation = (x, y, z) => [-y, x, 0];
const vxN = 5, vyN = 5, vzN = 3;
const vecGridVals = new Float32Array(vxN * vyN * vzN * 3);
for (let iz = 0; iz < vzN; iz++) {
  const z = -0.5 + (1.0 * iz) / (vzN - 1);
  for (let iy = 0; iy < vyN; iy++) {
    const y = -1.0 + (2.0 * iy) / (vyN - 1);
    for (let ix = 0; ix < vxN; ix++) {
      const x = -1.0 + (2.0 * ix) / (vxN - 1);
      const v = rotation(x, y, z);
      const off = (ix + vxN * (iy + vyN * iz)) * 3;
      vecGridVals[off] = v[0];
      vecGridVals[off + 1] = v[1];
      vecGridVals[off + 2] = v[2];
    }
  }
}
const vecFieldGeom = new THREE.Science.VectorFieldGeometry({
  grid: {
    dims: [vxN, vyN, vzN],
    values: vecGridVals,
    bounds: [[-1.0, 1.0], [-1.0, 1.0], [-0.5, 0.5]],
    unit: 'm/s',
  },
  arrowScale: 0.12,
});
const vecField = new THREE.Mesh(vecFieldGeom, vecMat);
vecField.name = 'S2_VectorField';
vecField.userData = {
  layer: 'vectors',
  fieldName: 'velocity',
  expression: '(-y, x, 0)',
  unit: vecFieldGeom.userData.unit,
  range: vecFieldGeom.userData.range,
};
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
