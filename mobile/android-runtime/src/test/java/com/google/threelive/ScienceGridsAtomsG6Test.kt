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
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase G6 cross-platform verification of Science P0 bounded 3D grids and
 * instanced atom identity (`createMoleculeGroup` -> `instanceTag` picking) on Android.
 */
class ScienceGridsAtomsG6Test {

  private fun loadResource(name: String): String {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream(name)) {
        "Missing test resource $name"
      }
    return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
  }

  @Test
  fun g6BoundedGridsAndInstancedAtomPicking() {
    val session = XRLiveRuntimeSession(loadResource("g6_science_grids_atoms.gltf.json"))
    session.start()

    assertTrue("Missing G6_GridIso", session.nodeIndexOf("G6_GridIso") >= 0)
    assertTrue("Missing G6_GridVectors", session.nodeIndexOf("G6_GridVectors") >= 0)
    assertTrue("Missing G6_Ligand", session.nodeIndexOf("G6_Ligand") >= 0)

    val atomsIdx = session.nodeIndexOf("G6_Ligand_ball-and-stick_Atoms")
    assertTrue("Missing instanced atoms node", atomsIdx >= 0)

    val hit0 = session.selectionDetail(atomsIdx, 0)
    assertNotNull(hit0)
    assertEquals(0, hit0!!.instanceId)
    assertEquals("A:LIG201:C1", hit0.instanceTag)

    val hit2 = session.selectionDetail(atomsIdx, 2)
    assertNotNull(hit2)
    assertEquals(2, hit2!!.instanceId)
    assertEquals("A:LIG201:O1", hit2.instanceTag)

    // 40-atom chain (> 32-element sanitizeSelectionExtrasJson cap) verifies full instanceIds picking.
    val chainAtomsIdx = session.nodeIndexOf("G6_Chain40_space-filling_Atoms")
    assertTrue("Missing 40-atom instanced chain node", chainAtomsIdx >= 0)
    val hit39 = session.selectionDetail(chainAtomsIdx, 39)
    assertNotNull(hit39)
    assertEquals(39, hit39!!.instanceId)
    assertEquals("B:ALA40:CA", hit39.instanceTag)

    // Also verify S1_HetatmLigand_ball-and-stick_Atoms instanced picking on Android!
    val s1Session = XRLiveRuntimeSession(loadResource("n11_s1_protein_ligand.gltf.json"))
    s1Session.start()
    val s1AtomsIdx = s1Session.nodeIndexOf("S1_HetatmLigand_ball-and-stick_Atoms")
    assertTrue("Missing S1 instanced ligand atoms node", s1AtomsIdx >= 0)
    val s1Hit0 = s1Session.selectionDetail(s1AtomsIdx, 0)
    assertEquals("A:LIG201:C1", s1Hit0?.instanceTag)
    val s1Hit6 = s1Session.selectionDetail(s1AtomsIdx, 6)
    assertEquals("A:LIG201:HN2", s1Hit6?.instanceTag)
  }
}
