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

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Looper
import android.util.Base64
import com.google.aetherux.render.AetherBlobRegistry
import com.google.aetherux.render.StateStore
import java.io.File
import java.net.URL
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import org.json.JSONArray
import org.json.JSONObject

@Volatile internal var lastViewerExposure: JSONObject? = null

internal fun AppHostFunctions.postState(store: StateStore, block: (StateStore) -> Unit) {
  if (Looper.myLooper() == Looper.getMainLooper()) block(store)
  else mainHandler.post { block(store) }
}

internal fun AppHostFunctions.readStr(store: StateStore, key: String, fallback: String): String =
  store.getState(key) ?: fallback

internal fun AppHostFunctions.readBool(store: StateStore, key: String, fallback: Boolean): Boolean =
  when (store.getState(key)?.lowercase(Locale.ROOT)) {
    "true", "1" -> true
    "false", "0" -> false
    else -> fallback
  }

internal fun AppHostFunctions.readInt(store: StateStore, key: String, fallback: Int): Int =
  store.getState(key)?.toIntOrNull() ?: fallback

internal fun AppHostFunctions.parseStringArray(raw: String?): List<String> {
  if (raw.isNullOrBlank()) return emptyList()
  return runCatching {
      val arr = JSONArray(raw)
      (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotEmpty() } }
    }
    .getOrDefault(emptyList())
}

internal fun toastDurationMs(msg: String): Long {
  val trimmed = msg.trim()
  if (trimmed.isEmpty()) return 0L
  val words = trimmed.split(Regex("\\s+")).size
  return (2200L + words * 380L).coerceIn(3600L, 10000L)
}

internal fun AppHostFunctions.showToast(store: StateStore, msg: String) {
  mainHandler.post {
    toastRunnable?.let { mainHandler.removeCallbacks(it) }
    toastRunnable = null
    store.setState("toastMessage", msg)
    if (msg.isNotEmpty()) {
      val r = Runnable {
        toastRunnable = null
        if (readStr(store, "toastMessage", "") == msg) {
          store.setState("toastMessage", "")
        }
      }
      toastRunnable = r
      mainHandler.postDelayed(r, toastDurationMs(msg))
    }
  }
}

internal fun AppHostFunctions.isLoopbackUrl(raw: String): Boolean =
  runCatching {
      val h = URL(raw).host.lowercase(Locale.ROOT)
      h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "[::1]" || h.endsWith(".localhost")
    }
    .getOrDefault(false)

internal fun AppHostFunctions.isShareableRemoteModelUrl(raw: String): Boolean =
  runCatching {
      val u = URL(raw.trim())
      u.protocol.equals("https", ignoreCase = true) && !isLoopbackUrl(u.toString())
    }
    .getOrDefault(false)

internal fun AppHostFunctions.isBridgeProjectActive(store: StateStore): Boolean =
  readBool(store, "bridgeConnected", false) &&
    readStr(store, "activeDemoId", "").isBlank() &&
    !localOverrideSession.get()

internal fun AppHostFunctions.applySelection(store: StateStore, selections: JSONArray) {
  val names = mutableListOf<String>()
  for (i in 0 until selections.length()) {
    val m = selections.optJSONObject(i)?.optString("mesh")?.take(200) ?: continue
    if (m.isNotEmpty() && m !in names) names.add(m)
    if (names.size >= MAX_SELECTED_MESHES) break
  }
  val encoded =
    when {
      names.isEmpty() -> ""
      names.size == 1 && !names[0].trimStart().startsWith("[") -> names[0]
      else -> JSONArray(names).toString()
    }
  postState(store) {
    it.setState("selections", selections.toString())
    it.setState("selectedMeshes", encoded)
  }
  emitHostEvent(JSONObject().put("type", "syncBridgeContext"), store)
}

internal fun AppHostFunctions.applyLayerState(
  s: StateStore,
  layers: List<String>,
  hidden: List<String>,
  solo: String,
  filter: String,
) {
  val list = layers.filter { it.isNotEmpty() }
  val layerSet = list.toSet()
  val cleanHidden = LinkedHashSet<String>()
  for (h in hidden) if (h in layerSet) cleanHidden.add(h)
  val hiddenList = cleanHidden.toList()
  val cleanSolo = if (solo in layerSet) solo else ""
  val visibleCount = if (cleanSolo.isNotEmpty()) 1 else max(0, list.size - hiddenList.size)
  val hiddenCount = max(0, list.size - visibleCount)
  val hiddenSet = hiddenList.toSet()
  val q = filter.trim().lowercase(Locale.ROOT)
  val rows = JSONArray()
  for (name in list) {
    if (q.isNotEmpty() && !name.lowercase(Locale.ROOT).contains(q)) continue
    val isHidden = if (cleanSolo.isNotEmpty()) cleanSolo != name else name in hiddenSet
    rows.put(JSONObject().put("name", name).put("hidden", isHidden).put("solo", cleanSolo == name))
  }
  s.setState("layerNames", JSONArray(list).toString())
  s.setState("hiddenLayerList", JSONArray(hiddenList).toString())
  s.setState("hiddenLayersStr", hiddenList.joinToString(","))
  s.setState("soloLayer", cleanSolo)
  s.setState("layerFilter", filter)
  s.setState("visibleLayerCount", visibleCount.toString())
  s.setState("hiddenLayerCount", hiddenCount.toString())
  s.setState("layerRows", rows.toString())
  if (list.isEmpty()) s.setState("layersOpen", "false")
}

internal fun AppHostFunctions.formatBytes(bytes: Long): String =
  when {
    bytes < 1024L -> "$bytes B"
    bytes < 1024L * 1024L -> String.format(Locale.ROOT, "%.1f KB", bytes / 1024.0)
    else -> String.format(Locale.ROOT, "%.2f MB", bytes / (1024.0 * 1024.0))
  }

internal fun AppHostFunctions.applyViewerAmbientOcclusion(s: StateStore, viewer: JSONObject?) {
  val rawMode = viewer?.optString("ambientOcclusion", "")?.trim()?.lowercase(Locale.ROOT) ?: ""
  val mode =
    if (rawMode == "gtao" || rawMode == "bake" || rawMode == "auto" || rawMode == "off") rawMode else "off"
  val rawInt = viewer?.opt("ambientOcclusionIntensity")
  val intVal =
    when (rawInt) {
      is Number -> rawInt.toDouble()
      is String -> rawInt.trim().toDoubleOrNull()
      else -> null
    }?.takeIf { it.isFinite() }
  val intensity = intVal?.let { max(0.0, min(2.0, it)).toString() } ?: ""
  val rawRad = viewer?.opt("ambientOcclusionRadius")
  val radVal =
    when (rawRad) {
      is Number -> rawRad.toDouble()
      is String -> {
        val t = rawRad.trim().lowercase(Locale.ROOT)
        if (t.isEmpty() || t == "auto") null else t.removeSuffix("m").toDoubleOrNull()
      }
      else -> null
    }?.takeIf { it.isFinite() && it > 0.0 }
  val radius = radVal?.let { max(0.05, min(10.0, it)).toString() } ?: ""
  val rawQ = viewer?.optString("ambientOcclusionQuality", "")?.trim()?.lowercase(Locale.ROOT) ?: ""
  val quality = if (rawQ == "low" || rawQ == "medium" || rawQ == "high") rawQ else "auto"
  s.setState("viewAmbientOcclusion", mode)
  s.setState("viewAmbientOcclusionIntensity", intensity)
  s.setState("viewAmbientOcclusionRadius", radius)
  s.setState("viewAmbientOcclusionQuality", quality)
}

internal fun AppHostFunctions.parsePositiveDecimalBound(raw: Any?): Double? =
  when (raw) {
    is Number -> raw.toDouble().takeIf { it.isFinite() && it > 0.0 }
    is String -> {
      val s = raw.trim()
      if (!Regex("^(?:\\d+(?:\\.\\d*)?|\\.\\d+)$").matches(s)) null
      else s.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
    }
    else -> null
  }

internal fun AppHostFunctions.applyViewerExposure(s: StateStore, viewer: JSONObject?) {
  if (viewer == null) {
    lastViewerExposure = null
    return
  }
  val snap = JSONObject()
  if (viewer.has("exposure") && !viewer.isNull("exposure")) {
    when (val ev = viewer.opt("exposure")) {
      is String -> if (ev.trim().equals("auto", ignoreCase = true)) {
        snap.put("exposure", "auto")
        s.setState("viewExposureAuto", "true")
        s.setState("viewExposureAttr", "auto")
        s.setState("viewExposureLabel", "Auto")
      }
      is Number -> ev.toDouble().takeIf { it.isFinite() }?.let { exp ->
        val clamped = max(0.0, exp)
        snap.put("exposure", clamped)
        s.setState("viewExposureAuto", "false")
        s.setState("viewExposure", clamped.toString())
        s.setState("viewExposureAttr", clamped.toString())
        s.setState("viewExposureLabel", String.format(Locale.ROOT, "%.2f", clamped))
      }
    }
  }
  for ((k, stateKey) in listOf(
    "exposureMin" to "viewExposureMin",
    "exposureMax" to "viewExposureMax",
    "exposureSpeed" to "viewExposureSpeed",
  )) {
    val bv = if (viewer.has(k) && !viewer.isNull(k)) parsePositiveDecimalBound(viewer.opt(k)) else null
    if (bv != null) {
      snap.put(k, bv)
      s.setState(stateKey, bv.toString())
    } else {
      s.setState(stateKey, "")
    }
  }
  lastViewerExposure = if (snap.length() > 0) snap else null
}

internal fun AppHostFunctions.resetViewState(s: StateStore) {
  lastViewerExposure = null
  lastViewerSolar = null
  s.setState("autoRotate", "false")
  s.setState("viewAmbientOcclusion", "off")
  s.setState("viewAmbientOcclusionIntensity", "")
  s.setState("viewAmbientOcclusionRadius", "")
  s.setState("viewAmbientOcclusionQuality", "auto")
  s.setState("viewBloomThreshold", "")
  s.setState("viewBloomRadius", "")
  s.setState("viewDaylightLamps", "")
  s.setState("viewShadowMaps", "")
  s.setState("viewShadowMapSize", "")
  s.setState("viewMaxActiveLocalLights", "")
  s.setState("viewMaxLocalShadowLights", "")
  s.setState("viewExposure", "1.0")
  s.setState("viewExposureAuto", "false")
  s.setState("viewExposureAttr", "1.0")
  s.setState("viewExposureLabel", "1.00")
  s.setState("viewExposureMin", "")
  s.setState("viewExposureMax", "")
  s.setState("viewExposureSpeed", "")
  s.setState("viewToneMapping", "neutral")
  s.setState("viewEnvironmentImage", "")
  s.setState("viewBloom", "0")
  s.setState("viewBloomLabel", "0.00")
  s.setState("explode", "0")
  s.setState("explodeLabel", "0%")
  s.setState("sectionAxis", "none")
  s.setState("sectionOffset", "0.5")
  s.setState("sectionOffsetLabel", "50%")
  s.setState("sectionFlipped", "false")
  s.setState("sectionCap", "solid")
  s.setState("sectionPlane", "none")
  s.setState("spatialMeasure", "none")
  s.setState("measureReadout", "")
  s.setState("xrDepth", "none")
  s.setState("xrHands", "none")
}

internal fun AppHostFunctions.clearCameraState(s: StateStore) {
  lastCameraTarget = ""
  sceneDefaultTarget = ""
  lastWalkPitchDeg = Double.NaN
  s.setState("defaultCameraOrbit", "")
  s.setState("defaultCameraTarget", "")
  s.setState("defaultMinFieldOfView", "")
  s.setState("defaultMaxFieldOfView", "")
  s.setState("defaultFieldOfView", "")
  s.setState("pinnedCameraOrbit", "")
  s.setState("pinnedCameraTarget", "")
  s.setState("minFieldOfView", "")
  s.setState("maxFieldOfView", "")
  s.setState("fieldOfView", "")
  s.setState("minCameraOrbit", "")
  s.setState("maxCameraOrbit", "")
}

internal fun AppHostFunctions.shareTextScript(
  store: StateStore,
  code: String,
  filename: String,
  mimeType: String = "text/javascript",
) {
  runCatching {
      val shareDir = File(appContext.cacheDir, "studio_scripts").apply { mkdirs() }
      val shareFile = File(shareDir, filename)
      shareFile.writeBytes(code.toByteArray(StandardCharsets.UTF_8))
      val shareUri =
        runCatching {
            val fpClass = Class.forName("androidx.core.content.FileProvider")
            val getUri =
              fpClass.getMethod("getUriForFile", Context::class.java, String::class.java, File::class.java)
            getUri.invoke(null, appContext, "${appContext.packageName}.fileprovider", shareFile) as? Uri
          }
          .getOrNull()
      mainHandler.post {
        val send =
          if (shareUri != null) {
            Intent(Intent.ACTION_SEND).apply {
              type = mimeType.ifBlank { "text/javascript" }
              putExtra(Intent.EXTRA_STREAM, shareUri)
              putExtra(Intent.EXTRA_SUBJECT, filename)
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
          } else {
            Intent(Intent.ACTION_SEND).apply {
              type = "text/plain"
              putExtra(Intent.EXTRA_SUBJECT, filename)
              putExtra(Intent.EXTRA_TEXT, code)
            }
          }
        val chooser = Intent.createChooser(send, "Export $filename").apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        appContext.startActivity(chooser)
      }
    }
    .onFailure {
      mainHandler.post {
        val cm = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        if (cm != null) {
          cm.setPrimaryClip(ClipData.newPlainText("Three-Live Studio", code))
          showToast(store, "Copied $filename to clipboard")
        } else {
          showToast(store, "Clipboard unavailable")
        }
      }
    }
}

private val SIMPLE_MIME_RE = Regex("^[a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*$")

internal fun sanitizeSaveFilename(raw: String, fallback: String = "scene.js"): String {
  val leaf = raw.replace('\\', '/').substringAfterLast('/')
  val sb = StringBuilder(leaf.length)
  for (ch in leaf) {
    val code = ch.code
    if (code < 0x20 || code == 0x7f) continue
    sb.append(if (ch == ':') '_' else ch)
  }
  val cleaned = sb.toString().trimStart { it == '.' || it.isWhitespace() }.trimEnd()
  if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") return fallback
  if (cleaned.length <= 128) return cleaned
  val dot = cleaned.lastIndexOf('.')
  if (dot > 0 && cleaned.length - dot <= 16) {
    val ext = cleaned.substring(dot)
    return cleaned.substring(0, 128 - ext.length) + ext
  }
  return cleaned.substring(0, 128)
}

internal fun sanitizeSaveMimeType(raw: String, fallback: String = "text/javascript"): String {
  val base = raw.substringBefore(';').trim().lowercase(Locale.ROOT)
  return if (SIMPLE_MIME_RE.matches(base)) base else fallback
}

internal fun decodeLegacyB64Payload(raw: String, maxBytes: Int): JSONObject {
  if (raw.isEmpty()) return JSONObject().put("code", "")
  if (raw.length % 4 == 1 || !raw.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it == '-' || it == '_' }) {
    return JSONObject().put("error", "Invalid base64url link.")
  }
  if ((raw.length * 3) / 4 > maxBytes) return JSONObject().put("error", "Scene exceeds 128 KB.")
  return runCatching {
      val bytes = Base64.decode(raw, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
      val dec =
        StandardCharsets.UTF_8.newDecoder()
          .onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT)
      JSONObject().put("code", dec.decode(ByteBuffer.wrap(bytes)).toString())
    }
    .getOrElse { JSONObject().put("error", "Invalid UTF-8 in shared link.") }
}

internal fun encodePathSegment(seg: String): String =
  URLEncoder.encode(seg, "UTF-8").replace("+", "%20")

internal fun demoCameraJson(d: DemoScene): JSONObject? {
  if (d.cameraOrbit.isEmpty() && d.cameraTarget.isEmpty()) return null
  return JSONObject().apply {
    if (d.cameraOrbit.isNotEmpty()) put("orbit", d.cameraOrbit)
    if (d.cameraTarget.isNotEmpty()) put("target", d.cameraTarget)
  }
}

internal fun serializeDemosMeta(demos: List<DemoScene>): JSONArray {
  val arr = JSONArray()
  for (d in demos) {
    val obj =
      JSONObject()
        .put("id", d.id)
        .put("file", d.file)
        .put("thumb", d.thumb)
        .put("tag", d.tag)
        .put("name", d.name)
        .put("description", d.description)
        .put("aliases", JSONArray(d.aliases))
        .put("featured", d.featured)
    if (d.recording.isNotEmpty()) obj.put("recording", d.recording)
    demoCameraJson(d)?.let { obj.put("camera", it) }
    arr.put(obj)
  }
  return arr
}

internal fun AppHostFunctions.resolveDemoGlbPayload(store: StateStore, preset: DemoScene): JSONObject {
  val safeFile = sanitizeSaveFilename(preset.file, "model.glb")
  val localUri =
    runCatching {
        val dir = File(appContext.cacheDir, "studio_demos").apply { mkdirs() }
        val dst = File(dir, safeFile)
        val tmp = File.createTempFile("demo_", ".tmp", dir)
        try {
          appContext.assets.open("scenes/${preset.file}").use { inp ->
            tmp.outputStream().use { out -> inp.copyTo(out) }
          }
          if (tmp.length() <= 0L) {
            tmp.delete()
            null
          } else if (tmp.renameTo(dst) || (dst.delete() && tmp.renameTo(dst))) {
            Uri.fromFile(dst).toString()
          } else {
            tmp.delete()
            null
          }
        } catch (t: Throwable) {
          tmp.delete()
          throw t
        }
      }
      .getOrNull()
  val uri = localUri ?: (PUBLIC_SCENES_BASE_URL + encodePathSegment(preset.file))
  val out = JSONObject().put("kind", "glb").put("uri", uri)
  if (preset.recording.isNotEmpty()) {
    val blobId =
      runCatching {
          val bytes = appContext.assets.open("scenes/${preset.recording}").use { it.readBytes() }
          if (bytes.isEmpty()) null
          else AetherBlobRegistry.register(store, bytes, "application/octet-stream", preset.recording, appContext, TRUSTED_OWNER).blobId
        }
        .getOrNull()
    if (blobId != null) out.put("recordingBlobId", blobId)
    else out.put("recordingUrl", PUBLIC_SCENES_BASE_URL + encodePathSegment(preset.recording))
  }
  return out
}
