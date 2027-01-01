# Sandboxing untrusted Three.js in your own app (`three-live/sandbox`, `three-live/r3f`)

Three-Live's sandbox, behavior runtime, and semantic editing work without
`<three-live>`. Use them when you already render with Three.js, React Three
Fiber, Drei, or your own engine, and you need to run code you don't trust:
scenes written by an LLM, by your users, or fetched from somewhere else.

The untrusted script runs in a locked-down Web Worker (or an opaque-origin
iframe plus Worker). What comes back is plain, validated data (a glTF
descriptor and a binary buffer). Your page rebuilds that into ordinary
`THREE.Object3D`s with *your* copy of `three`, so the result is a normal scene
graph you can add to any `THREE.Scene` or R3F `<Canvas>`.

| Package | Script / Asset | Runs on |
| :--- | :--- | :--- |
| `three-live/sandbox` | `three-live-sandbox.min.js` | Main thread. Bundles no `three`, `ThreeJsView`, or `<three-live>`. |
| `three-live/sandbox/edits` | `three-live-sandbox-edits.min.js` | Main thread, opt-in node editing. |
| `three-live/sandbox/ai` | `three-live-sandbox-ai.min.js` | Main thread, opt-in LLM editing. |
| `three-live/assets` | `three-live-assets.min.js` | Main thread, opt-in host GLB `userData.asset` splicer (`< 18 KB gz`), URL/cache helpers & `catalog.json` parser. |
| `three-live/r3f` | `three-live-r3f.min.js` | Main thread, React. Peer deps: `react`, `three`, `@react-three/fiber`. |
| `three-live/sandbox-engine.min.js` | `three-live-sandbox-engine.min.js` | Inside the sandbox Worker only (headless Three.js r171 + exporters). |
| `three-live/three-live-sandbox.html` | `three-live-sandbox.html` | Only for `mode: 'iframe'`. |

## Serve the engine

The Worker loads the authoring engine from a URL. Serve
`three-live-sandbox-engine.min.js` (and `three-live-sandbox.html` if you use
iframe mode) from your origin and point the sandbox at them:

```ts
import engineUrl from 'three-live/sandbox-engine.min.js?url'; // Vite
const sandbox = new ThreeLiveSandbox({engineSrc: engineUrl});
```

Without a bundler, `new URL('./three-live-sandbox-engine.min.js', import.meta.url).href`
works too. Inline-engine hosts (opaque origins, strict CSP without
`worker-src https:`) can pass `engineSource: text` instead.

`engineSrc`, `engineSource`, and `iframeSrc` apply to that `ThreeLiveSandbox`
only. They don't change the page-wide `setSandboxEngineSrc` /
`setSandboxIframeSrc` settings, so several sandboxes (and any `<three-live>`
elements) can use different engines on the same page. Domain kits and the
iframe page resolve next to the instance's `engineSrc`.

## Plain Three.js

```ts
import * as THREE from 'three';
import {ThreeLiveSandbox} from 'three-live/sandbox';

const sandbox = new ThreeLiveSandbox({engineSrc, mode: 'worker'});
const generated = await sandbox.compileToThree(llmCode, THREE);
scene.add(generated.scene);

// Clicks drive KHR_interactivity (`userData.interactivity` in the script).
const [hit] = raycaster.intersectObject(generated.scene, true);
if (hit) generated.interactivity?.select(hit);

renderer.setAnimationLoop(() => {
  generated.interactivity?.tick(clock.getDelta());
  renderer.render(scene, camera);
});

// Later: replace it, and free every GPU resource it created.
scene.remove(generated.scene);
generated.dispose();
```

`compileToThree` returns:

- `scene`: a `THREE.Group`.
- `nodes`: `readonly THREE.Object3D[]`, indexed 1:1 with `glbData.gltf.nodes`.
  Each one has `userData.gltfNodeIndex` and `userData.semanticId` (the
  authored `semanticId` if the node has one, otherwise the node name), plus the
  script's `userData` (for example `userData.xr`).
- `nodesByName`: `ReadonlyMap<string, THREE.Object3D>` (a `Map`, not a plain
  object—use `.get('MyNode')` or `[...nodesByName.keys()]` rather than
  `Object.keys()` or bracket indexing; if multiple nodes share a name, the first
  wins).
- `materials`, `lights`, `cameras`, `animations` (`THREE.AnimationClip`).
- `interactivity`: a `ThreeInteractivityRuntime`, or `null` if the scene has no
  behavior graph.
- `glbData`: the validated data, for export or further edits.
- `stats` and `dispose()`.

### Passing slider or UI parameters

`compile` and `compileToThree` do not accept a separate `params` option. For
parametric configurators and sliders, serialize validated plain values with
`JSON.stringify` into a frozen prelude before the script, and pass an
`AbortController` `signal` so fast drags cancel in-flight compiles:

```ts
let controller: AbortController | null = null;
let current: Awaited<ReturnType<typeof sandbox.compileToThree>> | null = null;

async function recompute(count: number, scale: number, userCode: string) {
  controller?.abort();
  controller = new AbortController();

  const prelude = `const params = Object.freeze(${JSON.stringify({
    count: Math.max(1, Math.min(100, Math.round(count))),
    scale: Number.isFinite(scale) ? scale : 1,
  })});\n`;

  const next = await sandbox.compileToThree(prelude + userCode, THREE, {
    signal: controller.signal,
  });
  if (current) {
    scene.remove(current.scene);
    current.dispose();
  }
  current = next;
  scene.add(next.scene);
}
```

If you want to preserve the previous scene when a script fails or is aborted,
catch errors around `compileToThree` (and ignore `AbortError`).

## React Three Fiber

```tsx
import * as React from 'react';
import * as THREE from 'three';
import {Canvas, useFrame} from '@react-three/fiber';
import {Environment, OrbitControls} from '@react-three/drei';
import {createR3FAdapter} from 'three-live/r3f';

const {SandboxedScene, useSandboxedScene} =
    createR3FAdapter({React, THREE, r3f: {useFrame}});
// Add `edits: editSandboxedNode` (from 'three-live/sandbox/edits') to enable
// `useSandboxedScene(...).editNode`.

export function Preview({code}: {code: string}) {
  return (
    <Canvas camera={{position: [3, 2, 4]}}>
      <Environment preset="studio" />
      <OrbitControls makeDefault />
      <SandboxedScene
        code={code}
        engineSrc={engineUrl}
        onError={(e) => console.warn('Rejected:', e.message)}
      />
    </Canvas>
  );
}
```

You pass in `React`, `THREE`, and `useFrame` so the adapter always uses your
app's copies (no duplicate React or Three.js). When `code` changes, the adapter
cancels any compile still running, swaps in the new scene, and disposes the old
one. It also drives the behavior graph from `useFrame` and routes `onClick` to
`interactivity.select`. Use `useSandboxedScene(code, options)` when you want
`status`, `error`, `compileMs`, `stats`, or `editNode` yourself.

## `<model-viewer>` and `XR Blocks`

Because `ThreeLiveSandbox` is renderer-independent, it also plugs into sibling
Google web libraries:

```ts
// Feed a stock <model-viewer> element from a sandboxed script:
const sandbox = new ThreeLiveSandbox({engineSrc, transfer: 'glb'});
const {glbBuffer} = await sandbox.compile(llmCode);
if (glbBuffer) {
  const url = URL.createObjectURL(new Blob([glbBuffer], {type: 'model/gltf-binary'}));
  modelViewer.src = url; // revoke previous Blob URL when swapping scenes
}
```

In an [`XR Blocks`](https://github.com/google/xrblocks) `xb.Script` scene, call
`await sandbox.compileToThree(llmCode, THREE)` and `this.add(generated.scene)`
just like plain Three.js (and use `three-live/kits/*` directly on `THREE`).

## Editing one part of a scene

Node editing is a separate, opt-in import (`three-live/sandbox/edits`) so apps
that only display scenes don't ship the splicer. `editSandboxedNode` compiles a
replacement in the sandbox, splices it into the current scene with the same
constraint grading as `three-live/edits`, and returns a new hydrated scene:

```ts
import {editSandboxedNode} from 'three-live/sandbox/edits';

const {scene: next, receipt} = await editSandboxedNode(sandbox, generated, {
  target: 'TableTop',
  replacementScript: newTableCode,
  preserveTransform: true,
  constraints: {preserveHeight: {tolerance: 0.05}},
}, THREE);
if (next) {
  scene.remove(generated.scene);
  generated.dispose();
  scene.add(next.scene);
} else {
  console.warn(receipt.errors); // e.g. ['Constraint failed: preserveHeight']
}
```

If any constraint fails, `scene` is `null`, `receipt.status` is `'rejected'`,
and the current scene is left as it was.

`editSandboxedNode` also takes `op: 'append'` (with `parent` and `transform`)
and `op: 'remove'` (no `replacementScript` needed); see
[`docs/scene-edits.md`](scene-edits.md#edit-ops-replace-append-remove):

```ts
await editSandboxedNode(sandbox, generated, {
  op: 'append',
  parent: 'Counter',
  transform: {translation: [0.3, 0.91, 0]},
  replacementScript: hotPadCode,
}, THREE);
await editSandboxedNode(sandbox, generated, {op: 'remove', target: 'Lamp'}, THREE);
```

## Editing with an LLM

`three-live/sandbox/ai` brings `<three-live>`'s `editScene` to your own app.
It uses the same prompt, SEARCH/REPLACE patching, selection checks, and one
automatic repair turn. Every candidate compiles in the sandbox first, and only
an accepted scene reaches `onScene`:

```ts
import {createAIEditableSession, createAIChatProvider} from 'three-live/sandbox/ai';

const session = createAIEditableSession({
  sandbox,
  THREE,
  provider: createAIChatProvider({endpoint: '/api/llm', model: 'gemini-2.5-flash'}),
  onScene: (next, prev) => {
    if (prev) scene.remove(prev.scene); // prev is disposed after this returns
    scene.add(next.scene);
  },
});
await session.load(initialCode);

session.selection = [hit.object.name]; // optional: what the user clicked
const result = await session.editScene('make the roof red');
if (!result.applied) console.warn(result.error);
await session.undoEdit();
```

Keep API keys on your server: point the provider at your own backend, or pass
any object with `complete({messages, signal}) => Promise<string>`. In React,
store `next` in state from `onScene` and render `<primitive object={next.scene} />`.

## Transfer formats

| `transfer` | Worker sends | Host does | Use when |
| :--- | :--- | :--- | :--- |
| `'structured'` (default here) | glTF JSON + transferred `bin` `ArrayBuffer` + raw RGBA8 texture buffers | sanitize JSON, view `bin` directly, upload textures as `DataTexture` | You hydrate into your own scene graph. |
| `'glb'` | one `.glb` `ArrayBuffer` | parse GLB | You also want the `.glb` (download, cache, `GLTFLoader`). |

In `'structured'` mode, textures the script creates (`DataTexture`,
`CanvasTexture`, procedural presets) arrive as raw RGBA8 pixels in
`glbData.rawImages` instead of base64 PNG data URIs. The hydrator uploads them
as `THREE.DataTexture`s right away, so there's no asynchronous image decode on
your main thread and no texture pop-in. The sandbox worker does the conversion
(about 20 ms per 1024x1024 texture), and the transfer is about 25% smaller than
the data URI. When you need a strict glTF document (export, `three-live/edits`),
`materializeRawImages(glbData)` or `packGLBDataToArrayBuffer` turns them back
into PNG data URIs losslessly.

Measured with real Three.js (serialize + transfer prep + hydrate, Node 24):
0.5 ms vs 0.9 ms for a 5-mesh scene, and 2.9 ms vs 7.2 ms for 100 meshes.

Both modes describe the same scene, including lights: lights travel only as
glTF `KHR_lights_punctual`. Three-Live writes those when at least one light in
the script casts shadows (`light.castShadow = true`); until then, the script is
treated as relying on the viewer's studio lighting and `generated.lights` is
empty, so light the scene yourself (for example a Drei `<Environment>`).

## Composing approved external GLB assets (`three-live/assets`)

Keep the sandbox zero-network while letting scripts drop in deduplicated vendor/hero `.glb` models via `node.userData.asset = { id, fit, anchor, variant, materialOverrides }`. Import the opt-in **`three-live/assets`** entry point (or pass `resolveAssets: resolveAssetsInGlb` explicitly):

```ts
import {ThreeLiveSandbox} from 'three-live/sandbox';
import {
  resolveAssetsInGlb,
  createUrlAssetResolver,
  createCachedAssetResolver,
  parseAssetCatalog,
} from 'three-live/assets';

const catalog = parseAssetCatalog(await (await fetch('/assets/catalog.json')).json());
const assetResolver = createCachedAssetResolver(
  createUrlAssetResolver('/assets/', {catalog, maxBytes: 16 * 1024 * 1024, timeoutMs: 15_000}),
  {maxEntries: 64, maxTotalBytes: 128 * 1024 * 1024},
);

const sandbox = new ThreeLiveSandbox({
  engineSrc,
  assetResolver, // pass `null` to opt out of a global `setAssetResolver(...)`
  assetResolverLimits: {maxAssetRefs: 64, maxTriangles: 250_000, maxTotalBytes: 128 * 1024 * 1024},
  resolveAssets: resolveAssetsInGlb, // optional when `three-live/assets` has already been imported
});

const compiled = await sandbox.compile(untrustedCode);
console.log(compiled.resolvedAssets, compiled.assetDiagnostics);
```

In **React Three Fiber**, pass `resolveAssets: resolveAssetsInGlb` to `createR3FAdapter` (or import `three-live/assets` once) and supply `assetResolver` / `assetResolverLimits` to `useSandboxedScene` or `<SandboxedScene>`; the hook exposes `resolvedAssets` and `assetDiagnostics` alongside `scene`, `status`, and `error`.

- `createUrlAssetResolver` requires `http:`/`https:` (no credentials), normalizes trailing `/` after stripping query/hash to prevent sibling-prefix escape, sets `redirect: 'error'`, enforces `options.catalog` as a strict allowlist when supplied (`.glb` only), checks `Content-Length` and cancels streaming `ReadableStream` bodies past `maxBytes`, forwards `AbortSignal` (including `sandbox.dispose()`), and returns `null` on `404`.
- `createCachedAssetResolver` coalesces concurrent fetches, returns cloned `ArrayBuffer` copies (immune to mutation/transfer detachment), enforces `maxEntries` + `maxTotalBytes` LRU eviction, and does not cache rejections (or `null` misses by default).
- Splicing runs in the trusted host with a decoder-free GLB v2 chunk splitter (supports Draco, Meshopt including `fallback: true` buffers, WebP, KTX2/BasisU, and AVIF), validates all cross-table indices and acyclic single-parent node graphs, blocks external URIs inside asset GLBs, strips embedded `extras.asset` on spliced nodes, and packs `compiled.glbBuffer` only when `transfer === 'glb'`.

## Configuring resource limits

Every sandbox defaults to `'strict'` (matching the mobile/untrusted compiler
quotas). When your host app runs trusted or heavier web-targeted scenes, pass a
preset (`'strict'`, `'web'`, or `'studio'`) or finite positive-integer overrides
on `ThreeLiveSandbox`, per `compile()` call, on `<SandboxedScene>` /
`useSandboxedScene`, or page-wide via `setSandboxLimits()`:

```ts
const sandbox = new ThreeLiveSandbox({
  engineSrc,
  limits: 'web',
  // Or layer granular overrides onto a preset:
  // limits: {profile: 'web', maxTextures: 96, timeoutMs: 15_000},
});
```

| Profile | `timeoutMs` | `maxVertices` | `maxIndices` | `maxMeshes` (nodes 4×) | `maxTextures` | `maxTextureDimension` | `maxHeapBytes` | `maxScriptBytes` |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `'strict'` (default) | 3,000 | 100,000 | 300,000 | 1,000 | 16 | 2,048 | 16 MiB | 1 MiB |
| `'web'` | 10,000 | 500,000 | 1,500,000 | 5,000 | 64 | 4,096 | 64 MiB | 4 MiB |
| `'studio'` | 30,000 | 2,000,000 | 6,000,000 | 20,000 | 256 | 4,096 | 256 MiB | 16 MiB |

*(Also supports `maxConcurrentTasks`, default `32`. Matches `three-live-cli --limits-profile`.)*

Limits are **strictly fail-closed**:

- Omitting `limits` (or passing `null`/`undefined`) always enforces `'strict'`.
- Unknown profile names (including `'none'` / `'unlimited'`) and any `0`,
  negative, `NaN`, `Infinity`, or non-number field throw a `SecurityError`
  before spawning a worker — there is no "unbounded" mode.
- The host bakes the validated limits into the worker bootstrap, applies them
  via a one-shot `__three_live_set_limits__` hook, and permanently deletes &
  locks that slot to `undefined` across `self` and its prototype chain before
  any user script executes.
- The host independently checks script length, concurrency, watchdog timeout,
  and every incoming `postMessage` payload (`validateSandboxWorkerMessage`)
  against the same resolved limits — if you tighten limits (e.g.
  `{maxMeshes: 10, timeoutMs: 500}`) or load an older engine bundle, enforcement
  still fails closed.

## Faster compiles: deferred procedural presets

Scenes with many `THREE.ProceduralTexture` presets compile much faster with
`proceduralTextures: 'defer'`:

```ts
const sandbox = new ThreeLiveSandbox({engineSrc, proceduralTextures: 'defer'});
```

The same option exists on `ScriptRunner` (`proceduralTextures`), on
`<three-live procedural-textures="defer">`, on the CLI
(`--procedural-textures defer`), and per preset
(`THREE.ProceduralTexture.wood({deferred: true})`; `deferred: false` forces
eager pixels).

- `makePreset()` returns textures that carry the canonical recipe and
  synthesize their RGBA8 pixels lazily on first real access (canvas reads,
  `'embed'` export, image export). In web workers and the Node compiler no
  full-res rasterization happens for a deferred export.
- Fallback PBR averages shade only the stride lattice the full-res average
  already samples, so they are **bit-identical** (tolerance 0). The Boa/native
  compiler (Rust CLI, iOS, Android) still rasterizes each preset once with its
  native `material_preset` kernel to compute the averages (cheap natively); it
  only skips the JS canvas copies.
- Deferred GLBs (`material.extras.xr.material` with `deferred: true`) are
  byte-identical to an eager deferred export, and viewers with the
  `three-live/procedural` plugin hydrate bit-identical maps (ΔE = 0). Without
  the plugin, viewers render the averages.

### Preset pixel cache across compiles

Each `ThreeLiveSandbox` (and each `<three-live>` element) keeps a private,
64 MiB LRU cache of synthesized preset pixels (configurable up to 256 MiB via
`maxBytes`; `0` disables caching and negative/non-finite values use the 64 MiB
default; at most 32 MiB MRU-first is injected per compile by default via
`maxInjectBytes`). **Every compile still runs in a brand-new worker** — nothing
executes across runs.

- **Trusted-fill integrity:** the host **never** accepts raw pixel buffers from
  a worker that has executed untrusted code. After `DONE`, an untrusted worker
  reports only recipe keys (strings: missed keys for filling, up to 128, and hit
  keys for LRU recency, up to 256), validated with a strict build-versioned key
  format. The host then spawns a fresh, dedicated `PRESET_FILL` worker (same
  engine and procedural installer only — no user script, no domain kits, and
  `EXECUTE`/`EXECUTE_URL` rejected) off the critical path (never blocking
  `onModelReady` or `onDone`). It parses each key, rebuilds the canonical memo
  key, drops any non-canonical key, checks elapsed wall-clock time between
  presets (so already-synthesized entries are returned rather than lost on
  timeout), and transfers freshly synthesized RGBA8 buffers back. At most one
  fill runs in flight per cache (coalescing pending keys up to 128, capped at
  `min(maxBytes, 64 MiB)` and bounded by `min(timeoutMs, 15 s)`) and at most 4
  background fills run concurrently globally (up to 32 queued), respecting
  `maxConcurrentTasks` (preempted if a real compile needs the slot).
- **Closure-private injection:** later fresh workers receive structured-cloned,
  disposable copies of matching entries before user code runs (the host buffers
  are never shared). Because JavaScript typed arrays cannot be frozen,
  `installProceduralExtension.setPresetCache` validates entry shape/caps
  (`<= 256` entries, `<= 256 MiB`, exact `Uint8Array` lengths), stores the map
  in closure-private state (never on `__THREE_LIVE_REGISTRY__`), accessed via
  captured bootstrap hooks that are locked to `undefined` before user code runs,
  and copies each texture into its canvas's own private `Uint8ClampedArray`.
  Native preset hooks are gated off in browser builds
  (`ENABLE_NATIVE_HOOKS=false`) and never reported.
- **Outputs & scoping:** outputs are byte-identical with or without the cache,
  in both `embed` and `defer` modes. AI edit dry runs share the element's cache.
  In `iframe` mode, `three-live-sandbox.html` transfers injected buffers
  zero-copy from the iframe into its worker (avoiding a second clone), forwards
  key-only reports (dropping any pixel-bearing preset messages), and the host
  runs the trusted fill worker locally (skipping fills cleanly if `Worker` is
  unavailable or blocked by host CSP).
- **Multi-tenant isolation:** because untrusted workers can never supply pixels,
  one script cannot poison another script's textures. However, a low-bandwidth
  hit/miss timing side channel remains across runs sharing the same cache. **Do
  not share a cached `ThreeLiveSandbox` across mutually distrusting authors or
  tenants** — pass `proceduralCache: false` or use one sandbox per tenant.
- **Lifecycle:** opt out with `proceduralCache: false`
  (`<three-live procedural-cache="off">`), and drop it (cancelling any in-flight
  fill and incrementing the cache generation so stale results are discarded)
  with `clearProceduralCache()`; `dispose()` clears it too. Element disconnect
  defers clearing via a microtask so synchronous DOM reparenting preserves the
  cache. Custom runners can pass their own `presetCache` from
  `createProceduralPresetCache({maxBytes, maxInjectBytes})` and await pending
  background fills via `await cache.flush()`.

## Security model

The boundary doesn't depend on the renderer:

- Scripts run only in a dedicated Worker, or a Worker inside a
  `sandbox="allow-scripts"` iframe with `connect-src 'none'`. Network, storage,
  workers, WebAssembly, and timers with fine resolution are revoked on `self`
  and up its prototype chain. Script size, wall-clock time, and concurrent
  sandboxes are capped.
- Messages are accepted only with the per-run nonce. `'structured'` payloads
  are deep-copied by `sanitizeSandboxJson` into null-prototype objects, dropping
  `__proto__` / `constructor` / `prototype` keys and anything that isn't plain
  data, with depth and size limits. The binary buffer, node count, and mesh
  count are capped.
- Nothing executable crosses back: no functions, no `ShaderMaterial` GLSL, no
  prototypes. Images are accepted only as embedded buffers or `data:image/`
  URIs; external image URLs are dropped.
- Behaviors run in `InteractivityVM`, which isn't Turing-complete, has step,
  tween, and delay budgets, and only writes allowlisted glTF pointers.

## Multiple scenes

Each compile gets a fresh Worker and nonce, and each hydrated scene owns its own
resources and behavior VM. You can mount several sandboxed scenes in one
`THREE.Scene`, and select, tick, or dispose each one independently.
