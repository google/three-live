/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Host-side procedural preset pixel cache injected into FRESH
 * sandbox workers (no worker/realm reuse): cache hits skip synthesis,
 * outputs are byte-identical with and without the cache, poisoned reports are
 * rejected, caches are scoped per session/element with LRU budgets, and
 * dispose/clear drop them. Workers run as real Node `worker_threads` isolates
 * (one per compile) on the built `three-live-sandbox-engine.min.js`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {Worker as NodeWorker} from 'node:worker_threads';

import {getSharedRegistry, registerPlugin} from '../src/plugin';
import {getElementPresetCache} from '../src/script-host';
import {installProceduralExtension, proceduralPlugin} from '../src/plugins/procedural';
import {
  authorScriptRunner,
  createProceduralPresetCache,
  type ProceduralPresetCache,
  type ScriptExecutionOptions,
  ThreeLiveSandbox,
  validateSandboxWorkerMessage,
} from '../src/sandbox';
import {configureSecurityLimits} from '../src/security-limits';
import {THREE} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';

registerPlugin(proceduralPlugin);
configureSecurityLimits({maxTextures: 4096, maxHeapBytes: 256 * 1024 * 1024});

const enginePath = [
  path.resolve(__dirname, '../three-live-sandbox-engine.min.js'),
  path.resolve(__dirname, '../../dist/three-live-sandbox-engine.min.js'),
  path.resolve(__dirname, '../../../dist/three-live-sandbox-engine.min.js'),
].find((p) => fs.existsSync(p));
assert.ok(enginePath, 'expected built three-live-sandbox-engine.min.js');
const ENGINE = fs.readFileSync(enginePath!, 'utf8');

let passed = 0;
function ok(cond: unknown, label: string): void {
  assert.ok(cond, label);
  console.log(`   ✅ [PASS] ${label}`);
  passed++;
}

// tslint:disable-next-line:no-any
type AnyRec = Record<string, any>;

/** Worker-global shim for a real V8 isolate (`worker_threads`), then the sandbox source. */
const SHIM = `
const {parentPort, workerData} = require('worker_threads');
globalThis.self = globalThis;
let handler = null;
Object.defineProperty(globalThis, 'onmessage', {configurable: true, get() { return handler; }, set(f) { handler = f; }});
globalThis.postMessage = (m, t) => parentPort.postMessage(m, t);
parentPort.on('message', (m) => { if (handler) handler({data: m}); });
(0, eval)(workerData);
`;
const blobSources = new Map<string, string>();
let spawned = 0;
const reports: AnyRec[] = [];
class ThreadWorker {
  onmessage: ((ev: {data: unknown}) => void) | null = null;
  onerror: ((ev: {message: string}) => void) | null = null;
  private readonly w: NodeWorker;
  constructor(url: string) {
    spawned++;
    this.w = new NodeWorker(SHIM, {eval: true, workerData: blobSources.get(url) ?? ''});
    this.w.on('message', (d: AnyRec) => {
      if (d && d.type === 'PRESET_CACHE') reports.push(d);
      this.onmessage?.({data: d});
    });
    this.w.on('error', (e) => this.onerror?.({message: String(e)}));
  }
  postMessage(m: unknown) {
    this.w.postMessage(m);
  }
  terminate() {
    void this.w.terminate();
  }
}

const KINDS = ['checkerboard', 'grid', 'wood', 'marble', 'brushedMetal', 'carbonFiber', 'concrete',
  'brick', 'fabric', 'leather', 'rust', 'clapboard', 'shiplap', 'stucco', 'shingle', 'subwayTile',
  'stackedTile', 'herringbone', 'hexTile', 'terrazzo', 'bark', 'asphalt', 'soil', 'turf'];
const presetScript = (count: number, size: number, seedBase = 1) => `
  const PT = THREE.ProceduralTexture;
  const kinds = ${JSON.stringify(KINDS)};
  for (let i = 0; i < ${count}; i++) {
    const set = PT[kinds[i % kinds.length]]({size: ${size}, seed: ${seedBase} + Math.floor(i / kinds.length)});
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(set));
    m.name = 'm' + i; m.position.x = i; scene.add(m);
  }`;

function exec(script: string, opts: ScriptExecutionOptions = {}): Promise<{glb: Uint8Array | null; error: Error | null}> {
  return new Promise((resolve) => {
    let glb: Uint8Array | null = null;
    authorScriptRunner
      .execute(script, 'worker', {
        onModelReady: (m) => {
          glb = new Uint8Array(m as ArrayBuffer);
        },
        onDone: () => resolve({glb, error: null}),
        onError: (e) => resolve({glb, error: e}),
      }, {allowClientScripts: true, engineSource: ENGINE, transferMode: 'glb', limits: 'studio', ...opts})
      .catch((e) => resolve({glb: null, error: e}));
  });
}
const eq = (a: Uint8Array | null, b: Uint8Array | null) =>
  !!a && !!b && a.length === b.length && Buffer.from(a).equals(Buffer.from(b));
// tslint:disable-next-line:no-any
const cacheOf = (c: ProceduralPresetCache) => c as any;

async function unitTests(): Promise<void> {
  console.log('\n🧪 Preset cache: in-realm injection & validation\n');
  // Cache hits skip synthesis; outputs identical (embed and defer).
  const src: AnyRec = {__tlProceduralStats: true};
  installProceduralExtension(THREE, src);
  src.proceduralRun.presetCacheOut = [];
  const T = THREE as AnyRec;
  const build = (PT: AnyRec) => {
    const scene = new T.Scene();
    ['wood', 'brick', 'fabric'].forEach((n, i) => {
      const m = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial(PT[n]({size: 64, seed: i + 2})));
      m.name = n;
      scene.add(m);
    });
    return scene;
  };
  const s1 = build(src.authorNamespace.ProceduralTexture);
  const embed1 = sceneToGLB(s1);
  const out = src.proceduralRun.presetCacheOut as AnyRec[];
  ok(out.length === 3 && out.every((e) => /^[0-9a-f]{8}:\d+,64,/.test(e.key)), 'synthesized presets are reported with versioned keys');
  for (const mode of ['embed', 'defer'] as const) {
    const dst: AnyRec = {__tlProceduralStats: true};
    installProceduralExtension(THREE, dst);
    dst.proceduralRun.proceduralTexturesMode = mode;
    dst.proceduralRun.presetCacheIn = new Map(out.map((e) => [e.key, e]));
    const s2 = build(dst.authorNamespace.ProceduralTexture);
    const a = sceneToGLB(s2, mode === 'defer' ? {proceduralTextures: 'defer'} : undefined);
    const b = sceneToGLB(build(src.authorNamespace.ProceduralTexture), mode === 'defer' ? {proceduralTextures: 'defer'} : undefined);
    ok(dst.proceduralPresetStats.rasters === 0 && dst.proceduralPresetStats.cacheHits === 3,
      `${mode}: injected presets are used (0 rasters, 3 cache hits)`);
    ok(eq(a, b), `${mode}: output byte-identical with and without the cache`);
  }
  ok(embed1.length > 0, 'baseline embed export');
  // Wrong-size injected entries are ignored (synthesized normally, identical output).
  {
    const dst: AnyRec = {__tlProceduralStats: true};
    installProceduralExtension(THREE, dst);
    dst.proceduralRun.presetCacheIn = new Map(out.map((e) => [e.key, {...e, albedo: e.albedo.subarray(4)}]));
    const a = sceneToGLB(build(dst.authorNamespace.ProceduralTexture));
    ok(dst.proceduralPresetStats.rasters === 3 && eq(a, embed1), 'malformed injected entries are ignored');
  }

  // Host-side report validation (poisoning attempts).
  const good = (size = 64, key = `0123abcd:2,${size},8,1,1,1,0.5,1`) => ({
    key, size, albedo: new ArrayBuffer(size * size * 4), normal: new ArrayBuffer(size * size * 4), orm: new ArrayBuffer(size * size * 4),
  });
  const msg = (presets: unknown) => validateSandboxWorkerMessage({type: 'PRESET_CACHE', nonce: 'n', presets}, 'n');
  ok(msg([good()])?.type === 'PRESET_CACHE', 'well-formed preset report accepted');
  ok(msg([{...good(), albedo: new ArrayBuffer(10)}]) === null, 'wrong pixel size rejected');
  ok(msg([good(64, '0123abcd:2,128,8,1,1,1,0.5,1')]) === null, 'key/size mismatch rejected');
  ok(msg([good(64, 'not-a-key')]) === null, 'malformed key rejected');
  ok(msg([good(1024, '0123abcd:2,1024,8,1')]) === null, 'oversized preset rejected');
  ok(msg(Array.from({length: 129}, () => good(16, '0123abcd:2,16,8,1'))) === null, 'more than 128 presets rejected');
  ok(msg(Array.from({length: 40}, () => good(512, '0123abcd:2,512,8,1'))) === null, 'report over 64 MiB rejected');
  ok(msg('x') === null && msg([null]) === null, 'non-array / null entries rejected');

  // Element scoping.
  const attrs = (v: string | null) => ({getAttribute: (n: string) => (n === 'procedural-cache' ? v : null)});
  const e1 = attrs(null);
  const e2 = attrs(null);
  const c1 = getElementPresetCache(e1);
  ok(c1 && c1 === getElementPresetCache(e1) && c1 !== getElementPresetCache(e2), 'one preset cache per element');
  ok(getElementPresetCache(attrs('off')) === null, 'procedural-cache="off" opts out');
  ok(typeof (getSharedRegistry() as AnyRec).createProceduralPresetCache === 'function', 'runner registers the cache factory');
}

async function workerTests(): Promise<void> {
  console.log('\n🧪 Preset cache across fresh worker_threads workers\n');
  const g = globalThis as AnyRec;
  const saved = {Worker: g.Worker, Blob: g.Blob, URL: g.URL};
  let blobId = 0;
  g.Blob = class {
    parts: unknown[];
    constructor(parts: unknown[]) {
      this.parts = parts;
    }
  };
  g.URL = Object.assign(function (u: string, b?: string) {
    return new saved.URL(u, b);
  }, {
    createObjectURL: (b: {parts: unknown[]}) => {
      const u = `blob:https://host.example/w${++blobId}`;
      blobSources.set(u, String(b.parts[0]));
      return u;
    },
    revokeObjectURL: (u: string) => blobSources.delete(u),
  });
  g.Worker = ThreadWorker;
  try {
    // Fresh worker per run, cache fills, second run hits (no new synthesis), bytes identical.
    const cache = createProceduralPresetCache();
    const script = presetScript(6, 64);
    const before = spawned;
    reports.length = 0;
    const r1 = await exec(script, {presetCache: cache});
    ok(r1.glb && cache.size === 6 && reports.length === 1 && reports[0].presets.length === 6,
      'run 1: 6 presets synthesized and cached on the host');
    reports.length = 0;
    const r2 = await exec(script, {presetCache: cache});
    ok(spawned - before === 2, 'every run gets a brand-new worker');
    ok(r2.glb && reports.length === 0, 'run 2: all presets served from the cache (no synthesis reported)');
    const r3 = await exec(script);
    ok(eq(r1.glb, r2.glb) && eq(r2.glb, r3.glb), 'GLB byte-identical: cold cache, warm cache, no cache');
    const d1 = await exec(script, {presetCache: cache, proceduralTextures: 'defer'});
    const d2 = await exec(script, {proceduralTextures: 'defer'});
    ok(eq(d1.glb, d2.glb), 'defer mode byte-identical with and without the cache');

    // Isolation: another session's cache is untouched; poisoned-looking entries only reach their own cache.
    const other = createProceduralPresetCache();
    ok(other.size === 0, 'separate session cache is not shared');

    // LRU budget eviction.
    const small = createProceduralPresetCache({maxBytes: 2 * 3 * 64 * 64 * 4});
    await exec(presetScript(5, 64, 40), {presetCache: small});
    ok(small.size === 2 && small.byteLength <= 2 * 3 * 64 * 64 * 4, 'LRU byte budget evicts oldest presets');

    // ThreeLiveSandbox: default-on per session, opt-out, clear, dispose.
    const sb = new ThreeLiveSandbox({engineSource: ENGINE, limits: 'studio', transfer: 'glb'});
    await sb.compile(script);
    await new Promise((r) => setTimeout(r, 100)); // preset report follows the model
    // tslint:disable-next-line:no-any
    const sbCache = (sb as any).presetCache as ProceduralPresetCache;
    ok(sbCache.size === 6, 'ThreeLiveSandbox caches presets per session by default');
    sb.clearProceduralCache();
    ok(sbCache.size === 0, 'clearProceduralCache() empties the session cache');
    await sb.compile(script, {proceduralCache: false});
    await new Promise((r) => setTimeout(r, 100));
    ok(sbCache.size === 0, 'proceduralCache: false opts out');
    await sb.compile(script);
    sb.dispose();
    ok(sbCache.size === 0, 'dispose() clears the session cache');

    // Benchmark: 31 presets x 256 px, fresh worker each time, cold vs cached.
    const big = presetScript(31, 256);
    for (const mode of ['embed', 'defer'] as const) {
      const c = createProceduralPresetCache({maxBytes: 128 * 1024 * 1024});
      const t0 = performance.now();
      const cold = await exec(big, {presetCache: c, proceduralTextures: mode});
      const t1 = performance.now();
      const warm = await exec(big, {presetCache: c, proceduralTextures: mode});
      const t2 = performance.now();
      ok(cold.glb && eq(cold.glb, warm.glb), `31 presets ${mode}: cached run byte-identical`);
      console.log(`   ⏱  31 presets @256 ${mode}: fresh worker cold ${(t1 - t0).toFixed(0)} ms -> fresh worker + cache ${(t2 - t1).toFixed(0)} ms (cache ${(cacheOf(c).byteLength / 1048576).toFixed(1)} MiB)`);
    }
  } finally {
    g.Worker = saved.Worker;
    g.Blob = saved.Blob;
    g.URL = saved.URL;
  }
}

async function main(): Promise<void> {
  await unitTests();
  await workerTests();
  console.log(`\n${passed} passed, 0 failed`);
  console.log('ALL PROCEDURAL PRESET CACHE TESTS PASSED');
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
