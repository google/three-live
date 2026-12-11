/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Bring-your-own-LLM scene editing for `three-live/sandbox`
 * hosts (`three-live/sandbox/ai`, `three-live-sandbox-ai.min.js`).
 *
 * Reuses `editScene` / `undoEdit` from the `<three-live>` AI plugin unchanged:
 * the same prompt, SEARCH/REPLACE patching, data-URI masking, selection
 * checks, and automatic repair turn. Candidate scripts compile in the
 * session's `ThreeLiveSandbox`; accepted ones are hydrated into the host's
 * `THREE` and handed to `onScene` so any renderer (plain Three.js, R3F) can
 * swap them in.
 */

import type {GLBData} from './glb-utils';
import {
  type AIEditableElement,
  createAIChatProvider,
  editScene,
  type EditSceneOptions,
  type EditSceneResult,
  type ThreeLiveAIProvider,
  undoEdit,
} from './plugins/ai';
import type {SandboxOptions, ThreeLiveSandbox} from './sandbox';
import type {HydratedThreeScene, HydrateOptions} from './three-hydrate';

export interface AIEditableSessionOptions extends HydrateOptions {
  /** Sandbox that compiles every candidate script. */
  readonly sandbox: ThreeLiveSandbox;
  /** The host app's `three` module; accepted scenes are hydrated into it. */
  // tslint:disable-next-line:no-any
  readonly THREE: any;
  /** LLM backend (`createAIChatProvider(...)` or any `{complete()}`). */
  readonly provider: ThreeLiveAIProvider;
  /** Compile options for every run (`mode`, `transfer`, `kits`, ...). */
  readonly compile?: Partial<SandboxOptions>;
  /**
   * Called after a new scene is hydrated (initial `load`, accepted edits,
   * `undoEdit`). Swap `next.scene` into your renderer here; `prev` is
   * disposed right after this returns.
   */
  readonly onScene?: (
    next: HydratedThreeScene,
    prev: HydratedThreeScene | null,
  ) => void;
  /** Mirrors the `<three-live>` events (`three-live-edit-start`, `three-live-edit`). */
  readonly onEvent?: (type: string, detail: unknown) => void;
}

export interface AIEditableSession {
  /** The scene currently shown (owned by the session until replaced). */
  readonly scene: HydratedThreeScene | null;
  /** The script that produced `scene`. */
  readonly source: string;
  /** Mesh names the next instruction refers to (e.g. from a raycast). */
  selection: readonly string[];
  /** Compiles and shows `source` without involving the model. */
  load(source: string): Promise<HydratedThreeScene>;
  /** Asks the model to change the scene; applies the result only if it compiles. */
  editScene(
    instruction: string,
    options?: Omit<EditSceneOptions, 'provider' | 'source'>,
  ): Promise<EditSceneResult>;
  /** Restores the script from before the last applied edit. */
  undoEdit(): Promise<boolean>;
  /** Aborts any running edit and disposes the current scene. */
  dispose(): void;
}

/** Creates an AI editing session over a `ThreeLiveSandbox`. */
export function createAIEditableSession(
  options: AIEditableSessionOptions,
): AIEditableSession {
  const {sandbox, THREE, provider, onScene, onEvent} = options;
  const compileOpts = options.compile ?? {};
  const hydrateOpts: HydrateOptions = {
    autoStartInteractivity: options.autoStartInteractivity,
    decodeTexture: options.decodeTexture,
  };
  let scene: HydratedThreeScene | null = null;
  let selection: readonly string[] = [];
  let disposed = false;
  // The last dry run, so applying an accepted edit doesn't compile it twice.
  let lastCompiled: {code: string; model: GLBData} | null = null;

  const compile = async (code: string, signal?: AbortSignal) => {
    const res = await sandbox.compile(code, {...compileOpts, signal});
    lastCompiled = {code, model: res.glbData};
    return res.glbData;
  };

  const show = async (code: string): Promise<HydratedThreeScene> => {
    if (disposed) throw new Error('AIEditableSession has been disposed.');
    const model =
      lastCompiled && lastCompiled.code === code
        ? lastCompiled.model
        : await compile(code);
    const next = sandbox.hydrate(model, THREE, hydrateOpts);
    if (disposed) {
      next.dispose();
      throw new Error('AIEditableSession has been disposed.');
    }
    const prev = scene;
    scene = next;
    try {
      onScene?.(next, prev);
    } finally {
      prev?.dispose();
    }
    return next;
  };

  // The structural host `editScene` / `undoEdit` operate on.
  const host: AIEditableElement & {
    checkCapability(capability: string): boolean;
  } = {
    allowClientScripts: true,
    sandbox: compileOpts.mode ?? 'worker',
    scriptKits: compileOpts.kits,
    aiProvider: provider,
    get selectedMeshes() {
      return selection;
    },
    // Creating a session with an explicit provider is the host's consent to
    // run scene scripts and call that provider; nothing else is granted.
    checkCapability: (capability: string) =>
      capability === 'scripts' || capability === 'ai',
    compileScript: async (code, signal) => ({
      model: await compile(code, signal),
      warnings: [],
    }),
    executeScript: (code) => show(code),
    fireEvent: (type, detail) => onEvent?.(type, detail),
  };

  return {
    get scene() {
      return scene;
    },
    get source() {
      return host.__tlAiSource ?? '';
    },
    get selection() {
      return selection;
    },
    set selection(names: readonly string[]) {
      selection = [...names];
    },
    async load(source: string) {
      const next = await show(source);
      host.__tlAiSource = source;
      host.__tlAiHistory = [];
      return next;
    },
    editScene(instruction, editOptions) {
      if (!host.__tlAiSource) {
        return Promise.reject(
          new Error('AIEditableSession: call load(source) before editScene.'),
        );
      }
      return editScene(host, instruction, {...editOptions, provider});
    },
    undoEdit() {
      return undoEdit(host);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      host.__tlAiAbort?.abort();
      scene?.dispose();
      scene = null;
      lastCompiled = null;
    },
  };
}

export {createAIChatProvider};
export type {EditSceneOptions, EditSceneResult, ThreeLiveAIProvider};
