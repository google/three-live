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
import android.util.Base64
import com.google.aetherux.adapter.PickedFile
import com.google.aetherux.render.StateStore
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets
import java.util.Locale
import kotlin.math.max
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.loadDemoManifest(): List<DemoScene> {
  val parsed =
    runCatching {
        val raw = appContext.assets.open("scenes/manifest.json").bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
        val arr = JSONArray(raw)
        buildList {
          for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val id = o.optString("id", "").trim()
            val file = o.optString("file", "").trim()
            if (id.isEmpty() || file.isEmpty()) continue
            val aliases = parseStringArray(o.optJSONArray("aliases")?.toString())
            add(
              DemoScene(
                id,
                file,
                o.optString("thumb", ""),
                o.optString("tag", ""),
                o.optString("name", id),
                o.optString("description", ""),
                aliases,
                featured = o.optBoolean("featured", true),
              )
            )
          }
        }
      }
      .getOrNull()
      ?.takeIf { it.isNotEmpty() }
  val list = parsed ?: defaultDemoScenes
  synchronized(demoCatalog) {
    demoCatalog.clear()
    demoCatalog.addAll(list)
  }
  return list
}

internal fun AppHostFunctions.resolveDemoThumbUrl(thumb: String): String {
  if (thumb.isBlank()) return ""
  val localDataUri =
    runCatching {
        val bytes = appContext.assets.open("scenes/$thumb").use { it.readBytes() }
        if (bytes.isEmpty()) null else "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
      }
      .getOrNull()
  return localDataUri ?: (PUBLIC_SCENES_BASE_URL + URLEncoder.encode(thumb, "UTF-8"))
}

internal fun AppHostFunctions.serializeDemos(demos: List<DemoScene>): String {
  val arr = JSONArray()
  for (d in demos) {
    arr.put(
      JSONObject()
        .put("id", d.id)
        .put("file", d.file)
        .put("thumb", d.thumb)
        .put("thumbUrl", resolveDemoThumbUrl(d.thumb))
        .put("tag", d.tag)
        .put("name", d.name)
        .put("description", d.description)
        .put("aliases", JSONArray(d.aliases))
    )
  }
  return arr.toString()
}

internal fun AppHostFunctions.loadDemoById(store: StateStore, id: String): Boolean {
  val list = synchronized(demoCatalog) { demoCatalog.toList() }.ifEmpty { loadDemoManifest() }
  val preset = list.firstOrNull { it.id == id || id in it.aliases }
  if (preset == null) {
    showToast(store, "Unknown demo \"$id\"")
    return false
  }
  val code = readDemoSource(preset)
  if (code == null) {
    showToast(store, "Failed to load ${preset.name}")
    return false
  }
  scriptCompileStartedAt.set(System.currentTimeMillis())
  synchronized(queuedReplayPatches) { queuedReplayPatches.clear() }
  synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.clear() }
  lastViewerMood = ""
  loadedDemoId = preset.id
  loadedDemoSource = code
  activeModelConfigUrl = ""
  activeExplicitSidecar = null
  activeSceneThreeLiveApplied = false
  resetLocalVersions(store, "code", code, "Demo: ${preset.name}")
  applySelection(store, JSONArray())
  val sameCode = readStr(store, "inlineCode", "") == code
  postState(store) { s ->
    resetViewState(s)
    clearCameraState(s)
    s.setState("viewExposure", "1.15")
    s.setState("viewExposureAuto", "false")
    s.setState("viewExposureAttr", "1.15")
    s.setState("viewExposureLabel", "1.15")
    s.setState("viewToneMapping", "aces")
    s.setState("modelUrl", "")
    s.setState("inlineCode", if (sameCode) "" else code)
    s.setState("entryFile", preset.file)
    s.setState("modelFile", "")
    s.setState("modelBytesLabel", "")
    s.setState("title", preset.name)
    s.setState("subtitle", preset.description)
    s.setState("activeDemoId", preset.id)
    s.setState("hasModel", "true")
    s.setState("files", "[]")
    s.setState("refFiles", "[]")
    s.setState("sourceFiles", "[]")
    s.setState("exportsList", "[]")
    s.setState("extraExportsList", "[]")
    s.setState("primaryGlbExportUrl", "")
    s.setState("primaryGlbSizeLabel", "")
    s.setState("canShareLink", "true")
    s.setState("isLoadingModel", "true")
    s.setState("loadingLabel", "Loading ${preset.name}...")
    explicitLayersFromBridge = false
    applyLayerState(s, emptyList(), emptyList(), "", "")
    s.setState("hasChecks", "false")
    s.setState("checksSummary", "")
    s.setState("checksItems", "[]")
    s.setState("hasSolar", "false")
    s.setState("timeOfDayExpr", "")
    s.setState("viewMood", "")
    s.setState("hasWalkable", "false")
    s.setState("hasBookmarks", "false")
    s.setState("bookmarkNames", "[]")
    s.setState("navigation", "orbit")
    s.setState("activeBookmark", "")
    s.setState("viewerBookmarkName", "")
    s.setState("cameraLensShift", "0")
    s.setState("hiddenMeshList", "[]")
    s.setState("hiddenMeshesStr", "")
    updateBackendStatus(s)
  }
  if (sameCode) {
    mainHandler.postDelayed({ store.setState("inlineCode", code) }, 16L)
  }
  showToast(store, "Loaded ${preset.name}")
  return true
}

internal fun AppHostFunctions.readDemoSource(preset: DemoScene): String? =
  runCatching {
      appContext.assets.open("scenes/${preset.file}").bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
    }
    .getOrNull()
    ?: runCatching {
      val (status, body) = httpRequest("GET", PUBLIC_SCENES_BASE_URL + URLEncoder.encode(preset.file, "UTF-8"))
      if (status in 200..299) body else null
    }
    .getOrNull()

internal fun AppHostFunctions.pickPrimaryJsName(store: StateStore, items: List<PickedFile>): PickedFile? {
  if (items.isEmpty()) return null
  val cur = readStr(store, "entryFile", "").substringAfterLast('/').lowercase(Locale.US)
  if (cur.isNotEmpty()) items.firstOrNull { it.name.lowercase(Locale.US) == cur }?.let { return it }
  for (pref in listOf("scene.js", "index.js", "main.js", "scene.mjs", "index.mjs")) {
    items.firstOrNull { it.name.lowercase(Locale.US) == pref }?.let { return it }
  }
  return items.first()
}

internal fun AppHostFunctions.deriveSidecarUrl(modelUrl: String): String? {
  val trimmed = modelUrl.trim()
  if (trimmed.isEmpty()) return null
  return runCatching {
    val u = URL(trimmed)
    val proto = u.protocol.lowercase(Locale.US)
    if (proto != "http" && proto != "https") return null
    val path = u.path ?: ""
    if (!Regex("[^/]+\\.(glb|gltf|m?js)$", RegexOption.IGNORE_CASE).containsMatchIn(path)) return null
    val nextPath = path.replace(Regex("\\.(glb|gltf|m?js)$", RegexOption.IGNORE_CASE), ".studio.json")
    URL(proto, u.host, u.port, nextPath).toExternalForm()
  }.getOrNull()
}

internal fun AppHostFunctions.sanitizeSidecarConfig(raw: JSONObject?): JSONObject? {
  if (raw == null) return null
  val out = JSONObject()
  val forbidden = setOf("__proto__", "constructor", "prototype")
  val rawTitle = if (raw.has("title") && !raw.isNull("title")) raw.opt("title") as? String else null
  rawTitle?.trim()?.take(120)?.takeIf { it.isNotEmpty() }?.let { out.put("title", it) }
  val rawSub = if (raw.has("subtitle") && !raw.isNull("subtitle")) raw.opt("subtitle") as? String else null
  rawSub?.trim()?.take(200)?.takeIf { it.isNotEmpty() }?.let { out.put("subtitle", it) }

  val rawCam = if (raw.has("camera")) raw.optJSONObject("camera") else null
  if (rawCam != null) {
    val cam = JSONObject()
    for (k in listOf("orbit", "target", "fieldOfView", "minFieldOfView", "maxFieldOfView", "minOrbit", "maxOrbit")) {
      if (k in forbidden || !rawCam.has(k) || rawCam.isNull(k)) continue
      val v = (rawCam.opt(k) as? String)?.trim()
      if (!v.isNullOrEmpty()) cam.put(k, v)
    }
    if (cam.length() > 0) out.put("camera", cam)
  }

  val rawViewer = if (raw.has("viewer")) raw.optJSONObject("viewer") else null
  if (rawViewer != null) {
    val viewer = JSONObject()
    val allowedAttrKeys = listOf(
      "shadowMaps", "shadowIntensity", "shadowSoftness", "shadowMapSize",
      "ambientOcclusion", "ambientOcclusionIntensity", "ambientOcclusionRadius", "ambientOcclusionQuality",
      "screenSpaceContactShadows", "screenSpaceContactShadowDistance", "screenSpaceContactShadowIntensity",
      "bloomThreshold", "bloomRadius", "exposureMin", "exposureMax", "exposureSpeed", "daylightLamps", "sky", "skyClouds", "iblNeutrality",
      "fog", "mood", "quality", "maxActiveLocalLights", "maxLocalShadowLights",
      "autoOpenDoors", "dragLook", "hoverRing", "collision", "collisionMaxMeshTris",
      "interactDistance", "minFieldOfView", "maxFieldOfView",
    )
    for (k in allowedAttrKeys) {
      if (k in forbidden || !rawViewer.has(k) || rawViewer.isNull(k)) continue
      if (k == "exposureMin" || k == "exposureMax" || k == "exposureSpeed") {
        (rawViewer.opt(k) as? Number)?.toDouble()?.takeIf { it.isFinite() && it > 0.0 }?.let {
          viewer.put(k, it)
        }
        continue
      }
      when (val v = rawViewer.opt(k)) {
        is String -> v.trim().takeIf { it.isNotEmpty() }?.let { viewer.put(k, it) }
        is Boolean -> viewer.put(k, v)
        is Number -> v.toDouble().takeIf { it.isFinite() }?.let { viewer.put(k, v) }
      }
    }
    if (rawViewer.has("renderer") && !rawViewer.isNull("renderer")) {
      val r = (rawViewer.opt("renderer") as? String)?.trim()?.lowercase(Locale.US)
      if (r == "webgl2" || r == "webgpu" || r == "auto") viewer.put("renderer", r)
    }
    if (rawViewer.has("autoplay") && !rawViewer.isNull("autoplay")) {
      (rawViewer.opt("autoplay") as? Boolean)?.let { viewer.put("autoplay", it) }
    }
    if (rawViewer.has("exposure") && !rawViewer.isNull("exposure")) {
      when (val ev = rawViewer.opt("exposure")) {
        is Number -> ev.toDouble().takeIf { it.isFinite() }?.let { viewer.put("exposure", max(0.0, it)) }
        is String -> if (ev.trim().equals("auto", ignoreCase = true)) viewer.put("exposure", "auto")
      }
    }
    if (rawViewer.has("toneMapping") && !rawViewer.isNull("toneMapping")) {
      (rawViewer.opt("toneMapping") as? String)?.trim()?.takeIf { it.isNotEmpty() }?.let { viewer.put("toneMapping", it) }
    }
    if (rawViewer.has("bloom") && !rawViewer.isNull("bloom")) {
      (rawViewer.opt("bloom") as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let { viewer.put("bloom", it) }
    }
    val rawSolar = if (rawViewer.has("solar")) rawViewer.optJSONObject("solar") else null
    if (rawSolar != null) {
      val solar = JSONObject()
      for (sk in listOf("latitude", "longitude", "northYawDeg")) {
        if (sk in forbidden || !rawSolar.has(sk) || rawSolar.isNull(sk)) continue
        (rawSolar.opt(sk) as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let { solar.put(sk, it) }
      }
      if (solar.length() > 0) viewer.put("solar", solar)
    }
    if (viewer.length() > 0) out.put("viewer", viewer)
  }
  return if (out.length() > 0) out else null
}

internal fun AppHostFunctions.fetchModelSidecarConfig(modelUrl: String, explicitConfigUrl: String? = null): JSONObject? {
  val sidecarUrl =
    explicitConfigUrl?.trim()?.takeIf { it.isNotEmpty() }?.let { rawCfg ->
      val path = runCatching { URL(rawCfg).path.lowercase(Locale.US) }.getOrNull() ?: return null
      if (!path.endsWith(".json")) return null
      rawCfg
    } ?: deriveSidecarUrl(modelUrl) ?: return null
  val scheme = runCatching { URL(sidecarUrl).protocol.lowercase(Locale.US) }.getOrNull() ?: return null
  if (scheme != "https" && !(scheme == "http" && isLoopbackUrl(sidecarUrl))) return null
  val maxBytes = 64 * 1024
  val timeoutMs = 8_000
  var conn: HttpURLConnection? = null
  return try {
    conn = (URL(sidecarUrl).openConnection() as HttpURLConnection).apply {
      requestMethod = "GET"
      connectTimeout = timeoutMs
      readTimeout = timeoutMs
      useCaches = !isLoopbackUrl(sidecarUrl)
    }
    if (conn.responseCode !in 200..299) return null
    val contentLen = conn.contentLengthLong
    if (contentLen > maxBytes) return null
    val baos = ByteArrayOutputStream()
    val buf = ByteArray(4096)
    conn.inputStream.use { stream ->
      var total = 0
      while (true) {
        val n = stream.read(buf)
        if (n <= 0) break
        total += n
        if (total > maxBytes) return null
        baos.write(buf, 0, n)
      }
    }
    val parsed = JSONObject(String(baos.toByteArray(), StandardCharsets.UTF_8))
    sanitizeSidecarConfig(parsed)
  } catch (_: Throwable) {
    null
  } finally {
    conn?.disconnect()
  }
}

internal fun AppHostFunctions.resolveDefaultFovBounds(cam: JSONObject?, viewer: JSONObject?): Pair<String, String> {
  fun pick(key: String): String {
    val fromCam = cam?.optString(key, "")?.trim().orEmpty()
    if (fromCam.isNotEmpty()) return fromCam
    val raw = if (viewer != null && viewer.has(key) && !viewer.isNull(key)) viewer.opt(key) else null
    return when (raw) {
      is String -> raw.trim()
      is Number -> raw.toDouble().takeIf { it.isFinite() }?.toString().orEmpty()
      else -> ""
    }
  }
  return pick("minFieldOfView") to pick("maxFieldOfView")
}

internal fun AppHostFunctions.sanitizeSceneThreeLiveToSidecar(raw: JSONObject?): JSONObject? {
  if (raw == null) return null
  val adapted = JSONObject()
  if (raw.has("title")) adapted.put("title", raw.opt("title"))
  if (raw.has("subtitle")) adapted.put("subtitle", raw.opt("subtitle"))
  if (raw.has("viewer")) adapted.put("viewer", raw.opt("viewer"))
  val co = raw.optJSONObject("cameraOptions")
  if (co != null) {
    val cam = JSONObject()
    if (co.has("cameraOrbit")) cam.put("orbit", co.opt("cameraOrbit"))
    if (co.has("cameraTarget")) cam.put("target", co.opt("cameraTarget"))
    if (co.has("fieldOfView")) cam.put("fieldOfView", co.opt("fieldOfView"))
    if (co.has("minFieldOfView")) cam.put("minFieldOfView", co.opt("minFieldOfView"))
    if (co.has("maxFieldOfView")) cam.put("maxFieldOfView", co.opt("maxFieldOfView"))
    if (co.has("minCameraOrbit")) cam.put("minOrbit", co.opt("minCameraOrbit"))
    if (co.has("maxCameraOrbit")) cam.put("maxOrbit", co.opt("maxCameraOrbit"))
    adapted.put("camera", cam)
  }
  return sanitizeSidecarConfig(adapted)
}

internal fun AppHostFunctions.mergeSidecarOverGlbDefaults(glbDefaults: JSONObject?, sidecar: JSONObject?): JSONObject? {
  if (glbDefaults == null) return sidecar
  if (sidecar == null) return glbDefaults
  val merged = JSONObject(glbDefaults.toString())
  if (sidecar.has("title")) merged.put("title", sidecar.opt("title"))
  if (sidecar.has("subtitle")) merged.put("subtitle", sidecar.opt("subtitle"))
  val gCam = merged.optJSONObject("camera") ?: JSONObject()
  val sCam = sidecar.optJSONObject("camera")
  if (sCam != null) {
    val keys = sCam.keys()
    while (keys.hasNext()) {
      val k = keys.next()
      gCam.put(k, sCam.opt(k))
    }
  }
  if (gCam.length() > 0) merged.put("camera", gCam)
  val gViewer = merged.optJSONObject("viewer") ?: JSONObject()
  val sViewer = sidecar.optJSONObject("viewer")
  if (sViewer != null) {
    val keys = sViewer.keys()
    while (keys.hasNext()) {
      val k = keys.next()
      gViewer.put(k, sViewer.opt(k))
    }
  }
  if (gViewer.length() > 0) merged.put("viewer", gViewer)
  return if (merged.length() > 0) merged else null
}

internal fun AppHostFunctions.readExactBytes(stream: InputStream, count: Int): ByteArray? {
  val out = ByteArray(count)
  var off = 0
  while (off < count) {
    val n = stream.read(out, off, count - off)
    if (n <= 0) return null
    off += n
  }
  return out
}

internal fun AppHostFunctions.readGlbThreeLiveFromStream(stream: InputStream): JSONObject? {
  val (parsed, _) = readGlbThreeLiveFromStreamWithNeeded(stream)
  return parsed
}

internal fun AppHostFunctions.readGlbThreeLiveFromStreamWithNeeded(stream: InputStream): Pair<JSONObject?, Int> {
  val header = readExactBytes(stream, 20) ?: return null to 0
  val bb = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
  val magic = bb.getInt(0)
  val chunkLen = bb.getInt(12)
  val chunkType = bb.getInt(16)
  val maxJsonBytes = 4 * 1024 * 1024
  if (magic != 0x46546C67 || chunkType != 0x4E4F534A || chunkLen <= 0 || chunkLen > maxJsonBytes) {
    return null to 0
  }
  val jsonBytes = readExactBytes(stream, chunkLen) ?: return null to (20 + chunkLen)
  val root = runCatching { JSONObject(String(jsonBytes, StandardCharsets.UTF_8)) }.getOrNull() ?: return null to 0
  val scenes = root.optJSONArray("scenes") ?: return null to 0
  if (scenes.length() == 0) return null to 0
  val rawIdx = root.optInt("scene", 0)
  val idx = if (rawIdx in 0 until scenes.length()) rawIdx else 0
  val tl = scenes.optJSONObject(idx)?.optJSONObject("extras")?.optJSONObject("threeLive") ?: return null to 0
  return sanitizeSceneThreeLiveToSidecar(tl) to 0
}

internal fun AppHostFunctions.readGlbThreeLiveFromUrl(urlStr: String): JSONObject? {
  val scheme = runCatching { URL(urlStr).protocol.lowercase(Locale.US) }.getOrNull() ?: return null
  if (scheme != "https" && !(scheme == "http" && isLoopbackUrl(urlStr))) return null
  fun fetchRange(endByte: Int): Triple<Int, JSONObject?, Int> {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = 8_000
        readTimeout = 8_000
        useCaches = !isLoopbackUrl(urlStr)
        setRequestProperty("Range", "bytes=0-$endByte")
      }
      val code = conn.responseCode
      if (code !in 200..299) return Triple(code, null, 0)
      val (parsed, needed) = conn.inputStream.use { readGlbThreeLiveFromStreamWithNeeded(it) }
      Triple(code, parsed, needed)
    } catch (_: Throwable) {
      Triple(0, null, 0)
    } finally {
      conn?.disconnect()
    }
  }
  val initialEnd = 262_143
  val (code, first, needed) = fetchRange(initialEnd)
  if (first != null) return first
  if (code == 206 && needed > initialEnd + 1 && needed <= 20 + 4 * 1024 * 1024) {
    return fetchRange(needed - 1).second
  }
  return null
}

internal fun AppHostFunctions.readGlbThreeLiveFromFileUri(uriStr: String): JSONObject? {
  val parsed = runCatching { Uri.parse(uriStr) }.getOrNull() ?: return null
  val scheme = (parsed.scheme ?: "").lowercase(Locale.US)
  return try {
    when (scheme) {
      "file" -> {
        val path = parsed.path ?: return null
        FileInputStream(File(path)).use { readGlbThreeLiveFromStream(it) }
      }
      "content" -> appContext.contentResolver.openInputStream(parsed)?.use { readGlbThreeLiveFromStream(it) }
      else -> null
    }
  } catch (_: Throwable) {
    null
  }
}

internal fun AppHostFunctions.applySidecarState(s: StateStore, sidecar: JSONObject?) {
  if (sidecar == null) return
  val scTitle = sidecar.optString("title", "").trim()
  if (scTitle.isNotEmpty()) s.setState("title", scTitle)
  val scSub = sidecar.optString("subtitle", "").trim()
  if (scSub.isNotEmpty()) s.setState("subtitle", scSub)
  val cam = sidecar.optJSONObject("camera")
  val viewer = sidecar.optJSONObject("viewer")
  val (minFov, maxFov) = resolveDefaultFovBounds(cam, viewer)
  if (minFov.isNotEmpty()) {
    s.setState("defaultMinFieldOfView", minFov)
    s.setState("minFieldOfView", minFov)
  }
  if (maxFov.isNotEmpty()) {
    s.setState("defaultMaxFieldOfView", maxFov)
    s.setState("maxFieldOfView", maxFov)
  }
  if (cam != null) {
    val orbit = cam.optString("orbit", "")
    val target = cam.optString("target", "")
    val fov = cam.optString("fieldOfView", "")
    val minOrbit = cam.optString("minOrbit", "")
    val maxOrbit = cam.optString("maxOrbit", "")
    if (orbit.isNotEmpty()) {
      s.setState("defaultCameraOrbit", orbit)
      s.setState("pinnedCameraOrbit", orbit)
    }
    if (target.isNotEmpty()) {
      sceneDefaultTarget = target
      lastCameraTarget = target
      lastWalkPitchDeg = Double.NaN
      s.setState("defaultCameraTarget", target)
      s.setState("pinnedCameraTarget", target)
    }
    if (fov.isNotEmpty()) {
      s.setState("defaultFieldOfView", fov)
      s.setState("fieldOfView", fov)
    }
    if (minOrbit.isNotEmpty()) s.setState("minCameraOrbit", minOrbit)
    if (maxOrbit.isNotEmpty()) s.setState("maxCameraOrbit", maxOrbit)
  }
  if (viewer != null) {
    applyViewerExposure(s, viewer)
    val tm = viewer.optString("toneMapping", "").trim().lowercase(Locale.US)
    if (tm == "neutral" || tm == "aces" || tm == "agx" || tm == "reinhard") {
      s.setState("viewToneMapping", tm)
    }
    if (viewer.has("bloom")) {
      val bloom = (viewer.opt("bloom") as? Number)?.toDouble()?.takeIf { it.isFinite() && it >= 0.0 }
      if (bloom != null) {
        s.setState("viewBloom", bloom.toString())
        s.setState("viewBloomLabel", String.format(Locale.US, "%.2f", bloom))
      }
    }
    val mood = viewer.optString("mood", "").trim()
    if (mood.isNotEmpty()) {
      lastViewerMood = mood
      s.setState("viewMood", mood)
    }
    applyViewerAmbientOcclusion(s, viewer)
    val solar = viewer.optJSONObject("solar")
    if (solar != null) {
      val lat = (solar.opt("latitude") as? Number)?.toDouble()?.takeIf { it.isFinite() }
      if (lat != null) {
        lastViewerSolar = solar
        s.setState("solarLatitude", lat.toString())
      }
      (solar.opt("longitude") as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let {
        s.setState("solarLongitude", it.toString())
      }
      (solar.opt("northYawDeg") as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let {
        s.setState("northYaw", it.toString())
      }
    }
  }
}

internal fun AppHostFunctions.openLocalScriptFile(store: StateStore, name: String, text: String, summary: String, silentLoading: Boolean, sidecar: JSONObject? = null) {
  loadedDemoId = ""
  loadedDemoSource = ""
  activeModelConfigUrl = ""
  lastViewerMood = ""
  activeExplicitSidecar = sidecar
  activeSceneThreeLiveApplied = false
  scriptCompileStartedAt.set(System.currentTimeMillis())
  resetLocalVersions(store, "code", text, summary)
  applySelection(store, JSONArray())
  val same = readStr(store, "inlineCode", "") == text
  postState(store) { s ->
    resetViewState(s)
    clearCameraState(s)
    s.setState("viewMood", "")
    s.setState("timeOfDayExpr", "")
    applySidecarState(s, sidecar)
    s.setState("modelUrl", "")
    s.setState("inlineCode", if (same) "" else text)
    s.setState("entryFile", name)
    s.setState("modelFile", "")
    s.setState("modelBytesLabel", "")
    s.setState("compileMsLabel", "")
    s.setState("title", sidecar?.optString("title", "")?.takeIf { it.isNotBlank() } ?: name.replace(Regex("\\.m?js$", RegexOption.IGNORE_CASE), ""))
    s.setState("subtitle", sidecar?.optString("subtitle", "") ?: "")
    s.setState("activeDemoId", "")
    s.setState("hasModel", "true")
    s.setState("files", "[]")
    s.setState("refFiles", "[]")
    s.setState("sourceFiles", "[]")
    s.setState("exportsList", "[]")
    s.setState("extraExportsList", "[]")
    s.setState("primaryGlbExportUrl", "")
    s.setState("primaryGlbSizeLabel", "")
    s.setState("canShareLink", "true")
    explicitLayersFromBridge = false
    applyLayerState(s, emptyList(), emptyList(), "", "")
    s.setState("hasChecks", "false")
    s.setState("checksSummary", "")
    s.setState("checksItems", "[]")
    s.setState("hasSolar", "false")
    s.setState("hasWalkable", "false")
    s.setState("hasBookmarks", "false")
    s.setState("bookmarkNames", "[]")
    s.setState("navigation", "orbit")
    s.setState("activeBookmark", "")
    s.setState("viewerBookmarkName", "")
    s.setState("cameraLensShift", "0")
    s.setState("hiddenMeshList", "[]")
    s.setState("hiddenMeshesStr", "")
    if (!silentLoading) {
      s.setState("isLoadingModel", "true")
      s.setState("loadingLabel", "Compiling $name...")
    }
    updateBackendStatus(s)
  }
  if (same) {
    mainHandler.postDelayed({ postState(store) { it.setState("inlineCode", text) } }, 16L)
  }
}

internal fun AppHostFunctions.openLocalModelFile(store: StateStore, uriStr: String, name: String, sizeLabel: String, silentLoading: Boolean, sidecar: JSONObject? = null, configUrl: String = "") {
  scriptCompileStartedAt.set(0L)
  loadedDemoId = ""
  loadedDemoSource = ""
  activeModelConfigUrl = if (isShareableRemoteModelUrl(configUrl)) configUrl.trim() else ""
  lastViewerMood = ""
  resetLocalVersions(store, "patch", null, "Initial model")
  applySelection(store, JSONArray())
  val effectiveSidecar =
    if (uriStr.startsWith("file://", ignoreCase = true) || uriStr.startsWith("content://", ignoreCase = true)) {
      mergeSidecarOverGlbDefaults(readGlbThreeLiveFromFileUri(uriStr), sidecar)
    } else {
      sidecar
    }
  activeExplicitSidecar = sidecar
  activeSceneThreeLiveApplied = false
  postState(store) { s ->
    resetViewState(s)
    clearCameraState(s)
    s.setState("viewMood", "")
    s.setState("timeOfDayExpr", "")
    applySidecarState(s, effectiveSidecar)
    s.setState("inlineCode", "")
    s.setState("modelUrl", uriStr)
    s.setState("entryFile", "")
    s.setState("modelFile", name)
    s.setState("modelBytesLabel", sizeLabel)
    s.setState("compileMsLabel", "")
    s.setState("title", effectiveSidecar?.optString("title", "")?.takeIf { it.isNotBlank() } ?: name.replace(Regex("\\.gl(b|tf)$", RegexOption.IGNORE_CASE), ""))
    s.setState("subtitle", effectiveSidecar?.optString("subtitle", "") ?: "")
    s.setState("activeDemoId", "")
    s.setState("hasModel", "true")
    s.setState("files", "[]")
    s.setState("refFiles", "[]")
    s.setState("sourceFiles", "[]")
    s.setState("exportsList", "[]")
    s.setState("extraExportsList", "[]")
    s.setState("primaryGlbExportUrl", "")
    s.setState("primaryGlbSizeLabel", sizeLabel)
    s.setState("canShareLink", isShareableRemoteModelUrl(uriStr).toString())
    explicitLayersFromBridge = false
    applyLayerState(s, emptyList(), emptyList(), "", "")
    s.setState("hasChecks", "false")
    s.setState("checksSummary", "")
    s.setState("checksItems", "[]")
    s.setState("hasSolar", "false")
    s.setState("hasWalkable", "false")
    s.setState("hasBookmarks", "false")
    s.setState("bookmarkNames", "[]")
    s.setState("navigation", "orbit")
    s.setState("activeBookmark", "")
    s.setState("viewerBookmarkName", "")
    s.setState("cameraLensShift", "0")
    s.setState("hiddenMeshList", "[]")
    s.setState("hiddenMeshesStr", "")
    if (!silentLoading) {
      s.setState("isLoadingModel", "true")
      s.setState("loadingLabel", "Loading $name...")
    }
    updateBackendStatus(s)
  }
}
