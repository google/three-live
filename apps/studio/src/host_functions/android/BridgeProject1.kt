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

import com.google.aetherux.render.StateStore
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.stopProjectEvents() {
  val prev = synchronized(eventsLock) {
    eventsGeneration.incrementAndGet()
    activeEventsConn.getAndSet(null)
  }
  prev?.let { runCatching { it.disconnect() } }
}

internal fun AppHostFunctions.reportPatchFailure(store: StateStore, prefix: String, errMsg: String?) {
  val msg = errMsg?.takeIf { it.isNotEmpty() } ?: "Fast patch was rejected by viewer"
  postState(store) { it.setState("editError", "$prefix: $msg") }
  showToast(store, "$prefix: $msg")
}

internal fun AppHostFunctions.applyGlbOnlyLiveUpdate(store: StateStore, ev: JSONObject, proj: JSONObject) {
  val reason = optNullableString(ev, "reason")
  if (reason == "patch" && !ev.optBoolean("rebuilt", false)) {
    val patch = ev.optJSONObject("patch") ?: return
    val res = runCatching { dispatchSceneEdit(store, JSONObject(patch.toString()).put("autoAccept", true)) }
    val r = res.getOrNull()
    if (r == null || r["applied"] != "true") {
      reportPatchFailure(
        store,
        "Patch error",
        r?.get("error")?.takeIf { it.isNotEmpty() } ?: res.exceptionOrNull()?.message,
      )
    }
  } else if (reason == "restore") {
    while (localPatchUndoDepth.get() > 0) {
      val r = runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }.getOrNull()
      if (r == null || r["applied"] != "true") break
    }
    val pending = proj.optJSONArray("pendingPatches") ?: return
    for (i in 0 until pending.length()) {
      val p = pending.optJSONObject(i) ?: continue
      val res =
        runCatching { dispatchSceneEdit(store, JSONObject(p.toString()).put("autoAccept", true)) }
      val r = res.getOrNull()
      if (r == null || r["applied"] != "true") {
        reportPatchFailure(
          store,
          "Patch replay failed",
          r?.get("error")?.takeIf { it.isNotEmpty() } ?: res.exceptionOrNull()?.message,
        )
        break
      }
    }
  }
}

internal fun AppHostFunctions.startProjectEvents(store: StateStore, base: String) {
  val (gen, prev) = synchronized(eventsLock) {
    val g = eventsGeneration.incrementAndGet()
    Pair(g, activeEventsConn.getAndSet(null))
  }
  prev?.let { runCatching { it.disconnect() } }
  if (!bridgeCapabilities.contains("events")) return
  io.execute {
    if (eventsGeneration.get() != gen) return@execute
    var conn: HttpURLConnection? = null
    try {
      conn = (URL(apiUrl(base, "/events")).openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = 8000
        readTimeout = 0
        setRequestProperty("Accept", "text/event-stream")
        setRequestProperty("Cache-Control", "no-cache")
      }
      val registered = synchronized(eventsLock) {
        if (eventsGeneration.get() != gen) {
          false
        } else {
          activeEventsConn.getAndSet(conn)?.let { runCatching { it.disconnect() } }
          true
        }
      }
      if (!registered) {
        runCatching { conn.disconnect() }
        return@execute
      }
      if (conn.responseCode !in 200..299) return@execute
      conn.inputStream.bufferedReader(StandardCharsets.UTF_8).use { reader ->
        while (eventsGeneration.get() == gen && activeEventsConn.get() === conn) {
          val line = reader.readLine() ?: break
          if (!line.startsWith("data:")) continue
          val payload = line.removePrefix("data:").trim()
          val ev = runCatching { JSONObject(payload) }.getOrNull() ?: continue
          val evType = optNullableString(ev, "type")
          if (evType == "project_updated") {
            if (readBool(store, "isEditing", false) || isRestoringVersion.get()) continue
            if (!readBool(store, "hasModel", false) || !isBridgeProjectActive(store)) continue
            val proj = ev.optJSONObject("project") ?: continue
            val nextVer = optNullableString(ev, "versionId", optNullableString(proj, "activeVersionId"))
            val curVer = readStr(store, "activeVersionId", "")
            val rawGlb = optNullableString(proj, "glbUrl")
            val nextUrl = if (rawGlb.isNotEmpty()) apiUrl(base, rawGlb) else ""
            val curUrl = readStr(store, "modelUrl", "")
            if (nextVer.isNotEmpty() && nextVer == curVer && nextUrl == curUrl) continue
            applyProject(store, proj, base, preserveView = true)
            if (readBool(store, "scriptModalOpen", false) && readBool(store, "scriptModalIsBridge", false)) {
              io.execute { notifyScriptModalDiskChange(store, base) }
            }
            if (curUrl.isNotEmpty() && nextUrl == curUrl) {
              applyGlbOnlyLiveUpdate(store, ev, proj)
            }
            val summary =
              optNullableString(ev, "summary", if (nextVer.isNotEmpty()) "Updated $nextVer" else "Scene reloaded")
            showToast(store, "Live reload · $summary")
          } else if (evType == "camera") {
            if (!isBridgeProjectActive(store) || !readBool(store, "hasModel", false)) continue
            ev.optJSONObject("camera")?.let { applyCameraRelay(store, it) }
          } else if (evType == "capture_request") {
            if (!isBridgeProjectActive(store) || !readBool(store, "hasModel", false)) continue
            val reqId = optNullableString(ev, "requestId")
            if (reqId.isNotEmpty()) {
              val maxDim = ev.optInt("maxDimension", 768).coerceIn(128, 2048)
              io.execute { handleBridgeCaptureRequest(store, base, reqId, maxDim) }
            }
          } else if (evType == "bookmarks") {
            if (!isBridgeProjectActive(store)) continue
            val arr = ev.optJSONArray("savedBookmarks") ?: continue
            val list = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
            postState(store) { s ->
              syncBookmarkState(s, synchronized(savedBookmarksLock) { sceneBookmarkNames }, list)
            }
          } else if (evType == "watch_error") {
            val msg = optNullableString(ev, "message")
            if (msg.isNotEmpty()) showToast(store, "Watch build failed: $msg")
          }
        }
      }
    } catch (_: Throwable) {
      // Ignore disconnect on cancel/shutdown.
    } finally {
      if (conn != null) {
        activeEventsConn.compareAndSet(conn, null)
        runCatching { conn.disconnect() }
      }
    }
  }
}

internal val localOverrideSession = AtomicBoolean(false)

internal fun AppHostFunctions.isBridgeProjectActive(store: StateStore): Boolean =
  readBool(store, "bridgeConnected", false) &&
    readStr(store, "activeDemoId", "").isBlank() &&
    !localOverrideSession.get()

internal fun AppHostFunctions.syncBridgeContext(store: StateStore, selections: JSONArray) {
  if (!isBridgeProjectActive(store) || !readBool(store, "hasModel", false) || !bridgeCapabilities.contains("context")) return
  val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
  if (base.isEmpty()) return
  val names = JSONArray()
  var lastHit: JSONArray? = null
  for (i in 0 until selections.length()) {
    val obj = selections.optJSONObject(i) ?: continue
    val mesh = obj.optString("mesh", "").trim()
    if (mesh.isNotEmpty()) names.put(mesh)
    val hx = obj.optDouble("hitX", Double.NaN)
    val hy = obj.optDouble("hitY", Double.NaN)
    val hz = obj.optDouble("hitZ", Double.NaN)
    if (hx.isFinite() && hy.isFinite() && hz.isFinite()) {
      lastHit = JSONArray().put(hx).put(hy).put(hz)
    }
  }
  val payload = JSONObject().put("selection", names).put("prompt", readStr(store, "promptText", ""))
  if (lastHit != null) payload.put("hitPoint", lastHit)
  val cam = JSONObject()
  val orbit = readStr(store, "lastCameraOrbit", "")
  if (orbit.isNotEmpty()) cam.put("orbit", orbit)
  val nav = readStr(store, "navigation", "orbit")
  if (nav.isNotEmpty()) cam.put("navigation", nav)
  val bm = readStr(store, "activeBookmark", "")
  if (bm.isNotEmpty()) cam.put("bookmark", bm)
  if (cam.length() > 0) payload.put("camera", cam)
  val bytes = payload.toString().toByteArray(StandardCharsets.UTF_8)
  io.execute {
    runCatching {
      httpRequest("POST", apiUrl(base, "/context"), mapOf("Content-Type" to "application/json"), bytes)
    }
  }
}

internal fun AppHostFunctions.connectBridge(store: StateStore, rawUrl: String, silent: Boolean) {
  val base = normalizeBaseUrl(rawUrl)
  prefs.edit().putString("bridgeUrl", base).apply()
  postState(store) {
    it.setState("bridgeUrl", base)
    it.setState("bridgeMcpCmd", buildBridgeMcpCmd(base))
  }
  if (base.isEmpty()) return
  runCatching {
      val (code, text) = httpRequest("GET", apiUrl(base, "/health"))
      if (code !in 200..299) error("HTTP $code")
      val health = JSONObject(text)
      if (!health.optBoolean("ok")) error("Unexpected health response")
      val capsArr = health.optJSONArray("capabilities")
      val caps = buildSet {
        if (capsArr != null) {
          for (i in 0 until capsArr.length()) {
            val c = capsArr.optString(i, "")
            if (c.isNotEmpty()) add(c)
          }
        }
      }
      bridgeCapabilities = caps
      val photoMeta = health.optJSONObject("photoreal")
      bridgePhotorealLabel =
        photoMeta?.let {
          optNullableString(it, "label", optNullableString(it, "model", optNullableString(it, "provider")))
            .trim()
        } ?: ""
      val cyclesMeta = health.optJSONObject("cycles")
      bridgeCyclesLabel =
        cyclesMeta?.let { optNullableString(it, "label", optNullableString(it, "provider")).trim() } ?: ""
      val liveWatch = health.optBoolean("watch", false) || caps.contains("live-watch")
      val preserveDirect = silent && readStr(store, "backendMode", "bridge") == "direct"
      val agent = optNullableString(health, "agent", "")
      postState(store) { s ->
        s.setState("bridgeConnected", "true")
        s.setState("bridgeAgent", agent)
        s.setState("bridgeLiveWatch", if (liveWatch) "true" else "false")
        if (!preserveDirect) s.setState("backendMode", "bridge")
        s.setState("bridgeError", "")
        if (caps.contains("auto-frame") && readStr(s, "backendModalContext", "") == "auto-frame") {
          s.setState("backendModalNotice", "")
          s.setState("backendModalContext", "")
          s.setState("frameAutoError", "")
        }
        val hasRunner = caps.contains("coding-agent") || agent.isNotEmpty()
        val modalCtx = readStr(s, "backendModalContext", "")
        if (hasRunner && (modalCtx == "create-media" || modalCtx == "create-prompt")) {
          s.setState("backendModalNotice", "")
          s.setState("backendModalContext", "")
          s.setState("backendModalOpen", "false")
        }
        updateBackendStatus(s)
      }
      if (!preserveDirect) prefs.edit().putString("backendMode", "bridge").apply()
      startProjectEvents(store, base)
      syncBridgeContext(store, readJsonArray(store, "selections"))
      if (!readBool(store, "createModalOpen", false)) {
        val (pCode, pText) = httpRequest("GET", apiUrl(base, "/project"))
        if (pCode in 200..299) {
          applyProject(store, JSONObject(pText), base, preserveView = false)
        }
      }
      if (!silent) {
        val label = agent.ifEmpty { if (liveWatch) "Studio Live Watch" else "Studio bridge" }
        showToast(store, "Connected to $label")
      }
    }
    .onFailure { err ->
      stopProjectEvents()
      bridgeCapabilities = emptySet()
      bridgePhotorealLabel = ""
      bridgeCyclesLabel = ""
      postState(store) { s ->
        s.setState("bridgeConnected", "false")
        s.setState("bridgeAgent", "")
        s.setState("bridgeLiveWatch", "false")
        if (!silent) s.setState("bridgeError", "Could not reach bridge: ${err.message ?: err}")
        updateBackendStatus(s)
      }
    }
}

internal fun AppHostFunctions.applyProject(store: StateStore, project: JSONObject, base: String, preserveView: Boolean) {
  lastViewerMood = project.optJSONObject("viewer")?.optString("mood", "")?.trim() ?: ""
  val files = JSONArray()
  val refFiles = JSONArray()
  val sourceFiles = JSONArray()
  val rawFiles = project.optJSONArray("files") ?: JSONArray()
  for (i in 0 until rawFiles.length()) {
    val f = rawFiles.optJSONObject(i) ?: continue
    val bytes = f.optLong("bytes", 0L)
    val kind = f.optString("kind", "other")
    val item =
      JSONObject()
        .put("path", f.optString("path"))
        .put("name", f.optString("name"))
        .put("kind", kind)
        .put("bytes", bytes)
        .put("sizeLabel", formatBytes(bytes))
        .put("url", apiUrl(base, f.optString("url")))
    files.put(item)
    if (kind == "reference") refFiles.put(item)
    if (kind == "source") sourceFiles.put(item)
  }
  val exports = JSONArray()
  val extraExports = JSONArray()
  var primaryGlbUrl = ""
  var primaryGlbSize = formatBytes(project.optLong("modelBytes", 0L))
  val rawExports = project.optJSONArray("exports") ?: JSONArray()
  for (i in 0 until rawExports.length()) {
    val ex = rawExports.optJSONObject(i) ?: continue
    val id = ex.optString("id")
    val sizeLabel = formatBytes(ex.optLong("bytes", 0L))
    val resolvedUrl = apiUrl(base, ex.optString("url"))
    val item =
      JSONObject()
        .put("id", id)
        .put("label", ex.optString("label"))
        .put("filename", ex.optString("filename"))
        .put("sizeLabel", sizeLabel)
        .put("url", resolvedUrl)
    exports.put(item)
    if (id == "primary") {
      primaryGlbUrl = resolvedUrl
      primaryGlbSize = sizeLabel
    } else {
      extraExports.put(item)
    }
  }
  val versions = JSONArray()
  val rawVersions = project.optJSONArray("versions") ?: JSONArray()
  for (i in 0 until rawVersions.length()) {
    val v = rawVersions.optJSONObject(i) ?: continue
    val active = v.optBoolean("active")
    val glb = v.optString("glbUrl", "")
    val parentVal: Any =
      if (v.has("parentId")) {
        if (v.isNull("parentId")) JSONObject.NULL
        else v.optString("parentId", "").trim().ifEmpty { JSONObject.NULL }
      } else if (i > 0) {
        rawVersions.optJSONObject(i - 1)?.optString("id", "")?.ifEmpty { null } ?: JSONObject.NULL
      } else {
        JSONObject.NULL
      }
    versions.put(
      JSONObject()
        .put("id", v.optString("id"))
        .put("label", v.optString("label", v.optString("id")))
        .put("parentId", parentVal)
        .put("summary", v.optString("summary", ""))
        .put("glbUrl", if (glb.isNotEmpty()) apiUrl(base, glb) else "")
        .put("active", active)
    )
  }
  val canUndoByVersion = resolveUndoTargetId(versions).isNotEmpty()
  val rawGlb = project.optString("glbUrl", "")
  val resolvedGlb = if (rawGlb.isNotEmpty()) apiUrl(base, rawGlb) else ""
  val cam = project.optJSONObject("camera")
  postState(store) { s ->
    val prevUrl = readStr(s, "modelUrl", "")
    localOverrideSession.set(false)
    loadedDemoId = ""
    loadedDemoSource = ""
    activeModelConfigUrl = ""
    if (!preserveView) resetViewState(s)
    val viewerCfg = project.optJSONObject("viewer")
    if (!preserveView) {
      val explicitSidecar = JSONObject()
      val rawProjTitle = (project.opt("title") as? String)?.trim().orEmpty()
      if (rawProjTitle.isNotEmpty()) explicitSidecar.put("title", rawProjTitle)
      val rawProjSubtitle = (project.opt("subtitle") as? String)?.trim().orEmpty()
      if (rawProjSubtitle.isNotEmpty()) explicitSidecar.put("subtitle", rawProjSubtitle)
      if (cam != null && cam.length() > 0) explicitSidecar.put("camera", cam)
      if (viewerCfg != null && viewerCfg.length() > 0) explicitSidecar.put("viewer", viewerCfg)
      activeExplicitSidecar = if (explicitSidecar.length() > 0) explicitSidecar else null
      activeSceneThreeLiveApplied = false
      val vSolar = viewerCfg?.optJSONObject("solar")
      lastViewerSolar =
        if (vSolar != null && (vSolar.opt("latitude") as? Number)?.toDouble()?.isFinite() == true) {
          vSolar
        } else null
      s.setState("viewMood", lastViewerMood)
      s.setState("timeOfDayExpr", "")
      applyViewerExposure(s, viewerCfg)
    }
    if (!preserveView || viewerCfg != null) {
      applyViewerAmbientOcclusion(s, viewerCfg)
    }
    val projectTitle = project.optString("title", "Three-Live Studio")
    s.setState("title", projectTitle)
    s.setState("subtitle", project.optString("subtitle", ""))
    s.setState("reopenBridgeTitle", projectTitle)
    s.setState("activeDemoId", "")
    s.setState("entryFile", project.optString("entryFile", ""))
    s.setState("modelFile", project.optString("modelFile", ""))
    s.setState("modelBytesLabel", formatBytes(project.optLong("modelBytes", 0L)))
    s.setState("compileMsLabel", "")
    scriptCompileStartedAt.set(0L)
    project.optInt("meshCount", 0).takeIf { it > 0 }?.let { s.setState("meshCount", it.toString()) }
    project.optInt("triCount", 0).takeIf { it > 0 }?.let { s.setState("triCount", it.toString()) }
    s.setState("files", files.toString())
    s.setState("refFiles", refFiles.toString())
    s.setState("sourceFiles", sourceFiles.toString())
    s.setState("exportsList", exports.toString())
    s.setState("extraExportsList", extraExports.toString())
    s.setState("primaryGlbExportUrl", primaryGlbUrl)
    s.setState("primaryGlbSizeLabel", primaryGlbSize)
    s.setState("canShareLink", canShareBridgeEntry(project.optString("entryFile", ""), sourceFiles).toString())
    val activeVersionId = project.optString("activeVersionId", "")
    val (historyItems, activeVersionLabel) = buildHistoryState(versions, activeVersionId)
    s.setState("versions", versions.toString())
    s.setState("historyItems", historyItems.toString())
    s.setState("activeVersionId", activeVersionId)
    s.setState("activeVersionLabel", activeVersionLabel)
    s.setState("historyOpen", "false")
    s.setState("canUndo", (canUndoByVersion || localPatchUndoDepth.get() > 0).toString())
    val checks = project.optJSONObject("checks")
    if (checks != null) {
      s.setState("hasChecks", "true")
      s.setState("checksOk", checks.optBoolean("ok").toString())
      s.setState("checksSummary", checks.optString("summary", ""))
      s.setState("checksItems", (checks.optJSONArray("items") ?: JSONArray()).toString())
    } else if (!preserveView) {
      s.setState("hasChecks", "false")
      s.setState("checksSummary", "")
      s.setState("checksItems", "[]")
    }
    val solar = project.optJSONObject("solar")
    if (project.optBoolean("hasSolar") && solar != null) {
      applySolarMeta(s, solar, preserveView)
    } else if (!preserveView && resolvedGlb.isEmpty()) {
      s.setState("hasSolar", "false")
    }
    val bms = project.optJSONArray("bookmarkNames")
    val savedArr = project.optJSONArray("savedBookmarks")
    val projSaved = savedArr?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it) } }
    val projNames = bms?.let { a -> (0 until a.length()).mapNotNull { a.optString(it).takeIf { n -> n.isNotEmpty() } } }
    if (!projNames.isNullOrEmpty() || !projSaved.isNullOrEmpty()) {
      syncBookmarkState(
        s,
        projNames ?: emptyList(),
        projSaved ?: synchronized(savedBookmarksLock) { savedBookmarks },
      )
    } else if (!preserveView) {
      syncBookmarkState(s, emptyList(), emptyList())
    }
    val layersArr = project.optJSONArray("layerNames")
    if (layersArr != null && layersArr.length() > 0) {
      val list = (0 until layersArr.length()).map { layersArr.optString(it) }.filter { it.isNotEmpty() }
      val hidden = if (preserveView) parseStringArray(readStr(s, "hiddenLayerList", "[]")) else emptyList()
      val solo = if (preserveView) readStr(s, "soloLayer", "") else ""
      val filter = if (preserveView) readStr(s, "layerFilter", "") else ""
      explicitLayersFromBridge = true
      applyLayerState(s, list, hidden, solo, filter)
    } else if (!preserveView) {
      explicitLayersFromBridge = false
      applyLayerState(s, emptyList(), emptyList(), "", "")
    }
    if (!preserveView) {
      val orbit = cam?.optString("orbit", "") ?: ""
      val target = cam?.optString("target", "") ?: ""
      val fov = cam?.optString("fieldOfView", "") ?: ""
      val (minFov, maxFov) = resolveDefaultFovBounds(cam, viewerCfg)
      s.setState("defaultCameraOrbit", orbit)
      s.setState("defaultCameraTarget", target)
      sceneDefaultTarget = target
      lastCameraTarget = target
      lastWalkPitchDeg = Double.NaN
      s.setState("defaultMinFieldOfView", minFov)
      s.setState("defaultMaxFieldOfView", maxFov)
      s.setState("defaultFieldOfView", fov)
      s.setState("minFieldOfView", minFov)
      s.setState("maxFieldOfView", maxFov)
      s.setState("fieldOfView", fov)
      s.setState("minCameraOrbit", cam?.optString("minOrbit", "") ?: "")
      s.setState("maxCameraOrbit", cam?.optString("maxOrbit", "") ?: "")
      if (orbit.isNotEmpty()) s.setState("pinnedCameraOrbit", orbit)
      if (target.isNotEmpty()) s.setState("pinnedCameraTarget", target)
    }
    if (resolvedGlb.isNotEmpty()) {
      if (prevUrl != resolvedGlb) {
        localPatchUndoDepth.set(0)
        val pending = project.optJSONArray("pendingPatches")
        synchronized(queuedReplayPatches) {
          queuedReplayPatches.clear()
          if (pending != null) {
            for (i in 0 until pending.length()) {
              pending.optJSONObject(i)?.let { queuedReplayPatches.add(it) }
            }
          }
        }
        s.setState("isLoadingModel", "true")
        s.setState("loadingLabel", (if (preserveView) "Updating " else "Loading ") + project.optString("title", "model") + "...")
      }
      val currentPending = project.optJSONArray("pendingPatches")
      synchronized(activeBridgePendingPatches) {
        activeBridgePendingPatches.clear()
        if (currentPending != null) {
          for (i in 0 until currentPending.length()) {
            currentPending.optJSONObject(i)?.let { activeBridgePendingPatches.add(it.toString()) }
          }
        }
      }
      s.setState("inlineCode", "")
      s.setState("modelUrl", resolvedGlb)
      s.setState("hasModel", "true")
    } else if (readStr(s, "inlineCode", "").isEmpty()) {
      s.setState("isLoadingModel", "false")
      s.setState("hasModel", "false")
    }
    updateBackendStatus(s)
  }
}

internal fun AppHostFunctions.applyPatchProjectMetadata(store: StateStore, project: JSONObject, base: String) {
  val files = JSONArray()
  val refFiles = JSONArray()
  val sourceFiles = JSONArray()
  val rawFiles = project.optJSONArray("files") ?: JSONArray()
  for (i in 0 until rawFiles.length()) {
    val f = rawFiles.optJSONObject(i) ?: continue
    val bytes = f.optLong("bytes", 0L)
    val kind = f.optString("kind", "other")
    val item =
      JSONObject()
        .put("path", f.optString("path"))
        .put("name", f.optString("name"))
        .put("kind", kind)
        .put("bytes", bytes)
        .put("sizeLabel", formatBytes(bytes))
        .put("url", apiUrl(base, f.optString("url")))
    files.put(item)
    if (kind == "reference") refFiles.put(item)
    if (kind == "source") sourceFiles.put(item)
  }
  val exports = JSONArray()
  val extraExports = JSONArray()
  var primaryGlbUrl = ""
  var primaryGlbSize = formatBytes(project.optLong("modelBytes", 0L))
  val rawExports = project.optJSONArray("exports") ?: JSONArray()
  for (i in 0 until rawExports.length()) {
    val ex = rawExports.optJSONObject(i) ?: continue
    val id = ex.optString("id")
    val sizeLabel = formatBytes(ex.optLong("bytes", 0L))
    val resolvedUrl = apiUrl(base, ex.optString("url"))
    val item =
      JSONObject()
        .put("id", id)
        .put("label", ex.optString("label"))
        .put("filename", ex.optString("filename"))
        .put("sizeLabel", sizeLabel)
        .put("url", resolvedUrl)
    exports.put(item)
    if (id == "primary") {
      primaryGlbUrl = resolvedUrl
      primaryGlbSize = sizeLabel
    } else {
      extraExports.put(item)
    }
  }
  val versions = JSONArray()
  val rawVersions = project.optJSONArray("versions") ?: JSONArray()
  for (i in 0 until rawVersions.length()) {
    val v = rawVersions.optJSONObject(i) ?: continue
    val active = v.optBoolean("active")
    val glb = v.optString("glbUrl", "")
    val parentVal: Any =
      if (v.has("parentId")) {
        if (v.isNull("parentId")) JSONObject.NULL
        else v.optString("parentId", "").trim().ifEmpty { JSONObject.NULL }
      } else if (i > 0) {
        rawVersions.optJSONObject(i - 1)?.optString("id", "")?.ifEmpty { null } ?: JSONObject.NULL
      } else {
        JSONObject.NULL
      }
    versions.put(
      JSONObject()
        .put("id", v.optString("id"))
        .put("label", v.optString("label", v.optString("id")))
        .put("parentId", parentVal)
        .put("summary", v.optString("summary", ""))
        .put("glbUrl", if (glb.isNotEmpty()) apiUrl(base, glb) else "")
        .put("active", active)
    )
  }
  val currentPending = project.optJSONArray("pendingPatches")
  synchronized(activeBridgePendingPatches) {
    activeBridgePendingPatches.clear()
    if (currentPending != null) {
      for (i in 0 until currentPending.length()) {
        currentPending.optJSONObject(i)?.let { activeBridgePendingPatches.add(it.toString()) }
      }
    }
  }
  val canUndoByVersion = resolveUndoTargetId(versions).isNotEmpty()
  val entryFileStr = project.optString("entryFile", "")
  val canShareBridge = canShareBridgeEntry(entryFileStr, sourceFiles)
  postState(store) { s ->
    val nextTitle = project.optString("title", "")
    if (nextTitle.isNotEmpty()) s.setState("reopenBridgeTitle", nextTitle)
    s.setState("entryFile", entryFileStr)
    s.setState("modelFile", project.optString("modelFile", ""))
    s.setState("modelBytesLabel", formatBytes(project.optLong("modelBytes", 0L)))
    project.optInt("meshCount", 0).takeIf { it > 0 }?.let { s.setState("meshCount", it.toString()) }
    project.optInt("triCount", 0).takeIf { it > 0 }?.let { s.setState("triCount", it.toString()) }
    s.setState("files", files.toString())
    s.setState("refFiles", refFiles.toString())
    s.setState("sourceFiles", sourceFiles.toString())
    s.setState("exportsList", exports.toString())
    s.setState("extraExportsList", extraExports.toString())
    s.setState("primaryGlbExportUrl", primaryGlbUrl)
    s.setState("primaryGlbSizeLabel", primaryGlbSize)
    s.setState("canShareLink", canShareBridge.toString())
    val activeVersionId = project.optString("activeVersionId", "")
    val (historyItems, activeVersionLabel) = buildHistoryState(versions, activeVersionId)
    s.setState("versions", versions.toString())
    s.setState("historyItems", historyItems.toString())
    s.setState("activeVersionId", activeVersionId)
    s.setState("activeVersionLabel", activeVersionLabel)
    s.setState("historyOpen", "false")
    s.setState("canUndo", (canUndoByVersion || localPatchUndoDepth.get() > 0).toString())
  }
}
