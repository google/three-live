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
 */

/**
 * @fileoverview Renders `three-live/prefabs` in headless Chrome and checks the
 * pixels: placement, facing, pooling, mirrored nodes, draw calls, background
 * and errors.
 *
 * Usage:
 *   npm run build
 *   node scripts/test-prefabs-e2e.mjs --swiftshader [--screenshot=out.png]
 */

import {spawn} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function findChrome() {
  return [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find((c) => c && fs.existsSync(c));
}

function packGlb(gltf, bin) {
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const u32 = (...v) => Buffer.from(Uint32Array.from(v).buffer);
  return Buffer.concat([
    u32(0x46546c67, 2, 28 + json.length + bin.length, json.length, 0x4e4f534a), json,
    u32(bin.length, 0x004e4942), bin,
  ]);
}

/**
 * A GLB made of axis-aligned boxes. Each box is {min, max, color, mirror}; a
 * mirrored box is stored flipped in x under a node with scale [-1, 1, 1].
 */
function boxGlb(boxes, extra = {}) {
  const corners = [0, 1, 2].map((axis) => [0, 1].map((side) => {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const quad = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([a, b]) => {
      const p = [0, 0, 0];
      p[axis] = side;
      p[u] = a;
      p[v] = b;
      return p;
    });
    return side ? quad : quad.reverse();
  })).flat();
  const floats = [];
  const accessors = [];
  const indices = [];
  for (let f = 0; f < 6; f++) indices.push(...[0, 1, 2, 0, 2, 3].map((i) => f * 4 + i));
  const meshes = boxes.map(({min, max, mirror}, m) => {
    const lo = mirror ? [-max[0], min[1], min[2]] : min;
    const hi = mirror ? [-min[0], max[1], max[2]] : max;
    const positions = corners.flat().map((p) => p.map((t, i) => (t ? hi[i] : lo[i])));
    const normals = corners.flatMap((_, f) =>
      Array(4).fill([0, 1, 2].map((i) => (i === Math.floor(f / 2) ? (f % 2 ? 1 : -1) : 0))));
    for (const [data, bounds] of [[positions, {min: lo, max: hi}], [normals, {}]]) {
      accessors.push({
        bufferView: 0, byteOffset: floats.length * 4, componentType: 5126, count: 24, type: 'VEC3', ...bounds,
      });
      floats.push(...data.flat());
    }
    return {primitives: [{
      attributes: {POSITION: m * 2, NORMAL: m * 2 + 1}, indices: boxes.length * 2, material: m,
    }]};
  });
  accessors.push({bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR'});
  const bin = Buffer.concat([
    Buffer.from(Float32Array.from(floats).buffer), Buffer.from(Uint16Array.from(indices).buffer),
  ]);
  return packGlb({
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: boxes.map((_, i) => i)}],
    nodes: boxes.map(({mirror}, i) => ({mesh: i, ...(mirror ? {scale: [-1, 1, 1]} : {})})),
    meshes,
    materials: boxes.map(({color}) => ({
      pbrMetallicRoughness: {baseColorFactor: [...color, 1], metallicFactor: 0, roughnessFactor: 0.9},
    })),
    accessors,
    bufferViews: [
      {buffer: 0, byteLength: floats.length * 4},
      {buffer: 0, byteOffset: floats.length * 4, byteLength: indices.length * 2},
    ],
    buffers: [{byteLength: bin.length}],
    ...extra,
  }, bin);
}

/** A 1 m wide slope rising from y = 0 at the front to `height` at the back. */
function rampGlb(height) {
  const length = Math.hypot(1, height);
  const positions = [-0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, height, -0.5, -0.5, height, -0.5];
  const normals = Array(4).fill([0, 1 / length, height / length]).flat();
  const bin = Buffer.concat([
    Buffer.from(Float32Array.from([...positions, ...normals]).buffer),
    Buffer.from(Uint16Array.of(0, 1, 2, 0, 2, 3).buffer),
  ]);
  const vec3 = {componentType: 5126, count: 4, type: 'VEC3', bufferView: 0};
  return packGlb({
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: [0]}],
    nodes: [{mesh: 0}],
    meshes: [{primitives: [{attributes: {POSITION: 0, NORMAL: 1}, indices: 2, material: 0}]}],
    materials: [{pbrMetallicRoughness: {baseColorFactor: [0.5, 0.5, 0.5, 1], metallicFactor: 0, roughnessFactor: 0.9}}],
    accessors: [
      {...vec3, min: [-0.5, 0, -0.5], max: [0.5, height, 0.5]},
      {...vec3, byteOffset: 48},
      {bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR'},
    ],
    bufferViews: [{buffer: 0, byteLength: 96}, {buffer: 0, byteOffset: 96, byteLength: 12}],
    buffers: [{byteLength: bin.length}],
  }, bin);
}

const RED = [0.8, 0.05, 0.05];
const GREEN = [0.05, 0.6, 0.05];
const BLUE = [0.05, 0.1, 0.8];
const MODELS = {
  // A 1 m red cube with a blue plate on its front (+Z) side.
  '/hero.glb': boxGlb([
    {min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5], color: RED},
    {min: [-0.3, 0.2, 0.5], max: [0.3, 0.8, 0.55], color: BLUE},
  ]),
  '/mirrored.glb': boxGlb([{min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5], color: GREEN, mirror: true}]),
  '/plain.glb': boxGlb([{min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5], color: GREEN}]),
  '/ramp.glb': rampGlb(1),
  '/steep-ramp.glb': rampGlb(3),
  '/ground.glb': boxGlb([{min: [-10, -0.2, -10], max: [10, 0, 10], color: [0.6, 0.6, 0.6]}]),
  '/external.glb': boxGlb([{min: [0, 0, 0], max: [1, 1, 1], color: RED}], {
    images: [{uri: '/fetched.png'}],
  }),
};

/** Runs in the page. */
async function pageTest() {
  const checks = [];
  const check = (name, ok, detail = '') => checks.push({name, ok: Boolean(ok), detail: String(detail)});
  let shot = '';
  try {
    const glb = async (url) => (await fetch(url)).arrayBuffer();
    const models = await Promise.all([
      '/hero.glb', '/mirrored.glb', '/ground.glb', '/plain.glb', '/ramp.glb', '/steep-ramp.glb',
    ].map(glb));
    const canvas = document.querySelector('canvas');
    const view = new ThreeLivePrefabs.PrefabView(canvas);
    const gl = canvas.getContext('webgl2');
    let drawCalls = 0;
    for (const name of ['drawElements', 'drawElementsInstanced', 'drawArrays', 'drawArraysInstanced']) {
      const original = gl[name].bind(gl);
      gl[name] = (...args) => {
        drawCalls++;
        original(...args);
      };
    }
    const W = 300;
    view.resize(W, W);
    await view.load(models);

    const slot = (id, x, y = 0, z = 0, {yaw = 0, s = 1, gen = 1} = {}) =>
      [id, gen, x, y, z, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2), ...(Array.isArray(s) ? s : [s, s, s])];
    // A long lens, so a pixel maps almost straight to a point on the z = 0 plane. 6 m fill the view.
    const FRONT = [0, 1, 100, 0, 1, 0, 2 * Math.atan(3 / 100) * 180 / Math.PI];
    const draw = (slots, camera = FRONT) => view.draw(Float32Array.from(slots.flat()), camera);
    const pixel = (x, y, size = 6, cy = 1) => {
      const out = new Uint8Array(4);
      gl.readPixels(
          Math.round((x / size + 0.5) * W), Math.round(((y - cy) / size + 0.5) * W), 1, 1,
          gl.RGBA, gl.UNSIGNED_BYTE, out);
      return Array.from(out.subarray(0, 3));
    };
    const SKY = [0x9a, 0xd4, 0xf5];
    const near = (a, b, t = 2) => a.every((v, i) => Math.abs(v - b[i]) <= t);
    const main = (c) => (near(c, SKY) ? 'sky' : ['red', 'green', 'blue'][c.indexOf(Math.max(...c))]);
    const expect = (name, got, want) => check(name, got.join() === want.join(), `got ${got}, want ${want}`);

    draw([]);
    check('default sky color', near(pixel(0, 1), SKY), pixel(0, 1));

    draw([slot(1, -2), slot(0, 0), slot(2, 2)]);
    expect('two prefabs, feet at y = 0, front faces +Z',
        [pixel(-2, 0.5), pixel(-2, 0.1), pixel(-2, -0.1), pixel(-2, 1.1), pixel(0, 0.5), pixel(2, 0.5)].map(main),
        ['blue', 'red', 'sky', 'sky', 'sky', 'green']);

    draw([slot(1, -2, 0, 0, {yaw: Math.PI}), slot(1, 1, 0, 0, {s: 2, gen: 2}), slot(0, 2)]);
    expect('rotation, scale and removal',
        [pixel(-2, 0.5), pixel(1, 1), pixel(1, 1.9), pixel(2.5, 0.5)].map(main), ['red', 'blue', 'red', 'sky']);

    draw([slot(2, -1.5), slot(4, 1.5)]);
    check('a mirrored node looks like a plain one', near(pixel(-1.5, 0.5), pixel(1.5, 0.5)),
        `${pixel(-1.5, 0.5)} vs ${pixel(1.5, 0.5)}`);

    // A 45 degree ramp stretched 3x in height must be lit like a ramp modeled that steep.
    draw([slot(5, -1.5, 0, 0, {s: [1, 3, 1]}), slot(6, 1.5)]);
    check('uneven scale keeps normals correct', near(pixel(-1.5, 1.5), pixel(1.5, 1.5)),
        `${pixel(-1.5, 1.5)} vs ${pixel(1.5, 1.5)}`);
    draw([slot(5, 0)]);
    const flat = pixel(0, 0.5);
    draw([slot(6, 0)]);
    check('the two ramps differ without scale', !near(flat, pixel(0, 1.5), 6), `${flat} vs ${pixel(0, 1.5)}`);

    // 20 x 20 m seen from above: +X is right and -Z is up.
    const TOP = [0, 300, 0, 0, 0, 0, 2 * Math.atan(10 / 300) * 180 / Math.PI];
    draw([slot(1, 5, 0, -5), slot(2, -5, 0, -5)], TOP);
    expect('looking straight down puts -Z at the top',
        [pixel(5, 5, 20, 0), pixel(-5, 5, 20, 0), pixel(5, -5, 20, 0)].map(main), ['red', 'green', 'sky']);

    draw([slot(1, 0)]);
    draw([slot(1, 0)], [NaN, 1, 9, 0, 1, 0, 50]);
    expect('a bad camera keeps the last view', [main(pixel(0, 0.1))], ['red']);

    drawCalls = 0;
    draw([slot(1, 0)]);
    const few = drawCalls;
    drawCalls = 0;
    const crowd = Array.from({length: 1000}, (_, i) => slot(1, (i % 40) * 1.5 - 30, 0, -Math.floor(i / 40) * 1.5));
    draw(crowd);
    check('1000 copies cost the same draw calls as one', drawCalls === few, `${drawCalls} vs ${few}`);
    expect('copies beyond the first buffer are drawn', [main(pixel(1.5, 0.1))], ['red']);

    const failure = await view.load([models[0], await glb('/external.glb')]).then(() => '', String);
    check('external files are rejected with the index', /Prefab 1: .*fetched\.png/.test(failure), failure);
    draw([slot(1, 0)]);
    expect('a failed load keeps the old models', [main(pixel(0, 0.1))], ['red']);

    await view.load([models[1]]);
    draw([slot(1, 0)]);
    expect('a second load replaces the models', [main(pixel(0, 0.5))], ['green']);

    view.setBackground('#203040');
    draw([]);
    check('setBackground', near(pixel(0, 1), [0x20, 0x30, 0x40]), pixel(0, 1));

    // A normal game view: shadows, and snapshot() after the frame was shown.
    await view.load(models);
    view.setBackground(0x9ad4f5);
    const scene = [slot(3, 0), slot(1, -1.5), slot(1, 1.5, 0, 0, {yaw: 0.7}), slot(2, 0, 0, -3, {s: 1.5})];
    view.resize(W, W);
    draw(scene, [0, 5, 9, 0, 0.5, 0, 45]);
    const size = new Uint8Array(W * W * 4);
    gl.readPixels(0, 0, W, W, gl.RGBA, gl.UNSIGNED_BYTE, size);
    let lit = 0;
    let shaded = 0;
    for (let i = 0; i < size.length; i += 4) {
      const [r, g, b] = [size[i], size[i + 1], size[i + 2]];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 14) continue; // Only the grey ground.
      if (g > 205) lit++;
      else if (g > 90) shaded++;
    }
    check('models cast shadows on the ground', lit > 1000 && shaded > 200, `lit ${lit}, shaded ${shaded}`);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    shot = view.snapshot();
    const image = new Image();
    image.src = shot;
    await image.decode();
    const copy = new OffscreenCanvas(W, W).getContext('2d');
    copy.drawImage(image, 0, 0);
    const top = Array.from(copy.getImageData(5, 5, 1, 1).data.subarray(0, 3));
    check('snapshot returns the last frame', image.width === W && near(top, SKY), `${image.width} ${top}`);

    check('no WebGL errors', gl.getError() === 0);
    view.dispose();
    view.dispose();
    let message = '';
    try {
      draw([]);
    } catch (e) {
      message = String(e);
    }
    check('draw after dispose throws', message.includes('disposed'), message);
  } catch (e) {
    check('uncaught error', false, e?.stack ?? e);
  }
  await fetch('/report', {method: 'POST', body: JSON.stringify({checks, shot})});
}

async function main() {
  const chrome = findChrome();
  const bundle = path.join(ROOT_DIR, 'three-live/dist/three-live-prefabs.min.js');
  if (!chrome) throw new Error('No Chrome/Chromium binary found.');
  if (!fs.existsSync(bundle)) throw new Error(`Missing ${bundle}. Run "npm run build" first.`);

  let onReport;
  const reported = new Promise((resolve) => (onReport = resolve));
  let fetchedExternal = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/bundle.js') {
      res.writeHead(200, {'content-type': 'text/javascript'}).end(fs.readFileSync(bundle));
    } else if (MODELS[req.url]) {
      res.end(MODELS[req.url]);
    } else if (req.url === '/report') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        res.end();
        onReport(JSON.parse(body));
      });
    } else if (req.url === '/') {
      res.writeHead(200, {'content-type': 'text/html'}).end(
          `<!doctype html><canvas></canvas><script src="/bundle.js"></script><script>(${pageTest})()</script>`);
    } else {
      if (req.url === '/fetched.png') fetchedExternal = true;
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const args = ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--ignore-gpu-blocklist'];
  if (process.argv.includes('--swiftshader')) {
    args.push('--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader');
  }
  const child = spawn(chrome, [...args, `http://127.0.0.1:${server.address().port}/`], {stdio: 'ignore'});
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const timer = setTimeout(
      () => onReport({checks: [{name: 'finished within 60 s', ok: false, detail: ''}]}), 60000);

  const {checks, shot} = await reported;
  clearTimeout(timer);
  child.kill('SIGKILL');
  await exited;
  server.closeAllConnections();
  server.close();

  checks.push({name: 'external image was never requested', ok: !fetchedExternal, detail: ''});
  for (const {name, ok, detail} of checks) console.log(`  ${ok ? '✅' : '❌'} ${name}${ok ? '' : ` (${detail})`}`);
  const file = process.argv.find((a) => a.startsWith('--screenshot='))?.slice(13);
  if (file && shot) fs.writeFileSync(file, Buffer.from(shot.split(',')[1], 'base64'));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`\nPrefabs E2E: ${checks.length - failed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
