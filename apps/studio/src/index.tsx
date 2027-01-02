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

import {ThreeLive} from '@aether/three-live';

import {
  computeHideAllLayers,
  computeLayerFilter,
  computeShowAllLayers,
  computeSoloLayer,
  computeToggleLayer,
} from './lib/layers.mjs';
import {computeSolarDateState} from './lib/solar.mjs';
import {
  activateAR as runActivateAR,
  autoFrameShot as runAutoFrameShot,
  bootStudio,
  stopHostEventListener,
  cancelAutoFrame as runCancelAutoFrame,
  centerOnSelection as runCenterOnSelection,
  clearSelection,
  closeCreateDialog as runCloseCreateDialog,
  closeProject,
  closeScriptModal as runCloseScriptModal,
  compilePastedScript as runCompilePastedScript,
  confirmLeaveHome as runConfirmLeaveHome,
  connectBridge,
  copyPrompt as runCopyPrompt,
  cycleAnimationSpeed as runCycleAnimationSpeed,
  cycleRobotReplaySpeed as runCycleRobotReplaySpeed,
  dismissFrameError as runDismissFrameError,
  dismissPhotoError as runDismissPhotoError,
  downloadScript as runDownloadScript,
  enterPhotoMode as runEnterPhotoMode,
  exitPhotoMode as runExitPhotoMode,
  exportModel as runExportModel,
  hideSelectedMeshes,
  levelCamera as runLevelCamera,
  loadDemoById,
  loadStarterScript as runLoadStarterScript,
  onAnimationTick as runOnAnimationTick,
  onBookmarkChange as runBookmarkChange,
  onCameraChange as runCameraChange,
  onMeshClick,
  onPhotoCaptured as runOnPhotoCaptured,
  onRoboticsReplayTick as runOnRoboticsReplayTick,
  onRoboticsState as runOnRoboticsState,
  onSceneError,
  onSceneLoaded,
  onVariantApplied as runOnVariantApplied,
  openAutoFrameAiSettings as runOpenAutoFrameAiSettings,
  openCreateDialog as runOpenCreateDialog,
  openFromUrl,
  openPhotoAiSettings as runOpenPhotoAiSettings,
  openScriptModal as runOpenScriptModal,
  openUrl as runOpenUrl,
  photorealRender as runPhotorealRender,
  recompileScript as runRecompileScript,
  reframePhoto as runReframePhoto,
  reloadScriptFromDisk as runReloadScriptFromDisk,
  removeSelection,
  renderCycles as runRenderCycles,
  reopenBridgeProject,
  requestGoHome as runRequestGoHome,
  resetCamera as runResetCamera,
  resetRobotPose as runResetRobotPose,
  resetView as runResetView,
  restartAnimation as runRestartAnimation,
  restoreVersion as runRestoreVersion,
  resumeLocalScene as runResumeLocalScene,
  saveBookmarkView as runSaveBookmarkView,
  saveDirectSettings as runSaveDirectSettings,
  savePhoto as runSavePhoto,
  savePhotoAiSettings as runSavePhotoAiSettings,
  seekAnimationPermille as runSeekAnimationPermille,
  seekRobotReplayPermille as runSeekRobotReplayPermille,
  selectAnimationClip as runSelectAnimationClip,
  selectBookmark as runSelectBookmark,
  selectBridgeRunner,
  selectDirectProvider as runSelectDirectProvider,
  selectPhotoProvider as runSelectPhotoProvider,
  selectVariant as runSelectVariant,
  setAnimationSpeed as runSetAnimationSpeed,
  setBackendMode as applyBackendMode,
  setBridgeUrl as applyBridgeUrl,
  setCreateMediaWorkflow as applyCreateMediaWorkflow,
  setCreatePromptWorkflow as applyCreatePromptWorkflow,
  setEditSpeedMode as applyEditSpeedMode,
  setEyeHeight as runSetEyeHeight,
  setLensMm as runSetLensMm,
  setNavigation as applyNavigation,
  setPhotoOrientation as runSetPhotoOrientation,
  setRobotJointPermille as runSetRobotJointPermille,
  setTimeOfDay as applyTimeOfDay,
  setViewOption as applyViewOption,
  shareLink as runShareLink,
  sharePhoto as runSharePhoto,
  shootPhoto as runShootPhoto,
  squareUpSelection as runSquareUpSelection,
  undoFrame as runUndoFrame,
  undoVersion as runUndoVersion,
  clearPendingImage as runClearPendingImage,
  onEditResult as runOnEditResult,
  pickFiles as runPickFiles,
  sendEdit as runSendEdit,
  pickCreateFiles as runPickCreateFiles,
  removeCreateFile as runRemoveCreateFile,
  submitCreateFiles as runSubmitCreateFiles,
  loadSampleAduDrawings as runLoadSampleAduDrawings,
  submitCreateFromPrompt as runSubmitCreateFromPrompt,
  submitCreateFromMedia as runSubmitCreateFromMedia,
  openOnPhone as runOpenOnPhone,
  pickRobotRecordingFile as runPickRobotRecordingFile,
  setRoomPreview as runSetRoomPreview,
  toggleAnimationLoop as runToggleAnimationLoop,
  toggleAnimationPlay as runToggleAnimationPlay,
  toggleRobotFrames as runToggleRobotFrames,
  toggleRobotReplayLoop as runToggleRobotReplayLoop,
  toggleRobotReplayPlay as runToggleRobotReplayPlay,
  unloadRobotRecording as runUnloadRobotRecording,
} from './lib/studio_runtime.mjs';
import {
  clearScheduledToast,
  computeBridgeCommandCopy,
  computeCreateAiSettingsState,
  computeRevertScriptState,
  copyTextWithToast,
  isWebEnvironment,
  scheduleToast,
} from './lib/ui_actions.mjs';
import {
  computeClearMeasure,
  computeMeasureComplete,
  computeMeasureStart,
  computeRestoreHiddenMeshes,
  computeToggleCutaway,
} from './lib/view_options.mjs';

import {BackendModal} from './components/BackendModal';
import {BookmarkStrip} from './components/BookmarkStrip';
import {BottomDock, ArHint, ArPill} from './components/BottomDock';
import {CreateModal} from './components/CreateModal';
import {Drawer} from './components/Drawer';
import {EmptyGallery} from './components/EmptyGallery';
import {PhotoOverlay} from './components/PhotoOverlay';
import {ReplayDock} from './components/ReplayDock';
import {ScriptModal} from './components/ScriptModal';
import {SunPopover} from './components/SunPopover';
import {TopHud} from './components/TopHud';
import {
  ViewfinderBottomBar,
  ViewfinderFrameControls,
  ViewfinderMatte,
  ViewfinderTopBar,
} from './components/ViewfinderHud';

export const metadata = {
  title: 'Three-Live Studio',
  description: 'Generic multiplatform 3D viewer and AI-assisted scene editor.',
};

export default function StudioApp() {
  const isWide = useMedia('(min-width: 640px)');

  // Scene & model state
  const [title, setTitle] = useState('Three-Live Studio');
  const [subtitle, setSubtitle] = useState('');
  const [modelUrl, setModelUrl] = useState('');
  const [inlineCode, setInlineCode] = useState('');
  const [hasModel, setHasModel] = useState(false);
  const [appReady, setAppReady] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [resumeLocalTitle, setResumeLocalTitle] = useState('');
  const [demoScenes, setDemoScenes] = useState([]);
  const [activeDemoId, setActiveDemoId] = useState('');
  const [entryFile, setEntryFile] = useState('');
  const [modelFile, setModelFile] = useState('');
  const [modelBytesLabel, setModelBytesLabel] = useState('0 B');
  const [meshCount, setMeshCount] = useState(0);
  const [triCount, setTriCount] = useState(0);

  // Camera & navigation state (metadata-driven)
  const [hasWalkable, setHasWalkable] = useState(false);
  const [hasBookmarks, setHasBookmarks] = useState(false);
  const [bookmarkNames, setBookmarkNames] = useState([]);
  const [activeBookmark, setActiveBookmark] = useState('');
  const [viewerBookmarkName, setViewerBookmarkName] = useState('');
  const [navigation, setNavigation] = useState('orbit');
  const [walkFov, setWalkFov] = useState(70);
  const [lastCameraOrbit, setLastCameraOrbit] = useState('');
  const [pinnedCameraOrbit, setPinnedCameraOrbit] = useState('');
  const [pinnedCameraTarget, setPinnedCameraTarget] = useState('');
  const [defaultCameraOrbit, setDefaultCameraOrbit] = useState('');
  const [defaultCameraTarget, setDefaultCameraTarget] = useState('');
  const [defaultFieldOfView, setDefaultFieldOfView] = useState('');
  const [defaultMinFieldOfView, setDefaultMinFieldOfView] = useState('');
  const [defaultMaxFieldOfView, setDefaultMaxFieldOfView] = useState('');
  const [fieldOfView, setFieldOfView] = useState('');
  const [minFieldOfView, setMinFieldOfView] = useState('');
  const [maxFieldOfView, setMaxFieldOfView] = useState('');
  const [cameraLensShift, setCameraLensShift] = useState(0);
  const [cutawayMode, setCutawayMode] = useState('auto');
  const [hiddenMeshList, setHiddenMeshList] = useState([]);
  const [hiddenMeshesStr, setHiddenMeshesStr] = useState('');
  const [cameraAction, setCameraAction] = useState('');
  const [frameIsLevel, setFrameIsLevel] = useState(false);
  const [frameLensMm, setFrameLensMm] = useState(0);
  const [frameEyeHeight, setFrameEyeHeight] = useState(1.65);
  const [frameSaveOpen, setFrameSaveOpen] = useState(false);
  const [frameSaveName, setFrameSaveName] = useState('');
  const [frameAutoBusy, setFrameAutoBusy] = useState(false);
  const [frameAutoStatus, setFrameAutoStatus] = useState('');
  const [frameAutoError, setFrameAutoError] = useState('');
  const [frameHasUndo, setFrameHasUndo] = useState(false);
  const [savedBookmarkCount, setSavedBookmarkCount] = useState(0);
  const [minCameraOrbit, setMinCameraOrbit] = useState('');
  const [maxCameraOrbit, setMaxCameraOrbit] = useState('');
  const [cameraResetKey, setCameraResetKey] = useState(0);
  const [isLoadingModel, setIsLoadingModel] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState('Loading model…');
  const [arAvailable, setArAvailable] = useState(false);

  // View, inspect & XR controls (reactive <ThreeLive> props)
  const [viewerAutoplay, setViewerAutoplay] = useState(false);
  const [autoRotate, setAutoRotate] = useState(false);
  const [viewExposure, setViewExposure] = useState(1.0);
  const [viewExposureAuto, setViewExposureAuto] = useState(false);
  const [viewExposureAttr, setViewExposureAttr] = useState('1.0');
  const [viewExposureLabel, setViewExposureLabel] = useState('1.00');
  const [viewExposureMin, setViewExposureMin] = useState('');
  const [viewExposureMax, setViewExposureMax] = useState('');
  const [viewExposureSpeed, setViewExposureSpeed] = useState('');
  const [viewToneMapping, setViewToneMapping] = useState('neutral');
  const [viewEnvironmentImage, setViewEnvironmentImage] = useState('');
  const [viewBloom, setViewBloom] = useState(0);
  const [viewBloomLabel, setViewBloomLabel] = useState('0.00');
  const [viewBloomThreshold, setViewBloomThreshold] = useState('');
  const [viewBloomRadius, setViewBloomRadius] = useState('');
  const [viewDaylightLamps, setViewDaylightLamps] = useState('');
  const [viewShadowMaps, setViewShadowMaps] = useState('');
  const [viewShadowMapSize, setViewShadowMapSize] = useState('');
  const [viewMaxActiveLocalLights, setViewMaxActiveLocalLights] = useState('');
  const [viewMaxLocalShadowLights, setViewMaxLocalShadowLights] = useState('');
  const [viewAmbientOcclusion, setViewAmbientOcclusion] = useState('off');
  const [viewAmbientOcclusionIntensity, setViewAmbientOcclusionIntensity] = useState('');
  const [viewAmbientOcclusionRadius, setViewAmbientOcclusionRadius] = useState('');
  const [viewAmbientOcclusionQuality, setViewAmbientOcclusionQuality] = useState('auto');
  const [explode, setExplode] = useState(0);
  const [explodeLabel, setExplodeLabel] = useState('0%');
  const [sectionAxis, setSectionAxis] = useState('none');
  const [sectionOffset, setSectionOffset] = useState(0.5);
  const [sectionOffsetLabel, setSectionOffsetLabel] = useState('50%');
  const [sectionFlipped, setSectionFlipped] = useState(false);
  const [sectionCap, setSectionCap] = useState('solid');
  const [sectionPlane, setSectionPlane] = useState('none');
  const [spatialMeasure, setSpatialMeasure] = useState('none');
  const [measureReadout, setMeasureReadout] = useState('');
  const [measureClearRevision, setMeasureClearRevision] = useState(0);
  const [xrDevice, setXrDevice] = useState('phone');
  const [xrEnterLabel, setXrEnterLabel] = useState('Enter AR');
  const [arPill, setArPill] = useState(false);
  const [arIsStill, setArIsStill] = useState(false);
  const [arScale, setArScale] = useState('auto');
  const [arPlacement, setArPlacement] = useState('floor');
  const [arKey, setArKey] = useState(0);
  const [arStatus, setArStatus] = useState('off');
  const [headsetOptionsOpen, setHeadsetOptionsOpen] = useState(false);
  const [phoneQrOpen, setPhoneQrOpen] = useState(false);
  const [phoneQr, setPhoneQr] = useState('');
  const [phoneQrNote, setPhoneQrNote] = useState('');
  const [roomPreview, setRoomPreview] = useState(false);
  const [roomBusy, setRoomBusy] = useState(false);
  const [modelSize, setModelSize] = useState('');
  const [xrTraitsSummary, setXrTraitsSummary] = useState('');
  const [xrPhysicsCount, setXrPhysicsCount] = useState(0);
  const [xrDepth, setXrDepth] = useState('none');
  const [xrHands, setXrHands] = useState('none');

  // Optional solar lighting state (shown only when scene declares hasSolar)
  const [hasSolar, setHasSolar] = useState(false);
  const [solarDate, setSolarDate] = useState('');
  const [solarLatitude, setSolarLatitude] = useState('');
  const [solarLongitude, setSolarLongitude] = useState('');
  const [solarTz, setSolarTz] = useState(0);
  const [northYaw, setNorthYaw] = useState('');
  const [timeOfDay, setTimeOfDay] = useState(12.0);
  const [timeOfDayExpr, setTimeOfDayExpr] = useState('12');
  const [timeOfDayLabel, setTimeOfDayLabel] = useState('12:00');
  const [viewMood, setViewMood] = useState('');
  const [sunriseHour, setSunriseHour] = useState(6.0);
  const [sunsetHour, setSunsetHour] = useState(20.0);
  const [sunriseLabel, setSunriseLabel] = useState('06:00');
  const [sunsetLabel, setSunsetLabel] = useState('20:00');

  // Optional layers state (hidden when scene declares no layers)
  const [layerNames, setLayerNames] = useState([]);
  const [layerRows, setLayerRows] = useState([]);
  const [hiddenLayerList, setHiddenLayerList] = useState([]);
  const [hiddenLayersStr, setHiddenLayersStr] = useState('');
  const [soloLayer, setSoloLayer] = useState('');
  const [layerFilter, setLayerFilter] = useState('');
  const [visibleLayerCount, setVisibleLayerCount] = useState(0);
  const [hiddenLayerCount, setHiddenLayerCount] = useState(0);

  // Popover, drawer & modal visibility
  const [layersOpen, setLayersOpen] = useState(false);
  const [sunOpen, setSunOpen] = useState(false);
  const [frameOpen, setFrameOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('edit');
  const [editLogsOpen, setEditLogsOpen] = useState(false);
  const [sheetDetent, setSheetDetent] = useState('half');
  const [backendModalOpen, setBackendModalOpen] = useState(false);
  const [backendModalTab, setBackendModalTab] = useState('');
  const [backendModalNotice, setBackendModalNotice] = useState('');
  const [backendModalContext, setBackendModalContext] = useState('');
  const [bridgeSetupOpen, setBridgeSetupOpen] = useState(false);
  const [checksExpanded, setChecksExpanded] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [toastMessage, setToastMessage] = useState('');

  // AI backend configuration
  const [backendMode, setBackendMode] = useState('bridge');
  const [bridgeUrl, setBridgeUrl] = useState('');
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [bridgeHasAgent, setBridgeHasAgent] = useState(false);
  const [bridgeHasPhotoreal, setBridgeHasPhotoreal] = useState(false);
  const [bridgeHasAutoFrame, setBridgeHasAutoFrame] = useState(false);
  const [bridgeHasCycles, setBridgeHasCycles] = useState(false);
  const [canRenderCycles, setCanRenderCycles] = useState(false);
  const [bridgeScratchActive, setBridgeScratchActive] = useState(false);
  const [bridgeCyclesLabel, setBridgeCyclesLabel] = useState('Blender Cycles');
  const [bridgeAgent, setBridgeAgent] = useState('');
  const [bridgeLiveWatch, setBridgeLiveWatch] = useState(false);
  const [bridgeSetupRunner, setBridgeSetupRunner] = useState('antigravity');
  const [bridgeSetupCmd, setBridgeSetupCmd] = useState(
    'node apps/studio/bridge/cli.mjs --runner antigravity --project .',
  );
  const [bridgeMcpCmd, setBridgeMcpCmd] = useState('node apps/studio/bridge/cli.mjs mcp');
  const [bridgeOriginHint, setBridgeOriginHint] = useState('');
  const [bridgeError, setBridgeError] = useState('');
  const [backendDotColor, setBackendDotColor] = useState('#94a3b8');
  const [backendStatusLabel, setBackendStatusLabel] = useState('Offline');
  const [directProvider, setDirectProvider] = useState('gemini');
  const [directEndpoint, setDirectEndpoint] = useState('');
  const [directModel, setDirectModel] = useState('gemini-2.5-flash');
  const [directImageModel, setDirectImageModel] = useState('');
  const [directApiKey, setDirectApiKey] = useState('');
  const [directHasKey, setDirectHasKey] = useState(false);
  const [photoProvider, setPhotoProvider] = useState('');
  const [photoImageModel, setPhotoImageModel] = useState('');
  const [photoApiKey, setPhotoApiKey] = useState('');
  const [photoHasKey, setPhotoHasKey] = useState(false);
  const [photoSettingsOpen, setPhotoSettingsOpen] = useState(false);

  // Photo Preview Overlay & Live Viewfinder state
  const [photoMode, setPhotoMode] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [vfPadX, setVfPadX] = useState('0px');
  const [vfPadY, setVfPadY] = useState('0px');
  const [vfFrameW, setVfFrameW] = useState('100%');
  const [vfFrameH, setVfFrameH] = useState('100%');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoRendering, setPhotoRendering] = useState(false);
  const [photoRenderSource, setPhotoRenderSource] = useState('');
  const [photoPendingSource, setPhotoPendingSource] = useState('');
  const [photoErrorSource, setPhotoErrorSource] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [photoViewMode, setPhotoViewMode] = useState('3d');
  const [photoOrientation, setPhotoOrientation] = useState('');
  const [photoSplitPct, setPhotoSplitPct] = useState(50);
  const [photo3dDataUrl, setPhoto3dDataUrl] = useState('');
  const [photoRealDataUrl, setPhotoRealDataUrl] = useState('');
  const [photoWidth, setPhotoWidth] = useState(0);
  const [photoHeight, setPhotoHeight] = useState(0);
  const [photoStageW, setPhotoStageW] = useState('640px');
  const [photoStageH, setPhotoStageH] = useState('400px');
  const [photoScenePrompt, setPhotoScenePrompt] = useState('');
  const [photoTweak, setPhotoTweak] = useState('');
  const [photoCanPhotoreal, setPhotoCanPhotoreal] = useState(false);
  const [photoBackendLabel, setPhotoBackendLabel] = useState('');
  const [photoCanNativeShare, setPhotoCanNativeShare] = useState(false);
  const [photoCaptureOptions, setPhotoCaptureOptions] = useState('{"scale":2,"maxDimension":2048}');
  const [photoCaptureRevision, setPhotoCaptureRevision] = useState(0);

  // Editing, selection, progress & versions
  const [selections, setSelections] = useState([]);
  const [selectedMeshes, setSelectedMeshes] = useState('');
  const [editSpeedMode, setEditSpeedMode] = useState('auto');
  const [directPendingImage, setDirectPendingImage] = useState('');
  const [promptText, setPromptText] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [editSteps, setEditSteps] = useState([]);
  const [editLogs, setEditLogs] = useState([]);
  const [editError, setEditError] = useState('');
  const [versions, setVersions] = useState([]);
  const [historyItems, setHistoryItems] = useState([]);
  const [activeVersionId, setActiveVersionId] = useState('');
  const [activeVersionLabel, setActiveVersionLabel] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [editPayload, setEditPayload] = useState('');
  const [editRevision, setEditRevision] = useState(0);

  // Project files, exports & optional generic checks
  const [files, setFiles] = useState([]);
  const [refFiles, setRefFiles] = useState([]);
  const [sourceFiles, setSourceFiles] = useState([]);
  const [exportsList, setExportsList] = useState([]);
  const [extraExportsList, setExtraExportsList] = useState([]);
  const [primaryGlbExportUrl, setPrimaryGlbExportUrl] = useState('');
  const [primaryGlbSizeLabel, setPrimaryGlbSizeLabel] = useState('');
  const [canShareLink, setCanShareLink] = useState(false);
  const [reopenBridgeTitle, setReopenBridgeTitle] = useState('');
  const [hasChecks, setHasChecks] = useState(false);
  const [checksOk, setChecksOk] = useState(true);
  const [checksSummary, setChecksSummary] = useState('');
  const [checksItems, setChecksItems] = useState([]);
  const [compileMsLabel, setCompileMsLabel] = useState('');

  // Create / Replace dialog state
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createModalIntent, setCreateModalIntent] = useState('create');
  const [createTab, setCreateTab] = useState('open');
  const [createQueuedFiles, setCreateQueuedFiles] = useState([]);
  const [createOpenNotice, setCreateOpenNotice] = useState('');
  const [createUrl, setCreateUrl] = useState('');
  const [createUrlBusy, setCreateUrlBusy] = useState(false);
  const [createError, setCreateError] = useState('');
  const [createPasteFilename, setCreatePasteFilename] = useState('scene.js');
  const [createPasteCode, setCreatePasteCode] = useState('');
  const [createPasteBusy, setCreatePasteBusy] = useState(false);
  const [createMediaFiles, setCreateMediaFiles] = useState([]);
  const [createMediaPrompt, setCreateMediaPrompt] = useState('');
  const [createMediaWorkflow, setCreateMediaWorkflow] = useState('general');
  const [createMediaSampleBusy, setCreateMediaSampleBusy] = useState(false);
  const [createMediaBusy, setCreateMediaBusy] = useState(false);
  const [createMediaMode, setCreateMediaMode] = useState('offline');
  const [createMediaHint, setCreateMediaHint] = useState('');
  const [createMediaBtnLabel, setCreateMediaBtnLabel] = useState('Build 3D Scene');
  const [createMediaCanSubmit, setCreateMediaCanSubmit] = useState(false);
  const [createPromptText, setCreatePromptText] = useState('');
  const [createPromptWorkflow, setCreatePromptWorkflow] = useState('general');
  const [createPromptBusy, setCreatePromptBusy] = useState(false);
  const [createPromptMode, setCreatePromptMode] = useState('offline');
  const [createPromptHint, setCreatePromptHint] = useState('');
  const [createPromptBtnLabel, setCreatePromptBtnLabel] = useState('Generate 3D Scene');
  const [createPromptCanSubmit, setCreatePromptCanSubmit] = useState(false);

  // Contextual plugin panels & optional domain plugin state
  const [detectedPlugins, setDetectedPlugins] = useState([]);
  const [hasRoboticsPlugin, setHasRoboticsPlugin] = useState(false);
  const [hasAnimationsPlugin, setHasAnimationsPlugin] = useState(false);
  const [hasVariantsPlugin, setHasVariantsPlugin] = useState(false);
  const [contextualTabVisible, setContextualTabVisible] = useState(false);
  const [contextualTabId, setContextualTabId] = useState('');
  const [contextualTabLabel, setContextualTabLabel] = useState('');
  const [contextualTabIcon, setContextualTabIcon] = useState('');
  const [contextualTabMode, setContextualTabMode] = useState('none');
  const [activePluginSubTab, setActivePluginSubTab] = useState('');
  const [availableVariants, setAvailableVariants] = useState([]);
  const [activeVariantName, setActiveVariantName] = useState('');
  const [animationReady, setAnimationReady] = useState(false);
  const [animationClips, setAnimationClips] = useState([]);
  const [animationActiveIndex, setAnimationActiveIndex] = useState(-1);
  const [animationActiveName, setAnimationActiveName] = useState('');
  const [animationPlaying, setAnimationPlaying] = useState(false);
  const [animationCurrentTimeSec, setAnimationCurrentTimeSec] = useState(0);
  const [animationDurationSec, setAnimationDurationSec] = useState(0);
  const [animationTimeLabel, setAnimationTimeLabel] = useState('00:00.00 / 00:00.00');
  const [animationProgressPct, setAnimationProgressPct] = useState(0);
  const [animationSpeed, setAnimationSpeed] = useState(1);
  const [animationLooping, setAnimationLooping] = useState(true);
  const [roboticsReady, setRoboticsReady] = useState(false);
  const [roboticsSupported, setRoboticsSupported] = useState(true);
  const [roboticsRobotIds, setRoboticsRobotIds] = useState([]);
  const [roboticsJoints, setRoboticsJoints] = useState([]);
  const [roboticsFramesVisible, setRoboticsFramesVisible] = useState(false);
  const [roboticsFrameCount, setRoboticsFrameCount] = useState(0);
  const [roboticsSelectedLink, setRoboticsSelectedLink] = useState(null);
  const [roboticsEePose, setRoboticsEePose] = useState(null);
  const [roboticsHasRecording, setRoboticsHasRecording] = useState(false);
  const [roboticsPlaying, setRoboticsPlaying] = useState(false);
  const [roboticsCurrentTimeNs, setRoboticsCurrentTimeNs] = useState(0);
  const [roboticsDurationNs, setRoboticsDurationNs] = useState(0);
  const [roboticsTimeLabel, setRoboticsTimeLabel] = useState('00:00.00 / 00:00.00');
  const [roboticsProgressPct, setRoboticsProgressPct] = useState(0);
  const [roboticsSpeed, setRoboticsSpeed] = useState(1);
  const [roboticsLooping, setRoboticsLooping] = useState(false);
  const [roboticsOverallStatus, setRoboticsOverallStatus] = useState('valid');
  const [roboticsGapLabel, setRoboticsGapLabel] = useState('');
  const [roboticsGapSegments, setRoboticsGapSegments] = useState([]);
  const [roboticsTaskInstruction, setRoboticsTaskInstruction] = useState('');
  const [roboticsRecordingSourceLabel, setRoboticsRecordingSourceLabel] = useState('');
  const [roboticsRecordingBusy, setRoboticsRecordingBusy] = useState(false);
  const [roboticsRecordingError, setRoboticsRecordingError] = useState('');

  // Lightweight Scene Script modal state
  const [scriptModalOpen, setScriptModalOpen] = useState(false);
  const [scriptModalPath, setScriptModalPath] = useState('');
  const [scriptModalLoading, setScriptModalLoading] = useState(false);
  const [scriptModalBusy, setScriptModalBusy] = useState(false);
  const [scriptModalCode, setScriptModalCode] = useState('');
  const [scriptModalOriginal, setScriptModalOriginal] = useState('');
  const [scriptModalIsBridge, setScriptModalIsBridge] = useState(false);
  const [scriptModalDiskChanged, setScriptModalDiskChanged] = useState(false);
  const [scriptModalError, setScriptModalError] = useState('');

  useEffect(() => {
    bootStudio();
    return () => {
      stopHostEventListener();
    };
  }, []);

  const showWalk = hasWalkable || hasBookmarks;
  const showLayers = layerNames.length > 0;
  const isWalking = navigation === 'walkthrough';
  const showBookmarkStrip = !photoMode && bookmarkNames.length > 0 && (isWalking || savedBookmarkCount > 0);
  const showRobotReplayDock = roboticsHasRecording;
  const showAnimReplayDock = !roboticsHasRecording && hasAnimationsPlugin && animationReady && animationDurationSec > 0;
  const showReplayDock = appReady && !photoMode && hasModel && arStatus === 'off' && (showRobotReplayDock || showAnimReplayDock) && (isWide || !drawerOpen);
  const popoverBottom = showBookmarkStrip
    ? (showReplayDock ? '176px' : '112px')
    : (showReplayDock ? '126px' : '68px');

  const openBackendModal = () => {
    setBackendModalTab('');
    setBackendModalNotice('');
    setBackendModalContext('');
    setBridgeSetupOpen(false);
    setBackendModalOpen(true);
  };
  const closeBackendModal = () => {
    setDirectApiKey('');
    setPhotoApiKey('');
    setBackendModalTab('');
    setBackendModalNotice('');
    setBackendModalContext('');
    setBridgeSetupOpen(false);
    setBackendModalOpen(false);
  };
  const closePhotoPreview = () => {
    runExitPhotoMode();
  };
  const selectDrawerTab = (tab) => {
    setActiveTab(tab);
    setHistoryOpen(false);
    if (tab !== 'edit') {
      clearSelection();
    }
  };
  const showToast = (msg, ms) => {
    scheduleToast(msg, ms, () => toastMessage, setToastMessage);
  };
  const applyLayerPatch = (patch) => {
    if (!patch) return;
    setLayerNames(patch.layerNames);
    setHiddenLayerList(patch.hiddenLayerList);
    setHiddenLayersStr(patch.hiddenLayersStr);
    setSoloLayer(patch.soloLayer);
    setLayerFilter(patch.layerFilter);
    setVisibleLayerCount(patch.visibleLayerCount);
    setHiddenLayerCount(patch.hiddenLayerCount);
    setLayerRows(patch.layerRows);
    if (patch.closePopover) setLayersOpen(false);
  };
  const handleToggleLayer = (name) => {
    applyLayerPatch(computeToggleLayer(layerNames, hiddenLayerList, soloLayer, layerFilter, name));
  };
  const handleSoloLayer = (name) => {
    applyLayerPatch(computeSoloLayer(layerNames, hiddenLayerList, soloLayer, layerFilter, name));
  };
  const handleShowAllLayers = () => {
    applyLayerPatch(computeShowAllLayers(layerNames, layerFilter));
  };
  const handleHideAllLayers = () => {
    applyLayerPatch(computeHideAllLayers(layerNames, layerFilter));
  };
  const handleSetLayerFilter = (query) => {
    applyLayerPatch(computeLayerFilter(layerNames, hiddenLayerList, soloLayer, query));
  };
  const handleSetSolarDate = (date) => {
    const patch = computeSolarDateState(date, solarLatitude, solarLongitude, solarTz);
    if (!patch) return;
    setSolarDate(patch.solarDate);
    setSunriseHour(patch.sunriseHour);
    setSunsetHour(patch.sunsetHour);
    setSunriseLabel(patch.sunriseLabel);
    setSunsetLabel(patch.sunsetLabel);
  };
  const handleToggleCutaway = () => {
    setCutawayMode(computeToggleCutaway(cutawayMode));
  };
  const handleRestoreHiddenMeshes = () => {
    const patch = computeRestoreHiddenMeshes(hiddenMeshList);
    if (!patch) return;
    setHiddenMeshList(patch.hiddenMeshList);
    setHiddenMeshesStr(patch.hiddenMeshesStr);
    showToast(patch.toast);
  };
  const handleClearMeasure = () => {
    const patch = computeClearMeasure(measureClearRevision);
    setMeasureReadout(patch.measureReadout);
    setMeasureClearRevision(patch.measureClearRevision);
    showToast(patch.toast);
  };
  const handleMeasureStart = () => {
    const patch = computeMeasureStart(spatialMeasure, isWebEnvironment());
    if (!patch) return;
    setMeasureReadout(patch.measureReadout);
    showToast(patch.toast);
  };
  const handleMeasureComplete = (formatted, distanceMeters) => {
    const patch = computeMeasureComplete(formatted, distanceMeters, isWebEnvironment());
    if (!patch) return;
    setMeasureReadout(patch.measureReadout);
    showToast(patch.toast);
  };
  const handleOpenCreateAiSettings = (mode, context) => {
    const patch = computeCreateAiSettingsState(mode, context, isWebEnvironment());
    setPhotoSettingsOpen(patch.photoSettingsOpen);
    setBridgeSetupOpen(patch.bridgeSetupOpen);
    setBackendModalTab(patch.backendModalTab);
    setBackendModalContext(patch.backendModalContext);
    setBackendModalNotice(patch.backendModalNotice);
    setBackendModalOpen(patch.backendModalOpen);
  };
  const handleRevertScript = () => {
    const patch = computeRevertScriptState(scriptModalOriginal);
    setScriptModalCode(patch.scriptModalCode);
    setScriptModalError(patch.scriptModalError);
    setScriptModalDiskChanged(patch.scriptModalDiskChanged);
  };
  const handleCopyBridgeCommand = (which) => {
    const info = computeBridgeCommandCopy(which, bridgeSetupCmd, bridgeMcpCmd);
    if (!info) return;
    copyTextWithToast(info.text, info.okToast, info.errToast, showToast);
  };
  const handleCopyScript = (code) => {
    const text =
      code != null && code !== ''
        ? String(code)
        : scriptModalCode == null
          ? ''
          : String(scriptModalCode);
    copyTextWithToast(text, 'Copied script', 'Could not copy script', showToast);
  };
  const handleConnectBridge = (url) => {
    connectBridge(url, false);
  };
  const handleSetBridgeUrl = (url) => {
    applyBridgeUrl(url);
  };
  const handleSelectBridgeRunner = (runner) => {
    selectBridgeRunner(runner);
  };
  const handleSetBackendMode = (mode) => {
    applyBackendMode(mode);
  };
  const handleSetEditSpeedMode = (mode) => {
    applyEditSpeedMode(mode);
  };
  const handleClearSelection = () => {
    clearSelection();
  };
  const handleRemoveSelection = (mesh) => {
    removeSelection(mesh);
  };
  const handleHideSelectedMeshes = () => {
    hideSelectedMeshes();
  };
  const handleLoadDemo = (id) => {
    loadDemoById(id, true);
  };
  const handleCloseProject = () => {
    closeProject();
  };
  const handleRequestHome = () => {
    runRequestGoHome();
  };
  const handleConfirmLeaveHome = () => {
    runConfirmLeaveHome();
  };
  const handleResumeLocalScene = () => {
    runResumeLocalScene();
  };
  const handleRestoreVersion = (versionId) => { runRestoreVersion(versionId); };
  const handleUndoVersion = () => { runUndoVersion(); };
  const handleSelectBookmark = (name) => { runSelectBookmark(name); };
  const handleSaveBookmarkView = (name) => { runSaveBookmarkView(name); };
  const handleShareLink = () => { runShareLink(); };
  const handleOpenCreateDialog = (args) => { runOpenCreateDialog(args); };
  const handleCloseCreateDialog = () => { runCloseCreateDialog(); };
  const handleSetCreateMediaWorkflow = (wf) => { applyCreateMediaWorkflow(wf); };
  const handleSetCreatePromptWorkflow = (wf) => { applyCreatePromptWorkflow(wf); };
  const handleLoadStarterScript = () => { runLoadStarterScript(); };
  const handleCompilePastedScript = (args) => { runCompilePastedScript(args); };
  const handleOpenScriptModal = (args) => { runOpenScriptModal(args); };
  const handleCloseScriptModal = () => { runCloseScriptModal(); };
  const handleReloadScriptFromDisk = () => { runReloadScriptFromDisk(); };
  const handleRecompileScript = (args) => { runRecompileScript(args); };
  const handleDownloadScript = (args) => { runDownloadScript(args); };
  const handleSetNavigation = (mode) => { applyNavigation(mode); };
  const handleLevelCamera = () => { runLevelCamera(); };
  const handleSetLensMm = (mm) => { runSetLensMm(mm); };
  const handleSetEyeHeight = (m) => { runSetEyeHeight(m); };
  const handleCenterOnSelection = () => { runCenterOnSelection(); };
  const handleSquareUpSelection = () => { runSquareUpSelection(); };
  const handleResetCamera = () => { runResetCamera(); };
  const handleCancelAutoFrame = () => { runCancelAutoFrame(); };
  const handleUndoFrame = () => { runUndoFrame(); };
  const handleDismissFrameError = () => { runDismissFrameError(); };
  const handleSetTimeOfDay = (args) => { applyTimeOfDay(args); };
  const handleSetViewOption = (k, v, live) => { applyViewOption(k, v, live); };
  const handleResetView = () => { runResetView(); };
  const handleCopyPrompt = () => { runCopyPrompt(); };
  const handleEnterPhotoMode = () => { runEnterPhotoMode(); };
  const handleReframePhoto = () => { runReframePhoto(); };
  const handleExitPhotoMode = () => { runExitPhotoMode(); };
  const handleSetPhotoOrientation = (o) => { runSetPhotoOrientation(o); };
  const handleOpenPhotoAiSettings = () => { runOpenPhotoAiSettings(); };
  const handleOpenAutoFrameAiSettings = () => { runOpenAutoFrameAiSettings(); };
  const handleDismissPhotoError = () => { runDismissPhotoError(); };
  const handleActivateAR = () => { runActivateAR(); };
  const handleExportModel = (fmt) => { runExportModel(fmt); };
  const handleOpenUrl = (args) => { runOpenUrl(args); };
  const handleSelectDirectProvider = (p) => { runSelectDirectProvider(p); };
  const handleSaveDirectSettings = (opts) => { runSaveDirectSettings(opts); };
  const handleSelectPhotoProvider = (p) => { runSelectPhotoProvider(p); };
  const handleSavePhotoAiSettings = (opts) => { runSavePhotoAiSettings(opts); };
  const handleShootPhoto = (args) => { runShootPhoto(args); };
  const handlePhotorealRender = (args) => { runPhotorealRender(args); };
  const handleRenderCycles = (args) => { runRenderCycles(args); };
  const handleSavePhoto = (args) => { runSavePhoto(args); };
  const handleSharePhoto = (args) => { runSharePhoto(args); };
  const handleAutoFrameShot = () => { runAutoFrameShot(); };
  const handleClearPendingImage = () => { runClearPendingImage(); };
  const handlePickFiles = (args) => { runPickFiles(args); };
  const handleSendEdit = () => { runSendEdit(); };
  const handlePickCreateFiles = (args) => { runPickCreateFiles(args); };
  const handleRemoveCreateFile = (args) => { runRemoveCreateFile(args); };
  const handleSubmitCreateFiles = () => { runSubmitCreateFiles(); };
  const handleLoadSampleAduDrawings = () => { runLoadSampleAduDrawings(); };
  const handleSubmitCreateFromPrompt = (args) => { runSubmitCreateFromPrompt(args); };
  const handleSubmitCreateFromMedia = (args) => { runSubmitCreateFromMedia(args); };
  const handleOpenOnPhone = (opts) => { runOpenOnPhone(opts); };
  const handleGoToPhoneQr = () => {
    selectDrawerTab('project');
    runOpenOnPhone({forceOpen: true});
  };
  const handleSetRoomPreview = (args) => { runSetRoomPreview(args); };
  const handleReopenBridgeProject = () => {
    reopenBridgeProject();
  };
  const handleOpenFromUrl = (url) => {
    openFromUrl(url);
  };
  const handleSetRobotJoint = (id, permille, live) => { runSetRobotJointPermille(id, permille, live); };
  const handleResetRobotPose = () => { runResetRobotPose(); };
  const handleToggleRobotFrames = () => { runToggleRobotFrames(); };
  const handlePickRobotRecordingFile = () => { runPickRobotRecordingFile(); };
  const handleUnloadRobotRecording = () => { runUnloadRobotRecording(); };
  const handleToggleRobotReplayPlay = () => { runToggleRobotReplayPlay(); };
  const handleSeekRobotReplay = (permille, live) => { runSeekRobotReplayPermille(permille, live); };
  const handleCycleRobotReplaySpeed = () => { runCycleRobotReplaySpeed(); };
  const handleToggleRobotReplayLoop = () => { runToggleRobotReplayLoop(); };
  const handleSelectVariant = (name) => { runSelectVariant(name); };
  const handleSelectAnimationClip = (index) => { runSelectAnimationClip(index); };
  const handleToggleAnimationPlay = () => { runToggleAnimationPlay(); };
  const handleRestartAnimation = () => { runRestartAnimation(); };
  const handleSeekAnimation = (permille, live) => { runSeekAnimationPermille(permille, live); };
  const handleSetAnimationSpeed = (speed) => { runSetAnimationSpeed(speed); };
  const handleCycleAnimationSpeed = () => { runCycleAnimationSpeed(); };
  const handleToggleAnimationLoop = () => { runToggleAnimationLoop(); };

  return (
    <Box className="studio-root">
      {/* 3D Viewport stage (insets clear of the desktop drawer or mobile sheet when open) */}
      <Box
        id="studio_viewport_stage"
        className={
          appReady && !photoMode && hasModel && arStatus === 'off' && drawerOpen
            ? isWide
              ? 'studio-viewport-stage studio-viewport-stage-drawer'
              : sheetDetent === 'peek'
                ? 'studio-viewport-stage studio-viewport-stage-sheet-peek'
                : 'studio-viewport-stage studio-viewport-stage-sheet-half'
            : 'studio-viewport-stage'
        }>
        <ThreeLive
          id="studio_viewport"
          aria-label="Interactive 3D scene viewport"
          className="studio-viewport studio-full"
        sceneSrc={modelUrl}
        code={inlineCode}
        kits="all"
        renderer="webgpu"
        cameraControls={true}
        ar={arAvailable}
        arKey={arKey}
        arButton={!arPill}
        arScale={arScale}
        arPlacement={arPlacement}
        autoplay={viewerAutoplay}
        variantName={activeVariantName}
        autoRotate={autoRotate}
        exposure={viewExposureAttr}
        exposureMin={viewExposureMin}
        exposureMax={viewExposureMax}
        exposureSpeed={viewExposureSpeed}
        toneMapping={viewToneMapping}
        environmentImage={viewEnvironmentImage}
        bloom={viewBloom}
        bloomThreshold={viewBloomThreshold}
        bloomRadius={viewBloomRadius}
        shadowMaps={viewShadowMaps}
        shadowMapSize={viewShadowMapSize}
        daylightLamps={viewDaylightLamps}
        maxActiveLocalLights={viewMaxActiveLocalLights}
        maxLocalShadowLights={viewMaxLocalShadowLights}
        ambientOcclusion={viewAmbientOcclusion}
        ambientOcclusionIntensity={viewAmbientOcclusionIntensity}
        ambientOcclusionRadius={viewAmbientOcclusionRadius}
        ambientOcclusionQuality={viewAmbientOcclusionQuality}
        explode={explode}
        sectionPlane={sectionPlane}
        sectionCap={sectionCap}
        spatialMeasure={spatialMeasure}
        measureClearRevision={measureClearRevision}
        xrDepth={xrDepth}
        xrHands={xrHands}
        cameraOrbit={pinnedCameraOrbit}
        cameraTarget={pinnedCameraTarget}
        minFieldOfView={minFieldOfView}
        maxFieldOfView={maxFieldOfView}
        fieldOfView={fieldOfView}
        cameraLensShift={cameraLensShift}
        cutaway={cutawayMode}
        hiddenMeshes={hiddenMeshesStr}
        cameraAction={cameraAction}
        minCameraOrbit={minCameraOrbit}
        maxCameraOrbit={maxCameraOrbit}
        cameraResetKey={cameraResetKey}
        navigation={navigation}
        walkFov={walkFov + 'deg'}
        bookmarkName={viewerBookmarkName}
        selectedMeshes={selectedMeshes}
        outlineSelected={true}
        outlineColor="#38bdf8"
        hiddenLayers={hiddenLayersStr}
        soloLayer={soloLayer}
        layersUi="false"
        bookmarksUi={false}
        proceduralTextures="defer"
        timeOfDay={hasSolar ? (timeOfDayExpr || String(timeOfDay)) : ''}
        mood={viewMood}
        solarLatitude={solarLatitude}
        solarLongitude={solarLongitude}
        northYaw={northYaw}
        solarDate={hasSolar ? solarDate : ''}
        solarTz={solarTz}
        editPayload={editPayload}
        editRevision={editRevision}
        photoCaptureOptions={photoCaptureOptions}
        photoCaptureRevision={photoCaptureRevision}
        roboticsUi={false}
        roboticsReplayUi={false}
        roboticsFrames={roboticsFramesVisible}
        onSceneLoaded={(e) =>
          onSceneLoaded({
            hasWalkable: e.hasWalkable,
            hasBookmarks: e.hasBookmarks,
            bookmarkNamesJson: e.bookmarkNamesJson,
            hasSolar: e.hasSolar,
            solarMetaJson: e.solarMetaJson,
            layerNamesJson: e.layerNamesJson,
            meshCount: e.meshCount,
            triCount: e.triCount,
            cameraTarget: e.cameraTarget,
            threeLiveJson: e.threeLiveJson,
            detectedPluginsJson: e.detectedPluginsJson,
          })
        }
        onRoboticsState={(e) =>
          runOnRoboticsState({
            ready: e.ready,
            robotIdsJson: e.robotIdsJson,
            jointsJson: e.jointsJson,
            framesJson: e.framesJson,
            selectedLinkJson: e.selectedLinkJson,
            replayStateJson: e.replayStateJson,
          })
        }
        onRoboticsReplayTick={(e) =>
          runOnRoboticsReplayTick({
            currentTimeNs: e.currentTimeNs,
            durationNs: e.durationNs,
            playing: e.playing,
            speed: e.speed,
            looping: e.looping,
            overallStatus: e.overallStatus,
            activeGapJson: e.activeGapJson,
            eePoseJson: e.eePoseJson,
          })
        }
        onAnimationTick={(e) =>
          runOnAnimationTick({
            activeIndex: e.activeIndex,
            activeName: e.activeName,
            currentTimeSec: e.currentTimeSec,
            durationSec: e.durationSec,
            playing: e.playing,
            speed: e.speed,
            looping: e.looping,
          })
        }
        onVariantApplied={(e) =>
          runOnVariantApplied({
            variantName: e.variantName,
          })
        }
        onError={(e) =>
          onSceneError({
            message: e.message,
            stage: e.stage,
          })
        }
        onMeshClick={(e) =>
          onMeshClick({
            mesh: e.mesh,
            nodeIndex: e.nodeIndex,
            hitX: e.hitX,
            hitY: e.hitY,
            hitZ: e.hitZ,
            hitNX: e.hitNX,
            hitNY: e.hitNY,
            hitNZ: e.hitNZ,
          })
        }
        onCameraChange={(e) =>
          runCameraChange({
            orbit: e.orbit,
            phi: e.phi,
            target: e.target,
            pitchDeg: e.pitchDeg,
          })
        }
        onNavigationChange={(e) => setNavigation(e.mode)}
        onArStatus={(e) => setArStatus(e.status)}
        onBookmarkChange={(e) => runBookmarkChange({name: e.name, lensShift: e.lensShift})}
        onEditResult={(e) =>
          runOnEditResult({
            revision: e.revision,
            op: e.op,
            status: e.status,
            applied: e.applied,
            undoDepth: e.undoDepth,
            reclaimedBytes: e.reclaimedBytes,
            error: e.error,
            warningsJson: e.warningsJson,
          })
        }
        onPhotoCaptured={(e) =>
          runOnPhotoCaptured({
            revision: e.revision,
            blobId: e.blobId,
            filePath: e.filePath,
            width: e.width,
            height: e.height,
            fovDeg: e.fovDeg,
            visibleNamesJson: e.visibleNamesJson,
            walkPoseJson: e.walkPoseJson,
            error: e.error,
          })
        }
        onMeasureStart={handleMeasureStart}
        onMeasureComplete={(e) => handleMeasureComplete(e.formatted, e.distanceMeters)}
        />
      </Box>

      {/* Opaque backdrop on zero state so a cleared or lost-context frame never bleeds through */}
      {appReady && !hasModel && (
        <Box className="studio-zero-backdrop" />
      )}

      {/* Boot / loading curtain hiding initial zero-state layout shift; unmounts when loaded so native hit-testing reaches ThreeLive */}
      {(!appReady || isLoadingModel) && (
        <Box id="studio_loading_curtain" className="studio-loading-curtain">
          {isLoadingModel && (
            <HStack className="studio-pill studio-loading-pill">
              <ActivityIndicator size="small" className="studio-loading-spinner" />
              <Text className="studio-body-md-bright">
                {loadingLabel}
              </Text>
            </HStack>
          )}
        </Box>
      )}

      {photoMode && !photoOpen && (
        <ViewfinderMatte
          vfFrameH={vfFrameH} vfFrameW={vfFrameW} vfPadX={vfPadX} vfPadY={vfPadY}
        />
      )}

      {/* Floating HUD Overlay */}
      <Box className="studio-overlay-layer">
        <TopHud
          activeTab={activeTab} appReady={appReady} createMediaBusy={createMediaBusy}
          drawerOpen={drawerOpen} frameAutoBusy={frameAutoBusy} hasModel={hasModel}
          hiddenLayerCount={hiddenLayerCount} isEditing={isEditing} isWide={isWide}
          layerFilter={layerFilter} layerNames={layerNames} layerRows={layerRows}
          layersOpen={layersOpen} leaveConfirmOpen={leaveConfirmOpen} photoMode={photoMode}
          selectDrawerTab={selectDrawerTab} setDrawerOpen={setDrawerOpen}
          setFrameOpen={setFrameOpen} setLayersOpen={setLayersOpen}
          setLeaveConfirmOpen={setLeaveConfirmOpen} setSunOpen={setSunOpen}
          showLayers={showLayers} soloLayer={soloLayer} title={title}
          visibleLayerCount={visibleLayerCount} onConfirmLeaveHome={handleConfirmLeaveHome}
          onRequestHome={handleRequestHome} onToggleLayer={handleToggleLayer}
          onSoloLayer={handleSoloLayer} onShowAllLayers={handleShowAllLayers}
          onHideAllLayers={handleHideAllLayers} onSetLayerFilter={handleSetLayerFilter}
        />

        {appReady && !hasModel && (
          <EmptyGallery
            backendDotColor={backendDotColor} backendStatusLabel={backendStatusLabel}
            bridgeConnected={bridgeConnected} demoScenes={demoScenes}
            openBackendModal={openBackendModal} reopenBridgeTitle={reopenBridgeTitle}
            resumeLocalTitle={resumeLocalTitle} onLoadDemo={handleLoadDemo}
            onOpenCreateDialog={handleOpenCreateDialog}
            onReopenBridgeProject={handleReopenBridgeProject}
            onResumeLocalScene={handleResumeLocalScene}
          />
        )}

        {photoMode && !photoOpen && (
          <ViewfinderTopBar
            activeBookmark={activeBookmark} frameAutoBusy={frameAutoBusy}
            frameSaveName={frameSaveName} frameSaveOpen={frameSaveOpen} photoBusy={photoBusy}
            photoOrientation={photoOrientation} setFrameSaveName={setFrameSaveName}
            setFrameSaveOpen={setFrameSaveOpen} onSaveBookmarkView={handleSaveBookmarkView}
            onSetPhotoOrientation={handleSetPhotoOrientation} onExitPhotoMode={handleExitPhotoMode}
          />
        )}

        {!photoOpen && showBookmarkStrip && (
          <BookmarkStrip
            activeBookmark={activeBookmark} bookmarkNames={bookmarkNames} drawerOpen={drawerOpen}
            isWide={isWide} photoMode={photoMode} shiftedAboveReplay={showReplayDock}
            onSelectBookmark={handleSelectBookmark}
          />
        )}

        <ViewfinderFrameControls
          cutawayMode={cutawayMode} frameAutoBusy={frameAutoBusy} frameAutoError={frameAutoError}
          frameAutoStatus={frameAutoStatus} frameEyeHeight={frameEyeHeight}
          frameIsLevel={frameIsLevel} frameLensMm={frameLensMm} frameOpen={frameOpen}
          hasModel={hasModel} hiddenMeshList={hiddenMeshList} isWalking={isWalking}
          photoMode={photoMode} photoOpen={photoOpen} popoverBottom={popoverBottom}
          selections={selections} setFrameOpen={setFrameOpen}
          onToggleCutaway={handleToggleCutaway} onRestoreHiddenMeshes={handleRestoreHiddenMeshes}
          onHideSelectedMeshes={handleHideSelectedMeshes}
          onOpenAutoFrameAiSettings={handleOpenAutoFrameAiSettings}
          onDismissFrameError={handleDismissFrameError} onLevelCamera={handleLevelCamera}
          onSetLensMm={handleSetLensMm} onSetEyeHeight={handleSetEyeHeight}
          onCenterOnSelection={handleCenterOnSelection}
          onSquareUpSelection={handleSquareUpSelection}
        />

        {!photoOpen && hasSolar && sunOpen && (
          <SunPopover
            popoverBottom={popoverBottom} solarDate={solarDate} sunriseHour={sunriseHour}
            sunriseLabel={sunriseLabel} sunsetHour={sunsetHour} sunsetLabel={sunsetLabel}
            timeOfDay={timeOfDay} timeOfDayLabel={timeOfDayLabel}
            onSetSolarDate={handleSetSolarDate} onSetTimeOfDay={handleSetTimeOfDay}
          />
        )}

        {photoMode && !photoOpen && (
          <ViewfinderBottomBar
            canRenderCycles={canRenderCycles} frameAutoBusy={frameAutoBusy}
            frameHasUndo={frameHasUndo} frameOpen={frameOpen} hasSolar={hasSolar}
            photoBusy={photoBusy} photoCanNativeShare={photoCanNativeShare}
            photoPendingSource={photoPendingSource} photoRendering={photoRendering}
            setFrameOpen={setFrameOpen} setSunOpen={setSunOpen} sunOpen={sunOpen}
            onAutoFrameShot={handleAutoFrameShot} onCancelAutoFrame={handleCancelAutoFrame}
            onShootPhoto={handleShootPhoto} onUndoFrame={handleUndoFrame}
          />
        )}

        {showReplayDock && (
          <ReplayDock
            drawerOpen={drawerOpen}
            gapLabel={showRobotReplayDock ? roboticsGapLabel : ''}
            gapSegments={showRobotReplayDock ? roboticsGapSegments : []}
            isWide={isWide}
            looping={showRobotReplayDock ? roboticsLooping : animationLooping}
            playing={showRobotReplayDock ? roboticsPlaying : animationPlaying}
            progressPct={showRobotReplayDock ? roboticsProgressPct : animationProgressPct}
            speed={showRobotReplayDock ? roboticsSpeed : animationSpeed}
            timeLabel={showRobotReplayDock ? roboticsTimeLabel : animationTimeLabel}
            onCycleSpeed={showRobotReplayDock ? handleCycleRobotReplaySpeed : handleCycleAnimationSpeed}
            onSeekPermille={showRobotReplayDock ? handleSeekRobotReplay : handleSeekAnimation}
            onToggleLoop={showRobotReplayDock ? handleToggleRobotReplayLoop : handleToggleAnimationLoop}
            onTogglePlay={showRobotReplayDock ? handleToggleRobotReplayPlay : handleToggleAnimationPlay}
          />
        )}

        {appReady && !photoMode && hasModel && arStatus === 'off' && (
          <BottomDock
            activeBookmark={activeBookmark} activeTab={activeTab} bookmarkNames={bookmarkNames}
            contextualTabIcon={contextualTabIcon} contextualTabId={contextualTabId}
            contextualTabLabel={contextualTabLabel} contextualTabVisible={contextualTabVisible}
            drawerOpen={drawerOpen} hasSolar={hasSolar} isWalking={isWalking} isWide={isWide}
            photoMode={photoMode} photoOpen={photoOpen} selectDrawerTab={selectDrawerTab}
            setDrawerOpen={setDrawerOpen} setFrameOpen={setFrameOpen}
            setHistoryOpen={setHistoryOpen} setLayersOpen={setLayersOpen} setSunOpen={setSunOpen}
            setWalkFov={setWalkFov} showWalk={showWalk} sunOpen={sunOpen} walkFov={walkFov}
            onClearSelection={handleClearSelection} onSelectBookmark={handleSelectBookmark}
            onSetNavigation={handleSetNavigation} onEnterPhotoMode={handleEnterPhotoMode}
            onResetCamera={handleResetCamera}
          />
        )}
      </Box>

      {appReady && hasModel && arPill && arAvailable && !photoMode && !drawerOpen && !sunOpen && !showReplayDock && (
        <ArPill
          arStatus={arStatus} xrDevice={xrDevice} xrEnterLabel={xrEnterLabel}
          onActivateAR={handleActivateAR}
        />
      )}
      {arStatus !== 'off' && <ArHint arStatus={arStatus} />}

      {/* Collapsible Edit Surface: Right drawer on desktop/tablet, bottom sheet on phone */}
      {appReady && !photoMode && drawerOpen && isWide && (
        <Box id="studio_drawer" className="studio-drawer studio-glass">
          <Drawer
            isMobile={false} activePluginSubTab={activePluginSubTab} activeTab={activeTab}
            activeVariantName={activeVariantName} activeVersionId={activeVersionId}
            activeVersionLabel={activeVersionLabel} animationActiveIndex={animationActiveIndex}
            animationActiveName={animationActiveName} animationClips={animationClips}
            animationLooping={animationLooping} animationPlaying={animationPlaying}
            animationReady={animationReady} animationSpeed={animationSpeed}
            animationTimeLabel={animationTimeLabel} arAvailable={arAvailable} arIsStill={arIsStill}
            arPlacement={arPlacement} arScale={arScale} autoRotate={autoRotate}
            availableVariants={availableVariants} backendDotColor={backendDotColor}
            backendStatusLabel={backendStatusLabel} bridgeScratchActive={bridgeScratchActive}
            canShareLink={canShareLink} canUndo={canUndo}
            checksExpanded={checksExpanded} checksItems={checksItems} checksOk={checksOk}
            checksSummary={checksSummary} compileMsLabel={compileMsLabel}
            contextualTabIcon={contextualTabIcon} contextualTabId={contextualTabId}
            contextualTabLabel={contextualTabLabel} contextualTabMode={contextualTabMode}
            contextualTabVisible={contextualTabVisible}
            directPendingImage={directPendingImage} editError={editError} editLogs={editLogs}
            editLogsOpen={editLogsOpen} editSpeedMode={editSpeedMode} editSteps={editSteps}
            entryFile={entryFile} explode={explode} explodeLabel={explodeLabel}
            extraExportsList={extraExportsList} hasAnimationsPlugin={hasAnimationsPlugin}
            hasChecks={hasChecks} hasModel={hasModel}
            hasRoboticsPlugin={hasRoboticsPlugin} hasVariantsPlugin={hasVariantsPlugin}
            headsetOptionsOpen={headsetOptionsOpen} historyItems={historyItems}
            historyOpen={historyOpen} inlineCode={inlineCode} isEditing={isEditing}
            measureReadout={measureReadout} meshCount={meshCount} modelBytesLabel={modelBytesLabel}
            modelFile={modelFile} modelSize={modelSize} openBackendModal={openBackendModal}
            phoneQr={phoneQr} phoneQrNote={phoneQrNote} phoneQrOpen={phoneQrOpen}
            primaryGlbSizeLabel={primaryGlbSizeLabel} promptText={promptText} refFiles={refFiles}
            reopenBridgeTitle={reopenBridgeTitle}
            roboticsEePose={roboticsEePose} roboticsFrameCount={roboticsFrameCount}
            roboticsFramesVisible={roboticsFramesVisible}
            roboticsHasRecording={roboticsHasRecording} roboticsJoints={roboticsJoints}
            roboticsReady={roboticsReady} roboticsRecordingBusy={roboticsRecordingBusy}
            roboticsRecordingError={roboticsRecordingError}
            roboticsRecordingSourceLabel={roboticsRecordingSourceLabel}
            roboticsRobotIds={roboticsRobotIds} roboticsSelectedLink={roboticsSelectedLink}
            roboticsSupported={roboticsSupported} roboticsTaskInstruction={roboticsTaskInstruction}
            roomBusy={roomBusy} roomPreview={roomPreview} sectionAxis={sectionAxis}
            sectionCap={sectionCap} sectionFlipped={sectionFlipped} sectionOffset={sectionOffset}
            sectionOffsetLabel={sectionOffsetLabel} selectDrawerTab={selectDrawerTab}
            selections={selections} setActivePluginSubTab={setActivePluginSubTab}
            setChecksExpanded={setChecksExpanded}
            setDrawerOpen={setDrawerOpen} setEditLogsOpen={setEditLogsOpen}
            setHeadsetOptionsOpen={setHeadsetOptionsOpen} setHistoryOpen={setHistoryOpen}
            setPromptText={setPromptText} setSheetDetent={setSheetDetent} setArPlacement={setArPlacement}
            setArScale={setArScale} setXrDepth={setXrDepth}
            setXrHands={setXrHands} sheetDetent={sheetDetent} sourceFiles={sourceFiles}
            spatialMeasure={spatialMeasure} subtitle={subtitle} title={title} triCount={triCount} versions={versions}
            viewBloom={viewBloom} viewBloomLabel={viewBloomLabel} viewExposure={viewExposure}
            viewExposureAuto={viewExposureAuto} viewExposureLabel={viewExposureLabel}
            viewToneMapping={viewToneMapping} xrDepth={xrDepth} xrDevice={xrDevice}
            xrEnterLabel={xrEnterLabel} xrHands={xrHands} xrPhysicsCount={xrPhysicsCount}
            xrTraitsSummary={xrTraitsSummary} onClearMeasure={handleClearMeasure}
            onClearSelection={handleClearSelection} onRemoveSelection={handleRemoveSelection}
            onReopenBridgeProject={handleReopenBridgeProject}
            onSetEditSpeedMode={handleSetEditSpeedMode} onCloseProject={handleCloseProject}
            onRestoreVersion={handleRestoreVersion} onUndoVersion={handleUndoVersion}
            onOpenCreateDialog={handleOpenCreateDialog} onOpenScriptModal={handleOpenScriptModal}
            onShareLink={handleShareLink} onCopyPrompt={handleCopyPrompt}
            onClearPendingImage={handleClearPendingImage} onSendEdit={handleSendEdit}
            onPickFiles={handlePickFiles} onGoToPhoneQr={handleGoToPhoneQr} onOpenOnPhone={handleOpenOnPhone} onSetRoomPreview={handleSetRoomPreview}
            onSetViewOption={handleSetViewOption} onResetView={handleResetView}
            onActivateAR={handleActivateAR} onExportModel={handleExportModel}
            onOpenUrl={handleOpenUrl} onPickRobotRecordingFile={handlePickRobotRecordingFile}
            onResetRobotPose={handleResetRobotPose} onRestartAnimation={handleRestartAnimation}
            onSelectAnimationClip={handleSelectAnimationClip} onSelectVariant={handleSelectVariant}
            onSetAnimationSpeed={handleSetAnimationSpeed} onSetRobotJoint={handleSetRobotJoint}
            onToggleAnimationLoop={handleToggleAnimationLoop}
            onToggleAnimationPlay={handleToggleAnimationPlay}
            onToggleRobotFrames={handleToggleRobotFrames}
            onUnloadRobotRecording={handleUnloadRobotRecording}
          />
        </Box>
      )}
      {appReady && !photoMode && drawerOpen && !isWide && (
        <Box
          id="studio_sheet"
          className="studio-sheet studio-glass"
          style={{
            height: sheetDetent === 'peek' ? '156px' : sheetDetent === 'full' ? '82%' : '42%',
          }}>
          <Drawer
            isMobile={true} activePluginSubTab={activePluginSubTab} activeTab={activeTab}
            activeVariantName={activeVariantName} activeVersionId={activeVersionId}
            activeVersionLabel={activeVersionLabel} animationActiveIndex={animationActiveIndex}
            animationActiveName={animationActiveName} animationClips={animationClips}
            animationLooping={animationLooping} animationPlaying={animationPlaying}
            animationReady={animationReady} animationSpeed={animationSpeed}
            animationTimeLabel={animationTimeLabel} arAvailable={arAvailable} arIsStill={arIsStill}
            arPlacement={arPlacement} arScale={arScale} autoRotate={autoRotate}
            availableVariants={availableVariants} backendDotColor={backendDotColor}
            backendStatusLabel={backendStatusLabel} bridgeScratchActive={bridgeScratchActive}
            canShareLink={canShareLink} canUndo={canUndo}
            checksExpanded={checksExpanded} checksItems={checksItems} checksOk={checksOk}
            checksSummary={checksSummary} compileMsLabel={compileMsLabel}
            contextualTabIcon={contextualTabIcon} contextualTabId={contextualTabId}
            contextualTabLabel={contextualTabLabel} contextualTabMode={contextualTabMode}
            contextualTabVisible={contextualTabVisible}
            directPendingImage={directPendingImage} editError={editError} editLogs={editLogs}
            editLogsOpen={editLogsOpen} editSpeedMode={editSpeedMode} editSteps={editSteps}
            entryFile={entryFile} explode={explode} explodeLabel={explodeLabel}
            extraExportsList={extraExportsList} hasAnimationsPlugin={hasAnimationsPlugin}
            hasChecks={hasChecks} hasModel={hasModel}
            hasRoboticsPlugin={hasRoboticsPlugin} hasVariantsPlugin={hasVariantsPlugin}
            headsetOptionsOpen={headsetOptionsOpen} historyItems={historyItems}
            historyOpen={historyOpen} inlineCode={inlineCode} isEditing={isEditing}
            measureReadout={measureReadout} meshCount={meshCount} modelBytesLabel={modelBytesLabel}
            modelFile={modelFile} modelSize={modelSize} openBackendModal={openBackendModal}
            phoneQr={phoneQr} phoneQrNote={phoneQrNote} phoneQrOpen={phoneQrOpen}
            primaryGlbSizeLabel={primaryGlbSizeLabel} promptText={promptText} refFiles={refFiles}
            reopenBridgeTitle={reopenBridgeTitle}
            roboticsEePose={roboticsEePose} roboticsFrameCount={roboticsFrameCount}
            roboticsFramesVisible={roboticsFramesVisible}
            roboticsHasRecording={roboticsHasRecording} roboticsJoints={roboticsJoints}
            roboticsReady={roboticsReady} roboticsRecordingBusy={roboticsRecordingBusy}
            roboticsRecordingError={roboticsRecordingError}
            roboticsRecordingSourceLabel={roboticsRecordingSourceLabel}
            roboticsRobotIds={roboticsRobotIds} roboticsSelectedLink={roboticsSelectedLink}
            roboticsSupported={roboticsSupported} roboticsTaskInstruction={roboticsTaskInstruction}
            roomBusy={roomBusy} roomPreview={roomPreview} sectionAxis={sectionAxis}
            sectionCap={sectionCap} sectionFlipped={sectionFlipped} sectionOffset={sectionOffset}
            sectionOffsetLabel={sectionOffsetLabel} selectDrawerTab={selectDrawerTab}
            selections={selections} setActivePluginSubTab={setActivePluginSubTab}
            setChecksExpanded={setChecksExpanded}
            setDrawerOpen={setDrawerOpen} setEditLogsOpen={setEditLogsOpen}
            setHeadsetOptionsOpen={setHeadsetOptionsOpen} setHistoryOpen={setHistoryOpen}
            setPromptText={setPromptText} setSheetDetent={setSheetDetent} setArPlacement={setArPlacement}
            setArScale={setArScale} setXrDepth={setXrDepth}
            setXrHands={setXrHands} sheetDetent={sheetDetent} sourceFiles={sourceFiles}
            spatialMeasure={spatialMeasure} subtitle={subtitle} title={title} triCount={triCount} versions={versions}
            viewBloom={viewBloom} viewBloomLabel={viewBloomLabel} viewExposure={viewExposure}
            viewExposureAuto={viewExposureAuto} viewExposureLabel={viewExposureLabel}
            viewToneMapping={viewToneMapping} xrDepth={xrDepth} xrDevice={xrDevice}
            xrEnterLabel={xrEnterLabel} xrHands={xrHands} xrPhysicsCount={xrPhysicsCount}
            xrTraitsSummary={xrTraitsSummary} onClearMeasure={handleClearMeasure}
            onClearSelection={handleClearSelection} onRemoveSelection={handleRemoveSelection}
            onReopenBridgeProject={handleReopenBridgeProject}
            onSetEditSpeedMode={handleSetEditSpeedMode} onCloseProject={handleCloseProject}
            onRestoreVersion={handleRestoreVersion} onUndoVersion={handleUndoVersion}
            onOpenCreateDialog={handleOpenCreateDialog} onOpenScriptModal={handleOpenScriptModal}
            onShareLink={handleShareLink} onCopyPrompt={handleCopyPrompt}
            onClearPendingImage={handleClearPendingImage} onSendEdit={handleSendEdit}
            onPickFiles={handlePickFiles} onGoToPhoneQr={handleGoToPhoneQr} onOpenOnPhone={handleOpenOnPhone} onSetRoomPreview={handleSetRoomPreview}
            onSetViewOption={handleSetViewOption} onResetView={handleResetView}
            onActivateAR={handleActivateAR} onExportModel={handleExportModel}
            onOpenUrl={handleOpenUrl} onPickRobotRecordingFile={handlePickRobotRecordingFile}
            onResetRobotPose={handleResetRobotPose} onRestartAnimation={handleRestartAnimation}
            onSelectAnimationClip={handleSelectAnimationClip} onSelectVariant={handleSelectVariant}
            onSetAnimationSpeed={handleSetAnimationSpeed} onSetRobotJoint={handleSetRobotJoint}
            onToggleAnimationLoop={handleToggleAnimationLoop}
            onToggleAnimationPlay={handleToggleAnimationPlay}
            onToggleRobotFrames={handleToggleRobotFrames}
            onUnloadRobotRecording={handleUnloadRobotRecording}
          />
        </Box>
      )}

      {/* Drag-and-drop highlight ring */}
      {isDraggingFile && (
        <Box className="studio-drop-ring">
          <Box className="studio-pill studio-drop-pill">
            <Text className="studio-drop-label">
              Drop .glb, .js, PDF, or image files
            </Text>
          </Box>
        </Box>
      )}

      {photoOpen && (
        <PhotoOverlay
          bridgeCyclesLabel={bridgeCyclesLabel} canRenderCycles={canRenderCycles}
          closePhotoPreview={closePhotoPreview} frameAutoBusy={frameAutoBusy}
          photo3dDataUrl={photo3dDataUrl} photoBackendLabel={photoBackendLabel}
          photoBusy={photoBusy} photoCanNativeShare={photoCanNativeShare}
          photoCanPhotoreal={photoCanPhotoreal} photoError={photoError}
          photoErrorSource={photoErrorSource} photoHeight={photoHeight} photoMode={photoMode}
          photoOrientation={photoOrientation} photoPendingSource={photoPendingSource}
          photoRealDataUrl={photoRealDataUrl} photoRenderSource={photoRenderSource}
          photoRendering={photoRendering} photoScenePrompt={photoScenePrompt}
          photoSplitPct={photoSplitPct} photoStageH={photoStageH} photoStageW={photoStageW}
          photoTweak={photoTweak} photoViewMode={photoViewMode} photoWidth={photoWidth}
          setPhotoSplitPct={setPhotoSplitPct} setPhotoTweak={setPhotoTweak}
          setPhotoViewMode={setPhotoViewMode} onReframePhoto={handleReframePhoto}
          onExitPhotoMode={handleExitPhotoMode} onOpenPhotoAiSettings={handleOpenPhotoAiSettings}
          onDismissPhotoError={handleDismissPhotoError} onPhotorealRender={handlePhotorealRender}
          onRenderCycles={handleRenderCycles} onSavePhoto={handleSavePhoto}
          onSharePhoto={handleSharePhoto}
        />
      )}

      {/* Toast feedback (rendered at root above Photo Preview overlay across Web, Android, and iOS) */}
      {toastMessage && (
        <Button
          id="studio_toast"
          className="studio-pill studio-interactive studio-toast"
          aria-label="Dismiss notification"
          onClick={() => {
            clearScheduledToast();
            setToastMessage('');
          }}>
          <Text className="studio-body-bright">
            {toastMessage}
          </Text>
        </Button>
      )}

      {createModalOpen && (
        <CreateModal
          createError={createError} createMediaBtnLabel={createMediaBtnLabel}
          createMediaBusy={createMediaBusy} createMediaCanSubmit={createMediaCanSubmit}
          createMediaFiles={createMediaFiles} createMediaHint={createMediaHint}
          createMediaMode={createMediaMode} createMediaPrompt={createMediaPrompt}
          createMediaSampleBusy={createMediaSampleBusy} createMediaWorkflow={createMediaWorkflow}
          createModalIntent={createModalIntent} createOpenNotice={createOpenNotice}
          createPasteBusy={createPasteBusy} createPasteCode={createPasteCode}
          createPasteFilename={createPasteFilename} createPromptBtnLabel={createPromptBtnLabel}
          createPromptBusy={createPromptBusy} createPromptCanSubmit={createPromptCanSubmit}
          createPromptHint={createPromptHint} createPromptMode={createPromptMode}
          createPromptText={createPromptText} createPromptWorkflow={createPromptWorkflow}
          createQueuedFiles={createQueuedFiles} createTab={createTab} createUrl={createUrl}
          createUrlBusy={createUrlBusy} files={files} setCreateError={setCreateError}
          setCreateMediaPrompt={setCreateMediaPrompt} setCreatePasteCode={setCreatePasteCode}
          setCreatePasteFilename={setCreatePasteFilename} setCreatePromptText={setCreatePromptText}
          setCreateTab={setCreateTab} setCreateUrl={setCreateUrl}
          onOpenCreateAiSettings={handleOpenCreateAiSettings} onOpenFromUrl={handleOpenFromUrl}
          onCloseCreateDialog={handleCloseCreateDialog}
          onSetCreateMediaWorkflow={handleSetCreateMediaWorkflow}
          onSetCreatePromptWorkflow={handleSetCreatePromptWorkflow}
          onLoadStarterScript={handleLoadStarterScript}
          onCompilePastedScript={handleCompilePastedScript}
          onPickCreateFiles={handlePickCreateFiles} onRemoveCreateFile={handleRemoveCreateFile}
          onSubmitCreateFiles={handleSubmitCreateFiles} onLoadSampleAduDrawings={handleLoadSampleAduDrawings}
          onSubmitCreateFromPrompt={handleSubmitCreateFromPrompt} onSubmitCreateFromMedia={handleSubmitCreateFromMedia}
        />
      )}

      {scriptModalOpen && (
        <ScriptModal
          canShareLink={canShareLink} compileMsLabel={compileMsLabel} entryFile={entryFile}
          scriptModalBusy={scriptModalBusy} scriptModalCode={scriptModalCode}
          scriptModalDiskChanged={scriptModalDiskChanged} scriptModalError={scriptModalError}
          scriptModalIsBridge={scriptModalIsBridge} scriptModalLoading={scriptModalLoading}
          scriptModalOriginal={scriptModalOriginal} scriptModalPath={scriptModalPath}
          setScriptModalCode={setScriptModalCode}
          setScriptModalDiskChanged={setScriptModalDiskChanged}
          setScriptModalError={setScriptModalError}
          onCopyScript={handleCopyScript} onRevertScript={handleRevertScript}
          onCloseScriptModal={handleCloseScriptModal} onDownloadScript={handleDownloadScript}
          onReloadScriptFromDisk={handleReloadScriptFromDisk}
          onRecompileScript={handleRecompileScript} onShareLink={handleShareLink}
        />
      )}

      {backendModalOpen && (
        <BackendModal
          backendModalContext={backendModalContext} backendModalNotice={backendModalNotice}
          backendModalOpen={backendModalOpen}
          backendModalTab={backendModalTab} backendMode={backendMode} bridgeAgent={bridgeAgent}
          bridgeConnected={bridgeConnected} bridgeError={bridgeError}
          bridgeHasAgent={bridgeHasAgent} bridgeHasAutoFrame={bridgeHasAutoFrame}
          bridgeHasCycles={bridgeHasCycles} bridgeHasPhotoreal={bridgeHasPhotoreal}
          bridgeLiveWatch={bridgeLiveWatch} bridgeMcpCmd={bridgeMcpCmd}
          bridgeOriginHint={bridgeOriginHint} bridgeSetupCmd={bridgeSetupCmd}
          bridgeSetupOpen={bridgeSetupOpen} bridgeSetupRunner={bridgeSetupRunner}
          bridgeUrl={bridgeUrl} closeBackendModal={closeBackendModal} directApiKey={directApiKey}
          directEndpoint={directEndpoint} directHasKey={directHasKey}
          directImageModel={directImageModel} directModel={directModel}
          directProvider={directProvider} photoApiKey={photoApiKey}
          photoBackendLabel={photoBackendLabel} photoCanPhotoreal={photoCanPhotoreal}
          photoHasKey={photoHasKey} photoImageModel={photoImageModel} photoProvider={photoProvider}
          photoSettingsOpen={photoSettingsOpen} reopenBridgeTitle={reopenBridgeTitle}
          setBridgeSetupOpen={setBridgeSetupOpen}
          setDirectApiKey={setDirectApiKey} setDirectEndpoint={setDirectEndpoint}
          setDirectImageModel={setDirectImageModel} setDirectModel={setDirectModel}
          setPhotoApiKey={setPhotoApiKey} setPhotoImageModel={setPhotoImageModel}
          setPhotoSettingsOpen={setPhotoSettingsOpen}
          onCopyBridgeCommand={handleCopyBridgeCommand}
          onConnectBridge={handleConnectBridge} onReopenBridgeProject={handleReopenBridgeProject}
          onSaveDirectSettings={handleSaveDirectSettings}
          onSavePhotoAiSettings={handleSavePhotoAiSettings}
          onSelectBridgeRunner={handleSelectBridgeRunner}
          onSelectDirectProvider={handleSelectDirectProvider}
          onSelectPhotoProvider={handleSelectPhotoProvider}
          onSetBackendMode={handleSetBackendMode} onSetBridgeUrl={handleSetBridgeUrl}
        />
      )}
    </Box>
  );
}
