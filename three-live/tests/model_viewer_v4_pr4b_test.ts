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
 * @fileoverview `<model-viewer>` v4.4.0 parity, PR 4b:
 * `Material.emissiveFactor` and all 9 Khronos PBR Next material extensions
 * (`emissive_strength`, `clearcoat`, `ior`, `sheen`, `transmission`, `volume`,
 * `specular`, `iridescence`, `anisotropy`), lazy `MeshStandardMaterial` →
 * `MeshPhysicalMaterial` upgrade, 12 extension `TextureInfo` slots & color
 * spaces, `exportToGltf` GLB round-trip + `extensionsUsed`, and variant cloning.
 */

import * as THREE from 'three';
import {packGLBDataToArrayBuffer, toGLBData} from '../src/glb-utils';
import {
  Material,
  Model,
  Texture,
  TextureInfo,
  type RGB,
} from '../src/scene-graph';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

function near(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

function rgbNear(a: RGB, b: RGB, eps = 1e-4): boolean {
  return near(a[0], b[0], eps) && near(a[1], b[1], eps) && near(a[2], b[2], eps);
}

function makeUpgradeMaterial() {
  return (m: THREE.MeshStandardMaterial) => {
    const phys = new THREE.MeshPhysicalMaterial();
    THREE.MeshStandardMaterial.prototype.copy.call(phys, m);
    phys.defines = {...(m.defines || {}), STANDARD: '', PHYSICAL: ''};
    phys.sheenRoughness = 0;
    return phys;
  };
}

function makeFakeCanvas(w = 4, h = 4) {
  const pngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  const b64 = Buffer.from(pngBytes).toString('base64');
  return {
    tagName: 'CANVAS',
    width: w,
    height: h,
    getContext: () => ({
      drawImage: () => {},
      createImageData: (cw: number, ch: number) => ({
        data: new Uint8ClampedArray(cw * ch * 4),
      }),
      putImageData: () => {},
    }),
    toBlob: (cb: (b: Blob | null) => void, mime = 'image/png') => {
      cb(new Blob([pngBytes], {type: mime}));
    },
    toDataURL: (mime = 'image/png') => `data:${mime};base64,${b64}`,
  };
}

function makeCanvasTexture(name: string): Texture {
  const canvas = makeFakeCanvas();
  // tslint:disable-next-line:no-any
  const threeTex = new THREE.CanvasTexture(canvas as any);
  threeTex.name = name;
  return new Texture(() => {}, threeTex, {name});
}

async function main(): Promise<void> {
  // 1. Defaults on MeshStandardMaterial (no errors, no physical upgrade on reads/emissive)
  {
    let updates = 0;
    const std = new THREE.MeshStandardMaterial({
      name: 'StdMat',
      color: 0x336699,
      metalness: 0.4,
      roughness: 0.6,
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), std);
    mesh.userData = {__tlGltfMesh: 0, __tlGltfPrim: 0};
    const gltf = {
      asset: {version: '2.0'},
      materials: [{name: 'StdMat'}],
      meshes: [{primitives: [{material: 0}]}],
    };
    const assoc = new Map<object, {materials?: number}>([[std, {materials: 0}]]);
    const model = new Model({
      gltf,
      meshes: [mesh],
      parser: {associations: assoc},
      onUpdate: () => updates++,
      upgradeMaterial: makeUpgradeMaterial(),
    });
    const mat = model.materials[0];
    assert(mat instanceof Material, 'material instance');

    // Default values on MeshStandardMaterial
    assert(rgbNear(mat.emissiveFactor, [0, 0, 0]), 'default emissiveFactor [0,0,0]');
    assert(mat.emissiveStrength === 1, 'default emissiveStrength 1');
    assert(mat.clearcoatFactor === 0, 'default clearcoatFactor 0');
    assert(mat.clearcoatRoughnessFactor === 0, 'default clearcoatRoughnessFactor 0');
    assert(mat.clearcoatNormalScale === 1, 'default clearcoatNormalScale 1');
    assert(mat.ior === 1.5, 'default ior 1.5');
    assert(rgbNear(mat.sheenColorFactor, [0, 0, 0]), 'default sheenColorFactor [0,0,0]');
    assert(mat.sheenRoughnessFactor === 0, 'default sheenRoughnessFactor 0');
    assert(mat.transmissionFactor === 0, 'default transmissionFactor 0');
    assert(mat.thicknessFactor === 0, 'default thicknessFactor 0');
    assert(mat.attenuationDistance === Infinity, 'default attenuationDistance Infinity');
    assert(rgbNear(mat.attenuationColor, [1, 1, 1]), 'default attenuationColor [1,1,1]');
    assert(mat.specularFactor === 1, 'default specularFactor 1');
    assert(rgbNear(mat.specularColorFactor, [1, 1, 1]), 'default specularColorFactor [1,1,1]');
    assert(mat.iridescenceFactor === 0, 'default iridescenceFactor 0');
    assert(mat.iridescenceIor === 1.3, 'default iridescenceIor 1.3');
    assert(mat.iridescenceThicknessMinimum === 100, 'default iridescenceThicknessMinimum 100');
    assert(mat.iridescenceThicknessMaximum === 400, 'default iridescenceThicknessMaximum 400');
    assert(mat.anisotropyStrength === 0, 'default anisotropyStrength 0');
    assert(mat.anisotropyRotation === 0, 'default anisotropyRotation 0');

    // Core emissive + emissiveStrength work WITHOUT upgrading MeshStandardMaterial
    mat.setEmissiveFactor([0.2, 0.5, 0.8]);
    assert(rgbNear(mat.emissiveFactor, [0.2, 0.5, 0.8]), 'setEmissiveFactor RGB array');
    mat.setEmissiveFactor('#ff0000');
    assert(rgbNear(mat.emissiveFactor, [1, 0, 0]), 'setEmissiveFactor CSS hex');
    mat.setEmissiveFactor('rgb(0, 255, 0)');
    assert(rgbNear(mat.emissiveFactor, [0, 1, 0]), 'setEmissiveFactor CSS rgb()');
    mat.setEmissiveStrength(4.5);
    assert(near(mat.emissiveStrength, 4.5), 'setEmissiveStrength 4.5');
    assert(mesh.material === std, 'emissive edits keep MeshStandardMaterial');
    assert(updates === 4, 'updates fired for emissive edits');

    // Invalid emissive inputs ignored
    const prevUp = updates;
    mat.setEmissiveFactor([NaN, 0, 0]);
    mat.setEmissiveFactor([1, 2] as unknown as RGB);
    mat.setEmissiveFactor('');
    mat.setEmissiveStrength(NaN);
    mat.setEmissiveStrength(-2);
    mat.setEmissiveStrength(Infinity);
    assert(rgbNear(mat.emissiveFactor, [0, 1, 0]), 'invalid emissiveFactor ignored');
    assert(near(mat.emissiveStrength, 4.5), 'invalid emissiveStrength ignored');
    assert(updates === prevUp, 'invalid emissive edits do not trigger render');

    // First physical setter upgrades MeshStandardMaterial -> MeshPhysicalMaterial in place
    mat.setClearcoatFactor(0.75);
    const upgraded = mesh.material as THREE.MeshPhysicalMaterial;
    assert(upgraded !== std, 'mesh.material replaced on physical upgrade');
    assert(upgraded.isMeshPhysicalMaterial === true, 'upgraded to MeshPhysicalMaterial');
    assert(
      upgraded.defines?.PHYSICAL === '' && upgraded.defines?.STANDARD === '',
      'upgraded MeshPhysicalMaterial preserves PHYSICAL and STANDARD shader defines',
    );
    assert(near(upgraded.clearcoat, 0.75) && near(mat.clearcoatFactor, 0.75), 'clearcoat applied');
    assert(near(upgraded.metalness, 0.4) && near(upgraded.roughness, 0.6), 'PBR factors preserved');
    assert(near(upgraded.emissiveIntensity, 4.5), 'emissiveIntensity preserved');
    assert(assoc.get(upgraded)?.materials === 0, 'parser.associations preserved across upgrade');
    assert(upgraded.sheen === 0, 'sheen stays 0 on clearcoat-only upgrade');

    // Export of clearcoat-only material must NOT emit KHR_materials_sheen
    const exp1 = await model.exportToGltf(gltf, undefined);
    assert(
      Boolean(exp1.gltf.materials[0].extensions?.KHR_materials_clearcoat),
      'clearcoat exported',
    );
    assert(
      !exp1.gltf.materials[0].extensions?.KHR_materials_sheen,
      'clearcoat-only material does NOT spuriously emit KHR_materials_sheen',
    );
    assert(
      exp1.gltf.extensionsUsed.includes('KHR_materials_clearcoat') &&
        exp1.gltf.extensionsUsed.includes('KHR_materials_emissive_strength') &&
        !exp1.gltf.extensionsUsed.includes('KHR_materials_sheen'),
      'extensionsUsed exact for clearcoat + emissive_strength',
    );
  }

  // 2. MeshBasicMaterial (unlit) is NOT upgraded, gets no expando props, and emits no extension JSON
  {
    let unlitUpdates = 0;
    const unlit = new THREE.MeshBasicMaterial({color: 0xffffff});
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), unlit);
    const gltf = {asset: {version: '2.0'}, materials: [{name: 'Unlit', extensions: {KHR_materials_unlit: {}}}]};
    const model = new Model({
      gltf,
      meshes: [mesh],
      gltfMaterials: [unlit],
      onUpdate: () => unlitUpdates++,
      upgradeMaterial: makeUpgradeMaterial(),
    });
    const m = model.materials[0];
    m.setClearcoatFactor(0.5);
    m.setIor(1.8);
    m.setEmissiveFactor([1, 0, 0]);
    m.setEmissiveStrength(3);
    const tex = makeCanvasTexture('unlit_cc');
    m.clearcoatTexture.setTexture(tex);
    assert(mesh.material === unlit, 'MeshBasicMaterial not upgraded');
    // tslint:disable-next-line:no-any
    assert((unlit as any).clearcoat === undefined && (unlit as any).ior === undefined && (unlit as any).clearcoatMap === undefined, 'MeshBasicMaterial receives zero expando extension properties');
    assert(m.clearcoatFactor === 0 && m.ior === 1.5, 'MeshBasicMaterial getters return glTF defaults');
    const expUnlit = await model.exportToGltf(gltf, undefined);
    assert(
      !expUnlit.gltf.materials[0].extensions?.KHR_materials_clearcoat &&
        !expUnlit.gltf.materials[0].extensions?.KHR_materials_ior &&
        !expUnlit.gltf.materials[0].extensions?.KHR_materials_emissive_strength &&
        Boolean(expUnlit.gltf.materials[0].extensions?.KHR_materials_unlit),
      'MeshBasicMaterial does not emit physical/emissive extensions on export',
    );
    assert(unlitUpdates === 0, 'physical/emissive setters and extension textures on unlit do not trigger renders');
  }

  // 3. All 9 extensions: getters, setters, CSS colors, clamping, invalid guards, and 12 TextureInfo slots
  {
    let updates = 0;
    const phys = new THREE.MeshPhysicalMaterial({name: 'FullPhys'});
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), phys);
    mesh.userData = {__tlGltfMesh: 0, __tlGltfPrim: 0};
    const baseGltf = {
      asset: {version: '2.0'},
      materials: [{name: 'FullPhys'}],
      meshes: [{primitives: [{material: 0}]}],
    };
    const model = new Model({
      gltf: baseGltf,
      meshes: [mesh],
      gltfMaterials: [phys],
      onUpdate: () => updates++,
      upgradeMaterial: makeUpgradeMaterial(),
    });
    const mat = model.materials[0];

    // Clearcoat
    mat.setClearcoatFactor(0.9);
    mat.setClearcoatRoughnessFactor(0.2);
    mat.setClearcoatNormalScale(0.65);
    assert(near(mat.clearcoatFactor, 0.9) && near(phys.clearcoat, 0.9), 'clearcoatFactor');
    assert(near(mat.clearcoatRoughnessFactor, 0.2), 'clearcoatRoughnessFactor');
    assert(
      near(mat.clearcoatNormalScale, 0.65) &&
        near(phys.clearcoatNormalScale.x, 0.65) &&
        near(phys.clearcoatNormalScale.y, 0.65),
      'clearcoatNormalScale maps to Vector2(v, v)',
    );
    // Clamping [0, 1] and NaN guards
    mat.setClearcoatFactor(2.0);
    assert(mat.clearcoatFactor === 1, 'clearcoatFactor clamped to 1');
    mat.setClearcoatFactor(-0.5);
    assert(mat.clearcoatFactor === 0, 'clearcoatFactor clamped to 0');
    mat.setClearcoatFactor(0.9);
    mat.setClearcoatFactor(NaN);
    assert(near(mat.clearcoatFactor, 0.9), 'clearcoatFactor ignores NaN');

    // IOR
    mat.setIor(1.8);
    assert(near(mat.ior, 1.8) && near(phys.ior, 1.8), 'ior');
    mat.setIor(-1);
    mat.setIor(NaN);
    assert(near(mat.ior, 1.8), 'ior ignores negative/NaN');

    // Sheen
    mat.setSheenColorFactor('#0000ff');
    assert(rgbNear(mat.sheenColorFactor, [0, 0, 1]) && phys.sheen === 1, 'sheenColorFactor CSS + sheen=1');
    mat.setSheenColorFactor([0.8, 0.3, 0.2]);
    assert(rgbNear(mat.sheenColorFactor, [0.8, 0.3, 0.2]), 'sheenColorFactor RGB');
    mat.setSheenRoughnessFactor(0.45);
    assert(near(mat.sheenRoughnessFactor, 0.45), 'sheenRoughnessFactor');

    // Transmission
    mat.setTransmissionFactor(0.85);
    assert(near(mat.transmissionFactor, 0.85) && near(phys.transmission, 0.85), 'transmissionFactor');

    // Volume
    mat.setThicknessFactor(1.4);
    mat.setAttenuationDistance(3.25);
    mat.setAttenuationColor('#00ff00');
    assert(near(mat.thicknessFactor, 1.4), 'thicknessFactor');
    assert(near(mat.attenuationDistance, 3.25), 'attenuationDistance finite');
    assert(rgbNear(mat.attenuationColor, [0, 1, 0]), 'attenuationColor CSS');
    mat.setAttenuationDistance(0);
    mat.setAttenuationDistance(-5);
    mat.setAttenuationDistance(NaN);
    assert(near(mat.attenuationDistance, 3.25), 'attenuationDistance rejects <=0 & NaN');
    mat.setAttenuationDistance(Infinity);
    assert(mat.attenuationDistance === Infinity, 'attenuationDistance accepts Infinity');
    mat.setAttenuationDistance(3.25);
    mat.setAttenuationColor([0.2, 0.7, 0.5]);
    assert(rgbNear(mat.attenuationColor, [0.2, 0.7, 0.5]), 'attenuationColor RGB');

    // Specular
    mat.setSpecularFactor(0.6);
    mat.setSpecularColorFactor('#ff0000');
    assert(near(mat.specularFactor, 0.6) && near(phys.specularIntensity, 0.6), 'specularFactor');
    assert(rgbNear(mat.specularColorFactor, [1, 0, 0]), 'specularColorFactor CSS');
    mat.setSpecularColorFactor([0.7, 0.8, 0.9]);
    assert(rgbNear(mat.specularColorFactor, [0.7, 0.8, 0.9]), 'specularColorFactor RGB');

    // Iridescence
    mat.setIridescenceFactor(0.75);
    mat.setIridescenceIor(1.45);
    mat.setIridescenceThicknessMinimum(150);
    mat.setIridescenceThicknessMaximum(550);
    assert(near(mat.iridescenceFactor, 0.75), 'iridescenceFactor');
    assert(near(mat.iridescenceIor, 1.45), 'iridescenceIor');
    assert(near(mat.iridescenceThicknessMinimum, 150), 'iridescenceThicknessMinimum');
    assert(near(mat.iridescenceThicknessMaximum, 550), 'iridescenceThicknessMaximum');
    mat.setIridescenceThicknessMinimum(-10);
    mat.setIridescenceThicknessMaximum(NaN);
    assert(near(mat.iridescenceThicknessMinimum, 150), 'iridescenceThicknessMinimum rejects <0');
    assert(near(mat.iridescenceThicknessMaximum, 550), 'iridescenceThicknessMaximum rejects NaN');

    // Anisotropy
    mat.setAnisotropyStrength(0.65);
    mat.setAnisotropyRotation(-0.785);
    assert(near(mat.anisotropyStrength, 0.65) && near(phys.anisotropy, 0.65), 'anisotropyStrength');
    assert(near(mat.anisotropyRotation, -0.785) && near(phys.anisotropyRotation, -0.785), 'anisotropyRotation negative');

    // Emissive + EmissiveStrength
    mat.setEmissiveFactor([0.3, 0.6, 0.9]);
    mat.setEmissiveStrength(2.75);

    // All 12 extension TextureInfo slots + colorSpace verification
    const slotChecks: ReadonlyArray<readonly [keyof Material, string, string]> = [
      ['clearcoatTexture', 'clearcoatMap', ''],
      ['clearcoatRoughnessTexture', 'clearcoatRoughnessMap', ''],
      ['clearcoatNormalTexture', 'clearcoatNormalMap', ''],
      ['sheenColorTexture', 'sheenColorMap', 'srgb'],
      ['sheenRoughnessTexture', 'sheenRoughnessMap', ''],
      ['transmissionTexture', 'transmissionMap', ''],
      ['thicknessTexture', 'thicknessMap', ''],
      ['specularTexture', 'specularIntensityMap', ''],
      ['specularColorTexture', 'specularColorMap', 'srgb'],
      ['iridescenceTexture', 'iridescenceMap', ''],
      ['iridescenceThicknessTexture', 'iridescenceThicknessMap', ''],
      ['anisotropyTexture', 'anisotropyMap', ''],
    ];

    // Confirm specularColorTexture is DISTINCT from sheenColorTexture (fixes upstream typo)
    assert(
      mat.specularColorTexture !== mat.sheenColorTexture,
      'specularColorTexture is distinct from sheenColorTexture',
    );

    // Provide fake document.createElement('canvas') for Node exportToGltf PNG embedding
    // tslint:disable-next-line:no-any
    const prevDoc = (globalThis as any).document;
    // tslint:disable-next-line:no-any
    (globalThis as any).document = {createElement: () => makeFakeCanvas()};
    try {
      for (const [apiProp, threeProp, expectedCS] of slotChecks) {
        const ti = mat[apiProp] as TextureInfo;
        assert(ti instanceof TextureInfo, `${String(apiProp)} is TextureInfo`);
        assert(ti.texture === null, `${String(apiProp)} initially null`);
        const tex = makeCanvasTexture(`tex_${String(apiProp)}`);
        tex.sampler.setScale({u: 2, v: 3});
        ti.setTexture(tex);
        assert(ti.texture === tex, `${String(apiProp)} setTexture binds texture`);
        // tslint:disable-next-line:no-any
        assert((phys as any)[threeProp] === tex._t, `${String(apiProp)} sets phys.${threeProp}`);
        assert(
          tex._t.colorSpace === expectedCS,
          `${String(apiProp)} colorSpace=${JSON.stringify(tex._t.colorSpace)} expected ${JSON.stringify(expectedCS)}`,
        );
      }

      // Export to glTF + pack/unpack GLB round-trip
      const exported = await model.exportToGltf(baseGltf, undefined);
      const glbBuf = packGLBDataToArrayBuffer({gltf: exported.gltf, bin: exported.bin});
      const reparsed = toGLBData(glbBuf);
      const em = reparsed.gltf.materials[0];
      const ex = em.extensions;

      assert(rgbNear(em.emissiveFactor, [0.3, 0.6, 0.9]), 'export emissiveFactor');
      assert(near(ex.KHR_materials_emissive_strength.emissiveStrength, 2.75), 'export emissiveStrength');
      assert(near(ex.KHR_materials_clearcoat.clearcoatFactor, 0.9), 'export clearcoatFactor');
      assert(near(ex.KHR_materials_clearcoat.clearcoatRoughnessFactor, 0.2), 'export clearcoatRoughnessFactor');
      assert(typeof ex.KHR_materials_clearcoat.clearcoatTexture?.index === 'number', 'export clearcoatTexture');
      assert(typeof ex.KHR_materials_clearcoat.clearcoatRoughnessTexture?.index === 'number', 'export clearcoatRoughnessTexture');
      assert(
        typeof ex.KHR_materials_clearcoat.clearcoatNormalTexture?.index === 'number' &&
          near(ex.KHR_materials_clearcoat.clearcoatNormalTexture.scale, 0.65),
        'export clearcoatNormalTexture + scale',
      );
      assert(
        ex.KHR_materials_clearcoat.clearcoatTexture.extensions?.KHR_texture_transform?.scale?.[0] === 2,
        'export KHR_texture_transform on extension texture',
      );
      assert(near(ex.KHR_materials_ior.ior, 1.8), 'export ior');
      assert(rgbNear(ex.KHR_materials_sheen.sheenColorFactor, [0.8, 0.3, 0.2]), 'export sheenColorFactor');
      assert(near(ex.KHR_materials_sheen.sheenRoughnessFactor, 0.45), 'export sheenRoughnessFactor');
      assert(typeof ex.KHR_materials_sheen.sheenColorTexture?.index === 'number', 'export sheenColorTexture');
      assert(typeof ex.KHR_materials_sheen.sheenRoughnessTexture?.index === 'number', 'export sheenRoughnessTexture');
      assert(near(ex.KHR_materials_transmission.transmissionFactor, 0.85), 'export transmissionFactor');
      assert(typeof ex.KHR_materials_transmission.transmissionTexture?.index === 'number', 'export transmissionTexture');
      assert(near(ex.KHR_materials_volume.thicknessFactor, 1.4), 'export thicknessFactor');
      assert(near(ex.KHR_materials_volume.attenuationDistance, 3.25), 'export attenuationDistance');
      assert(rgbNear(ex.KHR_materials_volume.attenuationColor, [0.2, 0.7, 0.5]), 'export attenuationColor');
      assert(typeof ex.KHR_materials_volume.thicknessTexture?.index === 'number', 'export thicknessTexture');
      assert(near(ex.KHR_materials_specular.specularFactor, 0.6), 'export specularFactor');
      assert(rgbNear(ex.KHR_materials_specular.specularColorFactor, [0.7, 0.8, 0.9]), 'export specularColorFactor');
      assert(typeof ex.KHR_materials_specular.specularTexture?.index === 'number', 'export specularTexture');
      assert(typeof ex.KHR_materials_specular.specularColorTexture?.index === 'number', 'export specularColorTexture');
      assert(near(ex.KHR_materials_iridescence.iridescenceFactor, 0.75), 'export iridescenceFactor');
      assert(near(ex.KHR_materials_iridescence.iridescenceIor, 1.45), 'export iridescenceIor');
      assert(near(ex.KHR_materials_iridescence.iridescenceThicknessMinimum, 150), 'export iridescenceThicknessMinimum');
      assert(near(ex.KHR_materials_iridescence.iridescenceThicknessMaximum, 550), 'export iridescenceThicknessMaximum');
      assert(typeof ex.KHR_materials_iridescence.iridescenceTexture?.index === 'number', 'export iridescenceTexture');
      assert(typeof ex.KHR_materials_iridescence.iridescenceThicknessTexture?.index === 'number', 'export iridescenceThicknessTexture');
      assert(near(ex.KHR_materials_anisotropy.anisotropyStrength, 0.65), 'export anisotropyStrength');
      assert(near(ex.KHR_materials_anisotropy.anisotropyRotation, -0.785), 'export anisotropyRotation');
      assert(typeof ex.KHR_materials_anisotropy.anisotropyTexture?.index === 'number', 'export anisotropyTexture');

      const expectedExts = [
        'KHR_materials_emissive_strength',
        'KHR_materials_clearcoat',
        'KHR_materials_ior',
        'KHR_materials_sheen',
        'KHR_materials_transmission',
        'KHR_materials_volume',
        'KHR_materials_specular',
        'KHR_materials_iridescence',
        'KHR_materials_anisotropy',
        'KHR_texture_transform',
      ];
      for (const e of expectedExts) {
        assert(
          reparsed.gltf.extensionsUsed.includes(e),
          `extensionsUsed includes ${e}`,
        );
      }

      // Cloned variant material inherits all extensions + textures & mutates independently
      const cloned = model.createMaterialInstanceForVariant(0, 'ClonePhys', 'V2', false);
      assert(cloned !== null, 'variant clone created');
      assert(near(cloned!.clearcoatFactor, 0.9), 'clone inherits clearcoatFactor');
      assert(near(cloned!.ior, 1.8), 'clone inherits ior');
      assert(rgbNear(cloned!.sheenColorFactor, [0.8, 0.3, 0.2]), 'clone inherits sheenColorFactor');
      assert(cloned!.clearcoatTexture.texture !== null, 'clone inherits clearcoatTexture');
      assert(cloned!.anisotropyTexture.texture !== null, 'clone inherits anisotropyTexture');
      cloned!.setIor(2.2);
      assert(near(cloned!.ior, 2.2) && near(mat.ior, 1.8), 'clone mutation isolated from original');

      // Resetting attenuationDistance to Infinity omits it on export; clearing textures & resetting prunes extensionsUsed
      mat.setAttenuationDistance(Infinity);
      mat.setIor(1.5);
      cloned!.setIor(1.5);
      for (const [apiProp] of slotChecks) {
        (mat[apiProp] as TextureInfo).setTexture(null);
      }
      assert(phys.clearcoatMap === null && phys.anisotropyMap === null, 'setTexture(null) clears Three.js maps');
      const exp2 = await model.exportToGltf(reparsed.gltf, reparsed.bin);
      assert(
        exp2.gltf.materials[0].extensions?.KHR_materials_volume?.attenuationDistance === undefined,
        'attenuationDistance=Infinity omitted from exported KHR_materials_volume',
      );
      assert(
        !exp2.gltf.materials[0].extensions?.KHR_materials_ior &&
          !exp2.gltf.extensionsUsed.includes('KHR_materials_ior'),
        'reset KHR_materials_ior pruned from material & extensionsUsed',
      );
    } finally {
      // tslint:disable-next-line:no-any
      (globalThis as any).document = prevDoc;
    }
  }

  // 4. Unloaded lazy material throws on extension access until ensureLoaded()
  {
    const lazyMat = new THREE.MeshPhysicalMaterial({name: 'Lazy'});
    lazyMat.ior = 1.9;
    const model = new Model({
      gltf: {asset: {version: '2.0'}, materials: [{name: 'Lazy'}]},
      meshes: [],
      parser: {getDependency: async () => lazyMat},
      onUpdate: () => {},
    });
    const m = model.materials[0];
    let threw = false;
    try { void m.ior; } catch { threw = true; }
    assert(threw, 'unloaded material throws on extension getter');
    threw = false;
    try { m.setClearcoatFactor(0.5); } catch { threw = true; }
    assert(threw, 'unloaded material throws on extension setter');
    threw = false;
    try { void m.clearcoatTexture; } catch { threw = true; }
    assert(threw, 'unloaded material throws on extension texture getter');
    await m.ensureLoaded();
    assert(near(m.ior, 1.9), 'loaded lazy material returns ior');
  }

  // 5. Legacy Three.js iridescenceThicknessRange fallback (for older external bundler versions)
  {
    // tslint:disable-next-line:no-any
    const legacyMock: any = {
      name: 'Legacy',
      isMeshPhysicalMaterial: true,
      iridescenceThicknessRange: [120, 480],
      needsUpdate: false,
    };
    const m = new Material(
      {onUpdate: () => {}}, 0, true, new Map(), new Set([legacyMock]), 'Legacy', () => null,
    );
    assert(m.iridescenceThicknessMinimum === 120, 'legacy iridescenceThicknessRange[0] read');
    assert(m.iridescenceThicknessMaximum === 480, 'legacy iridescenceThicknessRange[1] read');
    m.setIridescenceThicknessMinimum(200);
    m.setIridescenceThicknessMaximum(600);
    assert(
      legacyMock.iridescenceThicknessRange[0] === 200 &&
        legacyMock.iridescenceThicknessRange[1] === 600,
      'legacy iridescenceThicknessRange write fallback',
    );
  }

  // 6. Multi-material mesh ([std0, std1]) upgrade replaces only target slot & keeps findMaterialForThreeMaterial working
  {
    const std0 = new THREE.MeshStandardMaterial({name: 'Slot0'});
    const std1 = new THREE.MeshStandardMaterial({name: 'Slot1'});
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), [std0, std1]);
    const model = new Model({
      gltf: {asset: {version: '2.0'}, materials: [{name: 'Slot0'}, {name: 'Slot1'}]},
      meshes: [mesh],
      gltfMaterials: [std0, std1],
      onUpdate: () => {},
      upgradeMaterial: makeUpgradeMaterial(),
    });
    model.materials[1].setIor(1.9);
    const mats = mesh.material as THREE.Material[];
    assert(mats[0] === std0, 'multi-material mesh leaves untouched slot 0 as MeshStandardMaterial');
    assert(
      mats[1] !== std1 && (mats[1] as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial === true,
      'multi-material mesh upgrades slot 1 to MeshPhysicalMaterial',
    );
    assert(
      (mats[1] as THREE.MeshPhysicalMaterial).defines?.PHYSICAL === '',
      'multi-material upgraded slot has PHYSICAL define',
    );
    assert(
      model.findMaterialForThreeMaterial(mats[1]) === model.materials[1],
      'findMaterialForThreeMaterial resolves upgraded multi-material slot',
    );
  }

  // 7. Variant switch + material upgrade + findMaterialForThreeMaterial(upgraded)
  {
    const std0 = new THREE.MeshStandardMaterial({name: 'Base'});
    const std1 = new THREE.MeshStandardMaterial({name: 'Alt'});
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), std0);
    mesh.userData = {__tlGltfMesh: 0, __tlGltfPrim: 0};
    const gltf = {
      asset: {version: '2.0'},
      extensions: {KHR_materials_variants: {variants: [{name: 'V1'}]}},
      materials: [{name: 'Base'}, {name: 'Alt'}],
      meshes: [{
        primitives: [{
          material: 0,
          extensions: {KHR_materials_variants: {mappings: [{material: 1, variants: [0]}]}},
        }],
      }],
    };
    const model = new Model({
      gltf,
      meshes: [mesh],
      gltfMaterials: [std0, std1],
      onUpdate: () => {},
      upgradeMaterial: makeUpgradeMaterial(),
    });
    assert(model.switchVariant('V1') === true, 'switchVariant to V1');
    assert(mesh.material === std1, 'mesh switched to Alt');
    model.materials[1].setTransmissionFactor(0.7);
    const upAlt = mesh.material as THREE.MeshPhysicalMaterial;
    assert(upAlt !== std1 && upAlt.isMeshPhysicalMaterial === true, 'active variant material upgraded in place');
    assert(model.findMaterialForThreeMaterial(upAlt) === model.materials[1], 'findMaterialForThreeMaterial resolves upgraded variant');
  }

  // 8. Post-clone mutation of original material does NOT leak into cloned variant; pre-clone texture deletion does NOT resurrect
  {
    const baseTex = new THREE.Texture();
    const std0 = new THREE.MeshStandardMaterial({name: 'Orig', map: baseTex});
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), std0);
    mesh.userData = {__tlGltfMesh: 0, __tlGltfPrim: 0};
    const gltf = {
      asset: {version: '2.0'},
      textures: [{source: 0}],
      images: [{uri: 'a.png'}],
      materials: [{name: 'Orig', pbrMetallicRoughness: {baseColorTexture: {index: 0}}}],
      meshes: [{primitives: [{material: 0}]}],
    };
    const assoc = new Map<object, {materials?: number; textures?: number}>([
      [std0, {materials: 0}],
      [baseTex, {textures: 0}],
    ]);
    const model = new Model({
      gltf,
      meshes: [mesh],
      parser: {associations: assoc},
      onUpdate: () => {},
      upgradeMaterial: makeUpgradeMaterial(),
    });
    // Delete texture BEFORE cloning
    model.materials[0].pbrMetallicRoughness.baseColorTexture.setTexture(null);
    const clone = model.createMaterialInstanceForVariant(0, 'CloneClean', 'CleanVar', false)!;
    assert(clone !== null, 'clone created after texture deletion');
    // Mutate original AFTER cloning (should NOT leak into clone on export!)
    model.materials[0].setClearcoatFactor(0.95);
    model.materials[0].setEmissiveFactor([1, 0.2, 0.1]);

    const exp = await model.exportToGltf(gltf, undefined);
    assert(
      exp.gltf.materials[0].extensions?.KHR_materials_clearcoat?.clearcoatFactor === 0.95,
      'original material exports post-clone clearcoat',
    );
    assert(
      !exp.gltf.materials[1].extensions?.KHR_materials_clearcoat &&
        !exp.gltf.materials[1].emissiveFactor,
      'post-clone original mutations do NOT leak into cloned variant on export',
    );
    assert(
      exp.gltf.materials[1].pbrMetallicRoughness?.baseColorTexture === undefined,
      'pre-clone baseColorTexture deletion is NOT resurrected on cloned variant export',
    );
  }

  // 9. Clearcoat-only MeshPhysicalMaterial (sheen=0, sheenRoughness=1): sheenRoughnessFactor===0,
  //    setSheenColorFactor keeps sheenRoughnessFactor===0, and resetting sheen prunes KHR_materials_sheen
  {
    const phys = new THREE.MeshPhysicalMaterial({name: 'CCOnly', clearcoat: 0.5});
    assert(phys.sheen === 0 && phys.sheenRoughness === 1, 'Three.js default clearcoat-only has sheen=0, sheenRoughness=1');
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), phys);
    const gltf = {
      asset: {version: '2.0'},
      extensionsUsed: ['KHR_materials_clearcoat'],
      materials: [{name: 'CCOnly', extensions: {KHR_materials_clearcoat: {clearcoatFactor: 0.5}}}],
    };
    const model = new Model({gltf, meshes: [mesh], gltfMaterials: [phys], onUpdate: () => {}});
    const m = model.materials[0];
    assert(m.sheenRoughnessFactor === 0, 'clearcoat-only MeshPhysicalMaterial reports sheenRoughnessFactor === 0');
    m.setSheenColorFactor([1, 0, 0]);
    assert(
      phys.sheen === 1 && m.sheenRoughnessFactor === 0 && phys.sheenRoughness === 0,
      'setSheenColorFactor activates sheen=1 while keeping sheenRoughnessFactor === 0',
    );
    const expOn = await model.exportToGltf(gltf, undefined);
    assert(
      Boolean(expOn.gltf.materials[0].extensions?.KHR_materials_sheen) &&
        expOn.gltf.extensionsUsed.includes('KHR_materials_sheen'),
      'KHR_materials_sheen emitted while active',
    );
    // Reset sheen color back to [0,0,0] (roughness is already 0, no sheen textures) -> prunes KHR_materials_sheen!
    m.setSheenColorFactor([0, 0, 0]);
    const expOff = await model.exportToGltf(expOn.gltf, undefined);
    assert(
      !expOff.gltf.materials[0].extensions?.KHR_materials_sheen &&
        !expOff.gltf.extensionsUsed.includes('KHR_materials_sheen'),
      'resetting sheen back to defaults prunes KHR_materials_sheen from material & extensionsUsed',
    );
  }

  // 10. 2-material extensionsUsed & extensionsRequired pruning + deleting empty arrays + preserving unmutated material extensions
  {
    const p0 = new THREE.MeshPhysicalMaterial({name: 'M0', clearcoat: 0.6});
    const p1 = new THREE.MeshPhysicalMaterial({name: 'M1', clearcoat: 0.8});
    const unmutated = new THREE.MeshStandardMaterial({name: 'M2'});
    const gltf = {
      asset: {version: '2.0'},
      extensionsUsed: ['KHR_materials_clearcoat', 'KHR_materials_ior'],
      extensionsRequired: ['KHR_materials_clearcoat'],
      materials: [
        {name: 'M0', extensions: {KHR_materials_clearcoat: {clearcoatFactor: 0.6}}},
        {name: 'M1', extensions: {KHR_materials_clearcoat: {clearcoatFactor: 0.8}}},
        {name: 'M2', extensions: {KHR_materials_ior: {ior: 1.7}}},
      ],
    };
    const model = new Model({gltf, meshes: [], gltfMaterials: [p0, p1, unmutated], onUpdate: () => {}});
    // Drop clearcoat on M0 only -> M1 still uses it, so extensionsUsed & extensionsRequired keep it
    model.materials[0].setClearcoatFactor(0);
    const expA = await model.exportToGltf(gltf, undefined);
    assert(
      !expA.gltf.materials[0].extensions?.KHR_materials_clearcoat &&
        expA.gltf.materials[1].extensions?.KHR_materials_clearcoat?.clearcoatFactor === 0.8 &&
        expA.gltf.extensionsUsed.includes('KHR_materials_clearcoat') &&
        expA.gltf.extensionsRequired.includes('KHR_materials_clearcoat'),
      '2-material export retains KHR_materials_clearcoat while M1 still uses it',
    );
    assert(
      expA.gltf.materials[2].extensions?.KHR_materials_ior?.ior === 1.7,
      'unmutated material pre-existing KHR_materials_ior preserved untouched',
    );
    // Drop clearcoat on M1 too -> extensionsRequired becomes empty and is deleted; KHR_materials_clearcoat pruned from extensionsUsed
    model.materials[1].setClearcoatFactor(0);
    const expB = await model.exportToGltf(expA.gltf, undefined);
    assert(
      !expB.gltf.extensionsUsed.includes('KHR_materials_clearcoat') &&
        expB.gltf.extensionsUsed.includes('KHR_materials_ior') &&
        expB.gltf.extensionsRequired === undefined,
      'empty extensionsRequired deleted and KHR_materials_clearcoat pruned once both materials drop it',
    );
    // Also verify empty extensionsUsed is deleted when all managed extensions are removed
    const pOnly = new THREE.MeshPhysicalMaterial({name: 'Only', ior: 1.8});
    const gltfOnly = {
      asset: {version: '2.0'},
      extensionsUsed: ['KHR_materials_ior'],
      materials: [{name: 'Only', extensions: {KHR_materials_ior: {ior: 1.8}}}],
    };
    const mOnly = new Model({gltf: gltfOnly, meshes: [], gltfMaterials: [pOnly], onUpdate: () => {}});
    mOnly.materials[0].setIor(1.5);
    const expEmpty = await mOnly.exportToGltf(gltfOnly, undefined);
    assert(expEmpty.gltf.extensionsUsed === undefined, 'empty extensionsUsed array deleted per glTF 2.0 schema');
  }

  console.log(`PR 4b Material Extensions tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
