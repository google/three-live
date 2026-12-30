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
import com.google.aetherux.adapter.DeviceHardware
import com.google.aetherux.adapter.FilePickerOptions
import com.google.aetherux.render.HostFunctionRegistry
import org.json.JSONObject

internal fun AppHostFunctions.registerBootHandlers() {
    HostFunctionRegistry.register("studio.selectDirectProvider") { call ->
      val store = call.stateStore ?: return@register null
      val provider = normalizeProvider(call.args["provider"] ?: "gemini")
      val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
      postState(store) {
        it.setState("directProvider", provider)
        it.setState("directModel", def.model)
        it.setState("directImageModel", "")
        if (provider != "openai-compatible") it.setState("directEndpoint", "")
        updateBackendStatus(it)
      }
      null
    }

    HostFunctionRegistry.register("studio.saveDirectSettings") { call ->
      val store = call.stateStore ?: return@register null
      val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
      val endpoint = readStr(store, "directEndpoint", "").trim()
      if (endpoint.isNotEmpty() && !isAllowedDirectEndpoint(endpoint)) {
        showToast(store, "Endpoint must be https:// or http://localhost")
        return@register null
      }
      val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
      val model = readStr(store, "directModel", def.model)
      val imageModel = readStr(store, "directImageModel", "").trim()
      val apiKey = readStr(store, "directApiKey", "")
      prefs
        .edit()
        .putString("directProvider", provider)
        .putString("directEndpoint", endpoint)
        .putString("directModel", model)
        .putString("directImageModel", imageModel)
        .putString("directApiKey", apiKey)
        .putString("backendMode", "direct")
        .apply()
      postState(store) {
        val wasAutoFrame = readStr(it, "backendModalContext", "") == "auto-frame"
        val modalCtx = readStr(it, "backendModalContext", "")
        val wasCreateAi = modalCtx == "create-media" || modalCtx == "create-prompt"
        val directReady = isDirectReady(it)
        it.setState("directProvider", provider)
        it.setState("backendMode", "direct")
        it.setState("backendModalTab", "")
        it.setState("backendModalNotice", "")
        it.setState("backendModalContext", "")
        it.setState("photoError", "")
        updateBackendStatus(it)
        if (readBool(it, "photoOpen", false) || readBool(it, "photoMode", false)) {
          if (readBool(it, "photoCanPhotoreal", false) || (wasAutoFrame && directReady)) {
            it.setState("backendModalOpen", "false")
          }
          if (wasAutoFrame && directReady) {
            it.setState("frameAutoError", "")
          }
          syncPhotoStageLayout(it, readInt(it, "photoWidth", 0), readInt(it, "photoHeight", 0))
        } else if ((wasAutoFrame || wasCreateAi) && directReady) {
          if (wasAutoFrame) it.setState("frameAutoError", "")
          it.setState("backendModalOpen", "false")
        }
        showToast(
          it,
          if (wasAutoFrame && directReady) "Saved Direct API settings — ready for Auto-frame"
          else "Saved Direct API settings locally",
        )
      }
      null
    }

    HostFunctionRegistry.register("studio.selectPhotoProvider") { call ->
      val store = call.stateStore ?: return@register null
      val provider = normalizePhotoProvider(call.args["provider"] ?: "gemini").ifEmpty { "gemini" }
      prefs.edit().putString("photoProvider", provider).apply()
      postState(store) {
        it.setState("photoProvider", provider)
        it.setState("photoImageModel", "")
        updateBackendStatus(it)
      }
      null
    }

    HostFunctionRegistry.register("studio.savePhotoAiSettings") { call ->
      val store = call.stateStore ?: return@register null
      val key = readStr(store, "photoApiKey", "").trim()
      val model = readStr(store, "photoImageModel", "").trim()
      val directProv = normalizeProvider(readStr(store, "directProvider", "gemini"))
      val rawProv = normalizePhotoProvider(readStr(store, "photoProvider", ""))
      val provider = if (key.isNotEmpty()) rawProv.ifEmpty { if (directProv == "openai") "openai" else "gemini" } else ""
      prefs
        .edit()
        .putString("photoProvider", provider)
        .putString("photoImageModel", model)
        .putString("photoApiKey", key)
        .apply()
      // Preserve `backendMode` so saving Image AI settings never disrupts the Edit pane.
      postState(store) {
        it.setState("photoProvider", provider)
        it.setState("photoError", "")
        updateBackendStatus(it)
        if (readBool(it, "photoOpen", false) || readBool(it, "photoMode", false)) {
          if (readBool(it, "photoCanPhotoreal", false)) {
            it.setState("backendModalTab", "")
            it.setState("backendModalNotice", "")
            it.setState("backendModalContext", "")
            it.setState("backendModalOpen", "false")
          }
          syncPhotoStageLayout(it, readInt(it, "photoWidth", 0), readInt(it, "photoHeight", 0))
        }
      }
      showToast(
        store,
        if (key.isNotEmpty()) "Saved Photo Image AI settings locally"
        else "Cleared dedicated Photo Image AI key",
      )
      null
    }

    HostFunctionRegistry.register("studio.clearPendingImage") { call ->
      val store = call.stateStore ?: return@register null
      pendingDirectImageName = ""
      pendingDirectImageBytes = null
      pendingDirectMediaJob.set(null)
      postState(store) { it.setState("directPendingImage", "") }
      null
    }

    HostFunctionRegistry.register("studio.pickFiles") { call ->
      val store = call.stateStore ?: return@register null
      val mode = call.args["mode"] ?: "all"
      val mimes =
        when (mode) {
          "model" -> listOf("model/gltf-binary", "model/gltf+json", "text/javascript", "application/javascript", "application/octet-stream", "image/*")
          "source" -> listOf("text/javascript", "application/javascript", "text/plain")
          "reference" -> listOf("application/pdf", "image/*")
          else -> listOf("*/*")
        }
      mainHandler.post {
        DeviceHardware.showFilePicker(FilePickerOptions(mimes, multiple = true)) { files
          ->
          if (files == null) {
            showToast(store, "File picker unavailable")
          } else if (files.isNotEmpty()) {
            io.execute { handlePickedFiles(store, files) }
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.sendEdit") { call ->
      val store = call.stateStore ?: return@register null
      val prompt = readStr(store, "promptText", "").trim()
      if (prompt.isEmpty() || readBool(store, "isEditing", false)) return@register null
      val mode = readStr(store, "backendMode", "bridge")
      val connected = readBool(store, "bridgeConnected", false)
      val bridgeActive = isBridgeProjectActive(store)
      val speedMode = readStr(store, "editSpeedMode", "auto")
      val selections = readJsonArray(store, "selections")
      if (mode == "direct") {
        io.execute { runDirectEdit(store, prompt, selections, speedMode) }
        return@register null
      }
      if (mode != "bridge" || !bridgeActive) {
        postState(store) { it.setState("backendModalOpen", "true") }
        showToast(
          store,
          if (connected && !bridgeActive)
            "Demo scenes are local — switch to Direct API to edit, or reopen your Bridge project."
          else
            "Connect a bridge, configure Direct API, or use Copy Prompt.",
        )
        return@register null
      }
      io.execute { runBridgeEdit(store, prompt, selections, speedMode) }
      null
    }

    HostFunctionRegistry.register("studio.onEditResult") { call ->
      val store = call.stateStore ?: return@register null
      val depth = call.args["undoDepth"]?.toIntOrNull() ?: call.args["undoDepth"]?.toDoubleOrNull()?.toInt()
      if (depth != null && depth >= 0) {
        localPatchUndoDepth.set(depth)
        postState(store) { s ->
          val canUndo = resolveUndoTargetId(readJsonArray(s, "versions")).isNotEmpty() || depth > 0
          s.setState("canUndo", canUndo.toString())
        }
      }
      val pending = pendingEdit.getAndSet(null)
      if (pending != null) {
        pending.receipt = call.args
        pending.latch.countDown()
      } else {
        val op = call.args["op"] ?: ""
        if (op.isNotEmpty() && op != "undo") {
          if (call.args["applied"] == "true") showToast(store, "Patch applied ($op)")
          else
            call.args["error"]
              ?.takeIf { it.isNotEmpty() }
              ?.let { reportPatchFailure(store, "Patch error", it) }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.restoreVersion") { call ->
      val store = call.stateStore ?: return@register null
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      postState(store) { it.setState("historyOpen", "false") }
      val versionId = call.args["versionId"] ?: return@register null
      io.execute { restoreVersion(store, versionId) }
      null
    }

    HostFunctionRegistry.register("studio.undoVersion") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { it.setState("historyOpen", "false") }
      io.execute {
        val versions = readJsonArray(store, "versions")
        val targetId = resolveUndoTargetId(versions)
        if (targetId.isNotEmpty()) {
          restoreVersion(store, targetId)
          return@execute
        }
        if (!isBridgeProjectActive(store) && localPatchUndoDepth.get() > 0) {
          val ok = runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }.isSuccess
          if (ok) showToast(store, "Undid last patch")
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.copyPrompt") { call ->
      val store = call.stateStore ?: return@register null
      val text = buildCopyPrompt(store)
      if (text.isEmpty()) return@register null
      val cm = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      if (cm != null) {
        cm.setPrimaryClip(ClipData.newPlainText("Three-Live Studio Prompt", text))
        showToast(store, "Copied context prompt")
      }
      null
    }

    HostFunctionRegistry.register("studio.openUrl") { call ->
      val url = call.args["url"]?.trim() ?: return@register null
      if (!url.startsWith("https://") && !url.startsWith("http://")) return@register null
      runCatching {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        appContext.startActivity(intent)
      }
      null
    }
}
