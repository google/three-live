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

/** Cross-platform parity tests for P1a deferred procedural PBR preset hydration on Android. */
class DeferredProceduralParityTest {

  @Test
  fun parseAll24PresetsShiplapAndClamping() {
    assertEquals(24, DeferredProceduralRecipe.PRESET_NAMES.size)
    for ((idx, name) in DeferredProceduralRecipe.PRESET_NAMES.withIndex()) {
      val extras =
        mapOf<String, Any?>(
          "xr" to mapOf("material" to mapOf("preset" to name, "size" to 32, "deferred" to true))
        )
      val rec = requireNotNull(DeferredProceduralRecipe.parse(extras)) { "Failed preset $name" }
      assertEquals(idx, rec.kind)
      assertEquals(32, rec.size)
      assertEquals(DeferredProceduralRecipe.presetHasAo(idx), rec.expectsOcclusionSlot)
    }

    val shiplap =
      requireNotNull(
        DeferredProceduralRecipe.parse(
          mapOf(
            "xr" to
              mapOf(
                "material" to
                  mapOf(
                    "preset" to "shiplap",
                    "size" to 256,
                    "scale" to 8,
                    "buttJoints" to 0,
                    "boardAspect" to 4.0,
                    "aoStrength" to 0.65,
                    "baseTint" to listOf(0.8, 0.5, 0.25),
                    "baseRoughness" to 0.9,
                    "baseMetalness" to 0.0,
                    "repeat" to listOf(3.0, 2.0),
                    "offset" to listOf(0.25, 0.5),
                    "rotation" to 0.5,
                    "deferred" to true,
                  )
              )
          )
        )
      )
    assertEquals(12, shiplap.kind)
    assertEquals(0, shiplap.buttJoints)
    assertEquals(4.0, shiplap.boardAspect, 1e-9)
    assertEquals(0.65, shiplap.aoStrength, 1e-9)
    assertEquals(listOf(0.8, 0.5, 0.25), shiplap.baseTint)
    assertEquals(0.9, shiplap.baseRoughness, 1e-9)
    assertEquals(0.0, shiplap.baseMetalness, 1e-9)
    assertEquals(listOf(3.0, 2.0), shiplap.repeat)
    assertTrue(shiplap.expectsOcclusionSlot)

    // Oversized size & negative scale clamped; malformed inputs rejected
    val clamped =
      requireNotNull(
        DeferredProceduralRecipe.parse(
          mapOf(
            "xr" to
              mapOf(
                "material" to
                  mapOf(
                    "preset" to "brick",
                    "size" to 99999,
                    "scale" to -5,
                    "color" to "#AA5500",
                    "deferred" to true,
                  )
              )
          )
        )
      )
    assertEquals(1024, clamped.size)
    assertEquals(2, clamped.scale)
    assertEquals("#aa5500", clamped.color)

    assertNull(
      DeferredProceduralRecipe.parse(
        mapOf("xr" to mapOf("material" to mapOf("preset" to "unknown", "deferred" to true)))
      )
    )
    assertNull(
      DeferredProceduralRecipe.parse(
        mapOf("xr" to mapOf("material" to mapOf("preset" to "asphalt", "deferred" to false)))
      )
    )
    assertNull(
      DeferredProceduralRecipe.parse(
        mapOf(
          "xr" to
            mapOf(
              "material" to mapOf("preset" to "asphalt", "color" to "#zzzzzz", "deferred" to true)
            )
        )
      )
    )
    assertNull(
      DeferredProceduralRecipe.parse(
        mapOf(
          "xr" to
            mapOf(
              "material" to mapOf("preset" to "asphalt", "size" to Double.NaN, "deferred" to true)
            )
        )
      )
    )
    assertNull(
      DeferredProceduralRecipe.parse(
        mapOf(
          "xr" to
            mapOf(
              "material" to mapOf("preset" to "shiplap", "boardAspect" to 0.0, "deferred" to true)
            )
        )
      )
    )
  }

  @Test
  fun sessionMemoDeduplicationSharedOrmAndFactorRestoration() {
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "materials": [
          {
            "name": "road_a",
            "pbrMetallicRoughness": {
              "baseColorFactor": [0.1, 0.1, 0.1, 0.75],
              "roughnessFactor": 0.85,
              "metallicFactor": 0.0
            },
            "extras": {
              "xr": {
                "material": {
                  "preset": "asphalt",
                  "size": 16,
                  "scale": 32,
                  "seed": 7,
                  "color": "#3b3e43",
                  "color2": "#909398",
                  "roughness": 0.9,
                  "normalStrength": 1.0,
                  "aoStrength": 0.7,
                  "baseTint": [0.9, 0.8, 0.7],
                  "baseRoughness": 1.0,
                  "baseMetalness": 0.0,
                  "repeat": [4.0, 2.0],
                  "deferred": true
                }
              }
            }
          },
          {
            "name": "road_b_same_recipe",
            "pbrMetallicRoughness": {
              "baseColorFactor": [0.1, 0.1, 0.1, 1.0],
              "roughnessFactor": 0.85,
              "metallicFactor": 0.0
            },
            "extras": {
              "xr": {
                "material": {
                  "preset": "asphalt",
                  "size": 16,
                  "scale": 32,
                  "seed": 7,
                  "color": "#3b3e43",
                  "color2": "#909398",
                  "roughness": 0.9,
                  "normalStrength": 1.0,
                  "includeAo": false,
                  "repeat": [1.0, 1.0],
                  "deferred": true
                }
              }
            }
          }
        ]
      }
      """
        .trimIndent()

    val session = XRLiveRuntimeSession(gltfJson)
    session.setTextureAnisotropy(16)
    val recipes = session.deferredProceduralRecipes()
    assertEquals(2, recipes.size)
    assertEquals(recipes[0]?.memoKey, recipes[1]?.memoKey)
    assertTrue(requireNotNull(recipes[0]).expectsOcclusionSlot)
    assertFalse(requireNotNull(recipes[1]).expectsOcclusionSlot)

    var synthCalls = 0
    val hydrated =
      session.materializeDeferredProceduralTextures { recipe ->
        synthCalls++
        val byteCount = recipe.size * recipe.size * 4
        val orm = ByteArray(byteCount) { 255.toByte() }
        orm[0] = 140.toByte()
        DeferredProceduralMaps(
          size = recipe.size,
          albedo = ByteArray(byteCount) { 120.toByte() },
          normal = ByteArray(byteCount) { 128.toByte() },
          orm = orm,
          hasAo = recipe.hasAo,
        )
      }
    assertEquals(2, hydrated)
    assertEquals("Shared recipe across 2 materials must synthesize once", 1, synthCalls)

    // Verify restored pre-fallback PBR factors + preserved alpha
    val bc0 = requireNotNull(session.materialColor(0))
    assertEquals(0.9f, bc0[0], 1e-5f)
    assertEquals(0.8f, bc0[1], 1e-5f)
    assertEquals(0.7f, bc0[2], 1e-5f)
    assertEquals(0.75f, bc0[3], 1e-5f)
    assertEquals(1.0f, session.materialRoughness(0), 1e-5f)
    assertEquals(0.0f, session.materialMetallic(0), 1e-5f)

    // Verify shared ORM slot & UV transform on material 0, and includeAo: false on material 1
    val slots0 = requireNotNull(session.materialTextureSlots(0))
    val mr0 = requireNotNull(slots0.texture(TextureSlot.METALLIC_ROUGHNESS))
    val occ0 = requireNotNull(slots0.texture(TextureSlot.OCCLUSION))
    assertEquals(mr0.source, occ0.source)
    assertEquals(4.0, mr0.sampler.scaleU, 1e-9)
    assertEquals(2.0, mr0.sampler.scaleV, 1e-9)
    assertEquals(10497, mr0.sampler.wrapS)
    assertEquals(16, mr0.sampler.maxAnisotropy)

    val slots1 = requireNotNull(session.materialTextureSlots(1))
    assertNotNull(slots1.texture(TextureSlot.METALLIC_ROUGHNESS))
    assertNull(slots1.texture(TextureSlot.OCCLUSION))

    assertNotNull(session.materializedProceduralMaps(0))
    assertEquals(0, session.materializeDeferredProceduralTextures { null })
  }

  @Test
  fun auditRegressionsSlotsAoNullByteCapAndPopulatedSlotSkip() {
    assertEquals(128L * 1024L * 1024L, DeferredProceduralRecipe.MAX_DEFERRED_SYNTH_BYTES)
    // Non-null non-array slots rejected
    assertNull(
      DeferredProceduralRecipe.parse(
        mapOf(
          "xr" to mapOf("material" to mapOf("preset" to "brick", "slots" to "bad", "deferred" to true))
        )
      )
    )
    // aoMapIntensity: null falls through to aoStrength
    val aoRec =
      requireNotNull(
        DeferredProceduralRecipe.parse(
          mapOf(
            "xr" to
              mapOf(
                "material" to
                  mapOf(
                    "preset" to "brick",
                    "aoMapIntensity" to null,
                    "aoStrength" to 0.42,
                    "deferred" to true,
                  )
              )
          )
        )
      )
    assertEquals(0.42, aoRec.aoStrength, 1e-9)

    // Material whose recipe slot already has an embedded texture skips synthesizer completely
    val populatedJson =
      """
      {
        "asset": {"version": "2.0"},
        "images": [{"uri": "data:image/png;base64,iVBORw0KGgo="}],
        "textures": [{"source": 0}],
        "materials": [
          {
            "name": "already_bound",
            "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}},
            "extras": {
              "xr": {
                "material": {
                  "preset": "brick",
                  "size": 1024,
                  "slots": ["map"],
                  "deferred": true
                }
              }
            }
          }
        ]
      }
      """
        .trimIndent()
    val populatedSession = XRLiveRuntimeSession(populatedJson)
    var calls = 0
    val hydrated =
      populatedSession.materializeDeferredProceduralTextures {
        calls++
        null
      }
    assertEquals(0, hydrated)
    assertEquals("Already-populated deferred slot must not invoke synthesizer", 0, calls)
  }

  @Test
  fun m1AnisotropyDefaultsAndM2RecipeKnobsAndAliases() {
    assertEquals(8, DeferredProceduralRecipe.DEFAULT_TEXTURE_ANISOTROPY)
    assertEquals(8, DeferredProceduralRecipe.effectiveTextureAnisotropy())
    assertEquals(4, DeferredProceduralRecipe.effectiveTextureAnisotropy(requested = 8, deviceMax = 4))

    // Calmed stucco & concrete defaults
    val stucco =
      requireNotNull(
        DeferredProceduralRecipe.parse(
          mapOf("xr" to mapOf("material" to mapOf("preset" to "stucco", "deferred" to true)))
        )
      )
    assertEquals(0.45, stucco.normalStrength, 1e-9)
    assertEquals(0.55, stucco.aoStrength, 1e-9)

    val concrete =
      requireNotNull(
        DeferredProceduralRecipe.parse(
          mapOf("xr" to mapOf("material" to mapOf("preset" to "concrete", "deferred" to true)))
        )
      )
    assertEquals(0.5, concrete.normalStrength, 1e-9)
    assertEquals(0.6, concrete.aoStrength, 1e-9)

    // Wood grain & waviness
    val woodStr =
      requireNotNull(
        DeferredProceduralRecipe.parse(
          mapOf(
            "xr" to
              mapOf("material" to mapOf("preset" to "wood", "grain" to "straight", "deferred" to true))
          )
        )
      )
    assertEquals("straight", woodStr.grain)
    assertEquals(0.12, woodStr.waviness, 1e-9)
    assertTrue(woodStr.memoKey.endsWith("|g=straight|w=0.12"))

    // Tile groutColor alias, groutWidth, bevel, variation
    val tile =
      requireNotNull(
        DeferredProceduralRecipe.parse(
          mapOf(
            "xr" to
              mapOf(
                "material" to
                  mapOf(
                    "preset" to "stackedTile",
                    "groutColor" to "#AAB0B8",
                    "groutWidth" to 0.05,
                    "bevel" to 0.8,
                    "variation" to 0.9,
                    "deferred" to true,
                  )
              )
          )
        )
      )
    assertEquals("#aab0b8", tile.color2)
    assertEquals(0.05, tile.groutWidth, 1e-9)
    assertEquals(0.8, tile.bevel, 1e-9)
    assertEquals(0.9, tile.variation, 1e-9)
    assertTrue(tile.memoKey.endsWith("|gw=0.05|bv=0.8|vr=0.9"))

    // Fabric monochrome color2 fallback + weave + default 8x anisotropy on deferred session sampler
    val fabJson =
      """
      {
        "asset": {"version": "2.0"},
        "materials": [
          {
            "name": "sofa_twill",
            "pbrMetallicRoughness": {"baseColorFactor": [1.0, 1.0, 1.0, 1.0]},
            "extras": {
              "xr": {
                "material": {
                  "preset": "fabric",
                  "size": 16,
                  "color": "#556677",
                  "weave": "twill",
                  "variation": 0.7,
                  "deferred": true
                }
              }
            }
          }
        ]
      }
      """
        .trimIndent()
    val session = XRLiveRuntimeSession(fabJson)
    val fabRec = requireNotNull(session.deferredProceduralRecipes()[0])
    assertEquals("#556677", fabRec.color2)
    assertEquals("twill", fabRec.weave)
    assertTrue(fabRec.memoKey.endsWith("|wv=twill|vr=0.7"))
    val count =
      session.materializeDeferredProceduralTextures { rec ->
        val n = rec.size * rec.size * 4
        DeferredProceduralMaps(
          size = rec.size,
          albedo = ByteArray(n) { 128.toByte() },
          normal = ByteArray(n) { 128.toByte() },
          orm = ByteArray(n) { 220.toByte() },
          hasAo = rec.hasAo,
        )
      }
    assertEquals(1, count)
    val slots = requireNotNull(session.materialTextureSlots(0))
    val baseTex = requireNotNull(slots.texture(TextureSlot.BASE_COLOR))
    assertEquals(8, baseTex.sampler.maxAnisotropy)

    // Invalid M2 knobs rejected cleanly
    assertNull(
      DeferredProceduralRecipe.parse(
        mapOf(
          "xr" to
            mapOf("material" to mapOf("preset" to "wood", "grain" to "curly", "deferred" to true))
        )
      )
    )
    assertNull(
      DeferredProceduralRecipe.parse(
        mapOf(
          "xr" to
            mapOf("material" to mapOf("preset" to "fabric", "weave" to "basket", "deferred" to true))
        )
      )
    )
    assertNull(
      DeferredProceduralRecipe.parse(
        mapOf(
          "xr" to
            mapOf(
              "material" to mapOf("preset" to "subwayTile", "groutWidth" to 0.0, "deferred" to true)
            )
        )
      )
    )
  }

  @Test
  fun deferredTreeBarkWithVertexAoAndPerHabitBaseTint() {
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "meshes": [
          {
            "name": "OakTrunk",
            "primitives": [
              {"attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2, "COLOR_0": 3}, "material": 0}
            ]
          },
          {
            "name": "PineTrunk",
            "primitives": [
              {"attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2, "COLOR_0": 3}, "material": 1}
            ]
          }
        ],
        "nodes": [
          {"name": "OakTrunkNode", "mesh": 0},
          {"name": "PineTrunkNode", "mesh": 1}
        ],
        "materials": [
          {
            "name": "oak_bark",
            "pbrMetallicRoughness": {
              "baseColorFactor": [0.132, 0.092, 0.062, 1.0],
              "roughnessFactor": 0.92,
              "metallicFactor": 0.0
            },
            "extras": {
              "xr": {
                "material": {
                  "preset": "bark",
                  "size": 256,
                  "scale": 12,
                  "color": "#e2e0dc",
                  "color2": "#585552",
                  "roughness": 0.92,
                  "normalStrength": 1.0,
                  "seed": 1,
                  "slots": ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap"],
                  "baseTint": [0.2307, 0.1620, 0.1095],
                  "baseMetalness": 0.0,
                  "deferred": true
                }
              }
            }
          },
          {
            "name": "pine_bark",
            "pbrMetallicRoughness": {
              "baseColorFactor": [0.160, 0.075, 0.041, 1.0],
              "roughnessFactor": 0.92,
              "metallicFactor": 0.0
            },
            "extras": {
              "xr": {
                "material": {
                  "preset": "bark",
                  "size": 256,
                  "scale": 12,
                  "color": "#e2e0dc",
                  "color2": "#585552",
                  "roughness": 0.92,
                  "normalStrength": 1.0,
                  "seed": 1,
                  "slots": ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap"],
                  "baseTint": [0.2789, 0.1329, 0.0723],
                  "baseMetalness": 0.0,
                  "deferred": true
                }
              }
            }
          }
        ]
      }
      """
        .trimIndent()

    val session = XRLiveRuntimeSession(gltfJson)
    val recipes = session.deferredProceduralRecipes()
    val r0 = requireNotNull(recipes[0])
    val r1 = requireNotNull(recipes[1])
    assertEquals("bark preset kernel index must be 20", 20, r0.kind)
    assertEquals("Shared neutral bark across habits must share memoKey", r0.memoKey, r1.memoKey)
    assertTrue("bark preset must wire packed ORM cavity AO", r0.expectsOcclusionSlot)
    assertEquals(1.0, r0.aoStrength, 1e-9)

    var synthCalls = 0
    val hydrated =
      session.materializeDeferredProceduralTextures { rec ->
        synthCalls++
        val byteCount = rec.size * rec.size * 4
        val orm = ByteArray(byteCount) { 235.toByte() }
        orm[0] = 160.toByte()
        DeferredProceduralMaps(
          size = rec.size,
          albedo = ByteArray(byteCount) { 192.toByte() },
          normal = ByteArray(byteCount) { 128.toByte() },
          orm = orm,
          hasAo = rec.hasAo,
        )
      }
    assertEquals(2, hydrated)
    assertEquals("Neutral bark shared across habits must synthesize once", 1, synthCalls)

    val bc0 = requireNotNull(session.materialColor(0))
    val bc1 = requireNotNull(session.materialColor(1))
    assertEquals(0.2307f, bc0[0], 1e-4f)
    assertEquals(0.1620f, bc0[1], 1e-4f)
    assertEquals(0.1095f, bc0[2], 1e-4f)
    assertEquals(1.0f, session.materialRoughness(0), 1e-5f)
    assertEquals(0.0f, session.materialMetallic(0), 1e-5f)
    assertEquals(0.2789f, bc1[0], 1e-4f)
    assertEquals(0.1329f, bc1[1], 1e-4f)
    assertEquals(0.0723f, bc1[2], 1e-4f)

    val s0 = requireNotNull(session.materialTextureSlots(0))
    val s1 = requireNotNull(session.materialTextureSlots(1))
    assertEquals(s0.texture(TextureSlot.BASE_COLOR)?.source, s1.texture(TextureSlot.BASE_COLOR)?.source)
    assertEquals(
      s0.texture(TextureSlot.METALLIC_ROUGHNESS)?.source,
      s0.texture(TextureSlot.OCCLUSION)?.source,
    )
    assertNotNull(s0.texture(TextureSlot.NORMAL))
  }

  @Test
  fun barkDeferredRecipeDefaultsAndSharedOrmHydration() {
    val barkJson =
      """
      {
        "asset": {"version": "2.0"},
        "materials": [
          {
            "name": "tree_bark",
            "pbrMetallicRoughness": {"baseColorFactor": [1.0, 1.0, 1.0, 1.0]},
            "extras": {
              "xr": {
                "material": {
                  "preset": "bark",
                  "size": 64,
                  "seed": 1,
                  "deferred": true
                }
              }
            }
          }
        ]
      }
      """
        .trimIndent()
    val session = XRLiveRuntimeSession(barkJson)
    val rec = requireNotNull(session.deferredProceduralRecipes()[0])
    assertEquals(20, rec.kind)
    assertEquals(12, rec.scale)
    assertEquals("#73695f", rec.color)
    assertEquals("#2d2722", rec.color2)
    assertEquals(0.92, rec.roughness, 1e-9)
    assertEquals(1.0, rec.normalStrength, 1e-9)
    assertEquals(1.0, rec.aoStrength, 1e-9)
    assertTrue(rec.hasAo)
    assertTrue(rec.expectsOcclusionSlot)

    val count =
      session.materializeDeferredProceduralTextures { r ->
        val n = r.size * r.size * 4
        val orm = ByteArray(n) { 255.toByte() }
        orm[0] = 128.toByte() // calm 0.50 bark cavity AO floor in orm.R
        DeferredProceduralMaps(
          size = r.size,
          albedo = ByteArray(n) { 120.toByte() },
          normal = ByteArray(n) { 128.toByte() },
          orm = orm,
          hasAo = r.hasAo,
        )
      }
    assertEquals(1, count)
    val slots = requireNotNull(session.materialTextureSlots(0))
    assertNotNull(slots.texture(TextureSlot.OCCLUSION)?.source)
    assertEquals(
      slots.texture(TextureSlot.METALLIC_ROUGHNESS)?.source,
      slots.texture(TextureSlot.OCCLUSION)?.source,
    )
  }
}
