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
 * @fileoverview Deterministic static + animated USDZ fixture scenes shared by
 * the viewer-slim USD writer split golden tests (`viewer_slim_tier1_test.ts`).
 * Every fixture is built procedurally (no binary assets) and lowered to GLB via
 * `sceneToGLB`, so goldens only depend on the GLB -> USD writer.
 */

import THREE from '../../src/three-author';
import {resetCompilerState} from '../../src/compiler-state';
import {sceneToGLB} from '../../src/three-convert';

/** Returns `[name, glbBytes]` pairs for every USDZ golden fixture. */
// tslint:disable-next-line:no-any
export function buildUsdzFixtures(): Array<[string, Uint8Array, 'static' | 'animated']> {
  const out: Array<[string, Uint8Array, 'static' | 'animated']> = [];
  // tslint:disable-next-line:no-any
  const T = THREE as any;

  // 1. Static: hierarchy, shared-geometry prototypes, vertex colors, textures,
  //    PBR extras, emissive, opacity, shadow-casting spot light + RectAreaLight.
  {
    resetCompilerState();
    const scene = new T.Scene();
    const group = new T.Group();
    group.name = 'Shelf';
    group.position.set(0.5, 0, -1);
    group.rotation.y = 0.3;
    scene.add(group);
    const geo = new T.BoxGeometry(0.5, 0.5, 0.5);
    const mat = new T.MeshStandardMaterial({color: 0x3366cc, roughness: 0.3, metalness: 0.2});
    for (let i = 0; i < 3; i++) {
      const m = new T.Mesh(geo, mat);
      m.name = `Crate_${i}`;
      m.position.set(i * 0.6, 0.25, 0);
      group.add(m);
    }
    const tex = new T.DataTexture(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]), 2, 2);
    tex.needsUpdate = true;
    const texMesh = new T.Mesh(
      new T.SphereGeometry(0.4, 8, 6),
      new T.MeshStandardMaterial({map: tex, emissive: 0x220000, transparent: true, opacity: 0.8}),
    );
    texMesh.name = 'Globe';
    texMesh.position.set(-1, 0.4, 0);
    scene.add(texMesh);
    const vcGeo = new T.PlaneGeometry(1, 1);
    const n = vcGeo.attributes.position.count;
    const cols = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) cols.set([i / n, 0.5, 1 - i / n], i * 3);
    vcGeo.setAttribute('color', new T.BufferAttribute(cols, 3));
    const vc = new T.Mesh(vcGeo, new T.MeshPhysicalMaterial({vertexColors: true, clearcoat: 0.5, ior: 1.4}));
    vc.name = 'Floor';
    vc.rotation.x = -Math.PI / 2;
    scene.add(vc);
    const spot = new T.SpotLight(0xffeedd, 5, 10, Math.PI / 5, 0.3);
    spot.name = 'Key';
    spot.position.set(1, 3, 2);
    spot.castShadow = true;
    scene.add(spot);
    if (T.RectAreaLight) {
      const rect = new T.RectAreaLight(0xffffff, 4, 1.5, 0.5);
      rect.name = 'Softbox';
      rect.position.set(0, 2, 1);
      rect.lookAt(0, 0, 0);
      scene.add(rect);
    }
    scene.userData.xr = {anchor: 'horizontal'};
    out.push(['static_scene', sceneToGLB(scene), 'static']);
  }

  // 2. Skinned 2-bone arm with animated elbow (UsdSkel + SkelAnimation).
  {
    resetCompilerState();
    const scene = new T.Scene();
    const geo = new T.BoxGeometry(0.4, 2.0, 0.4, 1, 6, 1);
    geo.translate(0, 1.0, 0);
    const pos = geo.attributes.position;
    const si = new Uint16Array(pos.count * 4);
    const sw = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      const w1 = Math.max(0, Math.min(1, pos.getY(i) / 2.0));
      si[i * 4] = 0;
      si[i * 4 + 1] = 1;
      sw[i * 4] = 1 - w1;
      sw[i * 4 + 1] = w1;
    }
    geo.setAttribute('skinIndex', new T.BufferAttribute(si, 4));
    geo.setAttribute('skinWeight', new T.BufferAttribute(sw, 4));
    const rootBone = new T.Bone();
    rootBone.name = 'Shoulder';
    const elbow = new T.Bone();
    elbow.name = 'Elbow';
    elbow.position.set(0, 1.0, 0);
    rootBone.add(elbow);
    const mesh = new T.SkinnedMesh(geo, new T.MeshStandardMaterial({color: 0x33aaee, roughness: 0.4}));
    mesh.name = 'ArmMesh';
    mesh.position.set(2, 0, 0);
    mesh.add(rootBone);
    mesh.bind(new T.Skeleton([rootBone, elbow]));
    scene.add(mesh);
    scene.userData.animationDuration = 1.0;
    scene.userData.animationFps = 10;
    out.push([
      'skinned_arm',
      sceneToGLB(scene, {
        animateFn: (t: number) => {
          elbow.rotation.z = t * Math.PI * 0.5;
        },
      }),
      'animated',
    ]);
  }

  // 3. Morph targets with an animated weight track + a static-weight morph mesh.
  {
    resetCompilerState();
    const scene = new T.Scene();
    const geo = new T.BoxGeometry(1, 1, 1);
    const n = geo.attributes.position.count;
    geo.morphAttributes.position = [
      new T.BufferAttribute(new Float32Array(n * 3).fill(0.1), 3),
      new T.BufferAttribute(new Float32Array(n * 3).fill(0.2), 3),
    ];
    geo.morphTargetsRelative = true;
    const cube = new T.Mesh(geo, new T.MeshStandardMaterial({color: 0xffaa00}));
    cube.name = 'Cube';
    cube.updateMorphTargets();
    cube.morphTargetDictionary = {frown: 0, smile: 1};
    scene.add(cube);
    const geo2 = new T.BoxGeometry(0.5, 0.5, 0.5);
    const n2 = geo2.attributes.position.count;
    geo2.morphAttributes.position = [new T.BufferAttribute(new Float32Array(n2 * 3).fill(0.05), 3)];
    geo2.morphTargetsRelative = true;
    const blob = new T.Mesh(geo2, new T.MeshStandardMaterial({color: 0x00ffaa}));
    blob.name = 'Blob';
    blob.position.set(2, 0, 0);
    blob.updateMorphTargets();
    blob.morphTargetInfluences = [0.5];
    scene.add(blob);
    scene.animations = [
      new T.AnimationClip('Face', 1, [
        new T.NumberKeyframeTrack('Cube.morphTargetInfluences[smile]', [0, 1], [0, 1]),
      ]),
    ];
    out.push(['morph_face', sceneToGLB(scene), 'animated']);
  }

  // 4. Node TRS (linear + smooth/cubic + step) animation, visibility and
  //    material color/opacity tracks.
  {
    resetCompilerState();
    const scene = new T.Scene();
    const box = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial({color: 0xff0000}));
    box.name = 'Box';
    scene.add(box);
    const box2 = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial({color: 0x00ff00, transparent: true}));
    box2.name = 'Box2';
    box2.position.set(0, 2, 0);
    scene.add(box2);
    const holder = new T.Group();
    holder.name = 'Holder';
    holder.add(new T.Mesh(new T.SphereGeometry(0.3, 6, 4), new T.MeshStandardMaterial()));
    scene.add(holder);
    scene.animations = [
      new T.AnimationClip('Jumps', 2, [
        new T.VectorKeyframeTrack('Box.position', [0, 1, 2], [0, 0, 0, 1, 0, 0, 0, 2, 0]),
        new T.QuaternionKeyframeTrack('Box.quaternion', [0, 2], [0, 0, 0, 1, 0, 0.7071068, 0, 0.7071068]),
        new T.VectorKeyframeTrack('Box2.scale', [0, 1, 2], [1, 1, 1, 2, 2, 2, 1, 1, 1], T.InterpolateSmooth),
        new T.VectorKeyframeTrack('Holder.position', [0, 1], [0, 0, 0, 0, 1, 0], T.InterpolateDiscrete),
        new T.BooleanKeyframeTrack('Box2.visible', [0, 1, 2], [true, false, true]),
        new T.ColorKeyframeTrack('Box.material.color', [0, 2], [1, 0, 0, 0, 0, 1]),
        new T.NumberKeyframeTrack('Box2.material.opacity', [0, 2], [1, 0.25]),
        new T.ColorKeyframeTrack('Box2.material.emissive', [0, 2], [0, 0, 0, 1, 1, 0]),
      ]),
    ];
    out.push(['trs_material_vis', sceneToGLB(scene), 'animated']);
  }

  // 5+. Extra coverage (Viewer Slim Tier 1 audit): multi-primitive, GPU
  //     instancing, MOZ_lightmap moods, shadow lights (point / directional /
  //     RectAreaLight), invisible nodes, two skins + morph, two clips, light anim.
  const add = (name: string, kind: 'static' | 'animated', build: () => any) => {
    resetCompilerState();
    out.push([name, sceneToGLB(build()), kind]);
  };
  add('multi_prim', 'static', () => {
    const s = new T.Scene();
    const g = new T.BoxGeometry(1, 1, 1);
    g.clearGroups();
    g.addGroup(0, 18, 0);
    g.addGroup(18, 18, 1);
    const m = new T.Mesh(g, [
      new T.MeshStandardMaterial({color: 0xff0000}),
      new T.MeshStandardMaterial({color: 0x00ff00, roughness: 0.2}),
    ]);
    m.name = 'MP';
    s.add(m);
    return s;
  });
  add('instanced', 'static', () => {
    const s = new T.Scene();
    const im = new T.InstancedMesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshStandardMaterial({color: 0x8888ff}), 5);
    const mm = new T.Matrix4();
    for (let i = 0; i < 5; i++) {
      mm.makeTranslation(i * 0.3, 0, 0);
      im.setMatrixAt(i, mm);
    }
    im.name = 'Inst';
    s.add(im);
    return s;
  });
  add('lightmap', 'static', () => {
    const s = new T.Scene();
    const g = new T.PlaneGeometry(1, 1);
    g.setAttribute('uv1', g.attributes.uv.clone());
    const lm = new T.DataTexture(new Uint8Array([200, 200, 200, 255, 100, 100, 100, 255, 50, 50, 50, 255, 255, 255, 255, 255]), 2, 2);
    lm.needsUpdate = true;
    const dusk = new T.DataTexture(new Uint8Array([20, 20, 80, 255, 10, 10, 40, 255, 5, 5, 20, 255, 30, 30, 90, 255]), 2, 2);
    dusk.needsUpdate = true;
    const mat = new T.MeshStandardMaterial({lightMap: lm, lightMapIntensity: 1.5});
    mat.userData.xr = {lightMapMoods: {dusk: {map: dusk, intensity: 0.5}}};
    const m = new T.Mesh(g, mat);
    m.name = 'Baked';
    s.add(m);
    return s;
  });
  add('lights_rect_point', 'static', () => {
    const s = new T.Scene();
    s.add(new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial()));
    const p = new T.PointLight(0xff8800, 3, 5);
    p.castShadow = true;
    p.position.set(1, 2, 0);
    s.add(p);
    if (T.RectAreaLight) {
      const r = new T.RectAreaLight(0xffffff, 2, 1, 1);
      r.position.set(0, 3, 0);
      r.lookAt(0, 0, 0);
      s.add(r);
    }
    const d = new T.DirectionalLight(0xffffff, 1);
    d.castShadow = true;
    d.position.set(3, 3, 3);
    s.add(d);
    return s;
  });
  add('invisible_static', 'static', () => {
    const s = new T.Scene();
    const a = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial());
    a.name = 'Hidden';
    a.visible = false;
    s.add(a);
    const b = new T.Mesh(new T.SphereGeometry(0.5, 6, 4), new T.MeshStandardMaterial());
    b.name = 'Shown';
    s.add(b);
    return s;
  });
  add('skinned_morph_2skins', 'animated', () => {
    const s = new T.Scene();
    for (let k = 0; k < 2; k++) {
      const geo = new T.BoxGeometry(0.4, 2.0, 0.4, 1, 4, 1);
      geo.translate(0, 1, 0);
      const pos = geo.attributes.position;
      const si = new Uint16Array(pos.count * 4);
      const sw = new Float32Array(pos.count * 4);
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i) / 2;
        si.set([0, 1, 2, 3], i * 4);
        const w = [1 - y, y * 0.5, y * 0.3, y * 0.2];
        const t = w.reduce((a, b) => a + b, 0);
        sw.set(w.map((x) => x / t), i * 4);
      }
      geo.setAttribute('skinIndex', new T.BufferAttribute(si, 4));
      geo.setAttribute('skinWeight', new T.BufferAttribute(sw, 4));
      geo.morphAttributes.position = [new T.BufferAttribute(new Float32Array(pos.count * 3).fill(0.05), 3)];
      geo.morphTargetsRelative = true;
      // tslint:disable-next-line:no-any
      const bones: any[] = [];
      // tslint:disable-next-line:no-any
      let parent: any = null;
      for (let b = 0; b < 4; b++) {
        const bone = new T.Bone();
        bone.name = `B${k}_${b}`;
        if (b) bone.position.set(0, 0.5, 0);
        if (parent) parent.add(bone);
        bones.push(bone);
        parent = bone;
      }
      const mesh = new T.SkinnedMesh(geo, new T.MeshStandardMaterial({color: k ? 0xff00ff : 0x00ffff}));
      mesh.name = `Arm${k}`;
      mesh.position.set(k * 2, 0, 0);
      mesh.add(bones[0]);
      mesh.bind(new T.Skeleton(bones));
      mesh.updateMorphTargets();
      mesh.morphTargetInfluences = [0.3];
      s.add(mesh);
    }
    s.animations = [
      new T.AnimationClip('Wave', 1, [
        new T.QuaternionKeyframeTrack('B0_1.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0.3826834, 0.9238795]),
        new T.QuaternionKeyframeTrack('B1_2.quaternion', [0, 0.5, 1], [0, 0, 0, 1, 0.3826834, 0, 0, 0.9238795, 0, 0, 0, 1]),
        new T.NumberKeyframeTrack('Arm0.morphTargetInfluences[0]', [0, 1], [0, 1]),
      ]),
    ];
    return s;
  });
  add('two_clips', 'animated', () => {
    const s = new T.Scene();
    const b = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial());
    b.name = 'B';
    s.add(b);
    s.animations = [
      new T.AnimationClip('A', 1, [new T.VectorKeyframeTrack('B.position', [0, 1], [0, 0, 0, 1, 0, 0])]),
      new T.AnimationClip('C', 2, [new T.VectorKeyframeTrack('B.scale', [0, 2], [1, 1, 1, 2, 2, 2])]),
    ];
    return s;
  });
  // Light tracks have no USD lowering, so the output is static with or without the ext.
  add('light_anim', 'static', () => {
    const s = new T.Scene();
    s.add(new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial()));
    const p = new T.PointLight(0xffffff, 1, 5);
    p.name = 'L';
    p.position.set(0, 2, 0);
    s.add(p);
    s.animations = [
      new T.AnimationClip('Flick', 1, [
        new T.NumberKeyframeTrack('L.intensity', [0, 1], [1, 5]),
        new T.ColorKeyframeTrack('L.color', [0, 1], [1, 1, 1, 1, 0, 0]),
      ]),
    ];
    return s;
  });

  return out;
}

/** FNV-1a 32-bit hash (hex) of `bytes` for compact USDZ / USDA goldens. */
export function fnv1a(bytes: Uint8Array | string): string {
  const b = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) {
    h ^= b[i]!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16).padStart(8, '0')}:${b.length}`;
}
