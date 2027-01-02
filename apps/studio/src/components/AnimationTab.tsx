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

// Rendered inside Drawer (both desktop drawer and phone sheet). Never assign
// an `id` attribute to any reactive element in this component.
export function AnimationTab({
  animationActiveIndex,
  animationActiveName,
  animationClips,
  animationLooping,
  animationPlaying,
  animationReady,
  animationSpeed,
  animationTimeLabel,
  onRestartAnimation,
  onSelectAnimationClip,
  onSetAnimationSpeed,
  onToggleAnimationLoop,
  onToggleAnimationPlay,
}) {
  const clipCountLabel = 'CLIPS (' + animationClips.length + ')';

  return (
    <ScrollView className="studio-scroll studio-tab-scroll">
      <VStack className="studio-tab-stack">
        {/* Card 1: Playback Transport */}
        <VStack className="studio-card studio-g-8 studio-w-full">
          <HStack className="studio-row-between studio-g-6 studio-w-full">
            <VStack className="studio-grow studio-g-2 studio-min-w-0">
              <Text className="studio-section-label">ANIMATIONS</Text>
              <Text className="studio-subheading studio-truncate">
                {animationActiveName || 'No active clip'}
              </Text>
            </VStack>
            <Text className="studio-tabular studio-mono studio-caption-bright studio-nowrap">
              {animationTimeLabel}
            </Text>
          </HStack>

          <HStack className="studio-g-6 studio-items-center studio-w-full">
            <Button
              className={
                animationPlaying
                  ? 'studio-btn studio-seg-mini-active studio-grow'
                  : 'studio-btn studio-chip-btn studio-grow'
              }
              disabled={!animationReady}
              onClick={() => onToggleAnimationPlay()}>
              {animationPlaying ? '❚❚ Pause' : '▶ Play'}
            </Button>
            <Button
              className="studio-btn studio-chip-btn"
              disabled={!animationReady}
              onClick={() => onRestartAnimation()}>
              ↺ 00:00
            </Button>
            <Button
              className={
                animationLooping
                  ? 'studio-btn studio-seg-mini-active'
                  : 'studio-btn studio-chip-btn'
              }
              disabled={!animationReady}
              onClick={() => onToggleAnimationLoop()}>
              {animationLooping ? 'Loop: On' : 'Loop: Off'}
            </Button>
          </HStack>

          <VStack className="studio-g-4 studio-w-full">
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-caption-dim">Speed</Text>
              <Text className="studio-tabular studio-mono studio-caption-bright">
                {String(animationSpeed) + '×'}
              </Text>
            </HStack>
            <HStack className="studio-seg-track studio-g-2 studio-w-full">
              <Button
                className={
                  animationSpeed === 0.25
                    ? 'studio-btn studio-seg-item-active'
                    : 'studio-btn studio-seg-item'
                }
                disabled={!animationReady}
                onClick={() => onSetAnimationSpeed(0.25)}>
                0.25×
              </Button>
              <Button
                className={
                  animationSpeed === 0.5
                    ? 'studio-btn studio-seg-item-active'
                    : 'studio-btn studio-seg-item'
                }
                disabled={!animationReady}
                onClick={() => onSetAnimationSpeed(0.5)}>
                0.5×
              </Button>
              <Button
                className={
                  animationSpeed === 1
                    ? 'studio-btn studio-seg-item-active'
                    : 'studio-btn studio-seg-item'
                }
                disabled={!animationReady}
                onClick={() => onSetAnimationSpeed(1)}>
                1×
              </Button>
              <Button
                className={
                  animationSpeed === 2
                    ? 'studio-btn studio-seg-item-active'
                    : 'studio-btn studio-seg-item'
                }
                disabled={!animationReady}
                onClick={() => onSetAnimationSpeed(2)}>
                2×
              </Button>
            </HStack>
          </VStack>
        </VStack>

        {/* Card 2: Clip Selector */}
        <VStack className="studio-card studio-g-8 studio-w-full">
          <HStack className="studio-row-between studio-w-full">
            <Text className="studio-section-label">{clipCountLabel}</Text>
            <Text className="studio-caption-dim">Tap to switch</Text>
          </HStack>

          {animationClips.length === 0 ? (
            <Text className="studio-caption-dim">
              {animationReady ? 'No clips available' : 'Loading animation clips…'}
            </Text>
          ) : (
            <VStack className="studio-g-6 studio-w-full">
              {animationClips.map((c) => {
                const isActive = c.index === animationActiveIndex;
                return (
                  <Button
                    key={c.index}
                    className={
                      isActive
                        ? 'studio-btn studio-plugin-list-item-active studio-w-full'
                        : 'studio-btn studio-plugin-list-item studio-w-full'
                    }
                    disabled={!animationReady}
                    onClick={() => onSelectAnimationClip(c.index)}>
                    <HStack className="studio-row-between studio-g-6 studio-items-center studio-w-full">
                      <Text className="studio-label studio-truncate">
                        {c.name}
                      </Text>
                      <Text className="studio-tabular studio-mono studio-caption-dim studio-nowrap">
                        {c.durationLabel}
                      </Text>
                    </HStack>
                  </Button>
                );
              })}
            </VStack>
          )}
        </VStack>
      </VStack>
    </ScrollView>
  );
}
