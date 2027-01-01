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

export function BackendModal({
  backendModalContext, backendModalNotice, backendModalOpen, backendModalTab, backendMode, bridgeAgent,
  bridgeConnected, bridgeError, bridgeHasAgent, bridgeHasAutoFrame, bridgeHasCycles,
  bridgeHasPhotoreal, bridgeLiveWatch, bridgeMcpCmd, bridgeOriginHint, bridgeSetupCmd,
  bridgeSetupOpen, bridgeSetupRunner, bridgeUrl, closeBackendModal, directApiKey,
  directEndpoint, directHasKey, directImageModel, directModel, directProvider, photoApiKey,
  photoBackendLabel, photoCanPhotoreal, photoHasKey, photoImageModel, photoProvider,
  photoSettingsOpen, reopenBridgeTitle, setBridgeSetupOpen, setDirectApiKey, setDirectEndpoint,
  setDirectImageModel, setDirectModel, setPhotoApiKey, setPhotoImageModel, setPhotoSettingsOpen,
  onCopyBridgeCommand, onConnectBridge, onReopenBridgeProject, onSaveDirectSettings,
  onSavePhotoAiSettings, onSelectBridgeRunner, onSelectDirectProvider, onSelectPhotoProvider,
  onSetBackendMode, onSetBridgeUrl,
}) {
  const activeBackendTab = backendModalTab || backendMode;
  const effectivePhotoProviderUi = photoProvider || (directProvider === 'openai' ? 'openai' : 'gemini');
  return (
    <Dialog open={backendModalOpen} onClose={closeBackendModal}>
      <VStack
        className="studio-glass studio-backend-panel"
       >
        <HStack
          className="studio-modal-header studio-p-16-18-12">
          <Text className="studio-modal-title-inherit">
            AI Backend
          </Text>
          <Button
            id="studio_backend_modal_x"
            className="studio-btn studio-chip-btn"
            aria-label="Close AI settings"
            onClick={closeBackendModal}>
            ×
          </Button>
        </HStack>

        <VStack
          className="studio-scroll studio-modal-body studio-p-14-18"
         >
        {backendModalNotice && (
          <VStack
            id="studio_backend_modal_notice"
            className="studio-banner-notice studio-g-8">
            <Text className="studio-body-warn">
              {backendModalNotice}
            </Text>
            {bridgeConnected && backendModalContext === 'edit-local-scene' && (
              <HStack className="studio-g-8 studio-wrap">
                {reopenBridgeTitle && (
                  <Button
                    id="studio_backend_reopen_bridge_btn"
                    className="studio-btn studio-chip-btn-active"
                    onClick={() => {
                      closeBackendModal();
                      onReopenBridgeProject();
                    }}>
                    {'Reopen ' + reopenBridgeTitle}
                  </Button>
                )}
                {activeBackendTab !== 'direct' && (
                  <Button
                    id="studio_backend_switch_direct_btn"
                    className="studio-btn studio-chip-btn"
                    onClick={() => onSetBackendMode('direct')}>
                    Switch to Direct API
                  </Button>
                )}
              </HStack>
            )}
          </VStack>
        )}

        <Text className="studio-caption-strong">
          AI CONNECTION
        </Text>

        <HStack className="studio-g-6 studio-wrap">
          <Button
            className={activeBackendTab === 'bridge' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
            onClick={() => onSetBackendMode('bridge')}>
            Local / Remote Bridge
          </Button>
          <Button
            className={activeBackendTab === 'direct' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
            onClick={() => onSetBackendMode('direct')}>
            Direct API
          </Button>
          <Button
            className={activeBackendTab === 'offline' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
            onClick={() => onSetBackendMode('offline')}>
            Offline
          </Button>
        </HStack>

        {activeBackendTab === 'bridge' && (
          <VStack className="studio-g-10 studio-w-full">
            <Text className="studio-body-muted">
              Connect to a local or remote Studio bridge (for example http://127.0.0.1:4310, or leave blank for same origin).
            </Text>
            <Input
              className="studio-input"
              placeholder="http://127.0.0.1:4310 (blank = same origin)"
              value={bridgeUrl}
              onChange={(e) => onSetBridgeUrl(e.target.value)}
            />
            <HStack className="studio-row-between studio-w-full">
              <Text className={bridgeConnected ? 'studio-body-ok' : 'studio-body-muted'}>
                {bridgeConnected
                  ? 'Connected (' + (bridgeAgent || (bridgeLiveWatch ? 'Live Watch' : 'no runner')) + ')'
                  : 'Not connected'}
              </Text>
              <Button
                className="studio-btn studio-btn-primary"
                onClick={() => onConnectBridge(bridgeUrl)}>
                {bridgeConnected ? 'Reconnect' : 'Connect'}
              </Button>
            </HStack>
            {bridgeConnected && (
              <HStack id="studio_bridge_capabilities" className="studio-g-6 studio-wrap studio-w-full">
                <Box
                  className={bridgeHasAgent ? 'studio-cap-pill studio-cap-pill-on' : 'studio-cap-pill'}>
                  <Text className={bridgeHasAgent ? 'studio-caption-strong-ok' : 'studio-caption-strong'}>
                    {bridgeHasAgent ? 'Edit ✓' : 'Edit —'}
                  </Text>
                </Box>
                <Box
                  className={bridgeHasPhotoreal ? 'studio-cap-pill studio-cap-pill-on' : 'studio-cap-pill'}>
                  <Text className={bridgeHasPhotoreal ? 'studio-caption-strong-ok' : 'studio-caption-strong'}>
                    {bridgeHasPhotoreal ? 'Photoreal ✓' : 'Photoreal —'}
                  </Text>
                </Box>
                <Box
                  className={bridgeHasAutoFrame ? 'studio-cap-pill studio-cap-pill-on' : 'studio-cap-pill'}>
                  <Text className={bridgeHasAutoFrame ? 'studio-caption-strong-ok' : 'studio-caption-strong'}>
                    {bridgeHasAutoFrame ? 'Auto-frame ✓' : 'Auto-frame —'}
                  </Text>
                </Box>
                <Box
                  className={bridgeHasCycles ? 'studio-cap-pill studio-cap-pill-on' : 'studio-cap-pill'}>
                  <Text className={bridgeHasCycles ? 'studio-caption-strong-ok' : 'studio-caption-strong'}>
                    {bridgeHasCycles ? 'Cycles ✓' : 'Cycles —'}
                  </Text>
                </Box>
              </HStack>
            )}
            {bridgeError && (
              <Text className="studio-body-err">
                {bridgeError}
              </Text>
            )}
            {bridgeConnected && (
              <Button
                id="studio_bridge_setup_toggle"
                className="studio-btn studio-btn-accordion"
                onClick={() => setBridgeSetupOpen((prev) => !prev)}>
                <Text className="studio-caption-strong">
                  {bridgeSetupOpen ? 'Hide runner setup ▾' : 'Setup / change runner ▸'}
                </Text>
              </Button>
            )}
            {(!bridgeConnected || bridgeSetupOpen) && (
            <VStack className="studio-g-6 studio-w-full">
              <Text className="studio-caption-strong">
                CODING AGENT RUNNER
              </Text>
              <HStack className="studio-g-4 studio-wrap">
                <Button
                  className={bridgeSetupRunner === 'antigravity' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => onSelectBridgeRunner('antigravity')}>
                  Antigravity
                </Button>
                <Button
                  className={bridgeSetupRunner === 'claude-code' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => onSelectBridgeRunner('claude-code')}>
                  Claude Code
                </Button>
                <Button
                  className={bridgeSetupRunner === 'codex' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => onSelectBridgeRunner('codex')}>
                  Codex
                </Button>
                <Button
                  className={bridgeSetupRunner === 'gemini-cli' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => onSelectBridgeRunner('gemini-cli')}>
                  Gemini CLI
                </Button>
                <Button
                  className={bridgeSetupRunner === 'watch' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => onSelectBridgeRunner('watch')}>
                  Watch / MCP
                </Button>
                <Button
                  className={bridgeSetupRunner === 'custom' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => onSelectBridgeRunner('custom')}>
                  Custom
                </Button>
              </HStack>
              <Box
                className="studio-mono studio-code-box"
               >
                <VStack className="studio-g-6 studio-w-full">
                  <Text className="studio-caption-bright">
                    {bridgeSetupCmd}
                  </Text>
                  <HStack className="studio-justify-end studio-w-full">
                    <Button
                      className="studio-btn studio-chip-btn"
                      onClick={() => onCopyBridgeCommand('bridge')}>
                      Copy command
                    </Button>
                  </HStack>
                </VStack>
              </Box>
              {bridgeSetupRunner === 'watch' && (
                <Box
                  className="studio-mono studio-code-box-soft"
                 >
                  <VStack className="studio-g-6 studio-w-full">
                    <Text className="studio-caption">
                      MCP server for an open Antigravity, Claude Code, or Codex session:
                    </Text>
                    <Text className="studio-caption-bright">
                      {bridgeMcpCmd}
                    </Text>
                    <HStack className="studio-justify-end studio-w-full">
                      <Button
                        className="studio-btn studio-chip-btn"
                        onClick={() => onCopyBridgeCommand('mcp')}>
                        Copy MCP command
                      </Button>
                    </HStack>
                  </VStack>
                </Box>
              )}
              {bridgeOriginHint && (
                <Text className="studio-caption">
                  {bridgeOriginHint}
                </Text>
              )}
            </VStack>
            )}
          </VStack>
        )}

        {activeBackendTab === 'direct' && (
          <VStack className="studio-g-8 studio-w-full">
            <Text className="studio-body-muted">
              Credentials stay in browser storage on this device and are never sent to a bridge. Edit any opened .js or .glb directly via your LLM API.
            </Text>
            <HStack className="studio-g-4 studio-wrap">
              <Button
                className={directProvider === 'gemini' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                onClick={() => onSelectDirectProvider('gemini')}>
                Gemini
              </Button>
              <Button
                className={directProvider === 'openai' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                onClick={() => onSelectDirectProvider('openai')}>
                OpenAI
              </Button>
              <Button
                className={directProvider === 'anthropic' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                onClick={() => onSelectDirectProvider('anthropic')}>
                Anthropic
              </Button>
              <Button
                className={directProvider === 'openai-compatible' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                onClick={() => onSelectDirectProvider('openai-compatible')}>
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
                directHasKey
                  ? 'API key saved (enter new key to replace)'
                  : directProvider === 'openai-compatible'
                    ? 'API key (optional for local endpoints)'
                    : 'API key (stored locally)'
              }
              value={directApiKey}
              onChange={(e) => setDirectApiKey(e.target.value)}
            />
            <HStack className="studio-justify-end studio-g-6 studio-w-full">
              {directHasKey && (
                <Button
                  className="studio-btn studio-chip-btn"
                  onClick={() => onSaveDirectSettings({clearKey: true})}>
                  Clear key
                </Button>
              )}
              <Button
                className="studio-btn studio-btn-primary"
                onClick={() => onSaveDirectSettings()}>
                Save Locally
              </Button>
            </HStack>
          </VStack>
        )}

        {activeBackendTab === 'offline' && (
          <Text className="studio-body-md">
            Offline mode requires no server or API key. Drop any .glb or .js to inspect locally, click meshes to build a target list, and use Copy Prompt to paste exact node names, hit coordinates, and camera pose into any coding agent.
          </Text>
        )}

        {/* Dedicated Photoreal Image AI section (independent of Edit pane backendMode) */}
        <VStack
          className="studio-modal-divider-section">
          <Button
            className="studio-btn studio-btn-accordion"
            onClick={() => setPhotoSettingsOpen((prev) => !prev)}>
            <Text className="studio-caption-strong">
              PHOTOREAL IMAGE AI (PHOTO PREVIEW)
            </Text>
            <Text className={photoCanPhotoreal ? 'studio-caption-ok' : 'studio-caption-dim'}>
              {(photoCanPhotoreal ? photoBackendLabel : 'Optional') + (photoSettingsOpen ? ' ▾' : ' ▸')}
            </Text>
          </Button>
          {photoSettingsOpen && (
            <VStack className="studio-g-8 studio-w-full">
              <Text className="studio-body-muted">
                Used only for Photo Preview photoreal renders — saving here keeps your Edit pane backend unchanged. Leave blank to reuse a Gemini/OpenAI Direct API key, or pass --photoreal-provider / --photoreal-cmd to your bridge.
              </Text>
              <HStack className="studio-g-4 studio-wrap">
                <Button
                  className={effectivePhotoProviderUi === 'gemini' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => onSelectPhotoProvider('gemini')}>
                  Gemini
                </Button>
                <Button
                  className={effectivePhotoProviderUi === 'openai' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => onSelectPhotoProvider('openai')}>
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
                placeholder={
                  photoHasKey
                    ? 'Image API key saved (enter new key to replace)'
                    : 'Image API key (stored locally; optional if set above)'
                }
                value={photoApiKey}
                onChange={(e) => setPhotoApiKey(e.target.value)}
              />
              <HStack className="studio-justify-end studio-g-6 studio-w-full">
                {photoHasKey && (
                  <Button
                    className="studio-btn studio-chip-btn"
                    onClick={() => onSavePhotoAiSettings({clearKey: true})}>
                    Clear key
                  </Button>
                )}
                <Button
                  className="studio-btn studio-btn-primary"
                  onClick={() => onSavePhotoAiSettings()}>
                  Save Image AI
                </Button>
              </HStack>
            </VStack>
          )}
        </VStack>
        </VStack>

        <HStack
          className="studio-modal-footer">
          <Button
            id="studio_backend_modal_done"
            className="studio-btn studio-btn-done"
            onClick={closeBackendModal}>
            Done
          </Button>
        </HStack>
      </VStack>
    </Dialog>
  );
}
