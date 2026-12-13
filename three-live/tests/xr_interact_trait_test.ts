/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Regression test: `userData.xr.interact` (set by kit door, window, drawer,
// and elevator rigs and read by `three-live-walkthrough`) is a canonical XR
// trait, so the schema validator must not report it as an unknown key (TL201).

import * as assert from 'assert';

import {architectureKitPlugin} from '../src/kit-architecture';
import {interiorKitPlugin} from '../src/kit-interior';
import {getSharedRegistry, registerPlugin} from '../src/plugin';
import {findInteractiveTarget} from '../src/plugins/walkthrough';
import {THREE} from '../src/three-author';
import {getLastConversionDiagnostics} from '../src/three-convert';
import {
  flattenXRTraitsForUsd,
  INTERACT_KINDS,
  normalizeXRTraits,
  parseInteract,
  validateXRTraits,
} from '../src/xr-trait-schema';

for (const p of [architectureKitPlugin, interiorKitPlugin]) {
  // tslint:disable-next-line:no-any
  registerPlugin(p as any);
}
// Mirror the compiler bundle (ENABLE_SERVER_EXTRACT), which registers the full
// schema validator so `toGLB()` surfaces warning-level TL201 diagnostics.
// tslint:disable-next-line:no-any
(getSharedRegistry() as any).validateXRTraits = validateXRTraits;

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}\n`, err);
  }
}

// tslint:disable-next-line:no-any
function glbJson(glb: any): any {
  const buf = glb instanceof Uint8Array ? glb : new Uint8Array(glb);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const len = view.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + len)));
}

test('kit door/window/drawer/elevator rigs emit no TL201 for xr.interact', () => {
  // tslint:disable-next-line:no-any
  const T = THREE as any;
  const scene = new T.Scene();
  scene.add(T.Architecture.createDoorGroup({name: 'SwingDoor'}));
  const pocket = T.Architecture.createDoorGroup({
    name: 'PocketDoor',
    operation: 'pocket',
  });
  pocket.position.set(2, 0, 0);
  scene.add(pocket);
  const win = T.Architecture.createWindowGroup({
    name: 'Win',
    style: 'double-hung',
  });
  win.position.set(4, 1, 0);
  scene.add(win);
  const cab = T.Interior.createCabinetGroup({name: 'Cab', drawers: 2, doors: 1});
  cab.position.set(0, 0, 3);
  scene.add(cab);
  const elev = T.Architecture.createElevatorGroup({
    name: 'Elev',
    floors: [0, 3],
  });
  elev.position.set(6, 0, 3);
  scene.add(elev);

  const glb = scene.toGLB();
  const diags = getLastConversionDiagnostics();
  const bad = diags.filter(
    (d) => d.code === 'TL201' && /interact/.test(d.message),
  );
  assert.deepStrictEqual(
    bad.map((d) => d.message),
    [],
    'kit rigs must not emit TL201 for xr.interact',
  );

  // The exported GLB keeps `extras.xr.interact` for the walkthrough.
  const json = glbJson(glb);
  const kinds = new Set<string>();
  for (const n of json.nodes ?? []) {
    const k = n.extras?.xr?.interact;
    if (typeof k === 'string') kinds.add(k);
  }
  for (const k of INTERACT_KINDS) {
    assert.ok(kinds.has(k), `expected a node with extras.xr.interact='${k}'`);
  }
});

test('validateXRTraits accepts every canonical interact kind (case-insensitive)', () => {
  for (const k of INTERACT_KINDS) {
    assert.deepStrictEqual(validateXRTraits({interact: k}, 'N'), []);
    assert.deepStrictEqual(
      validateXRTraits({interact: k.toUpperCase()}, 'N'),
      [],
    );
  }
});

test('validateXRTraits warns on unknown interact values with a suggestion', () => {
  const typo = validateXRTraits({interact: 'dor'}, 'N');
  assert.strictEqual(typo.length, 1);
  assert.strictEqual(typo[0].code, 'TL201');
  assert.strictEqual(typo[0].severity, 'warning');
  assert.ok(typo[0].message.includes("did you mean 'door'"), typo[0].message);
  assert.ok(typo[0].message.includes('generic interactive'), typo[0].message);

  const gate = validateXRTraits({interact: 'gate'}, 'N');
  assert.strictEqual(gate.length, 1);
  assert.ok(!gate[0].message.includes('did you mean'), gate[0].message);
  assert.ok(gate[0].hint?.includes("'elevator'"));

  const bool = validateXRTraits({interact: true}, 'N');
  assert.strictEqual(bool.length, 1);
  assert.strictEqual(bool[0].code, 'TL201');

  const off = validateXRTraits({interact: false}, 'N');
  assert.ok(off[0].message.includes('non-interactive'), off[0].message);
});

test('interact normalizes and flattens like the walkthrough reads it', () => {
  assert.strictEqual(parseInteract(' Window '), 'window');
  assert.strictEqual(parseInteract('gate'), null);
  assert.strictEqual(parseInteract(1), null);
  const n = normalizeXRTraits({interact: 'Drawer'});
  assert.strictEqual(n?.interact, 'drawer');
  assert.strictEqual(normalizeXRTraits({interact: 'gate'}), null);
  assert.strictEqual(flattenXRTraitsForUsd(n!)['interact'], 'drawer');
});

test('walkthrough classifies every canonical interact kind identically', () => {
  for (const k of INTERACT_KINDS) {
    // Padded / upper-case values classify like the validator accepts them.
    for (const raw of [k, ` ${k.toUpperCase()} `]) {
      const gltf = {nodes: [{name: 'Rig', extras: {xr: {interact: raw}}}]};
      const hit = {
        distance: 1,
        point: [0, 0, 0] as [number, number, number],
        normal: [0, 0, 1] as [number, number, number],
        meshName: 'Rig',
        meshIndex: 0,
        nodeIndex: 0,
        walkable: false,
      };
      const target = findInteractiveTarget(hit, gltf);
      assert.strictEqual(target?.kind, k);
    }
  }
});

console.log(`xr_interact_trait_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
