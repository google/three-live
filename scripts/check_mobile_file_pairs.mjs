#!/usr/bin/env node
/**
 * @license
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
 * @fileoverview Flags features written twice for mobile, once in Kotlin and once in Swift.
 *
 * Logic that doesn't depend on the platform belongs in Rust, where Android and iOS share it. This
 * fails when a Kotlin file and a Swift file have the same name (ignoring an `XR` or `ThreeLive`
 * prefix) and the name is not in `mobile_file_pairs.json`. See "Where code goes" in AGENTS.md.
 *
 *   node scripts/check_mobile_file_pairs.mjs           Check.
 *   node scripts/check_mobile_file_pairs.mjs --update  Drop names that no longer have two files.
 */

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIST = path.join(ROOT, 'scripts/mobile_file_pairs.json');

/** File name without its folder, extension, and usual prefixes. */
export function pairName(file) {
  const base = path.basename(file).replace(/\.(kt|swift)$/, '');
  return base.replace(/^(ThreeLive|XRLive|XR)(?=[A-Z])/, '');
}

/** Names that have both a Kotlin and a Swift file, with the files. */
export function findPairs(files) {
  const byName = new Map();
  for (const file of files) {
    const kind = path.extname(file).slice(1);
    const name = pairName(file);
    const entry = byName.get(name) ?? {kt: [], swift: []};
    entry[kind].push(file);
    byName.set(name, entry);
  }
  return new Map(
    [...byName]
      .filter(([, e]) => e.kt.length > 0 && e.swift.length > 0)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

function sourceFiles() {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'mobile'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return out
    .split('\n')
    .filter((f) => /\.(kt|swift)$/.test(f))
    .filter((f) => /\/src\/main\/|^mobile\/ios\/Sources\//.test(f))
    .filter((f) => fs.existsSync(path.join(ROOT, f)));
}

function main() {
  const list = JSON.parse(fs.readFileSync(LIST, 'utf8'));
  const pairs = findPairs(sourceFiles());
  const known = new Set([...list.existing, ...Object.keys(list.wrappers)]);
  const added = [...pairs].filter(([name]) => !known.has(name));
  const gone = [...known].filter((name) => !pairs.has(name));

  if (process.argv.includes('--update')) {
    list.existing = list.existing.filter((n) => pairs.has(n));
    for (const n of gone) delete list.wrappers[n];
    fs.writeFileSync(LIST, JSON.stringify(list, null, 2) + '\n');
    console.log(`Removed ${gone.length} names from ${path.relative(ROOT, LIST)}.`);
  } else if (gone.length > 0) {
    console.error(
      `These names no longer have both a Kotlin and a Swift file: ${gone.join(', ')}.\n` +
        'Run `node scripts/check_mobile_file_pairs.mjs --update` and commit the result.\n',
    );
    process.exitCode = 1;
  }
  for (const [name, {kt, swift}] of added) {
    console.error(`${name} is written in both Kotlin and Swift:\n  ${[...kt, ...swift].join('\n  ')}`);
  }
  if (added.length > 0) {
    console.error(
      '\nPut logic that does not depend on the platform in Rust (compiler/src), and call it from ' +
        'both.\nIf these files only wrap Rust or a platform API, add the name and a reason to ' +
        '"wrappers" in scripts/mobile_file_pairs.json.',
    );
    process.exitCode = 1;
  } else if (process.exitCode !== 1) {
    console.log(`No new Kotlin and Swift pairs (${pairs.size} known).`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
