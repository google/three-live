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

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Phase N4 cross-platform Semantic Scene Document tests on Android. */
class SemanticSceneDocumentTest {

  @Test
  fun transactionsConflictCycleUndoRedoIsolationAndToScript() {
    val doc = SemanticSceneDocument("android_doc")

    val r1 = JSONObject(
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
    assertTrue(r1.getBoolean("ok"))
    assertEquals(1, r1.getInt("revision"))
    assertTrue(doc.ownsNode("box_1"))

    // Stale baseRevision rejected
    val stale = JSONObject(
      doc.call("""{"op":"apply","baseRevision":0,"ops":[{"op":"updateProps","id":"box_1","props":{"width":2.0}}]}""")
    )
    assertFalse(stale.getBoolean("ok"))
    assertEquals("CONFLICT", stale.getString("code"))

    // Cycle rejected atomically
    val cyc = JSONObject(
      doc.call("""{"op":"apply","baseRevision":1,"ops":[{"op":"setRelationships","id":"root_grp","relationships":[{"kind":"containedBy","targetId":"box_1"}]}]}""")
    )
    assertFalse(cyc.getBoolean("ok"))
    assertEquals("CYCLE_ERROR", cyc.getString("code"))

    // Update, undo, redo
    val upd = JSONObject(
      doc.call("""{"op":"apply","baseRevision":1,"ops":[{"op":"updateProps","id":"box_1","props":{"width":2.4}}]}""")
    )
    assertTrue(upd.getBoolean("ok"))
    assertTrue(JSONObject(doc.call("""{"op":"undo"}""")).getBoolean("ok"))
    val afterUndo = JSONObject(doc.call("""{"op":"get","id":"box_1"}"""))
    assertEquals(1.2, afterUndo.getJSONObject("result").getJSONObject("props").getDouble("width"), 1e-6)
    assertTrue(JSONObject(doc.call("""{"op":"redo"}""")).getBoolean("ok"))

    // Serialize -> load into isolated docB
    val serJson = JSONObject(doc.call("""{"op":"serialize"}""")).getString("json")
    val docB = SemanticSceneDocument("android_doc_b")
    val loadReq = JSONObject().put("op", "load").put("json", serJson).toString()
    assertTrue(JSONObject(docB.call(loadReq)).getBoolean("ok"))
    docB.call("""{"op":"apply","ops":[{"op":"updateProps","id":"box_1","props":{"width":5.0}}]}""")
    val docAGet = JSONObject(doc.call("""{"op":"get","id":"box_1"}"""))
    assertEquals(2.4, docAGet.getJSONObject("result").getJSONObject("props").getDouble("width"), 1e-6)

    // Deterministic script emission for full-rebuild compiler path
    val script = doc.toScript()
    assertTrue(script.contains("BoxGeometry(2.4, 0.8, 0.6)"))
    assertTrue(script.contains("\"semanticId\": \"box_1\""))
  }
}
