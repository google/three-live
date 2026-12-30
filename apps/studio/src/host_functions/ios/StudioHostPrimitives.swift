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

private let allowedNonSecretPrefs: Set<String> = [
  "bridgeUrl",
  "backendMode",
  "bridgeSetupRunner",
  "editSpeedMode",
]

private let maxEventBatchBytes = 180_000

extension StudioHostRuntime {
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

  func popEventBatchLocked() -> String {
    var parts: [String] = []
    var totalBytes = 24
    while !pendingHostEvents.isEmpty {
      let next = pendingHostEvents[0]
      let size = next.utf8.count + 2
      if !parts.isEmpty && totalBytes + size > maxEventBatchBytes { break }
      pendingHostEvents.removeFirst()
      parts.append(next)
      totalBytes += size
    }
    let more = !pendingHostEvents.isEmpty ? "true" : "false"
    return "{\"events\":[\(parts.joined(separator: ","))],\"more\":\(more)}"
  }

  func emitHostEvent(_ ev: [String: Any]) {
    let encoded = stringifyJson(ev)
    let isSyncCtx = (ev["type"] as? String) == "syncBridgeContext"
    let wakeup = lock.withLock { () -> (CheckedContinuation<String, Never>, String)? in
      if isSyncCtx, let last = pendingHostEvents.last,
        let lastObj = parseJsonObject(last), (lastObj["type"] as? String) == "syncBridgeContext"
      {
        return nil
      }
      pendingHostEvents.append(encoded)
      if let waiter = hostEventWaiter {
        hostEventWaiter = nil
        return (waiter.cont, popEventBatchLocked())
      }
      return nil
    }
    if let (cont, batchJson) = wakeup {
      cont.resume(returning: batchJson)
    }
  }

  func syncViewerCache(_ viewer: [String: Any]?) {
    guard let viewer else {
      lock.withLock {
        lastViewerMood = ""
        lastViewerSolar = nil
        lastViewerExposure = nil
      }
      return
    }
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

  func registerHostPrimitives(_ reg: HostFunctionRegistry) {
    reg.registerAsync("studio.host.init") { [self] call in
      guard let rawStore = call.stateStore else {
        return HostFunctionReply(resultJson: "{\"alreadyInitialized\":true}")
      }
      let box = StoreBox(rawStore)
      let shouldInit = lock.withLock { () -> Bool in
        if initialized { return false }
        initialized = true
        return true
      }
      guard shouldInit else {
        return HostFunctionReply(resultJson: "{\"alreadyInitialized\":true}")
      }

      let savedUrl = prefString("bridgeUrl", defaultBridgeUrl)
      let savedMode = prefString("backendMode", "bridge")
      let savedSetupRunner = prefString("bridgeSetupRunner", "antigravity")
      let savedSpeed = prefString("editSpeedMode", "auto")
      let savedProvider = prefString("directProvider", "gemini")
      let savedEndpoint = prefString("directEndpoint", "")
      let savedModel = prefString("directModel", "gemini-2.5-flash")
      let savedImageModel = prefString("directImageModel", "")
      let savedKey = readApiKey()
      let savedPhotoProvider = normalizePhotoProvider(prefString("photoProvider", ""))
      let savedPhotoImageModel = prefString("photoImageModel", "")
      let savedPhotoApiKey = readPhotoApiKey()
      #if os(iOS)
        let arAvailable = true
      #else
        let arAvailable = false
      #endif

      let demos = loadDemoManifest()
      let featuredJson = serializeDemos(demos.filter { $0.featured })
      let bundledMeta = serializeDemosMeta(demos)
      let replyJson = stringifyJson([
        "alreadyInitialized": false,
        "platform": "ios",
        "origin": "",
        "href": "",
        "baseHref": "",
        "isHostedCrossOrigin": false,
        "defaultBridgeUrl": defaultBridgeUrl,
        "prefs": [
          "bridgeUrl": savedUrl,
          "backendMode": savedMode,
          "bridgeSetupRunner": savedSetupRunner,
          "editSpeedMode": savedSpeed,
        ],
        "arAvailable": arAvailable,
        "xrDevice": "phone",
        "arPill": true,
        "arIsStill": true,
        "photoCanNativeShare": true,
        "bundledDemos": bundledMeta,
      ])

      await postStateAsync(box) { [self] s in
        s.setState(key: "directProvider", value: savedProvider)
        s.setState(key: "directEndpoint", value: savedEndpoint)
        s.setState(key: "directModel", value: savedModel)
        s.setState(key: "directImageModel", value: savedImageModel)
        s.setState(key: "directApiKey", value: savedKey)
        s.setState(key: "photoProvider", value: savedPhotoProvider)
        s.setState(key: "photoImageModel", value: savedPhotoImageModel)
        s.setState(key: "photoApiKey", value: savedPhotoApiKey)
        s.setState(key: "demoScenes", value: featuredJson)
        updateBackendStatus(s)
        syncPhotoStageLayoutOnMain(s, photoWidth: 0, photoHeight: 0)
        syncCreateMediaCapability(s)
      }
      return HostFunctionReply(resultJson: replyJson)
    }

    reg.registerAsync("studio.host.drainEvents") { [self] call in
      let (cancel, wait) = { () -> (Bool, Bool) in
        let args = parseCallArgs(call)
        return (jsonBool(args["cancel"]), jsonBool(args["wait"]))
      }()
      let closedJson = "{\"events\":[],\"more\":false,\"closed\":true}"
      if cancel {
        let prev = lock.withLock { () -> CheckedContinuation<String, Never>? in
          let old = hostEventWaiter?.cont
          hostEventWaiter = nil
          return old
        }
        prev?.resume(returning: closedJson)
        return HostFunctionReply(resultJson: closedJson)
      }
      let waiterId = lock.withLock { () -> Int in
        hostEventWaiterSeq += 1
        return hostEventWaiterSeq
      }
      let batchJson = await withTaskCancellationHandler {
        await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
          let (immediate, displaced) = self.lock.withLock {
            () -> (String?, CheckedContinuation<String, Never>?) in
            if Task.isCancelled {
              return (closedJson, nil)
            }
            if !self.pendingHostEvents.isEmpty || !wait {
              return (self.popEventBatchLocked(), nil)
            }
            let prev = self.hostEventWaiter?.cont
            self.hostEventWaiter = (id: waiterId, cont: cont)
            return (nil, prev)
          }
          if let immediate {
            cont.resume(returning: immediate)
          } else if let displaced {
            displaced.resume(returning: "{\"events\":[],\"more\":false,\"closed\":false}")
          }
        }
      } onCancel: {
        let cancelled = self.lock.withLock { () -> CheckedContinuation<String, Never>? in
          guard let cur = self.hostEventWaiter, cur.id == waiterId else { return nil }
          self.hostEventWaiter = nil
          return cur.cont
        }
        cancelled?.resume(returning: closedJson)
      }
      return HostFunctionReply(resultJson: batchJson)
    }

    reg.register("studio.host.savePref") { [self] call in
      let args = parseCallArgs(call)
      let key = jsonString(args["key"])
      if allowedNonSecretPrefs.contains(key) {
        let val: String
        if let raw = args["value"], !(raw is NSNull) {
          val = (raw as? String) ?? "\(raw)"
        } else {
          val = ""
        }
        defaults.set(val, forKey: key)
      }
      return nil
    }

    reg.register("studio.host.setBridgeMeta") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let args = parseCallArgs(call)
      let capsList = ((args["capabilities"] as? [Any]) ?? []).compactMap {
        ($0 as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      }.filter { !$0.isEmpty }
      let caps = Set(capsList)
      let pLabel = jsonString(args["photorealLabel"])
      let cLabel = jsonString(args["cyclesLabel"])
      lock.withLock {
        bridgeCapabilities = caps
        bridgePhotorealLabel = pLabel
        bridgeCyclesLabel = cLabel
      }
      postState(box) { [self] s in updateBackendStatus(s) }
      return nil
    }

    reg.registerAsync("studio.host.getBridgeContextMeta") { [self] call in
      guard let rawStore = call.stateStore else { return HostFunctionReply(resultJson: "{}") }
      let box = StoreBox(rawStore)
      let replyJson = await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
        postState(box) { [self] s in
          let (restoring, hasPending) = lock.withLock { (isRestoringVersion, pendingCompile != nil) }
          let payload: [String: Any] = [
            "orbit": readStr(s, "lastCameraOrbit", ""),
            "target": "",
            "isRestoringVersion": restoring,
            "hasPendingCompile": hasPending,
          ]
          cont.resume(returning: stringifyJson(payload))
        }
      }
      return HostFunctionReply(resultJson: replyJson)
    }

    reg.register("studio.host.handleBridgeEvent") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let args = parseCallArgs(call)
      switch jsonString(args["type"]) {
      case "camera":
        if let cam = args["camera"] as? [String: Any] {
          applyCameraRelay(box, rawJson: stringifyJson(cam))
        }
      case "capture_request":
        let reqId = jsonString(args["requestId"])
        if !reqId.isEmpty {
          let base = jsonString(args["base"])
          let maxDim = min(2048, max(128, jsonInt(args["maxDimension"], 768)))
          Task { await self.handleBridgeCaptureRequest(box, base: base, reqId: reqId, maxDim: maxDim) }
        }
      case "bookmarks":
        let sc = (args["sceneBookmarkNames"] as? [Any])?.compactMap {
          ($0 as? String).flatMap { $0.isEmpty ? nil : $0 }
        }
        let sv = (args["savedBookmarks"] as? [Any])?.compactMap { $0 as? [String: Any] }
        lock.withLock {
          if let sc { sceneBookmarkNames = sc }
          if let sv { savedBookmarks = sv }
        }
      case "script_disk_change":
        let base = jsonString(args["base"])
        if readBool(rawStore, "scriptModalOpen", false)
          && readBool(rawStore, "scriptModalIsBridge", false)
        {
          Task { await self.notifyScriptModalDiskChange(box, base: base) }
        }
      case "update_backend":
        postState(box) { [self] s in updateBackendStatus(s) }
      default:
        break
      }
      return nil
    }

    reg.registerAsync("studio.host.dispatchSceneEdit") { [self] call in
      guard let rawStore = call.stateStore else {
        return HostFunctionReply(resultJson: "{\"applied\":false,\"error\":\"Missing store\"}")
      }
      let box = StoreBox(rawStore)
      let patchJson: String? = {
        let args = parseCallArgs(call)
        guard let patch = args["patch"] as? [String: Any] else { return nil }
        return stringifyJson(patch)
      }()
      guard let patchJson else {
        return HostFunctionReply(resultJson: "{\"applied\":false,\"error\":\"Missing patch\"}")
      }
      do {
        let receipt = try await dispatchSceneEdit(box, payloadJson: patchJson)
        let depth = parseArgInt(receipt["undoDepth"]) ?? lock.withLock { localPatchUndoDepth }
        return HostFunctionReply(
          resultJson: stringifyJson([
            "applied": parseArgBool(receipt["applied"]),
            "error": receipt["error"] ?? "",
            "undoDepth": depth,
          ]))
      } catch {
        let depth = lock.withLock { localPatchUndoDepth }
        return HostFunctionReply(
          resultJson: stringifyJson([
            "applied": false,
            "error": error.localizedDescription,
            "undoDepth": depth,
          ]))
      }
    }

    reg.registerAsync("studio.host.consumePointerMods") { _ in
      HostFunctionReply(resultJson: "{\"isMulti\":false}")
    }

    reg.register("studio.host.applySelectionDom") { _ in nil }

    reg.register("studio.host.syncTitle") { _ in nil }

    reg.registerAsync("studio.host.prepareLoad") { [self] call in
      guard let rawStore = call.stateStore else { return HostFunctionReply(resultJson: "{}") }
      let box = StoreBox(rawStore)
      let replyJson: String = {
        let args = parseCallArgs(call)
        switch jsonString(args["mode"]) {
        case "cancelDirectMedia":
          cancelActiveDirectMediaBuild(box, resetEditing: true)
          return "{}"
        case "close":
          cancelActiveDirectMediaBuild(box, resetEditing: true)
          let cancelledFrame = lock.withLock { () -> Task<Void, Never>? in
            pendingDirectImageName = ""
            pendingDirectImageData = nil
            localOverrideSession = false
            frameAutoGen += 1
            frameUndoPoseJson = nil
            lastWalkPoseJson = nil
            let ft = frameAutoTask
            frameAutoTask = nil
            sceneBookmarkNames.removeAll()
            savedBookmarks.removeAll()
            queuedReplayPatchJsons.removeAll()
            activeBridgePendingPatchJsons.removeAll()
            localVersions.removeAll()
            localPatchUndoDepth = 0
            lastViewerMood = ""
            lastViewerSolar = nil
            lastViewerExposure = nil
            loadedDemoId = ""
            loadedDemoSource = ""
            activeModelConfigUrl = ""
            activeExplicitSidecar = nil
            activeSceneThreeLiveApplied = false
            pendingRawGlbThreeLiveJson = nil
            hostOpenedScene = false
            userTouchedMood = false
            userTouchedView = false
            explicitLayersFromBridge = false
            lastCameraTarget = ""
            sceneDefaultTarget = ""
            lastWalkPitchDeg = .nan
            scriptCompileStartedAt = 0
            return ft
          }
          cancelledFrame?.cancel()
          _ = clearPendingCompile()
          return "{}"
        default:
          let preserveView = jsonBool(args["preserveView"])
          let viewer = args["viewer"] as? [String: Any]
          if !preserveView {
            syncViewerCache(viewer)
          } else if viewer != nil {
            syncViewerCache(viewer)
          }
          let exp = (args["explicitConfig"] as? [String: Any]).flatMap { $0.isEmpty ? nil : $0 }
          let sceneThreeLiveApplied = jsonBool(args["sceneThreeLiveApplied"])
          let touchedMood = jsonBool(args["userTouchedMood"])
          let hasTarget = args["sceneDefaultTarget"] != nil && !(args["sceneDefaultTarget"] is NSNull)
          let targetStr = jsonString(args["sceneDefaultTarget"])
          let explicitLayers = jsonBool(args["explicitLayersFromBridge"])
          let isSwitching = jsonBool(args["isSwitchingModel"])
          let queued: [String] = ((args["queuedReplayPatches"] as? [Any]) ?? []).compactMap {
            guard let obj = $0 as? [String: Any] else { return nil }
            return stringifyJson(obj)
          }
          let hasPendingArr = args["activeBridgePendingPatches"] is [Any]
          let pendingArr: [String] = ((args["activeBridgePendingPatches"] as? [Any]) ?? []).compactMap {
            $0 as? String
          }
          let depth = lock.withLock { () -> Int in
            hostOpenedScene = false
            localOverrideSession = false
            if !preserveView {
              activeExplicitSidecar = exp
              activeSceneThreeLiveApplied = sceneThreeLiveApplied
              userTouchedMood = touchedMood
              userTouchedView = false
              if hasTarget {
                sceneDefaultTarget = targetStr
                lastCameraTarget = targetStr
                lastWalkPitchDeg = .nan
              }
            }
            explicitLayersFromBridge = explicitLayers
            loadedDemoId = ""
            loadedDemoSource = ""
            activeModelConfigUrl = ""
            pendingRawGlbThreeLiveJson = nil
            scriptCompileStartedAt = 0
            if isSwitching {
              localPatchUndoDepth = 0
              queuedReplayPatchJsons = queued
            }
            if hasPendingArr {
              activeBridgePendingPatchJsons = pendingArr
            }
            return localPatchUndoDepth
          }
          let prevModelUrl = jsonString(args["prevModelUrl"])
          let resolvedGlb = jsonString(args["resolvedGlb"])
          let alreadyLoaded = !resolvedGlb.isEmpty && prevModelUrl == resolvedGlb
          return stringifyJson([
            "alreadyLoaded": alreadyLoaded,
            "localPatchUndoDepth": depth,
            "capturedOrbit": "",
            "capturedTarget": "",
          ])
        }
      }()
      return HostFunctionReply(resultJson: replyJson)
    }

    reg.registerAsync("studio.host.sceneLoaded") { [self] call in
      guard let rawStore = call.stateStore else { return HostFunctionReply(resultJson: "{}") }
      let box = StoreBox(rawStore)
      let rawArgsJson = call.rawArgsJson
      let fallbackArgs = call.args
      let replyJson = await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
        postState(box) { [self] s in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          if jsonString(args["phase"]) == "read" {
            let snap = lock.withLock {
              () -> (String?, Double, String, [String], [[String: Any]], Bool, Bool, Bool, Bool, Bool, [String: Any]?) in
              let pending = pendingRawGlbThreeLiveJson
              pendingRawGlbThreeLiveJson = nil
              return (
                pending,
                scriptCompileStartedAt,
                pendingCompile?.kind ?? "",
                sceneBookmarkNames,
                savedBookmarks,
                hostOpenedScene,
                explicitLayersFromBridge,
                userTouchedMood,
                userTouchedView,
                activeSceneThreeLiveApplied,
                activeExplicitSidecar
              )
            }
            let rawTlJson = jsonString(args["threeLiveJson"]).trimmingCharacters(in: .whitespacesAndNewlines)
            var threeLiveObj: [String: Any]? = nil
            if let pending = snap.0 {
              threeLiveObj = parseJsonObject(pending)
            } else if !rawTlJson.isEmpty && rawTlJson != "{}" {
              threeLiveObj = parseJsonObject(rawTlJson)
            }
            let bridgeActive = isBridgeProjectActive(s)
            let savedBms = bridgeActive ? snap.4 : loadLocalSavedBookmarks(s)
            let compileStartMs: Int64 = snap.1 > 0 ? Int64((snap.1 * 1000.0).rounded()) : 0
            var out: [String: Any] = [
              "threeLive": threeLiveObj ?? NSNull(),
              "hasViewportModel": true,
              "boundsReadout": "",
              "liveCameraTarget": "",
              "compileStartedAt": compileStartMs,
              "pendingCompileKind": snap.2,
              "sceneBookmarkNames": snap.3,
              "savedBookmarks": savedBms,
              "hostOpenedScene": snap.5,
              "hostExplicitLayersFromBridge": snap.6,
              "hostUserTouchedMood": snap.7,
              "hostUserTouchedView": snap.8,
              "hostSceneThreeLiveApplied": snap.9,
            ]
            if snap.5 {
              let exp = snap.10
              out["hostLastViewerConfig"] = (exp?["viewer"] as? [String: Any]) ?? NSNull()
              out["hostActiveExplicitConfig"] = exp ?? NSNull()
              let hasTitle = !(jsonString(exp?["title"]).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
              let hasSub = !(jsonString(exp?["subtitle"]).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
              out["hostActiveExplicitTitle"] = hasTitle
              out["hostActiveExplicitSubtitle"] = hasSub
            }
            cont.resume(returning: stringifyJson(out))
          } else {
            let viewer = args["viewer"] as? [String: Any]
            syncViewerCache(viewer)
            let applied = jsonBool(args["sceneThreeLiveApplied"])
            let resolvedTarget = jsonString(args["resolvedSceneTarget"]).trimmingCharacters(in: .whitespacesAndNewlines)
            let validTarget = !resolvedTarget.isEmpty && frameParseTargetMeters(resolvedTarget) != nil
            let sc = (args["sceneBookmarkNames"] as? [Any])?.compactMap {
              ($0 as? String).flatMap { $0.isEmpty ? nil : $0 }
            }
            let sv = (args["savedBookmarks"] as? [Any])?.compactMap { $0 as? [String: Any] }
            let queuedJsons = lock.withLock { () -> [String] in
              hostOpenedScene = false
              activeSceneThreeLiveApplied = applied
              scriptCompileStartedAt = 0
              if validTarget {
                sceneDefaultTarget = resolvedTarget
                lastCameraTarget = resolvedTarget
              }
              lastWalkPitchDeg = .nan
              if let sc { sceneBookmarkNames = sc }
              if let sv { savedBookmarks = sv }
              let copy = queuedReplayPatchJsons
              queuedReplayPatchJsons.removeAll()
              return copy
            }
            let pendingUrlJson = completePendingCompileOnMain(
              box, store: s, elapsedLabel: jsonString(args["elapsedLabel"]))
            let queuedObjs: [[String: Any]] = queuedJsons.compactMap { parseJsonObject($0) }
            let pendingUrlObj: Any = pendingUrlJson.flatMap { parseJsonObject($0) } ?? NSNull()
            cont.resume(
              returning: stringifyJson([
                "pendingUrlUpdate": pendingUrlObj,
                "queuedReplayPatches": queuedObjs,
              ]))
          }
        }
      }
      return HostFunctionReply(resultJson: replyJson)
    }

    reg.registerAsync("studio.host.snapshot") { [self] call in
      guard let rawStore = call.stateStore else { return HostFunctionReply(resultJson: "{\"ok\":false}") }
      let box = StoreBox(rawStore)
      let rawArgsJson = call.rawArgsJson
      let op = { jsonString(parseCallArgs(call)["op"]) }()
      switch op {
      case "capture":
        let navId = { jsonInt(parseCallArgs(call)["navId"], 0) }()
        await postStateAsync(box) { [self] s in
          if navId > 0 {
            let snap = captureSceneSnapshot(s)
            lock.withLock { navSnapshots[navId] = snap }
          }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "restore":
        let navId = { jsonInt(parseCallArgs(call)["navId"], 0) }()
        let snap = lock.withLock { navSnapshots[navId] }
        guard let snap else {
          return HostFunctionReply(resultJson: "{\"restored\":false}")
        }
        let replyJson = await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
          postState(box) { [self] s in
            restoreSceneSnapshot(s, snap: snap)
            let state = lock.withLock {
              (
                activeExplicitSidecar, explicitLayersFromBridge, localOverrideSession,
                loadedDemoId, activeModelConfigUrl, localPatchUndoDepth,
                sceneBookmarkNames, savedBookmarks
              )
            }
            let exp = state.0
            let payload: [String: Any] = [
              "restored": true,
              "lastViewerConfig": (exp?["viewer"] as? [String: Any]) ?? NSNull(),
              "activeExplicitConfig": exp ?? NSNull(),
              "activeExplicitTitle": !(jsonString(exp?["title"]).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty),
              "activeExplicitSubtitle": !(jsonString(exp?["subtitle"]).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty),
              "explicitLayersFromBridge": state.1,
              "localOverrideSession": state.2,
              "loadedDemoId": state.3,
              "activeModelConfigUrl": state.4,
              "localPatchUndoDepth": state.5,
              "sceneBookmarkNames": state.6,
              "savedBookmarks": state.7,
            ]
            cont.resume(returning: stringifyJson(payload))
          }
        }
        return HostFunctionReply(resultJson: replyJson)
      case "release":
        let ids: [Int] = {
          let args = parseCallArgs(call)
          return ((args["ids"] as? [Any]) ?? []).map { jsonInt($0, 0) }
        }()
        lock.withLock {
          for id in ids { navSnapshots.removeValue(forKey: id) }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "beginPending":
        let (kind, name, pushHistory, nextCode, pendingUrlJson) = {
          () -> (String, String, Bool, String, String?) in
          let args = parseJsonObject(rawArgsJson) ?? parseCallArgs(call)
          let pUrl = (args["pendingUrlUpdate"] as? [String: Any]).map { stringifyJson($0) }
          return (
            jsonString(args["kind"], "url"),
            jsonString(args["name"]),
            jsonBool(args["pushHistory"]),
            jsonString(args["nextCode"]),
            pUrl
          )
        }()
        await postStateAsync(box) { [self] s in
          let prev = captureSceneSnapshot(s)
          beginPendingCompile(
            box, kind: kind, prev: prev, name: name, pushHistory: pushHistory,
            nextCode: nextCode, pendingUrlUpdateJson: pendingUrlJson)
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "clearPending":
        _ = clearPendingCompile()
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "handleError":
        let msg = { jsonString(parseCallArgs(call)["message"], "Scene error") }()
        handleSceneCompileError(box, message: msg)
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      default:
        return HostFunctionReply(resultJson: "{\"ok\":false}")
      }
    }

    reg.registerAsync("studio.host.openScene") { [self] call in
      guard let rawStore = call.stateStore else { return HostFunctionReply(resultJson: "{\"ok\":false}") }
      let box = StoreBox(rawStore)
      let rawArgsJson = call.rawArgsJson
      let fallbackArgs = call.args
      let op = { jsonString(parseCallArgs(call)["op"]) }()
      switch op {
      case "readUrlInput":
        return HostFunctionReply(resultJson: "{\"value\":\"\"}")
      case "decodeLink":
        let v = { jsonString(parseCallArgs(call)["value"]) }()
        guard v.count <= maxLinkPayloadChars else {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Shared scene link is too large"]))
        }
        let decoded: Data?
        if v.hasPrefix("z:"), let rawBytes = decodeBase64Url(String(v.dropFirst(2))) {
          decoded = inflateRaw(rawBytes, maxBytes: maxLinkScriptBytes)
        } else if v.hasPrefix("b:") {
          decoded = decodeBase64Url(String(v.dropFirst(2)))
        } else {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Unsupported scene link encoding"]))
        }
        guard let data = decoded, data.count <= maxLinkScriptBytes else {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Could not decode shared scene link"]))
        }
        return HostFunctionReply(resultJson: stringifyJson(["code": String(decoding: data, as: UTF8.self)]))
      case "loadDemoSource":
        let (id, file) = { () -> (String, String) in
          let args = parseCallArgs(call)
          return (
            jsonString(args["id"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
            jsonString(args["file"]).trimmingCharacters(in: .whitespacesAndNewlines)
          )
        }()
        let existing = lock.withLock { demoCatalog }
        let list = existing.isEmpty ? loadDemoManifest() : existing
        let preset = list.first(where: {
          $0.id.lowercased() == id
            || $0.aliases.contains(where: { $0.lowercased() == id })
            || (!file.isEmpty && $0.file == file)
        })
        if let preset, let code = await readDemoSource(preset) {
          return HostFunctionReply(resultJson: stringifyJson(["code": code]))
        }
        return HostFunctionReply(resultJson: stringifyJson(["error": "Could not read bundled demo"]))
      case "readGlbHeader":
        let url = { jsonString(parseCallArgs(call)["url"]) }()
        let tlJson = url.isEmpty ? nil : await readGlbThreeLiveJsonFromUrl(url)
        let tlObj: Any = tlJson.flatMap { parseJsonObject($0) } ?? NSNull()
        return HostFunctionReply(resultJson: stringifyJson(["threeLive": tlObj]))
      case "openScript":
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          let demoId = jsonString(args["demoId"])
          lock.withLock { localOverrideSession = demoId.isEmpty }
          openLocalScriptFile(
            box,
            name: jsonString(args["name"], "scene.js"),
            text: jsonString(args["text"]),
            summary: jsonString(args["summary"], "Initial script"),
            silentLoading: jsonBool(args["silentLoading"]),
            sidecar: args["sidecar"] as? [String: Any],
            titleOverride: jsonString(args["title"]),
            subtitleOverride: jsonString(args["subtitle"]),
            demoId: demoId,
            viewerConfig: args["viewerConfig"] as? [String: Any],
            fromController: true,
            onDone: { cont.resume() }
          )
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "openModel":
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          lock.withLock { localOverrideSession = true }
          let sidecar = args["sidecar"] as? [String: Any]
          let explicitSidecar = args.keys.contains("explicitSidecar") ? (args["explicitSidecar"] as? [String: Any]) : sidecar
          openLocalModelFile(
            box,
            uriStr: jsonString(args["uri"]),
            name: jsonString(args["name"], "model.glb"),
            sizeLabel: jsonString(args["sizeLabel"]),
            silentLoading: jsonBool(args["silentLoading"]),
            sidecar: sidecar,
            explicitSidecar: explicitSidecar,
            configUrl: jsonString(args["configUrl"]),
            fromController: true,
            onDone: { cont.resume() }
          )
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      default:
        return HostFunctionReply(resultJson: "{\"ok\":false}")
      }
    }
  }
}
