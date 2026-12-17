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

import * as zlib from 'zlib';
import * as RealThree from 'three';
import {parseGLB} from '../src/glb-utils';
import {landscapeKitPlugin} from '../src/kit-landscape';
import {getSharedRegistry, registerPlugin} from '../src/plugin';
import {
  installProceduralExtension,
  proceduralPlugin,
} from '../src/plugins/procedural';
import {configureSecurityLimits} from '../src/security-limits';
import {
  BoxGeometry,
  Mesh,
  MeshStandardMaterial,
  Scene,
  THREE,
} from '../src/three-author';
import {sceneToGLB, sceneToUSDZ} from '../src/three-convert';
import {hydrateGLBDataToThree} from '../src/three-hydrate';
import {ThreeJsView} from '../src/three-js-view';

registerPlugin(proceduralPlugin);

let passed = 0;
let failed = 0;

function assert(cond: unknown, label: string): void {
  if (cond) {
    console.log(`   ✅ [PASS] ${label}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${label}`);
    failed++;
  }
}

function approx(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

/** Decodes a lossless stored/deflated RGBA8/RGB8/Gray8 PNG from a GLB bufferView into RGBA8 bytes. */
function decodePngToRgba(pngBytes: Uint8Array): {w: number; h: number; rgba: Uint8Array} {
  const buf = Buffer.from(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let pos = 8;
  let w = 0;
  let h = 0;
  let colorType = 6;
  const idatChunks: Buffer[] = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const typ = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (typ === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      colorType = data[9];
    } else if (typ === 'IDAT') {
      idatChunks.push(data);
    } else if (typ === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = w * bpp;
  const recon = new Uint8Array(h * stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (1 + stride)];
    const rOff = y * (1 + stride) + 1;
    const dOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[rOff + x];
      const a = x >= bpp ? recon[dOff + x - bpp] : 0;
      const b = y > 0 ? recon[dOff - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[dOff - stride + x - bpp] : 0;
      const p =
        ft === 0
          ? 0
          : ft === 1
            ? a
            : ft === 2
              ? b
              : ft === 3
                ? (a + b) >> 1
                : paeth(a, b, c);
      recon[dOff + x] = (v + p) & 255;
    }
  }
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (bpp === 4) {
      rgba[o] = recon[o];
      rgba[o + 1] = recon[o + 1];
      rgba[o + 2] = recon[o + 2];
      rgba[o + 3] = recon[o + 3];
    } else if (bpp === 3) {
      rgba[o] = recon[i * 3];
      rgba[o + 1] = recon[i * 3 + 1];
      rgba[o + 2] = recon[i * 3 + 2];
      rgba[o + 3] = 255;
    } else {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = recon[i];
      rgba[o + 3] = 255;
    }
  }
  return {w, h, rgba};
}

function glbTextureRgba(
  parsed: ReturnType<typeof parseGLB>,
  texInfo: {index?: number} | undefined,
): Uint8Array | null {
  if (!texInfo || typeof texInfo.index !== 'number') return null;
  const srcIdx = parsed.gltf.textures?.[texInfo.index]?.source;
  if (typeof srcIdx !== 'number') return null;
  const img = parsed.gltf.images?.[srcIdx];
  if (!img) return null;
  if (typeof img.bufferView === 'number') {
    const bv = parsed.gltf.bufferViews[img.bufferView];
    const bytes = new Uint8Array(parsed.bin, bv.byteOffset ?? 0, bv.byteLength);
    return decodePngToRgba(bytes).rgba;
  }
  if (typeof img.uri === 'string' && img.uri.startsWith('data:image/png;base64,')) {
    const bytes = Buffer.from(img.uri.slice('data:image/png;base64,'.length), 'base64');
    return decodePngToRgba(bytes).rgba;
  }
  return null;
}

function bytesEqual(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

async function main(): Promise<void> {
  console.log('\n🧪 P1a: Deferred Procedural Preset Hydration Tests\n');

  // 1. Worker self-containment & lean-viewer host registration (without threeNs)
  {
    const rebuilt = new Function(`return (${installProceduralExtension.toString()})`)();
    const leanReg: Record<string, unknown> = {};
    const ret = rebuilt(null, leanReg);
    assert(ret === null, 'installProceduralExtension(null, reg) returns null without author THREE');
    assert(
      typeof (leanReg.proceduralMaterialHost as {hydrateMaterials?: unknown})?.hydrateMaterials ===
        'function',
      'installProceduralExtension(null, reg) registers proceduralMaterialHost for lean viewer + plugin',
    );
    assert(
      leanReg.authorNamespace === undefined,
      'installProceduralExtension(null, reg) does not create dummy authorNamespace',
    );
  }

  // 2. 10-preset scene: defer emits 0 PNGs, canonical recipes, valid linear fallbacks, preserves extras.xr.material,
  //    and hydrates bit-identically (ΔE = 0) to embed!
  {
    // tslint:disable-next-line:no-any
    const PT = (THREE as any).ProceduralTexture;
    const specs: Array<{
      name: string;
      preset: string;
      opts: Record<string, unknown>;
      matProps?: Record<string, unknown>;
      expectAo: boolean;
      extraXrMat?: Record<string, unknown>;
    }> = [
      {name: 'bark', preset: 'bark', opts: {size: 32, seed: 3, aoStrength: 0.72}, expectAo: true},
      {name: 'asphalt', preset: 'asphalt', opts: {size: 32, seed: 4}, expectAo: true},
      {name: 'soil', preset: 'soil', opts: {size: 32, seed: 5}, expectAo: true},
      {name: 'turf', preset: 'turf', opts: {size: 32, seed: 6, repeat: [2, 3]}, expectAo: true},
      {
        name: 'brick_no_ao',
        preset: 'brick',
        opts: {size: 32, seed: 7},
        matProps: {aoMap: null, normalScale: 1.5},
        expectAo: false,
      },
      {
        name: 'shiplap_deck',
        preset: 'shiplap',
        opts: {size: 32, seed: 8, buttJoints: 0, boardAspect: 4},
        expectAo: true,
      },
      {
        name: 'shiplap_wall',
        preset: 'shiplap',
        opts: {size: 32, seed: 9, buttJoints: 3, boardAspect: 4},
        expectAo: true,
      },
      {name: 'marble', preset: 'marble', opts: {size: 32, seed: 10}, expectAo: false},
      {
        name: 'wood_tinted',
        preset: 'wood',
        opts: {size: 32, seed: 11, color: 0x996633, roughness: 0.55},
        matProps: {color: 0xff8040, roughness: 0.88, metalness: 0.0, opacity: 0.9, transparent: true},
        expectAo: true,
        extraXrMat: {uvSpace: 'world', tileSizeMeters: 1.25},
      },
      {name: 'concrete', preset: 'concrete', opts: {size: 32, seed: 12}, expectAo: true},
      {
        name: 'hexTile',
        preset: 'hexTile',
        opts: {size: 32, seed: 13, aoStrength: 0.55},
        matProps: {metalness: 1.0},
        expectAo: true,
      },
    ];

    const scene = new Scene();
    const geo = new BoxGeometry(1, 1, 1);
    for (let i = 0; i < specs.length; i++) {
      const sp = specs[i];
      const maps = PT.create(sp.preset, sp.opts);
      if (sp.name === 'concrete') {
        maps.map.offset.set(0.25, 0.5);
        maps.normalMap.offset.set(0.25, 0.5);
        maps.roughnessMap.offset.set(0.25, 0.5);
        maps.map.rotation = Math.PI / 2;
        maps.normalMap.rotation = Math.PI / 2;
        maps.roughnessMap.rotation = Math.PI / 2;
      }
      const mat = new MeshStandardMaterial({
        name: sp.name,
        ...maps,
        ...(sp.matProps ?? {}),
      });
      if (sp.extraXrMat) {
        (mat as unknown as {userData: Record<string, unknown>}).userData = {
          xr: {material: sp.extraXrMat},
        };
      }
      const mesh = new Mesh(geo, mat);
      mesh.position.set(i * 1.5, 0, 0);
      scene.add(mesh);
    }

    // Also add declarative `mesh.userData.xr.material` node!
    const declMat = new MeshStandardMaterial({name: 'decl_rust', color: 0x8b3a1a});
    const declMesh = new Mesh(geo, declMat);
    declMesh.userData = {xr: {material: {preset: 'rust', size: 32, seed: 21, aoStrength: 0.6}}};
    declMesh.position.set(20, 0, 0);
    scene.add(declMesh);

    // Defer succeeds even under the default strict SECURITY_3D_MAX_TEXTURES=16 ceiling (0 PNGs emitted!).
    const deferGlb = sceneToGLB(scene, {proceduralTextures: 'defer'});
    configureSecurityLimits({maxTextures: 64});
    let embedGlb: Uint8Array;
    let usdzBytes: Uint8Array;
    try {
      embedGlb = sceneToGLB(scene); // default === 'embed'
      // USDZ export always embeds real PNGs even when proceduralTextures: 'defer' is passed
      usdzBytes = sceneToUSDZ(scene, {proceduralTextures: 'defer'});
    } finally {
      configureSecurityLimits({});
    }
    const emb = parseGLB(toArrayBuffer(embedGlb));
    const def = parseGLB(toArrayBuffer(deferGlb));

    assert(
      (emb.gltf.images?.length ?? 0) === 12 * 3,
      `default embed mode embeds all 36 preset PNGs (got ${emb.gltf.images?.length ?? 0})`,
    );
    assert(
      (def.gltf.images?.length ?? 0) === 0 &&
        (def.gltf.textures?.length ?? 0) === 0 &&
        (def.gltf.samplers?.length ?? 0) === 0,
      `defer mode emits 0 images, 0 textures, 0 samplers (got ${def.gltf.images?.length ?? 0}/${def.gltf.textures?.length ?? 0}/${def.gltf.samplers?.length ?? 0})`,
    );
    assert(
      def.gltf.bufferViews.length < emb.gltf.bufferViews.length &&
        def.gltf.bufferViews.length === emb.gltf.bufferViews.length - 36,
      `defer mode omits all 36 image bufferViews (${emb.gltf.bufferViews.length} -> ${def.gltf.bufferViews.length})`,
    );
    assert(
      deferGlb.byteLength < embedGlb.byteLength / 5,
      `defer GLB is drastically smaller than embed (${deferGlb.byteLength} B vs ${embedGlb.byteLength} B)`,
    );

    // Verify embed recipes omit deferred: true while defer recipes set deferred: true
    for (let i = 0; i < emb.gltf.materials.length; i++) {
      assert(
        emb.gltf.materials[i].extras?.xr?.material?.deferred !== true,
        `embed material[${i}] does not set deferred: true`,
      );
      const dm = def.gltf.materials[i];
      const rec = dm.extras?.xr?.material;
      assert(rec?.deferred === true, `defer material[${i}] (${dm.name}) sets deferred: true`);
      assert(
        !dm.pbrMetallicRoughness?.baseColorTexture &&
          !dm.pbrMetallicRoughness?.metallicRoughnessTexture &&
          !dm.normalTexture &&
          !dm.occlusionTexture,
        `defer material[${i}] (${dm.name}) omits all preset texture bindings`,
      );
    }

    // Check specific fallback & metadata preservation
    const turfDef = def.gltf.materials.find((m: {name: string}) => m.name === 'turf');
    const turfBc = turfDef.pbrMetallicRoughness.baseColorFactor;
    assert(
      turfBc[1] > turfBc[0] && turfBc[1] > turfBc[2] && turfBc[1] > 0.05 && turfBc[1] < 0.8,
      `turf fallback baseColorFactor is linear greenish (${turfBc.map((v: number) => v.toFixed(3))})`,
    );
    assert(
      turfDef.extras.xr.material.repeat?.[0] === 2 && turfDef.extras.xr.material.repeat?.[1] === 3,
      'turf recipe captures repeat: [2, 3]',
    );

    const woodDef = def.gltf.materials.find((m: {name: string}) => m.name === 'wood_tinted');
    assert(
      woodDef.extras.xr.material.uvSpace === 'world' &&
        woodDef.extras.xr.material.tileSizeMeters === 1.25,
      'defer preserves existing extras.xr.material fields (uvSpace, tileSizeMeters)',
    );
    assert(
      Array.isArray(woodDef.extras.xr.material.baseTint) &&
        approx(woodDef.pbrMetallicRoughness.baseColorFactor[3], 0.9),
      'wood_tinted records baseTint and preserves alpha opacity',
    );

    const brickDef = def.gltf.materials.find((m: {name: string}) => m.name === 'brick_no_ao');
    assert(
      brickDef.extras.xr.material.includeAo === false &&
        !brickDef.extras.xr.material.slots.includes('aoMap') &&
        approx(brickDef.extras.xr.material.normalScale, 1.5),
      'brick_no_ao records includeAo: false, excludes aoMap from slots, and saves normalScale: 1.5',
    );

    const deckDef = def.gltf.materials.find((m: {name: string}) => m.name === 'shiplap_deck');
    assert(deckDef.extras.xr.material.buttJoints === 0, 'shiplap_deck preserves buttJoints: 0');
    const wallDef = def.gltf.materials.find((m: {name: string}) => m.name === 'shiplap_wall');
    assert(
      wallDef.extras.xr.material.buttJoints === 3 && wallDef.extras.xr.material.boardAspect === 4,
      'shiplap_wall preserves buttJoints: 3 and boardAspect: 4',
    );

    // Hydrate deferred GLB via three-hydrate.ts (syncProcedural: true) and verify ΔE == 0 bit-exact RGBA!
    const hydrated = hydrateGLBDataToThree(def, RealThree, {syncProcedural: true});
    assert(hydrated.proceduralReady !== undefined, 'hydrateGLBDataToThree returns proceduralReady');
    const hCount = await hydrated.proceduralReady!;
    assert(hCount === 12, `hydrated all 12 deferred materials (got ${hCount})`);

    let allBitExact = true;
    for (let i = 0; i < emb.gltf.materials.length; i++) {
      const em = emb.gltf.materials[i];
      const hm = hydrated.materials[i];
      const embAlbedo = glbTextureRgba(emb, em.pbrMetallicRoughness.baseColorTexture);
      const embNorm = glbTextureRgba(emb, em.normalTexture);
      const embOrm = glbTextureRgba(emb, em.pbrMetallicRoughness.metallicRoughnessTexture);
      const gotAlbedo = hm.map?.image?.data as Uint8Array | undefined;
      const gotNorm = hm.normalMap?.image?.data as Uint8Array | undefined;
      const gotOrm = hm.roughnessMap?.image?.data as Uint8Array | undefined;
      if (
        !bytesEqual(embAlbedo, gotAlbedo ?? null) ||
        !bytesEqual(embNorm, gotNorm ?? null) ||
        !bytesEqual(embOrm, gotOrm ?? null)
      ) {
        console.error(`   mismatch on material[${i}] ${em.name}`);
        allBitExact = false;
      }
      // Verify exact pre-fallback PBR factor restoration!
      const ebc = em.pbrMetallicRoughness.baseColorFactor;
      if (
        !approx(hm.color.r, ebc[0], 1e-5) ||
        !approx(hm.color.g, ebc[1], 1e-5) ||
        !approx(hm.color.b, ebc[2], 1e-5) ||
        !approx(hm.roughness, em.pbrMetallicRoughness.roughnessFactor, 1e-5) ||
        !approx(hm.metalness, em.pbrMetallicRoughness.metallicFactor, 1e-5)
      ) {
        console.error(`   factor mismatch on material[${i}] ${em.name}`, {
          got: [hm.color.r, hm.color.g, hm.color.b, hm.roughness, hm.metalness],
          exp: [...ebc.slice(0, 3), em.pbrMetallicRoughness.roughnessFactor, em.pbrMetallicRoughness.metallicFactor],
        });
        allBitExact = false;
      }
      // Verify ORM sharing & aoMap parity
      if (hm.roughnessMap !== hm.metalnessMap) {
        console.error(`   roughnessMap !== metalnessMap on ${em.name}`);
        allBitExact = false;
      }
      if (em.occlusionTexture) {
        if (hm.aoMap !== hm.roughnessMap) {
          console.error(`   aoMap !== roughnessMap on ${em.name}`);
          allBitExact = false;
        }
        const expAoStr = em.occlusionTexture.strength ?? 1;
        if (!approx(hm.aoMapIntensity, expAoStr, 1e-5)) {
          console.error(`   aoMapIntensity mismatch on ${em.name}: ${hm.aoMapIntensity} vs ${expAoStr}`);
          allBitExact = false;
        }
      } else if (hm.aoMap) {
        console.error(`   unexpected aoMap on ${em.name}`);
        allBitExact = false;
      }
      if (em.normalTexture?.scale !== undefined && !approx(hm.normalScale.x, em.normalTexture.scale, 1e-5)) {
        console.error(`   normalScale mismatch on ${em.name}`);
        allBitExact = false;
      }
    }
    assert(
      allBitExact,
      'all 12 deferred materials hydrate to bit-identical RGBA (ΔE = 0), exact restored PBR factors & shared ORM aoMap',
    );

    const hTurf = hydrated.materials.find((m: {name: string}) => m.name === 'turf');
    assert(
      hTurf.map.repeat.x === 2 && hTurf.map.repeat.y === 3 && hTurf.map.colorSpace === RealThree.SRGBColorSpace,
      'hydrated turf restores repeat [2, 3] and SRGBColorSpace on map',
    );
    const hConc = hydrated.materials.find((m: {name: string}) => m.name === 'concrete');
    assert(
      approx(hConc.map.offset.x, 0.25) &&
        approx(hConc.map.offset.y, 0.5) &&
        approx(hConc.map.rotation, Math.PI / 2),
      'hydrated concrete restores offset and rotation',
    );

    // Track disposal of generated textures
    let disposedCount = 0;
    const sampleTex = hTurf.map;
    const origDispose = sampleTex.dispose.bind(sampleTex);
    sampleTex.dispose = () => {
      disposedCount++;
      origDispose();
    };
    hydrated.dispose();
    assert(disposedCount === 1, 'hydrated.dispose() disposes deferred procedural DataTextures');

    // USDZ export always embeds real PNGs even when proceduralTextures: 'defer' is passed
    const usdzText = Buffer.from(usdzBytes).toString('latin1');
    assert(
      usdzText.includes('.png') && usdzText.includes('\x89PNG'),
      'sceneToUSDZ always embeds real PNGs even when proceduralTextures: "defer" is passed',
    );
  }

  // 3. Partial custom slot override: custom map stays embedded, preset normalMap/roughnessMap/metalnessMap deferred!
  {
    // tslint:disable-next-line:no-any
    const PT = (THREE as any).ProceduralTexture;
    // tslint:disable-next-line:no-any
    const CanvasTex = (THREE as any).CanvasTexture;
    const customCanvas = getSharedRegistry().createCanvas!(8, 8) as {
      _data: Uint8Array;
      _ver: number;
    };
    for (let i = 0; i < 8 * 8 * 4; i += 4) {
      customCanvas._data[i] = 12;
      customCanvas._data[i + 1] = 200;
      customCanvas._data[i + 2] = 99;
      customCanvas._data[i + 3] = 255;
    }
    customCanvas._ver++;
    const customMap = new CanvasTex(customCanvas);
    customMap.flipY = false;

    const brick = PT.brick({size: 32, seed: 42});
    const mat = new MeshStandardMaterial({
      name: 'hybrid_brick',
      map: customMap,
      normalMap: brick.normalMap,
      roughnessMap: brick.roughnessMap,
      metalnessMap: brick.metalnessMap,
      aoMap: brick.aoMap,
    });
    const scene = new Scene();
    scene.add(new Mesh(new BoxGeometry(1, 1, 1), mat));

    const glb = sceneToGLB(scene, {proceduralTextures: 'defer'});
    const parsed = parseGLB(toArrayBuffer(glb));
    const gm = parsed.gltf.materials[0];
    const rec = gm.extras?.xr?.material;
    assert(
      parsed.gltf.images?.length === 1 &&
        gm.pbrMetallicRoughness.baseColorTexture !== undefined &&
        gm.normalTexture === undefined &&
        gm.pbrMetallicRoughness.metallicRoughnessTexture === undefined &&
        gm.occlusionTexture === undefined,
      'partial custom map remains embedded while preset normal/ORM/AO are deferred',
    );
    assert(
      rec?.deferred === true &&
        !rec.slots.includes('map') &&
        rec.slots.includes('normalMap') &&
        rec.slots.includes('roughnessMap') &&
        rec.slots.includes('metalnessMap') &&
        rec.slots.includes('aoMap'),
      'partial override recipe lists only preset-owned slots',
    );

    const sentinelCustomTex = new RealThree.Texture();
    const hyd = hydrateGLBDataToThree(parsed, RealThree, {
      syncProcedural: true,
      decodeTexture: () => sentinelCustomTex,
    });
    const hm = hyd.materials[0];
    assert(
      hm.map === sentinelCustomTex &&
        hm.normalMap instanceof RealThree.DataTexture &&
        hm.roughnessMap instanceof RealThree.DataTexture &&
        hm.aoMap === hm.roughnessMap,
      'hydration fills only preset-owned slots and never overwrites custom embedded map',
    );
    hyd.dispose();
  }

  // 4. Memo deduplication (identical + different-repeat materials)
  {
    // tslint:disable-next-line:no-any
    const PT = (THREE as any).ProceduralTexture;
    const mA = new MeshStandardMaterial({name: 'a', ...PT.asphalt({size: 32, seed: 55})});
    const mB = new MeshStandardMaterial({name: 'b', ...PT.asphalt({size: 32, seed: 55})});
    const mC = new MeshStandardMaterial({
      name: 'c',
      ...PT.asphalt({size: 32, seed: 55, repeat: [4, 2]}),
    });
    const scene = new Scene();
    const geo = new BoxGeometry(1, 1, 1);
    scene.add(new Mesh(geo, mA));
    scene.add(new Mesh(geo, mB));
    scene.add(new Mesh(geo, mC));
    const parsed = parseGLB(toArrayBuffer(sceneToGLB(scene, {proceduralTextures: 'defer'})));
    const hyd = hydrateGLBDataToThree(parsed, RealThree, {syncProcedural: true});
    const [hA, hB, hC] = hyd.materials;
    assert(
      hA.map === hB.map && hA.normalMap === hB.normalMap && hA.roughnessMap === hB.roughnessMap,
      'identical deferred materials share exact GPU DataTexture instances',
    );
    assert(
      hC.map !== hA.map &&
        hC.map.image.data === hA.map.image.data &&
        hC.map.repeat.x === 4 &&
        hC.map.repeat.y === 2 &&
        hA.map.repeat.x === 1 &&
        hC.aoMap === hC.roughnessMap,
      'different-repeat material clones wrapper sharing exact synthesized Uint8Array buffer and ORM aoMap',
    );
    // Idempotency
    const again = await getSharedRegistry().proceduralMaterialHost!.hydrateMaterials(
      hyd.scene,
      parsed.gltf,
      RealThree,
      {sync: true, materials: hyd.materials},
    );
    assert(again === 0, 'second hydrateMaterials pass is idempotent (0 newly hydrated)');
    hyd.dispose();
  }

  // 5. Async progressive micro-batching & mid-batch abort safety
  {
    const host = getSharedRegistry().proceduralMaterialHost!;
    const makeDeferredGroup = (count: number) => {
      const grp = new RealThree.Group();
      const mats: RealThree.MeshStandardMaterial[] = [];
      for (let i = 0; i < count; i++) {
        const m = new RealThree.MeshStandardMaterial({color: 0x112233, roughness: 0.42});
        m.userData = {
          xr: {
            material: {
              preset: 'soil',
              size: 16,
              seed: 100 + i,
              deferred: true,
            },
          },
        };
        mats.push(m);
        grp.add(new RealThree.Mesh(new RealThree.BoxGeometry(), m));
      }
      return {grp, mats};
    };

    const g1 = makeDeferredGroup(4);
    let batches1 = 0;
    const n1 = await host.hydrateMaterials(g1.grp, null, RealThree, {
      maxBatchMs: 0,
      onBatch: () => {
        batches1++;
      },
    });
    assert(
      n1 === 4 && batches1 === 4 && g1.mats.every((m) => m.map !== null),
      `async progressive micro-batching yields across all 4 recipes (hydrated=${n1}, batches=${batches1})`,
    );

    const g2 = makeDeferredGroup(4);
    const signal = {aborted: false};
    let batches2 = 0;
    const n2 = await host.hydrateMaterials(g2.grp, null, RealThree, {
      maxBatchMs: 0,
      signal,
      onBatch: () => {
        batches2++;
        signal.aborted = true;
      },
    });
    assert(
      n2 === 1 &&
        batches2 === 1 &&
        g2.mats[0].map !== null &&
        g2.mats.slice(1).every((m) => m.map === null && approx(m.roughness, 0.42)),
      `signal.aborted cancels cleanly mid-batch without stale writes (hydrated=${n2}, batches=${batches2})`,
    );
  }

  // 6. ThreeJsView integration (initial hydration + late plugin registration + graceful absent host)
  {
    const reg = getSharedRegistry();
    const savedHost = reg.proceduralMaterialHost;
    try {
      // Without host registered -> graceful fallback with zero errors
      delete reg.proceduralMaterialHost;
      const mat = new RealThree.MeshStandardMaterial({color: 0x334455, roughness: 0.77});
      mat.userData = {
        xr: {material: {preset: 'turf', size: 16, seed: 9, deferred: true, baseRoughness: 1}},
      };
      const root = new RealThree.Group();
      root.add(new RealThree.Mesh(new RealThree.BoxGeometry(), mat));
      let renders = 0;
      const createdTextures = new Set<{dispose?: () => void}>();
      // tslint:disable-next-line:no-any Exercise real ThreeJsView methods without a WebGL canvas.
      const fakeViewer: any = {
        destroyed: false,
        modelReady: true,
        gltfRoot: root,
        gltf: {materials: [{extras: mat.userData}]},
        procHydrateDone: false,
        deferredProceduralPromise: Promise.resolve(0),
        createdTextures,
        renderer: {capabilities: {getMaxAnisotropy: () => 4}},
        loadedModelPlugins: new WeakSet(),
        requestRender: () => {
          renders++;
        },
        kickDeferredProcedural: (ThreeJsView.prototype as any).kickDeferredProcedural,
        procHydrate: (ThreeJsView.prototype as any).procHydrate,
        hydrateLateInteractivity: (ThreeJsView.prototype as any).hydrateLateInteractivity,
      };
      fakeViewer.kickDeferredProcedural();
      assert(
        mat.map === null && approx(mat.roughness, 0.77) && fakeViewer.procHydrateDone === false,
        'ThreeJsView renders fallback PBR gracefully when three-live-procedural is absent',
      );

      // Also verify three-hydrate without host
      const hydNoHost = hydrateGLBDataToThree(
        {
          gltf: {
            asset: {version: '2.0'},
            materials: [
              {
                name: 'fallback_only',
                pbrMetallicRoughness: {baseColorFactor: [0.2, 0.3, 0.1, 1], roughnessFactor: 0.8},
                extras: {xr: {material: {preset: 'turf', size: 16, deferred: true}}},
              },
            ],
          },
          bin: new ArrayBuffer(0),
        },
        RealThree,
      );
      assert(
        hydNoHost.materials[0].map === null && approx(hydNoHost.materials[0].roughness, 0.8),
        'three-hydrate gracefully renders fallback PBR factors when host is absent',
      );
      hydNoHost.dispose();

      // Late plugin registration triggers hydration on hydrateLateInteractivity()
      reg.proceduralMaterialHost = savedHost;
      fakeViewer.hydrateLateInteractivity();
      const count = await fakeViewer.deferredProceduralPromise;
      assert(
        count === 1 &&
          mat.map instanceof RealThree.DataTexture &&
          mat.aoMap === mat.roughnessMap &&
          mat.map.anisotropy === 4 &&
          renders >= 1 &&
          createdTextures.size === 3,
        'ThreeJsView hydrates late-loaded proceduralMaterialHost, sets anisotropy, wakes render, and tracks disposables',
      );
    } finally {
      reg.proceduralMaterialHost = savedHost;
    }
  }

  // 7. Security & validation (unknown preset, size clamping, scale clamping, malformed hex, >128 cap)
  {
    const host = getSharedRegistry().proceduralMaterialHost!;
    const parse = host.parseRecipe!;
    assert(parse({preset: 'unobtanium', deferred: true}) === null, 'rejects unknown preset');
    assert(parse({preset: 'wood', deferred: false}) === null, 'rejects deferred: false');
    assert(parse({preset: 'wood'}) === null, 'rejects omitted deferred');
    assert(parse({preset: 'wood', deferred: true, color: 'red'}) === null, 'rejects named color');
    assert(parse({preset: 'wood', deferred: true, color: '#12345'}) === null, 'rejects short hex');
    assert(
      parse({preset: 'wood', deferred: true, color2: '#gggggg'}) === null,
      'rejects non-hex digits',
    );
    assert(
      parse({preset: 'wood', deferred: true, roughness: Number.NaN}) === null,
      'rejects NaN roughness',
    );
    assert(
      parse({preset: 'wood', deferred: true, baseTint: [-0.1, 1, 1]}) === null,
      'rejects negative baseTint',
    );
    assert(
      parse({preset: 'shiplap', deferred: true, boardAspect: 0}) === null,
      'rejects non-positive boardAspect',
    );
    const clampedBrick = parse({
      preset: 'brick',
      deferred: true,
      size: 99999,
      scale: -5,
      color: '#AA5500',
    });
    assert(
      clampedBrick !== null &&
        clampedBrick.size === 1024 &&
        clampedBrick.scale === 2 &&
        clampedBrick.color === '#aa5500',
      `clamps size=99999->1024, brick scale=-5->2, lowercases hex (got ${clampedBrick?.size}/${clampedBrick?.scale}/${clampedBrick?.color})`,
    );
    const clampedHerr = parse({preset: 'herringbone', deferred: true, size: 2, scale: -1});
    assert(
      clampedHerr !== null && clampedHerr.size === 16 && clampedHerr.scale === 4,
      'clamps size=2->16 and herringbone scale=-1->4',
    );

    // > 128 unique deferred recipe cap (132 unique + 1 duplicate of seed 0 -> 129 hydrated, 4 skipped)
    const capGroup = new RealThree.Group();
    const capMats: RealThree.MeshStandardMaterial[] = [];
    for (let i = 0; i < 132; i++) {
      const m = new RealThree.MeshStandardMaterial();
      m.userData = {
        xr: {material: {preset: 'checkerboard', size: 16, seed: i, deferred: true}},
      };
      capMats.push(m);
      capGroup.add(new RealThree.Mesh(new RealThree.BoxGeometry(), m));
    }
    const dup = new RealThree.MeshStandardMaterial();
    dup.userData = {
      xr: {material: {preset: 'checkerboard', size: 16, seed: 0, deferred: true}},
    };
    capMats.push(dup);
    capGroup.add(new RealThree.Mesh(new RealThree.BoxGeometry(), dup));

    const capHydrated = await host.hydrateMaterials(capGroup, null, RealThree, {sync: true});
    assert(
      capHydrated === 129 &&
        capMats[127].map !== null &&
        capMats[128].map === null &&
        capMats[131].map === null &&
        dup.map === capMats[0].map,
      `enforces 128 unique deferred recipe cap while reusing cached keys (hydrated=${capHydrated})`,
    );
  }

  // 8. Audit regressions: P0-1..P0-6, P1-1..P1-7, P2
  {
    const host = getSharedRegistry().proceduralMaterialHost!;
    const parse = host.parseRecipe!;
    const reg = getSharedRegistry();
    // tslint:disable-next-line:no-any
    const PT = (THREE as any).ProceduralTexture;
    // tslint:disable-next-line:no-any
    const CanvasTex = (THREE as any).CanvasTexture;

    // P0-1: transformed repeat WITHOUT registerDisposable must not throw and keeps base untransformed
    {
      const grp = new RealThree.Group();
      const mIdent = new RealThree.MeshStandardMaterial();
      mIdent.userData = {xr: {material: {preset: 'wood', size: 16, seed: 301, deferred: true}}};
      const mScaled = new RealThree.MeshStandardMaterial();
      mScaled.userData = {
        xr: {material: {preset: 'wood', size: 16, seed: 301, repeat: [3, 2], deferred: true}},
      };
      grp.add(new RealThree.Mesh(new RealThree.BoxGeometry(), mScaled));
      grp.add(new RealThree.Mesh(new RealThree.BoxGeometry(), mIdent));
      const n = await host.hydrateMaterials(grp, null, RealThree, {sync: true});
      assert(
        n === 2 &&
          mScaled.map !== null &&
          mIdent.map !== null &&
          mScaled.map !== mIdent.map &&
          mScaled.map.repeat.x === 3 &&
          mScaled.map.repeat.y === 2 &&
          mIdent.map.repeat.x === 1 &&
          mIdent.map.repeat.y === 1 &&
          mScaled.aoMap === mScaled.roughnessMap,
        'P0-1: transformed texture hydrates without registerDisposable and keeps identity base untransformed',
      );
    }

    // P0-2: rotated non-uniform repeat matches GLTFLoader KHR_texture_transform T * R * S matrix
    {
      const rx = 3;
      const ry = 1;
      const rot = 0.7;
      const ox = 0.1;
      const oy = 0.2;
      const m = new RealThree.MeshStandardMaterial();
      m.userData = {
        xr: {
          material: {
            preset: 'grid',
            size: 16,
            seed: 302,
            repeat: [rx, ry],
            rotation: rot,
            offset: [ox, oy],
            deferred: true,
          },
        },
      };
      const grp = new RealThree.Group();
      grp.add(new RealThree.Mesh(new RealThree.BoxGeometry(), m));
      await host.hydrateMaterials(grp, null, RealThree, {sync: true});
      const cs = Math.cos(rot);
      const sn = Math.sin(rot);
      const el = m.map!.matrix.elements; // column-major
      const exp = [rx * cs, -rx * sn, 0, ry * sn, ry * cs, 0, ox, oy, 1];
      const match = exp.every((v, i) => approx(el[i], v, 1e-6));
      assert(
        m.map!.matrixAutoUpdate === false && match,
        'P0-2: rotated non-uniform repeat writes exact GLTFLoader T*R*S matrix with matrixAutoUpdate=false',
      );
    }

    // P0-3 + P2 colorSpace: preserve existing custom mat.map, skip Shader/RawShader, Basic only fills map, embed strips deferred
    {
      const customTex = new RealThree.Texture();
      const mMixed = new RealThree.MeshStandardMaterial({roughness: 0.33});
      mMixed.color.setRGB(0.2, 0.4, 0.6, RealThree.LinearSRGBColorSpace);
      mMixed.map = customTex;
      mMixed.userData = {
        xr: {
          material: {
            preset: 'brick',
            size: 16,
            seed: 303,
            baseTint: [1, 1, 1],
            baseRoughness: 0.88,
            slots: ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap'],
            deferred: true,
          },
        },
      };
      const mShader = new RealThree.ShaderMaterial();
      mShader.userData = {xr: {material: {preset: 'brick', size: 16, seed: 303, deferred: true}}};
      const mRawShader = new RealThree.RawShaderMaterial();
      mRawShader.userData = {
        xr: {material: {preset: 'brick', size: 16, seed: 303, deferred: true}},
      };
      const mBasic = new RealThree.MeshBasicMaterial();
      let observedColorSpace: unknown = undefined;
      const origSetRGB = mBasic.color.setRGB.bind(mBasic.color);
      mBasic.color.setRGB = (r: number, g: number, b: number, colorSpace?: RealThree.ColorSpace) => {
        observedColorSpace = colorSpace;
        return origSetRGB(r, g, b, colorSpace);
      };
      mBasic.userData = {
        xr: {
          material: {
            preset: 'brick',
            size: 16,
            seed: 303,
            baseTint: [0.5, 0.25, 0.125],
            deferred: true,
          },
        },
      };
      const grp = new RealThree.Group();
      grp.add(new RealThree.Mesh(new RealThree.BoxGeometry(), mMixed));
      grp.add(new RealThree.Mesh(new RealThree.BoxGeometry(), mShader));
      grp.add(new RealThree.Mesh(new RealThree.BoxGeometry(), mRawShader));
      grp.add(new RealThree.Mesh(new RealThree.BoxGeometry(), mBasic));
      const n = await host.hydrateMaterials(grp, null, RealThree, {sync: true});
      assert(
        n === 2 &&
          mMixed.map === customTex &&
          approx(mMixed.color.r, 0.2) &&
          approx(mMixed.color.g, 0.4) &&
          approx(mMixed.color.b, 0.6) &&
          mMixed.normalMap !== null &&
          approx(mMixed.roughness, 0.88) &&
          (mShader as any).map === undefined &&
          (mRawShader as any).map === undefined &&
          mBasic.map !== null &&
          (mBasic as any).normalMap === undefined &&
          (mBasic as any).roughnessMap === undefined &&
          observedColorSpace === RealThree.LinearSRGBColorSpace,
        'P0-3: preserves custom map+tint, skips Shader/RawShader, fills only map on MeshBasicMaterial, passes LinearSRGBColorSpace',
      );

      // embed mode must strip pre-existing userData.xr.material.deferred = true
      const embMat = new MeshStandardMaterial({...PT.wood({size: 16, seed: 304})});
      embMat.userData = {xr: {material: {deferred: true, uvSpace: 'world'}}};
      const embScene = new Scene();
      embScene.add(new Mesh(new BoxGeometry(1, 1, 1), embMat));
      const embParsed = parseGLB(toArrayBuffer(sceneToGLB(embScene)));
      const embRec = embParsed.gltf.materials[0].extras?.xr?.material;
      assert(
        embRec?.deferred === undefined && embRec?.uvSpace === 'world',
        'P0-3: embed mode strips pre-existing deferred: true while preserving unrelated xr.material fields',
      );
    }

    // P0-4 + P1-5: concurrent hydrateMaterials + async selectVariant + planarMirrors.invalidate + WebGPU anisotropy
    {
      const grp = new RealThree.Group();
      const mats: RealThree.MeshStandardMaterial[] = [];
      for (let i = 0; i < 4; i++) {
        const m = new RealThree.MeshStandardMaterial();
        m.userData = {xr: {material: {preset: 'soil', size: 16, seed: 310 + i, deferred: true}}};
        mats.push(m);
        grp.add(new RealThree.Mesh(new RealThree.BoxGeometry(), m));
      }
      const [c1, c2] = await Promise.all([
        host.hydrateMaterials(grp, null, RealThree, {maxBatchMs: 0}),
        host.hydrateMaterials(grp, null, RealThree, {maxBatchMs: 0}),
      ]);
      assert(
        c1 + c2 === 4 && mats.every((m) => m.map !== null),
        `P0-4: concurrent hydrateMaterials calls never double-hydrate (c1=${c1}, c2=${c2})`,
      );

      // Async KHR_materials_variants swap + WebGPU renderer.getMaxAnisotropy() + planarMirrors.invalidate()
      const varMesh = new RealThree.Mesh(
        new RealThree.BoxGeometry(),
        new RealThree.MeshStandardMaterial(),
      );
      const varRoot = new RealThree.Group();
      varRoot.add(varMesh);
      const lazyVarMat = new RealThree.MeshStandardMaterial({roughness: 0.4});
      lazyVarMat.userData = {
        xr: {material: {preset: 'asphalt', size: 16, seed: 320, baseRoughness: 1, deferred: true}},
      };
      let resolveVariant!: () => void;
      const variantReady = new Promise<void>((res) => {
        resolveVariant = res;
      });
      const fakeModel = {
        hasVariant: () => true,
        switchVariant: () => {
          setTimeout(() => {
            varMesh.material = lazyVarMat;
            resolveVariant();
          }, 5);
          return true;
        },
        whenVariantReady: () => variantReady,
      };
      let mirrorInvalidations = 0;
      // tslint:disable-next-line:no-any
      const fakeViewer: any = {
        destroyed: false,
        modelReady: true,
        glbLoadGeneration: 7,
        sceneModel: fakeModel,
        gltfRoot: varRoot,
        gltf: {materials: []},
        procHydrateDone: true,
        deferredProceduralPromise: Promise.resolve(0),
        createdTextures: new Set(),
        renderer: {backend: {capabilities: {getMaxAnisotropy: () => 6}}},
        planarMirrors: {
          invalidate: () => {
            mirrorInvalidations++;
          },
        },
        requestRender: () => {},
        getModel: () => fakeModel,
        kickDeferredProcedural: (ThreeJsView.prototype as any).kickDeferredProcedural,
        procHydrate: (ThreeJsView.prototype as any).procHydrate,
        selectVariant: (ThreeJsView.prototype as any).selectVariant,
      };
      const switched = fakeViewer.selectVariant('Asphalt');
      const vCount = await fakeViewer.deferredProceduralPromise;
      assert(
        switched === true &&
          vCount === 1 &&
          lazyVarMat.map instanceof RealThree.DataTexture &&
          lazyVarMat.map.anisotropy === 6 &&
          approx(lazyVarMat.roughness, 1) &&
          mirrorInvalidations >= 2,
        `P0-4/P1-5: selectVariant awaits whenVariantReady, hydrates variant, uses WebGPU anisotropy=6, invalidates planarMirrors (vCount=${vCount}, inv=${mirrorInvalidations})`,
      );
    }

    // P0-5: loweredNonPbr & TSL fallback baking skip deferral instead of colliding
    {
      const savedLowerer = reg.tslNonPbrLowerer;
      const savedBaker = reg.tslPbrBaker;
      try {
        reg.tslNonPbrLowerer = () => ({
          tslGraph: {version: 1, outputs: {}},
          roughness: 0.72,
          metalness: 0.1,
        });
        const mLow = new MeshStandardMaterial({...PT.concrete({size: 16, seed: 330})});
        const sLow = new Scene();
        sLow.add(new Mesh(new BoxGeometry(1, 1, 1), mLow));
        const pLow = parseGLB(toArrayBuffer(sceneToGLB(sLow, {proceduralTextures: 'defer'})));
        const gLow = pLow.gltf.materials[0];
        assert(
          pLow.gltf.images?.length === 3 &&
            gLow.extras?.xr?.material?.deferred === undefined &&
            approx(gLow.pbrMetallicRoughness.roughnessFactor, 0.72) &&
            approx(gLow.pbrMetallicRoughness.metallicFactor, 0.1),
          'P0-5: loweredNonPbr skips deferral and keeps lowered roughness/metalness + embedded PNGs',
        );
        reg.tslNonPbrLowerer = undefined;

        let bakerSawRough = -1;
        reg.tslPbrBaker = (_g: unknown, _v: unknown, ctx: {baseRoughness?: number}) => {
          bakerSawRough = ctx.baseRoughness ?? -1;
          return {roughnessFactor: 0.5};
        };
        const mTsl = new MeshStandardMaterial({
          roughness: 0.91,
          ...PT.concrete({size: 16, seed: 331}),
        });
        (mTsl as any)._serializeTslGraph = () => ({version: 1, outputs: {}});
        const sTsl = new Scene();
        sTsl.add(new Mesh(new BoxGeometry(1, 1, 1), mTsl));
        const pTsl = parseGLB(
          toArrayBuffer(
            sceneToGLB(sTsl, {proceduralTextures: 'defer', bakeTslFallbackTextures: true}),
          ),
        );
        assert(
          pTsl.gltf.images?.length === 3 &&
            pTsl.gltf.materials[0].extras?.xr?.material?.deferred === undefined &&
            approx(bakerSawRough, 0.91),
          'P0-5: shouldBakeTslFallback skips deferral and passes original pre-fallback roughness to baker',
        );
      } finally {
        reg.tslNonPbrLowerer = savedLowerer;
        reg.tslPbrBaker = savedBaker;
      }
    }

    // P0-6: mutated / non-standard preset textures stay embedded (not deferred)
    {
      // tslint:disable-next-line:no-any
      const cases: Array<[string, (tx: any) => void]> = [
        ['ClampToEdgeWrapping', (tx) => { tx.wrapS = 1001; }],
        ['flipY=true', (tx) => { tx.flipY = true; }],
        ['channel=1', (tx) => { tx.channel = 1; }],
        ['matrixAutoUpdate=false', (tx) => { tx.matrixAutoUpdate = false; }],
        ['negative repeat', (tx) => { tx.repeat.set(-2, 1); }],
        [
          'direct _data + needsUpdate (_fs bump)',
          (tx) => {
            tx.image._data[0] ^= 0x55;
            tx.needsUpdate = true;
          },
        ],
        [
          'replaced image reference',
          (tx) => {
            const other = reg.createCanvas!(16, 16) as {_data: Uint8Array; _ver: number};
            other._data.fill(200);
            other._ver = tx.image._ver; // even matching _ver is caught by _procImg check
            tx.image = other;
          },
        ],
        [
          'custom userData.sourceUri',
          (tx) => {
            const tmp = new CanvasTex(reg.createCanvas!(2, 2));
            tx.userData.sourceUri = tmp.source;
          },
        ],
      ];
      let allKept = true;
      for (const [label, mutate] of cases) {
        const p = PT.wood({size: 16, seed: 340});
        mutate(p.map);
        const sc = new Scene();
        sc.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({...p})));
        const parsed = parseGLB(toArrayBuffer(sceneToGLB(sc, {proceduralTextures: 'defer'})));
        const gm = parsed.gltf.materials[0];
        const slots: string[] = gm.extras?.xr?.material?.slots ?? [];
        if (gm.pbrMetallicRoughness.baseColorTexture === undefined || slots.includes('map')) {
          console.error(`   P0-6 failed to keep map embedded for: ${label}`);
          allKept = false;
        }
      }
      assert(
        allKept,
        'P0-6: all 8 mutated/non-standard preset texture cases stay embedded instead of deferring',
      );
    }

    // P1-3: negative base color skips deferring map; HDR base color clamps factor & baseTint to [0, 1]
    {
      const mNeg = new MeshStandardMaterial({...PT.marble({size: 16, seed: 350})});
      mNeg.color.r = -0.5;
      const sNeg = new Scene();
      sNeg.add(new Mesh(new BoxGeometry(1, 1, 1), mNeg));
      const pNeg = parseGLB(toArrayBuffer(sceneToGLB(sNeg, {proceduralTextures: 'defer'})));
      assert(
        pNeg.gltf.materials[0].pbrMetallicRoughness.baseColorTexture !== undefined &&
          !(pNeg.gltf.materials[0].extras?.xr?.material?.slots ?? []).includes('map'),
        'P1-3: negative authored mat.color keeps map embedded instead of deferring',
      );

      const mHdr = new MeshStandardMaterial({...PT.marble({size: 16, seed: 351})});
      mHdr.color.r = 2.5;
      mHdr.color.g = 0.5;
      mHdr.color.b = 0.25;
      const sHdr = new Scene();
      sHdr.add(new Mesh(new BoxGeometry(1, 1, 1), mHdr));
      const pHdr = parseGLB(toArrayBuffer(sceneToGLB(sHdr, {proceduralTextures: 'defer'})));
      const gmHdr = pHdr.gltf.materials[0];
      const bc = gmHdr.pbrMetallicRoughness.baseColorFactor as number[];
      const tint = gmHdr.extras?.xr?.material?.baseTint as number[];
      assert(
        bc.every((v) => v >= 0 && v <= 1) &&
          tint[0] === 1 &&
          approx(tint[1], 0.5) &&
          approx(tint[2], 0.25),
        'P1-3: HDR authored mat.color clamps baseColorFactor and baseTint to [0, 1]',
      );
    }

    // P1-4: 0 PNG encodings in defer mode (including repeat / withRepeat clone + auditSceneForLowering)
    {
      const origEnc = reg.encodeRgbaPng;
      let encodeCalls = 0;
      reg.encodeRgbaPng = (...args: Parameters<NonNullable<typeof origEnc>>) => {
        encodeCalls++;
        return origEnc!(...args);
      };
      try {
        const sc = new Scene();
        sc.add(
          new Mesh(
            new BoxGeometry(1, 1, 1),
            new MeshStandardMaterial({...PT.turf({size: 32, seed: 360, repeat: [2, 3]})}),
          ),
        );
        const b = PT.brick({size: 32, seed: 361, repeat: [4, 2]});
        const clonedMap = b.map.clone();
        sc.add(
          new Mesh(
            new BoxGeometry(1, 1, 1),
            new MeshStandardMaterial({...b, map: clonedMap}),
          ),
        );
        const glb = sceneToGLB(sc, {proceduralTextures: 'defer'});
        const parsed = parseGLB(toArrayBuffer(glb));
        assert(
          encodeCalls === 0 && (parsed.gltf.images?.length ?? 0) === 0,
          `P1-4: withRepeat + defer export performs 0 PNG encodings (got ${encodeCalls})`,
        );
      } finally {
        reg.encodeRgbaPng = origEnc;
      }
    }

    // P1-1: pre-filled materials do not consume recipe/byte quota + 128 MiB RGBA byte cap
    {
      const preGroup = new RealThree.Group();
      const dummyTex = new RealThree.Texture();
      for (let i = 0; i < 130; i++) {
        const m = new RealThree.MeshStandardMaterial({map: dummyTex});
        m.userData = {
          xr: {material: {preset: 'checkerboard', size: 1024, seed: i, slots: ['map'], deferred: true}},
        };
        preGroup.add(new RealThree.Mesh(new RealThree.BoxGeometry(), m));
      }
      const mNeed = new RealThree.MeshStandardMaterial();
      mNeed.userData = {
        xr: {material: {preset: 'checkerboard', size: 16, seed: 999, slots: ['map'], deferred: true}},
      };
      preGroup.add(new RealThree.Mesh(new RealThree.BoxGeometry(), mNeed));
      const preHyd = await host.hydrateMaterials(preGroup, null, RealThree, {sync: true});
      assert(
        preHyd === 1 && mNeed.map instanceof RealThree.DataTexture,
        'P1-1: already-populated deferred materials do not consume recipe or byte quota',
      );

      // 11 unique 1024x1024 recipes (12 MiB each): first 10 = 120 MiB hydrate, 11th (132 MiB) skipped,
      // duplicate of #0 still reuses cached entry!
      const memGroup = new RealThree.Group();
      const memMats: RealThree.MeshStandardMaterial[] = [];
      for (let i = 0; i < 11; i++) {
        const m = new RealThree.MeshStandardMaterial();
        m.userData = {
          xr: {material: {preset: 'checkerboard', size: 1024, seed: 500 + i, slots: ['map'], deferred: true}},
        };
        memMats.push(m);
        memGroup.add(new RealThree.Mesh(new RealThree.BoxGeometry(), m));
      }
      const memDup = new RealThree.MeshStandardMaterial();
      memDup.userData = {
        xr: {material: {preset: 'checkerboard', size: 1024, seed: 500, slots: ['map'], deferred: true}},
      };
      memGroup.add(new RealThree.Mesh(new RealThree.BoxGeometry(), memDup));
      const memHyd = await host.hydrateMaterials(memGroup, null, RealThree, {sync: true});
      assert(
        memHyd === 11 &&
          memMats[9].map !== null &&
          memMats[10].map === null &&
          memDup.map === memMats[0].map,
        `P1-1: 128 MiB RGBA byte cap stops 11th 1024x1024 unique recipe while reusing cached key (hydrated=${memHyd})`,
      );
    }

    // P1-7 + P2: aoMapIntensity: null falls through to aoStrength; non-array slots rejected; >128 TL114 diag
    {
      const aoNull = parse({
        preset: 'brick',
        deferred: true,
        aoMapIntensity: null,
        aoStrength: 0.42,
      });
      assert(
        aoNull !== null && approx(aoNull.aoStrength, 0.42),
        'P1-7: aoMapIntensity: null falls through to aoStrength (0.42)',
      );
      assert(
        parse({preset: 'brick', deferred: true, slots: 'bad'}) === null &&
          parse({preset: 'brick', deferred: true, slots: 42}) === null,
        'P2: rejects non-null non-array slots',
      );
      const bigScene = new Scene();
      const g = new BoxGeometry(1, 1, 1);
      for (let i = 0; i < 130; i++) {
        bigScene.add(
          new Mesh(g, new MeshStandardMaterial({...PT.checkerboard({size: 16, seed: 700 + i})})),
        );
      }
      const diags: Array<{code: string; message: string}> = [];
      sceneToGLB(bigScene, {proceduralTextures: 'defer', diagnosticsOut: diags as any});
      assert(
        diags.some((d) => d.code === 'TL114' && d.message.includes('128')),
        'P2: emits TL114 warning diagnostic when exporting >128 unique deferred recipes',
      );
    }

    // P2a cross-PR integration: textureAnisotropy (ThreeJsView) & maxAnisotropy (three-hydrate)
    {
      const hyd12 = hydrateGLBDataToThree(
        {
          gltf: {
            asset: {version: '2.0'},
            materials: [
              {
                name: 'aniso_12',
                pbrMetallicRoughness: {},
                extras: {xr: {material: {preset: 'asphalt', size: 16, seed: 801, deferred: true}}},
              },
            ],
          },
          bin: new ArrayBuffer(0),
        },
        RealThree,
        {syncProcedural: true, maxAnisotropy: 12},
      );
      await hyd12.proceduralReady;
      assert(
        hyd12.materials[0].map?.anisotropy === 12,
        `P2a: three-hydrate passes maxAnisotropy=12 into deferred procedural textures (got ${hyd12.materials[0].map?.anisotropy})`,
      );
      hyd12.dispose();

      const aMat = new RealThree.MeshStandardMaterial();
      aMat.userData = {xr: {material: {preset: 'asphalt', size: 16, seed: 802, deferred: true}}};
      const aRoot = new RealThree.Group();
      aRoot.add(new RealThree.Mesh(new RealThree.BoxGeometry(), aMat));
      // tslint:disable-next-line:no-any
      const aViewer: any = {
        destroyed: false,
        modelReady: true,
        gltfRoot: aRoot,
        gltf: {materials: []},
        textureAnisotropy: 16,
        procHydrateDone: false,
        deferredProceduralPromise: Promise.resolve(0),
        createdTextures: new Set(),
        renderer: {getMaxAnisotropy: () => 16},
        requestRender: () => {},
        kickDeferredProcedural: (ThreeJsView.prototype as any).kickDeferredProcedural,
        procHydrate: (ThreeJsView.prototype as any).procHydrate,
      };
      await aViewer.kickDeferredProcedural(true);
      assert(
        aMat.map?.anisotropy === 16,
        `P2a: ThreeJsView honors textureAnisotropy=16 beyond old cap of 8 (got ${aMat.map?.anisotropy})`,
      );
    }

    // M1 + M2: default 8x anisotropy in hydrateMaterials & bit-identical deferred roundtrip for M2 knobs
    {
      const host = getSharedRegistry().proceduralMaterialHost;
      assert(Boolean(host), 'proceduralMaterialHost registered for M1/M2 check');
      const defMat = new RealThree.MeshStandardMaterial();
      defMat.userData = {xr: {material: {preset: 'wood', size: 16, seed: 901, deferred: true}}};
      const defRoot = new RealThree.Group();
      defRoot.add(new RealThree.Mesh(new RealThree.BoxGeometry(), defMat));
      await host!.hydrateMaterials(defRoot, null, RealThree, {sync: true});
      assert(
        defMat.map?.anisotropy === 8,
        `M1: proceduralMaterialHost.hydrateMaterials defaults to 8x anisotropy (got ${defMat.map?.anisotropy})`,
      );

      // tslint:disable-next-line:no-any
      const PT = (THREE as any).ProceduralTexture;
      const m2Scene = new Scene();
      const geo = new BoxGeometry(1, 1, 1);
      const m2Specs: Array<[string, string, Record<string, unknown>]> = [
        ['wood_straight', 'wood', {size: 16, seed: 31, grain: 'straight', waviness: 0.1}],
        ['tile_custom', 'stackedTile', {size: 16, seed: 32, groutColor: 0x80848a, groutWidth: 0.06, bevel: 0.9, variation: 0.8}],
        ['fabric_twill', 'fabric', {size: 16, scale: 22, seed: 33, color: 0x3b5b8c, color2: 0xd8d2c5, weave: 'twill', variation: 0.75}],
        ['stucco_calm', 'stucco', {size: 16, seed: 34, color: 0xe6e2da}],
        ['stucco_full_ao', 'stucco', {size: 16, seed: 35, color: 0xe6e2da, aoStrength: 1.0}],
        ['asphalt_var', 'asphalt', {size: 16, seed: 36, variation: 0.9, color2: 0x999ea6}],
      ];
      for (const [nm, pr, opts] of m2Specs) {
        const maps = PT.create(pr, opts);
        m2Scene.add(new Mesh(geo, new MeshStandardMaterial({name: nm, ...maps})));
      }
      const m2Defer = parseGLB(toArrayBuffer(sceneToGLB(m2Scene, {proceduralTextures: 'defer'})));
      configureSecurityLimits({maxTextures: 64});
      let m2Embed: ReturnType<typeof parseGLB>;
      try {
        m2Embed = parseGLB(toArrayBuffer(sceneToGLB(m2Scene)));
      } finally {
        configureSecurityLimits({});
      }
      const m2Hyd = hydrateGLBDataToThree(m2Defer, RealThree, {syncProcedural: true});
      await m2Hyd.proceduralReady;
      let allExact = true;
      for (let i = 0; i < m2Specs.length; i++) {
        const embAlb = glbTextureRgba(m2Embed, m2Embed.gltf.materials[i]?.pbrMetallicRoughness?.baseColorTexture);
        const hydAlb = (m2Hyd.materials[i]?.map?.image as {data?: Uint8Array} | undefined)?.data ?? null;
        if (!bytesEqual(embAlb, hydAlb)) allExact = false;
      }
      assert(
        allExact &&
          approx(m2Hyd.materials[3]?.aoMapIntensity ?? -1, 0.55, 1e-3) &&
          approx(m2Hyd.materials[4]?.aoMapIntensity ?? -1, 1.0, 1e-3) &&
          m2Hyd.materials[0]?.map?.anisotropy === 8,
        'M2: deferred procedural roundtrip preserves wood/tile/fabric/stucco/asphalt knobs & stucco explicit aoStrength=1.0 bit-identically with 8x anisotropy',
      );
      m2Hyd.dispose();
    }

    // Landscape createTree default deferred procedural bark + COLOR_0 vertex AO + per-habit baseTint
    {
      registerPlugin(landscapeKitPlugin);
      // tslint:disable-next-line:no-any
      const L = (THREE as any).Landscape;
      const treeScene = new Scene();
      const oak = L.createTree({habit: 'spreading', height: 8, foliage: false, seed: 17, detail: 'low'});
      oak.name = 'OakTree';
      const pine = L.createTree({habit: 'conifer', height: 9, foliage: false, seed: 19, detail: 'low'});
      pine.name = 'PineTree';
      pine.position.set(5, 0, 0);
      treeScene.add(oak, pine);

      const embGlb = sceneToGLB(treeScene);
      const defGlb = sceneToGLB(treeScene, {proceduralTextures: 'defer'});
      const embParsed = parseGLB(toArrayBuffer(embGlb));
      const defParsed = parseGLB(toArrayBuffer(defGlb));
      assert(
        (embParsed.gltf.images?.length ?? 0) === 3 && (defParsed.gltf.images?.length ?? 0) === 0,
        `createTree default bark emits 3 embed images and 0 defer images (got ${embParsed.gltf.images?.length ?? 0}/${defParsed.gltf.images?.length ?? 0})`,
      );

      const hyd = hydrateGLBDataToThree(defParsed, RealThree, {syncProcedural: true});
      const hCount = await hyd.proceduralReady!;
      assert(hCount >= 2, `createTree deferred bark hydrated both habits (got ${hCount})`);

      // Inspect the actual Trunk meshes on the hydrated scene graph (cloned for vertexColors=true!)
      const oakTrunk = hyd.scene.getObjectByName('OakTree')?.getObjectByName('Trunk') as RealThree.Mesh | undefined;
      const pineTrunk = hyd.scene.getObjectByName('PineTree')?.getObjectByName('Trunk') as RealThree.Mesh | undefined;
      const oakMat = oakTrunk?.material as RealThree.MeshStandardMaterial | undefined;
      const pineMat = pineTrunk?.material as RealThree.MeshStandardMaterial | undefined;
      const expOakColor = new RealThree.Color(0x84705d);
      const expPineColor = new RealThree.Color(0x90664c);
      assert(
        Boolean(
          oakTrunk?.geometry?.getAttribute('color') &&
            pineTrunk?.geometry?.getAttribute('color') &&
            oakMat?.vertexColors === true &&
            pineMat?.vertexColors === true,
        ),
        'Hydrated deferred createTree Trunk preserves COLOR_0 attribute and mat.vertexColors === true',
      );
      assert(
        Boolean(
          oakMat?.map instanceof RealThree.DataTexture &&
            oakMat.normalMap instanceof RealThree.DataTexture &&
            oakMat.roughnessMap instanceof RealThree.DataTexture &&
            oakMat.aoMap === oakMat.roughnessMap &&
            approx(oakMat.aoMapIntensity, 1.0, 1e-4) &&
            oakMat.map === pineMat?.map &&
            oakMat.normalMap === pineMat?.normalMap &&
            oakMat.aoMap === pineMat?.aoMap,
        ),
        'Hydrated deferred createTree Trunk binds map/normalMap/roughnessMap/aoMap and shares single bark DataTexture set across habits',
      );
      assert(
        Boolean(
          oakMat &&
            pineMat &&
            approx(oakMat.color.r, expOakColor.r, 1e-4) &&
            approx(oakMat.color.g, expOakColor.g, 1e-4) &&
            approx(oakMat.color.b, expOakColor.b, 1e-4) &&
            approx(pineMat.color.r, expPineColor.r, 1e-4) &&
            approx(pineMat.color.g, expPineColor.g, 1e-4) &&
            approx(pineMat.color.b, expPineColor.b, 1e-4),
        ),
        'Hydrated deferred createTree Trunk restores distinct per-habit baseTint onto mat.color (not overwritten with white)',
      );
      const embAlbedo = glbTextureRgba(
        embParsed,
        embParsed.gltf.materials[0]?.pbrMetallicRoughness?.baseColorTexture,
      );
      const hydAlbedo = (oakMat?.map?.image as {data?: Uint8Array} | undefined)?.data ?? null;
      assert(
        bytesEqual(embAlbedo, hydAlbedo),
        'Hydrated deferred createTree bark albedo is bit-identical (ΔE = 0) to embed GLB',
      );
      hyd.dispose();
    }
  }

  console.log(`\n📊 P1a Results: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Unhandled error in p1a_deferred_procedural_test:', err);
  process.exit(1);
});
