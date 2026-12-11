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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Phase P6 cross-platform parity tests for [SceneEditor] (`three-live/edits`) on Android. */
class SceneEditorTest {

  private fun makeGlb(json: String, binBytes: ByteArray = ByteArray(16)): ByteArray {
    val rawJson = json.toByteArray(Charsets.UTF_8)
    val paddedJson = (rawJson.size + 3) and -4
    val paddedBin = (binBytes.size + 3) and -4
    val total = 12 + 8 + paddedJson + 8 + paddedBin
    val out = ByteArray(total)
    val bb = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
    bb.putInt(0, 0x46546C67)
    bb.putInt(4, 2)
    bb.putInt(8, total)
    bb.putInt(12, paddedJson)
    bb.putInt(16, 0x4E4F534A)
    System.arraycopy(rawJson, 0, out, 20, rawJson.size)
    for (i in rawJson.size until paddedJson) out[20 + i] = 0x20
    val binOff = 20 + paddedJson
    bb.putInt(binOff, paddedBin)
    bb.putInt(binOff + 4, 0x004E4942)
    System.arraycopy(binBytes, 0, out, binOff + 8, binBytes.size)
    return out
  }

  @Test
  fun previewRejectAcceptUndoConstraintsAndGlbSplice() {
    val baseGlb =
      makeGlb(
        """
        {
          "asset": {"version": "2.0"},
          "scene": 0,
          "scenes": [{"nodes": [0, 1]}],
          "nodes": [
            {"name": "Chair", "mesh": 0, "translation": [1.5, 0.0, -1.0]},
            {"name": "Table", "mesh": 0}
          ],
          "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
          "accessors": [{"bufferView": 0, "componentType": 5126, "count": 1, "type": "VEC3", "min": [-0.25, 0.0, -0.25], "max": [0.25, 0.9, 0.25]}],
          "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 12}],
          "buffers": [{"byteLength": 16}]
        }
        """
          .trimIndent()
      )
    val repGlb =
      makeGlb(
        """
        {
          "asset": {"version": "2.0"},
          "scene": 0,
          "scenes": [{"nodes": [0]}],
          "nodes": [
            {"name": "SwivelChair", "mesh": 0}
          ],
          "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
          "accessors": [{"bufferView": 0, "componentType": 5126, "count": 1, "type": "VEC3", "min": [-0.25, 0.0, -0.25], "max": [0.25, 0.92, 0.25]}],
          "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 12}],
          "buffers": [{"byteLength": 16}]
        }
        """
          .trimIndent()
      )

    val editor = SceneEditor(baseGlb, maxUndoDepth = 2)
    var appliedCount = 0
    editor.onApplyModel = { appliedCount += 1 }

    val opts =
      SceneEditOptions(
        target = "Chair",
        preserveTransform = true,
        preserveTargetName = true,
        constraints =
          SceneEditConstraints(
            preserveHeightTolerance = 0.05,
            maxBounds = doubleArrayOf(1.0, 1.0, 1.0),
          ),
      )

    // 1. Preview + constraint grading + reject.
    val p1 = editor.previewNodeEdit(repGlb, opts)
    assertEquals(SceneEditStatus.PREVIEW, p1.status)
    assertTrue(p1.applied)
    assertEquals(2, p1.constraints.size)
    assertTrue(p1.constraints.all { it.passed })
    assertTrue(editor.hasPendingPreview)
    assertEquals(1, appliedCount)

    val rej = editor.rejectNodeEdit()
    assertEquals(SceneEditStatus.REJECTED, rej.status)
    assertFalse(editor.hasPendingPreview)
    assertEquals(0, editor.revision)
    assertEquals(2, appliedCount)

    // 2. Preview + accept commits spliced GLB and preserves transform & name.
    editor.previewNodeEdit(repGlb, opts)
    val acc = editor.acceptNodeEdit()
    assertEquals(SceneEditStatus.ACCEPTED, acc.status)
    assertEquals(1, acc.revision)
    assertEquals(1, acc.undoDepth)

    val session = XRLiveRuntimeSession.fromGlb(ByteBuffer.wrap(editor.currentGlb))
    val chairIdx = session.nodeIndexOf("Chair")
    assertTrue(chairIdx >= 0)
    assertTrue(session.nodeIndexOf("Table") >= 0)
    val tr = session.nodeTransform(chairIdx)!!
    assertEquals(1.5f, tr.translation[0], 1e-3f)
    assertEquals(-1.0f, tr.translation[2], 1e-3f)

    // 3. Undo restores original GLB.
    val undone = editor.undoNodeEdit()
    assertEquals(SceneEditStatus.UNDONE, undone.status)
    assertEquals(2, undone.revision)
    assertEquals(0, undone.undoDepth)
    assertArrayEquals(baseGlb, editor.currentGlb)
  }
}
