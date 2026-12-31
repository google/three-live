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

extension StudioHostRuntime {
  func registerPhotoHandlers(_ reg: HostFunctionRegistry) {
    reg.registerAsync("studio.host.photo") { [self] call in
      guard let rawStore = call.stateStore else { return HostFunctionReply(resultJson: "{\"ok\":false}") }
      let box = StoreBox(rawStore)
      let rawArgsJson = call.rawArgsJson
      let fallbackArgs = call.args
      let op = { jsonString(parseCallArgsRaw(rawArgsJson, fallbackArgs)["op"]) }()
      switch op {
      case "viewport":
        let (vw, vh) = await withCheckedContinuation { (cont: CheckedContinuation<(Double, Double), Never>) in
          postState(box) { [self] _ in
            cont.resume(returning: currentViewportPointsOnMain())
          }
        }
        return HostFunctionReply(
          resultJson: stringifyJson(["width": vw, "height": vh, "canNativeShare": true])
        )
      case "syncStage":
        let (pw, ph) = { () -> (Int?, Int?) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          let w = args["photoWidth"] != nil && !(args["photoWidth"] is NSNull) ? jsonInt(args["photoWidth"], 0) : nil
          let h = args["photoHeight"] != nil && !(args["photoHeight"] is NSNull) ? jsonInt(args["photoHeight"], 0) : nil
          return (w, h)
        }()
        await postStateAsync(box) { [self] s in
          syncPhotoStageLayoutOnMain(
            s,
            photoWidth: pw ?? readInt(s, "photoWidth", 0),
            photoHeight: ph ?? readInt(s, "photoHeight", 0)
          )
        }
        return HostFunctionReply(resultJson: "{\"ok\":true}")
      case "copyImage":
        return HostFunctionReply(resultJson: "{\"copied\":false}")
      case "silentCapture":
        // TEMPORARY(S5a->S5b): Resolve host silent-capture waiters for S5b DirectLlm / bridge capture requests.
        let (rev, err, fp, rawFov, wpRaw) = { () -> (Int, String, String, Double, String) in
          let args = parseCallArgsRaw(rawArgsJson, fallbackArgs)
          let r = jsonInt(args["revision"], -1)
          let e = jsonString(args["error"]).trimmingCharacters(in: .whitespacesAndNewlines)
          let f = jsonString(args["filePath"]).trimmingCharacters(in: .whitespacesAndNewlines)
          let fov = (args["fovDeg"] as? NSNumber)?.doubleValue ?? 30.0
          let wp = jsonString(args["walkPoseJson"]).trimmingCharacters(in: .whitespacesAndNewlines)
          return (r, e, f, fov, wp)
        }()
        let silentEntry = lock.withLock { pendingSilentCaptures.removeValue(forKey: rev) }
        guard let (cont, silentAspect) = silentEntry else {
          return HostFunctionReply(resultJson: "{\"consumed\":false}")
        }
        if !wpRaw.isEmpty, let wp = parseJsonObject(wpRaw), let ep = wp["eyePosition"] as? [Any], ep.count >= 3 {
          lock.withLock { lastWalkPoseJson = wpRaw }
        }
        Task { [self] in
          do {
            if !err.isEmpty { throw StudioError(err) }
            guard !fp.isEmpty else { throw StudioError("Empty capture path") }
            let rawData = try Data(contentsOf: URL(fileURLWithPath: fp))
            let effectiveData =
              (silentAspect.flatMap { $0 > 0 ? cropPngToAspect(rawData, targetAspect: $0) : nil }) ?? rawData
            let (w, h, scaledPng, _) = try processCapturedImage(effectiveData, previewMaxEdge: 768, uploadMaxEdge: 768)
            var payload: [String: Any] = [
              "imageBase64": scaledPng.base64EncodedString(),
              "mimeType": "image/png",
              "width": w,
              "height": h,
              "fovDeg": rawFov,
            ]
            if !wpRaw.isEmpty, let wp = parseJsonObject(wpRaw), let ep = wp["eyePosition"] as? [Any], ep.count >= 3 {
              payload["walkPose"] = wp
            }
            cont.resume(returning: stringifyJson(payload))
          } catch {
            cont.resume(throwing: error)
          }
        }
        return HostFunctionReply(resultJson: "{\"consumed\":true}")
      default:
        return HostFunctionReply(resultJson: "{\"ok\":false}")
      }
    }
  }
}
