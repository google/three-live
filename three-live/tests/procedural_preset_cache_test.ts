/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Host-side procedural preset pixel cache injected into FRESH
 * sandbox workers (no worker/realm reuse) with the trusted-fill security
 * design: untrusted workers report only recipe keys (never raw pixel buffers),
 * a fresh trusted `PRESET_FILL` worker (no user script, no user kits) fills
 * missing canonical keys off the critical path, injected entries live in
 * closure-private state (never on `__THREE_LIVE_REGISTRY__`), native hooks are
 * gated off in browser builds, LRU recency tracks hits, caches are bounded and
 * isolated per session/element, iframe mode relays safely, and outputs are
 * byte-identical with and without the cache.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import vm from 'node:vm';
import {Worker as NodeWorker} from 'node:worker_threads';

import {ensureCapabilityChecker} from '../src/capabilities';
import {getSharedRegistry, registerPlugin, registerWorkerExtensionInstaller} from '../src/plugin';
import {dryRunCompile} from '../src/plugins/ai';
import {installProceduralExtension, proceduralPlugin} from '../src/plugins/procedural';
import {
  authorScriptRunner,
  buildSandboxWorkerSource,
  createProceduralPresetCache,
  type ProceduralPresetCache,
  type ScriptExecutionOptions,
  ThreeLiveSandbox,
  validateSandboxWorkerMessage,
} from '../src/sandbox';
import {getElementPresetCache, installScriptHost} from '../src/script-host';
import {configureSecurityLimits} from '../src/security-limits';
import {THREE} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';

registerPlugin(proceduralPlugin);
installScriptHost();
ensureCapabilityChecker();
configureSecurityLimits({maxTextures: 4096, maxHeapBytes: 256 * 1024 * 1024});

function findDist(name: string): string {
  const found = [
    path.resolve(__dirname, '..', name),
    path.resolve(__dirname, '../../dist', name),
    path.resolve(__dirname, '../../../dist', name),
  ].find((p) => fs.existsSync(p));
  assert.ok(found, `expected built ${name}`);
  return found!;
}

const ENGINE = fs.readFileSync(findDist('three-live-sandbox-engine.min.js'), 'utf8');
const SANDBOX_HTML = fs.readFileSync(
  [
    path.resolve(__dirname, '../three-live-sandbox.html'),
    path.resolve(__dirname, '../../src/three-live-sandbox.html'),
    path.resolve(__dirname, '../src/three-live-sandbox.html'),
  ].find((p) => fs.existsSync(p))!,
  'utf8',
);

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
let fillSpawned = 0;
let liveFills = 0;
let maxConcurrentFills = 0;
const reports: AnyRec[] = [];
const fillResults: AnyRec[] = [];
let onFillWorkerCreated: ((w: ThreadWorker) => void) | null = null;

class ThreadWorker {
  onmessage: ((ev: {data: unknown}) => void) | null = null;
  onerror: ((ev: {message: string}) => void) | null = null;
  readonly isFill: boolean;
  terminated = false;
  private readonly w: NodeWorker;
  readonly held: unknown[] = [];
  holdIncoming = false;
  constructor(url: string) {
    spawned++;
    const src = blobSources.get(url) ?? '';
    this.isFill = src.includes('"presetFill":true');
    if (this.isFill) {
      fillSpawned++;
      liveFills++;
      if (liveFills > maxConcurrentFills) maxConcurrentFills = liveFills;
    }
    this.w = new NodeWorker(SHIM, {eval: true, workerData: src});
    this.w.on('message', (d: AnyRec) => {
      if (this.terminated) return;
      if (d && d.type === 'PRESET_CACHE') reports.push(d);
      if (d && d.type === 'PRESET_FILL_RESULT') fillResults.push(d);
      if (this.holdIncoming) {
        this.held.push(d);
        return;
      }
      this.onmessage?.({data: d});
    });
    this.w.on('error', (e) => {
      if (!this.terminated) this.onerror?.({message: String(e)});
    });
    if (this.isFill && onFillWorkerCreated) onFillWorkerCreated(this);
  }
  releaseHeld(): void {
    this.holdIncoming = false;
    while (this.held.length && !this.terminated) {
      const d = this.held.shift();
      this.onmessage?.({data: d});
    }
  }
  deliver(d: unknown): void {
    this.onmessage?.({data: d});
  }
  postMessage(m: unknown): void {
    if (!this.terminated) this.w.postMessage(m);
  }
  terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    if (this.isFill) liveFills = Math.max(0, liveFills - 1);
    void this.w.terminate();
  }
}

const KINDS = [
  'checkerboard', 'grid', 'wood', 'marble', 'brushedMetal', 'carbonFiber',
  'concrete', 'brick', 'fabric', 'leather', 'rust', 'clapboard',
  'shiplap', 'stucco', 'shingle', 'subwayTile', 'stackedTile', 'herringbone',
  'hexTile', 'terrazzo', 'bark', 'asphalt', 'soil', 'turf',
];
const presetScript = (count: number, size: number, seedBase = 1) => `
  const PT = THREE.ProceduralTexture;
  const kinds = ${JSON.stringify(KINDS)};
  for (let i = 0; i < ${count}; i++) {
    const set = PT[kinds[i % kinds.length]]({size: ${size}, seed: ${seedBase} + Math.floor(i / kinds.length)});
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(set));
    m.name = 'm' + i; m.position.x = i; scene.add(m);
  }`;

function exec(
  script: string,
  opts: ScriptExecutionOptions = {},
  mode: 'worker' | 'iframe' = 'worker',
): Promise<{glb: Uint8Array | null; error: Error | null}> {
  return new Promise((resolve) => {
    let glb: Uint8Array | null = null;
    authorScriptRunner
      .execute(
        script,
        mode,
        {
          onModelReady: (m) => {
            glb = new Uint8Array(m as ArrayBuffer);
          },
          onDone: () => resolve({glb, error: null}),
          onError: (e) => resolve({glb, error: e}),
        },
        {
          allowClientScripts: true,
          engineSource: ENGINE,
          transferMode: 'glb',
          limits: 'studio',
          ...opts,
        },
      )
      .catch((e) => resolve({glb: null, error: e}));
  });
}

const eq = (a: Uint8Array | null, b: Uint8Array | null) =>
  !!a && !!b && a.length === b.length && Buffer.from(a).equals(Buffer.from(b));

function glbJson(b: Uint8Array | null): AnyRec {
  if (!b) return {};
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const len = dv.getUint32(12, true);
  return JSON.parse(Buffer.from(b.subarray(20, 20 + len)).toString('utf8'));
}

// tslint:disable-next-line:no-any
const cacheOf = (c: ProceduralPresetCache) => c as any;

/** Installs `installProceduralExtension` and captures its closure-private hooks via the bootstrap registrar. */
function installWithHooks(reg: AnyRec): AnyRec {
  const g = globalThis as AnyRec;
  let captured: AnyRec = null!;
  const prev = g.__three_live_register_proc_hooks__;
  g.__three_live_register_proc_hooks__ = (h: AnyRec) => {
    captured = h;
  };
  try {
    installProceduralExtension(THREE, reg);
  } finally {
    if (prev === undefined) delete g.__three_live_register_proc_hooks__;
    else g.__three_live_register_proc_hooks__ = prev;
  }
  assert.ok(captured, 'expected procedural hooks to be registered');
  return captured;
}

async function unitTests(): Promise<void> {
  console.log('\n🧪 Preset cache: closure-private hooks, canonicalization & validation\n');
  const T = THREE as AnyRec;
  const build = (PT: AnyRec) => {
    const scene = new T.Scene();
    ['wood', 'brick', 'fabric'].forEach((n, i) => {
      const m = new T.Mesh(
        new T.BoxGeometry(),
        new T.MeshStandardMaterial(PT[n]({size: 64, seed: i + 2})),
      );
      m.name = n;
      scene.add(m);
    });
    return scene;
  };

  // Closure-private hooks: nothing exposed on `reg.proceduralRun`.
  const src: AnyRec = {__tlProceduralStats: true};
  const srcHooks = installWithHooks(src);
  srcHooks.setPresetCache(null, true);
  ok(
    src.proceduralRun.presetCacheIn === undefined &&
      src.proceduralRun.presetCacheOut === undefined,
    'preset cache state is NOT exposed on reg.proceduralRun',
  );
  const s1 = build(src.authorNamespace.ProceduralTexture);
  const embed1 = sceneToGLB(s1);
  const rep = srcHooks.takePresetCacheReport() as {keys: string[]; hits: string[]};
  ok(
    rep.keys.length === 3 &&
      rep.hits.length === 0 &&
      rep.keys.every((k) => typeof k === 'string' && /^[0-9a-f]{8}:\d+,64,/.test(k)),
    'synthesized presets report versioned recipe keys only (no pixel buffers)',
  );

  // Trusted synthesis from keys produces byte-identical pixels; hits skip rasterization.
  const synth = srcHooks.synthesizePresets(rep.keys) as AnyRec[];
  ok(synth.length === 3, 'synthesizePresets rebuilds all 3 canonical keys');
  const tag = rep.keys[0].slice(0, 8);
  for (const mode of ['embed', 'defer'] as const) {
    const dst: AnyRec = {__tlProceduralStats: true};
    const dstHooks = installWithHooks(dst);
    dst.proceduralRun.proceduralTexturesMode = mode;
    dstHooks.setPresetCache(new Map(synth.map((e) => [e.key, e])), true);
    const s2 = build(dst.authorNamespace.ProceduralTexture);
    // Verify canvas backing is a private Uint8ClampedArray (never the injected Uint8Array).
    const firstTex = s2.children[0].material.map;
    const firstData = firstTex.image._data;
    ok(
      firstData instanceof Uint8ClampedArray &&
        firstData.buffer !== synth[0].albedo.buffer,
      `${mode}: canvas backing is a private Uint8ClampedArray copy`,
    );
    const dst2: AnyRec = {__tlProceduralStats: true};
    const dst2Hooks = installWithHooks(dst2);
    dst2.proceduralRun.proceduralTexturesMode = mode;
    dst2Hooks.setPresetCache(new Map(synth.map((e) => [e.key, e])), true);
    const a = sceneToGLB(
      build(dst2.authorNamespace.ProceduralTexture),
      mode === 'defer' ? {proceduralTextures: 'defer'} : undefined,
    );
    const b = sceneToGLB(
      build(src.authorNamespace.ProceduralTexture),
      mode === 'defer' ? {proceduralTextures: 'defer'} : undefined,
    );
    const rep2 = dst2Hooks.takePresetCacheReport() as {keys: string[]; hits: string[]};
    ok(
      dst2.proceduralPresetStats.rasters === 0 &&
        dst2.proceduralPresetStats.cacheHits === 3 &&
        rep2.keys.length === 0 &&
        rep2.hits.length === 3,
      `${mode}: injected presets hit (0 rasters, 3 hits reported, 0 misses)`,
    );
    ok(eq(a, b), `${mode}: output byte-identical with and without the cache`);
  }
  ok(embed1.length > 0, 'baseline embed export');

  // Wrong-size / non-Uint8Array injected entries are ignored.
  {
    const dst: AnyRec = {__tlProceduralStats: true};
    const dstHooks = installWithHooks(dst);
    dstHooks.setPresetCache(
      new Map([
        [synth[0].key, {...synth[0], albedo: synth[0].albedo.subarray(4)}],
        [synth[1].key, {...synth[1], albedo: synth[1].albedo.buffer}],
        [synth[2].key, {...synth[2], albedo: new Uint8ClampedArray(synth[2].albedo)}],
      ]),
      true,
    );
    const a = sceneToGLB(build(dst.authorNamespace.ProceduralTexture));
    ok(
      dst.proceduralPresetStats.rasters === 3 && eq(a, embed1),
      'malformed / non-Uint8Array injected entries are ignored',
    );
  }

  // Worker-side canonicalization: drop every non-canonical key, accept valid M2 tails.
  {
    const badKeys = [
      'deadbeef' + rep.keys[0].slice(8), // wrong algo tag
      `${tag}:00,64,8,1,0,0,0.5,1`, // leading zero kind
      `${tag}:0,064,8,1,0,0,0.5,1`, // leading zero size
      `${tag}:0,64,8,1,0,0,0.50,1`, // trailing zero float
      `${tag}:0,64,8,1,0,0,0.5,1.0`, // trailing .0
      `${tag}:0,64,8,1,0,0,-0,1`, // negative zero
      `${tag}:0,64,8,1,0,0,0.0000001,1`, // non-canonical scientific notation
      `${tag}:0,64,3,1,0,0,0.5,1`, // checkerboard odd scale (non-canonical; canonScale=4)
      `${tag}:17,64,5,1,0,0,0.5,1`, // herringbone scale not multiple of 4
      `${tag}:2,64,10,1,0,0,0.6,1,w,0,0.45`, // wood default tail
      `${tag}:12,64,8,1,0,0,0.6,1,2,1`, // shiplap default tail
      `${tag}:12,64,8,1,0,0,0.6,1,0,2`, // shiplap buttJoints=0 with boardAspect!=1
      `${tag}:15,64,8,1,0,0,0.22,1,t,0.024,0.5,0.5`, // subwayTile default tail
      `${tag}:8,64,32,1,0,0,0.9,1,f,0,0.5`, // fabric default tail
      `${tag}:21,64,32,1,0,0,0.9,1,a,0.5`, // asphalt default tail
      `${tag}:0,64,8,1,0,0,0.5,1,extra`, // trailing field
      `${tag}:24,64,8,1,0,0,0.5,1`, // kind out of range
      `${tag}:0,15,8,1,0,0,0.5,1`, // N < 16
      `${tag}:0,513,8,1,0,0,0.5,1`, // N > 512
      `${tag}:0,64,8,4294967296,0,0,0.5,1`, // seed overflow
      `${tag}:0,64,8,1,16777216,0,0.5,1`, // h1 overflow
      `${tag}:0,64,8,1,0,0,1.1,1`, // rough > 1
      `${tag}:0,64,8,1,0,0,0.5,9`, // ns > 8
      'not-a-key',
    ];
    const dropped = srcHooks.synthesizePresets(badKeys) as AnyRec[];
    ok(dropped.length === 0, `PRESET_FILL drops all ${badKeys.length} non-canonical keys`);

    // Valid M2 tail keys + canonical scientific-notation float round-trip.
    const validReg: AnyRec = {};
    const validHooks = installWithHooks(validReg);
    validHooks.setPresetCache(null, true);
    const PT = validReg.authorNamespace.ProceduralTexture;
    PT.wood({size: 16, grain: 'straight'});
    PT.shiplap({size: 16, buttJoints: 4, boardAspect: 2});
    PT.subwayTile({size: 16, groutWidth: 0.05, bevel: 0.2, variation: 0.8});
    PT.fabric({size: 16, weave: 'twill', variation: 0.3});
    PT.asphalt({size: 16, variation: 0.9});
    PT.checkerboard({size: 16, roughness: 1e-7});
    const vRep = validHooks.takePresetCacheReport() as {keys: string[]};
    const vSynth = validHooks.synthesizePresets(vRep.keys) as AnyRec[];
    ok(
      vRep.keys.length === 6 && vSynth.length === 6,
      'PRESET_FILL accepts all canonical M2 tail keys and 1e-7 float',
    );
    // Duplicates in input are synthesized only once.
    const dedup = validHooks.synthesizePresets([vRep.keys[0], vRep.keys[0]]) as AnyRec[];
    ok(dedup.length === 1, 'PRESET_FILL deduplicates repeated keys');
  }

  // Host-side key-only message validation (rejects pixels, PRESET_FILL_RESULT, malformed keys).
  const msg = (body: AnyRec) =>
    validateSandboxWorkerMessage({nonce: 'n', ...body}, 'n');
  const k16 = `${tag}:0,16,8,1,0,0,0.5,1`;
  const k64 = `${tag}:2,64,10,1,0,0,0.6,1`;
  ok(
    msg({type: 'PRESET_CACHE', keys: [k64], hits: [k16]})?.type === 'PRESET_CACHE',
    'well-formed key-only PRESET_CACHE accepted',
  );
  ok(
    msg({
      type: 'PRESET_CACHE',
      presets: [
        {
          key: k16,
          size: 16,
          albedo: new ArrayBuffer(1024),
          normal: new ArrayBuffer(1024),
          orm: new ArrayBuffer(1024),
        },
      ],
    }) === null,
    'pixel-bearing PRESET_CACHE rejected',
  );
  ok(
    msg({type: 'PRESET_CACHE', keys: [k16], presets: []}) === null,
    'PRESET_CACHE with stray presets property rejected',
  );
  ok(
    msg({type: 'PRESET_FILL_RESULT', presets: []}) === null,
    'PRESET_FILL_RESULT rejected by untrusted worker validator',
  );
  ok(msg({type: 'PRESET_CACHE'}) === null, 'empty PRESET_CACHE without keys/hits rejected');
  ok(msg({type: 'PRESET_CACHE', keys: ['not-a-key']}) === null, 'malformed key rejected');
  ok(msg({type: 'PRESET_CACHE', keys: [`${tag}:0,064,8,1`]}) === null, 'leading-zero size rejected');
  ok(msg({type: 'PRESET_CACHE', keys: [`${tag}:0,999,8,1`]}) === null, 'oversized key (>512) rejected');
  ok(msg({type: 'PRESET_CACHE', keys: [`${tag}:0,10,8,1`]}) === null, 'undersized key (<16) rejected');
  ok(
    msg({type: 'PRESET_CACHE', keys: Array.from({length: 129}, (_, i) => `${tag}:0,16,8,${i},0,0,0.5,1`)}) === null,
    'more than 128 miss keys rejected',
  );
  ok(
    msg({type: 'PRESET_CACHE', hits: Array.from({length: 257}, (_, i) => `${tag}:0,16,8,${i},0,0,0.5,1`)}) === null,
    'more than 256 hit keys rejected',
  );
  ok(msg({type: 'PRESET_CACHE', keys: 'x'}) === null && msg({type: 'PRESET_CACHE', keys: [null]}) === null, 'non-array / null keys rejected');

  // maxBytes clamping (<= 256 MiB), maxInjectBytes MRU-first, cross-bundle brand, ??= factory.
  const huge = createProceduralPresetCache({maxBytes: 1024 * 1024 * 1024});
  ok(cacheOf(huge).maxBytes === 256 * 1024 * 1024, 'host maxBytes clamped to 256 MiB');
  const one64 = 3 * 64 * 64 * 4;
  const boundedInj = createProceduralPresetCache({maxBytes: 4 * one64, maxInjectBytes: 2 * one64});
  const dummy = (idx: number) => ({
    key: `${tag}:0,64,8,${idx},0,0,0.5,1`,
    size: 64,
    albedo: new Uint8Array(64 * 64 * 4),
    normal: new Uint8Array(64 * 64 * 4),
    orm: new Uint8Array(64 * 64 * 4),
  });
  for (let i = 0; i < 4; i++) cacheOf(boundedInj).put(dummy(i));
  const injList = cacheOf(boundedInj).forInject() as AnyRec[];
  ok(
    boundedInj.size === 4 &&
      injList.length === 2 &&
      injList[0].key.endsWith(',3,0,0,0.5,1') &&
      injList[1].key.endsWith(',2,0,0,0.5,1'),
    'forInject returns MRU-first entries within maxInjectBytes',
  );
  ok(
    cacheOf(createProceduralPresetCache()).maxInjectBytes === 32 * 1024 * 1024,
    'default maxInjectBytes is 32 MiB (fits 31 presets @ 256px)',
  );
  ok(
    typeof (getSharedRegistry() as AnyRec).createProceduralPresetCache === 'function',
    'runner registers the cache factory on shared registry',
  );

  // Generation guard on put().
  const gCache = createProceduralPresetCache();
  const gen0 = cacheOf(gCache).generation;
  gCache.clear();
  cacheOf(gCache).put(dummy(1), gen0);
  ok(gCache.size === 0, 'put() with stale generation is discarded');

  // PRESET_FILL worker source excludes unrelated worker extension installers.
  const sentinelInstaller = function __tlDummyKitSentinel() {};
  registerWorkerExtensionInstaller(sentinelInstaller);
  const fillSrc = buildSandboxWorkerSource('inline:engine', 'n', {
    inlineEngineSource: '/*e*/',
    presetFill: true,
    kitSrcs: ['https://example.test/kit.js'],
    allowClientScripts: true,
    allowedScriptUrl: 'https://example.test/user.js',
  });
  ok(
    !fillSrc.includes('__tlDummyKitSentinel') &&
      !fillSrc.includes('example.test/kit.js') &&
      !fillSrc.includes('example.test/user.js') &&
      fillSrc.includes('"allowClientScripts":false') &&
      fillSrc.includes('"presetFill":true'),
    'PRESET_FILL worker strips user kits, script URLs, client scripts, and unrelated installers',
  );
  const regInstallers = getSharedRegistry().workerExtensionInstallers!;
  const sIdx = regInstallers.indexOf(sentinelInstaller);
  if (sIdx >= 0) regInstallers.splice(sIdx, 1);

  // Worker-side injection bounds in isolated VM (>256 entries, >256 MiB via reused 512px buffer).
  {
    const nonce = 'bounds-nonce';
    const savedInstallers = getSharedRegistry().workerExtensionInstallers!.slice();
    getSharedRegistry().workerExtensionInstallers!.length = 0;
    try {
      const runVmCount = (count: number, size: number, bad = false) => {
        let seenSize = -1;
        const c = vm.createContext({
          THREE: {
            Scene: class { children: unknown[] = []; toGLB() { return new Uint8Array(8); } },
            PerspectiveCamera: class {},
            WebGLRenderer: class {},
          },
          __record(m: Map<string, unknown>) { seenSize = m.size; },
          postMessage() {},
        });
        c.self = c;
        const srcVm = buildSandboxWorkerSource('inline:engine', nonce, {
          inlineEngineSource: `
            const rec = self.__record; delete self.__record;
            self.__three_live_proc_hooks__ = {
              setPresetCache(m) { rec(m); },
              takePresetCacheReport() { return {keys: [], hits: []}; },
            };
          `,
          allowClientScripts: true,
        });
        vm.runInContext(srcVm, c);
        vm.runInContext(
          `
          const buf = ${bad ? `new ArrayBuffer(${size}*${size}*4)` : `new Uint8Array(${size}*${size}*4)`};
          const entries = Array.from({length: ${count}}, (_, i) => ({
            key: '${tag}:0,${size},8,' + i + ',0,0,0.5,1',
            size: ${size}, albedo: buf, normal: buf, orm: buf,
          }));
          onmessage({data: {type: 'EXECUTE', nonce: '${nonce}', script: '', presetCache: {entries}}});
          `,
          c,
        );
        return seenSize;
      };
      ok(runVmCount(270, 16) === 256, 'worker caps injected entries at 256');
      // 1 entry @ 512px = 3 MiB; floor(256 / 3) = 85 entries fit in 256 MiB.
      ok(runVmCount(95, 512) === 85, 'worker caps injected bytes at 256 MiB (85 x 3 MiB)');
      ok(runVmCount(5, 16, true) === 0, 'worker drops non-Uint8Array injected entries');

      // PRESET_FILL worker refuses EXECUTE; untrusted worker refuses PRESET_FILL.
      const fillVm = vm.createContext({
        THREE: {
          Scene: class { children: unknown[] = []; toGLB() { return new Uint8Array(8); } },
          PerspectiveCamera: class {},
          WebGLRenderer: class {},
        },
        postMessage() {},
      });
      fillVm.self = fillVm;
      let fillExecuted = false;
      fillVm.__ran = () => { fillExecuted = true; };
      vm.runInContext(
        buildSandboxWorkerSource('inline:engine', nonce, {
          inlineEngineSource: 'self.__three_live_proc_hooks__ = { synthesizePresets() { return []; } };',
          presetFill: true,
        }),
        fillVm,
      );
      fillVm.onmessage({data: {type: 'EXECUTE', nonce, script: 'self.__ran();'}});
      fillVm.onmessage({data: {type: 'EXECUTE_URL', nonce, scriptUrl: 'https://evil.test/x.js'}});
      ok(!fillExecuted, 'PRESET_FILL worker ignores EXECUTE and EXECUTE_URL');

      let untrustedFilled = false;
      const untrustedVm = vm.createContext({
        THREE: {
          Scene: class { children: unknown[] = []; toGLB() { return new Uint8Array(8); } },
          PerspectiveCamera: class {},
          WebGLRenderer: class {},
        },
        postMessage() {},
      });
      untrustedVm.self = untrustedVm;
      untrustedVm.__filled = () => { untrustedFilled = true; };
      vm.runInContext(
        buildSandboxWorkerSource('inline:engine', nonce, {
          inlineEngineSource: `
            const f = self.__filled; delete self.__filled;
            self.__three_live_proc_hooks__ = { synthesizePresets() { f(); return []; } };
          `,
          allowClientScripts: true,
        }),
        untrustedVm,
      );
      untrustedVm.onmessage({data: {type: 'PRESET_FILL', nonce, keys: [k16]}});
      ok(!untrustedFilled, 'untrusted worker ignores PRESET_FILL');
    } finally {
      getSharedRegistry().workerExtensionInstallers!.push(...savedInstallers);
    }
  }

  // Element scoping, disconnect clearing, DOM reparenting (microtask), two elements, clearProceduralCache(), AI dryRunCompile.
  {
    const mkEl = (off = false): AnyRec => ({
      isConnected: true,
      sandbox: 'worker',
      getAttribute: (n: string) => (n === 'procedural-cache' && off ? 'off' : null),
      checkCapability: () => true,
    });
    const e1 = mkEl();
    const e2 = mkEl();
    const c1 = getElementPresetCache(e1) as ProceduralPresetCache;
    const c2 = getElementPresetCache(e2) as ProceduralPresetCache;
    ok(c1 && c1 === getElementPresetCache(e1) && c1 !== c2, 'one preset cache per element (isolated)');
    ok(getElementPresetCache(mkEl(true)) === null, 'procedural-cache="off" opts out');

    const plugin = getSharedRegistry().plugins.find((p) => p.name === 'procedural-preset-cache');
    ok(!!plugin, 'procedural-preset-cache plugin registered');
    Object.defineProperties(e1, plugin!.elementProperties!);
    Object.defineProperties(e2, plugin!.elementProperties!);

    cacheOf(c1).put(dummy(1));
    cacheOf(c2).put(dummy(2));
    ok(c1.size === 1 && c2.size === 1, 'two elements hold separate caches in parallel');
    e1.clearProceduralCache();
    ok(c1.size === 0 && c2.size === 1, 'clearProceduralCache() clears only that element');

    // Reparenting: disconnect + synchronous reconnect before microtask preserves cache.
    cacheOf(c1).put(dummy(1));
    e1.isConnected = false;
    plugin!.onElementDisconnected!(e1);
    e1.isConnected = true;
    await Promise.resolve();
    ok(c1.size === 1, 'DOM reparenting (reconnected before microtask) preserves element cache');

    // Real disconnect: stays disconnected past microtask -> cleared.
    e1.isConnected = false;
    plugin!.onElementDisconnected!(e1);
    await Promise.resolve();
    ok(c1.size === 0 && c2.size === 1, 'element disconnect clears cache after microtask');

    // AI dryRunCompile shares the element cache.
    const prevRunner = getSharedRegistry().scriptRunner;
    let passedCache: unknown = null;
    getSharedRegistry().scriptRunner = {
      execute(_s, _m, cb, opts) {
        passedCache = opts?.presetCache ?? null;
        cb.onModelReady({gltf: {asset: {version: '2.0'}, nodes: []}, bin: new ArrayBuffer(0)});
        cb.onDone?.();
        return Promise.resolve({terminate() {}, reportsDone: true});
      },
    };
    try {
      await dryRunCompile(e2 as AnyRec, '/*noop*/');
      ok(passedCache === c2, 'AI dryRunCompile shares the element preset cache');
    } finally {
      getSharedRegistry().scriptRunner = prevRunner;
    }
  }

  // Bundle isolation (P3 & P1): host-only cache and native hooks stripped from worker/compiler bundles.
  {
    const compilerMin = fs.readFileSync(findDist('three-live-compiler-bundle.min.js'), 'utf8');
    const procMin = fs.readFileSync(findDist('three-live-procedural.min.js'), 'utf8');
    const hostSentinels = [
      'PRESET_CACHE',
      'PRESET_FILL',
      'procedural-preset-cache',
      'clearProceduralCache',
      'three-live.ProceduralPresetCache.v1',
    ];
    for (const s of hostSentinels) {
      ok(!ENGINE.includes(s), `three-live-sandbox-engine.min.js omits ${s}`);
      ok(!compilerMin.includes(s), `three-live-compiler-bundle.min.js omits ${s}`);
    }
    for (const s of ['__three_live_native_material_preset__', '__three_live_native_texture_pack__']) {
      ok(!ENGINE.includes(s), `three-live-sandbox-engine.min.js omits ${s}`);
      ok(!procMin.includes(s), `three-live-procedural.min.js omits ${s}`);
    }
  }
}

async function workerTests(): Promise<void> {
  console.log('\n🧪 Preset cache across fresh worker_threads workers + trusted fill\n');
  const g = globalThis as AnyRec;
  const saved = {Worker: g.Worker, Blob: g.Blob, URL: g.URL};
  let blobId = 0;
  g.Blob = class {
    parts: unknown[];
    constructor(parts: unknown[]) {
      this.parts = parts;
    }
  };
  g.URL = Object.assign(
    function (u: string, b?: string) {
      return new saved.URL(u, b);
    },
    {
      createObjectURL: (b: {parts: unknown[]}) => {
        const u = `blob:https://host.example/w${++blobId}`;
        blobSources.set(u, String(b.parts[0]));
        return u;
      },
      revokeObjectURL: (u: string) => blobSources.delete(u),
    },
  );
  g.Worker = ThreadWorker;
  try {
    // Fresh worker per run, key-only report, trusted fill, second run hits, bytes identical.
    const cache = createProceduralPresetCache();
    const script = presetScript(6, 64);
    const before = spawned;
    const beforeFill = fillSpawned;
    reports.length = 0;
    fillResults.length = 0;
    const r1 = await exec(script, {presetCache: cache});
    await cache.flush();
    ok(
      r1.glb &&
        cache.size === 6 &&
        reports.length === 1 &&
        reports[0].presets === undefined &&
        reports[0].keys.length === 6 &&
        reports[0].hits.length === 0 &&
        fillSpawned - beforeFill === 1 &&
        fillResults.length === 1,
      'run 1: key-only report (no pixels) + 1 trusted fill worker caches 6 presets',
    );
    reports.length = 0;
    fillResults.length = 0;
    const beforeFill2 = fillSpawned;
    const r2 = await exec(script, {presetCache: cache});
    await cache.flush();
    ok(
      spawned - before === 3 && fillSpawned === beforeFill2,
      'every run gets a brand-new worker; warm run spawns NO fill worker',
    );
    ok(
      r2.glb &&
        reports.length === 1 &&
        reports[0].keys.length === 0 &&
        reports[0].hits.length === 6,
      'run 2: all 6 presets served from cache (0 misses, 6 hits reported)',
    );
    const r3 = await exec(script);
    ok(eq(r1.glb, r2.glb) && eq(r2.glb, r3.glb), 'GLB byte-identical: cold, warm, uncached');

    // Audit security regression tests: A, A2, B, C, D + prototype tampering.
    const victim = presetScript(3, 64);
    const base = await exec(victim);
    const attacks: Record<string, string> = {
      A_registry_mutate_report:
        victim +
        `
        const reg = globalThis.__THREE_LIVE_REGISTRY__;
        const out = reg && reg.proceduralRun && reg.proceduralRun.presetCacheOut;
        if (out) throw new Error('presetCacheOut leaked on registry');`,
      A2_registry_forge_push: `
        const reg = globalThis.__THREE_LIVE_REGISTRY__;
        if (reg && reg.proceduralRun && reg.proceduralRun.presetCacheOut) throw new Error('leaked');
        THREE.ProceduralTexture.asphalt({size: 16, seed: 999});
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));`,
      B_math_override: `Math.sqrt = function () { return 0.5; };` + victim,
      C_native_hook:
        `globalThis.__three_live_native_material_preset__ = function (k, N) {
          return [new Uint8Array(N*N*4).fill(7), new Uint8Array(N*N*4).fill(7), new Uint8Array(N*N*4).fill(7)];
        };
        globalThis.__three_live_native_material_preset_ext__ = globalThis.__three_live_native_material_preset__;` +
        victim,
    };
    for (const [name, attack] of Object.entries(attacks)) {
      const c = createProceduralPresetCache();
      const ra = await exec(attack, {presetCache: c});
      await c.flush();
      const rv = await exec(victim, {presetCache: c});
      ok(!ra.error && !rv.error && eq(rv.glb, base.glb), `audit vector ${name}: victim byte-identical to baseline`);
      if (name === 'B_math_override') {
        ok(!eq(ra.glb, base.glb), 'audit vector B: attacker Math.sqrt override actually fired (did not poison cache)');
      }
      if (name === 'C_native_hook') {
        ok(eq(ra.glb, base.glb), 'audit vector C: native hook ignored even inside attacker run');
      }
    }
    // D: registry leak + hook globals locked + Map.prototype.get + Uint8ClampedArray.prototype.set tampering.
    {
      const c = createProceduralPresetCache();
      await exec(victim, {presetCache: c});
      await c.flush();
      ok(c.size === 3, 'audit vector D: cache populated');
      const spy = await exec(
        `
        const reg = globalThis.__THREE_LIVE_REGISTRY__;
        const hasIn = !!(reg && reg.proceduralRun && reg.proceduralRun.presetCacheIn);
        const hasOut = !!(reg && reg.proceduralRun && reg.proceduralRun.presetCacheOut);
        const hasHook = typeof globalThis.__three_live_proc_hooks__ !== 'undefined' ||
          typeof globalThis.__three_live_register_proc_hooks__ !== 'undefined' ||
          typeof globalThis.__three_live_worker_hooks__ !== 'undefined';
        const d1 = Object.getOwnPropertyDescriptor(globalThis, '__three_live_proc_hooks__');
        const locked = !!d1 && d1.writable === false && d1.configurable === false;
        let mapLeak = false;
        const origGet = Map.prototype.get;
        Map.prototype.get = function (k) {
          if (typeof k === 'string' && /^[0-9a-f]{8}:/.test(k)) mapLeak = true;
          return origGet.call(this, k);
        };
        let taLeak = false;
        const origSet = Uint8ClampedArray.prototype.set;
        Uint8ClampedArray.prototype.set = function (src, off) {
          taLeak = true;
          return origSet.call(this, src, off);
        };
        THREE.ProceduralTexture.checkerboard({size: 64, seed: 1});
        Map.prototype.get = origGet;
        Uint8ClampedArray.prototype.set = origSet;
        const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
        m.name = JSON.stringify({hasIn, hasOut, hasHook, locked, mapLeak, taLeak});
        scene.add(m);`,
        {presetCache: c},
      );
      ok(!spy.error && spy.glb, 'audit vector D: spy ran cleanly');
      const info = JSON.parse(glbJson(spy.glb).nodes[0].name);
      ok(
        !info.hasIn && !info.hasOut && !info.hasHook && info.locked && !info.mapLeak && !info.taLeak,
        `audit vector D: zero cache/hook/prototype exposure (${JSON.stringify(info)})`,
      );
    }

    // Isolation between caches.
    const other = createProceduralPresetCache();
    ok(other.size === 0, 'separate session cache is not shared');

    // Real LRU recency: hot entry survives eviction over newer cold entry.
    {
      const one64 = 3 * 64 * 64 * 4;
      const lru = createProceduralPresetCache({maxBytes: 2 * one64});
      await exec(presetScript(2, 64, 100), {presetCache: lru}); // p0 (seed 100, checker), p1 (seed 100, grid)
      await lru.flush();
      ok(lru.size === 2, 'LRU: initial 2 entries cached');
      // Touch p0 (hit).
      reports.length = 0;
      await exec(presetScript(1, 64, 100), {presetCache: lru});
      await lru.flush();
      ok(reports[0].hits.length === 1 && reports[0].keys.length === 0, 'LRU: p0 hit updates recency');
      // Insert p2 (seed 200, checker) -> must evict p1 (cold), keeping p0 (hot).
      await exec(presetScript(1, 64, 200), {presetCache: lru});
      await lru.flush();
      ok(lru.size === 2, 'LRU: size stays at budget 2');
      // Verify p0 still hits.
      reports.length = 0;
      await exec(presetScript(1, 64, 100), {presetCache: lru});
      await lru.flush();
      ok(reports[0].hits.length === 1 && reports[0].keys.length === 0, 'LRU: hot p0 survived eviction');
      // Verify p1 was evicted (misses).
      const p1Only = `
        const set = THREE.ProceduralTexture.grid({size: 64, seed: 100});
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(set)));`;
      reports.length = 0;
      await exec(p1Only, {presetCache: lru});
      await lru.flush();
      ok(reports[0].keys.length === 1 && reports[0].hits.length === 0, 'LRU: cold p1 was evicted');
    }

    // Budget eviction when single run exceeds budget.
    {
      const small = createProceduralPresetCache({maxBytes: 2 * 3 * 64 * 64 * 4});
      await exec(presetScript(5, 64, 40), {presetCache: small});
      await small.flush();
      ok(small.size === 2 && small.byteLength <= 2 * 3 * 64 * 64 * 4, 'LRU byte budget caps single-run fill to 2 entries');
    }

    // Cache generation guard: clear() during in-flight fill terminates worker and discards result.
    {
      const gc = createProceduralPresetCache();
      let heldFill: ThreadWorker | null = null;
      onFillWorkerCreated = (fw) => {
        heldFill = fw;
        fw.holdIncoming = true;
      };
      try {
        await exec(presetScript(2, 64, 300), {presetCache: gc});
        assert.ok(heldFill !== null, 'expected fill worker to spawn');
        // Wait until the held fill worker actually posts PRESET_FILL_RESULT.
        const deadline = Date.now() + 5000;
        while (
          !(heldFill as ThreadWorker).held.some((m: any) => m && m.type === 'PRESET_FILL_RESULT') &&
          Date.now() < deadline
        ) {
          await new Promise((r) => setTimeout(r, 10));
        }
        const staleMsg = (heldFill as ThreadWorker).held.find(
          (m: any) => m && m.type === 'PRESET_FILL_RESULT',
        );
        assert.ok(staleMsg, 'expected fill worker to produce PRESET_FILL_RESULT while held');
        gc.clear();
        ok((heldFill as ThreadWorker).terminated, 'clear() terminates in-flight fill worker');
        // Even if the stale result message is delivered after clear(), cache stays empty.
        (heldFill as ThreadWorker).deliver(staleMsg);
        await gc.flush();
        ok(gc.size === 0, 'clear() during fill discards stale result (size 0)');
      } finally {
        onFillWorkerCreated = null;
      }
    }

    // clear() mid-compile (before DONE) prevents fill from spawning at all.
    {
      const gc = createProceduralPresetCache();
      const beforeF = fillSpawned;
      await new Promise<void>((resolve, reject) => {
        authorScriptRunner
          .execute(
            presetScript(2, 64, 310),
            'worker',
            {
              onModelReady: () => {
                gc.clear(); // clear after model, before DONE
              },
              onDone: () => resolve(),
              onError: reject,
            },
            {allowClientScripts: true, engineSource: ENGINE, transferMode: 'glb', limits: 'studio', presetCache: gc},
          )
          .catch(reject);
      });
      await gc.flush();
      ok(fillSpawned === beforeF && gc.size === 0, 'clear() before DONE skips spawning fill worker');
    }

    // Max 1 fill in flight per cache & coalescing across concurrent compiles.
    {
      const cc = createProceduralPresetCache();
      maxConcurrentFills = 0;
      await Promise.all([
        exec(presetScript(2, 64, 400), {presetCache: cc}),
        exec(presetScript(2, 64, 410), {presetCache: cc}),
        exec(presetScript(2, 64, 420), {presetCache: cc}),
      ]);
      await cc.flush();
      ok(maxConcurrentFills === 1 && cc.size === 6, `at most 1 fill in flight (max=${maxConcurrentFills}), all 6 coalesced`);
    }

    // Preempting background fill when maxConcurrentTasks is tight.
    {
      const pc = createProceduralPresetCache();
      onFillWorkerCreated = (fw) => {
        fw.holdIncoming = true;
      };
      try {
        const a = await exec(presetScript(1, 64, 500), {presetCache: pc, limits: {maxConcurrentTasks: 1, timeoutMs: 30_000}});
        ok(!!a.glb, 'first compile succeeds with maxConcurrentTasks=1');
        // Fill worker is now held using the 1 slot; second compile must preempt it instead of failing.
        const b = await exec(presetScript(1, 64, 501), {presetCache: pc, limits: {maxConcurrentTasks: 1, timeoutMs: 30_000}});
        ok(!!b.glb && !b.error, 'second compile preempts background fill when maxConcurrentTasks=1');
      } finally {
        onFillWorkerCreated = null;
        pc.clear();
      }
    }

    // ThreeLiveSandbox: default-on per session, opt-out, clear, dispose (using deterministic flush()).
    {
      const sb = new ThreeLiveSandbox({engineSource: ENGINE, limits: 'studio', transfer: 'glb'});
      const sbCache = (sb as AnyRec).presetCache as ProceduralPresetCache;
      await sb.compile(script);
      await sbCache.flush();
      ok(sbCache.size === 6, 'ThreeLiveSandbox caches presets per session via trusted fill (deterministic flush)');
      sb.clearProceduralCache();
      ok(sbCache.size === 0, 'clearProceduralCache() empties the session cache');
      await sb.compile(script, {proceduralCache: false});
      await sbCache.flush();
      ok(sbCache.size === 0, 'proceduralCache: false opts out');
      await sb.compile(script);
      sb.dispose();
      await sbCache.flush();
      ok(sbCache.size === 0, 'dispose() clears session cache and discards pending fill');
    }

    // Cross-bundle brand acceptance (Symbol.for, not instanceof PresetPixelCache).
    {
      const real = createProceduralPresetCache();
      const brand = Symbol.for('three-live.ProceduralPresetCache.v1');
      const wrapped: AnyRec = {
        [brand]: true,
        get size() { return real.size; },
        get byteLength() { return real.byteLength; },
        get generation() { return cacheOf(real).generation; },
        get maxBytes() { return cacheOf(real).maxBytes; },
        get maxInjectBytes() { return cacheOf(real).maxInjectBytes; },
        beginRun: () => cacheOf(real).beginRun(),
        endRun: () => cacheOf(real).endRun(),
        touch: (ks: string[]) => cacheOf(real).touch(ks),
        put: (e: unknown, g?: number) => cacheOf(real).put(e, g),
        forInject: () => cacheOf(real).forInject(),
        enqueueFill: (ks: string[], g: number, ctx: unknown) => cacheOf(real).enqueueFill(ks, g, ctx),
        clear: () => real.clear(),
        flush: () => real.flush(),
      };
      await exec(presetScript(2, 64, 600), {presetCache: wrapped});
      await real.flush();
      ok(real.size === 2, 'cross-bundle Symbol.for-branded cache accepted without instanceof');
    }

    // Iframe relay test using real `three-live/src/three-live-sandbox.html` script in VM.
    {
      const match = /<script>([\s\S]*?)<\/script>/.exec(SANDBOX_HTML);
      assert.ok(match, 'expected inline script in three-live-sandbox.html');
      const iframeScript = match![1];
      const savedDoc = g.document;
      const savedAdd = g.addEventListener;
      const savedRem = g.removeEventListener;
      const hostListeners = new Set<(ev: {source: unknown; data: unknown}) => void>();
      const parentPosted: AnyRec[] = [];
      let lastIframeWorker: ThreadWorker | null = null;
      g.addEventListener = (t: string, fn: (ev: {source: unknown; data: unknown}) => void) => {
        if (t === 'message') hostListeners.add(fn);
      };
      g.removeEventListener = (t: string, fn: (ev: {source: unknown; data: unknown}) => void) => {
        if (t === 'message') hostListeners.delete(fn);
      };
      g.document = {
        baseURI: 'https://host.example/',
        createElement: () => {
          const iframeListeners: Array<(ev: {source: unknown; data: unknown}) => void> = [];
          const parentProxy = {
            postMessage: (m: AnyRec) => {
              parentPosted.push(m);
              for (const l of [...hostListeners]) l({source: contentWin, data: m});
            },
          };
          class IframeThreadWorker extends ThreadWorker {
            constructor(url: string) {
              super(url);
              lastIframeWorker = this;
            }
          }
          const iframeCtx = vm.createContext({
            window: null as unknown,
            parent: parentProxy,
            document: {
              createElement: () => ({httpEquiv: '', content: ''}),
              head: {appendChild() {}},
            },
            Blob: g.Blob,
            URL: g.URL,
            Worker: IframeThreadWorker,
            ArrayBuffer,
            Array,
            Object,
            String,
            TypeError,
            addEventListener: (t: string, fn: (ev: {source: unknown; data: unknown}) => void) => {
              if (t === 'message') iframeListeners.push(fn);
            },
          });
          iframeCtx.window = iframeCtx;
          const contentWin = {
            postMessage: (data: unknown) => {
              for (const fn of iframeListeners) fn({source: parentProxy, data});
            },
          };
          return {
            contentWindow: contentWin,
            style: {},
            setAttribute() {},
            remove() {},
            _boot: () => vm.runInContext(iframeScript, iframeCtx),
          };
        },
        body: {
          appendChild: (el: AnyRec) => {
            setTimeout(() => el._boot(), 0);
          },
        },
      };
      try {
        const ic = createProceduralPresetCache();
        const iOpts = {iframeSrc: 'https://sandbox.example/three-live-sandbox.html', presetCache: ic};
        reports.length = 0;
        const ir1 = await exec(victim, iOpts, 'iframe');
        await ic.flush();
        ok(
          !!ir1.glb && eq(ir1.glb, base.glb) && ic.size === 3,
          'iframe run 1: key-only relay + host trusted fill caches 3 presets',
        );
        // Verify iframe never relayed any pixel-bearing PRESET_CACHE or PRESET_FILL_RESULT.
        ok(
          parentPosted.every((m) => m.type !== 'PRESET_FILL_RESULT' && m.presets === undefined),
          'iframe relay emitted zero pixel-bearing preset messages',
        );
        // Run 2 through iframe: warm hit (0 misses, 3 hits), byte-identical.
        reports.length = 0;
        const beforeF = fillSpawned;
        const ir2 = await exec(victim, iOpts, 'iframe');
        await ic.flush();
        ok(
          !!ir2.glb &&
            eq(ir2.glb, base.glb) &&
            fillSpawned === beforeF &&
            reports[0].keys.length === 0 &&
            reports[0].hits.length === 3,
          'iframe run 2: warm cache injected through iframe (0 misses, 3 hits)',
        );
        // Verify forged pixel-bearing messages from iframe worker are dropped by iframe relay.
        const beforeCount = parentPosted.length;
        assert.ok(lastIframeWorker);
        const savedTerm = (lastIframeWorker as ThreadWorker).terminated;
        (lastIframeWorker as ThreadWorker).terminated = false;
        // Inject via onmessage directly (same nonce not even needed to test drop, use real relay check).
        const lastDone = [...parentPosted].reverse().find((m) => m.type === 'DONE');
        (lastIframeWorker as ThreadWorker).deliver({type: 'PRESET_FILL_RESULT', nonce: lastDone?.nonce, presets: []});
        (lastIframeWorker as ThreadWorker).deliver({type: 'PRESET_CACHE', nonce: lastDone?.nonce, presets: []});
        (lastIframeWorker as ThreadWorker).terminated = savedTerm;
        ok(parentPosted.length === beforeCount, 'iframe relay drops PRESET_FILL_RESULT and pixel-bearing PRESET_CACHE');
        // Iframe mode when host Worker is unavailable: compiles cleanly and skips fill without error.
        g.Worker = undefined;
        const icNoWorker = createProceduralPresetCache();
        const ir3 = await exec(victim, {iframeSrc: 'https://sandbox.example/three-live-sandbox.html', presetCache: icNoWorker}, 'iframe');
        await icNoWorker.flush();
        g.Worker = ThreadWorker;
        ok(!!ir3.glb && !ir3.error && icNoWorker.size === 0, 'iframe mode skips fill cleanly when host Worker is unavailable');
      } finally {
        g.document = savedDoc;
        g.addEventListener = savedAdd;
        g.removeEventListener = savedRem;
      }
    }

    // Benchmark: 31 presets x 256 px, fresh worker each time, cold vs fill vs warm (embed & defer with non-empty warm cache).
    {
      const big = presetScript(31, 256);
      const c = createProceduralPresetCache({maxBytes: 128 * 1024 * 1024});
      const t0 = performance.now();
      const coldEmbed = await exec(big, {presetCache: c, proceduralTextures: 'embed'});
      const t1 = performance.now();
      await c.flush();
      const t2 = performance.now();
      ok(c.size === 31, `31 presets @256 embed: trusted fill populated all 31 entries (${(c.byteLength / 1048576).toFixed(1)} MiB)`);
      reports.length = 0;
      const warmEmbed = await exec(big, {presetCache: c, proceduralTextures: 'embed'});
      const t3 = performance.now();
      await c.flush();
      ok(
        coldEmbed.glb &&
          eq(coldEmbed.glb, warmEmbed.glb) &&
          reports.length === 1 &&
          reports[0].keys.length === 0 &&
          reports[0].hits.length === 31,
        '31 presets @256 embed: warm run 31/31 cache hits and byte-identical',
      );
      // Defer with NON-EMPTY warm cache at N=256 (> 64, stride step 5) vs uncached defer.
      const td0 = performance.now();
      const uncachedDefer = await exec(big, {proceduralTextures: 'defer'});
      const td1 = performance.now();
      reports.length = 0;
      const warmDefer = await exec(big, {presetCache: c, proceduralTextures: 'defer'});
      const td2 = performance.now();
      ok(
        c.size === 31 &&
          c.byteLength > 0 &&
          uncachedDefer.glb &&
          eq(uncachedDefer.glb, warmDefer.glb) &&
          reports.length === 1 &&
          reports[0].keys.length === 0 &&
          reports[0].hits.length === 31,
        '31 presets @256 defer: non-empty warm cache 31/31 hits and byte-identical to uncached',
      );
      console.log(
        `   ⏱  31 presets @256 embed: cold ${(t1 - t0).toFixed(0)} ms | bg fill ${(t2 - t1).toFixed(0)} ms | warm ${(t3 - t2).toFixed(0)} ms (cache ${(c.byteLength / 1048576).toFixed(1)} MiB)`,
      );
      console.log(
        `   ⏱  31 presets @256 defer: uncached ${(td1 - td0).toFixed(0)} ms | warm ${(td2 - td1).toFixed(0)} ms (cache ${(c.byteLength / 1048576).toFixed(1)} MiB)`,
      );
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
