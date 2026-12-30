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

import android.graphics.BitmapFactory
import android.util.Base64
import com.google.aetherux.render.HostFunctionRegistry
import java.io.File
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.registerPhotoHandlers() {
    HostFunctionRegistry.register("studio.enterPhotoMode") { call ->
      val store = call.stateStore ?: return@register null
      if (!readBool(store, "hasModel", false)) {
        showToast(store, "Open a model before opening Photo mode")
        return@register null
      }
      val orient = resolvePhotoOrientation(store, null)
      postState(store) { s ->
        s.setState("photoMode", "true")
        s.setState("photoOpen", "false")
        s.setState("photoOrientation", orient)
        s.setState("photoCanNativeShare", "true")
        s.setState("layersOpen", "false")
        s.setState("sunOpen", "false")
        s.setState("frameOpen", "false")
        s.setState("frameSaveOpen", "false")
        s.setState("frameAutoError", "")
        s.setState("photoError", "")
        updateBackendStatus(s)
        syncPhotoStageLayout(s, 0, 0)
      }
      null
    }

    HostFunctionRegistry.register("studio.reframePhoto") { call ->
      val store = call.stateStore ?: return@register null
      photoCaptureGen.incrementAndGet()
      photoRenderGen.incrementAndGet()
      pendingPhotoAction.set("")
      postState(store) { s ->
        s.setState("photoRendering", "false")
        s.setState("photoBusy", "false")
        s.setState("photoOpen", "false")
        s.setState("photoError", "")
        syncPhotoStageLayout(s, 0, 0)
      }
      null
    }

    HostFunctionRegistry.register("studio.exitPhotoMode") { call ->
      val store = call.stateStore ?: return@register null
      frameAutoGen.incrementAndGet()
      photoCaptureGen.incrementAndGet()
      photoRenderGen.incrementAndGet()
      pendingPhotoAction.set("")
      val keepSel = readBool(store, "drawerOpen", false) && readStr(store, "activeTab", "edit") == "edit"
      if (!keepSel) applySelection(store, JSONArray())
      postState(store) { s ->
        s.setState("photoMode", "false")
        s.setState("photoOpen", "false")
        s.setState("photoBusy", "false")
        s.setState("photoRendering", "false")
        s.setState("photoError", "")
        s.setState("frameOpen", "false")
        s.setState("frameSaveOpen", "false")
        s.setState("sunOpen", "false")
        s.setState("frameAutoBusy", "false")
        s.setState("frameAutoError", "")
        s.setState("frameAutoStatus", "")
      }
      null
    }

    HostFunctionRegistry.register("studio.shootPhoto") { call ->
      val store = call.stateStore ?: return@register null
      if (!readBool(store, "hasModel", false)) {
        showToast(store, "Open a model before capturing a photo")
        return@register null
      }
      if (readBool(store, "photoBusy", false) ||
        readBool(store, "photoRendering", false) ||
        readBool(store, "frameAutoBusy", false)
      ) {
        return@register null
      }
      val action = (call.args["action"] ?: "photoreal").trim().lowercase(Locale.US)
      if (action == "photoreal") {
        val cap = resolvePhotoCapability(store)
        if (!cap.canPhotoreal) {
          if (readStr(store, "backendMode", "bridge").trim().lowercase(Locale.US) == "offline") {
            showToast(store, "Switch out of Offline mode in AI settings to render photoreal")
          }
          postState(store) { s ->
            s.setState("backendModalTab", "")
            s.setState("backendModalNotice", "")
            s.setState("backendModalContext", "")
            s.setState("photoSettingsOpen", "true")
            s.setState("backendModalOpen", "true")
            updateBackendStatus(s)
          }
          return@register null
        }
      }
      if (action == "cycles") {
        if (!readBool(store, "bridgeConnected", false) || !bridgeCapabilities.contains("cycles")) {
          showToast(store, "Start the local bridge with --blender-bin blender to render with Cycles")
          return@register null
        }
        if (!isBridgeProjectActive(store)) {
          showToast(store, "Cycles rendering requires an active bridge project")
          return@register null
        }
      }
      applySelection(store, JSONArray())
      postState(store) { s ->
        s.setState("frameOpen", "false")
        s.setState("frameSaveOpen", "false")
        s.setState("sunOpen", "false")
        s.setState("frameAutoError", "")
      }
      pendingPhotoAction.set(action)
      startPhotoCapture(store, null, openOverlay = (action == "photoreal" || action == "cycles"))
      null
    }

    HostFunctionRegistry.register("studio.setPhotoOrientation") { call ->
      val store = call.stateStore ?: return@register null
      val next = resolvePhotoOrientation(store, call.args["orientation"])
      if (readStr(store, "photoOrientation", "") == next &&
        readBool(store, "photoOpen", false) &&
        !readBool(store, "photoBusy", false)
      ) {
        return@register null
      }
      if (readBool(store, "photoOpen", false) && readBool(store, "hasModel", false)) {
        pendingPhotoAction.set("")
        startPhotoCapture(store, next, openOverlay = true)
      } else {
        postState(store) { s ->
          s.setState("photoOrientation", next)
          syncPhotoStageLayout(s, 0, 0)
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.onPhotoCaptured") { call ->
      val store = call.stateStore ?: return@register null
      val rev = call.args["revision"]?.toDoubleOrNull()?.toInt() ?: -1
      val silentWaiter = synchronized(silentCaptureLock) { pendingSilentCaptures.remove(rev) }
      if (silentWaiter != null) {
        val (latch, slot, silentAspect) = silentWaiter
        val err = call.args["error"]?.trim().orEmpty()
        val fp = call.args["filePath"]?.trim().orEmpty()
        val rawFov = call.args["fovDeg"]?.toDoubleOrNull() ?: 30.0
        val wpRaw = call.args["walkPoseJson"]?.trim().orEmpty()
        val parsedWp =
          if (wpRaw.isNotEmpty()) runCatching { JSONObject(wpRaw) }.getOrNull()?.takeIf { it.optJSONArray("eyePosition")?.length() ?: 0 >= 3 }
          else null
        if (parsedWp != null) lastWalkPose.set(parsedWp)
        io.execute {
          val res = runCatching {
            if (err.isNotEmpty()) error(err)
            if (fp.isEmpty()) error("Empty capture path")
            val rawBytes = File(fp).readBytes()
            val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size) ?: error("Decode failed")
            val bmp =
              if (silentAspect != null && silentAspect > 0.0) {
                cropBitmapToAspect(decoded, rawBytes, silentAspect).first
              } else {
                decoded
              }
            val w = bmp.width
            val h = bmp.height
            val png = encodeScaledPng(bmp, 768)
            bmp.recycle()
            val out = JSONObject()
              .put("imageBase64", Base64.encodeToString(png, Base64.NO_WRAP))
              .put("mimeType", "image/png")
              .put("width", w)
              .put("height", h)
              .put("fovDeg", rawFov)
            if (parsedWp != null) out.put("walkPose", parsedWp)
            out
          }
          slot.set(res)
          latch.countDown()
        }
        return@register null
      }
      val gen = photoCaptureGen.get()
      val targetOrient = pendingPhotoOrientation.get()
      val targetAspect = if (targetOrient == "portrait") 3.0 / 4.0 else 4.0 / 3.0
      val err = call.args["error"]?.trim().orEmpty()
      if (err.isNotEmpty()) {
        pendingPhotoAction.set("")
        postState(store) { s ->
          s.setState("photoBusy", "false")
          if (readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty()) {
            s.setState("photoOpen", "false")
          }
        }
        showToast(store, "Photo capture failed: $err")
        return@register null
      }
      val filePath = call.args["filePath"]?.trim().orEmpty()
      if (filePath.isEmpty()) {
        pendingPhotoAction.set("")
        postState(store) { s ->
          s.setState("photoBusy", "false")
          if (readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty()) {
            s.setState("photoOpen", "false")
          }
        }
        return@register null
      }
      val rawFov = call.args["fovDeg"]?.toDoubleOrNull()
      lastCapturedFovDeg = if (rawFov != null && rawFov.isFinite() && rawFov > 0.0) rawFov else Double.NaN
      val wpRaw = call.args["walkPoseJson"]?.trim().orEmpty()
      val parsedWp =
        if (wpRaw.isNotEmpty()) runCatching { JSONObject(wpRaw) }.getOrNull()?.takeIf { it.optJSONArray("eyePosition")?.length() ?: 0 >= 3 }
        else null
      lastWalkPose.set(parsedWp)
      val visibleNames = parseStringArray(call.args["visibleNamesJson"])
      io.execute {
        runCatching {
            val file = File(filePath)
            if (!file.exists()) error("Captured photo file missing")
            val rawBytes = file.readBytes()
            val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size)
              ?: error("Could not decode captured PNG")
            val (bmp, fullBytes) = cropBitmapToAspect(decoded, rawBytes, targetAspect)
            val width = bmp.width
            val height = bmp.height
            val previewBytes = encodeScaledPng(bmp, 1024)
            val uploadBytes = encodeScaledPng(bmp, 1600)
            bmp.recycle()
            if (gen != photoCaptureGen.get()) return@execute
            photo3dBytes.set(fullBytes)
            photo3dUploadB64.set(Base64.encodeToString(uploadBytes, Base64.NO_WRAP))
            val previewDataUrl = "data:image/png;base64," + Base64.encodeToString(previewBytes, Base64.NO_WRAP)
            val nav = readStr(store, "navigation", "orbit")
            val rawFieldFov = readStr(store, "fieldOfView", "").replace("deg", "", ignoreCase = true).trim().toDoubleOrNull()
            val fov =
              when {
                rawFov != null && rawFov.isFinite() && rawFov > 0.0 -> rawFov
                nav == "walkthrough" -> readDouble(store, "walkFov", 70.0)
                rawFieldFov != null && rawFieldFov > 0.0 -> rawFieldFov
                else -> 30.0
              }
            val namesForPrompt =
              if (visibleNames.isNotEmpty()) visibleNames
              else parseStringArray(store.getState("layerNames"))
            val scenePrompt =
              buildPhotorealScenePrompt(
                title = readStr(store, "title", ""),
                subtitle = readStr(store, "subtitle", ""),
                fovDeg = fov,
                navigation = nav,
                bookmarkName = readStr(store, "activeBookmark", ""),
                hasSolar = readBool(store, "hasSolar", false),
                solarDate = readStr(store, "solarDate", ""),
                timeOfDay = readDouble(store, "timeOfDay", DEFAULT_TIME_OF_DAY),
                solarLatitude = readDouble(store, "solarLatitude", 37.8),
                solarLongitude = readDouble(store, "solarLongitude", -122.25),
                solarTz = readDouble(store, "solarTz", localTzOffsetHours()),
                mood = readStr(store, "viewMood", "").trim().takeIf { it.isNotEmpty() && !isNumericMood(it) } ?: lastViewerMood,
                visibleNames = namesForPrompt,
              )
            postState(store) { s ->
              s.setState("photo3dDataUrl", previewDataUrl)
              s.setState("photoWidth", width.toString())
              s.setState("photoHeight", height.toString())
              syncPhotoStageLayout(s, width, height)
              s.setState("photoScenePrompt", scenePrompt)
              s.setState("photoCanNativeShare", "true")
              s.setState("photoBusy", "false")
              val action = pendingPhotoAction.getAndSet("")
              when (action) {
                "photoreal" -> runPhotorealRender(s, scenePrompt, "")
                "cycles" -> runCyclesRender(s, null)
                "save" -> performSavePhoto(s, false, fullBytes)
                "share" -> performSharePhoto(s, false, fullBytes)
              }
            }
          }
          .onFailure { e ->
            if (gen != photoCaptureGen.get()) return@onFailure
            pendingPhotoAction.set("")
            postState(store) { s ->
              s.setState("photoBusy", "false")
              if (readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty()) {
                s.setState("photoOpen", "false")
              }
            }
            showToast(store, "Photo capture failed: ${e.message ?: e}")
          }
      }
      null
    }

    HostFunctionRegistry.register("studio.photorealRender") { call ->
      val store = call.stateStore ?: return@register null
      runPhotorealRender(store, call.args["prompt"], call.args["tweak"])
      null
    }

    HostFunctionRegistry.register("studio.renderCycles") { call ->
      val store = call.stateStore ?: return@register null
      runCyclesRender(store, call.args["samples"]?.toIntOrNull())
      null
    }

    HostFunctionRegistry.register("studio.savePhoto") { call ->
      val store = call.stateStore ?: return@register null
      val requested = (call.args["variant"] ?: "3d").trim().lowercase(Locale.US)
      val realBytes = photoRealBytes.get()
      val useReal = requested == "photoreal" && realBytes != null
      val bytes = if (useReal) realBytes else photo3dBytes.get()
      if (bytes == null || bytes.isEmpty()) {
        showToast(store, "No photo to save")
        return@register null
      }
      performSavePhoto(store, useReal, bytes)
      null
    }

    HostFunctionRegistry.register("studio.sharePhoto") { call ->
      val store = call.stateStore ?: return@register null
      val requested = (call.args["variant"] ?: "3d").trim().lowercase(Locale.US)
      val realBytes = photoRealBytes.get()
      val useReal = requested == "photoreal" && realBytes != null
      val bytes = if (useReal) realBytes else photo3dBytes.get()
      if (bytes == null || bytes.isEmpty()) {
        showToast(store, "No photo to share")
        return@register null
      }
      performSharePhoto(store, useReal, bytes)
      null
    }

    HostFunctionRegistry.register("studio.openPhotoAiSettings") { call ->
      val store = call.stateStore ?: return@register null
      // Reuse the single AI Backend dialog on top of Photo Preview without
      // closing the captured photo or changing the Edit pane's `backendMode`.
      postState(store) { s ->
        s.setState("backendModalTab", "")
        s.setState("backendModalNotice", "")
        s.setState("backendModalContext", "")
        s.setState("photoSettingsOpen", "true")
        s.setState("backendModalOpen", "true")
        updateBackendStatus(s)
      }
      null
    }

    HostFunctionRegistry.register("studio.openAutoFrameAiSettings") { call ->
      val store = call.stateStore ?: return@register null
      // Open the single AI Backend dialog without changing live or persisted
      // `backendMode` (so dismissing preserves Bridge/Offline).
      postState(store) { s -> openAutoFrameBackendModal(s) }
      null
    }

    HostFunctionRegistry.register("studio.dismissPhotoError") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { s ->
        s.setState("photoError", "")
        s.setState("photoErrorSource", "")
        if (readBool(s, "photoOpen", false)) {
          syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
        }
      }
      null
    }
}
