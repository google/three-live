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
  func registerCameraHandlers1(_ reg: HostFunctionRegistry) {
    reg.registerAsync("studio.host.camera") { [self] call in
      guard let rawStore = call.stateStore else { return HostFunctionReply(resultJson: "{\"ok\":false}") }
      let box = StoreBox(rawStore)
      let rawArgsJson = call.rawArgsJson
      let fallbackArgs = call.args
      let op = { jsonString(parseCallArgsRaw(rawArgsJson, fallbackArgs)["op"]) }()
      switch op {
      case "syncCamera":
        let (hasTarget, target, hasPitch, pitch) = { () -> (Bool, String, Bool, Double?) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          let ht = jsonBool(args["hasTarget"]) && args["target"] is String
          let hp = jsonBool(args["hasPitch"])
          let p = (args["pitchDeg"] as? NSNumber).flatMap { $0.doubleValue.isFinite ? $0.doubleValue : nil }
          return (ht, jsonString(args["target"]), hp, p)
        }()
        lock.withLock {
          if hasTarget { lastCameraTarget = target }
          if hasPitch { lastWalkPitchDeg = pitch ?? .nan }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "setNavigation":
        lock.withLock { lastWalkPitchDeg = .nan }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "level":
        let (target, isWalk, hasShift, actionJson) = { () -> (String, Bool, Bool, String?) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          let t = jsonString(args["target"])
          let iw = jsonBool(args["isWalk"])
          let hs = jsonBool(args["hasShift"])
          let aj = (args["action"] as? [String: Any]).map { stringifyJson($0) }
          return (t, iw, hs, aj)
        }()
        await postStateAsync(box) { [self] s in
          lock.withLock {
            if !target.isEmpty {
              lastCameraTarget = target
            } else if isWalk && hasShift {
              lastWalkPitchDeg = 0.0
            }
          }
          if let aj = actionJson, let act = parseJsonObject(aj) { emitCameraAction(s, act) }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "setLens":
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "action":
        let (target, clearShift, actionJson) = { () -> (String, Bool, String?) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          let t = jsonString(args["target"])
          let cs = jsonBool(args["clearShift"])
          let aj = (args["action"] as? [String: Any]).map { stringifyJson($0) }
          return (t, cs, aj)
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
      case "cancelAutoFrame":
        let prev = lock.withLock { () -> Task<Void, Never>? in
          frameAutoGen += 1
          let t = frameAutoTask
          frameAutoTask = nil
          return t
        }
        prev?.cancel()
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "popUndoFrame":
        let prevJson = lock.withLock { () -> String? in
          let j = frameUndoPoseJson
          frameUndoPoseJson = nil
          return j
        }
        return HostFunctionReply(resultJson: prevJson.map { "{\"pose\":\($0)}" } ?? "{\"pose\":null}")
      case "applyUndoFrame":
        let (hasTarget, target, pitch, actionJson, photoOpen) = { () -> (Bool, String, Double?, String?, Bool) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          let ht = args["target"] is String
          let t = jsonString(args["target"])
          let p = (args["pitchDeg"] as? NSNumber).flatMap { $0.doubleValue.isFinite ? $0.doubleValue : nil }
          let aj = (args["action"] as? [String: Any]).map { stringifyJson($0) }
          let po = jsonBool(args["photoOpen"])
          return (ht, t, p, aj, po)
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
          let hm = args["userTouchedMood"] != nil && !(args["userTouchedMood"] is NSNull)
          let hv = args["userTouchedView"] != nil && !(args["userTouchedView"] is NSNull)
          return (hm, jsonBool(args["userTouchedMood"]), hv, jsonBool(args["userTouchedView"]))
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
          if let savedViewerExposure = savedViewerExposure {
            applyViewerExposure(s, viewer: savedViewerExposure)
          }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      default:
        return HostFunctionReply(resultJson: "{\"ok\":false}")
      }
    }

    reg.register("studio.autoFrameShot") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      if !readBool(rawStore, "hasModel", false) || readBool(rawStore, "frameAutoBusy", false) { return nil }
      let useBridge = isBridgeProjectActive(rawStore) && lock.withLock { bridgeCapabilities.contains("auto-frame") }
      let useDirect = isDirectReady(rawStore)
      if !useBridge && !useDirect {
        postState(box) { [self] s in
          s.setState(key: "frameAutoError", value: "Connect a Direct API key or bridge --frame-cmd in AI Settings to use Auto-frame.")
          if readBool(s, "photoOpen", false) {
            syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
          }
          emitHostEvent(["type": "openAutoFrameAiSettings"])
        }
        return nil
      }
      let nav0 = readStr(rawStore, "navigation", "orbit")
      let curOrbit0 = readStr(rawStore, "lastCameraOrbit", "")
      var undo: [String: Any] = [
        "navigation": nav0,
        "orbit": curOrbit0.isEmpty ? readStr(rawStore, "pinnedCameraOrbit", "") : curOrbit0,
        "target": readStr(rawStore, "pinnedCameraTarget", ""),
        "fieldOfView": readStr(rawStore, "fieldOfView", ""),
        "maxFieldOfView": readStr(rawStore, "maxFieldOfView", ""),
        "walkFov": readInt(rawStore, "walkFov", 70),
        "eyeHeight": readDouble(rawStore, "frameEyeHeight", 1.65),
        "cameraLensShift": readDouble(rawStore, "cameraLensShift", 0.0),
        "frameLensMm": readInt(rawStore, "frameLensMm", 0),
        "frameIsLevel": readBool(rawStore, "frameIsLevel", false),
        "activeBookmark": readStr(rawStore, "activeBookmark", ""),
      ]
      if nav0 == "walkthrough" || nav0 == "fly",
        let wpStr = lock.withLock({ lastWalkPoseJson }),
        let wp = parseJsonObject(wpStr)
      {
        if let ep = wp["eyePosition"] as? [Any], ep.count >= 3 { undo["eyePosition"] = ep }
        if let yaw = (wp["yawDeg"] as? NSNumber)?.doubleValue, yaw.isFinite { undo["yawDeg"] = yaw }
        if let pitch = (wp["pitchDeg"] as? NSNumber)?.doubleValue, pitch.isFinite { undo["pitchDeg"] = pitch }
        if let eh = (wp["eyeHeight"] as? NSNumber)?.doubleValue, eh.isFinite { undo["eyeHeight"] = eh }
      }
      let undoStr = stringifyJson(undo)
      let (gen, prevTask) = lock.withLock { () -> (Int, Task<Void, Never>?) in
        frameAutoGen += 1
        frameUndoPoseJson = undoStr
        let prev = frameAutoTask
        frameAutoTask = nil
        return (frameAutoGen, prev)
      }
      prevTask?.cancel()
      postState(box) { [self] s in
        s.setState(key: "frameAutoBusy", value: "true")
        s.setState(key: "frameAutoError", value: "")
        s.setState(key: "frameAutoStatus", value: "Step 1/4 · Inspecting scene…")
        s.setState(key: "frameHasUndo", value: "true")
        if readBool(s, "photoMode", false) {
          s.setState(key: "frameOpen", value: "false")
          s.setState(key: "sunOpen", value: "false")
        }
        if readBool(s, "photoOpen", false) {
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
        }
      }
      let task = Task { [self] in
        let rawOrient = readStr(box.store, "photoOrientation", "")
        let vp = await MainActor.run { currentViewportPointsOnMain() }
        let orient = normalizePhotoOrientation(rawOrient, viewportWidth: vp.width, viewportHeight: vp.height)
        let aspectRatio = orient == "portrait" ? "3:4" : "4:3"
        let targetAspect = orient == "portrait" ? (3.0 / 4.0) : (4.0 / 3.0)
        var history: [String] = []
        var summaryJson: String?
        var appliedAny = false
        var appliedOnLastStep = false
        var lastNote = ""
        var hadError = false
        do {
          for step in 1...4 {
            if Task.isCancelled || lock.withLock({ frameAutoGen != gen }) { return }
            postState(box) { s in s.setState(key: "frameAutoStatus", value: "Step \(step)/4 · Capturing view…") }
            let snapJson = try await captureSilentSnapshot(box, maxDimension: 768, targetAspect: targetAspect)
            guard let snap = parseJsonObject(snapJson) else { throw StudioError("Invalid capture payload") }
            if Task.isCancelled || lock.withLock({ frameAutoGen != gen }) { return }
            if step == 1 && (nav0 == "walkthrough" || nav0 == "fly"),
              let wp = snap["walkPose"] as? [String: Any]
            {
              lock.withLock {
                guard frameAutoGen == gen, let curStr = frameUndoPoseJson, var updated = parseJsonObject(curStr) else { return }
                if let ep = wp["eyePosition"] as? [Any], ep.count >= 3 { updated["eyePosition"] = ep }
                if let yaw = (wp["yawDeg"] as? NSNumber)?.doubleValue, yaw.isFinite { updated["yawDeg"] = yaw }
                if let pitch = (wp["pitchDeg"] as? NSNumber)?.doubleValue, pitch.isFinite { updated["pitchDeg"] = pitch }
                if let eh = (wp["eyeHeight"] as? NSNumber)?.doubleValue, eh.isFinite { updated["eyeHeight"] = eh }
                frameUndoPoseJson = stringifyJson(updated)
              }
            }
            if summaryJson == nil {
              summaryJson = await fetchAutoFrameSceneSummaryJson(box)
              if Task.isCancelled || lock.withLock({ frameAutoGen != gen }) { return }
            }
            let nav = readStr(box.store, "navigation", "orbit")
            let co = readStr(box.store, "lastCameraOrbit", "")
            let curOrbit = co.isEmpty ? readStr(box.store, "pinnedCameraOrbit", "") : co
            let curTarget = readStr(box.store, "pinnedCameraTarget", "")
            let sels = parseJsonArray(readStr(box.store, "selections", "[]")).compactMap { ($0 as? [String: Any])?["mesh"] as? String }.prefix(8)
            let summaryObj: Any = summaryJson.flatMap { parseJsonObject($0) } ?? NSNull()
            postState(box) { s in s.setState(key: "frameAutoStatus", value: "Step \(step)/4 · Evaluating framing…") }
            let b64 = (snap["imageBase64"] as? String) ?? ""
            let mime = (snap["mimeType"] as? String) ?? "image/png"
            let fov = (snap["fovDeg"] as? NSNumber)?.doubleValue ?? 30.0
            let proposal: [String: Any]
            if useBridge {
              let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
              let reqObj: [String: Any] = [
                "imageBase64": b64,
                "mimeType": mime,
                "step": step,
                "maxSteps": 4,
                "navigation": nav,
                "orbit": curOrbit,
                "target": curTarget,
                "fovDeg": fov,
                "orientation": orient,
                "aspectRatio": aspectRatio,
                "activeBookmark": readStr(box.store, "activeBookmark", ""),
                "selection": Array(sels),
                "history": history,
                "sceneSummary": summaryObj,
              ]
              let body = try JSONSerialization.data(withJSONObject: reqObj)
              let (code, text) = try await httpRequest(method: "POST", urlStr: apiUrl(base, "/project/frame"), headers: ["Content-Type": "application/json"], body: body)
              guard let parsed = parseJsonObject(text), (200...299).contains(code), jsonBool(parsed["ok"]),
                let prop = parsed["proposal"] as? [String: Any]
              else {
                throw StudioError((parseJsonObject(text)?["error"] as? String) ?? "Auto-frame HTTP \(code)")
              }
              proposal = try parseAutoFrameJsonObj(prop)
            } else {
              let ctx: [String: Any] = [
                "step": step,
                "maxSteps": 4,
                "navigation": nav,
                "orbit": curOrbit,
                "target": curTarget,
                "fovDeg": fov,
                "orientation": orient,
                "aspectRatio": aspectRatio,
                "activeBookmark": readStr(box.store, "activeBookmark", ""),
                "selection": Array(sels),
                "previousCritiques": Array(history.suffix(4)),
                "sceneSummary": summaryObj,
              ]
              let userText = "Evaluate the attached viewport screenshot and return the next camera JSON:\n" + stringifyJson(ctx)
              let respText = try await callDirectVisionAutoFrame(box, imageBase64: b64, mimeType: mime, userText: userText)
              proposal = try parseAutoFrameText(respText)
            }
            if Task.isCancelled || lock.withLock({ frameAutoGen != gen }) { return }
            let done = (proposal["done"] as? Bool) ?? false
            if proposal["orbit"] != nil || proposal["target"] != nil || proposal["eyePosition"] != nil || proposal["fovDeg"] != nil {
              var copy = proposal
              copy["jump"] = true
              applyCameraRelay(box, rawJson: stringifyJson(copy))
              appliedAny = true
              appliedOnLastStep = true
            } else {
              appliedOnLastStep = false
            }
            let rawCrit = (proposal["critique"] as? String) ?? ""
            let note = rawCrit.isEmpty ? (done ? "Framing complete" : "Adjusted camera") : rawCrit
            lastNote = note
            history.append(note)
            postState(box) { s in s.setState(key: "frameAutoStatus", value: note) }
            if done { break }
            try await Task.sleep(nanoseconds: 350_000_000)
            appliedOnLastStep = false
          }
        } catch {
          if Task.isCancelled || lock.withLock({ frameAutoGen != gen }) { return }
          hadError = true
          let msg = String(error.localizedDescription.prefix(220))
          postState(box) { [self] s in
            s.setState(key: "frameAutoError", value: msg)
            s.setState(key: "frameAutoStatus", value: "")
            if readBool(s, "photoOpen", false) {
              syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
            }
          }
        }
        if lock.withLock({ frameAutoGen == gen }) {
          lock.withLock {
            frameAutoTask = nil
            if !appliedAny { frameUndoPoseJson = nil }
          }
          await postStateAsync(box) { s in
            s.setState(key: "frameAutoBusy", value: "false")
            if !appliedAny { s.setState(key: "frameHasUndo", value: "false") }
          }
          if !hadError {
            if appliedAny && readBool(box.store, "photoOpen", false) {
              if appliedOnLastStep { try? await Task.sleep(nanoseconds: 150_000_000) }
              if !Task.isCancelled && lock.withLock({ frameAutoGen == gen }) && readBool(box.store, "photoOpen", false) {
                startPhotoCapture(box, orientationOverride: orient)
              }
            } else if !appliedAny {
              showToast(box, lastNote.isEmpty ? "Framing already looks balanced" : lastNote)
            }
          }
        }
      }
      lock.withLock { if frameAutoGen == gen { frameAutoTask = task } }
      return nil
    }
  }
}
