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

private let maxInlineProjectBytes = 180_000

extension StudioHostRuntime {
  func reportPatchFailure(_ box: StoreBox, prefix: String, message: String?) {
    let trimmed = (message ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let msg = trimmed.isEmpty ? "Fast patch was rejected by viewer" : trimmed
    postState(box) { s in s.setState(key: "editError", value: "\(prefix): \(msg)") }
    showToast(box, "\(prefix): \(msg)")
  }

  func isBridgeProjectActive(_ store: StateStore) -> Bool {
    readBool(store, "bridgeConnected", false)
      && readStr(store, "activeDemoId", "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && !lock.withLock { localOverrideSession }
  }

  // TEMPORARY(S4a->S5): Delegates remaining host-side callers to `src/lib/bridge_client.mjs`.
  func syncBridgeContext(_ box: StoreBox, selections: [[String: Any]]) {
    _ = box
    _ = selections
    emitHostEvent(["type": "syncBridgeContext"])
  }

  // TEMPORARY(S4a->S5): Delegates remaining host-side callers (direct_edit,
  // recompileScript, compilePastedScript, restoreVersion, handlePickedItems)
  // to `src/lib/project_lifecycle.mjs`.
  func applyProject(_ box: StoreBox, projectJson: String, base: String, preserveView: Bool) {
    _ = box
    let byteCount = projectJson.utf8.count
    if byteCount > 0 && byteCount <= maxInlineProjectBytes, let obj = parseJsonObject(projectJson) {
      emitHostEvent([
        "type": "applyProject",
        "project": obj,
        "base": base,
        "preserveView": preserveView,
      ])
    } else {
      emitHostEvent([
        "type": "reloadBridgeProject",
        "base": base,
        "preserveView": preserveView,
      ])
    }
  }

  // TEMPORARY(S4a->S5): Delegates `sendEdit` / `submitCreate*` bridge edits to
  // `src/lib/bridge_client.mjs`.
  func runBridgeEdit(
    _ box: StoreBox, prompt: String, selectionsJson: String, speedMode: String
  ) async {
    cancelActiveDirectMediaBuild(box, resetEditing: true)
    let selections = parseJsonArray(selectionsJson)
    emitHostEvent([
      "type": "startBridgeEdit",
      "prompt": prompt,
      "selections": selections,
      "mode": speedMode == "fast" ? "patch" : speedMode,
    ])
  }

  func buildCopyPrompt(_ store: StateStore) -> String {
    var lines: [String] = []
    let prompt = readStr(store, "promptText", "").trimmingCharacters(in: .whitespacesAndNewlines)
    if !prompt.isEmpty { lines.append(prompt) }
    let sels = parseJsonArray(readStr(store, "selections", "[]")).compactMap { $0 as? [String: Any] }
    if !sels.isEmpty {
      lines.append("")
      lines.append("Target meshes:")
      for s in sels {
        lines.append(
          String(
            format: "- @%@ (%.3f, %.3f, %.3f)",
            locale: posixLocale,
            jsonString(s["mesh"]),
            jsonDouble(s["hitX"]),
            jsonDouble(s["hitY"]),
            jsonDouble(s["hitZ"])))
      }
    }
    var camParts = ["mode=\(readStr(store, "navigation", "orbit"))"]
    let orbit = readStr(store, "lastCameraOrbit", "")
    if !orbit.isEmpty { camParts.append("orbit=\(orbit)") }
    let bookmark = readStr(store, "activeBookmark", "")
    if !bookmark.isEmpty { camParts.append("bookmark=\(bookmark)") }
    lines.append("")
    lines.append("Camera: \(camParts.joined(separator: ", "))")
    return lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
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
        parentVal = p.isEmpty ? NSNull() : p
      } else if idx > 0, let prev = rawVersions[idx - 1] as? [String: Any] {
        let prevId = jsonString(prev["id"])
        parentVal = prevId.isEmpty ? NSNull() : prevId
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
