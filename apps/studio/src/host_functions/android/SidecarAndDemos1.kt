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
import com.google.aetherux.render.AetherBlobRegistry
import com.google.aetherux.render.StateStore
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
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
            val rec = if (!o.isNull("recording")) (o.opt("recording") as? String)?.trim().orEmpty() else ""
            val camObj = o.optJSONObject("camera")
            val camOrbit = camObj?.let { c -> if (!c.isNull("orbit")) (c.opt("orbit") as? String)?.trim().orEmpty() else "" } ?: ""
            val camTarget = camObj?.let { c -> if (!c.isNull("target")) (c.opt("target") as? String)?.trim().orEmpty() else "" } ?: ""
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
                recording = rec,
                cameraOrbit = camOrbit,
                cameraTarget = camTarget,
                autoplay = o.optBoolean("autoplay", false),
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
    val obj =
      JSONObject()
        .put("id", d.id)
        .put("file", d.file)
        .put("thumb", d.thumb)
        .put("thumbUrl", resolveDemoThumbUrl(d.thumb))
        .put("tag", d.tag)
        .put("name", d.name)
        .put("description", d.description)
        .put("aliases", JSONArray(d.aliases))
    if (d.recording.isNotEmpty()) obj.put("recording", d.recording)
    if (d.autoplay) obj.put("autoplay", true)
    demoCameraJson(d)?.let { obj.put("camera", it) }
    arr.put(obj)
  }
  return arr.toString()
}

internal fun AppHostFunctions.readDemoSource(preset: DemoScene): String? =
  runCatching {
      appContext.assets.open("scenes/${preset.file}").bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
    }
    .getOrNull()
    ?: runCatching {
      val conn = (URL(PUBLIC_SCENES_BASE_URL + URLEncoder.encode(preset.file, "UTF-8")).openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = 15_000
        readTimeout = 30_000
      }
      try {
        if (conn.responseCode in 200..299) conn.inputStream.bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
        else null
      } finally {
        conn.disconnect()
      }
    }
    .getOrNull()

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

internal fun AppHostFunctions.parseGlbXrTraits(data: ByteArray): JSONObject? {
  if (data.size < 20) return null
  val bb = ByteBuffer.wrap(data, 0, 20).order(ByteOrder.LITTLE_ENDIAN)
  val magic = bb.getInt(0)
  val chunkLen = bb.getInt(12)
  val chunkType = bb.getInt(16)
  val maxJsonBytes = 4 * 1024 * 1024
  if (magic != 0x46546C67 || chunkType != 0x4E4F534A || chunkLen <= 0 || chunkLen > maxJsonBytes) {
    return null
  }
  if (20 + chunkLen > data.size) return null
  val root = runCatching { JSONObject(String(data, 20, chunkLen, StandardCharsets.UTF_8)) }.getOrNull()
    ?: return null
  val nodes = root.optJSONArray("nodes") ?: return null
  var physicsDynamic = 0
  var physicsStatic = 0
  var grab = 0
  var scale = 0
  var passThrough = 0
  var noCollider = 0
  var triggers = 0
  fun isTruthy(v: Any?): Boolean =
    when (v) {
      null, JSONObject.NULL -> false
      is Boolean -> v
      is Number -> v.toDouble() != 0.0
      is String -> v.isNotEmpty()
      else -> true
    }
  for (i in 0 until nodes.length()) {
    val xr = nodes.optJSONObject(i)?.optJSONObject("extras")?.optJSONObject("xr") ?: continue
    val physRaw = xr.opt("physics")
    val phys =
      when (physRaw) {
        is String -> physRaw
        is JSONObject -> physRaw.optString("type", "")
        else -> ""
      }
    if (phys == "dynamic") physicsDynamic += 1
    else if (phys == "static" || phys == "kinematic") physicsStatic += 1
    if (isTruthy(xr.opt("grab"))) grab += 1
    if (isTruthy(xr.opt("scale"))) scale += 1
    if (xr.optString("pointerEvents", "") == "none") passThrough += 1
    if (xr.opt("collider") == false) noCollider += 1
    if (
      isTruthy(xr.opt("onSelect")) || isTruthy(xr.opt("onTap")) || isTruthy(xr.opt("onHover")) ||
        isTruthy(xr.opt("onGrab")) || isTruthy(xr.opt("onRelease")) || isTruthy(xr.opt("triggers")) ||
        isTruthy(xr.opt("behaviors"))
    ) {
      triggers += 1
    }
  }
  return JSONObject()
    .put("physicsDynamic", physicsDynamic)
    .put("physicsStatic", physicsStatic)
    .put("grab", grab)
    .put("scale", scale)
    .put("passThrough", passThrough)
    .put("noCollider", noCollider)
    .put("triggers", triggers)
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
    val envImg = if (!viewer.isNull("environmentImage")) (viewer.opt("environmentImage") as? String)?.trim().orEmpty() else ""
    if (envImg.isNotEmpty()) s.setState("viewEnvironmentImage", envImg)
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
  activeDirectSource = text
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
      s.setState("loadingLabel", if (demoId.isNotEmpty()) "Loading $finalTitle…" else "Preparing $name…")
    }
    emitHostEvent(JSONObject().put("type", "updateBackend"), s)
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
  demoId: String = "",
  fromController: Boolean = false,
  onDone: (() -> Unit)? = null,
) {
  val trimmedDemo = demoId.trim()
  scriptCompileStartedAt.set(0L)
  loadedDemoId = trimmedDemo
  loadedDemoSource = ""
  activeDirectSource = ""
  synchronized(queuedReplayPatches) { queuedReplayPatches.clear() }
  synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.clear() }
  activeModelConfigUrl = if (isShareableRemoteModelUrl(configUrl)) configUrl.trim() else ""
  lastViewerMood = ""
  hostOpenedScene = !fromController
  userTouchedMood = false
  userTouchedView = false
  resetLocalVersions(store, "patch", null, "Initial model")
  applySelection(store, JSONArray())
  if (uriStr.startsWith("file://", ignoreCase = true) || uriStr.startsWith("content://", ignoreCase = true)) {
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
    val displayTitle = sidecar?.optString("title", "")?.takeIf { it.isNotBlank() } ?: name.replace(Regex("\\.gl(b|tf)$", RegexOption.IGNORE_CASE), "")
    s.setState("title", displayTitle)
    s.setState("subtitle", sidecar?.optString("subtitle", "") ?: "")
    s.setState("activeDemoId", trimmedDemo)
    s.setState("hasModel", "true")
    s.setState("files", "[]")
    s.setState("refFiles", "[]")
    s.setState("sourceFiles", "[]")
    s.setState("exportsList", "[]")
    s.setState("extraExportsList", "[]")
    s.setState("primaryGlbExportUrl", "")
    s.setState("primaryGlbSizeLabel", sizeLabel)
    s.setState("canShareLink", (trimmedDemo.isNotEmpty() || isShareableRemoteModelUrl(uriStr)).toString())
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
      s.setState("loadingLabel", "Loading $displayTitle…")
    }
    emitHostEvent(JSONObject().put("type", "updateBackend"), s)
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

internal fun AppHostFunctions.prepareDirectMediaAndroid(
  store: StateStore,
  label: String,
  scriptNameOverride: String,
  onDone: () -> Unit,
) {
  localOverrideSession.set(true)
  loadedDemoId = ""
  loadedDemoSource = ""
  activeModelConfigUrl = ""
  activeDirectSource = ""
  lastViewerMood = ""
  lastViewerConfigJson = null
  activeExplicitSidecar = null
  activeSceneThreeLiveApplied = false
  userTouchedMood = false
  userTouchedView = false
  synchronized(queuedReplayPatches) { queuedReplayPatches.clear() }
  synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.clear() }
  synchronized(savedBookmarksLock) {
    sceneBookmarkNames = emptyList()
    savedBookmarks = emptyList()
  }
  applySelection(store, JSONArray())
  val stem = label.replace(Regex("\\.[^.]+$"), "").ifEmpty { "scene" }
  val scriptName = scriptNameOverride.ifEmpty { "$stem.js" }
  postState(store) { s ->
    resetViewState(s)
    clearCameraState(s)
    s.setState("viewMood", "")
    s.setState("timeOfDayExpr", "")
    s.setState("modelUrl", "")
    s.setState("inlineCode", "")
    s.setState("title", stem)
    s.setState("subtitle", "")
    s.setState("activeDemoId", "")
    s.setState("entryFile", scriptName)
    s.setState("modelFile", "")
    s.setState("modelBytesLabel", "")
    s.setState("compileMsLabel", "")
    s.setState("primaryGlbSizeLabel", "")
    s.setState("canShareLink", "true")
    s.setState("hasModel", "true")
    explicitLayersFromBridge = false
    applyLayerState(s, emptyList(), emptyList(), "", "")
    s.setState("hasChecks", "false")
    s.setState("hasSolar", "false")
    s.setState("hasWalkable", "false")
    s.setState("hasBookmarks", "false")
    s.setState("bookmarkNames", "[]")
    s.setState("navigation", "orbit")
    s.setState("activeBookmark", "")
    s.setState("viewerBookmarkName", "")
    s.setState("cameraLensShift", "0")
    emitHostEvent(JSONObject().put("type", "updateBackend"), s)
    onDone()
  }
}

private const val MAX_LOCAL_BLOB_BYTES = 128L * 1024L * 1024L

internal fun AppHostFunctions.openBlobAndroid(
  store: StateStore,
  blobId: String,
  kind: String,
  name: String,
  sizeLabel: String,
  summary: String,
  reply: (JSONObject) -> Unit,
) {
  if (blobId.isEmpty()) {
    reply(JSONObject().put("error", "Missing blobId"))
    return
  }
  val stat = AetherBlobRegistry.stat(store, blobId, TRUSTED_OWNER)
  if (stat == null) {
    reply(JSONObject().put("error", "Blob not found"))
    return
  }
  if (stat.byteLength > MAX_LOCAL_BLOB_BYTES) {
    reply(JSONObject().put("error", "File exceeds 128 MB limit"))
    return
  }
  val bytes = AetherBlobRegistry.read(store, blobId, TRUSTED_OWNER)
  if (bytes == null) {
    reply(JSONObject().put("error", "Blob not found"))
    return
  }
  val safeName = sanitizeSaveFilename(name, if (kind == "script") "scene.js" else "model.glb")
  if (kind == "script") {
    localOverrideSession.set(true)
    openLocalScriptFile(
      store = store,
      name = safeName,
      text = String(bytes, StandardCharsets.UTF_8),
      summary = summary,
      silentLoading = false,
      fromController = true,
      onDone = { reply(JSONObject().put("ok", true)) },
    )
    return
  }
  val dir = File(appContext.cacheDir, "studio_local_models").apply { mkdirs() }
  val rootCanon = dir.canonicalPath + File.separator
  val outFile = File(dir, "${System.currentTimeMillis()}_$safeName")
  if (!outFile.canonicalPath.startsWith(rootCanon)) {
    reply(JSONObject().put("error", "Invalid file path"))
    return
  }
  runCatching { outFile.writeBytes(bytes) }.onFailure { e ->
    reply(JSONObject().put("error", e.message ?: "Could not write temp model"))
    return
  }
  localOverrideSession.set(true)
  openLocalModelFile(
    store = store,
    uriStr = Uri.fromFile(outFile).toString(),
    name = safeName,
    sizeLabel = sizeLabel,
    silentLoading = false,
    fromController = true,
    onDone = { reply(JSONObject().put("ok", true)) },
  )
}

internal fun AppHostFunctions.openGltfBundleAndroid(
  store: StateStore,
  gltfBlobId: String,
  gltfName: String,
  entries: JSONArray?,
  reply: (JSONObject) -> Unit,
) {
  val gltfBytes = AetherBlobRegistry.read(store, gltfBlobId, TRUSTED_OWNER)
  if (gltfBytes == null) {
    reply(JSONObject().put("error", "glTF blob not found"))
    return
  }
  val bundleDir = File(appContext.cacheDir, "studio_gltf_${System.currentTimeMillis()}").apply { mkdirs() }
  val rootCanon = bundleDir.canonicalPath + File.separator
  var totalBytes = gltfBytes.size.toLong()
  val safeByName = mutableMapOf<String, String>()
  if (entries != null) {
    for (i in 0 until entries.length()) {
      val e = entries.optJSONObject(i) ?: continue
      val eid = e.optString("blobId", "").trim()
      if (eid.isEmpty() || eid == gltfBlobId) continue
      val b = AetherBlobRegistry.read(store, eid, TRUSTED_OWNER) ?: continue
      totalBytes += b.size.toLong()
      val rawName = e.optString("name", "asset_$i")
      val leaf = sanitizeSaveFilename(rawName, "asset_$i")
      val target = File(bundleDir, leaf)
      if (!target.canonicalPath.startsWith(rootCanon)) continue
      target.writeBytes(b)
      safeByName[rawName.lowercase(Locale.ROOT)] = leaf
      safeByName[rawName.replace('\\', '/').substringAfterLast('/').lowercase(Locale.ROOT)] = leaf
    }
  }
  val finalBytes =
    runCatching {
        val json = JSONObject(String(gltfBytes, StandardCharsets.UTF_8))
        fun rewrite(arr: JSONArray?) {
          if (arr == null) return
          for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val u = item.optString("uri", "").trim()
            if (u.isEmpty() || u.startsWith("data:", true) || u.startsWith("http://", true) || u.startsWith("https://", true)) continue
            val decoded = runCatching { URLDecoder.decode(u.replace("+", "%2B"), "UTF-8") }.getOrDefault(u)
            val stripped = decoded.substringBefore('?').substringBefore('#').replace('\\', '/').removePrefix("./")
            val mapped = safeByName[stripped.lowercase(Locale.ROOT)]
              ?: safeByName[stripped.substringAfterLast('/').lowercase(Locale.ROOT)]
            if (mapped != null) item.put("uri", mapped)
          }
        }
        rewrite(json.optJSONArray("buffers"))
        rewrite(json.optJSONArray("images"))
        json.toString().toByteArray(StandardCharsets.UTF_8)
      }
      .getOrDefault(gltfBytes)
  val safeGltf = sanitizeSaveFilename(gltfName, "scene.gltf")
  val outFile = File(bundleDir, safeGltf)
  if (!outFile.canonicalPath.startsWith(rootCanon)) {
    reply(JSONObject().put("error", "Invalid glTF path"))
    return
  }
  outFile.writeBytes(finalBytes)
  localOverrideSession.set(true)
  openLocalModelFile(
    store = store,
    uriStr = Uri.fromFile(outFile).toString(),
    name = safeGltf,
    sizeLabel = if (totalBytes > 0L) formatBytes(totalBytes) else "",
    silentLoading = false,
    fromController = true,
    onDone = { reply(JSONObject().put("ok", true)) },
  )
}
