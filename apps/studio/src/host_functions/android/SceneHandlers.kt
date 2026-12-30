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

import android.content.Intent
import android.net.Uri
import com.google.aetherux.render.HostFunctionRegistry
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.registerSceneHandlers() {
    HostFunctionRegistry.register("studio.onSceneLoaded") { call ->
      val store = call.stateStore ?: return@register null
      val layers = parseStringArray(call.args["layerNamesJson"]).filterNot { it.startsWith("Batch_") }
      val bookmarks = parseStringArray(call.args["bookmarkNamesJson"])
      val rawSceneTarget = (call.args["cameraTarget"] ?: "").trim()
      val solarJson = call.args["solarMetaJson"]
      val solar =
        if (!solarJson.isNullOrBlank() && solarJson != "{}") runCatching { JSONObject(solarJson) }.getOrNull()
        else null
      val rawThreeLiveJson = call.args["threeLiveJson"]?.trim().orEmpty()
      val threeLiveFallback =
        if (rawThreeLiveJson.isNotEmpty() && rawThreeLiveJson != "{}") {
          runCatching { sanitizeSceneThreeLiveToSidecar(JSONObject(rawThreeLiveJson)) }.getOrNull()
        } else null
      postState(store) { s ->
        if (!activeSceneThreeLiveApplied) {
          activeSceneThreeLiveApplied = true
          if (threeLiveFallback != null) {
            val merged = mergeSidecarOverGlbDefaults(threeLiveFallback, activeExplicitSidecar)
            if (merged != null) applySidecarState(s, merged)
          }
        }
        if (frameParseTargetMeters(rawSceneTarget) != null) {
          sceneDefaultTarget = rawSceneTarget
          lastCameraTarget = rawSceneTarget
        }
        lastWalkPitchDeg = Double.NaN
        val useBridgeLayers = explicitLayersFromBridge
        val effectiveLayers =
          if (useBridgeLayers) parseStringArray(readStr(s, "layerNames", "[]")) else layers
        val hidden = parseStringArray(readStr(s, "hiddenLayerList", "[]"))
        val soloCur = readStr(s, "soloLayer", "")
        val filter = readStr(s, "layerFilter", "")
        call.args["meshCount"]?.toIntOrNull()?.takeIf { it > 0 }?.let { s.setState("meshCount", it.toString()) }
        call.args["triCount"]?.toIntOrNull()?.takeIf { it > 0 }?.let { s.setState("triCount", it.toString()) }
        s.setState("hasWalkable", (call.args["hasWalkable"] == "true").toString())
        val loadedBms =
          if (bookmarks.isNotEmpty()) bookmarks
          else if (isBridgeProjectActive(s)) synchronized(savedBookmarksLock) { sceneBookmarkNames }
          else emptyList()
        val activeSaved =
          if (isBridgeProjectActive(s)) synchronized(savedBookmarksLock) { savedBookmarks }
          else loadLocalSavedBookmarks(s)
        s.setState("viewerBookmarkName", "")
        syncBookmarkState(s, loadedBms, activeSaved)
        applyLayerState(s, effectiveLayers, hidden, soloCur, filter)
        val hadSolar = readBool(s, "hasSolar", false)
        val fallbackSolar = lastViewerSolar
        if (call.args["hasSolar"] == "true" && solar != null) {
          applySolarMeta(s, solar, preserveUserTime = hadSolar)
        } else if (
          fallbackSolar != null &&
            (fallbackSolar.opt("latitude") as? Number)?.toDouble()?.isFinite() == true
        ) {
          applySolarMeta(s, fallbackSolar, preserveUserTime = hadSolar)
        } else if (!hadSolar) {
          s.setState("hasSolar", "false")
          s.setState("timeOfDayExpr", "")
          val curMood = readStr(s, "viewMood", "").trim()
          if (isNumericMood(curMood)) s.setState("viewMood", lastViewerMood)
        }
        s.setState("isLoadingModel", "false")
        val started = scriptCompileStartedAt.getAndSet(0L)
        val elapsedLabel =
          if (started > 0L && (readStr(s, "inlineCode", "").isNotEmpty() || pendingCompile.get()?.kind != "url")) {
            val ms = (System.currentTimeMillis() - started).coerceAtLeast(1L)
            if (ms >= 1000L) String.format(Locale.US, "%.1f s", ms / 1000.0) else "$ms ms"
          } else ""
        if (elapsedLabel.isNotEmpty()) s.setState("compileMsLabel", elapsedLabel)
        completePendingCompileOnMain(s, elapsedLabel)
      }
      val toReplay = synchronized(queuedReplayPatches) {
        if (queuedReplayPatches.isEmpty()) emptyList()
        else queuedReplayPatches.toList().also { queuedReplayPatches.clear() }
      }
      if (toReplay.isNotEmpty() && replayingPatches.compareAndSet(false, true)) {
        io.execute {
          var replayErr: String? = null
          try {
            for (patch in toReplay) {
              val payload = JSONObject(patch.toString()).put("autoAccept", true)
              val res = runCatching { dispatchSceneEdit(store, payload) }
              val receipt = res.getOrNull()
              if (receipt == null || receipt["applied"] != "true") {
                replayErr =
                  receipt?.get("error")?.takeIf { it.isNotEmpty() }
                    ?: res.exceptionOrNull()?.message
                    ?: "Failed to apply saved patch"
                break
              }
            }
          } finally {
            replayingPatches.set(false)
          }
          if (!replayErr.isNullOrEmpty()) {
            reportPatchFailure(store, "Patch replay failed", replayErr)
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.onMeshClick") { call ->
      val store = call.stateStore ?: return@register null
      if (readStr(store, "spatialMeasure", "none") == "tape") {
        return@register null
      }
      val canSelect =
        (readBool(store, "drawerOpen", false) && readStr(store, "activeTab", "edit") == "edit") ||
          readBool(store, "frameOpen", false) ||
          readBool(store, "photoMode", false)
      if (!canSelect) {
        applySelection(store, JSONArray())
        return@register null
      }
      val mesh = call.args["mesh"]?.trim() ?: ""
      if (mesh.isEmpty()) {
        applySelection(store, JSONArray())
        return@register null
      }
      val hitX = call.args["hitX"]?.toDoubleOrNull() ?: 0.0
      val hitY = call.args["hitY"]?.toDoubleOrNull() ?: 0.0
      val hitZ = call.args["hitZ"]?.toDoubleOrNull() ?: 0.0
      val hitNX = call.args["hitNX"]?.toDoubleOrNull() ?: 0.0
      val hitNY = call.args["hitNY"]?.toDoubleOrNull() ?: 0.0
      val hitNZ = call.args["hitNZ"]?.toDoubleOrNull() ?: 0.0
      val nodeIndex = call.args["nodeIndex"]?.toIntOrNull() ?: -1
      val prev = readJsonArray(store, "selections")
      val next = JSONArray()
      if (!(prev.length() == 1 && prev.optJSONObject(0)?.optString("mesh") == mesh)) {
        next.put(
          JSONObject()
            .put("mesh", mesh)
            .put("nodeIndex", nodeIndex)
            .put("hitX", hitX)
            .put("hitY", hitY)
            .put("hitZ", hitZ)
            .put("hitNX", hitNX)
            .put("hitNY", hitNY)
            .put("hitNZ", hitNZ)
            .put("coordsLabel", String.format(Locale.US, "%.2f, %.2f, %.2f", hitX, hitY, hitZ))
        )
      }
      applySelection(store, next)
      null
    }

    HostFunctionRegistry.register("studio.clearSelection") { call ->
      call.stateStore?.let { applySelection(it, JSONArray()) }
      null
    }

    HostFunctionRegistry.register("studio.removeSelection") { call ->
      val store = call.stateStore ?: return@register null
      val mesh = call.args["mesh"] ?: return@register null
      val prev = readJsonArray(store, "selections")
      val next = JSONArray()
      for (i in 0 until prev.length()) {
        val obj = prev.optJSONObject(i) ?: continue
        if (obj.optString("mesh") != mesh) next.put(obj)
      }
      applySelection(store, next)
      null
    }

    HostFunctionRegistry.register("studio.setTimeOfDay") { call ->
      val store = call.stateStore ?: return@register null
      val raw = call.args["hour"]?.toDoubleOrNull() ?: return@register null
      val h = max(0.0, min(24.0, raw))
      val mood = normalizeSolarMood(call.args["mood"])
      postState(store) {
        val prevMood = readStr(it, "viewMood", "").trim()
        it.setState("timeOfDay", h.toString())
        it.setState("timeOfDayLabel", formatHour(h))
        if (mood.isNotEmpty()) {
          it.setState("timeOfDayExpr", mood)
          it.setState("viewMood", mood)
        } else {
          val hourStr = h.toString()
          it.setState("timeOfDayExpr", hourStr)
          if (prevMood.isNotEmpty()) it.setState("viewMood", hourStr)
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.loadDemo") { call ->
      val store = call.stateStore ?: return@register null
      val id = call.args["id"]?.trim()?.takeIf { it.isNotEmpty() } ?: return@register null
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      io.execute { loadDemoById(store, id) }
      null
    }

    HostFunctionRegistry.register("studio.setViewOption") { call ->
      val store = call.stateStore ?: return@register null
      val key = call.args["key"] ?: return@register null
      val raw = call.args["value"] ?: ""
      when (key) {
        "autoRotate" -> {
          val next = raw.equals("true", ignoreCase = true) || raw == "1"
          postState(store) {
            if (next && readStr(it, "navigation", "orbit") == "walkthrough") {
              it.setState("navigation", "orbit")
            }
            it.setState("autoRotate", next.toString())
          }
        }
        "exposure" -> {
          val v = raw.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@register null
          val clamped = max(0.4, min(2.5, v))
          postState(store) {
            it.setState("viewExposureAuto", "false")
            it.setState("viewExposure", clamped.toString())
            it.setState("viewExposureAttr", clamped.toString())
            it.setState("viewExposureLabel", String.format(Locale.US, "%.2f", clamped))
          }
        }
        "exposureAuto" -> {
          val next = raw.equals("true", ignoreCase = true) || raw == "1"
          postState(store) {
            val cur = readStr(it, "viewExposure", "1.0").toDoubleOrNull()?.takeIf { d -> d.isFinite() }?.coerceAtLeast(0.0) ?: 1.0
            it.setState("viewExposureAuto", next.toString())
            it.setState("viewExposureAttr", if (next) "auto" else cur.toString())
            it.setState("viewExposureLabel", if (next) "Auto" else String.format(Locale.US, "%.2f", cur))
          }
        }
        "toneMapping" -> {
          val s = raw.trim().lowercase(Locale.US)
          if (s != "neutral" && s != "aces" && s != "agx" && s != "reinhard") return@register null
          postState(store) { it.setState("viewToneMapping", s) }
        }
        "bloom" -> {
          val v = raw.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@register null
          val clamped = max(0.0, min(1.0, v))
          postState(store) {
            it.setState("viewBloom", clamped.toString())
            it.setState("viewBloomLabel", String.format(Locale.US, "%.2f", clamped))
          }
        }
        "explode" -> {
          val v = raw.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@register null
          val clamped = max(0.0, min(1.0, v))
          postState(store) {
            it.setState("explode", clamped.toString())
            it.setState("explodeLabel", "${(clamped * 100.0).roundToInt()}%")
          }
        }
        "sectionAxis" -> {
          val axis = raw.trim().lowercase(Locale.US)
          if (axis != "none" && axis != "x" && axis != "y" && axis != "z") return@register null
          postState(store) {
            it.setState("sectionAxis", axis)
            it.setState("sectionOffset", "0.5")
            it.setState("sectionOffsetLabel", "50%")
            if (axis == "none") {
              it.setState("sectionFlipped", "false")
              it.setState("sectionPlane", "none")
            } else {
              val flipped = readBool(it, "sectionFlipped", false)
              val signed = if (flipped) "-$axis" else axis
              it.setState("sectionPlane", signed)
            }
          }
        }
        "sectionOffset" -> {
          val v = raw.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@register null
          val clamped = max(0.0, min(1.0, v))
          val axis = readStr(store, "sectionAxis", "none")
          if (axis != "x" && axis != "y" && axis != "z") return@register null
          val flipped = readBool(store, "sectionFlipped", false)
          val signed = if (flipped) "-$axis" else axis
          val meters = (clamped - 0.5) * 10.0
          val spec =
            if (kotlin.math.abs(clamped - 0.5) < 0.005) signed
            else String.format(Locale.US, "%s:%.2f", signed, meters)
          postState(store) {
            it.setState("sectionOffset", clamped.toString())
            it.setState("sectionOffsetLabel", "${(clamped * 100.0).roundToInt()}%")
            it.setState("sectionPlane", spec)
          }
        }
        "sectionFlip" -> {
          val nextFlipped = raw.equals("true", ignoreCase = true) || raw == "1"
          postState(store) {
            it.setState("sectionFlipped", nextFlipped.toString())
            val axis = readStr(it, "sectionAxis", "none")
            if (axis == "x" || axis == "y" || axis == "z") {
              val offset = readDouble(it, "sectionOffset", 0.5)
              val signed = if (nextFlipped) "-$axis" else axis
              val meters = (offset - 0.5) * 10.0
              val spec =
                if (kotlin.math.abs(offset - 0.5) < 0.005) signed
                else String.format(Locale.US, "%s:%.2f", signed, meters)
              it.setState("sectionPlane", spec)
            }
          }
        }
        "sectionCap" -> {
          val norm =
            when (raw.trim().lowercase(Locale.US)) {
              "solid", "true", "1" -> "solid"
              "none", "false", "0" -> "none"
              else -> return@register null
            }
          postState(store) { it.setState("sectionCap", norm) }
        }
        "spatialMeasure" -> {
          val mode = raw.trim().lowercase(Locale.US)
          if (mode != "none" && mode != "bounds" && mode != "tape") return@register null
          val readout = if (mode == "bounds") "Bounds overlay active" else ""
          postState(store) {
            it.setState("spatialMeasure", mode)
            it.setState("measureReadout", readout)
          }
          if (mode == "tape") {
            showToast(store, "Tape measure: tap two points on the model")
          } else if (mode == "bounds") {
            showToast(store, "Bounds dimensions enabled")
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.resetView") { call ->
      val store = call.stateStore ?: return@register null
      applySelection(store, JSONArray())
      postState(store) { s ->
        val savedViewerExposure = lastViewerExposure
        resetViewState(s)
        if (savedViewerExposure != null) {
          applyViewerExposure(s, savedViewerExposure)
        }
        val defOrbit = readStr(s, "defaultCameraOrbit", "")
        val defTarget = readStr(s, "defaultCameraTarget", "")
        val defFov = readStr(s, "defaultFieldOfView", "")
        val defMinFov = readStr(s, "defaultMinFieldOfView", "")
        val defMaxFov = readStr(s, "defaultMaxFieldOfView", "")
        s.setState("navigation", "orbit")
        s.setState("pinnedCameraOrbit", defOrbit)
        s.setState("pinnedCameraTarget", defTarget)
        lastCameraTarget = defTarget.ifEmpty { sceneDefaultTarget }
        lastWalkPitchDeg = Double.NaN
        s.setState("minFieldOfView", defMinFov)
        s.setState("maxFieldOfView", defMaxFov)
        s.setState("fieldOfView", defFov)
        s.setState("viewerBookmarkName", "")
        s.setState("cameraLensShift", "0")
        s.setState("hiddenMeshList", "[]")
        s.setState("hiddenMeshesStr", "")
        s.setState("frameLensMm", "0")
        s.setState("frameIsLevel", "false")
        s.setState("cameraResetKey", (readInt(s, "cameraResetKey", 0) + 1).toString())
      }
      null
    }

    HostFunctionRegistry.register("studio.closeProject") { call ->
      val store = call.stateStore ?: return@register null
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      pendingDirectImageName = ""
      pendingDirectImageBytes = null
      localOverrideSession.set(false)
      frameAutoGen.incrementAndGet()
      frameUndoPose.set(null)
      lastWalkPose.set(null)
      postState(store) { s ->
        s.setState("frameOpen", "false")
        s.setState("frameAutoBusy", "false")
        s.setState("frameAutoStatus", "")
        s.setState("frameAutoError", "")
        s.setState("frameHasUndo", "false")
        s.setState("cameraLensShift", "0")
        s.setState("hiddenMeshList", "[]")
        s.setState("hiddenMeshesStr", "")
        s.setState("savedBookmarkCount", "0")
      }
      synchronized(savedBookmarksLock) {
        sceneBookmarkNames = emptyList()
        savedBookmarks = emptyList()
      }
      synchronized(queuedReplayPatches) { queuedReplayPatches.clear() }
      synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.clear() }
      synchronized(localVersions) {
        localVersions.clear()
      }
      localPatchUndoDepth.set(0)
      lastViewerMood = ""
      loadedDemoId = ""
      loadedDemoSource = ""
      activeModelConfigUrl = ""
      activeExplicitSidecar = null
      activeSceneThreeLiveApplied = false
      clearPendingCompile()
      scriptCompileStartedAt.set(0L)
      applySelection(store, JSONArray())
      postState(store) { s ->
        resetViewState(s)
        clearCameraState(s)
        s.setState("hasModel", "false")
        s.setState("isLoadingModel", "false")
        s.setState("modelUrl", "")
        s.setState("inlineCode", "")
        s.setState("compileMsLabel", "")
        s.setState("scriptModalOpen", "false")
        s.setState("scriptModalError", "")
        s.setState("scriptModalDiskChanged", "false")
        s.setState("activeDemoId", "")
        s.setState("title", "Three-Live Studio")
        s.setState("subtitle", "")
        s.setState("entryFile", "")
        s.setState("modelFile", "")
        s.setState("modelBytesLabel", "0 B")
        s.setState("meshCount", "0")
        s.setState("triCount", "0")
        s.setState("drawerOpen", "false")
        s.setState("historyOpen", "false")
        s.setState("layersOpen", "false")
        s.setState("sunOpen", "false")
        s.setState("frameOpen", "false")
        s.setState("frameSaveOpen", "false")
        s.setState("photoMode", "false")
        s.setState("photoOpen", "false")
        s.setState("navigation", "orbit")
        s.setState("activeBookmark", "")
        s.setState("viewerBookmarkName", "")
        s.setState("cameraLensShift", "0")
        s.setState("hiddenMeshList", "[]")
        s.setState("hiddenMeshesStr", "")
        s.setState("hasSolar", "false")
        s.setState("timeOfDayExpr", "")
        s.setState("viewMood", "")
        s.setState("hasWalkable", "false")
        s.setState("hasBookmarks", "false")
        s.setState("bookmarkNames", "[]")
        s.setState("hasChecks", "false")
        s.setState("checksSummary", "")
        s.setState("checksItems", "[]")
        s.setState("files", "[]")
        s.setState("refFiles", "[]")
        s.setState("sourceFiles", "[]")
        s.setState("exportsList", "[]")
        s.setState("extraExportsList", "[]")
        s.setState("primaryGlbExportUrl", "")
        s.setState("primaryGlbSizeLabel", "")
        s.setState("canShareLink", "false")
        s.setState("versions", "[]")
        s.setState("historyItems", "[]")
        s.setState("activeVersionId", "")
        s.setState("activeVersionLabel", "")
        s.setState("canUndo", "false")
        explicitLayersFromBridge = false
        applyLayerState(s, emptyList(), emptyList(), "", "")
        updateBackendStatus(s)
      }
      null
    }

    HostFunctionRegistry.register("studio.reopenBridgeProject") { call ->
      val store = call.stateStore ?: return@register null
      val url = readStr(store, "bridgeUrl", DEFAULT_BRIDGE_URL)
      io.execute { connectBridge(store, url, silent = false) }
      null
    }

    HostFunctionRegistry.register("studio.exportModel") { call ->
      val store = call.stateStore ?: return@register null
      val format = (call.args["format"] ?: "glb").trim().lowercase(Locale.US)
      if (!readBool(store, "hasModel", false)) {
        showToast(store, "Open a model before exporting")
        return@register null
      }
      if (format == "js") {
        io.execute { exportCurrentScript(store, readStr(store, "entryFile", "")) }
        return@register null
      }
      if (isBridgeProjectActive(store)) {
        val exports = readJsonArray(store, "exportsList")
        var matchUrl = ""
        for (i in 0 until exports.length()) {
          val ex = exports.optJSONObject(i) ?: continue
          val fn = ex.optString("filename", "").lowercase(Locale.US)
          if (fn.endsWith(".$format")) {
            matchUrl = ex.optString("url", "")
            break
          }
        }
        if (matchUrl.isEmpty() && format == "glb") {
          matchUrl = readStr(store, "modelUrl", "")
        }
        if (matchUrl.startsWith("http://") || matchUrl.startsWith("https://")) {
          runCatching {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(matchUrl)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            appContext.startActivity(intent)
          }
          return@register null
        }
      }
      showToast(store, "Connect a bridge to export .${format} on Android")
      null
    }

    HostFunctionRegistry.register("studio.shareLink") { call ->
      val store = call.stateStore ?: return@register null
      val activeDemo = readStr(store, "activeDemoId", "")
      val code = readStr(store, "inlineCode", "")
      if (loadedDemoId.isNotEmpty() && activeDemo == loadedDemoId && code == loadedDemoSource && localPatchUndoDepth.get() == 0) {
        val url = "${PUBLIC_STUDIO_URL}#p=${URLEncoder.encode(loadedDemoId, "UTF-8")}"
        copyToClipboard(store, url, "Copied demo link")
        return@register null
      }
      fun encodeAndCopy(source: String) {
        if (source.isBlank()) {
          showToast(store, "Share link works for single-file .js scenes and demos (export .glb to share binary models)")
          return
        }
        val rawBytes = source.toByteArray(StandardCharsets.UTF_8)
        if (rawBytes.size > MAX_LINK_SCRIPT_BYTES) {
          showToast(store, "Scene exceeds 128 KB link limit")
          return
        }
        val encoded = runCatching { "z:" + deflateRawBase64Url(rawBytes) }.getOrNull()
        if (encoded == null || encoded.length > MAX_LINK_PAYLOAD_CHARS) {
          showToast(store, "Scene is too large for a URL link")
          return
        }
        val msg =
          if (localPatchUndoDepth.get() > 0) "Copied share link (fast patches are not included)"
          else "Copied share link"
        copyToClipboard(store, "${PUBLIC_STUDIO_URL}#s=$encoded", msg)
      }
      if (code.isNotBlank()) {
        encodeAndCopy(code)
        return@register null
      }
      val entryFile = readStr(store, "entryFile", "").trim()
      val connected = isBridgeProjectActive(store)
      val sourceArr = runCatching { JSONArray(readStr(store, "sourceFiles", "[]")) }.getOrDefault(JSONArray())
      if (connected && canShareBridgeEntry(entryFile, sourceArr)) {
        val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
        val relPath = entryFile.replace("\\", "/").split("/").joinToString("/") {
          URLEncoder.encode(it, "UTF-8").replace("+", "%20")
        }
        io.execute {
          val (status, body) = runCatching { httpRequest("GET", apiUrl(base, "/files/$relPath")) }
            .getOrDefault(0 to "")
          if (status in 200..299 && body.isNotBlank()) {
            encodeAndCopy(body)
          } else {
            showToast(store, "Could not load $entryFile from bridge")
          }
        }
        return@register null
      }
      val remoteShare = buildShareableModelUrl(readStr(store, "modelUrl", ""))
      if (remoteShare != null) {
        copyToClipboard(store, remoteShare, "Copied share link")
        return@register null
      }
      showToast(store, "Share link works for single-file .js scenes, demos, and https:// model URLs (export .glb to share local files)")
      null
    }

    HostFunctionRegistry.register("studio.activateAR") { call ->
      val store = call.stateStore ?: return@register null
      showToast(store, "Use the AR button in the viewport to launch Scene Viewer")
      null
    }
}
