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

import android.content.Context
import android.content.Intent
import android.net.Uri
import com.google.aetherux.render.StateStore
import java.io.File
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import org.json.JSONObject

internal fun AppHostFunctions.notifyScriptModalDiskChange(store: StateStore, base: String) {
  val target = readStr(store, "scriptModalPath", "").ifEmpty { readStr(store, "entryFile", "") }
  if (target.isEmpty()) return
  val enc = target.replace("\\", "/").split("/").joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
  val (status, text) = runCatching { httpRequest("GET", apiUrl(base, "/files/$enc")) }.getOrNull() ?: return
  if (status !in 200..299) return
  postState(store) { s ->
    if (!readBool(s, "scriptModalOpen", false)) return@postState
    val orig = readStr(s, "scriptModalOriginal", "")
    val cur = readStr(s, "scriptModalCode", "")
    if (text == orig) return@postState
    if (cur == orig) {
      s.setState("scriptModalCode", text)
      s.setState("scriptModalOriginal", text)
      s.setState("scriptModalDiskChanged", "false")
    } else {
      s.setState("scriptModalDiskChanged", "true")
    }
  }
}

internal fun AppHostFunctions.recompileScript(store: StateStore, target: String, code: String) {
  val baseName = target.substringAfterLast('/')
  if (isBridgeProjectActive(store)) {
    val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    val entry = readStr(store, "entryFile", "").trim()
    val isEntry =
      if (entry.isNotEmpty()) entry.replace("\\", "/") == target.replace("\\", "/")
      else readStr(store, "modelFile", "").trim().isEmpty()
    val body = JSONObject().put("path", target).put("content", code).put("activate", isEntry).put("rebuild", true).put("summary", "Edited $baseName")
    runCatching {
        val (status, text) = httpRequest("POST", apiUrl(base, "/project/files"), mapOf("Content-Type" to "application/json"), body.toString().toByteArray(StandardCharsets.UTF_8))
        val json = runCatching { JSONObject(text) }.getOrNull()
        if (status !in 200..299) error(json?.optString("error")?.takeIf { it.isNotBlank() } ?: "HTTP $status")
        json?.optJSONObject("project")?.let { applyProject(store, it, base, preserveView = true) }
        postState(store) { s ->
          s.setState("scriptModalOriginal", code)
          s.setState("scriptModalDiskChanged", "false")
          s.setState("scriptModalBusy", "false")
          s.setState("scriptModalOpen", "false")
        }
        showToast(store, "Saved & recompiled $baseName")
      }
      .onFailure { err ->
        postState(store) { s ->
          s.setState("scriptModalBusy", "false")
          s.setState("scriptModalError", err.message ?: err.toString())
        }
      }
    return
  }
  val prev = captureSceneSnapshot(store)
  beginPendingCompile(store, "script", prev, target, true, code)
  scriptCompileStartedAt.set(System.currentTimeMillis())
  val same = readStr(store, "inlineCode", "") == code
  postState(store) { s ->
    s.setState("modelUrl", "")
    s.setState("inlineCode", if (same) "" else code)
    s.setState("entryFile", target)
    s.setState("modelFile", "")
    s.setState("canShareLink", "true")
  }
  if (same) {
    mainHandler.postDelayed({ postState(store) { it.setState("inlineCode", code) } }, 16L)
  }
}

internal fun AppHostFunctions.exportCurrentScript(store: StateStore, entry: String) {
  var code = readStr(store, "inlineCode", "")
  if (code.isBlank() && isBridgeProjectActive(store) && entry.isNotBlank()) {
    val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    val enc = entry.replace("\\", "/").split("/").joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
    val (status, text) = runCatching { httpRequest("GET", apiUrl(base, "/files/$enc")) }.getOrNull() ?: (0 to "")
    if (status in 200..299) code = text
  }
  if (code.isBlank()) {
    showToast(store, "No scene script available")
    return
  }
  shareTextScript(store, code, entry.substringAfterLast('/').ifBlank { "scene.js" })
}

internal fun AppHostFunctions.shareTextScript(store: StateStore, code: String, filename: String) {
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
              type = "text/javascript"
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
    .onFailure { copyToClipboard(store, code, "Copied $filename to clipboard") }
}
