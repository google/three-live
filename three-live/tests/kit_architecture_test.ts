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

import {
  architectureKitPlugin,
  installArchitectureKit,
  MAX_ARCH_OPENINGS,
  MAX_ARCH_PICKETS,
  MAX_ARCH_SEGMENTS,
  MAX_ARCH_STEPS,
} from '../src/kit-architecture';
import {getSharedRegistry} from '../src/plugin';
import {mat3NormalFromMat4, mat4Create, resolveNodeWorldMatrices} from '../src/math';
import {InteractivityVM} from '../src/plugins/interactivity';
import {
  BufferAttribute,
  BufferGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Scene,
  THREE,
  Vector3,
} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail = ''): void {
  if (cond) {
    console.log(`   ✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

interface MeshAuditStats {
  vertexCount: number;
  triangleCount: number;
  signedVolume: number;
  unmatchedHalfEdges: number;
  duplicateHalfEdges: number;
  flippedNormalTris: number;
}

/**
 * Audits a generated BufferGeometry for:
 * 1. Finite positions, unit normals, finite UVs, and in-range indices
 * 2. Strictly positive 3D signed volume (Divergence Theorem outward CCW check)
 * 3. Geometric face-normal vs. vertex-normal alignment (`dot(fn, vn) > 0.05`)
 * 4. Watertight 2-manifold half-edge pairing check
 */
function auditGeometry(
  geom: any,
  label: string,
  opts: {expectWatertight?: boolean; minVolume?: number} = {},
): MeshAuditStats {
  const posAttr = geom?.getAttribute?.('position');
  const nrmAttr = geom?.getAttribute?.('normal');
  const uvAttr = geom?.getAttribute?.('uv');
  const idxAttr = geom?.index;

  if (!posAttr || !nrmAttr || !uvAttr || !idxAttr) {
    assert(false, `${label}: missing position/normal/uv/index attribute`);
    return {
      vertexCount: 0,
      triangleCount: 0,
      signedVolume: 0,
      unmatchedHalfEdges: -1,
      duplicateHalfEdges: -1,
      flippedNormalTris: -1,
    };
  }

  const pos = posAttr.array as Float32Array;
  const nrm = nrmAttr.array as Float32Array;
  const uv = uvAttr.array as Float32Array;
  const idx = idxAttr.array as Uint16Array | Uint32Array;

  const vCount = pos.length / 3;
  const triCount = idx.length / 3;

  let allFinite = vCount > 0 && triCount > 0 && idx.length % 3 === 0;
  for (let i = 0; i < pos.length && allFinite; i++) {
    if (!Number.isFinite(pos[i])) allFinite = false;
  }
  for (let i = 0; i < uv.length && allFinite; i++) {
    if (!Number.isFinite(uv[i])) allFinite = false;
  }

  let badNormals = 0;
  for (let i = 0; i < vCount; i++) {
    const nx = nrm[i * 3];
    const ny = nrm[i * 3 + 1];
    const nz = nrm[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(len) || Math.abs(len - 1) > 2e-2) {
      badNormals++;
    }
  }

  let outOfBoundsIdx = 0;
  let zeroAreaTris = 0;
  let flippedNormalTris = 0;
  let signedVol6 = 0;

  const keyOf = (vi: number): string => {
    const q = 1e5;
    const x = Math.round(pos[vi * 3] * q);
    const y = Math.round(pos[vi * 3 + 1] * q);
    const z = Math.round(pos[vi * 3 + 2] * q);
    return `${x},${y},${z}`;
  };
  const halfEdges = new Map<string, number>();

  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t];
    const b = idx[t + 1];
    const c = idx[t + 2];
    if (a >= vCount || b >= vCount || c >= vCount) {
      outOfBoundsIdx++;
      continue;
    }
    const ax = pos[a * 3],
      ay = pos[a * 3 + 1],
      az = pos[a * 3 + 2];
    const bx = pos[b * 3],
      by = pos[b * 3 + 1],
      bz = pos[b * 3 + 2];
    const cx = pos[c * 3],
      cy = pos[c * 3 + 1],
      cz = pos[c * 3 + 2];

    const abx = bx - ax,
      aby = by - ay,
      abz = bz - az;
    const acx = cx - ax,
      acy = cy - ay,
      acz = cz - az;
    const fnx = aby * acz - abz * acy;
    const fny = abz * acx - abx * acz;
    const fnz = abx * acy - aby * acx;
    const area2 = Math.hypot(fnx, fny, fnz);
    if (area2 <= 1e-13) {
      zeroAreaTris++;
      continue;
    }
    signedVol6 +=
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);

    const vnx = (nrm[a * 3] + nrm[b * 3] + nrm[c * 3]) / 3;
    const vny = (nrm[a * 3 + 1] + nrm[b * 3 + 1] + nrm[c * 3 + 1]) / 3;
    const vnz = (nrm[a * 3 + 2] + nrm[b * 3 + 2] + nrm[c * 3 + 2]) / 3;
    const dot = (fnx * vnx + fny * vny + fnz * vnz) / area2;
    if (dot < 0.05) {
      flippedNormalTris++;
    }

    if (opts.expectWatertight) {
      const ka = keyOf(a);
      const kb = keyOf(b);
      const kc = keyOf(c);
      if (ka !== kb && kb !== kc && kc !== ka) {
        for (const [u, v] of [
          [ka, kb],
          [kb, kc],
          [kc, ka],
        ]) {
          const hk = `${u}->${v}`;
          halfEdges.set(hk, (halfEdges.get(hk) ?? 0) + 1);
        }
      }
    }
  }

  let unmatchedHalfEdges = 0;
  let duplicateHalfEdges = 0;
  if (opts.expectWatertight) {
    for (const [hk, count] of halfEdges.entries()) {
      if (count > 1) duplicateHalfEdges += count - 1;
      const [u, v] = hk.split('->');
      const rev = halfEdges.get(`${v}->${u}`) ?? 0;
      if (rev !== count) unmatchedHalfEdges += Math.abs(count - rev);
    }
  }

  const signedVolume = signedVol6 / 6;
  const minVol = opts.minVolume ?? 1e-6;

  assert(
    allFinite &&
      badNormals === 0 &&
      outOfBoundsIdx === 0 &&
      zeroAreaTris === 0 &&
      flippedNormalTris === 0 &&
      signedVolume > minVol &&
      (!opts.expectWatertight ||
        (unmatchedHalfEdges === 0 && duplicateHalfEdges === 0)),
    `${label} (${vCount}v, ${triCount}t, vol=${signedVolume.toExponential(2)})`,
    `finite=${allFinite}, badNrm=${badNormals}, oob=${outOfBoundsIdx}, zeroTri=${zeroAreaTris}, flipNrm=${flippedNormalTris}, vol=${signedVolume}, openHE=${unmatchedHalfEdges}, dupHE=${duplicateHalfEdges}`,
  );

  return {
    vertexCount: vCount,
    triangleCount: triCount,
    signedVolume,
    unmatchedHalfEdges,
    duplicateHalfEdges,
    flippedNormalTris,
  };
}

console.log(
  '=== Running kit_architecture_test.ts (Architecture / AEC Kit Audit) ===',
);

// 1. Plugin registration & namespace attachment
architectureKitPlugin.onRegister?.();
// tslint:disable-next-line:no-any Dynamic kit attachment on THREE proxy prior to Stage 6 d.ts merge.
const Arch = (THREE as any).Architecture;
const regNs = getSharedRegistry().authorNamespace ?? {};
assert(
  Boolean(
    Arch &&
      Arch.WallGeometry &&
      architectureKitPlugin.name === 'kit-architecture' &&
      !('Arch' in regNs) &&
      !('WallGeometry' in regNs),
  ),
  'architectureKitPlugin attaches strictly scoped THREE.Architecture with zero aliases or root THREE leaks',
);
assert(
  MAX_ARCH_STEPS === 128 &&
    MAX_ARCH_OPENINGS === 64 &&
    MAX_ARCH_PICKETS === 256 &&
    MAX_ARCH_SEGMENTS === 128,
  'exported quota constants match THREE.Architecture limits',
);
assert(
  Object.isFrozen(Arch) && Object.isFrozen(Arch.WallGeometry.prototype),
  'THREE.Architecture and geometry prototypes are frozen against sandbox mutation',
);

// 2. IBC stair code calculator
const stairSpec = Arch.codeStairSpec(3.0, 0.178, 0.28);
assert(
  stairSpec.steps === 17 &&
    stairSpec.riserHeight <= 0.178 &&
    Math.abs(stairSpec.totalRise - 3.0) < 1e-9 &&
    Math.abs(stairSpec.totalRun - 16 * 0.28) < 1e-9 &&
    stairSpec.ibcCompliant === true,
  'codeStairSpec(3.0) computes IBC 7-11 compliant 17-riser stair layout',
);

// 3. Audit all 8 architectural geometries & sub-modes
// 3a. WallGeometry (plain, multi-opening with arched door & windows, baseboards & cornices)
const plainWall = new Arch.WallGeometry({
  length: 4.0,
  height: 2.8,
  thickness: 0.2,
});
auditGeometry(plainWall, 'WallGeometry (plain 4x2.8m)', {
  expectWatertight: true,
});

const facadeWall = new Arch.WallGeometry({
  length: 6.0,
  height: 3.2,
  thickness: 0.24,
  baseboardHeight: 0.12,
  corniceHeight: 0.14,
  openings: [
    {x: -1.8, sillHeight: 0.9, width: 1.1, height: 1.4, arch: 'pointed'},
    {x: 0, sillHeight: 0, width: 1.0, height: 2.2, arch: 'semicircular'},
    {x: 1.8, sillHeight: 0.9, width: 1.1, height: 1.4, arch: 'segmental'},
  ],
});
auditGeometry(
  facadeWall,
  'WallGeometry (6m facade + arched door + pointed/segmental windows + segmented baseboard + cornice)',
  {expectWatertight: true},
);

// 3a-2. SlabGeometry (plain + stairwell/skylight cutouts across origins)
auditGeometry(
  new Arch.SlabGeometry({
    width: 8,
    depth: 6,
    thickness: 0.22,
    openings: [
      {shape: 'rect', x: -1.8, z: 0.8, width: 1.2, depth: 2.8},
      {shape: 'circle', x: 2.0, z: -1.0, radius: 0.85},
    ],
  }),
  'SlabGeometry (8x6m floor slab + stairwell & circular skylight cutouts)',
  {expectWatertight: true},
);

// 3b. StaircaseGeometry (straight solid, straight open-stringer, l-shape R/L, u-shape R/L, spiral R/L)
auditGeometry(
  new Arch.StaircaseGeometry({
    mode: 'straight',
    rise: 2.8,
    width: 1.1,
    solid: true,
  }),
  'StaircaseGeometry (straight solid)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.StaircaseGeometry({
    mode: 'straight',
    rise: 2.8,
    width: 1.1,
    solid: false,
  }),
  'StaircaseGeometry (straight open stringers)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.StaircaseGeometry({
    mode: 'l-shape',
    turn: 'left',
    rise: 3.0,
    width: 1.05,
  }),
  'StaircaseGeometry (l-shape left-turn with landing)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.StaircaseGeometry({
    mode: 'u-shape',
    turn: 'left',
    rise: 3.0,
    width: 1.05,
  }),
  'StaircaseGeometry (u-shape left switchback)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.StaircaseGeometry({
    mode: 'spiral',
    turn: 'left',
    rise: 3.0,
    width: 0.9,
    turns: 1.25,
  }),
  'StaircaseGeometry (spiral 1.25 turns left)',
  {expectWatertight: true},
);

// 3c. RoofGeometry (gable solid & vaulted, hip rectangular & square pyramid, shed, mansard, gambrel, flat-parapet)
auditGeometry(
  new Arch.RoofGeometry({
    style: 'gable',
    width: 6,
    depth: 8,
    pitchDeg: 32,
    solid: true,
  }),
  'RoofGeometry (gable solid)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.RoofGeometry({
    style: 'gable',
    width: 6,
    depth: 8,
    pitchDeg: 32,
    solid: false,
  }),
  'RoofGeometry (gable vaulted shell)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.RoofGeometry({style: 'hip', width: 6, depth: 9, pitchDeg: 30}),
  'RoofGeometry (hip rectangular)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.RoofGeometry({style: 'hip', width: 5, depth: 5, pitchDeg: 35}),
  'RoofGeometry (hip square pyramid)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.RoofGeometry({style: 'shed', width: 5, depth: 6, pitchDeg: 18}),
  'RoofGeometry (shed mono-pitch)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.RoofGeometry({style: 'mansard', width: 6, depth: 8, height: 2.4}),
  'RoofGeometry (mansard dual-pitch)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.RoofGeometry({
    style: 'gambrel',
    width: 6,
    depth: 8,
    height: 2.6,
    solid: false,
  }),
  'RoofGeometry (gambrel vaulted barn roof)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.RoofGeometry({
    style: 'flat-parapet',
    width: 7,
    depth: 9,
    height: 0.85,
  }),
  'RoofGeometry (flat-parapet commercial roof)',
  {expectWatertight: true},
);

// 3d. DoorGeometry (all 10 leaf styles + all 5 operations + hardware & handing)
for (const style of [
  'flush',
  'panel-1',
  'panel-2',
  'panel-4',
  'panel-6',
  'vision-lite',
  'half-lite',
  'french',
  'louvered',
  'arched',
] as const) {
  auditGeometry(
    new Arch.DoorGeometry({
      style,
      width: 0.95,
      height: 2.1,
      handle:
        style === 'vision-lite'
          ? 'push-bar'
          : style === 'panel-6'
            ? 'knob'
            : 'lever',
      openAngleDeg: style === 'panel-4' ? 45 : 0,
    }),
    `DoorGeometry (swing ${style})`,
    {expectWatertight: true},
  );
}
auditGeometry(
  new Arch.DoorGeometry({
    style: 'french',
    operation: 'swing',
    leaves: 2,
    width: 1.7,
    openFraction: 0.5,
  }),
  'DoorGeometry (double French swing doors, 50% open)',
  {expectWatertight: true},
);
for (const pat of ['XO', 'OX', 'OXXO', 'XXX'] as const) {
  auditGeometry(
    new Arch.DoorGeometry({
      style: 'french',
      operation: 'slider',
      trackPattern: pat,
      width: pat === 'OXXO' ? 3.2 : 2.0,
      openFraction: 0.65,
    }),
    `DoorGeometry (patio slider ${pat}, 65% open)`,
    {expectWatertight: true},
  );
}
auditGeometry(
  new Arch.DoorGeometry({
    style: 'panel-2',
    operation: 'barn',
    slideSide: 'right',
    openFraction: 0.6,
  }),
  'DoorGeometry (exposed flat-bar rail barn door, 60% open)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.DoorGeometry({
    style: 'panel-1',
    operation: 'pocket',
    slideSide: 'left',
    openFraction: 0.5,
  }),
  'DoorGeometry (split-jamb pocket door, 50% open)',
  {expectWatertight: true},
);
auditGeometry(
  new Arch.DoorGeometry({
    style: 'louvered',
    operation: 'bifold',
    leaves: 4,
    width: 1.6,
    openFraction: 0.55,
  }),
  'DoorGeometry (4-leaf closet bifold louvered door, 55% open)',
  {expectWatertight: true},
);

// 3e. WindowGeometry (all 10 styles + OX/XO/XOX/OXXO/XXX sliders + casing)
for (const style of [
  'fixed',
  'picture',
  'single-hung',
  'double-hung',
  'slider',
  'casement',
  'awning',
  'hopper',
  'mullion-grid',
  'arched',
] as const) {
  auditGeometry(
    new Arch.WindowGeometry({
      style,
      width: 1.2,
      height: 1.5,
      openFraction: 0.5,
      topOpenFraction: style === 'double-hung' ? 0.35 : 0,
      leaves: style === 'casement' ? 2 : 1,
      casing: style === 'double-hung',
      sill: style !== 'fixed',
    }),
    `WindowGeometry (${style}, open=0.5)`,
    {expectWatertight: true},
  );
}
for (const pat of ['OX', 'XOX', 'OXO', 'OXXO', 'XXX'] as const) {
  auditGeometry(
    new Arch.WindowGeometry({
      style: 'slider',
      trackPattern: pat,
      width: 2.2,
      height: 1.3,
      openFraction: 0.7,
    }),
    `WindowGeometry (slider ${pat}, 70% open)`,
    {expectWatertight: true},
  );
}

// 3f. RailingGeometry (baluster, horizontal-bar, panel)
for (const style of ['baluster', 'horizontal-bar', 'panel'] as const) {
  auditGeometry(
    new Arch.RailingGeometry({style, length: 3.2, height: 1.07}),
    `RailingGeometry (${style})`,
    {expectWatertight: true},
  );
}

// 3g. ColumnGeometry (tuscan, doric, fluted, square-pilaster, h-column)
const doricCol = new Arch.ColumnGeometry({
  style: 'doric',
  height: 3.2,
  radius: 0.24,
});
auditGeometry(doricCol, 'ColumnGeometry (doric)', {expectWatertight: true});
for (const style of [
  'tuscan',
  'fluted',
  'square-pilaster',
  'h-column',
] as const) {
  auditGeometry(
    new Arch.ColumnGeometry({style, height: 3.0, radius: 0.22}),
    `ColumnGeometry (${style})`,
    {expectWatertight: true},
  );
}

// 3h. ArchwayGeometry (semicircular, segmental, pointed)
for (const profile of ['semicircular', 'segmental', 'pointed'] as const) {
  auditGeometry(
    new Arch.ArchwayGeometry({
      profile,
      span: 2.0,
      height: 2.8,
      keystone: true,
      impost: true,
    }),
    `ArchwayGeometry (${profile})`,
    {expectWatertight: true},
  );
}

// 4. Adversarial / degenerate parameter fuzzing
for (const [name, fn] of [
  [
    'Wall overlapping/out-of-bounds openings',
    () =>
      new Arch.WallGeometry({
        length: -5,
        height: NaN,
        openings: Array.from({length: 200}, (_, i) => ({
          x: i * 0.01 - 1,
          y: -5,
          width: 99,
          height: 99,
          arch: true,
        })),
      }),
  ],
  [
    'Staircase extreme steps & spiral radius',
    () =>
      new Arch.StaircaseGeometry({
        mode: 'spiral',
        rise: 999,
        maxRiserHeight: 0.0001,
        turns: Infinity,
        innerRadius: -2,
      }),
  ],
  [
    'Railing tiny picket spacing',
    () =>
      new Arch.RailingGeometry({
        length: 50,
        balusterSpacing: 0.0001,
        postSpacing: -1,
      }),
  ],
  [
    'Column extreme flutes & segments',
    () =>
      new Arch.ColumnGeometry({
        style: 'fluted',
        flutes: 99999,
        radialSegments: 99999,
        height: -10,
      }),
  ],
  [
    'Slab overlapping hostile openings',
    () =>
      new Arch.SlabGeometry({
        width: -5,
        depth: NaN,
        openings: Array.from({length: 120}, (_, i) => ({
          shape: i % 2 === 0 ? 'circle' : 'rect',
          x: i * 0.02 - 1,
          z: 0,
          radius: 99,
          width: 99,
          depth: 99,
        })),
      }),
  ],
  [
    'Door & Window hostile track patterns',
    () =>
      new Arch.WindowGeometry({
        style: 'slider',
        trackPattern: 'INVALID_ZZZZ_XXXXXX_OOOOOO',
        openFraction: 99,
        cols: 999,
        rows: 999,
      }),
  ],
  [
    'Wide short arched Door & double split-arch leaves',
    () =>
      new Arch.DoorGeometry({
        style: 'arched',
        operation: 'swing',
        width: 3.0,
        height: 1.2,
        openFraction: 0.35,
      }),
  ],
  [
    'Narrow 6-panel OOOOOO half-lite & louvered slider Door',
    () =>
      new Arch.DoorGeometry({
        style: 'half-lite',
        operation: 'slider',
        trackPattern: 'OOOOOO',
        width: 0.4,
        height: 1.0,
      }),
  ],
  [
    'Compact 0.4x0.4m Window with 16x16 mullion grid (fixed & arched)',
    () =>
      new Arch.WindowGeometry({
        style: 'arched',
        width: 0.4,
        height: 0.4,
        cols: 16,
        rows: 16,
      }),
  ],
  [
    'Short Railing with oversized postSize & railHeight',
    () =>
      new Arch.RailingGeometry({
        style: 'baluster',
        length: 0.3,
        height: 0.4,
        postSize: 0.3,
        railHeight: 0.2,
      }),
  ],
] as const) {
  const g = fn();
  const s = auditGeometry(g, `Adversarial fuzz: ${name}`, {
    expectWatertight: true,
    minVolume: 1e-6,
  });
  assert(
    s.vertexCount < 60000,
    `${name} stays bounded (< 60k verts, got ${s.vertexCount})`,
  );
}

// 4b. Edge-case geometry & symmetry invariants
{
  const dblArchDoor = new Arch.DoorGeometry({
    style: 'arched',
    operation: 'swing',
    leaves: 2,
    width: 1.6,
    height: 2.2,
    openFraction: 0.4,
  });
  auditGeometry(
    dblArchDoor,
    'DoorGeometry (double arched swing doors with split half-arch leaves, 40% open)',
    {expectWatertight: true},
  );

  for (const style of ['gable', 'gambrel'] as const) {
    const gVault = new Arch.RoofGeometry({
      style,
      width: 0.4,
      depth: 1.0,
      height: 1.2,
      thickness: 0.5,
      fasciaHeight: 0.04,
      overhang: 0,
      solid: false,
    });
    auditGeometry(
      gVault,
      `RoofGeometry (${style} vaulted shell with narrow span & thick shell)`,
      {expectWatertight: true},
    );
    const vp = gVault.getAttribute('position').array as Float32Array;
    // Inner left soffit foot (`vp[3]`) must stay strictly negative (< 0) without bowtie crossing.
    assert(
      vp[3] < -0.01 && vp[3] > -0.2,
      `RoofGeometry (${style} solid=false) clamps inner eave foot without self-intersection (x=${vp[3].toFixed(3)})`,
    );
  }

  for (const mode of ['straight', 'l-shape', 'u-shape', 'spiral'] as const) {
    const gStair = new Arch.StaircaseGeometry({
      mode,
      rise: 3.0,
      width: 1.0,
      origin: 'center',
    });
    const bb = gStair.boundingBox!;
    const mx = (bb.min.x + bb.max.x) * 0.5;
    const my = (bb.min.y + bb.max.y) * 0.5;
    const mz = (bb.min.z + bb.max.z) * 0.5;
    assert(
      Math.hypot(mx, my, mz) < 1e-4,
      `StaircaseGeometry (${mode}, origin="center") centers bounding box at origin`,
    );
  }

  const tuscanCol = new Arch.ColumnGeometry({
    style: 'tuscan',
    height: 3.0,
    radius: 0.22,
  });
  const tArr = tuscanCol.getAttribute('position').array as Float32Array;
  const dArr = new Arch.ColumnGeometry({
    style: 'doric',
    height: 3.0,
    radius: 0.22,
  }).getAttribute('position').array as Float32Array;
  let maxColDiff = Math.abs(tArr.length - dArr.length);
  if (maxColDiff === 0) {
    for (let i = 0; i < tArr.length; i++) {
      maxColDiff = Math.max(maxColDiff, Math.abs(tArr[i] - dArr[i]));
    }
  }
  assert(
    maxColDiff > 0.005,
    'ColumnGeometry tuscan and doric produce distinct classical molding profiles',
  );

  const wFalse = new Arch.WallGeometry({
    openings: [{x: 0, y: 0.8, width: 1.0, height: 1.2, arch: false}],
  });
  const wNone = new Arch.WallGeometry({
    openings: [{x: 0, y: 0.8, width: 1.0, height: 1.2, arch: 'none'}],
  });
  assert(
    wFalse.getAttribute('position').count ===
      wNone.getAttribute('position').count,
    'WallGeometry treats arch="none" identically to rectangular arch=false',
  );
}

// 5. Worker Function.prototype.toString() isolation + GLB & USDZ export round-trip
{
  const isolatedInstaller = new Function(
    'return (' + installArchitectureKit.toString() + ');',
  )();
  const mockReg: Record<string, unknown> = {};
  const installed = isolatedInstaller(
    {BufferGeometry, BufferAttribute, Vector3},
    mockReg,
  );
  assert(
    Boolean(
      installed?.Architecture?.WallGeometry &&
        // tslint:disable-next-line:no-any Mock registry inspection.
        (mockReg as any).authorNamespace?.Architecture &&
        !(mockReg as any).authorNamespace?.Arch &&
        !(mockReg as any).authorNamespace?.WallGeometry,
    ),
    'installArchitectureKit.toString() executes cleanly in isolated Worker realm with zero outer closures',
  );

  const scene = new Scene();
  const plaster = new MeshStandardMaterial({color: 0xf1f5f9, roughness: 0.85});
  const facadeMesh = new Mesh(facadeWall, plaster);
  facadeMesh.name = 'FacadeWall';
  scene.add(facadeMesh);

  const cols = new InstancedMesh(doricCol, plaster, 4);
  cols.name = 'Colonnade';
  const m = new Matrix4();
  for (let i = 0; i < 4; i++) {
    m.makeTranslation((i - 1.5) * 2.0, 0, 1.5);
    cols.setMatrixAt(i, m);
  }
  scene.add(cols);

  const glbBytes = scene.toGLB();
  const parsed = parseGLB(glbBytes);
  assert(
    parsed.gltf.meshes.length === 2 && glbBytes.byteLength > 1000,
    `Architectural assembly exports valid GLB (${glbBytes.byteLength} bytes, 2 meshes incl. InstancedMesh)`,
  );

  const usdzBytes = scene.toUSDZ();
  assert(
    usdzBytes[0] === 0x50 &&
      usdzBytes[1] === 0x4b &&
      usdzBytes.byteLength > 1000,
    `Architectural assembly exports valid Apple USDZ (${usdzBytes.byteLength} bytes)`,
  );
}

// 6. Multi-material `BufferGeometry.groups` (0: frame, 1: glazing, 2: hardware) & GLB/USDZ export
{
  interface GroupedGeo {
    groups?: Array<{count: number; materialIndex?: number}>;
  }
  const sumGroups = (g: GroupedGeo): number =>
    (g.groups ?? []).reduce((acc, gr) => acc + gr.count, 0);
  const groupMats = (g: GroupedGeo): Array<number | undefined> =>
    (g.groups ?? []).map((gr) => gr.materialIndex);

  const frenchDoor = new Arch.DoorGeometry({
    style: 'french',
    operation: 'swing',
    leaves: 2,
    handle: 'lever',
    width: 1.6,
    height: 2.1,
    openFraction: 0.35,
  });
  assert(
    sumGroups(frenchDoor) === frenchDoor.index.count &&
      JSON.stringify(groupMats(frenchDoor)) === '[0,1,2]',
    'DoorGeometry (french + lever) emits contiguous groups [0: frame, 1: glass, 2: hardware] covering 100% of indices',
  );

  const halfLiteBarn = new Arch.DoorGeometry({
    style: 'half-lite',
    operation: 'barn',
    width: 1.0,
    height: 2.1,
  });
  assert(
    sumGroups(halfLiteBarn) === halfLiteBarn.index.count &&
      JSON.stringify(groupMats(halfLiteBarn)) === '[0,1,2]',
    'DoorGeometry (half-lite barn) emits groups [0, 1, 2] including track hardware',
  );

  const unglazedDoor = new Arch.DoorGeometry({
    style: 'vision-lite',
    glazing: false,
    handle: 'push-bar',
  });
  assert(
    sumGroups(unglazedDoor) === unglazedDoor.index.count &&
      JSON.stringify(groupMats(unglazedDoor)) === '[0,2]',
    'DoorGeometry (glazing: false) omits group 1 while preserving frame (0) & hardware (2)',
  );

  for (const wStyle of ['arched', 'double-hung', 'slider', 'casement'] as const) {
    const winGeo = new Arch.WindowGeometry({
      style: wStyle,
      width: 1.3,
      height: 1.5,
      openFraction: 0.4,
    });
    assert(
      sumGroups(winGeo) === winGeo.index.count &&
        JSON.stringify(groupMats(winGeo)) === '[0,1]',
      `WindowGeometry (${wStyle}) emits groups [0: frame, 1: glazing] covering 100% of indices`,
    );
  }
  const unglazedWin = new Arch.WindowGeometry({
    style: 'mullion-grid',
    glazing: false,
  });
  assert(
    JSON.stringify(groupMats(unglazedWin)) === '[0]',
    'WindowGeometry (glazing: false) emits only frame group [0]',
  );

  const panelRail = new Arch.RailingGeometry({
    style: 'panel',
    length: 3.0,
    height: 1.07,
  });
  assert(
    sumGroups(panelRail) === panelRail.index.count &&
      JSON.stringify(groupMats(panelRail)) === '[0,1]',
    'RailingGeometry (style="panel") emits groups [0: posts/rails, 1: infill panels]',
  );

  const frameMat = new MeshStandardMaterial({
    name: 'FrameWood',
    color: 0xf8fafc,
    roughness: 0.6,
  });
  const glassMat = new MeshStandardMaterial({
    name: 'ClearGlass',
    color: 0xbae6fd,
    roughness: 0.08,
    opacity: 0.32,
    transparent: true,
  });
  const hwMat = new MeshStandardMaterial({
    name: 'BrushedBrass',
    color: 0xd97706,
    metalness: 0.88,
    roughness: 0.22,
  });

  const mmScene = new Scene();
  const singleDoorMesh = new Mesh(frenchDoor, frameMat);
  singleDoorMesh.name = 'SingleMatDoor';
  mmScene.add(singleDoorMesh);

  const multiDoorMesh = new Mesh(frenchDoor, [frameMat, glassMat, hwMat]);
  multiDoorMesh.name = 'MultiMatDoor';
  mmScene.add(multiDoorMesh);

  const multiWinMesh = new Mesh(
    new Arch.WindowGeometry({style: 'arched', width: 1.2, height: 1.6}),
    [frameMat, glassMat],
  );
  multiWinMesh.name = 'MultiMatWin';
  mmScene.add(multiWinMesh);

  const multiRailMesh = new Mesh(panelRail, [hwMat, glassMat]);
  multiRailMesh.name = 'MultiMatRail';
  mmScene.add(multiRailMesh);

  const mmGlb = parseGLB(mmScene.toGLB());
  assert(
    mmGlb.gltf.meshes[0].primitives.length === 1 &&
      mmGlb.gltf.meshes[1].primitives.length === 3 &&
      mmGlb.gltf.meshes[2].primitives.length === 2 &&
      mmGlb.gltf.meshes[3].primitives.length === 2,
    'Single-material Mesh stays 1 primitive while [frameMat, glassMat, hwMat] exports 3/2/2 glTF primitives',
  );
  const glassMatIdx = mmGlb.gltf.meshes[1].primitives[1].material;
  assert(
    mmGlb.gltf.materials[glassMatIdx]?.alphaMode === 'BLEND',
    'Group-1 glazing primitive binds transparent BLEND glass material in GLB',
  );
  const mmUsdz = mmScene.toUSDZ();
  const mmUsdaText = new TextDecoder().decode(mmUsdz);
  assert(
    mmUsdaText.includes('FrameWood') &&
      mmUsdaText.includes('ClearGlass') &&
      mmUsdaText.includes('BrushedBrass'),
    'Multi-material Architecture kit assembly exports FrameWood, ClearGlass, and BrushedBrass to USDZ',
  );
}

// 7. One-way interior cutaway on `WallGeometry` (`cutaway: 'front' | 'back'`, `curbHeight`)
{
  for (const side of ['front', 'back'] as const) {
    const cutWall = new Arch.WallGeometry({
      length: 6.0,
      height: 2.8,
      thickness: 0.2,
      cutaway: side,
      curbHeight: 0.22,
      baseboardHeight: 0.1,
      corniceHeight: 0.12,
      openings: [
        {x: -1.8, y: 0.9, width: 1.1, height: 1.2, arch: 'pointed'},
        {x: 0, y: 0, width: 1.0, height: 2.1, arch: 'semicircular'},
        {x: 1.8, y: 0.15, width: 1.0, height: 1.8, arch: 'segmental'},
      ],
    });
    const pos = cutWall.getAttribute('position').array as Float32Array;
    const nrm = cutWall.getAttribute('normal').array as Float32Array;
    const idx = cutWall.index.array as Uint16Array | Uint32Array;
    const expectedInwardZ = side === 'front' ? -1 : 1;
    let upperTris = 0;
    let badUpperNormals = 0;
    let exteriorGhostVerts = 0;
    let curbTris = 0;
    let doorwayCurbViolations = 0;
    const curbHalfEdges = new Map<string, number>();
    const qKey = (vi: number) =>
      `${Math.round(pos[vi * 3] * 1e5)},${Math.round(pos[vi * 3 + 1] * 1e5)},${Math.round(pos[vi * 3 + 2] * 1e5)}`;

    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t];
      const b = idx[t + 1];
      const c = idx[t + 2];
      const cy = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1]) / 3;
      const cx = (pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3;
      if (cy > 0.22 + 1e-3) {
        upperTris++;
        for (const vi of [a, b, c]) {
          if (
            Math.abs(nrm[vi * 3]) > 1e-4 ||
            Math.abs(nrm[vi * 3 + 1]) > 1e-4 ||
            nrm[vi * 3 + 2] * expectedInwardZ < 0.99
          ) {
            badUpperNormals++;
          }
          // Every kept upper-band vertex (wall + interior cornice) must sit on the kept interior Z side (`z * expectedInwardZ >= 0.09`).
          if (pos[vi * 3 + 2] * expectedInwardZ < 0.09) {
            exteriorGhostVerts++;
          }
        }
      } else {
        curbTris++;
        if (Math.abs(cx) < 0.48 && cy < 0.21) doorwayCurbViolations++;
        const ka = qKey(a);
        const kb = qKey(b);
        const kc = qKey(c);
        for (const [u, v] of [
          [ka, kb],
          [kb, kc],
          [kc, ka],
        ]) {
          const hk = `${u}->${v}`;
          curbHalfEdges.set(hk, (curbHalfEdges.get(hk) ?? 0) + 1);
        }
      }
    }
    let openCurbEdges = 0;
    for (const [hk, cnt] of curbHalfEdges.entries()) {
      const [u, v] = hk.split('->');
      if ((curbHalfEdges.get(`${v}->${u}`) ?? 0) !== cnt) openCurbEdges++;
    }
    assert(
      upperTris > 20 &&
        badUpperNormals === 0 &&
        exteriorGhostVerts === 0 &&
        curbTris >= 24 &&
        openCurbEdges === 0 &&
        doorwayCurbViolations === 0,
      `WallGeometry (cutaway="${side}", curbHeight=0.22) emits closed 2-manifold floor curb (${curbTris}t) + strictly inward-facing [0,0,${expectedInwardZ}] upper sheet (${upperTris}t, ghostZ=0)`,
      `upper=${upperTris}, badNrm=${badUpperNormals}, ghostZ=${exteriorGhostVerts}, curb=${curbTris}, openCurbHE=${openCurbEdges}, doorViol=${doorwayCurbViolations}`,
    );
  }

  const sheetOnly = new Arch.WallGeometry({
    length: 4,
    height: 2.6,
    cutaway: 'front',
    curbHeight: 0,
  });
  const sheetNrm = sheetOnly.getAttribute('normal').array as Float32Array;
  let allMinusZ = sheetNrm.length > 0;
  for (let i = 0; i < sheetNrm.length; i += 3) {
    if (sheetNrm[i + 2] > -0.99) allMinusZ = false;
  }
  assert(
    allMinusZ,
    'WallGeometry (cutaway="front", curbHeight=0) emits pure single-sided inward sheet with zero curb faces',
  );
}

// Native material groups on WallGeometry / SlabGeometry / RoofGeometry.
{
  console.log('\n--- Wall / slab / roof material groups ---');
  interface GeoGroup {
    start: number;
    count: number;
    materialIndex: number;
  }
  interface Geo {
    groups?: GeoGroup[];
    index: {array: ArrayLike<number>};
    getAttribute(name: string): {array: ArrayLike<number>};
  }
  /**
   * Checks that `geom.groups` tile the index buffer exactly once with distinct
   * material indices in `0..2`, and that `semantic(mat, n, centroid)` holds for
   * every triangle. Returns the materials present.
   */
  const auditGroups = (
    geom: Geo,
    label: string,
    semantic: (mat: number, n: number[], c: number[]) => boolean,
  ): number[] => {
    const pos = geom.getAttribute('position').array as Float32Array;
    const idx = geom.index.array as Uint16Array | Uint32Array;
    const groups = [...(geom.groups || [])].sort(
      (a: GeoGroup, b: GeoGroup) => a.start - b.start,
    );
    let cursor = 0;
    let tiled = groups.length > 0;
    const mats = new Set<number>();
    let badTris = 0;
    for (const g of groups) {
      if (g.start !== cursor || g.count % 3 !== 0 || g.count <= 0) {
        tiled = false;
      }
      if (
        mats.has(g.materialIndex) ||
        g.materialIndex < 0 ||
        g.materialIndex > 2
      ) {
        tiled = false;
      }
      mats.add(g.materialIndex);
      for (let t = g.start; t < g.start + g.count; t += 3) {
        const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
        const u = [0, 1, 2].map((k) => pos[b + k] - pos[a + k]);
        const v = [0, 1, 2].map((k) => pos[c + k] - pos[a + k]);
        const n = [
          u[1] * v[2] - u[2] * v[1],
          u[2] * v[0] - u[0] * v[2],
          u[0] * v[1] - u[1] * v[0],
        ];
        const l = Math.hypot(n[0], n[1], n[2]);
        if (l < 1e-12) continue;
        const cen = [0, 1, 2].map(
          (k) => (pos[a + k] + pos[b + k] + pos[c + k]) / 3,
        );
        if (
          !semantic(
            g.materialIndex,
            n.map((x) => x / l),
            cen,
          )
        ) {
          badTris++;
        }
      }
      cursor += g.count;
    }
    assert(
      tiled && cursor === idx.length && badTris === 0,
      `${label}: groups cover every triangle exactly once with consistent normals`,
      `tiled=${tiled}, covered=${cursor}/${idx.length}, bad=${badTris}, groups=${JSON.stringify(groups)}`,
    );
    return [...mats].sort();
  };
  const upDown = (m: number, n: number[]) =>
    m === 0 ? n[1] > 0.02 : m === 1 ? n[1] < -0.02 : Math.abs(n[1]) <= 0.02;

  const wallOpts = {
    length: 5,
    height: 2.8,
    thickness: 0.24,
    baseboardHeight: 0.12,
    corniceHeight: 0.1,
    openings: [
      {x: -1.4, width: 0.9, height: 2.1},
      {x: 0.3, y: 0.9, width: 1.0, height: 1.2, arch: 'semicircular'},
      {x: 1.7, y: 1.0, width: 0.6, height: 1.0, arch: 'pointed'},
    ],
  };
  const semanticFor = (hT: number) => (m: number, n: number[], c: number[]) =>
    m === 0
      ? n[2] > 0.99 && Math.abs(c[2] - hT) < 3e-5
      : m === 1
        ? n[2] < -0.99 && Math.abs(c[2] + hT) < 3e-5
        : !(Math.abs(n[2]) > 0.99 && Math.abs(Math.abs(c[2]) - hT) < 3e-5);
  const wallSemantic = semanticFor(0.12);
  for (const origin of ['floor', 'center']) {
    const wall = new Arch.WallGeometry({...wallOpts, origin});
    const mats = auditGroups(
      wall,
      `WallGeometry (origin=${origin})`,
      wallSemantic,
    );
    assert(
      mats.join() === '0,1,2',
      `WallGeometry (origin=${origin}) emits front (0), back (1), and trim (2) groups`,
    );
    auditGeometry(wall, `WallGeometry grouped (origin=${origin})`, {
      expectWatertight: true,
    });
  }
  for (const side of ['front', 'back']) {
    const cut = new Arch.WallGeometry({...wallOpts, cutaway: side});
    const cutMats = auditGroups(
      cut,
      `WallGeometry (cutaway=${side})`,
      wallSemantic,
    );
    // Above the curb only the kept interior face remains.
    const pos = cut.getAttribute('position').array as Float32Array;
    const idx = cut.index.array as Uint16Array | Uint32Array;
    const removed = side === 'front' ? 0 : 1;
    const g = cut.groups.find((gr: GeoGroup) => gr.materialIndex === removed);
    let removedAboveCurb = 0;
    for (let t = g ? g.start : 0; g && t < g.start + g.count; t += 3) {
      const cy =
        (pos[idx[t] * 3 + 1] +
          pos[idx[t + 1] * 3 + 1] +
          pos[idx[t + 2] * 3 + 1]) /
        3;
      if (cy > 0.22 + 1e-3) removedAboveCurb++;
    }
    assert(
      cutMats.join() === '0,1,2' && removedAboveCurb === 0,
      `WallGeometry (cutaway=${side}) keeps group indices and only the curb on the cut side`,
    );
  }

  const slab = new Arch.SlabGeometry({
    width: 6,
    depth: 5,
    thickness: 0.25,
    openings: [
      {x: -1.2, z: 0.5, width: 1.2, depth: 2.0},
      {x: 1.6, z: -1, radius: 0.5, shape: 'circle'},
    ],
  });
  assert(
    auditGroups(slab, 'SlabGeometry', upDown).join() === '0,1,2',
    'SlabGeometry emits top (0), soffit (1), and rim + shaft (2) groups',
  );

  for (const style of [
    'gable',
    'hip',
    'shed',
    'mansard',
    'gambrel',
    'flat-parapet',
  ]) {
    for (const solid of [true, false]) {
      const roof = new Arch.RoofGeometry({style, width: 6, depth: 8, solid});
      const mats = auditGroups(
        roof,
        `RoofGeometry (${style}, solid=${solid})`,
        upDown,
      );
      assert(
        mats.join() === '0,1,2',
        `RoofGeometry (${style}, solid=${solid}) emits weather (0), soffit (1), and edge (2) groups`,
      );
    }
  }
  const square = new Arch.RoofGeometry({style: 'hip', width: 6, depth: 6});
  auditGroups(square, 'RoofGeometry (square hip)', upDown);

  // Geometric expectations (independent of the classifier predicates).
  const groupArea = (
    geo: Geo,
    mat: number,
    pick?: (n: number[]) => boolean,
  ) => {
    const pos = geo.getAttribute('position').array;
    const idx = geo.index.array;
    const g = (geo.groups || []).find((gr) => gr.materialIndex === mat);
    let area = 0;
    for (let t = g ? g.start : 0; g && t < g.start + g.count; t += 3) {
      const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
      const u = [0, 1, 2].map((k) => pos[b + k] - pos[a + k]);
      const v = [0, 1, 2].map((k) => pos[c + k] - pos[a + k]);
      const n = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      ];
      const l = Math.hypot(n[0], n[1], n[2]);
      if (!pick || pick(n.map((x) => x / (l || 1)))) area += l / 2;
    }
    return area;
  };
  const plainWall = new Arch.WallGeometry({
    length: 5,
    height: 2.8,
    thickness: 0.24,
    openings: [
      {x: -1.4, width: 0.9, height: 2.1},
      {x: 1.0, y: 0.9, width: 1.0, height: 1.2},
    ],
  });
  const faceArea = 5 * 2.8 - 0.9 * 2.1 - 1.0 * 1.2;
  assert(
    Math.abs(groupArea(plainWall, 0) - faceArea) < 1e-3 &&
      Math.abs(groupArea(plainWall, 1) - faceArea) < 1e-3,
    'WallGeometry front / back groups each cover length x height minus openings',
  );
  for (const o of [
    {thickness: 0.02, length: 100, baseboardHeight: 0.1},
    {thickness: 0.2, cutaway: 'front', curbHeight: 0, baseboardHeight: 0.1},
  ]) {
    auditGroups(
      new Arch.WallGeometry(o),
      `WallGeometry ${JSON.stringify(o)}`,
      semanticFor(o.thickness / 2),
    );
  }
  for (const origin of ['top', 'bottom', 'center']) {
    const s = new Arch.SlabGeometry({width: 4, depth: 3, origin});
    assert(
      Math.abs(groupArea(s, 0) - 12) < 1e-6 &&
        Math.abs(groupArea(s, 1) - 12) < 1e-6,
      `SlabGeometry (origin=${origin}) top and soffit groups each cover width x depth`,
    );
  }
  const gable = new Arch.RoofGeometry({style: 'gable', width: 6, depth: 8});
  const openGable = new Arch.RoofGeometry({style: 'gable', solid: false});
  const parapet = new Arch.RoofGeometry({
    style: 'flat-parapet',
    width: 6,
    depth: 8,
  });
  const mansard = new Arch.RoofGeometry({style: 'mansard'});
  const isZ = (n: number[]) => Math.abs(n[2]) > 0.99;
  const sloped = (n: number[]) => n[1] > 0.05 && n[1] < 0.99;
  const inner = (6 - 2 * 0.24) * (8 - 2 * 0.24);
  const down = (n: number[]) => n[1] < -0.05 && n[1] > -0.99;
  const roofChecks = [
    groupArea(gable, 2, isZ) > 1,
    groupArea(gable, 0, isZ) === 0,
    groupArea(openGable, 1, down) > 1,
    Math.abs(groupArea(parapet, 0) - (48 + (48 - inner))) < 1e-3,
    groupArea(mansard, 0, sloped) > 1,
    groupArea(
      new Arch.RoofGeometry({origin: 'center', overhang: 0, pitchDeg: 5}),
      0,
    ) > 0,
    groupArea(new Arch.RoofGeometry({pitchDeg: 75}), 0) > 0,
  ];
  assert(
    roofChecks.every(Boolean),
    'RoofGeometry: gable ends are trim, open undersides are soffit, parapet deck + coping and mansard slopes are weather',
    JSON.stringify(roofChecks),
  );

  // Export: Material[] -> one primitive per group; one material -> one
  // primitive with every index (backward compatible).
  const exportPrims = (mat: unknown) => {
    const sc = new Scene();
    sc.add(new Mesh(new Arch.WallGeometry(wallOpts), mat));
    const gltf = parseGLB(sceneToGLB(sc)).gltf;
    return gltf.meshes[0].primitives.map(
      (p: {material: number; indices: number}) =>
        [p.material, gltf.accessors[p.indices].count] as number[],
    );
  };
  const tri = [0x8b5a2b, 0xf4f1ea, 0xffffff].map(
    (c) => new MeshStandardMaterial({color: c}),
  );
  const grouped = exportPrims(tri);
  const single = exportPrims(new MeshStandardMaterial({color: 0x888888}));
  const totalIdx = new Arch.WallGeometry(wallOpts).index.count;
  assert(
    grouped.length === 3 &&
      new Set(grouped.map((p) => p[0])).size === 3 &&
      grouped.reduce((n, p) => n + p[1], 0) === totalIdx &&
      single.length === 1 &&
      single[0][1] === totalIdx,
    'WallGeometry exports 3 primitives with Material[3] and 1 primitive with a single material',
  );
  // Like three.js, groups without a material are skipped: pass all three.
  const two = exportPrims(tri.slice(0, 2));
  assert(
    two.length === 2 && two.reduce((n, p) => n + p[1], 0) < totalIdx,
    'WallGeometry with Material[2] drops the trim group (documented: pass 3 materials)',
  );
}

// Door rigs: `part` / `leafIndex`, leaf hinge metadata, and createDoorGroup.
{
  console.log('\n--- Door rig parts and leaf metadata ---');
  // tslint:disable-next-line:no-any Geometry / glTF / metadata JSON.
  type Json = any;
  const triKeys = (geo: Json): string[] => {
    const pos = geo.getAttribute('position').array as Float32Array;
    const idx = geo.index.array as Uint16Array | Uint32Array;
    const out: string[] = [];
    for (let t = 0; t < idx.length; t += 3) {
      out.push(
        [0, 1, 2]
          .map((k) =>
            [0, 1, 2]
              .map((c) => Math.round(pos[idx[t + k] * 3 + c] * 1e4))
              .join(','),
          )
          .join('|'),
      );
    }
    return out.sort();
  };
  const leafPositions = (o: Json, i: number) =>
    new Arch.DoorGeometry({...o, part: 'leaves', leafIndex: i}).getAttribute(
      'position',
    ).array as Float32Array;
  const configs: Array<[string, Json]> = [
    ['swing left', {style: 'panel-6', hinge: 'left'}],
    [
      'swing right out',
      {style: 'vision-lite', hinge: 'right', swingDirection: 'out'},
    ],
    ['arched double', {style: 'arched', leaves: 2, width: 1.6, height: 2.4}],
    ['french double', {style: 'french', leaves: 2, width: 1.5}],
    ['bifold 4', {operation: 'bifold', leaves: 4, width: 1.8}],
    ['slider XO', {operation: 'slider', trackPattern: 'XO'}],
    ['slider OXXO', {operation: 'slider', trackPattern: 'OXXO', width: 3}],
    [
      'barn bi-parting',
      {operation: 'barn', slideSide: 'bi-parting', width: 1.6},
    ],
    ['pocket', {operation: 'pocket', slideSide: 'left'}],
    ['no frame', {includeFrame: false, origin: 'center'}],
  ];
  for (const [label, o] of configs) {
    const all = new Arch.DoorGeometry(o);
    const allDefault = new Arch.DoorGeometry({...o, part: 'all'});
    const frame = new Arch.DoorGeometry({...o, part: 'frame'});
    const leaves = new Arch.DoorGeometry({...o, part: 'leaves'});
    const info = all.userData.leaves;
    const perLeaf = info.map(
      (lf: Json) =>
        new Arch.DoorGeometry({...o, part: 'leaves', leafIndex: lf.index}),
    );
    const union = [
      ...triKeys(frame),
      ...perLeaf.flatMap((g: Json) => triKeys(g)),
    ].sort();
    assert(
      JSON.stringify(triKeys(allDefault)) === JSON.stringify(triKeys(all)) &&
        JSON.stringify(union) === JSON.stringify(triKeys(all)) &&
        triKeys(leaves).length === union.length - triKeys(frame).length &&
        all.parameters.part === undefined &&
        frame.parameters.part === 'frame',
      `DoorGeometry (${label}): frame + each leaf partition part: 'all' exactly`,
    );
    perLeaf.forEach((g: Json, i: number) =>
      auditGeometry(g, `DoorGeometry (${label}) leaf ${i}`, {
        expectWatertight: true,
      }),
    );
    if (o.includeFrame !== false) {
      auditGeometry(frame, `DoorGeometry (${label}) frame`, {
        expectWatertight: true,
      });
    }
  }
  const neg = new Arch.DoorGeometry({part: 'leaves', leafIndex: -1});
  const nan = new Arch.DoorGeometry({part: 'leaves', leafIndex: NaN});
  assert(
    neg.index.count === 0 && nan.index.count === 0,
    'DoorGeometry leafIndex -1 / NaN emits an empty geometry (not every leaf)',
  );
  const empty = new Arch.DoorGeometry({part: 'leaves', leafIndex: 3});
  assert(
    empty.index.count === 0 && empty.userData.leaves.length === 1,
    'DoorGeometry leafIndex out of range emits an empty geometry',
  );

  // Hinges sit on the jambs; arched double halves meet at the center.
  const left = new Arch.DoorGeometry({width: 0.9, hinge: 'left'}).userData
    .leaves[0];
  const right = new Arch.DoorGeometry({width: 0.9, hinge: 'right'}).userData
    .leaves[0];
  assert(
    left.motion === 'rotate' &&
      Math.abs(left.pivot[0] + 0.45) < 0.01 &&
      Math.abs(right.pivot[0] - 0.45) < 0.01 &&
      left.axis.join() === '0,1,0' &&
      Math.sign(left.openAngleDeg) === -Math.sign(right.openAngleDeg) &&
      Math.abs(left.openAngleDeg) === 85,
    'Swing leaves hinge on the left / right jamb with mirrored 85 deg opening',
  );
  const archOpts = {style: 'arched', leaves: 2, width: 1.6, height: 2.4};
  const archInfo = new Arch.DoorGeometry(archOpts).userData.leaves;
  const xs = [0, 1].map((i) => {
    const p = leafPositions(archOpts, i);
    let lo = Infinity;
    let hi = -Infinity;
    let topAtSeam = 0;
    for (let k = 0; k < p.length; k += 3) {
      lo = Math.min(lo, p[k]);
      hi = Math.max(hi, p[k]);
      if (Math.abs(p[k]) < 0.01) topAtSeam = Math.max(topAtSeam, p[k + 1]);
    }
    return {lo, hi, topAtSeam};
  });
  assert(
    archInfo[0].pivot[0] < -0.75 &&
      archInfo[1].pivot[0] > 0.75 &&
      Math.abs(xs[0].hi + 0.002) < 1e-3 &&
      Math.abs(xs[1].lo - 0.002) < 1e-3 &&
      Math.abs(xs[0].topAtSeam - xs[1].topAtSeam) < 1e-3 &&
      xs[0].topAtSeam > 2.3,
    'Arched double door: half-arch leaves hinge on opposite jambs and meet at the crown',
  );

  // Metadata reproduces the posed geometry: rotate / slide the closed leaf by
  // openAngleDeg / travel about pivot and compare with the open pose.
  const rotY = (p: Float32Array, pv: number[], degs: number) => {
    const a = (degs * Math.PI) / 180;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const out = new Float32Array(p.length);
    for (let k = 0; k < p.length; k += 3) {
      const x = p[k] - pv[0];
      const z = p[k + 2] - pv[2];
      out[k] = x * c + z * s + pv[0];
      out[k + 1] = p[k + 1];
      out[k + 2] = -x * s + z * c + pv[2];
    }
    return out;
  };
  const maxDiff = (a: Float32Array, b: Float32Array) =>
    a.length !== b.length
      ? Infinity
      : a.reduce((m, v, k) => Math.max(m, Math.abs(v - b[k])), 0);
  for (const o of [
    {hinge: 'right', swingDirection: 'in'},
    {leaves: 2, style: 'french', openAngleDeg: -60},
  ]) {
    const info = new Arch.DoorGeometry(o).userData.leaves;
    const ok = info.every((lf: Json) => {
      const closedP = leafPositions({...o, openAngleDeg: 0}, lf.index);
      const openP = leafPositions(
        {...o, openAngleDeg: o.openAngleDeg ?? undefined, openFraction: 1},
        lf.index,
      );
      return maxDiff(rotY(closedP, lf.pivot, lf.openAngleDeg), openP) < 1e-4;
    });
    assert(
      ok,
      `Swing pivot + openAngleDeg reproduce the open pose (${JSON.stringify(o)})`,
    );
  }
  for (const o of [
    {operation: 'barn', slideSide: 'bi-parting', width: 1.6},
    {operation: 'pocket'},
    {operation: 'slider', trackPattern: 'XO'},
  ]) {
    const info = new Arch.DoorGeometry(o).userData.leaves;
    const ok = info.every((lf: Json) => {
      const closedP = leafPositions(o, lf.index);
      const openP = leafPositions({...o, openFraction: 1}, lf.index);
      const moved = closedP.map((v, k) =>
        k % 3 === 0 && lf.motion === 'slide' ? v + lf.axis[0] * lf.travel : v,
      );
      return maxDiff(moved, openP) < 1e-4;
    });
    assert(
      ok && info.some((lf: Json) => lf.motion === 'slide'),
      `Slide axis + travel reproduce the open pose (${o.operation})`,
    );
  }
  const xxx = new Arch.DoorGeometry({
    operation: 'slider',
    trackPattern: 'XXX',
    width: 2.4,
  }).userData.leaves;
  assert(
    xxx[0].motion === 'fixed' &&
      xxx[1].motion === 'slide' &&
      xxx[2].motion === 'slide',
    'All-X slider reports its zero-travel anchor panel as fixed',
  );
  // Bifold: rotate the closed lead panel, then fold the follower about its
  // carried knuckle; this reproduces the static open pose.
  for (const o of [
    {operation: 'bifold', leaves: 2, hinge: 'right'},
    {operation: 'bifold', leaves: 4, swingDirection: 'in', thickness: 0.12},
  ]) {
    const info = new Arch.DoorGeometry(o).userData.leaves;
    const ok = info.every((lf: Json) => {
      const closedP = leafPositions(o, lf.index);
      const openP = leafPositions({...o, openFraction: 1}, lf.index);
      if (lf.parent == null) {
        return maxDiff(rotY(closedP, lf.pivot, lf.openAngleDeg), openP) < 1e-4;
      }
      const lead = info[lf.parent];
      const carried = rotY(closedP, lead.pivot, lead.openAngleDeg);
      const pv = rotY(
        new Float32Array(lf.pivot),
        lead.pivot,
        lead.openAngleDeg,
      );
      return (
        maxDiff(rotY(carried, Array.from(pv), lf.openAngleDeg), openP) < 1e-4
      );
    });
    assert(
      ok,
      `Bifold rig kinematics reproduce the open pose (${JSON.stringify(o)})`,
    );
  }
  const xo = new Arch.DoorGeometry({operation: 'slider', trackPattern: 'XO'})
    .userData.leaves;
  const bif = new Arch.DoorGeometry({operation: 'bifold', leaves: 4}).userData
    .leaves;
  assert(
    xo[0].motion === 'slide' &&
      xo[0].axis[0] === 1 &&
      xo[1].motion === 'fixed' &&
      bif.length === 4 &&
      bif[1].parent === 0 &&
      bif[3].parent === 2 &&
      Math.abs(bif[1].openAngleDeg + 2 * bif[0].openAngleDeg) < 1e-6 &&
      Math.sign(bif[0].openAngleDeg) === -Math.sign(bif[2].openAngleDeg),
    'Slider XO marks the O panel fixed; bifold followers fold against their lead panel',
  );

  // createDoorGroup: frame mesh + pivot groups with KHR_interactivity toggles.
  const rig = Arch.createDoorGroup(
    {operation: 'bifold', leaves: 4, width: 1.8, name: 'Closet'},
    [
      new MeshStandardMaterial(),
      new MeshStandardMaterial(),
      new MeshStandardMaterial(),
    ],
  );
  const names: string[] = [];
  rig.traverse((n: Json) => names.push(n.name));
  const rigScene = new Scene();
  rigScene.add(rig);
  const rigGltf = parseGLB(sceneToGLB(rigScene)).gltf;
  const graph =
    rigGltf.extensions?.KHR_interactivity?.graphs?.[0] ??
    rigGltf.extensions?.KHR_interactivity;
  const graphJson = JSON.stringify(graph || {});
  const nodeIdx = (n: string) =>
    rigGltf.nodes.findIndex((nd: Json) => nd.name === n);
  const leaf1 = nodeIdx('Closet_leaf1');
  assert(
    names.includes('Closet_frame') &&
      names.includes('Closet_leaf3_mesh') &&
      rig.children.filter((c: Json) => /_leaf\d$/.test(c.name)).length === 2 &&
      rigGltf.extensionsUsed.includes('KHR_interactivity') &&
      leaf1 >= 0 &&
      graphJson.includes(`/nodes/${leaf1}/rotation`) &&
      rigGltf.nodes.filter((n: Json) => n.extras?.interactivity).length === 2,
    'createDoorGroup (bifold 4) nests follower pivots and toggles them from the lead panel',
  );
  // Two rigs with the same name stay wired to their own follower panels.
  const twinScene = new Scene();
  for (const x of [0, 3]) {
    const r = Arch.createDoorGroup({operation: 'bifold', name: 'Twin'});
    r.position.x = x;
    twinScene.add(r);
  }
  const twinGltf = parseGLB(sceneToGLB(twinScene)).gltf;
  const twinJson = JSON.stringify(twinGltf.extensions?.KHR_interactivity ?? {});
  const followers = twinGltf.nodes
    .map((n: Json, i: number) => (n.name === 'Twin_leaf1' ? i : -1))
    .filter((i: number) => i >= 0);
  assert(
    followers.length === 2 &&
      followers.every((i: number) => twinJson.includes(`/nodes/${i}/rotation`)),
    'Same-named bifold rigs toggle their own follower panels',
  );
  const lost = Arch.createDoorGroup({operation: 'bifold', name: 'Lost'});
  lost.traverse((n: Json) => {
    if (n.name === 'Lost_leaf1') n.name = 'Renamed';
  });
  const lostScene = new Scene();
  lostScene.add(lost);
  const lostGltf = parseGLB(sceneToGLB(lostScene)).gltf;
  const leadIdx = lostGltf.nodes.findIndex(
    (n: Json) => n.name === 'Lost_leaf0',
  );
  const lostJson = JSON.stringify(lostGltf.extensions?.KHR_interactivity ?? {});
  const leadPtrs = lostJson.split(`/nodes/${leadIdx}/rotation`).length - 1;
  assert(
    leadPtrs === 2,
    `An unresolved toggleTransform target is skipped instead of moving the owner (${leadPtrs} lead pointers)`,
  );
  const swingRig = Arch.createDoorGroup({
    leaves: 2,
    style: 'arched',
    width: 1.6,
  });
  const slideRig = Arch.createDoorGroup({operation: 'barn', name: 'Barn'});
  const slideLeaf = slideRig.children.find(
    (c: Json) => c.name === 'Barn_leaf0',
  );
  const slideAct = slideLeaf?.userData.interactivity?.onSelect?.[0];
  const swingActs = swingRig.children
    .filter((c: Json) => /_leaf\d$/.test(c.name))
    .map((c: Json) => c.userData.interactivity?.onSelect?.[0]);
  assert(
    /^Door\d+$/.test(swingRig.name) &&
      swingActs.length === 2 &&
      swingActs.every(
        (a: Json) => a?.property === 'rotation' && Math.abs(a.to[1]) > 0.6,
      ) &&
      slideAct?.property === 'translation' &&
      Math.abs(slideAct.to[0] - slideLeaf.position.x) > 0.5,
    'createDoorGroup emits rotation toggles for swing leaves and translation toggles for barn leaves',
  );

  // WallGeometry baseboardSide & corniceSide (single-sided interior/exterior trim + cutaway interaction).
  {
    const baseOpts = {
      length: 4,
      height: 2.8,
      thickness: 0.2,
      baseboardHeight: 0.14,
      baseboardProjection: 0.02,
      corniceHeight: 0.12,
      corniceProjection: 0.04,
    };
    const bothW = new Arch.WallGeometry(baseOpts);
    const backW = new Arch.WallGeometry({
      ...baseOpts,
      baseboardSide: 'back',
      corniceSide: 'back',
    });
    const frontW = new Arch.WallGeometry({
      ...baseOpts,
      baseboardSide: 'front',
      corniceSide: 'front',
    });
    auditGeometry(backW, 'WallGeometry (baseboardSide=back, corniceSide=back)', {
      expectWatertight: true,
    });
    auditGeometry(
      frontW,
      'WallGeometry (baseboardSide=front, corniceSide=front)',
      {expectWatertight: true},
    );
    const zExtent = (g: Json) => {
      const p = g.getAttribute('position').array as Float32Array;
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 2; i < p.length; i += 3) {
        if (p[i] < lo) lo = p[i];
        if (p[i] > hi) hi = p[i];
      }
      return [lo, hi];
    };
    const [bLo, bHi] = zExtent(backW);
    const [fLo, fHi] = zExtent(frontW);
    // Cutaway on front (+Z) with corniceSide='front' must emit zero floating cornice on the cut face.
    const cutFrontTrim = new Arch.WallGeometry({
      ...baseOpts,
      cutaway: 'front',
      curbHeight: 0.2,
      baseboardSide: 'back',
      corniceSide: 'front',
    });
    const cutPos = cutFrontTrim.getAttribute('position').array as Float32Array;
    let maxZAboveCurb = -Infinity;
    for (let i = 0; i < cutPos.length; i += 3) {
      if (cutPos[i + 1] > 0.25 && cutPos[i + 2] > maxZAboveCurb) {
        maxZAboveCurb = cutPos[i + 2];
      }
    }
    assert(
      bLo < -0.13 &&
        Math.abs(bHi - 0.1) < 1e-4 &&
        Math.abs(fLo + 0.1) < 1e-4 &&
        fHi > 0.13 &&
        backW.index.count < bothW.index.count &&
        maxZAboveCurb < 0,
      `WallGeometry baseboardSide/corniceSide place trim on requested face only and omit trim on cutaway face (backZ=[${bLo.toFixed(3)},${bHi.toFixed(3)}], cutAbove=${maxZAboveCurb.toFixed(3)})`,
    );
  }

  // RoofGeometry flat-parapet openSides: all 16 subsets stay watertight 2-manifold with correct side omission.
  {
    const dirs: Array<'n' | 's' | 'e' | 'w'> = ['n', 's', 'e', 'w'];
    const deckOnly = new Arch.RoofGeometry({
      style: 'flat-parapet',
      width: 6,
      depth: 4,
      height: 0.8,
      fasciaHeight: 0.2,
      openSides: ['north', 'south', 'east', 'west'],
    });
    const deckCenter = new Arch.RoofGeometry({
      style: 'flat-parapet',
      width: 6,
      depth: 4,
      height: 0.8,
      fasciaHeight: 0.2,
      openSides: ['n', 's', 'e', 'w'],
      origin: 'center',
    });
    for (let mask = 0; mask < 16; mask++) {
      const openSides = dirs.filter((_, i) => Boolean(mask & (1 << i)));
      const rg = new Arch.RoofGeometry({
        style: 'flat-parapet',
        width: 6,
        depth: 4,
        height: 0.8,
        fasciaHeight: 0.2,
        parapetThickness: 0.24,
        openSides,
      });
      auditGeometry(rg, `RoofGeometry flat-parapet openSides=[${openSides.join(',')}]`, {
        expectWatertight: true,
      });
      // Verify vertices above fasciaH only exist on closed sides.
      const pos = rg.getAttribute('position').array as Float32Array;
      let hasParapet = false;
      let maxParapetY = 0;
      for (let i = 0; i < pos.length; i += 3) {
        if (pos[i + 1] > 0.21) {
          hasParapet = true;
          if (pos[i + 1] > maxParapetY) maxParapetY = pos[i + 1];
        }
      }
      const expectParapet = mask !== 15;
      assert(
        hasParapet === expectParapet &&
          (!expectParapet || Math.abs(maxParapetY - 1.0) < 1e-4),
        `flat-parapet mask=${mask} (${openSides.join(',')}) parapet presence=${hasParapet}`,
      );
    }
    // Opening N (-Z) removes parapet at z = -2 while keeping S (+Z) parapet at z = +2;
    // opening E (+X) removes parapet at x = +3 while keeping W (-X) parapet at x = -3.
    const hasParapetAt = (
      geo: Json,
      pred: (cx: number, cz: number) => boolean,
    ): boolean => {
      const p = geo.getAttribute('position').array as Float32Array;
      const idx = geo.index.array as Uint16Array | Uint32Array;
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t] * 3;
        const i1 = idx[t + 1] * 3;
        const i2 = idx[t + 2] * 3;
        const cy = (p[i0 + 1] + p[i1 + 1] + p[i2 + 1]) / 3;
        if (cy <= 0.4) continue;
        const cx = (p[i0] + p[i1] + p[i2]) / 3;
        const cz = (p[i0 + 2] + p[i1 + 2] + p[i2 + 2]) / 3;
        if (pred(cx, cz)) return true;
      }
      return false;
    };
    const openN = new Arch.RoofGeometry({
      style: 'flat-parapet',
      width: 6,
      depth: 4,
      height: 0.8,
      fasciaHeight: 0.2,
      openSides: ['n'],
    });
    const openE = new Arch.RoofGeometry({
      style: 'flat-parapet',
      width: 6,
      depth: 4,
      height: 0.8,
      fasciaHeight: 0.2,
      openSides: ['e'],
    });
    const hasMidNorthParapet = hasParapetAt(
      openN,
      (cx, cz) => Math.abs(cx) < 1.5 && cz < -1.5,
    );
    const hasMidSouthParapet = hasParapetAt(
      openN,
      (cx, cz) => Math.abs(cx) < 1.5 && cz > 1.5,
    );
    const hasMidEastParapet = hasParapetAt(
      openE,
      (cx, cz) => Math.abs(cz) < 1.0 && cx > 2.5,
    );
    const hasMidWestParapet = hasParapetAt(
      openE,
      (cx, cz) => Math.abs(cz) < 1.0 && cx < -2.5,
    );
    assert(
      !hasMidNorthParapet &&
        hasMidSouthParapet &&
        !hasMidEastParapet &&
        hasMidWestParapet &&
        deckOnly.index.count === 36 &&
        Math.abs(deckCenter.boundingBox.min.y + 0.1) < 1e-4 &&
        Math.abs(deckCenter.boundingBox.max.y - 0.1) < 1e-4,
      'flat-parapet openSides omits exact cardinal edges (N=-Z, S=+Z, E=+X, W=-X) and centers all-open deck cleanly',
    );
  }

  // createDoorGroup: frameMaterial / {frame, leaf}, openFraction ajar pose, and linkedLeaves.
  {
    const frameMat = new MeshStandardMaterial({color: 0xffffff});
    const leafMat = new MeshStandardMaterial({color: 0x6b4423});
    const glassMat = new MeshStandardMaterial({color: 0x88ccff});
    const hwMat = new MeshStandardMaterial({color: 0xd4af37});
    const byMap = Arch.createDoorGroup(
      {style: 'french', leaves: 2, name: 'FrenchMap'},
      {frame: frameMat, leaf: [leafMat, glassMat, hwMat]},
    );
    const byOpt = Arch.createDoorGroup(
      {style: 'panel-4', name: 'OptFrame', frameMaterial: frameMat},
      leafMat,
    );
    const frameMesh1 = byMap.children.find((c: Json) => c.name === 'FrenchMap_frame');
    const leafMesh1 = byMap.children
      .find((c: Json) => c.name === 'FrenchMap_leaf0')
      ?.children?.[0];
    const frameMesh2 = byOpt.children.find((c: Json) => c.name === 'OptFrame_frame');
    const leafMesh2 = byOpt.children
      .find((c: Json) => c.name === 'OptFrame_leaf0')
      ?.children?.[0];
    assert(
      frameMesh1?.material === frameMat &&
        Array.isArray(leafMesh1?.material) &&
        leafMesh1.material[0] === leafMat &&
        frameMesh2?.material === frameMat &&
        leafMesh2?.material === leafMat,
      'createDoorGroup supports separate frame vs leaf materials via {frame, leaf} or options.frameMaterial',
    );

    // Initial ajar pose (`openFraction: 0.35`) and mostly-open pose (`openFraction: 0.85`).
    const ajar = Arch.createDoorGroup({
      width: 0.9,
      hinge: 'left',
      openFraction: 0.35,
      openAngleDeg: 100,
      name: 'AjarDoor',
    });
    const ajarPivot = ajar.children.find((c: Json) => c.name === 'AjarDoor_leaf0');
    const ajarAct = ajarPivot?.userData.interactivity?.onSelect?.[0];
    const expectedAjarSin = Math.sin(((-35 * Math.PI) / 180) * 0.5);
    const mostlyOpen = Arch.createDoorGroup({
      width: 0.9,
      hinge: 'left',
      openFraction: 0.85,
      openAngleDeg: 100,
      name: 'OpenDoor',
    });
    const openPivot = mostlyOpen.children.find(
      (c: Json) => c.name === 'OpenDoor_leaf0',
    );
    const openAct = openPivot?.userData.interactivity?.onSelect?.[0];
    const ajarSlider = Arch.createDoorGroup({
      operation: 'barn',
      width: 1.0,
      openFraction: 0.4,
      name: 'AjarBarn',
    });
    const barnPivot = ajarSlider.children.find(
      (c: Json) => c.name === 'AjarBarn_leaf0',
    );
    const barnAct = barnPivot?.userData.interactivity?.onSelect?.[0];
    assert(
      Math.abs(ajarPivot.quaternion.y - expectedAjarSin) < 1e-4 &&
        Math.abs(ajarAct.to[1] - Math.sin((-50 * Math.PI) / 180)) < 1e-4 &&
        JSON.stringify(ajarAct.from) === JSON.stringify([0, 0, 0, 1]) &&
        JSON.stringify(openAct.to) === JSON.stringify([0, 0, 0, 1]) &&
        Math.abs(openAct.from[1] - Math.sin((-50 * Math.PI) / 180)) < 1e-4 &&
        barnPivot.position.x > 0.3 &&
        Math.abs(barnAct.from[0]) < 1e-5 &&
        barnAct.to[0] > barnPivot.position.x,
      'createDoorGroup honors initial openFraction (ajar opens fully then closes; >=0.5 closes first then opens)',
    );

    // linkedLeaves: double swing & OXXO slider share one toggle variable per leaf across all lead triggers,
    // and two identically-named linked rigs stay isolated.
    const linkedScene = new Scene();
    for (const x of [0, 4]) {
      const dbl = Arch.createDoorGroup({
        style: 'french',
        leaves: 2,
        width: 1.6,
        linkedLeaves: true,
        name: 'LinkedTwin',
      });
      dbl.position.x = x;
      linkedScene.add(dbl);
    }
    const linkedGltf = parseGLB(sceneToGLB(linkedScene)).gltf;
    const lGraph =
      linkedGltf.extensions?.KHR_interactivity?.graphs?.[0] ??
      linkedGltf.extensions?.KHR_interactivity;
    const leafNodes = linkedGltf.nodes
      .map((n: Json, i: number) => ({name: n.name, i}))
      .filter((x: Json) => /^LinkedTwin_leaf[01]$/.test(x.name));
    // 2 doors x 2 leaves = 4 leaf nodes -> 4 shared bool variables (NOT 8!), one per leaf node.
    const toggleVars = (lGraph?.variables ?? []).filter((v: Json) =>
      String(v.id).startsWith('__toggle_'),
    );
    // Every leaf node pointer appears across both triggers of its own rig.
    const lJson = JSON.stringify(lGraph || {});
    const allLeavesWired = leafNodes.every((lf: Json) =>
      lJson.includes(`/nodes/${lf.i}/rotation`),
    );
    // OXXO linked slider only links the 2 operable X leaves (fixed O panels stay non-interactive).
    const oxxo = Arch.createDoorGroup({
      operation: 'slider',
      trackPattern: 'OXXO',
      width: 3.2,
      linkedLeaves: true,
      name: 'Patio',
    });
    const oxxoTriggers = oxxo.children.filter(
      (c: Json) => c.userData?.interactivity?.onSelect,
    );
    assert(
      leafNodes.length === 4 &&
        toggleVars.length === 4 &&
        allLeavesWired &&
        oxxoTriggers.length === 2 &&
        oxxoTriggers.every(
          (c: Json) => c.userData.interactivity.onSelect.length === 2,
        ),
      `createDoorGroup linkedLeaves shares toggle state across sibling leaves, isolates same-named rigs, and skips fixed slider panels (vars=${toggleVars.length})`,
    );
  }

  // --- WallNetworkGeometry & buildWallNetwork ---
  {
    const lNet = new Arch.WallNetworkGeometry({
      walls: [
        {start: [0, 0], end: [4, 0]},
        {start: [4, 0], end: [4, 3]},
      ],
    });
    auditGeometry(lNet, 'WallNetworkGeometry 90-deg L-corner', {
      expectWatertight: true,
    });

    const roomNet = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      defaultThickness: 0.2,
      baseboardHeight: 0.12,
      walls: [
        {
          id: 'south',
          start: [0, 0],
          end: [5, 0],
          openings: [{x: 0, y: 0, width: 0.95, height: 2.1}],
        },
        {
          id: 'east',
          start: [5, 0],
          end: [5, 4],
          openings: [{x: 0, y: 0.9, width: 1.2, height: 1.2, arch: 'semicircular'}],
        },
        {id: 'north', start: [5, 4], end: [0, 4]},
        {id: 'west', start: [0, 4], end: [0, 0]},
      ],
    });
    auditGeometry(roomNet, 'WallNetworkGeometry closed room + openings + baseboards', {
      expectWatertight: true,
    });

    // T-junction with mixed thicknesses AND mixed heights (2.8m main wall + 1.1m shower pony wall)
    const tNet = new Arch.WallNetworkGeometry({
      walls: [
        {id: 'main', start: [0, 0], end: [6, 0], thickness: 0.24, height: 2.8},
        {id: 'pony', start: [3, 0], end: [3, 2.5], thickness: 0.12, height: 1.1},
      ],
    });
    auditGeometry(tNet, 'WallNetworkGeometry mixed-thickness mixed-height T-junction', {
      expectWatertight: true,
    });

    // X-intersection (4-way crossing) + opening on split wall
    const xNet = new Arch.WallNetworkGeometry({
      walls: [
        {
          id: 'ew',
          start: [0, 2],
          end: [6, 2],
          openings: [{x: -1.5, y: 0, width: 0.9, height: 2.1}],
        },
        {id: 'ns', start: [3, 0], end: [3, 4], thickness: 0.16},
      ],
    });
    auditGeometry(xNet, 'WallNetworkGeometry X-intersection + split opening', {
      expectWatertight: true,
    });

    // Acute 35-deg corner hitting miterLimit bevel fallback
    const acuteNet = new Arch.WallNetworkGeometry({
      miterLimit: 1.8,
      walls: [
        {start: [0, 0], end: [3, 0], thickness: 0.2},
        {start: [0, 0], end: [2.5, 1.75], thickness: 0.2},
      ],
    });
    auditGeometry(acuteNet, 'WallNetworkGeometry acute corner miterLimit bevel', {
      expectWatertight: true,
    });

    // Opening colliding with a junction emits structured warning without breaking watertightness
    const warnNet = new Arch.WallNetworkGeometry({
      walls: [
        {
          id: 'short_wing',
          start: [0, 0],
          end: [2, 0],
          openings: [{x: -0.95, y: 0, width: 0.9, height: 2.1}],
        },
        {id: 'cross', start: [0, 0], end: [0, 2]},
      ],
    });
    auditGeometry(warnNet, 'WallNetworkGeometry colliding opening safely skipped', {
      expectWatertight: true,
    });
    assert(
      Array.isArray(warnNet.userData?.warnings) &&
        warnNet.userData.warnings.length >= 1,
      'WallNetworkGeometry records warning when an opening overlaps a junction trim',
    );

    // buildWallNetwork returns a Group with 3-slot materials and exports cleanly to GLB
    const netScene = new Scene();
    const netGroup = Arch.buildWallNetwork(
      {
        levelY: 3.0,
        walls: [
          {start: [0, 0], end: [4, 0]},
          {start: [4, 0], end: [4, 3]},
          {start: [2, 0], end: [2, 3]},
        ],
      },
      [
        new MeshStandardMaterial({color: 0xe2e8f0}),
        new MeshStandardMaterial({color: 0xf8fafc}),
        new MeshStandardMaterial({color: 0x94a3b8}),
      ],
    );
    netScene.add(netGroup);
    const netGlb = sceneToGLB(netScene);
    assert(
      netGlb instanceof Uint8Array &&
        netGlb.byteLength > 200 &&
        Math.abs(netGroup.children[0].geometry.boundingBox.min.y - 3.0) < 1e-4,
      'buildWallNetwork honors levelY, 3-entry materials, and exports to GLB',
    );

    // Additional edge cases: collinear mixed-thickness transition, 3-way 120-deg Y-junction,
    // cornices + baseboards together, and empty/degenerate walls safety.
    const colNet = new Arch.WallNetworkGeometry({
      walls: [
        {start: [0, 0], end: [3, 0], thickness: 0.3, height: 2.8},
        {start: [3, 0], end: [6, 0], thickness: 0.14, height: 2.4},
      ],
    });
    auditGeometry(colNet, 'WallNetworkGeometry collinear mixed-thickness mixed-height', {
      expectWatertight: true,
    });

    const yNet = new Arch.WallNetworkGeometry({
      baseboardHeight: 0.1,
      corniceHeight: 0.12,
      walls: [
        {start: [0, 0], end: [2, 0]},
        {start: [0, 0], end: [-1, 1.732]},
        {start: [0, 0], end: [-1, -1.732]},
      ],
    });
    auditGeometry(yNet, 'WallNetworkGeometry 3-way 120-deg Y-junction + baseboards & cornices', {
      expectWatertight: true,
    });

    const emptyNet = new Arch.WallNetworkGeometry({walls: []});
    assert(
      emptyNet.getAttribute('position').array.length === 0 &&
        emptyNet.index.array.length === 0,
      'WallNetworkGeometry handles empty wall list safely',
    );
  }

  // --- Interactive Window & Elevator Rigs (createWindowGroup & createElevatorGroup) ---
  {
    const auditGroupMeshes = (grp: any, prefix: string) => {
      const visit = (n: any) => {
        if (n?.geometry) {
          auditGeometry(n.geometry, `${prefix}/${n.name}`, {
            expectWatertight: true,
          });
        }
        for (const ch of n?.children ?? []) visit(ch);
      };
      visit(grp);
    };

    const makeVmForScene = (sc: Scene) => {
      const glb = sceneToGLB(sc);
      const gltf = parseGLB(glb).gltf;
      const ext = gltf.extensions?.KHR_interactivity;
      const graph = Array.isArray(ext?.graphs) ? ext.graphs[ext.graph ?? 0] : ext;
      const wm = resolveNodeWorldMatrices(gltf);
      const meshes: any[] = [];
      for (let i = 0; i < (gltf.nodes?.length ?? 0); i++) {
        const nd = gltf.nodes[i];
        if (typeof nd.mesh === 'number') {
          const transform = mat4Create();
          transform.set(wm[i]);
          const normalMatrix = new Float32Array(9);
          mat3NormalFromMat4(normalMatrix, transform);
          meshes.push({
            name: nd.name || `Mesh_${i}`,
            nodeIndex: i,
            transform,
            normalMatrix,
            visible: true,
            primitives: [],
          });
        }
      }
      const viewer: any = {
        gltf,
        meshes,
        worldMatrices: wm,
        initialNodeTransforms: gltf.nodes.map((n: any) => ({
          t: n.translation ? [...n.translation] : [0, 0, 0],
          r: n.rotation ? [...n.rotation] : [0, 0, 0, 1],
          s: n.scale ? [...n.scale] : [1, 1, 1],
        })),
        render: () => {},
        container: {dispatchEvent: () => true},
      };
      const vm = new InteractivityVM(viewer, gltf, graph);
      return {glb, gltf, viewer, vm};
    };

    // 1. createWindowGroup across all operable & fixed styles
    for (const [label, wOpts] of [
      ['casement 1-leaf', {style: 'casement', name: 'WinCas1', width: 0.9, height: 1.3, casing: true}],
      ['casement 2-leaf linked', {style: 'casement', leaves: 2, linkedSashes: true, name: 'WinCas2', width: 1.5, height: 1.4}],
      ['single-hung', {style: 'single-hung', name: 'WinSH', width: 1.0, height: 1.5}],
      ['double-hung', {style: 'double-hung', name: 'WinDH', width: 1.0, height: 1.5, origin: 'center'}],
      ['slider XO', {style: 'slider', trackPattern: 'XO', name: 'WinSlXO', width: 1.8, height: 1.2}],
      ['slider OXXO linked', {style: 'slider', trackPattern: 'OXXO', linkedSashes: true, name: 'WinSlOXXO', width: 2.8, height: 1.2}],
      ['awning', {style: 'awning', name: 'WinAwn', width: 1.1, height: 0.7}],
      ['hopper', {style: 'hopper', name: 'WinHop', width: 1.1, height: 0.7}],
      ['fixed fallback', {style: 'fixed', name: 'WinFix', width: 1.2, height: 1.4}],
    ] as const) {
      const wg = Arch.createWindowGroup(wOpts);
      auditGroupMeshes(wg, `createWindowGroup(${label})`);
    }

    // Execute KHR_interactivity on casement, double-hung, slider, awning windows
    const winScene = new Scene();
    const wCas = Arch.createWindowGroup({style: 'casement', leaves: 2, linkedSashes: true, name: 'CasWin', duration: 0.2});
    const wDH = Arch.createWindowGroup({style: 'double-hung', name: 'DHWin', duration: 0.2});
    const wAwn = Arch.createWindowGroup({style: 'awning', name: 'AwnWin', duration: 0.2});
    const wSl = Arch.createWindowGroup({style: 'slider', trackPattern: 'XO', name: 'SlWin', duration: 0.2});
    winScene.add(wCas, wDH, wAwn, wSl);

    const {gltf: wGltf, viewer: wViewer, vm: wVm} = makeVmForScene(winScene);
    const selectByMesh = (vm: InteractivityVM, viewer: any, name: string) => {
      const m = viewer.meshes.find((x: any) => x.name === name);
      assert(Boolean(m), `Found mesh ${name} in compiled GLB`);
      vm.fireOnSelect({meshName: m.name, nodeIndex: m.nodeIndex});
      for (let i = 0; i < 6; i++) vm.tick(0.05);
    };

    // Linked 2-leaf casement opens both sashes outward around Y
    selectByMesh(wVm, wViewer, 'CasWin_sash0_mesh');
    const cas0 = wGltf.nodes.find((n: any) => n.name === 'CasWin_sash0');
    const cas1 = wGltf.nodes.find((n: any) => n.name === 'CasWin_sash1');
    assert(
      cas0.rotation[1] < -0.5 && cas1.rotation[1] > 0.5,
      `createWindowGroup linked casement rotates both sashes outward (q0.y=${cas0.rotation[1].toFixed(2)}, q1.y=${cas1.rotation[1].toFixed(2)})`,
    );
    // Second click closes both back to identity
    selectByMesh(wVm, wViewer, 'CasWin_sash1_mesh');
    assert(
      Math.abs(cas0.rotation[1]) < 1e-3 && Math.abs(cas1.rotation[1]) < 1e-3,
      'createWindowGroup linked casement toggles cleanly back to closed',
    );

    // Double-hung lower sash slides +Y, upper sash slides -Y
    const dhLowNode = wGltf.nodes.find((n: any) => n.name === 'DHWin_sash0');
    const dhUpNode = wGltf.nodes.find((n: any) => n.name === 'DHWin_sash1');
    const dhLowStart = dhLowNode.translation[1];
    const dhUpStart = dhUpNode.translation[1];
    selectByMesh(wVm, wViewer, 'DHWin_sash0_mesh');
    selectByMesh(wVm, wViewer, 'DHWin_sash1_mesh');
    assert(
      dhLowNode.translation[1] > dhLowStart + 0.3 &&
        dhUpNode.translation[1] < dhUpStart - 0.3,
      `createWindowGroup double-hung slides lower sash +Y and upper sash -Y`,
    );

    // Awning tilts outward around X axis
    selectByMesh(wVm, wViewer, 'AwnWin_sash0_mesh');
    const awnNode = wGltf.nodes.find((n: any) => n.name === 'AwnWin_sash0');
    assert(
      awnNode.rotation[0] < -0.3,
      `createWindowGroup awning tilts around X axis (q.x=${awnNode.rotation[0].toFixed(2)})`,
    );

    // Slider XO moves operable sash along X
    const sl0 = wGltf.nodes.find((n: any) => n.name === 'SlWin_sash0');
    const sl1 = wGltf.nodes.find((n: any) => n.name === 'SlWin_sash1');
    const sl0Start = sl0.translation[0];
    const sl1Start = sl1.translation[0];
    selectByMesh(wVm, wViewer, 'SlWin_sash0_mesh');
    selectByMesh(wVm, wViewer, 'SlWin_sash1_mesh');
    assert(
      Math.abs(sl0.translation[0] - sl0Start) + Math.abs(sl1.translation[0] - sl1Start) > 0.3,
      'createWindowGroup slider translates operable sash horizontally along X',
    );
    wVm.dispose();

    // 2. createElevatorGroup (3 floors, bi-parting + single-slide doors, shaft rails, hall & cab buttons)
    const elevScene = new Scene();
    const elev = Arch.createElevatorGroup({
      name: 'MainLift',
      width: 1.6,
      depth: 1.7,
      height: 2.4,
      floors: [0, 3.0, 6.0],
      initialFloor: 0,
      duration: 0.25,
      doorDuration: 0.2,
    });
    auditGroupMeshes(elev, 'createElevatorGroup(3-floor bi-parting)');
    const singleElev = Arch.createElevatorGroup({
      name: 'ServiceLift',
      doorType: 'single-slide',
      shaft: false,
      handrail: false,
    });
    auditGroupMeshes(singleElev, 'createElevatorGroup(single-slide minimal)');

    const cabGroup = elev.children.find((c: any) => c.name === 'MainLift_cab');
    const cabFloor = cabGroup?.children.find((c: any) => c.name === 'MainLift_cab_floor');
    assert(
      cabFloor?.userData?.xr?.navigable === true,
      'createElevatorGroup marks cab floor userData.xr.navigable = true for walkthrough riding',
    );

    elevScene.add(elev);
    const {gltf: eGltf, viewer: eViewer, vm: eVm} = makeVmForScene(elevScene);
    const cabNode = eGltf.nodes.find((n: any) => n.name === 'MainLift_cab');
    const door0Node = eGltf.nodes.find((n: any) => n.name === 'MainLift_door0');
    const door1Node = eGltf.nodes.find((n: any) => n.name === 'MainLift_door1');
    const d0Start = door0Node.translation[0];
    const d1Start = door1Node.translation[0];

    // Click door leaf -> both bi-parting doors slide open in sync
    selectByMesh(eVm, eViewer, 'MainLift_door0_mesh');
    assert(
      door0Node.translation[0] < d0Start - 0.3 &&
        door1Node.translation[0] > d1Start + 0.3,
      `createElevatorGroup bi-parting doors slide open in sync (dx0=${(door0Node.translation[0] - d0Start).toFixed(2)}, dx1=${(door1Node.translation[0] - d1Start).toFixed(2)})`,
    );

    // Click Floor 2 interior button -> cab rides to y = 3.0m
    selectByMesh(eVm, eViewer, 'MainLift_btn_1');
    assert(
      Math.abs((cabNode.translation?.[1] ?? 0) - 3.0) < 0.02,
      `createElevatorGroup Floor 2 button moves cab to y=3.0m (got ${cabNode.translation?.[1]?.toFixed(3)})`,
    );

    // Click Floor 3 interior button -> cab rides to y = 6.0m
    selectByMesh(eVm, eViewer, 'MainLift_btn_2');
    assert(
      Math.abs((cabNode.translation?.[1] ?? 0) - 6.0) < 0.02,
      `createElevatorGroup Floor 3 button moves cab to y=6.0m (got ${cabNode.translation?.[1]?.toFixed(3)})`,
    );

    // Click Ground floor exterior hall call button -> cab returns to y = 0.0m
    selectByMesh(eVm, eViewer, 'MainLift_call_0');
    assert(
      Math.abs(cabNode.translation?.[1] ?? 99) < 0.02,
      `createElevatorGroup Ground hall call button returns cab to y=0.0m (got ${cabNode.translation?.[1]?.toFixed(3)})`,
    );
    eVm.dispose();

    const elevUsdz = elevScene.toUSDZ();
    assert(
      elevUsdz[0] === 0x50 && elevUsdz[1] === 0x4b && elevUsdz.byteLength > 1000,
      `createElevatorGroup exports valid Apple USDZ (${elevUsdz.byteLength} bytes)`,
    );
  }
}

// 13. Phase N1: Multi-flight, 90°/180° winder, spiral top landing, railings, and author-time frames
{
  console.log('\n--- Section 13: Phase N1 Multi-Flight & Winder Stairs ---');

  // 13a. 90° winder L-shape (right and left, solid and open, with railings)
  const winderLR = new Arch.StaircaseGeometry({
    mode: 'winder-l',
    turn: 'right',
    rise: 2.8,
    width: 1.0,
    winderSteps: 3,
    railings: true,
  });
  auditGeometry(
    winderLR,
    'StaircaseGeometry (winder-l right, 3 kite treads + railings)',
    {expectWatertight: true},
  );
  assert(
    Boolean(
      winderLR.userData?.frames?.bottom &&
        winderLR.userData?.frames?.landing_0 &&
        winderLR.userData?.frames?.top,
    ),
    'winder-l attaches bottom, landing_0, and top author-time frames',
  );
  assert(
    Math.abs(winderLR.userData.frames.bottom.position[1]) < 1e-4 &&
      Math.abs(winderLR.userData.frames.top.position[1] - 2.8) < 1e-3,
    `winder-l frame elevations span [0, 2.8] (got [${winderLR.userData.frames.bottom.position[1].toFixed(3)}, ${winderLR.userData.frames.top.position[1].toFixed(3)}])`,
  );

  auditGeometry(
    new Arch.StaircaseGeometry({
      mode: 'winder-l',
      turn: 'left',
      rise: 3.0,
      width: 1.1,
      solid: false,
      winderSteps: 4,
    }),
    'StaircaseGeometry (winder-l left, open stringers, 4 kite treads)',
    {expectWatertight: true},
  );

  // 13b. 180° winder U-shape (right and left, with railings + top landing)
  const winderU = new Arch.StaircaseGeometry({
    mode: 'winder-u',
    turn: 'left',
    rise: 3.0,
    width: 1.0,
    winderSteps: 6,
    topLanding: true,
    railings: true,
  });
  auditGeometry(
    winderU,
    'StaircaseGeometry (winder-u left, 6 kite treads + topLanding + railings)',
    {expectWatertight: true},
  );
  assert(
    Math.abs(winderU.userData.frames.top.position[1] - 3.0) < 1e-3 &&
      Math.abs(winderU.userData.frames.top.normal[2] + 1) < 1e-3,
    `winder-u exits along -Z at y=3.0 (normal=${JSON.stringify(winderU.userData.frames.top.normal)})`,
  );

  // 13c. Arbitrary N-flight staircase (4 flights with mixed left/right landings, straight landing, and winder)
  const multi4 = new Arch.StaircaseGeometry({
    mode: 'multi-flight',
    rise: 4.5,
    width: 1.05,
    topLanding: 1.2,
    railings: true,
    flights: [
      {steps: 6, turn: 'right', corner: 'landing', landingDepth: 1.2},
      {steps: 5, turn: 'left', corner: 'winder', winderSteps: 3},
      {steps: 5, turn: 'straight', corner: 'landing', landingDepth: 1.0},
      {steps: 6},
    ],
  });
  auditGeometry(
    multi4,
    'StaircaseGeometry (4-flight mixed landing + winder + straight + topLanding + railings)',
    {expectWatertight: true},
  );
  assert(
    multi4.userData.arch.steps === 25 &&
      Boolean(
        multi4.userData.frames.bottom &&
          multi4.userData.frames.landing_0 &&
          multi4.userData.frames.landing_1 &&
          multi4.userData.frames.landing_2 &&
          multi4.userData.frames.top,
      ),
    `4-flight stair has 25 total steps (got ${multi4.userData.arch.steps}) and 5 frames (bottom, landing_0..2, top)`,
  );
  assert(
    Math.abs(multi4.userData.frames.top.position[1] - 4.5) < 1e-3,
    `4-flight stair top frame sits at y=4.5 (got ${multi4.userData.frames.top.position[1].toFixed(3)})`,
  );

  // 13d. Default multi-flight (no flights array -> 3 flights with two 90° landings)
  const multiDefault = new Arch.StaircaseGeometry({
    mode: 'multi-flight',
    rise: 3.2,
    width: 1.0,
    origin: 'center',
  });
  auditGeometry(
    multiDefault,
    'StaircaseGeometry (default 3-flight centered)',
    {expectWatertight: true},
  );
  assert(
    Math.abs(
      multiDefault.userData.frames.top.position[1] -
        multiDefault.userData.frames.bottom.position[1] -
        3.2,
    ) < 1e-3,
    'origin="center" shifts frames consistently preserving deltaY=3.2',
  );

  // 13e. Spiral staircase with optional topLanding + railings
  const spiralTop = new Arch.StaircaseGeometry({
    mode: 'spiral',
    turn: 'right',
    rise: 3.0,
    width: 0.95,
    turns: 1.0,
    topLanding: 1.1,
    railings: true,
  });
  auditGeometry(
    spiralTop,
    'StaircaseGeometry (spiral + topLanding + railings)',
    {expectWatertight: true},
  );
  assert(
    Math.abs(spiralTop.userData.frames.bottom.position[1]) < 1e-4 &&
      Math.abs(spiralTop.userData.frames.top.position[1] - 3.0) < 1e-3,
    'spiral with topLanding exposes bottom (y=0) and top (y=3.0) frames',
  );

  // 13f. Existing l-shape and u-shape with railings + topLanding
  auditGeometry(
    new Arch.StaircaseGeometry({
      mode: 'l-shape',
      turn: 'right',
      rise: 2.8,
      width: 1.0,
      topLanding: true,
      railings: true,
    }),
    'StaircaseGeometry (l-shape + topLanding + railings)',
    {expectWatertight: true},
  );
  auditGeometry(
    new Arch.StaircaseGeometry({
      mode: 'u-shape',
      turn: 'right',
      rise: 2.8,
      width: 1.0,
      topLanding: true,
      railings: true,
    }),
    'StaircaseGeometry (u-shape + topLanding + railings)',
    {expectWatertight: true},
  );

  // 13g. Adversarial bounds on flights array
  auditGeometry(
    new Arch.StaircaseGeometry({
      flights: [
        {steps: 0, corner: 'winder', winderSteps: 99, turn: 'left'},
        {steps: -5, corner: 'winder-180', winderSteps: 1, turn: 'right'},
        {steps: 2},
      ],
      rise: 2.4,
      width: 0.9,
    }),
    'StaircaseGeometry (adversarial flights clamped cleanly)',
    {expectWatertight: true},
  );
}

// PR 2 additions: bypass doors, trimless / pocket returns, handle defaults,
// return grilles, two-finish frames, round / corner windows, cable railings,
// and recessed cove / linear channel geometry.
{
  console.log('\n--- Bypass, trimless, handles, clad frames, cable rails, coves ---');
  // tslint:disable-next-line:no-any Geometry / glTF / metadata JSON.
  type Json = any;
  const triCount = (g: Json) => (g.index ? g.index.count / 3 : 0);
  const bbox = (g: Json) => {
    const p = g.getAttribute('position').array as Float32Array;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let c = 0; c < 3; c++) {
        lo[c] = Math.min(lo[c], p[i + c]);
        hi[c] = Math.max(hi[c], p[i + c]);
      }
    }
    return {lo, hi};
  };
  const groupMats = (g: Json) => (g.groups || []).map((gr: Json) => gr.materialIndex);
  const diagCodes = (o: Json) => ((o && o.__tlKitDiags) || []).map((d: Json) => `${d.code}:${d.symbol}`);

  // 1. Bypass closet doors (2 and 3 panels).
  for (const n of [2, 3]) {
    const o = {operation: 'bypass', leaves: n, width: 1.8, style: 'flush'};
    const all = new Arch.DoorGeometry(o);
    const info = all.userData.leaves;
    const frame = new Arch.DoorGeometry({...o, part: 'frame'});
    const per = info.map((lf: Json) => new Arch.DoorGeometry({...o, part: 'leaves', leafIndex: lf.index}));
    const zs = new Set(info.map((lf: Json) => lf.pivot[2]));
    assert(
      info.length === n &&
        info.every((lf: Json) => lf.motion === 'slide' && lf.operation === 'bypass' && lf.travel > 0.5) &&
        zs.size === n &&
        triCount(frame) + per.reduce((a: number, g: Json) => a + triCount(g), 0) === triCount(all) &&
        all.parameters.handle === 'recessed-pull' &&
        bbox(all).lo[1] >= -1e-6,
      `DoorGeometry bypass (${n} panels): staggered tracks, slide metadata, partition, recessed-pull default, grounded`,
    );
    per.forEach((g: Json, i: number) =>
      auditGeometry(g, `DoorGeometry bypass ${n} leaf ${i}`, {expectWatertight: true}),
    );
    auditGeometry(frame, `DoorGeometry bypass ${n} frame + track + guide`, {expectWatertight: true});
    const ajar = new Arch.DoorGeometry({...o, openFraction: 1}).userData.leaves;
    assert(
      Math.abs(ajar[0].offset - ajar[0].travel) < 1e-6 && ajar.slice(1).every((lf: Json) => lf.offset === 0),
      `DoorGeometry bypass (${n}) static openFraction slides only panel 0 open`,
    );
  }
  const bypassRig = Arch.createDoorGroup({operation: 'bypass', leaves: 3, width: 2.4, name: 'Closet3'});
  const bpPivots = bypassRig.children.filter((c: Json) => /_leaf\d$/.test(c.name));
  const bpScene = new Scene();
  bpScene.add(bypassRig);
  const bpGltf = parseGLB(sceneToGLB(bpScene)).gltf;
  assert(
    bpPivots.length === 3 &&
      bpPivots.every(
        (pv: Json) =>
          pv.userData.xr?.interact === 'door' &&
          pv.userData.interactivity?.onSelect?.[0]?.property === 'translation',
      ) &&
      bpGltf.extensionsUsed.includes('KHR_interactivity') &&
      bpGltf.nodes.filter((nd: Json) => nd.extras?.interactivity).length === 3,
    'createDoorGroup (bypass 3): every panel is an interact:door pivot with its own KHR_interactivity slide',
  );
  const bpAjar = Arch.createDoorGroup({operation: 'bypass', openFraction: 1, name: 'BpAjar'});
  const bpA0 = bpAjar.children.find((c: Json) => c.name === 'BpAjar_leaf0');
  const bpA1 = bpAjar.children.find((c: Json) => c.name === 'BpAjar_leaf1');
  const bpInfo = bpAjar.userData.door.leaves;
  assert(
    Math.abs(bpA0.position.x - (bpInfo[0].pivot[0] + bpInfo[0].travel)) < 1e-5 &&
      Math.abs(bpA1.position.x - bpInfo[1].pivot[0]) < 1e-5 &&
      bpA0.userData.interactivity.onSelect[0].from !== undefined &&
      bpA1.userData.interactivity.onSelect[0].from === undefined,
    'createDoorGroup bypass openFraction poses only panel 0 and keeps the others closed',
  );

  // 2. Handle defaults by operation + explicit override + new handle geometry.
  const handleOf = (o: Json) => new Arch.DoorGeometry(o).parameters.handle;
  assert(
    handleOf({}) === 'lever' &&
      handleOf({operation: 'pocket'}) === 'edge-pull' &&
      handleOf({operation: 'bypass'}) === 'recessed-pull' &&
      handleOf({operation: 'slider'}) === 'pull' &&
      handleOf({operation: 'barn'}) === 'pull' &&
      handleOf({operation: 'bifold'}) === 'knob' &&
      handleOf({operation: 'pocket', handle: 'pull'}) === 'pull' &&
      handleOf({operation: 'swing', handle: 'recessed-pull'}) === 'recessed-pull',
    'DoorHandleStyle defaults by operation (swing lever, pocket edge-pull, bypass recessed-pull, slider pull) and explicit handle wins',
  );
  for (const handle of ['edge-pull', 'recessed-pull']) {
    const g = new Arch.DoorGeometry({handle, part: 'leaves', leafIndex: 0});
    const none = new Arch.DoorGeometry({handle: 'none', part: 'leaves', leafIndex: 0});
    assert(groupMats(g).includes(2) && triCount(g) > triCount(none), `DoorGeometry handle '${handle}' adds group-2 hardware`);
    auditGeometry(g, `DoorGeometry swing leaf (${handle})`, {expectWatertight: true});
  }
  auditGeometry(
    new Arch.DoorGeometry({operation: 'pocket', part: 'leaves', leafIndex: 0}),
    'DoorGeometry pocket leaf (default edge-pull)',
    {expectWatertight: true},
  );

  // 3. Trimless openings: flush drywall returns, pocket center slot.
  const trimSwing = new Arch.DoorGeometry({trimless: true, part: 'frame', width: 0.9});
  const cased = new Arch.DoorGeometry({part: 'frame', width: 0.9});
  const tb = bbox(trimSwing);
  assert(
    Math.abs(tb.hi[0] - (0.45 + 0.0125)) < 1e-4 &&
      Math.abs(tb.hi[1] - (2.1 + 0.0125)) < 1e-4 &&
      bbox(cased).hi[0] > 0.5 &&
      trimSwing.parameters.trimless === true,
    'DoorGeometry trimless: no casing, 12.5 mm flush returns on jambs and head',
  );
  auditGeometry(trimSwing, 'DoorGeometry trimless swing returns', {expectWatertight: true});
  const trimPocket = new Arch.DoorGeometry({operation: 'pocket', trimless: true, part: 'frame', slideSide: 'right'});
  const tpPos = trimPocket.getAttribute('position').array as Float32Array;
  let slotClear = true;
  let strikeSolid = false;
  for (let i = 0; i < tpPos.length; i += 3) {
    const [x, y, z] = [tpPos[i], tpPos[i + 1], tpPos[i + 2]];
    if (x > 0.45 && y < 2.0 && Math.abs(z) < 0.02) slotClear = false;
    if (x < -0.45 && y < 2.0 && Math.abs(z) > 0.09) strikeSolid = true;
  }
  assert(
    slotClear && strikeSolid && bbox(trimPocket).hi[0] < 0.45 + 0.013,
    'DoorGeometry trimless pocket: full-depth 90 deg return on the strike side, center slot on the pocket side',
  );
  auditGeometry(trimPocket, 'DoorGeometry trimless pocket returns', {expectWatertight: true});
  auditGeometry(
    new Arch.DoorGeometry({operation: 'bypass', trimless: true, part: 'frame'}),
    'DoorGeometry trimless bypass returns + track',
    {expectWatertight: true},
  );

  // 4. Return-air grille.
  const grille = new Arch.DoorGeometry({returnGrille: true, part: 'leaves', leafIndex: 0});
  const plain = new Arch.DoorGeometry({part: 'leaves', leafIndex: 0});
  assert(triCount(grille) > triCount(plain) + 100 && grille.parameters.returnGrille === true, 'DoorGeometry returnGrille adds louvered grille faces');
  auditGeometry(grille, 'DoorGeometry leaf with returnGrille', {expectWatertight: true});

  // 5. Two-finish frames (splitFrame / extFrame + intFrame material slots).
  const splitDoor = new Arch.DoorGeometry({style: 'french', leaves: 2, width: 1.5, splitFrame: true});
  const oneDoor = new Arch.DoorGeometry({style: 'french', leaves: 2, width: 1.5});
  const extOk = (g: Json) => {
    const p = g.getAttribute('position').array as Float32Array;
    const ix = g.index.array;
    const gr = g.groups.find((x: Json) => x.materialIndex === 0);
    for (let t = gr.start; t < gr.start + gr.count; t += 3) {
      const [a, b, c] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3];
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const nz = ux * vy - uy * vx;
      const l = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, nz);
      if (!(nz > 0.49 * l)) return false;
    }
    return true;
  };
  assert(
    groupMats(splitDoor).includes(3) && !groupMats(oneDoor).includes(3) && triCount(splitDoor) === triCount(oneDoor) && extOk(splitDoor),
    'DoorGeometry splitFrame moves interior-facing frame / leaf faces to group 3 without changing the mesh',
  );
  const cladRig = Arch.createDoorGroup(
    {operation: 'slider', style: 'french', name: 'Clad'},
    {extFrame: new MeshStandardMaterial(), intFrame: new MeshStandardMaterial(), glass: new MeshStandardMaterial()},
  );
  const cladMeshes: Json[] = [];
  cladRig.traverse((nd: Json) => nd.isMesh && cladMeshes.push(nd));
  assert(
    cladMeshes.length > 1 &&
      cladMeshes.every((m: Json) => Array.isArray(m.material) && m.material.length === 4 && groupMats(m.geometry).includes(3)),
    'createDoorGroup {extFrame, intFrame} assigns 4-slot two-finish materials to the frame and leaves',
  );
  const splitWin = new Arch.WindowGeometry({style: 'casement', splitFrame: true});
  assert(groupMats(splitWin).includes(3) && extOk(splitWin), 'WindowGeometry splitFrame (clad window) emits an interior group 3');
  const cladWin = Arch.createWindowGroup({style: 'double-hung', name: 'CladWin'}, {extFrame: new MeshStandardMaterial(), intFrame: new MeshStandardMaterial()});
  const cwMeshes: Json[] = [];
  cladWin.traverse((nd: Json) => nd.isMesh && cwMeshes.push(nd));
  const cwOpaque = cwMeshes.filter((m: Json) => !/_glass$/.test(m.name || ''));
  const cwGlass = cwMeshes.filter((m: Json) => /_glass$/.test(m.name || ''));
  assert(
    cwOpaque.length === 3 &&
      cwOpaque.every((m: Json) => m.material.length === 4 && groupMats(m.geometry).includes(3)) &&
      cwGlass.length === 2 &&
      cwGlass.every((m: Json) => m.castShadow === false && m.receiveShadow === false),
    'createWindowGroup {extFrame, intFrame} splits frame and sash finishes (with shadow-free glass children)',
  );

  // 6. Round and corner-90 windows.
  const round = new Arch.WindowGeometry({style: 'round', width: 0.9, height: 1.4});
  const rb = bbox(round);
  assert(
    Math.abs(rb.hi[0] - 0.45) < 1e-3 && Math.abs(rb.hi[1] - 0.9) < 1e-3 && rb.lo[1] > -1e-6 && groupMats(round).includes(1) && round.userData.frames.base,
    'WindowGeometry round: oculus diameter = min(width, height), grounded at the sill, glazed',
  );
  auditGeometry(round, 'WindowGeometry round', {expectWatertight: true});
  const corner = new Arch.WindowGeometry({style: 'corner-90', width: 1.6, returnWidth: 1.0, height: 1.2});
  const cb = bbox(corner);
  assert(
    cb.lo[2] < -0.99 && cb.hi[0] > 0.8 && corner.userData.frames.corner && corner.parameters.returnWidth === 1.0 && groupMats(corner).includes(1),
    'WindowGeometry corner-90: butt-glazed X leg + -Z return leg with corner frame',
  );
  auditGeometry(corner, 'WindowGeometry corner-90', {expectWatertight: true});
  const roundRig = Arch.createWindowGroup({style: 'round', name: 'Oculus'});
  assert(roundRig.userData.window.sashes.length === 0 && roundRig.children.length === 1, 'createWindowGroup round is a fixed frame rig');

  // 7. Cable railings along polylines (straight, sloped stair, curved wall).
  const cable = new Arch.RailingGeometry({style: 'cable', length: 3});
  assert(cable.parameters.style === 'cable' && cable.userData.frames.base && cable.userData.frames.end, 'RailingGeometry cable (straight) exposes base/start/end frames');
  auditGeometry(cable, 'RailingGeometry cable (straight)', {expectWatertight: true});
  const stair = new Arch.RailingGeometry({style: 'cable', path: [[0, 0, 0], [2.8, 1.8, 0], [3.8, 1.8, 0]]});
  const sb = bbox(stair);
  assert(
    Math.abs(sb.hi[1] - (1.8 + 1.07)) < 0.03 && sb.lo[1] > -1e-6 && stair.parameters.points === 3 && stair.userData.frames.end.position[1] === 1.8,
    'RailingGeometry cable path follows the sloped stair + landing (rail top = walking surface + height)',
  );
  auditGeometry(stair, 'RailingGeometry cable (sloped stair path)', {expectWatertight: true});
  const arc: Array<[number, number, number]> = [];
  for (let i = 0; i <= 12; i++) {
    const a = (Math.PI * i) / 24;
    arc.push([3 * Math.cos(a), 0, -3 * Math.sin(a)]);
  }
  for (const style of ['cable', 'baluster', 'panel', 'horizontal-bar']) {
    const g = new Arch.RailingGeometry({style, path: arc});
    assert(g.getAttribute('position').count < 100000, `RailingGeometry ${style} curved path stays within the vertex limit`);
    auditGeometry(g, `RailingGeometry ${style} (curved wall path)`, {expectWatertight: true});
  }

  // 8. Recessed cove / linear channel geometry + ceiling cutout rect.
  for (const profile of ['slot', 'shelf', 'recessed-led']) {
    const g = Arch.createRecessedCove({profile, length: 2});
    const b = bbox(g);
    const c = g.userData.cutout;
    assert(
      c.shape === 'rect' && c.width === 2 && c.depth > 0.02 && b.lo[1] > -1e-6 && groupMats(g).includes(1) && g.userData.frames.base && g.parameters.profile === profile,
      `createRecessedCove (${profile}): geometry above the ceiling plane + cutout ${c.width}x${c.depth}`,
    );
    auditGeometry(g, `createRecessedCove (${profile})`, {expectWatertight: true});
  }
  const chan = Arch.createRecessedLinearChannel({length: 1.5, width: 0.05, flange: 0.02});
  assert(
    Math.abs(chan.userData.cutout.depth - 0.053) < 1e-6 && chan.userData.cutout.width === 1.5 && bbox(chan).lo[1] > -1e-6,
    'createRecessedLinearChannel returns the ceiling cutout rect (channel + walls)',
  );
  auditGeometry(chan, 'createRecessedLinearChannel', {expectWatertight: true});
  auditGeometry(Arch.createRecessedLinearChannel({flange: 0}), 'createRecessedLinearChannel (no flange)', {expectWatertight: true});
  const slab = new Arch.SlabGeometry({width: 4, depth: 3, openings: [chan.userData.cutout]});
  auditGeometry(slab, 'SlabGeometry with a recessed-channel cutout opening', {expectWatertight: true});

  // 8b. Audit follow-ups: per-part finish split, padding, railing path guards.
  const g0Tris = (g: Json) => {
    const gr = (g.groups || []).find((x: Json) => x.materialIndex === 0);
    return gr ? gr.count / 3 : 0;
  };
  const triNormals = (g: Json, mat: number) => {
    const p = g.getAttribute('position').array as Float32Array;
    const ix = g.index.array;
    const out: Array<{n: number[]; c: number[]}> = [];
    for (const gr of g.groups.filter((x: Json) => x.materialIndex === mat)) {
      for (let t = gr.start; t < gr.start + gr.count; t += 3) {
        const [a, b, c] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3];
        const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
        const v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const l = Math.hypot(n[0], n[1], n[2]) || 1;
        out.push({n: n.map((x) => x / l), c: [0, 1, 2].map((k) => (p[a + k] + p[b + k] + p[c + k]) / 3)});
      }
    }
    return out;
  };
  const cornerSplit = new Arch.WindowGeometry({style: 'corner-90', width: 1.6, returnWidth: 1.0, splitFrame: true});
  const retExt = triNormals(cornerSplit, 3).filter((t) => t.n[0] > 0.9 && t.c[0] > 0.8 + 0.06);
  const retExt0 = triNormals(cornerSplit, 0).filter((t) => t.n[0] > 0.9 && t.c[0] > 0.8 + 0.06);
  assert(retExt.length === 0 && retExt0.length > 0, `corner-90 splitFrame keeps the return leg's +X exterior faces in group 0 (${retExt.length} misfiled)`);
  const casClosed = new Arch.WindowGeometry({style: 'casement', splitFrame: true});
  const casOpen = new Arch.WindowGeometry({style: 'casement', splitFrame: true, openFraction: 1});
  const awnOpen = new Arch.WindowGeometry({style: 'awning', splitFrame: true, openFraction: 1});
  const awnClosed = new Arch.WindowGeometry({style: 'awning', splitFrame: true});
  assert(
    g0Tris(casOpen) === g0Tris(casClosed) && g0Tris(awnOpen) === g0Tris(awnClosed) && g0Tris(casOpen) > 0,
    'splitFrame classifies open casement / awning sashes in their closed pose (exterior stays group 0)',
  );
  const m3 = [new MeshStandardMaterial(), new MeshStandardMaterial(), new MeshStandardMaterial()];
  const padDoor = Arch.createDoorGroup({splitFrame: true, name: 'PadDoor'}, m3);
  const padWin = Arch.createWindowGroup({style: 'casement', splitFrame: true, name: 'PadWin'}, m3.slice(0, 2));
  const padMeshes: Json[] = [];
  padDoor.traverse((nd: Json) => nd.isMesh && padMeshes.push(nd));
  padWin.traverse((nd: Json) => nd.isMesh && padMeshes.push(nd));
  assert(
    padMeshes.length >= 4 && padMeshes.every((m: Json) => m.material.length === 4 && m.material[3] === m3[0]),
    'createDoorGroup / createWindowGroup splitFrame pad short material arrays (slot 3 = slot 0)',
  );
  // Bypass: actual panel count, warnings, linkedLeaves ignored, track fits.
  const by4 = new Arch.DoorGeometry({operation: 'bypass', leaves: 4} as Json);
  const by3 = new Arch.DoorGeometry({operation: 'bypass', leaves: 3, frameDepth: 0.05, part: 'frame'});
  const by3b = bbox(by3);
  const byLinked = Arch.createDoorGroup({operation: 'bypass', leaves: 3, linkedLeaves: true, name: 'ByLinked'});
  const byPiv = byLinked.children.filter((c: Json) => /_leaf\d$/.test(c.name));
  assert(
    by4.parameters.leaves === 2 && diagCodes(by4).includes('TL211:DoorGeometry.leaves') &&
      new Arch.DoorGeometry({operation: 'bypass', leaves: 3}).parameters.leaves === 3 &&
      by3b.hi[2] - by3b.lo[2] >= 3 * 0.035 + 2 * 0.012 + 0.016 - 1e-6 &&
      byPiv.length === 3 && byPiv.every((pv: Json) => pv.userData.interactivity.onSelect.length === 1) &&
      diagCodes(byLinked).includes('TL211:createDoorGroup.linkedLeaves'),
    'Bypass reports its panel count, warns on leaves/linkedLeaves, and deepens the frame to fit the tracks',
  );
  const biPock = {operation: 'pocket', slideSide: 'bi-parting', width: 1.2};
  const bp0 = bbox(new Arch.DoorGeometry({...biPock, part: 'leaves', leafIndex: 0}));
  const bp1 = bbox(new Arch.DoorGeometry({...biPock, part: 'leaves', leafIndex: 1}));
  assert(bp0.hi[0] < bp1.lo[0], `Bi-parting pocket edge pulls do not overlap (${(bp1.lo[0] - bp0.hi[0]).toFixed(4)} m gap)`);
  // Railing path validation, caps, and frames.
  const rNonArr = new Arch.RailingGeometry({path: 'abc'} as Json);
  const rOne = new Arch.RailingGeometry({path: [[0, 0, 0]]});
  const rNaN = new Arch.RailingGeometry({style: 'cable', path: [[0, 0, 0], [NaN, 0, 1], [2, 0, 0]]});
  const rLong = new Arch.RailingGeometry({style: 'cable', path: [[0, 0, 0], [200, 0, 0]]});
  assert(
    diagCodes(rNonArr).includes('TL211:RailingGeometry.path') &&
      diagCodes(rOne).includes('TL211:RailingGeometry.path') &&
      diagCodes(rNaN).includes('TL211:RailingGeometry.path') && rNaN.parameters.points === 2 &&
      diagCodes(rLong).includes('TL211:RailingGeometry.path') && rLong.parameters.length <= 100 + 1e-6,
    'RailingGeometry path warns on non-array / too few / non-finite points and truncates paths over 100 m',
  );
  const dense: Array<[number, number, number]> = [];
  for (let i = 0; i < 128; i++) dense.push([0.5 * i, 0, i % 2 ? 0.2 : 0]);
  const rDense = new Arch.RailingGeometry({style: 'baluster', path: dense, postSpacing: 0.3, balusterSpacing: 0.05});
  assert(
    rDense.getAttribute('position').count <= 42000 && diagCodes(rDense).includes('TL211:RailingGeometry.path'),
    `Dense railing path thins infill to the ~40k vertex budget with a warning (${rDense.getAttribute('position').count}v)`,
  );
  auditGeometry(rDense, 'RailingGeometry dense path (thinned)', {expectWatertight: true});
  const rCol = new Arch.RailingGeometry({path: [[1, 0, 1], [1.01, 0.2, 1]], length: 2});
  assert(
    diagCodes(rCol).includes('TL211:RailingGeometry.path') && rCol.userData.frames.base.position.join() === '0,0,0' &&
      ((rDense as Json).__tlKitDiags || []).some((d: Json) => /4 in \(102 mm\)/.test(d.message)),
    'Collapsed railing path warns and centers base; thinning warning cites the 4 in opening rule',
  );
  const rPost = new Arch.RailingGeometry({path: [[0, 0, 0], [2, 0, 0]], length: 0.3, postSize: 0.2});
  const rStep = new Arch.RailingGeometry({path: [[-1, 0, 0], [1, 0, 0], [1.01, 0.5, 0], [3, 0.5, 0]], origin: 'floor'});
  assert(
    Math.abs(bbox(rPost).hi[2] - 0.1) < 1e-4 &&
      rStep.parameters.points === 3 && Math.abs(bbox(rStep).hi[1] - (0.5 + 1.07)) < 0.03 &&
      rStep.userData.frames.base.position.join() === '-1,0,0',
    'Railing path: postSize not clamped by length; vertical steps keep the higher y; base frame at the path start',
  );
  // Cable guard openings stay under the 4 in (101.6 mm) sphere rule.
  for (const h of [0.9, 1.07, 2.0]) {
    const cr = new Arch.RailingGeometry({style: 'cable', length: 2, height: h});
    const p = cr.getAttribute('position').array as Float32Array;
    const ys = new Set<number>();
    for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i + 2]) < 0.003) ys.add(Math.round(p[i + 1] * 1e5) / 1e5);
    const lv = [...ys].sort((a, b) => a - b);
    const edges = [0];
    for (let i = 0; i + 1 < lv.length; i += 2) edges.push(lv[i], lv[i + 1]);
    edges.push(h - Math.min(0.04, Math.min(0.2, h * 0.22)));
    let maxGap = 0;
    for (let i = 0; i + 1 < edges.length; i += 2) maxGap = Math.max(maxGap, edges[i + 1] - edges[i]);
    assert(maxGap <= 0.1016 && lv.length >= 4, `Cable railing (h=${h}) max opening ${maxGap.toFixed(4)} m <= 0.1016 m`);
  }
  auditGeometry(Arch.createRecessedCove({profile: 'shelf', depth: 0.01}), 'createRecessedCove (shelf, min depth clamp)', {expectWatertight: true});

  // 9. TL210 / TL211 validation of new options.
  const badCove = Arch.createRecessedCove({profil: 'slot', profile: 'cove'} as Json);
  const badDoor = new Arch.DoorGeometry({operation: 'bypas', handle: 'edge pull', trimles: true} as Json);
  const badRail = new Arch.RailingGeometry({style: 'cables', paths: []} as Json);
  const goodCodes = [
    ...diagCodes(new Arch.DoorGeometry({operation: 'bypass', leaves: 3, trimless: true, returnGrille: true, splitFrame: true, handle: 'recessed-pull'})),
    ...diagCodes(new Arch.WindowGeometry({style: 'corner-90', returnWidth: 1, splitFrame: true})),
    ...diagCodes(new Arch.RailingGeometry({style: 'cable', path: [[0, 0, 0], [1, 0.5, 0]]})),
    ...diagCodes(Arch.createRecessedLinearChannel({length: 1, width: 0.05, depth: 0.06, flange: 0.02, lensInset: 0.01})),
    ...diagCodes(Arch.createRecessedCove({profile: 'shelf', shelfWidth: 0.12})),
  ];
  assert(
    diagCodes(badCove).join() === 'TL210:createRecessedCove.profil,TL211:createRecessedCove.profile' &&
      diagCodes(badDoor).includes('TL211:DoorGeometry.operation') &&
      diagCodes(badDoor).includes('TL211:DoorGeometry.handle') &&
      diagCodes(badDoor).includes('TL210:DoorGeometry.trimles') &&
      diagCodes(badRail).includes('TL211:RailingGeometry.style') &&
      diagCodes(badRail).includes('TL210:RailingGeometry.paths') &&
      goodCodes.length === 0,
    `New kit options validate via TL210/TL211 (valid usage clean: ${JSON.stringify(goodCodes)})`,
  );

  // 10. Flush pocket travel, dedicated track (group 4) & reveal (group 5) slots, and Architecture.materials.
  {
    const wPocket = 0.9144;
    const lwPocket = wPocket - 0.004;
    const proudPocket = new Arch.DoorGeometry({operation: 'pocket', width: wPocket, openFraction: 1});
    const flushPocket = new Arch.DoorGeometry({
      operation: 'pocket',
      width: wPocket,
      pocketRecess: 'flush',
      openFraction: 1,
    });
    const customPocket = new Arch.DoorGeometry({
      operation: 'pocket',
      width: wPocket,
      pocketTravelFraction: 0.96,
      openFraction: 1,
    });
    assert(
      Math.abs(proudPocket.userData.leaves[0].travel - lwPocket * 0.88) < 1e-4 &&
        Math.abs(flushPocket.userData.leaves[0].travel - lwPocket) < 1e-4 &&
        Math.abs(flushPocket.userData.leaves[0].offset - lwPocket) < 1e-4 &&
        Math.abs(customPocket.userData.leaves[0].travel - lwPocket * 0.96) < 1e-4 &&
        flushPocket.parameters.pocketRecess === 'flush' &&
        flushPocket.parameters.pocketTravelFraction === 1,
      'DoorGeometry pocket supports pocketRecess:flush (1.0 travel) and custom pocketTravelFraction while defaulting to 0.88 proud',
    );
    const flushRig = Arch.createDoorGroup({
      name: 'FlushPocketRig',
      operation: 'pocket',
      width: wPocket,
      pocketRecess: 'flush',
      trimless: true,
    });
    const flushLeafAct = flushRig.children
      .find((c: Json) => c.name === 'FlushPocketRig_leaf0')
      ?.userData?.interactivity?.onSelect?.[0];
    assert(
      flushLeafAct && Math.abs(flushLeafAct.to[0] - lwPocket) < 1e-4,
      'createDoorGroup pocket with pocketRecess:flush slides the full leaf width in KHR_interactivity',
    );
    const badPocket = new Arch.DoorGeometry({operation: 'pocket', pocketRecess: 'deep'} as Json);
    assert(
      diagCodes(badPocket).includes('TL211:DoorGeometry.pocketRecess'),
      'Invalid DoorGeometry pocketRecess emits TL211 diagnostic',
    );

    // Bypass track + floor guide use group 4 ('track'), decoupled from group 2 ('hardware')
    const byFrame = new Arch.DoorGeometry({operation: 'bypass', leaves: 2, width: 1.8, part: 'frame'});
    const byLeaf = new Arch.DoorGeometry({operation: 'bypass', leaves: 2, width: 1.8, part: 'leaves', leafIndex: 0});
    const secFrame = new Arch.DoorGeometry({operation: 'sectional', width: 2.7, part: 'frame'});
    const trimPocketFrame = new Arch.DoorGeometry({operation: 'pocket', trimless: true, part: 'frame'});
    assert(
      groupMats(byFrame).includes(4) &&
        !groupMats(byFrame).includes(2) &&
        groupMats(secFrame).includes(4) &&
        groupMats(byLeaf).includes(2) &&
        groupMats(byLeaf).includes(5) &&
        groupMats(trimPocketFrame).includes(5),
      'DoorGeometry emits group 4 (track) on bypass/sectional and group 5 (reveal) on recessed-pull & trimless pocket',
    );
    auditGeometry(byFrame, 'DoorGeometry bypass frame with track slot 4', {expectWatertight: true});
    auditGeometry(byLeaf, 'DoorGeometry bypass leaf with recessed-pull reveal slot 5', {expectWatertight: true});
    auditGeometry(trimPocketFrame, 'DoorGeometry trimless pocket frame with reveal slot/groove', {expectWatertight: true});

    // Architecture.materials & createDoorGroup provide satin low-metalness clear aluminum track default & soft reveal default
    const blackHw = new MeshStandardMaterial({color: 0x18181b, roughness: 0.35, metalness: 0.85});
    const whiteDoor = new MeshStandardMaterial({color: 0xf4f4f2, roughness: 0.6, metalness: 0.0});
    const customTrack = new MeshStandardMaterial({color: 0xb0b8c0, roughness: 0.38, metalness: 0.2});
    const customReveal = new MeshStandardMaterial({color: 0x625e58, roughness: 0.85, metalness: 0.0});
    const byAll = new Arch.DoorGeometry({operation: 'bypass', leaves: 2, width: 1.8});
    const resolvedDef = Arch.materials(byAll, {frame: whiteDoor, hardware: blackHw});
    const resolvedCustom = Arch.materials(byAll, {
      frame: whiteDoor,
      hardware: blackHw,
      track: customTrack,
      reveal: customReveal,
    });
    assert(
      Array.isArray(resolvedDef) &&
        resolvedDef.length === 6 &&
        resolvedDef[0] === whiteDoor &&
        resolvedDef[2] === blackHw &&
        resolvedDef[4] !== blackHw &&
        resolvedDef[4].metalness <= 0.35 &&
        resolvedDef[4].color.getHex() === 0xc8ccd0 &&
        resolvedDef[5].color.getHex() === 0x76726c &&
        resolvedCustom[4] === customTrack &&
        resolvedCustom[5] === customReveal,
      'THREE.Architecture.materials defaults track to satin clear aluminum and reveal to soft shadow while honoring overrides',
    );

    const byRigStyled = Arch.createDoorGroup(
      {name: 'ByStyled', operation: 'bypass', leaves: 2, width: 1.8},
      {frame: whiteDoor, leaf: whiteDoor, hardware: blackHw},
    );
    const byFrameMesh = byRigStyled.children.find((c: Json) => c.name === 'ByStyled_frame');
    const byLeafMesh = byRigStyled.children
      .find((c: Json) => c.name === 'ByStyled_leaf0')
      ?.children?.[0];
    assert(
      Array.isArray(byFrameMesh?.material) &&
        byFrameMesh.material[4]?.color?.getHex() === 0xc8ccd0 &&
        Array.isArray(byLeafMesh?.material) &&
        byLeafMesh.material[5]?.color?.getHex() === 0x76726c,
      'createDoorGroup auto-assigns satin clear aluminum track & soft reveal cup on bypass doors even with matte-black hardware',
    );
    const doorPolishScene = new Scene();
    doorPolishScene.add(byRigStyled);
    doorPolishScene.add(
      new Mesh(trimPocketFrame, Arch.materials(trimPocketFrame, {frame: whiteDoor, reveal: customReveal})),
    );
    const dpGltf = parseGLB(sceneToGLB(doorPolishScene)).gltf;
    const byFrameNode = dpGltf.nodes.find((n: Json) => n.name === 'ByStyled_frame');
    const byFramePrims = dpGltf.meshes[byFrameNode.mesh].primitives;
    assert(
      byFramePrims.length === 2 && byFramePrims[0].material !== byFramePrims[1].material,
      'Compiled bypass door frame emits 2 distinct glTF primitives (frame + satin aluminum track)',
    );

    // Audit regressions: bi-parting & left flush pocket, clamping, origin:center, sectional track, slot PBR defaults & split WindowGeometry
    const biPocket = new Arch.DoorGeometry({
      operation: 'pocket',
      slideSide: 'bi-parting',
      width: 1.6,
      pocketRecess: 'flush',
      trimless: true,
      origin: 'center',
      openFraction: 1,
    });
    const biLw = 0.8 - 0.002;
    const leftFlush = new Arch.DoorGeometry({
      operation: 'pocket',
      slideSide: 'left',
      width: 0.9,
      pocketRecess: 'flush',
      openFraction: 1,
    });
    const clampedLo = new Arch.DoorGeometry({operation: 'pocket', pocketTravelFraction: 0.1});
    const clampedHi = new Arch.DoorGeometry({operation: 'pocket', pocketTravelFraction: 1.5});
    const clampedNaN = new Arch.DoorGeometry({operation: 'pocket', pocketTravelFraction: Number.NaN});
    assert(
      biPocket.userData.leaves.length === 2 &&
        Math.abs(biPocket.userData.leaves[0].travel - biLw) < 1e-4 &&
        Math.abs(biPocket.userData.leaves[1].travel - biLw) < 1e-4 &&
        leftFlush.userData.leaves[0].axis[0] === -1 &&
        Math.abs(leftFlush.userData.leaves[0].offset - (0.9 - 0.004)) < 1e-4 &&
        clampedLo.parameters.pocketTravelFraction === 0.5 &&
        clampedHi.parameters.pocketTravelFraction === 1 &&
        clampedNaN.parameters.pocketTravelFraction === 0.88,
      'Bi-parting, left-side, origin:center, and clamped/NaN pocketTravelFraction work accurately',
    );
    auditGeometry(biPocket, 'DoorGeometry bi-parting trimless flush pocket (origin:center)', {expectWatertight: true});

    const secRig = Arch.createDoorGroup(
      {name: 'SecTrackRig', operation: 'sectional', width: 2.7},
      {frame: whiteDoor, leaf: whiteDoor, hardware: blackHw},
    );
    const secFrameMesh = secRig.children.find((c: Json) => c.name === 'SecTrackRig_frame');
    assert(
      Array.isArray(secFrameMesh?.material) && secFrameMesh.material[4]?.color?.getHex() === 0xc8ccd0,
      'createDoorGroup sectional assigns satin clear aluminum track material to slot 4',
    );

    // Slot-aware PBR defaults on hex/3-digit/THREE.Color/null specs + splitFrame WindowGeometry
    const hexMats = Arch.materials(byAll, {
      frame: '#fff',
      glass: '#9bd0e8',
      hardware: new THREE.Color(0x18181b),
      track: null,
      reveal: null,
    });
    const splitWin = new Arch.WindowGeometry({style: 'casement', splitFrame: true});
    const splitWinMats = Arch.materials(splitWin, {extFrame: '#222', intFrame: '#eee', glass: '#aaddff'});
    const glazedPartRig = Arch.createDoorGroup(
      {name: 'FrenchPart', style: 'french'},
      {frame: whiteDoor, leaf: whiteDoor, hardware: blackHw},
    );
    const frenchLeafMesh = glazedPartRig.children.find((c: Json) => c.name === 'FrenchPart_leaf0')?.children?.[0];
    const emptyArrRig = Arch.createDoorGroup({name: 'EmptyArr', operation: 'bypass'}, []);
    const sparseArrRig = Arch.createDoorGroup({name: 'SparseArr', operation: 'bypass'}, [whiteDoor, undefined, blackHw]);
    const sparseFrameMesh = sparseArrRig.children.find((c: Json) => c.name === 'SparseArr_frame');
    assert(
      hexMats[0]?.color?.getHex() === 0xffffff &&
        hexMats[1]?.transparent === true &&
        hexMats[1]?.opacity === 0.22 &&
        hexMats[1]?.clearcoat === 0.35 &&
        hexMats[1]?.clearcoatRoughness === 0.08 &&
        hexMats[2]?.color?.getHex() === 0x18181b &&
        hexMats[2]?.metalness >= 0.5 &&
        hexMats[4]?.color?.getHex() === 0xc8ccd0 &&
        hexMats[5]?.color?.getHex() === 0x76726c &&
        splitWinMats.length === 4 &&
        splitWinMats[0]?.color?.getHex() === 0x222222 &&
        splitWinMats[3]?.color?.getHex() === 0xeeeeee &&
        splitWinMats[1]?.transparent === true &&
        splitWinMats[1]?.clearcoat === 0.35 &&
        Array.isArray(frenchLeafMesh?.material) &&
        frenchLeafMesh.material[1]?.transparent === true &&
        frenchLeafMesh.material[1]?.clearcoat === 0.35 &&
        Array.isArray(emptyArrRig.children.find((c: Json) => c.name === 'EmptyArr_frame')?.material) &&
        emptyArrRig.children.find((c: Json) => c.name === 'EmptyArr_frame').material.length === 0 &&
        Array.isArray(sparseFrameMesh?.material) &&
        sparseFrameMesh.material[1] === whiteDoor &&
        sparseFrameMesh.material[4]?.color?.getHex() === 0xc8ccd0,
      'Architecture.materials and createDoorGroup preserve slot PBR defaults (low-E clearcoat transparent glass, metallic hw, null fallback, 3-digit hex, THREE.Color, split WindowGeometry, sparse arrays)',
    );

    // P7a: Door (recessedTrack, grainDirection) & Window (cornerPostWidth, interiorFrame:'flush-return', recess)
    const p7Pocket = new Arch.DoorGeometry({
      operation: 'pocket',
      width: 0.9,
      height: 2.4,
      trimless: true,
      part: 'leaves',
      leafIndex: 0,
    });
    const p7BypassRec = new Arch.DoorGeometry({
      operation: 'bypass',
      leaves: 2,
      width: 1.8,
      height: 2.4,
      trimless: true,
      recessedTrack: true,
      part: 'leaves',
      leafIndex: 0,
    });
    const p7BypassDef = new Arch.DoorGeometry({
      operation: 'bypass',
      leaves: 2,
      width: 1.8,
      height: 2.4,
      trimless: true,
      part: 'leaves',
      leafIndex: 0,
    });
    const p7BypassAll = new Arch.DoorGeometry({
      operation: 'bypass',
      leaves: 2,
      width: 1.8,
      height: 2.4,
      trimless: true,
      recessedTrack: true,
    });
    const p7Bounds = (g: Json) => {
      const a = g.getAttribute('position').array as Float32Array;
      let minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < a.length; i += 3) {
        if (a[i + 1] < minY) minY = a[i + 1];
        if (a[i + 1] > maxY) maxY = a[i + 1];
        if (a[i + 2] < minZ) minZ = a[i + 2];
        if (a[i + 2] > maxZ) maxZ = a[i + 2];
      }
      return {minY, maxY, minZ, maxZ};
    };
    const pkB = p7Bounds(p7Pocket);
    const byRecB = p7Bounds(p7BypassRec);
    const byDefB = p7Bounds(p7BypassDef);
    assert(
      Math.abs(byRecB.maxY - pkB.maxY) < 1e-4 &&
        Math.abs(byRecB.minY - pkB.minY) < 1e-4 &&
        byRecB.maxY > byDefB.maxY + 0.03 &&
        p7BypassRec.parameters.recessedTrack === true &&
        p7BypassDef.parameters.recessedTrack === undefined &&
        diagCodes(p7BypassAll).length === 0,
      'DoorGeometry bypass recessedTrack aligns leaf top/bottom with pocket door at height - 0.004 m',
    );
    auditGeometry(p7BypassAll, 'DoorGeometry bypass recessedTrack', {expectWatertight: true});

    const p7Horiz = new Arch.DoorGeometry({
      style: 'flush',
      width: 0.9,
      height: 2.4,
      part: 'leaves',
      leafIndex: 0,
      handle: 'none',
    });
    const p7Vert = new Arch.DoorGeometry({
      style: 'flush',
      width: 0.9,
      height: 2.4,
      part: 'leaves',
      leafIndex: 0,
      handle: 'none',
      grainDirection: 'vertical',
    });
    const p7SecH = new Arch.DoorGeometry({operation: 'sectional', width: 2.6, height: 2.2, part: 'leaves', leafIndex: 0});
    const p7SecV = new Arch.DoorGeometry({operation: 'sectional', width: 2.6, height: 2.2, part: 'leaves', leafIndex: 0, grainDirection: 'vertical'});
    const isUvSwapped = (a: Json, b: Json) => {
      const ua = a.getAttribute('uv').array as Float32Array;
      const ub = b.getAttribute('uv').array as Float32Array;
      if (ua.length !== ub.length || ua.length === 0) return false;
      for (let i = 0; i < ua.length; i += 2) {
        if (Math.abs(ua[i] - ub[i + 1]) > 1e-5 || Math.abs(ua[i + 1] - ub[i]) > 1e-5) return false;
      }
      return true;
    };
    const badGrain = new Arch.DoorGeometry({grainDirection: 'diagonal'} as Json);
    assert(
      isUvSwapped(p7Horiz, p7Vert) &&
        isUvSwapped(p7SecH, p7SecV) &&
        p7Vert.parameters.grainDirection === 'vertical' &&
        diagCodes(p7Vert).length === 0 &&
        diagCodes(badGrain).includes('TL211:DoorGeometry.grainDirection'),
      'DoorGeometry grainDirection:vertical swaps U/V on standard and sectional leaves and validates enum',
    );

    const p7CornerButt = new Arch.WindowGeometry({style: 'corner-90', width: 1.5, returnWidth: 1.1, height: 1.8});
    const p7CornerPost = new Arch.WindowGeometry({
      style: 'corner-90',
      width: 1.5,
      returnWidth: 1.1,
      height: 1.8,
      frameDepth: 0.14,
      cornerPostWidth: 0.1,
      interiorFrame: 'flush-return',
      splitFrame: true,
    });
    const p7CornerPostClamped = new Arch.WindowGeometry({
      style: 'corner-90',
      width: 1.5,
      returnWidth: 1.1,
      frameDepth: 0.12,
      cornerPostWidth: 0.3,
    });
    assert(
      p7CornerPost.getAttribute('position').count > p7CornerButt.getAttribute('position').count &&
        p7CornerPost.parameters.cornerPostWidth === 0.1 &&
        p7CornerPostClamped.parameters.cornerPostWidth === 0.12 &&
        p7CornerButt.parameters.cornerPostWidth === undefined &&
        diagCodes(p7CornerPost).length === 0,
      'WindowGeometry corner-90 supports optional cornerPostWidth (capped at frameDepth), flush-return sill, splitFrame, and zero diagnostics',
    );
    auditGeometry(p7CornerPost, 'WindowGeometry corner-90 with cornerPostWidth', {expectWatertight: true});

    const p7FullRet = new Arch.WindowGeometry({
      style: 'fixed',
      width: 1.2,
      height: 1.5,
      frameDepth: 0.1,
      wallDepth: 0.3,
      casing: true,
      sill: true,
    });
    const p7FlushExt = new Arch.WindowGeometry({
      style: 'fixed',
      width: 1.2,
      height: 1.5,
      frameDepth: 0.1,
      wallDepth: 0.3,
      casing: true,
      sill: true,
      interiorFrame: 'flush-return',
      recess: -0.06, // shifted outward toward +Z (zRec = +0.06 => frame z in [+0.01, +0.11])
    });
    const p7RecIn = new Arch.WindowGeometry({
      style: 'fixed',
      width: 1.2,
      height: 1.5,
      frameDepth: 0.1,
      wallDepth: 0.3,
      sill: false,
      interiorFrame: 'flush-return',
      recess: 0.08, // shifted inward toward -Z (zRec = -0.08 => frame z in [-0.13, -0.03])
    });
    const p7RecClamp = new Arch.WindowGeometry({
      style: 'fixed',
      width: 1.2,
      height: 1.5,
      frameDepth: 0.1,
      wallDepth: 0.3,
      recess: 5.0,
    });
    const fullB = p7Bounds(p7FullRet);
    const flushExtB = p7Bounds(p7FlushExt);
    const recInB = p7Bounds(p7RecIn);
    const p7BadInt = new Arch.WindowGeometry({interiorFrame: 'none'} as Json);
    const p7FlushHasGrp3 = p7FlushExt.groups.some((g: Json) => g.materialIndex === 3);
    assert(
      fullB.minZ < -0.15 &&
        flushExtB.minZ >= 0.01 - 1e-4 &&
        !p7FlushHasGrp3 &&
        Math.abs(recInB.minZ - -0.13) < 1e-4 &&
        Math.abs(p7RecClamp.parameters.recess - 0.1) < 1e-5 &&
        p7FlushExt.parameters.interiorFrame === 'flush-return' &&
        diagCodes(p7FlushExt).length === 0 &&
        diagCodes(p7BadInt).includes('TL211:WindowGeometry.interiorFrame'),
      'WindowGeometry interiorFrame:flush-return omits interior frame/liner/casing/sill overhang and recess offsets & clamps frame within wallDepth',
    );
    auditGeometry(p7FlushExt, 'WindowGeometry flush-return with outward recess', {expectWatertight: true});

    const p7CaseRig = Arch.createWindowGroup(
      {
        name: 'P7a_FlushCasement',
        style: 'casement',
        width: 1.0,
        height: 1.4,
        frameDepth: 0.1,
        wallDepth: 0.28,
        casing: true,
        sill: true,
        interiorFrame: 'flush-return',
        recess: -0.05, // zRec = +0.05 => frame z in [0.0, +0.10]
      },
      whiteDoor,
    );
    const p7CaseFrame = p7CaseRig.children.find((c: Json) => c.name === 'P7a_FlushCasement_frame');
    const p7CaseSash = p7CaseRig.children.find((c: Json) => c.name === 'P7a_FlushCasement_sash0');
    const p7CaseDef = Arch.createWindowGroup(
      {name: 'P7a_DefCasement', style: 'casement', width: 1.0, height: 1.4, frameDepth: 0.1, wallDepth: 0.28},
      whiteDoor,
    );
    const p7CaseDefSash = p7CaseDef.children.find((c: Json) => c.name === 'P7a_DefCasement_sash0');
    assert(
      p7Bounds(p7CaseFrame.geometry).minZ >= -1e-4 &&
        Math.abs(p7CaseSash.position.z - p7CaseDefSash.position.z - 0.05) < 1e-4 &&
        diagCodes(p7CaseRig).length === 0,
      'createWindowGroup applies interiorFrame:flush-return and recess to frame and operable sash pivots',
    );

    // P8a: WallNetworkGeometry Core Usability (flush openings & anchors, circular smooth reveals,
    // face alignment & T-junction face snapping, per-segment/side materials & returnSplit, canonical frames/openings).
    const triCentroidsIn = (
      g: Json,
      pred: (cx: number, cy: number, cz: number, matIdx: number) => boolean,
    ): number => {
      const p = g.getAttribute('position').array as Float32Array;
      const ix = g.index.array as Uint16Array | Uint32Array;
      const grps = g.groups?.length ? g.groups : [{start: 0, count: ix.length, materialIndex: 0}];
      let hits = 0;
      for (const gr of grps) {
        for (let t = gr.start; t + 2 < gr.start + gr.count; t += 3) {
          const a = ix[t] * 3;
          const b = ix[t + 1] * 3;
          const c = ix[t + 2] * 3;
          if (
            pred(
              (p[a] + p[b] + p[c]) / 3,
              (p[a + 1] + p[b + 1] + p[c + 1]) / 3,
              (p[a + 2] + p[b + 2] + p[c + 2]) / 3,
              gr.materialIndex,
            )
          ) {
            hits++;
          }
        }
      }
      return hits;
    };

    // 1. Flush openings & all anchors (fill-clear, clear-start, clear-end, start, end, ceiling-flush, full-height, legacy default).
    const p8FlushNet = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      defaultThickness: 0.2,
      baseboardHeight: 0.12,
      corniceHeight: 0.12,
      walls: [
        // South [0,0]->[4,0]: clear span [0.1, 3.9], ceiling-flush fill-clear half-wall window (y=0.9..2.8)
        {
          id: 'south_half',
          start: [0, 0],
          end: [4, 0],
          openings: [{id: 'ribbon', anchor: 'fill-clear', y: 0.9, height: 1.9}],
        },
        // East [4,0]->[4,4]: clear span [0.1, 3.9], transom-only fill-clear door (y=0..2.1)
        {
          id: 'east_transom',
          start: [4, 0],
          end: [4, 4],
          openings: [{id: 'transom_door', anchor: 'fill-clear', y: 0, height: 2.1}],
        },
        // North [4,4]->[0,4]: clear span [0.1, 3.9], full-height fill-clear cased opening (y=0..2.8, zero solid span!)
        {
          id: 'north_open',
          start: [4, 4],
          end: [0, 4],
          openings: [{id: 'full_pass', anchor: 'fill-clear', y: 0, height: 2.8}],
        },
        // West [0,4]->[0,0]: clear span [0.1, 3.9], clear-start door + clear-end ceiling-flush window + start/end tested below
        {
          id: 'west_mixed',
          start: [0, 4],
          end: [0, 0],
          openings: [
            {id: 'cs_door', anchor: 'clear-start', x: 0, y: 0, width: 1.0, height: 2.4},
            {id: 'ce_win', anchor: 'clear-end', x: 0, y: 1.0, width: 1.2, height: 1.8},
          ],
        },
      ],
    });
    auditGeometry(p8FlushNet, 'P8a WallNetworkGeometry flush fill-clear/clear-start/clear-end room', {
      expectWatertight: true,
    });
    // Check both the exact wall clear span [0.1, 3.9] across wall thickness AND the proud trim zone outside adj. cornices (0.03m).
    const southAboveHead = triCentroidsIn(
      p8FlushNet,
      (cx, cy, cz) =>
        cy > 0.901 &&
        ((cx > 0.101 && cx < 3.899 && Math.abs(cz) < 0.1) ||
          (cx > 0.14 && cx < 3.86 && Math.abs(cz) < 0.2)),
    );
    const eastBelowTransom = triCentroidsIn(
      p8FlushNet,
      (cx, cy, cz) =>
        cy < 2.099 &&
        ((cz > 0.101 && cz < 3.899 && Math.abs(cx - 4) < 0.1) ||
          (cz > 0.14 && cz < 3.86 && Math.abs(cx - 4) < 0.2)),
    );
    const northInsideClear = triCentroidsIn(
      p8FlushNet,
      (cx, cy, cz) =>
        cy > 0.001 &&
        cy < 2.799 &&
        ((cx > 0.101 && cx < 3.899 && Math.abs(cz - 4) < 0.1) ||
          (cx > 0.14 && cx < 3.86 && Math.abs(cz - 4) < 0.2)),
    );
    assert(
      southAboveHead === 0 &&
        eastBelowTransom === 0 &&
        northInsideClear === 0 &&
        Math.abs(p8FlushNet.userData.openings.ribbon.width - 3.8) < 1e-4 &&
        Math.abs(p8FlushNet.userData.openings.ribbon.height - 1.9) < 1e-4 &&
        Math.abs(p8FlushNet.userData.openings.full_pass.width - 3.8) < 1e-4 &&
        Math.abs(p8FlushNet.userData.openings.full_pass.height - 2.8) < 1e-4 &&
        Math.abs(p8FlushNet.userData.openings.cs_door.position[2] - 3.4) < 1e-4 &&
        Math.abs(p8FlushNet.userData.openings.ce_win.position[2] - 0.7) < 1e-4 &&
        diagCodes(p8FlushNet).length === 0,
      'P8a fill-clear/clear-start/clear-end cut zero fake headers, zero side nibs, split baseboards/cornices, and emit metadata',
    );

    // Adjacent flush openings, start/end anchors, fill-clear inset, fill-clear window (sill+transom),
    // fill-clear arch, full-open isolated wall (no crash), and legacy allowFlushEdges:false default.
    const p8AnchorsNet = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      defaultThickness: 0.2,
      walls: [
        {
          id: 'w_se',
          start: [0, 0],
          end: [6, 0],
          openings: [
            {id: 'a_start', anchor: 'start', x: 0.5, y: 0, width: 1.0, height: 2.8, allowFlushEdges: true},
            {id: 'a_adj', anchor: 'start', x: 1.5, y: 0.9, width: 1.0, height: 1.9, allowFlushEdges: true},
            {id: 'a_end', anchor: 'end', x: 0.4, y: 1.0, width: 1.2, height: 1.8, allowFlushEdges: true},
          ],
        },
        {
          id: 'w_inset',
          start: [0, 3],
          end: [4, 3],
          openings: [{id: 'fc_win', anchor: 'fill-clear', x: 0.2, y: 0.9, height: 1.2}],
        },
        {
          id: 'w_sill_transom',
          start: [0, 12],
          end: [4, 12],
          openings: [
            {id: 'dup', anchor: 'clear-start', x: 0, y: 0.9, width: 2.0, height: 1.2},
            {id: 'dup', anchor: 'clear-end', x: 0, y: 0.9, width: 2.0, height: 1.2},
          ],
        },
        {
          id: 'w_arch',
          start: [0, 6],
          end: [3, 6],
          openings: [{id: 'fc_arch', anchor: 'fill-clear', y: 0, height: 2.2, shape: 'arch'}],
        },
        {
          id: 'w_legacy',
          start: [0, 9],
          end: [4, 9],
          openings: [{id: 'leg_clamped', x: 0, y: 0, width: 1.0, height: 2.8}],
        },
      ],
    });
    auditGeometry(p8AnchorsNet, 'P8a start/end/adjacent/sill+transom/arch flush openings', {
      expectWatertight: true,
    });
    const p8EmptyOpen = new Arch.WallNetworkGeometry({
      walls: [{id: 'solo', start: [0, 0], end: [3, 0], height: 2.6, openings: [{id: 'void', anchor: 'fill-clear', y: 0, height: 2.6}]}],
    });
    assert(
      Math.abs(p8AnchorsNet.userData.openings.a_start.position[0] - 1.0) < 1e-4 &&
        Math.abs(p8AnchorsNet.userData.openings.a_end.position[0] - 5.0) < 1e-4 &&
        Math.abs(p8AnchorsNet.userData.openings.fc_win.width - 3.6) < 1e-4 &&
        Boolean(p8AnchorsNet.userData.openings.dup && p8AnchorsNet.userData.openings.dup_1) &&
        Math.abs(p8AnchorsNet.userData.openings.leg_clamped.height - 2.76) < 1e-4 &&
        p8AnchorsNet.userData.openings.fc_arch.shape === 'arch' &&
        p8EmptyOpen.getAttribute('position').count === 0 &&
        p8EmptyOpen.userData.openings.void?.width === 3 &&
        p8EmptyOpen.userData.frames.void_center?.position[1] === 1.3,
      'P8a start/end anchors, fill-clear inset, duplicate-id disambiguation, legacy 40mm clamp, shape:arch, and empty wall metadata work cleanly',
    );

    // Clear-start edge-flush window (C-shape) + returnSplit meeting a hub portal (watertight!)
    const p8CWinNet = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      defaultThickness: 0.24,
      walls: [
        {
          id: 'legA',
          start: [0, 0],
          end: [4, 0],
          frontMaterial: 'stucco',
          backMaterial: 'drywall',
          returnSplit: 0.5,
          openings: [{id: 'c_win', anchor: 'clear-start', x: 0, y: 0.9, width: 1.4, height: 1.2}],
        },
        {
          id: 'legB',
          start: [0, 0],
          end: [0, 3],
          frontMaterial: 'stucco',
          backMaterial: 'drywall',
          returnSplit: 0.5,
          openings: [{id: 'b_open', anchor: 'fill-clear', y: 0, height: 2.8}],
        },
      ],
    });
    auditGeometry(p8CWinNet, 'P8a edge-flush C-window + full-open portal with returnSplit:0.5', {
      expectWatertight: true,
    });

    // 2. Circular openings with smooth inward radial normals on BOTH WallGeometry & WallNetworkGeometry.
    const checkCircleBarrel = (
      g: Json,
      cx: number,
      cy: number,
      cz: number,
      r: number,
      axX: number,
      axZ: number, // unit tangent along wall
    ) => {
      const p = g.getAttribute('position').array as Float32Array;
      const n = g.getAttribute('normal').array as Float32Array;
      let barrelVerts = 0;
      let minDot = 1;
      for (let i = 0; i < p.length; i += 3) {
        const dx = p[i] - cx;
        const dy = p[i + 1] - cy;
        const dz = p[i + 2] - cz;
        const u = dx * axX + dz * axZ;
        const dist = Math.hypot(u, dy);
        // Planar wall caps have |n · wallNormal| ≈ 1; barrel vertices have n in (wallTangent, Y) plane.
        const nPlane = Math.hypot(n[i] * axX + n[i + 2] * axZ, n[i + 1]);
        if (Math.abs(dist - r) < 1e-3 && nPlane > 0.9) {
          const rx = -(u * axX) / dist;
          const ry = -dy / dist;
          const rz = -(u * axZ) / dist;
          const d = n[i] * rx + n[i + 1] * ry + n[i + 2] * rz;
          if (d < minDot) minDot = d;
          barrelVerts++;
        }
      }
      const centerFaceHits = triCentroidsIn(g, (tx, ty, tz) => {
        const u = (tx - cx) * axX + (tz - cz) * axZ;
        return Math.hypot(u, ty - cy) < r * 0.7;
      });
      return {barrelVerts, minDot, centerFaceHits};
    };
    const p8CircWall = new Arch.WallGeometry({
      length: 4,
      height: 3,
      thickness: 0.24,
      openings: [{id: 'oc_w', shape: 'circle', x: 0.3, y: 1.0, radius: 0.55}],
    });
    auditGeometry(p8CircWall, 'P8a WallGeometry circular opening (64 segs)', {expectWatertight: true});
    const cwCheck = checkCircleBarrel(p8CircWall, 0.3, 1.55, 0, 0.55, 1, 0);

    const p8CircNet = new Arch.WallNetworkGeometry({
      walls: [
        {
          id: 'oc_wall',
          start: [0, 0],
          end: [0, 4],
          height: 3,
          thickness: 0.3,
          frontMaterial: 'stucco',
          backMaterial: 'drywall',
          returnSplit: 0.5,
          openings: [{id: 'oc_n', shape: 'circle', x: 0, y: 0.9, radius: 0.6}],
        },
        // Also verify width/height fallback (radius omitted, height given -> cy = sill + h/2)
        {
          id: 'oc_wall2',
          start: [0, 4],
          end: [4, 4],
          height: 3,
          thickness: 0.2,
          openings: [{id: 'oc_wh', shape: 'circle', x: 0, y: 0.8, width: 0.8, height: 1.2, segments: 32}],
        },
      ],
    });
    auditGeometry(p8CircNet, 'P8a WallNetworkGeometry circular openings + returnSplit', {expectWatertight: true});
    const cnCheck = checkCircleBarrel(p8CircNet, 0, 1.5, 2, 0.6, 0, 1);
    assert(
      cwCheck.barrelVerts >= 64 * 4 &&
        cwCheck.minDot > 0.999 &&
        cwCheck.centerFaceHits === 0 &&
        cnCheck.barrelVerts >= 64 * 8 &&
        cnCheck.minDot > 0.999 &&
        cnCheck.centerFaceHits === 0 &&
        p8CircWall.userData.openings.oc_w?.radius === 0.55 &&
        p8CircWall.userData.frames.opening_0_center &&
        p8CircWall.userData.frames.oc_w_center &&
        p8CircNet.userData.openings.oc_n?.shape === 'circle' &&
        p8CircNet.userData.openings.oc_n?.radius === 0.6 &&
        Math.abs(p8CircNet.userData.openings.oc_wh.center[1] - 1.4) < 1e-4 &&
        Math.abs(p8CircNet.userData.openings.oc_wh.radius - 0.4) < 1e-4 &&
        diagCodes(p8CircWall).length === 0 &&
        diagCodes(p8CircNet).length === 0,
      `P8a circular openings emit smooth inward radial normals on WallGeometry (dot=${cwCheck.minDot.toFixed(4)}) and WallNetworkGeometry (dot=${cnCheck.minDot.toFixed(4)})`,
    );

    // 3. Face alignment (left / right) on mixed-thickness L-corner + T-junction face snapping.
    const p8AlignT = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      walls: [
        // CW outer boundary [0,0]->[5,0]->[5,4] with align:'left' keeps outer faces strictly on z=0 and x=5.
        {id: 'ext_n', start: [0, 0], end: [5, 0], thickness: 0.3, align: 'left'},
        {id: 'ext_e', start: [5, 0], end: [5, 4], thickness: 0.2, align: 'left'},
        // Interior partition stops at ext_n's inner face (z=0.30, NOT centerline z=0.15!) -> must face-snap!
        {id: 'part_t', start: [2.5, 0.3], end: [2.5, 3.5], thickness: 0.12},
        // Non-snapping wall stopping 0.4m away from ext_n's inner face -> must NOT snap!
        {id: 'island', start: [1.0, 0.7], end: [1.0, 2.5], thickness: 0.12},
      ],
    });
    auditGeometry(p8AlignT, 'P8a mixed-thickness align:left L-corner + T-junction face snap', {
      expectWatertight: true,
    });
    const alignRightSolo = new Arch.WallNetworkGeometry({
      walls: [{start: [0, 0], end: [4, 0], thickness: 0.24, align: 'right'}],
    });
    const atBB = p8AlignT.boundingBox;
    const arBB = alignRightSolo.boundingBox;
    assert(
      Math.abs(atBB.min.z - 0) < 1e-4 &&
        Math.abs(atBB.max.x - 5) < 1e-4 &&
        Math.abs(arBB.max.z - 0) < 1e-4 &&
        Math.abs(arBB.min.z - -0.24) < 1e-4 &&
        p8AlignT.parameters.junctionCount === 2 && // L-corner at (4.9, 0.15) + snapped T-junction at (2.5, 0.15)
        p8AlignT.parameters.wallCount === 5 && // ext_n split into 2 + ext_e + part_t + island
        diagCodes(p8AlignT).length === 0,
      `P8a align:left/right align outer faces exactly and T-junction face snap bridges inner face to centerline (junctions=${p8AlignT.parameters.junctionCount}, walls=${p8AlignT.parameters.wallCount})`,
    );

    // 4. Per-segment / per-side named materials, returnMaterial, returnSplit, legacy 3-slot preservation, and buildWallNetwork map.
    const matStucco = new MeshStandardMaterial({color: 0xd6cfc4, roughness: 0.85});
    const matDrywall = new MeshStandardMaterial({color: 0xf5f5f4, roughness: 0.75});
    const matTile = new MeshStandardMaterial({color: 0x94b8c8, roughness: 0.25});
    const matWood = new MeshStandardMaterial({color: 0x8c5a32, roughness: 0.55});
    const matPlaster = new MeshStandardMaterial({color: 0xe8e2d8, roughness: 0.7});
    const matTrim = new MeshStandardMaterial({color: 0x44403c, roughness: 0.5});

    const p8MatGroup = Arch.buildWallNetwork(
      {
        defaultHeight: 2.8,
        defaultThickness: 0.24,
        levelY: 0.5,
        walls: [
          {
            id: 'w_split',
            start: [0, 0],
            end: [4, 0],
            frontMaterial: 'stucco',
            backMaterial: 'drywall',
            returnSplit: 0.5,
            openings: [{id: 'win_split', x: 0, y: 0.9, width: 1.2, height: 1.2}],
          },
          {
            id: 'w_ret',
            start: [4, 0],
            end: [4, 4],
            frontMaterial: 'tile',
            backMaterial: 'drywall',
            returnMaterial: 'wood',
            openings: [{id: 'door_ret', x: 0, y: 0, width: 0.9, height: 2.1}],
          },
          {
            id: 'w_key',
            start: [4, 4],
            end: [0, 4],
            materialKey: 'plaster',
          },
        ],
      },
      {stucco: matStucco, drywall: matDrywall, tile: matTile, wood: matWood, plaster: matPlaster, trim: matTrim},
    );
    const p8MatMesh = p8MatGroup.children[0];
    const p8MatGeo = p8MatMesh.geometry;
    auditGeometry(p8MatGeo, 'P8a multi-material wall network with returnSplit & returnMaterial', {
      expectWatertight: true,
    });
    const slots: string[] = p8MatGeo.userData.materialSlots;
    const stuccoIdx = slots.indexOf('stucco');
    const drywallIdx = slots.indexOf('drywall');
    const woodIdx = slots.indexOf('wood');
    const splitRetFront = triCentroidsIn(
      p8MatGeo,
      (cx, cy, cz, mi) => cx > 1.39 && cx < 2.61 && Math.abs(cy - 1.4) < 1e-3 && cz > 0.01 && cz < 0.11 && mi === stuccoIdx,
    );
    const splitRetBack = triCentroidsIn(
      p8MatGeo,
      (cx, cy, cz, mi) => cx > 1.39 && cx < 2.61 && Math.abs(cy - 1.4) < 1e-3 && cz < -0.01 && cz > -0.11 && mi === drywallIdx,
    );
    const woodRetTris = triCentroidsIn(
      p8MatGeo,
      (cx, cy, cz, mi) => Math.abs(cx - 4) < 0.12 && cz > 1.54 && cz < 2.46 && cy > 0.5 && cy < 2.61 && mi === woodIdx,
    );
    // Legacy mode (no named keys, no returnSplit) keeps 3-slot layout with no materialSlots.
    const p8LegacyGeo = new Arch.WallNetworkGeometry({
      walls: [{start: [0, 0], end: [4, 0], openings: [{x: 0, y: 0, width: 0.9, height: 2.1}]}],
    });
    const p8LegacySplit = new Arch.WallNetworkGeometry({
      walls: [{start: [0, 0], end: [4, 0], returnSplit: 0.5, openings: [{x: 0, y: 0.9, width: 1.0, height: 1.0}]}],
    });
    const p8SingleMatGrp = Arch.buildWallNetwork({walls: [{start: [0, 0], end: [3, 0]}]}, matStucco);
    const hubDrywallCorner = triCentroidsIn(
      p8MatGeo,
      (cx, _cy, cz, mi) => cx > 3.88 && cx < 4.13 && cz < -0.119 && mi === drywallIdx,
    );
    const p8MatScene = new Scene();
    p8MatScene.add(p8MatGroup);
    const p8MatParsed = parseGLB(sceneToGLB(p8MatScene));
    const p8MatPrims = (p8MatParsed.gltf.meshes as Json[])?.[0]?.primitives?.length ?? 0;
    assert(
      Array.isArray(slots) &&
        slots.join(',') === 'stucco,drywall,tile,wood,plaster,trim' &&
        p8MatGroup.userData.materialSlots === slots &&
        Array.isArray(p8MatMesh.material) &&
        p8MatMesh.material[stuccoIdx] === matStucco &&
        p8MatMesh.material[woodIdx] === matWood &&
        p8MatMesh.material[slots.indexOf('plaster')] === matPlaster &&
        splitRetFront > 0 &&
        splitRetBack > 0 &&
        woodRetTris > 0 &&
        hubDrywallCorner > 0 &&
        p8MatPrims === 6 &&
        p8LegacyGeo.userData.materialSlots === undefined &&
        p8LegacyGeo.groups.every((g: Json) => g.materialIndex <= 2) &&
        p8LegacySplit.userData.materialSlots?.join(',') === 'front,back,trim' &&
        p8SingleMatGrp.children[0].material === matStucco &&
        diagCodes(p8MatGeo).length === 0,
      `P8a named material slots (${slots.join(',')}), hub face continuity, returnSplit, returnMaterial, GLB (${p8MatPrims} prims), and legacy modes work verbatim`,
    );

    // 5. Canonical opening frames + resolved metadata match createDoorGroup & createWindowGroup with 0mm protrusion on angled/NS/EW walls!
    const p8DiagNet = Arch.buildWallNetwork(
      {
        defaultHeight: 2.8,
        levelY: 0.25,
        walls: [
          {
            id: 'diag',
            start: [0, 0],
            end: [3, 4], // len=5, dir=(0.6, 0.8), frontNormal=(-0.8, 0, 0.6)
            thickness: 0.22,
            openings: [
              {id: 'entry', x: -1.0, y: 0, width: 0.9, height: 2.1},
              {x: 1.0, y: 0.9, width: 1.1, height: 1.2}, // default key: diag_opening_1
            ],
          },
        ],
      },
      matDrywall,
    );
    const entryMeta = p8DiagNet.userData.openings.entry;
    const entrySillF = p8DiagNet.userData.frames.entry_sill;
    const entryCtrF = p8DiagNet.userData.frames.entry_center;
    const defMeta = p8DiagNet.userData.openings.diag_opening_1;
    const fittedDoor = Arch.createDoorGroup(
      {
        name: 'FittedDiagDoor',
        width: entryMeta.width,
        height: entryMeta.height,
        frameDepth: entryMeta.thickness,
        trimless: true,
        handle: 'none',
      },
      {frame: matWood, leaf: matDrywall},
    );
    fittedDoor.position.set(entryMeta.position[0], entryMeta.position[1], entryMeta.position[2]);
    fittedDoor.rotation.y = entryMeta.rotationY;
    const doorFrameMesh = fittedDoor.children.find((c: Json) => c.name === 'FittedDiagDoor_frame');
    const dfPos = doorFrameMesh.geometry.getAttribute('position').array as Float32Array;
    const cR = Math.cos(entryMeta.rotationY);
    const sR = Math.sin(entryMeta.rotationY);
    let maxNormalDist = 0;
    for (let i = 0; i < dfPos.length; i += 3) {
      const lx = dfPos[i];
      const lz = dfPos[i + 2];
      const wx = entryMeta.position[0] + lx * cR + lz * sR;
      const wz = entryMeta.position[2] - lx * sR + lz * cR;
      const nd = Math.abs(
        (wx - entryMeta.center[0]) * entryMeta.frontNormal[0] +
          (wz - entryMeta.center[2]) * entryMeta.frontNormal[2],
      );
      if (nd > maxNormalDist) maxNormalDist = nd;
    }
    const p8BadOpts = new Arch.WallNetworkGeometry({
      walls: [{start: [0, 0], end: [3, 0], align: 'outside' as Json, openings: [{anchor: 'middle' as Json, shape: 'hex' as Json}]}],
    });
    const badP8Diags = diagCodes(p8BadOpts);
    assert(
      Math.abs(entryMeta.frontNormal[0] - -0.8) < 1e-4 &&
        Math.abs(entryMeta.frontNormal[2] - 0.6) < 1e-4 &&
        Math.abs(entryMeta.position[0] - 0.9) < 1e-4 &&
        Math.abs(entryMeta.position[1] - 0.25) < 1e-4 &&
        Math.abs(entryMeta.position[2] - 1.2) < 1e-4 &&
        Math.abs(entryMeta.center[1] - 1.3) < 1e-4 &&
        Math.abs(entryMeta.sill - 0) < 1e-4 &&
        entrySillF.up[1] === 1 &&
        Math.abs(entryCtrF.position[1] - 1.3) < 1e-4 &&
        defMeta?.wallId === 'diag' &&
        Math.abs(maxNormalDist - entryMeta.thickness * 0.5) < 1e-4 &&
        badP8Diags.includes('TL211:WallSegment.align') &&
        badP8Diags.includes('TL211:WallOpening.anchor') &&
        badP8Diags.includes('TL211:WallOpening.shape'),
      `P8a canonical frames & openings align createDoorGroup on angled wall with 0mm protrusion (maxDist=${maxNormalDist.toFixed(4)} vs hT=${(entryMeta.thickness * 0.5).toFixed(4)}) and validate enums`,
    );

    // Also check asymmetric returnSplit (0.25 from front => split plane at z = +0.06 on t=0.24),
    // WallGeometry flush edges + cutaway circle, and createWindowGroup aligned to userData.openings.
    const p8AsymGeo = new Arch.WallNetworkGeometry({
      walls: [
        {
          id: 'asym',
          start: [0, 0],
          end: [4, 0],
          thickness: 0.24,
          frontMaterial: 'stucco',
          backMaterial: 'drywall',
          returnSplit: 0.25,
          openings: [{id: 'aw', x: 0, y: 0.9, width: 1.0, height: 1.0}],
        },
      ],
    });
    auditGeometry(p8AsymGeo, 'P8a asymmetric returnSplit:0.25', {expectWatertight: true});
    const asymMidBack = triCentroidsIn(
      p8AsymGeo,
      (cx, cy, cz, mi) => cx > 1.5 && cx < 2.5 && Math.abs(cy - 0.9) < 1e-3 && cz < 0.06 && mi === 1,
    );
    const asymFront = triCentroidsIn(
      p8AsymGeo,
      (cx, cy, cz, mi) => cx > 1.5 && cx < 2.5 && Math.abs(cy - 0.9) < 1e-3 && cz > 0.06 && mi === 0,
    );
    const p8CutCirc = new Arch.WallGeometry({
      length: 4,
      height: 2.8,
      thickness: 0.2,
      cutaway: 'front',
      curbHeight: 0.5,
      openings: [{id: 'low_c', shape: 'circle', x: 0, y: 0.1, radius: 0.6, allowFlushEdges: true}],
    });
    const p8Win = Arch.createWindowGroup(
      {name: 'FittedDiagWin', style: 'fixed', width: defMeta.width, height: defMeta.height, frameDepth: defMeta.thickness, sill: false},
      {frame: matWood},
    );
    p8Win.position.set(defMeta.position[0], defMeta.position[1], defMeta.position[2]);
    p8Win.rotation.y = defMeta.rotationY;
    const wfPos = p8Win.children.find((c: Json) => c.name === 'FittedDiagWin_frame').geometry.getAttribute('position').array as Float32Array;
    let maxWinND = 0;
    for (let i = 0; i < wfPos.length; i += 3) {
      const wx = defMeta.position[0] + wfPos[i] * cR + wfPos[i + 2] * sR;
      const wz = defMeta.position[2] - wfPos[i] * sR + wfPos[i + 2] * cR;
      const nd = Math.abs((wx - defMeta.center[0]) * defMeta.frontNormal[0] + (wz - defMeta.center[2]) * defMeta.frontNormal[2]);
      if (nd > maxWinND) maxWinND = nd;
    }
    // Check aligned outer-face inward T-junction (partition starts on aligned wall's outer line z=0 going inward -> trims cleanly, no stub warning).
    const p8BuriedT = new Arch.WallNetworkGeometry({
      walls: [
        {id: 'ext', start: [0, 0], end: [6, 0], thickness: 0.24, align: 'left'},
        {id: 'inw', start: [3, 0], end: [3, 3], thickness: 0.12},
      ],
    });
    auditGeometry(p8BuriedT, 'P8a aligned outer-face inward T-junction trim', {expectWatertight: true});
    assert(
      asymMidBack > 0 &&
        asymFront > 0 &&
        p8CutCirc.getAttribute('position').count > 20 &&
        Math.abs(maxWinND - defMeta.thickness * 0.5) < 1e-4 &&
        p8BuriedT.parameters.junctionCount === 1 &&
        p8BuriedT.parameters.wallCount === 3 &&
        !p8BuriedT.userData.warnings,
      'P8a asymmetric returnSplit:0.25, WallGeometry cutaway circle, createWindowGroup 0mm fit, and aligned inward T-junction work cleanly',
    );

    // P8a audit regression tests (P1-1..P1-8, P2-1..P2-4):
    // P1-1: Interior arch flush-adjacent to rect, full-height opening, and another arch -> strictly watertight!
    const p8AdjArchNet = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      defaultThickness: 0.2,
      walls: [
        {
          id: 'adj_int',
          start: [0, 0],
          end: [7, 0],
          openings: [
            {id: 'arch_l', anchor: 'start', x: 0.8, y: 0.8, width: 1.0, height: 1.3, shape: 'arch', allowFlushEdges: true},
            {id: 'rect_m', anchor: 'start', x: 1.8, y: 0.8, width: 1.0, height: 1.5, allowFlushEdges: true},
            {id: 'arch_r', anchor: 'start', x: 2.8, y: 0.8, width: 1.0, height: 1.3, shape: 'arch', allowFlushEdges: true},
            {id: 'arch_r2', anchor: 'start', x: 3.8, y: 0.8, width: 1.0, height: 1.3, shape: 'arch', allowFlushEdges: true},
            {id: 'full_r', anchor: 'start', x: 4.8, y: 0, width: 1.0, height: 2.8, allowFlushEdges: true},
          ],
        },
        {
          id: 'arch_over_rect',
          start: [0, 3],
          end: [4, 3],
          openings: [
            {id: 'low_r', anchor: 'start', x: 1.0, y: 0.4, width: 1.2, height: 0.6, allowFlushEdges: true},
            {id: 'hi_a', anchor: 'start', x: 1.0, y: 1.0, width: 1.2, height: 1.3, shape: 'arch', allowFlushEdges: true},
          ],
        },
      ],
    });
    auditGeometry(p8AdjArchNet, 'P8a P1-1 interior arches flush-adjacent to rects/arches/full-height', {
      expectWatertight: true,
    });
    assert(
      Object.keys(p8AdjArchNet.userData.openings).length === 7,
      `P8a P1-1 retains all 7 flush-adjacent interior arch/rect openings cleanly`,
    );

    // P1-2 & P2-4: Circle tangency, arch apex tangency, invalid radius<=0, and out-of-bounds circle rejected with warnings & watertight mesh.
    const p8TangNet = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      defaultThickness: 0.2,
      walls: [
        {
          id: 'tang_w',
          start: [0, 0],
          end: [6, 0],
          openings: [
            {id: 'fh', anchor: 'start', x: 0.5, y: 0, width: 1.0, height: 2.8, allowFlushEdges: true},
            // Tangent circle right at x=1.5 -> must skip with warning (no non-manifold tangency!)
            {id: 'tan_c', anchor: 'start', x: 1.5, y: 1.0, radius: 0.4, shape: 'circle', allowFlushEdges: true},
            // Spaced circle with clearance -> kept!
            {id: 'ok_c', anchor: 'start', x: 1.6, y: 1.0, radius: 0.4, shape: 'circle', allowFlushEdges: true},
            // Arch + rect kissing apex at y=2.0 -> rect skipped with warning!
            {id: 'base_a', anchor: 'start', x: 3.0, y: 0.6, width: 1.0, height: 1.4, shape: 'arch', allowFlushEdges: true},
            {id: 'kiss_r', anchor: 'start', x: 3.0, y: 2.0, width: 1.0, height: 0.7, allowFlushEdges: true},
            // Invalid radius<=0 and out-of-bounds circle -> skipped with warning!
            {id: 'bad_r', shape: 'circle', x: 0, y: 1.0, radius: 0, allowFlushEdges: true},
            {id: 'oob_c', shape: 'circle', x: 20, y: 1.0, radius: 0.3, allowFlushEdges: true},
          ],
        },
      ],
    });
    auditGeometry(p8TangNet, 'P8a P1-2 circle/arch tangency & invalid circle guards', {expectWatertight: true});
    assert(
      !p8TangNet.userData.openings.tan_c &&
        Boolean(p8TangNet.userData.openings.ok_c) &&
        Boolean(p8TangNet.userData.openings.base_a) &&
        !p8TangNet.userData.openings.kiss_r &&
        !p8TangNet.userData.openings.bad_r &&
        !p8TangNet.userData.openings.oob_c &&
        (p8TangNet.userData.warnings?.length ?? 0) >= 4,
      `P8a P1-2/P2-4 reject tangent circle, arch-apex-kissing rect, radius<=0, and OOB circle with warnings (${p8TangNet.userData.warnings?.length ?? 0})`,
    );

    // P1-3: Split-wall fill-clear emits on EVERY bay; clear-start/end target emitted sub-segs & route x past first bay; circle ow clamped.
    const p8SplitNet = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      defaultThickness: 0.2,
      walls: [
        {
          id: 'ribbon_all',
          start: [0, 0],
          end: [6, 0],
          openings: [{id: 'bay', anchor: 'fill-clear', y: 1.0, height: 1.8}],
        },
        {id: 'mid_t', start: [3, 0], end: [3, 2], thickness: 0.2},
        // Duplicate first half [0,4]->[3,4] so split wall's k=0 is skipped; plus clear-start x reaching second bay!
        {id: 'pre_dup', start: [0, 4], end: [2, 4], thickness: 0.2},
        {
          id: 'span_cs',
          start: [0, 4],
          end: [8, 4],
          openings: [
            {id: 'cs_emit', anchor: 'clear-start', x: 0.3, y: 0, width: 0.9, height: 2.1},
            {id: 'cs_far', anchor: 'clear-start', x: 3.6, y: 0, width: 0.9, height: 2.1},
            {id: 'ce_far', anchor: 'clear-end', x: 3.6, y: 1.0, width: 0.8, height: 1.0},
          ],
        },
        {id: 't_at_5', start: [5, 4], end: [5, 6], thickness: 0.2},
        // Circle with huge width & small height on split wall uses min(width,height) for routing!
        {
          id: 'circ_split',
          start: [0, 8],
          end: [6, 8],
          openings: [{id: 'cs_circ', shape: 'circle', anchor: 'start', x: 2.0, y: 1.0, width: 4.0, height: 0.8}],
        },
        {id: 't_at_3c', start: [3, 8], end: [3, 10], thickness: 0.2},
      ],
    });
    auditGeometry(p8SplitNet, 'P8a P1-3 split-wall fill-clear/clear-start/clear-end/circle routing', {
      expectWatertight: true,
    });
    assert(
      Boolean(p8SplitNet.userData.openings.bay && p8SplitNet.userData.openings.bay_1) &&
        Math.abs(p8SplitNet.userData.openings.bay.width - 2.9) < 1e-4 &&
        Math.abs(p8SplitNet.userData.openings.bay_1.width - 2.9) < 1e-4 &&
        Boolean(p8SplitNet.userData.openings.cs_emit) &&
        p8SplitNet.userData.openings.cs_emit.position[0] > 2.0 &&
        Boolean(p8SplitNet.userData.openings.cs_far) &&
        p8SplitNet.userData.openings.cs_far.position[0] > 5.0 &&
        Boolean(p8SplitNet.userData.openings.ce_far) &&
        p8SplitNet.userData.openings.ce_far.position[0] < 5.0 &&
        Math.abs((p8SplitNet.userData.openings.cs_circ?.position[0] ?? 0) - 2.4) < 1e-4,
      'P8a P1-3 emits fill-clear across all split bays, routes clear-start/end across emitted sub-segs, and computes circle width accurately',
    );

    // P1-4: 45-degree wall starting on aligned outer face trims cleanly with zero protruding exterior stub; short wall guarded.
    const p8ObliqueNet = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      walls: [
        {id: 'ext', start: [0, 0], end: [6, 0], thickness: 0.24, align: 'left'},
        {id: 'diag45', start: [2, 0], end: [5, 3], thickness: 0.14},
      ],
    });
    auditGeometry(p8ObliqueNet, 'P8a P1-4 45-deg oblique wall inward trim on aligned outer face', {
      expectWatertight: true,
    });
    assert(
      Math.abs(p8ObliqueNet.boundingBox.min.z - 0) < 1e-4 &&
        p8ObliqueNet.parameters.junctionCount === 1 &&
        p8ObliqueNet.parameters.wallCount === 3,
      `P8a P1-4 trims 45-deg oblique inward T-junction with zero exterior protrusion (minZ=${p8ObliqueNet.boundingBox.min.z.toFixed(5)})`,
    );

    // P1-5: Authored start/end/center coordinates remain anchored to raw endpoints after align & T-face snapping.
    const p8RawAnchorNet = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      walls: [
        {
          id: 'ext_n',
          start: [0, 0],
          end: [5, 0],
          thickness: 0.3,
          align: 'left',
          openings: [
            {id: 'raw_ctr', x: -1.1, y: 1.0, radius: 0.45, shape: 'circle'},
            {id: 'raw_end', anchor: 'end', x: 0.5, y: 0.9, width: 1.0, height: 1.2},
          ],
        },
        {id: 'ext_e', start: [5, 0], end: [5, 4], thickness: 0.2, align: 'left'},
        {
          id: 'part_t',
          start: [2.5, 0.3],
          end: [2.5, 3.6],
          thickness: 0.12,
          openings: [
            {id: 'raw_start', anchor: 'start', x: 0.5, y: 0, width: 0.9, height: 2.1},
          ],
        },
      ],
    });
    auditGeometry(p8RawAnchorNet, 'P8a P1-5 raw-endpoint anchoring across align & face snap', {expectWatertight: true});
    assert(
      Math.abs(p8RawAnchorNet.userData.openings.raw_ctr.position[0] - 1.4) < 1e-4 &&
        Math.abs(p8RawAnchorNet.userData.openings.raw_end.position[0] - 4.0) < 1e-4 &&
        Math.abs(p8RawAnchorNet.userData.openings.raw_start.position[2] - 1.25) < 1e-4,
      'P8a P1-5 preserves authored raw start/end/center coordinates after align corner trim and T-face snapping',
    );

    // P1-6: WallGeometry cutaway circle with segments % 4 === 3 (e.g. 11 and 15) produces intact arched clip!
    const p8Cut11 = new Arch.WallGeometry({
      length: 4,
      height: 2.8,
      thickness: 0.2,
      cutaway: 'front',
      curbHeight: 0.15,
      openings: [{id: 'c11', shape: 'circle', x: 0, y: 0.05, radius: 0.6, segments: 11, allowFlushEdges: true}],
    });
    const p8CutPlain = new Arch.WallGeometry({length: 4, height: 2.8, thickness: 0.2, cutaway: 'front', curbHeight: 0.15});
    assert(
      p8Cut11.getAttribute('position').count > p8CutPlain.getAttribute('position').count + 6,
      `P8a P1-6 cutaway circle with segments=11 (%4===3) clips arc cleanly (verts=${p8Cut11.getAttribute('position').count} > ${p8CutPlain.getAttribute('position').count})`,
    );

    // P1-7: buildWallNetwork material classification (PBR params obj, Color, short array padding) & P2-1 returnSplit precedence over returnMaterial.
    const p8PbrGrp = Arch.buildWallNetwork(
      {walls: [{start: [0, 0], end: [3, 0], frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'unused_wood', returnSplit: 0.5, openings: [{x: 0, y: 0.9, width: 1.0, height: 1.0}]}]},
      {color: 0xff0000, roughness: 0.2},
    );
    const p8ColorLike = {getHex: () => 0x336699};
    const p8ColGrp = Arch.buildWallNetwork({walls: [{start: [0, 0], end: [3, 0]}]}, p8ColorLike);
    const p8ShortArrGrp = Arch.buildWallNetwork(
      {walls: [{start: [0, 0], end: [3, 0], frontMaterial: 'a', backMaterial: 'b', returnMaterial: 'c', openings: [{x: 0, y: 0.9, width: 1, height: 1}]}]},
      [matStucco, matDrywall],
    );
    const p8TinySplit = new Arch.WallNetworkGeometry({
      walls: [{start: [0, 0], end: [3, 0], thickness: 0.02, frontMaterial: 'a', backMaterial: 'b', returnSplit: 0.0005, openings: [{x: 0, y: 0.9, width: 1, height: 1}]}],
    });
    auditGeometry(p8TinySplit, 'P8a P2-2 ultra-thin returnSplit below 2e-5m guard', {expectWatertight: true});
    // P1-8: WallGeometry opening id='opening_1' at index 0 must not be clobbered by anonymous opening at index 1.
    const p8IdCollision = new Arch.WallGeometry({
      length: 5,
      height: 2.8,
      openings: [
        {id: 'opening_1', x: -1.2, y: 0, width: 0.9, height: 2.1},
        {x: 1.2, y: 0.9, width: 0.9, height: 1.0},
      ],
    });
    assert(
      !Array.isArray(p8PbrGrp.children[0].material) &&
        p8PbrGrp.children[0].material.color?.getHex?.() === 0xff0000 &&
        Math.abs(p8PbrGrp.children[0].material.roughness - 0.2) < 1e-6 &&
        !Array.isArray(p8ColGrp.children[0].material) &&
        p8ColGrp.children[0].material.color?.getHex?.() === 0x336699 &&
        Array.isArray(p8ShortArrGrp.children[0].material) &&
        p8ShortArrGrp.children[0].material.length === 4 &&
        p8ShortArrGrp.children[0].material[2] === matStucco &&
        p8ShortArrGrp.children[0].material[3] === matStucco &&
        p8PbrGrp.userData.materialSlots?.join(',') === 'stucco,drywall,trim' &&
        Math.abs(p8IdCollision.userData.frames.opening_1_sill.position[0] - -1.2) < 1e-4 &&
        Math.abs(p8IdCollision.userData.frames.opening_1_1_sill.position[0] - 1.2) < 1e-4,
      'P8a P1-7/P1-8/P2-1/P2-2 handle PBR param obj, Color, short array padding, returnSplit slot precedence, and frame key collision cleanly',
    );

    // P8b: WallNetworkGeometry Hub & Elevation Profile Extensions
    // (wrapCorner corner-wrapping openings, baseY / baseYProfile / topYProfile, continuous arc-length world-meter UVs).
    // Exact Sutherland-Hodgman triangle-vs-AABB intersection (nonzero clipped polygon area inside box).
    const trisTouchingZone = (
      g: Json,
      x0: number, x1: number, y0: number, y1: number, z0: number, z1: number,
    ): number => {
      const p = g.getAttribute('position').array as Float32Array;
      const ix = g.index.array as Uint16Array | Uint32Array;
      const planes: Array<[number, number, number]> = [[0, 1, x0], [0, -1, -x1], [1, 1, y0], [1, -1, -y1], [2, 1, z0], [2, -1, -z1]];
      let hits = 0;
      for (let t = 0; t + 2 < ix.length; t += 3) {
        const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
        let poly: number[][] = [[p[a], p[a + 1], p[a + 2]], [p[b], p[b + 1], p[b + 2]], [p[c], p[c + 1], p[c + 2]]];
        for (const [ax, sg, lim] of planes) {
          const nxt: number[][] = [];
          for (let i = 0; i < poly.length; i++) {
            const u = poly[i], v = poly[(i + 1) % poly.length];
            const du = sg * u[ax] - lim, dv = sg * v[ax] - lim;
            if (du >= 0) nxt.push(u);
            if ((du >= 0) !== (dv >= 0)) {
              const f = du / (du - dv);
              nxt.push([u[0] + f * (v[0] - u[0]), u[1] + f * (v[1] - u[1]), u[2] + f * (v[2] - u[2])]);
            }
          }
          poly = nxt;
          if (poly.length < 3) break;
        }
        if (poly.length >= 3) {
          let ar2 = 0;
          const q0 = poly[0];
          for (let i = 1; i + 1 < poly.length; i++) {
            const q1 = poly[i], q2 = poly[i + 1];
            const ex = q1[0] - q0[0], ey = q1[1] - q0[1], ez = q1[2] - q0[2];
            const fx = q2[0] - q0[0], fy = q2[1] - q0[1], fz = q2[2] - q0[2];
            ar2 += Math.hypot(ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx);
          }
          if (ar2 > 1e-8) hits++;
        }
      }
      return hits;
    };

    // 1. Degree-2 90-deg L-hub with wrapCorner + WindowGeometry({style: 'corner-90'}) + returnMaterial + caps + metadata.
    const p8bCorner = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8,
      defaultThickness: 0.2,
      walls: [
        {
          id: 'south', start: [0, 4], end: [4, 4],
          frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood',
          openings: [{id: 'cw_s', wrapCorner: 'end', width: 1.5, y: 0.9, height: 1.4}],
        },
        {
          id: 'east', start: [4, 4], end: [4, 0],
          frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood',
          openings: [{id: 'cw_e', wrapCorner: 'start', width: 1.1, y: 0.9, height: 1.4}],
        },
      ],
    });
    auditGeometry(p8bCorner, 'P8b 90-deg L-hub wrapCorner opening', {expectWatertight: true});
    const woodSlot = (p8bCorner.userData.materialSlots as string[]).indexOf('wood');
    // Zero triangles anywhere inside the open corner glazing zone (x∈[3.89,4.11], y∈[0.901,2.299], z∈[3.89,4.11]) or legs!
    const pillarHits = trisTouchingZone(p8bCorner, 3.89, 4.11, 0.901, 2.299, 3.89, 4.11);
    const legSHits = trisTouchingZone(p8bCorner, 2.401, 4.11, 0.901, 2.299, 3.89, 4.11);
    const legEHits = trisTouchingZone(p8bCorner, 3.89, 4.11, 0.901, 2.299, 2.801, 4.11);
    // Verify outward +Y sill cap at y=0.9 and -Y head cap at y=2.3 tagged with returnMaterial ('wood').
    const checkHubCap = (g: Json, targetY: number, wantNy: number, wantMat: number): number => {
      const p = g.getAttribute('position').array as Float32Array;
      const n = g.getAttribute('normal').array as Float32Array;
      const ix = g.index.array as Uint16Array | Uint32Array;
      let hits = 0;
      for (const gr of g.groups) {
        if (gr.materialIndex !== wantMat) continue;
        for (let t = gr.start; t + 2 < gr.start + gr.count; t += 3) {
          const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
          const cx = (p[a] + p[b] + p[c]) / 3, cy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
          if (cx > 3.9 && cx < 4.1 && cz > 3.9 && cz < 4.1 && Math.abs(cy - targetY) < 1e-4 && n[a + 1] * wantNy > 0.99) hits++;
        }
      }
      return hits;
    };
    const sillCapTris = checkHubCap(p8bCorner, 0.9, 1, woodSlot);
    const headCapTris = checkHubCap(p8bCorner, 2.3, -1, woodSlot);
    // Fit butt-glazed corner-90 WindowGeometry directly into the unobstructed L-opening.
    const cwsMeta = p8bCorner.userData.openings.cw_s;
    const cweMeta = p8bCorner.userData.openings.cw_e;
    const c90W = cwsMeta.width + cwsMeta.thickness * 0.5;
    const c90R = cweMeta.width + cweMeta.thickness * 0.5;
    const c90Geo = new Arch.WindowGeometry({style: 'corner-90', width: c90W, returnWidth: c90R, height: cwsMeta.height, frameDepth: 0.2, sill: false});
    const c90Pos = c90Geo.getAttribute('position').array as Float32Array;
    let c90Fits = true;
    for (let i = 0; i < c90Pos.length; i += 3) {
      const wx = cwsMeta.cornerHub[0] - c90W * 0.5 + c90Pos[i];
      const wy = cwsMeta.sill + c90Pos[i + 1];
      const wz = cwsMeta.cornerHub[1] + c90Pos[i + 2];
      const inS = wx >= 2.4 - 1e-4 && wx <= 4.1 + 1e-4 && wz >= 3.9 - 1e-4 && wz <= 4.1 + 1e-4;
      const inE = wx >= 3.9 - 1e-4 && wx <= 4.1 + 1e-4 && wz >= 2.8 - 1e-4 && wz <= 4.1 + 1e-4;
      if ((!inS && !inE) || wy < 0.9 - 1e-4 || wy > 2.3 + 1e-4) c90Fits = false;
    }
    assert(
      pillarHits === 0 && legSHits === 0 && legEHits === 0 &&
        sillCapTris >= 2 && headCapTris >= 2 && c90Fits &&
        !p8bCorner.userData.warnings &&
        diagCodes(p8bCorner).length === 0 &&
        cwsMeta.wrapCorner === 'end' && cweMeta.wrapCorner === 'start' &&
        Math.abs(cwsMeta.cornerHub[0] - 4) < 1e-4 && Math.abs(cwsMeta.cornerHub[1] - 4) < 1e-4 &&
        Object.keys(p8bCorner.userData.frames).some((k) => k.startsWith('corner_') && k.endsWith('_sill')),
      `P8b 90-deg wrapCorner clears hub & fits corner-90 window (pillar=${pillarHits}, sillCaps=${sillCapTris}, headCaps=${headCapTris}, fits=${c90Fits})`,
    );

    // 2. wrapCorner edge cases: floor-flush, ceiling-flush, full-height, stacked, mismatched, single-leg, T-hub, deg-1, mitered 120, returnSplit, split wall, non-reaching x, differing baseY.
    const p8bFloorFlush = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2, baseboardHeight: 0.12, corniceHeight: 0.12,
      walls: [
        {id: 'a', start: [0, 0], end: [3, 0], openings: [{wrapCorner: 'end', width: 1.0, y: 0, height: 2.1}]},
        {id: 'b', start: [3, 0], end: [3, 3], openings: [{wrapCorner: 'start', width: 1.0, y: 0, height: 2.1}]},
      ],
    });
    auditGeometry(p8bFloorFlush, 'P8b wrapCorner floor-flush + trim split', {expectWatertight: true});
    const p8bCeilFlush = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2, baseboardHeight: 0.12, corniceHeight: 0.12,
      walls: [
        {id: 'a', start: [0, 0], end: [3, 0], openings: [{wrapCorner: 'end', width: 1.0, y: 1.0, height: 1.8}]},
        {id: 'b', start: [3, 0], end: [3, 3], openings: [{wrapCorner: 'start', width: 1.0, y: 1.0, height: 1.8}]},
      ],
    });
    auditGeometry(p8bCeilFlush, 'P8b wrapCorner ceiling-flush + trim split', {expectWatertight: true});
    const p8bFullH = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2, baseboardHeight: 0.12, corniceHeight: 0.12,
      walls: [
        {id: 'a', start: [0, 0], end: [3, 0], openings: [{wrapCorner: 'end', width: 1.0, y: 0, height: 2.8}]},
        {id: 'b', start: [3, 0], end: [3, 3], openings: [{wrapCorner: 'start', width: 1.0, y: 0, height: 2.8}]},
      ],
    });
    auditGeometry(p8bFullH, 'P8b wrapCorner full-height empty hub', {expectWatertight: true});
    const p8bStacked = new Arch.WallNetworkGeometry({
      defaultHeight: 3.2, defaultThickness: 0.2,
      walls: [
        {id: 'a', start: [0, 0], end: [3, 0], openings: [{wrapCorner: 'end', width: 1.0, y: 0.4, height: 0.8}, {wrapCorner: 'end', width: 1.0, y: 1.7, height: 0.9}]},
        {id: 'b', start: [3, 0], end: [3, 3], openings: [{wrapCorner: 'start', width: 1.0, y: 0.4, height: 0.8}, {wrapCorner: 'start', width: 1.0, y: 1.7, height: 0.9}]},
      ],
    });
    auditGeometry(p8bStacked, 'P8b wrapCorner stacked double openings', {expectWatertight: true});
    const p8bMismatch = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'a', start: [0, 0], end: [3, 0], openings: [{wrapCorner: 'end', width: 1.0, y: 0.7, height: 1.5}]},
        {id: 'b', start: [3, 0], end: [3, 3], openings: [{wrapCorner: 'start', width: 1.0, y: 1.0, height: 1.0}]},
      ],
    });
    auditGeometry(p8bMismatch, 'P8b wrapCorner mismatched sill/head intersection', {expectWatertight: true});
    const p8bSingleLeg = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'a', start: [0, 0], end: [3, 0], openings: [{id: 'only', wrapCorner: 'end', width: 1.0, y: 0.9, height: 1.2}]},
        {id: 'b', start: [3, 0], end: [3, 3]},
      ],
    });
    auditGeometry(p8bSingleLeg, 'P8b wrapCorner single-leg fallback', {expectWatertight: true});
    const p8bTHub = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'a', start: [0, 0], end: [6, 0], openings: [{wrapCorner: 'start', width: 1.0, y: 0.9, height: 1.2}, {wrapCorner: 'end', anchor: 'clear-end', x: 0.5, width: 0.8, y: 0.9, height: 1.2}]},
        {id: 't', start: [3, 0], end: [3, 3], openings: [{wrapCorner: 'start', width: 1.0, y: 0.9, height: 1.2}]},
      ],
    });
    auditGeometry(p8bTHub, 'P8b wrapCorner deg-3 T-hub + deg-1 free end + non-reaching x fallbacks', {expectWatertight: true});
    const p8bMiter120 = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.24,
      walls: [
        {id: 'a', start: [0, 0], end: [3, 0], frontMaterial: 'stucco', backMaterial: 'drywall', returnSplit: 0.5, openings: [{wrapCorner: 'end', width: 1.1, y: 0.8, height: 1.4}]},
        {id: 'b', start: [3, 0], end: [4.5, 2.598076], frontMaterial: 'stucco', backMaterial: 'drywall', returnSplit: 0.5, openings: [{wrapCorner: 'start', width: 1.1, y: 0.8, height: 1.4}]},
      ],
    });
    auditGeometry(p8bMiter120, 'P8b wrapCorner mitered 120-deg L-hub + returnSplit', {expectWatertight: true});
    const p8bDiffBaseWrap = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 'a', start: [0, 0], end: [3, 0], baseY: 0, height: 2.8, openings: [{wrapCorner: 'end', width: 1.0, y: 0.9, height: 1.4}]},
        {id: 'b', start: [3, 0], end: [3, 3], baseY: -1.0, height: 3.8, openings: [{wrapCorner: 'start', width: 1.0, y: 1.9, height: 1.4}]},
      ],
    });
    auditGeometry(p8bDiffBaseWrap, 'P8b wrapCorner matching world (sill, head) across differing baseY', {expectWatertight: true});
    const p8bSplitWrap = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'l_side', start: [0, 3], end: [0, 0], openings: [{wrapCorner: 'end', width: 1.0, y: 0.9, height: 1.2}]},
        {id: 'main', start: [0, 0], end: [6, 0], openings: [{wrapCorner: 'start', width: 1.0, y: 0.9, height: 1.2}]},
        {id: 'mid_t', start: [3, 0], end: [3, 3]},
      ],
    });
    auditGeometry(p8bSplitWrap, 'P8b wrapCorner on T-split wall start hub', {expectWatertight: true});
    const p8bCollinear = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'c1', start: [0, 0], end: [3, 0], openings: [{wrapCorner: 'end', width: 1.0, y: 0.9, height: 1.2}]},
        {id: 'c2', start: [3, 0], end: [6, 0], openings: [{wrapCorner: 'start', width: 1.0, y: 0.9, height: 1.2}]},
      ],
    });
    auditGeometry(p8bCollinear, 'P8b wrapCorner collinear junction fallback', {expectWatertight: true});
    const p8bDisjoint = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'd1', start: [0, 0], end: [3, 0], openings: [{wrapCorner: 'end', width: 1.0, y: 0.2, height: 0.6}]},
        {id: 'd2', start: [3, 0], end: [3, 3], openings: [{wrapCorner: 'start', width: 1.0, y: 1.5, height: 0.8}]},
      ],
    });
    auditGeometry(p8bDisjoint, 'P8b wrapCorner disjoint bands fallback', {expectWatertight: true});
    const p8bCircWrap = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'k1', start: [0, 0], end: [3, 0], openings: [{shape: 'circle', wrapCorner: 'end', radius: 0.4, y: 0.9}]},
        {id: 'k2', start: [3, 0], end: [3, 3], openings: [{wrapCorner: 'start', width: 0.8, y: 0.9, height: 0.8}]},
      ],
    });
    auditGeometry(p8bCircWrap, 'P8b wrapCorner non-rect circle fallback', {expectWatertight: true});
    assert(
      trisTouchingZone(p8bFloorFlush, 2.88, 3.13, -0.01, 2.099, -0.13, 0.12) === 0 &&
        trisTouchingZone(p8bCeilFlush, 2.88, 3.13, 1.001, 2.81, -0.13, 0.12) === 0 &&
        trisTouchingZone(p8bFullH, 2.88, 3.13, -0.01, 2.81, -0.13, 0.12) === 0 &&
        trisTouchingZone(p8bStacked, 2.89, 3.11, 0.401, 1.199, -0.11, 0.11) === 0 &&
        trisTouchingZone(p8bStacked, 2.89, 3.11, 1.701, 2.599, -0.11, 0.11) === 0 &&
        trisTouchingZone(p8bStacked, 2.89, 3.11, 1.25, 1.65, -0.11, 0.11) > 0 &&
        trisTouchingZone(p8bMismatch, 2.89, 3.11, 1.001, 1.999, -0.11, 0.11) === 0 &&
        trisTouchingZone(p8bMismatch, 2.89, 3.11, 0.75, 0.95, -0.11, 0.11) > 0 &&
        (p8bMismatch.userData.warnings?.some((w: string) => w.includes('mismatch')) ?? false) &&
        trisTouchingZone(p8bSingleLeg, 2.89, 3.11, 1.0, 2.0, -0.11, 0.11) > 0 &&
        !p8bSingleLeg.userData.openings.only.wrapCorner &&
        (p8bSingleLeg.userData.warnings?.some((w: string) => w.includes('only one leg')) ?? false) &&
        (p8bTHub.userData.warnings?.some((w: string) => w.includes('degree 3')) ?? false) &&
        (p8bTHub.userData.warnings?.some((w: string) => w.includes('degree-1')) ?? false) &&
        (p8bTHub.userData.warnings?.some((w: string) => w.includes('does not reach')) ?? false) &&
        (p8bCollinear.userData.warnings?.some((w: string) => w.includes('collinear')) ?? false) &&
        (p8bDisjoint.userData.warnings?.some((w: string) => w.includes('no overlap')) ?? false) &&
        (p8bCircWrap.userData.warnings?.some((w: string) => w.includes('requires rect')) ?? false) &&
        trisTouchingZone(p8bMiter120, 2.88, 3.15, 0.801, 2.199, -0.15, 0.15) === 0 &&
        !p8bDiffBaseWrap.userData.warnings &&
        trisTouchingZone(p8bDiffBaseWrap, 2.89, 3.11, 0.901, 2.299, -0.11, 0.11) === 0 &&
        trisTouchingZone(p8bSplitWrap, -0.11, 0.11, 0.901, 2.099, -0.11, 0.11) === 0,
      'P8b wrapCorner handles floor/ceiling/full-height, trim suppression, stacked, mismatch, disjoint, collinear, circle, single-leg, T-hub, deg-1, non-reaching, 120-deg returnSplit, differing baseY, and split wall',
    );

    // 3. baseY step-down garage wall (-1.0m) meeting house wall (0m) at L + T hubs.
    const p8bStepDown = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 'house', start: [0, 0], end: [6, 0], baseY: 0, height: 2.8},
        {id: 'garage', start: [3, 0], end: [3, 4], baseY: -1.0, height: 3.4, openings: [{id: 'g_door', anchor: 'clear-start', x: 0.5, y: 0, width: 1.0, height: 2.1}]},
        {id: 'garage_e', start: [3, 4], end: [6, 4], baseY: -1.0, height: 3.4},
      ],
    });
    auditGeometry(p8bStepDown, 'P8b baseY -1.0m step-down T+L hub', {expectWatertight: true});
    const belowStepTris = triCentroidsIn(
      p8bStepDown,
      (cx, cy, cz) => Math.abs(Math.abs(cx - 3.0) - 0.1) < 1e-3 && cy > -1.0 && cy < 0.0 && Math.abs(cz) < 0.1,
    );
    assert(
      Math.abs(p8bStepDown.boundingBox.min.y - -1.0) < 1e-4 &&
        Math.abs(p8bStepDown.boundingBox.max.y - 2.8) < 1e-4 &&
        Math.abs(p8bStepDown.userData.openings.g_door.position[1] - -1.0) < 1e-4 &&
        belowStepTris >= 4,
      `P8b baseY step-down spans [-1,2.8], anchors door at y=-1, closes below-wall portals (${belowStepTris} tris)`,
    );

    // 4. baseYProfile [[0,0],[1,-1.5]] sloped terrain wall meeting flat walls at both ends + openings + sloped baseboard + exact outward normal.
    const p8bSlopeBase = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2, baseboardHeight: 0.1,
      walls: [
        {id: 'hi_end', start: [0, 3], end: [0, 0], baseY: 0, height: 2.8},
        {
          id: 'retaining', start: [0, 0], end: [4, 0],
          baseYProfile: [[0, 0], [1, -1.5]], height: 2.8,
          frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood',
          openings: [{id: 'terr_door', x: -0.6, y: 0.0, width: 0.9, height: 2.0}, {id: 'terr_win', x: 0.8, y: 0.9, width: 0.9, height: 1.1}],
        },
        {id: 'lo_end', start: [4, 0], end: [4, 3], baseY: 0, height: 2.8},
      ],
    });
    auditGeometry(p8bSlopeBase, 'P8b baseYProfile [[0,0],[1,-1.5]] between two flat 0m walls + openings + sloped baseboard', {expectWatertight: true});
    // Outward normal for bottom slope (dx=4, dy=-1.5) is (-1.5, -4) / hypot(4, 1.5).
    const sBL = Math.hypot(4, 1.5), wBNx = -1.5 / sBL, wBNy = -4 / sBL;
    const sbTrimSlot = (p8bSlopeBase.userData.materialSlots as string[]).indexOf('trim');
    const sbPos = p8bSlopeBase.getAttribute('position').array as Float32Array;
    const sbNrm = p8bSlopeBase.getAttribute('normal').array as Float32Array;
    const sbIdx = p8bSlopeBase.index.array as Uint16Array | Uint32Array;
    let slopedBotHits = 0;
    for (const gr of p8bSlopeBase.groups) {
      if (gr.materialIndex !== sbTrimSlot) continue;
      for (let t = gr.start; t + 2 < gr.start + gr.count; t += 3) {
        const a = sbIdx[t] * 3;
        if (Math.abs(sbNrm[a] - wBNx) < 1e-3 && Math.abs(sbNrm[a + 1] - wBNy) < 1e-3 && Math.abs(sbPos[a + 2]) <= 0.1 + 1e-4) slopedBotHits++;
      }
    }
    const expectPortalMinY = -1.5 * (3.9 / 4.0);
    assert(
      Math.abs(p8bSlopeBase.boundingBox.min.y - expectPortalMinY) < 1e-4 &&
        Math.abs(p8bSlopeBase.boundingBox.max.y - 2.8) < 1e-4 &&
        slopedBotHits >= 2 &&
        !p8bSlopeBase.userData.warnings,
      `P8b baseYProfile has exact portal minY=${p8bSlopeBase.boundingBox.min.y.toFixed(4)} (expect ${expectPortalMinY.toFixed(4)}) and outward sloped bottom trim normals (${slopedBotHits})`,
    );

    // 5. topYProfile shed (2.8->3.8) + gable (2.8->4.4->2.8) + stepped parapet + circular oculus straddling apex, arch, rect, flush, & clipped opening warning.
    const p8bRoofs = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2, corniceHeight: 0.1,
      walls: [
        {
          id: 'gable', start: [0, 0], end: [6, 0],
          topYProfile: [[0, 2.8], [0.5, 4.4], [1, 2.8]],
          frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood',
          openings: [
            {id: 'apex_oculus', shape: 'circle', x: 0, y: 2.8, radius: 0.45},
            {id: 'g_arch', shape: 'arch', x: -1.6, y: 0, width: 0.9, height: 2.2},
            {id: 'g_flush', anchor: 'clear-end', x: 0, y: 0.9, width: 1.0, height: 1.8},
          ],
        },
        {
          id: 'shed', start: [6, 0], end: [6, 4],
          topYProfile: [[0, 2.8], [1, 3.8]],
          frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood',
          openings: [{id: 's_win', x: 0, y: 1.0, width: 1.2, height: 1.5}],
        },
        {
          id: 'stepped', start: [6, 4], end: [0, 4],
          topYProfile: [[0, 3.8], [0.5, 3.8], [0.5, 2.8], [1, 2.8]],
        },
        {id: 'side_flat', start: [0, 4], end: [0, 0], height: 2.8},
      ],
    });
    auditGeometry(p8bRoofs, 'P8b gable + shed + stepped topYProfile room with apex oculus/arch/flush + sloped cornice', {expectWatertight: true});
    // Gable left slope (dx=3, dy=+1.6) outward top normal: (-1.6, +3) / hypot(3, 1.6); right: (+1.6, +3) / hypot.
    const gL = Math.hypot(3, 1.6), gNx = 1.6 / gL, gNy = 3 / gL;
    const rfTrim = (p8bRoofs.userData.materialSlots as string[]).indexOf('trim');
    const rfPos = p8bRoofs.getAttribute('position').array as Float32Array;
    const rfNrm = p8bRoofs.getAttribute('normal').array as Float32Array;
    const rfIdx = p8bRoofs.index.array as Uint16Array | Uint32Array;
    let gLeftN = 0, gRightN = 0;
    for (const gr of p8bRoofs.groups) {
      if (gr.materialIndex !== rfTrim) continue;
      for (let t = gr.start; t + 2 < gr.start + gr.count; t += 3) {
        const a = rfIdx[t] * 3;
        if (Math.abs(rfPos[a + 2]) <= 0.1 + 1e-4 && Math.abs(rfNrm[a + 1] - gNy) < 1e-3) {
          if (Math.abs(rfNrm[a] + gNx) < 1e-3) gLeftN++;
          if (Math.abs(rfNrm[a] - gNx) < 1e-3) gRightN++;
        }
      }
    }
    // Opening exceeding raked roof warns & clips cleanly.
    const p8bRakeClip = new Arch.WallNetworkGeometry({
      walls: [{id: 'rk', start: [0, 0], end: [4, 0], topYProfile: [[0, 2.0], [1, 3.6]], openings: [{id: 'tall', anchor: 'start', x: 0.2, y: 0.8, width: 1.0, height: 2.2}]}],
    });
    auditGeometry(p8bRakeClip, 'P8b opening clipped under raked topYProfile', {expectWatertight: true});
    assert(
      Math.abs(p8bRoofs.boundingBox.max.y - 4.4) < 1e-4 &&
        Math.abs(p8bRoofs.boundingBox.min.y - 0) < 1e-4 &&
        gLeftN >= 2 && gRightN >= 2 &&
        Boolean(p8bRoofs.userData.openings.apex_oculus) &&
        !p8bRoofs.userData.warnings &&
        (p8bRakeClip.userData.warnings?.some((w: string) => w.includes('elevation profile')) ?? false) &&
        p8bRakeClip.userData.openings.tall.sill + p8bRakeClip.userData.openings.tall.height <= 2.08 + 1e-4,
      `P8b gable/shed/stepped topYProfile reaches apex 4.4m with exact outward normals (L=${gLeftN}, R=${gRightN}) and clips raked openings`,
    );

    // 6. Combined baseYProfile + topYProfile + T-junction split wall + invalid/inverted/unsorted profiles.
    const p8bSplitProf = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {
          id: 'combo', start: [0, 0], end: [6, 0],
          baseYProfile: [[1, -1.2], [0, 0]], // unsorted!
          topYProfile: [[0, 2.6], [0.5, 4.0], [1, 3.2]],
          openings: [{id: 'left_w', anchor: 'start', x: 0.8, y: 0.8, width: 0.8, height: 1.2}],
        },
        {id: 'stem', start: [3, 0], end: [3, 3], baseY: -0.6, height: 3.4},
      ],
    });
    auditGeometry(p8bSplitProf, 'P8b combined baseYProfile + topYProfile split by T-junction', {expectWatertight: true});
    const p8bInverted = new Arch.WallNetworkGeometry({
      walls: [{
        id: 'inv', start: [0, 0], end: [4, 0],
        baseYProfile: [[0, 0], [1, 4.0], [Number.NaN, 1] as Json],
        topYProfile: [[0, 3.0], [1, 1.5]],
      }],
    });
    auditGeometry(p8bInverted, 'P8b inverted + non-finite profile clamped watertightly', {expectWatertight: true});
    assert(
      Math.abs(p8bSplitProf.boundingBox.min.y - -1.2) < 1e-4 &&
        Math.abs(p8bSplitProf.boundingBox.max.y - (4.0 - (0.1 / 3) * 0.8)) < 1e-4 &&
        p8bSplitProf.parameters.wallCount === 3 &&
        !p8bSplitProf.userData.warnings &&
        (p8bInverted.userData.warnings?.some((w: string) => w.includes('non-finite')) ?? false) &&
        (p8bInverted.userData.warnings?.some((w: string) => w.includes('clamped')) ?? false) &&
        Math.abs(p8bInverted.boundingBox.max.y - 4.01) < 1e-4,
      'P8b combined sloped profiles split cleanly at T-junction and clamp inverted/non-finite profiles with warnings',
    );

    // 7. Continuous arc-length world-meter UVs across L-corner hub (outer + inner faces) & v === worldY across stepped baseY + levelY!
    const p8bUvNet = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      levelY: 0.5,
      walls: [
        {id: 'u_a', start: [0, 4], end: [4, 4], baseY: 0, height: 2.8},
        {id: 'u_b', start: [4, 4], end: [4, 0], baseY: -1.0, height: 3.8},
      ],
    });
    auditGeometry(p8bUvNet, 'P8b continuous arc-length UVs + stepped baseY + levelY', {expectWatertight: true});
    const uvAt = (g: Json, x: number, y: number, z: number, nx: number, nz: number, cxPred: (cx: number, cz: number) => boolean): [number, number] | null => {
      const p = g.getAttribute('position').array as Float32Array;
      const n = g.getAttribute('normal').array as Float32Array;
      const uv = g.getAttribute('uv').array as Float32Array;
      const ix = g.index.array as Uint16Array | Uint32Array;
      for (let t = 0; t + 2 < ix.length; t += 3) {
        const a = ix[t], b = ix[t + 1], c = ix[t + 2];
        if (Math.abs(n[a * 3] - nx) > 0.05 || Math.abs(n[a * 3 + 2] - nz) > 0.05 || Math.abs(n[a * 3 + 1]) > 0.05) continue;
        const cx = (p[a * 3] + p[b * 3] + p[c * 3]) / 3, cz = (p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3;
        if (!cxPred(cx, cz)) continue;
        for (const vi of [a, b, c]) {
          if (Math.abs(p[vi * 3] - x) < 1e-4 && Math.abs(p[vi * 3 + 1] - y) < 1e-4 && Math.abs(p[vi * 3 + 2] - z) < 1e-4) {
            return [uv[vi * 2], uv[vi * 2 + 1]];
          }
        }
      }
      return null;
    };
    // Outer front face: u_a (+Z, z=4.1) x:0->3.9 => u:0->3.9; hub edge 0 (+Z, z=4.1) x:3.9->4.1 => u:3.9->4.1;
    // hub edge 1 (+X, x=4.1) z:4.1->3.9 => u:4.1->4.3; u_b (+X, x=4.1) z:3.9->0 => u:4.3->8.2; worldY=0.5+0=0.5, stepped base=0.5-1=-0.5!
    const uAEnd = uvAt(p8bUvNet, 3.9, 0.5, 4.1, 0, 1, (cx) => cx < 3.9);
    const uH0St = uvAt(p8bUvNet, 3.9, 0.5, 4.1, 0, 1, (cx) => cx > 3.9);
    const uH0En = uvAt(p8bUvNet, 4.1, 0.5, 4.1, 0, 1, (cx) => cx > 3.9);
    const uH1St = uvAt(p8bUvNet, 4.1, 0.5, 4.1, 1, 0, (_cx, cz) => cz > 3.9);
    const uH1En = uvAt(p8bUvNet, 4.1, 0.5, 3.9, 1, 0, (_cx, cz) => cz > 3.9);
    const uBSt = uvAt(p8bUvNet, 4.1, 0.5, 3.9, 1, 0, (_cx, cz) => cz < 3.9);
    const uBEnd = uvAt(p8bUvNet, 4.1, -0.5, 0.0, 1, 0, (_cx, cz) => cz < 3.9);
    const uInB = uvAt(p8bUvNet, 3.9, 3.3, 3.9, -1, 0, (_cx, cz) => cz < 3.9);
    const uInA = uvAt(p8bUvNet, 3.9, 3.3, 3.9, 0, -1, (cx) => cx < 3.9);
    // 8. Sloped wall UV 1:1 world-meter scale + v===worldY, closed room UV loop, explicit anchor:'end' + allowFlushEdges:false wrapCorner, and TL211 negative enum check.
    const rfUv = p8bRoofs.getAttribute('uv').array as Float32Array;
    let slopedUvOk = true;
    for (let t = 0; t + 2 < rfIdx.length; t += 3) {
      const a = rfIdx[t], b = rfIdx[t + 1], c = rfIdx[t + 2];
      if (Math.abs(rfNrm[a * 3 + 2] - 1) > 0.05 || Math.abs(rfPos[a * 3 + 2] - 0.1) > 1e-4) continue;
      for (const vi of [a, b, c]) if (Math.abs(rfUv[vi * 2 + 1] - rfPos[vi * 3 + 1]) > 1e-4) slopedUvOk = false;
      const dx = rfPos[b * 3] - rfPos[a * 3], du = rfUv[b * 2] - rfUv[a * 2];
      if (Math.abs(dx) > 1e-3 && Math.abs(du - dx) > 1e-4) slopedUvOk = false;
    }
    const p8bExpAnchor = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'ea', start: [0, 0], end: [4, 0], openings: [{wrapCorner: 'end', anchor: 'end', x: 0.1, allowFlushEdges: false, width: 1.0, y: 0.9, height: 1.2}]},
        {id: 'eb', start: [4, 0], end: [4, 4], openings: [{wrapCorner: 'start', anchor: 'start', x: 0.1, allowFlushEdges: false, width: 1.0, y: 0.9, height: 1.2}]},
      ],
    });
    auditGeometry(p8bExpAnchor, 'P8b wrapCorner explicit anchor:start/end + allowFlushEdges:false override', {expectWatertight: true});
    const p8bSplitDrop = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'sd_m', start: [0, 0], end: [6, 0], openings: [{wrapCorner: 'start', anchor: 'clear-start', x: 3.5, width: 0.9, y: 0.9, height: 1.2}]},
        {id: 'sd_t', start: [3, 0], end: [3, 3]},
      ],
    });
    auditGeometry(p8bSplitDrop, 'P8b split-wall wrapCorner routed to far sub-segment warns cleanly', {expectWatertight: true});
    const p8bBadWc = new Arch.WallNetworkGeometry({
      walls: [{start: [0, 0], end: [3, 0], openings: [{wrapCorner: 'middle' as Json}]}],
    });
    const badWcDiags = diagCodes(p8bBadWc);
    assert(
      uAEnd !== null && uH0St !== null && uH0En !== null && uH1St !== null && uH1En !== null && uBSt !== null && uBEnd !== null && uInB !== null && uInA !== null &&
        Math.abs(uAEnd[0] - 3.9) < 1e-4 &&
        Math.abs(uAEnd[0] - uH0St[0]) < 1e-4 &&
        Math.abs(uH0En[0] - 4.1) < 1e-4 &&
        Math.abs(uH0En[0] - uH1St[0]) < 1e-4 &&
        Math.abs(uH1En[0] - 4.3) < 1e-4 &&
        Math.abs(uH1En[0] - uBSt[0]) < 1e-4 &&
        Math.abs(uBEnd[0] - 8.2) < 1e-4 &&
        Math.abs(uAEnd[1] - 0.5) < 1e-4 &&
        Math.abs(uH0St[1] - 0.5) < 1e-4 &&
        Math.abs(uBEnd[1] - -0.5) < 1e-4 &&
        Math.abs(uInB[0] - uInA[0]) < 1e-4 &&
        Math.abs(uInA[1] - 3.3) < 1e-4 &&
        slopedUvOk &&
        trisTouchingZone(p8bExpAnchor, 3.89, 4.11, 0.901, 2.099, -0.11, 0.11) === 0 &&
        !p8bExpAnchor.userData.warnings &&
        (p8bSplitDrop.userData.warnings?.some((w: string) => w.includes('does not reach')) ?? false) &&
        badWcDiags.includes('TL211:WallOpening.wrapCorner'),
      `P8b continuous arc-length UVs (A=${uAEnd?.[0].toFixed(3)}, H=${uH0St?.[0].toFixed(3)}..${uH1En?.[0].toFixed(3)}, B=${uBSt?.[0].toFixed(3)}..${uBEnd?.[0].toFixed(3)}, v=${uBEnd?.[1].toFixed(2)}, sloped=${slopedUvOk}) & TL211 wrapCorner check`,
    );

    // 9. Exact 4-platform parity scene (wrapCorner + gable apex oculus + sloped baseYProfile retaining leg + vertical side wall).
    const p8bParityGeo = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'gable_n', start: [0, 0], end: [6, 0], topYProfile: [[0, 2.8], [0.5, 4.4], [1, 2.8]], frontMaterial: 'drywall', backMaterial: 'stucco', returnMaterial: 'wood', openings: [{id: 'apex_oculus', shape: 'circle', x: 0, y: 2.8, radius: 0.45}]},
        {id: 'side_w', start: [0, 0], end: [0, 4], frontMaterial: 'stucco', backMaterial: 'drywall'},
        {id: 'south', start: [0, 4], end: [6, 4], frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood', openings: [{id: 'cw_s', wrapCorner: 'end', width: 1.5, y: 0.9, height: 1.4}]},
        {id: 'east', start: [6, 4], end: [6, 0], frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood', openings: [{id: 'cw_e', wrapCorner: 'start', width: 1.1, y: 0.9, height: 1.4}]},
        {id: 'retain_w', start: [0, 4], end: [-4, 4], thickness: 0.24, baseYProfile: [[0, 0], [1, -1.5]], height: 2.8, materialKey: 'stone', returnMaterial: 'wood', openings: [{id: 'ret_win', x: 0, y: 0.9, width: 1.0, height: 1.1}]},
      ],
    });
    auditGeometry(p8bParityGeo, 'P8b full 4-platform parity scene (wrapCorner + gable oculus + sloped retaining)', {expectWatertight: true});
    assert(
      Math.abs(p8bParityGeo.boundingBox.min.y - -1.5) < 1e-4 &&
        Math.abs(p8bParityGeo.boundingBox.max.y - 4.4) < 1e-4 &&
        !p8bParityGeo.userData.warnings &&
        diagCodes(p8bParityGeo).length === 0 &&
        trisTouchingZone(p8bParityGeo, 5.89, 6.11, 0.901, 2.299, 3.89, 4.11) === 0,
      'P8b parity scene spans y=[-1.5,4.4], zero warnings, unobstructed corner hub',
    );

    // 10. P8b audit regression tests (P1-1..P1-6 + P2).
    // P1-1: Disjoint vertical-step wall (left [0,1], right [2,3]) -> openings spanning the step have loMax > hiMin and must be skipped with warning (no ghost openings).
    const p8bDisjointStep = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2, baseboardHeight: 0.1, corniceHeight: 0.1,
      walls: [{
        id: 'dstep', start: [0, 0], end: [6, 0],
        baseYProfile: [[0, 0], [0.5, 0], [0.5, 2.0], [1, 2.0]],
        topYProfile: [[0, 1.0], [0.5, 1.0], [0.5, 3.0], [1, 3.0]],
        openings: [
          {id: 'ghost_c', shape: 'circle', x: 0, y: 0.2, radius: 0.4},
          {id: 'ghost_r', x: 0, y: 0.2, width: 1.0, height: 0.6},
          {id: 'ghost_a', shape: 'arch', x: 0, y: 0.2, width: 1.0, height: 0.6},
          {id: 'elev_door', anchor: 'end', x: 0.5, y: 2.0, width: 0.8}, // P2: elevated flat step door default height (clamped to step)
        ],
      }],
    });
    const stP11 = auditGeometry(p8bDisjointStep, 'P8b P1-1 disjoint vertical-step wall skips spanning openings', {expectWatertight: true});
    assert(
      !p8bDisjointStep.userData.openings.ghost_c &&
        !p8bDisjointStep.userData.openings.ghost_r &&
        !p8bDisjointStep.userData.openings.ghost_a &&
        (p8bDisjointStep.userData.warnings?.filter((w: string) => w.includes('exceeds elevation profile')).length ?? 0) >= 3 &&
        stP11.unmatchedHalfEdges === 0 && stP11.duplicateHalfEdges === 0 && stP11.flippedNormalTris === 0,
      'P8b P1-1 skips circle/rect/arch spanning disjoint step with warnings (zero ghost openings)',
    );

    // P1-2: Doors, flush openings, arch, wrapCorner on sloped baseYProfile/topYProfile, gable apex & V-valley -> zero non-manifold pinch edges (dupDir===0).
    const p8bSlopePinch = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2, baseboardHeight: 0.12, corniceHeight: 0.12,
      walls: [
        {
          id: 'sl_base', start: [0, 0], end: [5, 0],
          baseYProfile: [[0, 0], [1, -1.5]], topYProfile: [[0, 2.8], [1, 3.8]],
          openings: [
            {id: 'sb_door', anchor: 'start', x: 0.0, allowFlushEdges: true, y: 0, width: 1.0, height: 2.8},
            {id: 'sb_arch', shape: 'arch', x: 0.5, y: -0.6, width: 0.9, height: 3.4, allowFlushEdges: true},
            {id: 'sb_wrap', wrapCorner: 'end', width: 1.0, y: 0.9, height: 2.65},
          ],
        },
        {
          id: 'sl_turn', start: [5, 0], end: [5, 4],
          baseYProfile: [[0, -1.5], [0.5, -0.4], [1, -1.5]], // inverted-V base ridge
          topYProfile: [[0, 3.8], [0.5, 2.6], [1, 3.8]],     // V-valley roof
          openings: [
            {id: 'st_wrap', wrapCorner: 'start', width: 1.0, y: 0.9, height: 2.65},
            {id: 'st_val', x: 0, y: -0.4, width: 1.0, height: 3.0, allowFlushEdges: true},
          ],
        },
        {
          id: 'sl_gable', start: [5, 4], end: [0, 4],
          baseY: -1.5,
          topYProfile: [[0, 3.8], [0.5, 4.6], [1, 3.0]],
          openings: [{id: 'sg_apex', x: 0, y: 0.0, width: 1.2, height: 5.8, allowFlushEdges: true}],
        },
      ],
    });
    const stP12 = auditGeometry(p8bSlopePinch, 'P8b P1-2 sloped base/top flush doors, arch, wrapCorner, V-valley & gable apex (zero pinches)', {expectWatertight: true});
    // Also verify P2 elevated door default height (2.1m when sill === loY on baseYProfile >= 1.0).
    const p8bElevDoor = new Arch.WallNetworkGeometry({
      walls: [{id: 'ed', start: [0, 0], end: [4, 0], baseYProfile: [[0, 1.0], [1, 1.0]], topYProfile: [[0, 4.0], [1, 4.0]], openings: [{id: 'd1', x: 0, y: 1.0, width: 0.9}]}],
    });
    auditGeometry(p8bElevDoor, 'P8b P2 elevated flat baseYProfile door default height', {expectWatertight: true});
    assert(
      stP12.unmatchedHalfEdges === 0 && stP12.duplicateHalfEdges === 0 && stP12.flippedNormalTris === 0 &&
        Math.abs(p8bElevDoor.userData.openings.d1.height - 2.1) < 1e-4,
      `P8b P1-2 zero pinches (bnd=${stP12.unmatchedHalfEdges}, dup=${stP12.duplicateHalfEdges}) & P2 elevated door h=${p8bElevDoor.userData.openings.d1.height}`,
    );

    // P1-3: 5e-5 portal sliver between stacked flush openings + 0.9 vs 0.900006 wrapCorner sill + 3-way 2.8/2.800008/2.800016 hub -> all bnd=0, dup=0!
    const p8bSliverHub = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 'sa', start: [0, 0], end: [3, 0], height: 2.8, openings: [{wrapCorner: 'end', width: 1.0, y: 0.4, height: 0.5}, {wrapCorner: 'end', width: 1.0, y: 0.90005, height: 0.8}]},
        {id: 'sb', start: [3, 0], end: [3, 3], height: 2.8, openings: [{wrapCorner: 'start', width: 1.0, y: 0.4, height: 0.5}, {wrapCorner: 'start', width: 1.0, y: 0.90005, height: 0.8}]},
      ],
    });
    const p8bSubTolWrap = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 'wa', start: [0, 0], end: [3, 0], height: 2.8, openings: [{wrapCorner: 'end', width: 1.0, y: 0.9, height: 1.2}]},
        {id: 'wb', start: [3, 0], end: [3, 3], height: 2.8, openings: [{wrapCorner: 'start', width: 1.0, y: 0.900006, height: 1.2}]},
      ],
    });
    const p8bThreeEps = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 't1', start: [0, 0], end: [3, 0], height: 2.8},
        {id: 't2', start: [3, 0], end: [6, 0], height: 2.800008},
        {id: 't3', start: [3, 0], end: [3, 3], height: 2.800016},
      ],
    });
    const stSl = auditGeometry(p8bSliverHub, 'P8b P1-3 5e-5m stacked wrapCorner sliver', {expectWatertight: true});
    const stSub = auditGeometry(p8bSubTolWrap, 'P8b P1-3 0.9 vs 0.900006 wrapCorner sill cap snap', {expectWatertight: true});
    const st3e = auditGeometry(p8bThreeEps, 'P8b P1-3 3-way 2.8/2.800008/2.800016 hub snap', {expectWatertight: true});
    assert(
      stSl.unmatchedHalfEdges === 0 && stSl.duplicateHalfEdges === 0 &&
        stSub.unmatchedHalfEdges === 0 && stSub.duplicateHalfEdges === 0 &&
        st3e.unmatchedHalfEdges === 0 && st3e.duplicateHalfEdges === 0,
      'P8b P1-3 exact snapped hub index bands yield bnd=0, dup=0 across sliver & sub-tolerance hubs',
    );

    // P1-4: Vertical profile step at cA + 5e-6 (below buildWallElev 1e-5 X merge tolerance) -> bnd=0, dup=0!
    const stepT = (0.1 + 5e-6) / 4.0;
    const p8bMicroStep = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 'ms_a', start: [0, 3], end: [0, 0], height: 2.8},
        {id: 'ms_b', start: [0, 0], end: [4, 0], topYProfile: [[0, 2.8], [stepT, 2.8], [stepT, 3.8], [1, 3.8]]},
      ],
    });
    const stP14 = auditGeometry(p8bMicroStep, 'P8b P1-4 vertical step at cA + 5e-6 filtered consistently', {expectWatertight: true});
    assert(stP14.unmatchedHalfEdges === 0 && stP14.duplicateHalfEdges === 0, 'P8b P1-4 micro boundary step stays watertight');

    // P1-5: Mixed-height & sloped-to-flat hub portal step face continues adjacent coplanar tall face UV u with 0.000 jump!
    const p8bStepUvT = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 'ta', start: [0, 0], end: [3, 0], height: 4.0},
        {id: 'tb', start: [3, 0], end: [6, 0], height: 4.0},
        {id: 'tc', start: [3, 0], end: [3, 3], height: 2.8},
      ],
    });
    const p8bStepUvL1 = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 'la', start: [0, 0], end: [4, 0], height: 4.0},
        {id: 'lb', start: [4, 0], end: [4, 4], height: 2.8},
      ],
    });
    const p8bStepUvL2 = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 'la2', start: [0, 0], end: [4, 0], height: 2.8},
        {id: 'lb2', start: [4, 0], end: [4, 4], height: 4.0},
      ],
    });
    const p8bStepUvBase = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 'ba', start: [0, 0], end: [4, 0], baseY: 0, height: 2.8},
        {id: 'bb', start: [4, 0], end: [4, 4], baseY: -1.0, height: 3.8},
      ],
    });
    const p8bStepUvSlope = new Arch.WallNetworkGeometry({
      defaultThickness: 0.2,
      walls: [
        {id: 'sla', start: [0, 0], end: [4, 0], topYProfile: [[0, 2.8], [1, 3.8]]},
        {id: 'slb', start: [4, 0], end: [4, 4], height: 2.8},
      ],
    });
    const tWallU = uvAt(p8bStepUvT, 2.9, 3.0, 0.1, 0, 1, (cx) => cx < 2.9) ?? uvAt(p8bStepUvT, 2.9, 4.0, 0.1, 0, 1, (cx) => cx < 2.9);
    const tStepU = uvAt(p8bStepUvT, 2.9, 4.0, 0.1, 0, 1, (cx) => cx > 2.9 && cx < 3.1);
    const l1WallU = uvAt(p8bStepUvL1, 3.9, 4.0, 0.1, 0, 1, (cx) => cx < 3.9);
    const l1StepU = uvAt(p8bStepUvL1, 3.9, 4.0, 0.1, 0, 1, (cx) => cx > 3.9);
    const l2WallU = uvAt(p8bStepUvL2, 3.9, 4.0, 0.1, -1, 0, (_cx, cz) => cz > 0.1);
    const l2StepU = uvAt(p8bStepUvL2, 3.9, 4.0, 0.1, -1, 0, (_cx, cz) => cz < 0.1);
    const bsWallU = uvAt(p8bStepUvBase, 3.9, -1.0, 0.1, -1, 0, (_cx, cz) => cz > 0.1);
    const bsStepU = uvAt(p8bStepUvBase, 3.9, -1.0, 0.1, -1, 0, (_cx, cz) => cz < 0.1);
    const slTopY = 2.8 + 3.9 / 4.0;
    const slWallU = uvAt(p8bStepUvSlope, 3.9, slTopY, 0.1, 0, 1, (cx) => cx < 3.9);
    const slStepU = uvAt(p8bStepUvSlope, 3.9, slTopY, 0.1, 0, 1, (cx) => cx > 3.9);
    assert(
      tWallU !== null && tStepU !== null && Math.abs(tWallU[0] - tStepU[0]) < 1e-4 && Math.abs(tStepU[0] - 2.9) < 1e-4 &&
        l1WallU !== null && l1StepU !== null && Math.abs(l1WallU[0] - l1StepU[0]) < 1e-4 && Math.abs(l1StepU[0] - 3.9) < 1e-4 &&
        l2WallU !== null && l2StepU !== null && Math.abs(l2WallU[0] - l2StepU[0]) < 1e-4 && Math.abs(l2StepU[0] - 3.9) < 1e-4 &&
        bsWallU !== null && bsStepU !== null && Math.abs(bsWallU[0] - bsStepU[0]) < 1e-4 && Math.abs(bsStepU[0] - 3.9) < 1e-4 &&
        slWallU !== null && slStepU !== null && Math.abs(slWallU[0] - slStepU[0]) < 1e-4 && Math.abs(slStepU[0] - 3.9) < 1e-4,
      `P8b P1-5 hub portal step faces continue coplanar tall-face UVs (T=${tWallU?.[0].toFixed(3)}/${tStepU?.[0].toFixed(3)}, L1=${l1WallU?.[0].toFixed(3)}/${l1StepU?.[0].toFixed(3)}, L2=${l2WallU?.[0].toFixed(3)}/${l2StepU?.[0].toFixed(3)}, B=${bsWallU?.[0].toFixed(3)}/${bsStepU?.[0].toFixed(3)}, SL=${slWallU?.[0].toFixed(3)}/${slStepU?.[0].toFixed(3)})`,
    );

    // P1-6: Opening id:'corner_1' must NOT overwrite hub corner_1_sill / corner_1_center frame!
    // Plus P2: standalone WallGeometry wrapCorner warns via TL211, near-collinear (~0.3 deg) warns, T-split overflowing wrapCorner stays pinned to first sub-seg.
    const p8bCornerIdClash = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'a', start: [0, 4], end: [4, 4], openings: [{id: 'corner_1', wrapCorner: 'end', width: 1.2, y: 0.9, height: 1.2}]},
        {id: 'b', start: [4, 4], end: [4, 0], openings: [{id: 'leg_b', wrapCorner: 'start', width: 1.2, y: 0.9, height: 1.2}]},
      ],
    });
    const p8bStandaloneWc = new Arch.WallGeometry({length: 4, height: 2.8, openings: [{wrapCorner: 'start', width: 1.0, y: 0.9, height: 1.2}]});
    const p8bNearCol = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'nc1', start: [0, 0], end: [3, 0], openings: [{wrapCorner: 'end', width: 1.0, y: 0.9, height: 1.2}]},
        {id: 'nc2', start: [3, 0], end: [6, 0.015], openings: [{wrapCorner: 'start', width: 1.0, y: 0.9, height: 1.2}]}, // cross ~ 0.005 <= 0.01
      ],
    });
    auditGeometry(p8bNearCol, 'P8b P2 near-collinear 0.3-deg wrapCorner fallback', {expectWatertight: true});
    const p8bSplitOverflow = new Arch.WallNetworkGeometry({
      defaultHeight: 2.8, defaultThickness: 0.2,
      walls: [
        {id: 'so_l', start: [0, 3], end: [0, 0], openings: [{wrapCorner: 'end', width: 1.0, y: 0.9, height: 1.2}]},
        {id: 'so_m', start: [0, 0], end: [6, 0], openings: [{id: 'so_w', wrapCorner: 'start', width: 3.0, y: 0.9, height: 1.2}]},
        {id: 'so_t', start: [1.5, 0], end: [1.5, 3]},
      ],
    });
    auditGeometry(p8bSplitOverflow, 'P8b P2 T-split overflowing wrapCorner pinned to first sub-seg', {expectWatertight: true});
    assert(
      Math.abs(p8bCornerIdClash.userData.frames.corner_1_sill.position[0] - 4.0) < 1e-4 &&
        Math.abs(p8bCornerIdClash.userData.frames.corner_1_sill.position[2] - 4.0) < 1e-4 &&
        Boolean(p8bCornerIdClash.userData.openings.corner_1_1) &&
        Math.abs(p8bCornerIdClash.userData.frames.corner_1_1_sill.position[0] - 3.3) < 1e-4 &&
        diagCodes(p8bStandaloneWc).includes('TL211:WallOpening.wrapCorner') &&
        (p8bNearCol.userData.warnings?.some((w: string) => w.includes('collinear')) ?? false) &&
        p8bSplitOverflow.userData.openings.so_w?.wrapCorner === 'start' &&
        trisTouchingZone(p8bSplitOverflow, -0.11, 0.11, 0.901, 2.099, -0.11, 0.11) === 0,
      'P8b P1-6 reserves corner_N in usedK; P2 handles standalone WallGeometry TL211, near-collinear, and T-split overflow wrapCorner',
    );
  }
}

console.log(
  `\n🏆 kit-architecture Audit Results: ${passed} Passed, ${failed} Failed.`,
);
if (failed > 0) {
  process.exit(1);
}
