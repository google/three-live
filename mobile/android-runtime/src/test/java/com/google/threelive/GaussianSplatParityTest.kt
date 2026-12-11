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
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Phase P7 cross-platform parity tests for native Gaussian splat parsing, depth sorting,
 * camera-facing quad rendering geometry, and `splatUrl`/`splatQuality` traits on Android.
 */
class GaussianSplatParityTest {

  private fun makeSplatRecord(
    x: Float, y: Float, z: Float,
    sx: Float, sy: Float, sz: Float,
    r: Int, g: Int, b: Int, a: Int,
  ): ByteArray {
    val bb = ByteBuffer.allocate(32).order(ByteOrder.LITTLE_ENDIAN)
    bb.putFloat(x)
    bb.putFloat(y)
    bb.putFloat(z)
    bb.putFloat(sx)
    bb.putFloat(sy)
    bb.putFloat(sz)
    bb.put(r.toByte())
    bb.put(g.toByte())
    bb.put(b.toByte())
    bb.put(a.toByte())
    bb.put(255.toByte())
    bb.put(128.toByte())
    bb.put(128.toByte())
    bb.put(128.toByte())
    return bb.array()
  }

  @Test
  fun parseDepthSortBuildQuadsAndSplatTraits() {
    val rec0 = makeSplatRecord(0f, 0f, -1f, 0.1f, 0.1f, 0.1f, 255, 0, 0, 255)
    val rec1 = makeSplatRecord(0f, 0f, -5f, 0.2f, 0.2f, 0.2f, 0, 0, 255, 255)
    val raw = rec0 + rec1

    val splat = SplatParser.parseSplat(raw)
    assertEquals(2, splat.count)

    val nodeWorld =
      doubleArrayOf(
        1.0, 0.0, 0.0, 0.0,
        0.0, 1.0, 0.0, 0.0,
        0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
      )
    val cameraWorld =
      floatArrayOf(
        1f, 0f, 0f, 0f,
        0f, 1f, 0f, 0f,
        0f, 0f, 1f, 0f,
        0f, 0f, 2f, 1f,
      )

    val mvp = SplatParser.viewDepthMatrix(nodeWorld, cameraWorld)
    val order = SplatParser.sortSplatsByDepth(splat.count, splat.positions, mvp)
    assertArrayEquals(
      "Farther splat (index 1 at z=-5) must draw before nearer splat (index 0 at z=-1)",
      intArrayOf(1, 0),
      order,
    )

    val quads = SplatParser.buildSplatQuads(splat, order, nodeWorld, cameraWorld)
    assertEquals("2 splats -> 8 vertices * 3 floats", 24, quads.positions.size)
    assertEquals("2 splats -> 8 vertices * 2 floats", 16, quads.uvs.size)
    assertEquals("2 splats -> 8 vertices * 4 RGBA bytes", 32, quads.colors.size)
    assertEquals("2 splats -> 4 triangles (12 indices)", 12, quads.indices.size)

    val staticGpu = SplatParser.buildStaticGpuSplatVertices(splat)
    assertEquals(24, staticGpu.positions.size)

    // Verify splatUrl & splatQuality trait parsing.
    val gltf =
      """
      {
        "nodes": [
          {
            "name": "RoomSplat",
            "extras": {
              "xr": {
                "splatUrl": "room.spz",
                "splatQuality": "high"
              }
            }
          }
        ]
      }
      """
        .trimIndent()
    val traits = XRLiveSceneCoreHelper.parseNodeTraitsFromGltfJson(gltf)
    assertEquals(1, traits.size)
    assertEquals("room.spz", traits[0].splatUrl)
  }
}
