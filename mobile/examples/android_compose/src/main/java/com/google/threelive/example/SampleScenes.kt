/*
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package com.google.threelive.example

import android.content.Context
import org.json.JSONArray

data class ScenePreset(
  val id: String,
  val name: String,
  val description: String,
  val script: String,
)

/** Loads the shared preset scripts from `examples/scenes/` (packaged via Gradle `assets.srcDir`). */
object SampleScenes {
  fun load(context: Context): List<ScenePreset> {
    val assets = context.assets
    val manifestJson = assets.open("manifest.json").bufferedReader().use { it.readText() }
    val entries = JSONArray(manifestJson)
    return buildList {
      for (i in 0 until entries.length()) {
        val entry = entries.getJSONObject(i)
        val file = entry.optString("file", "").trim()
        if (!file.endsWith(".js", ignoreCase = true) && !file.endsWith(".mjs", ignoreCase = true)) {
          continue
        }
        val script =
          runCatching { assets.open(file).bufferedReader().use { it.readText() } }.getOrNull()
            ?: continue
        add(
          ScenePreset(
            id = entry.getString("id"),
            name = entry.getString("name"),
            description = entry.optString("description", ""),
            script = script,
          )
        )
      }
    }
  }
}
