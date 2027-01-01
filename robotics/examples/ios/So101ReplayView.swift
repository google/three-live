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

#if canImport(SwiftUI) && canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
  import Foundation
  import RealityKit
  import SwiftUI
  import ThreeLiveRobotics
  import ThreeLiveRuntime

  /// Sample SwiftUI view binding a caller-owned `ThreeLiveRoboticsReplayController` and
  /// `XRLiveRealityKitSession` (loaded with `examples/robotics/assets/so101.glb` +
  /// `so101_pick_demo.tlrec` or an `--embed-into` GLB) to a RealityKit viewport and the
  /// optional `RobotReplayControlsView` gap-aware transport bar.
  ///
  /// Works identically in orbit preview and live RealityKit AR (iOS `ARView` / visionOS
  /// `RealityView`): `TimelineView(.animation(paused:))` sleeps at 0% idle GPU while paused,
  /// and jumping (`seek(toNs:)`) always produces the exact same pose & gap state as playing.
  @available(iOS 15.0, macOS 12.0, visionOS 1.0, *)
  @MainActor
  public struct So101ReplayView<Viewport: View>: View {
    private static let posixLocale = Locale(identifier: "en_US_POSIX")

    @ObservedObject private var controller: ThreeLiveRoboticsReplayController
    private let realityKitSession: XRLiveRealityKitSession
    private let viewport: (XRLiveRealityKitSession) -> Viewport

    public init(
      realityKitSession: XRLiveRealityKitSession,
      controller: ThreeLiveRoboticsReplayController,
      @ViewBuilder viewport: @escaping (XRLiveRealityKitSession) -> Viewport
    ) {
      self.realityKitSession = realityKitSession
      self.controller = controller
      self.viewport = viewport
    }

    public var body: some View {
      let st = controller.state
      ZStack(alignment: .bottom) {
        viewport(realityKitSession)
          .ignoresSafeArea()

        VStack(alignment: .leading, spacing: 8) {
          if let tip = controller.getFramePoseInRobotSpace("gripperframe") {
            let statusText: String = switch st.overallStatus {
            case .valid: "LIVE"
            case .noData: "NO DATA (bind pose)"
            case .partialGap: "PARTIAL GAP"
            case .allGap: "GAP (holding last pose)"
            }
            Text(
              String(
                format: "gripperframe (ROS): [%.3f, %.3f, %.3f] m · %@",
                locale: Self.posixLocale,
                tip.translation[0],
                tip.translation[1],
                tip.translation[2],
                statusText)
            )
            .font(.caption.monospacedDigit())
            .foregroundColor(.secondary)
            .padding(.horizontal, 12)
          }

          RobotReplayControlsView(controller: controller)
            .padding(12)
        }
      }
    }
  }
#endif
