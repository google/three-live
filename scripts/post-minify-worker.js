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
 */

/**
 * worker_threads worker for the post-esbuild minification pass in
 * `scripts/build.js` (see `schedulePostMinify`). For each job it compacts
 * three-live's inline GLSL and then re-minifies the bundle with terser using
 * safe options only (no `unsafe*`), keeping the license banner as preamble.
 */

const fs = require('fs');
const {parentPort, workerData} = require('worker_threads');
const {applyGlslMinify} = require('./glsl-minify');

let terser = null;
if (workerData.terserPath) terser = require(workerData.terserPath);
const glslPairs = workerData.glslPairs || [];

async function run(job) {
  const original = fs.readFileSync(job.file, 'utf8');
  let code = original;
  let preamble;
  if (job.preamble && code.startsWith(job.preamble)) {
    preamble = job.preamble;
    code = code.slice(preamble.length);
  }
  if (glslPairs.length) code = applyGlslMinify(code, glslPairs).code;
  if (terser && job.terser) {
    const isModule = job.format === 'esm';
    const result = await terser.minify(code, {
      ecma: 2020,
      module: isModule,
      // IIFE/CJS: keep top-level bindings (`var ThreeLiveViewer=`,
      // `function __tl_iife`) intact. ESM: `module` implies toplevel.
      toplevel: isModule,
      compress: {passes: 2},
      mangle: true,
      format: {comments: false, ...(preamble ? {preamble: preamble.trimEnd()} : {})},
    });
    if (typeof result.code !== 'string') {
      throw new Error(`terser returned empty output for ${job.file}`);
    }
    code = result.code;
    if (!code.endsWith('\n')) code += '\n';
  } else if (preamble) {
    code = preamble + code;
  }
  const tmpFile = `${job.file}.tmp.${process.pid}.${job.id || 0}`;
  try {
    fs.writeFileSync(tmpFile, code);
    fs.renameSync(tmpFile, job.file);
  } catch (err) {
    try { fs.unlinkSync(tmpFile); } catch {}
    throw err;
  }
  return {id: job.id, file: job.file, before: original.length, after: code.length};
}

parentPort.on('message', (job) => {
  run(job).then(
      (res) => parentPort.postMessage({ok: true, ...res}),
      (err) => parentPort.postMessage({ok: false, id: job.id, file: job.file, error: String(err && err.stack || err)}));
});
