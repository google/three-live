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

import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase N3 cross-platform parity tests for author-time `THREE.Frames.attach`
 * and `materializeSnapSocket` loaded into Android [XRLiveRuntimeSession].
 */
class FramesAttachParityTest {

  @Test
  fun framesAttachAndSnapSocketLoadOnAndroid() {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream("n3_frames_attach.gltf.json")) {
        "Missing n3_frames_attach.gltf.json test resource"
      }
    val gltfJson = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    assertTrue("snapSocket trait should be exported", gltfJson.contains("snapSocket"))

    val session = XRLiveRuntimeSession(gltfJson)
    session.start()
    assertTrue(session.nodeIndexOf("N3_Pipe") >= 0)
    assertTrue(session.nodeIndexOf("N3_Valve") >= 0)
    assertTrue(session.nodeIndexOf("N3_Pcb") >= 0)
    assertTrue(session.nodeIndexOf("N3_Header") >= 0)
    assertTrue(session.nodeIndexOf("N3_PcbSocket") >= 0)
  }
}
