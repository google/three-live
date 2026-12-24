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

/** `cutaway` dollhouse culling and `character.cameraEngage` (parity with the Web runtime). */
class XRCutawayAndCameraEngageTest {

  private fun pose(x: Float, y: Float, z: Float) = XRPose(floatArrayOf(x, y, z))

  @Test
  fun parseCutawayNormalizesAndRejectsInvalidInput() {
    val t = XRLiveSceneCoreHelper.parseCutaway(mapOf("normal" to listOf(0.0, 0.0, 2.0)))!!
    assertEquals(listOf(0.0, 0.0, 1.0), t.normal)
    assertTrue("castShadow defaults to true", t.castShadow)
    val noShd =
      XRLiveSceneCoreHelper.parseCutaway(
        mapOf("normal" to listOf(0.0, 2.0, 0.0), "castShadow" to false)
      )!!
    assertEquals(listOf(0.0, 1.0, 0.0), noShd.normal)
    assertFalse("castShadow=false opts out", noShd.castShadow)
    assertEquals(
      listOf(0.6, 0.0, 0.8),
      XRLiveSceneCoreHelper.parseCutaway(listOf(3.0, 0.0, 4.0))!!.normal,
    )
    assertNull(XRLiveSceneCoreHelper.parseCutaway(mapOf("normal" to listOf(0.0, 0.0, 0.0))))
    assertNull(
      XRLiveSceneCoreHelper.parseCutaway(
        mapOf("normal" to listOf(1.0, 0.0, 0.0), "enabled" to false)
      )
    )
    assertNull(XRLiveSceneCoreHelper.parseCutaway("front"))
  }

  @Test
  fun cutawayCastShadowFalseSuppressesShadowsOnlyWhileCutAway() {
    val json =
      """{"asset":{"version":"2.0"},"nodes":[
        {"name":"Roof","translation":[0,3,0],"extras":{"xr":{"cutaway":{"normal":[0,1,0],"castShadow":false}}}},
        {"name":"FrontWall","translation":[0,0,2],"extras":{"xr":{"cutaway":{"normal":[0,0,1]}}}}]}"""
    val s = XRLiveRuntimeSession(json)
    s.step(1.0 / 60, pose(0f, 8f, 8f))
    assertTrue(s.isCutAway(0))
    assertTrue(s.isCutAwayShadowSuppressed(0))
    assertFalse(s.effectiveCastShadow(0, true))
    assertTrue(s.isCutAway(1))
    assertFalse("default cutaway keeps casting shadows", s.isCutAwayShadowSuppressed(1))
    assertTrue(s.effectiveCastShadow(1, true))

    s.step(1.0 / 60, pose(0f, 1f, 8f))
    assertFalse(s.isCutAway(0))
    assertFalse(s.isCutAwayShadowSuppressed(0))
    assertTrue(s.effectiveCastShadow(0, true))

    s.step(1.0 / 60, pose(0f, 8f, 8f))
    assertTrue(s.isCutAwayShadowSuppressed(0))
    s.cutawayEnabled = false
    s.step(1.0 / 60, pose(0f, 8f, 8f))
    assertFalse(s.isCutAwayShadowSuppressed(0))
    assertTrue(s.effectiveCastShadow(0, true))
  }

  @Test
  fun cutawayHidesCameraFacingWallsAndRestoresThem() {
    val json =
      """{"asset":{"version":"2.0"},"nodes":[
        {"name":"FrontWall","translation":[0,0,2],"extras":{"xr":{"cutaway":{"normal":[0,0,1]}}}},
        {"name":"BackWall","translation":[0,0,-2]}]}"""
    val s = XRLiveRuntimeSession(json)
    s.step(1.0 / 60, pose(0f, 1.5f, 8f))
    assertTrue(s.isCutAway(0))
    assertFalse(s.isEffectivelyVisible(0))
    assertTrue("authored visibility is untouched", s.isVisible(0))
    assertTrue(s.isEffectivelyVisible(1))

    s.step(1.0 / 60, pose(0f, 1.5f, -8f))
    assertFalse(s.isCutAway(0))
    assertTrue(s.isEffectivelyVisible(0))

    s.step(1.0 / 60, pose(0f, 1.5f, 8f))
    assertTrue(s.isCutAway(0))
    s.cutawayEnabled = false
    s.step(1.0 / 60, pose(0f, 1.5f, 8f))
    assertFalse("cutawayEnabled = false shows every wall", s.isCutAway(0))
    assertTrue(s.isEffectivelyVisible(0))
  }

  @Test
  fun cutawayUsesTheWorldRotationOfTheNode() {
    // Rotated 180 degrees about Y: the authored +Z normal now points to -Z.
    val json =
      """{"asset":{"version":"2.0"},"nodes":[
        {"name":"Wall","translation":[0,0,-2],"rotation":[0,1,0,0],
         "extras":{"xr":{"cutaway":[0,0,1]}}}]}"""
    val s = XRLiveRuntimeSession(json)
    s.step(1.0 / 60, pose(0f, 1.5f, -8f))
    assertTrue(s.isCutAway(0))
    s.step(1.0 / 60, pose(0f, 1.5f, 8f))
    assertFalse(s.isCutAway(0))
  }

  @Test
  fun splitGlassChildSuppressesShadowUnderOpaqueCasterParent() {
    val json =
      """{"asset":{"version":"2.0"},
        "materials":[
          {"name":"Frame","pbrMetallicRoughness":{"baseColorFactor":[0.15,0.15,0.18,1]}},
          {"name":"Glass","alphaMode":"BLEND","pbrMetallicRoughness":{"baseColorFactor":[0.8,0.9,0.95,0.25]}}
        ],
        "meshes":[
          {"primitives":[{"material":0}]},
          {"primitives":[{"material":1}]}
        ],
        "nodes":[
          {"name":"Win_frame","mesh":0,"children":[1],"extras":{"shadow":{"cast":true,"receive":true}}},
          {"name":"Win_frame_glass","mesh":1,"extras":{"shadow":{"cast":false,"receive":false}}}
        ]}"""
    val idx = GltfSceneIndex(json)
    assertTrue("opaque parent frame casts shadows", idx.nodeCastShadow[0])
    assertFalse("split glass child never casts shadows", idx.nodeCastShadow[1])
    assertFalse("split glass child never receives shadows", idx.nodeReceiveShadow[1])
    assertTrue("split glass child carries explicit shadow flag", idx.nodeHasExplicitShadow[1])
  }

  private fun characterWorld(characterXr: String, configure: XRSimWorld.() -> Unit = {}): XRSimWorld {
    val json =
      """{"asset":{"version":"2.0"},"nodes":[
        {"name":"Spawn","translation":[2,0,1],"extras":{"xr":{"character":$characterXr}}}]}"""
    val w = XRSimWorld(XRLiveRuntimeSession(json), json)
    w.configure()
    return w
  }

  private fun XRSimWorld.run(frames: Int) {
    repeat(frames) { step(1.0 / 60, pose(0f, 1.6f, 6f)) }
  }

  @Test
  fun onInputCameraEngageWaitsForMovementOrJump() {
    assertEquals(
      "on-input",
      XRSimTraits.parseCharacter(mapOf("cameraEngage" to "on-input"))!!.cameraEngage,
    )
    assertEquals("immediate", XRSimTraits.parseCharacter(mapOf<String, Any>())!!.cameraEngage)

    val lazy = characterWorld("""{"cameraEngage":"on-input"}""")
    lazy.run(30)
    assertNull("no follow camera before input", CharacterController.cameraRig(lazy))
    lazy.moveZ = 1.0
    lazy.run(6)
    lazy.moveZ = 0.0
    assertNotNull("movement engages the follow camera", CharacterController.cameraRig(lazy))

    val jumper = characterWorld("{}") { characterCamera = "on-input" }
    jumper.run(30)
    assertNull(CharacterController.cameraRig(jumper))
    jumper.jumpQueued = true
    jumper.run(2)
    assertNotNull("a jump engages the follow camera", CharacterController.cameraRig(jumper))

    val eager = characterWorld("""{"cameraEngage":"on-input"}""") { characterCamera = "immediate" }
    eager.run(2)
    assertNotNull(CharacterController.cameraRig(eager))

    val defaults = characterWorld("{}")
    defaults.run(2)
    assertNotNull("default engages immediately", CharacterController.cameraRig(defaults))

    // First-person spawn yaw (`thetaDeg`) and `character-controller="none"` viewHidden cleanup.
    val rotJson =
      """{"asset":{"version":"2.0"},"nodes":[
        {"name":"Spawn","translation":[0,0,0],"rotation":[0,0.70710678,0,0.70710678],
         "extras":{"xr":{"character":{"mode":"first-person","height":1.65}}}}]}"""
    val fpWorld = XRSimWorld(XRLiveRuntimeSession(rotJson), rotJson)
    fpWorld.run(2)
    val fpRig = CharacterController.cameraRig(fpWorld)!!
    assertEquals(90.0, fpRig.phiDeg, 1e-4)
    assertEquals(0.05, fpRig.distance, 1e-4)
    assertEquals(-90.0, fpRig.thetaDeg, 1e-2)
    assertTrue(fpWorld.bodies[0].viewHidden)

    val orbit = OrbitCameraState()
    orbit.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 10.0)
    orbit.follow(fpRig.target)
    orbit.frameFollow(fpRig.phiDeg, fpRig.distance, fpRig.thetaDeg)
    orbit.snap()
    assertEquals(0.0, Math.toDegrees(orbit.phi), 1e-3)
    assertEquals(0.05, orbit.distance, 1e-4)
    assertEquals(-90.0, Math.toDegrees(orbit.theta), 1e-2)
    orbit.follow(null)
    orbit.snap()
    assertTrue("follow(null) restores scene orbit distance", orbit.distance > 10.0)

    fpWorld.characterMode = "none"
    fpWorld.run(2)
    assertFalse("character-controller=none restores viewHidden", fpWorld.bodies[0].viewHidden)
  }

  @Test
  fun glassAndAuthoredNoCastShadowPreservedAcrossCutawayRestoration() {
    val json =
      """{
        "asset": {"version": "2.0"},
        "materials": [
          {"name": "Opaque", "pbrMetallicRoughness": {"baseColorFactor": [0.8, 0.8, 0.8, 1.0]}},
          {"name": "BlendGlass", "alphaMode": "BLEND", "pbrMetallicRoughness": {"baseColorFactor": [0.7, 0.85, 0.95, 0.35]}},
          {"name": "LowAlphaGlass", "alphaMode": "OPAQUE", "pbrMetallicRoughness": {"baseColorFactor": [0.7, 0.85, 0.95, 0.4]}},
          {"name": "TxGlass", "pbrMetallicRoughness": {"baseColorFactor": [1.0, 1.0, 1.0, 1.0]}, "extensions": {"KHR_materials_transmission": {"transmissionFactor": 0.9}}}
        ],
        "meshes": [
          {"name": "OpaqueMesh", "primitives": [{"material": 0}]},
          {"name": "BlendGlassMesh", "primitives": [{"material": 1}]},
          {"name": "LowAlphaMesh", "primitives": [{"material": 2}]},
          {"name": "TxGlassMesh", "primitives": [{"material": 3}]},
          {"name": "MixedMesh", "primitives": [{"material": 0}, {"material": 1}]}
        ],
        "nodes": [
          {"name": "OpaqueWall", "mesh": 0},
          {"name": "BlendWindow", "mesh": 1},
          {"name": "LowAlphaWindow", "mesh": 2},
          {"name": "TxWindow", "mesh": 3},
          {"name": "NoCastShadowObj", "mesh": 0, "extras": {"shadow": {"cast": false}}},
          {"name": "NoCastFlat", "mesh": 0, "extras": {"castShadow": false}},
          {"name": "NoCastXrObj", "mesh": 0, "extras": {"xr": {"shadow": {"cast": false}}}},
          {"name": "NoCastXrFlat", "mesh": 0, "extras": {"xr": {"castShadow": false}}},
          {"name": "OpaqueCutRoof", "mesh": 0, "translation": [0, 3, 0], "extras": {"xr": {"cutaway": {"normal": [0, 1, 0], "castShadow": false}}}},
          {"name": "GlassCutRoof", "mesh": 1, "translation": [0, 3, 0], "extras": {"xr": {"cutaway": {"normal": [0, 1, 0], "castShadow": false}}}},
          {"name": "NoCastCutRoof", "mesh": 0, "translation": [0, 3, 0], "extras": {"shadow": {"cast": false}, "xr": {"cutaway": {"normal": [0, 1, 0], "castShadow": false}}}},
          {"name": "MixedWallWindow", "mesh": 4}
        ]
      }"""

    val idx = GltfSceneIndex(json)
    assertTrue("opaque wall casts shadows", idx.nodeCastShadow[0])
    assertFalse("BLEND glass does not cast shadows", idx.nodeCastShadow[1])
    assertFalse("baseColorFactor[3] < 0.99 does not cast shadows", idx.nodeCastShadow[2])
    assertFalse("KHR_materials_transmission does not cast shadows", idx.nodeCastShadow[3])
    assertFalse("extras.shadow.cast=false opted out", idx.nodeCastShadow[4])
    assertFalse("extras.castShadow=false opted out", idx.nodeCastShadow[5])
    assertFalse("extras.xr.shadow.cast=false opted out", idx.nodeCastShadow[6])
    assertFalse("extras.xr.castShadow=false opted out", idx.nodeCastShadow[7])
    assertTrue("opaque cutaway roof starts casting", idx.nodeCastShadow[8])
    assertFalse("glass cutaway roof starts non-casting", idx.nodeCastShadow[9])
    assertFalse("extras.shadow.cast=false cutaway roof starts non-casting", idx.nodeCastShadow[10])
    assertTrue("mixed opaque+glass mesh still casts shadows", idx.nodeCastShadow[11])

    val s = XRLiveRuntimeSession(json)
    assertTrue(s.baseCastShadow(0))
    assertFalse(s.baseCastShadow(1))
    assertFalse(s.baseCastShadow(2))
    assertFalse(s.baseCastShadow(3))
    assertFalse(s.baseCastShadow(4))
    assertFalse(s.baseCastShadow(5))
    assertFalse(s.baseCastShadow(6))
    assertFalse(s.baseCastShadow(7))
    assertTrue(s.baseCastShadow(8))
    assertFalse(s.baseCastShadow(9))
    assertFalse(s.baseCastShadow(10))
    assertTrue(s.baseCastShadow(11))

    // Camera above roofs -> all 3 cutaway roofs cut away
    s.step(1.0 / 60, pose(0f, 8f, 5f))
    assertTrue(s.isCutAway(8))
    assertFalse("opaque roof shadow suppressed while cut away", s.effectiveCastShadow(8))
    assertFalse("glass roof stays non-casting while cut away", s.effectiveCastShadow(9))
    assertFalse("no-cast roof stays non-casting while cut away", s.effectiveCastShadow(10))
    assertFalse("non-cutaway glass stays non-casting", s.effectiveCastShadow(1, true))
    assertFalse("non-cutaway cast=false stays non-casting", s.effectiveCastShadow(4, true))

    // Camera below roofs -> un-cut-away restores ONLY OpaqueCutRoof
    s.step(1.0 / 60, pose(0f, 1f, 5f))
    assertFalse(s.isCutAway(8))
    assertTrue("opaque roof restores shadow when un-cut-away", s.effectiveCastShadow(8))
    assertTrue(s.effectiveCastShadow(8, idx.nodeCastShadow[8]))
    assertFalse("glass roof stays non-casting after cutaway restore", s.effectiveCastShadow(9))
    assertFalse(s.effectiveCastShadow(9, true))
    assertFalse("no-cast roof stays non-casting after cutaway restore", s.effectiveCastShadow(10))
    assertFalse(s.effectiveCastShadow(10, true))

    // Cut away again, then disable cutawayEnabled -> only OpaqueCutRoof casts
    s.step(1.0 / 60, pose(0f, 8f, 5f))
    assertFalse(s.effectiveCastShadow(8))
    s.cutawayEnabled = false
    s.step(1.0 / 60, pose(0f, 8f, 5f))
    assertTrue(s.effectiveCastShadow(8))
    assertFalse(s.effectiveCastShadow(9))
    assertFalse(s.effectiveCastShadow(10))
  }

  @Test
  fun shadowInheritanceAndExplicitGlassOverride() {
    val json =
      """{
        "asset": {"version": "2.0"},
        "materials": [
          {"name": "Opaque", "pbrMetallicRoughness": {"baseColorFactor": [0.8, 0.8, 0.8, 1.0]}},
          {"name": "Glass", "alphaMode": "BLEND", "pbrMetallicRoughness": {"baseColorFactor": [0.7, 0.9, 1.0, 0.3]}}
        ],
        "meshes": [
          {"primitives": [{"material": 0}]},
          {"primitives": [{"material": 1}]}
        ],
        "nodes": [
          {"name": "NoCastParent", "children": [1, 2], "extras": {"shadow": {"cast": false}}},
          {"name": "InheritedChild", "mesh": 0},
          {"name": "OverrideChild", "mesh": 0, "extras": {"shadow": {"cast": true}}},
          {"name": "ExplicitGlass", "mesh": 1, "extras": {"shadow": {"cast": true}}},
          {"name": "ImplicitGlass", "mesh": 1},
          {"name": "OpaqueWall", "mesh": 0},
          {"name": "CastTrueParent", "children": [7, 8], "extras": {"shadow": {"cast": true}}},
          {"name": "OpaqueUnderTrueParent", "mesh": 0},
          {"name": "GlassUnderTrueParent", "mesh": 1}
        ]
      }"""
    val idx = GltfSceneIndex(json)
    assertFalse("child inherits parent extras.shadow.cast=false", idx.nodeCastShadow[1])
    assertTrue("child explicit extras.shadow.cast=true overrides parent", idx.nodeCastShadow[2])
    assertTrue("explicit extras.shadow.cast=true opts glass in", idx.nodeCastShadow[3])
    assertFalse("unflagged glass stays non-casting", idx.nodeCastShadow[4])
    assertTrue(
      "unflagged OpaqueWall stays casting when only glass/child override sets cast:true",
      idx.nodeCastShadow[5],
    )
    assertTrue("opaque child under cast:true parent casts shadows", idx.nodeCastShadow[7])
    assertFalse(
      "unflagged glass child under cast:true parent stays non-casting",
      idx.nodeCastShadow[8],
    )

    val s = XRLiveRuntimeSession(json)
    assertFalse(s.baseCastShadow(1))
    assertTrue(s.baseCastShadow(2))
    assertTrue(s.baseCastShadow(3))
    assertFalse(s.baseCastShadow(4))
    assertTrue(s.baseCastShadow(5))
    assertTrue(s.baseCastShadow(7))
    assertFalse(s.baseCastShadow(8))
  }

  @Test
  fun selectVariantRefreshesGlassShadowAndParentGroupCutawaySuppressesChildShadow() {
    val json =
      """{
        "asset": {"version": "2.0"},
        "extensionsUsed": ["KHR_materials_variants"],
        "extensions": {
          "KHR_materials_variants": {
            "variants": [{"name": "GlassLook"}, {"name": "SolidLook"}]
          }
        },
        "materials": [
          {"name": "Solid", "pbrMetallicRoughness": {"baseColorFactor": [0.8, 0.8, 0.8, 1.0]}},
          {"name": "Glass", "alphaMode": "BLEND", "pbrMetallicRoughness": {"baseColorFactor": [0.7, 0.9, 1.0, 0.3]}}
        ],
        "meshes": [
          {"primitives": [{"material": 0, "extensions": {"KHR_materials_variants": {"mappings": [{"material": 1, "variants": [0]}, {"material": 0, "variants": [1]}]}}}]},
          {"primitives": [{"material": 1, "extensions": {"KHR_materials_variants": {"mappings": [{"material": 1, "variants": [0]}, {"material": 0, "variants": [1]}]}}}]}
        ],
        "nodes": [
          {"name": "AutoPane", "mesh": 0},
          {"name": "ExplicitTruePane", "mesh": 1, "extras": {"shadow": {"cast": true}}},
          {"name": "ExplicitFalsePane", "mesh": 0, "extras": {"shadow": {"cast": false}}},
          {"name": "RoofGroup", "translation": [0, 3, 0], "children": [4], "extras": {"xr": {"cutaway": {"normal": [0, 1, 0], "castShadow": false}}}},
          {"name": "RoofMeshChild", "mesh": 0}
        ]
      }"""
    val s = XRLiveRuntimeSession(json)
    assertTrue(s.baseCastShadow(0))
    assertTrue(s.baseCastShadow(1))
    assertFalse(s.baseCastShadow(2))

    assertTrue(s.selectVariant("GlassLook"))
    assertFalse("AutoPane flips to non-casting on GlassLook", s.baseCastShadow(0))
    assertTrue("ExplicitTruePane keeps casting on GlassLook", s.baseCastShadow(1))
    assertFalse("ExplicitFalsePane stays non-casting", s.baseCastShadow(2))

    assertTrue(s.selectVariant("SolidLook"))
    assertTrue("AutoPane restores casting on SolidLook", s.baseCastShadow(0))
    assertFalse("ExplicitFalsePane stays non-casting on SolidLook", s.baseCastShadow(2))

    // Parent-group cutaway with castShadow=false suppresses child mesh shadow
    s.step(1.0 / 60, pose(0f, 8f, 5f))
    assertTrue(s.isCutAway(3))
    assertTrue("child inherits parent cutaway shadow suppression", s.isCutAwayShadowSuppressed(4))
    assertFalse(s.effectiveCastShadow(4))

    s.step(1.0 / 60, pose(0f, 1f, 5f))
    assertFalse(s.isCutAwayShadowSuppressed(4))
    assertTrue("child restores shadow when parent un-cut-away", s.effectiveCastShadow(4))
  }
}
