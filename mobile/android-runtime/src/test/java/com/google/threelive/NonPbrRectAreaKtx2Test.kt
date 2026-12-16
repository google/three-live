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
import org.junit.Assert.assertNotNull
import org.junit.Test

class NonPbrRectAreaKtx2Test {

  @Test
  fun validatesNonPbrTslPresetsRectAreaLightAndKtx2InSceneIndex() {
    val gltfJson =
      """
      {
        "asset": { "version": "2.0", "generator": "ThreeLiveConvert" },
        "extensionsUsed": ["KHR_materials_unlit", "KHR_lights_punctual", "KHR_texture_basisu", "EXT_texture_webp"],
        "extensions": {
          "KHR_lights_punctual": {
            "lights": [
              {
                "name": "StudioSoftbox",
                "type": "spot",
                "color": [1.0, 0.87, 0.67],
                "intensity": 16.0,
                "spot": { "innerConeAngle": 0.7854, "outerConeAngle": 1.508 },
                "extras": { "rectAreaLight": { "width": 4.0, "height": 2.0, "luminance": 2.0 } }
              }
            ]
          }
        },
        "nodes": [
          { "name": "SoftboxNode", "translation": [0, 3, 2], "extensions": { "KHR_lights_punctual": { "light": 0 } } }
        ],
        "materials": [
          {
            "name": "NormalMat",
            "extensions": { "KHR_materials_unlit": {} },
            "extras": {
              "tsl": {
                "version": 1,
                "nodes": [
                  { "op": "builtin", "type": "vec3", "name": "normalWorld" },
                  { "op": "normalize", "type": "vec3", "args": [0] },
                  { "op": "const", "type": "vec3", "value": [0.5, 0.5, 0.5] },
                  { "op": "mul", "type": "vec3", "args": [1, 2] },
                  { "op": "add", "type": "vec3", "args": [3, 2] }
                ],
                "outputs": { "color": 4 }
              }
            }
          },
          {
            "name": "ToonMat",
            "pbrMetallicRoughness": { "baseColorFactor": [0.2, 0.6, 1.0, 1.0], "metallicFactor": 0.0, "roughnessFactor": 1.0 },
            "extras": {
              "tsl": {
                "version": 1,
                "nodes": [
                  { "op": "builtin", "type": "vec3", "name": "normalWorld" },
                  { "op": "normalize", "type": "vec3", "args": [0] },
                  { "op": "const", "type": "vec3", "value": [0.408, 0.816, 0.408] },
                  { "op": "dot", "type": "float", "args": [1, 2] },
                  { "op": "const", "type": "float", "value": [0] },
                  { "op": "const", "type": "float", "value": [1] },
                  { "op": "clamp", "type": "float", "args": [3, 4, 5] },
                  { "op": "const", "type": "float", "value": [3] },
                  { "op": "mul", "type": "float", "args": [6, 7] },
                  { "op": "floor", "type": "float", "args": [8] },
                  { "op": "div", "type": "float", "args": [9, 7] },
                  { "op": "const", "type": "float", "value": [0.8] },
                  { "op": "mul", "type": "float", "args": [10, 11] },
                  { "op": "const", "type": "float", "value": [0.2] },
                  { "op": "add", "type": "float", "args": [12, 13] },
                  { "op": "clamp", "type": "float", "args": [14, 4, 5] },
                  { "op": "construct", "type": "vec3", "args": [15, 15, 15] },
                  { "op": "const", "type": "vec3", "value": [0.2, 0.6, 1.0] },
                  { "op": "mul", "type": "vec3", "args": [17, 16] }
                ],
                "outputs": { "color": 18 }
              }
            }
          }
        ],
        "textures": [
          { "sampler": 0, "source": 1, "extensions": { "KHR_texture_basisu": { "source": 0 } } },
          { "sampler": 0, "extensions": { "EXT_texture_webp": { "source": 1 } } }
        ]
      }
      """.trimIndent()

    val index = GltfSceneIndex(gltfJson)
    assertNotNull("MeshNormalMaterial TSL graph validates", index.materialTslGraphs[0])
    assertNotNull("MeshToonMaterial TSL graph validates", index.materialTslGraphs[1])
    assertEquals(1, index.punctualLights.size)
    assertEquals("spot", index.punctualLights[0].type)
    // Pure-JVM android-runtime has no JNI; the shared Rust exporter that produces
    // intensity = L*w*h (2*4*2 = 16) is tested end-to-end in compiler/src/lib.rs.
    assertEquals(16.0f, index.punctualLights[0].intensity, 0.001f)
    assertEquals(4.0f, index.punctualLights[0].rectWidth)
    assertEquals(2.0f, index.punctualLights[0].rectHeight)
    assertEquals(1, index.ktx2TextureCount)
    assertEquals(1, index.webpTextureCount)

    // P1b-ii: verify SceneGraphState resolves extension-only EXT_texture_webp & KHR_texture_basisu sources
    val extRoot =
      mapOf(
        "images" to
          listOf(
            mapOf("mimeType" to "image/webp", "bufferView" to 0),
            mapOf("mimeType" to "image/ktx2", "bufferView" to 1),
          ),
        "textures" to
          listOf(
            mapOf("extensions" to mapOf("EXT_texture_webp" to mapOf("source" to 0))),
            mapOf("extensions" to mapOf("KHR_texture_basisu" to mapOf("source" to 1))),
          ),
        "materials" to
          listOf(
            mapOf(
              "pbrMetallicRoughness" to mapOf("baseColorTexture" to mapOf("index" to 0)),
              "normalTexture" to mapOf("index" to 1),
            )
          ),
      )
    val slots = MaterialTextureSlots.parseFromGltf(extRoot)
    assertEquals("image/webp", slots[0].texture(TextureSlot.BASE_COLOR)?.source?.mimeType)
    assertEquals("image/ktx2", slots[0].texture(TextureSlot.NORMAL)?.source?.mimeType)
  }
}
