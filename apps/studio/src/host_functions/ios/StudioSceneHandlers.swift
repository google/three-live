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
    reg.register("studio.onSceneLoaded") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let layers = parseStringArray(call.args["layerNamesJson"]).filter { !$0.hasPrefix("Batch_") }
      let bookmarks = parseStringArray(call.args["bookmarkNamesJson"])
      let rawSceneTarget = (call.args["cameraTarget"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let solarRaw = (call.args["solarMetaJson"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let meshCount = parseArgInt(call.args["meshCount"])
      let triCount = parseArgInt(call.args["triCount"])
      let hasWalkable = parseArgBool(call.args["hasWalkable"])
      let hasSolar = parseArgBool(call.args["hasSolar"])
      let threeLiveRaw = (call.args["threeLiveJson"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let threeLiveFallback: [String: Any]? =
        (!threeLiveRaw.isEmpty && threeLiveRaw != "{}")
        ? sanitizeSceneThreeLiveToSidecar(parseJsonObject(threeLiveRaw))
        : nil

      postState(box) { [self] s in
        let (shouldApplyThreeLive, explicit) = self.lock.withLock { () -> (Bool, [String: Any]?) in
          if self.activeSceneThreeLiveApplied { return (false, nil) }
          self.activeSceneThreeLiveApplied = true
          return (true, self.activeExplicitSidecar)
        }
        if shouldApplyThreeLive, let threeLiveFallback,
          let merged = mergeSidecarOverGlbDefaults(threeLiveFallback, explicit)
        {
          applySidecarState(s, sidecar: merged)
        }
        lock.withLock {
          if frameParseTargetMeters(rawSceneTarget) != nil {
            sceneDefaultTarget = rawSceneTarget
            lastCameraTarget = rawSceneTarget
          }
          lastWalkPitchDeg = .nan
        }
        let useBridgeLayers = lock.withLock { explicitLayersFromBridge }
        let effectiveLayers =
          useBridgeLayers ? parseStringArray(readStr(s, "layerNames", "[]")) : layers
        let hidden = parseStringArray(readStr(s, "hiddenLayerList", "[]"))
        let soloCur = readStr(s, "soloLayer", "")
        let filter = readStr(s, "layerFilter", "")
        if let mc = meshCount, mc > 0 { s.setState(key: "meshCount", value: String(mc)) }
        if let tc = triCount, tc > 0 { s.setState(key: "triCount", value: String(tc)) }
        s.setState(key: "hasWalkable", value: hasWalkable ? "true" : "false")
        let loadedBms =
          !bookmarks.isEmpty
          ? bookmarks
          : (self.isBridgeProjectActive(s) ? self.lock.withLock { self.sceneBookmarkNames } : [])
        let activeSaved =
          self.isBridgeProjectActive(s)
          ? self.lock.withLock { self.savedBookmarks }
          : self.loadLocalSavedBookmarks(s)
        s.setState(key: "viewerBookmarkName", value: "")
        self.syncBookmarkState(s, sceneList: loadedBms, savedList: activeSaved)
        applyLayerState(s, layers: effectiveLayers, hidden: hidden, solo: soloCur, filter: filter)
        let hadSolar = readBool(s, "hasSolar", false)
        let fallbackSolar = self.lock.withLock { self.lastViewerSolar }
        if hasSolar, !solarRaw.isEmpty, solarRaw != "{}",
          let solar = parseJsonObject(solarRaw)
        {
          applySolarMeta(s, solar: solar, preserveUserTime: hadSolar)
        } else if let fallbackSolar, self.sidecarFiniteNumber(fallbackSolar["latitude"]) != nil {
          applySolarMeta(s, solar: fallbackSolar, preserveUserTime: hadSolar)
        } else if !hadSolar {
          s.setState(key: "hasSolar", value: "false")
          s.setState(key: "timeOfDayExpr", value: "")
          let curMood = readStr(s, "viewMood", "").trimmingCharacters(in: .whitespacesAndNewlines)
          if isNumericMood(curMood) {
            s.setState(key: "viewMood", value: self.lock.withLock { self.lastViewerMood })
          }
        }
        s.setState(key: "isLoadingModel", value: "false")
        let started = self.lock.withLock { () -> Double in
          let v = self.scriptCompileStartedAt
          self.scriptCompileStartedAt = 0
          return v
        }
        let isUrlPending = self.lock.withLock { self.pendingCompile?.kind == "url" }
        var elapsedLabel = ""
        if started > 0 && (!readStr(s, "inlineCode", "").isEmpty || !isUrlPending) {
          let ms = max(1, Int(((Date().timeIntervalSince1970 - started) * 1000.0).rounded()))
          elapsedLabel = ms >= 1000 ? String(format: "%.1f s", Double(ms) / 1000.0) : "\(ms) ms"
          s.setState(key: "compileMsLabel", value: elapsedLabel)
        }
        self.completePendingCompileOnMain(box, store: s, elapsedLabel: elapsedLabel)
      }

      let toReplay = lock.withLock { () -> [String] in
        if queuedReplayPatchJsons.isEmpty || replayingPatches { return [] }
        replayingPatches = true
        let copy = queuedReplayPatchJsons
        queuedReplayPatchJsons.removeAll()
        return copy
      }
      if !toReplay.isEmpty {
        Task {
          var replayErr: String?
          defer { self.lock.withLock { self.replayingPatches = false } }
          for patchJson in toReplay {
            guard var obj = self.parseJsonObject(patchJson) else {
              replayErr = "Invalid saved patch JSON"
              break
            }
            obj["autoAccept"] = true
            let payloadStr = self.stringifyJson(obj)
            do {
              let receipt = try await self.dispatchSceneEdit(box, payloadJson: payloadStr)
              if !self.parseArgBool(receipt["applied"]) {
                let err = receipt["error"] ?? ""
                replayErr = err.isEmpty ? "Failed to apply saved patch" : err
                break
              }
            } catch {
              replayErr = error.localizedDescription
              break
            }
          }
          if let err = replayErr, !err.isEmpty {
            self.reportPatchFailure(box, prefix: "Patch replay failed", message: err)
          }
        }
      }
      return nil
    }

    reg.register("studio.onMeshClick") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      if readStr(rawStore, "spatialMeasure", "none") == "tape" {
        return nil
      }
      let canSelect =
        (readBool(rawStore, "drawerOpen", false) && readStr(rawStore, "activeTab", "edit") == "edit")
        || readBool(rawStore, "frameOpen", false)
        || readBool(rawStore, "photoMode", false)
      if !canSelect {
        applySelection(box, selections: [])
        return nil
      }
      let mesh = (call.args["mesh"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if mesh.isEmpty {
        applySelection(box, selections: [])
        return nil
      }
      let hitX = sanitizeFinite(Double(call.args["hitX"] ?? "") ?? 0.0)
      let hitY = sanitizeFinite(Double(call.args["hitY"] ?? "") ?? 0.0)
      let hitZ = sanitizeFinite(Double(call.args["hitZ"] ?? "") ?? 0.0)
      let hitNX = sanitizeFinite(Double(call.args["hitNX"] ?? "") ?? 0.0)
      let hitNY = sanitizeFinite(Double(call.args["hitNY"] ?? "") ?? 0.0)
      let hitNZ = sanitizeFinite(Double(call.args["hitNZ"] ?? "") ?? 0.0)
      let nodeIndex = parseArgInt(call.args["nodeIndex"]) ?? -1
      let prev = parseJsonArray(readStr(rawStore, "selections", "[]"))
      var next: [[String: Any]] = []
      let isSameSingle =
        prev.count == 1 && (prev.first as? [String: Any])?["mesh"] as? String == mesh
      if !isSameSingle {
        next.append([
          "mesh": mesh,
          "nodeIndex": nodeIndex,
          "hitX": hitX,
          "hitY": hitY,
          "hitZ": hitZ,
          "hitNX": hitNX,
          "hitNY": hitNY,
          "hitNZ": hitNZ,
          "coordsLabel": String(format: "%.2f, %.2f, %.2f", locale: posixLocale, hitX, hitY, hitZ),
        ])
      }
      applySelection(box, selections: next)
      return nil
    }

    reg.register("studio.clearSelection") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      applySelection(StoreBox(rawStore), selections: [])
      return nil
    }

    reg.register("studio.removeSelection") { [self] call in
      guard let rawStore = call.stateStore, let mesh = call.args["mesh"] else { return nil }
      let prev = parseJsonArray(readStr(rawStore, "selections", "[]"))
      let next = prev.compactMap { $0 as? [String: Any] }.filter { ($0["mesh"] as? String) != mesh }
      applySelection(StoreBox(rawStore), selections: next)
      return nil
    }

    reg.register("studio.setTimeOfDay") { [self] call in
      guard let rawStore = call.stateStore,
        let raw = Double(call.args["hour"] ?? ""), raw.isFinite
      else { return nil }
      let h = max(0.0, min(24.0, raw))
      let mood = normalizeSolarMood(call.args["mood"])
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

    reg.register("studio.loadDemo") { [self] call in
      guard let rawStore = call.stateStore,
        let id = call.args["id"]?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty
      else { return nil }
      let box = StoreBox(rawStore)
      cancelActiveDirectMediaBuild(box, resetEditing: true)
      Task { await self.loadDemoById(box, id: id) }
      return nil
    }

    reg.register("studio.setViewOption") { [self] call in
      guard let rawStore = call.stateStore, let key = call.args["key"] else { return nil }
      let raw = call.args["value"] ?? ""
      let box = StoreBox(rawStore)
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

    reg.register("studio.closeProject") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      cancelActiveDirectMediaBuild(box, resetEditing: true)
      lock.withLock {
        pendingDirectImageName = ""
        pendingDirectImageData = nil
      }
      let cancelledFrame = lock.withLock { () -> Task<Void, Never>? in
        localOverrideSession = false
        frameAutoGen += 1
        frameUndoPoseJson = nil
        lastWalkPoseJson = nil
        let ft = frameAutoTask
        frameAutoTask = nil
        sceneBookmarkNames.removeAll()
        savedBookmarks.removeAll()
        return ft
      }
      cancelledFrame?.cancel()
      postState(box) { s in
        s.setState(key: "frameOpen", value: "false")
        s.setState(key: "frameAutoBusy", value: "false")
        s.setState(key: "frameAutoStatus", value: "")
        s.setState(key: "frameAutoError", value: "")
        s.setState(key: "frameHasUndo", value: "false")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "hiddenMeshList", value: "[]")
        s.setState(key: "hiddenMeshesStr", value: "")
        s.setState(key: "savedBookmarkCount", value: "0")
      }
      lock.withLock {
        queuedReplayPatchJsons.removeAll()
        activeBridgePendingPatchJsons.removeAll()
        localVersions.removeAll()
        localPatchUndoDepth = 0
        lastViewerMood = ""
        loadedDemoId = ""
        loadedDemoSource = ""
        activeModelConfigUrl = ""
        activeExplicitSidecar = nil
        activeSceneThreeLiveApplied = false
        scriptCompileStartedAt = 0
      }
      _ = clearPendingCompile()
      applySelection(box, selections: [])
      postState(box) { [self] s in
        resetViewState(s)
        clearCameraState(s)
        s.setState(key: "hasModel", value: "false")
        s.setState(key: "isLoadingModel", value: "false")
        s.setState(key: "modelUrl", value: "")
        s.setState(key: "inlineCode", value: "")
        s.setState(key: "compileMsLabel", value: "")
        s.setState(key: "scriptModalOpen", value: "false")
        s.setState(key: "scriptModalError", value: "")
        s.setState(key: "scriptModalDiskChanged", value: "false")
        s.setState(key: "activeDemoId", value: "")
        s.setState(key: "title", value: "Three-Live Studio")
        s.setState(key: "subtitle", value: "")
        s.setState(key: "entryFile", value: "")
        s.setState(key: "modelFile", value: "")
        s.setState(key: "modelBytesLabel", value: "0 B")
        s.setState(key: "meshCount", value: "0")
        s.setState(key: "triCount", value: "0")
        s.setState(key: "drawerOpen", value: "false")
        s.setState(key: "historyOpen", value: "false")
        s.setState(key: "layersOpen", value: "false")
        s.setState(key: "sunOpen", value: "false")
        s.setState(key: "frameOpen", value: "false")
        s.setState(key: "frameSaveOpen", value: "false")
        s.setState(key: "photoMode", value: "false")
        s.setState(key: "photoOpen", value: "false")
        s.setState(key: "navigation", value: "orbit")
        s.setState(key: "activeBookmark", value: "")
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "hiddenMeshList", value: "[]")
        s.setState(key: "hiddenMeshesStr", value: "")
        s.setState(key: "hasSolar", value: "false")
        s.setState(key: "timeOfDayExpr", value: "")
        s.setState(key: "viewMood", value: "")
        s.setState(key: "hasWalkable", value: "false")
        s.setState(key: "hasBookmarks", value: "false")
        s.setState(key: "bookmarkNames", value: "[]")
        s.setState(key: "hasChecks", value: "false")
        s.setState(key: "checksSummary", value: "")
        s.setState(key: "checksItems", value: "[]")
        s.setState(key: "files", value: "[]")
        s.setState(key: "refFiles", value: "[]")
        s.setState(key: "sourceFiles", value: "[]")
        s.setState(key: "exportsList", value: "[]")
        s.setState(key: "extraExportsList", value: "[]")
        s.setState(key: "primaryGlbExportUrl", value: "")
        s.setState(key: "primaryGlbSizeLabel", value: "")
        s.setState(key: "canShareLink", value: "false")
        s.setState(key: "versions", value: "[]")
        s.setState(key: "historyItems", value: "[]")
        s.setState(key: "activeVersionId", value: "")
        s.setState(key: "activeVersionLabel", value: "")
        s.setState(key: "canUndo", value: "false")
        lock.withLock { explicitLayersFromBridge = false }
        applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
        updateBackendStatus(s)
      }
      return nil
    }

    reg.register("studio.reopenBridgeProject") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let url = readStr(rawStore, "bridgeUrl", defaultBridgeUrl)
      Task { await self.connectBridge(box, rawUrl: url, silent: false) }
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
