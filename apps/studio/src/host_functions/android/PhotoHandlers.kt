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
import org.json.JSONObject

internal fun AppHostFunctions.registerPhotoHandlers() {
  HostFunctionRegistry.registerAsync("studio.host.photo") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("ok", false))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    when (args.optString("op", "")) {
      "viewport" -> {
        val dm = appContext.resources.displayMetrics
        val density = if (dm.density > 0f) dm.density.toDouble() else 1.0
        val vw = if (dm.widthPixels > 0) dm.widthPixels.toDouble() / density else 390.0
        val vh = if (dm.heightPixels > 0) dm.heightPixels.toDouble() / density else 844.0
        completeJson(
          cb,
          JSONObject()
            .put("width", vw)
            .put("height", vh)
            .put("canNativeShare", true),
        )
      }
      "syncStage" -> {
        val pw = if (args.has("photoWidth") && !args.isNull("photoWidth")) args.optInt("photoWidth", 0) else null
        val ph = if (args.has("photoHeight") && !args.isNull("photoHeight")) args.optInt("photoHeight", 0) else null
        postState(store) { s ->
          syncPhotoStageLayout(s, pw ?: readInt(s, "photoWidth", 0), ph ?: readInt(s, "photoHeight", 0))
          completeJson(cb, JSONObject().put("ok", true))
        }
      }
      "copyImage" -> completeJson(cb, JSONObject().put("copied", false))
      "silentCapture" -> {
        // TEMPORARY(S5a->S5b): Resolve host silent-capture waiters for S5b DirectLlm / bridge capture requests.
        val rev = args.optInt("revision", -1)
        val silentWaiter = synchronized(silentCaptureLock) { pendingSilentCaptures.remove(rev) }
        if (silentWaiter == null) {
          completeJson(cb, JSONObject().put("consumed", false))
          return@registerAsync
        }
        val (latch, slot, silentAspect) = silentWaiter
        val err = args.optString("error", "").trim()
        val fp = args.optString("filePath", "").trim()
        val rawFov = args.optDouble("fovDeg", 30.0)
        val wpRaw = args.optString("walkPoseJson", "").trim()
        val parsedWp =
          if (wpRaw.isNotEmpty()) {
            runCatching { JSONObject(wpRaw) }.getOrNull()?.takeIf { (it.optJSONArray("eyePosition")?.length() ?: 0) >= 3 }
          } else {
            null
          }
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
            val out =
              JSONObject()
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
        completeJson(cb, JSONObject().put("consumed", true))
      }
      else -> completeJson(cb, JSONObject().put("ok", false))
    }
  }
}
