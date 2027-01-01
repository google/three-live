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

export function EmptyGallery({
  backendDotColor, backendStatusLabel, bridgeConnected, demoScenes, openBackendModal,
  reopenBridgeTitle, resumeLocalTitle, onLoadDemo, onOpenCreateDialog,
  onReopenBridgeProject, onResumeLocalScene,
}) {
  return (
    <VStack
      id="studio_zero_state"
      className="studio-glass studio-interactive studio-scroll studio-zero-state studio-zero-panel"
     >
      <HStack
        className="studio-row-between studio-g-12 studio-wrap studio-w-full">
        <VStack className="studio-g-3 studio-flex-1 studio-min-w-180">
          <Text className="studio-hero-title">
            Three-Live Studio
          </Text>
          <Text className="studio-body-md">
            Drop a .glb, .js, PDF, or image anywhere — or start below.
          </Text>
        </VStack>
        <HStack className="studio-g-8 studio-items-center studio-wrap">
          {bridgeConnected && reopenBridgeTitle && (
            <Button
              id="studio_reopen_bridge_btn"
              className="studio-btn studio-chip-pill-active"
              onClick={() => onReopenBridgeProject()}>
              {'Reopen ' + reopenBridgeTitle}
            </Button>
          )}
          {resumeLocalTitle && (
            <Button
              id="studio_resume_local_btn"
              className="studio-btn studio-chip-pill-active"
              onClick={() => onResumeLocalScene()}>
              {'Resume ' + resumeLocalTitle}
            </Button>
          )}
          <Button
            className="studio-btn studio-chip-pill"
            onClick={openBackendModal}>
            <span style={{color: backendDotColor}}>●</span>
            <span>{bridgeConnected ? backendStatusLabel : 'Connect AI →'}</span>
          </Button>
        </HStack>
      </HStack>

      <VStack
        className="studio-zero-section">
        <HStack className="studio-row-between studio-w-full">
          <Text className="studio-eyebrow">
            START OR EXPLORE
          </Text>
          <Text className="studio-mobile-only studio-caption-dim">
            Swipe →
          </Text>
        </HStack>

        <HStack
          className="studio-scroll-x studio-demo-strip studio-g-10 studio-w-full studio-items-stretch"
         >
          <Button
            id="studio_create_tile"
            className="studio-create-tile studio-tile-card"
            aria-label="Create or open a 3D scene"
            onClick={() =>
              onOpenCreateDialog({intent: 'create', tab: 'prompt'})
            }>
            <Box
              className="studio-tile-media">
              <Box
                className="studio-create-badge">
                <Text className="studio-create-plus">
                  +
                </Text>
              </Box>
            </Box>
            <VStack className="studio-tile-caption studio-items-center">
              <Text className="studio-label-strong-ice">
                Create
              </Text>
              <Text className="studio-caption studio-truncate">
                Prompt, file, JS, or image
              </Text>
            </VStack>
          </Button>

          {demoScenes.map((d) => (
            <Button
              key={d.id}
              className="studio-demo-tile studio-tile-card"
              aria-label={'Open ' + d.name + ' demo'}
              onClick={() => onLoadDemo(d.id)}>
              <Box
                className="studio-tile-thumb-wrap">
                {d.thumbUrl && (
                  <Image
                    src={d.thumbUrl}
                    alt={d.name}
                    objectFit="cover"
                    className="studio-tile-thumb"
                  />
                )}
              </Box>
              <VStack className="studio-tile-caption">
                <Text
                  className="studio-label-strong studio-truncate">
                  {d.name}
                </Text>
                <Text
                  className="studio-caption studio-truncate">
                  {d.tag || d.description}
                </Text>
              </VStack>
            </Button>
          ))}
        </HStack>
      </VStack>

      <HStack className="studio-row-between studio-g-8 studio-wrap studio-w-full studio-zero-footer">
        <HStack className="studio-items-center">
          <Text className="studio-caption-dim">
            Built with
          </Text>
          <a
            id="studio_home_aetherux_link"
            href="https://aetherux.dev/"
            target="_blank"
            rel="noopener noreferrer"
            className="studio-text-action studio-text-action-muted">
            AetherUX
          </a>
        </HStack>
        <HStack className="studio-g-6 studio-items-center studio-wrap">
          <a
            id="studio_home_website_link"
            href="https://google.github.io/three-live/"
            target="_self"
            className="studio-text-action studio-text-action-muted">
            Three-Live Home
          </a>
          <Text className="studio-caption-slate">·</Text>
          <a
            href="https://google.github.io/three-live/kits/"
            target="_self"
            className="studio-text-action studio-text-action-muted">
            Kits
          </a>
          <Text className="studio-caption-slate">·</Text>
          <a
            id="studio_home_github_link"
            href="https://github.com/google/three-live"
            target="_blank"
            rel="noopener noreferrer"
            className="studio-text-action studio-text-action-muted">
            GitHub ↗
          </a>
        </HStack>
      </HStack>
    </VStack>
  );
}
