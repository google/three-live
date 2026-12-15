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
import org.junit.Test

class SkinnedMeshTest {

  @Test
  fun parsesSkinsAndNodeSkinBindingsInIndexAndSession() {
    val gltfJson =
      """
      {
        "asset": { "version": "2.0", "generator": "ThreeLiveConvert" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [
          { "name": "ArmMesh", "mesh": 0, "skin": 0, "children": [1] },
          { "name": "RootBone", "children": [2] },
          { "name": "UpperBone", "translation": [0, 1, 0] }
        ],
        "meshes": [{ "name": "ArmGeo", "primitives": [{ "attributes": { "POSITION": 0 } }] }],
        "skins": [
          { "name": "ArmSkin", "joints": [1, 2], "skeleton": 1 }
        ],
        "accessors": [{ "count": 3, "min": [-0.2, 0, -0.2], "max": [0.2, 2, 0.2] }]
      }
      """.trimIndent()

    val index = GltfSceneIndex(gltfJson)
    assertEquals(1, index.skinCount)
    assertEquals(2, index.totalJointCount)
    assertEquals(2, index.skinJointCounts[0])
    assertEquals(0, index.nodeSkin[0])
    assertEquals(-1, index.nodeSkin[1])
    assertEquals(-1, index.nodeSkin[2])

    val session = XRLiveRuntimeSession(gltfJson)
    assertEquals(1, session.skinCount)
    assertEquals(2, session.totalJointCount)
    assertEquals(0, session.skinIndex(0))
    assertEquals(-1, session.skinIndex(1))
    assertEquals(-1, session.skinIndex(99))
  }

  @Test
  fun rejectsOutOfBoundsSkinAndJointIndicesAndCapsLimits() {
    val gltfJson =
      """
      {
        "asset": { "version": "2.0" },
        "nodes": [
          { "name": "BadSkinNode", "skin": 5 },
          { "name": "Joint0" }
        ],
        "skins": [
          { "joints": [1, 999, -1] }
        ]
      }
      """.trimIndent()

    val index = GltfSceneIndex(gltfJson)
    assertEquals(1, index.skinCount)
    assertEquals(1, index.totalJointCount)
    assertEquals(-1, index.nodeSkin[0])

    val session = XRLiveRuntimeSession(gltfJson)
    assertEquals(1, session.skinCount)
    assertEquals(1, session.totalJointCount)
    assertEquals(-1, session.skinIndex(0))
  }
}
