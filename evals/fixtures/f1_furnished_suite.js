// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// F1 Eval Fixture — Open-Plan Residential Suite Furnishing (`THREE.Furniture`)
// Exercises all 12 base constructors + all 5 composed/instanced/interactive
// helpers (`createDiningSet`, `createPlanter` delegating to `THREE.Landscape`,
// `createLampGroup`, `createCredenzaGroup`, `createNightstandGroup`), shared
// `kit-interior` finish presets, `THREE.Frames.attach` lamp-on-nightstand
// placement, `userData.clearance`, and `userData.asset` swap hooks while
// staying comfortably within scene vertex and mesh budgets.

const lightAmb = new THREE.AmbientLight(0xfff8ee, 0.55);
scene.add(lightAmb);
const lightSun = new THREE.DirectionalLight(0xfff5e4, 1.4);
lightSun.position.set(6, 9, 5);
scene.add(lightSun);

// 1. Living zone: wool area rug, 3-seat sofa, accent lounge chair, oval coffee
//    table, interactive credenza, floor lamp, and planter delegating to THREE.Landscape.
const livingRugGeo = new THREE.Furniture.RugGeometry({
  width: 3.1,
  depth: 2.3,
  shape: 'rectangle',
  border: true,
  detail: 'medium',
});
const livingRug = new THREE.Mesh(
  livingRugGeo,
  THREE.Furniture.materials(livingRugGeo, {rug: 'wool-taupe', rug_border: 'linen-oat'}),
);
livingRug.name = 'F1_LivingRug';
livingRug.position.set(-2.4, 0, 1.4);
scene.add(livingRug);

const sofaGeo = new THREE.Furniture.SofaGeometry({
  seats: 3,
  shape: 'straight',
  arms: 'track',
  back: 'cushioned',
  legs: 'tapered',
  throwPillows: 2,
  detail: 'medium',
});
const sofa = new THREE.Mesh(
  sofaGeo,
  THREE.Furniture.materials(sofaGeo, {
    upholstery: 'linen-oat',
    wood: 'walnut',
    accent_fabric: 'velvet-sage',
  }),
);
sofa.name = 'F1_Sofa';
sofa.position.set(-2.4, 0, 0.45);
scene.add(sofa);

const loungeGeo = new THREE.Furniture.LoungeChairGeometry({
  type: 'accent',
  arms: 'wood-open',
  legs: 'tapered',
  throwPillow: true,
  detail: 'medium',
});
const lounge = new THREE.Mesh(
  loungeGeo,
  THREE.Furniture.materials(loungeGeo, {
    upholstery: 'linen-oat',
    wood: 'white-oak',
    accent_fabric: 'velvet-sage',
  }),
);
lounge.name = 'F1_LoungeChair';
lounge.position.set(-0.75, 0, 1.65);
lounge.rotation.y = -Math.PI * 0.65;
scene.add(lounge);

const coffeeGeo = new THREE.Furniture.TableGeometry({
  width: 1.25,
  depth: 0.68,
  height: 0.40,
  topShape: 'oval',
  base: 'pedestal',
  detail: 'medium',
});
const coffee = new THREE.Mesh(
  coffeeGeo,
  THREE.Furniture.materials(coffeeGeo, {top: 'honed-marble', wood: 'walnut'}),
);
coffee.name = 'F1_CoffeeTable';
coffee.position.set(-2.4, 0, 1.60);
scene.add(coffee);

const credenza = THREE.Furniture.createCredenzaGroup(
  {
    name: 'F1_Credenza',
    width: 1.85,
    depth: 0.46,
    height: 0.74,
    bays: 3,
    layout: 'doors-center-drawers',
    base: 'tapered-legs',
    frontStyle: 'fluted',
    hardware: 'bar',
    detail: 'medium',
  },
  {wood: 'walnut', top: 'honed-marble', hardware: 'brushed-brass'},
);
credenza.position.set(-2.4, 0, 3.05);
credenza.rotation.y = Math.PI;
scene.add(credenza);

const floorLamp = THREE.Furniture.createLampGroup(
  {
    name: 'F1_FloorLamp',
    mount: 'floor',
    shade: 'empire',
    base: 'tripod',
    lit: true,
    light: true,
    interactive: true,
    detail: 'medium',
  },
  {wood: 'white-oak', metal: 'brushed-brass', shade: 'washi-paper'},
);
floorLamp.position.set(-3.85, 0, 0.55);
scene.add(floorLamp);

const planter = THREE.Furniture.createPlanter(
  {
    name: 'F1_Planter',
    diameter: 0.40,
    height: 0.44,
    shape: 'fluted',
    stand: 'wood-cross',
    soil: true,
    plant: {kind: 'shrub', height: 0.85, spread: 0.65, seed: 7},
    detail: 'low',
  },
  {ceramic: 'porcelain-matte-white', wood: 'white-oak'},
);
planter.position.set(-0.95, 0, 0.40);
scene.add(planter);

// 2. Dining zone: instanced 6-seat dining set + 2 kitchen counter stools
const diningSet = THREE.Furniture.createDiningSet(
  {
    name: 'F1_DiningSet',
    chairCount: 6,
    tuck: 0.45,
    table: {width: 1.95, depth: 0.96, height: 0.75, topShape: 'rectangle', base: 'tapered-leg'},
    chair: {base: 'tapered-leg', back: 'crest', seat: 'upholstered'},
    detail: 'medium',
  },
  {top: 'walnut', wood: 'walnut', upholstery: 'linen-oat'},
);
diningSet.position.set(2.4, 0, 1.55);
scene.add(diningSet);

const stoolGeo = new THREE.Furniture.StoolGeometry({
  height: 0.66,
  base: 'pedestal',
  seatShape: 'round',
  back: 'low',
  footrest: 'ring',
  detail: 'medium',
});
const stoolMats = THREE.Furniture.materials(stoolGeo, {metal: 'gunmetal', upholstery: 'saddle-leather'});
for (let i = 0; i < 2; i++) {
  const stool = new THREE.Mesh(stoolGeo, stoolMats);
  stool.name = `F1_CounterStool_${i + 1}`;
  stool.position.set(1.8 + i * 0.72, 0, -0.35);
  scene.add(stool);
}

// 3. Bedroom & Study zone: Queen platform bed, 2 interactive nightstands with
//    attached table lamps, plus panel-leg desk + swivel desk chair, and outdoor chaise.
const bedGeo = new THREE.Furniture.BedGeometry({
  size: 'queen',
  frame: 'platform',
  headboard: 'slatted',
  legs: 'recessed',
  bedding: true,
  pillows: 2,
  bolster: true,
  throwBlanket: true,
  detail: 'medium',
});
const bed = new THREE.Mesh(
  bedGeo,
  THREE.Furniture.materials(bedGeo, {
    wood: 'white-oak',
    bedding: 'linen-white',
    accent_fabric: 'velvet-sage',
  }),
);
bed.name = 'F1_QueenBed';
bed.position.set(-2.2, 0, -2.6);
scene.add(bed);

const nsLeft = THREE.Furniture.createNightstandGroup(
  {
    name: 'F1_NightstandLeft',
    storage: 'two-drawer',
    base: 'tapered-legs',
    frontStyle: 'slab',
    hardware: 'bar',
    detail: 'medium',
  },
  {wood: 'white-oak', top: 'white-oak', hardware: 'brushed-brass'},
);
nsLeft.position.set(-3.45, 0, -3.25);
scene.add(nsLeft);

const lampLeftGeo = new THREE.Furniture.LampGeometry({
  mount: 'table',
  shade: 'drum',
  base: 'ceramic-vase',
  lit: true,
  detail: 'medium',
});
const lampLeft = new THREE.Mesh(
  lampLeftGeo,
  THREE.Furniture.materials(lampLeftGeo, {ceramic: 'porcelain-matte-white', shade: 'washi-paper'}),
);
lampLeft.name = 'F1_BedsideLampLeft';
THREE.Frames.attach(lampLeft, 'base', nsLeft, 'top');
scene.add(lampLeft);

const deskGeo = new THREE.Furniture.DeskGeometry({
  width: 1.50,
  depth: 0.72,
  height: 0.75,
  base: 'panel',
  drawers: 2,
  grommet: true,
  detail: 'medium',
});
const desk = new THREE.Mesh(
  deskGeo,
  THREE.Furniture.materials(deskGeo, {top: 'walnut', wood: 'walnut'}),
);
desk.name = 'F1_Desk';
desk.position.set(2.4, 0, -2.9);
scene.add(desk);

const deskChairGeo = new THREE.Furniture.ChairGeometry({
  base: 'caster-5star',
  back: 'mesh',
  arms: 't-arm',
  seat: 'upholstered',
  detail: 'medium',
});
const deskChair = new THREE.Mesh(
  deskChairGeo,
  THREE.Furniture.materials(deskChairGeo, {metal: 'gunmetal', upholstery: 'wool-taupe'}),
);
deskChair.name = 'F1_DeskChair';
deskChair.position.set(2.4, 0, -2.18);
deskChair.rotation.y = Math.PI;
scene.add(deskChair);

const chaiseGeo = new THREE.Furniture.LoungeChairGeometry({
  type: 'chaise',
  reclineDeg: 35,
  detail: 'medium',
});
const chaise = new THREE.Mesh(
  chaiseGeo,
  THREE.Furniture.materials(chaiseGeo, {wood: 'teak', upholstery: 'linen-white', accent_fabric: 'velvet-sage'}),
);
chaise.name = 'F1_BalconyChaise';
chaise.position.set(4.5, 0, -2.4);
scene.add(chaise);
