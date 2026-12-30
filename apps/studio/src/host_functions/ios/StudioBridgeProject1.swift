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
  func stopProjectEvents() {
    let prev = lock.withLock { () -> Task<Void, Never>? in
      eventsGeneration += 1
      let t = activeEventsTask
      activeEventsTask = nil
      return t
    }
    prev?.cancel()
  }

  func reportPatchFailure(_ box: StoreBox, prefix: String, message: String?) {
    let raw = (message ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let msg = raw.isEmpty ? "Fast patch was rejected by viewer" : raw
    postState(box) { s in s.setState(key: "editError", value: "\(prefix): \(msg)") }
    showToast(box, "\(prefix): \(msg)")
  }

  func applyGlbOnlyLiveUpdate(_ box: StoreBox, ev: [String: Any], projObj: [String: Any]) async {
    let reason = jsonString(ev["reason"])
    if reason == "patch" && !jsonBool(ev["rebuilt"]), var patchObj = ev["patch"] as? [String: Any] {
      patchObj["autoAccept"] = true
      do {
        let r = try await dispatchSceneEdit(box, payloadJson: stringifyJson(patchObj))
        if !parseArgBool(r["applied"]) {
          reportPatchFailure(box, prefix: "Patch error", message: r["error"])
        }
      } catch {
        reportPatchFailure(box, prefix: "Patch error", message: error.localizedDescription)
      }
    } else if reason == "restore" {
      while lock.withLock({ localPatchUndoDepth }) > 0 {
        guard let r = try? await dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}"),
          parseArgBool(r["applied"])
        else { break }
      }
      if let pending = projObj["pendingPatches"] as? [Any] {
        for rawPatch in pending {
          guard var p = rawPatch as? [String: Any] else { continue }
          p["autoAccept"] = true
          do {
            let r = try await dispatchSceneEdit(box, payloadJson: stringifyJson(p))
            if !parseArgBool(r["applied"]) {
              reportPatchFailure(box, prefix: "Patch replay failed", message: r["error"])
              break
            }
          } catch {
            reportPatchFailure(box, prefix: "Patch replay failed", message: error.localizedDescription)
            break
          }
        }
      }
    }
  }

  func startProjectEvents(_ box: StoreBox, base: String) {
    let (gen, prev, hasEvents) = lock.withLock { () -> (Int, Task<Void, Never>?, Bool) in
      eventsGeneration += 1
      let g = eventsGeneration
      let t = activeEventsTask
      activeEventsTask = nil
      return (g, t, bridgeCapabilities.contains("events"))
    }
    prev?.cancel()
    guard hasEvents, let url = URL(string: apiUrl(base, "/events")) else { return }
    let task = Task { [self] in
      guard lock.withLock({ eventsGeneration == gen }) else { return }
      var req = URLRequest(url: url)
      req.httpMethod = "GET"
      req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
      req.cachePolicy = .reloadIgnoringLocalCacheData
      do {
        let (bytes, response) = try await sseSession.bytes(for: req)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
          return
        }
        for try await line in bytes.lines {
          if Task.isCancelled || !lock.withLock({ eventsGeneration == gen }) { break }
          guard line.hasPrefix("data:") else { continue }
          let payload = String(line.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
          guard let ev = parseJsonObject(payload) else { continue }
          let evType = jsonString(ev["type"])
          if evType == "project_updated", let projObj = ev["project"] as? [String: Any] {
            if readBool(box.store, "isEditing", false) || lock.withLock({ isRestoringVersion }) { continue }
            if !readBool(box.store, "hasModel", false) || !isBridgeProjectActive(box.store) { continue }
            let nextVer = jsonString(ev["versionId"], jsonString(projObj["activeVersionId"]))
            let curVer = readStr(box.store, "activeVersionId", "")
            let rawGlb = jsonString(projObj["glbUrl"])
            let nextUrl = rawGlb.isEmpty ? "" : apiUrl(base, rawGlb)
            let curUrl = readStr(box.store, "modelUrl", "")
            if !nextVer.isEmpty && nextVer == curVer && nextUrl == curUrl { continue }
            let projJson = stringifyJson(projObj)
            applyProject(box, projectJson: projJson, base: base, preserveView: true)
            if readBool(box.store, "scriptModalOpen", false) && readBool(box.store, "scriptModalIsBridge", false) {
              Task { await self.notifyScriptModalDiskChange(box, base: base) }
            }
            if !curUrl.isEmpty && nextUrl == curUrl {
              await applyGlbOnlyLiveUpdate(box, ev: ev, projObj: projObj)
            }
            let summary = jsonString(ev["summary"], nextVer.isEmpty ? "Scene reloaded" : "Updated \(nextVer)")
            showToast(box, "Live reload · \(summary)")
          } else if evType == "camera", let camObj = ev["camera"] as? [String: Any] {
            if !isBridgeProjectActive(box.store) || !readBool(box.store, "hasModel", false) { continue }
            applyCameraRelay(box, rawJson: stringifyJson(camObj))
          } else if evType == "capture_request" {
            if !isBridgeProjectActive(box.store) || !readBool(box.store, "hasModel", false) { continue }
            let reqId = jsonString(ev["requestId"])
            if !reqId.isEmpty {
              let maxDim = max(128, min(2048, (ev["maxDimension"] as? NSNumber)?.intValue ?? 768))
              Task { [self] in await handleBridgeCaptureRequest(box, base: base, reqId: reqId, maxDim: maxDim) }
            }
          } else if evType == "bookmarks", let arr = ev["savedBookmarks"] as? [Any] {
            if !isBridgeProjectActive(box.store) { continue }
            let listJson = stringifyJson(arr)
            postState(box) { [self] s in
              let decoded = parseJsonArray(listJson).compactMap { $0 as? [String: Any] }
              let sc = self.lock.withLock { self.sceneBookmarkNames }
              self.syncBookmarkState(s, sceneList: sc, savedList: decoded)
            }
          } else if evType == "watch_error" {
            let msg = jsonString(ev["message"])
            if !msg.isEmpty { showToast(box, "Watch build failed: \(msg)") }
          }
        }
      } catch {
        // Ignore stream cancellation or disconnect.
      }
    }
    let stillCurrent = lock.withLock { () -> Bool in
      guard eventsGeneration == gen else { return false }
      activeEventsTask = task
      return true
    }
    if !stillCurrent { task.cancel() }
  }

  func isBridgeProjectActive(_ store: StateStore) -> Bool {
    guard readBool(store, "bridgeConnected", false) else { return false }
    guard readStr(store, "activeDemoId", "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return false
    }
    return lock.withLock { !localOverrideSession }
  }

  func syncBridgeContext(_ box: StoreBox, selections: [[String: Any]]) {
    guard isBridgeProjectActive(box.store), readBool(box.store, "hasModel", false) else { return }
    let hasCtx = lock.withLock { bridgeCapabilities.contains("context") }
    guard hasCtx else { return }
    let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
    guard !base.isEmpty else { return }
    let names = selections.compactMap { ($0["mesh"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    var payload: [String: Any] = [
      "selection": names,
      "prompt": readStr(box.store, "promptText", ""),
    ]
    if let last = selections.last,
      let hx = last["hitX"] as? Double,
      let hy = last["hitY"] as? Double,
      let hz = last["hitZ"] as? Double,
      hx.isFinite, hy.isFinite, hz.isFinite
    {
      payload["hitPoint"] = [hx, hy, hz]
    }
    var cam: [String: Any] = [:]
    let orbit = readStr(box.store, "lastCameraOrbit", "")
    if !orbit.isEmpty { cam["orbit"] = orbit }
    let nav = readStr(box.store, "navigation", "orbit")
    if !nav.isEmpty { cam["navigation"] = nav }
    let bm = readStr(box.store, "activeBookmark", "")
    if !bm.isEmpty { cam["bookmark"] = bm }
    if !cam.isEmpty { payload["camera"] = cam }
    guard let body = try? JSONSerialization.data(withJSONObject: payload) else { return }
    Task { [self] in
      _ = try? await httpRequest(
        method: "POST",
        urlStr: apiUrl(base, "/context"),
        headers: ["Content-Type": "application/json"],
        body: body)
    }
  }

  func connectBridge(_ box: StoreBox, rawUrl: String, silent: Bool) async {
    let base = normalizeBaseUrl(rawUrl)
    defaults.set(base, forKey: "bridgeUrl")
    await postStateAsync(box) { [self] s in
      s.setState(key: "bridgeUrl", value: base)
      s.setState(key: "bridgeMcpCmd", value: buildBridgeMcpCmd(base))
    }
    guard !base.isEmpty else { return }
    do {
      let (code, text) = try await httpRequest(method: "GET", urlStr: apiUrl(base, "/health"))
      guard (200..<300).contains(code) else { throw StudioError("HTTP \(code)") }
      guard let health = parseJsonObject(text), jsonBool(health["ok"]) else {
        throw StudioError("Unexpected health response")
      }
      let caps = Set(
        ((health["capabilities"] as? [Any]) ?? []).compactMap {
          ($0 as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        }.filter { !$0.isEmpty }
      )
      let photoMeta = health["photoreal"] as? [String: Any]
      let pLabel = jsonString(photoMeta?["label"], jsonString(photoMeta?["model"], jsonString(photoMeta?["provider"])))
        .trimmingCharacters(in: .whitespacesAndNewlines)
      let cyclesMeta = health["cycles"] as? [String: Any]
      let cLabel = jsonString(cyclesMeta?["label"], jsonString(cyclesMeta?["provider"]))
        .trimmingCharacters(in: .whitespacesAndNewlines)
      lock.withLock {
        bridgeCapabilities = caps
        bridgePhotorealLabel = pLabel
        bridgeCyclesLabel = cLabel
      }
      let liveWatch = jsonBool(health["watch"]) || caps.contains("live-watch")
      let preserveDirect = silent && readStr(box.store, "backendMode", "bridge") == "direct"
      let agent = jsonString(health["agent"], "")
      await postStateAsync(box) { [self] s in
        s.setState(key: "bridgeConnected", value: "true")
        s.setState(key: "bridgeAgent", value: agent)
        s.setState(key: "bridgeLiveWatch", value: liveWatch ? "true" : "false")
        if !preserveDirect { s.setState(key: "backendMode", value: "bridge") }
        s.setState(key: "bridgeError", value: "")
        if caps.contains("auto-frame") && readStr(s, "backendModalContext", "") == "auto-frame" {
          s.setState(key: "backendModalNotice", value: "")
          s.setState(key: "backendModalContext", value: "")
          s.setState(key: "frameAutoError", value: "")
        }
        let hasRunner = caps.contains("coding-agent") || !agent.isEmpty
        let modalCtx = readStr(s, "backendModalContext", "")
        if hasRunner && (modalCtx == "create-media" || modalCtx == "create-prompt") {
          s.setState(key: "backendModalNotice", value: "")
          s.setState(key: "backendModalContext", value: "")
          s.setState(key: "backendModalOpen", value: "false")
        }
        updateBackendStatus(s)
      }
      if !preserveDirect { defaults.set("bridge", forKey: "backendMode") }
      startProjectEvents(box, base: base)
      let currentSels = parseJsonArray(readStr(box.store, "selections", "[]")).compactMap { $0 as? [String: Any] }
      syncBridgeContext(box, selections: currentSels)
      if !readBool(box.store, "createModalOpen", false) {
        let (pCode, pText) = try await httpRequest(method: "GET", urlStr: apiUrl(base, "/project"))
        if (200..<300).contains(pCode) {
          applyProject(box, projectJson: pText, base: base, preserveView: false)
        }
      }
      if !silent {
        let label = !agent.isEmpty ? agent : (liveWatch ? "Studio Live Watch" : "Studio bridge")
        showToast(box, "Connected to \(label)")
      }
    } catch {
      stopProjectEvents()
      lock.withLock {
        bridgeCapabilities = []
        bridgePhotorealLabel = ""
        bridgeCyclesLabel = ""
      }
      let msg = error.localizedDescription
      postState(box) { [self] s in
        s.setState(key: "bridgeConnected", value: "false")
        s.setState(key: "bridgeAgent", value: "")
        s.setState(key: "bridgeLiveWatch", value: "false")
        if !silent { s.setState(key: "bridgeError", value: "Could not reach bridge: \(msg)") }
        updateBackendStatus(s)
      }
    }
  }

  func buildProjectLists(_ project: [String: Any], base: String) -> (
    filesJson: String, refFilesJson: String, sourceFilesJson: String,
    exportsJson: String, extraExportsJson: String, primaryGlbUrl: String, primaryGlbSize: String,
    versionsJson: String, historyItemsJson: String,
    activeVersionLabel: String, canUndoByVersion: Bool, canShareBridge: Bool
  ) {
    var files: [[String: Any]] = []
    var refFiles: [[String: Any]] = []
    var sourceFiles: [[String: Any]] = []
    for raw in (project["files"] as? [Any]) ?? [] {
      guard let f = raw as? [String: Any] else { continue }
      let bytes = jsonInt64(f["bytes"], 0)
      let kind = jsonString(f["kind"], "other")
      let item: [String: Any] = [
        "path": jsonString(f["path"]),
        "name": jsonString(f["name"]),
        "kind": kind,
        "bytes": bytes,
        "sizeLabel": formatBytes(bytes),
        "url": apiUrl(base, jsonString(f["url"])),
      ]
      files.append(item)
      if kind == "reference" { refFiles.append(item) }
      if kind == "source" { sourceFiles.append(item) }
    }

    var exports: [[String: Any]] = []
    var extraExports: [[String: Any]] = []
    var primaryGlbUrl = ""
    var primaryGlbSize = formatBytes(jsonInt64(project["modelBytes"], 0))
    for raw in (project["exports"] as? [Any]) ?? [] {
      guard let ex = raw as? [String: Any] else { continue }
      let id = jsonString(ex["id"])
      let sizeLabel = formatBytes(jsonInt64(ex["bytes"], 0))
      let url = apiUrl(base, jsonString(ex["url"]))
      let item: [String: Any] = [
        "id": id,
        "label": jsonString(ex["label"]),
        "filename": jsonString(ex["filename"]),
        "sizeLabel": sizeLabel,
        "url": url,
      ]
      exports.append(item)
      if id == "primary" {
        primaryGlbUrl = url
        primaryGlbSize = sizeLabel
      } else {
        extraExports.append(item)
      }
    }

    let rawVersions = (project["versions"] as? [Any]) ?? []
    var versions: [[String: Any]] = []
    for (idx, raw) in rawVersions.enumerated() {
      guard let v = raw as? [String: Any] else { continue }
      let active = jsonBool(v["active"])
      let id = jsonString(v["id"])
      let label = jsonString(v["label"], id)
      let glb = jsonString(v["glbUrl"])
      let parentVal: Any
      if v.keys.contains("parentId") {
        let p = jsonString(v["parentId"]).trimmingCharacters(in: .whitespacesAndNewlines)
        if p.isEmpty {
          parentVal = NSNull()
        } else {
          parentVal = p
        }
      } else if idx > 0, let prev = rawVersions[idx - 1] as? [String: Any] {
        let prevId = jsonString(prev["id"])
        if prevId.isEmpty {
          parentVal = NSNull()
        } else {
          parentVal = prevId
        }
      } else {
        parentVal = NSNull()
      }
      versions.append([
        "id": id,
        "label": label.isEmpty ? id : label,
        "parentId": parentVal,
        "summary": jsonString(v["summary"]),
        "glbUrl": glb.isEmpty ? "" : apiUrl(base, glb),
        "active": active,
      ])
    }

    let canUndoByVersion = !resolveUndoTargetId(versions).isEmpty
    let canShareBridge = canShareBridgeEntry(jsonString(project["entryFile"]), sourceFiles: sourceFiles)
    let historyState = buildHistoryState(versions, activeVersionId: jsonString(project["activeVersionId"]))
    return (
      stringifyJson(files), stringifyJson(refFiles), stringifyJson(sourceFiles),
      stringifyJson(exports), stringifyJson(extraExports), primaryGlbUrl, primaryGlbSize,
      stringifyJson(versions), historyState.historyItemsJson,
      historyState.activeVersionLabel, canUndoByVersion, canShareBridge
    )
  }

  func applyProject(_ box: StoreBox, projectJson: String, base: String, preserveView: Bool) {
    postState(box) { [self] s in
      guard let project = parseJsonObject(projectJson) else { return }
      let lists = buildProjectLists(project, base: base)
      let rawGlb = jsonString(project["glbUrl"])
      let resolvedGlb = rawGlb.isEmpty ? "" : apiUrl(base, rawGlb)
      let prevUrl = readStr(s, "modelUrl", "")
      let title = jsonString(project["title"], "Three-Live Studio")
      let undoDepth = lock.withLock { localPatchUndoDepth }
      let viewerMood = jsonString((project["viewer"] as? [String: Any])?["mood"]).trimmingCharacters(in: .whitespacesAndNewlines)
      lock.withLock {
        localOverrideSession = false
        lastViewerMood = viewerMood
        loadedDemoId = ""
        loadedDemoSource = ""
        activeModelConfigUrl = ""
      }
      let camCfg = project["camera"] as? [String: Any]
      let viewerCfg = project["viewer"] as? [String: Any]
      if !preserveView {
        resetViewState(s)
        var explicitSidecar: [String: Any] = [:]
        let rawProjTitle = jsonString(project["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
        if !rawProjTitle.isEmpty { explicitSidecar["title"] = rawProjTitle }
        let rawProjSubtitle = jsonString(project["subtitle"]).trimmingCharacters(in: .whitespacesAndNewlines)
        if !rawProjSubtitle.isEmpty { explicitSidecar["subtitle"] = rawProjSubtitle }
        if let camCfg {
          var camStrings: [String: String] = [:]
          for (k, v) in camCfg {
            if let sVal = v as? String {
              let t = sVal.trimmingCharacters(in: .whitespacesAndNewlines)
              if !t.isEmpty { camStrings[k] = t }
            } else if let nVal = sidecarFiniteNumber(v) {
              camStrings[k] = String(nVal)
            }
          }
          if !camStrings.isEmpty { explicitSidecar["camera"] = camStrings }
        }
        if let viewerCfg, !viewerCfg.isEmpty { explicitSidecar["viewer"] = viewerCfg }
        lock.withLock {
          activeExplicitSidecar = explicitSidecar.isEmpty ? nil : explicitSidecar
          activeSceneThreeLiveApplied = false
          if let vSolar = viewerCfg?["solar"] as? [String: Any],
             sidecarFiniteNumber(vSolar["latitude"]) != nil {
            lastViewerSolar = vSolar
          } else {
            lastViewerSolar = nil
          }
        }
        s.setState(key: "viewMood", value: viewerMood)
        s.setState(key: "timeOfDayExpr", value: "")
        applyViewerExposure(s, viewer: viewerCfg)
      }
      if !preserveView || viewerCfg != nil {
        applyViewerAmbientOcclusion(s, viewer: viewerCfg)
      }

      let effectiveTitle = title.isEmpty ? "Three-Live Studio" : title
      s.setState(key: "title", value: effectiveTitle)
      s.setState(key: "subtitle", value: jsonString(project["subtitle"]))
      s.setState(key: "reopenBridgeTitle", value: effectiveTitle)
      s.setState(key: "activeDemoId", value: "")
      s.setState(key: "entryFile", value: jsonString(project["entryFile"]))
      s.setState(key: "modelFile", value: jsonString(project["modelFile"]))
      s.setState(key: "modelBytesLabel", value: formatBytes(jsonInt64(project["modelBytes"], 0)))
      s.setState(key: "compileMsLabel", value: "")
      lock.withLock { scriptCompileStartedAt = 0 }
      let mc = jsonInt(project["meshCount"], 0)
      if mc > 0 { s.setState(key: "meshCount", value: String(mc)) }
      let tc = jsonInt(project["triCount"], 0)
      if tc > 0 { s.setState(key: "triCount", value: String(tc)) }
      s.setState(key: "files", value: lists.filesJson)
      s.setState(key: "refFiles", value: lists.refFilesJson)
      s.setState(key: "sourceFiles", value: lists.sourceFilesJson)
      s.setState(key: "exportsList", value: lists.exportsJson)
      s.setState(key: "extraExportsList", value: lists.extraExportsJson)
      s.setState(key: "primaryGlbExportUrl", value: lists.primaryGlbUrl)
      s.setState(key: "primaryGlbSizeLabel", value: lists.primaryGlbSize)
      s.setState(key: "canShareLink", value: lists.canShareBridge ? "true" : "false")
      s.setState(key: "versions", value: lists.versionsJson)
      s.setState(key: "historyItems", value: lists.historyItemsJson)
      s.setState(key: "activeVersionId", value: jsonString(project["activeVersionId"]))
      s.setState(key: "activeVersionLabel", value: lists.activeVersionLabel)
      s.setState(key: "historyOpen", value: "false")
      s.setState(key: "canUndo", value: (lists.canUndoByVersion || undoDepth > 0) ? "true" : "false")

      if let checks = project["checks"] as? [String: Any] {
        s.setState(key: "hasChecks", value: "true")
        s.setState(key: "checksOk", value: jsonBool(checks["ok"]) ? "true" : "false")
        s.setState(key: "checksSummary", value: jsonString(checks["summary"]))
        s.setState(
          key: "checksItems", value: stringifyJson((checks["items"] as? [Any]) ?? []))
      } else if !preserveView {
        s.setState(key: "hasChecks", value: "false")
        s.setState(key: "checksSummary", value: "")
        s.setState(key: "checksItems", value: "[]")
      }

      if jsonBool(project["hasSolar"]), let solar = project["solar"] as? [String: Any] {
        applySolarMeta(s, solar: solar, preserveUserTime: preserveView)
      } else if !preserveView && resolvedGlb.isEmpty {
        s.setState(key: "hasSolar", value: "false")
      }

      let projNames = (project["bookmarkNames"] as? [Any])?.compactMap { ($0 as? String).flatMap { $0.isEmpty ? nil : $0 } }
      let projSaved = (project["savedBookmarks"] as? [Any])?.compactMap { $0 as? [String: Any] }
      if !(projNames ?? []).isEmpty || !(projSaved ?? []).isEmpty {
        syncBookmarkState(
          s,
          sceneList: projNames ?? [],
          savedList: projSaved ?? self.lock.withLock { self.savedBookmarks })
      } else if !preserveView {
        syncBookmarkState(s, sceneList: [], savedList: [])
      }

      if let layersRaw = project["layerNames"] as? [Any], !layersRaw.isEmpty {
        let list = layersRaw.compactMap { ($0 as? String).flatMap { $0.isEmpty ? nil : $0 } }
        let hidden = preserveView ? parseStringArray(readStr(s, "hiddenLayerList", "[]")) : []
        let solo = preserveView ? readStr(s, "soloLayer", "") : ""
        let filter = preserveView ? readStr(s, "layerFilter", "") : ""
        lock.withLock { explicitLayersFromBridge = true }
        applyLayerState(s, layers: list, hidden: hidden, solo: solo, filter: filter)
      } else if !preserveView {
        lock.withLock { explicitLayersFromBridge = false }
        applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
      }

      if !preserveView {
        let cam = project["camera"] as? [String: Any]
        let orbit = jsonString(cam?["orbit"])
        let target = jsonString(cam?["target"])
        let fov = jsonString(cam?["fieldOfView"])
        let (minFov, maxFov) = resolveDefaultFovBounds(cam: cam, viewer: viewerCfg)
        s.setState(key: "defaultCameraOrbit", value: orbit)
        s.setState(key: "defaultCameraTarget", value: target)
        lock.withLock {
          sceneDefaultTarget = target
          lastCameraTarget = target
          lastWalkPitchDeg = .nan
        }
        s.setState(key: "defaultMinFieldOfView", value: minFov)
        s.setState(key: "defaultMaxFieldOfView", value: maxFov)
        s.setState(key: "defaultFieldOfView", value: fov)
        s.setState(key: "minFieldOfView", value: minFov)
        s.setState(key: "maxFieldOfView", value: maxFov)
        s.setState(key: "fieldOfView", value: fov)
        s.setState(key: "minCameraOrbit", value: jsonString(cam?["minOrbit"]))
        s.setState(key: "maxCameraOrbit", value: jsonString(cam?["maxOrbit"]))
        if !orbit.isEmpty { s.setState(key: "pinnedCameraOrbit", value: orbit) }
        if !target.isEmpty { s.setState(key: "pinnedCameraTarget", value: target) }
      }

      if !resolvedGlb.isEmpty {
        let currentPending = ((project["pendingPatches"] as? [Any]) ?? []).compactMap { entry -> String? in
          guard let obj = entry as? [String: Any] else { return nil }
          return stringifyJson(obj)
        }
        if prevUrl != resolvedGlb {
          lock.withLock {
            localPatchUndoDepth = 0
            queuedReplayPatchJsons = currentPending
            activeBridgePendingPatchJsons = currentPending
          }
          s.setState(key: "isLoadingModel", value: "true")
          let prefix = preserveView ? "Updating " : "Loading "
          s.setState(
            key: "loadingLabel",
            value: "\(prefix)\(title.isEmpty ? "model" : title)...")
        } else {
          lock.withLock { activeBridgePendingPatchJsons = currentPending }
        }
        s.setState(key: "inlineCode", value: "")
        s.setState(key: "modelUrl", value: resolvedGlb)
        s.setState(key: "hasModel", value: "true")
      } else if readStr(s, "inlineCode", "").isEmpty {
        s.setState(key: "isLoadingModel", value: "false")
        s.setState(key: "hasModel", value: "false")
      }
      updateBackendStatus(s)
    }
  }

  func applyPatchProjectMetadata(_ box: StoreBox, projectJson: String, base: String) {
    postState(box) { [self] s in
      guard let project = parseJsonObject(projectJson) else { return }
      let lists = buildProjectLists(project, base: base)
      let currentPending = ((project["pendingPatches"] as? [Any]) ?? []).compactMap { entry -> String? in
        guard let obj = entry as? [String: Any] else { return nil }
        return stringifyJson(obj)
      }
      let undoDepth = lock.withLock { () -> Int in
        activeBridgePendingPatchJsons = currentPending
        return localPatchUndoDepth
      }
      let nextTitle = jsonString(project["title"])
      if !nextTitle.isEmpty { s.setState(key: "reopenBridgeTitle", value: nextTitle) }
      s.setState(key: "entryFile", value: jsonString(project["entryFile"]))
      s.setState(key: "modelFile", value: jsonString(project["modelFile"]))
      s.setState(key: "modelBytesLabel", value: formatBytes(jsonInt64(project["modelBytes"], 0)))
      s.setState(key: "compileMsLabel", value: "")
      lock.withLock { scriptCompileStartedAt = 0 }
      let mc = jsonInt(project["meshCount"], 0)
      if mc > 0 { s.setState(key: "meshCount", value: String(mc)) }
      let tc = jsonInt(project["triCount"], 0)
      if tc > 0 { s.setState(key: "triCount", value: String(tc)) }
      s.setState(key: "files", value: lists.filesJson)
      s.setState(key: "refFiles", value: lists.refFilesJson)
      s.setState(key: "sourceFiles", value: lists.sourceFilesJson)
      s.setState(key: "exportsList", value: lists.exportsJson)
      s.setState(key: "extraExportsList", value: lists.extraExportsJson)
      s.setState(key: "primaryGlbExportUrl", value: lists.primaryGlbUrl)
      s.setState(key: "primaryGlbSizeLabel", value: lists.primaryGlbSize)
      s.setState(key: "canShareLink", value: lists.canShareBridge ? "true" : "false")
      s.setState(key: "versions", value: lists.versionsJson)
      s.setState(key: "historyItems", value: lists.historyItemsJson)
      s.setState(key: "activeVersionId", value: jsonString(project["activeVersionId"]))
      s.setState(key: "activeVersionLabel", value: lists.activeVersionLabel)
      s.setState(key: "historyOpen", value: "false")
      s.setState(key: "canUndo", value: (lists.canUndoByVersion || undoDepth > 0) ? "true" : "false")
    }
  }
}
