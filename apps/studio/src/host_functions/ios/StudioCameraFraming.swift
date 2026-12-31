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

import AetherUXSdk
import Foundation
import Security
import aether_client_core_shared

#if canImport(Compression)
  import Compression
#endif

#if canImport(UIKit)
  import UIKit
#elseif canImport(AppKit)
  import AppKit
#endif

#if canImport(Photos)
  import Photos
#endif

#if canImport(CoreGraphics)
  import CoreGraphics
#endif

#if canImport(PDFKit)
  import PDFKit
#endif

extension StudioHostRuntime {
  func frameParseAngleDeg(_ tok: String) -> Double? {
    let s = tok.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.isEmpty || s == "auto" { return nil }
    if s.hasSuffix("rad") {
      return Double(s.dropLast(3)).map { $0 * 180.0 / Double.pi }
    }
    let stripped = s.hasSuffix("deg") ? String(s.dropLast(3)) : s
    return Double(stripped)
  }

  func frameParseOrbit(_ raw: String) -> (theta: Double, phi: Double, radius: String)? {
    let parts = raw.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    guard parts.count >= 2,
      let theta = frameParseAngleDeg(parts[0]),
      let phi = frameParseAngleDeg(parts[1])
    else { return nil }
    return (theta, phi, parts.count >= 3 ? parts[2] : "auto")
  }

  func frameIsLevelOrbit(_ raw: String) -> Bool {
    guard let p = frameParseOrbit(raw) else { return false }
    return abs(p.phi - 90.0) <= 0.75
  }

  func frameParseMeters(_ tok: String) -> Double? {
    let s = tok.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.isEmpty || s == "auto" || s.hasSuffix("%") || s.hasSuffix("cm") || s.hasSuffix("mm") { return nil }
    let num = s.hasSuffix("m") ? String(s.dropLast(1)) : s
    guard !num.isEmpty, let v = Double(num), v.isFinite else { return nil }
    return v
  }

  func frameParseTargetMeters(_ raw: String) -> (x: Double, y: Double, z: Double)? {
    let parts = raw.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    guard parts.count >= 3,
      let x = frameParseMeters(parts[0]),
      let y = frameParseMeters(parts[1]),
      let z = frameParseMeters(parts[2])
    else { return nil }
    return (x, y, z)
  }

  func emitCameraAction(_ s: StateStore, _ payload: [String: Any]) {
    let rev = lock.withLock { () -> Int in
      cameraActionRev += 1
      return cameraActionRev
    }
    var copy = payload
    copy["rev"] = rev
    s.setState(key: "cameraAction", value: stringifyJson(copy))
  }

  func bookmarkStorageKey(_ s: StateStore) -> String {
    let mf = readStr(s, "modelFile", "")
    let tt = readStr(s, "title", "")
    let id = mf.isEmpty ? (tt.isEmpty ? "default" : tt) : mf
    return "bookmarks." + String(id.prefix(80))
  }

  func loadLocalSavedBookmarks(_ s: StateStore) -> [[String: Any]] {
    guard let raw = defaults.string(forKey: bookmarkStorageKey(s)), !raw.isEmpty else { return [] }
    return parseJsonArray(raw).compactMap { obj in
      guard let d = obj as? [String: Any], let n = d["name"] as? String, !n.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
      return d
    }
  }

  func nextPhotoCaptureRev(_ s: StateStore) -> Int {
    let cur = readInt(s, "photoCaptureRevision", 0)
    return lock.withLock { () -> Int in
      photoRevCounter = max(photoRevCounter, cur) + 1
      return photoRevCounter
    }
  }

  func sanitizeCameraRelayObj(_ raw: [String: Any]) -> [String: Any] {
    var out: [String: Any] = [:]
    let nav = ((raw["navigation"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if nav == "orbit" || nav == "walkthrough" || nav == "fly" { out["navigation"] = nav }
    let orbitRaw = String(((raw["orbit"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
    if !orbitRaw.isEmpty, let p = frameParseOrbit(orbitRaw) {
      let phi = max(1.0, min(179.0, p.phi))
      var r = p.radius
      if r.hasSuffix("m") {
        if let rv = Double(r.dropLast(1)), rv.isFinite {
          r = String(format: "%.3fm", locale: posixLocale, max(0.1, min(5000.0, rv)))
        } else {
          r = ""
        }
      }
      if !r.isEmpty { out["orbit"] = String(format: "%.2fdeg %.2fdeg %@", locale: posixLocale, p.theta, phi, r) }
    }
    let targetRaw = ((raw["target"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if !targetRaw.isEmpty {
      let parts = targetRaw.split(whereSeparator: { $0.isWhitespace }).map(String.init)
      if parts.count >= 3,
        let x = Double(parts[0].replacingOccurrences(of: "m", with: "", options: .caseInsensitive)),
        let y = Double(parts[1].replacingOccurrences(of: "m", with: "", options: .caseInsensitive)),
        let z = Double(parts[2].replacingOccurrences(of: "m", with: "", options: .caseInsensitive)),
        x.isFinite, y.isFinite, z.isFinite
      {
        out["target"] = String(format: "%.4fm %.4fm %.4fm", locale: posixLocale, x, y, z)
      }
    }
    if let arr = raw["eyePosition"] as? [Any], arr.count >= 3,
      let ex = (arr[0] as? NSNumber)?.doubleValue,
      let ey = (arr[1] as? NSNumber)?.doubleValue,
      let ez = (arr[2] as? NSNumber)?.doubleValue,
      ex.isFinite, ey.isFinite, ez.isFinite
    {
      out["eyePosition"] = [ex, ey, ez]
    }
    if let v = (raw["yawDeg"] as? NSNumber)?.doubleValue, v.isFinite { out["yawDeg"] = v }
    if let v = (raw["pitchDeg"] as? NSNumber)?.doubleValue, v.isFinite { out["pitchDeg"] = max(-85.0, min(85.0, v)) }
    if let v = (raw["eyeHeight"] as? NSNumber)?.doubleValue, v.isFinite { out["eyeHeight"] = max(0.4, min(4.0, v)) }
    if let v = (raw["fovDeg"] as? NSNumber)?.doubleValue, v.isFinite { out["fovDeg"] = max(18.0, min(100.0, v)) }
    if let j = raw["jump"] as? Bool { out["jump"] = j }
    return out
  }

  func parseAutoFrameJsonObj(_ obj: [String: Any]) throws -> [String: Any] {
    var out = sanitizeCameraRelayObj(obj)
    let done = jsonBool(obj["done"])
    out["done"] = done
    let crit = ((obj["critique"] as? String) ?? "")
      .components(separatedBy: .whitespacesAndNewlines)
      .filter { !$0.isEmpty }
      .joined(separator: " ")
    out["critique"] = String(crit.prefix(160))
    if !done && out["orbit"] == nil && out["target"] == nil && out["eyePosition"] == nil && out["fovDeg"] == nil {
      throw StudioError("Auto-frame response contained no camera adjustment")
    }
    return out
  }

  func applyCameraRelay(_ box: StoreBox, rawJson: String) {
    postState(box) { [self] s in
      guard let raw = parseJsonObject(rawJson) else { return }
      let cam = sanitizeCameraRelayObj(raw)
      if cam.isEmpty { return }
      s.setState(key: "viewerBookmarkName", value: "")
      let orbit = (cam["orbit"] as? String) ?? ""
      let target = (cam["target"] as? String) ?? ""
      let resetsShift =
        !orbit.isEmpty || !target.isEmpty || cam["eyePosition"] != nil || cam["pitchDeg"] != nil || cam["navigation"] != nil
      if resetsShift { s.setState(key: "cameraLensShift", value: "0") }
      let nav = (cam["navigation"] as? String) ?? readStr(s, "navigation", "orbit")
      if cam["navigation"] != nil { s.setState(key: "navigation", value: nav) }
      if !orbit.isEmpty {
        s.setState(key: "pinnedCameraOrbit", value: orbit)
        s.setState(key: "lastCameraOrbit", value: orbit)
        s.setState(key: "frameIsLevel", value: frameIsLevelOrbit(orbit) ? "true" : "false")
      }
      if !target.isEmpty { s.setState(key: "pinnedCameraTarget", value: target) }
      let relayPitch = (cam["pitchDeg"] as? NSNumber)?.doubleValue
      lock.withLock {
        if !target.isEmpty { lastCameraTarget = target }
        if let p = relayPitch, p.isFinite { lastWalkPitchDeg = p }
        else if resetsShift { lastWalkPitchDeg = .nan }
      }
      if !target.isEmpty || relayPitch != nil || resetsShift {
        var syncEv: [String: Any] = ["type": "syncCamera"]
        if !target.isEmpty {
          syncEv["hasTarget"] = true
          syncEv["target"] = target
        }
        if relayPitch != nil || resetsShift {
          syncEv["hasPitch"] = true
          if let p = relayPitch, p.isFinite {
            syncEv["pitchDeg"] = p
          } else {
            syncEv["pitchDeg"] = NSNull()
          }
        }
        emitHostEvent(syncEv)
      }
      if let fov = (cam["fovDeg"] as? NSNumber)?.doubleValue {
        s.setState(key: "maxFieldOfView", value: "100deg")
        if nav == "walkthrough" || nav == "fly" { s.setState(key: "walkFov", value: String(Int(fov.rounded()))) }
        else { s.setState(key: "fieldOfView", value: "\(fov)deg") }
      }
      if let eh = (cam["eyeHeight"] as? NSNumber)?.doubleValue { s.setState(key: "frameEyeHeight", value: String(eh)) }
      if !orbit.isEmpty || !target.isEmpty || cam["eyePosition"] != nil || cam["eyeHeight"] != nil || cam["jump"] != nil {
        var act: [String: Any] = ["jump": (cam["jump"] as? Bool) ?? true]
        if !orbit.isEmpty { act["orbit"] = orbit }
        if !target.isEmpty { act["target"] = target }
        if let ep = cam["eyePosition"] { act["eyePosition"] = ep }
        if let y = cam["yawDeg"] { act["yawDeg"] = y }
        if let p = cam["pitchDeg"] { act["pitchDeg"] = p }
        if let eh = cam["eyeHeight"] { act["eyeHeight"] = eh }
        emitCameraAction(s, act)
      }
    }
  }

  func captureSilentSnapshot(
    _ box: StoreBox,
    maxDimension: Int,
    targetAspect: Double? = nil
  ) async throws -> String {
    let rev = nextPhotoCaptureRev(box.store)
    return try await withCheckedThrowingContinuation { cont in
      lock.withLock { pendingSilentCaptures[rev] = (cont, targetAspect) }
      postState(box) { s in
        s.setState(key: "photoCaptureOptions", value: "{\"scale\":1,\"maxDimension\":\(maxDimension),\"mimeType\":\"image/png\"}")
        s.setState(key: "photoCaptureRevision", value: String(rev))
      }
      Task { [self] in
        try? await Task.sleep(nanoseconds: 12_000_000_000)
        if let (expired, _) = lock.withLock({ pendingSilentCaptures.removeValue(forKey: rev) }) {
          expired.resume(throwing: StudioError("Timed out capturing viewport frame"))
        }
      }
    }
  }

  func handleBridgeCaptureRequest(_ box: StoreBox, base: String, reqId: String, maxDim: Int) async {
    let url = apiUrl(base, "/context/capture-result/\(reqId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? reqId)")
    let bodyStr: String
    do {
      bodyStr = try await captureSilentSnapshot(box, maxDimension: maxDim)
    } catch {
      bodyStr = stringifyJson(["error": error.localizedDescription])
    }
    _ = try? await httpRequest(method: "POST", urlStr: url, headers: ["Content-Type": "application/json"], body: bodyStr.data(using: .utf8))
  }
}
