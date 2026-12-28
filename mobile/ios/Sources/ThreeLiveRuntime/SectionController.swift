/*
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import Foundation
import simd

/// Axis identifier for `SectionController` (mirrors `SectionAxis` in `three-live/src/plugins/section.ts`).
public enum SectionAxis: String, Sendable, Equatable, CaseIterable {
  case none
  case x
  case y
  case z
  case negX = "-x"
  case negY = "-y"
  case negZ = "-z"

  var axisIndex: Int {
    switch self {
    case .x, .negX: return 0
    case .y, .negY: return 1
    case .z, .negZ, .none: return 2
    }
  }

  public static func parse(_ raw: String?) -> SectionAxis? {
    let norm = (raw ?? "none")
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    let stripped = norm.hasPrefix("+") ? String(norm.dropFirst()) : norm
    if stripped.isEmpty { return .none }
    return SectionAxis(rawValue: stripped)
  }
}

/// Active section-plane state (mirrors `SectionState` in `three-live/src/plugins/section.ts`).
public struct SectionState: Sendable, Equatable {
  public var axis: SectionAxis
  public var offsetMeters: Double
  public var normalized: Double
  public var capMode: SectionCapMode
  public var capColor: String?

  public init(
    axis: SectionAxis = .none,
    offsetMeters: Double = 0,
    normalized: Double = 0.5,
    capMode: SectionCapMode = .none,
    capColor: String? = nil
  ) {
    self.axis = axis
    self.offsetMeters = offsetMeters
    self.normalized = normalized
    self.capMode = capMode
    self.capColor = capColor
  }

  /// Canonical `section-plane` attribute value (`"none"` or `"<axis>:<meters>"`).
  public var sectionPlaneAttribute: String {
    axis == .none ? "none" : String(format: "%@:%.4f", axis.rawValue, offsetMeters)
  }

  /// Canonical `section-cap` attribute value (`"solid"` or `"none"`).
  public var sectionCapAttribute: String {
    capMode.rawValue
  }
}

/// Ergonomic section-plane controller supporting explicit meters, physical units
/// (`mm`, `cm`, `m`, `ft`, `in`), and normalized `[0..1]` fractions of scene bounds
/// (cross-platform parity with `three-live/section`).
public final class SectionController {
  private var state = SectionState()
  private var boundsMin: SIMD3<Double>
  private var boundsMax: SIMD3<Double>

  /// Optional callback invoked with both the high-level `SectionState` and the
  /// parsed `ExplodedView.SectionPlaneState` for the renderer.
  public var onChange: ((SectionState, ExplodedView.SectionPlaneState) -> Void)?

  public init(
    boundsMin: SIMD3<Double> = SIMD3<Double>(-2, -2, -2),
    boundsMax: SIMD3<Double> = SIMD3<Double>(2, 2, 2)
  ) {
    self.boundsMin = boundsMin
    self.boundsMax = boundsMax
  }

  public convenience init(session: XRLiveRuntimeSession) {
    let b = session.sceneBounds
    let r = max(0.5, b.radius.isFinite ? b.radius : 2.0)
    let c = b.center
    self.init(
      boundsMin: SIMD3<Double>(c.x - r, c.y - r, c.z - r),
      boundsMax: SIMD3<Double>(c.x + r, c.y + r, c.z + r)
    )
  }

  /// Updates the scene bounds used to resolve normalized `[0..1]` section offsets.
  public func updateBounds(min: SIMD3<Double>, max: SIMD3<Double>) {
    self.boundsMin = min
    self.boundsMax = max
  }

  /// Resolves an offset string (`"1.2m"`, `"120cm"`, `"500mm"`, `"4ft"`, `"24in"`, or `"0.5"`
  /// normalized fraction) against `[min, max]`.
  public static func resolveSectionOffset(
    raw: String?,
    min: Double,
    max: Double
  ) -> (meters: Double, normalized: Double) {
    let span = Swift.max(1e-4, max - min)
    guard let raw = raw else {
      return (min + span * 0.5, 0.5)
    }
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.isEmpty {
      return (min + span * 0.5, 0.5)
    }

    let units: [(String, Double)] = [
      ("mm", 0.001),
      ("cm", 0.01),
      ("ft", 0.3048),
      ("in", 0.0254),
      ("m", 1.0),
    ]
    for (suffix, scale) in units {
      if s.hasSuffix(suffix) {
        let numPart = String(s.dropLast(suffix.count))
        if let val = Double(numPart), val.isFinite {
          let meters = val * scale
          let norm = Swift.max(0.0, Swift.min(1.0, (meters - min) / span))
          return (meters, norm)
        }
      }
    }

    if let num = Double(s), num.isFinite {
      let norm = Swift.max(0.0, Swift.min(1.0, num))
      return (min + span * norm, norm)
    }
    return (min + span * 0.5, 0.5)
  }

  /// Resolves an explicit meter value against `[min, max]`.
  public static func resolveSectionOffset(
    meters: Double,
    min: Double,
    max: Double
  ) -> (meters: Double, normalized: Double) {
    let span = Swift.max(1e-4, max - min)
    guard meters.isFinite else {
      return (min + span * 0.5, 0.5)
    }
    let norm = Swift.max(0.0, Swift.min(1.0, (meters - min) / span))
    return (meters, norm)
  }

  public func getSectionPlane() -> SectionState { state }

  /// Returns the renderer-ready `ExplodedView.SectionPlaneState`.
  public func currentPlaneState() -> ExplodedView.SectionPlaneState {
    ExplodedView.parseSectionPlane(state.sectionPlaneAttribute)
  }

  /// Sets the active section plane using an explicit meter offset (or preserves current normalized fraction).
  public func setSectionPlane(_ axis: SectionAxis, offsetMeters: Double? = nil) {
    state.axis = axis
    if axis == .none {
      state.offsetMeters = 0
    } else {
      let (lo, hi) = axisBounds(axis)
      let res =
        offsetMeters != nil
        ? Self.resolveSectionOffset(meters: offsetMeters!, min: lo, max: hi)
        : Self.resolveSectionOffset(raw: String(format: "%.4f", state.normalized), min: lo, max: hi)
      state.offsetMeters = res.meters
      state.normalized = res.normalized
    }
    onChange?(state, currentPlaneState())
  }

  /// Sets the active section plane using a unit string (`"1.2m"`, `"120cm"`) or normalized fraction (`"0.5"`).
  public func setSectionPlane(_ axis: SectionAxis, offset: String) {
    state.axis = axis
    if axis == .none {
      state.offsetMeters = 0
    } else {
      let (lo, hi) = axisBounds(axis)
      let res = Self.resolveSectionOffset(raw: offset, min: lo, max: hi)
      state.offsetMeters = res.meters
      state.normalized = res.normalized
    }
    onChange?(state, currentPlaneState())
  }

  /// Disables section clipping.
  public func clearSectionPlane() {
    setSectionPlane(.none)
  }

  /// Sets the active `section-cap` mode and optional hex `section-cap-color`.
  public func setSectionCap(_ mode: SectionCapMode, color: String? = nil) {
    state.capMode = mode
    if let color = color {
      state.capColor = SectionCapBuilder.parseSectionCapColor(color) != nil ? color.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    }
    onChange?(state, currentPlaneState())
  }

  /// Applies declarative `section-plane`, `section-axis`, `section-offset`, `section-cap`, and `section-cap-color` attributes.
  public func syncAttributes(
    sectionPlane: String? = nil,
    sectionAxis: String? = nil,
    sectionOffset: String? = nil,
    sectionCap: String? = nil,
    sectionCapColor: String? = nil
  ) {
    if let sectionCap = sectionCap {
      state.capMode = SectionCapMode.parse(sectionCap)
    }
    if let sectionCapColor = sectionCapColor {
      state.capColor =
        SectionCapBuilder.parseSectionCapColor(sectionCapColor) != nil
        ? sectionCapColor.trimmingCharacters(in: .whitespacesAndNewlines)
        : nil
    }
    let rawPlane = (sectionPlane ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let rawAxis = (sectionAxis ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

    if !rawPlane.isEmpty, rawPlane.contains(":") {
      let parts = rawPlane.split(separator: ":", maxSplits: 1).map {
        $0.trimmingCharacters(in: .whitespaces)
      }
      if parts.count == 2, let ax = SectionAxis.parse(parts[0]), ax != .none,
        let meters = Double(parts[1]), meters.isFinite
      {
        setSectionPlane(ax, offsetMeters: meters)
        return
      }
    }

    let bareRaw = rawAxis.isEmpty ? rawPlane : rawAxis
    if let ax = SectionAxis.parse(bareRaw), ax != .none {
      if let off = sectionOffset {
        setSectionPlane(ax, offset: off)
      } else {
        setSectionPlane(ax, offset: "0.5")
      }
    } else if rawPlane.isEmpty || rawPlane == "none" || rawPlane == "false" {
      clearSectionPlane()
    }
  }

  private func axisBounds(_ axis: SectionAxis) -> (Double, Double) {
    let idx = axis.axisIndex
    let lo = boundsMin[idx]
    let hi = boundsMax[idx]
    return lo.isFinite && hi.isFinite ? (lo, hi) : (-2.0, 2.0)
  }
}
