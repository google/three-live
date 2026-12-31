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

import {read, rt, showToast, write} from './state.ts';

export function reportPatchFailure(prefix, errMsg) {
  const msg = String(errMsg || 'Fast patch was rejected by viewer');
  write('editError', prefix + ': ' + msg);
  showToast(prefix + ': ' + msg);
}

// TEMPORARY(S4a->S5): Delegates remaining host-side callers (camera-change,
// Escape/pointerup clearSelection, direct_edit) to `src/lib/bridge_client.mjs`.
export function scheduleBridgeContextSync() {
  rt.emitHostEvent({type: 'syncBridgeContext'});
}

// TEMPORARY(S4a->S5): Delegates `sendEdit` / `submitCreate*` bridge edits to
// `src/lib/bridge_client.mjs`.
export function startBridgeEdit(prompt, selections, mode) {
  rt.cancelDirectMediaBuild(true);
  rt.emitHostEvent({
    type: 'startBridgeEdit',
    prompt: String(prompt || ''),
    selections: Array.isArray(selections) ? selections : [],
    mode: String(mode || 'auto'),
  });
}
