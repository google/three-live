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
  activeTab, appReady, drawerOpen, hasModel, hiddenLayerCount, layerFilter, layerNames,
  layerRows, layersOpen, photoMode, selectDrawerTab, setDrawerOpen, setFrameOpen, setLayersOpen,
  setSunOpen, showLayers, soloLayer, subtitle, title, visibleLayerCount,
}) {
  const allLayersVisible = hiddenLayerCount === 0;
  const allLayersHidden = layerNames.length > 0 && visibleLayerCount === 0;
  const showLayerFilter = layerNames.length >= 8;
  const layersCountLabel =
    hiddenLayerCount > 0
      ? visibleLayerCount + '/' + layerNames.length
      : String(layerNames.length);
  const showTitleText = subtitle ? title + ' · ' + subtitle : title;
  return (
    <>
      {appReady && !photoMode && (
        <HStack
          id="studio_top_left_hud"
          className="studio-top-left-hud">
          <Button
            id="studio_brand_link"
            className="studio-pill studio-interactive studio-btn studio-brand-btn studio-brand-circle"
            aria-label="Three-Live homepage (opens in new tab)"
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
                onClick={() => Aether.host('studio.soloLayer', {name: ''})}>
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
              className="studio-glass studio-layers-popover"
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
                    onClick={() => Aether.host('studio.showAllLayers')}>
                    Show all
                  </Button>
                  <Text className="studio-caption-slate">·</Text>
                  <Button
                    className={allLayersHidden ? 'studio-text-action studio-text-action-dim' : 'studio-text-action studio-text-action-muted'}
                    disabled={allLayersHidden}
                    onClick={() => Aether.host('studio.hideAllLayers')}>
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
                      onChange={(e) => Aether.host('studio.setLayerFilter', {query: e.target.value})}
                    />
                  </Box>
                  {layerFilter && (
                    <Button
                      className="studio-text-action studio-text-action-clear"
                      aria-label="Clear layer filter"
                      onClick={() => Aether.host('studio.setLayerFilter', {query: ''})}>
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
                        onClick={() => Aether.host('studio.toggleLayer', {name: row.name})}>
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
                        onClick={() => Aether.host('studio.soloLayer', {name: row.name})}>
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

      {/* Top-Center: Interactive Project Title Pill (shortcut to Project tab; hidden in zero state or Photo viewfinder) */}
      {appReady && !photoMode && hasModel && (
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
            {showTitleText}
          </Text>
          <Text
            className={drawerOpen && activeTab === 'project' ? 'studio-caption studio-c-accent' : 'studio-caption'}>
            ▾
          </Text>
        </Button>
      )}
    </>
  );
}
