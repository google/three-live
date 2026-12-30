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
import java.net.URLEncoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.activeVersionIndex(versions: JSONArray): Int {
  for (i in 0 until versions.length()) {
    if (versions.optJSONObject(i)?.optBoolean("active") == true) return i
  }
  return -1
}

internal fun AppHostFunctions.resolveUndoTargetId(versions: JSONArray): String {
  val idx = activeVersionIndex(versions)
  if (idx < 0) return ""
  val cur = versions.optJSONObject(idx) ?: return ""
  if (cur.has("parentId")) {
    if (!cur.isNull("parentId")) {
      val explicitParent = cur.optString("parentId", "").trim()
      if (explicitParent.isNotEmpty()) {
        for (i in 0 until versions.length()) {
          if (versions.optJSONObject(i)?.optString("id") == explicitParent) {
            return explicitParent
          }
        }
      }
    }
    return ""
  }
  if (idx > 0) {
    return versions.optJSONObject(idx - 1)?.optString("id", "") ?: ""
  }
  return ""
}

internal fun AppHostFunctions.formatVersionDisplayLabel(label: String, summary: String): String {
  val base = label.trim()
  val cleanSummary = summary.trim().replace(Regex("\\s+"), " ")
  if (cleanSummary.isEmpty() || cleanSummary == base) return base
  return if (base.isNotEmpty()) "$base · $cleanSummary" else cleanSummary
}

internal fun AppHostFunctions.buildHistoryState(versions: JSONArray, activeVersionId: String): Pair<JSONArray, String> {
  val items = JSONArray()
  var activeLabel = ""
  for (i in versions.length() - 1 downTo 0) {
    val v = versions.optJSONObject(i) ?: continue
    val id = v.optString("id", "")
    val label = v.optString("label", id).ifEmpty { id }
    val summary = v.optString("summary", "")
    val displayLabel = formatVersionDisplayLabel(label, summary)
    val active = v.optBoolean("active")
    if (active && activeLabel.isEmpty()) activeLabel = displayLabel
    items.put(
      JSONObject()
        .put("id", id)
        .put("label", label)
        .put("summary", summary)
        .put("displayLabel", displayLabel)
        .put("active", active)
    )
  }
  if (activeLabel.isEmpty() && activeVersionId.isNotEmpty()) {
    for (i in 0 until items.length()) {
      val item = items.optJSONObject(i) ?: continue
      if (item.optString("id") == activeVersionId) {
        activeLabel = item.optString("displayLabel", activeVersionId)
        break
      }
    }
    if (activeLabel.isEmpty()) activeLabel = activeVersionId
  }
  if (activeLabel.isEmpty() && items.length() > 0) {
    activeLabel = items.optJSONObject(0)?.optString("displayLabel", "") ?: ""
  }
  return items to activeLabel
}

internal fun AppHostFunctions.syncLocalVersionsUi(store: StateStore, activeId: String) {
  val arr = JSONArray()
  synchronized(localVersions) {
    localVersions.forEach { v ->
      arr.put(
        JSONObject()
          .put("id", v.id)
          .put("label", v.label)
          .put("parentId", v.parentId ?: JSONObject.NULL)
          .put("summary", v.summary)
          .put("glbUrl", "")
          .put("active", v.id == activeId)
      )
    }
  }
  val (historyItems, activeVersionLabel) = buildHistoryState(arr, activeId)
  val canUndo = resolveUndoTargetId(arr).isNotEmpty() || localPatchUndoDepth.get() > 0
  postState(store) { s ->
    s.setState("versions", arr.toString())
    s.setState("historyItems", historyItems.toString())
    s.setState("activeVersionId", activeId)
    s.setState("activeVersionLabel", activeVersionLabel)
    s.setState("historyOpen", "false")
    s.setState("canUndo", canUndo.toString())
  }
}

internal fun AppHostFunctions.resetLocalVersions(store: StateStore, kind: String, code: String?, summary: String) {
  val id: String
  synchronized(localVersions) {
    localNextVersion.set(1)
    localPatchUndoDepth.set(0)
    localVersions.clear()
    activeLocalBaseCode = code
    activeLocalPatchJsons.clear()
    id = "v${localNextVersion.getAndIncrement()}"
    localVersions.add(
      LocalVersion(
        id = id,
        label = id,
        parentId = null,
        summary = summary,
        kind = kind,
        code = code,
        baseCode = code,
        patchJsons = emptyList(),
      )
    )
  }
  syncLocalVersionsUi(store, id)
}

internal fun AppHostFunctions.pushLocalVersion(
  store: StateStore,
  kind: String,
  code: String?,
  summary: String,
  patchJson: String? = null,
) {
  val id: String
  synchronized(localVersions) {
    if (localVersions.isEmpty()) {
      localNextVersion.set(1)
      val rootId = "v${localNextVersion.getAndIncrement()}"
      val rootBase = if (kind == "code") code else null
      localVersions.add(
        LocalVersion(
          id = rootId,
          label = rootId,
          parentId = null,
          summary = if (kind == "code") summary.take(72) else "Initial model",
          kind = kind,
          code = rootBase,
          baseCode = rootBase,
          patchJsons = emptyList(),
        )
      )
      if (kind == "patch" && patchJson != null) {
        id = "v${localNextVersion.getAndIncrement()}"
        localVersions.add(
          LocalVersion(
            id = id,
            label = id,
            parentId = rootId,
            summary = summary.take(72),
            kind = "patch",
            code = null,
            baseCode = rootBase,
            patchJsons = listOf(patchJson),
          )
        )
        activeLocalBaseCode = rootBase
        activeLocalPatchJsons.clear()
        activeLocalPatchJsons.add(patchJson)
      } else {
        id = rootId
        activeLocalBaseCode = rootBase
        activeLocalPatchJsons.clear()
      }
    } else {
      val curId = readStr(store, "activeVersionId", "")
      val parent = localVersions.firstOrNull { it.id == curId } ?: localVersions.lastOrNull()
      id = "v${localNextVersion.getAndIncrement()}"
      val baseCode = if (kind == "code") code else parent?.baseCode
      val patches =
        if (kind == "code") emptyList()
        else buildList {
          parent?.patchJsons?.let { addAll(it) }
          if (patchJson != null) add(patchJson)
        }
      localVersions.add(
        LocalVersion(
          id = id,
          label = id,
          parentId = parent?.id,
          summary = summary.take(72),
          kind = kind,
          code = if (kind == "code") baseCode else null,
          baseCode = baseCode,
          patchJsons = patches,
        )
      )
      activeLocalBaseCode = baseCode
      activeLocalPatchJsons.clear()
      activeLocalPatchJsons.addAll(patches)
    }
  }
  syncLocalVersionsUi(store, id)
}

internal fun AppHostFunctions.setEditStep(store: StateStore, message: String, status: String) {
  postState(store) { s ->
    val steps = readJsonArray(s, "editSteps")
    for (i in 0 until steps.length()) {
      val obj = steps.optJSONObject(i) ?: continue
      if (obj.optString("status") == "running") obj.put("status", "done")
    }
    steps.put(JSONObject().put("id", "${steps.length() + 1}-${System.currentTimeMillis()}").put("message", message).put("status", status))
    s.setState("editSteps", steps.toString())
  }
}

internal fun AppHostFunctions.dispatchSceneEdit(store: StateStore, payload: JSONObject): Map<String, String> {
  val rev = readInt(store, "editRevision", 0) + 1
  val waiter = PendingEdit(rev)
  pendingEdit.set(waiter)
  postState(store) { s ->
    s.setState("editPayload", payload.toString())
    s.setState("editRevision", rev.toString())
  }
  if (!waiter.latch.await(30, TimeUnit.SECONDS)) {
    pendingEdit.compareAndSet(waiter, null)
    error("Timed out waiting for viewer edit receipt")
  }
  return waiter.receipt
}

internal fun AppHostFunctions.appendEditLog(store: StateStore, msg: String) {
  if (msg.isBlank()) return
  postState(store) { s ->
    val arr = readJsonArray(s, "editLogs")
    arr.put(msg)
    while (arr.length() > 16) arr.remove(0)
    s.setState("editLogs", arr.toString())
  }
}

internal fun AppHostFunctions.restoreVersion(store: StateStore, versionId: String) {
  if (!isBridgeProjectActive(store)) {
    val rec: LocalVersion?
    val prevBase: String?
    val prevKeys: List<String>
    synchronized(localVersions) {
      rec = localVersions.firstOrNull { it.id == versionId }
      prevBase = activeLocalBaseCode
      prevKeys = activeLocalPatchJsons.toList()
    }
    if (rec == null) return
    val targetKeys = rec.patchJsons
    val sameBase = rec.baseCode == prevBase
    fun isPrefix(shorter: List<String>, longer: List<String>): Boolean =
      shorter.size <= longer.size && shorter.indices.all { shorter[it] == longer[it] }
    fun reloadBaseAndReplay(targetCode: String) {
      localPatchUndoDepth.set(0)
      synchronized(queuedReplayPatches) {
        queuedReplayPatches.clear()
        for (raw in targetKeys) {
          runCatching { JSONObject(raw) }.getOrNull()?.let { queuedReplayPatches.add(it) }
        }
      }
      val currentCode = readStr(store, "inlineCode", "")
      if (currentCode == targetCode) {
        // Force Compose's LaunchedEffect(config.code) to re-run when inlineCode is unchanged.
        postState(store) { it.setState("inlineCode", "") }
        mainHandler.postDelayed({ store.setState("inlineCode", targetCode) }, 16L)
      } else {
        postState(store) { it.setState("inlineCode", targetCode) }
      }
    }
    fun replayPatchJson(raw: String): Boolean {
      val obj = runCatching { JSONObject(raw).put("autoAccept", true) }.getOrNull() ?: return false
      val r = runCatching { dispatchSceneEdit(store, obj) }.getOrNull()
      return r != null && r["applied"] == "true"
    }

    if (sameBase) {
      val depth = localPatchUndoDepth.get()
      if (isPrefix(targetKeys, prevKeys) && depth >= prevKeys.size - targetKeys.size) {
        repeat(prevKeys.size - targetKeys.size) {
          runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }
        }
      } else if (isPrefix(prevKeys, targetKeys) && depth == prevKeys.size) {
        for (i in prevKeys.size until targetKeys.size) {
          if (!replayPatchJson(targetKeys[i])) break
        }
      } else if (depth >= prevKeys.size) {
        while (localPatchUndoDepth.get() > 0) {
          val r = runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }.getOrNull()
          if (r == null || r["applied"] != "true") break
        }
        for (raw in targetKeys) {
          if (!replayPatchJson(raw)) break
        }
      } else if (rec.baseCode != null) {
        reloadBaseAndReplay(rec.baseCode)
      }
    } else if (rec.baseCode != null) {
      reloadBaseAndReplay(rec.baseCode)
    }
    synchronized(localVersions) {
      activeLocalBaseCode = rec.baseCode
      activeLocalPatchJsons.clear()
      activeLocalPatchJsons.addAll(targetKeys)
    }
    syncLocalVersionsUi(store, rec.id)
    showToast(store, "Restored ${rec.id}")
    return
  }
  val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
  val prevUrl = readStr(store, "modelUrl", "")
  isRestoringVersion.set(true)
  try {
    runCatching {
      val enc = URLEncoder.encode(versionId, "UTF-8")
      val (code, text) = httpRequest("POST", apiUrl(base, "/versions/$enc/restore"))
      val data = JSONObject(text)
      if (code !in 200..299) error(optNullableString(data, "error", "HTTP $code"))
      val proj = data.optJSONObject("project")
      if (proj != null) {
        val rawNext = optNullableString(proj, "glbUrl")
        val nextUrl = if (rawNext.isNotEmpty()) apiUrl(base, rawNext) else ""
        var replayErr: String? = null
        if (nextUrl == prevUrl) {
          val pending = proj.optJSONArray("pendingPatches")
          val targetList = buildList {
            if (pending != null) {
              for (i in 0 until pending.length()) {
                pending.optJSONObject(i)?.let { add(it) }
              }
            }
          }
          val targetKeys = targetList.map { it.toString() }
          val prevKeys = synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.toList() }
          fun isPrefix(shorter: List<String>, longer: List<String>): Boolean =
            shorter.size <= longer.size && shorter.indices.all { shorter[it] == longer[it] }
          if (isPrefix(targetKeys, prevKeys) && localPatchUndoDepth.get() >= prevKeys.size - targetKeys.size) {
            repeat(prevKeys.size - targetKeys.size) {
              runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }
            }
          } else if (isPrefix(prevKeys, targetKeys) && localPatchUndoDepth.get() == prevKeys.size) {
            for (i in prevKeys.size until targetList.size) {
              val res = runCatching { dispatchSceneEdit(store, JSONObject(targetList[i].toString()).put("autoAccept", true)) }
              val r = res.getOrNull()
              if (r == null || r["applied"] != "true") {
                replayErr = r?.get("error")?.takeIf { it.isNotEmpty() } ?: res.exceptionOrNull()?.message ?: "Failed to apply saved patch"
                break
              }
            }
          } else {
            while (localPatchUndoDepth.get() > 0) {
              val r = runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }.getOrNull()
              if (r == null || r["applied"] != "true") break
            }
            for (p in targetList) {
              val res = runCatching { dispatchSceneEdit(store, JSONObject(p.toString()).put("autoAccept", true)) }
              val r = res.getOrNull()
              if (r == null || r["applied"] != "true") {
                replayErr = r?.get("error")?.takeIf { it.isNotEmpty() } ?: res.exceptionOrNull()?.message ?: "Failed to apply saved patch"
                break
              }
            }
          }
        }
        applyProject(store, proj, base, preserveView = true)
        if (!replayErr.isNullOrEmpty()) {
          reportPatchFailure(store, "Patch replay failed", replayErr)
        } else {
          showToast(store, "Restored $versionId")
        }
      } else {
        showToast(store, "Restored $versionId")
      }
    }
    .onFailure { showToast(store, "Restore failed: ${it.message}") }
  } finally {
    isRestoringVersion.set(false)
  }
}

internal val snapshotStateKeys =
  listOf(
    "versions", "historyItems", "activeVersionId", "activeVersionLabel", "canUndo",
    "files", "refFiles", "sourceFiles", "exportsList", "extraExportsList",
    "primaryGlbExportUrl", "primaryGlbSizeLabel",
    "layerNames", "hiddenLayerList", "hiddenLayersStr", "soloLayer", "layerFilter",
    "visibleLayerCount", "hiddenLayerCount", "layerRows", "layersOpen",
    "hasChecks", "checksSummary", "checksItems",
    "solarLatitude", "solarLongitude", "northYaw", "solarDate", "solarTz",
    "timeOfDay", "timeOfDayExpr", "timeOfDayLabel",
    "sunriseHour", "sunsetHour", "sunriseLabel", "sunsetLabel", "hasSolar",
    "viewMood", "viewBloomThreshold", "viewBloomRadius", "viewDaylightLamps",
    "viewShadowMaps", "viewShadowMapSize", "viewMaxActiveLocalLights", "viewMaxLocalShadowLights",
    "hasWalkable", "hasBookmarks", "bookmarkNames", "navigation", "activeBookmark",
    "viewerBookmarkName", "cameraLensShift", "hiddenMeshList", "hiddenMeshesStr",
    "meshCount", "triCount",
  )

internal fun AppHostFunctions.captureSceneSnapshot(store: StateStore): SceneSnapshot {
  val savedVers = synchronized(localVersions) { localVersions.toList() }
  val savedPatches = synchronized(activeLocalPatchJsons) { activeLocalPatchJsons.toList() }
  val savedQueued = synchronized(queuedReplayPatches) { queuedReplayPatches.toList() }
  val savedBridgePatches = synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.toList() }
  val savedState = snapshotStateKeys.associateWith { readStr(store, it, "") }
  return SceneSnapshot(
    hasModel = readBool(store, "hasModel", false),
    modelUrl = readStr(store, "modelUrl", ""),
    inlineCode = readStr(store, "inlineCode", ""),
    entryFile = readStr(store, "entryFile", ""),
    modelFile = readStr(store, "modelFile", ""),
    modelBytesLabel = readStr(store, "modelBytesLabel", "0 B"),
    title = readStr(store, "title", "Three-Live Studio"),
    subtitle = readStr(store, "subtitle", ""),
    activeDemoId = readStr(store, "activeDemoId", ""),
    canShareLink = readBool(store, "canShareLink", false),
    compileMsLabel = readStr(store, "compileMsLabel", ""),
    loadedDemoId = loadedDemoId,
    loadedDemoSource = loadedDemoSource,
    modelConfigUrl = activeModelConfigUrl,
    localOverride = localOverrideSession.get(),
    explicitLayersFromBridge = explicitLayersFromBridge,
    lastViewerSolarJson = lastViewerSolar?.toString(),
    lastViewerMood = lastViewerMood,
    lastViewerConfigJson = lastViewerConfigJson,
    savedLocalVersions = savedVers,
    savedLocalNextVersion = localNextVersion.get(),
    savedLocalPatchUndoDepth = localPatchUndoDepth.get(),
    savedActiveLocalBaseCode = activeLocalBaseCode,
    savedActiveLocalPatchJsons = savedPatches,
    savedQueuedReplayPatches = savedQueued,
    savedActiveBridgePendingPatches = savedBridgePatches,
    stateStrings = savedState,
  )
}

internal fun AppHostFunctions.restoreSceneSnapshot(s: StateStore, snap: SceneSnapshot) {
  loadedDemoId = snap.loadedDemoId
  loadedDemoSource = snap.loadedDemoSource
  activeModelConfigUrl = snap.modelConfigUrl
  localOverrideSession.set(snap.localOverride)
  explicitLayersFromBridge = snap.explicitLayersFromBridge
  lastViewerSolar = snap.lastViewerSolarJson?.let { runCatching { JSONObject(it) }.getOrNull() }
  lastViewerMood = snap.lastViewerMood
  lastViewerConfigJson = snap.lastViewerConfigJson
  activeSceneThreeLiveApplied = true
  synchronized(localVersions) {
    localVersions.clear()
    localVersions.addAll(snap.savedLocalVersions)
  }
  localNextVersion.set(snap.savedLocalNextVersion)
  localPatchUndoDepth.set(snap.savedLocalPatchUndoDepth)
  activeLocalBaseCode = snap.savedActiveLocalBaseCode
  synchronized(activeLocalPatchJsons) {
    activeLocalPatchJsons.clear()
    activeLocalPatchJsons.addAll(snap.savedActiveLocalPatchJsons)
  }
  synchronized(queuedReplayPatches) {
    queuedReplayPatches.clear()
    queuedReplayPatches.addAll(snap.savedQueuedReplayPatches)
  }
  synchronized(activeBridgePendingPatches) {
    activeBridgePendingPatches.clear()
    activeBridgePendingPatches.addAll(snap.savedActiveBridgePendingPatches)
  }
  for ((k, v) in snap.stateStrings) {
    if (k != "hasSolar") s.setState(k, v)
  }
  snap.stateStrings["hasSolar"]?.let { s.setState("hasSolar", it) }
  s.setState("hasModel", snap.hasModel.toString())
  s.setState("modelUrl", snap.modelUrl)
  s.setState("inlineCode", snap.inlineCode)
  s.setState("entryFile", snap.entryFile)
  s.setState("modelFile", snap.modelFile)
  s.setState("modelBytesLabel", snap.modelBytesLabel)
  s.setState("title", snap.title)
  s.setState("subtitle", snap.subtitle)
  s.setState("activeDemoId", snap.activeDemoId)
  s.setState("canShareLink", snap.canShareLink.toString())
  s.setState("compileMsLabel", snap.compileMsLabel)
  s.setState("isLoadingModel", "false")
  updateBackendStatus(s)
}

internal fun AppHostFunctions.finishPendingCompile(pc: PendingCompile, reason: String?) {
  pc.timeoutTask?.let { mainHandler.removeCallbacks(it) }
  pc.directMediaWaiter?.let { (latch, slot) ->
    slot.set(reason)
    latch.countDown()
  }
}

internal fun AppHostFunctions.clearPendingCompile(
  expectedToken: Long = 0L,
  onlyKind: String? = null,
  reason: String? = "Cancelled",
): PendingCompile? {
  while (true) {
    val cur = pendingCompile.get() ?: return null
    if (expectedToken != 0L && cur.token != expectedToken) return null
    if (onlyKind != null && cur.kind != onlyKind) return null
    if (pendingCompile.compareAndSet(cur, null)) {
      finishPendingCompile(cur, reason)
      return cur
    }
  }
}

internal fun AppHostFunctions.beginPendingCompile(
  store: StateStore,
  kind: String,
  prev: SceneSnapshot,
  name: String,
  pushHistory: Boolean,
  nextCode: String = "",
  waiter: Pair<CountDownLatch, AtomicReference<String?>>? = null,
  pendingUrlUpdateJson: String? = null,
): Long {
  val token = pendingCompileSeq.incrementAndGet()
  val timeout = Runnable { handleSceneCompileError(store, "Timed out while loading $name", expectedToken = token) }
  val next = PendingCompile(kind, prev, name, pushHistory, nextCode, pendingUrlUpdateJson, timeout, token, waiter)
  val displaced = pendingCompile.getAndSet(next)
  if (displaced != null) finishPendingCompile(displaced, "Cancelled")
  mainHandler.postDelayed(timeout, 20_000L)
  return token
}

internal fun AppHostFunctions.completePendingCompileOnMain(s: StateStore, elapsedLabel: String): String? {
  val pc = clearPendingCompile(reason = null) ?: return null
  if (pc.kind == "paste" || pc.kind == "url") {
    s.setState("createPasteBusy", "false")
    s.setState("createUrlBusy", "false")
    s.setState("createError", "")
    s.setState("createModalOpen", "false")
    s.setState("isLoadingModel", "false")
    val msg =
      if (pc.kind == "paste") "Compiled ${pc.name}" + if (elapsedLabel.isNotEmpty()) " in $elapsedLabel" else ""
      else "Opened ${pc.name}"
    showToast(s, msg)
  } else if (pc.kind == "script") {
    if (pc.pushHistory && pc.nextCode.isNotEmpty()) {
      val baseName = pc.name.substringAfterLast('/')
      pushLocalVersion(s, "code", pc.nextCode, "Edited $baseName")
    }
    s.setState("scriptModalOriginal", pc.nextCode.ifEmpty { readStr(s, "scriptModalCode", "") })
    s.setState("scriptModalDiskChanged", "false")
    s.setState("scriptModalBusy", "false")
    s.setState("scriptModalError", "")
    s.setState("scriptModalOpen", "false")
    s.setState("isLoadingModel", "false")
    showToast(s, "Recompiled ${pc.name.substringAfterLast('/')}" + if (elapsedLabel.isNotEmpty()) " in $elapsedLabel" else "")
  }
  return pc.pendingUrlUpdateJson
}

internal fun AppHostFunctions.handleSceneCompileError(store: StateStore, message: String, expectedToken: Long = 0L) {
  val msg = message.ifBlank { "Scene error" }
  val pc = clearPendingCompile(expectedToken = expectedToken, reason = msg)
  if (expectedToken != 0L && pc == null) return
  scriptCompileStartedAt.set(0L)
  if (pc?.kind == "direct-media") return
  postState(store) { s ->
    if (pc != null) {
      restoreSceneSnapshot(s, pc.prev)
      if (pc.kind == "paste" || pc.kind == "url") {
        s.setState("createPasteBusy", "false")
        s.setState("createUrlBusy", "false")
        s.setState("createError", msg)
        s.setState("createModalOpen", "true")
      } else if (pc.kind == "script") {
        s.setState("scriptModalBusy", "false")
        s.setState("scriptModalError", msg)
        s.setState("scriptModalOpen", "true")
      }
      return@postState
    }
    s.setState("isLoadingModel", "false")
    when {
      readBool(s, "scriptModalOpen", false) -> s.setState("scriptModalError", msg)
      readBool(s, "createModalOpen", false) -> s.setState("createError", msg)
      else -> showToast(s, "Scene error: $msg")
    }
  }
}
