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
  func registerCreateHandlers(_ reg: HostFunctionRegistry) {
    reg.register("studio.pickCreateFiles") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let kind = call.args["kind"] ?? "open"
      let mimes =
        kind == "media"
        ? ["image/*", "application/pdf", ".png", ".jpg", ".jpeg", ".webp", ".pdf"]
        : ["model/gltf-binary", "model/gltf+json", ".glb", ".gltf", ".js", ".mjs", ".bin", ".ktx2", "image/*", "*/*"]
      let options = FilePickerOptions(mimeTypes: mimes, multiple: true)
      DeviceHardware.shared.showFilePicker(options: options) { [self] files in
        guard let files else {
          showToast(box, "File picker unavailable")
          return
        }
        guard !files.isEmpty else { return }
        postState(box) { s in s.setState(key: "createError", value: "") }
        let items = files.map { ($0.name, $0.uri) }
        if kind == "media" {
          queueCreateMediaItems(box, items: items)
        } else {
          Task { await self.handleCreateOpenPicked(box, items: items) }
        }
      }
      return nil
    }

    reg.register("studio.removeCreateFile") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      if readBool(rawStore, "createMediaBusy", false) { return nil }
      let box = StoreBox(rawStore)
      let kind = call.args["kind"] ?? "open"
      if kind == "media" && parseArgBool(call.args["all"]) {
        lock.withLock {
          sampleAduReqGen += 1
          createMediaEntries.removeAll()
        }
        postState(box) { s in s.setState(key: "createMediaSampleBusy", value: "false") }
        syncCreateMediaUi(box)
        return nil
      }
      guard let id = call.args["id"], !id.isEmpty else { return nil }
      lock.withLock {
        if kind == "media" {
          createMediaEntries.removeAll { $0.id == id }
        } else {
          createOpenEntries.removeAll { $0.id == id }
        }
      }
      if kind == "media" { syncCreateMediaUi(box) } else { syncCreateOpenUi(box) }
      return nil
    }

    reg.register("studio.loadSampleAduDrawings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let reqGen = lock.withLock { () -> Int in
        sampleAduReqGen += 1
        return sampleAduReqGen
      }
      postState(box) { s in
        s.setState(key: "createMediaSampleBusy", value: "true")
        s.setState(key: "createError", value: "")
      }
      Task { [self] in
        do {
          guard
            let manifestUrl = Bundle.main.url(
              forResource: "manifest", withExtension: "json", subdirectory: "samples/pacific-adu"
            ),
            let manifestData = try? Data(contentsOf: manifestUrl),
            let manifestText = String(data: manifestData, encoding: .utf8),
            let manifest = parseJsonObject(manifestText)
          else {
            throw StudioError("Sample ADU drawings are not bundled in this build.")
          }
          let sheets = (manifest["sheets"] as? [Any]) ?? []
          guard !sheets.isEmpty else {
            throw StudioError("Sample ADU manifest contains no sheets.")
          }
          var loaded: [(name: String, uri: String, sizeBytes: Int64)] = []
          for item in sheets {
            guard let sh = item as? [String: Any] else { continue }
            let fname = jsonString(sh["file"]).trimmingCharacters(in: .whitespacesAndNewlines)
            if fname.isEmpty || fname == "." || fname.contains("/") || fname.contains("\\") || fname.contains("..") { continue }
            let ns = fname as NSString
            let stem = ns.deletingPathExtension
            let ext = ns.pathExtension
            guard
              let imgUrl = Bundle.main.url(
                forResource: stem, withExtension: ext.isEmpty ? nil : ext, subdirectory: "samples/pacific-adu"
              )
            else {
              throw StudioError("Failed to load sample sheet \(fname)")
            }
            let attrs = try? FileManager.default.attributesOfItem(atPath: imgUrl.path)
            let sz = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
            loaded.append((fname, imgUrl.absoluteString, sz))
          }
          guard !loaded.isEmpty else {
            throw StudioError("Sample ADU manifest contains no valid sheets.")
          }
          let newEntries = lock.withLock { () -> [QueuedCreateEntry]? in
            guard reqGen == sampleAduReqGen else { return nil }
            let built = loaded.map { f in
              let rec = QueuedCreateEntry(
                id: "cm_\(createEntrySeq)", name: f.name, uri: f.uri, isPdf: false, sizeBytes: f.sizeBytes, isSampleAdu: true
              )
              createEntrySeq += 1
              return rec
            }
            createMediaEntries = built
            return built
          }
          guard let newEntries else { return }
          let filesArr: [[String: Any]] = newEntries.map { e in
            ["id": e.id, "name": e.name, "sizeLabel": e.sizeBytes > 0 ? formatBytes(e.sizeBytes) : "", "isPdf": false]
          }
          let filesJson = stringifyJson(filesArr)
          await postStateAsync(box) { [self] s in
            guard lock.withLock({ reqGen == sampleAduReqGen }) else { return }
            s.setState(key: "createMediaFiles", value: filesJson)
            s.setState(key: "createMediaWorkflow", value: "architecture")
            if readStr(s, "createMediaPrompt", "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
              s.setState(key: "createMediaPrompt", value: sampleAduPrompt)
            }
            s.setState(key: "createMediaSampleBusy", value: "false")
            syncCreateMediaCapability(s)
          }
          if lock.withLock({ reqGen == sampleAduReqGen }) {
            showToast(box, "Loaded \(loaded.count) Pacific ADU sample sheets (Architecture mode)")
          }
        } catch {
          postState(box) { [self] s in
            guard lock.withLock({ reqGen == sampleAduReqGen }) else { return }
            s.setState(key: "createMediaSampleBusy", value: "false")
            s.setState(key: "createError", value: error.localizedDescription)
          }
        }
      }
      return nil
    }

    reg.register("studio.submitCreateFiles") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let snapshot = lock.withLock { createOpenEntries }
      guard !snapshot.isEmpty else { return nil }
      let hasEntry = snapshot.contains {
        let l = $0.name.lowercased()
        return l.hasSuffix(".glb") || l.hasSuffix(".gltf") || l.hasSuffix(".js") || l.hasSuffix(".mjs")
      }
      if !hasEntry {
        postState(box) { s in s.setState(key: "createError", value: "Add a .glb, .gltf, or .js file as the scene entry.") }
        return nil
      }
      let entryName = snapshot.first(where: { $0.isEntry })?.name ?? ""
      let items = snapshot.map { ($0.name, $0.uri) }
      cancelActiveDirectMediaBuild(box, resetEditing: true)
      Task {
        let useBridge = self.isCreateOpenUsingBridge(box.store)
        let ok = await self.handlePickedItems(box, items: items, entryName: entryName, forceLocal: !useBridge)
        if ok {
          self.lock.withLock { self.createOpenEntries.removeAll() }
          self.postState(box) { s in
            s.setState(key: "createQueuedFiles", value: "[]")
            s.setState(key: "createOpenNotice", value: "")
            s.setState(key: "createModalOpen", value: "false")
          }
        }
      }
      return nil
    }

    reg.register("studio.submitCreateFromPrompt") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let prompt = (call.args["prompt"] ?? readStr(rawStore, "createPromptText", "")).trimmingCharacters(in: .whitespacesAndNewlines)
      Task { await self.submitCreateFromPrompt(box, userPrompt: prompt) }
      return nil
    }

    reg.register("studio.submitCreateFromMedia") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let prompt = (call.args["prompt"] ?? readStr(rawStore, "createMediaPrompt", "")).trimmingCharacters(in: .whitespacesAndNewlines)
      Task { await self.submitCreateFromMedia(box, userPrompt: prompt) }
      return nil
    }
  }
}
