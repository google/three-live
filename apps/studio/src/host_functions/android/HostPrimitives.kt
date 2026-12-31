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

import com.google.aetherux.render.AetherBlobRegistry
import com.google.aetherux.render.HostFunctionCall
import com.google.aetherux.render.HostFunctionCallback
import com.google.aetherux.render.HostFunctionRegistry
import com.google.aetherux.render.HostFunctionReply
import java.nio.charset.StandardCharsets
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

private val ALLOWED_NON_SECRET_PREFS =
  setOf(
    "bridgeUrl",
    "backendMode",
    "bridgeSetupRunner",
    "editSpeedMode",
    "directProvider",
    "directEndpoint",
    "directModel",
    "directImageModel",
    "photoProvider",
    "photoImageModel",
  )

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
    val photoProvider = normalizePhotoProvider(prefs.getString("photoProvider", "") ?: "")
    val photoImageModel = prefs.getString("photoImageModel", "") ?: ""

    io.execute {
      val demos = loadDemoManifest()
      val serializedFeatured = serializeDemos(demos.filter { it.featured })
      val bundledMeta = serializeDemosMeta(demos)
      postState(store) { s ->
        s.setState("directProvider", directProvider)
        s.setState("directEndpoint", directEndpoint)
        s.setState("directModel", directModel)
        s.setState("directImageModel", directImageModel)
        s.setState("directApiKey", "")
        s.setState("photoProvider", photoProvider)
        s.setState("photoImageModel", photoImageModel)
        s.setState("photoApiKey", "")
        s.setState("demoScenes", serializedFeatured)
        syncPhotoStageLayout(s, 0, 0)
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
                .put("editSpeedMode", savedSpeed)
                .put("directProvider", directProvider)
                .put("directEndpoint", directEndpoint)
                .put("directModel", directModel)
                .put("directImageModel", directImageModel)
                .put("photoProvider", photoProvider)
                .put("photoImageModel", photoImageModel),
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

  HostFunctionRegistry.registerAsync("studio.host.prepareLoad") { call, cb ->
    if (call.stateStore == null) {
      completeJson(cb, JSONObject())
      return@registerAsync
    }
    val args = parseCallArgs(call)
    when (args.optString("mode", "")) {
      "cancelDirectMedia" -> completeJson(cb, JSONObject())
      "close" -> {
        localOverrideSession.set(false)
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
        activeDirectSource = ""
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
          activeDirectSource = ""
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
        val out =
          JSONObject()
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
        if (resolvedTarget.isNotEmpty() && isValidTargetMeters(resolvedTarget)) {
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
      "localRestorePlan" -> completeJson(cb, buildLocalRestorePlan(args.optString("versionId", "")))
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
      "status" -> {
        completeJson(
          cb,
          JSONObject()
            .put("isRestoringVersion", isRestoringVersion.get())
            .put("hasPendingCompile", pendingCompile.get() != null),
        )
      }
      "syncBookmarks" -> {
        synchronized(savedBookmarksLock) {
          args.optJSONArray("sceneBookmarkNames")?.let { arr ->
            sceneBookmarkNames = (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { n -> n.isNotEmpty() } }
          }
          args.optJSONArray("savedBookmarks")?.let { arr ->
            savedBookmarks = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
          }
        }
        completeJson(cb, JSONObject().put("ok", true))
      }
      "captureTemp" -> {
        postState(store) { s ->
          val snapId = "t_${tempSnapSeq.incrementAndGet()}"
          val snap = captureSceneSnapshot(s)
          synchronized(hostEventsLock) {
            if (tempSnapshots.size >= 16) tempSnapshots.remove(tempSnapshots.keys.first())
            tempSnapshots[snapId] = snap
          }
          completeJson(cb, JSONObject().put("snapId", snapId))
        }
      }
      "restoreTemp" -> {
        val snapId = args.optString("snapId", "")
        val snap = synchronized(hostEventsLock) { tempSnapshots.remove(snapId) }
        if (snap == null) {
          completeJson(cb, JSONObject().put("restored", false))
          return@registerAsync
        }
        postState(store) { s ->
          restoreSceneSnapshot(s, snap)
          completeJson(cb, buildRestoreReply())
        }
      }
      "releaseTemp" -> {
        synchronized(hostEventsLock) { tempSnapshots.remove(args.optString("snapId", "")) }
        completeJson(cb, JSONObject().put("ok", true))
      }
      "pushLocalVersion" -> {
        val kind = args.optString("kind", "code")
        val summary = args.optString("summary", "")
        val blobId = args.optString("blobId", "").trim()
        val inlineCode = args.optString("code", "")
        val patchJson = if (args.has("patchJson") && !args.isNull("patchJson")) args.optString("patchJson", "") else ""
        val initialSource = args.optString("initialSource", "")
        io.execute {
          if (kind == "patch") {
            pushLocalVersion(store, "patch", null, summary, patchJson.ifEmpty { null })
          } else {
            val code = if (blobId.isNotEmpty()) readBlobUtf8(store, blobId) ?: "" else inlineCode
            val isEmpty = synchronized(localVersions) { localVersions.isEmpty() }
            if (isEmpty) {
              val seed = initialSource.ifEmpty { activeDirectSource.ifEmpty { readStr(store, "inlineCode", "") } }
              if (seed.isNotEmpty()) resetLocalVersions(store, "code", seed, "Initial script")
            }
            pushLocalVersion(store, "code", code, summary)
          }
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "setActiveDirectSource" -> {
        val blobId = args.optString("blobId", "").trim()
        val codeArg = args.optString("code", "")
        io.execute {
          activeDirectSource = if (blobId.isNotEmpty()) readBlobUtf8(store, blobId) ?: "" else codeArg
          completeJson(cb, JSONObject().put("ok", true))
        }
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
      "decodeLegacyB64" -> completeJson(cb, decodeLegacyB64Payload(args.optString("payload", ""), MAX_LINK_SCRIPT_BYTES))
      "resolveSource" -> {
        postState(store) { s ->
          val src = activeDirectSource.ifEmpty { readStr(s, "inlineCode", "") }
          if (src.isEmpty()) {
            completeJson(cb, JSONObject().put("code", "").put("blobId", "").put("owned", false))
            return@postState
          }
          if (src.length <= MAX_HOST_WIRE_BYTES) {
            val inlineReply = JSONObject().put("code", src).put("blobId", "").put("owned", false)
            if (fitsHostJsonReply(inlineReply)) {
              completeJson(cb, inlineReply)
              return@postState
            }
          }
          val bytes = src.toByteArray(StandardCharsets.UTF_8)
          io.execute {
            runCatching {
              val handle = AetherBlobRegistry.register(store, bytes, "text/javascript", "scene.js", appContext, TRUSTED_OWNER)
              completeJson(cb, JSONObject().put("code", "").put("blobId", handle.blobId).put("owned", true))
            }.onFailure { e ->
              completeJson(cb, JSONObject().put("error", e.message ?: "Failed to register source blob"))
            }
          }
        }
      }
      "readAsset" -> {
        val relPath = args.optString("path", "")
        val asBlob = args.optBoolean("asBlob", false)
        val mime = args.optString("mimeType", "")
        io.execute { completeJson(cb, readBundledAssetAndroid(store, relPath, asBlob, mime)) }
      }
      "prepareDirectMedia" -> {
        prepareDirectMediaAndroid(store, args.optString("label", "scene"), args.optString("scriptName", "")) {
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "finalizeDirectMedia" -> {
        val blobId = args.optString("blobId", "").trim()
        val codeArg = args.optString("code", "")
        val label = args.optString("label", "scene")
        val summary = args.optString("summary", "")
        io.execute {
          val code = if (blobId.isNotEmpty()) readBlobUtf8(store, blobId) ?: "" else codeArg
          activeDirectSource = code
          resetLocalVersions(store, "code", code, summary.ifEmpty { "From $label" })
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "executeScript" -> {
        val blobId = args.optString("blobId", "").trim()
        val codeArg = args.optString("code", "")
        val name = args.optString("name", "scene.js")
        io.execute {
          val code = if (blobId.isNotEmpty()) readBlobUtf8(store, blobId) ?: "" else codeArg
          if (code.isEmpty()) {
            completeJson(cb, JSONObject().put("ok", false).put("error", "Empty script"))
            return@execute
          }
          scriptCompileStartedAt.set(System.currentTimeMillis())
          postState(store) { s ->
            val same = readStr(s, "inlineCode", "") == code
            s.setState("modelUrl", "")
            s.setState("inlineCode", if (same) "" else code)
            s.setState("entryFile", name)
            s.setState("modelFile", "")
            s.setState("hasModel", "true")
            s.setState("canShareLink", "true")
            if (same) {
              mainHandler.postDelayed({ postState(store) { it.setState("inlineCode", code) } }, 16L)
            }
            completeJson(cb, JSONObject().put("ok", true))
          }
        }
      }
      "openBlob" -> {
        val blobId = args.optString("blobId", "").trim()
        val kind = args.optString("kind", "model")
        val name = args.optString("name", if (kind == "script") "scene.js" else "model.glb")
        val sizeLabel = args.optString("sizeLabel", "")
        val summary = args.optString("summary", "Initial script")
        io.execute { openBlobAndroid(store, blobId, kind, name, sizeLabel, summary) { completeJson(cb, it) } }
      }
      "openGltfBundle" -> {
        val gltfBlobId = args.optString("gltfBlobId", "").trim()
        val gltfName = args.optString("gltfName", "scene.gltf")
        val entries = args.optJSONArray("entries")
        io.execute {
          runCatching { openGltfBundleAndroid(store, gltfBlobId, gltfName, entries) { completeJson(cb, it) } }
            .onFailure { e -> completeJson(cb, JSONObject().put("error", e.message ?: "Failed to open glTF bundle")) }
        }
      }
      "shareMeta" -> {
        postState(store) { s ->
          val src = activeDirectSource.ifEmpty { readStr(s, "inlineCode", "") }
          val bytes = src.toByteArray(StandardCharsets.UTF_8).size
          val reply =
            JSONObject()
              .put("undoDepth", localPatchUndoDepth.get())
              .put("loadedDemoId", loadedDemoId)
              .put("isUnmodifiedDemo", loadedDemoId.isNotEmpty() && src == loadedDemoSource)
              .put("activeDirectSource", if (bytes <= MAX_HOST_WIRE_BYTES) src else "")
              .put("sourceTooLarge", bytes > MAX_LINK_SCRIPT_BYTES)
              .put("activeModelConfigUrl", activeModelConfigUrl)
          if (bytes <= MAX_HOST_WIRE_BYTES && !fitsHostJsonReply(reply)) reply.put("activeDirectSource", "")
          completeJson(cb, reply)
        }
      }
      "executeInline" -> {
        val code = args.optString("code", "")
        val target = args.optString("target", "scene.js")
        activeDirectSource = code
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
}
