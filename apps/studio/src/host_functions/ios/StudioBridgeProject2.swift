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
  func runBridgeEdit(
    _ box: StoreBox, prompt: String, selectionsJson: String, speedMode: String
  ) async {
    cancelActiveDirectMediaBuild(box, resetEditing: true)
    let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
    let selections = parseJsonArray(selectionsJson)
    let first = selections.first as? [String: Any]
    let hitPoint: Any
    if let first {
      hitPoint = [
        "x": jsonDouble(first["hitX"]),
        "y": jsonDouble(first["hitY"]),
        "z": jsonDouble(first["hitZ"]),
      ]
    } else {
      hitPoint = NSNull()
    }
    let bodyObj: [String: Any] = [
      "prompt": prompt,
      "selection": selections,
      "hitPoint": hitPoint,
      "camera": [
        "orbit": readStr(box.store, "lastCameraOrbit", ""),
        "navigation": readStr(box.store, "navigation", "orbit"),
        "bookmark": readStr(box.store, "activeBookmark", ""),
      ],
      "mode": speedMode == "fast" ? "patch" : speedMode,
    ]
    let bodyData: Data
    do {
      bodyData = try JSONSerialization.data(withJSONObject: bodyObj)
    } catch {
      let msg = error.localizedDescription
      postState(box) { s in s.setState(key: "editError", value: msg) }
      return
    }
    let (prevTask, prevPatchTask) = lock.withLock {
      () -> (Task<Void, Never>?, Task<Result<[String: String], Error>, Never>?) in
      let old = activeSseTask
      let oldPatch = activeBridgePatchTask
      activeSseTask = nil
      activeBridgePatchTask = nil
      return (old, oldPatch)
    }
    prevTask?.cancel()
    prevPatchTask?.cancel()

    await postStateAsync(box) { [self] s in
      s.setState(key: "isEditing", value: "true")
      s.setState(key: "editError", value: "")
      s.setState(
        key: "editSteps",
        value: stringifyJson([["id": "0", "message": "Starting edit...", "status": "running"]]))
      s.setState(key: "editLogs", value: "[]")
    }

    let task = Task { [self] in
      do {
        let (code, text) = try await httpRequest(
          method: "POST",
          urlStr: apiUrl(base, "/edit"),
          headers: ["Content-Type": "application/json"],
          body: bodyData)
        let data = parseJsonObject(text)
        guard (200..<300).contains(code), let data else {
          throw StudioError(jsonString(data?["error"], "HTTP \(code)"))
        }
        let streamPath = jsonString(data["streamUrl"])
        guard let streamUrl = URL(string: apiUrl(base, streamPath)) else {
          throw StudioError("Invalid streamUrl")
        }
        var req = URLRequest(url: streamUrl)
        req.httpMethod = "GET"
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        req.cachePolicy = .reloadIgnoringLocalCacheData
        let (bytes, response) = try await sseSession.bytes(for: req)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
          throw StudioError("SSE HTTP \(http.statusCode)")
        }
        var lastSeq = 0
        for try await line in bytes.lines {
          if Task.isCancelled { break }
          guard line.hasPrefix("data:") else { continue }
          let payload = String(line.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
          guard let ev = parseJsonObject(payload) else { continue }
          let seq = jsonInt(ev["seq"], 0)
          if seq > 0 {
            if seq <= lastSeq { continue }
            lastSeq = seq
          }
          await handleSseEvent(box, ev: ev, base: base)
          let t = jsonString(ev["type"])
          if t == "ready" || t == "error" { break }
        }
      } catch is CancellationError {
        // Superseded by a newer edit.
      } catch {
        let msg = error.localizedDescription
        postState(box) { [self] s in
          s.setState(key: "isEditing", value: "false")
          s.setState(key: "editError", value: msg)
          s.setState(
            key: "editSteps",
            value: stringifyJson([["id": "err", "message": "Failed", "status": "error"]]))
        }
      }
      lock.withLock {
        if activeSseTask?.isCancelled == false && !Task.isCancelled {
          activeSseTask = nil
        }
      }
    }
    lock.withLock { activeSseTask = task }
    await task.value
  }

  func handleSseEvent(_ box: StoreBox, ev: [String: Any], base: String) async {
    switch jsonString(ev["type"]) {
    case "status":
      setEditStep(box, jsonString(ev["message"], "Working..."), status: "running")
    case "log":
      let line = jsonString(ev["line"])
      postState(box) { [self] s in
        var logs = parseStringArray(readStr(s, "editLogs", "[]"))
        logs.append(line)
        if logs.count > 10 { logs.removeFirst(logs.count - 10) }
        s.setState(key: "editLogs", value: stringifyJson(logs))
      }
    case "patch":
      guard let payload = ev["payload"] else { return }
      let str: String?
      if var dict = payload as? [String: Any] {
        if dict["autoAccept"] == nil { dict["autoAccept"] = true }
        str = stringifyJson(dict)
      } else if let s = payload as? String {
        if var dict = parseJsonObject(s) {
          if dict["autoAccept"] == nil { dict["autoAccept"] = true }
          str = stringifyJson(dict)
        } else {
          str = nil
        }
      } else {
        str = stringifyJson(payload)
      }
      let task = Task<Result<[String: String], Error>, Never> { [self] in
        guard let str else {
          return .failure(StudioError("Invalid patch payload from bridge"))
        }
        do {
          return .success(try await self.dispatchSceneEdit(box, payloadJson: str))
        } catch {
          return .failure(error)
        }
      }
      let prevPatch = lock.withLock { () -> Task<Result<[String: String], Error>, Never>? in
        let old = activeBridgePatchTask
        activeBridgePatchTask = task
        return old
      }
      prevPatch?.cancel()
    case "ready":
      let prevModelUrl = readStr(box.store, "modelUrl", "")
      let proj = ev["project"] as? [String: Any]
      let rawNextGlb = proj.map { jsonString($0["glbUrl"]) } ?? ""
      let nextGlbUrl = rawNextGlb.isEmpty ? "" : apiUrl(base, rawNextGlb)
      if let proj {
        applyProject(box, projectJson: stringifyJson(proj), base: base, preserveView: true)
      }
      let patchTask = lock.withLock { () -> Task<Result<[String: String], Error>, Never>? in
        let t = activeBridgePatchTask
        activeBridgePatchTask = nil
        return t
      }
      let expectsLivePatch =
        patchTask != nil &&
        (jsonBool(ev["fastPatch"]) || nextGlbUrl.isEmpty || nextGlbUrl == prevModelUrl)
      if expectsLivePatch, let patchTask {
        setEditStep(box, "Applying fast patch...", status: "running")
        let outcome = await patchTask.value
        let receipt = try? outcome.get()
        if let receipt, parseArgBool(receipt["applied"]) {
          let message = jsonString(ev["message"], "Applied fast patch")
          setEditStep(box, message, status: "done")
          postState(box) { s in
            s.setState(key: "isEditing", value: "false")
            s.setState(key: "editError", value: "")
            s.setState(key: "promptText", value: "")
          }
          showToast(box, message.isEmpty ? "Applied fast patch" : message)
        } else {
          let errFromReceipt = (receipt?["error"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
          let errFromTask: String
          if case .failure(let err) = outcome {
            errFromTask = err.localizedDescription
          } else {
            errFromTask = ""
          }
          let errMsg =
            !errFromReceipt.isEmpty
            ? errFromReceipt
            : (!errFromTask.isEmpty ? errFromTask : "Fast patch was rejected by viewer")
          setEditStep(box, "Patch failed", status: "error")
          postState(box) { s in
            s.setState(key: "isEditing", value: "false")
            s.setState(key: "editError", value: "Patch error: \(errMsg)")
          }
          showToast(box, "Patch error: \(errMsg)")
        }
      } else {
        let message = jsonString(ev["message"], "Updated")
        setEditStep(box, message, status: "done")
        postState(box) { s in
          s.setState(key: "isEditing", value: "false")
          s.setState(key: "editError", value: "")
          s.setState(key: "promptText", value: "")
        }
        showToast(box, message.isEmpty ? "Scene updated" : message)
      }
    case "error":
      let prevPatch = lock.withLock { () -> Task<Result<[String: String], Error>, Never>? in
        let old = activeBridgePatchTask
        activeBridgePatchTask = nil
        return old
      }
      prevPatch?.cancel()
      let message = jsonString(ev["message"], "Edit failed")
      setEditStep(box, "Failed", status: "error")
      postState(box) { s in
        s.setState(key: "isEditing", value: "false")
        s.setState(key: "editError", value: message)
      }
    default:
      break
    }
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
}
