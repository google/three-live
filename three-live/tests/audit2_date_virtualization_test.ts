/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Audit-2 ANIM-15: `new Date()` / `Date()` read the virtual sim
 * clock (like `Date.now()`) while baking `animate(t)` in the compiler bundle.
 */

import * as ThreeEngine from '../src/compiler-bundle';
import {parseGLB} from '../src/glb-utils';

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

const CLOCK_SCRIPT = `
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  box.name = 'Clock';
  scene.add(box);
  if (typeof Date() !== 'string' || new Date(0).getTime() !== 0 || !(new Date() instanceof Date)) {
    throw new Error('Date wrapper broke Date semantics');
  }
  if (new Date().constructor !== Date) {
    throw new Error('new Date().constructor is not the (virtual) Date');
  }
  const t0 = new Date().getTime();
  scene.userData.animationDuration = 2.0;
  scene.userData.animationFps = 4;
  scene.userData.animate = () => {
    box.position.x = (new Date().getTime() - t0) / 1000;
    // Review ANIM-R-4: the host constructor's now() must also be virtual.
    box.position.y = (new Date().constructor.now() - t0) / 1000;
    box.position.z = (Object.getPrototypeOf(new Date()).constructor.now() - t0) / 1000;
  };
`;

{
  const parsed = parseGLB(ThreeEngine.compileToGLB(CLOCK_SCRIPT));
  const gltf = parsed!.gltf as any;
  const bin = parsed!.bin as any;
  const anim = gltf.animations?.[0];
  const ch = anim?.channels?.find((c: any) => c.target?.path === 'translation');
  assert(Boolean(ch), 'new Date()-driven animate() bakes a translation track');
  if (ch) {
    const samp = anim.samplers[ch.sampler];
    const acc = gltf.accessors[samp.output];
    const bv = gltf.bufferViews[acc.bufferView];
    const u8 = bin instanceof Uint8Array ? bin : new Uint8Array(bin);
    const dv = new DataView(u8.buffer, u8.byteOffset + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0));
    const x0 = dv.getFloat32(0, true);
    const xN = dv.getFloat32((acc.count - 1) * 12, true);
    assert(Math.abs(xN - x0 - 2) < 0.01, `x advances with virtual time over 2s (dx=${(xN - x0).toFixed(3)})`);
    const y0 = dv.getFloat32(4, true);
    const yN = dv.getFloat32((acc.count - 1) * 12 + 4, true);
    assert(Math.abs(yN - y0 - 2) < 0.01, `new Date().constructor.now() is virtual (dy=${(yN - y0).toFixed(3)})`);
    const z0 = dv.getFloat32(8, true);
    const zN = dv.getFloat32((acc.count - 1) * 12 + 8, true);
    assert(Math.abs(zN - z0 - 2) < 0.01, `prototype constructor now() is virtual (dz=${(zN - z0).toFixed(3)})`);
  }
  assert(typeof Date() === 'string' && new Date(5).getTime() === 5, 'Host Date semantics preserved outside baking');
}

console.log(`Audit-2 Date virtualization tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
