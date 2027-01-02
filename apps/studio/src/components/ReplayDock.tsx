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

export function ReplayDock({
  drawerOpen,
  gapLabel,
  gapSegments,
  isWide,
  looping,
  playing,
  progressPct,
  speed,
  timeLabel,
  onCycleSpeed,
  onSeekPermille,
  onToggleLoop,
  onTogglePlay,
}) {
  const fillPct = (progressPct / 10).toFixed(1) + '%';
  const speedLabel = String(speed) + '×';

  const dockClass = !isWide
    ? 'studio-pill studio-interactive studio-replay-dock studio-replay-dock-mobile'
    : drawerOpen
      ? 'studio-pill studio-interactive studio-dock-shifted studio-replay-dock'
      : 'studio-pill studio-interactive studio-replay-dock';

  return (
    <Box id="studio_replay_dock" className={dockClass}>
      {isWide ? (
        <HStack className="studio-g-8 studio-items-center studio-w-full">
          <Button
            className={
              playing
                ? 'studio-btn studio-replay-play-btn studio-replay-play-btn-active'
                : 'studio-btn studio-replay-play-btn'
            }
            aria-label={playing ? 'Pause playback' : 'Play'}
            onClick={() => onTogglePlay()}>
            {playing ? '❚❚' : '▶'}
          </Button>

          <Text className="studio-tabular studio-mono studio-caption-bright studio-nowrap">
            {timeLabel}
          </Text>

          <VStack className="studio-replay-scrubber studio-grow studio-min-w-0">
            <Box className="studio-replay-gap-bar">
              <Box
                className="studio-replay-gap-fill"
                style={{width: fillPct}}
              />
              {gapSegments.map((seg, idx) => (
                <Box
                  key={idx}
                  className={
                    seg.kind === 'all'
                      ? 'studio-replay-gap-seg-all'
                      : 'studio-replay-gap-seg-partial'
                  }
                  style={{left: seg.leftPct, width: seg.widthPct}}
                />
              ))}
            </Box>
            <Slider
              min={0}
              max={1000}
              step={1}
              value={progressPct}
              aria-label="Playback scrubber"
              onInput={(e) => onSeekPermille(Number(e.target.value), true)}
              onChange={(e) => onSeekPermille(Number(e.target.value), false)}
            />
          </VStack>

          {gapLabel && (
            <Box className="studio-replay-gap-pill studio-shrink-0">
              <Text className="studio-micro-bold studio-c-amber studio-nowrap">
                {gapLabel}
              </Text>
            </Box>
          )}

          <Button
            className="studio-btn studio-pill-btn studio-tabular studio-shrink-0"
            aria-label="Cycle playback speed"
            onClick={() => onCycleSpeed()}>
            {speedLabel}
          </Button>

          <Button
            className={
              looping
                ? 'studio-btn studio-pill-btn-active studio-shrink-0'
                : 'studio-btn studio-pill-btn studio-shrink-0'
            }
            aria-label="Toggle playback loop"
            onClick={() => onToggleLoop()}>
            Loop
          </Button>
        </HStack>
      ) : (
        <VStack className="studio-g-6 studio-w-full">
          <VStack className="studio-replay-scrubber studio-w-full">
            <Box className="studio-replay-gap-bar">
              <Box
                className="studio-replay-gap-fill"
                style={{width: fillPct}}
              />
              {gapSegments.map((seg, idx) => (
                <Box
                  key={idx}
                  className={
                    seg.kind === 'all'
                      ? 'studio-replay-gap-seg-all'
                      : 'studio-replay-gap-seg-partial'
                  }
                  style={{left: seg.leftPct, width: seg.widthPct}}
                />
              ))}
            </Box>
            <Slider
              min={0}
              max={1000}
              step={1}
              value={progressPct}
              aria-label="Playback scrubber"
              onInput={(e) => onSeekPermille(Number(e.target.value), true)}
              onChange={(e) => onSeekPermille(Number(e.target.value), false)}
            />
          </VStack>
          <HStack className="studio-row-between studio-g-6 studio-items-center studio-w-full">
            <HStack className="studio-g-6 studio-items-center studio-min-w-0 studio-grow">
              <Button
                className={
                  playing
                    ? 'studio-btn studio-replay-play-btn studio-replay-play-btn-active'
                    : 'studio-btn studio-replay-play-btn'
                }
                aria-label={playing ? 'Pause playback' : 'Play'}
                onClick={() => onTogglePlay()}>
                {playing ? '❚❚' : '▶'}
              </Button>
              <Text className="studio-tabular studio-mono studio-caption-bright studio-truncate">
                {timeLabel}
              </Text>
              {gapLabel && (
                <Box className="studio-replay-gap-pill studio-min-w-0">
                  <Text className="studio-micro-bold studio-c-amber studio-truncate">
                    {gapLabel}
                  </Text>
                </Box>
              )}
            </HStack>
            <HStack className="studio-g-4 studio-items-center studio-shrink-0">
              <Button
                className="studio-btn studio-pill-btn studio-tabular studio-shrink-0"
                aria-label="Cycle playback speed"
                onClick={() => onCycleSpeed()}>
                {speedLabel}
              </Button>
              <Button
                className={
                  looping
                    ? 'studio-btn studio-pill-btn-active studio-shrink-0'
                    : 'studio-btn studio-pill-btn studio-shrink-0'
                }
                aria-label="Toggle playback loop"
                onClick={() => onToggleLoop()}>
                Loop
              </Button>
            </HStack>
          </HStack>
        </VStack>
      )}
    </Box>
  );
}
