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
  }
}
