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

package com.google.threelive

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Phase N8 cross-platform parity tests for [AssetResolver] on Android. */
class AssetResolverTest {

  private fun makeMinimalGlb(nodes: List<Map<String, Any?>>): ByteArray {
    val binBuf = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    for (f in floatArrayOf(0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f, 0f)) binBuf.putFloat(f)
    for (s in shortArrayOf(0, 1, 2)) binBuf.putShort(s)
    val bin = binBuf.array()

    val gltfNodes =
      nodes.map { n ->
        val m = LinkedHashMap(n)
        m["mesh"] = 0
        m
      }
    val jsonObj =
      mapOf(
        "asset" to mapOf("version" to "2.0"),
        "scene" to 0,
        "scenes" to listOf(mapOf("nodes" to gltfNodes.indices.toList())),
        "nodes" to gltfNodes,
        "meshes" to
          listOf(
            mapOf(
              "name" to "Mesh0",
              "primitives" to listOf(mapOf("attributes" to mapOf("POSITION" to 0), "indices" to 1)),
            )
          ),
        "buffers" to listOf(mapOf("byteLength" to bin.size)),
        "bufferViews" to
          listOf(
            mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to 36),
            mapOf("buffer" to 0, "byteOffset" to 36, "byteLength" to 6),
          ),
        "accessors" to
          listOf(
            mapOf(
              "bufferView" to 0,
              "componentType" to 5126,
              "count" to 3,
              "type" to "VEC3",
              "min" to listOf(0, 0, 0),
              "max" to listOf(1, 1, 0),
            ),
            mapOf("bufferView" to 1, "componentType" to 5123, "count" to 3, "type" to "SCALAR"),
          ),
      )
    var jsonBytes = MiniJson.stringify(jsonObj).toByteArray(Charsets.UTF_8)
    val pad = (4 - (jsonBytes.size % 4)) % 4
    if (pad > 0) jsonBytes = jsonBytes + ByteArray(pad) { 0x20 }

    val total = 12 + 8 + jsonBytes.size + 8 + bin.size
    val out = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN)
    out.putInt(0x46546C67)
    out.putInt(2)
    out.putInt(total)
    out.putInt(jsonBytes.size)
    out.putInt(0x4E4F534A)
    out.put(jsonBytes)
    out.putInt(bin.size)
    out.putInt(0x004E4942)
    out.put(bin)
    return out.array()
  }

  @Test
  fun safeAssetIdValidation() {
    assertTrue(AssetResolver.isSafeAssetId("furniture/chair_01"))
    assertFalse(AssetResolver.isSafeAssetId("../secret"))
    assertFalse(AssetResolver.isSafeAssetId("/etc/passwd"))
    assertFalse(AssetResolver.isSafeAssetId("https://evil.example/a.glb"))
  }

  @Test
  fun resolveDeduplicatesAndEmitsDiagnostics() {
    val sceneGlb =
      makeMinimalGlb(
        listOf(
          mapOf("name" to "Chair_1", "extras" to mapOf("asset" to mapOf("id" to "chair", "license" to "CC0"))),
          mapOf("name" to "Chair_2", "extras" to mapOf("asset" to mapOf("id" to "chair"))),
          mapOf("name" to "Missing_Lamp", "extras" to mapOf("asset" to mapOf("id" to "missing_lamp"))),
          mapOf("name" to "Bad_Asset", "extras" to mapOf("asset" to mapOf("id" to "../escape"))),
        )
      )
    val chairGlb = makeMinimalGlb(listOf(mapOf("name" to "ChairAsset")))

    assertEquals(4, AssetResolver.findPlaceholders(sceneGlb).size)

    val calls = ArrayList<String>()
    val res =
      AssetResolver.resolve(sceneGlb) { id, _ ->
        calls.add(id)
        if (id == "chair") chairGlb else null
      }

    assertEquals(listOf("chair", "missing_lamp"), calls)
    assertEquals(2, res.resolved.size)
    assertFalse(res.resolved[0].deduped)
    assertTrue(res.resolved[1].deduped)
    assertEquals("CC0", res.resolved[0].license)
    assertEquals(2, res.diagnostics.size)
    assertEquals("ASSET_MISSING", res.diagnostics[0].code)
    assertEquals("ASSET_INVALID_ID", res.diagnostics[1].code)
  }
}
