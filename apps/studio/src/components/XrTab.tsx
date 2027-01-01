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

export function XrTab({
  arAvailable, arIsStill, arPlacement, arScale, hasModel, headsetOptionsOpen, modelSize,
  roomBusy, roomPreview, setArPlacement, setArScale, setHeadsetOptionsOpen, setXrDepth,
  setXrHands, xrDepth, xrDevice, xrEnterLabel, xrHands, xrPhysicsCount, xrTraitsSummary,
  onActivateAR, onGoToPhoneQr, onSetRoomPreview,
}) {
  return (
    <ScrollView
      className="studio-scroll studio-tab-scroll"
     >
      <VStack className="studio-tab-stack">
        {!hasModel && (
          <Text className="studio-body-muted">Open a scene to see it in your space.</Text>
        )}

        {hasModel && xrDevice !== 'desktop' && arAvailable && (
          <Button
            className="studio-btn studio-xr-primary-btn"
            onClick={() => onActivateAR()}>
            {xrDevice === 'headset' ? xrEnterLabel : 'View in AR'}
          </Button>
        )}

        {hasModel && xrDevice !== 'desktop' && !arAvailable && (
          <VStack className="studio-card studio-g-4 studio-w-full">
            <Text className="studio-label">AR is unavailable here</Text>
            <Text className="studio-caption studio-lh-145">
              {xrDevice === 'headset'
                ? 'This browser does not support WebXR sessions.'
                : 'Use Chrome on Android with Google Play Services for AR updated, or Safari on iPhone. Work profiles may block AR.'}
            </Text>
          </VStack>
        )}

        {hasModel && arIsStill && (
          <Text className="studio-body-muted studio-lh-145">
            {xrPhysicsCount > 0
              ? 'On iPhone, the web shows a still model in your room — the ' +
                xrPhysicsCount +
                (xrPhysicsCount === 1 ? ' physics body' : ' physics bodies') +
                ' here won’t animate in Safari. Open this scene in the iOS app for live physics and taps.'
              : 'On iPhone, the web shows a still model in your room. Physics and taps need the iOS app.'}
          </Text>
        )}

        {hasModel && (
          <VStack className="studio-card studio-g-10 studio-w-full">
            <Text className="studio-section-label">SCALE &amp; PLACEMENT</Text>
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-body">Real-world size</Text>
              <Text className="studio-tabular studio-caption">
                {modelSize || 'Measuring…'}
              </Text>
            </HStack>
            <Box className="studio-divider-h" />
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-body">Allow pinch to scale</Text>
              <Switch
                checked={arScale !== 'fixed'}
                aria-label="Allow pinch to scale in AR"
                onChange={(e) => setArScale(e.target.checked ? 'auto' : 'fixed')}
              />
            </HStack>
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-body">Placement</Text>
              <HStack className="studio-seg-track studio-seg-track-sm">
                <Button
                  className={
                    arPlacement === 'wall'
                      ? 'studio-btn studio-seg-mini'
                      : 'studio-btn studio-seg-mini-active'
                  }
                  onClick={() => setArPlacement('floor')}>
                  Floor
                </Button>
                <Button
                  className={
                    arPlacement === 'wall'
                      ? 'studio-btn studio-seg-mini-active'
                      : 'studio-btn studio-seg-mini'
                  }
                  onClick={() => setArPlacement('wall')}>
                  Wall
                </Button>
              </HStack>
            </HStack>
          </VStack>
        )}

        {hasModel && (
          <VStack className="studio-card studio-g-4 studio-w-full">
            <Text className="studio-section-label">IN XR</Text>
            <Text className={xrTraitsSummary ? 'studio-body studio-lh-145' : 'studio-caption studio-lh-145'}>
              {xrTraitsSummary || 'Static model — add userData.xr for physics or taps.'}
            </Text>
          </VStack>
        )}

        {hasModel && xrDevice === 'desktop' && (
          <VStack className="studio-card studio-g-6 studio-w-full">
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-label">Show in a room</Text>
              <Switch
                checked={roomPreview}
                aria-label="Show in a room at real size"
                onChange={(e) => onSetRoomPreview({on: Boolean(e.target.checked)})}
              />
            </HStack>
            <Text className="studio-caption">
              {roomBusy ? 'Loading the room…' : 'See it at real size in a reference room'}
            </Text>
          </VStack>
        )}

        {hasModel && xrDevice === 'desktop' && (
          <HStack className="studio-row-between studio-w-full studio-pt-4">
            <Button
              className="studio-text-action studio-text-action-link"
              onClick={() => onGoToPhoneQr()}>
              Test on a phone →
            </Button>
          </HStack>
        )}

        {hasModel && xrDevice === 'headset' && (
          <VStack className="studio-card studio-g-10 studio-w-full">
            <Button
              className="studio-btn studio-chip-btn studio-w-full"
              aria-expanded={headsetOptionsOpen}
              onClick={() => setHeadsetOptionsOpen(!headsetOptionsOpen)}>
              {headsetOptionsOpen ? 'Headset options ▾' : 'Headset options ▸'}
            </Button>
            {headsetOptionsOpen && (
              <VStack className="studio-g-10 studio-w-full">
                <HStack className="studio-row-between studio-w-full">
                  <Text className="studio-body">Real objects hide the model</Text>
                  <Switch
                    checked={xrDepth !== 'none'}
                    aria-label="Real objects hide the model"
                    onChange={(e) => setXrDepth(e.target.checked ? 'occlusion' : 'none')}
                  />
                </HStack>
                <HStack className="studio-row-between studio-w-full">
                  <Text className="studio-body">Hand tracking</Text>
                  <Switch
                    checked={xrHands !== 'none'}
                    aria-label="Hand tracking"
                    onChange={(e) => setXrHands(e.target.checked ? 'gestures' : 'none')}
                  />
                </HStack>
                <Text className="studio-caption">Applies the next time you enter.</Text>
              </VStack>
            )}
          </VStack>
        )}
      </VStack>
    </ScrollView>
  );
}
