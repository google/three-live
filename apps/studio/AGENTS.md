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

# AGENTS.md — Three-Live Studio Guide for Coding Agents

This file guides coding agents adding features or fixing bugs inside
`apps/studio/`. Three-Live Studio is a multiplatform [AetherUX](https://github.com/google/aetherux)
app compiled from one shared TypeScript/JSX codebase to **Web**, **Android**
(Jetpack Compose + Boa JS runtime), and **iOS** (SwiftUI + Boa JS runtime),
embedding `<ThreeLive>` from `@aether/three-live`.

---

## 1. Where New Code Goes

Keep UI, styles, state, networking, and application workflows **shared once**
in `src/`. Only put thin platform/OS/binary primitives in `src/host_functions/`.

| Change type | Put it here | Notes |
| :--- | :--- | :--- |
| UI controls, HUDs, tabs, modals | `src/components/*.tsx` + `src/styles/global.css` | Wire minimal state & callbacks through `src/index.tsx`. Put web-only CSS (`backdrop-filter`, hover polish, scrollbars) in `src/styles/global.web.css`. |
| State logic, controllers, bridge/LLM/photoreal/Cycles/framing/history/bookmark workflows | `src/lib/*.mjs` | Pure ESM with zero external npm imports. Runs identically on Web and mobile (Boa). |
| Standard 3D/XR viewer operations | `@aether/three-live` (`threeLive.*`) | Use `threeLive.readCamera`, `threeLive.getBounds`, `threeLive.capturePhoto`, `threeLive.activateAR`, `threeLive.exportModel`, `threeLive.encodeSceneLink`, `threeLive.decodeSceneLink` from `src/lib/`. |
| Routing, secrets, blobs, file picking, clipboard, share, URLs, host events, fetch, SSE | Built-in AetherUX APIs | Use `Aether.router`, `Aether.secureStorage`, `Aether.blobs`, `Aether.device.showFilePicker`, `Aether.clipboard.writeText`, `Aether.share`, `Aether.openUrl`, `Aether.onHostEvent`, `fetch`, `Aether.subscribe`, `useState`, `useStorage`, `useSession`. |
| Thin OS, binary, or `<ThreeLive>` host primitives | `src/host_functions/{web,android,ios}/` | Only when AetherUX and `@aether/three-live` do not provide the capability. Implement in lockstep across Web, Android, and iOS under `studio.host.*`. |
| Local bridge server, CLI, MCP server, Cycles runner | `bridge/` | Zero external npm dependencies (`node:*` built-ins only). |

### Directory Map

```text
apps/studio/
├── aether_app_config.json        # Parity compiler profile, plugins, sandbox allowed_rpc & trusted_routes
├── aetherux.lock.json            # Pinned AetherUX commit & @aether/three-live / three-live versions
├── build.sh                      # Builds web dist and stages Android/iOS AetherUX harnesses
├── bridge/                       # Local HTTP/SSE bridge server, CLI, MCP server, Cycles helper & unit tests
└── src/
    ├── index.tsx                 # Root route: state declarations, top-level layout, callback wiring
    ├── error.tsx                 # Error route
    ├── components/               # 15 UI components (Drawer, tabs, HUDs, modals, PhotoOverlay, etc.)
    ├── styles/
    │   ├── global.css            # Cross-platform parity styles (must emit zero styles.dropped.css)
    │   └── global.web.css        # Web-only CSS enhancements
    ├── lib/                      # Shared pure-ESM controllers & utilities (studio_runtime.mjs wires them)
    └── host_functions/
        ├── web.ts + web/         # Web host entry + modular thin primitives
        ├── android.kt + android/ # Android (Kotlin) host entry + modular thin primitives
        └── ios.swift + ios/      # iOS (Swift 6) host entry + modular thin primitives
```

---

## 2. Host Function Surface (`studio.host.*`)

Studio exposes **16** thin `studio.host.*` primitives across Web, Android, and
iOS. Do **not** register `studio.*` application handlers or call
`Aether.host(...)` directly from `.tsx` files — all `Aether.host(...)` calls
belong in `src/lib/*.mjs`.

| Group | Primitive | Contract |
| :--- | :--- | :--- |
| **Boot** | `studio.host.init` | Returns platform/boot metadata, URL environment, demo catalog, and non-secret prefs (never raw API keys). |
| **Prefs & keys** | `studio.host.savePref` | Persists non-secret user preferences in the platform preference store. |
| | `studio.host.keys.migrateLegacy` | Moves pre-existing stored API keys into `Aether.secureStorage` and rebinds `allowedHosts` inside the host (via serialized `SecureStorageRegistry` helpers on Android/iOS) without ever returning plaintext secrets. |
| **Viewer lifecycle** | `studio.host.prepareLoad` | Prepares viewer attributes/state and cancels stale compile timers before opening a scene. |
| | `studio.host.sceneLoaded` | Applies post-load viewer attributes, deferred quality promotion, solar metadata, and compile-timer cleanup. |
| | `studio.host.openScene` | Opens local scripts, blobs, `.gltf` bundles, demos, bundled read-only assets (`readAsset`), resolves active source (`resolveSource`), decodes `b:` links, and returns `shareMeta`. |
| | `studio.host.snapshot` | Captures/restores scene and temporary snapshots, manages pending compile rollback, and tracks local version-history records. |
| | `studio.host.viewport` | 22 `<ThreeLive>`/window ops (camera relay/lens/shift/level/reset, photo viewport/stage, pointer modifiers, allowlisted input reads, document title, selection DOM, AR preflight, image copy) kept identical across W/A/I. |
| **OS & binary** | `studio.host.files.save` | Saves/shares exported `.js`/`.glb`/`.usdz`/image blobs or text via the native share sheet or browser download (also supports validated `http:`/`https:` URL download on Web with sanitized filename and `noopener noreferrer`). |
| | `studio.host.image.prepare` | Resizes/crops raster image blobs with pixel/byte caps, extracts allowlisted raster base64 from JSON blobs, and reads bounded UTF-8 error snippets. |
| | `studio.host.pdf.renderPages` | Rasterizes PDF blobs to PNG page blobs (`PdfRenderer` on Android, `PDFKit` on iOS; `{ unsupported: true, pages: [] }` on Web where Gemini/Anthropic accept native PDFs). |
| **Text & Web-only** | `studio.host.text.extractJsBlock` | Extracts fenced JS blocks (linear-time scan), strips YAML frontmatter, and parses provider LLM JSON (`extractLlmText`) outside mobile wire/regex caps. |
| | `studio.host.text.readBlob` | Reads text blobs in UTF-8-aligned chunks sized so each JSON-serialized reply fits within `240,000` bytes. |
| | `studio.host.text.writeBlob` | Creates/appends text blobs from JSON-safe chunks with filename/MIME sanitization and a `32 MiB` cap. |
| | `studio.host.qr.encode` | Encodes share URLs into QR PNG data URLs on Web (`{ unsupported: true, dataUrl: '' }` on Android/iOS). |
| | `studio.host.roomPreview.set` | Toggles the Web room-scale preview mesh (`{ ok: true }` no-op on Android/iOS). |

---

## 3. Hard Rules & Common Pitfalls

### Architecture & Parity
- **Keep every file in `src/lib/` and `src/host_functions/` `<= 800` lines** (enforced by tests).
- **Keep all 3 platforms in lockstep** whenever touching `src/host_functions/`: identical `studio.host.*` names, identical `studio.host.viewport` ops, matching validation, and matching error shapes.
- **Zero external npm dependencies** in `src/lib/*.mjs` and `bridge/*.test.mjs` (use `node:*` built-ins in tests; CI runs directly on Node 22 without `npm install` in `bridge/`).
- **Keep Studio external-first:** Never commit real street addresses, personal coordinates, personal names, or internal-only host/tool references (use synthetic placeholders such as `'Modern Residence'` / `'San Francisco, CA'` / `37.77, -122.42`).

### AetherUX JSX Compiler & `parity` CSS
- **Zero diagnostics & zero dropped CSS:** Builds must produce zero `AE[0-9]{4}` diagnostics and zero `styles.dropped.css` files (enforced in CI).
- **JSX constraints:**
  - Declare helper subcomponents with `function` or `const` (never `let`/`var`, `AE1047`).
  - Only mount effects `useEffect(fn, [])` are supported (`AE2107`); never access `window` or `document` in `.tsx` (`AE1003`).
  - Never let a `useState` setter in `index.tsx` shadow an imported controller name (alias imports if names match).
  - Top-level statements in `.mjs` helper modules run once when the route's scripts load (avoid JSX, package imports, `import.meta`, and top-level `await`, which trigger `AE1113`). See `ensureStudioRuntimeWired()` in `src/lib/studio_runtime.mjs`.
- **No `id` attributes on reactive nodes inside `Drawer.tsx` or its tabs:** `Drawer.tsx` renders in both desktop and phone-sheet slots, so reactive `id`s collide.

### Mobile Boa 0.21 Runtime (`src/lib/*.mjs`)
- **No browser-only globals:** Do not assume `window`, `document`, `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, `structuredClone`, or `res.body.getReader()` exist in `src/lib/*.mjs`. Use `src/lib/url_utils.mjs` and `studio.host.text.*`.
- **`25,000` iterations per `CallFrame` on trusted routes:** Sibling loops inside one function share the per-frame iteration counter; helper calls start a fresh counter. Use native `indexOf`/`slice`/`split` or chunked helpers for large strings.
- **`64`-frame recursion cap:** Guard recursive helpers with an explicit depth limit (e.g. `<= 16`) and a visited `Set`.
- **`256 KiB` (`262,144`-byte) JSON-serialized UTF-8 wire cap** on `Aether.host` args/results, `StateStore` values, and `http.fetch` `body`:
  - JSON escaping can expand strings up to 6x. Measure actual serialized UTF-8 size via `fitsHostJson(...)` (`src/lib/url_utils.mjs`, `240,000`-byte budget) before sending/returning inline text, and spill larger payloads to `Aether.blobs` via `studio.host.text.readBlob` / `text.writeBlob` and `fetch(..., { bodyBlobId })`.
  - In `fetch`, `bodyBlobId` and `bodyBlobSubstitutions` are **mutually exclusive** (only string `body` + `bodyBlobSubstitutions` combine). `bodyBlobSubstitutions` supports at most `16` keys, `64` occurrences, and `128 MiB` expanded (Studio caps media parts at `15` so `1` slot remains for a visual-refinement screenshot) and must generate random placeholders verified absent from the entire request template.
- **Avoid regexes on large inputs:** Use linear `indexOf` scans or `studio.host.text.extractJsBlock` (avoids ReDoS and AetherUX's `64 KiB` declarative regex haystack cap).
- **Boa `StateStore` typing:** `Aether.write` preserves typed string values in memory, while persisted `storage.*` entries can still lose string type across restarts; normalize string state reads with `asStr(...)` (`src/lib/studio_store.mjs`).
- **Blob lifecycle:** Always release `BlobHandle`s in `finally` (and on cancel, error, or stale-generation exit). When swapping a displayed `aether-blob://` URL, write the new URL to state *before* releasing the previous blob.
- **Host events (`studio.event`):** Hosts emit events (file drops, keyboard shortcuts, viewer callbacks, native file-open intents) on the single typed `studio.event` channel via `Aether.emitHostEvent` (or `window.__ae_host_events` pre-runtime) on Web and `HostEvents.emit(stateStore, "studio.event", payloadJson)` on Android/iOS, subject to the `240,000`-byte JSON-serialized UTF-8 guard. `src/lib/studio_boot.mjs` listens via `Aether.onHostEvent('studio.event', ...)` (returning the unsubscribe handle on unmount/re-init) and fires long-running async jobs (`sendEdit`, `submitCreateFromPrompt`) without awaiting them.

### Security & Secret Isolation
- **API keys are strictly write-only:** Store credentials in `Aether.secureStorage` with exact ASCII `allowedHosts` and inject them via `fetch(..., { secretHeaders })`. Never return raw keys to JS/Boa or forward them to the bridge.
- **Validate URLs before trimming/lowercasing:** Reject control characters, backslashes, non-ASCII characters (`>= 0x7F`), and trailing empty ports before `.trim()` / `.toLowerCase()`.
- **Untrusted configs:** Keep `64 KB` / `8000 ms` fetch bounds and the strict display-only allowlist (dropping bridge command/credential keys and `__proto__`/`constructor`/`prototype`) for GLB `scenes[0].extras.threeLive` and `.studio.json` / `?config=` sidecars.

### Platform-Specific Host Rules
- **Web (`src/host_functions/web.ts` & `web/*.ts`):** Keep files free of runtime TypeScript type annotations (only `import type` / `export type` / `satisfies HostFunctions`) so the zero-dependency test loader stages them as native ESM. Reset offscreen `<canvas>` (`width = height = 0`) and revoke `blob:` URLs in `finally`.
- **Android (`android.kt` & `android/*.kt`):** Wrap every `io.execute` block in `runCatching { ... }.onFailure { completeJson(cb, error) }` so `Aether.host` callbacks never hang; use `Locale.ROOT`; guard `org.json` with `!isNull(...)` + `as? String` (`optString` returns literal `"null"` for JSON `null`); close/recycle `Bitmap`s, `PdfRenderer`, `ParcelFileDescriptor`, and delete temp files in `finally`; pass SAF-compatible MIME types (`['*/*', 'application/octet-stream']` for `.glb`/`.mjs`, `['image/*', 'application/pdf']` for media) to `showFilePicker`.
- **iOS (`ios.swift` & `ios/*.swift`):** Keep code Swift 6 concurrency-clean (`[self]` in nested escaping closures, `Sendable` values across `withCheckedContinuation`, offload heavy synchronous work such as `PDFKit` onto `DispatchQueue.global(qos: .userInitiated)`, wrap multi-page rendering in `autoreleasepool`, check `!doc.isLocked`, and use `.standardized` + `.isFinite && > 0` bounds). Remember Swift treats `"\r\n"` as one `Character` grapheme cluster — handle `"\r\n"` explicitly with `options: .literal` (or scan `.utf8`).

---

## 4. Verification Checklist

Run these checks before opening a PR (`.github/workflows/studio.yml` runs `bridge-test` and `build-studio` automatically on PRs touching `apps/studio/**`):

```bash
# 1. Core three-live web bundles (from repo root, once per clean checkout)
npm install --no-audit --no-fund && npm run build

# 2. Studio Web production builds (root + subpath)
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh \
  --platform web --mode production --base-path "" --out /tmp/studio-dist
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh \
  --platform web --mode production --base-path "/three-live/studio" --out /tmp/studio-dist-sub

# Confirm zero styles.dropped.css and valid JS output
test -z "$(find /tmp/studio-dist-sub -name 'styles.dropped.css')"
for f in /tmp/studio-dist-sub/_aether/scripts/host_functions*.js /tmp/studio-dist-sub/_aether/scripts/routes/index*.js; do
  node --check "$f"
done

# 3. Full Studio bridge, controller, parity, and compiled-CSS test suite (0 failures, 0 skipped)
(cd apps/studio/bridge && STUDIO_DIST_INDEX=/tmp/studio-dist-sub/index.html node --test ./*.test.mjs)

# 4. Native Android & iOS staging (when changing src/host_functions/ or aether_app_config.json)
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh \
  --platform android --clean --out /tmp/studio-dist --native-out /tmp/studio-native
AETHERUX_DIR=/path/to/aetherux bash apps/studio/build.sh \
  --platform ios --clean --out /tmp/studio-dist --native-out /tmp/studio-native

# 5. Shell syntax check
bash -n apps/studio/build.sh
```

When JDK 21 + Android SDK or Swift 6 are available locally and you modified native host files, also compile the staged Android app (`./gradlew :app:compileDebugKotlin` from `AETHERUX_DIR` with `AETHER_ANDROID_APP_DIR`) and syntax-check all staged Swift files (`swiftc -parse -swift-version 6`).
