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

#if canImport(SwiftUI) && !os(tvOS)
  import SwiftUI

  /// Optional SwiftUI joint-slider overlay bound to a `ThreeLiveRoboticsController`.
  /// Displays degrees for revolute/continuous joints, millimeters for prismatic joints, read-only
  /// mimic badges, Reset, and an optional selected-link readout.
  @MainActor
  public struct RobotJointControlsView: View {
    @ObservedObject private var controller: ThreeLiveRoboticsController
    private let selectedLink: RobotLinkSelection?

    public init(controller: ThreeLiveRoboticsController, selectedLink: RobotLinkSelection? = nil) {
      self.controller = controller
      self.selectedLink = selectedLink
    }

    private func formatValue(_ joint: RobotJointState) -> String {
      if joint.kind == "prismatic" {
        return String(format: "%.1f mm", joint.value * 1000.0)
      }
      return String(format: "%.1f°", joint.value * 180.0 / .pi)
    }

    public var body: some View {
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text("Joints (\(controller.joints.count))")
            .font(.headline)
          Spacer()
          Button("Reset") {
            controller.resetPose()
          }
          .buttonStyle(.bordered)
          .controlSize(.small)
        }

        if let sel = selectedLink {
          let jText = sel.joint.map { " · joint: \($0.jointId)" } ?? ""
          Text("Selected link: \(sel.link.semanticId)\(jText)")
            .font(.caption)
            .foregroundColor(.accentColor)
        }

        ScrollView {
          VStack(alignment: .leading, spacing: 6) {
            ForEach(controller.joints) { joint in
              VStack(alignment: .leading, spacing: 2) {
                HStack {
                  Text(joint.jointId)
                    .font(.caption)
                    .lineLimit(1)
                  Spacer()
                  Text(joint.mimic != nil ? "\(formatValue(joint)) (mimic)" : formatValue(joint))
                    .font(.caption.monospacedDigit())
                    .foregroundColor(.secondary)
                }
                if joint.mimic == nil {
                  let lo = joint.lower ?? -.pi
                  let hi = joint.upper ?? .pi
                  if lo.isFinite && hi.isFinite && hi > lo {
                    Slider(
                      value: Binding(
                        get: { min(max(joint.value, lo), hi) },
                        set: { controller.setJoint(joint.qualifiedId, value: $0) }
                      ),
                      in: lo...hi
                    )
                  }
                }
              }
            }
          }
        }
      }
      .padding(12)
      .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
    }
  }
#endif
