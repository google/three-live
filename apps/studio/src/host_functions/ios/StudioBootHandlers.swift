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
  func registerBootHandlers(_ reg: HostFunctionRegistry) {
    reg.register("studio.selectDirectProvider") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let provider = normalizeProvider(call.args["provider"] ?? "gemini")
      let def = providerDefault(for: provider)
      postState(box) { [self] s in
        s.setState(key: "directProvider", value: provider)
        s.setState(key: "directModel", value: def.model)
        s.setState(key: "directImageModel", value: "")
        if provider != "openai-compatible" {
          s.setState(key: "directEndpoint", value: "")
        }
        updateBackendStatus(s)
      }
      return nil
    }

    reg.register("studio.saveDirectSettings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let provider = normalizeProvider(readStr(rawStore, "directProvider", "gemini"))
      let endpoint = readStr(rawStore, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
      if !endpoint.isEmpty && !isAllowedDirectEndpoint(endpoint) {
        showToast(box, "Endpoint must be https:// or http://localhost")
        return nil
      }
      let def = providerDefault(for: provider)
      let model = readStr(rawStore, "directModel", def.model)
      let imageModel = readStr(rawStore, "directImageModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let apiKey = readStr(rawStore, "directApiKey", "")
      defaults.set(provider, forKey: "directProvider")
      defaults.set(endpoint, forKey: "directEndpoint")
      defaults.set(model, forKey: "directModel")
      defaults.set(imageModel, forKey: "directImageModel")
      defaults.set("direct", forKey: "backendMode")
      saveApiKey(apiKey)
      postState(box) { [self] s in
        let wasAutoFrame = readStr(s, "backendModalContext", "") == "auto-frame"
        let modalCtx = readStr(s, "backendModalContext", "")
        let wasCreateAi = modalCtx == "create-media" || modalCtx == "create-prompt"
        let directReady = isDirectReady(s)
        s.setState(key: "directProvider", value: provider)
        s.setState(key: "backendMode", value: "direct")
        s.setState(key: "backendModalTab", value: "")
        s.setState(key: "backendModalNotice", value: "")
        s.setState(key: "backendModalContext", value: "")
        s.setState(key: "photoError", value: "")
        updateBackendStatus(s)
        if readBool(s, "photoOpen", false) || readBool(s, "photoMode", false) {
          if readBool(s, "photoCanPhotoreal", false) || (wasAutoFrame && directReady) {
            s.setState(key: "backendModalOpen", value: "false")
          }
          if wasAutoFrame && directReady {
            s.setState(key: "frameAutoError", value: "")
          }
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
        } else if (wasAutoFrame || wasCreateAi) && directReady {
          if wasAutoFrame { s.setState(key: "frameAutoError", value: "") }
          s.setState(key: "backendModalOpen", value: "false")
        }
        showToast(
          box,
          (wasAutoFrame && directReady)
            ? "Saved Direct API settings — ready for Auto-frame"
            : "Saved Direct API settings locally"
        )
      }
      return nil
    }

    reg.register("studio.selectPhotoProvider") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let norm = normalizePhotoProvider(call.args["provider"] ?? "gemini")
      let provider = norm.isEmpty ? "gemini" : norm
      defaults.set(provider, forKey: "photoProvider")
      postState(box) { [self] s in
        s.setState(key: "photoProvider", value: provider)
        s.setState(key: "photoImageModel", value: "")
        updateBackendStatus(s)
      }
      return nil
    }

    reg.register("studio.savePhotoAiSettings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let key = readStr(rawStore, "photoApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let model = readStr(rawStore, "photoImageModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let directProv = normalizeProvider(readStr(rawStore, "directProvider", "gemini"))
      let rawProv = normalizePhotoProvider(readStr(rawStore, "photoProvider", ""))
      let provider = key.isEmpty ? "" : (rawProv.isEmpty ? (directProv == "openai" ? "openai" : "gemini") : rawProv)
      defaults.set(provider, forKey: "photoProvider")
      defaults.set(model, forKey: "photoImageModel")
      savePhotoApiKey(key)
      // Preserve `backendMode` so saving Image AI settings never disrupts the Edit pane.
      postState(box) { [self] s in
        s.setState(key: "photoProvider", value: provider)
        s.setState(key: "photoError", value: "")
        updateBackendStatus(s)
        if readBool(s, "photoOpen", false) || readBool(s, "photoMode", false) {
          if readBool(s, "photoCanPhotoreal", false) {
            s.setState(key: "backendModalTab", value: "")
            s.setState(key: "backendModalNotice", value: "")
            s.setState(key: "backendModalContext", value: "")
            s.setState(key: "backendModalOpen", value: "false")
          }
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
        }
      }
      showToast(box, key.isEmpty ? "Cleared dedicated Photo Image AI key" : "Saved Photo Image AI settings locally")
      return nil
    }

    reg.register("studio.clearPendingImage") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      lock.withLock {
        pendingDirectImageName = ""
        pendingDirectImageData = nil
        pendingDirectMediaJob = nil
      }
      postState(StoreBox(rawStore)) { s in s.setState(key: "directPendingImage", value: "") }
      return nil
    }

    reg.register("studio.pickFiles") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let mode = call.args["mode"] ?? "all"
      let mimes: [String]
      switch mode {
      case "model":
        mimes = ["model/gltf-binary", "model/gltf+json", ".glb", ".gltf", ".js", ".mjs", ".bin", "text/javascript", "image/*"]
      case "source":
        mimes = ["text/javascript", "application/javascript", ".js", ".mjs"]
      case "reference":
        mimes = ["application/pdf", "image/*"]
      default:
        mimes = ["*/*"]
      }
      let options = FilePickerOptions(mimeTypes: mimes, multiple: true)
      DeviceHardware.shared.showFilePicker(options: options) { [self] files in
        guard let files else {
          showToast(box, "File picker unavailable")
          return
        }
        guard !files.isEmpty else { return }
        let items = files.map { ($0.name, $0.uri) }
        Task { _ = await self.handlePickedItems(box, items: items) }
      }
      return nil
    }

    reg.register("studio.sendEdit") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let prompt = readStr(rawStore, "promptText", "").trimmingCharacters(in: .whitespacesAndNewlines)
      if prompt.isEmpty || readBool(rawStore, "isEditing", false) { return nil }
      let mode = readStr(rawStore, "backendMode", "bridge")
      let connected = readBool(rawStore, "bridgeConnected", false)
      let bridgeActive = isBridgeProjectActive(rawStore)
      let speedMode = readStr(rawStore, "editSpeedMode", "auto")
      let selectionsJson = readStr(rawStore, "selections", "[]")
      if mode == "direct" {
        Task {
          await self.runDirectEdit(
            box, prompt: prompt, selectionsJson: selectionsJson, speedMode: speedMode)
        }
        return nil
      }
      if mode != "bridge" || !bridgeActive {
        postState(box) { s in s.setState(key: "backendModalOpen", value: "true") }
        showToast(
          box,
          (connected && !bridgeActive)
            ? "Demo scenes are local — switch to Direct API to edit, or reopen your Bridge project."
            : "Connect a bridge, configure Direct API, or use Copy Prompt.")
        return nil
      }
      Task {
        await self.runBridgeEdit(
          box, prompt: prompt, selectionsJson: selectionsJson, speedMode: speedMode)
      }
      return nil
    }

    reg.register("studio.onEditResult") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      if let depth = parseArgInt(call.args["undoDepth"]), depth >= 0 {
        lock.withLock { localPatchUndoDepth = depth }
        postState(box) { [self] s in
          let versions = parseJsonArray(readStr(s, "versions", "[]"))
          let canUndo = !resolveUndoTargetId(versions).isEmpty || depth > 0
          s.setState(key: "canUndo", value: canUndo ? "true" : "false")
        }
      }
      let waiter = lock.withLock { () -> PendingEdit? in
        let current = pendingEdit
        pendingEdit = nil
        return current
      }
      if let waiter {
        waiter.timeoutTask?.cancel()
        waiter.continuation.resume(returning: call.args)
      } else {
        let op = call.args["op"] ?? ""
        if !op.isEmpty && op != "undo" {
          if parseArgBool(call.args["applied"]) {
            showToast(box, "Patch applied (\(op))")
          } else if let err = call.args["error"], !err.isEmpty {
            reportPatchFailure(box, prefix: "Patch error", message: err)
          }
        }
      }
      return nil
    }

    reg.register("studio.restoreVersion") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      cancelActiveDirectMediaBuild(box, resetEditing: true)
      postState(box) { s in s.setState(key: "historyOpen", value: "false") }
      guard let versionId = call.args["versionId"], !versionId.isEmpty else { return nil }
      Task { await self.restoreVersion(box, versionId: versionId) }
      return nil
    }

    reg.register("studio.undoVersion") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      postState(box) { s in s.setState(key: "historyOpen", value: "false") }
      Task {
        let versions = self.parseJsonArray(self.readStr(box.store, "versions", "[]"))
        let targetId = self.resolveUndoTargetId(versions)
        if !targetId.isEmpty {
          await self.restoreVersion(box, versionId: targetId)
          return
        }
        if !self.isBridgeProjectActive(box.store)
          && self.lock.withLock({ self.localPatchUndoDepth > 0 })
        {
          if (try? await self.dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}")) != nil {
            self.showToast(box, "Undid last patch")
          }
        }
      }
      return nil
    }

    reg.register("studio.copyPrompt") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let text = buildCopyPrompt(rawStore)
      guard !text.isEmpty else { return nil }
      Task { @MainActor in
        #if canImport(UIKit)
          UIPasteboard.general.string = text
        #elseif canImport(AppKit)
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(text, forType: .string)
        #endif
      }
      showToast(box, "Copied context prompt")
      return nil
    }

    reg.register("studio.openUrl") { call in
      guard let raw = call.args["url"]?.trimmingCharacters(in: .whitespacesAndNewlines),
        raw.lowercased().hasPrefix("https://") || raw.lowercased().hasPrefix("http://"),
        let url = URL(string: raw)
      else { return nil }
      Task { @MainActor in
        #if canImport(UIKit)
          UIApplication.shared.open(url, options: [:], completionHandler: nil)
        #elseif canImport(AppKit)
          NSWorkspace.shared.open(url)
        #endif
      }
      return nil
    }
  }
}
