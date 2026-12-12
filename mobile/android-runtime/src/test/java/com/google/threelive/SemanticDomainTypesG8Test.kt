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

/** Phase G8 cross-platform domain semantic node tests (Industrial, Science, Electronics) on Android. */
class SemanticDomainTypesG8Test {

  private fun parse(json: String): Map<String, Any?> =
    requireNotNull(MiniJson.parseObjectOrNull(json)) { "Invalid JSON: $json" }

  @Test
  fun allTenDomainTypesRegistered() {
    val doc = SemanticSceneDocument("android_g8_types")
    val res = parse(doc.call("""{"op":"listTypes"}"""))
    assertEquals(true, res["ok"])
    val types = (MiniJson.asList(res["result"]) ?: emptyList()).map { it.toString() }.toSet()
    val expected = listOf(
      "industrial.pump",
      "industrial.valve",
      "industrial.pipeRun",
      "industrial.conveyor",
      "science.moleculeDataset",
      "science.representation",
      "science.scalarField",
      "electronics.pcbBoard",
      "electronics.connector",
      "electronics.wire",
    )
    for (t in expected) {
      assertTrue("Missing type $t", types.contains(t))
    }
  }

  @Test
  fun industrialPumpMoveUpdatesPipeRunScript() {
    val doc = SemanticSceneDocument("android_g8_ind")
    val r1 = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 0,
          "ops": [
            {"op": "addNode", "node": {"id": "pump_1", "type": "industrial.pump", "props": {"suctionSize": "DN80", "dischargeSize": "DN50"}, "transform": {"position": [0, 0, 0]}}},
            {"op": "addNode", "node": {"id": "valve_1", "type": "industrial.valve", "props": {"kind": "butterfly", "size": "DN50", "includeActuator": true}, "transform": {"position": [2.2, 0.7, 0.2]}}},
            {"op": "addNode", "node": {
              "id": "pipe_1",
              "type": "industrial.pipeRun",
              "props": {"size": "DN50", "flangedEnds": true},
              "relationships": [
                {"kind": "attachedTo", "targetId": "pump_1", "childFrame": "start", "parentFrame": "discharge"},
                {"kind": "attachedTo", "targetId": "valve_1", "childFrame": "end", "parentFrame": "inlet"}
              ]
            }},
            {"op": "addNode", "node": {"id": "conv_1", "type": "industrial.conveyor", "props": {"kind": "roller", "length": 2.5}, "transform": {"position": [0, 0, -1.5]}}}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(true, r1["ok"])

    val move = parse(
      doc.call("""{"op":"apply","baseRevision":1,"ops":[{"op":"setTransform","id":"pump_1","transform":{"position":[0.7,0.2,-0.3]}}]}""")
    )
    assertEquals(true, move["ok"])
    val script = doc.toScript()
    assertTrue(script.contains("CentrifugalPumpGeometry"))
    assertTrue(script.contains("PipeRunGeometry"))
    assertTrue(script.contains("ConveyorGeometry"))
    assertTrue(script.contains("scene.updateMatrixWorld(true)"))
    assertTrue(script.contains("0.7, 0.2, -0.3"))
    assertFalse("pipeRun must not emit rigid Frames.attach", script.contains("THREE.Frames.attach"))
  }

  @Test
  fun scienceRepresentationSwitchPreservesAtomIdsAndDatasetRoundTrips() {
    val doc = SemanticSceneDocument("android_g8_sci")
    val r1 = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 0,
          "ops": [
            {"op": "addNode", "node": {
              "id": "heme_ds",
              "type": "science.moleculeDataset",
              "props": {"preset": "ethanol", "structureId": "1MBN-HEM"},
              "dataset": {
                "atoms": [
                  {"id": "A:HEM1:FE", "element": "Fe", "position": [0, 0, 0]},
                  {"id": "A:HEM1:NA", "element": "N", "position": [2, 0, 0]},
                  {"id": "A:HEM1:NB", "element": "N", "position": [0, 2, 0]}
                ],
                "bonds": [[0, 1], [0, 2]],
                "caPoints": [[-2, 0, 0], [0, 1, 0.5], [2, 0, 0]]
              }
            }},
            {"op": "addNode", "node": {
              "id": "heme_rep",
              "type": "science.representation",
              "props": {"style": "ball-and-stick", "scale": 0.1},
              "relationships": [{"kind": "associatedWith", "targetId": "heme_ds"}]
            }},
            {"op": "addNode", "node": {
              "id": "iso_1",
              "type": "science.scalarField",
              "props": {"preset": "gyroid", "resolution": 12, "unit": "e/A^3"}
            }}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(true, r1["ok"])
    val bsScript = doc.toScript()
    assertTrue(bsScript.contains("createMoleculeGroup"))
    assertTrue(bsScript.contains("IsoSurfaceGeometry"))
    assertTrue(bsScript.contains("A:HEM1:FE"))

    val sw = parse(
      doc.call("""{"op":"apply","baseRevision":1,"ops":[{"op":"updateProps","id":"heme_rep","props":{"style":"ribbon","colorScheme":"secondary"}}]}""")
    )
    assertEquals(true, sw["ok"])
    val ribScript = doc.toScript()
    assertTrue(ribScript.contains("RibbonGeometry"))
    assertTrue(ribScript.contains("A:HEM1:FE"))
    assertTrue(ribScript.contains("A:HEM1:NA"))
    assertTrue(ribScript.contains("A:HEM1:NB"))

    // Serialize -> load into isolated docB preserves dataset
    val serJson = parse(doc.call("""{"op":"serialize"}"""))["json"] as String
    val docB = SemanticSceneDocument("android_g8_sci_b")
    assertEquals(true, parse(docB.call(MiniJson.stringify(mapOf("op" to "load", "json" to serJson))))["ok"])
    assertTrue(docB.toScript().contains("A:HEM1:FE"))
  }

  @Test
  fun electronicsConnectorMoveWireNetValidationAndAtomicRollback() {
    val doc = SemanticSceneDocument("android_g8_elec")
    val r1 = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 0,
          "ops": [
            {"op": "addNode", "node": {"id": "pcb_1", "type": "electronics.pcbBoard", "props": {"width": 0.1, "depth": 0.08}}},
            {"op": "addNode", "node": {"id": "j1", "type": "electronics.connector", "props": {"kind": "jst-xh", "poles": 4, "designator": "J1", "net": "SPI_SCK"}, "transform": {"position": [-0.03, 0.002, 0]}, "relationships": [{"kind": "containedBy", "targetId": "pcb_1"}]}},
            {"op": "addNode", "node": {"id": "j2", "type": "electronics.connector", "props": {"kind": "jst-xh", "poles": 4, "designator": "J2", "net": "SPI_SCK"}, "transform": {"position": [0.03, 0.002, 0]}, "relationships": [{"kind": "containedBy", "targetId": "pcb_1"}]}},
            {"op": "addNode", "node": {
              "id": "wire_sck",
              "type": "electronics.wire",
              "props": {"archHeight": 0.012, "net": "SPI_SCK"},
              "relationships": [
                {"kind": "attachedTo", "targetId": "j1", "childFrame": "from", "parentFrame": "mate"},
                {"kind": "attachedTo", "targetId": "j2", "childFrame": "to", "parentFrame": "mate"}
              ]
            }}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(true, r1["ok"])

    // Boolean & vec3 validation + mid-batch atomic rollback
    val badVec = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 1,
          "ops": [
            {"op": "updateProps", "id": "wire_sck", "props": {"net": "SHOULD_ROLLBACK"}},
            {"op": "updateProps", "id": "wire_sck", "props": {"from": [1, 2]}}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(false, badVec["ok"])
    assertEquals("VALIDATION_ERROR", badVec["code"])
    assertEquals(1, doc.currentRevision)
    val wireNode = MiniJson.asMap(parse(doc.call("""{"op":"get","id":"wire_sck"}"""))["result"])!!
    assertEquals("SPI_SCK", MiniJson.asMap(wireNode["props"])!!["net"])

    val move = parse(
      doc.call("""{"op":"apply","baseRevision":1,"ops":[{"op":"setTransform","id":"j2","transform":{"position":[0.045,0.002,0.02]}}]}""")
    )
    assertEquals(true, move["ok"])
    val script = doc.toScript()
    assertTrue(script.contains("WireHarnessGeometry"))
    assertTrue(script.contains("SPI_SCK"))
    assertTrue(script.contains("0.045, 0.002, 0.02"))
  }

  @Test
  fun enumMaterialAndInjectionHardeningAndReverseAssociationOrder() {
    val doc = SemanticSceneDocument("android_g8\nevil()\u2028")
    val r1 = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 0,
          "ops": [
            {"op": "addNode", "node": {"id": "a_pcb", "type": "electronics.pcbBoard", "props": {}, "transform": {"position": [1.0, 0.2, 0.0]}}},
            {"op": "addNode", "node": {"id": "a_j1", "type": "electronics.connector", "props": {"net": "SDA"}, "relationships": [{"kind": "containedBy", "targetId": "a_pcb"}, {"kind": "associatedWith", "targetId": "z_wire"}]}},
            {"op": "addNode", "node": {"id": "z_wire", "type": "electronics.wire", "props": {"net": "SDA"}, "relationships": [{"kind": "containedBy", "targetId": "a_pcb"}, {"kind": "attachedTo", "targetId": "a_j1", "childFrame": "from", "parentFrame": "mate"}]}},
            {"op": "addNode", "node": {"id": "sf_1", "type": "science.scalarField", "props": {"colormap": "plddt", "resolution": 10}}}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(true, r1["ok"])

    // Invalid enum & material injection rejected
    val badEnum = parse(doc.call("""{"op":"apply","ops":[{"op":"updateProps","id":"sf_1","props":{"colormap":"grayscale"}}]}"""))
    assertEquals(false, badEnum["ok"])
    val badMat = parse(doc.call("""{"op":"apply","ops":[{"op":"setMaterial","id":"sf_1","material":{"roughness":"0.5});evil();({"}}]}"""))
    assertEquals(false, badMat["ok"])

    val script = doc.toScript()
    val firstLine = script.lineSequence().first()
    assertTrue(firstLine.startsWith("// SemanticDocument \"android_g8 evil() \""))
    assertFalse(script.contains("\u2028"))
    // a_j1 must be declared before z_wire despite reverse associatedWith edge
    assertTrue(script.indexOf("\"a_j1\"") < script.indexOf("WireHarnessGeometry"))
  }
}
