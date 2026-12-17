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
// script, animated scenes keep their live worker, and the `cad` add-on is a
// sandbox kit.

import {ensureCapabilityChecker} from '../src/capabilities';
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
// Counting ScriptRunner: reports a structured model whose node names are the
// `name = '...'` assignments in the script; `/*fail*/` throws, `/*hang*/`
// never finishes, and scripts mentioning `animate` stream transforms.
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
    bin: new Uint8Array(0),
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
      }, 0);
    }
    return Promise.resolve({
      terminate() {
        call.terminated++;
      },
    });
  },
};

const BASE = `const roof = new THREE.Mesh(); roof.name = 'Roof'; scene.add(roof);`;
const WITH_LAMP = `${BASE}\nconst lamp = new THREE.Mesh(); lamp.name = 'Lantern'; scene.add(lamp);`;
const ANIMATED = `${WITH_LAMP}\nfunction animate(t) { lamp.rotation.y = t; }`;

/** A `<three-live>` stand-in wired to the real script host. */
function hostElement() {
  const loads: any[] = [];
  const transforms: any[] = [];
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
    holdNextLoad: null as null | ((release: () => void) => void),
    viewer: {
      updateMeshTransforms: (t: any) => transforms.push(t),
    },
    querySelector: (sel: string) =>
      sel.includes('text/three') ? {textContent: BASE} : null,
    getAttribute: () => null,
    getAttr: () => null,
    fireEvent: (type: string, detail: any) => events.push({type, detail}),
    showToast: () => {},
    emitError: () => {},
    checkCapability: () => true,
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
    loadModelWithLimits(model: any, _limits: any, current: AbortController) {
      return new Promise((resolve, reject) => {
        const finish = () => {
          if (current.signal.aborted) return reject(current.signal.reason);
          if (el.failNextLoad) {
            el.failNextLoad = false;
            return reject(new Error('viewer limits exceeded'));
          }
          loads.push(model);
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
  return {el, loads, transforms, events};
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
    const {el, loads} = hostElement();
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
      calls[0].terminated === 1 && el.scriptHandle === null,
      'static scenes release the dry-run worker',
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

  // 2. Animated scripts keep the live worker and stream transforms.
  {
    calls.length = 0;
    const {el, loads, transforms} = hostElement();
    const res = await editScene(el, 'spin the lantern', {
      provider: provider([ANIMATED]),
    });
    assert(res.applied, 'editScene applies an animated edit');
    assert(calls.length === 1, 'animated edit compiles once');
    assert(
      calls[0].terminated === 0 && el.scriptHandle !== null,
      'animated scenes keep the live dry-run worker as el.scriptHandle',
    );
    assert(loads.length === 1, 'animated model loaded once');
    calls[0].cb.onUpdateTransforms([{name: 'Lantern', rotation: [0, 1, 0, 0]}]);
    assert(
      transforms.length === 1 && transforms[0][0].name === 'Lantern',
      'live transforms from the kept worker reach the viewer',
    );
    el.beginLoad();
    assert(
      calls[0].terminated === 1,
      'the kept worker is terminated by the next load',
    );
    calls[0].cb.onUpdateTransforms([{name: 'Lantern'}]);
    assert(transforms.length === 1, 'no transforms after the worker is released');
  }

  // 3. Repair turns: only the accepted candidate is loaded; one compile each.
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

  // 4. dryRun: validates (one compile) but never applies or keeps a worker.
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
      'dryRun releases a kept animated worker',
    );
    assert(el.__tlAiSource === undefined, 'dryRun leaves sceneSource untouched');
  }

  // 5. Load failure still rolls back to the previous scene.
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
      calls.length === 2 && calls[1].script === BASE && loads.at(-1)?.__from === BASE,
      'previous scene is recompiled and restored',
    );
    assert(!el.__tlAiHistory?.length, 'failed edit is not pushed to history');
  }

  // 6. A load superseded mid-commit rejects and rolls back.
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

  // 7. Abort during the dry run terminates the worker; nothing loads.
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
      calls.length === 1 && calls[0].terminated >= 1 && loads.length === 0,
      'aborted dry run terminates its worker and loads nothing',
    );
  }

  // 8. Stale precompiled models are never applied.
  {
    calls.length = 0;
    const {el, loads} = hostElement();
    const dry = await dryRunCompile(el, ANIMATED);
    await executeCompiled(el, WITH_LAMP, dry.compiled);
    assert(
      calls.length === 2 && calls[1].script === WITH_LAMP,
      'code mismatch recompiles the executed script',
    );
    assert(
      calls[0].terminated === 1 && loads.at(-1)?.__from === WITH_LAMP,
      'mismatched precompiled worker is released, fresh model loaded',
    );

    calls.length = 0;
    const dry2 = await dryRunCompile(el, ANIMATED);
    el.sandboxLimits = {timeoutMs: 1234};
    await executeCompiled(el, ANIMATED, dry2.compiled);
    assert(
      calls.length === 2 &&
        calls[1].script === ANIMATED &&
        calls[0].terminated === 1,
      'changed sandbox limits invalidate (and release) the precompiled model',
    );
    el.sandboxLimits = null;

    calls.length = 0;
    const dry2b = await dryRunCompile(el, ANIMATED);
    el.scriptKits = ['cad'];
    await executeCompiled(el, ANIMATED, dry2b.compiled);
    assert(
      calls.length === 2 && calls[0].terminated === 1,
      'changed kits invalidate (and release) the precompiled model',
    );
    delete el.scriptKits;

    calls.length = 0;
    const dry2c = await dryRunCompile(el, ANIMATED);
    el.__tlTex.pack = new Map([['wood', {spec: {size: 4}, rgba: new Uint8Array(64)}]]);
    await executeCompiled(el, ANIMATED, dry2c.compiled);
    el.__tlTex.pack = new Map();
    assert(
      calls.length === 2 && calls[0].terminated === 1,
      'a changed texture pack invalidates (and releases) the precompiled model',
    );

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
  }

  // 9. Hosts without the precompiled path (custom executeScript) still work.
  {
    calls.length = 0;
    const {el} = hostElement();
    const executed: string[] = [];
    el.executeScript = (s: string) => {
      executed.push(s);
      return Promise.resolve();
    };
    aiPlugin.onElementConnected!(el); // no-op (already installed)
    const res = await editScene(el, 'spin it', {provider: provider([ANIMATED])});
    assert(res.applied && executed[0] === ANIMATED, 'custom executeScript is used');
    assert(
      calls[0].terminated === 1 && el.__tlPrecompiledScript === undefined,
      'unconsumed precompiled stash is released',
    );
  }

  // 10. compileFromImage: one compile per accepted candidate.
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
    assert(
      calls[1].terminated === 0 && el.scriptHandle !== null,
      'animated image scene keeps its live worker',
    );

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
  }

  // 11. `cad` is a sandbox kit add-on.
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

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
