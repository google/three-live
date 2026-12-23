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
import {installRawImages, materializeRawImages} from './raw-image';
installRawImages();
import {
  autoCompactSceneDocument,
  editTargets,
  prepareSceneEdit,
  type SceneAutoCompact,
  type SceneAppendEditOptions,
  type SceneEditConstraints,
  type SceneEditOp,
  type SceneEditOptions,
  type SceneEditReceipt,
  type SceneEditTransform,
  type SceneRemoveEditOptions,
  type SceneReplaceEditOptions,
} from './plugins/edits';
import type {SandboxOptions, ThreeLiveSandbox} from './sandbox';
import type {HydratedThreeScene, HydrateOptions} from './three-hydrate';

interface SandboxReplacementSource {
  /** Untrusted script for the replacement subtree, compiled in the sandbox. */
  readonly replacementScript?: string;
  /** Or an already-validated replacement (`GLBData` / `.glb` bytes). */
  readonly replacement?: SceneReplaceEditOptions['replacement'];
}

interface SandboxEditPolicy {
  /**
   * Compact append/remove results once detached content wastes enough BIN
   * (default `true` = 4 MiB or 25% of the BIN; see `compactSceneDocument`).
   */
  readonly autoCompact?: SceneAutoCompact;
}

/**
 * A node edit: like `SceneEditOptions`, with the replacement as a script.
 * `op: 'append'` adds the compiled subtree under `parent` (optionally with a
 * `transform`); `op: 'remove'` needs neither `replacementScript` nor
 * `replacement`.
 */
export type SandboxNodeEdit = SandboxEditPolicy &
  (
    | (Omit<SceneReplaceEditOptions, 'replacement'> & SandboxReplacementSource)
    | (Omit<SceneAppendEditOptions, 'replacement'> & SandboxReplacementSource)
    | (Omit<SceneRemoveEditOptions, 'replacement'> & {
        readonly replacementScript?: undefined;
        readonly replacement?: undefined;
      })
  );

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
  const isRemove = edit.op === 'remove';
  let strictReplacement: GLBData | null = null;
  if (isRemove) {
    if (edit.replacementScript !== undefined || edit.replacement !== undefined) {
      throw new Error(
        "editSandboxedNode op 'remove' does not take `replacementScript` or `replacement`.",
      );
    }
  } else {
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
    strictReplacement = materializeRawImages(resolved);
  }
  const sceneEdit = (
    isRemove ? edit : {...edit, replacement: strictReplacement}
  ) as SceneEditOptions;
  const prepared = prepareSceneEdit(
    materializeRawImages(current.glbData),
    strictReplacement,
    sceneEdit,
  );
  const failed = prepared.constraints.filter((c) => !c.passed);
  const applied = failed.length === 0;
  const op = edit.op ?? 'replace';
  const warnings = [...(edit.warnings ?? []), ...prepared.warnings];
  let reclaimed = 0;
  if (applied && op !== 'replace') {
    [prepared.model, reclaimed] = autoCompactSceneDocument(
      prepared.model,
      edit.autoCompact,
      warnings,
    );
  }
  const receipt: SceneEditReceipt = {
    editId: nextEditId++,
    revision: 1,
    status: applied ? 'accepted' : 'rejected',
    applied,
    op,
    targets: editTargets(sceneEdit),
    constraints: prepared.constraints,
    errors: failed.map((c) => `Constraint failed: ${c.name}`),
    warnings,
    undoDepth: 0,
    ...(reclaimed ? {reclaimedBytes: reclaimed} : {}),
  };
  return {
    scene: applied ? sandbox.hydrate(prepared.model, THREE, options) : null,
    receipt,
  };
};

export type {
  SceneEditConstraints,
  SceneEditOp,
  SceneEditOptions,
  SceneEditReceipt,
  SceneEditTransform,
};
