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
import {
  cycleAnimationSpeed,
  onAnimationTick,
  restartAnimation,
  seekAnimationPermille,
  selectAnimationClip,
  setAnimationSpeed,
  toggleAnimationLoop,
  toggleAnimationPlay,
} from './animation_controller.mjs';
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
  applyScratchSource,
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
import {confirmLeaveHome, requestGoHome, resumeLocalScene} from './navigation.mjs';
import {
  applyProject,
  closeProject,
  closeProjectToHome,
  onSceneError,
  onSceneLoaded,
  reopenBridgeProject,
  syncLifecycleFromRestore,
} from './project_lifecycle.mjs';
import {resetAllPluginStates} from './plugin_sync.mjs';
import {
  cycleRobotReplaySpeed,
  loadRobotRecordingUrl,
  onRoboticsReplayTick,
  onRoboticsState,
  pickRobotRecordingFile,
  resetRobotPose,
  seekRobotReplayPermille,
  setRobotJoint,
  setRobotJointPermille,
  toggleRobotFrames,
  toggleRobotReplayLoop,
  toggleRobotReplayPlay,
  unloadRobotRecording,
} from './robotics_controller.mjs';
import {onVariantApplied, selectVariant} from './variants_controller.mjs';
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
import {bootStudio, stopHostEventListener} from './studio_boot.mjs';
import {sreg} from './studio_store.mjs';
import {copyPrompt, resetView, setTimeOfDay, setViewOption} from './view_controller.mjs';

export function ensureStudioRuntimeWired() {
  if (sreg.applyProject === applyProject) return;
  sreg.applyCameraRelay = applyCameraRelay;
  sreg.applyProject = applyProject;
  sreg.applyScratchSource = applyScratchSource;
  sreg.cancelDirectMediaBuild = cancelDirectMediaBuild;
  sreg.clearCreateMediaEntries = clearCreateMediaEntries;
  sreg.clearCreateOpenEntries = clearCreateOpenEntries;
  sreg.closeProject = closeProject;
  sreg.closeProjectToHome = closeProjectToHome;
  sreg.connectBridge = connectBridge;
  sreg.notifyScriptModalDiskChange = notifyScriptModalDiskChange;
  sreg.openFromHash = openFromHash;
  sreg.reportPatchFailure = reportPatchFailure;
  sreg.resetRoboticsState = resetAllPluginStates;
  sreg.scheduleBridgeContextSync = scheduleBridgeContextSync;
  sreg.syncCreateMediaCapability = syncCreateMediaCapability;
  sreg.syncLifecycleFromRestore = syncLifecycleFromRestore;
}

ensureStudioRuntimeWired();

export {
  activateAR,
  autoFrameShot,
  bootStudio,
  cancelAutoFrame,
  centerOnSelection,
  clearPendingImage,
  clearSelection,
  closeCreateDialog,
  closeProject,
  closeScriptModal,
  compilePastedScript,
  confirmLeaveHome,
  connectBridge,
  copyPrompt,
  cycleAnimationSpeed,
  cycleRobotReplaySpeed,
  dismissFrameError,
  dismissPhotoError,
  downloadScript,
  enterPhotoMode,
  exitPhotoMode,
  exportModel,
  hideSelectedMeshes,
  levelCamera,
  loadDemoById,
  loadRobotRecordingUrl,
  loadSampleAduDrawings,
  loadStarterScript,
  onAnimationTick,
  onBookmarkChange,
  onCameraChange,
  onEditResult,
  onMeshClick,
  onPhotoCaptured,
  onRoboticsReplayTick,
  onRoboticsState,
  onSceneError,
  onSceneLoaded,
  onVariantApplied,
  openAutoFrameAiSettings,
  openCreateDialog,
  openFromUrl,
  openOnPhone,
  openPhotoAiSettings,
  openScriptModal,
  openUrl,
  photorealRender,
  pickCreateFiles,
  pickFiles,
  pickRobotRecordingFile,
  recompileScript,
  reframePhoto,
  reloadScriptFromDisk,
  removeCreateFile,
  removeSelection,
  renderCycles,
  reopenBridgeProject,
  requestGoHome,
  resetCamera,
  resetRobotPose,
  resetView,
  restartAnimation,
  restoreVersion,
  resumeLocalScene,
  saveBookmarkView,
  saveDirectSettings,
  savePhoto,
  savePhotoAiSettings,
  seekAnimationPermille,
  seekRobotReplayPermille,
  selectAnimationClip,
  selectBookmark,
  selectBridgeRunner,
  selectDirectProvider,
  selectPhotoProvider,
  selectVariant,
  sendEdit,
  setAnimationSpeed,
  setBackendMode,
  setBridgeUrl,
  setCreateMediaWorkflow,
  setCreatePromptWorkflow,
  setEditSpeedMode,
  setEyeHeight,
  setLensMm,
  setNavigation,
  setPhotoOrientation,
  setRobotJoint,
  setRobotJointPermille,
  setRoomPreview,
  setTimeOfDay,
  setViewOption,
  shareLink,
  sharePhoto,
  shootPhoto,
  squareUpSelection,
  stopHostEventListener,
  submitCreateFiles,
  submitCreateFromMedia,
  submitCreateFromPrompt,
  toggleAnimationLoop,
  toggleAnimationPlay,
  toggleRobotFrames,
  toggleRobotReplayLoop,
  toggleRobotReplayPlay,
  undoFrame,
  undoVersion,
  unloadRobotRecording,
};
