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
 * @fileoverview Regression tests for PR A (P0.1 — Cutaway / Glass /
 * `extras.shadow.cast: false` shadow preservation) in ThreeJsView and
 * ThreeLiveSandbox (`hydrateGLBToThree`).
 */

import * as assert from 'assert';
import * as RawThree from 'three';

import {parseGLB, packGLBDataToArrayBuffer} from '../src/glb-utils';
import {THREE} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';
import {hydrateGLBDataToThree} from '../src/three-hydrate';
import {ThreeJsView} from '../src/three-js-view';

let passed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

function makeMockCanvas(): HTMLCanvasElement {
  return {
    width: 640,
    height: 480,
    style: {cssText: '', touchAction: ''},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 480}),
    addEventListener: () => {},
    removeEventListener: () => {},
    getContext: () => null,
  } as unknown as HTMLCanvasElement;
}

function makeMockHost(): HTMLElement {
  return {
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute: () => {},
    removeAttribute: () => {},
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({width: 640, height: 480}),
    appendChild: () => {},
    prepend: () => {},
  } as unknown as HTMLElement;
}

/** Builds a minimal valid GLB with custom glTF node/material definitions. */
function buildCustomGlb(
  // tslint:disable-next-line:no-any
  nodes: any[],
  // tslint:disable-next-line:no-any
  materials: any[],
): Uint8Array {
  const positions = new Float32Array([
    -0.5, -0.5, 0,
     0.5, -0.5, 0,
     0.0,  0.5, 0,
  ]);
  const bin = new Uint8Array(positions.buffer.slice(0));
  const gltf = {
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: nodes.map((n, i) => (n._isChild ? -1 : i)).filter((i) => i >= 0)}],
    nodes: nodes.map(({_isChild, ...rest}) => rest),
    meshes: [
      ...materials.map((_, mIdx) => ({
        name: `Mesh_${mIdx}`,
        primitives: [{attributes: {POSITION: 0}, material: mIdx}],
      })),
    ],
    materials,
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [-0.5, -0.5, 0],
        max: [0.5, 0.5, 0],
      },
    ],
    bufferViews: [{buffer: 0, byteOffset: 0, byteLength: bin.byteLength}],
    buffers: [{byteLength: bin.byteLength}],
  };
  return new Uint8Array(packGLBDataToArrayBuffer({gltf, bin}));
}

function findMeshByName(view: ThreeJsView, name: string): RawThree.Mesh {
  // tslint:disable-next-line:no-any
  const entry = (view as any).meshes.find((m: any) => m.name === name);
  assert.ok(entry?.object3d, `Expected mesh "${name}" in ThreeJsView`);
  return entry.object3d as RawThree.Mesh;
}

async function run(): Promise<void> {
  console.log('Running P0.1 cutaway / glass / extras.shadow.cast shadow preservation tests...');

  await test('Transparent, low-opacity, and transmissive glass stay castShadow=false across cutaway frames and shadowMaps toggles', async () => {
    const glb = buildCustomGlb(
      [
        {name: 'OpaqueWall', mesh: 0},
        {name: 'BlendGlass', mesh: 1},
        {name: 'LowOpacityGlass', mesh: 2},
        {name: 'TransmissiveGlass', mesh: 3},
      ],
      [
        {name: 'OpaqueMat', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.8, 0.8, 1]}},
        {
          name: 'BlendMat',
          alphaMode: 'BLEND',
          pbrMetallicRoughness: {baseColorFactor: [0.7, 0.85, 0.95, 0.35]},
        },
        {
          name: 'LowAlphaMat',
          alphaMode: 'OPAQUE',
          pbrMetallicRoughness: {baseColorFactor: [0.7, 0.85, 0.95, 0.4]},
        },
        {
          name: 'TxMat',
          pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1]},
          extensions: {KHR_materials_transmission: {transmissionFactor: 0.9}},
        },
      ],
    );

    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false});
    view.setShadow(0.8);
    view.shadowMaps = 'pcf';
    assert.strictEqual(view.cutawayEnabled, true, 'cutawayEnabled defaults to true');

    await view.loadGLBData(parseGLB(glb));

    const opaqueWall = findMeshByName(view, 'OpaqueWall');
    const blendGlass = findMeshByName(view, 'BlendGlass');
    const lowOpacityGlass = findMeshByName(view, 'LowOpacityGlass');
    const txGlass = findMeshByName(view, 'TransmissiveGlass');

    // LowOpacityGlass has glTF alphaMode: 'OPAQUE' + baseColorFactor[3] = 0.4, so
    // GLTFLoader leaves transparent=false with opacity=0.4 — verify it is still non-casting.
    const lowMat = lowOpacityGlass.material as RawThree.MeshStandardMaterial;
    assert.strictEqual(lowMat.transparent, false, 'LowOpacityGlass tests opacity<0.99 without transparent=true');
    assert.ok(lowMat.opacity < 0.99, 'LowOpacityGlass opacity < 0.99');

    assert.strictEqual(opaqueWall.castShadow, true, 'OpaqueWall casts shadows');
    assert.strictEqual(blendGlass.castShadow, false, 'BlendGlass starts castShadow=false');
    assert.strictEqual(lowOpacityGlass.castShadow, false, 'LowOpacityGlass (opacity<0.99) is castShadow=false');
    assert.strictEqual(txGlass.castShadow, false, 'TransmissiveGlass (transmission>0) is castShadow=false');

    // Render multiple frames with cutawayEnabled = true: glass must NEVER be re-enabled
    // and steady-state non-cutaway frames must not falsely invalidate shadow maps!
    let invalidations = 0;
    // tslint:disable-next-line:no-any
    const origInv = (view as any).invalidateShadowMap.bind(view);
    // tslint:disable-next-line:no-any
    (view as any).invalidateShadowMap = () => {
      invalidations++;
      origInv();
    };
    view.render();
    invalidations = 0;
    view.render();
    view.render();

    assert.strictEqual(opaqueWall.castShadow, true, 'OpaqueWall stays castShadow=true after cutaway frames');
    assert.strictEqual(blendGlass.castShadow, false, 'BlendGlass stays castShadow=false after cutaway frames');
    assert.strictEqual(lowOpacityGlass.castShadow, false, 'LowOpacityGlass stays castShadow=false after cutaway frames');
    assert.strictEqual(txGlass.castShadow, false, 'TransmissiveGlass stays castShadow=false after cutaway frames');
    assert.strictEqual(invalidations, 0, 'Steady-state non-cutaway frames must not spuriously invalidate shadow map');

    // Toggle shadowMaps off -> pcf -> pcss -> off -> pcf
    view.shadowMaps = 'off';
    assert.strictEqual(opaqueWall.castShadow, false);
    assert.strictEqual(blendGlass.castShadow, false);
    view.shadowMaps = 'pcf';
    view.render();
    assert.strictEqual(opaqueWall.castShadow, true, 'OpaqueWall restores castShadow=true on pcf');
    assert.strictEqual(blendGlass.castShadow, false, 'BlendGlass stays castShadow=false after off->pcf');
    assert.strictEqual(lowOpacityGlass.castShadow, false, 'LowOpacityGlass stays castShadow=false after off->pcf');
    assert.strictEqual(txGlass.castShadow, false, 'TransmissiveGlass stays castShadow=false after off->pcf');

    view.destroy?.();
  });

  await test('extras.shadow.cast=false, extras.castShadow=false, extras.xr variants, and ancestor inheritance with child cast=true override', async () => {
    const glb = buildCustomGlb(
      [
        {name: 'NoCastShadowObj', mesh: 0, extras: {shadow: {cast: false, receive: true}}},
        {name: 'NoCastFlat', mesh: 0, extras: {castShadow: false}},
        {name: 'NoCastXrObj', mesh: 0, extras: {xr: {shadow: {cast: false}}}},
        {name: 'NoCastXrFlat', mesh: 0, extras: {xr: {castShadow: false}}},
        {name: 'ExplicitTrue', mesh: 0, extras: {shadow: {cast: true}}},
        {
          name: 'NoShadowParent',
          children: [6, 7],
          extras: {shadow: {cast: false}},
        },
        {name: 'InheritedFalseChild', mesh: 0, _isChild: true},
        {name: 'OverrideTrueChild', mesh: 0, extras: {shadow: {cast: true}}, _isChild: true},
      ],
      [{name: 'OpaqueMat', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.8, 0.8, 1]}}],
    );

    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false});
    view.setShadow(0.8);
    view.shadowMaps = 'pcf';
    await view.loadGLBData(parseGLB(glb));
    view.render();

    assert.strictEqual(findMeshByName(view, 'NoCastShadowObj').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'NoCastFlat').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'NoCastXrObj').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'NoCastXrFlat').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'ExplicitTrue').castShadow, true);
    assert.strictEqual(findMeshByName(view, 'InheritedFalseChild').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'OverrideTrueChild').castShadow, true);

    // Toggle shadowMaps off -> pcf and re-render with cutawayEnabled = true
    view.shadowMaps = 'off';
    view.shadowMaps = 'pcf';
    view.render();

    assert.strictEqual(findMeshByName(view, 'NoCastShadowObj').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'NoCastFlat').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'NoCastXrObj').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'NoCastXrFlat').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'ExplicitTrue').castShadow, true);
    assert.strictEqual(findMeshByName(view, 'InheritedFalseChild').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'OverrideTrueChild').castShadow, true);

    view.destroy?.();
  });

  await test('Cutaway mesh suppresses shadow when cut away and restores base castShadow (never enabling glass or extras.shadow.cast=false)', async () => {
    const glb = buildCustomGlb(
      [
        {
          name: 'OpaqueCutRoof',
          mesh: 0,
          translation: [0, 2, 0],
          extras: {xr: {cutaway: {normal: [0, 1, 0], castShadow: false}}},
        },
        {
          name: 'GlassCutRoof',
          mesh: 1,
          translation: [0, 2, 0],
          extras: {xr: {cutaway: {normal: [0, 1, 0], castShadow: false}}},
        },
        {
          name: 'NoShadowCutRoof',
          mesh: 0,
          translation: [0, 2, 0],
          extras: {
            shadow: {cast: false},
            xr: {cutaway: {normal: [0, 1, 0], castShadow: false}},
          },
        },
        {
          name: 'GlassCutKeepShadow',
          mesh: 1,
          translation: [0, 2, 0],
          extras: {xr: {cutaway: {normal: [0, 1, 0]}}},
        },
      ],
      [
        {name: 'OpaqueMat', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.8, 0.8, 1]}},
        {
          name: 'GlassMat',
          alphaMode: 'BLEND',
          pbrMetallicRoughness: {baseColorFactor: [0.7, 0.9, 1.0, 0.3]},
        },
      ],
    );

    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false});
    view.setShadow(0.8);
    view.shadowMaps = 'pcf';
    await view.loadGLBData(parseGLB(glb));

    const opaqueCut = findMeshByName(view, 'OpaqueCutRoof');
    const glassCut = findMeshByName(view, 'GlassCutRoof');
    const noShadowCut = findMeshByName(view, 'NoShadowCutRoof');
    const glassCutKeep = findMeshByName(view, 'GlassCutKeepShadow');

    // Helper to invoke syncMeshesToThree with an explicit world eye position
    const syncAtEye = (eye: [number, number, number]) => {
      // tslint:disable-next-line:no-any
      (view as any).syncMeshesToThree(eye, false);
    };

    // Eye above roof (y = 8 > 2): all 4 cutaway roofs are cut away
    syncAtEye([0, 8, 5]);
    assert.strictEqual(opaqueCut.visible, false, 'OpaqueCutRoof hidden from above');
    assert.strictEqual(opaqueCut.castShadow, false, 'OpaqueCutRoof shadow suppressed while cut away');
    assert.strictEqual(glassCut.visible, false);
    assert.strictEqual(glassCut.castShadow, false);
    assert.strictEqual(noShadowCut.visible, false);
    assert.strictEqual(noShadowCut.castShadow, false);
    assert.strictEqual(glassCutKeep.visible, false);
    assert.strictEqual(glassCutKeep.castShadow, false, 'Glass cutaway with castShadow=true stays false');

    // Toggling shadowMaps while cut away must NOT re-enable suppressed cutaway roof shadow
    view.shadowMaps = 'off';
    view.shadowMaps = 'pcf';
    assert.strictEqual(opaqueCut.castShadow, false, 'Suppressed cutaway roof stays castShadow=false across shadowMaps toggle');
    assert.strictEqual(glassCut.castShadow, false);
    assert.strictEqual(noShadowCut.castShadow, false);

    // Eye below roof (y = 0 < 2): un-cut-away restores ONLY OpaqueCutRoof
    syncAtEye([0, 0, 5]);
    assert.strictEqual(opaqueCut.visible, true, 'OpaqueCutRoof visible from below');
    assert.strictEqual(opaqueCut.castShadow, true, 'OpaqueCutRoof restores castShadow=true when un-cut-away');
    assert.strictEqual(glassCut.visible, true);
    assert.strictEqual(glassCut.castShadow, false, 'GlassCutRoof stays castShadow=false when un-cut-away');
    assert.strictEqual(noShadowCut.visible, true);
    assert.strictEqual(noShadowCut.castShadow, false, 'NoShadowCutRoof stays castShadow=false when un-cut-away');
    assert.strictEqual(glassCutKeep.visible, true);
    assert.strictEqual(glassCutKeep.castShadow, false);

    // Cut away again, then disable cutawayEnabled -> must restore OpaqueCutRoof only
    syncAtEye([0, 8, 5]);
    assert.strictEqual(opaqueCut.castShadow, false);
    view.cutawayEnabled = false;
    syncAtEye([0, 8, 5]);
    assert.strictEqual(opaqueCut.visible, true);
    assert.strictEqual(opaqueCut.castShadow, true, 'cutawayEnabled=false restores OpaqueCutRoof castShadow=true');
    assert.strictEqual(glassCut.castShadow, false, 'cutawayEnabled=false keeps GlassCutRoof castShadow=false');
    assert.strictEqual(noShadowCut.castShadow, false, 'cutawayEnabled=false keeps NoShadowCutRoof castShadow=false');

    view.destroy?.();
  });

  await test('Extra models respect background, glass, and extras.shadow.cast=false across loadExtraModels, updateModelTransforms, and shadowMaps toggles', async () => {
    const baseGlb = buildCustomGlb(
      [{name: 'BaseBox', mesh: 0}],
      [{name: 'Opaque', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.8, 0.8, 1]}}],
    );
    const extraGlb = buildCustomGlb(
      [
        {name: 'ExtraOpaque', mesh: 0},
        {name: 'ExtraNoCast', mesh: 0, extras: {shadow: {cast: false}}},
        {name: 'ExtraGlass', mesh: 1},
      ],
      [
        {name: 'Opaque', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.8, 0.8, 1]}},
        {name: 'Glass', alphaMode: 'BLEND', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.9, 1, 0.3]}},
      ],
    );

    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false});
    view.setShadow(0.8);
    view.shadowMaps = 'pcf';
    await view.loadGLBData(parseGLB(baseGlb));
    await view.loadExtraModels([{url: 'extra.glb', glb: parseGLB(extraGlb), background: true}]);

    // tslint:disable-next-line:no-any
    const findObj = (name: string) => (view as any).meshObjects.find((m: any) => m.name === name) as RawThree.Mesh;
    assert.strictEqual(findObj('ExtraOpaque').castShadow, false, 'Background extra model does not cast shadows');
    assert.strictEqual(findObj('ExtraNoCast').castShadow, false);
    assert.strictEqual(findObj('ExtraGlass').castShadow, false);

    // Toggle shadowMaps off -> pcf: background model must STAY castShadow=false!
    view.shadowMaps = 'off';
    view.shadowMaps = 'pcf';
    assert.strictEqual(findObj('ExtraOpaque').castShadow, false, 'Background extra model stays castShadow=false after shadowMaps toggle');

    // Flip background -> false: only ExtraOpaque should cast shadows
    view.updateModelTransforms(1, undefined, undefined, undefined, false);
    assert.strictEqual(findObj('ExtraOpaque').castShadow, true, 'Non-background opaque extra model casts shadows');
    assert.strictEqual(findObj('ExtraNoCast').castShadow, false, 'ExtraNoCast stays castShadow=false when background=false');
    assert.strictEqual(findObj('ExtraGlass').castShadow, false, 'ExtraGlass stays castShadow=false when background=false');

    view.destroy?.();
  });

  await test('Author sceneToGLB + ThreeJsView + hydrateGLBDataToThree parity for glass and castShadow=false', async () => {
    const sc = new THREE.Scene();
    const opaque = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0xcccccc}),
    );
    opaque.name = 'AuthoredOpaque';
    opaque.castShadow = true;
    opaque.receiveShadow = true;

    const noCast = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0x999999}),
    );
    noCast.name = 'AuthoredNoCast';
    noCast.castShadow = false;
    noCast.receiveShadow = true;

    const glass = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 0.05),
      new THREE.MeshStandardMaterial({color: 0x88ccff, transparent: true, opacity: 0.25}),
    );
    glass.name = 'AuthoredGlass';
    glass.castShadow = false;

    sc.add(opaque, noCast, glass);
    const glbBytes = sceneToGLB(sc);
    const parsed = parseGLB(glbBytes);

    // ThreeJsView check
    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false});
    view.setShadow(0.8);
    view.shadowMaps = 'pcf';
    await view.loadGLBData(parsed);
    view.render();
    assert.strictEqual(findMeshByName(view, 'AuthoredOpaque').castShadow, true);
    assert.strictEqual(findMeshByName(view, 'AuthoredNoCast').castShadow, false);
    assert.strictEqual(findMeshByName(view, 'AuthoredGlass').castShadow, false);
    view.destroy?.();

    // hydrateGLBDataToThree (sandbox) check
    const hydrated = hydrateGLBDataToThree(parsed, RawThree);
    const hOpaque = hydrated.nodesByName.get('AuthoredOpaque') as RawThree.Mesh;
    const hNoCast = hydrated.nodesByName.get('AuthoredNoCast') as RawThree.Mesh;
    const hGlass = hydrated.nodesByName.get('AuthoredGlass') as RawThree.Mesh;
    assert.strictEqual(hOpaque.castShadow, true, 'hydrateGLBDataToThree preserves castShadow=true on opaque mesh');
    assert.strictEqual(hNoCast.castShadow, false, 'hydrateGLBDataToThree preserves castShadow=false');
    assert.strictEqual(hNoCast.receiveShadow, true, 'hydrateGLBDataToThree preserves receiveShadow=true');
    assert.strictEqual(hGlass.castShadow, false, 'hydrateGLBDataToThree keeps glass castShadow=false');
    hydrated.dispose();
  });

  await test('P1-1 + P1-7: Explicit own cast:true on glass overrides glass default; parent cast:true enables opaque child but keeps unflagged glass child non-casting (ThreeJsView & hydrateGLBDataToThree)', async () => {
    const glb = buildCustomGlb(
      [
        {name: 'ExplicitGlass', mesh: 1, extras: {shadow: {cast: true}}},
        {
          name: 'CastTrueParent',
          children: [2, 3],
          extras: {shadow: {cast: true}},
        },
        {name: 'OpaqueUnderTrueParent', mesh: 0, _isChild: true},
        {name: 'GlassUnderTrueParent', mesh: 1, _isChild: true},
        {
          name: 'CastFalseParent',
          children: [5, 6],
          extras: {shadow: {cast: false}},
        },
        {name: 'OpaqueUnderFalseParent', mesh: 0, _isChild: true},
        {
          name: 'GlassOverrideUnderFalseParent',
          mesh: 1,
          extras: {shadow: {cast: true}, xr: {shadow: {receive: true}}},
          _isChild: true,
        },
        {name: 'XrReceiveFlat', mesh: 0, extras: {xr: {receiveShadow: true}}},
      ],
      [
        {name: 'OpaqueMat', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.8, 0.8, 1]}},
        {name: 'GlassMat', alphaMode: 'BLEND', pbrMetallicRoughness: {baseColorFactor: [0.7, 0.9, 1.0, 0.3]}},
      ],
    );

    const parsed = parseGLB(glb);
    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false});
    view.setShadow(0.8);
    view.shadowMaps = 'pcf';
    await view.loadGLBData(parsed);
    view.render();

    assert.strictEqual(findMeshByName(view, 'ExplicitGlass').castShadow, true, 'Web: own cast:true on glass casts shadows');
    assert.strictEqual(findMeshByName(view, 'OpaqueUnderTrueParent').castShadow, true, 'Web: opaque under cast:true parent casts shadows');
    assert.strictEqual(findMeshByName(view, 'GlassUnderTrueParent').castShadow, false, 'Web: unflagged glass under cast:true parent stays non-casting');
    assert.strictEqual(findMeshByName(view, 'OpaqueUnderFalseParent').castShadow, false, 'Web: opaque under cast:false parent stays non-casting');
    assert.strictEqual(findMeshByName(view, 'GlassOverrideUnderFalseParent').castShadow, true, 'Web: own cast:true on glass overrides cast:false parent');

    view.shadowMaps = 'off';
    view.shadowMaps = 'pcf';
    assert.strictEqual(findMeshByName(view, 'ExplicitGlass').castShadow, true);
    assert.strictEqual(findMeshByName(view, 'GlassUnderTrueParent').castShadow, false);
    view.destroy?.();

    const hydrated = hydrateGLBDataToThree(parsed, RawThree);
    assert.strictEqual((hydrated.nodesByName.get('ExplicitGlass') as RawThree.Mesh).castShadow, true, 'hydrate: own cast:true on glass');
    assert.strictEqual((hydrated.nodesByName.get('OpaqueUnderTrueParent') as RawThree.Mesh).castShadow, true, 'hydrate: parent cast:true -> opaque child true');
    assert.strictEqual((hydrated.nodesByName.get('GlassUnderTrueParent') as RawThree.Mesh).castShadow, false, 'hydrate: parent cast:true -> unflagged glass child false');
    assert.strictEqual((hydrated.nodesByName.get('OpaqueUnderFalseParent') as RawThree.Mesh).castShadow, false, 'hydrate: parent cast:false -> opaque child false');
    assert.strictEqual((hydrated.nodesByName.get('GlassOverrideUnderFalseParent') as RawThree.Mesh).castShadow, true, 'hydrate: own cast:true overrides parent cast:false');
    assert.strictEqual((hydrated.nodesByName.get('GlassOverrideUnderFalseParent') as RawThree.Mesh).receiveShadow, true, 'hydrate: extras.xr.shadow.receive preserved');
    assert.strictEqual((hydrated.nodesByName.get('XrReceiveFlat') as RawThree.Mesh).receiveShadow, true, 'hydrate: extras.xr.receiveShadow preserved');
    hydrated.dispose();
  });

  await test('P1-3: KHR_materials_variants selectVariant refreshes glass/opaque castShadow and respects explicit overrides', async () => {
    const positions = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.5, 0]);
    const bin = new Uint8Array(positions.buffer.slice(0));
    const gltf = {
      asset: {version: '2.0'},
      extensionsUsed: ['KHR_materials_variants'],
      extensions: {
        KHR_materials_variants: {
          variants: [{name: 'GlassLook'}, {name: 'SolidLook'}],
        },
      },
      scene: 0,
      scenes: [{nodes: [0, 1, 2]}],
      nodes: [
        {name: 'AutoPane', mesh: 0},
        {name: 'ExplicitTruePane', mesh: 0, extras: {shadow: {cast: true}}},
        {name: 'ExplicitFalsePane', mesh: 0, extras: {shadow: {cast: false}}},
      ],
      meshes: [
        {
          name: 'PaneMesh',
          primitives: [
            {
              attributes: {POSITION: 0},
              material: 0,
              extensions: {
                KHR_materials_variants: {
                  mappings: [
                    {material: 1, variants: [0]},
                    {material: 0, variants: [1]},
                  ],
                },
              },
            },
          ],
        },
      ],
      materials: [
        {name: 'SolidMat', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.8, 0.8, 1]}},
        {name: 'GlassMat', alphaMode: 'BLEND', pbrMetallicRoughness: {baseColorFactor: [0.7, 0.9, 1, 0.3]}},
      ],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: 'VEC3',
          min: [-0.5, -0.5, 0],
          max: [0.5, 0.5, 0],
        },
      ],
      bufferViews: [{buffer: 0, byteOffset: 0, byteLength: bin.byteLength}],
      buffers: [{byteLength: bin.byteLength}],
    };
    const glb = new Uint8Array(packGLBDataToArrayBuffer({gltf, bin}));

    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false});
    view.setShadow(0.8);
    view.shadowMaps = 'pcf';
    await view.loadGLBData(parseGLB(glb));

    const autoPane = findMeshByName(view, 'AutoPane');
    const truePane = findMeshByName(view, 'ExplicitTruePane');
    const falsePane = findMeshByName(view, 'ExplicitFalsePane');

    assert.strictEqual(autoPane.castShadow, true, 'AutoPane starts opaque -> castShadow=true');
    assert.strictEqual(truePane.castShadow, true);
    assert.strictEqual(falsePane.castShadow, false);

    let invCount = 0;
    // tslint:disable-next-line:no-any
    const origInv = (view as any).invalidateShadowMap.bind(view);
    // tslint:disable-next-line:no-any
    (view as any).invalidateShadowMap = () => {
      invCount++;
      origInv();
    };

    assert.strictEqual(view.selectVariant('GlassLook'), true);
    await view.whenVariantReady();
    // Flush microtask continuation after whenVariantReady()
    await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(autoPane.castShadow, false, 'AutoPane switched to glass variant -> castShadow=false');
    assert.strictEqual(truePane.castShadow, true, 'ExplicitTruePane keeps castShadow=true on glass variant');
    assert.strictEqual(falsePane.castShadow, false, 'ExplicitFalsePane keeps castShadow=false');
    assert.ok(invCount >= 1, 'selectVariant changing castShadow invalidates shadow map');

    assert.strictEqual(view.selectVariant('SolidLook'), true);
    await view.whenVariantReady();
    await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(autoPane.castShadow, true, 'AutoPane switched back to solid variant -> castShadow=true');
    assert.strictEqual(truePane.castShadow, true);
    assert.strictEqual(falsePane.castShadow, false, 'ExplicitFalsePane stays castShadow=false on solid variant');

    view.destroy?.();
  });

  await test('P1-6: Multi-primitive extra model honors node extras over mesh extras', async () => {
    const positions = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.5, 0]);
    const bin = new Uint8Array(positions.buffer.slice(0));
    const baseGlb = buildCustomGlb(
      [{name: 'Base', mesh: 0}],
      [{name: 'Opaque', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.8, 0.8, 1]}}],
    );
    const multiPrimGltf = {
      asset: {version: '2.0'},
      scene: 0,
      scenes: [{nodes: [0]}],
      nodes: [{name: 'MultiPrimNoCast', mesh: 0, extras: {shadow: {cast: false}}}],
      meshes: [
        {
          name: 'TwoPrimMesh',
          extras: {shadow: {cast: true}},
          primitives: [
            {attributes: {POSITION: 0}, material: 0},
            {attributes: {POSITION: 0}, material: 1},
          ],
        },
      ],
      materials: [
        {name: 'MatA', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.4, 0.4, 1]}},
        {name: 'MatB', pbrMetallicRoughness: {baseColorFactor: [0.4, 0.8, 0.4, 1]}},
      ],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: 'VEC3',
          min: [-0.5, -0.5, 0],
          max: [0.5, 0.5, 0],
        },
      ],
      bufferViews: [{buffer: 0, byteOffset: 0, byteLength: bin.byteLength}],
      buffers: [{byteLength: bin.byteLength}],
    };
    const multiGlb = new Uint8Array(packGLBDataToArrayBuffer({gltf: multiPrimGltf, bin}));

    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false});
    view.setShadow(0.8);
    view.shadowMaps = 'pcf';
    await view.loadGLBData(parseGLB(baseGlb));
    await view.loadExtraModels([{url: 'multi.glb', glb: parseGLB(multiGlb), background: false}]);

    // tslint:disable-next-line:no-any
    const extraMeshes = (view as any).meshObjects.filter((m: any) => m.userData.__tlModelIndex === 1) as RawThree.Mesh[];
    assert.strictEqual(extraMeshes.length, 2, 'Expected 2 primitive meshes for multi-primitive extra model');
    for (const pm of extraMeshes) {
      assert.strictEqual(pm.castShadow, false, 'Node extras.shadow.cast=false overrides mesh extras cast=true on multi-primitive extra model');
    }
    view.destroy?.();
  });

  console.log(`All ${passed} P0.1 cutaway / glass shadow preservation tests passed!`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
