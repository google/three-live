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

export function ScriptModal({
  canShareLink, compileMsLabel, entryFile, scriptModalBusy, scriptModalCode,
  scriptModalDiskChanged, scriptModalError, scriptModalIsBridge, scriptModalLoading,
  scriptModalOriginal, scriptModalPath, setScriptModalCode, setScriptModalDiskChanged,
  setScriptModalError,
}) {
  const scriptIsDirty = scriptModalCode !== scriptModalOriginal;
  return (
    <Box id="studio_script_overlay" className="studio-modal-overlay">
      <Box
        className="studio-modal-scrim"
        onClick={() => Aether.host('studio.closeScriptModal')}
      />
      <VStack id="studio_script_modal" className="studio-glass studio-script-panel">
        <HStack
          className="studio-modal-header studio-g-8 studio-p-13-16-11">
          <HStack className="studio-grow studio-g-8 studio-items-center">
            <Text
              className="studio-title-sm studio-min-w-0 studio-truncate">
              {(scriptModalPath || entryFile || 'scene.js') + (scriptIsDirty ? ' ●' : '')}
            </Text>
            {compileMsLabel && !scriptIsDirty && (
              <Box className="studio-badge-muted">
                <Text className="studio-tabular studio-micro-strong-ok">
                  {'✓ ' + compileMsLabel}
                </Text>
              </Box>
            )}
          </HStack>
          <HStack className="studio-g-6 studio-items-center">
            <Button
              id="studio_script_copy_btn"
              className="studio-btn studio-chip-btn"
              disabled={scriptModalLoading}
              onClick={() => Aether.host('studio.copyScript', {code: scriptModalCode})}>
              Copy
            </Button>
            <Button
              id="studio_script_download_btn"
              className="studio-btn studio-chip-btn"
              disabled={scriptModalLoading}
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
              className="studio-btn studio-chip-btn"
              aria-label="Close script view"
              onClick={() => Aether.host('studio.closeScriptModal')}>
              ×
            </Button>
          </HStack>
        </HStack>

        <VStack
          className="studio-drawer-shell studio-g-10 studio-p-12-16">
          {scriptModalDiskChanged && (
            <HStack
              className="studio-banner-warn-row">
              <Text className="studio-body-warn">
                File changed on disk.
              </Text>
              <HStack className="studio-g-6">
                <Button
                  className="studio-btn studio-chip-btn-active"
                  onClick={() => Aether.host('studio.reloadScriptFromDisk')}>
                  Reload
                </Button>
                <Button
                  className="studio-btn studio-chip-btn"
                  onClick={() => setScriptModalDiskChanged(false)}>
                  Keep mine
                </Button>
              </HStack>
            </HStack>
          )}

          {scriptModalLoading ? (
            <Box
              className="studio-w-full studio-flex-1 studio-flex-center">
              <Text className="studio-body-md">
                Loading script…
              </Text>
            </Box>
          ) : (
            <textarea
              id="studio_script_modal_input"
              className="studio-input studio-code-textarea studio-script-area"
              wrap="off"
              value={scriptModalCode}
              onChange={(e) => {
                setScriptModalCode(e.target.value);
                setScriptModalError('');
              }}
            />
          )}

          {scriptModalError && (
            <Box
              id="studio_script_error_banner"
              className="studio-banner-err">
              <Text className="studio-body-err-soft">
                {scriptModalError}
              </Text>
            </Box>
          )}

          <HStack className="studio-row-between studio-g-8 studio-w-full studio-shrink-0">
            <HStack className="studio-g-6 studio-items-center">
              {scriptIsDirty && (
                <Button
                  id="studio_script_revert_btn"
                  className="studio-btn studio-chip-btn"
                  onClick={() => Aether.host('studio.revertScript')}>
                  Revert
                </Button>
              )}
              {canShareLink && !scriptIsDirty && (
                <Button
                  className="studio-btn studio-chip-btn"
                  onClick={() => Aether.host('studio.shareLink')}>
                  Share link
                </Button>
              )}
            </HStack>
            <Button
              id="studio_script_recompile_btn"
              className={scriptModalBusy || scriptModalLoading || (!scriptIsDirty && !scriptModalError) ? 'studio-btn studio-btn-primary-md studio-btn-primary-md-disabled' : 'studio-btn studio-btn-primary-md'}
              disabled={scriptModalBusy || scriptModalLoading || (!scriptIsDirty && !scriptModalError)}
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
  );
}
