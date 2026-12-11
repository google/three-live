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
import org.junit.Assert.assertTrue
import org.junit.Test

/** Phase N4 cross-platform Semantic Scene Document tests on Android. */
class SemanticSceneDocumentTest {

  private fun parse(json: String): Map<String, Any?> =
    requireNotNull(MiniJson.parseObjectOrNull(json)) { "Invalid JSON: $json" }

  @Test
  fun transactionsConflictCycleUndoRedoIsolationAndToScript() {
    val doc = SemanticSceneDocument("android_doc")

    val r1 = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 0,
          "ops": [
            {"op": "addNode", "node": {"id": "root_grp", "type": "core.group", "props": {}}},
            {"op": "addNode", "node": {
              "id": "box_1",
              "type": "core.box",
              "props": {"width": 1.2, "height": 0.8, "depth": 0.6},
              "transform": {"position": [0, 0.4, 0]},
              "relationships": [{"kind": "containedBy", "targetId": "root_grp"}]
            }}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(true, r1["ok"])
    assertEquals(1, (r1["revision"] as Number).toInt())
    assertTrue(doc.ownsNode("box_1"))

    // Stale baseRevision rejected
    val stale = parse(
      doc.call("""{"op":"apply","baseRevision":0,"ops":[{"op":"updateProps","id":"box_1","props":{"width":2.0}}]}""")
    )
    assertEquals(false, stale["ok"])
    assertEquals("CONFLICT", stale["code"])

    // Cycle rejected atomically
    val cyc = parse(
      doc.call("""{"op":"apply","baseRevision":1,"ops":[{"op":"setRelationships","id":"root_grp","relationships":[{"kind":"containedBy","targetId":"box_1"}]}]}""")
    )
    assertEquals(false, cyc["ok"])
    assertEquals("CYCLE_ERROR", cyc["code"])

    // Update, undo, redo
    val upd = parse(
      doc.call("""{"op":"apply","baseRevision":1,"ops":[{"op":"updateProps","id":"box_1","props":{"width":2.4}}]}""")
    )
    assertEquals(true, upd["ok"])
    assertEquals(true, parse(doc.call("""{"op":"undo"}"""))["ok"])
    val afterUndo = parse(doc.call("""{"op":"get","id":"box_1"}"""))
    val undoProps = MiniJson.asMap(MiniJson.asMap(afterUndo["result"])!!["props"])!!
    assertEquals(1.2, (undoProps["width"] as Number).toDouble(), 1e-6)
    assertEquals(true, parse(doc.call("""{"op":"redo"}"""))["ok"])

    // Serialize -> load into isolated docB
    val serJson = parse(doc.call("""{"op":"serialize"}"""))["json"] as String
    val docB = SemanticSceneDocument("android_doc_b")
    val loadReq = MiniJson.stringify(mapOf("op" to "load", "json" to serJson))
    assertEquals(true, parse(docB.call(loadReq))["ok"])
    docB.call("""{"op":"apply","ops":[{"op":"updateProps","id":"box_1","props":{"width":5.0}}]}""")
    val docAGet = parse(doc.call("""{"op":"get","id":"box_1"}"""))
    val docAProps = MiniJson.asMap(MiniJson.asMap(docAGet["result"])!!["props"])!!
    assertEquals(2.4, (docAProps["width"] as Number).toDouble(), 1e-6)
    assertFalse(doc.ownsNode("nonexistent"))

    // Deterministic script emission for full-rebuild compiler path
    val script = doc.toScript()
    assertTrue(script.contains("BoxGeometry(2.4, 0.8, 0.6)"))
    assertTrue(script.contains("\"semanticId\": \"box_1\""))
  }

  @Test
  fun domainTypesWindowResizeGearTeethAndCabinetAttachedTo() {
    val doc = SemanticSceneDocument("n5_android_doc")
    val r1 = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 0,
          "ops": [
            {"op": "addNode", "node": {"id": "wall_1", "type": "architecture.wall", "props": {"length": 5.0, "height": 2.8}}},
            {"op": "addNode", "node": {
              "id": "win_1",
              "type": "architecture.window",
              "props": {"width": 1.2192, "height": 1.2192, "sillHeight": 0.9, "style": "arched", "arch": "semicircular"},
              "relationships": [{"kind": "hostedBy", "targetId": "wall_1"}]
            }},
            {"op": "addNode", "node": {"id": "gear_1", "type": "mechanical.spurGear", "props": {"teeth": 16, "module": 0.008}}},
            {"op": "addNode", "node": {"id": "cab_1", "type": "interior.cabinet", "props": {"width": 0.8}}},
            {"op": "addNode", "node": {
              "id": "cab_2",
              "type": "interior.cabinet",
              "props": {"width": 0.6},
              "relationships": [{"kind": "attachedTo", "targetId": "cab_1", "childFrame": "left", "parentFrame": "right"}]
            }}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(true, r1["ok"])

    val r2 = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 1,
          "ops": [
            {"op": "updateProps", "id": "win_1", "props": {"width": 1.3716, "height": 1.3716}},
            {"op": "updateProps", "id": "gear_1", "props": {"teeth": 24}}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(true, r2["ok"])

    val script = doc.toScript()
    assertTrue(script.contains("1.3716"))
    assertTrue(script.contains("teeth: 24"))
    assertTrue(script.contains("THREE.Frames.attach("))
    assertTrue(script.contains("semicircular"))

    // Undo restores 48" window
    assertEquals(true, parse(doc.call("""{"op":"undo"}"""))["ok"])
    assertTrue(doc.toScript().contains("1.2192"))
  }
}
