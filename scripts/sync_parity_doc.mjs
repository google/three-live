#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Renders the machine-readable parity manifest (`docs/parity.json`) into
 * `docs/parity.md`.
 *
 * Usage:
 *   node scripts/sync_parity_doc.mjs          # update docs/parity.md
 *   node scripts/sync_parity_doc.mjs --check  # exit 1 if out of sync
 */

import * as fs from 'fs';
import * as path from 'path';
import {fileURLToPath} from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'docs', 'parity.json');
const DOC_PATH = path.join(ROOT_DIR, 'docs', 'parity.md');

export const START_MARKER = '<!-- PARITY:START -->';
export const END_MARKER = '<!-- PARITY:END -->';

const PLATFORMS = ['web', 'ios', 'android'];

export function renderParityMarkdown(manifest) {
  const counts = {
    web: {supported: 0, debt: 0, permanent: 0},
    ios: {supported: 0, debt: 0, permanent: 0},
    android: {supported: 0, debt: 0, permanent: 0},
  };

  for (const feat of manifest.features) {
    for (const p of PLATFORMS) {
      const entry = feat.platforms[p];
      if (entry.status === 'supported') {
        counts[p].supported++;
      } else {
        const exc = manifest.exceptions[`${feat.id}.${p}`];
        if (exc?.kind === 'permanent') counts[p].permanent++;
        else counts[p].debt++;
      }
    }
  }

  const lines = [];
  lines.push('<!--');
  lines.push('Copyright 2026 Google LLC');
  lines.push('SPDX-License-Identifier: Apache-2.0');
  lines.push('-->');
  lines.push('');
  lines.push('# Cross-Platform Parity Matrix');
  lines.push('');
  lines.push(START_MARKER);
  lines.push('<!-- Auto-generated from docs/parity.json by scripts/sync_parity_doc.mjs. Do not edit by hand. -->');
  lines.push('');
  lines.push(
    `Source of truth: [\`docs/parity.json\`](parity.json) (${manifest.features.length} tracked features across attributes, bundles, public element methods, traits, domain kits, and runtime capabilities). Enforced in CI by \`three-live/tests/parity_manifest_test.ts\`.`,
  );
  lines.push('');
  lines.push('| Platform | Supported | Debt Gaps (Phase P) | Permanent Exceptions |');
  lines.push('| :--- | ---: | ---: | ---: |');
  for (const p of PLATFORMS) {
    const label = p === 'ios' ? 'iOS / visionOS' : p === 'android' ? 'Android' : 'Web';
    lines.push(
      `| ${label} | ${counts[p].supported} | ${counts[p].debt} | ${counts[p].permanent} |`,
    );
  }
  lines.push('');

  const debtEntries = Object.entries(manifest.exceptions)
    .filter(([, v]) => v.kind === 'debt')
    .sort((a, b) => (a[1].closingStep || '').localeCompare(b[1].closingStep || '') || a[0].localeCompare(b[0]));

  lines.push('### Active Parity Debt (`kind: "debt"`)');
  lines.push('');
  if (debtEntries.length === 0) {
    lines.push('None — all tracked features have full cross-platform parity.');
  } else {
    lines.push('| Key (`feature.platform`) | Closing Step | Reason |');
    lines.push('| :--- | :---: | :--- |');
    for (const [key, exc] of debtEntries) {
      lines.push(`| \`${key}\` | ${exc.closingStep} | ${exc.reason} |`);
    }
  }
  lines.push('');

  const permEntries = Object.entries(manifest.exceptions)
    .filter(([, v]) => v.kind === 'permanent')
    .sort((a, b) => a[0].localeCompare(b[0]));

  lines.push('### Permanent Platform Exceptions (`kind: "permanent"`)');
  lines.push('');
  if (permEntries.length === 0) {
    lines.push('None.');
  } else {
    lines.push('| Key (`feature.platform`) | Reason |');
    lines.push('| :--- | :--- |');
    for (const [key, exc] of permEntries) {
      lines.push(`| \`${key}\` | ${exc.reason} |`);
    }
  }
  lines.push('');
  lines.push(END_MARKER);
  return lines.join('\n');
}

export function applyParitySection(docText, rendered) {
  const startIdx = docText.indexOf(START_MARKER);
  const endIdx = docText.indexOf(END_MARKER);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    return (
      docText.slice(0, startIdx) +
      rendered +
      docText.slice(endIdx + END_MARKER.length)
    );
  }
  const sep = docText.endsWith('\n') ? '\n' : '\n\n';
  return `${docText}${sep}${rendered}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const checkOnly = process.argv.includes('--check');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const expected = renderParityMarkdown(manifest) + '\n';
  if (checkOnly) {
    const existing = fs.existsSync(DOC_PATH) ? fs.readFileSync(DOC_PATH, 'utf8') : '';
    if (existing !== expected) {
      console.error(
        'docs/parity.md is out of sync with docs/parity.json. Run: node scripts/sync_parity_doc.mjs',
      );
      process.exit(1);
    }
    console.log('docs/parity.md is in sync with docs/parity.json.');
  } else {
    fs.writeFileSync(DOC_PATH, expected, 'utf8');
    console.log('Updated docs/parity.md from docs/parity.json.');
  }
}
