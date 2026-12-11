// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

console.log('=== Testing Path Tracer Live E2E Smoke Harness ===');

const scriptPath = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  'scripts',
  'test-pathtracer-e2e.mjs',
);
assert(fs.existsSync(scriptPath), 'scripts/test-pathtracer-e2e.mjs exists');

const dryRunOut = execFileSync(
  process.execPath,
  [scriptPath, '--dry-run', '--samples', '8'],
  {encoding: 'utf8'},
);
assert(
  dryRunOut.includes('Dry-run OK'),
  `dry-run prints confirmation (got: ${dryRunOut.trim()})`,
);

const src = fs.readFileSync(scriptPath, 'utf8');
assert(
  src.includes('three-live-pathtracer.min.js') &&
    src.includes('three-live-kit-architecture.min.js'),
  'harness loads three-live-pathtracer.min.js and three-live-kit-architecture.min.js',
);
assert(
  src.includes('three-pathtrace-progress') && src.includes('renderPhoto'),
  'harness asserts three-pathtrace-progress convergence and renderPhoto() PNG output',
);

console.log(`Path Tracer E2E harness tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
