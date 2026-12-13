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
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Parity with `three-live/tests/xr_interact_trait_test.ts`: `userData.xr.interact` is a canonical
 * trait that kit door/window/drawer/elevator rigs export and walkthrough hosts read.
 */
class XRInteractTraitTest {

  @Test
  fun parseInteractMatchesWebClassifier() {
    assertEquals(listOf("door", "window", "drawer", "elevator"), XRLiveSceneCoreHelper.INTERACT_KINDS)
    for (kind in XRLiveSceneCoreHelper.INTERACT_KINDS) {
      assertEquals(kind, XRLiveSceneCoreHelper.parseInteract(kind))
      assertEquals(kind, XRLiveSceneCoreHelper.parseInteract(kind.uppercase()))
    }
    assertEquals("window", XRLiveSceneCoreHelper.parseInteract(" Window "))
    assertNull(XRLiveSceneCoreHelper.parseInteract("gate"))
    assertNull(XRLiveSceneCoreHelper.parseInteract(true))
  }

  @Test
  fun compiledKitRigsCarryInteractTrait() {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream("compiled_features_parity.gltf.json")) {
        "Missing compiled_features_parity.gltf.json test resource"
      }
    val gltf = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    val byName = XRLiveSceneCoreHelper.parseNodeTraitsFromGltfJson(gltf).associateBy { it.name }
    assertEquals("door", byName["TestDoor_leaf0"]?.interact)
    assertEquals("window", byName["TestWindow_sash0"]?.interact)
    assertEquals("drawer", byName["TestCabinet_drawer0"]?.interact)
    assertEquals("elevator", byName["TestElevator_call_0"]?.interact)
  }
}
