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
  func registerPhotoHandlers(_ reg: HostFunctionRegistry) {
    reg.register("studio.enterPhotoMode") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      guard readBool(rawStore, "hasModel", false) else {
        showToast(box, "Open a model before opening Photo mode")
        return nil
      }
      postState(box) { [self] s in
        let vp = currentViewportPointsOnMain()
        let orient = normalizePhotoOrientation(
          readStr(s, "photoOrientation", ""),
          viewportWidth: vp.width,
          viewportHeight: vp.height
        )
        s.setState(key: "photoMode", value: "true")
        s.setState(key: "photoOpen", value: "false")
        s.setState(key: "photoOrientation", value: orient)
        s.setState(key: "photoCanNativeShare", value: "true")
        s.setState(key: "layersOpen", value: "false")
        s.setState(key: "sunOpen", value: "false")
        s.setState(key: "frameOpen", value: "false")
        s.setState(key: "frameSaveOpen", value: "false")
        s.setState(key: "frameAutoError", value: "")
        s.setState(key: "photoError", value: "")
        updateBackendStatus(s)
        syncPhotoStageLayoutOnMain(s, photoWidth: 0, photoHeight: 0)
      }
      return nil
    }

    reg.register("studio.reframePhoto") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      lock.withLock {
        photoCaptureGen += 1
        photoRenderGen += 1
        pendingPhotoAction = ""
      }
      postState(box) { [self] s in
        s.setState(key: "photoRendering", value: "false")
        s.setState(key: "photoBusy", value: "false")
        s.setState(key: "photoOpen", value: "false")
        s.setState(key: "photoError", value: "")
        syncPhotoStageLayoutOnMain(s, photoWidth: 0, photoHeight: 0)
      }
      return nil
    }

    reg.register("studio.exitPhotoMode") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let prevTask = lock.withLock { () -> Task<Void, Never>? in
        frameAutoGen += 1
        photoCaptureGen += 1
        photoRenderGen += 1
        pendingPhotoAction = ""
        let t = frameAutoTask
        frameAutoTask = nil
        return t
      }
      prevTask?.cancel()
      let keepSel = readBool(rawStore, "drawerOpen", false) && readStr(rawStore, "activeTab", "edit") == "edit"
      if !keepSel { applySelection(box, selections: []) }
      postState(box) { s in
        s.setState(key: "photoMode", value: "false")
        s.setState(key: "photoOpen", value: "false")
        s.setState(key: "photoBusy", value: "false")
        s.setState(key: "photoRendering", value: "false")
        s.setState(key: "photoError", value: "")
        s.setState(key: "frameOpen", value: "false")
        s.setState(key: "frameSaveOpen", value: "false")
        s.setState(key: "sunOpen", value: "false")
        s.setState(key: "frameAutoBusy", value: "false")
        s.setState(key: "frameAutoError", value: "")
        s.setState(key: "frameAutoStatus", value: "")
      }
      return nil
    }

    reg.register("studio.shootPhoto") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      guard readBool(rawStore, "hasModel", false) else {
        showToast(box, "Open a model before capturing a photo")
        return nil
      }
      if readBool(rawStore, "photoBusy", false)
        || readBool(rawStore, "photoRendering", false)
        || readBool(rawStore, "frameAutoBusy", false)
      {
        return nil
      }
      let action = (call.args["action"] ?? "photoreal").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if action == "photoreal" {
        let cap = resolvePhotoCapability(rawStore)
        if !cap.canPhotoreal {
          if readStr(rawStore, "backendMode", "bridge").trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "offline" {
            showToast(box, "Switch out of Offline mode in AI settings to render photoreal")
          }
          postState(box) { [self] s in
            s.setState(key: "backendModalTab", value: "")
            s.setState(key: "backendModalNotice", value: "")
            s.setState(key: "backendModalContext", value: "")
            s.setState(key: "photoSettingsOpen", value: "true")
            s.setState(key: "backendModalOpen", value: "true")
            updateBackendStatus(s)
          }
          return nil
        }
      }
      if action == "cycles" {
        let connected = readBool(rawStore, "bridgeConnected", false)
        let hasCap = lock.withLock { bridgeCapabilities.contains("cycles") }
        if !connected || !hasCap {
          showToast(box, "Start the local bridge with --blender-bin blender to render with Cycles")
          return nil
        }
        if !isBridgeProjectActive(rawStore) {
          showToast(box, "Cycles rendering requires an active bridge project")
          return nil
        }
      }
      applySelection(box, selections: [])
      lock.withLock { pendingPhotoAction = action }
      postState(box) { s in
        s.setState(key: "frameOpen", value: "false")
        s.setState(key: "frameSaveOpen", value: "false")
        s.setState(key: "sunOpen", value: "false")
        s.setState(key: "frameAutoError", value: "")
      }
      startPhotoCapture(box, orientationOverride: nil, openOverlay: action == "photoreal" || action == "cycles")
      return nil
    }

    reg.register("studio.setPhotoOrientation") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let rawOverride = call.args["orientation"]
      postState(box) { [self] s in
        let vp = currentViewportPointsOnMain()
        let next = normalizePhotoOrientation(
          rawOverride ?? readStr(s, "photoOrientation", ""),
          viewportWidth: vp.width,
          viewportHeight: vp.height
        )
        if readStr(s, "photoOrientation", "") == next &&
          readBool(s, "photoOpen", false) &&
          !readBool(s, "photoBusy", false)
        {
          return
        }
        if readBool(s, "photoOpen", false) && readBool(s, "hasModel", false) {
          lock.withLock { pendingPhotoAction = "" }
          startPhotoCaptureOnMain(s, orientation: next, openOverlay: true)
        } else {
          s.setState(key: "photoOrientation", value: next)
          syncPhotoStageLayoutOnMain(s, photoWidth: 0, photoHeight: 0)
        }
      }
      return nil
    }

    reg.register("studio.onPhotoCaptured") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let rev = Int(Double(call.args["revision"] ?? "") ?? -1)
      let silentEntry = lock.withLock { pendingSilentCaptures.removeValue(forKey: rev) }
      if let (cont, silentAspect) = silentEntry {
        let err = (call.args["error"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let fp = (call.args["filePath"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let rawFov = Double(call.args["fovDeg"] ?? "") ?? 30.0
        let wpRaw = (call.args["walkPoseJson"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !wpRaw.isEmpty, let wp = parseJsonObject(wpRaw), let ep = wp["eyePosition"] as? [Any], ep.count >= 3 {
          lock.withLock { lastWalkPoseJson = wpRaw }
        }
        Task { [self] in
          do {
            if !err.isEmpty { throw StudioError(err) }
            guard !fp.isEmpty else { throw StudioError("Empty capture path") }
            let rawData = try Data(contentsOf: URL(fileURLWithPath: fp))
            let effectiveData =
              (silentAspect.flatMap { $0 > 0 ? cropPngToAspect(rawData, targetAspect: $0) : nil }) ?? rawData
            let (w, h, scaledPng, _) = try processCapturedImage(effectiveData, previewMaxEdge: 768, uploadMaxEdge: 768)
            var payload: [String: Any] = [
              "imageBase64": scaledPng.base64EncodedString(),
              "mimeType": "image/png",
              "width": w,
              "height": h,
              "fovDeg": rawFov,
            ]
            if !wpRaw.isEmpty, let wp = parseJsonObject(wpRaw), let ep = wp["eyePosition"] as? [Any], ep.count >= 3 {
              payload["walkPose"] = wp
            }
            cont.resume(returning: stringifyJson(payload))
          } catch {
            cont.resume(throwing: error)
          }
        }
        return nil
      }
      let (gen, targetOrient) = lock.withLock { (photoCaptureGen, pendingPhotoOrientation) }
      let targetAspect = targetOrient == "portrait" ? (3.0 / 4.0) : (4.0 / 3.0)
      let err = (call.args["error"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if !err.isEmpty {
        lock.withLock { pendingPhotoAction = "" }
        postState(box) { s in
          s.setState(key: "photoBusy", value: "false")
          if readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty {
            s.setState(key: "photoOpen", value: "false")
          }
        }
        showToast(box, "Photo capture failed: \(err)")
        return nil
      }
      let filePath = (call.args["filePath"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !filePath.isEmpty else {
        lock.withLock { pendingPhotoAction = "" }
        postState(box) { s in
          s.setState(key: "photoBusy", value: "false")
          if readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty {
            s.setState(key: "photoOpen", value: "false")
          }
        }
        return nil
      }
      let rawFov = Double(call.args["fovDeg"] ?? "")
      let wpRaw = (call.args["walkPoseJson"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let validWp: String? =
        (!wpRaw.isEmpty && (parseJsonObject(wpRaw)?["eyePosition"] as? [Any])?.count ?? 0 >= 3) ? wpRaw : nil
      lock.withLock {
        lastCapturedFovDeg = (rawFov.map { $0.isFinite && $0 > 0 } == true) ? (rawFov ?? .nan) : .nan
        lastWalkPoseJson = validWp
      }
      let visibleNames = parseStringArray(call.args["visibleNamesJson"])
      Task { [self] in
        do {
          let fileUrl = URL(fileURLWithPath: filePath)
          let rawData = try Data(contentsOf: fileUrl)
          let effectiveData = cropPngToAspect(rawData, targetAspect: targetAspect) ?? rawData
          let (width, height, previewPng, uploadPng) = try processCapturedImage(effectiveData)
          guard lock.withLock({ photoCaptureGen }) == gen else { return }
          lock.withLock {
            photo3dBytes = effectiveData
            photo3dUploadB64 = uploadPng.base64EncodedString()
          }
          let previewDataUrl = "data:image/png;base64,\(previewPng.base64EncodedString())"
          let nav = readStr(box.store, "navigation", "orbit")
          let rawFieldFov = Double(
            readStr(box.store, "fieldOfView", "")
              .replacingOccurrences(of: "deg", with: "", options: .caseInsensitive)
              .trimmingCharacters(in: .whitespacesAndNewlines)
          )
          let fov: Double
          if let f = rawFov, f.isFinite, f > 0 {
            fov = f
          } else if nav == "walkthrough" {
            fov = readDouble(box.store, "walkFov", 70.0)
          } else if let f = rawFieldFov, f.isFinite, f > 0 {
            fov = f
          } else {
            fov = 30.0
          }
          let namesForPrompt =
            !visibleNames.isEmpty ? visibleNames : parseStringArray(box.store.getState(key: "layerNames"))
          let curViewMood = readStr(box.store, "viewMood", "").trimmingCharacters(in: .whitespacesAndNewlines)
          let mood = (!curViewMood.isEmpty && !isNumericMood(curViewMood)) ? curViewMood : lock.withLock { lastViewerMood }
          let scenePrompt = buildPhotorealScenePrompt(
            title: readStr(box.store, "title", ""),
            subtitle: readStr(box.store, "subtitle", ""),
            fovDeg: fov,
            navigation: nav,
            bookmarkName: readStr(box.store, "activeBookmark", ""),
            hasSolar: readBool(box.store, "hasSolar", false),
            solarDate: readStr(box.store, "solarDate", ""),
            timeOfDay: readDouble(box.store, "timeOfDay", 12.0),
            solarLatitude: readDouble(box.store, "solarLatitude", 37.8),
            solarLongitude: readDouble(box.store, "solarLongitude", -122.25),
            solarTz: readDouble(box.store, "solarTz", localTzOffsetHours()),
            mood: mood,
            visibleNames: namesForPrompt
          )
          postState(box) { [self] s in
            s.setState(key: "photo3dDataUrl", value: previewDataUrl)
            s.setState(key: "photoWidth", value: String(width))
            s.setState(key: "photoHeight", value: String(height))
            syncPhotoStageLayoutOnMain(s, photoWidth: width, photoHeight: height)
            s.setState(key: "photoScenePrompt", value: scenePrompt)
            s.setState(key: "photoCanNativeShare", value: "true")
            s.setState(key: "photoBusy", value: "false")
            let action = lock.withLock { () -> String in
              let a = pendingPhotoAction
              pendingPhotoAction = ""
              return a
            }
            if action == "photoreal" {
              runPhotorealRender(box, promptOverride: scenePrompt, tweakOverride: "")
            } else if action == "cycles" {
              runCyclesRender(box, samplesOverride: nil)
            } else if action == "save" {
              let filename = formatPhotoFilename(readStr(s, "title", "scene"), variant: "3d")
              Task { [self] in await savePhotoToLibraryOrFiles(box, filename: filename, pngBytes: effectiveData) }
            } else if action == "share" {
              let filename = formatPhotoFilename(readStr(s, "title", "scene"), variant: "3d")
              Task { @MainActor [self] in presentPhotoShareSheet(box, filename: filename, pngBytes: effectiveData) }
            }
          }
        } catch {
          guard lock.withLock({ photoCaptureGen }) == gen else { return }
          lock.withLock { pendingPhotoAction = "" }
          postState(box) { s in
            s.setState(key: "photoBusy", value: "false")
            if readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty {
              s.setState(key: "photoOpen", value: "false")
            }
          }
          showToast(box, "Photo capture failed: \(error.localizedDescription)")
        }
      }
      return nil
    }

    reg.register("studio.photorealRender") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      runPhotorealRender(StoreBox(rawStore), promptOverride: call.args["prompt"], tweakOverride: call.args["tweak"])
      return nil
    }

    reg.register("studio.renderCycles") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      runCyclesRender(StoreBox(rawStore), samplesOverride: call.args["samples"].flatMap(Int.init))
      return nil
    }

    reg.register("studio.savePhoto") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let requested = (call.args["variant"] ?? "3d").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let (bytes, useReal) = lock.withLock { () -> (Data?, Bool) in
        if requested == "photoreal", let real = photoRealBytes { return (real, true) }
        return (photo3dBytes, false)
      }
      guard let pngBytes = bytes, !pngBytes.isEmpty else {
        showToast(box, "No photo to save")
        return nil
      }
      let variantTag = useReal ? (readStr(rawStore, "photoRenderSource", "") == "cycles" ? "cycles" : "photoreal") : "3d"
      let filename = formatPhotoFilename(readStr(rawStore, "title", "scene"), variant: variantTag)
      Task { [self] in
        await savePhotoToLibraryOrFiles(box, filename: filename, pngBytes: pngBytes)
      }
      return nil
    }

    reg.register("studio.sharePhoto") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let requested = (call.args["variant"] ?? "3d").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let (bytes, useReal) = lock.withLock { () -> (Data?, Bool) in
        if requested == "photoreal", let real = photoRealBytes { return (real, true) }
        return (photo3dBytes, false)
      }
      guard let pngBytes = bytes, !pngBytes.isEmpty else {
        showToast(box, "No photo to share")
        return nil
      }
      let variantTag = useReal ? (readStr(rawStore, "photoRenderSource", "") == "cycles" ? "cycles" : "photoreal") : "3d"
      let filename = formatPhotoFilename(readStr(rawStore, "title", "scene"), variant: variantTag)
      Task { @MainActor [self] in
        presentPhotoShareSheet(box, filename: filename, pngBytes: pngBytes)
      }
      return nil
    }

    reg.register("studio.openPhotoAiSettings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      // Reuse the single AI Backend dialog on top of Photo Preview without
      // closing the captured photo or changing the Edit pane's `backendMode`.
      postState(box) { [self] s in
        s.setState(key: "backendModalTab", value: "")
        s.setState(key: "backendModalNotice", value: "")
        s.setState(key: "backendModalContext", value: "")
        s.setState(key: "photoSettingsOpen", value: "true")
        s.setState(key: "backendModalOpen", value: "true")
        updateBackendStatus(s)
      }
      return nil
    }

    reg.register("studio.openAutoFrameAiSettings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      // Open the single AI Backend dialog without changing live or persisted
      // `backendMode` (so dismissing preserves Bridge/Offline).
      postState(box) { [self] s in openAutoFrameBackendModal(s) }
      return nil
    }

    reg.register("studio.dismissPhotoError") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      postState(box) { [self] s in
        s.setState(key: "photoError", value: "")
        s.setState(key: "photoErrorSource", value: "")
        if readBool(s, "photoOpen", false) {
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
        }
      }
      return nil
    }
  }
}
