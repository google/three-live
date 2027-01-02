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
 * @fileoverview Deterministic build-time generator for domain kit primitive
 * catalogs, option enum tables, and `<three-live>` attribute / opt-in plugin
 * references extracted directly from TypeScript kit sources,
 * `three-live-element.ts`, plugin sources, `package.json`, and
 * `docs/parity.json` (0 B runtime bundle cost).
 *
 * Usage:
 *   node scripts/sync_discoverability_docs.js          # update docs/three-live.md
 *   node scripts/sync_discoverability_docs.js --check  # exit 1 if out of sync
 */

const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT_DIR = path.resolve(__dirname, '..');
const THREE_LIVE_DOC_PATH = path.join(ROOT_DIR, 'docs', 'three-live.md');

const KITS_BEGIN = '<!-- BEGIN:AUTO-GEN-KITS -->';
const KITS_END = '<!-- END:AUTO-GEN-KITS -->';
const ATTRS_BEGIN = '<!-- BEGIN:AUTO-GEN-ATTRS -->';
const ATTRS_END = '<!-- END:AUTO-GEN-ATTRS -->';

const KIT_SPECS = [
  {
    slug: 'architecture',
    namespace: 'Architecture',
    file: 'three-live/src/kits/architecture.ts',
    bundle: 'three-live-kit-architecture.min.js',
    importPath: 'three-live/kits/architecture',
    summary: 'Walls, slabs, staircases, roofs, doors, windows, railings, columns, archways, elevators, and recessed ceiling coves, tray ceilings & channels.',
    notes: [
      '`createCeilingGroup(options?: CeilingGroupOptions, materials?)` supports rectangular and polygonal (including L-shaped) rooms with upward-recessed `coves` and first-class stepped/beveled 1- or 2-tier `tray` ceilings (`tray: true` or `CeilingTraySpec` with `profile: \'stepped\' | \'beveled\'`, `tiers: 1 | 2`, `inset`, `recessDepth`, and concealed perimeter `userData.xr.lighting` LED uplighting).',
      '`createRecessedCove(options?: RecessedCoveOptions)` returns a geometry named `RecessedCoveGeometry` (`profile: \'slot\' | \'shelf\' | \'recessed-led\'`) recessed upward above the ceiling plane (`y >= 0`) with `geometry.userData.cutout` matching `SlabGeometry` openings.',
      '`createRecessedLinearChannel(options?: RecessedLinearChannelOptions)` returns a geometry named `RecessedLinearChannelGeometry` (plaster-in channel + mud flanges + diffuser lens) with `geometry.userData.cutout` for `SlabGeometry`.',
      'Use `THREE.Architecture.materials(geometry, spec)` to map named slots (e.g. `frame`, `glass`, `hardware`, `extFrame`, `intFrame`, `track`, `reveal`) cleanly onto multi-group kit geometries.',
    ],
  },
  {
    slug: 'interior',
    namespace: 'Interior',
    file: 'three-live/src/kits/interior.ts',
    bundle: 'three-live-kit-interior.min.js',
    importPath: 'three-live/kits/interior',
    summary: 'Cabinets, cabinet runs, countertops, mirrors, vanities, showers, tubs, toilets, sinks, faucets, bath accessories, finish zones, appliances, interior & exterior light fixtures, fireplaces, and closet systems.',
    notes: [
      '`ClosetSystemGeometry` stacks each column\'s `columns[].sections[]` **top-to-bottom** (index `0` sits directly under the top cap; the last entry sits at the bottom above the toe-kick).',
      '`MirrorGeometry` and `createMirrorGroup` build standalone wall mirrors & medicine cabinets (`planarMirror: true` emits a separate front-facing reflective quad with `userData.xr.planarMirror`, and `backlit`/`frontLit` LED strips auto-tag `userData.xr.lighting`).',
      '`ShowerEnclosureGeometry` and `createShowerGroup` include integrated shower plumbing via `fixtures?: boolean | ShowerFixtureOptions` (`showerhead` accepts a single `ShowerheadType` or array such as `[\'ceiling-rain-square\', \'wall-round\']`, `handheld`, `valveStyle`, `bodyJets`) plus curbless `\'wet-room\'` partial `glassWidth` panels; there is no standalone `ShowerFixtureGeometry` class.',
      '`LightFixtureGeometry` and `createLightFixtureGroup` cover recessed cans, linear pendants, pendants (`globe | dome | cylinder | cone | ring | saucer | drum | lantern`), vanity bars, sconces, under-cabinet strips, track lights, flush mounts, and exterior `\'path-bollard\'` / `\'uplight\'` fixtures (`createLightFixtureGroup` auto-tags `userData.xr.lighting` and optional `pointLight`).',
      '`BathAccessoryGeometry` and `createBathAccessoryGroup` cover towel bars, heated towel rails, towel rings, toilet-paper holders, robe hooks, grab bars, and `\'floating-shelf\'` (with optional `ledStrip: \'down\' | \'up\' | \'up-down\'`).',
    ],
  },
  {
    slug: 'furniture',
    namespace: 'Furniture',
    file: 'three-live/src/kits/furniture.ts',
    bundle: 'three-live-kit-furniture.min.js',
    importPath: 'three-live/kits/furniture',
    summary: 'Sofas, lounge chairs, beds, nightstands, tables, dining sets, chairs, desks, stools, credenzas, rugs, lamps, and planters.',
    notes: [
      'Pass `THREE.Furniture.materials(geometry, spec)` (or `createMaterial(preset, overrides)`) to resolve semantic slots (`wood`, `upholstery`, `metal`, `glass`, `stone`, `emissive`, `shade`, etc.) from built-in `FINISH_PRESETS`.',
    ],
  },
  {
    slug: 'landscape',
    namespace: 'Landscape',
    file: 'three-live/src/kits/landscape.ts',
    bundle: 'three-live-kit-landscape.min.js',
    importPath: 'three-live/kits/landscape',
    summary: 'Trees, shrubs/grasses/ferns/groundcover patches, heightfield terrain & composable radial horizon skirts, raised decks, retaining walls, pathways, fences, and interactive yard gates.',
    notes: [
      'Use `createTree(options, materials)` and `createPlantPatch(options, materials)` for ready-to-add multi-material / instanced vegetation groups, or `TreeGeometry` / `PlantGeometry` for raw geometries.',
      'Use `createTerrainGroup({ radialSkirt: true })` for a lot terrain paired with a non-shadow-casting, `boundsIgnore: true` radial horizon skirt, and `createGateGroup` for `KHR_interactivity`-hinged yard gates matching `FenceGeometry`.',
    ],
  },
  {
    slug: 'mechanical',
    namespace: 'Mechanical',
    file: 'three-live/src/kits/mechanical.ts',
    bundle: 'three-live-kit-mechanical.min.js',
    importPath: 'three-live/kits/mechanical',
    summary: 'Involute spur/bevel/ring gears, racks, pulleys, ISO metric bolts/nuts/washers, stepped shafts, couplers, bearings, pillow blocks, helical springs, flanges, and structural extrusions.',
    notes: [
      'Use `metricFastener(size)` for ISO thread specs, `gearMeshDistance(gearA, gearB)` (pass gear geometries or `{ module, teeth, internal? }` objects) for exact center distances, ratio, and phase offset, and `motion` helpers for `KHR_interactivity` gear trains, crank-sliders, racks, hinges, and linear slides.',
    ],
  },
  {
    slug: 'industrial',
    namespace: 'Industrial',
    file: 'three-live/src/kits/industrial.ts',
    bundle: 'three-live-kit-industrial.min.js',
    importPath: 'three-live/kits/industrial',
    summary: 'Pipe runs and fittings, valves, centrifugal pumps, pallet racks, conveyors, catwalk platforms, ladders, safety barriers, and storage tanks.',
    notes: [
      'Use `nominalPipeSpec(nps)` for ASME pipe OD/wall lookups, `createValveGroup` for interactive valves, and `flowArrowsAlongRun` for animated/visualized flow indicators.',
    ],
  },
  {
    slug: 'science',
    namespace: 'Science',
    file: 'three-live/src/kits/science.ts',
    bundle: 'three-live-kit-science.min.js',
    importPath: 'three-live/kits/science',
    summary: 'Molecules, crystal lattices, atomic orbitals, optical elements, surface/parametric plots, vector fields, 3D axes, double helices, protein ribbons, isosurfaces, streamlines, dashed lines, and angle arcs.',
    notes: [
      'Use `sampleColormap`, `colormapTexture`, `applyVertexColormap`, `ribbonColorMap`, and `elementSpec` for scientific color scales (`viridis`, `plasma`, `turbo`, `coolwarm`, `plddt`, `spectrum`) and CPK element styling.',
    ],
  },
];

const PLUGIN_ATTR_SOURCES = [
  {
    bundle: 'three-live.min.js',
    importPath: 'three-live (also three-live-full, three-live-webgpu)',
    file: 'three-live/src/ao-config.ts',
    kind: 'const-array',
    symbol: 'AMBIENT_OCCLUSION_ATTRIBUTES',
    notes: 'Real-time screen-space GTAO / baked vertex AO (`ambient-occlusion` = `off|gtao|auto|bake`).',
  },
  {
    bundle: 'three-live.min.js',
    importPath: 'three-live (also three-live-full, three-live-webgpu)',
    file: 'three-live/src/ao-config.ts',
    kind: 'const-array',
    symbol: 'SCREEN_SPACE_CONTACT_SHADOW_ATTRIBUTES',
    notes: 'Screen-space directional contact shadows (`off|on|auto`), reusing the GTAO depth prepass when active.',
  },
  {
    bundle: 'three-live-walkthrough.min.js',
    importPath: 'three-live/walkthrough',
    file: 'three-live/src/plugins/walkthrough.ts',
    kind: 'const-array',
    symbol: 'OBSERVED_ATTRS',
    notes: 'First-person walking, free-flight, click-to-glide, collision, and keyboard turning/bindings.',
  },
  {
    bundle: 'three-live-bookmarks.min.js',
    importPath: 'three-live/bookmarks',
    file: 'three-live/src/plugins/bookmarks.ts',
    kind: 'const-array',
    symbol: 'OBSERVED_ATTRS',
    notes: 'Mode-aware camera bookmarks (`scenes[i].extras.threeLive.bookmarks`), `[`/`]` stepping, and compact `Views` popover (`bookmarks-ui`).',
  },
  {
    bundle: 'three-live-layers.min.js',
    importPath: 'three-live/layers',
    file: 'three-live/src/plugins/layers.ts',
    kind: 'const-array',
    symbol: 'OBSERVED_ATTRS',
    notes: 'Named layer discovery (`extras.xr.layers` / `extras.layer`), visibility toggling, soloing, and compact `layers-ui` panel.',
  },
  {
    bundle: 'three-live-robotics.min.js',
    importPath: 'three-live/robotics',
    file: 'three-live/src/plugins/robotics.ts',
    kind: 'const-array',
    symbol: 'OBSERVED_ATTRS',
    notes: 'Optional articulated URDF/MJCF robot FK, joint sliders (`robotics-ui`), named-frame triads (`robotics-frames`), and deterministic `.tlrec`/embedded-GLB recording replay (`robotics-recording`, `robotics-replay-ui`).',
  },
  {
    bundle: 'three-live-section.min.js',
    importPath: 'three-live/section',
    file: 'three-live/src/plugins/section.ts',
    kind: 'const-array',
    symbol: 'OBSERVED_ATTRS',
    notes: 'Axis-aligned section-plane slider UI (`section-axis`, `section-offset`, `section-ui`).',
  },
  {
    bundle: 'three-live-explode.min.js',
    importPath: 'three-live/explode',
    file: 'three-live/src/xr/plugins/exploded-view.ts',
    kind: 'prop-array',
    symbol: 'observedAttributes',
    notes: 'Declarative assembly explosion (`explode`, `explode-mode`, `explode-scale`).',
  },
  {
    bundle: 'three-live-measure.min.js',
    importPath: 'three-live/measure',
    file: 'three-live/src/xr/plugins/spatial-measure.ts',
    kind: 'prop-array',
    symbol: 'observedAttributes',
    notes: 'Interactive 3D point-to-point dimension caliper (`spatial-measure`, `measure-unit`, `measure-scale`).',
  },
  {
    bundle: 'three-live-ai.min.js',
    importPath: 'three-live/ai',
    file: 'three-live/src/plugins/ai-texture.ts',
    kind: 'static-list',
    attrs: ['texture-pack'],
    notes: 'AI texture pack sidecar loader (`texture-pack`).',
  },
  {
    bundle: 'three-live-xr.min.js',
    importPath: 'three-live/xr-engine',
    file: 'three-live/src/xr/xr-plugin.ts',
    kind: 'prop-array',
    symbol: 'observedAttributes',
    notes: 'WebXR 6DoF engine, light-estimation (`xr-environment`), depth, hands, simulator, and WebMCP.',
  },
];

const SIDECAR_PLUGIN_DESCRIPTIONS = {
  'three-live-lighting.min.js': 'Procedural daylight, moods, sky/solar ephemeris, fog, adaptive exposure, `MOZ_lightmap`, and `LocalLightPool` (bundled in `three-live`, `three-live-full`, `three-live-webgpu`; opt-in for `three-live-viewer`).',
  'three-live-mirrors.min.js': 'Off-axis real-time planar reflections (`userData.xr.planarMirror`; opt-in for `three-live-viewer`).',
  'three-live-postprocessing.min.js': 'Dual-Kawase HDR bloom and inverted-hull silhouette outlines (opt-in for `three-live-viewer`).',
  'three-live-interactivity.min.js': 'Khronos `KHR_interactivity` behavior-graph VM and pointer hover host (opt-in for `three-live-viewer` / `three-live`).',
  'three-live-extra-model.min.js': '`<extra-model>` multi-model composition and GLB merger (opt-in for `three-live-viewer`; bundled in `three-live`, `three-live/full`, `three-live/webgpu`, and `three-live/view`).',
  'three-live-animation.min.js': '`KHR_animation_pointer` playback, GPU skinning/morphs, and animated/skinned USDZ export (opt-in for `three-live-viewer`).',
  'three-live-procedural.min.js': '`THREE.ProceduralTexture` PBR presets and viewer-side deferred procedural hydration (`--procedural-textures=defer`).',
  'three-live-meshopt.min.js': 'Offline `EXT_meshopt_compression` decoder (`--compress=meshopt`).',
  'three-live-walkthrough.min.js': 'First-person walkthrough, free-flight, click-to-glide, collision, and remappable keyboard turning.',
  'three-live-bookmarks.min.js': 'Mode-aware camera bookmarks (`threeLive.bookmarks`), `[`/`]` keyboard stepping, and collapsible `Views` popover (`bookmarks-ui`).',
  'three-live-layers.min.js': 'Named layer discovery, per-layer visibility/solo, part isolation, and collapsible `layers-ui` panel.',
  'three-live-robotics.min.js': 'Optional URDF/MJCF articulated robot FK, joint sliders (`robotics-ui`), named-frame triads (`robotics-frames`), and stateless `.tlrec` v1 / embedded-GLB recording replay (`robotics-recording`, `robotics-replay-ui`; 0 B in core bundles; [guide](robotics.md)).',
  'three-live-section.min.js': 'Axis-aligned section-plane controller and optional interactive `section-ui` slider.',
  'three-live-explode.min.js': 'Standalone exploded-assembly controller (`explode`, `explode-mode`, `explode-scale`).',
  'three-live-measure.min.js': 'Standalone 3D measurement caliper (`spatial-measure`, `measure-unit`, `measure-scale`).',
  'three-live-prefabs.min.js': 'Experimental `PrefabView`: draws many copies of a few GLB models at given positions. Separate from `<three-live>` ([guide](prefabs.md)).',
  'three-live-tsl.min.js': 'Loop-free `THREE.TSL` / `MeshStandardNodeMaterial` procedural shaders (`extras.tsl`).',
  'three-live-assets.min.js': 'Host-side GLB asset resolver (`userData.asset = { id, fit, anchor, variant, materialOverrides }`).',
  'three-live-edits.min.js': 'Host-side non-destructive scene edit stack (`three-live/edits`): `replace` / index-preserving `append` (`parent` + `transform`) / detach-only `remove` ops with preview/accept/reject/undo.',
  'three-live-ai.min.js': 'AI authoring helpers and `texture-pack` loader (`three-live/ai`).',
  'three-live-cad.min.js': 'Parametric CAD primitives (`SweepGeometry`, `HelixGeometry`, `LoftGeometry`, `PatternInstancer`, `CSG`).',
  'three-live-studio.min.js': 'Studio visual add-ons bundle (hotspots, PBR Next, HDRI, shadows, bloom, outlines, variants, LOD).',
  'three-live-kits.min.js': 'All 7 parametric domain kits combined (`Architecture`, `Interior`, `Furniture`, `Landscape`, `Mechanical`, `Industrial`, `Science`).',
  'three-live-xr.min.js': 'Opt-in WebXR 6DoF engine plugin (`xr-mode`, `xr-depth`, `xr-hands`, `xr-simulator`, `xr-profile`, `xr-environment`, WebMCP).',
};

function hasExportModifier(node) {
  return Boolean(node.modifiers && node.modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function extractStringLiterals(typeNode) {
  if (!typeNode) return [];
  if (ts.isParenthesizedTypeNode(typeNode)) {
    return extractStringLiterals(typeNode.type);
  }
  if (ts.isLiteralTypeNode(typeNode) && ts.isStringLiteral(typeNode.literal)) {
    return [typeNode.literal.text];
  }
  if (ts.isUnionTypeNode(typeNode)) {
    const out = [];
    for (const t of typeNode.types) {
      if (ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal)) {
        out.push(t.literal.text);
      } else if (ts.isParenthesizedTypeNode(t)) {
        out.push(...extractStringLiterals(t.type));
      }
    }
    return out;
  }
  return [];
}

function extractReferencedTypeNames(typeNode, sf, out = new Set()) {
  if (!typeNode) return out;
  if (ts.isTypeReferenceNode(typeNode)) {
    const name = typeNode.typeName.getText(sf);
    if (name !== 'ReadonlyArray' && name !== 'Array' && name !== 'Record' && name !== 'Partial' && name !== 'Readonly') {
      out.add(name);
    }
    if (typeNode.typeArguments) {
      for (const arg of typeNode.typeArguments) extractReferencedTypeNames(arg, sf, out);
    }
    return out;
  }
  if (ts.isArrayTypeNode(typeNode)) {
    extractReferencedTypeNames(typeNode.elementType, sf, out);
    return out;
  }
  if (ts.isTypeOperatorNode(typeNode)) {
    extractReferencedTypeNames(typeNode.type, sf, out);
    return out;
  }
  if (ts.isParenthesizedTypeNode(typeNode)) {
    extractReferencedTypeNames(typeNode.type, sf, out);
    return out;
  }
  if (ts.isUnionTypeNode(typeNode) || ts.isIntersectionTypeNode(typeNode)) {
    for (const t of typeNode.types) extractReferencedTypeNames(t, sf, out);
    return out;
  }
  return out;
}

function getJsDocSummary(node, src) {
  const ranges = ts.getLeadingCommentRanges(src, node.getFullStart());
  if (!ranges || ranges.length === 0) return '';
  for (let i = ranges.length - 1; i >= 0; i--) {
    const raw = src.slice(ranges[i].pos, ranges[i].end);
    if (!raw.startsWith('/**')) continue;
    const cleaned = raw
      .replace(/^\/\*\*/, '')
      .replace(/\*\/$/, '')
      .split('\n')
      .map((line) => line.replace(/^\s*\*\s?/, '').trim())
      .filter((line) => line && !line.startsWith('@'))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned) return cleaned;
  }
  return '';
}

function escapePipeCell(str) {
  return String(str).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function formatCodeList(items) {
  return items.map((s) => `\`${s}\``).join(', ');
}

function parseKitFile(rootDir, spec) {
  const absPath = path.join(rootDir, spec.file);
  const src = fs.readFileSync(absPath, 'utf8');
  const sf = ts.createSourceFile(absPath, src, ts.ScriptTarget.Latest, true);

  const typeUnions = new Map();
  const interfaces = new Map();
  const decls = new Map();
  let nsMembers = [];

  function recordFunctionParams(name, parameters, kind) {
    const params = parameters.map((p) => {
      const rawType = p.type ? p.type.getText(sf) : 'unknown';
      let primaryType = null;
      if (p.type) {
        const refs = [...extractReferencedTypeNames(p.type, sf)];
        primaryType = refs[0] || null;
      }
      return {
        name: p.name.getText(sf),
        optional: Boolean(p.questionToken || p.initializer),
        primaryType,
        rawType,
      };
    });
    if (!decls.has(name)) {
      decls.set(name, {kind, params});
    }
  }

  function visit(node) {
    if (ts.isTypeAliasDeclaration(node) && hasExportModifier(node)) {
      const lits = extractStringLiterals(node.type);
      if (lits.length > 0) {
        typeUnions.set(node.name.text, {
          values: lits,
          doc: getJsDocSummary(node, src),
        });
      }
    }
    if (ts.isInterfaceDeclaration(node) && hasExportModifier(node)) {
      const ext = [];
      if (node.heritageClauses) {
        for (const hc of node.heritageClauses) {
          for (const t of hc.types) ext.push(t.expression.getText(sf));
        }
      }
      const props = [];
      for (const m of node.members) {
        if (ts.isPropertySignature(m) && m.name && m.type) {
          const propName = m.name.getText(sf).replace(/^['"]|['"]$/g, '');
          const lits = extractStringLiterals(m.type);
          const refs = [...extractReferencedTypeNames(m.type, sf)];
          props.push({
            name: propName,
            optional: Boolean(m.questionToken),
            literals: lits,
            refs,
            doc: getJsDocSummary(m, src),
          });
        }
      }
      interfaces.set(node.name.text, {
        extends: ext,
        doc: getJsDocSummary(node, src),
        props,
      });
    }
    if (ts.isClassDeclaration(node) && node.name) {
      const ctor = node.members.find((m) => ts.isConstructorDeclaration(m));
      recordFunctionParams(node.name.text, ctor ? ctor.parameters : [], 'class');
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      recordFunctionParams(node.name.text, node.parameters, 'function');
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      if (
        node.name.text === spec.namespace &&
        ts.isObjectLiteralExpression(node.initializer)
      ) {
        nsMembers = node.initializer.properties
          .map((p) => (p.name ? p.name.getText(sf) : null))
          .filter(Boolean);
      } else if (
        ts.isArrowFunction(node.initializer) ||
        ts.isFunctionExpression(node.initializer)
      ) {
        recordFunctionParams(node.name.text, node.initializer.parameters, 'function');
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  function collectInterfaceProps(ifaceName, visited = new Set()) {
    if (!ifaceName || visited.has(ifaceName)) return [];
    visited.add(ifaceName);
    const info = interfaces.get(ifaceName);
    if (!info) return [];
    const inherited = [];
    for (const parent of info.extends) {
      inherited.push(...collectInterfaceProps(parent, visited));
    }
    const byName = new Map();
    for (const p of inherited) byName.set(p.name, p);
    for (const p of info.props) byName.set(p.name, p);
    return [...byName.values()];
  }

  function summarizeOptions(optionsTypeName) {
    if (!optionsTypeName || !interfaces.has(optionsTypeName)) return '';
    const props = collectInterfaceProps(optionsTypeName);
    const parts = [];
    for (const p of props) {
      if (p.literals.length >= 2) {
        const vals = p.literals.map((v) => `'${v}'`).join(' | ');
        parts.push(`\`${p.name}\`: ${vals}`);
        continue;
      }
      const unionRef = p.refs.find((r) => typeUnions.has(r));
      if (unionRef) {
        parts.push(`\`${p.name}\`: \`${unionRef}\``);
        continue;
      }
      // Surface key nested option interfaces (e.g. ShowerFixtureOptions, ClosetColumnSpec -> ClosetSectionSpec)
      const nestedIface = p.refs.find((r) => interfaces.has(r) && /(?:FixtureOptions|SectionSpec|ColumnSpec)$/.test(r));
      if (nestedIface) {
        if (nestedIface === 'ClosetColumnSpec') {
          const secInfo = interfaces.get('ClosetSectionSpec');
          const secTypeProp = secInfo?.props.find((sp) => sp.name === 'type');
          const secVals = secTypeProp?.literals?.length
            ? ` (${secTypeProp.literals.map((v) => `'${v}'`).join(' | ')})`
            : '';
          parts.push(`\`columns[].sections[]\` (top-to-bottom): \`ClosetSectionSpec\`${secVals}`);
        } else {
          const subProps = collectInterfaceProps(nestedIface);
          const subHighlights = subProps
            .filter((sp) => sp.literals.length >= 2)
            .map((sp) => `\`${sp.name}\`: ${sp.literals.map((v) => `'${v}'`).join(' | ')}`);
          const suffix = subHighlights.length ? ` (${subHighlights.join('; ')})` : '';
          parts.push(`\`${p.name}\`: \`${nestedIface}\`${suffix}`);
        }
      }
    }
    if (parts.length > 0) return parts.join('; ');
    // Fall back to top 6 scalar property names when the interface has no enum fields.
    const names = props.slice(0, 7).map((p) => `\`${p.name}\``);
    return names.length ? `keys: ${names.join(', ')}${props.length > 7 ? ', …' : ''}` : '';
  }

  const geometries = nsMembers.filter((m) => m.endsWith('Geometry'));
  const creators = nsMembers.filter((m) => m.startsWith('create'));
  const helpers = nsMembers.filter(
    (m) => !m.endsWith('Geometry') && !m.startsWith('create') && !/^[A-Z0-9_]+$/.test(m),
  );

  const primarySymbols = [...geometries, ...creators].map((name) => {
    const decl = decls.get(name);
    const firstParam = decl?.params?.[0] || null;
    const optionsType = firstParam && firstParam.primaryType && interfaces.has(firstParam.primaryType)
      ? firstParam.primaryType
      : null;
    const kind = name.endsWith('Geometry') ? 'Geometry' : 'Helper';
    const enumSummary = summarizeOptions(optionsType);
    return {
      name,
      kind,
      optionsType,
      enumSummary,
    };
  });

  const enums = [...typeUnions.entries()].map(([name, info]) => ({
    name,
    values: info.values,
    doc: info.doc,
  }));

  return {
    ...spec,
    nsMembers,
    geometries,
    creators,
    helpers,
    primarySymbols,
    enums,
  };
}

function extractKitCatalog(rootDir = ROOT_DIR) {
  return KIT_SPECS.map((spec) => parseKitFile(rootDir, spec));
}

function extractStringArrayFromSource(absPath, kind, symbol) {
  const src = fs.readFileSync(absPath, 'utf8');
  const sf = ts.createSourceFile(absPath, src, ts.ScriptTarget.Latest, true);
  let found = null;
  function extractStrings(expr) {
    if (!expr) return null;
    if (ts.isAsExpression(expr)) return extractStrings(expr.expression);
    if (ts.isArrayLiteralExpression(expr)) {
      return expr.elements
        .filter((e) => ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))
        .map((e) => e.text);
    }
    return null;
  }
  function visit(node) {
    if (found) return;
    if (
      kind === 'const-array' &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === symbol
    ) {
      found = extractStrings(node.initializer);
    } else if (
      kind === 'prop-array' &&
      ts.isPropertyAssignment(node) &&
      node.name.getText(sf) === symbol
    ) {
      found = extractStrings(node.initializer);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  if (!found || found.length === 0) {
    throw new Error(`Could not extract string array "${symbol}" from ${absPath}`);
  }
  return found;
}

function extractAttributeAndPluginCatalog(rootDir = ROOT_DIR) {
  const elPath = path.join(rootDir, 'three-live', 'src', 'three-live-element.ts');
  const elSrc = fs.readFileSync(elPath, 'utf8');
  const obsMatch = elSrc.match(/static readonly observedAttributes =\s*'([^']+)'\.split\(/);
  if (!obsMatch) {
    throw new Error('Could not parse ThreeLiveElement.observedAttributes');
  }
  const coreAttributes = obsMatch[1].trim().split(/\s+/);

  const parity = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'docs', 'parity.json'), 'utf8'),
  );
  const pkg = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'),
  );

  const parityById = new Map();
  for (const feat of parity.features) {
    parityById.set(feat.id, feat);
  }

  // Map bundle filename -> npm export subpath (e.g. `three-live-layers.min.js` -> `three-live/layers`)
  const bundleToSubpath = new Map();
  for (const [subpath, entry] of Object.entries(pkg.exports || {})) {
    const imp = typeof entry === 'string' ? entry : entry?.import;
    if (typeof imp !== 'string') continue;
    const base = path.basename(imp).replace(/\.js$/, '.min.js');
    const cleanSub = subpath === '.' ? 'three-live' : `three-live/${subpath.replace(/^\.\//, '')}`;
    bundleToSubpath.set(base, cleanSub);
  }

  const pluginAttributeGroups = PLUGIN_ATTR_SOURCES.map((srcSpec) => {
    const attrs =
      srcSpec.kind === 'static-list'
        ? [...srcSpec.attrs]
        : extractStringArrayFromSource(
            path.join(rootDir, srcSpec.file),
            srcSpec.kind,
            srcSpec.symbol,
          );
    return {
      bundle: srcSpec.bundle,
      importPath: srcSpec.importPath,
      attrs,
      notes: srcSpec.notes,
    };
  });

  const attrRows = [];
  const seenAttrs = new Set();

  function parityFlags(attrName) {
    const feat = parityById.get(`attr:${attrName}`);
    if (!feat) return {web: '✓', ios: '—', android: '—', tracked: false};
    return {
      web: feat.platforms.web?.status === 'supported' ? '✓' : '—',
      ios: feat.platforms.ios?.status === 'supported' ? '✓' : '—',
      android: feat.platforms.android?.status === 'supported' ? '✓' : '—',
      tracked: true,
    };
  }

  for (const attr of coreAttributes) {
    seenAttrs.add(attr);
    attrRows.push({
      attr,
      owner: '`ThreeLiveElement` (core)',
      ...parityFlags(attr),
    });
  }
  for (const group of pluginAttributeGroups) {
    for (const attr of group.attrs) {
      if (seenAttrs.has(attr)) continue;
      seenAttrs.add(attr);
      attrRows.push({
        attr,
        owner: `\`${group.importPath}\` (\`${group.bundle}\`)`,
        ...parityFlags(attr),
      });
    }
  }

  const pluginBundles = parity.features
    .filter((f) => f.category === 'bundle')
    .map((f) => f.id.replace(/^bundle:/, ''))
    .filter((b) => Object.prototype.hasOwnProperty.call(SIDECAR_PLUGIN_DESCRIPTIONS, b))
    .map((bundle) => {
      const attrGroup = pluginAttributeGroups.find((g) => g.bundle === bundle);
      return {
        bundle,
        importPath: bundleToSubpath.get(bundle) || `three-live/${bundle.replace(/^three-live-|\.min\.js$/g, '')}`,
        attrs: attrGroup ? attrGroup.attrs : [],
        description: SIDECAR_PLUGIN_DESCRIPTIONS[bundle],
      };
    });

  return {
    coreAttributes,
    pluginAttributeGroups,
    attrRows,
    pluginBundles,
  };
}

function renderKitsMarkdown(kitCatalog) {
  const totalGeos = kitCatalog.reduce((n, k) => n + k.geometries.length, 0);
  const totalCreators = kitCatalog.reduce((n, k) => n + k.creators.length, 0);

  const lines = [
    KITS_BEGIN,
    '<!-- Auto-generated from three-live/src/kits/*.ts by scripts/sync_discoverability_docs.js. Do not edit by hand. -->',
    '',
    '## Domain Kits Primitive, Helper & Option Enum Reference',
    '',
    `All **${kitCatalog.length} parametric domain kits** (**${totalGeos} \`*Geometry\` constructors** and **${totalCreators} \`create*\` helpers**) are opt-in via \`<three-live kits="architecture,interior,...">\` (or \`kits="all"\`) and a-la-carte imports (\`three-live/kits/<name>\` or \`three-live/kits\`).`,
    '',
  ];

  for (const kit of kitCatalog) {
    lines.push(
      `### \`THREE.${kit.namespace}\` (\`kits="${kit.slug}"\` / \`${kit.importPath}\` / \`${kit.bundle}\`)`,
    );
    lines.push('');
    lines.push(kit.summary);
    lines.push('');
    if (kit.notes.length > 0) {
      for (const note of kit.notes) {
        lines.push(`- ${note}`);
      }
      lines.push('');
    }
    lines.push('<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->');
    lines.push('| Export | Kind | Options Type | Key Option Enums / Fields |');
    lines.push('| :--- | :--- | :--- | :--- |');
    for (const sym of kit.primarySymbols) {
      const optCell = sym.optionsType ? `\`${sym.optionsType}\`` : '—';
      const enumCell = sym.enumSummary ? escapePipeCell(sym.enumSummary) : '—';
      lines.push(`| \`${sym.name}\` | ${sym.kind} | ${optCell} | ${enumCell} |`);
    }
    lines.push('<!-- mdformat on -->');
    lines.push('');
    if (kit.helpers.length > 0) {
      lines.push(`- **Utilities:** ${formatCodeList(kit.helpers)}`);
    }
    if (kit.enums.length > 0) {
      lines.push('');
      lines.push(`<details><summary><strong>Exported Option Union Types (${kit.enums.length})</strong></summary>`);
      lines.push('');
      lines.push('<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->');
      lines.push('| Type | Allowed Values |');
      lines.push('| :--- | :--- |');
      for (const en of kit.enums) {
        const vals = en.values.map((v) => `\`'${v}'\``).join(' \\| ');
        lines.push(`| \`${en.name}\` | ${vals} |`);
      }
      lines.push('<!-- mdformat on -->');
      lines.push('');
      lines.push('</details>');
    }
    lines.push('');
  }

  lines.push(KITS_END);
  return lines.join('\n');
}

function renderAttrsMarkdown(attrCatalog) {
  const lines = [
    ATTRS_BEGIN,
    '<!-- Auto-generated from three-live/src/three-live-element.ts, plugin sources, package.json, and docs/parity.json by scripts/sync_discoverability_docs.js. Do not edit by hand. -->',
    '',
    '### Complete `<three-live>` Attribute & Opt-In Plugin Index',
    '',
    `Extracted directly from \`ThreeLiveElement.observedAttributes\` (**${attrCatalog.coreAttributes.length} core attributes**), plugin attribute observers (**${attrCatalog.attrRows.length - attrCatalog.coreAttributes.length} plugin attributes**), and [\`docs/parity.json\`](parity.json).`,
    '',
    '#### Opt-In Plugins & Sidecar Bundles',
    '',
    '<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->',
    '| Import Subpath | Bundle (`dist/`) | Observed Attributes | Purpose |',
    '| :--- | :--- | :--- | :--- |',
  ];

  for (const p of attrCatalog.pluginBundles) {
    const attrCell = p.attrs.length > 0 ? formatCodeList(p.attrs) : '—';
    lines.push(
      `| \`${p.importPath}\` | \`${p.bundle}\` | ${escapePipeCell(attrCell)} | ${escapePipeCell(p.description)} |`,
    );
  }
  lines.push('<!-- mdformat on -->');
  lines.push('');
  lines.push('#### Full Observed Attribute Parity Matrix');
  lines.push('');
  lines.push(
    'Cross-platform columns (`✓` / `—`) reflect [`docs/parity.json`](parity.json) attribute parity; untracked web-only plugin DOM attributes show `—` for iOS/Android (native runtime equivalents are tracked under `runtime`/`bundle` entries in `docs/parity.json`).',
  );
  lines.push('');
  lines.push('<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->');
  lines.push('| Attribute | Owner / Bundle | Web | iOS | Android |');
  lines.push('| :--- | :--- | :---: | :---: | :---: |');
  for (const row of attrCatalog.attrRows) {
    lines.push(
      `| \`${row.attr}\` | ${escapePipeCell(row.owner)} | ${row.web} | ${row.ios} | ${row.android} |`,
    );
  }
  lines.push('<!-- mdformat on -->');
  lines.push('');
  lines.push(ATTRS_END);
  return lines.join('\n');
}

function renderLlmsDiscoverabilitySummary(kitCatalog, attrCatalog) {
  const totalGeos = kitCatalog.reduce((n, k) => n + k.geometries.length, 0);
  const totalCreators = kitCatalog.reduce((n, k) => n + k.creators.length, 0);

  const lines = [
    `## Domain Kits Quick Reference (${kitCatalog.length} Kits, ${totalGeos} Geometries, ${totalCreators} Helpers)`,
    '',
    'Opt in via `<three-live kits="architecture,interior,...">` (or `kits="all"`), or import `three-live/kits/<name>`. Add-ons load the same way: `kits="cad"` (`three-live-cad.min.js`: `CSG`, `ExtrudeGeometry`, `TextGeometry`, ...) and `kits="lighting"` (`three-live-lighting.min.js`: `AOBaker`).',
    '',
  ];

  for (const kit of kitCatalog) {
    const names = [...kit.geometries, ...kit.creators].map((s) => `\`${s}\``).join(', ');
    lines.push(`- **\`THREE.${kit.namespace}\`** (\`kits="${kit.slug}"\`): ${names}`);
  }
  lines.push('');
  lines.push('Key kit conventions (auto-synced from source):');
  lines.push('- `THREE.Architecture.createRecessedCove` (returns `RecessedCoveGeometry`, `profile: \'slot\' | \'shelf\' | \'recessed-led\'`) and `createRecessedLinearChannel` (returns `RecessedLinearChannelGeometry`) emit `geometry.userData.cutout` for `SlabGeometry`.');
  lines.push('- `THREE.Interior.ClosetSystemGeometry` stacks `columns[].sections[]` **top-to-bottom** (index `0` at the top under the cap; last at the bottom above the toe-kick).');
  lines.push('- `THREE.Interior.ShowerEnclosureGeometry` / `createShowerGroup` configure plumbing via `fixtures?: boolean | ShowerFixtureOptions` (`showerhead`, `handheld`, `valveStyle`, `bodyJets`; no standalone `ShowerFixtureGeometry`).');
  lines.push('- `THREE.Interior.LightFixtureGeometry` / `createLightFixtureGroup` and `BathAccessoryGeometry` (incl. `\'floating-shelf\'`) cover built-in lighting and bath hardware.');
  lines.push('');
  lines.push(
    `## \`<three-live>\` Attributes & Opt-In Plugins (${attrCatalog.coreAttributes.length} Core + ${attrCatalog.attrRows.length - attrCatalog.coreAttributes.length} Plugin Attributes)`,
  );
  lines.push('');
  for (const p of attrCatalog.pluginBundles) {
    const attrPart = p.attrs.length > 0 ? ` — attrs: ${p.attrs.map((a) => `\`${a}\``).join(', ')}` : '';
    lines.push(`- \`${p.importPath}\` (\`${p.bundle}\`)${attrPart}`);
  }
  lines.push('');
  lines.push(
    `Full attribute table and kit option enums are auto-generated in [\`docs/three-live.md\`](https://github.com/google/three-live/blob/main/docs/three-live.md) and embedded in [\`llms-full.txt\`](https://google.github.io/three-live/llms-full.txt).`,
  );
  return lines.join('\n');
}

function replaceMarkerSection(docText, beginMarker, endMarker, rendered) {
  const startIdx = docText.indexOf(beginMarker);
  const endIdx = docText.indexOf(endMarker);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `Missing marker pair ${beginMarker} ... ${endMarker} in docs/three-live.md`,
    );
  }
  return (
    docText.slice(0, startIdx) +
    rendered +
    docText.slice(endIdx + endMarker.length)
  );
}

function renderUpdatedThreeLiveDoc(rootDir = ROOT_DIR) {
  const kitCatalog = extractKitCatalog(rootDir);
  const attrCatalog = extractAttributeAndPluginCatalog(rootDir);
  const existing = fs.readFileSync(path.join(rootDir, 'docs', 'three-live.md'), 'utf8');
  let updated = replaceMarkerSection(
    existing,
    ATTRS_BEGIN,
    ATTRS_END,
    renderAttrsMarkdown(attrCatalog),
  );
  updated = replaceMarkerSection(
    updated,
    KITS_BEGIN,
    KITS_END,
    renderKitsMarkdown(kitCatalog),
  );
  return {updated, existing, kitCatalog, attrCatalog};
}

function syncDiscoverabilityDocs({rootDir = ROOT_DIR, check = false} = {}) {
  const {updated, existing, kitCatalog, attrCatalog} = renderUpdatedThreeLiveDoc(rootDir);
  const docPath = path.join(rootDir, 'docs', 'three-live.md');
  if (check) {
    if (existing !== updated) {
      throw new Error(
        'docs/three-live.md auto-generated kit/attribute sections are out of sync. Run: node scripts/sync_discoverability_docs.js',
      );
    }
    console.log('docs/three-live.md auto-generated kit & attribute sections are in sync.');
    return {changed: false, kitCatalog, attrCatalog};
  }
  const changed = existing !== updated;
  if (changed) {
    fs.writeFileSync(docPath, updated, 'utf8');
  }
  const totalGeos = kitCatalog.reduce((n, k) => n + k.geometries.length, 0);
  const totalCreators = kitCatalog.reduce((n, k) => n + k.creators.length, 0);
  console.log(
    `--> Synced docs/three-live.md (${kitCatalog.length} kits: ${totalGeos} geometries + ${totalCreators} helpers, ${attrCatalog.attrRows.length} attributes)`,
  );
  return {changed, kitCatalog, attrCatalog};
}

if (require.main === module) {
  const check = process.argv.includes('--check');
  try {
    syncDiscoverabilityDocs({check});
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

module.exports = {
  ATTRS_BEGIN,
  ATTRS_END,
  KITS_BEGIN,
  KITS_END,
  extractAttributeAndPluginCatalog,
  extractKitCatalog,
  renderAttrsMarkdown,
  renderKitsMarkdown,
  renderLlmsDiscoverabilitySummary,
  renderUpdatedThreeLiveDoc,
  syncDiscoverabilityDocs,
};
