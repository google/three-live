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
  func callDirectGeminiPhotoreal(
    _ store: StateStore,
    uploadB64: String,
    fullPrompt: String
  ) async throws -> Data {
    let creds = resolvePhotoDirectCredentials(store, provider: "gemini")
    let key = creds.apiKey
    guard !key.isEmpty else { throw StudioError("Gemini API key required") }
    let url = resolveGeminiImageEndpoint(
      store,
      modelOverride: creds.imageModel,
      allowDirectEndpoint: creds.allowDirectEndpoint
    )
    guard isAllowedDirectEndpoint(url) else { throw StudioError("Endpoint must be https:// or http://localhost") }
    let payload: [String: Any] = [
      "contents": [
        [
          "parts": [
            ["text": fullPrompt],
            ["inlineData": ["mimeType": "image/png", "data": uploadB64]],
          ]
        ]
      ],
      "generationConfig": [
        "responseModalities": ["IMAGE", "TEXT"]
      ],
    ]
    let body = try JSONSerialization.data(withJSONObject: payload)
    let (code, text) = try await httpRequest(
      method: "POST",
      urlStr: url,
      headers: ["Content-Type": "application/json", "x-goog-api-key": key],
      body: body
    )
    let json = parseJsonObject(text)
    guard (200..<300).contains(code) else {
      let errMsg = jsonString((json?["error"] as? [String: Any])?["message"], String(text.prefix(240)))
      throw StudioError("Gemini HTTP \(code): \(errMsg)")
    }
    if let candidates = json?["candidates"] as? [[String: Any]] {
      for cand in candidates {
        if let content = cand["content"] as? [String: Any],
          let parts = content["parts"] as? [[String: Any]]
        {
          for part in parts {
            let inline = (part["inlineData"] as? [String: Any]) ?? (part["inline_data"] as? [String: Any])
            if let b64 = inline?["data"] as? String, let decoded = Data(base64Encoded: b64) {
              return decoded
            }
          }
        }
      }
    }
    throw StudioError("Gemini returned no image data")
  }

  func callDirectOpenAiPhotoreal(
    _ store: StateStore,
    uploadB64: String,
    fullPrompt: String
  ) async throws -> Data {
    let creds = resolvePhotoDirectCredentials(store, provider: "openai")
    let key = creds.apiKey
    guard !key.isEmpty else { throw StudioError("OpenAI API key required") }
    let url = resolveOpenAiImageEditEndpoint(store, allowDirectEndpoint: creds.allowDirectEndpoint)
    guard isAllowedDirectEndpoint(url) else { throw StudioError("Endpoint must be https:// or http://localhost") }
    let model = creds.imageModel
    guard let imageBytes = Data(base64Encoded: uploadB64) else {
      throw StudioError("Invalid base64 capture")
    }
    let boundary = "----ThreeLivePhoto\(Int(Date().timeIntervalSince1970 * 1000))"
    var body = Data()
    func appendField(_ name: String, _ value: String) {
      body.append(Data("--\(boundary)\r\n".utf8))
      body.append(Data("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n".utf8))
      body.append(Data("\(value)\r\n".utf8))
    }
    appendField("model", model)
    appendField("prompt", fullPrompt)
    body.append(Data("--\(boundary)\r\n".utf8))
    body.append(Data("Content-Disposition: form-data; name=\"image\"; filename=\"scene.png\"\r\n".utf8))
    body.append(Data("Content-Type: image/png\r\n\r\n".utf8))
    body.append(imageBytes)
    body.append(Data("\r\n--\(boundary)--\r\n".utf8))
    let (code, text) = try await httpRequest(
      method: "POST",
      urlStr: url,
      headers: [
        "Authorization": "Bearer \(key)",
        "Content-Type": "multipart/form-data; boundary=\(boundary)",
      ],
      body: body
    )
    let json = parseJsonObject(text)
    guard (200..<300).contains(code) else {
      let errMsg = jsonString((json?["error"] as? [String: Any])?["message"], String(text.prefix(240)))
      throw StudioError("OpenAI HTTP \(code): \(errMsg)")
    }
    if let dataArr = json?["data"] as? [[String: Any]], let first = dataArr.first {
      if let b64 = first["b64_json"] as? String, let decoded = Data(base64Encoded: b64) {
        return decoded
      }
      if let imgUrlStr = first["url"] as? String, let imgUrl = URL(string: imgUrlStr) {
        let (imgData, resp) = try await httpSession.data(from: imgUrl)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
          throw StudioError("Failed to fetch output image: HTTP \(status)")
        }
        return imgData
      }
    }
    throw StudioError("OpenAI returned no image data")
  }
}
