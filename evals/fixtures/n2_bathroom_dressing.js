// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture N2 (Bathroom & Dressing Suite): Freestanding tub, shower enclosure,
// toilet, interactive vanity cabinet with finish variants, closet system,
// emissive cove lighting, and named bookmarks.

const ceramicMat = new THREE.MeshStandardMaterial({
  color: 0xf8fafc,
  metalness: 0.05,
  roughness: 0.18,
});
const glassMat = new THREE.MeshStandardMaterial({
  color: 0xe0f2fe,
  metalness: 0.1,
  roughness: 0.08,
  transparent: true,
  opacity: 0.35,
});
const walnutMat = new THREE.MeshStandardMaterial({
  color: 0x5c3a21,
  metalness: 0.05,
  roughness: 0.55,
});
const sageMat = new THREE.MeshStandardMaterial({
  color: 0x7c9082,
  metalness: 0.05,
  roughness: 0.5,
});
const coveMat = new THREE.MeshStandardMaterial({
  color: 0xfff7ed,
  emissive: new THREE.Color(1.0, 0.82, 0.55),
  emissiveIntensity: 2.2,
});

const tub = new THREE.Mesh(
  new THREE.Interior.TubGeometry({
    width: 1.7,
    depth: 0.8,
    height: 0.58,
  }),
  ceramicMat,
);
tub.name = 'N2_SoakingTub';
tub.position.set(-1.1, 0, -0.8);
tub.userData = {layer: 'fixtures'};
scene.add(tub);

const shower = new THREE.Mesh(
  new THREE.Interior.ShowerEnclosureGeometry({
    width: 1.1,
    depth: 1.1,
    height: 2.15,
  }),
  glassMat,
);
shower.name = 'N2_WalkInShower';
shower.position.set(1.1, 0, -0.85);
shower.userData = {layer: 'fixtures'};
scene.add(shower);

const toilet = new THREE.Mesh(
  new THREE.Interior.ToiletGeometry({}),
  ceramicMat,
);
toilet.name = 'N2_Toilet';
toilet.position.set(1.15, 0, 0.55);
toilet.userData = {layer: 'fixtures'};
scene.add(toilet);

const vanity = THREE.Interior.createVanityGroup({
  name: 'N2_DoubleVanity',
  width: 1.5,
  depth: 0.55,
  height: 0.86,
  drawers: 2,
  doors: 2,
});
vanity.position.set(-0.9, 0, 0.85);
vanity.userData = Object.assign(vanity.userData || {}, {
  layer: 'millwork',
  variants: {
    WarmWalnut: walnutMat,
    SageMatte: sageMat,
  },
});
scene.add(vanity);

const wardrobe = new THREE.Mesh(
  new THREE.Interior.ClosetSystemGeometry({
    width: 1.8,
    depth: 0.6,
    height: 2.2,
  }),
  walnutMat,
);
wardrobe.name = 'N2_DressingWardrobe';
wardrobe.position.set(-2.6, 0, 0);
wardrobe.userData = {
  layer: 'dressing',
  variants: {
    WarmWalnut: walnutMat,
    SageMatte: sageMat,
  },
};
scene.add(wardrobe);

const coveStrip = new THREE.Mesh(
  new THREE.BoxGeometry(3.8, 0.04, 0.08),
  coveMat,
);
coveStrip.name = 'N2_CoveLightStrip';
coveStrip.position.set(-0.4, 2.55, -1.25);
coveStrip.userData = {layer: 'lighting'};
scene.add(coveStrip);

scene.userData.bookmarks = [
  {name: 'Overview', position: [2.4, 1.8, 2.8], target: [-0.4, 0.9, 0]},
  {name: 'Vanity', position: [-0.9, 1.45, 2.6], target: [-0.9, 0.85, 0.85]},
  {name: 'Dressing', position: [-0.8, 1.5, 1.8], target: [-2.6, 1.1, 0]},
];
