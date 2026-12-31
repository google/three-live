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

    reg.registerAsync("studio.host.openUrl") { [self] call in
      let raw = { jsonString(parseCallArgs(call)["url"]) }()
      let hasBadChar = raw.unicodeScalars.contains { $0.value <= 0x1F || $0.value == 0x7F || $0.value == 0x5C }
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      let lower = trimmed.lowercased()
      let afterScheme: Substring
      if lower.hasPrefix("https://") {
        afterScheme = trimmed.dropFirst(8)
      } else if lower.hasPrefix("http://") {
        afterScheme = trimmed.dropFirst(7)
      } else {
        afterScheme = ""
      }
      let authority = afterScheme.prefix { $0 != "/" && $0 != "?" && $0 != "#" }
      guard !hasBadChar, !authority.isEmpty, !authority.contains("@"),
        let url = URL(string: trimmed)
      else { return HostFunctionReply(resultJson: "{\"ok\":false}") }
      Task { @MainActor in
        #if canImport(UIKit)
          UIApplication.shared.open(url, options: [:], completionHandler: nil)
        #elseif canImport(AppKit)
          NSWorkspace.shared.open(url)
        #endif
      }
      return HostFunctionReply(resultJson: "{\"ok\":true}")
    }
  }
}
