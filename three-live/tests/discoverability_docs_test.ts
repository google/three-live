/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Zero-drift verification for auto-generated kit primitive & attribute
 * discoverability documentation (`docs/three-live.md`, `llms.txt`,
 * `examples/llms.txt`, `llms-full.txt`, and `examples/llms-full.txt`).
 */

import * as fs from 'fs';
import {createRequire} from 'module';
import * as path from 'path';

import {
  AUDIO_CUE_EVENTS,
  parseAgent,
  parseAudioCues,
  parseCharacter,
  parseIntegrity,
  parseObjective,
  parseSpawner,
  parseZone,
} from '../src/xr-sim-schema';
import {
  normalizeXRTraits,
  parseAudioEmitter,
  parseTextTrait,
} from '../src/xr-trait-schema';

function findRepoRoot(): string {
  const roots = [path.dirname(process.argv[1] || ''), __dirname, process.cwd()];
  for (const start of roots) {
    let dir = start;
    for (let depth = 0; depth < 6; depth++) {
      if (
        fs.existsSync(path.join(dir, 'docs', 'three-live.md')) &&
        fs.existsSync(path.join(dir, 'scripts', 'sync_discoverability_docs.js'))
      ) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error('Could not locate repository root containing scripts/sync_discoverability_docs.js');
}

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Discoverability docs check failed: ${msg}`);
  }
}

console.log('=== Starting Kit & Attribute Discoverability Docs Tests ===');

const root = findRepoRoot();
// Load CommonJS build scripts dynamically so esbuild does not bundle typescript.
const nodeRequire = createRequire(__filename);
const syncModPath = path.join(root, 'scripts', 'sync_discoverability_docs.js');
const llmsModPath = path.join(root, 'scripts', 'build_llms_txt.js');
// tslint:disable-next-line:no-any
const syncMod = nodeRequire(syncModPath) as any;
// tslint:disable-next-line:no-any
const llmsMod = nodeRequire(llmsModPath) as any;

// 1. Verify docs/three-live.md markers and zero drift against generator
const {updated, existing, kitCatalog, attrCatalog} = syncMod.renderUpdatedThreeLiveDoc(root);
assert(existing.includes(syncMod.KITS_BEGIN) && existing.includes(syncMod.KITS_END), 'docs/three-live.md contains AUTO-GEN-KITS markers');
assert(existing.includes(syncMod.ATTRS_BEGIN) && existing.includes(syncMod.ATTRS_END), 'docs/three-live.md contains AUTO-GEN-ATTRS markers');
assert(
  existing === updated,
  'docs/three-live.md is out of sync with scripts/sync_discoverability_docs.js (run `npm run build` or `node scripts/build_llms_txt.js`)',
);

// 2. Verify llms.txt, examples/llms.txt, llms-full.txt, examples/llms-full.txt are in sync & byte-identical
const expectedLlms = llmsMod.buildLlmsIndex(root);
const expectedLlmsFull = llmsMod.buildLlmsFull(root);
const actualLlms = fs.readFileSync(path.join(root, 'llms.txt'), 'utf8');
const actualExLlms = fs.readFileSync(path.join(root, 'examples', 'llms.txt'), 'utf8');
const actualLlmsFull = fs.readFileSync(path.join(root, 'llms-full.txt'), 'utf8');
const actualExLlmsFull = fs.readFileSync(path.join(root, 'examples', 'llms-full.txt'), 'utf8');

assert(actualLlms === expectedLlms, 'llms.txt is out of sync with scripts/build_llms_txt.js');
assert(actualExLlms === actualLlms, 'examples/llms.txt differs from llms.txt');
assert(actualLlmsFull === expectedLlmsFull, 'llms-full.txt is out of sync with scripts/build_llms_txt.js');
assert(actualExLlmsFull === actualLlmsFull, 'examples/llms-full.txt differs from llms-full.txt');
console.log('   [PASS] docs/three-live.md, llms.txt, llms-full.txt, and examples/ copies have zero drift');

// 3. Every exported *Geometry and create* helper across all 7 kits appears in docs/three-live.md, llms.txt, and llms-full.txt
assert(kitCatalog.length === 7, `Expected 7 domain kits, got ${kitCatalog.length}`);
let totalGeos = 0;
let totalCreators = 0;
for (const kit of kitCatalog) {
  totalGeos += kit.geometries.length;
  totalCreators += kit.creators.length;
  for (const sym of [...kit.geometries, ...kit.creators]) {
    const needle = `\`${sym}\``;
    assert(existing.includes(needle), `Kit symbol ${kit.namespace}.${sym} missing from docs/three-live.md`);
    assert(actualLlms.includes(needle), `Kit symbol ${kit.namespace}.${sym} missing from llms.txt`);
    assert(actualLlmsFull.includes(needle), `Kit symbol ${kit.namespace}.${sym} missing from llms-full.txt`);
  }
}
assert(totalGeos >= 82, `Expected >=82 kit geometries, got ${totalGeos}`);
assert(totalCreators >= 22, `Expected >=22 kit create* helpers, got ${totalCreators}`);

// 4. Explicitly verify high-value previously-undocumented primitives & conventions
for (const requiredToken of [
  'RecessedCoveGeometry',
  'createRecessedCove',
  'RecessedLinearChannelGeometry',
  'createRecessedLinearChannel',
  'ShowerEnclosureGeometry',
  'ShowerFixtureOptions',
  'ShowerFixtureGeometry',
  'LightFixtureGeometry',
  'createLightFixtureGroup',
  'BathAccessoryGeometry',
  'ClosetSystemGeometry',
  'top-to-bottom',
]) {
  assert(existing.includes(requiredToken), `Required discoverability token "${requiredToken}" missing from docs/three-live.md`);
  assert(actualLlms.includes(requiredToken), `Required discoverability token "${requiredToken}" missing from llms.txt`);
  assert(actualLlmsFull.includes(requiredToken), `Required discoverability token "${requiredToken}" missing from llms-full.txt`);
}
console.log(`   [PASS] All ${totalGeos} kit geometries, ${totalCreators} create* helpers, and key conventions verified`);

// 5. Verify every core observedAttribute & key opt-in plugin attributes appear in docs/three-live.md & llms-full.txt
assert(attrCatalog.coreAttributes.length >= 90, `Expected >=90 core observedAttributes, got ${attrCatalog.coreAttributes.length}`);
for (const attr of attrCatalog.coreAttributes) {
  const needle = `\`${attr}\``;
  assert(existing.includes(needle), `Core observedAttribute "${attr}" missing from docs/three-live.md`);
  assert(actualLlmsFull.includes(needle), `Core observedAttribute "${attr}" missing from llms-full.txt`);
}
for (const pluginAttr of [
  'layers-ui',
  'hidden-layers',
  'solo-layer',
  'navigation',
  'ambient-occlusion',
  'screen-space-contact-shadows',
  'section-axis',
  'explode',
  'spatial-measure',
  'texture-pack',
]) {
  const needle = `\`${pluginAttr}\``;
  assert(existing.includes(needle), `Plugin attribute "${pluginAttr}" missing from docs/three-live.md`);
  assert(actualLlmsFull.includes(needle), `Plugin attribute "${pluginAttr}" missing from llms-full.txt`);
}
console.log(`   [PASS] All ${attrCatalog.coreAttributes.length} core attributes and plugin attributes verified`);

// 6. Verify sections bracketed by Markdown horizontal rules (`---`) are preserved in llms-full.txt
for (const preservedSection of [
  '## 1. Quickstart (URDF + MCAP → interactive replay in 3 commands)',
  'capabilities="viewer" robotics-replay-ui',
  '## 2. Canonical `userData.xr` Normalization & Clamping Rules',
  '## Recipe 1: Interactive 3D Product Configurator',
]) {
  assert(
    actualLlmsFull.includes(preservedSection),
    `Expected horizontal-rule-bracketed section "${preservedSection}" in llms-full.txt (check stripLeadingLicenseComment)`,
  );
}
console.log('   [PASS] Horizontal-rule-bracketed doc sections preserved in llms-full.txt');

// 7. Options that the simulation trait parsers don't read are ignored silently, so check the examples
const simParsers: Record<string, (raw: unknown) => object | null> = {
  character: parseCharacter,
  agent: parseAgent,
  integrity: parseIntegrity,
  zone: parseZone,
  spawner: parseSpawner,
  objective: parseObjective,
  audioCues: parseAudioCues,
};
const agentsMd = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
const llmGuide = fs.readFileSync(path.join(root, 'docs', 'llm-guide.md'), 'utf8');
for (const [trait, parse] of Object.entries(simParsers)) {
  const literal = agentsMd.match(new RegExp(`^ {6}${trait}: (\\{.*\\}),$`, 'm'))?.[1];
  assert(literal, `AGENTS.md has no one-line "${trait}" example`);
  const example = new Function(`return (${literal});`)() as Record<string, unknown>;
  const parsed = parse(example) as Record<string, unknown> | null;
  const read: Record<string, unknown> = {...parsed, ...(parsed?.['cues'] as object | undefined)};
  for (const [key, value] of Object.entries(example)) {
    assert(
      JSON.stringify(read[key]) === JSON.stringify(value),
      `AGENTS.md "${trait}.${key}: ${JSON.stringify(value)}" is not read by the trait parser`,
    );
  }

  const options = llmGuide.match(new RegExp(`^ {2}- \`${trait}\`: .*\\{(.*)\\}`, 'm'))?.[1];
  assert(options, `docs/llm-guide.md has no "${trait}" options`);
  // The parser only returns the cues that were set.
  const known = new Set([
    ...Object.keys(parse(example) ?? {}),
    ...(trait === 'audioCues' ? AUDIO_CUE_EVENTS : []),
  ]);
  for (const [, key] of (options as string).matchAll(/(\w+): /g)) {
    assert(known.has(key), `docs/llm-guide.md "${trait}.${key}" is not read by the trait parser`);
  }
}
console.log('   [PASS] Simulation trait examples use options that the parsers read');

// 8. Same check for the other traits whose guides listed options that nothing read.
const otherTraits: Record<string, object | null> = {
  audioEmitter: parseAudioEmitter({preset: 'hum', src: 'https://example.com/a.mp3'}),
  text: parseTextTrait({text: 'a'}),
};
const traitGuides = [
  'docs/llm-guide.md',
  'docs/xr.md',
  'skills/three-live-authoring/SKILL.md',
];
for (const file of traitGuides) {
  const guide = fs.readFileSync(path.join(root, file), 'utf8');
  for (const [trait, parsed] of Object.entries(otherTraits)) {
    // The first `{ ... }` after the trait name at the start of its list item or table row.
    const options = guide.match(new RegExp(`^[ |*-]*\`${trait}\`[^{\n]*\\{ ([^}\n]*) \\}`, 'm'))?.[1];
    assert(options, `${file} has no "${trait}" options`);
    for (const option of (options as string).split(', ')) {
      const key = option.match(/^\w+/)?.[0] ?? option;
      assert(
        key in (parsed as object),
        `${file} "${trait}.${key}" is not read by the trait parser`,
      );
    }
  }
  assert(!/`splat`/.test(guide), `${file} describes "splat", but only "splatUrl" is read`);
}
console.log('   [PASS] audioEmitter, text, and splat options match the parsers');

// 9. A huge value is clamped to the upper limit that each guide states.
const limitGuides: Record<string, (trait: string) => RegExp> = {
  'docs/xr.md': trait => new RegExp(`^\\| \\*\\*\`${trait}\`.*$`, 'm'),
  'skills/three-live-authoring/SKILL.md': trait => new RegExp(`^\`${trait}\`.*$`, 'm'),
  'skills/three-live-authoring/references/xr-traits-and-plugins.md': trait =>
    new RegExp(`^  ${trait}: \\{\\n(?:    .*\\n)+`, 'm'),
};
let limits = 0;
for (const [file, section] of Object.entries(limitGuides)) {
  const guide = fs.readFileSync(path.join(root, file), 'utf8');
  for (const trait of ['bloom', 'outline', 'text']) {
    const body = guide.match(section(trait))?.[0];
    assert(body, `${file} has no "${trait}" section`);
    for (const [, key, max] of (body as string).matchAll(
      /(\w+)(?:` in `|: [\d.]+, +\/\/ )\[[\d.]+, ([\d.]+)\]/g,
    )) {
      const traits = normalizeXRTraits({[trait]: {text: 'a', [key]: 1e9}});
      const parsed = (traits as unknown as Record<string, Record<string, unknown>>)[trait];
      assert(
        parsed[key] === Number(max),
        `${file} says "${trait}.${key}" goes up to ${max}, but the parser allows ${parsed[key]}`,
      );
      limits++;
    }
  }
}
assert(limits >= 14, `Expected at least 14 documented limits, found ${limits}`);
console.log('   [PASS] bloom, outline, and text limits match the parsers');
