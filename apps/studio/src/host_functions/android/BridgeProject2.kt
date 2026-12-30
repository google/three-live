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

import com.google.aetherux.render.StateStore
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.Callable
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.runBridgeEdit(store: StateStore, prompt: String, selections: JSONArray, speedMode: String) {
  cancelActiveDirectMediaBuild(store, resetEditing = true)
  val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
  val first = selections.optJSONObject(0)
  val body = JSONObject()
    .put("prompt", prompt)
    .put("selection", selections)
    .put(
      "hitPoint",
      if (first != null) JSONObject().put("x", first.optDouble("hitX")).put("y", first.optDouble("hitY")).put("z", first.optDouble("hitZ"))
      else JSONObject.NULL,
    )
    .put(
      "camera",
      JSONObject()
        .put("orbit", readStr(store, "lastCameraOrbit", ""))
        .put("navigation", readStr(store, "navigation", "orbit"))
        .put("bookmark", readStr(store, "activeBookmark", "")),
    )
    .put("mode", if (speedMode == "fast") "patch" else speedMode)

  activeSseConn.getAndSet(null)?.disconnect()
  activeBridgePatchFuture.getAndSet(null)?.cancel(false)
  postState(store) { s ->
    s.setState("isEditing", "true")
    s.setState("editError", "")
    s.setState("editSteps", JSONArray().put(JSONObject().put("id", "0").put("message", "Starting edit...").put("status", "running")).toString())
    s.setState("editLogs", "[]")
  }
  runCatching {
      val (code, text) = httpRequest("POST", apiUrl(base, "/edit"), mapOf("Content-Type" to "application/json"), body.toString().toByteArray(StandardCharsets.UTF_8))
      val data = runCatching { JSONObject(text) }.getOrNull()
      if (code !in 200..299 || data == null) error(data?.optString("error") ?: "HTTP $code")
      val streamUrl = apiUrl(base, data.optString("streamUrl"))
      val conn = (URL(streamUrl).openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        setRequestProperty("Accept", "text/event-stream")
        connectTimeout = 15_000
        readTimeout = 0
      }
      activeSseConn.set(conn)
      var lastSeq = 0
      try {
        BufferedReader(InputStreamReader(conn.inputStream, StandardCharsets.UTF_8)).use { reader ->
          while (true) {
            val line = reader.readLine() ?: break
            if (!line.startsWith("data:")) continue
            val payload = line.removePrefix("data:").trim()
            val ev = runCatching { JSONObject(payload) }.getOrNull() ?: continue
            val seq = ev.optInt("seq", 0)
            if (seq > 0) {
              if (seq <= lastSeq) continue
              lastSeq = seq
            }
            handleSseEvent(store, ev, base)
            val t = ev.optString("type")
            if (t == "ready" || t == "error") break
          }
        }
      } finally {
        activeSseConn.compareAndSet(conn, null)
        conn.disconnect()
      }
    }
    .onFailure { err ->
      postState(store) { s ->
        s.setState("isEditing", "false")
        s.setState("editError", err.message ?: err.toString())
        s.setState("editSteps", JSONArray().put(JSONObject().put("id", "err").put("message", "Failed").put("status", "error")).toString())
      }
    }
}

internal fun AppHostFunctions.handleSseEvent(store: StateStore, ev: JSONObject, base: String) {
  when (ev.optString("type")) {
    "status" -> setEditStep(store, ev.optString("message", "Working..."), "running")
    "log" -> postState(store) { s ->
      val logs = parseStringArray(readStr(s, "editLogs", "[]")).toMutableList()
      logs.add(ev.optString("line", ""))
      while (logs.size > 10) logs.removeAt(0)
      s.setState("editLogs", JSONArray(logs).toString())
    }
    "patch" -> {
      val payload = ev.opt("payload") ?: return
      val obj =
        runCatching {
            val parsed = if (payload is JSONObject) JSONObject(payload.toString()) else JSONObject(payload.toString())
            if (!parsed.has("autoAccept")) parsed.put("autoAccept", true)
            parsed
          }
          .getOrNull()
      val future =
        io.submit(
          Callable<Result<Map<String, String>>> {
            if (obj == null) Result.failure(IllegalArgumentException("Invalid patch payload from bridge"))
            else runCatching { dispatchSceneEdit(store, obj) }
          },
        )
      activeBridgePatchFuture.getAndSet(future)?.cancel(false)
    }
    "ready" -> {
      val prevModelUrl = readStr(store, "modelUrl", "")
      val proj = ev.optJSONObject("project")
      val rawNextGlb = proj?.let { optNullableString(it, "glbUrl") } ?: ""
      val nextGlbUrl = if (rawNextGlb.isNotEmpty()) apiUrl(base, rawNextGlb) else ""
      proj?.let { applyProject(store, it, base, preserveView = true) }
      val patchFuture = activeBridgePatchFuture.getAndSet(null)
      val expectsLivePatch =
        patchFuture != null &&
          (ev.optBoolean("fastPatch", false) || nextGlbUrl.isEmpty() || nextGlbUrl == prevModelUrl)
      if (expectsLivePatch) {
        setEditStep(store, "Applying fast patch...", "running")
        val outcome = runCatching { patchFuture.get() }.getOrElse { Result.failure(it) }
        val receipt = outcome.getOrNull()
        if (receipt != null && receipt["applied"] == "true") {
          val msg = ev.optString("message", "Applied fast patch")
          setEditStep(store, msg, "done")
          postState(store) {
            it.setState("isEditing", "false")
            it.setState("editError", "")
            it.setState("promptText", "")
          }
          showToast(store, msg)
        } else {
          val errMsg =
            receipt?.get("error")?.takeIf { it.isNotEmpty() }
              ?: outcome.exceptionOrNull()?.message
              ?: "Fast patch was rejected by viewer"
          setEditStep(store, "Patch failed", "error")
          postState(store) {
            it.setState("isEditing", "false")
            it.setState("editError", "Patch error: $errMsg")
          }
          showToast(store, "Patch error: $errMsg")
        }
      } else {
        setEditStep(store, ev.optString("message", "Updated"), "done")
        postState(store) {
          it.setState("isEditing", "false")
          it.setState("editError", "")
          it.setState("promptText", "")
        }
        showToast(store, ev.optString("message", "Scene updated"))
      }
    }
    "error" -> {
      activeBridgePatchFuture.getAndSet(null)?.cancel(false)
      setEditStep(store, "Failed", "error")
      postState(store) {
        it.setState("isEditing", "false")
        it.setState("editError", ev.optString("message", "Edit failed"))
      }
    }
  }
}

internal fun AppHostFunctions.buildCopyPrompt(store: StateStore): String {
  val lines = mutableListOf<String>()
  val prompt = readStr(store, "promptText", "").trim()
  if (prompt.isNotEmpty()) lines.add(prompt)
  val sels = readJsonArray(store, "selections")
  if (sels.length() > 0) {
    lines.add("")
    lines.add("Target meshes:")
    for (i in 0 until sels.length()) {
      val s = sels.optJSONObject(i) ?: continue
      lines.add(String.format(Locale.US, "- @%s (%.3f, %.3f, %.3f)", s.optString("mesh"), s.optDouble("hitX"), s.optDouble("hitY"), s.optDouble("hitZ")))
    }
  }
  val camParts = mutableListOf("mode=${readStr(store, "navigation", "orbit")}")
  readStr(store, "lastCameraOrbit", "").takeIf { it.isNotEmpty() }?.let { camParts.add("orbit=$it") }
  readStr(store, "activeBookmark", "").takeIf { it.isNotEmpty() }?.let { camParts.add("bookmark=$it") }
  lines.add("")
  lines.add("Camera: ${camParts.joinToString(", ")}")
  return lines.joinToString("\n").trim()
}
