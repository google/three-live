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

export function TopHud({
  activeTab, appReady, createMediaBusy, drawerOpen, frameAutoBusy, hasModel, hiddenLayerCount,
  isEditing, isWide, layerFilter, layerNames, layerRows, layersOpen, leaveConfirmOpen, photoMode,
  selectDrawerTab, setDrawerOpen, setFrameOpen, setLayersOpen, setLeaveConfirmOpen, setSunOpen,
  showLayers, soloLayer, title, visibleLayerCount, onConfirmLeaveHome, onRequestHome,
  onToggleLayer, onSoloLayer, onShowAllLayers, onHideAllLayers, onSetLayerFilter,
}) {
  const allLayersVisible = hiddenLayerCount === 0;
  const allLayersHidden = layerNames.length > 0 && visibleLayerCount === 0;
  const showLayerFilter = layerNames.length >= 8;
  const leaveBusy = Boolean(isEditing || frameAutoBusy || createMediaBusy);
  const layersCountLabel =
    hiddenLayerCount > 0
      ? visibleLayerCount + '/' + layerNames.length
      : String(layerNames.length);
  return (
    <>
      {appReady && !photoMode && (
        <HStack
          id="studio_top_left_hud"
          className={drawerOpen && isWide ? 'studio-top-left-hud studio-top-bar-shifted' : 'studio-top-left-hud'}>
          {hasModel ? (
            <Button
              id="studio_brand_home_btn"
              className="studio-pill studio-interactive studio-btn studio-brand-btn studio-brand-circle"
              aria-label="Back to Studio Home"
              onClick={() => onRequestHome()}>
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
          ) : (
            <a
              id="studio_brand_link"
              href="https://google.github.io/three-live/"
              target="_self"
              className="studio-pill studio-interactive studio-btn studio-brand-btn studio-brand-circle"
              aria-label="Three-Live homepage">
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
            </a>
          )}
          {hasModel && (
            <Button
              id="studio_title_pill"
              aria-label="Open project details"
              className={drawerOpen && activeTab === 'project' ? 'studio-pill studio-interactive studio-title-pill studio-btn studio-title-pill-btn studio-title-pill-active' : 'studio-pill studio-interactive studio-title-pill studio-btn studio-title-pill-btn'}
              onClick={() => {
                if (drawerOpen && activeTab === 'project') {
                  setDrawerOpen(false);
                } else {
                  setDrawerOpen(true);
                  selectDrawerTab('project');
                }
              }}>
              <Text
                className={drawerOpen && activeTab === 'project' ? 'studio-subheading studio-grow studio-truncate studio-c-sky' : 'studio-subheading studio-grow studio-truncate'}>
                {title}
              </Text>
              <Text
                className={drawerOpen && activeTab === 'project' ? 'studio-caption studio-shrink-0 studio-c-accent' : 'studio-caption studio-shrink-0'}>
                ▾
              </Text>
            </Button>
          )}
          {showLayers && (
            <VStack
              id="studio_layers_hud"
              className="studio-interactive studio-layers-hud"
             >
          {soloLayer ? (
            <HStack
              className="studio-pill studio-layers-solo-pill"
             >
              <Button
                className="studio-btn studio-layers-solo-toggle"
                aria-label="Toggle layers popover"
                onClick={() => {
                setSunOpen(false);
                setFrameOpen(false);
                setLayersOpen((prev) => !prev);
              }}>
                <Text className="studio-micro-accent">●</Text>
                <Text
                  className="studio-subheading studio-c-accent studio-truncate studio-mw-170">
                  {'Solo: ' + soloLayer}
                </Text>
              </Button>
              <Button
                className="studio-btn studio-layers-solo-exit"
                aria-label="Exit solo layer"
                onClick={() => onSoloLayer('')}>
                ×
              </Button>
            </HStack>
          ) : (
            <Button
              className={hiddenLayerCount > 0 ? 'studio-pill studio-btn studio-layers-chip studio-layers-chip-filtered' : 'studio-pill studio-btn studio-layers-chip'}
              aria-label="Toggle layers popover"
              onClick={() => {
                setSunOpen(false);
                setFrameOpen(false);
                setLayersOpen((prev) => !prev);
              }}>
              <Text
                className={hiddenLayerCount > 0 ? 'studio-body-md-bright studio-c-ice' : 'studio-body-md-bright studio-c-bright'}>
                {hiddenLayerCount > 0 ? '● Layers' : 'Layers'}
              </Text>
              <Text
                className={hiddenLayerCount > 0 ? 'studio-caption-strong-accent' : 'studio-caption-strong'}>
                {layersCountLabel}
              </Text>
            </Button>
          )}
          {layersOpen && (
            <VStack
              className="studio-glass studio-interactive studio-layers-popover"
             >
              <HStack
                className="studio-row-between studio-w-full studio-px-2">
                <HStack className="studio-g-6 studio-items-center">
                  <Text className="studio-section-label">
                    LAYERS
                  </Text>
                  <Text className="studio-caption-dim">
                    {layersCountLabel}
                  </Text>
                </HStack>
                <HStack className="studio-g-2 studio-items-center">
                  <Button
                    className={allLayersVisible ? 'studio-text-action studio-text-action-dim' : 'studio-text-action studio-text-action-muted'}
                    disabled={allLayersVisible}
                    onClick={onShowAllLayers}>
                    Show all
                  </Button>
                  <Text className="studio-caption-slate">·</Text>
                  <Button
                    className={allLayersHidden ? 'studio-text-action studio-text-action-dim' : 'studio-text-action studio-text-action-muted'}
                    disabled={allLayersHidden}
                    onClick={onHideAllLayers}>
                    Hide all
                  </Button>
                </HStack>
              </HStack>
              {showLayerFilter && (
                <HStack className="studio-g-4 studio-items-center studio-w-full">
                  <Box className="studio-grow">
                    <Input
                      className="studio-input studio-input-filter"
                      aria-label="Filter layers"
                      placeholder="Filter layers..."
                      value={layerFilter}
                      onChange={(e) => onSetLayerFilter(e.target.value)}
                    />
                  </Box>
                  {layerFilter && (
                    <Button
                      className="studio-text-action studio-text-action-clear"
                      aria-label="Clear layer filter"
                      onClick={() => onSetLayerFilter('')}>
                      ×
                    </Button>
                  )}
                </HStack>
              )}
              <ScrollView
                className="studio-scroll studio-layers-scroll"
               >
                <VStack className="studio-g-2 studio-w-full">
                  {layerRows.map((row) => (
                    <HStack
                      key={row.name}
                      className={row.solo ? 'studio-list-row studio-layer-row studio-layer-row-solo' : 'studio-list-row studio-layer-row'}
                     >
                      <Button
                        className="studio-btn studio-layer-toggle-btn"
                        aria-label={(row.hidden ? 'Show ' : 'Hide ') + row.name}
                        onClick={() => onToggleLayer(row.name)}>
                        <Text
                          className={row.hidden ? 'studio-caption-slate' : 'studio-caption-accent'}>
                          {row.hidden ? '○' : '●'}
                        </Text>
                        <Text
                          className={row.solo ? (row.hidden ? 'studio-layer-name studio-fw-600 studio-c-dim' : 'studio-layer-name studio-fw-600') : (row.hidden ? 'studio-layer-name studio-c-dim' : 'studio-layer-name')}>
                          {row.name}
                        </Text>
                      </Button>
                      <Button
                        className={row.solo ? 'studio-btn studio-layer-solo studio-layer-solo-active' : 'studio-btn studio-layer-solo studio-layer-solo-idle'}
                        aria-label={(row.solo ? 'Exit solo ' : 'Solo ') + row.name}
                        onClick={() => onSoloLayer(row.name)}>
                        Solo
                      </Button>
                    </HStack>
                  ))}
                  {layerRows.length === 0 && layerFilter && (
                    <Text
                      className="studio-body-dim studio-p-empty">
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

      <Dialog open={leaveConfirmOpen} onClose={() => setLeaveConfirmOpen(false)} className="studio-interactive">
        <VStack className="studio-glass studio-leave-panel studio-interactive">
          <HStack className="studio-modal-header studio-p-16-18-12">
            <Text className="studio-modal-title-inherit">
              Leave this scene?
            </Text>
            <Button
              id="studio_leave_modal_x"
              className="studio-btn studio-chip-btn"
              aria-label="Stay in scene"
              onClick={() => setLeaveConfirmOpen(false)}>
              ×
            </Button>
          </HStack>
          <VStack className="studio-modal-body studio-p-14-18 studio-g-8">
            <Text className="studio-body-muted studio-lh-145 studio-wrap-text">
              {leaveBusy
                ? 'An AI operation is still running in this scene. Returning to Studio Home will cancel it.'
                : 'You have unsaved edits in ' +
                  (title || 'this scene') +
                  '. Returning to Studio Home keeps a temporary session snapshot so you can resume, or stay to export first.'}
            </Text>
          </VStack>
          <HStack className="studio-modal-footer studio-justify-end studio-g-8 studio-p-12-16">
            <Button
              id="studio_leave_stay_btn"
              className="studio-btn studio-chip-btn"
              onClick={() => setLeaveConfirmOpen(false)}>
              Stay
            </Button>
            <Button
              id="studio_leave_confirm_btn"
              className="studio-btn studio-btn-primary"
              onClick={() => onConfirmLeaveHome()}>
              Leave to Home
            </Button>
          </HStack>
        </VStack>
      </Dialog>
    </>
  );
}
