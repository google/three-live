/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional sub-node scene editing & constraint validation add-on
 * (`three-live/edits`, `dist/three-live-edits.min.js`).
 */

import {registerPlugin} from './plugin';
import {
  autoCompactSceneDocument,
  compactSceneDocument,
  computeSubtreeBounds,
  computeSubtreeBoundsSize,
  editTargets,
  prepareSceneEdit,
  SceneEditor,
  sceneEditsPlugin,
} from './plugins/edits';

export type {
  PreparedSceneEdit,
  SceneAutoCompact,
  SceneAutoCompactOptions,
  SceneCompactionResult,
  SceneAppendEditOptions,
  SceneEditableElement,
  SceneEditConstraints,
  SceneEditHost,
  SceneEditOp,
  SceneEditOptions,
  SceneEditOptionsBase,
  SceneEditorOptions,
  SceneEditPayload,
  SceneEditReceipt,
  SceneEditTransform,
  SceneRemoveEditOptions,
  SceneReplaceEditOptions,
  SubtreeBounds,
} from './plugins/edits';

registerPlugin(sceneEditsPlugin);

export {
  autoCompactSceneDocument,
  compactSceneDocument,
  computeSubtreeBounds,
  computeSubtreeBoundsSize,
  editTargets,
  prepareSceneEdit,
  SceneEditor,
  sceneEditsPlugin,
};
