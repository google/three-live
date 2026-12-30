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
  func activeVersionIndex(_ versions: [Any]) -> Int {
    for (idx, entry) in versions.enumerated() {
      if let obj = entry as? [String: Any], jsonBool(obj["active"]) { return idx }
    }
    return -1
  }

  func resolveUndoTargetId(_ versions: [Any]) -> String {
    let idx = activeVersionIndex(versions)
    guard idx >= 0, let cur = versions[idx] as? [String: Any] else { return "" }
    if cur.keys.contains("parentId") {
      if let rawParent = cur["parentId"] as? String {
        let trimmed = rawParent.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty,
          versions.contains(where: { ($0 as? [String: Any])?["id"] as? String == trimmed })
        {
          return trimmed
        }
      }
      return ""
    }
    if idx > 0, let prev = versions[idx - 1] as? [String: Any],
      let prevId = prev["id"] as? String, !prevId.isEmpty
    {
      return prevId
    }
    return ""
  }

  func formatVersionDisplayLabel(_ label: String, _ summary: String) -> String {
    let base = label.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanSummary = summary
      .components(separatedBy: .whitespacesAndNewlines)
      .filter { !$0.isEmpty }
      .joined(separator: " ")
    if cleanSummary.isEmpty || cleanSummary == base { return base }
    return base.isEmpty ? cleanSummary : "\(base) · \(cleanSummary)"
  }

  func buildHistoryState(_ versions: [[String: Any]], activeVersionId: String) -> (
    historyItemsJson: String, activeVersionLabel: String
  ) {
    var items: [[String: Any]] = []
    var activeLabel = ""
    for v in versions.reversed() {
      let id = jsonString(v["id"])
      let rawLabel = jsonString(v["label"], id)
      let label = rawLabel.isEmpty ? id : rawLabel
      let summary = jsonString(v["summary"])
      let displayLabel = formatVersionDisplayLabel(label, summary)
      let active = jsonBool(v["active"])
      if active && activeLabel.isEmpty { activeLabel = displayLabel }
      items.append([
        "id": id,
        "label": label,
        "summary": summary,
        "displayLabel": displayLabel,
        "active": active,
      ])
    }
    if activeLabel.isEmpty && !activeVersionId.isEmpty {
      if let hit = items.first(where: { jsonString($0["id"]) == activeVersionId }) {
        activeLabel = jsonString(hit["displayLabel"], activeVersionId)
      } else {
        activeLabel = activeVersionId
      }
    }
    if activeLabel.isEmpty, let first = items.first {
      activeLabel = jsonString(first["displayLabel"])
    }
    return (stringifyJson(items), activeLabel)
  }

  func syncLocalVersionsUi(_ box: StoreBox, activeId: String) {
    let (arr, undoDepth) = lock.withLock { () -> ([[String: Any]], Int) in
      var out: [[String: Any]] = []
      for v in localVersions {
        let parentVal: Any
        if let pid = v.parentId {
          parentVal = pid
        } else {
          parentVal = NSNull()
        }
        out.append([
          "id": v.id,
          "label": v.label,
          "parentId": parentVal,
          "summary": v.summary,
          "glbUrl": "",
          "active": v.id == activeId,
        ])
      }
      return (out, localPatchUndoDepth)
    }
    let versionsJson = stringifyJson(arr)
    let historyState = buildHistoryState(arr, activeVersionId: activeId)
    let canUndo = !resolveUndoTargetId(arr).isEmpty || undoDepth > 0
    postState(box) { s in
      s.setState(key: "versions", value: versionsJson)
      s.setState(key: "historyItems", value: historyState.historyItemsJson)
      s.setState(key: "activeVersionId", value: activeId)
      s.setState(key: "activeVersionLabel", value: historyState.activeVersionLabel)
      s.setState(key: "historyOpen", value: "false")
      s.setState(key: "canUndo", value: canUndo ? "true" : "false")
    }
  }

  func resetLocalVersions(_ box: StoreBox, kind: String, code: String?, summary: String) {
    let id = lock.withLock { () -> String in
      localNextVersion = 1
      localPatchUndoDepth = 0
      localVersions.removeAll()
      activeLocalBaseCode = code
      activeLocalPatchJsons = []
      let nextId = "v\(localNextVersion)"
      localNextVersion += 1
      localVersions.append(
        LocalVersion(
          id: nextId,
          label: nextId,
          parentId: nil,
          summary: summary,
          kind: kind,
          code: code,
          baseCode: code,
          patchJsons: []))
      return nextId
    }
    syncLocalVersionsUi(box, activeId: id)
  }

  func pushLocalVersion(
    _ box: StoreBox, kind: String, code: String?, summary: String, patchJson: String? = nil
  ) {
    let curId = readStr(box.store, "activeVersionId", "")
    let id = lock.withLock { () -> String in
      if localVersions.isEmpty {
        localNextVersion = 1
        let rootId = "v\(localNextVersion)"
        localNextVersion += 1
        let rootBase = kind == "code" ? code : nil
        localVersions.append(
          LocalVersion(
            id: rootId,
            label: rootId,
            parentId: nil,
            summary: kind == "code" ? String(summary.prefix(72)) : "Initial model",
            kind: kind,
            code: rootBase,
            baseCode: rootBase,
            patchJsons: []))
        if kind == "patch", let patchJson {
          let nextId = "v\(localNextVersion)"
          localNextVersion += 1
          localVersions.append(
            LocalVersion(
              id: nextId,
              label: nextId,
              parentId: rootId,
              summary: String(summary.prefix(72)),
              kind: "patch",
              code: nil,
              baseCode: rootBase,
              patchJsons: [patchJson]))
          activeLocalBaseCode = rootBase
          activeLocalPatchJsons = [patchJson]
          return nextId
        }
        activeLocalBaseCode = rootBase
        activeLocalPatchJsons = []
        return rootId
      }
      let parent = localVersions.first(where: { $0.id == curId }) ?? localVersions.last
      let nextId = "v\(localNextVersion)"
      localNextVersion += 1
      let baseCode: String?
      var patches: [String]
      if kind == "code" {
        baseCode = code
        patches = []
      } else {
        baseCode = parent?.baseCode
        patches = parent?.patchJsons ?? []
        if let patchJson { patches.append(patchJson) }
      }
      localVersions.append(
        LocalVersion(
          id: nextId,
          label: nextId,
          parentId: parent?.id,
          summary: String(summary.prefix(72)),
          kind: kind,
          code: kind == "code" ? baseCode : nil,
          baseCode: baseCode,
          patchJsons: patches))
      activeLocalBaseCode = baseCode
      activeLocalPatchJsons = patches
      return nextId
    }
    syncLocalVersionsUi(box, activeId: id)
  }

  func setEditStep(_ box: StoreBox, _ message: String, status: String) {
    postState(box) { [self] s in
      var steps = parseJsonArray(readStr(s, "editSteps", "[]")).compactMap { $0 as? [String: Any] }
      for i in steps.indices {
        if (steps[i]["status"] as? String) == "running" { steps[i]["status"] = "done" }
      }
      let stamp = Int64(Date().timeIntervalSince1970 * 1000.0)
      steps.append(["id": "\(steps.count + 1)-\(stamp)", "message": message, "status": status])
      s.setState(key: "editSteps", value: stringifyJson(steps))
    }
  }

  func dispatchSceneEdit(_ box: StoreBox, payloadJson: String) async throws -> [String:
    String]
  {
    let rev = readInt(box.store, "editRevision", 0) + 1
    return try await withCheckedThrowingContinuation {
      (cont: CheckedContinuation<[String: String], Error>) in
      let waiter = PendingEdit(revision: rev, continuation: cont)
      waiter.timeoutTask = Task { [weak self, weak waiter] in
        try? await Task.sleep(nanoseconds: 30_000_000_000)
        guard let self, let waiter else { return }
        let expired = self.lock.withLock { () -> Bool in
          guard self.pendingEdit === waiter else { return false }
          self.pendingEdit = nil
          return true
        }
        if expired {
          waiter.continuation.resume(
            throwing: StudioError("Timed out waiting for viewer edit receipt"))
        }
      }
      let displaced = lock.withLock { () -> PendingEdit? in
        let prev = pendingEdit
        pendingEdit = waiter
        return prev
      }
      if let displaced {
        displaced.timeoutTask?.cancel()
        displaced.continuation.resume(throwing: StudioError("Superseded by newer edit"))
      }
      postState(box) { s in
        s.setState(key: "editPayload", value: payloadJson)
        s.setState(key: "editRevision", value: String(rev))
      }
    }
  }

  func appendEditLog(_ box: StoreBox, _ msg: String) {
    let trimmed = msg.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    postState(box) { [self] s in
      var arr = parseJsonArray(readStr(s, "editLogs", "[]")).compactMap { $0 as? String }
      arr.append(trimmed)
      if arr.count > 16 { arr.removeFirst(arr.count - 16) }
      s.setState(key: "editLogs", value: stringifyJson(arr))
    }
  }

  func restoreVersion(_ box: StoreBox, versionId: String) async {
    if !isBridgeProjectActive(box.store) {
      let snap = lock.withLock { () -> (LocalVersion?, String?, [String], Int) in
        let rec = localVersions.first(where: { $0.id == versionId })
        return (rec, activeLocalBaseCode, activeLocalPatchJsons, localPatchUndoDepth)
      }
      guard let rec = snap.0 else { return }
      let prevBase = snap.1
      let prevKeys = snap.2
      let depth = snap.3
      let targetKeys = rec.patchJsons
      let sameBase = (rec.baseCode == prevBase)
      func isPrefix(_ shorter: [String], _ longer: [String]) -> Bool {
        shorter.count <= longer.count && zip(shorter, longer).allSatisfy(==)
      }
      func reloadBaseAndReplay(_ targetCode: String) async {
        lock.withLock {
          localPatchUndoDepth = 0
          queuedReplayPatchJsons = targetKeys
        }
        let currentCode = readStr(box.store, "inlineCode", "")
        if currentCode == targetCode {
          // Force ThreeLiveView's loadedKey ("code:\(code.hashValue)") to change and recompile.
          await postStateAsync(box) { s in s.setState(key: "inlineCode", value: "") }
          try? await Task.sleep(nanoseconds: 16_000_000)
          await postStateAsync(box) { s in s.setState(key: "inlineCode", value: targetCode) }
        } else {
          await postStateAsync(box) { s in s.setState(key: "inlineCode", value: targetCode) }
        }
      }
      func replayPatchJson(_ patchJson: String) async -> Bool {
        guard var obj = parseJsonObject(patchJson) else { return false }
        obj["autoAccept"] = true
        guard let r = try? await dispatchSceneEdit(box, payloadJson: stringifyJson(obj)),
          parseArgBool(r["applied"])
        else { return false }
        return true
      }

      if sameBase {
        if isPrefix(targetKeys, prevKeys) && depth >= prevKeys.count - targetKeys.count {
          for _ in 0..<(prevKeys.count - targetKeys.count) {
            _ = try? await dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}")
          }
        } else if isPrefix(prevKeys, targetKeys) && depth == prevKeys.count {
          for idx in prevKeys.count..<targetKeys.count {
            if !(await replayPatchJson(targetKeys[idx])) { break }
          }
        } else if depth >= prevKeys.count {
          while lock.withLock({ localPatchUndoDepth }) > 0 {
            guard let r = try? await dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}"),
              parseArgBool(r["applied"])
            else { break }
          }
          for patchJson in targetKeys {
            if !(await replayPatchJson(patchJson)) { break }
          }
        } else if let targetCode = rec.baseCode {
          await reloadBaseAndReplay(targetCode)
        }
      } else if let targetCode = rec.baseCode {
        await reloadBaseAndReplay(targetCode)
      }
      lock.withLock {
        activeLocalBaseCode = rec.baseCode
        activeLocalPatchJsons = targetKeys
      }
      syncLocalVersionsUi(box, activeId: rec.id)
      showToast(box, "Restored \(rec.id)")
      return
    }

    let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
    let prevUrl = readStr(box.store, "modelUrl", "")
    lock.withLock { isRestoringVersion = true }
    defer { lock.withLock { isRestoringVersion = false } }
    do {
      let enc = encodePathSegment(versionId)
      let (code, text) = try await httpRequest(
        method: "POST", urlStr: apiUrl(base, "/versions/\(enc)/restore"))
      let data = parseJsonObject(text)
      guard (200..<300).contains(code), let data else {
        throw StudioError(jsonString(data?["error"], "HTTP \(code)"))
      }
      if let proj = data["project"] as? [String: Any] {
        let rawNext = jsonString(proj["glbUrl"])
        let nextUrl = rawNext.isEmpty ? "" : apiUrl(base, rawNext)
        var replayErr: String?
        if nextUrl == prevUrl {
          let targetList = ((proj["pendingPatches"] as? [Any]) ?? []).compactMap { $0 as? [String: Any] }
          let targetKeys = targetList.map { stringifyJson($0) }
          let (prevKeys, depth) = lock.withLock { (activeBridgePendingPatchJsons, localPatchUndoDepth) }
          func isPrefix(_ shorter: [String], _ longer: [String]) -> Bool {
            shorter.count <= longer.count && zip(shorter, longer).allSatisfy(==)
          }
          if isPrefix(targetKeys, prevKeys) && depth >= prevKeys.count - targetKeys.count {
            for _ in 0..<(prevKeys.count - targetKeys.count) {
              _ = try? await dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}")
            }
          } else if isPrefix(prevKeys, targetKeys) && depth == prevKeys.count {
            for idx in prevKeys.count..<targetList.count {
              var p = targetList[idx]
              p["autoAccept"] = true
              do {
                let r = try await dispatchSceneEdit(box, payloadJson: stringifyJson(p))
                if !parseArgBool(r["applied"]) {
                  let err = r["error"] ?? ""
                  replayErr = err.isEmpty ? "Failed to apply saved patch" : err
                  break
                }
              } catch {
                replayErr = error.localizedDescription
                break
              }
            }
          } else {
            while lock.withLock({ localPatchUndoDepth }) > 0 {
              guard let r = try? await dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}"),
                parseArgBool(r["applied"])
              else { break }
            }
            for rawPatch in targetList {
              var p = rawPatch
              p["autoAccept"] = true
              do {
                let r = try await dispatchSceneEdit(box, payloadJson: stringifyJson(p))
                if !parseArgBool(r["applied"]) {
                  let err = r["error"] ?? ""
                  replayErr = err.isEmpty ? "Failed to apply saved patch" : err
                  break
                }
              } catch {
                replayErr = error.localizedDescription
                break
              }
            }
          }
        }
        applyProject(box, projectJson: stringifyJson(proj), base: base, preserveView: true)
        if let err = replayErr, !err.isEmpty {
          reportPatchFailure(box, prefix: "Patch replay failed", message: err)
          return
        }
      }
      showToast(box, "Restored \(versionId)")
    } catch {
      showToast(box, "Restore failed: \(error.localizedDescription)")
    }
  }

  static let snapshotStateKeys: [String] = [
    "versions", "historyItems", "activeVersionId", "activeVersionLabel", "canUndo",
    "files", "refFiles", "sourceFiles", "exportsList", "extraExportsList",
    "primaryGlbExportUrl", "primaryGlbSizeLabel",
    "layerNames", "hiddenLayerList", "hiddenLayersStr", "soloLayer", "layerFilter",
    "visibleLayerCount", "hiddenLayerCount", "layerRows", "layersOpen",
    "hasChecks", "checksSummary", "checksItems",
    "solarLatitude", "solarLongitude", "northYaw", "solarDate", "solarTz",
    "timeOfDay", "timeOfDayExpr", "timeOfDayLabel",
    "sunriseHour", "sunsetHour", "sunriseLabel", "sunsetLabel", "hasSolar",
    "viewMood", "viewBloomThreshold", "viewBloomRadius", "viewDaylightLamps",
    "viewShadowMaps", "viewShadowMapSize", "viewMaxActiveLocalLights", "viewMaxLocalShadowLights",
    "hasWalkable", "hasBookmarks", "bookmarkNames", "navigation", "activeBookmark",
    "viewerBookmarkName", "cameraLensShift", "hiddenMeshList", "hiddenMeshesStr",
    "meshCount", "triCount",
  ]

  func captureSceneSnapshot(_ store: StateStore) -> SceneSnapshot {
    let locked = lock.withLock {
      (
        loadedDemoId, loadedDemoSource, localOverrideSession,
        localVersions, localNextVersion, localPatchUndoDepth,
        activeLocalBaseCode, activeLocalPatchJsons, queuedReplayPatchJsons,
        activeBridgePendingPatchJsons, activeModelConfigUrl, explicitLayersFromBridge,
        lastViewerSolar.map { stringifyJson($0) }, lastViewerMood, lastViewerConfigJson
      )
    }
    var savedState: [String: String] = [:]
    savedState.reserveCapacity(Self.snapshotStateKeys.count)
    for k in Self.snapshotStateKeys {
      savedState[k] = readStr(store, k, "")
    }
    return SceneSnapshot(
      hasModel: readBool(store, "hasModel", false),
      modelUrl: readStr(store, "modelUrl", ""),
      inlineCode: readStr(store, "inlineCode", ""),
      entryFile: readStr(store, "entryFile", ""),
      modelFile: readStr(store, "modelFile", ""),
      modelBytesLabel: readStr(store, "modelBytesLabel", "0 B"),
      title: readStr(store, "title", "Three-Live Studio"),
      subtitle: readStr(store, "subtitle", ""),
      activeDemoId: readStr(store, "activeDemoId", ""),
      canShareLink: readBool(store, "canShareLink", false),
      compileMsLabel: readStr(store, "compileMsLabel", ""),
      loadedDemoId: locked.0,
      loadedDemoSource: locked.1,
      modelConfigUrl: locked.10,
      localOverride: locked.2,
      explicitLayersFromBridge: locked.11,
      lastViewerSolarJson: locked.12,
      lastViewerMood: locked.13,
      lastViewerConfigJson: locked.14,
      savedLocalVersions: locked.3,
      savedLocalNextVersion: locked.4,
      savedLocalPatchUndoDepth: locked.5,
      savedActiveLocalBaseCode: locked.6,
      savedActiveLocalPatchJsons: locked.7,
      savedQueuedReplayPatchJsons: locked.8,
      savedActiveBridgePendingPatchJsons: locked.9,
      stateStrings: savedState
    )
  }

  func restoreSceneSnapshot(_ s: StateStore, snap: SceneSnapshot) {
    lock.withLock {
      loadedDemoId = snap.loadedDemoId
      loadedDemoSource = snap.loadedDemoSource
      activeModelConfigUrl = snap.modelConfigUrl
      localOverrideSession = snap.localOverride
      explicitLayersFromBridge = snap.explicitLayersFromBridge
      lastViewerSolar = snap.lastViewerSolarJson.flatMap { parseJsonObject($0) }
      lastViewerMood = snap.lastViewerMood
      lastViewerConfigJson = snap.lastViewerConfigJson
      activeSceneThreeLiveApplied = true
      localVersions = snap.savedLocalVersions
      localNextVersion = snap.savedLocalNextVersion
      localPatchUndoDepth = snap.savedLocalPatchUndoDepth
      activeLocalBaseCode = snap.savedActiveLocalBaseCode
      activeLocalPatchJsons = snap.savedActiveLocalPatchJsons
      queuedReplayPatchJsons = snap.savedQueuedReplayPatchJsons
      activeBridgePendingPatchJsons = snap.savedActiveBridgePendingPatchJsons
    }
    for (k, v) in snap.stateStrings where k != "hasSolar" {
      s.setState(key: k, value: v)
    }
    if let hs = snap.stateStrings["hasSolar"] {
      s.setState(key: "hasSolar", value: hs)
    }
    s.setState(key: "hasModel", value: snap.hasModel ? "true" : "false")
    s.setState(key: "modelUrl", value: snap.modelUrl)
    s.setState(key: "inlineCode", value: snap.inlineCode)
    s.setState(key: "entryFile", value: snap.entryFile)
    s.setState(key: "modelFile", value: snap.modelFile)
    s.setState(key: "modelBytesLabel", value: snap.modelBytesLabel)
    s.setState(key: "title", value: snap.title)
    s.setState(key: "subtitle", value: snap.subtitle)
    s.setState(key: "activeDemoId", value: snap.activeDemoId)
    s.setState(key: "canShareLink", value: snap.canShareLink ? "true" : "false")
    s.setState(key: "compileMsLabel", value: snap.compileMsLabel)
    s.setState(key: "isLoadingModel", value: "false")
    updateBackendStatus(s)
  }

  func clearPendingCompile(
    expectedToken: Int = 0,
    onlyKind: String? = nil,
    reason: String? = "Cancelled"
  ) -> PendingCompile? {
    let prev = lock.withLock { () -> PendingCompile? in
      guard let cur = pendingCompile else { return nil }
      if expectedToken != 0 && cur.token != expectedToken { return nil }
      if let onlyKind, cur.kind != onlyKind { return nil }
      pendingCompile = nil
      return cur
    }
    if let prev {
      prev.timeoutTask?.cancel()
      prev.directMediaWaiter?.resume(returning: reason)
    }
    return prev
  }

  @discardableResult
  func beginPendingCompile(
    _ box: StoreBox,
    kind: String,
    prev: SceneSnapshot,
    name: String,
    pushHistory: Bool,
    nextCode: String = "",
    waiter: CheckedContinuation<String?, Never>? = nil,
    pendingUrlUpdateJson: String? = nil
  ) -> Int {
    let (token, displaced) = lock.withLock { () -> (Int, PendingCompile?) in
      pendingCompileSeq += 1
      let tok = pendingCompileSeq
      let timeout = Task {
        try? await Task.sleep(nanoseconds: 20_000_000_000)
        guard !Task.isCancelled else { return }
        self.handleSceneCompileError(box, message: "Timed out while loading \(name)", expectedToken: tok)
      }
      let old = pendingCompile
      pendingCompile = PendingCompile(
        kind: kind, prev: prev, name: name, pushHistory: pushHistory, nextCode: nextCode,
        pendingUrlUpdateJson: pendingUrlUpdateJson,
        timeoutTask: timeout, token: tok, directMediaWaiter: waiter
      )
      return (tok, old)
    }
    if let displaced {
      displaced.timeoutTask?.cancel()
      displaced.directMediaWaiter?.resume(returning: "Cancelled")
    }
    return token
  }

  @discardableResult
  func completePendingCompileOnMain(_ box: StoreBox, store s: StateStore, elapsedLabel: String) -> String? {
    guard let pc = clearPendingCompile(reason: nil) else { return nil }
    if pc.kind == "paste" || pc.kind == "url" {
      s.setState(key: "createPasteBusy", value: "false")
      s.setState(key: "createUrlBusy", value: "false")
      s.setState(key: "createError", value: "")
      s.setState(key: "createModalOpen", value: "false")
      s.setState(key: "isLoadingModel", value: "false")
      let msg = pc.kind == "paste"
        ? "Compiled \(pc.name)" + (elapsedLabel.isEmpty ? "" : " in \(elapsedLabel)")
        : "Opened \(pc.name)"
      showToast(box, msg)
    } else if pc.kind == "script" {
      let baseName = (pc.name as NSString).lastPathComponent
      if pc.pushHistory && !pc.nextCode.isEmpty {
        pushLocalVersion(box, kind: "code", code: pc.nextCode, summary: "Edited \(baseName)")
      }
      s.setState(key: "scriptModalOriginal", value: pc.nextCode.isEmpty ? readStr(s, "scriptModalCode", "") : pc.nextCode)
      s.setState(key: "scriptModalDiskChanged", value: "false")
      s.setState(key: "scriptModalBusy", value: "false")
      s.setState(key: "scriptModalError", value: "")
      s.setState(key: "scriptModalOpen", value: "false")
      s.setState(key: "isLoadingModel", value: "false")
      showToast(box, "Recompiled \(baseName)" + (elapsedLabel.isEmpty ? "" : " in \(elapsedLabel)"))
    }
    return pc.pendingUrlUpdateJson
  }

  func handleSceneCompileError(_ box: StoreBox, message: String, expectedToken: Int = 0) {
    let msg = message.isEmpty ? "Scene error" : message
    let pc = clearPendingCompile(expectedToken: expectedToken, reason: msg)
    if expectedToken != 0 && pc == nil { return }
    lock.withLock { scriptCompileStartedAt = 0 }
    if pc?.kind == "direct-media" { return }
    postState(box) { [self] s in
      if let pc {
        restoreSceneSnapshot(s, snap: pc.prev)
        if pc.kind == "paste" || pc.kind == "url" {
          s.setState(key: "createPasteBusy", value: "false")
          s.setState(key: "createUrlBusy", value: "false")
          s.setState(key: "createError", value: msg)
          s.setState(key: "createModalOpen", value: "true")
        } else if pc.kind == "script" {
          s.setState(key: "scriptModalBusy", value: "false")
          s.setState(key: "scriptModalError", value: msg)
          s.setState(key: "scriptModalOpen", value: "true")
        }
        return
      }
      s.setState(key: "isLoadingModel", value: "false")
      if readBool(s, "scriptModalOpen", false) {
        s.setState(key: "scriptModalError", value: msg)
      } else if readBool(s, "createModalOpen", false) {
        s.setState(key: "createError", value: msg)
      } else {
        showToast(box, "Scene error: \(msg)")
      }
    }
  }
}
