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
  arAvailable, arIsStill, hasModel, headsetOptionsOpen, modelSize, phoneQr, phoneQrNote,
  phoneQrOpen, roomBusy, roomPreview, setHeadsetOptionsOpen, setXrDepth, setXrHands, xrDepth,
  xrDevice, xrEnterLabel, xrHands,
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
            onClick={() => Aether.host('studio.activateAR')}>
            {xrDevice === 'headset' ? xrEnterLabel : 'View in AR'}
          </Button>
        )}

        {hasModel && arIsStill && (
          <Text className="studio-body-muted studio-lh-145">
            On iPhone, the web shows a still model in your room. Physics and taps need the iOS app.
          </Text>
        )}

        {hasModel && xrDevice === 'desktop' && (
          <VStack className="studio-g-10 studio-w-full">
            <Button
              className="studio-btn studio-xr-primary-btn"
              aria-expanded={phoneQrOpen}
              onClick={() => Aether.host('studio.openOnPhone')}>
              {phoneQrOpen ? 'Hide code' : 'Open on your phone'}
            </Button>
            {phoneQrOpen && (
              <VStack className="studio-card studio-g-10 studio-items-center studio-w-full">
                {phoneQr && (
                  <Image
                    src={phoneQr}
                    alt="QR code that opens this scene in Studio on your phone"
                    className="studio-qr-img"
                  />
                )}
                <Text className="studio-body studio-lh-145">{phoneQrNote}</Text>
              </VStack>
            )}
          </VStack>
        )}

        {hasModel && xrDevice === 'desktop' && (
          <VStack className="studio-card studio-g-6 studio-w-full">
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-label">Show in a room</Text>
              <Switch
                checked={roomPreview}
                aria-label="Show in a room at real size"
                onChange={(e) => Aether.host('studio.setRoomPreview', {on: Boolean(e.target.checked)})}
              />
            </HStack>
            <Text className="studio-tabular studio-caption">
              {roomBusy ? 'Loading the room…' : modelSize ? 'Real size: ' + modelSize : 'See it at real size'}
            </Text>
          </VStack>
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
