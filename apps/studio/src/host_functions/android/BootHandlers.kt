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

import android.content.Intent
import android.net.Uri
import com.google.aetherux.adapter.DeviceHardware
import com.google.aetherux.adapter.FilePickerOptions
import com.google.aetherux.render.HostFunctionRegistry
import java.util.Locale
import org.json.JSONObject

internal fun AppHostFunctions.registerBootHandlers() {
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

    HostFunctionRegistry.registerAsync("studio.host.openUrl") { call, cb ->
      val raw = parseCallArgs(call).optString("url", "")
      val hasBadChar = raw.any { it.code <= 0x1F || it.code == 0x7F || it == '\\' }
      val url = raw.trim()
      val lower = url.lowercase(Locale.ROOT)
      val afterScheme =
        when {
          lower.startsWith("https://") -> url.substring(8)
          lower.startsWith("http://") -> url.substring(7)
          else -> ""
        }
      val authEnd = afterScheme.indexOfFirst { it == '/' || it == '?' || it == '#' }
      val authority = if (authEnd >= 0) afterScheme.substring(0, authEnd) else afterScheme
      if (hasBadChar || afterScheme.isEmpty() || authority.isEmpty() || authority.contains('@')) {
        completeJson(cb, JSONObject().put("ok", false))
        return@registerAsync
      }
      val ok =
        runCatching {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            appContext.startActivity(intent)
          }
          .isSuccess
      completeJson(cb, JSONObject().put("ok", ok))
    }
}
