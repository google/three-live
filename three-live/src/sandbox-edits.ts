/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Opt-in semantic node editing for `three-live/sandbox`
 * (`three-live/sandbox/edits`, `three-live-sandbox-edits.min.js`).
 *
 * Kept out of the core sandbox bundle: it pulls in the `prepareSceneEdit`
 * splicer and constraint grader, which apps that only compile and display
 * scenes don't need.
 */

import {type GLBData, toGLBData} from './glb-utils';
import {materializeRawImages} from './raw-image';
import {
  prepareSceneEdit,
  type SceneEditConstraints,
  type SceneEditOptions,
  type SceneEditReceipt,
} from './plugins/edits';
import type {SandboxOptions, ThreeLiveSandbox} from './sandbox';
import type {HydratedThreeScene, HydrateOptions} from './three-hydrate';

/** A node edit: like `SceneEditOptions`, with the replacement as a script. */
export type SandboxNodeEdit = Omit<SceneEditOptions, 'replacement'> & {
  /** Untrusted script for the replacement subtree, compiled in the sandbox. */
  readonly replacementScript?: string;
  /** Or an already-validated replacement (`GLBData` / `.glb` bytes). */
  readonly replacement?: SceneEditOptions['replacement'];
};

export interface SandboxNodeEditResult {
  /**
   * The edited scene, hydrated into the host's `THREE`, or `null` when a
   * constraint failed (the current scene stays valid and untouched).
   */
  readonly scene: HydratedThreeScene | null;
  readonly receipt: SceneEditReceipt;
}

/** Signature shared by `editSandboxedNode` and the R3F adapter's `edits` dep. */
export type EditSandboxedNode = (
  sandbox: ThreeLiveSandbox,
  current: HydratedThreeScene,
  edit: SandboxNodeEdit,
  // tslint:disable-next-line:no-any
  THREE: any,
  options?: Partial<SandboxOptions> & HydrateOptions,
) => Promise<SandboxNodeEditResult>;

let nextEditId = 1;

/**
 * Compiles a replacement script in `sandbox`, splices it into `current` with
 * `prepareSceneEdit` (constraint grading, transform/name preservation), and
 * hydrates the result. The caller swaps the returned scene in and disposes
 * `current`; neither scene is mutated here.
 */
export const editSandboxedNode: EditSandboxedNode = async (
  sandbox,
  current,
  edit,
  THREE,
  options,
) => {
  let replacement = edit.replacement;
  if (typeof edit.replacementScript === 'string') {
    replacement = (await sandbox.compile(edit.replacementScript, options))
      .glbData;
  }
  if (!replacement) {
    throw new Error(
      'editSandboxedNode requires either `replacementScript` or `replacement`.',
    );
  }
  // Structural splice only (never decodes payloads): skip the decoder gate.
  const resolved = toGLBData(
    (await replacement) as GLBData | ArrayBuffer | ArrayBufferView,
    {skipRequiredDecoderCheck: true},
  );
  // The splicer needs strict glTF: re-encode any raw RGBA images first.
  const strictReplacement = materializeRawImages(resolved);
  const prepared = prepareSceneEdit(
    materializeRawImages(current.glbData),
    strictReplacement,
    {...edit, replacement: strictReplacement},
  );
  const failed = prepared.constraints.filter((c) => !c.passed);
  const applied = failed.length === 0;
  const receipt: SceneEditReceipt = {
    editId: nextEditId++,
    revision: 1,
    status: applied ? 'accepted' : 'rejected',
    applied,
    targets: Array.isArray(edit.target) ? [...edit.target] : [edit.target],
    constraints: prepared.constraints,
    errors: failed.map((c) => `Constraint failed: ${c.name}`),
    warnings: [...(edit.warnings ?? [])],
    undoDepth: 0,
  };
  return {
    scene: applied ? sandbox.hydrate(prepared.model, THREE, options) : null,
    receipt,
  };
};

export type {SceneEditConstraints, SceneEditOptions, SceneEditReceipt};
