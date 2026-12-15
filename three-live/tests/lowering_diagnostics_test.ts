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
  auditSceneForLowering,
  getLastConversionDiagnostics,
  type LoweringDiagnostic,
  sceneToCanvas3D,
  sceneToGLB,
  sceneToUSDZ,
} from '../src/three-convert';
import {createHeadlessThreeNamespace} from '../src/three-sandbox-wrappers';
import {parseGLB} from '../src/glb-utils';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}`);
  }
}

const THREE = createHeadlessThreeNamespace({strict: true});

function decodeGlbJson(glb: Uint8Array): any {
  return parseGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength)).gltf;
}

// 1. Real Three.js DataTexture (RGBA8, RGB8, Float32) -> auto-PNG in GLB & USDZ
{
  const scene = new THREE.Scene();

  const rgba = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i++) {
    rgba[i * 4] = 220;
    rgba[i * 4 + 1] = 80;
    rgba[i * 4 + 2] = 40;
    rgba[i * 4 + 3] = 255;
  }
  const rgbaTex = new THREE.DataTexture(rgba, 4, 4);
  const boxRgba = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({map: rgbaTex}),
  );
  boxRgba.name = 'RgbaBox';
  scene.add(boxRgba);

  const floatBuf = new Float32Array(2 * 2 * 4).fill(0.5);
  const floatTex = new THREE.DataTexture(floatBuf, 2, 2, THREE.RGBAFormat, THREE.FloatType);
  const boxFloat = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({map: floatTex}),
  );
  boxFloat.name = 'FloatBox';
  boxFloat.position.x = 2;
  scene.add(boxFloat);

  const diags: LoweringDiagnostic[] = [];
  const glb = sceneToGLB(scene as any, {diagnosticsOut: diags});
  const gltf = decodeGlbJson(glb);
  assert(diags.length === 0, `Clean PBR + DataTexture scene produces 0 lowering diagnostics (got ${diags.length})`);
  assert((gltf.images?.length ?? 0) === 2, `DataTexture RGBA8 + Float32 encoded as 2 glTF images (got ${gltf.images?.length})`);
  assert(
    gltf.images.every((img: any) => img.uri === undefined && typeof img.bufferView === 'number' && img.mimeType === 'image/png'),
    'DataTexture glTF images are embedded PNG bufferViews',
  );

  const usdz = sceneToUSDZ(scene as any);
  const usda = new TextDecoder().decode(usdz);
  assert(usda.includes('.png'), 'DataTexture also exports PNG texture files into USDZ');
}

// 2. Real Three.js Line, LineSegments (EdgesGeometry), LineLoop, and Points primitive modes
{
  const scene = new THREE.Scene();
  const ptsGeo = new THREE.BufferGeometry().setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0], 3),
  );
  const pts = new THREE.Points(ptsGeo, new THREE.PointsMaterial({color: 0xff0000}));
  pts.name = 'CloudPts';
  scene.add(pts);

  const segs = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
    new THREE.LineBasicMaterial({color: 0x00ff00}),
  );
  segs.name = 'BoxEdges';
  scene.add(segs);

  const loop = new THREE.LineLoop(ptsGeo, new THREE.LineBasicMaterial({color: 0x0000ff}));
  loop.name = 'TriLoop';
  scene.add(loop);

  const strip = new THREE.Line(ptsGeo, new THREE.LineBasicMaterial({color: 0xffffff}));
  strip.name = 'PathLine';
  scene.add(strip);

  const gltf = decodeGlbJson(sceneToGLB(scene as any));
  const modeByNode = new Map<string, number | undefined>();
  for (const n of gltf.nodes || []) {
    if (n.name && typeof n.mesh === 'number') {
      modeByNode.set(n.name, gltf.meshes[n.mesh]?.primitives?.[0]?.mode);
    }
  }
  assert(modeByNode.get('CloudPts') === 0, `Points exports glTF mode=0 (got ${modeByNode.get('CloudPts')})`);
  assert(modeByNode.get('BoxEdges') === 1, `LineSegments exports glTF mode=1 (got ${modeByNode.get('BoxEdges')})`);
  assert(modeByNode.get('TriLoop') === 2, `LineLoop exports glTF mode=2 (got ${modeByNode.get('TriLoop')})`);
  assert(modeByNode.get('PathLine') === 3, `Line exports glTF mode=3 (got ${modeByNode.get('PathLine')})`);
}

// 3. Declarative THREE.AnimationClip lowering (scene.animations + options.animations)
{
  const scene = new THREE.Scene();
  const door = new THREE.Mesh(
    new THREE.BoxGeometry(1, 2, 0.1),
    new THREE.MeshStandardMaterial({color: 0x8b5a2b}),
  );
  door.name = 'FrontDoor';
  scene.add(door);

  const posTrack = new THREE.VectorKeyframeTrack('FrontDoor.position', [0, 1], [0, 0, 0, 1, 0, 0]);
  const rotTrack = new THREE.QuaternionKeyframeTrack(
    'FrontDoor.quaternion',
    [0, 1],
    [0, 0, 0, 1, 0, Math.SQRT1_2, 0, Math.SQRT1_2],
  );
  const scaleTrack = new THREE.VectorKeyframeTrack(
    'FrontDoor.scale',
    [0, 0.5, 1],
    [1, 1, 1, 1.5, 1.5, 1.5, 1, 1, 1],
    THREE.InterpolateDiscrete,
  );
  const clipScene = new THREE.AnimationClip('OpenDoor', 1, [posTrack, rotTrack]);
  const clipOpt = new THREE.AnimationClip('PulseDoor', 1, [scaleTrack]);
  scene.animations = [clipScene];

  const gltf = decodeGlbJson(sceneToGLB(scene as any, {animations: [clipOpt]}));
  assert(gltf.animations?.length === 2, `Lowered 2 declarative AnimationClips (got ${gltf.animations?.length})`);
  assert(gltf.animations[0].name === 'OpenDoor', 'Preserved scene.animations clip name');
  assert(gltf.animations[0].channels.length === 2, 'OpenDoor lowered translation + rotation channels');
  assert(
    gltf.animations[0].channels.map((c: any) => c.target.path).sort().join(',') === 'rotation,translation',
    'OpenDoor targets translation & rotation paths',
  );
  assert(gltf.animations[1].name === 'PulseDoor', 'Preserved options.animations clip name');
  assert(
    gltf.animations[1].samplers[0].interpolation === 'STEP',
    'InterpolateDiscrete maps to glTF STEP interpolation',
  );
}

// 4. Lowering-audit diagnostics: TL112 (ShaderMaterial, onBeforeCompile), TL113 (non-PBR), TL114 (RectAreaLight, Data3DTexture, CubeTexture, SkinnedMesh, empty CanvasTexture)
{
  const scene = new THREE.Scene();

  const shaderMesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.ShaderMaterial({fragmentShader: 'void main(){}'}),
  );
  shaderMesh.name = 'CustomShaderBox';
  scene.add(shaderMesh);

  const obcMat = new THREE.MeshStandardMaterial({color: 0xffffff});
  obcMat.onBeforeCompile = () => {};
  const obcMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), obcMat);
  obcMesh.name = 'PatchedPbrBox';
  scene.add(obcMesh);

  const matcapMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.5, 12, 8),
    new THREE.MeshMatcapMaterial(),
  );
  matcapMesh.name = 'MatcapSphere';
  scene.add(matcapMesh);

  const depthMesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshDepthMaterial(),
  );
  depthMesh.name = 'DepthBox';
  scene.add(depthMesh);

  const rectLight = new THREE.RectAreaLight(0xffffff, 5, 2, 1);
  rectLight.name = 'StudioPanel';
  scene.add(rectLight);

  const tex3d = new THREE.Data3DTexture(new Uint8Array(8), 2, 2, 2);
  const volMesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({map: tex3d as any}),
  );
  volMesh.name = 'VolBox';
  scene.add(volMesh);

  const cubeTex = new THREE.CubeTexture();
  const cubeMesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({map: cubeTex as any}),
  );
  cubeMesh.name = 'CubeTexBox';
  scene.add(cubeMesh);

  const emptyCanvasTex = new THREE.CanvasTexture({} as any);
  const canvasMesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({map: emptyCanvasTex}),
  );
  canvasMesh.name = 'EmptyCanvasBox';
  scene.add(canvasMesh);

  const skinned = new THREE.SkinnedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial(),
  );
  skinned.name = 'RiggedChar';
  scene.add(skinned);

  const directAudit = auditSceneForLowering(scene);
  const has = (list: LoweringDiagnostic[], code: string, sym: string, node?: string) =>
    list.some((d) => d.code === code && d.symbol === sym && (!node || d.nodeName === node));

  assert(has(directAudit, 'TL112', 'ShaderMaterial', 'CustomShaderBox'), 'TL112 flags ShaderMaterial');
  assert(has(directAudit, 'TL112', 'Material.onBeforeCompile', 'PatchedPbrBox'), 'TL112 flags custom onBeforeCompile');
  assert(has(directAudit, 'TL113', 'MeshMatcapMaterial', 'MatcapSphere'), 'TL113 flags MeshMatcapMaterial');
  assert(has(directAudit, 'TL113', 'MeshDepthMaterial', 'DepthBox'), 'TL113 flags MeshDepthMaterial');
  assert(has(directAudit, 'TL114', 'RectAreaLight', 'StudioPanel'), 'TL114 flags RectAreaLight');
  assert(has(directAudit, 'TL114', 'Data3DTexture', 'VolBox'), 'TL114 flags Data3DTexture');
  assert(has(directAudit, 'TL114', 'CubeTexture', 'CubeTexBox'), 'TL114 flags CubeTexture');
  assert(has(directAudit, 'TL114', 'CanvasTexture', 'EmptyCanvasBox'), 'TL114 flags headless empty CanvasTexture');
  assert(has(directAudit, 'TL114', 'SkinnedMesh', 'RiggedChar'), 'TL114 flags SkinnedMesh');

  // Verify sceneToGLB still exports cleanly AND populates getLastConversionDiagnostics()
  const glb = sceneToGLB(scene as any);
  assert(glb.byteLength > 100, 'sceneToGLB still produces valid GLB despite TL112-TL114 warnings');
  assert(
    getLastConversionDiagnostics().length === directAudit.length,
    'getLastConversionDiagnostics() matches auditSceneForLowering()',
  );
}

// =========================================================================
// 5. Real Three.js r161 Light lowering (PascalCase types -> canonical types)
// =========================================================================
{
  const scene = new THREE.Scene();
  scene.add(
    new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0xffffff}),
    ),
  );
  const sun = new THREE.DirectionalLight(0xfff4e0, 2.5);
  sun.name = 'SunLight';
  sun.position.set(5, 10, 4);
  sun.castShadow = true;
  scene.add(sun);

  const bulb = new THREE.PointLight(0xffaa66, 1.8, 12);
  bulb.name = 'LampBulb';
  bulb.position.set(0, 2, 0);
  scene.add(bulb);

  const spot = new THREE.SpotLight(0x88ccff, 3.0, 20, Math.PI / 6, 0.25);
  spot.name = 'StageSpot';
  spot.position.set(2, 6, 2);
  scene.add(spot);

  const hemi = new THREE.HemisphereLight(0xaaccff, 0x443322, 0.7);
  scene.add(hemi);

  const amb = new THREE.AmbientLight(0xffffff, 0.2);
  scene.add(amb);

  const c3d = sceneToCanvas3D(scene as any);
  const byType = new Map<string, any>();
  for (const l of c3d.lights || []) byType.set(l.type, l);

  assert(byType.has('directional'), 'Real r161 DirectionalLight lowers with type="directional"');
  assert(byType.has('point'), 'Real r161 PointLight lowers with type="point"');
  assert(byType.has('spot'), 'Real r161 SpotLight lowers with type="spot"');
  assert(byType.has('hemisphere'), 'Real r161 HemisphereLight lowers with type="hemisphere"');
  assert(byType.has('ambient'), 'Real r161 AmbientLight lowers with type="ambient"');
  assert(
    Array.isArray(c3d.gltf?.extensions?.KHR_lights_punctual?.lights) &&
      c3d.gltf.extensions.KHR_lights_punctual.lights.length === 3,
    'Shadow-casting real r161 punctual lights emit KHR_lights_punctual (3 punctual lights)',
  );
  assert(
    c3d.gltf?.extensions?.KHR_lights_punctual?.lights?.[0]?.type === 'directional',
    'KHR_lights_punctual light type normalized to lowercase "directional"',
  );
}

console.log(`lowering_diagnostics_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
