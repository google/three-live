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
  func queryPickedFileSizeBytes(_ uriStr: String) -> Int64 {
    guard let url = URL(string: uriStr), url.isFileURL else { return 0 }
    let accessed = url.startAccessingSecurityScopedResource()
    defer { if accessed { url.stopAccessingSecurityScopedResource() } }
    let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
    return (attrs?[.size] as? NSNumber)?.int64Value ?? 0
  }

  func readPickedFileBytes(_ uriStr: String, maxBytes: Int = Int.max) throws -> Data {
    guard let url = URL(string: uriStr), url.isFileURL else {
      throw StudioError("Unsupported file URI")
    }
    let accessed = url.startAccessingSecurityScopedResource()
    defer { if accessed { url.stopAccessingSecurityScopedResource() } }
    if maxBytes < Int.max,
      let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
      let sz = (attrs[.size] as? NSNumber)?.int64Value,
      sz > Int64(maxBytes)
    {
      throw StudioError("File exceeds the maximum allowed size (\(formatBytes(Int64(maxBytes)))).")
    }
    let data = try Data(contentsOf: url)
    if data.count > maxBytes {
      throw StudioError("File exceeds the maximum allowed size (\(formatBytes(Int64(maxBytes)))).")
    }
    return data
  }

  func handlePickedItems(
    _ box: StoreBox,
    items: [(name: String, uri: String)],
    entryName: String = "",
    forceBridge: Bool = false,
    forceLocal: Bool = false,
    forceKind: String? = nil,
    skipRebuild: Bool = false,
    skipApplyProject: Bool = false
  ) async -> Bool {
    guard !items.isEmpty else { return false }
    let connected = forceLocal ? false : (forceBridge ? readBool(box.store, "bridgeConnected", false) : isBridgeProjectActive(box.store))
    let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
    let isJs: (String) -> Bool = { n in let l = n.lowercased(); return l.hasSuffix(".js") || l.hasSuffix(".mjs") }
    let isModel: (String) -> Bool = { n in let l = n.lowercased(); return l.hasSuffix(".glb") || l.hasSuffix(".gltf") }
    let isMedia: (String) -> Bool = { n in
      let l = n.lowercased()
      return l.hasSuffix(".png") || l.hasSuffix(".jpg") || l.hasSuffix(".jpeg") || l.hasSuffix(".webp") || l.hasSuffix(".gif") || l.hasSuffix(".pdf")
    }
    if connected {
      let models = items.filter { isModel($0.name) }
      let scripts = items.filter { isJs($0.name) }
      let hasModelInBatch = !models.isEmpty
      let primaryJsName =
        (!entryName.isEmpty ? scripts.first(where: { $0.name == entryName })?.name : nil)
        ?? pickPrimaryJsName(box.store, names: scripts.map { $0.name })
      let primaryModelName = models.last?.name
      let primaryName = primaryModelName ?? primaryJsName
      var ordered: [(name: String, uri: String)] = []
      var primaryItem: (name: String, uri: String)?
      for it in items {
        if primaryItem == nil, let pn = primaryName, it.name == pn {
          primaryItem = it
        } else {
          ordered.append(it)
        }
      }
      if let primaryItem { ordered.append(primaryItem) }
      var lastProjectJson: String?
      for (idx, f) in ordered.enumerated() {
        let name = f.name.isEmpty ? "upload.bin" : f.name
        let kind = forceKind ?? (isModel(name) ? "model" : (isJs(name) ? "source" : (hasModelInBatch ? "asset" : "reference")))
        let isPrimary = (primaryItem != nil && idx == ordered.count - 1)
        let isLast = (idx == ordered.count - 1)
        showToast(box, "Uploading \(name)...")
        let bytes: Data
        do {
          bytes = try readPickedFileBytes(f.uri)
        } catch {
          let msg = "Read failed: \(error.localizedDescription)"
          showToast(box, msg)
          postState(box) { [self] s in if readBool(s, "createModalOpen", false) { s.setState(key: "createError", value: msg) } }
          return false
        }
        let shouldRebuild = !skipRebuild && isLast && isJs(name) && isPrimary
        var headers = [
          "Content-Type": "application/octet-stream",
          "X-File-Name": name,
          "X-File-Kind": kind,
          "X-File-Activate": (isPrimary || (primaryItem == nil && (isModel(name) || isJs(name)))) ? "1" : "0",
        ]
        if isLast && ordered.count > 1 {
          let joined = ordered.map { $0.name }.joined(separator: ", ")
          headers["X-File-Summary"] = String("Uploaded \(joined)".prefix(72))
        }
        let endpoint = "/project/files" + (shouldRebuild ? "?rebuild=1" : "")
        do {
          let (code, text) = try await httpRequest(method: "POST", urlStr: apiUrl(base, endpoint), headers: headers, body: bytes)
          guard (200..<300).contains(code) else {
            let errMsg = jsonString(parseJsonObject(text)?["error"])
            let msg = errMsg.isEmpty ? "HTTP \(code)" : errMsg
            showToast(box, "Upload failed: \(msg)")
            postState(box) { [self] s in if readBool(s, "createModalOpen", false) { s.setState(key: "createError", value: msg) } }
            return false
          }
          if let parsed = parseJsonObject(text), let proj = parsed["project"] as? [String: Any] {
            lastProjectJson = stringifyJson(proj)
          }
        } catch {
          let msg = error.localizedDescription
          showToast(box, "Upload failed: \(msg)")
          postState(box) { [self] s in if readBool(s, "createModalOpen", false) { s.setState(key: "createError", value: msg) } }
          return false
        }
      }
      if let lastProjectJson, !skipApplyProject {
        applyProject(box, projectJson: lastProjectJson, base: base, preserveView: false)
        showToast(box, "Uploaded \(items.map { $0.name }.joined(separator: ", "))")
      }
      return true
    }

    let models = items.filter { isModel($0.name) }
    let scripts = items.filter { isJs($0.name) }
    if let primaryModel = models.last {
      if primaryModel.name.lowercased().hasSuffix(".gltf") {
        let msg = "Offline .gltf files aren't supported on iOS yet — export as .glb or connect a local Bridge."
        showToast(box, msg)
        postState(box) { [self] s in if readBool(s, "createModalOpen", false) { s.setState(key: "createError", value: msg) } }
        return false
      }
      let caches =
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        ?? FileManager.default.temporaryDirectory
      let stamp = Int64(Date().timeIntervalSince1970 * 1000.0)
      let dir = caches.appendingPathComponent("studio_models/\(stamp)", isDirectory: true)
      do {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var primaryUrl: URL?
        var primaryName = "model.glb"
        var totalBytes: Int64 = 0
        for f in items {
          let rawBase = (f.name as NSString).lastPathComponent
          let ns = rawBase as NSString
          let rawSafe = unsafeFilenameRegex.stringByReplacingMatches(
            in: rawBase, options: [], range: NSRange(location: 0, length: ns.length), withTemplate: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines)
          let safeName = (rawSafe.isEmpty || rawSafe == "." || rawSafe == "..") ? "asset.bin" : rawSafe
          let bytes = try readPickedFileBytes(f.uri)
          let outUrl = dir.appendingPathComponent(safeName)
          try bytes.write(to: outUrl, options: .atomic)
          totalBytes += Int64(bytes.count)
          if f.name == primaryModel.name && f.uri == primaryModel.uri {
            primaryUrl = outUrl
            primaryName = rawBase.isEmpty ? "model.glb" : rawBase
          }
        }
        guard let outUrl = primaryUrl else { return false }
        lock.withLock { localOverrideSession = true }
        openLocalModelFile(box, uriStr: outUrl.absoluteString, name: primaryName, sizeLabel: formatBytes(totalBytes), silentLoading: false)
        showToast(box, items.count > 1 ? "Opened \(primaryName) with \(items.count - 1) linked asset(s)" : "Opened \(primaryName) locally")
        return true
      } catch {
        let msg = "Could not save model: \(error.localizedDescription)"
        showToast(box, msg)
        postState(box) { [self] s in if readBool(s, "createModalOpen", false) { s.setState(key: "createError", value: msg) } }
        return false
      }
    }

    if !scripts.isEmpty {
      lock.withLock { localOverrideSession = true }
      let chosenName = (!entryName.isEmpty ? scripts.first(where: { $0.name == entryName })?.name : nil)
        ?? pickPrimaryJsName(box.store, names: scripts.map { $0.name })
      let chosen = scripts.first(where: { $0.name == chosenName }) ?? scripts[0]
      let name = chosen.name.isEmpty ? "scene.js" : chosen.name
      do {
        let bytes = try readPickedFileBytes(chosen.uri)
        let text = String(decoding: bytes, as: UTF8.self)
        openLocalScriptFile(box, name: name, text: text, summary: "Initial script", silentLoading: false)
        showToast(box, scripts.count > 1 ? "Loaded \(name) (multi-file .js imports require a local bridge)" : "Loaded \(name) locally")
        return true
      } catch {
        showToast(box, "Could not read \(name): \(error.localizedDescription)")
        return false
      }
    }

    let media = items.filter { isMedia($0.name) }
    if !media.isEmpty {
      queueCreateMediaItems(box, items: media)
      postState(box) { [self] s in
        s.setState(key: "createModalIntent", value: readBool(s, "hasModel", false) ? "replace" : "create")
        s.setState(key: "createTab", value: "media")
        s.setState(key: "createError", value: "")
        s.setState(key: "createModalOpen", value: "true")
      }
      return true
    }

    showToast(box, "Unsupported file: \(items[0].name)")
    return false
  }

  func isCreateOpenUsingBridge(_ store: StateStore) -> Bool {
    isBridgeProjectActive(store)
      && (readBool(store, "hasModel", false)
        || readStr(store, "reopenBridgeTitle", "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
  }

  func handleCreateOpenPicked(_ box: StoreBox, items: [(name: String, uri: String)]) async {
    let wasEmpty = lock.withLock { createOpenEntries.isEmpty }
    if wasEmpty && items.count == 1 {
      let lower = items[0].name.lowercased()
      if lower.hasSuffix(".glb") || lower.hasSuffix(".js") || lower.hasSuffix(".mjs") {
        let useBridge = isCreateOpenUsingBridge(box.store)
        if await handlePickedItems(box, items: items, forceLocal: !useBridge) {
          postState(box) { s in s.setState(key: "createModalOpen", value: "false") }
        }
        return
      }
    }
    lock.withLock {
      for f in items {
        let name = f.name.isEmpty ? "file" : f.name
        let rec = QueuedCreateEntry(id: "co_\(createEntrySeq)", name: name, uri: f.uri, isPdf: false)
        createEntrySeq += 1
        if let idx = createOpenEntries.firstIndex(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }) {
          createOpenEntries[idx] = rec
        } else {
          createOpenEntries.append(rec)
        }
      }
    }
    syncCreateOpenUi(box)
  }

  func syncCreateOpenUi(_ box: StoreBox) {
    let snapshot = lock.withLock { createOpenEntries }
    let models = snapshot.filter { let l = $0.name.lowercased(); return l.hasSuffix(".glb") || l.hasSuffix(".gltf") }
    let scripts = snapshot.filter { let l = $0.name.lowercased(); return l.hasSuffix(".js") || l.hasSuffix(".mjs") }
    let primaryName = models.last?.name ?? pickPrimaryJsName(box.store, names: scripts.map { $0.name })
    var arr: [[String: Any]] = []
    lock.withLock {
      for i in createOpenEntries.indices {
        createOpenEntries[i].isEntry = (primaryName != nil && createOpenEntries[i].name == primaryName && createOpenEntries.count > 1)
        let e = createOpenEntries[i]
        arr.append(["id": e.id, "name": e.name, "sizeLabel": "", "isEntry": e.isEntry])
      }
    }
    let notice: String
    if scripts.count > 1 && !isCreateOpenUsingBridge(box.store) {
      notice = "Single .js compiles locally; multi-file .js imports require a connected local Bridge."
    } else if models.isEmpty && scripts.isEmpty && !snapshot.isEmpty {
      notice = "Add a .glb, .gltf, or .js file as the scene entry."
    } else {
      notice = ""
    }
    let json = stringifyJson(arr)
    postState(box) { s in
      s.setState(key: "createQueuedFiles", value: json)
      s.setState(key: "createOpenNotice", value: notice)
    }
  }

  func queueCreateMediaItems(_ box: StoreBox, items: [(name: String, uri: String)]) {
    let sized = items.map { ($0.name, $0.uri, queryPickedFileSizeBytes($0.uri)) }
    lock.withLock {
      for (rawName, uri, sz) in sized {
        let name = rawName.isEmpty ? "file" : rawName
        let rec = QueuedCreateEntry(id: "cm_\(createEntrySeq)", name: name, uri: uri, isPdf: name.lowercased().hasSuffix(".pdf"), sizeBytes: sz)
        createEntrySeq += 1
        if let idx = createMediaEntries.firstIndex(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }) {
          createMediaEntries[idx] = rec
        } else {
          createMediaEntries.append(rec)
        }
      }
    }
    syncCreateMediaUi(box)
  }

  func syncCreateMediaUi(_ box: StoreBox) {
    let arr: [[String: Any]] = lock.withLock {
      createMediaEntries.map { [self] e in
        let szLabel = e.sizeBytes > 0 ? formatBytes(e.sizeBytes) : ""
        return ["id": e.id, "name": e.name, "sizeLabel": szLabel, "isPdf": e.isPdf]
      }
    }
    let json = stringifyJson(arr)
    postState(box) { [self] s in
      s.setState(key: "createMediaFiles", value: json)
      syncCreateMediaCapability(s)
    }
  }

  func computeCreateMediaCapability(_ store: StateStore) -> (mode: String, hint: String, btnLabel: String, canSubmit: Bool) {
    let connected = readBool(store, "bridgeConnected", false)
    let agent = readStr(store, "bridgeAgent", "")
    let (hasAgentCap, count, hasPdf, totalBytes) = lock.withLock {
      (
        bridgeCapabilities.contains("coding-agent"),
        createMediaEntries.count,
        createMediaEntries.contains(where: { $0.isPdf }),
        createMediaEntries.reduce(Int64(0)) { $0 + $1.sizeBytes }
      )
    }
    let bridgeHasRunner = connected && (hasAgentCap || !agent.isEmpty)
    let mode = readStr(store, "backendMode", "bridge")
    let directReady = mode == "direct" && isDirectReady(store)
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    if bridgeHasRunner {
      return ("bridge", "", "Build 3D Scene", count > 0)
    }
    if directReady {
      if count == 0 {
        return (
          "direct-ok",
          "Direct API supports up to \(maxDirectMediaFiles) images or PDFs (pages rasterized automatically for OpenAI/custom) with \(directMediaVisualTurns) visual refinement passes. For full MCP + GLB audit builds, connect a local Bridge.",
          "Generate Draft",
          false
        )
      }
      if count > maxDirectMediaFiles {
        return (
          "direct-limit",
          "Direct API supports up to \(maxDirectMediaFiles) files at once (currently \(count)). Remove extra files or connect a local Bridge.",
          "Generate Draft",
          false
        )
      }
      if totalBytes > Int64(maxDirectMediaTotalBytes) {
        return (
          "direct-limit",
          "Direct API attachments exceed the 20 MB limit. Remove a file or connect a local Bridge.",
          "Generate Draft",
          false
        )
      }
      let hint =
        (hasPdf && provider != "gemini" && provider != "anthropic")
        ? "Uses Direct API (rasterizing up to \(maxDirectPdfPages) PDF pages per file + up to \(directMediaVisualTurns) visual refinement passes). For full MCP reconstruction, connect a local Bridge."
        : "Uses Direct API for a multi-pass draft (compile repair + up to \(directMediaVisualTurns) visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge."
      return ("direct-ok", hint, "Generate Draft", true)
    }
    return (
      "offline",
      "Connect a Direct API key (up to \(maxDirectMediaFiles) images/PDFs with visual refinement) or a local Bridge + AI runner (full MCP reconstruction).",
      "Build 3D Scene",
      false
    )
  }

  func computeCreatePromptCapability(_ store: StateStore) -> (mode: String, hint: String, btnLabel: String, canSubmit: Bool) {
    let connected = readBool(store, "bridgeConnected", false)
    let agent = readStr(store, "bridgeAgent", "")
    let hasAgentCap = lock.withLock { bridgeCapabilities.contains("coding-agent") }
    let bridgeHasRunner = connected && (hasAgentCap || !agent.isEmpty)
    let mode = readStr(store, "backendMode", "bridge")
    let directReady = mode == "direct" && isDirectReady(store)
    if mode == "direct" && directReady {
      return (
        "direct-ok",
        "Uses Direct API for a multi-pass 3D build (compile repair + up to \(directMediaVisualTurns) visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge.",
        "Generate 3D Scene",
        true
      )
    }
    if mode != "offline" && bridgeHasRunner {
      return ("bridge", "", "Build 3D Scene", true)
    }
    return (
      "offline",
      "Connect a Direct API key (multi-pass text-to-3D with visual refinement) or a local Bridge + AI runner (full MCP + GLB builds).",
      "Generate 3D Scene",
      false
    )
  }

  func syncCreateMediaCapability(_ store: StateStore) {
    let cap = computeCreateMediaCapability(store)
    store.setState(key: "createMediaMode", value: cap.mode)
    store.setState(key: "createMediaHint", value: cap.hint)
    store.setState(key: "createMediaBtnLabel", value: cap.btnLabel)
    store.setState(key: "createMediaCanSubmit", value: cap.canSubmit ? "true" : "false")
    let pCap = computeCreatePromptCapability(store)
    store.setState(key: "createPromptMode", value: pCap.mode)
    store.setState(key: "createPromptHint", value: pCap.hint)
    store.setState(key: "createPromptBtnLabel", value: pCap.btnLabel)
    store.setState(key: "createPromptCanSubmit", value: pCap.canSubmit ? "true" : "false")
  }

  func closeCreateDialog(_ box: StoreBox) {
    let pending = lock.withLock { () -> (String, Int)? in
      sampleAduReqGen += 1
      createMediaEntries.removeAll()
      return pendingCompile.map { ($0.kind, $0.token) }
    }
    let restore =
      (pending != nil && (pending!.0 == "paste" || pending!.0 == "url"))
      ? clearPendingCompile(expectedToken: pending!.1)?.prev : nil
    postState(box) { [self] s in
      if let restore { restoreSceneSnapshot(s, snap: restore) }
      s.setState(key: "createModalOpen", value: "false")
      s.setState(key: "createUrlBusy", value: "false")
      s.setState(key: "createPasteBusy", value: "false")
      s.setState(key: "createMediaFiles", value: "[]")
      s.setState(key: "createMediaPrompt", value: "")
      s.setState(key: "createMediaWorkflow", value: "general")
      s.setState(key: "createMediaSampleBusy", value: "false")
      s.setState(key: "createMediaBusy", value: "false")
      s.setState(key: "createPromptText", value: "")
      s.setState(key: "createPromptWorkflow", value: "general")
      s.setState(key: "createPromptBusy", value: "false")
      s.setState(key: "createError", value: "")
    }
  }

  func closeScriptModal(_ box: StoreBox) {
    let kind = lock.withLock { pendingCompile?.kind }
    let restore = kind == "script" ? clearPendingCompile()?.prev : nil
    postState(box) { [self] s in
      if let restore { restoreSceneSnapshot(s, snap: restore) }
      s.setState(key: "scriptModalOpen", value: "false")
      s.setState(key: "scriptModalBusy", value: "false")
      s.setState(key: "scriptModalError", value: "")
      s.setState(key: "scriptModalDiskChanged", value: "false")
    }
  }

  func compilePastedScript(_ box: StoreBox, filename: String, code: String) async {
    if isBridgeProjectActive(box.store) && readStr(box.store, "createModalIntent", "create") == "replace" {
      let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
      let payload: [String: Any] = ["path": filename, "content": code, "rebuild": true, "summary": "Pasted \(filename)"]
      do {
        let body = try JSONSerialization.data(withJSONObject: payload)
        let (status, text) = try await httpRequest(method: "POST", urlStr: apiUrl(base, "/project/files"), headers: ["Content-Type": "application/json"], body: body)
        let parsed = parseJsonObject(text)
        guard (200..<300).contains(status) else {
          let err = jsonString(parsed?["error"])
          throw StudioError(err.isEmpty ? "HTTP \(status)" : err)
        }
        if let proj = parsed?["project"] as? [String: Any] {
          applyProject(box, projectJson: stringifyJson(proj), base: base, preserveView: false)
        }
        postState(box) { s in
          s.setState(key: "createPasteBusy", value: "false")
          s.setState(key: "createModalOpen", value: "false")
        }
        showToast(box, "Saved & compiled \(filename)")
      } catch {
        postState(box) { s in
          s.setState(key: "createPasteBusy", value: "false")
          s.setState(key: "createError", value: error.localizedDescription)
        }
      }
      return
    }
    let prevSnap = captureSceneSnapshot(box.store)
    lock.withLock { localOverrideSession = true }
    beginPendingCompile(box, kind: "paste", prev: prevSnap, name: filename, pushHistory: false)
    openLocalScriptFile(box, name: filename, text: code, summary: "Pasted script", silentLoading: true)
  }

  func submitCreateFromMedia(_ box: StoreBox, userPrompt: String) async {
    let acquired = lock.withLock { () -> Bool in
      guard !submitCreateMediaInFlight else { return false }
      submitCreateMediaInFlight = true
      return true
    }
    guard acquired else { return }
    var bridgePromptToRun: String?
    var directRun: (prompt: String, job: DirectMediaJob)?
    do {
      defer { lock.withLock { submitCreateMediaInFlight = false } }
      guard !readBool(box.store, "createMediaSampleBusy", false) else { return }
      if readBool(box.store, "isEditing", false) {
        postState(box) { s in s.setState(key: "createError", value: "An AI build or edit is already running. Wait for it to finish first.") }
        return
      }
      let items = lock.withLock { createMediaEntries }
      guard !items.isEmpty else { return }
      let cap = computeCreateMediaCapability(box.store)
      guard cap.canSubmit else { return }
      let workflow = readStr(box.store, "createMediaWorkflow", "general") == "architecture" ? "architecture" : "general"
      lock.withLock { sampleAduReqGen += 1 }
      postState(box) { s in
        s.setState(key: "createMediaSampleBusy", value: "false")
        s.setState(key: "createMediaBusy", value: "true")
        s.setState(key: "createError", value: "")
      }
      if cap.mode == "bridge" {
        let ok = await handlePickedItems(
          box, items: items.map { ($0.name, $0.uri) }, forceBridge: true, forceKind: "reference",
          skipRebuild: true, skipApplyProject: true)
        guard ok else { throw StudioError("Failed to upload reference files") }
        let names = items.map { "references/\($0.name)" }.joined(separator: ", ")
        let archNote =
          workflow == "architecture"
          ? "\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks)."
          : ""
        let fullPrompt =
          "Construct a 3D Three-Live scene from the uploaded reference file(s): \(names). "
          + "Use the available MCP/validation tools to inspect and verify geometry and proportions."
          + archNote
          + (userPrompt.isEmpty ? "" : "\n\nUser instructions: \(userPrompt)")
        lock.withLock {
          createMediaEntries.removeAll()
          localOverrideSession = false
          loadedDemoId = ""
          loadedDemoSource = ""
        }
        postState(box) { s in
          s.setState(key: "activeDemoId", value: "")
          s.setState(key: "createMediaFiles", value: "[]")
          s.setState(key: "createMediaPrompt", value: "")
          s.setState(key: "createMediaWorkflow", value: "general")
          s.setState(key: "createMediaBusy", value: "false")
          s.setState(key: "createModalOpen", value: "false")
          s.setState(key: "drawerOpen", value: "true")
          s.setState(key: "activeTab", value: "edit")
        }
        bridgePromptToRun = fullPrompt
      } else if cap.mode == "direct-ok" {
        var loaded: [DirectMediaItem] = []
        var totalBytes = 0
        for it in items {
          let remaining = maxDirectMediaTotalBytes - totalBytes
          let data = try readPickedFileBytes(it.uri, maxBytes: remaining)
          guard !data.isEmpty else { throw StudioError("File \(it.name) is empty.") }
          totalBytes += data.count
          loaded.append(DirectMediaItem(name: it.name, data: data, isPdf: it.isPdf))
        }
        let isSampleAdu = items.allSatisfy { $0.isSampleAdu }
        let job = DirectMediaJob(items: loaded, workflow: workflow, isSampleAdu: isSampleAdu)
        let badge = items.count == 1 ? items[0].name : "\(items.count) files"
        let fallbackPrompt =
          workflow == "architecture"
          ? (isSampleAdu ? sampleAduPrompt : defaultArchPrompt)
          : "Build a detailed 3D scene matching \(items.count == 1 ? "this reference image." : "these reference files.")"
        lock.withLock {
          pendingDirectImageName = ""
          pendingDirectImageData = nil
          pendingDirectMediaJob = nil
          createMediaEntries.removeAll()
        }
        postState(box) { s in
          s.setState(key: "directPendingImage", value: badge)
          s.setState(key: "createMediaFiles", value: "[]")
          s.setState(key: "createMediaPrompt", value: "")
          s.setState(key: "createMediaWorkflow", value: "general")
          s.setState(key: "createMediaBusy", value: "false")
          s.setState(key: "createModalOpen", value: "false")
          s.setState(key: "drawerOpen", value: "true")
          s.setState(key: "activeTab", value: "edit")
        }
        directRun = (userPrompt.isEmpty ? fallbackPrompt : userPrompt, job)
      } else {
        throw StudioError("Configure a Direct API key or connect a local Bridge first.")
      }
    } catch {
      postState(box) { s in
        s.setState(key: "createMediaBusy", value: "false")
        s.setState(key: "createError", value: error.localizedDescription)
      }
    }
    if let p = bridgePromptToRun {
      await runBridgeEdit(box, prompt: p, selectionsJson: "[]", speedMode: "full")
    } else if let d = directRun {
      await runDirectEdit(box, prompt: d.prompt, selectionsJson: "[]", speedMode: "full", mediaJobOverride: d.job)
    }
  }
}
