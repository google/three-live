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
  func callDirectLlm(_ box: StoreBox, systemPrompt: String, userPrompt: String)
    async throws -> String
  {
    let store = box.store
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let def = providerDefault(for: provider)
    let rawEndpoint = readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let endpoint = rawEndpoint.isEmpty ? def.endpoint : rawEndpoint
    let rawModel = readStr(store, "directModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let model = rawModel.isEmpty ? def.model : rawModel
    let key = readStr(store, "directApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard isAllowedDirectEndpoint(endpoint) else {
      throw StudioError("Endpoint must be https:// or http://localhost")
    }
    if provider == "anthropic" {
      var headers = [
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
      ]
      if !key.isEmpty { headers["x-api-key"] = key }
      let body: [String: Any] = [
        "model": model.isEmpty ? "claude-sonnet-4-20250514" : model,
        "max_tokens": 8192,
        "system": systemPrompt,
        "messages": [["role": "user", "content": userPrompt]],
      ]
      let bodyData = try JSONSerialization.data(withJSONObject: body)
      let (code, text) = try await httpRequest(
        method: "POST", urlStr: endpoint, headers: headers, body: bodyData)
      guard (200..<300).contains(code) else {
        throw StudioError("Anthropic HTTP \(code): \(String(text.prefix(240)))")
      }
      let parsed = parseJsonObject(text) ?? [:]
      let blocks = (parsed["content"] as? [Any]) ?? []
      return blocks.compactMap { b -> String? in
        guard let obj = b as? [String: Any], (obj["type"] as? String) == "text" else { return nil }
        return obj["text"] as? String
      }.joined()
    }

    var headers = ["Content-Type": "application/json"]
    if !key.isEmpty { headers["Authorization"] = "Bearer \(key)" }
    var body: [String: Any] = [
      "temperature": 0.2,
      "stream": false,
      "messages": [
        ["role": "system", "content": systemPrompt],
        ["role": "user", "content": userPrompt],
      ],
    ]
    if !model.isEmpty { body["model"] = model }
    let bodyData = try JSONSerialization.data(withJSONObject: body)
    let (code, text) = try await httpRequest(
      method: "POST", urlStr: endpoint, headers: headers, body: bodyData)
    guard (200..<300).contains(code) else {
      throw StudioError("LLM HTTP \(code): \(String(text.prefix(240)))")
    }
    let parsed = parseJsonObject(text) ?? [:]
    let choices = (parsed["choices"] as? [Any]) ?? []
    let first = choices.first as? [String: Any]
    let message = first?["message"] as? [String: Any]
    return jsonString(message?["content"])
  }

  func cancelActiveDirectMediaBuild(_ box: StoreBox, resetEditing: Bool = true) {
    let hadJob = lock.withLock { () -> Bool in
      directMediaJobGen += 1
      let had = pendingDirectMediaJob != nil
      pendingDirectMediaJob = nil
      return had
    }
    let hadCompile = clearPendingCompile(onlyKind: "direct-media", reason: "Cancelled") != nil
    if resetEditing && (hadJob || hadCompile || readBool(box.store, "isEditing", false)) {
      postState(box) { [self] s in
        let nonePending = lock.withLock { pendingDirectImageData == nil && pendingDirectMediaJob == nil }
        if nonePending { s.setState(key: "directPendingImage", value: "") }
        s.setState(key: "isEditing", value: "false")
        s.setState(key: "isLoadingModel", value: "false")
      }
    }
  }

  func loadArchSkillGuidance() -> String {
    if let cached = lock.withLock({ cachedArchSkillText }) { return cached }
    guard
      let url = Bundle.main.url(forResource: "three-live-architecture", withExtension: "md", subdirectory: "skills"),
      let data = try? Data(contentsOf: url),
      let text = String(data: data, encoding: .utf8)
    else {
      return ""
    }
    let stripped = stripYamlFrontmatter(text)
    let capped = stripped.count > 16000 ? String(stripped.prefix(16000)) : stripped
    if !capped.isEmpty { lock.withLock { cachedArchSkillText = capped } }
    return capped
  }

  func rasterizePdfToParts(_ data: Data, label: String, maxPages: Int) throws -> [DirectMediaPart] {
    guard maxPages > 0 else { return [] }
    #if canImport(PDFKit) && canImport(CoreGraphics)
      guard let doc = PDFDocument(data: data) else {
        throw StudioError("Could not read PDF \(label)")
      }
      let count = min(doc.pageCount, maxPages)
      var out: [DirectMediaPart] = []
      out.reserveCapacity(count)
      let colorSpace = CGColorSpaceCreateDeviceRGB()
      let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
      for i in 0..<count {
        guard let page = doc.page(at: i) else { continue }
        let box = page.bounds(for: .mediaBox)
        let rotated = abs(page.rotation) % 180 != 0
        let bw = max(1.0, Double(rotated ? box.height : box.width))
        let bh = max(1.0, Double(rotated ? box.width : box.height))
        let scale = min(2.0, Double(directMediaMaxImageEdge) / max(bw, bh))
        let w = max(1, Int((bw * scale).rounded()))
        let h = max(1, Int((bh * scale).rounded()))
        guard
          let ctx = CGContext(
            data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
            space: colorSpace, bitmapInfo: bitmapInfo
          )
        else { continue }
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
        if let png, !png.isEmpty {
          out.append(DirectMediaPart(mimeType: "image/png", base64: png.base64EncodedString(), label: "\(label)#p\(i + 1)"))
        }
      }
      return out
    #else
      throw StudioError("PDF rasterization is unavailable on this platform; switch to Gemini/Anthropic or use PNG/JPG.")
    #endif
  }

  func prepareDirectMediaParts(_ box: StoreBox, _ items: [DirectMediaItem], provider: String) throws -> [DirectMediaPart] {
    let nativePdf = provider == "gemini" || provider == "anthropic"
    var out: [DirectMediaPart] = []
    var rasterBudget = maxDirectRasterParts
    for it in items {
      guard !it.data.isEmpty else { throw StudioError("File \(it.name) is empty.") }
      if it.isPdf {
        if nativePdf {
          out.append(DirectMediaPart(mimeType: "application/pdf", base64: it.data.base64EncodedString(), label: it.name))
        } else {
          let take = min(maxDirectPdfPages, rasterBudget)
          if take <= 0 {
            appendEditLog(box, "Skipped remaining PDF \(it.name) (16-page raster cap reached)")
            continue
          }
          let pages = try rasterizePdfToParts(it.data, label: it.name, maxPages: take)
          rasterBudget -= pages.count
          out.append(contentsOf: pages)
        }
      } else {
        let mime = guessMediaMime(it.name)
        #if canImport(UIKit)
          if let image = UIImage(data: it.data) {
            let pxW = image.size.width * image.scale
            let pxH = image.size.height * image.scale
            if max(pxW, pxH) <= CGFloat(directMediaMaxImageEdge)
              && (mime == "image/png" || mime == "image/jpeg" || mime == "image/webp")
            {
              out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
            } else if let scaled = renderScaledPng(image: image, maxEdge: CGFloat(directMediaMaxImageEdge)) {
              out.append(DirectMediaPart(mimeType: "image/png", base64: scaled.base64EncodedString(), label: it.name))
            } else {
              out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
            }
            continue
          }
        #elseif canImport(AppKit)
          if let image = NSImage(data: it.data),
            let tiff = image.tiffRepresentation,
            let rep = NSBitmapImageRep(data: tiff)
          {
            let pxW = rep.pixelsWide
            let pxH = rep.pixelsHigh
            if max(pxW, pxH) <= directMediaMaxImageEdge
              && (mime == "image/png" || mime == "image/jpeg" || mime == "image/webp")
            {
              out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
            } else if let cg = rep.cgImage {
              let scale = min(1.0, Double(directMediaMaxImageEdge) / Double(max(1, max(pxW, pxH))))
              let nw = max(1, Int((Double(pxW) * scale).rounded()))
              let nh = max(1, Int((Double(pxH) * scale).rounded()))
              if let ctx = CGContext(
                data: nil, width: nw, height: nh, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              ) {
                ctx.interpolationQuality = .high
                ctx.draw(cg, in: CGRect(x: 0, y: 0, width: nw, height: nh))
                if let outCg = ctx.makeImage(),
                  let png = NSBitmapImageRep(cgImage: outCg).representation(using: .png, properties: [:])
                {
                  out.append(DirectMediaPart(mimeType: "image/png", base64: png.base64EncodedString(), label: it.name))
                  continue
                }
              }
              out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
            } else {
              out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
            }
            continue
          }
        #endif
        out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
      }
    }
    return out
  }

  func compileAndAwaitDirectMedia(
    _ box: StoreBox,
    prevSnap: SceneSnapshot,
    scriptName: String,
    code: String,
    summary: String
  ) async -> String? {
    await withCheckedContinuation { cont in
      _ = beginPendingCompile(box, kind: "direct-media", prev: prevSnap, name: scriptName, pushHistory: false, nextCode: code, waiter: cont)
      openLocalScriptFile(box, name: scriptName, text: code, summary: summary, silentLoading: true)
    }
  }

  func runDirectMediaBuild(_ box: StoreBox, job: DirectMediaJob, prompt: String) async throws {
    let myGen = lock.withLock { () -> Int in
      directMediaJobGen += 1
      return directMediaJobGen
    }
    let items = job.items
    let workflow = job.workflow == "architecture" ? "architecture" : "general"
    let isPromptOnly = job.isPromptOnly
    let trimmedPrompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    let provider = normalizeProvider(readStr(box.store, "directProvider", "gemini"))
    let labelName = providerDefault(for: provider).label

    let mediaParts: [DirectMediaPart]
    if isPromptOnly {
      guard !trimmedPrompt.isEmpty else { throw StudioError("Describe the 3D scene you want to generate first.") }
      mediaParts = []
    } else {
      guard !items.isEmpty else { throw StudioError("No reference files selected") }
      guard items.count <= maxDirectMediaFiles else {
        throw StudioError("Direct API supports up to \(maxDirectMediaFiles) files at once.")
      }
      let totalBytes = items.reduce(0) { $0 + $1.data.count }
      guard totalBytes <= maxDirectMediaTotalBytes else {
        throw StudioError("Direct API attachments exceed the 20 MB limit.")
      }
      setEditStep(box, "Preparing \(items.count) reference file\(items.count == 1 ? "" : "s")...", status: "running")
      let prepared = try prepareDirectMediaParts(box, items, provider: provider)
      guard !prepared.isEmpty else {
        throw StudioError("Could not extract any pages or images from the selected files.")
      }
      guard lock.withLock({ myGen == directMediaJobGen }) else { return }
      mediaParts = prepared
    }

    var systemPrompt = isPromptOnly ? directPromptSystemPrompt : directMediaSystemPrompt
    if workflow == "architecture" {
      let skillText = loadArchSkillGuidance()
      if !skillText.isEmpty {
        systemPrompt +=
          "\n\nFollow this architectural modeling specification. Note: `CDHelpers` is not preloaded in the Direct sandbox, so use native `THREE.Architecture` / `THREE.Interior` / `THREE.Furniture` / `THREE.Landscape` APIs directly and keep dimension-chain checks inline.\n\n\(skillText)"
        appendEditLog(box, "Loaded three-live-architecture guide (\(skillText.count) chars)")
      }
    }

    let initialUserText: String
    if isPromptOnly {
      initialUserText = trimmedPrompt
    } else {
      let fileList = items.enumerated().map { "\($0.offset + 1). \($0.element.name)" }.joined(separator: "\n")
      initialUserText =
        "Reference file(s):\n\(fileList)\n\n"
        + (trimmedPrompt.isEmpty
          ? (workflow == "architecture" ? defaultArchPrompt : "Build a detailed 3D scene matching these reference file(s).")
          : trimmedPrompt)
    }
    let stem: String
    if isPromptOnly {
      stem = promptToSlug(trimmedPrompt)
    } else if job.isSampleAdu {
      stem = "pacific_adu"
    } else if items.count == 1 {
      let s = (items[0].name as NSString).deletingPathExtension
      stem = s.isEmpty ? "scene" : s
    } else {
      stem = "\(items.count)_references"
    }
    let scriptName = "\(stem).js"
    let summary =
      isPromptOnly
      ? (workflow == "architecture" ? "Architecture prompt: " : "Prompt: ") + String(trimmedPrompt.prefix(56))
      : (workflow == "architecture" ? "Architecture draft from " : "From ") + (items.count == 1 ? items[0].name : "\(items.count) files")

    let prevSnap = captureSceneSnapshot(box.store)
    lock.withLock { localOverrideSession = true }
    setEditStep(box, "Generating \(workflow == "architecture" ? "architecture " : "")3D scene via \(labelName)...", status: "running")
    var turns = [DirectMediaTurn(role: "user", text: initialUserText, parts: mediaParts)]
    var reply = try await callDirectMultimodalLlm(box, systemPrompt: systemPrompt, turns: turns)
    guard lock.withLock({ myGen == directMediaJobGen }) else { return }
    var code = extractJsBlock(reply)
    guard !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw StudioError("Model returned an empty script")
    }

    var compileErr: String?
    for attempt in 0...directMediaRepairTurns {
      setEditStep(box, attempt == 0 ? "Compiling draft..." : "Repairing compile error...", status: "running")
      compileErr = await compileAndAwaitDirectMedia(box, prevSnap: prevSnap, scriptName: scriptName, code: code, summary: summary)
      guard lock.withLock({ myGen == directMediaJobGen }) else { return }
      if compileErr == nil { break }
      if compileErr == "Cancelled" { return }
      appendEditLog(box, "Compile error: \(compileErr ?? "")")
      if attempt >= directMediaRepairTurns { break }
      turns.append(DirectMediaTurn(role: "assistant", text: reply))
      turns.append(
        DirectMediaTurn(
          role: "user",
          text: "The script failed to compile with:\n\(compileErr ?? "")\nFix the error and reply with ONLY the complete corrected ```js code block."
        )
      )
      reply = try await callDirectMultimodalLlm(box, systemPrompt: systemPrompt, turns: turns)
      guard lock.withLock({ myGen == directMediaJobGen }) else { return }
      let repaired = extractJsBlock(reply)
      let trimmedRep = repaired.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmedRep.isEmpty || trimmedRep == code.trimmingCharacters(in: .whitespacesAndNewlines) { break }
      code = repaired
    }
    guard lock.withLock({ myGen == directMediaJobGen }) else { return }
    if let compileErr {
      postState(box) { [self] s in restoreSceneSnapshot(s, snap: prevSnap) }
      throw StudioError("Generated script failed to compile: \(compileErr)")
    }

    var bestCode = code
    var visualUsed = 0
    for v in 1...directMediaVisualTurns {
      setEditStep(box, "Visual check \(v)/\(directMediaVisualTurns)...", status: "running")
      let shotJson = try? await captureSilentSnapshot(box, maxDimension: 768)
      let shotB64 = shotJson.map { jsonString(parseJsonObject($0)?["imageBase64"]) } ?? ""
      guard lock.withLock({ myGen == directMediaJobGen }) else { return }
      if shotB64.isEmpty { break }
      let critiqueText =
        isPromptOnly
        ? "Visual refinement pass \(v) of \(directMediaVisualTurns). The attached image is the current rendered 3D viewport for the script below. Compare it carefully against the requested scene description for silhouette, proportions, key details, materials, lighting, and camera framing.\nRequested scene:\n\(trimmedPrompt)\n\n"
          + "If it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n"
          + "Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n\(bestCode)\n```"
        : "Visual refinement pass \(v) of \(directMediaVisualTurns). The last attached image is the current rendered 3D viewport for the script below. Compare it carefully against the original reference file(s) for silhouette, proportions, roof/openings, layout, materials, and camera framing.\n"
          + "If it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n"
          + "Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n\(bestCode)\n```"
      setEditStep(box, "Refining scene (\(v)/\(directMediaVisualTurns))...", status: "running")
      let vParts = mediaParts + [DirectMediaPart(mimeType: "image/png", base64: shotB64, label: "viewport.png")]
      let vReply: String
      do {
        vReply = try await callDirectMultimodalLlm(
          box, systemPrompt: systemPrompt, turns: [DirectMediaTurn(role: "user", text: critiqueText, parts: vParts)]
        )
      } catch {
        if lock.withLock({ myGen == directMediaJobGen }) {
          appendEditLog(box, "Visual pass \(v) skipped: \(error.localizedDescription)")
        }
        break
      }
      guard lock.withLock({ myGen == directMediaJobGen }) else { return }
      let trimmedReply = vReply.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmedReply.uppercased() == "NO_CHANGES" || trimmedReply.uppercased() == "NO_CHANGES." {
        appendEditLog(box, "Visual pass \(v): no changes needed")
        break
      }
      var cand = extractJsBlock(vReply)
      if cand.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || cand.trimmingCharacters(in: .whitespacesAndNewlines) == bestCode.trimmingCharacters(in: .whitespacesAndNewlines)
      {
        break
      }
      var candErr = await compileAndAwaitDirectMedia(box, prevSnap: prevSnap, scriptName: scriptName, code: cand, summary: summary)
      guard lock.withLock({ myGen == directMediaJobGen }), candErr != "Cancelled" else { return }
      if let err = candErr {
        appendEditLog(box, "Visual pass \(v) compile error: \(err)")
        if let repReply = try? await callDirectMultimodalLlm(
          box,
          systemPrompt: systemPrompt,
          turns: [
            DirectMediaTurn(role: "user", text: critiqueText, parts: vParts),
            DirectMediaTurn(role: "assistant", text: vReply),
            DirectMediaTurn(
              role: "user",
              text: "That updated script failed to compile with:\n\(err)\nFix it and reply with ONLY the complete ```js code block."
            ),
          ]
        ) {
          guard lock.withLock({ myGen == directMediaJobGen }) else { return }
          let fixed = extractJsBlock(repReply)
          if !fixed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && fixed.trimmingCharacters(in: .whitespacesAndNewlines) != bestCode.trimmingCharacters(in: .whitespacesAndNewlines)
          {
            let fixedErr = await compileAndAwaitDirectMedia(box, prevSnap: prevSnap, scriptName: scriptName, code: fixed, summary: summary)
            guard lock.withLock({ myGen == directMediaJobGen }) else { return }
            if fixedErr == nil {
              cand = fixed
              candErr = nil
            }
          }
        }
      }
      if candErr != nil {
        _ = await compileAndAwaitDirectMedia(box, prevSnap: prevSnap, scriptName: scriptName, code: bestCode, summary: summary)
        break
      }
      bestCode = cand
      visualUsed = v
    }
    guard lock.withLock({ myGen == directMediaJobGen }) else { return }

    let suffix = visualUsed > 0 ? " (\(visualUsed) visual pass\(visualUsed == 1 ? "" : "es"))" : ""
    setEditStep(box, "Generated\(suffix)", status: "done")
    postState(box) { s in
      s.setState(key: "directPendingImage", value: "")
      s.setState(key: "isEditing", value: "false")
      s.setState(key: "isLoadingModel", value: "false")
      s.setState(key: "promptText", value: "")
    }
    showToast(
      box,
      isPromptOnly
        ? "Generated 3D scene from prompt"
        : "Generated 3D scene from \(items.count == 1 ? items[0].name : "\(items.count) reference files")"
    )
  }
}
