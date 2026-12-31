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

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import com.google.aetherux.render.AetherBlobRegistry
import com.google.aetherux.render.HostFunctionRegistry
import com.google.aetherux.render.StateStore
import java.io.File
import java.nio.charset.StandardCharsets
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

private const val MAX_TEXT_BLOB_BYTES = 32 * 1024 * 1024
private const val MAX_PDF_BLOB_BYTES = 32 * 1024 * 1024
private const val MAX_CHUNK_BYTES = 240 * 1024
internal const val MAX_HOST_WIRE_BYTES = 240_000
private const val EXTRACT_LLM_INLINE_ONLY_BYTES = 16_384
private const val MAX_PDF_PAGES = 20
private const val MAX_PDF_EDGE = 4096
private val SAFE_ASSET_LEAF_RE = Regex("^[A-Za-z0-9._-]{1,128}$")
private val FRONTMATTER_RE = Regex("^---\\r?\\n[\\s\\S]*?\\r?\\n---\\r?\\n*")
private val GEMINI_STOP_REASONS = setOf("SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII")

internal fun fitsHostJsonReply(obj: JSONObject, maxBytes: Int = MAX_HOST_WIRE_BYTES): Boolean =
  obj.toString().toByteArray(StandardCharsets.UTF_8).size <= maxBytes

private fun extractJsFence(raw: String): String {
  val s = raw.trim()
  if (s.isEmpty()) return ""
  val openIdx = s.indexOf("```")
  if (openIdx < 0) return s
  var after = openIdx + 3
  val tail = s.substring(after, min(s.length, after + 11)).lowercase(Locale.ROOT)
  fun skipLang(len: Int) {
    val ch = if (len < tail.length) tail[len] else '\u0000'
    if (ch == '\u0000' || ch == '\n' || ch == '\r' || ch == ' ' || ch == '\t' || ch == '`') after += len
  }
  when {
    tail.startsWith("javascript") -> skipLang(10)
    tail.startsWith("mjs") -> skipLang(3)
    tail.startsWith("js") -> skipLang(2)
  }
  val closeIdx = s.indexOf("```", after)
  if (closeIdx >= 0) return s.substring(after, closeIdx).trim()
  if (openIdx == 0) {
    val nl = s.indexOf('\n', after)
    if (nl >= 0 && s.substring(after, nl).isBlank()) return s.substring(nl + 1).trim()
  }
  return s
}

internal fun readBlobUtf8(store: StateStore, blobId: String): String? {
  val id = blobId.trim()
  if (id.isEmpty()) return null
  val stat = AetherBlobRegistry.stat(store, id, TRUSTED_OWNER) ?: return null
  if (stat.byteLength > MAX_TEXT_BLOB_BYTES.toLong()) return null
  val bytes = AetherBlobRegistry.read(store, id, TRUSTED_OWNER) ?: return null
  if (bytes.size > MAX_TEXT_BLOB_BYTES) return null
  return String(bytes, StandardCharsets.UTF_8)
}

internal fun AppHostFunctions.readBundledAssetAndroid(
  store: StateStore,
  relPath: String,
  asBlob: Boolean,
  mimeType: String,
): JSONObject {
  val p = relPath.trim()
  var allowed = p == "skills/three-live-architecture.md" || p == "samples/pacific-adu/manifest.json"
  val leaf =
    if (!allowed && p.startsWith("samples/pacific-adu/")) {
      val tail = p.substring("samples/pacific-adu/".length)
      allowed = SAFE_ASSET_LEAF_RE.matches(tail) && tail != "." && !tail.contains("..")
      tail
    } else {
      p.substringAfterLast('/').ifEmpty { "asset" }
    }
  if (!allowed) return JSONObject().put("error", "Disallowed asset path")
  val bytes =
    runCatching { appContext.assets.open(p).use { it.readBytes() } }.getOrNull()
      ?: return JSONObject().put("error", "Asset not found: $p")
  if (asBlob) {
    val mime = sanitizeSaveMimeType(mimeType, "application/octet-stream").substringBefore(';')
    val handle =
      runCatching { AetherBlobRegistry.register(store, bytes, mime, leaf, appContext, TRUSTED_OWNER) }.getOrNull()
        ?: return JSONObject().put("error", "Failed to register asset blob")
    return JSONObject()
      .put("blobId", handle.blobId)
      .put("mimeType", handle.mimeType)
      .put("byteLength", handle.byteLength)
      .put("name", leaf)
  }
  return JSONObject().put("text", String(bytes, StandardCharsets.UTF_8))
}

private fun extractLlmTextFromJson(provider: String, rawText: String): Pair<String?, String?> {
  val json = runCatching { JSONObject(rawText) }.getOrNull()
    ?: return null to "Invalid JSON response from model"
  val p = provider.lowercase(Locale.ROOT)
  if (p == "gemini") {
    val pf = json.optJSONObject("promptFeedback")
    val blockReason = if (pf != null && !pf.isNull("blockReason")) (pf.opt("blockReason") as? String).orEmpty() else ""
    if (blockReason.isNotEmpty() && blockReason != "BLOCK_REASON_UNSPECIFIED") {
      return null to "Gemini blocked the request ($blockReason)."
    }
    val first = json.optJSONArray("candidates")?.optJSONObject(0)
    val finishReason = if (first != null && !first.isNull("finishReason")) (first.opt("finishReason") as? String).orEmpty() else ""
    if (finishReason in GEMINI_STOP_REASONS) {
      return null to "Gemini stopped generating ($finishReason)."
    }
    val parts = first?.optJSONObject("content")?.optJSONArray("parts")
    val sb = StringBuilder()
    if (parts != null) {
      for (i in 0 until parts.length()) {
        val part = parts.optJSONObject(i) ?: continue
        val t = part.opt("text") as? String
        if (!part.optBoolean("thought", false) && t != null) {
          sb.append(t)
        }
      }
    }
    val text = sb.toString()
    if (text.isBlank() && finishReason == "MAX_TOKENS") {
      return null to "Gemini hit the output token limit before producing code."
    }
    return text to null
  }
  if (p == "anthropic") {
    val blocks = json.optJSONArray("content")
    val sb = StringBuilder()
    if (blocks != null) {
      for (i in 0 until blocks.length()) {
        val b = blocks.optJSONObject(i) ?: continue
        val t = b.opt("text") as? String
        if ((b.opt("type") as? String) == "text" && t != null) {
          sb.append(t)
        }
      }
    }
    return sb.toString() to null
  }
  val msg = json.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")
  val content = (msg?.opt("content") as? String).orEmpty()
  return content to null
}

private fun parseBoundedIntArg(args: JSONObject, key: String, defaultVal: Int, minVal: Int, maxVal: Int): Int? {
  if (!args.has(key) || args.isNull(key)) return defaultVal
  val raw: Any? = args.opt(key)
  if (raw == null || raw == "") return defaultVal
  val d =
    if (raw is Boolean) Double.NaN
    else if (raw is Number) raw.toDouble()
    else if (raw is String) raw.trim().toDoubleOrNull() ?: Double.NaN
    else Double.NaN
  if (!d.isFinite() || d < minVal.toDouble() || d > maxVal.toDouble()) return null
  return d.roundToInt()
}

internal fun AppHostFunctions.registerTextAndPdfPrimitives() {
  HostFunctionRegistry.registerAsync("studio.host.pdf.renderPages") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("error", "No active StateStore"))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    val blobId = args.optString("blobId", "").trim()
    if (blobId.isEmpty()) {
      completeJson(cb, JSONObject().put("error", "Missing blobId"))
      return@registerAsync
    }
    val maxPages = parseBoundedIntArg(args, "maxPages", 8, 1, MAX_PDF_PAGES)
    if (maxPages == null) {
      completeJson(cb, JSONObject().put("error", "maxPages must be between 1 and $MAX_PDF_PAGES"))
      return@registerAsync
    }
    val maxEdge = parseBoundedIntArg(args, "maxEdge", 1600, 1, MAX_PDF_EDGE)
    if (maxEdge == null) {
      completeJson(cb, JSONObject().put("error", "maxEdge must be between 1 and $MAX_PDF_EDGE"))
      return@registerAsync
    }
    io.execute {
      val stat = AetherBlobRegistry.stat(store, blobId, TRUSTED_OWNER)
      if (stat == null) {
        completeJson(cb, JSONObject().put("error", "PDF blob not found"))
        return@execute
      }
      if (stat.byteLength > MAX_PDF_BLOB_BYTES.toLong()) {
        completeJson(cb, JSONObject().put("error", "PDF exceeds 32 MB limit"))
        return@execute
      }
      val bytes = AetherBlobRegistry.read(store, blobId, TRUSTED_OWNER)
      if (bytes == null || bytes.isEmpty()) {
        completeJson(cb, JSONObject().put("error", "PDF blob not found"))
        return@execute
      }
      if (bytes.size > MAX_PDF_BLOB_BYTES) {
        completeJson(cb, JSONObject().put("error", "PDF exceeds 32 MB limit"))
        return@execute
      }
      val createdIds = mutableListOf<String>()
      var tmp: File? = null
      try {
        runCatching {
          val pdfFile = File.createTempFile("studio_pdf_", ".pdf", appContext.cacheDir)
          tmp = pdfFile
          pdfFile.writeBytes(bytes)
          val pagesOut = JSONArray()
          ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { renderer ->
              val count = min(renderer.pageCount, maxPages)
              for (i in 0 until count) {
                renderer.openPage(i).use { page ->
                  val pw = max(1, page.width)
                  val ph = max(1, page.height)
                  val scale = min(2.0f, maxEdge.toFloat() / max(pw, ph).toFloat())
                  val rw = max(1, (pw * scale).roundToInt())
                  val rh = max(1, (ph * scale).roundToInt())
                  val bmp = Bitmap.createBitmap(rw, rh, Bitmap.Config.ARGB_8888)
                  try {
                    Canvas(bmp).drawColor(Color.WHITE)
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    val png = encodeScaledPng(bmp, maxEdge)
                    val handle = AetherBlobRegistry.register(store, png, "image/png", "page-${i + 1}.png", appContext, TRUSTED_OWNER)
                    createdIds.add(handle.blobId)
                    pagesOut.put(
                      JSONObject()
                        .put("blobId", handle.blobId)
                        .put("width", min(rw, maxEdge))
                        .put("height", min(rh, maxEdge))
                        .put("mimeType", "image/png"),
                    )
                  } finally {
                    if (!bmp.isRecycled) bmp.recycle()
                  }
                }
              }
            }
          }
          completeJson(cb, JSONObject().put("pages", pagesOut))
        }
        .onFailure { e ->
          for (id in createdIds) runCatching { AetherBlobRegistry.release(store, id, TRUSTED_OWNER) }
          completeJson(cb, JSONObject().put("error", e.message ?: "Could not render PDF"))
        }
      } finally {
        tmp?.delete()
      }
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.text.extractJsBlock") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("error", "No active StateStore"))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    val op = args.optString("op", "extractJs")
    val blobId = args.optString("blobId", "").trim()
    val inlineText = args.optString("text", "")
    val provider = args.optString("provider", "")
    val stripFm = args.optBoolean("stripFrontmatter", false)
    io.execute {
      runCatching {
        val input =
          if (blobId.isNotEmpty()) {
            val stat = AetherBlobRegistry.stat(store, blobId, TRUSTED_OWNER)
              ?: throw IllegalStateException("Blob not found")
            if (stat.byteLength > MAX_TEXT_BLOB_BYTES.toLong()) {
              throw IllegalStateException("Text exceeds 32 MB limit")
            }
            readBlobUtf8(store, blobId) ?: throw IllegalStateException("Blob not found")
          } else {
            inlineText
          }
        if (op == "extractLlmText") {
          val (out, err) = extractLlmTextFromJson(provider, input)
          if (err != null) {
            completeJson(cb, JSONObject().put("error", err))
            return@runCatching
          }
          val text = out ?: ""
          val bytes = text.toByteArray(StandardCharsets.UTF_8)
          if (bytes.size <= EXTRACT_LLM_INLINE_ONLY_BYTES) {
            val inlineReply = JSONObject().put("text", text).put("blobId", "").put("byteLength", bytes.size)
            if (fitsHostJsonReply(inlineReply)) {
              completeJson(cb, inlineReply)
              return@runCatching
            }
          }
          val handle = AetherBlobRegistry.register(store, bytes, "text/plain", "llm-reply.txt", appContext, TRUSTED_OWNER)
          val withText = JSONObject().put("text", text).put("blobId", handle.blobId).put("byteLength", handle.byteLength)
          completeJson(
            cb,
            if (fitsHostJsonReply(withText)) withText
            else JSONObject().put("text", "").put("blobId", handle.blobId).put("byteLength", handle.byteLength),
          )
          return@runCatching
        }
        val extracted = if (stripFm) input.replaceFirst(FRONTMATTER_RE, "").trim() else extractJsFence(input)
        val bytes = extracted.toByteArray(StandardCharsets.UTF_8)
        val handle = AetherBlobRegistry.register(store, bytes, "text/javascript", "extracted.js", appContext, TRUSTED_OWNER)
        val withText =
          JSONObject()
            .put("blobId", handle.blobId)
            .put("byteLength", handle.byteLength)
            .put("found", extracted.isNotEmpty())
            .put("text", extracted)
        if (!fitsHostJsonReply(withText)) withText.put("text", "")
        completeJson(cb, withText)
      }.onFailure { e ->
        completeJson(cb, JSONObject().put("error", e.message ?: "Failed to extract text"))
      }
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.text.readBlob") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("error", "No active StateStore"))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    val blobId = args.optString("blobId", "").trim()
    if (blobId.isEmpty()) {
      completeJson(cb, JSONObject().put("error", "Missing blobId"))
      return@registerAsync
    }
    io.execute {
      runCatching {
        val stat = AetherBlobRegistry.stat(store, blobId, TRUSTED_OWNER)
          ?: throw IllegalStateException("Blob not found")
        if (stat.byteLength > MAX_TEXT_BLOB_BYTES.toLong()) {
          throw IllegalStateException("Blob exceeds 32 MB limit")
        }
        val bytes = AetherBlobRegistry.read(store, blobId, TRUSTED_OWNER)
          ?: throw IllegalStateException("Blob not found")
        val total = bytes.size
        val offset = args.optInt("offset", 0).coerceIn(0, total)
        val maxBytes = args.optInt("maxBytes", MAX_CHUNK_BYTES).coerceIn(1, MAX_CHUNK_BYTES)
        fun alignEnd(candidate: Int): Int {
          if (candidate <= offset || candidate >= total) return candidate
          var adj = candidate
          while (adj > offset && adj >= candidate - 3 && (bytes[adj].toInt() and 0xC0) == 0x80) adj -= 1
          return if (adj > offset) adj else candidate
        }
        var end = alignEnd(min(total, offset + maxBytes))
        while (true) {
          val sliceLen = end - offset
          val text = String(bytes, offset, sliceLen, StandardCharsets.UTF_8)
          val reply =
            JSONObject()
              .put("text", text)
              .put("offset", offset)
              .put("byteLength", sliceLen)
              .put("totalBytes", total)
              .put("done", end >= total)
          if (end <= offset + 1 || fitsHostJsonReply(reply)) {
            completeJson(cb, reply)
            break
          }
          val nextLen = max(1, (end - offset) / 2)
          val nextEnd = alignEnd(offset + nextLen)
          end = if (nextEnd < end) nextEnd else offset + nextLen
        }
      }.onFailure { e ->
        completeJson(cb, JSONObject().put("error", e.message ?: "Failed to read blob"))
      }
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.text.writeBlob") { call, cb ->
    val store = call.stateStore
    if (store == null) {
      completeJson(cb, JSONObject().put("error", "No active StateStore"))
      return@registerAsync
    }
    val args = parseCallArgs(call)
    val text = args.optString("text", "")
    val chunk = text.toByteArray(StandardCharsets.UTF_8)
    if (chunk.size > MAX_CHUNK_BYTES) {
      completeJson(cb, JSONObject().put("error", "Chunk exceeds 240 KB limit"))
      return@registerAsync
    }
    val mime = sanitizeSaveMimeType(args.optString("mimeType", "text/plain"), "text/plain").substringBefore(';')
    val name = sanitizeSaveFilename(args.optString("name", "text.txt"), "text.txt")
    val appendTo = args.optString("appendToBlobId", "").trim()
    io.execute {
      runCatching {
        val combined =
          if (appendTo.isNotEmpty()) {
            val stat = AetherBlobRegistry.stat(store, appendTo, TRUSTED_OWNER)
              ?: throw IllegalStateException("Source blob not found")
            if (stat.byteLength + chunk.size.toLong() > MAX_TEXT_BLOB_BYTES.toLong()) {
              throw IllegalStateException("Blob exceeds 32 MB limit")
            }
            val prev = AetherBlobRegistry.read(store, appendTo, TRUSTED_OWNER)
              ?: throw IllegalStateException("Source blob not found")
            if (prev.size + chunk.size > MAX_TEXT_BLOB_BYTES) {
              throw IllegalStateException("Blob exceeds 32 MB limit")
            }
            val out = ByteArray(prev.size + chunk.size)
            System.arraycopy(prev, 0, out, 0, prev.size)
            System.arraycopy(chunk, 0, out, prev.size, chunk.size)
            out
          } else {
            chunk
          }
        val handle = AetherBlobRegistry.register(store, combined, mime, name, appContext, TRUSTED_OWNER)
        completeJson(
          cb,
          JSONObject()
            .put("blobId", handle.blobId)
            .put("byteLength", handle.byteLength)
            .put("mimeType", handle.mimeType),
        )
      }.onFailure { e ->
        completeJson(cb, JSONObject().put("error", e.message ?: "Failed to write blob"))
      }
    }
  }

  HostFunctionRegistry.registerAsync("studio.host.qr.encode") { _, cb ->
    completeJson(cb, JSONObject().put("unsupported", true).put("dataUrl", ""))
  }

  HostFunctionRegistry.registerAsync("studio.host.roomPreview.set") { _, cb ->
    completeJson(cb, JSONObject().put("ok", true))
  }
}
