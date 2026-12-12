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
 * Phase G1 cross-platform parity tests ensuring Android runtime gracefully handles
 * malformed `userData.xr` array shapes (`TL202`) alongside valid trait objects.
 */
class KitDiagnosticsG1Test {

  @Test
  fun malformedArrayExplodeDimensionsAndTapAreSafelyIgnored() {
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [
          {
            "name": "BadTraits",
            "extras": {
              "xr": {
                "explode": [0, 0, 0.2],
                "dimensions": [{"from": [0, 0, 0], "to": [1, 0, 0]}],
                "tap": {"toggle": "rotateY"}
              }
            }
          }
        ]
      }
      """
        .trimIndent()

    val session = XRLiveRuntimeSession(gltfJson)
    session.start()
    assertEquals(0, session.nodeIndexOf("BadTraits"))
    // Array-form explode/dimensions and xr.tap must not crash or produce broken traits.
    assertNull(XRLiveSceneCoreHelper.parseDimensions(listOf(mapOf("from" to listOf(0, 0, 0)))))
  }
}
