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
  func formatPhotorealError(_ raw: String?) -> String {
    var detail = (raw ?? "")
      .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    for prefix in [
      "^(?:Photoreal render failed:\\s*)+",
      "^(?:Photoreal command failed:\\s*)+",
      "^(?:Photoreal agent reported failure:\\s*)+",
    ] {
      detail = detail.replacingOccurrences(
        of: prefix, with: "", options: [.regularExpression, .caseInsensitive]
      )
    }
    detail = detail.trimmingCharacters(in: .whitespacesAndNewlines)
    if detail.isEmpty {
      return "Photoreal render failed. Retry or check your backend in AI Settings."
    }
    if detail.count > 200 {
      detail = String(detail.prefix(197)).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }
    let low = detail.lowercased()
    func matches(_ pattern: String) -> Bool {
      low.range(of: pattern, options: .regularExpression) != nil
    }
    let hint: String
    if matches("\\b503\\b|no capacity|overloaded|unavailable|temporarily busy|try again later") {
      hint = "Image backend is temporarily busy. Retry shortly or switch backends in AI Settings."
    } else if matches("\\b429\\b|rate limit|quota|resource exhausted") {
      hint = "Image backend rate limit or quota reached. Retry shortly or switch backends in AI Settings."
    } else if matches("\\b401\\b|\\b403\\b|unauthorized|forbidden|invalid api key|api key not valid|authentication") {
      hint = "Image AI authentication failed. Check your API key in AI Settings."
    } else if matches("\\b501\\b|not configured") {
      hint = "Photoreal rendering is not configured. Connect an image backend in AI Settings."
    } else if matches("timed out|timeout|\\b504\\b|\\b408\\b|exit code 124") {
      hint = "Photoreal render timed out. Retry or switch backends in AI Settings."
    } else if matches("failed to fetch|networkerror|econnrefused|unreachable|could not connect|offline") {
      hint = "Could not reach the image backend. Check your connection or AI Settings."
    } else {
      return "Photoreal render failed: \(detail)"
    }
    return "\(hint) (\(detail))"
  }

  func runPhotorealRender(_ box: StoreBox, promptOverride: String?, tweakOverride: String?) {
    if readBool(box.store, "photoRendering", false) { return }
    let uploadB64 = lock.withLock { photo3dUploadB64 }
    guard !uploadB64.isEmpty else {
      showToast(box, "Capture a 3D photo first")
      return
    }
    let cap = resolvePhotoCapability(box.store)
    guard cap.canPhotoreal else {
      if readStr(box.store, "backendMode", "bridge").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        == "offline"
      {
        showToast(box, "Switch out of Offline mode in AI settings to render photoreal")
      }
      postState(box) { [self] s in
        s.setState(key: "backendModalTab", value: "")
        s.setState(key: "backendModalNotice", value: "")
        s.setState(key: "backendModalContext", value: "")
        s.setState(key: "photoSettingsOpen", value: "true")
        s.setState(key: "backendModalOpen", value: "true")
        updateBackendStatus(s)
      }
      return
    }
    let basePrompt = (promptOverride ?? readStr(box.store, "photoScenePrompt", ""))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let tweak = (tweakOverride ?? readStr(box.store, "photoTweak", ""))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let fullPrompt = appendPhotoPromptTweak(basePrompt, tweak)
    let gen = lock.withLock { () -> Int in
      photoRenderGen += 1
      return photoRenderGen
    }
    postState(box) { [self] s in
      s.setState(key: "photoRendering", value: "true")
      s.setState(key: "photoPendingSource", value: "photoreal")
      s.setState(key: "photoError", value: "")
      s.setState(key: "photoErrorSource", value: "")
      if readBool(s, "photoOpen", false) {
        syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
      }
    }
    Task { [self] in
      do {
        let rawImgData: Data
        if cap.provider == "gemini" {
          rawImgData = try await callDirectGeminiPhotoreal(box.store, uploadB64: uploadB64, fullPrompt: fullPrompt)
        } else if cap.provider == "openai" {
          rawImgData = try await callDirectOpenAiPhotoreal(box.store, uploadB64: uploadB64, fullPrompt: fullPrompt)
        } else if cap.provider == "bridge" {
          let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", defaultBridgeUrl))
          let payload: [String: Any] = [
            "imageBase64": uploadB64,
            "mimeType": "image/png",
            "prompt": basePrompt,
            "tweak": tweak,
          ]
          let body = try JSONSerialization.data(withJSONObject: payload)
          let (code, text) = try await httpRequest(
            method: "POST",
            urlStr: apiUrl(base, "/project/photoreal"),
            headers: ["Content-Type": "application/json"],
            body: body
          )
          let json = parseJsonObject(text)
          guard (200..<300).contains(code),
            let b64 = json?["imageBase64"] as? String,
            let decoded = Data(base64Encoded: b64)
          else {
            let errMsg = jsonString(json?["error"], "Bridge HTTP \(code)")
            throw StudioError(errMsg)
          }
          rawImgData = decoded
        } else {
          throw StudioError("Unsupported photoreal provider")
        }
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let (_, _, previewPng, fullPng) = try processCapturedImage(rawImgData, uploadMaxEdge: 4096)
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let previewDataUrl = "data:image/png;base64,\(previewPng.base64EncodedString())"
        postState(box) { [self] s in
          guard lock.withLock({ photoRenderGen }) == gen else { return }
          lock.withLock { photoRealBytes = fullPng }
          s.setState(key: "photoRealDataUrl", value: previewDataUrl)
          s.setState(key: "photoRenderSource", value: "photoreal")
          s.setState(key: "photoPendingSource", value: "")
          s.setState(key: "photoViewMode", value: "split")
          s.setState(key: "photoSplitPct", value: "50")
          s.setState(key: "photoRendering", value: "false")
          s.setState(key: "photoError", value: "")
          s.setState(key: "photoErrorSource", value: "")
          syncPhotoStageLayoutOnMain(
            s,
            photoWidth: readInt(s, "photoWidth", 0),
            photoHeight: readInt(s, "photoHeight", 0)
          )
          showToast(box, "Photoreal render ready")
        }
      } catch {
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let friendly = formatPhotorealError(error.localizedDescription)
        postState(box) { [self] s in
          guard lock.withLock({ photoRenderGen }) == gen else { return }
          s.setState(key: "photoRendering", value: "false")
          s.setState(key: "photoPendingSource", value: "")
          s.setState(key: "photoError", value: friendly)
          s.setState(key: "photoErrorSource", value: "photoreal")
          if readBool(s, "photoOpen", false) {
            syncPhotoStageLayoutOnMain(
              s,
              photoWidth: readInt(s, "photoWidth", 0),
              photoHeight: readInt(s, "photoHeight", 0)
            )
          } else {
            showToast(box, friendly)
          }
        }
      }
    }
  }

  func runCyclesRender(_ box: StoreBox, samplesOverride: Int?) {
    if readBool(box.store, "photoRendering", false) { return }
    let connected = readBool(box.store, "bridgeConnected", false)
    let hasCap = lock.withLock { bridgeCapabilities.contains("cycles") }
    guard connected && hasCap else {
      showToast(box, "Start the local bridge with --blender-bin blender to render with Cycles")
      return
    }
    guard isBridgeProjectActive(box.store) else {
      showToast(box, "Cycles rendering requires an active bridge project")
      return
    }
    let vp = currentViewportPointsOnMain()
    let orient = normalizePhotoOrientation(
      readStr(box.store, "photoOrientation", ""),
      viewportWidth: vp.width > 0 ? vp.width : 390.0,
      viewportHeight: vp.height > 0 ? vp.height : 844.0
    )
    let portrait = orient == "portrait"
    let width = portrait ? 960 : 1280
    let height = portrait ? 1280 : 960
    let samples = max(1, min(512, samplesOverride ?? 64))
    let nav = readStr(box.store, "navigation", "orbit")
    let (capFov, trackedTarget, walkPoseStr, fallbackMood) = lock.withLock {
      (lastCapturedFovDeg, lastCameraTarget, lastWalkPoseJson, lastViewerMood)
    }
    let fovStr = (nav == "walkthrough" || nav == "fly")
      ? readStr(box.store, "walkFov", "70")
      : readStr(box.store, "fieldOfView", "")
    let parsedFov = Double(
      fovStr.replacingOccurrences(of: "deg", with: "", options: .caseInsensitive)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    )
    let fovDeg: Double
    if capFov.isFinite && capFov > 0 {
      fovDeg = capFov
    } else if let pf = parsedFov, pf.isFinite && pf > 0 {
      fovDeg = pf
    } else if nav == "walkthrough" || nav == "fly" {
      fovDeg = 70.0
    } else {
      fovDeg = 30.0
    }
    let rawShift = Double(readStr(box.store, "cameraLensShift", "0").trimmingCharacters(in: .whitespacesAndNewlines))
    let lensShiftY = (rawShift.map { $0.isFinite } == true) ? (rawShift ?? 0.0) : 0.0
    let lastOrbit = readStr(box.store, "lastCameraOrbit", "")
    let orbit = lastOrbit.isEmpty ? readStr(box.store, "pinnedCameraOrbit", "") : lastOrbit
    let targetStr = trackedTarget.isEmpty ? readStr(box.store, "pinnedCameraTarget", "") : trackedTarget
    let curMood = readStr(box.store, "viewMood", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let mood = (!curMood.isEmpty && !isNumericMood(curMood)) ? curMood : fallbackMood
    var payload: [String: Any] = [
      "width": width,
      "height": height,
      "samples": samples,
      "fovDeg": fovDeg,
      "lensShiftY": lensShiftY,
      "orbit": orbit,
      "targetStr": targetStr,
      "mood": mood,
      "timeoutMs": 180_000,
    ]
    if readBool(box.store, "hasSolar", false),
      let tod = Double(readStr(box.store, "timeOfDay", "12").trimmingCharacters(in: .whitespacesAndNewlines)),
      tod.isFinite
    {
      payload["timeOfDay"] = tod
    }
    if let expNum = Double(readStr(box.store, "viewExposure", "1.0").trimmingCharacters(in: .whitespacesAndNewlines)),
      expNum.isFinite, expNum > 0
    {
      payload["exposure"] = expNum
    }
    if (nav == "walkthrough" || nav == "fly"),
      let wpStr = walkPoseStr,
      let wp = parseJsonObject(wpStr),
      let ep = wp["eyePosition"] as? [Any],
      ep.count >= 3,
      let ex = (ep[0] as? NSNumber)?.doubleValue,
      let ey = (ep[1] as? NSNumber)?.doubleValue,
      let ez = (ep[2] as? NSNumber)?.doubleValue,
      let yawDeg = (wp["yawDeg"] as? NSNumber)?.doubleValue,
      let pitchDeg = (wp["pitchDeg"] as? NSNumber)?.doubleValue,
      ex.isFinite && ey.isFinite && ez.isFinite && yawDeg.isFinite && pitchDeg.isFinite
    {
      let yaw = yawDeg * Double.pi / 180.0
      let pitch = pitchDeg * Double.pi / 180.0
      let cp = cos(pitch)
      payload["position"] = [ex, ey, ez]
      payload["target"] = [
        ex - sin(yaw) * cp * 5.0,
        ey + sin(pitch) * 5.0,
        ez - cos(yaw) * cp * 5.0,
      ]
    }
    let bodyData: Data
    do {
      bodyData = try JSONSerialization.data(withJSONObject: payload)
    } catch {
      showToast(box, "Could not encode Cycles request")
      return
    }
    let gen = lock.withLock { () -> Int in
      photoRenderGen += 1
      return photoRenderGen
    }
    postState(box) { [self] s in
      s.setState(key: "photoRendering", value: "true")
      s.setState(key: "photoPendingSource", value: "cycles")
      s.setState(key: "photoError", value: "")
      s.setState(key: "photoErrorSource", value: "")
      if readBool(s, "photoOpen", false) {
        syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
      }
    }
    Task { [self] in
      do {
        let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", defaultBridgeUrl))
        let (code, text) = try await httpRequest(
          method: "POST",
          urlStr: apiUrl(base, "/project/render-cycles"),
          headers: ["Content-Type": "application/json"],
          body: bodyData,
          timeoutInterval: 210
        )
        let json = parseJsonObject(text)
        guard (200..<300).contains(code),
          let b64 = json?["imageBase64"] as? String,
          let decoded = Data(base64Encoded: b64)
        else {
          throw StudioError(jsonString(json?["error"], "Bridge HTTP \(code)"))
        }
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let (_, _, previewPng, fullPng) = try processCapturedImage(decoded, uploadMaxEdge: 4096)
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let previewDataUrl = "data:image/png;base64,\(previewPng.base64EncodedString())"
        postState(box) { [self] s in
          guard lock.withLock({ photoRenderGen }) == gen else { return }
          lock.withLock { photoRealBytes = fullPng }
          s.setState(key: "photoRealDataUrl", value: previewDataUrl)
          s.setState(key: "photoRenderSource", value: "cycles")
          s.setState(key: "photoPendingSource", value: "")
          s.setState(key: "photoViewMode", value: "split")
          s.setState(key: "photoSplitPct", value: "50")
          s.setState(key: "photoRendering", value: "false")
          s.setState(key: "photoError", value: "")
          s.setState(key: "photoErrorSource", value: "")
          syncPhotoStageLayoutOnMain(
            s,
            photoWidth: readInt(s, "photoWidth", 0),
            photoHeight: readInt(s, "photoHeight", 0)
          )
          showToast(box, "Cycles render ready")
        }
      } catch {
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let msg = error.localizedDescription
        postState(box) { [self] s in
          guard lock.withLock({ photoRenderGen }) == gen else { return }
          s.setState(key: "photoRendering", value: "false")
          s.setState(key: "photoPendingSource", value: "")
          s.setState(key: "photoError", value: msg)
          s.setState(key: "photoErrorSource", value: "cycles")
          if readBool(s, "photoOpen", false) {
            syncPhotoStageLayoutOnMain(
              s,
              photoWidth: readInt(s, "photoWidth", 0),
              photoHeight: readInt(s, "photoHeight", 0)
            )
          } else {
            showToast(box, msg)
          }
        }
      }
    }
  }

  func formatTime12h(_ hour: Double) -> String {
    let clamped = max(0.0, min(24.0, hour))
    let totalMin = Int((clamped * 60.0).rounded()) % (24 * 60)
    let h24 = totalMin / 60
    let min = totalMin % 60
    let suffix = h24 >= 12 ? "PM" : "AM"
    let h12 = (h24 % 12 == 0) ? 12 : (h24 % 12)
    return String(format: "%d:%02d %@", locale: posixLocale, h12, min, suffix)
  }

  func formatSolarDateHuman(_ dateStr: String) -> String {
    let trimmed = dateStr.trimmingCharacters(in: .whitespacesAndNewlines)
    let parts = trimmed.split(separator: "-")
    guard parts.count == 3, let mon = Int(parts[1]), let day = Int(parts[2]),
      (1...12).contains(mon), (1...31).contains(day)
    else { return trimmed }
    return "\(photoMonths[mon - 1]) \(day)"
  }

  func computeSolarPosition(
    latitude: Double,
    longitude: Double,
    tzOffsetHours: Double,
    dateStr: String,
    timeOfDay: Double
  ) -> (elevationDeg: Double, azimuthDeg: Double, compass: String) {
    var doy = 172
    let parts = dateStr.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "-")
    if parts.count == 3, let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]) {
      var cal = Calendar(identifier: .gregorian)
      cal.timeZone = TimeZone(secondsFromGMT: 0) ?? .current
      if let dt = cal.date(from: DateComponents(year: y, month: m, day: d)),
        let ord = cal.ordinality(of: .day, in: .year, for: dt)
      {
        doy = max(1, min(366, ord))
      }
    }
    let deg2rad = Double.pi / 180.0
    let rad2deg = 180.0 / Double.pi
    let gamma = (2.0 * Double.pi * Double(doy - 1)) / 365.0
    let eqTimeMin =
      229.18
      * (0.000075
        + 0.001868 * cos(gamma)
        - 0.032077 * sin(gamma)
        - 0.014615 * cos(2.0 * gamma)
        - 0.040849 * sin(2.0 * gamma))
    let decl =
      0.006918
      - 0.399912 * cos(gamma)
      + 0.070257 * sin(gamma)
      - 0.006758 * cos(2.0 * gamma)
      + 0.000907 * sin(2.0 * gamma)
      - 0.002697 * cos(3.0 * gamma)
      + 0.00148 * sin(3.0 * gamma)
    let trueSolarMin = timeOfDay * 60.0 + eqTimeMin + 4.0 * longitude - 60.0 * tzOffsetHours
    let haDeg = trueSolarMin / 4.0 - 180.0
    let ha = haDeg * deg2rad
    let latRad = latitude * deg2rad
    let sinEl = max(-1.0, min(1.0, sin(latRad) * sin(decl) + cos(latRad) * cos(decl) * cos(ha)))
    let elRad = asin(sinEl)
    let elevationDeg = elRad * rad2deg
    let cosEl = max(1e-6, cos(elRad))
    let cosAz = (sin(decl) - sin(latRad) * sinEl) / (max(1e-6, cos(latRad)) * cosEl)
    let azBase = acos(max(-1.0, min(1.0, cosAz))) * rad2deg
    let azimuthDeg = (haDeg > 0.0 ? (360.0 - azBase) : azBase).truncatingRemainder(dividingBy: 360.0)
    let compassIdx = ((Int((azimuthDeg / 45.0).rounded()) % 8) + 8) % 8
    return (elevationDeg, azimuthDeg, photoCompass8[compassIdx])
  }

  func formatSolarLightingCue(
    hasSolar: Bool,
    solarDate: String,
    timeOfDay: Double,
    solarLatitude: Double,
    solarLongitude: Double,
    solarTz: Double,
    mood: String
  ) -> String {
    let cleanMood = mood.trimmingCharacters(in: .whitespacesAndNewlines)
    if !hasSolar {
      if !cleanMood.isEmpty {
        return "\(cleanMood) lighting with natural physically-based shadows and reflections"
      }
      return "natural architectural/studio daylight with realistic soft shadows and physically-based material reflections"
    }
    let dateLabel = formatSolarDateHuman(solarDate)
    let timeLabel = formatTime12h(timeOfDay)
    let pos = computeSolarPosition(
      latitude: solarLatitude,
      longitude: solarLongitude,
      tzOffsetHours: solarTz,
      dateStr: solarDate,
      timeOfDay: timeOfDay
    )
    let prefix = dateLabel.isEmpty ? timeLabel : "\(dateLabel), \(timeLabel)"
    let skyPart: String
    if pos.elevationDeg > 1.0 {
      skyPart = "sun \(Int(pos.elevationDeg.rounded()))° \(pos.compass)"
    } else if pos.elevationDeg >= -6.0 {
      let phase = timeOfDay < 12.0 ? "dawn" : "dusk"
      skyPart = "\(phase) civil twilight with warm interior/exterior fixtures"
    } else {
      skyPart = "night sky with warm illuminated interior/exterior fixtures"
    }
    return cleanMood.isEmpty ? "\(prefix), \(skyPart)" : "\(prefix), \(skyPart), mood: \(cleanMood)"
  }

  func humanizeSceneCue(_ raw: String) -> String {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.isEmpty || s.hasPrefix("__") || s.lowercased().hasPrefix("batch_") { return "" }
    if matchesRegex(photoNoiseNameRe, s) { return "" }
    var cleaned = s.replacingOccurrences(of: "(?:[_\\s#-]+)?\\d+$", with: "", options: .regularExpression)
    cleaned = cleaned.replacingOccurrences(of: "([a-z0-9])([A-Z])", with: "$1 $2", options: .regularExpression)
    cleaned = cleaned.replacingOccurrences(of: "[_-]+", with: " ", options: .regularExpression)
    cleaned = cleaned.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    if cleaned.count < 2 || matchesRegex(photoNoiseNameRe, cleaned) { return "" }
    return cleaned
  }

  func dedupeSceneCues(_ rawNames: [String], maxCount: Int = 20) -> [String] {
    let cap = max(1, min(25, maxCount))
    var out: [String] = []
    var seen: Set<String> = []
    for raw in rawNames {
      if out.count >= cap { break }
      let h = humanizeSceneCue(raw)
      if h.isEmpty || seen.contains(h) { continue }
      seen.insert(h)
      out.append(h)
    }
    return out
  }

  func formatCameraLensCue(fovDeg: Double, navigation: String, bookmarkName: String) -> String {
    let nav = navigation.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let isWalk = nav == "walkthrough" || nav == "fly"
    let fov = (fovDeg.isFinite && fovDeg >= 10.0 && fovDeg <= 130.0) ? fovDeg : (isWalk ? 70.0 : 30.0)
    let lens: String
    if fov <= 45.0 {
      let mm = Int((24.0 / (2.0 * tan(fov * Double.pi / 360.0))).rounded())
      lens = "~\(mm)mm architectural"
    } else if fov >= 60.0 {
      let mm = max(16, min(28, Int((36.0 / (2.0 * tan(fov * Double.pi / 360.0))).rounded())))
      lens = "~\(mm)mm wide interior"
    } else {
      let mm = Int((24.0 / (2.0 * tan(fov * Double.pi / 360.0))).rounded())
      lens = "~\(mm)mm standard"
    }
    let viewMode = isWalk ? "eye-level walkthrough" : "orbit overview"
    let bm = bookmarkName.trimmingCharacters(in: .whitespacesAndNewlines)
    let base = "\(viewMode), \(Int(fov.rounded()))° FOV (\(lens))"
    return bm.isEmpty ? base : "\(base), active view: \"\(bm)\""
  }

  func buildPhotorealScenePrompt(
    title: String,
    subtitle: String,
    fovDeg: Double,
    navigation: String,
    bookmarkName: String,
    hasSolar: Bool,
    solarDate: String,
    timeOfDay: Double,
    solarLatitude: Double,
    solarLongitude: Double,
    solarTz: Double,
    mood: String,
    visibleNames: [String]
  ) -> String {
    var lines = [photorealGeometryLock, ""]
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanSub = subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
    if !cleanTitle.isEmpty && cleanTitle.lowercased() != "three-live studio" {
      lines.append("Subject: \(cleanSub.isEmpty ? cleanTitle : "\(cleanTitle) (\(cleanSub))").")
    }
    lines.append("Camera: \(formatCameraLensCue(fovDeg: fovDeg, navigation: navigation, bookmarkName: bookmarkName)).")
    lines.append(
      "Lighting: \(formatSolarLightingCue(hasSolar: hasSolar, solarDate: solarDate, timeOfDay: timeOfDay, solarLatitude: solarLatitude, solarLongitude: solarLongitude, solarTz: solarTz, mood: mood))."
    )
    let cues = dedupeSceneCues(visibleNames, maxCount: 20)
    if !cues.isEmpty {
      lines.append("Visible elements & materials: \(cues.joined(separator: ", ")).")
    }
    lines.append(
      "Keep window glazing, mullions, trims, proportions, and sightlines strictly faithful to the source render "
        + "while upgrading surface micro-texture, global illumination, soft contact shadows, glass reflections, and foliage realism."
    )
    return lines.joined(separator: "\n")
  }

  func appendPhotoPromptTweak(_ basePrompt: String, _ tweak: String) -> String {
    let base = basePrompt.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanTweak = tweak.trimmingCharacters(in: .whitespacesAndNewlines)
    if cleanTweak.isEmpty { return base }
    return base.isEmpty ? "USER TWEAKS:\n\(cleanTweak)" : "\(base)\n\nUSER TWEAKS:\n\(cleanTweak)"
  }

  func formatPhotoFilename(_ sceneTitle: String, variant: String) -> String {
    let raw = sceneTitle.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let slugRaw = raw.replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
      .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    let slug = slugRaw.isEmpty ? "scene" : String(slugRaw.prefix(48))
    let c = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: Date())
    let stamp = String(
      format: "%04d%02d%02d_%02d%02d",
      locale: posixLocale,
      c.year ?? 2026,
      c.month ?? 1,
      c.day ?? 1,
      c.hour ?? 0,
      c.minute ?? 0
    )
    let suffix: String
    switch variant.lowercased() {
    case "photoreal": suffix = "_photoreal"
    case "cycles": suffix = "_cycles"
    default: suffix = ""
    }
    return "\(slug)_\(stamp)\(suffix).png"
  }

  func resolveGeminiImageEndpoint(
    _ store: StateStore,
    modelOverride: String = "",
    allowDirectEndpoint: Bool = false
  ) -> String {
    let creds = resolvePhotoDirectCredentials(store, provider: "gemini")
    let rawModel = modelOverride.isEmpty ? creds.imageModel : modelOverride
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

  func resolveOpenAiImageEditEndpoint(_ store: StateStore, allowDirectEndpoint: Bool = false) -> String {
    let custom = allowDirectEndpoint ? readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines) : ""
    if custom.lowercased().contains("/images/edits") { return custom }
    if !custom.isEmpty, let u = URL(string: custom), let scheme = u.scheme, let host = u.host {
      let port = u.port.map { ":\($0)" } ?? ""
      return "\(scheme)://\(host)\(port)/v1/images/edits"
    }
    return "https://api.openai.com/v1/images/edits"
  }
}
