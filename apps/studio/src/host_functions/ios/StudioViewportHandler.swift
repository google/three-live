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
import aether_client_core_shared

#if canImport(UIKit)
  import UIKit
#elseif canImport(AppKit)
  import AppKit
#endif

private let metersTokenPattern = try! NSRegularExpression(
  pattern: "^(-?(?:\\d+(?:\\.\\d*)?|\\.\\d+))(m|cm|mm)?$",
  options: [.caseInsensitive]
)

extension StudioHostRuntime {
  func isValidTargetMeters(_ raw: String) -> Bool {
    let parts = raw.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    guard parts.count >= 3 else { return false }
    for i in 0..<3 {
      let s = parts[i]
      let ns = s as NSString
      guard let m = metersTokenPattern.firstMatch(in: s, options: [], range: NSRange(location: 0, length: ns.length)),
        m.numberOfRanges > 1,
        let v = Double(ns.substring(with: m.range(at: 1))),
        v.isFinite
      else { return false }
    }
    return true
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

  func loadLocalSavedBookmarks(_ s: StateStore) -> [[String: Any]] {
    let demo = lock.withLock { loadedDemoId }
    let mf = readStr(s, "modelFile", "")
    let tt = readStr(s, "title", "")
    let id = !demo.isEmpty ? demo : (!mf.isEmpty ? mf : (!tt.isEmpty ? tt : "default"))
    guard let raw = defaults.string(forKey: "bookmarks." + String(id.prefix(80))), !raw.isEmpty else {
      return []
    }
    return parseJsonArray(raw).compactMap { obj in
      guard let d = obj as? [String: Any], let n = d["name"] as? String,
        !n.trimmingCharacters(in: .whitespaces).isEmpty
      else { return nil }
      return d
    }
  }

  func registerViewportHandlers(_ reg: HostFunctionRegistry) {
    reg.registerAsync("studio.host.viewport") { [self] call in
      guard let rawStore = call.stateStore else { return HostFunctionReply(resultJson: "{\"ok\":false}") }
      let box = StoreBox(rawStore)
      let rawArgsJson = call.rawArgsJson
      let fallbackArgs = call.args
      let op = { jsonString(parseCallArgsRaw(rawArgsJson, fallbackArgs)["op"]) }()
      switch op {
      case "syncTitle", "applySelectionDom", "arPreflight", "setLens", "setLensShift":
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "readInput":
        return HostFunctionReply(resultJson: "{\"value\":\"\"}")
      case "consumePointerMods":
        return HostFunctionReply(resultJson: "{\"isMulti\":false}")
      case "copyImage":
        return HostFunctionReply(resultJson: "{\"copied\":false}")
      case "silentCapture":
        return HostFunctionReply(resultJson: "{\"consumed\":false}")
      case "photoViewport":
        let (vw, vh) = await withCheckedContinuation { (cont: CheckedContinuation<(Double, Double), Never>) in
          postState(box) { [self] _ in cont.resume(returning: currentViewportPointsOnMain()) }
        }
        return HostFunctionReply(resultJson: stringifyJson(["width": vw, "height": vh, "canNativeShare": true]))
      case "syncPhotoStage":
        let (pw, ph) = { () -> (Int?, Int?) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          let w = args["photoWidth"] != nil && !(args["photoWidth"] is NSNull) ? jsonInt(args["photoWidth"], 0) : nil
          let h = args["photoHeight"] != nil && !(args["photoHeight"] is NSNull) ? jsonInt(args["photoHeight"], 0) : nil
          return (w, h)
        }()
        await postStateAsync(box) { [self] s in
          syncPhotoStageLayoutOnMain(
            s,
            photoWidth: pw ?? readInt(s, "photoWidth", 0),
            photoHeight: ph ?? readInt(s, "photoHeight", 0)
          )
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "syncCamera":
        let (hasTarget, target, hasPitch, pitch) = { () -> (Bool, String, Bool, Double?) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          let ht = jsonBool(args["hasTarget"]) && args["target"] is String
          let hp = jsonBool(args["hasPitch"])
          let p = sidecarFiniteNumber(args["pitchDeg"])
          return (ht, jsonString(args["target"]), hp, p)
        }()
        lock.withLock {
          if hasTarget { lastCameraTarget = target }
          if hasPitch { lastWalkPitchDeg = pitch ?? .nan }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "setNavigation":
        let preservePitch = { jsonBool(parseCallArgsRaw(rawArgsJson, fallbackArgs)["preservePitch"]) }()
        if !preservePitch { lock.withLock { lastWalkPitchDeg = .nan } }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "bookmarkCamera":
        let (embedded, target, pitch, actionJson) = { () -> (Bool, String, Double?, String?) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (
            jsonBool(args["embedded"]),
            jsonString(args["target"]),
            sidecarFiniteNumber(args["pitchDeg"]),
            (args["action"] as? [String: Any]).map { stringifyJson($0) }
          )
        }()
        if embedded {
          lock.withLock { lastWalkPitchDeg = .nan }
        } else {
          await postStateAsync(box) { [self] s in
            lock.withLock {
              if !target.isEmpty { lastCameraTarget = target }
              lastWalkPitchDeg = pitch ?? .nan
            }
            if let aj = actionJson, let act = parseJsonObject(aj) { emitCameraAction(s, act) }
          }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "level":
        let (target, isWalk, hasShift, actionJson) = { () -> (String, Bool, Bool, String?) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (
            jsonString(args["target"]),
            jsonBool(args["isWalk"]),
            jsonBool(args["hasShift"]),
            (args["action"] as? [String: Any]).map { stringifyJson($0) }
          )
        }()
        await postStateAsync(box) { [self] s in
          lock.withLock {
            if !target.isEmpty { lastCameraTarget = target }
            else if isWalk && hasShift { lastWalkPitchDeg = 0.0 }
          }
          if let aj = actionJson, let act = parseJsonObject(aj) { emitCameraAction(s, act) }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "action":
        let (target, clearShift, actionJson) = { () -> (String, Bool, String?) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (
            jsonString(args["target"]),
            jsonBool(args["clearShift"]),
            (args["action"] as? [String: Any]).map { stringifyJson($0) }
          )
        }()
        await postStateAsync(box) { [self] s in
          lock.withLock {
            if !target.isEmpty { lastCameraTarget = target }
            if clearShift { lastWalkPitchDeg = .nan }
          }
          if let aj = actionJson, let act = parseJsonObject(aj) { emitCameraAction(s, act) }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "resetCamera":
        let defTarget = { jsonString(parseCallArgsRaw(rawArgsJson, fallbackArgs)["target"]) }()
        lock.withLock {
          lastCameraTarget = defTarget.isEmpty ? sceneDefaultTarget : defTarget
          lastWalkPitchDeg = .nan
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "applyUndoFrame":
        let (hasTarget, target, pitch, actionJson, photoOpen) = { () -> (Bool, String, Double?, String?, Bool) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (
            args["target"] is String,
            jsonString(args["target"]),
            sidecarFiniteNumber(args["pitchDeg"]),
            (args["action"] as? [String: Any]).map { stringifyJson($0) },
            jsonBool(args["photoOpen"])
          )
        }()
        await postStateAsync(box) { [self] s in
          lock.withLock {
            if hasTarget { lastCameraTarget = target }
            lastWalkPitchDeg = pitch ?? .nan
          }
          if let aj = actionJson, let act = parseJsonObject(aj) { emitCameraAction(s, act) }
          if photoOpen {
            syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
          }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "syncUserTouched":
        let (hasMood, mood, hasView, view) = { () -> (Bool, Bool, Bool, Bool) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (
            args["userTouchedMood"] != nil && !(args["userTouchedMood"] is NSNull),
            jsonBool(args["userTouchedMood"]),
            args["userTouchedView"] != nil && !(args["userTouchedView"] is NSNull),
            jsonBool(args["userTouchedView"])
          )
        }()
        lock.withLock {
          if hasMood { userTouchedMood = mood }
          if hasView { userTouchedView = view }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "autoRotate", "setExposureAttr":
        lock.withLock { userTouchedView = true }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "resetView":
        await postStateAsync(box) { [self] s in
          let savedViewerExposure = lock.withLock { () -> [String: Any]? in
            userTouchedView = false
            return lastViewerExposure
          }
          resetViewState(s)
          if let savedViewerExposure { applyViewerExposure(s, viewer: savedViewerExposure) }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      default:
        return HostFunctionReply(resultJson: "{\"ok\":false}")
      }
    }

    reg.registerAsync("studio.host.openUrl") { [self] call in
      let raw = { jsonString(parseCallArgs(call)["url"]) }()
      let hasBadChar = raw.unicodeScalars.contains { $0.value <= 0x1F || $0.value == 0x7F || $0.value == 0x5C }
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      let lower = trimmed.lowercased()
      let afterScheme: Substring
      if lower.hasPrefix("https://") {
        afterScheme = trimmed.dropFirst(8)
      } else if lower.hasPrefix("http://") {
        afterScheme = trimmed.dropFirst(7)
      } else {
        afterScheme = ""
      }
      let authority = afterScheme.prefix { $0 != "/" && $0 != "?" && $0 != "#" }
      guard !hasBadChar, !authority.isEmpty, !authority.contains("@"),
        let url = URL(string: trimmed)
      else { return HostFunctionReply(resultJson: "{\"ok\":false}") }
      Task { @MainActor in
        #if canImport(UIKit)
          UIApplication.shared.open(url, options: [:], completionHandler: nil)
        #elseif canImport(AppKit)
          NSWorkspace.shared.open(url)
        #endif
      }
      return HostFunctionReply(resultJson: "{\"ok\":true}")
    }
  }
}
