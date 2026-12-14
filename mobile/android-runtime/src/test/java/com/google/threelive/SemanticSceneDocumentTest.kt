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
    val doc = SemanticSceneDocument("n5_android_doc", domainPacks = SemanticDomainTypePacks.all)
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

  @Test
  fun pluggableDomainPacksAndCoreIsolation() {
    SemanticSceneDocument.clearDomainPacks()
    try {
      // 1. Default store exposes only core Layer 3 types and rejects Layer 4 types.
      val coreDoc = SemanticSceneDocument("android_core_only")
      val coreTypes = MiniJson.asList(parse(coreDoc.call("""{"op":"listTypes"}"""))["result"])
      assertEquals(listOf("core.box", "core.cylinder", "core.group"), coreTypes)
      val rej = parse(
        coreDoc.call(
          """{"op":"apply","baseRevision":0,"ops":[{"op":"addNode","node":{"id":"w1","type":"architecture.wall","props":{}}}]}"""
        )
      )
      assertEquals(false, rej["ok"])
      assertEquals("UNKNOWN_TYPE", rej["code"])

      // 2. Selective single-pack opt-in.
      val mechOnly = SemanticSceneDocument(
        "android_mech_only",
        domainPacks = listOf(SemanticDomainTypePacks.mechanical),
      )
      val mechTypes =
        (MiniJson.asList(parse(mechOnly.call("""{"op":"listTypes"}"""))["result"]) ?: emptyList())
          .map { it.toString() }
          .toSet()
      assertTrue(mechTypes.contains("mechanical.spurGear"))
      assertFalse(mechTypes.contains("architecture.wall"))
      assertFalse(mechTypes.contains("industrial.pump"))

      // 3. Custom third-party pack: enumValues, defaultMaterial, endpointRouted, emitScript.
      val customPack = SemanticDomainPack(
        name = "acme.custom",
        types = listOf(
          SemanticSceneDocument.TypeDefinition(
            type = "acme.conduit",
            typeVersion = 1,
            description = "Custom endpoint-routed conduit",
            fields = listOf(
              SemanticSceneDocument.FieldSchema(
                name = "grade",
                kind = "string",
                defaultValue = "std",
                enumValues = listOf("std", "heavy"),
              )
            ),
            defaultMaterial = SemanticSceneDocument.DefaultMaterial(
              color = 0x123456,
              roughness = 0.25,
              metalness = 0.8,
            ),
            endpointRouted = true,
            emitScript = { ctx ->
              val grade = ctx.props["grade"] as? String ?: "std"
              listOf(
                "const ${ctx.varName} = new THREE.Group(); ${ctx.varName}.userData = {grade: ${MiniJson.stringify(grade)}, color: ${ctx.color}, r: ${ctx.roughness}, m: ${ctx.metalness}};"
              )
            },
          )
        ),
      )
      val customDoc = SemanticSceneDocument.core("android_custom")
      customDoc.registerDomainPack(customPack)
      val desc = parse(customDoc.call("""{"op":"describeType","type":"acme.conduit"}"""))
      val fields = MiniJson.asList(MiniJson.asMap(desc["result"])!!["fields"])!!
      val f0 = MiniJson.asMap(fields[0])!!
      assertEquals("enum", f0["kind"])
      assertEquals(listOf("std", "heavy"), MiniJson.asList(f0["values"]))

      val badEnum = parse(
        customDoc.call(
          """{"op":"apply","baseRevision":0,"ops":[{"op":"addNode","node":{"id":"c1","type":"acme.conduit","props":{"grade":"invalid"}}}]}"""
        )
      )
      assertEquals(false, badEnum["ok"])
      assertEquals("VALIDATION_ERROR", badEnum["code"])

      val okAdd = parse(
        customDoc.call(
          """{"op":"apply","baseRevision":0,"ops":[
            {"op":"addNode","node":{"id":"anchor","type":"core.box","props":{}}},
            {"op":"addNode","node":{"id":"c1","type":"acme.conduit","props":{"grade":"heavy"},"transform":{"position":[9,8,7]},"relationships":[{"kind":"attachedTo","targetId":"anchor","childFrame":"start","parentFrame":"out"}]}}
          ]}"""
        )
      )
      assertEquals(true, okAdd["ok"])
      val script = customDoc.toScript()
      assertTrue(script.contains("""grade: "heavy""""))
      assertTrue(script.contains("r: 0.25, m: 0.8"))
      assertTrue(script.contains("color: ${0x123456}"))
      assertFalse(script.contains("THREE.Frames.attach"))
      assertFalse(script.contains("position.set(9.0, 8.0, 7.0)"))
      assertTrue(customDoc.unregisterType("  acme.conduit\uFEFF "))
      assertFalse(customDoc.unregisterType("acme.conduit"))

      // 4. Global registry: register, replace-in-place, core() isolation, unregister.
      SemanticSceneDocument.registerDomainPack(customPack)
      SemanticSceneDocument.registerDomainPack(
        SemanticDomainPack(
          name = "  acme.custom  ",
          types = listOf(
            SemanticSceneDocument.TypeDefinition(
              type = "acme.beacon",
              typeVersion = 1,
              description = "Replacement",
              fields = emptyList(),
            )
          ),
        )
      )
      assertEquals(listOf("acme.custom"), SemanticSceneDocument.getRegisteredDomainPackNames())
      val inherited = SemanticSceneDocument("android_inherits")
      val isolated = SemanticSceneDocument.core("android_isolated")
      val inhTypes =
        (MiniJson.asList(parse(inherited.call("""{"op":"listTypes"}"""))["result"]) ?: emptyList())
          .map { it.toString() }
          .toSet()
      val isoTypes = MiniJson.asList(parse(isolated.call("""{"op":"listTypes"}"""))["result"])
      assertTrue(inhTypes.contains("acme.beacon"))
      assertFalse(inhTypes.contains("acme.conduit"))
      assertEquals(listOf("core.box", "core.cylinder", "core.group"), isoTypes)
      assertTrue(SemanticSceneDocument.unregisterDomainPack("acme.custom"))
      assertFalse(SemanticSceneDocument.unregisterDomainPack("acme.custom"))

      // 5. Validation + atomic pack registration + 64-pack cap.
      fun assertThrowsIAE(block: () -> Unit) {
        var threw = false
        try {
          block()
        } catch (_: IllegalArgumentException) {
          threw = true
        }
        assertTrue("Expected IllegalArgumentException", threw)
      }
      assertThrowsIAE { SemanticSceneDocument.registerDomainPack(SemanticDomainPack("   ", emptyList())) }
      assertThrowsIAE { SemanticSceneDocument.registerDomainPack(SemanticDomainPack("bad\u0000name", emptyList())) }
      assertThrowsIAE {
        SemanticSceneDocument.registerDomainPack(
          SemanticDomainPack("a".repeat(SemanticSceneDocument.MAX_DOMAIN_PACK_NAME_LENGTH + 1), emptyList())
        )
      }
      assertThrowsIAE {
        isolated.registerDomainPack(
          SemanticDomainPack(
            name = "partial",
            types = listOf(
              SemanticSceneDocument.TypeDefinition("partial.ok", 1, "ok", emptyList()),
              SemanticSceneDocument.TypeDefinition("  ", 1, "bad", emptyList()),
            ),
          )
        )
      }
      val isoAfter =
        (MiniJson.asList(parse(isolated.call("""{"op":"listTypes"}"""))["result"]) ?: emptyList())
          .map { it.toString() }
          .toSet()
      assertFalse(isoAfter.contains("partial.ok"))

      SemanticSceneDocument.clearDomainPacks()
      for (i in 0 until SemanticSceneDocument.MAX_DOMAIN_PACKS) {
        SemanticSceneDocument.registerDomainPack(SemanticDomainPack("cap.pack.$i", emptyList()))
      }
      assertThrowsIAE {
        SemanticSceneDocument.registerDomainPack(SemanticDomainPack("cap.pack.overflow", emptyList()))
      }
      // Replacement while at capacity succeeds.
      SemanticSceneDocument.registerDomainPack(SemanticDomainPack("cap.pack.0", emptyList()))

      // registerAll loads all 26 standard domain types + 3 core = 29.
      val fullDoc = SemanticSceneDocument.core("android_full")
      SemanticDomainTypePacks.registerAll(fullDoc)
      val fullTypes = MiniJson.asList(parse(fullDoc.call("""{"op":"listTypes"}"""))["result"])!!
      assertEquals(29, fullTypes.size)

      // Atomic bulk global registration near 64-pack cap leaves zero partial registrations.
      SemanticSceneDocument.clearDomainPacks()
      for (i in 0 until SemanticSceneDocument.MAX_DOMAIN_PACKS - 2) {
        SemanticSceneDocument.registerDomainPack(SemanticDomainPack("bulk.pre.$i", emptyList()))
      }
      assertThrowsIAE { SemanticDomainTypePacks.registerAllAsDefaults() }
      assertEquals(
        SemanticSceneDocument.MAX_DOMAIN_PACKS - 2,
        SemanticSceneDocument.getRegisteredDomainPackNames().size,
      )

      // NBSP whitespace rejection, duplicate type rejection, defensive list copy, empty enum rejection.
      assertThrowsIAE { SemanticSceneDocument.registerDomainPack(SemanticDomainPack("\u00A0\uFEFF", emptyList())) }
      assertThrowsIAE {
        isolated.registerDomainPack(
          SemanticDomainPack(
            name = "dup.pack",
            types = listOf(
              SemanticSceneDocument.TypeDefinition("dup.a", 1, "a", emptyList()),
              SemanticSceneDocument.TypeDefinition("  dup.a  ", 1, "b", emptyList()),
            ),
          )
        )
      }
      val mutEnums = mutableListOf("x", "y")
      isolated.registerType(
        SemanticSceneDocument.TypeDefinition(
          type = "edge.emptyEnum",
          typeVersion = 1,
          description = "empty enum",
          fields = listOf(
            SemanticSceneDocument.FieldSchema("e", "enum", "", enumValues = emptyList()),
            SemanticSceneDocument.FieldSchema("n", "number", 1.0, enumValues = listOf("ignored")),
            SemanticSceneDocument.FieldSchema("m", "string", "x", enumValues = mutEnums),
          ),
        )
      )
      mutEnums.add("mutated")
      val edgeDesc = parse(isolated.call("""{"op":"describeType","type":"edge.emptyEnum"}"""))
      val edgeFields = MiniJson.asList(MiniJson.asMap(edgeDesc["result"])!!["fields"])!!
      assertEquals("enum", MiniJson.asMap(edgeFields[0])!!["kind"])
      assertEquals(emptyList<Any?>(), MiniJson.asMap(edgeFields[0])!!["values"])
      assertEquals("number", MiniJson.asMap(edgeFields[1])!!["kind"])
      assertEquals(listOf("x", "y"), MiniJson.asMap(edgeFields[2])!!["values"])
      val emptyEnumRej = parse(
        isolated.call("""{"op":"apply","baseRevision":0,"ops":[{"op":"addNode","node":{"id":"e1","type":"edge.emptyEnum","props":{"e":"x"}}}]}""")
      )
      assertEquals(false, emptyEnumRej["ok"])
    } finally {
      SemanticSceneDocument.clearDomainPacks()
    }
  }
}
