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

#if canImport(UIKit)
  import UIKit
#elseif canImport(AppKit)
  import AppKit
#endif

private let maxJsonBlobBytes = 32 * 1024 * 1024
private let maxErrorBlobBytes = 4 * 1024 * 1024
private let maxDecodedImageBytes = 24 * 1024 * 1024
private let maxResizeEdge = 8192
private let safeImageMimes: Set<String> = [
  "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif",
]
private let directRebindDefaults: [String: String] = [
  "studio.direct.gemini": "generativelanguage.googleapis.com",
  "studio.direct.openai": "api.openai.com",
  "studio.direct.anthropic": "api.anthropic.com",
]
private let trustedBlobOwner = BlobOwner(isTrusted: true, isMcpGuest: false, sessionOrigin: nil)

private func isValidSecretKey(_ key: String) -> Bool {
  guard !key.isEmpty, key.utf8.count <= 64 else { return false }
  for b in key.utf8 {
    let ok =
      (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b == 46 || b == 95
      || b == 45
    if !ok { return false }
  }
  return true
}

private func isPrintableAsciiSecret(_ value: String) -> Bool {
  guard !value.isEmpty, value.utf8.count <= 16_384 else { return false }
  for b in value.utf8 {
    if b < 0x20 || b > 0x7e { return false }
  }
  return true
}

private func normalizeAllowedHost(_ raw: String) -> String? {
  let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  guard !s.isEmpty, s.utf8.count <= 253 else { return nil }
  if s == "[::1]" || s == "::1" { return "::1" }
  if s.hasPrefix("[") || s.hasSuffix("]") || s.contains(":") { return nil }
  if s.hasPrefix(".") || s.hasSuffix(".") || s.contains("..") { return nil }
  for b in s.utf8 {
    let ok = (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b == 46 || b == 45
    if !ok { return nil }
  }
  return s
}

private func sanitizeHostList(_ raw: Any?) -> [String] {
  guard let arr = raw as? [Any] else { return [] }
  var out: [String] = []
  var seen: Set<String> = []
  for item in arr {
    if out.count >= 32 { break }
    guard let s = item as? String, let h = normalizeAllowedHost(s) else { continue }
    if seen.contains(h) { continue }
    seen.insert(h)
    out.append(h)
  }
  return out
}

private func deriveRebindAllowedHost(_ secretKey: String, _ rawEndpoint: String) -> String? {
  guard let defaultHost = directRebindDefaults[secretKey] else { return nil }
  let ep = rawEndpoint.trimmingCharacters(in: .whitespacesAndNewlines)
  if ep.isEmpty { return defaultHost }
  guard ep.utf8.count <= 4096 else { return nil }
  for b in ep.utf8 {
    if b <= 0x20 || b == 0x7f || b == 92 { return nil }
  }
  let lower = ep.lowercased()
  let scheme: String
  let rest: String
  if lower.hasPrefix("https://") {
    scheme = "https:"
    rest = String(ep.dropFirst(8))
  } else if lower.hasPrefix("http://") {
    scheme = "http:"
    rest = String(ep.dropFirst(7))
  } else {
    return nil
  }
  let authority: String
  if let cut = rest.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) {
    authority = String(rest[..<cut])
  } else {
    authority = rest
  }
  guard !authority.isEmpty, !authority.contains("@") else { return nil }
  let hostPart: String
  let portPart: String
  if authority.hasPrefix("[") {
    guard let end = authority.firstIndex(of: "]"),
      authority.distance(from: authority.startIndex, to: end) > 1
    else { return nil }
    let afterEnd = authority.index(after: end)
    hostPart = String(authority[..<afterEnd])
    let tail = authority[afterEnd...]
    if tail.isEmpty {
      portPart = ""
    } else if tail.hasPrefix(":") {
      portPart = String(tail.dropFirst())
    } else {
      return nil
    }
  } else if let firstColon = authority.firstIndex(of: ":") {
    let afterColon = authority.index(after: firstColon)
    if authority[afterColon...].contains(":") { return nil }
    hostPart = String(authority[..<firstColon])
    portPart = String(authority[afterColon...])
  } else {
    hostPart = authority
    portPart = ""
  }
  if !portPart.isEmpty {
    guard portPart.utf8.count <= 5, portPart.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }),
      let p = Int(portPart), p >= 1, p <= 65535
    else { return nil }
  }
  guard let host = normalizeAllowedHost(hostPart) else { return nil }
  if scheme == "http:", host != "127.0.0.1", host != "localhost", host != "::1" { return nil }
  return host
}

private func parseOptionalMaxEdge(_ raw: Any?) -> (valid: Bool, value: Int) {
  guard let raw, !(raw is NSNull) else { return (true, 0) }
  if let s = raw as? String {
    if s.isEmpty { return (true, 0) }
    guard let v = Double(s.trimmingCharacters(in: .whitespacesAndNewlines)),
      v.isFinite, v > 0, v <= Double(maxResizeEdge)
    else { return (false, 0) }
    return (true, Int(v.rounded()))
  }
  guard let n = raw as? NSNumber else { return (false, 0) }
  if type(of: n) == type(of: NSNumber(value: true)) { return (false, 0) }
  let v = n.doubleValue
  guard v.isFinite, v > 0, v <= Double(maxResizeEdge) else { return (false, 0) }
  return (true, Int(v.rounded()))
}

private func sanitizeSimpleMime(_ raw: String, fallback: String) -> String {
  let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  let base = trimmed.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false).first
    .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines).lowercased() } ?? ""
  let parts = base.split(separator: "/", omittingEmptySubsequences: false)
  guard parts.count == 2, !parts[0].isEmpty, !parts[1].isEmpty else { return fallback }
  let validPart: (Substring) -> Bool = { sub in
    guard let first = sub.utf8.first,
      (first >= 97 && first <= 122) || (first >= 48 && first <= 57)
    else { return false }
    for b in sub.utf8 {
      let ok =
        (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b == 46 || b == 43 || b == 45
      if !ok { return false }
    }
    return true
  }
  return (validPart(parts[0]) && validPart(parts[1])) ? base : fallback
}

private func extractByDotPath(_ root: Any?, _ path: String) -> Any? {
  var cur: Any? = root
  for partSub in path.split(separator: ".") {
    let part = String(partSub)
    if let dict = cur as? [String: Any] {
      let val = dict[part]
      if val is NSNull { return nil }
      cur = val
    } else if let arr = cur as? [Any], let idx = Int(part), idx >= 0, idx < arr.count {
      let val = arr[idx]
      if val is NSNull { return nil }
      cur = val
    } else {
      return nil
    }
    if cur == nil { return nil }
  }
  return cur
}

private func extractJsonErrorMessage(_ dict: [String: Any]) -> String {
  if let errObj = dict["error"] as? [String: Any], let msg = errObj["message"] as? String {
    return msg
  }
  if let msg = dict["error"] as? String { return msg }
  return ""
}

private func estimateBase64Bytes(_ clean: String) -> Int {
  let len = clean.utf8.count
  if len == 0 { return 0 }
  let pad = clean.hasSuffix("==") ? 2 : (clean.hasSuffix("=") ? 1 : 0)
  return (len * 3) / 4 - pad
}

private func encodeResizedImageData(
  _ data: Data,
  maxEdge: Int,
  targetMime: String,
  quality: Double
) -> (data: Data, width: Int, height: Int, mime: String)? {
  #if canImport(UIKit)
    guard let image = UIImage(data: data) else { return nil }
    let srcW = Double(image.size.width * image.scale)
    let srcH = Double(image.size.height * image.scale)
    guard srcW > 0, srcH > 0 else { return nil }
    let largest = max(srcW, srcH)
    let factor = (maxEdge > 0 && largest > Double(maxEdge)) ? (Double(maxEdge) / largest) : 1.0
    let outW = max(1, Int((srcW * factor).rounded()))
    let outH = max(1, Int((srcH * factor).rounded()))
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = targetMime == "image/jpeg"
    let dstSize = CGSize(width: outW, height: outH)
    let renderer = UIGraphicsImageRenderer(size: dstSize, format: format)
    if targetMime == "image/jpeg" {
      let jpeg = renderer.jpegData(withCompressionQuality: CGFloat(max(0.1, min(1.0, quality)))) { _ in
        image.draw(in: CGRect(origin: .zero, size: dstSize))
      }
      return (jpeg, outW, outH, "image/jpeg")
    }
    let png = renderer.pngData { _ in
      image.draw(in: CGRect(origin: .zero, size: dstSize))
    }
    return (png, outW, outH, "image/png")
  #elseif canImport(AppKit)
    guard let image = NSImage(data: data),
      let tiff = image.tiffRepresentation,
      let rep = NSBitmapImageRep(data: tiff)
    else { return nil }
    let srcW = rep.pixelsWide
    let srcH = rep.pixelsHigh
    guard srcW > 0, srcH > 0 else { return nil }
    let largest = max(srcW, srcH)
    let factor = (maxEdge > 0 && largest > maxEdge) ? (Double(maxEdge) / Double(largest)) : 1.0
    let outW = max(1, Int((Double(srcW) * factor).rounded()))
    let outH = max(1, Int((Double(srcH) * factor).rounded()))
    guard let dstRep = NSBitmapImageRep(
      bitmapDataPlanes: nil,
      pixelsWide: outW,
      pixelsHigh: outH,
      bitsPerSample: 8,
      samplesPerPixel: 4,
      hasAlpha: true,
      isPlanar: false,
      colorSpaceName: .deviceRGB,
      bytesPerRow: 0,
      bitsPerPixel: 0
    ), let ctx = NSGraphicsContext(bitmapImageRep: dstRep) else { return nil }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = ctx
    image.draw(in: NSRect(x: 0, y: 0, width: outW, height: outH), from: .zero, operation: .copy, fraction: 1.0)
    NSGraphicsContext.restoreGraphicsState()
    if targetMime == "image/jpeg",
      let jpeg = dstRep.representation(using: .jpeg, properties: [.compressionFactor: NSNumber(value: max(0.1, min(1.0, quality)))])
    {
      return (jpeg, outW, outH, "image/jpeg")
    }
    guard let png = dstRep.representation(using: .png, properties: [:]) else { return nil }
    return (png, outW, outH, "image/png")
  #else
    return (data, 1, 1, "image/png")
  #endif
}

extension StudioHostRuntime {
  func studioSecureNamespace() -> String {
    let bid = Bundle.main.bundleIdentifier ?? "com.google.aetherux"
    return "\(bid.utf8.count):\(bid):h:"
  }

  func readHostDirectApiKey(_ store: StateStore) -> String {
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let backend = SecureStorageRegistry.shared.backend
    let entry = try? backend.get(namespace: studioSecureNamespace(), key: "studio.direct.\(provider)")
    return entry?.value.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }

  private func extractJsonBase64Payload(
    data: Data,
    path: String,
    mimeField: String,
    fallbackMime: String
  ) -> (bytes: Data?, mime: String, url: String, error: String) {
    guard let obj = (try? JSONSerialization.jsonObject(with: data, options: [])) as? [String: Any] else {
      return (nil, fallbackMime, "", "Invalid JSON response")
    }
    var b64 = ""
    var mime = fallbackMime
    if path == "geminiInlineData" {
      let cands = (obj["candidates"] as? [Any]) ?? []
      outer: for cand in cands {
        guard let cDict = cand as? [String: Any],
          let content = cDict["content"] as? [String: Any],
          let parts = content["parts"] as? [Any]
        else { continue }
        for part in parts {
          guard let pDict = part as? [String: Any] else { continue }
          let inline = (pDict["inlineData"] as? [String: Any]) ?? (pDict["inline_data"] as? [String: Any])
          if let inline, let d = inline["data"] as? String, !d.isEmpty {
            b64 = d
            if let m = (inline["mimeType"] as? String) ?? (inline["mime_type"] as? String), !m.isEmpty {
              mime = sanitizeSimpleMime(m, fallback: fallbackMime)
            }
            break outer
          }
        }
      }
    } else if path == "openaiImage" {
      if let items = obj["data"] as? [Any], let first = items.first as? [String: Any] {
        if let b = first["b64_json"] as? String, !b.isEmpty {
          b64 = b
        } else if let u = first["url"] as? String, !u.isEmpty {
          return (nil, fallbackMime, u, "")
        }
      }
    } else if !path.isEmpty {
      if let val = extractByDotPath(obj, path) as? String, !val.isEmpty {
        b64 = val
      }
      if !mimeField.isEmpty, let mv = extractByDotPath(obj, mimeField) as? String, !mv.isEmpty {
        mime = sanitizeSimpleMime(mv, fallback: fallbackMime)
      }
    }
    if b64.isEmpty {
      let err = extractJsonErrorMessage(obj)
      return (nil, fallbackMime, "", err.isEmpty ? "Response contained no image data" : err)
    }
    guard safeImageMimes.contains(mime) else {
      return (nil, fallbackMime, "", "Unsupported image MIME type: \(mime)")
    }
    let clean: String
    if b64.hasPrefix("data:"), let comma = b64.firstIndex(of: ",") {
      clean = String(b64[b64.index(after: comma)...]).trimmingCharacters(in: .whitespacesAndNewlines)
    } else {
      clean = b64.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if estimateBase64Bytes(clean) > maxDecodedImageBytes {
      return (nil, fallbackMime, "", "Decoded image exceeds 24 MB limit")
    }
    guard let decoded = Data(base64Encoded: clean, options: [.ignoreUnknownCharacters]) else {
      return (nil, fallbackMime, "", "Invalid base64 image payload")
    }
    if decoded.count > maxDecodedImageBytes {
      return (nil, fallbackMime, "", "Decoded image exceeds 24 MB limit")
    }
    return (decoded, mime, "", "")
  }

  func registerMediaPrimitives(_ reg: HostFunctionRegistry) {
    reg.registerAsync("studio.host.keys.migrateLegacy") { [self] call in
      let (op, rebindKey, rebindEndpoint, directKey, directHosts, photoKey, photoHosts) = {
        () -> (String, String, String, String, [String], String, [String]) in
        let args = parseCallArgs(call)
        return (
          jsonString(args["op"], "migrate"),
          jsonString(args["secretKey"]),
          jsonString(args["endpoint"]),
          jsonString(args["directSecretKey"]),
          sanitizeHostList(args["directAllowedHosts"]),
          jsonString(args["photoSecretKey"]),
          sanitizeHostList(args["photoAllowedHosts"])
        )
      }()
      let backend = SecureStorageRegistry.shared.backend
      let ns = studioSecureNamespace()
      if op == "rebind" {
        guard let host = deriveRebindAllowedHost(rebindKey, rebindEndpoint) else {
          return HostFunctionReply(resultJson: stringifyJson(["ok": false, "error": "Invalid secret key or endpoint"]))
        }
        guard let existing = try? backend.get(namespace: ns, key: rebindKey), !existing.value.isEmpty else {
          return HostFunctionReply(resultJson: stringifyJson(["ok": false, "error": "No stored key to rebind"]))
        }
        do {
          try backend.set(
            namespace: ns,
            key: rebindKey,
            entry: SecureStorageEntry(value: existing.value, allowedHosts: [host])
          )
          return HostFunctionReply(resultJson: "{\"ok\":true}")
        } catch {
          return HostFunctionReply(resultJson: stringifyJson(["ok": false, "error": "Failed to store rebound key"]))
        }
      }
      var migrated: [String] = []
      let migrateOne: (String, String, String, [String], () -> Void) -> Void = {
        label, legacyVal, slot, hosts, clearLegacy in
        guard isValidSecretKey(slot) else { return }
        let trimmed = legacyVal.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if let existing = try? backend.get(namespace: ns, key: slot), !existing.value.isEmpty {
          clearLegacy()
          return
        }
        guard !hosts.isEmpty, isPrintableAsciiSecret(trimmed) else { return }
        if (try? backend.set(
          namespace: ns,
          key: slot,
          entry: SecureStorageEntry(value: trimmed, allowedHosts: hosts)
        )) != nil {
          clearLegacy()
          migrated.append(label)
        }
      }
      migrateOne("directApiKey", readApiKey(), directKey, directHosts) { self.saveApiKey("") }
      migrateOne("photoApiKey", readPhotoApiKey(), photoKey, photoHosts) { self.savePhotoApiKey("") }
      return HostFunctionReply(resultJson: stringifyJson(["ok": true, "migrated": migrated]))
    }

    reg.registerAsync("studio.host.image.prepare") { [self] call in
      guard let rawStore = call.stateStore else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "No active StateStore"]))
      }
      let box = StoreBox(rawStore)
      let parsed = {
        () -> (String, String, Int, String, String, String, String, Double?, Double, Bool, Int) in
        let args = parseCallArgs(call)
        let aspect: Double? =
          (args["aspectRatio"] as? NSNumber).flatMap {
            let v = $0.doubleValue
            return v.isFinite && v > 0 ? v : nil
          }
        let quality = (args["quality"] as? NSNumber)?.doubleValue ?? 0.92
        let edge = parseOptionalMaxEdge(args["maxEdge"])
        return (
          jsonString(args["op"]),
          jsonString(args["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines),
          min(16_384, max(256, jsonInt(args["maxBytes"], 4096))),
          jsonString(args["path"]),
          jsonString(args["mimeField"]),
          jsonString(args["fallbackMime"], "image/png"),
          jsonString(args["name"]),
          aspect,
          quality,
          edge.valid,
          edge.value
        )
      }()
      let targetMimeRaw = { jsonString(parseCallArgs(call)["mimeType"], "image/png") }()
      let (op, blobId, maxErrBytes, path, mimeField, fallbackMimeRaw, rawName, aspect, quality, maxEdgeValid, maxEdge) = parsed
      guard !blobId.isEmpty else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "Missing blobId"]))
      }
      guard let stat = AetherBlobRegistry.shared.stat(store: box.store, blobId: blobId, owner: trustedBlobOwner) else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "Blob not found"]))
      }
      if op == "readErrorText" {
        if stat.byteLength > Int64(maxErrorBlobBytes) {
          return HostFunctionReply(resultJson: stringifyJson(["ok": false, "error": "Error response exceeds 4 MB limit", "text": ""]))
        }
        let data = AetherBlobRegistry.shared.read(store: box.store, blobId: blobId, owner: trustedBlobOwner) ?? Data()
        let prefix = data.prefix(maxErrBytes)
        let text = String(decoding: prefix, as: UTF8.self)
        return HostFunctionReply(resultJson: stringifyJson(["text": String(text.prefix(maxErrBytes))]))
      }
      if op == "extractJsonBase64" {
        if stat.byteLength > Int64(maxJsonBlobBytes) {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Response exceeds 32 MB limit"]))
        }
        guard let data = AetherBlobRegistry.shared.read(store: box.store, blobId: blobId, owner: trustedBlobOwner),
          data.count <= maxJsonBlobBytes
        else {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Response exceeds 32 MB limit"]))
        }
        let rawFallback = sanitizeSimpleMime(fallbackMimeRaw, fallback: "image/png")
        let fallbackMime = safeImageMimes.contains(rawFallback) ? rawFallback : "image/png"
        let res = extractJsonBase64Payload(data: data, path: path, mimeField: mimeField, fallbackMime: fallbackMime)
        if !res.url.isEmpty {
          return HostFunctionReply(resultJson: stringifyJson(["url": res.url]))
        }
        guard let decoded = res.bytes else {
          return HostFunctionReply(resultJson: stringifyJson(["error": res.error]))
        }
        let safeName = sanitizeSaveFilename(rawName.isEmpty ? "image.png" : rawName, fallback: "image.png")
        do {
          let handle = try AetherBlobRegistry.shared.register(
            store: box.store,
            data: decoded,
            mimeType: res.mime,
            name: safeName,
            owner: trustedBlobOwner
          )
          return HostFunctionReply(
            resultJson: stringifyJson([
              "blobId": handle.blobId,
              "mimeType": handle.mimeType,
              "byteLength": handle.byteLength,
            ])
          )
        } catch {
          return HostFunctionReply(resultJson: stringifyJson(["error": error.localizedDescription]))
        }
      }
      if op == "resize" {
        guard maxEdgeValid else {
          return HostFunctionReply(resultJson: stringifyJson(["ok": false, "error": "maxEdge must be between 1 and 8192"]))
        }
        if stat.byteLength > Int64(maxJsonBlobBytes) {
          return HostFunctionReply(resultJson: stringifyJson(["ok": false, "error": "Image exceeds 32 MB limit"]))
        }
        guard let rawData = AetherBlobRegistry.shared.read(store: box.store, blobId: blobId, owner: trustedBlobOwner),
          !rawData.isEmpty
        else {
          return HostFunctionReply(resultJson: stringifyJson(["ok": false, "error": "Blob not found"]))
        }
        if rawData.count > maxJsonBlobBytes {
          return HostFunctionReply(resultJson: stringifyJson(["ok": false, "error": "Image exceeds 32 MB limit"]))
        }
        let targetMime = sanitizeSimpleMime(targetMimeRaw, fallback: "image/png")
        let cropped = (aspect.flatMap { cropPngToAspect(rawData, targetAspect: $0) }) ?? rawData
        guard let encoded = encodeResizedImageData(cropped, maxEdge: maxEdge, targetMime: targetMime, quality: quality) else {
          return HostFunctionReply(resultJson: stringifyJson(["ok": false, "error": "Could not decode image"]))
        }
        let defName = encoded.mime == "image/jpeg" ? "photo.jpg" : "photo.png"
        let safeName = sanitizeSaveFilename(rawName.isEmpty ? defName : rawName, fallback: defName)
        do {
          let handle = try AetherBlobRegistry.shared.register(
            store: box.store,
            data: encoded.data,
            mimeType: encoded.mime,
            name: safeName,
            owner: trustedBlobOwner
          )
          return HostFunctionReply(
            resultJson: stringifyJson([
              "blobId": handle.blobId,
              "mimeType": handle.mimeType,
              "byteLength": handle.byteLength,
              "width": encoded.width,
              "height": encoded.height,
            ])
          )
        } catch {
          return HostFunctionReply(resultJson: stringifyJson(["error": error.localizedDescription]))
        }
      }
      return HostFunctionReply(resultJson: stringifyJson(["error": "Unsupported image.prepare op: \(op)"]))
    }

    reg.registerAsync("studio.host.files.save") { [self] call in
      guard let rawStore = call.stateStore else {
        return HostFunctionReply(resultJson: "{\"ok\":false}")
      }
      let box = StoreBox(rawStore)
      let (blobId, rawFilename, rawMime, text) = { () -> (String, String, String, String) in
        let args = parseCallArgs(call)
        return (
          jsonString(args["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines),
          jsonString(args["filename"]),
          jsonString(args["mimeType"]),
          jsonString(args["text"])
        )
      }()
      if !blobId.isEmpty {
        let safeName = sanitizeSaveFilename(rawFilename.isEmpty ? "download.bin" : rawFilename, fallback: "download.bin")
        let mime = sanitizeSimpleMime(rawMime, fallback: "application/octet-stream")
        guard let data = AetherBlobRegistry.shared.read(store: box.store, blobId: blobId, owner: trustedBlobOwner) else {
          return HostFunctionReply(resultJson: stringifyJson(["ok": false, "error": "File blob not found"]))
        }
        if mime.hasPrefix("image/") {
          await savePhotoToLibraryOrFiles(box, filename: safeName, pngBytes: data)
        } else {
          Task { @MainActor in
            self.presentFileShareSheet(box, filename: safeName, data: data, isText: false)
          }
        }
        return HostFunctionReply(resultJson: stringifyJson(["ok": true, "filename": safeName]))
      }
      let safeName = sanitizeSaveFilename(rawFilename.isEmpty ? "scene.js" : rawFilename, fallback: "scene.js")
      let data = Data(text.utf8)
      Task { @MainActor in
        self.presentFileShareSheet(box, filename: safeName, data: data, isText: true)
      }
      return HostFunctionReply(resultJson: stringifyJson(["ok": true, "filename": safeName]))
    }
  }
}
