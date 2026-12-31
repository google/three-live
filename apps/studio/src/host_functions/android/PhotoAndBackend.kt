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

import android.content.ContentValues
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import com.google.aetherux.render.StateStore
import java.io.ByteArrayOutputStream
import java.util.Locale
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import org.json.JSONObject

internal fun AppHostFunctions.normalizePhotoProvider(raw: String): String {
  val s = raw.trim().lowercase(Locale.ROOT)
  return if (s == "gemini" || s == "openai") s else ""
}

internal fun AppHostFunctions.resolvePhotoOrientation(store: StateStore, override: String?): String {
  val raw = (override ?: readStr(store, "photoOrientation", "")).trim().lowercase(Locale.ROOT)
  if (raw == "portrait" || raw == "3:4") return "portrait"
  if (raw == "landscape" || raw == "4:3") return "landscape"
  val dm = appContext.resources.displayMetrics
  val vw = if (dm.widthPixels > 0) dm.widthPixels else 390
  val vh = if (dm.heightPixels > 0) dm.heightPixels else 844
  return if (vh > vw) "portrait" else "landscape"
}

internal fun AppHostFunctions.syncPhotoStageLayout(store: StateStore, photoWidth: Int, photoHeight: Int) {
  val dm = appContext.resources.displayMetrics
  val density = if (dm.density > 0f) dm.density.toDouble() else 1.0
  val vw = if (dm.widthPixels > 0) dm.widthPixels.toDouble() / density else 390.0
  val vh = if (dm.heightPixels > 0) dm.heightPixels.toDouble() / density else 844.0
  val compact = vw < 640.0 || vh < 560.0
  val pw = if (photoWidth > 0) photoWidth.toDouble() else vw
  val ph = if (photoHeight > 0) photoHeight.toDouble() else vh
  val aspect = max(0.25, min(4.0, pw / ph))
  val hasExtraRow =
    (readStr(store, "photoRealDataUrl", "").isNotEmpty() && readStr(store, "photoRenderSource", "") != "cycles") ||
      readStr(store, "photoError", "").isNotEmpty() ||
      readStr(store, "frameAutoError", "").isNotEmpty()
  val chromeH = if (compact) (if (hasExtraRow) 184.0 else 124.0) else (if (hasExtraRow) 188.0 else 128.0)
  val availW = if (compact) max(120.0, floor(vw - 24.0)) else max(360.0, floor(min(vw * 0.92, 1280.0) - 44.0))
  val availH = if (compact) max(80.0, floor(vh - chromeH)) else max(240.0, floor(vh * 0.92 - chromeH))
  var stageW = availW
  var stageH = stageW / aspect
  if (stageH > availH) {
    stageH = availH
    stageW = stageH * aspect
  }
  val minStage = if (compact) 80 else 160
  val finalW = max(minStage, min(availW.toInt(), stageW.roundToInt()))
  val finalH = max(minStage, min(availH.toInt(), stageH.roundToInt()))
  store.setState("photoStageW", "${finalW}px")
  store.setState("photoStageH", "${finalH}px")
  val orient = resolvePhotoOrientation(store, null)
  val vfAspect = if (orient == "portrait") 3.0 / 4.0 else 4.0 / 3.0
  var vfW = vw
  var vfH = vh
  if (vw / vh > vfAspect) vfW = max(1.0, min(vw, (vh * vfAspect).roundToInt().toDouble()))
  else if (vw / vh < vfAspect) vfH = max(1.0, min(vh, (vw / vfAspect).roundToInt().toDouble()))
  val vfWi = vfW.roundToInt()
  val vfHi = vfH.roundToInt()
  val vfX = max(0, (vw.roundToInt() - vfWi) / 2)
  val vfY = max(0, (vh.roundToInt() - vfHi) / 2)
  store.setState("vfPadX", "${vfX}px")
  store.setState("vfPadY", "${vfY}px")
  store.setState("vfFrameW", "${vfWi}px")
  store.setState("vfFrameH", "${vfHi}px")
}

// TEMPORARY(S5a->S5b): Notify shared `settings_controller.mjs` when remaining
// host-side callers mutate backend inputs.
internal fun AppHostFunctions.updateBackendStatus(store: StateStore) {
  syncCreateMediaCapability(store)
  emitHostEvent(JSONObject().put("type", "updateBackend"))
}

internal fun AppHostFunctions.cropBitmapToAspect(src: Bitmap, rawBytes: ByteArray, targetAspect: Double): Pair<Bitmap, ByteArray> {
  val sw = max(1, src.width)
  val sh = max(1, src.height)
  val srcAspect = sw.toDouble() / sh.toDouble()
  var cw = sw
  var ch = sh
  if (srcAspect > targetAspect) {
    cw = max(1, min(sw, (sh * targetAspect).roundToInt()))
  } else if (srcAspect < targetAspect) {
    ch = max(1, min(sh, (sw / targetAspect).roundToInt()))
  }
  if (cw > 2 && cw % 2 == 1) cw -= 1
  if (ch > 2 && ch % 2 == 1) ch -= 1
  if (cw == sw && ch == sh) return src to rawBytes
  val x = max(0, (sw - cw) / 2)
  val y = max(0, (sh - ch) / 2)
  val cropped = Bitmap.createBitmap(src, x, y, cw, ch)
  if (cropped !== src) src.recycle()
  val out = ByteArrayOutputStream()
  cropped.compress(Bitmap.CompressFormat.PNG, 100, out)
  return cropped to out.toByteArray()
}

internal fun AppHostFunctions.encodeScaledPng(bmp: Bitmap, maxEdge: Int): ByteArray {
  val w = max(1, bmp.width)
  val h = max(1, bmp.height)
  val largest = max(w, h)
  val target =
    if (largest > maxEdge) {
      val scale = maxEdge.toFloat() / largest.toFloat()
      Bitmap.createScaledBitmap(bmp, max(1, (w * scale).roundToInt()), max(1, (h * scale).roundToInt()), true)
    } else {
      bmp
    }
  val out = ByteArrayOutputStream()
  target.compress(Bitmap.CompressFormat.PNG, 100, out)
  if (target !== bmp) target.recycle()
  return out.toByteArray()
}

internal fun AppHostFunctions.savePngToGallery(filename: String, pngBytes: ByteArray): Uri? {
  val resolver = appContext.contentResolver
  val values =
    ContentValues().apply {
      put(MediaStore.Images.Media.DISPLAY_NAME, filename)
      put(MediaStore.Images.Media.MIME_TYPE, "image/png")
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Three-Live Studio")
        put(MediaStore.Images.Media.IS_PENDING, 1)
      }
    }
  val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return null
  return try {
    resolver.openOutputStream(uri)?.use { it.write(pngBytes) } ?: error("Unable to open MediaStore stream")
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
      resolver.update(uri, done, null, null)
    }
    uri
  } catch (e: Throwable) {
    runCatching { resolver.delete(uri, null, null) }
    throw e
  }
}
