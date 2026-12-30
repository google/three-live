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

/**
 * Acyclic wiring entry point for shared `src/lib/` Studio controllers imported
 * by `src/index.tsx`.
 */

import {
  connectBridge,
  scheduleBridgeContextSync,
  selectBridgeRunner,
  setBackendMode,
  setBridgeUrl,
  setEditSpeedMode,
} from './bridge_client.mjs';
import {
  applyProject,
  closeProject,
  closeProjectToHome,
  onSceneError,
  onSceneLoaded,
  reopenBridgeProject,
  syncLifecycleFromRestore,
} from './project_lifecycle.mjs';
import {
  loadDemoById,
  openFromHash,
  openFromUrl,
} from './scene_open.mjs';
import {
  clearSelection,
  hideSelectedMeshes,
  onMeshClick,
  removeSelection,
} from './selection.mjs';
import {bootStudio, drainHostEvents} from './studio_boot.mjs';
import {sreg} from './studio_store.mjs';

let runtimeWired = false;

export function ensureStudioRuntimeWired() {
  if (runtimeWired && sreg.applyProject === applyProject) return;
  runtimeWired = true;
  sreg.applyProject = applyProject;
  sreg.closeProjectToHome = closeProjectToHome;
  sreg.connectBridge = connectBridge;
  sreg.openFromHash = openFromHash;
  sreg.scheduleBridgeContextSync = scheduleBridgeContextSync;
  sreg.syncLifecycleFromRestore = syncLifecycleFromRestore;
}

function wiredBootStudio() {
  ensureStudioRuntimeWired();
  return bootStudio();
}

function wiredConnectBridge(rawUrl, silent, skipProject, navOpts) {
  ensureStudioRuntimeWired();
  return connectBridge(rawUrl, silent, skipProject, navOpts);
}

function wiredCloseProject() {
  ensureStudioRuntimeWired();
  return closeProject();
}

function wiredReopenBridgeProject() {
  ensureStudioRuntimeWired();
  return reopenBridgeProject();
}

function wiredLoadDemoById(id, updateHash) {
  ensureStudioRuntimeWired();
  return loadDemoById(id, updateHash);
}

function wiredOpenFromUrl(raw) {
  ensureStudioRuntimeWired();
  return openFromUrl(raw);
}

function wiredOnSceneLoaded(ev) {
  ensureStudioRuntimeWired();
  return onSceneLoaded(ev);
}

function wiredOnMeshClick(ev) {
  ensureStudioRuntimeWired();
  return onMeshClick(ev);
}

function wiredClearSelection() {
  ensureStudioRuntimeWired();
  return clearSelection();
}

function wiredRemoveSelection(mesh) {
  ensureStudioRuntimeWired();
  return removeSelection(mesh);
}

function wiredHideSelectedMeshes() {
  ensureStudioRuntimeWired();
  return hideSelectedMeshes();
}

function wiredDrainHostEvents() {
  ensureStudioRuntimeWired();
  return drainHostEvents();
}

function wiredSetBackendMode(mode) {
  ensureStudioRuntimeWired();
  return setBackendMode(mode);
}

export {
  wiredBootStudio as bootStudio,
  wiredClearSelection as clearSelection,
  wiredCloseProject as closeProject,
  wiredConnectBridge as connectBridge,
  wiredDrainHostEvents as drainHostEvents,
  wiredHideSelectedMeshes as hideSelectedMeshes,
  wiredLoadDemoById as loadDemoById,
  wiredOnMeshClick as onMeshClick,
  onSceneError,
  wiredOnSceneLoaded as onSceneLoaded,
  wiredOpenFromUrl as openFromUrl,
  wiredRemoveSelection as removeSelection,
  wiredReopenBridgeProject as reopenBridgeProject,
  selectBridgeRunner,
  wiredSetBackendMode as setBackendMode,
  setBridgeUrl,
  setEditSpeedMode,
};
