/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Standalone Hosted Compiler Bundle (`ThreeEngine`) for embedding
 * Three-Live scene compilation, USDZ transcoding, and AI scene-editing protocol
 * operations inside a host application's single JavaScript engine (Boa, QuickJS,
 * JavaScriptCore, V8) with optional `three_live_kernels` C-ABI accelerators.
 */

// 1. Install UTF-8 & host polyfills BEFORE importing `three-author`.
import {SHARED_REGISTRY_KEY} from './brand';
import {
  allocateHostedPackToken,
  executeAiProtocolCall,
  getHostedDefaultTexturePack,
  type HostedPackEntry,
  type HostedSceneEvalOutcome,
  type HostedTextureLookup,
} from './ai-protocol';
import {
  getSimTimeMs,
  markCallbackRandomUsed,
  resetCompilerState,
  resolveActiveScene,
  setCapturedAnimateSource,
  setSimTimeMs,
} from './compiler-state';
import {extractAnimateSourceFromScript} from './animate-to-interactivity';
import {
  getInternalHost,
  installCompilerPolyfills,
  pureJsUtf8Decode,
  pureJsUtf8Encode,
  setInternalHostGetter,
  type ThreeLiveHostContractV1,
} from './compiler-polyfills';
import {
  getProceduralRunState,
  getSharedRegistry,
  registerPlugin as rawRegisterPlugin,
  type ThreeLivePlugin,
} from './plugin';
import {
  DEFAULT_SELECT_CAMERA,
  type SelectRawEntry,
} from './plugins/ai-select-match';
import {bakeUsdzMeshesAO, installAOBakerExtension} from './ao-baker';
import {installCadExtension} from './plugins/cad';
import {installIKExtension} from './plugins/ik';
import {installLodExtension} from './plugins/lod';
import {installProceduralExtension} from './plugins/procedural';
import THREE, {
  applyPendingCompilerExtensions as rawApplyPendingCompilerExtensions,
  clearAuthorWarnings,
  type CompilerExtensionInstaller,
  PerspectiveCamera,
  registerCompilerExtension as rawRegisterCompilerExtension,
  Scene,
} from './three-author';
import {
  type ConvertAnimOptions,
  type USDZOptions,
  generateUSDZ as rawGenerateUSDZ,
  glbToUSDZ as rawGlbToUSDZ,
  sceneToCanvas3D,
  sceneToGLB,
  sceneToUSDZ,
} from './three-convert';
import {
  configureSecurityLimits,
  securityLimits,
  type RuntimeSecurityLimits,
} from './security-limits';
import {installTslExtension} from './tsl/author';
import {bakeTslFallbackPbr} from './tsl/bake';
import {compileGlslToTsl} from './tsl/from-glsl';
import {serializeTslToUsda} from './tsl/usdz';
import {installUsdzAnimExt} from './usdz-anim-ext';
import {registerSimTraitSchema} from './xr-sim-schema';
import {registerXRTraitSerializer} from './xr-trait-schema';

export * from './three-author';
export {
  installCompilerPolyfills,
  pureJsUtf8Decode,
  pureJsUtf8Encode,
  type ThreeLiveHostContractV1,
};

const maxSandboxStringLen = () =>
  Math.max(4 * 1024 * 1024, Math.floor(securityLimits.maxHeapBytes / 4));

/** Supported `globalThis.__three_live_host__` contract version. */
export const HOST_CONTRACT_VERSION = 1;

installCompilerPolyfills();

const origJsonParse = JSON.parse;
const OrigTextEncoder = TextEncoder;

// Private reference to `Function` used strictly to parse-validate standalone
// `FunctionBody` syntax (never invoked to execute code), plus a separate
// execution reference cleared when `installSandboxHardening({disableSyncCompile: true})`
// is set.
const syntaxValidatorFn: FunctionConstructor = Function;
let capturedFunction: FunctionConstructor | null = Function;
let capturedHost: ThreeLiveHostContractV1 | undefined;
let inUserScriptExecution = false;
let sandboxHardened = false;

interface ScopedPackState {
  readonly pack: Map<string, HostedPackEntry> | null;
  readonly token: number;
  readonly lookupsOut: HostedTextureLookup[] | null;
  readonly seenKeys: Set<string>;
}

let scopedPackState: ScopedPackState | null = null;

// tslint:disable-next-line:no-any
const g = globalThis as Record<string, any>;
// Bootstrap host-only limits setter: captured by the trusted host runtime (Boa / Node)
// before calling `installSandboxHardening()`, which deletes and permanently locks this slot
// off `globalThis` so user scripts cannot raise their own quotas.
g['__three_live_set_limits__'] = (overrides?: Partial<RuntimeSecurityLimits>) => {
  assertNotInUserScript('__three_live_set_limits__');
  configureSecurityLimits(overrides);
};

// Bootstrap host-only isolated-script prep hook (captured & locked off globalThis before
// hardening). Lets native Rust hosts validate delimiter balance, extract `animate` source,
// and IIFE-wrap directly on UTF-8 bytes without copying large scripts into JS or double-parsing.
g['__three_live_prepare_isolated__'] = (
  byteLen: number,
  animateSrc: string | null,
): void => {
  assertNotInUserScript('__three_live_prepare_isolated__');
  if (
    typeof byteLen !== 'number' ||
    !Number.isFinite(byteLen) ||
    byteLen < 0 ||
    byteLen > securityLimits.maxScriptBytes
  ) {
    throw new Error(
      `Script length (${byteLen} bytes) exceeds SECURITY_3D_MAX_SCRIPT_BYTES (${securityLimits.maxScriptBytes})`,
    );
  }
  getHost()?.charge?.(byteLen);
  setSimTimeMs(0);
  setCapturedAnimateSource(typeof animateSrc === 'string' ? animateSrc : null);
};

function getHost(): ThreeLiveHostContractV1 | undefined {
  return capturedHost ?? getInternalHost();
}

let setDeferredNativeAOImpl: ((enabled: boolean) => void) | null = null;
let takeDeferredNativeAOImpl: (() => Record<string, unknown> | null) | null =
  null;
// Bootstrap host-only deferred AO hooks: captured by trusted host runtimes (Node)
// before calling `installSandboxHardening()`, which deletes and permanently locks them.
g['__three_live_set_deferred_ao__'] = (enabled: boolean) => {
  assertNotInUserScript('__three_live_set_deferred_ao__');
  setDeferredNativeAOImpl?.(Boolean(enabled));
};
g['__three_live_take_deferred_ao__'] = () => {
  assertNotInUserScript('__three_live_take_deferred_ao__');
  return takeDeferredNativeAOImpl ? takeDeferredNativeAOImpl() : null;
};
// Bootstrap host-only procedural texture mode hook: `'defer'` makes
// `THREE.ProceduralTexture.*` skip full-res rasterization (lazy pixels + coarse
// fallback averages) for `--procedural-textures defer` compiles.
g['__three_live_set_procedural_textures__'] = (mode: unknown) => {
  assertNotInUserScript('__three_live_set_procedural_textures__');
  const st = getProceduralRunState();
  if (st) st.proceduralTexturesMode = mode === 'defer' ? 'defer' : 'embed';
};

let hardenLazyNamespace: ((val: unknown) => void) | null = null;
const lazyLoadedBeforeHardening: unknown[] = [];
// Bootstrap host-only lazy domain kit registrar: installs enumerable getters on
// `sharedRegistry.authorNamespace[nsName]` backed by a private host loader callable
// (never exposed on `globalThis`). Deleted and locked off `globalThis` during
// `installSandboxHardening()`.
g['__three_live_register_lazy_kit__'] = (
  nsName: string,
  pluginName: string,
  loaderFn: (name: string) => unknown,
) => {
  assertNotInUserScript('__three_live_register_lazy_kit__');
  if (sandboxHardened) {
    throw new Error(
      '__three_live_register_lazy_kit__: cannot register after installSandboxHardening()',
    );
  }
  const safeNs = validateExtensionName(
    nsName,
    '__three_live_register_lazy_kit__',
  );
  const safePlugin = validateExtensionName(
    pluginName,
    '__three_live_register_lazy_kit__',
  );
  if (typeof loaderFn !== 'function') {
    throw new TypeError(
      '__three_live_register_lazy_kit__: loader must be a function',
    );
  }
  // tslint:disable-next-line:no-any
  const reg = getSharedRegistry() as Record<string, any>;
  if (!reg['authorNamespace']) reg['authorNamespace'] = {};
  const authNs = reg['authorNamespace'] as Record<string, unknown>;
  let loaded = false;
  let loading = false;
  let cached: unknown = undefined;
  let activeLoader: ((name: string) => unknown) | null = loaderFn;
  Object.defineProperty(authNs, safeNs, {
    enumerable: true,
    // Locked non-configurable by `Object.freeze(authNs)` during sandbox hardening.
    configurable: true,
    get() {
      if (loaded) return cached;
      if (loading) {
        throw new Error(
          `Circular lazy domain kit initialization for 'THREE.${safeNs}'`,
        );
      }
      loading = true;
      try {
        const installer = activeLoader!(safeNs);
        if (typeof installer !== 'function') {
          throw new TypeError(
            `Lazy domain kit '${safeNs}' did not return an installer function`,
          );
        }
        const captured: Record<string, unknown> = Object.create(null);
        let installing = true;
        // Proxy fresh null-prototype backing targets (not frozen `authNs`/`reg`) to
        // satisfy ES2020 Proxy invariants while routing cross-kit reads (e.g.
        // `Furniture` -> `reg.authorNamespace.Interior`) through the real lazy getters.
        const authNsView = new Proxy(Object.create(null), {
          get(_t, prop) {
            if (prop === safeNs) return undefined;
            if (typeof prop === 'string' && prop in captured) {
              return captured[prop];
            }
            return Reflect.get(authNs, prop);
          },
          has(_t, prop) {
            if (prop === safeNs) return false;
            if (typeof prop === 'string' && prop in captured) return true;
            return Reflect.has(authNs, prop);
          },
          set(_t, prop, value) {
            if (installing && typeof prop === 'string') {
              captured[prop] = value;
            }
            return true;
          },
          defineProperty(_t, prop, desc) {
            if (installing && typeof prop === 'string' && 'value' in desc) {
              captured[prop] = desc.value;
            }
            return true;
          },
        });
        const regView = new Proxy(Object.create(null), {
          get(_t, prop) {
            if (prop === 'authorNamespace') return authNsView;
            return Reflect.get(reg, prop);
          },
          has(_t, prop) {
            return prop === 'authorNamespace' || Reflect.has(reg, prop);
          },
          set(_t, prop, value) {
            if (
              installing &&
              prop === 'authorNamespace' &&
              value &&
              typeof value === 'object'
            ) {
              Object.assign(captured, value);
            }
            return true;
          },
        });
        let exported: unknown;
        try {
          exported = (installer as (t: unknown, r: unknown) => unknown)(
            THREE,
            regView,
          );
        } finally {
          installing = false;
        }
        const ns =
          safeNs in captured
            ? captured[safeNs]
            : exported && typeof exported === 'object'
              ? (exported as Record<string, unknown>)[safeNs]
              : undefined;
        if (hardenLazyNamespace) {
          hardenLazyNamespace(ns);
        } else if (ns !== undefined) {
          lazyLoadedBeforeHardening.push(ns);
        }
        cached = ns;
        loaded = true;
        activeLoader = null;
        return ns;
      } finally {
        loading = false;
      }
    },
  });
  if (!registeredExtensionNames.includes(safePlugin)) {
    registeredExtensionNames.push(safePlugin);
  }
};

const virtualDateCtors = new WeakSet<object>();
/** The host `Date` constructor replaced by `installVirtualDateCtor()`. */
let hostDateCtor: DateConstructor | null = null;

/**
 * Installs `now` on both the virtual `Date` wrapper and the host constructor
 * it wraps (still reachable via `Object.getPrototypeOf(new Date())` paths),
 * so no script-visible `Date.now` reads the wall clock while baking.
 */
function setVirtualDateNow(now: () => number): void {
  try {
    (g['Date'] as DateConstructor).now = now;
  } catch {}
  if (hostDateCtor && hostDateCtor !== g['Date']) {
    try {
      hostDateCtor.now = now;
    } catch {}
  }
}

/**
 * Replaces the global `Date` constructor with a wrapper whose zero-argument
 * construction (`new Date()`) and plain call (`Date()`) read the current
 * `Date.now()` (the virtual sim clock while baking), so clock-driven scripts
 * bake deterministically. Explicit-argument construction, `Date.parse`,
 * `Date.UTC`, `instanceof Date`, and the shared prototype are unchanged.
 */
function installVirtualDateCtor(): void {
  const cur = g['Date'] as DateConstructor | undefined;
  if (typeof cur !== 'function' || virtualDateCtors.has(cur)) return;
  const OrigDate = cur;
  // tslint:disable-next-line:no-any Constructor shim mirroring DateConstructor.
  const VirtualDate: any = function (this: unknown, ...args: unknown[]) {
    if (new.target === undefined) {
      return new OrigDate(VirtualDate.now()).toString();
    }
    const d =
      args.length === 0
        ? new OrigDate(VirtualDate.now())
        : // tslint:disable-next-line:no-any Forward any Date constructor arity.
          new (OrigDate as any)(...args);
    if (new.target !== VirtualDate) Object.setPrototypeOf(d, new.target.prototype);
    return d;
  };
  try {
    Object.defineProperty(VirtualDate, 'prototype', {value: OrigDate.prototype});
    Object.defineProperty(VirtualDate, 'name', {value: 'Date'});
    Object.defineProperty(VirtualDate, 'length', {value: 7});
    VirtualDate.now = OrigDate.now;
    VirtualDate.parse = OrigDate.parse;
    VirtualDate.UTC = OrigDate.UTC;
    // `new Date().constructor` must be the wrapper (identity with `Date`,
    // and no path back to the host constructor's real clock).
    Object.defineProperty(OrigDate.prototype, 'constructor', {
      value: VirtualDate,
      writable: true,
      configurable: true,
      enumerable: false,
    });
    virtualDateCtors.add(VirtualDate);
    hostDateCtor = OrigDate;
    g['Date'] = VirtualDate;
  } catch {}
}

function ensureHostedAuthorGlobals(): void {
  if (typeof g['THREE'] === 'undefined') {
    g['THREE'] = THREE;
  }
  const reg = getSharedRegistry() as {
    tslUsdzSerializer?: unknown;
    canonicalTextureSpec?: (
      o: unknown,
    ) => {key: string; prompt: string; size: number; seed: number} | null;
    deriveTextureMaps?: (
      albedo: Uint8Array,
      size: number,
      normalStrength: number,
      roughness: number,
      metalness: number,
    ) => readonly [Uint8Array, Uint8Array];
  };

  const aoExt = installAOBakerExtension(THREE, getSharedRegistry());
  setDeferredNativeAOImpl = aoExt.setDeferredNativeAO;
  takeDeferredNativeAOImpl = aoExt.takeDeferredNativeAO;
  getSharedRegistry().bakeUsdzMeshesAO = bakeUsdzMeshesAO;
  installUsdzAnimExt();

  if (typeof g['__three_live_reset_scene__'] !== 'function') {
    const sharedReg = getSharedRegistry();
    registerXRTraitSerializer();
    registerSimTraitSchema();
    installCadExtension(THREE, sharedReg);
    installIKExtension(THREE, sharedReg);
    installLodExtension(THREE, sharedReg);
    installProceduralExtension(THREE, sharedReg);
    installTslExtension(THREE, sharedReg);
    sharedReg.tslUsdzSerializer = serializeTslToUsda;
    sharedReg.glslToTsl = compileGlslToTsl;
    sharedReg.tslPbrBaker = bakeTslFallbackPbr;
    // Domain kits (Layer 4) are NOT statically bundled here; replay any kit or
    // custom extension registered before `ensureHostedAuthorGlobals()`.
    rawApplyPendingCompilerExtensions();

    const resetFn = () => {
      clearAuthorWarnings();
      takeDeferredNativeAOImpl?.();
      resetCompilerState();
      // New procedural run epoch: warm VMs keep the private preset pixel memo but
      // never hand a previous script's (mutable) Texture objects to the next one.
      const pr = getProceduralRunState();
      if (pr) {
        pr.proceduralRunEpoch++;
        pr.retainPixels = true;
      }
      delete g['animate'];
      delete g['__three_live_animate_takes_dt__'];
      const cam = new PerspectiveCamera(45, 1, 0.1, 1000);
      cam.position.set(0, 2, 5);
      g['scene'] = new Scene();
      g['camera'] = cam;
    };
    resetFn();
    Object.defineProperty(g, '__three_live_reset_scene__', {
      value: resetFn,
      writable: false,
      configurable: false,
    });
  }

  // Install virtual-clock-aware `Date.now` and `performance.now` backed by
  // closure-private `getSimTimeMs()` so both direct JS and hardened Boa/Node
  // compilers drive `Date.now()`, `performance.now()`, and `THREE.Clock`
  // deterministically during script evaluation and animation baking.
  const VIRTUAL_EPOCH_MS = 1700000000000;
  const origDateNow = Date.now.bind(Date);
  const virtualDateNow = Object.freeze(() => {
    const simMs = getSimTimeMs();
    return simMs !== null ? Math.floor(VIRTUAL_EPOCH_MS + simMs) : origDateNow();
  });
  installVirtualDateCtor();
  setVirtualDateNow(virtualDateNow);
  try {
    const origPerf = g['performance'] as {now?: () => number} | undefined;
    const origPerfNow =
      origPerf && typeof origPerf.now === 'function'
        ? origPerf.now.bind(origPerf)
        : () => origDateNow();
    const virtualPerfNow = Object.freeze(() => {
      const simMs = getSimTimeMs();
      return simMs !== null ? simMs : origPerfNow();
    });
    if (origPerf && typeof origPerf === 'object') {
      try {
        origPerf.now = virtualPerfNow;
      } catch {}
    } else {
      g['performance'] = {now: virtualPerfNow};
    }
  } catch {}

  // Install closure-backed texture-pack dispatchers that consult `scopedPackState`
  // or `capturedHost` without mutating `globalThis` properties during compilation,
  // while delegating to any pre-registered native Rust pack hook when unscoped.
  const origNativePack =
    typeof g['__three_live_native_texture_pack__'] === 'function'
      ? (g['__three_live_native_texture_pack__'] as (
          prompt: string,
          size: number,
          seed: number,
          ns: number,
          rough: number,
          metal: number,
        ) => Uint8Array[] | null)
      : null;
  const origNativePackToken =
    typeof g['__three_live_native_texture_pack_token__'] === 'function'
      ? (g['__three_live_native_texture_pack_token__'] as () => number)
      : null;

  g['__three_live_native_texture_pack_token__'] = (): number => {
    if (scopedPackState) {
      return scopedPackState.token;
    }
    if (origNativePackToken) {
      return Number(origNativePackToken()) || 0;
    }
    const hostTok = getHost()?.texturePackToken;
    return typeof hostTok === 'function' ? Number(hostTok()) || 0 : 0;
  };

  g['__three_live_native_texture_pack__'] = (
    prompt: string,
    size: number,
    seed: number,
    ns: number,
    rough: number,
    metal: number,
  ): Uint8Array[] | null => {
    if (scopedPackState) {
      const spec =
        typeof reg.canonicalTextureSpec === 'function'
          ? reg.canonicalTextureSpec({prompt, size, seed})
          : null;
      if (!spec) return null;
      const entry = scopedPackState.pack?.get(spec.key);
      let rgba: Uint8Array | null | undefined = entry?.rgba;
      if (!rgba) {
        const hostLookup = getHost()?.texturePackLookup;
        if (typeof hostLookup === 'function') {
          rgba = hostLookup(spec.key, {
            prompt: spec.prompt,
            size: spec.size,
            seed: spec.seed,
          });
        }
      }
      const hit =
        rgba instanceof Uint8Array && rgba.length === spec.size * spec.size * 4;
      if (
        scopedPackState.lookupsOut &&
        !scopedPackState.seenKeys.has(spec.key)
      ) {
        scopedPackState.seenKeys.add(spec.key);
        scopedPackState.lookupsOut.push({
          key: spec.key,
          spec: {prompt: spec.prompt, size: spec.size, seed: spec.seed},
          hit,
        });
      }
      if (hit && rgba && typeof reg.deriveTextureMaps === 'function') {
        const [normal, orm] = reg.deriveTextureMaps(
          rgba,
          spec.size,
          ns,
          rough,
          metal,
        );
        return [rgba, normal, orm];
      }
      return null;
    }
    if (origNativePack) {
      return origNativePack(prompt, size, seed, ns, rough, metal);
    }
    const hostLookup = getHost()?.texturePackLookup;
    if (
      typeof hostLookup === 'function' &&
      typeof reg.canonicalTextureSpec === 'function' &&
      typeof reg.deriveTextureMaps === 'function'
    ) {
      const spec = reg.canonicalTextureSpec({prompt, size, seed});
      if (!spec) return null;
      const rgba = hostLookup(spec.key, {
        prompt: spec.prompt,
        size: spec.size,
        seed: spec.seed,
      });
      if (
        rgba instanceof Uint8Array &&
        rgba.length === spec.size * spec.size * 4
      ) {
        const [normal, orm] = reg.deriveTextureMaps(
          rgba,
          spec.size,
          ns,
          rough,
          metal,
        );
        return [rgba, normal, orm];
      }
    }
    return null;
  };
}

ensureHostedAuthorGlobals();

function assertNotInUserScript(apiName: string): void {
  if (inUserScriptExecution) {
    throw new EvalError(
      `SecurityError: ${apiName} cannot be invoked from inside a scene script`,
    );
  }
}

function resetSceneInternal(): void {
  if (typeof g['__three_live_scrub_globals__'] === 'function') {
    g['__three_live_scrub_globals__']();
  } else if (typeof g['__three_live_reset_scene__'] === 'function') {
    g['__three_live_reset_scene__']();
  }
}

/** Enables/disables deferred native Rust AO baking (host-only, blocked after hardening). */
export function setDeferredNativeAO(enabled: boolean): void {
  assertNotInUserScript('ThreeEngine.setDeferredNativeAO');
  if (sandboxHardened) {
    throw new EvalError(
      'SecurityError: ThreeEngine.setDeferredNativeAO cannot be invoked after installSandboxHardening()',
    );
  }
  setDeferredNativeAOImpl?.(Boolean(enabled));
}

/** Consumes and returns any pending deferred native AO request (host-only, blocked after hardening). */
export function takeDeferredNativeAO(): Record<string, unknown> | null {
  assertNotInUserScript('ThreeEngine.takeDeferredNativeAO');
  if (sandboxHardened) {
    throw new EvalError(
      'SecurityError: ThreeEngine.takeDeferredNativeAO cannot be invoked after installSandboxHardening()',
    );
  }
  return takeDeferredNativeAOImpl ? takeDeferredNativeAOImpl() : null;
}

/** Resets `globalThis.scene`, `camera`, `animate`, and non-baseline globals. */
export function resetScene(): void {
  assertNotInUserScript('ThreeEngine.resetScene');
  resetSceneInternal();
}

/**
 * Fallback lexical bracket/string/comment balance check used only when a host
 * overrides `HostEnsureCanCompileStrings` to throw `EvalError` on `Function`.
 */
function assertLexicalBalance(src: string): void {
  const stack: string[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = i + 1 < n ? src[i + 1] : '';
    if (ch === '/' && next === '/') {
      i += 2;
      while (
        i < n &&
        src[i] !== '\n' &&
        src[i] !== '\r' &&
        src[i] !== '\u2028' &&
        src[i] !== '\u2029'
      ) {
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      let closed = false;
      while (i + 1 < n) {
        if (src[i] === '*' && src[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) {
        throw new SyntaxError('Unterminated block comment in scene script');
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let closed = false;
      while (i < n) {
        const c = src[i++];
        if (c === '\\') {
          i++;
          continue;
        }
        if (c === '\n' || c === '\r') break;
        if (c === quote) {
          closed = true;
          break;
        }
      }
      if (!closed) {
        throw new SyntaxError('Unterminated string literal in scene script');
      }
      continue;
    }
    if (ch === '`') {
      i++;
      let closed = false;
      while (i < n) {
        const c = src[i++];
        if (c === '\\') {
          i++;
          continue;
        }
        if (c === '`') {
          closed = true;
          break;
        }
        if (c === '$' && i < n && src[i] === '{') {
          stack.push('`');
          i++;
          closed = true;
          break;
        }
      }
      if (!closed) {
        throw new SyntaxError('Unterminated template literal in scene script');
      }
      continue;
    }
    if (ch === '}' && stack.length > 0 && stack[stack.length - 1] === '`') {
      stack.pop();
      i++;
      let closed = false;
      while (i < n) {
        const c = src[i++];
        if (c === '\\') {
          i++;
          continue;
        }
        if (c === '`') {
          closed = true;
          break;
        }
        if (c === '$' && i < n && src[i] === '{') {
          stack.push('`');
          i++;
          closed = true;
          break;
        }
      }
      if (!closed) {
        throw new SyntaxError('Unterminated template literal in scene script');
      }
      continue;
    }
    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push(ch);
    } else if (ch === '}' || ch === ')' || ch === ']') {
      const expected = ch === '}' ? '{' : ch === ')' ? '(' : '[';
      if (stack.length === 0 || stack.pop() !== expected) {
        throw new SyntaxError(
          `Unexpected closing token '${ch}' in scene script`,
        );
      }
    }
    i++;
  }
  if (stack.length > 0) {
    throw new SyntaxError('Unterminated block or bracket in scene script');
  }
}

function validateStandaloneScriptSyntax(src: string): void {
  try {
    // Parses `src` as an ECMAScript `FunctionBody` without executing a single
    // instruction, rejecting any unmatched `}` / `)` wrapper-breakout attempt.
    // tslint:disable-next-line:ban
    syntaxValidatorFn(src);
  } catch (e) {
    if (e instanceof EvalError) {
      assertLexicalBalance(src);
      return;
    }
    throw e;
  }
}

/**
 * Validates script byte length + standalone syntax and wraps `script` in an
 * isolated IIFE scope that captures `scene`, `camera`, and `animate` onto `globalThis`.
 *
 * Budgeted hosts (such as Boa's `Script::evaluate_async_with_budget`) can
 * evaluate the returned source at top level so instruction/time budgets cover
 * nested helper calls, then call `serializeCurrentSceneToGLB()` or
 * `serializeCurrentSceneToUSDZ()`.
 */
export function wrapIsolatedScript(script: string): string {
  assertNotInUserScript('ThreeEngine.wrapIsolatedScript');
  const src = String(script ?? '');
  const byteLen = new OrigTextEncoder().encode(src).byteLength;
  if (byteLen > securityLimits.maxScriptBytes) {
    throw new Error(
      `Script length (${byteLen} bytes) exceeds SECURITY_3D_MAX_SCRIPT_BYTES (${securityLimits.maxScriptBytes})`,
    );
  }
  getHost()?.charge?.(byteLen);
  validateStandaloneScriptSyntax(src);
  setSimTimeMs(0);
  setCapturedAnimateSource(extractAnimateSourceFromScript(src));
  return (
    '(function(){\n' +
    src +
    '\n;\n' +
    "if (typeof scene === 'object' && scene !== null && Array.isArray(scene.children)) { globalThis.scene = scene; }\n" +
    "if (typeof camera === 'object' && camera !== null && camera.position) { globalThis.camera = camera; }\n" +
    "if (typeof animate === 'function') { globalThis.animate = animate; }\n" +
    '})()'
  );
}

function resolveActiveSceneForExport(): Scene {
  return resolveActiveScene(g['scene'], () => new Scene()) as Scene;
}

function evaluateWrappedScriptInternal(wrapped: string): void {
  const hostEval = getHost()?.evalScript;
  if (typeof hostEval === 'function') {
    hostEval(wrapped);
    return;
  }
  if (!capturedFunction) {
    throw new EvalError(
      'Dynamic code evaluation is disabled in the Three-Live sandbox; evaluate ThreeEngine.wrapIsolatedScript() via budgeted host runner or provide __three_live_host__.evalScript',
    );
  }
  const fn = capturedFunction(wrapped);
  fn();
}

function serializeSceneToGLBInternal(options?: ConvertAnimOptions): Uint8Array {
  const activeScene = resolveActiveSceneForExport();
  try {
    return sceneToGLB(activeScene, {
      ...options,
      bakeAnimations: options?.bakeAnimations ?? true,
    });
  } finally {
    setSimTimeMs(null);
  }
}

function serializeSceneToUSDZInternal(
  options?: USDZOptions,
): Uint8Array {
  const activeScene = resolveActiveSceneForExport();
  try {
    return sceneToUSDZ(activeScene, options);
  } finally {
    setSimTimeMs(null);
  }
}

/** Serializes the currently populated `globalThis.scene` to a binary GLB `Uint8Array`. */
export function serializeCurrentSceneToGLB(
  options?: ConvertAnimOptions,
): Uint8Array {
  assertNotInUserScript('ThreeEngine.serializeCurrentSceneToGLB');
  inUserScriptExecution = true;
  try {
    return serializeSceneToGLBInternal(options);
  } finally {
    inUserScriptExecution = false;
  }
}

/** Serializes the currently populated `globalThis.scene` to a 64-byte aligned USDZ `Uint8Array`. */
export function serializeCurrentSceneToUSDZ(
  options?: USDZOptions,
): Uint8Array {
  assertNotInUserScript('ThreeEngine.serializeCurrentSceneToUSDZ');
  inUserScriptExecution = true;
  try {
    return serializeSceneToUSDZInternal(options);
  } finally {
    inUserScriptExecution = false;
  }
}

function withScopedHostedPack<T>(
  pack: Map<string, HostedPackEntry> | null,
  token: number,
  lookupsOut: HostedTextureLookup[] | null,
  fn: () => T,
): T {
  if (!pack && !lookupsOut) {
    return fn();
  }
  const prevState = scopedPackState;
  scopedPackState = {
    pack,
    token,
    lookupsOut,
    seenKeys: new Set<string>(),
  };
  try {
    return fn();
  } finally {
    scopedPackState = prevState;
  }
}

/** Compiles a Three-Live JS script into a binary glTF 2.0 (`.glb`) `Uint8Array`. */
export function compileToGLB(
  script: string,
  options?: ConvertAnimOptions,
): Uint8Array {
  assertNotInUserScript('ThreeEngine.compileToGLB');
  resetSceneInternal();
  const {pack, token} = getHostedDefaultTexturePack();
  try {
    return withScopedHostedPack(pack, token, null, () => {
      const wrapped = wrapIsolatedScript(script);
      inUserScriptExecution = true;
      try {
        evaluateWrappedScriptInternal(wrapped);
        return serializeSceneToGLBInternal(options);
      } finally {
        inUserScriptExecution = false;
      }
    });
  } finally {
    try {
      resetSceneInternal();
    } catch {}
  }
}

/** Compiles a Three-Live JS script into an Apple 64-byte aligned `.usdz` `Uint8Array`. */
export function compileToUSDZ(
  script: string,
  options?: USDZOptions,
): Uint8Array {
  assertNotInUserScript('ThreeEngine.compileToUSDZ');
  resetSceneInternal();
  const {pack, token} = getHostedDefaultTexturePack();
  try {
    return withScopedHostedPack(pack, token, null, () => {
      const wrapped = wrapIsolatedScript(script);
      inUserScriptExecution = true;
      try {
        evaluateWrappedScriptInternal(wrapped);
        return serializeSceneToUSDZInternal(options);
      } finally {
        inUserScriptExecution = false;
      }
    });
  } finally {
    try {
      resetSceneInternal();
    } catch {}
  }
}

const stripUsdzLimits = (options?: USDZOptions): USDZOptions | undefined =>
  options != null ? {...options, limits: undefined} : options;

function assertGlbHeapLimit(len: number): void {
  if (len > securityLimits.maxHeapBytes) {
    throw new Error(
      `GLB input size (${len} bytes) exceeds SECURITY_3D_MAX_HEAP_BYTES (${securityLimits.maxHeapBytes})`,
    );
  }
}

/** Transcodes a binary `.glb` buffer into an Apple 64-byte aligned `.usdz` `Uint8Array`. */
export function compileGlbToUSDZ(
  glbBytes: Uint8Array | ArrayBuffer,
  options?: USDZOptions,
): Uint8Array {
  assertNotInUserScript('ThreeEngine.glbToUSDZ');
  assertGlbHeapLimit(glbBytes.byteLength);
  const u8 =
    glbBytes instanceof Uint8Array ? glbBytes : new Uint8Array(glbBytes);
  return rawGlbToUSDZ(u8, stripUsdzLimits(options));
}

/** Generates an Apple 64-byte aligned `.usdz` `Uint8Array` from a Scene or GLB. */
export function compileGenerateUSDZ(
  source: Parameters<typeof rawGenerateUSDZ>[0],
  options?: USDZOptions,
): Uint8Array {
  assertNotInUserScript('ThreeEngine.generateUSDZ');
  const safeOpts = stripUsdzLimits(options);
  if (source && typeof (source as {toUSDZ?: unknown}).toUSDZ === 'function') {
    return (source as {toUSDZ: (o?: USDZOptions) => Uint8Array}).toUSDZ(safeOpts);
  }
  const len =
    source instanceof ArrayBuffer || ArrayBuffer.isView(source)
      ? source.byteLength
      : source && typeof source === 'object' && 'bin' in source && source.bin
        ? (source.bin as ArrayBuffer | ArrayBufferView).byteLength
        : 0;
  assertGlbHeapLimit(len);
  return rawGenerateUSDZ(source, safeOpts);
}

function runHostedSceneEval(
  code: string,
  overridePack?: Map<string, HostedPackEntry> | null,
  overrideToken?: number,
): HostedSceneEvalOutcome {
  resetSceneInternal();
  const def = getHostedDefaultTexturePack();
  const activePack = overridePack !== undefined ? overridePack : def.pack;
  const activeToken =
    overrideToken !== undefined
      ? overrideToken
      : activePack
        ? allocateHostedPackToken()
        : def.token;
  const lookups: HostedTextureLookup[] = [];
  try {
    return withScopedHostedPack(activePack, activeToken, lookups, () => {
      const wrapped = wrapIsolatedScript(code);
      inUserScriptExecution = true;
      try {
        evaluateWrappedScriptInternal(wrapped);
        const activeScene = g['scene'] as Scene;
        activeScene?.updateMatrixWorld?.(true);
        const c3d = sceneToCanvas3D(activeScene, {bakeAnimations: false});
        const rawExtract =
          typeof g['__three_live_extract_scene_raw__'] === 'function'
            ? g['__three_live_extract_scene_raw__']()
            : null;

        const warnings: string[] = [];
        const codedWarnings: string[] = [];
        if (rawExtract && typeof rawExtract.diagnostics_json === 'string') {
          try {
            const diags = origJsonParse(rawExtract.diagnostics_json) as Array<{
              code?: string;
              severity?: string;
              message?: string;
            }>;
            for (const d of diags) {
              if (d.severity === 'error') {
                return {
                  ok: false,
                  error: d.code
                    ? `[${d.code}] ${d.message}`
                    : String(d.message),
                  warnings: [],
                  codedWarnings: [],
                  meshNames: [],
                  nonEmptyNames: [],
                  meshCount: 0,
                  hasUnnamedXr: false,
                  selectEntries: [],
                  camera: null,
                  textureLookups: lookups,
                  textureMeshes: {},
                };
              }
              if (d.severity === 'warning' && d.message) {
                warnings.push(d.message);
                codedWarnings.push(
                  d.code && !d.message.startsWith('[')
                    ? `[${d.code}] ${d.message}`
                    : d.message,
                );
              }
            }
          } catch {}
        }

        const gltfNodes = Array.isArray(c3d.gltf?.nodes) ? c3d.gltf.nodes : [];
        const meshNames = gltfNodes.map((n: {name?: string}) =>
          typeof n?.name === 'string' ? n.name : '',
        );
        const nonEmptyNames = meshNames.filter((n: string) => n.length > 0);
        const meshCount = gltfNodes.filter(
          (n: {mesh?: number}) => typeof n?.mesh === 'number',
        ).length;

        // Collect unnamed XR / interactivity check + textureMeshes + selectEntries
        let hasUnnamedXr = false;
        const textureMeshes: Record<string, string[]> = {};
        const selectEntries: SelectRawEntry[] = [];
        const reg = getSharedRegistry() as {
          canonicalTextureSpec?: (
            o: unknown,
          ) => {key: string; prompt: string; size: number; seed: number} | null;
        };

        const visitStack: Array<{node: unknown; parentVisible: boolean}> =
          Array.isArray(activeScene?.children)
            ? [...activeScene.children]
                .reverse()
                .map((child) => ({node: child, parentVisible: true}))
            : [];
        const visited = new Set<object>([activeScene]);
        let fallbackMeshIdx = 0;
        while (visitStack.length > 0) {
          const item = visitStack.pop()!;
          const cur = item.node;
          if (!cur || typeof cur !== 'object' || visited.has(cur)) continue;
          visited.add(cur);
          // tslint:disable-next-line:no-any
          const obj = cur as Record<string, any>;
          const rawName = typeof obj['name'] === 'string' ? obj['name'] : '';
          const isVisible = item.parentVisible && obj['visible'] !== false;
          const xr = obj['userData']?.['xr'];
          const inter = obj['userData']?.['interactivity'];
          if (
            !rawName.trim() &&
            ((xr && typeof xr === 'object' && Object.keys(xr).length > 0) ||
              (inter &&
                typeof inter === 'object' &&
                Object.keys(inter).length > 0))
          ) {
            hasUnnamedXr = true;
          }
          if (xr?.material && typeof reg.canonicalTextureSpec === 'function') {
            const spec = reg.canonicalTextureSpec(xr.material);
            if (spec) {
              if (!textureMeshes[spec.key]) textureMeshes[spec.key] = [];
              textureMeshes[spec.key].push(rawName);
            }
          }
          const hasPositions = obj['geometry']?.attributes?.position?.count > 0;
          const curMeshIdx = hasPositions ? fallbackMeshIdx++ : -1;
          if (isVisible && hasPositions) {
            const entryName = rawName || `Mesh_${curMeshIdx}`;
            const posAttr = obj['geometry'].attributes.position;
            const cnt = posAttr.count as number;
            const me: ArrayLike<number> | undefined =
              obj['matrixWorld']?.elements;
            const lo: [number, number, number] = [Infinity, Infinity, Infinity];
            const hi: [number, number, number] = [
              -Infinity,
              -Infinity,
              -Infinity,
            ];
            for (let i = 0; i < cnt; i++) {
              const lx = Number(posAttr.getX(i)) || 0;
              const ly = Number(posAttr.getY(i)) || 0;
              const lz = Number(posAttr.getZ(i)) || 0;
              const wx = me
                ? me[0] * lx + me[4] * ly + me[8] * lz + me[12]
                : lx;
              const wy = me
                ? me[1] * lx + me[5] * ly + me[9] * lz + me[13]
                : ly;
              const wz = me
                ? me[2] * lx + me[6] * ly + me[10] * lz + me[14]
                : lz;
              if (wx < lo[0]) lo[0] = wx;
              if (wx > hi[0]) hi[0] = wx;
              if (wy < lo[1]) lo[1] = wy;
              if (wy > hi[1]) hi[1] = wy;
              if (wz < lo[2]) lo[2] = wz;
              if (wz > hi[2]) hi[2] = wz;
            }
            if (Number.isFinite(lo[0])) {
              const rawMat = Array.isArray(obj['material'])
                ? obj['material'][0]
                : obj['material'];
              const c = rawMat?.color;
              const color: [number, number, number] | null =
                c && typeof c.r === 'number'
                  ? [Number(c.r) || 0, Number(c.g) || 0, Number(c.b) || 0]
                  : null;
              selectEntries.push({name: entryName, min: lo, max: hi, color});
            }
          }
          if (Array.isArray(obj['children'])) {
            for (let i = obj['children'].length - 1; i >= 0; i--) {
              visitStack.push({
                node: obj['children'][i],
                parentVisible: isVisible,
              });
            }
          }
        }

        const cam = rawExtract?.camera;
        const selectCam =
          cam && Array.isArray(cam.position) && Array.isArray(cam.target)
            ? {
                eye: [
                  Number(cam.position[0]) || 0,
                  Number(cam.position[1]) || 0,
                  Number(cam.position[2]) || 0,
                ] as [number, number, number],
                target: [
                  Number(cam.target[0]) || 0,
                  Number(cam.target[1]) || 0,
                  Number(cam.target[2]) || 0,
                ] as [number, number, number],
              }
            : DEFAULT_SELECT_CAMERA;

        return {
          ok: true,
          warnings,
          codedWarnings,
          meshNames,
          nonEmptyNames,
          meshCount,
          hasUnnamedXr,
          selectEntries,
          camera: selectCam,
          textureLookups: lookups,
          textureMeshes,
        };
      } finally {
        inUserScriptExecution = false;
      }
    });
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
      warnings: [],
      codedWarnings: [],
      meshNames: [],
      nonEmptyNames: [],
      meshCount: 0,
      hasUnnamedXr: false,
      selectEntries: [],
      camera: null,
      textureLookups: lookups,
      textureMeshes: {},
    };
  } finally {
    try {
      resetSceneInternal();
    } catch {}
  }
}

const MAX_EXTENSION_NAME_LENGTH = 128;
const registeredExtensionNames: string[] = [];

function validateExtensionName(name: unknown, apiName: string): string {
  if (typeof name !== 'string') {
    throw new TypeError(`${apiName}: name must be a string`);
  }
  if (name.includes('\0')) {
    throw new RangeError(`${apiName}: name must not contain NUL characters`);
  }
  const trimmed = name.trim();
  const scalarLen = Array.from(trimmed).length;
  if (scalarLen === 0 || scalarLen > MAX_EXTENSION_NAME_LENGTH) {
    throw new RangeError(
      `${apiName}: name must be 1..${MAX_EXTENSION_NAME_LENGTH} characters`,
    );
  }
  return trimmed;
}

/**
 * Registers and installs a pluggable domain kit or authoring extension
 * (e.g. `installArchitectureKit`, `installInteriorKit`, or a custom kit)
 * onto this hosted compiler's `THREE` namespace and shared registry.
 *
 * Must be invoked by trusted host code before `installSandboxHardening()`.
 */
export function registerExtension(
  installer: CompilerExtensionInstaller,
  name?: string,
): void {
  assertNotInUserScript('ThreeEngine.registerExtension');
  if (sandboxHardened) {
    throw new Error(
      'ThreeEngine.registerExtension: cannot register extensions after installSandboxHardening()',
    );
  }
  if (typeof installer !== 'function') {
    throw new TypeError(
      'ThreeEngine.registerExtension: installer must be a function',
    );
  }
  const normalizedName =
    name !== undefined
      ? validateExtensionName(name, 'ThreeEngine.registerExtension')
      : undefined;
  rawRegisterCompilerExtension(installer);
  if (normalizedName && !registeredExtensionNames.includes(normalizedName)) {
    registeredExtensionNames.push(normalizedName);
  }
}

/**
 * Registers a `ThreeLivePlugin` (such as `architectureKitPlugin`) on the hosted
 * compiler realm. Must be called by trusted host code before
 * `installSandboxHardening()`.
 */
export function registerPlugin(plugin: ThreeLivePlugin): void {
  assertNotInUserScript('ThreeEngine.registerPlugin');
  if (sandboxHardened) {
    throw new Error(
      'ThreeEngine.registerPlugin: cannot register plugins after installSandboxHardening()',
    );
  }
  if (!plugin || typeof plugin !== 'object') {
    throw new TypeError(
      'ThreeEngine.registerPlugin: plugin must be an object',
    );
  }
  validateExtensionName(plugin.name, 'ThreeEngine.registerPlugin');
  const reg = getSharedRegistry();
  const existed = reg.plugins.some((p) => p.name === plugin.name);
  const prevInstallersLen = reg.workerExtensionInstallers?.length ?? 0;
  try {
    rawRegisterPlugin(plugin);
  } catch (err) {
    if (!existed) {
      const idx = reg.plugins.indexOf(plugin);
      if (idx >= 0) reg.plugins.splice(idx, 1);
    }
    if (
      reg.workerExtensionInstallers &&
      reg.workerExtensionInstallers.length > prevInstallersLen
    ) {
      reg.workerExtensionInstallers.length = prevInstallersLen;
    }
    throw err;
  }
}

/** Replays queued extension installers prior to `installSandboxHardening()`. */
export function applyPendingCompilerExtensions(): void {
  assertNotInUserScript('ThreeEngine.applyPendingCompilerExtensions');
  if (sandboxHardened) {
    throw new Error(
      'ThreeEngine.applyPendingCompilerExtensions: cannot register extensions after installSandboxHardening()',
    );
  }
  rawApplyPendingCompilerExtensions();
}

/**
 * Returns the deduplicated list of plugin and extension names registered on
 * this realm. Host-only: must be called before `installSandboxHardening()`.
 */
export function getRegisteredExtensions(): string[] {
  assertNotInUserScript('ThreeEngine.getRegisteredExtensions');
  if (sandboxHardened) {
    throw new Error(
      'ThreeEngine.getRegisteredExtensions: cannot inspect extensions after installSandboxHardening()',
    );
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const plugins = getSharedRegistry().plugins;
  if (Array.isArray(plugins)) {
    for (const p of plugins) {
      if (p && typeof p.name === 'string' && p.name && !seen.has(p.name)) {
        seen.add(p.name);
        out.push(p.name);
      }
    }
  }
  for (const name of registeredExtensionNames) {
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

export {registerExtension as registerCompilerExtension};

/** Executes one synchronous JSON AI scene-editing / selection / texture / voice op. */
export function aiCall(requestJson: string): string {
  assertNotInUserScript('ThreeEngine.aiCall');
  return executeAiProtocolCall(String(requestJson ?? ''), runHostedSceneEval);
}

/** Options for `installSandboxHardening()`. */
export interface SandboxHardeningOptions {
  /**
   * When `true`, drops the private `Function` fallback so user scripts can ONLY
   * be evaluated via `globalThis.__three_live_host__.evalScript` or external
   * budgeted evaluation of `ThreeEngine.wrapIsolatedScript(script)`.
   * Recommended for Boa embedders using `Script::evaluate_async_with_budget`.
   */
  disableSyncCompile?: boolean;
}

/**
 * Locks down dynamic code evaluation (`eval`, `Function`, generator/async
 * `.prototype.constructor` back-references), hides `__three_live_host__` behind
 * private closure state, caps `String.prototype.repeat` / `padStart` / `padEnd`
 * to 4M characters, freezes built-in, registry, and `THREE` prototypes, locks
 * baseline globals + native hooks, and installs `__three_live_scrub_globals__`.
 *
 * Call once after loading the bundle and binding any `__three_live_native_*__`
 * kernels on the realm, before evaluating untrusted user scripts.
 */
export function installSandboxHardening(
  options?: SandboxHardeningOptions,
): void {
  assertNotInUserScript('ThreeEngine.installSandboxHardening');
  if (options?.disableSyncCompile) {
    capturedFunction = null;
  }
  if (sandboxHardened) return;
  // Apply any installers queued prior to lockdown before freezing `authorNamespace`.
  rawApplyPendingCompilerExtensions();
  sandboxHardened = true;
  const origFunction = syntaxValidatorFn;

  // 1. Capture `globalThis.__three_live_host__` into private closure state and
  //    permanently hide/lock `globalThis.__three_live_host__` from user scripts.
  const initialHost = getInternalHost();
  if (initialHost && typeof initialHost === 'object') {
    capturedHost = Object.freeze({...initialHost});
  }
  setInternalHostGetter(() => capturedHost);
  try {
    delete g['__three_live_host__'];
  } catch {}
  try {
    Object.defineProperty(g, '__three_live_host__', {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch {}
  for (const bootstrapKey of [
    '__three_live_set_limits__',
    '__three_live_prepare_isolated__',
    '__three_live_set_deferred_ao__',
    '__three_live_take_deferred_ao__',
    '__three_live_set_procedural_textures__',
    '__three_live_register_lazy_kit__',
  ]) {
    try {
      delete g[bootstrapKey];
    } catch {}
    try {
      Object.defineProperty(g, bootstrapKey, {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch {}
  }

  // tslint:disable-next-line:no-any
  const freezeObjAndProto = (obj: any): void => {
    if (!obj) return;
    try {
      Object.freeze(obj);
    } catch {}
    if (obj.prototype) {
      try {
        Object.freeze(obj.prototype);
      } catch {}
    }
  };

  // Hardens Three.js class prototypes against prototype pollution while
  // allowing constructors/instances to assign shadowed own properties (Three.js
  // defines flags like `Vector3.prototype.isVector3 = true` AND assigns
  // `this.isVector3 = true` in constructors, which throws TypeError if the
  // prototype property is a non-writable data descriptor).
  const instanceOverridableCallbacks = new Set<PropertyKey>([
    '_onChangeCallback',
    'onBeforeRender',
    'onAfterRender',
    'onBeforeShadow',
    'onAfterShadow',
    'onBeforeCompile',
    'customProgramCacheKey',
  ]);
  const hardenedProtos = new WeakSet<object>();
  const hardenedGraphs = new WeakSet<object>();
  const SKIP_FN_KEYS = new Set<PropertyKey>([
    'prototype',
    'caller',
    'arguments',
    'callee',
  ]);
  const isBuiltinProto = (p: object): boolean =>
    p === Object.prototype ||
    p === Function.prototype ||
    p === Array.prototype;
  const hardenGraph = (val: unknown, depth: number): void => {
    if (!val || (typeof val !== 'object' && typeof val !== 'function')) {
      return;
    }
    const target = val as object;
    hardenThreeClass(target, true);
    if (hardenedGraphs.has(target)) return;
    hardenedGraphs.add(target);
    if (depth < 6) {
      if (!ArrayBuffer.isView(target)) {
        const isFn = typeof target === 'function';
        for (const k of Reflect.ownKeys(target)) {
          if (isFn && SKIP_FN_KEYS.has(k)) continue;
          let desc: PropertyDescriptor | undefined;
          try {
            desc = Object.getOwnPropertyDescriptor(target, k);
          } catch {
            continue;
          }
          if (!desc) continue;
          if ('value' in desc) {
            hardenGraph(desc.value, depth + 1);
          } else {
            if (desc.get) hardenGraph(desc.get, depth + 1);
            if (desc.set) hardenGraph(desc.set, depth + 1);
          }
        }
      }
      try {
        const proto = Object.getPrototypeOf(target);
        if (proto && !isBuiltinProto(proto)) {
          hardenGraph(proto, depth + 1);
        }
      } catch {}
    }
    try {
      Object.freeze(target);
    } catch {}
  };
  // tslint:disable-next-line:no-any
  const hardenThreeClass = (obj: any, freezeProtoValues = false): void => {
    if (!obj || (typeof obj !== 'function' && typeof obj !== 'object')) return;
    if (typeof obj === 'function') {
      try {
        Object.freeze(obj);
      } catch {}
    }
    let proto = obj.prototype;
    while (
      proto &&
      proto !== Object.prototype &&
      proto !== Function.prototype &&
      !hardenedProtos.has(proto)
    ) {
      hardenedProtos.add(proto);
      try {
        for (const key of Reflect.ownKeys(proto)) {
          const desc = Object.getOwnPropertyDescriptor(proto, key);
          if (!desc || !desc.configurable) continue;
          if ('value' in desc) {
            if (
              freezeProtoValues &&
              desc.value &&
              (typeof desc.value === 'object' ||
                typeof desc.value === 'function') &&
              key !== 'constructor'
            ) {
              hardenGraph(desc.value, 1);
            }
            if (
              (typeof desc.value === 'function' &&
                !instanceOverridableCallbacks.has(key)) ||
              key === 'constructor'
            ) {
              Object.defineProperty(proto, key, {
                value: desc.value,
                writable: false,
                enumerable: desc.enumerable,
                configurable: false,
              });
            } else {
              const protoRef = proto;
              const initialVal = desc.value;
              Object.defineProperty(proto, key, {
                enumerable: desc.enumerable,
                configurable: false,
                get() {
                  return initialVal;
                },
                set(v: unknown) {
                  if (this === protoRef) {
                    if (v === initialVal) return;
                    throw new TypeError(
                      `Cannot assign to read only property '${String(key)}' of prototype`,
                    );
                  }
                  Object.defineProperty(this, key, {
                    value: v,
                    writable: true,
                    enumerable: true,
                    configurable: true,
                  });
                },
              });
            }
          } else {
            Object.defineProperty(proto, key, {
              get: desc.get,
              set: desc.set,
              enumerable: desc.enumerable,
              configurable: false,
            });
          }
        }
        Object.preventExtensions(proto);
      } catch {}
      proto = Object.getPrototypeOf(proto);
    }
  };

  const blockDynamicCode = () => {
    throw new EvalError(
      'Dynamic code evaluation is disabled in the Three-Live sandbox',
    );
  };
  const dynamicCodeProtos: object[] = [];
  const collectProto = (sample: unknown) => {
    try {
      const proto = Object.getPrototypeOf(sample);
      if (proto) dynamicCodeProtos.push(proto);
    } catch {}
  };
  collectProto(() => {});
  try {
    collectProto(function* () {});
  } catch {}
  try {
    collectProto(async () => {});
  } catch {}
  try {
    collectProto(async function* () {});
  } catch {}
  for (const proto of dynamicCodeProtos) {
    try {
      Object.defineProperty(proto, 'constructor', {
        value: blockDynamicCode,
        writable: false,
        configurable: false,
      });
    } catch {}
  }
  for (const name of ['eval', 'Function']) {
    try {
      Object.defineProperty(g, name, {
        value: blockDynamicCode,
        writable: false,
        configurable: false,
      });
    } catch {}
  }

  // 2. Coerce arguments ONCE before calling original string methods so stateful
  //    `valueOf()` / `toString()` objects cannot bypass the 4M-char cap on the second read.
  const origRepeat = String.prototype.repeat;
  const origPadStart = String.prototype.padStart;
  const origPadEnd = String.prototype.padEnd;
  Object.defineProperty(String.prototype, 'repeat', {
    value(this: string, count: number) {
      if (this === null || this === undefined) {
        throw new TypeError(
          'String.prototype.repeat called on null or undefined',
        );
      }
      const str = String(this);
      const rawCount = Number(count);
      if (rawCount < 0 || rawCount === Infinity) {
        throw new RangeError('Invalid count value');
      }
      const n = Number.isNaN(rawCount) ? 0 : Math.floor(rawCount);
      if (n > 0 && str.length * n > maxSandboxStringLen()) {
        throw new RangeError(
          'SecurityError: String.prototype.repeat exceeds sandbox string limit',
        );
      }
      return origRepeat.call(str, n);
    },
    writable: false,
    configurable: false,
  });
  Object.defineProperty(String.prototype, 'padStart', {
    value(this: string, targetLength: number, padString?: string) {
      if (this === null || this === undefined) {
        throw new TypeError(
          'String.prototype.padStart called on null or undefined',
        );
      }
      const str = String(this);
      const rawLen = Number(targetLength);
      const len = Number.isNaN(rawLen) ? 0 : Math.trunc(rawLen);
      if (len > maxSandboxStringLen()) {
        throw new RangeError(
          'SecurityError: String.prototype.padStart exceeds sandbox string limit',
        );
      }
      const pad = padString === undefined ? undefined : String(padString);
      return origPadStart.call(str, len, pad);
    },
    writable: false,
    configurable: false,
  });
  Object.defineProperty(String.prototype, 'padEnd', {
    value(this: string, targetLength: number, padString?: string) {
      if (this === null || this === undefined) {
        throw new TypeError(
          'String.prototype.padEnd called on null or undefined',
        );
      }
      const str = String(this);
      const rawLen = Number(targetLength);
      const len = Number.isNaN(rawLen) ? 0 : Math.trunc(rawLen);
      if (len > maxSandboxStringLen()) {
        throw new RangeError(
          'SecurityError: String.prototype.padEnd exceeds sandbox string limit',
        );
      }
      const pad = padString === undefined ? undefined : String(padString);
      return origPadEnd.call(str, len, pad);
    },
    writable: false,
    configurable: false,
  });

  // 3. Freeze built-in constructors, prototypes, `%TypedArray%`, and iterators,
  //    and lock baseline global bindings so user scripts cannot shadow `JSON`,
  //    `TextEncoder`, `Uint8Array`, etc.
  const typedArrayBase = Object.getPrototypeOf(Uint8Array);
  const typedArrayProto = Object.getPrototypeOf(Uint8Array.prototype);
  // Replace `performance` with a minimal frozen virtual-clock object (stripping
  // resource-timing / mark / measure APIs) and ensure `Date.now` / `performance.now`
  // functions are frozen before freezing built-ins.
  const origDateNow = Date.now.bind(Date);
  const VIRTUAL_EPOCH_MS = 1700000000000;
  try {
    const origMathRandom = Math.random.bind(Math);
    const wrappedMathRandom = Object.freeze(() => {
      markCallbackRandomUsed();
      return origMathRandom();
    });
    Math.random = wrappedMathRandom;
  } catch {}
  installVirtualDateCtor();
  try {
    const frozenDateNow = Object.freeze(() => {
      const simMs = getSimTimeMs();
      return simMs !== null
        ? Math.floor(VIRTUAL_EPOCH_MS + simMs)
        : origDateNow();
    });
    setVirtualDateNow(frozenDateNow);
  } catch {}
  try {
    const origPerf = g['performance'] as {now?: () => number} | undefined;
    const origPerfNow =
      origPerf && typeof origPerf.now === 'function'
        ? origPerf.now.bind(origPerf)
        : () => origDateNow();
    const frozenPerfNow = Object.freeze(() => {
      const simMs = getSimTimeMs();
      return simMs !== null ? simMs : origPerfNow();
    });
    const virtualPerf = {now: frozenPerfNow};
    Object.defineProperty(g, 'performance', {
      value: virtualPerf,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  } catch {}

  [
    Object,
    Array,
    origFunction,
    blockDynamicCode,
    String,
    Number,
    Boolean,
    RegExp,
    Date,
    // The host constructor wrapped by the virtual `Date` (shared prototype).
    hostDateCtor ?? Date,
    Error,
    TypeError,
    RangeError,
    EvalError,
    SyntaxError,
    ReferenceError,
    URIError,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    ArrayBuffer,
    DataView,
    typedArrayBase,
    Int8Array,
    Uint8Array,
    Uint8ClampedArray,
    Int16Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    Float32Array,
    Float64Array,
    Math,
    JSON,
    Reflect,
    Proxy,
    g['TextEncoder'],
    g['TextDecoder'],
    g['console'],
    g['performance'],
  ].forEach(freezeObjAndProto);

  for (const extraProto of [
    typedArrayProto,
    ...dynamicCodeProtos,
    (() => {
      try {
        return Object.getPrototypeOf([][Symbol.iterator]());
      } catch {
        return null;
      }
    })(),
    (() => {
      try {
        return Object.getPrototypeOf(''[Symbol.iterator]());
      } catch {
        return null;
      }
    })(),
    (() => {
      try {
        return Object.getPrototypeOf(new Map()[Symbol.iterator]());
      } catch {
        return null;
      }
    })(),
    (() => {
      try {
        return Object.getPrototypeOf(new Set()[Symbol.iterator]());
      } catch {
        return null;
      }
    })(),
  ]) {
    if (extraProto) {
      try {
        Object.freeze(extraProto);
      } catch {}
    }
  }

  const lockedGlobals = [
    'Object',
    'Array',
    'String',
    'Number',
    'Boolean',
    'RegExp',
    'Date',
    'Error',
    'TypeError',
    'RangeError',
    'EvalError',
    'SyntaxError',
    'ReferenceError',
    'URIError',
    'Map',
    'Set',
    'WeakMap',
    'WeakSet',
    'Promise',
    'ArrayBuffer',
    'DataView',
    'Int8Array',
    'Uint8Array',
    'Uint8ClampedArray',
    'Int16Array',
    'Uint16Array',
    'Int32Array',
    'Uint32Array',
    'Float32Array',
    'Float64Array',
    'Math',
    'JSON',
    'Reflect',
    'Proxy',
    'TextEncoder',
    'TextDecoder',
    'console',
    'performance',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ];
  for (const globalName of lockedGlobals) {
    if (g[globalName] !== undefined) {
      try {
        Object.defineProperty(g, globalName, {
          value: g[globalName],
          writable: false,
          configurable: false,
        });
      } catch {}
    }
  }

  // Ensure any lazy domain kits materialized before or after hardening receive
  // the exact same recursive namespace/class/prototype freeze as eager kits.
  hardenLazyNamespace = (val: unknown) => hardenGraph(val, 0);
  while (lazyLoadedBeforeHardening.length > 0) {
    hardenGraph(lazyLoadedBeforeHardening.pop(), 0);
  }

  // 4. Freeze `THREE`, shared plugin registry (`tslUsdzSerializer`, `plugins`),
  //    and lock `globalThis.__THREE_LIVE_REGISTRY__` to prevent USDA injection or
  //    cross-compile hook persistence.
  const sharedRegistry = getSharedRegistry();
  if (typeof g['THREE'] === 'object' && g['THREE'] !== null) {
    for (const key of Object.keys(g['THREE'])) {
      hardenThreeClass(g['THREE'][key]);
    }
    const authNs = sharedRegistry.authorNamespace;
    if (authNs && typeof authNs === 'object') {
      for (const key of Reflect.ownKeys(authNs)) {
        const desc = Object.getOwnPropertyDescriptor(authNs, key);
        if (desc && 'value' in desc) {
          hardenGraph(desc.value, 0);
        } else if (desc) {
          if (desc.get) hardenGraph(desc.get, 0);
          if (desc.set) hardenGraph(desc.set, 0);
        }
      }
      try {
        Object.freeze(authNs);
      } catch {}
    }
    try {
      Object.defineProperty(g, 'THREE', {
        value: g['THREE'],
        writable: false,
        configurable: false,
      });
    } catch {}
  }

  try {
    if (sharedRegistry.plugins) {
      for (const p of sharedRegistry.plugins) {
        hardenGraph(p, 0);
      }
      Object.freeze(sharedRegistry.plugins);
    }
    if (sharedRegistry.workerExtensionInstallers) {
      for (const fn of sharedRegistry.workerExtensionInstallers) {
        hardenGraph(fn, 0);
      }
      Object.freeze(sharedRegistry.workerExtensionInstallers);
    }
    Object.freeze(sharedRegistry);
    Object.defineProperty(g, SHARED_REGISTRY_KEY, {
      value: sharedRegistry,
      writable: false,
      configurable: false,
    });
  } catch {}

  if (typeof g['document'] === 'object' && g['document'] !== null) {
    try {
      if (g['document'].body?.style) Object.freeze(g['document'].body.style);
      if (g['document'].body) Object.freeze(g['document'].body);
      if (g['document'].documentElement) {
        Object.freeze(g['document'].documentElement);
      }
      Object.freeze(g['document']);
      Object.defineProperty(g, 'document', {
        value: g['document'],
        writable: false,
        configurable: false,
      });
    } catch {}
  }

  if (
    typeof g['window'] === 'object' &&
    g['window'] !== null &&
    g['window'] !== g
  ) {
    try {
      Object.freeze(g['window']);
      Object.defineProperty(g, 'window', {
        value: g['window'],
        writable: false,
        configurable: false,
      });
    } catch {}
  }

  // 5. Lock EVERY native hook slot (even when `undefined`) so user scripts
  //    cannot inject forged JS hooks into unbound accelerator slots.
  const nativeHooks = [
    '__three_live_native_crc32__',
    '__three_live_native_build_usdz_zip__',
    '__three_live_native_build_usdz_zip_chunks__',
    '__three_live_native_format_usda_points__',
    '__three_live_native_format_usda_uvs__',
    '__three_live_native_format_usda_ints__',
    '__three_live_native_format_usda_floats__',
    '__three_live_native_utf8_encode__',
    '__three_live_native_utf8_decode__',
    '__three_live_native_encode_rgba_png__',
    '__three_live_native_compress_png_uri__',
    '__three_live_native_decode_b64_image__',
    '__three_live_native_decode_png__',
    '__three_live_native_stash_glb__',
    '__three_live_native_stash_usdz__',
    '__three_live_native_torus_knot__',
    '__three_live_native_sphere__',
    '__three_live_native_cylinder__',
    '__three_live_native_box__',
    '__three_live_native_box_segmented__',
    '__three_live_native_plane__',
    '__three_live_native_torus__',
    '__three_live_native_csg_boolean__',
    '__three_live_native_f32_array__',
    '__three_live_native_index_array__',
    '__three_live_native_merge_parts__',
    '__three_live_native_compute_vertex_normals__',
    '__three_live_native_sanitize_f32__',
    '__three_live_native_validate_indices__',
    '__three_live_native_decompose_mat4_batch__',
    '__three_live_native_transform_pos_norm__',
    '__three_live_native_max_edge_sq__',
    '__three_live_native_ao_bake__',
    '__three_live_native_ao_weld_smooth__',
    '__three_live_native_irradiance_bake__',
    '__three_live_native_material_preset__',
    '__three_live_native_material_preset_ext__',
    '__three_live_native_derive_texture_maps__',
    '__three_live_native_seam_blend__',
    '__three_live_native_texture_pack__',
    '__three_live_native_texture_pack_token__',
    '__three_live_extract_scene_raw__',
    '__three_live_worker_hooks__',
  ];
  // Hide host-only internal native hooks captured at module init (`bake.ts`)
  // so untrusted user scripts can neither invoke nor spoof them.
  try {
    Object.defineProperty(g, '__three_live_native_bake_tsl_pbr__', {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch {}
  for (const hookName of nativeHooks) {
    const fn = typeof g[hookName] === 'function' ? g[hookName] : undefined;
    try {
      Object.defineProperty(g, hookName, {
        value: fn,
        writable: false,
        configurable: false,
      });
    } catch {}
  }

  if (typeof g['ThreeEngine'] === 'object' && g['ThreeEngine'] !== null) {
    try {
      for (const key of Reflect.ownKeys(g['ThreeEngine'])) {
        const desc = Object.getOwnPropertyDescriptor(g['ThreeEngine'], key);
        if (desc?.get) {
          try {
            Object.freeze(desc.get);
          } catch {}
        }
        // esbuild IIFE namespace objects expose exports via getter descriptors.
        let val: unknown;
        try {
          val = g['ThreeEngine'][key];
        } catch {
          continue;
        }
        if (typeof val === 'function') {
          try {
            Object.freeze(val);
          } catch {}
        }
      }
      Object.freeze(g['ThreeEngine']);
      Object.defineProperty(g, 'ThreeEngine', {
        value: g['ThreeEngine'],
        writable: false,
        configurable: false,
      });
    } catch {}
  }

  const innerReset = g['__three_live_reset_scene__'];
  if (typeof innerReset === 'function') innerReset();
  const baselineKeys = new Set<PropertyKey>(Reflect.ownKeys(g));
  baselineKeys.add('__three_live_scrub_globals__');

  const scrubGlobals = () => {
    assertNotInUserScript('__three_live_scrub_globals__');
    if (typeof innerReset === 'function') innerReset();
    let failedKey: PropertyKey | null = null;
    for (const key of Reflect.ownKeys(g)) {
      if (!baselineKeys.has(key)) {
        try {
          delete g[key];
        } catch {}
        if (Object.prototype.hasOwnProperty.call(g, key)) {
          try {
            g[key] = undefined;
          } catch {}
          if (failedKey === null) {
            failedKey = key;
          }
        }
      }
    }
    if (failedKey !== null) {
      throw new Error(
        `SecurityError: Failed to scrub non-configurable global "${String(failedKey)}"`,
      );
    }
  };

  Object.defineProperty(g, '__three_live_scrub_globals__', {
    value: scrubGlobals,
    writable: false,
    configurable: false,
  });
}

// Work around boa_parser 0.21.1 rejecting contextual keywords `of` and `async`
// as ClassExpression names (it only matches Yield | Await). Referencing them
// as free globals prevents esbuild's minifier from assigning those identifiers
// to top-level bindings/classes in the embedded compiler bundle.
declare const of: unknown;
declare const async: unknown;
if (g['__three_live_reserve_boa_keywords__']) {
  g['__three_live_reserve_boa_keywords__'] = [typeof of, typeof async];
}

export {compileGenerateUSDZ as generateUSDZ, compileGlbToUSDZ as glbToUSDZ};
// tslint:disable-next-line:no-default-export
export default THREE;
