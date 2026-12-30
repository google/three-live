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

export function InspectTab({
  autoRotate, explode, explodeLabel, measureReadout, sectionAxis, sectionCap, sectionFlipped,
  sectionOffset, sectionOffsetLabel, spatialMeasure, viewBloom, viewBloomLabel, viewExposure,
  viewExposureAuto, viewExposureLabel, viewToneMapping,
}) {
  return (
    <ScrollView
      className="studio-scroll studio-tab-scroll"
     >
      <VStack className="studio-tab-stack">
        {/* Card 1: Geometry (Measure, Section Cut, Explode) */}
        <VStack className="studio-card studio-g-12 studio-w-full">
          <Text className="studio-section-label">
            GEOMETRY
          </Text>

          {/* Measure */}
          <VStack className="studio-g-6 studio-w-full">
            <Text className="studio-label">Measure</Text>
            <HStack className="studio-seg-track studio-g-2 studio-w-full">
              <Button
                className={spatialMeasure === 'none' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'spatialMeasure', value: 'none'})}>
                Off
              </Button>
              <Button
                className={spatialMeasure === 'bounds' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'spatialMeasure', value: 'bounds'})}>
                Bounds
              </Button>
              <Button
                className={spatialMeasure === 'tape' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'spatialMeasure', value: 'tape'})}>
                Tape
              </Button>
            </HStack>
            {spatialMeasure === 'bounds' && (
              <HStack
                className="studio-card-info">
                <Text className="studio-caption">W × H × D</Text>
                <Text className="studio-tabular studio-label-strong-sky">
                  {measureReadout || 'Bounds overlay active'}
                </Text>
              </HStack>
            )}
            {spatialMeasure === 'tape' && (
              <HStack
                className="studio-card-info-sm">
                <Text className="studio-tabular studio-caption-sky studio-grow">
                  {measureReadout || 'Pick two points on the model'}
                </Text>
                <Button
                  className="studio-text-action studio-text-action-accent"
                  onClick={() => Aether.host('studio.clearMeasure')}>
                  Clear
                </Button>
              </HStack>
            )}
          </VStack>

          {/* Section Cut */}
          <VStack className="studio-g-6 studio-w-full">
            <Text className="studio-label">Section cut</Text>
            <HStack className="studio-seg-track studio-g-2 studio-w-full">
              <Button
                className={sectionAxis === 'none' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'none'})}>
                Off
              </Button>
              <Button
                className={sectionAxis === 'x' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'x'})}>
                X
              </Button>
              <Button
                className={sectionAxis === 'y' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'y'})}>
                Y
              </Button>
              <Button
                className={sectionAxis === 'z' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'sectionAxis', value: 'z'})}>
                Z
              </Button>
            </HStack>
            {sectionAxis !== 'none' && (
              <VStack className="studio-g-4 studio-w-full studio-pt-2">
                <HStack className="studio-row-between studio-w-full">
                  <Text className="studio-caption">Position</Text>
                  <HStack className="studio-g-6 studio-items-center">
                    <Text className="studio-tabular studio-caption-bright">
                      {sectionOffsetLabel}
                    </Text>
                    <Button
                      className={sectionCap === 'solid' ? 'studio-btn studio-seg-mini-active' : 'studio-btn studio-chip-btn'}
                      onClick={() =>
                        Aether.host('studio.setViewOption', {
                          key: 'sectionCap',
                          value: sectionCap === 'solid' ? 'none' : 'solid',
                        })
                      }>
                      Solid cap
                    </Button>
                    <Button
                      className={sectionFlipped ? 'studio-btn studio-seg-mini-active' : 'studio-btn studio-chip-btn'}
                      onClick={() =>
                        Aether.host('studio.setViewOption', {key: 'sectionFlip', value: !sectionFlipped})
                      }>
                      Flip ±
                    </Button>
                  </HStack>
                </HStack>
                <Slider
                  min={0}
                  max={1}
                  step={0.01}
                  value={sectionOffset}
                  aria-label="Section cut position"
                  onChange={(e) =>
                    Aether.host('studio.setViewOption', {key: 'sectionOffset', value: Number(e.target.value)})
                  }
                />
              </VStack>
            )}
          </VStack>

          {/* Explode */}
          <VStack className="studio-g-4 studio-w-full">
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-label">Explode</Text>
              <Text className="studio-tabular studio-caption">
                {explodeLabel}
              </Text>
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
        </VStack>

        {/* Card 2: Look & Camera */}
        <VStack className="studio-card studio-g-12 studio-w-full">
          <HStack className="studio-row-between studio-w-full">
            <Text className="studio-section-label">
              LOOK &amp; CAMERA
            </Text>
            <Button
              className="studio-text-action"
              onClick={() => Aether.host('studio.resetView')}>
              Reset
            </Button>
          </HStack>

          <HStack className="studio-row-between studio-w-full">
            <Text className="studio-label">Auto-rotate</Text>
            <Switch
              checked={autoRotate}
              aria-label="Auto-rotate"
              onChange={(e) =>
                Aether.host('studio.setViewOption', {key: 'autoRotate', value: Boolean(e.target.checked)})
              }
            />
          </HStack>

          <VStack className="studio-g-4 studio-w-full">
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-label">Exposure</Text>
              <HStack className="studio-g-6 studio-items-center">
                <Button
                  className={viewExposureAuto ? 'studio-btn studio-seg-mini-active' : 'studio-btn studio-seg-mini'}
                  onClick={() =>
                    Aether.host('studio.setViewOption', {key: 'exposureAuto', value: !viewExposureAuto})
                  }>
                  Auto
                </Button>
                <Text className="studio-tabular studio-caption">
                  {viewExposureLabel}
                </Text>
              </HStack>
            </HStack>
            <Slider
              min={0.4}
              max={2.5}
              step={0.05}
              value={viewExposure}
              className={viewExposureAuto ? 'studio-slider-dim' : 'studio-slider-full'}
              aria-label="Exposure"
              onChange={(e) =>
                Aether.host('studio.setViewOption', {key: 'exposure', value: Number(e.target.value)})
              }
            />
          </VStack>

          <VStack className="studio-g-4 studio-w-full">
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-label">Bloom</Text>
              <Text className="studio-tabular studio-caption">
                {viewBloomLabel}
              </Text>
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

          <VStack className="studio-g-6 studio-w-full">
            <Text className="studio-label">Tone mapping</Text>
            <HStack className="studio-seg-track studio-g-2 studio-w-full">
              <Button
                className={viewToneMapping === 'neutral' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'neutral'})}>
                Neutral
              </Button>
              <Button
                className={viewToneMapping === 'aces' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'aces'})}>
                ACES
              </Button>
              <Button
                className={viewToneMapping === 'agx' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'agx'})}>
                AgX
              </Button>
              <Button
                className={viewToneMapping === 'reinhard' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
                onClick={() => Aether.host('studio.setViewOption', {key: 'toneMapping', value: 'reinhard'})}>
                Reinhard
              </Button>
            </HStack>
          </VStack>
        </VStack>
      </VStack>
    </ScrollView>
  );
}
