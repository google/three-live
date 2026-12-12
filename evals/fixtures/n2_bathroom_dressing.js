// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture N2 (Bathroom & Dressing Suite): 4.2 m x 3.0 m room (floor, back/side/wet walls,
// and a vanity wall segment; the front stays open for viewing) with a
// freestanding soaking tub, hinged-door walk-in shower, toilet with lid, interactive
// double vanity with mirrors, wardrobe closet system, stacked laundry pair, emissive cove
// strip with a real light, finish variants (KHR_materials_variants), and bookmarks.
// Room frame: back wall z = -1.5, side wall x = -2.1, wet wall x = +2.1, floor y = 0.

const ceramicMat = new THREE.MeshStandardMaterial({color: 0xf8fafc, metalness: 0.05, roughness: 0.18});
const glassMat = new THREE.MeshStandardMaterial({color: 0xe0f2fe, metalness: 0.1, roughness: 0.08, transparent: true, opacity: 0.35});
const walnutMat = new THREE.MeshStandardMaterial({color: 0x5c3a21, metalness: 0.05, roughness: 0.55});
const floorMat = new THREE.MeshStandardMaterial({color: 0xd6d3d1, roughness: 0.7});
const wallMat = new THREE.MeshStandardMaterial({color: 0xe7e5e4, roughness: 0.9});
const applianceMat = new THREE.MeshStandardMaterial({color: 0xf1f5f9, metalness: 0.3, roughness: 0.35});
const coveMat = new THREE.MeshStandardMaterial({color: 0xfff7ed, emissive: new THREE.Color(1.0, 0.82, 0.55), emissiveIntensity: 2.2});

const ROOM = {x0: -2.1, x1: 2.1, z0: -1.5, z1: 1.5, h: 2.6, wall: 0.12};
const FINISHES = {
  WarmWalnut: {color: 0x5c3a21, roughness: 0.55},
  SageMatte: {color: 0x7c9082, roughness: 0.5},
};

const floor = new THREE.Mesh(new THREE.BoxGeometry(ROOM.x1 - ROOM.x0, 0.02, ROOM.z1 - ROOM.z0), floorMat);
floor.name = 'N2_Floor';
floor.position.set(0, -0.01, 0);
floor.userData = {layer: 'room'};
scene.add(floor);
const backWall = new THREE.Mesh(new THREE.BoxGeometry(ROOM.x1 - ROOM.x0, ROOM.h, ROOM.wall), wallMat);
backWall.name = 'N2_BackWall';
backWall.position.set(0, ROOM.h * 0.5, ROOM.z0 - ROOM.wall * 0.5);
backWall.userData = {layer: 'room'};
scene.add(backWall);
const sideWall = new THREE.Mesh(new THREE.BoxGeometry(ROOM.wall, ROOM.h, ROOM.z1 - ROOM.z0), wallMat);
sideWall.name = 'N2_SideWall';
sideWall.position.set(ROOM.x0 - ROOM.wall * 0.5, ROOM.h * 0.5, 0);
sideWall.userData = {layer: 'room'};
scene.add(sideWall);
const wetWall = new THREE.Mesh(new THREE.BoxGeometry(ROOM.wall, ROOM.h, ROOM.z1 - ROOM.z0), wallMat);
wetWall.name = 'N2_WetWall';
wetWall.position.set(ROOM.x1 + ROOM.wall * 0.5, ROOM.h * 0.5, 0);
wetWall.userData = {layer: 'room'};
scene.add(wetWall);
const vanityWall = new THREE.Mesh(new THREE.BoxGeometry(2.0, ROOM.h, ROOM.wall), wallMat);
vanityWall.name = 'N2_VanityWall';
vanityWall.position.set(-0.3, ROOM.h * 0.5, ROOM.z1 + ROOM.wall * 0.5);
vanityWall.userData = {layer: 'room'};
scene.add(vanityWall);

// Freestanding tub: 1.7 m long along X, 0.8 m wide; its floor-mount filler sits 100 mm
// off the back wall (the kit footprint is 1.02 m deep including the filler).
const tub = new THREE.Mesh(new THREE.Interior.TubGeometry({style: 'freestanding-oval', length: 1.7, width: 0.8, height: 0.58, filler: 'floor-mount'}), ceramicMat);
tub.name = 'N2_SoakingTub';
tub.position.set(-0.15, 0, ROOM.z0 + 0.1 + 0.62);
tub.userData = {layer: 'fixtures'};
scene.add(tub);

// Walk-in shower in the back-right corner with a hinged glass door (select to swing).
const shower = THREE.Interior.createShowerGroup({
  name: 'N2_WalkInShower',
  width: 1.1,
  depth: 1.0,
  height: 2.1,
  layout: 'corner',
  doorType: 'hinged',
  fixtures: {showerhead: 'ceiling-rain-round', handheld: true},
  niche: {wall: 'back', width: 0.6, height: 0.3},
});
// Group origin is the tray center; the curb/glass extends 91 mm past the 1.0 m tray depth.
shower.position.set(ROOM.x1 - 0.55, 0, ROOM.z0 + 0.5 + 0.091);
shower.userData = Object.assign(shower.userData || {}, {layer: 'fixtures'});
scene.add(shower);

// Toilet against the wet wall, lid opens on select.
const toilet = THREE.Interior.createToiletGroup({name: 'N2_Toilet', tank: 'one-piece', bowlShape: 'elongated', comfortHeight: true});
toilet.position.set(ROOM.x1 - 0.36, 0, 0.55);
toilet.rotation.y = -Math.PI * 0.5; // tank against the wet wall (+X)
toilet.userData = Object.assign(toilet.userData || {}, {layer: 'fixtures'});
scene.add(toilet);

// Double vanity on the vanity wall facing the tub, with twin backlit mirrors and finish variants.
const vanity = THREE.Interior.createVanityGroup({
  name: 'N2_DoubleVanity',
  width: 1.5,
  depth: 0.55,
  height: 0.86,
  basins: 2,
  mirror: {count: 2, shape: 'rounded-rect', backlit: true},
});
vanity.position.set(-0.3, 0, ROOM.z1 - 0.275);
vanity.rotation.y = Math.PI; // faces -Z toward the room
vanity.userData = Object.assign(vanity.userData || {}, {layer: 'millwork'});
scene.add(vanity);
vanity.traverse((o) => {
  if (o.isMesh && /_(door|drawer)\d+/.test(o.parent ? o.parent.name : '')) {
    o.userData = Object.assign(o.userData || {}, {variants: FINISHES});
  }
});

// Dressing wall: wardrobe closet system against the side wall.
const wardrobe = new THREE.Mesh(
  new THREE.Interior.ClosetSystemGeometry({
    width: 1.8,
    depth: 0.6,
    height: 2.2,
    columns: [
      {width: 0.6, sections: [{type: 'hanging-double'}]},
      {width: 0.6, sections: [{type: 'shelves', count: 4}, {type: 'drawers', count: 3}]},
      {width: 0.6, sections: [{type: 'hanging-single'}, {type: 'shoe-rack', count: 3}]},
    ],
  }),
  walnutMat,
);
wardrobe.name = 'N2_DressingWardrobe';
wardrobe.rotation.y = Math.PI * 0.5; // back against the side wall, opening toward +X
wardrobe.position.set(ROOM.x0 + 0.3, 0, 0.35);
wardrobe.userData = {layer: 'dressing', variants: FINISHES};
scene.add(wardrobe);

// Laundry: stacked washer + dryer on the back wall, left of the tub.
const washer = new THREE.Mesh(new THREE.Interior.ApplianceGeometry({type: 'washer'}), applianceMat);
washer.name = 'N2_Washer';
washer.position.set(ROOM.x0 + 0.45, 0, ROOM.z0 + 0.43);
washer.userData = {layer: 'laundry'};
scene.add(washer);
washer.geometry.computeBoundingBox();
const washerTop = washer.geometry.boundingBox ? washer.geometry.boundingBox.max.y : 0.85;
const dryer = new THREE.Mesh(new THREE.Interior.ApplianceGeometry({type: 'dryer'}), applianceMat);
dryer.name = 'N2_Dryer';
dryer.position.set(ROOM.x0 + 0.45, washerTop + 0.01, ROOM.z0 + 0.43);
dryer.userData = {layer: 'laundry'};
scene.add(dryer);

// Cove strip above the tub + a matching warm point light (emissive also feeds the N9 bake).
const coveStrip = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.04, 0.08), coveMat);
coveStrip.name = 'N2_CoveLightStrip';
coveStrip.position.set(-0.15, ROOM.h - 0.08, ROOM.z0 + 0.06);
coveStrip.userData = {layer: 'lighting'};
scene.add(coveStrip);
const coveLight = new THREE.PointLight(0xffd8a8, 2.0, 4.0);
coveLight.name = 'N2_CoveLight';
// castShadow makes the converter emit KHR_lights_punctual (non-shadow lights without an
// xr.lighting trait are currently omitted from GLB/USDZ exports).
coveLight.castShadow = true;
coveLight.position.set(-0.15, ROOM.h - 0.2, ROOM.z0 + 0.3);
scene.add(coveLight);

scene.userData.bookmarks = [
  {name: 'Overview', position: [1.8, 1.7, 1.3], target: [-0.4, 0.9, -0.4]},
  {name: 'Vanity', position: [-0.3, 1.5, 0.2], target: [-0.3, 1.0, ROOM.z1 - 0.3]},
  {name: 'Dressing', position: [0.4, 1.5, 0.4], target: [ROOM.x0 + 0.3, 1.1, 0.35]},
];
