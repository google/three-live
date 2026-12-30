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
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONArray
import org.json.JSONObject

private const val MAX_INLINE_PROJECT_BYTES = 180_000

internal fun AppHostFunctions.reportPatchFailure(store: StateStore, prefix: String, errMsg: String?) {
  val msg = errMsg?.takeIf { it.isNotEmpty() } ?: "Fast patch was rejected by viewer"
  postState(store) { it.setState("editError", "$prefix: $msg") }
  showToast(store, "$prefix: $msg")
}

internal val localOverrideSession = AtomicBoolean(false)

internal fun AppHostFunctions.isBridgeProjectActive(store: StateStore): Boolean =
  readBool(store, "bridgeConnected", false) &&
    readStr(store, "activeDemoId", "").isBlank() &&
    !localOverrideSession.get()

// TEMPORARY(S4a->S5): Delegates remaining host-side callers to `src/lib/bridge_client.mjs`.
@Suppress("UNUSED_PARAMETER")
internal fun AppHostFunctions.syncBridgeContext(store: StateStore, selections: JSONArray) {
  emitHostEvent(JSONObject().put("type", "syncBridgeContext"))
}

// TEMPORARY(S4a->S5): Delegates remaining host-side callers (direct_edit,
// recompileScript, compilePastedScript, restoreVersion, handlePickedFiles)
// to `src/lib/project_lifecycle.mjs`.
@Suppress("UNUSED_PARAMETER")
internal fun AppHostFunctions.applyProject(store: StateStore, project: JSONObject, base: String, preserveView: Boolean) {
  val encodedBytes = project.toString().toByteArray(StandardCharsets.UTF_8).size
  if (encodedBytes in 1..MAX_INLINE_PROJECT_BYTES) {
    emitHostEvent(
      JSONObject()
        .put("type", "applyProject")
        .put("project", project)
        .put("base", base)
        .put("preserveView", preserveView)
    )
  } else {
    emitHostEvent(
      JSONObject()
        .put("type", "reloadBridgeProject")
        .put("base", base)
        .put("preserveView", preserveView)
    )
  }
}

// TEMPORARY(S4a->S5): Delegates `sendEdit` / `submitCreate*` bridge edits to
// `src/lib/bridge_client.mjs`.
internal fun AppHostFunctions.runBridgeEdit(store: StateStore, prompt: String, selections: JSONArray, speedMode: String) {
  cancelActiveDirectMediaBuild(store, resetEditing = true)
  emitHostEvent(
    JSONObject()
      .put("type", "startBridgeEdit")
      .put("prompt", prompt)
      .put("selections", selections)
      .put("mode", if (speedMode == "fast") "patch" else speedMode)
  )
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

internal fun AppHostFunctions.applyPatchProjectMetadata(store: StateStore, project: JSONObject, base: String) {
  val files = JSONArray()
  val refFiles = JSONArray()
  val sourceFiles = JSONArray()
  val rawFiles = project.optJSONArray("files") ?: JSONArray()
  for (i in 0 until rawFiles.length()) {
    val f = rawFiles.optJSONObject(i) ?: continue
    val bytes = f.optLong("bytes", 0L)
    val kind = f.optString("kind", "other")
    val item =
      JSONObject()
        .put("path", f.optString("path"))
        .put("name", f.optString("name"))
        .put("kind", kind)
        .put("bytes", bytes)
        .put("sizeLabel", formatBytes(bytes))
        .put("url", apiUrl(base, f.optString("url")))
    files.put(item)
    if (kind == "reference") refFiles.put(item)
    if (kind == "source") sourceFiles.put(item)
  }
  val exports = JSONArray()
  val extraExports = JSONArray()
  var primaryGlbUrl = ""
  var primaryGlbSize = formatBytes(project.optLong("modelBytes", 0L))
  val rawExports = project.optJSONArray("exports") ?: JSONArray()
  for (i in 0 until rawExports.length()) {
    val ex = rawExports.optJSONObject(i) ?: continue
    val id = ex.optString("id")
    val sizeLabel = formatBytes(ex.optLong("bytes", 0L))
    val resolvedUrl = apiUrl(base, ex.optString("url"))
    val item =
      JSONObject()
        .put("id", id)
        .put("label", ex.optString("label"))
        .put("filename", ex.optString("filename"))
        .put("sizeLabel", sizeLabel)
        .put("url", resolvedUrl)
    exports.put(item)
    if (id == "primary") {
      primaryGlbUrl = resolvedUrl
      primaryGlbSize = sizeLabel
    } else {
      extraExports.put(item)
    }
  }
  val versions = JSONArray()
  val rawVersions = project.optJSONArray("versions") ?: JSONArray()
  for (i in 0 until rawVersions.length()) {
    val v = rawVersions.optJSONObject(i) ?: continue
    val active = v.optBoolean("active")
    val glb = v.optString("glbUrl", "")
    val parentVal: Any =
      if (v.has("parentId")) {
        if (v.isNull("parentId")) JSONObject.NULL
        else v.optString("parentId", "").trim().ifEmpty { JSONObject.NULL }
      } else if (i > 0) {
        rawVersions.optJSONObject(i - 1)?.optString("id", "")?.ifEmpty { null } ?: JSONObject.NULL
      } else {
        JSONObject.NULL
      }
    versions.put(
      JSONObject()
        .put("id", v.optString("id"))
        .put("label", v.optString("label", v.optString("id")))
        .put("parentId", parentVal)
        .put("summary", v.optString("summary", ""))
        .put("glbUrl", if (glb.isNotEmpty()) apiUrl(base, glb) else "")
        .put("active", active)
    )
  }
  val currentPending = project.optJSONArray("pendingPatches")
  synchronized(activeBridgePendingPatches) {
    activeBridgePendingPatches.clear()
    if (currentPending != null) {
      for (i in 0 until currentPending.length()) {
        currentPending.optJSONObject(i)?.let { activeBridgePendingPatches.add(it.toString()) }
      }
    }
  }
  val canUndoByVersion = resolveUndoTargetId(versions).isNotEmpty()
  val entryFileStr = project.optString("entryFile", "")
  val canShareBridge = canShareBridgeEntry(entryFileStr, sourceFiles)
  postState(store) { s ->
    val nextTitle = project.optString("title", "")
    if (nextTitle.isNotEmpty()) s.setState("reopenBridgeTitle", nextTitle)
    s.setState("entryFile", entryFileStr)
    s.setState("modelFile", project.optString("modelFile", ""))
    s.setState("modelBytesLabel", formatBytes(project.optLong("modelBytes", 0L)))
    project.optInt("meshCount", 0).takeIf { it > 0 }?.let { s.setState("meshCount", it.toString()) }
    project.optInt("triCount", 0).takeIf { it > 0 }?.let { s.setState("triCount", it.toString()) }
    s.setState("files", files.toString())
    s.setState("refFiles", refFiles.toString())
    s.setState("sourceFiles", sourceFiles.toString())
    s.setState("exportsList", exports.toString())
    s.setState("extraExportsList", extraExports.toString())
    s.setState("primaryGlbExportUrl", primaryGlbUrl)
    s.setState("primaryGlbSizeLabel", primaryGlbSize)
    s.setState("canShareLink", canShareBridge.toString())
    val activeVersionId = project.optString("activeVersionId", "")
    val (historyItems, activeVersionLabel) = buildHistoryState(versions, activeVersionId)
    s.setState("versions", versions.toString())
    s.setState("historyItems", historyItems.toString())
    s.setState("activeVersionId", activeVersionId)
    s.setState("activeVersionLabel", activeVersionLabel)
    s.setState("historyOpen", "false")
    s.setState("canUndo", (canUndoByVersion || localPatchUndoDepth.get() > 0).toString())
  }
}
