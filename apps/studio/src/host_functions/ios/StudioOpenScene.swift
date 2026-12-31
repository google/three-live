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

private let maxLocalBlobBytes: Int64 = 128 * 1024 * 1024

extension StudioHostRuntime {
  func prepareDirectMediaIos(_ box: StoreBox, label: String, scriptNameOverride: String) async {
    lock.withLock {
      localOverrideSession = true
      loadedDemoId = ""
      loadedDemoSource = ""
      activeModelConfigUrl = ""
      activeDirectSource = ""
      lastViewerMood = ""
      lastViewerConfigJson = nil
      activeExplicitSidecar = nil
      activeSceneThreeLiveApplied = false
      userTouchedMood = false
      userTouchedView = false
      queuedReplayPatchJsons.removeAll()
      activeBridgePendingPatchJsons.removeAll()
      sceneBookmarkNames.removeAll()
      savedBookmarks.removeAll()
    }
    applySelection(box, selections: [])
    let rawStem = (label as NSString).deletingPathExtension
    let stem = rawStem.isEmpty ? "scene" : rawStem
    let scriptName = scriptNameOverride.isEmpty ? "\(stem).js" : scriptNameOverride
    await postStateAsync(box) { [self] s in
      resetViewState(s)
      clearCameraState(s)
      s.setState(key: "viewMood", value: "")
      s.setState(key: "timeOfDayExpr", value: "")
      s.setState(key: "modelUrl", value: "")
      s.setState(key: "inlineCode", value: "")
      s.setState(key: "title", value: stem)
      s.setState(key: "subtitle", value: "")
      s.setState(key: "activeDemoId", value: "")
      s.setState(key: "entryFile", value: scriptName)
      s.setState(key: "modelFile", value: "")
      s.setState(key: "modelBytesLabel", value: "")
      s.setState(key: "compileMsLabel", value: "")
      s.setState(key: "primaryGlbSizeLabel", value: "")
      s.setState(key: "canShareLink", value: "true")
      s.setState(key: "hasModel", value: "true")
      lock.withLock { explicitLayersFromBridge = false }
      applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
      s.setState(key: "hasChecks", value: "false")
      s.setState(key: "hasSolar", value: "false")
      s.setState(key: "hasWalkable", value: "false")
      s.setState(key: "hasBookmarks", value: "false")
      s.setState(key: "bookmarkNames", value: "[]")
      s.setState(key: "navigation", value: "orbit")
      s.setState(key: "activeBookmark", value: "")
      s.setState(key: "viewerBookmarkName", value: "")
      s.setState(key: "cameraLensShift", value: "0")
      emitHostEvent(["type": "updateBackend"], store: s)
    }
  }

  func openBlobIos(
    _ box: StoreBox,
    blobId: String,
    kind: String,
    name: String,
    sizeLabel: String,
    summary: String
  ) async -> String {
    guard !blobId.isEmpty else { return stringifyJson(["error": "Missing blobId"]) }
    guard let stat = AetherBlobRegistry.shared.stat(store: box.store, blobId: blobId, owner: studioTrustedBlobOwner) else {
      return stringifyJson(["error": "Blob not found"])
    }
    if stat.byteLength > maxLocalBlobBytes {
      return stringifyJson(["error": "File exceeds 128 MB limit"])
    }
    guard let data = AetherBlobRegistry.shared.read(store: box.store, blobId: blobId, owner: studioTrustedBlobOwner) else {
      return stringifyJson(["error": "Blob not found"])
    }
    let safeName = sanitizeSaveFilename(name, fallback: kind == "script" ? "scene.js" : "model.glb")
    if kind == "script" {
      let text = String(decoding: data, as: UTF8.self)
      lock.withLock { localOverrideSession = true }
      await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
        openLocalScriptFile(
          box, name: safeName, text: text, summary: summary, silentLoading: false,
          fromController: true, onDone: { cont.resume() }
        )
      }
      return "{\"ok\":true}"
    }
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("studio_local_models", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let rootPath = dir.standardizedFileURL.path + "/"
      let stamp = Int64(Date().timeIntervalSince1970 * 1000.0)
      let outUrl = dir.appendingPathComponent("\(stamp)_\(safeName)")
      guard outUrl.standardizedFileURL.path.hasPrefix(rootPath) else {
        return stringifyJson(["error": "Invalid file path"])
      }
      try data.write(to: outUrl, options: .atomic)
      lock.withLock { localOverrideSession = true }
      await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
        openLocalModelFile(
          box, uriStr: outUrl.absoluteString, name: safeName, sizeLabel: sizeLabel, silentLoading: false,
          fromController: true, onDone: { cont.resume() }
        )
      }
      return "{\"ok\":true}"
    } catch {
      return stringifyJson(["error": error.localizedDescription])
    }
  }

  func openGltfBundleIos(
    _ box: StoreBox,
    gltfBlobId: String,
    gltfName: String,
    entriesJson: String
  ) async -> String {
    guard let gltfData = AetherBlobRegistry.shared.read(store: box.store, blobId: gltfBlobId, owner: studioTrustedBlobOwner) else {
      return stringifyJson(["error": "glTF blob not found"])
    }
    let stamp = Int64(Date().timeIntervalSince1970 * 1000.0)
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("studio_gltf_\(stamp)", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let rootPath = dir.standardizedFileURL.path + "/"
      var totalBytes = Int64(gltfData.count)
      var safeByName: [String: String] = [:]
      let parsedEntries = parseJsonArray(entriesJson)
      for (idx, item) in parsedEntries.enumerated() {
        guard let e = item as? [String: Any] else { continue }
        let eid = jsonString(e["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines)
        if eid.isEmpty || eid == gltfBlobId { continue }
        guard let b = AetherBlobRegistry.shared.read(store: box.store, blobId: eid, owner: studioTrustedBlobOwner) else { continue }
        totalBytes += Int64(b.count)
        let rawName = jsonString(e["name"], "asset_\(idx)")
        let leaf = sanitizeSaveFilename(rawName, fallback: "asset_\(idx)")
        let target = dir.appendingPathComponent(leaf)
        guard target.standardizedFileURL.path.hasPrefix(rootPath) else { continue }
        try b.write(to: target, options: .atomic)
        let baseName = (rawName.replacingOccurrences(of: "\\", with: "/") as NSString).lastPathComponent
        safeByName[rawName.lowercased()] = leaf
        safeByName[baseName.lowercased()] = leaf
      }
      var finalData = gltfData
      if var json = (try? JSONSerialization.jsonObject(with: gltfData, options: [])) as? [String: Any] {
        func rewriteList(_ key: String) {
          guard var arr = json[key] as? [[String: Any]] else { return }
          for i in arr.indices {
            guard let rawU = arr[i]["uri"] as? String else { continue }
            let u = rawU.trimmingCharacters(in: .whitespacesAndNewlines)
            let low = u.lowercased()
            if u.isEmpty || low.hasPrefix("data:") || low.hasPrefix("http://") || low.hasPrefix("https://") { continue }
            let decoded = u.removingPercentEncoding ?? u
            let noQ = decoded.split(separator: "?", maxSplits: 1).first.map(String.init) ?? decoded
            let noH = noQ.split(separator: "#", maxSplits: 1).first.map(String.init) ?? noQ
            var stripped = noH.replacingOccurrences(of: "\\", with: "/")
            if stripped.hasPrefix("./") { stripped = String(stripped.dropFirst(2)) }
            let base = (stripped as NSString).lastPathComponent
            if let mapped = safeByName[stripped.lowercased()] ?? safeByName[base.lowercased()] {
              arr[i]["uri"] = mapped
            }
          }
          json[key] = arr
        }
        rewriteList("buffers")
        rewriteList("images")
        if let encoded = try? JSONSerialization.data(withJSONObject: json, options: []) {
          finalData = encoded
        }
      }
      let safeGltf = sanitizeSaveFilename(gltfName, fallback: "scene.gltf")
      let outUrl = dir.appendingPathComponent(safeGltf)
      guard outUrl.standardizedFileURL.path.hasPrefix(rootPath) else {
        return stringifyJson(["error": "Invalid glTF path"])
      }
      try finalData.write(to: outUrl, options: .atomic)
      let sizeLabel = totalBytes > 0 ? formatBytes(totalBytes) : ""
      lock.withLock { localOverrideSession = true }
      await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
        openLocalModelFile(
          box, uriStr: outUrl.absoluteString, name: safeGltf, sizeLabel: sizeLabel, silentLoading: false,
          fromController: true, onDone: { cont.resume() }
        )
      }
      return "{\"ok\":true}"
    } catch {
      return stringifyJson(["error": error.localizedDescription])
    }
  }
}
