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
  func registerSceneHandlers(_ reg: HostFunctionRegistry) {
    reg.register("studio.setTimeOfDay") { [self] call in
      guard let rawStore = call.stateStore,
        let raw = Double(call.args["hour"] ?? ""), raw.isFinite
      else { return nil }
      let h = max(0.0, min(24.0, raw))
      let mood = normalizeSolarMood(call.args["mood"])
      lock.withLock { userTouchedMood = true }
      emitHostEvent(["type": "syncUserTouched", "userTouchedMood": true])
      postState(StoreBox(rawStore)) { [self] s in
        let prevMood = readStr(s, "viewMood", "").trimmingCharacters(in: .whitespacesAndNewlines)
        s.setState(key: "timeOfDay", value: String(h))
        s.setState(key: "timeOfDayLabel", value: formatHour(h))
        if !mood.isEmpty {
          s.setState(key: "timeOfDayExpr", value: mood)
          s.setState(key: "viewMood", value: mood)
        } else {
          let hourStr = String(h)
          s.setState(key: "timeOfDayExpr", value: hourStr)
          if !prevMood.isEmpty {
            s.setState(key: "viewMood", value: hourStr)
          }
        }
      }
      return nil
    }

    reg.register("studio.setViewOption") { [self] call in
      guard let rawStore = call.stateStore, let key = call.args["key"] else { return nil }
      let raw = call.args["value"] ?? ""
      let box = StoreBox(rawStore)
      if key == "exposure" || key == "exposureAuto" || key == "toneMapping" || key == "bloom" {
        lock.withLock { userTouchedView = true }
        emitHostEvent(["type": "syncUserTouched", "userTouchedView": true])
      }
      switch key {
      case "autoRotate":
        let next = parseArgBool(raw)
        postState(box) { [self] s in
          if next && readStr(s, "navigation", "orbit") == "walkthrough" {
            s.setState(key: "navigation", value: "orbit")
          }
          s.setState(key: "autoRotate", value: next ? "true" : "false")
        }
      case "exposure":
        guard let v = Double(raw), v.isFinite else { return nil }
        let clamped = max(0.4, min(2.5, v))
        let label = String(format: "%.2f", locale: posixLocale, clamped)
        postState(box) { s in
          s.setState(key: "viewExposureAuto", value: "false")
          s.setState(key: "viewExposure", value: String(clamped))
          s.setState(key: "viewExposureAttr", value: String(clamped))
          s.setState(key: "viewExposureLabel", value: label)
        }
      case "exposureAuto":
        let next = parseArgBool(raw)
        postState(box) { [self] s in
          let curRaw = Double(readStr(s, "viewExposure", "1.0")) ?? 1.0
          let cur = curRaw.isFinite ? max(0.0, curRaw) : 1.0
          let label = next ? "Auto" : String(format: "%.2f", locale: posixLocale, cur)
          s.setState(key: "viewExposureAuto", value: next ? "true" : "false")
          s.setState(key: "viewExposureAttr", value: next ? "auto" : String(cur))
          s.setState(key: "viewExposureLabel", value: label)
        }
      case "toneMapping":
        let tm = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard tm == "neutral" || tm == "aces" || tm == "agx" || tm == "reinhard" else { return nil }
        postState(box) { s in s.setState(key: "viewToneMapping", value: tm) }
      case "bloom":
        guard let v = Double(raw), v.isFinite else { return nil }
        let clamped = max(0.0, min(1.0, v))
        let label = String(format: "%.2f", locale: posixLocale, clamped)
        postState(box) { s in
          s.setState(key: "viewBloom", value: String(clamped))
          s.setState(key: "viewBloomLabel", value: label)
        }
      case "explode":
        guard let v = Double(raw), v.isFinite else { return nil }
        let clamped = max(0.0, min(1.0, v))
        let pct = Int((clamped * 100.0).rounded())
        postState(box) { s in
          s.setState(key: "explode", value: String(clamped))
          s.setState(key: "explodeLabel", value: "\(pct)%")
        }
      case "sectionAxis":
        let axis = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard axis == "none" || axis == "x" || axis == "y" || axis == "z" else { return nil }
        postState(box) { [self] s in
          s.setState(key: "sectionAxis", value: axis)
          s.setState(key: "sectionOffset", value: "0.5")
          s.setState(key: "sectionOffsetLabel", value: "50%")
          if axis == "none" {
            s.setState(key: "sectionFlipped", value: "false")
            s.setState(key: "sectionPlane", value: "none")
          } else {
            let flipped = readBool(s, "sectionFlipped", false)
            let signed = flipped ? "-\(axis)" : axis
            s.setState(key: "sectionPlane", value: signed)
          }
        }
      case "sectionOffset":
        guard let v = Double(raw), v.isFinite else { return nil }
        let clamped = max(0.0, min(1.0, v))
        let axis = readStr(rawStore, "sectionAxis", "none")
        guard axis == "x" || axis == "y" || axis == "z" else { return nil }
        let flipped = readBool(rawStore, "sectionFlipped", false)
        let signed = flipped ? "-\(axis)" : axis
        let meters = (clamped - 0.5) * 10.0
        let spec =
          abs(clamped - 0.5) < 0.005
          ? signed
          : String(format: "%@:%.2f", locale: posixLocale, signed, meters)
        let pct = Int((clamped * 100.0).rounded())
        postState(box) { s in
          s.setState(key: "sectionOffset", value: String(clamped))
          s.setState(key: "sectionOffsetLabel", value: "\(pct)%")
          s.setState(key: "sectionPlane", value: spec)
        }
      case "sectionFlip":
        let nextFlipped = parseArgBool(raw)
        postState(box) { [self] s in
          s.setState(key: "sectionFlipped", value: nextFlipped ? "true" : "false")
          let axis = readStr(s, "sectionAxis", "none")
          if axis == "x" || axis == "y" || axis == "z" {
            let offset = readDouble(s, "sectionOffset", 0.5)
            let signed = nextFlipped ? "-\(axis)" : axis
            let meters = (offset - 0.5) * 10.0
            let spec =
              abs(offset - 0.5) < 0.005
              ? signed
              : String(format: "%@:%.2f", locale: posixLocale, signed, meters)
            s.setState(key: "sectionPlane", value: spec)
          }
        }
      case "sectionCap":
        let rawNorm = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let norm: String
        switch rawNorm {
        case "solid", "true", "1": norm = "solid"
        case "none", "false", "0": norm = "none"
        default: return nil
        }
        postState(box) { s in
          s.setState(key: "sectionCap", value: norm)
        }
      case "spatialMeasure":
        let mode = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard mode == "none" || mode == "bounds" || mode == "tape" else { return nil }
        let readout = (mode == "bounds") ? "Bounds overlay active" : ""
        postState(box) { s in
          s.setState(key: "spatialMeasure", value: mode)
          s.setState(key: "measureReadout", value: readout)
        }
        if mode == "tape" {
          showToast(box, "Tape measure: tap two points on the model")
        } else if mode == "bounds" {
          showToast(box, "Bounds dimensions enabled")
        }
      default:
        break
      }
      return nil
    }

    reg.register("studio.resetView") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      applySelection(box, selections: [])
      postState(box) { [self] s in
        let savedViewerExposure = lock.withLock { lastViewerExposure }
        resetViewState(s)
        if let savedViewerExposure = savedViewerExposure {
          applyViewerExposure(s, viewer: savedViewerExposure)
        }
        let defOrbit = readStr(s, "defaultCameraOrbit", "")
        let defTarget = readStr(s, "defaultCameraTarget", "")
        let defFov = readStr(s, "defaultFieldOfView", "")
        let defMinFov = readStr(s, "defaultMinFieldOfView", "")
        let defMaxFov = readStr(s, "defaultMaxFieldOfView", "")
        s.setState(key: "navigation", value: "orbit")
        s.setState(key: "pinnedCameraOrbit", value: defOrbit)
        s.setState(key: "pinnedCameraTarget", value: defTarget)
        lock.withLock {
          lastCameraTarget = defTarget.isEmpty ? sceneDefaultTarget : defTarget
          lastWalkPitchDeg = .nan
        }
        s.setState(key: "minFieldOfView", value: defMinFov)
        s.setState(key: "maxFieldOfView", value: defMaxFov)
        s.setState(key: "fieldOfView", value: defFov)
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "hiddenMeshList", value: "[]")
        s.setState(key: "hiddenMeshesStr", value: "")
        s.setState(key: "frameLensMm", value: "0")
        s.setState(key: "frameIsLevel", value: "false")
        s.setState(key: "cameraResetKey", value: String(readInt(s, "cameraResetKey", 0) + 1))
      }
      return nil
    }

    reg.register("studio.exportModel") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let format = (call.args["format"] ?? "glb").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if !readBool(rawStore, "hasModel", false) {
        showToast(box, "Open a model before exporting")
        return nil
      }
      if format == "js" {
        let entry = readStr(rawStore, "entryFile", "")
        Task { await self.exportCurrentScript(box, entry: entry) }
        return nil
      }
      if isBridgeProjectActive(rawStore) {
        let exports = parseJsonArray(readStr(rawStore, "exportsList", "[]"))
        var matchUrl = ""
        for item in exports {
          guard let ex = item as? [String: Any] else { continue }
          let fn = jsonString(ex["filename"]).lowercased()
          if fn.hasSuffix(".\(format)") {
            matchUrl = jsonString(ex["url"])
            break
          }
        }
        if matchUrl.isEmpty && format == "glb" {
          matchUrl = readStr(rawStore, "modelUrl", "")
        }
        if matchUrl.lowercased().hasPrefix("http://") || matchUrl.lowercased().hasPrefix("https://"),
          let url = URL(string: matchUrl)
        {
          Task { @MainActor in
            #if canImport(UIKit)
              UIApplication.shared.open(url, options: [:], completionHandler: nil)
            #elseif canImport(AppKit)
              NSWorkspace.shared.open(url)
            #endif
          }
          return nil
        }
      }
      showToast(box, "Connect a bridge to export .\(format) on iOS")
      return nil
    }

    reg.register("studio.shareLink") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let activeDemo = readStr(rawStore, "activeDemoId", "")
      let code = readStr(rawStore, "inlineCode", "")
      let (demoId, demoSrc, undoDepth) = lock.withLock {
        (loadedDemoId, loadedDemoSource, localPatchUndoDepth)
      }
      if !demoId.isEmpty && activeDemo == demoId && code == demoSrc && undoDepth == 0 {
        let url = "\(publicStudioUrl)#p=\(encodePathSegment(demoId))"
        copyToClipboard(box, text: url, toast: "Copied demo link")
        return nil
      }
      func encodeAndCopy(_ source: String) {
        if source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          showToast(box, "Share link works for single-file .js scenes and demos (export .glb to share binary models)")
          return
        }
        let rawBytes = Data(source.utf8)
        if rawBytes.count > maxLinkScriptBytes {
          showToast(box, "Scene exceeds 128 KB link limit")
          return
        }
        let encoded: String
        if let deflated = deflateRawBase64Url(rawBytes) {
          encoded = "z:\(deflated)"
        } else {
          let b64 = rawBytes.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
          encoded = "b:\(b64)"
        }
        if encoded.count > maxLinkPayloadChars {
          showToast(box, "Scene is too large for a URL link")
          return
        }
        let msg = undoDepth > 0 ? "Copied share link (fast patches are not included)" : "Copied share link"
        copyToClipboard(box, text: "\(publicStudioUrl)#s=\(encoded)", toast: msg)
      }
      if !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        encodeAndCopy(code)
        return nil
      }
      let entryFile = readStr(rawStore, "entryFile", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let connected = isBridgeProjectActive(rawStore)
      let sourceArr = parseJsonArray(readStr(rawStore, "sourceFiles", "[]")).compactMap { $0 as? [String: Any] }
      if connected && canShareBridgeEntry(entryFile, sourceFiles: sourceArr) {
        let base = normalizeBaseUrl(readStr(rawStore, "bridgeUrl", ""))
        let relPath = entryFile.replacingOccurrences(of: "\\", with: "/")
          .split(separator: "/")
          .map { encodePathSegment(String($0)) }
          .joined(separator: "/")
        Task { [self] in
          do {
            let (status, body) = try await httpRequest(
              method: "GET",
              urlStr: apiUrl(base, "/files/\(relPath)")
            )
            if (200..<300).contains(status), !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
              encodeAndCopy(body)
            } else {
              showToast(box, "Could not load \(entryFile) from bridge")
            }
          } catch {
            showToast(box, "Could not load \(entryFile) from bridge")
          }
        }
        return nil
      }
      let remoteModelUrl = readStr(rawStore, "modelUrl", "")
      let configUrl = lock.withLock { activeModelConfigUrl }
      if let remoteShare = buildShareableModelUrl(modelUrl: remoteModelUrl, configUrl: configUrl) {
        copyToClipboard(box, text: remoteShare, toast: "Copied share link")
        return nil
      }
      showToast(box, "Share link works for single-file .js scenes, demos, and https:// model URLs (export .glb to share local files)")
      return nil
    }

    reg.register("studio.activateAR") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      showToast(StoreBox(rawStore), "Use the AR button in the viewport to launch Quick Look")
      return nil
    }
  }
}
