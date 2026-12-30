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

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Looper
import android.util.Base64
import com.google.aetherux.render.StateStore
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.zip.Deflater
import java.util.zip.Inflater
import kotlin.math.PI
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.tan
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.postState(store: StateStore, block: (StateStore) -> Unit) {
  if (Looper.myLooper() == Looper.getMainLooper()) block(store)
  else mainHandler.post { block(store) }
}

internal fun AppHostFunctions.readStr(store: StateStore, key: String, fallback: String): String =
  store.getState(key) ?: fallback

internal fun AppHostFunctions.readBool(store: StateStore, key: String, fallback: Boolean): Boolean =
  when (store.getState(key)?.lowercase(Locale.US)) {
    "true", "1" -> true
    "false", "0" -> false
    else -> fallback
  }

internal fun AppHostFunctions.readInt(store: StateStore, key: String, fallback: Int): Int =
  store.getState(key)?.toIntOrNull() ?: fallback

internal fun AppHostFunctions.readDouble(store: StateStore, key: String, fallback: Double): Double =
  store.getState(key)?.toDoubleOrNull() ?: fallback

internal fun AppHostFunctions.readJsonArray(store: StateStore, key: String): JSONArray =
  runCatching { JSONArray(store.getState(key) ?: "[]") }.getOrElse { JSONArray() }

internal fun AppHostFunctions.parseStringArray(raw: String?): List<String> {
  if (raw.isNullOrBlank()) return emptyList()
  return runCatching {
      val arr = JSONArray(raw)
      (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotEmpty() } }
    }
    .getOrDefault(emptyList())
}

internal fun AppHostFunctions.showToast(store: StateStore, msg: String) {
  mainHandler.post {
    toastRunnable?.let { mainHandler.removeCallbacks(it) }
    toastRunnable = null
    store.setState("toastMessage", msg)
    if (msg.isNotEmpty()) {
      val r = Runnable {
        toastRunnable = null
        if (readStr(store, "toastMessage", "") == msg) {
          store.setState("toastMessage", "")
        }
      }
      toastRunnable = r
      mainHandler.postDelayed(r, 3600L)
    }
  }
}

internal fun AppHostFunctions.normalizeBaseUrl(raw: String): String = raw.trim().trimEnd('/')

internal fun AppHostFunctions.apiUrl(base: String, endpoint: String): String {
  if (endpoint.startsWith("http://") || endpoint.startsWith("https://")) return endpoint
  val b = normalizeBaseUrl(base)
  val p = if (endpoint.startsWith("/")) endpoint else "/$endpoint"
  return if (b.isNotEmpty()) "$b$p" else p
}

internal fun AppHostFunctions.normalizeProvider(raw: String): String =
  when (raw.trim().lowercase(Locale.US)) {
    "gemini", "openai", "anthropic", "openai-compatible" -> raw.trim().lowercase(Locale.US)
    "custom" -> "openai-compatible"
    else -> "gemini"
  }

internal fun AppHostFunctions.isLoopbackUrl(raw: String): Boolean =
  runCatching {
      val h = URL(raw).host.lowercase(Locale.US)
      h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "[::1]" || h.endsWith(".localhost")
    }
    .getOrDefault(false)

internal fun AppHostFunctions.isAllowedDirectEndpoint(raw: String): Boolean =
  runCatching {
      val u = URL(raw.trim())
      u.protocol == "https" || (u.protocol == "http" && isLoopbackUrl(u.toString()))
    }
    .getOrDefault(false)

internal fun AppHostFunctions.isShareableRemoteModelUrl(raw: String): Boolean =
  runCatching {
      val u = URL(raw.trim())
      u.protocol.equals("https", ignoreCase = true) && !isLoopbackUrl(u.toString())
    }
    .getOrDefault(false)

internal fun AppHostFunctions.buildShareableModelUrl(modelUrl: String, configUrl: String = activeModelConfigUrl): String? {
  val trimmed = modelUrl.trim()
  if (!isShareableRemoteModelUrl(trimmed)) return null
  val encModel = URLEncoder.encode(trimmed, "UTF-8").replace("+", "%20")
  val cfg = configUrl.trim()
  return if (isShareableRemoteModelUrl(cfg)) {
    val encCfg = URLEncoder.encode(cfg, "UTF-8").replace("+", "%20")
    "${PUBLIC_STUDIO_URL}?model=$encModel&config=$encCfg"
  } else {
    "${PUBLIC_STUDIO_URL}?model=$encModel"
  }
}

internal fun AppHostFunctions.isDirectReady(store: StateStore): Boolean {
  val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
  val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
  val endpoint = readStr(store, "directEndpoint", "").trim().ifEmpty { def.endpoint }
  val key = readStr(store, "directApiKey", "").trim()
  if (endpoint.isEmpty() || !isAllowedDirectEndpoint(endpoint)) return false
  if (def.requiresKey && key.isEmpty()) return false
  return true
}

internal fun AppHostFunctions.optNullableString(obj: JSONObject, key: String, fallback: String = ""): String =
  if (obj.isNull(key)) fallback else obj.optString(key, fallback)

internal fun AppHostFunctions.normalizeSetupRunner(raw: String): String =
  when (raw.trim().lowercase(Locale.US)) {
    "antigravity", "agy" -> "antigravity"
    "claude-code", "claude" -> "claude-code"
    "codex" -> "codex"
    "gemini-cli", "gemini" -> "gemini-cli"
    "watch" -> "watch"
    "custom" -> "custom"
    else -> "antigravity"
  }

internal fun AppHostFunctions.buildBridgeSetupCmd(runnerRaw: String): String =
  when (val runner = normalizeSetupRunner(runnerRaw)) {
    "watch" -> "node apps/studio/bridge/cli.mjs --watch --project ."
    "custom" -> "node apps/studio/bridge/cli.mjs --runner custom --agent-cmd \"<cmd>\" --project ."
    else -> "node apps/studio/bridge/cli.mjs --runner $runner --project ."
  }

internal fun AppHostFunctions.buildBridgeMcpCmd(rawUrl: String): String {
  val base = normalizeBaseUrl(rawUrl)
  return if (base.isNotEmpty() && base != DEFAULT_BRIDGE_URL) {
    "node apps/studio/bridge/cli.mjs mcp --url $base"
  } else {
    "node apps/studio/bridge/cli.mjs mcp"
  }
}

internal fun AppHostFunctions.applySelection(store: StateStore, selections: JSONArray) {
  val names = mutableListOf<String>()
  for (i in 0 until selections.length()) {
    val m = selections.optJSONObject(i)?.optString("mesh")?.take(200) ?: continue
    if (m.isNotEmpty() && m !in names) names.add(m)
    if (names.size >= MAX_SELECTED_MESHES) break
  }
  val encoded =
    when {
      names.isEmpty() -> ""
      names.size == 1 && !names[0].trimStart().startsWith("[") -> names[0]
      else -> JSONArray(names).toString()
    }
  postState(store) {
    it.setState("selections", selections.toString())
    it.setState("selectedMeshes", encoded)
  }
  syncBridgeContext(store, selections)
}

internal fun AppHostFunctions.buildLayerRowsJson(
  layers: List<String>,
  hidden: List<String>,
  solo: String,
  filter: String = "",
): String {
  val hiddenSet = hidden.toSet()
  val q = filter.trim().lowercase(Locale.US)
  val arr = JSONArray()
  for (name in layers) {
    if (q.isNotEmpty() && !name.lowercase(Locale.US).contains(q)) continue
    val isHidden = if (solo.isNotEmpty()) solo != name else name in hiddenSet
    arr.put(JSONObject().put("name", name).put("hidden", isHidden).put("solo", solo == name))
  }
  return arr.toString()
}

internal fun AppHostFunctions.applyLayerState(
  s: StateStore,
  layers: List<String>,
  hidden: List<String>,
  solo: String,
  filter: String,
) {
  val list = layers.filter { it.isNotEmpty() }
  val layerSet = list.toSet()
  val cleanHidden = LinkedHashSet<String>()
  for (h in hidden) {
    if (h in layerSet) cleanHidden.add(h)
  }
  val hiddenList = cleanHidden.toList()
  val cleanSolo = if (solo in layerSet) solo else ""
  val visibleCount = if (cleanSolo.isNotEmpty()) 1 else max(0, list.size - hiddenList.size)
  val hiddenCount = max(0, list.size - visibleCount)
  s.setState("layerNames", JSONArray(list).toString())
  s.setState("hiddenLayerList", JSONArray(hiddenList).toString())
  s.setState("hiddenLayersStr", hiddenList.joinToString(","))
  s.setState("soloLayer", cleanSolo)
  s.setState("layerFilter", filter)
  s.setState("visibleLayerCount", visibleCount.toString())
  s.setState("hiddenLayerCount", hiddenCount.toString())
  s.setState("layerRows", buildLayerRowsJson(list, hiddenList, cleanSolo, filter))
  if (list.isEmpty()) {
    s.setState("layersOpen", "false")
  }
}

internal fun AppHostFunctions.formatBytes(bytes: Long): String =
  when {
    bytes < 1024L -> "$bytes B"
    bytes < 1024L * 1024L -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
    else -> String.format(Locale.US, "%.2f MB", bytes / (1024.0 * 1024.0))
  }

internal fun AppHostFunctions.formatHour(h: Double): String {
  val clamped = ((h % 24.0) + 24.0) % 24.0
  val hh = floor(clamped).toInt()
  val mm = ((clamped - hh) * 60.0).roundToInt()
  val fh = if (mm == 60) (hh + 1) % 24 else hh
  val fm = if (mm == 60) 0 else mm
  return String.format(Locale.US, "%02d:%02d", fh, fm)
}

internal fun AppHostFunctions.computeSunHours(latDeg: Double, lonDeg: Double, tz: Double, isoDate: String): Pair<Double, Double> {
  val lat = max(-89.0, min(89.0, latDeg))
  val parts = isoDate.split("-")
  val doy =
    if (parts.size == 3) {
      runCatching { java.time.LocalDate.of(parts[0].toInt(), parts[1].toInt(), parts[2].toInt()).dayOfYear }
        .getOrDefault(172)
    } else 172
  val rad = Math.PI / 180.0
  val decl = 23.44 * rad * sin((2.0 * Math.PI / 365.0) * (doy - 81))
  val cosH = max(-1.0, min(1.0, -kotlin.math.tan(lat * rad) * kotlin.math.tan(decl) - 0.0145 / (cos(lat * rad) * cos(decl))))
  val halfDay = (acos(cosH) / rad) / 15.0
  val noon = 12.0 + (tz * 15.0 - lonDeg) / 15.0
  return Pair(max(0.5, min(11.5, noon - halfDay)), max(12.5, min(23.5, noon + halfDay)))
}

internal fun AppHostFunctions.localIsoDate(): String {
  val c = Calendar.getInstance()
  return String.format(
    Locale.US,
    "%04d-%02d-%02d",
    c.get(Calendar.YEAR),
    c.get(Calendar.MONTH) + 1,
    c.get(Calendar.DAY_OF_MONTH),
  )
}

internal fun AppHostFunctions.localTzOffsetHours(): Double =
  TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 3600000.0

internal fun AppHostFunctions.applySolarMeta(store: StateStore, solar: JSONObject, preserveUserTime: Boolean) {
  if (!solar.has("latitude")) return
  val lat = solar.optDouble("latitude", Double.NaN)
  if (lat.isNaN()) return
  val lon = solar.optDouble("longitude", 0.0)
  val fallbackTz =
    when {
      solar.has("tzOffsetHours") && !solar.isNull("tzOffsetHours") ->
        solar.optDouble("tzOffsetHours", localTzOffsetHours())
      solar.has("tz") && !solar.isNull("tz") -> solar.optDouble("tz", localTzOffsetHours())
      else -> localTzOffsetHours()
    }.let { if (it.isFinite()) it else localTzOffsetHours() }
  val tz = if (preserveUserTime) readDouble(store, "solarTz", fallbackTz) else fallbackTz
  val north = if (solar.has("northYawDeg")) solar.optDouble("northYawDeg", 0.0) else solar.optDouble("northYaw", 0.0)
  val authoredDate = if (solar.has("date") && !solar.isNull("date")) solar.optString("date", "").trim() else ""
  val fallbackDate = authoredDate.ifEmpty { localIsoDate() }
  val dateStr =
    if (preserveUserTime) readStr(store, "solarDate", fallbackDate).trim().ifEmpty { fallbackDate }
    else fallbackDate
  val rawTod =
    if (solar.has("timeOfDay") && !solar.isNull("timeOfDay"))
      solar.optDouble("timeOfDay", DEFAULT_TIME_OF_DAY)
    else DEFAULT_TIME_OF_DAY
  val fallbackTod = if (rawTod.isFinite()) rawTod else DEFAULT_TIME_OF_DAY
  val tod = if (preserveUserTime) readDouble(store, "timeOfDay", fallbackTod) else fallbackTod
  val (sr, ss) = computeSunHours(lat, lon, tz, dateStr)
  store.setState("hasSolar", "true")
  store.setState("solarLatitude", lat.toString())
  store.setState("solarLongitude", lon.toString())
  store.setState("solarTz", tz.toString())
  store.setState("northYaw", north.toString())
  store.setState("solarDate", dateStr)
  val prevExpr = if (preserveUserTime) readStr(store, "timeOfDayExpr", "").trim() else ""
  store.setState("timeOfDay", tod.toString())
  store.setState("timeOfDayExpr", prevExpr.ifEmpty { tod.toString() })
  store.setState("timeOfDayLabel", formatHour(tod))
  store.setState("sunriseHour", sr.toString())
  store.setState("sunsetHour", ss.toString())
  store.setState("sunriseLabel", formatHour(sr))
  store.setState("sunsetLabel", formatHour(ss))
}

internal fun AppHostFunctions.httpRequest(
  method: String,
  urlStr: String,
  headers: Map<String, String> = emptyMap(),
  body: ByteArray? = null,
  readTimeoutMs: Int = HTTP_TIMEOUT_MS,
): Pair<Int, String> {
  val conn = URL(urlStr).openConnection() as HttpURLConnection
  conn.requestMethod = method
  conn.connectTimeout = 15_000
  conn.readTimeout = readTimeoutMs
  for ((k, v) in headers) conn.setRequestProperty(k, v)
  if (body != null) {
    conn.doOutput = true
    conn.outputStream.use { it.write(body) }
  }
  return try {
    val code = conn.responseCode
    val stream = if (code in 200..299) conn.inputStream else conn.errorStream
    val text = stream?.bufferedReader(StandardCharsets.UTF_8)?.use { it.readText() } ?: ""
    Pair(code, text)
  } finally {
    conn.disconnect()
  }
}

internal fun AppHostFunctions.canShareBridgeEntry(entryFile: String, sourceFiles: JSONArray): Boolean {
  val trimmed = entryFile.trim().lowercase(Locale.US)
  if (trimmed.isEmpty() || (!trimmed.endsWith(".js") && !trimmed.endsWith(".mjs"))) return false
  var nonPatchCount = 0
  for (i in 0 until sourceFiles.length()) {
    val pathStr = sourceFiles.optJSONObject(i)?.optString("path", "")?.replace("\\", "/") ?: ""
    if (pathStr != "src/patches.js") nonPatchCount++
  }
  return nonPatchCount <= 1
}

internal fun AppHostFunctions.isAllowedSampleFile(file: File): Boolean {
  val allowedDir = File(appContext.cacheDir, "samples/pacific-adu").canonicalPath + File.separator
  return file.canonicalPath.startsWith(allowedDir)
}

internal fun AppHostFunctions.classifyEditTier(prompt: String, selections: JSONArray, mode: String, hasSource: Boolean): String {
  val norm = mode.lowercase(Locale.US)
  if (norm == "fast" || norm == "patch") return "tier1"
  if (norm == "full") return "tier2"
  if (!hasSource) return "tier1"
  val hasSel = selections.length() > 0
  if (tier2Cues.containsMatchIn(prompt)) return "tier2"
  if (hasSel && tier1RemoveCues.containsMatchIn(prompt)) return "tier1"
  if (hasSel && tier1ReplaceCues.containsMatchIn(prompt)) return "tier1"
  if (tier1AddCues.containsMatchIn(prompt) && prompt.length <= 200) return "tier1"
  return "tier2"
}

internal fun AppHostFunctions.parsePatchJson(raw: String): JSONObject {
  var s = raw.trim()
  Regex("```(?:json)?\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE).find(s)?.let { s = it.groupValues[1].trim() }
  val first = s.indexOf('{')
  val last = s.lastIndexOf('}')
  if (first >= 0 && last > first) s = s.substring(first, last + 1)
  val obj = JSONObject(s)
  val op = obj.optString("op").trim().lowercase(Locale.US)
  if (op != "remove" && op != "append" && op != "replace") error("Unsupported patch op: $op")
  obj.put("op", op)
  return obj
}

internal fun AppHostFunctions.extractJsBlock(raw: String): String {
  val s = raw.trim()
  val match = Regex("```(?:js|javascript|mjs)?\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE).find(s)
  if (match != null) return match.groupValues[1].trim()
  val open = Regex("^```(?:js|javascript|mjs)?\\s*\\r?\\n([\\s\\S]*)$", RegexOption.IGNORE_CASE).find(s)
  return open?.groupValues?.get(1)?.trim() ?: s
}

internal fun AppHostFunctions.resolveAnthropicMaxTokens(model: String): Int {
  val m = model.lowercase(Locale.US)
  if (Regex("^claude-3-(?:opus|sonnet|haiku)(?:[-@]|$)").containsMatchIn(m)) return 4096
  if (Regex("^claude-3[.-]5").containsMatchIn(m)) return 8192
  return 12000
}

internal fun AppHostFunctions.stripYamlFrontmatter(raw: String): String =
  raw.replaceFirst(Regex("^---\\r?\\n[\\s\\S]*?\\r?\\n---\\r?\\n*"), "").trim()

internal fun AppHostFunctions.guessMediaMime(name: String): String {
  val low = name.lowercase(Locale.US)
  return when {
    low.endsWith(".pdf") -> "application/pdf"
    low.endsWith(".jpg") || low.endsWith(".jpeg") -> "image/jpeg"
    low.endsWith(".webp") -> "image/webp"
    low.endsWith(".gif") -> "image/gif"
    else -> "image/png"
  }
}

internal fun AppHostFunctions.promptToSlug(prompt: String): String {
  val stop = setOf("a", "an", "the", "of", "with", "in", "on", "and", "to", "for")
  val words =
    prompt
      .lowercase(Locale.US)
      .replace(Regex("[^a-z0-9\\s]+"), " ")
      .trim()
      .split(Regex("\\s+"))
      .filter { it.isNotEmpty() && it !in stop }
      .take(4)
  val slug = words.joinToString("_").take(28).trimEnd('_')
  return slug.ifEmpty { "prompt_scene" }
}

internal fun AppHostFunctions.normalizeSolarMood(raw: String?): String {
  val s = raw?.trim()?.lowercase(Locale.US) ?: ""
  if (s.isEmpty() || s == "off" || s == "none" || s == "false" || isNumericMood(s)) return ""
  return if (Regex("^[a-z][a-z0-9_-]{0,31}$").matches(s)) s else ""
}

internal fun AppHostFunctions.isNumericMood(raw: String?): Boolean {
  val s = raw?.trim() ?: ""
  return s.isNotEmpty() && Regex("^-?\\d+(\\.\\d+)?$").matches(s)
}

internal fun AppHostFunctions.applyViewerAmbientOcclusion(s: StateStore, viewer: JSONObject?) {
  val rawMode = viewer?.optString("ambientOcclusion", "")?.trim()?.lowercase(Locale.US) ?: ""
  val mode =
    if (rawMode == "gtao" || rawMode == "bake" || rawMode == "auto" || rawMode == "off") {
      rawMode
    } else {
      "off"
    }
  val rawInt = viewer?.opt("ambientOcclusionIntensity")
  val intVal =
    when (rawInt) {
      is Number -> rawInt.toDouble()
      is String -> rawInt.trim().toDoubleOrNull()
      else -> null
    }?.takeIf { it.isFinite() }
  val intensity = intVal?.let { max(0.0, min(2.0, it)).toString() } ?: ""
  val rawRad = viewer?.opt("ambientOcclusionRadius")
  val radVal =
    when (rawRad) {
      is Number -> rawRad.toDouble()
      is String -> {
        val t = rawRad.trim().lowercase(Locale.US)
        if (t.isEmpty() || t == "auto") null else t.removeSuffix("m").toDoubleOrNull()
      }
      else -> null
    }?.takeIf { it.isFinite() && it > 0.0 }
  val radius = radVal?.let { max(0.05, min(10.0, it)).toString() } ?: ""
  val rawQ = viewer?.optString("ambientOcclusionQuality", "")?.trim()?.lowercase(Locale.US) ?: ""
  val quality = if (rawQ == "low" || rawQ == "medium" || rawQ == "high") rawQ else "auto"
  s.setState("viewAmbientOcclusion", mode)
  s.setState("viewAmbientOcclusionIntensity", intensity)
  s.setState("viewAmbientOcclusionRadius", radius)
  s.setState("viewAmbientOcclusionQuality", quality)
}

@Volatile internal var lastViewerExposure: JSONObject? = null

internal fun AppHostFunctions.parsePositiveDecimalBound(raw: Any?): Double? {
  return when (raw) {
    is Number -> raw.toDouble().takeIf { it.isFinite() && it > 0.0 }
    is String -> {
      val s = raw.trim()
      if (!Regex("^(?:\\d+(?:\\.\\d*)?|\\.\\d+)$").matches(s)) null
      else s.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
    }
    else -> null
  }
}

internal fun AppHostFunctions.applyViewerExposure(s: StateStore, viewer: JSONObject?) {
  if (viewer == null) {
    lastViewerExposure = null
    return
  }
  val snap = JSONObject()
  if (viewer.has("exposure") && !viewer.isNull("exposure")) {
    when (val ev = viewer.opt("exposure")) {
      is String -> if (ev.trim().equals("auto", ignoreCase = true)) {
        snap.put("exposure", "auto")
        s.setState("viewExposureAuto", "true")
        s.setState("viewExposureAttr", "auto")
        s.setState("viewExposureLabel", "Auto")
      }
      is Number -> ev.toDouble().takeIf { it.isFinite() }?.let { exp ->
        val clamped = max(0.0, exp)
        snap.put("exposure", clamped)
        s.setState("viewExposureAuto", "false")
        s.setState("viewExposure", clamped.toString())
        s.setState("viewExposureAttr", clamped.toString())
        s.setState("viewExposureLabel", String.format(Locale.US, "%.2f", clamped))
      }
    }
  }
  for ((k, stateKey) in listOf(
    "exposureMin" to "viewExposureMin",
    "exposureMax" to "viewExposureMax",
    "exposureSpeed" to "viewExposureSpeed",
  )) {
    val bv = if (viewer.has(k) && !viewer.isNull(k)) parsePositiveDecimalBound(viewer.opt(k)) else null
    if (bv != null) {
      snap.put(k, bv)
      s.setState(stateKey, bv.toString())
    } else {
      s.setState(stateKey, "")
    }
  }
  lastViewerExposure = if (snap.length() > 0) snap else null
}

internal fun AppHostFunctions.resetViewState(s: StateStore) {
  lastViewerExposure = null
  lastViewerSolar = null
  s.setState("autoRotate", "false")
  s.setState("viewAmbientOcclusion", "off")
  s.setState("viewAmbientOcclusionIntensity", "")
  s.setState("viewAmbientOcclusionRadius", "")
  s.setState("viewAmbientOcclusionQuality", "auto")
  s.setState("viewExposure", "1.0")
  s.setState("viewExposureAuto", "false")
  s.setState("viewExposureAttr", "1.0")
  s.setState("viewExposureLabel", "1.00")
  s.setState("viewExposureMin", "")
  s.setState("viewExposureMax", "")
  s.setState("viewExposureSpeed", "")
  s.setState("viewToneMapping", "neutral")
  s.setState("viewBloom", "0")
  s.setState("viewBloomLabel", "0.00")
  s.setState("explode", "0")
  s.setState("explodeLabel", "0%")
  s.setState("sectionAxis", "none")
  s.setState("sectionOffset", "0.5")
  s.setState("sectionOffsetLabel", "50%")
  s.setState("sectionFlipped", "false")
  s.setState("sectionCap", "solid")
  s.setState("sectionPlane", "none")
  s.setState("spatialMeasure", "none")
  s.setState("measureReadout", "")
  s.setState("xrDepth", "none")
  s.setState("xrHands", "none")
}

internal fun AppHostFunctions.copyToClipboard(store: StateStore, text: String, toast: String) {
  mainHandler.post {
    val cm = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
    if (cm != null) {
      cm.setPrimaryClip(ClipData.newPlainText("Three-Live Studio", text))
      showToast(store, toast)
    } else {
      showToast(store, "Clipboard unavailable")
    }
  }
}

internal fun AppHostFunctions.deflateRawBase64Url(input: ByteArray): String {
  val deflater = Deflater(Deflater.DEFAULT_COMPRESSION, true)
  return try {
    deflater.setInput(input)
    deflater.finish()
    val out = ByteArrayOutputStream()
    val buf = ByteArray(4096)
    while (!deflater.finished()) {
      val n = deflater.deflate(buf)
      if (n <= 0) break
      out.write(buf, 0, n)
    }
    Base64.encodeToString(out.toByteArray(), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
  } finally {
    deflater.end()
  }
}

internal fun AppHostFunctions.clearCameraState(s: StateStore) {
  lastCameraTarget = ""
  sceneDefaultTarget = ""
  lastWalkPitchDeg = Double.NaN
  s.setState("defaultCameraOrbit", "")
  s.setState("defaultCameraTarget", "")
  s.setState("defaultMinFieldOfView", "")
  s.setState("defaultMaxFieldOfView", "")
  s.setState("defaultFieldOfView", "")
  s.setState("pinnedCameraOrbit", "")
  s.setState("pinnedCameraTarget", "")
  s.setState("minFieldOfView", "")
  s.setState("maxFieldOfView", "")
  s.setState("fieldOfView", "")
  s.setState("minCameraOrbit", "")
  s.setState("maxCameraOrbit", "")
}

internal fun AppHostFunctions.inflateRaw(input: ByteArray, maxBytes: Int = MAX_LINK_SCRIPT_BYTES): ByteArray {
  val inflater = Inflater(true)
  return try {
    inflater.setInput(input)
    val out = ByteArrayOutputStream()
    val buf = ByteArray(4096)
    while (!inflater.finished()) {
      val n = inflater.inflate(buf)
      if (n == 0) {
        if (inflater.needsInput() || inflater.needsDictionary()) {
          error("Truncated or invalid shared scene link")
        }
      } else {
        if (out.size() + n > maxBytes) {
          error("Shared scene link exceeds size limit")
        }
        out.write(buf, 0, n)
      }
    }
    out.toByteArray()
  } finally {
    inflater.end()
  }
}
