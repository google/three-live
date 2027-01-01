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
  import RealityKit
  import SwiftUI
  import ThreeLiveRobotics
  import ThreeLiveRuntime

  /// Sample SwiftUI view binding a caller-owned `ThreeLiveRoboticsController` and
  /// `XRLiveRealityKitSession` (loaded with `examples/robotics/assets/so101.glb`) to a
  /// RealityKit viewport and the optional `RobotJointControlsView` slider sheet.
  ///
  /// Holding `controller` outside the view (for example in a parent `@StateObject` or view model
  /// created once via `try ThreeLiveRoboticsController(realityKit: session, data: glbData)`)
  /// preserves the live joint pose across SwiftUI view re-evaluations.
  ///
  /// Works identically in orbit preview and live RealityKit AR (iOS `ARView` / visionOS
  /// `RealityView`): dragging sliders evaluates FK in the shared Rust core and drives RealityKit
  /// entities live. (Safari iOS AR Quick Look displays a static bind-pose USDZ preview.)
  ///
  /// Build the optional XCFramework first: `bash robotics/build.sh ios`, then add the
  /// `ThreeLiveRobotics` product from the root `Package.swift` to your Xcode project.
  @available(iOS 15.0, macOS 12.0, visionOS 1.0, *)
  @MainActor
  public struct So101RoboticsView<Viewport: View>: View {
    @ObservedObject private var controller: ThreeLiveRoboticsController
    @State private var selectedLink: RobotLinkSelection?
    private let realityKitSession: XRLiveRealityKitSession
    private let viewport: (XRLiveRealityKitSession, @escaping (Int) -> Void) -> Viewport

    public init(
      realityKitSession: XRLiveRealityKitSession,
      controller: ThreeLiveRoboticsController,
      @ViewBuilder viewport: @escaping (XRLiveRealityKitSession, @escaping (Int) -> Void) -> Viewport
    ) {
      self.realityKitSession = realityKitSession
      self.controller = controller
      self.viewport = viewport
    }

    public var body: some View {
      ZStack(alignment: .bottom) {
        viewport(realityKitSession) { tappedNodeIndex in
          selectedLink = controller.resolveLink(forNode: tappedNodeIndex)
        }
        .ignoresSafeArea()

        VStack(alignment: .leading, spacing: 8) {
          if let tip = controller.getFramePoseInRobotSpace("gripperframe") {
            Text(
              String(
                format: "gripperframe (ROS): [%.3f, %.3f, %.3f] m",
                tip.translation[0], tip.translation[1], tip.translation[2])
            )
            .font(.caption.monospacedDigit())
            .foregroundColor(.secondary)
            .padding(.horizontal, 12)
          }

          RobotJointControlsView(controller: controller, selectedLink: selectedLink)
            .frame(maxHeight: 280)
            .padding(12)
        }
      }
    }
  }
#endif
