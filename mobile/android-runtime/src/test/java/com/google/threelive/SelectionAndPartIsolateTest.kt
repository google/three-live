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

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase N7 cross-platform parity tests for bounded/sanitized selection `extras` and part-level
 * hide/isolate/restore on Android.
 */
class SelectionAndPartIsolateTest {

  private val assemblyGltf =
    """
    {
      "nodes": [
        {
          "name": "Bolt_A",
          "mesh": 0,
          "extras": {
            "layer": "Fasteners",
            "partId": "M6_Bolt",
            "torqueNm": 12.5,
            "__proto__": {"polluted": true},
            "constructor": "bad",
            "__tlInternal": 99
          }
        },
        {"name": "Bolt_B", "mesh": 0, "extras": {"layer": "Fasteners"}},
        {"name": "Cover_Top", "mesh": 0, "extras": {"layer": "Housing"}},
        {"name": "Base_Plate", "mesh": 0, "extras": {"layer": "Housing"}}
      ],
      "meshes": [{"primitives": []}]
    }
    """
      .trimIndent()

  @Test
  fun selectionDetailIncludesSanitizedExtras() {
    val session = XRLiveRuntimeSession(assemblyGltf)
    val detail = session.selectionDetail(0)
    assertNotNull(detail)
    assertEquals("Bolt_A", detail!!.nodeName)
    assertNotNull(detail.extrasJson)

    val extras = session.nodeExtras(0)
    assertNotNull(extras)
    assertEquals("M6_Bolt", extras!!["partId"])
    assertEquals(12.5, (extras["torqueNm"] as Number).toDouble(), 1e-6)
    assertNull(extras["__proto__"])
    assertNull(extras["constructor"])
    assertNull(extras["__tlInternal"])
  }

  @Test
  fun partHideIsolateAndExactRestore() {
    val sessionA = XRLiveRuntimeSession(assemblyGltf)
    val sessionB = XRLiveRuntimeSession(assemblyGltf)
    val layersA = LayersController(sessionA)
    val layersB = LayersController(sessionB)

    // Hide Bolt_A without affecting sibling Bolt_B
    assertTrue(layersA.hidePart("Bolt_A"))
    assertFalse(sessionA.isNodeVisible(0))
    assertTrue(sessionA.isNodeVisible(1))
    assertTrue(sessionA.isNodeVisible(2))

    // Isolate Cover_Top
    assertTrue(layersA.isolatePart("Cover_Top"))
    assertFalse(sessionA.isNodeVisible(0))
    assertFalse(sessionA.isNodeVisible(1))
    assertTrue(sessionA.isNodeVisible(2))
    assertFalse(sessionA.isNodeVisible(3))

    // Second session shares zero state
    assertTrue(sessionB.isNodeVisible(0))
    assertTrue(sessionB.isNodeVisible(1))

    // Restore recovers exact original visibility
    layersA.restoreParts()
    for (i in 0 until 4) {
      assertTrue(sessionA.isNodeVisible(i))
    }
    layersA.dispose()
    layersB.dispose()
  }

  @Test
  fun parseSelectedMeshesAndResolveNodeIndices() {
    assertTrue(XRLiveRuntimeSession.parseSelectedMeshes(null).isEmpty())
    assertTrue(XRLiveRuntimeSession.parseSelectedMeshes("   ").isEmpty())
    assertEquals(listOf("Bolt_A"), XRLiveRuntimeSession.parseSelectedMeshes("Bolt_A"))
    assertEquals(
      listOf("Chair, Left"),
      XRLiveRuntimeSession.parseSelectedMeshes("Chair, Left"),
    )
    assertEquals(
      listOf("Bolt_A", "Cover_Top"),
      XRLiveRuntimeSession.parseSelectedMeshes("""["Bolt_A","Cover_Top","Bolt_A",""]"""),
    )
    assertEquals(
      listOf("[Bracketed]"),
      XRLiveRuntimeSession.parseSelectedMeshes("""["[Bracketed]"]"""),
    )
    assertTrue(XRLiveRuntimeSession.parseSelectedMeshes("[invalid").isEmpty())
    assertEquals(
      XRLiveRuntimeSession.MAX_SELECTED_MESHES,
      XRLiveRuntimeSession.parseSelectedMeshes(
        (0 until 80).joinToString(prefix = "[", postfix = "]") { "\"M$it\"" }
      ).size,
    )

    val session = XRLiveRuntimeSession(assemblyGltf)
    assertEquals(setOf(0), session.resolveSelectedNodeIndices("Bolt_A"))
    assertEquals(
      setOf(0, 2),
      session.resolveSelectedNodeIndices("""["Bolt_A","Missing","Cover_Top"]"""),
    )
    assertTrue(session.resolveSelectedNodeIndices("").isEmpty())
  }
}
