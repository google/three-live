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

  func frameLevelOrbit(_ raw: String) -> String {
    let p = frameParseOrbit(raw)
    let theta = p?.theta ?? 0.0
    let radius = p?.radius ?? "auto"
    return String(format: "%.2fdeg 90deg %@", locale: posixLocale, theta, radius)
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

  func frameTiltToLensShift(pitchDeg: Double, fovDeg: Double, existingShift: Double = 0.0) -> (shift: Double, absorbedDeltaDeg: Double) {
    let maxShift = 0.35
    let s0 = existingShift.isFinite ? max(-maxShift, min(maxShift, existingShift)) : 0.0
    guard pitchDeg.isFinite else { return (s0 == 0.0 ? 0.0 : s0, 0.0) }
    let pitch = max(-85.0, min(85.0, pitchDeg))
    if abs(pitch) <= 0.75 { return (s0 == 0.0 ? 0.0 : s0, 0.0) }
    let fov = (fovDeg.isFinite && fovDeg > 0.0) ? max(12.0, min(110.0, fovDeg)) : 30.0
    let denom = 2.0 * tan(fov * Double.pi / 360.0)
    let basePitchRad = atan(s0 * denom)
    let totalPitchDeg = max(-85.0, min(85.0, pitch + basePitchRad * 180.0 / Double.pi))
    let rawShift = tan(totalPitchDeg * Double.pi / 180.0) / denom
    var shift = max(-maxShift, min(maxShift, rawShift))
    if abs(shift) <= 1e-4 { shift = 0.0 }
    shift = (shift * 10000.0).rounded() / 10000.0
    if shift == 0.0 { shift = 0.0 }
    let newPitchRad = atan(shift * denom)
    let absorbedDeltaDeg = (newPitchRad - basePitchRad) * 180.0 / Double.pi
    return (shift, absorbedDeltaDeg)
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

  func mergeBookmarkNameList(sceneList: [String], savedList: [[String: Any]]) -> [String] {
    var out: [String] = []
    var seen: Set<String> = []
    for r in sceneList {
      let s = r.trimmingCharacters(in: .whitespacesAndNewlines)
      let k = s.lowercased()
      if !s.isEmpty && seen.insert(k).inserted { out.append(s) }
    }
    for d in savedList {
      let s = ((d["name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let k = s.lowercased()
      if !s.isEmpty && seen.insert(k).inserted { out.append(s) }
    }
    return out
  }

  func syncBookmarkState(_ s: StateStore, sceneList: [String], savedList: [[String: Any]]) {
    let merged = lock.withLock { () -> [String] in
      sceneBookmarkNames = sceneList
      savedBookmarks = savedList
      return mergeBookmarkNameList(sceneList: sceneList, savedList: savedList)
    }
    s.setState(key: "hasBookmarks", value: merged.isEmpty ? "false" : "true")
    s.setState(key: "bookmarkNames", value: stringifyJson(merged))
    s.setState(key: "savedBookmarkCount", value: String(savedList.count))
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

  func parseAutoFrameText(_ raw: String) throws -> [String: Any] {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if let fenced = firstCapture(jsonFenceRegex, in: s) { s = fenced.trimmingCharacters(in: .whitespacesAndNewlines) }
    if let first = s.firstIndex(of: "{"), let last = s.lastIndex(of: "}"), first < last {
      s = String(s[first...last])
    }
    guard let obj = parseJsonObject(s) else { throw StudioError("Auto-frame model returned invalid JSON") }
    return try parseAutoFrameJsonObj(obj)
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

  func fetchAutoFrameSceneSummaryJson(_ box: StoreBox) async -> String {
    if isBridgeProjectActive(box.store) {
      let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
      if let (code, text) = try? await httpRequest(method: "GET", urlStr: apiUrl(base, "/project/scene-summary")),
        (200...299).contains(code),
        let obj = parseJsonObject(text),
        jsonBool(obj["ok"])
      {
        return stringifyJson(["bounds": obj["bounds"] ?? NSNull(), "items": obj["items"] ?? []])
      }
    }
    let layers = parseStringArray(readStr(box.store, "layerNames", "[]")).prefix(64).map { ["name": $0] }
    return stringifyJson(["bounds": NSNull(), "items": layers])
  }

  func callDirectVisionAutoFrame(_ box: StoreBox, imageBase64: String, mimeType: String, userText: String) async throws -> String {
    let store = box.store
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let def = providerDefault(for: provider)
    let rawEndpoint = readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let endpoint = rawEndpoint.isEmpty ? def.endpoint : rawEndpoint
    let rawModel = readStr(store, "directModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let model = rawModel.isEmpty ? def.model : rawModel
    let key = readStr(store, "directApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard isAllowedDirectEndpoint(endpoint) else { throw StudioError("Endpoint must be https:// or http://localhost") }
    if provider == "anthropic" {
      var headers = ["Content-Type": "application/json", "anthropic-version": "2023-06-01"]
      if !key.isEmpty { headers["x-api-key"] = key }
      let body: [String: Any] = [
        "model": model.isEmpty ? "claude-sonnet-4-20250514" : model,
        "max_tokens": 512,
        "system": autoFrameSystemPrompt,
        "messages": [[
          "role": "user",
          "content": [
            ["type": "image", "source": ["type": "base64", "media_type": mimeType, "data": imageBase64]],
            ["type": "text", "text": userText],
          ],
        ]],
      ]
      let (code, text) = try await httpRequest(method: "POST", urlStr: endpoint, headers: headers, body: try JSONSerialization.data(withJSONObject: body))
      guard (200..<300).contains(code) else { throw StudioError("Anthropic HTTP \(code): \(String(text.prefix(200)))") }
      let blocks = (parseJsonObject(text)?["content"] as? [Any]) ?? []
      return blocks.compactMap { b -> String? in
        guard let obj = b as? [String: Any], (obj["type"] as? String) == "text" else { return nil }
        return obj["text"] as? String
      }.joined()
    }
    var headers = ["Content-Type": "application/json"]
    if !key.isEmpty { headers["Authorization"] = "Bearer \(key)" }
    var body: [String: Any] = [
      "temperature": 0.2,
      "stream": false,
      "messages": [
        ["role": "system", "content": autoFrameSystemPrompt],
        [
          "role": "user",
          "content": [
            ["type": "text", "text": userText],
            ["type": "image_url", "image_url": ["url": "data:\(mimeType);base64,\(imageBase64)"]],
          ],
        ],
      ],
    ]
    if !model.isEmpty { body["model"] = model }
    let (code, text) = try await httpRequest(method: "POST", urlStr: endpoint, headers: headers, body: try JSONSerialization.data(withJSONObject: body))
    guard (200..<300).contains(code) else { throw StudioError("LLM HTTP \(code): \(String(text.prefix(200)))") }
    let first = ((parseJsonObject(text)?["choices"] as? [Any])?.first) as? [String: Any]
    return jsonString((first?["message"] as? [String: Any])?["content"])
  }
}
