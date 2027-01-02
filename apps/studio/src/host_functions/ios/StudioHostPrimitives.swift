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
  "directProvider",
  "directEndpoint",
  "directModel",
  "directImageModel",
  "photoProvider",
  "photoImageModel",
]

extension StudioHostRuntime {
  func registerHostPrimitives(_ reg: HostFunctionRegistry) {
    reg.registerAsync("studio.host.init") { [self] call in
      let alreadyReply: (StoreBox?) async -> HostFunctionReply = { [self] storeBox in
        let existing = self.lock.withLock { self.demoCatalog }
        let demos = existing.isEmpty ? self.loadDemoManifest() : existing
        let bundledMeta = self.serializeDemosMeta(demos)
        if let storeBox {
          let currentScenes = self.readStr(storeBox.store, "demoScenes", "").trimmingCharacters(in: .whitespacesAndNewlines)
          if currentScenes.isEmpty || currentScenes == "[]" {
            let featuredJson = self.serializeDemos(demos.filter { $0.featured })
            await self.postStateAsync(storeBox) { s in
              s.setState(key: "demoScenes", value: featuredJson)
            }
          }
        }
        let payload: [String: Any] = [
          "alreadyInitialized": true,
          "platform": "ios",
          "origin": "",
          "href": "",
          "baseHref": "",
          "isHostedCrossOrigin": false,
          "defaultBridgeUrl": self.defaultBridgeUrl,
          "bundledDemos": bundledMeta,
        ]
        return HostFunctionReply(resultJson: self.stringifyJson(payload))
      }
      guard let rawStore = call.stateStore else { return await alreadyReply(nil) }
      let box = StoreBox(rawStore)
      let shouldInit = lock.withLock { () -> Bool in
        activeStateStore = rawStore
        if initialized { return false }
        initialized = true
        return true
      }
      guard shouldInit else { return await alreadyReply(box) }

      let savedUrl = prefString("bridgeUrl", defaultBridgeUrl)
      let savedMode = prefString("backendMode", "bridge")
      let savedSetupRunner = prefString("bridgeSetupRunner", "antigravity")
      let savedSpeed = prefString("editSpeedMode", "auto")
      let savedProvider = prefString("directProvider", "gemini")
      let savedEndpoint = prefString("directEndpoint", "")
      let savedModel = prefString("directModel", "gemini-2.5-flash")
      let savedImageModel = prefString("directImageModel", "")
      let savedPhotoProvider = normalizePhotoProvider(prefString("photoProvider", ""))
      let savedPhotoImageModel = prefString("photoImageModel", "")
      #if os(iOS)
        let arAvailable = true
      #else
        let arAvailable = false
      #endif

      let demos = loadDemoManifest()
      let featuredJson = serializeDemos(demos.filter { $0.featured })
      let bundledMeta = serializeDemosMeta(demos)
      let prefs: [String: String] = [
        "bridgeUrl": savedUrl,
        "backendMode": savedMode,
        "bridgeSetupRunner": savedSetupRunner,
        "editSpeedMode": savedSpeed,
        "directProvider": savedProvider,
        "directEndpoint": savedEndpoint,
        "directModel": savedModel,
        "directImageModel": savedImageModel,
        "photoProvider": savedPhotoProvider,
        "photoImageModel": savedPhotoImageModel,
      ]
      let replyPayload: [String: Any] = [
        "alreadyInitialized": false,
        "platform": "ios",
        "origin": "",
        "href": "",
        "baseHref": "",
        "isHostedCrossOrigin": false,
        "defaultBridgeUrl": defaultBridgeUrl,
        "prefs": prefs,
        "arAvailable": arAvailable,
        "xrDevice": "phone",
        "arPill": true,
        "arIsStill": false,
        "photoCanNativeShare": true,
        "bundledDemos": bundledMeta,
      ]
      let replyJson = stringifyJson(replyPayload)

      await postStateAsync(box) { [self] s in
        s.setState(key: "directProvider", value: savedProvider)
        s.setState(key: "directEndpoint", value: savedEndpoint)
        s.setState(key: "directModel", value: savedModel)
        s.setState(key: "directImageModel", value: savedImageModel)
        s.setState(key: "directApiKey", value: "")
        s.setState(key: "photoProvider", value: savedPhotoProvider)
        s.setState(key: "photoImageModel", value: savedPhotoImageModel)
        s.setState(key: "photoApiKey", value: "")
        s.setState(key: "demoScenes", value: featuredJson)
        syncPhotoStageLayoutOnMain(s, photoWidth: 0, photoHeight: 0)
      }
      return HostFunctionReply(resultJson: replyJson)
    }

    reg.register("studio.host.savePref") { [self] call in
      let args = parseCallArgs(call)
      let key = jsonString(args["key"])
      let allowed = allowedNonSecretPrefs.contains(key) || (key.hasPrefix("bookmarks.") && key.count <= 128)
      if allowed {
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

    reg.registerAsync("studio.host.prepareLoad") { [self] call in
      guard call.stateStore != nil else { return HostFunctionReply(resultJson: "{}") }
      let replyJson: String = {
        let args = parseCallArgs(call)
        switch jsonString(args["mode"]) {
        case "cancelDirectMedia":
          return "{}"
        case "close":
          lock.withLock {
            localOverrideSession = false
            sceneBookmarkNames.removeAll()
            savedBookmarks.removeAll()
            queuedReplayPatchJsons.removeAll()
            activeBridgePendingPatchJsons.removeAll()
            localVersions.removeAll()
            localPatchUndoDepth = 0
            lastViewerMood = ""
            lastViewerSolar = nil
            lastViewerExposure = nil
            lastViewerConfigJson = nil
            loadedDemoId = ""
            loadedDemoSource = ""
            activeModelConfigUrl = ""
            activeDirectSource = ""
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
          }
          _ = clearPendingCompile()
          return "{}"
        default:
          let preserveView = jsonBool(args["preserveView"])
          let viewer = args["viewer"] as? [String: Any]
          if !preserveView || viewer != nil { syncViewerCache(viewer) }
          let exp = (args["explicitConfig"] as? [String: Any]).flatMap { $0.isEmpty ? nil : $0 }
          let sceneThreeLiveApplied = jsonBool(args["sceneThreeLiveApplied"])
          let touchedMood = jsonBool(args["userTouchedMood"])
          let hasTarget = args["sceneDefaultTarget"] != nil && !(args["sceneDefaultTarget"] is NSNull)
          let targetStr = jsonString(args["sceneDefaultTarget"])
          let explicitLayers = jsonBool(args["explicitLayersFromBridge"])
          let isSwitching = jsonBool(args["isSwitchingModel"])
          let queued: [String] = ((args["queuedReplayPatches"] as? [Any]) ?? []).compactMap {
            ($0 as? [String: Any]).map { stringifyJson($0) }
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
              activeDirectSource = ""
              queuedReplayPatchJsons = queued
            }
            if hasPendingArr { activeBridgePendingPatchJsons = pendingArr }
            return localPatchUndoDepth
          }
          let prevModelUrl = jsonString(args["prevModelUrl"])
          let resolvedGlb = jsonString(args["resolvedGlb"])
          let alreadyLoaded = !resolvedGlb.isEmpty && prevModelUrl == resolvedGlb
          let payload: [String: Any] = [
            "alreadyLoaded": alreadyLoaded,
            "localPatchUndoDepth": depth,
            "capturedOrbit": "",
            "capturedTarget": "",
          ]
          return stringifyJson(payload)
        }
      }()
      return HostFunctionReply(resultJson: replyJson)
    }

    reg.registerAsync("studio.host.sceneLoaded") { [self] call in
      guard let rawStore = call.stateStore else { return HostFunctionReply(resultJson: "{}") }
      let box = StoreBox(rawStore)
      let rawArgsJson = call.rawArgsJson
      let fallbackArgs = call.args
      let isReadPhase = self.jsonString(self.parseCallArgsRaw(rawArgsJson, fallbackArgs)["phase"]) == "read"
      var xrTraitsObj: [String: Int]? = nil
      if isReadPhase {
        #if canImport(UIKit) && canImport(RealityKit) && canImport(ThreeLiveRuntime)
          if let handle = try? ThreeLiveViewRegistry.shared.resolve(for: rawStore, viewId: nil) {
            let glb = await MainActor.run { handle.currentGlbData() }
            if let glb {
              xrTraitsObj = self.parseGlbXrTraits(from: glb)
            }
          }
        #endif
      }
      let xrTraitsSnapshot = xrTraitsObj
      let replyJson = await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
        self.postState(box) { [self] s in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          if jsonString(args["phase"]) == "read" {
            let snap = lock.withLock {
              () -> (String?, Double, String, [String], [[String: Any]], Bool, Bool, Bool, Bool, Bool, [String: Any]?, String?) in
              let pending = pendingRawGlbThreeLiveJson
              pendingRawGlbThreeLiveJson = nil
              return (
                pending, scriptCompileStartedAt, pendingCompile?.kind ?? "",
                sceneBookmarkNames, savedBookmarks, hostOpenedScene,
                explicitLayersFromBridge, userTouchedMood, userTouchedView,
                activeSceneThreeLiveApplied, activeExplicitSidecar, lastViewerConfigJson
              )
            }
            let rawTlJson = jsonString(args["threeLiveJson"]).trimmingCharacters(in: .whitespacesAndNewlines)
            let threeLiveObj: [String: Any]? =
              snap.0.flatMap { parseJsonObject($0) }
              ?? ((!rawTlJson.isEmpty && rawTlJson != "{}") ? parseJsonObject(rawTlJson) : nil)
            let savedBms = isBridgeProjectActive(s) ? snap.4 : loadLocalSavedBookmarks(s)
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
            if let xrTraitsSnapshot {
              out["xrTraits"] = xrTraitsSnapshot
            }
            if snap.5 {
              let exp = snap.10
              let viewerObj = snap.11.flatMap { parseJsonObject($0) } ?? (exp?["viewer"] as? [String: Any])
              out["hostLastViewerConfig"] = viewerObj ?? NSNull()
              out["hostActiveExplicitConfig"] = exp ?? NSNull()
              out["hostActiveExplicitTitle"] = !(jsonString(exp?["title"]).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
              out["hostActiveExplicitSubtitle"] = !(jsonString(exp?["subtitle"]).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            cont.resume(returning: stringifyJson(out))
          } else {
            syncViewerCache(args["viewer"] as? [String: Any])
            let applied = jsonBool(args["sceneThreeLiveApplied"])
            let resolvedTarget = jsonString(args["resolvedSceneTarget"]).trimmingCharacters(in: .whitespacesAndNewlines)
            let validTarget = !resolvedTarget.isEmpty && isValidTargetMeters(resolvedTarget)
            let sc = (args["sceneBookmarkNames"] as? [Any])?.compactMap { ($0 as? String).flatMap { $0.isEmpty ? nil : $0 } }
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
            let pendingUrlJson = completePendingCompileOnMain(box, store: s, elapsedLabel: jsonString(args["elapsedLabel"]))
            let queuedObjs: [[String: Any]] = queuedJsons.compactMap { parseJsonObject($0) }
            let pendingUrlObj: Any = pendingUrlJson.flatMap { parseJsonObject($0) } ?? NSNull()
            let payload: [String: Any] = [
              "pendingUrlUpdate": pendingUrlObj,
              "queuedReplayPatches": queuedObjs,
            ]
            cont.resume(returning: stringifyJson(payload))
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
        guard let snap = lock.withLock({ navSnapshots[navId] }) else {
          return HostFunctionReply(resultJson: "{\"restored\":false}")
        }
        let replyJson = await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
          postState(box) { [self] s in
            restoreSceneSnapshot(s, snap: snap)
            cont.resume(returning: buildRestoreReplyJson())
          }
        }
        return HostFunctionReply(resultJson: replyJson)
      case "closePending":
        let kinds: Set<String> = { Set(((parseCallArgs(call)["kinds"] as? [Any]) ?? []).compactMap { $0 as? String }) }()
        let pending = lock.withLock { pendingCompile.map { ($0.kind, $0.token) } }
        guard let pending, kinds.contains(pending.0),
          let restore = clearPendingCompile(expectedToken: pending.1)?.prev
        else { return HostFunctionReply(resultJson: "{\"restored\":false}") }
        let replyJson = await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
          postState(box) { [self] s in
            restoreSceneSnapshot(s, snap: restore)
            cont.resume(returning: buildRestoreReplyJson())
          }
        }
        return HostFunctionReply(resultJson: replyJson)
      case "localRestorePlan":
        let vid = { jsonString(parseCallArgs(call)["versionId"]) }()
        return HostFunctionReply(resultJson: buildLocalRestorePlanJson(vid))
      case "applyLocalRestore":
        let (vid, reloadBase) = { () -> (String, Bool) in
          let args = parseCallArgs(call)
          return (jsonString(args["versionId"]), jsonBool(args["reloadBase"]))
        }()
        return HostFunctionReply(resultJson: await applyLocalRestore(box, versionId: vid, reloadBase: reloadBase))
      case "release":
        let ids: [Int] = { ((parseCallArgs(call)["ids"] as? [Any]) ?? []).map { jsonInt($0, 0) } }()
        lock.withLock { for id in ids { navSnapshots.removeValue(forKey: id) } }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "beginPending":
        let (kind, name, pushHistory, nextCode, pendingUrlJson) = {
          () -> (String, String, Bool, String, String?) in
          let args = parseJsonObject(rawArgsJson) ?? parseCallArgs(call)
          return (
            jsonString(args["kind"], "url"),
            jsonString(args["name"]),
            jsonBool(args["pushHistory"]),
            jsonString(args["nextCode"]),
            (args["pendingUrlUpdate"] as? [String: Any]).map { stringifyJson($0) }
          )
        }()
        await postStateAsync(box) { [self] s in
          _ = beginPendingCompile(
            box, kind: kind, prev: captureSceneSnapshot(s), name: name,
            pushHistory: pushHistory, nextCode: nextCode, pendingUrlUpdateJson: pendingUrlJson)
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "clearPending":
        _ = clearPendingCompile()
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "handleError":
        let msg = { jsonString(parseCallArgs(call)["message"], "Scene error") }()
        handleSceneCompileError(box, message: msg)
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "status":
        let (restoring, hasPending) = lock.withLock { (isRestoringVersion, pendingCompile != nil) }
        return HostFunctionReply(resultJson: stringifyJson(["isRestoringVersion": restoring, "hasPendingCompile": hasPending]))
      case "syncBookmarks":
        let (scJson, svJson) = { () -> (String?, String?) in
          let args = parseCallArgs(call)
          return (
            (args["sceneBookmarkNames"] as? [Any]).map { stringifyJson($0) },
            (args["savedBookmarks"] as? [Any]).map { stringifyJson($0) }
          )
        }()
        lock.withLock {
          if let scJson {
            sceneBookmarkNames = parseJsonArray(scJson).compactMap { ($0 as? String).flatMap { $0.isEmpty ? nil : $0 } }
          }
          if let svJson {
            savedBookmarks = parseJsonArray(svJson).compactMap { $0 as? [String: Any] }
          }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "captureTemp":
        let snapId = await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
          postState(box) { [self] s in
            let snap = captureSceneSnapshot(s)
            let id = lock.withLock { () -> String in
              tempSnapSeq += 1
              let key = "t_\(tempSnapSeq)"
              if tempSnapOrder.count >= 16 {
                let oldest = tempSnapOrder.removeFirst()
                tempSnapshots.removeValue(forKey: oldest)
              }
              tempSnapOrder.append(key)
              tempSnapshots[key] = snap
              return key
            }
            cont.resume(returning: id)
          }
        }
        return HostFunctionReply(resultJson: stringifyJson(["snapId": snapId]))
      case "restoreTemp":
        let snapId = { jsonString(parseCallArgs(call)["snapId"]) }()
        let snap = lock.withLock { () -> SceneSnapshot? in
          tempSnapOrder.removeAll { $0 == snapId }
          return tempSnapshots.removeValue(forKey: snapId)
        }
        guard let snap else { return HostFunctionReply(resultJson: "{\"restored\":false}") }
        let replyJson = await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
          postState(box) { [self] s in
            restoreSceneSnapshot(s, snap: snap)
            cont.resume(returning: buildRestoreReplyJson())
          }
        }
        return HostFunctionReply(resultJson: replyJson)
      case "releaseTemp":
        let snapId = { jsonString(parseCallArgs(call)["snapId"]) }()
        lock.withLock {
          tempSnapOrder.removeAll { $0 == snapId }
          tempSnapshots.removeValue(forKey: snapId)
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "pushLocalVersion":
        let (kind, summary, blobId, inlineCode, patchJson, initialSource) = {
          () -> (String, String, String, String, String, String) in
          let args = parseCallArgs(call)
          return (
            jsonString(args["kind"], "code"),
            jsonString(args["summary"]),
            jsonString(args["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines),
            jsonString(args["code"]),
            (args["patchJson"] as? String) ?? "",
            jsonString(args["initialSource"])
          )
        }()
        if kind == "patch" {
          pushLocalVersion(box, kind: "patch", code: nil, summary: summary, patchJson: patchJson.isEmpty ? nil : patchJson)
        } else {
          let code = !blobId.isEmpty ? (readBlobUtf8(box.store, blobId: blobId) ?? "") : inlineCode
          let isEmpty = lock.withLock { localVersions.isEmpty }
          if isEmpty {
            let active = lock.withLock { activeDirectSource }
            let seed = !initialSource.isEmpty ? initialSource : (!active.isEmpty ? active : readStr(box.store, "inlineCode", ""))
            if !seed.isEmpty { resetLocalVersions(box, kind: "code", code: seed, summary: "Initial script") }
          }
          pushLocalVersion(box, kind: "code", code: code, summary: summary)
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "setActiveDirectSource":
        let (blobId, codeArg) = { () -> (String, String) in
          let args = parseCallArgs(call)
          return (jsonString(args["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines), jsonString(args["code"]))
        }()
        let next = !blobId.isEmpty ? (readBlobUtf8(box.store, blobId: blobId) ?? "") : codeArg
        lock.withLock { activeDirectSource = next }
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
      case "decodeLegacyB64":
        let payload = { jsonString(parseCallArgsRaw(rawArgsJson, fallbackArgs)["payload"]) }()
        return HostFunctionReply(resultJson: decodeLegacyB64Json(payload))
      case "resolveSource":
        let src = await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
          postState(box) { [self] s in
            let active = lock.withLock { activeDirectSource }
            cont.resume(returning: !active.isEmpty ? active : readStr(s, "inlineCode", ""))
          }
        }
        if src.isEmpty { return HostFunctionReply(resultJson: "{\"code\":\"\",\"blobId\":\"\",\"owned\":false}") }
        if src.utf8.count <= studioMaxHostWireBytes {
          let inlineJson = stringifyJson(["code": src, "blobId": "", "owned": false])
          if studioFitsHostJson(inlineJson) {
            return HostFunctionReply(resultJson: inlineJson)
          }
        }
        let data = Data(src.utf8)
        do {
          let handle = try AetherBlobRegistry.shared.register(
            store: box.store, data: data, mimeType: "text/javascript", name: "scene.js", owner: studioTrustedBlobOwner
          )
          return HostFunctionReply(resultJson: stringifyJson(["code": "", "blobId": handle.blobId, "owned": true]))
        } catch {
          return HostFunctionReply(resultJson: stringifyJson(["error": error.localizedDescription]))
        }
      case "readAsset":
        let (relPath, asBlob, mime) = { () -> (String, Bool, String) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (jsonString(args["path"]), jsonBool(args["asBlob"]), jsonString(args["mimeType"]))
        }()
        return HostFunctionReply(resultJson: readBundledAssetIosJson(box.store, relPath: relPath, asBlob: asBlob, mimeType: mime))
      case "prepareDirectMedia":
        let (label, scriptName) = { () -> (String, String) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (jsonString(args["label"], "scene"), jsonString(args["scriptName"]))
        }()
        await prepareDirectMediaIos(box, label: label, scriptNameOverride: scriptName)
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "finalizeDirectMedia":
        let (blobId, codeArg, label, summary) = { () -> (String, String, String, String) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (
            jsonString(args["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines),
            jsonString(args["code"]),
            jsonString(args["label"], "scene"),
            jsonString(args["summary"])
          )
        }()
        let code = !blobId.isEmpty ? (readBlobUtf8(box.store, blobId: blobId) ?? "") : codeArg
        lock.withLock { activeDirectSource = code }
        resetLocalVersions(box, kind: "code", code: code, summary: summary.isEmpty ? "From \(label)" : summary)
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "executeScript":
        let (blobId, codeArg, name) = { () -> (String, String, String) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (
            jsonString(args["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines),
            jsonString(args["code"]),
            jsonString(args["name"], "scene.js")
          )
        }()
        let code = !blobId.isEmpty ? (readBlobUtf8(box.store, blobId: blobId) ?? "") : codeArg
        guard !code.isEmpty else {
          return HostFunctionReply(resultJson: "{\"ok\":false,\"error\":\"Empty script\"}")
        }
        lock.withLock { scriptCompileStartedAt = Date().timeIntervalSince1970 }
        let same = await withCheckedContinuation { (cont: CheckedContinuation<Bool, Never>) in
          postState(box) { [self] s in
            let isSame = readStr(s, "inlineCode", "") == code
            s.setState(key: "modelUrl", value: "")
            s.setState(key: "inlineCode", value: isSame ? "" : code)
            s.setState(key: "entryFile", value: name)
            s.setState(key: "modelFile", value: "")
            s.setState(key: "hasModel", value: "true")
            s.setState(key: "canShareLink", value: "true")
            cont.resume(returning: isSame)
          }
        }
        if same {
          try? await Task.sleep(nanoseconds: 16_000_000)
          await postStateAsync(box) { s in s.setState(key: "inlineCode", value: code) }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "openBlob":
        let (blobId, kind, name, sizeLabel, summary) = { () -> (String, String, String, String, String) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          let k = jsonString(args["kind"], "model")
          return (
            jsonString(args["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines),
            k,
            jsonString(args["name"], k == "script" ? "scene.js" : "model.glb"),
            jsonString(args["sizeLabel"]),
            jsonString(args["summary"], "Initial script")
          )
        }()
        return HostFunctionReply(resultJson: await openBlobIos(box, blobId: blobId, kind: kind, name: name, sizeLabel: sizeLabel, summary: summary))
      case "openGltfBundle":
        let (gltfBlobId, gltfName, entriesJson) = { () -> (String, String, String) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (
            jsonString(args["gltfBlobId"]).trimmingCharacters(in: .whitespacesAndNewlines),
            jsonString(args["gltfName"], "scene.gltf"),
            (args["entries"] as? [Any]).map { stringifyJson($0) } ?? "[]"
          )
        }()
        return HostFunctionReply(resultJson: await openGltfBundleIos(box, gltfBlobId: gltfBlobId, gltfName: gltfName, entriesJson: entriesJson))
      case "shareMeta":
        let replyJson = await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
          postState(box) { [self] s in
            let meta = lock.withLock {
              (localPatchUndoDepth, loadedDemoId, loadedDemoSource, activeModelConfigUrl, activeDirectSource)
            }
            let src = !meta.4.isEmpty ? meta.4 : readStr(s, "inlineCode", "")
            let bytes = src.utf8.count
            let candidate = bytes <= studioMaxHostWireBytes ? src : ""
            let isUnmodifiedDemo = !meta.1.isEmpty && src == meta.2
            let sourceTooLarge = bytes > maxLinkScriptBytes
            let fullPayload: [String: Any] = [
              "undoDepth": meta.0,
              "loadedDemoId": meta.1,
              "isUnmodifiedDemo": isUnmodifiedDemo,
              "activeDirectSource": candidate,
              "sourceTooLarge": sourceTooLarge,
              "activeModelConfigUrl": meta.3,
            ]
            let fullJson = stringifyJson(fullPayload)
            let safeJson: String
            if candidate.isEmpty || studioFitsHostJson(fullJson) {
              safeJson = fullJson
            } else {
              let trimmedPayload: [String: Any] = [
                "undoDepth": meta.0,
                "loadedDemoId": meta.1,
                "isUnmodifiedDemo": isUnmodifiedDemo,
                "activeDirectSource": "",
                "sourceTooLarge": sourceTooLarge,
                "activeModelConfigUrl": meta.3,
              ]
              safeJson = stringifyJson(trimmedPayload)
            }
            cont.resume(returning: safeJson)
          }
        }
        return HostFunctionReply(resultJson: replyJson)
      case "executeInline":
        let (code, target) = { () -> (String, String) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          return (jsonString(args["code"]), jsonString(args["target"], "scene.js"))
        }()
        lock.withLock {
          activeDirectSource = code
          scriptCompileStartedAt = Date().timeIntervalSince1970
        }
        let same = await withCheckedContinuation { (cont: CheckedContinuation<Bool, Never>) in
          postState(box) { [self] s in
            let isSame = readStr(s, "inlineCode", "") == code
            s.setState(key: "modelUrl", value: "")
            s.setState(key: "inlineCode", value: isSame ? "" : code)
            s.setState(key: "entryFile", value: target)
            s.setState(key: "modelFile", value: "")
            s.setState(key: "canShareLink", value: "true")
            cont.resume(returning: isSame)
          }
        }
        if same {
          try? await Task.sleep(nanoseconds: 16_000_000)
          await postStateAsync(box) { s in s.setState(key: "inlineCode", value: code) }
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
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
        if let preset {
          let lowerFile = preset.file.lowercased()
          if lowerFile.hasSuffix(".glb") || lowerFile.hasSuffix(".gltf") {
            return HostFunctionReply(resultJson: stringifyJson(resolveDemoGlbPayload(preset, box: box)))
          }
          if let code = await readDemoSource(preset) {
            return HostFunctionReply(resultJson: stringifyJson(["code": code]))
          }
        }
        return HostFunctionReply(resultJson: stringifyJson(["error": "Could not read bundled demo"]))
      case "readGlbHeader":
        let url = { jsonString(parseCallArgs(call)["url"]) }()
        let tlJson = url.isEmpty ? nil : await readGlbThreeLiveJsonFromUrl(url)
        let tlObj: Any = tlJson.flatMap { parseJsonObject($0) } ?? NSNull()
        let payload: [String: Any] = ["threeLive": tlObj]
        return HostFunctionReply(resultJson: stringifyJson(payload))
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
          let demoId = jsonString(args["demoId"]).trimmingCharacters(in: .whitespacesAndNewlines)
          lock.withLock { localOverrideSession = demoId.isEmpty }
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
            demoId: demoId,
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
