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

import {type GLBData, toGLBData} from './glb-utils';
import {
  prepareSceneEdit,
  SceneEditor,
  type SceneEditConstraints,
  type SceneEditOptions,
  type SceneEditReceipt,
} from './plugins/edits';
import {
  authorScriptRunner,
  buildSandboxWorkerSource,
  getAllowClientScripts,
  getSandboxEngineSource,
  getSandboxEngineSrc,
  getSandboxIframeSrc,
  getSandboxKitSrc,
  parseSandboxKits,
  sanitizeSandboxJson,
  type SandboxMode,
  type SandboxTexturePack,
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
  /** Hydrates this validated scene into standard Three.js objects. */
  // tslint:disable-next-line:no-any
  toThree(THREE: any, options?: HydrateOptions): HydratedThreeScene;
}

export interface SandboxNodeEditResult {
  readonly scene: HydratedThreeScene;
  readonly receipt: SceneEditReceipt;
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
  private disposed = false;

  constructor(options: SandboxOptions = {}) {
    this.defaults = options;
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
   * Compiles a replacement script in the sandbox, applies a constraint-graded
   * semantic node edit (`prepareSceneEdit`) onto `current.glbData`, and
   * hydrates the updated scene into standard Three.js objects.
   *
   * Note: the caller owns calling `current.dispose()` once the new scene is
   * swapped into the host renderer.
   */
  public async editNode(
    current: HydratedThreeScene,
    edit: Omit<SceneEditOptions, 'replacement'> & {
      readonly replacementScript?: string;
      readonly replacement?: SceneEditOptions['replacement'];
    },
    // tslint:disable-next-line:no-any
    THREE: any,
    options?: Partial<SandboxOptions> & HydrateOptions,
  ): Promise<SandboxNodeEditResult> {
    let replacementPayload = edit.replacement;
    if (typeof edit.replacementScript === 'string') {
      const compiled = await this.compile(edit.replacementScript, options);
      replacementPayload = compiled.glbData;
    }
    if (!replacementPayload) {
      throw new Error(
        'editNode requires either `replacementScript` or `replacement`.',
      );
    }
    const prepared = prepareSceneEdit(
      current.glbData,
      toGLBData(replacementPayload as GLBData | ArrayBuffer | ArrayBufferView),
      {
        ...edit,
        replacement: replacementPayload,
      },
    );
    const hydrated = hydrateGLBDataToThree(prepared.model, THREE, options);
    const receipt: SceneEditReceipt = {
      editId: 1,
      revision: 1,
      status: 'accepted',
      applied: true,
      targets: Array.isArray(edit.target) ? [...edit.target] : [edit.target],
      constraints: prepared.constraints,
      errors: [],
      warnings: [...(edit.warnings ?? [])],
      undoDepth: 0,
    };
    return {scene: hydrated, receipt};
  }

  /** Terminates any in-flight sandbox workers started by this instance. */
  public dispose(): void {
    this.disposed = true;
    for (const handle of this.activeHandles) {
      try {
        handle.terminate();
      } catch {
        // Best-effort worker teardown.
      }
    }
    this.activeHandles.clear();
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

    if (signal?.aborted) {
      return Promise.reject(new Error('Sandbox compilation aborted.'));
    }

    const startedAt =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();

    return new Promise<SandboxCompileResult>((resolve, reject) => {
      let settled = false;
      let handle: ScriptExecutionHandle | null = null;

      const cleanup = () => {
        if (handle) {
          this.activeHandles.delete(handle);
          handle = null;
        }
        signal?.removeEventListener('abort', onAbort);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        try {
          handle?.terminate();
        } catch {
          // Ignore terminate errors.
        }
        finishReject(new Error('Sandbox compilation aborted.'));
      };
      signal?.addEventListener('abort', onAbort, {once: true});

      const callbacks = {
        onModelReady: (payload: ArrayBuffer | GLBData) => {
          if (settled) return;
          settled = true;
          cleanup();
          const endedAt =
            typeof performance !== 'undefined' &&
            typeof performance.now === 'function'
              ? performance.now()
              : Date.now();
          try {
            const glbBuffer = payload instanceof ArrayBuffer ? payload : null;
            const glbData = toGLBData(payload);
            resolve({
              glbData,
              glbBuffer,
              transfer,
              compileMs: Math.max(0, endedAt - startedAt),
              toThree: (THREE, hydrateOpts) =>
                hydrateGLBDataToThree(glbData, THREE, hydrateOpts),
            });
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        },
        onError: (err: Error) => {
          finishReject(err);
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
          if (settled || this.disposed) {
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
          finishReject(err instanceof Error ? err : new Error(String(err)));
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
  createThreeInteractivityRuntime,
  getAllowClientScripts,
  getSandboxEngineSource,
  getSandboxEngineSrc,
  getSandboxIframeSrc,
  getSandboxKitSrc,
  hydrateGLBDataToThree,
  parseSandboxKits,
  prepareSceneEdit,
  sanitizeSandboxJson,
  SceneEditor,
  setAllowClientScripts,
  setSandboxEngineSource,
  setSandboxEngineSrc,
  setSandboxIframeSrc,
  setSandboxKitSrc,
  ThreeInteractivityRuntime,
  validateSandboxWorkerMessage,
};
export type {
  GLBData,
  HydratedSceneStats,
  HydratedThreeScene,
  HydrateOptions,
  SandboxMode,
  SandboxTexturePack,
  SandboxTransferMode,
  SceneEditConstraints,
  SceneEditOptions,
  SceneEditReceipt,
  ScriptExecutionCallbacks,
  ScriptExecutionHandle,
  ScriptExecutionOptions,
  ScriptRunner,
  ThreeInteractivityEvent,
  ThreeInteractivityEventListener,
  ThreeSelectHitLike,
};
