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
  func resolveAnthropicMaxTokens(_ model: String) -> Int {
    let m = model.lowercased()
    let range = NSRange(m.startIndex..<m.endIndex, in: m)
    if let re3 = try? NSRegularExpression(pattern: "^claude-3-(?:opus|sonnet|haiku)(?:[-@]|$)"),
      re3.firstMatch(in: m, range: range) != nil
    {
      return 4096
    }
    if let re35 = try? NSRegularExpression(pattern: "^claude-3[.-]5"),
      re35.firstMatch(in: m, range: range) != nil
    {
      return 8192
    }
    return 12000
  }

  func stripYamlFrontmatter(_ raw: String) -> String {
    guard let re = try? NSRegularExpression(pattern: "^---\\r?\\n[\\s\\S]*?\\r?\\n---\\r?\\n*") else {
      return raw.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    let range = NSRange(raw.startIndex..<raw.endIndex, in: raw)
    return re.stringByReplacingMatches(in: raw, range: range, withTemplate: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  func guessMediaMime(_ name: String) -> String {
    let low = name.lowercased()
    if low.hasSuffix(".pdf") { return "application/pdf" }
    if low.hasSuffix(".jpg") || low.hasSuffix(".jpeg") { return "image/jpeg" }
    if low.hasSuffix(".webp") { return "image/webp" }
    if low.hasSuffix(".gif") { return "image/gif" }
    return "image/png"
  }

  func promptToSlug(_ prompt: String) -> String {
    let stop: Set<String> = ["a", "an", "the", "of", "with", "in", "on", "and", "to", "for"]
    let cleaned = prompt.lowercased().replacingOccurrences(of: "[^a-z0-9\\s]+", with: " ", options: .regularExpression)
    let words = cleaned.split(whereSeparator: { $0.isWhitespace }).map(String.init).filter { !stop.contains($0) }.prefix(4)
    var slug = String(words.joined(separator: "_").prefix(28))
    while slug.hasSuffix("_") { slug.removeLast() }
    return slug.isEmpty ? "prompt_scene" : slug
  }

  func normalizeSolarMood(_ raw: String?) -> String {
    let s = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.isEmpty || s == "off" || s == "none" || s == "false" || isNumericMood(s) { return "" }
    guard s.count <= 32, let first = s.first, first >= "a", first <= "z" else { return "" }
    return s.allSatisfy { ($0 >= "a" && $0 <= "z") || ($0 >= "0" && $0 <= "9") || $0 == "_" || $0 == "-" } ? s : ""
  }

  func isNumericMood(_ raw: String?) -> Bool {
    let s = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !s.isEmpty else { return false }
    var idx = s.startIndex
    if s[idx] == "-" { idx = s.index(after: idx) }
    guard idx < s.endIndex else { return false }
    var sawDot = false
    var sawDigitBefore = false
    var sawDigitAfter = false
    while idx < s.endIndex {
      let ch = s[idx]
      if ch >= "0" && ch <= "9" {
        if sawDot { sawDigitAfter = true } else { sawDigitBefore = true }
      } else if ch == "." && !sawDot {
        sawDot = true
      } else {
        return false
      }
      idx = s.index(after: idx)
    }
    return sawDigitBefore && (!sawDot || sawDigitAfter)
  }

  func applyViewerAmbientOcclusion(_ s: StateStore, viewer: [String: Any]?) {
    let rawMode = jsonString(viewer?["ambientOcclusion"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let mode = (rawMode == "gtao" || rawMode == "bake" || rawMode == "auto" || rawMode == "off") ? rawMode : "off"
    let rawInt = viewer?["ambientOcclusionIntensity"]
    let intVal: Double?
    if let n = rawInt as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() {
      intVal = n.doubleValue.isFinite ? n.doubleValue : nil
    } else if let str = rawInt as? String, let d = Double(str.trimmingCharacters(in: .whitespacesAndNewlines)), d.isFinite {
      intVal = d
    } else {
      intVal = nil
    }
    let intensity = intVal.map { String(max(0.0, min(2.0, $0))) } ?? ""
    let rawRad = viewer?["ambientOcclusionRadius"]
    let radVal: Double?
    if let n = rawRad as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() {
      radVal = (n.doubleValue.isFinite && n.doubleValue > 0) ? n.doubleValue : nil
    } else if let str = rawRad as? String {
      let t = str.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if t.isEmpty || t == "auto" {
        radVal = nil
      } else {
        let stripped = t.hasSuffix("m") ? String(t.dropLast()) : t
        if let d = Double(stripped), d.isFinite, d > 0 {
          radVal = d
        } else {
          radVal = nil
        }
      }
    } else {
      radVal = nil
    }
    let radius = radVal.map { String(max(0.05, min(10.0, $0))) } ?? ""
    let rawQ = jsonString(viewer?["ambientOcclusionQuality"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let quality = (rawQ == "low" || rawQ == "medium" || rawQ == "high") ? rawQ : "auto"
    s.setState(key: "viewAmbientOcclusion", value: mode)
    s.setState(key: "viewAmbientOcclusionIntensity", value: intensity)
    s.setState(key: "viewAmbientOcclusionRadius", value: radius)
    s.setState(key: "viewAmbientOcclusionQuality", value: quality)
  }

  func parsePositiveDecimalBound(_ raw: Any?) -> Double? {
    if let bv = sidecarFiniteNumber(raw) {
      return bv > 0 ? bv : nil
    }
    if let bs = raw as? String {
      let s = bs.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !s.isEmpty, s.range(of: #"^(?:\d+(?:\.\d*)?|\.\d+)$"#, options: .regularExpression) != nil,
            let bv = Double(s), bv.isFinite, bv > 0
      else { return nil }
      return bv
    }
    return nil
  }

  func applyViewerExposure(_ s: StateStore, viewer: [String: Any]?) {
    guard let viewer = viewer else {
      lock.withLock { lastViewerExposure = nil }
      return
    }
    var snap: [String: Any] = [:]
    if let expStr = viewer["exposure"] as? String,
       expStr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "auto" {
      snap["exposure"] = "auto"
      s.setState(key: "viewExposureAuto", value: "true")
      s.setState(key: "viewExposureAttr", value: "auto")
      s.setState(key: "viewExposureLabel", value: "Auto")
    } else if let exp = sidecarFiniteNumber(viewer["exposure"]) {
      let clamped = max(0.0, exp)
      snap["exposure"] = clamped
      s.setState(key: "viewExposureAuto", value: "false")
      s.setState(key: "viewExposure", value: String(clamped))
      s.setState(key: "viewExposureAttr", value: String(clamped))
      s.setState(key: "viewExposureLabel", value: String(format: "%.2f", locale: posixLocale, clamped))
    }
    for (k, stateKey) in [
      ("exposureMin", "viewExposureMin"),
      ("exposureMax", "viewExposureMax"),
      ("exposureSpeed", "viewExposureSpeed"),
    ] {
      if let bv = parsePositiveDecimalBound(viewer[k]) {
        snap[k] = bv
        s.setState(key: stateKey, value: String(bv))
      } else {
        s.setState(key: stateKey, value: "")
      }
    }
    lock.withLock { lastViewerExposure = snap.isEmpty ? nil : snap }
  }

  func resetViewState(_ s: StateStore) {
    lock.withLock {
      lastViewerExposure = nil
      lastViewerSolar = nil
    }
    s.setState(key: "autoRotate", value: "false")
    s.setState(key: "viewAmbientOcclusion", value: "off")
    s.setState(key: "viewAmbientOcclusionIntensity", value: "")
    s.setState(key: "viewAmbientOcclusionRadius", value: "")
    s.setState(key: "viewAmbientOcclusionQuality", value: "auto")
    s.setState(key: "viewBloomThreshold", value: "")
    s.setState(key: "viewBloomRadius", value: "")
    s.setState(key: "viewDaylightLamps", value: "")
    s.setState(key: "viewShadowMaps", value: "")
    s.setState(key: "viewShadowMapSize", value: "")
    s.setState(key: "viewMaxActiveLocalLights", value: "")
    s.setState(key: "viewMaxLocalShadowLights", value: "")
    s.setState(key: "viewExposure", value: "1.0")
    s.setState(key: "viewExposureAuto", value: "false")
    s.setState(key: "viewExposureAttr", value: "1.0")
    s.setState(key: "viewExposureLabel", value: "1.00")
    s.setState(key: "viewExposureMin", value: "")
    s.setState(key: "viewExposureMax", value: "")
    s.setState(key: "viewExposureSpeed", value: "")
    s.setState(key: "viewToneMapping", value: "neutral")
    s.setState(key: "viewBloom", value: "0")
    s.setState(key: "viewBloomLabel", value: "0.00")
    s.setState(key: "explode", value: "0")
    s.setState(key: "explodeLabel", value: "0%")
    s.setState(key: "sectionAxis", value: "none")
    s.setState(key: "sectionOffset", value: "0.5")
    s.setState(key: "sectionOffsetLabel", value: "50%")
    s.setState(key: "sectionFlipped", value: "false")
    s.setState(key: "sectionCap", value: "solid")
    s.setState(key: "sectionPlane", value: "none")
    s.setState(key: "spatialMeasure", value: "none")
    s.setState(key: "measureReadout", value: "")
    s.setState(key: "xrDepth", value: "none")
    s.setState(key: "xrHands", value: "none")
  }

  func copyToClipboard(_ box: StoreBox, text: String, toast: String) {
    Task { @MainActor in
      #if canImport(UIKit)
        UIPasteboard.general.string = text
      #elseif canImport(AppKit)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
      #endif
    }
    showToast(box, toast)
  }

  func clearCameraState(_ s: StateStore) {
    lock.withLock {
      lastCameraTarget = ""
      sceneDefaultTarget = ""
      lastWalkPitchDeg = .nan
    }
    s.setState(key: "defaultCameraOrbit", value: "")
    s.setState(key: "defaultCameraTarget", value: "")
    s.setState(key: "defaultMinFieldOfView", value: "")
    s.setState(key: "defaultMaxFieldOfView", value: "")
    s.setState(key: "defaultFieldOfView", value: "")
    s.setState(key: "pinnedCameraOrbit", value: "")
    s.setState(key: "pinnedCameraTarget", value: "")
    s.setState(key: "minFieldOfView", value: "")
    s.setState(key: "maxFieldOfView", value: "")
    s.setState(key: "fieldOfView", value: "")
    s.setState(key: "minCameraOrbit", value: "")
    s.setState(key: "maxCameraOrbit", value: "")
  }

  func matchesRegex(_ re: NSRegularExpression, _ s: String) -> Bool {
    let range = NSRange(s.startIndex..<s.endIndex, in: s)
    return re.firstMatch(in: s, options: [], range: range) != nil
  }

  func popEventBatchLocked() -> (String, Int) {
    let maxEventBatchBytes = 180_000
    let maxSingleEventBytes = 240_000
    var parts: [String] = []
    var totalBytes = 24
    while !pendingHostEvents.isEmpty {
      let next = pendingHostEvents[0]
      let size = next.utf8.count + 2
      if size > maxSingleEventBytes {
        pendingHostEvents.removeFirst()
        continue
      }
      if !parts.isEmpty && totalBytes + size > maxEventBatchBytes { break }
      pendingHostEvents.removeFirst()
      parts.append(next)
      totalBytes += size
    }
    let more = !pendingHostEvents.isEmpty ? "true" : "false"
    return ("{\"events\":[\(parts.joined(separator: ","))],\"more\":\(more)}", parts.count)
  }

  func emitHostEvent(_ ev: [String: Any]) {
    let maxPendingHostEvents = 256
    let encoded = stringifyJson(ev)
    let isSyncCtx = (ev["type"] as? String) == "syncBridgeContext"
    let wakeup = lock.withLock { () -> (CheckedContinuation<String, Never>, String)? in
      if isSyncCtx, let last = pendingHostEvents.last,
        let lastObj = parseJsonObject(last), (lastObj["type"] as? String) == "syncBridgeContext"
      {
        return nil
      }
      while pendingHostEvents.count >= maxPendingHostEvents {
        pendingHostEvents.removeFirst()
      }
      pendingHostEvents.append(encoded)
      if let waiter = hostEventWaiter {
        let (batchJson, count) = popEventBatchLocked()
        if count > 0 {
          hostEventWaiter = nil
          return (waiter.cont, batchJson)
        }
      }
      return nil
    }
    if let (cont, batchJson) = wakeup {
      cont.resume(returning: batchJson)
    }
  }

  func parseCallArgsRaw(_ rawArgsJson: String, _ fallbackArgs: [String: String]) -> [String: Any] {
    let raw = rawArgsJson.trimmingCharacters(in: .whitespacesAndNewlines)
    if !raw.isEmpty, let obj = parseJsonObject(raw) { return obj }
    var out: [String: Any] = [:]
    for (k, v) in fallbackArgs { out[k] = v }
    return out
  }

  func parseCallArgs(_ call: HostFunctionCall) -> [String: Any] {
    parseCallArgsRaw(call.rawArgsJson, call.args)
  }

  func sanitizeSaveFilename(_ raw: String, fallback: String = "scene.js") -> String {
    let normalized = raw.replacingOccurrences(of: "\\", with: "/")
    let leaf = normalized.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? ""
    var scalars = String.UnicodeScalarView()
    for sc in leaf.unicodeScalars {
      if sc.value < 0x20 || sc.value == 0x7f { continue }
      scalars.append(sc == ":" ? "_" : sc)
    }
    let trimmed = String(scalars).trimmingCharacters(in: .whitespacesAndNewlines)
    let cleaned = String(trimmed.drop(while: { $0 == "." })).trimmingCharacters(in: .whitespacesAndNewlines)
    if cleaned.isEmpty || cleaned == "." || cleaned == ".." { return fallback }
    if cleaned.count <= 128 { return cleaned }
    if let dot = cleaned.lastIndex(of: "."), dot > cleaned.startIndex {
      let ext = String(cleaned[dot...])
      if ext.count <= 16 {
        return String(cleaned.prefix(128 - ext.count)) + ext
      }
    }
    return String(cleaned.prefix(128))
  }

  func decodeLegacyB64Json(_ raw: String) -> String {
    if raw.isEmpty { return "{\"code\":\"\"}" }
    let count = raw.utf8.count
    if count % 4 == 1 { return stringifyJson(["error": "Invalid base64url link."]) }
    for b in raw.utf8 {
      let ok = (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b == 45 || b == 95
      if !ok { return stringifyJson(["error": "Invalid base64url link."]) }
    }
    if (count * 3) / 4 > maxLinkScriptBytes { return stringifyJson(["error": "Scene exceeds 128 KB."]) }
    let rem = count % 4
    let pad = rem == 0 ? "" : String(repeating: "=", count: 4 - rem)
    let std = raw.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + pad
    guard let data = Data(base64Encoded: std), let decoded = String(data: data, encoding: .utf8) else {
      return stringifyJson(["error": "Invalid UTF-8 in shared link."])
    }
    return stringifyJson(["code": decoded])
  }

  func syncViewerCache(_ viewer: [String: Any]?) {
    guard let viewer else {
      lock.withLock {
        lastViewerMood = ""
        lastViewerSolar = nil
        lastViewerExposure = nil
        lastViewerConfigJson = nil
      }
      return
    }
    let viewerJson = stringifyJson(viewer)
    let mood = jsonString(viewer["mood"]).trimmingCharacters(in: .whitespacesAndNewlines)
    let vSolar = (viewer["solar"] as? [String: Any]).flatMap { $0.isEmpty ? nil : $0 }
    var snap: [String: Any] = [:]
    if let expStr = viewer["exposure"] as? String,
      expStr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "auto"
    {
      snap["exposure"] = "auto"
    } else if let exp = sidecarFiniteNumber(viewer["exposure"]) {
      snap["exposure"] = max(0.0, exp)
    }
    for k in ["exposureMin", "exposureMax", "exposureSpeed"] {
      if let bv = parsePositiveDecimalBound(viewer[k]) {
        snap[k] = bv
      }
    }
    let expSnap: [String: Any]? = snap.isEmpty ? nil : snap
    lock.withLock {
      lastViewerMood = mood
      lastViewerSolar = vSolar
      lastViewerExposure = expSnap
      lastViewerConfigJson = viewerJson
    }
  }

  func serializeDemosMeta(_ demos: [DemoScene]) -> [[String: Any]] {
    demos.map { d in
      [
        "id": d.id,
        "file": d.file,
        "thumb": d.thumb,
        "tag": d.tag,
        "name": d.name,
        "description": d.description,
        "aliases": d.aliases,
        "featured": d.featured,
      ]
    }
  }
}
