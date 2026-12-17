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
import java.nio.charset.StandardCharsets
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * P2b cross-platform parity test on a compiler-produced GLB (`p2b_world_metric_uvs.glb`)
 * verifying compile-time `uvSpace: 'world-metric'` + `tileSizeMeters` emits pure glTF 2.0
 * `TEXCOORD_0` with welded-corner seam splitting (8 -> 24 verts), exact isotropic metric
 * density (including 45°-rotated boxes), instanced local-scaled space, and multi-material
 * group isolation, and loads cleanly into [XRLiveRuntimeSession].
 */
class WorldMetricUvParityTest {

  @Test
  fun worldMetricUvSeamSplitAndIsotropicDensity() {
    val bytes =
      requireNotNull(javaClass.classLoader?.getResourceAsStream("p2b_world_metric_uvs.glb")) {
          "Missing test resource p2b_world_metric_uvs.glb"
        }
        .use { it.readBytes() }

    val session =
      XRLiveRuntimeSession.fromGlb(ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN))
    session.start()
    assertTrue("Missing Welded4x2 node", session.nodeIndexOf("Welded4x2") >= 0)
    assertTrue("Missing Rot45Box node", session.nodeIndexOf("Rot45Box") >= 0)
    assertTrue("Missing InstBox node", session.nodeIndexOf("InstBox") >= 0)
    assertTrue("Missing MultiMatBox node", session.nodeIndexOf("MultiMatBox") >= 0)

    assertTrue("GLB too short", bytes.size >= 28)
    val le = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    val jsonLen = le.getInt(12)
    val binStart = 20 + jsonLen + 8
    assertTrue("GLB chunk bounds invalid", binStart <= bytes.size)
    val gltf =
      requireNotNull(
        MiniJson.parseObjectOrNull(String(bytes, 20, jsonLen, StandardCharsets.UTF_8))
      )
    val nodes = MiniJson.asList(gltf["nodes"])!!.mapNotNull { MiniJson.asMap(it) }
    val meshes = MiniJson.asList(gltf["meshes"])!!.mapNotNull { MiniJson.asMap(it) }
    val accs = MiniJson.asList(gltf["accessors"])!!.mapNotNull { MiniJson.asMap(it) }
    val bvs = MiniJson.asList(gltf["bufferViews"])!!.mapNotNull { MiniJson.asMap(it) }

    fun accOffset(accIdx: Int): Int {
      val acc = accs[accIdx]
      val bv = bvs[(acc["bufferView"] as Number).toInt()]
      return binStart +
        ((bv["byteOffset"] as? Number) ?: 0).toInt() +
        ((acc["byteOffset"] as? Number) ?: 0).toInt()
    }

    fun readFloats(accIdx: Int, comps: Int): FloatArray {
      val acc = accs[accIdx]
      assertEquals(5126, (acc["componentType"] as Number).toInt())
      val off = accOffset(accIdx)
      val n = (acc["count"] as Number).toInt() * comps
      return FloatArray(n) { le.getFloat(off + it * 4) }
    }

    fun readU16(accIdx: Int): IntArray {
      val acc = accs[accIdx]
      assertEquals(5123, (acc["componentType"] as Number).toInt())
      val off = accOffset(accIdx)
      val n = (acc["count"] as Number).toInt()
      return IntArray(n) { le.getShort(off + it * 2).toInt() and 0xFFFF }
    }

    fun primOf(name: String, pi: Int = 0): Map<String, Any?> {
      val node = requireNotNull(nodes.firstOrNull { it["name"] == name }) { "Missing $name" }
      val mi = (node["mesh"] as Number).toInt()
      return MiniJson.asMap(MiniJson.asList(meshes[mi]["primitives"])!![pi])!!
    }

    for (name in listOf("Welded4x2", "Rot45Box")) {
      val prim = primOf(name)
      val attrs = MiniJson.asMap(prim["attributes"])!!
      val posAi = (attrs["POSITION"] as Number).toInt()
      val uvAi = (attrs["TEXCOORD_0"] as Number).toInt()
      val idxAi = (prim["indices"] as Number).toInt()
      assertEquals("$name must split 8 -> 24 verts", 24, (accs[posAi]["count"] as Number).toInt())
      assertEquals(24, (accs[uvAi]["count"] as Number).toInt())
      val pos = readFloats(posAi, 3)
      val uv = readFloats(uvAi, 2)
      val idx = readU16(idxAi)
      for (t in idx.indices step 3) {
        val i0 = idx[t]
        val i1 = idx[t + 1]
        val i2 = idx[t + 2]
        val len1 =
          Math.hypot(
            Math.hypot((pos[i1 * 3] - pos[i0 * 3]).toDouble(), (pos[i1 * 3 + 1] - pos[i0 * 3 + 1]).toDouble()),
            (pos[i1 * 3 + 2] - pos[i0 * 3 + 2]).toDouble(),
          )
        val len2 =
          Math.hypot(
            Math.hypot((pos[i2 * 3] - pos[i0 * 3]).toDouble(), (pos[i2 * 3 + 1] - pos[i0 * 3 + 1]).toDouble()),
            (pos[i2 * 3 + 2] - pos[i0 * 3 + 2]).toDouble(),
          )
        val uv1 = Math.hypot(((uv[i1 * 2] - uv[i0 * 2]) * 2.0), (uv[i1 * 2 + 1] - uv[i0 * 2 + 1]).toDouble())
        val uv2 = Math.hypot(((uv[i2 * 2] - uv[i0 * 2]) * 2.0), (uv[i2 * 2 + 1] - uv[i0 * 2 + 1]).toDouble())
        assertEquals("$name edge1 metric mismatch", len1, uv1, 1e-4)
        assertEquals("$name edge2 metric mismatch", len2, uv2, 1e-4)
      }
    }

    val instAttrs = MiniJson.asMap(primOf("InstBox")["attributes"])!!
    val instUv = readFloats((instAttrs["TEXCOORD_0"] as Number).toInt(), 2)
    var minU = Float.POSITIVE_INFINITY
    var maxU = Float.NEGATIVE_INFINITY
    var minV = Float.POSITIVE_INFINITY
    var maxV = Float.NEGATIVE_INFINITY
    for (i in instUv.indices step 2) {
      minU = minOf(minU, instUv[i])
      maxU = maxOf(maxU, instUv[i])
      minV = minOf(minV, instUv[i + 1])
      maxV = maxOf(maxV, instUv[i + 1])
    }
    assertEquals(-1.5f, minU, 1e-4f)
    assertEquals(1.5f, maxU, 1e-4f)
    assertEquals(-1.0f, minV, 1e-4f)
    assertEquals(1.0f, maxV, 1e-4f)

    val mm0Pos = (MiniJson.asMap(primOf("MultiMatBox", 0)["attributes"])!!["POSITION"] as Number).toInt()
    val mm1Pos = (MiniJson.asMap(primOf("MultiMatBox", 1)["attributes"])!!["POSITION"] as Number).toInt()
    assertEquals(4, (accs[mm0Pos]["count"] as Number).toInt())
    assertEquals(8, (accs[mm1Pos]["count"] as Number).toInt())
  }

  @Test
  fun worldMetricUvOffsetMetersAndRotationDegZeroShear() {
    val bytes =
      requireNotNull(
          javaClass.classLoader?.getResourceAsStream("m1_world_metric_offset_rot.glb")
        ) {
          "Missing test resource m1_world_metric_offset_rot.glb"
        }
        .use { it.readBytes() }

    val session =
      XRLiveRuntimeSession.fromGlb(ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN))
    session.start()
    assertTrue("Missing BaseBox node", session.nodeIndexOf("BaseBox") >= 0)
    assertTrue("Missing ShiftBox node", session.nodeIndexOf("ShiftBox") >= 0)
    assertTrue("Missing Rot90Box node", session.nodeIndexOf("Rot90Box") >= 0)
    assertTrue("Missing Rot45TileBox node", session.nodeIndexOf("Rot45TileBox") >= 0)

    val le = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    val jsonLen = le.getInt(12)
    val binStart = 20 + jsonLen + 8
    val gltf =
      requireNotNull(
        MiniJson.parseObjectOrNull(String(bytes, 20, jsonLen, StandardCharsets.UTF_8))
      )
    val nodes = MiniJson.asList(gltf["nodes"])!!.mapNotNull { MiniJson.asMap(it) }
    val meshes = MiniJson.asList(gltf["meshes"])!!.mapNotNull { MiniJson.asMap(it) }
    val accs = MiniJson.asList(gltf["accessors"])!!.mapNotNull { MiniJson.asMap(it) }
    val bvs = MiniJson.asList(gltf["bufferViews"])!!.mapNotNull { MiniJson.asMap(it) }

    fun accOffset(accIdx: Int): Int {
      val acc = accs[accIdx]
      val bv = bvs[(acc["bufferView"] as Number).toInt()]
      return binStart +
        ((bv["byteOffset"] as? Number) ?: 0).toInt() +
        ((acc["byteOffset"] as? Number) ?: 0).toInt()
    }

    fun readFloats(accIdx: Int, comps: Int): FloatArray {
      val acc = accs[accIdx]
      assertEquals(5126, (acc["componentType"] as Number).toInt())
      val off = accOffset(accIdx)
      val n = (acc["count"] as Number).toInt() * comps
      return FloatArray(n) { le.getFloat(off + it * 4) }
    }

    fun readU16(accIdx: Int): IntArray {
      val acc = accs[accIdx]
      assertEquals(5123, (acc["componentType"] as Number).toInt())
      val off = accOffset(accIdx)
      val n = (acc["count"] as Number).toInt()
      return IntArray(n) { le.getShort(off + it * 2).toInt() and 0xFFFF }
    }

    fun primOf(name: String): Map<String, Any?> {
      val node = requireNotNull(nodes.firstOrNull { it["name"] == name }) { "Missing $name" }
      val mi = (node["mesh"] as Number).toInt()
      return MiniJson.asMap(MiniJson.asList(meshes[mi]["primitives"])!![0])!!
    }

    fun uvsOf(name: String): FloatArray {
      val attrs = MiniJson.asMap(primOf(name)["attributes"])!!
      return readFloats((attrs["TEXCOORD_0"] as Number).toInt(), 2)
    }

    val baseUv = uvsOf("BaseBox")
    val shiftUv = uvsOf("ShiftBox")
    val rot90Uv = uvsOf("Rot90Box")
    assertEquals(baseUv.size, shiftUv.size)
    for (i in baseUv.indices step 2) {
      assertEquals(0.5f, shiftUv[i] - baseUv[i], 1e-4f)
      assertEquals(-0.5f, shiftUv[i + 1] - baseUv[i + 1], 1e-4f)
      assertEquals(-baseUv[i + 1] / 2.0f, rot90Uv[i], 1e-4f)
      assertEquals(baseUv[i] * 2.0f, rot90Uv[i + 1], 1e-4f)
    }

    // 45 deg rotation on non-square tileSizeMeters [2, 1] stays a rigid metric isometry (zero shear)
    val r45Prim = primOf("Rot45TileBox")
    val r45Attrs = MiniJson.asMap(r45Prim["attributes"])!!
    val pos = readFloats((r45Attrs["POSITION"] as Number).toInt(), 3)
    val uv = readFloats((r45Attrs["TEXCOORD_0"] as Number).toInt(), 2)
    val idx = readU16((r45Prim["indices"] as Number).toInt())
    for (t in idx.indices step 3) {
      val i0 = idx[t]
      val i1 = idx[t + 1]
      val i2 = idx[t + 2]
      val len1 =
        Math.hypot(
          Math.hypot((pos[i1 * 3] - pos[i0 * 3]).toDouble(), (pos[i1 * 3 + 1] - pos[i0 * 3 + 1]).toDouble()),
          (pos[i1 * 3 + 2] - pos[i0 * 3 + 2]).toDouble(),
        )
      val len2 =
        Math.hypot(
          Math.hypot((pos[i2 * 3] - pos[i0 * 3]).toDouble(), (pos[i2 * 3 + 1] - pos[i0 * 3 + 1]).toDouble()),
          (pos[i2 * 3 + 2] - pos[i0 * 3 + 2]).toDouble(),
        )
      val uv1 = Math.hypot((uv[i1 * 2] - uv[i0 * 2]) * 2.0, (uv[i1 * 2 + 1] - uv[i0 * 2 + 1]).toDouble())
      val uv2 = Math.hypot((uv[i2 * 2] - uv[i0 * 2]) * 2.0, (uv[i2 * 2 + 1] - uv[i0 * 2 + 1]).toDouble())
      assertEquals("Rot45TileBox edge1 must stay shear-free", len1, uv1, 1e-4)
      assertEquals("Rot45TileBox edge2 must stay shear-free", len2, uv2, 1e-4)
    }
  }
}
