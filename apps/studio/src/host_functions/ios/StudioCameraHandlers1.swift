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
    reg.register("studio.onCameraChange") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let orbit = call.args["orbit"] ?? ""
      let target = (call.args["target"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let phi = (Double(call.args["phi"] ?? "")).flatMap { $0.isFinite ? $0 : nil }
      let pitchDeg = (Double(call.args["pitchDeg"] ?? "")).flatMap { $0.isFinite ? $0 : nil }
      postState(StoreBox(rawStore)) { [self] s in
        let nav = readStr(s, "navigation", "orbit")
        if (nav == "walkthrough" || nav == "fly"), let p = pitchDeg {
          lock.withLock { lastWalkPitchDeg = p }
          s.setState(key: "frameIsLevel", value: abs(p) <= 0.75 ? "true" : "false")
          return
        }
        if frameParseTargetMeters(target) != nil {
          lock.withLock { lastCameraTarget = target }
        }
        if !orbit.isEmpty { s.setState(key: "lastCameraOrbit", value: orbit) }
        let leveled = phi.map { abs($0 - 90.0) <= 0.75 } ?? (!orbit.isEmpty ? frameIsLevelOrbit(orbit) : readBool(s, "frameIsLevel", false))
        s.setState(key: "frameIsLevel", value: leveled ? "true" : "false")
      }
      return nil
    }

    reg.register("studio.setNavigation") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let raw = call.args["mode"] ?? "orbit"
      let mode = (raw == "walkthrough" || raw == "fly") ? raw : "orbit"
      postState(StoreBox(rawStore)) { [self] s in
        lock.withLock { lastWalkPitchDeg = .nan }
        s.setState(key: "navigation", value: mode)
        s.setState(key: "cameraLensShift", value: "0")
        if mode == "orbit" {
          s.setState(key: "fieldOfView", value: readStr(s, "defaultFieldOfView", ""))
        }
      }
      return nil
    }

    reg.register("studio.levelCamera") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      postState(StoreBox(rawStore)) { [self] s in
        let nav = readStr(s, "navigation", "orbit")
        s.setState(key: "viewerBookmarkName", value: "")
        if nav == "walkthrough" || nav == "fly" {
          let pitch = lock.withLock { lastWalkPitchDeg }
          if pitch.isFinite {
            let wf = readDouble(s, "walkFov", 70.0)
            let fov = (wf >= 12.0 && wf <= 110.0) ? wf : 70.0
            let existingShift = readDouble(s, "cameraLensShift", 0.0)
            let res = frameTiltToLensShift(pitchDeg: pitch, fovDeg: fov, existingShift: existingShift)
            s.setState(key: "cameraLensShift", value: String(res.shift))
            lock.withLock { lastWalkPitchDeg = 0.0 }
          }
          emitCameraAction(s, ["level": true, "jump": true])
          s.setState(key: "frameIsLevel", value: "true")
          return
        }
        let cur = readStr(s, "lastCameraOrbit", "")
        let curOrbit = cur.isEmpty ? readStr(s, "pinnedCameraOrbit", "") : cur
        let trackedTarget = lock.withLock { lastCameraTarget }
        let curTarget = trackedTarget.isEmpty ? readStr(s, "pinnedCameraTarget", "") : trackedTarget
        if let po = frameParseOrbit(curOrbit), abs(po.phi - 90.0) > 0.75 {
          if let pt = frameParseTargetMeters(curTarget), let radiusM = frameParseMeters(po.radius), radiusM > 0.001 {
            let fov = frameParseAngleDeg(readStr(s, "fieldOfView", "")).map { max(12.0, min(110.0, $0)) } ?? 30.0
            let existingShift = readDouble(s, "cameraLensShift", 0.0)
            let res = frameTiltToLensShift(pitchDeg: po.phi - 90.0, fovDeg: fov, existingShift: existingShift)
            let dRad = res.absorbedDeltaDeg * Double.pi / 180.0
            let nextRadius = max(0.01, radiusM * cos(dRad))
            let nextTargetY = pt.y - radiusM * sin(dRad)
            let nextOrbit = String(format: "%.2fdeg 90deg %.4fm", locale: posixLocale, po.theta, nextRadius)
            let nextTarget = String(format: "%.4fm %.4fm %.4fm", locale: posixLocale, pt.x, nextTargetY, pt.z)
            s.setState(key: "cameraLensShift", value: String(res.shift))
            s.setState(key: "pinnedCameraOrbit", value: nextOrbit)
            s.setState(key: "lastCameraOrbit", value: nextOrbit)
            s.setState(key: "pinnedCameraTarget", value: nextTarget)
            lock.withLock { lastCameraTarget = nextTarget }
            s.setState(key: "frameIsLevel", value: "true")
            emitCameraAction(s, ["level": true, "orbit": nextOrbit, "target": nextTarget, "jump": true])
            return
          }
          let leveled = frameLevelOrbit(curOrbit)
          s.setState(key: "cameraLensShift", value: "0")
          s.setState(key: "pinnedCameraOrbit", value: leveled)
          s.setState(key: "lastCameraOrbit", value: leveled)
          s.setState(key: "frameIsLevel", value: "true")
          emitCameraAction(s, ["level": true, "orbit": leveled])
          return
        }
        let leveled = frameLevelOrbit(curOrbit)
        s.setState(key: "pinnedCameraOrbit", value: leveled)
        s.setState(key: "lastCameraOrbit", value: leveled)
        s.setState(key: "frameIsLevel", value: "true")
        emitCameraAction(s, ["level": true, "orbit": leveled])
      }
      return nil
    }

    reg.register("studio.setLensMm") { [self] call in
      guard let rawStore = call.stateStore,
        let mm = Double(call.args["mm"] ?? ""), mm.isFinite, mm > 0
      else { return nil }
      let deg = max(12, min(100, Int((2.0 * atan(12.0 / mm) * 180.0 / Double.pi).rounded())))
      postState(StoreBox(rawStore)) { [self] s in
        let nav = readStr(s, "navigation", "orbit")
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "maxFieldOfView", value: "100deg")
        s.setState(key: "frameLensMm", value: String(Int(mm.rounded())))
        if nav == "walkthrough" || nav == "fly" {
          s.setState(key: "walkFov", value: String(deg))
        } else {
          s.setState(key: "fieldOfView", value: "\(deg)deg")
        }
      }
      return nil
    }

    reg.register("studio.setEyeHeight") { [self] call in
      guard let rawStore = call.stateStore,
        let raw = Double(call.args["meters"] ?? ""), raw.isFinite
      else { return nil }
      let meters = max(0.4, min(4.0, raw))
      postState(StoreBox(rawStore)) { [self] s in
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "frameEyeHeight", value: String(meters))
        emitCameraAction(s, ["eyeHeight": meters])
      }
      return nil
    }

    reg.register("studio.centerOnSelection") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let sels = parseJsonArray(readStr(rawStore, "selections", "[]"))
      guard let sel = sels.last as? [String: Any] else { return nil }
      let hx = (sel["hitX"] as? NSNumber)?.doubleValue ?? 0.0
      let hy = (sel["hitY"] as? NSNumber)?.doubleValue ?? 0.0
      let hz = (sel["hitZ"] as? NSNumber)?.doubleValue ?? 0.0
      let target = String(format: "%.4fm %.4fm %.4fm", locale: posixLocale, hx, hy, hz)
      let rawMesh = (sel["mesh"] as? String) ?? ""
      let meshName = rawMesh.isEmpty ? "selection" : rawMesh
      postState(box) { [self] s in
        let cur = readStr(s, "lastCameraOrbit", "")
        let curOrbit = cur.isEmpty ? readStr(s, "pinnedCameraOrbit", "") : cur
        let orbit = readBool(s, "frameIsLevel", false) ? frameLevelOrbit(curOrbit) : curOrbit
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "navigation", value: "orbit")
        s.setState(key: "pinnedCameraTarget", value: target)
        lock.withLock {
          lastCameraTarget = target
          lastWalkPitchDeg = .nan
        }
        if !orbit.isEmpty { s.setState(key: "pinnedCameraOrbit", value: orbit) }
        var act: [String: Any] = ["target": target]
        if !orbit.isEmpty { act["orbit"] = orbit }
        emitCameraAction(s, act)
      }
      showToast(box, "Centered on \(meshName)")
      return nil
    }

    reg.register("studio.squareUpSelection") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let sels = parseJsonArray(readStr(rawStore, "selections", "[]"))
      guard let sel = sels.last as? [String: Any] else { return nil }
      let hx = (sel["hitX"] as? NSNumber)?.doubleValue ?? 0.0
      let hy = (sel["hitY"] as? NSNumber)?.doubleValue ?? 0.0
      let hz = (sel["hitZ"] as? NSNumber)?.doubleValue ?? 0.0
      let nx = (sel["hitNX"] as? NSNumber)?.doubleValue ?? 0.0
      let nz = (sel["hitNZ"] as? NSNumber)?.doubleValue ?? 0.0
      let target = String(format: "%.4fm %.4fm %.4fm", locale: posixLocale, hx, hy, hz)
      let rawMesh = (sel["mesh"] as? String) ?? ""
      let meshName = rawMesh.isEmpty ? "surface" : rawMesh
      let cur = readStr(rawStore, "lastCameraOrbit", "")
      let curOrbit = cur.isEmpty ? readStr(rawStore, "pinnedCameraOrbit", "") : cur
      let radius = frameParseOrbit(curOrbit)?.radius ?? "auto"
      let hasNormal = nx.isFinite && nz.isFinite && hypot(nx, nz) >= 0.15
      let nextOrbit =
        hasNormal
        ? String(format: "%.2fdeg 90deg %@", locale: posixLocale, atan2(nx, nz) * 180.0 / Double.pi, radius)
        : frameLevelOrbit(curOrbit)
      postState(box) { [self] s in
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "navigation", value: "orbit")
        s.setState(key: "pinnedCameraTarget", value: target)
        lock.withLock {
          lastCameraTarget = target
          lastWalkPitchDeg = .nan
        }
        s.setState(key: "pinnedCameraOrbit", value: nextOrbit)
        s.setState(key: "lastCameraOrbit", value: nextOrbit)
        s.setState(key: "frameIsLevel", value: "true")
        emitCameraAction(s, ["target": target, "orbit": nextOrbit, "level": true])
      }
      showToast(box, hasNormal ? "Squared up to \(meshName)" : "Surface normal unavailable — centered & leveled")
      return nil
    }

    reg.register("studio.onBookmarkChange") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let name = call.args["name"] ?? ""
      let rawShift = Double(call.args["lensShift"] ?? "").flatMap { $0.isFinite ? $0 : nil }
      postState(StoreBox(rawStore)) { s in
        s.setState(key: "activeBookmark", value: name)
        if let sh = rawShift {
          s.setState(key: "cameraLensShift", value: String(max(-0.35, min(0.35, sh))))
        }
      }
      return nil
    }

    reg.register("studio.selectBookmark") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let name = (call.args["name"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !name.isEmpty else { return nil }
      let match = lock.withLock {
        savedBookmarks.first { (($0["name"] as? String) ?? "").lowercased() == name.lowercased() }
      }
      let matchJson = match.map { stringifyJson($0) }
      postState(StoreBox(rawStore)) { [self] s in
        s.setState(key: "activeBookmark", value: name)
        guard let mj = matchJson, let m = parseJsonObject(mj) else {
          lock.withLock { lastWalkPitchDeg = .nan }
          s.setState(key: "viewerBookmarkName", value: name)
          s.setState(key: "cameraLensShift", value: "0")
          return
        }
        s.setState(key: "viewerBookmarkName", value: "")
        let rawNavStr = (m["navigation"] as? String) ?? ""
        let rawNav = rawNavStr.isEmpty ? "orbit" : rawNavStr
        let orbit = (m["orbit"] as? String) ?? ""
        let target = (m["target"] as? String) ?? ""
        let hasEyePos = ((m["eyePosition"] as? [Any])?.count ?? 0) >= 3
        let nav = ((rawNav == "walkthrough" || rawNav == "fly") && !hasEyePos && !orbit.isEmpty) ? "orbit" : rawNav
        s.setState(key: "navigation", value: nav)
        if !orbit.isEmpty {
          s.setState(key: "pinnedCameraOrbit", value: orbit)
          s.setState(key: "frameIsLevel", value: frameIsLevelOrbit(orbit) ? "true" : "false")
        }
        if !target.isEmpty { s.setState(key: "pinnedCameraTarget", value: target) }
        let matchPitch = (m["pitchDeg"] as? NSNumber)?.doubleValue
        lock.withLock {
          if !target.isEmpty { lastCameraTarget = target }
          lastWalkPitchDeg = (matchPitch != nil && matchPitch!.isFinite) ? matchPitch! : .nan
        }
        if let fov = (m["fovDeg"] as? NSNumber)?.doubleValue, fov.isFinite {
          s.setState(key: "maxFieldOfView", value: "100deg")
          if nav == "walkthrough" || nav == "fly" {
            s.setState(key: "walkFov", value: String(Int(fov.rounded())))
          } else {
            s.setState(key: "fieldOfView", value: "\(fov)deg")
          }
        }
        if let eh = (m["eyeHeight"] as? NSNumber)?.doubleValue, eh.isFinite {
          s.setState(key: "frameEyeHeight", value: String(eh))
        }
        let rawShift = (m["lensShift"] as? NSNumber)?.doubleValue
        let sh = (rawShift != nil && rawShift!.isFinite) ? max(-0.35, min(0.35, rawShift!)) : 0.0
        s.setState(key: "cameraLensShift", value: String(sh))
        var act: [String: Any] = ["jump": true]
        if !orbit.isEmpty { act["orbit"] = orbit }
        if !target.isEmpty { act["target"] = target }
        if let ep = m["eyePosition"] { act["eyePosition"] = ep }
        if let yaw = m["yawDeg"] { act["yawDeg"] = yaw }
        if let pitch = m["pitchDeg"] { act["pitchDeg"] = pitch }
        if let eh = m["eyeHeight"] { act["eyeHeight"] = eh }
        emitCameraAction(s, act)
      }
      return nil
    }

    reg.register("studio.saveBookmarkView") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let name = String(
        (call.args["name"] ?? "")
          .components(separatedBy: .whitespacesAndNewlines)
          .filter { !$0.isEmpty }
          .joined(separator: " ")
          .prefix(80))
      guard !name.isEmpty else {
        showToast(box, "Enter a name to save this view")
        return nil
      }
      let nav = readStr(rawStore, "navigation", "orbit")
      let cur = readStr(rawStore, "lastCameraOrbit", "")
      let orbit = cur.isEmpty ? readStr(rawStore, "pinnedCameraOrbit", "") : cur
      let target = readStr(rawStore, "pinnedCameraTarget", "")
      let fov: Double? =
        (nav == "walkthrough" || nav == "fly")
        ? readDouble(rawStore, "walkFov", 70.0)
        : Double(readStr(rawStore, "fieldOfView", "").replacingOccurrences(of: "deg", with: "").trimmingCharacters(in: .whitespaces))
      var entry: [String: Any] = ["name": name, "navigation": nav]
      if !orbit.isEmpty { entry["orbit"] = orbit }
      if !target.isEmpty { entry["target"] = target }
      if let f = fov, f.isFinite, f >= 12.0, f <= 110.0 { entry["fovDeg"] = f }
      if nav == "walkthrough" || nav == "fly" {
        entry["eyeHeight"] = readDouble(rawStore, "frameEyeHeight", 1.65)
      }
      let sh = readDouble(rawStore, "cameraLensShift", 0.0)
      if sh.isFinite && abs(sh) > 1e-4 { entry["lensShift"] = max(-0.35, min(0.35, sh)) }
      let existed = lock.withLock {
        mergeBookmarkNameList(sceneList: sceneBookmarkNames, savedList: savedBookmarks)
          .contains { $0.lowercased() == name.lowercased() }
      }
      if isBridgeProjectActive(rawStore) {
        let base = normalizeBaseUrl(readStr(rawStore, "bridgeUrl", ""))
        let body = (try? JSONSerialization.data(withJSONObject: entry)) ?? Data()
        Task { [self] in
          do {
            let (code, respStr) = try await httpRequest(
              method: "POST",
              urlStr: apiUrl(base, "/project/bookmarks"),
              headers: ["Content-Type": "application/json"],
              body: body)
            guard let parsed = parseJsonObject(respStr), (200...299).contains(code),
              jsonBool(parsed["ok"])
            else {
              let msg = (parseJsonObject(respStr)?["error"] as? String) ?? "Failed to save view"
              showToast(box, "Save view failed: \(msg)")
              return
            }
            let list = (parsed["savedBookmarks"] as? [Any])?.compactMap { $0 as? [String: Any] } ?? []
            let listJson = stringifyJson(list)
            postState(box) { [self] s in
              let decoded = parseJsonArray(listJson).compactMap { $0 as? [String: Any] }
              let sc = self.lock.withLock { self.sceneBookmarkNames }
              self.syncBookmarkState(s, sceneList: sc, savedList: decoded)
              s.setState(key: "activeBookmark", value: name)
              s.setState(key: "viewerBookmarkName", value: "")
              s.setState(key: "frameSaveOpen", value: "false")
              s.setState(key: "frameSaveName", value: "")
            }
            showToast(box, (existed ? "Updated \"" : "Saved \"") + name + "\"")
          } catch {
            showToast(box, "Save view failed: \(error.localizedDescription)")
          }
        }
        return nil
      }
      let nextJson: String = lock.withLock {
        var curList = savedBookmarks
        if let idx = curList.firstIndex(where: { (($0["name"] as? String) ?? "").lowercased() == name.lowercased() }) {
          curList[idx] = entry
        } else {
          curList.append(entry)
        }
        if curList.count > 64 { curList = Array(curList.suffix(64)) }
        savedBookmarks = curList
        return stringifyJson(curList)
      }
      defaults.set(nextJson, forKey: bookmarkStorageKey(rawStore))
      postState(box) { [self] s in
        let decoded = parseJsonArray(nextJson).compactMap { $0 as? [String: Any] }
        let sc = self.lock.withLock { self.sceneBookmarkNames }
        self.syncBookmarkState(s, sceneList: sc, savedList: decoded)
        s.setState(key: "activeBookmark", value: name)
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "frameSaveOpen", value: "false")
        s.setState(key: "frameSaveName", value: "")
      }
      showToast(box, (existed ? "Updated \"" : "Saved \"") + name + "\"")
      return nil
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
          openAutoFrameBackendModal(s)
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

    reg.register("studio.cancelAutoFrame") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let prev = lock.withLock { () -> Task<Void, Never>? in
        frameAutoGen += 1
        let t = frameAutoTask
        frameAutoTask = nil
        return t
      }
      prev?.cancel()
      postState(StoreBox(rawStore)) { s in
        s.setState(key: "frameAutoBusy", value: "false")
        s.setState(key: "frameAutoStatus", value: "Auto-frame canceled")
      }
      return nil
    }

    reg.register("studio.undoFrame") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let prevJson = lock.withLock { () -> String? in
        let j = frameUndoPoseJson
        frameUndoPoseJson = nil
        return j
      }
      guard let pj = prevJson else { return nil }
      let box = StoreBox(rawStore)
      postState(box) { [self] s in
        guard let prev = parseJsonObject(pj) else { return }
        s.setState(key: "viewerBookmarkName", value: "")
        let rawNav = (prev["navigation"] as? String) ?? ""
        let prevNav = rawNav.isEmpty ? "orbit" : rawNav
        let orbit = (prev["orbit"] as? String) ?? ""
        let target = (prev["target"] as? String) ?? ""
        s.setState(key: "navigation", value: prevNav)
        s.setState(key: "pinnedCameraOrbit", value: orbit)
        s.setState(key: "lastCameraOrbit", value: orbit)
        s.setState(key: "pinnedCameraTarget", value: target)
        let defFallback = readStr(s, "defaultCameraTarget", "")
        let prevPitch = (prev["pitchDeg"] as? NSNumber)?.doubleValue
        lock.withLock {
          lastCameraTarget = !target.isEmpty ? target : (!defFallback.isEmpty ? defFallback : sceneDefaultTarget)
          lastWalkPitchDeg = (prevPitch != nil && prevPitch!.isFinite) ? prevPitch! : .nan
        }
        s.setState(key: "fieldOfView", value: (prev["fieldOfView"] as? String) ?? "")
        s.setState(key: "maxFieldOfView", value: (prev["maxFieldOfView"] as? String) ?? "")
        s.setState(key: "walkFov", value: String((prev["walkFov"] as? NSNumber)?.intValue ?? 70))
        s.setState(key: "frameEyeHeight", value: String((prev["eyeHeight"] as? NSNumber)?.doubleValue ?? 1.65))
        s.setState(key: "cameraLensShift", value: String((prev["cameraLensShift"] as? NSNumber)?.doubleValue ?? 0.0))
        s.setState(key: "frameLensMm", value: String((prev["frameLensMm"] as? NSNumber)?.intValue ?? 0))
        s.setState(key: "frameIsLevel", value: jsonBool(prev["frameIsLevel"]) ? "true" : "false")
        s.setState(key: "activeBookmark", value: (prev["activeBookmark"] as? String) ?? "")
        s.setState(key: "frameHasUndo", value: "false")
        s.setState(key: "frameAutoStatus", value: "Restored previous view")
        s.setState(key: "frameAutoError", value: "")
        let eyeArr = (prev["eyePosition"] as? [Any]).flatMap { $0.count >= 3 ? $0 : nil }
        let isWalk = prevNav == "walkthrough" || prevNav == "fly"
        if !orbit.isEmpty || !target.isEmpty || (isWalk && eyeArr != nil) {
          var act: [String: Any] = ["jump": true]
          if !orbit.isEmpty { act["orbit"] = orbit }
          if !target.isEmpty { act["target"] = target }
          if isWalk {
            if let ep = eyeArr { act["eyePosition"] = ep }
            if let yaw = (prev["yawDeg"] as? NSNumber)?.doubleValue, yaw.isFinite { act["yawDeg"] = yaw }
            if let pitch = (prev["pitchDeg"] as? NSNumber)?.doubleValue, pitch.isFinite { act["pitchDeg"] = pitch }
            if let eh = (prev["eyeHeight"] as? NSNumber)?.doubleValue, eh.isFinite { act["eyeHeight"] = eh }
          }
          emitCameraAction(s, act)
        }
        if readBool(s, "photoOpen", false) {
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
          Task { [self] in
            try? await Task.sleep(nanoseconds: 150_000_000)
            if readBool(box.store, "photoOpen", false) {
              startPhotoCapture(box, orientationOverride: nil)
            }
          }
        }
      }
      return nil
    }
  }
}
