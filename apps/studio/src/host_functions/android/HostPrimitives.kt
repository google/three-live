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

import com.google.aetherux.render.HostFunctionCall
import com.google.aetherux.render.HostFunctionCallback
import com.google.aetherux.render.HostFunctionRegistry
import com.google.aetherux.render.HostFunctionReply
import java.nio.charset.StandardCharsets
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

private val ALLOWED_NON_SECRET_PREFS =
  setOf("bridgeUrl", "backendMode", "bridgeSetupRunner", "editSpeedMode")

private const val MAX_EVENT_BATCH_BYTES = 180_000
private const val MAX_SINGLE_EVENT_BYTES = 240_000
private const val MAX_PENDING_HOST_EVENTS = 256

internal fun parseCallArgs(call: HostFunctionCall): JSONObject {
  val raw = call.rawArgsJson.trim()
  if (raw.isNotEmpty()) {
    runCatching { JSONObject(raw) }.getOrNull()?.let { return it }
  }
  val obj = JSONObject()
  for ((k, v) in call.args) obj.put(k, v)
  return obj
}

internal fun completeJson(cb: HostFunctionCallback, obj: JSONObject) {
  cb.complete(Result.success(HostFunctionReply(resultJson = obj.toString())))
}

private fun completeRaw(cb: HostFunctionCallback, json: String) {
  cb.complete(Result.success(HostFunctionReply(resultJson = json)))
}

private fun AppHostFunctions.popEventBatchLocked(): Pair<String, Int> {
  val sb = StringBuilder("{\"events\":[")
  var count = 0
  var totalBytes = 24
  while (pendingHostEvents.isNotEmpty()) {
    val next = pendingHostEvents.first()
    val size = next.toByteArray(StandardCharsets.UTF_8).size + 2
    if (size > MAX_SINGLE_EVENT_BYTES) {
      pendingHostEvents.removeAt(0)
      continue
    }
    if (count > 0 && totalBytes + size > MAX_EVENT_BATCH_BYTES) break
    pendingHostEvents.removeAt(0)
    if (count > 0) sb.append(',')
    sb.append(next)
    count += 1
    totalBytes += size
  }
  sb.append("],\"more\":")
  sb.append(pendingHostEvents.isNotEmpty())
  sb.append('}')
  return sb.toString() to count
}

internal fun AppHostFunctions.emitHostEvent(ev: JSONObject) {
  val encoded = ev.toString()
  val isSyncCtx = ev.optString("type") == "syncBridgeContext"
  var waiter: HostFunctionCallback? = null
  var batchJson: String? = null
  synchronized(hostEventsLock) {
    if (isSyncCtx && pendingHostEvents.isNotEmpty()) {
      val lastType = runCatching { JSONObject(pendingHostEvents.last()).optString("type") }.getOrNull()
      if (lastType == "syncBridgeContext") return
    }
    while (pendingHostEvents.size >= MAX_PENDING_HOST_EVENTS) {
      pendingHostEvents.removeAt(0)
    }
    pendingHostEvents.add(encoded)
    if (hostEventWaiter != null) {
      val (json, count) = popEventBatchLocked()
      if (count > 0) {
        waiter = hostEventWaiter
        hostEventWaiter = null
        batchJson = json
      }
    }
  }
  if (waiter != null && batchJson != null) {
    completeRaw(waiter, batchJson)
  }
}

internal fun AppHostFunctions.registerHostPrimitives() {
  HostFunctionRegistry.registerAsync("studio.host.init") { call, cb ->
    val store = call.stateStore
    if (store == null || !initialized.compareAndSet(false, true)) {
      completeJson(
        cb,
        JSONObject()
          .put("alreadyInitialized", true)
          .put("platform", "android")
          .put("origin", "")
          .put("href", "")
          .put("baseHref", "")
          .put("isHostedCrossOrigin", false)
          .put("defaultBridgeUrl", DEFAULT_BRIDGE_URL),
      )
      return@registerAsync
    }
    val savedUrl = prefs.getString("bridgeUrl", DEFAULT_BRIDGE_URL) ?: DEFAULT_BRIDGE_URL
    val savedMode = prefs.getString("backendMode", "bridge") ?: "bridge"
    val savedSetupRunner = prefs.getString("bridgeSetupRunner", "antigravity") ?: "antigravity"
    val savedSpeed = prefs.getString("editSpeedMode", "auto") ?: "auto"
    val directProvider = prefs.getString("directProvider", "gemini") ?: "gemini"
    val directEndpoint = prefs.getString("directEndpoint", "") ?: ""
    val directModel = prefs.getString("directModel", "gemini-2.5-flash") ?: "gemini-2.5-flash"
    val directImageModel = prefs.getString("directImageModel", "") ?: ""
    val directApiKey = prefs.getString("directApiKey", "") ?: ""
    val photoProvider = normalizePhotoProvider(prefs.getString("photoProvider", "") ?: "")
    val photoImageModel = prefs.getString("photoImageModel", "") ?: ""
    val photoApiKey = prefs.getString("photoApiKey", "") ?: ""

    io.execute {
      val demos = loadDemoManifest()
      val serializedFeatured = serializeDemos(demos.filter { it.featured })
      val bundledMeta = serializeDemosMeta(demos)
      postState(store) { s ->
        s.setState("directProvider", directProvider)
        s.setState("directEndpoint", directEndpoint)
        s.setState("directModel", directModel)
        s.setState("directImageModel", directImageModel)
        s.setState("directApiKey", directApiKey)
        s.setState("photoProvider", photoProvider)
        s.setState("photoImageModel", photoImageModel)
        s.setState("photoApiKey", photoApiKey)
        s.setState("demoScenes", serializedFeatured)
        updateBackendStatus(s)
        syncPhotoStageLayout(s, 0, 0)
        syncCreateMediaCapability(s)
        completeJson(
          cb,
          JSONObject()
            .put("alreadyInitialized", false)
            .put("platform", "android")
            .put("origin", "")
            .put("href", "")
            .put("baseHref", "")
            .put("isHostedCrossOrigin", false)
            .put("defaultBridgeUrl", DEFAULT_BRIDGE_URL)
            .put(
              "prefs",
              JSONObject()
                .put("bridgeUrl", savedUrl)
                .put("backendMode", savedMode)
                .put("bridgeSetupRunner", savedSetupRunner)
                .put("editSpeedMode", savedSpeed),
            )
            .put("arAvailable", true)
            .put("xrDevice", "phone")
            .put("arPill", true)
            .put("arIsStill", false)
            .put("photoCanNativeShare", true)
            .put("bundledDemos", bundledMeta),
        )
      }
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.drainEvents") { call, cb ->
    val args = parseCallArgs(call)
    if (args.optBoolean("cancel", false)) {
      val prev = synchronized(hostEventsLock) {
        val p = hostEventWaiter
        hostEventWaiter = null
        p
      }
      val closedJson = "{\"events\":[],\"more\":false,\"closed\":true}"
      prev?.let { completeRaw(it, closedJson) }
      completeRaw(cb, closedJson)
      return@registerAsync
    }
    val wait = args.optBoolean("wait", false)
    var immediate: String? = null
    var displaced: HostFunctionCallback? = null
    synchronized(hostEventsLock) {
      if (pendingHostEvents.isNotEmpty() || !wait) {
        val (json, count) = popEventBatchLocked()
        if (count > 0 || !wait) {
          immediate = json
        } else {
          displaced = hostEventWaiter
          hostEventWaiter = cb
        }
      } else {
        displaced = hostEventWaiter
        hostEventWaiter = cb
      }
    }
    if (immediate != null) {
      completeRaw(cb, immediate)
    } else if (displaced != null) {
      completeRaw(displaced, "{\"events\":[],\"more\":false,\"closed\":true}")
    }
  }

  HostFunctionRegistry.register("studio.host.savePref") { call ->
    val args = parseCallArgs(call)
    val key = args.optString("key", "")
    val allowed = key in ALLOWED_NON_SECRET_PREFS || (key.startsWith("bookmarks.") && key.length <= 128)
    if (allowed) {
      val value = if (args.has("value") && !args.isNull("value")) args.opt("value")?.toString() ?: "" else ""
      prefs.edit().putString(key, value).apply()
    }
    null
  }

  HostFunctionRegistry.register("studio.host.setBridgeMeta") { call ->
    val store = call.stateStore ?: return@register null
    val args = parseCallArgs(call)
    val capsArr = args.optJSONArray("capabilities")
    bridgeCapabilities = buildSet {
      if (capsArr != null) {
        for (i in 0 until capsArr.length()) {
          val c = capsArr.optString(i, "").trim()
          if (c.isNotEmpty()) add(c)
        }
      }
    }
    bridgePhotorealLabel = args.optString("photorealLabel", "")
    bridgeCyclesLabel = args.optString("cyclesLabel", "")
    postState(store) { updateBackendStatus(it) }
    null
  }

  HostFunctionRegistry.registerAsync("studio.host.getBridgeContextMeta") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject())
      return@registerAsync
    }
    postState(store) { s ->
      completeJson(
        cb,
        JSONObject()
          .put("orbit", readStr(s, "lastCameraOrbit", ""))
          .put("target", "")
          .put("isRestoringVersion", isRestoringVersion.get())
          .put("hasPendingCompile", pendingCompile.get() != null),
      )
    }
  }

  HostFunctionRegistry.register("studio.host.handleBridgeEvent") { call ->
    val store = call.stateStore ?: return@register null
    val args = parseCallArgs(call)
    when (args.optString("type", "")) {
      "camera" -> {
        args.optJSONObject("camera")?.let { applyCameraRelay(store, it) }
      }
      "capture_request" -> {
        val reqId = args.optString("requestId", "")
        if (reqId.isNotEmpty()) {
          val base = args.optString("base", "")
          val maxDim = args.optInt("maxDimension", 768).coerceIn(128, 2048)
          io.execute { handleBridgeCaptureRequest(store, base, reqId, maxDim) }
        }
      }
      "bookmarks" -> {
        synchronized(savedBookmarksLock) {
          args.optJSONArray("sceneBookmarkNames")?.let { arr ->
            sceneBookmarkNames = (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { n -> n.isNotEmpty() } }
          }
          args.optJSONArray("savedBookmarks")?.let { arr ->
            savedBookmarks = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
          }
        }
      }
      "update_backend" -> {
        postState(store) { updateBackendStatus(it) }
      }
      "sync_lens_shift" -> Unit
      "bookmark_camera" -> {
        if (args.optBoolean("embedded", false)) {
          lastWalkPitchDeg = Double.NaN
        } else {
          val target = args.optString("target", "")
          if (target.isNotEmpty()) lastCameraTarget = target
          lastWalkPitchDeg =
            if (args.has("pitchDeg") && !args.isNull("pitchDeg")) args.optDouble("pitchDeg", Double.NaN)
            else Double.NaN
          val act = args.optJSONObject("action")
          if (act != null) postState(store) { emitCameraAction(it, act) }
        }
      }
      "open_create" -> {
        sampleAduReqGen.incrementAndGet()
        synchronized(createLock) {
          createOpenEntries.clear()
          createMediaEntries.clear()
        }
        postState(store) { syncCreateMediaCapability(it) }
      }
      "clear_create_media" -> {
        sampleAduReqGen.incrementAndGet()
        synchronized(createLock) { createMediaEntries.clear() }
      }
      "sync_create_cap" -> {
        postState(store) { syncCreateMediaCapability(it) }
      }
    }
    null
  }

  HostFunctionRegistry.registerAsync("studio.host.dispatchSceneEdit") { call, cb ->
    val store = call.stateStore
    val args = parseCallArgs(call)
    val patch = args.optJSONObject("patch")
    if (store == null || patch == null) {
      completeJson(cb, JSONObject().put("applied", false).put("error", "Missing patch"))
      return@registerAsync
    }
    io.execute {
      val res = runCatching { dispatchSceneEdit(store, patch) }
      val r = res.getOrNull()
      val depth = r?.get("undoDepth")?.toIntOrNull()
        ?: r?.get("undoDepth")?.toDoubleOrNull()?.toInt()
        ?: localPatchUndoDepth.get()
      completeJson(
        cb,
        JSONObject()
          .put("applied", r != null && r["applied"] == "true")
          .put("error", r?.get("error")?.takeIf { it.isNotEmpty() } ?: res.exceptionOrNull()?.message ?: "")
          .put("undoDepth", depth),
      )
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.consumePointerMods") { _, cb ->
    completeJson(cb, JSONObject().put("isMulti", false))
  }

  HostFunctionRegistry.register("studio.host.applySelectionDom") { null }

  HostFunctionRegistry.register("studio.host.syncTitle") { null }

  HostFunctionRegistry.registerAsync("studio.host.prepareLoad") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject())
      return@registerAsync
    }
    val args = parseCallArgs(call)
    when (args.optString("mode", "")) {
      "cancelDirectMedia" -> {
        cancelActiveDirectMediaBuild(store, resetEditing = true)
        completeJson(cb, JSONObject())
      }
      "close" -> {
        cancelActiveDirectMediaBuild(store, resetEditing = true)
        pendingDirectImageName = ""
        pendingDirectImageBytes = null
        localOverrideSession.set(false)
        frameAutoGen.incrementAndGet()
        frameUndoPose.set(null)
        lastWalkPose.set(null)
        synchronized(savedBookmarksLock) {
          sceneBookmarkNames = emptyList()
          savedBookmarks = emptyList()
        }
        synchronized(queuedReplayPatches) { queuedReplayPatches.clear() }
        synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.clear() }
        synchronized(localVersions) { localVersions.clear() }
        localPatchUndoDepth.set(0)
        lastViewerMood = ""
        lastViewerSolar = null
        lastViewerExposure = null
        lastViewerConfigJson = null
        loadedDemoId = ""
        loadedDemoSource = ""
        activeModelConfigUrl = ""
        activeExplicitSidecar = null
        activeSceneThreeLiveApplied = false
        pendingRawGlbThreeLive.set(null)
        hostOpenedScene = false
        userTouchedMood = false
        userTouchedView = false
        explicitLayersFromBridge = false
        lastCameraTarget = ""
        sceneDefaultTarget = ""
        lastWalkPitchDeg = Double.NaN
        clearPendingCompile()
        scriptCompileStartedAt.set(0L)
        completeJson(cb, JSONObject())
      }
      else -> {
        val preserveView = args.optBoolean("preserveView", false)
        val viewer = args.optJSONObject("viewer")
        hostOpenedScene = false
        localOverrideSession.set(false)
        if (!preserveView) {
          syncViewerCache(viewer)
          val exp = args.optJSONObject("explicitConfig")
          activeExplicitSidecar = if (exp != null && exp.length() > 0) JSONObject(exp.toString()) else null
          activeSceneThreeLiveApplied = args.optBoolean("sceneThreeLiveApplied", false)
          userTouchedMood = args.optBoolean("userTouchedMood", false)
          userTouchedView = false
          if (args.has("sceneDefaultTarget") && !args.isNull("sceneDefaultTarget")) {
            val t = args.optString("sceneDefaultTarget", "")
            sceneDefaultTarget = t
            lastCameraTarget = t
            lastWalkPitchDeg = Double.NaN
          }
        } else if (viewer != null) {
          syncViewerCache(viewer)
        }
        explicitLayersFromBridge = args.optBoolean("explicitLayersFromBridge", false)
        loadedDemoId = ""
        loadedDemoSource = ""
        activeModelConfigUrl = ""
        pendingRawGlbThreeLive.set(null)
        scriptCompileStartedAt.set(0L)
        val isSwitching = args.optBoolean("isSwitchingModel", false)
        if (isSwitching) {
          localPatchUndoDepth.set(0)
          synchronized(queuedReplayPatches) {
            queuedReplayPatches.clear()
            args.optJSONArray("queuedReplayPatches")?.let { arr ->
              for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { queuedReplayPatches.add(it) }
            }
          }
        }
        args.optJSONArray("activeBridgePendingPatches")?.let { arr ->
          synchronized(activeBridgePendingPatches) {
            activeBridgePendingPatches.clear()
            for (i in 0 until arr.length()) {
              activeBridgePendingPatches.add(arr.optString(i, ""))
            }
          }
        }
        val prevModelUrl = args.optString("prevModelUrl", "")
        val resolvedGlb = args.optString("resolvedGlb", "")
        val alreadyLoaded = resolvedGlb.isNotEmpty() && prevModelUrl == resolvedGlb
        completeJson(
          cb,
          JSONObject()
            .put("alreadyLoaded", alreadyLoaded)
            .put("localPatchUndoDepth", localPatchUndoDepth.get())
            .put("capturedOrbit", "")
            .put("capturedTarget", ""),
        )
      }
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.sceneLoaded") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject())
      return@registerAsync
    }
    val args = parseCallArgs(call)
    postState(store) { s ->
      if (args.optString("phase", "") == "read") {
        val rawPending = pendingRawGlbThreeLive.getAndSet(null)
        val rawTlJson = args.optString("threeLiveJson", "").trim()
        val threeLive =
          rawPending
            ?: if (rawTlJson.isNotEmpty() && rawTlJson != "{}") runCatching { JSONObject(rawTlJson) }.getOrNull()
            else null
        val bridgeActive = isBridgeProjectActive(s)
        val sceneBms = synchronized(savedBookmarksLock) { sceneBookmarkNames.toList() }
        val savedBms =
          if (bridgeActive) synchronized(savedBookmarksLock) { savedBookmarks.toList() }
          else loadLocalSavedBookmarks(s)
        val hostOpened = hostOpenedScene
        val out = JSONObject()
          .put("threeLive", threeLive ?: JSONObject.NULL)
          .put("hasViewportModel", true)
          .put("boundsReadout", "")
          .put("liveCameraTarget", "")
          .put("compileStartedAt", scriptCompileStartedAt.get())
          .put("pendingCompileKind", pendingCompile.get()?.kind ?: "")
          .put("sceneBookmarkNames", JSONArray(sceneBms))
          .put("savedBookmarks", JSONArray(savedBms))
          .put("hostOpenedScene", hostOpened)
          .put("hostExplicitLayersFromBridge", explicitLayersFromBridge)
          .put("hostUserTouchedMood", userTouchedMood)
          .put("hostUserTouchedView", userTouchedView)
          .put("hostSceneThreeLiveApplied", activeSceneThreeLiveApplied)
        if (hostOpened) {
          val exp = activeExplicitSidecar
          val v = lastViewerConfigJson?.let { runCatching { JSONObject(it) }.getOrNull() }
            ?: exp?.optJSONObject("viewer")
          out.put("hostLastViewerConfig", v ?: JSONObject.NULL)
          out.put("hostActiveExplicitConfig", exp ?: JSONObject.NULL)
          out.put("hostActiveExplicitTitle", !(exp?.optString("title", "").isNullOrBlank()))
          out.put("hostActiveExplicitSubtitle", !(exp?.optString("subtitle", "").isNullOrBlank()))
        }
        completeJson(cb, out)
      } else {
        hostOpenedScene = false
        val viewer = args.optJSONObject("viewer")
        syncViewerCache(viewer)
        activeSceneThreeLiveApplied = args.optBoolean("sceneThreeLiveApplied", false)
        scriptCompileStartedAt.set(0L)
        val resolvedTarget = args.optString("resolvedSceneTarget", "").trim()
        if (resolvedTarget.isNotEmpty() && frameParseTargetMeters(resolvedTarget) != null) {
          sceneDefaultTarget = resolvedTarget
          lastCameraTarget = resolvedTarget
        }
        lastWalkPitchDeg = Double.NaN
        synchronized(savedBookmarksLock) {
          args.optJSONArray("sceneBookmarkNames")?.let { arr ->
            sceneBookmarkNames = (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { n -> n.isNotEmpty() } }
          }
          args.optJSONArray("savedBookmarks")?.let { arr ->
            savedBookmarks = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
          }
        }
        val pendingUrlJson = completePendingCompileOnMain(s, args.optString("elapsedLabel", ""))
        val queued = JSONArray()
        synchronized(queuedReplayPatches) {
          for (p in queuedReplayPatches) queued.put(p)
          queuedReplayPatches.clear()
        }
        val pendingUrlObj: Any =
          if (!pendingUrlJson.isNullOrBlank()) runCatching { JSONObject(pendingUrlJson) }.getOrNull() ?: JSONObject.NULL
          else JSONObject.NULL
        completeJson(
          cb,
          JSONObject()
            .put("pendingUrlUpdate", pendingUrlObj)
            .put("queuedReplayPatches", queued),
        )
      }
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.snapshot") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("ok", false))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    when (args.optString("op", "")) {
      "capture" -> {
        val navId = args.optInt("navId", 0)
        postState(store) { s ->
          if (navId > 0) {
            val snap = captureSceneSnapshot(s)
            synchronized(hostEventsLock) { navSnapshots[navId] = snap }
          }
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "restore" -> {
        val navId = args.optInt("navId", 0)
        val snap = synchronized(hostEventsLock) { navSnapshots[navId] }
        if (snap == null) {
          completeJson(cb, JSONObject().put("restored", false))
          return@registerAsync
        }
        postState(store) { s ->
          restoreSceneSnapshot(s, snap)
          completeJson(cb, buildRestoreReply())
        }
      }
      "closePending" -> {
        val kindsArr = args.optJSONArray("kinds")
        val kinds = buildSet {
          if (kindsArr != null) {
            for (i in 0 until kindsArr.length()) add(kindsArr.optString(i, ""))
          }
        }
        val cur = pendingCompile.get()
        val restore =
          if (cur != null && cur.kind in kinds) clearPendingCompile(expectedToken = cur.token)?.prev else null
        if (restore == null) {
          completeJson(cb, JSONObject().put("restored", false))
        } else {
          postState(store) { s ->
            restoreSceneSnapshot(s, restore)
            completeJson(cb, buildRestoreReply())
          }
        }
      }
      "localRestorePlan" -> {
        completeJson(cb, buildLocalRestorePlan(args.optString("versionId", "")))
      }
      "applyLocalRestore" -> {
        val vid = args.optString("versionId", "")
        val reloadBase = args.optBoolean("reloadBase", false)
        completeJson(cb, applyLocalRestore(store, vid, reloadBase))
      }
      "release" -> {
        val ids = args.optJSONArray("ids")
        synchronized(hostEventsLock) {
          if (ids != null) {
            for (i in 0 until ids.length()) navSnapshots.remove(ids.optInt(i, 0))
          }
        }
        completeJson(cb, JSONObject().put("ok", true))
      }
      "beginPending" -> {
        val kind = args.optString("kind", "url")
        val name = args.optString("name", "")
        val pushHistory = args.optBoolean("pushHistory", false)
        val nextCode = args.optString("nextCode", "")
        val pendingUrlJson = args.optJSONObject("pendingUrlUpdate")?.toString()
        postState(store) { s ->
          val prev = captureSceneSnapshot(s)
          beginPendingCompile(s, kind, prev, name, pushHistory, nextCode, pendingUrlUpdateJson = pendingUrlJson)
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "clearPending" -> {
        clearPendingCompile()
        completeJson(cb, JSONObject().put("ok", true))
      }
      "handleError" -> {
        handleSceneCompileError(store, args.optString("message", "Scene error"))
        completeJson(cb, JSONObject().put("ok", true))
      }
      else -> completeJson(cb, JSONObject().put("ok", false))
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.openScene") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("ok", false))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    when (args.optString("op", "")) {
      "readInput" -> completeJson(cb, JSONObject().put("value", ""))
      "decodeLegacyB64" -> completeJson(cb, decodeLegacyB64Payload(args.optString("payload", ""), MAX_LINK_SCRIPT_BYTES))
      "arPreflight" -> completeJson(cb, JSONObject().put("ok", true))
      "exportModel" -> {
        val format = args.optString("format", "").trim().lowercase(Locale.ROOT)
        if (format == "js") {
          io.execute { exportCurrentScript(store, readStr(store, "entryFile", "")) }
        }
        completeJson(cb, JSONObject().put("ok", true))
      }
      "shareMeta" -> {
        postState(store) { s ->
          val src = readStr(s, "inlineCode", "")
          val bytes = src.toByteArray(StandardCharsets.UTF_8).size
          completeJson(
            cb,
            JSONObject()
              .put("undoDepth", localPatchUndoDepth.get())
              .put("loadedDemoId", loadedDemoId)
              .put("isUnmodifiedDemo", loadedDemoId.isNotEmpty() && src == loadedDemoSource)
              .put("activeDirectSource", "")
              .put("sourceTooLarge", bytes > MAX_LINK_SCRIPT_BYTES)
              .put("activeModelConfigUrl", activeModelConfigUrl),
          )
        }
      }
      "executeInline" -> {
        val code = args.optString("code", "")
        val target = args.optString("target", "scene.js")
        scriptCompileStartedAt.set(System.currentTimeMillis())
        postState(store) { s ->
          val same = readStr(s, "inlineCode", "") == code
          s.setState("modelUrl", "")
          s.setState("inlineCode", if (same) "" else code)
          s.setState("entryFile", target)
          s.setState("modelFile", "")
          s.setState("canShareLink", "true")
          if (same) {
            mainHandler.postDelayed({ postState(store) { it.setState("inlineCode", code) } }, 16L)
          }
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "loadDemoSource" -> {
        val id = args.optString("id", "").trim().lowercase(Locale.ROOT)
        val file = args.optString("file", "").trim()
        io.execute {
          val list = synchronized(demoCatalog) { demoCatalog.toList() }.ifEmpty { loadDemoManifest() }
          val preset = list.firstOrNull {
            it.id.lowercase(Locale.ROOT) == id ||
              it.aliases.any { a -> a.lowercase(Locale.ROOT) == id } ||
              (file.isNotEmpty() && it.file == file)
          }
          val code = preset?.let { readDemoSource(it) }
          if (code != null) completeJson(cb, JSONObject().put("code", code))
          else completeJson(cb, JSONObject().put("error", "Could not read bundled demo"))
        }
      }
      "readGlbHeader" -> {
        val url = args.optString("url", "")
        io.execute {
          val tl = if (url.isNotEmpty()) readGlbThreeLiveFromUrl(url) else null
          completeJson(cb, JSONObject().put("threeLive", tl ?: JSONObject.NULL))
        }
      }
      "openScript" -> {
        val demoId = args.optString("demoId", "")
        localOverrideSession.set(demoId.isEmpty())
        openLocalScriptFile(
          store = store,
          name = args.optString("name", "scene.js"),
          text = args.optString("text", ""),
          summary = args.optString("summary", "Initial script"),
          silentLoading = args.optBoolean("silentLoading", false),
          sidecar = args.optJSONObject("sidecar"),
          titleOverride = args.optString("title", ""),
          subtitleOverride = args.optString("subtitle", ""),
          demoId = demoId,
          viewerConfig = args.optJSONObject("viewerConfig"),
          fromController = true,
          onDone = { completeJson(cb, JSONObject().put("ok", true)) },
        )
      }
      "openModel" -> {
        localOverrideSession.set(true)
        val sidecar = args.optJSONObject("sidecar")
        val explicitSidecar = if (args.has("explicitSidecar")) args.optJSONObject("explicitSidecar") else sidecar
        openLocalModelFile(
          store = store,
          uriStr = args.optString("uri", ""),
          name = args.optString("name", "model.glb"),
          sizeLabel = args.optString("sizeLabel", ""),
          silentLoading = args.optBoolean("silentLoading", false),
          sidecar = sidecar,
          explicitSidecar = explicitSidecar,
          configUrl = args.optString("configUrl", ""),
          fromController = true,
          onDone = { completeJson(cb, JSONObject().put("ok", true)) },
        )
      }
      else -> completeJson(cb, JSONObject().put("ok", false))
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.files.save") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("ok", false))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    val safeName = sanitizeSaveFilename(args.optString("filename", "scene.js"))
    val mimeType = sanitizeSaveMimeType(args.optString("mimeType", "text/javascript"))
    val text = args.optString("text", "")
    io.execute { shareTextScript(store, text, safeName, mimeType) }
    completeJson(cb, JSONObject().put("ok", true))
  }
}
