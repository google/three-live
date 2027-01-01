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
  import Foundation
  import SwiftUI

  /// Optional SwiftUI transport bar & gap-aware segmented scrubber bound to a
  /// `ThreeLiveRoboticsReplayController`.
  ///
  /// Uses `TimelineView(.animation(paused: !state.isPlaying))` so playback consumes 0% idle
  /// CPU/GPU when paused, displays explicit gap cutouts on the timeline, auto-pauses when
  /// dragged, and surfaces an in-gap status pill whenever the playhead sits in missing data.
  @MainActor
  public struct RobotReplayControlsView: View {
    private static let speedPresets: [Double] = [0.25, 0.5, 1.0, 2.0, 4.0]
    private static let posixLocale = Locale(identifier: "en_US_POSIX")
    private static let maxVisualGapBins = 256

    @ObservedObject private var controller: ThreeLiveRoboticsReplayController
    @State private var lastTickDate: Date? = nil

    public init(controller: ThreeLiveRoboticsReplayController) {
      self.controller = controller
    }

    internal static func formatTime(_ ns: UInt64) -> String {
      let cs = (ns / 10_000_000) + ((ns % 10_000_000) >= 5_000_000 ? 1 : 0)
      let m = cs / 6000
      let s = (cs % 6000) / 100
      let f = cs % 100
      return String(format: "%02llu:%02llu.%02llu", locale: posixLocale, m, s, f)
    }

    internal static func bucketGaps(
      _ gaps: [RobotTimelineGap],
      durationNs: UInt64,
      maxBins: Int = maxVisualGapBins
    ) -> [RobotTimelineGap] {
      guard !gaps.isEmpty, durationNs > 0, gaps.count > maxBins else { return gaps }
      var bins = [UInt8](repeating: 0, count: maxBins) // 0=none, 1=partial, 2=all
      let d = Double(durationNs)
      for g in gaps {
        let lo = max(0, min(maxBins - 1, Int(floor((Double(g.startNs) / d) * Double(maxBins)))))
        let hi = max(lo, min(maxBins - 1, Int(ceil((Double(g.endNs) / d) * Double(maxBins))) - 1))
        let v: UInt8 = g.kind == .all ? 2 : 1
        for i in lo...hi where v > bins[i] {
          bins[i] = v
        }
      }
      var out: [RobotTimelineGap] = []
      var i = 0
      while i < maxBins {
        let v = bins[i]
        if v == 0 {
          i += 1
          continue
        }
        var j = i + 1
        while j < maxBins && bins[j] == v { j += 1 }
        let startNs = min(durationNs, UInt64(floor(Double(i) * d / Double(maxBins))))
        let endNs = max(startNs, min(durationNs, UInt64(ceil(Double(j) * d / Double(maxBins)))))
        out.append(RobotTimelineGap(startNs: startNs, endNs: endNs, kind: v == 2 ? .all : .partial))
        i = j
      }
      return out
    }

    private func gapLabel(_ state: RobotReplayState) -> String {
      let span: String
      if let gs = state.activeGapStartNs, let ge = state.activeGapEndNs, ge >= gs {
        span = String(format: " (%.2fs)", locale: Self.posixLocale, Double(ge - gs) / 1e9)
      } else {
        span = ""
      }
      switch state.overallStatus {
      case .partialGap: return "Partial gap\(span)"
      case .noData: return "No data\(span)"
      default: return "Data gap\(span)"
      }
    }

    public var body: some View {
      let st = controller.state
      let visualGaps = Self.bucketGaps(st.metadata.timelineGaps, durationNs: st.durationNs)
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 8) {
          Button(st.isPlaying ? "Pause" : "Play") {
            if st.isPlaying {
              controller.pause()
            } else {
              lastTickDate = Date()
              controller.play()
            }
          }
          .buttonStyle(.borderedProminent)
          .controlSize(.small)

          Text("\(Self.formatTime(st.currentTimeNs)) / \(Self.formatTime(st.durationNs))")
            .font(.caption.monospacedDigit())
            .foregroundColor(.primary)

          if st.isInGap {
            Text(gapLabel(st))
              .font(.caption2.weight(.semibold))
              .padding(.horizontal, 6)
              .padding(.vertical, 2)
              .background(Color.orange.opacity(0.22), in: Capsule())
              .foregroundColor(.orange)
          }

          Spacer()

          Menu {
            ForEach(Self.speedPresets, id: \.self) { preset in
              Button(String(format: "%.2g×", locale: Self.posixLocale, preset)) {
                controller.setSpeed(preset)
              }
            }
          } label: {
            Text(String(format: "%.2g×", locale: Self.posixLocale, st.speed))
              .font(.caption.monospacedDigit())
          }
          .controlSize(.small)

          Button(st.isLooping ? "Loop: On" : "Loop") {
            controller.setLooping(!st.isLooping)
          }
          .buttonStyle(.bordered)
          .controlSize(.small)
          .tint(st.isLooping ? .accentColor : .secondary)
        }

        // Segmented scrubber with explicit gap cutouts.
        GeometryReader { geo in
          let width = max(geo.size.width, 1)
          let dur = st.durationNs
          Canvas { ctx, size in
            let barH: CGFloat = 8
            let barY = (size.height - barH) * 0.5
            let trackRect = CGRect(x: 0, y: barY, width: size.width, height: barH)
            ctx.fill(
              Path(roundedRect: trackRect, cornerRadius: barH * 0.5),
              with: .color(Color.secondary.opacity(0.28)))

            if dur > 0 {
              let frac = min(max(Double(st.currentTimeNs) / Double(dur), 0), 1)
              if frac > 0 {
                let fillRect = CGRect(x: 0, y: barY, width: size.width * frac, height: barH)
                ctx.fill(
                  Path(roundedRect: fillRect, cornerRadius: barH * 0.5),
                  with: .color(Color.accentColor))
              }
              for gap in visualGaps {
                let left = min(max(Double(gap.startNs) / Double(dur), 0), 1) * size.width
                let right = min(max(Double(gap.endNs) / Double(dur), 0), 1) * size.width
                let w = min(max(0, size.width - left), max(3, right - left))
                if w > 0 {
                  let gapRect = CGRect(x: left, y: barY, width: w, height: barH)
                  let color =
                    gap.kind == .all ? Color.orange : Color.orange.opacity(0.6)
                  ctx.fill(Path(gapRect), with: .color(color))
                }
              }
              let thumbX = min(max(frac * size.width, 6), max(6, size.width - 6))
              let thumbRect = CGRect(x: thumbX - 6, y: size.height * 0.5 - 6, width: 12, height: 12)
              ctx.fill(
                Path(ellipseIn: thumbRect),
                with: .color(st.isInGap ? Color.orange : Color.accentColor))
            }
          }
          .contentShape(Rectangle())
          .gesture(
            DragGesture(minimumDistance: 0)
              .onChanged { value in
                guard dur > 0 else { return }
                controller.pause()
                let frac = min(max(value.location.x / width, 0), 1)
                let targetNs = UInt64((frac * Double(dur)).rounded())
                controller.seek(toNs: targetNs)
              }
          )
        }
        .frame(height: 22)
      }
      .background {
        // Hidden zero-cost animation driver active strictly while playing with non-zero duration.
        TimelineView(.animation(paused: !st.isPlaying || st.durationNs == 0)) { context in
          Color.clear
            .onChange(of: context.date) { newDate in
              if let prev = lastTickDate, controller.state.isPlaying {
                let dt = newDate.timeIntervalSince(prev)
                if dt > 0 {
                  controller.advance(dtSeconds: dt)
                }
              }
              lastTickDate = newDate
            }
        }
        .onChange(of: st.isPlaying) { playing in
          lastTickDate = playing ? Date() : nil
        }
        .onDisappear {
          lastTickDate = nil
        }
      }
      .padding(12)
      .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
    }
  }
#endif
