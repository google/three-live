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
 * @fileoverview Built-in studio IBL environments (`neutral` and `legacy`)
 * matching `google/model-viewer` v4.4.0's `EnvironmentScene.ts` (Apache-2.0).
 *
 * Replaces `three/examples/jsm/environments/RoomEnvironment.js` (which only
 * approximated the legacy room with a 900-intensity point light) so both
 * `environment-image="neutral"` (the default) and `environment-image="legacy"`
 * bake the exact studio reflections and luminance of `<model-viewer>`.
 */

import {
  BackSide,
  BoxGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PointLight,
  Scene,
} from 'three';

export type StudioEnvironmentMode = 'neutral' | 'legacy';

// [px, py, pz, ry, sx, sy, sz]
type BoxTuple = readonly [number, number, number, number, number, number, number];
// [intensity, px, py, pz, sx, sy, sz]
type LightTuple = readonly [number, number, number, number, number, number, number];

interface StudioEnvSpec {
  readonly topLight: readonly [number, number, number, number]; // [intensity, x, y, z]
  readonly room: readonly [number, number, number, number, number, number]; // [px, py, pz, sx, sy, sz]
  readonly boxes: readonly BoxTuple[];
  readonly lights: readonly LightTuple[];
}

const SHARED_BOXES: readonly [BoxTuple, BoxTuple, BoxTuple, BoxTuple] = [
  [-5.607, -0.754, -0.758, 0.994, 1.97, 1.534, 3.955],
  [-2.017, 0.018, 6.124, 0.333, 2.002, 4.566, 2.064],
  [2.291, -0.756, -2.621, -0.286, 1.546, 1.552, 1.496],
  [-2.193, -0.369, -5.547, 0.516, 3.875, 3.487, 2.986],
];

const LEGACY_SPEC: StudioEnvSpec = {
  topLight: [500, 0.418, 16.199, 0.3],
  room: [-0.757, 13.219, 0.717, 31.713, 28.305, 28.591],
  boxes: [
    [-10.906, 2.009, 1.846, -0.195, 2.328, 7.905, 4.651],
    SHARED_BOXES[0],
    [6.167, 0.857, 7.803, 0.561, 3.927, 6.285, 3.687],
    SHARED_BOXES[1],
    SHARED_BOXES[2],
    SHARED_BOXES[3],
  ],
  lights: [
    [50, -16.116, 14.37, 8.208, 0.1, 2.428, 2.739],
    [50, -16.109, 18.021, -8.207, 0.1, 2.425, 2.751],
    [17, 14.904, 12.198, -1.832, 0.15, 4.265, 6.331],
    [43, -0.462, 8.89, 14.52, 4.38, 5.441, 0.088],
    [20, 3.235, 11.486, -12.541, 2.5, 2.0, 0.1],
    [100, 0.0, 20.0, 0.0, 1.0, 0.1, 1.0],
  ],
};

const NEUTRAL_SPEC: StudioEnvSpec = {
  topLight: [400, 0.5, 14.0, 0.5],
  room: [0.0, 13.2, 0.0, 31.5, 28.5, 31.5],
  boxes: [
    [-10.906, -1.0, 1.846, -0.195, 2.328, 7.905, 4.651],
    SHARED_BOXES[0],
    [6.167, -0.16, 7.803, 0.561, 3.927, 6.285, 3.687],
    SHARED_BOXES[1],
    SHARED_BOXES[2],
    SHARED_BOXES[3],
  ],
  lights: [
    [80, -14.0, 10.0, 8.0, 0.1, 2.5, 2.5],
    [80, -14.0, 14.0, -4.0, 0.1, 2.5, 2.5],
    [23, 14.0, 12.0, 0.0, 0.1, 5.0, 5.0],
    [16, 0.0, 9.0, 14.0, 5.0, 5.0, 0.1],
    [80, 7.0, 8.0, -14.0, 2.5, 2.5, 0.1],
    [80, -7.0, 16.0, -14.0, 2.5, 2.5, 0.1],
    [1, 0.0, 20.0, 0.0, 0.1, 0.1, 0.1],
  ],
};

/**
 * Constructs a disposable studio environment `Scene` for
 * `PMREMGenerator.fromScene(scene, 0.04)`. Always invoke `dispose()` after
 * baking to release GPU geometry and materials.
 */
export function createStudioEnvironmentScene(mode: StudioEnvironmentMode): {
  scene: Scene;
  dispose: () => void;
} {
  const scene = new Scene();
  scene.name = mode === 'legacy' ? 'LegacyEnvironment' : 'NeutralEnvironment';
  scene.position.y = -3.5;

  const geometry = new BoxGeometry();
  geometry.deleteAttribute('uv');

  const roomMaterial = new MeshStandardMaterial({metalness: 0, side: BackSide});
  const boxMaterial = new MeshStandardMaterial({metalness: 0});
  const lightMaterials: MeshBasicMaterial[] = [];

  const spec = mode === 'legacy' ? LEGACY_SPEC : NEUTRAL_SPEC;

  const mainLight = new PointLight(0xffffff, spec.topLight[0], 28, 2);
  mainLight.position.set(spec.topLight[1], spec.topLight[2], spec.topLight[3]);
  scene.add(mainLight);

  const room = new Mesh(geometry, roomMaterial);
  room.position.set(spec.room[0], spec.room[1], spec.room[2]);
  room.scale.set(spec.room[3], spec.room[4], spec.room[5]);
  scene.add(room);

  for (const [px, py, pz, ry, sx, sy, sz] of spec.boxes) {
    const box = new Mesh(geometry, boxMaterial);
    box.position.set(px, py, pz);
    box.rotation.set(0, ry, 0);
    box.scale.set(sx, sy, sz);
    scene.add(box);
  }

  for (const [intensity, px, py, pz, sx, sy, sz] of spec.lights) {
    const mat = new MeshBasicMaterial();
    mat.color.setScalar(intensity);
    lightMaterials.push(mat);
    const light = new Mesh(geometry, mat);
    light.position.set(px, py, pz);
    light.scale.set(sx, sy, sz);
    scene.add(light);
  }

  return {
    scene,
    dispose: () => {
      geometry.dispose();
      roomMaterial.dispose();
      boxMaterial.dispose();
      for (const m of lightMaterials) m.dispose();
    },
  };
}
