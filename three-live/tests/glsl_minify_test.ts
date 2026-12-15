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

import * as fs from 'fs';
import {createRequire} from 'module';
import * as path from 'path';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
    console.log(`   ✅ [PASS] ${msg}`);
  } else {
    failed++;
    console.error(`   ❌ [FAIL] ${msg}`);
  }
}

function findRepoRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'scripts', 'glsl-minify.js'))
    ) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  throw new Error('Could not find repo root containing scripts/glsl-minify.js');
}

function run(): void {
  console.log('=== Testing scripts/glsl-minify.js ===');
  const root = findRepoRoot();
  const req = createRequire(path.join(root, 'package.json'));
  const {minifyGlsl, applyGlslMinify} = req(path.join(root, 'scripts', 'glsl-minify.js')) as {
    minifyGlsl: (src: string) => string;
    applyGlslMinify: (code: string, pairs: Array<[string, string]>) => {code: string; saved: number};
  };

  // 1. `/*` inside a `//` line comment must not swallow live code.
  const commentMixed = [
    '// note /* not a block comment',
    'void main() {',
    '  /* real block comment */',
    '  gl_FragColor = vec4(1.0);',
    '}',
  ].join('\n');
  const minCommentMixed = minifyGlsl(commentMixed);
  assert(
    minCommentMixed.includes('void main(){') && minCommentMixed.includes('gl_FragColor=vec4(1.0);'),
    `/* inside // preserves live shader code (got: ${JSON.stringify(minCommentMixed)})`,
  );

  // 2. `#define` backslash continuations stay on separate lines from code after them.
  const defineCont = [
    '#define FOO(x) \\',
    '  ((x) + 1.0)',
    'void main() {',
    '  gl_FragColor = vec4(FOO(0.5));',
    '}',
  ].join('\n');
  const minDefine = minifyGlsl(defineCont);
  assert(
    minDefine === '#define FOO(x) \\\n((x) + 1.0)\nvoid main(){gl_FragColor=vec4(FOO(0.5));}',
    `#define backslash continuation preserves macro boundary (got: ${JSON.stringify(minDefine)})`,
  );

  // 3. Adjacent operators (`a - -b`, `x++ + y`) keep separating spaces.
  const ops = 'void main() { float a = 1.0 - -b; float c = x++ + y; gl_FragColor = vec4(a + c); }';
  const minOps = minifyGlsl(ops);
  assert(
    minOps.includes('1.0- -b') && minOps.includes('x++ +y'),
    `adjacent operator spacing preserved (got: ${JSON.stringify(minOps)})`,
  );

  // 4. Preprocessor `#include <...>` directives remain line-anchored.
  const inc = [
    'uniform float uA;',
    '#include <common>',
    'void main() { gl_Position = vec4(uA); }',
  ].join('\n');
  const minInc = minifyGlsl(inc);
  assert(
    minInc === 'uniform float uA;\n#include <common>\nvoid main(){gl_Position=vec4(uA);}',
    `#include stays line-anchored (got: ${JSON.stringify(minInc)})`,
  );

  // 5. Never synthesize `${` JS template interpolations from `$ {`.
  const dollarBrace = 'void main() { $ { x } }';
  const minDollar = minifyGlsl(dollarBrace);
  assert(
    !minDollar.includes('${'),
    `does not synthesize \${ interpolation (got: ${JSON.stringify(minDollar)})`,
  );

  // 6. applyGlslMinify replaces exact backtick matches only.
  const raw = 'void main() { gl_FragColor = vec4(1.0); }';
  const min = minifyGlsl(raw);
  const applied = applyGlslMinify('const s=`' + raw + '`;', [[raw, min]]);
  assert(
    applied.code === 'const s=`' + min + '`;' && applied.saved === raw.length - min.length,
    'applyGlslMinify compacts exact backtick-delimited template',
  );

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run();
