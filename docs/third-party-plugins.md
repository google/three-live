# Third-Party Plugin & Ecosystem Integration Contract

`three-live` runs real upstream Three.js (`r171`) for headless authoring and compiles scenes to portable **glTF/GLB** and **Apple USDZ** across Web, iOS / visionOS, Android, and the Rust CLI.

Rather than reimplementing domain-specific loaders, CSG kernels, or physics engines, `three-live` prioritizes **ecosystem reuse** through four well-defined integration routes. This document defines the contract for third-party plugins, external geometry providers, and native kernels.

---

## 1. Choosing an Integration Route

| Route | When to use | Platforms | Reference examples |
| :--- | :--- | :--- | :--- |
| **1. External execution → GLB + `node.extras`** | Heavy toolchains, DOM/WASM/network loaders, file-format importers, or copyleft/MPL-licensed libraries | Web, iOS, Android, CLI (immediately) | Any tool that exports glTF 2.0 (see [§2.4](#24-example-tools)) |
| **2. In-sandbox trusted JS extension (`registerPlugin`)** | Lightweight, pure-JS parametric geometry constructors running on real headless Three.js `r171` | Web, iOS, Android, CLI (via compiler bundle) | `three/examples/jsm/*`, `three-bvh-csg`, built-in domain kits |
| **3. Shared Rust core kernel (`compiler/`)** | Compute-heavy kernels needed natively across iOS, Android, CLI, and WASM | Web, iOS, Android, CLI | Pure-Rust, `Apache-2.0`/`MIT`-only crates (e.g. opt-in `rapier3d`) |
| **4. Web renderer add-on** | Web-only rendering/tooling layers over standard Three.js | Web (or all platforms if paired with native) | `three-mesh-bvh`, `three/tsl` (user-facing features still require native parity per [`docs/parity.md`](parity.md)) |

---

## 2. Route 1: External Execution → GLB + `node.extras`

The preferred route for any tool that requires network fetches, filesystem access, DOM APIs, WASM, large asset payloads, file-format parsing, or non-`Apache-2.0`/`MIT` licenses. By default, `three-live` ships **no converters or adapters** for third-party tools: you run the tool yourself, and `three-live` provides the contract for bringing its output in.

> **Exception — Optional robotics offline CLI (`three-live-robotics`):** Because URDF and MCAP are the dominant robot description and recording formats and require preserving `threeLive.robotics` joint, limit, mimic, frame, and replay metadata during conversion, `three-live` ships an optional external Rust CLI in [`robotics/cli/`](../robotics/cli/) (`three-live-robotics`). It runs strictly outside the sandbox as a separate binary with zero bytes added to base `three-live` web bundles or mobile runtimes.

### 2.1 Workflow

1. **Export glTF 2.0 / GLB from the external tool** on the host (desktop app, build step, or backend service), following that tool's own documentation.
2. **Optionally tag nodes** with the `node.extras` conventions in [§2.3](#23-nodeextras-conventions) (either in the tool, in a post-processing step, or by setting `userData` before `GLTFExporter` / `scene.toGLB()`), so `three-live` layers, selection, and interactivity work on the imported model.
3. **Reference the asset by ID from the scene** with a placeholder whose `userData.asset` names it. The sandbox stays zero-network.
4. **Register a host resolver** that maps IDs to approved GLB bytes. `AssetResolver` splices the GLB in place of the placeholder on Web, iOS, Android, and the CLI.
5. **Never conceal missing assets:** if an external asset fails to load or fails validation, `AssetResolver` emits a structured diagnostic and keeps the explicit placeholder rather than silently dropping geometry.

### 2.2 `three-live` code

Scene script (runs in the sandbox, on any platform):

```js
const board = new THREE.Mesh(
  new THREE.BoxGeometry(0.1, 0.002, 0.08), // visible placeholder footprint
  new THREE.MeshStandardMaterial({color: 0x94a3b8}),
);
board.name = 'MainBoard';
board.userData.asset = {id: 'pcb/main-board', fit: 'contain', anchor: 'bottom'};
scene.add(board);
```

Web host (see [`docs/three-live.md`](three-live.md#host-glb-asset-resolver-three-liveassets) for limits, per-element resolvers, and events):

```js
import {createUrlAssetResolver, parseAssetCatalog, setAssetResolver} from 'three-live/assets';

const catalog = parseAssetCatalog(await (await fetch('/assets/catalog.json')).json());
setAssetResolver(createUrlAssetResolver('/assets/', {catalog}));
```

CLI / MCP: `three-live-cli --asset-dir ./assets convert scene.js -o out.glb` (with an optional `./assets/catalog.json`). iOS and Android expose the same contract through their native `AssetResolver` APIs.

### 2.3 `node.extras` conventions

Attach plain JSON to `node.extras` (or to `userData` before export; `three-convert.ts` serializes it via `toSafeExtrasJson` up to the 20,000-value / depth-32 budget):

| Field | Meaning | Used by |
| :--- | :--- | :--- |
| `layer` | Layer name (e.g. `'F.Cu'`, `'robotics'`, `'Floor 2'`) | `three-live/layers`, CLI `render --layers`, native `LayersController` |
| `designator`, `net`, `pins` | Electronics component ID, net name, pin list | Selection details |
| `xr.joint` (set as `userData.xr.joint` before export) | Joint type, axis, and limits for articulated assemblies | Spatial plugins, simulation |
| `KHR_interactivity` / `userData.xr.*` | Behaviors (doors, switches, toggles); 15 KB JSON cap per node | Web, iOS, and Android runtimes identically |
| Any other stable ID | Residue IDs, part numbers, BIM GUIDs | Selection details, semantic document |

### 2.4 Example tools

These are examples of tools that can produce glTF 2.0 for this workflow. They are **not endorsements or tested integrations**; each tool's own documentation is the source of truth for exporting glTF.

- **Electronics / PCB:** [tscircuit](https://github.com/tscircuit/tscircuit), [KiCad](https://www.kicad.org/)
- **Robotics (URDF / MJCF / MCAP):** [`three-live-robotics`](../robotics/cli/) (first-party optional Rust CLI emitting `threeLive.robotics` v1 GLB & `.tlrec`), [urdf-loaders](https://github.com/gkjohnson/urdf-loaders)
- **CAD / BIM:** [FreeCAD](https://www.freecad.org/), [Blender](https://www.blender.org/), IFC tools such as [IfcOpenShell](https://ifcopenshell.org/) and [ifc-lite](https://github.com/LTplus-AG/ifc-lite)
- **Vegetation:** [EZ-Tree](https://github.com/dgreenheck/ez-tree) (for lightweight in-sandbox editable trees and plants, use `THREE.Landscape` — its `createTree` and `createPlantPatch` helpers set `userData.asset` swap hooks so external glTF 2.0 models can replace them via `AssetResolver`)
- **Molecular:** [Mol*](https://molstar.org/), [NGL](https://github.com/nglviewer/ngl)
- **Asset libraries:** [Poly Haven](https://polyhaven.com/models), [Amazon Berkeley Objects](https://amazon-berkeley-objects.s3.amazonaws.com/index.html) (for lightweight in-sandbox editable furniture, use `THREE.Furniture` — every piece sets `userData.asset = {id: 'furniture/<piece>', fit: 'contain', anchor: 'bottom'}` and `userData.clearance` so vendor or catalog glTF 2.0 models can replace them via `AssetResolver`)

---

## 3. Route 2: In-Sandbox Trusted JS Extensions (`registerPlugin`)

A trusted JS extension registers parametric constructors under a **single scoped namespace on `THREE`** (for example, `THREE.MyDomain.*`) via `registerPlugin` and `registerWorkerExtensionInstaller`:

```ts
import {
  getSharedRegistry,
  registerPlugin,
  registerWorkerExtensionInstaller,
  type ThreeLivePlugin,
} from 'three-live';

export function installMyDomain(threeNs: any, reg?: any) {
  const { BufferGeometry, BufferAttribute } = threeNs;

  class MyPartGeometry extends BufferGeometry {
    constructor(opts: { radius?: number; segments?: number } = {}) {
      super();
      // 1. Clamp all numeric inputs and enforce hard loop bounds.
      const r = Math.min(10, Math.max(0.01, Number.isFinite(opts.radius) ? opts.radius! : 0.5));
      const segs = Math.min(64, Math.max(3, Math.round(Number.isFinite(opts.segments) ? opts.segments! : 16)));
      // 2. Populate position, normal, uv, and index via threeNs.BufferAttribute.
      // 3. Optionally attach author-time frames on this.userData.frames (exported to GLB only on objects with a `semanticId`).
    }
  }

  Object.freeze(MyPartGeometry.prototype);
  const MyDomain = Object.freeze({ MyPartGeometry });

  if (reg && typeof reg === 'object') {
    if (!reg.authorNamespace) reg.authorNamespace = {};
    reg.authorNamespace.MyDomain = MyDomain;
  }
  return { MyDomain };
}

export const myDomainPlugin: ThreeLivePlugin = {
  name: 'my-domain',
  onRegister() {
    registerWorkerExtensionInstaller(installMyDomain);
    const reg = getSharedRegistry();
    const threeNs = reg.threeNamespace ?? (globalThis as Record<string, unknown>).THREE;
    if (threeNs) installMyDomain(threeNs, reg);
  },
};

registerPlugin(myDomainPlugin);
```

### Mandatory Requirements for In-Sandbox Extensions

1. **Single `BufferGeometry` identity:** Extend `threeNs.BufferGeometry` and instantiate `threeNs.BufferAttribute` from the `threeNs` argument (or share the single `three@0.171.0` module instance). Never bundle a second copy of `three`.
2. **`Function.prototype.toString()` self-containment:** Web Worker sandboxes serialize every registered installer via `Function.prototype.toString()`. The installer function MUST have **zero module-scope closures or external variable references**.
3. **`boa_engine` compatibility (iOS, Android, CLI):**
   - Pure ECMAScript only: **no WASM, no `document`/`window`/`fetch`, no `structuredClone`, no Node built-ins**.
   - Keep worst-case execution well below `boa_engine`'s **2,000 ms** debug ceiling.
4. **Strict namespace scoping & prototype freezing:**
   - Expose constructors under a single `reg.authorNamespace.<Namespace>` object; do **not** attach aliases directly to root `THREE` or `globalThis`.
   - Freeze the namespace object and every exported constructor's `.prototype` so untrusted scene scripts cannot tamper with extension internals.
5. **Determinism & bounded quotas:**
   - Identical inputs MUST produce byte-identical vertex buffers and GLB output (no `Math.random()`, `Date.now()`, or iteration over non-deterministic keys).
   - Clamp every numeric parameter (`NaN`, `Infinity`, negative, and extreme values) and enforce explicit upper bounds on vertex/segment/iteration counts.
6. **Geometry hygiene & lowering diagnostics:**
   - Solid meshes MUST be watertight 2-manifold with finite positions, unit outward normals, finite UVs, and strictly positive signed volume.
   - Authoring scenes must compile through `scene.toGLB()` and `scene.toUSDZ()` without triggering fatal lowering errors (`TL110`–`TL114`).
7. **Author-time `frames` (optional):**
   - Constructors may attach local attachment frames on `geometry.userData.frames` (`Record<string, { position: [number, number, number]; normal: [number, number, number]; up: [number, number, number] }>`). `geometry.userData` is author-time only and is not copied into GLB, with one exception: when the object using the geometry has a `userData.semanticId`, its `frames` are exported to `node.extras.frames`. Frames set directly on the object's own `userData.frames` are always exported and take precedence.

---

## 4. Route 3: Shared Rust Core Kernels (`compiler/`)

Any crate added to `compiler/` is compiled for Linux (`musl`/glibc), macOS, iOS (`aarch64-apple-ios` + simulator XCFramework), Android NDK (`arm64-v8a` / `x86_64`), and `wasm32`:

- **Pure Rust only:** Do not add crates requiring C/C++ FFI (`cc`, `cmake`, `cxx`) to `compiler/` — they break cross-compilation across `musl`, XCFramework, Android NDK, and `wasm32`.
- **License purity:** Only `Apache-2.0`, `MIT`, or `BSD`-compatible crates are permitted in `compiler/`. Copyleft or file-copyleft crates (such as `MPL-2.0`, `LGPL`, `GPL`) must remain strictly external (Route 1).
- **Opt-in features:** Heavy kernels (e.g. physics) must be gated behind Cargo feature flags so default compiler binaries stay small.

---

## 5. Cross-Platform Parity & Automated Verification

- **Parity manifest:** Any first-party plugin or extension bundled with `three-live` must land on Web, iOS, and Android in the same PR with a test per platform and an entry in [`docs/parity.json`](parity.json) (enforced by `three-live/tests/parity_manifest_test.ts`; see `AGENTS.md` §6).
- **Automated contract tests:**
  - `three-live/tests/plugin_contract_test.ts` — verifies `registerPlugin` + `registerWorkerExtensionInstaller` `toString()` serialization, single `BufferGeometry` identity, deterministic GLB/USDZ compilation, `node.extras` preservation, frozen-prototype isolation, and adversarial parameter clamping.
  - `three-live/tests/three_ecosystem_jsm_test.ts` — verifies unmodified upstream `three/examples/jsm/*` modules compile end-to-end with zero lowering warnings.

---

## 6. Upcoming Integration Hooks

The following host-level surfaces are tracked on the platform roadmap and will extend (not replace) the contract above once landed:

- **Standalone `three-live/sandbox` & `three-live/r3f`:** Will expose `registerPlugin` / worker-extension hooks directly on `ThreeLiveSandbox` so vanilla Three.js and React Three Fiber apps can load third-party parametric extensions without `<three-live>`.
- **Semantic Scene Document (`describeType` / `apply`):** Third-party parametric constructors registered under Route 2 will be able to declare parse-and-clamp property schemas so the semantic document layer can validate and regenerate them as first-class geometry providers across Web, iOS, Android, and CLI.
