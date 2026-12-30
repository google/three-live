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

import com.google.aetherux.render.HostFunctionRegistry
import java.nio.charset.StandardCharsets
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.registerCameraHandlers() {
    HostFunctionRegistry.register("studio.onCameraChange") { call ->
      val store = call.stateStore ?: return@register null
      val orbit = call.args["orbit"] ?: ""
      val target = (call.args["target"] ?: "").trim()
      val phi = call.args["phi"]?.toDoubleOrNull()?.takeIf { it.isFinite() }
      val pitchDeg = call.args["pitchDeg"]?.toDoubleOrNull()?.takeIf { it.isFinite() }
      postState(store) { s ->
        val nav = readStr(s, "navigation", "orbit")
        if ((nav == "walkthrough" || nav == "fly") && pitchDeg != null) {
          lastWalkPitchDeg = pitchDeg
          s.setState("frameIsLevel", (abs(pitchDeg) <= 0.75).toString())
          return@postState
        }
        if (frameParseTargetMeters(target) != null) lastCameraTarget = target
        if (orbit.isNotEmpty()) s.setState("lastCameraOrbit", orbit)
        val leveled =
          if (phi != null) abs(phi - 90.0) <= 0.75
          else if (orbit.isNotEmpty()) frameIsLevelOrbit(orbit)
          else readBool(s, "frameIsLevel", false)
        s.setState("frameIsLevel", leveled.toString())
      }
      null
    }

    HostFunctionRegistry.register("studio.setNavigation") { call ->
      val store = call.stateStore ?: return@register null
      val raw = call.args["mode"] ?: "orbit"
      val mode = if (raw == "walkthrough" || raw == "fly") raw else "orbit"
      postState(store) { s ->
        lastWalkPitchDeg = Double.NaN
        s.setState("navigation", mode)
        s.setState("cameraLensShift", "0")
        if (mode == "orbit") s.setState("fieldOfView", readStr(s, "defaultFieldOfView", ""))
      }
      null
    }

    HostFunctionRegistry.register("studio.levelCamera") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { s ->
        val nav = readStr(s, "navigation", "orbit")
        s.setState("viewerBookmarkName", "")
        if (nav == "walkthrough" || nav == "fly") {
          val pitch = lastWalkPitchDeg
          if (pitch.isFinite()) {
            val fov = readDouble(s, "walkFov", 70.0).takeIf { it in 12.0..110.0 } ?: 70.0
            val existingShift = readDouble(s, "cameraLensShift", 0.0)
            val (shift, _) = frameTiltToLensShift(pitch, fov, existingShift)
            s.setState("cameraLensShift", shift.toString())
            lastWalkPitchDeg = 0.0
          }
          emitCameraAction(s, JSONObject().put("level", true).put("jump", true))
          s.setState("frameIsLevel", "true")
          return@postState
        }
        val curOrbit = readStr(s, "lastCameraOrbit", "").ifEmpty { readStr(s, "pinnedCameraOrbit", "") }
        val curTarget = lastCameraTarget.ifEmpty { readStr(s, "pinnedCameraTarget", "") }
        val parsedOrbit = frameParseOrbit(curOrbit)
        if (parsedOrbit != null && abs(parsedOrbit.second - 90.0) > 0.75) {
          val parsedTarget = frameParseTargetMeters(curTarget)
          val radiusM = frameParseMeters(parsedOrbit.third)
          if (parsedTarget != null && radiusM != null && radiusM > 0.001) {
            val fov = frameParseAngleDeg(readStr(s, "fieldOfView", ""))?.coerceIn(12.0, 110.0) ?: 30.0
            val existingShift = readDouble(s, "cameraLensShift", 0.0)
            val (shift, absorbedDeltaDeg) = frameTiltToLensShift(parsedOrbit.second - 90.0, fov, existingShift)
            val dRad = absorbedDeltaDeg * PI / 180.0
            val nextRadius = max(0.01, radiusM * cos(dRad))
            val nextTargetY = parsedTarget.second - radiusM * sin(dRad)
            val nextOrbit = String.format(Locale.US, "%.2fdeg 90deg %.4fm", parsedOrbit.first, nextRadius)
            val nextTarget =
              String.format(Locale.US, "%.4fm %.4fm %.4fm", parsedTarget.first, nextTargetY, parsedTarget.third)
            s.setState("cameraLensShift", shift.toString())
            s.setState("pinnedCameraOrbit", nextOrbit)
            s.setState("lastCameraOrbit", nextOrbit)
            s.setState("pinnedCameraTarget", nextTarget)
            lastCameraTarget = nextTarget
            s.setState("frameIsLevel", "true")
            emitCameraAction(
              s,
              JSONObject().put("level", true).put("orbit", nextOrbit).put("target", nextTarget).put("jump", true),
            )
            return@postState
          }
          val leveled = frameLevelOrbit(curOrbit)
          s.setState("cameraLensShift", "0")
          s.setState("pinnedCameraOrbit", leveled)
          s.setState("lastCameraOrbit", leveled)
          s.setState("frameIsLevel", "true")
          emitCameraAction(s, JSONObject().put("level", true).put("orbit", leveled))
          return@postState
        }
        val leveled = frameLevelOrbit(curOrbit)
        s.setState("pinnedCameraOrbit", leveled)
        s.setState("lastCameraOrbit", leveled)
        s.setState("frameIsLevel", "true")
        emitCameraAction(s, JSONObject().put("level", true).put("orbit", leveled))
      }
      null
    }

    HostFunctionRegistry.register("studio.setLensMm") { call ->
      val store = call.stateStore ?: return@register null
      val mm = call.args["mm"]?.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 } ?: return@register null
      val deg = (2.0 * atan(12.0 / mm) * 180.0 / PI).roundToInt().coerceIn(12, 100)
      postState(store) { s ->
        val nav = readStr(s, "navigation", "orbit")
        s.setState("viewerBookmarkName", "")
        s.setState("maxFieldOfView", "100deg")
        s.setState("frameLensMm", mm.roundToInt().toString())
        if (nav == "walkthrough" || nav == "fly") {
          s.setState("walkFov", deg.toString())
        } else {
          s.setState("fieldOfView", "${deg}deg")
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.setEyeHeight") { call ->
      val store = call.stateStore ?: return@register null
      val raw = call.args["meters"]?.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@register null
      val meters = raw.coerceIn(0.4, 4.0)
      postState(store) { s ->
        s.setState("viewerBookmarkName", "")
        s.setState("frameEyeHeight", meters.toString())
        emitCameraAction(s, JSONObject().put("eyeHeight", meters))
      }
      null
    }

    HostFunctionRegistry.register("studio.centerOnSelection") { call ->
      val store = call.stateStore ?: return@register null
      val sels = readJsonArray(store, "selections")
      if (sels.length() == 0) return@register null
      val sel = sels.optJSONObject(sels.length() - 1) ?: return@register null
      val target =
        String.format(
          Locale.US,
          "%.4fm %.4fm %.4fm",
          sel.optDouble("hitX", 0.0),
          sel.optDouble("hitY", 0.0),
          sel.optDouble("hitZ", 0.0),
        )
      val meshName = sel.optString("mesh", "selection").ifEmpty { "selection" }
      postState(store) { s ->
        val curOrbit = readStr(s, "lastCameraOrbit", "").ifEmpty { readStr(s, "pinnedCameraOrbit", "") }
        val orbit = if (readBool(s, "frameIsLevel", false)) frameLevelOrbit(curOrbit) else curOrbit
        s.setState("viewerBookmarkName", "")
        s.setState("cameraLensShift", "0")
        s.setState("navigation", "orbit")
        s.setState("pinnedCameraTarget", target)
        lastCameraTarget = target
        lastWalkPitchDeg = Double.NaN
        if (orbit.isNotEmpty()) s.setState("pinnedCameraOrbit", orbit)
        val act = JSONObject().put("target", target)
        if (orbit.isNotEmpty()) act.put("orbit", orbit)
        emitCameraAction(s, act)
      }
      showToast(store, "Centered on $meshName")
      null
    }

    HostFunctionRegistry.register("studio.squareUpSelection") { call ->
      val store = call.stateStore ?: return@register null
      val sels = readJsonArray(store, "selections")
      if (sels.length() == 0) return@register null
      val sel = sels.optJSONObject(sels.length() - 1) ?: return@register null
      val target =
        String.format(
          Locale.US,
          "%.4fm %.4fm %.4fm",
          sel.optDouble("hitX", 0.0),
          sel.optDouble("hitY", 0.0),
          sel.optDouble("hitZ", 0.0),
        )
      val nx = sel.optDouble("hitNX", 0.0)
      val nz = sel.optDouble("hitNZ", 0.0)
      val meshName = sel.optString("mesh", "surface").ifEmpty { "surface" }
      val curOrbit = readStr(store, "lastCameraOrbit", "").ifEmpty { readStr(store, "pinnedCameraOrbit", "") }
      val radius = frameParseOrbit(curOrbit)?.third ?: "auto"
      val hasNormal = nx.isFinite() && nz.isFinite() && hypot(nx, nz) >= 0.15
      val nextOrbit =
        if (hasNormal) String.format(Locale.US, "%.2fdeg 90deg %s", atan2(nx, nz) * 180.0 / PI, radius)
        else frameLevelOrbit(curOrbit)
      postState(store) { s ->
        s.setState("viewerBookmarkName", "")
        s.setState("cameraLensShift", "0")
        s.setState("navigation", "orbit")
        s.setState("pinnedCameraTarget", target)
        lastCameraTarget = target
        lastWalkPitchDeg = Double.NaN
        s.setState("pinnedCameraOrbit", nextOrbit)
        s.setState("lastCameraOrbit", nextOrbit)
        s.setState("frameIsLevel", "true")
        emitCameraAction(s, JSONObject().put("target", target).put("orbit", nextOrbit).put("level", true))
      }
      showToast(
        store,
        if (hasNormal) "Squared up to $meshName" else "Surface normal unavailable — centered & leveled",
      )
      null
    }

    HostFunctionRegistry.register("studio.onBookmarkChange") { call ->
      val store = call.stateStore ?: return@register null
      val name = call.args["name"] ?: ""
      val rawShift = call.args["lensShift"]?.toDoubleOrNull()?.takeIf { it.isFinite() }
      postState(store) { s ->
        s.setState("activeBookmark", name)
        if (rawShift != null) {
          s.setState("cameraLensShift", rawShift.coerceIn(-0.35, 0.35).toString())
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.selectBookmark") { call ->
      val store = call.stateStore ?: return@register null
      val name = (call.args["name"] ?: "").trim()
      if (name.isEmpty()) return@register null
      val match = synchronized(savedBookmarksLock) {
        savedBookmarks.firstOrNull { it.optString("name").equals(name, ignoreCase = true) }
      }
      postState(store) { s ->
        s.setState("activeBookmark", name)
        if (match == null) {
          lastWalkPitchDeg = Double.NaN
          s.setState("viewerBookmarkName", name)
          s.setState("cameraLensShift", "0")
          return@postState
        }
        s.setState("viewerBookmarkName", "")
        val rawNav = match.optString("navigation", "orbit").ifEmpty { "orbit" }
        val orbit = match.optString("orbit", "")
        val target = match.optString("target", "")
        val hasEyePos = (match.optJSONArray("eyePosition")?.length() ?: 0) >= 3
        val nav =
          if ((rawNav == "walkthrough" || rawNav == "fly") && !hasEyePos && orbit.isNotEmpty()) "orbit"
          else rawNav
        s.setState("navigation", nav)
        if (orbit.isNotEmpty()) {
          s.setState("pinnedCameraOrbit", orbit)
          s.setState("frameIsLevel", frameIsLevelOrbit(orbit).toString())
        }
        if (target.isNotEmpty()) {
          s.setState("pinnedCameraTarget", target)
          lastCameraTarget = target
        }
        lastWalkPitchDeg =
          if (match.has("pitchDeg") && !match.isNull("pitchDeg")) match.optDouble("pitchDeg", Double.NaN)
          else Double.NaN
        if (match.has("fovDeg")) {
          val fov = match.optDouble("fovDeg", Double.NaN)
          if (fov.isFinite()) {
            s.setState("maxFieldOfView", "100deg")
            if (nav == "walkthrough" || nav == "fly") s.setState("walkFov", fov.roundToInt().toString())
            else s.setState("fieldOfView", "${fov}deg")
          }
        }
        if (match.has("eyeHeight")) {
          val eh = match.optDouble("eyeHeight", Double.NaN)
          if (eh.isFinite()) s.setState("frameEyeHeight", eh.toString())
        }
        val rawShift = if (match.has("lensShift") && !match.isNull("lensShift")) match.optDouble("lensShift", Double.NaN) else Double.NaN
        val sh = if (rawShift.isFinite()) rawShift.coerceIn(-0.35, 0.35) else 0.0
        s.setState("cameraLensShift", sh.toString())
        val isWalk = nav == "walkthrough" || nav == "fly"
        val act = JSONObject().put("jump", true)
        if (!isWalk || !hasEyePos) {
          if (orbit.isNotEmpty()) act.put("orbit", orbit)
          if (target.isNotEmpty()) act.put("target", target)
        }
        match.optJSONArray("eyePosition")?.let { act.put("eyePosition", it) }
        if (match.has("yawDeg")) act.put("yawDeg", match.optDouble("yawDeg"))
        if (match.has("pitchDeg")) act.put("pitchDeg", match.optDouble("pitchDeg"))
        if (match.has("eyeHeight")) act.put("eyeHeight", match.optDouble("eyeHeight"))
        emitCameraAction(s, act)
      }
      null
    }

    HostFunctionRegistry.register("studio.saveBookmarkView") { call ->
      val store = call.stateStore ?: return@register null
      val name = (call.args["name"] ?: "").replace(Regex("\\s+"), " ").trim().take(80)
      if (name.isEmpty()) {
        showToast(store, "Enter a name to save this view")
        return@register null
      }
      val nav = readStr(store, "navigation", "orbit")
      val orbit = readStr(store, "lastCameraOrbit", "").ifEmpty { readStr(store, "pinnedCameraOrbit", "") }
      val target = readStr(store, "pinnedCameraTarget", "")
      val fov =
        if (nav == "walkthrough" || nav == "fly") readDouble(store, "walkFov", 70.0)
        else readStr(store, "fieldOfView", "").removeSuffix("deg").trim().toDoubleOrNull()
      val entry = JSONObject().put("name", name).put("navigation", nav)
      if (orbit.isNotEmpty()) entry.put("orbit", orbit)
      if (target.isNotEmpty()) entry.put("target", target)
      if (fov != null && fov.isFinite() && fov in 12.0..110.0) entry.put("fovDeg", fov)
      if (nav == "walkthrough" || nav == "fly") {
        entry.put("eyeHeight", readDouble(store, "frameEyeHeight", 1.65))
      }
      val sh = readDouble(store, "cameraLensShift", 0.0)
      if (sh.isFinite() && abs(sh) > 1e-4) entry.put("lensShift", sh.coerceIn(-0.35, 0.35))
      val existed = synchronized(savedBookmarksLock) {
        mergeBookmarkNameList(sceneBookmarkNames, savedBookmarks).any { it.equals(name, ignoreCase = true) }
      }
      if (isBridgeProjectActive(store)) {
        val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
        io.execute {
          runCatching {
            val (code, body) =
              httpRequest(
                "POST",
                apiUrl(base, "/project/bookmarks"),
                mapOf("Content-Type" to "application/json"),
                entry.toString().toByteArray(StandardCharsets.UTF_8),
              )
            val parsed = JSONObject(body)
            if (code !in 200..299 || !parsed.optBoolean("ok", false)) {
              throw IllegalStateException(parsed.optString("error", "Failed to save view"))
            }
            val arr = parsed.optJSONArray("savedBookmarks") ?: JSONArray()
            val list = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
            postState(store) { s ->
              syncBookmarkState(s, synchronized(savedBookmarksLock) { sceneBookmarkNames }, list)
              s.setState("activeBookmark", name)
              s.setState("viewerBookmarkName", "")
              s.setState("frameSaveOpen", "false")
              s.setState("frameSaveName", "")
            }
            showToast(store, (if (existed) "Updated \"" else "Saved \"") + name + "\"")
          }.onFailure { err ->
            showToast(store, "Save view failed: " + (err.message ?: err.toString()))
          }
        }
        return@register null
      }
      val next = synchronized(savedBookmarksLock) {
        val cur = savedBookmarks.toMutableList()
        val idx = cur.indexOfFirst { it.optString("name").equals(name, ignoreCase = true) }
        if (idx >= 0) cur[idx] = entry else cur.add(entry)
        cur.takeLast(64)
      }
      val arr = JSONArray()
      next.forEach { arr.put(it) }
      prefs.edit().putString(bookmarkStorageKey(store), arr.toString()).apply()
      postState(store) { s ->
        syncBookmarkState(s, synchronized(savedBookmarksLock) { sceneBookmarkNames }, next)
        s.setState("activeBookmark", name)
        s.setState("viewerBookmarkName", "")
        s.setState("frameSaveOpen", "false")
        s.setState("frameSaveName", "")
      }
      showToast(store, (if (existed) "Updated \"" else "Saved \"") + name + "\"")
      null
    }

    HostFunctionRegistry.register("studio.autoFrameShot") { call ->
      val store = call.stateStore ?: return@register null
      if (!readBool(store, "hasModel", false) || readBool(store, "frameAutoBusy", false)) return@register null
      val useBridge = isBridgeProjectActive(store) && bridgeCapabilities.contains("auto-frame")
      val useDirect = isDirectReady(store)
      if (!useBridge && !useDirect) {
        postState(store) { s ->
          s.setState("frameAutoError", "Connect a Direct API key or bridge --frame-cmd in AI Settings to use Auto-frame.")
          if (readBool(s, "photoOpen", false)) {
            syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
          }
          openAutoFrameBackendModal(s)
        }
        return@register null
      }
      val orient = resolvePhotoOrientation(store, null)
      val aspectRatio = if (orient == "portrait") "3:4" else "4:3"
      val targetAspect = if (orient == "portrait") 3.0 / 4.0 else 4.0 / 3.0
      val gen = frameAutoGen.incrementAndGet()
      val nav0 = readStr(store, "navigation", "orbit")
      val undo = JSONObject()
        .put("navigation", nav0)
        .put("orbit", readStr(store, "lastCameraOrbit", "").ifEmpty { readStr(store, "pinnedCameraOrbit", "") })
        .put("target", readStr(store, "pinnedCameraTarget", ""))
        .put("fieldOfView", readStr(store, "fieldOfView", ""))
        .put("maxFieldOfView", readStr(store, "maxFieldOfView", ""))
        .put("walkFov", readInt(store, "walkFov", 70))
        .put("eyeHeight", readDouble(store, "frameEyeHeight", 1.65))
        .put("cameraLensShift", readDouble(store, "cameraLensShift", 0.0))
        .put("frameLensMm", readInt(store, "frameLensMm", 0))
        .put("frameIsLevel", readBool(store, "frameIsLevel", false))
        .put("activeBookmark", readStr(store, "activeBookmark", ""))
      if (nav0 == "walkthrough" || nav0 == "fly") {
        lastWalkPose.get()?.let { wp ->
          wp.optJSONArray("eyePosition")?.takeIf { it.length() >= 3 }?.let { undo.put("eyePosition", JSONArray(it.toString())) }
          if (wp.has("yawDeg") && !wp.isNull("yawDeg")) undo.put("yawDeg", wp.optDouble("yawDeg"))
          if (wp.has("pitchDeg") && !wp.isNull("pitchDeg")) undo.put("pitchDeg", wp.optDouble("pitchDeg"))
          if (wp.has("eyeHeight") && !wp.isNull("eyeHeight")) undo.put("eyeHeight", wp.optDouble("eyeHeight"))
        }
      }
      frameUndoPose.set(undo)
      postState(store) { s ->
        s.setState("frameAutoBusy", "true")
        s.setState("frameAutoError", "")
        s.setState("frameAutoStatus", "Step 1/4 · Inspecting scene…")
        s.setState("frameHasUndo", "true")
        if (readBool(s, "photoMode", false)) {
          s.setState("frameOpen", "false")
          s.setState("sunOpen", "false")
        }
        if (readBool(s, "photoOpen", false)) {
          syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
        }
      }
      io.execute {
        val history = mutableListOf<String>()
        var sceneSummary: JSONObject? = null
        var appliedAny = false
        var appliedOnLastStep = false
        var lastNote = ""
        var hadError = false
        try {
          for (step in 1..4) {
            if (gen != frameAutoGen.get()) return@execute
            postState(store) { it.setState("frameAutoStatus", "Step $step/4 · Capturing view…") }
            val snap = captureSilentSnapshotBlocking(store, 768, targetAspect)
            if (gen != frameAutoGen.get()) return@execute
            if (step == 1 && (nav0 == "walkthrough" || nav0 == "fly")) {
              snap.optJSONObject("walkPose")?.let { wp ->
                val curUndo = frameUndoPose.get()
                if (curUndo != null) {
                  val updated = JSONObject(curUndo.toString())
                  wp.optJSONArray("eyePosition")?.takeIf { it.length() >= 3 }?.let { updated.put("eyePosition", JSONArray(it.toString())) }
                  if (wp.has("yawDeg") && !wp.isNull("yawDeg")) updated.put("yawDeg", wp.optDouble("yawDeg"))
                  if (wp.has("pitchDeg") && !wp.isNull("pitchDeg")) updated.put("pitchDeg", wp.optDouble("pitchDeg"))
                  if (wp.has("eyeHeight") && !wp.isNull("eyeHeight")) updated.put("eyeHeight", wp.optDouble("eyeHeight"))
                  frameUndoPose.compareAndSet(curUndo, updated)
                }
              }
            }
            if (sceneSummary == null) {
              sceneSummary = fetchAutoFrameSceneSummary(store)
              if (gen != frameAutoGen.get()) return@execute
            }
            val nav = readStr(store, "navigation", "orbit")
            val curOrbit = readStr(store, "lastCameraOrbit", "").ifEmpty { readStr(store, "pinnedCameraOrbit", "") }
            val curTarget = readStr(store, "pinnedCameraTarget", "")
            val selsArr = readJsonArray(store, "selections")
            val sels = JSONArray()
            for (i in 0 until min(8, selsArr.length())) {
              selsArr.optJSONObject(i)?.optString("mesh", "")?.takeIf { it.isNotEmpty() }?.let { sels.put(it) }
            }
            postState(store) { it.setState("frameAutoStatus", "Step $step/4 · Evaluating framing…") }
            val proposal =
              if (useBridge) {
                val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
                val reqObj = JSONObject()
                  .put("imageBase64", snap.optString("imageBase64"))
                  .put("mimeType", snap.optString("mimeType", "image/png"))
                  .put("step", step)
                  .put("maxSteps", 4)
                  .put("navigation", nav)
                  .put("orbit", curOrbit)
                  .put("target", curTarget)
                  .put("fovDeg", snap.optDouble("fovDeg", 30.0))
                  .put("orientation", orient)
                  .put("aspectRatio", aspectRatio)
                  .put("activeBookmark", readStr(store, "activeBookmark", ""))
                  .put("selection", sels)
                  .put("history", JSONArray(history))
                  .put("sceneSummary", sceneSummary ?: JSONObject.NULL)
                val (code, body) = httpRequest(
                  "POST",
                  apiUrl(base, "/project/frame"),
                  mapOf("Content-Type" to "application/json"),
                  reqObj.toString().toByteArray(StandardCharsets.UTF_8),
                )
                val parsed = JSONObject(body)
                if (code !in 200..299 || !parsed.optBoolean("ok", false)) {
                  error(parsed.optString("error", "Auto-frame HTTP $code"))
                }
                parseAutoFrameJsonObj(parsed.optJSONObject("proposal") ?: error("Missing proposal"))
              } else {
                val ctx = JSONObject()
                  .put("step", step)
                  .put("maxSteps", 4)
                  .put("navigation", nav)
                  .put("orbit", curOrbit)
                  .put("target", curTarget)
                  .put("fovDeg", snap.optDouble("fovDeg", 30.0))
                  .put("orientation", orient)
                  .put("aspectRatio", aspectRatio)
                  .put("activeBookmark", readStr(store, "activeBookmark", ""))
                  .put("selection", sels)
                  .put("previousCritiques", JSONArray(history.takeLast(4)))
                  .put("sceneSummary", sceneSummary ?: JSONObject.NULL)
                val userText = "Evaluate the attached viewport screenshot and return the next camera JSON:\n$ctx"
                callDirectVisionAutoFrame(store, snap.optString("imageBase64"), snap.optString("mimeType", "image/png"), userText)
              }
            if (gen != frameAutoGen.get()) return@execute
            val done = proposal.optBoolean("done", false)
            if (proposal.has("orbit") || proposal.has("target") || proposal.has("eyePosition") || proposal.has("fovDeg")) {
              val copy = JSONObject(proposal.toString()).put("jump", true)
              applyCameraRelay(store, copy)
              appliedAny = true
              appliedOnLastStep = true
            } else {
              appliedOnLastStep = false
            }
            val note = proposal.optString("critique", "").ifEmpty { if (done) "Framing complete" else "Adjusted camera" }
            lastNote = note
            history.add(note)
            postState(store) { it.setState("frameAutoStatus", note) }
            if (done) break
            Thread.sleep(350L)
            appliedOnLastStep = false
          }
        } catch (err: Exception) {
          if (gen != frameAutoGen.get()) return@execute
          hadError = true
          val msg = (err.message ?: err.toString()).take(220)
          postState(store) { s ->
            s.setState("frameAutoError", msg)
            s.setState("frameAutoStatus", "")
            if (readBool(s, "photoOpen", false)) {
              syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
            }
          }
        } finally {
          if (gen == frameAutoGen.get()) {
            if (!appliedAny) frameUndoPose.set(null)
            postState(store) { s ->
              s.setState("frameAutoBusy", "false")
              if (!appliedAny) s.setState("frameHasUndo", "false")
            }
          }
        }
        if (gen == frameAutoGen.get() && !hadError) {
          if (appliedAny && readBool(store, "photoOpen", false)) {
            if (appliedOnLastStep) Thread.sleep(150L)
            if (gen == frameAutoGen.get() && readBool(store, "photoOpen", false)) {
              startPhotoCapture(store, orient)
            }
          } else if (!appliedAny) {
            showToast(store, lastNote.ifEmpty { "Framing already looks balanced" })
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.cancelAutoFrame") { call ->
      val store = call.stateStore ?: return@register null
      frameAutoGen.incrementAndGet()
      postState(store) { s ->
        s.setState("frameAutoBusy", "false")
        s.setState("frameAutoStatus", "Auto-frame canceled")
      }
      null
    }

    HostFunctionRegistry.register("studio.undoFrame") { call ->
      val store = call.stateStore ?: return@register null
      val prev = frameUndoPose.getAndSet(null) ?: return@register null
      postState(store) { s ->
        s.setState("viewerBookmarkName", "")
        val prevNav = prev.optString("navigation", "orbit").ifEmpty { "orbit" }
        val orbit = prev.optString("orbit", "")
        val target = prev.optString("target", "")
        s.setState("navigation", prevNav)
        s.setState("pinnedCameraOrbit", orbit)
        s.setState("lastCameraOrbit", orbit)
        s.setState("pinnedCameraTarget", target)
        lastCameraTarget = target.ifEmpty { readStr(s, "defaultCameraTarget", "") }.ifEmpty { sceneDefaultTarget }
        lastWalkPitchDeg =
          if (prev.has("pitchDeg") && !prev.isNull("pitchDeg")) prev.optDouble("pitchDeg", Double.NaN)
          else Double.NaN
        s.setState("fieldOfView", prev.optString("fieldOfView", ""))
        s.setState("maxFieldOfView", prev.optString("maxFieldOfView", ""))
        s.setState("walkFov", prev.optInt("walkFov", 70).toString())
        s.setState("frameEyeHeight", prev.optDouble("eyeHeight", 1.65).toString())
        s.setState("cameraLensShift", prev.optDouble("cameraLensShift", 0.0).toString())
        s.setState("frameLensMm", prev.optInt("frameLensMm", 0).toString())
        s.setState("frameIsLevel", prev.optBoolean("frameIsLevel", false).toString())
        s.setState("activeBookmark", prev.optString("activeBookmark", ""))
        s.setState("frameHasUndo", "false")
        s.setState("frameAutoStatus", "Restored previous view")
        s.setState("frameAutoError", "")
        val eyeArr = prev.optJSONArray("eyePosition")?.takeIf { it.length() >= 3 }
        val isWalk = prevNav == "walkthrough" || prevNav == "fly"
        if (orbit.isNotEmpty() || target.isNotEmpty() || (isWalk && eyeArr != null)) {
          val act = JSONObject().put("jump", true)
          if (!isWalk || eyeArr == null) {
            if (orbit.isNotEmpty()) act.put("orbit", orbit)
            if (target.isNotEmpty()) act.put("target", target)
          }
          if (isWalk) {
            if (eyeArr != null) act.put("eyePosition", JSONArray(eyeArr.toString()))
            if (prev.has("yawDeg") && !prev.isNull("yawDeg")) act.put("yawDeg", prev.optDouble("yawDeg"))
            if (prev.has("pitchDeg") && !prev.isNull("pitchDeg")) act.put("pitchDeg", prev.optDouble("pitchDeg"))
            if (prev.has("eyeHeight") && !prev.isNull("eyeHeight")) act.put("eyeHeight", prev.optDouble("eyeHeight"))
          }
          emitCameraAction(s, act)
        }
        if (readBool(s, "photoOpen", false)) {
          syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
          io.execute {
            runCatching { Thread.sleep(150L) }
            if (readBool(store, "photoOpen", false)) startPhotoCapture(store, null)
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.dismissFrameError") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { s ->
        s.setState("frameAutoError", "")
        if (readBool(s, "photoOpen", false)) {
          syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.hideSelectedMeshes") { call ->
      val store = call.stateStore ?: return@register null
      val sels = readJsonArray(store, "selections")
      if (sels.length() == 0) return@register null
      val cur = parseStringArray(readStr(store, "hiddenMeshList", "[]")).toMutableList()
      val seen = cur.toMutableSet()
      var added = 0
      for (i in 0 until sels.length()) {
        val name = sels.optJSONObject(i)?.optString("mesh", "")?.trim().orEmpty()
        if (name.isNotEmpty() && seen.add(name)) {
          cur.add(name)
          added += 1
        }
      }
      if (added == 0) return@register null
      val encoded = JSONArray(cur).toString()
      applySelection(store, JSONArray())
      postState(store) { s ->
        s.setState("hiddenMeshList", encoded)
        s.setState("hiddenMeshesStr", encoded)
      }
      showToast(store, "Hid $added " + if (added == 1) "mesh" else "meshes")
      null
    }

    HostFunctionRegistry.register("studio.resetCamera") { call ->
      val store = call.stateStore ?: return@register null
      applySelection(store, JSONArray())
      postState(store) { s ->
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
}
