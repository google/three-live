/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

(function(root, factory) {
if (typeof module === 'object' && module.exports) {
  module.exports = factory();
} else {
  root.THREE_LIVE_KITS_CATALOG = factory();
}
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
const STUDIO_RIG = [
  'const key = new THREE.DirectionalLight(0xfff7ed, 2.75);',
  'key.position.set(-4.0, 5.2, 3.2);',
  'key.castShadow = true;',
  'scene.add(key);',
  'const fill = new THREE.DirectionalLight(0x93c5fd, 0.65);',
  'fill.position.set(4.4, 2.0, 2.2);',
  'scene.add(fill);',
  'scene.add(new THREE.HemisphereLight(0xe2e8f0, 0x334155, 0.35));',
].join('\n');

function wrapScene(bodyLines) {
  return STUDIO_RIG + '\n\n' + bodyLines.join('\n');
}

const DOMAINS = [
  {
    id: 'mechanical',
    namespace: 'Mechanical',
    title: 'Mechanical CAD',
    icon: '⚙️',
    accent: '#38bdf8',
    bundle: 'three-live-kit-mechanical.min.js',
    importPath: 'three-live/kits/mechanical',
    description:
        '15 watertight 2-manifold machine elements: involute spur, bevel & internal ring gears, racks, belt/timing pulleys, ISO metric bolts/nuts/washers, stepped shafts, couplers, ball & pillow-block bearings, helical springs, weld-neck flanges, and structural extrusions.',
    helpers: [
      {
        call: 'THREE.Mechanical.metricFastener(\'M8x25\', scale?)',
        summary:
            'ISO 4014 / 4762 / 4032 thread, pitch, head, nut & washer lookup',
      },
      {
        call: 'THREE.Mechanical.gearMeshDistance(gearA, gearB)',
        summary:
            'Exact external & planetary internal center distance, ratio & phase offset',
      },
    ],
  },
  {
    id: 'architecture',
    namespace: 'Architecture',
    title: 'Architecture & AEC',
    icon: '🏛️',
    accent: '#a78bfa',
    bundle: 'three-live-kit-architecture.min.js',
    importPath: 'three-live/kits/architecture',
    description:
        '11 watertight 2-manifold building, BIM & interior elements: walls with Roman/segmental/Gothic openings & moldings, auto-mitered wall networks (L/T/X junctions), floor slabs with stairwell/skylight cutouts, IBC stairs, 6 roof styles, 10-style doors across 6 operations (incl. closet bypass & trimless returns), 12-style windows (incl. round & corner-90), baluster/panel/cable/glass/pony-wall guardrails, ADA wall handrails, classical columns, and masonry archways.',
    helpers: [
      {
        call: 'THREE.Architecture.codeStairSpec(totalRise, opts?)',
        summary:
            'IBC 7-11 compliant riser count, riser height, tread depth & slope calculator',
      },
      {
        call: 'THREE.Architecture.buildWallNetwork(spec, materials?)',
        summary:
            'Centerline wall-graph group builder with automatic L/T/X junction miters, openings & segmented baseboards',
      },
      {
        call: 'THREE.Architecture.createDoorGroup(options, materials?)',
        summary:
            'Interactive door rig (stationary frame + KHR_interactivity swing/slide/bifold/bypass leaf pivots; `{extFrame, intFrame}` two-finish materials)',
      },
      {
        call: 'THREE.Architecture.createWindowGroup(options, materials?)',
        summary:
            'Interactive window rig (stationary frame + KHR_interactivity casement/hung/slider/awning/hopper sash pivots; `{extFrame, intFrame}` clad finishes)',
      },
      {
        call: 'THREE.Architecture.createElevatorGroup(options, materials?)',
        summary:
            'Interactive multi-floor elevator rig (shaft rails, walkable moving cab, linked sliding doors & floor buttons)',
      },
      {
        call: 'THREE.Architecture.createRecessedCove(options)',
        summary:
            'Recessed ceiling cove housing (`slot`, `shelf`, `recessed-led`) above the ceiling plane; returns geometry with `userData.cutout` (SlabGeometry opening rect)',
      },
      {
        call: 'THREE.Architecture.createRecessedLinearChannel(options)',
        summary:
            'Plaster-in recessed linear light channel with mud flanges + diffuser; returns geometry with `userData.cutout` (SlabGeometry opening rect)',
      },
    ],
  },
  {
    id: 'industrial',
    namespace: 'Industrial',
    title: 'Industrial & Process Plant',
    icon: '🏭',
    accent: '#f59e0b',
    bundle: 'three-live-kit-industrial.min.js',
    importPath: 'three-live/kits/industrial',
    description:
        '10 watertight 2-manifold process piping, factory & warehouse digital-twin assets: 3D Bishop-frame flanged pipe runs, fittings, manual & pneumatic valves, ANSI centrifugal pump skids, selective pallet racks, conveyors, OSHA catwalks, caged ladders, safety barriers, and vessels.',
    helpers: [
      {
        call: 'THREE.Industrial.nominalPipeSpec(\'DN100\' | \'4in\')',
        summary:
            'ASME B36.10M / B16.5 Class 150 pipe OD, wall & bolt-circle flange dimensions',
      },
    ],
  },
  {
    id: 'science',
    namespace: 'Science',
    title: 'Science, Biology & Math',
    icon: '🧬',
    accent: '#34d399',
    bundle: 'three-live-kit-science.min.js',
    importPath: 'three-live/kits/science',
    description:
        '14 watertight 2-manifold chemistry, structural biology, crystallography, optics & field-visualization primitives with end-to-end COLOR_0 & USDZ displayColor scientific colormaps (viridis, plasma, turbo, coolwarm, inferno).',
    helpers: [
      {
        call: 'THREE.Science.elementSpec(\'Fe\')',
        summary:
            '44-element IUPAC covalent/van-der-Waals radii & CPK color lookup',
      },
      {
        call: 'THREE.Science.sampleColormap(\'viridis\', t)',
        summary:
            'Perceptually uniform RGB evaluation + colormapTexture & applyVertexColormap',
      },
      {
        call: 'THREE.Science.ribbonColorMap(opts)',
        summary:
            '1D DataTexture ramp for N→C rainbow or secondary-structure polypeptide ribbons',
      },
    ],
  },
  {
    id: 'interior',
    namespace: 'Interior',
    title: 'Interior & Millwork',
    icon: '🛁',
    accent: '#14b8a6',
    bundle: 'three-live-kit-interior.min.js',
    importPath: 'three-live/kits/interior',
    description:
        '16 watertight 2-manifold modern & traditional interior, kitchen, bath & millwork primitives: 12 cabinet types × 11 door profiles × 10 hardware types, L/U cabinet runs & waterfall countertops, 6 orthogonal kitchen/bath sink mounts, 6 faucet silhouettes, wall-hung & tankless toilets, standalone architectural mirrors & medicine cabinets, floating/console vanities, Crittall & curbless showers, 9 bathtub styles, bath accessories, kitchen & laundry appliances, architectural lighting, linear/3-sided fireplaces, walk-in closets, and 3D acoustic slat walls.',
    helpers: [
      {
        call: 'THREE.Interior.materials(geom, slotMap, fallback?)',
        summary:
            'Resolves semantic material slot maps (`{ cabinet_front: "white-oak", countertop: "honed-marble", hardware: "brushed-brass" }`) into ordered `THREE.Material[]` with parent-slot fallbacks',
      },
      {
        call: 'THREE.Interior.createMaterial(preset, overrides?) / FINISH_PRESETS',
        summary:
            '45 vendor-agnostic PBR finish presets (metals, porcelain, fireclay, stainless, woods, matte paints, stone, glass, mirror & warm LED)',
      },
      {
        call: 'THREE.Interior.standardClearances(\'nkba\' | \'ada\' | \'metric-eu\')',
        summary:
            'NKBA residential, ADA accessible & EU metric kitchen/bath dimensions, rough-ins, turning circles & clearances (m)',
      },
      {
        call: 'THREE.Interior.createCabinetGroup / createCabinetRunGroup',
        summary:
            'Interactive cabinetry rigs (pull-out 3D drawers, hinged/linked doors & top-hinged lift-up uppers via KHR_interactivity)',
      },
      {
        call: 'THREE.Interior.createVanityGroup / createShowerGroup / createToiletGroup / createLightFixtureGroup',
        summary:
            'Interactive bath & lighting rigs (hinged medicine cabinets, pivoting/sliding shower glass, hinged toilet lids & real PointLight fixtures)',
      },
    ],
  },
  {
    id: 'landscape',
    namespace: 'Landscape',
    title: 'Landscape & Site',
    icon: '🌳',
    accent: '#22c55e',
    bundle: 'three-live-kit-landscape.min.js',
    importPath: 'three-live/kits/landscape',
    description:
        '8 deterministic, Boa-safe site & vegetation elements: seeded gnarled trees across 6 botanical habits (with instanced foliage sprigs/fronds and AssetResolver swap hooks), instanced shrub/grass/fern/groundcover patches, walkable graded terrain heightfields, curved retaining walls with coping, sloped walkways with curbs, stepped/raked fences, raised rectangular/L-shaped decks, and matching interactive swing gates.',
    helpers: [
      {
        call: 'THREE.Landscape.createTree(options, materials?)',
        summary:
            'Instanced 3-tone foliage canopy + gnarled spline trunk with userData.asset = {id: "tree/<habit>"} swap hook',
      },
      {
        call: 'THREE.Landscape.createPlantPatch(options, materials?)',
        summary:
            'Instanced shrub, grass, fern, or groundcover patch over a radius or polygon with optional elevationFn',
      },
    ],
  },
  {
    id: 'furniture',
    namespace: 'Furniture',
    title: 'Furniture & Furnishings',
    icon: '🛋️',
    accent: '#f59e0b',
    bundle: 'three-live-kit-furniture.min.js',
    importPath: 'three-live/kits/furniture',
    description:
        '12 grounded (y=0) residential & commercial furniture constructors with orthogonal style/arm/leg/base/cushion options, shared kit-interior finish presets, userData.frames attachment anchors, userData.clearance architectural boxes, and userData.asset swap hooks: sofas, lounge chairs & chaises, beds, nightstands, tables, chairs, desks, stools, credenzas, walkable rugs, lamps, and container-only planters.',
    helpers: [
      {
        call: 'THREE.Furniture.materials(geom, slotMap?)',
        summary:
            'Resolves semantic slots (upholstery, wood, top, metal, hardware, bedding, rug, shade, ceramic) with shared kit-interior & textile presets',
      },
      {
        call: 'THREE.Furniture.createDiningSet(options, materials?)',
        summary:
            'Table + instanced perimeter chairs (EXT_mesh_gpu_instancing) with configurable tuck',
      },
      {
        call: 'THREE.Furniture.createPlanter(options, materials?)',
        summary:
            'Grounded planter delegating optional foliage to THREE.Landscape when loaded, else an AssetResolver slot',
      },
      {
        call: 'THREE.Furniture.createLampGroup(options, materials?)',
        summary:
            'Lamp mesh + optional PointLight with KHR_interactivity tap-to-toggle switch',
      },
      {
        call: 'THREE.Furniture.createCredenzaGroup / createNightstandGroup',
        summary:
            'Interactive storage rigs with KHR_interactivity hinged doors and sliding drawers',
      },
    ],
  },
];

const
    ITEMS =
        [
          // =========================================================================
          // 1. MECHANICAL CAD (15)
          // =========================================================================
          {
            slug: 'mechanical-spur-gear',
            domain: 'mechanical',
            ctor: 'SpurGearGeometry',
            summary:
                'Involute straight & helical spur gears with bore, keyway, hub & lightening holes.',
            tags: [
              'gear', 'helical', 'pinion', 'involute', 'keyway', 'powertrain'
            ],
            orbit: {theta: 28, phi: 26, zoom: 1.22},
            variants: [
              {
                label: '24T Helical + Hub',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.24 });',
                  'const gear = new THREE.Mesh(',
                  '  new THREE.Mechanical.SpurGearGeometry({',
                  '    module: 0.04, teeth: 24, thickness: 0.14,',
                  '    helixAngleDeg: 18, bore: 0.18, keywayWidth: 0.05, keywayDepth: 0.025,',
                  '    hubRadius: 0.22, hubThickness: 0.22, lighteningHoles: 6',
                  '  }),',
                  '  mat',
                  ');',
                  'gear.rotation.x = -0.35;',
                  'scene.add(gear);',
                ]),
              },
              {
                label: '16T Straight Pinion',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.53, roughness: 0.26 });',
                  'const gear = new THREE.Mesh(',
                  '  new THREE.Mechanical.SpurGearGeometry({',
                  '    module: 0.05, teeth: 16, thickness: 0.18, bore: 0.16, keywayWidth: 0.04, keywayDepth: 0.02',
                  '  }),',
                  '  mat',
                  ');',
                  'gear.rotation.x = -0.35;',
                  'scene.add(gear);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-bevel-gear',
            domain: 'mechanical',
            ctor: 'BevelGearGeometry',
            summary:
                'Conical intersecting-axis miter & bevel gears with rear hub collar.',
            tags: ['bevel', 'miter', 'conical', 'gear', '90-degree'],
            orbit: {theta: 32, phi: 28, zoom: 1.22},
            variants: [
              {
                label: '20T Miter Gear',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.53, roughness: 0.25 });',
                  'const bevel = new THREE.Mesh(',
                  '  new THREE.Mechanical.BevelGearGeometry({',
                  '    module: 0.045, teeth: 20, mateTeeth: 20, faceWidth: 0.16,',
                  '    bore: 0.18, hubRadius: 0.22, hubLength: 0.12',
                  '  }),',
                  '  mat',
                  ');',
                  'bevel.rotation.x = 0.35;',
                  'scene.add(bevel);',
                ]),
              },
              {
                label: '14T:28T Pinion',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.24 });',
                  'const bevel = new THREE.Mesh(',
                  '  new THREE.Mechanical.BevelGearGeometry({',
                  '    module: 0.05, teeth: 14, mateTeeth: 28, bore: 0.14, hubRadius: 0.2, hubLength: 0.14',
                  '  }),',
                  '  mat',
                  ');',
                  'bevel.rotation.x = 0.35;',
                  'scene.add(bevel);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-internal-ring-gear',
            domain: 'mechanical',
            ctor: 'InternalRingGearGeometry',
            summary:
                'Annular internal-tooth planetary ring gear with outer mounting bolt circle.',
            tags: ['planetary', 'ring', 'annulus', 'gear', 'epicyclic'],
            orbit: {theta: 26, phi: 30, zoom: 1.2},
            variants: [
              {
                label: '42T Planetary Ring',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.28 });',
                  'const ring = new THREE.Mesh(',
                  '  new THREE.Mechanical.InternalRingGearGeometry({',
                  '    module: 0.035, teeth: 42, thickness: 0.16, boltCount: 8, boltHoleDiameter: 0.075',
                  '  }),',
                  '  mat',
                  ');',
                  'ring.rotation.x = -0.45;',
                  'scene.add(ring);',
                ]),
              },
              {
                label: '32T Compact Housing',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.5, roughness: 0.28 });',
                  'const ring = new THREE.Mesh(',
                  '  new THREE.Mechanical.InternalRingGearGeometry({',
                  '    module: 0.04, teeth: 32, thickness: 0.18, boltCount: 6, boltHoleDiameter: 0.08',
                  '  }),',
                  '  mat',
                  ');',
                  'ring.rotation.x = -0.45;',
                  'scene.add(ring);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-rack',
            domain: 'mechanical',
            ctor: 'RackGeometry',
            summary:
                'Linear involute gear rack bar for rack-and-pinion linear actuators.',
            tags: ['rack', 'linear', 'actuator', 'cnc', 'tooth'],
            orbit: {theta: 32, phi: 24, zoom: 1.24},
            variants: [
              {
                label: '12-Tooth Linear Rack',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.26 });',
                  'const rack = new THREE.Mesh(',
                  '  new THREE.Mechanical.RackGeometry({',
                  '    module: 0.05, teeth: 12, thickness: 0.18, backHeight: 0.14',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(rack);',
                ]),
              },
              {
                label: '18-Tooth Fine Pitch',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.54, roughness: 0.24 });',
                  'const rack = new THREE.Mesh(',
                  '  new THREE.Mechanical.RackGeometry({',
                  '    module: 0.035, teeth: 18, thickness: 0.14, backHeight: 0.11',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(rack);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-pulley',
            domain: 'mechanical',
            ctor: 'PulleyGeometry',
            summary:
                'Toothed timing, multi-groove V-belt & crowned flat-belt pulleys with flanges.',
            tags: ['pulley', 'sheave', 'v-belt', 'timing', 'gt2', 'belt'],
            orbit: {theta: 30, phi: 26, zoom: 1.22},
            variants: [
              {
                label: 'Toothed Timing Pulley',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.54, roughness: 0.22 });',
                  'const pulley = new THREE.Mesh(',
                  '  new THREE.Mechanical.PulleyGeometry({',
                  '    profile: "timing", pitchRadius: 0.42, width: 0.22, teeth: 28,',
                  '    flangeHeight: 0.05, bore: 0.16, hubRadius: 0.2, hubWidth: 0.3',
                  '  }),',
                  '  mat',
                  ');',
                  'pulley.rotation.x = 0.4;',
                  'scene.add(pulley);',
                ]),
              },
              {
                label: 'Dual-Groove V-Belt',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.3 });',
                  'const pulley = new THREE.Mesh(',
                  '  new THREE.Mechanical.PulleyGeometry({',
                  '    profile: "v-belt", pitchRadius: 0.48, width: 0.3, grooves: 2, bore: 0.18, hubRadius: 0.22',
                  '  }),',
                  '  mat',
                  ');',
                  'pulley.rotation.x = 0.4;',
                  'scene.add(pulley);',
                ]),
              },
              {
                label: 'Flat Crowned Drum',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.52, roughness: 0.28 });',
                  'const pulley = new THREE.Mesh(',
                  '  new THREE.Mechanical.PulleyGeometry({',
                  '    profile: "flat", pitchRadius: 0.44, width: 0.32, bore: 0.16',
                  '  }),',
                  '  mat',
                  ');',
                  'pulley.rotation.x = 0.4;',
                  'scene.add(pulley);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-bolt',
            domain: 'mechanical',
            ctor: 'BoltGeometry',
            summary:
                'ISO metric hex, socket-cap, countersunk & button-head bolts with helical/annular threads.',
            tags:
                ['bolt', 'screw', 'fastener', 'hex', 'socket', 'metric', 'iso'],
            orbit: {theta: 32, phi: 24, zoom: 1.24},
            variants: [
              {
                label: 'Socket Cap M10×35',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.53, roughness: 0.26 });',
                  'const bolt = new THREE.Mesh(',
                  '  new THREE.Mechanical.BoltGeometry({',
                  '    preset: "M10x35", headType: "socket", cosmeticThreads: true, scale: 15, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'bolt.rotation.z = -0.45;',
                  'scene.add(bolt);',
                ]),
              },
              {
                label: 'Hex Bolt M12×40',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.54, roughness: 0.22 });',
                  'const bolt = new THREE.Mesh(',
                  '  new THREE.Mechanical.BoltGeometry({',
                  '    preset: "M12x40", headType: "hex", cosmeticThreads: true, scale: 14, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'bolt.rotation.z = -0.45;',
                  'scene.add(bolt);',
                ]),
              },
              {
                label: 'Countersunk M8×25',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.53, roughness: 0.25 });',
                  'const bolt = new THREE.Mesh(',
                  '  new THREE.Mechanical.BoltGeometry({',
                  '    preset: "M8x25", headType: "countersunk", cosmeticThreads: true, scale: 18, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'bolt.rotation.z = -0.45;',
                  'scene.add(bolt);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-nut',
            domain: 'mechanical',
            ctor: 'NutGeometry',
            summary:
                'ISO metric chamfered hex, flanged & nylon-insert lock nuts with internal bore threads.',
            tags: ['nut', 'nyloc', 'flange', 'hex', 'fastener', 'metric'],
            orbit: {theta: 28, phi: 30, zoom: 1.24},
            variants: [
              {
                label: 'Nyloc Lock Nut M12',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.54, roughness: 0.22 });',
                  'const nut = new THREE.Mesh(',
                  '  new THREE.Mechanical.NutGeometry({ preset: "M12", nutType: "nyloc", cosmeticThreads: true, scale: 25 }),',
                  '  mat',
                  ');',
                  'nut.rotation.x = 0.35;',
                  'scene.add(nut);',
                ]),
              },
              {
                label: 'Flange Nut M10',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.53, roughness: 0.24 });',
                  'const nut = new THREE.Mesh(',
                  '  new THREE.Mechanical.NutGeometry({ preset: "M10", nutType: "flange", cosmeticThreads: true, scale: 28 }),',
                  '  mat',
                  ');',
                  'nut.rotation.x = 0.35;',
                  'scene.add(nut);',
                ]),
              },
              {
                label: 'Standard Hex M12',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.24 });',
                  'const nut = new THREE.Mesh(',
                  '  new THREE.Mechanical.NutGeometry({ preset: "M12", nutType: "hex", cosmeticThreads: true, scale: 25 }),',
                  '  mat',
                  ');',
                  'nut.rotation.x = 0.35;',
                  'scene.add(nut);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-washer',
            domain: 'mechanical',
            ctor: 'WasherGeometry',
            summary:
                'Chamfered ISO 7089 flat & wide fender load-distributing washers.',
            tags: ['washer', 'spacer', 'shim', 'fastener', 'iso'],
            orbit: {theta: 28, phi: 32, zoom: 1.22},
            variants: [
              {
                label: 'Chamfered ISO M12',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.54, roughness: 0.2 });',
                  'const washer = new THREE.Mesh(',
                  '  new THREE.Mechanical.WasherGeometry({ preset: "M12", chamfer: 0.0005, scale: 24 }),',
                  '  mat',
                  ');',
                  'washer.rotation.x = 0.45;',
                  'scene.add(washer);',
                ]),
              },
              {
                label: 'Wide Fender Washer',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.53, roughness: 0.24 });',
                  'const washer = new THREE.Mesh(',
                  '  new THREE.Mechanical.WasherGeometry({ innerDiameter: 0.18, outerDiameter: 0.68, thickness: 0.055, chamfer: 0.01 }),',
                  '  mat',
                  ');',
                  'washer.rotation.x = 0.45;',
                  'scene.add(washer);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-shaft',
            domain: 'mechanical',
            ctor: 'ShaftGeometry',
            summary:
                'Multi-stepped CNC turned drive shafts with end chamfers, D-cut flats & axial bores.',
            tags: ['shaft', 'spindle', 'axle', 'stepped', 'd-cut', 'cnc'],
            orbit: {theta: 36, phi: 24, zoom: 1.24},
            variants: [
              {
                label: '3-Step CNC Drive Shaft',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.54, roughness: 0.18 });',
                  'const shaft = new THREE.Mesh(',
                  '  new THREE.Mechanical.ShaftGeometry({',
                  '    steps: [',
                  '      { diameter: 0.22, length: 0.35, chamfer: 0.02 },',
                  '      { diameter: 0.34, length: 0.5, chamfer: 0.02 },',
                  '      { diameter: 0.26, length: 0.4, chamfer: 0.02 }',
                  '    ]',
                  '  }),',
                  '  mat',
                  ');',
                  'shaft.rotation.z = Math.PI * 0.42;',
                  'scene.add(shaft);',
                ]),
              },
              {
                label: 'D-Cut Motor Shaft',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.54, roughness: 0.22 });',
                  'const shaft = new THREE.Mesh(',
                  '  new THREE.Mechanical.ShaftGeometry({ diameter: 0.28, length: 1.1, dCut: 0.045, chamfer: 0.02 }),',
                  '  mat',
                  ');',
                  'shaft.rotation.z = Math.PI * 0.42;',
                  'scene.add(shaft);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-shaft-coupler',
            domain: 'mechanical',
            ctor: 'ShaftCouplerGeometry',
            summary:
                'Interlocking jaw-spider & split rigid clamp motor-to-leadscrew shaft couplings.',
            tags: ['coupler', 'coupling', 'jaw', 'lovejoy', 'clamp', 'motor'],
            orbit: {theta: 32, phi: 26, zoom: 1.22},
            variants: [
              {
                label: 'Jaw-Spider Coupling',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.51, roughness: 0.26 });',
                  'const coupler = new THREE.Mesh(',
                  '  new THREE.Mechanical.ShaftCouplerGeometry({',
                  '    style: "jaw-spider", outerDiameter: 0.55, length: 0.75, bore1: 0.16, bore2: 0.2, jaws: 3',
                  '  }),',
                  '  mat',
                  ');',
                  'coupler.rotation.z = 0.45;',
                  'scene.add(coupler);',
                ]),
              },
              {
                label: 'Rigid Split-Clamp',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.22 });',
                  'const coupler = new THREE.Mesh(',
                  '  new THREE.Mechanical.ShaftCouplerGeometry({',
                  '    style: "rigid-clamp", outerDiameter: 0.52, length: 0.78, bore1: 0.18, bore2: 0.18, clampScrews: true',
                  '  }),',
                  '  mat',
                  ');',
                  'coupler.rotation.z = 0.45;',
                  'scene.add(coupler);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-bearing',
            domain: 'mechanical',
            ctor: 'BearingGeometry',
            summary:
                'Deep-groove radial ball bearings with inner/outer races, steel balls, shields & flanges.',
            tags: ['bearing', 'ball-bearing', '608', 'race', 'flanged'],
            orbit: {theta: 28, phi: 28, zoom: 1.22},
            variants: [
              {
                label: 'Open Deep-Groove Bearing',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.55, roughness: 0.16 });',
                  'const brg = new THREE.Mesh(',
                  '  new THREE.Mechanical.BearingGeometry({',
                  '    innerDiameter: 0.36, outerDiameter: 0.88, width: 0.24, balls: 9, shielded: false',
                  '  }),',
                  '  mat',
                  ');',
                  'brg.rotation.x = 0.42;',
                  'scene.add(brg);',
                ]),
              },
              {
                label: 'Flanged Shielded Bearing',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.54, roughness: 0.22 });',
                  'const brg = new THREE.Mesh(',
                  '  new THREE.Mechanical.BearingGeometry({',
                  '    innerDiameter: 0.34, outerDiameter: 0.82, width: 0.24, shielded: true, flanged: true, flangeDiameter: 0.94',
                  '  }),',
                  '  mat',
                  ');',
                  'brg.rotation.x = 0.42;',
                  'scene.add(brg);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-pillow-block',
            domain: 'mechanical',
            ctor: 'PillowBlockGeometry',
            summary:
                'UCP cast-iron pedestal pillow-block mounted bearing with slotted bolt feet.',
            tags: ['pillow-block', 'ucp', 'pedestal', 'bearing', 'housing'],
            orbit: {theta: 32, phi: 24, zoom: 1.22},
            variants: [
              {
                label: 'UCP Pedestal Bearing',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.55, roughness: 0.42 });',
                  'const block = new THREE.Mesh(',
                  '  new THREE.Mechanical.PillowBlockGeometry({',
                  '    bore: 0.28, centerHeight: 0.48, baseLength: 1.35, baseWidth: 0.38, housingRadius: 0.42',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(block);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-helical-spring',
            domain: 'mechanical',
            ctor: 'HelicalSpringGeometry',
            summary:
                'Twist-free Bishop-frame compression coil spring with optional flat ground ends.',
            tags: ['spring', 'coil', 'helix', 'suspension', 'damper'],
            orbit: {theta: 28, phi: 22, zoom: 1.22},
            variants: [
              {
                label: '7-Coil Compression Spring',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.54, roughness: 0.2 });',
                  'const spring = new THREE.Mesh(',
                  '  new THREE.Mechanical.HelicalSpringGeometry({',
                  '    meanRadius: 0.32, wireRadius: 0.055, coils: 7, length: 1.15, flatEnds: true',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(spring);',
                ]),
              },
              {
                label: 'Heavy 4.5-Coil Die Spring',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf87171, metalness: 0.45, roughness: 0.38 });',
                  'const spring = new THREE.Mesh(',
                  '  new THREE.Mechanical.HelicalSpringGeometry({',
                  '    meanRadius: 0.34, wireRadius: 0.075, coils: 4.5, length: 1.0, flatEnds: true',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(spring);',
                ]),
              },
            ],
          },
          {
            slug: 'mechanical-flange-plate',
            domain: 'mechanical',
            ctor: 'FlangePlateGeometry',
            summary:
                'Circular weld-neck & slip-on mounting flange with center bore & bolt-circle holes.',
            tags: ['flange', 'plate', 'weld-neck', 'bolt-circle', 'mount'],
            orbit: {theta: 28, phi: 30, zoom: 1.22},
            variants:
                [
                  {
                    label: '8-Bolt Weld-Neck Flange',
                    code: wrapScene([
                      'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.25 });',
                      'const flange = new THREE.Mesh(',
                      '  new THREE.Mechanical.FlangePlateGeometry({',
                      '    outerRadius: 0.62, thickness: 0.12, bore: 0.42,',
                      '    boltCount: 8, boltCircleRadius: 0.48, boltHoleDiameter: 0.085,',
                      '    neckRadius: 0.28, neckHeight: 0.22',
                      '  }),',
                      '  mat',
                      ');',
                      'flange.rotation.x = -0.25;',
                      'scene.add(flange);',
                    ]),
                  },
                  {
                    label: '4-Bolt Flat Plate',
                    code:
                        wrapScene(
                            [
                              'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.52, roughness: 0.28 });',
                              'const flange = new THREE.Mesh(',
                              '  new THREE.Mechanical.FlangePlateGeometry({',
                              '    outerRadius: 0.55, thickness: 0.1, bore: 0.3, boltCount: 4, boltCircleRadius: 0.4, boltHoleDiameter: 0.09',
                              '  }),',
                              '  mat',
                              ');',
                              'flange.rotation.x = -0.25;',
                              'scene.add(flange);',
                            ]),
                  },
                ],
          },
          {
            slug: 'mechanical-profile-extrusion',
            domain: 'mechanical',
            ctor: 'ProfileExtrusionGeometry',
            summary:
                '7 structural profiles: T-slot framing, I-beam, C-channel, L-angle, rectangular/round tubes & hex bar.',
            tags: [
              't-slot', '8020', 'i-beam', 'c-channel', 'extrusion', 'structural'
            ],
            orbit: {theta: 34, phi: 26, zoom: 1.22},
            variants: [
              {
                label: 'T-Slot Aluminum Extrusion',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.53, roughness: 0.24 });',
                  'const beam = new THREE.Mesh(',
                  '  new THREE.Mechanical.ProfileExtrusionGeometry({',
                  '    profile: "t-slot", width: 0.45, height: 0.45, length: 1.25',
                  '  }),',
                  '  mat',
                  ');',
                  'beam.rotation.x = 0.35;',
                  'scene.add(beam);',
                ]),
              },
              {
                label: 'Wide-Flange Steel I-Beam',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.32, roughness: 0.28 });',
                  'const beam = new THREE.Mesh(',
                  '  new THREE.Mechanical.ProfileExtrusionGeometry({',
                  '    profile: "i-beam", width: 0.48, height: 0.58, length: 1.35, wallThickness: 0.055',
                  '  }),',
                  '  mat',
                  ');',
                  'beam.rotation.x = 0.3;',
                  'scene.add(beam);',
                ]),
              },
              {
                label: 'Structural C-Channel',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.28, roughness: 0.32 });',
                  'const beam = new THREE.Mesh(',
                  '  new THREE.Mechanical.ProfileExtrusionGeometry({',
                  '    profile: "c-channel", width: 0.36, height: 0.54, length: 1.3, wallThickness: 0.055',
                  '  }),',
                  '  mat',
                  ');',
                  'beam.rotation.x = 0.3;',
                  'scene.add(beam);',
                ]),
              },
              {
                label: 'L-Angle Steel Bracket',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.32, roughness: 0.26 });',
                  'const beam = new THREE.Mesh(',
                  '  new THREE.Mechanical.ProfileExtrusionGeometry({',
                  '    profile: "l-angle", width: 0.46, height: 0.46, length: 1.3, wallThickness: 0.06',
                  '  }),',
                  '  mat',
                  ');',
                  'beam.rotation.x = 0.32;',
                  'scene.add(beam);',
                ]),
              },
              {
                label: 'Hollow Rectangular Tube',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x7dd3fc, metalness: 0.3, roughness: 0.25 });',
                  'const beam = new THREE.Mesh(',
                  '  new THREE.Mechanical.ProfileExtrusionGeometry({',
                  '    profile: "rect-tube", width: 0.52, height: 0.36, length: 1.35, wallThickness: 0.05',
                  '  }),',
                  '  mat',
                  ');',
                  'beam.rotation.x = 0.32;',
                  'scene.add(beam);',
                ]),
              },
            ],
          },

          // =========================================================================
          // 2. ARCHITECTURE & AEC (10)
          // =========================================================================
          {
            slug: 'architecture-wall',
            domain: 'architecture',
            ctor: 'WallGeometry',
            summary:
                'Walls with rectangular, Roman, segmental & pointed Gothic openings, segmented baseboards & cornices.',
            tags: ['wall', 'facade', 'opening', 'baseboard', 'cornice', 'room'],
            orbit: {theta: 24, phi: 18, zoom: 1.2},
            variants: [
              {
                label: 'Arched Facade + Moldings',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.78, metalness: 0.04 });',
                  'const wall = new THREE.Mesh(',
                  '  new THREE.Architecture.WallGeometry({',
                  '    length: 5.4, height: 3.1, thickness: 0.26,',
                  '    baseboardHeight: 0.14, corniceHeight: 0.16, origin: "center",',
                  '    openings: [',
                  '      { x: -1.65, sillHeight: 0.85, width: 1.0, height: 1.45, arch: "pointed" },',
                  '      { x: 0, sillHeight: 0, width: 1.05, height: 2.25, arch: "semicircular" },',
                  '      { x: 1.65, sillHeight: 0.85, width: 1.0, height: 1.45, arch: "segmental" }',
                  '    ]',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(wall);',
                ]),
              },
              {
                label: 'Interior Partition Wall',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.82 });',
                  'const wall = new THREE.Mesh(',
                  '  new THREE.Architecture.WallGeometry({',
                  '    length: 4.4, height: 2.8, thickness: 0.18, baseboardHeight: 0.12, origin: "center",',
                  '    openings: [',
                  '      { x: -0.95, y: 0, width: 0.95, height: 2.1 },',
                  '      { x: 1.0, y: 0.9, width: 1.3, height: 1.2 }',
                  '    ]',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(wall);',
                ]),
              },
            ],
          },
          {
            slug: 'architecture-wall-network',
            domain: 'architecture',
            ctor: 'WallNetworkGeometry',
            summary:
                'Connected multi-wall floor plans with automatic L-corner miters, T/X-junction trims, mixed heights & openings.',
            tags: ['wall', 'floorplan', 'miter', 'junction', 'room', 'network'],
            orbit: {theta: 35, phi: 32, zoom: 1.3},
            variants: [
              {
                label: 'Two-Room Plan + T-Junction',
                code: wrapScene([
                  'const mats = [',
                  '  new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.78 }),',
                  '  new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.82 }),',
                  '  new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.7 }),',
                  '];',
                  'const walls = new THREE.Mesh(',
                  '  new THREE.Architecture.WallNetworkGeometry({',
                  '    defaultHeight: 2.8, defaultThickness: 0.2, baseboardHeight: 0.12,',
                  '    walls: [',
                  '      { start: [-3, -2], end: [3, -2], openings: [{ x: -1.4, y: 0, width: 0.95, height: 2.1 }, { x: 1.5, y: 0.9, width: 1.2, height: 1.2 }] },',
                  '      { start: [3, -2], end: [3, 2] },',
                  '      { start: [3, 2], end: [-3, 2] },',
                  '      { start: [-3, 2], end: [-3, -2] },',
                  '      { start: [0, -2], end: [0, 2], thickness: 0.14, openings: [{ x: 0.2, y: 0, width: 0.9, height: 2.1 }] }',
                  '    ]',
                  '  }),',
                  '  mats',
                  ');',
                  'scene.add(walls);',
                ]),
              },
              {
                label: 'Mixed-Height Shower Pony Wall',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.75 });',
                  'const walls = new THREE.Mesh(',
                  '  new THREE.Architecture.WallNetworkGeometry({',
                  '    walls: [',
                  '      { start: [-2.5, 0], end: [2.5, 0], thickness: 0.22, height: 2.8 },',
                  '      { start: [0, 0], end: [0, 2.0], thickness: 0.14, height: 1.15 },',
                  '      { start: [2.5, 0], end: [2.5, 2.2], thickness: 0.22, height: 2.8 }',
                  '    ]',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(walls);',
                ]),
              },
            ],
          },
          {
            slug: 'architecture-slab',
            domain: 'architecture',
            ctor: 'SlabGeometry',
            summary:
                'Horizontal floor, ceiling & mezzanine slabs with rectangular stairwell & circular skylight cutouts.',
            tags: [
              'slab', 'floor', 'ceiling', 'mezzanine', 'skylight', 'stairwell'
            ],
            orbit: {theta: 32, phi: 34, zoom: 1.2},
            variants: [
              {
                label: 'Stairwell + Skylight Cutouts',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.75, metalness: 0.08 });',
                  'const slab = new THREE.Mesh(',
                  '  new THREE.Architecture.SlabGeometry({',
                  '    width: 6.0, depth: 4.6, thickness: 0.28, origin: "center",',
                  '    openings: [',
                  '      { shape: "rect", x: -1.35, z: 0.3, width: 1.3, depth: 2.6 },',
                  '      { shape: "circle", x: 1.45, z: -0.4, radius: 0.9 }',
                  '    ]',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(slab);',
                ]),
              },
              {
                label: 'Ceiling Cutouts for Recessed Cove & Linear Channel',
                // Housings rise above the ceiling plane: view from below.
                orbit: {theta: 30, phi: -32, zoom: 1.2},
                code: wrapScene([
                  'const cove = THREE.Architecture.createRecessedCove({ profile: \"shelf\", length: 3.2 });',
                  'const chan = THREE.Architecture.createRecessedLinearChannel({ length: 2.4, width: 0.06 });',
                  'const ceilingMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.8 });',
                  'const ledMat = new THREE.MeshStandardMaterial({ color: 0xfef3c7, emissive: 0xfde68a, emissiveIntensity: 2.0 });',
                  'const slab = new THREE.Mesh(',
                  '  new THREE.Architecture.SlabGeometry({',
                  '    width: 4.4, depth: 3.2, thickness: 0.05, origin: \"top\",',
                  '    openings: [',
                  '      { ...cove.userData.cutout, z: -0.8 },',
                  '      { ...chan.userData.cutout, z: 0.8 }',
                  '    ]',
                  '  }),',
                  '  ceilingMat',
                  ');',
                  'slab.position.y = 0.05;',
                  'scene.add(slab);',
                  'const coveMesh = new THREE.Mesh(cove, [ceilingMat, ledMat]);',
                  'coveMesh.position.set(0, 0.0, -0.8);',
                  'scene.add(coveMesh);',
                  'const chanMesh = new THREE.Mesh(chan, [new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.6, roughness: 0.3 }), ledMat]);',
                  'chanMesh.position.set(0, 0.0, 0.8);',
                  'scene.add(chanMesh);',
                ]),
              },
            ],
          },
          {
            slug: 'architecture-staircase',
            domain: 'architecture',
            ctor: 'StaircaseGeometry',
            summary:
                'IBC 7-11 compliant straight, L-landing, U-switchback & spiral stairs with solid or open stringers.',
            tags: [
              'staircase', 'stairs', 'spiral', 'switchback', 'landing', 'ibc'
            ],
            orbit: {theta: 34, phi: 24, zoom: 1.18},
            variants: [
              {
                label: 'Spiral Staircase',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.42, metalness: 0.35 });',
                  'const stair = new THREE.Mesh(',
                  '  new THREE.Architecture.StaircaseGeometry({',
                  '    mode: "spiral", rise: 2.9, width: 0.95, turns: 1.15, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(stair);',
                ]),
              },
              {
                label: 'U-Shape Switchback',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.72 });',
                  'const stair = new THREE.Mesh(',
                  '  new THREE.Architecture.StaircaseGeometry({',
                  '    mode: "u-shape", turn: "right", rise: 2.8, width: 1.0, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(stair);',
                ]),
              },
              {
                label: 'L-Shape Landing',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.7 });',
                  'const stair = new THREE.Mesh(',
                  '  new THREE.Architecture.StaircaseGeometry({',
                  '    mode: "l-shape", turn: "left", rise: 2.8, width: 1.05, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(stair);',
                ]),
              },
              {
                label: 'Open-Stringer Straight',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.35, roughness: 0.32 });',
                  'const stair = new THREE.Mesh(',
                  '  new THREE.Architecture.StaircaseGeometry({',
                  '    mode: "straight", rise: 2.6, width: 1.1, solid: false, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(stair);',
                ]),
              },
            ],
          },
          {
            slug: 'architecture-roof',
            domain: 'architecture',
            ctor: 'RoofGeometry',
            summary:
                '6 architectural roof silhouettes: gable, hip, mansard, gambrel, shed & commercial flat-parapet.',
            tags: ['roof', 'gable', 'hip', 'mansard', 'gambrel', 'parapet'],
            orbit: {theta: 32, phi: 24, zoom: 1.2},
            variants: [
              {
                label: 'Gambrel Vaulted Shell',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.55, metalness: 0.15 });',
                  'const roof = new THREE.Mesh(',
                  '  new THREE.Architecture.RoofGeometry({',
                  '    style: "gambrel", width: 5.2, depth: 6.4, height: 2.3, solid: false, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(roof);',
                ]),
              },
              {
                label: 'Hip Roof',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xa78bfa, roughness: 0.6, metalness: 0.25 });',
                  'const roof = new THREE.Mesh(',
                  '  new THREE.Architecture.RoofGeometry({',
                  '    style: "hip", width: 5.5, depth: 7.5, pitchDeg: 32, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(roof);',
                ]),
              },
              {
                label: 'Mansard Dual-Pitch',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.5, metalness: 0.3 });',
                  'const roof = new THREE.Mesh(',
                  '  new THREE.Architecture.RoofGeometry({',
                  '    style: "mansard", width: 5.6, depth: 7.0, height: 2.2, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(roof);',
                ]),
              },
              {
                label: 'Flat-Parapet Commercial',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.78 });',
                  'const roof = new THREE.Mesh(',
                  '  new THREE.Architecture.RoofGeometry({',
                  '    style: "flat-parapet", width: 6.0, depth: 7.2, height: 0.85, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(roof);',
                ]),
              },
              {
                label: 'Classic Gable Roof',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf87171, roughness: 0.58, metalness: 0.12 });',
                  'const roof = new THREE.Mesh(',
                  '  new THREE.Architecture.RoofGeometry({',
                  '    style: "gable", width: 5.4, depth: 7.0, pitchDeg: 34, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(roof);',
                ]),
              },
              {
                label: 'Mono-Pitch Shed Roof',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.45, metalness: 0.35 });',
                  'const roof = new THREE.Mesh(',
                  '  new THREE.Architecture.RoofGeometry({',
                  '    style: "shed", width: 5.4, depth: 6.6, pitchDeg: 18, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(roof);',
                ]),
              },
            ],
          },
          {
            slug: 'architecture-door',
            domain: 'architecture',
            ctor: 'DoorGeometry',
            summary:
                '10 leaf styles × 6 operations (swing, patio slider, barn, pocket, bifold & closet bypass), trimless returns, two-finish frames & hardware.',
            tags: [
              'door', 'swing', 'barn', 'bifold', 'pocket', 'french', 'arched'
            ],
            orbit: {theta: 26, phi: 18, zoom: 1.2},
            variants: [
              {
                label: 'Double Arched Swing (40% Open)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xfb923c, roughness: 0.45, metalness: 0.12 });',
                  'const door = new THREE.Mesh(',
                  '  new THREE.Architecture.DoorGeometry({',
                  '    style: "arched", operation: "swing", leaves: 2, width: 1.65, height: 2.25,',
                  '    openFraction: 0.4, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(door);',
                ]),
              },
              {
                label: 'Exposed-Rail Barn Door',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.48, metalness: 0.2 });',
                  'const door = new THREE.Mesh(',
                  '  new THREE.Architecture.DoorGeometry({',
                  '    style: "panel-2", operation: "barn", width: 1.05, height: 2.15, openFraction: 0.55, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(door);',
                ]),
              },
              {
                label: '4-Leaf Louvered Bifold',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.65 });',
                  'const door = new THREE.Mesh(',
                  '  new THREE.Architecture.DoorGeometry({',
                  '    style: "louvered", operation: "bifold", leaves: 4, width: 1.65, height: 2.1, openFraction: 0.55, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(door);',
                ]),
              },
              {
                label: '4-Panel Hinged Swing',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.6 });',
                  'const door = new THREE.Mesh(',
                  '  new THREE.Architecture.DoorGeometry({',
                  '    style: "panel-4", operation: "swing", width: 0.95, height: 2.1, openAngleDeg: 38, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(door);',
                ]),
              },
              {
                label: 'OXO Sliding Patio Door',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.38, metalness: 0.45 });',
                  'const door = new THREE.Mesh(',
                  '  new THREE.Architecture.DoorGeometry({',
                  '    style: "french", operation: "slider", trackPattern: "OXO", width: 2.4, height: 2.15, openFraction: 0.6, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(door);',
                ]),
              },
              {
                label: 'Recessed Pocket Door',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.55 });',
                  'const door = new THREE.Mesh(',
                  '  new THREE.Architecture.DoorGeometry({',
                  '    style: "vision-lite", operation: "pocket", width: 1.0, height: 2.1, openFraction: 0.5, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(door);',
                ]),
              },
              {
                label: 'Trimless 3-Panel Bypass Closet',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xe7e5e4, roughness: 0.6 });',
                  'const hw = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.3 });',
                  'const doorGeo = new THREE.Architecture.DoorGeometry({',
                  '  style: \"flush\", operation: \"bypass\", leaves: 3, trimless: true, width: 2.4, height: 2.4, openFraction: 1, origin: \"center\"',
                  '});',
                  'const door = new THREE.Mesh(doorGeo, THREE.Architecture.materials(doorGeo, { frame: mat, hardware: hw }));',
                  'scene.add(door);',
                ]),
              },
              {
                label: 'Trimless Pocket Door (Edge Pull + Return Grille)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf5f5f4, roughness: 0.55 });',
                  'const hw = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.8, roughness: 0.25 });',
                  'const doorGeo = new THREE.Architecture.DoorGeometry({',
                  '  style: \"flush\", operation: \"pocket\", pocketRecess: \"flush\", trimless: true, returnGrille: true, width: 0.9, height: 2.1, openFraction: 0.3, origin: \"center\"',
                  '});',
                  'const door = new THREE.Mesh(doorGeo, THREE.Architecture.materials(doorGeo, { frame: mat, hardware: hw }));',
                  'scene.add(door);',
                ]),
              },
              {
                label: 'Clad French Slider (Two-Finish Frame)',
                code: wrapScene([
                  'const door = new THREE.Mesh(',
                  '  new THREE.Architecture.DoorGeometry({',
                  '    style: \"french\", operation: \"slider\", splitFrame: true, width: 2.0, height: 2.2, openFraction: 0.4, origin: \"center\"',
                  '  }),',
                  '  [',
                  '    new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.8, roughness: 0.3 }),',
                  '    new THREE.MeshStandardMaterial({ color: 0xbae6fd, transparent: true, opacity: 0.35 }),',
                  '    new THREE.MeshStandardMaterial({ color: 0x1f2937, metalness: 0.7 }),',
                  '    new THREE.MeshStandardMaterial({ color: 0xfafaf9, roughness: 0.6 })',
                  '  ]',
                  ');',
                  'scene.add(door);',
                ]),
              },
            ],
          },
          {
            slug: 'architecture-window',
            domain: 'architecture',
            ctor: 'WindowGeometry',
            summary:
                '12 window styles: arched fanlight, round oculus, butt-glazed corner-90, double-hung, casement, slider, awning, hopper & mullion grids.',
            tags: [
              'window', 'casement', 'double-hung', 'sash', 'mullion', 'arched'
            ],
            orbit: {theta: 26, phi: 18, zoom: 1.22},
            variants: [
              {
                label: 'Arched Fanlight Window',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.52, metalness: 0.15 });',
                  'const win = new THREE.Mesh(',
                  '  new THREE.Architecture.WindowGeometry({',
                  '    style: "arched", width: 1.3, height: 1.75, cols: 2, rows: 2, sill: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(win);',
                ]),
              },
              {
                label: 'Double Casement (Open)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4, metalness: 0.45 });',
                  'const win = new THREE.Mesh(',
                  '  new THREE.Architecture.WindowGeometry({',
                  '    style: "casement", leaves: 2, width: 1.4, height: 1.35, openFraction: 0.55, casing: true, sill: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(win);',
                ]),
              },
              {
                label: 'Double-Hung Sash',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.58 });',
                  'const win = new THREE.Mesh(',
                  '  new THREE.Architecture.WindowGeometry({',
                  '    style: "double-hung", width: 1.15, height: 1.55, cols: 2, rows: 2, openFraction: 0.45, topOpenFraction: 0.3, casing: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(win);',
                ]),
              },
              {
                label: 'Top-Hinged Awning Window',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.42, metalness: 0.35 });',
                  'const win = new THREE.Mesh(',
                  '  new THREE.Architecture.WindowGeometry({',
                  '    style: "awning", width: 1.35, height: 0.95, openFraction: 0.65, casing: true, sill: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(win);',
                ]),
              },
              {
                label: '3-Track Sliding Window',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.45, metalness: 0.4 });',
                  'const win = new THREE.Mesh(',
                  '  new THREE.Architecture.WindowGeometry({',
                  '    style: "slider", trackPattern: "XOX", width: 1.85, height: 1.2, openFraction: 0.55, sill: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(win);',
                ]),
              },
              {
                label: 'Round Oculus Window',
                code: wrapScene([
                  'const win = new THREE.Mesh(',
                  '  new THREE.Architecture.WindowGeometry({ style: \"round\", width: 0.9, origin: \"center\" }),',
                  '  [new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.5 }), new THREE.MeshStandardMaterial({ color: 0xbae6fd, transparent: true, opacity: 0.4 })]',
                  ');',
                  'scene.add(win);',
                ]),
              },
              {
                label: 'Butt-Glazed Corner-90 Window',
                code: wrapScene([
                  'const win = new THREE.Mesh(',
                  '  new THREE.Architecture.WindowGeometry({ style: \"corner-90\", width: 1.6, returnWidth: 1.2, height: 1.3, origin: \"center\" }),',
                  '  [new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.6, roughness: 0.35 }), new THREE.MeshStandardMaterial({ color: 0xbae6fd, transparent: true, opacity: 0.4 })]',
                  ');',
                  'win.position.set(-0.3, 0, 0.5);',
                  'scene.add(win);',
                ]),
              },
            ],
          },
          {
            slug: 'architecture-railing',
            domain: 'architecture',
            ctor: 'RailingGeometry',
            summary:
                'IBC code-spaced baluster, turned spindle, horizontal-bar, panel, frameless glass, cable & mitered pony-wall guardrails along sloped / curved polyline paths.',
            tags: ['railing', 'balustrade', 'guardrail', 'handrail', 'balcony'],
            orbit: {theta: 28, phi: 20, zoom: 1.22},
            variants: [
              {
                label: 'IBC Baluster Guardrail',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.51, roughness: 0.28 });',
                  'const rail = new THREE.Mesh(',
                  '  new THREE.Architecture.RailingGeometry({',
                  '    style: "baluster", length: 2.8, height: 1.07, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(rail);',
                ]),
              },
              {
                label: 'Horizontal-Bar Cable Rail',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.53, roughness: 0.22 });',
                  'const rail = new THREE.Mesh(',
                  '  new THREE.Architecture.RailingGeometry({',
                  '    style: "horizontal-bar", length: 2.8, height: 1.07, horizontalBars: 6, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(rail);',
                ]),
              },
              {
                label: 'Modern Infill-Panel Guardrail',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x7dd3fc, metalness: 0.45, roughness: 0.22 });',
                  'const rail = new THREE.Mesh(',
                  '  new THREE.Architecture.RailingGeometry({',
                  '    style: "panel", length: 2.8, height: 1.07, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(rail);',
                ]),
              },
              {
                label: 'Cable Rail on Stair + Landing',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.6, roughness: 0.25 });',
                  'const rail = new THREE.Mesh(',
                  '  new THREE.Architecture.RailingGeometry({',
                  '    style: \"cable\", path: [[-1.8, 0, 0], [0.8, 1.6, 0], [1.8, 1.6, 0]]',
                  '  }),',
                  '  mat',
                  ');',
                  'rail.position.y = -1.3;',
                  'scene.add(rail);',
                ]),
              },
              {
                label: 'Curved Cable Rail',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.55, roughness: 0.25 });',
                  'const path = [];',
                  'for (let i = 0; i <= 10; i++) {',
                  '  const a = Math.PI * (0.15 + 0.7 * i / 10);',
                  '  path.push([2.2 * Math.cos(a), 0, 1.2 - 2.2 * Math.sin(a)]);',
                  '}',
                  'const rail = new THREE.Mesh(new THREE.Architecture.RailingGeometry({ style: \"cable\", path, origin: \"center\" }), mat);',
                  'scene.add(rail);',
                ]),
              },
              {
                label: 'Frameless Spigot Glass Balustrade',
                code: wrapScene([
                  'const geo = new THREE.Architecture.RailingGeometry({ style: "glass", mountStyle: "spigot", length: 2.8, height: 1.07, origin: "center" });',
                  'const rail = new THREE.Mesh(geo, THREE.Architecture.materials(geo, { hardware: 0xc0c4c8 }));',
                  'scene.add(rail);',
                ]),
              },
              {
                label: 'Mitered Pony-Wall Guardrail',
                code: wrapScene([
                  'const geo = new THREE.Architecture.RailingGeometry({ style: "pony-wall", capStyle: "overhang", path: [[-1.5, 0, 0], [0.5, 0, 0], [0.5, 0, 1.5]], height: 1.07, origin: "center" });',
                  'const rail = new THREE.Mesh(geo, THREE.Architecture.materials(geo, { wall: 0xf0ede6, cap: 0x8b6b4a }));',
                  'scene.add(rail);',
                ]),
              },
            ],
          },
          {
            slug: 'architecture-wall-handrail',
            domain: 'architecture',
            ctor: 'WallHandrailGeometry',
            summary:
                'Wall-mounted round/square stair & corridor handrails with mounting brackets, ADA 90° mitered returns & optional underside LED strip.',
            tags: ['handrail', 'wall-handrail', 'ada', 'stair', 'railing', 'led'],
            orbit: {theta: 28, phi: 18, zoom: 1.25},
            variants: [
              {
                label: 'Sloped Stair Wall Handrail + LED',
                code: wrapScene([
                  'const hr = THREE.Architecture.createWallHandrailGroup(',
                  '  { path: [[-1.4, -0.7, 0], [1.4, 0.9, 0]], wallNormal: [0, 0, 1], profile: "round", returns: true, ledStrip: true },',
                  '  { rail: 0x8b6b4a, hardware: 0x26292d, led: 0xfff4df }',
                  ');',
                  'scene.add(hr);',
                ]),
              },
              {
                label: 'Square Corridor Wall Handrail',
                code: wrapScene([
                  'const geo = new THREE.Architecture.WallHandrailGeometry({',
                  '  path: [[-1.4, 0, 0], [1.4, 0, 0]], wallNormal: [0, 0, 1], profile: "square", diameter: 0.04, returns: true',
                  '});',
                  'scene.add(new THREE.Mesh(geo, THREE.Architecture.materials(geo, { rail: 0xcbd5e1, hardware: 0x94a3b8 })));',
                ]),
              },
            ],
          },
          {
            slug: 'architecture-column',
            domain: 'architecture',
            ctor: 'ColumnGeometry',
            summary:
                'Classical fluted, Doric, Tuscan, square-pilaster & structural steel H-columns with entasis.',
            tags: ['column', 'pillar', 'doric', 'tuscan', 'fluted', 'pilaster'],
            orbit: {theta: 28, phi: 18, zoom: 1.2},
            variants: [
              {
                label: 'Fluted Classical Column',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.68, metalness: 0.05 });',
                  'const col = new THREE.Mesh(',
                  '  new THREE.Architecture.ColumnGeometry({',
                  '    style: "fluted", height: 2.8, radius: 0.26, flutes: 20, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(col);',
                ]),
              },
              {
                label: 'Doric Order',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.72 });',
                  'const col = new THREE.Mesh(',
                  '  new THREE.Architecture.ColumnGeometry({',
                  '    style: "doric", height: 2.8, radius: 0.26, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(col);',
                ]),
              },
              {
                label: 'Tuscan Order',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xd6d3d1, roughness: 0.74 });',
                  'const col = new THREE.Mesh(',
                  '  new THREE.Architecture.ColumnGeometry({',
                  '    style: "tuscan", height: 2.8, radius: 0.26, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(col);',
                ]),
              },
              {
                label: 'Structural Steel H-Column',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.52, roughness: 0.3 });',
                  'const col = new THREE.Mesh(',
                  '  new THREE.Architecture.ColumnGeometry({',
                  '    style: "h-column", height: 2.8, radius: 0.24, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(col);',
                ]),
              },
            ],
          },
          {
            slug: 'architecture-archway',
            domain: 'architecture',
            ctor: 'ArchwayGeometry',
            summary:
                'Masonry Roman semicircular, segmental & pointed Gothic portals with keystone & imposts.',
            tags:
                ['archway', 'portal', 'roman', 'gothic', 'keystone', 'masonry'],
            orbit: {theta: 26, phi: 18, zoom: 1.2},
            variants: [
              {
                label: 'Pointed Gothic Portal',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xd6d3d1, roughness: 0.78, metalness: 0.05 });',
                  'const arch = new THREE.Mesh(',
                  '  new THREE.Architecture.ArchwayGeometry({',
                  '    profile: "pointed", span: 1.8, height: 2.6, pierWidth: 0.45, depth: 0.45,',
                  '    keystone: true, impost: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(arch);',
                ]),
              },
              {
                label: 'Roman Semicircular Arch',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.75 });',
                  'const arch = new THREE.Mesh(',
                  '  new THREE.Architecture.ArchwayGeometry({',
                  '    profile: "semicircular", span: 1.9, height: 2.5, keystone: true, impost: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(arch);',
                ]),
              },
            ],
          },

          // =========================================================================
          // 3. INDUSTRIAL & PROCESS PLANT (10)
          // =========================================================================
          {
            slug: 'industrial-pipe-run',
            domain: 'industrial',
            ctor: 'PipeRunGeometry',
            summary:
                '3D multi-waypoint process pipe routing with smooth bent elbows & ASME weld-neck flanges.',
            tags: ['pipe', 'piping', 'manifold', 'flange', 'elbow', 'plumbing'],
            orbit: {theta: 34, phi: 24, zoom: 1.22},
            variants: [
              {
                label: '3D Z-Bend DN100 Run',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.49, roughness: 0.28 });',
                  'const pipe = new THREE.Mesh(',
                  '  new THREE.Industrial.PipeRunGeometry({',
                  '    size: "DN100", flangedEnds: true,',
                  '    waypoints: [[-0.8, -0.45, 0.4], [0.2, -0.45, 0.4], [0.2, 0.45, 0.4], [0.2, 0.45, -0.55]]',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(pipe);',
                ]),
              },
              {
                label: 'U-Loop Manifold DN80',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.22 });',
                  'const pipe = new THREE.Mesh(',
                  '  new THREE.Industrial.PipeRunGeometry({',
                  '    size: "DN80", flangedEnds: true,',
                  '    waypoints: [[-0.6, -0.4, 0], [-0.6, 0.45, 0], [0.6, 0.45, 0], [0.6, -0.4, 0]]',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(pipe);',
                ]),
              },
            ],
          },
          {
            slug: 'industrial-pipe-fitting',
            domain: 'industrial',
            ctor: 'PipeFittingGeometry',
            summary:
                'ASME flanged 90°/45° elbows, tees, 4-way crosses, concentric/eccentric reducers & end caps.',
            tags: ['fitting', 'tee', 'elbow', 'cross', 'reducer', 'flanged'],
            orbit: {theta: 32, phi: 26, zoom: 1.24},
            variants: [
              {
                label: 'Flanged Reducing Tee',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.53, roughness: 0.26 });',
                  'const tee = new THREE.Mesh(',
                  '  new THREE.Industrial.PipeFittingGeometry({',
                  '    kind: "tee", size: "DN125", secondarySize: "DN80", flanged: true',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(tee);',
                ]),
              },
              {
                label: 'Flanged 90° Elbow',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.24 });',
                  'const elbow = new THREE.Mesh(',
                  '  new THREE.Industrial.PipeFittingGeometry({ kind: "elbow-90", size: "DN125", flanged: true }),',
                  '  mat',
                  ');',
                  'scene.add(elbow);',
                ]),
              },
              {
                label: '4-Way Flanged Cross',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.49, roughness: 0.3 });',
                  'const cross = new THREE.Mesh(',
                  '  new THREE.Industrial.PipeFittingGeometry({ kind: "cross", size: "DN100", flanged: true }),',
                  '  mat',
                  ');',
                  'scene.add(cross);',
                ]),
              },
              {
                label: 'Concentric Flanged Reducer',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.51, roughness: 0.25 });',
                  'const red = new THREE.Mesh(',
                  '  new THREE.Industrial.PipeFittingGeometry({ kind: "reducer", size: "DN150", secondarySize: "DN80", flanged: true }),',
                  '  mat',
                  ');',
                  'scene.add(red);',
                ]),
              },
            ],
          },
          {
            slug: 'industrial-valve',
            domain: 'industrial',
            ctor: 'ValveGeometry',
            summary:
                'Handwheel gate, quarter-turn ball, wafer butterfly, pneumatic diaphragm control & check valves.',
            tags: [
              'valve', 'gate', 'ball-valve', 'butterfly', 'pneumatic',
              'actuator'
            ],
            orbit: {theta: 32, phi: 22, zoom: 1.22},
            variants: [
              {
                label: 'Rising-Stem Gate Valve',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xfca5a5, metalness: 0.28, roughness: 0.32 });',
                  'const valve = new THREE.Mesh(',
                  '  new THREE.Industrial.ValveGeometry({ kind: "gate-handwheel", size: "DN125", openFraction: 0.75 }),',
                  '  mat',
                  ');',
                  'scene.add(valve);',
                ]),
              },
              {
                label: 'Pneumatic Control Valve',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x22c55e, metalness: 0.55, roughness: 0.35 });',
                  'const valve = new THREE.Mesh(',
                  '  new THREE.Industrial.ValveGeometry({ kind: "pneumatic-control", size: "DN100", openFraction: 0.5 }),',
                  '  mat',
                  ');',
                  'scene.add(valve);',
                ]),
              },
              {
                label: 'Quarter-Turn Ball Valve',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.52, roughness: 0.26 });',
                  'const valve = new THREE.Mesh(',
                  '  new THREE.Industrial.ValveGeometry({ kind: "ball-lever", size: "DN100", openFraction: 0.35 }),',
                  '  mat',
                  ');',
                  'scene.add(valve);',
                ]),
              },
              {
                label: 'Wafer Butterfly Valve',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.47, roughness: 0.3 });',
                  'const valve = new THREE.Mesh(',
                  '  new THREE.Industrial.ValveGeometry({ kind: "butterfly", size: "DN150", openFraction: 0.45 }),',
                  '  mat',
                  ');',
                  'scene.add(valve);',
                ]),
              },
              {
                label: 'Swing Check Valve',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.53, roughness: 0.24 });',
                  'const valve = new THREE.Mesh(',
                  '  new THREE.Industrial.ValveGeometry({ kind: "check", size: "DN125" }),',
                  '  mat',
                  ');',
                  'scene.add(valve);',
                ]),
              },
            ],
          },
          {
            slug: 'industrial-centrifugal-pump',
            domain: 'industrial',
            ctor: 'CentrifugalPumpGeometry',
            summary:
                'ANSI end-suction volute pump + OSHA coupling guard + finned TEFC motor on structural skid.',
            tags: ['pump', 'centrifugal', 'motor', 'skid', 'volute', 'process'],
            orbit: {theta: 34, phi: 22, zoom: 1.22},
            variants: [
              {
                label: '22 kW Process Pump Skid',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.47, roughness: 0.34 });',
                  'const pump = new THREE.Mesh(',
                  '  new THREE.Industrial.CentrifugalPumpGeometry({',
                  '    suctionSize: "DN100", dischargeSize: "DN80", motorPowerKw: 22, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(pump);',
                ]),
              },
            ],
          },
          {
            slug: 'industrial-pallet-rack',
            domain: 'industrial',
            ctor: 'PalletRackGeometry',
            summary:
                'Multi-bay, multi-level selective warehouse pallet racking with uprights, beams & deck bars.',
            tags: ['rack', 'pallet', 'warehouse', 'shelving', 'logistics'],
            orbit: {theta: 28, phi: 20, zoom: 1.18},
            variants: [
              {
                label: '2-Bay × 3-Level Rack',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xfb923c, metalness: 0.52, roughness: 0.4 });',
                  'const rack = new THREE.Mesh(',
                  '  new THREE.Industrial.PalletRackGeometry({',
                  '    bays: 2, levels: 3, bayWidth: 2.3, depth: 1.05, height: 3.8, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(rack);',
                ]),
              },
            ],
          },
          {
            slug: 'industrial-conveyor',
            domain: 'industrial',
            ctor: 'ConveyorGeometry',
            summary:
                'Horizontal & inclined live-roller or belt conveyors with side guides & adjustable support legs.',
            tags:
                ['conveyor', 'roller', 'belt', 'factory', 'material-handling'],
            orbit: {theta: 32, phi: 24, zoom: 1.2},
            variants: [
              {
                label: 'Live-Roller Conveyor',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.51, roughness: 0.28 });',
                  'const conv = new THREE.Mesh(',
                  '  new THREE.Industrial.ConveyorGeometry({',
                  '    kind: "roller", length: 2.8, width: 0.75, height: 0.85, sideGuides: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(conv);',
                ]),
              },
              {
                label: 'Inclined Belt Conveyor',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.48, roughness: 0.36 });',
                  'const conv = new THREE.Mesh(',
                  '  new THREE.Industrial.ConveyorGeometry({',
                  '    kind: "belt", length: 3.0, width: 0.75, height: 0.8, inclineDeg: 14, sideGuides: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(conv);',
                ]),
              },
            ],
          },
          {
            slug: 'industrial-catwalk-platform',
            domain: 'industrial',
            ctor: 'CatwalkPlatformGeometry',
            summary:
                'Elevated OSHA steel grating walkway & mezzanine platform with toeboards & guardrails.',
            tags: [
              'catwalk', 'platform', 'mezzanine', 'walkway', 'grating', 'osha'
            ],
            orbit: {theta: 30, phi: 22, zoom: 1.2},
            variants: [
              {
                label: 'Dual-Guardrail Catwalk',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xeab308, metalness: 0.46, roughness: 0.36 });',
                  'const catwalk = new THREE.Mesh(',
                  '  new THREE.Industrial.CatwalkPlatformGeometry({',
                  '    length: 3.2, width: 1.1, height: 1.6, guardrail: "both", origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(catwalk);',
                ]),
              },
            ],
          },
          {
            slug: 'industrial-ladder',
            domain: 'industrial',
            ctor: 'IndustrialLadderGeometry',
            summary:
                'OSHA fixed vertical access ladder with wall mounting standoffs & hoop safety cage.',
            tags: ['ladder', 'cage', 'osha', 'access', 'climb'],
            orbit: {theta: 34, phi: 18, zoom: 1.18},
            variants: [
              {
                label: 'Caged Access Ladder',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xfacc15, metalness: 0.55, roughness: 0.36 });',
                  'const ladder = new THREE.Mesh(',
                  '  new THREE.Industrial.IndustrialLadderGeometry({',
                  '    height: 4.2, width: 0.52, includeCage: true, cageStartHeight: 1.6, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(ladder);',
                ]),
              },
              {
                label: 'Uncaged Wall Ladder',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.52, roughness: 0.26 });',
                  'const ladder = new THREE.Mesh(',
                  '  new THREE.Industrial.IndustrialLadderGeometry({',
                  '    height: 3.2, width: 0.5, includeCage: false, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(ladder);',
                ]),
              },
            ],
          },
          {
            slug: 'industrial-safety-barrier',
            domain: 'industrial',
            ctor: 'SafetyBarrierGeometry',
            summary:
                'Forklift crash guardrails, tubular safety handrails & heavy baseplate bollards.',
            tags: ['barrier', 'bollard', 'guardrail', 'forklift', 'safety'],
            orbit: {theta: 28, phi: 22, zoom: 1.22},
            variants:
                [
                  {
                    label: 'Double Crash Guardrail',
                    code: wrapScene([
                      'const mat = new THREE.MeshStandardMaterial({ color: 0xfacc15, metalness: 0.48, roughness: 0.38 });',
                      'const barrier = new THREE.Mesh(',
                      '  new THREE.Industrial.SafetyBarrierGeometry({',
                      '    kind: "guardrail-double", length: 2.6, height: 0.95, origin: "center"',
                      '  }),',
                      '  mat',
                      ');',
                      'scene.add(barrier);',
                    ]),
                  },
                  {
                    label: 'Heavy Steel Bollard',
                    code: wrapScene([
                      'const mat = new THREE.MeshStandardMaterial({ color: 0xfb923c, metalness: 0.45, roughness: 0.4 });',
                      'const barrier = new THREE.Mesh(',
                      '  new THREE.Industrial.SafetyBarrierGeometry({',
                      '    kind: "bollard", height: 1.05, postRadius: 0.085, origin: "center"',
                      '  }),',
                      '  mat',
                      ');',
                      'scene.add(barrier);',
                    ]),
                  },
                ],
          },
          {
            slug: 'industrial-storage-tank',
            domain: 'industrial',
            ctor: 'StorageTankGeometry',
            summary:
                'Vertical dished-head leg vessels, horizontal saddle tanks, cone-hopper silos & API 650 tanks.',
            tags: ['tank', 'vessel', 'silo', 'hopper', 'reactor', 'api650'],
            orbit: {theta: 30, phi: 20, zoom: 1.2},
            variants: [
              {
                label: 'Vertical Dished on Legs',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.53, roughness: 0.22 });',
                  'const tank = new THREE.Mesh(',
                  '  new THREE.Industrial.StorageTankGeometry({',
                  '    kind: "vertical-dished", radius: 0.75, shellHeight: 1.6, legHeight: 0.7, manway: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(tank);',
                ]),
              },
              {
                label: 'Horizontal Saddle Vessel',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.52, roughness: 0.26 });',
                  'const tank = new THREE.Mesh(',
                  '  new THREE.Industrial.StorageTankGeometry({',
                  '    kind: "horizontal-saddle", radius: 0.65, length: 2.4, manway: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(tank);',
                ]),
              },
              {
                label: 'Cone-Hopper Silo',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.5, roughness: 0.3 });',
                  'const tank = new THREE.Mesh(',
                  '  new THREE.Industrial.StorageTankGeometry({',
                  '    kind: "cone-hopper", radius: 0.8, shellHeight: 1.4, hopperHeight: 0.85, legHeight: 0.9, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(tank);',
                ]),
              },
              {
                label: 'API 650 Flat-Bottom Tank',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, metalness: 0.47, roughness: 0.34 });',
                  'const tank = new THREE.Mesh(',
                  '  new THREE.Industrial.StorageTankGeometry({',
                  '    kind: "flat-api650", radius: 1.15, shellHeight: 1.5, manway: true, origin: "center"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(tank);',
                ]),
              },
            ],
          },

          // =========================================================================
          // 4. SCIENCE, BIOLOGY & MATH (14)
          // =========================================================================
          {
            slug: 'science-molecule',
            domain: 'science',
            ctor: 'MoleculeGeometry',
            summary:
                'Ball-and-stick & space-filling CPK vertex-colored molecules across 44 IUPAC elements & presets.',
            tags: [
              'molecule', 'chemistry', 'caffeine', 'benzene', 'cpk', 'atoms',
              'bonds'
            ],
            orbit: {theta: 24, phi: 26, zoom: 1.24},
            variants: [
              {
                label: 'Caffeine (Ball & Stick CPK)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.08 });',
                  'const mol = new THREE.Mesh(',
                  '  new THREE.Science.MoleculeGeometry({ preset: "caffeine", style: "ball-and-stick" }),',
                  '  mat',
                  ');',
                  'mol.rotation.x = 0.4;',
                  'scene.add(mol);',
                ]),
              },
              {
                label: 'Benzene Aromatic Ring',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.08 });',
                  'const mol = new THREE.Mesh(',
                  '  new THREE.Science.MoleculeGeometry({ preset: "benzene", style: "ball-and-stick" }),',
                  '  mat',
                  ');',
                  'mol.rotation.x = 0.5;',
                  'scene.add(mol);',
                ]),
              },
              {
                label: 'Ethanol (Space-Filling VdW)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.05 });',
                  'const mol = new THREE.Mesh(',
                  '  new THREE.Science.MoleculeGeometry({ preset: "ethanol", style: "space-filling" }),',
                  '  mat',
                  ');',
                  'scene.add(mol);',
                ]),
              },
            ],
          },
          {
            slug: 'science-ribbon',
            domain: 'science',
            ctor: 'RibbonGeometry',
            summary:
                'Continuous polypeptide/biopolymer cartoon lofts across coil, α-helix & arrow-tipped β-sheet spans.',
            tags: [
              'protein', 'ribbon', 'polypeptide', 'beta-sheet', 'alpha-helix',
              'biology'
            ],
            orbit: {theta: 20, phi: 16, zoom: 1.22},
            variants: [
              {
                label: 'β-Hairpin + α-Helix (Spectrum)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.08 });',
                  'const rib = new THREE.Mesh(',
                  '  new THREE.Science.RibbonGeometry({ colorScheme: "spectrum" }),',
                  '  mat',
                  ');',
                  'scene.add(rib);',
                ]),
              },
              {
                label: 'Secondary-Structure Palette',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.08 });',
                  'const rib = new THREE.Mesh(',
                  '  new THREE.Science.RibbonGeometry({ colorScheme: "secondary" }),',
                  '  mat',
                  ');',
                  'scene.add(rib);',
                ]),
              },
            ],
          },
          {
            slug: 'science-crystal-lattice',
            domain: 'science',
            ctor: 'CrystalLatticeGeometry',
            summary:
                'Bravais & compound lattices (perovskite, diamond, NaCl, HCP, graphene) + vacancies & Miller planes.',
            tags: [
              'crystal', 'lattice', 'perovskite', 'diamond', 'graphene',
              'miller-plane'
            ],
            orbit: {theta: 32, phi: 24, zoom: 1.2},
            variants: [
              {
                label: 'Perovskite + (111) Miller Plane',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.12 });',
                  'const crystal = new THREE.Mesh(',
                  '  new THREE.Science.CrystalLatticeGeometry({',
                  '    lattice: "perovskite", cells: [2, 2, 2], showUnitCell: true,',
                  '    millerPlanes: [{ hkl: [1, 1, 1], color: 0x38bdf8 }]',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(crystal);',
                ]),
              },
              {
                label: 'Diamond Cubic (2×2×2)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.15 });',
                  'const crystal = new THREE.Mesh(',
                  '  new THREE.Science.CrystalLatticeGeometry({ lattice: "diamond", cells: [2, 2, 2], showUnitCell: true }),',
                  '  mat',
                  ');',
                  'scene.add(crystal);',
                ]),
              },
              {
                label: 'Bilayer Graphene Sheet',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.2 });',
                  'const crystal = new THREE.Mesh(',
                  '  new THREE.Science.CrystalLatticeGeometry({ lattice: "graphene", cells: [4, 2, 4] }),',
                  '  mat',
                  ');',
                  'scene.add(crystal);',
                ]),
              },
              {
                label: 'Rock-Salt NaCl Lattice',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.26, metalness: 0.1 });',
                  'const crystal = new THREE.Mesh(',
                  '  new THREE.Science.CrystalLatticeGeometry({ lattice: "nacl", cells: [2, 2, 2], showUnitCell: true }),',
                  '  mat',
                  ');',
                  'scene.add(crystal);',
                ]),
              },
            ],
          },
          {
            slug: 'science-atomic-orbital',
            domain: 'science',
            ctor: 'AtomicOrbitalGeometry',
            summary:
                'Dual-phase (±ψ) hydrogenic 1s, 2p & 3d quantum probability lobes with wavefunction vertex colors.',
            tags: [
              'orbital', 'quantum', '3dz2', '2pz', 'cloverleaf', 'chemistry',
              'physics'
            ],
            orbit: {theta: 28, phi: 22, zoom: 1.22},
            variants: [
              {
                label: '3dz² Lobes + Nodal Torus',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.24, metalness: 0.08 });',
                  'const orb = new THREE.Mesh(',
                  '  new THREE.Science.AtomicOrbitalGeometry({ orbital: "3dz2", scale: 1.0 }),',
                  '  mat',
                  ');',
                  'scene.add(orb);',
                ]),
              },
              {
                label: '3dx²−y² Cloverleaf',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.24, metalness: 0.08 });',
                  'const orb = new THREE.Mesh(',
                  '  new THREE.Science.AtomicOrbitalGeometry({ orbital: "3dx2-y2", scale: 1.0 }),',
                  '  mat',
                  ');',
                  'orb.rotation.x = 0.45;',
                  'scene.add(orb);',
                ]),
              },
              {
                label: '2pz Dumbbell',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.24, metalness: 0.08 });',
                  'const orb = new THREE.Mesh(',
                  '  new THREE.Science.AtomicOrbitalGeometry({ orbital: "2py", scale: 1.0 }),',
                  '  mat',
                  ');',
                  'scene.add(orb);',
                ]),
              },
            ],
          },
          {
            slug: 'science-optical-element',
            domain: 'science',
            ctor: 'OpticalElementGeometry',
            summary:
                'Spherical biconvex, planoconvex, biconcave & meniscus lenses plus equilateral & right-angle prisms.',
            tags: [
              'optics', 'lens', 'prism', 'biconvex', 'meniscus', 'refraction'
            ],
            orbit: {theta: 34, phi: 22, zoom: 1.24},
            variants: [
              {
                label: 'Biconvex Optical Lens',
                code: wrapScene([
                  'const mat = new THREE.MeshPhysicalMaterial({',
                  '  color: 0x7dd3fc, roughness: 0.06, metalness: 0.05, clearcoat: 1.0, clearcoatRoughness: 0.05',
                  '});',
                  'const lens = new THREE.Mesh(',
                  '  new THREE.Science.OpticalElementGeometry({',
                  '    kind: "biconvex", diameter: 1.0, thickness: 0.28, curvatureRadius1: 0.95, curvatureRadius2: 0.95',
                  '  }),',
                  '  mat',
                  ');',
                  'lens.rotation.y = 0.55;',
                  'scene.add(lens);',
                ]),
              },
              {
                label: 'Dispersive Equilateral Prism',
                code: wrapScene([
                  'const mat = new THREE.MeshPhysicalMaterial({',
                  '  color: 0xa5f3fc, roughness: 0.08, metalness: 0.05, clearcoat: 1.0',
                  '});',
                  'const prism = new THREE.Mesh(',
                  '  new THREE.Science.OpticalElementGeometry({ kind: "prism-equilateral", diameter: 0.85, length: 1.0 }),',
                  '  mat',
                  ');',
                  'prism.rotation.y = 0.45;',
                  'scene.add(prism);',
                ]),
              },
            ],
          },
          {
            slug: 'science-surface-plot',
            domain: 'science',
            ctor: 'SurfacePlotGeometry',
            summary:
                'Watertight 3D y = f(x, z) heightfield blocks with custom functions & scientific vertex colormaps.',
            tags: [
              'surface', 'plot', 'heightfield', 'sinc', 'saddle', 'viridis',
              'math'
            ],
            orbit: {theta: 34, phi: 28, zoom: 1.2},
            variants: [
              {
                label: 'Sinc Wave (Viridis)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.06 });',
                  'const plot = new THREE.Mesh(',
                  '  new THREE.Science.SurfacePlotGeometry({',
                  '    preset: "sinc", segmentsX: 48, segmentsZ: 48, heightScale: 0.65, colormap: "viridis"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(plot);',
                ]),
              },
              {
                label: 'Monkey Saddle (Coolwarm)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.06 });',
                  'const plot = new THREE.Mesh(',
                  '  new THREE.Science.SurfacePlotGeometry({',
                  '    preset: "monkey-saddle", segmentsX: 44, segmentsZ: 44, heightScale: 0.55, colormap: "coolwarm"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(plot);',
                ]),
              },
            ],
          },
          {
            slug: 'science-parametric-surface',
            domain: 'science',
            ctor: 'ParametricSurfaceGeometry',
            summary:
                'Closed 2-manifold spherical harmonics, torus knots, figure-8 immersions & superquadrics.',
            tags: [
              'parametric', 'spherical-harmonic', 'torus-knot', 'klein', 'math'
            ],
            orbit: {theta: 30, phi: 24, zoom: 1.22},
            variants: [
              {
                label: 'Spherical Harmonic (Turbo)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.1 });',
                  'const surf = new THREE.Mesh(',
                  '  new THREE.Science.ParametricSurfaceGeometry({',
                  '    kind: "spherical-harmonic", l: 3, m: 2, amplitude: 0.34, colormap: "turbo"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(surf);',
                ]),
              },
              {
                label: '(2, 3) Torus Knot (Plasma)',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.18 });',
                  'const surf = new THREE.Mesh(',
                  '  new THREE.Science.ParametricSurfaceGeometry({',
                  '    kind: "torus-knot", p: 2, q: 3, colormap: "plasma"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(surf);',
                ]),
              },
            ],
          },
          {
            slug: 'science-vector-field',
            domain: 'science',
            ctor: 'VectorFieldGeometry',
            summary:
                '3D arrow glyph lattices visualizing magnetic dipoles, vortices, radial & custom vector fields.',
            tags: [
              'vector-field', 'dipole', 'vortex', 'arrows', 'electromagnetism'
            ],
            orbit: {theta: 28, phi: 22, zoom: 1.18},
            variants: [
              {
                label: 'Magnetic Dipole Glyph Grid',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3, metalness: 0.25 });',
                  'const vf = new THREE.Mesh(',
                  '  new THREE.Science.VectorFieldGeometry({ preset: "dipole", grid: [5, 5, 5], span: 2.0 }),',
                  '  mat',
                  ');',
                  'scene.add(vf);',
                ]),
              },
              {
                label: 'Swirling Helical Field',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ color: 0x34d399, roughness: 0.3, metalness: 0.25 });',
                  'const vf = new THREE.Mesh(',
                  '  new THREE.Science.VectorFieldGeometry({ preset: "helical", grid: [5, 4, 5], span: 2.0 }),',
                  '  mat',
                  ');',
                  'scene.add(vf);',
                ]),
              },
            ],
          },
          {
            slug: 'science-isosurface',
            domain: 'science',
            ctor: 'IsoSurfaceGeometry',
            summary:
                'Watertight Marching Tetrahedra f(x, y, z) = iso scalar-field surfaces (TPMS, orbitals & metaballs).',
            tags: [
              'isosurface', 'marching-tetrahedra', 'gyroid', 'schwarz', 'tpms',
              'metaballs'
            ],
            orbit: {theta: 32, phi: 24, zoom: 1.2},
            variants:
                [
                  {
                    label: 'Gyroid TPMS (Viridis)',
                    code: wrapScene([
                      'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.12 });',
                      'const iso = new THREE.Mesh(',
                      '  new THREE.Science.IsoSurfaceGeometry({ preset: "gyroid", resolution: 28, colormap: "viridis" }),',
                      '  mat',
                      ');',
                      'scene.add(iso);',
                    ]),
                  },
                  {
                    label: 'Schwarz-P Minimal Surface',
                    code:
                        wrapScene(
                            [
                              'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.12 });',
                              'const iso = new THREE.Mesh(',
                              '  new THREE.Science.IsoSurfaceGeometry({ preset: "schwarz-p", resolution: 28, colormap: "plasma" }),',
                              '  mat',
                              ');',
                              'scene.add(iso);',
                            ]),
                  },
                  {
                    label: 'Metaball Cluster',
                    code: wrapScene([
                      'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.22, metalness: 0.15 });',
                      'const iso = new THREE.Mesh(',
                      '  new THREE.Science.IsoSurfaceGeometry({ preset: "metaballs", resolution: 28, colormap: "turbo" }),',
                      '  mat',
                      ');',
                      'scene.add(iso);',
                    ]),
                  },
                ],
          },
          {
            slug: 'science-streamline',
            domain: 'science',
            ctor: 'StreamlineGeometry',
            summary:
                'RK4 integrated 3D vector-field streamline tubes with directional arrow cones & speed colormaps.',
            tags: [
              'streamline', 'rk4', 'dipole', 'lorenz', 'magnetic-field', 'fluid'
            ],
            orbit: {theta: 28, phi: 20, zoom: 1.2},
            variants: [
              {
                label: 'Magnetic Dipole Streamlines',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.26, metalness: 0.12 });',
                  'const lines = new THREE.Mesh(',
                  '  new THREE.Science.StreamlineGeometry({',
                  '    preset: "dipole", tubeRadius: 0.024, arrowsPerLine: 2, colormap: "turbo"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(lines);',
                ]),
              },
              {
                label: 'Lorenz Strange Attractor',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.26, metalness: 0.12 });',
                  'const lines = new THREE.Mesh(',
                  '  new THREE.Science.StreamlineGeometry({',
                  '    preset: "lorenz", steps: 180, tubeRadius: 0.02, arrowsPerLine: 2, colormap: "plasma"',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(lines);',
                ]),
              },
            ],
          },
          {
            slug: 'science-axes-3d',
            domain: 'science',
            ctor: 'Axes3DGeometry',
            summary:
                'RGB-colored XYZ coordinate reference frame with origin hub, conical arrowheads & tick rings.',
            tags: ['axes', 'xyz', 'coordinate', 'frame', 'ticks'],
            orbit: {theta: 34, phi: 24, zoom: 1.2},
            variants: [
              {
                label: 'Symmetric ±XYZ Frame + Ticks',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.1 });',
                  'const axes = new THREE.Mesh(',
                  '  new THREE.Science.Axes3DGeometry({ length: 1.15, symmetric: true, ticks: 4 }),',
                  '  mat',
                  ');',
                  'scene.add(axes);',
                ]),
              },
              {
                label: 'Positive Octant XYZ',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.1 });',
                  'const axes = new THREE.Mesh(',
                  '  new THREE.Science.Axes3DGeometry({ length: 1.25, symmetric: false, ticks: 5 }),',
                  '  mat',
                  ');',
                  'axes.position.set(-0.4, -0.4, -0.4);',
                  'scene.add(axes);',
                ]),
              },
            ],
          },
          {
            slug: 'science-double-helix',
            domain: 'science',
            ctor: 'DoubleHelixGeometry',
            summary:
                'Right-handed Watson-Crick B-DNA double helix with major/minor grooves & A-T / G-C base pairs.',
            tags: ['dna', 'double-helix', 'genetics', 'base-pairs', 'biology'],
            orbit: {theta: 24, phi: 16, zoom: 1.2},
            variants: [
              {
                label: '2.4-Turn B-DNA Double Helix',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.08 });',
                  'const dna = new THREE.Mesh(',
                  '  new THREE.Science.DoubleHelixGeometry({ turns: 2.4, radius: 0.38, origin: "center" }),',
                  '  mat',
                  ');',
                  'scene.add(dna);',
                ]),
              },
            ],
          },
          {
            slug: 'science-dashed-line',
            domain: 'science',
            ctor: 'DashedLineGeometry',
            summary:
                'AR-safe 3D dashed capsule & cylinder segments for hydrogen bonds, coordination & optical rays.',
            tags: ['dashed', 'ray', 'hydrogen-bond', 'callout', 'annotation'],
            orbit: {theta: 26, phi: 22, zoom: 1.22},
            variants: [
              {
                label: '3D Optical Ray-Trace Path',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.1 });',
                  'const rays = new THREE.Mesh(',
                  '  new THREE.Science.DashedLineGeometry({',
                  '    points: [[-0.9, -0.35, 0.2], [0, 0.42, 0], [0.9, -0.25, -0.25], [0, -0.55, 0.35], [-0.9, -0.35, 0.2]],',
                  '    dashLength: 0.09, gapLength: 0.05, radius: 0.022, capStyle: "capsule", color: 0x38bdf8',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(rays);',
                ]),
              },
              {
                label: 'Flat-Cap H-Bond Triad',
                code: wrapScene([
                  'const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3 });',
                  'const rays = new THREE.Mesh(',
                  '  new THREE.Science.DashedLineGeometry({',
                  '    segments: [[[0, 0, 0], [0.85, 0.5, 0]], [[0, 0, 0], [-0.75, 0.55, 0.35]], [[0, 0, 0], [0.1, -0.8, -0.35]]],',
                  '    dashLength: 0.075, gapLength: 0.045, radius: 0.024, capStyle: "flat", color: 0xfacc15',
                  '  }),',
                  '  mat',
                  ');',
                  'scene.add(rays);',
                ]),
              },
            ],
          },
          {
            slug: 'science-angle-arc',
            domain: 'science',
            ctor: 'AngleArcGeometry',
            summary:
                'Watertight 3D bond-angle & optical-incidence arcs with arrowheads & automatic 90° square elbows.',
            tags: [
              'angle', 'arc', 'bond-angle', 'right-angle', 'callout', 'geometry'
            ],
            orbit: {theta: 22, phi: 20, zoom: 1.22},
            variants: [
              {
                label: '104.5° H–O–H Bond Angle Arc',
                code: wrapScene([
                  'const group = new THREE.Group();',
                  'const armMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.35, metalness: 0.3 });',
                  'const arms = new THREE.Mesh(',
                  '  new THREE.Science.DashedLineGeometry({',
                  '    segments: [[[0, 0, 0], [0.95, 0, 0]], [[0, 0, 0], [-0.24, 0.92, 0]]],',
                  '    dashLength: 0.95, gapLength: 0.02, radius: 0.022, capStyle: "capsule"',
                  '  }),',
                  '  armMat',
                  ');',
                  'const arcMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.15 });',
                  'const arc = new THREE.Mesh(',
                  '  new THREE.Science.AngleArcGeometry({',
                  '    vertex: [0, 0, 0], armA: [1, 0, 0], armB: [-0.2504, 0.9681, 0],',
                  '    radius: 0.58, tubeRadius: 0.026, arrowEnds: true, color: 0xfacc15',
                  '  }),',
                  '  arcMat',
                  ');',
                  'group.add(arms, arc);',
                  'group.position.set(-0.2, -0.32, 0);',
                  'scene.add(group);',
                ]),
              },
              {
                label: '90° Perpendicular Square Elbow',
                code: wrapScene([
                  'const group = new THREE.Group();',
                  'const armMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.35, metalness: 0.3 });',
                  'const arms = new THREE.Mesh(',
                  '  new THREE.Science.DashedLineGeometry({',
                  '    segments: [[[0, 0, 0], [0.9, 0, 0]], [[0, 0, 0], [0, 0.9, 0]]],',
                  '    dashLength: 0.9, gapLength: 0.02, radius: 0.022',
                  '  }),',
                  '  armMat',
                  ');',
                  'const elbow = new THREE.Mesh(',
                  '  new THREE.Science.AngleArcGeometry({',
                  '    vertex: [0, 0, 0], armA: [1, 0, 0], armB: [0, 1, 0],',
                  '    radius: 0.48, tubeRadius: 0.024, color: 0x38bdf8',
                  '  }),',
                  '  new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25 })',
                  ');',
                  'group.add(arms, elbow);',
                  'group.position.set(-0.3, -0.3, 0);',
                  'scene.add(group);',
                ]),
              },
            ],
          },

          // =========================================================================
          // 5. INTERIOR & MILLWORK (15)
          // =========================================================================
          {
            slug: 'interior-cabinet',
            domain: 'interior',
            ctor: 'CabinetGeometry',
            summary:
                '12 cabinet types (base, upper, tall, island, bridge, sink-base, corners, floating, open-shelf) × 11 door profiles (slab, fluted, slim-shaker, shaker, glass, j-pull, gola, louvered, raised-panel) × 10 hardware types.',
            tags: ['kitchen', 'cabinet', 'millwork', 'shaker', 'fluted', 'slab', 'j-pull', 'gola', 'corner', 'island'],
            orbit: {theta: 30, phi: 20, zoom: 1.24},
            customizer: {
              defaults: {
                type: 'base',
                doorStyle: 'shaker',
                hardware: 'bar',
                baseStyle: 'toe-kick',
                width: 0.90,
                height: 0.876,
                depth: 0.61,
                countertop: false,
              },
              onChangePresets: {
                type: {
                  base: { height: 0.876, depth: 0.61, baseStyle: 'toe-kick', countertop: true },
                  'sink-base': { height: 0.876, depth: 0.61, baseStyle: 'toe-kick', countertop: true },
                  upper: { height: 0.76, depth: 0.33, baseStyle: 'none', countertop: false },
                  bridge: { height: 0.38, depth: 0.61, baseStyle: 'none', countertop: false },
                  floating: { height: 0.48, depth: 0.45, baseStyle: 'none', countertop: false },
                  tall: { height: 2.13, depth: 0.61, baseStyle: 'toe-kick', countertop: false },
                  'appliance-tall': { height: 2.13, depth: 0.61, baseStyle: 'toe-kick', countertop: false },
                  island: { height: 0.876, depth: 0.91, baseStyle: 'toe-kick', countertop: true },
                  'corner-blind': { height: 0.876, depth: 0.61, baseStyle: 'toe-kick', countertop: true },
                  'corner-diagonal': { height: 0.876, depth: 0.61, baseStyle: 'toe-kick', countertop: true },
                  'corner-l': { height: 0.876, depth: 0.61, baseStyle: 'toe-kick', countertop: true },
                  'open-shelf': { height: 0.876, depth: 0.33, baseStyle: 'none', countertop: false },
                },
              },
              resetKeysOnChange: {
                type: ['fronts', 'crownMolding'],
              },
              controls: [
                {key: 'type', label: 'Cabinet Type', type: 'select', options: ['base', 'upper', 'tall', 'island', 'bridge', 'sink-base', 'appliance-tall', 'corner-blind', 'corner-diagonal', 'corner-l', 'floating', 'open-shelf']},
                {key: 'doorStyle', label: 'Door Style', type: 'select', options: ['slab', 'fluted', 'slim-shaker', 'shaker', 'recessed', 'raised-panel', 'beveled', 'beadboard', 'louvered', 'glass', 'j-pull', 'gola']},
                {key: 'hardware', label: 'Hardware', type: 'select', options: ['bar', 'knob', 'edge', 'cup', 'recessed', 'ring', 'j-pull', 'integrated-j', 'gola-channel', 'push-to-open', 'none']},
                {key: 'baseStyle', label: 'Base Style', type: 'select', options: ['toe-kick', 'none', 'plinth', 'legs', 'tapered-legs']},
                {key: 'width', label: 'Width', type: 'range', min: 0.35, max: 1.80, step: 0.05, unit: 'm'},
                {key: 'height', label: 'Height', type: 'range', min: 0.38, max: 2.30, step: 0.05, unit: 'm'},
                {key: 'depth', label: 'Depth', type: 'range', min: 0.28, max: 1.10, step: 0.03, unit: 'm'},
                {key: 'countertop', label: 'Countertop', type: 'toggle'},
              ],
              materials: [
                {slot: 'cabinet_front', alsoSlots: ['cabinet_box', 'toe_kick'], label: 'Cabinet Finish', default: 'white-oak', presets: ['white-oak', 'walnut', 'maple-interior', 'matte-white', 'sage-green', 'navy', 'charcoal', 'warm-gray']},
                {slot: 'cabinet_box', alsoSlots: ['toe_kick'], label: 'Box & Toe Kick', default: 'white-oak', presets: ['white-oak', 'walnut', 'maple-interior', 'matte-white', 'sage-green', 'navy', 'charcoal', 'warm-gray']},
                {slot: 'cabinet_interior', label: 'Interior (Glass)', default: 'maple-interior', presets: ['maple-interior', 'white-oak', 'walnut', 'matte-white', 'charcoal'], showWhen: {doorStyle: 'glass'}},
                {slot: 'glass', label: 'Door Glass', default: 'clear-glass', presets: ['clear-glass', 'frosted-glass', 'reeded-glass', 'smoked-glass'], showWhen: {doorStyle: 'glass'}},
                {slot: 'hardware', label: 'Hardware', default: 'brushed-brass', presets: ['brushed-brass', 'matte-black', 'brushed-nickel', 'polished-chrome', 'champagne-bronze']},
                {slot: 'countertop', label: 'Countertop', default: 'honed-marble', presets: ['honed-marble', 'white-quartz', 'soapstone', 'concrete', 'butcher-block', 'terrazzo'], showWhen: {truthy: 'countertop'}},
              ],
            },
            variants: [
              {
                label: 'Modern Fluted White Oak Base',
                code: wrapScene([
                  'const geom = new THREE.Interior.CabinetGeometry({',
                  '  type: "base", width: 0.90, doorStyle: "fluted", hardware: "edge",',
                  '  countertop: { thickness: 0.04, edgeProfile: "mitered-apron", backsplashHeight: 0.10 },',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  cabinet_box: "white-oak", cabinet_front: "white-oak", hardware: "brushed-brass", countertop: "honed-marble",',
                  '})));',
                ]),
              },
              {
                label: 'Slim-Shaker Sage Base + Countertop',
                code: wrapScene([
                  'const geom = new THREE.Interior.CabinetGeometry({',
                  '  width: 0.90, doorStyle: "slim-shaker", hardware: "bar",',
                  '  countertop: { backsplashHeight: 0.10 },',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  cabinet_box: "sage-green", cabinet_front: "sage-green", hardware: "brushed-brass", countertop: "white-quartz",',
                  '})));',
                ]),
              },
              {
                label: 'Glass-Mullion Upper + Open Shelf',
                code: wrapScene([
                  'const geom = new THREE.Interior.CabinetGeometry({',
                  '  type: "upper", width: 0.90, height: 0.96, doorStyle: "glass", hardware: "knob",',
                  '  mullions: { cols: 2, rows: 2 }, crownMolding: { profile: "stepped" },',
                  '  fronts: [{ type: "doors", height: 0.68, count: 2 }, { type: "open", shelves: 1 }],',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  cabinet_box: "matte-white", cabinet_front: "matte-white", cabinet_interior: "maple-interior", hardware: "brushed-brass", glass: "clear-glass",',
                  '})));',
                ]),
              },
              {
                label: '90° L-Corner Base Cabinet',
                code: wrapScene([
                  'const geom = new THREE.Interior.CabinetGeometry({',
                  '  type: "corner-l", width: 0.96, depth: 0.61, doorStyle: "slab", hardware: "j-pull", countertop: true,',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  cabinet_box: "walnut", cabinet_front: "walnut", countertop: "honed-marble",',
                  '})));',
                ]),
              },
              {
                label: 'Tall Pantry Cabinet (Handleless Gola)',
                code: wrapScene([
                  'const geom = new THREE.Interior.CabinetGeometry({',
                  '  type: "tall", width: 0.76, doorStyle: "gola", hardware: "gola-channel",',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  cabinet_box: "warm-gray", cabinet_front: "warm-gray", hardware: "brushed-brass",',
                  '})));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-cabinet-run',
            domain: 'interior',
            ctor: 'CabinetRunGeometry',
            summary:
                'Continuous multi-module linear, L-shape & U-shape kitchen runs with appliance gaps, fillers, end panels & seamless waterfall countertops.',
            tags: ['kitchen', 'elevation', 'millwork', 'countertop', 'run', 'l-shape', 'waterfall'],
            orbit: {theta: 28, phi: 22, zoom: 1.24},
            customizer: {
              defaults: {
                doorStyle: 'slab',
                hardware: 'j-pull',
                height: 0.876,
                depth: 0.61,
              },
              controls: [
                {key: 'doorStyle', label: 'Door Style', type: 'select', options: ['slab', 'fluted', 'slim-shaker', 'shaker', 'j-pull', 'gola', 'recessed']},
                {key: 'hardware', label: 'Hardware', type: 'select', options: ['j-pull', 'edge', 'bar', 'knob', 'gola-channel', 'push-to-open']},
                {key: 'height', label: 'Height', type: 'range', min: 0.75, max: 0.96, step: 0.02, unit: 'm'},
                {key: 'depth', label: 'Depth', type: 'range', min: 0.45, max: 0.85, step: 0.03, unit: 'm'},
              ],
              materials: [
                {slot: 'cabinet_front', alsoSlots: ['cabinet_box', 'toe_kick'], label: 'Cabinet Finish', default: 'white-oak', presets: ['white-oak', 'walnut', 'maple-interior', 'matte-white', 'sage-green', 'navy', 'charcoal']},
                {slot: 'cabinet_box', alsoSlots: ['toe_kick'], label: 'Box & Toe Kick', default: 'white-oak', presets: ['white-oak', 'walnut', 'maple-interior', 'matte-white', 'sage-green', 'navy', 'charcoal']},
                {slot: 'hardware', label: 'Hardware', default: 'brushed-brass', presets: ['brushed-brass', 'matte-black', 'brushed-nickel']},
                {slot: 'countertop', label: 'Countertop', default: 'honed-marble', presets: ['honed-marble', 'white-quartz', 'soapstone', 'terrazzo']},
              ],
            },
            variants: [
              {
                label: 'Modern Waterfall L-Shape Kitchen Run',
                code: wrapScene([
                  'const geom = new THREE.Interior.CabinetRunGeometry({',
                  '  doorStyle: "slab", hardware: "j-pull",',
                  '  modules: [',
                  '    { width: 0.60, drawers: 3 },',
                  '    { width: 0.90, type: "sink-base" },',
                  '    { kind: "gap", width: 0.61 },',
                  '    { width: 0.60, drawers: 3 },',
                  '  ],',
                  '  legs: [{ turn: "right", modules: [{ width: 0.75, drawers: 3 }, { width: 0.60, doors: 2 }] }],',
                  '  countertop: { thickness: 0.04, waterfall: "left", backsplashHeight: 0.14, cutouts: [{ x: -0.35, z: 0.02, width: 0.72, depth: 0.42, shape: "rounded-rect" }] },',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  cabinet_box: "white-oak", cabinet_front: "white-oak", countertop: "honed-marble", hardware: "brushed-brass",',
                  '})));',
                ]),
              },
              {
                label: 'Classic Shaker Sink Elevation Run',
                code: wrapScene([
                  'const geom = new THREE.Interior.CabinetRunGeometry({',
                  '  doorStyle: "shaker", hardware: "bar",',
                  '  modules: [',
                  '    { width: 0.60, fronts: [{ type: "drawer", height: 0.16 }, { type: "drawer", height: 0.28 }, { type: "drawer" }] },',
                  '    { width: 0.90, fronts: [{ type: "drawer", height: 0.16 }, { type: "doors", count: 2 }] },',
                  '    { width: 0.60, fronts: [{ type: "drawer", height: 0.16 }, { type: "doors", count: 1 }] },',
                  '  ],',
                  '  countertop: { backsplashHeight: 0.12, cutouts: [{ x: 0, z: 0.02, width: 0.66, depth: 0.42, shape: "rect" }] },',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  cabinet_box: "sage-green", cabinet_front: "sage-green", hardware: "brushed-brass", countertop: "white-quartz",',
                  '})));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-countertop',
            domain: 'interior',
            ctor: 'CountertopGeometry',
            summary:
                'Standalone countertops and waterfall stone island slabs with 7 edge profiles, rounded/oval/rect cutouts & side-splashes.',
            tags: ['countertop', 'waterfall', 'island', 'stone', 'quartz', 'marble'],
            orbit: {theta: 32, phi: 24, zoom: 1.24},
            customizer: {
              defaults: {
                edgeProfile: 'mitered-apron',
                waterfall: 'both',
                width: 2.2,
                depth: 0.95,
                thickness: 0.045,
                backsplashHeight: 0,
              },
              controls: [
                {key: 'edgeProfile', label: 'Edge Profile', type: 'select', options: ['eased', 'square', 'beveled', 'bullnose', 'half-bullnose', 'ogee', 'mitered-apron']},
                {key: 'waterfall', label: 'Waterfall Sides', type: 'select', options: ['none', 'left', 'right', 'both']},
                {key: 'width', label: 'Width', type: 'range', min: 0.9, max: 3.4, step: 0.1, unit: 'm'},
                {key: 'depth', label: 'Depth', type: 'range', min: 0.55, max: 1.30, step: 0.05, unit: 'm'},
                {key: 'thickness', label: 'Thickness', type: 'range', min: 0.02, max: 0.10, step: 0.005, unit: 'm'},
                {key: 'backsplashHeight', label: 'Backsplash', type: 'range', min: 0, max: 0.40, step: 0.02, unit: 'm'},
              ],
              materials: [
                {slot: 'countertop', label: 'Stone Slab', default: 'honed-marble', presets: ['honed-marble', 'polished-marble', 'white-quartz', 'soapstone', 'concrete', 'butcher-block', 'terrazzo']},
              ],
            },
            variants: [
              {
                label: 'Waterfall Mitered-Apron Island Top',
                code: wrapScene([
                  'const geom = new THREE.Interior.CountertopGeometry({',
                  '  width: 2.2, depth: 0.95, thickness: 0.045, edgeProfile: "mitered-apron", waterfall: "both",',
                  '  cutouts: [{ x: 0, z: 0.04, width: 0.72, depth: 0.44, shape: "rounded-rect", cornerRadius: 0.03 }],',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { countertop: "honed-marble" })));',
                ]),
              },
              {
                label: 'Bullnose Countertop + Backsplash & Side-Splash',
                code: wrapScene([
                  'const geom = new THREE.Interior.CountertopGeometry({',
                  '  width: 1.8, depth: 0.65, edgeProfile: "bullnose", backsplashHeight: 0.12, sideSplash: "left", separateBacksplash: true,',
                  '  cutouts: [{ x: 0, z: 0.02, width: 0.56, depth: 0.40, shape: "oval" }],',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { countertop: "terrazzo", backsplash: "white-ceramic-tile" })));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-appliance',
            domain: 'interior',
            ctor: 'ApplianceGeometry',
            summary:
                'Kitchen & laundry appliances: panel-ready/french-door refrigerators, wine coolers, pro ranges, induction cooktops, wall ovens, range hoods, dishwashers & stacked laundry.',
            tags: ['kitchen', 'appliance', 'refrigerator', 'range', 'oven', 'hood', 'dishwasher', 'laundry'],
            orbit: {theta: 28, phi: 16, zoom: 1.24},
            customizer: {
              defaults: {
                type: 'range',
                style: 'pro-style',
                fuel: 'gas',
                width: 0.91,
              },
              onChangePresets: {
                type: {
                  range: { style: 'pro-style', width: 0.91 },
                  refrigerator: { style: 'french-door', width: 0.91 },
                  'range-hood': { style: 'plaster-angled', width: 0.96 },
                  'wine-cooler': { style: 'column', width: 0.60 },
                  dishwasher: { style: 'panel-ready', width: 0.61 },
                  'wall-oven': { style: 'double', width: 0.76 },
                  cooktop: { style: 'induction', width: 0.91 },
                  microwave: { style: 'drawer', width: 0.61 },
                  washer: { style: 'front-load', width: 0.68 },
                  dryer: { style: 'front-load', width: 0.68 },
                },
              },
              controls: [
                {key: 'type', label: 'Appliance', type: 'select', options: ['refrigerator', 'wine-cooler', 'range', 'cooktop', 'wall-oven', 'microwave', 'range-hood', 'dishwasher', 'washer', 'dryer']},
                {key: 'style', label: 'Style', type: 'select', options: ['pro-style', 'freestanding', 'french-door', 'side-by-side', 'panel-ready', 'column', 'under-counter', 'double', 'single', 'built-in', 'drawer', 'chimney-wall', 'plaster-angled', 'stainless', 'front-load', 'top-load']},
                {key: 'fuel', label: 'Fuel (Range/Cooktop)', type: 'select', options: ['gas', 'induction', 'radiant']},
                {key: 'width', label: 'Width', type: 'range', min: 0.45, max: 1.35, step: 0.05, unit: 'm'},
              ],
              materials: [
                {slot: 'appliance_body', label: 'Body', default: 'brushed-stainless', presets: ['brushed-stainless', 'matte-white', 'gunmetal', 'charcoal']},
                {slot: 'cabinet_front', label: 'Panel-Ready Front', default: 'white-oak', presets: ['white-oak', 'walnut', 'matte-white', 'plaster-white']},
                {slot: 'hardware', label: 'Handles', default: 'brushed-brass', presets: ['brushed-brass', 'brushed-stainless', 'matte-black']},
              ],
            },
            variants: [
              {
                label: 'Pro-Style 36" Gas Range',
                code: wrapScene([
                  'const geom = new THREE.Interior.ApplianceGeometry({ type: "range", style: "pro-style", fuel: "gas", width: 0.91 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { appliance_body: "brushed-stainless", appliance_trim: "gunmetal", hardware: "brushed-brass", glass: "smoked-glass" })));',
                ]),
              },
              {
                label: 'French-Door Counter-Depth Refrigerator',
                code: wrapScene([
                  'const geom = new THREE.Interior.ApplianceGeometry({ type: "refrigerator", style: "french-door", counterDepth: true, waterDispenser: true });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { appliance_body: "brushed-stainless", hardware: "brushed-nickel" })));',
                ]),
              },
              {
                label: 'Panel-Ready Fluted Column Fridge',
                code: wrapScene([
                  'const geom = new THREE.Interior.ApplianceGeometry({ type: "refrigerator", style: "panel-ready", doorStyle: "fluted", hardware: "edge", width: 0.76 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { cabinet_front: "white-oak", hardware: "brushed-brass", appliance_body: "brushed-stainless" })));',
                ]),
              },
              {
                label: 'Architectural Plaster Angled Range Hood',
                code: wrapScene([
                  'const geom = new THREE.Interior.ApplianceGeometry({ type: "range-hood", style: "plaster-angled", width: 0.96 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { cabinet_front: "plaster-white", emissive: "warm-led" })));',
                ]),
              },
              {
                label: 'Tall Column Wine Cooler',
                code: wrapScene([
                  'const geom = new THREE.Interior.ApplianceGeometry({ type: "wine-cooler", style: "column", width: 0.60 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { appliance_body: "brushed-stainless", appliance_trim: "gunmetal", wood: "white-oak", glass: "clear-glass", hardware: "brushed-brass" })));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-light-fixture',
            domain: 'interior',
            ctor: 'LightFixtureGeometry',
            summary:
                'Architectural interior lighting: linear island pendants, globe/ring/dome/cone pendants, recessed downlights, vanity bars, sconces, under-cabinet strips, track rails & flush mounts.',
            tags: ['lighting', 'pendant', 'sconce', 'recessed', 'vanity', 'track', 'emissive'],
            orbit: {theta: 30, phi: 18, zoom: 1.25},
            customizer: {
              yOffset: 1.0,
              defaults: {
                type: 'linear-pendant',
                shade: 'ring',
                style: 'cylinder-updown',
                width: 1.4,
                diameter: 0.45,
                dropLength: 0.80,
                heads: 4,
              },
              controls: [
                {key: 'type', label: 'Fixture Type', type: 'select', options: ['linear-pendant', 'pendant', 'recessed', 'vanity-bar', 'sconce', 'under-cabinet-strip', 'track', 'flush-mount']},
                {key: 'shade', label: 'Pendant Shade', type: 'select', options: ['globe', 'dome', 'cylinder', 'cone', 'ring']},
                {key: 'style', label: 'Sconce / Flush Style', type: 'select', options: ['cylinder-updown', 'globe', 'linear-vertical', 'disc', 'drum', 'ring']},
                {key: 'width', label: 'Width', type: 'range', min: 0.4, max: 2.2, step: 0.1, unit: 'm'},
                {key: 'diameter', label: 'Diameter', type: 'range', min: 0.12, max: 0.90, step: 0.04, unit: 'm'},
                {key: 'dropLength', label: 'Drop Length', type: 'range', min: 0.30, max: 1.60, step: 0.05, unit: 'm'},
              ],
              materials: [
                {slot: 'metal', label: 'Body Metal', default: 'brushed-brass', presets: ['brushed-brass', 'satin-brass', 'brushed-nickel', 'polished-chrome', 'matte-black', 'champagne-bronze']},
                {slot: 'emissive', label: 'Diffuser', default: 'warm-led', presets: ['warm-led', 'frosted-glass', 'satin-white']},
              ],
            },
            variants: [
              {
                label: 'Linear Architectural Island Pendant',
                code: wrapScene([
                  'const geom = new THREE.Interior.LightFixtureGeometry({ type: "linear-pendant", width: 1.4, dropLength: 0.75 });',
                  'const mesh = new THREE.Mesh(geom, THREE.Interior.materials(geom, { metal: "brushed-brass", emissive: "warm-led" }));',
                  'mesh.position.y = 1.1; scene.add(mesh);',
                ]),
              },
              {
                label: 'Halo Ring Pendant (Satin Brass)',
                code: wrapScene([
                  'const geom = new THREE.Interior.LightFixtureGeometry({ type: "pendant", shade: "ring", diameter: 0.65, dropLength: 0.80 });',
                  'const mesh = new THREE.Mesh(geom, THREE.Interior.materials(geom, { metal: "satin-brass", emissive: "warm-led" }));',
                  'mesh.position.y = 1.1; scene.add(mesh);',
                ]),
              },
              {
                label: 'Globe Pendant + Linear Vanity Bar',
                code: wrapScene([
                  'const pG = new THREE.Interior.LightFixtureGeometry({ type: "pendant", shade: "globe", diameter: 0.28, dropLength: 0.85 });',
                  'const pM = new THREE.Mesh(pG, THREE.Interior.materials(pG, { metal: "brushed-brass", emissive: "warm-led" }));',
                  'pM.position.set(-0.35, 1.0, 0); scene.add(pM);',
                  'const vG = new THREE.Interior.LightFixtureGeometry({ type: "vanity-bar", width: 0.76 });',
                  'const vM = new THREE.Mesh(vG, THREE.Interior.materials(vG, { metal: "brushed-nickel", emissive: "warm-led" }));',
                  'vM.position.set(0.35, 0.55, 0); scene.add(vM);',
                ]),
              },
            ],
          },
          {
            slug: 'interior-fireplace',
            domain: 'interior',
            ctor: 'FireplaceGeometry',
            summary:
                'Modern linear recessed, 2-sided corner, 3-sided peninsula & traditional mantel fireplaces with hearth, firebox glass & glowing embers.',
            tags: ['fireplace', 'linear', 'hearth', 'mantel', 'living', 'architectural'],
            orbit: {theta: 28, phi: 16, zoom: 1.24},
            customizer: {
              defaults: {
                style: 'linear-recessed',
                width: 2.0,
                height: 1.25,
                mantel: false,
                embers: true,
              },
              controls: [
                {key: 'style', label: 'Fireplace Style', type: 'select', options: ['linear-recessed', 'corner-2sided', 'peninsula-3sided', 'traditional-mantel']},
                {key: 'width', label: 'Width', type: 'range', min: 1.0, max: 3.2, step: 0.1, unit: 'm'},
                {key: 'height', label: 'Height', type: 'range', min: 0.8, max: 2.2, step: 0.1, unit: 'm'},
                {key: 'mantel', label: 'Wood Mantel', type: 'toggle'},
                {key: 'embers', label: 'Glowing Embers', type: 'toggle'},
              ],
              materials: [
                {slot: 'tile', label: 'Surround', default: 'plaster-white', presets: ['plaster-white', 'honed-marble', 'concrete', 'matte-porcelain-tile', 'soapstone']},
                {slot: 'countertop', label: 'Hearth Slab', default: 'honed-marble', presets: ['honed-marble', 'soapstone', 'concrete', 'terrazzo']},
                {slot: 'wood', label: 'Mantel Wood', default: 'white-oak', presets: ['white-oak', 'walnut', 'charcoal']},
              ],
            },
            variants: [
              {
                label: 'Linear Recessed Fireplace + Hearth',
                code: wrapScene([
                  'const geom = new THREE.Interior.FireplaceGeometry({ style: "linear-recessed", width: 2.0, height: 1.25 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { tile: "plaster-white", countertop: "honed-marble", metal: "gunmetal", glass: "clear-glass", emissive: "warm-led" })));',
                ]),
              },
              {
                label: '3-Sided Peninsula Modern Fireplace',
                code: wrapScene([
                  'const geom = new THREE.Interior.FireplaceGeometry({ style: "peninsula-3sided", width: 1.8, height: 1.3 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { tile: "concrete", countertop: "honed-marble", metal: "gunmetal", emissive: "warm-led" })));',
                ]),
              },
              {
                label: 'Traditional Fireplace + White Oak Mantel',
                code: wrapScene([
                  'const geom = new THREE.Interior.FireplaceGeometry({ style: "traditional-mantel", width: 1.6, height: 1.35, mantel: true });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { tile: "honed-marble", countertop: "honed-marble", wood: "white-oak", metal: "gunmetal", emissive: "warm-led" })));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-closet-system',
            domain: 'interior',
            ctor: 'ClosetSystemGeometry',
            summary:
                'Modular walk-in closet & wardrobe builder with single/double hanging rods, adjustable shelving, drawer banks & angled shoe racks.',
            tags: ['closet', 'wardrobe', 'millwork', 'drawers', 'shelves', 'shoes'],
            orbit: {theta: 24, phi: 15, zoom: 1.28},
            customizer: {
              defaults: {
                doorStyle: 'slab',
                hardware: 'edge',
                height: 2.20,
                depth: 0.58,
                backing: true,
              },
              controls: [
                {key: 'doorStyle', label: 'Drawer Fronts', type: 'select', options: ['slab', 'fluted', 'slim-shaker', 'shaker', 'j-pull']},
                {key: 'hardware', label: 'Hardware', type: 'select', options: ['edge', 'bar', 'knob', 'j-pull', 'push-to-open']},
                {key: 'height', label: 'Height', type: 'range', min: 1.80, max: 2.70, step: 0.10, unit: 'm'},
                {key: 'depth', label: 'Depth', type: 'range', min: 0.40, max: 0.72, step: 0.04, unit: 'm'},
                {key: 'backing', label: 'Back Panel', type: 'toggle'},
              ],
              materials: [
                {slot: 'cabinet_box', label: 'Millwork', default: 'white-oak', presets: ['white-oak', 'walnut', 'matte-white', 'warm-gray', 'maple-interior']},
                {slot: 'cabinet_front', label: 'Drawer Fronts', default: 'white-oak', presets: ['white-oak', 'walnut', 'matte-white', 'warm-gray']},
                {slot: 'metal', label: 'Rods & Trim', default: 'brushed-brass', presets: ['brushed-brass', 'brushed-nickel', 'matte-black', 'champagne-bronze']},
              ],
            },
            variants: [
              {
                label: '3-Column White Oak Walk-In Closet',
                code: wrapScene([
                  'const geom = new THREE.Interior.ClosetSystemGeometry({ doorStyle: "slab", hardware: "edge" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { cabinet_box: "white-oak", cabinet_front: "white-oak", hardware: "brushed-brass", metal: "brushed-brass" })));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-bath-accessory',
            domain: 'interior',
            ctor: 'BathAccessoryGeometry',
            summary:
                'Wall-mounted bath accessories: towel bars, heated ladder towel rails, towel rings, TP holders, robe hooks, ADA grab bars & floating shelves.',
            tags: ['bathroom', 'towel', 'rail', 'heated', 'hook', 'shelf', 'accessory'],
            orbit: {theta: 24, phi: 14, zoom: 1.3},
            customizer: {
              defaults: {
                type: 'heated-towel-rail',
                profile: 'square',
                width: 0.55,
                height: 0.90,
                bars: 7,
              },
              controls: [
                {key: 'type', label: 'Accessory', type: 'select', options: ['towel-bar', 'heated-towel-rail', 'towel-ring', 'tp-holder', 'robe-hook', 'grab-bar', 'floating-shelf']},
                {key: 'profile', label: 'Profile', type: 'select', options: ['round', 'square']},
                {key: 'width', label: 'Width', type: 'range', min: 0.14, max: 0.90, step: 0.05, unit: 'm'},
                {key: 'bars', label: 'Heated Bars', type: 'range', min: 3, max: 12, step: 1, unit: ''},
              ],
              materials: [
                {slot: 'metal', label: 'Metal Finish', default: 'brushed-brass', presets: ['brushed-brass', 'polished-chrome', 'brushed-nickel', 'champagne-bronze', 'matte-black']},
                {slot: 'glass', label: 'Shelf Surface', default: 'clear-glass', presets: ['clear-glass', 'frosted-glass', 'white-oak']},
              ],
            },
            variants: [
              {
                label: 'Heated Ladder Towel Rail (Brushed Brass)',
                code: wrapScene([
                  'const geom = new THREE.Interior.BathAccessoryGeometry({ type: "heated-towel-rail", profile: "square", width: 0.55, height: 0.90, bars: 7 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { metal: "brushed-brass" })));',
                ]),
              },
              {
                label: 'Floating Glass Bath Shelf (Brushed Nickel)',
                code: wrapScene([
                  'const geom = new THREE.Interior.BathAccessoryGeometry({ type: "floating-shelf", width: 0.55, projection: 0.13, shelfSlot: "glass" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { metal: "brushed-nickel", glass: "frosted-glass" })));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-mirror',
            domain: 'interior',
            ctor: 'MirrorGeometry',
            summary:
                'Standalone architectural mirrors & recessed medicine cabinets across 5 silhouettes (rect, rounded-rect, pill, round, arch) with optional backlit/frontLit LED strips and native planarMirror reflections via createMirrorGroup.',
            tags: ['mirror', 'bathroom', 'vanity', 'planarMirror', 'backlit', 'medicine cabinet'],
            orbit: {theta: 20, phi: 12, zoom: 1.25},
            variants: [
              {
                label: 'Backlit Arch Mirror (Thin Metal)',
                code: wrapScene([
                  'const mirror = THREE.Interior.createMirrorGroup(',
                  '  { shape: "arch", frame: "thin-metal", width: 0.80, height: 1.05, backlit: true },',
                  '  { mirror_frame: "brushed-brass" }',
                  ');',
                  'scene.add(mirror);',
                ]),
              },
              {
                label: 'Front-Lit Pill Mirror (Beveled)',
                code: wrapScene([
                  'const geom = new THREE.Interior.MirrorGeometry({',
                  '  shape: "pill", frame: "beveled", width: 0.65, height: 1.10, frontLit: true,',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom)));',
                ]),
              },
              {
                label: 'Interactive Recessed Medicine Cabinet',
                code: wrapScene([
                  'const mirror = THREE.Interior.createMirrorGroup({',
                  '  shape: "rect", frame: "wood", width: 0.76, height: 0.92, medicineCabinet: true, recessed: true, frontLit: true,',
                  '});',
                  'scene.add(mirror);',
                ]),
              },
            ],
          },
          {
            slug: 'interior-vanity',
            domain: 'interior',
            ctor: 'VanityGeometry',
            summary:
                'Floor, floating, leg & metal-console bathroom vanities with 11 cabinet door styles, undermount/vessel/drop-in/integrated-trough basins, any faucet & backlit/arch/pill/round/medicine-cabinet mirrors.',
            tags: ['bathroom', 'vanity', 'sink', 'mirror', 'floating', 'fluted', 'trough', 'console'],
            orbit: {theta: 26, phi: 18, zoom: 1.22},
            customizer: {
              defaults: {
                mounting: 'floating',
                basins: 2,
                doorStyle: 'fluted',
                hardware: 'edge',
                basinStyle: 'integrated-trough',
                basinShape: 'trough',
                width: 1.52,
                mirror: true,
              },
              controls: [
                {key: 'mounting', label: 'Mounting', type: 'select', options: ['floating', 'floor', 'legs', 'console']},
                {key: 'basins', label: 'Basins', type: 'select', options: [1, 2]},
                {key: 'doorStyle', label: 'Door Style', type: 'select', options: ['fluted', 'slab', 'slim-shaker', 'shaker', 'j-pull', 'gola', 'recessed']},
                {key: 'hardware', label: 'Hardware', type: 'select', options: ['edge', 'bar', 'knob', 'j-pull', 'push-to-open']},
                {key: 'basinStyle', label: 'Basin Style', type: 'select', options: ['undermount', 'vessel', 'drop-in', 'integrated-trough']},
                {key: 'basinShape', label: 'Basin Shape', type: 'select', options: ['rect', 'oval', 'round', 'trough']},
                {key: 'width', label: 'Width', type: 'range', min: 0.60, max: 2.20, step: 0.10, unit: 'm'},
                {key: 'mirror', label: 'Mirror', type: 'toggle'},
              ],
              materials: [
                {slot: 'cabinet_front', alsoSlots: ['cabinet_box', 'toe_kick'], label: 'Vanity Wood', default: 'white-oak', presets: ['white-oak', 'walnut', 'maple-interior', 'matte-white', 'sage-green', 'navy', 'charcoal']},
                {slot: 'countertop', label: 'Countertop', default: 'honed-marble', presets: ['honed-marble', 'white-quartz', 'terrazzo', 'concrete', 'soapstone']},
                {slot: 'ceramic', label: 'Basin', default: 'porcelain-white', presets: ['porcelain-white', 'porcelain-matte-white', 'solid-surface-matte']},
                {slot: 'metal', alsoSlots: ['hardware', 'mirror_frame'], label: 'Faucet & Frame', default: 'brushed-brass', presets: ['brushed-brass', 'brushed-nickel', 'polished-chrome', 'matte-black']},
              ],
            },
            variants: [
              {
                label: 'Double Floating Fluted + Integrated Trough + Twin Backlit Arch Mirrors',
                code: wrapScene([
                  'const geom = new THREE.Interior.VanityGeometry({',
                  '  width: 1.60, basins: 2, mounting: "floating", doorStyle: "fluted", hardware: "edge",',
                  '  basinStyle: "integrated-trough", faucet: { style: "wall-mount", handles: 2 },',
                  '  mirror: { shape: "arch", count: 2, backlit: true, frame: "thin-metal" },',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  cabinet_box: "white-oak", cabinet_front: "white-oak", countertop: "honed-marble",',
                  '  ceramic: "solid-surface-matte", hardware: "brushed-brass", metal: "brushed-brass",',
                  '  mirror_frame: "brushed-brass", glass: "mirror", emissive: "warm-led",',
                  '})));',
                ]),
              },
              {
                label: 'Furniture Legs Vanity + Rect Basin + Round Mirror',
                code: wrapScene([
                  'const geom = new THREE.Interior.VanityGeometry({',
                  '  width: 1.05, basins: 1, mounting: "legs", doorStyle: "slim-shaker", hardware: "knob",',
                  '  basinStyle: "undermount", basinShape: "rect", faucet: { category: "bathroom", style: "low-arc", handles: 2, spoutProfile: "square" },',
                  '  mirror: { shape: "round", frame: "wood" },',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  cabinet_box: "sage-green", cabinet_front: "sage-green", countertop: "white-quartz",',
                  '  ceramic: "porcelain-white", hardware: "brushed-brass", metal: "brushed-brass", glass: "mirror",',
                  '})));',
                ]),
              },
              {
                label: 'Metal Console Vanity + Round Vessel + Pill Medicine Cabinet',
                code: wrapScene([
                  'const geom = new THREE.Interior.VanityGeometry({',
                  '  width: 0.90, basins: 1, mounting: "console", basinStyle: "vessel", basinShape: "round",',
                  '  mirror: { shape: "pill", medicineCabinet: true, frame: "thin-metal" },',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  metal: "brushed-brass", wood: "white-oak", countertop: "honed-marble",',
                  '  ceramic: "porcelain-white", mirror_frame: "brushed-brass", glass: "mirror",',
                  '})));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-shower',
            domain: 'interior',
            ctor: 'ShowerEnclosureGeometry',
            summary:
                'Alcove, corner, curbless walk-in, neo-angle & tub-shower enclosures with 6 door types, Crittall grid-mullion glass, ceiling rainheads, handheld bars, body jets, floating benches & LED niches.',
            tags: ['shower', 'bathroom', 'glass', 'niche', 'curbless', 'crittall', 'rainhead', 'bench'],
            orbit: {theta: 32, phi: 20, zoom: 1.25},
            customizer: {
              defaults: {
                layout: 'walkin',
                doorType: 'none',
                frameStyle: 'grid-mullion',
                curbHeight: 0,
                drainStyle: 'linear-wall',
                width: 1.52,
                depth: 0.95,
              },
              controls: [
                {key: 'layout', label: 'Layout', type: 'select', options: ['alcove', 'corner', 'walkin', 'neo-angle', 'tub-shower']},
                {key: 'doorType', label: 'Door Type', type: 'select', options: ['hinged', 'pivot', 'sliding', 'bypass-double', 'bifold', 'none']},
                {key: 'frameStyle', label: 'Frame Style', type: 'select', options: ['frameless', 'semi-frameless', 'framed', 'grid-mullion']},
                {key: 'drainStyle', label: 'Drain', type: 'select', options: ['linear-center', 'linear-wall', 'point-center']},
                {key: 'curbHeight', label: 'Curb Height', type: 'range', min: 0, max: 0.16, step: 0.02, unit: 'm'},
                {key: 'width', label: 'Width', type: 'range', min: 0.90, max: 2.20, step: 0.10, unit: 'm'},
                {key: 'depth', label: 'Depth', type: 'range', min: 0.80, max: 1.50, step: 0.05, unit: 'm'},
              ],
              materials: [
                {slot: 'shower_pan', label: 'Pan / Curb', default: 'solid-surface-matte', presets: ['solid-surface-matte', 'honed-marble', 'matte-porcelain-tile', 'terrazzo']},
                {slot: 'metal', label: 'Hardware / Grid', default: 'brushed-brass', presets: ['brushed-brass', 'brushed-nickel', 'polished-chrome', 'matte-black', 'gunmetal']},
                {slot: 'glass', label: 'Glass', default: 'clear-glass', presets: ['clear-glass', 'frosted-glass', 'reeded-glass', 'smoked-glass']},
              ],
            },
            variants: [
              {
                label: 'Curbless Walk-In Crittall Grid + Ceiling Rain + LED Niche',
                code: wrapScene([
                  'const geom = new THREE.Interior.ShowerEnclosureGeometry({',
                  '  layout: "walkin", curbHeight: 0, frameStyle: "grid-mullion", gridCols: 2, gridRows: 4,',
                  '  drainStyle: "linear-wall", bench: { wall: "right", floating: true },',
                  '  niches: [{ wall: "back", width: 0.70, height: 0.36, shelves: 1, ledStrip: true }],',
                  '  fixtures: { showerhead: "ceiling-rain-square", handheld: true, valveStyle: "thermostatic-dual", bodyJets: 3 },',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  shower_pan: "solid-surface-matte", shower_niche: "honed-marble", tile: "honed-marble",',
                  '  metal: "gunmetal", glass: "clear-glass", emissive: "warm-led",',
                  '})));',
                ]),
              },
              {
                label: 'Alcove Hinged Frameless + Back Niche',
                code: wrapScene([
                  'const geom = new THREE.Interior.ShowerEnclosureGeometry({',
                  '  layout: "alcove", doorType: "hinged", niche: { wall: "back", width: 0.5, height: 0.35 },',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  shower_pan: "matte-porcelain-tile", shower_niche: "white-ceramic-tile", metal: "brushed-brass", glass: "clear-glass",',
                  '})));',
                ]),
              },
              {
                label: 'Neo-Angle Corner Frameless Shower',
                code: wrapScene([
                  'const geom = new THREE.Interior.ShowerEnclosureGeometry({',
                  '  layout: "neo-angle", width: 1.05, depth: 1.05, doorType: "hinged", frameStyle: "semi-frameless",',
                  '  fixtures: { showerhead: "ceiling-rain-round" },',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  shower_pan: "solid-surface-matte", metal: "brushed-nickel", glass: "clear-glass",',
                  '})));',
                ]),
              },
              {
                label: 'Tub-Shower Combo + Bypass Sliding Glass',
                code: wrapScene([
                  'const geom = new THREE.Interior.ShowerEnclosureGeometry({',
                  '  layout: "tub-shower", doorType: "bypass-double", frameStyle: "framed",',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, {',
                  '  ceramic: "porcelain-white", metal: "brushed-nickel", glass: "clear-glass",',
                  '})));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-tub',
            domain: 'interior',
            ctor: 'TubGeometry',
            summary:
                '9 bathtub styles (freestanding oval/rect/slipper, fluted apron, alcove, drop-in, undermount, corner, clawfoot, Japanese Ofuro) with overflow & integrated floor/deck/wall fillers.',
            tags: ['tub', 'bathtub', 'bathroom', 'freestanding', 'slipper', 'clawfoot', 'japanese', 'alcove'],
            orbit: {theta: 35, phi: 26, zoom: 1.24},
            customizer: {
              defaults: {
                style: 'freestanding-oval',
                drainEnd: 'center',
                apronStyle: 'flat',
                filler: false,
                length: 1.68,
                width: 0.80,
                height: 0.58,
              },
              onChangePresets: {
                style: {
                  'freestanding-oval': { length: 1.68, width: 0.80, height: 0.58 },
                  'freestanding-rect': { length: 1.70, width: 0.82, height: 0.58 },
                  'freestanding-slipper': { length: 1.72, width: 0.78, height: 0.72 },
                  'japanese-soaking': { length: 1.20, width: 0.80, height: 0.72 },
                  clawfoot: { length: 1.68, width: 0.78, height: 0.62 },
                  alcove: { length: 1.52, width: 0.81, height: 0.52 },
                },
              },
              controls: [
                {key: 'style', label: 'Tub Style', type: 'select', options: ['freestanding-oval', 'freestanding-rect', 'freestanding-slipper', 'alcove', 'drop-in', 'undermount', 'corner', 'clawfoot', 'japanese-soaking']},
                {key: 'drainEnd', label: 'Drain Position', type: 'select', options: ['center', 'left', 'right']},
                {key: 'apronStyle', label: 'Apron Relief', type: 'select', options: ['flat', 'fluted']},
                {key: 'filler', label: 'Tub Filler', type: 'select', options: [false, 'floor-mount', 'deck-mount', 'wall-mount']},
                {key: 'length', label: 'Length', type: 'range', min: 1.05, max: 2.05, step: 0.05, unit: 'm'},
                {key: 'width', label: 'Width', type: 'range', min: 0.70, max: 1.50, step: 0.05, unit: 'm'},
                {key: 'height', label: 'Height', type: 'range', min: 0.45, max: 0.80, step: 0.03, unit: 'm'},
              ],
              materials: [
                {slot: 'ceramic', label: 'Tub Material', default: 'solid-surface-matte', presets: ['solid-surface-matte', 'porcelain-white', 'acrylic-white', 'cast-iron-enameled', 'composite-stone']},
                {slot: 'metal', label: 'Drain & Filler', default: 'brushed-brass', presets: ['brushed-brass', 'brushed-nickel', 'polished-chrome', 'matte-black']},
              ],
            },
            variants: [
              {
                label: 'Freestanding Oval + Floor Tub Filler',
                code: wrapScene([
                  'const geom = new THREE.Interior.TubGeometry({ style: "freestanding-oval", drainEnd: "center", filler: "floor-mount" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { ceramic: "solid-surface-matte", metal: "brushed-brass" })));',
                ]),
              },
              {
                label: 'Modern Fluted Rectangular Soaking Tub',
                code: wrapScene([
                  'const geom = new THREE.Interior.TubGeometry({ style: "freestanding-rect", apronStyle: "fluted", drainEnd: "center" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { ceramic: "porcelain-matte-white", metal: "brushed-brass" })));',
                ]),
              },
              {
                label: 'Freestanding Slipper Soaking Tub',
                code: wrapScene([
                  'const geom = new THREE.Interior.TubGeometry({ style: "freestanding-slipper", drainEnd: "left" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { ceramic: "porcelain-white", metal: "brushed-nickel" })));',
                ]),
              },
              {
                label: 'Japanese Deep Ofuro Soaking Tub',
                code: wrapScene([
                  'const geom = new THREE.Interior.TubGeometry({ style: "japanese-soaking" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { ceramic: "solid-surface-matte", metal: "brushed-brass" })));',
                ]),
              },
              {
                label: 'Classic Clawfoot Soaking Tub',
                code: wrapScene([
                  'const geom = new THREE.Interior.TubGeometry({ style: "clawfoot", drainEnd: "right" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { ceramic: "cast-iron-enameled", metal: "brushed-brass" })));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-toilet',
            domain: 'interior',
            ctor: 'ToiletGeometry',
            summary:
                'Wall-hung concealed, tankless smart bidet, one-piece, two-piece & commercial flushometer toilets with square-modern/skirted/standard shrouds, D-shape/elongated/round bowls & wall actuator plates.',
            tags: ['toilet', 'bathroom', 'wall-hung', 'tankless', 'bidet', 'concealed', 'plumbing'],
            orbit: {theta: 42, phi: 22, zoom: 1.26},
            customizer: {
              defaults: {
                mount: 'floor',
                tank: 'one-piece',
                style: 'skirted',
                bowlShape: 'elongated',
                flush: 'top-dual-button',
                comfortHeight: false,
                lidAngleDeg: 0,
              },
              onChangePresets: {
                mount: {
                  'wall-hung': { tank: 'concealed', style: 'square-modern', flush: 'wall-plate-rect' },
                  floor: { tank: 'one-piece', style: 'skirted', flush: 'top-dual-button' },
                },
                tank: {
                  concealed: { mount: 'wall-hung', flush: 'wall-plate-rect' },
                  tankless: { mount: 'floor', flush: 'sensor' },
                  'one-piece': { mount: 'floor', flush: 'top-dual-button' },
                  'two-piece': { mount: 'floor', flush: 'lever-left' },
                  flushometer: { mount: 'wall-hung', flush: 'sensor' },
                },
              },
              controls: [
                {key: 'mount', label: 'Mount', type: 'select', options: ['wall-hung', 'floor']},
                {key: 'tank', label: 'Tank / Cistern', type: 'select', options: ['concealed', 'tankless', 'one-piece', 'two-piece', 'flushometer']},
                {key: 'style', label: 'Silhouette', type: 'select', options: ['square-modern', 'skirted', 'standard']},
                {key: 'bowlShape', label: 'Bowl Shape', type: 'select', options: ['d-shape', 'elongated', 'round']},
                {key: 'flush', label: 'Flush Actuator', type: 'select', options: ['wall-plate-rect', 'wall-plate-round', 'top-dual-button', 'lever-left', 'lever-right', 'sensor', 'none']},
                {key: 'lidAngleDeg', label: 'Lid Angle (°)', type: 'range', min: 0, max: 90, step: 5, unit: '°'},
                {key: 'comfortHeight', label: 'Comfort Height (17.5")', type: 'toggle'},
              ],
              materials: [
                {slot: 'ceramic', label: 'Ceramic Body', default: 'porcelain-matte-white', presets: ['porcelain-white', 'porcelain-matte-white', 'solid-surface-matte']},
                {slot: 'toilet_seat', label: 'Seat & Lid', default: 'porcelain-white', presets: ['porcelain-white', 'porcelain-matte-white', 'white-oak']},
                {slot: 'metal', label: 'Flush Plate / Lever', default: 'brushed-brass', presets: ['brushed-brass', 'polished-chrome', 'brushed-nickel', 'matte-black', 'gunmetal']},
              ],
            },
            variants: [
              {
                label: 'Wall-Hung Concealed + Flush Actuator Plate',
                code: wrapScene([
                  'const geom = new THREE.Interior.ToiletGeometry({ mount: "wall-hung", style: "square-modern", flush: "wall-plate-rect" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { ceramic: "porcelain-matte-white", toilet_seat: "porcelain-white", metal: "brushed-brass" })));',
                ]),
              },
              {
                label: 'Tankless Smart Bidet Monobody',
                code: wrapScene([
                  'const geom = new THREE.Interior.ToiletGeometry({ mount: "floor", tank: "tankless", comfortHeight: true });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { ceramic: "porcelain-white", toilet_seat: "porcelain-white", metal: "brushed-nickel" })));',
                ]),
              },
              {
                label: 'Modern One-Piece Skirted + Top Dual Button',
                code: wrapScene([
                  'const geom = new THREE.Interior.ToiletGeometry({ tank: "one-piece", style: "skirted", bowlShape: "d-shape", flush: "top-dual-button" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { ceramic: "porcelain-white", metal: "polished-chrome" })));',
                ]),
              },
              {
                label: 'Classic Two-Piece Elongated Toilet',
                code: wrapScene([
                  'const geom = new THREE.Interior.ToiletGeometry({ tank: "two-piece", style: "standard", bowlShape: "elongated", flush: "lever-left" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { ceramic: "porcelain-white", metal: "brushed-nickel" })));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-sink',
            domain: 'interior',
            ctor: 'SinkGeometry',
            summary:
                '6 orthogonal kitchen & bathroom sink mounts (undermount, drop-in, apron-front, vessel, pedestal, wall-hung) with combinable drainboard, workstation, consoleLegs, 5 shapes & single/double bowls.',
            tags: ['sink', 'basin', 'kitchen', 'bathroom', 'farmhouse', 'apron', 'workstation', 'pedestal', 'vessel', 'trough', 'stainless', 'porcelain'],
            orbit: {theta: 32, phi: 30, zoom: 1.25},
            customizer: {
              defaults: {
                category: 'kitchen',
                style: 'apron-front',
                shape: 'rect',
                bowls: 1,
                apronStyle: 'fluted',
                width: 0.84,
                depth: 0.50,
              },
              onChangePresets: {
                category: {
                  kitchen: { style: 'apron-front', shape: 'rect', width: 0.84, depth: 0.50 },
                  bathroom: { style: 'pedestal', shape: 'oval', width: 0.60, depth: 0.46, bowls: 1 },
                },
              },
              controls: [
                {key: 'category', label: 'Category', type: 'select', options: ['kitchen', 'bathroom', 'utility']},
                {key: 'style', label: 'Sink Style', type: 'select', options: ['apron-front', 'undermount', 'drop-in', 'vessel', 'pedestal', 'wall-hung']},
                {key: 'shape', label: 'Basin Shape', type: 'select', options: ['rect', 'oval', 'round', 'd-shape', 'trough']},
                {key: 'bowls', label: 'Bowls', type: 'select', options: [1, 2]},
                {key: 'apronStyle', label: 'Farmhouse Apron', type: 'select', options: ['flat', 'curved', 'fluted']},
                {key: 'width', label: 'Width', type: 'range', min: 0.36, max: 1.25, step: 0.04, unit: 'm'},
                {key: 'depth', label: 'Depth', type: 'range', min: 0.32, max: 0.62, step: 0.02, unit: 'm'},
              ],
              materials: [
                {slot: 'basin', label: 'Sink Material', default: 'fireclay-white', presets: ['fireclay-white', 'porcelain-white', 'stainless-steel', 'cast-iron-enameled', 'hammered-copper', 'composite-stone']},
                {slot: 'metal', label: 'Drain / Rack', default: 'brushed-stainless', presets: ['brushed-stainless', 'brushed-brass', 'polished-chrome', 'matte-black']},
                {slot: 'wood', label: 'Cutting Board', default: 'butcher-block', presets: ['butcher-block', 'white-oak', 'walnut']},
              ],
            },
            variants: [
              {
                label: 'Farmhouse Fluted Apron-Front Porcelain',
                code: wrapScene([
                  'const geom = new THREE.Interior.SinkGeometry({ category: "kitchen", style: "apron-front", apronStyle: "fluted", width: 0.84, depth: 0.50, bowls: 1 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { basin: "fireclay-white", metal: "brushed-brass" })));',
                ]),
              },
              {
                label: 'Double-Bowl 60/40 Workstation Stainless',
                code: wrapScene([
                  'const geom = new THREE.Interior.SinkGeometry({ category: "kitchen", style: "undermount", workstation: true, width: 0.91, depth: 0.50, bowls: 2, bowlSplit: 0.6, dividerHeight: "low", cuttingBoard: true, dryingRack: true });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { basin: "stainless-steel", metal: "brushed-stainless", wood: "butcher-block" })));',
                ]),
              },
              {
                label: 'Classic Bathroom Pedestal Sink',
                code: wrapScene([
                  'const geom = new THREE.Interior.SinkGeometry({ category: "bathroom", style: "pedestal", shape: "oval", width: 0.60, depth: 0.46 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { basin: "porcelain-white", metal: "polished-chrome" })));',
                ]),
              },
              {
                label: 'Modern Wall-Hung Trough Basin + Bottle Trap',
                code: wrapScene([
                  'const geom = new THREE.Interior.SinkGeometry({ category: "bathroom", style: "wall-hung", shape: "trough", width: 1.05, depth: 0.46, exposedTrap: true });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { basin: "solid-surface-matte", metal: "brushed-brass" })));',
                ]),
              },
              {
                label: 'Oval Vessel Bathroom Basin',
                code: wrapScene([
                  'const geom = new THREE.Interior.SinkGeometry({ category: "bathroom", style: "vessel", shape: "oval", width: 0.48, depth: 0.36 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { basin: "porcelain-matte-white", metal: "brushed-brass" })));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-faucet',
            domain: 'interior',
            ctor: 'FaucetGeometry',
            summary:
                '6 kitchen, bathroom & tub-filler faucet silhouettes (gooseneck, low-arc, wall-mount, floor-tub-filler, vessel-tall, commercial-spring) × 3 categories × 3 spout profiles × 4 handle styles.',
            tags: ['faucet', 'kitchen', 'bathroom', 'pull-down', 'widespread', 'wall-mount', 'tub-filler'],
            orbit: {theta: 38, phi: 22, zoom: 1.28},
            customizer: {
              defaults: {
                style: 'gooseneck',
                spoutProfile: 'round',
                handleStyle: 'lever',
                handles: 1,
                soapDispenser: false,
                handShower: false,
              },
              controls: [
                {key: 'style', label: 'Faucet Style', type: 'select', options: ['gooseneck', 'low-arc', 'wall-mount', 'floor-tub-filler', 'vessel-tall', 'commercial-spring']},
                {key: 'spoutProfile', label: 'Spout Profile', type: 'select', options: ['round', 'square', 'flat-waterfall']},
                {key: 'handleStyle', label: 'Handle Style', type: 'select', options: ['lever', 'pin-lever', 'cross', 'knob']},
                {key: 'handles', label: 'Handles', type: 'select', options: [1, 2]},
                {key: 'soapDispenser', label: 'Soap Dispenser', type: 'toggle'},
                {key: 'handShower', label: 'Hand Shower (Tub)', type: 'toggle'},
              ],
              materials: [
                {slot: 'metal', label: 'Finish', default: 'brushed-brass', presets: ['brushed-brass', 'satin-brass', 'polished-chrome', 'brushed-nickel', 'champagne-bronze', 'gunmetal', 'matte-black']},
              ],
            },
            variants: [
              {
                label: 'Pull-Down Kitchen Faucet + Soap Dispenser',
                code: wrapScene([
                  'const geom = new THREE.Interior.FaucetGeometry({ category: "kitchen", style: "gooseneck", sprayHead: "pull-down", soapDispenser: true });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { metal: "brushed-brass" })));',
                ]),
              },
              {
                label: 'Commercial-Spring Pro Kitchen Faucet',
                code: wrapScene([
                  'const geom = new THREE.Interior.FaucetGeometry({ style: "commercial-spring" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { metal: "brushed-stainless" })));',
                ]),
              },
              {
                label: 'Widespread Square Waterfall Bath Faucet',
                code: wrapScene([
                  'const geom = new THREE.Interior.FaucetGeometry({ category: "bathroom", style: "low-arc", handles: 2, spread: 0.203, spoutProfile: "flat-waterfall", handleStyle: "pin-lever" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { metal: "brushed-brass" })));',
                ]),
              },
              {
                label: 'Wall-Mount Dual-Handle Cross Bath Faucet',
                code: wrapScene([
                  'const geom = new THREE.Interior.FaucetGeometry({ style: "wall-mount", handles: 2, escutcheon: "rosettes", handleStyle: "cross" });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { metal: "polished-chrome" })));',
                ]),
              },
              {
                label: 'Freestanding Floor Tub Filler + Hand Shower',
                code: wrapScene([
                  'const geom = new THREE.Interior.FaucetGeometry({ style: "floor-tub-filler", handShower: true });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { metal: "satin-brass" })));',
                ]),
              },
            ],
          },
          {
            slug: 'interior-finish-zone',
            domain: 'interior',
            ctor: 'FinishZoneGeometry',
            summary:
                'Wall & floor tile zones, 3D acoustic wood slat walls, board-and-batten, wainscoting, picture-frame molding, beadboard & Schluter metal edge trim.',
            tags: ['tile', 'backsplash', 'slat-wall', 'wainscoting', 'millwork', 'board-and-batten', 'finish'],
            orbit: {theta: 24, phi: 14, zoom: 1.25},
            customizer: {
              defaults: {
                pattern: 'flat',
                plane: 'wall',
                width: 2.2,
                height: 2.4,
                panels: 4,
                capTrim: false,
              },
              controls: [
                {
                  key: 'pattern',
                  label: 'Pattern',
                  type: 'select',
                  options: ['flat', 'slat-wall', 'board-and-batten', 'wainscoting', 'picture-frame', 'beadboard'],
                  optionLabels: {flat: 'flat (tile / stone)'},
                  showWhen: {plane: 'wall'},
                },
                {key: 'plane', label: 'Orientation', type: 'select', options: ['wall', 'floor']},
                {key: 'width', label: 'Width', type: 'range', min: 0.8, max: 3.6, step: 0.2, unit: 'm'},
                {key: 'height', label: 'Height', type: 'range', min: 0.45, max: 3.0, step: 0.15, unit: 'm'},
                {key: 'panels', label: 'Panel Bays', type: 'range', min: 2, max: 8, step: 1, unit: '', showWhen: {plane: 'wall', patternIn: ['board-and-batten', 'wainscoting', 'picture-frame']}},
                {key: 'capTrim', label: 'Top Metal Trim', type: 'toggle'},
              ],
              materials: [
                {
                  slot: 'tile',
                  label: 'Wall / Floor Tile',
                  default: 'white-ceramic-tile',
                  presets: ['white-ceramic-tile', 'matte-porcelain-tile', 'hex-mosaic-tile', 'herringbone-tile', 'honed-marble', 'terrazzo', 'soapstone', 'concrete'],
                  showWhen: {any: [{plane: 'floor'}, {pattern: 'flat'}]},
                },
                {
                  slot: 'wood',
                  label: 'Wood Slats',
                  default: 'white-oak',
                  presets: ['white-oak', 'walnut', 'maple-interior', 'matte-white', 'sage-green', 'charcoal'],
                  showWhen: {plane: 'wall', pattern: 'slat-wall'},
                },
                {
                  slot: 'cabinet_box',
                  label: 'Backing Felt',
                  default: 'charcoal',
                  presets: ['charcoal', 'matte-black', 'plaster-white', 'warm-gray'],
                  showWhen: {plane: 'wall', pattern: 'slat-wall'},
                },
                {
                  slot: 'cabinet_front',
                  alsoSlots: ['wood'],
                  label: 'Panel & Molding',
                  default: 'satin-white',
                  presets: ['satin-white', 'matte-white', 'warm-gray', 'sage-green', 'navy', 'charcoal', 'white-oak', 'walnut'],
                  showWhen: {plane: 'wall', patternIn: ['wainscoting', 'board-and-batten', 'picture-frame', 'beadboard']},
                },
              ],
            },
            variants: [
              {
                label: '3D Acoustic White Oak Slat Wall',
                code: wrapScene([
                  'const geom = new THREE.Interior.FinishZoneGeometry({ pattern: "slat-wall", width: 2.2, height: 2.4, trimSides: ["left", "right"] });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { cabinet_box: "charcoal", wood: "white-oak", metal: "brushed-brass" })));',
                ]),
              },
              {
                label: 'Kitchen Backsplash with Window Cutouts',
                code: wrapScene([
                  'const geom = new THREE.Interior.FinishZoneGeometry({',
                  '  pattern: "flat", width: 2.4, height: 0.60, tileWidth: 0.30, tileHeight: 0.10, capTrim: true,',
                  '  cutouts: [{ x: 0, y: 0.34, width: 0.9, height: 0.36 }, { x: -0.85, y: 0.22, width: 0.12, height: 0.08 }],',
                  '});',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { tile: "white-ceramic-tile", metal: "brushed-nickel" })));',
                ]),
              },
              {
                label: 'Architectural Wainscoting Paneling',
                code: wrapScene([
                  'const geom = new THREE.Interior.FinishZoneGeometry({ pattern: "wainscoting", width: 2.6, height: 1.15, panels: 4 });',
                  'scene.add(new THREE.Mesh(geom, THREE.Interior.materials(geom, { cabinet_front: "satin-white", wood: "satin-white" })));',
                ]),
              },
            ],
          },

          // =========================================================================
          // 6. LANDSCAPE & SITE (6)
          // =========================================================================
          {
            slug: 'landscape-tree',
            domain: 'landscape',
            ctor: 'TreeGeometry',
            summary:
                'Seeded gnarled spline trees across 6 botanical habits (spreading, oval, columnar, conifer, multi-stem, palm) with root flare, crown clearance & instanced foliage via createTree.',
            tags: ['tree', 'oak', 'conifer', 'palm', 'vegetation', 'foliage', 'landscape'],
            orbit: {theta: 32, phi: 16, zoom: 1.25},
            variants: [
              {
                label: 'Spreading Oak (createTree)',
                code: wrapScene([
                  'const tree = THREE.Landscape.createTree({',
                  '  habit: "spreading", height: 7.5, spread: 7.2, forkHeight: 0.30, crown: { clearHeight: 2.1 }, seed: 101, detail: "medium"',
                  '});',
                  'scene.add(tree);',
                ]),
              },
              {
                label: 'Conifer Evergreen',
                code: wrapScene([
                  'const tree = THREE.Landscape.createTree({',
                  '  habit: "conifer", height: 9.5, spread: 3.9, seed: 404, detail: "medium"',
                  '});',
                  'scene.add(tree);',
                ]),
              },
              {
                label: 'Palm Tree',
                code: wrapScene([
                  'const tree = THREE.Landscape.createTree({',
                  '  habit: "palm", height: 7.0, spread: 3.8, lean: [0.55, 0.2], seed: 606, detail: "medium"',
                  '});',
                  'scene.add(tree);',
                ]),
              },
              {
                label: 'Multi-Stem Courtyard Tree',
                code: wrapScene([
                  'const tree = THREE.Landscape.createTree({',
                  '  habit: "multi-stem", height: 4.8, spread: 4.4, seed: 505, detail: "medium"',
                  '});',
                  'scene.add(tree);',
                ]),
              },
            ],
          },
          {
            slug: 'landscape-plant',
            domain: 'landscape',
            ctor: 'PlantGeometry',
            summary:
                'Shrub, ornamental grass, fern & groundcover morphologies with polygon/radius instanced beds via createPlantPatch.',
            tags: ['shrub', 'grass', 'fern', 'groundcover', 'planting', 'foliage'],
            orbit: {theta: 30, phi: 26, zoom: 1.25},
            variants: [
              {
                label: 'Shrub Bed (createPlantPatch)',
                code: wrapScene([
                  'const patch = THREE.Landscape.createPlantPatch({',
                  '  kind: "shrub", radius: 1.6, count: 8, height: 0.85, spread: 1.0, seed: 701, detail: "medium"',
                  '});',
                  'scene.add(patch);',
                ]),
              },
              {
                label: 'Ornamental Fountain Grass',
                code: wrapScene([
                  'const patch = THREE.Landscape.createPlantPatch({',
                  '  kind: "grass", radius: 1.3, count: 10, height: 0.65, spread: 0.7, seed: 702, detail: "medium"',
                  '});',
                  'scene.add(patch);',
                ]),
              },
              {
                label: 'Woodland Fern Rosettes',
                code: wrapScene([
                  'const patch = THREE.Landscape.createPlantPatch({',
                  '  kind: "fern", radius: 1.4, count: 9, height: 0.52, spread: 0.85, seed: 703, detail: "medium"',
                  '});',
                  'scene.add(patch);',
                ]),
              },
              {
                label: 'Groundcover Mat',
                code: wrapScene([
                  'const patch = THREE.Landscape.createPlantPatch({',
                  '  kind: "groundcover", radius: 1.5, count: 14, height: 0.16, spread: 0.62, seed: 704, detail: "medium"',
                  '});',
                  'scene.add(patch);',
                ]),
              },
            ],
          },
          {
            slug: 'landscape-terrain',
            domain: 'landscape',
            ctor: 'TerrainGeometry',
            summary:
                'Walkable graded terrain from heightfields, spot gradePoints, or elevationFn with smooth +Y normals, UVs & perimeter earth skirt.',
            tags: ['terrain', 'topography', 'grading', 'heightfield', 'site', 'lawn'],
            orbit: {theta: 36, phi: 26, zoom: 1.25},
            variants: [
              {
                label: 'Graded Lot from gradePoints',
                code: wrapScene([
                  'const grass = new THREE.MeshStandardMaterial({ color: 0x5c7c3e, roughness: 0.92 });',
                  'const earth = new THREE.MeshStandardMaterial({ color: 0x5b4636, roughness: 0.95 });',
                  'const terrain = new THREE.Mesh(',
                  '  new THREE.Landscape.TerrainGeometry({',
                  '    width: 12, depth: 10, skirtDepth: 0.7, detail: "medium",',
                  '    gradePoints: [[-6, 0, 5], [6, 0.2, 5], [0, 0.7, 0], [-6, 1.5, -5], [6, 1.8, -5]]',
                  '  }),',
                  '  [grass, earth]',
                  ');',
                  'scene.add(terrain);',
                ]),
              },
              {
                label: 'Rolling Hillside (elevationFn)',
                code: wrapScene([
                  'const grass = new THREE.MeshStandardMaterial({ color: 0x4f7838, roughness: 0.9 });',
                  'const earth = new THREE.MeshStandardMaterial({ color: 0x5a4738, roughness: 0.95 });',
                  'const terrain = new THREE.Mesh(',
                  '  new THREE.Landscape.TerrainGeometry({',
                  '    width: 12, depth: 12, skirtDepth: 0.6, detail: "medium",',
                  '    elevationFn: (x, z) => 0.65 * Math.sin(x * 0.45) * Math.cos(z * 0.4) + 0.08 * x',
                  '  }),',
                  '  [grass, earth]',
                  ');',
                  'scene.add(terrain);',
                ]),
              },
            ],
          },
          {
            slug: 'landscape-retaining-wall',
            domain: 'landscape',
            ctor: 'RetainingWallGeometry',
            summary:
                'Clamped-miter curved or stepped polyline retaining wall with projecting coping cap & optional sub-grade footing.',
            tags: ['retaining-wall', 'hardscape', 'masonry', 'coping', 'terrace'],
            orbit: {theta: 32, phi: 20, zoom: 1.22},
            variants: [
              {
                label: 'Curved Wall with Coping',
                code: wrapScene([
                  'const wallMat = new THREE.MeshStandardMaterial({ color: 0x9b9488, roughness: 0.88 });',
                  'const capMat = new THREE.MeshStandardMaterial({ color: 0xc8c1b6, roughness: 0.76 });',
                  'const wall = new THREE.Mesh(',
                  '  new THREE.Landscape.RetainingWallGeometry({',
                  '    path: [[-3.5, 0, 0.4], [-1.2, 0.1, 0.9], [1.2, 0.2, 0.9], [3.5, 0.3, 0.3]],',
                  '    height: [0.75, 1.1, 1.1, 0.75], thickness: 0.32, coping: true, copingHeight: 0.08, copingOverhang: 0.045',
                  '  }),',
                  '  [wallMat, capMat]',
                  ');',
                  'scene.add(wall);',
                ]),
              },
              {
                label: 'Stepped Concrete Seat Wall',
                code: wrapScene([
                  'const conc = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.85 });',
                  'const wall = new THREE.Mesh(',
                  '  new THREE.Landscape.RetainingWallGeometry({',
                  '    path: [[-3, 0, -1], [0, 0, 0.6], [3, 0, -1]],',
                  '    height: 0.55, thickness: 0.42, coping: false',
                  '  }),',
                  '  conc',
                  ');',
                  'scene.add(wall);',
                ]),
              },
            ],
          },
          {
            slug: 'landscape-path',
            domain: 'landscape',
            ctor: 'PathGeometry',
            summary:
                'Walkable sloped walkway or flaring driveway ribbon with arc-length UVs, drainage crown & optional raised curbs.',
            tags: ['path', 'walkway', 'driveway', 'sidewalk', 'paver', 'curb', 'hardscape'],
            orbit: {theta: 34, phi: 24, zoom: 1.25},
            variants: [
              {
                label: 'Curved Walkway with Curbs',
                code: wrapScene([
                  'const paver = new THREE.MeshStandardMaterial({ color: 0xb6aea0, roughness: 0.84 });',
                  'const curb = new THREE.MeshStandardMaterial({ color: 0x847e74, roughness: 0.86 });',
                  'const walk = new THREE.Mesh(',
                  '  new THREE.Landscape.PathGeometry({',
                  '    path: [[0, 0, 4.0], [0.5, 0.2, 1.3], [-0.4, 0.45, -1.4], [0, 0.7, -4.0]],',
                  '    width: [2.0, 1.5, 1.5, 1.9], thickness: 0.09, crown: 0.02, curb: true',
                  '  }),',
                  '  [paver, curb]',
                  ');',
                  'scene.add(walk);',
                ]),
              },
              {
                label: 'Flaring Gravel Driveway',
                code: wrapScene([
                  'const gravel = new THREE.MeshStandardMaterial({ color: 0xa8a29e, roughness: 0.94 });',
                  'const drive = new THREE.Mesh(',
                  '  new THREE.Landscape.PathGeometry({',
                  '    path: [[0, 0, 4.5], [0, 0.35, 0], [0, 0.6, -4.5]],',
                  '    width: [3.2, 3.0, 5.2], thickness: 0.1, crown: 0.03, curb: false',
                  '  }),',
                  '  gravel',
                  ');',
                  'scene.add(drive);',
                ]),
              },
            ],
          },
          {
            slug: 'landscape-fence',
            domain: 'landscape',
            ctor: 'FenceGeometry',
            summary:
                'Board, shiplap & picket fences with stepped (grade-closing skirt) or raked slope modes, posts & optional top cap.',
            tags: ['fence', 'shiplap', 'picket', 'board', 'privacy', 'hardscape'],
            orbit: {theta: 30, phi: 16, zoom: 1.22},
            variants: [
              {
                label: 'Stepped Cedar Shiplap',
                code: wrapScene([
                  'const cedar = new THREE.MeshStandardMaterial({ color: 0xbc8554, roughness: 0.8 });',
                  'const frame = new THREE.MeshStandardMaterial({ color: 0x4b423b, roughness: 0.85 });',
                  'const shadow = new THREE.MeshStandardMaterial({ color: 0x26211d, roughness: 0.92 });',
                  'const fenceGeo = new THREE.Landscape.FenceGeometry({',
                  '  path: [[-3.6, 0, 0], [0, 0.35, 0], [3.6, 0.7, 0]],',
                  '  style: "shiplap", gradeMode: "stepped", height: 1.8, postSpacing: 2.4, topCap: true',
                  '});',
                  'const fence = new THREE.Mesh(',
                  '  fenceGeo,',
                  '  THREE.Landscape.materials(fenceGeo, { boards: cedar, posts: frame, backing: shadow })',
                  ');',
                  'scene.add(fence);',
                ]),
              },
              {
                label: 'Raked Vertical Board Fence',
                code: wrapScene([
                  'const wood = new THREE.MeshStandardMaterial({ color: 0xa67c52, roughness: 0.85 });',
                  'const post = new THREE.MeshStandardMaterial({ color: 0x6b4f35, roughness: 0.88 });',
                  'const fence = new THREE.Mesh(',
                  '  new THREE.Landscape.FenceGeometry({',
                  '    path: [[-3.6, 0, 0], [0, 0.35, 0], [3.6, 0.7, 0]],',
                  '    style: "board", gradeMode: "raked", height: 1.8, postSpacing: 2.4',
                  '  }),',
                  '  [wood, post]',
                  ');',
                  'scene.add(fence);',
                ]),
              },
              {
                label: 'White Picket Fence',
                code: wrapScene([
                  'const white = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.65 });',
                  'const fence = new THREE.Mesh(',
                  '  new THREE.Landscape.FenceGeometry({',
                  '    path: [[-3.2, 0, 0], [3.2, 0, 0]],',
                  '    style: "picket", gradeMode: "stepped", height: 1.1, postSpacing: 2.1',
                  '  }),',
                  '  white',
                  ');',
                  'scene.add(fence);',
                ]),
              },
            ],
          },
          {
            slug: 'landscape-deck',
            domain: 'landscape',
            ctor: 'DeckGeometry',
            summary:
                'Raised wood/composite rectangular or polygonal (L-/wrap-around) decks with grain-aligned planks, perimeter fascia, support posts & optional apron skirt.',
            tags: ['deck', 'patio', 'wood', 'composite', 'porch', 'hardscape'],
            orbit: {theta: 32, phi: 24, zoom: 1.22},
            variants: [
              {
                label: 'Raised Cedar Rectangular Deck',
                code: wrapScene([
                  'const deckGeo = new THREE.Landscape.DeckGeometry({',
                  '  width: 4.5, depth: 3.2, elevation: 0.5, boardOrientation: "x", posts: true, skirt: true,',
                  '});',
                  'scene.add(new THREE.Mesh(deckGeo, THREE.Landscape.materials(deckGeo, { decking: 0xc49566, fascia: 0x9c724d, skirt: 0x7d6b5d })));',
                ]),
              },
              {
                label: 'Wrap-Around L-Shaped Deck',
                code: wrapScene([
                  'const deckGeo = new THREE.Landscape.DeckGeometry({',
                  '  polygon: [[0, 0], [4.2, 0], [4.2, 2.0], [2.0, 2.0], [2.0, 4.0], [0, 4.0]],',
                  '  elevation: 0.45, boardOrientation: "z", posts: true,',
                  '});',
                  'scene.add(new THREE.Mesh(deckGeo, THREE.Landscape.materials(deckGeo, { decking: 0x9c724d, fascia: 0x4b423b })));',
                ]),
              },
            ],
          },
          {
            slug: 'landscape-gate',
            domain: 'landscape',
            ctor: 'GateGeometry',
            summary:
                'Matching yard gates across board, shiplap & picket fence styles with optional double-sided privacy boards, lever/thumb latches, and KHR_interactivity swing hinges via createGateGroup.',
            tags: ['gate', 'fence', 'yard', 'shiplap', 'picket', 'interactive'],
            orbit: {theta: 24, phi: 14, zoom: 1.24},
            variants: [
              {
                label: 'Interactive Vertical Shiplap Gate (Double-Sided)',
                code: wrapScene([
                  'const gate = THREE.Landscape.createGateGroup(',
                  '  { style: "shiplap", orientation: "vertical", doubleSided: true, width: 1.1, height: 1.85, latch: "lever" },',
                  '  { boards: 0xcfa274, posts: 0x9a8b7a, hardware: 0x1e293b }',
                  ');',
                  'scene.add(gate);',
                ]),
              },
              {
                label: 'White Picket Garden Gate (Thumb Latch)',
                code: wrapScene([
                  'const gateGeo = new THREE.Landscape.GateGeometry({',
                  '  style: "picket", width: 1.0, height: 1.15, latch: "thumb", openFraction: 0.25,',
                  '});',
                  'scene.add(new THREE.Mesh(gateGeo, THREE.Landscape.materials(gateGeo, { boards: 0xf1f5f9, posts: 0xe2e8f0, hardware: 0x1e293b })));',
                ]),
              },
            ],
          },
          // =========================================================================
          // 7. FURNITURE & FURNISHINGS (12)
          // =========================================================================
          {
            slug: 'furniture-sofa',
            domain: 'furniture',
            ctor: 'SofaGeometry',
            summary:
                'Grounded 1–4 seat sofas, L-sectionals & daybeds with independent arm, back, leg & throw-pillow options.',
            tags: ['sofa', 'couch', 'sectional', 'daybed', 'living room', 'upholstery'],
            orbit: {theta: 32, phi: 18, zoom: 1.24},
            variants: [
              {
                label: '3-Seat Linen Track Sofa',
                code: wrapScene([
                  'const g = new THREE.Furniture.SofaGeometry({',
                  '  seats: 3, shape: "straight", arms: "track", back: "cushioned", legs: "tapered", throwPillows: 2',
                  '});',
                  'const sofa = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  upholstery: "linen-oat", wood: "walnut", accent_fabric: "velvet-sage"',
                  '}));',
                  'scene.add(sofa);',
                ]),
              },
              {
                label: 'L-Sectional Tufted Sofa',
                code: wrapScene([
                  'const g = new THREE.Furniture.SofaGeometry({',
                  '  seats: 3, shape: "l-right", arms: "rolled", back: "tufted", legs: "sled", throwPillows: 3',
                  '});',
                  'const sofa = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  upholstery: "boucle-cream", wood: "white-oak", metal: "brushed-brass", accent_fabric: "velvet-terracotta"',
                  '}));',
                  'scene.add(sofa);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-lounge-chair',
            domain: 'furniture',
            ctor: 'LoungeChairGeometry',
            summary:
                'Pitched armchairs, wood-frame accent chairs (with optional ottoman), and reclined outdoor teak chaise loungers.',
            tags: ['lounge', 'armchair', 'accent chair', 'chaise', 'ottoman', 'balcony'],
            orbit: {theta: 35, phi: 20, zoom: 1.24},
            variants: [
              {
                label: 'Wood-Frame Accent Chair + Ottoman',
                code: wrapScene([
                  'const g = new THREE.Furniture.LoungeChairGeometry({',
                  '  type: "accent", arms: "wood-open", legs: "tapered", ottoman: true, throwPillow: true',
                  '});',
                  'const chair = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  upholstery: "boucle-cream", wood: "white-oak", accent_fabric: "velvet-terracotta"',
                  '}));',
                  'scene.add(chair);',
                ]),
              },
              {
                label: 'Outdoor Teak Chaise Lounger',
                code: wrapScene([
                  'const g = new THREE.Furniture.LoungeChairGeometry({',
                  '  type: "chaise", reclineDeg: 35',
                  '});',
                  'const chaise = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  wood: "teak", upholstery: "linen-white", accent_fabric: "velvet-sage"',
                  '}));',
                  'scene.add(chaise);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-bed',
            domain: 'furniture',
            ctor: 'BedGeometry',
            summary:
                'Twin through Cal-King beds with platform, panel, upholstered & canopy frames, 6 headboards, and articulated bedding.',
            tags: ['bed', 'bedroom', 'platform', 'canopy', 'headboard', 'mattress'],
            orbit: {theta: 34, phi: 24, zoom: 1.25},
            variants: [
              {
                label: 'Queen Slatted Platform Bed',
                code: wrapScene([
                  'const g = new THREE.Furniture.BedGeometry({',
                  '  size: "queen", frame: "platform", headboard: "slatted", legs: "recessed", bedding: true, pillows: 2, bolster: true, throwBlanket: true',
                  '});',
                  'const bed = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  wood: "white-oak", bedding: "linen-white", accent_fabric: "velvet-sage"',
                  '}));',
                  'scene.add(bed);',
                ]),
              },
              {
                label: 'King Canopy Wingback Bed',
                code: wrapScene([
                  'const g = new THREE.Furniture.BedGeometry({',
                  '  size: "king", frame: "canopy", headboard: "wingback", legs: "straight", bedding: true, pillows: 4',
                  '});',
                  'const bed = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  wood: "walnut", upholstery: "linen-oat", bedding: "linen-white", accent_fabric: "velvet-terracotta"',
                  '}));',
                  'scene.add(bed);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-nightstand',
            domain: 'furniture',
            ctor: 'NightstandGeometry',
            summary:
                'Bedside tables with drawer, shelf & door storage, stylized fronts, hardware, and a top frame for lamp attachment.',
            tags: ['nightstand', 'bedside', 'bedroom', 'drawer', 'table'],
            orbit: {theta: 30, phi: 20, zoom: 1.24},
            variants: [
              {
                label: 'Two-Drawer Oak Nightstand',
                code: wrapScene([
                  'const g = new THREE.Furniture.NightstandGeometry({',
                  '  storage: "two-drawer", base: "tapered-legs", frontStyle: "fluted", hardware: "bar"',
                  '});',
                  'const ns = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  wood: "white-oak", top: "honed-marble", hardware: "brushed-brass"',
                  '}));',
                  'scene.add(ns);',
                ]),
              },
              {
                label: 'Drawer + Open Shelf Nightstand',
                code: wrapScene([
                  'const g = new THREE.Furniture.NightstandGeometry({',
                  '  storage: "drawer-shelf", base: "sled", frontStyle: "recessed-pull"',
                  '});',
                  'const ns = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  wood: "maple-interior", top: "white-oak", metal: "brushed-nickel"',
                  '}));',
                  'scene.add(ns);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-table',
            domain: 'furniture',
            ctor: 'TableGeometry',
            summary:
                'Dining, coffee, side & console tables combining 4 top shapes, 4 edge profiles, and 7 base styles with architectural clearance.',
            tags: ['table', 'dining table', 'coffee table', 'side table', 'pedestal', 'trestle'],
            orbit: {theta: 32, phi: 22, zoom: 1.24},
            variants: [
              {
                label: 'Walnut Tapered-Leg Dining Table',
                code: wrapScene([
                  'const g = new THREE.Furniture.TableGeometry({',
                  '  width: 1.9, depth: 0.96, height: 0.75, topShape: "rectangle", base: "tapered-leg", apron: true',
                  '});',
                  'const tbl = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  top: "walnut", wood: "walnut"',
                  '}));',
                  'scene.add(tbl);',
                ]),
              },
              {
                label: 'Oval Marble Pedestal Coffee Table',
                code: wrapScene([
                  'const g = new THREE.Furniture.TableGeometry({',
                  '  width: 1.3, depth: 0.7, height: 0.4, topShape: "oval", base: "pedestal"',
                  '});',
                  'const tbl = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  top: "honed-marble", wood: "white-oak"',
                  '}));',
                  'scene.add(tbl);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-chair',
            domain: 'furniture',
            ctor: 'ChairGeometry',
            summary:
                'Dining side chairs (crest, spindle, wishbone, cantilever) and ergonomic swivel/caster-5star desk chairs.',
            tags: ['chair', 'dining chair', 'desk chair', 'office', 'wishbone', 'swivel'],
            orbit: {theta: 34, phi: 20, zoom: 1.24},
            variants: [
              {
                label: 'Oak Wishbone Dining Chair',
                code: wrapScene([
                  'const g = new THREE.Furniture.ChairGeometry({',
                  '  base: "tapered-leg", back: "wishbone", seat: "upholstered"',
                  '});',
                  'const chair = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  wood: "white-oak", upholstery: "linen-oat"',
                  '}));',
                  'scene.add(chair);',
                ]),
              },
              {
                label: '5-Star Ergonomic Desk Chair',
                code: wrapScene([
                  'const g = new THREE.Furniture.ChairGeometry({',
                  '  base: "caster-5star", back: "mesh", arms: "t-arm", seat: "upholstered"',
                  '});',
                  'const chair = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  metal: "brushed-nickel", upholstery: "wool-taupe"',
                  '}));',
                  'scene.add(chair);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-desk',
            domain: 'furniture',
            ctor: 'DeskGeometry',
            summary:
                'Home-office and executive desks across 8 base types (panel, pedestal, trestle, standing) with drawers, grommet & L-return.',
            tags: ['desk', 'office', 'study', 'standing desk', 'workstation'],
            orbit: {theta: 32, phi: 22, zoom: 1.24},
            variants: [
              {
                label: 'Oak Panel-Leg Desk',
                code: wrapScene([
                  'const g = new THREE.Furniture.DeskGeometry({',
                  '  width: 1.5, depth: 0.74, height: 0.75, base: "panel", drawers: 2, grommet: true',
                  '});',
                  'const desk = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  top: "white-oak", wood: "maple-interior", metal: "brushed-brass"',
                  '}));',
                  'scene.add(desk);',
                ]),
              },
              {
                label: 'Height-Adjustable Standing Desk',
                code: wrapScene([
                  'const g = new THREE.Furniture.DeskGeometry({',
                  '  width: 1.6, depth: 0.76, height: 1.04, base: "standing", grommet: true',
                  '});',
                  'const desk = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  top: "white-oak", metal: "brushed-nickel"',
                  '}));',
                  'scene.add(desk);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-stool',
            domain: 'furniture',
            ctor: 'StoolGeometry',
            summary:
                'Counter, bar & low stools with pedestal, leg & sled bases, round/saddle/square seats, backrest lip, and footrest ring.',
            tags: ['stool', 'counter stool', 'bar stool', 'kitchen island'],
            orbit: {theta: 32, phi: 18, zoom: 1.24},
            variants: [
              {
                label: 'Pedestal Counter Stool',
                code: wrapScene([
                  'const g = new THREE.Furniture.StoolGeometry({',
                  '  height: 0.66, base: "pedestal", seatShape: "round", back: "low", footrest: "ring", cushion: true',
                  '});',
                  'const stool = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  metal: "brushed-nickel", upholstery: "cognac-leather"',
                  '}));',
                  'scene.add(stool);',
                ]),
              },
              {
                label: 'Oak Saddle Bar Stool',
                code: wrapScene([
                  'const g = new THREE.Furniture.StoolGeometry({',
                  '  height: 0.76, base: "tapered-leg", seatShape: "saddle", back: "none", footrest: "rail", cushion: false',
                  '});',
                  'const stool = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  wood: "white-oak"',
                  '}));',
                  'scene.add(stool);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-credenza',
            domain: 'furniture',
            ctor: 'CredenzaGeometry',
            summary:
                '2–6 bay credenzas & media consoles with doors, drawers, open shelves, fluted/shaker/glass fronts, and interactive rig support.',
            tags: ['credenza', 'sideboard', 'media console', 'storage', 'living room'],
            orbit: {theta: 28, phi: 18, zoom: 1.24},
            variants: [
              {
                label: 'Fluted Walnut + Marble Credenza',
                code: wrapScene([
                  'const g = new THREE.Furniture.CredenzaGeometry({',
                  '  width: 1.8, depth: 0.46, height: 0.76, bays: 3, layout: "doors", base: "tapered-legs", frontStyle: "fluted", hardware: "bar"',
                  '});',
                  'const cred = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  wood: "walnut", top: "honed-marble", hardware: "brushed-brass"',
                  '}));',
                  'scene.add(cred);',
                ]),
              },
              {
                label: 'Glass-Door Media Console',
                code: wrapScene([
                  'const g = new THREE.Furniture.CredenzaGeometry({',
                  '  width: 1.9, depth: 0.45, height: 0.68, bays: 3, layout: "doors-open-shelf", base: "sled", frontStyle: "glass", hardware: "knob"',
                  '});',
                  'const cred = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  wood: "white-oak", top: "white-oak", metal: "brushed-nickel", hardware: "brushed-brass"',
                  '}));',
                  'scene.add(cred);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-rug',
            domain: 'furniture',
            ctor: 'RugGeometry',
            summary:
                'Grounded walkable beveled area rugs in rectangle, round, oval & runner shapes with optional contrasting border and fringe.',
            tags: ['rug', 'carpet', 'runner', 'textile', 'walkable'],
            orbit: {theta: 28, phi: 42, zoom: 1.24},
            variants: [
              {
                label: 'Bordered Wool Area Rug',
                code: wrapScene([
                  'const g = new THREE.Furniture.RugGeometry({',
                  '  width: 2.6, depth: 1.8, shape: "rectangle", border: true, fringe: true',
                  '});',
                  'const rug = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  rug: "wool-taupe", rug_border: "linen-white"',
                  '}));',
                  'scene.add(rug);',
                ]),
              },
              {
                label: 'Round Woven Rug',
                code: wrapScene([
                  'const g = new THREE.Furniture.RugGeometry({',
                  '  width: 2.0, depth: 2.0, shape: "round", border: true',
                  '});',
                  'const rug = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  rug: "canvas-sand", rug_border: "velvet-sage"',
                  '}));',
                  'scene.add(rug);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-lamp',
            domain: 'furniture',
            ctor: 'LampGeometry',
            summary:
                'Freestanding table, floor, arc & desk lamps with 7 shade silhouettes, 5 base types, and switchable createLampGroup PointLight.',
            tags: ['lamp', 'table lamp', 'floor lamp', 'arc lamp', 'lantern', 'lighting'],
            orbit: {theta: 32, phi: 18, zoom: 1.24},
            variants: [
              {
                label: 'Terracotta Ceramic Table Lamp',
                code: wrapScene([
                  'const g = new THREE.Furniture.LampGeometry({',
                  '  mount: "table", shade: "drum", base: "ceramic-vase", lit: true',
                  '});',
                  'const lamp = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  ceramic: "terracotta", metal: "brushed-brass", shade: "washi-paper"',
                  '}));',
                  'scene.add(lamp);',
                ]),
              },
              {
                label: 'Arc Floor Lamp',
                code: wrapScene([
                  'const g = new THREE.Furniture.LampGeometry({',
                  '  mount: "arc", shade: "dome", lit: true',
                  '});',
                  'const lamp = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  ceramic: "honed-marble", metal: "brushed-brass"',
                  '}));',
                  'scene.add(lamp);',
                ]),
              },
            ],
          },
          {
            slug: 'furniture-planter',
            domain: 'furniture',
            ctor: 'PlanterGeometry',
            summary:
                'Container-only planters (cylinder, tapered, bowl, cube, trough, fluted) with stands, soil disc & plantMount frame delegating foliage to THREE.Landscape.',
            tags: ['planter', 'pot', 'ceramic', 'plant', 'biophilia'],
            orbit: {theta: 32, phi: 22, zoom: 1.24},
            variants: [
              {
                label: 'Fluted Ceramic Planter on Oak Stand',
                code: wrapScene([
                  'const g = new THREE.Furniture.PlanterGeometry({',
                  '  diameter: 0.4, height: 0.42, shape: "fluted", stand: "wood-cross", soil: true',
                  '});',
                  'const pot = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  ceramic: "porcelain-matte-white", wood: "white-oak"',
                  '}));',
                  'scene.add(pot);',
                ]),
              },
              {
                label: 'Terrazzo Tapered Planter + Saucer',
                code: wrapScene([
                  'const g = new THREE.Furniture.PlanterGeometry({',
                  '  diameter: 0.42, height: 0.44, shape: "tapered", saucer: true, soil: true',
                  '});',
                  'const pot = new THREE.Mesh(g, THREE.Furniture.materials(g, {',
                  '  ceramic: "terrazzo"',
                  '}));',
                  'scene.add(pot);',
                ]),
              },
            ],
          },
        ];

function thumbFile(slug, variantIdx) {
  return (!variantIdx || variantIdx === 0 ? slug : slug + '-v' + variantIdx) +
      '.webp';
}

return {
  DOMAINS,
  ITEMS,
  thumbFile,
};
});
