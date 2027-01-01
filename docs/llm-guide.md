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

# LLM & Agent Authoring Guide (`three-live`)

This guide is designed for **LLMs, coding assistants, and autonomous agents**
generating 3D and Spatial Computing (AR/VR/XR) code with `<three-live>`.

- **Repository Agent Instructions:** [`AGENTS.md`](../AGENTS.md)
- **Installable Agent Skills:**
  - [`skills/three-live-authoring/SKILL.md`](../skills/three-live-authoring/SKILL.md) (building 3D/XR scenes and apps)
  - [`skills/three-live-architecture/SKILL.md`](../skills/three-live-architecture/SKILL.md) (building verified architectural 3D models from 2D drawings/PDFs)
  - [`skills/three-live-robotics/SKILL.md`](../skills/three-live-robotics/SKILL.md) (converting URDF/MJCF robots, ingesting ROS 2 & `safari_sdk` MCAP recordings, and embedding interactive articulation & replay)
  - [`skills/three-live-plugin-dev/SKILL.md`](../skills/three-live-plugin-dev/SKILL.md) (contributing cross-platform traits and plugins)
- **Single-File Context Feeds:** [`/llms.txt`](../llms.txt) (concise index) and [`/llms-full.txt`](../llms-full.txt) (complete reference)

You can copy the **System Prompt Snippet** below directly into any LLM prompt or
agent skill to guarantee valid, zero-hallucination output.

--------------------------------------------------------------------------------

## Copy-Paste System Prompt Snippet for LLMs

```markdown
You are authoring 3D and Spatial Computing scenes using Google's `three-live` web component (`<three-live>`).

### 1. Choose the Right Component & Bundle
- Use `<three-live>` (`three-live.min.js` or `three-live-full.min.js`) for 3D product viewers, procedural Three.js scenes, `KHR_interactivity` behavior graphs, PBR Next materials, and 1-tap mobile AR handoff (Quick Look / Scene Viewer / WebXR).
- Add opt-in XR/sim plugins to `<three-live>` (`three-live-xr.min.js`, plus `three-live-xr-sensors.min.js`, `three-live-spatial.min.js`, `three-live-sim.min.js`, and `three-live-splat-webgpu.min.js` as needed) when the scene requires interactive 6DoF WebXR, declarative spatial traits (`userData.xr`), spatial HTML cards (`<div slot="spatial">`), depth occlusion & physics (`xr-depth`), 25-joint hand tracking (`xr-hands`), any of the 15 spatial plugins (`head-follow`, `manipulation-handles`, `world-understanding`, `gemini-live`, `spatial-paint`, `depth-particles`, `splat-loader`, `spatial-measure`, `magnetic-snap`, `gaze-dwell`, `exploded-view`, `persistent-anchors`, `spatial-locomotion`, `shared-room`, `spatial-audio`), or any of the 6 `three-live/sim` simulation plugins (`character-controller`, `steering-agents`, `rigid-body`, `hit-zones`, `objectives`, `synth-audio`).
- Add `three-live/robotics` (`three-live-robotics.min.js`, loaded before `three-live.min.js` / `three-live-viewer.min.js`) when displaying or replaying URDF/MJCF articulated robots and `.tlrec` v1 / embedded-GLB recordings (`robotics-ui`, `robotics-frames`, `robotics-recording`, `robotics-replay-ui`). Convert offline assets with `npx -y -p three-live three-live-robotics urdf|mcap|inspect`, and inspect posed/replayed frames headlessly via `three-live-cli render --joints|--recording|--time` or MCP `three_live_render` (`joints`, `recording`, `time`). See `docs/robotics.md` and `skills/three-live-robotics/SKILL.md`.

### 2. Procedural `<script type="text/three">` Rules
- Inside `<script type="text/three">`, the globals `THREE` and `scene` (a `THREE.Scene` instance) are pre-defined.
- ALWAYS declare the required `capabilities="..."` attribute on `<three-live>`: use `capabilities="scripts"` (or legacy `allow-client-scripts`) for pure inline `<script type="text/three">`, `capabilities="viewer"` for remote `.glb`/`.usdz` + 1-tap AR, `capabilities="all"` for full playgrounds, or fine-grained tokens (`scripts`, `network`, `remote_content`, `camera`, `microphone`, `sensors`, `storage`, `ai`, `external_handoff`, plus `-<cap>` negation and `network:https,wss@https://cdn.example.com` origin scoping). All capabilities default to off on the web (`TL401`/`TL403`).
- Add all meshes, groups, and lights directly to `scene.add(...)`, and give interactive meshes a unique `mesh.name = '...'`.
- Attach canonical spatial traits via `mesh.userData.xr = { ... }`:
  - `grab`: `'1-hand' | '2-hand' | true`
  - `scale`: `{ min: 0.1, max: 5.0 } | true`
  - `billboard`: `'capsule' | 'cylindrical' | 'spherical' | true`
  - `follow`: `'head' | 'hand-left' | 'hand-right'` or `{ mode: 'head', lazy: true, distance: 1.2, deadzoneDeg: 15, stiffness: 6, height: -0.1, faceUser: true }`
  - `anchor`: `'floor' | 'wall' | 'ceiling' | 'table' | 'horizontal' | 'vertical'` or `{ target: 'table', id: 'part-1', persist: true }`
  - `physics` / `rigidBody`: `'dynamic' | 'static' | 'kinematic' | true` or `{ body: 'dynamic' | 'static' | 'kinematic', shape: 'auto' | 'box' | 'sphere' | 'cylinder', mass: 1, restitution: 0.35, friction: 0.5, linearDamping: 0.05, angularDamping: 0.1, gravityScale: 1, velocity: [0, 0, 0], angularVelocity: [0, 0, 0], lockRotation: false }`
  - `joint`: `'hinge' | 'slider' | 'spring' | 'ball' | true` or `{ type: 'hinge' | 'slider' | 'spring' | 'ball', target: 'nodeName' | 'world', anchor: [0, 0, 0], axis: 'x' | 'y' | 'z' | [0, 1, 0], limits: [-45, 90], stiffness: 40, damping: 4, restLength: 0.5, motorSpeed: 0, motorMaxForce: 10 }`
  - `orbit`: `{ target: [x, y, z] | 'nodeName', radius: 0.5, speed: 0.8, height: 0, faceCenter: true }`
  - `handles`: `{ rotateAxis: 'y' | 'none', minScale: 0.2, maxScale: 3.0 } | true`
  - `dimensions`: `{ unit: 'auto' | 'm' | 'cm' | 'mm' | 'in' | 'ft-in', axes: ['x', 'y', 'z'], color: '#38bdf8', showOnSelect: false } | true`
  - `snapTo`: `{ grid: 0.05, angleDeg: 15, surface: 'floor' | 'wall' | 'ceiling' | 'any' | 'none', socketTag: 'dock', radius: 0.15 } | true`
  - `snapSocket`: `'dock'` or `{ tag: 'dock', radius: 0.15, alignRotation: true, highlightColor: '#22c55e' }`
  - `gaze`: `{ dwellMs: 1200, action: 'select' | 'ask', repeat: false } | true`
  - `explode`: `{ direction: [0, 1, 0], distance: 0.35, layer: 1, leaderLine: true } | boolean`
  - `navigable`: `true | 'walkable' | 'blocked'`
  - `collider`: `false | true | 'box' | 'capsule' | 'only'` (walkthrough collision proxy; untagged meshes up to `10,000` tris and spatially clustered `Batch_*` meshes up to `250,000` tris use exact SAH BVH collision, overridable via `<three-live collision-max-mesh-tris="...">` where `0` disables the cap)
  - `interact`: `'door' | 'window' | 'drawer' | 'elevator'` (walkthrough classification; kit rigs set it automatically)
  - `sync`: `boolean` (multi-user `shared-room` transform sync; defaults to `true` on grabbable nodes)
  - `particles`: `{ preset: 'rain' | 'snow' | 'sparks' | 'confetti', count: 400, area: [2, 2, 2], speed: 1.0 }`
  - `holdToAsk`: `{ prompt: 'What is this?', holdMs: 600 } | true`
  - `worldUnderstanding`: `{ planes: true, meshes: false, reticle: true }`
  - `splatUrl`: `'https://.../capture.spz'` (or `.splat`)
  - `splat`: `{ url: 'https://.../capture.spz', shDegree: 3, maxSplats: 500000 }`
  - `bloom`: `{ strength: 1.2, threshold: 0.8, radius: 0.5 } | boolean | number`
  - `outline`: `{ color: '#38bdf8', thickness: 0.03 } | boolean | string`
  - `ik`: `{ root: 'RootNode', mid: 'MidNode', effector: 'EffectorNode', target: 'TargetNodeName' | [x, y, z], pole: 'PoleNodeName' | [x, y, z], solver: 'two-bone' | 'fabrik', iterations: 10, tolerance: 0.001, weight: 1 }`
  - `lod`: `true` or `[0, 5, 12]` or `{ distances: [0, 5, 12], ratios: [1.0, 0.4, 0.15], cullDistance: 30, hysteresis: 0.05 }` (also `new THREE.LOD()` with `.addLevel(obj, distance)`)
  - `text`: `{ text: '3D Label', size: 0.2, depth: 0.04, bevelEnabled: true }`
  - `audioEmitter` / `audio`: `'hum'` or `{ preset: 'hum' | 'reactor' | 'wind' | 'beacon' | 'geiger' | 'chimeLoop' | 'machinery' | 'water' | 'confirm', src: 'https://.../sound.mp3', volume: 0.7, loop: true, autoplay: true, playOnSelect: false, distanceModel: 'inverse' | 'linear' | 'exponential', refDistance: 1.0, maxDistance: 20.0, rolloffFactor: 1.0, coneInnerAngle: 360, coneOuterAngle: 360, coneOuterGain: 0, pitchHz: 440 }`
  - `character`: `true` or `{ mode: 'third-person' | 'first-person' | 'top-down' | 'fixed-camera', speed: 4, jumpVelocity: 5.5, gravity: 15, radius: 0.35, height: 1.7, cameraDistance: 3.5, cameraHeight: 1.6 }`
  - `agent`: `'patrol'` or `{ behavior: 'patrol' | 'chase' | 'flee' | 'follow' | 'wander', speed: 2.5, waypoints: [[x, y, z], ...], loop: true, sightDistance: 8, sightAngleDeg: 110, reachDistance: 0.6, target: 'character' | 'nodeName', alertBehavior: 'chase' }`
  - `integrity`: `100` or `{ max: 100, current: 100, group: 'hazard' | 'player' | 'prop', scoreValue: 25, removeOnDeplete: true, hitCooldownMs: 120, contactAmount: 25 }`
  - `zone`: `{ shape: 'box' | 'sphere' | 'cylinder', size: [2, 2, 2], radius: 1.5, height: 2, triggerGroup: 'player', action: 'checkpoint' | 'hazard' | 'complete' | 'fail' | 'event', ratePerSec: 20, once: false, color: '#22c55e' }`
  - `spawner`: `{ template: 'BotNode', intervalSec: 3, maxActive: 5, maxTotal: 15, radius: 1.5, autoStart: true }`
  - `objective`: `'Inspect valve'` or `{ id: 'valve-1', label: 'Inspect valve', type: 'reach' | 'clear' | 'collect' | 'activate' | 'hold', points: 50, order: 1, required: true, holdSec: 1.5, reachRadius: 1.2 }`
  - `audioCues`: `{ onHit: 'thud', onDeplete: 'buzz', onCollect: 'chime', onObjective: 'beep', onJump: 'whoosh', onScenarioPass: 'sweep', onScenarioFail: 'alarm', pitchHz: 440, gain: 0.7 }`
- Attach declarative `KHR_interactivity` behaviors via `mesh.userData.interactivity = { onSelect: [...], onHoverIn: [...], onStart: [...] }` using actions `toggleTransform`, `interpolate`, `setProperty`, `toggleVisibility`, `cycleMaterialColor`, `playAnimation`, `stopAnimation`, or `sendEvent`.
- NEVER use `GLTFLoader`, `OBJLoader`, `TextureLoader`, `EffectComposer`, `ShaderMaterial`, `RawShaderMaterial`, or `requestAnimationFrame` inside `<script type="text/three">`. To drop in approved external `.glb` hero/vendor assets inside a procedural scene, attach `node.userData.asset = { id, fit, anchor, variant, materialOverrides }` to a sized proxy mesh or `Group` (resolved outside the sandbox via `three-live/assets` or `--asset-dir`).
- NEVER create a `THREE.WebGLRenderer` or attach DOM canvas elements inside `<script type="text/three">`.
- Respect default strict scene quotas for mobile/untrusted portability: max 1,000 meshes, 100,000 vertices, 300,000 indices, 16 textures (2048×2048), 16 MiB heap, 1 MiB script, 3-second browser watchdog (`1,000 ms` release CLI Boa ceiling). Operators may raise these for trusted local/web authoring via `--limits-profile web|studio` (or `--max-*` / browser `limits`); scenes above strict defaults emit non-fatal `TL108` warnings.

### 3. Allowed `THREE.*` Constructors inside `<script type="text/three">`
- Math & IK: `Vector2`, `Vector3`, `Vector4`, `Euler`, `Quaternion`, `Matrix3`, `Matrix4`, `Color`, `MathUtils`, `Clock`, `IKSolver` (`solveTwoBone`, `solveFABRIK`)
- Geometries, CAD & Domain Kits: `BoxGeometry` (`new THREE.BoxGeometry(w, h, d, { uvGenerator: 'world' })` for 1:1 world-meter face UVs), `PlaneGeometry`, `SphereGeometry`, `CylinderGeometry`, `ConeGeometry`, `TorusGeometry`, `TorusKnotGeometry`, `LatheGeometry`, `TubeGeometry`, `Shape`, `Path`, `ShapeGeometry`, `ExtrudeGeometry` (straight `depth` or 3D `extrudePath`), `SweepGeometry(shape, curve, { steps, twist, scale, closed })` (twist-free sweep of a 2D `Shape` with holes along any 3D curve or `[[x, y, z], ...]` points: handrails, cords, neon tubes, pipes), `HelixCurve3` / `HelixGeometry({ radius, topRadius, pitch | height, turns, tubeRadius | shape, handedness })` (springs, coils, threads, spiral ramps), `LoftGeometry([shapeA, shapeB, ...] | [{ shape, y, scale, twist, translate }], { height, axis, interpolation: 'linear' | 'smooth', path, openTop, wallThickness })` (blend outer profiles: square-to-round legs, vases; `openTop: true` + `wallThickness` shells a watertight hollow vessel; holes are ignored), `PatternInstancer` / `Pattern` (`.linear(geo, mat, { count, step | span, centered })`, `.grid(geo, mat, { counts: [nx, ny, nz], spacing })`, `.circular(geo, mat, { count, radius, axis, angleSpan })`, `.alongCurve(geo, mat, { count, path })` return an `InstancedMesh`; `.toGeometry(inst)` bakes it for `CSG`, and `CSG.subtract(mesh, inst)` drills patterned holes), `TextGeometry`, `CSG` (`union`, `subtract`, `intersect`), `BufferGeometry`, `BufferAttribute`, plus 5 a la carte domain kits (`three-live-kits.min.js` or `three-live-kit-<domain>.min.js` on Web, built into CLI/MCP): `THREE.Mechanical` (`SpurGearGeometry`, `BevelGearGeometry`, `InternalRingGearGeometry`, `RackGeometry`, `PulleyGeometry`, `BoltGeometry`, `NutGeometry`, `WasherGeometry`, `ShaftGeometry`, `ShaftCouplerGeometry`, `BearingGeometry`, `PillowBlockGeometry`, `HelicalSpringGeometry`, `FlangePlateGeometry`, `ProfileExtrusionGeometry`, `metricFastener`, `gearMeshDistance`), `THREE.Architecture` (`WallGeometry` (`baseboardSide` / `corniceSide`: `'both' | 'front' | 'back'`) / `SlabGeometry` / `RoofGeometry` (`flat-parapet` `openSides`) with material groups: wall `[front/exterior +Z, back/interior -Z, trim]`, slab `[top, soffit, edges]`, roof `[weather surface, soffit, fascia/gable ends]`; pass all 3 materials, since groups without a material are not drawn, `StaircaseGeometry`, `DoorGeometry` (`operation: 'swing' | 'slider' | 'barn' | 'pocket' | 'bifold' | 'bypass' | 'sectional'`, `pocketRecess: 'proud' | 'flush'`, `pocketTravelFraction: 0.5..1.0`, `trimless` (no casing; flush 12.5 mm jamb return across `frameDepth`; pocket keeps its split-jamb slot & reveal liners), `returnGrille`, `handle` defaults by operation (`lever` / `edge-pull` / `recessed-pull` / `pull` / `knob`), material slots `0: frame/extFrame`, `1: glass`, `2: hardware`, `3: intFrame` (`splitFrame`), `4: track` (`bypass`/`sectional`), `5: reveal` (`recessed-pull` & trimless `pocket`), `part: 'frame' | 'leaves'`, `leafIndex`, hinge / slide metadata in `geometry.userData.leaves`), `THREE.Architecture.materials(geo, spec)` (named-slot material resolver with satin clear-aluminum `track` and soft shadow `reveal` defaults), `createDoorGroup(options, materials)` (ready-made door rig: stationary frame plus leaf pivot groups that swing, fold, or slide open on select; supports `frameMaterial`, `{ frame, leaf, glass, hardware, track, reveal }` or two-finish `{ extFrame, intFrame, glass, hardware, track, reveal }`, `linkedLeaves`, and initial `openFraction`), `WindowGeometry` (incl. `round` and butt-glazed `corner-90` with `returnWidth`; `splitFrame`), `createWindowGroup(options, materials)` (`{ extFrame, intFrame }` clad windows), `RailingGeometry` (`style: 'cable'`, `path: [[x, y, z], ...]` with per-point walking-surface `y` for sloped stairs and curved walls), `createRecessedCove({ profile: 'slot' | 'shelf' | 'recessed-led' })` and `createRecessedLinearChannel()` (housing geometry only, origin at the ceiling plane, `geometry.userData.cutout` = `SlabGeometry` opening rect), `ColumnGeometry`, `ArchwayGeometry`, `codeStairSpec`), `THREE.Industrial` (`PipeRunGeometry`, `PipeFittingGeometry`, `ValveGeometry`, `CentrifugalPumpGeometry`, `PalletRackGeometry`, `ConveyorGeometry`, `IndustrialLadderGeometry`, `CatwalkPlatformGeometry`, `SafetyBarrierGeometry`, `StorageTankGeometry`, `nominalPipeSpec`), `THREE.Science` (`MoleculeGeometry`, `RibbonGeometry`, `CrystalLatticeGeometry`, `AtomicOrbitalGeometry`, `OpticalElementGeometry`, `SurfacePlotGeometry`, `ParametricSurfaceGeometry`, `VectorFieldGeometry`, `IsoSurfaceGeometry`, `StreamlineGeometry`, `Axes3DGeometry`, `DoubleHelixGeometry`, `DashedLineGeometry`, `AngleArcGeometry`, `sampleColormap`, `colormapTexture`, `applyVertexColormap`, `ribbonColorMap`, `elementSpec`)
- Materials: `MeshStandardMaterial`, `MeshBasicMaterial`, `MeshLambertMaterial`, `MeshPhongMaterial`, `MeshPhysicalMaterial`, and loop-free `MeshStandardNodeMaterial` / `MeshPhysicalNodeMaterial` (`three-live-tsl` / `three-live-full`; sockets `colorNode`, `opacityNode`, `emissiveNode`, `roughnessNode`, `metalnessNode`, `normalScaleNode`, `bumpNode`, `positionNode` using `THREE.TSL` built-ins `uv`, `time`, `positionLocal`, `positionWorld`, `normalLocal`, `normalWorld`, `viewDirection`, `uniform(val, name)`, math/vector ops, and procedural `fresnel`, `simplexNoise2D`, `simplexNoise3D`, `voronoi2D`, `checker`, `triplanar`, `hueShift`, `bumpFromHeight`, `remap`; max 128 nodes, max 16 uniforms, never `TSL.Loop` or `ShaderMaterial`; plus `mesh.userData.variants` for `KHR_materials_variants`)
- Material presets (`procedural` plugin; built into the CLI/MCP compiler — **24 built-in presets**): spread `THREE.ProceduralTexture.wood({ color: 0x8b5a2b, scale: 10, seed: 3 })` (also `marble`, `brick`, `concrete`, `brushedMetal`, `rust`, `leather`, `fabric`, `carbonFiber`, `checkerboard`, `grid`, `clapboard`, `shiplap` (`buttJoints`, `boardAspect` — use `buttJoints: 0` for continuous plank decking), `stucco`, `shingle`, `subwayTile`, `stackedTile`, `herringbone`, `hexTile`, `terrazzo`, `bark`, `asphalt`, `soil`, `turf`; 17 relief & outdoor presets — `wood`, `concrete`, `brick`, `fabric`, `rust`, `clapboard`, `shiplap`, `stucco`, `shingle`, `subwayTile`, `stackedTile`, `herringbone`, `hexTile`, `bark`, `asphalt`, `soil`, `turf` — pack cavity AO in `orm.R` and share it as `aoMap` with zero extra PNGs, tunable via `aoStrength` in `0..1`) into `MeshStandardMaterial` for seamless, deterministic `map` + `normalMap` + ORM textures, or set `mesh.userData.xr = { material: 'marble' }` to bake a preset tinted by the material color (when non-white). Each preset adds up to 3 textures against the 16-texture scene quota: identical options return shared textures, and `normalStrength: 0` skips the normal map. To tile a preset, pass `repeat: 4` or `repeat: [4, 2]` (all maps tile together and count once against the quota); for your own textures set `tex.repeat.set(4, 2)` (plus `offset`, `rotation`, `center`) on every map of the material. It exports as `KHR_texture_transform`, so you do not need to scale UVs in the geometry. Textures repeat by default; set `tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping` to clamp. Optional AI texture: add `prompt` (and `size: 256 | 512 | 1024`, `seed`) to the object form, e.g. `mesh.userData.xr = { material: { preset: 'brick', prompt: 'weathered temple stone with moss' } }`. The compiler never generates images: the albedo comes from a texture pack the host supplies, and until an entry exists the preset is shown. Always keep a `preset` as the fallback.
- Baked procedural animation: `scene.userData.animate = (t) => { ... }` is sampled into glTF animation tracks by `scene.toGLB()` (4 s at 15 fps by default). Set `scene.userData.animationDuration` (seconds, max 60) and `scene.userData.animationFps` (1-120) to match the motion, e.g. one crank revolution per loop; the final keyframe is sampled at exactly `t = animationDuration`, so author loops that end where they start (or that intentionally stop at the end pose).
- Scene Graph, LOD & Instancing: `Scene`, `Group`, `Mesh`, `LOD` (`addLevel`, `getObjectForDistance`), `InstancedMesh` (`setMatrixAt`, `getMatrixAt`, `setColorAt`, `getColorAt`, `count`), `Object3D` (`position`, `rotation`, `scale`, `matrix`, `castShadow`, `receiveShadow`, `add`, `remove`, `traverse`)
- Lights & Cameras: `AmbientLight`, `DirectionalLight`, `SpotLight`, `PointLight`, `HemisphereLight` (with `light.castShadow = true` and `light.shadow.{mapSize, bias, normalBias, radius}`), `Camera`, `PerspectiveCamera`
```

--------------------------------------------------------------------------------

## Choose the Right Built-In First

> **Dimension convention:** All `WallGeometry` / `WallNetworkGeometry` openings, `DoorGeometry` / `createDoorGroup`, and `WindowGeometry` / `createWindowGroup` take matching **finished-opening** `width` × `height` (no rough-opening padding): `WallGeometry` cuts exact `width × height`, `DoorGeometry` keeps `width × height` clear inside the door jambs/head (extending `frameWidth` outward), and `WindowGeometry` uses `width × height` as the outer frame perimeter (insetting `frameWidth` inward; `casing`/`sill` project outward).

| Need | Prefer Built-In API | Notable Options |
|---|---|---|
| Connected mitered walls | `THREE.Architecture.WallNetworkGeometry` / `buildWallNetwork` | Shared L/T/X hubs, openings, `[front, back, trim]` groups, per-wall string slot keys `frontMaterial` / `backMaterial` / `returnMaterial` + `returnSplit` with `{ ext, int, trim }` map (keep exterior cladding separate from interior drywall) |
| Operable / clad doors | `THREE.Architecture.createDoorGroup` / `DoorGeometry` | `swing`, `pocket` (`pocketRecess: 'flush'`), `bypass`, `sectional`, `slider`, `barn`, `bifold`, `trimless`, `splitFrame` / `{ extFrame, intFrame, track, reveal }` |
| Operable / specialty windows | `THREE.Architecture.createWindowGroup` / `WindowGeometry` | `casement`, `single-hung`, `double-hung`, `slider`, `awning`, `hopper`, `round`, `corner-90`, `wallDepth`, `{ extFrame, intFrame }` |
| Ceiling coves & linear lighting | `THREE.Architecture.createRecessedCove` / `createRecessedLinearChannel` | Cove `profile: 'slot' \| 'shelf' \| 'recessed-led'`; both emit `userData.cutout` for `SlabGeometry` |
| Kitchen/bath millwork & closets | `THREE.Interior.CabinetRunGeometry` / `ClosetSystemGeometry` / `ShowerEnclosureGeometry` / `FinishZoneGeometry` | Handleless `doorStyle: 'gola'` reveal slot, multi-module runs, frameless glass enclosures, room finish overlays |
| Trees & opaque fences | `THREE.Landscape.createTree` / `FenceGeometry` | `barkUvScale`, neutral `COLOR_0` AO, `detail` + `crown.density`, shiplap `backing` groove slot (horizontal & vertical), `doubleSided: true` good-neighbor `'shiplap'`/`'board'` fences |
| Furniture & dining sets | `THREE.Furniture` (`createDiningSet`, `SofaGeometry`, `LoungeChairGeometry`, `BedGeometry`, etc.) | Rigs + full under-table `tuck` |
| Decking / pavers / outdoor ground / bark | `THREE.ProceduralTexture` (24 presets) | `shiplap({ buttJoints: 0 })` for continuous decking (`boardAspect` when `buttJoints > 0`); `brick`/`stackedTile`/`subwayTile`/`herringbone`/`hexTile`/`terrazzo` for tile & pavers; `asphalt`/`soil`/`turf`/`bark` for outdoor surfaces; 17 relief & outdoor presets pack cavity AO into `orm.R` → `aoMap` (optional `aoStrength`); default `size: 256` keeps `--procedural-textures=defer` client hydration fast (omits preset PNGs, emits `material.extras.xr.material` with `deferred: true` + average linear PBR fallbacks; USDZ always embeds) |
| Contact AO / soft bounce | `THREE.AOBaker` / vertex irradiance | Bakes contact AO & 1-bounce irradiance into `COLOR_0` (Web via `three-live/lighting` and native CLI) |
| Real-time mirrors | `userData.xr = { planarMirror: true \| { maxBounces: 2 } }` (`three-live/mirrors`) | Kooima off-axis projection on WebGPU + WebGL2 + iOS + Android, PMREM fallback |
| Continuous solar lighting & moods | `scene.userData.xr = { solar: { latitude, date, northYaw }, moods: { ... } }` + `time-of-day="sunset"` + `daylight-controls` | Elevation-driven $C^1$ physical sun/sky/CCT/fog/lamp curves, dynamic solar-event shortcuts (`dawn`/`sunrise`/`golden-hour`/`sunset`/`blue-hour`/`dusk`/`night`), opt-in scrubber pill, `lightMapRole` (`sky-ambient`/`electric`/`combined`), `lightMapIntensityScale`, plus declarative mood overrides (`bounceOff`, `lightDecay`, `glassEnvAttenuation`, `exposure`) |

## DO vs. DO NOT Cheat Sheet

| DO (Supported & Fast)                | DO NOT (Unsupported / Anti-Pattern)   |
| :----------------------------------- | :------------------------------------ |
| Use `new                             | Do NOT use `THREE.ShaderMaterial`,    |
: THREE.MeshStandardMaterial({ color,  : `TSL.Loop`, or raw GLSL/WGSL strings  :
: metalness, roughness })` or          : in scripts                            :
: loop-free `new                       :                                       :
: THREE.MeshStandardNodeMaterial()` +  :                                       :
: `THREE.TSL`                          :                                       :
| Add objects to the global `scene`    | Do NOT instantiate `new               |
: (`scene.add(mesh)`)                  : THREE.WebGLRenderer()` or call        :
:                                      : `renderer.render()`                   :
| Set `mesh.userData.xr = { grab:      | Do NOT write manual WebXR session     |
: '2-hand', handles\: { rotateAxis\:   : setup (`navigator.xr.requestSession`) :
: 'y' } }`                             :                                       :
| Set `mesh.userData.interactivity = { | Do NOT try to access `window` or      |
: onSelect\: [{ action\:               : `document` inside sandboxed `<script  :
: 'toggleTransform', ... }] }`         : type="text/three">`                   :
| Use `<div slot="spatial"             | Do NOT use `new                       |
: data-position="x y z"                : THREE.GLTFLoader().load(...)` inside  :
: data-xr-traits="grab billboard">`    : procedural scripts (use `src="..."`   :
: for spatial HTML UI                  : or `<xr-anchor src="...">`)           :

### Real Headless Three.js `r171` & Structured Diagnostics (`TL110`–`TL114`)

Both the JavaScript authoring runtime (`three-author`) and the native Rust
compiler (`compiler/`) bundle the **real headless Three.js `r171`** scene graph,
math, geometry, curve, animation, light, camera, and material core (tree-shaken
to exclude browser WebGL renderers, DOM loaders, and audio), wrapped with
pre-allocation security guards and Rust-accelerated primitive fast paths:

-   **Full Core Geometries, Curves, Lights & Animation:** `BoxGeometry`,
    `SphereGeometry`, `CylinderGeometry`, `CapsuleGeometry`, `RingGeometry`,
    `CircleGeometry`, `LatheGeometry`, `TubeGeometry`, `IcosahedronGeometry`,
    `OctahedronGeometry`, `DodecahedronGeometry`, `TetrahedronGeometry`,
    `PolyhedronGeometry`, `ExtrudeGeometry`, `ShapeGeometry`, `DirectionalLight`,
    `SpotLight`, `PointLight`, `HemisphereLight`, `AmbientLight`,
    `OrthographicCamera`, `PerspectiveCamera`, `Raycaster`, `AnimationClip`,
    `KeyframeTrack`, and `DataTexture` all run genuine Three.js implementations
    (and share a single `BufferGeometry` identity with `three/examples/jsm/*`).
-   **Standard Boilerplate (`WebGLRenderer`, `requestAnimationFrame`, `window`,
    `document`):** Safely captured in headless/Worker/Rust sandboxes so common
    LLM boilerplate (`new THREE.WebGLRenderer()` + `renderer.render(scene,
    camera)` + `requestAnimationFrame(animate)` + `window.innerWidth`) succeeds
    without error.
-   **Actionable Fail-Fast Errors (`TL110` / `TL111`):** There is no silent
    no-op proxy. Unknown or misspelled `THREE.*` properties throw `[TL110]` with
    Levenshtein typo suggestions (e.g. `THREE.BoxGeometery` -> `BoxGeometry`),
    and browser-only / network APIs (`OrbitControls`, `EffectComposer`,
    `GLTFLoader`, remote `TextureLoader.load(url)`, `AudioListener`,
    `renderer.setRenderTarget()`) throw `[TL111]` with the Three-Live
    alternative.
-   **Degraded Lowering Warnings (`TL112`–`TL114`):** Features that cannot lower
    losslessly to portable glTF/USDZ emit structured warnings in
    `THREE.getAuthorWarnings()` / `getLastConversionDiagnostics()` (e.g.
    `ShaderMaterial` / `RawShaderMaterial` -> `TL112` suggesting `THREE.TSL`;
    `RectAreaLight` -> `TL113`; unsupported custom uniforms/features -> `TL114`).

--------------------------------------------------------------------------------

### Continuous Physical Solar Lighting & Decoupled Baked Lightmaps

For sunlit architectural, landscape, and outdoor scenes, prefer **continuous elevation-driven physical solar lighting** over hardcoded discrete day/dusk lighting rigs. All four platforms (Web WebGL2+WebGPU, Rust, iOS, Android) share the same $C^1$-smooth physical solar curves (`evaluateSolarElevationLighting` + `kelvinToLinearRgb`) and analytical Spencer/NOAA solar-event solver (`solveSolarEvents` / `resolveSolarEventTime`):

- **Scene defaults:** Author `scene.userData.xr = { solar: { latitude: 37.7749, longitude: -122.4194, tzOffsetHours: -7, date: '2026-06-21', northYaw: 0, timeOfDay: 'golden-hour' } }` (or set `time-of-day`, `solar-latitude`, `solar-longitude`, `solar-date`, `solar-tz`, `north-yaw` on `<three-live>`). Symbolic shortcuts (`dawn`, `sunrise`, `golden-hour-morning`, `morning`, `midday`, `afternoon`, `golden-hour`, `sunset`, `blue-hour`, `dusk`, `night`, `midnight`) re-solve automatically whenever `solar-latitude`, `solar-longitude`, `solar-date`, or `solar-tz` changes (including DST offsets, seasonal solstice drift, and polar day/night without `NaN`).
- **Opt-in live scrubber UI:** Add `daylight-controls` (or `daylight-controls="compact"` to omit the date picker) on `<three-live>` with `three-live/lighting` loaded for a translucent floating time-of-day slider (with elevation/compass readout and sunrise/sunset ticks), date/season picker, solar-event chips, and polar badge. Rapid scrubbing updates sun, sky dome, horizon fog, continuous electric lamps (`autoLampFactor`, smooth `+10°` → `-4°`), and decoupled lightmaps immediately while throttling PMREM IBL rebakes (~150 ms) with a final bake on release.
- **Layer moods as thin overrides:** Keep `scene.userData.xr.moods` concise — set `timeOfDay: 'sunset'` (or `'blue-hour'`) plus any stylistic `exposure`, `bloom`, `fog`, `roleOverrides`, or `lightMapIntensityScale` overrides on top of the physical elevation curve.
- **Keep baked `TEXCOORD_1` `MOZ_lightmap` decoupled for live scrubbing:** Never bake directional direct sunlight into a static lightmap on a scene meant to scrub across time of day or seasons. Instead, keep the sun dynamic and tag baked indirect lightmaps with `material.userData.xr = { lightMapRole: 'sky-ambient' | 'electric' | 'combined' }` (default `'combined'`):
  - `'sky-ambient'`: Baked sky-visibility / hemisphere indirect bounce — automatically scales with `skyAmbientFactor` (`0.06..1.0`, smoothstep `-12°..+20°`) and optional mood `lightMapIntensityScale`.
  - `'electric'`: Baked interior / architectural lamp bounce — automatically scales with the effective electric lamp factor (`autoLampFactor` in `'auto'`/`'all-punctual'`, `1` in `'on'`, `0` in `'off'`) and optional mood `lightMapIntensityScale`.
  - `'combined'` (default): Keeps legacy unmodulated intensity (scaled only by mood `lightMapIntensityScale` if specified), composing cleanly with `extras.xr.lightMapMoods`.

## Canonical Few-Shot Templates

### Template 1: Interactive 3D Scene with `KHR_interactivity` & AR Handoff (`<three-live>`)

```html
<script src="/dist/three-live-full.min.js"></script>

<three-live allow-client-scripts camera-controls ar auto-rotate shadow-intensity="0.7" style="width: 100%; height: 500px; display: block;">
  <script type="text/three">
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.6, 0.7, 0.2, 32),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.8, roughness: 0.2 })
    );
    base.name = 'pedestal';
    scene.add(base);

    const crystal = new THREE.Mesh(
      new THREE.SphereGeometry(0.35, 32, 32),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.1, roughness: 0.1 })
    );
    crystal.name = 'crystal';
    crystal.position.set(0, 0.55, 0);
    crystal.userData.interactivity = {
      onSelect: [
        { action: 'toggleTransform', property: 'translation', from: [0, 0.55, 0], to: [0, 0.85, 0], duration: 0.35 },
        { action: 'cycleMaterialColor', colors: [[0.22, 0.74, 0.97, 1], [0.66, 0.33, 0.97, 1]], duration: 0.25 }
      ]
    };
    scene.add(crystal);

    const light = new THREE.DirectionalLight(0xffffff, 2.0);
    light.position.set(2, 4, 3);
    scene.add(light);
  </script>
</three-live>
```

### Template 2: Full Spatial Computing Scene with Extended XR Traits (`<three-live>`)

```html
<script src="/dist/three-live-full.min.js"></script>
<script src="/dist/three-live-xr.min.js"></script>
<script src="/dist/three-live-xr-sensors.min.js"></script>
<script src="/dist/three-live-spatial.min.js"></script>

<three-live
  allow-client-scripts
  xr-mode="ar"
  xr-depth="occlusion-physics"
  xr-hands="gestures"
  xr-simulator="living-room"
  world-understanding="planes reticle"
  spatial-paint="#38bdf8"
  camera-controls
  style="width: 100%; height: 600px; display: block;">

  <!-- Interactive procedural 3D objects with canonical userData.xr traits -->
  <script type="text/three">
    const sculpture = new THREE.Mesh(
      new THREE.TorusKnotGeometry(0.18, 0.06, 64, 16),
      new THREE.MeshStandardMaterial({ color: 0xa855f7, metalness: 0.6, roughness: 0.25 })
    );
    sculpture.name = 'sculpture';
    sculpture.position.set(0, 1.1, -1.0);
    sculpture.userData.xr = {
      grab: '2-hand',
      handles: { rotateAxis: 'y', minScale: 0.3, maxScale: 3.0 },
      holdToAsk: { prompt: 'What is this sculpture?', holdMs: 600 }
    };
    scene.add(sculpture);

    const satellite = new THREE.Mesh(
      new THREE.SphereGeometry(0.05, 24, 24),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
    );
    satellite.name = 'satellite';
    satellite.userData.xr = {
      orbit: { target: 'sculpture', radius: 0.38, speed: 1.0, faceCenter: true }
    };
    scene.add(satellite);
  </script>

  <!-- Live HTML spatial card floating next to the 3D object -->
  <div slot="spatial" data-position="0.45 1.1 -1.0" data-xr-traits="grab billboard">
    <div style="padding: 14px; background: #111827; color: #f9fafb; border-radius: 12px; width: 220px;">
      <h4>Spatial Control Panel</h4>
      <p>Drag corner handles to scale, or pinch in empty space to paint in 3D.</p>
      <button onclick="console.log('Clicked in 3D space!')">Inspect Details</button>
    </div>
  </div>
</three-live>
```

### Template 3: Collaborative CAD Studio (`exploded-view` + `spatial-measure` + `magnetic-snap` + `shared-room`)

```html
<script src="/dist/three-live-full.min.js"></script>
<script src="/dist/three-live-xr.min.js"></script>
<script src="/dist/three-live-spatial.min.js"></script>

<three-live
  allow-client-scripts
  spatial-measure="all"
  measure-unit="cm"
  magnetic-snap="all"
  gaze-dwell="auto"
  explode="0.4"
  explode-mode="axial-y"
  section-plane="x:0"
  section-cap="solid"
  persistent-anchors="cad-review"
  persist-url-hash
  locomotion="teleport snap-turn"
  shared-room="cad-review-room"
  peer-name="Reviewer"
  peer-color="#38bdf8"
  camera-controls
  style="width: 100%; height: 600px; display: block;">
  <script type="text/three">
    const deck = new THREE.Mesh(
      new THREE.CylinderGeometry(1.4, 1.4, 0.04, 48),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.85 })
    );
    deck.name = 'walkable-deck';
    deck.position.set(0, -0.45, -1.2);
    deck.userData.xr = { navigable: 'walkable', explode: false, sync: false };
    scene.add(deck);

    const chassis = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.32, 0.16, 36),
      new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.75, roughness: 0.25 })
    );
    chassis.name = 'turbine-chassis';
    chassis.position.set(0, 0.75, -1.2);
    chassis.userData.xr = {
      dimensions: { unit: 'cm', axes: ['x', 'y', 'z'] },
      snapSocket: { tag: 'rotor-bay', radius: 0.18, highlightColor: '#22c55e' },
      explode: false
    };
    scene.add(chassis);

    const shroud = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.26, 0.22, 36),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.65, roughness: 0.2 })
    );
    shroud.name = 'upper-shroud';
    shroud.position.set(0, 0.96, -1.2);
    shroud.userData.xr = {
      grab: '1-hand',
      snapTo: { socketTag: 'rotor-bay', radius: 0.18, angleDeg: 15 },
      explode: { direction: [0, 1, 0], distance: 0.32, layer: 2, leaderLine: true },
      gaze: { dwellMs: 1000, action: 'select' },
      anchor: { id: 'upper-shroud', persist: true },
      sync: true
    };
    scene.add(shroud);

    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2, 4, 3);
    scene.add(key);
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
  </script>
</three-live>
```

### Template 4: Modern Custom Home Interiors (`THREE.Interior` + Tile/Terrazzo Textures)

Load `three-live-kit-interior.min.js` (or `three-live/kits/interior`, or the
all-in-one `three-live-kits.min.js`) to author complete kitchens, spa bathrooms,
walk-in closets, fireplaces, and architectural millwork with named semantic
material slots (`THREE.Interior.materials(geom, slotMap)`), 45 built-in PBR
finish presets (`THREE.Interior.FINISH_PRESETS`), and NKBA / ADA / EU clearances
(`THREE.Interior.standardClearances('nkba' | 'ada' | 'metric-eu')`).

**Core `THREE.Interior` Constructors (15) & Interactive Rigs (6):**
- **Cabinetry & Millwork:** `CabinetGeometry` (12 types × 11 door profiles: `slab`, `fluted`, `slim-shaker`, `shaker`, `recessed`, `raised-panel`, `beveled`, `beadboard`, `louvered`, `glass`, `j-pull`, `gola` × 10 hardware types: `bar`, `knob`, `edge`, `cup`, `recessed`, `ring`, `integrated-j`, `gola-channel`, `push-to-open`, `none`), `CabinetRunGeometry` (linear / L / U runs with appliance gaps, fillers, end panels & waterfall tops), `CountertopGeometry` (7 edge profiles, waterfall sides, rounded-rect/oval/rect cutouts), `ClosetSystemGeometry`, `FinishZoneGeometry` (`wall`/`floor` + `slat-wall`, `board-and-batten`, `wainscoting`, `picture-frame`, `beadboard`), `FireplaceGeometry` (`linear-recessed`, `corner-2sided`, `peninsula-3sided`, `traditional-mantel`).
- **Plumbing & Wet Rooms:** `SinkGeometry` (11 styles: `farmhouse`/`apron-front`, `workstation`, `drainboard`, `undermount`, `drop-in`, `integrated`, `vessel`, `pedestal`, `wall-hung`, `console`, `semi-recessed` × 5 shapes × 1–2 bowls), `FaucetGeometry` (14 styles × 3 spout profiles × 6 handle styles), `ToiletGeometry` (`mount: 'wall-hung' | 'floor'`, `tank: 'concealed' | 'tankless' | 'one-piece' | 'two-piece' | 'flushometer'`, wall flush plates), `VanityGeometry` (`floor`/`floating`/`legs`/`console`, integrated troughs, backlit arch/pill/round mirrors & medicine cabinets), `ShowerEnclosureGeometry` (5 layouts × 6 door types × `grid-mullion` Crittall frames, ceiling rainheads, handhelds, benches & LED niches), `TubGeometry` (9 styles including `freestanding-oval`, `freestanding-rect`, `freestanding-slipper`, `clawfoot`, `japanese-soaking` + built-in fillers), `BathAccessoryGeometry`.
- **Appliances & Lighting:** `ApplianceGeometry` (10 kitchen/laundry appliances including `panel-ready` column fridges & dishwashers, pro ranges, plaster angled hoods, wine coolers, stacked laundry), `LightFixtureGeometry` (8 architectural fixture types).
- **Interactive Rigs (`KHR_interactivity`):** `createCabinetGroup`, `createCabinetRunGroup`, `createVanityGroup` (drawers + hinged medicine cabinets), `createShowerGroup` (pivoting/sliding glass), `createToiletGroup` (hinged lid), `createLightFixtureGroup` (attaches optional `THREE.PointLight` with Kelvin `colorTempK`).
- **Tile & Terrazzo Procedural Textures (`THREE.ProceduralTexture`):** `subwayTile`, `stackedTile`, `herringbone`, `hexTile`, `terrazzo` (bit-for-bit identical across Web, iOS, Android & Rust).

```html
<!-- Modern Waterfall Kitchen Island & Appliance Elevation -->
<script src="three-live.min.js"></script>
<script src="three-live-procedural.min.js"></script>
<script src="three-live-kit-interior.min.js"></script>

<three-live camera-controls tone-mapping="aces" shadow-maps="pcf" capabilities="scripts" style="width:100%;height:520px">
  <script type="text/three">
    const { Interior, ProceduralTexture } = THREE;
    const oak = { cabinet_box: 'white-oak', cabinet_front: 'white-oak', hardware: 'brushed-brass', countertop: 'honed-marble' };

    // 1. Fluted white-oak waterfall kitchen island with interactive drawers
    const island = Interior.createCabinetGroup({
      name: 'WaterfallIsland', type: 'island', width: 2.4, depth: 0.96,
      doorStyle: 'fluted', hardware: 'edge', backPanelStyle: 'fluted',
      fronts: [
        { type: 'split', height: 0.16, columns: [{ type: 'drawer' }, { type: 'drawer' }] },
        { type: 'doors', count: 4 },
      ],
      countertop: { thickness: 0.045, edgeProfile: 'mitered-apron', waterfall: 'both', cutouts: [{ x: 0, z: 0.02, width: 0.80, depth: 0.46, shape: 'rounded-rect' }] },
    }, oak);
    scene.add(island);

    // 2. Workstation stainless double-bowl sink + pull-down brass faucet
    const sinkG = new Interior.SinkGeometry({ category: 'kitchen', style: 'workstation', width: 0.84, bowls: 2, bowlSplit: 0.6, dividerHeight: 'low', cuttingBoard: true, dryingRack: true });
    const sink = new THREE.Mesh(sinkG, Interior.materials(sinkG, { basin: 'stainless-steel', metal: 'brushed-brass', wood: 'butcher-block' }));
    sink.position.set(0, 0.70, 0.02);
    scene.add(sink);

    const faucetG = new Interior.FaucetGeometry({ style: 'pull-down', soapDispenser: true });
    const faucet = new THREE.Mesh(faucetG, Interior.materials(faucetG, { metal: 'brushed-brass' }));
    faucet.position.set(0, 0.92, -0.26);
    scene.add(faucet);

    // 3. Linear architectural island pendant + 3D acoustic slat accent wall
    const pendant = Interior.createLightFixtureGroup({ name: 'IslandLight', type: 'linear-pendant', width: 1.5, dropLength: 0.75, light: { intensity: 1.8, colorTempK: 2700 } }, { metal: 'matte-black', emissive: 'warm-led' });
    pendant.position.set(0, 2.55, 0);
    scene.add(pendant);

    const tileBackG = new Interior.FinishZoneGeometry({ width: 3.6, height: 2.6, tileWidth: 0.30, tileHeight: 0.10 });
    const tileBack = new THREE.Mesh(tileBackG, [new THREE.MeshStandardMaterial({ ...ProceduralTexture.stackedTile({ scale: 8, color: 0xf2f0eb, color2: 0x9ca3af, repeat: [6, 4] }) })]);
    tileBack.position.set(0, 0, -1.6);
    scene.add(tileBack);
  </script>
</three-live>
```

```js
// Modern Spa Bathroom Snippet (Wall-Hung Toilet, Floating Vanity & Curbless Shower)
const toilet = THREE.Interior.createToiletGroup(
  { name: 'WallHungToilet', mount: 'wall-hung', style: 'square-modern', flush: 'wall-plate-rect' },
  { ceramic: 'porcelain-matte-white', toilet_seat: 'porcelain-white', metal: 'matte-black' },
);
toilet.position.set(-1.6, 0, -1.2);
scene.add(toilet);

const vanity = THREE.Interior.createVanityGroup(
  {
    name: 'MasterVanity', width: 1.6, basins: 2, mounting: 'floating',
    doorStyle: 'fluted', hardware: 'edge', basinStyle: 'integrated-trough',
    faucet: { style: 'wall-mount', handles: 2 },
    mirror: { shape: 'arch', count: 2, backlit: true, medicineCabinet: true },
  },
  { cabinet_front: 'white-oak', countertop: 'honed-marble', hardware: 'brushed-brass', metal: 'brushed-brass', glass: 'mirror', emissive: 'warm-led' },
);
vanity.position.set(0, 0, -1.2);
scene.add(vanity);

const shower = THREE.Interior.createShowerGroup(
  {
    name: 'SpaShower', layout: 'walkin', curbHeight: 0, frameStyle: 'grid-mullion',
    drainStyle: 'linear-wall', bench: { wall: 'right', floating: true },
    niches: [{ wall: 'back', width: 0.7, shelves: 1, ledStrip: true }],
    fixtures: { showerhead: 'ceiling-rain-square', handheld: true, valveStyle: 'thermostatic-dual', bodyJets: 3 },
  },
  { shower_pan: 'solid-surface-matte', shower_niche: 'honed-marble', metal: 'matte-black', glass: 'clear-glass', emissive: 'warm-led' },
);
shower.position.set(1.9, 0, -0.9);
scene.add(shower);
```

### Template 5: Residential Site & Landscaping (`THREE.Landscape`)

Load `three-live-kit-landscape.min.js` (or `three-live/kits/landscape`, or the
all-in-one `three-live-kits.min.js`) for deterministic, Boa-safe site grading,
hardscape, and vegetation grounded at `y = 0` with `detail: 'low' | 'medium' | 'high'`
and `maxTriangles` controls. Prefer `createTree` and `createPlantPatch` over raw
`TreeGeometry` / `PlantGeometry` so foliage stays GPU-instanced well inside the
100k vertex / 1,000 mesh scene limits:

- **`TreeGeometry` / `createTree(options, materials?)`**: seeded gnarled spline
  trunk with root flare, `habit: 'spreading' | 'oval' | 'columnar' | 'conifer' |
  'multi-stem' | 'palm'`, `lean`, `forkHeight`, `crown: {clearHeight?, prune?, clearZones?, leafSize?}`,
  and `userData.asset = {id: 'tree/<habit>', fit: 'contain', anchor: 'bottom'}`.
  A custom `materials.bark` (for example `{...THREE.ProceduralTexture.wood()}`)
  keeps the trunk's baked vertex AO automatically; you do not need
  `vertexColors: true`. Set `bark.userData.vertexAO = false` to turn it off. On
  USDZ export, `UsdPreviewSurface` prioritizes an `OcclusionTexture` (such as a
  preset's packed `orm.R` `aoMap`) over `primvars:displayOcclusion`; pass
  `aoMap: null` to keep vertex-only occlusion on USDZ.
- **`PlantGeometry` / `createPlantPatch(options, materials?)`**: `kind: 'shrub' |
  'grass' | 'fern' | 'groundcover'`, instanced over `radius` or `polygon` with an
  optional `elevationFn(x, z)`.
- **`TerrainGeometry`**: walkable heightfield (`heights`, `gradePoints`, or
  `elevationFn`), smooth `+Y` normals, UVs, and solid perimeter earth skirt.
- **`RetainingWallGeometry`**, **`PathGeometry`** (walkable, optional `crown` &
  `curb`), and **`FenceGeometry`** (`style: 'board' | 'shiplap' | 'picket'`,
  `orientation: 'horizontal' | 'vertical'` on `'shiplap'`, `gradeMode: 'stepped' |
  'raked'`, `postSide: 'center' | 'back' | 'front'`, `doubleSided: true`
  good-neighbor mode on `'shiplap'`/`'board'` sharing one centered post/rail/cap
  frame with finished boards, outward `backing` grooves, and skirt/wedges on
  both sides (`'board'` aligns boards across both faces; use `'shiplap'` for
  100% opaque privacy), `postEmbedDepth`,
  `skirtHeight`), plus named-slot **`THREE.Landscape.materials(geo, spec)`**.

```js
const terrain = new THREE.Mesh(
  new THREE.Landscape.TerrainGeometry({
    width: 24, depth: 18, skirtDepth: 0.65, detail: 'medium',
    gradePoints: [[-12, 0, 9], [12, 0, 9], [-12, 1.1, -9], [12, 1.2, -9]],
  }),
  [
    new THREE.MeshStandardMaterial({ color: 0x5c7c3e, roughness: 0.92 }),
    new THREE.MeshStandardMaterial({ color: 0x5b4636, roughness: 0.95 }),
  ],
);
scene.add(terrain);

const oak = THREE.Landscape.createTree({
  habit: 'spreading', height: 7.5, spread: 7.0, crown: { clearHeight: 2.1 }, seed: 101, detail: 'medium',
});
oak.position.set(-5.5, 0.5, -1.5);
scene.add(oak);

const ferns = THREE.Landscape.createPlantPatch({
  kind: 'fern', radius: 2.0, count: 12, seed: 703, detail: 'medium',
});
ferns.position.set(-5.5, 0.5, -1.5);
scene.add(ferns);
```

For photo-real vegetation assets authored outside the sandbox, `createTree` and
`createPlantPatch` automatically emit `userData.asset` hooks so a trusted host
can swap in glTF 2.0 models exported from external tools (for example,
[EZ-Tree](https://github.com/dgreenheck/ez-tree) or [Blender](https://www.blender.org/) —
listed as examples only, not endorsements) via `AssetResolver` (see
[`docs/third-party-plugins.md`](third-party-plugins.md)).

### 4g. Furniture & Furnishings (`THREE.Furniture` — `three-live/kits/furniture`)

Load `three-live-kit-furniture.min.js` (or `three-live-kits.min.js`) for grounded
(`y = 0`) residential and commercial furniture with orthogonal options, shared
`kit-interior` material slots and textile/leather `FINISH_PRESETS`,
`userData.frames` attachment anchors, `userData.clearance` envelopes, and
`userData.asset = {id: 'furniture/<piece>', fit: 'contain', anchor: 'bottom'}`
vendor-GLB swap hooks:

- **Seating & Bedroom:** `SofaGeometry` (`seats`, `shape: 'straight' | 'l-left' | 'l-right' | 'daybed'`, `arms`, `back`, `legs`, `throwPillows`), `LoungeChairGeometry` (`type: 'armchair' | 'accent' | 'chaise'`, `ottoman`, `reclineDeg`), `BedGeometry` (`size: 'twin' | 'full' | 'queen' | 'king' | 'cal-king'`, `frame`, `headboard`, `bedding`, `pillows`, `bolster`, `throwBlanket`), `ChairGeometry` (dining + `swivel`/`caster-5star` desk chairs), `StoolGeometry` (`height` counter/bar/low, `base`, `seatShape`, `back`, `footrest`).
- **Tables, Casework & Accessories:** `TableGeometry` (dining/coffee/side/console via dimensions + `topShape` + 7 `base` styles), `DeskGeometry` (8 bases including `panel`, `pedestal-*`, `standing` + `returnSide`), `NightstandGeometry` & `createNightstandGroup` (interactive drawers/doors + `frames.top`), `CredenzaGeometry` & `createCredenzaGroup` (2–6 bays, interactive doors/drawers), `RugGeometry` (walkable beveled rugs with `border` & `fringe`), `LampGeometry` & `createLampGroup` (`table`/`floor`/`arc`/`desk` + switchable `PointLight`), `PlanterGeometry` & `createPlanter` (container only; delegates foliage to `THREE.Landscape` when loaded, else emits an `AssetResolver` slot at `frames.plantMount`).
- **Instanced & Material Helpers:** `createDiningSet` (table + `InstancedMesh` perimeter chairs), `THREE.Furniture.materials(geom, slotMap)` with shared `kit-interior` and textile/leather presets.

```js
const sofaG = new THREE.Furniture.SofaGeometry({
  seats: 3, arms: 'track', back: 'cushioned', legs: 'tapered', throwPillows: 2,
});
const sofa = new THREE.Mesh(
  sofaG,
  THREE.Furniture.materials(sofaG, {
    upholstery: 'linen-oat', wood: 'walnut', accent_fabric: 'velvet-sage',
  }),
);
scene.add(sofa);

const dining = THREE.Furniture.createDiningSet(
  { chairCount: 6, table: { width: 1.9, depth: 0.96, base: 'tapered-leg' } },
  { top: 'walnut', wood: 'walnut', upholstery: 'linen-oat' },
);
dining.position.set(3.2, 0, 0);
scene.add(dining);

const planter = THREE.Furniture.createPlanter({
  shape: 'fluted', stand: 'wood-cross', plant: 'shrub',
});
planter.position.set(-1.6, 0, -0.4);
scene.add(planter);
```

For vendor/catalog furniture models authored outside the sandbox, every
`THREE.Furniture` piece emits `userData.asset` and `userData.clearance` so a
trusted host can replace placeholders with glTF 2.0 models (for example, from
[Poly Haven](https://polyhaven.com/models) or [Amazon Berkeley Objects](https://amazon-berkeley-objects.s3.amazonaws.com/index.html) —
listed as examples only, not endorsements) via `AssetResolver` (see
[`docs/third-party-plugins.md`](third-party-plugins.md)).

--------------------------------------------------------------------------------

## 5. Closed-Loop AI Agent Verification (`three-live-cli` & MCP Server)

AI coding agents can validate, visually inspect, and simulate
`<script type="text/three">` scenes, `.html` host documents, and `.glb` files in
under `50 ms` without launching a headless browser—either via CLI subcommands or
via the built-in **Model Context Protocol (MCP)** stdio server
(`three-live-cli mcp`):

```bash
# Register the MCP stdio server in Claude Code, Cursor, Gemini CLI, or Windsurf:
claude mcp add three-live -- npx -y -p three-live three-live-cli mcp
```

Or add to `.mcp.json` / `claude_desktop_config.json` / `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "three-live": {
      "command": "npx",
      "args": ["-y", "-p", "three-live", "three-live-cli", "mcp"]
    }
  }
}
```

The MCP server exposes 10 tools (`three_live_validate`, `three_live_render`,
`three_live_convert`, `three_live_sim`, `three_live_link`,
`three_live_gym_reset`, `three_live_gym_step`, `three_live_gym_close`,
`three_live_from_image`, `three_live_bake_textures`), 1 resource
(`three-live://docs/authoring-guide`), and 2 prompts (`author_three_live_scene`,
`build_from_reference`). Note that `three_live_render` returns MCP `image/png`
content blocks directly into multimodal LLM context so agents can visually
self-correct camera framing, overlap, and lighting.

### Compiler Limits & Optional Node.js/V8 Engine (`--limits-profile`, `--engine node`)

For trusted local or web-targeted authoring loops (such as multi-room interiors
or dense CAD assemblies), operators can relax compiler quotas and/or switch from
the default in-process Boa VM to a warm persistent Node.js/V8 worker subprocess
across every CLI subcommand (`validate`, `render`, `convert`, `sim`, `gym`,
`link`, `mcp`):

```bash
# CLI: preset profile + granular override + optional V8 worker
three-live-cli --engine node --limits-profile web validate --json scene.js
three-live-cli --engine node --limits-profile studio --max-textures 320 convert house.js -o house.glb
three-live-cli --max-textures 48 --max-exec-ms 5000 render scene.js -o preview.png
```

```json
{
  "mcpServers": {
    "three-live": {
      "command": "npx",
      "args": ["-y", "-p", "three-live", "three-live-cli", "--engine", "node", "--limits-profile", "web", "mcp"]
    }
  }
}
```

*(Equivalent env vars: `THREE_LIVE_ENGINE=boa|node`, `THREE_LIVE_NODE_BIN`,
`THREE_LIVE_LIMITS_PROFILE=strict|web|studio`, and `THREE_LIVE_MAX_*`.
Precedence: `CLI --max-*` > `THREE_LIVE_MAX_*` > `CLI --limits-profile` >
`THREE_LIVE_LIMITS_PROFILE` > `strict`. Zero or invalid values fail closed with
exit code `2`.)*

| Profile | Exec (rel) | Transcode (rel) | Vertices | Indices | Meshes (Nodes 4×) | Textures | Tex Dim | Heap | Script | Loop (Boa) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `strict` (default) | 1 s | 2 s | 100,000 | 300,000 | 1,000 | 16 | 2048 px | 16 MiB | 1 MiB | 250,000 |
| `web` | 10 s | 20 s | 500,000 | 1,500,000 | 5,000 | 64 | 4096 px | 64 MiB | 4 MiB | 2,000,000 |
| `studio` | 30 s | 60 s | 2,000,000 | 6,000,000 | 20,000 | 256 | 4096 px | 256 MiB | 16 MiB | 10,000,000 |

Granular flags: `--max-exec-ms`, `--max-transcode-ms`, `--max-loop-iterations`,
`--max-recursion`, `--max-stack-kb`, `--max-heap-mb`, `--max-vertices`,
`--max-indices`, `--max-meshes`, `--max-textures`, `--max-texture-dim`,
`--max-script-kb` (with matching `THREE_LIVE_MAX_*` env vars). Debug Rust builds
use scaled time ceilings (`4 s`/`20 s` strict, `40 s`/`80 s` web, `120 s`/`240 s`
studio). There is intentionally no `none` profile: finite caps protect
local MCP loops from accidental infinite loops or runaway geometry allocations;
start from `studio` and raise individual `--max-*` caps if a scene needs more.

-   **Security boundary:** Keep the default `--engine boa` + `strict` for
    untrusted scripts. `--engine node` executes the embedded authoring bundle
    inside a hardened `node:vm` context (no `process`/`require`/`fs`/`fetch`,
    WebAssembly disabled, Node `--permission` with zero grants when supported,
    `--max-old-space-size` scaled to `max_heap_bytes`, V8 timeout + Rust
    `SIGKILL` watchdog with clean auto-respawn) for ~10× faster warm local
    iteration (~40 ms vs ~450–510 ms on complex `THREE.Interior` fixtures), but
    `node:vm` is intended for **trusted local authoring**. Mobile FFI/JNI entry
    points are permanently pinned to `boa` + `strict`, user scripts cannot
    access the locked `__three_live_set_limits__` setter, and no MCP tool
    accepts limit or engine override arguments.
-   **Portability warning (`TL108`):** When a scene compiles under relaxed
    limits but exceeds one or more `strict` defaults, `validate` emits a
    non-fatal `TL108` warning listing the exceeded metrics (silent if the scene
    still fits within `strict`). MCP `initialize` instructions also report the
    active engine and relaxed profile read-only.

### Composing External GLB Assets (`userData.asset` & `AssetResolver`)

The sandbox has zero network or filesystem access, so `GLTFLoader` / `FBXLoader` / `OBJLoader` are intentionally blocked. To mix procedural architecture/millwork (e.g. `THREE.Architecture` + `THREE.Interior`) with detailed external `.glb` hero or vendor models (sofas, dining chairs, appliances, fixtures, CAD sub-assemblies), place a sized proxy mesh (or empty `THREE.Group`) in your script and attach `userData.asset`:

```js
// Proxy box expresses the exact target footprint & height in meters;
// if no resolver is configured (or an asset is missing), it remains a clean stand-in.
const sofa = new THREE.Mesh(
  new THREE.BoxGeometry(2.4, 0.82, 0.98),
  new THREE.MeshStandardMaterial({ color: 0xd6cfc4, roughness: 0.9 }),
);
sofa.name = 'LivingSofa';
sofa.position.set(0, 0.41, -1.6);
sofa.userData.asset = {
  id: 'furniture/cloud-sofa-96',      // safe relative catalog ID (no URLs, '..', or dotfiles)
  fit: 'contain',                     // 'contain' (default) | 'cover' | 'stretch' | 'none'
  anchor: 'bottom',                   // 'bottom' (default) | 'center' | 'origin'
  variant: 'BoucleIvory',             // optional KHR_materials_variants name to bake per instance
  materialOverrides: {                // optional per-instance PBR tweaks ('*' + material name)
    Fabric: { color: '#d6cfc4', roughness: 0.92 },
    Legs:   { color: '#2b2623', metalness: 0.8, roughness: 0.3 },
  },
};
scene.add(sofa);
```

-   **Fields:**
    -   `id` *(required)*: safe catalog ID (`[a-zA-Z0-9._/-]{1,128}`, no leading/trailing `/`, `//`, `..`, or dotfile segments like `.hidden`).
    -   `fit`: `contain` *(default, uniform scale inside proxy AABB, compensating for ancestor world scale)* | `cover` *(uniform scale filling proxy AABB)* | `stretch` *(non-uniform per-axis match)* | `none` *(keep asset's native meters)*.
    -   `anchor`: `bottom` *(default, aligns asset `min.y` to proxy `min.y` or `y = 0` for an empty `Group`, X/Z centered)* | `center` *(aligns AABB centers)* | `origin` *(preserves asset local origin)*.
    -   `variant`: optional `KHR_materials_variants` variant name baked cleanly onto this instance (unknown names emit non-fatal `ASSET_VARIANT_NOT_FOUND` and keep the default material).
    -   `materialOverrides`: optional map (max 32 entries) of glTF material name (plus `'*'` wildcard merged under named entries) to `{ color, baseColorFactor, roughness, metalness, emissive, opacity }`. Hex strings (`'#d6cfc4'`, `'#fff'`, `'#d6cfc4cc'`, `'0xd6cfc4'`) and integers (`0xd6cfc4`) are sRGB converted to linear; `[r, g, b]` / `[r, g, b, a]` arrays are direct linear. `baseColorFactor` accepts numeric linear arrays only. HDR `emissive` (`peak > 1`) automatically normalizes `emissiveFactor` and emits `KHR_materials_emissive_strength`.
-   **Deduplication:** Repeated IDs (e.g. 8 dining chairs) merge binary buffers, `bufferViews`, `accessors`, `images`, `textures`, `materials`, and `meshes` **once**. Distinct `(variant, materialOverrides)` combinations clone only the affected mesh/material headers and share cache entries across identical instances.
-   **CLI & MCP (`--asset-dir` / `THREE_LIVE_ASSET_DIR`):**
    ```bash
    # Global operator-only flag applies to validate, render, convert, and mcp:
    $ npx three-live-cli --asset-dir ./assets validate --json room.js
    $ npx three-live-cli --asset-dir ./assets render room.js -o room.png
    $ npx three-live-cli --asset-dir ./assets convert room.js -o room.glb   # or .usdz
    $ claude mcp add three-live -- npx -y -p three-live three-live-cli --asset-dir ./assets mcp
    ```
    When configured in MCP, call the read-only **`three_live_list_assets`** tool (`{ query?, category?, limit? }`) first to inspect approved IDs, metric `size` / `boundsMin` / `boundsMax`, triangle counts, PBR `materials`, and `KHR_materials_variants` `variants`. Then `three_live_validate`, `three_live_render`, and `three_live_convert` resolve placeholders automatically and report `resolvedAssets` and `assetDiagnostics`. No MCP tool accepts a directory override parameter, and native FFI/JNI permanently pin `asset_dir` to `None`.
-   **Optional `catalog.json`** (at `<asset_dir>/catalog.json` or passed to `parseAssetCatalog()`):
    ```json
    {
      "version": 1,
      "assets": [
        {
          "id": "furniture/cloud-sofa-96",
          "file": "vendor/cloud_sofa_v2.glb",
          "title": "Cloud Sofa 96\"",
          "category": "seating",
          "tags": ["sofa", "living", "modern"],
          "size": [2.44, 0.81, 0.99],
          "frontAxis": "+z",
          "defaultFit": "contain",
          "defaultAnchor": "bottom",
          "license": "CC0",
          "provenance": "Studio catalog"
        }
      ]
    }
    ```
    Entries with unsafe or non-`.glb` `file` paths are skipped. In `createUrlAssetResolver(baseUrl, { catalog })`, supplying `catalog` also enforces an explicit ID allowlist.
-   **Browser hosts (`three-live/assets`):**
    ```ts
    import {setAssetResolver, createUrlAssetResolver, createCachedAssetResolver} from 'three-live/assets';
    setAssetResolver(createCachedAssetResolver(createUrlAssetResolver('/assets/', {maxBytes: 16 * 1024 * 1024})));
    ```
    See [`docs/three-live.md`](three-live.md) and [`docs/sandbox.md`](sandbox.md) for per-element, `ThreeLiveSandbox`, and React Three Fiber wiring.
-   **Native mobile hosts (iOS `AssetResolver.swift` & Android `AssetResolver.kt`):** Full cross-platform parity with Web and Rust — `AssetResolver.resolve(...)` supports `fit` / `anchor` (with ancestor world-scale compensation and FLOAT VEC3 BIN fallback), `KHR_materials_variants` baking, PBR `materialOverrides` (including HDR emissive strength & variant mapping remap), 1× resource deduplication + per-`(variant, overrides)` mesh/material caching, `AssetResolver.parseCatalog(...)` (`catalog.json` strict allowlist), `AssetResolverCache` (bounded thread-safe LRU), and full glTF 2.0 cross-table + DFS cycle safety validation.
-   **Security & diagnostics:** Resolvers are strictly host/operator-only (never HTML attributes or MCP args), enforce symlink-safe `canonicalize()` containment (Rust) or origin+path prefix containment with `redirect: 'error'` and streaming byte cancellation (JS), validate all glTF cross-table indices and acyclic single-parent node graphs, block external URIs inside asset GLBs, strip embedded `extras.asset` on spliced nodes to prevent multi-pass recursion, and default to `16 MiB` / asset, `128 MiB` total, `250,000` tris / asset, `64` refs. Unresolved placeholders stay intact with structured codes: `ASSET_MISSING`, `ASSET_INVALID_ID`, `ASSET_LIMIT_EXCEEDED`, `ASSET_INVALID_GLB`, `ASSET_SPLICE_FAILED`, `ASSET_VARIANT_NOT_FOUND`.

### Incremental Scene Edits (`three-live/edits`: replace / append / remove)

For interactive staging ("add a hot pad on the counter", "remove this lamp"),
compile only a small delta script and splice it into the existing GLB instead
of recompiling the whole scene (splicing a 1,497-node house is ~37 ms and keeps
baked AO and `--batch-static=preserve-ids` indices):

```ts
import {SceneEditor} from 'three-live/edits';
const editor = new SceneEditor(el);
await editor.previewEdit({op: 'append', parent: 'Counter', replacement: deltaGlb,
                          transform: {translation: [0.3, 0.91, 0]}});
await editor.previewEdit({op: 'remove', target: 'Lamp'});   // detach-only
editor.acceptEdit(); // or rejectEdit() / undoEdit()
```

-   `op` defaults to `'replace'` (`target` + `replacement`). `append` takes
    `replacement`, optional `parent` (default: scene root list) and
    `transform` (TRS or `matrix`); existing node indices never change.
    `remove` takes `target` only and detaches without reindexing.
    `target` may be an array for `replace` / `remove`.
-   Detached content is compacted automatically once it wastes >= 4 MiB or
    25% of the BIN (indices renumber; names are kept), or on demand with
    `await editor.compact()`; `new SceneEditor(el, {autoCompact: false})`
    keeps raw indices stable.
-   Name the nodes you want to edit later (`mesh.name = 'Counter'`); names must
    be unique. Appending a duplicate name (or two appended nodes sharing one)
    is allowed but warns.
-   Skinned, instanced, LOD, animated, or `KHR_interactivity`-referenced
    subtrees fail closed. Same API on iOS/Android `SceneEditor`, and in
    `three-live/sandbox/edits` (`editSandboxedNode`). Details:
    [`docs/scene-edits.md`](scene-edits.md).

### AI Textures (`three_live_bake_textures`)

`mesh.userData.xr = { material: { preset: 'brick', prompt: '…' } }` asks for an
AI texture; until a texture pack has it, the preset is shown. Get the geometry
and presets right first. Then, only if the user wants photoreal surfaces and an
image endpoint is configured (`THREE_LIVE_AI_IMAGE_ENDPOINT`), call
`three_live_bake_textures` with `outputPath: 'scene.textures.json'`. It returns
a preset-vs-AI comparison image. Pass `texturePackPath` to `three_live_render`,
`three_live_convert`, `three_live_validate`, or `three_live_sim` to see or
export the textured scene. On the command line:

```bash
$ npx three-live-cli textures bake scene.js -o scene.textures.json --glb scene.glb
$ npx three-live-cli render scene.js --texture-pack scene.textures.json -o textured.png
```

### Reference-Driven Authoring (`reference`)

When the user supplies a photo, product shot, design mockup, sketch, or CAD
blueprint, pass it to `three_live_render` as `reference` (a local PNG/JPEG path
or a `data:image/...;base64,` URI; remote URLs are never fetched):

```json
{ "name": "three_live_render",
  "arguments": { "inputPath": "lamp.js", "reference": "lamp_photo.jpg", "view": "camera" } }
```

-   The scene renders at the reference's aspect ratio into a **REFERENCE |
    RENDER | OVERLAY | SILHOUETTE DIFF** sheet. On plain or transparent
    backgrounds the OVERLAY is auto-aligned for position and scale, and the DIFF
    panel marks render-only areas orange and reference-only areas cyan.
-   The JSON `reference` block reports `silhouetteIou` (scale/translation
    invariant), `referenceAspect` / `renderAspect` / `aspectError`,
    `silhouetteReliable`, and `guidance`. Aim for `silhouetteIou >= 0.85` and
    `|aspectError| < 0.05` when `silhouetteReliable` is true; for busy photo
    backgrounds or line-art sketches, judge by the OVERLAY panel.
-   Use `view: "front" | "right" | "top"` for orthographic blueprints and
    `view: "camera"` (default) for perspective photos, tuning `cameraPosition`,
    `cameraTarget`, and `cameraFov` to match the photo's perspective.
-   JPEG EXIF orientation is honored; PNG supports every color type, bit depth,
    transparency, and Adam7 interlacing.

You can also invoke the CLI directly from shell tools:

```bash
# 1. Structured JSON Diagnostics (TL100-TL402) + Spatial Frustum/Grounding/Lighting Linter
three-live-cli validate scene.js --json

# 2. 4-Up Quad Contact Sheet (Perspective + Front + Right + Top with 1m Grid & AABB Labels)
three-live-cli render scene.js -o preview.png --view=quad --grid --annotations

# 3. Multi-Frame Temporal Filmstrip or Animated GIF89a (`animate(t)` + KHR_interactivity Tweens)
three-live-cli render scene.js -o anim.png --frames=4 --duration=2.0 --trigger-select=crystal

# 4. Deterministic 60Hz Scenario & KHR_interactivity Simulation
three-live-cli sim scene.js --duration=5.0 \
  --actions='[{"at":0.2,"type":"select","target":"crystal"},{"at":0.5,"type":"moveCharacter","direction":[0,0,-1],"duration":1.5,"jump":true}]' \
  --json
```

### Agent Gym: Play a Scene Step by Step (`three_live_gym_reset` / `three_live_gym_step`)

`three_live_sim` runs a script you write up front. The gym lets an agent *play*
a scene instead: act, look at the result, and decide the next action. Use it to
check that a level is winnable, tune enemy speed or jump heights, or test
interactive scenes end to end.

"Gym" is the reinforcement-learning name for this kind of playable environment,
after OpenAI Gym (now Gymnasium): `reset` starts an episode, and each `step`
takes actions and returns an observation, a reward, and whether the episode is
done. No machine learning is involved; any agent (or script) that can call a
tool in a loop can use it.

```json
{ "name": "three_live_gym_reset",
  "arguments": { "inputPath": "level.js", "watch": ["Hero", "Coin"] } }
// -> { "sessionId": "gym-1", "tick": 0, "scenarioState": "running", "bodies": [...] }

{ "name": "three_live_gym_step",
  "arguments": { "sessionId": "gym-1", "ticks": 30,
                 "actions": [{ "type": "moveCharacter", "direction": [0, 0, -1], "jump": true }] } }
// -> { "tick": 30, "reward": 5, "events": ["objectiveComplete:Coin"],
//      "newObjectives": ["Coin"], "done": true, "scenarioState": "victory", ... }
```

-   Each step applies `actions` (same shapes as `three_live_sim`; `at` is a
    delay in seconds from the start of the step) and advances `ticks` 60 Hz
    ticks (default 30, max 600). `moveCharacter` lasts the whole step unless you
    pass `duration`.
-   Rigid bodies, joints, characters, and trigger zones run on the same code as
    the Android and iOS apps, so they move the way they do on a phone.
    `moveCharacter` speeds up and slows down smoothly, and `direction` is in
    scene space with a length of at most 1. Scenes with `agent`, `integrity`,
    `spawner`, or `objective` traits, zones of kind `damage`, `heal`, or
    `finish`, or a plain `physics: 'dynamic'` use a simpler approximation.
-   Zones report `zoneEnter:<zone>` and `zoneExit:<zone>` for the character, and
    `zoneEnter:<zone>:<node>` and `zoneExit:<zone>:<node>` for other bodies.
-   Every observation lists `bodies` (position, rotation, scale, visible,
    grounded, health, destroyed; at most 64, use `watch` to choose), `score`,
    `reward` (score gained this step), and the `events`, `audioCues`, and
    `newObjectives` fired during the step.
-   `done` turns true on `victory` (all `required: true` objectives done), on
    `defeat` (the character is destroyed), or at the 120 s / 240-step limit.
    Further steps fail; call `three_live_gym_reset` again.
-   Pass `includeFrame: true` (with `view`, `width`, `height`) to get a PNG of
    the state after the step.
-   The reset observation lists the `events` and `audioCues` fired at `t = 0`
    (`onSpawn`, `onStart`, trait registrations).
-   Episodes are deterministic: the same actions always give the same
    observations. Steps on static scenes take well under a millisecond; scenes
    with `animate(t)` or `requestAnimationFrame` re-run their script once per
    step (tens of milliseconds for typical scenes). Close sessions you are done
    with (`three_live_gym_close`); beyond 16 the least recently used is evicted.

Without MCP, use `three-live-cli gym`. One command per step suits shell-tool
agents; the session file holds the scene and every step, and each call replays
it deterministically:

```bash
three-live-cli gym reset level.js --session ep.json --watch Hero,Coin
three-live-cli gym step --session ep.json --ticks 30 \
  --actions '[{"type":"moveCharacter","direction":[0,0,-1]}]' --frame step.png
```

For scripts and RL harnesses, `three-live-cli gym play level.js` prints the
`t = 0` observation, then reads one JSON step per stdin line
(`{"actions": [...], "ticks": 30, "frame": "f.png"}`) and prints one observation
(or `{"error": ...}`) per line, keeping state in memory.

### Diagnostic Code Summary (`TL100-TL606`)

| Code    | Category | Meaning & Fix                        |
| :------ | :------- | :----------------------------------- |
| `TL100` | Compiler | JavaScript syntax error, uncaught    |
:         :          : runtime exception, or sandbox quota  :
:         :          : violation (includes 1-based          :
:         :          : `line`/`column`).                    :
| `TL101` | Compiler | Unsupported material                 |
:         :          : (`ShaderMaterial`,                   :
:         :          : `RawShaderMaterial`) downgraded to   :
:         :          : `MeshStandardMaterial`.              :
| `TL102` | Compiler | Unsupported geometry                 |
:         :          : (`IcosahedronGeometry`,              :
:         :          : `OctahedronGeometry`,                :
:         :          : `DodecahedronGeometry`,              :
:         :          : `TetrahedronGeometry`,               :
:         :          : `TubeGeometry`,                      :
:         :          : `PolyhedronGeometry`) approximated   :
:         :          : as sphere/cylinder.                  :
| `TL103` | Compiler | Blocked network/loader API           |
:         :          : (`THREE.GLTFLoader`,                 :
:         :          : `TextureLoader`, `fetch`) inside     :
:         :          : sandbox; use `<three-live            :
:         :          : src="...">`.                         :
| `TL104` | Compiler | `requestAnimationFrame` used in      |
:         :          : static `.glb`/`.usdz` export; prefer :
:         :          : `userData.xr.orbit` or               :
:         :          : `userData.interactivity`.            :
| `TL105` | Compiler | Sandbox quota or timeout exceeded    |
:         :          : (vertices, indices, meshes, nodes,   :
:         :          : textures, heap, script size, loop    :
:         :          : cap, or exec ceiling). Simplify the  :
:         :          : scene, share textures, use           :
:         :          : `InstancedMesh`, or pass             :
:         :          : `--limits-profile web\|studio` for   :
:         :          : trusted local authoring.             :
| `TL108` | Compiler | Non-fatal portability warning: scene |
:         :          : compiled under relaxed               :
:         :          : `--limits-profile` / `--max-*` caps  :
:         :          : but exceeds strict mobile/untrusted  :
:         :          : sandbox defaults.                    :
| `TL110` | Compiler | Unknown `THREE.*` symbol error with  |
:         :          : Levenshtein typo suggestion (replaces:
:         :          : silent no-op proxy).                 :
| `TL111` | Compiler | Browser-only or network Three.js API |
:         :          : rejected in headless sandbox         :
:         :          : (`OrbitControls`, `EffectComposer`,  :
:         :          : `GLTFLoader`, remote                 :
:         :          : `TextureLoader.load(url)`,           :
:         :          : `AudioListener`,                     :
:         :          : `renderer.setRenderTarget()`).       :
| `TL112` | Compiler | Material lowering fallback (e.g.,    |
:         :          : `ShaderMaterial` /                   :
:         :          : `RawShaderMaterial` downgraded to    :
:         :          : `MeshStandardMaterial`; use          :
:         :          : `THREE.TSL` for portable shaders).   :
| `TL113` | Compiler | Scene/light/camera lowering fallback |
:         :          : (e.g., `RectAreaLight` approximated  :
:         :          : as ambient light in glTF/USDZ).      :
| `TL114` | Compiler | Partial attribute/feature lowering   |
:         :          : note during glTF/USDZ conversion.    :
| `TL201` | Schema   | Unrecognized `userData.xr` or        |
:         :          : `userData.interactivity` key with    :
:         :          : Levenshtein typo suggestion (e.g.,   :
:         :          : `grabbable` -> `grab`, `onClick` ->  :
:         :          : `onSelect`).                         :
| `TL202` | Schema   | Malformed `userData.xr` shape        |
:         :          : (`xr.tap`, array `xr.explode`/       :
:         :          : `xr.dimensions`) or out-of-range     :
:         :          : numeric trait clamped to valid       :
:         :          : domain (`dwellMs`, `bloom.strength`, :
:         :          : `outline.thickness`,                 :
:         :          : `splat.shDegree`).                   :
| `TL203` | Schema   | Unsafe URL or anchor ID rejected     |
:         :          : (`safeMediaUrl`, `isAllowedLiveUrl`, :
:         :          : `safeAnchorId`).                     :
| `TL204` | Schema   | Broken node reference                |
:         :          : (`orbit.target`, `joint.target`,     :
:         :          : `ik.root`/`mid`/`effector`/`target`, :
:         :          : `spawner.template`,                  :
:         :          : `interactivity.*.target`).           :
| `TL205` | Schema   | Unnamed interactive or spatial mesh  |
:         :          : (`mesh.name === ""`); assign a       :
:         :          : unique `mesh.name`.                  :
| `TL206` | Schema   | `userData.xr.material.prompt` is     |
:         :          : empty, longer than 500 characters    :
:         :          : (error), or has no `preset` fallback :
:         :          : (warning).                           :
| `TL210` | Kit      | Unknown option key passed to a       |
:         :          : domain kit constructor or group      :
:         :          : helper, with Levenshtein typo        :
:         :          : suggestion (e.g., `faceWidth` ->     :
:         :          : `thickness`, `innerRadius` ->        :
:         :          : `boreRadius`).                       :
| `TL211` | Kit      | Invalid enum option value passed to  |
:         :          : a domain kit constructor or group    :
:         :          : helper, listing allowed values.      :
| `TL301` | Spatial  | Empty scene (`meshCount == 0` or     |
:         :          : `vertexCount == 0`).                 :
| `TL302` | Spatial  | Camera position is enclosed inside a |
:         :          : mesh's world AABB.                   :
| `TL303` | Spatial  | Mesh is outside the camera frustum   |
:         :          : (or scenes fill `< 1%` / `> 95%` of  :
:         :          : the viewport).                       :
| `TL304` | Spatial  | Scene diagonal is microscopic (`<    |
:         :          : 0.01 m`) or gigantic (`> 200 m`,     :
:         :          : e.g. millimeter units).              :
| `TL305` | Spatial  | Metallic PBR materials (`metalness > |
:         :          : 0.5`) with no scene lights and no    :
:         :          : `environment`.                       :
| `TL306` | Spatial  | Two non-floor sibling meshes share   |
:         :          : `> 80%` AABB intersection volume     :
:         :          : (accidental duplicate placement).    :
| `TL307` | Spatial  | Scene or `character`/`physics:       |
:         :          : "dynamic"` mesh is floating          :
:         :          : (`min.y > 0.25 m`) or buried (`min.y :
:         :          : < -0.5 m`).                          :
| `TL308` | Spatial  | Two opaque meshes anywhere in the    |
:         :          : hierarchy (incl. instances) have     :
:         :          : same-facing faces `< 5 mm` apart     :
:         :          : overlapping `> 0.05 m²` (z-fighting  :
:         :          : flicker).                            :
| `TL401` | HTML     | `<three-live>`                       |
:         :          : contains `<script                    :
:         :          : type="text/three">` without          :
:         :          : `allow-client-scripts`.              :
| `TL402` | HTML     | Spatial XR attributes/slots          |
:         :          : (`xr-hands`, `gemini-live`,          :
:         :          : `plugins`, `slot="spatial"`) placed  :
:         :          : on `<three-live>` (ensure XR plugins :
:         :          : are loaded).                         :
| `TL601` | A11y     | Foreground mesh luminance contrast   |

\: : : `< 3.0:1` (WCAG 2.1 SC 1.4.11) : : : : against dark studio viewport. : |
`TL602` | A11y | 3D text / label contrast `< 4.5:1` | : : : (WCAG 2.1 SC
1.4.3). : | `TL603` | A11y | Interactive target covers `< 0.4%` | : : : of
viewport (`< 2.5°` XR visual : : : : angle, WCAG 2.2 SC 2.5.8). : | `TL604` |
A11y | Interactive node missing descriptive | : : : `mesh.name` or
`userData.xr.label` : : : : (`info` suggestion). : | `TL605` | A11y | Continuous
`orbit.speed > 2.5 rad/s` | : : : or `follow.stiffness > 25` (`info` : : : :
vestibular comfort suggestion). : | `TL606` | A11y | Interactive siblings of
identical | : : : size rely on red-green hue alone : : : : (`info` CVD
suggestion). :
