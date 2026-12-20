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

// Hardware GPU Instanced Crystal Lattice (125 instances in 1 draw call)
const grid = 5;
const total = grid * grid * grid;
const instanced = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.0, 0.13, 0.34, 6),
  new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.85, roughness: 0.15 }),
  total
);
instanced.name = "InstancedCrystalLattice";

const m4 = new THREE.Matrix4();
const pos = new THREE.Vector3();
const quat = new THREE.Quaternion();
const scl = new THREE.Vector3(1, 1, 1);
const col = new THREE.Color();
let idx = 0;
for (let x = 0; x < grid; x++) {
  for (let y = 0; y < grid; y++) {
    for (let z = 0; z < grid; z++) {
      // Leave center hollow for the glowing energy core
      if (x >= 1 && x <= 3 && y >= 1 && y <= 3 && z >= 1 && z <= 3) {
        scl.set(0.001, 0.001, 0.001);
      } else {
        scl.set(1, 1, 1);
      }
      pos.set((x - 2) * 0.55, (y - 2) * 0.55, (z - 2) * 0.55);
      m4.compose(pos, quat, scl);
      instanced.setMatrixAt(idx, m4);
      col.setRGB(0.2 + (x / grid) * 0.75, 0.35 + (y / grid) * 0.6, 0.95 - (z / grid) * 0.5);
      instanced.setColorAt(idx, col);
      idx++;
    }
  }
}
scene.add(instanced);

// Glowing HDR Emissive Core
const core = new THREE.Mesh(
  new THREE.TorusKnotGeometry(0.38, 0.11, 96, 20),
  new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0284c7,
    emissiveIntensity: 0.85,
    metalness: 0.9,
    roughness: 0.1
  })
);
core.name = "LatticeEnergyCore";
core.userData.interactivity = {
  onSelect: { action: "toggleTransform", scale: [1.25, 1.25, 1.25], duration: 0.35 }
};
scene.add(core);
