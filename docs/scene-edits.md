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

# Targeted Sub-Node Scene Editing (`three-live/edits`)

`three-live/edits` (`dist/three-live-edits.min.js`) is an optional, a la carte
host add-on for targeted glTF subtree replacement, geometric and material
constraint grading, preview/accept/reject staging, and bounded undo. Core
viewer, author, full, and XR bundles do not include it unless loaded explicitly.

## Usage

Import `SceneEditor` (or rely on the registered `sceneEditsPlugin` methods
`previewNodeEdit`, `acceptNodeEdit`, `rejectNodeEdit`, `undoNodeEdit`):

```js
import {SceneEditor} from 'three-live/edits';

const el = document.querySelector('three-live');
const editor = new SceneEditor(el);

const receipt = await editor.previewEdit({
  target: 'Tower',
  replacement: replacementGlbBytes,
  copyMaterialFrom: 'Tower',
  constraints: {
    preserveBounds: {tolerance: 0.05},
    matchMaterialOf: 'Tower',
  },
});

if (receipt.status === 'preview') {
  editor.acceptEdit();
  // Later: await editor.undoEdit();
} else {
  // Failed constraints never publish a candidate; the existing scene stays intact.
  console.warn(receipt.constraints, receipt.errors);
}
```

## Edit Ops: `replace`, `append`, `remove`

`SceneEditOptions` is a discriminated union on `op` (default `'replace'`, so
existing callers are unchanged). The same ops exist on iOS
(`SceneEditOptions(op: .append, …)`) and Android
(`SceneEditOptions(op = SceneEditOp.APPEND, …)`), locked by the shared goldens
in `testdata/golden/scene_edits/`.

```js
// Add a hot pad on the counter (compile a ~10-line delta, splice in ~ms).
await editor.previewEdit({
  op: 'append',
  parent: 'Counter',            // omit to append to the active scene root list
  replacement: hotPadGlb,
  transform: {translation: [0.3, 0.91, 0]},   // or {matrix: [...16]}
  constraints: {maxBounds: [0.4, 0.05, 0.4]},
});
editor.acceptEdit();

// Remove the lamp (detach-only).
await editor.previewEdit({op: 'remove', target: 'Lamp'});
editor.acceptEdit();
await editor.undoEdit(); // restores the lamp exactly
```

- **`replace`** *(default)*: requires `target` (string or array) and
  `replacement`. Each target keeps its name and transform, drops its mesh, and
  parents its own copy of the replacement's roots. `parent` / `transform` are
  rejected.
- **`append`**: requires `replacement`; `target` is optional and is an alias
  for `parent`. The replacement is pruned to the subtree(s) of its roots (or
  `replacementTarget`) and appended after every existing node, mesh, material,
  texture, accessor, and `bufferView` — **existing indices never change**, so
  `--batch-static=preserve-ids` GLBs keep their `KHR_interactivity`,
  animation, light, and `MSFT_lod` references (and baked AO) intact. (When
  auto-compaction triggers, indices are renumbered and every in-document
  reference is remapped; pass `autoCompact: false` to keep raw indices.)
  - `parent` must name exactly one scene-attached node and passes the same
    skin / instancing / LOD guards as a replace target (TRS animation on the
    parent is allowed: appended content follows it).
  - `transform` (`translation` / unit-quaternion `rotation` / `scale`, or a
    column-major `matrix`, all finite) composes with each appended root's own
    transform: a root without a transform takes it verbatim; a
    translation-only `transform` on a TRS root adds translations; otherwise
    the root gets `matrix = M(transform) · M(root)`.
  - **Name collisions:** appended names are kept and a warning is reported
    because name targeting of `X` becomes ambiguous: `Appended node name "X"
    duplicates an existing node; …` for clashes with scene-attached nodes, then
    `Appended node name "X" is used by more than one appended node; …` for
    duplicates inside the appended subtree itself (one warning per name).
  - **Constraints:** `maxBounds` (world-space size of the appended subtree)
    and `matchMaterialOf` are graded; `preserveHeight` / `preserveBounds` /
    `preserveFootprint` have no "before" shape and are ignored with a warning.
    `copyMaterialFrom` applies to the appended subtree.
- **`remove`**: requires `target` (string or array, scene-attached, no
  overlaps); `replacement` must be omitted. Removed roots are detached from
  their parent's `children` / scene `nodes` **without reindexing**; their node
  entries stay in the document until compaction (`replace`, `compact()`, or
  auto-compaction; see below) or an exporter reclaims them. Fails closed when the subtree is skinned,
  instanced, LOD-referenced, animated, a skin joint, or referenced by
  `KHR_animation_pointer` / `KHR_interactivity` (including dynamic node
  pointers). Removing the last mesh is allowed with a warning
  (`Removal leaves the active scene without meshes`).
- **Name resolution:** scene-attached nodes win over detached ones, so
  remove-then-append with the same name keeps working.
- **Receipts:** `receipt.op` echoes the op; `receipt.targets` is the target
  list for replace/remove and `[parent]` (or `[]`) for append; non-fatal notes
  are appended to `receipt.warnings`. Preview / accept / reject / undo work for
  every op (undo of an append removes it; undo of a remove restores it
  exactly).
- **Multiple targets on iOS / Android:** Web's `target: string | string[]`
  maps to `targets: [String]` (Swift) / `targets: List<String>` (Kotlin); the
  existing single `target` stays source-compatible and is prepended when
  non-empty (`SceneEditOptions(op: .remove, targets: ["Lamp", "Table"])`).
  Overlap rejection, guards, error strings, and receipts (`targets` lists
  every name) match Web; `append` still takes exactly one parent.
- **Native parity:** iOS (`SceneEditCore.swift`) and Android (`SceneEditCore.kt`)
  are line-by-line ports of this algorithm: same validation and extension
  allowlists, same compaction and reference remapping on `replace`, same
  world-space vertex bounds and relative tolerances, same warnings and error
  strings, and failed constraints never publish a preview. The shared goldens
  compare the live graph, raw node counts, mesh/material/texture counts,
  world-space bounds within `1e-5`, warnings, and constraint results.
- **Growth:** `append` compacts only the replacement and `remove` only
  detaches, so detached entries accumulate until compaction (see
  [Compaction](#compaction-for-appendremove-heavy-sessions)). Every output must
  stay within the `64 MiB` BIN / `4 MiB` JSON limits (`Edit document exceeds
  storage limit`). Runtimes that walk `gltf.nodes` directly must respect scene
  reachability (the sandbox hydrator and XR sim do).
- **Transforms** must stay TRS-decomposable: projective / sheared
  `transform.matrix` values and compositions that would shear a rotated root
  (non-uniform scale) are rejected; near-unit quaternions are normalized.

## Compaction for append/remove-heavy sessions

Long live-editing sessions (repeated append / remove / undo) would otherwise
keep every detached node and its bytes, including in undo snapshots.

```js
import {SceneEditor, compactSceneDocument} from 'three-live/edits';

// Automatic (default): append/remove previews are compacted once detached
// content wastes >= 4 MiB or >= 25% of the BIN.
const editor = new SceneEditor(el, {
  maxUndoSteps: 8,
  autoCompact: {minWastedBytes: 4 * 1024 * 1024, minWastedRatio: 0.25},
  // autoCompact: false  -> never renumber; append/remove keep every index.
});

// Explicit, e.g. before exporting or after a burst of edits.
const r = await editor.compact();        // or el.compactScene()
console.log(r.op, r.reclaimedBytes);     // 'compact', bytes reclaimed

// Pure function on a document (no editor, no host).
const {model, compacted, reclaimedBytes, warnings} = compactSceneDocument(glb);
```

- **What is dropped:** nodes unreachable from every scene (skin joints /
  skeletons and `MSFT_lod` ids of live nodes stay live), then meshes,
  skins, cameras, materials, textures, samplers, images, accessors,
  `bufferViews`, animations, and BIN bytes referenced only by dropped content.
  It is the same `compactGltfDocument` pass `replace` already runs, so every
  reference is remapped by one code path: scene roots, `children`, mesh /
  material / texture / sampler / image / accessor / skin / camera indices,
  animation channels and samplers, `KHR_animation_pointer` and
  `KHR_interactivity` JSON pointers (including template pointers bound through
  `values` / `configuration`), interactivity hit-node and animation indices,
  `KHR_lights_punctual` pointers, `KHR_materials_variants` mappings,
  node and material `MSFT_lod` ids (lower material LODs stay live with their
  highest LOD), `EXT_mesh_gpu_instancing` accessors,
  `EXT_meshopt_compression` / `KHR_meshopt_compression` byte ranges and
  fallback buffers, `asset.extras.lights` / `GLBData.lights` `nodeIndex`, and
  (Web) `GLBData.rawImages` slots. Animations whose channels all targeted
  dropped nodes are dropped too, so animation indices can shift. Inputs are
  never mutated (`GLBData.lights` / `rawImages` are copied).
- **Fail closed:** when any reference cannot be proven safe (a pointer into a
  detached node, a dynamic interactivity node socket, an unsupported
  extension, a document without `scenes`, a material `MSFT_lod` id that does
  not resolve, `MOZ_hubs_components` node links (`__mhc_link_type`, anywhere in
  the document) when nodes would be renumbered, aliased `bufferView` ranges that
  would make the repacked BIN larger (`Compaction would grow the BIN`), …) the
  document is left untouched
  and a `Compaction skipped: <reason>` warning is returned (on the receipt for
  `compact()` and auto-compaction).
- **Rendering is unchanged:** the hydrated scene graph (reachable node names,
  hierarchy, world bounds, materials, textures) is identical before and after;
  the shared goldens compare compacted summaries and the full compacted glTF of
  a reference-heavy fixture (`compaction_refs.glb`) across Web, iOS, and
  Android.
- **Indices are renumbered.** Node / mesh / material / accessor indices shift
  when compaction runs. `--batch-static=preserve-ids` is about identity, not
  raw indices: it keeps nodes with semantic names or `extras.id` /
  `extras.xr.id` out of the static batch (`compiler/src/mesh_batch.rs`), and
  compaction never changes names or extras. In-document references are
  remapped. Hosts that cache raw node indices across edits should re-resolve
  them by name (or use `autoCompact: false` and call `compact()` only at
  checkpoints such as export).
- **Auto-compaction** runs at preview time for `append` / `remove` (`replace`
  already compacts), so the previewed model is the one `acceptEdit()`
  commits; no extra reload is needed on accept. It triggers when the
  reclaimable BIN reaches `minWastedBytes` (default `4 MiB`) **or**
  `minWastedRatio` of the 4-byte-padded BIN (default `0.25`); thresholds must
  be finite and `>= 0` (`Invalid autoCompact threshold`). A cheap upper bound
  (padded BIN minus the bufferViews provably kept by scene-attached content;
  no copies, ~1 ms for a 1,497-node / 60 MiB scene) runs first, and the full
  compaction only runs when that bound reaches a threshold, so previews that
  have nothing to reclaim pay almost nothing and never carry `Compaction
  skipped` warnings. The receipt reports `reclaimedBytes` when it ran.
  `editSandboxedNode` accepts the same `autoCompact` field per edit (an
  invalid value rejects the returned promise).
- **Undo-safe:** undo snapshots are the exact pre-edit documents, so undo is
  still byte-exact. `compact()` is not an undo step (it changes no rendered
  content); it is rejected while a preview is active (`Accept or reject the
  active preview before compacting`: a `rejected` receipt on Web, a thrown
  `invalidEdit` / `SceneEditException` on iOS / Android, like other native
  misuse). An already-compact document is a no-op: `compacted: false`, the
  input returned as is, and no host reload (`applied: false`).
- **Native:** `SceneEditor.compactSceneDocument(_:)` / `compact()` and
  `SceneEditor(baseGlb:autoCompact: SceneEditAutoCompact(…))` on iOS;
  `SceneEditor.compactSceneDocument(glb)` / `compact()` and
  `SceneEditor(baseGlb, autoCompact = SceneEditAutoCompact(…))` on Android
  (`SceneEditAutoCompact.disabled` / `DISABLED` to opt out). Receipts use the
  receipt-only op `.compact` / `COMPACT`. Native validates thresholds at
  preview time (constructors do not throw).
- **Bounded growth:** a test on every platform runs 50 append / remove / undo
  cycles and checks the BIN and node count stay bounded (and grow linearly with
  `autoCompact` off).

## Constraints & Asset Compaction

- **`preserveBounds`:** Enforces world-space axis-aligned bounding-box placement
  and extent (`min` and `max` on X, Y, and Z within `tolerance * max(size, 1e-6)`,
  default `tolerance = 0.1`), computed strictly from vertices referenced by each
  primitive (`primitive.indices` when indexed, or `0..POSITION.count` when
  unindexed). Equal-size replacements translated away from the original world
  AABB or expanding drawn bounds via index changes are rejected.
- **`preserveFootprint`:** Enforces world-space X/Z AABB `min`/`max` placement
  plus floor contact (`min[1]`, default `tolerance = 0.1`).
- **`preserveHeight`:** Enforces vertical span (`size[1]`, default `tolerance = 0.05`).
- **`maxBounds`:** Enforces maximum world XYZ extents (`size[ax] <= maxBounds[ax]`).
- **`matchMaterialOf`:** Checks PBR base color, metallic/roughness, emissive,
  alpha mode, and double-sidedness against a named reference target.
- **Detached asset reclamation & extension remapping:** Every merge compacts
  unreachable glTF nodes, meshes, materials, textures, samplers, images,
  animations, accessors, and `bufferViews` and repacks `bin` so repeated
  replacements keep active scene memory bounded. Surviving `KHR_interactivity`
  pointers/triggers/animations, `KHR_animation_pointer` targets, `MSFT_lod`
  node lists, `KHR_materials_variants` mappings, `EXT_mesh_gpu_instancing`
  accessors, and `EXT_meshopt_compression` / `KHR_meshopt_compression` byte
  ranges are remapped in place; edits that detach a resource referenced by an
  extension, rely on dynamic interactivity index sockets, or touch documents
  with unsupported extensions fail closed (`status: 'rejected'`).

## Capabilities & Lifecycle

- **Fail-closed capability integration (`ThreeLiveCapabilities`):** In-memory
  `GLBData`, `ArrayBuffer`, or `ArrayBufferView` payloads merge locally without
  evaluating scripts or opening network connections. Passing a remote URL string
  checks `remote_content` (and `network`) via `checkPluginCapability` before
  `fetch`, emitting `three-capability-denied` and returning a `rejected` receipt
  when disabled.
- **Supersession & bounded undo:** External `loadModel`, `executeScript`, or
  `loadScriptFromSrc` calls supersede in-flight async previews and clear stale
  undo snapshots. Undo history is bounded to `maxUndoSteps` (`0..16`, default
  `8`) and `128 MiB` of retained binary data (`64 MiB` binary / `4 MiB` JSON per
  document).
