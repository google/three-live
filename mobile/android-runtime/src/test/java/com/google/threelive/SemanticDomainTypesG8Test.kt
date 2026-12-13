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

/** Phase G8 cross-platform domain semantic node tests (Industrial, Science) on Android. */
class SemanticDomainTypesG8Test {

  private fun parse(json: String): Map<String, Any?> =
    requireNotNull(MiniJson.parseObjectOrNull(json)) { "Invalid JSON: $json" }

  @Test
  fun allSevenDomainTypesRegistered() {
    val doc = SemanticSceneDocument("android_g8_types", domainPacks = SemanticDomainTypePacks.all)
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
    )
    for (t in expected) {
      assertTrue("Missing type $t", types.contains(t))
    }
  }

  @Test
  fun industrialPumpMoveUpdatesPipeRunScript() {
    val doc = SemanticSceneDocument("android_g8_ind", domainPacks = SemanticDomainTypePacks.all)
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
    val doc = SemanticSceneDocument("android_g8_sci", domainPacks = SemanticDomainTypePacks.all)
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
    val docB = SemanticSceneDocument("android_g8_sci_b", domainPacks = SemanticDomainTypePacks.all)
    assertEquals(true, parse(docB.call(MiniJson.stringify(mapOf("op" to "load", "json" to serJson))))["ok"])
    assertTrue(docB.toScript().contains("A:HEM1:FE"))
  }

  @Test
  fun industrialValidationAndAtomicRollback() {
    val doc = SemanticSceneDocument("android_g8_rollback", domainPacks = SemanticDomainTypePacks.all)
    val r1 = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 0,
          "ops": [
            {"op": "addNode", "node": {"id": "pump_1", "type": "industrial.pump", "props": {"suctionSize": "DN80", "dischargeSize": "DN50"}}},
            {"op": "addNode", "node": {"id": "valve_1", "type": "industrial.valve", "props": {"kind": "butterfly", "size": "DN50"}}}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(true, r1["ok"])

    // Mid-batch atomic rollback on validation error
    val badBatch = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 1,
          "ops": [
            {"op": "updateProps", "id": "valve_1", "props": {"size": "DN100"}},
            {"op": "updateProps", "id": "pump_1", "props": {"motorPowerKw": 99999}}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(false, badBatch["ok"])
    assertEquals("VALIDATION_ERROR", badBatch["code"])
    assertEquals(1, doc.currentRevision)
    val valveNode = MiniJson.asMap(parse(doc.call("""{"op":"get","id":"valve_1"}"""))["result"])!!
    assertEquals("DN50", MiniJson.asMap(valveNode["props"])!!["size"])
  }

  @Test
  fun enumMaterialAndInjectionHardeningAndReverseAssociationOrder() {
    val doc = SemanticSceneDocument("android_g8\nevil()\u2028", domainPacks = SemanticDomainTypePacks.all)
    val r1 = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 0,
          "ops": [
            {"op": "addNode", "node": {"id": "a_pump", "type": "industrial.pump", "props": {"suctionSize": "DN50", "dischargeSize": "DN50"}, "transform": {"position": [1.0, 0.2, 0.0]}, "relationships": [{"kind": "associatedWith", "targetId": "z_pipe"}]}},
            {"op": "addNode", "node": {"id": "z_pipe", "type": "industrial.pipeRun", "props": {"size": "DN50"}, "relationships": [{"kind": "attachedTo", "targetId": "a_pump", "childFrame": "start", "parentFrame": "discharge"}]}},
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
    // a_pump must be declared before z_pipe despite reverse associatedWith edge
    assertTrue(script.indexOf("\"a_pump\"") < script.indexOf("PipeRunGeometry"))
  }
}
