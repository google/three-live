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
  ...CHIP_BTN_BASE,
  width: '100%',
  textAlign: 'left',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  padding: '6px 8px',
};

const HISTORY_ITEM_ACTIVE = {
  ...CHIP_BTN_ACTIVE,
  width: '100%',
  textAlign: 'left',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  padding: '6px 8px',
};

export default function StudioApp() {
  const isWide = useMedia('(min-width: 640px)');

  // Scene & model state
  const [title, setTitle] = useState('Three-Live Studio');
  const [subtitle, setSubtitle] = useState('');
  const [modelUrl, setModelUrl] = useState('');
  const [inlineCode, setInlineCode] = useState('');
  const [hasModel, setHasModel] = useState(false);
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
  const [navigation, setNavigation] = useState('orbit');
  const [walkFov, setWalkFov] = useState(70);
  const [lastCameraOrbit, setLastCameraOrbit] = useState('');
  const [pinnedCameraOrbit, setPinnedCameraOrbit] = useState('');
  const [pinnedCameraTarget, setPinnedCameraTarget] = useState('');
  const [defaultCameraOrbit, setDefaultCameraOrbit] = useState('');
  const [defaultCameraTarget, setDefaultCameraTarget] = useState('');
  const [defaultFieldOfView, setDefaultFieldOfView] = useState('');
  const [fieldOfView, setFieldOfView] = useState('');
  const [minCameraOrbit, setMinCameraOrbit] = useState('');
  const [maxCameraOrbit, setMaxCameraOrbit] = useState('');
  const [cameraResetKey, setCameraResetKey] = useState(0);
  const [isLoadingModel, setIsLoadingModel] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState('Loading model...');
  const [arAvailable, setArAvailable] = useState(false);

  // View, inspect & XR controls (reactive <ThreeLive> props)
  const [autoRotate, setAutoRotate] = useState(false);
  const [viewExposure, setViewExposure] = useState(1.0);
  const [viewExposureLabel, setViewExposureLabel] = useState('1.00');
  const [viewToneMapping, setViewToneMapping] = useState('neutral');
  const [viewBloom, setViewBloom] = useState(0);
  const [viewBloomLabel, setViewBloomLabel] = useState('0.00');
  const [explode, setExplode] = useState(0);
  const [explodeLabel, setExplodeLabel] = useState('0%');
  const [sectionAxis, setSectionAxis] = useState('none');
  const [sectionOffset, setSectionOffset] = useState(0.5);
  const [sectionOffsetLabel, setSectionOffsetLabel] = useState('50%');
  const [sectionPlane, setSectionPlane] = useState('none');
  const [spatialMeasure, setSpatialMeasure] = useState('none');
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
  const [timeOfDayLabel, setTimeOfDayLabel] = useState('12:00');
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
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('edit');
  const [viewSectionOpen, setViewSectionOpen] = useState(false);
  const [xrSectionOpen, setXrSectionOpen] = useState(false);
  const [sheetDetent, setSheetDetent] = useState('half');
  const [backendModalOpen, setBackendModalOpen] = useState(false);
  const [checksExpanded, setChecksExpanded] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [toastMessage, setToastMessage] = useState('');

  // AI backend configuration
  const [backendMode, setBackendMode] = useState('bridge');
  const [bridgeUrl, setBridgeUrl] = useState('');
  const [bridgeConnected, setBridgeConnected] = useState(false);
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

  // Photo Preview Overlay & AI Photoreal Render state
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoRendering, setPhotoRendering] = useState(false);
  const [photoViewMode, setPhotoViewMode] = useState('3d');
  const [photoSplitPct, setPhotoSplitPct] = useState(50);
  const [photo3dDataUrl, setPhoto3dDataUrl] = useState('');
  const [photoRealDataUrl, setPhotoRealDataUrl] = useState('');
  const [photoWidth, setPhotoWidth] = useState(0);
  const [photoHeight, setPhotoHeight] = useState(0);
  const [photoStageW, setPhotoStageW] = useState('640px');
  const [photoStageH, setPhotoStageH] = useState('400px');
  const [photoModalW, setPhotoModalW] = useState('684px');
  const [photoCompact, setPhotoCompact] = useState(false);
  const [photoScenePrompt, setPhotoScenePrompt] = useState('');
  const [photoTweak, setPhotoTweak] = useState('');
  const [photoContextOpen, setPhotoContextOpen] = useState(false);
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
  const [hasChecks, setHasChecks] = useState(false);
  const [checksOk, setChecksOk] = useState(true);
  const [checksSummary, setChecksSummary] = useState('');
  const [checksItems, setChecksItems] = useState([]);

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
  const historyTriggerLabel = activeVersionLabel
    ? activeVersionLabel
    : activeVersionId
      ? activeVersionId
      : '';
  const historyCountLabel = versions.length === 1 ? '1 version' : versions.length + ' versions';
  const photoHasReal = Boolean(photoRealDataUrl);
  const photoActiveVariant = photoHasReal && photoViewMode !== '3d' ? 'photoreal' : '3d';
  const photoDimsLabel = photoWidth > 0 && photoHeight > 0 ? photoWidth + ' × ' + photoHeight + ' · PNG' : '2× PNG';
  const photoFullScreen = !isWide || photoCompact;
  const effectivePhotoProviderUi = photoProvider || (directProvider === 'openai' ? 'openai' : 'gemini');

  const renderDrawer = (isMobile) => (
    <VStack style={{flex: 1, minHeight: 0, width: '100%', boxSizing: 'border-box'}}>
      {/* Drawer Header */}
      <HStack
        style={{
          padding: '10px 12px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          width: '100%',
          boxSizing: 'border-box',
        }}>
        <HStack style={{gap: '4px', alignItems: 'center'}}>
          <Button
            className="studio-btn"
            style={activeTab === 'edit' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
            onClick={() => setActiveTab('edit')}>
            Edit
          </Button>
          <Button
            className="studio-btn"
            style={activeTab === 'files' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
            onClick={() => {
              setActiveTab('files');
              setHistoryOpen(false);
              Aether.host('studio.clearSelection');
            }}>
            ◫ Files
          </Button>
        </HStack>

        <HStack style={{gap: '6px', alignItems: 'center'}}>
          <Button
            className="studio-btn"
            aria-label="Configure AI backend"
            style={{
              ...CHIP_BTN_BASE,
              borderRadius: '999px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
            onClick={() => setBackendModalOpen(true)}>
            <span style={{color: backendDotColor, fontSize: '11px'}}>●</span>
            <span>{backendStatusLabel}</span>
          </Button>
          {isMobile && (
            <Button
              className="studio-btn"
              aria-label="Cycle sheet height"
              style={CHIP_BTN_BASE}
              onClick={() =>
                setSheetDetent((prev) => (prev === 'peek' ? 'half' : prev === 'half' ? 'full' : 'peek'))
              }>
              {sheetDetent === 'full' ? '▾' : '▴'}
            </Button>
          )}
          <Button
            className="studio-btn"
            aria-label="Close drawer"
            style={CHIP_BTN_BASE}
            onClick={() => {
              setDrawerOpen(false);
              setHistoryOpen(false);
              Aether.host('studio.clearSelection');
            }}>
            ×
          </Button>
        </HStack>
      </HStack>

      {/* Edit Tab */}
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
            {/* Click-to-target selection chips */}
            <VStack style={{gap: '6px', width: '100%'}}>
              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                  {selections.length > 0 ? 'SELECTED (' + selections.length + ')' : 'TARGET'}
                </Text>
                {selections.length > 0 && (
                  <Button
                    className="studio-btn"
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.clearSelection')}>
                    Clear
                  </Button>
                )}
              </HStack>
              {selections.length === 0 ? (
                <Text style={{fontSize: '12px', color: '#64748b'}}>
                  Whole scene · click a mesh (Shift/Ctrl+click for multi)
                </Text>
              ) : (
                <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center'}}>
                  {selections.map((sel) => (
                    <HStack
                      key={sel.mesh}
                      style={{
                        backgroundColor: 'rgba(56, 189, 248, 0.16)',
                        border: '1px solid rgba(56, 189, 248, 0.4)',
                        borderRadius: '999px',
                        padding: '3px 8px',
                        gap: '6px',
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

            {/* Edit speed routing (Tier 1 fast patch vs Tier 2 full rebuild) */}
            <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
              <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                SPEED
              </Text>
              <HStack style={{gap: '4px', alignItems: 'center'}}>
                <Button
                  className="studio-btn"
                  style={editSpeedMode === 'auto' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.setEditSpeedMode', {mode: 'auto'})}>
                  Auto
                </Button>
                <Button
                  className="studio-btn"
                  style={editSpeedMode === 'fast' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.setEditSpeedMode', {mode: 'fast'})}>
                  Fast
                </Button>
                <Button
                  className="studio-btn"
                  style={editSpeedMode === 'full' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.setEditSpeedMode', {mode: 'full'})}>
                  Full
                </Button>
              </HStack>
            </HStack>

            {/* Pending reference image chip for Direct API image-to-3D */}
            {directPendingImage && (
              <HStack
                style={{
                  backgroundColor: 'rgba(56, 189, 248, 0.14)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  borderRadius: '10px',
                  padding: '4px 10px',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  width: '100%',
                  boxSizing: 'border-box',
                }}>
                <Text style={{fontSize: '12px', color: '#bae6fd'}}>
                  {'Image: ' + directPendingImage}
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

            {/* Prompt input */}
            <VStack style={{gap: '8px', width: '100%'}}>
              <textarea
                className="studio-input studio-textarea"
                rows={4}
                placeholder="Describe an edit to this 3D scene..."
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                style={{minHeight: '84px'}}
              />
              <HStack style={{gap: '8px', alignItems: 'center', justifyContent: 'space-between', width: '100%'}}>
                <Button
                  className="studio-btn"
                  style={{...CHIP_BTN_BASE, padding: '7px 10px'}}
                  onClick={() => Aether.host('studio.copyPrompt')}>
                  Copy Prompt
                </Button>
                <Button
                  className="studio-btn"
                  disabled={isEditing}
                  style={{
                    backgroundColor: isEditing ? 'rgba(56, 189, 248, 0.35)' : '#38bdf8',
                    color: '#0b1120',
                    border: 'none',
                    borderRadius: '10px',
                    padding: '7px 16px',
                    fontSize: '13px',
                    fontWeight: '600',
                  }}
                  onClick={() => Aether.host('studio.sendEdit')}>
                  {isEditing ? 'Running...' : 'Send ✦'}
                </Button>
              </HStack>
            </VStack>

            {/* Live SSE progress steps */}
            {editSteps.length > 0 && (
              <VStack style={{gap: '6px', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                  PROGRESS
                </Text>
                <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center'}}>
                  {editSteps.map((step) => (
                    <Box
                      key={step.id}
                      style={{
                        backgroundColor:
                          step.status === 'error'
                            ? 'rgba(239, 68, 68, 0.18)'
                            : step.status === 'done'
                              ? 'rgba(34, 197, 94, 0.16)'
                              : 'rgba(56, 189, 248, 0.18)',
                        border:
                          step.status === 'error'
                            ? '1px solid rgba(239, 68, 68, 0.45)'
                            : step.status === 'done'
                              ? '1px solid rgba(34, 197, 94, 0.4)'
                              : '1px solid rgba(56, 189, 248, 0.45)',
                        borderRadius: '999px',
                        padding: '3px 9px',
                      }}>
                      <Text style={{fontSize: '12px', color: step.status === 'error' ? '#fca5a5' : step.status === 'done' ? '#86efac' : '#bae6fd'}}>
                        {(step.status === 'done' ? '✓ ' : step.status === 'error' ? '✕ ' : '◌ ') + step.message}
                      </Text>
                    </Box>
                  ))}
                </HStack>
              </VStack>
            )}

            {editError && (
              <Box
                style={{
                  backgroundColor: 'rgba(239, 68, 68, 0.14)',
                  border: '1px solid rgba(239, 68, 68, 0.4)',
                  borderRadius: '10px',
                  padding: '8px 10px',
                  width: '100%',
                  boxSizing: 'border-box',
                }}>
                <Text style={{fontSize: '12px', color: '#fca5a5'}}>
                  {editError}
                </Text>
              </Box>
            )}

            {editLogs.length > 0 && (
              <Box
                className="studio-mono"
                style={{
                  backgroundColor: 'rgba(0, 0, 0, 0.35)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: '8px',
                  padding: '8px',
                  width: '100%',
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

            {/* Edit history dropdown + undo */}
            {versions.length > 0 && (
              <VStack style={{gap: '6px', width: '100%', paddingTop: '4px'}}>
                <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                  <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                    HISTORY
                  </Text>
                  <Text style={{fontSize: '11px', color: '#64748b'}}>
                    {historyCountLabel}
                  </Text>
                </HStack>
                <HStack style={{gap: '6px', alignItems: 'center', width: '100%'}}>
                  <Button
                    className="studio-btn"
                    aria-label="Select history version"
                    disabled={isEditing}
                    style={{
                      ...CHIP_BTN_BASE,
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
                      style={{...CHIP_BTN_BASE, padding: '6px 10px'}}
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
                      backgroundColor: 'rgba(15, 23, 42, 0.9)',
                      border: '1px solid rgba(255, 255, 255, 0.14)',
                      borderRadius: '10px',
                      padding: '6px',
                      gap: '4px',
                      width: '100%',
                      maxHeight: '220px',
                      boxSizing: 'border-box',
                    }}>
                    {historyItems.map((v) => (
                      <Button
                        key={v.id}
                        className="studio-btn"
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
            {/* Collapsible View & Inspect controls */}
            <VStack
              style={{
                gap: '8px',
                width: '100%',
                paddingTop: '10px',
                borderTop: '1px solid rgba(255, 255, 255, 0.08)',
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
                onClick={() => setViewSectionOpen((prev) => !prev)}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                  VIEW &amp; INSPECT
                </Text>
                <Text style={{fontSize: '11px', color: '#64748b'}}>
                  {viewSectionOpen ? '▾' : '▸'}
                </Text>
              </Button>
              {viewSectionOpen && (
                <VStack style={{gap: '10px', width: '100%'}}>
                  <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                    <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Auto-rotate</Text>
                    <HStack style={{gap: '6px'}}>
                      <Button
                        className="studio-btn"
                        style={autoRotate ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                        onClick={() => Aether.host('studio.setViewOption', {key: 'autoRotate', value: !autoRotate})}>
                        {autoRotate ? 'On' : 'Off'}
                      </Button>
                      <Button
                        className="studio-btn"
                        style={CHIP_BTN_BASE}
                        onClick={() => Aether.host('studio.resetView')}>
                        Reset
                      </Button>
                    </HStack>
                  </HStack>

                  <VStack style={{gap: '4px', width: '100%'}}>
                    <HStack style={{justifyContent: 'space-between', width: '100%'}}>
                      <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Exposure</Text>
                      <Text style={{fontSize: '11px', color: '#94a3b8'}}>{viewExposureLabel}</Text>
                    </HStack>
                    <Slider
                      min={0.4}
                      max={2.5}
                      step={0.05}
                      value={viewExposure}
                      aria-label="Exposure"
                      onChange={(e) => Aether.host('studio.setViewOption', {key: 'exposure', value: Number(e.target.value)})}
                    />
                  </VStack>

                  <VStack style={{gap: '4px', width: '100%'}}>
                    <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Tone mapping</Text>
                    <HStack style={{gap: '4px', flexWrap: 'wrap'}}>
                      <Button className="studio-btn" style={viewToneMapping === 'neutral' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'neutral'})}>Neutral</Button>
                      <Button className="studio-btn" style={viewToneMapping === 'aces' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'aces'})}>ACES</Button>
                      <Button className="studio-btn" style={viewToneMapping === 'agx' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'agx'})}>AgX</Button>
                      <Button className="studio-btn" style={viewToneMapping === 'reinhard' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'reinhard'})}>Reinhard</Button>
                    </HStack>
                  </VStack>

                  <VStack style={{gap: '4px', width: '100%'}}>
                    <HStack style={{justifyContent: 'space-between', width: '100%'}}>
                      <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Bloom</Text>
                      <Text style={{fontSize: '11px', color: '#94a3b8'}}>{viewBloomLabel}</Text>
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

                  <VStack style={{gap: '4px', width: '100%'}}>
                    <HStack style={{justifyContent: 'space-between', width: '100%'}}>
                      <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Explode</Text>
                      <Text style={{fontSize: '11px', color: '#94a3b8'}}>{explodeLabel}</Text>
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

                  <VStack style={{gap: '6px', width: '100%'}}>
                    <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Section cut</Text>
                    <HStack style={{gap: '4px', flexWrap: 'wrap'}}>
                      <Button className="studio-btn" style={sectionAxis === 'none' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'none'})}>Off</Button>
                      <Button className="studio-btn" style={sectionAxis === 'x' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'x'})}>X</Button>
                      <Button className="studio-btn" style={sectionAxis === 'y' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'y'})}>Y</Button>
                      <Button className="studio-btn" style={sectionAxis === 'z' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'z'})}>Z</Button>
                    </HStack>
                    {sectionAxis !== 'none' && (
                      <VStack style={{gap: '4px', width: '100%'}}>
                        <HStack style={{justifyContent: 'space-between', width: '100%'}}>
                          <Text style={{fontSize: '11px', color: '#94a3b8'}}>Cut position</Text>
                          <Text style={{fontSize: '11px', color: '#94a3b8'}}>{sectionOffsetLabel}</Text>
                        </HStack>
                        <Slider
                          min={0}
                          max={1}
                          step={0.01}
                          value={sectionOffset}
                          aria-label="Section cut position"
                          onChange={(e) => Aether.host('studio.setViewOption', {key: 'sectionOffset', value: Number(e.target.value)})}
                        />
                      </VStack>
                    )}
                  </VStack>

                  <VStack style={{gap: '4px', width: '100%'}}>
                    <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Measure</Text>
                    <HStack style={{gap: '4px', flexWrap: 'wrap'}}>
                      <Button className="studio-btn" style={spatialMeasure === 'none' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'spatialMeasure', value: 'none'})}>Off</Button>
                      <Button className="studio-btn" style={spatialMeasure === 'bounds' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'spatialMeasure', value: 'bounds'})}>Bounds</Button>
                      <Button className="studio-btn" style={spatialMeasure === 'tape' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => Aether.host('studio.setViewOption', {key: 'spatialMeasure', value: 'tape'})}>Tape</Button>
                    </HStack>
                  </VStack>
                </VStack>
              )}
            </VStack>

            {/* Collapsible XR controls */}
            <VStack
              style={{
                gap: '8px',
                width: '100%',
                paddingTop: '10px',
                borderTop: '1px solid rgba(255, 255, 255, 0.08)',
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
                onClick={() => setXrSectionOpen((prev) => !prev)}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                  XR
                </Text>
                <Text style={{fontSize: '11px', color: '#64748b'}}>
                  {xrSectionOpen ? '▾' : '▸'}
                </Text>
              </Button>
              {xrSectionOpen && (
                <VStack style={{gap: '10px', width: '100%'}}>
                  {arAvailable && hasModel && (
                    <Button
                      className="studio-btn"
                      style={{
                        backgroundColor: '#38bdf8',
                        color: '#0b1120',
                        border: 'none',
                        borderRadius: '10px',
                        padding: '8px 12px',
                        fontSize: '12px',
                        fontWeight: '600',
                        width: '100%',
                      }}
                      onClick={() => Aether.host('studio.activateAR')}>
                      View in AR
                    </Button>
                  )}

                  <VStack style={{gap: '4px', width: '100%'}}>
                    <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Session mode</Text>
                    <HStack style={{gap: '4px', flexWrap: 'wrap'}}>
                      <Button className="studio-btn" style={xrMode === 'none' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrMode('none')}>Off</Button>
                      <Button className="studio-btn" style={xrMode === 'auto' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrMode('auto')}>Auto</Button>
                      <Button className="studio-btn" style={xrMode === 'ar' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrMode('ar')}>AR</Button>
                      <Button className="studio-btn" style={xrMode === 'vr' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrMode('vr')}>VR</Button>
                    </HStack>
                  </VStack>

                  <VStack style={{gap: '4px', width: '100%'}}>
                    <Text style={{fontSize: '12px', color: '#cbd5e1'}}>3D Room simulator</Text>
                    <HStack style={{gap: '4px', flexWrap: 'wrap'}}>
                      <Button className="studio-btn" style={xrSimulator === 'none' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrSimulator('none')}>Off</Button>
                      <Button className="studio-btn" style={xrSimulator === 'living-room' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrSimulator('living-room')}>Room</Button>
                      <Button className="studio-btn" style={xrSimulator === 'office' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrSimulator('office')}>Office</Button>
                      <Button className="studio-btn" style={xrSimulator === 'tabletop' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrSimulator('tabletop')}>Table</Button>
                    </HStack>
                  </VStack>

                  <VStack style={{gap: '4px', width: '100%'}}>
                    <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Depth</Text>
                    <HStack style={{gap: '4px', flexWrap: 'wrap'}}>
                      <Button className="studio-btn" style={xrDepth === 'none' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrDepth('none')}>Off</Button>
                      <Button className="studio-btn" style={xrDepth === 'occlusion' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrDepth('occlusion')}>Occlusion</Button>
                      <Button className="studio-btn" style={xrDepth === 'occlusion-physics' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrDepth('occlusion-physics')}>Physics</Button>
                    </HStack>
                  </VStack>

                  <VStack style={{gap: '4px', width: '100%'}}>
                    <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Hands</Text>
                    <HStack style={{gap: '4px', flexWrap: 'wrap'}}>
                      <Button className="studio-btn" style={xrHands === 'none' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrHands('none')}>Off</Button>
                      <Button className="studio-btn" style={xrHands === 'gestures' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrHands('gestures')}>Gestures</Button>
                      <Button className="studio-btn" style={xrHands === 'joints' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE} onClick={() => setXrHands('joints')}>Joints</Button>
                    </HStack>
                  </VStack>

                  <VStack style={{gap: '6px', width: '100%'}}>
                    <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                      <Text style={{fontSize: '12px', color: '#cbd5e1'}}>Shared room</Text>
                      <Button
                        className="studio-btn"
                        style={sharedRoomVoice ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                        onClick={() => setSharedRoomVoice((prev) => !prev)}>
                        {sharedRoomVoice ? 'Voice: On' : 'Voice: Off'}
                      </Button>
                    </HStack>
                    <HStack style={{gap: '6px', alignItems: 'center', width: '100%'}}>
                      <Box style={{flex: 1, minWidth: 0}}>
                        <Input
                          className="studio-input"
                          placeholder="Room name or wss://…"
                          value={sharedRoomInput}
                          onChange={(e) => setSharedRoomInput(e.target.value)}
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
              )}
            </VStack>
          </VStack>
        </ScrollView>
      )}

      {/* Files Tab */}
      {activeTab === 'files' && (
        <ScrollView
          className="studio-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            padding: '12px',
            width: '100%',
            boxSizing: 'border-box',
          }}>
          <VStack style={{gap: '14px', width: '100%', boxSizing: 'border-box'}}>
            {/* Compiled Model */}
            <VStack style={{gap: '6px', width: '100%'}}>
              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                  COMPILED MODEL
                </Text>
                <Button
                  className="studio-btn"
                  style={CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.pickFiles', {mode: 'model'})}>
                  Open / Replace
                </Button>
              </HStack>
              <Box
                style={{
                  backgroundColor: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid rgba(255, 255, 255, 0.1)',
                  borderRadius: '10px',
                  padding: '8px 10px',
                  width: '100%',
                  boxSizing: 'border-box',
                }}>
                <VStack style={{gap: '4px'}}>
                  <Text style={{fontSize: '13px', fontWeight: '500', color: '#f1f5f9'}}>
                    {modelFile || (inlineCode ? 'Inline sandbox script' : 'No model loaded')}
                  </Text>
                  {hasModel && (
                    <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                      {statsLabel}
                    </Text>
                  )}
                </VStack>
              </Box>
              {hasModel && (
                <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center'}}>
                  <Button
                    className="studio-btn"
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.exportModel', {format: 'glb'})}>
                    Export .glb
                  </Button>
                  <Button
                    className="studio-btn"
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.exportModel', {format: 'usdz'})}>
                    Export .usdz
                  </Button>
                  <Button
                    className="studio-btn"
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.shareLink')}>
                    Share link
                  </Button>
                  <Button
                    className="studio-btn"
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.capturePhoto')}>
                    Photo
                  </Button>
                </HStack>
              )}
              {exportsList.length > 0 && (
                <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center'}}>
                  {exportsList.map((ex) => (
                    <Button
                      key={ex.id}
                      className="studio-btn"
                      style={CHIP_BTN_BASE}
                      onClick={() =>
                        Aether.host('studio.openUrl', {url: ex.url, download: true, filename: ex.filename})
                      }>
                      {ex.label + ' (' + ex.sizeLabel + ')'}
                    </Button>
                  ))}
                </HStack>
              )}
            </VStack>

            {/* Scene Source */}
            {demoScenes.length > 0 && (
              <VStack style={{gap: '6px', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                  DEMO SCENES
                </Text>
                <HStack style={{gap: '6px', flexWrap: 'wrap', alignItems: 'center'}}>
                  {demoScenes.map((d) => (
                    <Button
                      key={d.id}
                      className="studio-btn"
                      style={activeDemoId === d.id ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                      onClick={() => Aether.host('studio.loadDemo', {id: d.id})}>
                      {d.name}
                    </Button>
                  ))}
                </HStack>
              </VStack>
            )}
            <VStack style={{gap: '6px', width: '100%'}}>
              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                  SCENE SOURCE
                </Text>
                <Button
                  className="studio-btn"
                  style={CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.pickFiles', {mode: 'source'})}>
                  Load .js
                </Button>
              </HStack>
              {sourceFiles.length === 0 ? (
                <Text style={{fontSize: '12px', color: '#64748b'}}>
                  {entryFile || 'No source files attached'}
                </Text>
              ) : (
                <VStack style={{gap: '4px', width: '100%'}}>
                  {sourceFiles.map((f) => (
                    <HStack
                      key={f.path}
                      style={{
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '5px 8px',
                        borderRadius: '8px',
                        backgroundColor: 'rgba(255, 255, 255, 0.04)',
                        gap: '8px',
                        width: '100%',
                        boxSizing: 'border-box',
                      }}>
                      <Text style={{fontSize: '12px', color: '#e2e8f0', flex: 1, minWidth: 0}}>
                        {f.path}
                      </Text>
                      <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                        {f.sizeLabel}
                      </Text>
                      <Button
                        className="studio-btn"
                        style={CHIP_BTN_BASE}
                        onClick={() => Aether.host('studio.openUrl', {url: f.url})}>
                        View
                      </Button>
                    </HStack>
                  ))}
                </VStack>
              )}
            </VStack>

            {/* Reference Inputs */}
            <VStack style={{gap: '6px', width: '100%'}}>
              <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                  REFERENCE FILES
                </Text>
                <Button
                  className="studio-btn"
                  style={CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.pickFiles', {mode: 'reference'})}>
                  + Add Files
                </Button>
              </HStack>
              {refFiles.length === 0 ? (
                <Text style={{fontSize: '12px', color: '#64748b'}}>
                  Drop PDFs or images anywhere to attach.
                </Text>
              ) : (
                <VStack style={{gap: '4px', width: '100%'}}>
                  {refFiles.map((f) => (
                    <HStack
                      key={f.path}
                      style={{
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '5px 8px',
                        borderRadius: '8px',
                        backgroundColor: 'rgba(255, 255, 255, 0.04)',
                        gap: '8px',
                        width: '100%',
                        boxSizing: 'border-box',
                      }}>
                      <Text style={{fontSize: '12px', color: '#e2e8f0', flex: 1, minWidth: 0}}>
                        {f.name}
                      </Text>
                      <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                        {f.sizeLabel}
                      </Text>
                      <Button
                        className="studio-btn"
                        style={CHIP_BTN_BASE}
                        onClick={() => Aether.host('studio.openUrl', {url: f.url})}>
                        Open
                      </Button>
                    </HStack>
                  ))}
                </VStack>
              )}
            </VStack>

            {/* Optional Solar Metadata Summary (shown only when hasSolar) */}
            {hasSolar && (
              <VStack style={{gap: '4px', width: '100%'}}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                  SOLAR METADATA
                </Text>
                <VStack
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.04)',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    borderRadius: '10px',
                    padding: '8px 10px',
                    gap: '4px',
                    width: '100%',
                    boxSizing: 'border-box',
                  }}>
                  <Text style={{fontSize: '12px', color: '#e2e8f0'}}>
                    {solarSummaryText}
                  </Text>
                  <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                    {'Date: ' + solarDate + ' · Sunrise ' + sunriseLabel + ' · Sunset ' + sunsetLabel}
                  </Text>
                </VStack>
              </VStack>
            )}

            {/* Optional Generic Checks Badge (shown only when bridge returns checks) */}
            {hasChecks && (
              <VStack style={{gap: '6px', width: '100%'}}>
                <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
                  <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
                    CHECKS
                  </Text>
                  <Button
                    className="studio-btn"
                    style={{
                      ...CHIP_BTN_BASE,
                      borderColor: checksOk ? 'rgba(34, 197, 94, 0.45)' : 'rgba(239, 68, 68, 0.45)',
                      color: checksOk ? '#86efac' : '#fca5a5',
                    }}
                    onClick={() => setChecksExpanded((prev) => !prev)}>
                    {checksSummary + (checksExpanded ? ' ▴' : ' ▾')}
                  </Button>
                </HStack>
                {checksExpanded && (
                  <VStack style={{gap: '4px', width: '100%'}}>
                    {checksItems.map((it) => (
                      <VStack
                        key={it.name}
                        style={{
                          padding: '6px 8px',
                          borderRadius: '8px',
                          backgroundColor: 'rgba(255, 255, 255, 0.04)',
                          gap: '4px',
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
        exposure={viewExposure}
        toneMapping={viewToneMapping}
        bloom={viewBloom}
        explode={explode}
        sectionPlane={sectionPlane}
        spatialMeasure={spatialMeasure}
        xrMode={xrMode}
        xrSimulator={xrSimulator}
        xrDepth={xrDepth}
        xrHands={xrHands}
        sharedRoom={sharedRoom}
        sharedRoomVoice={sharedRoomVoice}
        cameraOrbit={pinnedCameraOrbit}
        cameraTarget={pinnedCameraTarget}
        fieldOfView={fieldOfView}
        minCameraOrbit={minCameraOrbit}
        maxCameraOrbit={maxCameraOrbit}
        cameraResetKey={cameraResetKey}
        navigation={navigation}
        walkFov={walkFov + 'deg'}
        bookmarkName={activeBookmark}
        selectedMeshes={selectedMeshes}
        outlineSelected={true}
        outlineColor="#38bdf8"
        hiddenLayers={hiddenLayersStr}
        soloLayer={soloLayer}
        layersUi="false"
        bookmarksUi={false}
        proceduralTextures="defer"
        timeOfDay={hasSolar ? String(timeOfDay) : ''}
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
          })
        }
        onMeshClick={(e) =>
          Aether.host('studio.onMeshClick', {
            mesh: e.mesh,
            nodeIndex: e.nodeIndex,
            hitX: e.hitX,
            hitY: e.hitY,
            hitZ: e.hitZ,
          })
        }
        onCameraChange={(e) => setLastCameraOrbit(e.orbit)}
        onNavigationChange={(e) => setNavigation(e.mode)}
        onBookmarkChange={(e) => setActiveBookmark(e.name)}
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

      {/* Loading curtain hiding progressive texture/shader hydration flicker */}
      {isLoadingModel && (
        <Box id="studio_loading_curtain" className="studio-loading-curtain">
          <Box className="studio-pill" style={{padding: '10px 18px'}}>
            <Text style={{fontSize: '13px', fontWeight: '500', color: '#e2e8f0'}}>
              {loadingLabel}
            </Text>
          </Box>
        </Box>
      )}

      {/* Floating HUD Overlay */}
      <Box className="studio-overlay-layer">
        {/* Top-Left: Layers Chip & Popover (auto-hidden when scene has no layers) */}
        {showLayers && (
          <VStack
            id="studio_layers_hud"
            className="studio-interactive"
            style={{
              position: 'fixed',
              top: '14px',
              left: '14px',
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
                  onClick={() => setLayersOpen((prev) => !prev)}>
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
                onClick={() => setLayersOpen((prev) => !prev)}>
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
                  maxWidth: '86vw',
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

        {/* Top-Center: Project Title Pill */}
        <Box
          className="studio-pill studio-interactive"
          style={{
            position: 'fixed',
            top: '14px',
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '7px 16px',
            maxWidth: '52vw',
          }}>
          <Text
            style={{fontSize: '13px', fontWeight: '600', color: '#f1f5f9', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>
            {showTitleText}
          </Text>
        </Box>

        {/* Empty State Drop Card */}
        {!hasModel && (
          <VStack
            className="studio-glass studio-interactive"
            style={{
              position: 'fixed',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              width: '440px',
              maxWidth: '92vw',
              borderRadius: '20px',
              padding: '28px 24px',
              gap: '16px',
              alignItems: 'center',
              textAlign: 'center',
              boxSizing: 'border-box',
            }}>
            <Text style={{fontSize: '20px', fontWeight: '600', color: '#f8fafc'}}>
              Three-Live Studio
            </Text>
            <Text style={{fontSize: '14px', color: '#94a3b8'}}>
              Drop reference files (PDFs / images) to generate a 3D model, or drop an existing .js or .glb to open.
            </Text>
            <HStack style={{gap: '10px', flexWrap: 'wrap', justifyContent: 'center'}}>
              <Button
                className="studio-btn"
                style={{
                  backgroundColor: '#38bdf8',
                  color: '#0b1120',
                  border: 'none',
                  borderRadius: '999px',
                  padding: '9px 18px',
                  fontSize: '13px',
                  fontWeight: '600',
                }}
                onClick={() => Aether.host('studio.pickFiles', {mode: 'all'})}>
                Open Files
              </Button>
              <Button
                className="studio-btn"
                style={{
                  ...CHIP_BTN_BASE,
                  borderRadius: '999px',
                  padding: '9px 16px',
                  fontSize: '13px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
                onClick={() => setBackendModalOpen(true)}>
                <span style={{color: backendDotColor}}>●</span>
                <span>{bridgeConnected ? backendStatusLabel : 'Connect AI →'}</span>
              </Button>
            </HStack>
            {demoScenes.length > 0 && (
              <VStack
                style={{
                  gap: '8px',
                  width: '100%',
                  paddingTop: '14px',
                  borderTop: '1px solid rgba(255, 255, 255, 0.1)',
                  alignItems: 'center',
                }}>
                <Text style={{fontSize: '11px', fontWeight: '600', color: '#64748b', letterSpacing: '0.06em'}}>
                  OR TRY A DEMO
                </Text>
                <HStack style={{gap: '6px', flexWrap: 'wrap', justifyContent: 'center'}}>
                  {demoScenes.map((d) => (
                    <Button
                      key={d.id}
                      className="studio-btn"
                      style={{
                        ...CHIP_BTN_BASE,
                        borderRadius: '10px',
                        padding: '6px 11px',
                        fontSize: '12px',
                      }}
                      onClick={() => Aether.host('studio.loadDemo', {id: d.id})}>
                      {d.name}
                    </Button>
                  ))}
                </HStack>
              </VStack>
            )}
          </VStack>
        )}

        {/* Walk-mode Bookmark Strip (only when in Walk mode and bookmarks exist) */}
        {isWalking && bookmarkNames.length > 0 && (
          <HStack
            className="studio-pill studio-interactive studio-scroll-x"
            style={{
              position: 'fixed',
              bottom: '68px',
              left: drawerOpen && isWide ? '36%' : '50%',
              transform: 'translateX(-50%)',
              padding: '4px 6px',
              gap: '4px',
              maxWidth: drawerOpen && isWide ? '64vw' : '92vw',
              alignItems: 'center',
            }}>
            {bookmarkNames.map((bm) => (
              <Button
                key={bm}
                className="studio-btn"
                style={activeBookmark === bm ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
                onClick={() => setActiveBookmark(bm)}>
                {bm}
              </Button>
            ))}
          </HStack>
        )}

        {/* Optional Sun / Solar Lighting Popover (only when hasSolar && sunOpen) */}
        {hasSolar && sunOpen && (
          <VStack
            className="studio-glass studio-interactive"
            style={{
              position: 'fixed',
              bottom: '68px',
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
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: 5.5})}>Dawn</Button>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: sunriseHour})}>Sunrise</Button>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: 12.5})}>Noon</Button>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: sunsetHour})}>Sunset</Button>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: 20.5})}>Dusk</Button>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => Aether.host('studio.setTimeOfDay', {hour: 23.0})}>Night</Button>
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

        {/* Bottom-Center Pill Bar */}
        <HStack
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
            className="studio-btn"
            style={!isWalking ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
            onClick={() => {
              setNavigation('orbit');
              setFieldOfView(defaultFieldOfView);
            }}>
            Orbit
          </Button>
          {showWalk && (
            <Button
              className="studio-btn"
              style={isWalking ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
              onClick={() => {
                setNavigation('walkthrough');
                if (!activeBookmark && bookmarkNames.length > 0) {
                  setActiveBookmark(bookmarkNames[0]);
                }
              }}>
              Walk
            </Button>
          )}
          {isWalking && (
            <HStack style={{gap: '6px', alignItems: 'center', padding: '0 6px'}}>
              <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                {'FOV ' + walkFov + '°'}
              </Text>
              <Box style={{width: '76px'}}>
                <Slider
                  min={45}
                  max={110}
                  step={1}
                  value={walkFov}
                  aria-label="Walk field of view"
                  onChange={(e) => setWalkFov(Number(e.target.value))}
                />
              </Box>
            </HStack>
          )}
          {hasSolar && (
            <Button
              className="studio-btn"
              style={sunOpen ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
              onClick={() => setSunOpen((prev) => !prev)}>
              Sun ▾
            </Button>
          )}
          <Button
            className="studio-btn"
            style={PILL_BTN_BASE}
            onClick={() => Aether.host('studio.resetCamera')}>
            Reset
          </Button>
          {hasModel && (
            <Button
              className="studio-btn"
              style={photoOpen ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
              onClick={() => Aether.host('studio.capturePhoto')}>
              Photo
            </Button>
          )}
          <Button
            className="studio-btn"
            style={drawerOpen ? PILL_BTN_ACTIVE : PILL_BTN_BASE}
            onClick={() => {
              if (drawerOpen) {
                setDrawerOpen(false);
                Aether.host('studio.clearSelection');
              } else {
                setDrawerOpen(true);
              }
            }}>
            Edit ✦
          </Button>
        </HStack>

        {/* Toast feedback */}
        {toastMessage && (
          <Box
            className="studio-pill studio-interactive"
            style={{
              position: 'fixed',
              top: '58px',
              left: '50%',
              transform: 'translateX(-50%)',
              padding: '6px 14px',
              zIndex: 30,
            }}>
            <Text style={{fontSize: '12px', color: '#e2e8f0'}}>
              {toastMessage}
            </Text>
          </Box>
        )}
      </Box>

      {/* Collapsible Edit Surface: Right drawer on desktop/tablet, bottom sheet on phone */}
      {drawerOpen && isWide && (
        <Box id="studio_drawer" className="studio-drawer studio-glass">
          {renderDrawer(false)}
        </Box>
      )}
      {drawerOpen && !isWide && (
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

      {/* AI Backend Modal */}
      {backendModalOpen && (
        <Dialog open={backendModalOpen} onClose={() => setBackendModalOpen(false)}>
          <VStack
            className="studio-glass studio-scroll"
            style={{
              width: '440px',
              maxWidth: '92vw',
              maxHeight: '88vh',
              borderRadius: '16px',
              padding: '18px',
              gap: '14px',
              color: '#f1f5f9',
              boxSizing: 'border-box',
            }}>
            <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
              <Text style={{fontSize: '16px', fontWeight: '600'}}>
                AI Backend
              </Text>
              <Button className="studio-btn" style={CHIP_BTN_BASE} onClick={() => setBackendModalOpen(false)}>
                ×
              </Button>
            </HStack>

            <Text style={{fontSize: '11px', fontWeight: '600', color: '#94a3b8'}}>
              3D EDITING BACKEND (EDIT PANE)
            </Text>

            <HStack style={{gap: '6px', flexWrap: 'wrap'}}>
              <Button
                className="studio-btn"
                style={backendMode === 'bridge' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setBackendMode', {mode: 'bridge'})}>
                Local / Remote Bridge
              </Button>
              <Button
                className="studio-btn"
                style={backendMode === 'direct' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setBackendMode', {mode: 'direct'})}>
                Direct API
              </Button>
              <Button
                className="studio-btn"
                style={backendMode === 'offline' ? CHIP_BTN_ACTIVE : CHIP_BTN_BASE}
                onClick={() => Aether.host('studio.setBackendMode', {mode: 'offline'})}>
                Offline
              </Button>
            </HStack>

            {backendMode === 'bridge' && (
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
                    Connect
                  </Button>
                </HStack>
                {bridgeError && (
                  <Text style={{fontSize: '12px', color: '#fca5a5'}}>
                    {bridgeError}
                  </Text>
                )}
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
              </VStack>
            )}

            {backendMode === 'direct' && (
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

            {backendMode === 'offline' && (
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
        </Dialog>
      )}

      {/* Photo Preview & AI Photoreal Render Overlay (Full-screen on mobile, aspect-matched modal on desktop) */}
      {photoOpen && (
        <Box id="studio_photo_overlay" className="studio-photo-overlay">
          {!photoFullScreen && (
            <Box
              className="studio-photo-scrim"
              onClick={() => setPhotoOpen(false)}
            />
          )}
          <VStack
            className={photoFullScreen ? 'studio-scroll' : 'studio-glass studio-scroll'}
            style={{
              position: 'relative',
              zIndex: 1,
              width: photoFullScreen ? '100%' : photoModalW,
              height: photoFullScreen ? '100%' : 'auto',
              maxWidth: photoFullScreen ? '100%' : '94vw',
              maxHeight: photoFullScreen ? '100%' : '94vh',
              borderRadius: photoFullScreen ? '0' : '16px',
              backgroundColor: photoFullScreen ? '#090c12' : undefined,
              padding: photoFullScreen ? '12px 10px 14px' : '16px',
              gap: '10px',
              color: '#f1f5f9',
              boxSizing: 'border-box',
            }}>
            {/* Overlay Header */}
            <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '8px'}}>
              <HStack style={{gap: '8px', alignItems: 'center', flexWrap: 'wrap'}}>
                <Text style={{fontSize: '16px', fontWeight: '600', color: '#f8fafc'}}>
                  Photo Preview
                </Text>
                <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                  {photoDimsLabel}
                </Text>
              </HStack>
              <HStack style={{gap: '6px', alignItems: 'center'}}>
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
                      Photoreal
                    </Button>
                  </HStack>
                )}
                <Button
                  className="studio-btn"
                  aria-label="Close photo preview"
                  style={CHIP_BTN_BASE}
                  onClick={() => setPhotoOpen(false)}>
                  ×
                </Button>
              </HStack>
            </HStack>

            {/* Preview / Comparison Stage (exact captured screen aspect ratio) */}
            <Box
              style={{
                position: 'relative',
                width: '100%',
                flex: photoFullScreen ? 1 : undefined,
                minHeight: photoFullScreen ? 0 : photoStageH,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'rgba(6, 9, 15, 0.72)',
                border: photoFullScreen ? 'none' : '1px solid rgba(255, 255, 255, 0.1)',
                borderRadius: photoFullScreen ? '8px' : '12px',
                padding: photoFullScreen ? '0' : '6px',
                boxSizing: 'border-box',
                overflow: 'hidden',
              }}>
              {photoBusy ? (
                <Box
                  style={{
                    width: photoStageW,
                    maxWidth: '100%',
                    height: photoStageH,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}>
                  <Text style={{fontSize: '13px', color: '#94a3b8'}}>
                    Capturing 2× HUD-free photo...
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
                    borderRadius: '8px',
                    overflow: 'hidden',
                  }}>
                  <Image
                    src={photoRealDataUrl}
                    alt="AI photoreal render"
                    objectFit="cover"
                    style={{
                      position: 'absolute',
                      top: '0',
                      left: '0',
                      width: photoStageW,
                      height: photoStageH,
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
                      objectFit="cover"
                      style={{
                        position: 'absolute',
                        top: '0',
                        left: '0',
                        width: photoStageW,
                        height: photoStageH,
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
                    <Text style={{fontSize: '11px', fontWeight: '600', color: '#7dd3fc'}}>Photoreal</Text>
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
                  objectFit="contain"
                  style={{
                    width: photoStageW,
                    maxWidth: '100%',
                    height: photoStageH,
                    borderRadius: '8px',
                  }}
                />
              ) : photo3dDataUrl ? (
                <Image
                  src={photo3dDataUrl}
                  alt="3D viewport photo"
                  objectFit="contain"
                  style={{
                    width: photoStageW,
                    maxWidth: '100%',
                    height: photoStageH,
                    borderRadius: '8px',
                  }}
                />
              ) : (
                <Box
                  style={{
                    width: photoStageW,
                    maxWidth: '100%',
                    height: photoStageH,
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
                    Rendering photoreal...
                  </Text>
                </Box>
              )}
            </Box>

            {/* AI Photoreal Controls — State A (Image-Capable: inline prompt + submit button + Enter) */}
            {photoCanPhotoreal && (
              <VStack style={{gap: '8px', width: '100%'}}>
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
                        aria-label="Photoreal prompt tweaks"
                        placeholder="Optional tweaks (e.g. warmer dusk glow, light rain) — Enter to render"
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
                      disabled={photoRendering || photoBusy || !photo3dDataUrl}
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
                      {photoRendering ? 'Rendering...' : photoHasReal ? 'Regenerate ✦' : 'Render ✦'}
                    </Button>
                  </HStack>
                </form>

                <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '8px', flexWrap: 'wrap'}}>
                  <HStack style={{gap: '6px', alignItems: 'center', flexWrap: 'wrap'}}>
                    <Button
                      className="studio-btn"
                      style={CHIP_BTN_BASE}
                      onClick={() => setPhotoContextOpen((prev) => !prev)}>
                      {photoContextOpen ? 'Scene context ▾' : 'Scene context ▸'}
                    </Button>
                    <Button
                      className="studio-btn"
                      style={CHIP_BTN_BASE}
                      onClick={() =>
                        Aether.host('studio.copyPhotoPrompt', {
                          tweak: photoTweak,
                          prompt: photoScenePrompt,
                        })
                      }>
                      Copy Prompt
                    </Button>
                  </HStack>
                  <HStack style={{gap: '6px', alignItems: 'center'}}>
                    {photoBackendLabel && (
                      <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                        {'Image AI: ' + photoBackendLabel}
                      </Text>
                    )}
                    <Button
                      className="studio-btn"
                      style={{
                        backgroundColor: 'transparent',
                        color: '#7dd3fc',
                        border: 'none',
                        padding: '2px 4px',
                        fontSize: '11px',
                        fontWeight: '600',
                      }}
                      onClick={() => Aether.host('studio.openPhotoAiSettings')}>
                      Settings…
                    </Button>
                  </HStack>
                </HStack>

                {photoContextOpen && (
                  <Input
                    className="studio-input studio-textarea studio-mono"
                    multiline={true}
                    rows={4}
                    aria-label="Grounded 3D scene context prompt"
                    value={photoScenePrompt}
                    onChange={(e) => setPhotoScenePrompt(e.target.value)}
                    style={{fontSize: '11px'}}
                  />
                )}
              </VStack>
            )}

            {/* State B (Text-only Edit backend) & State C (Offline) — no dead prompt input */}
            {!photoCanPhotoreal && (
              <VStack
                style={{
                  gap: '8px',
                  width: '100%',
                  paddingTop: '4px',
                }}>
                {photoCapabilityReason && (
                  <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                    {photoCapabilityReason}
                  </Text>
                )}
                <HStack style={{justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '8px', flexWrap: 'wrap'}}>
                  <HStack style={{gap: '6px', alignItems: 'center', flexWrap: 'wrap'}}>
                    <Button
                      className="studio-btn"
                      style={{
                        backgroundColor: 'rgba(56, 189, 248, 0.22)',
                        color: '#7dd3fc',
                        border: '1px solid rgba(56, 189, 248, 0.5)',
                        borderRadius: '10px',
                        padding: '6px 12px',
                        fontSize: '12px',
                        fontWeight: '600',
                      }}
                      onClick={() =>
                        Aether.host('studio.copyPhotoPrompt', {
                          tweak: photoTweak,
                          prompt: photoScenePrompt,
                        })
                      }>
                      Copy Scene Prompt
                    </Button>
                    <Button
                      className="studio-btn"
                      style={CHIP_BTN_BASE}
                      onClick={() => setPhotoContextOpen((prev) => !prev)}>
                      {photoContextOpen ? 'Scene context ▾' : 'Scene context ▸'}
                    </Button>
                  </HStack>
                  <Button
                    className="studio-btn"
                    style={CHIP_BTN_BASE}
                    onClick={() => Aether.host('studio.openPhotoAiSettings')}>
                    Configure Image AI…
                  </Button>
                </HStack>
                {photoContextOpen && (
                  <VStack style={{gap: '6px', width: '100%'}}>
                    <Input
                      className="studio-input"
                      aria-label="Prompt tweaks included when copying"
                      placeholder="Optional tweaks to append when copying prompt..."
                      value={photoTweak}
                      onChange={(e) => setPhotoTweak(e.target.value)}
                    />
                    <Input
                      className="studio-input studio-textarea studio-mono"
                      multiline={true}
                      rows={4}
                      aria-label="Grounded 3D scene context prompt"
                      value={photoScenePrompt}
                      onChange={(e) => setPhotoScenePrompt(e.target.value)}
                      style={{fontSize: '11px'}}
                    />
                  </VStack>
                )}
              </VStack>
            )}

            {/* Footer Export Actions */}
            <HStack
              style={{
                justifyContent: 'space-between',
                alignItems: 'center',
                width: '100%',
                paddingTop: '8px',
                borderTop: '1px solid rgba(255, 255, 255, 0.1)',
                gap: '8px',
                flexWrap: 'wrap',
              }}>
              <Text style={{fontSize: '11px', color: '#94a3b8'}}>
                {photoActiveVariant === 'photoreal' ? 'Exporting Photoreal PNG' : 'Exporting 3D PNG'}
              </Text>
              <HStack style={{gap: '8px', alignItems: 'center'}}>
                <Button
                  className="studio-btn"
                  disabled={photoBusy || !photo3dDataUrl}
                  style={CHIP_BTN_BASE}
                  onClick={() => Aether.host('studio.sharePhoto', {variant: photoActiveVariant})}>
                  {photoCanNativeShare ? 'Share' : 'Copy'}
                </Button>
                <Button
                  className="studio-btn"
                  disabled={photoBusy || !photo3dDataUrl}
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.14)',
                    color: '#f8fafc',
                    border: '1px solid rgba(255, 255, 255, 0.22)',
                    borderRadius: '10px',
                    padding: '6px 14px',
                    fontSize: '13px',
                    fontWeight: '600',
                  }}
                  onClick={() => Aether.host('studio.savePhoto', {variant: photoActiveVariant})}>
                  Save
                </Button>
              </HStack>
            </HStack>
          </VStack>
        </Box>
      )}
    </Box>
  );
}
