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

// Audit-2 regressions for KHR_animation_pointer playback (ANIM-10), alphaMode-driven
// transparency (PARITY-7), and graph-liveness gating of superseded clips (PARITY-9).

import {
  gltfHasOnTickInteractivity,
  INTERACTIVITY_MAX_GRAPH_NODES,
  INTERACTIVITY_MAX_VARIABLES,
  isAnimationSupersededByInteractivity,
  KhrAnimationPointerPlayer,
  parseKhrAnimationPointerClips,
} from '../src/khr-animation-pointer';
import {MAX_GRAPH_NODES, MAX_VARIABLES} from '../src/plugins/interactivity';
import {ThreeInteractivityRuntime} from '../src/three-interactivity';

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
    console.log(`  PASS: ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

console.log('=== Testing audit-2 material / pointer-player fixes ===');

// BIN layout (float32):
//   acc0 times [0, 1]            (pointer input, 1 s)
//   acc1 roughness [0, 1]
//   acc2 times [0, 4]            (TRS input, 4 s)
//   acc3 translation 2x vec3
//   acc4 baseColor 2x vec4 (alpha 0.5)
const floats = new Float32Array([
  0, 1, // acc0
  0, 1, // acc1
  0, 4, // acc2
  0, 0, 0, 1, 0, 0, // acc3
  1, 1, 1, 0.5, 1, 1, 1, 0.5, // acc4
]);
const bin = new Uint8Array(floats.buffer);
const view = (offFloats: number, nFloats: number) => ({
  buffer: 0,
  byteOffset: offFloats * 4,
  byteLength: nFloats * 4,
});
const gltf = {
  asset: {version: '2.0'},
  buffers: [{byteLength: bin.byteLength}],
  bufferViews: [view(0, 2), view(2, 2), view(4, 2), view(6, 6), view(12, 8)],
  accessors: [
    {bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1]},
    {bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR'},
    {bufferView: 2, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [4]},
    {bufferView: 3, componentType: 5126, count: 2, type: 'VEC3'},
    {bufferView: 4, componentType: 5126, count: 2, type: 'VEC4'},
  ],
  nodes: [{name: 'N'}],
  materials: [{name: 'M'}],
  animations: [
    {
      name: 'Walk',
      samplers: [{input: 2, output: 3}],
      channels: [{sampler: 0, target: {node: 0, path: 'translation'}}],
    },
    {
      // unnamed: GLTFLoader names it `animation_1`
      samplers: [
        {input: 2, output: 3},
        {input: 0, output: 1},
        {input: 0, output: 4},
      ],
      channels: [
        {sampler: 0, target: {node: 0, path: 'translation'}},
        {
          sampler: 1,
          target: {
            path: 'pointer',
            extensions: {
              KHR_animation_pointer: {pointer: '/materials/0/pbrMetallicRoughness/roughnessFactor'},
            },
          },
        },
        {
          sampler: 2,
          target: {
            path: 'pointer',
            extensions: {
              KHR_animation_pointer: {pointer: '/materials/0/pbrMetallicRoughness/baseColorFactor'},
            },
          },
        },
      ],
    },
  ],
};

// ANIM-10 (1): duration spans TRS channels; (2) clips map to their glTF animation index.
{
  const clips = parseKhrAnimationPointerClips(gltf, bin);
  assert(clips.length === 1, `one pointer clip parsed (got ${clips.length})`);
  const c = clips[0]!;
  assert(c.animIndex === 1, 'pointer clip records its glTF animation index');
  assert(Math.abs(c.duration - 4) < 1e-6, `clip duration covers TRS channels (4s, got ${c.duration})`);
  assert(c.name === 'animation_1', `unnamed clip uses GLTFLoader naming (got ${c.name})`);

  const mat = {roughness: 0.3, opacity: 1, transparent: false, needsUpdate: false, color: {setRGB() {}}};
  const player = new KhrAnimationPointerPlayer(
    clips,
    {nodes: [], materials: [[mat]], lights: []},
    0,
  );
  assert(player.getClip() === null, 'default (animation 0, no pointer channels) resolves to no clip');
  assert(player.getClip(0) === null, 'index of a TRS-only animation resolves to no clip');
  assert(player.getClip('Walk') === null, 'name of a TRS-only animation resolves to no clip');
  assert(player.getClip('nope') === null, 'unknown name resolves to no clip (no clips[0] fallback)');
  assert(player.getClip(1) === c && player.getClip('animation_1') === c, 'index / name of animation 1 resolve');
  assert(player.apply(0.5) === false && mat.roughness === 0.3, 'active TRS-only clip applies no pointer tracks');

  // Pointer tracks hold their final value until the full 4 s clip ends.
  player.apply(2.5, 1, true);
  assert(Math.abs(mat.roughness - 1) < 1e-6, `pointer track holds last key at t=2.5 (got ${mat.roughness})`);
  player.apply(4.5, 1, true);
  assert(Math.abs(mat.roughness - 0.5) < 1e-6, 'loops at the full clip duration (t=4.5 -> 0.5)');
  player.apply(9, 1, false);
  assert(Math.abs(mat.roughness - 1) < 1e-6, 'clamp mode (outer mixer drives time) holds the end value');

  // Late interactivity: default index can be updated.
  player.setDefaultAnimIndex(1);
  assert(player.getClip() === c, 'setDefaultAnimIndex retargets the default clip');

  // Back-compat: no default index -> first parsed pointer clip.
  const legacy = new KhrAnimationPointerPlayer(clips, {nodes: [], materials: [], lights: []});
  assert(legacy.getClip() === c, 'without a default index the first pointer clip is used');

  // PARITY-7: alpha never toggles `transparent` (glTF alphaMode decides).
  assert(mat.transparent === false && mat.needsUpdate === false, 'OPAQUE material stays opaque at alpha 0.5');
  assert(Math.abs(mat.opacity - 0.5) < 1e-6, 'opacity still mirrors the baseColorFactor alpha');
  const blendMat = {opacity: 1, transparent: true, needsUpdate: false, color: {setRGB() {}}};
  const opaqueClip = {
    name: 'c',
    duration: 1,
    animIndex: 0,
    channels: [
      {
        pointer: '/materials/0/pbrMetallicRoughness/baseColorFactor',
        kind: 'matBaseColor' as const,
        index: 0,
        components: 4 as const,
        interpolation: 'LINEAR' as const,
        times: new Float32Array([0, 1]),
        values: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1]),
      },
    ],
  };
  new KhrAnimationPointerPlayer([opaqueClip], {nodes: [], materials: [[blendMat]], lights: []}).apply(0.5);
  assert(
    blendMat.transparent === true && blendMat.needsUpdate === false,
    'BLEND material keeps transparent=true (texture alpha) on alpha-1 writes',
  );
}

// PARITY-9: a graph the VM would reject cannot supersede fallback clips.
{
  assert(
    INTERACTIVITY_MAX_GRAPH_NODES === MAX_GRAPH_NODES && INTERACTIVITY_MAX_VARIABLES === MAX_VARIABLES,
    'pointer-module graph limits match the InteractivityVM limits',
  );
  const withGraph = (nodeCount: number, varCount = 0) => ({
    animations: [{extras: {supersededByInteractivity: true}}],
    extensions: {
      KHR_interactivity: {
        graph: 0,
        graphs: [
          {
            declarations: [{op: 'event/onTick'}],
            nodes: Array.from({length: nodeCount}, () => ({declaration: 0})),
            variables: Array.from({length: varCount}, () => ({})),
          },
        ],
      },
    },
  });
  assert(gltfHasOnTickInteractivity(withGraph(2)), 'loadable onTick graph is detected');
  assert(isAnimationSupersededByInteractivity(withGraph(2), 0), 'loadable onTick graph supersedes');
  assert(
    !gltfHasOnTickInteractivity(withGraph(MAX_GRAPH_NODES + 1)),
    'graph over MAX_GRAPH_NODES is not treated as live',
  );
  assert(
    !isAnimationSupersededByInteractivity(withGraph(MAX_GRAPH_NODES + 1), 0),
    'fallback clip keeps playing when the graph exceeds MAX_GRAPH_NODES',
  );
  assert(
    !isAnimationSupersededByInteractivity(withGraph(2, MAX_VARIABLES + 1), 0),
    'fallback clip keeps playing when the graph exceeds MAX_VARIABLES',
  );
  const neg = withGraph(2);
  neg.extensions.KHR_interactivity.graph = -1;
  assert(!isAnimationSupersededByInteractivity(neg, 0), 'invalid graph index supersedes nothing');
}

// PARITY-7 (review R-3): the ThreeInteractivityRuntime material mirror (hydrate/sandbox)
// mirrors opacity only; it never flips an OPAQUE material to transparent.
{
  const mkMat = (transparent: boolean) => ({
    opacity: 1,
    transparent,
    needsUpdate: false,
    color: {setRGB() {}},
  });
  const opaque = mkMat(false);
  const blend = mkMat(true);
  const gltf = {
    nodes: [],
    materials: [
      {alphaMode: 'OPAQUE', pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1]}},
      {alphaMode: 'BLEND', pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1]}},
    ],
  };
  const rt = new ThreeInteractivityRuntime(
    {gltf, nodes: [], materials: [opaque, blend], root: null},
    {declarations: [], nodes: [], variables: [], events: [], types: []} as never,
  );
  gltf.materials[0].pbrMetallicRoughness.baseColorFactor[3] = 0.25;
  gltf.materials[1].pbrMetallicRoughness.baseColorFactor[3] = 0.25;
  rt.syncToThree();
  assert(opaque.opacity === 0.25, 'interactivity mirror copies opacity');
  assert(!opaque.transparent && !opaque.needsUpdate, 'OPAQUE material is not forced transparent');
  assert(blend.transparent && blend.opacity === 0.25, 'BLEND material fades via opacity');
  rt.dispose?.();
}

console.log(`\nAudit-2 material pointer tests: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
