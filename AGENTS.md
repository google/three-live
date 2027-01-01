<!--
Copyright 2026 Google LLC

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
-->

# AGENTS.md — Three-Live Guide for Coding Agents

This file provides high-signal context, architectural invariants, and authoring rules for AI coding assistants working in or building with the `three-live` repository.

- **Building 3D / XR scenes or apps?** Read [`skills/three-live-authoring/SKILL.md`](skills/three-live-authoring/SKILL.md) and [`docs/llm-guide.md`](docs/llm-guide.md).
- **Building dimension-accurate buildings from 2D architectural PDFs / CAD drawings?** Read [`skills/three-live-architecture/SKILL.md`](skills/three-live-architecture/SKILL.md).
- **Converting URDF/MJCF robots or replaying ROS 2 / `safari_sdk` MCAP recordings?** Read [`skills/three-live-robotics/SKILL.md`](skills/three-live-robotics/SKILL.md) and [`docs/robotics.md`](docs/robotics.md).
- **Adding or modifying engine features / plugins?** Read [`skills/three-live-plugin-dev/SKILL.md`](skills/three-live-plugin-dev/SKILL.md).

---

## 1. Component & Package Selection

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Goal | Surface | npm Import | Script Bundle |
| :--- | :--- | :--- | :--- |
| `.glb` / `.usdz` 3D viewer + 1-tap AR handoff (no scripting) | `<three-live>` | `three-live/viewer` | `three-live-viewer.min.js` |
| Procedural `<script type="text/three">` (real Three.js `r171`) + `InstancedMesh` + `KHR_interactivity` + AR | `<three-live>` | `three-live` | `three-live.min.js` |
| Add-on: `KHR_interactivity` VM, `lod`, 3D hotspots, solid section caps (`ThreeJsView` handles PBR Next, IBL, shadow maps, variants, decoders natively) | `<three-live>` | `three-live/studio` | `three-live-studio.min.js` |
| Add-on: 2D `Shape`/`ExtrudeGeometry`, 3D `SweepGeometry` (`join: 'miter'\|'bevel'`, `uvGenerator: 'world'`)/`HelixGeometry`/`LoftGeometry`, `PatternInstancer` arrays, 3D `CSG` BSP Booleans, 3D stroke-font `TextGeometry` | `<three-live>` | `three-live/cad` | `three-live-cad.min.js` |
| Domain Kit (a la carte): Parametric `THREE.Mechanical` gears, bevel gears, ISO bolts/nuts/washers, bearings, pillow blocks, couplers, springs | `<three-live>` / vanilla Three.js | `three-live/kits/mechanical` | `three-live-kit-mechanical.min.js` |
| Domain Kit (a la carte): Parametric `THREE.Architecture` walls, wall networks (`WallNetworkGeometry`), slabs, stairs, roofs, 10-style doors (incl. closet bypass & trimless) & 12-style windows, interactive door/window/elevator rigs, cable/baluster railings on polyline paths, columns, archways, recessed cove & linear-channel housings | `<three-live>` / vanilla Three.js | `three-live/kits/architecture` | `three-live-kit-architecture.min.js` |
| Domain Kit (a la carte): Parametric `THREE.Industrial` process pipes, valves, pumps, pallet racks, conveyors, ladders, catwalks, tanks | `<three-live>` / vanilla Three.js | `three-live/kits/industrial` | `three-live-kit-industrial.min.js` |
| Domain Kit (a la carte): Parametric `THREE.Science` molecules, protein ribbons, crystal lattices, isosurfaces, streamlines, callouts | `<three-live>` / vanilla Three.js | `three-live/kits/science` | `three-live-kit-science.min.js` |
| Domain Kit (a la carte): Parametric `THREE.Interior` cabinets, cabinet runs, vanities, showers, tubs, toilets, sinks, faucets, finish zones | `<three-live>` / vanilla Three.js | `three-live/kits/interior` | `three-live-kit-interior.min.js` |
| Domain Kit (a la carte): Parametric `THREE.Landscape` seeded trees, instanced plant patches, graded terrain, retaining walls, walkways, fences | `<three-live>` / vanilla Three.js | `three-live/kits/landscape` | `three-live-kit-landscape.min.js` |
| Domain Kit (a la carte): Parametric `THREE.Furniture` sofas, lounge chairs & chaises, beds, nightstands, tables, chairs, desks, stools, credenzas, walkable rugs, lamps, planters | `<three-live>` / vanilla Three.js | `three-live/kits/furniture` | `three-live-kit-furniture.min.js` |
| Domain Kits Roll-Up (a la carte): All 7 domain kits (`Mechanical`, `Architecture`, `Industrial`, `Science`, `Interior`, `Landscape`, `Furniture` + `THREE.Frames`) | `<three-live>` / vanilla Three.js | `three-live/kits` | `three-live-kits.min.js` |
| Add-on: `Box3`/`Sphere`, `CanvasTexture`, `Noise`, `Sprite`, 2D Curves (`SplineCurve`), Scene Helpers | `<three-live>` | `three-live/procedural` | `three-live-procedural.min.js` |
| Add-on: two-bone/FABRIK `IKSolver` (skinning, morph targets, and keyframe cross-fading are native in `ThreeJsView`) | `<three-live>` | `three-live/animation` | `three-live-animation.min.js` |
| Add-on: bring-your-own-LLM scene editing (`editScene()`, `undoEdit()`), Tap & Speak & Talk-to-Select | `<three-live>` | `three-live/ai` | `three-live-ai.min.js` |
| Sandbox untrusted / AI-generated Three.js inside your own Three.js app (no `<three-live>`): `ThreeLiveSandbox`, `compileToThree`, `KHR_interactivity` (node edits: `three-live/sandbox/edits`) | Host JS | `three-live/sandbox` | `three-live-sandbox.min.js` + `three-live-sandbox-engine.min.js` (Worker) |
| Bring-your-own-LLM editing of sandboxed scenes in your own Three.js / R3F app: `createAIEditableSession`, `editScene`, `undoEdit` | Host JS | `three-live/sandbox/ai` | `three-live-sandbox-ai.min.js` |
| Same, inside a React Three Fiber `<Canvas>`: `useSandboxedScene`, `<SandboxedScene>` | React | `three-live/r3f` | `three-live-r3f.min.js` |
| Add-on (a la carte): first-person walkthrough navigation (`navigation="walkthrough\|fly"`, damped WASD, `walk-fov`, named camera bookmarks, click-to-glide ring, gravity, jump, crouch, free-flight, `KHR_interactivity` interaction, moving-platform riding) | `<three-live>` | `three-live/walkthrough` | `three-live-walkthrough.min.js` |
| Add-on (a la carte): cross-platform adaptive-subdivision vertex AO baking (`THREE.AOBaker`) | `<three-live>` | `three-live/lighting` | `three-live-lighting.min.js` |
| Add-on: opt-in Loop-Free `THREE.TSL` & `MeshStandardNodeMaterial` compiler (`extras.tsl` -> GLSL/WGSL/USDZ) | `<three-live>` | `three-live/tsl` | `three-live-tsl.min.js` |
| Add-on (a la carte): domain-agnostic named layer visibility & soloing (`layers-ui`, `hidden-layers`, `solo-layer`) | `<three-live>` | `three-live/layers` | `three-live-layers.min.js` |
| Add-on (a la carte): articulated URDF/MJCF robot FK, sliders (`robotics-ui`), frames (`robotics-frames`), and deterministic `.tlrec` / embedded-GLB recording replay (`robotics-recording`, `robotics-replay-ui`; 0 B in core bundles) | `<three-live>` | `three-live/robotics` | `three-live-robotics.min.js` |
| Add-on (a la carte): ergonomic section-plane controller & UI (`section-axis`, `section-offset`, `section-ui`) | `<three-live>` | `three-live/section` | `three-live-section.min.js` |
| Experimental: many copies of a few GLB models at positions the host passes each frame (`PrefabRenderer` on Android and iOS; [`docs/prefabs.md`](docs/prefabs.md)) | `PrefabView` (not `<three-live>`) | `three-live/prefabs` | `three-live-prefabs.min.js` |
| Full 3D viewer + real Three.js `r171` + studio + CAD/CSG/Text + procedural + animation + IK + AI + TSL (domain kits, edits, walkthrough, lighting, layers & section excluded) | `<three-live>` | `three-live/full` | `three-live-full.min.js` |
| Self-contained host-JS compiler bundle (`ThreeEngine.{compileToGLB, compileToUSDZ, glbToUSDZ, aiCall}` + `THREE.AOBaker` + optional `__three_live_host__` v1 native kernels) | Host JS VM | `three-live/compiler-bundle` | `three-live-compiler-bundle.min.js` |
| Add-on: 6DoF WebXR engine, spatial traits (`grab`, `scale`, `billboard`, `anchor`), `<div slot="spatial">`, `<xr-anchor>`, and mobile AR bridge (pair with `three-live`, `three-live/viewer`, or `three-live/full`) | `<three-live>` | `three-live/xr-engine` | `three-live-xr.min.js` |
| Add-on: hardware XR depth occlusion, heightfield physics, 25-joint hands, simulator, WebMCP | `<three-live>` | `three-live/xr-sensors` | `three-live-xr-sensors.min.js` |
| Add-on bundle with all 15 modular spatial UX, world, splat, audio & AI plugins | `<three-live>` | `three-live/spatial` | `three-live-spatial.min.js` |
| Add-on bundle with the 6 simulation plugins (character, agents, rigid-body/joints, hit zones, objectives, audio) | `<three-live>` | `three-live/sim` | `three-live-sim.min.js` |
| Add-on: opt-in WebGPU Gaussian Splatting compute & `drawIndirect` render accelerator | `<three-live>` | `three-live/splat-webgpu` | `three-live-splat-webgpu.min.js` |
<!-- mdformat on -->

Internal CI gzip ceilings are enforced in `scripts/build.js` (`reportSizes()`) as regression guardrails; do not duplicate size numbers into public docs or demo pages.

---

## 2. Scene Authoring Golden Rules (`<script type="text/three">`)

1.  **Declare host `capabilities` explicitly:** All sensitive capabilities
    (`scripts`, `network`, `remote_content`, `camera`, `microphone`, `sensors`,
    `storage`, `ai`, `external_handoff`) default to **off** on Web
    (`ThreeLiveCapabilities` on Android/iOS defaults to `scripts = true` and all
    other capabilities `false`). Set `capabilities="scripts"` (or legacy
    `allow-client-scripts`) for pure procedural `<script type="text/three">`,
    `capabilities="viewer"` for remote `.glb`/`.usdz` + AR handoff, or scoped
    combinations such as
    `capabilities="scripts ai network:https@https://your-backend.example"`.
    `three-live-cli validate <file>.html` warns with `TL401`/`TL403` when
    required capabilities are missing.
2. **Use pre-injected globals (real headless Three.js `r171`):** Inside `<script type="text/three">`, `THREE` (real headless Three.js `r171` via `three-headless.ts` + `three-sandbox-wrappers.ts`, with strict `TL110`–`TL114` diagnostics, `TL210`/`TL211` domain-kit option/enum validation, and `TL201`/`TL202` `userData.xr` trait validation instead of silent drops) and `scene` (`new THREE.Scene()`) are already defined in the isolated Worker sandbox. Add nodes via `scene.add(mesh)`.
3. **Prefer declarative scenes over render loops:** Standard LLM boilerplate (`new THREE.WebGLRenderer()` + `renderer.render(scene, camera)` + `requestAnimationFrame`), static `THREE.OrbitControls` constraints (lowered losslessly with `TL115` to `scenes[0].extras.threeLive.cameraOptions` + oriented glTF camera), and `THREE.EffectComposer` + `THREE.RenderPass` + `THREE.UnrealBloomPass` (lowered losslessly with `TL115` to `scenes[0].extras.xr.bloom`) are captured safely by the headless compiler. Non-lowerable browser-only APIs (`OrbitControls.addEventListener` / `listenToKeyEvents` / `saveState`, arbitrary `EffectComposer` passes such as `ShaderPass`, `TrackballControls`, `GLTFLoader`, `PMREMGenerator`, remote `TextureLoader.load(url)`, `AudioListener`, `renderer.setRenderTarget()`) throw actionable `TL111` errors (and unknown `THREE.*` properties throw `TL110` with typo suggestions). Load external `.glb` models via `<three-live src="...">` or `<xr-anchor src="...">`.
4. **Use canonical `mesh.userData.xr` traits:** Attach spatial behaviors using the structured `userData.xr` object (serialized identically to WebXR, glTF `ANDROID_xr_scenecore`, and USDZ `customData`):

    ```js
    mesh.userData.xr = {
      grab: '2-hand', // '1-hand' | '2-hand' | true
      scale: { min: 0.25, max: 3.0 },
      billboard: 'capsule', // 'capsule' | 'cylindrical' | 'spherical' | true
      follow: { mode: 'head', lazy: true, distance: 1.2, deadzoneDeg: 15, stiffness: 6 },
      anchor: { target: 'table', id: 'turbine-1', persist: true }, // string or { target?, id?, persist? }
      physics: { body: 'dynamic', shape: 'box', mass: 1.5, restitution: 0.5, friction: 0.6 }, // 'dynamic' | 'static' | 'kinematic' or PhysicsBodyOptions (also userData.xr.rigidBody)
      joint: { type: 'hinge', target: 'DoorFrame', anchor: [-0.4, 0, 0], axis: 'y', limits: [-90, 90], stiffness: 0, damping: 0.5 }, // 'hinge' | 'slider' | 'spring' | 'ball'
      orbit: { target: [0, 1, -1], radius: 0.4, speed: 0.8, height: 0.1, faceCenter: true },
      handles: { rotateAxis: 'y', minScale: 0.2, maxScale: 4.0 },
      dimensions: { unit: 'cm', axes: ['x', 'y', 'z'], color: '#38bdf8', showOnSelect: false },
      snapTo: { grid: 0.05, angleDeg: 15, surface: 'floor', socketTag: 'dock', radius: 0.15 },
      snapSocket: { tag: 'dock', radius: 0.15, alignRotation: true, highlightColor: '#22c55e' },
      gaze: { dwellMs: 1200, action: 'select', repeat: false },
      explode: { direction: [0, 1, 0], distance: 0.35, layer: 2, leaderLine: true },
      navigable: 'walkable', // true | 'walkable' | 'blocked'
      // interact: 'door' | 'window' | 'drawer' | 'elevator' (walkthrough rig kind; kit rigs set it)
      sync: true, // multi-user shared-room sync (default true on grabbable nodes)
      particles: { preset: 'sparks', count: 300, area: [2, 2, 2], speed: 1.0 },
      holdToAsk: { prompt: 'What is this component?', holdMs: 600 },
      worldUnderstanding: { planes: true, meshes: false, reticle: true },
      splatUrl: 'https://example.com/capture.spz',
      audioEmitter: { preset: 'hum', volume: 0.7, loop: true, distanceModel: 'inverse', refDistance: 1.0, maxDistance: 15.0, coneInnerAngle: 90, coneOuterAngle: 180, coneOuterGain: 0.25 },
      audio: { src: 'https://example.com/chime.mp3', refDistance: 1.0, loop: false },
      character: { mode: 'third-person', speed: 4.5, jumpVelocity: 5.5, radius: 0.35, height: 1.6 },
      agent: { behavior: 'patrol', speed: 2.2, waypoints: [[-2, 0, -2], [2, 0, -2]], alertBehavior: 'chase' },
      integrity: { max: 100, group: 'hazard', scoreValue: 25, removeOnDeplete: true },
      zone: { shape: 'cylinder', radius: 1.2, height: 2.0, action: 'checkpoint', color: '#22c55e' },
      spawner: { template: 'DroneTemplate', intervalSec: 4, maxActive: 4, maxTotal: 12 },
      objective: { id: 'step-1', label: 'Reach checkpoint', type: 'reach', points: 50, order: 1 },
      audioCues: { onHit: 'thud', onDeplete: 'buzz', onObjective: 'chime', onScenarioPass: 'sweep' },
      bloom: { strength: 1.4, threshold: 0.75, radius: 0.5 }, // HDR emissive bloom (or host `bloom` attr)
      outline: { color: '#38bdf8', thickness: 0.03 }, // inverted-hull or screen-space silhouette outline
      ik: { root: 'Shoulder', mid: 'Forearm', effector: 'WristEffector', target: 'GripperTarget', pole: 'ElbowPole' }, // 2-bone / FABRIK IK
      lod: { distances: [0, 5, 12], ratios: [1.0, 0.4, 0.15], cullDistance: 30, hysteresis: 0.05 }, // distance-based LOD & mesh decimation
      text: { text: '3D Label', size: 0.18, depth: 0.04, bevelEnabled: true }, // 3D extruded vector text trait
    };
    ```
5.  **Procedural CAD, Instancing & IK Helpers (`THREE` in
    `<script type="text/three">`):**

    -   **2D Shapes, 3D Sweeps, Helices & Lofts:** `new THREE.BoxGeometry(w, h,
        d, { uvGenerator: 'world' })` (1:1 world-meter face UVs),
        `new THREE.Shape()`,
        `shape.moveTo/lineTo/quadraticCurveTo/bezierCurveTo/absarc()`,
        `shape.holes.push(holePath)`, `new THREE.ExtrudeGeometry(shape, { depth,
        bevelEnabled, bevelThickness, bevelSize, bevelSegments, extrudePath,
        uvGenerator: 'world' })` (`'world'` = 1:1 meter UVs matching
        `THREE.Architecture.WallGeometry`; default `'bbox'`),
        `new THREE.SweepGeometry(shape, pathOrOptions)`,
        `new THREE.HelixGeometry({ radius, height, turns, wireRadius, shape })`,
        `new THREE.LoftGeometry(stations, { steps, interpolation, path, openTop,
        wallThickness })` (`wallThickness` shells a hollow vessel only with
        `openTop: true`; station `shape.holes` are ignored).
    -   **CSG Booleans:** `THREE.CSG.union(meshA, meshB)`,
        `THREE.CSG.subtract(meshA, meshB)`, `THREE.CSG.intersect(meshA, meshB)`
        (returns a new `THREE.Mesh` with normals; polygon soup, not guaranteed
        manifold).
    -   **3D Extruded Text:** `new THREE.TextGeometry('HELLO', { size: 0.3,
        depth: 0.06, bevelEnabled: true })` (built-in stroke/contour vector
        font).
    -   **A La Carte Parametric Domain Kits (`three-live-kits.min.js` or
        `three-live-kit-<domain>.min.js`, built into CLI/MCP; excluded from
        `*-full.min.js`; request them inside the browser sandbox with
        `kits="architecture"` / `kits="all"` on `<three-live>`):** 57 watertight 2-manifold geometries across 5
        canonical industry namespaces (zero aliases, zero root `THREE.*` leaks):
        -   `THREE.Mechanical` (15): `SpurGearGeometry`, `BevelGearGeometry`,
            `InternalRingGearGeometry`, `RackGeometry`, `PulleyGeometry`
            (`v-belt`, `flat`, `timing`), `BoltGeometry`, `NutGeometry`,
            `WasherGeometry`, `ShaftGeometry`, `ShaftCouplerGeometry`
            (`jaw-spider`, `rigid-clamp`), `BearingGeometry`,
            `PillowBlockGeometry`, `HelicalSpringGeometry`,
            `FlangePlateGeometry`, `ProfileExtrusionGeometry` (`i-beam`,
            `c-channel`, `l-angle`, `t-slot`, `rect-tube`, `round-tube`,
            `hex-bar`), `metricFastener('M8x25')`, `gearMeshDistance(g1, g2)`.
        -   `THREE.Architecture` (9): `WallGeometry` (rectangular, semicircular,
            segmental, pointed Gothic `openings`, `baseboardSide` / `corniceSide`
            `'both' | 'front' | 'back'`, segmented baseboards;
            material groups `0` front/exterior, `1` back/interior, `2` trim;
            pass a 3-entry `Material[]`), `SlabGeometry` (rect stairwell &
            circular skylight shaft openings; groups `0` top, `1` soffit, `2`
            edges), `StaircaseGeometry` (`straight`, `l-shape`, `u-shape`,
            `spiral` with `turn`), `RoofGeometry` (`gable`, `hip`, `shed`,
            `mansard`, `gambrel`, `flat-parapet` with `openSides`; groups `0`
            weather surface, `1` soffit, `2` fascia / gable ends), `DoorGeometry`
            (10 leaf styles, 6 operations `swing` / `slider` / `barn` / `pocket` /
            `bifold` / `bypass` (2-3 panel closet, top track + floor guide),
            `trimless` (no casing, flush 12.5 mm jamb return across `frameDepth`, pocket split-jamb slot), `returnGrille`,
            handles `lever` / `knob` / `push-bar` / `pull` / `edge-pull` /
            `recessed-pull` defaulting by operation, `splitFrame` group `3`
            interior finish; `part: 'frame' | 'leaves'` +
            `leafIndex` split rigs, hinge / slide metadata on
            `geometry.userData.leaves`), `createDoorGroup(options, materials)`
            (frame mesh + `KHR_interactivity` leaf pivot groups; `frameMaterial`,
            `{ frame, leaf }` or two-finish `{ extFrame, intFrame, glass }`
            materials, `linkedLeaves`, initial `openFraction`),
            `WindowGeometry` (12 styles incl. `single-hung`, `double-hung`,
            `slider` `OX`/`XO`/`XOX`/`OXXO`, `casement`, `awning`, `hopper`,
            `round` oculus, butt-glazed `corner-90` with `returnWidth`;
            `splitFrame` clad finish),
            `createWindowGroup(options, materials)` (frame mesh + `KHR_interactivity`
            sash pivots for casement, single/double-hung, slider, awning & hopper;
            `{ extFrame, intFrame }` clad materials),
            `createElevatorGroup(options, materials)` (optional shaft rails & hall
            call buttons + walkable moving cab `<name>_cab` + linked sliding doors +
            multi-floor `floors: [...]` buttons wired to `KHR_interactivity`),
            `RailingGeometry` (`baluster`, `horizontal-bar`, `panel`, `cable`;
            `path: [[x, y, z], ...]` follows sloped stairs & curved walls),
            `createRecessedCove({ profile: 'slot' | 'shelf' | 'recessed-led' })` /
            `createRecessedLinearChannel(options)` (ceiling housings above
            `y = 0`; `geometry.userData.cutout` is a `SlabGeometry` opening rect),
            `ColumnGeometry`, `ArchwayGeometry`, `codeStairSpec(rise)`.
        -   `THREE.Industrial` (10): `PipeRunGeometry` (`size: 'DN50'`, 3D
            `waypoints` + bent elbows + flanges; frames `inlet`/`outlet`),
            `PipeFittingGeometry` (`elbow-90`, `elbow-45`, `tee`, `cross`,
            `reducer`, `eccentric-reducer`, `cap`), `ValveGeometry`
            (`gate-handwheel`, `ball-lever`, `butterfly`, `pneumatic-control`,
            `check`; frames `inlet`/`outlet`/`actuator`),
            `CentrifugalPumpGeometry` (`suctionSize`, `dischargeSize`; frames
            `suction` (-X) / `discharge` (+Y) / `base`), `PalletRackGeometry`,
            `ConveyorGeometry` (`roller` | `belt`, flat or inclined, side guides;
            `height` = conveying surface), `IndustrialLadderGeometry`,
            `CatwalkPlatformGeometry`, `SafetyBarrierGeometry`,
            `StorageTankGeometry` (`vertical-dished`, `horizontal-saddle`,
            `cone-hopper`, `flat-api650`; frames `base` + vertical-tank
            `outlet`/`inlet`, `nozzles: true` adds flanged process nozzles),
            `nominalPipeSpec('DN100')`. Route pipes between frames with
            `THREE.Frames.getFrames` / `THREE.Frames.attach`.
        -   `THREE.Science` (14): `MoleculeGeometry` (44 IUPAC elements, presets
            incl. `water`, `methane`, `benzene`, `cyclohexane`, `caffeine`,
            `co2`, `nh3`, `ethanol`), `RibbonGeometry` (continuous Richardson
            protein / polypeptide cartoon across `'coil'`, `'helix'`, and
            arrow-tipped `'sheet'` spans, plus `ribbonColorMap`),
            `CrystalLatticeGeometry` (`sc`, `bcc`, `fcc`, `hcp`, `diamond`,
            `graphene`, `nacl`, `perovskite` + custom Bravais `vectors`,
            `basis`, `vacancies`, and extruded `(hkl)` `millerPlanes`),
            `AtomicOrbitalGeometry` (`1s`..`3dxz` dual-phase lobes),
            `OpticalElementGeometry` (spherical lenses & prisms),
            `SurfacePlotGeometry`, `ParametricSurfaceGeometry`,
            `VectorFieldGeometry`, `IsoSurfaceGeometry` (Marching Tetrahedra 3D
            scalar fields & presets `gyroid`, `schwarz-p`, `schwarz-d`,
            `hydrogen-2p`, `hydrogen-3dz2`, `metaballs`), `StreamlineGeometry`
            (RK4 vector-field streamlines & presets `dipole`, `helmholtz`,
            `vortex-ring`, `lorenz`, `saddle`), `Axes3DGeometry`,
            `DoubleHelixGeometry`, `DashedLineGeometry`, `AngleArcGeometry`,
            `sampleColormap`, `colormapTexture`, `applyVertexColormap`,
            `elementSpec('C')`.
        -   `THREE.Interior` (9): `CabinetGeometry` (`base`, `upper`, `tall`,
            `island`; `slab`, `shaker`, `recessed`; explicit `fronts` + rect/oval
            countertop cutouts), `createCabinetGroup(options, materials)` (open-front
            carcass + `KHR_interactivity` pull-out 3D drawers & hinged cabinet doors),
            `CabinetRunGeometry`, `VanityGeometry` (`floor`,
            `floating`; single/double `undermount`/`vessel` + optional `mirror`),
            `ShowerEnclosureGeometry` (`alcove`, `corner`, `walkin`; curbed or
            curbless + recessed `niche`), `TubGeometry` (`alcove`,
            `freestanding`), `ToiletGeometry` (`standard`, `skirted`),
            `SinkGeometry`, `FaucetGeometry`, `FinishZoneGeometry` (wall-offset
            tile/backsplash panels with cutouts & tile UVs), `standardClearances()`.
        -   `THREE.Landscape` (6 + 2 helpers): `TreeGeometry` / `createTree`
            (seeded gnarled spline trunk with root flare, `habit: 'spreading' |
            'oval' | 'columnar' | 'conifer' | 'multi-stem' | 'palm'`, `lean`,
            `forkHeight`, `crown: {clearHeight?, prune?, clearZones?, leafSize?}`, instanced leaf sprigs/
            fronds, `detail`/`maxTriangles`, `userData.asset = {id: 'tree/<habit>',
            fit: 'contain', anchor: 'bottom'}`), `PlantGeometry` /
            `createPlantPatch` (`shrub`, `grass`, `fern`, `groundcover`, instanced
            over radius or polygon with optional `elevationFn`), `TerrainGeometry`
            (`heights`, `gradePoints`, `elevationFn`, walkable, perimeter earth
            skirt), `RetainingWallGeometry` (curved polyline wall with coping),
            `PathGeometry` (walkable sloped walkway/driveway with curbs & crown),
            `FenceGeometry` (`board`, `shiplap` with `orientation: 'horizontal' |
            'vertical'`, `picket`; `stepped` or `raked`, `postSide: 'center' |
            'back' | 'front'`, `postEmbedDepth`, `skirtHeight`), plus named-slot
            `THREE.Landscape.materials(geo, spec)`.
        -   `THREE.Furniture` (12 + 5 helpers): `SofaGeometry` (`straight`, `l-left`,
            `l-right`, `daybed`), `LoungeChairGeometry` (`armchair`, `accent`,
            `chaise` + optional `ottoman`), `BedGeometry` (`twin`..`cal-king`,
            `platform`/`panel`/`upholstered`/`canopy`, 6 headboards, bedding),
            `NightstandGeometry` (with `frames.top`), `TableGeometry` (dining/coffee/
            side/console via dimensions + `topShape` + 7 bases), `ChairGeometry`
            (dining + `swivel`/`caster-5star` desk chairs), `DeskGeometry` (8 bases
            + drawers + L-return), `StoolGeometry`, `CredenzaGeometry`, `RugGeometry`
            (walkable, border & fringe), `LampGeometry` (`table`/`floor`/`arc`/`desk`),
            `PlanterGeometry` (container only with `frames.plantMount`), plus
            `materials()` / `createMaterial()` / `FINISH_PRESETS` (shared with
            `THREE.Interior` + textiles/leathers), `createDiningSet` (instanced chairs),
            `createPlanter` (delegates foliage to `THREE.Landscape` when loaded, else
            emits `userData.asset` slot), `createLampGroup` (switchable `PointLight`),
            and `createCredenzaGroup` / `createNightstandGroup` (`KHR_interactivity`
            doors & drawers). Every piece is grounded at `y = 0` with `userData.frames`,
            `userData.clearance`, and `userData.asset = {id: 'furniture/<piece>', fit: 'contain', anchor: 'bottom'}`.
    -   **Pattern Arrays (no manual trig/matrix loops):**
        `THREE.PatternInstancer.linear(geo, mat, { count, step | span,
        direction, centered, rotationStep, scaleRange, colors })`,
        `.grid(geo, mat, { counts: [nx, ny, nz], spacing, checkerboard })`,
        `.circular(geo, mat, { count, radius, axis, startAngle, angleSpan,
        axialStep, alignRadial })`,
        `.alongCurve(geo, mat, { count, path, alignTangent })` (local +Z follows
        the tangent), or `new THREE.Pattern(geo, mat, { mode, ... })`; each
        returns an `InstancedMesh` (max 10,000 instances).
        `THREE.PatternInstancer.toGeometry(inst)` bakes it into one
        `BufferGeometry` (`<= 100,000` vertices), and
        `THREE.CSG.subtract(plate, inst)` accepts an `InstancedMesh` cutter.
    -   **GPU Instancing:** `const inst = new THREE.InstancedMesh(geo, mat,
        count); inst.setMatrixAt(i, mat4); inst.setColorAt(i, color);` (exports
        `EXT_mesh_gpu_instancing` and USDZ `PointInstancer`; the WebGL2 renderer
        draws each primitive with one `drawElementsInstanced`).
    -   **Inverse Kinematics:** `THREE.IKSolver.solveTwoBone(rootPos, midPos,
        effPos, targetPos, polePos)` and `THREE.IKSolver.solveFABRIK(positions,
        lengths, targetPos, iterations, tolerance)` (or declarative
        `userData.xr.ik`).
6.  **Use `mesh.userData.interactivity` for `KHR_interactivity` behavior
    graphs:**

    ```js
    mesh.userData.interactivity = {
     onSelect: [
       { action: 'toggleTransform', property: 'rotation', to: [0, 0.7071, 0, 0.7071], duration: 0.4 },
       { action: 'cycleMaterialColor', colors: [[0.2, 0.6, 1, 1], [1, 0.3, 0.5, 1]], duration: 0.25 },
     ],
    };
    ```
7.  **Respect sandbox quotas:** Max `1,000` meshes, `100,000` vertices,
    `300,000` indices, `16` textures (`2048x2048` max), `1 MiB` script size, and
    `3,000 ms` execution timeout.

---

## 3. Cross-Platform Architecture & 3-Target Parity Contract

Every procedural scene and `userData.xr` trait runs across **Web**, **Android**, and **iOS / visionOS**:

1.  **Canonical Trait Schema (`three-live/src/xr-trait-schema.ts` &
    `three-live/src/xr-sim-schema.ts`):**
    -   Single source of truth for normalizing and clamping `userData.xr` fields
        (`normalizeXRTraits()`, `normalizeXRSimTraits()`), emitting glTF
        `nodes[i].extras.xr` + `nodes[i].extensions.ANDROID_xr_scenecore`
        (`buildXRSceneCoreExtension()`), and flattening USDZ
        `customData = {dictionary xr = {...}}` (`flattenXRTraitsForUsd()`).
2. **Web Runtime (`three-live/src/`):**
    -   `<three-live>` (`three-live/src/three-live-element.ts`) and `ThreeView`
        (`three-live/src/three-view.ts`) provide WebGL2 PBR rendering,
        `EXT_mesh_gpu_instancing` (`drawElementsInstanced`), 5 tone-mapping
        curves (`neutral`, `aces`, `agx`, `reinhard`, `none`), built-in
        `EXT_meshopt_compression` decoding
        (`three-live/src/plugins/meshopt.ts`), `KHR_materials_variants`
        (`three-live/src/plugins/variants.ts`), HDR bloom & silhouette outlines
        (`three-live/src/plugins/postprocessing.ts`), analytical 2-bone & FABRIK
        IK (`three-live/src/plugins/ik.ts`), loop-free `THREE.TSL` &
        `MeshStandardNodeMaterial` (`three-live/src/tsl/` +
        `three-live/src/plugins/tsl.ts` compiling `extras.tsl` to WebGL2 GLSL ES
        300, WebGPU WGSL `GPURenderBundle`s, and USDZ `UsdShade` / MaterialX),
        Worker/iframe sandboxing, and plugin hooks (`three-live/src/plugin.ts`).
    -   The opt-in XR engine plugin (`three-live/src/xr/xr-plugin.ts`), the 15
        spatial plugins (`three-live/src/xr/plugins/index.ts`: `head-follow`,
        `manipulation-handles`, `world-understanding`, `gemini-live`,
        `spatial-paint`, `depth-particles`, `splat-loader` with 3D covariance +
        SH degree 1–3, `spatial-measure`, `magnetic-snap`, `gaze-dwell`,
        `exploded-view`, `persistent-anchors`, `spatial-locomotion`,
        `shared-room` with opt-in WebRTC voice signaling, `spatial-audio` with 8
        ambient loop presets and `KHR_audio_emitter`), and the 6
        `three-live/sim` simulation plugins (`three-live/src/xr/sim/index.ts`:
        `character-controller`, `steering-agents`, `rigid-body`, `hit-zones`,
        `objectives`, `synth-audio`) implement 6DoF WebXR, desktop simulation,
        and interactive scenarios on `<three-live>`.
3. **In-Process Rust Compiler (`compiler/`):**
    -   Embeds `compiler/assets/three-author-engine.min.js` inside an isolated
        Boa JS context with strict opcode/wall-clock watchdogs, outputting
        `.glb` (including `EXT_mesh_gpu_instancing`, `KHR_materials_variants`,
        `KHR_audio_emitter`, and validated `extras.tsl` SSA node graphs via
        `compiler/src/tsl.rs`) and `.usdz` (including `PointInstancer`,
        `VariantSets`, `SpatialAudio`, and `UsdShade` / MaterialX `NodeGraph`s)
        bytes via C FFI (`compiler/include/three_live_compiler.h`) and
        `three-live-cli`.
4.  **Native Mobile SDKs (`mobile/android-runtime/`, `mobile/android-kernels/`,
    `mobile/android/`, & `mobile/ios/`):**
    -   **Android (`mobile/android-runtime/src/main/java/com/google/threelive/`,
        `mobile/android/`, `mobile/android-kernels/`):** `ThreeCompiler.kt` +
        `ThreeCompilerBackend` SPI, `XRLiveSceneCoreHelper.kt`,
        `XRSpatialMath.kt`, `XRSpatialFeatures.kt` + modular feature controllers
        (`SpatialMeasure.kt`, `MagneticSnap.kt`, `GazeDwell.kt`,
        `ExplodedView.kt`, `PersistentAnchors.kt`, `SpatialLocomotion.kt`,
        `SharedRoom.kt`, `SpatialAudio.kt`, `IKSolver.kt`, `LodController.kt`),
        `XRSimWorld.kt` + simulation controllers (`CharacterController.kt`,
        `SteeringAgents.kt`, `RigidBodyPhysics.kt`, `HitZones.kt`,
        `Objectives.kt`, `SynthAudio.kt`, `XRSimParity.kt`,
        `XRSimRenderBridge.kt`), `TslMaterialCompiler.kt`,
        `XRLiveRuntimeSession.kt`, and `mobile/android-filament/`
        (`ThreeLiveFilamentRenderer.kt`, `TslFilamatBridge.kt`).
    -   **iOS & visionOS (`mobile/ios/Sources/ThreeLiveRuntime/`,
        `ThreeLiveKernels/`, `ThreeLiveCompilerNative/`,
        `ThreeLiveCompiler/`):** `ThreeCompiler.swift` + `ThreeCompilerBackend`
        SPI, `XRLiveRuntimeSession.swift`, `XRLiveRealityKitSession.swift`,
        `XRTslMaterialValidator.swift`, `XRSpatialRealityKitFeatures.swift` +
        modular feature controllers (`SpatialMeasure.swift`,
        `MagneticSnap.swift`, `GazeDwell.swift`, `ExplodedView.swift`,
        `PersistentAnchors.swift`, `SpatialLocomotion.swift`,
        `SharedRoom.swift`, `SpatialAudio.swift`, `IKSolver.swift`,
        `LodController.swift`), `XRSimWorld.swift` + simulation controllers
        (`CharacterController.swift`, `SteeringAgents.swift`,
        `RigidBodyPhysics.swift`, `HitZones.swift`, `Objectives.swift`,
        `SynthAudio.swift`, `XRSimRealityKitBridge.swift`), and
        `XRLiveRealityKit.swift`.

### Where code goes

**Platform-independent engine algorithms and simulation state belong in the shared Rust core. Platform integration, presentation and public API design belong in Kotlin and Swift. Web keeps a matching TypeScript version, unless sharing Rust through WASM proves better.**

Never write the same logic separately in Kotlin and Swift. That includes parsing, math, state machines, and file formats. Rust code lives in `compiler/src/`.

- **The mobile Rust library is `kernels`.** It's built without the JavaScript engine or `serde_json`, so modules it uses can't depend on them. `compiler/src/sim_core/` is the example to follow.
- **State that lasts between calls** uses `compiler/src/native_layer.rs`: the host holds a handle, owns one shared buffer, and makes one call per frame. `ThreeLiveNativeLayer.kt` explains when `@CriticalNative` and `@FastNative` are allowed. Register every JNI function in `native_jni.rs`, because Android 8 to 11 can't find annotated ones.
- **The core stays portable.** `sim_core` can't depend on Android, iOS, the JavaScript engine, or a renderer. CI also builds it for WebAssembly.
- **One physics engine per scene.** A scene uses either Three-Live's basic physics (`sim_core`) or, later, the simulation package's Rapier physics, never both. The one in use owns all movement, collisions, and time.
- **Shared tests** in `testdata/golden/` hold TypeScript and Rust to the same results. Add one for every new shared feature.
- **Existing Kotlin and Swift pairs** are moving to Rust module by module. Fix bugs in them on both platforms, but don't add features to them. `node scripts/check_mobile_file_pairs.mjs` runs in CI and fails when a new Kotlin and Swift file share a name. If the files only wrap Rust or a platform API, list them under `wrappers` in `scripts/mobile_file_pairs.json`.
- **Steering agents, spawners, objectives, and hits are frozen.** Make only critical fixes to them, and don't port them to Rust. In 3.0 they move to two optional packages (see [`docs/xr.md`](docs/xr.md#moving-to-optional-packages-in-30)).

**Parity Rule:** A new or changed trait in `three-live/src/xr-trait-schema.ts` needs
matching handling on Web (`three-live/src/xr/plugins/`), Android, and iOS/visionOS.
Read it in Rust for both mobile platforms where the feature already runs on Rust.
Keep the cross-platform trait and golden parity tests green.

---

## 4. Build, Test & Verification Commands

Run from the repository root:

```bash
# 1. Build all Web bundles + embedded Rust engine asset and verify size budgets
make web               # or: node scripts/build.js

# 2. Regenerate llms.txt and llms-full.txt after editing docs/ or skills/
node scripts/build_llms_txt.js

# 3. Run Web unit & sandbox security tests
make test-web          # or: node scripts/build.js --test

# 4. Run Rust compiler & GLB/USDZ parity tests
make test-rust         # or: cd compiler && cargo test

# 5. Run full Web + Rust test suite
make test

# 6. Verify optional robotics isolation, core FK/replay goldens, and Rust CLI
scripts/check_robotics_layers.sh
cargo test --locked -p three-live-robotics-core
cargo test --locked -p three-live-robotics-cli
cargo test --locked -p three-live-compiler --bin three-live-cli cli_joints
```

### 4.1 AI Agent Verification Loop (Closed-Loop CLI & MCP Server)

Whenever you author or modify a `<script type="text/three">` scene or `.html`
demo, verify it headlessly without a browser using `three-live-cli` (or connect
`three-live-cli mcp` as an MCP stdio server exposing `three_live_validate`,
`three_live_render`, `three_live_convert`, `three_live_sim`, `three_live_link`,
and the `three_live_gym_reset` / `three_live_gym_step` / `three_live_gym_close`
closed-loop agent gym):

```bash
# 1. Static + Spatial + A11y Linting (Structured JSON Diagnostics TL100-TL606)
three-live-cli validate scene.js --json

# 2. Visual Verification (2x2 Orthographic + Camera Contact Sheet with 1m Grid & AABB Annotations)
three-live-cli render scene.js -o preview.png --view=quad --grid --annotations

# 2b. Reference Matching (REFERENCE | RENDER | OVERLAY | SILHOUETTE DIFF + IoU/aspect JSON)
three-live-cli render scene.js -o compare.png --reference=photo.jpg --view=camera

# 2c. Closed-Loop Image-to-Scene Reconstruction with Visual Refinement (--visual-turns 0..5)
three-live-cli from-image photo.jpg -o scene.js --visual-turns 2 --render compare.png

# 3. Temporal & Interactive Verification (4-Frame Filmstrip PNG or Animated GIF89a)
three-live-cli render scene.js -o anim.png --frames=4 --duration=2.0 --trigger-select=crystal

# 3b. Robotics Posed & Recording Replay Verification (also via MCP `three_live_render` `joints`/`recording`/`time`)
three-live-cli render examples/robotics/assets/so101.glb --view=iso --joints shoulder_pan=0.7,elbow_flex=0.9 -o reach.png
three-live-cli render examples/robotics/assets/so101.glb --recording examples/robotics/assets/so101_pick_demo.tlrec --time=2.95 -o gap.png
three-live-cli render examples/robotics/assets/so101.glb --recording examples/robotics/assets/so101_pick_demo.tlrec --frames=12 --view=iso -o replay.gif

# 4. Headless 60Hz Scenario & KHR_interactivity Simulation
three-live-cli sim scene.js --duration=5.0 --actions='[{"at":0.5,"type":"select","target":"crystal"}]' --json

# 5. Agent Gym: play the scene step by step (act, observe, react; "gym" = reset/step environment, no ML)
three-live-cli gym reset level.js --session ep.json --watch Hero
three-live-cli gym step --session ep.json --ticks 30 --actions='[{"type":"moveCharacter","direction":[1,0,0]}]'

# 6. Model Context Protocol (MCP) JSON-RPC 2.0 Stdio Server
three-live-cli mcp
```

---

## 5. Security Invariants (Never Bypass)

- **Mandatory Sandboxing:** Procedural scripts must execute inside a dedicated Web Worker (`sandbox="worker"`) or opaque-origin iframe + Worker (`sandbox="iframe"`). Never evaluate author scripts in the host realm (`eval` / `new Function` on the main thread).
-   **Capability-Based Access Control:** Every sensitive runtime side effect
    (`scripts`, `network`, `remote_content`, `camera`, `microphone`, `sensors`,
    `storage`, `ai`, `external_handoff`) must pass `checkPluginCapability()`
    (Web) or `ThreeLiveCapabilities.check()` (Android/iOS) at the point of
    access, failing closed and emitting a sanitized `three-capability-denied` /
    `CapabilityDeniedEvent` without allowing `userData.xr.*` scene traits to
    self-escalate privileges.
-   **Safe URLs & Anchor IDs Only:** Media and splat URLs in traits must pass
    `safeMediaUrl()` (`https://` or clean relative paths without `..`,
    ``\`, ``%`, or protocol-relative `//`). Gemini Live and `shared-room`WebSocket endpoints must pass`isAllowedLiveUrl()`/`isAllowedRoomUrl()` (`wss://`, or `ws://`only on`localhost`/`127.0.0.1`/`[::1]`). Persisted anchor keys and `nodeId`s must pass `safeAnchorId()`(rejecting`**proto**`, `constructor`, `prototype`,
    and control characters).
-   **Bounded Resources:** All parsers and plugins enforce hard caps
    (`MAX_PARTICLES_PER_EMITTER = 2000`, `MAX_EMITTERS = 8`,
    `MAX_STROKES = 256`, `MAX_STROKE_POINTS = 2048`, `MAX_SPLATS = 1_000_000`,
    `MAX_TRACKED_PLANES = 64`, `MAX_DETECTIONS = 32`, `MAX_TAPE_SEGMENTS = 16`,
    `MAX_DIMENSION_LABELS = 32`, `MAX_PERSISTED_NODES = 128`,
    `MAX_HASH_BYTES = 8192`, `MAX_PEERS = 16`, `MAX_PAYLOAD_BYTES = 16384`,
    `MAX_REMOTE_STROKES = 64`).
- **WebMCP Privacy:** `inspect_xr_scene` quantizes `headPosition` to `0.1m` (and omits it when `webmcp-omit-pose` is set); `capture_xr_view` only includes the 8×8 depth grid when `webmcp-allow-depth` is explicitly enabled.

---

## 6. Cross-Platform Parity Policy (Web, iOS, Android)

`three-live` targets **web, iOS / visionOS, and Android** at parity. The machine-readable contract lives in [`docs/parity.json`](docs/parity.json), rendered into [`docs/parity.md`](docs/parity.md) by `node scripts/sync_parity_doc.mjs` and enforced in CI by `three-live/tests/parity_manifest_test.ts`.

- **All platforms in the same PR:** Every new `<three-live>` attribute, public element method, optional bundle/plugin, `userData.xr.*` trait, domain kit feature, or **enhancement to an existing cross-platform runtime feature** (e.g. `AssetResolver`, controllers, editors — even when its `docs/parity.json` row is already `"supported"`) must land on **web, iOS, and Android** in the same PR (or same planned PR stack) unless explicitly deferred by the maintainer, with tests on each platform. Share the logic between iOS and Android in Rust (see [Where code goes](#where-code-goes)).
- **No new parity debt:** Never add a `kind: "debt"` entry to `docs/parity.json` to get a PR through CI — the parity test ratchets debt downward and fails if any `debt` entry is added relative to `main`.
- **Permanent exceptions require maintainer approval:** A new `kind: "permanent"` exception is only allowed when a mobile version may never exist (for example, browser-only Pointer Lock or CLI flags), must state the reason in `docs/parity.json`, and must be explicitly called out in the PR description for maintainer approval.
- **Closing a gap:** When closing an existing parity gap, flip its platform status from `"gap"` to `"supported"` with the new native test path, delete its `"debt"` entry from `docs/parity.json`, and run `node scripts/sync_parity_doc.mjs` in the same PR.
- **Third-party plugins & ecosystem reuse:** Before adding custom domain constructors or horizontal geometry/physics helpers, follow [`docs/third-party-plugins.md`](docs/third-party-plugins.md) (prefer exporting glTF from the external tool + `AssetResolver`, or in-sandbox extensions on real Three.js `r171` over parallel reimplementations; keep `compiler/` pure Rust and `Apache-2.0`/`MIT`).
- **Optional robotics isolation & parity:** Base `three-live` bundles (`three-live-viewer.min.js`, `three-live.min.js`), `:mobile:android-runtime`, `ThreeLiveRuntime`, and `libthree_live_compiler` must never depend on `robotics/core` or `robotics/cli`, and `robotics/core` must never depend on Boa, Rapier, `simulation`, `clap`, `lz4_flex`, or `ruzstd` (enforced by `scripts/check_robotics_layers.sh`). Keep FK and `.tlrec` replay parity across Web (`three-live/robotics`), Android (`:robotics:android`), iOS/visionOS (`ThreeLiveRobotics`), and `three-live-cli` (`cli_joints.rs`) verified against `robotics/testdata/fk_goldens.json` and `robotics/testdata/replay_goldens.json`.
