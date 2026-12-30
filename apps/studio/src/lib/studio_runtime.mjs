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

import {onBookmarkChange, saveBookmarkView, selectBookmark} from './bookmarks.mjs';
import {
  connectBridge,
  scheduleBridgeContextSync,
  selectBridgeRunner,
  setBackendMode,
  setBridgeUrl,
  setEditSpeedMode,
} from './bridge_client.mjs';
import {
  closeCreateDialog,
  compilePastedScript,
  loadStarterScript,
  openCreateDialog,
  setCreateMediaWorkflow,
  setCreatePromptWorkflow,
} from './create_controller.mjs';
import {restoreVersion, undoVersion} from './history.mjs';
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
  closeScriptModal,
  downloadScript,
  notifyScriptModalDiskChange,
  openScriptModal,
  recompileScript,
  reloadScriptFromDisk,
} from './script_controller.mjs';
import {
  clearSelection,
  hideSelectedMeshes,
  onMeshClick,
  removeSelection,
} from './selection.mjs';
import {shareLink} from './share_link.mjs';
import {bootStudio, drainHostEvents} from './studio_boot.mjs';
import {sreg} from './studio_store.mjs';

let runtimeWired = false;

export function ensureStudioRuntimeWired() {
  if (runtimeWired && sreg.applyProject === applyProject) return;
  runtimeWired = true;
  sreg.applyProject = applyProject;
  sreg.closeProjectToHome = closeProjectToHome;
  sreg.connectBridge = connectBridge;
  sreg.notifyScriptModalDiskChange = notifyScriptModalDiskChange;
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

function wiredRestoreVersion(versionId) {
  ensureStudioRuntimeWired();
  return restoreVersion(versionId);
}

function wiredUndoVersion() {
  ensureStudioRuntimeWired();
  return undoVersion();
}

function wiredOnBookmarkChange(ev) {
  ensureStudioRuntimeWired();
  return onBookmarkChange(ev);
}

function wiredSelectBookmark(name) {
  ensureStudioRuntimeWired();
  return selectBookmark(name);
}

function wiredSaveBookmarkView(name) {
  ensureStudioRuntimeWired();
  return saveBookmarkView(name);
}

function wiredShareLink() {
  ensureStudioRuntimeWired();
  return shareLink();
}

function wiredOpenCreateDialog(args) {
  ensureStudioRuntimeWired();
  return openCreateDialog(args);
}

function wiredCloseCreateDialog() {
  ensureStudioRuntimeWired();
  return closeCreateDialog();
}

function wiredSetCreateMediaWorkflow(workflow) {
  ensureStudioRuntimeWired();
  return setCreateMediaWorkflow(workflow);
}

function wiredSetCreatePromptWorkflow(workflow) {
  ensureStudioRuntimeWired();
  return setCreatePromptWorkflow(workflow);
}

function wiredLoadStarterScript() {
  ensureStudioRuntimeWired();
  return loadStarterScript();
}

function wiredCompilePastedScript(args) {
  ensureStudioRuntimeWired();
  return compilePastedScript(args);
}

function wiredOpenScriptModal(args) {
  ensureStudioRuntimeWired();
  return openScriptModal(args);
}

function wiredCloseScriptModal() {
  ensureStudioRuntimeWired();
  return closeScriptModal();
}

function wiredReloadScriptFromDisk() {
  ensureStudioRuntimeWired();
  return reloadScriptFromDisk();
}

function wiredRecompileScript(args) {
  ensureStudioRuntimeWired();
  return recompileScript(args);
}

function wiredDownloadScript(args) {
  ensureStudioRuntimeWired();
  return downloadScript(args);
}

export {
  wiredBootStudio as bootStudio,
  wiredClearSelection as clearSelection,
  wiredCloseCreateDialog as closeCreateDialog,
  wiredCloseProject as closeProject,
  wiredCloseScriptModal as closeScriptModal,
  wiredCompilePastedScript as compilePastedScript,
  wiredConnectBridge as connectBridge,
  wiredDownloadScript as downloadScript,
  wiredDrainHostEvents as drainHostEvents,
  wiredHideSelectedMeshes as hideSelectedMeshes,
  wiredLoadDemoById as loadDemoById,
  wiredLoadStarterScript as loadStarterScript,
  wiredOnBookmarkChange as onBookmarkChange,
  wiredOnMeshClick as onMeshClick,
  onSceneError,
  wiredOnSceneLoaded as onSceneLoaded,
  wiredOpenCreateDialog as openCreateDialog,
  wiredOpenFromUrl as openFromUrl,
  wiredOpenScriptModal as openScriptModal,
  wiredRecompileScript as recompileScript,
  wiredReloadScriptFromDisk as reloadScriptFromDisk,
  wiredRemoveSelection as removeSelection,
  wiredReopenBridgeProject as reopenBridgeProject,
  wiredRestoreVersion as restoreVersion,
  wiredSaveBookmarkView as saveBookmarkView,
  wiredSelectBookmark as selectBookmark,
  selectBridgeRunner,
  wiredSetBackendMode as setBackendMode,
  setBridgeUrl,
  wiredSetCreateMediaWorkflow as setCreateMediaWorkflow,
  wiredSetCreatePromptWorkflow as setCreatePromptWorkflow,
  setEditSpeedMode,
  wiredShareLink as shareLink,
  wiredUndoVersion as undoVersion,
};
