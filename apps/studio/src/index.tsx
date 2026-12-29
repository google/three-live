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

export const metadata = {
  title: 'Three-Live Studio',
  description: 'Generic multiplatform 3D viewer and AI-assisted scene editor.',
};

const PILL_BTN_BASE = {
  backgroundColor: 'transparent',
  color: '#e2e8f0',
  border: 'none',
  borderRadius: '999px',
  padding: '6px 12px',
  fontSize: '13px',
  fontWeight: '500',
  whiteSpace: 'nowrap',
};

const PILL_BTN_ACTIVE = {
  backgroundColor: 'rgba(56, 189, 248, 0.22)',
  color: '#7dd3fc',
  border: '1px solid rgba(56, 189, 248, 0.45)',
  borderRadius: '999px',
  padding: '5px 12px',
  fontSize: '13px',
  fontWeight: '600',
  whiteSpace: 'nowrap',
};

const CHIP_BTN_BASE = {
  backgroundColor: 'rgba(255, 255, 255, 0.07)',
  color: '#e2e8f0',
  border: '1px solid rgba(255, 255, 255, 0.12)',
  borderRadius: '8px',
  padding: '4px 8px',
  fontSize: '12px',
  fontWeight: '500',
  whiteSpace: 'nowrap',
};

const CHIP_BTN_ACTIVE = {
  backgroundColor: 'rgba(56, 189, 248, 0.22)',
  color: '#7dd3fc',
  border: '1px solid rgba(56, 189, 248, 0.5)',
  borderRadius: '8px',
  padding: '4px 8px',
  fontSize: '12px',
  fontWeight: '600',
  whiteSpace: 'nowrap',
};

const HISTORY_ITEM_BASE = {
  backgroundColor: 'transparent',
  color: '#cbd5e1',
  border: 'none',
  borderRadius: '7px',
  width: '100%',
  textAlign: 'left',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  padding: '6px 8px',
  fontSize: '12px',
  fontWeight: '500',
  whiteSpace: 'nowrap',
};

const HISTORY_ITEM_ACTIVE = {
  backgroundColor: 'rgba(56, 189, 248, 0.16)',
  color: '#7dd3fc',
  border: 'none',
  borderRadius: '7px',
  width: '100%',
  textAlign: 'left',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  padding: '6px 8px',
  fontSize: '12px',
  fontWeight: '600',
  whiteSpace: 'nowrap',
};

const SEG_ITEM_BASE = {
  backgroundColor: 'transparent',
  color: '#94a3b8',
  border: '1px solid transparent',
  borderRadius: '7px',
  padding: '5px 6px',
  fontSize: '12px',
  fontWeight: '500',
  whiteSpace: 'nowrap',
  flex: 1,
  textAlign: 'center',
};

const SEG_ITEM_ACTIVE = {
  backgroundColor: 'rgba(56, 189, 248, 0.2)',
  color: '#e0f2fe',
  border: '1px solid rgba(56, 189, 248, 0.42)',
  borderRadius: '7px',
  padding: '5px 6px',
  fontSize: '12px',
  fontWeight: '600',
  whiteSpace: 'nowrap',
  flex: 1,
  textAlign: 'center',
};

const SEG_MINI_BASE = {
  backgroundColor: 'transparent',
  color: '#94a3b8',
  border: '1px solid transparent',
  borderRadius: '6px',
  padding: '3px 7px',
  fontSize: '11px',
  fontWeight: '500',
  whiteSpace: 'nowrap',
};

const SEG_MINI_ACTIVE = {
  backgroundColor: 'rgba(56, 189, 248, 0.22)',
  color: '#bae6fd',
  border: '1px solid rgba(56, 189, 248, 0.42)',
  borderRadius: '6px',
  padding: '3px 7px',
  fontSize: '11px',
  fontWeight: '600',
  whiteSpace: 'nowrap',
};

const SLIDER_FULL = {opacity: 1};
const SLIDER_DIM = {opacity: 0.45};

const DOCK_SEG_BASE = {
  backgroundColor: 'transparent',
  color: '#cbd5e1',
  border: '1px solid transparent',
  borderRadius: '999px',
  padding: '4px 11px',
  fontSize: '13px',
  fontWeight: '500',
  whiteSpace: 'nowrap',
};

const DOCK_SEG_ACTIVE = {
  backgroundColor: 'rgba(56, 189, 248, 0.24)',
  color: '#e0f2fe',
  border: '1px solid rgba(56, 189, 248, 0.45)',
  borderRadius: '999px',
  padding: '4px 11px',
  fontSize: '13px',
  fontWeight: '600',
  whiteSpace: 'nowrap',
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
  const [fieldOfView, setFieldOfView] = useState('');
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
  const [loadingLabel, setLoadingLabel] = useState('Loading model...');
  const [arAvailable, setArAvailable] = useState(false);

  // View, inspect & XR controls (reactive <ThreeLive> props)
  const [autoRotate, setAutoRotate] = useState(false);
  const [viewExposure, setViewExposure] = useState(1.0);
  const [viewExposureAuto, setViewExposureAuto] = useState(false);
  const [viewExposureAttr, setViewExposureAttr] = useState('1.0');
  const [viewExposureLabel, setViewExposureLabel] = useState('1.00');
  const [viewExposureMin, setViewExposureMin] = useState('');
  const [viewExposureMax, setViewExposureMax] = useState('');
  const [viewExposureSpeed, setViewExposureSpeed] = useState('');
  const [viewToneMapping, setViewToneMapping] = useState('neutral');
  const [viewBloom, setViewBloom] = useState(0);
  const [viewBloomLabel, setViewBloomLabel] = useState('0.00');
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
  const [xrMode, setXrMode] = useState('none');
  const [xrSimulator, setXrSimulator] = useState('none');
  const [xrDepth, setXrDepth] = useState('none');
  const [xrHands, setXrHands] = useState('none');
  const [sharedRoomInput, setSharedRoomInput] = useState('');
  const [sharedRoom, setSharedRoom] = useState('false');
  const [sharedRoomVoice, setSharedRoomVoice] = useState(false);

  // Optional solar lighting state (shown only when scene declares hasSolar)
  const [hasSolar, setHasSolar] = useState(false);
  const [solarDate, setSolarDate] = useState('');
  const [solarLatitude, setSolarLatitude] = useState(0);
  const [solarLongitude, setSolarLongitude] = useState(0);
  const [solarTz, setSolarTz] = useState(0);
  const [northYaw, setNorthYaw] = useState(0);
  const [timeOfDay, setTimeOfDay] = useState(12.0);
  const [timeOfDayExpr, setTimeOfDayExpr] = useState('12');
  const [timeOfDayLabel, setTimeOfDayLabel] = useState('12:00');
  const [viewMood, setViewMood] = useState('');
  const [sunriseHour, setSunriseHour] = useState(6.0);
  const [sunsetHour, setSunsetHour] = useState(20.0);
  const [sunriseLabel, setSunriseLabel] = useState('06:00');
  const [sunsetLabel, setSunsetLabel] = useState('20:00');
  const [solarSummaryText, setSolarSummaryText] = useState('');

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
  const [bridgeCyclesLabel, setBridgeCyclesLabel] = useState('Blender Cycles');
  const [bridgeAgent, setBridgeAgent] = useState('');
  const [bridgeRunner, setBridgeRunner] = useState('none');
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
  const [photoProvider, setPhotoProvider] = useState('');
  const [photoImageModel, setPhotoImageModel] = useState('');
  const [photoApiKey, setPhotoApiKey] = useState('');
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
  const [photoAiState, setPhotoAiState] = useState('offline');
  const [photoBackendLabel, setPhotoBackendLabel] = useState('');
  const [photoCapabilityReason, setPhotoCapabilityReason] = useState('');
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
    Aether.host('studio.init');
  }, []);

  const showWalk = hasWalkable || hasBookmarks;
  const showLayers = layerNames.length > 0;
  const allLayersVisible = hiddenLayerCount === 0;
  const allLayersHidden = layerNames.length > 0 && visibleLayerCount === 0;
  const showLayerFilter = layerNames.length >= 8;
  const layersCountLabel =
    hiddenLayerCount > 0
      ? visibleLayerCount + '/' + layerNames.length
      : String(layerNames.length);
  const isWalking = navigation === 'walkthrough';
  const showTitleText = subtitle ? title + ' · ' + subtitle : title;
  const statsLabel = meshCount + ' meshes · ' + triCount + ' tris · ' + modelBytesLabel;
  const hasScriptSource = Boolean(entryFile || inlineCode);
  const isBridgeScript = Boolean(entryFile && modelFile);
  const isGltfOnly = !hasScriptSource && /\.gltf$/i.test(modelFile);
  const sceneBadge = isBridgeScript ? 'JS → GLB' : hasScriptSource ? 'JS' : isGltfOnly ? 'GLTF' : 'GLB';
  const scenePrimaryName = entryFile || modelFile || title || 'Untitled scene';
  const hasModelBytes = Boolean(modelBytesLabel && modelBytesLabel !== '0 B');
  const sceneMetaLine = isBridgeScript
    ? 'Compiles to ' +
      modelFile +
      (hasModelBytes ? ' (' + modelBytesLabel + ')' : '') +
      ' · ' +
      meshCount +
      ' meshes · ' +
      triCount +
      ' tris'
    : hasScriptSource
      ? meshCount + ' meshes · ' + triCount + ' tris' + (compileMsLabel ? ' · ' + compileMsLabel : '')
      : (hasModelBytes ? modelBytesLabel + ' · ' : '') + meshCount + ' meshes · ' + triCount + ' tris';
  const scriptIsDirty = scriptModalCode !== scriptModalOriginal;
  const historyTriggerLabel = activeVersionLabel
    ? activeVersionLabel
    : activeVersionId
      ? activeVersionId
      : '';
  const historyCountLabel = versions.length === 1 ? '1 version' : versions.length + ' versions';
  const photoHasReal = Boolean(photoRealDataUrl);
  const photoActiveVariant = photoHasReal && photoViewMode !== '3d' ? 'photoreal' : '3d';
  const photoDimsLabel = photoWidth > 0 && photoHeight > 0 ? photoWidth + ' × ' + photoHeight : '';
  const photoSaveLabel = !photoHasReal
    ? 'Save'
    : photoActiveVariant === 'photoreal'
      ? photoRenderSource === 'cycles'
        ? 'Save Cycles'
        : 'Save Photoreal'
      : 'Save 3D';
  const effectivePhotoProviderUi = photoProvider || (directProvider === 'openai' ? 'openai' : 'gemini');
  const effectivePhotoOrientation = photoOrientation === 'portrait' ? 'portrait' : 'landscape';
  const frameHasSelection = selections.length > 0;
  const frameTargetLabel = selections.length > 0 ? selections[selections.length - 1].mesh : '';
  const showBookmarkStrip = !photoMode && bookmarkNames.length > 0 && (isWalking || savedBookmarkCount > 0);
  const popoverBottom = showBookmarkStrip ? '112px' : '68px';
  const frameStatusLabel =
    (frameIsLevel ? 'Level' : 'Tilted') + (frameLensMm > 0 ? ' · ' + frameLensMm + 'mm' : '');
  const hiddenMeshCount = hiddenMeshList.length;
  const activeBackendTab = backendModalTab || backendMode;
  const openBackendModal = () => {
    setBackendModalTab('');
    setBackendModalNotice('');
    setBackendModalContext('');
    setBridgeSetupOpen(false);
    setBackendModalOpen(true);
  };
  const closeBackendModal = () => {
    setBackendModalTab('');
    setBackendModalNotice('');
    setBackendModalContext('');
    setBridgeSetupOpen(false);
    setBackendModalOpen(false);
  };
  const closePhotoPreview = () => {
    Aether.host('studio.exitPhotoMode');
  };

  const selectDrawerTab = (tab) => {
    setActiveTab(tab);
    setHistoryOpen(false);
    if (tab !== 'edit') {
      Aether.host('studio.clearSelection');
    }
  };

  const renderDrawer = (isMobile) => (
    <VStack style={{flex: 1, minHeight: 0, width: '100%', boxSizing: 'border-box'}}>
      {/* Drawer Header: status bar + 4-tab recessed segmented nav */}
      <VStack
        style={{
          padding: '10px 12px 10px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.09)',
          gap: '8px',
          width: '100%',
          boxSizing: 'border-box',
        }}>
        <HStack
          style={{
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            width: '100%',
          }}>
          <Button
            className="studio-btn"
            aria-label="Configure AI backend"
            style={{
              backgroundColor: 'rgba(255, 255, 255, 0.05)',
              color: '#cbd5e1',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              borderRadius: '999px',
              padding: '4px 10px',
              fontSize: '12px',
              fontWeight: '500',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
            onClick={openBackendModal}>
            <span style={{color: backendDotColor, fontSize: '10px'}}>●</span>
            <span>{backendStatusLabel}</span>
          </Button>

          <HStack style={{gap: '4px', alignItems: 'center'}}>
            {isMobile && (
              <Button
                className="studio-text-action"
                aria-label="Cycle sheet height"
                style={{padding: '4px 8px', fontSize: '13px'}}
                onClick={() =>
                  setSheetDetent((prev) => (prev === 'peek' ? 'half' : prev === 'half' ? 'full' : 'peek'))
                }>
                {sheetDetent === 'full' ? '▾' : '▴'}
              </Button>
            )}
            <Button
              className="studio-text-action"
              aria-label="Close drawer"
              style={{padding: '4px 8px', fontSize: '15px', color: '#94a3b8'}}
              onClick={() => {
                setDrawerOpen(false);
                setHistoryOpen(false);
                Aether.host('studio.clearSelection');
              }}>
              ×
            </Button>
          </HStack>
        </HStack>

        <HStack className="studio-seg-track" style={{gap: '2px', width: '100%'}}>
          <Button
            className="studio-btn"
            style={activeTab === 'edit' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
            onClick={() => selectDrawerTab('edit')}>
            ✦ Edit
          </Button>
          <Button
            className="studio-btn"
            style={activeTab === 'inspect' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
            onClick={() => selectDrawerTab('inspect')}>
            ⊞ Inspect
          </Button>
          <Button
            className="studio-btn"
            style={activeTab === 'xr' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
            onClick={() => selectDrawerTab('xr')}>
            XR
          </Button>
          <Button
            className="studio-btn"
            style={activeTab === 'project' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
            onClick={() => selectDrawerTab('project')}>
            ◫ Project
          </Button>
        </HStack>
      </VStack>

      {/* Edit Tab (the ONLY tab that enables click-to-select) */}
      {activeTab === 'edit' && (
        <ScrollView
          className="studio-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            padding: '12px',
            width: '100%',
            boxSizing: 'border-box',
          }}>
          <VStack style={{gap: '12px', width: '100%', boxSizing: 'border-box'}}>
            {/* Compact Click-to-Target Bar */}
            <VStack className="studio-card" style={{gap: '6px', width: '100%', padding: '9px 11px'}}>
              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                  {selections.length > 0 ? 'TARGET · ' + selections.length + ' SELECTED' : 'TARGET'}
                </Text>
                {selections.length > 0 && (
                  <Button
                    className="studio-text-action"
                    onClick={() => Aether.host('studio.clearSelection')}>
                    Clear
                  </Button>
                )}
              </HStack>
              {selections.length === 0 ? (
                <Text style={{fontSize: '12px', color: '#64748b'}}>
                  Whole scene · click a mesh to target (Shift for multi)
                </Text>
              ) : (
                <HStack style={{gap: '5px', flexWrap: 'wrap', alignItems: 'center'}}>
                  {selections.map((sel) => (
                    <HStack
                      key={sel.mesh}
                      style={{
                        backgroundColor: 'rgba(56, 189, 248, 0.16)',
                        border: '1px solid rgba(56, 189, 248, 0.4)',
                        borderRadius: '999px',
                        padding: '2px 8px',
                        gap: '5px',
                        alignItems: 'center',
                      }}>
                      <Text style={{fontSize: '12px', fontWeight: '500', color: '#bae6fd'}}>
                        {'@' + sel.mesh}
                      </Text>
                      <Button
                        className="studio-btn"
                        aria-label={'Remove ' + sel.mesh}
                        style={{
                          backgroundColor: 'transparent',
                          border: 'none',
                          color: '#bae6fd',
                          padding: '0 2px',
                          fontSize: '13px',
                        }}
                        onClick={() => Aether.host('studio.removeSelection', {mesh: sel.mesh})}>
                        ×
                      </Button>
                    </HStack>
                  ))}
                </HStack>
              )}
            </VStack>

            {/* Pending reference image chip for Direct API image-to-3D */}
            {directPendingImage && (
              <HStack
                style={{
                  backgroundColor: 'rgba(56, 189, 248, 0.14)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  borderRadius: '10px',
                  padding: '5px 10px',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  width: '100%',
                  boxSizing: 'border-box',
                }}>
                <Text style={{fontSize: '12px', color: '#bae6fd'}}>
                  {'Attached: ' + directPendingImage}
                </Text>
                <Button
                  className="studio-btn"
                  aria-label="Remove attached image"
                  style={{backgroundColor: 'transparent', border: 'none', color: '#bae6fd', fontSize: '13px', padding: '0 2px'}}
                  onClick={() => Aether.host('studio.clearPendingImage')}>
                  ×
                </Button>
              </HStack>
            )}

            {/* Unified Prompt Composer Card */}
            <VStack className="studio-composer" style={{width: '100%'}}>
              <textarea
                id="studio_prompt_input"
                className="studio-textarea"
                rows={4}
                wrap="soft"
                placeholder="Describe an edit to this 3D scene..."
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                style={{
                  width: '100%',
                  minHeight: '88px',
                  backgroundColor: 'transparent',
                  color: '#f1f5f9',
                  border: 'none',
                  padding: '10px 12px 6px',
                  fontSize: '13px',
                  lineHeight: '1.45',
                  boxSizing: 'border-box',
                }}
              />
              <HStack
                style={{
                  padding: '6px 8px 8px',
                  gap: '6px',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  borderTop: '1px solid rgba(255, 255, 255, 0.06)',
                  width: '100%',
                  boxSizing: 'border-box',
                }}>
                <HStack className="studio-seg-track" style={{gap: '1px', padding: '2px', borderRadius: '8px'}}>
                  <Button
                    className="studio-btn"
                    style={editSpeedMode === 'auto' ? SEG_MINI_ACTIVE : SEG_MINI_BASE}
                    onClick={() => Aether.host('studio.setEditSpeedMode', {mode: 'auto'})}>
                    Auto
                  </Button>
                  <Button
                    className="studio-btn"
                    style={editSpeedMode === 'fast' ? SEG_MINI_ACTIVE : SEG_MINI_BASE}
                    onClick={() => Aether.host('studio.setEditSpeedMode', {mode: 'fast'})}>
                    Fast
                  </Button>
                  <Button
                    className="studio-btn"
                    style={editSpeedMode === 'full' ? SEG_MINI_ACTIVE : SEG_MINI_BASE}
                    onClick={() => Aether.host('studio.setEditSpeedMode', {mode: 'full'})}>
                    Full
                  </Button>
                </HStack>
                <HStack style={{gap: '4px', alignItems: 'center'}}>
                  <Button
                    className="studio-text-action"
                    style={{padding: '5px 8px', fontSize: '12px'}}
                    onClick={() => Aether.host('studio.copyPrompt')}>
                    Copy
                  </Button>
                  <Button
                    className="studio-btn"
                    disabled={isEditing}
                    style={{
                      backgroundColor: isEditing ? 'rgba(56, 189, 248, 0.35)' : '#38bdf8',
                      color: '#0b1120',
                      border: 'none',
                      borderRadius: '8px',
                      padding: '6px 13px',
                      fontSize: '12px',
                      fontWeight: '600',
                      whiteSpace: 'nowrap',
                    }}
                    onClick={() => Aether.host('studio.sendEdit')}>
                    {isEditing ? 'Running...' : 'Send ✦'}
                  </Button>
                </HStack>
              </HStack>
            </VStack>

            {/* Live SSE Progress Steps & Collapsible Logs */}
            {(editSteps.length > 0 || editError || editLogs.length > 0) && (
              <VStack className="studio-card" style={{gap: '8px', width: '100%'}}>
                {editSteps.length > 0 && (
                  <VStack style={{gap: '4px', width: '100%'}}>
                    {editSteps.map((step) => (
                      <HStack key={step.id} style={{gap: '7px', alignItems: 'center', width: '100%'}}>
                        <Text
                          style={{
                            fontSize: '11px',
                            fontWeight: '700',
                            color:
                              step.status === 'error'
                                ? '#fca5a5'
                                : step.status === 'done'
                                  ? '#86efac'
                                  : '#38bdf8',
                          }}>
                          {step.status === 'done' ? '✓' : step.status === 'error' ? '✕' : '◌'}
                        </Text>
                        <Text
                          style={{
                            fontSize: '12px',
                            color:
                              step.status === 'error'
                                ? '#fca5a5'
                                : step.status === 'done'
                                  ? '#cbd5e1'
                                  : '#e0f2fe',
                            flex: 1,
                            minWidth: 0,
                          }}>
                          {step.message}
                        </Text>
                      </HStack>
                    ))}
                  </VStack>
                )}

                {editError && (
                  <Box
                    style={{
                      backgroundColor: 'rgba(239, 68, 68, 0.14)',
                      border: '1px solid rgba(239, 68, 68, 0.38)',
                      borderRadius: '8px',
                      padding: '7px 9px',
                      width: '100%',
                      boxSizing: 'border-box',
                    }}>
                    <Text style={{fontSize: '12px', color: '#fca5a5'}}>
                      {editError}
                    </Text>
                  </Box>
                )}

                {editLogs.length > 0 && (
                  <VStack style={{gap: '6px', width: '100%'}}>
                    <Button
                      className="studio-text-action"
                      style={{
                        padding: '2px 0',
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                      onClick={() => setEditLogsOpen((prev) => !prev)}>
                      <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                        {'Logs (' + editLogs.length + ')'}
                      </Text>
                      <Text style={{fontSize: '11px', color: '#64748b'}}>
                        {editLogsOpen ? '▾' : '▸'}
                      </Text>
                    </Button>
                    {editLogsOpen && (
                      <Box
                        className="studio-mono studio-scroll"
                        style={{
                          backgroundColor: 'rgba(0, 0, 0, 0.38)',
                          border: '1px solid rgba(255, 255, 255, 0.08)',
                          borderRadius: '8px',
                          padding: '8px',
                          width: '100%',
                          maxHeight: '160px',
                          boxSizing: 'border-box',
                        }}>
                        <VStack style={{gap: '2px'}}>
                          {editLogs.map((line) => (
                            <Text key={line} style={{fontSize: '11px', color: '#94a3b8'}}>
                              {line}
                            </Text>
                          ))}
                        </VStack>
                      </Box>
                    )}
                  </VStack>
                )}
              </VStack>
            )}

            {/* Edit History Dropdown + Undo */}
            {versions.length > 0 && (
              <VStack className="studio-card" style={{gap: '8px', width: '100%'}}>
                <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                  <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                    HISTORY
                  </Text>
                  <Text className="studio-tabular" style={{fontSize: '11px', color: '#64748b'}}>
                    {historyCountLabel}
                  </Text>
                </HStack>
                <HStack style={{gap: '6px', alignItems: 'center', width: '100%'}}>
                  <Button
                    className="studio-btn"
                    aria-label="Select history version"
                    disabled={isEditing}
                    style={{
                      backgroundColor: 'rgba(0, 0, 0, 0.3)',
                      color: '#e2e8f0',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      borderRadius: '8px',
                      flex: 1,
                      minWidth: 0,
                      padding: '6px 10px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                    }}
                    onClick={() => setHistoryOpen((prev) => !prev)}>
                    <Text
                      style={{
                        fontSize: '12px',
                        color: '#e2e8f0',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                        flex: 1,
                        textAlign: 'left',
                      }}>
                      {historyTriggerLabel}
                    </Text>
                    <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                      {historyOpen ? '▴' : '▾'}
                    </Text>
                  </Button>
                  {canUndo && (
                    <Button
                      className="studio-btn"
                      disabled={isEditing}
                      style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.06)',
                        color: '#e2e8f0',
                        border: '1px solid rgba(255, 255, 255, 0.1)',
                        borderRadius: '8px',
                        padding: '6px 10px',
                        fontSize: '12px',
                        fontWeight: '500',
                        whiteSpace: 'nowrap',
                      }}
                      onClick={() => {
                        setHistoryOpen(false);
                        Aether.host('studio.undoVersion');
                      }}>
                      ↺ Undo
                    </Button>
                  )}
                </HStack>
                {historyOpen && !isEditing && (
                  <VStack
                    className="studio-scroll"
                    style={{
                      backgroundColor: 'rgba(8, 12, 20, 0.85)',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      borderRadius: '9px',
                      padding: '4px',
                      gap: '2px',
                      width: '100%',
                      maxHeight: '220px',
                      boxSizing: 'border-box',
                    }}>
                    {historyItems.map((v) => (
                      <Button
                        key={v.id}
                        className="studio-btn studio-list-row"
                        disabled={isEditing}
                        style={v.active ? HISTORY_ITEM_ACTIVE : HISTORY_ITEM_BASE}
                        onClick={() => {
                          setHistoryOpen(false);
                          Aether.host('studio.restoreVersion', {versionId: v.id});
                        }}>
                        {(v.active ? '✓ ' : '') + v.displayLabel}
                      </Button>
                    ))}
                  </VStack>
                )}
              </VStack>
            )}

          </VStack>
        </ScrollView>
      )}

      {/* Inspect Tab (zero-scroll 2-card geometry & look controls; selection disabled) */}
      {activeTab === 'inspect' && (
        <ScrollView
          className="studio-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            padding: '12px',
            width: '100%',
            boxSizing: 'border-box',
          }}>
          <VStack style={{gap: '12px', width: '100%', boxSizing: 'border-box'}}>
            {/* Card 1: Geometry (Measure, Section Cut, Explode) */}
            <VStack className="studio-card" style={{gap: '12px', width: '100%'}}>
              <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                GEOMETRY
              </Text>

              {/* Measure */}
              <VStack style={{gap: '6px', width: '100%'}}>
                <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>Measure</Text>
                <HStack className="studio-seg-track" style={{gap: '2px', width: '100%'}}>
                  <Button
                    className="studio-btn"
                    style={spatialMeasure === 'none' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'spatialMeasure', value: 'none'})}>
                    Off
                  </Button>
                  <Button
                    className="studio-btn"
                    style={spatialMeasure === 'bounds' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'spatialMeasure', value: 'bounds'})}>
                    Bounds
                  </Button>
                  <Button
                    className="studio-btn"
                    style={spatialMeasure === 'tape' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'spatialMeasure', value: 'tape'})}>
                    Tape
                  </Button>
                </HStack>
                {spatialMeasure === 'bounds' && (
                  <HStack
                    style={{
                      backgroundColor: 'rgba(56, 189, 248, 0.08)',
                      border: '1px solid rgba(56, 189, 248, 0.22)',
                      borderRadius: '8px',
                      padding: '6px 9px',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      width: '100%',
                      boxSizing: 'border-box',
                    }}>
                    <Text style={{fontSize: '11px', color: '#94a3b8'}}>W × H × D</Text>
                    <Text className="studio-tabular" style={{fontSize: '12px', fontWeight: '600', color: '#bae6fd'}}>
                      {measureReadout || 'Bounds overlay active'}
                    </Text>
                  </HStack>
                )}
                {spatialMeasure === 'tape' && (
                  <HStack
                    style={{
                      backgroundColor: 'rgba(56, 189, 248, 0.08)',
                      border: '1px solid rgba(56, 189, 248, 0.22)',
                      borderRadius: '8px',
                      padding: '5px 8px',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                      width: '100%',
                      boxSizing: 'border-box',
                    }}>
                    <Text className="studio-tabular" style={{fontSize: '11px', color: '#bae6fd', flex: 1, minWidth: 0}}>
                      {measureReadout || 'Pick two points on the model'}
                    </Text>
                    <Button
                      className="studio-text-action"
                      style={{color: '#7dd3fc', fontWeight: '600'}}
                      onClick={() => Aether.host('studio.clearMeasure')}>
                      Clear
                    </Button>
                  </HStack>
                )}
              </VStack>

              {/* Section Cut */}
              <VStack style={{gap: '6px', width: '100%'}}>
                <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>Section cut</Text>
                <HStack className="studio-seg-track" style={{gap: '2px', width: '100%'}}>
                  <Button
                    className="studio-btn"
                    style={sectionAxis === 'none' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'none'})}>
                    Off
                  </Button>
                  <Button
                    className="studio-btn"
                    style={sectionAxis === 'x' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'x'})}>
                    X
                  </Button>
                  <Button
                    className="studio-btn"
                    style={sectionAxis === 'y' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'y'})}>
                    Y
                  </Button>
                  <Button
                    className="studio-btn"
                    style={sectionAxis === 'z' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'z'})}>
                    Z
                  </Button>
                </HStack>
                {sectionAxis !== 'none' && (
                  <VStack style={{gap: '4px', width: '100%', paddingTop: '2px'}}>
                    <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                      <Text style={{fontSize: '11px', color: '#94a3b8'}}>Position</Text>
                      <HStack style={{gap: '6px', alignItems: 'center'}}>
                        <Text className="studio-tabular" style={{fontSize: '11px', color: '#cbd5e1'}}>
                          {sectionOffsetLabel}
                        </Text>
                        <Button
                          className="studio-btn"
                          style={sectionCap === 'solid' ? SEG_MINI_ACTIVE : CHIP_BTN_BASE}
                          onClick={() =>
                            Aether.host('studio.setViewOption', {
                              key: 'sectionCap',
                              value: sectionCap === 'solid' ? 'none' : 'solid',
                            })
                          }>
                          Solid cap
                        </Button>
                        <Button
                          className="studio-btn"
                          style={sectionFlipped ? SEG_MINI_ACTIVE : CHIP_BTN_BASE}
                          onClick={() =>
                            Aether.host('studio.setViewOption', {key: 'sectionFlip', value: !sectionFlipped})
                          }>
                          Flip ±
                        </Button>
                      </HStack>
                    </HStack>
                    <Slider
                      min={0}
                      max={1}
                      step={0.01}
                      value={sectionOffset}
                      aria-label="Section cut position"
                      onChange={(e) =>
                        Aether.host('studio.setViewOption', {key: 'sectionOffset', value: Number(e.target.value)})
                      }
                    />
                  </VStack>
                )}
              </VStack>

              {/* Explode */}
              <VStack style={{gap: '4px', width: '100%'}}>
                <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                  <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>Explode</Text>
                  <Text className="studio-tabular" style={{fontSize: '11px', color: '#94a3b8'}}>
                    {explodeLabel}
                  </Text>
                </HStack>
                <Slider
                  min={0}
                  max={1}
                  step={0.02}
                  value={explode}
                  aria-label="Explode"
                  onChange={(e) => Aether.host('studio.setViewOption', {key: 'explode', value: Number(e.target.value)})}
                />
              </VStack>
            </VStack>

            {/* Card 2: Look & Camera */}
            <VStack className="studio-card" style={{gap: '12px', width: '100%'}}>
              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                  LOOK &amp; CAMERA
                </Text>
                <Button
                  className="studio-text-action"
                  onClick={() => Aether.host('studio.resetView')}>
                  Reset
                </Button>
              </HStack>

              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>Auto-rotate</Text>
                <Switch
                  checked={autoRotate}
                  aria-label="Auto-rotate"
                  onChange={(e) =>
                    Aether.host('studio.setViewOption', {key: 'autoRotate', value: Boolean(e.target.checked)})
                  }
                />
              </HStack>

              <VStack style={{gap: '4px', width: '100%'}}>
                <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                  <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>Exposure</Text>
                  <HStack style={{gap: '6px', alignItems: 'center'}}>
                    <Button
                      id="studio_exposure_auto_btn"
                      className="studio-btn"
                      style={viewExposureAuto ? SEG_MINI_ACTIVE : SEG_MINI_BASE}
                      onClick={() =>
                        Aether.host('studio.setViewOption', {key: 'exposureAuto', value: !viewExposureAuto})
                      }>
                      Auto
                    </Button>
                    <Text className="studio-tabular" style={{fontSize: '11px', color: '#94a3b8'}}>
                      {viewExposureLabel}
                    </Text>
                  </HStack>
                </HStack>
                <Slider
                  min={0.4}
                  max={2.5}
                  step={0.05}
                  value={viewExposure}
                  style={viewExposureAuto ? SLIDER_DIM : SLIDER_FULL}
                  aria-label="Exposure"
                  onChange={(e) =>
                    Aether.host('studio.setViewOption', {key: 'exposure', value: Number(e.target.value)})
                  }
                />
              </VStack>

              <VStack style={{gap: '4px', width: '100%'}}>
                <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                  <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>Bloom</Text>
                  <Text className="studio-tabular" style={{fontSize: '11px', color: '#94a3b8'}}>
                    {viewBloomLabel}
                  </Text>
                </HStack>
                <Slider
                  min={0}
                  max={1}
                  step={0.02}
                  value={viewBloom}
                  aria-label="Bloom"
                  onChange={(e) => Aether.host('studio.setViewOption', {key: 'bloom', value: Number(e.target.value)})}
                />
              </VStack>

              <VStack style={{gap: '6px', width: '100%'}}>
                <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>Tone mapping</Text>
                <HStack className="studio-seg-track" style={{gap: '2px', width: '100%'}}>
                  <Button
                    className="studio-btn"
                    style={viewToneMapping === 'neutral' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'neutral'})}>
                    Neutral
                  </Button>
                  <Button
                    className="studio-btn"
                    style={viewToneMapping === 'aces' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'aces'})}>
                    ACES
                  </Button>
                  <Button
                    className="studio-btn"
                    style={viewToneMapping === 'agx' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'agx'})}>
                    AgX
                  </Button>
                  <Button
                    className="studio-btn"
                    style={viewToneMapping === 'reinhard' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                    onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'reinhard'})}>
                    Reinhard
                  </Button>
                </HStack>
              </VStack>
            </VStack>
          </VStack>
        </ScrollView>
      )}

      {/* XR Tab */}
      {activeTab === 'xr' && (
        <ScrollView
          className="studio-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            padding: '12px',
            width: '100%',
            boxSizing: 'border-box',
          }}>
          <VStack style={{gap: '12px', width: '100%', boxSizing: 'border-box'}}>
            {arAvailable && hasModel && (
              <Button
                className="studio-btn"
                style={{
                  backgroundColor: '#38bdf8',
                  color: '#0b1120',
                  border: 'none',
                  borderRadius: '10px',
                  padding: '9px 14px',
                  fontSize: '13px',
                  fontWeight: '600',
                  width: '100%',
                }}
                onClick={() => Aether.host('studio.activateAR')}>
                View in AR
              </Button>
            )}

            <VStack className="studio-card" style={{gap: '12px', width: '100%'}}>
              <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                SESSION &amp; ENVIRONMENT
              </Text>
              <VStack style={{gap: '6px', width: '100%'}}>
                <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>Session mode</Text>
                <HStack className="studio-seg-track" style={{gap: '2px', width: '100%'}}>
                  <Button className="studio-btn" style={xrMode === 'none' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrMode('none')}>Off</Button>
                  <Button className="studio-btn" style={xrMode === 'auto' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrMode('auto')}>Auto</Button>
                  <Button className="studio-btn" style={xrMode === 'ar' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrMode('ar')}>AR</Button>
                  <Button className="studio-btn" style={xrMode === 'vr' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrMode('vr')}>VR</Button>
                </HStack>
              </VStack>

              <VStack style={{gap: '6px', width: '100%'}}>
                <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>3D Room simulator</Text>
                <HStack className="studio-seg-track" style={{gap: '2px', width: '100%'}}>
                  <Button className="studio-btn" style={xrSimulator === 'none' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrSimulator('none')}>Off</Button>
                  <Button className="studio-btn" style={xrSimulator === 'living-room' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrSimulator('living-room')}>Room</Button>
                  <Button className="studio-btn" style={xrSimulator === 'office' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrSimulator('office')}>Office</Button>
                  <Button className="studio-btn" style={xrSimulator === 'tabletop' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrSimulator('tabletop')}>Table</Button>
                </HStack>
              </VStack>
            </VStack>

            <VStack className="studio-card" style={{gap: '12px', width: '100%'}}>
              <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                SPATIAL SENSORS
              </Text>
              <VStack style={{gap: '6px', width: '100%'}}>
                <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>Depth</Text>
                <HStack className="studio-seg-track" style={{gap: '2px', width: '100%'}}>
                  <Button className="studio-btn" style={xrDepth === 'none' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrDepth('none')}>Off</Button>
                  <Button className="studio-btn" style={xrDepth === 'occlusion' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrDepth('occlusion')}>Occlusion</Button>
                  <Button className="studio-btn" style={xrDepth === 'occlusion-physics' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrDepth('occlusion-physics')}>Physics</Button>
                </HStack>
              </VStack>

              <VStack style={{gap: '6px', width: '100%'}}>
                <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>Hands</Text>
                <HStack className="studio-seg-track" style={{gap: '2px', width: '100%'}}>
                  <Button className="studio-btn" style={xrHands === 'none' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrHands('none')}>Off</Button>
                  <Button className="studio-btn" style={xrHands === 'gestures' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrHands('gestures')}>Gestures</Button>
                  <Button className="studio-btn" style={xrHands === 'joints' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE} onClick={() => setXrHands('joints')}>Joints</Button>
                </HStack>
              </VStack>
            </VStack>

            <VStack className="studio-card" style={{gap: '10px', width: '100%'}}>
              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                  SHARED ROOM
                </Text>
                <HStack style={{gap: '6px', alignItems: 'center'}}>
                  <Text style={{fontSize: '11px', color: '#94a3b8'}}>Voice</Text>
                  <Switch
                    checked={sharedRoomVoice}
                    aria-label="Shared room voice"
                    onChange={(e) => setSharedRoomVoice(Boolean(e.target.checked))}
                  />
                </HStack>
              </HStack>
              <HStack style={{gap: '6px', alignItems: 'center', width: '100%'}}>
                <Box style={{flex: 1, minWidth: 0}}>
                  <Input
                    className="studio-input"
                    placeholder="Room name or wss://…"
                    value={sharedRoomInput}
                    onChange={(e) => setSharedRoomInput(e.target.value)}
                    style={{padding: '6px 9px', fontSize: '12px'}}
                  />
                </Box>
                <Button
                  className="studio-btn"
                  style={sharedRoom !== 'false' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                  onClick={() => {
                    if (sharedRoom !== 'false') {
                      setSharedRoom('false');
                    } else if (sharedRoomInput) {
                      setSharedRoom(sharedRoomInput);
                    }
                  }}>
                  {sharedRoom !== 'false' ? 'Leave' : 'Join'}
                </Button>
              </HStack>
            </VStack>
          </VStack>
        </ScrollView>
      )}

      {/* Project Tab (Unified Scene card, Export & Share, Reference Files, Checks, Close project) */}
      {activeTab === 'project' && (
        <ScrollView
          className="studio-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            padding: '12px',
            width: '100%',
            boxSizing: 'border-box',
          }}>
          <VStack style={{gap: '12px', width: '100%', boxSizing: 'border-box'}}>
            {/* Unified Scene Card (.glb / .gltf / .js / Bridge .js -> .glb) */}
            <VStack id="studio_scene_card" className="studio-card" style={{gap: '8px', width: '100%'}}>
              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                  SCENE
                </Text>
                <Button
                  id="studio_replace_scene_btn"
                  className="studio-text-action"
                  style={{color: '#7dd3fc', fontWeight: '600'}}
                  onClick={() =>
                    Aether.host('studio.openCreateDialog', {
                      intent: hasModel ? 'replace' : 'create',
                      tab: 'open',
                    })
                  }>
                  {hasModel ? 'Replace' : 'Open'}
                </Button>
              </HStack>

              {!hasModel ? (
                <Text style={{fontSize: '13px', color: '#94a3b8'}}>
                  No scene loaded
                </Text>
              ) : (
                <VStack style={{gap: '6px', width: '100%'}}>
                  <HStack
                    style={{
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                      width: '100%',
                    }}>
                    <HStack style={{gap: '6px', alignItems: 'center', flex: 1, minWidth: 0}}>
                      <Text
                        style={{
                          fontSize: '13px',
                          fontWeight: '600',
                          color: '#f1f5f9',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          minWidth: 0,
                        }}>
                        {scenePrimaryName}
                      </Text>
                      <Box className={hasScriptSource ? 'studio-badge' : 'studio-badge-muted'}>
                        <Text
                          style={{
                            fontSize: '10px',
                            fontWeight: '700',
                            color: hasScriptSource ? '#7dd3fc' : '#cbd5e1',
                            whiteSpace: 'nowrap',
                          }}>
                          {sceneBadge}
                        </Text>
                      </Box>
                    </HStack>
                    {hasScriptSource && (
                      <Button
                        id="studio_view_js_btn"
                        className="studio-btn"
                        style={CHIP_BTN_BASE}
                        onClick={() => Aether.host('studio.openScriptModal', {path: entryFile})}>
                        View JS
                      </Button>
                    )}
                  </HStack>

                  <Text className="studio-tabular" style={{fontSize: '11px', color: '#94a3b8'}}>
                    {sceneMetaLine}
                  </Text>

                  {!hasScriptSource && (
                    <Text style={{fontSize: '11px', color: '#64748b', lineHeight: '1.35'}}>
                      {(isGltfOnly ? 'glTF mesh' : 'Binary mesh') + ' — use Replace to open or paste a .js script.'}
                    </Text>
                  )}

                  {hasScriptSource && sourceFiles.length > 1 && (
                    <VStack style={{gap: '3px', width: '100%', paddingTop: '6px'}}>
                      <Box style={{height: '1px', width: '100%', backgroundColor: 'rgba(255, 255, 255, 0.07)', marginBottom: '4px'}} />
                      {sourceFiles.map((f) => (
                        <Button
                          key={f.path}
                          className="studio-btn studio-list-row"
                          style={{
                            backgroundColor: 'transparent',
                            border: 'none',
                            width: '100%',
                            padding: '5px 6px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '8px',
                            boxSizing: 'border-box',
                            textAlign: 'left',
                          }}
                          onClick={() => Aether.host('studio.openScriptModal', {path: f.path})}>
                          <HStack style={{gap: '6px', alignItems: 'center', flex: 1, minWidth: 0}}>
                            <Text
                              style={{
                                fontSize: '12px',
                                color: f.path === entryFile ? '#e0f2fe' : '#cbd5e1',
                                fontWeight: f.path === entryFile ? '600' : '400',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                minWidth: 0,
                              }}>
                              {f.path}
                            </Text>
                            {f.path === entryFile && (
                              <Text style={{fontSize: '10px', fontWeight: '600', color: '#7dd3fc', whiteSpace: 'nowrap'}}>
                                entry
                              </Text>
                            )}
                          </HStack>
                          <Text className="studio-tabular" style={{fontSize: '11px', color: '#64748b', whiteSpace: 'nowrap'}}>
                            {f.sizeLabel}
                          </Text>
                        </Button>
                      ))}
                    </VStack>
                  )}
                </VStack>
              )}
            </VStack>

            {/* Export & Share (clean borderless rows, zero duplicate GLB chips) */}
            {hasModel && (
              <VStack className="studio-card" style={{gap: '6px', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                  EXPORT &amp; SHARE
                </Text>
                <VStack style={{gap: '2px', width: '100%'}}>
                  {hasScriptSource && (
                    <HStack
                      className="studio-list-row"
                      style={{
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '6px 6px',
                        gap: '8px',
                        width: '100%',
                        boxSizing: 'border-box',
                      }}>
                      <VStack style={{gap: '1px', flex: 1, minWidth: 0}}>
                        <Text style={{fontSize: '12px', fontWeight: '500', color: '#e2e8f0'}}>
                          Scene script (.js)
                        </Text>
                        <Text style={{fontSize: '11px', color: '#64748b'}}>
                          {entryFile || 'scene.js'}
                        </Text>
                      </VStack>
                      <Button
                        className="studio-text-action"
                        style={{color: '#7dd3fc', fontWeight: '600'}}
                        onClick={() => Aether.host('studio.exportModel', {format: 'js'})}>
                        Download
                      </Button>
                    </HStack>
                  )}

                  <HStack
                    className="studio-list-row"
                    style={{
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '6px 6px',
                      gap: '8px',
                      width: '100%',
                      boxSizing: 'border-box',
                    }}>
                    <VStack style={{gap: '1px', flex: 1, minWidth: 0}}>
                      <Text style={{fontSize: '12px', fontWeight: '500', color: '#e2e8f0'}}>
                        glTF Binary (.glb)
                      </Text>
                      <Text className="studio-tabular" style={{fontSize: '11px', color: '#64748b'}}>
                        {primaryGlbSizeLabel ? 'Web & 3D · ' + primaryGlbSizeLabel : 'Web & 3D standard'}
                      </Text>
                    </VStack>
                    <Button
                      className="studio-text-action"
                      style={{color: '#7dd3fc', fontWeight: '600'}}
                      onClick={() => Aether.host('studio.exportModel', {format: 'glb'})}>
                      Download
                    </Button>
                  </HStack>

                  <HStack
                    className="studio-list-row"
                    style={{
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '6px 6px',
                      gap: '8px',
                      width: '100%',
                      boxSizing: 'border-box',
                    }}>
                    <VStack style={{gap: '1px', flex: 1, minWidth: 0}}>
                      <Text style={{fontSize: '12px', fontWeight: '500', color: '#e2e8f0'}}>
                        USDZ (.usdz)
                      </Text>
                      <Text style={{fontSize: '11px', color: '#64748b'}}>
                        Apple AR &amp; Quick Look
                      </Text>
                    </VStack>
                    <Button
                      className="studio-text-action"
                      style={{color: '#7dd3fc', fontWeight: '600'}}
                      onClick={() => Aether.host('studio.exportModel', {format: 'usdz'})}>
                      Export
                    </Button>
                  </HStack>

                  {extraExportsList.map((ex) => (
                    <HStack
                      key={ex.id}
                      className="studio-list-row"
                      style={{
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '6px 6px',
                        gap: '8px',
                        width: '100%',
                        boxSizing: 'border-box',
                      }}>
                      <VStack style={{gap: '1px', flex: 1, minWidth: 0}}>
                        <Text
                          style={{
                            fontSize: '12px',
                            fontWeight: '500',
                            color: '#e2e8f0',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}>
                          {ex.label}
                        </Text>
                        <Text className="studio-tabular" style={{fontSize: '11px', color: '#64748b'}}>
                          {ex.filename + (ex.sizeLabel ? ' · ' + ex.sizeLabel : '')}
                        </Text>
                      </VStack>
                      <Button
                        className="studio-text-action"
                        style={{color: '#7dd3fc', fontWeight: '600'}}
                        onClick={() =>
                          Aether.host('studio.openUrl', {url: ex.url, download: true, filename: ex.filename})
                        }>
                        Download
                      </Button>
                    </HStack>
                  ))}

                  {canShareLink && (
                    <VStack style={{gap: '4px', width: '100%', paddingTop: '4px'}}>
                      <Box style={{height: '1px', width: '100%', backgroundColor: 'rgba(255, 255, 255, 0.07)'}} />
                      <HStack
                        className="studio-list-row"
                        style={{
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '6px 6px',
                          gap: '8px',
                          width: '100%',
                          boxSizing: 'border-box',
                        }}>
                        <VStack style={{gap: '1px', flex: 1, minWidth: 0}}>
                          <Text style={{fontSize: '12px', fontWeight: '500', color: '#e2e8f0'}}>
                            Share link
                          </Text>
                          <Text style={{fontSize: '11px', color: '#64748b'}}>
                            Copy self-contained scene URL
                          </Text>
                        </VStack>
                        <Button
                          className="studio-text-action"
                          style={{color: '#7dd3fc', fontWeight: '600'}}
                          onClick={() => Aether.host('studio.shareLink')}>
                          Copy
                        </Button>
                      </HStack>
                    </VStack>
                  )}
                </VStack>
              </VStack>
            )}

            {/* Reference Files (PDFs & images for AI edits) */}
            <VStack className="studio-card" style={{gap: '6px', width: '100%'}}>
              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                  REFERENCE FILES
                </Text>
                <Button
                  className="studio-text-action"
                  style={{color: '#7dd3fc'}}
                  onClick={() => Aether.host('studio.pickFiles', {mode: 'reference'})}>
                  + Add Files
                </Button>
              </HStack>
              {refFiles.length === 0 ? (
                <Text style={{fontSize: '12px', color: '#64748b'}}>
                  Drop PDFs or images anywhere to attach.
                </Text>
              ) : (
                <VStack style={{gap: '2px', width: '100%'}}>
                  {refFiles.map((f) => (
                    <HStack
                      key={f.path}
                      className="studio-list-row"
                      style={{
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '5px 6px',
                        gap: '8px',
                        width: '100%',
                        boxSizing: 'border-box',
                      }}>
                      <Text
                        style={{
                          fontSize: '12px',
                          color: '#e2e8f0',
                          flex: 1,
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}>
                        {f.name}
                      </Text>
                      <Text className="studio-tabular" style={{fontSize: '11px', color: '#64748b'}}>
                        {f.sizeLabel}
                      </Text>
                      <Button
                        className="studio-text-action"
                        onClick={() => Aether.host('studio.openUrl', {url: f.url})}>
                        Open
                      </Button>
                    </HStack>
                  ))}
                </VStack>
              )}
            </VStack>

            {/* Optional Generic Checks Badge (shown only when bridge returns checks) */}
            {hasChecks && (
              <VStack className="studio-card" style={{gap: '6px', width: '100%'}}>
                <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                  <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                    CHECKS
                  </Text>
                  <Button
                    className="studio-text-action"
                    style={{
                      color: checksOk ? '#86efac' : '#fca5a5',
                      fontWeight: '600',
                    }}
                    onClick={() => setChecksExpanded((prev) => !prev)}>
                    {checksSummary + (checksExpanded ? ' ▴' : ' ▾')}
                  </Button>
                </HStack>
                {checksExpanded && (
                  <VStack style={{gap: '2px', width: '100%'}}>
                    {checksItems.map((it) => (
                      <VStack
                        key={it.name}
                        className="studio-list-row"
                        style={{
                          padding: '5px 6px',
                          gap: '2px',
                          width: '100%',
                          boxSizing: 'border-box',
                        }}>
                        <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                          <Text style={{fontSize: '12px', color: '#e2e8f0'}}>
                            {it.name}
                          </Text>
                          <Text style={{fontSize: '11px', fontWeight: '600', color: it.status === 'PASS' ? '#86efac' : '#fca5a5'}}>
                            {it.status}
                          </Text>
                        </HStack>
                        {it.detail && (
                          <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                            {it.detail}
                          </Text>
                        )}
                      </VStack>
                    ))}
                  </VStack>
                )}
              </VStack>
            )}

            {/* Close Project action (separated at bottom to avoid misclicks) */}
            {hasModel && (
              <Box style={{paddingTop: '4px', width: '100%'}}>
                <Button
                  id="studio_close_project_btn"
                  className="studio-btn-danger-subtle"
                  onClick={() => Aether.host('studio.closeProject')}>
                  Close project
                </Button>
              </Box>
            )}
          </VStack>
        </ScrollView>
      )}
    </VStack>
  );

  return (
    <Box
      style={{
        position: 'relative',
        width: '100%',
        minHeight: '100vh',
        backgroundColor: '#0d1016',
        color: '#f1f5f9',
      }}>
      {/* Full-bleed 3D Viewport */}
      <ThreeLive
        id="studio_viewport"
        aria-label="Interactive 3D scene viewport"
        className="studio-viewport"
        style={{width: '100%', height: '100%'}}
        sceneSrc={modelUrl}
        code={inlineCode}
        kits="all"
        renderer="webgpu"
        cameraControls={true}
        ar={arAvailable}
        autoplay={false}
        autoRotate={autoRotate}
        exposure={viewExposureAttr}
        exposureMin={viewExposureMin}
        exposureMax={viewExposureMax}
        exposureSpeed={viewExposureSpeed}
        toneMapping={viewToneMapping}
        bloom={viewBloom}
        ambientOcclusion={viewAmbientOcclusion}
        ambientOcclusionIntensity={viewAmbientOcclusionIntensity}
        ambientOcclusionRadius={viewAmbientOcclusionRadius}
        ambientOcclusionQuality={viewAmbientOcclusionQuality}
        explode={explode}
        sectionPlane={sectionPlane}
        sectionCap={sectionCap}
        spatialMeasure={spatialMeasure}
        measureClearRevision={measureClearRevision}
        xrMode={xrMode}
        xrSimulator={xrSimulator}
        xrDepth={xrDepth}
        xrHands={xrHands}
        sharedRoom={sharedRoom}
        sharedRoomVoice={sharedRoomVoice}
        cameraOrbit={pinnedCameraOrbit}
        cameraTarget={pinnedCameraTarget}
        fieldOfView={fieldOfView}
        maxFieldOfView={maxFieldOfView}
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
        solarDate={hasSolar ? solarDate : ''}
        solarTz={solarTz}
        editPayload={editPayload}
        editRevision={editRevision}
        photoCaptureOptions={photoCaptureOptions}
        photoCaptureRevision={photoCaptureRevision}
        onSceneLoaded={(e) =>
          Aether.host('studio.onSceneLoaded', {
            hasWalkable: e.hasWalkable,
            hasBookmarks: e.hasBookmarks,
            bookmarkNamesJson: e.bookmarkNamesJson,
            hasSolar: e.hasSolar,
            solarMetaJson: e.solarMetaJson,
            layerNamesJson: e.layerNamesJson,
            meshCount: e.meshCount,
            triCount: e.triCount,
            cameraTarget: e.cameraTarget,
          })
        }
        onError={(e) =>
          Aether.host('studio.onSceneError', {
            message: e.message,
            stage: e.stage,
          })
        }
        onMeshClick={(e) =>
          Aether.host('studio.onMeshClick', {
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
          Aether.host('studio.onCameraChange', {
            orbit: e.orbit,
            phi: e.phi,
            target: e.target,
            pitchDeg: e.pitchDeg,
          })
        }
        onNavigationChange={(e) => setNavigation(e.mode)}
        onBookmarkChange={(e) =>
          Aether.host('studio.onBookmarkChange', {
            name: e.name,
            lensShift: e.lensShift,
          })
        }
        onEditResult={(e) =>
          Aether.host('studio.onEditResult', {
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
          Aether.host('studio.onPhotoCaptured', {
            revision: e.revision,
            filePath: e.filePath,
            width: e.width,
            height: e.height,
            fovDeg: e.fovDeg,
            visibleNamesJson: e.visibleNamesJson,
            walkPoseJson: e.walkPoseJson,
            error: e.error,
          })
        }
        onMeasureStart={() => Aether.host('studio.onMeasureStart', {})}
        onMeasureComplete={(e) =>
          Aether.host('studio.onMeasureComplete', {
            distanceMeters: e.distanceMeters,
            formatted: e.formatted,
          })
        }
      />

      {/* Boot / loading curtain hiding initial zero-state layout shift & shader hydration flicker */}
      {(!appReady || isLoadingModel) && (
        <Box id="studio_loading_curtain" className="studio-loading-curtain">
          {isLoadingModel && (
            <Box className="studio-pill" style={{padding: '10px 18px'}}>
              <Text style={{fontSize: '13px', fontWeight: '500', color: '#e2e8f0'}}>
                {loadingLabel}
              </Text>
            </Box>
          )}
        </Box>
      )}

      {/* Live Viewfinder 4-edge dark matte (leaves central 4:3 or 3:4 frame interactive) */}
      {photoMode && !photoOpen && (
        <Box id="studio_viewfinder_matte" className="studio-viewfinder-matte">
          {vfPadY !== '0px' && (
            <Box
              className="studio-viewfinder-bar"
              style={{top: '0px', left: '0px', width: '100%', height: vfPadY}}
            />
          )}
          {vfPadY !== '0px' && (
            <Box
              className="studio-viewfinder-bar"
              style={{bottom: '0px', left: '0px', width: '100%', height: vfPadY}}
            />
          )}
          {vfPadX !== '0px' && (
            <Box
              className="studio-viewfinder-bar"
              style={{top: vfPadY, left: '0px', width: vfPadX, height: vfFrameH}}
            />
          )}
          {vfPadX !== '0px' && (
            <Box
              className="studio-viewfinder-bar"
              style={{top: vfPadY, right: '0px', width: vfPadX, height: vfFrameH}}
            />
          )}
          <Box
            id="studio_viewfinder_frame"
            className="studio-viewfinder-frame"
            style={{top: vfPadY, left: vfPadX, width: vfFrameW, height: vfFrameH}}
          />
        </Box>
      )}

      {/* Floating HUD Overlay */}
      <Box className="studio-overlay-layer">
        {/* Top-Left: Three-Live Home Logo Pill + Layers Chip & Popover (hidden in Photo viewfinder) */}
        {appReady && !photoMode && (
          <HStack
            id="studio_top_left_hud"
            style={{
              position: 'fixed',
              top: '14px',
              left: '14px',
              gap: '8px',
              alignItems: 'flex-start',
              pointerEvents: 'none',
            }}>
            <Button
              id="studio_brand_link"
              className="studio-pill studio-interactive studio-btn studio-brand-btn"
              aria-label="Three-Live homepage (opens in new tab)"
              style={{
                width: '34px',
                height: '34px',
                padding: '0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
              onClick={() => Aether.host('studio.openUrl', {url: 'https://google.github.io/three-live/'})}>
              <svg width={20} height={20} viewBox="0 0 64 64" fill="none">
                <path
                  d="M32 10L52 21V43L32 54L12 43V21L32 10Z"
                  stroke="#38bdf8"
                  strokeWidth="3.5"
                  strokeLinejoin="round"
                />
                <path
                  d="M32 10V32M32 32L52 21M32 32L12 21M32 32V54"
                  stroke="#e2e8f0"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity="0.88"
                />
                <circle cx="32" cy="32" r="4" fill="#38bdf8" />
              </svg>
            </Button>
            {showLayers && (
              <VStack
                id="studio_layers_hud"
                className="studio-interactive"
                style={{
                  gap: '8px',
                  alignItems: 'flex-start',
                  maxWidth: '280px',
                }}>
            {soloLayer ? (
              <HStack
                className="studio-pill"
                style={{
                  borderColor: 'rgba(56, 189, 248, 0.45)',
                  backgroundColor: 'rgba(16, 26, 40, 0.86)',
                  padding: '3px 4px 3px 6px',
                  gap: '2px',
                  alignItems: 'center',
                  maxWidth: '264px',
                }}>
                <Button
                  className="studio-btn"
                  aria-label="Toggle layers popover"
                  style={{
                    backgroundColor: 'transparent',
                    border: 'none',
                    color: '#7dd3fc',
                    padding: '4px 6px',
                    fontSize: '13px',
                    fontWeight: '600',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    minWidth: 0,
                    flex: 1,
                  }}
                  onClick={() => {
                  setSunOpen(false);
                  setFrameOpen(false);
                  setLayersOpen((prev) => !prev);
                }}>
                  <Text style={{fontSize: '10px', color: '#38bdf8'}}>●</Text>
                  <Text
                    style={{
                      fontSize: '13px',
                      fontWeight: '600',
                      color: '#7dd3fc',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      maxWidth: '170px',
                    }}>
                    {'Solo: ' + soloLayer}
                  </Text>
                </Button>
                <Button
                  className="studio-btn"
                  aria-label="Exit solo layer"
                  style={{
                    backgroundColor: 'rgba(56, 189, 248, 0.16)',
                    border: 'none',
                    borderRadius: '999px',
                    color: '#bae6fd',
                    padding: '3px 7px',
                    fontSize: '13px',
                    fontWeight: '600',
                  }}
                  onClick={() => Aether.host('studio.soloLayer', {name: ''})}>
                  ×
                </Button>
              </HStack>
            ) : (
              <Button
                className="studio-pill studio-btn"
                aria-label="Toggle layers popover"
                style={{
                  color: hiddenLayerCount > 0 ? '#e0f2fe' : '#f1f5f9',
                  borderColor: hiddenLayerCount > 0 ? 'rgba(56, 189, 248, 0.4)' : undefined,
                  padding: '7px 14px',
                  fontSize: '13px',
                  fontWeight: '500',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
                onClick={() => {
                  setSunOpen(false);
                  setFrameOpen(false);
                  setLayersOpen((prev) => !prev);
                }}>
                <Text
                  style={{
                    fontSize: '13px',
                    fontWeight: '500',
                    color: hiddenLayerCount > 0 ? '#e0f2fe' : '#f1f5f9',
                  }}>
                  {hiddenLayerCount > 0 ? '● Layers' : 'Layers'}
                </Text>
                <Text
                  style={{
                    fontSize: '11px',
                    fontWeight: '600',
                    color: hiddenLayerCount > 0 ? '#7dd3fc' : '#94a3b8',
                  }}>
                  {layersCountLabel}
                </Text>
              </Button>
            )}
            {layersOpen && (
              <VStack
                className="studio-glass"
                style={{
                  borderRadius: '14px',
                  padding: '10px',
                  gap: '8px',
                  width: '264px',
                  maxWidth: '78vw',
                  maxHeight: '58vh',
                  boxSizing: 'border-box',
                }}>
                <HStack
                  style={{
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    width: '100%',
                    padding: '0 2px',
                  }}>
                  <HStack style={{gap: '6px', alignItems: 'center'}}>
                    <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8', letterSpacing: '0.04em'}}>
                      LAYERS
                    </Text>
                    <Text style={{fontSize: '11px', color: '#64748b'}}>
                      {layersCountLabel}
                    </Text>
                  </HStack>
                  <HStack style={{gap: '2px', alignItems: 'center'}}>
                    <Button
                      className="studio-text-action"
                      disabled={allLayersVisible}
                      style={{color: allLayersVisible ? '#475569' : '#94a3b8'}}
                      onClick={() => Aether.host('studio.showAllLayers')}>
                      Show all
                    </Button>
                    <Text style={{fontSize: '11px', color: '#475569'}}>·</Text>
                    <Button
                      className="studio-text-action"
                      disabled={allLayersHidden}
                      style={{color: allLayersHidden ? '#475569' : '#94a3b8'}}
                      onClick={() => Aether.host('studio.hideAllLayers')}>
                      Hide all
                    </Button>
                  </HStack>
                </HStack>
                {showLayerFilter && (
                  <HStack style={{gap: '4px', alignItems: 'center', width: '100%'}}>
                    <Box style={{flex: 1, minWidth: 0}}>
                      <Input
                        className="studio-input"
                        aria-label="Filter layers"
                        placeholder="Filter layers..."
                        value={layerFilter}
                        onChange={(e) => Aether.host('studio.setLayerFilter', {query: e.target.value})}
                        style={{padding: '5px 8px', fontSize: '12px', borderRadius: '8px'}}
                      />
                    </Box>
                    {layerFilter && (
                      <Button
                        className="studio-text-action"
                        aria-label="Clear layer filter"
                        style={{padding: '4px 6px', fontSize: '13px'}}
                        onClick={() => Aether.host('studio.setLayerFilter', {query: ''})}>
                        ×
                      </Button>
                    )}
                  </HStack>
                )}
                <ScrollView
                  className="studio-scroll"
                  style={{
                    width: '100%',
                    maxHeight: '42vh',
                    boxSizing: 'border-box',
                  }}>
                  <VStack style={{gap: '2px', width: '100%'}}>
                    {layerRows.map((row) => (
                      <HStack
                        key={row.name}
                        className="studio-list-row"
                        style={{
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '2px 4px 2px 2px',
                          width: '100%',
                          minHeight: '30px',
                          boxSizing: 'border-box',
                          backgroundColor: row.solo ? 'rgba(56, 189, 248, 0.12)' : 'transparent',
                        }}>
                        <Button
                          className="studio-btn"
                          aria-label={(row.hidden ? 'Show ' : 'Hide ') + row.name}
                          style={{
                            backgroundColor: 'transparent',
                            border: 'none',
                            flex: 1,
                            minWidth: 0,
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '4px 6px',
                            textAlign: 'left',
                          }}
                          onClick={() => Aether.host('studio.toggleLayer', {name: row.name})}>
                          <Text
                            style={{
                              fontSize: '11px',
                              color: row.hidden ? '#475569' : '#38bdf8',
                            }}>
                            {row.hidden ? '○' : '●'}
                          </Text>
                          <Text
                            style={{
                              fontSize: '12px',
                              fontWeight: row.solo ? '600' : '500',
                              color: row.hidden ? '#64748b' : '#e2e8f0',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              flex: 1,
                              minWidth: 0,
                              textAlign: 'left',
                            }}>
                            {row.name}
                          </Text>
                        </Button>
                        <Button
                          className="studio-btn studio-layer-solo"
                          aria-label={(row.solo ? 'Exit solo ' : 'Solo ') + row.name}
                          style={
                            row.solo
                              ? {
                                  backgroundColor: 'rgba(56, 189, 248, 0.22)',
                                  color: '#7dd3fc',
                                  border: '1px solid rgba(56, 189, 248, 0.45)',
                                  fontWeight: '600',
                                }
                              : {
                                  backgroundColor: 'transparent',
                                  color: '#64748b',
                                  border: '1px solid transparent',
                                }
                          }
                          onClick={() => Aether.host('studio.soloLayer', {name: row.name})}>
                          Solo
                        </Button>
                      </HStack>
                    ))}
                    {layerRows.length === 0 && layerFilter && (
                      <Text
                        style={{
                          fontSize: '12px',
                          color: '#64748b',
                          padding: '10px 6px',
                          textAlign: 'center',
                        }}>
                        No matching layers
                      </Text>
                    )}
                  </VStack>
                </ScrollView>
              </VStack>
            )}
              </VStack>
            )}
          </HStack>
        )}

        {/* Top-Center: Interactive Project Title Pill (shortcut to Project tab; hidden in zero state or Photo viewfinder) */}
        {appReady && !photoMode && hasModel && (
          <Button
            id="studio_title_pill"
            aria-label="Open project details"
            className="studio-pill studio-interactive studio-title-pill studio-btn"
            style={{
              position: 'fixed',
              top: '14px',
              left: '50%',
              transform: 'translateX(-50%)',
              padding: '6px 14px',
              maxWidth: '52vw',
              display: 'flex',
              alignItems: 'center',
              gap: '7px',
              borderColor:
                drawerOpen && activeTab === 'project'
                  ? 'rgba(56, 189, 248, 0.5)'
                  : undefined,
              backgroundColor:
                drawerOpen && activeTab === 'project'
                  ? 'rgba(16, 28, 44, 0.88)'
                  : undefined,
            }}
            onClick={() => {
              if (drawerOpen && activeTab === 'project') {
                setDrawerOpen(false);
              } else {
                setDrawerOpen(true);
                selectDrawerTab('project');
              }
            }}>
            <Text
              style={{
                fontSize: '13px',
                fontWeight: '600',
                color: drawerOpen && activeTab === 'project' ? '#bae6fd' : '#f1f5f9',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                minWidth: 0,
                flex: 1,
              }}>
              {showTitleText}
            </Text>
            <Text
              style={{
                fontSize: '11px',
                color: drawerOpen && activeTab === 'project' ? '#7dd3fc' : '#94a3b8',
              }}>
              ▾
            </Text>
          </Button>
        )}

        {/* Empty State Welcome Card & 3x2 Gallery (Create tile + 5 featured demos) */}
        {appReady && !hasModel && (
          <VStack
            id="studio_zero_state"
            className="studio-glass studio-interactive studio-scroll studio-zero-state"
            style={{
              position: 'fixed',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              maxWidth: '94vw',
              maxHeight: '84vh',
              borderRadius: '20px',
              gap: '16px',
              alignItems: 'stretch',
              textAlign: 'left',
              boxSizing: 'border-box',
            }}>
            <HStack
              style={{
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                flexWrap: 'wrap',
                width: '100%',
              }}>
              <VStack style={{gap: '3px', flex: 1, minWidth: '180px'}}>
                <Text style={{fontSize: '21px', fontWeight: '600', color: '#f8fafc'}}>
                  Three-Live Studio
                </Text>
                <Text style={{fontSize: '13px', color: '#94a3b8'}}>
                  Drop a .glb, .js, PDF, or image anywhere — or start below.
                </Text>
              </VStack>
              <HStack style={{gap: '8px', flexWrap: 'wrap', alignItems: 'center'}}>
                {bridgeConnected && reopenBridgeTitle && (
                  <Button
                    id="studio_reopen_bridge_btn"
                    className="studio-btn"
                    style={{
                      ...CHIP_BTN_ACTIVE,
                      borderRadius: '999px',
                      padding: '7px 14px',
                      fontSize: '12px',
                    }}
                    onClick={() => Aether.host('studio.reopenBridgeProject')}>
                    {'Reopen ' + reopenBridgeTitle}
                  </Button>
                )}
                <Button
                  className="studio-btn"
                  style={{
                    ...CHIP_BTN_BASE,
                    borderRadius: '999px',
                    padding: '7px 14px',
                    fontSize: '12px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                  onClick={openBackendModal}>
                  <span style={{color: backendDotColor}}>●</span>
                  <span>{bridgeConnected ? backendStatusLabel : 'Connect AI →'}</span>
                </Button>
              </HStack>
            </HStack>

            <VStack
              style={{
                gap: '10px',
                width: '100%',
                paddingTop: '14px',
                borderTop: '1px solid rgba(255, 255, 255, 0.09)',
                alignItems: 'flex-start',
              }}>
              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#64748b', letterSpacing: '0.06em'}}>
                  START OR EXPLORE
                </Text>
                <Text className="studio-mobile-only" style={{fontSize: '11px', color: '#64748b'}}>
                  Swipe →
                </Text>
              </HStack>

              <HStack
                className="studio-scroll-x studio-demo-strip"
                style={{gap: '10px', width: '100%', alignItems: 'stretch'}}>
                <Button
                  id="studio_create_tile"
                  className="studio-create-tile"
                  aria-label="Create or open a 3D scene"
                  style={{width: '176px', minWidth: '176px', display: 'flex', flexDirection: 'column'}}
                  onClick={() =>
                    Aether.host('studio.openCreateDialog', {intent: 'create', tab: 'prompt'})
                  }>
                  <Box
                    style={{
                      width: '100%',
                      height: '112px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}>
                    <Box
                      style={{
                        width: '44px',
                        height: '44px',
                        borderRadius: '999px',
                        backgroundColor: 'rgba(56, 189, 248, 0.16)',
                        border: '1px solid rgba(56, 189, 248, 0.45)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}>
                      <Text style={{fontSize: '24px', fontWeight: '400', color: '#7dd3fc', lineHeight: '1'}}>
                        +
                      </Text>
                    </Box>
                  </Box>
                  <VStack style={{padding: '8px 10px 9px', gap: '2px', width: '100%', boxSizing: 'border-box', alignItems: 'center'}}>
                    <Text style={{fontSize: '12px', fontWeight: '600', color: '#e0f2fe'}}>
                      Create
                    </Text>
                    <Text style={{fontSize: '11px', color: '#94a3b8', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>
                      Prompt, file, JS, or image
                    </Text>
                  </VStack>
                </Button>

                {demoScenes.map((d) => (
                  <Button
                    key={d.id}
                    className="studio-demo-tile"
                    aria-label={'Open ' + d.name + ' demo'}
                    style={{width: '176px', minWidth: '176px', display: 'flex', flexDirection: 'column'}}
                    onClick={() => Aether.host('studio.loadDemo', {id: d.id})}>
                    <Box
                      style={{
                        width: '100%',
                        height: '112px',
                        backgroundColor: '#0d1016',
                        overflow: 'hidden',
                      }}>
                      {d.thumbUrl && (
                        <Image
                          src={d.thumbUrl}
                          alt={d.name}
                          objectFit="cover"
                          style={{width: '100%', height: '112px'}}
                        />
                      )}
                    </Box>
                    <VStack style={{padding: '8px 10px 9px', gap: '2px', width: '100%', boxSizing: 'border-box'}}>
                      <Text
                        style={{
                          fontSize: '12px',
                          fontWeight: '600',
                          color: '#f1f5f9',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}>
                        {d.name}
                      </Text>
                      <Text
                        style={{
                          fontSize: '11px',
                          color: '#94a3b8',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}>
                        {d.tag || d.description}
                      </Text>
                    </VStack>
                  </Button>
                ))}
              </HStack>
            </VStack>
          </VStack>
        )}

        {/* Live Viewfinder Top Bar: 4:3 | 3:4, Save/Update bookmark, Exit */}
        {photoMode && !photoOpen && (
          <HStack
            id="studio_viewfinder_top"
            className="studio-pill studio-interactive studio-scroll-x"
            style={{
              position: 'fixed',
              top: '14px',
              left: '50%',
              transform: 'translateX(-50%)',
              padding: '4px 6px',
              gap: '6px',
              alignItems: 'center',
              maxWidth: '94vw',
            }}>
            <HStack
              id="studio_photo_orientation_toggle"
              style={{
                gap: '2px',
                padding: '2px',
                borderRadius: '999px',
                backgroundColor: 'rgba(255, 255, 255, 0.06)',
                border: '1px solid rgba(255, 255, 255, 0.12)',
              }}>
              <Button
                id="studio_photo_orient_landscape"
                className="studio-btn"
                disabled={photoBusy || frameAutoBusy}
                aria-label="Landscape 4:3"
                style={effectivePhotoOrientation === 'landscape' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setPhotoOrientation', {orientation: 'landscape'})}>
                4:3
              </Button>
              <Button
                id="studio_photo_orient_portrait"
                className="studio-btn"
                disabled={photoBusy || frameAutoBusy}
                aria-label="Portrait 3:4"
                style={effectivePhotoOrientation === 'portrait' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setPhotoOrientation', {orientation: 'portrait'})}>
                3:4
              </Button>
            </HStack>
            <Box style={{width: '1px', height: '18px', backgroundColor: 'rgba(255, 255, 255, 0.14)', margin: '0 2px'}} />
            {frameSaveOpen ? (
              <HStack style={{gap: '4px', alignItems: 'center'}}>
                <input
                  id="studio_frame_save_input"
                  type="text"
                  className="studio-input"
                  aria-label="Bookmark name"
                  placeholder="View name"
                  value={frameSaveName}
                  onChange={(e) => setFrameSaveName(e.target.value)}
                  style={{width: '140px', padding: '4px 8px', fontSize: '12px'}}
                />
                <Button
                  id="studio_frame_save_confirm_btn"
                  className="studio-btn"
                  style={CHIP_BTN_ACTIVE}
                  onClick={() => Aether.host('studio.saveBookmarkView', {name: frameSaveName})}>
                  Save
                </Button>
                <Button
                  id="studio_frame_save_cancel_btn"
                  className="studio-btn"
                  style={CHIP_BTN_BASE}
                  onClick={() => {
                    setFrameSaveOpen(false);
                    setFrameSaveName('');
                  }}>
                  Cancel
                </Button>
              </HStack>
            ) : (
              <HStack style={{gap: '4px', alignItems: 'center'}}>
                {activeBookmark ? (
                  <Button
                    id="studio_frame_update_bm_btn"
                    className="studio-btn"
                    style={PILL_BTN_BASE}
                    onClick={() => Aether.host('studio.saveBookmarkView', {name: activeBookmark})}>
                    {'Update "' + activeBookmark + '"'}
                  </Button>
                ) : null}
                <Button
                  id="studio_frame_save_as_btn"
                  className="studio-btn"
                  style={PILL_BTN_BASE}
                  onClick={() => {
                    setFrameSaveName('');
                    setFrameSaveOpen(true);
                  }}>
                  {activeBookmark ? 'Save as…' : 'Save view'}
                </Button>
              </HStack>
            )}
            <Box style={{width: '1px', height: '18px', backgroundColor: 'rgba(255, 255, 255, 0.14)', margin: '0 2px'}} />
            <Button
              id="studio_viewfinder_exit_btn"
              className="studio-btn"
              aria-label="Exit photo mode"
              style={PILL_BTN_BASE}
              onClick={() => Aether.host('studio.exitPhotoMode')}>
              Exit
            </Button>
          </HStack>
        )}

        {/* Bookmark Strip (shown in Walk mode, Photo viewfinder, or when custom saved views exist) */}
        {!photoOpen && showBookmarkStrip && (
          <HStack
            className={
              !photoMode && drawerOpen && isWide
                ? 'studio-pill studio-interactive studio-scroll-x studio-dock-shifted'
                : 'studio-pill studio-interactive studio-scroll-x'
            }
            style={{
              position: 'fixed',
              bottom: '68px',
              left: '50%',
              transform: 'translateX(-50%)',
              padding: '4px 6px',
              gap: '4px',
              maxWidth: '92vw',
              alignItems: 'center',
            }}>
            {bookmarkNames.map((bm) => (
              <Button
                key={bm}
                className="studio-btn"
                style={activeBookmark === bm ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
                onClick={() => Aether.host('studio.selectBookmark', {name: bm})}>
                {bm}
              </Button>
            ))}
          </HStack>
        )}

        {/* Live Viewfinder Auto-frame Status Pill & Error Banner */}
        {photoMode && !photoOpen && frameAutoBusy && (
          <Box
            id="studio_frame_auto_status"
            className="studio-pill"
            style={{
              position: 'fixed',
              bottom: popoverBottom,
              left: '50%',
              transform: 'translateX(-50%)',
              padding: '6px 14px',
              maxWidth: '90vw',
            }}>
            <Text style={{fontSize: '12px', fontWeight: '600', color: '#7dd3fc'}}>
              {frameAutoStatus || 'Auto-framing…'}
            </Text>
          </Box>
        )}

        {photoMode && !photoOpen && frameAutoError && !frameAutoBusy && (
          <HStack
            id="studio_frame_auto_error"
            className="studio-interactive"
            style={{
              position: 'fixed',
              bottom: popoverBottom,
              left: '50%',
              transform: 'translateX(-50%)',
              gap: '8px',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              width: '440px',
              maxWidth: '92vw',
              backgroundColor: 'rgba(69, 10, 10, 0.88)',
              border: '1px solid rgba(248, 113, 113, 0.45)',
              borderRadius: '12px',
              padding: '8px 10px',
              boxSizing: 'border-box',
            }}>
            <Text style={{fontSize: '12px', color: '#fecaca', flex: 1, minWidth: '160px'}}>
              {frameAutoError}
            </Text>
            <HStack style={{gap: '6px', alignItems: 'center'}}>
              <Button
                id="studio_frame_error_settings_btn"
                type="button"
                className="studio-btn"
                style={CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.openAutoFrameAiSettings')}>
                AI Settings
              </Button>
              <Button
                id="studio_frame_error_dismiss_btn"
                type="button"
                className="studio-btn"
                aria-label="Dismiss auto-frame error"
                style={CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.dismissFrameError')}>
                ✕
              </Button>
            </HStack>
          </HStack>
        )}

        {/* Camera Adjust Popover (deterministic architectural framing tools inside Photo viewfinder) */}
        {photoMode && !photoOpen && hasModel && frameOpen && (
          <VStack
            id="studio_frame_popover"
            className="studio-glass studio-interactive"
            style={{
              position: 'fixed',
              bottom: popoverBottom,
              left: '50%',
              transform: 'translateX(-50%)',
              width: '376px',
              maxWidth: '94vw',
              borderRadius: '16px',
              padding: '14px',
              gap: '12px',
              boxSizing: 'border-box',
            }}>
            <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
              <VStack style={{gap: '2px'}}>
                <Text style={{fontSize: '13px', fontWeight: '600', color: '#f1f5f9'}}>
                  {'Adjust · ' + frameStatusLabel}
                </Text>
                <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                  Vertical walls, lens focal length & foreground framing
                </Text>
              </VStack>
              <Button
                id="studio_frame_close_btn"
                className="studio-btn"
                aria-label="Close frame controls"
                style={CHIP_BTN_BASE}
                onClick={() => setFrameOpen(false)}>
                ✕
              </Button>
            </HStack>

            <HStack style={{gap: '4px', flexWrap: 'wrap', alignItems: 'center', width: '100%'}}>
              <Button
                id="studio_frame_level_btn"
                className="studio-btn"
                style={frameIsLevel ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.levelCamera')}>
                Level 90°
              </Button>
              <Box style={{width: '1px', height: '16px', backgroundColor: 'rgba(255, 255, 255, 0.14)', margin: '0 2px'}} />
              <Button
                id="studio_frame_lens_18"
                className="studio-btn"
                style={frameLensMm === 18 ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setLensMm', {mm: 18})}>
                18mm
              </Button>
              <Button
                id="studio_frame_lens_24"
                className="studio-btn"
                style={frameLensMm === 24 ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setLensMm', {mm: 24})}>
                24mm
              </Button>
              <Button
                id="studio_frame_lens_35"
                className="studio-btn"
                style={frameLensMm === 35 ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setLensMm', {mm: 35})}>
                35mm
              </Button>
              <Button
                id="studio_frame_lens_50"
                className="studio-btn"
                style={frameLensMm === 50 ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setLensMm', {mm: 50})}>
                50mm
              </Button>
            </HStack>

            {isWalking && (
              <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', color: '#94a3b8'}}>Height</Text>
                <Button
                  id="studio_frame_height_interior"
                  className="studio-btn"
                  style={Math.abs(frameEyeHeight - 1.25) < 0.05 ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.setEyeHeight', {meters: 1.25})}>
                  Interior 1.25m
                </Button>
                <Button
                  id="studio_frame_height_eye"
                  className="studio-btn"
                  style={Math.abs(frameEyeHeight - 1.65) < 0.05 ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.setEyeHeight', {meters: 1.65})}>
                  Eye 1.65m
                </Button>
              </HStack>
            )}

            <HStack style={{gap: '6px', alignItems: 'center', justifyContent: 'space-between', width: '100%', flexWrap: 'wrap'}}>
              {frameHasSelection ? (
                <Text
                  style={{
                    fontSize: '11px',
                    color: '#cbd5e1',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    flex: 1,
                    minWidth: '80px',
                  }}>
                  {'Target: ' + frameTargetLabel}
                </Text>
              ) : (
                <Text style={{fontSize: '11px', color: '#64748b', flex: 1}}>
                  Click a wall or window to center or square up
                </Text>
              )}
              {frameHasSelection && (
                <HStack style={{gap: '4px', alignItems: 'center'}}>
                  <Button
                    id="studio_frame_center_btn"
                    className="studio-btn"
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.centerOnSelection')}>
                    Center
                  </Button>
                  <Button
                    id="studio_frame_square_btn"
                    className="studio-btn"
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.squareUpSelection')}>
                    Square up
                  </Button>
                </HStack>
              )}
            </HStack>

            <HStack style={{gap: '4px', flexWrap: 'wrap', alignItems: 'center', width: '100%'}}>
              <Button
                id="studio_frame_cutaway_btn"
                className="studio-btn"
                style={cutawayMode === 'auto' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.toggleCutaway')}>
                {cutawayMode === 'auto' ? 'Cutaway: On' : 'Cutaway: Off'}
              </Button>
              {frameHasSelection && (
                <Button
                  id="studio_frame_hide_sel_btn"
                  className="studio-btn"
                  style={CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.hideSelectedMeshes')}>
                  Hide selected
                </Button>
              )}
              {hiddenMeshCount > 0 && (
                <Button
                  id="studio_frame_restore_hidden_btn"
                  className="studio-btn"
                  style={CHIP_BTN_ACTIVE}
                  onClick={() => Aether.host('studio.restoreHiddenMeshes')}>
                  {'Restore hidden (' + hiddenMeshCount + ')'}
                </Button>
              )}
            </HStack>
          </VStack>
        )}

        {/* Optional Sun / Solar Lighting Popover (only when hasSolar && sunOpen) */}
        {!photoOpen && hasSolar && sunOpen && (
          <VStack
            className="studio-glass studio-interactive"
            style={{
              position: 'fixed',
              bottom: popoverBottom,
              left: '50%',
              transform: 'translateX(-50%)',
              width: '376px',
              maxWidth: '94vw',
              borderRadius: '16px',
              padding: '14px',
              gap: '12px',
              boxSizing: 'border-box',
            }}>
            <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
              <VStack style={{gap: '2px'}}>
                <Text style={{fontSize: '13px', fontWeight: '600', color: '#f1f5f9'}}>
                  {'Solar Lighting · ' + timeOfDayLabel}
                </Text>
                <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                  {'Sunrise ' + sunriseLabel + ' · Sunset ' + sunsetLabel}
                </Text>
              </VStack>
              <svg width={38} height={38} viewBox="0 0 38 38" aria-label="North compass">
                <circle cx="19" cy="19" r="16" stroke="rgba(255,255,255,0.22)" strokeWidth="1.5" fill="rgba(255,255,255,0.04)" />
                <line x1="19" y1="6" x2="19" y2="19" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" />
                <line x1="19" y1="19" x2="19" y2="30" stroke="#64748b" strokeWidth="1.5" strokeLinecap="round" />
                <circle cx="19" cy="19" r="2.2" fill="#f1f5f9" />
              </svg>
            </HStack>

            <VStack style={{gap: '4px', width: '100%'}}>
              <Slider
                min={0}
                max={24}
                step={0.25}
                value={timeOfDay}
                aria-label="Time of day"
                onChange={(e) => Aether.host('studio.setTimeOfDay', {hour: Number(e.target.value)})}
              />
              <HStack style={{justifyContent: 'space-between', width: '100%'}}>
                <Text style={{fontSize: '10px', color: '#64748b'}}>00:00</Text>
                <Text style={{fontSize: '10px', color: '#f59e0b'}}>{'↑ ' + sunriseLabel}</Text>
                <Text style={{fontSize: '10px', color: '#64748b'}}>12:00</Text>
                <Text style={{fontSize: '10px', color: '#fb923c'}}>{'↓ ' + sunsetLabel}</Text>
                <Text style={{fontSize: '10px', color: '#64748b'}}>24:00</Text>
              </HStack>
            </VStack>

            <HStack style={{gap: '4px', flexWrap: 'wrap', alignItems: 'center'}}>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: 5.5, mood: 'dawn'})}>Dawn</Button>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: sunriseHour, mood: 'sunrise'})}>Sunrise</Button>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: 12.5, mood: 'noon'})}>Noon</Button>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: sunsetHour, mood: 'sunset'})}>Sunset</Button>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: 20.5, mood: 'dusk'})}>Dusk</Button>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: 23.0, mood: 'night'})}>Night</Button>
            </HStack>

            <HStack style={{gap: '4px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', width: '100%'}}>
              <HStack style={{gap: '4px'}}>
                <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setSolarDate', {date: '2026-12-21'})}>Winter</Button>
                <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setSolarDate', {date: '2026-03-20'})}>Spring</Button>
                <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setSolarDate', {date: '2026-06-21'})}>Summer</Button>
                <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setSolarDate', {date: '2026-09-22'})}>Fall</Button>
              </HStack>
              <input
                type="date"
                className="studio-input"
                aria-label="Solar date"
                value={solarDate}
                onChange={(e) => Aether.host('studio.setSolarDate', {date: e.target.value})}
                style={{width: '132px', padding: '4px 6px', fontSize: '12px'}}
              />
            </HStack>
          </VStack>
        )}

        {/* Live Viewfinder Bottom Bar */}
        {photoMode && !photoOpen && (
          <HStack
            id="studio_viewfinder_bar"
            className="studio-pill studio-interactive studio-scroll-x"
            style={{
              position: 'fixed',
              bottom: '16px',
              left: '50%',
              transform: 'translateX(-50%)',
              padding: '4px 6px',
              gap: '4px',
              alignItems: 'center',
              maxWidth: '94vw',
            }}>
            <Button
              id="studio_frame_auto_btn"
              className="studio-btn"
              disabled={photoBusy || frameAutoBusy}
              style={frameAutoBusy ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
              onClick={() => Aether.host('studio.autoFrameShot')}>
              {frameAutoBusy ? 'Framing…' : 'Auto-frame ✦'}
            </Button>
            {frameAutoBusy && (
              <Button
                id="studio_frame_auto_cancel_btn"
                className="studio-btn"
                style={PILL_BTN_BASE}
                onClick={() => Aether.host('studio.cancelAutoFrame')}>
                Cancel
              </Button>
            )}
            {!frameAutoBusy && frameHasUndo && (
              <Button
                id="studio_frame_undo_btn"
                className="studio-btn"
                disabled={photoBusy}
                style={PILL_BTN_BASE}
                onClick={() => Aether.host('studio.undoFrame')}>
                Undo
              </Button>
            )}
            <Button
              id="studio_frame_btn"
              className="studio-btn"
              disabled={photoBusy || frameAutoBusy}
              style={frameOpen ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
              onClick={() => {
                setSunOpen(false);
                setFrameOpen((prev) => !prev);
              }}>
              Adjust ▾
            </Button>
            {hasSolar && (
              <Button
                className="studio-btn"
                disabled={photoBusy || frameAutoBusy}
                style={sunOpen ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
                onClick={() => {
                  setFrameOpen(false);
                  setSunOpen((prev) => !prev);
                }}>
                Sun ▾
              </Button>
            )}
            <Box style={{width: '1px', height: '18px', backgroundColor: 'rgba(255, 255, 255, 0.14)', margin: '0 2px'}} />
            <Button
              id="studio_vf_make_photoreal"
              className="studio-btn"
              disabled={photoBusy || photoRendering || frameAutoBusy}
              style={{
                backgroundColor: photoBusy || photoRendering ? 'rgba(56, 189, 248, 0.4)' : '#38bdf8',
                color: '#0b1120',
                border: 'none',
                borderRadius: '999px',
                padding: '6px 14px',
                fontSize: '12px',
                fontWeight: '600',
                whiteSpace: 'nowrap',
              }}
              onClick={() => Aether.host('studio.shootPhoto', {action: 'photoreal'})}>
              {photoRendering && photoPendingSource !== 'cycles' ? 'Rendering...' : 'Make Photoreal ✦'}
            </Button>
            {canRenderCycles && (
              <Button
                id="studio_vf_render_cycles"
                className="studio-btn"
                disabled={photoBusy || photoRendering || frameAutoBusy}
                style={PILL_BTN_BASE}
                onClick={() => Aether.host('studio.shootPhoto', {action: 'cycles'})}>
                {photoRendering && photoPendingSource === 'cycles' ? 'Rendering...' : 'Render Cycles'}
              </Button>
            )}
            <Button
              className="studio-btn"
              disabled={photoBusy || frameAutoBusy}
              style={PILL_BTN_BASE}
              onClick={() => Aether.host('studio.shootPhoto', {action: 'share'})}>
              {photoCanNativeShare ? 'Share' : 'Copy'}
            </Button>
            <Button
              id="studio_vf_save_btn"
              className="studio-btn"
              disabled={photoBusy || frameAutoBusy}
              style={PILL_BTN_BASE}
              onClick={() => Aether.host('studio.shootPhoto', {action: 'save'})}>
              {photoBusy ? 'Saving…' : 'Save 3D'}
            </Button>
          </HStack>
        )}

        {/* Bottom-Center Dock (normal 3D mode; hidden in zero state) */}
        {appReady && !photoMode && hasModel && (
        <HStack
          id="studio_dock"
          className={
            drawerOpen && isWide
              ? 'studio-pill studio-interactive studio-scroll-x studio-dock-shifted'
              : 'studio-pill studio-interactive studio-scroll-x'
          }
          style={{
            position: 'fixed',
            bottom: '16px',
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '4px 6px',
            gap: '4px',
            alignItems: 'center',
            maxWidth: '94vw',
          }}>
          {showWalk ? (
            <HStack
              style={{
                backgroundColor: 'rgba(0, 0, 0, 0.34)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: '999px',
                padding: '2px',
                gap: '2px',
                alignItems: 'center',
              }}>
              <Button
                className="studio-btn"
                style={!isWalking ? DOCK_SEG_ACTIVE : DOCK_SEG_BASE}
                onClick={() => Aether.host('studio.setNavigation', {mode: 'orbit'})}>
                Orbit
              </Button>
              <Button
                className="studio-btn"
                style={isWalking ? DOCK_SEG_ACTIVE : DOCK_SEG_BASE}
                onClick={() => {
                  Aether.host('studio.setNavigation', {mode: 'walkthrough'});
                  if (!activeBookmark && bookmarkNames.length > 0) {
                    Aether.host('studio.selectBookmark', {name: bookmarkNames[0]});
                  }
                }}>
                Walk
              </Button>
            </HStack>
          ) : (
            <Button
              className="studio-btn"
              style={PILL_BTN_ACTIVE}
              onClick={() => Aether.host('studio.setNavigation', {mode: 'orbit'})}>
              Orbit
            </Button>
          )}
          {isWalking && (
            <HStack style={{gap: '6px', alignItems: 'center', padding: '0 6px'}}>
              <Text className="studio-tabular" style={{fontSize: '11px', color: '#94a3b8'}}>
                {'FOV ' + walkFov + '°'}
              </Text>
              <Box style={{width: '76px'}}>
                <Slider
                  min={20}
                  max={110}
                  step={1}
                  value={walkFov}
                  aria-label="Walk field of view"
                  onChange={(e) => setWalkFov(Number(e.target.value))}
                />
              </Box>
            </HStack>
          )}
          <Box style={{width: '1px', height: '18px', backgroundColor: 'rgba(255, 255, 255, 0.12)', margin: '0 2px'}} />
          {hasSolar && (
            <Button
              className="studio-btn"
              style={sunOpen ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
              onClick={() => {
                setFrameOpen(false);
                setLayersOpen(false);
                setSunOpen((prev) => !prev);
              }}>
              Sun ▾
            </Button>
          )}
          <Button
            id="studio_photo_btn"
            className="studio-btn"
            style={photoMode || photoOpen ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
            onClick={() => Aether.host('studio.enterPhotoMode')}>
            Photo
          </Button>
          <Button
            className="studio-btn"
            style={PILL_BTN_BASE}
            onClick={() => Aether.host('studio.resetCamera')}>
            Reset
          </Button>
          <Box style={{width: '1px', height: '18px', backgroundColor: 'rgba(255, 255, 255, 0.12)', margin: '0 2px'}} />
          <Button
            className="studio-btn"
            style={drawerOpen && activeTab === 'inspect' ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
            onClick={() => {
              if (drawerOpen && activeTab === 'inspect') {
                setDrawerOpen(false);
              } else {
                setDrawerOpen(true);
                selectDrawerTab('inspect');
              }
            }}>
            Inspect
          </Button>
          <Button
            className="studio-btn"
            style={drawerOpen && activeTab === 'edit' ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
            onClick={() => {
              if (drawerOpen && activeTab === 'edit') {
                setDrawerOpen(false);
                setHistoryOpen(false);
                Aether.host('studio.clearSelection');
              } else {
                setDrawerOpen(true);
                selectDrawerTab('edit');
              }
            }}>
            Edit ✦
          </Button>
        </HStack>
        )}
      </Box>

      {/* Collapsible Edit Surface: Right drawer on desktop/tablet, bottom sheet on phone (hidden in Photo viewfinder) */}
      {appReady && !photoMode && drawerOpen && isWide && (
        <Box id="studio_drawer" className="studio-drawer studio-glass">
          {renderDrawer(false)}
        </Box>
      )}
      {appReady && !photoMode && drawerOpen && !isWide && (
        <Box
          id="studio_sheet"
          className="studio-sheet studio-glass"
          style={{
            height: sheetDetent === 'peek' ? '156px' : sheetDetent === 'full' ? '82vh' : '50vh',
          }}>
          {renderDrawer(true)}
        </Box>
      )}

      {/* Drag-and-drop highlight ring */}
      {isDraggingFile && (
        <Box className="studio-drop-ring">
          <Box className="studio-pill" style={{padding: '12px 22px'}}>
            <Text style={{fontSize: '15px', fontWeight: '600', color: '#bae6fd'}}>
              Drop .glb, .js, PDF, or image files
            </Text>
          </Box>
        </Box>
      )}

      {/* Photo Compare / Result Overlay (shown during/after Photoreal render or direct capture) */}
      {photoOpen && (
        <Box id="studio_photo_overlay" className="studio-photo-overlay">
          <Box
            className="studio-photo-scrim"
            onClick={() =>
              photoMode ? Aether.host('studio.reframePhoto') : Aether.host('studio.exitPhotoMode')
            }
          />
          <VStack className="studio-photo-panel studio-scroll">
            {/* Minimal Header: Reframe button, 3D Capture badge or 3D | Split | Photoreal, dimensions, close */}
            <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '8px'}}>
              <HStack style={{gap: '8px', alignItems: 'center', flexWrap: 'wrap'}}>
                {photoMode && (
                  <Button
                    id="studio_photo_reframe_btn"
                    className="studio-btn"
                    disabled={photoBusy}
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.reframePhoto')}>
                    ← Reframe
                  </Button>
                )}
                <Text style={{fontSize: '15px', fontWeight: '600', color: '#f8fafc'}}>
                  Photo
                </Text>
                {!photoHasReal && (
                  <Box
                    style={{
                      padding: '2px 8px',
                      borderRadius: '999px',
                      backgroundColor: 'rgba(255, 255, 255, 0.08)',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                    }}>
                    <Text style={{fontSize: '11px', fontWeight: '600', color: '#cbd5e1'}}>
                      3D Capture
                    </Text>
                  </Box>
                )}
                {photoHasReal && (
                  <HStack
                    style={{
                      gap: '2px',
                      padding: '2px',
                      borderRadius: '999px',
                      backgroundColor: 'rgba(255, 255, 255, 0.06)',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                    }}>
                    <Button
                      className="studio-btn"
                      style={photoViewMode === '3d' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => setPhotoViewMode('3d')}>
                      3D
                    </Button>
                    <Button
                      className="studio-btn"
                      style={photoViewMode === 'split' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => setPhotoViewMode('split')}>
                      Split
                    </Button>
                    <Button
                      className="studio-btn"
                      style={photoViewMode === 'photoreal' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => setPhotoViewMode('photoreal')}>
                      {photoRenderSource === 'cycles' ? 'Cycles' : 'Photoreal'}
                    </Button>
                  </HStack>
                )}
                {photoDimsLabel && (
                  <Text
                    className="studio-photo-desktop-meta"
                    style={{fontSize: '11px', color: '#94a3b8'}}>
                    {photoDimsLabel}
                  </Text>
                )}
              </HStack>
              <Button
                className="studio-btn"
                aria-label="Close photo preview"
                style={CHIP_BTN_BASE}
                onClick={closePhotoPreview}>
                ×
              </Button>
            </HStack>

            {/* Preview / Comparison Stage (exact captured screen aspect ratio) */}
            <Box className="studio-photo-stage">
              {photoBusy ? (
                <Box
                  style={{
                    width: photoStageW,
                    maxWidth: '100%',
                    height: photoStageH,
                    maxHeight: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}>
                  <Text style={{fontSize: '13px', color: '#94a3b8'}}>
                    Capturing photo...
                  </Text>
                </Box>
              ) : photoHasReal && photoViewMode === 'split' ? (
                <Box
                  className="studio-photo-split"
                  style={{
                    position: 'relative',
                    width: photoStageW,
                    maxWidth: '100%',
                    height: photoStageH,
                    maxHeight: '100%',
                    borderRadius: '8px',
                    overflow: 'hidden',
                  }}>
                  <Image
                    src={photoRealDataUrl}
                    alt="AI photoreal render"
                    style={{
                      position: 'absolute',
                      top: '0',
                      left: '0',
                      width: photoStageW,
                      height: photoStageH,
                      objectFit: 'cover',
                    }}
                  />
                  <Box
                    style={{
                      position: 'absolute',
                      top: '0',
                      left: '0',
                      width: photoSplitPct + '%',
                      height: photoStageH,
                      overflow: 'hidden',
                    }}>
                    <Image
                      src={photo3dDataUrl}
                      alt="3D viewport capture"
                      style={{
                        position: 'absolute',
                        top: '0',
                        left: '0',
                        width: photoStageW,
                        height: photoStageH,
                        objectFit: 'cover',
                      }}
                    />
                  </Box>
                  <Box
                    style={{
                      position: 'absolute',
                      top: '0',
                      bottom: '0',
                      left: photoSplitPct + '%',
                      width: '2px',
                      backgroundColor: 'rgba(255, 255, 255, 0.92)',
                      boxShadow: '0 0 8px rgba(0, 0, 0, 0.65)',
                      zIndex: 3,
                    }}
                  />
                  <Box
                    className="studio-split-handle"
                    style={{
                      position: 'absolute',
                      top: '50%',
                      left: photoSplitPct + '%',
                      transform: 'translate(-50%, -50%)',
                      width: '30px',
                      height: '30px',
                      borderRadius: '999px',
                      backgroundColor: 'rgba(15, 23, 42, 0.88)',
                      border: '1.5px solid rgba(255, 255, 255, 0.92)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      zIndex: 4,
                    }}>
                    <Text style={{fontSize: '11px', fontWeight: '700', color: '#f8fafc'}}>
                      ◂▸
                    </Text>
                  </Box>
                  <Box
                    style={{
                      position: 'absolute',
                      top: '8px',
                      left: '8px',
                      padding: '2px 7px',
                      borderRadius: '6px',
                      backgroundColor: 'rgba(15, 23, 42, 0.72)',
                      zIndex: 4,
                    }}>
                    <Text style={{fontSize: '11px', fontWeight: '600', color: '#e2e8f0'}}>3D</Text>
                  </Box>
                  <Box
                    style={{
                      position: 'absolute',
                      top: '8px',
                      right: '8px',
                      padding: '2px 7px',
                      borderRadius: '6px',
                      backgroundColor: 'rgba(15, 23, 42, 0.72)',
                      zIndex: 4,
                    }}>
                    <Text style={{fontSize: '11px', fontWeight: '600', color: '#7dd3fc'}}>
                      {photoRenderSource === 'cycles'
                        ? bridgeCyclesLabel || 'Blender Cycles'
                        : photoBackendLabel
                          ? 'Photoreal · ' + photoBackendLabel
                          : 'Photoreal'}
                    </Text>
                  </Box>
                  <Box
                    className="studio-split-slider-wrap"
                    style={{
                      position: 'absolute',
                      top: '0',
                      left: '0',
                      right: '0',
                      bottom: '0',
                      zIndex: 5,
                      display: 'flex',
                      alignItems: 'center',
                    }}>
                    <Slider
                      className="studio-split-slider"
                      min={0}
                      max={100}
                      step={1}
                      value={photoSplitPct}
                      aria-label="Before and after split comparison"
                      onChange={(e) => setPhotoSplitPct(Number(e.target.value))}
                    />
                  </Box>
                </Box>
              ) : photoHasReal && photoViewMode === 'photoreal' ? (
                <Image
                  src={photoRealDataUrl}
                  alt="AI photoreal render"
                  style={{
                    width: photoStageW,
                    maxWidth: '100%',
                    height: photoStageH,
                    maxHeight: '100%',
                    borderRadius: '8px',
                    objectFit: 'contain',
                  }}
                />
              ) : photo3dDataUrl ? (
                <Image
                  src={photo3dDataUrl}
                  alt="3D viewport photo"
                  style={{
                    width: photoStageW,
                    maxWidth: '100%',
                    height: photoStageH,
                    maxHeight: '100%',
                    borderRadius: '8px',
                    objectFit: 'contain',
                  }}
                />
              ) : (
                <Box
                  style={{
                    width: photoStageW,
                    maxWidth: '100%',
                    height: photoStageH,
                    maxHeight: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}>
                  <Text style={{fontSize: '13px', color: '#94a3b8'}}>
                    No photo captured yet
                  </Text>
                </Box>
              )}

              {photoRendering && (
                <Box
                  className="studio-pill"
                  style={{
                    position: 'absolute',
                    bottom: '14px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    padding: '6px 14px',
                    zIndex: 6,
                  }}>
                  <Text style={{fontSize: '12px', fontWeight: '600', color: '#7dd3fc'}}>
                    {photoPendingSource === 'cycles' ? 'Rendering with Cycles...' : 'Rendering photoreal...'}
                  </Text>
                </Box>
              )}
            </Box>

            {/* Actionable inline Photoreal error banner */}
            {photoError && (
              <HStack
                id="studio_photo_error_banner"
                style={{
                  gap: '8px',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  width: '100%',
                  backgroundColor: 'rgba(239, 68, 68, 0.14)',
                  border: '1px solid rgba(239, 68, 68, 0.38)',
                  borderRadius: '10px',
                  padding: '8px 10px',
                  boxSizing: 'border-box',
                }}>
                <Text style={{fontSize: '12px', color: '#fecaca', flex: 1, minWidth: '180px'}}>
                  {photoError}
                </Text>
                <HStack style={{gap: '6px', alignItems: 'center'}}>
                  <Button
                    id="studio_photo_error_retry_btn"
                    type="button"
                    className="studio-btn"
                    disabled={photoRendering || photoBusy || !photo3dDataUrl}
                    style={{
                      backgroundColor: 'rgba(239, 68, 68, 0.28)',
                      color: '#fee2e2',
                      border: '1px solid rgba(248, 113, 113, 0.5)',
                      borderRadius: '8px',
                      padding: '4px 10px',
                      fontSize: '12px',
                      fontWeight: '600',
                      whiteSpace: 'nowrap',
                    }}
                    onClick={() => {
                      if (photoErrorSource === 'cycles') {
                        Aether.host('studio.renderCycles');
                      } else {
                        Aether.host('studio.photorealRender', {
                          tweak: photoTweak,
                          prompt: photoScenePrompt,
                        });
                      }
                    }}>
                    Retry
                  </Button>
                  {photoErrorSource !== 'cycles' && (
                    <Button
                      id="studio_photo_error_settings_btn"
                      type="button"
                      className="studio-btn"
                      style={CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.openPhotoAiSettings')}>
                      AI Settings
                    </Button>
                  )}
                  <Button
                    id="studio_photo_error_dismiss_btn"
                    type="button"
                    className="studio-btn"
                    aria-label="Dismiss photoreal error"
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.dismissPhotoError')}>
                    ✕
                  </Button>
                </HStack>
              </HStack>
            )}

            {/* Post-render Refinement Row (shown ONLY after an AI Photoreal render exists) */}
            {photoHasReal && photoRenderSource !== 'cycles' && (
              <form
                style={{width: '100%'}}
                onSubmit={(e) => {
                  e.preventDefault();
                  Aether.host('studio.photorealRender', {
                    tweak: photoTweak,
                    prompt: photoScenePrompt,
                  });
                }}>
                <HStack style={{gap: '8px', alignItems: 'center', width: '100%'}}>
                  <Box style={{flex: 1, minWidth: 0}}>
                    <Input
                      id="studio_photo_tweak_input"
                      className="studio-input"
                      aria-label="Photoreal tweaks"
                      placeholder="Optional tweaks (e.g. warmer dusk, light rain)..."
                      value={photoTweak}
                      onChange={(e) => setPhotoTweak(e.target.value)}
                      onSubmit={() =>
                        Aether.host('studio.photorealRender', {
                          tweak: photoTweak,
                          prompt: photoScenePrompt,
                        })
                      }
                    />
                  </Box>
                  <Button
                    type="button"
                    className="studio-btn"
                    disabled={photoRendering || photoBusy || frameAutoBusy || !photo3dDataUrl}
                    style={{
                      backgroundColor: photoRendering ? 'rgba(56, 189, 248, 0.4)' : '#38bdf8',
                      color: '#0b1120',
                      border: 'none',
                      borderRadius: '10px',
                      padding: '8px 14px',
                      fontSize: '13px',
                      fontWeight: '600',
                      whiteSpace: 'nowrap',
                    }}
                    onClick={() =>
                      Aether.host('studio.photorealRender', {
                        tweak: photoTweak,
                        prompt: photoScenePrompt,
                      })
                    }>
                    {photoRendering ? 'Rendering...' : 'Re-render ✦'}
                  </Button>
                </HStack>
              </form>
            )}

            {/* Bottom Action Bar: 1-click Make Photoreal (pre-render) + Share & Save */}
            <HStack
              style={{
                justifyContent: 'space-between',
                alignItems: 'center',
                width: '100%',
                paddingTop: '6px',
                borderTop: '1px solid rgba(255, 255, 255, 0.1)',
                gap: '8px',
                flexWrap: 'wrap',
              }}>
              <HStack style={{gap: '8px', alignItems: 'center', flexWrap: 'wrap'}}>
                {(!photoHasReal || photoRenderSource === 'cycles') && (
                  <Button
                    id="studio_photo_make_photoreal"
                    className="studio-btn"
                    disabled={photoRendering || photoBusy || !photo3dDataUrl}
                    style={{
                      backgroundColor: photoRendering && photoPendingSource !== 'cycles' ? 'rgba(56, 189, 248, 0.4)' : '#38bdf8',
                      color: '#0b1120',
                      border: 'none',
                      borderRadius: '10px',
                      padding: '7px 14px',
                      fontSize: '13px',
                      fontWeight: '600',
                      whiteSpace: 'nowrap',
                    }}
                    onClick={() => {
                      if (photoCanPhotoreal) {
                        Aether.host('studio.photorealRender', {
                          tweak: '',
                          prompt: photoScenePrompt,
                        });
                      } else {
                        Aether.host('studio.openPhotoAiSettings');
                      }
                    }}>
                    {photoRendering && photoPendingSource !== 'cycles' ? 'Rendering...' : 'Make Photoreal ✦'}
                  </Button>
                )}
                {photoHasReal && (
                  <Text
                    className="studio-photo-desktop-meta"
                    style={{fontSize: '11px', color: '#94a3b8'}}>
                    {photoActiveVariant === 'photoreal'
                      ? photoRenderSource === 'cycles'
                        ? bridgeCyclesLabel || 'Blender Cycles'
                        : photoBackendLabel
                          ? 'AI Photoreal · ' + photoBackendLabel
                          : 'AI Photoreal'
                      : '3D Capture'}
                  </Text>
                )}
                {canRenderCycles && (
                  <Button
                    id="studio_photo_render_cycles"
                    className="studio-btn"
                    disabled={photoRendering || photoBusy || !photo3dDataUrl}
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.renderCycles')}>
                    {photoRendering && photoPendingSource === 'cycles' ? 'Rendering...' : 'Render Cycles'}
                  </Button>
                )}
              </HStack>
              <HStack style={{gap: '8px', alignItems: 'center'}}>
                <Button
                  className="studio-btn"
                  disabled={photoBusy || frameAutoBusy || !photo3dDataUrl}
                  style={CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.sharePhoto', {variant: photoActiveVariant})}>
                  {photoCanNativeShare ? 'Share' : 'Copy'}
                </Button>
                <Button
                  id="studio_photo_save_btn"
                  className="studio-btn"
                  disabled={photoBusy || frameAutoBusy || !photo3dDataUrl}
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.14)',
                    color: '#f8fafc',
                    border: '1px solid rgba(255, 255, 255, 0.22)',
                    borderRadius: '10px',
                    padding: '7px 14px',
                    fontSize: '13px',
                    fontWeight: '600',
                    whiteSpace: 'nowrap',
                  }}
                  onClick={() => Aether.host('studio.savePhoto', {variant: photoActiveVariant})}>
                  {photoSaveLabel}
                </Button>
              </HStack>
            </HStack>
          </VStack>
        </Box>
      )}

      {/* Toast feedback (rendered at root above Photo Preview overlay across Web, Android, and iOS) */}
      {toastMessage && (
        <Box
          id="studio_toast"
          className="studio-pill studio-interactive"
          style={{
            position: 'fixed',
            top: '58px',
            left: '50%',
            transform: 'translateX(-50%)',
            maxWidth: '90vw',
            padding: '6px 14px',
            zIndex: 60,
          }}>
          <Text style={{fontSize: '12px', color: '#e2e8f0'}}>
            {toastMessage}
          </Text>
        </Box>
      )}

      {/* Create / Replace Scene Modal (4 modes: Prompt, Open, Paste JS, From Images / PDF) */}
      {createModalOpen && (
        <Box id="studio_create_overlay" className="studio-modal-overlay">
          <Box
            className="studio-modal-scrim"
            onClick={() => Aether.host('studio.closeCreateDialog')}
          />
          <VStack id="studio_create_modal" className="studio-glass studio-modal-panel">
            <HStack
              style={{
                justifyContent: 'space-between',
                alignItems: 'center',
                width: '100%',
                padding: '15px 18px 12px',
                borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                boxSizing: 'border-box',
                flexShrink: 0,
              }}>
              <Text style={{fontSize: '16px', fontWeight: '600', color: '#f8fafc'}}>
                {createModalIntent === 'replace' ? 'Replace scene' : 'Create scene'}
              </Text>
              <Button
                id="studio_create_close_btn"
                className="studio-btn"
                aria-label="Close create dialog"
                style={CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.closeCreateDialog')}>
                ×
              </Button>
            </HStack>

            <VStack
              className="studio-scroll"
              style={{
                flex: 1,
                minHeight: 0,
                width: '100%',
                padding: '14px 18px 16px',
                gap: '14px',
                boxSizing: 'border-box',
              }}>
              <HStack className="studio-seg-track" style={{gap: '2px', width: '100%'}}>
                <Button
                  id="studio_create_tab_prompt"
                  className="studio-btn"
                  disabled={createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy}
                  style={createTab === 'prompt' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                  onClick={() => {
                    if (createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy) return;
                    setCreateTab('prompt');
                    setCreateError('');
                  }}>
                  Prompt ✦
                </Button>
                <Button
                  id="studio_create_tab_open"
                  className="studio-btn"
                  disabled={createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy}
                  style={createTab === 'open' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                  onClick={() => {
                    if (createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy) return;
                    setCreateTab('open');
                    setCreateError('');
                  }}>
                  Open
                </Button>
                <Button
                  id="studio_create_tab_paste"
                  className="studio-btn"
                  disabled={createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy}
                  style={createTab === 'paste' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                  onClick={() => {
                    if (createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy) return;
                    setCreateTab('paste');
                    setCreateError('');
                  }}>
                  Paste JS
                </Button>
                <Button
                  id="studio_create_tab_media"
                  className="studio-btn"
                  disabled={createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy}
                  style={createTab === 'media' ? SEG_ITEM_ACTIVE : SEG_ITEM_BASE}
                  onClick={() => {
                    if (createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy) return;
                    setCreateTab('media');
                    setCreateError('');
                  }}>
                  Images / PDF
                </Button>
              </HStack>

              {/* Mode 0: Prompt (Text-to-3D) */}
              {createTab === 'prompt' && (
                <VStack style={{gap: '12px', width: '100%'}}>
                  <VStack style={{gap: '5px', width: '100%'}}>
                    <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>
                      Workflow
                    </Text>
                    <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center'}}>
                      <Button
                        id="studio_create_prompt_workflow_general"
                        className="studio-btn"
                        disabled={createPromptBusy}
                        style={createPromptWorkflow !== 'architecture' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                        onClick={() => Aether.host('studio.setCreatePromptWorkflow', {workflow: 'general'})}>
                        General
                      </Button>
                      <Button
                        id="studio_create_prompt_workflow_arch"
                        className="studio-btn"
                        disabled={createPromptBusy}
                        style={createPromptWorkflow === 'architecture' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                        onClick={() => Aether.host('studio.setCreatePromptWorkflow', {workflow: 'architecture'})}>
                        Architecture
                      </Button>
                    </HStack>
                    {createPromptWorkflow === 'architecture' && (
                      <Text style={{fontSize: '11px', color: '#94a3b8', lineHeight: '1.35'}}>
                        Applies the three-live-architecture guide (meters, closed dimension chains, door &amp; pocket orientation, shadow-free glazing, solar defaults, bookmarks).
                      </Text>
                    )}
                  </VStack>

                  <VStack style={{gap: '6px', width: '100%'}}>
                    <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>
                      Describe a 3D scene
                    </Text>
                    <textarea
                      id="studio_create_prompt_input"
                      className="studio-input studio-textarea"
                      rows={5}
                      wrap="soft"
                      placeholder={
                        createPromptWorkflow === 'architecture'
                          ? 'e.g. A single-story 8m × 5m modern cedar ADU with a shed roof, sliding glass terrace door, and warm oak floors'
                          : 'e.g. A mid-century walnut coffee table with a matte ceramic mug and an open book on a woven rug'
                      }
                      value={createPromptText}
                      onChange={(e) => {
                        setCreatePromptText(e.target.value);
                        setCreateError('');
                      }}
                      style={{
                        width: '100%',
                        minHeight: '110px',
                        backgroundColor: 'rgba(0, 0, 0, 0.36)',
                        color: '#f1f5f9',
                        fontSize: '13px',
                        lineHeight: '1.45',
                        padding: '10px 12px',
                        boxSizing: 'border-box',
                      }}
                    />
                    <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center', width: '100%'}}>
                      <Text style={{fontSize: '11px', color: '#64748b'}}>Try:</Text>
                      <Button
                        id="studio_create_prompt_chip_table"
                        className="studio-btn"
                        disabled={createPromptBusy}
                        style={CHIP_BTN_BASE}
                        onClick={() => {
                          setCreatePromptText('A mid-century walnut coffee table with tapered legs, a matte ceramic espresso cup, and an open hardcover art book on a woven rug.');
                          setCreateError('');
                          Aether.host('studio.setCreatePromptWorkflow', {workflow: 'general'});
                        }}>
                        Coffee table
                      </Button>
                      <Button
                        id="studio_create_prompt_chip_lantern"
                        className="studio-btn"
                        disabled={createPromptBusy}
                        style={CHIP_BTN_BASE}
                        onClick={() => {
                          setCreatePromptText('A carved granite Japanese stone lantern on moss and stepping stones in front of a low bamboo fence, with a warm glowing paper core.');
                          setCreateError('');
                          Aether.host('studio.setCreatePromptWorkflow', {workflow: 'general'});
                        }}>
                        Garden lantern
                      </Button>
                      <Button
                        id="studio_create_prompt_chip_adu"
                        className="studio-btn"
                        disabled={createPromptBusy}
                        style={CHIP_BTN_BASE}
                        onClick={() => {
                          setCreatePromptText('A single-story 8m x 5m modern backyard ADU with vertical cedar siding, shed roof, sliding glass terrace door, kitchen counter, and warm oak floors.');
                          setCreateError('');
                          Aether.host('studio.setCreatePromptWorkflow', {workflow: 'architecture'});
                        }}>
                        Modern ADU
                      </Button>
                    </HStack>
                  </VStack>

                  {createPromptHint && (
                    <HStack
                      style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(255, 255, 255, 0.11)',
                        borderRadius: '10px',
                        padding: '9px 11px',
                        gap: '10px',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        width: '100%',
                        boxSizing: 'border-box',
                      }}>
                      <Text style={{fontSize: '12px', color: '#cbd5e1', flex: 1, minWidth: '180px', lineHeight: '1.35'}}>
                        {createPromptHint}
                      </Text>
                      {createPromptMode !== 'bridge' && (
                        <Button
                          id="studio_create_prompt_connect_ai_btn"
                          className="studio-btn"
                          style={CHIP_BTN_ACTIVE}
                          onClick={() =>
                            Aether.host('studio.openCreateAiSettings', {
                              mode: createPromptMode === 'offline' ? '' : 'bridge',
                              context: 'create-prompt',
                            })
                          }>
                          {createPromptMode === 'offline' ? 'Connect AI…' : 'Connect Bridge →'}
                        </Button>
                      )}
                    </HStack>
                  )}

                  <HStack style={{justifyContent: 'space-between', alignItems: 'center', gap: '8px', width: '100%'}}>
                    <Text style={{fontSize: '11px', color: '#64748b'}}>
                      {createPromptMode === 'bridge'
                        ? 'Runs on connected Bridge agent (⌘↵ / Ctrl+↵)'
                        : 'Generates & refines on-device (⌘↵ / Ctrl+↵)'}
                    </Text>
                    <Button
                      id="studio_create_prompt_submit_btn"
                      className="studio-btn"
                      disabled={createPromptBusy || !createPromptCanSubmit || !createPromptText}
                      style={{
                        backgroundColor:
                          createPromptBusy || !createPromptCanSubmit || !createPromptText
                            ? 'rgba(56, 189, 248, 0.2)'
                            : '#38bdf8',
                        color:
                          createPromptBusy || !createPromptCanSubmit || !createPromptText
                            ? 'rgba(226, 232, 240, 0.55)'
                            : '#0b1120',
                        border: 'none',
                        borderRadius: '9px',
                        padding: '8px 16px',
                        fontSize: '12px',
                        fontWeight: '600',
                        whiteSpace: 'nowrap',
                      }}
                      onClick={() =>
                        Aether.host('studio.submitCreateFromPrompt', {prompt: createPromptText})
                      }>
                      {createPromptBusy ? 'Starting…' : createPromptBtnLabel}
                    </Button>
                  </HStack>
                </VStack>
              )}

              {/* Mode 1: Open (.glb, .gltf, .js, linked assets, or URL) */}
              {createTab === 'open' && (
                <VStack style={{gap: '12px', width: '100%'}}>
                  <Button
                    id="studio_create_pick_open_btn"
                    className="studio-dropzone"
                    onClick={() => Aether.host('studio.pickCreateFiles', {kind: 'open'})}>
                    <VStack style={{gap: '4px', alignItems: 'center', width: '100%'}}>
                      <Text style={{fontSize: '13px', fontWeight: '600', color: '#e0f2fe'}}>
                        Choose files…
                      </Text>
                      <Text style={{fontSize: '12px', color: '#94a3b8'}}>
                        .glb, .gltf, or .js — select multiple to include linked .bin, textures, or modules
                      </Text>
                    </VStack>
                  </Button>

                  {createQueuedFiles.length > 0 && (
                    <VStack className="studio-card" style={{gap: '8px', width: '100%'}}>
                      <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center', width: '100%'}}>
                        {createQueuedFiles.map((f) => (
                          <HStack
                            key={f.id}
                            style={{
                              backgroundColor: f.isEntry ? 'rgba(56, 189, 248, 0.16)' : 'rgba(255, 255, 255, 0.07)',
                              border: f.isEntry ? '1px solid rgba(56, 189, 248, 0.42)' : '1px solid rgba(255, 255, 255, 0.14)',
                              borderRadius: '999px',
                              padding: '3px 8px',
                              gap: '6px',
                              alignItems: 'center',
                            }}>
                            <Text style={{fontSize: '12px', color: f.isEntry ? '#bae6fd' : '#e2e8f0'}}>
                              {f.name + (f.isEntry ? ' · entry' : '')}
                            </Text>
                            <Button
                              className="studio-btn"
                              aria-label={'Remove ' + f.name}
                              style={{backgroundColor: 'transparent', border: 'none', color: '#94a3b8', padding: '0 2px', fontSize: '13px'}}
                              onClick={() => Aether.host('studio.removeCreateFile', {kind: 'open', id: f.id})}>
                              ×
                            </Button>
                          </HStack>
                        ))}
                      </HStack>
                      <HStack style={{justifyContent: 'flex-end', width: '100%'}}>
                        <Button
                          id="studio_create_submit_files_btn"
                          className="studio-btn"
                          style={{
                            backgroundColor: '#38bdf8',
                            color: '#0b1120',
                            border: 'none',
                            borderRadius: '8px',
                            padding: '7px 14px',
                            fontSize: '12px',
                            fontWeight: '600',
                          }}
                          onClick={() => Aether.host('studio.submitCreateFiles')}>
                          {createQueuedFiles.length === 1
                            ? 'Open (1 file)'
                            : 'Open (' + createQueuedFiles.length + ' files)'}
                        </Button>
                      </HStack>
                    </VStack>
                  )}

                  {createOpenNotice && (
                    <Box
                      style={{
                        backgroundColor: 'rgba(245, 158, 11, 0.12)',
                        border: '1px solid rgba(245, 158, 11, 0.34)',
                        borderRadius: '9px',
                        padding: '8px 10px',
                        width: '100%',
                        boxSizing: 'border-box',
                      }}>
                      <Text style={{fontSize: '12px', color: '#fde68a'}}>
                        {createOpenNotice}
                      </Text>
                    </Box>
                  )}

                  <HStack style={{gap: '10px', alignItems: 'center', width: '100%'}}>
                    <Box style={{height: '1px', flex: 1, backgroundColor: 'rgba(255, 255, 255, 0.09)'}} />
                    <Text style={{fontSize: '11px', fontWeight: '600', color: '#64748b'}}>OR</Text>
                    <Box style={{height: '1px', flex: 1, backgroundColor: 'rgba(255, 255, 255, 0.09)'}} />
                  </HStack>

                  <VStack style={{gap: '6px', width: '100%'}}>
                    <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>
                      Open from URL
                    </Text>
                    <HStack style={{gap: '6px', alignItems: 'center', width: '100%'}}>
                      <Box style={{flex: 1, minWidth: 0}}>
                        <Input
                          id="studio_create_url_input"
                          className="studio-input"
                          placeholder="https://…/model.glb or scene.js"
                          value={createUrl}
                          onChange={(e) => {
                            setCreateUrl(e.target.value);
                            setCreateError('');
                          }}
                          style={{padding: '8px 10px', fontSize: '12px'}}
                        />
                      </Box>
                      <Button
                        id="studio_create_url_btn"
                        className="studio-btn"
                        disabled={createUrlBusy || !createUrl}
                        style={{
                          backgroundColor: createUrlBusy || !createUrl ? 'rgba(56, 189, 248, 0.2)' : '#38bdf8',
                          color: createUrlBusy || !createUrl ? 'rgba(226, 232, 240, 0.55)' : '#0b1120',
                          border: 'none',
                          borderRadius: '9px',
                          padding: '8px 14px',
                          fontSize: '12px',
                          fontWeight: '600',
                          whiteSpace: 'nowrap',
                        }}
                        onClick={() => Aether.host('studio.openFromUrl', {url: createUrl})}>
                        {createUrlBusy ? 'Opening…' : 'Open'}
                      </Button>
                    </HStack>
                    <Text style={{fontSize: '11px', color: '#64748b'}}>
                      Remote URLs require CORS access. Scripts compile inside a sandbox.
                    </Text>
                  </VStack>
                </VStack>
              )}

              {/* Mode 2: Paste JS */}
              {createTab === 'paste' && (
                <VStack style={{gap: '10px', width: '100%'}}>
                  <HStack style={{justifyContent: 'space-between', alignItems: 'center', gap: '8px', width: '100%'}}>
                    <HStack style={{gap: '6px', alignItems: 'center', flex: 1, minWidth: 0}}>
                      <Text style={{fontSize: '12px', color: '#94a3b8', whiteSpace: 'nowrap'}}>
                        Filename
                      </Text>
                      <Box style={{width: '170px', maxWidth: '100%'}}>
                        <Input
                          id="studio_create_filename_input"
                          className="studio-input"
                          placeholder="scene.js"
                          value={createPasteFilename}
                          onChange={(e) => setCreatePasteFilename(e.target.value)}
                          style={{padding: '5px 8px', fontSize: '12px'}}
                        />
                      </Box>
                    </HStack>
                    <Button
                      id="studio_create_load_example_btn"
                      className="studio-text-action"
                      style={{color: '#7dd3fc', fontWeight: '600', fontSize: '12px'}}
                      onClick={() => Aether.host('studio.loadStarterScript')}>
                      Load example
                    </Button>
                  </HStack>

                  <textarea
                    id="studio_create_paste_input"
                    className="studio-input studio-code-textarea"
                    rows={12}
                    wrap="off"
                    placeholder="Paste a Three.js scene script…"
                    value={createPasteCode}
                    onChange={(e) => {
                      setCreatePasteCode(e.target.value);
                      setCreateError('');
                    }}
                    style={{
                      width: '100%',
                      minHeight: '240px',
                      backgroundColor: 'rgba(0, 0, 0, 0.36)',
                      color: '#e2e8f0',
                      fontSize: '12px',
                      lineHeight: '1.45',
                      padding: '10px',
                      boxSizing: 'border-box',
                    }}
                  />

                  <HStack style={{justifyContent: 'space-between', alignItems: 'center', gap: '8px', width: '100%'}}>
                    <Text style={{fontSize: '11px', color: '#64748b'}}>
                      Compiles live on-device (⌘↵ / Ctrl+↵)
                    </Text>
                    <Button
                      id="studio_create_compile_btn"
                      className="studio-btn"
                      disabled={createPasteBusy || !createPasteCode}
                      style={{
                        backgroundColor: createPasteBusy || !createPasteCode ? 'rgba(56, 189, 248, 0.2)' : '#38bdf8',
                        color: createPasteBusy || !createPasteCode ? 'rgba(226, 232, 240, 0.55)' : '#0b1120',
                        border: 'none',
                        borderRadius: '9px',
                        padding: '8px 16px',
                        fontSize: '12px',
                        fontWeight: '600',
                        whiteSpace: 'nowrap',
                      }}
                      onClick={() =>
                        Aether.host('studio.compilePastedScript', {
                          code: createPasteCode,
                          filename: createPasteFilename,
                        })
                      }>
                      {createPasteBusy ? 'Compiling…' : 'Compile & View'}
                    </Button>
                  </HStack>
                </VStack>
              )}

              {/* Mode 3: From Images / PDF (Advanced) */}
              {createTab === 'media' && (
                <VStack style={{gap: '12px', width: '100%'}}>
                  <HStack style={{gap: '8px', alignItems: 'flex-start', flexWrap: 'wrap'}}>
                    <Box className="studio-badge-amber" style={{marginTop: '2px'}}>
                      <Text style={{fontSize: '10px', fontWeight: '700', color: '#fde68a'}}>
                        ADVANCED
                      </Text>
                    </Box>
                    <Text style={{fontSize: '12px', color: '#94a3b8', flex: 1, minWidth: '180px', lineHeight: '1.35'}}>
                      Builds a 3D model from photos, sketches, or PDF plans. Direct API runs a multi-pass draft with visual refinement; a local Bridge adds MCP tools and full GLB audits.
                    </Text>
                  </HStack>

                  <VStack style={{gap: '5px', width: '100%'}}>
                    <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>
                      Workflow
                    </Text>
                    <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center'}}>
                      <Button
                        id="studio_create_workflow_general"
                        className="studio-btn"
                        disabled={createMediaBusy || createMediaSampleBusy}
                        style={createMediaWorkflow !== 'architecture' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                        onClick={() => Aether.host('studio.setCreateMediaWorkflow', {workflow: 'general'})}>
                        General
                      </Button>
                      <Button
                        id="studio_create_workflow_arch"
                        className="studio-btn"
                        disabled={createMediaBusy || createMediaSampleBusy}
                        style={createMediaWorkflow === 'architecture' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                        onClick={() => Aether.host('studio.setCreateMediaWorkflow', {workflow: 'architecture'})}>
                        Architecture
                      </Button>
                    </HStack>
                    {createMediaWorkflow === 'architecture' && (
                      <Text style={{fontSize: '11px', color: '#94a3b8', lineHeight: '1.35'}}>
                        Applies the three-live-architecture guide (meters, closed dimension chains, door &amp; pocket orientation, shadow-free glazing, solar defaults, bookmarks).
                      </Text>
                    )}
                  </VStack>

                  <Button
                    id="studio_create_pick_media_btn"
                    className="studio-dropzone"
                    disabled={createMediaBusy || createMediaSampleBusy}
                    onClick={() => Aether.host('studio.pickCreateFiles', {kind: 'media'})}>
                    <VStack style={{gap: '4px', alignItems: 'center', width: '100%'}}>
                      <Text style={{fontSize: '13px', fontWeight: '600', color: '#e0f2fe'}}>
                        Choose images or PDFs…
                      </Text>
                      <Text style={{fontSize: '12px', color: '#94a3b8'}}>
                        .png, .jpg, .webp, or .pdf — up to 8 files via Direct API (or unlimited on Bridge)
                      </Text>
                    </VStack>
                  </Button>

                  <HStack style={{gap: '8px', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', width: '100%'}}>
                    <Button
                      id="studio_create_sample_adu_btn"
                      className="studio-btn"
                      disabled={createMediaBusy || createMediaSampleBusy}
                      style={{...CHIP_BTN_BASE, whiteSpace: 'normal', maxWidth: '100%'}}
                      onClick={() => Aether.host('studio.loadSampleAduDrawings', {})}>
                      {createMediaSampleBusy ? 'Loading sample…' : 'Try sample ADU drawings (5 sheets)'}
                    </Button>
                    {createMediaFiles.length > 1 && (
                      <Button
                        id="studio_create_clear_media_btn"
                        className="studio-btn"
                        disabled={createMediaBusy || createMediaSampleBusy}
                        style={{backgroundColor: 'transparent', border: 'none', color: '#94a3b8', padding: '2px 4px', fontSize: '11px'}}
                        onClick={() => Aether.host('studio.removeCreateFile', {kind: 'media', all: 'true'})}>
                        Clear all ({createMediaFiles.length})
                      </Button>
                    )}
                  </HStack>

                  {createMediaFiles.length > 0 && (
                    <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center', width: '100%'}}>
                      {createMediaFiles.map((f) => (
                        <HStack
                          key={f.id}
                          style={{
                            backgroundColor: 'rgba(255, 255, 255, 0.07)',
                            border: '1px solid rgba(255, 255, 255, 0.14)',
                            borderRadius: '999px',
                            padding: '3px 8px',
                            gap: '6px',
                            alignItems: 'center',
                            maxWidth: '100%',
                            boxSizing: 'border-box',
                          }}>
                          <Text style={{fontSize: '12px', color: '#e2e8f0', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
                            {f.sizeLabel ? f.name + ' · ' + f.sizeLabel : f.name}
                          </Text>
                          <Button
                            className="studio-btn"
                            disabled={createMediaBusy || createMediaSampleBusy}
                            aria-label={'Remove ' + f.name}
                            style={{backgroundColor: 'transparent', border: 'none', color: '#94a3b8', padding: '0 2px', fontSize: '13px', flexShrink: 0}}
                            onClick={() => Aether.host('studio.removeCreateFile', {kind: 'media', id: f.id})}>
                            ×
                          </Button>
                        </HStack>
                      ))}
                    </HStack>
                  )}

                  <VStack style={{gap: '5px', width: '100%'}}>
                    <Text style={{fontSize: '12px', fontWeight: '500', color: '#cbd5e1'}}>
                      Instructions (optional)
                    </Text>
                    <Input
                      id="studio_create_media_prompt_input"
                      className="studio-input"
                      placeholder={
                        createMediaWorkflow === 'architecture'
                          ? 'e.g. Match sheet dimensions, cedar siding, warm oak floors'
                          : 'e.g. Modern chair, matte oak frame, 1:1 scale'
                      }
                      value={createMediaPrompt}
                      onChange={(e) => setCreateMediaPrompt(e.target.value)}
                      style={{padding: '8px 10px', fontSize: '12px'}}
                    />
                  </VStack>

                  {createMediaHint && (
                    <HStack
                      style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(255, 255, 255, 0.11)',
                        borderRadius: '10px',
                        padding: '9px 11px',
                        gap: '10px',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        width: '100%',
                        boxSizing: 'border-box',
                      }}>
                      <Text style={{fontSize: '12px', color: '#cbd5e1', flex: 1, minWidth: '180px', lineHeight: '1.35'}}>
                        {createMediaHint}
                      </Text>
                      {createMediaMode !== 'bridge' && (
                        <Button
                          id="studio_create_connect_ai_btn"
                          className="studio-btn"
                          style={CHIP_BTN_ACTIVE}
                          onClick={() =>
                            Aether.host('studio.openCreateAiSettings', {
                              mode: createMediaMode === 'offline' || createMediaMode === 'direct-pdf-unsupported' ? '' : 'bridge',
                            })
                          }>
                          {createMediaMode === 'offline'
                            ? 'Connect AI…'
                            : createMediaMode === 'direct-pdf-unsupported'
                              ? 'Switch Provider…'
                              : 'Connect Bridge →'}
                        </Button>
                      )}
                    </HStack>
                  )}

                  <HStack style={{justifyContent: 'flex-end', width: '100%'}}>
                    <Button
                      id="studio_create_media_submit_btn"
                      className="studio-btn"
                      disabled={createMediaBusy || createMediaSampleBusy || !createMediaCanSubmit}
                      style={{
                        backgroundColor: createMediaBusy || createMediaSampleBusy || !createMediaCanSubmit ? 'rgba(56, 189, 248, 0.2)' : '#38bdf8',
                        color: createMediaBusy || createMediaSampleBusy || !createMediaCanSubmit ? 'rgba(226, 232, 240, 0.55)' : '#0b1120',
                        border: 'none',
                        borderRadius: '9px',
                        padding: '8px 16px',
                        fontSize: '12px',
                        fontWeight: '600',
                        whiteSpace: 'nowrap',
                      }}
                      onClick={() =>
                        Aether.host('studio.submitCreateFromMedia', {prompt: createMediaPrompt})
                      }>
                      {createMediaBusy ? 'Starting…' : createMediaBtnLabel}
                    </Button>
                  </HStack>
                </VStack>
              )}

              {createError && (
                <Box
                  id="studio_create_error_banner"
                  style={{
                    backgroundColor: 'rgba(239, 68, 68, 0.14)',
                    border: '1px solid rgba(239, 68, 68, 0.38)',
                    borderRadius: '9px',
                    padding: '8px 10px',
                    width: '100%',
                    boxSizing: 'border-box',
                  }}>
                  <Text style={{fontSize: '12px', color: '#fecaca'}}>
                    {createError}
                  </Text>
                </Box>
              )}
            </VStack>
          </VStack>
        </Box>
      )}

      {/* Lightweight Scene Script Modal (inspect, copy, download, or paste-and-recompile) */}
      {scriptModalOpen && (
        <Box id="studio_script_overlay" className="studio-modal-overlay">
          <Box
            className="studio-modal-scrim"
            onClick={() => Aether.host('studio.closeScriptModal')}
          />
          <VStack id="studio_script_modal" className="studio-glass studio-script-panel">
            <HStack
              style={{
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
                width: '100%',
                padding: '13px 16px 11px',
                borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                boxSizing: 'border-box',
                flexShrink: 0,
              }}>
              <HStack style={{gap: '8px', alignItems: 'center', flex: 1, minWidth: 0}}>
                <Text
                  style={{
                    fontSize: '14px',
                    fontWeight: '600',
                    color: '#f8fafc',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    minWidth: 0,
                  }}>
                  {(scriptModalPath || entryFile || 'scene.js') + (scriptIsDirty ? ' ●' : '')}
                </Text>
                {compileMsLabel && !scriptIsDirty && (
                  <Box className="studio-badge-muted">
                    <Text className="studio-tabular" style={{fontSize: '10px', fontWeight: '600', color: '#86efac'}}>
                      {'✓ ' + compileMsLabel}
                    </Text>
                  </Box>
                )}
              </HStack>
              <HStack style={{gap: '6px', alignItems: 'center'}}>
                <Button
                  id="studio_script_copy_btn"
                  className="studio-btn"
                  disabled={scriptModalLoading}
                  style={CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.copyScript', {code: scriptModalCode})}>
                  Copy
                </Button>
                <Button
                  id="studio_script_download_btn"
                  className="studio-btn"
                  disabled={scriptModalLoading}
                  style={CHIP_BTN_BASE}
                  onClick={() =>
                    Aether.host('studio.downloadScript', {
                      code: scriptModalCode,
                      filename: scriptModalPath || entryFile || 'scene.js',
                    })
                  }>
                  Download
                </Button>
                <Button
                  id="studio_script_close_btn"
                  className="studio-btn"
                  aria-label="Close script view"
                  style={CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.closeScriptModal')}>
                  ×
                </Button>
              </HStack>
            </HStack>

            <VStack
              style={{
                flex: 1,
                minHeight: 0,
                width: '100%',
                padding: '12px 16px',
                gap: '10px',
                boxSizing: 'border-box',
              }}>
              {scriptModalDiskChanged && (
                <HStack
                  style={{
                    backgroundColor: 'rgba(245, 158, 11, 0.14)',
                    border: '1px solid rgba(245, 158, 11, 0.36)',
                    borderRadius: '9px',
                    padding: '7px 10px',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px',
                    width: '100%',
                    boxSizing: 'border-box',
                  }}>
                  <Text style={{fontSize: '12px', color: '#fde68a'}}>
                    File changed on disk.
                  </Text>
                  <HStack style={{gap: '6px'}}>
                    <Button
                      className="studio-btn"
                      style={CHIP_BTN_ACTIVE}
                      onClick={() => Aether.host('studio.reloadScriptFromDisk')}>
                      Reload
                    </Button>
                    <Button
                      className="studio-btn"
                      style={CHIP_BTN_BASE}
                      onClick={() => setScriptModalDiskChanged(false)}>
                      Keep mine
                    </Button>
                  </HStack>
                </HStack>
              )}

              {scriptModalLoading ? (
                <Box
                  style={{
                    flex: 1,
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}>
                  <Text style={{fontSize: '13px', color: '#94a3b8'}}>
                    Loading script…
                  </Text>
                </Box>
              ) : (
                <textarea
                  id="studio_script_modal_input"
                  className="studio-input studio-code-textarea"
                  wrap="off"
                  value={scriptModalCode}
                  onChange={(e) => {
                    setScriptModalCode(e.target.value);
                    setScriptModalError('');
                  }}
                  style={{
                    flex: 1,
                    minHeight: 0,
                    width: '100%',
                    backgroundColor: 'rgba(0, 0, 0, 0.38)',
                    color: '#e2e8f0',
                    fontSize: '12px',
                    lineHeight: '1.45',
                    padding: '10px 12px',
                    boxSizing: 'border-box',
                  }}
                />
              )}

              {scriptModalError && (
                <Box
                  id="studio_script_error_banner"
                  style={{
                    backgroundColor: 'rgba(239, 68, 68, 0.14)',
                    border: '1px solid rgba(239, 68, 68, 0.38)',
                    borderRadius: '9px',
                    padding: '8px 10px',
                    width: '100%',
                    boxSizing: 'border-box',
                  }}>
                  <Text style={{fontSize: '12px', color: '#fecaca'}}>
                    {scriptModalError}
                  </Text>
                </Box>
              )}

              <HStack style={{justifyContent: 'space-between', alignItems: 'center', gap: '8px', width: '100%', flexShrink: 0}}>
                <HStack style={{gap: '6px', alignItems: 'center'}}>
                  {scriptIsDirty && (
                    <Button
                      id="studio_script_revert_btn"
                      className="studio-btn"
                      style={CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.revertScript')}>
                      Revert
                    </Button>
                  )}
                  {canShareLink && !scriptIsDirty && (
                    <Button
                      className="studio-btn"
                      style={CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.shareLink')}>
                      Share link
                    </Button>
                  )}
                </HStack>
                <Button
                  id="studio_script_recompile_btn"
                  className="studio-btn"
                  disabled={scriptModalBusy || scriptModalLoading || (!scriptIsDirty && !scriptModalError)}
                  style={{
                    backgroundColor:
                      scriptModalBusy || scriptModalLoading || (!scriptIsDirty && !scriptModalError)
                        ? 'rgba(56, 189, 248, 0.2)'
                        : '#38bdf8',
                    color:
                      scriptModalBusy || scriptModalLoading || (!scriptIsDirty && !scriptModalError)
                        ? 'rgba(226, 232, 240, 0.55)'
                        : '#0b1120',
                    border: 'none',
                    borderRadius: '9px',
                    padding: '8px 16px',
                    fontSize: '12px',
                    fontWeight: '600',
                    whiteSpace: 'nowrap',
                  }}
                  onClick={() =>
                    Aether.host('studio.recompileScript', {
                      code: scriptModalCode,
                      path: scriptModalPath || entryFile || 'scene.js',
                    })
                  }>
                  {scriptModalBusy
                    ? 'Compiling…'
                    : scriptModalIsBridge
                      ? 'Save & Recompile'
                      : 'Recompile'}
                </Button>
              </HStack>
            </VStack>
          </VStack>
        </Box>
      )}

      {/* AI Backend Modal */}
      {backendModalOpen && (
        <Dialog open={backendModalOpen} onClose={closeBackendModal}>
          <VStack
            className="studio-glass"
            style={{
              width: '440px',
              maxWidth: '92vw',
              maxHeight: '88vh',
              borderRadius: '16px',
              color: '#f1f5f9',
              boxSizing: 'border-box',
              overflow: 'hidden',
            }}>
            <HStack
              style={{
                justifyContent: 'space-between',
                alignItems: 'center',
                width: '100%',
                padding: '16px 18px 12px',
                borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                boxSizing: 'border-box',
                flexShrink: 0,
              }}>
              <Text style={{fontSize: '16px', fontWeight: '600'}}>
                AI Backend
              </Text>
              <Button
                id="studio_backend_modal_x"
                className="studio-btn"
                aria-label="Close AI settings"
                style={CHIP_BTN_BASE}
                onClick={closeBackendModal}>
                ×
              </Button>
            </HStack>

            <VStack
              className="studio-scroll"
              style={{
                flex: 1,
                minHeight: 0,
                width: '100%',
                padding: '14px 18px',
                gap: '14px',
                boxSizing: 'border-box',
              }}>
            {backendModalNotice && (
              <Box
                id="studio_backend_modal_notice"
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  backgroundColor: 'rgba(245, 158, 11, 0.14)',
                  border: '1px solid rgba(245, 158, 11, 0.35)',
                  boxSizing: 'border-box',
                }}>
                <Text style={{fontSize: '12px', color: '#fde68a'}}>
                  {backendModalNotice}
                </Text>
              </Box>
            )}

            <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
              AI CONNECTION
            </Text>

            <HStack style={{gap: '6px', flexWrap: 'wrap'}}>
              <Button
                className="studio-btn"
                style={activeBackendTab === 'bridge' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setBackendMode', {mode: 'bridge'})}>
                Local / Remote Bridge
              </Button>
              <Button
                className="studio-btn"
                style={activeBackendTab === 'direct' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setBackendMode', {mode: 'direct'})}>
                Direct API
              </Button>
              <Button
                className="studio-btn"
                style={activeBackendTab === 'offline' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setBackendMode', {mode: 'offline'})}>
                Offline
              </Button>
            </HStack>

            {activeBackendTab === 'bridge' && (
              <VStack style={{gap: '10px', width: '100%'}}>
                <Text style={{fontSize: '12px', color: '#94a3b8'}}>
                  Connect to a local or remote Studio bridge (for example http://127.0.0.1:4310, or leave blank for same origin).
                </Text>
                <Input
                  className="studio-input"
                  placeholder="http://127.0.0.1:4310 (blank = same origin)"
                  value={bridgeUrl}
                  onChange={(e) => Aether.host('studio.setBridgeUrl', {url: e.target.value})}
                />
                <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                  <Text style={{fontSize: '12px', color: bridgeConnected ? '#86efac' : '#94a3b8'}}>
                    {bridgeConnected
                      ? 'Connected (' + (bridgeAgent || (bridgeLiveWatch ? 'Live Watch' : 'no runner')) + ')'
                      : 'Not connected'}
                  </Text>
                  <Button
                    className="studio-btn"
                    style={{
                      backgroundColor: '#38bdf8',
                      color: '#0b1120',
                      border: 'none',
                      borderRadius: '10px',
                      padding: '7px 14px',
                      fontSize: '13px',
                      fontWeight: '600',
                    }}
                    onClick={() => Aether.host('studio.connect', {url: bridgeUrl})}>
                    {bridgeConnected ? 'Reconnect' : 'Connect'}
                  </Button>
                </HStack>
                {bridgeConnected && (
                  <HStack id="studio_bridge_capabilities" style={{gap: '6px', flexWrap: 'wrap', width: '100%'}}>
                    <Box
                      style={{
                        padding: '2px 8px',
                        borderRadius: '999px',
                        backgroundColor: bridgeHasAgent ? 'rgba(34, 197, 94, 0.14)' : 'rgba(255, 255, 255, 0.05)',
                        border: bridgeHasAgent ? '1px solid rgba(34, 197, 94, 0.35)' : '1px solid rgba(255, 255, 255, 0.12)',
                      }}>
                      <Text style={{fontSize: '11px', fontWeight: '600', color: bridgeHasAgent ? '#86efac' : '#94a3b8'}}>
                        {bridgeHasAgent ? 'Edit ✓' : 'Edit —'}
                      </Text>
                    </Box>
                    <Box
                      style={{
                        padding: '2px 8px',
                        borderRadius: '999px',
                        backgroundColor: bridgeHasPhotoreal ? 'rgba(34, 197, 94, 0.14)' : 'rgba(255, 255, 255, 0.05)',
                        border: bridgeHasPhotoreal ? '1px solid rgba(34, 197, 94, 0.35)' : '1px solid rgba(255, 255, 255, 0.12)',
                      }}>
                      <Text style={{fontSize: '11px', fontWeight: '600', color: bridgeHasPhotoreal ? '#86efac' : '#94a3b8'}}>
                        {bridgeHasPhotoreal ? 'Photoreal ✓' : 'Photoreal —'}
                      </Text>
                    </Box>
                    <Box
                      style={{
                        padding: '2px 8px',
                        borderRadius: '999px',
                        backgroundColor: bridgeHasAutoFrame ? 'rgba(34, 197, 94, 0.14)' : 'rgba(255, 255, 255, 0.05)',
                        border: bridgeHasAutoFrame ? '1px solid rgba(34, 197, 94, 0.35)' : '1px solid rgba(255, 255, 255, 0.12)',
                      }}>
                      <Text style={{fontSize: '11px', fontWeight: '600', color: bridgeHasAutoFrame ? '#86efac' : '#94a3b8'}}>
                        {bridgeHasAutoFrame ? 'Auto-frame ✓' : 'Auto-frame —'}
                      </Text>
                    </Box>
                    <Box
                      style={{
                        padding: '2px 8px',
                        borderRadius: '999px',
                        backgroundColor: bridgeHasCycles ? 'rgba(34, 197, 94, 0.14)' : 'rgba(255, 255, 255, 0.05)',
                        border: bridgeHasCycles ? '1px solid rgba(34, 197, 94, 0.35)' : '1px solid rgba(255, 255, 255, 0.12)',
                      }}>
                      <Text style={{fontSize: '11px', fontWeight: '600', color: bridgeHasCycles ? '#86efac' : '#94a3b8'}}>
                        {bridgeHasCycles ? 'Cycles ✓' : 'Cycles —'}
                      </Text>
                    </Box>
                  </HStack>
                )}
                {bridgeError && (
                  <Text style={{fontSize: '12px', color: '#fca5a5'}}>
                    {bridgeError}
                  </Text>
                )}
                {bridgeConnected && (
                  <Button
                    id="studio_bridge_setup_toggle"
                    className="studio-btn"
                    style={{
                      backgroundColor: 'transparent',
                      border: 'none',
                      padding: '2px 0',
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                    onClick={() => setBridgeSetupOpen((prev) => !prev)}>
                    <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                      {bridgeSetupOpen ? 'Hide runner setup ▾' : 'Setup / change runner ▸'}
                    </Text>
                  </Button>
                )}
                {(!bridgeConnected || bridgeSetupOpen) && (
                <VStack style={{gap: '6px', width: '100%'}}>
                  <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                    CODING AGENT RUNNER
                  </Text>
                  <HStack style={{gap: '4px', flexWrap: 'wrap'}}>
                    <Button
                      className="studio-btn"
                      style={bridgeSetupRunner === 'antigravity' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.selectBridgeRunner', {runner: 'antigravity'})}>
                      Antigravity
                    </Button>
                    <Button
                      className="studio-btn"
                      style={bridgeSetupRunner === 'claude-code' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.selectBridgeRunner', {runner: 'claude-code'})}>
                      Claude Code
                    </Button>
                    <Button
                      className="studio-btn"
                      style={bridgeSetupRunner === 'codex' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.selectBridgeRunner', {runner: 'codex'})}>
                      Codex
                    </Button>
                    <Button
                      className="studio-btn"
                      style={bridgeSetupRunner === 'gemini-cli' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.selectBridgeRunner', {runner: 'gemini-cli'})}>
                      Gemini CLI
                    </Button>
                    <Button
                      className="studio-btn"
                      style={bridgeSetupRunner === 'watch' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.selectBridgeRunner', {runner: 'watch'})}>
                      Watch / MCP
                    </Button>
                    <Button
                      className="studio-btn"
                      style={bridgeSetupRunner === 'custom' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.selectBridgeRunner', {runner: 'custom'})}>
                      Custom
                    </Button>
                  </HStack>
                  <Box
                    className="studio-mono"
                    style={{
                      backgroundColor: 'rgba(0, 0, 0, 0.35)',
                      borderRadius: '8px',
                      padding: '8px',
                      width: '100%',
                      boxSizing: 'border-box',
                    }}>
                    <VStack style={{gap: '6px', width: '100%'}}>
                      <Text style={{fontSize: '11px', color: '#cbd5e1'}}>
                        {bridgeSetupCmd}
                      </Text>
                      <HStack style={{justifyContent: 'flex-end', width: '100%'}}>
                        <Button
                          className="studio-btn"
                          style={CHIP_BTN_BASE}
                          onClick={() => Aether.host('studio.copyBridgeCommand', {which: 'bridge'})}>
                          Copy command
                        </Button>
                      </HStack>
                    </VStack>
                  </Box>
                  {bridgeSetupRunner === 'watch' && (
                    <Box
                      className="studio-mono"
                      style={{
                        backgroundColor: 'rgba(0, 0, 0, 0.28)',
                        borderRadius: '8px',
                        padding: '8px',
                        width: '100%',
                        boxSizing: 'border-box',
                      }}>
                      <VStack style={{gap: '6px', width: '100%'}}>
                        <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                          MCP server for an open Antigravity, Claude Code, or Codex session:
                        </Text>
                        <Text style={{fontSize: '11px', color: '#cbd5e1'}}>
                          {bridgeMcpCmd}
                        </Text>
                        <HStack style={{justifyContent: 'flex-end', width: '100%'}}>
                          <Button
                            className="studio-btn"
                            style={CHIP_BTN_BASE}
                            onClick={() => Aether.host('studio.copyBridgeCommand', {which: 'mcp'})}>
                            Copy MCP command
                          </Button>
                        </HStack>
                      </VStack>
                    </Box>
                  )}
                  {bridgeOriginHint && (
                    <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                      {bridgeOriginHint}
                    </Text>
                  )}
                </VStack>
                )}
              </VStack>
            )}

            {activeBackendTab === 'direct' && (
              <VStack style={{gap: '8px', width: '100%'}}>
                <Text style={{fontSize: '12px', color: '#94a3b8'}}>
                  Credentials stay in browser storage on this device and are never sent to a bridge. Edit any opened .js or .glb directly via your LLM API.
                </Text>
                <HStack style={{gap: '4px', flexWrap: 'wrap'}}>
                  <Button
                    className="studio-btn"
                    style={directProvider === 'gemini' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.selectDirectProvider', {provider: 'gemini'})}>
                    Gemini
                  </Button>
                  <Button
                    className="studio-btn"
                    style={directProvider === 'openai' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.selectDirectProvider', {provider: 'openai'})}>
                    OpenAI
                  </Button>
                  <Button
                    className="studio-btn"
                    style={directProvider === 'anthropic' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.selectDirectProvider', {provider: 'anthropic'})}>
                    Anthropic
                  </Button>
                  <Button
                    className="studio-btn"
                    style={directProvider === 'openai-compatible' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.selectDirectProvider', {provider: 'openai-compatible'})}>
                    Custom
                  </Button>
                </HStack>
                <Input
                  className="studio-input"
                  placeholder={
                    directProvider === 'openai-compatible'
                      ? 'Endpoint URL (https://... or http://127.0.0.1:...)'
                      : 'Endpoint URL override (optional)'
                  }
                  value={directEndpoint}
                  onChange={(e) => setDirectEndpoint(e.target.value)}
                />
                <Input
                  className="studio-input"
                  placeholder="Model name"
                  value={directModel}
                  onChange={(e) => setDirectModel(e.target.value)}
                />
                {(directProvider === 'gemini' || directProvider === 'openai') && (
                  <Input
                    className="studio-input"
                    placeholder={
                      directProvider === 'gemini'
                        ? 'Image model (default: gemini-2.5-flash-image)'
                        : 'Image model (default: gpt-image-1)'
                    }
                    value={directImageModel}
                    onChange={(e) => setDirectImageModel(e.target.value)}
                  />
                )}
                <Input
                  className="studio-input"
                  type="password"
                  placeholder={
                    directProvider === 'openai-compatible'
                      ? 'API key (optional for local endpoints)'
                      : 'API key (stored locally)'
                  }
                  value={directApiKey}
                  onChange={(e) => setDirectApiKey(e.target.value)}
                />
                <HStack style={{justifyContent: 'flex-end', width: '100%'}}>
                  <Button
                    className="studio-btn"
                    style={{
                      backgroundColor: '#38bdf8',
                      color: '#0b1120',
                      border: 'none',
                      borderRadius: '10px',
                      padding: '7px 14px',
                      fontSize: '13px',
                      fontWeight: '600',
                    }}
                    onClick={() => Aether.host('studio.saveDirectSettings')}>
                    Save Locally
                  </Button>
                </HStack>
              </VStack>
            )}

            {activeBackendTab === 'offline' && (
              <Text style={{fontSize: '13px', color: '#94a3b8'}}>
                Offline mode requires no server or API key. Drop any .glb or .js to inspect locally, click meshes to build a target list, and use Copy Prompt to paste exact node names, hit coordinates, and camera pose into any coding agent.
              </Text>
            )}

            {/* Dedicated Photoreal Image AI section (independent of Edit pane backendMode) */}
            <VStack
              style={{
                gap: '8px',
                width: '100%',
                paddingTop: '12px',
                borderTop: '1px solid rgba(255, 255, 255, 0.1)',
              }}>
              <Button
                className="studio-btn"
                style={{
                  backgroundColor: 'transparent',
                  border: 'none',
                  padding: '2px 0',
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
                onClick={() => setPhotoSettingsOpen((prev) => !prev)}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                  PHOTOREAL IMAGE AI (PHOTO PREVIEW)
                </Text>
                <Text style={{fontSize: '11px', color: photoCanPhotoreal ? '#86efac' : '#64748b'}}>
                  {(photoCanPhotoreal ? photoBackendLabel : 'Optional') + (photoSettingsOpen ? ' ▾' : ' ▸')}
                </Text>
              </Button>
              {photoSettingsOpen && (
                <VStack style={{gap: '8px', width: '100%'}}>
                  <Text style={{fontSize: '12px', color: '#94a3b8'}}>
                    Used only for Photo Preview photoreal renders — saving here keeps your Edit pane backend unchanged. Leave blank to reuse a Gemini/OpenAI Direct API key, or pass --photoreal-provider / --photoreal-cmd to your bridge.
                  </Text>
                  <HStack style={{gap: '4px', flexWrap: 'wrap'}}>
                    <Button
                      className="studio-btn"
                      style={effectivePhotoProviderUi === 'gemini' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.selectPhotoProvider', {provider: 'gemini'})}>
                      Gemini
                    </Button>
                    <Button
                      className="studio-btn"
                      style={effectivePhotoProviderUi === 'openai' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.selectPhotoProvider', {provider: 'openai'})}>
                      OpenAI
                    </Button>
                  </HStack>
                  <Input
                    className="studio-input"
                    placeholder={
                      effectivePhotoProviderUi === 'openai'
                        ? 'Image model (default: gpt-image-1)'
                        : 'Image model (default: gemini-2.5-flash-image)'
                    }
                    value={photoImageModel}
                    onChange={(e) => setPhotoImageModel(e.target.value)}
                  />
                  <Input
                    className="studio-input"
                    type="password"
                    placeholder="Image API key (stored locally; optional if set above)"
                    value={photoApiKey}
                    onChange={(e) => setPhotoApiKey(e.target.value)}
                  />
                  <HStack style={{justifyContent: 'flex-end', width: '100%'}}>
                    <Button
                      className="studio-btn"
                      style={{
                        backgroundColor: '#38bdf8',
                        color: '#0b1120',
                        border: 'none',
                        borderRadius: '10px',
                        padding: '7px 14px',
                        fontSize: '13px',
                        fontWeight: '600',
                      }}
                      onClick={() => Aether.host('studio.savePhotoAiSettings')}>
                      Save Image AI
                    </Button>
                  </HStack>
                </VStack>
              )}
            </VStack>
            </VStack>

            <HStack
              style={{
                justifyContent: 'flex-end',
                alignItems: 'center',
                width: '100%',
                padding: '12px 18px 16px',
                borderTop: '1px solid rgba(255, 255, 255, 0.08)',
                boxSizing: 'border-box',
                flexShrink: 0,
              }}>
              <Button
                id="studio_backend_modal_done"
                className="studio-btn"
                style={{
                  backgroundColor: 'rgba(255, 255, 255, 0.12)',
                  color: '#f8fafc',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  borderRadius: '10px',
                  padding: '7px 16px',
                  fontSize: '13px',
                  fontWeight: '600',
                }}
                onClick={closeBackendModal}>
                Done
              </Button>
            </HStack>
          </VStack>
        </Dialog>
      )}
    </Box>
  );
}
