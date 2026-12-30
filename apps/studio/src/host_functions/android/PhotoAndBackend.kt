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
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import com.google.aetherux.render.StateStore
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Locale
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

internal data class PhotoCapability(
  val canPhotoreal: Boolean,
  val state: String,
  val reason: String,
  val provider: String,
  val model: String,
  val backendLabel: String,
)

internal fun AppHostFunctions.normalizePhotoProvider(raw: String): String {
  val s = raw.trim().lowercase(Locale.US)
  return if (s == "gemini" || s == "openai") s else ""
}

internal data class PhotoDirectCredentials(
  val apiKey: String,
  val imageModel: String,
  val allowDirectEndpoint: Boolean,
)

internal fun AppHostFunctions.resolvePhotoDirectCredentials(store: StateStore, provider: String): PhotoDirectCredentials {
  val dProv = normalizeProvider(readStr(store, "directProvider", "gemini"))
  val dKey = readStr(store, "directApiKey", "").trim()
  val dImgModel = readStr(store, "directImageModel", "").trim()
  val pProv = normalizePhotoProvider(readStr(store, "photoProvider", ""))
  val pKey = readStr(store, "photoApiKey", "").trim()
  val pImgModel = readStr(store, "photoImageModel", "").trim()
  val usingDedicatedKey = pKey.isNotEmpty() && (pProv.isEmpty() || pProv == provider)
  val effKey = if (usingDedicatedKey) pKey else if (dProv == provider) dKey else ""
  val defaultModel = if (provider == "openai") DEFAULT_OPENAI_IMAGE_MODEL else DEFAULT_GEMINI_IMAGE_MODEL
  val applyDedicatedModel = pProv.isEmpty() || pProv == provider
  val effModel =
    (if (applyDedicatedModel) pImgModel else "").ifEmpty {
      if (dProv == provider && dImgModel.isNotEmpty()) dImgModel else defaultModel
    }
  return PhotoDirectCredentials(
    apiKey = effKey,
    imageModel = effModel,
    allowDirectEndpoint = !usingDedicatedKey && dProv == provider,
  )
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

internal fun AppHostFunctions.resolvePhotoCapability(store: StateStore): PhotoCapability {
  val mode = readStr(store, "backendMode", "bridge").trim().lowercase(Locale.US)
  val connected = readBool(store, "bridgeConnected", false)
  val editAgent = readStr(store, "bridgeAgent", "").trim()
  val dProv = normalizeProvider(readStr(store, "directProvider", "gemini"))
  val dDef = providerDefaults[dProv] ?: providerDefaults.getValue("gemini")
  val endpoint = readStr(store, "directEndpoint", "").trim().ifEmpty { dDef.endpoint }
  val dKey = readStr(store, "directApiKey", "").trim()
  val dImgModel = readStr(store, "directImageModel", "").trim()
  val pProv = normalizePhotoProvider(readStr(store, "photoProvider", ""))
  val pKey = readStr(store, "photoApiKey", "").trim()
  val pImgModel = readStr(store, "photoImageModel", "").trim()

  if (mode == "bridge" && connected && "photoreal" in bridgeCapabilities) {
    val bLabel = bridgePhotorealLabel
    return PhotoCapability(
      canPhotoreal = true,
      state = "ready",
      reason = "",
      provider = "bridge",
      model = bLabel,
      backendLabel = if (bLabel.isNotEmpty()) "Bridge · $bLabel" else "Bridge Photoreal",
    )
  }

  if (mode != "offline") {
    if (pKey.isNotEmpty()) {
      val effProv =
        pProv.ifEmpty { if (dProv == "gemini" || dProv == "openai") dProv else "gemini" }
      val defaultModel = if (effProv == "openai") DEFAULT_OPENAI_IMAGE_MODEL else DEFAULT_GEMINI_IMAGE_MODEL
      val model =
        pImgModel.ifEmpty {
          if (effProv == dProv && dImgModel.isNotEmpty()) dImgModel else defaultModel
        }
      val provName = if (effProv == "openai") "OpenAI" else "Gemini"
      return PhotoCapability(
        canPhotoreal = true,
        state = "ready",
        reason = "",
        provider = effProv,
        model = model,
        backendLabel = "$provName · $model",
      )
    }
    if ((dProv == "gemini" || dProv == "openai") && dKey.isNotEmpty()) {
      val defaultModel = if (dProv == "openai") DEFAULT_OPENAI_IMAGE_MODEL else DEFAULT_GEMINI_IMAGE_MODEL
      val model =
        (if (pProv.isEmpty() || pProv == dProv) pImgModel else "").ifEmpty {
          dImgModel.ifEmpty { defaultModel }
        }
      val provName = if (dProv == "openai") "OpenAI" else "Gemini"
      return PhotoCapability(
        canPhotoreal = true,
        state = "ready",
        reason = "",
        provider = dProv,
        model = model,
        backendLabel = "$provName · $model",
      )
    }
  }

  if (mode == "bridge" && connected) {
    val agentName = editAgent.ifEmpty { "Studio Bridge" }
    return PhotoCapability(
      canPhotoreal = false,
      state = "text-only",
      reason =
        "Edit pane uses $agentName (3D code edits, not image generation) — Copy Scene Prompt for any image tool, or configure Image AI in Settings.",
      provider = "bridge",
      model = "",
      backendLabel = "",
    )
  }

  if (mode == "direct") {
    if ((dProv == "anthropic" && dKey.isNotEmpty()) || (dProv == "openai-compatible" && endpoint.isNotEmpty())) {
      val label = if (dProv == "anthropic") "Anthropic" else "Custom"
      return PhotoCapability(
        canPhotoreal = false,
        state = "text-only",
        reason =
          "Edit provider ($label) is text-only — Copy Scene Prompt for any image tool, or configure Image AI in Settings.",
        provider = dProv,
        model = "",
        backendLabel = "",
      )
    }
    return PhotoCapability(false, "offline", "", dProv, "", "")
  }

  return PhotoCapability(false, "offline", "", "", "", "")
}

internal fun AppHostFunctions.updateBackendStatus(store: StateStore) {
  val mode = readStr(store, "backendMode", "bridge")
  val connected = readBool(store, "bridgeConnected", false)
  val agent = readStr(store, "bridgeAgent", "")
  val liveWatch = readBool(store, "bridgeLiveWatch", false)
  val url = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
  when {
    mode == "direct" -> {
      val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
      val label = providerDefaults[provider]?.label ?: "Custom"
      val ready = isDirectReady(store)
      store.setState("backendDotColor", if (ready) "#38bdf8" else "#94a3b8")
      store.setState("backendStatusLabel", if (ready) "Direct · $label" else "Direct API (setup)")
    }
    mode == "offline" -> {
      store.setState("backendDotColor", "#94a3b8")
      store.setState("backendStatusLabel", "Offline")
    }
    connected -> {
      val remote = url.isNotEmpty() && !isLoopbackUrl(url)
      val activeLabel = agent.ifEmpty { if (liveWatch) "Live Watch" else "" }
      store.setState("backendDotColor", if (activeLabel.isNotEmpty()) "#22c55e" else "#f59e0b")
      store.setState(
        "backendStatusLabel",
        if (activeLabel.isNotEmpty()) (if (remote) "Remote · $activeLabel" else "Local · $activeLabel")
        else "Bridge (no agent)",
      )
    }
    else -> {
      store.setState("backendDotColor", "#94a3b8")
      store.setState("backendStatusLabel", "Offline")
    }
  }
  val cap = resolvePhotoCapability(store)
  val hasAgent = connected && (bridgeCapabilities.contains("coding-agent") || agent.isNotEmpty() || liveWatch)
  val hasPhotoreal = connected && bridgeCapabilities.contains("photoreal")
  val hasAutoFrame = connected && bridgeCapabilities.contains("auto-frame")
  val hasCycles = connected && bridgeCapabilities.contains("cycles")
  store.setState("bridgeHasAgent", if (hasAgent) "true" else "false")
  store.setState("bridgeHasPhotoreal", if (hasPhotoreal) "true" else "false")
  store.setState("bridgeHasAutoFrame", if (hasAutoFrame) "true" else "false")
  store.setState("bridgeHasCycles", if (hasCycles) "true" else "false")
  store.setState("canRenderCycles", if (hasCycles && isBridgeProjectActive(store)) "true" else "false")
  store.setState("bridgeCyclesLabel", if (hasCycles) bridgeCyclesLabel.ifEmpty { "Blender Cycles" } else "Blender Cycles")
  store.setState("photoCanPhotoreal", if (cap.canPhotoreal) "true" else "false")
  store.setState("photoBackendLabel", cap.backendLabel)
  if (readBool(store, "photoOpen", false)) {
    syncPhotoStageLayout(store, readInt(store, "photoWidth", 0), readInt(store, "photoHeight", 0))
  }
  syncCreateMediaCapability(store)
}

internal fun AppHostFunctions.resolvePhotoOrientation(store: StateStore, override: String?): String {
  val raw = (override ?: readStr(store, "photoOrientation", "")).trim().lowercase(Locale.US)
  if (raw == "portrait" || raw == "3:4") return "portrait"
  if (raw == "landscape" || raw == "4:3") return "landscape"
  val dm = appContext.resources.displayMetrics
  val vw = if (dm.widthPixels > 0) dm.widthPixels else 390
  val vh = if (dm.heightPixels > 0) dm.heightPixels else 844
  return if (vh > vw) "portrait" else "landscape"
}

internal fun AppHostFunctions.openAutoFrameBackendModal(store: StateStore) {
  val connected = readBool(store, "bridgeConnected", false)
  val bridgeActive = isBridgeProjectActive(store)
  val tab = if (connected && bridgeActive) "bridge" else "direct"
  val notice =
    when {
      connected && bridgeActive ->
        "Auto-frame needs a vision backend. Restart your bridge with --frame-cmd, or switch to Direct API to add a key."
      connected ->
        "Auto-frame uses Direct API on local or demo scenes. Add a key below, or reopen your bridge project."
      else ->
        "Auto-frame needs a vision backend. Add a Direct API key below, or connect a bridge started with --frame-cmd."
    }
  store.setState("photoSettingsOpen", "false")
  store.setState("bridgeSetupOpen", "false")
  store.setState("backendModalTab", tab)
  store.setState("backendModalNotice", notice)
  store.setState("backendModalContext", "auto-frame")
  store.setState("backendModalOpen", "true")
  updateBackendStatus(store)
}

internal fun AppHostFunctions.performSavePhoto(store: StateStore, useReal: Boolean, bytes: ByteArray) {
  val variantTag = if (useReal) (if (readStr(store, "photoRenderSource", "") == "cycles") "cycles" else "photoreal") else "3d"
  val filename = formatPhotoFilename(readStr(store, "title", "scene"), variantTag)
  io.execute {
    runCatching {
        val savedUri = savePngToGallery(filename, bytes)
        if (savedUri == null) error("Could not save to Pictures")
        showToast(store, "Saved $filename to Photos")
      }
      .onFailure { e -> showToast(store, "Save failed: ${e.message ?: e}") }
  }
}

internal fun AppHostFunctions.performSharePhoto(store: StateStore, useReal: Boolean, bytes: ByteArray) {
  val variantTag = if (useReal) (if (readStr(store, "photoRenderSource", "") == "cycles") "cycles" else "photoreal") else "3d"
  val filename = formatPhotoFilename(readStr(store, "title", "scene"), variantTag)
  val title = readStr(store, "title", "Three-Live Studio")
  io.execute {
    runCatching {
        val shareUri = resolveShareablePhotoUri(filename, bytes) ?: error("Could not prepare share URI")
        mainHandler.post {
          runCatching {
              val send =
                Intent(Intent.ACTION_SEND).apply {
                  type = "image/png"
                  putExtra(Intent.EXTRA_STREAM, shareUri)
                  putExtra(Intent.EXTRA_SUBJECT, title)
                  addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
              val chooser =
                Intent.createChooser(send, "Share Photo").apply {
                  addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
              appContext.startActivity(chooser)
            }
            .onFailure { e -> showToast(store, "Share failed: ${e.message ?: e}") }
        }
      }
      .onFailure { e -> showToast(store, "Share failed: ${e.message ?: e}") }
  }
}

internal fun AppHostFunctions.startPhotoCapture(store: StateStore, orientationOverride: String?, openOverlay: Boolean = true) {
  if (!readBool(store, "hasModel", false)) {
    showToast(store, "Open a model before capturing a photo")
    return
  }
  val orient = resolvePhotoOrientation(store, orientationOverride)
  val targetW = if (orient == "portrait") 1440 else 1920
  val targetH = if (orient == "portrait") 1920 else 1440
  photoCaptureGen.incrementAndGet()
  photoRenderGen.incrementAndGet()
  pendingPhotoOrientation.set(orient)
  photoRealBytes.set(null)
  val nextRev = nextPhotoCaptureRev(store)
  postState(store) { s ->
    updateBackendStatus(s)
    syncPhotoStageLayout(s, targetW, targetH)
    if (openOverlay) s.setState("photoOpen", "true")
    s.setState("photoBusy", "true")
    s.setState("photoRendering", "false")
    s.setState("photoError", "")
    s.setState("photoTweak", "")
    s.setState("photoViewMode", "3d")
    s.setState("photoSplitPct", "50")
    lastCapturedFovDeg = Double.NaN
    s.setState("photoRealDataUrl", "")
    s.setState("photoRenderSource", "")
    s.setState("photoPendingSource", "")
    s.setState("photoErrorSource", "")
    s.setState("photoOrientation", orient)
    s.setState("photoWidth", targetW.toString())
    s.setState("photoHeight", targetH.toString())
    s.setState("photoCanNativeShare", "true")
    s.setState("photoCaptureOptions", "{\"scale\":2,\"maxDimension\":2048}")
    s.setState("photoCaptureRevision", nextRev.toString())
  }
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

internal fun AppHostFunctions.resolveShareablePhotoUri(filename: String, pngBytes: ByteArray): Uri? {
  val shareDir = File(appContext.cacheDir, "studio_photos").apply { mkdirs() }
  val shareFile = File(shareDir, filename)
  shareFile.writeBytes(pngBytes)
  val providerUri =
    runCatching {
        val fpClass = Class.forName("androidx.core.content.FileProvider")
        val getUri =
          fpClass.getMethod("getUriForFile", Context::class.java, String::class.java, File::class.java)
        getUri.invoke(null, appContext, "${appContext.packageName}.fileprovider", shareFile) as? Uri
      }
      .getOrNull()
  if (providerUri != null) return providerUri
  return savePngToGallery(filename, pngBytes)
}
