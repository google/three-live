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
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.registerSceneHandlers() {
    HostFunctionRegistry.register("studio.setTimeOfDay") { call ->
      val store = call.stateStore ?: return@register null
      val raw = call.args["hour"]?.toDoubleOrNull() ?: return@register null
      val h = max(0.0, min(24.0, raw))
      val mood = normalizeSolarMood(call.args["mood"])
      userTouchedMood = true
      emitHostEvent(JSONObject().put("type", "syncUserTouched").put("userTouchedMood", true))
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

    HostFunctionRegistry.register("studio.setViewOption") { call ->
      val store = call.stateStore ?: return@register null
      val key = call.args["key"] ?: return@register null
      val raw = call.args["value"] ?: ""
      if (key in setOf("exposure", "exposureAuto", "toneMapping", "bloom")) {
        userTouchedView = true
        emitHostEvent(JSONObject().put("type", "syncUserTouched").put("userTouchedView", true))
      }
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
