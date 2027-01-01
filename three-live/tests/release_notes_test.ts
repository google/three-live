/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as fs from 'fs';
import * as path from 'path';

import {extractReleaseNotes} from '../../scripts/extract_release_notes';

function findChangelogPath(): string {
  const roots = [path.dirname(process.argv[1] || ''), __dirname, process.cwd()];
  for (const start of roots) {
    let dir = start;
    for (let depth = 0; depth < 5; depth++) {
      const candidate = path.join(dir, 'CHANGELOG.md');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error('Could not locate CHANGELOG.md');
}

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

console.log('=== Starting Release Notes Extractor & CHANGELOG Tests ===');

const changelogText = fs.readFileSync(findChangelogPath(), 'utf8');

// 1. Exact v1.4.0 extraction returns only [1.4.0], excluding license header and adjacent versions.
{
  const notes140 = extractReleaseNotes(changelogText, 'v1.4.0');
  assert(
    notes140.startsWith('## [1.4.0] - 2026-11-09 (Beta)\n'),
    'Expected [1.4.0] heading at start of v1.4.0 notes',
  );
  assert(
    notes140.includes('Loop-Free Node Materials'),
    'Expected Loop-Free Node Materials in v1.4.0 notes',
  );
  assert(
    notes140.includes('Multi-Light Depth Shadow Maps'),
    'Expected Multi-Light Depth Shadow Maps in v1.4.0 notes',
  );
  assert(
    !notes140.includes('Copyright 2026 Google LLC'),
    'Release notes must not include HTML license comment',
  );
  assert(
    !notes140.includes('## [1.3.2]'),
    'v1.4.0 notes must not leak older [1.3.2] section',
  );
  assert(
    !notes140.includes('## [1.5.0]'),
    'v1.4.0 notes must not leak newer [1.5.0] section',
  );
  assert(
    !notes140.includes('Single-JS-Engine Host Integration'),
    'v1.4.0 notes must not include post-1.4.0 entries',
  );
  console.log('   [PASS] v1.4.0 extracts isolated 1.4.0 section');
}

// 2. Exact v1.5.0 extraction covers 1.5.0 additions without leaking [1.4.0].
{
  const notes150 = extractReleaseNotes(changelogText, 'v1.5.0');
  assert(
    notes150.startsWith('## [1.5.0] - 2026-11-20 (Beta)\n'),
    'Expected [1.5.0] heading at start of v1.5.0 notes',
  );
  for (const expected of [
    'Secure-by-default capability-based security',
    'Single-JS-Engine Host Integration',
    'Five A-la-Carte Parametric Domain Kits',
    'SweepGeometry',
    'LoftGeometry',
    'PatternInstancer',
    'section-plane',
    'COLOR_0',
    'BufferGeometry.groups',
    'three-live/edits',
    'tvOS 26 RealityKit',
    'TL601',
    'XRLiveRealityKitSession',
  ]) {
    assert(
      notes150.includes(expected),
      `Expected "${expected}" in [1.5.0] section`,
    );
  }
  assert(
    !notes150.includes('## [1.4.0]'),
    '[1.5.0] extraction must stop before ## [1.4.0]',
  );
  console.log('   [PASS] v1.5.0 extracts isolated 1.5.0 section cleanly');
}

// 3. Exact v2.0.0 extraction covers 2.0.0 entries without leaking [1.5.1] or [1.5.0].
{
  const notes200 = extractReleaseNotes(changelogText, 'v2.0.0');
  assert(
    notes200.startsWith('## [2.0.0] - 2026-12-18\n'),
    'Expected [2.0.0] heading at start of v2.0.0 notes',
  );
  for (const expected of [
    'xr-live',
    'three-live/kits/electronics',
    'Binary GLB texture storage',
    'append',
    'texture.channel',
    'Voronoi bark',
  ]) {
    assert(
      notes200.includes(expected),
      `Expected "${expected}" in [2.0.0] section`,
    );
  }
  assert(
    !notes200.includes('## [1.5.1]') && !notes200.includes('## [1.5.0]'),
    '[2.0.0] extraction must stop before ## [1.5.1]',
  );
  console.log('   [PASS] v2.0.0 extracts isolated 2.0.0 section cleanly');
}

// 4. Exact v2.0.1 extraction covers 2.0.1 entries without leaking [2.0.0].
{
  const notes201 = extractReleaseNotes(changelogText, 'v2.0.1');
  assert(
    notes201.startsWith('## [2.0.1] - 2026-12-20\n'),
    'Expected [2.0.1] heading at start of v2.0.1 notes',
  );
  for (const expected of [
    'selected-meshes',
    'selectedNodeIndices',
    'Three-Live Studio',
    'moonlight',
    'dielecEnv',
  ]) {
    assert(
      notes201.includes(expected),
      `Expected "${expected}" in [2.0.1] section`,
    );
  }
  assert(
    !notes201.includes('## [2.0.0]'),
    '[2.0.1] extraction must stop before ## [2.0.0]',
  );
  console.log('   [PASS] v2.0.1 extracts isolated 2.0.1 section cleanly');
}

// 5. Exact v2.1.0 extraction covers 2.1.0 entries without leaking [2.0.1].
{
  const notes210 = extractReleaseNotes(changelogText, 'v2.1.0');
  assert(
    notes210.startsWith('## [2.1.0] - 2026-12-28\n'),
    'Expected [2.1.0] heading at start of v2.1.0 notes',
  );
  for (const expected of [
    'goToBookmark',
    'screen-space-contact-shadows',
    'reflectionProbes',
    'lightMapElectric',
    'lightMapMoods',
    'studio.json',
    'timeOfDayEvent',
  ]) {
    assert(
      notes210.includes(expected),
      `Expected "${expected}" in [2.1.0] section`,
    );
  }
  assert(
    !notes210.includes('## [2.0.1]'),
    '[2.1.0] extraction must stop before ## [2.0.1]',
  );
  console.log('   [PASS] v2.1.0 extracts isolated 2.1.0 section cleanly');
}

// 6. Exact v2.2.0 extraction covers 2.2.0 entries without leaking [2.1.0].
{
  const notes220 = extractReleaseNotes(changelogText, 'v2.2.0');
  assert(
    notes220.startsWith('## [2.2.0] - 2026-12-30\n'),
    'Expected [2.2.0] heading at start of v2.2.0 notes',
  );
  for (const expected of ['XRArPlacementController', ':arcore', 'pointerEvents']) {
    assert(notes220.includes(expected), `Expected "${expected}" in [2.2.0] section`);
  }
  assert(
    !notes220.includes('## [2.1.0]'),
    '[2.2.0] extraction must stop before ## [2.1.0]',
  );
  console.log('   [PASS] v2.2.0 extracts isolated 2.2.0 section cleanly');
}

// 7. Exact v2.3.0 extraction covers 2.3.0 entries without leaking [2.2.2].
{
  const notes230 = extractReleaseNotes(changelogText, 'v2.3.0');
  assert(
    notes230.startsWith('## [2.3.0] - 2027-01-01\n'),
    'Expected [2.3.0] heading at start of v2.3.0 notes',
  );
  for (const expected of [
    'three-live/robotics',
    'ThreeLiveSceneCoreGrab',
    'XRSimWorld.useRustCore',
    'PrefabView',
    'dist/types/',
  ]) {
    assert(notes230.includes(expected), `Expected "${expected}" in [2.3.0] section`);
  }
  assert(
    !notes230.includes('## [2.2.2]'),
    '[2.3.0] extraction must stop before ## [2.2.2]',
  );
  console.log('   [PASS] v2.3.0 extracts isolated 2.3.0 section cleanly');
}

// 8. Exact v2.3.1 extraction covers 2.3.1 entries without leaking [2.3.0].
{
  const notes231 = extractReleaseNotes(changelogText, 'v2.3.1');
  assert(
    notes231.startsWith('## [2.3.1] - 2027-01-01\n'),
    'Expected [2.3.1] heading at start of v2.3.1 notes',
  );
  for (const expected of [
    'three-live-simulation',
    'ThreeLiveSimulation',
    'XRSpatialPanel',
    'ThreeLiveSceneCorePanel',
    'three-live-robotics',
  ]) {
    assert(notes231.includes(expected), `Expected "${expected}" in [2.3.1] section`);
  }
  assert(
    !notes231.includes('## [2.3.0]'),
    '[2.3.1] extraction must stop before ## [2.3.0]',
  );
  console.log('   [PASS] v2.3.1 extracts isolated 2.3.1 section cleanly');
}

// 7. Unstamped tag falls back to [Unreleased] with rewritten version heading.
{
  const syntheticChangelog = [
    '## [Unreleased]',
    '',
    '### Added',
    '- Next feature in flight',
    '',
    '---',
    '',
    '## [1.5.0] - 2026-11-20 (Beta)',
    '- Shipped',
    '',
  ].join('\n');
  const fallback = extractReleaseNotes(syntheticChangelog, 'v9.9.9-beta.1');
  assert(
    fallback.startsWith('## [9.9.9-beta.1]\n'),
    'Expected [Unreleased] fallback to stamp target version heading',
  );
  assert(
    fallback.includes('Next feature in flight'),
    'Expected [Unreleased] body in fallback notes',
  );
  assert(
    !fallback.includes('## [1.5.0]'),
    'Fallback must not leak previous release section',
  );
  console.log('   [PASS] Unstamped release tag falls back to [Unreleased]');
}

// 6. Rejects malformed tags and empty sections.
{
  let threwBadTag = false;
  try {
    extractReleaseNotes(changelogText, 'refs/heads/main');
  } catch {
    threwBadTag = true;
  }
  assert(threwBadTag, 'Expected malformed tag to throw');

  let threwEmpty = false;
  try {
    extractReleaseNotes(
      '## [Unreleased]\n\n---\n\n## [1.0.0]\n- Initial\n',
      'v2.0.0',
    );
  } catch {
    threwEmpty = true;
  }
  assert(threwEmpty, 'Expected empty [Unreleased] fallback to throw');
  console.log('   [PASS] Malformed tags and empty sections fail closed');
}

console.log('=== All Release Notes Tests Passed ===');
