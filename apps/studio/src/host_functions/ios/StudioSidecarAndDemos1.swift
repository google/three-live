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
  func loadDemoManifest() -> [DemoScene] {
    var parsed: [DemoScene] = []
    if let url = Bundle.main.url(forResource: "manifest", withExtension: "json", subdirectory: "scenes"),
      let data = try? Data(contentsOf: url),
      let raw = String(data: data, encoding: .utf8)
    {
      for item in parseJsonArray(raw) {
        guard let o = item as? [String: Any] else { continue }
        let id = jsonString(o["id"]).trimmingCharacters(in: .whitespacesAndNewlines)
        let file = jsonString(o["file"]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !file.isEmpty else { continue }
        let name = jsonString(o["name"], id)
        let desc = jsonString(o["description"])
        let thumb = jsonString(o["thumb"])
        let tag = jsonString(o["tag"])
        let aliases = ((o["aliases"] as? [Any]) ?? []).compactMap { $0 as? String }
        let featured = (o["featured"] as? Bool) ?? true
        parsed.append(
          DemoScene(
            id: id,
            file: file,
            thumb: thumb,
            tag: tag,
            name: name.isEmpty ? id : name,
            description: desc,
            aliases: aliases,
            featured: featured
          )
        )
      }
    }
    let list = parsed.isEmpty ? defaultDemoScenes : parsed
    lock.withLock { demoCatalog = list }
    return list
  }

  func resolveDemoThumbUrl(_ thumb: String) -> String {
    let trimmed = thumb.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return "" }
    let nsThumb = trimmed as NSString
    if let url = Bundle.main.url(
      forResource: nsThumb.deletingPathExtension,
      withExtension: nsThumb.pathExtension,
      subdirectory: "scenes"),
      let data = try? Data(contentsOf: url),
      !data.isEmpty
    {
      return "data:image/jpeg;base64," + data.base64EncodedString()
    }
    return publicScenesBaseUrl + encodePathSegment(trimmed)
  }

  func serializeDemos(_ demos: [DemoScene]) -> String {
    let arr: [[String: Any]] = demos.map { d in
      [
        "id": d.id,
        "file": d.file,
        "thumb": d.thumb,
        "thumbUrl": resolveDemoThumbUrl(d.thumb),
        "tag": d.tag,
        "name": d.name,
        "description": d.description,
        "aliases": d.aliases,
      ]
    }
    return stringifyJson(arr)
  }

  @discardableResult
  func loadDemoById(_ box: StoreBox, id: String) async -> Bool {
    let existing = lock.withLock { demoCatalog }
    let list = existing.isEmpty ? loadDemoManifest() : existing
    guard let preset = list.first(where: { $0.id == id || $0.aliases.contains(id) }) else {
      showToast(box, "Unknown demo \"\(id)\"")
      return false
    }
    guard let code = await readDemoSource(preset) else {
      showToast(box, "Failed to load \(preset.name)")
      return false
    }
    lock.withLock { scriptCompileStartedAt = Date().timeIntervalSince1970 }
    lock.withLock {
      queuedReplayPatchJsons.removeAll()
      activeBridgePendingPatchJsons.removeAll()
      lastViewerMood = ""
      loadedDemoId = preset.id
      loadedDemoSource = code
      activeModelConfigUrl = ""
      activeExplicitSidecar = nil
      activeSceneThreeLiveApplied = false
    }
    resetLocalVersions(box, kind: "code", code: code, summary: "Demo: \(preset.name)")
    applySelection(box, selections: [])
    let sameCode = readStr(box.store, "inlineCode", "") == code
    postState(box) { [self] s in
      resetViewState(s)
      clearCameraState(s)
      s.setState(key: "viewExposure", value: "1.15")
      s.setState(key: "viewExposureAuto", value: "false")
      s.setState(key: "viewExposureAttr", value: "1.15")
      s.setState(key: "viewExposureLabel", value: "1.15")
      s.setState(key: "viewToneMapping", value: "aces")
      s.setState(key: "modelUrl", value: "")
      s.setState(key: "inlineCode", value: sameCode ? "" : code)
      s.setState(key: "entryFile", value: preset.file)
      s.setState(key: "modelFile", value: "")
      s.setState(key: "modelBytesLabel", value: "")
      s.setState(key: "title", value: preset.name)
      s.setState(key: "subtitle", value: preset.description)
      s.setState(key: "activeDemoId", value: preset.id)
      s.setState(key: "hasModel", value: "true")
      s.setState(key: "files", value: "[]")
      s.setState(key: "refFiles", value: "[]")
      s.setState(key: "sourceFiles", value: "[]")
      s.setState(key: "exportsList", value: "[]")
      s.setState(key: "extraExportsList", value: "[]")
      s.setState(key: "primaryGlbExportUrl", value: "")
      s.setState(key: "primaryGlbSizeLabel", value: "")
      s.setState(key: "canShareLink", value: "true")
      s.setState(key: "isLoadingModel", value: "true")
      s.setState(key: "loadingLabel", value: "Loading \(preset.name)...")
      lock.withLock { explicitLayersFromBridge = false }
      applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
      s.setState(key: "hasChecks", value: "false")
      s.setState(key: "checksSummary", value: "")
      s.setState(key: "checksItems", value: "[]")
      s.setState(key: "hasSolar", value: "false")
      s.setState(key: "timeOfDayExpr", value: "")
      s.setState(key: "viewMood", value: "")
      s.setState(key: "hasWalkable", value: "false")
      s.setState(key: "hasBookmarks", value: "false")
      s.setState(key: "bookmarkNames", value: "[]")
      s.setState(key: "navigation", value: "orbit")
      s.setState(key: "activeBookmark", value: "")
      s.setState(key: "viewerBookmarkName", value: "")
      s.setState(key: "cameraLensShift", value: "0")
      s.setState(key: "hiddenMeshList", value: "[]")
      s.setState(key: "hiddenMeshesStr", value: "")
      updateBackendStatus(s)
    }
    if sameCode {
      try? await Task.sleep(nanoseconds: 16_000_000)
      postState(box) { s in s.setState(key: "inlineCode", value: code) }
    }
    showToast(box, "Loaded \(preset.name)")
    return true
  }

  func readDemoSource(_ preset: DemoScene) async -> String? {
    let nsFile = preset.file as NSString
    if let url = Bundle.main.url(
      forResource: nsFile.deletingPathExtension,
      withExtension: nsFile.pathExtension,
      subdirectory: "scenes"),
      let data = try? Data(contentsOf: url)
    {
      return String(decoding: data, as: UTF8.self)
    }
    let urlStr = publicScenesBaseUrl + encodePathSegment(preset.file)
    if let (status, body) = try? await httpRequest(method: "GET", urlStr: urlStr),
      (200..<300).contains(status)
    {
      return body
    }
    return nil
  }

  func pickPrimaryJsName(_ store: StateStore, names: [String]) -> String? {
    guard !names.isEmpty else { return nil }
    let cur = (readStr(store, "entryFile", "") as NSString).lastPathComponent.lowercased()
    if !cur.isEmpty, let hit = names.first(where: { $0.lowercased() == cur }) { return hit }
    for pref in ["scene.js", "index.js", "main.js", "scene.mjs", "index.mjs"] {
      if let hit = names.first(where: { $0.lowercased() == pref }) { return hit }
    }
    return names[0]
  }

  func deriveSidecarUrl(_ modelUrl: String) -> String? {
    let trimmed = modelUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, var comps = URLComponents(string: trimmed) else { return nil }
    let scheme = comps.scheme?.lowercased() ?? ""
    guard scheme == "http" || scheme == "https" else { return nil }
    let p = comps.percentEncodedPath
    let lower = p.lowercased()
    let suffixes = [".gltf", ".glb", ".mjs", ".js"]
    guard let matched = suffixes.first(where: { lower.hasSuffix($0) }) else { return nil }
    let stemEnd = p.index(p.endIndex, offsetBy: -matched.count)
    let stem = String(p[..<stemEnd])
    let lastSeg = stem.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? ""
    guard !lastSeg.isEmpty else { return nil }
    comps.percentEncodedPath = stem + ".studio.json"
    comps.percentEncodedQuery = nil
    comps.percentEncodedFragment = nil
    return comps.string
  }

  func sidecarFiniteNumber(_ any: Any?) -> Double? {
    guard let n = any as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    let d = n.doubleValue
    return d.isFinite ? d : nil
  }

  func sanitizeSidecarConfig(_ raw: [String: Any]?) -> [String: Any]? {
    guard let raw else { return nil }
    let forbidden: Set<String> = ["__proto__", "constructor", "prototype"]
    var out: [String: Any] = [:]
    if let t = (raw["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
      out["title"] = String(t.prefix(120))
    }
    if let s = (raw["subtitle"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
      out["subtitle"] = String(s.prefix(200))
    }
    if let rawCam = raw["camera"] as? [String: Any] {
      var cam: [String: String] = [:]
      for k in ["orbit", "target", "fieldOfView", "minFieldOfView", "maxFieldOfView", "minOrbit", "maxOrbit"] where !forbidden.contains(k) {
        if let v = (rawCam[k] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty {
          cam[k] = v
        }
      }
      if !cam.isEmpty { out["camera"] = cam }
    }
    if let rawViewer = raw["viewer"] as? [String: Any] {
      var viewer: [String: Any] = [:]
      let allowedAttrKeys = [
        "shadowMaps", "shadowIntensity", "shadowSoftness", "shadowMapSize",
        "ambientOcclusion", "ambientOcclusionIntensity", "ambientOcclusionRadius", "ambientOcclusionQuality",
        "screenSpaceContactShadows", "screenSpaceContactShadowDistance", "screenSpaceContactShadowIntensity",
        "bloomThreshold", "bloomRadius", "exposureMin", "exposureMax", "exposureSpeed", "daylightLamps", "sky", "skyClouds", "iblNeutrality",
        "fog", "mood", "quality", "maxActiveLocalLights", "maxLocalShadowLights",
        "autoOpenDoors", "dragLook", "hoverRing", "collision", "collisionMaxMeshTris",
        "interactDistance", "minFieldOfView", "maxFieldOfView",
      ]
      for k in allowedAttrKeys where !forbidden.contains(k) {
        guard let v = rawViewer[k] else { continue }
        if k == "exposureMin" || k == "exposureMax" || k == "exposureSpeed" {
          if let bv = sidecarFiniteNumber(v), bv > 0 { viewer[k] = bv }
          continue
        }
        if let str = v as? String {
          let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
          if !trimmed.isEmpty { viewer[k] = trimmed }
        } else if let n = v as? NSNumber {
          if CFGetTypeID(n) == CFBooleanGetTypeID() {
            viewer[k] = n.boolValue
          } else if n.doubleValue.isFinite {
            viewer[k] = n.doubleValue
          }
        }
      }
      if let r = (rawViewer["renderer"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
         r == "webgl2" || r == "webgpu" || r == "auto" {
        viewer["renderer"] = r
      }
      if let n = rawViewer["autoplay"] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() {
        viewer["autoplay"] = n.boolValue
      }
      if let exp = sidecarFiniteNumber(rawViewer["exposure"]) {
        viewer["exposure"] = max(0.0, exp)
      } else if let expStr = rawViewer["exposure"] as? String,
                expStr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "auto" {
        viewer["exposure"] = "auto"
      }
      if let tm = (rawViewer["toneMapping"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !tm.isEmpty {
        viewer["toneMapping"] = tm
      }
      if let bloom = sidecarFiniteNumber(rawViewer["bloom"]) {
        viewer["bloom"] = bloom
      }
      if let rawSolar = rawViewer["solar"] as? [String: Any] {
        var solar: [String: Double] = [:]
        for sk in ["latitude", "longitude", "northYawDeg"] where !forbidden.contains(sk) {
          if let sv = sidecarFiniteNumber(rawSolar[sk]) {
            solar[sk] = sv
          }
        }
        if !solar.isEmpty { viewer["solar"] = solar }
      }
      if !viewer.isEmpty { out["viewer"] = viewer }
    }
    return out.isEmpty ? nil : out
  }

  func fetchModelSidecarConfig(_ modelUrl: String, explicitConfigUrl: String? = nil) async -> [String: Any]? {
    let explicit = explicitConfigUrl?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let resolvedSidecarUrl: String?
    if !explicit.isEmpty {
      guard let u = URL(string: explicit), u.path.lowercased().hasSuffix(".json") else { return nil }
      resolvedSidecarUrl = explicit
    } else {
      resolvedSidecarUrl = deriveSidecarUrl(modelUrl)
    }
    guard let sidecarUrlStr = resolvedSidecarUrl,
          let url = URL(string: sidecarUrlStr),
          let scheme = url.scheme?.lowercased(),
          scheme == "https" || (scheme == "http" && isLoopbackUrl(sidecarUrlStr))
    else { return nil }
    let maxBytes = 64 * 1024
    var req = URLRequest(url: url)
    req.httpMethod = "GET"
    req.timeoutInterval = 8.0
    req.cachePolicy = isLoopbackUrl(sidecarUrlStr) ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy
    req.httpShouldHandleCookies = false
    do {
      let (data, response) = try await httpSession.data(for: req)
      guard let http = response as? HTTPURLResponse,
            (200..<300).contains(http.statusCode),
            http.expectedContentLength <= Int64(maxBytes),
            data.count <= maxBytes
      else { return nil }
      let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any]
      return sanitizeSidecarConfig(obj)
    } catch {
      return nil
    }
  }

  func resolveDefaultFovBounds(cam: [String: Any]?, viewer: [String: Any]?) -> (String, String) {
    func pick(_ key: String) -> String {
      let fromCam = jsonString(cam?[key]).trimmingCharacters(in: .whitespacesAndNewlines)
      if !fromCam.isEmpty { return fromCam }
      guard let raw = viewer?[key] else { return "" }
      if let s = raw as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
      if let n = sidecarFiniteNumber(raw) { return String(n) }
      return ""
    }
    return (pick("minFieldOfView"), pick("maxFieldOfView"))
  }

  func sanitizeSceneThreeLiveToSidecar(_ raw: [String: Any]?) -> [String: Any]? {
    guard let raw else { return nil }
    var adapted: [String: Any] = [:]
    if let t = raw["title"] { adapted["title"] = t }
    if let s = raw["subtitle"] { adapted["subtitle"] = s }
    if let v = raw["viewer"] { adapted["viewer"] = v }
    if let co = raw["cameraOptions"] as? [String: Any] {
      var cam: [String: Any] = [:]
      if let v = co["cameraOrbit"] { cam["orbit"] = v }
      if let v = co["cameraTarget"] { cam["target"] = v }
      if let v = co["fieldOfView"] { cam["fieldOfView"] = v }
      if let v = co["minFieldOfView"] { cam["minFieldOfView"] = v }
      if let v = co["maxFieldOfView"] { cam["maxFieldOfView"] = v }
      if let v = co["minCameraOrbit"] { cam["minOrbit"] = v }
      if let v = co["maxCameraOrbit"] { cam["maxOrbit"] = v }
      adapted["camera"] = cam
    }
    return sanitizeSidecarConfig(adapted)
  }

  func mergeSidecarOverGlbDefaults(_ glbDefaults: [String: Any]?, _ sidecar: [String: Any]?) -> [String: Any]? {
    guard let glbDefaults else { return sidecar }
    guard let sidecar else { return glbDefaults }
    var merged = glbDefaults
    if let t = sidecar["title"] { merged["title"] = t }
    if let s = sidecar["subtitle"] { merged["subtitle"] = s }
    if let sCam = sidecar["camera"] as? [String: String] {
      var gCam = (merged["camera"] as? [String: String]) ?? [:]
      for (k, v) in sCam { gCam[k] = v }
      merged["camera"] = gCam
    }
    if let sViewer = sidecar["viewer"] as? [String: Any] {
      var gViewer = (merged["viewer"] as? [String: Any]) ?? [:]
      for (k, v) in sViewer { gViewer[k] = v }
      merged["viewer"] = gViewer
    }
    return merged.isEmpty ? nil : merged
  }

  func readGlbUInt32LE(_ data: Data, _ offset: Int) -> Int {
    guard offset >= 0, offset + 4 <= data.count else { return 0 }
    return Int(data[offset])
      | (Int(data[offset + 1]) << 8)
      | (Int(data[offset + 2]) << 16)
      | (Int(data[offset + 3]) << 24)
  }

  func parseGlbThreeLiveFromHeaderData(_ data: Data) -> [String: Any]? {
    guard data.count >= 20 else { return nil }
    let magic = readGlbUInt32LE(data, 0)
    let chunkLen = readGlbUInt32LE(data, 12)
    let chunkType = readGlbUInt32LE(data, 16)
    let maxJsonBytes = 4 * 1024 * 1024
    guard magic == 0x46546C67, chunkType == 0x4E4F534A,
          chunkLen > 0, chunkLen <= maxJsonBytes,
          20 + chunkLen <= data.count
    else { return nil }
    let jsonData = data.subdata(in: 20..<(20 + chunkLen))
    guard let root = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any],
          let scenes = root["scenes"] as? [[String: Any]], !scenes.isEmpty
    else { return nil }
    let rawIdx = (root["scene"] as? Int) ?? 0
    let idx = (rawIdx >= 0 && rawIdx < scenes.count) ? rawIdx : 0
    guard let extras = scenes[idx]["extras"] as? [String: Any],
          let tl = extras["threeLive"] as? [String: Any]
    else { return nil }
    return sanitizeSceneThreeLiveToSidecar(tl)
  }

  func readGlbThreeLiveFromFileUri(_ uriStr: String) -> [String: Any]? {
    guard let url = URL(string: uriStr), url.isFileURL else { return nil }
    guard let fh = try? FileHandle(forReadingFrom: url) else { return nil }
    defer { try? fh.close() }
    guard let header = try? fh.read(upToCount: 20), header.count == 20 else { return nil }
    let magic = readGlbUInt32LE(header, 0)
    let chunkLen = readGlbUInt32LE(header, 12)
    let chunkType = readGlbUInt32LE(header, 16)
    let maxJsonBytes = 4 * 1024 * 1024
    guard magic == 0x46546C67, chunkType == 0x4E4F534A, chunkLen > 0, chunkLen <= maxJsonBytes else {
      return nil
    }
    guard let body = try? fh.read(upToCount: chunkLen), body.count == chunkLen else { return nil }
    var combined = header
    combined.append(body)
    return parseGlbThreeLiveFromHeaderData(combined)
  }

  func readGlbThreeLiveFromUrl(_ urlStr: String) async -> [String: Any]? {
    guard let url = URL(string: urlStr),
          let scheme = url.scheme?.lowercased(),
          scheme == "https" || (scheme == "http" && isLoopbackUrl(urlStr))
    else { return nil }
    let maxJsonBytes = 4 * 1024 * 1024
    let initialEnd = 262_143
    func fetchRange(_ endByte: Int) async -> Data? {
      var req = URLRequest(url: url)
      req.httpMethod = "GET"
      req.timeoutInterval = 8.0
      req.cachePolicy = isLoopbackUrl(urlStr) ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy
      req.httpShouldHandleCookies = false
      req.setValue("bytes=0-\(endByte)", forHTTPHeaderField: "Range")
      guard let (data, response) = try? await httpSession.data(for: req),
            let http = response as? HTTPURLResponse,
            http.statusCode == 206 || (http.statusCode == 200 && data.count <= 20 + maxJsonBytes)
      else { return nil }
      return data
    }
    guard let first = await fetchRange(initialEnd), first.count >= 20 else { return nil }
    if let parsed = parseGlbThreeLiveFromHeaderData(first) { return parsed }
    let magic = readGlbUInt32LE(first, 0)
    let chunkLen = readGlbUInt32LE(first, 12)
    let chunkType = readGlbUInt32LE(first, 16)
    guard magic == 0x46546C67, chunkType == 0x4E4F534A,
          chunkLen > first.count - 20, chunkLen <= maxJsonBytes
    else { return nil }
    guard let full = await fetchRange(20 + chunkLen - 1) else { return nil }
    return parseGlbThreeLiveFromHeaderData(full)
  }

  func applySidecarState(_ s: StateStore, sidecar: [String: Any]?) {
    guard let sidecar else { return }
    let scTitle = jsonString(sidecar["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
    if !scTitle.isEmpty { s.setState(key: "title", value: scTitle) }
    let scSub = jsonString(sidecar["subtitle"]).trimmingCharacters(in: .whitespacesAndNewlines)
    if !scSub.isEmpty { s.setState(key: "subtitle", value: scSub) }
    let cam = sidecar["camera"] as? [String: String]
    let viewer = sidecar["viewer"] as? [String: Any]
    let (minFov, maxFov) = resolveDefaultFovBounds(cam: cam, viewer: viewer)
    if !minFov.isEmpty {
      s.setState(key: "defaultMinFieldOfView", value: minFov)
      s.setState(key: "minFieldOfView", value: minFov)
    }
    if !maxFov.isEmpty {
      s.setState(key: "defaultMaxFieldOfView", value: maxFov)
      s.setState(key: "maxFieldOfView", value: maxFov)
    }
    if let cam {
      let orbit = cam["orbit"] ?? ""
      let target = cam["target"] ?? ""
      let fov = cam["fieldOfView"] ?? ""
      let minOrbit = cam["minOrbit"] ?? ""
      let maxOrbit = cam["maxOrbit"] ?? ""
      if !orbit.isEmpty {
        s.setState(key: "defaultCameraOrbit", value: orbit)
        s.setState(key: "pinnedCameraOrbit", value: orbit)
      }
      if !target.isEmpty {
        lock.withLock {
          sceneDefaultTarget = target
          lastCameraTarget = target
          lastWalkPitchDeg = .nan
        }
        s.setState(key: "defaultCameraTarget", value: target)
        s.setState(key: "pinnedCameraTarget", value: target)
      }
      if !fov.isEmpty {
        s.setState(key: "defaultFieldOfView", value: fov)
        s.setState(key: "fieldOfView", value: fov)
      }
      if !minOrbit.isEmpty { s.setState(key: "minCameraOrbit", value: minOrbit) }
      if !maxOrbit.isEmpty { s.setState(key: "maxCameraOrbit", value: maxOrbit) }
    }
    if let viewer {
      applyViewerExposure(s, viewer: viewer)
      let tm = jsonString(viewer["toneMapping"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if tm == "neutral" || tm == "aces" || tm == "agx" || tm == "reinhard" {
        s.setState(key: "viewToneMapping", value: tm)
      }
      if let bloom = sidecarFiniteNumber(viewer["bloom"]), bloom >= 0 {
        s.setState(key: "viewBloom", value: String(bloom))
        s.setState(key: "viewBloomLabel", value: String(format: "%.2f", locale: posixLocale, bloom))
      }
      let mood = jsonString(viewer["mood"]).trimmingCharacters(in: .whitespacesAndNewlines)
      if !mood.isEmpty {
        lock.withLock { lastViewerMood = mood }
        s.setState(key: "viewMood", value: mood)
      }
      applyViewerAmbientOcclusion(s, viewer: viewer)
      if let solar = viewer["solar"] as? [String: Double] {
        if let lat = solar["latitude"] {
          lock.withLock { lastViewerSolar = solar }
          s.setState(key: "solarLatitude", value: String(lat))
        }
        if let lon = solar["longitude"] { s.setState(key: "solarLongitude", value: String(lon)) }
        if let yaw = solar["northYawDeg"] { s.setState(key: "northYaw", value: String(yaw)) }
      }
    }
  }

  func openLocalScriptFile(
    _ box: StoreBox, name: String, text: String, summary: String, silentLoading: Bool,
    sidecar: [String: Any]? = nil
  ) {
    lock.withLock {
      loadedDemoId = ""
      loadedDemoSource = ""
      activeModelConfigUrl = ""
      lastViewerMood = ""
      activeExplicitSidecar = sidecar
      activeSceneThreeLiveApplied = false
      scriptCompileStartedAt = Date().timeIntervalSince1970
    }
    resetLocalVersions(box, kind: "code", code: text, summary: summary)
    applySelection(box, selections: [])
    let title = (sidecar?["title"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      ?? stripExtension(name, suffixes: [".mjs", ".js"])
    let subtitle = (sidecar?["subtitle"] as? String) ?? ""
    let same = readStr(box.store, "inlineCode", "") == text
    postState(box) { [self] s in
      resetViewState(s)
      clearCameraState(s)
      s.setState(key: "viewMood", value: "")
      s.setState(key: "timeOfDayExpr", value: "")
      applySidecarState(s, sidecar: sidecar)
      s.setState(key: "modelUrl", value: "")
      s.setState(key: "inlineCode", value: same ? "" : text)
      s.setState(key: "entryFile", value: name)
      s.setState(key: "modelFile", value: "")
      s.setState(key: "modelBytesLabel", value: "")
      s.setState(key: "compileMsLabel", value: "")
      s.setState(key: "title", value: title)
      s.setState(key: "subtitle", value: subtitle)
      s.setState(key: "activeDemoId", value: "")
      s.setState(key: "hasModel", value: "true")
      s.setState(key: "files", value: "[]")
      s.setState(key: "refFiles", value: "[]")
      s.setState(key: "sourceFiles", value: "[]")
      s.setState(key: "exportsList", value: "[]")
      s.setState(key: "extraExportsList", value: "[]")
      s.setState(key: "primaryGlbExportUrl", value: "")
      s.setState(key: "primaryGlbSizeLabel", value: "")
      s.setState(key: "canShareLink", value: "true")
      lock.withLock { explicitLayersFromBridge = false }
      applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
      s.setState(key: "hasChecks", value: "false")
      s.setState(key: "checksSummary", value: "")
      s.setState(key: "checksItems", value: "[]")
      s.setState(key: "hasSolar", value: "false")
      s.setState(key: "hasWalkable", value: "false")
      s.setState(key: "hasBookmarks", value: "false")
      s.setState(key: "bookmarkNames", value: "[]")
      s.setState(key: "navigation", value: "orbit")
      s.setState(key: "activeBookmark", value: "")
      s.setState(key: "viewerBookmarkName", value: "")
      s.setState(key: "cameraLensShift", value: "0")
      s.setState(key: "hiddenMeshList", value: "[]")
      s.setState(key: "hiddenMeshesStr", value: "")
      if !silentLoading {
        s.setState(key: "isLoadingModel", value: "true")
        s.setState(key: "loadingLabel", value: "Compiling \(name)...")
      }
      updateBackendStatus(s)
    }
    if same {
      Task {
        try? await Task.sleep(nanoseconds: 16_000_000)
        self.postState(box) { s in s.setState(key: "inlineCode", value: text) }
      }
    }
  }

  func openLocalModelFile(
    _ box: StoreBox, uriStr: String, name: String, sizeLabel: String, silentLoading: Bool,
    sidecar: [String: Any]? = nil, configUrl: String = ""
  ) {
    let trimmedCfg = configUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    lock.withLock {
      loadedDemoId = ""
      loadedDemoSource = ""
      activeModelConfigUrl = isShareableRemoteModelUrl(trimmedCfg) ? trimmedCfg : ""
      lastViewerMood = ""
      activeExplicitSidecar = sidecar
      activeSceneThreeLiveApplied = false
      scriptCompileStartedAt = 0
    }
    resetLocalVersions(box, kind: "patch", code: nil, summary: "Initial model")
    applySelection(box, selections: [])
    let effectiveSidecar: [String: Any]? = uriStr.lowercased().hasPrefix("file://")
      ? mergeSidecarOverGlbDefaults(readGlbThreeLiveFromFileUri(uriStr), sidecar)
      : sidecar
    let title = (effectiveSidecar?["title"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      ?? stripExtension(name, suffixes: [".gltf", ".glb"])
    let subtitle = (effectiveSidecar?["subtitle"] as? String) ?? ""
    postState(box) { [self] s in
      resetViewState(s)
      clearCameraState(s)
      s.setState(key: "viewMood", value: "")
      s.setState(key: "timeOfDayExpr", value: "")
      applySidecarState(s, sidecar: effectiveSidecar)
      s.setState(key: "inlineCode", value: "")
      s.setState(key: "modelUrl", value: uriStr)
      s.setState(key: "entryFile", value: "")
      s.setState(key: "modelFile", value: name)
      s.setState(key: "modelBytesLabel", value: sizeLabel)
      s.setState(key: "compileMsLabel", value: "")
      s.setState(key: "title", value: title)
      s.setState(key: "subtitle", value: subtitle)
      s.setState(key: "activeDemoId", value: "")
      s.setState(key: "hasModel", value: "true")
      s.setState(key: "files", value: "[]")
      s.setState(key: "refFiles", value: "[]")
      s.setState(key: "sourceFiles", value: "[]")
      s.setState(key: "exportsList", value: "[]")
      s.setState(key: "extraExportsList", value: "[]")
      s.setState(key: "primaryGlbExportUrl", value: "")
      s.setState(key: "primaryGlbSizeLabel", value: sizeLabel)
      s.setState(key: "canShareLink", value: isShareableRemoteModelUrl(uriStr) ? "true" : "false")
      lock.withLock { explicitLayersFromBridge = false }
      applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
      s.setState(key: "hasChecks", value: "false")
      s.setState(key: "checksSummary", value: "")
      s.setState(key: "checksItems", value: "[]")
      s.setState(key: "hasSolar", value: "false")
      s.setState(key: "hasWalkable", value: "false")
      s.setState(key: "hasBookmarks", value: "false")
      s.setState(key: "bookmarkNames", value: "[]")
      s.setState(key: "navigation", value: "orbit")
      s.setState(key: "activeBookmark", value: "")
      s.setState(key: "viewerBookmarkName", value: "")
      s.setState(key: "cameraLensShift", value: "0")
      s.setState(key: "hiddenMeshList", value: "[]")
      s.setState(key: "hiddenMeshesStr", value: "")
      if !silentLoading {
        s.setState(key: "isLoadingModel", value: "true")
        s.setState(key: "loadingLabel", value: "Loading \(name)...")
      }
      updateBackendStatus(s)
    }
  }
}
