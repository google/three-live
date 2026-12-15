/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Unit tests for P0.4: per-element trusted-host `el.sandboxLimits`
 * JS property on `<three-live>` (never exposed as an HTML attribute, falling
 * back to `ThreeLiveElement.sandboxLimits` and strict defaults).
 */

import * as assert from 'assert';

import {
  getSharedRegistry,
  type ScriptExecutionCallbacks,
  type ScriptExecutionOptions,
  type ScriptRunner,
} from '../src/plugin';
import {installScriptHost} from '../src/script-host';
import {resolveSandboxLimits} from '../src/security-limits';
import {ThreeLiveElement} from '../src/three-live-element';

installScriptHost();

const WEB_LIMITS = resolveSandboxLimits('web');
const STUDIO_LIMITS = resolveSandboxLimits('studio');

let passed = 0;

function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve(fn()).then(() => {
    passed++;
    console.log(`  ✓ ${name}`);
  });
}

// Minimal stub element instance invoking ThreeLiveElement prototype methods without DOM registration
function makeStubElement(attrs: Record<string, string> = {}): ThreeLiveElement {
  const el = Object.create(ThreeLiveElement.prototype) as ThreeLiveElement;
  // tslint:disable-next-line:no-any
  const anyEl = el as any;
  anyEl._sandboxLimits = null;
  anyEl.getAttr = (k: string) => (k in attrs ? attrs[k] : null);
  anyEl.getAttribute = (k: string) => (k in attrs ? attrs[k] : null);
  anyEl.setAttribute = (k: string, v: string) => {
    attrs[k] = String(v);
  };
  anyEl.removeAttribute = (k: string) => {
    delete attrs[k];
  };
  anyEl.hasAttribute = (k: string) => k in attrs;
  anyEl.dispatchEvent = () => true;
  anyEl.showToast = () => {};
  anyEl.emitError = () => {};
  anyEl.loadModelWithLimits = async (model: unknown) => model;
  anyEl.loadCounter = 0;
  anyEl.activeLoadAbort = null;
  anyEl.scriptHandle = null;
  anyEl.checkCapability = () => true;
  return el;
}

async function main() {
  console.log('Running P0.4 per-element trusted-host sandboxLimits tests...');

  const reg = getSharedRegistry();
  const prevRunner = reg.scriptRunner;
  const prevStaticLimits = ThreeLiveElement.sandboxLimits;

  try {
    await test('el.sandboxLimits is JS-only (not in observedAttributes) and isolates per-instance overrides', () => {
      assert.ok(
        !ThreeLiveElement.observedAttributes.includes('sandbox-limits'),
        'sandbox-limits must NEVER be an observed HTML attribute',
      );
      ThreeLiveElement.sandboxLimits = null;
      const el1 = makeStubElement({'sandbox-limits': 'studio'});
      const el2 = makeStubElement();

      // Untrusted HTML attribute is completely ignored
      assert.strictEqual(el1.sandboxLimits, null);
      assert.strictEqual(el2.sandboxLimits, null);

      // Per-instance override on el1 does not affect el2 or static default
      el1.sandboxLimits = 'web';
      assert.strictEqual(el1.sandboxLimits?.maxVertices, WEB_LIMITS.maxVertices);
      assert.strictEqual(el2.sandboxLimits, null);
      assert.strictEqual(ThreeLiveElement.sandboxLimits, null);

      // Invalid profile fails closed without altering prior value
      assert.throws(() => {
        // tslint:disable-next-line:no-any
        el1.sandboxLimits = 'unlimited' as any;
      }, /SecurityError/);
      assert.throws(() => {
        el1.sandboxLimits = {maxVertices: -10};
      }, /SecurityError/);
      assert.strictEqual(el1.sandboxLimits?.maxVertices, WEB_LIMITS.maxVertices);

      // Resetting el1 to null restores fallback
      el1.sandboxLimits = null;
      assert.strictEqual(el1.sandboxLimits, null);
    });

    await test('executeScript and loadScriptFromSrc forward per-element limits with static fallback', async () => {
      const seenExecuteLimits: Array<number | undefined> = [];
      const seenUrlLimits: Array<number | undefined> = [];
      const mockRunner: ScriptRunner = {
        execute: async (
          _script: string,
          _sandbox: string,
          callbacks: ScriptExecutionCallbacks,
          options?: ScriptExecutionOptions,
        ) => {
          const resolved =
            options?.limits && typeof options.limits === 'object'
              ? options.limits.maxVertices
              : undefined;
          seenExecuteLimits.push(resolved);
          callbacks.onModelReady?.(new ArrayBuffer(8));
        },
        executeUrl: async (
          _url: string,
          _sandbox: string,
          callbacks: ScriptExecutionCallbacks,
          options?: ScriptExecutionOptions,
        ) => {
          const resolved =
            options?.limits && typeof options.limits === 'object'
              ? options.limits.maxVertices
              : undefined;
          seenUrlLimits.push(resolved);
          callbacks.onModelReady?.(new ArrayBuffer(8));
        },
      };
      reg.scriptRunner = mockRunner;

      ThreeLiveElement.sandboxLimits = 'web';
      const elStudio = makeStubElement();
      elStudio.sandboxLimits = 'studio';
      const elDefault = makeStubElement();

      // Per-element 'studio' overrides page-wide 'web'
      await elStudio.executeScript('scene.add(new THREE.Mesh());');
      await elStudio.loadScriptFromSrc('https://example.com/scene.js');

      // Element without per-instance override inherits page-wide 'web'
      await elDefault.executeScript('scene.add(new THREE.Mesh());');
      await elDefault.loadScriptFromSrc('https://example.com/scene.js');

      assert.deepStrictEqual(seenExecuteLimits, [
        STUDIO_LIMITS.maxVertices,
        WEB_LIMITS.maxVertices,
      ]);
      assert.deepStrictEqual(seenUrlLimits, [
        STUDIO_LIMITS.maxVertices,
        WEB_LIMITS.maxVertices,
      ]);
    });

    await test('connectedCallback upgrades pre-existing own sandboxLimits property cleanly', () => {
      const el = makeStubElement();
      // Simulate host JS setting el.sandboxLimits before customElements.define upgrade
      Object.defineProperty(el, 'sandboxLimits', {
        value: 'web',
        writable: true,
        enumerable: true,
        configurable: true,
      });
      assert.strictEqual(Object.prototype.hasOwnProperty.call(el, 'sandboxLimits'), true);
      el.connectedCallback();
      assert.strictEqual(Object.prototype.hasOwnProperty.call(el, 'sandboxLimits'), false);
      assert.strictEqual(el.sandboxLimits?.maxVertices, WEB_LIMITS.maxVertices);
    });

    await test('pre-load sandboxLimits (before scriptHost registers) resolve & validate fail-closed once scriptHost loads', async () => {
      const savedHost = reg.scriptHost;
      const seenLimits: Array<Readonly<{maxMeshes: number; maxVertices: number; maxTextures: number}>> = [];
      try {
        delete reg.scriptHost;
        ThreeLiveElement.sandboxLimits = 'studio';
        const elStr = makeStubElement();
        elStr.sandboxLimits = 'studio';
        const elPartial = makeStubElement();
        elPartial.sandboxLimits = {maxMeshes: 5000};
        const elBad = makeStubElement();
        // Caller-frozen invalid object must NOT bypass validation via Object.isFrozen.
        elBad.sandboxLimits = Object.freeze({maxMeshes: -1}) as unknown as typeof STUDIO_LIMITS;

        // Now late-load scriptHost (simulating three-live-viewer -> three-live/full)
        installScriptHost();
        reg.scriptRunner = {
          async execute(_s, _m, cbs, opts) {
            if (opts?.limits) {
              seenLimits.push(opts.limits as unknown as {maxMeshes: number; maxVertices: number; maxTextures: number});
            }
            cbs.onModelReady?.({gltf: {asset: {version: '2.0'}}, bin: new ArrayBuffer(0)});
          },
        } as ScriptRunner;

        // Static & instance getters resolve raw pre-load values into full frozen SandboxLimits
        assert.strictEqual(ThreeLiveElement.sandboxLimits?.maxVertices, STUDIO_LIMITS.maxVertices);
        assert.strictEqual(elStr.sandboxLimits?.maxMeshes, STUDIO_LIMITS.maxMeshes);
        assert.strictEqual(elPartial.sandboxLimits?.maxMeshes, 5000);
        assert.strictEqual(typeof elPartial.sandboxLimits?.maxVertices, 'number');
        assert.strictEqual(typeof elPartial.sandboxLimits?.maxTextures, 'number');

        await elStr.executeScript('scene.add(new THREE.Mesh());');
        await elPartial.executeScript('scene.add(new THREE.Mesh());');
        assert.strictEqual(seenLimits.length, 2);
        assert.strictEqual(seenLimits[0].maxVertices, STUDIO_LIMITS.maxVertices);
        assert.strictEqual(seenLimits[1].maxMeshes, 5000);
        assert.ok(seenLimits[1].maxVertices > 0 && seenLimits[1].maxTextures > 0);

        // Pre-load invalid frozen limits must throw on getter AND reject executeScript
        assert.throws(() => elBad.sandboxLimits, /SecurityError|positive|finite|maxMeshes/i);
        await assert.rejects(
          () => elBad.executeScript('scene.add(new THREE.Mesh());'),
          /SecurityError|positive|finite|maxMeshes/i,
        );
      } finally {
        reg.scriptHost = savedHost;
      }
    });
  } finally {
    reg.scriptRunner = prevRunner;
    ThreeLiveElement.sandboxLimits = prevStaticLimits;
  }

  console.log(`All ${passed} P0.4 trusted-host limits tests passed!`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
