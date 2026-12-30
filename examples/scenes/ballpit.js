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

// Ballpit: bouncing balls with live physics on web, iOS, and Android.
// Tap a ball to toss it, or tap the table to toss them all.
// Real-world scale: a 3.4 m floor with a 1.3 m wide table.
const standard = (color, roughness, metalness = 0) =>
  new THREE.MeshStandardMaterial({color, roughness, metalness});

// Floor. Its top surface (y = -0.81) is where the balls land.
const floor = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.08, 3.4), standard(0x26324a, 0.62));
floor.name = 'Room_Floor';
floor.position.set(0, -0.85, 0);
floor.receiveShadow = true;
scene.add(floor);

// Table top the balls bounce on and roll off.
const table = new THREE.Mesh(
  new THREE.CylinderGeometry(0.65, 0.6, 0.08, 64),
  standard(0xc98f5a, 0.42),
);
table.name = 'Pedestal_Table';
table.position.set(0, -0.25, 0);
table.castShadow = true;
table.receiveShadow = true;
scene.add(table);

const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.2, 0.52, 40), standard(0x8a5a34, 0.5));
leg.name = 'Table_Leg';
leg.position.set(0, -0.55, 0);
leg.castShadow = true;
scene.add(leg);

// Clear side panels: they show where the balls bounce back, and are not colliders
// themselves (the physics walls sit at the same place).
const glass = new THREE.MeshStandardMaterial({
  color: 0xbfe3ff,
  roughness: 0.08,
  metalness: 0,
  transparent: true,
  opacity: 0.1,
  depthWrite: false,
});
const trim = standard(0x5b7cab, 0.35, 0.3);
[
  [0, 1.57, 0],
  [0, -1.57, 0],
  [1.57, 0, Math.PI / 2],
  [-1.57, 0, Math.PI / 2],
].forEach(([x, z, yaw], i) => {
  const panel = new THREE.Mesh(new THREE.BoxGeometry(3.16, 0.42, 0.02), glass);
  panel.name = 'Glass_Panel_' + (i + 1);
  panel.position.set(x, -0.6, z);
  panel.rotation.y = yaw;
  // Taps pass through the glass to the ball behind it.
  panel.userData.xr = {collider: false, pointerEvents: 'none'};
  scene.add(panel);

  const rail = new THREE.Mesh(new THREE.BoxGeometry(3.18, 0.03, 0.04), trim);
  rail.name = 'Rail_' + (i + 1);
  rail.position.set(x, -0.375, z);
  rail.rotation.y = yaw;
  rail.userData.xr = {collider: false};
  scene.add(rail);
});

// Balls with `physics: 'dynamic'` fall, bounce, and collide on every platform.
const palette = [0x38bdf8, 0xf97316, 0x22c55e, 0xfacc15, 0xec4899, 0x8b5cf6];
const ballMaterials = palette.map((color) => standard(color, 0.22));
for (let i = 0; i < 18; i++) {
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(0.1 + (i % 3) * 0.028, 32, 24),
    ballMaterials[i % palette.length],
  );
  ball.name = 'Ball_' + (i + 1);
  // Three loose rings of six, just above the table, so nothing overlaps at the start.
  const layer = Math.floor(i / 6);
  const angle = (i % 6) * (Math.PI / 3) + layer * 0.5;
  const ring = 0.38 + (i % 3) * 0.05;
  ball.position.set(Math.cos(angle) * ring, layer * 0.32, Math.sin(angle) * ring);
  ball.castShadow = true;
  ball.userData.xr = {physics: 'dynamic', grab: true, scale: true};
  scene.add(ball);
}

// Look slightly down into the pit.
camera.position.set(2.7, 1.75, 4.3);
camera.lookAt(0, -0.15, 0);
