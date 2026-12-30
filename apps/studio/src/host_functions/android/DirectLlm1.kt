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
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.util.Base64
import com.google.aetherux.render.StateStore
import java.io.File
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.callDirectLlm(store: StateStore, systemPrompt: String, userPrompt: String): String {
  val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
  val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
  val endpoint = readStr(store, "directEndpoint", "").trim().ifEmpty { def.endpoint }
  val model = readStr(store, "directModel", "").trim().ifEmpty { def.model }
  val key = readStr(store, "directApiKey", "").trim()
  if (!isAllowedDirectEndpoint(endpoint)) error("Endpoint must be https:// or http://localhost")
  if (provider == "anthropic") {
    val headers = mutableMapOf("Content-Type" to "application/json", "anthropic-version" to "2023-06-01")
    if (key.isNotEmpty()) headers["x-api-key"] = key
    val body = JSONObject()
      .put("model", model.ifEmpty { "claude-sonnet-4-20250514" })
      .put("max_tokens", 8192)
      .put("system", systemPrompt)
      .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", userPrompt)))
    val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
    if (code !in 200..299) error("Anthropic HTTP $code: ${text.take(240)}")
    val arr = JSONObject(text).optJSONArray("content") ?: JSONArray()
    return buildString {
      for (i in 0 until arr.length()) {
        val b = arr.optJSONObject(i) ?: continue
        if (b.optString("type") == "text") append(b.optString("text"))
      }
    }
  }
  val headers = mutableMapOf("Content-Type" to "application/json")
  if (key.isNotEmpty()) headers["Authorization"] = "Bearer $key"
  val body = JSONObject()
    .put("temperature", 0.2)
    .put("stream", false)
    .put(
      "messages",
      JSONArray()
        .put(JSONObject().put("role", "system").put("content", systemPrompt))
        .put(JSONObject().put("role", "user").put("content", userPrompt)),
    )
  if (model.isNotEmpty()) body.put("model", model)
  val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
  if (code !in 200..299) error("LLM HTTP $code: ${text.take(240)}")
  val choices = JSONObject(text).optJSONArray("choices")
  return choices?.optJSONObject(0)?.optJSONObject("message")?.optString("content", "") ?: ""
}

internal fun AppHostFunctions.cancelActiveDirectMediaBuild(store: StateStore, resetEditing: Boolean = true) {
  directMediaJobGen.incrementAndGet()
  val hadJob = pendingDirectMediaJob.getAndSet(null) != null
  val hadCompile = clearPendingCompile(onlyKind = "direct-media", reason = "Cancelled") != null
  if (resetEditing && (hadJob || hadCompile || readBool(store, "isEditing", false))) {
    postState(store) { s ->
      if (pendingDirectImageBytes == null && pendingDirectMediaJob.get() == null) {
        s.setState("directPendingImage", "")
      }
      s.setState("isEditing", "false")
      s.setState("isLoadingModel", "false")
    }
  }
}

internal fun AppHostFunctions.loadArchSkillGuidance(): String {
  cachedArchSkillText?.let { return it }
  val loaded =
    runCatching {
        val text =
          appContext.assets.open("skills/three-live-architecture.md").bufferedReader(StandardCharsets.UTF_8).use {
            it.readText()
          }
        val stripped = stripYamlFrontmatter(text)
        if (stripped.length > 16000) stripped.substring(0, 16000) else stripped
      }
      .getOrNull() ?: ""
  if (loaded.isNotEmpty()) cachedArchSkillText = loaded
  return loaded
}

internal fun AppHostFunctions.rasterizePdfToParts(bytes: ByteArray, label: String, maxPages: Int): List<DirectMediaPart> {
  if (maxPages <= 0) return emptyList()
  val tmp = File.createTempFile("studio_pdf_", ".pdf", appContext.cacheDir)
  try {
    tmp.writeBytes(bytes)
    ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
      PdfRenderer(pfd).use { renderer ->
        val count = min(renderer.pageCount, maxPages)
        val out = ArrayList<DirectMediaPart>(count)
        for (i in 0 until count) {
          renderer.openPage(i).use { page ->
            val pw = max(1, page.width)
            val ph = max(1, page.height)
            val scale = min(2.0f, DIRECT_MEDIA_MAX_IMAGE_EDGE.toFloat() / max(pw, ph).toFloat())
            val rw = max(1, (pw * scale).roundToInt())
            val rh = max(1, (ph * scale).roundToInt())
            val bmp = Bitmap.createBitmap(rw, rh, Bitmap.Config.ARGB_8888)
            try {
              Canvas(bmp).drawColor(Color.WHITE)
              page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
              val png = encodeScaledPng(bmp, DIRECT_MEDIA_MAX_IMAGE_EDGE)
              out.add(DirectMediaPart("image/png", Base64.encodeToString(png, Base64.NO_WRAP), "${label}#p${i + 1}"))
            } finally {
              bmp.recycle()
            }
          }
        }
        return out
      }
    }
  } finally {
    tmp.delete()
  }
}

internal fun AppHostFunctions.decodeSubsampledBitmap(bytes: ByteArray, maxEdge: Int): Bitmap? {
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
  if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
  var sample = 1
  var longest = max(bounds.outWidth, bounds.outHeight)
  while (longest / (sample * 2) >= maxEdge) sample *= 2
  val opts = BitmapFactory.Options().apply { inSampleSize = sample }
  return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
}

internal fun AppHostFunctions.prepareDirectMediaParts(store: StateStore, items: List<DirectMediaItem>, provider: String): List<DirectMediaPart> {
  val nativePdf = provider == "gemini" || provider == "anthropic"
  val out = mutableListOf<DirectMediaPart>()
  var rasterBudget = MAX_DIRECT_RASTER_PARTS
  for (it in items) {
    if (it.bytes.isEmpty()) error("File ${it.name} is empty.")
    if (it.isPdf) {
      if (nativePdf) {
        out.add(DirectMediaPart("application/pdf", Base64.encodeToString(it.bytes, Base64.NO_WRAP), it.name))
      } else {
        val take = min(MAX_DIRECT_PDF_PAGES, rasterBudget)
        if (take <= 0) {
          appendEditLog(store, "Skipped remaining PDF ${it.name} (16-page raster cap reached)")
          continue
        }
        val pages = rasterizePdfToParts(it.bytes, it.name, take)
        rasterBudget -= pages.size
        out.addAll(pages)
      }
    } else {
      val mime = guessMediaMime(it.name)
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(it.bytes, 0, it.bytes.size, bounds)
      val origLargest = max(bounds.outWidth, bounds.outHeight)
      if (origLargest in 1..DIRECT_MEDIA_MAX_IMAGE_EDGE && (mime == "image/png" || mime == "image/jpeg" || mime == "image/webp")) {
        out.add(DirectMediaPart(mime, Base64.encodeToString(it.bytes, Base64.NO_WRAP), it.name))
      } else {
        val bmp = decodeSubsampledBitmap(it.bytes, DIRECT_MEDIA_MAX_IMAGE_EDGE)
        if (bmp != null) {
          try {
            val png = encodeScaledPng(bmp, DIRECT_MEDIA_MAX_IMAGE_EDGE)
            out.add(DirectMediaPart("image/png", Base64.encodeToString(png, Base64.NO_WRAP), it.name))
          } finally {
            bmp.recycle()
          }
        } else if (mime == "image/gif") {
          error("Could not convert ${it.name} (GIF) to PNG. Please export as PNG or JPEG.")
        } else {
          out.add(DirectMediaPart(mime, Base64.encodeToString(it.bytes, Base64.NO_WRAP), it.name))
        }
      }
    }
  }
  return out
}

internal fun AppHostFunctions.compileAndAwaitDirectMedia(
  store: StateStore,
  prevSnap: SceneSnapshot,
  scriptName: String,
  code: String,
  summary: String,
): String? {
  val latch = CountDownLatch(1)
  val slot = AtomicReference<String?>("Timed out while compiling $scriptName")
  val waiter = latch to slot
  val token = beginPendingCompile(store, "direct-media", prevSnap, scriptName, false, code, waiter = waiter)
  openLocalScriptFile(store, scriptName, code, summary, silentLoading = true)
  val ok = latch.await(25, TimeUnit.SECONDS)
  if (!ok) {
    clearPendingCompile(expectedToken = token, reason = "Timed out while compiling $scriptName")
    return "Timed out while compiling $scriptName"
  }
  return slot.get()
}

internal fun AppHostFunctions.runDirectMediaBuild(store: StateStore, job: DirectMediaJob, prompt: String) {
  val myGen = directMediaJobGen.incrementAndGet()
  val items = job.items
  val workflow = if (job.workflow == "architecture") "architecture" else "general"
  val isPromptOnly = job.isPromptOnly
  val trimmedPrompt = prompt.trim()
  val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
  val labelName = (providerDefaults[provider] ?: providerDefaults.getValue("gemini")).label

  val mediaParts: List<DirectMediaPart> =
    if (isPromptOnly) {
      if (trimmedPrompt.isEmpty()) error("Describe the 3D scene you want to generate first.")
      emptyList()
    } else {
      if (items.isEmpty()) error("No reference files selected")
      if (items.size > MAX_DIRECT_MEDIA_FILES) error("Direct API supports up to $MAX_DIRECT_MEDIA_FILES files at once.")
      val totalBytes = items.sumOf { it.bytes.size.toLong() }
      if (totalBytes > MAX_DIRECT_MEDIA_TOTAL_BYTES) error("Direct API attachments exceed the 20 MB limit.")
      setEditStep(store, "Preparing ${items.size} reference file${if (items.size == 1) "" else "s"}...", "running")
      val prepared = prepareDirectMediaParts(store, items, provider)
      if (prepared.isEmpty()) error("Could not extract any pages or images from the selected files.")
      if (myGen != directMediaJobGen.get()) return
      prepared
    }

  var systemPrompt = if (isPromptOnly) DIRECT_PROMPT_SYSTEM_PROMPT else DIRECT_MEDIA_SYSTEM_PROMPT
  if (workflow == "architecture") {
    val skillText = loadArchSkillGuidance()
    if (skillText.isNotEmpty()) {
      systemPrompt +=
        "\n\nFollow this architectural modeling specification. Note: `CDHelpers` is not preloaded in the Direct sandbox, so use native `THREE.Architecture` / `THREE.Interior` / `THREE.Furniture` / `THREE.Landscape` APIs directly and keep dimension-chain checks inline.\n\n$skillText"
      appendEditLog(store, "Loaded three-live-architecture guide (${skillText.length} chars)")
    }
  }

  val initialUserText =
    if (isPromptOnly) {
      trimmedPrompt
    } else {
      val fileList = items.mapIndexed { idx, it -> "${idx + 1}. ${it.name}" }.joinToString("\n")
      "Reference file(s):\n$fileList\n\n" +
        trimmedPrompt.ifBlank { if (workflow == "architecture") DEFAULT_ARCH_PROMPT else "Build a detailed 3D scene matching these reference file(s)." }
    }
  val stem =
    when {
      isPromptOnly -> promptToSlug(trimmedPrompt)
      job.isSampleAdu -> "pacific_adu"
      items.size == 1 -> items[0].name.substringBeforeLast('.', items[0].name).ifEmpty { "scene" }
      else -> "${items.size}_references"
    }
  val scriptName = "$stem.js"
  val summary =
    if (isPromptOnly) {
      (if (workflow == "architecture") "Architecture prompt: " else "Prompt: ") + trimmedPrompt.take(56)
    } else {
      (if (workflow == "architecture") "Architecture draft from " else "From ") + (if (items.size == 1) items[0].name else "${items.size} files")
    }

  val prevSnap = captureSceneSnapshot(store)
  localOverrideSession.set(true)
  setEditStep(store, "Generating ${if (workflow == "architecture") "architecture " else ""}3D scene via $labelName...", "running")
  val turns = mutableListOf(DirectMediaTurn("user", initialUserText, mediaParts))
  var reply = callDirectMultimodalLlm(store, systemPrompt, turns)
  if (myGen != directMediaJobGen.get()) return
  var code = extractJsBlock(reply)
  if (code.isBlank()) error("Model returned an empty script")

  var compileErr: String? = null
  for (attempt in 0..DIRECT_MEDIA_REPAIR_TURNS) {
    setEditStep(store, if (attempt == 0) "Compiling draft..." else "Repairing compile error...", "running")
    compileErr = compileAndAwaitDirectMedia(store, prevSnap, scriptName, code, summary)
    if (myGen != directMediaJobGen.get()) return
    if (compileErr == null) break
    if (compileErr == "Cancelled") return
    appendEditLog(store, "Compile error: $compileErr")
    if (attempt >= DIRECT_MEDIA_REPAIR_TURNS) break
    turns.add(DirectMediaTurn("assistant", reply))
    turns.add(
      DirectMediaTurn(
        "user",
        "The script failed to compile with:\n$compileErr\nFix the error and reply with ONLY the complete corrected ```js code block.",
      )
    )
    reply = callDirectMultimodalLlm(store, systemPrompt, turns)
    if (myGen != directMediaJobGen.get()) return
    val repaired = extractJsBlock(reply)
    if (repaired.isBlank() || repaired.trim() == code.trim()) break
    code = repaired
  }
  if (myGen != directMediaJobGen.get()) return
  if (compileErr != null) {
    postState(store) { s -> restoreSceneSnapshot(s, prevSnap) }
    error("Generated script failed to compile: $compileErr")
  }

  var bestCode = code
  var visualUsed = 0
  for (v in 1..DIRECT_MEDIA_VISUAL_TURNS) {
    setEditStep(store, "Visual check $v/$DIRECT_MEDIA_VISUAL_TURNS...", "running")
    val shotB64 =
      runCatching { captureSilentSnapshotBlocking(store, 768).optString("imageBase64", "") }.getOrDefault("")
    if (myGen != directMediaJobGen.get()) return
    if (shotB64.isEmpty()) break
    val critiqueText =
      if (isPromptOnly) {
        "Visual refinement pass $v of $DIRECT_MEDIA_VISUAL_TURNS. The attached image is the current rendered 3D viewport for the script below. Compare it carefully against the requested scene description for silhouette, proportions, key details, materials, lighting, and camera framing.\nRequested scene:\n$trimmedPrompt\n\n" +
          "If it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n" +
          "Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n$bestCode\n```"
      } else {
        "Visual refinement pass $v of $DIRECT_MEDIA_VISUAL_TURNS. The last attached image is the current rendered 3D viewport for the script below. Compare it carefully against the original reference file(s) for silhouette, proportions, roof/openings, layout, materials, and camera framing.\n" +
          "If it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n" +
          "Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n$bestCode\n```"
      }
    setEditStep(store, "Refining scene ($v/$DIRECT_MEDIA_VISUAL_TURNS)...", "running")
    val vParts = mediaParts + DirectMediaPart("image/png", shotB64, "viewport.png")
    val vReply =
      runCatching { callDirectMultimodalLlm(store, systemPrompt, listOf(DirectMediaTurn("user", critiqueText, vParts))) }
        .onFailure { err ->
          if (myGen == directMediaJobGen.get()) {
            appendEditLog(store, "Visual pass $v skipped: ${err.message ?: err}")
          }
        }
        .getOrNull() ?: break
    if (myGen != directMediaJobGen.get()) return
    if (Regex("^\\s*NO_CHANGES\\.?\\s*$", RegexOption.IGNORE_CASE).containsMatchIn(vReply)) {
      appendEditLog(store, "Visual pass $v: no changes needed")
      break
    }
    var cand = extractJsBlock(vReply)
    if (cand.isBlank() || cand.trim() == bestCode.trim()) break
    var candErr = compileAndAwaitDirectMedia(store, prevSnap, scriptName, cand, summary)
    if (myGen != directMediaJobGen.get() || candErr == "Cancelled") return
    if (candErr != null) {
      appendEditLog(store, "Visual pass $v compile error: $candErr")
      val repReply =
        runCatching {
            callDirectMultimodalLlm(
              store,
              systemPrompt,
              listOf(
                DirectMediaTurn("user", critiqueText, vParts),
                DirectMediaTurn("assistant", vReply),
                DirectMediaTurn(
                  "user",
                  "That updated script failed to compile with:\n$candErr\nFix it and reply with ONLY the complete ```js code block.",
                ),
              ),
            )
          }
          .getOrNull()
      if (myGen != directMediaJobGen.get()) return
      val fixed = repReply?.let { extractJsBlock(it) }.orEmpty()
      if (fixed.isNotBlank() && fixed.trim() != bestCode.trim()) {
        val fixedErr = compileAndAwaitDirectMedia(store, prevSnap, scriptName, fixed, summary)
        if (myGen != directMediaJobGen.get()) return
        if (fixedErr == null) {
          cand = fixed
          candErr = null
        }
      }
    }
    if (candErr != null) {
      runCatching { compileAndAwaitDirectMedia(store, prevSnap, scriptName, bestCode, summary) }
      break
    }
    bestCode = cand
    visualUsed = v
  }
  if (myGen != directMediaJobGen.get()) return

  val suffix = if (visualUsed > 0) " ($visualUsed visual pass${if (visualUsed == 1) "" else "es"})" else ""
  setEditStep(store, "Generated$suffix", "done")
  postState(store) { s ->
    s.setState("directPendingImage", "")
    s.setState("isEditing", "false")
    s.setState("isLoadingModel", "false")
    s.setState("promptText", "")
  }
  showToast(
    store,
    if (isPromptOnly) "Generated 3D scene from prompt"
    else "Generated 3D scene from ${if (items.size == 1) items[0].name else "${items.size} reference files"}",
  )
}

internal fun AppHostFunctions.runDirectEdit(store: StateStore, prompt: String, selections: JSONArray, speedMode: String, mediaJobOverride: DirectMediaJob? = null) {
  if (!isDirectReady(store)) {
    postState(store) { it.setState("backendModalOpen", "true") }
    showToast(store, "Configure Direct API provider and key first.")
    return
  }
  postState(store) { s ->
    s.setState("isEditing", "true")
    s.setState("editError", "")
    s.setState("editSteps", "[]")
    s.setState("editLogs", "[]")
  }
  runCatching {
      val mediaJob = mediaJobOverride ?: pendingDirectMediaJob.getAndSet(null)
      cancelActiveDirectMediaBuild(store, resetEditing = false)
      if (mediaJob != null) {
        try {
          runDirectMediaBuild(store, mediaJob, prompt)
        } catch (e: Throwable) {
          postState(store) { s ->
            if (pendingDirectImageBytes == null && pendingDirectMediaJob.get() == null) {
              s.setState("directPendingImage", "")
            }
            s.setState("isLoadingModel", "false")
          }
          throw e
        }
        return
      }
      val imgBytes = pendingDirectImageBytes
      val imgName = pendingDirectImageName
      if (imgBytes != null && imgName.isNotEmpty()) {
        setEditStep(store, "Generating 3D scene from $imgName...", "running")
        val imgSys =
          "You create a complete standalone Three.js scene script for Three-Live matching the reference image. " +
            "Reply with ONLY a single ```js code block. Use only pre-defined globals THREE, scene, and camera. " +
            "No imports, renderer, loaders, DOM, network, or timers. Meters (+Y up)."
        val b64 = Base64.encodeToString(imgBytes, Base64.NO_WRAP)
        val reply = callDirectVisionLlm(store, imgSys, prompt, b64, pendingDirectImageMime)
        val generated = extractJsBlock(reply)
        if (generated.isBlank()) error("Model returned empty script")
        pendingDirectImageBytes = null
        pendingDirectImageName = ""
        val scriptName = imgName.substringBeforeLast('.', imgName) + ".js"
        localOverrideSession.set(true)
        openLocalScriptFile(store, scriptName, generated, "From $imgName", silentLoading = false)
        setEditStep(store, "Generated from image", "done")
        postState(store) { s ->
          s.setState("directPendingImage", "")
          s.setState("isEditing", "false")
          s.setState("promptText", "")
        }
        showToast(store, "Generated 3D scene from $imgName")
        return
      }
      var source = readStr(store, "inlineCode", "")
      val connected = isBridgeProjectActive(store)
      val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
      if (source.isBlank() && connected) {
        val entry = readStr(store, "entryFile", "")
        if (entry.isNotEmpty()) {
          val enc = entry.split("/").joinToString("/") { URLEncoder.encode(it, "UTF-8") }
          val (c, t) = httpRequest("GET", apiUrl(base, "/files/$enc"))
          if (c in 200..299) source = t
        }
      }
      val hasSource = source.isNotBlank()
      val hasModel = readBool(store, "hasModel", false)
      val tier = classifyEditTier(prompt, selections, speedMode, hasSource)
      if (tier == "tier1" && hasModel) {
        setEditStep(store, "Planning fast patch...", "running")
        val selText = buildString {
          for (i in 0 until selections.length()) {
            val o = selections.optJSONObject(i) ?: continue
            append(String.format(Locale.US, "- %s at (%.3f, %.3f, %.3f)\n", o.optString("mesh"), o.optDouble("hitX"), o.optDouble("hitY"), o.optDouble("hitZ")))
          }
        }
        val userMsg = "Request: $prompt\n\n" + if (selText.isNotEmpty()) "Selected meshes:\n$selText" else "No mesh selected."
        val patchResult = runCatching { parsePatchJson(callDirectLlm(store, tier1SystemPrompt, userMsg)) }
        val patch = patchResult.getOrNull()
        var patchErr = patchResult.exceptionOrNull()
        if (patch != null) {
          setEditStep(store, "Applying ${patch.optString("op")} patch...", "running")
          val payload = JSONObject(patch.toString()).put("autoAccept", true)
          val receipt = dispatchSceneEdit(store, payload)
          if (receipt["applied"] == "true") {
            val depth =
              receipt["undoDepth"]?.toIntOrNull()
                ?: receipt["undoDepth"]?.toDoubleOrNull()?.toInt()
            if (depth != null && depth >= 0) localPatchUndoDepth.set(depth)
            else localPatchUndoDepth.incrementAndGet()
            val summary = patch.optString("summary", prompt.take(64))
            if (connected) {
              setEditStep(store, "Saving patch snapshot...", "running")
              var synced = false
              runCatching {
                val (pCode, pText) =
                  httpRequest(
                    "POST",
                    apiUrl(base, "/project/patches"),
                    mapOf("Content-Type" to "application/json"),
                    JSONObject(patch.toString()).put("summary", summary).toString().toByteArray(StandardCharsets.UTF_8),
                  )
                if (pCode in 200..299) {
                  val proj = JSONObject(pText).optJSONObject("project")
                  if (proj != null) {
                    applyPatchProjectMetadata(store, proj, base)
                    synced = true
                  }
                }
              }
              if (!synced) {
                postState(store) { s ->
                  val canUndo =
                    resolveUndoTargetId(readJsonArray(s, "versions")).isNotEmpty() || localPatchUndoDepth.get() > 0
                  s.setState("canUndo", canUndo.toString())
                }
              }
            } else {
              pushLocalVersion(store, "patch", null, summary, patch.toString())
            }
            if (patch.optString("op") == "remove") {
              val removed = mutableSetOf<String>()
              patch.optString("target", "").takeIf { it.isNotEmpty() }?.let { removed.add(it) }
              patch.optJSONArray("targets")?.let { arr -> for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotEmpty() }?.let { removed.add(it) } }
              if (removed.isNotEmpty()) {
                val cur = readJsonArray(store, "selections")
                val rem = JSONArray()
                for (i in 0 until cur.length()) {
                  val o = cur.optJSONObject(i) ?: continue
                  if (o.optString("mesh") !in removed) rem.put(o)
                }
                applySelection(store, rem)
              }
            }
            setEditStep(store, "Applied fast patch", "done")
            postState(store) {
              it.setState("isEditing", "false")
              it.setState("promptText", "")
            }
            showToast(store, "Fast patch applied")
            return@runCatching
          }
          patchErr = IllegalStateException(receipt["error"] ?: "Fast patch rejected")
        }
        if (speedMode == "fast" || !hasSource) throw patchErr ?: IllegalStateException("Fast patch failed")
        setEditStep(store, "Falling back to full edit...", "running")
      }
      if (!hasSource) error("Open a .js script for full edits, or switch Speed to Fast.")
      setEditStep(store, "Editing scene script...", "running")
      val selNames = (0 until selections.length()).mapNotNull { selections.optJSONObject(it)?.optString("mesh") }
      val userMsg = buildString {
        if (selNames.isNotEmpty()) append("Selected meshes: ${selNames.joinToString(", ")}\n\n")
        append("Instruction: $prompt\n\nCurrent script:\n```js\n$source\n```")
      }
      val updated = extractJsBlock(callDirectLlm(store, tier2SystemPrompt, userMsg))
      if (updated.isBlank()) error("Model returned an empty script")
      localPatchUndoDepth.set(0)
      var syncedToBridge = false
      if (connected) {
        setEditStep(store, "Saving updated script to bridge...", "running")
        val targetPath = readStr(store, "entryFile", "").trim().ifEmpty { "scene.js" }
        val targetName = targetPath.substringAfterLast('/').ifEmpty { "scene.js" }
        runCatching {
          val payload =
            JSONObject()
              .put("rebuild", true)
              .put("summary", prompt.take(72))
              .put(
                "files",
                JSONArray()
                  .put(
                    JSONObject()
                      .put("path", targetPath)
                      .put("name", targetName)
                      .put("kind", "source")
                      .put("content", updated)
                      .put("activate", true)
                  ),
              )
          val (upCode, upText) =
            httpRequest(
              "POST",
              apiUrl(base, "/project/files?rebuild=1"),
              mapOf("Content-Type" to "application/json"),
              payload.toString().toByteArray(StandardCharsets.UTF_8),
            )
          if (upCode in 200..299) {
            val proj = JSONObject(upText).optJSONObject("project")
            if (proj != null) {
              applyProject(store, proj, base, preserveView = true)
              if (readBool(store, "scriptModalOpen", false) && readBool(store, "scriptModalIsBridge", false)) {
                emitHostEvent(JSONObject().put("type", "scriptDiskChange").put("base", base))
              }
              syncedToBridge = true
            }
          }
        }
      } else {
        if (synchronized(localVersions) { localVersions.isEmpty() }) {
          resetLocalVersions(store, "code", source, "Initial script")
        }
        pushLocalVersion(store, "code", updated, prompt.take(64))
      }
      if (!syncedToBridge) {
        postState(store) { s ->
          s.setState("modelUrl", "")
          s.setState("inlineCode", updated)
          s.setState("hasModel", "true")
          s.setState("isEditing", "false")
          s.setState("promptText", "")
        }
      } else {
        postState(store) { s ->
          s.setState("hasModel", "true")
          s.setState("isEditing", "false")
          s.setState("promptText", "")
        }
      }
      setEditStep(store, "Updated scene", "done")
      showToast(
        store,
        if (connected && !syncedToBridge) "Scene updated locally (bridge rebuild unavailable)"
        else "Scene updated",
      )
    }
    .onFailure { err ->
      setEditStep(store, "Failed", "error")
      postState(store) {
        it.setState("isEditing", "false")
        it.setState("editError", err.message ?: err.toString())
      }
    }
}

internal fun AppHostFunctions.callDirectVisionLlm(store: StateStore, systemPrompt: String, userPrompt: String, imageBase64: String, mimeType: String): String =
  callDirectMultimodalLlm(store, systemPrompt, listOf(DirectMediaTurn("user", userPrompt, listOf(DirectMediaPart(mimeType, imageBase64)))))

internal fun AppHostFunctions.resolveGeminiModelEndpoint(store: StateStore, modelOverride: String, allowDirectEndpoint: Boolean): String {
  val rawModel = modelOverride.trim().ifEmpty { providerDefaults.getValue("gemini").model }
  val model = rawModel.replaceFirst(Regex("^models/", RegexOption.IGNORE_CASE), "")
  val encModel = Uri.encode(model)
  val custom = if (allowDirectEndpoint) readStr(store, "directEndpoint", "").trim() else ""
  if (Regex(":generateContent(?:\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(custom)) {
    return if (modelOverride.trim().isNotEmpty()) {
      custom.replace(
        Regex("/models/[^/?:]+:generateContent", RegexOption.IGNORE_CASE),
        Regex.escapeReplacement("/models/$encModel:generateContent"),
      )
    } else custom
  }
  if (custom.isNotEmpty()) {
    val resolved = runCatching {
      val u = URL(custom)
      val port = if (u.port > 0) ":${u.port}" else ""
      val origin = "${u.protocol}://${u.host}$port"
      var prefix = (u.path ?: "").trimEnd('/')
      val v1Idx = Regex("/v1beta(?:/|$)", RegexOption.IGNORE_CASE).find(prefix)?.range?.first ?: -1
      val oaIdx = Regex("/openai(?:/|$)", RegexOption.IGNORE_CASE).find(prefix)?.range?.first ?: -1
      prefix =
        when {
          v1Idx >= 0 -> prefix.substring(0, v1Idx)
          oaIdx >= 0 -> prefix.substring(0, oaIdx)
          else -> prefix.replace(Regex("/chat/completions$", RegexOption.IGNORE_CASE), "")
        }
      "$origin$prefix/v1beta/models/$encModel:generateContent"
    }.getOrNull()
    if (resolved != null) return resolved
  }
  return "https://generativelanguage.googleapis.com/v1beta/models/$encModel:generateContent"
}
