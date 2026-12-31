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
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import com.google.aetherux.render.AetherBlobRegistry
import com.google.aetherux.render.AndroidKeystoreSecureStorageBackend
import com.google.aetherux.render.BlobOwner
import com.google.aetherux.render.HostFunctionRegistry
import com.google.aetherux.render.SecureStorageBackend
import com.google.aetherux.render.SecureStorageEntry
import com.google.aetherux.render.SecureStorageRegistry
import com.google.aetherux.render.StateStore
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.charset.StandardCharsets
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

private const val MAX_JSON_BLOB_BYTES = 32 * 1024 * 1024
private const val MAX_ERROR_BLOB_BYTES = 4 * 1024 * 1024
private const val MAX_DECODED_IMAGE_BYTES = 24 * 1024 * 1024
private const val MAX_RESIZE_EDGE = 8192
private const val MAX_DECODE_DIM = 16384
private const val MAX_DECODE_PIXELS = 100_000_000L
private val SECRET_KEY_RE = Regex("^[A-Za-z0-9._-]{1,64}$")
private val PRINTABLE_ASCII_RE = Regex("^[\\x20-\\x7e]{1,16384}$")
private val ALLOWED_HOST_RE = Regex("^[a-z0-9.-]+$")
private val PORT_RE = Regex("^[0-9]{1,5}$")
private val SAFE_IMAGE_MIMES = setOf("image/png", "image/jpeg", "image/webp", "image/gif", "image/avif")
private val DIRECT_REBIND_DEFAULTS =
  mapOf(
    "studio.direct.gemini" to "generativelanguage.googleapis.com",
    "studio.direct.openai" to "api.openai.com",
    "studio.direct.anthropic" to "api.anthropic.com",
  )
internal val TRUSTED_OWNER = BlobOwner(isTrusted = true, isMcpGuest = false, sessionOrigin = null)

private val secureBackendLock = Any()
private var cachedSecureBackend: AndroidKeystoreSecureStorageBackend? = null

internal fun AppHostFunctions.resolveStudioSecureBackend(): SecureStorageBackend {
  SecureStorageRegistry.backend?.let { return it }
  synchronized(secureBackendLock) {
    SecureStorageRegistry.backend?.let { return it }
    return cachedSecureBackend ?: AndroidKeystoreSecureStorageBackend(appContext).also { cachedSecureBackend = it }
  }
}

internal fun AppHostFunctions.studioSecureNamespace(): String {
  val pkg = appContext.packageName.ifEmpty { "default" }
  return "${pkg.toByteArray(StandardCharsets.UTF_8).size}:$pkg:h:"
}

private fun normalizeAllowedHost(raw: String): String? {
  val trimmed = raw.trim()
  if (trimmed.isEmpty()) return null
  for (ch in trimmed) {
    if (ch.code < 0x20 || ch.code >= 0x7f) return null
  }
  val s = trimmed.lowercase(Locale.ROOT)
  if (s.toByteArray(StandardCharsets.UTF_8).size > 253) return null
  if (s == "[::1]" || s == "::1") return "::1"
  if (s.startsWith('[') || s.endsWith(']') || s.contains(':')) return null
  if (s.startsWith('.') || s.endsWith('.') || s.contains("..")) return null
  if (!ALLOWED_HOST_RE.matches(s)) return null
  return s
}

private fun sanitizeHostList(arr: JSONArray?): List<String> {
  if (arr == null) return emptyList()
  val out = mutableListOf<String>()
  val seen = hashSetOf<String>()
  for (i in 0 until arr.length()) {
    if (out.size >= 32) break
    val raw = arr.opt(i) as? String ?: continue
    val h = normalizeAllowedHost(raw) ?: continue
    if (!seen.add(h)) continue
    out.add(h)
  }
  return out
}

private fun deriveRebindAllowedHost(secretKey: String, rawEndpoint: String): String? {
  val defaultHost = DIRECT_REBIND_DEFAULTS[secretKey] ?: return null
  for (ch in rawEndpoint) {
    if (ch.code < 0x20 || ch.code == 0x7f || ch == '\\') return null
  }
  val ep = rawEndpoint.trim()
  if (ep.isEmpty()) return defaultHost
  if (ep.length > 4096) return null
  for (ch in ep) {
    if (ch.code <= 0x20) return null
  }
  val lower = ep.lowercase(Locale.ROOT)
  val (scheme, rest) =
    when {
      lower.startsWith("https://") -> "https:" to ep.substring(8)
      lower.startsWith("http://") -> "http:" to ep.substring(7)
      else -> return null
    }
  val cut = rest.indexOfAny(charArrayOf('/', '?', '#'))
  val authority = if (cut >= 0) rest.substring(0, cut) else rest
  if (authority.isEmpty() || authority.contains('@')) return null
  val hostPart: String
  val hasPort: Boolean
  val portPart: String
  if (authority.startsWith('[')) {
    val end = authority.indexOf(']')
    if (end <= 1) return null
    hostPart = authority.substring(0, end + 1)
    val tail = authority.substring(end + 1)
    if (tail.isEmpty()) {
      hasPort = false
      portPart = ""
    } else if (tail.startsWith(':')) {
      hasPort = true
      portPart = tail.substring(1)
    } else {
      return null
    }
  } else {
    val firstColon = authority.indexOf(':')
    if (firstColon >= 0) {
      if (authority.indexOf(':', firstColon + 1) >= 0) return null
      hostPart = authority.substring(0, firstColon)
      hasPort = true
      portPart = authority.substring(firstColon + 1)
    } else {
      hostPart = authority
      hasPort = false
      portPart = ""
    }
  }
  if (hasPort) {
    if (portPart.isEmpty() || !PORT_RE.matches(portPart)) return null
    val p = portPart.toIntOrNull() ?: return null
    if (p !in 1..65535) return null
  }
  val host = normalizeAllowedHost(hostPart) ?: return null
  if (scheme == "http:" && host != "127.0.0.1" && host != "localhost" && host != "::1") return null
  return host
}

private fun extractByDotPath(root: Any?, path: String): Any? {
  var cur: Any? = root
  for (part in path.split('.')) {
    if (part.isEmpty()) continue
    cur =
      when (cur) {
        is JSONObject -> if (cur.has(part) && !cur.isNull(part)) cur.opt(part) else null
        is JSONArray -> part.toIntOrNull()?.let { idx -> if (idx in 0 until cur.length()) cur.opt(idx) else null }
        else -> null
      }
    if (cur == null) return null
  }
  return cur
}

private fun extractJsonError(obj: JSONObject?): String {
  if (obj == null) return ""
  val err = obj.opt("error")
  if (err is JSONObject) return err.optString("message", "")
  if (err is String) return err
  return ""
}

private fun estimateBase64Bytes(clean: String): Long {
  val len = clean.length.toLong()
  if (len == 0L) return 0L
  val pad =
    when {
      clean.endsWith("==") -> 2L
      clean.endsWith("=") -> 1L
      else -> 0L
    }
  return (len * 3L) / 4L - pad
}

private fun AppHostFunctions.saveBinaryBlobFile(
  store: StateStore,
  filename: String,
  mimeType: String,
  bytes: ByteArray,
  toastPrefix: String,
) {
  runCatching {
      val baseMime = mimeType.substringBefore(';').trim().lowercase(Locale.ROOT)
      if (baseMime.startsWith("image/")) {
        val uri = savePngToGallery(filename, bytes) ?: error("Could not save to Pictures")
        if (uri.toString().isNotEmpty()) {
          showToast(store, "${toastPrefix}$filename to Photos")
        }
        return
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val resolver = appContext.contentResolver
        val values =
          ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, filename)
            put(MediaStore.Downloads.MIME_TYPE, baseMime.ifEmpty { "application/octet-stream" })
            put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Three-Live Studio")
            put(MediaStore.Downloads.IS_PENDING, 1)
          }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        if (uri != null) {
          try {
            resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: error("Unable to open output stream")
            val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
            resolver.update(uri, done, null, null)
            showToast(store, "${toastPrefix}$filename to Downloads")
            return
          } catch (e: Throwable) {
            runCatching { resolver.delete(uri, null, null) }
            throw e
          }
        }
      }
      val shareDir = File(appContext.cacheDir, "studio_exports").apply { mkdirs() }
      val outFile = File(shareDir, filename)
      outFile.writeBytes(bytes)
      val shareUri =
        runCatching {
            val fpClass = Class.forName("androidx.core.content.FileProvider")
            val getUri =
              fpClass.getMethod("getUriForFile", Context::class.java, String::class.java, File::class.java)
            getUri.invoke(null, appContext, "${appContext.packageName}.fileprovider", outFile) as? Uri
          }
          .getOrNull()
      if (shareUri != null) {
        mainHandler.post {
          val send =
            Intent(Intent.ACTION_SEND).apply {
              type = baseMime.ifEmpty { "application/octet-stream" }
              putExtra(Intent.EXTRA_STREAM, shareUri)
              putExtra(Intent.EXTRA_SUBJECT, filename)
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
          val chooser =
            Intent.createChooser(send, "Export $filename").apply {
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
          appContext.startActivity(chooser)
        }
      } else {
        showToast(store, "${toastPrefix}$filename")
      }
    }
    .onFailure { e -> showToast(store, "Save failed: ${e.message ?: e}") }
}

internal fun AppHostFunctions.registerMediaPrimitives() {
  HostFunctionRegistry.registerAsync("studio.host.keys.migrateLegacy") { call, cb ->
    val args = parseCallArgs(call)
    io.execute {
      val backend = runCatching { resolveStudioSecureBackend() }.getOrNull()
      if (backend == null) {
        completeJson(cb, JSONObject().put("ok", false))
        return@execute
      }
      val ns = studioSecureNamespace()
      val op = args.optString("op", "migrate")
      if (op == "rebind") {
        val key = args.optString("secretKey", "")
        val endpoint = if (args.has("endpoint") && !args.isNull("endpoint")) args.optString("endpoint", "") else ""
        val host = deriveRebindAllowedHost(key, endpoint)
        if (host == null) {
          completeJson(cb, JSONObject().put("ok", false).put("error", "Invalid secret key or endpoint"))
          return@execute
        }
        val ok =
          runCatching {
              val existing = backend.get(ns, key) ?: return@runCatching false
              if (existing.value.isEmpty()) return@runCatching false
              backend.set(ns, key, SecureStorageEntry(existing.value, listOf(host)))
              true
            }
            .getOrDefault(false)
        completeJson(
          cb,
          if (ok) JSONObject().put("ok", true)
          else JSONObject().put("ok", false).put("error", "No stored key to rebind"),
        )
        return@execute
      }
      val migrated = JSONArray()
      fun tryMigrate(legacyPref: String, secretKey: String, rawHosts: JSONArray?) {
        if (!SECRET_KEY_RE.matches(secretKey)) return
        val legacyVal = (prefs.getString(legacyPref, "") ?: "").trim()
        if (legacyVal.isEmpty()) return
        val existing = runCatching { backend.get(ns, secretKey) }.getOrNull()
        if (existing != null && existing.value.isNotEmpty()) {
          prefs.edit().remove(legacyPref).apply()
          return
        }
        val hosts = sanitizeHostList(rawHosts)
        if (hosts.isEmpty() || !PRINTABLE_ASCII_RE.matches(legacyVal)) return
        val saved =
          runCatching {
              backend.set(ns, secretKey, SecureStorageEntry(legacyVal, hosts))
              true
            }
            .getOrDefault(false)
        if (saved) {
          prefs.edit().remove(legacyPref).apply()
          migrated.put(legacyPref)
        }
      }
      tryMigrate("directApiKey", args.optString("directSecretKey", ""), args.optJSONArray("directAllowedHosts"))
      tryMigrate("photoApiKey", args.optString("photoSecretKey", ""), args.optJSONArray("photoAllowedHosts"))
      completeJson(cb, JSONObject().put("ok", true).put("migrated", migrated))
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.image.prepare") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("error", "No active StateStore"))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    val op = args.optString("op", "")
    val blobId = args.optString("blobId", "").trim()
    if (blobId.isEmpty()) {
      completeJson(cb, JSONObject().put("error", "Missing blobId"))
      return@registerAsync
    }
    io.execute {
      val stat = AetherBlobRegistry.stat(store, blobId, TRUSTED_OWNER)
      if (stat == null) {
        completeJson(cb, JSONObject().put("error", "Blob not found"))
        return@execute
      }
      when (op) {
        "readErrorText" -> {
          if (stat.byteLength > MAX_ERROR_BLOB_BYTES.toLong()) {
            completeJson(cb, JSONObject().put("ok", false).put("error", "Error response exceeds 4 MB limit").put("text", ""))
            return@execute
          }
          val maxBytes = args.optInt("maxBytes", 4096).coerceIn(256, 16384)
          val bytes = AetherBlobRegistry.read(store, blobId, TRUSTED_OWNER) ?: ByteArray(0)
          val sliceLen = minOf(bytes.size, maxBytes)
          val text = String(bytes, 0, sliceLen, StandardCharsets.UTF_8)
          completeJson(cb, JSONObject().put("text", text.take(maxBytes)))
        }
        "extractJsonBase64" -> {
          if (stat.byteLength > MAX_JSON_BLOB_BYTES.toLong()) {
            completeJson(cb, JSONObject().put("error", "Response exceeds 32 MB limit"))
            return@execute
          }
          val bytes = AetherBlobRegistry.read(store, blobId, TRUSTED_OWNER)
          if (bytes == null || bytes.size > MAX_JSON_BLOB_BYTES) {
            completeJson(cb, JSONObject().put("error", "Response exceeds 32 MB limit"))
            return@execute
          }
          val parsed = runCatching { JSONObject(String(bytes, StandardCharsets.UTF_8)) }.getOrNull()
          if (parsed == null) {
            completeJson(cb, JSONObject().put("error", "Invalid JSON response"))
            return@execute
          }
          val path = args.optString("path", "")
          val rawFallback = sanitizeSaveMimeType(args.optString("fallbackMime", "image/png"), "image/png").substringBefore(';')
          val fallbackMime = if (rawFallback in SAFE_IMAGE_MIMES) rawFallback else "image/png"
          var b64 = ""
          var mime = fallbackMime
          when (path) {
            "geminiInlineData" -> {
              val cands = parsed.optJSONArray("candidates")
              if (cands != null) {
                outer@ for (i in 0 until cands.length()) {
                  val parts = cands.optJSONObject(i)?.optJSONObject("content")?.optJSONArray("parts") ?: continue
                  for (j in 0 until parts.length()) {
                    val p = parts.optJSONObject(j) ?: continue
                    val inline = p.optJSONObject("inlineData") ?: p.optJSONObject("inline_data") ?: continue
                    val d = inline.optString("data", "")
                    if (d.isNotEmpty()) {
                      b64 = d
                      val m = inline.optString("mimeType", inline.optString("mime_type", ""))
                      if (m.isNotEmpty()) mime = sanitizeSaveMimeType(m, fallbackMime).substringBefore(';')
                      break@outer
                    }
                  }
                }
              }
            }
            "openaiImage" -> {
              val item = parsed.optJSONArray("data")?.optJSONObject(0)
              val b = item?.optString("b64_json", "").orEmpty()
              val u = item?.optString("url", "").orEmpty()
              if (b.isNotEmpty()) {
                b64 = b
              } else if (u.isNotEmpty()) {
                completeJson(cb, JSONObject().put("url", u))
                return@execute
              }
            }
            else -> {
              if (path.isNotEmpty()) {
                (extractByDotPath(parsed, path) as? String)?.let { if (it.isNotEmpty()) b64 = it }
              }
              val mf = args.optString("mimeField", "")
              if (mf.isNotEmpty()) {
                (extractByDotPath(parsed, mf) as? String)?.trim()?.takeIf { it.isNotEmpty() }?.let {
                  mime = sanitizeSaveMimeType(it, fallbackMime).substringBefore(';')
                }
              }
            }
          }
          if (b64.isEmpty()) {
            completeJson(cb, JSONObject().put("error", extractJsonError(parsed).ifEmpty { "Response contained no image data" }))
            return@execute
          }
          if (mime !in SAFE_IMAGE_MIMES) {
            completeJson(cb, JSONObject().put("ok", false).put("error", "Unsupported image MIME type: $mime"))
            return@execute
          }
          val comma = if (b64.startsWith("data:")) b64.indexOf(',') else -1
          val clean = (if (comma >= 0) b64.substring(comma + 1) else b64).trim()
          if (estimateBase64Bytes(clean) > MAX_DECODED_IMAGE_BYTES.toLong()) {
            completeJson(cb, JSONObject().put("error", "Decoded image exceeds 24 MB limit"))
            return@execute
          }
          val decoded = runCatching { Base64.decode(clean, Base64.DEFAULT) }.getOrNull()
          if (decoded == null) {
            completeJson(cb, JSONObject().put("error", "Invalid base64 image payload"))
            return@execute
          }
          if (decoded.size > MAX_DECODED_IMAGE_BYTES) {
            completeJson(cb, JSONObject().put("error", "Decoded image exceeds 24 MB limit"))
            return@execute
          }
          val safeName = sanitizeSaveFilename(args.optString("name", "image.png"), "image.png")
          val handle = runCatching { AetherBlobRegistry.register(store, decoded, mime, safeName, appContext, TRUSTED_OWNER) }.getOrNull()
          if (handle == null) {
            completeJson(cb, JSONObject().put("error", "Failed to register decoded image blob"))
            return@execute
          }
          completeJson(
            cb,
            JSONObject()
              .put("blobId", handle.blobId)
              .put("mimeType", handle.mimeType)
              .put("byteLength", handle.byteLength),
          )
        }
        "resize" -> {
          if (stat.byteLength > MAX_JSON_BLOB_BYTES.toLong()) {
            completeJson(cb, JSONObject().put("ok", false).put("error", "Image exceeds 32 MB limit"))
            return@execute
          }
          var maxEdge = 0
          if (args.has("maxEdge") && !args.isNull("maxEdge")) {
            val rawEdge: Any? = args.opt("maxEdge")
            if (rawEdge != null && rawEdge != "") {
              val parsedEdge: Double =
                if (rawEdge is Boolean) Double.NaN
                else if (rawEdge is Number) rawEdge.toDouble()
                else if (rawEdge is String) rawEdge.trim().toDoubleOrNull() ?: Double.NaN
                else Double.NaN
              if (!parsedEdge.isFinite() || parsedEdge < 1.0 || parsedEdge > MAX_RESIZE_EDGE.toDouble()) {
                completeJson(cb, JSONObject().put("ok", false).put("error", "maxEdge must be between 1 and 8192"))
                return@execute
              }
              maxEdge = parsedEdge.roundToInt()
            }
          }
          val rawBytes = AetherBlobRegistry.read(store, blobId, TRUSTED_OWNER)
          if (rawBytes == null || rawBytes.isEmpty()) {
            completeJson(cb, JSONObject().put("ok", false).put("error", "Blob not found"))
            return@execute
          }
          if (rawBytes.size > MAX_JSON_BLOB_BYTES) {
            completeJson(cb, JSONObject().put("ok", false).put("error", "Image exceeds 32 MB limit"))
            return@execute
          }
          val targetMime = sanitizeSaveMimeType(args.optString("mimeType", "image/png"), "image/png").substringBefore(';')
          val quality = (args.optDouble("quality", 0.92).coerceIn(0.1, 1.0) * 100.0).roundToInt()
          val aspect = if (args.has("aspectRatio") && !args.isNull("aspectRatio")) args.optDouble("aspectRatio", 0.0) else 0.0
          val safeName = sanitizeSaveFilename(args.optString("name", "photo.png"), "photo.png")
          runCatching {
              val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
              BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, bounds)
              if (
                bounds.outWidth <= 0 ||
                  bounds.outHeight <= 0 ||
                  bounds.outWidth > MAX_DECODE_DIM ||
                  bounds.outHeight > MAX_DECODE_DIM ||
                  bounds.outWidth.toLong() * bounds.outHeight.toLong() > MAX_DECODE_PIXELS
              ) {
                error("Unsupported image dimensions")
              }
              var decoded: Bitmap? = null
              var cropped: Bitmap? = null
              var scaled: Bitmap? = null
              try {
                decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size) ?: error("Could not decode image")
                if (decoded.width <= 0 || decoded.height <= 0) error("Unsupported image dimensions")
                cropped = if (aspect.isFinite() && aspect > 0.0) cropBitmapToAspect(decoded, rawBytes, aspect).first else decoded
                val w0 = cropped.width
                val h0 = cropped.height
                if (w0 <= 0 || h0 <= 0) error("Unsupported image dimensions")
                val largest = max(w0, h0)
                scaled =
                  if (maxEdge > 0 && largest > maxEdge) {
                    val k = maxEdge.toFloat() / largest.toFloat()
                    Bitmap.createScaledBitmap(cropped, max(1, (w0 * k).roundToInt()), max(1, (h0 * k).roundToInt()), true)
                  } else {
                    cropped
                  }
                val outW = scaled.width
                val outH = scaled.height
                val baos = ByteArrayOutputStream()
                val fmt = if (targetMime == "image/jpeg") Bitmap.CompressFormat.JPEG else Bitmap.CompressFormat.PNG
                scaled.compress(fmt, if (fmt == Bitmap.CompressFormat.JPEG) quality else 100, baos)
                val outBytes = baos.toByteArray()
                val outMime = if (fmt == Bitmap.CompressFormat.JPEG) "image/jpeg" else "image/png"
                val handle = AetherBlobRegistry.register(store, outBytes, outMime, safeName, appContext, TRUSTED_OWNER)
                completeJson(
                  cb,
                  JSONObject()
                    .put("blobId", handle.blobId)
                    .put("mimeType", handle.mimeType)
                    .put("byteLength", handle.byteLength)
                    .put("width", outW)
                    .put("height", outH),
                )
              } finally {
                if (scaled != null && scaled !== cropped && !scaled.isRecycled) scaled.recycle()
                if (cropped != null && cropped !== decoded && !cropped.isRecycled) cropped.recycle()
                if (decoded != null && !decoded.isRecycled) decoded.recycle()
              }
            }
            .onFailure { e -> completeJson(cb, JSONObject().put("ok", false).put("error", e.message ?: "Image resize failed")) }
        }
        else -> completeJson(cb, JSONObject().put("error", "Unsupported image.prepare op: $op"))
      }
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.files.save") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("ok", false))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    val blobId = args.optString("blobId", "").trim()
    val toastPrefix = args.optString("toastPrefix", "").ifEmpty { "Saved " }
    if (blobId.isNotEmpty()) {
      val safeName = sanitizeSaveFilename(args.optString("filename", "download.bin"), "download.bin")
      val mimeType = sanitizeSaveMimeType(args.optString("mimeType", "application/octet-stream"), "application/octet-stream")
      io.execute {
        val bytes = AetherBlobRegistry.read(store, blobId, TRUSTED_OWNER)
        if (bytes == null) {
          completeJson(cb, JSONObject().put("ok", false).put("error", "File blob not found"))
          return@execute
        }
        saveBinaryBlobFile(store, safeName, mimeType, bytes, toastPrefix)
        completeJson(cb, JSONObject().put("ok", true).put("filename", safeName))
      }
      return@registerAsync
    }
    val safeName = sanitizeSaveFilename(args.optString("filename", "scene.js"))
    val mimeType = sanitizeSaveMimeType(args.optString("mimeType", "text/javascript"))
    val text = args.optString("text", "")
    io.execute { shareTextScript(store, text, safeName, mimeType) }
    completeJson(cb, JSONObject().put("ok", true).put("filename", safeName))
  }
}
