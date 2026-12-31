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

#if canImport(CoreGraphics)
  import CoreGraphics
#endif

#if canImport(PDFKit)
  import PDFKit
#endif

private let maxTextBlobBytes = 32 * 1024 * 1024
private let maxPdfBlobBytes = 32 * 1024 * 1024
private let maxChunkBytes = 240 * 1024
private let maxPdfPages = 20
private let maxPdfEdge = 4096
private let geminiStopReasons: Set<String> = [
  "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII",
]

private func isSafeAssetLeaf(_ leaf: String) -> Bool {
  guard !leaf.isEmpty, leaf.utf8.count <= 128, leaf != ".", !leaf.contains("..") else { return false }
  for b in leaf.utf8 {
    let ok =
      (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57)
      || b == 46 || b == 95 || b == 45
    if !ok { return false }
  }
  return true
}

private func parseBoundedInt(_ raw: Any?, defaultVal: Int, minVal: Int, maxVal: Int) -> Int? {
  guard let raw, !(raw is NSNull) else { return defaultVal }
  if let s = raw as? String {
    if s.isEmpty { return defaultVal }
    guard let v = Double(s.trimmingCharacters(in: .whitespacesAndNewlines)),
      v.isFinite, v >= Double(minVal), v <= Double(maxVal)
    else { return nil }
    return Int(v.rounded())
  }
  guard let n = raw as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
  let v = n.doubleValue
  guard v.isFinite, v >= Double(minVal), v <= Double(maxVal) else { return nil }
  return Int(v.rounded())
}

private func stripFrontmatter(_ raw: String) -> String {
  guard let re = try? NSRegularExpression(pattern: "^---\\r?\\n[\\s\\S]*?\\r?\\n---\\r?\\n*") else {
    return raw.trimmingCharacters(in: .whitespacesAndNewlines)
  }
  let ns = raw as NSString
  return re.stringByReplacingMatches(in: raw, range: NSRange(location: 0, length: ns.length), withTemplate: "")
    .trimmingCharacters(in: .whitespacesAndNewlines)
}

private func extractJsFence(_ raw: String) -> String {
  let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  let ns = s as NSString
  let full = NSRange(location: 0, length: ns.length)
  if let re = try? NSRegularExpression(pattern: "```(?:js|javascript|mjs)?\\s*([\\s\\S]*?)```", options: [.caseInsensitive]),
    let m = re.firstMatch(in: s, options: [], range: full),
    m.numberOfRanges > 1, m.range(at: 1).location != NSNotFound
  {
    return ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespacesAndNewlines)
  }
  if let open = try? NSRegularExpression(pattern: "^```(?:js|javascript|mjs)?\\s*\\r?\\n([\\s\\S]*)$", options: [.caseInsensitive]),
    let m = open.firstMatch(in: s, options: [], range: full),
    m.numberOfRanges > 1, m.range(at: 1).location != NSNotFound
  {
    return ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespacesAndNewlines)
  }
  return s
}

private func extractLlmTextFromJson(provider: String, rawText: String) -> (text: String?, error: String?) {
  guard let data = rawText.data(using: .utf8),
    let obj = (try? JSONSerialization.jsonObject(with: data, options: [])) as? [String: Any]
  else {
    return (nil, "Invalid JSON response from model")
  }
  let p = provider.lowercased()
  if p == "gemini" {
    if let pf = obj["promptFeedback"] as? [String: Any],
      let br = pf["blockReason"] as? String, !br.isEmpty, br != "BLOCK_REASON_UNSPECIFIED"
    {
      return (nil, "Gemini blocked the request (\(br)).")
    }
    let cands = (obj["candidates"] as? [Any]) ?? []
    let first = cands.first as? [String: Any]
    let finish = (first?["finishReason"] as? String) ?? ""
    if geminiStopReasons.contains(finish) {
      return (nil, "Gemini stopped generating (\(finish)).")
    }
    let parts = ((first?["content"] as? [String: Any])?["parts"] as? [Any]) ?? []
    var out = ""
    for item in parts {
      guard let pd = item as? [String: Any] else { continue }
      let isThought = (pd["thought"] as? Bool) ?? false
      if !isThought, let t = pd["text"] as? String { out.append(t) }
    }
    if out.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && finish == "MAX_TOKENS" {
      return (nil, "Gemini hit the output token limit before producing code.")
    }
    return (out, nil)
  }
  if p == "anthropic" {
    let blocks = (obj["content"] as? [Any]) ?? []
    var out = ""
    for item in blocks {
      guard let b = item as? [String: Any] else { continue }
      if (b["type"] as? String) == "text", let t = b["text"] as? String { out.append(t) }
    }
    return (out, nil)
  }
  let choices = (obj["choices"] as? [Any]) ?? []
  let first = choices.first as? [String: Any]
  let msg = first?["message"] as? [String: Any]
  return ((msg?["content"] as? String) ?? "", nil)
}

extension StudioHostRuntime {
  func readBlobUtf8(_ store: StateStore, blobId: String) -> String? {
    let id = blobId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !id.isEmpty,
      let stat = AetherBlobRegistry.shared.stat(store: store, blobId: id, owner: studioTrustedBlobOwner),
      stat.byteLength <= Int64(maxTextBlobBytes),
      let data = AetherBlobRegistry.shared.read(store: store, blobId: id, owner: studioTrustedBlobOwner),
      data.count <= maxTextBlobBytes
    else { return nil }
    return String(decoding: data, as: UTF8.self)
  }

  func readBundledAssetIosJson(
    _ store: StateStore,
    relPath: String,
    asBlob: Bool,
    mimeType: String
  ) -> String {
    let p = relPath.trimmingCharacters(in: .whitespacesAndNewlines)
    let subdir: String
    let leaf: String
    if p == "skills/three-live-architecture.md" {
      subdir = "skills"
      leaf = "three-live-architecture.md"
    } else if p == "samples/pacific-adu/manifest.json" {
      subdir = "samples/pacific-adu"
      leaf = "manifest.json"
    } else if p.hasPrefix("samples/pacific-adu/") {
      let tail = String(p.dropFirst("samples/pacific-adu/".count))
      guard isSafeAssetLeaf(tail) else { return stringifyJson(["error": "Disallowed asset path"]) }
      subdir = "samples/pacific-adu"
      leaf = tail
    } else {
      return stringifyJson(["error": "Disallowed asset path"])
    }
    let nsLeaf = leaf as NSString
    guard let url = Bundle.main.url(
      forResource: nsLeaf.deletingPathExtension,
      withExtension: nsLeaf.pathExtension.isEmpty ? nil : nsLeaf.pathExtension,
      subdirectory: subdir
    ), let data = try? Data(contentsOf: url) else {
      return stringifyJson(["error": "Asset not found: \(p)"])
    }
    if asBlob {
      let mime = studioSanitizeSimpleMime(mimeType, fallback: "application/octet-stream")
      do {
        let handle = try AetherBlobRegistry.shared.register(
          store: store, data: data, mimeType: mime, name: leaf, owner: studioTrustedBlobOwner
        )
        return stringifyJson([
          "blobId": handle.blobId,
          "mimeType": handle.mimeType,
          "byteLength": handle.byteLength,
          "name": leaf,
        ])
      } catch {
        return stringifyJson(["error": error.localizedDescription])
      }
    }
    return stringifyJson(["text": String(decoding: data, as: UTF8.self)])
  }

  func registerTextAndPdfPrimitives(_ reg: HostFunctionRegistry) {
    reg.registerAsync("studio.host.pdf.renderPages") { [self] call in
      guard let rawStore = call.stateStore else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "No active StateStore"]))
      }
      let box = StoreBox(rawStore)
      let (blobId, maxPages, maxEdge) = { () -> (String, Int?, Int?) in
        let args = parseCallArgs(call)
        return (
          jsonString(args["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines),
          parseBoundedInt(args["maxPages"], defaultVal: 8, minVal: 1, maxVal: maxPdfPages),
          parseBoundedInt(args["maxEdge"], defaultVal: 1600, minVal: 1, maxVal: maxPdfEdge)
        )
      }()
      guard !blobId.isEmpty else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "Missing blobId"]))
      }
      guard let maxPages else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "maxPages must be between 1 and \(maxPdfPages)"]))
      }
      guard let maxEdge else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "maxEdge must be between 1 and \(maxPdfEdge)"]))
      }
      guard let stat = AetherBlobRegistry.shared.stat(store: box.store, blobId: blobId, owner: studioTrustedBlobOwner) else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "PDF blob not found"]))
      }
      if stat.byteLength > Int64(maxPdfBlobBytes) {
        return HostFunctionReply(resultJson: stringifyJson(["error": "PDF exceeds 32 MB limit"]))
      }
      guard let data = AetherBlobRegistry.shared.read(store: box.store, blobId: blobId, owner: studioTrustedBlobOwner),
        !data.isEmpty
      else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "PDF blob not found"]))
      }
      if data.count > maxPdfBlobBytes {
        return HostFunctionReply(resultJson: stringifyJson(["error": "PDF exceeds 32 MB limit"]))
      }
      #if canImport(PDFKit) && canImport(CoreGraphics)
        guard let doc = PDFDocument(data: data) else {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Could not read PDF"]))
        }
        let count = min(doc.pageCount, maxPages)
        var pagesOut: [[String: Any]] = []
        var createdIds: [String] = []
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
        do {
          for i in 0..<count {
            guard let page = doc.page(at: i) else { continue }
            let bounds = page.bounds(for: .mediaBox)
            let rotated = abs(page.rotation) % 180 != 0
            let bw = max(1.0, Double(rotated ? bounds.height : bounds.width))
            let bh = max(1.0, Double(rotated ? bounds.width : bounds.height))
            let scale = min(2.0, Double(maxEdge) / max(bw, bh))
            let w = max(1, Int((bw * scale).rounded()))
            let h = max(1, Int((bh * scale).rounded()))
            guard let ctx = CGContext(
              data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
              space: colorSpace, bitmapInfo: bitmapInfo
            ) else { continue }
            ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
            ctx.scaleBy(x: CGFloat(w) / CGFloat(bw), y: CGFloat(h) / CGFloat(bh))
            ctx.concatenate(page.transform(for: .mediaBox))
            page.draw(with: .mediaBox, to: ctx)
            guard let cg = ctx.makeImage() else { continue }
            #if canImport(UIKit)
              let png = UIImage(cgImage: cg).pngData()
            #elseif canImport(AppKit)
              let png = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:])
            #else
              let png: Data? = nil
            #endif
            guard let png, !png.isEmpty else { continue }
            let handle = try AetherBlobRegistry.shared.register(
              store: box.store, data: png, mimeType: "image/png", name: "page-\(i + 1).png",
              owner: studioTrustedBlobOwner
            )
            createdIds.append(handle.blobId)
            pagesOut.append([
              "blobId": handle.blobId,
              "width": w,
              "height": h,
              "mimeType": "image/png",
            ])
          }
          return HostFunctionReply(resultJson: stringifyJson(["pages": pagesOut]))
        } catch {
          for id in createdIds {
            _ = AetherBlobRegistry.shared.release(store: box.store, blobId: id, owner: studioTrustedBlobOwner)
          }
          return HostFunctionReply(resultJson: stringifyJson(["error": error.localizedDescription]))
        }
      #else
        return HostFunctionReply(resultJson: stringifyJson(["unsupported": true, "pages": []]))
      #endif
    }

    reg.registerAsync("studio.host.text.extractJsBlock") { [self] call in
      guard let rawStore = call.stateStore else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "No active StateStore"]))
      }
      let box = StoreBox(rawStore)
      let (op, blobId, inlineText, provider, stripFm) = { () -> (String, String, String, String, Bool) in
        let args = parseCallArgs(call)
        return (
          jsonString(args["op"], "extractJs"),
          jsonString(args["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines),
          jsonString(args["text"]),
          jsonString(args["provider"]),
          jsonBool(args["stripFrontmatter"])
        )
      }()
      let input: String
      if !blobId.isEmpty {
        guard let stat = AetherBlobRegistry.shared.stat(store: box.store, blobId: blobId, owner: studioTrustedBlobOwner) else {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Blob not found"]))
        }
        if stat.byteLength > Int64(maxTextBlobBytes) {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Text exceeds 32 MB limit"]))
        }
        guard let loaded = readBlobUtf8(box.store, blobId: blobId) else {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Blob not found"]))
        }
        input = loaded
      } else {
        input = inlineText
      }
      if op == "extractLlmText" {
        let res = extractLlmTextFromJson(provider: provider, rawText: input)
        if let err = res.error {
          return HostFunctionReply(resultJson: stringifyJson(["error": err]))
        }
        let out = res.text ?? ""
        let data = Data(out.utf8)
        if data.count <= 200_000 {
          return HostFunctionReply(resultJson: stringifyJson(["text": out, "blobId": "", "byteLength": data.count]))
        }
        do {
          let handle = try AetherBlobRegistry.shared.register(
            store: box.store, data: data, mimeType: "text/plain", name: "llm-reply.txt",
            owner: studioTrustedBlobOwner
          )
          return HostFunctionReply(resultJson: stringifyJson(["text": "", "blobId": handle.blobId, "byteLength": handle.byteLength]))
        } catch {
          return HostFunctionReply(resultJson: stringifyJson(["error": error.localizedDescription]))
        }
      }
      let extracted = stripFm ? stripFrontmatter(input) : extractJsFence(input)
      let data = Data(extracted.utf8)
      do {
        let handle = try AetherBlobRegistry.shared.register(
          store: box.store, data: data, mimeType: "text/javascript", name: "extracted.js",
          owner: studioTrustedBlobOwner
        )
        return HostFunctionReply(
          resultJson: stringifyJson([
            "blobId": handle.blobId,
            "byteLength": handle.byteLength,
            "found": !extracted.isEmpty,
            "text": data.count <= 200_000 ? extracted : "",
          ])
        )
      } catch {
        return HostFunctionReply(resultJson: stringifyJson(["error": error.localizedDescription]))
      }
    }

    reg.registerAsync("studio.host.text.readBlob") { [self] call in
      guard let rawStore = call.stateStore else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "No active StateStore"]))
      }
      let box = StoreBox(rawStore)
      let (blobId, rawOffset, rawMax) = { () -> (String, Int, Int) in
        let args = parseCallArgs(call)
        return (
          jsonString(args["blobId"]).trimmingCharacters(in: .whitespacesAndNewlines),
          jsonInt(args["offset"], 0),
          jsonInt(args["maxBytes"], maxChunkBytes)
        )
      }()
      guard !blobId.isEmpty else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "Missing blobId"]))
      }
      guard let stat = AetherBlobRegistry.shared.stat(store: box.store, blobId: blobId, owner: studioTrustedBlobOwner) else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "Blob not found"]))
      }
      if stat.byteLength > Int64(maxTextBlobBytes) {
        return HostFunctionReply(resultJson: stringifyJson(["error": "Blob exceeds 32 MB limit"]))
      }
      guard let data = AetherBlobRegistry.shared.read(store: box.store, blobId: blobId, owner: studioTrustedBlobOwner) else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "Blob not found"]))
      }
      let total = data.count
      let base = data.startIndex
      let offset = max(0, min(total, rawOffset))
      let limit = max(1, min(maxChunkBytes, rawMax))
      var end = min(total, offset + limit)
      if end > offset && end < total {
        var adj = end
        while adj > offset && adj >= end - 3 && (data[base + adj] & 0xC0) == 0x80 { adj -= 1 }
        if adj > offset { end = adj }
      }
      let slice = data.subdata(in: (base + offset)..<(base + end))
      return HostFunctionReply(
        resultJson: stringifyJson([
          "text": String(decoding: slice, as: UTF8.self),
          "offset": offset,
          "byteLength": slice.count,
          "totalBytes": total,
          "done": end >= total,
        ])
      )
    }

    reg.registerAsync("studio.host.text.writeBlob") { [self] call in
      guard let rawStore = call.stateStore else {
        return HostFunctionReply(resultJson: stringifyJson(["error": "No active StateStore"]))
      }
      let box = StoreBox(rawStore)
      let (text, rawMime, rawName, appendTo) = { () -> (String, String, String, String) in
        let args = parseCallArgs(call)
        return (
          jsonString(args["text"]),
          jsonString(args["mimeType"], "text/plain"),
          jsonString(args["name"], "text.txt"),
          jsonString(args["appendToBlobId"]).trimmingCharacters(in: .whitespacesAndNewlines)
        )
      }()
      let chunk = Data(text.utf8)
      if chunk.count > maxChunkBytes {
        return HostFunctionReply(resultJson: stringifyJson(["error": "Chunk exceeds 240 KB limit"]))
      }
      let mime = studioSanitizeSimpleMime(rawMime, fallback: "text/plain")
      let name = sanitizeSaveFilename(rawName, fallback: "text.txt")
      var combined = chunk
      if !appendTo.isEmpty {
        guard let stat = AetherBlobRegistry.shared.stat(store: box.store, blobId: appendTo, owner: studioTrustedBlobOwner) else {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Source blob not found"]))
        }
        if stat.byteLength + Int64(chunk.count) > Int64(maxTextBlobBytes) {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Blob exceeds 32 MB limit"]))
        }
        guard let prev = AetherBlobRegistry.shared.read(store: box.store, blobId: appendTo, owner: studioTrustedBlobOwner) else {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Source blob not found"]))
        }
        if prev.count + chunk.count > maxTextBlobBytes {
          return HostFunctionReply(resultJson: stringifyJson(["error": "Blob exceeds 32 MB limit"]))
        }
        combined = prev + chunk
      }
      do {
        let handle = try AetherBlobRegistry.shared.register(
          store: box.store, data: combined, mimeType: mime, name: name, owner: studioTrustedBlobOwner
        )
        return HostFunctionReply(
          resultJson: stringifyJson([
            "blobId": handle.blobId,
            "byteLength": handle.byteLength,
            "mimeType": handle.mimeType,
          ])
        )
      } catch {
        return HostFunctionReply(resultJson: stringifyJson(["error": error.localizedDescription]))
      }
    }

    reg.registerAsync("studio.host.qr.encode") { _ in
      HostFunctionReply(resultJson: "{\"unsupported\":true,\"dataUrl\":\"\"}")
    }

    reg.registerAsync("studio.host.roomPreview.set") { _ in
      HostFunctionReply(resultJson: "{\"ok\":true}")
    }
  }
}
