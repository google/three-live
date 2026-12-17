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
 * @fileoverview `op: 'append' | 'remove'` scene edits plus the shared
 * cross-platform parity goldens in `testdata/golden/scene_edits/` (also
 * asserted by iOS `SceneEditorTests` and Android `SceneEditorTest`).
 * Regenerate with `UPDATE_GOLDEN=1 npm test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  autoCompactSceneDocument,
  compactSceneDocument,
  prepareSceneEdit,
  SceneEditor,
  type SceneEditOptions,
} from '../src/edits';
import * as THREE from 'three';
import {editSandboxedNode} from '../src/sandbox-edits';
import type {GLBData} from '../src/glb-utils';
import {hydrateGLBDataToThree} from '../src/three-hydrate';

// ---------------------------------------------------------------------------
// Deterministic fixtures (plain glTF; no three.js dependency).

function cubeBin(): ArrayBuffer {
  const pos = new Float32Array([
    -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5,
    -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
  ]);
  const idx = new Uint16Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ]);
  const out = new Uint8Array(96 + 72);
  out.set(new Uint8Array(pos.buffer), 0);
  out.set(new Uint8Array(idx.buffer), 96);
  return out.buffer;
}

const CUBE_RESOURCES = {
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      count: 8,
      type: 'VEC3',
      min: [-0.5, -0.5, -0.5],
      max: [0.5, 0.5, 0.5],
    },
    {bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR'},
  ],
  bufferViews: [
    {buffer: 0, byteOffset: 0, byteLength: 96, target: 34962},
    {buffer: 0, byteOffset: 96, byteLength: 72, target: 34963},
  ],
  buffers: [{byteLength: 168}],
};

const cubePrim = (material: number) => ({
  attributes: {POSITION: 0},
  indices: 1,
  material,
});

function baseFixture(): GLBData {
  return {
    gltf: {
      asset: {version: '2.0', generator: 'three-live scene_edits golden'},
      scene: 0,
      scenes: [{nodes: [0]}],
      nodes: [
        {name: 'Room', children: [1, 3, 5]},
        {name: 'Counter', translation: [0, 0, 0], children: [2]},
        {
          name: 'CounterTop',
          mesh: 0,
          translation: [0, 0.5, 0],
          scale: [2, 1, 0.6],
        },
        {
          name: 'Lamp',
          mesh: 1,
          translation: [1.5, 0.25, 0],
          scale: [0.2, 0.5, 0.2],
          children: [4],
        },
        {name: 'LampShade', mesh: 1, translation: [0, 0.6, 0], scale: [2, 0.4, 2]},
        {
          name: 'Table',
          mesh: 0,
          translation: [-1.5, 0.375, 0],
          rotation: [0, 0.25881904510252074, 0, 0.9659258262890683],
          scale: [1, 0.75, 1],
        },
      ],
      meshes: [
        {name: 'WoodCube', primitives: [cubePrim(0)]},
        {name: 'MetalCube', primitives: [cubePrim(1)]},
      ],
      materials: [
        {
          name: 'Wood',
          pbrMetallicRoughness: {
            baseColorFactor: [0.6, 0.4, 0.2, 1],
            metallicFactor: 0,
            roughnessFactor: 0.8,
          },
        },
        {
          name: 'Metal',
          pbrMetallicRoughness: {metallicFactor: 1, roughnessFactor: 0.3},
        },
      ],
      ...structuredClone(CUBE_RESOURCES),
    },
    bin: cubeBin(),
    lights: [],
  };
}

function replacementFixture(): GLBData {
  return {
    gltf: {
      asset: {version: '2.0', generator: 'three-live scene_edits golden'},
      scene: 0,
      scenes: [{nodes: [0]}],
      nodes: [
        {
          name: 'HotPad',
          mesh: 0,
          translation: [0, 0.01, 0],
          scale: [0.3, 0.02, 0.3],
          children: [1],
        },
        {
          name: 'HotPadHandle',
          mesh: 0,
          translation: [0.6, 0, 0],
          scale: [0.3, 1, 0.3],
        },
        {name: 'Spare', mesh: 0},
      ],
      meshes: [{name: 'CorkCube', primitives: [cubePrim(0)]}],
      materials: [
        {
          name: 'Cork',
          pbrMetallicRoughness: {
            baseColorFactor: [0.8, 0.7, 0.5, 1],
            metallicFactor: 0,
            roughnessFactor: 1,
            baseColorTexture: {index: 0},
          },
        },
        {name: 'Unused'},
      ],
      textures: [{source: 0, sampler: 0}],
      samplers: [{magFilter: 9729, minFilter: 9987}],
      images: [{bufferView: 2, mimeType: 'image/png'}],
      accessors: structuredClone(CUBE_RESOURCES.accessors),
      bufferViews: [
        ...structuredClone(CUBE_RESOURCES.bufferViews),
        {buffer: 0, byteOffset: 168, byteLength: 8},
      ],
      buffers: [{byteLength: 176}],
    },
    bin: (() => {
      const out = new Uint8Array(176);
      out.set(new Uint8Array(cubeBin()), 0);
      out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 168);
      return out.buffer;
    })(),
    lights: [],
  };
}

/** Appended set with internal duplicates ("Leg" x2) and an existing name ("Lamp"). */
function replacementDupesFixture(): GLBData {
  const rep = replacementFixture();
  rep.gltf.nodes = [
    {name: 'Stool', mesh: 0, scale: [0.4, 0.05, 0.4], translation: [0, 0.5, 0], children: [1, 2, 3]},
    {name: 'Leg', mesh: 0, translation: [-0.4, -5, 0], scale: [0.2, 10, 0.2]},
    {name: 'Leg', mesh: 0, translation: [0.4, -5, 0], scale: [0.2, 10, 0.2]},
    {name: 'Lamp', mesh: 0, translation: [0, 3, 0], scale: [0.2, 1, 0.2]},
  ];
  return rep;
}

/**
 * Compaction remap fixture: the detached Lamp subtree owns mesh 0, material 0,
 * accessors 0-1, bufferViews 0-1, BIN bytes 0-167, and animation 0, so every
 * surviving index shifts. Surviving references cover scene roots, children,
 * meshes, materials, accessors, cameras, lights, MSFT_lod, animation channels,
 * KHR_animation_pointer, and KHR_interactivity (static + template pointers,
 * hit nodes, animation indices).
 */
function compactionRefsFixture(): GLBData {
  const base = baseFixture();
  const g = base.gltf;
  g.extensionsUsed = [
    'KHR_animation_pointer',
    'KHR_interactivity',
    'KHR_lights_punctual',
    'KHR_materials_variants',
    'MSFT_lod',
  ];
  g.asset.extras = {lights: [{type: 'point', nodeIndex: 5}, {type: 'spot', nodeIndex: 4}]};
  g.nodes[0].children = [1, 5];
  g.nodes[1].extensions = {MSFT_lod: {ids: [5]}};
  g.nodes[2].mesh = 1;
  g.nodes[2].camera = 0;
  g.nodes[3].mesh = 0;
  g.nodes[4].mesh = 0;
  g.nodes[5].mesh = 1;
  g.nodes[5].extensions = {KHR_lights_punctual: {light: 0}};
  g.meshes = [
    {name: 'MetalCube', primitives: [cubePrim(0)]},
    {
      name: 'WoodCube',
      primitives: [
        {
          attributes: {POSITION: 2},
          indices: 3,
          material: 1,
          extensions: {KHR_materials_variants: {mappings: [{material: 2, variants: [0]}]}},
        },
      ],
    },
  ];
  g.materials = [
    g.materials[1],
    {...g.materials[0], extensions: {MSFT_lod: {ids: [2]}}},
    {name: 'WoodLo', pbrMetallicRoughness: {baseColorFactor: [0.5, 0.3, 0.1, 1]}},
  ];
  g.accessors = [...CUBE_RESOURCES.accessors, ...CUBE_RESOURCES.accessors].map(
    (a, i) => ({...structuredClone(a), bufferView: i}),
  );
  g.bufferViews = [
    ...structuredClone(CUBE_RESOURCES.bufferViews),
    {buffer: 0, byteOffset: 168, byteLength: 96, target: 34962},
    {buffer: 0, byteOffset: 264, byteLength: 72, target: 34963},
  ];
  g.buffers = [{byteLength: 336}];
  g.cameras = [{type: 'perspective', perspective: {yfov: 0.8, znear: 0.1}}];
  g.animations = [
    {
      name: 'LampBob',
      samplers: [{input: 3, output: 2}],
      channels: [{sampler: 0, target: {node: 4, path: 'translation'}}],
    },
    {
      name: 'Slide',
      samplers: [{input: 3, output: 2}],
      channels: [
        {sampler: 0, target: {node: 5, path: 'translation'}},
        {
          sampler: 0,
          target: {
            path: 'pointer',
            extensions: {KHR_animation_pointer: {pointer: '/nodes/5/rotation'}},
          },
        },
      ],
    },
  ];
  const ptr = (p: string) => ({pointer: {value: [p]}});
  g.extensions = {
    KHR_materials_variants: {variants: [{name: 'Lo'}]},
    KHR_lights_punctual: {lights: [{type: 'point', intensity: 2}]},
    KHR_interactivity: {
      graphs: [
        {
          nodes: [
            {op: 'pointer/set', configuration: ptr('/nodes/5/translation')},
            {
              op: 'pointer/set',
              configuration: ptr('/nodes/{n}/scale'),
              values: {n: {value: [5]}},
            },
            {op: 'event/onSelect', configuration: {nodeIndex: {value: [5]}}},
            {op: 'animation/start', configuration: {animation: {value: [1]}}},
            {
              op: 'pointer/get',
              configuration: ptr('/materials/1/pbrMetallicRoughness/baseColorFactor'),
            },
            {op: 'pointer/get', configuration: ptr('/meshes/1/weights')},
            {
              op: 'pointer/get',
              configuration: ptr('/extensions/KHR_lights_punctual/lights/0/intensity'),
            },
          ],
        },
      ],
    },
  };
  const bin = new Uint8Array(336);
  bin.set(new Uint8Array(cubeBin()), 0);
  bin.set(new Uint8Array(cubeBin()), 168);
  base.bin = bin.buffer;
  return base;
}

function packGlb(doc: GLBData): Uint8Array {
  const enc = new TextEncoder();
  const raw = enc.encode(JSON.stringify(doc.gltf));
  const jsonLen = (raw.length + 3) & ~3;
  const binLen = (doc.bin.byteLength + 3) & ~3;
  const total = 12 + 8 + jsonLen + (binLen ? 8 + binLen : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonLen);
  out.set(raw, 20);
  if (binLen) {
    dv.setUint32(20 + jsonLen, binLen, true);
    dv.setUint32(24 + jsonLen, 0x004e4942, true);
    out.set(new Uint8Array(doc.bin), 28 + jsonLen);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Platform-neutral scene summary (mirrored by the iOS/Android tests).

type Mat = number[];

function localMatrix(n: any): Mat {
  if (Array.isArray(n.matrix) && n.matrix.length === 16) return [...n.matrix];
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const t = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}

function mul(a: Mat, b: Mat): Mat {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let v = 0;
      for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = v;
    }
  }
  return o;
}

const round6 = (v: number) => {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
};

interface SummaryNode {
  name: string | null;
  parent: number;
  mesh: boolean;
  bounds: {min: number[]; max: number[]} | null;
}

interface SceneSummary {
  roots: Array<string | null>;
  nodes: SummaryNode[];
  meshCount: number;
  materialCount: number;
  textureCount: number;
  rawNodeCount: number;
}

/**
 * DFS pre-order over the active scene; world AABBs from POSITION accessor
 * min/max corners (rounded to 1e-6).
 */
function summarize(doc: GLBData): SceneSummary {
  const g = doc.gltf;
  const scene = g.scenes?.[g.scene ?? 0] ?? {nodes: []};
  const nodes: SummaryNode[] = [];
  const meshes = new Set<number>();
  const materials = new Set<number>();
  const visit = (i: number, parent: number, pm: Mat) => {
    const n = g.nodes[i];
    const wm = mul(pm, localMatrix(n));
    let bounds: SummaryNode['bounds'] = null;
    if (n.mesh !== undefined) {
      meshes.add(n.mesh);
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (const p of g.meshes[n.mesh].primitives) {
        if (p.material !== undefined) materials.add(p.material);
        const acc = g.accessors[p.attributes.POSITION];
        for (let c = 0; c < 8; c++) {
          const lp = [0, 1, 2].map((a) => ((c >> a) & 1 ? acc.max[a] : acc.min[a]));
          for (let a = 0; a < 3; a++) {
            const v = wm[a] * lp[0] + wm[4 + a] * lp[1] + wm[8 + a] * lp[2] + wm[12 + a];
            min[a] = Math.min(min[a], v);
            max[a] = Math.max(max[a], v);
          }
        }
      }
      bounds = {min: min.map(round6), max: max.map(round6)};
    }
    const me = nodes.length;
    nodes.push({name: n.name ?? null, parent, mesh: n.mesh !== undefined, bounds});
    for (const c of n.children || []) visit(c, me, wm);
  };
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const r of scene.nodes || []) visit(r, -1, identity);
  const textures = new Set<number>();
  for (const mi of materials) {
    const visit = (v: any) => {
      if (!v || typeof v !== 'object') return;
      for (const k of Object.keys(v)) {
        if (k.endsWith('Texture') && typeof v[k]?.index === 'number') textures.add(v[k].index);
        visit(v[k]);
      }
    };
    visit(g.materials?.[mi]);
  }
  return {
    roots: (scene.nodes || []).map((r: number) => g.nodes[r].name ?? null),
    nodes,
    meshCount: meshes.size,
    materialCount: materials.size,
    textureCount: textures.size,
    rawNodeCount: (g.nodes || []).length,
  };
}

function assertSummaryNear(
  label: string,
  actual: SceneSummary,
  expected: any,
  tol = 1e-5,
) {
  assert.deepEqual(actual.roots, expected.roots, `${label}: roots`);
  assert.equal(actual.meshCount, expected.meshCount, `${label}: meshCount`);
  assert.equal(actual.materialCount, expected.materialCount, `${label}: materialCount`);
  assert.equal(actual.textureCount, expected.textureCount, `${label}: textureCount`);
  if (expected.rawNodeCount !== undefined) {
    assert.equal(actual.rawNodeCount, expected.rawNodeCount, `${label}: rawNodeCount`);
  }
  assert.equal(actual.nodes.length, expected.nodes.length, `${label}: node count`);
  actual.nodes.forEach((n, i) => {
    const e = expected.nodes[i];
    assert.equal(n.name, e.name, `${label}: node ${i} name`);
    assert.equal(n.parent, e.parent, `${label}: node ${i} parent`);
    assert.equal(n.mesh, e.mesh, `${label}: node ${i} mesh`);
    assert.equal(n.bounds === null, e.bounds === null, `${label}: node ${i} bounds`);
    if (n.bounds && e.bounds) {
      for (const k of ['min', 'max'] as const) {
        for (let a = 0; a < 3; a++) {
          assert.ok(
            Math.abs(n.bounds[k][a] - e.bounds[k][a]) <= tol,
            `${label}: node ${i} (${n.name}) ${k}[${a}] ${n.bounds[k][a]} vs ${e.bounds[k][a]}`,
          );
        }
      }
    }
  });
}

const GOLDEN_CASES: Array<{
  name: string;
  options: Record<string, unknown>;
  /** Replacement GLB in the golden dir (default `replacement.glb`). */
  replacement?: string;
}> = [
  {name: 'replace', options: {op: 'replace', target: 'Table'}},
  {
    name: 'append_parent',
    options: {op: 'append', parent: 'Counter', transform: {translation: [0.3, 1, 0]}},
  },
  {
    name: 'append_root_transform',
    options: {
      op: 'append',
      transform: {
        translation: [1, 0, 1],
        rotation: [0, 0.7071067811865476, 0, 0.7071067811865476],
        scale: [2, 2, 2],
      },
    },
  },
  {
    name: 'append_matrix_replacement_target',
    options: {
      op: 'append',
      parent: 'Room',
      replacementTarget: 'HotPadHandle',
      transform: {matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 1, 0, 1]},
    },
  },
  {name: 'remove', options: {op: 'remove', target: 'Lamp'}},
  {name: 'remove_everything', options: {op: 'remove', target: 'Room'}},
  {
    name: 'replace_with_children_constraints',
    options: {
      op: 'replace',
      target: 'Lamp',
      copyMaterialFrom: 'Table',
      constraints: {
        preserveHeight: {tolerance: 0.05},
        preserveFootprint: true,
        maxBounds: [1, 1, 1],
        matchMaterialOf: 'Table',
      },
    },
  },
  {
    name: 'replace_rename_no_transform',
    options: {
      op: 'replace',
      target: 'Counter',
      preserveTargetName: false,
      preserveTransform: false,
      constraints: {preserveBounds: {tolerance: 0.1}},
    },
  },
  {
    name: 'append_root_without_transform',
    options: {
      op: 'append',
      parent: 'Room',
      replacementTarget: 'Spare',
      transform: {translation: [0, 2, 0], scale: [0.5, 0.5, 0.5]},
    },
  },
  {
    name: 'append_constraint_rejected',
    options: {
      op: 'append',
      parent: 'Counter',
      constraints: {maxBounds: [1, 1, 1], matchMaterialOf: 'Table', preserveHeight: true},
    },
  },
  {name: 'replace_multi_target', options: {op: 'replace', target: ['Table', 'Lamp']}},
  {name: 'remove_multi_target', options: {op: 'remove', target: ['Lamp', 'Table']}},
  {
    name: 'append_duplicate_names',
    replacement: 'replacement_dupes.glb',
    options: {op: 'append', parent: 'Counter'},
  },
];

function findGoldenDir(): string {
  const candidates = [
    process.env['THREE_LIVE_GOLDEN_DIR'],
    path.resolve(__dirname, '../../../testdata/golden'),
    path.resolve(__dirname, '../../testdata/golden'),
    path.resolve(process.cwd(), 'testdata/golden'),
  ].filter((d): d is string => Boolean(d));
  const dir = candidates.find((d) => fs.existsSync(d));
  assert.ok(dir, 'testdata/golden found');
  return path.join(dir, 'scene_edits');
}

async function runGoldenParity() {
  const dir = findGoldenDir();
  const update = process.env['UPDATE_GOLDEN'] === '1' || !fs.existsSync(dir);
  const baseBytes = packGlb(baseFixture());
  const repBytes = packGlb(replacementFixture());
  if (update) {
    fs.mkdirSync(dir, {recursive: true});
    fs.writeFileSync(path.join(dir, 'base.glb'), baseBytes);
    fs.writeFileSync(path.join(dir, 'replacement.glb'), repBytes);
    fs.writeFileSync(
      path.join(dir, 'replacement_dupes.glb'),
      packGlb(replacementDupesFixture()),
    );
    fs.writeFileSync(
      path.join(dir, 'compaction_refs.glb'),
      packGlb(compactionRefsFixture()),
    );
  }
  // The committed GLBs are the source of truth for every platform.
  const base = toDoc(fs.readFileSync(path.join(dir, 'base.glb')));
  const rep = toDoc(fs.readFileSync(path.join(dir, 'replacement.glb')));
  assert.deepEqual(
    new Uint8Array(fs.readFileSync(path.join(dir, 'base.glb'))),
    baseBytes,
    'golden base.glb matches the fixture builder (regenerate with UPDATE_GOLDEN=1)',
  );

  const results: any[] = [];
  for (const c of GOLDEN_CASES) {
    const opts = c.options as unknown as SceneEditOptions;
    const caseRep = c.replacement
      ? toDoc(fs.readFileSync(path.join(dir, c.replacement)))
      : rep;
    const prepared = prepareSceneEdit(
      base,
      c.options['op'] === 'remove' ? null : caseRep,
      opts,
    );
    const summary = summarize(prepared.model);
    const expectedSummary: any = {...summary};
    const rejected = prepared.constraints.some((k) => !k.passed);
    // Explicit compaction: same live graph, fewer raw entries / BIN bytes.
    const compaction = compactSceneDocument(prepared.model);
    assert.deepEqual(compaction.warnings, []);
    assert.equal(compaction.compacted, compaction.model !== prepared.model);
    const compactedSummary = summarize(compaction.model);
    assertSummaryNear(`${c.name} compacted`, compactedSummary, {
      ...summary,
      rawNodeCount: undefined,
    });
    assertHydratedEquivalent(c.name, prepared.model, compaction.model);
    // Default SceneEditor auto-compaction (4 MiB or 25% of the BIN; append/remove only).
    const padded = (prepared.model.bin.byteLength + 3) & ~3;
    const autoCompacted =
      !rejected &&
      c.options['op'] !== 'replace' &&
      compaction.reclaimedBytes > 0 &&
      compaction.reclaimedBytes >= 0.25 * padded;
    results.push({
      name: c.name,
      ...(c.replacement ? {replacement: c.replacement} : {}),
      options: c.options,
      warnings: prepared.warnings,
      constraints: prepared.constraints,
      expected: expectedSummary,
      compacted: {
        ...compactedSummary,
        changed: compaction.compacted,
        binByteLength: (compaction.model.bin.byteLength + 3) & ~3,
        reclaimedBytes: compaction.reclaimedBytes,
      },
      autoCompacted,
    });

    // preview -> accept -> undo restores the base exactly.
    let current: GLBData = base;
    const host = {
      getLoadedModel: () => current,
      async loadModel(m: GLBData) {
        current = m;
      },
    };
    const editor = new SceneEditor(host);
    const pv = await editor.previewEdit({
      ...(c.options as any),
      ...(c.options['op'] === 'remove' ? {} : {replacement: caseRep}),
    });
    assert.deepEqual(pv.constraints, prepared.constraints, `${c.name}: constraints`);
    if (rejected) {
      assert.equal(pv.status, 'rejected', `${c.name}: failed constraints reject`);
      assert.deepEqual(pv.errors, ['Edit constraints failed']);
      assert.equal(current, base, `${c.name}: rejected preview publishes nothing`);
      await editor.dispose();
      continue;
    }
    assert.deepEqual(pv.errors, [], `${c.name}: preview errors`);
    assert.equal(pv.op, c.options['op']);
    assert.deepEqual(pv.warnings, prepared.warnings, `${c.name}: preview warnings`);
    assert.equal(
      pv.reclaimedBytes,
      autoCompacted ? compaction.reclaimedBytes : undefined,
      `${c.name}: auto-compaction`,
    );
    assertSummaryNear(
      `${c.name} preview`,
      summarize(current),
      autoCompacted ? compactedSummary : expectedSummary,
    );
    const acc = editor.acceptEdit();
    assert.equal(acc.status, 'accepted');
    const undone = await editor.undoEdit();
    assert.equal(undone.status, 'undone', `${c.name}: undo`);
    assert.deepEqual(current.gltf, base.gltf, `${c.name}: undo restores JSON exactly`);
    assert.deepEqual(
      new Uint8Array(current.bin),
      new Uint8Array(base.bin),
      `${c.name}: undo restores BIN exactly`,
    );
    await editor.dispose();
  }

  // Reference remapping: the full compacted glTF must match on every platform.
  const refsDoc = toDoc(fs.readFileSync(path.join(dir, 'compaction_refs.glb')));
  const refs = compactSceneDocument(refsDoc);
  assert.deepEqual(refs.warnings, [], 'compaction_refs compacts');
  const rg = refs.model.gltf;
  assert.deepEqual(rg.scenes[0].nodes, [0]);
  assert.deepEqual(rg.nodes[0].children, [1, 3]);
  assert.deepEqual(rg.nodes[1].extensions.MSFT_lod.ids, [3]);
  assert.equal(rg.nodes[2].mesh, 0);
  assert.equal(rg.nodes[2].camera, 0);
  assert.equal(rg.nodes[3].extensions.KHR_lights_punctual.light, 0);
  assert.equal(rg.meshes.length, 1);
  assert.deepEqual(
    {...rg.meshes[0].primitives[0], extensions: undefined},
    {attributes: {POSITION: 0}, indices: 1, material: 0, extensions: undefined},
  );
  assert.deepEqual(rg.materials.map((m: any) => m.name), ['Wood', 'WoodLo']);
  assert.deepEqual(rg.materials[0].extensions.MSFT_lod.ids, [1], 'material LOD remapped');
  assert.deepEqual(
    rg.meshes[0].primitives[0].extensions.KHR_materials_variants.mappings[0].material,
    1,
  );
  assert.deepEqual(rg.asset.extras.lights, [{type: 'point', nodeIndex: 3}]);
  assert.deepEqual(rg.accessors.map((a: any) => a.bufferView), [0, 1]);
  assert.deepEqual(rg.bufferViews.map((b: any) => b.byteOffset), [0, 96]);
  assert.deepEqual(rg.animations.map((a: any) => a.name), ['Slide']);
  assert.deepEqual(rg.animations[0].samplers, [{input: 1, output: 0}]);
  assert.equal(rg.animations[0].channels[0].target.node, 3);
  assert.equal(
    rg.animations[0].channels[1].target.extensions.KHR_animation_pointer.pointer,
    '/nodes/3/rotation',
  );
  const ixNodes = rg.extensions.KHR_interactivity.graphs[0].nodes;
  assert.deepEqual(ixNodes[0].configuration.pointer.value, ['/nodes/3/translation']);
  assert.deepEqual(ixNodes[1].values.n.value, [3]);
  assert.deepEqual(ixNodes[2].configuration.nodeIndex.value, [3]);
  assert.deepEqual(ixNodes[3].configuration.animation.value, [0]);
  assert.deepEqual(ixNodes[4].configuration.pointer.value, [
    '/materials/0/pbrMetallicRoughness/baseColorFactor',
  ]);
  assert.deepEqual(ixNodes[5].configuration.pointer.value, ['/meshes/0/weights']);
  assert.equal(refs.reclaimedBytes, 168);
  assert.deepEqual(new Uint8Array(refs.model.bin), new Uint8Array(cubeBin()));
  assertHydratedEquivalent('compaction_refs', refsDoc, refs.model);

  const golden = {
    description:
      'Shared Web/iOS/Android scene edit parity goldens. Regenerate with UPDATE_GOLDEN=1 npm test (three-live/tests/scene_edits_ops_test.ts).',
    tolerance: 1e-5,
    base: summarize(base),
    cases: results,
    compactionRefs: {
      file: 'compaction_refs.glb',
      reclaimedBytes: refs.reclaimedBytes,
      binByteLength: refs.model.bin.byteLength,
      gltf: rg,
    },
  };
  const expectedPath = path.join(dir, 'expected.json');
  if (update) {
    fs.writeFileSync(expectedPath, JSON.stringify(golden, null, 2) + '\n');
  }
  const expected = JSON.parse(fs.readFileSync(expectedPath, 'utf8'));
  assertSummaryNear('base', golden.base, expected.base, expected.tolerance);
  assert.equal(expected.cases.length, results.length, 'golden case count');
  assert.deepEqual(
    JSON.parse(JSON.stringify(golden.compactionRefs)),
    expected.compactionRefs,
    'compaction_refs golden',
  );
  // Hydrating after remove must not resurrect detached nodes.
  for (const [i, c] of GOLDEN_CASES.entries()) {
    if (c.options['op'] !== 'remove') continue;
    const model = prepareSceneEdit(base, null, c.options as any).model;
    const names: string[] = [];
    hydrateGLBDataToThree(model, THREE).scene.traverse((o: any) => {
      if (o.name) names.push(o.name);
    });
    for (const n of expected.cases[i].expected.nodes) {
      if (n.name) assert.ok(names.includes(n.name), `${c.name}: hydrated ${n.name}`);
    }
    const live = new Set(expected.cases[i].expected.nodes.map((n: any) => n.name));
    for (const n of base.gltf.nodes) {
      if (!live.has(n.name)) {
        assert.ok(!names.includes(n.name), `${c.name}: detached ${n.name} not hydrated`);
      }
    }
  }
  for (const [i, r] of results.entries()) {
    const e = expected.cases[i];
    assert.equal(r.name, e.name);
    assert.deepEqual(r.options, e.options, `${r.name}: options`);
    assert.deepEqual(r.warnings, e.warnings, `${r.name}: warnings`);
    assert.deepEqual(r.constraints, e.constraints, `${r.name}: constraints`);
    assertSummaryNear(r.name, r.expected, e.expected, expected.tolerance);
    assertSummaryNear(`${r.name} compacted`, r.compacted, e.compacted, expected.tolerance);
    assert.equal(r.compacted.binByteLength, e.compacted.binByteLength, `${r.name}: compacted BIN`);
    assert.equal(r.compacted.changed, e.compacted.changed, `${r.name}: compacted changed`);
    assert.equal(r.compacted.reclaimedBytes, e.compacted.reclaimedBytes, `${r.name}: reclaimed`);
    assert.equal(r.autoCompacted, e.autoCompacted, `${r.name}: autoCompacted`);
    assert.equal(r.replacement, e.replacement, `${r.name}: replacement`);
  }
}

/** Hydrated three.js graphs match: names, parents, world bounds, materials, textures. */
function assertHydratedEquivalent(label: string, a: GLBData, b: GLBData) {
  const describe = (doc: GLBData) => {
    const out: string[] = [];
    const scene = hydrateGLBDataToThree(doc, THREE).scene;
    scene.updateMatrixWorld(true);
    scene.traverse((o: any) => {
      let line = `${o.name}<${o.parent?.name ?? ''}`;
      if (o.isMesh) {
        const box = new THREE.Box3().setFromObject(o);
        const m = o.material;
        line += ` ${[...box.min.toArray(), ...box.max.toArray()].map((v) => v.toFixed(5))}`;
        line += ` ${m?.name}:${m?.color?.getHexString()}:${m?.metalness}:${m?.roughness}:${Boolean(m?.map)}`;
      }
      out.push(line);
    });
    return out;
  };
  assert.deepEqual(describe(b), describe(a), `${label}: hydrated graph unchanged by compaction`);
}

function toDoc(buf: Uint8Array): GLBData {
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const dv = new DataView(ab);
  const jsonLen = dv.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 20, jsonLen)));
  const binLen = dv.getUint32(20 + jsonLen, true);
  return {gltf, bin: ab.slice(28 + jsonLen, 28 + jsonLen + binLen), lights: []};
}

// ---------------------------------------------------------------------------
// Semantics & safety guards.

function throwsMsg(fn: () => unknown, re: RegExp, label: string) {
  assert.throws(fn, (e: unknown) => re.test(String(e)), label);
}

async function runSemantics() {
  const base = baseFixture();
  const rep = replacementFixture();

  // Append keeps every existing index (nodes, meshes, materials, accessors).
  const appended = prepareSceneEdit(base, rep, {op: 'append', parent: 'Counter'});
  const g = appended.model.gltf;
  for (const k of ['nodes', 'meshes', 'materials', 'accessors', 'bufferViews']) {
    const before = (base.gltf as any)[k];
    assert.deepEqual(
      g[k].slice(0, before.length).map((x: any) => ({...x, children: undefined})),
      before.map((x: any) => ({...x, children: undefined})),
      `append preserves existing ${k}`,
    );
  }
  assert.deepEqual(g.nodes[1].children, [2, 6], 'appended under Counter');
  assert.equal(g.nodes.length, 8, 'Spare (unreachable) pruned');
  assert.equal(g.materials.length, 3, 'Unused material pruned');
  assert.deepEqual(new Uint8Array(appended.model.bin).slice(0, 168), new Uint8Array(base.bin));

  // Default parent = active scene root list; target is an alias for parent.
  const atRoot = prepareSceneEdit(base, rep, {op: 'append'});
  assert.deepEqual(atRoot.model.gltf.scenes[0].nodes, [0, 6]);
  const viaTarget = prepareSceneEdit(base, rep, {op: 'append', target: 'Lamp'});
  assert.deepEqual(viaTarget.model.gltf.nodes[3].children, [4, 6]);
  throwsMsg(
    () => prepareSceneEdit(base, rep, {op: 'append', parent: 'Lamp', target: 'Room'}),
    /single `parent`/,
    'conflicting target/parent',
  );
  throwsMsg(
    () => prepareSceneEdit(base, rep, {op: 'append', parent: 'Nope'}),
    /absent or ambiguous/,
    'missing parent',
  );
  const dup = structuredClone(base);
  dup.gltf.nodes.push({name: 'Counter'});
  dup.gltf.nodes[0].children.push(6);
  throwsMsg(
    () => prepareSceneEdit(dup, rep, {op: 'append', parent: 'Counter'}),
    /absent or ambiguous/,
    'ambiguous parent',
  );

  // Transform validation.
  for (const [transform, re] of [
    [{translation: [0, NaN, 0]}, /translation/],
    [{rotation: [0, 0, 0, 2]}, /unit quaternion/],
    [{scale: [1, 1]}, /scale/],
    [{matrix: new Array(15).fill(0)}, /matrix/],
    [{matrix: new Array(16).fill(0), translation: [0, 0, 0]}, /cannot be combined/],
  ] as const) {
    throwsMsg(
      () => prepareSceneEdit(base, rep, {op: 'append', transform: transform as any}),
      re,
      `invalid transform ${JSON.stringify(transform)}`,
    );
  }
  throwsMsg(
    () => prepareSceneEdit(base, rep, {target: 'Table', replacement: rep, parent: 'Room'} as any),
    /only valid for op 'append'/,
    'parent on replace',
  );

  // Parent guards (skin / instancing / LOD).
  const inst = structuredClone(base);
  inst.gltf.extensionsUsed = ['EXT_mesh_gpu_instancing'];
  inst.gltf.nodes[1].extensions = {EXT_mesh_gpu_instancing: {attributes: {}}};
  throwsMsg(
    () => prepareSceneEdit(inst, rep, {op: 'append', parent: 'Counter'}),
    /Skinned, instanced, LOD/,
    'instanced parent rejected',
  );
  const lod = structuredClone(base);
  lod.gltf.extensionsUsed = ['MSFT_lod'];
  lod.gltf.nodes[5].extensions = {MSFT_lod: {ids: [1]}};
  throwsMsg(
    () => prepareSceneEdit(lod, rep, {op: 'append', parent: 'Counter'}),
    /Skinned, instanced, LOD/,
    'LOD-referenced parent rejected',
  );

  // Name collisions: names kept, warning reported.
  const collide = replacementFixture();
  collide.gltf.nodes[0].name = 'Lamp';
  const collided = prepareSceneEdit(base, collide, {op: 'append'});
  assert.equal(collided.model.gltf.nodes[6].name, 'Lamp');
  assert.equal(collided.warnings.length, 1);
  assert.match(collided.warnings[0], /"Lamp" duplicates an existing node/);

  // Constraints on append: maxBounds/matchMaterialOf graded, preserve* ignored.
  const graded = prepareSceneEdit(base, rep, {
    op: 'append',
    parent: 'Counter',
    copyMaterialFrom: 'Lamp',
    constraints: {maxBounds: [1, 1, 1], matchMaterialOf: 'LampShade', preserveHeight: true},
  });
  assert.deepEqual(graded.constraints, [
    {name: 'maxBounds', passed: true},
    {name: 'matchMaterialOf', passed: true},
  ]);
  assert.deepEqual(graded.warnings, [`Constraint "preserveHeight" is ignored for op 'append'`]);
  const tooBig = prepareSceneEdit(base, rep, {
    op: 'append',
    transform: {scale: [100, 100, 100]},
    constraints: {maxBounds: [1, 1, 1]},
  });
  assert.deepEqual(tooBig.constraints, [{name: 'maxBounds', passed: false}]);

  // Remove: detach-only (indices stable), guards, warnings.
  const removed = prepareSceneEdit(base, null, {op: 'remove', target: 'Lamp'});
  assert.equal(removed.model.gltf.nodes.length, base.gltf.nodes.length);
  assert.deepEqual(removed.model.gltf.nodes[0].children, [1, 5]);
  assert.deepEqual(removed.warnings, []);
  throwsMsg(
    () => prepareSceneEdit(removed.model, null, {op: 'remove', target: 'Lamp'}),
    /not attached/,
    'removing a detached node',
  );
  // Remove-then-append with the same name resolves to the attached node.
  const readded = prepareSceneEdit(removed.model, collide, {op: 'append', parent: 'Room'});
  assert.deepEqual(readded.warnings, [], 'detached names do not collide');
  const reRemoved = prepareSceneEdit(readded.model, null, {op: 'remove', target: 'Lamp'});
  assert.deepEqual(reRemoved.model.gltf.nodes[0].children, [1, 5]);
  throwsMsg(
    () => prepareSceneEdit(base, rep as any, {op: 'remove', target: 'Lamp', replacement: rep} as any),
    /does not take a replacement/,
    'remove with replacement',
  );
  throwsMsg(
    () => prepareSceneEdit(base, null, {op: 'remove'} as any),
    /needs a target/,
    'remove without target',
  );
  const anim = structuredClone(base);
  anim.gltf.animations = [
    {
      samplers: [{input: 0, output: 0}],
      channels: [{sampler: 0, target: {node: 4, path: 'translation'}}],
    },
  ];
  throwsMsg(
    () => prepareSceneEdit(anim, null, {op: 'remove', target: 'Lamp'}),
    /Skinned, instanced, LOD, or animated/,
    'animated descendant rejected',
  );
  const ptr = structuredClone(base);
  ptr.gltf.extensionsUsed = ['KHR_interactivity'];
  ptr.gltf.extensions = {
    KHR_interactivity: {
      graphs: [
        {
          nodes: [
            {op: 'pointer/set', configuration: {pointer: {value: ['/nodes/4/translation']}}},
          ],
        },
      ],
    },
  };
  throwsMsg(
    () => prepareSceneEdit(ptr, null, {op: 'remove', target: 'Lamp'}),
    /KHR_interactivity/,
    'interactivity pointer into removed subtree rejected',
  );
  assert.doesNotThrow(
    () => prepareSceneEdit(ptr, null, {op: 'remove', target: 'Table'}),
    'unrelated interactivity pointer allowed',
  );
  const hit = structuredClone(base);
  hit.gltf.extensionsUsed = ['KHR_interactivity'];
  hit.gltf.extensions = {
    KHR_interactivity: {
      graphs: [{nodes: [{op: 'event/onSelect', configuration: {nodeIndex: {value: [3]}}}]}],
    },
  };
  throwsMsg(
    () => prepareSceneEdit(hit, null, {op: 'remove', target: 'Lamp'}),
    /KHR_interactivity/,
    'interactivity hit node rejected',
  );
  const skin = structuredClone(base);
  skin.gltf.skins = [{joints: [4]}];
  throwsMsg(
    () => prepareSceneEdit(skin, null, {op: 'remove', target: 'Lamp'}),
    /skin joints/,
    'skin joint rejected',
  );
  const all = prepareSceneEdit(base, null, {op: 'remove', target: ['Lamp', 'Table', 'Counter']});
  assert.deepEqual(all.warnings, ['Removal leaves the active scene without meshes']);
  throwsMsg(
    () => prepareSceneEdit(base, null, {op: 'remove', target: ['Lamp', 'LampShade']}),
    /Overlapping/,
    'overlapping remove targets',
  );
  throwsMsg(
    () => prepareSceneEdit(base, rep, {op: 'bogus', target: 'Lamp'} as any),
    /Unknown edit op/,
    'unknown op',
  );

  // Exact cross-platform error strings.
  throwsMsg(
    () => prepareSceneEdit(base, rep, {op: 'append', parent: 'Nope'}),
    /^Error: Target "Nope" is absent or ambiguous$/,
    'exact missing-name message',
  );
  throwsMsg(
    () => prepareSceneEdit(removed.model, rep, {target: 'Lamp', replacement: rep}),
    /^Error: Target "Lamp" is not attached to a scene$/,
    'replace on a detached node',
  );
  // Shear / projection / quaternion normalization.
  const rotated = replacementFixture();
  rotated.gltf.nodes[0].rotation = [0, 0.3826834323650898, 0, 0.9238795325112867];
  throwsMsg(
    () => prepareSceneEdit(base, rotated, {op: 'append', transform: {scale: [3, 1, 1]}}),
    /would shear/,
    'shearing composition rejected',
  );
  throwsMsg(
    () =>
      prepareSceneEdit(base, rep, {
        op: 'append',
        transform: {matrix: [1, 0, 0, 0.5, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]},
      }),
    /affine TRS matrix/,
    'projective matrix rejected',
  );
  const spareRot = prepareSceneEdit(base, rep, {
    op: 'append',
    replacementTarget: 'Spare',
    transform: {rotation: [0, 0, 0, 1.0009]},
  });
  assert.deepEqual(spareRot.model.gltf.nodes[6].rotation, [0, 0, 0, 1], 'quaternion normalized');
  // Invalid active scene index fails instead of writing holes.
  const badScene = structuredClone(base);
  badScene.gltf.scene = 3;
  throwsMsg(
    () => prepareSceneEdit(badScene, rep, {op: 'append'}),
    /Invalid active scene/,
    'invalid active scene',
  );
  // Malformed replacement bufferView range cannot alias the base BIN.
  const evil = replacementFixture();
  evil.gltf.bufferViews[0].byteOffset = -168;
  throwsMsg(
    () => prepareSceneEdit(base, evil, {op: 'append'}),
    /Invalid bufferView byte range/,
    'negative replacement bufferView offset',
  );
  // Replace on a scene-less base and bad replacement roots fail cleanly.
  const sceneless = structuredClone(base);
  delete sceneless.gltf.scenes;
  delete sceneless.gltf.scene;
  throwsMsg(
    () => prepareSceneEdit(sceneless, rep, {target: 'Table', replacement: rep}),
    /^Error: Invalid node reference$/,
    'replace on a scene-less base',
  );
  for (const badRoot of [-6, 99]) {
    const badRep = replacementFixture();
    badRep.gltf.scenes[0].nodes = [badRoot];
    throwsMsg(
      () => prepareSceneEdit(base, badRep, {target: 'Table', replacement: badRep}),
      /^Error: Invalid node reference$/,
      `replacement root ${badRoot}`,
    );
  }
  // Malformed TRS outside the edited subtree does not block an edit (NaN only there).
  const shortTrs = structuredClone(base);
  shortTrs.gltf.nodes[2].rotation = [0, 0];
  assert.doesNotThrow(() => prepareSceneEdit(shortTrs, rep, {op: 'append', parent: 'Counter'}));

  // Repeated replace stays bounded (compaction reclaims the old subtree).
  let cycled: GLBData = base;
  const sizes: number[] = [];
  for (let k = 0; k < 6; k++) {
    cycled = prepareSceneEdit(cycled, rep, {target: 'Table', replacement: rep}).model;
    sizes.push(cycled.bin.byteLength, cycled.gltf.nodes.length);
  }
  assert.deepEqual(sizes.slice(2), sizes.slice(0, sizes.length - 2), 'replace does not grow');

  // SceneEditor: receipts, reject, multi-step undo.
  let current: GLBData = base;
  const host = {
    getLoadedModel: () => current,
    async loadModel(m: GLBData) {
      current = m;
    },
  };
  const editor = new SceneEditor(host);
  const p1 = await editor.previewEdit({op: 'append', parent: 'Counter', replacement: rep});
  assert.deepEqual(p1.targets, ['Counter']);
  assert.equal(p1.op, 'append');
  const r1 = await editor.rejectEdit();
  assert.equal(r1.status, 'rejected');
  assert.deepEqual(current.gltf, base.gltf);
  await editor.previewEdit({op: 'append', replacement: rep});
  editor.acceptEdit();
  const afterAppend = current;
  const p2 = await editor.previewEdit({op: 'remove', target: 'Lamp'});
  assert.deepEqual(p2.targets, ['Lamp']);
  assert.equal(p2.op, 'remove');
  editor.acceptEdit();
  assert.equal(summarize(current).nodes.some((n) => n.name === 'Lamp'), false);
  await editor.undoEdit();
  assert.deepEqual(current.gltf, afterAppend.gltf, 'undo of remove restores it exactly');
  await editor.undoEdit();
  assert.deepEqual(current.gltf, base.gltf, 'undo of append removes it');
  const bad = await editor.previewEdit({op: 'remove', target: 'Nope'});
  assert.equal(bad.status, 'rejected');
  assert.match(bad.errors[0], /absent or ambiguous/);
  await editor.dispose();

  // editSandboxedNode: op/parent/transform, remove without script.
  const fakeSandbox = {
    async compile() {
      return {glbData: rep};
    },
    hydrate(model: GLBData) {
      return {glbData: model};
    },
  };
  const currentScene = {glbData: base} as any;
  const sAppend = await editSandboxedNode(
    fakeSandbox as any,
    currentScene,
    {op: 'append', parent: 'Counter', transform: {translation: [0, 1, 0]}, replacementScript: 'x'},
    {},
  );
  assert.equal(sAppend.receipt.applied, true);
  assert.deepEqual(sAppend.receipt.targets, ['Counter']);
  assert.equal(sAppend.receipt.op, 'append');
  assert.deepEqual((sAppend.scene as any).glbData.gltf.nodes[1].children, [2, 6]);
  const sRemove = await editSandboxedNode(
    fakeSandbox as any,
    currentScene,
    {op: 'remove', target: 'Lamp'},
    {},
  );
  assert.deepEqual(sRemove.receipt.targets, ['Lamp']);
  assert.deepEqual((sRemove.scene as any).glbData.gltf.nodes[0].children, [1, 5]);
  await assert.rejects(
    editSandboxedNode(
      fakeSandbox as any,
      currentScene,
      {op: 'remove', target: 'Lamp', replacementScript: 'x'} as any,
      {},
    ),
    /does not take/,
  );
}

// ---------------------------------------------------------------------------
// Multi-target edits, compaction (explicit + automatic), and bounded growth.

async function runCompaction() {
  const base = baseFixture();
  const rep = replacementFixture();

  // Multi-target replace/remove (receipts list every target).
  const multi = prepareSceneEdit(base, rep, {target: ['Table', 'Lamp'], replacement: rep});
  const ms = summarize(multi.model);
  assert.deepEqual(
    ms.nodes.filter((n) => n.name === 'HotPad').length,
    2,
    'each target gets its own copy',
  );
  throwsMsg(
    () => prepareSceneEdit(base, rep, {target: ['Lamp', 'LampShade'], replacement: rep}),
    /^Error: Overlapping edit targets$/,
    'overlapping replace targets',
  );
  throwsMsg(
    () => prepareSceneEdit(base, rep, {op: 'append', target: ['Lamp', 'Table']} as any),
    /single `parent`/,
    'append takes one parent',
  );

  // Fail closed: unprovable references leave the document untouched.
  const refs = compactionRefsFixture();
  const dangling = structuredClone(refs);
  dangling.gltf.extensions.KHR_interactivity.graphs[0].nodes.push({
    op: 'pointer/get',
    configuration: {pointer: {value: ['/nodes/4/translation']}},
  });
  const skipped = compactSceneDocument(dangling);
  assert.equal(skipped.compacted, false);
  assert.equal(skipped.model, dangling, 'input returned as is');
  assert.deepEqual(skipped.warnings, [
    'Compaction skipped: Edit detaches resource referenced by pointer',
  ]);
  const dynamic = structuredClone(refs);
  dynamic.gltf.extensions.KHR_interactivity.graphs[0].nodes[1].values.n = {
    node: 0,
    socket: 'value',
  };
  assert.deepEqual(compactSceneDocument(dynamic).warnings, [
    'Compaction skipped: Dynamic interactivity reference cannot be remapped',
  ]);
  const sceneless = structuredClone(base);
  delete sceneless.gltf.scenes;
  delete sceneless.gltf.scene;
  assert.deepEqual(compactSceneDocument(sceneless).warnings, [
    'Compaction skipped: Document has no scenes',
  ]);
  const noop = compactSceneDocument(base);
  assert.equal(noop.reclaimedBytes, 0);
  assert.equal(noop.compacted, false, 'already compact');
  assert.equal(noop.model, base, 'already compact: input returned');
  assert.deepEqual(noop.warnings, []);

  // GLBData side channels (lights, raw images) are never mutated in place.
  const withLights = (): GLBData => {
    const d = compactionRefsFixture();
    d.lights = [{nodeIndex: 5} as any];
    d.rawImages = [null, {width: 1, height: 1, data: new Uint8Array(4)} as any];
    d.gltf.images = [{uri: 'a.png'}, {mimeType: 'image/png'}];
    return d;
  };
  const lit = withLights();
  const litOut = compactSceneDocument(lit);
  assert.equal(litOut.compacted, true);
  assert.deepEqual(lit.lights, [{nodeIndex: 5}], 'input lights untouched on success');
  assert.deepEqual(litOut.model.lights, [{nodeIndex: 3}]);
  assert.equal(litOut.model.rawImages!.length, 0, 'unreferenced raw images dropped');
  assert.equal(lit.rawImages!.length, 2, 'input raw images untouched');
  const litSkip = withLights();
  litSkip.gltf.extensions.KHR_interactivity.graphs[0].nodes.push({
    op: 'pointer/get',
    configuration: {pointer: {value: ['/nodes/4/translation']}},
  });
  assert.equal(compactSceneDocument(litSkip).compacted, false);
  assert.deepEqual(litSkip.lights, [{nodeIndex: 5}], 'input lights untouched on skip');
  const litBelow = withLights();
  const below = autoCompactSceneDocument(litBelow, {minWastedRatio: 0.99}, []);
  assert.equal(below[0], litBelow, 'below threshold: input kept');
  assert.deepEqual(litBelow.lights, [{nodeIndex: 5}], 'input lights untouched below threshold');
  {
    let shown: GLBData = withLights();
    const installed = shown;
    const ed = new SceneEditor({
      getLoadedModel: () => shown,
      async loadModel(m: GLBData) {
        shown = m;
      },
    });
    const pr = await ed.previewEdit({op: 'remove', target: 'CounterTop'});
    assert.deepEqual(pr.errors, []);
    assert.ok(pr.reclaimedBytes, 'remove preview auto-compacts the refs fixture');
    await ed.rejectEdit();
    assert.deepEqual(shown.lights, [{nodeIndex: 5}], 'restored model lights exact');
    assert.deepEqual(shown.gltf, installed.gltf);
    assert.deepEqual(installed.lights, [{nodeIndex: 5}], 'preview -> reject keeps lights exact');
    await ed.dispose();
  }
  assert.throws(
    () => autoCompactSceneDocument(base, {minWastedBytes: Infinity}, []),
    /Invalid autoCompact threshold/,
  );

  // Material MSFT_lod and MOZ_hubs node links.
  const hubs = compactionRefsFixture();
  hubs.gltf.extensionsUsed.push('MOZ_hubs_components');
  hubs.gltf.nodes[2].extensions = {
    MOZ_hubs_components: {link: {target: {__mhc_link_type: 'node', index: 5}}},
  };
  assert.deepEqual(compactSceneDocument(hubs).warnings, [
    'Compaction skipped: Unsupported MOZ_hubs_components node link',
  ]);
  const sceneHubs = compactionRefsFixture();
  sceneHubs.gltf.extensionsUsed.push('MOZ_hubs_components');
  sceneHubs.gltf.scenes[0].extensions = {
    MOZ_hubs_components: {link: {__mhc_link_type: 'node', index: 5}},
  };
  assert.deepEqual(compactSceneDocument(sceneHubs).warnings, [
    'Compaction skipped: Unsupported MOZ_hubs_components node link',
  ]);
  // Aliased bufferViews would be repacked twice: never grow the BIN.
  const aliased = structuredClone(base);
  aliased.bin = base.bin;
  aliased.gltf.bufferViews.push({buffer: 0, byteOffset: 0, byteLength: 96});
  aliased.gltf.accessors.push({...aliased.gltf.accessors[0], bufferView: 2});
  aliased.gltf.meshes[1].primitives[0].attributes.POSITION = 2;
  const grown = compactSceneDocument(aliased);
  assert.equal(grown.compacted, false);
  assert.equal(grown.model, aliased);
  assert.deepEqual(grown.warnings, ['Compaction skipped: Compaction would grow the BIN']);
  const lodMat = structuredClone(compactionRefsFixture());
  lodMat.bin = compactionRefsFixture().bin;
  lodMat.gltf.materials[1].extensions.MSFT_lod.ids = [7];
  assert.deepEqual(compactSceneDocument(lodMat).warnings, [
    'Compaction skipped: Detached MSFT_lod material',
  ]);

  // The cheap estimate skips the full measurement (and its warnings).
  const noisy = structuredClone(base);
  noisy.bin = base.bin;
  noisy.gltf.extensionsUsed = ['KHR_interactivity'];
  noisy.gltf.extensions = {
    KHR_interactivity: {
      graphs: [{nodes: [{op: 'pointer/set', configuration: {pointer: {value: ['/nodes/{n}/scale']}}, values: {n: {node: 0, socket: 'value'}}}]}],
    },
  };
  const noisyWarn: string[] = [];
  const appendedNoisy = prepareSceneEdit(noisy, rep, {op: 'append', parent: 'Counter'}).model;
  assert.equal(autoCompactSceneDocument(appendedNoisy, true, noisyWarn)[0], appendedNoisy);
  assert.deepEqual(noisyWarn, [], 'no "Compaction skipped" noise when nothing is reclaimable');

  // SceneEditor.compact(): explicit, not an undo step, undo stays byte-exact.
  let current: GLBData = base;
  const host = {
    getLoadedModel: () => current,
    async loadModel(m: GLBData) {
      current = m;
    },
  };
  const manual = new SceneEditor(host, {autoCompact: false});
  await manual.previewEdit({op: 'append', parent: 'Counter', replacement: rep});
  const busy = await manual.compact();
  assert.equal(busy.status, 'rejected');
  assert.deepEqual(busy.errors, ['Accept or reject the active preview before compacting']);
  manual.acceptEdit();
  const pv = await manual.previewEdit({op: 'remove', target: 'HotPad'});
  assert.equal(pv.reclaimedBytes, undefined, 'autoCompact: false never compacts');
  manual.acceptEdit();
  const beforeRemove = summarize(current);
  assert.equal(beforeRemove.rawNodeCount, 8, 'detached HotPad kept');
  let loads = 0;
  const countingHost = {
    getLoadedModel: () => current,
    async loadModel(m: GLBData) {
      loads++;
      current = m;
    },
  };
  const idle = new SceneEditor(countingHost);
  const saved = current;
  current = base;
  const idleRc = await idle.compact();
  assert.equal(idleRc.applied, false, 'compact() on a compact doc is a no-op');
  assert.equal(idleRc.reclaimedBytes, 0);
  assert.equal(loads, 0, 'no host reload');
  await idle.dispose();
  current = saved;
  const cr = await manual.compact();
  assert.equal(cr.status, 'accepted');
  assert.equal(cr.op, 'compact');
  assert.equal(cr.applied, true);
  assert.equal(cr.reclaimedBytes, 176);
  assert.equal(cr.undoDepth, 2, 'compaction does not push an undo step');
  assert.equal(summarize(current).rawNodeCount, 6);
  assertSummaryNear('compact()', summarize(current), {...beforeRemove, rawNodeCount: undefined});
  await manual.undoEdit();
  assert.equal(summarize(current).nodes.filter((n) => n.name === 'HotPad').length, 1);
  await manual.undoEdit();
  assert.deepEqual(current.gltf, base.gltf, 'undo restores the base JSON exactly');
  assert.deepEqual(new Uint8Array(current.bin), new Uint8Array(base.bin));
  await manual.dispose();
  assert.throws(
    () => new SceneEditor(host, {autoCompact: {minWastedRatio: -1}}),
    /Invalid autoCompact threshold/,
  );

  // 50 append/remove/undo cycles stay bounded with the default auto-compaction.
  const runCycles = async (autoCompact: boolean) => {
    current = base;
    const editor = new SceneEditor(host, {autoCompact});
    let maxBin = 0;
    let maxNodes = 0;
    for (let k = 0; k < 50; k++) {
      await editor.previewEdit({op: 'append', parent: 'Counter', replacement: rep});
      editor.acceptEdit();
      await editor.previewEdit({op: 'remove', target: 'HotPad'});
      editor.acceptEdit();
      await editor.undoEdit();
      const r = await editor.previewEdit({op: 'remove', target: 'HotPad'});
      assert.deepEqual(r.errors, []);
      editor.acceptEdit();
      maxBin = Math.max(maxBin, current.bin.byteLength);
      maxNodes = Math.max(maxNodes, current.gltf.nodes.length);
    }
    assertSummaryNear(`cycles autoCompact=${autoCompact}`, summarize(current), {
      ...summarize(base),
      rawNodeCount: undefined,
    });
    await editor.dispose();
    return {maxBin, maxNodes};
  };
  const bounded = await runCycles(true);
  assert.ok(bounded.maxBin <= 2 * (168 + 176), `bounded BIN ${bounded.maxBin}`);
  assert.ok(bounded.maxNodes <= 6 + 2, `bounded nodes ${bounded.maxNodes}`);
  const unbounded = await runCycles(false);
  assert.ok(unbounded.maxBin >= 168 + 50 * 176, `uncompacted grows ${unbounded.maxBin}`);

  // Sandbox edits auto-compact too (opt out with autoCompact: false).
  const fakeSandbox = {
    async compile() {
      return {glbData: rep};
    },
    hydrate(model: GLBData) {
      return {glbData: model};
    },
  };
  const appended = prepareSceneEdit(base, rep, {op: 'append', parent: 'Counter'}).model;
  const sRemove = await editSandboxedNode(
    fakeSandbox as any,
    {glbData: appended} as any,
    {op: 'remove', target: 'HotPad'},
    {},
  );
  assert.equal(sRemove.receipt.reclaimedBytes, 176);
  assert.equal((sRemove.scene as any).glbData.gltf.nodes.length, 6);
  const sKeep = await editSandboxedNode(
    fakeSandbox as any,
    {glbData: appended} as any,
    {op: 'remove', target: 'HotPad', autoCompact: false},
    {},
  );
  assert.equal(sKeep.receipt.reclaimedBytes, undefined);
  assert.equal((sKeep.scene as any).glbData.gltf.nodes.length, 8);
}

async function main() {
  await runSemantics();
  await runCompaction();
  await runGoldenParity();
  console.log('scene_edits_ops_test: all tests passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
