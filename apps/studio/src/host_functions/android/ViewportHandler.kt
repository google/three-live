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
import com.google.aetherux.render.StateStore
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

private val METERS_RE = Regex("^(-?(?:\\d+(?:\\.\\d*)?|\\.\\d+))(m|cm|mm)?$", RegexOption.IGNORE_CASE)

internal fun isValidTargetMeters(raw: String): Boolean {
  val parts = raw.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
  if (parts.size < 3) return false
  for (i in 0 until 3) {
    val m = METERS_RE.matchEntire(parts[i]) ?: return false
    val v = m.groupValues[1].toDoubleOrNull() ?: return false
    if (!v.isFinite()) return false
  }
  return true
}

internal fun AppHostFunctions.emitCameraAction(store: StateStore, payload: JSONObject) {
  payload.put("rev", cameraActionRev.incrementAndGet())
  store.setState("cameraAction", payload.toString())
}

internal fun AppHostFunctions.loadLocalSavedBookmarks(store: StateStore): List<JSONObject> {
  val id =
    loadedDemoId
      .ifEmpty { readStr(store, "modelFile", "") }
      .ifEmpty { readStr(store, "title", "") }
      .ifEmpty { "default" }
      .trim()
  val raw = prefs.getString("bookmarks.${id.take(80)}", "") ?: ""
  if (raw.isBlank()) return emptyList()
  return runCatching {
      val arr = JSONArray(raw)
      (0 until arr.length()).mapNotNull { i ->
        arr.optJSONObject(i)?.takeIf { it.optString("name").isNotBlank() }
      }
    }
    .getOrDefault(emptyList())
}

internal fun AppHostFunctions.registerViewportHandlers() {
  HostFunctionRegistry.registerAsync("studio.host.viewport") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("ok", false))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    when (args.optString("op", "")) {
      "syncTitle", "applySelectionDom", "arPreflight", "setLens", "setLensShift" ->
        completeJson(cb, JSONObject().put("ok", true))
      "readInput" -> completeJson(cb, JSONObject().put("value", ""))
      "consumePointerMods" -> completeJson(cb, JSONObject().put("isMulti", false))
      "copyImage" -> completeJson(cb, JSONObject().put("copied", false))
      "silentCapture" -> completeJson(cb, JSONObject().put("consumed", false))
      "photoViewport" -> {
        val dm = appContext.resources.displayMetrics
        val density = if (dm.density > 0f) dm.density.toDouble() else 1.0
        val vw = if (dm.widthPixels > 0) dm.widthPixels.toDouble() / density else 390.0
        val vh = if (dm.heightPixels > 0) dm.heightPixels.toDouble() / density else 844.0
        completeJson(cb, JSONObject().put("width", vw).put("height", vh).put("canNativeShare", true))
      }
      "syncPhotoStage" -> {
        val pw = if (args.has("photoWidth") && !args.isNull("photoWidth")) args.optInt("photoWidth", 0) else null
        val ph = if (args.has("photoHeight") && !args.isNull("photoHeight")) args.optInt("photoHeight", 0) else null
        postState(store) { s ->
          syncPhotoStageLayout(s, pw ?: readInt(s, "photoWidth", 0), ph ?: readInt(s, "photoHeight", 0))
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "syncCamera" -> {
        val hasTarget = args.optBoolean("hasTarget", false) && !args.isNull("target")
        val target = if (hasTarget) args.optString("target", "") else ""
        val hasPitch = args.optBoolean("hasPitch", false)
        val pitch =
          if (hasPitch && args.has("pitchDeg") && !args.isNull("pitchDeg")) args.optDouble("pitchDeg", Double.NaN)
          else Double.NaN
        postState(store) {
          if (hasTarget) lastCameraTarget = target
          if (hasPitch) lastWalkPitchDeg = if (pitch.isFinite()) pitch else Double.NaN
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "setNavigation" -> {
        val preservePitch = args.optBoolean("preservePitch", false)
        postState(store) {
          if (!preservePitch) lastWalkPitchDeg = Double.NaN
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "bookmarkCamera" -> {
        val embedded = args.optBoolean("embedded", false)
        val target = args.optString("target", "")
        val pitch =
          if (args.has("pitchDeg") && !args.isNull("pitchDeg")) args.optDouble("pitchDeg", Double.NaN)
          else Double.NaN
        val act = args.optJSONObject("action")
        postState(store) { s ->
          if (embedded) {
            lastWalkPitchDeg = Double.NaN
          } else {
            if (target.isNotEmpty()) lastCameraTarget = target
            lastWalkPitchDeg = if (pitch.isFinite()) pitch else Double.NaN
            if (act != null) emitCameraAction(s, act)
          }
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "level" -> {
        val target = args.optString("target", "")
        val isWalk = args.optBoolean("isWalk", false)
        val hasShift = args.optBoolean("hasShift", false)
        val action = args.optJSONObject("action")
        postState(store) { s ->
          if (target.isNotEmpty()) lastCameraTarget = target
          else if (isWalk && hasShift) lastWalkPitchDeg = 0.0
          if (action != null) emitCameraAction(s, action)
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "action" -> {
        val target = args.optString("target", "")
        val clearShift = args.optBoolean("clearShift", false)
        val action = args.optJSONObject("action")
        postState(store) { s ->
          if (target.isNotEmpty()) lastCameraTarget = target
          if (clearShift) lastWalkPitchDeg = Double.NaN
          if (action != null) emitCameraAction(s, action)
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "resetCamera" -> {
        val defTarget = args.optString("target", "")
        postState(store) {
          lastCameraTarget = defTarget.ifEmpty { sceneDefaultTarget }
          lastWalkPitchDeg = Double.NaN
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "applyUndoFrame" -> {
        val target = args.optString("target", "")
        val hasTarget = args.has("target") && !args.isNull("target")
        val pitch =
          if (args.has("pitchDeg") && !args.isNull("pitchDeg")) args.optDouble("pitchDeg", Double.NaN)
          else Double.NaN
        val action = args.optJSONObject("action")
        val photoOpen = args.optBoolean("photoOpen", false)
        postState(store) { s ->
          if (hasTarget) lastCameraTarget = target
          lastWalkPitchDeg = if (pitch.isFinite()) pitch else Double.NaN
          if (action != null) emitCameraAction(s, action)
          if (photoOpen) syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "syncUserTouched" -> {
        if (args.has("userTouchedMood") && !args.isNull("userTouchedMood")) {
          userTouchedMood = args.optBoolean("userTouchedMood", false)
        }
        if (args.has("userTouchedView") && !args.isNull("userTouchedView")) {
          userTouchedView = args.optBoolean("userTouchedView", false)
        }
        completeJson(cb, JSONObject().put("ok", true))
      }
      "autoRotate", "setExposureAttr" -> {
        userTouchedView = true
        completeJson(cb, JSONObject().put("ok", true))
      }
      "resetView" -> {
        postState(store) { s ->
          val savedViewerExposure = lastViewerExposure
          userTouchedView = false
          resetViewState(s)
          if (savedViewerExposure != null) applyViewerExposure(s, savedViewerExposure)
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      else -> completeJson(cb, JSONObject().put("ok", false))
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.openUrl") { call, cb ->
    val raw = parseCallArgs(call).optString("url", "")
    val hasBadChar = raw.any { it.code <= 0x1F || it.code == 0x7F || it == '\\' }
    val url = raw.trim()
    val lower = url.lowercase(Locale.ROOT)
    val afterScheme =
      when {
        lower.startsWith("https://") -> url.substring(8)
        lower.startsWith("http://") -> url.substring(7)
        else -> ""
      }
    val authEnd = afterScheme.indexOfFirst { it == '/' || it == '?' || it == '#' }
    val authority = if (authEnd >= 0) afterScheme.substring(0, authEnd) else afterScheme
    if (hasBadChar || afterScheme.isEmpty() || authority.isEmpty() || authority.contains('@')) {
      completeJson(cb, JSONObject().put("ok", false))
      return@registerAsync
    }
    val ok =
      runCatching {
          val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          appContext.startActivity(intent)
        }
        .isSuccess
    completeJson(cb, JSONObject().put("ok", ok))
  }
}
