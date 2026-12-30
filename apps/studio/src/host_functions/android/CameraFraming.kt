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

import android.net.Uri
import com.google.aetherux.render.StateStore
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.tan
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.frameParseAngleDeg(tok: String): Double? {
  val s = tok.trim().lowercase(Locale.US)
  if (s.isEmpty() || s == "auto") return null
  return if (s.endsWith("rad")) s.dropLast(3).toDoubleOrNull()?.let { it * 180.0 / PI }
  else s.removeSuffix("deg").toDoubleOrNull()
}

internal fun AppHostFunctions.frameParseOrbit(raw: String): Triple<Double, Double, String>? {
  val parts = raw.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
  if (parts.size < 2) return null
  val theta = frameParseAngleDeg(parts[0]) ?: return null
  val phi = frameParseAngleDeg(parts[1]) ?: return null
  return Triple(theta, phi, parts.getOrElse(2) { "auto" })
}

internal fun AppHostFunctions.frameIsLevelOrbit(raw: String): Boolean {
  val p = frameParseOrbit(raw) ?: return false
  return abs(p.second - 90.0) <= 0.75
}

internal fun AppHostFunctions.frameLevelOrbit(raw: String): String {
  val p = frameParseOrbit(raw)
  val theta = p?.first ?: 0.0
  val radius = p?.third ?: "auto"
  return String.format(Locale.US, "%.2fdeg 90deg %s", theta, radius)
}

internal fun AppHostFunctions.frameParseMeters(tok: String): Double? {
  val s = tok.trim().lowercase(Locale.US)
  if (s.isEmpty() || s == "auto" || s.endsWith("%") || s.endsWith("cm") || s.endsWith("mm")) return null
  val num = if (s.endsWith("m")) s.dropLast(1) else s
  return if (num.isEmpty()) null else num.toDoubleOrNull()?.takeIf { it.isFinite() }
}

internal fun AppHostFunctions.frameParseTargetMeters(raw: String): Triple<Double, Double, Double>? {
  val parts = raw.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
  if (parts.size < 3) return null
  val x = frameParseMeters(parts[0]) ?: return null
  val y = frameParseMeters(parts[1]) ?: return null
  val z = frameParseMeters(parts[2]) ?: return null
  return Triple(x, y, z)
}

internal fun AppHostFunctions.frameTiltToLensShift(pitchDeg: Double, fovDeg: Double, existingShift: Double = 0.0): Pair<Double, Double> {
  val maxShift = 0.35
  val s0 = if (existingShift.isFinite()) existingShift.coerceIn(-maxShift, maxShift) else 0.0
  if (!pitchDeg.isFinite()) return Pair(if (s0 == 0.0) 0.0 else s0, 0.0)
  val pitch = pitchDeg.coerceIn(-85.0, 85.0)
  if (abs(pitch) <= 0.75) return Pair(if (s0 == 0.0) 0.0 else s0, 0.0)
  val fov = if (fovDeg.isFinite() && fovDeg > 0.0) fovDeg.coerceIn(12.0, 110.0) else 30.0
  val denom = 2.0 * tan(fov * PI / 360.0)
  val basePitchRad = atan(s0 * denom)
  val totalPitchDeg = (pitch + basePitchRad * 180.0 / PI).coerceIn(-85.0, 85.0)
  val rawShift = tan(totalPitchDeg * PI / 180.0) / denom
  var shift = rawShift.coerceIn(-maxShift, maxShift)
  if (abs(shift) <= 1e-4) shift = 0.0
  shift = (shift * 10000.0).roundToInt() / 10000.0
  if (shift == 0.0) shift = 0.0
  val newPitchRad = atan(shift * denom)
  val absorbedDeltaDeg = (newPitchRad - basePitchRad) * 180.0 / PI
  return Pair(shift, absorbedDeltaDeg)
}

internal fun AppHostFunctions.emitCameraAction(store: StateStore, payload: JSONObject) {
  payload.put("rev", cameraActionRev.incrementAndGet())
  store.setState("cameraAction", payload.toString())
}

internal fun AppHostFunctions.bookmarkStorageKey(store: StateStore): String {
  val id =
    readStr(store, "modelFile", "")
      .ifEmpty { readStr(store, "title", "") }
      .ifEmpty { "default" }
      .take(80)
  return "bookmarks.$id"
}

internal fun AppHostFunctions.loadLocalSavedBookmarks(store: StateStore): List<JSONObject> {
  val raw = prefs.getString(bookmarkStorageKey(store), "") ?: ""
  if (raw.isBlank()) return emptyList()
  return runCatching {
    val arr = JSONArray(raw)
    (0 until arr.length()).mapNotNull { i ->
      arr.optJSONObject(i)?.takeIf { it.optString("name").isNotBlank() }
    }
  }.getOrDefault(emptyList())
}

internal fun AppHostFunctions.mergeBookmarkNameList(sceneList: List<String>, savedList: List<JSONObject>): List<String> {
  val out = mutableListOf<String>()
  val seen = mutableSetOf<String>()
  for (r in sceneList) {
    val s = r.trim()
    if (s.isNotEmpty() && seen.add(s.lowercase(Locale.US))) out.add(s)
  }
  for (obj in savedList) {
    val s = obj.optString("name", "").trim()
    if (s.isNotEmpty() && seen.add(s.lowercase(Locale.US))) out.add(s)
  }
  return out
}

internal fun AppHostFunctions.syncBookmarkState(store: StateStore, sceneList: List<String>, savedList: List<JSONObject>) {
  val merged = synchronized(savedBookmarksLock) {
    sceneBookmarkNames = sceneList.toList()
    savedBookmarks = savedList.toList()
    mergeBookmarkNameList(sceneBookmarkNames, savedBookmarks)
  }
  store.setState("hasBookmarks", merged.isNotEmpty().toString())
  store.setState("bookmarkNames", JSONArray(merged).toString())
  store.setState("savedBookmarkCount", savedList.size.toString())
}

internal fun AppHostFunctions.nextPhotoCaptureRev(store: StateStore): Int {
  val cur = readInt(store, "photoCaptureRevision", 0)
  return photoRevCounter.updateAndGet { prev -> max(prev, cur) + 1 }
}

internal val autoFrameSystemPrompt =
  listOf(
      "You are an architectural photographer adjusting ONLY the virtual camera of a live 3D scene.",
      "Never ask to edit, add, remove, or move 3D geometry.",
      "Compose for the attached screenshot's exact aspect ratio (4:3 landscape or 3:4 portrait).",
      "Apply these 6 framing rules:",
      "1. Vertical lines: keep walls vertical (orbit phi=90deg, walkthrough pitchDeg=0) unless framing an elevated exterior overview.",
      "2. Clear foreground: step around, widen, or slightly reposition so pendants, columns, doorframes, or trunks do not block the focal subject.",
      "3. Clean symmetry or two-point angle: either square up cleanly to a centered opening/wall or hold a confident 25-40deg two-point corner composition.",
      "4. Natural focal length: pick vertical fovDeg (36x24mm full-frame) between 24 and 72 (typically 38-67 for interiors, 27-53 for exteriors).",
      "5. Balanced headroom & ground: leave breathing room above roof/ceiling and grounded floor below; do not clip the hero subject.",
      "6. Minimal displacement: refine the current vantage rather than jumping to the opposite side unless completely blocked.",
      "Reply with ONLY one JSON object (no markdown prose):",
      "{\"done\":boolean,\"navigation\":\"orbit\"|\"walkthrough\",\"orbit\":\"thetaDeg phiDeg radiusM\",\"target\":\"xM yM zM\",\"eyePosition\":[x,y,z],\"yawDeg\":number,\"pitchDeg\":number,\"eyeHeight\":number,\"fovDeg\":number,\"critique\":\"short 1-line note\"}",
      "Omit unused pose fields. Set done=true once framing satisfies all 6 rules.",
    )
    .joinToString("\n")

internal fun AppHostFunctions.sanitizeCameraRelayObj(raw: JSONObject): JSONObject {
  val out = JSONObject()
  val nav = raw.optString("navigation", "").trim().lowercase(Locale.US)
  if (nav == "orbit" || nav == "walkthrough" || nav == "fly") out.put("navigation", nav)
  val orbitRaw = raw.optString("orbit", "").trim().take(120)
  if (orbitRaw.isNotEmpty()) {
    val p = frameParseOrbit(orbitRaw)
    if (p != null) {
      val phi = p.second.coerceIn(1.0, 179.0)
      var r = p.third
      if (r.endsWith("m")) {
        val rv = r.dropLast(1).toDoubleOrNull()
        r = if (rv != null && rv.isFinite()) String.format(Locale.US, "%.3fm", rv.coerceIn(0.1, 5000.0)) else ""
      }
      if (r.isNotEmpty()) out.put("orbit", String.format(Locale.US, "%.2fdeg %.2fdeg %s", p.first, phi, r))
    }
  }
  val targetRaw = raw.optString("target", "").trim()
  if (targetRaw.isNotEmpty()) {
    val parts = targetRaw.split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (parts.size >= 3) {
      val x = parts[0].removeSuffix("m").removeSuffix("M").toDoubleOrNull()
      val y = parts[1].removeSuffix("m").removeSuffix("M").toDoubleOrNull()
      val z = parts[2].removeSuffix("m").removeSuffix("M").toDoubleOrNull()
      if (x != null && y != null && z != null && x.isFinite() && y.isFinite() && z.isFinite()) {
        out.put("target", String.format(Locale.US, "%.4fm %.4fm %.4fm", x, y, z))
      }
    }
  }
  raw.optJSONArray("eyePosition")?.takeIf { it.length() >= 3 }?.let { arr ->
    val ex = arr.optDouble(0, Double.NaN)
    val ey = arr.optDouble(1, Double.NaN)
    val ez = arr.optDouble(2, Double.NaN)
    if (ex.isFinite() && ey.isFinite() && ez.isFinite()) {
      out.put("eyePosition", JSONArray().put(ex).put(ey).put(ez))
    }
  }
  if (raw.has("yawDeg") && !raw.isNull("yawDeg")) raw.optDouble("yawDeg", Double.NaN).takeIf { it.isFinite() }?.let { out.put("yawDeg", it) }
  if (raw.has("pitchDeg") && !raw.isNull("pitchDeg")) raw.optDouble("pitchDeg", Double.NaN).takeIf { it.isFinite() }?.let { out.put("pitchDeg", it.coerceIn(-85.0, 85.0)) }
  if (raw.has("eyeHeight") && !raw.isNull("eyeHeight")) raw.optDouble("eyeHeight", Double.NaN).takeIf { it.isFinite() }?.let { out.put("eyeHeight", it.coerceIn(0.4, 4.0)) }
  if (raw.has("fovDeg") && !raw.isNull("fovDeg")) raw.optDouble("fovDeg", Double.NaN).takeIf { it.isFinite() }?.let { out.put("fovDeg", it.coerceIn(18.0, 100.0)) }
  if (raw.has("jump") && !raw.isNull("jump")) out.put("jump", raw.optBoolean("jump", true))
  return out
}

internal fun AppHostFunctions.parseAutoFrameJsonObj(obj: JSONObject): JSONObject {
  val out = sanitizeCameraRelayObj(obj)
  val done = obj.optBoolean("done", false)
  out.put("done", done)
  out.put("critique", optNullableString(obj, "critique").replace(Regex("\\s+"), " ").trim().take(160))
  if (!done && !out.has("orbit") && !out.has("target") && !out.has("eyePosition") && !out.has("fovDeg")) {
    error("Auto-frame response contained no camera adjustment")
  }
  return out
}

internal fun AppHostFunctions.parseAutoFrameText(raw: String): JSONObject {
  var s = raw.trim()
  Regex("```(?:json)?\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE).find(s)?.let { s = it.groupValues[1].trim() }
  val first = s.indexOf('{')
  val last = s.lastIndexOf('}')
  if (first >= 0 && last > first) s = s.substring(first, last + 1)
  return parseAutoFrameJsonObj(JSONObject(s))
}

internal fun AppHostFunctions.applyCameraRelay(store: StateStore, raw: JSONObject) {
  val cam = sanitizeCameraRelayObj(raw)
  if (cam.length() == 0) return
  postState(store) { s ->
    s.setState("viewerBookmarkName", "")
    val orbit = cam.optString("orbit", "")
    val target = cam.optString("target", "")
    val resetsShift =
      orbit.isNotEmpty() || target.isNotEmpty() || cam.has("eyePosition") || cam.has("pitchDeg") || cam.has("navigation")
    if (resetsShift) s.setState("cameraLensShift", "0")
    val nav = cam.optString("navigation", "").ifEmpty { readStr(s, "navigation", "orbit") }
    if (cam.has("navigation")) s.setState("navigation", nav)
    if (orbit.isNotEmpty()) {
      s.setState("pinnedCameraOrbit", orbit)
      s.setState("lastCameraOrbit", orbit)
      s.setState("frameIsLevel", frameIsLevelOrbit(orbit).toString())
    }
    if (target.isNotEmpty()) {
      s.setState("pinnedCameraTarget", target)
      lastCameraTarget = target
    }
    if (cam.has("pitchDeg")) lastWalkPitchDeg = cam.optDouble("pitchDeg", Double.NaN)
    else if (resetsShift) lastWalkPitchDeg = Double.NaN
    if (cam.has("fovDeg")) {
      val fov = cam.optDouble("fovDeg")
      s.setState("maxFieldOfView", "100deg")
      if (nav == "walkthrough" || nav == "fly") s.setState("walkFov", fov.roundToInt().toString())
      else s.setState("fieldOfView", "${fov}deg")
    }
    if (cam.has("eyeHeight")) s.setState("frameEyeHeight", cam.optDouble("eyeHeight").toString())
    if (orbit.isNotEmpty() || target.isNotEmpty() || cam.has("eyePosition") || cam.has("eyeHeight") || cam.has("jump")) {
      val isWalk = nav == "walkthrough" || nav == "fly"
      val act = JSONObject().put("jump", cam.optBoolean("jump", true))
      if (!isWalk || !cam.has("eyePosition")) {
        if (orbit.isNotEmpty()) act.put("orbit", orbit)
        if (target.isNotEmpty()) act.put("target", target)
      }
      cam.optJSONArray("eyePosition")?.let { act.put("eyePosition", it) }
      if (cam.has("yawDeg")) act.put("yawDeg", cam.optDouble("yawDeg"))
      if (cam.has("pitchDeg")) act.put("pitchDeg", cam.optDouble("pitchDeg"))
      if (cam.has("eyeHeight")) act.put("eyeHeight", cam.optDouble("eyeHeight"))
      emitCameraAction(s, act)
    }
  }
}

internal fun AppHostFunctions.captureSilentSnapshotBlocking(
  store: StateStore,
  maxDimension: Int,
  targetAspect: Double? = null,
): JSONObject {
  val rev = nextPhotoCaptureRev(store)
  val latch = CountDownLatch(1)
  val slot = AtomicReference<Result<JSONObject>>(Result.failure(IllegalStateException("Capture timed out")))
  synchronized(silentCaptureLock) { pendingSilentCaptures[rev] = Triple(latch, slot, targetAspect) }
  postState(store) { s ->
    s.setState("photoCaptureOptions", "{\"scale\":1,\"maxDimension\":$maxDimension,\"mimeType\":\"image/png\"}")
    s.setState("photoCaptureRevision", rev.toString())
  }
  val ok = latch.await(12, TimeUnit.SECONDS)
  if (!ok) {
    synchronized(silentCaptureLock) { pendingSilentCaptures.remove(rev) }
    error("Timed out capturing viewport frame")
  }
  return slot.get().getOrThrow()
}

internal fun AppHostFunctions.handleBridgeCaptureRequest(store: StateStore, base: String, reqId: String, maxDim: Int) {
  val url = apiUrl(base, "/context/capture-result/${Uri.encode(reqId)}")
  val body = runCatching { captureSilentSnapshotBlocking(store, maxDim) }.fold(
    onSuccess = { it },
    onFailure = { JSONObject().put("error", it.message ?: it.toString()) },
  )
  runCatching {
    httpRequest("POST", url, mapOf("Content-Type" to "application/json"), body.toString().toByteArray(StandardCharsets.UTF_8))
  }
}

internal fun AppHostFunctions.fetchAutoFrameSceneSummary(store: StateStore): JSONObject? {
  if (isBridgeProjectActive(store)) {
    val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    runCatching {
      val (code, text) = httpRequest("GET", apiUrl(base, "/project/scene-summary"))
      if (code in 200..299) {
        val obj = JSONObject(text)
        if (obj.optBoolean("ok", false)) return JSONObject().put("bounds", obj.opt("bounds") ?: JSONObject.NULL).put("items", obj.optJSONArray("items") ?: JSONArray())
      }
    }
  }
  val layers = parseStringArray(readStr(store, "layerNames", "[]"))
  val items = JSONArray()
  layers.take(64).forEach { items.put(JSONObject().put("name", it)) }
  return JSONObject().put("bounds", JSONObject.NULL).put("items", items)
}

internal fun AppHostFunctions.callDirectVisionAutoFrame(store: StateStore, imageBase64: String, mimeType: String, userText: String): JSONObject {
  val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
  val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
  val endpoint = readStr(store, "directEndpoint", "").trim().ifEmpty { def.endpoint }
  val model = readStr(store, "directModel", "").trim().ifEmpty { def.model }
  val key = readStr(store, "directApiKey", "").trim()
  if (!isAllowedDirectEndpoint(endpoint)) error("Endpoint must be https:// or http://localhost")
  if (provider == "anthropic") {
    val headers = mutableMapOf("Content-Type" to "application/json", "anthropic-version" to "2023-06-01")
    if (key.isNotEmpty()) headers["x-api-key"] = key
    val content = JSONArray()
      .put(JSONObject().put("type", "image").put("source", JSONObject().put("type", "base64").put("media_type", mimeType).put("data", imageBase64)))
      .put(JSONObject().put("type", "text").put("text", userText))
    val body = JSONObject()
      .put("model", model.ifEmpty { "claude-sonnet-4-20250514" })
      .put("max_tokens", 512)
      .put("system", autoFrameSystemPrompt)
      .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", content)))
    val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
    if (code !in 200..299) error("Anthropic HTTP $code: ${text.take(200)}")
    val arr = JSONObject(text).optJSONArray("content") ?: JSONArray()
    val out = buildString {
      for (i in 0 until arr.length()) {
        val b = arr.optJSONObject(i) ?: continue
        if (b.optString("type") == "text") append(b.optString("text"))
      }
    }
    return parseAutoFrameText(out)
  }
  val headers = mutableMapOf("Content-Type" to "application/json")
  if (key.isNotEmpty()) headers["Authorization"] = "Bearer $key"
  val userContent = JSONArray()
    .put(JSONObject().put("type", "text").put("text", userText))
    .put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", "data:$mimeType;base64,$imageBase64")))
  val body = JSONObject()
    .put("temperature", 0.2)
    .put("stream", false)
    .put(
      "messages",
      JSONArray()
        .put(JSONObject().put("role", "system").put("content", autoFrameSystemPrompt))
        .put(JSONObject().put("role", "user").put("content", userContent)),
    )
  if (model.isNotEmpty()) body.put("model", model)
  val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
  if (code !in 200..299) error("LLM HTTP $code: ${text.take(200)}")
  val out = JSONObject(text).optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")?.optString("content", "") ?: ""
  return parseAutoFrameText(out)
}
