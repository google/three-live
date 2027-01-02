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
export function RoboticsTab({
  roboticsEePose,
  roboticsFrameCount,
  roboticsFramesVisible,
  roboticsHasRecording,
  roboticsJoints,
  roboticsReady,
  roboticsRecordingBusy,
  roboticsRecordingError,
  roboticsRecordingSourceLabel,
  roboticsRobotIds,
  roboticsSelectedLink,
  roboticsSupported,
  roboticsTaskInstruction,
  onPickRobotRecordingFile,
  onResetRobotPose,
  onSetRobotJoint,
  onToggleRobotFrames,
  onUnloadRobotRecording,
}) {
  const robotLabel =
    roboticsRobotIds.length > 0
      ? roboticsRobotIds.join(', ')
      : 'Articulated robot';
  const jointCountLabel = 'JOINTS (' + roboticsJoints.length + ')';

  return (
    <ScrollView className="studio-scroll studio-tab-scroll">
      <VStack className="studio-tab-stack">
        {/* Card 1: Robot Header, Frame Toggle & Live FK / Link Inspector */}
        <VStack className="studio-card studio-g-8 studio-w-full">
          <HStack className="studio-row-between studio-g-6 studio-w-full">
            <VStack className="studio-grow studio-g-2 studio-min-w-0">
              <Text className="studio-section-label">ROBOTICS</Text>
              <Text className="studio-subheading studio-truncate">
                {robotLabel}
              </Text>
            </VStack>
            <HStack className="studio-g-4 studio-items-center studio-shrink-0">
              {roboticsFrameCount > 0 && (
                <Button
                  className={
                    roboticsFramesVisible
                      ? 'studio-btn studio-seg-mini-active'
                      : 'studio-btn studio-chip-btn'
                  }
                  onClick={() => onToggleRobotFrames()}>
                  {roboticsFramesVisible ? 'Frames: On' : 'Frames'}
                </Button>
              )}
              {roboticsReady && (
                <Button
                  className="studio-text-action"
                  onClick={() => onResetRobotPose()}>
                  Reset
                </Button>
              )}
            </HStack>
          </HStack>

          {!roboticsSupported && (
            <Text className="studio-caption studio-c-amber studio-wrap-text">
              Native robotics module is not linked in this build. Link
              com.google.threelive:robotics (Android) or ThreeLiveRobotics (iOS)
              for interactive posing and replay.
            </Text>
          )}

          {roboticsSupported && !roboticsReady && (
            <Text className="studio-caption-dim">
              Initializing articulated robotics kinematics…
            </Text>
          )}

          {roboticsSelectedLink && (
            <VStack className="studio-robotics-info-box studio-g-3 studio-w-full">
              <HStack className="studio-row-between studio-g-6 studio-w-full">
                <Text className="studio-micro-bold studio-c-accent">
                  SELECTED LINK
                </Text>
                {roboticsSelectedLink.robotId && (
                  <Text className="studio-micro studio-c-dim studio-truncate">
                    {roboticsSelectedLink.robotId}
                  </Text>
                )}
              </HStack>
              <Text className="studio-body-ice studio-mono studio-truncate">
                {roboticsSelectedLink.semanticId}
              </Text>
              {roboticsSelectedLink.jointLabel && (
                <Text className="studio-tabular studio-caption studio-c-slate">
                  {'Joint: ' + roboticsSelectedLink.jointLabel}
                </Text>
              )}
              {roboticsSelectedLink.framesLabel && (
                <Text className="studio-caption-dim studio-truncate">
                  {'Frames: ' + roboticsSelectedLink.framesLabel}
                </Text>
              )}
            </VStack>
          )}

          {roboticsEePose && (
            <VStack className="studio-robotics-info-box studio-g-3 studio-w-full">
              <HStack className="studio-row-between studio-g-6 studio-w-full">
                <Text className="studio-micro-bold studio-c-slate">
                  LIVE FK POSE
                </Text>
                <Text className="studio-micro studio-c-accent studio-mono studio-truncate">
                  {roboticsEePose.frameId}
                </Text>
              </HStack>
              {roboticsEePose.rosLabel && (
                <HStack className="studio-row-between studio-g-6 studio-w-full">
                  <Text className="studio-caption-dim">ROS base</Text>
                  <Text className="studio-tabular studio-mono studio-caption-bright">
                    {roboticsEePose.rosLabel}
                  </Text>
                </HStack>
              )}
              {roboticsEePose.gltfLabel && (
                <HStack className="studio-row-between studio-g-6 studio-w-full">
                  <Text className="studio-caption-dim">glTF Y-up</Text>
                  <Text className="studio-tabular studio-mono studio-caption">
                    {roboticsEePose.gltfLabel}
                  </Text>
                </HStack>
              )}
            </VStack>
          )}
        </VStack>

        {/* Card 2: Joint Sliders */}
        {roboticsReady && (
          <VStack className="studio-card studio-g-8 studio-w-full">
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-section-label">{jointCountLabel}</Text>
              <Text className="studio-caption-dim">Click links to inspect</Text>
            </HStack>

            {roboticsJoints.length === 0 ? (
              <Text className="studio-caption-dim">
                No movable joints declared in this robot.
              </Text>
            ) : (
              <VStack className="studio-g-8 studio-w-full">
                {roboticsJoints.map((j) => (
                  <VStack key={j.qualifiedId} className="studio-g-3 studio-w-full">
                    <HStack className="studio-row-between studio-g-6 studio-w-full">
                      <HStack className="studio-grow studio-g-4 studio-items-center studio-min-w-0">
                        <Text className="studio-label studio-mono studio-truncate">
                          {j.label}
                        </Text>
                        {j.isMimic && (
                          <Box className="studio-badge-muted">
                            <Text className="studio-micro studio-c-slate">
                              mimic
                            </Text>
                          </Box>
                        )}
                        {j.isGap && (
                          <Box className="studio-robotics-gap-badge">
                            <Text className="studio-micro-bold studio-c-amber">
                              {j.gapLabel}
                            </Text>
                          </Box>
                        )}
                      </HStack>
                      <Text
                        className={
                          j.isGap
                            ? 'studio-tabular studio-mono studio-caption studio-c-amber studio-nowrap'
                            : 'studio-tabular studio-mono studio-caption-bright studio-nowrap'
                        }>
                        {j.valueLabel}
                      </Text>
                    </HStack>
                    <Slider
                      min={0}
                      max={1000}
                      step={1}
                      value={j.sliderPermille}
                      disabled={j.isMimic}
                      className={
                        j.isMimic ? 'studio-slider-dim' : 'studio-slider-full'
                      }
                      aria-label={'Joint ' + j.label}
                      onInput={(e) =>
                        onSetRobotJoint(j.qualifiedId, Number(e.target.value), true)
                      }
                      onChange={(e) =>
                        onSetRobotJoint(j.qualifiedId, Number(e.target.value), false)
                      }
                    />
                  </VStack>
                ))}
              </VStack>
            )}
          </VStack>
        )}

        {/* Card 3: Recording Source (.tlrec / embedded GLB) */}
        {roboticsReady && (
          <VStack className="studio-card studio-g-8 studio-w-full">
            <HStack className="studio-row-between studio-g-6 studio-w-full">
              <Text className="studio-section-label">RECORDING</Text>
              <HStack className="studio-g-6 studio-items-center">
                {roboticsHasRecording && (
                  <Button
                    className="studio-text-action"
                    onClick={() => onUnloadRobotRecording()}>
                    Unload
                  </Button>
                )}
                <Button
                  className="studio-btn studio-chip-btn"
                  disabled={roboticsRecordingBusy}
                  onClick={() => onPickRobotRecordingFile()}>
                  {roboticsRecordingBusy ? 'Loading…' : 'Load .tlrec'}
                </Button>
              </HStack>
            </HStack>

            {roboticsHasRecording ? (
              <VStack className="studio-g-4 studio-w-full">
                <HStack className="studio-row-between studio-g-6 studio-w-full">
                  <Text className="studio-caption-bright studio-truncate">
                    {roboticsRecordingSourceLabel || 'Active recording'}
                  </Text>
                  <Box className="studio-badge">
                    <Text className="studio-micro-bold studio-c-accent">
                      Replay
                    </Text>
                  </Box>
                </HStack>
                {roboticsTaskInstruction && (
                  <Text className="studio-caption studio-c-slate studio-wrap-text">
                    {roboticsTaskInstruction}
                  </Text>
                )}
              </VStack>
            ) : (
              <Text className="studio-caption-dim studio-lh-135">
                Load a .tlrec recording file or open a robot GLB with an
                embedded recording to scrub playback.
              </Text>
            )}

            {roboticsRecordingError && (
              <Text className="studio-caption studio-c-err studio-wrap-text">
                {roboticsRecordingError}
              </Text>
            )}
          </VStack>
        )}
      </VStack>
    </ScrollView>
  );
}
