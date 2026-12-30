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
import kotlin.math.roundToInt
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
  return tl to 0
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
    val dlRaw = viewer.optString("daylightLamps", "").trim().lowercase(Locale.ROOT)
    s.setState(
      "viewDaylightLamps",
      if (dlRaw == "auto" || dlRaw == "all-punctual" || dlRaw == "on" || dlRaw == "off") dlRaw else "",
    )
    val maxLights = (viewer.opt("maxActiveLocalLights") as? Number)?.toDouble()?.takeIf { it.isFinite() && it >= 0.0 }
    s.setState("viewMaxActiveLocalLights", maxLights?.roundToInt()?.toString() ?: "")
    val maxShadows = (viewer.opt("maxLocalShadowLights") as? Number)?.toDouble()?.takeIf { it.isFinite() && it >= 0.0 }
    s.setState("viewMaxLocalShadowLights", maxShadows?.roundToInt()?.toString() ?: "")
    val solar = viewer.optJSONObject("solar")
    if (solar != null && solar.length() > 0) {
      lastViewerSolar = JSONObject(solar.toString())
      val lat = (solar.opt("latitude") as? Number)?.toDouble()?.takeIf { it.isFinite() }
      s.setState("solarLatitude", lat?.toString() ?: "")
      val lon = (solar.opt("longitude") as? Number)?.toDouble()?.takeIf { it.isFinite() }
      s.setState("solarLongitude", lon?.toString() ?: "")
      val yaw = (solar.opt("northYawDeg") as? Number)?.toDouble()?.takeIf { it.isFinite() }
      s.setState("northYaw", yaw?.toString() ?: "")
    }
  }
}

internal fun AppHostFunctions.openLocalScriptFile(
  store: StateStore,
  name: String,
  text: String,
  summary: String,
  silentLoading: Boolean,
  sidecar: JSONObject? = null,
  titleOverride: String = "",
  subtitleOverride: String = "",
  demoId: String = "",
  viewerConfig: JSONObject? = null,
  fromController: Boolean = false,
  onDone: (() -> Unit)? = null,
) {
  loadedDemoId = demoId
  loadedDemoSource = if (demoId.isNotEmpty()) text else ""
  activeModelConfigUrl = ""
  lastViewerMood = ""
  activeExplicitSidecar = sidecar
  activeSceneThreeLiveApplied = false
  hostOpenedScene = !fromController
  userTouchedMood = false
  userTouchedView = false
  pendingRawGlbThreeLive.set(null)
  if (demoId.isNotEmpty()) {
    synchronized(queuedReplayPatches) { queuedReplayPatches.clear() }
    synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.clear() }
  }
  scriptCompileStartedAt.set(System.currentTimeMillis())
  resetLocalVersions(store, "code", text, summary)
  applySelection(store, JSONArray())
  val effectiveSidecar =
    if (sidecar != null) sidecar
    else if (viewerConfig != null) JSONObject().put("viewer", viewerConfig)
    else null
  lastViewerConfigJson = effectiveSidecar?.optJSONObject("viewer")?.toString()
  val hasSolarCfg = effectiveSidecar?.optJSONObject("viewer")?.optJSONObject("solar")?.let { it.length() > 0 } == true
  val finalTitle =
    titleOverride.takeIf { it.isNotBlank() }
      ?: sidecar?.optString("title", "")?.takeIf { it.isNotBlank() }
      ?: name.replace(Regex("\\.m?js$", RegexOption.IGNORE_CASE), "")
  val finalSubtitle =
    subtitleOverride.takeIf { it.isNotBlank() }
      ?: sidecar?.optString("subtitle", "")
      ?: ""
  val same = readStr(store, "inlineCode", "") == text
  postState(store) { s ->
    resetViewState(s)
    clearCameraState(s)
    s.setState("viewMood", "")
    s.setState("timeOfDayExpr", "")
    if (!hasSolarCfg) {
      s.setState("solarLatitude", "")
      s.setState("solarLongitude", "")
      s.setState("northYaw", "")
    }
    applySidecarState(s, effectiveSidecar)
    s.setState("modelUrl", "")
    s.setState("inlineCode", if (same) "" else text)
    s.setState("entryFile", name)
    s.setState("modelFile", "")
    s.setState("modelBytesLabel", "")
    s.setState("compileMsLabel", "")
    s.setState("title", finalTitle)
    s.setState("subtitle", finalSubtitle)
    s.setState("activeDemoId", demoId)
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
      s.setState("loadingLabel", if (demoId.isNotEmpty()) "Loading $finalTitle..." else "Compiling $name...")
    }
    updateBackendStatus(s)
    onDone?.invoke()
  }
  if (same) {
    mainHandler.postDelayed({ postState(store) { it.setState("inlineCode", text) } }, 16L)
  }
}

internal fun AppHostFunctions.openLocalModelFile(
  store: StateStore,
  uriStr: String,
  name: String,
  sizeLabel: String,
  silentLoading: Boolean,
  sidecar: JSONObject? = null,
  explicitSidecar: JSONObject? = sidecar,
  configUrl: String = "",
  fromController: Boolean = false,
  onDone: (() -> Unit)? = null,
) {
  scriptCompileStartedAt.set(0L)
  loadedDemoId = ""
  loadedDemoSource = ""
  activeModelConfigUrl = if (isShareableRemoteModelUrl(configUrl)) configUrl.trim() else ""
  lastViewerMood = ""
  hostOpenedScene = !fromController
  userTouchedMood = false
  userTouchedView = false
  resetLocalVersions(store, "patch", null, "Initial model")
  applySelection(store, JSONArray())
  if (!fromController && (uriStr.startsWith("file://", ignoreCase = true) || uriStr.startsWith("content://", ignoreCase = true))) {
    pendingRawGlbThreeLive.set(readGlbThreeLiveFromFileUri(uriStr))
  } else {
    pendingRawGlbThreeLive.set(null)
  }
  activeExplicitSidecar = explicitSidecar
  lastViewerConfigJson = sidecar?.optJSONObject("viewer")?.toString()
  activeSceneThreeLiveApplied = false
  val hasSolarCfg = sidecar?.optJSONObject("viewer")?.optJSONObject("solar")?.let { it.length() > 0 } == true
  postState(store) { s ->
    resetViewState(s)
    clearCameraState(s)
    s.setState("viewMood", "")
    s.setState("timeOfDayExpr", "")
    if (!hasSolarCfg) {
      s.setState("solarLatitude", "")
      s.setState("solarLongitude", "")
      s.setState("northYaw", "")
    }
    applySidecarState(s, sidecar)
    s.setState("inlineCode", "")
    s.setState("modelUrl", uriStr)
    s.setState("entryFile", "")
    s.setState("modelFile", name)
    s.setState("modelBytesLabel", sizeLabel)
    s.setState("compileMsLabel", "")
    s.setState("title", sidecar?.optString("title", "")?.takeIf { it.isNotBlank() } ?: name.replace(Regex("\\.gl(b|tf)$", RegexOption.IGNORE_CASE), ""))
    s.setState("subtitle", sidecar?.optString("subtitle", "") ?: "")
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
    onDone?.invoke()
  }
}

internal fun AppHostFunctions.syncViewerCache(viewer: JSONObject?) {
  if (viewer == null) {
    lastViewerMood = ""
    lastViewerSolar = null
    lastViewerExposure = null
    lastViewerConfigJson = null
    return
  }
  lastViewerConfigJson = viewer.toString()
  lastViewerMood = viewer.optString("mood", "").trim()
  val vSolar = viewer.optJSONObject("solar")
  lastViewerSolar =
    if (vSolar != null && vSolar.length() > 0) JSONObject(vSolar.toString()) else null
  val snap = JSONObject()
  if (viewer.has("exposure") && !viewer.isNull("exposure")) {
    when (val ev = viewer.opt("exposure")) {
      is String -> if (ev.trim().equals("auto", ignoreCase = true)) snap.put("exposure", "auto")
      is Number -> ev.toDouble().takeIf { it.isFinite() }?.let { snap.put("exposure", kotlin.math.max(0.0, it)) }
    }
  }
  for (k in listOf("exposureMin", "exposureMax", "exposureSpeed")) {
    if (viewer.has(k) && !viewer.isNull(k)) {
      parsePositiveDecimalBound(viewer.opt(k))?.let { snap.put(k, it) }
    }
  }
  lastViewerExposure = if (snap.length() > 0) snap else null
}

internal fun serializeDemosMeta(demos: List<DemoScene>): JSONArray {
  val arr = JSONArray()
  for (d in demos) {
    arr.put(
      JSONObject()
        .put("id", d.id)
        .put("file", d.file)
        .put("thumb", d.thumb)
        .put("tag", d.tag)
        .put("name", d.name)
        .put("description", d.description)
        .put("aliases", JSONArray(d.aliases))
        .put("featured", d.featured)
    )
  }
  return arr
}
