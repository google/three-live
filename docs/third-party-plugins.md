# Third-Party Plugin & Ecosystem Integration Contract

`three-live` runs real upstream Three.js (`r171`) for headless authoring and compiles scenes to portable **glTF/GLB** and **Apple USDZ** across Web, iOS / visionOS, Android, and the Rust CLI.

Rather than reimplementing domain-specific loaders, CSG kernels, or physics engines, `three-live` prioritizes **ecosystem reuse** through four well-defined integration routes. This document defines the contract for third-party plugins, external geometry providers, and native kernels.

---

## 1. Choosing an Integration Route

| Route | When to use | Platforms | Reference examples |
| :--- | :--- | :--- | :--- |
| **1. External execution → GLB + `node.extras`** | Heavy toolchains, DOM/WASM/network loaders, or copyleft/MPL-licensed libraries | Web, iOS, Android, CLI (immediately) | `urdf-loader` (Node/`linkedom` → GLB + joint metadata), `tscircuit` (`tsci export --format glb`), `@ifc-lite/*` (external GLB), large molecular surfaces |
| **2. In-sandbox trusted JS extension (`registerPlugin`)** | Lightweight, pure-JS parametric geometry constructors running on real headless Three.js `r171` | Web, iOS, Android, CLI (via compiler bundle) | `three/examples/jsm/*`, `three-bvh-csg`, stripped `@dgreenheck/ez-tree`, built-in domain kits |
| **3. Shared Rust core kernel (`compiler/`)** | Compute-heavy kernels needed natively across iOS, Android, CLI, and WASM | Web, iOS, Android, CLI | Pure-Rust, `Apache-2.0`/`MIT`-only crates (e.g. opt-in `rapier3d`) |
| **4. Web renderer add-on** | Web-only rendering/tooling layers over standard Three.js | Web (or all platforms if paired with native) | `three-mesh-bvh`, `three/tsl` (user-facing features still require native parity per [`docs/parity.md`](parity.md)) |

---

## 2. Route 1: External Execution → GLB + `node.extras`

The preferred route for any library that requires network fetches, filesystem access, DOM APIs, WASM, large asset payloads, or non-`Apache-2.0`/`MIT` licenses:

1. **Run the upstream tool outside the sandbox** (host JS, build step, or backend service) and emit standard **glTF 2.0 / GLB**.
2. **Preserve domain identity in `node.extras`**: attach stable IDs, net/pin/joint/residue metadata, or semantic tags as plain JSON objects on `node.extras` (or `userData` before `scene.toGLB()`, which `three-convert.ts` serializes via `toSafeExtrasJson` up to the 20,000-value / depth-32 budget).
3. **Interactive rigging**: emit standard `KHR_interactivity` graphs or `userData.xr.*` traits (15 KB JSON cap per node; see `three-live/src/xr-trait-schema.ts`) so Web, iOS, and Android runtimes drive joints, doors, or switches identically.
4. **Never conceal missing assets**: if an external asset fails to load or fails validation, emit a structured diagnostic and render an explicit placeholder rather than silently dropping geometry.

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
      // 3. Optionally attach author-time frames on this.userData.frames (not exported to GLB).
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
   - Constructors may attach local attachment frames on `geometry.userData.frames` (`Record<string, { position: [number, number, number]; normal: [number, number, number]; up: [number, number, number] }>`). `geometry.userData` is author-time only and is not copied into GLB.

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
