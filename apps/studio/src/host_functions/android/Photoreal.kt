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

package com.google.aetherux.app.host

import android.graphics.BitmapFactory
import android.util.Base64
import com.google.aetherux.render.StateStore
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import kotlin.math.PI
import kotlin.math.acos
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.tan
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.formatPhotorealError(raw: String?): String {
  var detail =
    (raw ?: "")
      .replace(Regex("\\s+"), " ")
      .trim()
      .replace(Regex("^(?:Photoreal render failed:\\s*)+", RegexOption.IGNORE_CASE), "")
      .replace(Regex("^(?:Photoreal command failed:\\s*)+", RegexOption.IGNORE_CASE), "")
      .replace(Regex("^(?:Photoreal agent reported failure:\\s*)+", RegexOption.IGNORE_CASE), "")
      .trim()
  if (detail.isEmpty()) {
    return "Photoreal render failed. Retry or check your backend in AI Settings."
  }
  if (detail.length > 200) detail = detail.substring(0, 197).trimEnd() + "…"
  val low = detail.lowercase(Locale.US)
  val hint =
    when {
      Regex("\\b503\\b|no capacity|overloaded|unavailable|temporarily busy|try again later").containsMatchIn(low) ->
        "Image backend is temporarily busy. Retry shortly or switch backends in AI Settings."
      Regex("\\b429\\b|rate limit|quota|resource exhausted").containsMatchIn(low) ->
        "Image backend rate limit or quota reached. Retry shortly or switch backends in AI Settings."
      Regex("\\b401\\b|\\b403\\b|unauthorized|forbidden|invalid api key|api key not valid|authentication").containsMatchIn(low) ->
        "Image AI authentication failed. Check your API key in AI Settings."
      Regex("\\b501\\b|not configured").containsMatchIn(low) ->
        "Photoreal rendering is not configured. Connect an image backend in AI Settings."
      Regex("timed out|timeout|\\b504\\b|\\b408\\b|exit code 124").containsMatchIn(low) ->
        "Photoreal render timed out. Retry or switch backends in AI Settings."
      Regex("failed to fetch|networkerror|econnrefused|unreachable|could not connect|offline").containsMatchIn(low) ->
        "Could not reach the image backend. Check your connection or AI Settings."
      else -> return "Photoreal render failed: $detail"
    }
  return "$hint ($detail)"
}

internal fun AppHostFunctions.runPhotorealRender(store: StateStore, promptOverride: String?, tweakOverride: String?) {
  if (readBool(store, "photoRendering", false)) return
  val uploadB64 = photo3dUploadB64.get()
  if (uploadB64.isEmpty()) {
    showToast(store, "Capture a 3D photo first")
    return
  }
  val cap = resolvePhotoCapability(store)
  if (!cap.canPhotoreal) {
    if (readStr(store, "backendMode", "bridge").trim().lowercase(Locale.US) == "offline") {
      showToast(store, "Switch out of Offline mode in AI settings to render photoreal")
    }
    postState(store) { s ->
      s.setState("backendModalTab", "")
      s.setState("backendModalNotice", "")
      s.setState("backendModalContext", "")
      s.setState("photoSettingsOpen", "true")
      s.setState("backendModalOpen", "true")
      updateBackendStatus(s)
    }
    return
  }
  val basePrompt = (promptOverride ?: readStr(store, "photoScenePrompt", "")).trim()
  val tweak = (tweakOverride ?: readStr(store, "photoTweak", "")).trim()
  val fullPrompt = appendPhotoPromptTweak(basePrompt, tweak)
  val gen = photoRenderGen.incrementAndGet()
  postState(store) { s ->
    s.setState("photoRendering", "true")
    s.setState("photoPendingSource", "photoreal")
    s.setState("photoError", "")
    s.setState("photoErrorSource", "")
    if (readBool(s, "photoOpen", false)) {
      syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
    }
  }
  io.execute {
    runCatching {
        val rawImageBytes =
          when (cap.provider) {
            "gemini" -> callDirectGeminiPhotoreal(store, uploadB64, fullPrompt)
            "openai" -> callDirectOpenAiPhotoreal(store, uploadB64, fullPrompt)
            "bridge" -> {
              val base = normalizeBaseUrl(readStr(store, "bridgeUrl", DEFAULT_BRIDGE_URL))
              val body =
                JSONObject()
                  .put("imageBase64", uploadB64)
                  .put("mimeType", "image/png")
                  .put("prompt", basePrompt)
                  .put("tweak", tweak)
                  .toString()
                  .toByteArray(StandardCharsets.UTF_8)
              val (code, text) =
                httpRequest(
                  "POST",
                  apiUrl(base, "/project/photoreal"),
                  mapOf("Content-Type" to "application/json"),
                  body,
                )
              val json = runCatching { JSONObject(text) }.getOrNull()
              if (code !in 200..299 || json == null || json.optString("imageBase64").isEmpty()) {
                error(json?.optString("error")?.ifEmpty { null } ?: "Bridge HTTP $code")
              }
              Base64.decode(json.optString("imageBase64"), Base64.DEFAULT)
            }
            else -> error("Unsupported photoreal provider")
          }
        if (gen != photoRenderGen.get()) return@execute
        val bmp = BitmapFactory.decodeByteArray(rawImageBytes, 0, rawImageBytes.size)
          ?: error("Image model returned unreadable image")
        val pngBytes = encodeScaledPng(bmp, 4096)
        val previewBytes = encodeScaledPng(bmp, 1024)
        bmp.recycle()
        if (gen != photoRenderGen.get()) return@execute
        val previewDataUrl = "data:image/png;base64," + Base64.encodeToString(previewBytes, Base64.NO_WRAP)
        postState(store) { s ->
          if (gen != photoRenderGen.get()) return@postState
          photoRealBytes.set(pngBytes)
          s.setState("photoRealDataUrl", previewDataUrl)
          s.setState("photoRenderSource", "photoreal")
          s.setState("photoPendingSource", "")
          s.setState("photoViewMode", "split")
          s.setState("photoSplitPct", "50")
          s.setState("photoRendering", "false")
          s.setState("photoError", "")
          s.setState("photoErrorSource", "")
          syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
          showToast(s, "Photoreal render ready")
        }
      }
      .onFailure { e ->
        if (gen != photoRenderGen.get()) return@onFailure
        val friendly = formatPhotorealError(e.message ?: e.toString())
        postState(store) { s ->
          if (gen != photoRenderGen.get()) return@postState
          s.setState("photoRendering", "false")
          s.setState("photoPendingSource", "")
          s.setState("photoError", friendly)
          s.setState("photoErrorSource", "photoreal")
          if (readBool(s, "photoOpen", false)) {
            syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
          } else {
            showToast(s, friendly)
          }
        }
      }
  }
}

internal fun AppHostFunctions.runCyclesRender(store: StateStore, samplesOverride: Int?) {
  if (readBool(store, "photoRendering", false)) return
  if (!readBool(store, "bridgeConnected", false) || !bridgeCapabilities.contains("cycles")) {
    showToast(store, "Start the local bridge with --blender-bin blender to render with Cycles")
    return
  }
  if (!isBridgeProjectActive(store)) {
    showToast(store, "Cycles rendering requires an active bridge project")
    return
  }
  val portrait = resolvePhotoOrientation(store, null).equals("portrait", ignoreCase = true)
  val width = if (portrait) 960 else 1280
  val height = if (portrait) 1280 else 960
  val samples = (samplesOverride ?: 64).coerceIn(1, 512)
  val nav = readStr(store, "navigation", "orbit")
  val capFov = lastCapturedFovDeg
  val fovStr = if (nav == "walkthrough" || nav == "fly") readStr(store, "walkFov", "70") else readStr(store, "fieldOfView", "")
  val parsedFov = fovStr.replace("deg", "", ignoreCase = true).trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
  val fovDeg =
    when {
      capFov.isFinite() && capFov > 0.0 -> capFov
      parsedFov != null -> parsedFov
      nav == "walkthrough" || nav == "fly" -> 70.0
      else -> 30.0
    }
  val lensShiftY = readStr(store, "cameraLensShift", "0").trim().toDoubleOrNull()?.takeIf { it.isFinite() } ?: 0.0
  val orbit = readStr(store, "lastCameraOrbit", "").ifEmpty { readStr(store, "pinnedCameraOrbit", "") }
  val targetStr = lastCameraTarget.ifEmpty { readStr(store, "pinnedCameraTarget", "") }
  val curMood = readStr(store, "viewMood", "").trim()
  val mood = if (curMood.isNotEmpty() && !isNumericMood(curMood)) curMood else lastViewerMood
  val expNum = readStr(store, "viewExposure", "1.0").trim().toDoubleOrNull()
  val payload =
    JSONObject()
      .put("width", width)
      .put("height", height)
      .put("samples", samples)
      .put("fovDeg", fovDeg)
      .put("lensShiftY", lensShiftY)
      .put("orbit", orbit)
      .put("targetStr", targetStr)
      .put("mood", mood)
      .put("timeoutMs", 180_000)
  if (readBool(store, "hasSolar", false)) {
    val tod = readStr(store, "timeOfDay", "12").trim().toDoubleOrNull()
    if (tod != null && tod.isFinite()) payload.put("timeOfDay", tod)
  }
  if (expNum != null && expNum.isFinite() && expNum > 0.0) payload.put("exposure", expNum)
  if (nav == "walkthrough" || nav == "fly") {
    lastWalkPose.get()?.let { wp ->
      val ep = wp.optJSONArray("eyePosition")
      val yawDeg = wp.optDouble("yawDeg", Double.NaN)
      val pitchDeg = wp.optDouble("pitchDeg", Double.NaN)
      if (ep != null && ep.length() >= 3 && yawDeg.isFinite() && pitchDeg.isFinite()) {
        val ex = ep.optDouble(0, Double.NaN)
        val ey = ep.optDouble(1, Double.NaN)
        val ez = ep.optDouble(2, Double.NaN)
        if (ex.isFinite() && ey.isFinite() && ez.isFinite()) {
          val yaw = Math.toRadians(yawDeg)
          val pitch = Math.toRadians(pitchDeg)
          val cp = Math.cos(pitch)
          payload.put("position", JSONArray().put(ex).put(ey).put(ez))
          payload.put(
            "target",
            JSONArray()
              .put(ex - Math.sin(yaw) * cp * 5.0)
              .put(ey + Math.sin(pitch) * 5.0)
              .put(ez - Math.cos(yaw) * cp * 5.0),
          )
        }
      }
    }
  }
  val gen = photoRenderGen.incrementAndGet()
  postState(store) { s ->
    s.setState("photoRendering", "true")
    s.setState("photoPendingSource", "cycles")
    s.setState("photoError", "")
    s.setState("photoErrorSource", "")
    if (readBool(s, "photoOpen", false)) {
      syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
    }
  }
  val bodyBytes = payload.toString().toByteArray(StandardCharsets.UTF_8)
  io.execute {
    runCatching {
        val base = normalizeBaseUrl(readStr(store, "bridgeUrl", DEFAULT_BRIDGE_URL))
        val (code, text) =
          httpRequest(
            "POST",
            apiUrl(base, "/project/render-cycles"),
            mapOf("Content-Type" to "application/json"),
            bodyBytes,
            readTimeoutMs = 210_000,
          )
        val json = runCatching { JSONObject(text) }.getOrNull()
        if (code !in 200..299 || json == null || json.optString("imageBase64").isEmpty()) {
          error(json?.optString("error")?.ifEmpty { null } ?: "Bridge HTTP $code")
        }
        val rawBytes = Base64.decode(json.optString("imageBase64"), Base64.DEFAULT)
        if (gen != photoRenderGen.get()) return@execute
        val bmp = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size)
          ?: error("Cycles renderer returned unreadable image")
        val pngBytes = encodeScaledPng(bmp, 4096)
        val previewBytes = encodeScaledPng(bmp, 1024)
        bmp.recycle()
        if (gen != photoRenderGen.get()) return@execute
        val previewDataUrl = "data:image/png;base64," + Base64.encodeToString(previewBytes, Base64.NO_WRAP)
        postState(store) { s ->
          if (gen != photoRenderGen.get()) return@postState
          photoRealBytes.set(pngBytes)
          s.setState("photoRealDataUrl", previewDataUrl)
          s.setState("photoRenderSource", "cycles")
          s.setState("photoPendingSource", "")
          s.setState("photoViewMode", "split")
          s.setState("photoSplitPct", "50")
          s.setState("photoRendering", "false")
          s.setState("photoError", "")
          s.setState("photoErrorSource", "")
          syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
          showToast(s, "Cycles render ready")
        }
      }
      .onFailure { e ->
        if (gen != photoRenderGen.get()) return@onFailure
        val msg = e.message ?: e.toString()
        postState(store) { s ->
          if (gen != photoRenderGen.get()) return@postState
          s.setState("photoRendering", "false")
          s.setState("photoPendingSource", "")
          s.setState("photoError", msg)
          s.setState("photoErrorSource", "cycles")
          if (readBool(s, "photoOpen", false)) {
            syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
          } else {
            showToast(s, msg)
          }
        }
      }
  }
}

internal fun AppHostFunctions.formatTime12h(hour: Double): String {
  val clamped = max(0.0, min(24.0, hour))
  val totalMin = (clamped * 60.0).roundToInt() % (24 * 60)
  val h24 = totalMin / 60
  val min = totalMin % 60
  val suffix = if (h24 >= 12) "PM" else "AM"
  val h12 = if (h24 % 12 == 0) 12 else h24 % 12
  return String.format(Locale.US, "%d:%02d %s", h12, min, suffix)
}

internal fun AppHostFunctions.formatSolarDateHuman(dateStr: String): String {
  val m = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$").matchEntire(dateStr.trim()) ?: return dateStr.trim()
  val mon = m.groupValues[2].toIntOrNull() ?: return dateStr.trim()
  val day = m.groupValues[3].toIntOrNull() ?: return dateStr.trim()
  if (mon !in 1..12 || day !in 1..31) return dateStr.trim()
  return "${PHOTO_MONTHS[mon - 1]} $day"
}

internal fun AppHostFunctions.computeSolarPosition(
  latitude: Double,
  longitude: Double,
  tzOffsetHours: Double,
  dateStr: String,
  timeOfDay: Double,
): Triple<Double, Double, String> {
  var dayOfYear = 172
  val m = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$").matchEntire(dateStr.trim())
  if (m != null) {
    val cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"))
    cal.set(m.groupValues[1].toInt(), m.groupValues[2].toInt() - 1, m.groupValues[3].toInt())
    dayOfYear = max(1, min(366, cal.get(Calendar.DAY_OF_YEAR)))
  }
  val deg2rad = Math.PI / 180.0
  val rad2deg = 180.0 / Math.PI
  val gamma = (2.0 * Math.PI * (dayOfYear - 1)) / 365.0
  val eqTimeMin =
    229.18 *
      (0.000075 +
        0.001868 * cos(gamma) -
        0.032077 * sin(gamma) -
        0.014615 * cos(2.0 * gamma) -
        0.040849 * sin(2.0 * gamma))
  val decl =
    0.006918 -
      0.399912 * cos(gamma) +
      0.070257 * sin(gamma) -
      0.006758 * cos(2.0 * gamma) +
      0.000907 * sin(2.0 * gamma) -
      0.002697 * cos(3.0 * gamma) +
      0.00148 * sin(3.0 * gamma)
  val trueSolarMin = timeOfDay * 60.0 + eqTimeMin + 4.0 * longitude - 60.0 * tzOffsetHours
  val haDeg = trueSolarMin / 4.0 - 180.0
  val ha = haDeg * deg2rad
  val latRad = latitude * deg2rad
  val sinEl = max(-1.0, min(1.0, sin(latRad) * sin(decl) + cos(latRad) * cos(decl) * cos(ha)))
  val elRad = asin(sinEl)
  val elevationDeg = elRad * rad2deg
  val cosEl = max(1e-6, cos(elRad))
  val cosAz = (sin(decl) - sin(latRad) * sinEl) / (max(1e-6, cos(latRad)) * cosEl)
  val azBase = acos(max(-1.0, min(1.0, cosAz))) * rad2deg
  val azimuthDeg = if (haDeg > 0.0) (360.0 - azBase) % 360.0 else azBase % 360.0
  val compass = PHOTO_COMPASS_8[((azimuthDeg / 45.0).roundToInt() % 8 + 8) % 8]
  return Triple(elevationDeg, azimuthDeg, compass)
}

internal fun AppHostFunctions.formatSolarLightingCue(
  hasSolar: Boolean,
  solarDate: String,
  timeOfDay: Double,
  solarLatitude: Double,
  solarLongitude: Double,
  solarTz: Double,
  mood: String,
): String {
  val cleanMood = mood.trim()
  if (!hasSolar) {
    return if (cleanMood.isNotEmpty()) {
      "$cleanMood lighting with natural physically-based shadows and reflections"
    } else {
      "natural architectural/studio daylight with realistic soft shadows and physically-based material reflections"
    }
  }
  val dateLabel = formatSolarDateHuman(solarDate)
  val timeLabel = formatTime12h(timeOfDay)
  val (elevationDeg, _, compass) =
    computeSolarPosition(solarLatitude, solarLongitude, solarTz, solarDate, timeOfDay)
  val prefix = if (dateLabel.isNotEmpty()) "$dateLabel, $timeLabel" else timeLabel
  val skyPart =
    when {
      elevationDeg > 1.0 -> "sun ${elevationDeg.roundToInt()}° $compass"
      elevationDeg >= -6.0 ->
        "${if (timeOfDay < 12.0) "dawn" else "dusk"} civil twilight with warm interior/exterior fixtures"
      else -> "night sky with warm illuminated interior/exterior fixtures"
    }
  return if (cleanMood.isNotEmpty()) "$prefix, $skyPart, mood: $cleanMood" else "$prefix, $skyPart"
}

internal fun AppHostFunctions.humanizeSceneCue(raw: String): String {
  val s = raw.trim()
  if (s.isEmpty() || s.startsWith("__") || s.startsWith("Batch_", ignoreCase = true)) return ""
  if (PHOTO_NOISE_NAME_RE.matches(s)) return ""
  val cleaned =
    s.replace(Regex("(?:[_\\s#-]+)?\\d+$"), "")
      .replace(Regex("([a-z0-9])([A-Z])"), "$1 $2")
      .replace(Regex("[_-]+"), " ")
      .replace(Regex("\\s+"), " ")
      .trim()
      .lowercase(Locale.US)
  if (cleaned.length < 2 || PHOTO_NOISE_NAME_RE.matches(cleaned)) return ""
  return cleaned
}

internal fun AppHostFunctions.dedupeSceneCues(rawNames: List<String>, maxCount: Int = 20): List<String> {
  val cap = max(1, min(25, maxCount))
  val out = mutableListOf<String>()
  val seen = LinkedHashSet<String>()
  for (raw in rawNames) {
    if (out.size >= cap) break
    val h = humanizeSceneCue(raw)
    if (h.isEmpty() || !seen.add(h)) continue
    out.add(h)
  }
  return out
}

internal fun AppHostFunctions.formatCameraLensCue(fovDeg: Double, navigation: String, bookmarkName: String): String {
  val nav = navigation.trim().lowercase(Locale.US)
  val isWalk = nav == "walkthrough" || nav == "fly"
  val fov = if (fovDeg.isFinite() && fovDeg in 10.0..130.0) fovDeg else if (isWalk) 70.0 else 30.0
  val lens =
    when {
      fov <= 45.0 -> "~${(24.0 / (2.0 * tan(fov * Math.PI / 360.0))).roundToInt()}mm architectural"
      fov >= 60.0 -> {
        val mm = max(16, min(28, (36.0 / (2.0 * tan(fov * Math.PI / 360.0))).roundToInt()))
        "~${mm}mm wide interior"
      }
      else -> "~${(24.0 / (2.0 * tan(fov * Math.PI / 360.0))).roundToInt()}mm standard"
    }
  val viewMode = if (isWalk) "eye-level walkthrough" else "orbit overview"
  val bm = bookmarkName.trim()
  val base = "$viewMode, ${fov.roundToInt()}° FOV ($lens)"
  return if (bm.isNotEmpty()) "$base, active view: \"$bm\"" else base
}

internal fun AppHostFunctions.buildPhotorealScenePrompt(
  title: String,
  subtitle: String,
  fovDeg: Double,
  navigation: String,
  bookmarkName: String,
  hasSolar: Boolean,
  solarDate: String,
  timeOfDay: Double,
  solarLatitude: Double,
  solarLongitude: Double,
  solarTz: Double,
  mood: String,
  visibleNames: List<String>,
): String {
  val lines = mutableListOf(PHOTOREAL_GEOMETRY_LOCK, "")
  val cleanTitle = title.trim()
  val cleanSub = subtitle.trim()
  if (cleanTitle.isNotEmpty() && !cleanTitle.equals("Three-Live Studio", ignoreCase = true)) {
    lines.add("Subject: ${if (cleanSub.isNotEmpty()) "$cleanTitle ($cleanSub)" else cleanTitle}.")
  }
  lines.add("Camera: ${formatCameraLensCue(fovDeg, navigation, bookmarkName)}.")
  lines.add(
    "Lighting: ${formatSolarLightingCue(hasSolar, solarDate, timeOfDay, solarLatitude, solarLongitude, solarTz, mood)}."
  )
  val cues = dedupeSceneCues(visibleNames, 20)
  if (cues.isNotEmpty()) {
    lines.add("Visible elements & materials: ${cues.joinToString(", ")}.")
  }
  lines.add(
    "Keep window glazing, mullions, trims, proportions, and sightlines strictly faithful to the source render " +
      "while upgrading surface micro-texture, global illumination, soft contact shadows, glass reflections, and foliage realism."
  )
  return lines.joinToString("\n")
}

internal fun AppHostFunctions.appendPhotoPromptTweak(basePrompt: String, tweak: String): String {
  val base = basePrompt.trim()
  val cleanTweak = tweak.trim()
  if (cleanTweak.isEmpty()) return base
  return if (base.isNotEmpty()) "$base\n\nUSER TWEAKS:\n$cleanTweak" else "USER TWEAKS:\n$cleanTweak"
}

internal fun AppHostFunctions.formatPhotoFilename(sceneTitle: String, variant: String): String {
  val slug =
    sceneTitle
      .trim()
      .lowercase(Locale.US)
      .replace(Regex("[^a-z0-9]+"), "-")
      .trim('-')
      .take(48)
      .ifEmpty { "scene" }
  val cal = Calendar.getInstance()
  val stamp =
    String.format(
      Locale.US,
      "%04d%02d%02d_%02d%02d",
      cal.get(Calendar.YEAR),
      cal.get(Calendar.MONTH) + 1,
      cal.get(Calendar.DAY_OF_MONTH),
      cal.get(Calendar.HOUR_OF_DAY),
      cal.get(Calendar.MINUTE),
    )
  val suffix =
    when (variant.lowercase(Locale.US)) {
      "photoreal" -> "_photoreal"
      "cycles" -> "_cycles"
      else -> ""
    }
  return "${slug}_${stamp}${suffix}.png"
}

internal fun AppHostFunctions.resolveGeminiImageEndpoint(store: StateStore, creds: PhotoDirectCredentials): String {
  val model = creds.imageModel
  val custom = if (creds.allowDirectEndpoint) readStr(store, "directEndpoint", "").trim() else ""
  if (custom.contains(":generateContent", ignoreCase = true)) return custom
  if (custom.isNotEmpty()) {
    val origin = runCatching {
      val u = URL(custom)
      val port = if (u.port > 0) ":${u.port}" else ""
      "${u.protocol}://${u.host}$port"
    }.getOrNull()
    if (origin != null) {
      return "$origin/v1beta/models/${URLEncoder.encode(model, "UTF-8")}:generateContent"
    }
  }
  return "https://generativelanguage.googleapis.com/v1beta/models/${URLEncoder.encode(model, "UTF-8")}:generateContent"
}

internal fun AppHostFunctions.resolveOpenAiImageEditEndpoint(store: StateStore, creds: PhotoDirectCredentials): String {
  val custom = if (creds.allowDirectEndpoint) readStr(store, "directEndpoint", "").trim() else ""
  if (custom.contains("/images/edits", ignoreCase = true)) return custom
  if (custom.isNotEmpty()) {
    val origin = runCatching {
      val u = URL(custom)
      val port = if (u.port > 0) ":${u.port}" else ""
      "${u.protocol}://${u.host}$port"
    }.getOrNull()
    if (origin != null) return "$origin/v1/images/edits"
  }
  return "https://api.openai.com/v1/images/edits"
}

internal fun AppHostFunctions.callDirectGeminiPhotoreal(store: StateStore, uploadB64: String, fullPrompt: String): ByteArray {
  val creds = resolvePhotoDirectCredentials(store, "gemini")
  val key = creds.apiKey
  if (key.isEmpty()) error("Gemini API key required")
  val url = resolveGeminiImageEndpoint(store, creds)
  if (!isAllowedDirectEndpoint(url)) error("Endpoint must be https:// or http://localhost")
  val parts =
    JSONArray()
      .put(JSONObject().put("text", fullPrompt))
      .put(JSONObject().put("inlineData", JSONObject().put("mimeType", "image/png").put("data", uploadB64)))
  val body =
    JSONObject()
      .put("contents", JSONArray().put(JSONObject().put("parts", parts)))
      .put("generationConfig", JSONObject().put("responseModalities", JSONArray().put("IMAGE").put("TEXT")))
      .toString()
      .toByteArray(StandardCharsets.UTF_8)
  val (code, text) =
    httpRequest("POST", url, mapOf("Content-Type" to "application/json", "x-goog-api-key" to key), body)
  val json = runCatching { JSONObject(text) }.getOrNull()
  if (code !in 200..299) {
    val msg = json?.optJSONObject("error")?.optString("message")?.ifEmpty { null } ?: text.take(240)
    error("Gemini HTTP $code: $msg")
  }
  val candidates = json?.optJSONArray("candidates") ?: JSONArray()
  for (i in 0 until candidates.length()) {
    val cParts = candidates.optJSONObject(i)?.optJSONObject("content")?.optJSONArray("parts") ?: continue
    for (j in 0 until cParts.length()) {
      val p = cParts.optJSONObject(j) ?: continue
      val inline = p.optJSONObject("inlineData") ?: p.optJSONObject("inline_data") ?: continue
      val data = inline.optString("data", "")
      if (data.isNotEmpty()) return Base64.decode(data, Base64.DEFAULT)
    }
  }
  error("Gemini returned no image data")
}

internal fun AppHostFunctions.callDirectOpenAiPhotoreal(store: StateStore, uploadB64: String, fullPrompt: String): ByteArray {
  val creds = resolvePhotoDirectCredentials(store, "openai")
  val key = creds.apiKey
  val model = creds.imageModel
  if (key.isEmpty()) error("OpenAI API key required")
  val url = resolveOpenAiImageEditEndpoint(store, creds)
  if (!isAllowedDirectEndpoint(url)) error("Endpoint must be https:// or http://localhost")
  val boundary = "----ThreeLivePhoto${System.currentTimeMillis()}"
  val imageBytes = Base64.decode(uploadB64, Base64.DEFAULT)
  val body =
    ByteArrayOutputStream().apply {
      fun writeField(name: String, value: String) {
        write("--$boundary\r\n".toByteArray(StandardCharsets.UTF_8))
        write("Content-Disposition: form-data; name=\"$name\"\r\n\r\n".toByteArray(StandardCharsets.UTF_8))
        write(value.toByteArray(StandardCharsets.UTF_8))
        write("\r\n".toByteArray(StandardCharsets.UTF_8))
      }
      writeField("model", model)
      writeField("prompt", fullPrompt)
      write("--$boundary\r\n".toByteArray(StandardCharsets.UTF_8))
      write("Content-Disposition: form-data; name=\"image\"; filename=\"scene.png\"\r\n".toByteArray(StandardCharsets.UTF_8))
      write("Content-Type: image/png\r\n\r\n".toByteArray(StandardCharsets.UTF_8))
      write(imageBytes)
      write("\r\n--$boundary--\r\n".toByteArray(StandardCharsets.UTF_8))
    }.toByteArray()
  val (code, text) =
    httpRequest(
      "POST",
      url,
      mapOf(
        "Authorization" to "Bearer $key",
        "Content-Type" to "multipart/form-data; boundary=$boundary",
      ),
      body,
    )
  val json = runCatching { JSONObject(text) }.getOrNull()
  if (code !in 200..299) {
    val msg = json?.optJSONObject("error")?.optString("message")?.ifEmpty { null } ?: text.take(240)
    error("OpenAI HTTP $code: $msg")
  }
  val item = json?.optJSONArray("data")?.optJSONObject(0)
  val b64 = item?.optString("b64_json", "").orEmpty()
  if (b64.isNotEmpty()) return Base64.decode(b64, Base64.DEFAULT)
  val imgUrl = item?.optString("url", "").orEmpty()
  if (imgUrl.isNotEmpty()) {
    val conn = URL(imgUrl).openConnection() as HttpURLConnection
    conn.connectTimeout = 15_000
    conn.readTimeout = HTTP_TIMEOUT_MS
    return try {
      if (conn.responseCode !in 200..299) error("Failed to fetch output image: HTTP ${conn.responseCode}")
      conn.inputStream.use { it.readBytes() }
    } finally {
      conn.disconnect()
    }
  }
  error("OpenAI returned no image data")
}
