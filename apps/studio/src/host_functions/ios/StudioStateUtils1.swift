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

  func postStateAsync(_ box: StoreBox, _ block: @escaping @Sendable (StateStore) -> Void)
    async
  {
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

  func readDouble(_ store: StateStore, _ key: String, _ fallback: Double) -> Double {
    guard let s = store.getState(key: key), let v = Double(s), v.isFinite else { return fallback }
    return v
  }

  func parseArgBool(_ raw: String?) -> Bool {
    guard let r = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else {
      return false
    }
    return r == "true" || r == "1"
  }

  func parseArgInt(_ raw: String?) -> Int? {
    guard let r = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !r.isEmpty else {
      return nil
    }
    if let i = Int(r) { return i }
    if let d = Double(r), d.isFinite { return Int(d) }
    return nil
  }

  func sanitizeFinite(_ v: Double) -> Double { v.isFinite ? v : 0.0 }

  func jsonBool(_ any: Any?) -> Bool {
    if let num = any as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() {
      return num.boolValue
    }
    if let b = any as? Bool { return b }
    if let s = any as? String { return parseArgBool(s) }
    return false
  }

  func jsonInt(_ any: Any?, _ fallback: Int = 0) -> Int {
    if let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() {
      return num.intValue
    }
    if let s = any as? String, let i = parseArgInt(s) { return i }
    return fallback
  }

  func jsonInt64(_ any: Any?, _ fallback: Int64 = 0) -> Int64 {
    if let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() {
      return num.int64Value
    }
    if let s = any as? String, let i = Int64(s) { return i }
    return fallback
  }

  func jsonDouble(_ any: Any?, _ fallback: Double = 0.0) -> Double {
    if let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() {
      let v = num.doubleValue
      return v.isFinite ? v : fallback
    }
    if let s = any as? String, let v = Double(s), v.isFinite { return v }
    return fallback
  }

  func jsonString(_ any: Any?, _ fallback: String = "") -> String {
    if let s = any as? String { return s }
    return fallback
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

  func parseStringArray(_ raw: String?) -> [String] {
    guard let raw, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
    return parseJsonArray(raw).compactMap { ($0 as? String).flatMap { $0.isEmpty ? nil : $0 } }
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
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.6, execute: item)
      }
    }
  }

  func normalizeBaseUrl(_ raw: String) -> String {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    while s.hasSuffix("/") { s.removeLast() }
    return s
  }

  func apiUrl(_ base: String, _ endpoint: String) -> String {
    let lower = endpoint.lowercased()
    if lower.hasPrefix("http://") || lower.hasPrefix("https://") { return endpoint }
    let b = normalizeBaseUrl(base)
    let p = endpoint.hasPrefix("/") ? endpoint : "/\(endpoint)"
    return b.isEmpty ? p : "\(b)\(p)"
  }

  func encodePathSegment(_ seg: String) -> String {
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/")
    return seg.addingPercentEncoding(withAllowedCharacters: allowed) ?? seg
  }

  func normalizeProvider(_ raw: String) -> String {
    switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "gemini": return "gemini"
    case "openai": return "openai"
    case "anthropic": return "anthropic"
    case "openai-compatible", "custom": return "openai-compatible"
    default: return "gemini"
    }
  }

  func providerDefault(for provider: String) -> ProviderDefault {
    providerDefaults[provider] ?? providerDefaults["gemini"]!
  }

  func isLoopbackUrl(_ raw: String) -> Bool {
    guard let comps = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
      let h = comps.host?.lowercased()
    else { return false }
    return h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "[::1]"
      || h.hasSuffix(".localhost")
  }

  func isAllowedDirectEndpoint(_ raw: String) -> Bool {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let comps = URLComponents(string: trimmed),
      let scheme = comps.scheme?.lowercased()
    else { return false }
    return scheme == "https" || (scheme == "http" && isLoopbackUrl(trimmed))
  }

  func isShareableRemoteModelUrl(_ raw: String) -> Bool {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let comps = URLComponents(string: trimmed),
      let scheme = comps.scheme?.lowercased()
    else { return false }
    return scheme == "https" && !isLoopbackUrl(trimmed)
  }

  func encodeQueryValue(_ value: String) -> String {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_.!~*'()"))
    return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
  }

  func buildShareableModelUrl(modelUrl: String, configUrl: String) -> String? {
    let trimmed = modelUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    guard isShareableRemoteModelUrl(trimmed) else { return nil }
    var url = "\(publicStudioUrl)?model=\(encodeQueryValue(trimmed))"
    let cfg = configUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    if isShareableRemoteModelUrl(cfg) {
      url += "&config=\(encodeQueryValue(cfg))"
    }
    return url
  }

  func isDirectReady(_ store: StateStore) -> Bool {
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let def = providerDefault(for: provider)
    let configured = readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let endpoint = configured.isEmpty ? def.endpoint : configured
    let key = readStr(store, "directApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    if endpoint.isEmpty || !isAllowedDirectEndpoint(endpoint) { return false }
    if def.requiresKey && key.isEmpty { return false }
    return true
  }

  func normalizeSetupRunner(_ raw: String) -> String {
    let r = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    switch r {
    case "antigravity", "agy": return "antigravity"
    case "claude-code", "claude": return "claude-code"
    case "codex": return "codex"
    case "gemini-cli", "gemini": return "gemini-cli"
    case "watch": return "watch"
    case "custom": return "custom"
    default: return "antigravity"
    }
  }

  func buildBridgeSetupCmd(_ runnerRaw: String) -> String {
    let runner = normalizeSetupRunner(runnerRaw)
    switch runner {
    case "watch":
      return "node apps/studio/bridge/cli.mjs --watch --project ."
    case "custom":
      return "node apps/studio/bridge/cli.mjs --runner custom --agent-cmd \"<cmd>\" --project ."
    default:
      return "node apps/studio/bridge/cli.mjs --runner \(runner) --project ."
    }
  }

  func buildBridgeMcpCmd(_ rawUrl: String) -> String {
    let base = normalizeBaseUrl(rawUrl)
    if !base.isEmpty && base != defaultBridgeUrl {
      return "node apps/studio/bridge/cli.mjs mcp --url \(base)"
    }
    return "node apps/studio/bridge/cli.mjs mcp"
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
    } else if names.count == 1
      && !names[0].trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("[")
    {
      encoded = names[0]
    } else {
      encoded = stringifyJson(names)
    }
    let selectionsJson = stringifyJson(selections)
    postState(box) { s in
      s.setState(key: "selections", value: selectionsJson)
      s.setState(key: "selectedMeshes", value: encoded)
    }
    syncBridgeContext(box, selections: selections)
  }

  func buildLayerRowsJson(
    _ layers: [String],
    hidden: [String],
    solo: String,
    filter: String = ""
  ) -> String {
    let hiddenSet = Set(hidden)
    let q = filter.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    var rows: [[String: Any]] = []
    for name in layers {
      if !q.isEmpty && !name.lowercased().contains(q) { continue }
      let isHidden = !solo.isEmpty ? (solo != name) : hiddenSet.contains(name)
      rows.append(["name": name, "hidden": isHidden, "solo": solo == name])
    }
    return stringifyJson(rows)
  }

  func applyLayerState(
    _ s: StateStore,
    layers: [String],
    hidden: [String],
    solo: String,
    filter: String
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
    s.setState(key: "layerNames", value: stringifyJson(list))
    s.setState(key: "hiddenLayerList", value: stringifyJson(cleanHidden))
    s.setState(key: "hiddenLayersStr", value: cleanHidden.joined(separator: ","))
    s.setState(key: "soloLayer", value: cleanSolo)
    s.setState(key: "layerFilter", value: filter)
    s.setState(key: "visibleLayerCount", value: String(visibleCount))
    s.setState(key: "hiddenLayerCount", value: String(hiddenCount))
    s.setState(key: "layerRows", value: buildLayerRowsJson(list, hidden: cleanHidden, solo: cleanSolo, filter: filter))
    if list.isEmpty {
      s.setState(key: "layersOpen", value: "false")
    }
  }

  func formatBytes(_ bytes: Int64) -> String {
    if bytes < 1024 { return "\(bytes) B" }
    if bytes < 1024 * 1024 {
      return String(format: "%.1f KB", locale: posixLocale, Double(bytes) / 1024.0)
    }
    return String(format: "%.2f MB", locale: posixLocale, Double(bytes) / (1024.0 * 1024.0))
  }

  func formatHour(_ h: Double) -> String {
    let clamped = (h.truncatingRemainder(dividingBy: 24.0) + 24.0).truncatingRemainder(dividingBy: 24.0)
    let hh = Int(floor(clamped))
    let mm = Int(((clamped - Double(hh)) * 60.0).rounded())
    let fh = (mm == 60) ? (hh + 1) % 24 : hh
    let fm = (mm == 60) ? 0 : mm
    return String(format: "%02d:%02d", locale: posixLocale, fh, fm)
  }

  func computeSunHours(latDeg: Double, lonDeg: Double, tz: Double, isoDate: String) -> (
    Double, Double
  ) {
    let lat = max(-89.0, min(89.0, latDeg))
    var doy = 172
    let parts = isoDate.split(separator: "-")
    if parts.count == 3, let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]) {
      var cal = Calendar(identifier: .gregorian)
      cal.timeZone = TimeZone(secondsFromGMT: 0) ?? .current
      let comps = DateComponents(year: y, month: m, day: d)
      if let date = cal.date(from: comps), let ord = cal.ordinality(of: .day, in: .year, for: date) {
        doy = ord
      }
    }
    let rad = Double.pi / 180.0
    let decl = 23.44 * rad * sin((2.0 * Double.pi / 365.0) * Double(doy - 81))
    let cosH = max(
      -1.0,
      min(
        1.0,
        -tan(lat * rad) * tan(decl) - 0.0145 / (cos(lat * rad) * cos(decl))
      ))
    let halfDay = (acos(cosH) / rad) / 15.0
    let noon = 12.0 + (tz * 15.0 - lonDeg) / 15.0
    return (max(0.5, min(11.5, noon - halfDay)), max(12.5, min(23.5, noon + halfDay)))
  }

  func localIsoDate() -> String {
    let c = Calendar.current.dateComponents([.year, .month, .day], from: Date())
    return String(
      format: "%04d-%02d-%02d",
      locale: posixLocale,
      c.year ?? 2026,
      c.month ?? 1,
      c.day ?? 1)
  }

  func localTzOffsetHours() -> Double {
    Double(TimeZone.current.secondsFromGMT()) / 3600.0
  }

  func applySolarMeta(_ store: StateStore, solar: [String: Any], preserveUserTime: Bool) {
    guard solar["latitude"] != nil else { return }
    let lat = jsonDouble(solar["latitude"], .nan)
    guard lat.isFinite else { return }
    let lon = jsonDouble(solar["longitude"], 0.0)
    let rawTz: Double
    if let v = solar["tzOffsetHours"], !(v is NSNull) {
      rawTz = jsonDouble(v, localTzOffsetHours())
    } else if let v = solar["tz"], !(v is NSNull) {
      rawTz = jsonDouble(v, localTzOffsetHours())
    } else {
      rawTz = localTzOffsetHours()
    }
    let fallbackTz = rawTz.isFinite ? rawTz : localTzOffsetHours()
    let tz = preserveUserTime ? readDouble(store, "solarTz", fallbackTz) : fallbackTz
    let north =
      solar["northYawDeg"] != nil
      ? jsonDouble(solar["northYawDeg"], 0.0) : jsonDouble(solar["northYaw"], 0.0)
    let solarDate = jsonString(solar["date"], "").trimmingCharacters(in: .whitespacesAndNewlines)
    let fallbackDate = solarDate.isEmpty ? localIsoDate() : solarDate
    let curDate = preserveUserTime
      ? readStr(store, "solarDate", fallbackDate).trimmingCharacters(in: .whitespacesAndNewlines)
      : fallbackDate
    let dateStr = curDate.isEmpty ? fallbackDate : curDate
    let rawTod = (solar["timeOfDay"] is NSNull) ? 12.0 : jsonDouble(solar["timeOfDay"], 12.0)
    let fallbackTod = rawTod.isFinite ? rawTod : 12.0
    let tod = preserveUserTime ? readDouble(store, "timeOfDay", fallbackTod) : fallbackTod
    let (sr, ss) = computeSunHours(latDeg: lat, lonDeg: lon, tz: tz, isoDate: dateStr)
    store.setState(key: "hasSolar", value: "true")
    store.setState(key: "solarLatitude", value: String(lat))
    store.setState(key: "solarLongitude", value: String(lon))
    store.setState(key: "solarTz", value: String(tz))
    store.setState(key: "northYaw", value: String(north))
    store.setState(key: "solarDate", value: dateStr)
    let prevExpr = preserveUserTime
      ? readStr(store, "timeOfDayExpr", "").trimmingCharacters(in: .whitespacesAndNewlines)
      : ""
    store.setState(key: "timeOfDay", value: String(tod))
    store.setState(key: "timeOfDayExpr", value: prevExpr.isEmpty ? String(tod) : prevExpr)
    store.setState(key: "timeOfDayLabel", value: formatHour(tod))
    store.setState(key: "sunriseHour", value: String(sr))
    store.setState(key: "sunsetHour", value: String(ss))
    store.setState(key: "sunriseLabel", value: formatHour(sr))
    store.setState(key: "sunsetLabel", value: formatHour(ss))
  }

  func httpRequest(
    method: String,
    urlStr: String,
    headers: [String: String] = [:],
    body: Data? = nil,
    timeoutInterval: TimeInterval = 120
  ) async throws -> (Int, String) {
    guard let url = URL(string: urlStr) else {
      throw StudioError("Invalid URL: \(urlStr)")
    }
    var req = URLRequest(url: url)
    req.httpMethod = method
    req.cachePolicy = .reloadIgnoringLocalCacheData
    req.timeoutInterval = timeoutInterval
    for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
    req.httpBody = body
    let (data, response) = try await httpSession.data(for: req)
    let code = (response as? HTTPURLResponse)?.statusCode ?? 0
    let text = String(data: data, encoding: .utf8) ?? ""
    return (code, text)
  }

  func canShareBridgeEntry(_ entryFile: String, sourceFiles: [[String: Any]]) -> Bool {
    let lower = entryFile.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if lower.isEmpty || (!lower.hasSuffix(".js") && !lower.hasSuffix(".mjs")) { return false }
    let nonPatchCount = sourceFiles.filter { item in
      jsonString(item["path"]).replacingOccurrences(of: "\\", with: "/") != "src/patches.js"
    }.count
    return nonPatchCount <= 1
  }

  func deflateRawBase64Url(_ data: Data) -> String? {
    #if canImport(Compression)
      var cap = max(64, data.count + 64)
      for _ in 0..<4 {
        var dst = Data(count: cap)
        let written: Int = data.withUnsafeBytes { srcRaw in
          dst.withUnsafeMutableBytes { dstRaw in
            guard let srcPtr = srcRaw.bindMemory(to: UInt8.self).baseAddress,
                  let dstPtr = dstRaw.bindMemory(to: UInt8.self).baseAddress else { return 0 }
            return compression_encode_buffer(dstPtr, cap, srcPtr, data.count, nil, COMPRESSION_ZLIB)
          }
        }
        if written > 0 {
          dst.count = written
          return dst.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        }
        cap *= 2
      }
      return nil
    #else
      return nil
    #endif
  }

  func stripExtension(_ name: String, suffixes: [String]) -> String {
    let lower = name.lowercased()
    for s in suffixes where lower.hasSuffix(s) {
      return String(name.dropLast(s.count))
    }
    return name
  }

  func regexMatches(_ regex: NSRegularExpression, in text: String) -> Bool {
    let ns = text as NSString
    return regex.firstMatch(in: text, options: [], range: NSRange(location: 0, length: ns.length))
      != nil
  }

  func firstCapture(_ regex: NSRegularExpression, in text: String) -> String? {
    let ns = text as NSString
    guard
      let match = regex.firstMatch(
        in: text, options: [], range: NSRange(location: 0, length: ns.length)),
      match.numberOfRanges > 1
    else { return nil }
    let r = match.range(at: 1)
    guard r.location != NSNotFound else { return nil }
    return ns.substring(with: r)
  }

  func classifyEditTier(prompt: String, selectionCount: Int, mode: String, hasSource: Bool)
    -> String
  {
    let norm = mode.lowercased()
    if norm == "fast" || norm == "patch" { return "tier1" }
    if norm == "full" { return "tier2" }
    if !hasSource { return "tier1" }
    let hasSel = selectionCount > 0
    if regexMatches(tier2Cues, in: prompt) { return "tier2" }
    if hasSel && regexMatches(tier1RemoveCues, in: prompt) { return "tier1" }
    if hasSel && regexMatches(tier1ReplaceCues, in: prompt) { return "tier1" }
    if regexMatches(tier1AddCues, in: prompt) && prompt.count <= 200 { return "tier1" }
    return "tier2"
  }

  func parsePatchJson(_ raw: String) throws -> [String: Any] {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if let fenced = firstCapture(jsonFenceRegex, in: s) {
      s = fenced.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if let first = s.firstIndex(of: "{"), let last = s.lastIndex(of: "}"), first < last {
      s = String(s[first...last])
    }
    guard var obj = parseJsonObject(s) else {
      throw StudioError("Model did not return a JSON patch object")
    }
    let op = jsonString(obj["op"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard op == "remove" || op == "append" || op == "replace" else {
      throw StudioError("Unsupported patch op: \(op)")
    }
    obj["op"] = op
    return obj
  }

  func extractJsBlock(_ raw: String) -> String {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if let fenced = firstCapture(jsFenceRegex, in: s) {
      return fenced.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if let re = try? NSRegularExpression(pattern: "^```(?:js|javascript|mjs)?\\s*\\r?\\n([\\s\\S]*)$", options: [.caseInsensitive]),
      let m = re.firstMatch(in: s, range: NSRange(s.startIndex..<s.endIndex, in: s)),
      m.numberOfRanges > 1,
      let r = Range(m.range(at: 1), in: s)
    {
      return String(s[r]).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    return s
  }
}
