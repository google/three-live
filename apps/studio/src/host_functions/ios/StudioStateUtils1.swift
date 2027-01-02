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

extension StudioHostRuntime {
  func prefString(_ key: String, _ fallback: String) -> String {
    defaults.string(forKey: key) ?? fallback
  }

  func readApiKey() -> String {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: keychainApiKeyAccount,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecSuccess, let data = item as? Data,
      let str = String(data: data, encoding: .utf8)
    {
      lock.withLock { inMemoryApiKey = str }
      return str
    }
    return lock.withLock { inMemoryApiKey }
  }

  func saveApiKey(_ key: String) {
    lock.withLock { inMemoryApiKey = key }
    let baseQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: keychainApiKeyAccount,
    ]
    SecItemDelete(baseQuery as CFDictionary)
    guard !key.isEmpty, let data = key.data(using: .utf8) else { return }
    var addQuery = baseQuery
    addQuery[kSecValueData as String] = data
    addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    _ = SecItemAdd(addQuery as CFDictionary, nil)
  }

  func readPhotoApiKey() -> String {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: keychainPhotoApiKeyAccount,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecSuccess, let data = item as? Data,
      let str = String(data: data, encoding: .utf8)
    {
      lock.withLock { inMemoryPhotoApiKey = str }
      return str
    }
    return lock.withLock { inMemoryPhotoApiKey }
  }

  func savePhotoApiKey(_ key: String) {
    lock.withLock { inMemoryPhotoApiKey = key }
    let baseQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: keychainPhotoApiKeyAccount,
    ]
    SecItemDelete(baseQuery as CFDictionary)
    guard !key.isEmpty, let data = key.data(using: .utf8) else { return }
    var addQuery = baseQuery
    addQuery[kSecValueData as String] = data
    addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    _ = SecItemAdd(addQuery as CFDictionary, nil)
  }

  func postState(_ box: StoreBox, _ block: @escaping @Sendable (StateStore) -> Void) {
    if Thread.isMainThread {
      block(box.store)
      NotificationCenter.default.post(name: RuntimeEnv.stateStorePatchTrigger, object: nil)
    } else {
      DispatchQueue.main.async {
        block(box.store)
        NotificationCenter.default.post(name: RuntimeEnv.stateStorePatchTrigger, object: nil)
      }
    }
  }

  func postStateAsync(_ box: StoreBox, _ block: @escaping @Sendable (StateStore) -> Void) async {
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
      DispatchQueue.main.async {
        block(box.store)
        NotificationCenter.default.post(name: RuntimeEnv.stateStorePatchTrigger, object: nil)
        cont.resume()
      }
    }
  }

  func readStr(_ store: StateStore, _ key: String, _ fallback: String) -> String {
    store.getState(key: key) ?? fallback
  }

  func readBool(_ store: StateStore, _ key: String, _ fallback: Bool) -> Bool {
    switch store.getState(key: key)?.lowercased() {
    case "true", "1": return true
    case "false", "0": return false
    default: return fallback
    }
  }

  func readInt(_ store: StateStore, _ key: String, _ fallback: Int) -> Int {
    parseArgInt(store.getState(key: key)) ?? fallback
  }

  func parseArgBool(_ raw: String?) -> Bool {
    guard let r = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else { return false }
    return r == "true" || r == "1"
  }

  func parseArgInt(_ raw: String?) -> Int? {
    guard let r = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !r.isEmpty else { return nil }
    if let i = Int(r) { return i }
    if let d = Double(r), d.isFinite { return Int(d) }
    return nil
  }

  func jsonBool(_ any: Any?) -> Bool {
    if let num = any as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() { return num.boolValue }
    if let b = any as? Bool { return b }
    if let s = any as? String { return parseArgBool(s) }
    return false
  }

  func jsonInt(_ any: Any?, _ fallback: Int = 0) -> Int {
    if let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() { return num.intValue }
    if let s = any as? String, let i = parseArgInt(s) { return i }
    return fallback
  }

  func jsonString(_ any: Any?, _ fallback: String = "") -> String {
    (any as? String) ?? fallback
  }

  func parseJsonObject(_ raw: String) -> [String: Any]? {
    guard let data = raw.data(using: .utf8),
      let obj = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any]
    else { return nil }
    return obj
  }

  func parseJsonArray(_ raw: String) -> [Any] {
    guard let data = raw.data(using: .utf8),
      let arr = try? JSONSerialization.jsonObject(with: data, options: []) as? [Any]
    else { return [] }
    return arr
  }

  func stringifyJson(_ obj: Any) -> String {
    guard JSONSerialization.isValidJSONObject(obj),
      let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
      let str = String(data: data, encoding: .utf8)
    else {
      return obj is [Any] ? "[]" : "{}"
    }
    return str
  }

  func toastDurationSeconds(_ msg: String) -> Double {
    let trimmed = msg.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return 0.0 }
    let words = trimmed.split(whereSeparator: { $0.isWhitespace }).count
    return min(10.0, max(3.6, 2.2 + Double(words) * 0.38))
  }

  func showToast(_ box: StoreBox, _ msg: String) {
    DispatchQueue.main.async { [self] in
      let prev = lock.withLock { () -> DispatchWorkItem? in
        let old = toastWorkItem
        toastWorkItem = nil
        return old
      }
      prev?.cancel()
      box.store.setState(key: "toastMessage", value: msg)
      NotificationCenter.default.post(name: RuntimeEnv.stateStorePatchTrigger, object: nil)
      if !msg.isEmpty {
        let item = DispatchWorkItem { [self] in
          if readStr(box.store, "toastMessage", "") == msg {
            box.store.setState(key: "toastMessage", value: "")
            NotificationCenter.default.post(name: RuntimeEnv.stateStorePatchTrigger, object: nil)
          }
        }
        lock.withLock { toastWorkItem = item }
        DispatchQueue.main.asyncAfter(deadline: .now() + toastDurationSeconds(msg), execute: item)
      }
    }
  }

  func encodePathSegment(_ seg: String) -> String {
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/")
    return seg.addingPercentEncoding(withAllowedCharacters: allowed) ?? seg
  }

  func isLoopbackUrl(_ raw: String) -> Bool {
    guard let comps = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
      let h = comps.host?.lowercased()
    else { return false }
    return h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "[::1]" || h.hasSuffix(".localhost")
  }

  func isShareableRemoteModelUrl(_ raw: String) -> Bool {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let comps = URLComponents(string: trimmed),
      let scheme = comps.scheme?.lowercased()
    else { return false }
    return scheme == "https" && !isLoopbackUrl(trimmed)
  }

  func isBridgeProjectActive(_ store: StateStore) -> Bool {
    readBool(store, "bridgeConnected", false)
      && readStr(store, "activeDemoId", "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && !lock.withLock { localOverrideSession }
  }

  func applySelection(_ box: StoreBox, selections: [[String: Any]]) {
    var names: [String] = []
    for item in selections {
      guard let raw = item["mesh"] as? String else { continue }
      let m = String(raw.prefix(200))
      if !m.isEmpty && !names.contains(m) { names.append(m) }
      if names.count >= maxSelectedMeshes { break }
    }
    let encoded: String
    if names.isEmpty {
      encoded = ""
    } else if names.count == 1 && !names[0].trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("[") {
      encoded = names[0]
    } else {
      encoded = stringifyJson(names)
    }
    let selectionsJson = stringifyJson(selections)
    postState(box) { s in
      s.setState(key: "selections", value: selectionsJson)
      s.setState(key: "selectedMeshes", value: encoded)
    }
    emitHostEvent(["type": "syncBridgeContext"], store: box.store)
  }

  func applyLayerState(
    _ s: StateStore, layers: [String], hidden: [String], solo: String, filter: String
  ) {
    let list = layers.filter { !$0.isEmpty }
    let layerSet = Set(list)
    var seenHidden = Set<String>()
    var cleanHidden: [String] = []
    for h in hidden where layerSet.contains(h) && !seenHidden.contains(h) {
      seenHidden.insert(h)
      cleanHidden.append(h)
    }
    let cleanSolo = layerSet.contains(solo) ? solo : ""
    let visibleCount = !cleanSolo.isEmpty ? 1 : max(0, list.count - cleanHidden.count)
    let hiddenCount = max(0, list.count - visibleCount)
    let hiddenSet = Set(cleanHidden)
    let q = filter.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    var rows: [[String: Any]] = []
    for name in list {
      if !q.isEmpty && !name.lowercased().contains(q) { continue }
      let isHidden = !cleanSolo.isEmpty ? (cleanSolo != name) : hiddenSet.contains(name)
      rows.append(["name": name, "hidden": isHidden, "solo": cleanSolo == name])
    }
    s.setState(key: "layerNames", value: stringifyJson(list))
    s.setState(key: "hiddenLayerList", value: stringifyJson(cleanHidden))
    s.setState(key: "hiddenLayersStr", value: cleanHidden.joined(separator: ","))
    s.setState(key: "soloLayer", value: cleanSolo)
    s.setState(key: "layerFilter", value: filter)
    s.setState(key: "visibleLayerCount", value: String(visibleCount))
    s.setState(key: "hiddenLayerCount", value: String(hiddenCount))
    s.setState(key: "layerRows", value: stringifyJson(rows))
    if list.isEmpty { s.setState(key: "layersOpen", value: "false") }
  }

  func formatBytes(_ bytes: Int64) -> String {
    if bytes < 1024 { return "\(bytes) B" }
    if bytes < 1024 * 1024 {
      return String(format: "%.1f KB", locale: posixLocale, Double(bytes) / 1024.0)
    }
    return String(format: "%.2f MB", locale: posixLocale, Double(bytes) / (1024.0 * 1024.0))
  }

  func stripExtension(_ name: String, suffixes: [String]) -> String {
    let lower = name.lowercased()
    for s in suffixes where lower.hasSuffix(s) { return String(name.dropLast(s.count)) }
    return name
  }

  func applyViewerAmbientOcclusion(_ s: StateStore, viewer: [String: Any]?) {
    let rawMode = jsonString(viewer?["ambientOcclusion"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let mode = (rawMode == "gtao" || rawMode == "bake" || rawMode == "auto" || rawMode == "off") ? rawMode : "off"
    let rawInt = viewer?["ambientOcclusionIntensity"]
    let intVal: Double? =
      sidecarFiniteNumber(rawInt)
      ?? (rawInt as? String).flatMap { Double($0.trimmingCharacters(in: .whitespacesAndNewlines)) }.flatMap { $0.isFinite ? $0 : nil }
    let intensity = intVal.map { String(max(0.0, min(2.0, $0))) } ?? ""
    let rawRad = viewer?["ambientOcclusionRadius"]
    let radVal: Double?
    if let d = sidecarFiniteNumber(rawRad), d > 0 {
      radVal = d
    } else if let str = rawRad as? String {
      let t = str.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let stripped = t.hasSuffix("m") ? String(t.dropLast()) : t
      radVal = (!t.isEmpty && t != "auto") ? Double(stripped).flatMap { ($0.isFinite && $0 > 0) ? $0 : nil } : nil
    } else {
      radVal = nil
    }
    let radius = radVal.map { String(max(0.05, min(10.0, $0))) } ?? ""
    let rawQ = jsonString(viewer?["ambientOcclusionQuality"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let quality = (rawQ == "low" || rawQ == "medium" || rawQ == "high") ? rawQ : "auto"
    s.setState(key: "viewAmbientOcclusion", value: mode)
    s.setState(key: "viewAmbientOcclusionIntensity", value: intensity)
    s.setState(key: "viewAmbientOcclusionRadius", value: radius)
    s.setState(key: "viewAmbientOcclusionQuality", value: quality)
  }

  func parsePositiveDecimalBound(_ raw: Any?) -> Double? {
    if let bv = sidecarFiniteNumber(raw) { return bv > 0 ? bv : nil }
    if let bs = raw as? String {
      let s = bs.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !s.isEmpty, s.range(of: #"^(?:\d+(?:\.\d*)?|\.\d+)$"#, options: .regularExpression) != nil,
        let bv = Double(s), bv.isFinite, bv > 0
      else { return nil }
      return bv
    }
    return nil
  }

  func applyViewerExposure(_ s: StateStore, viewer: [String: Any]?) {
    guard let viewer else {
      lock.withLock { lastViewerExposure = nil }
      return
    }
    var snap: [String: Any] = [:]
    if let expStr = viewer["exposure"] as? String,
      expStr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "auto"
    {
      snap["exposure"] = "auto"
      s.setState(key: "viewExposureAuto", value: "true")
      s.setState(key: "viewExposureAttr", value: "auto")
      s.setState(key: "viewExposureLabel", value: "Auto")
    } else if let exp = sidecarFiniteNumber(viewer["exposure"]) {
      let clamped = max(0.0, exp)
      snap["exposure"] = clamped
      s.setState(key: "viewExposureAuto", value: "false")
      s.setState(key: "viewExposure", value: String(clamped))
      s.setState(key: "viewExposureAttr", value: String(clamped))
      s.setState(key: "viewExposureLabel", value: String(format: "%.2f", locale: posixLocale, clamped))
    }
    for (k, stateKey) in [
      ("exposureMin", "viewExposureMin"),
      ("exposureMax", "viewExposureMax"),
      ("exposureSpeed", "viewExposureSpeed"),
    ] {
      if let bv = parsePositiveDecimalBound(viewer[k]) {
        snap[k] = bv
        s.setState(key: stateKey, value: String(bv))
      } else {
        s.setState(key: stateKey, value: "")
      }
    }
    lock.withLock { lastViewerExposure = snap.isEmpty ? nil : snap }
  }

  func resetViewState(_ s: StateStore) {
    lock.withLock {
      lastViewerExposure = nil
      lastViewerSolar = nil
    }
    s.setState(key: "autoRotate", value: "false")
    s.setState(key: "viewAmbientOcclusion", value: "off")
    s.setState(key: "viewAmbientOcclusionIntensity", value: "")
    s.setState(key: "viewAmbientOcclusionRadius", value: "")
    s.setState(key: "viewAmbientOcclusionQuality", value: "auto")
    s.setState(key: "viewBloomThreshold", value: "")
    s.setState(key: "viewBloomRadius", value: "")
    s.setState(key: "viewDaylightLamps", value: "")
    s.setState(key: "viewShadowMaps", value: "")
    s.setState(key: "viewShadowMapSize", value: "")
    s.setState(key: "viewMaxActiveLocalLights", value: "")
    s.setState(key: "viewMaxLocalShadowLights", value: "")
    s.setState(key: "viewExposure", value: "1.0")
    s.setState(key: "viewExposureAuto", value: "false")
    s.setState(key: "viewExposureAttr", value: "1.0")
    s.setState(key: "viewExposureLabel", value: "1.00")
    s.setState(key: "viewExposureMin", value: "")
    s.setState(key: "viewExposureMax", value: "")
    s.setState(key: "viewExposureSpeed", value: "")
    s.setState(key: "viewToneMapping", value: "neutral")
    s.setState(key: "viewEnvironmentImage", value: "")
    s.setState(key: "viewBloom", value: "0")
    s.setState(key: "viewBloomLabel", value: "0.00")
    s.setState(key: "explode", value: "0")
    s.setState(key: "explodeLabel", value: "0%")
    s.setState(key: "sectionAxis", value: "none")
    s.setState(key: "sectionOffset", value: "0.5")
    s.setState(key: "sectionOffsetLabel", value: "50%")
    s.setState(key: "sectionFlipped", value: "false")
    s.setState(key: "sectionCap", value: "solid")
    s.setState(key: "sectionPlane", value: "none")
    s.setState(key: "spatialMeasure", value: "none")
    s.setState(key: "measureReadout", value: "")
    s.setState(key: "xrDepth", value: "none")
    s.setState(key: "xrHands", value: "none")
  }

  func clearCameraState(_ s: StateStore) {
    lock.withLock {
      lastCameraTarget = ""
      sceneDefaultTarget = ""
      lastWalkPitchDeg = .nan
    }
    s.setState(key: "defaultCameraOrbit", value: "")
    s.setState(key: "defaultCameraTarget", value: "")
    s.setState(key: "defaultMinFieldOfView", value: "")
    s.setState(key: "defaultMaxFieldOfView", value: "")
    s.setState(key: "defaultFieldOfView", value: "")
    s.setState(key: "pinnedCameraOrbit", value: "")
    s.setState(key: "pinnedCameraTarget", value: "")
    s.setState(key: "minFieldOfView", value: "")
    s.setState(key: "maxFieldOfView", value: "")
    s.setState(key: "fieldOfView", value: "")
    s.setState(key: "minCameraOrbit", value: "")
    s.setState(key: "maxCameraOrbit", value: "")
  }

  @discardableResult
  func emitHostEvent(_ ev: [String: Any], store: StateStore? = nil) -> Bool {
    let maxSingleEventBytes = 240_000
    let encoded = stringifyJson(ev)
    if encoded.utf8.count > maxSingleEventBytes {
      return false
    }
    let target: StateStore? = lock.withLock {
      if let store {
        activeStateStore = store
        return store
      }
      return activeStateStore
    }
    guard let target else { return false }
    return HostEvents.emit(target, type: "studio.event", payloadJson: encoded)
  }

  func parseCallArgsRaw(_ rawArgsJson: String, _ fallbackArgs: [String: String]) -> [String: Any] {
    let raw = rawArgsJson.trimmingCharacters(in: .whitespacesAndNewlines)
    if !raw.isEmpty, let obj = parseJsonObject(raw) { return obj }
    var out: [String: Any] = [:]
    for (k, v) in fallbackArgs { out[k] = v }
    return out
  }

  func parseCallArgs(_ call: HostFunctionCall) -> [String: Any] {
    parseCallArgsRaw(call.rawArgsJson, call.args)
  }

  func sanitizeSaveFilename(_ raw: String, fallback: String = "scene.js") -> String {
    let normalized = raw.replacingOccurrences(of: "\\", with: "/")
    let leaf = normalized.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? ""
    var scalars = String.UnicodeScalarView()
    for sc in leaf.unicodeScalars {
      if sc.value < 0x20 || sc.value == 0x7f { continue }
      scalars.append(sc == ":" ? "_" : sc)
    }
    let cleaned = String(
      String(scalars).drop(while: { $0 == "." || $0.isWhitespace })
    ).trimmingCharacters(in: .whitespacesAndNewlines)
    if cleaned.isEmpty || cleaned == "." || cleaned == ".." { return fallback }
    if cleaned.count <= 128 { return cleaned }
    if let dot = cleaned.lastIndex(of: "."), dot > cleaned.startIndex {
      let ext = String(cleaned[dot...])
      if ext.count <= 16 { return String(cleaned.prefix(128 - ext.count)) + ext }
    }
    return String(cleaned.prefix(128))
  }

  func decodeLegacyB64Json(_ raw: String) -> String {
    if raw.isEmpty { return "{\"code\":\"\"}" }
    let count = raw.utf8.count
    if count % 4 == 1 { return stringifyJson(["error": "Invalid base64url link."]) }
    for b in raw.utf8 {
      let ok = (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b == 45 || b == 95
      if !ok { return stringifyJson(["error": "Invalid base64url link."]) }
    }
    if (count * 3) / 4 > maxLinkScriptBytes { return stringifyJson(["error": "Scene exceeds 128 KB."]) }
    let rem = count % 4
    let pad = rem == 0 ? "" : String(repeating: "=", count: 4 - rem)
    let std = raw.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + pad
    guard let data = Data(base64Encoded: std), let decoded = String(data: data, encoding: .utf8) else {
      return stringifyJson(["error": "Invalid UTF-8 in shared link."])
    }
    return stringifyJson(["code": decoded])
  }

  func syncViewerCache(_ viewer: [String: Any]?) {
    guard let viewer else {
      lock.withLock {
        lastViewerMood = ""
        lastViewerSolar = nil
        lastViewerExposure = nil
        lastViewerConfigJson = nil
      }
      return
    }
    let viewerJson = stringifyJson(viewer)
    let mood = jsonString(viewer["mood"]).trimmingCharacters(in: .whitespacesAndNewlines)
    let vSolar = (viewer["solar"] as? [String: Any]).flatMap { $0.isEmpty ? nil : $0 }
    var snap: [String: Any] = [:]
    if let expStr = viewer["exposure"] as? String,
      expStr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "auto"
    {
      snap["exposure"] = "auto"
    } else if let exp = sidecarFiniteNumber(viewer["exposure"]) {
      snap["exposure"] = max(0.0, exp)
    }
    for k in ["exposureMin", "exposureMax", "exposureSpeed"] {
      if let bv = parsePositiveDecimalBound(viewer[k]) { snap[k] = bv }
    }
    let expSnap: [String: Any]? = snap.isEmpty ? nil : snap
    lock.withLock {
      lastViewerMood = mood
      lastViewerSolar = vSolar
      lastViewerExposure = expSnap
      lastViewerConfigJson = viewerJson
    }
  }

  func demoCameraDict(_ d: DemoScene) -> [String: Any]? {
    var cam: [String: Any] = [:]
    if !d.cameraOrbit.isEmpty { cam["orbit"] = d.cameraOrbit }
    if !d.cameraTarget.isEmpty { cam["target"] = d.cameraTarget }
    return cam.isEmpty ? nil : cam
  }

  func serializeDemosMeta(_ demos: [DemoScene]) -> [[String: Any]] {
    demos.map { d in
      var obj: [String: Any] = [
        "id": d.id, "file": d.file, "thumb": d.thumb, "tag": d.tag,
        "name": d.name, "description": d.description, "aliases": d.aliases,
        "featured": d.featured,
      ]
      if !d.recording.isEmpty { obj["recording"] = d.recording }
      if let cam = demoCameraDict(d) { obj["camera"] = cam }
      return obj
    }
  }

  func resolveDemoGlbPayload(_ preset: DemoScene, box: StoreBox) -> [String: Any] {
    let nsFile = preset.file as NSString
    let uri: String
    if let url = Bundle.main.url(
      forResource: nsFile.deletingPathExtension,
      withExtension: nsFile.pathExtension,
      subdirectory: "scenes"
    ) {
      uri = url.absoluteString
    } else {
      uri = publicScenesBaseUrl + encodePathSegment(preset.file)
    }
    var out: [String: Any] = ["kind": "glb", "uri": uri]
    if !preset.recording.isEmpty {
      let nsRec = preset.recording as NSString
      if let recUrl = Bundle.main.url(
        forResource: nsRec.deletingPathExtension,
        withExtension: nsRec.pathExtension,
        subdirectory: "scenes"
      ),
        let data = try? Data(contentsOf: recUrl),
        !data.isEmpty,
        let handle = try? AetherBlobRegistry.shared.register(
          store: box.store,
          data: data,
          mimeType: "application/octet-stream",
          name: preset.recording,
          owner: studioTrustedBlobOwner
        )
      {
        out["recordingBlobId"] = handle.blobId
      } else {
        out["recordingUrl"] = publicScenesBaseUrl + encodePathSegment(preset.recording)
      }
    }
    return out
  }
}
