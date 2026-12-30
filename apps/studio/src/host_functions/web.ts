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

import type {HostFunctions} from 'aether/host';

import {scheduleBridgeContextSync} from './web/bridge.ts';
import {syncWebLensShiftAttr} from './web/camera.ts';
import {cameraHandlers} from './web/camera_handlers.ts';
import {
  notifyScriptModalDiskChange,
  pickPrimaryJsEntry,
  queueCreateMediaEntries,
  syncCreateMediaCapability,
} from './web/create.ts';
import {createHandlers} from './web/create_handlers.ts';
import {editHandlers} from './web/edit_handlers.ts';
import {captureSceneSnapshot, clearPendingCompile, restoreSceneSnapshot} from './web/history.ts';
import {
  captureAndEmitLocalNav,
  collectPinnedNavBlobUrls,
  emitHostEvent,
  hostPrimitiveHandlers,
  refreshCurrentLocalNavSnapshotSync,
  syncDocumentTitleDom,
} from './web/host_primitives.ts';
import {cancelDirectMediaBuild, dispatchSceneEdit} from './web/llm_client.ts';
import {harvestVisibleSceneCues, updateBackendStatus} from './web/photo.ts';
import {photoHandlers} from './web/photo_handlers.ts';
import {resolveGeminiModelEndpoint} from './web/photoreal.ts';
import {sceneHandlers} from './web/scene_handlers.ts';
import {scriptHandlers} from './web/script_handlers.ts';
import {rt} from './web/state.ts';
import {viewportElement} from './web/viewport.ts';

Object.assign(rt, {
  cancelDirectMediaBuild,
  captureAndEmitLocalNav,
  refreshLocalNav: refreshCurrentLocalNavSnapshotSync,
  captureSceneSnapshot,
  clearPendingCompile,
  collectPinnedNavBlobUrls,
  dispatchSceneEdit,
  emitHostEvent,
  harvestVisibleSceneCues,
  notifyScriptModalDiskChange,
  pickPrimaryJsEntry,
  queueCreateMediaEntries,
  resolveGeminiModelEndpoint,
  restoreSceneSnapshot,
  scheduleBridgeContextSync,
  syncCreateMediaCapability,
  syncDocumentTitle: syncDocumentTitleDom,
  syncWebLensShiftAttr,
  updateBackendStatus,
  viewportElement,
});

export default {
  ...hostPrimitiveHandlers,
  ...editHandlers,
  ...sceneHandlers,
  ...cameraHandlers,
  ...photoHandlers,
  ...createHandlers,
  ...scriptHandlers,
} satisfies HostFunctions;
