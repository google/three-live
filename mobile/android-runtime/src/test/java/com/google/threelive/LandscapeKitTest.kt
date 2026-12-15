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
}
