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

import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import com.google.aetherux.adapter.PickedFile
import com.google.aetherux.render.StateStore
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Locale
import kotlin.math.max
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.queryUriSizeBytes(uriStr: String): Long {
  val uri = Uri.parse(uriStr)
  val scheme = uri.scheme?.lowercase(Locale.US) ?: ""
  if (scheme == "file") {
    val path = uri.path ?: return 0L
    val f = File(path)
    return if (runCatching { isAllowedSampleFile(f) }.getOrDefault(false)) f.length() else 0L
  }
  if (scheme != "content") return 0L
  runCatching {
    appContext.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
      val idx = c.getColumnIndex(OpenableColumns.SIZE)
      if (idx >= 0 && c.moveToFirst() && !c.isNull(idx)) {
        val sz = c.getLong(idx)
        if (sz >= 0L) return sz
      }
    }
  }
  return runCatching {
    appContext.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd -> max(0L, afd.length) } ?: 0L
  }.getOrDefault(0L)
}

internal fun AppHostFunctions.readUriBytes(uriStr: String, maxBytes: Long = Long.MAX_VALUE): ByteArray {
  val uri = Uri.parse(uriStr)
  val scheme = uri.scheme?.lowercase(Locale.US) ?: ""
  val stream =
    when (scheme) {
      "file" -> {
        val path = uri.path ?: error("Empty file path")
        val f = File(path)
        if (!isAllowedSampleFile(f)) error("Unsupported file URI")
        val len = f.length()
        if (len > maxBytes) error("File exceeds the maximum allowed size (${formatBytes(maxBytes)}).")
        f.inputStream()
      }
      "content" -> appContext.contentResolver.openInputStream(uri) ?: error("Unable to open $uriStr")
      else -> error("Unsupported URI scheme")
    }
  return stream.use { input ->
    val out = ByteArrayOutputStream()
    val buf = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
      val n = input.read(buf)
      if (n < 0) break
      total += n.toLong()
      if (total > maxBytes) error("File exceeds the maximum allowed size (${formatBytes(maxBytes)}).")
      out.write(buf, 0, n)
    }
    out.toByteArray()
  }
}

internal fun AppHostFunctions.handlePickedFiles(
  store: StateStore,
  files: List<PickedFile>,
  entryName: String = "",
  forceBridge: Boolean = false,
  forceLocal: Boolean = false,
  forceKind: String? = null,
  skipRebuild: Boolean = false,
  skipApplyProject: Boolean = false,
): Boolean {
  if (files.isEmpty()) return false
  val connected =
    if (forceLocal) false
    else if (forceBridge) readBool(store, "bridgeConnected", false)
    else isBridgeProjectActive(store)
  val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
  fun isJs(n: String) = n.lowercase(Locale.US).let { it.endsWith(".js") || it.endsWith(".mjs") }
  fun isModel(n: String) = n.lowercase(Locale.US).let { it.endsWith(".glb") || it.endsWith(".gltf") }
  fun isMedia(n: String) = n.lowercase(Locale.US).let {
    it.endsWith(".png") || it.endsWith(".jpg") || it.endsWith(".jpeg") || it.endsWith(".webp") || it.endsWith(".gif") || it.endsWith(".pdf")
  }
  if (connected) {
    val models = files.filter { isModel(it.name) }
    val scripts = files.filter { isJs(it.name) }
    val hasModelInBatch = models.isNotEmpty()
    val primaryJs =
      if (entryName.isNotEmpty()) scripts.firstOrNull { it.name == entryName } ?: pickPrimaryJsName(store, scripts)
      else pickPrimaryJsName(store, scripts)
    val primaryModel = models.lastOrNull()
    val primary = primaryModel ?: primaryJs
    val ordered = if (primary != null) files.filter { it !== primary } + primary else files
    var lastProject: JSONObject? = null
    for ((idx, f) in ordered.withIndex()) {
      val name = f.name.ifEmpty { "upload.bin" }
      val kind =
        forceKind
          ?: when {
            isModel(name) -> "model"
            isJs(name) -> "source"
            hasModelInBatch -> "asset"
            else -> "reference"
          }
      val isPrimary = f === primary
      val isLast = idx == ordered.lastIndex
      showToast(store, "Uploading $name...")
      val bytes = runCatching { readUriBytes(f.uri) }.getOrElse {
        val msg = "Read failed: ${it.message}"
        showToast(store, msg)
        postState(store) { s -> if (readBool(s, "createModalOpen", false)) s.setState("createError", msg) }
        return false
      }
      val shouldRebuild = !skipRebuild && isLast && isJs(name) && isPrimary
      val headers =
        mutableMapOf(
          "Content-Type" to "application/octet-stream",
          "X-File-Name" to name,
          "X-File-Kind" to kind,
          "X-File-Activate" to if (isPrimary || (primary == null && (isModel(name) || isJs(name)))) "1" else "0",
        )
      if (isLast && ordered.size > 1) {
        headers["X-File-Summary"] = ("Uploaded " + ordered.joinToString(", ") { it.name }).take(72)
      }
      val url = apiUrl(base, "/project/files" + if (shouldRebuild) "?rebuild=1" else "")
      val (code, text) = httpRequest("POST", url, headers, bytes)
      if (code !in 200..299) {
        val errMsg = runCatching { JSONObject(text).optString("error") }.getOrNull()?.takeIf { it.isNotBlank() } ?: "HTTP $code"
        showToast(store, "Upload failed: $errMsg")
        postState(store) { s -> if (readBool(s, "createModalOpen", false)) s.setState("createError", errMsg) }
        return false
      }
      lastProject = runCatching { JSONObject(text).optJSONObject("project") }.getOrNull() ?: lastProject
    }
    if (lastProject != null && !skipApplyProject) {
      applyProject(store, lastProject, base, preserveView = false)
      showToast(store, "Uploaded ${files.joinToString(", ") { it.name }}")
    }
    return true
  }

  val models = files.filter { isModel(it.name) }
  val scripts = files.filter { isJs(it.name) }
  if (models.isNotEmpty()) {
    val primaryModel = models.last()
    if (primaryModel.name.lowercase(Locale.US).endsWith(".gltf")) {
      val msg = "Offline .gltf files aren't supported on Android yet — export as .glb or connect a local Bridge."
      showToast(store, msg)
      postState(store) { s -> if (readBool(s, "createModalOpen", false)) s.setState("createError", msg) }
      return false
    }
    val staged = runCatching {
      val stageDir = File(appContext.cacheDir, "studio_models/${System.currentTimeMillis()}").apply { mkdirs() }
      var primaryOut: File? = null
      var primaryName = "model.glb"
      var totalBytes = 0L
      for (f in files) {
        val name = f.name.ifEmpty { "asset.bin" }.substringAfterLast('/').substringAfterLast('\\')
        val bytes = readUriBytes(f.uri)
        val rawSafe = name.replace(Regex("[^A-Za-z0-9._ -]"), "_").trim()
        val safeName = if (rawSafe.isEmpty() || rawSafe == "." || rawSafe == "..") "asset.bin" else rawSafe
        val out = File(stageDir, safeName)
        out.writeBytes(bytes)
        totalBytes += bytes.size.toLong()
        if (f === primaryModel) {
          primaryOut = out
          primaryName = name
        }
      }
      Triple(primaryOut ?: error("Missing model file"), primaryName, totalBytes)
    }.getOrElse {
      val msg = "Could not open model: ${it.message}"
      showToast(store, msg)
      postState(store) { s -> if (readBool(s, "createModalOpen", false)) s.setState("createError", msg) }
      return false
    }
    val (outFile, primaryName, totalBytes) = staged
    localOverrideSession.set(true)
    openLocalModelFile(store, Uri.fromFile(outFile).toString(), primaryName, formatBytes(totalBytes), silentLoading = false)
    showToast(
      store,
      if (files.size > 1) "Opened $primaryName with ${files.size - 1} linked asset(s)" else "Opened $primaryName locally",
    )
    return true
  }

  if (scripts.isNotEmpty()) {
    localOverrideSession.set(true)
    val primary =
      (if (entryName.isNotEmpty()) scripts.firstOrNull { it.name == entryName } else null)
        ?: pickPrimaryJsName(store, scripts)
        ?: scripts.first()
    val name = primary.name.ifEmpty { "scene.js" }
    val bytes = runCatching { readUriBytes(primary.uri) }.getOrElse {
      showToast(store, "Could not read $name: ${it.message}")
      return false
    }
    val text = String(bytes, StandardCharsets.UTF_8)
    openLocalScriptFile(store, name, text, "Initial script", silentLoading = false)
    showToast(
      store,
      if (scripts.size > 1) "Loaded $name (multi-file .js imports require a local bridge)" else "Loaded $name locally",
    )
    return true
  }

  val media = files.filter { isMedia(it.name) }
  if (media.isNotEmpty()) {
    queueCreateMediaFiles(store, media)
    postState(store) { s ->
      s.setState("createModalIntent", if (readBool(s, "hasModel", false)) "replace" else "create")
      s.setState("createTab", "media")
      s.setState("createError", "")
      s.setState("createModalOpen", "true")
    }
    return true
  }
  showToast(store, "Unsupported file: ${files.first().name}")
  return false
}

internal fun AppHostFunctions.isCreateOpenUsingBridge(store: StateStore): Boolean =
  isBridgeProjectActive(store) &&
    (readBool(store, "hasModel", false) || readStr(store, "reopenBridgeTitle", "").trim().isEmpty())

internal fun AppHostFunctions.handleCreateOpenPicked(store: StateStore, files: List<PickedFile>) {
  val wasEmpty = synchronized(createLock) { createOpenEntries.isEmpty() }
  if (wasEmpty && files.size == 1) {
    val lower = files[0].name.lowercase(Locale.US)
    if (lower.endsWith(".glb") || lower.endsWith(".js") || lower.endsWith(".mjs")) {
      if (handlePickedFiles(store, files, forceLocal = !isCreateOpenUsingBridge(store))) {
        postState(store) { it.setState("createModalOpen", "false") }
      }
      return
    }
  }
  synchronized(createLock) {
    for (f in files) {
      val name = f.name.ifEmpty { "file" }
      val idx = createOpenEntries.indexOfFirst { it.name.equals(name, ignoreCase = true) }
      val rec = QueuedCreateEntry("co_${createEntrySeq.getAndIncrement()}", name, f.uri, f)
      if (idx >= 0) createOpenEntries[idx] = rec else createOpenEntries.add(rec)
    }
  }
  syncCreateOpenUi(store)
}

internal fun AppHostFunctions.syncCreateOpenUi(store: StateStore) {
  val snapshot = synchronized(createLock) { createOpenEntries.toList() }
  val models = snapshot.filter { it.name.lowercase(Locale.US).let { l -> l.endsWith(".glb") || l.endsWith(".gltf") } }
  val scripts = snapshot.filter { it.name.lowercase(Locale.US).let { l -> l.endsWith(".js") || l.endsWith(".mjs") } }
  val primaryName = models.lastOrNull()?.name ?: pickPrimaryJsName(store, scripts.map { it.picked })?.name
  val arr = JSONArray()
  synchronized(createLock) {
    for (e in createOpenEntries) {
      e.isEntry = primaryName != null && e.name == primaryName && createOpenEntries.size > 1
      arr.put(JSONObject().put("id", e.id).put("name", e.name).put("sizeLabel", "").put("isEntry", e.isEntry))
    }
  }
  val notice =
    when {
      scripts.size > 1 && !isCreateOpenUsingBridge(store) ->
        "Single .js compiles locally; multi-file .js imports require a connected local Bridge."
      models.isEmpty() && scripts.isEmpty() && snapshot.isNotEmpty() ->
        "Add a .glb, .gltf, or .js file as the scene entry."
      else -> ""
    }
  postState(store) { s ->
    s.setState("createQueuedFiles", arr.toString())
    s.setState("createOpenNotice", notice)
  }
}

internal fun AppHostFunctions.queueCreateMediaFiles(store: StateStore, files: List<PickedFile>) {
  io.execute {
    val sized = files.map { it to queryUriSizeBytes(it.uri) }
    synchronized(createLock) {
      for ((f, sz) in sized) {
        val name = f.name.ifEmpty { "file" }
        val isPdf = name.lowercase(Locale.US).endsWith(".pdf")
        val idx = createMediaEntries.indexOfFirst { it.name.equals(name, ignoreCase = true) }
        val rec = QueuedCreateEntry("cm_${createEntrySeq.getAndIncrement()}", name, f.uri, f, isPdf = isPdf, sizeBytes = sz)
        if (idx >= 0) createMediaEntries[idx] = rec else createMediaEntries.add(rec)
      }
    }
    syncCreateMediaUi(store)
  }
}

internal fun AppHostFunctions.syncCreateMediaUi(store: StateStore) {
  val arr = JSONArray()
  synchronized(createLock) {
    for (e in createMediaEntries) {
      val szLabel = if (e.sizeBytes > 0L) formatBytes(e.sizeBytes) else ""
      arr.put(JSONObject().put("id", e.id).put("name", e.name).put("sizeLabel", szLabel).put("isPdf", e.isPdf))
    }
  }
  postState(store) { s ->
    s.setState("createMediaFiles", arr.toString())
    syncCreateMediaCapability(s)
  }
}

internal fun AppHostFunctions.syncCreateMediaCapability(store: StateStore) {
  val connected = readBool(store, "bridgeConnected", false)
  val agent = readStr(store, "bridgeAgent", "")
  val bridgeHasRunner = connected && (bridgeCapabilities.contains("coding-agent") || agent.isNotEmpty())
  val mode = readStr(store, "backendMode", "bridge")
  val directReady = mode == "direct" && isDirectReady(store)
  val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
  val (count, hasPdf, totalBytes) =
    synchronized(createLock) {
      Triple(createMediaEntries.size, createMediaEntries.any { it.isPdf }, createMediaEntries.sumOf { it.sizeBytes })
    }
  val mediaMode: String
  val hint: String
  val btnLabel: String
  val canSubmit: Boolean
  if (bridgeHasRunner) {
    mediaMode = "bridge"
    hint = ""
    btnLabel = "Build 3D Scene"
    canSubmit = count > 0
  } else if (directReady) {
    btnLabel = "Generate Draft"
    if (count == 0) {
      mediaMode = "direct-ok"
      hint = "Direct API supports up to $MAX_DIRECT_MEDIA_FILES images or PDFs (pages rasterized automatically for OpenAI/custom) with $DIRECT_MEDIA_VISUAL_TURNS visual refinement passes. For full MCP + GLB audit builds, connect a local Bridge."
      canSubmit = false
    } else if (count > MAX_DIRECT_MEDIA_FILES) {
      mediaMode = "direct-limit"
      hint = "Direct API supports up to $MAX_DIRECT_MEDIA_FILES files at once (currently $count). Remove extra files or connect a local Bridge."
      canSubmit = false
    } else if (totalBytes > MAX_DIRECT_MEDIA_TOTAL_BYTES) {
      mediaMode = "direct-limit"
      hint = "Direct API attachments exceed the 20 MB limit. Remove a file or connect a local Bridge."
      canSubmit = false
    } else {
      mediaMode = "direct-ok"
      hint =
        if (hasPdf && provider != "gemini" && provider != "anthropic") {
          "Uses Direct API (rasterizing up to $MAX_DIRECT_PDF_PAGES PDF pages per file + up to $DIRECT_MEDIA_VISUAL_TURNS visual refinement passes). For full MCP reconstruction, connect a local Bridge."
        } else {
          "Uses Direct API for a multi-pass draft (compile repair + up to $DIRECT_MEDIA_VISUAL_TURNS visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge."
        }
      canSubmit = true
    }
  } else {
    mediaMode = "offline"
    hint = "Connect a Direct API key (up to $MAX_DIRECT_MEDIA_FILES images/PDFs with visual refinement) or a local Bridge + AI runner (full MCP reconstruction)."
    btnLabel = "Build 3D Scene"
    canSubmit = false
  }
  store.setState("createMediaMode", mediaMode)
  store.setState("createMediaHint", hint)
  store.setState("createMediaBtnLabel", btnLabel)
  store.setState("createMediaCanSubmit", canSubmit.toString())
  val promptMode: String
  val promptHint: String
  val promptBtnLabel: String
  val promptCanSubmit: Boolean
  if (mode == "direct" && directReady) {
    promptMode = "direct-ok"
    promptHint = "Uses Direct API for a multi-pass 3D build (compile repair + up to $DIRECT_MEDIA_VISUAL_TURNS visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge."
    promptBtnLabel = "Generate 3D Scene"
    promptCanSubmit = true
  } else if (mode != "offline" && bridgeHasRunner) {
    promptMode = "bridge"
    promptHint = ""
    promptBtnLabel = "Build 3D Scene"
    promptCanSubmit = true
  } else {
    promptMode = "offline"
    promptHint = "Connect a Direct API key (multi-pass text-to-3D with visual refinement) or a local Bridge + AI runner (full MCP + GLB builds)."
    promptBtnLabel = "Generate 3D Scene"
    promptCanSubmit = false
  }
  store.setState("createPromptMode", promptMode)
  store.setState("createPromptHint", promptHint)
  store.setState("createPromptBtnLabel", promptBtnLabel)
  store.setState("createPromptCanSubmit", promptCanSubmit.toString())
}

internal fun AppHostFunctions.closeCreateDialog(store: StateStore) {
  sampleAduReqGen.incrementAndGet()
  val cur = pendingCompile.get()
  val restore = if (cur != null && (cur.kind == "paste" || cur.kind == "url")) clearPendingCompile(expectedToken = cur.token)?.prev else null
  synchronized(createLock) { createMediaEntries.clear() }
  postState(store) { s ->
    if (restore != null) restoreSceneSnapshot(s, restore)
    s.setState("createModalOpen", "false")
    s.setState("createUrlBusy", "false")
    s.setState("createPasteBusy", "false")
    s.setState("createMediaFiles", "[]")
    s.setState("createMediaPrompt", "")
    s.setState("createMediaWorkflow", "general")
    s.setState("createMediaSampleBusy", "false")
    s.setState("createMediaBusy", "false")
    s.setState("createPromptText", "")
    s.setState("createPromptWorkflow", "general")
    s.setState("createPromptBusy", "false")
    s.setState("createError", "")
  }
}

internal fun AppHostFunctions.closeScriptModal(store: StateStore) {
  val cur = pendingCompile.get()
  val restore = if (cur != null && cur.kind == "script") clearPendingCompile()?.prev else null
  postState(store) { s ->
    if (restore != null) restoreSceneSnapshot(s, restore)
    s.setState("scriptModalOpen", "false")
    s.setState("scriptModalBusy", "false")
    s.setState("scriptModalError", "")
    s.setState("scriptModalDiskChanged", "false")
  }
}

internal fun AppHostFunctions.compilePastedScript(store: StateStore, filename: String, code: String) {
  if (isBridgeProjectActive(store) && readStr(store, "createModalIntent", "create") == "replace") {
    val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    val body = JSONObject().put("path", filename).put("content", code).put("rebuild", true).put("summary", "Pasted $filename")
    runCatching {
        val (status, text) = httpRequest("POST", apiUrl(base, "/project/files"), mapOf("Content-Type" to "application/json"), body.toString().toByteArray(StandardCharsets.UTF_8))
        val json = runCatching { JSONObject(text) }.getOrNull()
        if (status !in 200..299) error(json?.optString("error")?.takeIf { it.isNotBlank() } ?: "HTTP $status")
        json?.optJSONObject("project")?.let { applyProject(store, it, base, preserveView = false) }
        postState(store) { s ->
          s.setState("createPasteBusy", "false")
          s.setState("createModalOpen", "false")
        }
        showToast(store, "Saved & compiled $filename")
      }
      .onFailure { err ->
        postState(store) { s ->
          s.setState("createPasteBusy", "false")
          s.setState("createError", err.message ?: err.toString())
        }
      }
    return
  }
  val prevSnap = captureSceneSnapshot(store)
  localOverrideSession.set(true)
  beginPendingCompile(store, "paste", prevSnap, filename, false)
  openLocalScriptFile(store, filename, code, "Pasted script", silentLoading = true)
}

internal fun AppHostFunctions.submitCreateFromMedia(store: StateStore, userPrompt: String) {
  if (!submitCreateMediaInFlight.compareAndSet(false, true)) return
  var nextAction: (() -> Unit)? = null
  try {
    if (readBool(store, "createMediaSampleBusy", false)) return
    if (readBool(store, "isEditing", false)) {
      postState(store) { it.setState("createError", "An AI build or edit is already running. Wait for it to finish first.") }
      return
    }
    val items = synchronized(createLock) { createMediaEntries.toList() }
    if (items.isEmpty()) return
    val connected = readBool(store, "bridgeConnected", false)
    val agent = readStr(store, "bridgeAgent", "")
    val bridgeHasRunner = connected && (bridgeCapabilities.contains("coding-agent") || agent.isNotEmpty())
    val backendMode = readStr(store, "backendMode", "bridge")
    val directReady = backendMode == "direct" && isDirectReady(store)
    val knownTotal = items.sumOf { it.sizeBytes }
    val workflow = if (readStr(store, "createMediaWorkflow", "general") == "architecture") "architecture" else "general"
    val mode =
      when {
        bridgeHasRunner -> "bridge"
        directReady && items.size <= MAX_DIRECT_MEDIA_FILES && knownTotal <= MAX_DIRECT_MEDIA_TOTAL_BYTES -> "direct-ok"
        else -> "offline"
      }
    if (mode == "offline") return
    sampleAduReqGen.incrementAndGet()
    postState(store) { s ->
      syncCreateMediaCapability(s)
      s.setState("createMediaSampleBusy", "false")
      s.setState("createMediaBusy", "true")
      s.setState("createError", "")
    }
    runCatching {
        if (mode == "bridge") {
          val picked = items.map { it.picked }
          val ok = handlePickedFiles(store, picked, forceBridge = true, forceKind = "reference", skipRebuild = true, skipApplyProject = true)
          if (!ok) error("Failed to upload reference files")
          val names = items.joinToString(", ") { "references/${it.name}" }
          val archNote =
            if (workflow == "architecture") {
              "\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks)."
            } else ""
          val fullPrompt =
            "Construct a 3D Three-Live scene from the uploaded reference file(s): $names. " +
              "Use the available MCP/validation tools to inspect and verify geometry and proportions." +
              archNote +
              if (userPrompt.isNotEmpty()) "\n\nUser instructions: $userPrompt" else ""
          synchronized(createLock) { createMediaEntries.clear() }
          localOverrideSession.set(false)
          loadedDemoId = ""
          loadedDemoSource = ""
          postState(store) { s ->
            s.setState("activeDemoId", "")
            s.setState("createMediaFiles", "[]")
            s.setState("createMediaPrompt", "")
            s.setState("createMediaWorkflow", "general")
            s.setState("createMediaBusy", "false")
            s.setState("createModalOpen", "false")
            s.setState("drawerOpen", "true")
            s.setState("activeTab", "edit")
          }
          nextAction = { runBridgeEdit(store, fullPrompt, JSONArray(), "full") }
          return@runCatching
        }
        if (mode == "direct-ok") {
          val loaded = mutableListOf<DirectMediaItem>()
          var totalBytes = 0L
          for (it in items) {
            val remaining = MAX_DIRECT_MEDIA_TOTAL_BYTES - totalBytes
            val bytes = readUriBytes(it.uri, maxBytes = remaining)
            if (bytes.isEmpty()) error("File ${it.name} is empty.")
            totalBytes += bytes.size.toLong()
            loaded.add(DirectMediaItem(it.name, bytes, it.isPdf))
          }
          val isSampleAdu = items.all { it.isSampleAdu }
          val job = DirectMediaJob(loaded, workflow, isSampleAdu)
          pendingDirectImageName = ""
          pendingDirectImageBytes = null
          pendingDirectMediaJob.set(null)
          val badge = if (items.size == 1) items[0].name else "${items.size} files"
          val fallbackPrompt =
            if (workflow == "architecture") (if (isSampleAdu) SAMPLE_ADU_PROMPT else DEFAULT_ARCH_PROMPT)
            else "Build a detailed 3D scene matching ${if (items.size == 1) "this reference image." else "these reference files."}"
          synchronized(createLock) { createMediaEntries.clear() }
          postState(store) { s ->
            s.setState("directPendingImage", badge)
            s.setState("createMediaFiles", "[]")
            s.setState("createMediaPrompt", "")
            s.setState("createMediaWorkflow", "general")
            s.setState("createMediaBusy", "false")
            s.setState("createModalOpen", "false")
            s.setState("drawerOpen", "true")
            s.setState("activeTab", "edit")
          }
          nextAction = { runDirectEdit(store, userPrompt.ifEmpty { fallbackPrompt }, JSONArray(), "full", mediaJobOverride = job) }
          return@runCatching
        }
        error("Configure a Direct API key or connect a local Bridge first.")
      }
      .onFailure { err ->
        postState(store) { s ->
          s.setState("createMediaBusy", "false")
          s.setState("createError", err.message ?: err.toString())
        }
      }
  } finally {
    submitCreateMediaInFlight.set(false)
  }
  nextAction?.invoke()
}

internal fun AppHostFunctions.submitCreateFromPrompt(store: StateStore, userPrompt: String) {
  if (!submitCreatePromptInFlight.compareAndSet(false, true)) return
  var nextAction: (() -> Unit)? = null
  try {
    if (readBool(store, "isEditing", false)) {
      postState(store) { it.setState("createError", "An AI build or edit is already running. Wait for it to finish first.") }
      return
    }
    val trimmed = userPrompt.trim()
    if (trimmed.isEmpty()) {
      postState(store) { it.setState("createError", "Describe the 3D scene you want to generate first.") }
      return
    }
    val connected = readBool(store, "bridgeConnected", false)
    val agent = readStr(store, "bridgeAgent", "")
    val bridgeHasRunner = connected && (bridgeCapabilities.contains("coding-agent") || agent.isNotEmpty())
    val backendMode = readStr(store, "backendMode", "bridge")
    val directReady = backendMode == "direct" && isDirectReady(store)
    val workflow = if (readStr(store, "createPromptWorkflow", "general") == "architecture") "architecture" else "general"
    val mode =
      when {
        backendMode == "direct" && directReady -> "direct-ok"
        backendMode != "offline" && bridgeHasRunner -> "bridge"
        else -> "offline"
      }
    if (mode == "offline") {
      postState(store) { s ->
        syncCreateMediaCapability(s)
        s.setState("createError", "Configure a Direct API key or connect a local Bridge first.")
      }
      return
    }
    postState(store) { s ->
      syncCreateMediaCapability(s)
      s.setState("createPromptText", trimmed)
      s.setState("createPromptBusy", "true")
      s.setState("createError", "")
    }
    runCatching {
        if (mode == "bridge") {
          val archNote =
            if (workflow == "architecture") {
              "\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks)."
            } else ""
          val fullPrompt =
            "Create a new 3D Three-Live scene from scratch matching the prompt below. Replace the active scene entry cleanly and use the available MCP/validation tools to inspect and verify geometry, proportions, and lighting." +
              archNote +
              "\n\nPrompt: $trimmed"
          localOverrideSession.set(false)
          loadedDemoId = ""
          loadedDemoSource = ""
          postState(store) { s ->
            s.setState("activeDemoId", "")
            s.setState("createPromptText", "")
            s.setState("createPromptWorkflow", "general")
            s.setState("createPromptBusy", "false")
            s.setState("createModalOpen", "false")
            s.setState("drawerOpen", "true")
            s.setState("activeTab", "edit")
          }
          nextAction = { runBridgeEdit(store, fullPrompt, JSONArray(), "full") }
          return@runCatching
        }
        if (mode == "direct-ok") {
          val job = DirectMediaJob(items = emptyList(), workflow = workflow, isSampleAdu = false, isPromptOnly = true)
          pendingDirectImageName = ""
          pendingDirectImageBytes = null
          pendingDirectMediaJob.set(null)
          postState(store) { s ->
            s.setState("directPendingImage", "")
            s.setState("createPromptText", "")
            s.setState("createPromptWorkflow", "general")
            s.setState("createPromptBusy", "false")
            s.setState("createModalOpen", "false")
            s.setState("drawerOpen", "true")
            s.setState("activeTab", "edit")
          }
          nextAction = { runDirectEdit(store, trimmed, JSONArray(), "full", mediaJobOverride = job) }
          return@runCatching
        }
        error("Configure a Direct API key or connect a local Bridge first.")
      }
      .onFailure { err ->
        postState(store) { s ->
          s.setState("createPromptBusy", "false")
          s.setState("createError", err.message ?: err.toString())
        }
      }
  } finally {
    submitCreatePromptInFlight.set(false)
  }
  nextAction?.invoke()
}

internal fun AppHostFunctions.fetchBridgeScriptIntoModal(store: StateStore, relPath: String, reload: Boolean) {
  val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
  val enc = relPath.replace("\\", "/").split("/").joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
  runCatching {
      val (status, text) = httpRequest("GET", apiUrl(base, "/files/$enc"))
      if (status !in 200..299) error("HTTP $status")
      postState(store) { s ->
        s.setState("scriptModalCode", text)
        s.setState("scriptModalOriginal", text)
        s.setState("scriptModalDiskChanged", "false")
        s.setState("scriptModalLoading", "false")
      }
    }
    .onFailure { err ->
      postState(store) { s ->
        if (!reload) {
          s.setState("scriptModalCode", "")
          s.setState("scriptModalOriginal", "")
        }
        s.setState("scriptModalLoading", "false")
        s.setState("scriptModalError", (if (reload) "Reload failed: " else "Failed to load $relPath: ") + (err.message ?: err))
      }
    }
}
