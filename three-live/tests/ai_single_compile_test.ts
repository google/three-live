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

// editScene() / compileFromImage() compile each accepted edit exactly once:
// the validated dry-run model is hot-swapped instead of recompiling the same
// script, errors raised after the first model still reject, and the `cad`
// add-on is a sandbox kit.

import {ensureCapabilityChecker} from '../src/capabilities';
import {SANDBOX_HOST_SCENE_LIMITS} from '../src/glb-utils';
import {getSharedRegistry} from '../src/plugin';
import {
  aiPlugin,
  dryRunCompile,
  editScene,
  executeCompiled,
  type ThreeLiveAIProvider,
} from '../src/plugins/ai';
import {compileFromImage} from '../src/plugins/ai-image';
import {
  authorScriptRunner,
  getSandboxKitSrc,
  parseSandboxKits,
  setSandboxEngineSrc,
} from '../src/sandbox-runner';
import {installScriptHost} from '../src/script-host';

ensureCapabilityChecker();
installScriptHost();

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string): void {
  if (condition) {
    console.log(`   ✅ [PASS] ${testName}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${testName}`);
    failed++;
  }
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

// ---------------------------------------------------------------------------
// Counting ScriptRunner mimicking the sandbox lifecycle: 3D_MODEL_READY, then
// DONE (`onDone`). The model's node names are the `name = '...'` assignments.
// `/*fail*/` errors before the model, `/*err-after*/` errors after it,
// `/*nodone*/` is a custom runner without DONE support, `/*hang*/` never finishes.
// ---------------------------------------------------------------------------

interface RunnerCall {
  script: string;
  options: any;
  cb: any;
  terminated: number;
}
const calls: RunnerCall[] = [];

function modelFor(script: string) {
  const names = [...script.matchAll(/name\s*=\s*'([^']+)'/g)].map((m) => m[1]);
  return {
    gltf: {
      asset: {version: '2.0'},
      nodes: names.map((name, i) => ({name, mesh: i})),
    },
    bin: new ArrayBuffer(8),
    __from: script,
  };
}

getSharedRegistry().scriptRunner = {
  execute(script: string, _sandbox: string, cb: any, options: any) {
    const call: RunnerCall = {script, options, cb, terminated: 0};
    calls.push(call);
    if (!script.includes('/*hang*/')) {
      setTimeout(() => {
        if (call.terminated) return;
        if (script.includes('/*fail*/')) {
          cb.onError?.(new TypeError('boom is not a function'));
          return;
        }
        cb.onModelReady(modelFor(script));
        setTimeout(() => {
          if (call.terminated) return;
          if (script.includes('/*err-after*/')) {
            cb.onError?.(new Error('Worker script error: late failure'));
          } else if (!script.includes('/*nodone*/')) {
            cb.onDone?.();
          }
        }, 0);
      }, 0);
    }
    return Promise.resolve({
      terminate() {
        call.terminated++;
      },
      // Like the real sandbox; `/*nodone*/` mimics a custom runner.
      ...(script.includes('/*nodone*/') ? {} : {reportsDone: true}),
    });
  },
};

const BASE = `const roof = new THREE.Mesh(); roof.name = 'Roof'; scene.add(roof);`;
const WITH_LAMP = `${BASE}\nconst lamp = new THREE.Mesh(); lamp.name = 'Lantern'; scene.add(lamp);`;
const ANIMATED = `${WITH_LAMP}\nfunction animate(t) { lamp.rotation.y = t; }`;

/** A `<three-live>` stand-in wired to the real script host. */
function hostElement() {
  const loads: any[] = [];
  const loadLimits: any[] = [];
  const events: Array<{type: string; detail: any}> = [];
  let controller: AbortController | null = null;
  const el: any = {
    capabilities: 'scripts ai network',
    allowClientScripts: true,
    sandbox: 'worker',
    sandboxLimits: null,
    scriptHandle: null,
    selectedMesh: null,
    failNextLoad: false,
    denyScripts: false,
    holdNextLoad: null as null | ((release: () => void) => void),
    viewer: {updateMeshTransforms: () => {}},
    querySelector: (sel: string) =>
      sel.includes('text/three') ? {textContent: BASE} : null,
    getAttribute: () => null,
    getAttr: () => null,
    fireEvent: (type: string, detail: any) => events.push({type, detail}),
    showToast: () => {},
    emitError: () => {},
    checkCapability: (cap: string) => !(el.denyScripts && cap === 'scripts'),
    beginLoad() {
      const handle = el.scriptHandle;
      const prev = controller;
      controller = new AbortController();
      el.scriptHandle = null;
      prev?.abort(new Error('superseded'));
      handle?.terminate();
      return controller;
    },
    trackLoad: <T>(p: Promise<T>) => p,
    loadModelWithLimits(model: any, limits: any, current: AbortController) {
      return new Promise((resolve, reject) => {
        const finish = () => {
          if (current.signal.aborted) return reject(current.signal.reason);
          if (el.failNextLoad) {
            el.failNextLoad = false;
            return reject(new Error('viewer limits exceeded'));
          }
          loads.push(model);
          loadLimits.push(limits);
          resolve(model);
        };
        const hold = el.holdNextLoad;
        el.holdNextLoad = null;
        if (hold) hold(finish);
        else finish();
      });
    },
    executeScript(script: string) {
      return getSharedRegistry().scriptHost!.executeScript(el, script);
    },
  };
  aiPlugin.onElementConnected!(el);
  return {el, loads, loadLimits, events};
}

function provider(replies: string[]): ThreeLiveAIProvider {
  return {
    async complete() {
      const r = replies.shift();
      if (r === undefined) throw new Error('no more replies');
      return '```js\n' + r + '\n```';
    },
  };
}

async function run(): Promise<void> {
  console.log('\n🎯 editScene / compileFromImage single compile per edit');

  // 1. editScene: exactly one runner call, structured transfer, model reused.
  {
    calls.length = 0;
    const {el, loads, loadLimits} = hostElement();
    const res = await editScene(el, 'add a lantern', {
      provider: provider([WITH_LAMP]),
    });
    assert(res.applied && !res.error, 'editScene applies a valid edit');
    assert(calls.length === 1, `editScene compiles once (got ${calls.length})`);
    assert(
      calls[0]?.options?.transferMode === 'structured',
      "dry-run compile passes transferMode: 'structured'",
    );
    assert(
      loads.length === 1 && loads[0]?.__from === WITH_LAMP,
      'the precompiled dry-run model is loaded into the element',
    );
    assert(
      loadLimits[0] === SANDBOX_HOST_SCENE_LIMITS,
      'the precompiled model is still loaded under the host scene limits',
    );
    assert(
      calls[0].terminated === 1 && el.scriptHandle === null,
      'the dry-run worker is released once the script is DONE',
    );
    assert(
      el.__tlAiSource === WITH_LAMP &&
        el.__tlAiHistory?.length === 1 &&
        el.__tlAiHistory[0] === BASE,
      'history / sceneSource still track the accepted edit',
    );
    assert(
      el.__tlTex?.lastRun?.value === WITH_LAMP &&
        (el.__tlTex?.lastModel as any)?.__from === WITH_LAMP,
      'texture hooks (onElementRun / onElementCompiled) still run',
    );
    assert(
      el.__tlPrecompiledScript === undefined,
      'the precompiled stash is consumed',
    );
    // Undo still recompiles the previous source (no cached model for it).
    await el.undoEdit();
    assert(
      calls.length === 2 && calls[1].script === BASE && loads.length === 2,
      'undoEdit recompiles the restored source',
    );
  }

  // 2. Errors after the first model still reject (no partial scene applied).
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    const res = await editScene(el, 'add a lantern', {
      provider: provider([`${WITH_LAMP}/*err-after*/`]),
      maxRepairs: 0,
    });
    assert(
      !res.applied && /late failure/.test(res.error ?? ''),
      'an ERROR after 3D_MODEL_READY rejects the edit',
    );
    assert(
      loads.length === 0 && el.__tlAiSource === undefined,
      'the partial model is never applied',
    );

    calls.length = 0;
    const repaired = await editScene(el, 'add a lantern', {
      provider: provider([`${WITH_LAMP}/*err-after*/`, WITH_LAMP]),
    });
    assert(
      repaired.applied && repaired.repairs === 1 && calls.length === 2,
      'a late error gets a repair turn like any compile error',
    );
    assert(
      loads.length === 1 && loads[0].__from === WITH_LAMP,
      'only the repaired model is loaded',
    );
  }

  // 3. Animated scripts: one compile; the model (with baked motion) is reused.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    const res = await editScene(el, 'spin the lantern', {
      provider: provider([ANIMATED]),
    });
    assert(res.applied && calls.length === 1, 'animated edit compiles once');
    assert(
      loads.length === 1 && loads[0].__from === ANIMATED,
      'animated model loaded once',
    );
  }

  // 4. Custom runners without DONE support are accepted at the model.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    const res = await editScene(el, 'add a lantern', {
      provider: provider([`${WITH_LAMP}/*nodone*/`]),
    });
    assert(
      res.applied && calls.length === 1 && loads.length === 1,
      'a runner without DONE support still compiles once',
    );
  }

  // 5. Repair turns: only the accepted candidate is loaded; one compile each.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    const res = await editScene(el, 'add a lantern', {
      provider: provider([`${WITH_LAMP}/*fail*/`, WITH_LAMP]),
    });
    assert(res.applied && res.repairs === 1, 'repair turn accepted');
    assert(
      calls.length === 2,
      `one compile per candidate, none extra for the hot-swap (got ${calls.length})`,
    );
    assert(
      loads.length === 1 && loads[0].__from === WITH_LAMP,
      'only the accepted candidate model is loaded',
    );
  }

  // 6. dryRun: validates (one compile) but never applies.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    const res = await editScene(el, 'spin it', {
      provider: provider([ANIMATED]),
      dryRun: true,
    });
    assert(res.applied && res.code === ANIMATED, 'dryRun reports the candidate');
    assert(calls.length === 1 && loads.length === 0, 'dryRun does not apply');
    assert(
      calls[0].terminated === 1 && el.scriptHandle === null,
      'dryRun releases its worker',
    );
    assert(el.__tlAiSource === undefined, 'dryRun leaves sceneSource untouched');
  }

  // 7. Load failure still rolls back to the previous scene.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    el.failNextLoad = true;
    const res = await editScene(el, 'add a lantern', {
      provider: provider([WITH_LAMP]),
    });
    await tick();
    await tick();
    assert(
      !res.applied && /compiled but failed to load/.test(res.error ?? ''),
      'load failure is reported',
    );
    assert(el.__tlAiSource === BASE, 'sceneSource rolls back on load failure');
    assert(
      calls.length === 2 && calls[1].script === BASE,
      'previous scene is recompiled for the rollback',
    );
    assert(!el.__tlAiHistory?.length, 'failed edit is not pushed to history');
    await tick();
    await tick();
    assert(loads.at(-1)?.__from === BASE, 'previous scene is restored');
  }

  // 8. A load superseded mid-commit rejects and rolls back.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    el.holdNextLoad = (release: () => void) => {
      setTimeout(() => {
        el.beginLoad();
        release();
      }, 0);
    };
    const res = await editScene(el, 'add a lantern', {
      provider: provider([WITH_LAMP]),
    });
    await tick();
    await tick();
    assert(!res.applied && el.__tlAiSource === BASE, 'aborted commit rolls back');
    assert(
      loads.every((m) => m.__from !== WITH_LAMP),
      'aborted commit never shows the edited model',
    );
  }

  // 9. Abort during the dry run terminates the worker; nothing loads.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    const ctrl = new AbortController();
    const p = editScene(el, 'add a lantern', {
      provider: provider([`${WITH_LAMP}/*hang*/`]),
      signal: ctrl.signal,
    });
    setTimeout(() => ctrl.abort(new Error('user cancelled')), 5);
    let rejected = '';
    try {
      await p;
    } catch (e: any) {
      rejected = String(e?.message ?? e);
    }
    assert(rejected.includes('user cancelled'), 'abort rejects editScene');
    assert(
      calls.length === 1 && calls[0].terminated === 1 && loads.length === 0,
      'aborted dry run terminates its worker and loads nothing',
    );
  }

  // 10. Stale precompiled models are never applied.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    const dry = await dryRunCompile(el, ANIMATED);
    await executeCompiled(el, WITH_LAMP, dry.compiled);
    assert(
      calls.length === 2 &&
        calls[1].script === WITH_LAMP &&
        loads.at(-1)?.__from === WITH_LAMP,
      'code mismatch recompiles the executed script',
    );

    calls.length = 0;
    const dry2 = await dryRunCompile(el, WITH_LAMP);
    el.sandboxLimits = {timeoutMs: 1234};
    await executeCompiled(el, WITH_LAMP, dry2.compiled);
    assert(calls.length === 2, 'changed sandbox limits invalidate the model');
    el.sandboxLimits = null;

    calls.length = 0;
    const dry2b = await dryRunCompile(el, WITH_LAMP);
    el.scriptKits = ['cad'];
    await executeCompiled(el, WITH_LAMP, dry2b.compiled);
    assert(calls.length === 2, 'changed kits invalidate the model');
    delete el.scriptKits;

    calls.length = 0;
    const dry2c = await dryRunCompile(el, WITH_LAMP);
    el.__tlTex.pack = new Map([['wood', {spec: {size: 4}, rgba: new Uint8Array(64)}]]);
    await executeCompiled(el, WITH_LAMP, dry2c.compiled);
    el.__tlTex.pack = new Map();
    assert(calls.length === 2, 'a changed texture pack invalidates the model');

    calls.length = 0;
    const dry3 = await dryRunCompile(el, WITH_LAMP);
    el.__tlPrecompiledScript = dry3.compiled;
    el.sandbox = 'iframe';
    await el.executeScript(WITH_LAMP);
    el.sandbox = 'worker';
    assert(
      calls.length === 2 && el.__tlPrecompiledScript === undefined,
      'script host ignores a stash compiled for another sandbox mode',
    );

    calls.length = 0;
    const dry4 = await dryRunCompile(el, WITH_LAMP);
    el.__tlPrecompiledScript = dry4.compiled;
    await el.executeScript(BASE);
    assert(
      calls.length === 2 && calls[1].script === BASE && loads.at(-1)?.__from === BASE,
      'script host ignores a stash for different code',
    );

    // Capability denied: nothing loads and the stash is dropped.
    calls.length = 0;
    const before = loads.length;
    const dry5 = await dryRunCompile(el, WITH_LAMP);
    el.denyScripts = true;
    let denied = false;
    try {
      await executeCompiled(el, WITH_LAMP, dry5.compiled);
    } catch {
      denied = true;
    }
    el.denyScripts = false;
    assert(
      denied && loads.length === before && el.__tlPrecompiledScript === undefined,
      'capability-denied executeScript applies nothing and drops the stash',
    );
  }

  // 11. Hosts without the precompiled path (custom executeScript) still work.
  {
    calls.length = 0;
    const {el} = hostElement();
    const executed: string[] = [];
    el.executeScript = (s: string) => {
      executed.push(s);
      return Promise.resolve();
    };
    const res = await editScene(el, 'spin it', {provider: provider([ANIMATED])});
    assert(res.applied && executed[0] === ANIMATED, 'custom executeScript is used');
    assert(
      el.__tlPrecompiledScript === undefined,
      'an unconsumed precompiled stash is dropped',
    );
  }

  // 12. compileFromImage: one compile per accepted candidate.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const res = await compileFromImage(el, png, {
      provider: provider([WITH_LAMP]),
    });
    assert(res.applied && !res.error, 'compileFromImage applies');
    assert(
      calls.length === 1,
      `compileFromImage compiles once (got ${calls.length})`,
    );
    assert(
      calls[0].options?.transferMode === 'structured',
      "compileFromImage dry run passes transferMode: 'structured'",
    );
    assert(
      loads.length === 1 && loads[0].__from === WITH_LAMP,
      'compileFromImage loads the precompiled model',
    );

    calls.length = 0;
    const res2 = await compileFromImage(el, png, {
      provider: provider([`${ANIMATED}/*fail*/`, ANIMATED]),
    });
    assert(res2.applied && res2.repairs === 1, 'compileFromImage repair accepted');
    assert(calls.length === 2, 'one compile per image candidate');

    calls.length = 0;
    const res3 = await compileFromImage(el, png, {
      provider: provider([ANIMATED]),
      dryRun: true,
    });
    assert(
      res3.applied && calls.length === 1 && calls[0].terminated === 1,
      'compileFromImage dryRun releases its worker',
    );

    calls.length = 0;
    el.failNextLoad = true;
    const prev = el.__tlAiSource;
    const res4 = await compileFromImage(el, png, {
      provider: provider([BASE]),
    });
    assert(
      !res4.applied && el.__tlAiSource === prev,
      'compileFromImage load failure rolls back',
    );
    await tick();
    await tick();

    // Visual turns render a copy; the live scene loads the untouched model.
    calls.length = 0;
    loads.length = 0;
    const seen: any[] = [];
    const res5 = await compileFromImage(el, png, {
      provider: provider([WITH_LAMP, WITH_LAMP]),
      visualTurns: 1,
      renderComparison: async (_code: string, model: any) => {
        seen.push(model);
        // A hostile renderer: mutate the JSON and detach the buffer.
        model.gltf.nodes.length = 0;
        structuredClone(model.bin, {transfer: [model.bin]});
        return 'data:image/png;base64,iVBORw0KGgo=';
      },
    });
    assert(res5.applied, 'compileFromImage with visualTurns applies');
    assert(
      calls.length === 1 && seen.length === 1,
      'visual turn renders the candidate once (unchanged reply: no recompile)',
    );
    assert(
      loads.length === 1 &&
        seen[0] !== loads[0] &&
        loads[0].gltf.nodes.length === 2 &&
        loads[0].bin.byteLength === 8,
      'the comparison renderer gets a copy; the live load is untouched',
    );
  }

  // 13. `cad` is a sandbox kit add-on.
  {
    const engine = 'https://cdn.example.com/dist/three-live.min.js';
    assert(
      getSandboxKitSrc('cad', engine) ===
        'https://cdn.example.com/dist/three-live-cad.min.js',
      "getSandboxKitSrc('cad') resolves three-live-cad.min.js next to the engine",
    );
    assert(
      JSON.stringify(parseSandboxKits(['all', 'cad'])) === '["all","cad"]',
      "parseSandboxKits(['all','cad']) keeps the cad add-on next to all",
    );

    // End to end through the real sandbox runner: capture the worker source.
    const g = globalThis as any;
    const prev = {
      Worker: g.Worker,
      Blob: g.Blob,
      createObjectURL: URL.createObjectURL,
      revokeObjectURL: URL.revokeObjectURL,
    };
    const sources: string[] = [];
    let workers = 0;
    g.Blob = class {
      constructor(parts: string[]) {
        sources.push(parts.join(''));
      }
    };
    URL.createObjectURL = () => 'blob:https://cdn.example.com/worker';
    URL.revokeObjectURL = () => {};
    g.Worker = class {
      onmessage: unknown = null;
      onerror: unknown = null;
      constructor() {
        workers++;
      }
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
      terminate() {}
    };
    setSandboxEngineSrc(engine);
    let lastHandle: any = null;
    const runKits = async (kits: string[]) => {
      let error = '';
      const handle = await authorScriptRunner
        .execute(
          BASE,
          'worker',
          {
            onModelReady: () => {},
            onError: (e: Error) => {
              error = e.message;
            },
          },
          {allowClientScripts: true, kits},
        )
        .catch((e: Error) => {
          error ||= e.message;
        });
      lastHandle = handle;
      (handle as any)?.terminate?.();
      return error;
    };
    try {
      const err = await runKits(['all', 'cad']);
      const src = sources.join('\n');
      assert(
        !err &&
          src.includes('https://cdn.example.com/dist/three-live-cad.min.js') &&
          src.includes('https://cdn.example.com/dist/three-live-kits.min.js'),
        "kits: ['all','cad'] loads three-live-kits.min.js and three-live-cad.min.js in the worker",
      );
      assert(
        lastHandle?.reportsDone === true,
        'the sandbox runner handle advertises onDone (DONE) support',
      );
      const before = workers;
      const unknown = await runKits(['all', 'rocketry']);
      assert(
        unknown.includes('Unknown domain kit "rocketry"') && workers === before,
        'an unknown kit still throws before spawning a worker',
      );
    } finally {
      g.Worker = prev.Worker;
      g.Blob = prev.Blob;
      URL.createObjectURL = prev.createObjectURL;
      URL.revokeObjectURL = prev.revokeObjectURL;
      setSandboxEngineSrc(null);
    }
  }

  // 11. Kits + strict limits + procedural-textures all reach the dry run intact,
  //     and the precompiled model is reused only while all three still match.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    el.scriptKits = ['architecture'];
    el.sandboxLimits = {profile: 'strict', timeoutMs: 1234};
    el.getAttribute = (n: string) => (n === 'procedural-textures' ? 'defer' : null);
    const dry = await dryRunCompile(el, WITH_LAMP);
    const o = calls[0]?.options ?? {};
    assert(
      JSON.stringify(o.kits) === '["architecture"]' &&
        o.limits?.timeoutMs === 1234 &&
        o.limits?.profile === 'strict' &&
        o.proceduralTextures === 'defer',
      'dry run receives kits, strict limits (timeoutMs) and procedural-textures',
    );
    await executeCompiled(el, WITH_LAMP, dry.compiled);
    assert(
      calls.length === 1 && loads.at(-1)?.__from === WITH_LAMP,
      'matching kits/limits/procedural mode reuse the precompiled model',
    );
    calls.length = 0;
    const dry2 = await dryRunCompile(el, WITH_LAMP);
    el.getAttribute = () => null;
    await executeCompiled(el, WITH_LAMP, dry2.compiled);
    assert(calls.length === 2, 'a changed procedural-textures mode invalidates the model');
    calls.length = 0;
    const dry3 = await dryRunCompile(el, WITH_LAMP);
    el.sandboxLimits = {profile: 'strict', timeoutMs: 999};
    await executeCompiled(el, WITH_LAMP, dry3.compiled);
    assert(calls.length === 2, 'changed limits (with kits set) invalidate the model');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
