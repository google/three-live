#!/usr/bin/env node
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
 *
 * @fileoverview Generates root `llms.txt` and `llms-full.txt` (plus copies in
 * `examples/` for GitHub Pages hosting) from the canonical documentation and
 * agent skill files so LLM context feeds never drift from source docs.
 */

const fs = require('fs');
const path = require('path');
const {
  extractAttributeAndPluginCatalog,
  extractKitCatalog,
  renderLlmsDiscoverabilitySummary,
  syncDiscoverabilityDocs,
} = require('./sync_discoverability_docs');

const ROOT_DIR = path.resolve(__dirname, '..');

function stripLeadingLicenseComment(markdown) {
  return markdown
    .replace(/^\s*<!--[\s\S]*?-->\s*/, '')
    .replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n\s*/, '')
    .replace(/^<!-- mdformat (?:off|on).*?-->\n?/gm, '')
    .trim();
}

function buildLlmsIndex(rootDir = ROOT_DIR) {
  const kitCatalog = extractKitCatalog(rootDir);
  const attrCatalog = extractAttributeAndPluginCatalog(rootDir);
  const totalGeos = kitCatalog.reduce((n, k) => n + k.geometries.length, 0);
  const discoverability = renderLlmsDiscoverabilitySummary(kitCatalog, attrCatalog);

  return [
    '# Three-Live (`<three-live>`)',
    '',
    '> Sandboxed Three.js runtime and on-device compiler for AI, mobile, and CAD: MCP tools, parametric domain kits, and native compilation to Android (Filament & Jetpack XR), iOS/visionOS (RealityKit & USDZ), and Web (WebGL2/WebGPU/WebXR).',
    '',
    '## Golden Rules for LLMs & Coding Agents',
    '',
    '- Always include `capabilities="scripts"` (or legacy `allow-client-scripts`) on any `<three-live>` element that contains an inline `<script type="text/three">`.',
    '- Inside `<script type="text/three">`, `THREE` (real headless Three.js `r171` with strict `TL110`–`TL114` diagnostics instead of silent drops) and `scene` (`THREE.Scene`) are pre-defined globals in an isolated Worker sandbox. Add objects via `scene.add(mesh)`.',
    '- Standard `THREE.WebGLRenderer` + `requestAnimationFrame` boilerplate is captured safely, but browser-only APIs (`OrbitControls`, `EffectComposer`, `GLTFLoader`, remote `TextureLoader.load(url)`, `AudioListener`) throw actionable `TL111` errors (and unknown `THREE.*` properties throw `TL110` with typo suggestions). For procedural shaders, use loop-free `THREE.MeshStandardNodeMaterial` + `THREE.TSL` (`three-live-tsl.min.js` / `three-live-full.min.js`). Load a whole `.glb` via `<three-live src="...">`, or compose approved external `.glb` hero/vendor assets inside a procedural scene via `node.userData.asset = { id, fit: "contain"|"cover"|"stretch"|"none", anchor: "bottom"|"center"|"origin", variant, materialOverrides }` (deduplicated & resolved outside the sandbox by `three-live/assets` on web or operator `--asset-dir` / `THREE_LIVE_ASSET_DIR` in CLI/MCP; discover IDs via `three_live_list_assets`).',
    '- Attach spatial traits via `mesh.userData.xr = { grab, scale, billboard, follow, anchor, physics, orbit, handles, dimensions, snapTo, snapSocket, gaze, explode, navigable, sync, particles, holdToAsk, worldUnderstanding, splatUrl, splat, bloom, outline, ik, text, audio, character, agent, integrity, zone, spawner, objective, audioCues }`.',
    '- Procedural CAD, Instancing & IK helpers in `THREE`: `Shape`, `Path`, `ExtrudeGeometry` (incl. 3D `extrudePath`), `SweepGeometry`, `HelixCurve3` / `HelixGeometry`, `LoftGeometry` (`openTop` + `wallThickness` hollow vessels), `PatternInstancer` (`linear`, `grid`, `circular`, `alongCurve`, `toGeometry`), `TextGeometry`, `CSG` (`union`, `subtract`, `intersect`), `InstancedMesh`, and `IKSolver` (`solveTwoBone`, `solveFABRIK`).',
    '- Attach declarative `KHR_interactivity` behavior graphs via `mesh.userData.interactivity = { onSelect, onHoverIn, onHoverOut, onStart, onReceive }`.',
    '- Define walkthrough viewpoints via `scene.userData.bookmarks = [{ name, position: [x, y, z], yawDeg, pitchDeg }]` (`position` = foot/floor height in meters with eye at `y + 1.65 m`, or use `eyePosition: [ex, ey, ez]` for eye height; `yawDeg` `0°` faces `-Z`, or pass `target: [tx, ty, tz]` to derive missing `yawDeg`/`pitchDeg`; never use `lookAt`, warned as `TL201`). Node-level `node.userData.bookmark` inherits the node world position.',
    '- Default strict scene quotas: max `1,000` meshes (`4,000` nodes), `100,000` vertices, `300,000` indices, `16` textures (`2048x2048`), `16 MiB` heap, `1 MiB` script, `3,000 ms` browser watchdog (`1,000 ms` release Boa ceiling). For trusted local/web authoring, operators can select `web` or `studio` profiles or granular finite overrides via `--limits-profile` / `--max-*` (`THREE_LIVE_*`) in CLI/MCP (scenes exceeding strict emit non-fatal `TL108` warnings) or fail-closed JS-only `limits` on `ThreeLiveSandbox` / `ThreeLiveElement.sandboxLimits`.',
    '- Verify, visually inspect, and share scenes headlessly via `npx three-live-cli validate|render|convert|sim|gym|link` (with `--qr` for terminal QR codes; add `--asset-dir <DIR>` / `THREE_LIVE_ASSET_DIR` to resolve `userData.asset` GLB placeholders with optional `catalog.json`; add `--engine node` / `THREE_LIVE_ENGINE=node` for a ~10x faster warm local Node.js/V8 worker on trusted scripts, or keep default `--engine boa` for untrusted code; pass `--joints` or `--recording`/`--time` for articulated robot posing and replay renders) or connect the built-in Model Context Protocol (MCP) stdio server via `npx -y -p three-live three-live-cli mcp` (`three_live_validate`, `three_live_render` incl. `joints`/`recording`/`time`, `three_live_convert`, `three_live_list_assets` for operator-approved GLB catalogs, `three_live_sim`, `three_live_link`, `three_live_from_image`, `three_live_bake_textures` for AI texture packs, plus the closed-loop agent gym `three_live_gym_reset` / `three_live_gym_step` / `three_live_gym_close`).',
    '- For articulated robots and recording replay (URDF/MJCF → `.glb`, ROS 2 & Gemini Robotics SDK `safari_sdk` MCAP → `.tlrec` v1 or `--embed-into` GLB), use the standalone Rust CLI via `npx -y -p three-live three-live-robotics urdf|mcap|inspect` and load the optional `three-live/robotics` (`three-live-robotics.min.js`) add-on **before** `three-live.min.js` / `three-live-viewer.min.js` (0 B added to core bundles).',
    '',
    '## Documentation & Guides',
    '',
    '- [Complete Single-File LLM Reference (`llms-full.txt`)](https://google.github.io/three-live/llms-full.txt): Full concatenated authoring guide, `userData.xr` trait dictionary, spatial plugin reference, and copy-paste recipes.',
    '- [LLM & Agent Authoring Guide (`docs/llm-guide.md`)](https://github.com/google/three-live/blob/main/docs/llm-guide.md): Copy-paste system prompt snippet, allowed `THREE.*` constructors, CLI/MCP `--limits-profile` & `--engine node` options, and diagnostic codes (`TL100`–`TL606`).',
    '- [Standalone Sandbox & R3F Guide (`docs/sandbox.md`)](https://github.com/google/three-live/blob/main/docs/sandbox.md): Renderer-independent `three-live/sandbox` and `three-live/r3f` APIs, fail-closed `limits` presets (`strict`/`web`/`studio`), and `' + "'structured'" + '` vs `' + "'glb'" + '` transfer.',
    '- [`<three-live>` Reference (`docs/three-live.md`)](https://github.com/google/three-live/blob/main/docs/three-live.md): Attributes, `<model-viewer>` drop-in API, `KHR_interactivity` authoring, PBR Next, HDRI, multi-light `shadow-maps`, animations, opt-in `three-live-tsl` loop-free `THREE.TSL` node materials, and Worker/iframe sandboxing.',
    `- [Domain Kits Visual Catalog (\`docs/kits-gallery.md\`)](https://github.com/google/three-live/blob/main/docs/kits-gallery.md): Rendered catalog of all ${totalGeos} parametric constructors across \`THREE.Mechanical\`, \`THREE.Architecture\`, \`THREE.Industrial\`, \`THREE.Science\`, \`THREE.Interior\`, \`THREE.Landscape\`, and \`THREE.Furniture\` (live 3D inspector at \`https://google.github.io/three-live/kits/\`).`,
    '- [Spatial Computing & XR Plugins Guide (`docs/xr.md`)](https://github.com/google/three-live/blob/main/docs/xr.md): Canonical `userData.xr` traits, `three-live/xr-engine`, `three-live/xr-sensors`, all 15 `three-live/spatial` plugins (`head-follow`, `manipulation-handles`, `world-understanding`, `gemini-live`, `spatial-paint`, `depth-particles`, `splat-loader`, `spatial-measure`, `magnetic-snap`, `gaze-dwell`, `exploded-view`, `persistent-anchors`, `spatial-locomotion`, `shared-room`, `spatial-audio`), the 6 `three-live/sim` simulation plugins, the opt-in `three-live/splat-webgpu` Gaussian Splatting compute & render accelerator, `<div slot="spatial">` cards, depth/physics, 25-joint hands, and native mobile bridges.',
    '- [Robotics Display, Articulation, AR & Recording Replay (`docs/robotics.md`)](https://github.com/google/three-live/blob/main/docs/robotics.md): Optional `three-live/robotics` web add-on, native Android (`:robotics:android`) & iOS/visionOS (`ThreeLiveRobotics`) SDKs, standalone Rust `three-live-robotics` CLI (`urdf convert`, ROS 2 & `safari_sdk` `mcap convert`, `--embed-into`, `inspect`), MJCF converter, and `.tlrec` v1 deterministic replay.',
    '- [Developer Cookbook (`docs/cookbook.md`)](https://github.com/google/three-live/blob/main/docs/cookbook.md): Copy-pasteable end-to-end recipes.',
    '',
    discoverability,
    '',
    '## Agent Skills & Repository Rules',
    '',
    '- [Repository Agent Instructions (`AGENTS.md`)](https://github.com/google/three-live/blob/main/AGENTS.md): Architectural invariants, 3-target parity contract, and build/test commands.',
    '- [Scene & App Authoring Skill (`skills/three-live-authoring/SKILL.md`)](https://github.com/google/three-live/blob/main/skills/three-live-authoring/SKILL.md): Progressive-disclosure skill for building 3D and XR apps.',
    '- [Architectural CD-to-3D Skill (`skills/three-live-architecture/SKILL.md`)](https://github.com/google/three-live/blob/main/skills/three-live-architecture/SKILL.md): Progressive-disclosure skill and verification scripts for turning 2D architectural drawings and PDFs into verified 3D buildings.',
    '- [Robotics Display & Recording Replay Skill (`skills/three-live-robotics/SKILL.md`)](https://github.com/google/three-live/blob/main/skills/three-live-robotics/SKILL.md): Progressive-disclosure skill for URDF/MJCF conversion, ROS 2 & Gemini Robotics SDK (`safari_sdk`) MCAP ingestion, `.tlrec` replay, AR articulation, and headless verification.',
    '- [Cross-Platform Plugin Dev Skill (`skills/three-live-plugin-dev/SKILL.md`)](https://github.com/google/three-live/blob/main/skills/three-live-plugin-dev/SKILL.md): Contributor workflow for adding traits and plugins across Web, Android, and iOS/visionOS.',
    '',
  ].join('\n');
}

function buildLlmsFull(rootDir = ROOT_DIR) {
  const sources = [
    'docs/llm-guide.md',
    'skills/three-live-authoring/references/xr-traits-and-plugins.md',
    'skills/three-live-authoring/references/recipes.md',
    'skills/three-live-authoring/references/debugging-and-csp.md',
    'docs/three-live.md',
    'docs/xr.md',
    'docs/robotics.md',
  ];

  const sections = [
    '# Three-Live Complete LLM Reference (`llms-full.txt`)',
    '',
    '> Auto-generated from `docs/` and `skills/`. Do not edit by hand; run `node scripts/build_llms_txt.js`.',
  ];

  for (const relPath of sources) {
    const absPath = path.join(rootDir, relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Missing source doc for llms-full.txt: ${relPath}`);
    }
    const raw = fs.readFileSync(absPath, 'utf8');
    sections.push(
      '',
      '================================================================================',
      `SOURCE: ${relPath}`,
      '================================================================================',
      '',
      stripLeadingLicenseComment(raw),
    );
  }

  return sections.join('\n') + '\n';
}

function generateLlmsFiles() {
  syncDiscoverabilityDocs();
  const llmsTxt = buildLlmsIndex();
  const llmsFullTxt = buildLlmsFull();

  const targets = [
    [path.join(ROOT_DIR, 'llms.txt'), llmsTxt],
    [path.join(ROOT_DIR, 'llms-full.txt'), llmsFullTxt],
    [path.join(ROOT_DIR, 'examples', 'llms.txt'), llmsTxt],
    [path.join(ROOT_DIR, 'examples', 'llms-full.txt'), llmsFullTxt],
  ];

  for (const [filePath, content] of targets) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
  }
  console.log(
    `--> Generated llms.txt (${Buffer.byteLength(llmsTxt)} B) & llms-full.txt (${Buffer.byteLength(llmsFullTxt)} B)`,
  );
}

if (require.main === module) {
  generateLlmsFiles();
}

module.exports = { buildLlmsFull, buildLlmsIndex, generateLlmsFiles };
