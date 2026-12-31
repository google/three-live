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

import {captureSceneSnapshot, clearPendingCompile, restoreSceneSnapshot} from './web/history.ts';
import {
  collectPinnedNavBlobUrls,
  emitHostEvent,
  hostPrimitiveHandlers,
  syncDocumentTitleDom,
} from './web/host_primitives.ts';
import {mediaPrimitiveHandlers} from './web/media_primitives.ts';
import {rt} from './web/state.ts';
import {textAndPdfPrimitiveHandlers} from './web/text_primitives.ts';
import {viewportElement} from './web/viewport.ts';
import {syncWebLensShiftAttr, viewportHandlers} from './web/viewport_handler.ts';

Object.assign(rt, {
  captureSceneSnapshot,
  clearPendingCompile,
  collectPinnedNavBlobUrls,
  emitHostEvent,
  restoreSceneSnapshot,
  syncDocumentTitle: syncDocumentTitleDom,
  syncWebLensShiftAttr,
  viewportElement,
});

export default {
  ...hostPrimitiveHandlers,
  ...viewportHandlers,
  ...mediaPrimitiveHandlers,
  ...textAndPdfPrimitiveHandlers,
} satisfies HostFunctions;
