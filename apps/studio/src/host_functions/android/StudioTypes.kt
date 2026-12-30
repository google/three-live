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

import com.google.aetherux.adapter.PickedFile
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject

internal data class DemoScene(
  val id: String,
  val file: String,
  val thumb: String,
  val tag: String,
  val name: String,
  val description: String,
  val aliases: List<String>,
  val featured: Boolean = true,
)

internal data class ProviderDefault(
  val label: String,
  val endpoint: String,
  val model: String,
  val requiresKey: Boolean,
)

internal data class LocalVersion(
  val id: String,
  val label: String,
  val parentId: String?,
  val summary: String,
  val kind: String, // "code" | "patch"
  val code: String? = null,
  val baseCode: String? = null,
  val patchJsons: List<String> = emptyList(),
)

internal class PendingEdit(val revision: Int) {
  val latch = CountDownLatch(1)
  @Volatile var receipt: Map<String, String> = emptyMap()
}

internal data class QueuedCreateEntry(
  val id: String,
  val name: String,
  val uri: String,
  val picked: PickedFile,
  val isPdf: Boolean = false,
  var isEntry: Boolean = false,
  val sizeBytes: Long = 0L,
  val isSampleAdu: Boolean = false,
)

internal data class DirectMediaPart(val mimeType: String, val base64: String, val label: String = "")

internal data class DirectMediaTurn(val role: String, val text: String, val parts: List<DirectMediaPart> = emptyList())

internal data class DirectMediaItem(val name: String, val bytes: ByteArray, val isPdf: Boolean)

internal data class DirectMediaJob(
  val items: List<DirectMediaItem>,
  val workflow: String,
  val isSampleAdu: Boolean = false,
  val isPromptOnly: Boolean = false,
)

internal data class SceneSnapshot(
  val hasModel: Boolean,
  val modelUrl: String,
  val inlineCode: String,
  val entryFile: String,
  val modelFile: String,
  val modelBytesLabel: String,
  val title: String,
  val subtitle: String,
  val activeDemoId: String,
  val canShareLink: Boolean,
  val compileMsLabel: String,
  val loadedDemoId: String,
  val loadedDemoSource: String,
  val modelConfigUrl: String = "",
  val localOverride: Boolean,
  val explicitLayersFromBridge: Boolean = false,
  val lastViewerSolarJson: String? = null,
  val lastViewerMood: String = "",
  val lastViewerConfigJson: String? = null,
  val savedLocalVersions: List<LocalVersion>,
  val savedLocalNextVersion: Int,
  val savedLocalPatchUndoDepth: Int,
  val savedActiveLocalBaseCode: String?,
  val savedActiveLocalPatchJsons: List<String>,
  val savedQueuedReplayPatches: List<JSONObject>,
  val savedActiveBridgePendingPatches: List<String>,
  val stateStrings: Map<String, String>,
)

internal data class PendingCompile(
  val kind: String,
  val prev: SceneSnapshot,
  val name: String,
  val pushHistory: Boolean,
  val nextCode: String = "",
  val pendingUrlUpdateJson: String? = null,
  val timeoutTask: Runnable? = null,
  val token: Long = 0L,
  val directMediaWaiter: Pair<CountDownLatch, AtomicReference<String?>>? = null,
)
