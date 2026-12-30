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
  func submitCreateFromPrompt(_ box: StoreBox, userPrompt: String) async {
    let acquired = lock.withLock { () -> Bool in
      guard !submitCreatePromptInFlight else { return false }
      submitCreatePromptInFlight = true
      return true
    }
    guard acquired else { return }
    var bridgePromptToRun: String?
    var directRun: (prompt: String, job: DirectMediaJob)?
    do {
      defer { lock.withLock { submitCreatePromptInFlight = false } }
      if readBool(box.store, "isEditing", false) {
        postState(box) { s in s.setState(key: "createError", value: "An AI build or edit is already running. Wait for it to finish first.") }
        return
      }
      let trimmed = userPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty else {
        postState(box) { s in s.setState(key: "createError", value: "Describe the 3D scene you want to generate first.") }
        return
      }
      let cap = computeCreatePromptCapability(box.store)
      guard cap.canSubmit && cap.mode != "offline" else {
        postState(box) { [self] s in
          syncCreateMediaCapability(s)
          s.setState(key: "createError", value: "Configure a Direct API key or connect a local Bridge first.")
        }
        return
      }
      let workflow = readStr(box.store, "createPromptWorkflow", "general") == "architecture" ? "architecture" : "general"
      postState(box) { [self] s in
        syncCreateMediaCapability(s)
        s.setState(key: "createPromptText", value: trimmed)
        s.setState(key: "createPromptBusy", value: "true")
        s.setState(key: "createError", value: "")
      }
      if cap.mode == "bridge" {
        let archNote =
          workflow == "architecture"
          ? "\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks)."
          : ""
        let fullPrompt =
          "Create a new 3D Three-Live scene from scratch matching the prompt below. Replace the active scene entry cleanly and use the available MCP/validation tools to inspect and verify geometry, proportions, and lighting."
          + archNote
          + "\n\nPrompt: \(trimmed)"
        lock.withLock {
          localOverrideSession = false
          loadedDemoId = ""
          loadedDemoSource = ""
        }
        postState(box) { s in
          s.setState(key: "activeDemoId", value: "")
          s.setState(key: "createPromptText", value: "")
          s.setState(key: "createPromptWorkflow", value: "general")
          s.setState(key: "createPromptBusy", value: "false")
          s.setState(key: "createModalOpen", value: "false")
          s.setState(key: "drawerOpen", value: "true")
          s.setState(key: "activeTab", value: "edit")
        }
        bridgePromptToRun = fullPrompt
      } else if cap.mode == "direct-ok" {
        let job = DirectMediaJob(items: [], workflow: workflow, isSampleAdu: false, isPromptOnly: true)
        lock.withLock {
          pendingDirectImageName = ""
          pendingDirectImageData = nil
          pendingDirectMediaJob = nil
        }
        postState(box) { s in
          s.setState(key: "directPendingImage", value: "")
          s.setState(key: "createPromptText", value: "")
          s.setState(key: "createPromptWorkflow", value: "general")
          s.setState(key: "createPromptBusy", value: "false")
          s.setState(key: "createModalOpen", value: "false")
          s.setState(key: "drawerOpen", value: "true")
          s.setState(key: "activeTab", value: "edit")
        }
        directRun = (trimmed, job)
      } else {
        throw StudioError("Configure a Direct API key or connect a local Bridge first.")
      }
    } catch {
      postState(box) { s in
        s.setState(key: "createPromptBusy", value: "false")
        s.setState(key: "createError", value: error.localizedDescription)
      }
    }
    if let p = bridgePromptToRun {
      await runBridgeEdit(box, prompt: p, selectionsJson: "[]", speedMode: "full")
    } else if let d = directRun {
      await runDirectEdit(box, prompt: d.prompt, selectionsJson: "[]", speedMode: "full", mediaJobOverride: d.job)
    }
  }

  func fetchBridgeScriptIntoModal(_ box: StoreBox, relPath: String, reload: Bool) async {
    let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
    let enc = relPath.replacingOccurrences(of: "\\", with: "/").split(separator: "/").map { encodePathSegment(String($0)) }.joined(separator: "/")
    do {
      let (status, text) = try await httpRequest(method: "GET", urlStr: apiUrl(base, "/files/\(enc)"))
      guard (200..<300).contains(status) else { throw StudioError("HTTP \(status)") }
      postState(box) { s in
        s.setState(key: "scriptModalCode", value: text)
        s.setState(key: "scriptModalOriginal", value: text)
        s.setState(key: "scriptModalDiskChanged", value: "false")
        s.setState(key: "scriptModalLoading", value: "false")
      }
    } catch {
      postState(box) { s in
        if !reload {
          s.setState(key: "scriptModalCode", value: "")
          s.setState(key: "scriptModalOriginal", value: "")
        }
        s.setState(key: "scriptModalLoading", value: "false")
        s.setState(key: "scriptModalError", value: (reload ? "Reload failed: " : "Failed to load \(relPath): ") + error.localizedDescription)
      }
    }
  }

  func notifyScriptModalDiskChange(_ box: StoreBox, base: String) async {
    let p = readStr(box.store, "scriptModalPath", "")
    let target = p.isEmpty ? readStr(box.store, "entryFile", "") : p
    guard !target.isEmpty else { return }
    let enc = target.replacingOccurrences(of: "\\", with: "/").split(separator: "/").map { encodePathSegment(String($0)) }.joined(separator: "/")
    guard let (status, text) = try? await httpRequest(method: "GET", urlStr: apiUrl(base, "/files/\(enc)")), (200..<300).contains(status) else { return }
    postState(box) { [self] s in
      guard readBool(s, "scriptModalOpen", false) else { return }
      let orig = readStr(s, "scriptModalOriginal", "")
      let cur = readStr(s, "scriptModalCode", "")
      guard text != orig else { return }
      if cur == orig {
        s.setState(key: "scriptModalCode", value: text)
        s.setState(key: "scriptModalOriginal", value: text)
        s.setState(key: "scriptModalDiskChanged", value: "false")
      } else {
        s.setState(key: "scriptModalDiskChanged", value: "true")
      }
    }
  }

  func recompileScript(_ box: StoreBox, target: String, code: String) async {
    let baseName = (target as NSString).lastPathComponent
    if isBridgeProjectActive(box.store) {
      let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
      let entry = readStr(box.store, "entryFile", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let isEntry = !entry.isEmpty
        ? entry.replacingOccurrences(of: "\\", with: "/") == target.replacingOccurrences(of: "\\", with: "/")
        : readStr(box.store, "modelFile", "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      let payload: [String: Any] = ["path": target, "content": code, "activate": isEntry, "rebuild": true, "summary": "Edited \(baseName)"]
      do {
        let body = try JSONSerialization.data(withJSONObject: payload)
        let (status, text) = try await httpRequest(method: "POST", urlStr: apiUrl(base, "/project/files"), headers: ["Content-Type": "application/json"], body: body)
        let parsed = parseJsonObject(text)
        guard (200..<300).contains(status) else {
          let err = jsonString(parsed?["error"])
          throw StudioError(err.isEmpty ? "HTTP \(status)" : err)
        }
        if let proj = parsed?["project"] as? [String: Any] {
          applyProject(box, projectJson: stringifyJson(proj), base: base, preserveView: true)
        }
        postState(box) { s in
          s.setState(key: "scriptModalOriginal", value: code)
          s.setState(key: "scriptModalDiskChanged", value: "false")
          s.setState(key: "scriptModalBusy", value: "false")
          s.setState(key: "scriptModalOpen", value: "false")
        }
        showToast(box, "Saved & recompiled \(baseName)")
      } catch {
        postState(box) { s in
          s.setState(key: "scriptModalBusy", value: "false")
          s.setState(key: "scriptModalError", value: error.localizedDescription)
        }
      }
      return
    }
    let prev = captureSceneSnapshot(box.store)
    beginPendingCompile(box, kind: "script", prev: prev, name: target, pushHistory: true, nextCode: code)
    lock.withLock { scriptCompileStartedAt = Date().timeIntervalSince1970 }
    let same = readStr(box.store, "inlineCode", "") == code
    postState(box) { s in
      s.setState(key: "modelUrl", value: "")
      s.setState(key: "inlineCode", value: same ? "" : code)
      s.setState(key: "entryFile", value: target)
      s.setState(key: "modelFile", value: "")
      s.setState(key: "canShareLink", value: "true")
    }
    if same {
      try? await Task.sleep(nanoseconds: 16_000_000)
      postState(box) { s in s.setState(key: "inlineCode", value: code) }
    }
  }

  func exportCurrentScript(_ box: StoreBox, entry: String) async {
    var code = readStr(box.store, "inlineCode", "")
    if code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && isBridgeProjectActive(box.store) && !entry.isEmpty {
      let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
      let enc = entry.replacingOccurrences(of: "\\", with: "/").split(separator: "/").map { encodePathSegment(String($0)) }.joined(separator: "/")
      if let (status, text) = try? await httpRequest(method: "GET", urlStr: apiUrl(base, "/files/\(enc)")), (200..<300).contains(status) {
        code = text
      }
    }
    guard !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      showToast(box, "No scene script available")
      return
    }
    let rawName = (entry as NSString).lastPathComponent
    let fn = rawName.isEmpty ? "scene.js" : rawName
    await MainActor.run { self.presentFileShareSheet(box, filename: fn, data: Data(code.utf8), isText: true) }
  }

  @MainActor
  func presentPhotoShareSheet(_ box: StoreBox, filename: String, pngBytes: Data) {
    presentFileShareSheet(box, filename: filename, data: pngBytes, isText: false)
  }

  @MainActor
  func presentFileShareSheet(_ box: StoreBox, filename: String, data: Data, isText: Bool) {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      isText ? "studio_scripts" : "studio_photos", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let fileUrl = dir.appendingPathComponent(filename)
      try data.write(to: fileUrl, options: .atomic)
      #if canImport(UIKit)
        let activity = UIActivityViewController(activityItems: [fileUrl], applicationActivities: nil)
        guard let root = topViewController() else {
          showToast(box, isText ? "Saved temporary script: \(filename)" : "Saved temporary photo: \(filename)")
          return
        }
        if let pop = activity.popoverPresentationController {
          pop.sourceView = root.view
          pop.sourceRect = CGRect(x: root.view.bounds.midX, y: root.view.bounds.midY, width: 1, height: 1)
          pop.permittedArrowDirections = []
        }
        root.present(activity, animated: true)
      #elseif canImport(AppKit)
        let pb = NSPasteboard.general
        pb.clearContents()
        if isText {
          pb.setString(String(decoding: data, as: UTF8.self), forType: .string)
          showToast(box, "Copied \(filename) to clipboard")
        } else {
          pb.setData(data, forType: .png)
          showToast(box, "Copied PNG to clipboard")
        }
      #endif
    } catch {
      showToast(box, "Share failed: \(error.localizedDescription)")
    }
  }

  #if canImport(UIKit)
    @MainActor
    func topViewController() -> UIViewController? {
      let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
      let window =
        scenes.flatMap(\.windows).first(where: \.isKeyWindow)
        ?? scenes.flatMap(\.windows).first
      var top = window?.rootViewController
      while let presented = top?.presentedViewController {
        top = presented
      }
      return top
    }
  #endif
}
