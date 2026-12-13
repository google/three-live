/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {execFileSync} from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const PLATFORMS = ['web', 'ios', 'android'] as const;
type Platform = (typeof PLATFORMS)[number];

interface PlatformEntry {
  status: 'supported' | 'gap';
  test?: string;
  notes?: string;
}

interface FeatureEntry {
  id: string;
  category: 'attribute' | 'bundle' | 'method' | 'trait' | 'kit' | 'runtime';
  name: string;
  platforms: Record<Platform, PlatformEntry>;
}

interface ExceptionEntry {
  kind: 'permanent' | 'debt';
  reason: string;
  closingStep?: string;
}

interface ParityManifest {
  schemaVersion: number;
  features: FeatureEntry[];
  exceptions: Record<string, ExceptionEntry>;
}

function findRepoRoot(): string {
  const roots = [path.dirname(process.argv[1] || ''), __dirname, process.cwd()];
  for (const start of roots) {
    let dir = start;
    for (let depth = 0; depth < 6; depth++) {
      if (
        fs.existsSync(path.join(dir, 'docs', 'parity.json')) &&
        fs.existsSync(path.join(dir, 'scripts', 'build.js'))
      ) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error('Could not locate repository root containing docs/parity.json');
}

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Parity manifest check failed: ${msg}`);
  }
}

console.log('=== Starting Cross-Platform Parity Manifest Tests ===');

const root = findRepoRoot();
const manifestPath = path.join(root, 'docs', 'parity.json');
const manifest: ParityManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

assert(manifest.schemaVersion === 1, `Expected schemaVersion 1, got ${manifest.schemaVersion}`);
assert(Array.isArray(manifest.features) && manifest.features.length > 0, 'features must be a non-empty array');
assert(manifest.exceptions && typeof manifest.exceptions === 'object', 'exceptions must be an object');

// 1. Unique IDs & schema validation
const byId = new Map<string, FeatureEntry>();
const gapKeys = new Set<string>();

for (const feat of manifest.features) {
  assert(typeof feat.id === 'string' && feat.id.length > 0, 'Feature id must be non-empty');
  assert(!byId.has(feat.id), `Duplicate feature id: ${feat.id}`);
  byId.set(feat.id, feat);

  for (const p of PLATFORMS) {
    const entry = feat.platforms?.[p];
    assert(entry && (entry.status === 'supported' || entry.status === 'gap'), `${feat.id}.${p} must have status "supported" or "gap"`);
    const excKey = `${feat.id}.${p}`;
    if (entry.status === 'supported') {
      assert(typeof entry.test === 'string' && entry.test.length > 0, `${excKey} is supported but missing a "test" file path`);
      const absTest = path.join(root, entry.test);
      assert(fs.existsSync(absTest), `${excKey} names a test file that does not exist: ${entry.test}`);
      assert(!(excKey in manifest.exceptions), `${excKey} is supported but still listed in exceptions`);
    } else {
      gapKeys.add(excKey);
      const exc = manifest.exceptions[excKey];
      assert(exc, `${excKey} is marked "gap" but missing from exceptions`);
      assert(exc.kind === 'permanent' || exc.kind === 'debt', `${excKey} exception kind must be "permanent" or "debt"`);
      assert(typeof exc.reason === 'string' && exc.reason.trim().length > 0, `${excKey} exception is missing a non-empty reason`);
      if (exc.kind === 'debt') {
        assert(
          typeof exc.closingStep === 'string' && /^P[1-8]$/.test(exc.closingStep),
          `${excKey} debt exception must name a closingStep (P1-P8), got ${String(exc.closingStep)}`,
        );
      }
    }
  }
}

for (const excKey of Object.keys(manifest.exceptions)) {
  assert(gapKeys.has(excKey), `Stale exception entry "${excKey}" does not correspond to any "gap" in features`);
}
console.log(`   [PASS] Schema & test-file existence verified for ${manifest.features.length} features and ${gapKeys.size} exceptions`);

// 2. Code-enumeration completeness
const elSrc = fs.readFileSync(path.join(root, 'three-live/src/three-live-element.ts'), 'utf8');
const obsMatch = elSrc.match(/static readonly observedAttributes =\s*'([^']+)'\.split\(/);
assert(obsMatch, 'Could not parse ThreeLiveElement.observedAttributes');
const observedAttributes = obsMatch![1].trim().split(/\s+/);
for (const attr of observedAttributes) {
  assert(byId.has(`attr:${attr}`), `Observed attribute "${attr}" is missing from docs/parity.json (expected id "attr:${attr}")`);
}

const buildSrc = fs.readFileSync(path.join(root, 'scripts/build.js'), 'utf8');
const bundles = [...buildSrc.matchAll(/\{name:\s*'([^']+\.min\.js)',\s*budgetKb:/g)].map((m) => m[1]);
assert(bundles.length >= 25, `Expected >=25 bundles in scripts/build.js, found ${bundles.length}`);
for (const bundle of bundles) {
  assert(byId.has(`bundle:${bundle}`), `Bundle "${bundle}" in scripts/build.js is missing from docs/parity.json (expected id "bundle:${bundle}")`);
}

const classStart = elSrc.indexOf('export class ThreeLiveElement');
assert(classStart !== -1, 'Could not locate export class ThreeLiveElement');
const classBody = elSrc.slice(classStart);
const lifecycleMethods = new Set(['constructor', 'connectedCallback', 'disconnectedCallback', 'attributeChangedCallback']);
for (const line of classBody.split('\n')) {
  const m = line.match(/^  (?:public )?(?:async )?([a-z][A-Za-z0-9_]*)\s*\(/);
  if (m && !lifecycleMethods.has(m[1])) {
    assert(byId.has(`method:${m[1]}`), `Public ThreeLiveElement method "${m[1]}" is missing from docs/parity.json (expected id "method:${m[1]}")`);
  }
}

const schemaSrc = fs.readFileSync(path.join(root, 'three-live/src/xr-trait-schema.ts'), 'utf8');
const ifaceMatch = schemaSrc.match(/export interface NormalizedXRTraits \{([\s\S]*?)\n\}/);
assert(ifaceMatch, 'Could not parse NormalizedXRTraits interface');
const traits = [...ifaceMatch![1].matchAll(/^  ([a-zA-Z0-9_]+)\?:/gm)].map((m) => m[1]);
assert(traits.length >= 30, `Expected >=30 canonical traits, found ${traits.length}`);
for (const trait of traits) {
  assert(byId.has(`trait:${trait}`), `Canonical trait "${trait}" is missing from docs/parity.json (expected id "trait:${trait}")`);
}

for (const kit of ['mechanical', 'architecture', 'industrial', 'science', 'interior', 'landscape', 'furniture']) {
  assert(byId.has(`kit:${kit}`), `Domain kit "${kit}" is missing from docs/parity.json (expected id "kit:${kit}")`);
}
console.log(
  `   [PASS] Code enumeration verified (${observedAttributes.length} attrs, ${bundles.length} bundles, ${traits.length} traits, 7 kits, all public methods)`,
);

// 3. Verify docs/parity.md is in sync with docs/parity.json
execFileSync(process.execPath, [path.join(root, 'scripts/sync_parity_doc.mjs'), '--check'], {
  cwd: root,
  stdio: 'pipe',
});
console.log('   [PASS] docs/parity.md is in sync with docs/parity.json');

// 4. Debt ratchet: fail if any new `debt` entry was added relative to base branch
function readBaseManifest(): ParityManifest | null {
  const candidates: string[] = [];
  if (process.env.GITHUB_BASE_REF) {
    candidates.push(`origin/${process.env.GITHUB_BASE_REF}`);
  }
  candidates.push('origin/main', 'main');
  for (const ref of candidates) {
    try {
      const raw = execFileSync('git', ['show', `${ref}:docs/parity.json`], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return JSON.parse(raw) as ParityManifest;
    } catch {
      // Base ref either does not exist or predates docs/parity.json.
    }
  }
  return null;
}

const baseManifest = readBaseManifest();
if (baseManifest) {
  const baseDebt = new Set(
    Object.entries(baseManifest.exceptions || {})
      .filter(([, v]) => v.kind === 'debt')
      .map(([k]) => k),
  );
  const addedDebt = Object.entries(manifest.exceptions)
    .filter(([k, v]) => v.kind === 'debt' && !baseDebt.has(k))
    .map(([k]) => k);
  assert(
    addedDebt.length === 0,
    `New parity debt entries may not be added compared with the base branch: ${addedDebt.join(', ')}. Close the gap on all platforms instead.`,
  );
  console.log(`   [PASS] Debt ratchet verified (${baseDebt.size} base debt entries -> ${Object.values(manifest.exceptions).filter((e) => e.kind === 'debt').length} current)`);
} else {
  console.log('   [PASS] Debt ratchet skipped (docs/parity.json not yet on base branch)');
}

console.log('=== Cross-Platform Parity Manifest Tests Passed ===');
