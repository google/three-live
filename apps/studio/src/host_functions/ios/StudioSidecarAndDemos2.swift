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
  func openSceneFromUrl(_ box: StoreBox, raw: String) async {
    let gen = lock.withLock { () -> Int in
      urlLoadGen += 1
      return urlLoadGen
    }
    do {
      if let hashIdx = raw.firstIndex(of: "#") {
        let frag = String(raw[raw.index(after: hashIdx)...])
        for part in frag.split(separator: "&") {
          let kv = part.split(separator: "=", maxSplits: 1)
          guard kv.count == 2 else { continue }
          let k = String(kv[0])
          let v = String(kv[1]).removingPercentEncoding ?? String(kv[1])
          if k == "s" && !v.isEmpty {
            guard v.count <= maxLinkPayloadChars else {
              throw StudioError("Shared scene link is too large")
            }
            let decoded: Data?
            if v.hasPrefix("z:"), let rawBytes = decodeBase64Url(String(v.dropFirst(2))) {
              decoded = inflateRaw(rawBytes, maxBytes: maxLinkScriptBytes)
            } else if v.hasPrefix("b:") {
              decoded = decodeBase64Url(String(v.dropFirst(2)))
            } else {
              throw StudioError("Unsupported scene link encoding")
            }
            guard let data = decoded, data.count <= maxLinkScriptBytes else {
              throw StudioError("Could not decode shared scene link")
            }
            let code = String(decoding: data, as: UTF8.self)
            let prevSnap = captureSceneSnapshot(box.store)
            lock.withLock { localOverrideSession = true }
            beginPendingCompile(box, kind: "url", prev: prevSnap, name: "shared.js", pushHistory: false)
            openLocalScriptFile(box, name: "shared.js", text: code, summary: "Shared link", silentLoading: true)
            return
          }
          if k == "p" && !v.isEmpty {
            let ok = await loadDemoById(box, id: v)
            postState(box) { s in
              s.setState(key: "createUrlBusy", value: "false")
              if ok {
                s.setState(key: "createModalOpen", value: "false")
              } else {
                s.setState(key: "createError", value: "Unknown demo \"\(v)\"")
              }
            }
            return
          }
        }
      }
      let queryItems = URLComponents(string: raw)?.queryItems
      let queryDemo = queryItems?.first(where: { $0.name == "demo" })?.value?
        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let queryModel = queryItems?.first(where: { $0.name == "model" })?.value?
        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let explicitConfig = queryItems?.first(where: { $0.name == "config" })?.value?
        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if queryModel.isEmpty && !queryDemo.isEmpty {
        let ok = await loadDemoById(box, id: queryDemo)
        postState(box) { s in
          s.setState(key: "createUrlBusy", value: "false")
          if ok {
            s.setState(key: "createModalOpen", value: "false")
          } else {
            s.setState(key: "createError", value: "Unknown demo \"\(queryDemo)\"")
          }
        }
        return
      }
      let targetRaw = queryModel.isEmpty ? raw : queryModel
      guard let url = URL(string: targetRaw), let scheme = url.scheme?.lowercased() else {
        throw StudioError("Invalid URL")
      }
      guard scheme == "https" || (scheme == "http" && isLoopbackUrl(targetRaw)) else {
        throw StudioError("URL must use https:// or http://localhost")
      }
      let path = url.path
      let lower = path.lowercased()
      let name = (path as NSString).lastPathComponent.isEmpty ? "model.glb" : (path as NSString).lastPathComponent
      if lower.hasSuffix(".gltf") {
        throw StudioError("Direct .gltf URLs aren't supported on iOS yet — use .glb or connect a local Bridge.")
      } else if lower.hasSuffix(".glb") {
        let sidecar = await fetchModelSidecarConfig(targetRaw, explicitConfigUrl: explicitConfig)
        guard gen == lock.withLock({ urlLoadGen }) else { return }
        let glbDefaults = await readGlbThreeLiveFromUrl(targetRaw)
        guard gen == lock.withLock({ urlLoadGen }) else { return }
        let mergedConfig = mergeSidecarOverGlbDefaults(glbDefaults, sidecar)
        let prevSnap = captureSceneSnapshot(box.store)
        lock.withLock { localOverrideSession = true }
        beginPendingCompile(box, kind: "url", prev: prevSnap, name: name, pushHistory: false)
        openLocalModelFile(box, uriStr: targetRaw, name: name, sizeLabel: "", silentLoading: true, sidecar: mergedConfig, configUrl: explicitConfig)
      } else if lower.hasSuffix(".js") || lower.hasSuffix(".mjs") {
        let (code, body) = try await httpRequest(method: "GET", urlStr: targetRaw)
        guard (200..<300).contains(code) else { throw StudioError("HTTP \(code)") }
        let sidecar = await fetchModelSidecarConfig(targetRaw, explicitConfigUrl: explicitConfig)
        guard gen == lock.withLock({ urlLoadGen }) else { return }
        let prevSnap = captureSceneSnapshot(box.store)
        lock.withLock { localOverrideSession = true }
        beginPendingCompile(box, kind: "url", prev: prevSnap, name: name, pushHistory: false)
        openLocalScriptFile(box, name: name, text: body, summary: "URL scene", silentLoading: true, sidecar: sidecar)
      } else {
        throw StudioError("Unsupported URL (expected .glb, .gltf, or .js)")
      }
    } catch {
      _ = clearPendingCompile()
      postState(box) { s in
        s.setState(key: "createUrlBusy", value: "false")
        s.setState(key: "createError", value: error.localizedDescription)
      }
    }
  }
}
