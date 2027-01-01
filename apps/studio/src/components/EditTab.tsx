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

export function EditTab({
  activeVersionId, activeVersionLabel, bridgeScratchActive, canUndo, directPendingImage, editError,
  editLogs, editLogsOpen, editSpeedMode, editSteps, historyItems, historyOpen, isEditing,
  promptText, reopenBridgeTitle, selections, setEditLogsOpen, setHistoryOpen, setPromptText,
  versions, onClearSelection, onRemoveSelection, onReopenBridgeProject, onSetEditSpeedMode,
  onRestoreVersion, onUndoVersion, onCopyPrompt, onClearPendingImage, onSendEdit,
}) {
  const historyTriggerLabel = activeVersionLabel
    ? activeVersionLabel
    : activeVersionId
      ? activeVersionId
      : '';
  const historyCountLabel = versions.length === 1 ? '1 version' : versions.length + ' versions';
  return (
    <ScrollView
      className="studio-scroll studio-tab-scroll"
     >
      <VStack className="studio-tab-stack">
        {/* Compact Click-to-Target Bar */}
        <VStack className="studio-card studio-card-compact">
          <HStack className="studio-row-between studio-w-full">
            <Text className="studio-section-label">
              {selections.length > 0 ? 'TARGET · ' + selections.length + ' SELECTED' : 'TARGET'}
            </Text>
            {selections.length > 0 && (
              <Button
                className="studio-text-action"
                onClick={() => onClearSelection()}>
                Clear
              </Button>
            )}
          </HStack>
          {selections.length === 0 ? (
            <Text className="studio-body-dim">
              Whole scene · click a mesh to target (Shift for multi)
            </Text>
          ) : (
            <HStack className="studio-g-5 studio-wrap studio-items-center">
              {selections.map((sel) => (
                <HStack
                  key={sel.mesh}
                  className="studio-selection-tag">
                  <Text className="studio-label-accent">
                    {'@' + sel.mesh}
                  </Text>
                  <Button
                    className="studio-btn studio-btn-tag-remove-accent"
                    aria-label={'Remove ' + sel.mesh}
                    onClick={() => onRemoveSelection(sel.mesh)}>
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
            className="studio-pending-image-bar">
            <Text className="studio-body-sky">
              {'Attached: ' + directPendingImage}
            </Text>
            <Button
              className="studio-btn studio-btn-tag-remove-accent"
              aria-label="Remove attached image"
              onClick={() => onClearPendingImage()}>
              ×
            </Button>
          </HStack>
        )}

        {/* Quiet notice when editing a demo/standalone scene via a connected bridge */}
        {bridgeScratchActive && (
          <HStack className="studio-pending-image-bar studio-g-8 studio-wrap studio-items-center">
            <Text className="studio-body-sky">
              Temporary copy · not saved to disk
            </Text>
            {reopenBridgeTitle && (
              <Button
                className="studio-text-action studio-text-action-accent"
                onClick={() => onReopenBridgeProject()}>
                {'Reopen ' + reopenBridgeTitle}
              </Button>
            )}
          </HStack>
        )}

        {/* Unified Prompt Composer Card */}
        <VStack className="studio-composer studio-w-full">
          <textarea
            id="studio_prompt_input"
            className="studio-textarea studio-composer-input"
            rows={4}
            wrap="soft"
            placeholder="Describe an edit to this 3D scene..."
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
          />
          <HStack
            className="studio-composer-footer">
            <HStack className="studio-seg-track studio-seg-track-sm">
              <Button
                className={editSpeedMode === 'auto' ? 'studio-btn studio-seg-mini-active' : 'studio-btn studio-seg-mini'}
                onClick={() => onSetEditSpeedMode('auto')}>
                Auto
              </Button>
              <Button
                className={editSpeedMode === 'fast' ? 'studio-btn studio-seg-mini-active' : 'studio-btn studio-seg-mini'}
                onClick={() => onSetEditSpeedMode('fast')}>
                Fast
              </Button>
              <Button
                className={editSpeedMode === 'full' ? 'studio-btn studio-seg-mini-active' : 'studio-btn studio-seg-mini'}
                onClick={() => onSetEditSpeedMode('full')}>
                Full
              </Button>
            </HStack>
            <HStack className="studio-g-4 studio-items-center">
              <Button
                className="studio-text-action studio-text-action-md"
                onClick={() => onCopyPrompt()}>
                Copy
              </Button>
              <Button
                className={isEditing ? 'studio-btn studio-btn-send studio-btn-send-busy' : 'studio-btn studio-btn-send'}
                disabled={isEditing}
                onClick={() => onSendEdit()}>
                {isEditing ? 'Running...' : 'Send ✦'}
              </Button>
            </HStack>
          </HStack>
        </VStack>

        {/* Live SSE Progress Steps & Collapsible Logs */}
        {(editSteps.length > 0 || editError || editLogs.length > 0) && (
          <VStack className="studio-card studio-g-8 studio-w-full">
            {editSteps.length > 0 && (
              <VStack className="studio-g-4 studio-w-full">
                {editSteps.map((step) => (
                  <HStack key={step.id} className="studio-g-7 studio-items-center studio-w-full">
                    <Text
                      className={step.status === 'error' ? 'studio-step-glyph studio-c-err' : step.status === 'done' ? 'studio-step-glyph studio-c-ok' : 'studio-step-glyph studio-c-cyan'}>
                      {step.status === 'done' ? '✓' : step.status === 'error' ? '✕' : '◌'}
                    </Text>
                    <Text
                      className={step.status === 'error' ? 'studio-body-err studio-grow' : step.status === 'done' ? 'studio-body studio-grow' : 'studio-body-ice studio-grow'}>
                      {step.message}
                    </Text>
                  </HStack>
                ))}
              </VStack>
            )}

            {editError && (
              <Box
                className="studio-banner-err-sm">
                <Text className="studio-body-err">
                  {editError}
                </Text>
              </Box>
            )}

            {editLogs.length > 0 && (
              <VStack className="studio-g-6 studio-w-full">
                <Button
                  className="studio-text-action studio-text-action-accordion"
                  onClick={() => setEditLogsOpen((prev) => !prev)}>
                  <Text className="studio-caption-strong">
                    {'Logs (' + editLogs.length + ')'}
                  </Text>
                  <Text className="studio-caption-dim">
                    {editLogsOpen ? '▾' : '▸'}
                  </Text>
                </Button>
                {editLogsOpen && (
                  <Box
                    className="studio-mono studio-scroll studio-logs-box"
                   >
                    <VStack className="studio-g-2">
                      {editLogs.map((line) => (
                        <Text key={line} className="studio-caption">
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
          <VStack className="studio-card studio-g-8 studio-w-full">
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-section-label">
                HISTORY
              </Text>
              <Text className="studio-tabular studio-caption-dim">
                {historyCountLabel}
              </Text>
            </HStack>
            <HStack className="studio-g-6 studio-items-center studio-w-full">
              <Button
                className="studio-btn studio-history-trigger"
                aria-label="Select history version"
                disabled={isEditing}
                onClick={() => setHistoryOpen((prev) => !prev)}>
                <Text
                  className="studio-body-bright studio-grow studio-truncate studio-text-left">
                  {historyTriggerLabel}
                </Text>
                <Text className="studio-caption">
                  {historyOpen ? '▴' : '▾'}
                </Text>
              </Button>
              {canUndo && (
                <Button
                  className="studio-btn studio-btn-subtle"
                  disabled={isEditing}
                  onClick={() => {
                    setHistoryOpen(false);
                    onUndoVersion();
                  }}>
                  ↺ Undo
                </Button>
              )}
            </HStack>
            {historyOpen && !isEditing && (
              <VStack
                className="studio-scroll studio-history-menu"
               >
                {historyItems.map((v) => (
                  <Button
                    key={v.id}
                    className={v.active ? 'studio-btn studio-list-row studio-history-item-active' : 'studio-btn studio-list-row studio-history-item'}
                    disabled={isEditing}
                    onClick={() => {
                      setHistoryOpen(false);
                      onRestoreVersion(v.id);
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
  );
}
