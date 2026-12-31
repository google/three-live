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

# Three-Live Studio

Generic, multiplatform interactive 3D viewer and AI-assisted scene editor built
with [AetherUX](https://github.com/google/aetherux) and `@aether/three-live`.

This directory is an **isolated sub-project** excluded from core `three-live`
package publishing and CI so core `three-live` users never take an AetherUX
dependency.

## Build the static web bundle

1. Build the core `three-live` web bundles once from the repository root:

   ```bash
   npm install && npm run build
   ```

2. Build Studio using a local AetherUX checkout (`AETHERUX_DIR`) or by fetching
   the pinned revision recorded in `aetherux.lock.json`:

   ```bash
   AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh
   # Or fetch the pinned revision automatically:
   bash apps/studio/build.sh --fetch-aetherux
   ```

   Output is written to `apps/studio/dist/`.

   Shared sample `.js` scenes for quick testing live in
   [`examples/scenes/`](../../examples/scenes/) (for example
   `examples/scenes/espresso.js`).

## Run with the local bridge

The zero-dependency bridge in `bridge/` serves any project directory over the
open 5-endpoint HTTP/SSE contract (with a `POST /edit` + `GET /edit/:id/stream`
SSE split) and can serve `apps/studio/dist/` same-origin:

```bash
node apps/studio/bridge/cli.mjs \
  --project /path/to/your-scene \
  --serve-static apps/studio/dist \
  --runner antigravity \
  --port 4310
```

Supported runners: `none` (default), `antigravity` (`agy` CLI), `claude-code`,
`codex`, `gemini-cli`, and `custom --agent-cmd "<command>"`.

Optional on-demand Blender Cycles still rendering (`POST /project/render-cycles`,
advertised as the `cycles` bridge capability):

```bash
node apps/studio/bridge/cli.mjs \
  --project /path/to/your-scene \
  --blender-bin blender
# Or wrap a custom renderer via --cycles-cmd "<command>" (receives
# STUDIO_CYCLES_GLB_FILE, STUDIO_CYCLES_REQUEST_FILE, STUDIO_CYCLES_OUT_FILE).
# Equivalent environment variables: STUDIO_BLENDER_BIN, STUDIO_CYCLES_CMD,
# STUDIO_CYCLES_LABEL. For security, Cycles command/binary settings are read
# only from CLI flags or environment variables (never from project studio.json).
```

### Connecting from GitHub Pages (or any hosted HTTPS Studio)

When opening the hosted Studio at `https://google.github.io/three-live/studio/`,
pass `--cors-origin https://google.github.io` so the local bridge enables CORS
and Chrome's `Access-Control-Allow-Private-Network: true` preflight header:

```bash
node apps/studio/bridge/cli.mjs \
  --project /path/to/your-scene \
  --runner antigravity \
  --cors-origin https://google.github.io
```

> Works in Chrome, Edge, and Firefox against `http://127.0.0.1:4310`. Safari
> blocks `https://` → `http://127.0.0.1` mixed content; on Safari serve Studio
> locally with `--serve-static apps/studio/dist`.

### Live Watch & MCP Server (for already-open agent sessions)

If you already have an interactive **Antigravity**, **Claude Code**, or
**Codex** session open in your repo, start the bridge with `--watch` (so edits
on disk auto-rebuild and live-reload Studio over `GET /events`) and register
the zero-dependency Studio bridge MCP server:

```bash
# Terminal 1: local bridge with live file watching (+ CORS for GitHub Pages)
node apps/studio/bridge/cli.mjs --watch --project . --cors-origin https://google.github.io
```

```json
{
  "mcpServers": {
    "three-live-studio": {
      "command": "node",
      "args": ["apps/studio/bridge/cli.mjs", "mcp", "--url", "http://127.0.0.1:4310"]
    }
  }
}
```

The Studio MCP server exposes `studio_get_context` (live clicked meshes, 3D hit
coordinates, camera pose, and draft prompt), `studio_get_project`,
`studio_apply_patch`, `studio_rebuild`, and `studio_restore_version`.

### Bridge endpoints

| Endpoint | Purpose |
| :--- | :--- |
| `GET /health` | Reachability, runner/agent label, watch status, and capabilities. |
| `GET /project` | Active `.glb` URL, metadata, files, versions, optional `checks`, and `exports`. |
| `GET /context` / `POST /context` | Read or push live viewer selection, 3D click `hitPoint`, camera pose, and draft prompt (also persisted to `.studio/context.json`). |
| `GET /events` | SSE stream pushing `project_updated` events for instant live reloads across connected Studio windows. |
| `POST /project/rebuild` | Rebuild the project after external source edits, run checks, snapshot a version, and broadcast `project_updated`. |
| `POST /project/files` | Upload reference files (PDFs/images), `.js` source, or `.glb` models. |
| `POST /project/patches` | Append an accepted Tier 1 fast patch to `src/patches.js` and snapshot a new version. |
| `POST /edit` | Start an edit; returns `202 { editId, streamUrl }`. |
| `GET /edit/:id/stream` | SSE stream emitting `status`, `log`, `patch`, `ready`, or `error` (replays buffered events). |
| `POST /versions/:id/restore` | Restore a snapshotted version and return its `.glb` URL. |

### Optional metadata-driven HUD controls

Studio stays minimal by default and reveals optional controls only when the
loaded scene or connected bridge declares the corresponding metadata:

- **`Layers`**: shown only when the scene contains named layers.
- **`Walk` + `FOV`**: shown only when the scene declares walkable surfaces or camera bookmarks.
- **`Sun ▾`**: shown only when the scene declares solar metadata (`hasSolar`).
- **`Checks` & extra `Exports`**: shown inside the `Files` tab when supplied by `--check-cmd` or `--export label=path`.

## Direct LLM API mode (zero server)

Open the **AI Backend** status pill inside the `Edit` drawer and choose
**Direct API** to edit scenes directly from the browser with no bridge server:

- Supported presets: **Gemini** (`gemini-2.5-flash` via
  `generativelanguage.googleapis.com`), **OpenAI** (`gpt-4o-mini`),
  **Anthropic** (`claude-sonnet-4-20250514`, sending
  `anthropic-dangerous-direct-browser-access: true`), and **Custom** (any
  `https://` or loopback `http://127.0.0.1` / `localhost` OpenAI-compatible
  endpoint such as Ollama, LM Studio, or vLLM; API key optional for local
  endpoints).
- Credentials stay strictly in write-only `Aether.secureStorage` (origin- and
  `allowedHosts`-scoped `localStorage` on web, Android Keystore-backed storage
  on Android, Keychain on iOS/macOS), injected natively via `secretHeaders` so
  raw API keys are never returned to JS/Boa or sent to the bridge.
- Drop any `.glb` (for fast sub-node patches), `.js` (for full script edits via
  `src/lib/direct_edit.mjs`), or reference images/PDFs (`.png`/`.jpg`/`.webp`/
  `.pdf` for media-to-3D generation via `src/lib/direct_media.mjs`).

## Two-speed edit routing & `src/patches.js` sync

The `SPEED` selector inside the `Edit` tab routes prompts across two tiers:

- **Auto** (default): routes targeted removals, single-prop additions, and
  material/replacement requests on selected meshes (or `.glb`-only scenes) to
  **Tier 1**, and structural/multi-file/layout requests to **Tier 2**. If a Tier
  1 patch is rejected while a `.js` source is available, Studio falls back to
  Tier 2 automatically.
- **Fast (Tier 1)**: asks for a compact JSON patch (`remove`, `append`, or
  `replace`) and applies it live via `<three-live>` `edits` (`editPayload` /
  `editRevision`) without a full rebuild. When a bridge is connected, accepted
  patches are persisted to `src/patches.js` via `POST /project/patches` and
  automatically composed into subsequent `three-live-cli convert` rebuilds
  (and exposed to custom `--build-cmd` scripts via `STUDIO_PATCHES_FILE`).
  Restoring an earlier version removes or rolls back `src/patches.js`.
- **Full (Tier 2)**: runs full script editing (`src/lib/direct_edit.mjs` in
  Direct API mode, or your configured coding agent in bridge mode). Bridge
  agents can also write a preview patch to `STUDIO_PATCH_OUT_FILE` to stream an
  immediate `patch` SSE event before rebuilding.

## Native Android & iOS builds

Stage the native AetherUX harnesses from the same `apps/studio/src/index.tsx`
source (automatically wiring `@aether/three-live`,
`src/host_functions/android.kt` + `android/*.kt`, and
`src/host_functions/ios.swift` + `ios/*.swift` against the published
`three-live` engine artifacts; pass `--local-engine` to substitute the local
checkout instead):

```bash
# Android harness -> apps/studio/.build/native/apps/studio/android
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh --platform android --mode dev

# Forward a local bridge from your workstation over USB for on-device testing:
adb reverse tcp:4310 tcp:4310

# iOS harness -> apps/studio/.build/native/apps/studio/ios
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh --platform ios --mode dev
```

Build the Aether native core library once inside `AETHERUX_DIR`
(`bin/aether build --platform=android` or `--platform=ios` on macOS) and
assemble with Gradle (`:app:assembleDebug`) or Xcode (`xcodebuild -project AetherApp.xcodeproj -scheme AetherApp -configuration Debug -sdk iphonesimulator CODE_SIGNING_ALLOWED=NO build`).

## Static hosting (GitHub Pages / Netlify / self-hosted)

Studio builds to a self-contained static directory with no backend required
(users can supply their own LLM API key in Direct API mode or connect to a
remote HTTPS bridge started with `--cors-origin <origin>`):

```bash
# Build for a subpath (e.g. GitHub Pages project site):
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh \
  --mode production \
  --base-path /three-live \
  --out apps/studio/pages_dist
```

- **GitHub Pages:** copy `apps/studio/deploy/pages.yml` to
  `.github/workflows/studio-pages.yml` and enable **GitHub Actions** as the
  Pages source.
- **Netlify:** run `npx netlify-cli deploy --prod --dir=apps/studio/dist` (build
  with default empty `--base-path`).
- **Self-hosted:** serve `apps/studio/dist/` from any static HTTPS server.

### Self-contained GLB defaults (`scenes[0].extras.threeLive`) & sidecar overrides (`<stem>.studio.json`, `?config=`)

**Recommended (self-contained):** Author display defaults directly on
`scene.userData.threeLive` in your Three.js script so the compiled `.glb`
carries its own title, subtitle, initial camera framing, FOV bounds, and viewer
defaults with **zero external sidecar file** (works across `?model=`,
drag-and-drop, native iOS/Android share sheets, and standalone `<three-live>`
embeds).

```js
scene.userData.threeLive = {
  title: 'Modern Residence',
  subtitle: 'San Francisco, CA',
  cameraOptions: {
    cameraOrbit: '30deg 88.5deg 23.1m',
    cameraTarget: '-0.5m 3.2m 3.5m',
    fieldOfView: '38deg',
    minFieldOfView: '12deg',
    maxFieldOfView: '60deg',
    minCameraOrbit: 'auto auto 0.2m',
    maxCameraOrbit: 'auto 165deg 68m',
  },
  viewer: {
    toneMapping: 'aces',
    exposure: 'auto',
    shadowMaps: 'auto',
    ambientOcclusion: 'gtao',
    daylightLamps: 'auto',
    mood: 'day',
  },
};
```

**Optional override layer (`<stem>.studio.json` and `?config=`):** When opening
a standalone `http:`/`https:` model without a live bridge (via
`?model=./house.glb` or **Open from URL**), Studio also probes a per-model
sidecar by stripping query/hash and replacing the final `.glb`, `.gltf`, `.js`,
or `.mjs` extension (case-insensitive) with `.studio.json` (for example
`./house.glb` → `./house.studio.json`, `/scenes/villa.glb?v=2` →
`/scenes/villa.studio.json`, `My%20House.GLB` → `My%20House.studio.json`).
Precedence is **explicit HTML attribute / `?config=` / `<stem>.studio.json` >
GLB `scenes[0].extras.threeLive` > runtime defaults**. `blob:` and `data:` URLs
are never probed, and Studio does **not** fall back to `<dir>/studio.json`
(which remains the bridge project default in `bridge/server.mjs`).

On the web, pass an explicit `?config=./studio.json` query parameter (validated
with the same `https:` / loopback / same-origin policy as `?model=`, requiring
`.json`) to point directly at a shared config or an existing bridge
`studio.json`. Missing or invalid auto-probed sidecars fail silently; an
explicit `?config=` that fails to load shows a brief non-fatal toast.

Because GLB extras and sidecars can come from untrusted static URLs (or a copied
bridge `studio.json`), sidecar fetches are capped at **64 KB** and **8000 ms**
(`cache: 'no-cache'` for remote HTTP(S) hosts so repeat visits can revalidate,
`cache: 'no-store'` for loopback, `credentials: 'same-origin'`), and parsed JSON
is strictly allowlisted to display-safe fields — dropping all bridge-only keys
(`buildCmd`, `checkCmd`, `photorealCmd`, `photorealEndpoint`,
`photorealApiKey`, `frameCmd`, `corsOrigin`, `entry`, `exports`, `assetDir`,
`watch`) and prototype keys (`__proto__`, `constructor`, `prototype`):

- `title` (≤ 120 chars), `subtitle` (≤ 200 chars)
- `camera` (or `cameraOptions` inside GLB `scenes[0].extras.threeLive`): `{ orbit, target, fieldOfView, minFieldOfView, maxFieldOfView, minOrbit, maxOrbit }` (non-empty strings; also populates `defaultCamera*` and `defaultMin/MaxFieldOfView` so **Reset** returns to the authored pose and FOV bounds)
- `viewer`: `VIEWER_ATTR_MAP` keys (`shadowMaps`, `shadowIntensity`, `shadowSoftness`, `shadowMapSize`, `ambientOcclusion*`, `screenSpaceContactShadow*`, `bloomThreshold`, `bloomRadius`, `exposureMin`, `exposureMax`, `exposureSpeed`, `daylightLamps`, `sky`, `skyClouds`, `iblNeutrality`, `fog`, `mood`, `quality`, `maxActiveLocalLights`, `maxLocalShadowLights`, `autoOpenDoors`, `dragLook`, `hoverRing`, `collision`, `collisionMaxMeshTris`, `interactDistance`, `minFieldOfView`, `maxFieldOfView`), plus `renderer` (`webgl2` | `webgpu` | `auto`), `autoplay` (boolean), `exposure` (finite number or `'auto'`), `toneMapping` (string), `bloom` (finite number), and `solar` (`{ latitude, longitude, northYawDeg }` finite numbers).

## Architecture & contributor guide

Studio shares its UI, styles, and application controllers once across Web,
Android, and iOS under the AetherUX `parity` compiler profile, delegating only
platform/OS/viewer-lifecycle primitives to thin host modules.

### Directory layout

```text
apps/studio/
├── aether_app_config.json        # Parity compiler profile, plugins, sandbox allowed_rpc & trusted_routes
├── aetherux.lock.json            # Pinned AetherUX commit & @aether/three-live / three-live versions
├── build.sh                      # Builds web dist and stages Android/iOS AetherUX harnesses
├── bridge/                       # Zero-dependency local bridge server, CLI, MCP server, Cycles helper & tests
└── src/
    ├── index.tsx                 # Thin root shell: state declarations, top-level layout & wiring (0 Aether.host calls)
    ├── error.tsx                 # Error route
    ├── components/               # 15 UI components (Drawer, tabs, HUDs, modals, PhotoOverlay, etc.)
    ├── styles/
    │   ├── global.css            # Cross-platform parity styles (must emit zero styles.dropped.css)
    │   └── global.web.css        # Web-only polish (e.g. backdrop-filter, hover, scrollbars)
    ├── lib/                      # Shared pure-ESM controllers & helpers (bridge, lifecycle, nav, history,
    │                             # bookmarks, camera, photo/photoreal/cycles, auto-frame, direct LLM & media)
    └── host_functions/
        ├── web.ts + web/         # Thin Web host entry + modular primitives
        ├── android.kt + android/ # Thin Android (Kotlin) host entry + modular primitives
        └── ios.swift + ios/      # Thin iOS (Swift 6) host entry + modular primitives
```

### Platform & host-function boundary

There are **zero** legacy `studio.*` host handlers remaining across Web,
Android, and iOS. Cross-platform capabilities come from built-in AetherUX and
`@aether/three-live` APIs:

- **`@aether/three-live` (`threeLive.*`):** `threeLive.readCamera`,
  `threeLive.getBounds`, `threeLive.capturePhoto`, `threeLive.activateAR`,
  `threeLive.exportModel`, `threeLive.encodeSceneLink`,
  `threeLive.decodeSceneLink`.
- **AetherUX runtime APIs:** `Aether.router` (navigation & history),
  `Aether.secureStorage` + `fetch(..., { secretHeaders })` (write-only API keys
  scoped by origin and `allowedHosts`), `Aether.blobs` + `aether-blob://` +
  `fetch` `bodyBlobId` / `bodyBlobSubstitutions` / `responseType: 'blob'`
  (binary/large-payload IPC), `Aether.device.showFilePicker` (`returnHandles:
  true`), `Aether.clipboard.writeText`, `Aether.share`, `fetch`, and
  `Aether.subscribe` (SSE).

The remaining **18** thin `studio.host.*` primitives are kept in lockstep
across Web, Android, and iOS (verified by `bridge/studio_s5b.test.mjs`):

| Group | Primitive | Purpose & why it stays host-side |
| :--- | :--- | :--- |
| **Boot & events** | `studio.host.init` | Returns platform/boot metadata, URL environment, demo catalog, and non-secret prefs (never raw API keys). |
| | `studio.host.drainEvents` | Long-polling FIFO queue for host-to-script events (e.g. drop, keyboard shortcuts, viewer callbacks); retained pending an upstream `Aether.onHostEvent` API. |
| **Prefs & migration** | `studio.host.savePref` | Writes non-secret user preferences to the existing unprefixed platform store so persisted settings stay compatible across upgrades. |
| | `studio.host.keys.migrateLegacy` | One-time in-host migration from legacy preference/Keychain/Keystore slots directly into `Aether.secureStorage`, plus validated `allowedHosts` rebinding (never returns plaintext secrets). |
| **Viewer lifecycle** | `studio.host.prepareLoad` | Prepares platform viewer state/attributes and cancels stale compile timers before opening a bridge or standalone scene. |
| | `studio.host.sceneLoaded` | Applies post-load viewer attributes, deferred quality promotion, solar metadata, and compile-timer cleanup. |
| | `studio.host.openScene` | Opens local scripts, blobs, `.gltf` bundles, demos, bundled read-only assets (`readAsset`), resolves active source (`resolveSource`), decodes legacy `b:` links, and returns `shareMeta`. |
| | `studio.host.snapshot` | Captures/restores scene & temporary snapshots, manages pending compile rollback, and maintains local version-history records. |
| | `studio.host.viewport` | 22 small `<ThreeLive>`/window ops (camera relay/lens/shift/level/reset, photo viewport/stage/silent capture, pointer modifiers, allowlisted input reads, document title, selection DOM, AR preflight, image copy). |
| **OS & binary helpers** | `studio.host.openUrl` | Opens validated `http:`/`https:` URLs (with download filename sanitization and `noopener noreferrer` on Web). |
| | `studio.host.files.save` | Saves/shares exported `.js`/`.glb`/`.usdz`/image blobs or text via the native share sheet or browser download. |
| | `studio.host.image.prepare` | Resizes/crops raster image blobs with pixel/byte caps, extracts allowlisted raster base64 from JSON blobs, and reads bounded UTF-8 error snippets. |
| | `studio.host.pdf.renderPages` | Rasterizes PDF blobs to PNG page blobs (`PdfRenderer` on Android, `PDFKit` on iOS; returns `{ unsupported: true }` on Web where Gemini/Anthropic accept native PDFs). |
| **Text & Web-only** | `studio.host.text.extractJsBlock` | Extracts fenced JS blocks (linear-time scan), strips YAML frontmatter, and parses provider LLM JSON (`extractLlmText`) outside Boa's 64 KiB regex and 256 KiB wire caps. |
| | `studio.host.text.readBlob` | Reads text blobs in UTF-8-aligned chunks sized so the JSON-serialized reply stays within 240 KB. |
| | `studio.host.text.writeBlob` | Creates/appends text blobs from JSON-safe chunks (with filename/MIME sanitization and a 32 MB total cap). |
| | `studio.host.qr.encode` | Encodes share URLs into QR PNG data URLs on Web (`{ unsupported: true }` on Android/iOS). |
| | `studio.host.roomPreview.set` | Toggles the Web room-scale preview mesh (no-op `{ ok: true }` on Android/iOS). |

### Contributor guardrails

- **Share first:** Put new UI in `src/components/` and new logic/controllers in
  `src/lib/`. Do **not** add triplicated `studio.*` handlers or call
  `Aether.host(...)` directly from `.tsx` files.
- **File size limit:** Keep every file in `src/lib/` and `src/host_functions/`
  at **`<= 800` lines** (enforced by `bridge/studio_s5b.test.mjs`).
- **No dynamic `id` collisions:** `Drawer.tsx` and its tab components render
  twice (desktop and phone sheet), so never place `id` attributes on reactive
  elements inside them.
- **Zero external npm dependencies** in `src/lib/*.mjs` and
  `bridge/*.test.mjs` (use `node:*` built-ins in tests so CI runs directly on
  Node 22 without `npm install` in `bridge/`).
- **Keep `src/host_functions/web/*.ts` type-annotation-free** aside from
  `import type` / `export type` / `satisfies HostFunctions` so the
  zero-dependency test loader stages them as native ESM.
- **Respect Boa 0.21 runtime limits** (used on Android and iOS):
  - **`10,000` iterations per `CallFrame`** (does not reset between sibling
    loops in the same function; resets per function call). Use native engine
    operations or chunked helpers for large strings.
  - **`64`-frame recursion cap** (guard recursive helpers with an explicit depth
    limit and cycle set).
  - **`64 KiB` regex haystack cap** (avoid regexes over large scripts/responses;
    use linear `indexOf` scans or `studio.host.text.extractJsBlock`).
  - **`256 KiB` (`262,144`-byte) JSON-serialized UTF-8 wire cap** on
    `Aether.host` args/results, `StateStore` values, and `http.fetch` `body`.
    Account for JSON-escape expansion (use `fitsHostJson`, `240,000`-byte budget)
    and spill larger text/binary payloads through `Aether.blobs`
    (`text.readBlob` / `text.writeBlob` / `bodyBlobId` /
    `bodyBlobSubstitutions`). Note that AetherUX treats `bodyBlobId` and
    `bodyBlobSubstitutions` as **mutually exclusive** (only `body` +
    `bodyBlobSubstitutions` may be combined).
  - **Boa JSON coercion:** Raw state strings like `"0"` can read back as numbers
    in Boa; normalize with `asStr(...)` rather than `typeof x === 'string'`.
- **Keep changes external-first:** Never add real street addresses, personal
  coordinates, personal names, or internal-only tool/host references.
- **Platform safety:** Use `Locale.ROOT` and catch errors inside Android
  `io.execute` blocks so `Aether.host` callbacks never hang; keep iOS Swift code
  clean under Swift 6 strict concurrency (`[self]` in escaping closures,
  `Sendable` continuation values, `autoreleasepool` for multi-page rendering).

## Tests & local verification

```bash
# 1. Build the core three-live web bundles (from repo root) and Studio web bundle
npm install --no-audit --no-fund && npm run build
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh \
  --platform web --mode production --base-path "" --out /tmp/studio-dist
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh \
  --platform web --mode production --base-path "/three-live/studio" --out /tmp/studio-dist-sub

# 2. Run all bridge, controller, and parity tests (including compiled-CSS check)
(cd apps/studio/bridge && STUDIO_DIST_INDEX=/tmp/studio-dist-sub/index.html node --test ./*.test.mjs)

# 3. Stage native Android & iOS harnesses
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh \
  --platform android --clean --out /tmp/studio-dist --native-out /tmp/studio-native
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh \
  --platform ios --clean --out /tmp/studio-dist --native-out /tmp/studio-native

# 4. Shell syntax & external-first hygiene checks (also enforced by .github/workflows/studio.yml)
bash -n apps/studio/build.sh
```
