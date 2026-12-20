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

## Run with the local bridge

The zero-dependency bridge in `bridge/` serves any project directory over the
open 5-endpoint HTTP/SSE contract (with a `POST /edit` + `GET /edit/:id/stream`
SSE split) and can serve `apps/studio/dist/` same-origin:

```bash
node apps/studio/bridge/cli.mjs \
  --project /path/to/your-scene \
  --serve-static apps/studio/dist \
  --runner claude-code \
  --port 4310
```

Supported runners: `none` (default), `claude-code`, `gemini-cli`, `codex`, and
`custom --agent-cmd "<command>"`.

### Bridge endpoints

| Endpoint | Purpose |
| :--- | :--- |
| `GET /health` | Reachability, runner/agent label, and capabilities. |
| `GET /project` | Active `.glb` URL, metadata, files, versions, optional `checks`, and `exports`. |
| `POST /project/files` | Upload reference files (PDFs/images), `.js` source, or `.glb` models. |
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

## Tests

```bash
node --test apps/studio/bridge/server.test.mjs
```
