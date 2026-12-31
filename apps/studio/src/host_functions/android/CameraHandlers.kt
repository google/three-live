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
import kotlin.math.min
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.registerCameraHandlers() {
    HostFunctionRegistry.registerAsync("studio.host.camera") { call, cb ->
      val store = call.stateStore
      if (store == null) {
        completeJson(cb, JSONObject().put("ok", false))
        return@registerAsync
      }
      val args = parseCallArgs(call)
      when (args.optString("op", "")) {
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
          postState(store) {
            lastWalkPitchDeg = Double.NaN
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
        "setLens" -> completeJson(cb, JSONObject().put("ok", true))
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
        "cancelAutoFrame" -> {
          frameAutoGen.incrementAndGet()
          completeJson(cb, JSONObject().put("ok", true))
        }
        "popUndoFrame" -> {
          val prev = frameUndoPose.getAndSet(null)
          completeJson(cb, JSONObject().put("pose", prev ?: JSONObject.NULL))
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
          emitHostEvent(JSONObject().put("type", "openAutoFrameAiSettings"))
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
}
