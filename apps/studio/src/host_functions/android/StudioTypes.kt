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
  val recording: String = "",
  val cameraOrbit: String = "",
  val cameraTarget: String = "",
  val autoplay: Boolean = false,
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

internal data class SceneSnapshot(
  val hasModel: Boolean,
  val modelUrl: String,
  val inlineCode: String,
  val activeDirectSource: String = "",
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
)
