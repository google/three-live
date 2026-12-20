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

// Fluted Ceramic & Brushed Brass Table Lamp in 3D Living Room
const amb = new THREE.AmbientLight(0xfff9f2, 0.28);
const dir = new THREE.DirectionalLight(0xfffaf0, 0.86);
dir.position.set(0.5, 1.0, 0.8);
const bulb = new THREE.PointLight(0xffb454, 0.78, 2.4);
bulb.position.set(0.02, 0.28, 0.14);
scene.add(amb, dir, bulb);

const lamp = new THREE.Group();
lamp.position.set(0.02, 0.0, 0.12);

const ceramicMat = new THREE.MeshPhysicalMaterial({
  color: 0xf4efe6,
  roughness: 0.20,
  metalness: 0.04,
  clearcoat: 0.65,
  clearcoatRoughness: 0.10
});
const brassMat = new THREE.MeshPhysicalMaterial({
  color: 0xd4af37,
  metalness: 0.95,
  roughness: 0.11,
  clearcoat: 0.35
});

const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.098, 0.018, 48), brassMat);
plinth.name = "BrassPlinthBase";
plinth.position.y = 0.009;
const plinthStep = new THREE.Mesh(new THREE.CylinderGeometry(0.080, 0.086, 0.014, 48), brassMat);
plinthStep.position.y = 0.024;

const bodyCore = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.074, 0.185, 48), ceramicMat);
bodyCore.name = "FlutedCeramicBody";
bodyCore.position.y = 0.12;
for (let i = 0; i < 20; i++) {
  const ang = (i / 20) * Math.PI * 2;
  const flute = new THREE.Mesh(new THREE.CylinderGeometry(0.0075, 0.0095, 0.180, 12), ceramicMat);
  flute.position.set(Math.cos(ang) * 0.065, 0.12, Math.sin(ang) * 0.065);
  lamp.add(flute);
}

const upperCapRing = new THREE.Mesh(new THREE.CylinderGeometry(0.070, 0.073, 0.012, 48), brassMat);
upperCapRing.position.y = 0.212;
const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.068, 0.026, 48), brassMat);
collar.position.y = 0.228;
const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.11, 32), brassMat);
stem.position.y = 0.285;

const shadeGeo = new THREE.SphereGeometry(0.188, 64, 32, 0, Math.PI * 2, 0, Math.PI * 0.57);
const shadeMat = new THREE.MeshPhysicalMaterial({
  color: 0xfff8eb,
  emissive: 0xffb85c,
  emissiveIntensity: 0.48,
  roughness: 0.14,
  metalness: 0.02,
  transmission: 0.45,
  clearcoat: 0.90,
  clearcoatRoughness: 0.06
});
const shade = new THREE.Mesh(shadeGeo, shadeMat);
shade.name = "WarmGlassDomeShade";
shade.scale.set(1.0, 0.70, 1.0);
shade.position.y = 0.295;

const underGlow = new THREE.Mesh(
  new THREE.SphereGeometry(0.072, 32, 20),
  new THREE.MeshStandardMaterial({ color: 0xfffbeb, emissive: 0xffaa33, emissiveIntensity: 1.75, roughness: 0.1 })
);
underGlow.name = "WarmFilamentBulb";
underGlow.position.y = 0.305;

const finialWasher = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.008, 32), brassMat);
finialWasher.position.y = 0.425;
const finial = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.022, 0.022, 32), brassMat);
finial.name = "BrassTopFinial";
finial.position.y = 0.438;

lamp.add(plinth, plinthStep, bodyCore, upperCapRing, collar, stem, shade, underGlow, finialWasher, finial);
scene.add(lamp);
