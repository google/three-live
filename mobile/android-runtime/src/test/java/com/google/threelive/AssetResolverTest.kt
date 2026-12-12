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

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Cross-platform parity tests for [AssetResolver] on Android (matching Web, Rust & iOS). */
class AssetResolverTest {

  private fun packGlb(json: Map<String, Any?>, bin: ByteArray = ByteArray(0)): ByteArray {
    var jsonBytes = MiniJson.stringify(json).toByteArray(Charsets.UTF_8)
    val jPad = (4 - (jsonBytes.size % 4)) % 4
    if (jPad > 0) jsonBytes += ByteArray(jPad) { 0x20 }
    val bPad = (4 - (bin.size % 4)) % 4
    val binPadded = if (bPad > 0) bin + ByteArray(bPad) else bin
    val hasBin = binPadded.isNotEmpty()
    val total = 12 + 8 + jsonBytes.size + if (hasBin) 8 + binPadded.size else 0
    val out = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN)
    out.putInt(0x46546C67)
    out.putInt(2)
    out.putInt(total)
    out.putInt(jsonBytes.size)
    out.putInt(0x4E4F534A)
    out.put(jsonBytes)
    if (hasBin) {
      out.putInt(binPadded.size)
      out.putInt(0x004E4942)
      out.put(binPadded)
    }
    return out.array()
  }

  private fun unpackGlbJson(glb: ByteArray): Map<String, Any?> {
    val bb = ByteBuffer.wrap(glb).order(ByteOrder.LITTLE_ENDIAN)
    val jsonLen = bb.getInt(12)
    val str = String(glb, 20, jsonLen, Charsets.UTF_8).trimEnd('\u0000', ' ')
    return MiniJson.parseObjectOrNull(str)!!
  }

  private fun floatBin(vararg vals: Float): ByteArray {
    val bb = ByteBuffer.allocate(vals.size * 4).order(ByteOrder.LITTLE_ENDIAN)
    for (v in vals) bb.putFloat(v)
    return bb.array()
  }

  private fun encodeBase64(data: ByteArray): String {
    val alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    val sb = StringBuilder(((data.size + 2) / 3) * 4)
    var i = 0
    while (i < data.size) {
      val b0 = data[i].toInt() and 0xFF
      val b1 = if (i + 1 < data.size) data[i + 1].toInt() and 0xFF else 0
      val b2 = if (i + 2 < data.size) data[i + 2].toInt() and 0xFF else 0
      sb.append(alpha[b0 ushr 2])
      sb.append(alpha[((b0 and 0x03) shl 4) or (b1 ushr 4)])
      sb.append(if (i + 1 < data.size) alpha[((b1 and 0x0F) shl 2) or (b2 ushr 2)] else '=')
      sb.append(if (i + 2 < data.size) alpha[b2 and 0x3F] else '=')
      i += 3
    }
    return sb.toString()
  }

  private fun makeBoxGlb(
    min: FloatArray,
    max: FloatArray,
    includeMinMax: Boolean = true,
    nodeName: String = "BoxAsset",
    nodeExtras: Map<String, Any?>? = null,
    materials: List<Map<String, Any?>>? = null,
    variants: List<String>? = null,
    variantMappings: List<Map<String, Any?>>? = null,
    images: List<Map<String, Any?>>? = null,
    textures: List<Map<String, Any?>>? = null,
  ): ByteArray {
    val bin = floatBin(min[0], min[1], min[2], max[0], min[1], min[2], max[0], max[1], max[2])
    val acc =
      linkedMapOf<String, Any?>(
        "bufferView" to 0,
        "componentType" to 5126,
        "count" to 3,
        "type" to "VEC3",
      )
    if (includeMinMax) {
      acc["min"] = min.map { it.toDouble() }
      acc["max"] = max.map { it.toDouble() }
    }
    val prim = linkedMapOf<String, Any?>("attributes" to mapOf("POSITION" to 0))
    if (materials != null) prim["material"] = 0
    if (variantMappings != null) {
      prim["extensions"] = mapOf("KHR_materials_variants" to mapOf("mappings" to variantMappings))
    }
    val node = linkedMapOf<String, Any?>("name" to nodeName, "mesh" to 0)
    if (nodeExtras != null) node["extras"] = nodeExtras
    val gltf =
      linkedMapOf<String, Any?>(
        "asset" to mapOf("version" to "2.0"),
        "scene" to 0,
        "scenes" to listOf(mapOf("nodes" to listOf(0))),
        "nodes" to listOf(node),
        "meshes" to listOf(mapOf("name" to "${nodeName}_Mesh", "primitives" to listOf(prim))),
        "buffers" to listOf(mapOf("byteLength" to bin.size)),
        "bufferViews" to listOf(mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to bin.size)),
        "accessors" to listOf(acc),
      )
    if (materials != null) gltf["materials"] = materials
    if (images != null) gltf["images"] = images
    if (textures != null) gltf["textures"] = textures
    if (variants != null) {
      gltf["extensionsUsed"] = listOf("KHR_materials_variants")
      gltf["extensions"] =
        mapOf("KHR_materials_variants" to mapOf("variants" to variants.map { mapOf("name" to it) }))
    }
    return packGlb(gltf, bin)
  }

  private fun makeMinimalGlb(nodes: List<Map<String, Any?>>): ByteArray {
    val binBuf = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    for (f in floatArrayOf(0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f, 0f)) binBuf.putFloat(f)
    for (s in shortArrayOf(0, 1, 2)) binBuf.putShort(s)
    val bin = binBuf.array()
    val gltfNodes =
      nodes.map { n ->
        LinkedHashMap(n).also { it["mesh"] = 0 }
      }
    return packGlb(
      mapOf(
        "asset" to mapOf("version" to "2.0"),
        "scene" to 0,
        "scenes" to listOf(mapOf("nodes" to gltfNodes.indices.toList())),
        "nodes" to gltfNodes,
        "meshes" to
          listOf(
            mapOf(
              "name" to "Mesh0",
              "primitives" to listOf(mapOf("attributes" to mapOf("POSITION" to 0), "indices" to 1)),
            )
          ),
        "buffers" to listOf(mapOf("byteLength" to bin.size)),
        "bufferViews" to
          listOf(
            mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to 36),
            mapOf("buffer" to 0, "byteOffset" to 36, "byteLength" to 6),
          ),
        "accessors" to
          listOf(
            mapOf(
              "bufferView" to 0,
              "componentType" to 5126,
              "count" to 3,
              "type" to "VEC3",
              "min" to listOf(0, 0, 0),
              "max" to listOf(1, 1, 0),
            ),
            mapOf("bufferView" to 1, "componentType" to 5123, "count" to 3, "type" to "SCALAR"),
          ),
      ),
      bin,
    )
  }

  private fun doubles(raw: Any?): List<Double> =
    (MiniJson.asList(raw) ?: emptyList()).map { (it as Number).toDouble() }

  private fun assertVec3(expected: List<Double>, actual: List<Double>, eps: Double = 1e-5) {
    assertEquals(3, actual.size)
    for (i in 0..2) assertEquals("axis $i", expected[i], actual[i], eps)
  }

  @Test
  fun safeAssetIdValidation() {
    assertTrue(AssetResolver.isSafeAssetId("furniture/chair_01"))
    assertTrue(AssetResolver.isSafeAssetId("chair.glb"))
    assertFalse(AssetResolver.isSafeAssetId("../secret"))
    assertFalse(AssetResolver.isSafeAssetId("/etc/passwd"))
    assertFalse(AssetResolver.isSafeAssetId("https://evil.example/a.glb"))
    assertFalse(AssetResolver.isSafeAssetId(".hidden"))
    assertFalse(AssetResolver.isSafeAssetId("furniture/.env"))
    assertFalse(AssetResolver.isSafeAssetId("furniture/./chair"))
  }

  @Test
  fun resolveDeduplicatesAndEmitsDiagnostics() {
    val sceneGlb =
      makeMinimalGlb(
        listOf(
          mapOf("name" to "Chair_1", "extras" to mapOf("asset" to mapOf("id" to "chair", "license" to "CC0"))),
          mapOf("name" to "Chair_2", "extras" to mapOf("asset" to mapOf("id" to "chair"))),
          mapOf("name" to "Missing_Lamp", "extras" to mapOf("asset" to mapOf("id" to "missing_lamp"))),
          mapOf("name" to "Bad_Asset", "extras" to mapOf("asset" to mapOf("id" to "../escape"))),
        )
      )
    val chairGlb = makeMinimalGlb(listOf(mapOf("name" to "ChairAsset")))

    assertEquals(4, AssetResolver.findPlaceholders(sceneGlb).size)

    val calls = ArrayList<String>()
    val res =
      AssetResolver.resolve(sceneGlb) { id, _ ->
        calls.add(id)
        if (id == "chair") chairGlb else null
      }

    assertEquals(listOf("chair", "missing_lamp"), calls)
    assertEquals(2, res.resolved.size)
    assertFalse(res.resolved[0].deduped)
    assertTrue(res.resolved[1].deduped)
    assertEquals("CC0", res.resolved[0].license)
    assertEquals(2, res.diagnostics.size)
    assertEquals("ASSET_MISSING", res.diagnostics[0].code)
    assertEquals("ASSET_INVALID_ID", res.diagnostics[1].code)
  }

  @Test
  fun fitAnchorModesAncestorWorldScaleAndBinFallback() {
    // Asset: 2 x 4 x 2 with bottom at y=1, omitting accessor min/max to exercise FLOAT VEC3 BIN scan.
    val assetGlb = makeBoxGlb(floatArrayOf(0f, 1f, 0f), floatArrayOf(2f, 5f, 2f), includeMinMax = false)
    val bin = floatBin(-0.5f, -0.5f, -0.5f, 0.5f, -0.5f, -0.5f, 0.5f, 0.5f, 0.5f)
    val sceneGlb =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "scene" to 0,
          "scenes" to listOf(mapOf("nodes" to listOf(0, 1, 2, 3, 4, 5))),
          "nodes" to
            listOf(
              mapOf("name" to "ContainBottom", "mesh" to 0, "extras" to mapOf("asset" to mapOf("id" to "a", "fit" to "contain", "anchor" to "bottom"))),
              mapOf("name" to "CoverCenter", "mesh" to 0, "extras" to mapOf("asset" to mapOf("id" to "a", "fit" to "cover", "anchor" to "center"))),
              mapOf("name" to "StretchOrigin", "mesh" to 0, "extras" to mapOf("asset" to mapOf("id" to "a", "fit" to "stretch", "anchor" to "origin"))),
              mapOf("name" to "NoneOrigin", "mesh" to 0, "extras" to mapOf("asset" to mapOf("id" to "a", "fit" to "none", "anchor" to "origin"))),
              mapOf("name" to "EmptyGroup", "extras" to mapOf("asset" to mapOf("id" to "a", "fit" to "contain", "anchor" to "bottom"))),
              mapOf("name" to "ScaledParent", "scale" to listOf(4, 2, 2), "children" to listOf(6)),
              mapOf("name" to "ScaledChild", "mesh" to 0, "extras" to mapOf("asset" to mapOf("id" to "a", "fit" to "contain", "anchor" to "bottom"))),
            ),
          "meshes" to listOf(mapOf("primitives" to listOf(mapOf("attributes" to mapOf("POSITION" to 0))))),
          "buffers" to listOf(mapOf("byteLength" to bin.size)),
          "bufferViews" to listOf(mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to bin.size)),
          "accessors" to
            listOf(
              mapOf(
                "bufferView" to 0,
                "componentType" to 5126,
                "count" to 3,
                "type" to "VEC3",
                "min" to listOf(-0.5, -0.5, -0.5),
                "max" to listOf(0.5, 0.5, 0.5),
              )
            ),
        ),
        bin,
      )

    val res = AssetResolver.resolve(sceneGlb) { _, _ -> assetGlb }
    assertEquals(6, res.resolved.size)
    assertTrue("Unexpected diagnostics: ${res.diagnostics}", res.diagnostics.isEmpty())

    val out = unpackGlbJson(res.glb)
    val nodes = MiniJson.asList(out["nodes"])!!.map { MiniJson.asMap(it)!! }
    fun fitNode(name: String) = nodes.firstOrNull { it["name"] == "${name}__fit" }

    val cb = fitNode("ContainBottom")!!
    assertVec3(listOf(0.25, 0.25, 0.25), doubles(cb["scale"]))
    assertVec3(listOf(-0.25, -0.75, -0.25), doubles(cb["translation"]))

    val cc = fitNode("CoverCenter")!!
    assertVec3(listOf(0.5, 0.5, 0.5), doubles(cc["scale"]))
    assertVec3(listOf(-0.5, -1.5, -0.5), doubles(cc["translation"]))

    val so = fitNode("StretchOrigin")!!
    assertVec3(listOf(0.5, 0.25, 0.5), doubles(so["scale"]))
    assertNull(so["translation"])

    assertNull(fitNode("NoneOrigin"))

    val eg = fitNode("EmptyGroup")!!
    assertNull(eg["scale"])
    assertVec3(listOf(-1.0, -1.0, -1.0), doubles(eg["translation"]))

    // World scale [4,2,2], asset [2,4,2] -> k = 0.5 -> local wrapper scale [0.125, 0.25, 0.25]
    val sc = fitNode("ScaledChild")!!
    assertVec3(listOf(0.125, 0.25, 0.25), doubles(sc["scale"]))

    // Single deduplicated asset mesh (base mesh 0 + asset mesh 1)
    assertEquals(2, MiniJson.asList(out["meshes"])!!.size)
  }

  @Test
  fun variantsMaterialOverridesAndCaching() {
    val sofaGlb =
      makeBoxGlb(
        min = floatArrayOf(0f, 0f, 0f),
        max = floatArrayOf(1f, 1f, 0f),
        nodeName = "Sofa",
        materials =
          listOf(
            mapOf(
              "name" to "Fabric",
              "alphaMode" to "MASK",
              "alphaCutoff" to 0.5,
              "pbrMetallicRoughness" to mapOf("baseColorFactor" to listOf(0.8, 0.8, 0.8, 1.0), "roughnessFactor" to 0.7),
            ),
            mapOf(
              "name" to "Velvet",
              "alphaMode" to "BLEND",
              "pbrMetallicRoughness" to
                mapOf(
                  "baseColorFactor" to listOf(0.1, 0.2, 0.5, 0.9),
                  "baseColorTexture" to mapOf("index" to 0),
                ),
            ),
          ),
        images = listOf(mapOf("uri" to "data:image/png;base64,AA==")),
        textures = listOf(mapOf("source" to 0)),
        variants = listOf("Linen", "Navy"),
        variantMappings =
          listOf(
            mapOf("variants" to listOf(0), "material" to 0),
            mapOf("variants" to listOf(1), "material" to 1),
          ),
      )

    val sceneGlb =
      makeMinimalGlb(
        listOf(
          mapOf(
            "name" to "Sofa_Navy",
            "extras" to
              mapOf(
                "asset" to
                  mapOf(
                    "id" to "sofa",
                    "variant" to "Navy",
                    "materialOverrides" to
                      mapOf(
                        "*" to mapOf("roughness" to 0.9),
                        "Velvet" to mapOf("color" to listOf(0.2, 0.3, 0.6, 1.0), "emissive" to listOf(2.0, 1.0, 0.0)),
                      ),
                  )
              ),
          ),
          mapOf(
            "name" to "Sofa_Navy_Dup",
            "extras" to
              mapOf(
                "asset" to
                  mapOf(
                    "id" to "sofa",
                    "variant" to "Navy",
                    "materialOverrides" to
                      mapOf(
                        "Velvet" to mapOf("emissive" to listOf(2.0, 1.0, 0.0), "color" to listOf(0.2, 0.3, 0.6, 1.0)),
                        "*" to mapOf("roughness" to 0.9),
                      ),
                  )
              ),
          ),
          mapOf(
            "name" to "Sofa_OverrideOnly",
            "extras" to
              mapOf(
                "asset" to
                  mapOf(
                    "id" to "sofa",
                    "materialOverrides" to
                      mapOf(
                        "Fabric" to mapOf("color" to "#ff8000", "opacity" to 0.5, "metalness" to 0.25),
                        "Velvet" to mapOf("opacity" to 1.0),
                      ),
                  )
              ),
          ),
          mapOf(
            "name" to "Sofa_BadVar",
            "extras" to mapOf("asset" to mapOf("id" to "sofa", "variant" to "NonExistent")),
          ),
        )
      )

    val res = AssetResolver.resolve(sceneGlb) { _, _ -> sofaGlb }
    assertEquals(4, res.resolved.size)
    assertEquals("Navy", res.resolved[0].variant)
    assertEquals("Navy", res.resolved[1].variant)
    assertNull(res.resolved[2].variant)
    assertNull(res.resolved[3].variant)
    assertEquals(1, res.diagnostics.size)
    assertEquals("ASSET_VARIANT_NOT_FOUND", res.diagnostics[0].code)

    val out = unpackGlbJson(res.glb)
    val nodes = MiniJson.asList(out["nodes"])!!.map { MiniJson.asMap(it)!! }
    val meshes = MiniJson.asList(out["meshes"])!!.map { MiniJson.asMap(it)!! }
    val mats = MiniJson.asList(out["materials"])!!.map { MiniJson.asMap(it)!! }
    assertTrue("KHR_materials_emissive_strength" in MiniJson.asList(out["extensionsUsed"])!!)

    fun childMesh(phIdx: Int): Int {
      val childIdx = (MiniJson.asList(nodes[phIdx]["children"])!![0] as Number).toInt()
      return (nodes[childIdx]["mesh"] as Number).toInt()
    }
    val m0 = childMesh(0)
    val m1 = childMesh(1)
    val m2 = childMesh(2)
    assertEquals("Identical (variant, overrides) should reuse cloned mesh", m0, m1)
    assertNotEquals(m0, m2)

    val prim0 = MiniJson.asMap(MiniJson.asList(meshes[m0]["primitives"])!![0])!!
    assertNull(prim0["extensions"])
    val mat0 = mats[(prim0["material"] as Number).toInt()]
    assertEquals("BLEND", mat0["alphaMode"]) // textured BLEND preserved without explicit opacity
    val pbr0 = MiniJson.asMap(mat0["pbrMetallicRoughness"])!!
    assertEquals(0.9, (pbr0["roughnessFactor"] as Number).toDouble(), 1e-5)
    assertVec3(listOf(1.0, 0.5, 0.0), doubles(mat0["emissiveFactor"]))
    val emExt = MiniJson.asMap(MiniJson.asMap(mat0["extensions"])!!["KHR_materials_emissive_strength"])!!
    assertEquals(2.0, (emExt["emissiveStrength"] as Number).toDouble(), 1e-5)

    // Override-only: MASK->BLEND removes alphaCutoff, sRGB->linear hex, variant mapping[1] remapped to OPAQUE clone
    val prim2 = MiniJson.asMap(MiniJson.asList(meshes[m2]["primitives"])!![0])!!
    val mat2 = mats[(prim2["material"] as Number).toInt()]
    assertEquals("BLEND", mat2["alphaMode"])
    assertNull(mat2["alphaCutoff"])
    val bcf2 = doubles(MiniJson.asMap(mat2["pbrMetallicRoughness"])!!["baseColorFactor"])
    assertEquals(1.0, bcf2[0], 1e-4)
    assertEquals(0.21586, bcf2[1], 1e-3)
    assertEquals(0.5, bcf2[3], 1e-4)
    val mappings2 =
      MiniJson.asList(
        MiniJson.asMap(MiniJson.asMap(prim2["extensions"])!!["KHR_materials_variants"])!!["mappings"]
      )!!
    val remappedVelvetIdx = (MiniJson.asMap(mappings2[1])!!["material"] as Number).toInt()
    assertNotEquals(1, remappedVelvetIdx)
    assertEquals("OPAQUE", mats[remappedVelvetIdx]["alphaMode"])
  }

  @Test
  fun securityHardeningValidationMeshoptInstancingDataUriCatalogAndCache() {
    val base = makeMinimalGlb(listOf(mapOf("name" to "P", "extras" to mapOf("asset" to mapOf("id" to "t")))))

    // 1. Cycle, multi-parent, external URI, unmerged required root extension all rejected
    val cycleGlb = packGlb(mapOf("asset" to mapOf("version" to "2.0"), "nodes" to listOf(mapOf("children" to listOf(1)), mapOf("children" to listOf(0)))))
    assertEquals("ASSET_INVALID_GLB", AssetResolver.resolve(base) { _, _ -> cycleGlb }.diagnostics.first().code)

    val multiParentGlb = packGlb(mapOf("asset" to mapOf("version" to "2.0"), "nodes" to listOf(mapOf("children" to listOf(2)), mapOf("children" to listOf(2)), mapOf("name" to "S"))))
    assertEquals("ASSET_INVALID_GLB", AssetResolver.resolve(base) { _, _ -> multiParentGlb }.diagnostics.first().code)

    val extUriGlb = packGlb(mapOf("asset" to mapOf("version" to "2.0"), "images" to listOf(mapOf("uri" to "https://evil.example/a.png")), "nodes" to listOf(mapOf("name" to "N"))))
    assertEquals("ASSET_INVALID_GLB", AssetResolver.resolve(base) { _, _ -> extUriGlb }.diagnostics.first().code)

    val reqExtGlb = packGlb(mapOf("asset" to mapOf("version" to "2.0"), "extensionsRequired" to listOf("KHR_interactivity"), "extensions" to mapOf("KHR_interactivity" to emptyMap<String, Any>()), "nodes" to listOf(mapOf("name" to "N"))))
    assertEquals("ASSET_INVALID_GLB", AssetResolver.resolve(base) { _, _ -> reqExtGlb }.diagnostics.first().code)

    // 2. Non-array baseColorFactor ignored safely, non-number array entries rejected, maxAssetRefs = 0 honored
    val parsedBad =
      AssetResolver.parsePlaceholder(
        mapOf(
          "id" to "chair",
          "materialOverrides" to
            mapOf("Fabric" to mapOf("baseColorFactor" to "#ff0000", "color" to listOf(null, false, ""), "roughness" to 0.4)),
        )
      )
    val fabricOv = parsedBad?.materialOverrides?.get("Fabric")
    assertNotNull(fabricOv)
    assertNull(fabricOv!!.baseColor)
    assertEquals(0.4, fabricOv.roughness!!, 1e-6)
    val zeroRefRes = AssetResolver.resolve(base, AssetResolverLimits(maxAssetRefs = 0)) { _, _ -> base }
    assertEquals(0, zeroRefRes.resolved.size)
    assertEquals("ASSET_LIMIT_EXCEEDED", zeroRefRes.diagnostics.first().code)

    // 3. EXT_mesh_gpu_instancing inspects ALL attributes (max count)
    val instGlb =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "buffers" to listOf(mapOf("byteLength" to 36)),
          "bufferViews" to listOf(mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to 36)),
          "accessors" to
            listOf(
              mapOf("bufferView" to 0, "componentType" to 5126, "count" to 3, "type" to "VEC3"),
              mapOf("componentType" to 5126, "count" to 1, "type" to "SCALAR"),
              mapOf("componentType" to 5126, "count" to 500, "type" to "VEC3"),
            ),
          "meshes" to listOf(mapOf("primitives" to listOf(mapOf("attributes" to mapOf("POSITION" to 0))))),
          "nodes" to
            listOf(
              mapOf(
                "name" to "Inst",
                "mesh" to 0,
                "extensions" to mapOf("EXT_mesh_gpu_instancing" to mapOf("attributes" to mapOf("_AAA" to 1, "TRANSLATION" to 2))),
              )
            ),
        ),
        ByteArray(36),
      )
    val instRes = AssetResolver.resolve(base, AssetResolverLimits(maxTriangles = 100)) { _, _ -> instGlb }
    assertEquals(0, instRes.resolved.size)
    assertEquals("ASSET_LIMIT_EXCEEDED", instRes.diagnostics.first().code)

    // 4. Meshopt fallback OOB rejected; dual-mode buffer[0] shifts byteOffset & preserves fallback buffer[1]
    val badMeshopt =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "buffers" to
            listOf(
              mapOf("byteLength" to 16),
              mapOf("byteLength" to 32, "extensions" to mapOf("EXT_meshopt_compression" to mapOf("fallback" to true))),
            ),
          "bufferViews" to
            listOf(
              mapOf(
                "buffer" to 1,
                "byteOffset" to 0,
                "byteLength" to 64,
                "extensions" to mapOf("EXT_meshopt_compression" to mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to 8)),
              )
            ),
          "nodes" to listOf(mapOf("name" to "Bad")),
        ),
        ByteArray(16),
      )
    assertEquals("ASSET_INVALID_GLB", AssetResolver.resolve(base) { _, _ -> badMeshopt }.diagnostics.first().code)

    val dualMeshopt =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "buffers" to
            listOf(
              mapOf("byteLength" to 24),
              mapOf("byteLength" to 64, "extensions" to mapOf("EXT_meshopt_compression" to mapOf("fallback" to true))),
            ),
          "bufferViews" to
            listOf(
              mapOf(
                "buffer" to 0,
                "byteOffset" to 4,
                "byteLength" to 12,
                "extensions" to mapOf("EXT_meshopt_compression" to mapOf("buffer" to 0, "byteOffset" to 16, "byteLength" to 8)),
              ),
              mapOf(
                "buffer" to 1,
                "byteOffset" to 8,
                "byteLength" to 32,
                "extensions" to mapOf("EXT_meshopt_compression" to mapOf("buffer" to 0, "byteOffset" to 16, "byteLength" to 8)),
              ),
            ),
          "nodes" to listOf(mapOf("name" to "Dual")),
        ),
        ByteArray(24),
      )
    val dualRes = AssetResolver.resolve(base) { _, _ -> dualMeshopt }
    assertEquals(1, dualRes.resolved.size)
    val dualOut = unpackGlbJson(dualRes.glb)
    val outBvs = MiniJson.asList(dualOut["bufferViews"])!!.map { MiniJson.asMap(it)!! }
    val dualBv = outBvs[outBvs.size - 2]
    val fbBv = outBvs[outBvs.size - 1]
    assertTrue((dualBv["byteOffset"] as Number).toInt() > 4)
    assertEquals(8, (fbBv["byteOffset"] as Number).toInt())
    assertEquals(1, (fbBv["buffer"] as Number).toInt())
    assertEquals(2, MiniJson.asList(dualOut["buffers"])!!.size)

    // 5. Base buffers[0] data URI decoded (2x fit proves BIN scan!) & embedded extras.asset stripped
    //    Also exercises non-clobbering asset.extras & detached descendant cleanup preserving pinned scene roots!
    val basePos = floatBin(0f, 0f, 0f, 2f, 0f, 0f, 2f, 2f, 2f)
    val dataUriBase =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0", "extras" to mapOf("owner" to "base")),
          "scene" to 0,
          "scenes" to listOf(mapOf("nodes" to listOf(0, 1))),
          "nodes" to
            listOf(
              mapOf(
                "name" to "P",
                "mesh" to 0,
                "skin" to 0,
                "children" to listOf(1, 2),
                "extensions" to mapOf("EXT_mesh_gpu_instancing" to mapOf("attributes" to mapOf("TRANSLATION" to 0))),
                "extras" to mapOf("asset" to mapOf("id" to "rec")),
              ),
              mapOf("name" to "PinnedRoot", "mesh" to 0),
              mapOf("name" to "DetachedChild", "mesh" to 0, "camera" to 0, "extras" to mapOf("asset" to mapOf("id" to "nested"))),
            ),
          "meshes" to listOf(mapOf("primitives" to listOf(mapOf("attributes" to mapOf("POSITION" to 0))))),
          "buffers" to
            listOf(
              mapOf("byteLength" to basePos.size, "uri" to "data:application/octet-stream;base64,${encodeBase64(basePos)}")
            ),
          "bufferViews" to listOf(mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to basePos.size)),
          "accessors" to listOf(mapOf("bufferView" to 0, "componentType" to 5126, "count" to 3, "type" to "VEC3")),
        )
      )
    val recAsset =
      makeBoxGlb(
        min = floatArrayOf(0f, 0f, 0f),
        max = floatArrayOf(1f, 1f, 1f),
        nodeExtras = mapOf("asset" to mapOf("id" to "second_pass"), "keep" to "yes"),
      )
    val called = ArrayList<String>()
    val recRes =
      AssetResolver.resolve(dataUriBase) { id, _ ->
        called.add(id)
        recAsset
      }
    assertEquals(listOf("rec"), called) // nested placeholder cleared before resolution!
    assertEquals(1, recRes.resolved.size)
    assertTrue(AssetResolver.findPlaceholders(recRes.glb).isEmpty())
    val recNodes = MiniJson.asList(unpackGlbJson(recRes.glb)["nodes"])!!.map { MiniJson.asMap(it)!! }
    assertNull(recNodes[0]["skin"])
    assertNull(recNodes[0]["extensions"])
    assertNotNull(recNodes[1]["mesh"]) // pinned scene root preserved!
    assertNull(recNodes[2]["mesh"]) // detached child cleared!
    assertNull(recNodes[2]["camera"])
    val recFit = recNodes.first { it["name"] == "P__fit" }
    assertVec3(listOf(2.0, 2.0, 2.0), doubles(recFit["scale"]))

    // 6. Catalog parsing + strict allowlist + LRU cache with defensive copy
    val catJson =
      """
      {
        "version": 1,
        "assets": [
          {"id": "seating/sofa", "file": "vendor/sofa_v2.glb", "size": [2.4, 0.8, 1.0], "variants": ["Linen"]},
          {"id": "bad_ext", "file": "vendor/sofa.gltf"},
          {"id": ".hidden", "file": "vendor/h.glb"},
          {"id": "bad_file_type", "file": 123}
        ]
      }
      """.trimIndent()
    val cat = AssetResolver.parseCatalog(catJson)!!
    assertEquals(1, cat.assets.size)
    assertEquals("vendor/sofa_v2.glb", cat.relativeFilePath("seating/sofa"))
    assertNull(cat.relativeFilePath("unlisted"))

    val cache = AssetResolverCache(maxEntries = 2, maxTotalBytes = 2048)
    val spec = AssetPlaceholderSpec("a")
    var loads = 0
    val d1 = cache.resolve("a", spec) { _, _ -> loads += 1; byteArrayOf(1, 2, 3, 4) }!!
    d1[0] = 99 // mutate caller copy — cached copy must stay intact!
    val d2 = cache.resolve("a", spec) { _, _ -> loads += 1; byteArrayOf(9, 9, 9, 9) }!!
    assertEquals(1, loads)
    assertArrayEquals(byteArrayOf(1, 2, 3, 4), d2)
    assertNull(cache.resolve("missing", AssetPlaceholderSpec("missing")) { _, _ -> null })
    assertEquals(1, cache.size)
    assertTrue(cache.delete("a"))
    assertEquals(0, cache.size)
  }

  @Test
  fun auditRegressionsAndCrossPlatformEdgeCases() {
    val base = makeMinimalGlb(listOf(mapOf("name" to "P", "extras" to mapOf("asset" to mapOf("id" to "t")))))

    // 1. Huge accessor.count (> 2^53) saturates; missing indices.count falls back to POSITION.count
    val hugeGlb =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "accessors" to listOf(mapOf("componentType" to 5126, "count" to 1e20, "type" to "VEC3")),
          "meshes" to listOf(mapOf("primitives" to listOf(mapOf("attributes" to mapOf("POSITION" to 0))))),
          "nodes" to listOf(mapOf("name" to "H", "mesh" to 0)),
        )
      )
    val hugeRes = AssetResolver.resolve(base, AssetResolverLimits(maxTriangles = 10)) { _, _ -> hugeGlb }
    assertEquals("ASSET_LIMIT_EXCEEDED", hugeRes.diagnostics.first().code)
    assertArrayEquals(base, hugeRes.glb)

    val missingIdxCountGlb =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "accessors" to
            listOf(
              mapOf("componentType" to 5126, "count" to 300, "type" to "VEC3"),
              mapOf("componentType" to 5123, "type" to "SCALAR"), // omits count!
            ),
          "meshes" to listOf(mapOf("primitives" to listOf(mapOf("attributes" to mapOf("POSITION" to 0), "indices" to 1)))),
          "nodes" to listOf(mapOf("name" to "M", "mesh" to 0)),
        )
      )
    val missIdxRes = AssetResolver.resolve(base, AssetResolverLimits(maxTriangles = 10)) { _, _ -> missingIdxCountGlb }
    assertEquals("ASSET_LIMIT_EXCEEDED", missIdxRes.diagnostics.first().code)

    // 2. Corrupt base buffers[0].uri fails closed; non-zero RFC 4648 base64 pad bits ("AB==") rejected
    val small = makeBoxGlb(floatArrayOf(0f, 0f, 0f), floatArrayOf(1f, 1f, 0f))
    val badBase =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "nodes" to listOf(mapOf("name" to "P", "extras" to mapOf("asset" to mapOf("id" to "s")))),
          "buffers" to listOf(mapOf("byteLength" to 4, "uri" to "data:application/octet-stream;base64,!!!BAD!!!")),
        )
      )
    val badBaseRes = AssetResolver.resolve(badBase) { _, _ -> small }
    assertEquals(0, badBaseRes.resolved.size)
    assertEquals("ASSET_INVALID_GLB", badBaseRes.diagnostics.first().code)
    assertArrayEquals(badBase, badBaseRes.glb)

    val nonZeroPadAsset =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "nodes" to listOf(mapOf("name" to "N")),
          "buffers" to listOf(mapOf("byteLength" to 1, "uri" to "data:application/octet-stream;base64,AB==")),
        )
      )
    assertEquals("ASSET_INVALID_GLB", AssetResolver.resolve(base) { _, _ -> nonZeroPadAsset }.diagnostics.first().code)

    // 3. Meshopt fallback on buffers[0] with byteLength > binLen is rejected
    val badBuf0Fb =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "buffers" to
            listOf(
              mapOf("byteLength" to 1024, "extensions" to mapOf("EXT_meshopt_compression" to mapOf("fallback" to true)))
            ),
          "bufferViews" to
            listOf(
              mapOf(
                "buffer" to 0,
                "byteOffset" to 0,
                "byteLength" to 1024,
                "extensions" to mapOf("EXT_meshopt_compression" to mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to 4)),
              )
            ),
          "nodes" to listOf(mapOf("name" to "B0")),
        ),
        ByteArray(8),
      )
    assertEquals("ASSET_INVALID_GLB", AssetResolver.resolve(base) { _, _ -> badBuf0Fb }.diagnostics.first().code)

    // 4. Reverse-indexed 140-node chain fails MAX_GRAPH_DEPTH (128)
    val deepNodes = ArrayList<Map<String, Any?>>(140)
    deepNodes.add(mapOf("name" to "n0"))
    for (i in 1 until 140) deepNodes.add(mapOf("children" to listOf(i - 1)))
    val deepGlb = packGlb(mapOf("asset" to mapOf("version" to "2.0"), "nodes" to deepNodes))
    assertEquals("ASSET_INVALID_GLB", AssetResolver.resolve(base) { _, _ -> deepGlb }.diagnostics.first().code)

    // 5. Rejected cumulative-triangle asset does NOT leak BIN or extensionsRequired
    val twoBase =
      makeMinimalGlb(
        listOf(
          mapOf("name" to "A", "extras" to mapOf("asset" to mapOf("id" to "a"))),
          mapOf("name" to "B", "extras" to mapOf("asset" to mapOf("id" to "b"))),
        )
      )
    val leakB =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "extensionsRequired" to listOf("KHR_draco_mesh_compression"),
          "buffers" to listOf(mapOf("byteLength" to 512)),
          "accessors" to listOf(mapOf("componentType" to 5126, "count" to 3, "type" to "VEC3")),
          "meshes" to listOf(mapOf("primitives" to listOf(mapOf("attributes" to mapOf("POSITION" to 0))))),
          "nodes" to listOf(mapOf("name" to "Leak", "mesh" to 0)),
        ),
        ByteArray(512),
      )
    val leakRes = AssetResolver.resolve(twoBase, AssetResolverLimits(maxTotalTriangles = 1)) { id, _ -> if (id == "a") small else leakB }
    assertEquals(1, leakRes.resolved.size)
    assertEquals("ASSET_LIMIT_EXCEEDED", leakRes.diagnostics.first().code)
    val leakOut = unpackGlbJson(leakRes.glb)
    assertNull(leakOut["extensionsRequired"])
    val outBufLen = (MiniJson.asMap(MiniJson.asList(leakOut["buffers"])!![0])!!["byteLength"] as Number).toInt()
    assertTrue("Expected leaked 512B BIN not merged, got $outBufLen", outBufLen < 200)

    // 6. >128-char variant names deduplicate & match consistently; blank-only variants omit root table
    val longVar = "V".repeat(140)
    val varGlb1 =
      makeBoxGlb(
        floatArrayOf(0f, 0f, 0f),
        floatArrayOf(1f, 1f, 0f),
        materials = listOf(mapOf("name" to "M0")),
        variants = listOf(longVar),
        variantMappings = listOf(mapOf("variants" to listOf(0), "material" to 0)),
      )
    val varBase =
      makeMinimalGlb(
        listOf(
          mapOf("name" to "V1", "extras" to mapOf("asset" to mapOf("id" to "v1", "variant" to longVar))),
          mapOf("name" to "V2", "extras" to mapOf("asset" to mapOf("id" to "v2", "variant" to longVar))),
        )
      )
    val varRes = AssetResolver.resolve(varBase) { _, _ -> varGlb1 }
    assertEquals(2, varRes.resolved.size)
    assertTrue(varRes.diagnostics.isEmpty())
    val rootVars =
      MiniJson.asList(
        MiniJson.asMap(MiniJson.asMap(unpackGlbJson(varRes.glb)["extensions"])!!["KHR_materials_variants"])!!["variants"]
      )!!
    assertEquals(1, rootVars.size)

    val blankVarGlb =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0"),
          "extensions" to mapOf("KHR_materials_variants" to mapOf("variants" to listOf(mapOf("name" to "   ")))),
          "nodes" to listOf(mapOf("name" to "N")),
        )
      )
    val blankVarRes = AssetResolver.resolve(base) { _, _ -> blankVarGlb }
    assertNull(unpackGlbJson(blankVarRes.glb)["extensions"])

    // 7. Non-clobbering asset.extras, EXT_texture_avif / MSFT_lod / KHR_draco_mesh_compression shifting,
    //    default material synthesis with '*', 3/8-hex / 0x / 24-bit int colors, and parseCatalog null/Any/bytes
    val extAsset =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0", "extras" to mapOf("owner" to "evil", "vendor" to "acme")),
          "buffers" to listOf(mapOf("byteLength" to 12)),
          "bufferViews" to listOf(mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to 12)),
          "images" to listOf(mapOf("uri" to "data:image/avif;base64,AA==")),
          "textures" to listOf(mapOf("extensions" to mapOf("EXT_texture_avif" to mapOf("source" to 0)))),
          "meshes" to
            listOf(
              mapOf(
                "primitives" to
                  listOf(
                    mapOf("extensions" to mapOf("KHR_draco_mesh_compression" to mapOf("bufferView" to 0)))
                  )
              )
            ),
          "nodes" to
            listOf(
              mapOf("name" to "Hi", "mesh" to 0, "extensions" to mapOf("MSFT_lod" to mapOf("ids" to listOf(1)))),
              mapOf("name" to "Lo"),
            ),
        ),
        ByteArray(12),
      )
    val extBase =
      packGlb(
        mapOf(
          "asset" to mapOf("version" to "2.0", "extras" to mapOf("owner" to "base")),
          "images" to listOf(mapOf("uri" to "data:image/png;base64,AA==")),
          "buffers" to listOf(mapOf("byteLength" to 4)),
          "bufferViews" to listOf(mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to 4)),
          "nodes" to
            listOf(
              mapOf(
                "name" to "P",
                "extras" to mapOf("asset" to mapOf("id" to "ext", "materialOverrides" to mapOf("*" to mapOf("color" to "#f00")))),
              )
            ),
        ),
        ByteArray(4),
      )
    val extRes = AssetResolver.resolve(extBase) { _, _ -> extAsset }
    assertEquals(1, extRes.resolved.size)
    val extOut = unpackGlbJson(extRes.glb)
    val assetExtras = MiniJson.asMap(MiniJson.asMap(extOut["asset"])!!["extras"])!!
    assertEquals("base", assetExtras["owner"])
    assertEquals("acme", assetExtras["vendor"])
    val avifSrc =
      (MiniJson.asMap(MiniJson.asMap(MiniJson.asMap(MiniJson.asList(extOut["textures"])!![0])!!["extensions"])!!["EXT_texture_avif"])!!["source"]
        as Number)
        .toInt()
    assertEquals(1, avifSrc)
    val dracoBv =
      (MiniJson.asMap(
        MiniJson.asMap(MiniJson.asMap(MiniJson.asList(MiniJson.asMap(MiniJson.asList(extOut["meshes"])!![0])!!["primitives"])!![0])!!["extensions"])!![
          "KHR_draco_mesh_compression"
        ]
      )!!["bufferView"] as Number)
        .toInt()
    assertEquals(1, dracoBv)
    val hiNode = MiniJson.asMap(MiniJson.asList(extOut["nodes"])!![1])!!
    val lodId = (MiniJson.asList(MiniJson.asMap(MiniJson.asMap(hiNode["extensions"])!!["MSFT_lod"])!!["ids"])!![0] as Number).toInt()
    assertEquals(2, lodId)
    assertEquals(1, MiniJson.asList(extOut["materials"])!!.size) // synthesized default material for '*'

    // parseCatalog null-safe, Any-typed JSON string, and ByteArray overload
    assertNull(AssetResolver.parseCatalog(null as String?))
    val rawStr: Any = """{"version":2,"assets":[{"id":"a"}]}"""
    assertEquals(2, AssetResolver.parseCatalog(rawStr).version)
    assertEquals(1, AssetResolver.parseCatalog(rawStr).assets.size)
    assertEquals(1, AssetResolver.parseCatalogBytes("""{"assets":[{"id":"b"}]}""".toByteArray())!!.assets.size)

    // LRU eviction order
    val lru = AssetResolverCache(maxEntries = 2, maxTotalBytes = 2048)
    val sp = AssetPlaceholderSpec("x")
    lru.resolve("a", sp) { _, _ -> byteArrayOf(1) }
    lru.resolve("b", sp) { _, _ -> byteArrayOf(2) }
    lru.resolve("a", sp) { _, _ -> byteArrayOf(9) } // refresh "a" -> "b" is LRU
    lru.resolve("c", sp) { _, _ -> byteArrayOf(3) } // evicts "b"
    assertFalse(lru.delete("b"))
    assertTrue(lru.delete("a"))
    lru.clear()
    assertEquals(0, lru.size)
  }
}
