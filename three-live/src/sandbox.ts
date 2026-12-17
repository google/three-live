/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Standalone, renderer-independent sandbox entry point
 * (`three-live/sandbox`).
 *
 * Allows any web application using standard Three.js, React Three Fiber, Drei,
 * or custom engines to safely compile untrusted/AI-generated 3D scripts in an
 * isolated Web Worker or opaque-origin iframe, hydrate validated scene data
 * into standard `THREE.Scene` objects, run `KHR_interactivity` behavior graphs,
 * and apply constraint-graded semantic node edits — without adopting
 * `<three-live>`, `ThreeView`, or cross-platform rendering abstractions.
 */

import type {
  AssetBytesResolver,
  AssetResolutionRecord,
  AssetResolveDiagnostic,
  AssetResolverLimits,
  resolveAssetsInGlb,
} from './asset-resolver';
import {type GLBData, toGLBData} from './glb-utils';
import {getSharedRegistry} from './plugin';
import {
  authorScriptRunner,
  buildSandboxWorkerSource,
  createProceduralPresetCache,
  getAllowClientScripts,
  getDefaultSandboxLimits,
  getSandboxEngineSource,
  getSandboxEngineSrc,
  getSandboxIframeSrc,
  getSandboxKitSrc,
  getSandboxLimits,
  getSandboxLimitsPreset,
  parseSandboxKits,
  resolveSandboxLimits,
  sanitizeSandboxJson,
  type RuntimeSecurityLimits,
  type SandboxLimits,
  type SandboxLimitsInput,
  type SandboxLimitsProfile,
  type SandboxMode,
  type SandboxTexturePack,
  type ProceduralPresetCache,
  type SandboxTransferMode,
  type ScriptExecutionCallbacks,
  type ScriptExecutionHandle,
  type ScriptExecutionOptions,
  type ScriptRunner,
  setAllowClientScripts,
  setSandboxEngineSource,
  setSandboxEngineSrc,
  setSandboxIframeSrc,
  setSandboxKitSrc,
  setSandboxLimits,
  validateSandboxWorkerMessage,
} from './sandbox-runner';
import {
  hydrateGLBDataToThree,
  type HydratedSceneStats,
  type HydratedThreeScene,
  type HydrateOptions,
} from './three-hydrate';
import {
  createThreeInteractivityRuntime,
  type ThreeInteractivityEvent,
  type ThreeInteractivityEventListener,
  ThreeInteractivityRuntime,
  type ThreeSelectHitLike,
} from './three-interactivity';

export interface SandboxOptions {
  /** Isolation mode: `'worker'` (default) or `'iframe'` (opaque-origin CSP). */
  readonly mode?: SandboxMode;
  /**
   * Wire format across the sandbox boundary:
   * - `'structured'` (default): validated glTF JSON + zero-copy `bin` `ArrayBuffer`.
   * - `'glb'`: binary glTF 2.0 `.glb` `ArrayBuffer`.
   */
  readonly transfer?: SandboxTransferMode;
  /** Approved domain kits (`'architecture'`, `'mechanical'`, ..., `'all'`). */
  readonly kits?: readonly string[];
  /** Explicit opt-in for executing raw script strings (default `true` on `ThreeLiveSandbox`). */
  readonly allowClientScripts?: boolean;
  /** Optional pre-generated AI texture pack. */
  readonly texturePack?: SandboxTexturePack | null;
  /**
   * Worker engine bundle URL (`three-live-sandbox-engine.min.js`) for this
   * sandbox only. Does not change the shared `setSandboxEngineSrc` value, so
   * other sandboxes and `<three-live>` elements on the page are unaffected.
   */
  readonly engineSrc?: string;
  /** Inline worker engine source for this sandbox only (opaque-origin hosts). */
  readonly engineSource?: string;
  /** `three-live-sandbox.html` URL for `mode: 'iframe'`, for this sandbox only. */
  readonly iframeSrc?: string;
  /** Optional custom `ScriptRunner` (defaults to `authorScriptRunner`). */
  readonly runner?: ScriptRunner;
  /** Optional AbortSignal to cancel compilation early and terminate the worker. */
  readonly signal?: AbortSignal;
  /**
   * Optional fail-closed resource quotas (`'strict'`, `'web'`, `'studio'`, or
   * positive finite overrides). Defaults to `getSandboxLimits() ?? 'strict'`.
   */
  readonly limits?: SandboxLimitsInput | null;
  /**
   * Optional host GLB resolver for `userData.asset = { id }` placeholders.
   * Pass `resolveAssets: resolveAssetsInGlb` or import `three-live/assets` once.
   */
  readonly assetResolver?: AssetBytesResolver | null;
  /** Optional limits for host GLB asset resolution. */
  readonly assetResolverLimits?: AssetResolverLimits | null;
  /** Optional `resolveAssetsInGlb` function (from `three-live/assets`). */
  readonly resolveAssets?: typeof resolveAssetsInGlb;
  /**
   * `'defer'` skips full-res `THREE.ProceduralTexture` rasterization in the
   * sandbox and emits deferred preset recipes (bit-identical runtime
   * hydration); `'embed'` (default) bakes preset PNG maps.
   */
  readonly proceduralTextures?: 'embed' | 'defer';
  /**
   * Session-scoped procedural preset pixel cache (default `true`): untrusted
   * workers report only recipe keys (never pixel buffers), and a fresh trusted
   * fill worker synthesizes missing presets off the critical path into a host
   * LRU. Later fresh workers receive structured-cloned disposable copies in
   * closure-private state. Outputs are byte-identical either way; `false` opts
   * out. Do not share one cached sandbox across mutually distrusting authors
   * (hit/miss timing side channel): pass `proceduralCache: false` or use one
   * sandbox per tenant. Cleared by `clearProceduralCache()` and `dispose()`.
   */
  readonly proceduralCache?: boolean;
}

export interface SandboxCompileResult {
  /** Validated `GLBData` (`{ gltf, bin, lights }`). */
  readonly glbData: GLBData;
  /** Raw `.glb` bytes when `transfer: 'glb'` was requested. */
  readonly glbBuffer: ArrayBuffer | null;
  /** Transfer mode actually used. */
  readonly transfer: SandboxTransferMode;
  /** End-to-end sandbox compile + transfer latency in milliseconds. */
  readonly compileMs: number;
  /** Resolved host GLB asset records (empty when no resolver ran). */
  readonly resolvedAssets?: readonly AssetResolutionRecord[];
  /** Non-fatal asset resolution diagnostics (missing/rejected/variant). */
  readonly assetDiagnostics?: readonly AssetResolveDiagnostic[];
  /** Hydrates this validated scene into standard Three.js objects. */
  // tslint:disable-next-line:no-any
  toThree(THREE: any, options?: HydrateOptions): HydratedThreeScene;
}

/**
 * Reusable, framework-independent controller for executing untrusted 3D code
 * in Three-Live's sandbox and hydrating results into standard Three.js scenes.
 *
 * Multiple independent `ThreeLiveSandbox` instances (and concurrent scenes)
 * are supported safely; each compile uses a fresh cryptographic nonce and an
 * isolated Worker/iframe lifecycle.
 */
export class ThreeLiveSandbox {
  private readonly defaults: SandboxOptions;
  private readonly activeHandles = new Set<ScriptExecutionHandle>();
  private readonly activeAborts = new Set<AbortController>();
  private disposed = false;
  private readonly presetCache: ProceduralPresetCache = createProceduralPresetCache();

  constructor(options: SandboxOptions = {}) {
    this.defaults = options;
  }

  /** Drops this sandbox's cached procedural preset pixels. */
  public clearProceduralCache(): void {
    this.presetCache.clear();
  }

  /**
   * Compiles an untrusted procedural Three.js script string in an isolated
   * sandbox and returns validated scene data (`GLBData` / optional `.glb`).
   */
  public compile(
    code: string,
    overrides?: Partial<SandboxOptions>,
  ): Promise<SandboxCompileResult> {
    return this.runJob({kind: 'script', code}, overrides);
  }

  /**
   * Compiles a server-hosted procedural script URL (`executeUrl`) in an
   * isolated sandbox without requiring `'unsafe-eval'`.
   */
  public compileUrl(
    scriptUrl: string,
    overrides?: Partial<SandboxOptions>,
  ): Promise<SandboxCompileResult> {
    return this.runJob({kind: 'url', scriptUrl}, overrides);
  }

  /**
   * Compiles `code` in the sandbox and immediately hydrates it into standard
   * Three.js objects with an attached `KHR_interactivity` runtime and
   * deterministic `dispose()`.
   */
  public async compileToThree(
    code: string,
    // tslint:disable-next-line:no-any
    THREE: any,
    options?: Partial<SandboxOptions> & HydrateOptions,
  ): Promise<HydratedThreeScene> {
    const compiled = await this.compile(code, options);
    return compiled.toThree(THREE, options);
  }

  /**
   * Hydrates already-validated scene data (`GLBData` or `.glb` bytes, e.g.
   * from `compile()` or an edit) into the host's `THREE`.
   */
  public hydrate(
    data: GLBData | ArrayBuffer | ArrayBufferView,
    // tslint:disable-next-line:no-any
    THREE: any,
    options?: HydrateOptions,
  ): HydratedThreeScene {
    return hydrateGLBDataToThree(data, THREE, options);
  }

  /** Terminates any in-flight sandbox workers started by this instance. */
  public dispose(): void {
    this.disposed = true;
    for (const ac of this.activeAborts) ac.abort(new Error('ThreeLiveSandbox has been disposed.'));
    this.activeAborts.clear();
    for (const handle of this.activeHandles) {
      try {
        handle.terminate();
      } catch {
        // Best-effort worker teardown.
      }
    }
    this.activeHandles.clear();
    this.presetCache.clear();
  }

  private runJob(
    job:
      | {readonly kind: 'script'; readonly code: string}
      | {readonly kind: 'url'; readonly scriptUrl: string},
    overrides?: Partial<SandboxOptions>,
  ): Promise<SandboxCompileResult> {
    if (this.disposed) {
      return Promise.reject(new Error('ThreeLiveSandbox has been disposed.'));
    }

    const opts: SandboxOptions = {...this.defaults, ...overrides};
    const mode: SandboxMode = opts.mode ?? 'worker';
    const transfer: SandboxTransferMode = opts.transfer ?? 'structured';
    const runner: ScriptRunner = opts.runner ?? authorScriptRunner;
    const allowClientScripts = opts.allowClientScripts ?? true;
    const signal = opts.signal;

    const reg = getSharedRegistry();
    const resolver =
      opts.assetResolver !== undefined ? opts.assetResolver : (reg.assetResolver ?? null);
    if (resolver !== null && typeof resolver !== 'function') {
      return Promise.reject(new Error('SecurityError: assetResolver must be a function or null.'));
    }
    const aLimits =
      opts.assetResolverLimits !== undefined
        ? opts.assetResolverLimits
        : reg.assetResolverLimits;
    if (aLimits != null && (typeof aLimits !== 'object' || Array.isArray(aLimits))) {
      return Promise.reject(new Error('SecurityError: assetResolverLimits must be an object or null.'));
    }
    const limitSignal = aLimits?.signal;

    if (signal?.aborted) {
      return Promise.reject(new Error('Sandbox compilation aborted.'));
    }

    const startedAt =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();

    return new Promise<SandboxCompileResult>((resolve, reject) => {
      let settled = false;
      let modelReceived = false;
      let handle: ScriptExecutionHandle | null = null;
      const jobAc = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (jobAc) this.activeAborts.add(jobAc);

      const cleanup = () => {
        if (handle) {
          this.activeHandles.delete(handle);
          handle = null;
        }
        if (jobAc) this.activeAborts.delete(jobAc);
        signal?.removeEventListener('abort', onAbort);
        limitSignal?.removeEventListener('abort', onLimitAbort);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        const err = new Error('Sandbox compilation aborted.');
        jobAc?.abort(err);
        try {
          handle?.terminate();
        } catch {
          // Ignore terminate errors.
        }
        finishReject(err);
      };
      const onLimitAbort = () => {
        jobAc?.abort(limitSignal?.reason);
      };
      signal?.addEventListener('abort', onAbort, {once: true});

      const callbacks = {
        onModelReady: (payload: ArrayBuffer | GLBData) => {
          if (settled || modelReceived || this.disposed) return;
          modelReceived = true;
          if (handle) {
            this.activeHandles.delete(handle);
            handle = null;
          }
          const finish = (
            glbData: GLBData,
            glbBuffer: ArrayBuffer | null,
            resolvedAssets?: readonly AssetResolutionRecord[],
            assetDiagnostics?: readonly AssetResolveDiagnostic[],
          ) => {
            if (this.disposed) {
              finishReject(new Error('ThreeLiveSandbox has been disposed.'));
              return;
            }
            if (settled) return;
            settled = true;
            cleanup();
            const endedAt =
              typeof performance !== 'undefined' &&
              typeof performance.now === 'function'
                ? performance.now()
                : Date.now();
            resolve({
              glbData,
              glbBuffer,
              transfer,
              compileMs: Math.max(0, endedAt - startedAt),
              ...(resolvedAssets ? {resolvedAssets, assetDiagnostics} : {}),
              toThree: (THREE, hydrateOpts) =>
                hydrateGLBDataToThree(glbData, THREE, hydrateOpts),
            });
          };
          try {
            const glbBuffer = payload instanceof ArrayBuffer ? payload : null;
            // Freshly compiled output: KTX2-without-fallback marks KHR_texture_basisu
            // as required, but compile must not depend on a registered decoder.
            const glbData = toGLBData(payload, {
              skipRequiredDecoderCheck: true,
            });
            const nodes = glbData?.gltf?.nodes;
            const hasAssets =
              resolver &&
              Array.isArray(nodes) &&
              nodes.some(
                // tslint:disable-next-line:no-any
                (n: any) => {
                  const a = n?.extras?.asset;
                  return a && !Array.isArray(a) && typeof a.id === 'string' && a.id.trim();
                },
              );
            if (!hasAssets) {
              finish(glbData, glbBuffer);
              return;
            }
            const resolveFn = opts.resolveAssets ?? reg.assetResolveGlb;
            if (!resolveFn) {
              finishReject(
                new Error(
                  'AssetResolver not loaded; import "three-live/assets" or pass resolveAssets.',
                ),
              );
              return;
            }
            if (limitSignal) {
              if (limitSignal.aborted) onLimitAbort();
              else limitSignal.addEventListener('abort', onLimitAbort, {once: true});
            }
            resolveFn(glbData, resolver, {
              ...(aLimits ?? undefined),
              skipPackGlb: transfer !== 'glb',
              signal: jobAc?.signal ?? signal ?? limitSignal,
            }).then(
              (r) =>
                finish(
                  r.model,
                  transfer === 'glb' ? r.glb : null,
                  r.resolved,
                  r.diagnostics,
                ),
              (e) => finishReject(e instanceof Error ? e : new Error(String(e))),
            );
          } catch (err) {
            finishReject(err instanceof Error ? err : new Error(String(err)));
          }
        },
        onError: (err: Error) => {
          if (!modelReceived) finishReject(err);
        },
      };

      const execOpts = {
        allowClientScripts,
        kits: opts.kits,
        texturePack: opts.texturePack,
        transferMode: transfer,
        engineSrc: opts.engineSrc,
        engineSource: opts.engineSource,
        iframeSrc: opts.iframeSrc,
        limits: opts.limits,
        proceduralTextures: opts.proceduralTextures,
        presetCache: opts.proceduralCache === false ? null : this.presetCache,
      };

      const promise =
        job.kind === 'url'
          ? runner.executeUrl
            ? runner.executeUrl(job.scriptUrl, mode, callbacks, execOpts)
            : Promise.reject(
                new Error('Configured ScriptRunner does not support executeUrl.'),
              )
          : runner.execute(job.code, mode, callbacks, execOpts);

      promise.then(
        (h) => {
          if (!h) return;
          if (settled || modelReceived || this.disposed) {
            try {
              h.terminate();
            } catch {
              // Ignore teardown errors.
            }
            return;
          }
          handle = h;
          this.activeHandles.add(h);
        },
        (err) => {
          if (!modelReceived) {
            finishReject(err instanceof Error ? err : new Error(String(err)));
          }
        },
      );
    });
  }
}

/** One-shot helper: compiles untrusted code in a fresh sandbox. */
export async function compileInSandbox(
  code: string,
  options?: SandboxOptions,
): Promise<SandboxCompileResult> {
  const sandbox = new ThreeLiveSandbox(options);
  try {
    return await sandbox.compile(code);
  } finally {
    sandbox.dispose();
  }
}

/** One-shot helper: compiles untrusted code and hydrates it into `THREE`. */
export async function compileToThree(
  code: string,
  // tslint:disable-next-line:no-any
  THREE: any,
  options?: SandboxOptions & HydrateOptions,
): Promise<HydratedThreeScene> {
  const sandbox = new ThreeLiveSandbox(options);
  try {
    return await sandbox.compileToThree(code, THREE, options);
  } finally {
    sandbox.dispose();
  }
}

export {
  authorScriptRunner,
  buildSandboxWorkerSource,
  createProceduralPresetCache,
  createThreeInteractivityRuntime,
  getAllowClientScripts,
  getDefaultSandboxLimits,
  getSandboxEngineSource,
  getSandboxEngineSrc,
  getSandboxIframeSrc,
  getSandboxKitSrc,
  getSandboxLimits,
  getSandboxLimitsPreset,
  hydrateGLBDataToThree,
  parseSandboxKits,
  resolveSandboxLimits,
  sanitizeSandboxJson,
  setAllowClientScripts,
  setSandboxEngineSource,
  setSandboxEngineSrc,
  setSandboxIframeSrc,
  setSandboxKitSrc,
  setSandboxLimits,
  ThreeInteractivityRuntime,
  validateSandboxWorkerMessage,
};
export type {
  AssetBytesResolver,
  AssetResolutionRecord,
  AssetResolveDiagnostic,
  AssetResolverLimits,
  GLBData,
  HydratedSceneStats,
  HydratedThreeScene,
  HydrateOptions,
  RuntimeSecurityLimits,
  SandboxLimits,
  SandboxLimitsInput,
  SandboxLimitsProfile,
  SandboxMode,
  SandboxTexturePack,
  ProceduralPresetCache,
  SandboxTransferMode,
  ScriptExecutionCallbacks,
  ScriptExecutionHandle,
  ScriptExecutionOptions,
  ScriptRunner,
  ThreeInteractivityEvent,
  ThreeInteractivityEventListener,
  ThreeSelectHitLike,
};
