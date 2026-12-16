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

import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Cross-platform parity tests for `kit-landscape` (`THREE.Landscape`) and its pluggable Layer 4
 * semantic domain pack ([SemanticDomainTypePacks.landscape]) on Android.
 */
class LandscapeKitTest {

  private fun parse(json: String): Map<String, Any?> =
    requireNotNull(MiniJson.parseObjectOrNull(json)) { "Invalid JSON: $json" }

  private fun loadLandscapeParityGltf(): String {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream("landscape_kit_parity.gltf.json")) {
        "Missing landscape_kit_parity.gltf.json test resource"
      }
    return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
  }

  @Test
  fun compiledLandscapeFixtureLoadsAllNodesAndMetadata() {
    val gltfJson = loadLandscapeParityGltf()
    val session = XRLiveRuntimeSession(gltfJson)
    session.start()

    for (name in listOf("LandTerrain", "LandWall", "LandPath", "LandFence", "LandOak", "LandFerns")) {
      assertTrue("Missing compiled landscape node $name", session.nodeIndexOf(name) >= 0)
    }

    assertTrue("Expected EXT_mesh_gpu_instancing in compiled landscape fixture", gltfJson.contains("EXT_mesh_gpu_instancing"))
    assertTrue("Expected tree/spreading asset hook in compiled landscape fixture", gltfJson.contains("tree/spreading"))
    assertTrue("Expected plant/fern asset hook in compiled landscape fixture", gltfJson.contains("plant/fern"))
    assertTrue("Expected walkable navigable metadata in compiled landscape fixture", gltfJson.contains("walkable"))

    // Verify vertical shiplap fence with skirtHeight emits 4 primitives (boards, posts, skirt, backing)
    val gltf = parse(gltfJson)
    val nodes = MiniJson.asList(gltf["nodes"]) ?: emptyList()
    val meshes = MiniJson.asList(gltf["meshes"]) ?: emptyList()
    val fenceNode = nodes.mapNotNull { MiniJson.asMap(it) }.firstOrNull { it["name"] == "LandFence" }
    val fenceMeshIdx = (fenceNode?.get("mesh") as? Number)?.toInt() ?: -1
    assertTrue("LandFence should reference a valid mesh", fenceMeshIdx in meshes.indices)
    val fencePrims = MiniJson.asList(MiniJson.asMap(meshes[fenceMeshIdx])?.get("primitives")) ?: emptyList()
    assertEquals("Vertical shiplap fence with skirtHeight should have 4 primitives (boards, posts, skirt, backing)", 4, fencePrims.size)

    // Verify LandOak Trunk emits neutral vertex-color AO (COLOR_0) with barkUvScale enabled
    val nodeMaps = nodes.mapNotNull { MiniJson.asMap(it) }
    val oakNode = nodeMaps.firstOrNull { it["name"] == "LandOak" }
    val oakChildren = (MiniJson.asList(oakNode?.get("children")) ?: emptyList()).mapNotNull { (it as? Number)?.toInt() }
    val trunkNode = oakChildren.mapNotNull { idx -> if (idx in nodeMaps.indices) nodeMaps[idx] else null }.firstOrNull { it["name"] == "Trunk" }
    val trunkMeshIdx = (trunkNode?.get("mesh") as? Number)?.toInt() ?: -1
    assertTrue("LandOak Trunk should reference a valid mesh", trunkMeshIdx in meshes.indices)
    val trunkPrims = MiniJson.asList(MiniJson.asMap(meshes[trunkMeshIdx])?.get("primitives")) ?: emptyList()
    val trunkAttrs = MiniJson.asMap(MiniJson.asMap(trunkPrims.firstOrNull())?.get("attributes")) ?: emptyMap()
    assertTrue("LandOak Trunk primitive should emit COLOR_0 vertex-color AO", trunkAttrs.containsKey("COLOR_0"))
  }

  @Test
  fun landscapeSemanticPackRegistersValidatesAndEmitsScript() {
    val doc = SemanticSceneDocument("android_landscape_doc", domainPacks = SemanticDomainTypePacks.all)
    val listRes = parse(doc.call("""{"op":"listTypes"}"""))
    assertEquals(true, listRes["ok"])
    val types = (MiniJson.asList(listRes["result"]) ?: emptyList()).map { it.toString() }.toSet()
    for (t in listOf("landscape.tree", "landscape.plantPatch", "landscape.terrain")) {
      assertTrue("Missing semantic type $t", types.contains(t))
    }

    val applyRes = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 0,
          "ops": [
            {"op": "addNode", "node": {"id": "yard", "type": "landscape.terrain", "props": {"width": 16, "depth": 14, "detail": "low"}}},
            {"op": "addNode", "node": {"id": "oak", "type": "landscape.tree", "props": {"habit": "spreading", "height": 7.5, "spread": 6.5, "seed": 7, "detail": "low"}, "transform": {"position": [-3, 0, -2]}}},
            {"op": "addNode", "node": {"id": "ferns", "type": "landscape.plantPatch", "props": {"kind": "fern", "radius": 1.4, "count": 6, "seed": 9, "detail": "low"}, "transform": {"position": [2.5, 0, 1.5]}}}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(true, applyRes["ok"])

    val script = doc.toScript()
    assertTrue("Expected createTree in script", script.contains("THREE.Landscape.createTree"))
    assertTrue("Expected createPlantPatch in script", script.contains("THREE.Landscape.createPlantPatch"))
    assertTrue("Expected TerrainGeometry in script", script.contains("THREE.Landscape.TerrainGeometry"))

    // Reject invalid tree habit enum cleanly
    val badRes = parse(
      doc.call(
        """{"op":"apply","baseRevision":1,"ops":[{"op":"addNode","node":{"id":"bad","type":"landscape.tree","props":{"habit":"sequoia"}}}]}"""
      )
    )
    assertEquals(false, badRes["ok"])
  }

  @Test
  fun packedOrmCavityAoSharesMetallicRoughnessTextureSlot() {
    // Mirrors P1c ProceduralTexture output for relief & outdoor presets (asphalt, soil, turf,
    // brick, etc.): 3 images total (albedo, normal, shared ORM — zero extra AO image) with
    // occlusionTexture.index == metallicRoughnessTexture.index, strength, and KHR_texture_transform.
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "extensionsUsed": ["KHR_texture_transform"],
        "images": [
          {"name": "turf_albedo", "bufferView": 0, "mimeType": "image/png"},
          {"name": "turf_normal", "bufferView": 1, "mimeType": "image/png"},
          {"name": "turf_orm", "bufferView": 2, "mimeType": "image/png"}
        ],
        "samplers": [
          {"wrapS": 10497, "wrapT": 10497, "magFilter": 9729, "minFilter": 9987}
        ],
        "textures": [
          {"name": "turf_albedo", "sampler": 0, "source": 0},
          {"name": "turf_normal", "sampler": 0, "source": 1},
          {"name": "turf_orm", "sampler": 0, "source": 2}
        ],
        "materials": [
          {
            "name": "P1c_turf",
            "pbrMetallicRoughness": {
              "baseColorTexture": {"index": 0, "extensions": {"KHR_texture_transform": {"scale": [4, 4]}}},
              "metallicRoughnessTexture": {"index": 2, "extensions": {"KHR_texture_transform": {"scale": [4, 4]}}},
              "roughnessFactor": 1.0,
              "metallicFactor": 1.0
            },
            "normalTexture": {"index": 1, "extensions": {"KHR_texture_transform": {"scale": [4, 4]}}},
            "occlusionTexture": {
              "index": 2,
              "strength": 0.75,
              "extensions": {"KHR_texture_transform": {"scale": [4, 4]}}
            }
          }
        ],
        "meshes": [{"primitives": [{"material": 0}]}],
        "nodes": [{"name": "Lawn", "mesh": 0}]
      }
      """.trimIndent()

    val root = parse(gltfJson)
    val images = requireNotNull(MiniJson.asList(root["images"]))
    assertEquals("Packed ORM AO must emit 3 images with zero extra AO PNG", 3, images.size)

    val matJson = requireNotNull(MiniJson.asMap(MiniJson.asList(root["materials"])?.firstOrNull()))
    val pbrJson = requireNotNull(MiniJson.asMap(matJson["pbrMetallicRoughness"]))
    val mrInfo = requireNotNull(MiniJson.asMap(pbrJson["metallicRoughnessTexture"]))
    val occInfo = requireNotNull(MiniJson.asMap(matJson["occlusionTexture"]))
    assertEquals((mrInfo["index"] as Number).toInt(), (occInfo["index"] as Number).toInt())
    assertEquals(0.75, (occInfo["strength"] as Number).toDouble(), 1e-6)

    val parsed = MaterialTextureSlots.parseFromGltf(root)
    assertEquals(1, parsed.size)
    val mrSlot = requireNotNull(parsed[0].texture(TextureSlot.METALLIC_ROUGHNESS))
    val occSlot = requireNotNull(parsed[0].texture(TextureSlot.OCCLUSION))
    assertEquals("OCCLUSION must share exact ImageState with METALLIC_ROUGHNESS", mrSlot.source, occSlot.source)
    assertEquals(2, occSlot.source.bufferView)
    assertEquals(2, mrSlot.source.bufferView)
    assertTrue(occSlot.sampler.hasTextureTransform)
    assertEquals(4.0, occSlot.sampler.scaleU, 1e-9)
    assertEquals(4.0, occSlot.sampler.scaleV, 1e-9)
    assertEquals(10497, occSlot.sampler.wrapS)
    assertEquals(10497, occSlot.sampler.wrapT)

    // Verify XRLiveRuntimeSession exposes the identical shared OCCLUSION / METALLIC_ROUGHNESS slot.
    val session = XRLiveRuntimeSession(gltfJson)
    session.start()
    val sessionSlots = requireNotNull(session.materialTextureSlots(0))
    assertEquals(
      sessionSlots.texture(TextureSlot.METALLIC_ROUGHNESS)?.source,
      sessionSlots.texture(TextureSlot.OCCLUSION)?.source,
    )
  }

  @Test
  fun compiledDoubleSidedFenceFixturePreservesFrameAndDoublesFaces() {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream("fence_double_sided_parity.gltf.json")) {
        "Missing fence_double_sided_parity.gltf.json test resource"
      }
    val gltfJson = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    val session = XRLiveRuntimeSession(gltfJson)
    session.start()

    for (name in listOf("SingleShiplapFence", "DoubleShiplapFence", "SingleBoardFence", "DoubleBoardFence")) {
      assertTrue("Missing compiled fence node $name", session.nodeIndexOf(name) >= 0)
    }

    val gltf = parse(gltfJson)
    val nodes = (MiniJson.asList(gltf["nodes"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    val meshes = (MiniJson.asList(gltf["meshes"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    val accessors = (MiniJson.asList(gltf["accessors"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }

    fun primsOf(name: String): List<Map<String, Any?>> {
      val node = requireNotNull(nodes.firstOrNull { it["name"] == name }) { "Missing node $name" }
      val meshIdx = (node["mesh"] as? Number)?.toInt() ?: -1
      assertTrue("$name should reference a valid mesh", meshIdx in meshes.indices)
      return (MiniJson.asList(meshes[meshIdx]["primitives"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    }

    fun indexCount(prim: Map<String, Any?>): Int {
      val accIdx = (prim["indices"] as? Number)?.toInt() ?: -1
      assertTrue("Valid indices accessor", accIdx in accessors.indices)
      return (accessors[accIdx]["count"] as Number).toInt()
    }

    fun meshZBounds(prim: Map<String, Any?>): Pair<Double, Double> {
      val attrs = requireNotNull(MiniJson.asMap(prim["attributes"]))
      val posIdx = (attrs["POSITION"] as? Number)?.toInt() ?: -1
      assertTrue("Valid POSITION accessor", posIdx in accessors.indices)
      val mins = requireNotNull(MiniJson.asList(accessors[posIdx]["min"]))
      val maxs = requireNotNull(MiniJson.asList(accessors[posIdx]["max"]))
      assertEquals(3, mins.size)
      assertEquals(3, maxs.size)
      val minZ = (mins[2] as Number).toDouble()
      val maxZ = (maxs[2] as Number).toDouble()
      assertTrue("Fence Z bounds must be finite", minZ.isFinite() && maxZ.isFinite())
      return minZ to maxZ
    }

    // Vertical shiplap with skirt: [0=boards, 1=posts/rails/cap, 2=skirt, 3=backing]
    val sPrims = primsOf("SingleShiplapFence")
    val dPrims = primsOf("DoubleShiplapFence")
    assertEquals(4, sPrims.size)
    assertEquals(4, dPrims.size)
    assertEquals("Double-sided boards must double", indexCount(sPrims[0]) * 2, indexCount(dPrims[0]))
    assertEquals("Double-sided posts/rails/cap must not duplicate", indexCount(sPrims[1]), indexCount(dPrims[1]))
    assertEquals("Double-sided skirt must double", indexCount(sPrims[2]) * 2, indexCount(dPrims[2]))
    assertEquals("Double-sided backing emits 8 tris (24 indices) for 2 bays", 24, indexCount(dPrims[3]))
    val (sMinZ, sMaxZ) = meshZBounds(sPrims[0])
    val (dMinZ, dMaxZ) = meshZBounds(dPrims[0])
    assertTrue("Double-sided shiplap Z bounds must be symmetric", abs(dMinZ + dMaxZ) < 1e-4)
    assertTrue("Double-sided shiplap depth must widen vs single-sided", (dMaxZ - dMinZ) > (sMaxZ - sMinZ))

    // Board fence with centered posts & topCap: [0=boards, 1=posts/rails/cap]
    val bsPrims = primsOf("SingleBoardFence")
    val bdPrims = primsOf("DoubleBoardFence")
    assertEquals(2, bsPrims.size)
    assertEquals(2, bdPrims.size)
    assertEquals("Double-sided board fence boards must double", indexCount(bsPrims[0]) * 2, indexCount(bdPrims[0]))
    assertEquals("Double-sided board fence posts/rails/cap must not duplicate", indexCount(bsPrims[1]), indexCount(bdPrims[1]))
    val (bdMinZ, bdMaxZ) = meshZBounds(bdPrims[0])
    assertTrue("Double-sided board fence Z bounds must be symmetric", abs(bdMinZ + bdMaxZ) < 1e-4)
  }
}
