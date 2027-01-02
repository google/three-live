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

import {AnimationTab} from './AnimationTab';
import {EditTab} from './EditTab';
import {InspectTab} from './InspectTab';
import {ProjectTab} from './ProjectTab';
import {RoboticsTab} from './RoboticsTab';
import {VariantsTab} from './VariantsTab';
import {XrTab} from './XrTab';

// Rendered twice (desktop drawer and phone sheet). Don't give an `id` to anything that changes:
// updates go to the first element with that id, so the phone's copy would never change.
export function Drawer({
  isMobile, activePluginSubTab, activeTab, activeVariantName, activeVersionId, activeVersionLabel,
  animationActiveIndex, animationActiveName, animationClips, animationLooping, animationPlaying,
  animationReady, animationSpeed, animationTimeLabel, arAvailable, arIsStill, arPlacement,
  arScale, autoRotate, availableVariants,
  backendDotColor, backendStatusLabel, bridgeScratchActive, canShareLink, canUndo, checksExpanded, checksItems,
  checksOk, checksSummary, compileMsLabel, contextualTabIcon, contextualTabId, contextualTabLabel,
  contextualTabMode, contextualTabVisible, directPendingImage, editError, editLogs,
  editLogsOpen, editSpeedMode, editSteps, entryFile, explode, explodeLabel, extraExportsList,
  hasAnimationsPlugin, hasChecks, hasModel, hasRoboticsPlugin, hasVariantsPlugin, headsetOptionsOpen, historyItems, historyOpen, inlineCode, isEditing,
  measureReadout, meshCount, modelBytesLabel, modelFile, modelSize, openBackendModal, phoneQr,
  phoneQrNote, phoneQrOpen, primaryGlbSizeLabel, promptText, refFiles, reopenBridgeTitle,
  roboticsEePose, roboticsFrameCount, roboticsFramesVisible, roboticsHasRecording, roboticsJoints,
  roboticsReady, roboticsRecordingBusy, roboticsRecordingError, roboticsRecordingSourceLabel,
  roboticsRobotIds, roboticsSelectedLink, roboticsSupported, roboticsTaskInstruction,
  roomBusy, roomPreview,
  sectionAxis, sectionCap, sectionFlipped, sectionOffset, sectionOffsetLabel, selectDrawerTab,
  selections, setActivePluginSubTab, setChecksExpanded, setDrawerOpen, setEditLogsOpen, setHeadsetOptionsOpen,
  setHistoryOpen, setPromptText, setSheetDetent, setArPlacement, setArScale, setXrDepth, setXrHands, sheetDetent,
  sourceFiles, spatialMeasure, subtitle, title, triCount, versions, viewBloom, viewBloomLabel,
  viewExposure, viewExposureAuto, viewExposureLabel, viewToneMapping, xrDepth, xrDevice,
  xrEnterLabel, xrHands, xrPhysicsCount, xrTraitsSummary, onClearMeasure, onClearSelection, onRemoveSelection,
  onReopenBridgeProject, onSetEditSpeedMode, onCloseProject, onRestoreVersion, onUndoVersion, onOpenCreateDialog,
  onOpenScriptModal, onShareLink, onCopyPrompt, onSetViewOption, onResetView, onActivateAR,
  onClearPendingImage, onSendEdit, onPickFiles, onGoToPhoneQr, onOpenOnPhone, onSetRoomPreview,
  onExportModel, onOpenUrl, onPickRobotRecordingFile, onResetRobotPose, onRestartAnimation,
  onSelectAnimationClip, onSelectVariant, onSetAnimationSpeed, onSetRobotJoint,
  onToggleAnimationLoop, onToggleAnimationPlay, onToggleRobotFrames, onUnloadRobotRecording,
}) {
  const isPluginTabActive = contextualTabVisible && activeTab === contextualTabId;
  const effectivePluginId =
    contextualTabMode === 'multi'
      ? activePluginSubTab
      : activeTab === 'plugin:robotics'
        ? 'robotics'
        : activeTab === 'plugin:animations'
          ? 'animations'
          : activeTab === 'plugin:variants'
            ? 'variants'
            : activePluginSubTab;
  return (
    <VStack className="studio-drawer-shell">
      {/* Drawer Header: status bar + 4-tab recessed segmented nav */}
      <VStack
        className={isMobile ? 'studio-drawer-header studio-drawer-header-mobile' : 'studio-drawer-header'}>
        <HStack
          className="studio-row-between studio-g-8 studio-w-full">
          <Button
            className={isMobile ? 'studio-btn studio-btn-status-pill studio-btn-status-pill-mobile' : 'studio-btn studio-btn-status-pill'}
            aria-label="Configure AI backend"
            onClick={openBackendModal}>
            <span className="studio-dot-sm" style={{color: backendDotColor}}>●</span>
            <span>{backendStatusLabel}</span>
          </Button>

          <HStack className="studio-g-4 studio-items-center">
            {isMobile && (
              <Button
                className="studio-text-action studio-text-action-icon"
                aria-label="Cycle sheet height"
                onClick={() =>
                  setSheetDetent((prev) => (prev === 'peek' ? 'half' : prev === 'half' ? 'full' : 'peek'))
                }>
                {sheetDetent === 'full' ? '▾' : '▴'}
              </Button>
            )}
            <Button
              className="studio-text-action studio-text-action-close"
              aria-label="Close drawer"
              onClick={() => {
                setDrawerOpen(false);
                setHistoryOpen(false);
                onClearSelection();
              }}>
              ×
            </Button>
          </HStack>
        </HStack>

        <HStack className="studio-seg-track studio-g-2 studio-w-full">
          <Button
            className={activeTab === 'edit' ? (isMobile || contextualTabVisible ? 'studio-btn studio-seg-item-active studio-seg-item-mobile' : 'studio-btn studio-seg-item-active') : (isMobile || contextualTabVisible ? 'studio-btn studio-seg-item studio-seg-item-mobile' : 'studio-btn studio-seg-item')}
            onClick={() => selectDrawerTab('edit')}>
            ✦ Edit
          </Button>
          <Button
            className={activeTab === 'inspect' ? (isMobile || contextualTabVisible ? 'studio-btn studio-seg-item-active studio-seg-item-mobile' : 'studio-btn studio-seg-item-active') : (isMobile || contextualTabVisible ? 'studio-btn studio-seg-item studio-seg-item-mobile' : 'studio-btn studio-seg-item')}
            onClick={() => selectDrawerTab('inspect')}>
            ⊞ Inspect
          </Button>
          <Button
            className={activeTab === 'xr' ? (isMobile || contextualTabVisible ? 'studio-btn studio-seg-item-active studio-seg-item-mobile' : 'studio-btn studio-seg-item-active') : (isMobile || contextualTabVisible ? 'studio-btn studio-seg-item studio-seg-item-mobile' : 'studio-btn studio-seg-item')}
            onClick={() => selectDrawerTab('xr')}>
            XR
          </Button>
          <Button
            className={activeTab === 'project' ? (isMobile || contextualTabVisible ? 'studio-btn studio-seg-item-active studio-seg-item-mobile' : 'studio-btn studio-seg-item-active') : (isMobile || contextualTabVisible ? 'studio-btn studio-seg-item studio-seg-item-mobile' : 'studio-btn studio-seg-item')}
            onClick={() => selectDrawerTab('project')}>
            ◫ Project
          </Button>
          {contextualTabVisible && (
            <Button
              className={activeTab === contextualTabId ? 'studio-btn studio-seg-item-active studio-seg-item-mobile' : 'studio-btn studio-seg-item studio-seg-item-mobile'}
              onClick={() => selectDrawerTab(contextualTabId)}>
              {contextualTabIcon ? contextualTabIcon + ' ' + contextualTabLabel : contextualTabLabel}
            </Button>
          )}
        </HStack>
      </VStack>

      {activeTab === 'edit' && (
        <EditTab
          activeVersionId={activeVersionId} activeVersionLabel={activeVersionLabel}
          bridgeScratchActive={bridgeScratchActive} canUndo={canUndo}
          directPendingImage={directPendingImage} editError={editError} editLogs={editLogs}
          editLogsOpen={editLogsOpen} editSpeedMode={editSpeedMode} editSteps={editSteps}
          historyItems={historyItems} historyOpen={historyOpen} isEditing={isEditing}
          promptText={promptText} reopenBridgeTitle={reopenBridgeTitle} selections={selections}
          setEditLogsOpen={setEditLogsOpen} setHistoryOpen={setHistoryOpen}
          setPromptText={setPromptText} versions={versions}
          onClearSelection={onClearSelection} onRemoveSelection={onRemoveSelection}
          onReopenBridgeProject={onReopenBridgeProject}
          onSetEditSpeedMode={onSetEditSpeedMode} onRestoreVersion={onRestoreVersion}
          onUndoVersion={onUndoVersion} onCopyPrompt={onCopyPrompt}
          onClearPendingImage={onClearPendingImage} onSendEdit={onSendEdit}
        />
      )}
      {activeTab === 'inspect' && (
        <InspectTab
          autoRotate={autoRotate} explode={explode} explodeLabel={explodeLabel}
          measureReadout={measureReadout} sectionAxis={sectionAxis} sectionCap={sectionCap}
          sectionFlipped={sectionFlipped} sectionOffset={sectionOffset}
          sectionOffsetLabel={sectionOffsetLabel} spatialMeasure={spatialMeasure} viewBloom={viewBloom}
          viewBloomLabel={viewBloomLabel} viewExposure={viewExposure}
          viewExposureAuto={viewExposureAuto} viewExposureLabel={viewExposureLabel}
          viewToneMapping={viewToneMapping} onClearMeasure={onClearMeasure}
          onSetViewOption={onSetViewOption} onResetView={onResetView}
        />
      )}
      {activeTab === 'xr' && (
        <XrTab
          arAvailable={arAvailable} arIsStill={arIsStill} arPlacement={arPlacement}
          arScale={arScale} hasModel={hasModel} headsetOptionsOpen={headsetOptionsOpen}
          modelSize={modelSize} roomBusy={roomBusy} roomPreview={roomPreview}
          setArPlacement={setArPlacement} setArScale={setArScale}
          setHeadsetOptionsOpen={setHeadsetOptionsOpen} setXrDepth={setXrDepth}
          setXrHands={setXrHands} xrDepth={xrDepth} xrDevice={xrDevice}
          xrEnterLabel={xrEnterLabel} xrHands={xrHands} xrPhysicsCount={xrPhysicsCount}
          xrTraitsSummary={xrTraitsSummary} onActivateAR={onActivateAR}
          onGoToPhoneQr={onGoToPhoneQr} onSetRoomPreview={onSetRoomPreview}
        />
      )}
      {activeTab === 'project' && (
        <ProjectTab
          canShareLink={canShareLink} checksExpanded={checksExpanded} checksItems={checksItems}
          checksOk={checksOk} checksSummary={checksSummary} compileMsLabel={compileMsLabel}
          entryFile={entryFile} extraExportsList={extraExportsList} hasChecks={hasChecks}
          hasModel={hasModel} inlineCode={inlineCode} meshCount={meshCount}
          modelBytesLabel={modelBytesLabel} modelFile={modelFile} phoneQr={phoneQr}
          phoneQrNote={phoneQrNote} phoneQrOpen={phoneQrOpen}
          primaryGlbSizeLabel={primaryGlbSizeLabel} refFiles={refFiles}
          setChecksExpanded={setChecksExpanded} sourceFiles={sourceFiles} subtitle={subtitle}
          title={title} triCount={triCount} xrDevice={xrDevice} onCloseProject={onCloseProject}
          onOpenCreateDialog={onOpenCreateDialog} onOpenOnPhone={onOpenOnPhone}
          onOpenScriptModal={onOpenScriptModal} onShareLink={onShareLink}
          onExportModel={onExportModel} onOpenUrl={onOpenUrl} onPickFiles={onPickFiles}
        />
      )}
      {isPluginTabActive && contextualTabMode === 'multi' && (
        <Box className="studio-plugin-subnav">
          <HStack className="studio-seg-track studio-g-2 studio-w-full">
            {hasRoboticsPlugin && (
              <Button
                className={
                  effectivePluginId === 'robotics'
                    ? 'studio-btn studio-seg-item-active'
                    : 'studio-btn studio-seg-item'
                }
                onClick={() => setActivePluginSubTab('robotics')}>
                ⚙ Robot
              </Button>
            )}
            {hasAnimationsPlugin && (
              <Button
                className={
                  effectivePluginId === 'animations'
                    ? 'studio-btn studio-seg-item-active'
                    : 'studio-btn studio-seg-item'
                }
                onClick={() => setActivePluginSubTab('animations')}>
                ◈ Animate
              </Button>
            )}
            {hasVariantsPlugin && (
              <Button
                className={
                  effectivePluginId === 'variants'
                    ? 'studio-btn studio-seg-item-active'
                    : 'studio-btn studio-seg-item'
                }
                onClick={() => setActivePluginSubTab('variants')}>
                ◐ Variants
              </Button>
            )}
          </HStack>
        </Box>
      )}
      {isPluginTabActive && hasRoboticsPlugin && effectivePluginId === 'robotics' && (
        <RoboticsTab
          roboticsEePose={roboticsEePose} roboticsFrameCount={roboticsFrameCount}
          roboticsFramesVisible={roboticsFramesVisible}
          roboticsHasRecording={roboticsHasRecording} roboticsJoints={roboticsJoints}
          roboticsReady={roboticsReady} roboticsRecordingBusy={roboticsRecordingBusy}
          roboticsRecordingError={roboticsRecordingError}
          roboticsRecordingSourceLabel={roboticsRecordingSourceLabel}
          roboticsRobotIds={roboticsRobotIds} roboticsSelectedLink={roboticsSelectedLink}
          roboticsSupported={roboticsSupported} roboticsTaskInstruction={roboticsTaskInstruction}
          onPickRobotRecordingFile={onPickRobotRecordingFile}
          onResetRobotPose={onResetRobotPose} onSetRobotJoint={onSetRobotJoint}
          onToggleRobotFrames={onToggleRobotFrames}
          onUnloadRobotRecording={onUnloadRobotRecording}
        />
      )}
      {isPluginTabActive && hasAnimationsPlugin && effectivePluginId === 'animations' && (
        <AnimationTab
          animationActiveIndex={animationActiveIndex}
          animationActiveName={animationActiveName}
          animationClips={animationClips}
          animationLooping={animationLooping}
          animationPlaying={animationPlaying}
          animationReady={animationReady}
          animationSpeed={animationSpeed}
          animationTimeLabel={animationTimeLabel}
          onRestartAnimation={onRestartAnimation}
          onSelectAnimationClip={onSelectAnimationClip}
          onSetAnimationSpeed={onSetAnimationSpeed}
          onToggleAnimationLoop={onToggleAnimationLoop}
          onToggleAnimationPlay={onToggleAnimationPlay}
        />
      )}
      {isPluginTabActive && hasVariantsPlugin && effectivePluginId === 'variants' && (
        <VariantsTab
          activeVariantName={activeVariantName}
          availableVariants={availableVariants}
          onSelectVariant={onSelectVariant}
        />
      )}
    </VStack>
  );
}
