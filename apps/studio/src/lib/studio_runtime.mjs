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

import {autoFrameShot, cancelAutoFrame, undoFrame} from './auto_frame.mjs';
import {onBookmarkChange, saveBookmarkView, selectBookmark} from './bookmarks.mjs';
import {
  connectBridge,
  reportPatchFailure,
  scheduleBridgeContextSync,
  selectBridgeRunner,
  setBackendMode,
  setBridgeUrl,
  setEditSpeedMode,
} from './bridge_client.mjs';
import {
  applyCameraRelay,
  centerOnSelection,
  dismissFrameError,
  levelCamera,
  onCameraChange,
  resetCamera,
  setEyeHeight,
  setLensMm,
  setNavigation,
  squareUpSelection,
} from './camera_controller.mjs';
import {
  loadSampleAduDrawings,
  pickCreateFiles,
  pickFiles,
  removeCreateFile,
  submitCreateFiles,
  submitCreateFromMedia,
  submitCreateFromPrompt,
} from './create_files.mjs';
import {
  clearCreateMediaEntries,
  clearCreateOpenEntries,
  syncCreateMediaCapability,
} from './create_queue.mjs';
import {
  cancelDirectMediaBuild,
  clearPendingImage,
  sendEdit,
} from './direct_edit.mjs';
import {onEditResult} from './edit_dispatch.mjs';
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
  dismissPhotoError,
  enterPhotoMode,
  exitPhotoMode,
  onPhotoCaptured,
  openAutoFrameAiSettings,
  openPhotoAiSettings,
  reframePhoto,
  savePhoto,
  setPhotoOrientation,
  sharePhoto,
  shootPhoto,
} from './photo_controller.mjs';
import {photorealRender, renderCycles} from './photo_render.mjs';
import {
  applyProject,
  closeProject,
  closeProjectToHome,
  onSceneError,
  onSceneLoaded,
  reopenBridgeProject,
  syncLifecycleFromRestore,
} from './project_lifecycle.mjs';
import {activateAR, exportModel, openUrl, setRoomPreview} from './scene_actions.mjs';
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
import {
  saveDirectSettings,
  savePhotoAiSettings,
  selectDirectProvider,
  selectPhotoProvider,
} from './settings_controller.mjs';
import {openOnPhone, shareLink} from './share_link.mjs';
import {bootStudio, drainHostEvents} from './studio_boot.mjs';
import {sreg} from './studio_store.mjs';
import {copyPrompt, resetView, setTimeOfDay, setViewOption} from './view_controller.mjs';

let runtimeWired = false;

export function ensureStudioRuntimeWired() {
  if (runtimeWired && sreg.applyProject === applyProject) return;
  runtimeWired = true;
  sreg.applyCameraRelay = applyCameraRelay;
  sreg.applyProject = applyProject;
  sreg.cancelDirectMediaBuild = cancelDirectMediaBuild;
  sreg.clearCreateMediaEntries = clearCreateMediaEntries;
  sreg.clearCreateOpenEntries = clearCreateOpenEntries;
  sreg.closeProjectToHome = closeProjectToHome;
  sreg.connectBridge = connectBridge;
  sreg.notifyScriptModalDiskChange = notifyScriptModalDiskChange;
  sreg.openFromHash = openFromHash;
  sreg.reportPatchFailure = reportPatchFailure;
  sreg.scheduleBridgeContextSync = scheduleBridgeContextSync;
  sreg.syncCreateMediaCapability = syncCreateMediaCapability;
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

function wiredOnCameraChange(args) { ensureStudioRuntimeWired(); return onCameraChange(args); }
function wiredSetNavigation(mode) { ensureStudioRuntimeWired(); return setNavigation(mode); }
function wiredLevelCamera() { ensureStudioRuntimeWired(); return levelCamera(); }
function wiredSetLensMm(mm) { ensureStudioRuntimeWired(); return setLensMm(mm); }
function wiredSetEyeHeight(meters) { ensureStudioRuntimeWired(); return setEyeHeight(meters); }
function wiredCenterOnSelection() { ensureStudioRuntimeWired(); return centerOnSelection(); }
function wiredSquareUpSelection() { ensureStudioRuntimeWired(); return squareUpSelection(); }
function wiredResetCamera() { ensureStudioRuntimeWired(); return resetCamera(); }
function wiredCancelAutoFrame() { ensureStudioRuntimeWired(); return cancelAutoFrame(); }
function wiredUndoFrame() { ensureStudioRuntimeWired(); return undoFrame(); }
function wiredDismissFrameError() { ensureStudioRuntimeWired(); return dismissFrameError(); }
function wiredSetTimeOfDay(args) { ensureStudioRuntimeWired(); return setTimeOfDay(args); }
function wiredSetViewOption(key, value) { ensureStudioRuntimeWired(); return setViewOption(key, value); }
function wiredResetView() { ensureStudioRuntimeWired(); return resetView(); }
function wiredCopyPrompt() { ensureStudioRuntimeWired(); return copyPrompt(); }
function wiredEnterPhotoMode() { ensureStudioRuntimeWired(); return enterPhotoMode(); }
function wiredReframePhoto() { ensureStudioRuntimeWired(); return reframePhoto(); }
function wiredExitPhotoMode() { ensureStudioRuntimeWired(); return exitPhotoMode(); }
function wiredSetPhotoOrientation(o) { ensureStudioRuntimeWired(); return setPhotoOrientation(o); }
function wiredOpenPhotoAiSettings() { ensureStudioRuntimeWired(); return openPhotoAiSettings(); }
function wiredOpenAutoFrameAiSettings() { ensureStudioRuntimeWired(); return openAutoFrameAiSettings(); }
function wiredDismissPhotoError() { ensureStudioRuntimeWired(); return dismissPhotoError(); }
function wiredActivateAR() { ensureStudioRuntimeWired(); return activateAR(); }
function wiredExportModel(format) { ensureStudioRuntimeWired(); return exportModel(format); }
function wiredOpenUrl(args) { ensureStudioRuntimeWired(); return openUrl(args); }
function wiredSelectDirectProvider(provider) { ensureStudioRuntimeWired(); return selectDirectProvider(provider); }
function wiredSaveDirectSettings(opts) { ensureStudioRuntimeWired(); return saveDirectSettings(opts); }
function wiredSelectPhotoProvider(provider) { ensureStudioRuntimeWired(); return selectPhotoProvider(provider); }
function wiredSavePhotoAiSettings(opts) { ensureStudioRuntimeWired(); return savePhotoAiSettings(opts); }
function wiredShootPhoto(args) { ensureStudioRuntimeWired(); return shootPhoto(args); }
function wiredOnPhotoCaptured(args) { ensureStudioRuntimeWired(); return onPhotoCaptured(args); }
function wiredPhotorealRender(args) { ensureStudioRuntimeWired(); return photorealRender(args); }
function wiredRenderCycles(args) { ensureStudioRuntimeWired(); return renderCycles(args); }
function wiredSavePhoto(args) { ensureStudioRuntimeWired(); return savePhoto(args); }
function wiredSharePhoto(args) { ensureStudioRuntimeWired(); return sharePhoto(args); }
function wiredAutoFrameShot() { ensureStudioRuntimeWired(); return autoFrameShot(); }
function wiredClearPendingImage() { ensureStudioRuntimeWired(); return clearPendingImage(); }
function wiredOnEditResult(args) { ensureStudioRuntimeWired(); return onEditResult(args); }
function wiredPickFiles(args) { ensureStudioRuntimeWired(); return pickFiles(args); }
function wiredSendEdit() { ensureStudioRuntimeWired(); return sendEdit(); }
function wiredPickCreateFiles(args) { ensureStudioRuntimeWired(); return pickCreateFiles(args); }
function wiredRemoveCreateFile(args) { ensureStudioRuntimeWired(); return removeCreateFile(args); }
function wiredSubmitCreateFiles() { ensureStudioRuntimeWired(); return submitCreateFiles(); }
function wiredLoadSampleAduDrawings() { ensureStudioRuntimeWired(); return loadSampleAduDrawings(); }
function wiredSubmitCreateFromPrompt(args) { ensureStudioRuntimeWired(); return submitCreateFromPrompt(args); }
function wiredSubmitCreateFromMedia(args) { ensureStudioRuntimeWired(); return submitCreateFromMedia(args); }
function wiredOpenOnPhone() { ensureStudioRuntimeWired(); return openOnPhone(); }
function wiredSetRoomPreview(args) { ensureStudioRuntimeWired(); return setRoomPreview(args); }

export {
  wiredActivateAR as activateAR,
  wiredAutoFrameShot as autoFrameShot,
  wiredBootStudio as bootStudio,
  wiredCancelAutoFrame as cancelAutoFrame,
  wiredCenterOnSelection as centerOnSelection,
  wiredClearPendingImage as clearPendingImage,
  wiredClearSelection as clearSelection,
  wiredCloseCreateDialog as closeCreateDialog,
  wiredCloseProject as closeProject,
  wiredCloseScriptModal as closeScriptModal,
  wiredCompilePastedScript as compilePastedScript,
  wiredConnectBridge as connectBridge,
  wiredCopyPrompt as copyPrompt,
  wiredDismissFrameError as dismissFrameError,
  wiredDismissPhotoError as dismissPhotoError,
  wiredDownloadScript as downloadScript,
  wiredDrainHostEvents as drainHostEvents,
  wiredEnterPhotoMode as enterPhotoMode,
  wiredExitPhotoMode as exitPhotoMode,
  wiredExportModel as exportModel,
  wiredHideSelectedMeshes as hideSelectedMeshes,
  wiredLevelCamera as levelCamera,
  wiredLoadDemoById as loadDemoById,
  wiredLoadSampleAduDrawings as loadSampleAduDrawings,
  wiredLoadStarterScript as loadStarterScript,
  wiredOnBookmarkChange as onBookmarkChange,
  wiredOnCameraChange as onCameraChange,
  wiredOnEditResult as onEditResult,
  wiredOnMeshClick as onMeshClick,
  wiredOnPhotoCaptured as onPhotoCaptured,
  onSceneError,
  wiredOnSceneLoaded as onSceneLoaded,
  wiredOpenAutoFrameAiSettings as openAutoFrameAiSettings,
  wiredOpenCreateDialog as openCreateDialog,
  wiredOpenFromUrl as openFromUrl,
  wiredOpenOnPhone as openOnPhone,
  wiredOpenPhotoAiSettings as openPhotoAiSettings,
  wiredOpenScriptModal as openScriptModal,
  wiredOpenUrl as openUrl,
  wiredPhotorealRender as photorealRender,
  wiredPickCreateFiles as pickCreateFiles,
  wiredPickFiles as pickFiles,
  wiredRecompileScript as recompileScript,
  wiredReframePhoto as reframePhoto,
  wiredReloadScriptFromDisk as reloadScriptFromDisk,
  wiredRemoveCreateFile as removeCreateFile,
  wiredRemoveSelection as removeSelection,
  wiredRenderCycles as renderCycles,
  wiredReopenBridgeProject as reopenBridgeProject,
  wiredResetCamera as resetCamera,
  wiredResetView as resetView,
  wiredRestoreVersion as restoreVersion,
  wiredSaveBookmarkView as saveBookmarkView,
  wiredSaveDirectSettings as saveDirectSettings,
  wiredSavePhoto as savePhoto,
  wiredSavePhotoAiSettings as savePhotoAiSettings,
  wiredSelectBookmark as selectBookmark,
  selectBridgeRunner,
  wiredSelectDirectProvider as selectDirectProvider,
  wiredSelectPhotoProvider as selectPhotoProvider,
  wiredSendEdit as sendEdit,
  wiredSetBackendMode as setBackendMode,
  setBridgeUrl,
  wiredSetCreateMediaWorkflow as setCreateMediaWorkflow,
  wiredSetCreatePromptWorkflow as setCreatePromptWorkflow,
  setEditSpeedMode,
  wiredSetEyeHeight as setEyeHeight,
  wiredSetLensMm as setLensMm,
  wiredSetNavigation as setNavigation,
  wiredSetPhotoOrientation as setPhotoOrientation,
  wiredSetRoomPreview as setRoomPreview,
  wiredSetTimeOfDay as setTimeOfDay,
  wiredSetViewOption as setViewOption,
  wiredShareLink as shareLink,
  wiredSharePhoto as sharePhoto,
  wiredShootPhoto as shootPhoto,
  wiredSquareUpSelection as squareUpSelection,
  wiredSubmitCreateFiles as submitCreateFiles,
  wiredSubmitCreateFromMedia as submitCreateFromMedia,
  wiredSubmitCreateFromPrompt as submitCreateFromPrompt,
  wiredUndoFrame as undoFrame,
  wiredUndoVersion as undoVersion,
};
