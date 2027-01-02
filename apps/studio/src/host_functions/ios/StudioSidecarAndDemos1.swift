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
        let recording = jsonString(o["recording"]).trimmingCharacters(in: .whitespacesAndNewlines)
        let camDict = o["camera"] as? [String: Any]
        let cameraOrbit = jsonString(camDict?["orbit"]).trimmingCharacters(in: .whitespacesAndNewlines)
        let cameraTarget = jsonString(camDict?["target"]).trimmingCharacters(in: .whitespacesAndNewlines)
        parsed.append(
          DemoScene(
            id: id,
            file: file,
            thumb: thumb,
            tag: tag,
            name: name.isEmpty ? id : name,
            description: desc,
            aliases: aliases,
            featured: featured,
            recording: recording,
            cameraOrbit: cameraOrbit,
            cameraTarget: cameraTarget,
            autoplay: (o["autoplay"] as? Bool) ?? false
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
      var obj: [String: Any] = [
        "id": d.id,
        "file": d.file,
        "thumb": d.thumb,
        "thumbUrl": resolveDemoThumbUrl(d.thumb),
        "tag": d.tag,
        "name": d.name,
        "description": d.description,
        "aliases": d.aliases,
      ]
      if !d.recording.isEmpty { obj["recording"] = d.recording }
      if d.autoplay { obj["autoplay"] = true }
      if let cam = demoCameraDict(d) { obj["camera"] = cam }
      return obj
    }
    return stringifyJson(arr)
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
    if let url = URL(string: urlStr),
      let (data, response) = try? await httpSession.data(from: url),
      let http = response as? HTTPURLResponse,
      (200..<300).contains(http.statusCode)
    {
      return String(decoding: data, as: UTF8.self)
    }
    return nil
  }

  func sidecarFiniteNumber(_ any: Any?) -> Double? {
    guard let n = any as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    let d = n.doubleValue
    return d.isFinite ? d : nil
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
    return tl
  }

  func parseGlbXrTraits(from data: Data) -> [String: Int]? {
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
          let nodes = root["nodes"] as? [[String: Any]]
    else { return nil }
    var physicsDynamic = 0
    var physicsStatic = 0
    var grab = 0
    var scale = 0
    var passThrough = 0
    var noCollider = 0
    var triggers = 0
    func isTruthy(_ v: Any?) -> Bool {
      guard let v else { return false }
      if let b = v as? Bool { return b }
      if let n = v as? NSNumber { return n.doubleValue != 0 }
      if let s = v as? String { return !s.isEmpty }
      return !(v is NSNull)
    }
    for node in nodes {
      guard let extras = node["extras"] as? [String: Any],
            let xr = extras["xr"] as? [String: Any]
      else { continue }
      let phys: String
      if let p = xr["physics"] as? String {
        phys = p
      } else if let p = xr["physics"] as? [String: Any], let t = p["type"] as? String {
        phys = t
      } else {
        phys = ""
      }
      if phys == "dynamic" { physicsDynamic += 1 }
      else if phys == "static" || phys == "kinematic" { physicsStatic += 1 }
      if isTruthy(xr["grab"]) { grab += 1 }
      if isTruthy(xr["scale"]) { scale += 1 }
      if (xr["pointerEvents"] as? String) == "none" { passThrough += 1 }
      if let col = xr["collider"] as? Bool, !col { noCollider += 1 }
      if isTruthy(xr["onSelect"]) || isTruthy(xr["onTap"]) || isTruthy(xr["onHover"])
        || isTruthy(xr["onGrab"]) || isTruthy(xr["onRelease"]) || isTruthy(xr["triggers"])
        || isTruthy(xr["behaviors"])
      {
        triggers += 1
      }
    }
    return [
      "physicsDynamic": physicsDynamic,
      "physicsStatic": physicsStatic,
      "grab": grab,
      "scale": scale,
      "passThrough": passThrough,
      "noCollider": noCollider,
      "triggers": triggers,
    ]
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

  func readGlbThreeLiveJsonFromUrl(_ urlStr: String) async -> String? {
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
    if let parsed = parseGlbThreeLiveFromHeaderData(first) { return stringifyJson(parsed) }
    let magic = readGlbUInt32LE(first, 0)
    let chunkLen = readGlbUInt32LE(first, 12)
    let chunkType = readGlbUInt32LE(first, 16)
    guard magic == 0x46546C67, chunkType == 0x4E4F534A,
          chunkLen > first.count - 20, chunkLen <= maxJsonBytes
    else { return nil }
    guard let full = await fetchRange(20 + chunkLen - 1),
          let parsed = parseGlbThreeLiveFromHeaderData(full)
    else { return nil }
    return stringifyJson(parsed)
  }

  func applySidecarState(_ s: StateStore, sidecar: [String: Any]?) {
    guard let sidecar else { return }
    let scTitle = jsonString(sidecar["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
    if !scTitle.isEmpty { s.setState(key: "title", value: scTitle) }
    let scSub = jsonString(sidecar["subtitle"]).trimmingCharacters(in: .whitespacesAndNewlines)
    if !scSub.isEmpty { s.setState(key: "subtitle", value: scSub) }
    let cam = sidecar["camera"] as? [String: Any]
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
      let orbit = jsonString(cam["orbit"])
      let target = jsonString(cam["target"])
      let fov = jsonString(cam["fieldOfView"])
      let minOrbit = jsonString(cam["minOrbit"])
      let maxOrbit = jsonString(cam["maxOrbit"])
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
      let envImg = jsonString(viewer["environmentImage"]).trimmingCharacters(in: .whitespacesAndNewlines)
      if !envImg.isEmpty { s.setState(key: "viewEnvironmentImage", value: envImg) }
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
      let dlRaw = jsonString(viewer["daylightLamps"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      s.setState(
        key: "viewDaylightLamps",
        value: (dlRaw == "auto" || dlRaw == "all-punctual" || dlRaw == "on" || dlRaw == "off") ? dlRaw : "")
      if let ml = sidecarFiniteNumber(viewer["maxActiveLocalLights"]), ml >= 0 {
        s.setState(key: "viewMaxActiveLocalLights", value: String(Int(ml.rounded())))
      } else {
        s.setState(key: "viewMaxActiveLocalLights", value: "")
      }
      if let ms = sidecarFiniteNumber(viewer["maxLocalShadowLights"]), ms >= 0 {
        s.setState(key: "viewMaxLocalShadowLights", value: String(Int(ms.rounded())))
      } else {
        s.setState(key: "viewMaxLocalShadowLights", value: "")
      }
      if let solar = viewer["solar"] as? [String: Any], !solar.isEmpty {
        lock.withLock { lastViewerSolar = solar }
        if let lat = sidecarFiniteNumber(solar["latitude"]) {
          s.setState(key: "solarLatitude", value: String(lat))
        } else {
          s.setState(key: "solarLatitude", value: "")
        }
        if let lon = sidecarFiniteNumber(solar["longitude"]) {
          s.setState(key: "solarLongitude", value: String(lon))
        } else {
          s.setState(key: "solarLongitude", value: "")
        }
        if let yaw = sidecarFiniteNumber(solar["northYawDeg"]) {
          s.setState(key: "northYaw", value: String(yaw))
        } else {
          s.setState(key: "northYaw", value: "")
        }
      }
    }
  }

  func openLocalScriptFile(
    _ box: StoreBox, name: String, text: String, summary: String, silentLoading: Bool,
    sidecar: [String: Any]? = nil,
    titleOverride: String = "",
    subtitleOverride: String = "",
    demoId: String = "",
    viewerConfig: [String: Any]? = nil,
    fromController: Bool = false,
    onDone: (@Sendable () -> Void)? = nil
  ) {
    let effectiveSidecar: [String: Any]?
    if let sidecar {
      effectiveSidecar = sidecar
    } else if let viewerConfig {
      effectiveSidecar = ["viewer": viewerConfig]
    } else {
      effectiveSidecar = nil
    }
    let effectiveSidecarJson = effectiveSidecar.map { stringifyJson($0) }
    let effectiveViewerJson = (effectiveSidecar?["viewer"] as? [String: Any]).map { stringifyJson($0) }
    let hasSolarCfg = ((effectiveSidecar?["viewer"] as? [String: Any])?["solar"] as? [String: Any]).map { !$0.isEmpty } ?? false
    lock.withLock {
      loadedDemoId = demoId
      loadedDemoSource = demoId.isEmpty ? "" : text
      activeDirectSource = text
      activeModelConfigUrl = ""
      lastViewerMood = ""
      lastViewerConfigJson = effectiveViewerJson
      activeExplicitSidecar = sidecar
      activeSceneThreeLiveApplied = false
      hostOpenedScene = !fromController
      userTouchedMood = false
      userTouchedView = false
      pendingRawGlbThreeLiveJson = nil
      if !demoId.isEmpty {
        queuedReplayPatchJsons.removeAll()
        activeBridgePendingPatchJsons.removeAll()
      }
      scriptCompileStartedAt = Date().timeIntervalSince1970
    }
    resetLocalVersions(box, kind: "code", code: text, summary: summary)
    applySelection(box, selections: [])
    let titleTrim = titleOverride.trimmingCharacters(in: .whitespacesAndNewlines)
    let title = !titleTrim.isEmpty
      ? titleTrim
      : (sidecar?["title"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        ?? stripExtension(name, suffixes: [".mjs", ".js"])
    let subtitleTrim = subtitleOverride.trimmingCharacters(in: .whitespacesAndNewlines)
    let subtitle = !subtitleTrim.isEmpty ? subtitleTrim : ((sidecar?["subtitle"] as? String) ?? "")
    let same = readStr(box.store, "inlineCode", "") == text
    postState(box) { [self] s in
      resetViewState(s)
      clearCameraState(s)
      s.setState(key: "viewMood", value: "")
      s.setState(key: "timeOfDayExpr", value: "")
      if !hasSolarCfg {
        s.setState(key: "solarLatitude", value: "")
        s.setState(key: "solarLongitude", value: "")
        s.setState(key: "northYaw", value: "")
      }
      applySidecarState(s, sidecar: effectiveSidecarJson.flatMap { parseJsonObject($0) })
      s.setState(key: "modelUrl", value: "")
      s.setState(key: "inlineCode", value: same ? "" : text)
      s.setState(key: "entryFile", value: name)
      s.setState(key: "modelFile", value: "")
      s.setState(key: "modelBytesLabel", value: "")
      s.setState(key: "compileMsLabel", value: "")
      s.setState(key: "title", value: title)
      s.setState(key: "subtitle", value: subtitle)
      s.setState(key: "activeDemoId", value: demoId)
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
        s.setState(
          key: "loadingLabel",
          value: demoId.isEmpty ? "Preparing \(name)…" : "Loading \(title)…")
      }
      emitHostEvent(["type": "updateBackend"], store: s)
      onDone?()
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
    sidecar: [String: Any]? = nil,
    explicitSidecar: [String: Any]? = nil,
    configUrl: String = "",
    demoId: String = "",
    fromController: Bool = false,
    onDone: (@Sendable () -> Void)? = nil
  ) {
    let trimmedCfg = configUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    let trimmedDemo = demoId.trimmingCharacters(in: .whitespacesAndNewlines)
    let rawGlbJson: String? =
      uriStr.lowercased().hasPrefix("file://")
      ? readGlbThreeLiveFromFileUri(uriStr).map { stringifyJson($0) }
      : nil
    let storedExplicit = fromController ? explicitSidecar : sidecar
    let sidecarJson = sidecar.map { stringifyJson($0) }
    let sidecarViewerJson = (sidecar?["viewer"] as? [String: Any]).map { stringifyJson($0) }
    let hasSolarCfg = ((sidecar?["viewer"] as? [String: Any])?["solar"] as? [String: Any]).map { !$0.isEmpty } ?? false
    lock.withLock {
      loadedDemoId = trimmedDemo
      loadedDemoSource = ""
      activeDirectSource = ""
      queuedReplayPatchJsons.removeAll()
      activeBridgePendingPatchJsons.removeAll()
      activeModelConfigUrl = isShareableRemoteModelUrl(trimmedCfg) ? trimmedCfg : ""
      lastViewerMood = ""
      lastViewerConfigJson = sidecarViewerJson
      activeExplicitSidecar = storedExplicit
      activeSceneThreeLiveApplied = false
      hostOpenedScene = !fromController
      userTouchedMood = false
      userTouchedView = false
      pendingRawGlbThreeLiveJson = rawGlbJson
      scriptCompileStartedAt = 0
    }
    resetLocalVersions(box, kind: "patch", code: nil, summary: "Initial model")
    applySelection(box, selections: [])
    let title = (sidecar?["title"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      ?? stripExtension(name, suffixes: [".gltf", ".glb"])
    let subtitle = (sidecar?["subtitle"] as? String) ?? ""
    postState(box) { [self] s in
      resetViewState(s)
      clearCameraState(s)
      s.setState(key: "viewMood", value: "")
      s.setState(key: "timeOfDayExpr", value: "")
      if !hasSolarCfg {
        s.setState(key: "solarLatitude", value: "")
        s.setState(key: "solarLongitude", value: "")
        s.setState(key: "northYaw", value: "")
      }
      applySidecarState(s, sidecar: sidecarJson.flatMap { parseJsonObject($0) })
      s.setState(key: "inlineCode", value: "")
      s.setState(key: "modelUrl", value: uriStr)
      s.setState(key: "entryFile", value: "")
      s.setState(key: "modelFile", value: name)
      s.setState(key: "modelBytesLabel", value: sizeLabel)
      s.setState(key: "compileMsLabel", value: "")
      s.setState(key: "title", value: title)
      s.setState(key: "subtitle", value: subtitle)
      s.setState(key: "activeDemoId", value: trimmedDemo)
      s.setState(key: "hasModel", value: "true")
      s.setState(key: "files", value: "[]")
      s.setState(key: "refFiles", value: "[]")
      s.setState(key: "sourceFiles", value: "[]")
      s.setState(key: "exportsList", value: "[]")
      s.setState(key: "extraExportsList", value: "[]")
      s.setState(key: "primaryGlbExportUrl", value: "")
      s.setState(key: "primaryGlbSizeLabel", value: sizeLabel)
      s.setState(
        key: "canShareLink",
        value: (!trimmedDemo.isEmpty || isShareableRemoteModelUrl(uriStr)) ? "true" : "false")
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
        s.setState(key: "loadingLabel", value: "Loading \(title)…")
      }
      emitHostEvent(["type": "updateBackend"], store: s)
      onDone?()
    }
  }
}
