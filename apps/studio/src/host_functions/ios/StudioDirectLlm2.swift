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
  func runDirectEdit(
    _ box: StoreBox, prompt: String, selectionsJson: String, speedMode: String, mediaJobOverride: DirectMediaJob? = nil
  ) async {
    guard isDirectReady(box.store) else {
      postState(box) { s in s.setState(key: "backendModalOpen", value: "true") }
      showToast(box, "Configure Direct API provider and key first.")
      return
    }
    await postStateAsync(box) { s in
      s.setState(key: "isEditing", value: "true")
      s.setState(key: "editError", value: "")
      s.setState(key: "editSteps", value: "[]")
      s.setState(key: "editLogs", value: "[]")
    }
    do {
      let mediaJob = mediaJobOverride ?? lock.withLock { () -> DirectMediaJob? in
        let j = pendingDirectMediaJob
        pendingDirectMediaJob = nil
        return j
      }
      cancelActiveDirectMediaBuild(box, resetEditing: false)
      if let mediaJob {
        do {
          try await runDirectMediaBuild(box, job: mediaJob, prompt: prompt)
        } catch {
          postState(box) { [self] s in
            let nonePending = lock.withLock { pendingDirectImageData == nil && pendingDirectMediaJob == nil }
            if nonePending { s.setState(key: "directPendingImage", value: "") }
            s.setState(key: "isLoadingModel", value: "false")
          }
          throw error
        }
        return
      }
      let (pendingImgName, pendingImgData, pendingImgMime) = lock.withLock {
        (pendingDirectImageName, pendingDirectImageData, pendingDirectImageMime)
      }
      if let imgData = pendingImgData, !pendingImgName.isEmpty {
        setEditStep(box, "Generating 3D scene from \(pendingImgName)...", status: "running")
        let imgSys =
          "You create a complete standalone Three.js scene script for Three-Live matching the reference image. "
          + "Reply with ONLY a single ```js code block. Use only pre-defined globals THREE, scene, and camera. "
          + "No imports, renderer, loaders, DOM, network, or timers. Meters (+Y up)."
        let reply = try await callDirectVisionLlm(
          box, systemPrompt: imgSys, userPrompt: prompt,
          imageBase64: imgData.base64EncodedString(), mimeType: pendingImgMime)
        let generated = extractJsBlock(reply)
        guard !generated.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
          throw StudioError("Model returned empty script")
        }
        lock.withLock {
          pendingDirectImageName = ""
          pendingDirectImageData = nil
          localOverrideSession = true
        }
        let stem = (pendingImgName as NSString).deletingPathExtension
        let scriptName = (stem.isEmpty ? pendingImgName : stem) + ".js"
        openLocalScriptFile(box, name: scriptName, text: generated, summary: "From \(pendingImgName)", silentLoading: false)
        setEditStep(box, "Generated from image", status: "done")
        postState(box) { s in
          s.setState(key: "directPendingImage", value: "")
          s.setState(key: "isEditing", value: "false")
          s.setState(key: "promptText", value: "")
        }
        showToast(box, "Generated 3D scene from \(pendingImgName)")
        return
      }
      let selections = parseJsonArray(selectionsJson).compactMap { $0 as? [String: Any] }
      var source = readStr(box.store, "inlineCode", "")
      let connected = isBridgeProjectActive(box.store)
      let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
      if source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && connected {
        let entry = readStr(box.store, "entryFile", "")
        if !entry.isEmpty {
          let enc = entry.split(separator: "/").map { encodePathSegment(String($0)) }.joined(
            separator: "/")
          if let (c, t) = try? await httpRequest(method: "GET", urlStr: apiUrl(base, "/files/\(enc)")),
            (200..<300).contains(c)
          {
            source = t
          }
        }
      }

      let hasSource = !source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      let hasModel = readBool(box.store, "hasModel", false)
      let tier = classifyEditTier(
        prompt: prompt, selectionCount: selections.count, mode: speedMode, hasSource: hasSource)

      if tier == "tier1" && hasModel {
        setEditStep(box, "Planning fast patch...", status: "running")
        let selText = selections.map { o in
          String(
            format: "- %@ at (%.3f, %.3f, %.3f)",
            locale: posixLocale,
            jsonString(o["mesh"]),
            jsonDouble(o["hitX"]),
            jsonDouble(o["hitY"]),
            jsonDouble(o["hitZ"]))
        }.joined(separator: "\n")
        let userMsg =
          "Request: \(prompt)\n\n" + (selText.isEmpty ? "No mesh selected." : "Selected meshes:\n\(selText)\n")

        var patch: [String: Any]?
        var patchErr: Error?
        do {
          let reply = try await callDirectLlm(
            box, systemPrompt: tier1SystemPrompt, userPrompt: userMsg)
          patch = try parsePatchJson(reply)
        } catch {
          patchErr = error
        }

        if let patch {
          let op = jsonString(patch["op"])
          setEditStep(box, "Applying \(op) patch...", status: "running")
          var payload = patch
          payload["autoAccept"] = true
          let receipt = try await dispatchSceneEdit(box, payloadJson: stringifyJson(payload))
          if parseArgBool(receipt["applied"]) {
            let depth = parseArgInt(receipt["undoDepth"])
            lock.withLock {
              if let depth, depth >= 0 {
                localPatchUndoDepth = depth
              } else {
                localPatchUndoDepth += 1
              }
            }
            let summary = jsonString(patch["summary"], String(prompt.prefix(64)))
            let cleanSummary = summary.isEmpty ? String(prompt.prefix(64)) : summary
            if connected {
              setEditStep(box, "Saving patch snapshot...", status: "running")
              var saveBody = patch
              saveBody["summary"] = cleanSummary
              var synced = false
              if let bodyData = try? JSONSerialization.data(withJSONObject: saveBody),
                let (pCode, pText) = try? await httpRequest(
                  method: "POST",
                  urlStr: apiUrl(base, "/project/patches"),
                  headers: ["Content-Type": "application/json"],
                  body: bodyData),
                (200..<300).contains(pCode),
                let parsed = parseJsonObject(pText),
                let proj = parsed["project"] as? [String: Any]
              {
                applyPatchProjectMetadata(box, projectJson: stringifyJson(proj), base: base)
                synced = true
              }
              if !synced {
                let d = lock.withLock { localPatchUndoDepth }
                postState(box) { [self] s in
                  let versions = parseJsonArray(readStr(s, "versions", "[]"))
                  let canUndo = !resolveUndoTargetId(versions).isEmpty || d > 0
                  s.setState(key: "canUndo", value: canUndo ? "true" : "false")
                }
              }
            } else {
              pushLocalVersion(
                box, kind: "patch", code: nil, summary: cleanSummary,
                patchJson: stringifyJson(patch))
            }

            if op == "remove" {
              var removed = Set<String>()
              let single = jsonString(patch["target"])
              if !single.isEmpty { removed.insert(single) }
              if let targets = patch["targets"] as? [Any] {
                for t in targets {
                  let ts = jsonString(t)
                  if !ts.isEmpty { removed.insert(ts) }
                }
              }
              if !removed.isEmpty {
                let cur = parseJsonArray(readStr(box.store, "selections", "[]")).compactMap {
                  $0 as? [String: Any]
                }
                let rem = cur.filter { !removed.contains(jsonString($0["mesh"])) }
                applySelection(box, selections: rem)
              }
            }
            setEditStep(box, "Applied fast patch", status: "done")
            postState(box) { s in
              s.setState(key: "isEditing", value: "false")
              s.setState(key: "promptText", value: "")
            }
            showToast(box, "Fast patch applied")
            return
          }
          patchErr = StudioError(
            receipt["error"].flatMap { $0.isEmpty ? nil : $0 } ?? "Fast patch rejected")
        }
        if speedMode == "fast" || !hasSource {
          throw patchErr ?? StudioError("Fast patch failed")
        }
        setEditStep(box, "Falling back to full edit...", status: "running")
      }

      guard hasSource else {
        throw StudioError("Open a .js script for full edits, or switch Speed to Fast.")
      }
      setEditStep(box, "Editing scene script...", status: "running")
      let selNames = selections.compactMap { ($0["mesh"] as? String).flatMap { $0.isEmpty ? nil : $0 } }
      var userMsg = ""
      if !selNames.isEmpty { userMsg += "Selected meshes: \(selNames.joined(separator: ", "))\n\n" }
      userMsg += "Instruction: \(prompt)\n\nCurrent script:\n```js\n\(source)\n```"
      let reply = try await callDirectLlm(
        box, systemPrompt: tier2SystemPrompt, userPrompt: userMsg)
      let updated = extractJsBlock(reply)
      guard !updated.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        throw StudioError("Model returned an empty script")
      }
      lock.withLock { localPatchUndoDepth = 0 }
      var syncedToBridge = false
      if connected {
        setEditStep(box, "Saving updated script to bridge...", status: "running")
        let entryRaw = readStr(box.store, "entryFile", "").trimmingCharacters(in: .whitespacesAndNewlines)
        let targetPath = entryRaw.isEmpty ? "scene.js" : entryRaw
        let targetName = (targetPath as NSString).lastPathComponent
        let filePayload: [String: Any] = [
          "rebuild": true,
          "summary": String(prompt.prefix(72)),
          "files": [
            [
              "path": targetPath,
              "name": targetName.isEmpty ? "scene.js" : targetName,
              "kind": "source",
              "content": updated,
              "activate": true,
            ]
          ],
        ]
        if let bodyData = try? JSONSerialization.data(withJSONObject: filePayload),
          let (upCode, upText) = try? await httpRequest(
            method: "POST",
            urlStr: apiUrl(base, "/project/files?rebuild=1"),
            headers: ["Content-Type": "application/json"],
            body: bodyData),
          (200..<300).contains(upCode),
          let parsed = parseJsonObject(upText),
          let proj = parsed["project"] as? [String: Any]
        {
          applyProject(box, projectJson: stringifyJson(proj), base: base, preserveView: true)
          emitHostEvent(["type": "scriptDiskChange", "base": base])
          syncedToBridge = true
        }
      } else {
        if lock.withLock({ localVersions.isEmpty }) {
          resetLocalVersions(box, kind: "code", code: source, summary: "Initial script")
        }
        pushLocalVersion(box, kind: "code", code: updated, summary: String(prompt.prefix(64)))
      }
      if !syncedToBridge {
        postState(box) { s in
          s.setState(key: "modelUrl", value: "")
          s.setState(key: "inlineCode", value: updated)
          s.setState(key: "hasModel", value: "true")
          s.setState(key: "isEditing", value: "false")
          s.setState(key: "promptText", value: "")
        }
      } else {
        postState(box) { s in
          s.setState(key: "hasModel", value: "true")
          s.setState(key: "isEditing", value: "false")
          s.setState(key: "promptText", value: "")
        }
      }
      setEditStep(box, "Updated scene", status: "done")
      showToast(
        box,
        connected && !syncedToBridge
          ? "Scene updated locally (bridge rebuild unavailable)"
          : "Scene updated")
    } catch {
      let msg = error.localizedDescription
      setEditStep(box, "Failed", status: "error")
      postState(box) { s in
        s.setState(key: "isEditing", value: "false")
        s.setState(key: "editError", value: msg)
      }
    }
  }

  func callDirectVisionLlm(
    _ box: StoreBox, systemPrompt: String, userPrompt: String, imageBase64: String, mimeType: String
  ) async throws -> String {
    try await callDirectMultimodalLlm(
      box,
      systemPrompt: systemPrompt,
      turns: [DirectMediaTurn(role: "user", text: userPrompt, parts: [DirectMediaPart(mimeType: mimeType, base64: imageBase64)])]
    )
  }

  func resolveGeminiImageEndpoint(
    _ store: StateStore,
    modelOverride: String = "",
    allowDirectEndpoint: Bool = false
  ) -> String {
    let rawImgModel = readStr(store, "directImageModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let fallbackModel = rawImgModel.isEmpty ? defaultGeminiImageModel : rawImgModel
    let rawModel = modelOverride.isEmpty ? fallbackModel : modelOverride
    let model = rawModel.lowercased().hasPrefix("models/") ? String(rawModel.dropFirst(7)) : rawModel
    let encModel = encodePathSegment(model)
    let custom = allowDirectEndpoint ? readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines) : ""
    if let re = try? NSRegularExpression(pattern: ":generateContent(?:\\?|$)", options: [.caseInsensitive]),
      re.firstMatch(in: custom, range: NSRange(custom.startIndex..<custom.endIndex, in: custom)) != nil
    {
      if !modelOverride.isEmpty,
        let mRe = try? NSRegularExpression(pattern: "/models/[^/?:]+:generateContent", options: [.caseInsensitive])
      {
        return mRe.stringByReplacingMatches(
          in: custom,
          range: NSRange(custom.startIndex..<custom.endIndex, in: custom),
          withTemplate: NSRegularExpression.escapedTemplate(for: "/models/\(encModel):generateContent")
        )
      }
      return custom
    }
    if !custom.isEmpty, let u = URL(string: custom), let scheme = u.scheme, let host = u.host {
      let port = u.port.map { ":\($0)" } ?? ""
      var prefix = u.path
      while prefix.hasSuffix("/") { prefix.removeLast() }
      let pRange = NSRange(prefix.startIndex..<prefix.endIndex, in: prefix)
      if let v1Re = try? NSRegularExpression(pattern: "/v1beta(?:/|$)", options: [.caseInsensitive]),
        let m = v1Re.firstMatch(in: prefix, range: pRange),
        let r = Range(m.range, in: prefix)
      {
        prefix = String(prefix[..<r.lowerBound])
      } else if let oaRe = try? NSRegularExpression(pattern: "/openai(?:/|$)", options: [.caseInsensitive]),
        let m = oaRe.firstMatch(in: prefix, range: pRange),
        let r = Range(m.range, in: prefix)
      {
        prefix = String(prefix[..<r.lowerBound])
      } else if prefix.lowercased().hasSuffix("/chat/completions") {
        prefix = String(prefix.dropLast("/chat/completions".count))
      }
      return "\(scheme)://\(host)\(port)\(prefix)/v1beta/models/\(encModel):generateContent"
    }
    return "https://generativelanguage.googleapis.com/v1beta/models/\(encModel):generateContent"
  }

  func callDirectMultimodalLlm(
    _ box: StoreBox, systemPrompt: String, turns: [DirectMediaTurn]
  ) async throws -> String {
    let store = box.store
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let def = providerDefault(for: provider)
    let rawEndpoint = readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let endpoint = rawEndpoint.isEmpty ? def.endpoint : rawEndpoint
    let rawModel = readStr(store, "directModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let model = rawModel.isEmpty ? def.model : rawModel
    let key = readHostDirectApiKey(store)
    if provider == "gemini" {
      guard !key.isEmpty else { throw StudioError("Gemini API key required") }
      let url = resolveGeminiImageEndpoint(store, modelOverride: model, allowDirectEndpoint: true)
      guard isAllowedDirectEndpoint(url) else { throw StudioError("Endpoint must be https:// or http://localhost") }
      var contents: [[String: Any]] = []
      for t in turns {
        var parts: [[String: Any]] = []
        for p in t.parts {
          parts.append(["inlineData": ["mimeType": p.mimeType, "data": p.base64]])
        }
        if !t.text.isEmpty { parts.append(["text": t.text]) }
        if !parts.isEmpty {
          contents.append(["role": t.role == "assistant" ? "model" : "user", "parts": parts])
        }
      }
      let body: [String: Any] = [
        "systemInstruction": ["parts": [["text": systemPrompt]]],
        "contents": contents,
        "generationConfig": ["temperature": 0.2],
      ]
      let headers = ["Content-Type": "application/json", "x-goog-api-key": key]
      let (code, text) = try await httpRequest(method: "POST", urlStr: url, headers: headers, body: try JSONSerialization.data(withJSONObject: body))
      guard (200..<300).contains(code) else { throw StudioError("Gemini HTTP \(code): \(String(text.prefix(240)))") }
      let root = parseJsonObject(text)
      let blockReason = jsonString((root?["promptFeedback"] as? [String: Any])?["blockReason"])
      if !blockReason.isEmpty && blockReason != "BLOCK_REASON_UNSPECIFIED" {
        throw StudioError("Gemini blocked the request (\(blockReason)).")
      }
      let first = ((root?["candidates"] as? [Any])?.first as? [String: Any])
      let finishReason = jsonString(first?["finishReason"])
      if ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].contains(finishReason) {
        throw StudioError("Gemini stopped generating (\(finishReason)).")
      }
      let outParts = ((first?["content"] as? [String: Any])?["parts"] as? [Any]) ?? []
      let outText = outParts.compactMap { item -> String? in
        guard let p = item as? [String: Any] else { return nil }
        if (p["thought"] as? Bool) == true { return nil }
        return p["text"] as? String
      }.joined()
      if outText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && finishReason == "MAX_TOKENS" {
        throw StudioError("Gemini hit the output token limit before producing code.")
      }
      return outText
    }
    guard isAllowedDirectEndpoint(endpoint) else { throw StudioError("Endpoint must be https:// or http://localhost") }
    if provider == "anthropic" {
      var headers = ["Content-Type": "application/json", "anthropic-version": "2023-06-01"]
      if !key.isEmpty { headers["x-api-key"] = key }
      var messages: [[String: Any]] = []
      for t in turns {
        var content: [[String: Any]] = []
        for p in t.parts {
          let blockType = p.mimeType == "application/pdf" ? "document" : "image"
          content.append(["type": blockType, "source": ["type": "base64", "media_type": p.mimeType, "data": p.base64]])
        }
        if !t.text.isEmpty { content.append(["type": "text", "text": t.text]) }
        messages.append(["role": t.role == "assistant" ? "assistant" : "user", "content": content])
      }
      let resolvedModel = model.isEmpty ? "claude-sonnet-4-20250514" : model
      let body: [String: Any] = [
        "model": resolvedModel,
        "max_tokens": resolveAnthropicMaxTokens(resolvedModel),
        "system": systemPrompt,
        "messages": messages,
      ]
      let (code, text) = try await httpRequest(method: "POST", urlStr: endpoint, headers: headers, body: try JSONSerialization.data(withJSONObject: body))
      guard (200..<300).contains(code) else { throw StudioError("Anthropic HTTP \(code): \(String(text.prefix(240)))") }
      let blocks = (parseJsonObject(text)?["content"] as? [Any]) ?? []
      return blocks.compactMap { ($0 as? [String: Any]).flatMap { ($0["type"] as? String) == "text" ? ($0["text"] as? String) : nil } }.joined()
    }
    var headers = ["Content-Type": "application/json"]
    if !key.isEmpty { headers["Authorization"] = "Bearer \(key)" }
    var messages: [[String: Any]] = [["role": "system", "content": systemPrompt]]
    for t in turns {
      let role = t.role == "assistant" ? "assistant" : "user"
      if t.parts.isEmpty {
        messages.append(["role": role, "content": t.text])
      } else {
        var content: [[String: Any]] = []
        if !t.text.isEmpty { content.append(["type": "text", "text": t.text]) }
        for p in t.parts {
          content.append(["type": "image_url", "image_url": ["url": "data:\(p.mimeType);base64,\(p.base64)"]])
        }
        messages.append(["role": role, "content": content])
      }
    }
    var body: [String: Any] = ["temperature": 0.2, "stream": false, "messages": messages]
    if !model.isEmpty { body["model"] = model }
    let (code, text) = try await httpRequest(method: "POST", urlStr: endpoint, headers: headers, body: try JSONSerialization.data(withJSONObject: body))
    guard (200..<300).contains(code) else { throw StudioError("LLM HTTP \(code): \(String(text.prefix(240)))") }
    let first = ((parseJsonObject(text)?["choices"] as? [Any])?.first as? [String: Any])
    return jsonString((first?["message"] as? [String: Any])?["content"])
  }
}
