/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Script execution & sandbox-limits host for `ThreeLiveElement`,
 * installed via `getSharedRegistry().scriptHost` by `three-author`, `three-live`,
 * and `three-live-full`. Keeps `security-limits.ts` profile tables, script
 * capability/runner plumbing, and verbose SecurityError strings out of the lean
 * `three-live-viewer` bundle while preserving seamless late-load upgrades.
 */

import {SANDBOX_HOST_SCENE_LIMITS, type GLBData} from './glb-utils';
import {
  CLIENT_SCRIPTS_DISABLED_ERROR,
  CLIENT_SCRIPTS_DISABLED_TOAST,
} from './messages';
import {
  getSharedRegistry,
  registerPlugin,
  type PrecompiledScript,
  type ScriptElementHost,
} from './plugin';
import {
  resolveSandboxLimits,
  type SandboxLimits,
  type SandboxLimitsInput,
} from './security-limits';
import {applyMeshTransforms} from './view-xr-hosts';

// tslint:disable:no-any Element internal coordination via shared registry host.

/**
 * Tracks objects produced by `resolveSandboxLimits` so pre-load raw strings,
 * partial overrides, or caller-frozen invalid objects are ALWAYS validated and
 * resolved once `scriptHost` registers (never trusted via `Object.isFrozen`).
 */
const validatedSandboxLimits = /*#__PURE__*/ new WeakSet<object>();

function resolveAndTrackLimits(
  value: SandboxLimitsInput,
): Readonly<SandboxLimits> {
  if (
    value !== null &&
    typeof value === 'object' &&
    validatedSandboxLimits.has(value)
  ) {
    return value as Readonly<SandboxLimits>;
  }
  const resolved = resolveSandboxLimits(value);
  validatedSandboxLimits.add(resolved);
  return resolved;
}

function getEffectiveLimits(el: any): Readonly<SandboxLimits> | null {
  if (el._sandboxLimits !== null && el._sandboxLimits !== undefined) {
    const resolved = resolveAndTrackLimits(el._sandboxLimits);
    el._sandboxLimits = resolved;
    return resolved;
  }
  const reg = getSharedRegistry();
  if (reg.sandboxLimits !== null && reg.sandboxLimits !== undefined) {
    const resolved = resolveAndTrackLimits(reg.sandboxLimits);
    reg.sandboxLimits = resolved;
    return resolved;
  }
  return null;
}

function getScriptKits(el: any): string[] {
  const raw = el.getAttr?.('kits');
  if (!raw) return [];
  const out: string[] = [];
  for (const part of String(raw).split(/[\s,]+/)) {
    const name = part.trim().toLowerCase();
    if (name && out.indexOf(name) === -1) out.push(name);
  }
  return out;
}

function runWithScriptRunner(
  el: any,
  invokeRunner: (runner: any, callbacks: any) => Promise<any>,
): Promise<ArrayBuffer | GLBData | void> {
  const runner = getSharedRegistry().scriptRunner;
  if (!runner) {
    const error = new Error(
      'Script execution requires "three-live/full" or registerScriptRunner().',
    );
    el.showToast(error.message);
    el.emitError(error, 'script');
    return Promise.reject(error);
  }

  let hostLimits: Readonly<SandboxLimits>;
  try {
    hostLimits = getEffectiveLimits(el) ?? SANDBOX_HOST_SCENE_LIMITS;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    el.showToast(error.message);
    el.emitError(error, 'security');
    return Promise.reject(error);
  }

  const current = el.beginLoad();
  const active = () => !current.signal.aborted;
  return el.trackLoad(
    new Promise<ArrayBuffer | GLBData | void>((resolve, reject) => {
      const abort = () => reject(current.signal.reason);
      current.signal.addEventListener('abort', abort, {once: true});
      if (!active()) {
        abort();
        return;
      }
      const callbacks = {
        onModelReady: (model: any) => {
          el.loadModelWithLimits(model, hostLimits, current).then(
            (loaded: any) => resolve(loaded ?? model),
            reject,
          );
        },
        onUpdateTransforms: (transforms: any) => {
          if (!active() || !el.viewer) return;
          if (typeof el.viewer.updateMeshTransforms === 'function') {
            el.viewer.updateMeshTransforms(transforms);
          } else {
            applyMeshTransforms(el.viewer, transforms);
          }
        },
        onError: (error: Error) => {
          if (!active()) return;
          el.showToast(error.message);
          el.emitError(error, 'script');
          reject(error);
        },
        onToast: (message: string) => {
          if (active()) el.showToast(message);
        },
      };
      invokeRunner(runner, callbacks).then(
        (handle) => {
          if (active()) el.scriptHandle = handle || null;
          else handle?.terminate();
        },
        (error) => {
          if (active()) callbacks.onError?.(error);
        },
      );
    }),
  );
}

const scriptHostImpl: ScriptElementHost = {
  resolveLimits(value: SandboxLimitsInput): Readonly<SandboxLimits> {
    return resolveAndTrackLimits(value);
  },

  scriptKits(el: any): string[] {
    return getScriptKits(el);
  },

  loadScriptFromSrc(el: any, src: string): Promise<ArrayBuffer | GLBData | void> {
    if (!el.checkCapability('scripts', 'scriptSrc')) {
      const error = new Error(CLIENT_SCRIPTS_DISABLED_ERROR);
      el.emitError(error, 'security');
      return Promise.reject(error);
    }
    if (!el.checkCapability('remote_content', 'scriptSrc', {url: src})) {
      const safeSrc =
        getSharedRegistry().sanitizeDiagnosticUrl?.(src) ??
        String(src).split(/[?#]/)[0];
      const error = new Error(
        `Capability 'remote_content' or 'network' denied for script-src "${safeSrc}".`,
      );
      el.emitError(error, 'security');
      return Promise.reject(error);
    }
    return runWithScriptRunner(el, (runner, callbacks) => {
      if (typeof runner.executeUrl !== 'function') {
        const error = new Error(
          'Registered ScriptRunner does not support executeUrl() for server-generated scripts.',
        );
        callbacks.onError?.(error);
        return Promise.reject(error);
      }
      const kits = getScriptKits(el);
      const limits = getEffectiveLimits(el);
      return runner.executeUrl(src, el.sandbox, callbacks, {
        ...(kits.length > 0 ? {kits} : {}),
        ...(limits ? {limits} : {}),
        transferMode: 'structured',
        ...proceduralTexturesOption(el),
      });
    });
  },

  executeScript(el: any, script: string): Promise<ArrayBuffer | GLBData | void> {
    if (!getSharedRegistry().scriptRunner) {
      return runWithScriptRunner(el, () => Promise.resolve());
    }
    if (!el.checkCapability('scripts', 'executeScript')) {
      const error = new Error(CLIENT_SCRIPTS_DISABLED_ERROR);
      el.showToast(CLIENT_SCRIPTS_DISABLED_TOAST);
      el.emitError(error, 'security');
      return Promise.reject(error);
    }
    let limits: Readonly<SandboxLimits> | null;
    try {
      limits = getEffectiveLimits(el);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      el.showToast(error.message);
      el.emitError(error, 'security');
      return Promise.reject(error);
    }
    const precompiled = takePrecompiled(el, script);
    if (precompiled) {
      return runWithScriptRunner(el, (_runner, callbacks) => {
        callbacks.onModelReady(precompiled.model);
        return Promise.resolve();
      });
    }
    return runWithScriptRunner(el, (runner, callbacks) =>
      runner.execute(script, el.sandbox, callbacks, {
        allowClientScripts: true,
        kits: getScriptKits(el),
        ...(limits ? {limits} : {}),
        transferMode: 'structured',
        ...proceduralTexturesOption(el),
      }),
    );
  },
};

/**
 * `procedural-textures="defer"`: zero-rasterize presets in the sandbox; the
 * viewer's procedural host hydrates them bit-identically.
 */
function proceduralTexturesOption(el: any): {
  proceduralTextures?: 'defer';
  presetCache?: any;
} {
  return {
    ...(el.getAttribute?.('procedural-textures') === 'defer'
      ? {proceduralTextures: 'defer' as const}
      : {}),
    // Element-scoped preset pixel cache (fresh worker per run; data only).
    presetCache: getElementPresetCache(el),
  };
}

/**
 * Consumes the one-shot `__tlPrecompiledScript` stash. Returns it only when it
 * was compiled from exactly `script` in the element's current sandbox mode, so
 * a stale model is never applied.
 */
function takePrecompiled(el: any, script: string): PrecompiledScript | null {
  const pre: PrecompiledScript | undefined = el.__tlPrecompiledScript;
  el.__tlPrecompiledScript = undefined;
  return pre &&
    pre.code === script &&
    pre.model != null &&
    (pre.sandbox ?? 'worker') === (el.sandbox ?? 'worker')
    ? pre
    : null;
}

declare const ENABLE_SANDBOX_HOST: boolean | undefined;

/**
 * Returns the element-scoped procedural preset pixel cache (default on;
 * `procedural-cache="off"` opts out), created by the sandbox runner bundle.
 */
export function getElementPresetCache(el: any): unknown {
  if (typeof ENABLE_SANDBOX_HOST !== 'undefined' && !ENABLE_SANDBOX_HOST) {
    return null;
  } else {
    if (!el || el.getAttribute?.('procedural-cache') === 'off') return null;
    const make = (getSharedRegistry() as {createProceduralPresetCache?: () => unknown})
      .createProceduralPresetCache;
    if (!el.__tlPresetCache && typeof make === 'function') el.__tlPresetCache = make();
    return el.__tlPresetCache ?? null;
  }
}

/** `<three-live>.clearProceduralCache()` (installed with the script host). */
function clearProceduralCache(this: any): void {
  this.__tlPresetCache?.clear();
}

export function installScriptHost(): void {
  const reg = getSharedRegistry();
  if (typeof ENABLE_SANDBOX_HOST === 'undefined' || ENABLE_SANDBOX_HOST) {
    (reg as {elementPresetCache?: unknown}).elementPresetCache ??= getElementPresetCache;
    // Element-scoped preset caches: public clear method + deferred drop on
    // disconnect (microtask preserves cache across synchronous DOM reparenting),
    // kept out of the lean viewer and worker-only/compiler bundles.
    registerPlugin({
      name: 'procedural-preset-cache',
      elementProperties: {
        clearProceduralCache: {value: clearProceduralCache, configurable: true, writable: true},
      },
      onElementDisconnected: (el: any) => {
        if (!el?.__tlPresetCache) return;
        queueMicrotask(() => {
          if (!el.isConnected) el.__tlPresetCache?.clear();
        });
      },
    });
  }
  if (!reg.scriptHost) {
    reg.scriptHost = scriptHostImpl;
  }
}
