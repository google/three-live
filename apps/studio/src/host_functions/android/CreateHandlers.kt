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
import com.google.aetherux.adapter.DeviceHardware
import com.google.aetherux.adapter.FilePickerOptions
import com.google.aetherux.adapter.PickedFile
import com.google.aetherux.render.HostFunctionRegistry
import java.io.File
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.registerCreateHandlers() {
    HostFunctionRegistry.register("studio.openCreateDialog") { call ->
      val store = call.stateStore ?: return@register null
      val intent = if (call.args["intent"] == "replace") "replace" else "create"
      val rawTab = call.args["tab"] ?: "open"
      val tab = if (rawTab == "prompt" || rawTab == "paste" || rawTab == "media") rawTab else "open"
      sampleAduReqGen.incrementAndGet()
      synchronized(createLock) {
        createOpenEntries.clear()
        createMediaEntries.clear()
      }
      postState(store) { s ->
        s.setState("createModalIntent", intent)
        s.setState("createTab", tab)
        s.setState("createQueuedFiles", "[]")
        s.setState("createOpenNotice", "")
        s.setState("createUrl", "")
        s.setState("createUrlBusy", "false")
        s.setState("createError", "")
        s.setState("createPasteBusy", "false")
        s.setState("createMediaFiles", "[]")
        s.setState("createMediaPrompt", "")
        s.setState("createMediaWorkflow", "general")
        s.setState("createMediaSampleBusy", "false")
        s.setState("createMediaBusy", "false")
        s.setState("createPromptText", "")
        s.setState("createPromptWorkflow", "general")
        s.setState("createPromptBusy", "false")
        s.setState("historyOpen", "false")
        s.setState("layersOpen", "false")
        s.setState("sunOpen", "false")
        s.setState("createModalOpen", "true")
        syncCreateMediaCapability(s)
      }
      null
    }

    HostFunctionRegistry.register("studio.closeCreateDialog") { call ->
      val store = call.stateStore ?: return@register null
      closeCreateDialog(store)
      null
    }

    HostFunctionRegistry.register("studio.pickCreateFiles") { call ->
      val store = call.stateStore ?: return@register null
      val kind = call.args["kind"] ?: "open"
      val mimes =
        if (kind == "media") listOf("image/*", "application/pdf")
        else listOf("model/gltf-binary", "model/gltf+json", "text/javascript", "application/javascript", "application/octet-stream", "image/*", "*/*")
      mainHandler.post {
        DeviceHardware.showFilePicker(FilePickerOptions(mimes, multiple = true)) { files ->
          if (files == null) {
            showToast(store, "File picker unavailable")
            return@showFilePicker
          }
          if (files.isEmpty()) return@showFilePicker
          postState(store) { it.setState("createError", "") }
          if (kind == "media") {
            queueCreateMediaFiles(store, files)
          } else {
            io.execute { handleCreateOpenPicked(store, files) }
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.removeCreateFile") { call ->
      val store = call.stateStore ?: return@register null
      if (readBool(store, "createMediaBusy", false)) return@register null
      val kind = call.args["kind"] ?: "open"
      if (kind == "media" && call.args["all"] == "true") {
        sampleAduReqGen.incrementAndGet()
        synchronized(createLock) { createMediaEntries.clear() }
        postState(store) { it.setState("createMediaSampleBusy", "false") }
        syncCreateMediaUi(store)
        return@register null
      }
      val id = call.args["id"] ?: return@register null
      synchronized(createLock) {
        if (kind == "media") createMediaEntries.removeAll { it.id == id }
        else createOpenEntries.removeAll { it.id == id }
      }
      if (kind == "media") syncCreateMediaUi(store) else syncCreateOpenUi(store)
      null
    }

    HostFunctionRegistry.register("studio.setCreateMediaWorkflow") { call ->
      val store = call.stateStore ?: return@register null
      if (readBool(store, "createMediaBusy", false)) return@register null
      val raw = (call.args["workflow"] ?: "general").trim().lowercase(Locale.US)
      val wf = if (raw == "architecture") "architecture" else "general"
      postState(store) { s ->
        s.setState("createMediaWorkflow", wf)
        syncCreateMediaCapability(s)
      }
      null
    }

    HostFunctionRegistry.register("studio.loadSampleAduDrawings") { call ->
      val store = call.stateStore ?: return@register null
      val reqGen = sampleAduReqGen.incrementAndGet()
      postState(store) { s ->
        s.setState("createMediaSampleBusy", "true")
        s.setState("createError", "")
      }
      io.execute {
        runCatching {
            val raw =
              runCatching {
                  appContext.assets.open("samples/pacific-adu/manifest.json").bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
                }
                .getOrNull() ?: error("Sample ADU drawings are not bundled in this build.")
            val manifest = JSONObject(raw)
            val sheets = manifest.optJSONArray("sheets") ?: error("Sample ADU manifest contains no sheets.")
            val outDir = File(appContext.cacheDir, "samples/pacific-adu").apply { mkdirs() }
            val outDirCanon = outDir.canonicalPath + File.separator
            val loaded = mutableListOf<QueuedCreateEntry>()
            for (i in 0 until sheets.length()) {
              val sh = sheets.optJSONObject(i) ?: continue
              val fname = sh.optString("file", "").trim()
              if (fname.isEmpty() || fname == "." || fname.contains("/") || fname.contains("\\") || fname.contains("..")) continue
              val dest = File(outDir, fname)
              if (!dest.canonicalPath.startsWith(outDirCanon)) continue
              val bytes = appContext.assets.open("samples/pacific-adu/$fname").use { it.readBytes() }
              dest.writeBytes(bytes)
              val uri = Uri.fromFile(dest).toString()
              loaded.add(
                QueuedCreateEntry(
                  id = "cm_${createEntrySeq.getAndIncrement()}",
                  name = fname,
                  uri = uri,
                  picked = PickedFile(uri, fname),
                  isPdf = false,
                  sizeBytes = bytes.size.toLong(),
                  isSampleAdu = true,
                )
              )
            }
            if (loaded.isEmpty()) error("Sample ADU manifest contains no valid sheets.")
            val accepted =
              synchronized(createLock) {
                if (reqGen != sampleAduReqGen.get()) return@synchronized false
                createMediaEntries.clear()
                createMediaEntries.addAll(loaded)
                true
              }
            if (!accepted) return@execute
            val filesJson = JSONArray().apply {
              for (e in loaded) {
                put(JSONObject().put("id", e.id).put("name", e.name).put("sizeLabel", formatBytes(e.sizeBytes)).put("isPdf", false))
              }
            }.toString()
            postState(store) { s ->
              if (reqGen != sampleAduReqGen.get()) return@postState
              s.setState("createMediaFiles", filesJson)
              s.setState("createMediaWorkflow", "architecture")
              if (readStr(s, "createMediaPrompt", "").trim().isEmpty()) {
                s.setState("createMediaPrompt", SAMPLE_ADU_PROMPT)
              }
              s.setState("createMediaSampleBusy", "false")
              syncCreateMediaCapability(s)
              showToast(s, "Loaded ${loaded.size} Pacific ADU sample sheets (Architecture mode)")
            }
          }
          .onFailure { err ->
            if (reqGen != sampleAduReqGen.get()) return@onFailure
            postState(store) { s ->
              if (reqGen != sampleAduReqGen.get()) return@postState
              s.setState("createMediaSampleBusy", "false")
              s.setState("createError", err.message ?: err.toString())
            }
          }
      }
      null
    }

    HostFunctionRegistry.register("studio.submitCreateFiles") { call ->
      val store = call.stateStore ?: return@register null
      val snapshot = synchronized(createLock) { createOpenEntries.toList() }
      if (snapshot.isEmpty()) return@register null
      val hasEntry = snapshot.any {
        val l = it.name.lowercase(Locale.US)
        l.endsWith(".glb") || l.endsWith(".gltf") || l.endsWith(".js") || l.endsWith(".mjs")
      }
      if (!hasEntry) {
        postState(store) { it.setState("createError", "Add a .glb, .gltf, or .js file as the scene entry.") }
        return@register null
      }
      val entryName = snapshot.firstOrNull { it.isEntry }?.name ?: ""
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      io.execute {
        val picked = snapshot.map { it.picked }
        val ok = handlePickedFiles(store, picked, entryName = entryName, forceLocal = !isCreateOpenUsingBridge(store))
        if (ok) {
          synchronized(createLock) { createOpenEntries.clear() }
          postState(store) { s ->
            s.setState("createQueuedFiles", "[]")
            s.setState("createOpenNotice", "")
            s.setState("createModalOpen", "false")
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.openFromUrl") { call ->
      val store = call.stateStore ?: return@register null
      val raw = (call.args["url"] ?: readStr(store, "createUrl", "")).trim()
      if (raw.isEmpty()) {
        postState(store) { it.setState("createError", "Enter a .glb, .gltf, or .js URL") }
        return@register null
      }
      postState(store) { s ->
        s.setState("createUrl", raw)
        s.setState("createUrlBusy", "true")
        s.setState("createError", "")
      }
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      io.execute { openSceneFromUrl(store, raw) }
      null
    }

    HostFunctionRegistry.register("studio.loadStarterScript") { call ->
      val store = call.stateStore ?: return@register null
      io.execute {
        val list = synchronized(demoCatalog) { demoCatalog.toList() }.ifEmpty { loadDemoManifest() }
        val preset = list.firstOrNull { it.id == "espresso" } ?: list.firstOrNull { it.featured } ?: list.firstOrNull()
        if (preset == null) {
          postState(store) { it.setState("createError", "No example scenes are available") }
          return@execute
        }
        val code = readDemoSource(preset)
        if (code == null) {
          postState(store) { it.setState("createError", "Could not load ${preset.file}") }
          return@execute
        }
        postState(store) { s ->
          s.setState("createPasteFilename", preset.file)
          s.setState("createPasteCode", code)
          s.setState("createError", "")
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.compilePastedScript") { call ->
      val store = call.stateStore ?: return@register null
      val code = call.args["code"]?.takeIf { it.isNotEmpty() } ?: readStr(store, "createPasteCode", "")
      if (code.isBlank()) {
        postState(store) { it.setState("createError", "Paste a Three.js script first") }
        return@register null
      }
      val rawName = (call.args["filename"] ?: readStr(store, "createPasteFilename", "scene.js")).trim().ifEmpty { "scene.js" }
      val filename = if (rawName.lowercase(Locale.US).endsWith(".js") || rawName.lowercase(Locale.US).endsWith(".mjs")) rawName else "$rawName.js"
      postState(store) { s ->
        s.setState("createPasteFilename", filename)
        s.setState("createPasteCode", code)
        s.setState("createPasteBusy", "true")
        s.setState("createError", "")
      }
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      io.execute { compilePastedScript(store, filename, code) }
      null
    }

    HostFunctionRegistry.register("studio.setCreatePromptWorkflow") { call ->
      val store = call.stateStore ?: return@register null
      if (readBool(store, "createPromptBusy", false)) return@register null
      val raw = (call.args["workflow"] ?: "general").trim().lowercase(Locale.US)
      val wf = if (raw == "architecture") "architecture" else "general"
      postState(store) { s ->
        s.setState("createPromptWorkflow", wf)
        syncCreateMediaCapability(s)
      }
      null
    }

    HostFunctionRegistry.register("studio.submitCreateFromPrompt") { call ->
      val store = call.stateStore ?: return@register null
      val prompt = (call.args["prompt"] ?: readStr(store, "createPromptText", "")).trim()
      io.execute { submitCreateFromPrompt(store, prompt) }
      null
    }

    HostFunctionRegistry.register("studio.submitCreateFromMedia") { call ->
      val store = call.stateStore ?: return@register null
      val prompt = (call.args["prompt"] ?: readStr(store, "createMediaPrompt", "")).trim()
      io.execute { submitCreateFromMedia(store, prompt) }
      null
    }

    HostFunctionRegistry.register("studio.openScriptModal") { call ->
      val store = call.stateStore ?: return@register null
      val requested = (call.args["path"] ?: readStr(store, "entryFile", "")).trim()
      val bridgeActive = isBridgeProjectActive(store)
      val bridgeScript = bridgeActive && requested.isNotEmpty()
      postState(store) { s ->
        s.setState("scriptModalPath", requested.ifEmpty { "scene.js" })
        s.setState("scriptModalIsBridge", bridgeScript.toString())
        s.setState("scriptModalDiskChanged", "false")
        s.setState("scriptModalError", "")
        s.setState("scriptModalBusy", "false")
        s.setState("scriptModalOpen", "true")
        if (bridgeActive && requested.isNotEmpty()) {
          s.setState("scriptModalLoading", "true")
        } else {
          val code = readStr(s, "inlineCode", "")
          s.setState("scriptModalCode", code)
          s.setState("scriptModalOriginal", code)
          s.setState("scriptModalLoading", "false")
        }
      }
      if (bridgeActive && requested.isNotEmpty()) {
        io.execute { fetchBridgeScriptIntoModal(store, requested, reload = false) }
      }
      null
    }

    HostFunctionRegistry.register("studio.closeScriptModal") { call ->
      val store = call.stateStore ?: return@register null
      closeScriptModal(store)
      null
    }

    HostFunctionRegistry.register("studio.downloadScript") { call ->
      val store = call.stateStore ?: return@register null
      val code = call.args["code"] ?: readStr(store, "scriptModalCode", "")
      val rawName = (call.args["filename"] ?: readStr(store, "scriptModalPath", "scene.js")).substringAfterLast('/').ifBlank { "scene.js" }
      io.execute { shareTextScript(store, code, rawName) }
      null
    }

    HostFunctionRegistry.register("studio.reloadScriptFromDisk") { call ->
      val store = call.stateStore ?: return@register null
      val target = readStr(store, "scriptModalPath", "").ifEmpty { readStr(store, "entryFile", "") }
      if (!isBridgeProjectActive(store) || target.isEmpty()) return@register null
      postState(store) { s ->
        s.setState("scriptModalLoading", "true")
        s.setState("scriptModalError", "")
      }
      io.execute { fetchBridgeScriptIntoModal(store, target, reload = true) }
      null
    }

    HostFunctionRegistry.register("studio.recompileScript") { call ->
      val store = call.stateStore ?: return@register null
      val code = call.args["code"]?.takeIf { it.isNotEmpty() } ?: readStr(store, "scriptModalCode", "")
      val target = (call.args["path"] ?: readStr(store, "scriptModalPath", "")).trim().ifEmpty {
        readStr(store, "entryFile", "").ifEmpty { "scene.js" }
      }
      if (code.isBlank()) {
        postState(store) { it.setState("scriptModalError", "Script is empty") }
        return@register null
      }
      postState(store) { s ->
        s.setState("scriptModalCode", code)
        s.setState("scriptModalBusy", "true")
        s.setState("scriptModalError", "")
      }
      io.execute { recompileScript(store, target, code) }
      null
    }

    HostFunctionRegistry.register("studio.onSceneError") { call ->
      val store = call.stateStore ?: return@register null
      val msg = (call.args["message"] ?: "Failed to load scene").trim()
      handleSceneCompileError(store, msg)
      null
    }
}
