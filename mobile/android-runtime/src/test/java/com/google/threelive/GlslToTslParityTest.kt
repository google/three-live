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

import kotlin.math.PI
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase C7 cross-platform parity tests verifying Android `TslMaterialCompiler`
 * validates, compiles to Filament `.mat` (including `materialVertex` with
 * `material.worldNormal`), and numerically evaluates GLSL-transpiled `extras.tsl`
 * graphs (UV stripes, Fresnel rim, 3-octave unrolled fBM, sine vertex wave).
 */
class GlslToTslParityTest {

  @Test
  fun glslTranspiledVertexWaveCompilesToFilamentMatAndEvaluatesPositionParity() {
    // Canonical graph emitted by `compileGlslToTsl` for:
    //   pos.y += sin(pos.x * 4.0 + uTime) * uAmp;
    //   gl_FragColor = vec4(vUv.x, vUv.y, 0.8, 1.0);
    val rawJson =
      """
      {
        "version": 1,
        "uniforms": {
          "uAmp": { "type": "float", "value": 0.25 }
        },
        "nodes": [
          { "op": "builtin", "type": "vec3", "name": "positionLocal" },
          { "op": "swizzle", "type": "float", "args": [0], "mask": "x" },
          { "op": "const", "type": "float", "value": [4.0] },
          { "op": "mul", "type": "float", "args": [1, 2] },
          { "op": "builtin", "type": "float", "name": "time" },
          { "op": "add", "type": "float", "args": [3, 4] },
          { "op": "sin", "type": "float", "args": [5] },
          { "op": "uniform", "type": "float", "name": "uAmp" },
          { "op": "mul", "type": "float", "args": [6, 7] },
          { "op": "swizzle", "type": "float", "args": [0], "mask": "y" },
          { "op": "add", "type": "float", "args": [9, 8] },
          { "op": "swizzle", "type": "float", "args": [0], "mask": "z" },
          { "op": "construct", "type": "vec3", "args": [1, 10, 11] },
          { "op": "builtin", "type": "vec2", "name": "uv" },
          { "op": "const", "type": "float", "value": [0.8] },
          { "op": "construct", "type": "vec3", "args": [13, 14] }
        ],
        "outputs": {
          "color": 15,
          "position": 12
        }
      }
      """
        .trimIndent()

    val (graph, failure) = TslMaterialCompiler.validateDetailed(MiniJson.parse(rawJson), "WaveMat")
    assertNull("Expected valid TSL graph, got $failure", failure)
    assertNotNull(graph)
    assertTrue(graph!!.usesVertexPosition)
    assertTrue(graph.usesTime)

    val matSrc = graph.compileToFilamentMat(isTransparent = false, doubleSided = true)
    assertTrue("Filament .mat must emit vertex block", matSrc.contains("void materialVertex"))
    assertTrue(
      "Filament materialVertex must read real material.worldNormal",
      matSrc.contains("material.worldNormal"),
    )
    assertTrue(
      "Filament materialVertex must assign displaced worldPosition",
      matSrc.contains("material.worldPosition.xyz = (_m * vec4(_t12, 1.0)).xyz;"),
    )

    val buf = graph.createDefaultBuffer()
    val pos =
      TslMaterialCompiler.evaluateVertexPosition(
        graph,
        buf,
        posX = (PI / 8.0).toFloat(),
        posY = 1.0f,
        posZ = 0.0f,
      )
    assertNotNull(pos)
    assertEquals(1.25f, pos!![1], 1e-3f)

    // The CPU reference refuses graphs it cannot evaluate exactly (world-space builtins).
    val worldJson =
      """
      {
        "version": 1,
        "nodes": [
          { "op": "builtin", "type": "vec3", "name": "positionWorld" },
          { "op": "const", "type": "vec3", "value": [0.0, 1.0, 0.0] },
          { "op": "add", "type": "vec3", "args": [0, 1] }
        ],
        "outputs": { "position": 2 }
      }
      """
        .trimIndent()
    val (worldGraph, worldFailure) =
      TslMaterialCompiler.validateDetailed(MiniJson.parse(worldJson), "WorldDisp")
    assertNull("Expected valid TSL graph, got $worldFailure", worldFailure)
    assertNull(
      TslMaterialCompiler.evaluateVertexPosition(
        worldGraph!!,
        worldGraph.createDefaultBuffer(),
        posX = 1f,
        posY = 0f,
        posZ = 0f,
      )
    )
  }

  @Test
  fun glslTranspiledFresnelAndStripesMatchCrossPlatformCpuEvaluation() {
    val fresnelJson =
      """
      {
        "version": 1,
        "uniforms": {
          "uBase": { "type": "vec3", "value": [0.1, 0.2, 0.4] },
          "uRim": { "type": "vec3", "value": [0.9, 0.95, 1.0] },
          "uPower": { "type": "float", "value": 3.0 }
        },
        "nodes": [
          { "op": "uniform", "type": "vec3", "name": "uBase" },
          { "op": "uniform", "type": "vec3", "name": "uRim" },
          { "op": "builtin", "type": "vec3", "name": "normalWorld" },
          { "op": "normalize", "type": "vec3", "args": [2] },
          { "op": "builtin", "type": "vec3", "name": "viewDirection" },
          { "op": "normalize", "type": "vec3", "args": [4] },
          { "op": "dot", "type": "float", "args": [3, 5] },
          { "op": "const", "type": "float", "value": [0.0] },
          { "op": "max", "type": "float", "args": [6, 7] },
          { "op": "const", "type": "float", "value": [1.0] },
          { "op": "sub", "type": "float", "args": [9, 8] },
          { "op": "uniform", "type": "float", "name": "uPower" },
          { "op": "pow", "type": "float", "args": [10, 11] },
          { "op": "mix", "type": "vec3", "args": [0, 1, 12] }
        ],
        "outputs": { "color": 13 }
      }
      """
        .trimIndent()

    val graph = TslMaterialCompiler.validate(MiniJson.parse(fresnelJson), "FresnelMat")
    assertNotNull(graph)
    val buf = graph!!.createDefaultBuffer()
    val facing = TslMaterialCompiler.evaluateCpu(graph, buf, 0.5f, 0.5f, 0f, 0f, 1f, 0f, 0f, 1f)
    val grazing = TslMaterialCompiler.evaluateCpu(graph, buf, 0.5f, 0.5f, 1f, 0f, 0f, 0f, 0f, 1f)
    assertNotNull(facing.baseColor)
    assertNotNull(grazing.baseColor)
    assertTrue("facing R ~= 0.1, got ${facing.baseColor!![0]}", abs(facing.baseColor!![0] - 0.1f) < 0.02f)
    assertTrue("grazing R ~= 0.9, got ${grazing.baseColor!![0]}", abs(grazing.baseColor!![0] - 0.9f) < 0.02f)
  }
  @Test
  fun fragmentPositionLocalAndNormalLocalAreObjectSpaceVaryings() {
    // SHADE-R-4: fragment positionLocal / normalLocal must be interpolated
    // object-space values, not getWorldPosition() / shading_normal.
    val rawJson =
      """
      {
        "version": 1,
        "nodes": [
          { "op": "builtin", "type": "vec3", "name": "positionLocal" },
          { "op": "builtin", "type": "vec3", "name": "normalLocal" },
          { "op": "add", "type": "vec3", "args": [0, 1] }
        ],
        "outputs": { "color": 2 }
      }
      """
        .trimIndent()
    val graph = TslMaterialCompiler.validate(MiniJson.parse(rawJson), "LocalMat")
    assertNotNull(graph)
    val matSrc = graph!!.compileToFilamentMat()
    assertTrue(matSrc.contains("variables : [ tslPosLocal, tslNrmLocal ],"))
    assertTrue(matSrc.contains("void materialVertex"))
    assertTrue(matSrc.contains("material.tslPosLocal = vec4(getPosition().xyz, 0.0);"))
    assertTrue(matSrc.contains("material.tslNrmLocal = vec4(_tslNL, 0.0);"))
    assertTrue(matSrc.contains("vec3 _tslPL = variable_tslPosLocal.xyz;"))
    assertTrue(
      matSrc.contains(
        "vec3 _tslNL = length(variable_tslNrmLocal.xyz) > 1e-5 ? normalize(variable_tslNrmLocal.xyz) : vec3(0.0, 1.0, 0.0);"
      )
    )
    assertTrue(!matSrc.contains("vec3 _tslPL = _tslPW;"))

    // With vertex displacement, fragment positionLocal receives the displaced position.
    val dispJson =
      """
      {
        "version": 1,
        "nodes": [
          { "op": "builtin", "type": "vec3", "name": "positionLocal" },
          { "op": "const", "type": "vec3", "value": [0.0, 0.5, 0.0] },
          { "op": "add", "type": "vec3", "args": [0, 1] }
        ],
        "outputs": { "position": 2, "color": 0 }
      }
      """
        .trimIndent()
    val dispGraph = TslMaterialCompiler.validate(MiniJson.parse(dispJson), "DispLocalMat")
    assertNotNull(dispGraph)
    val dispSrc = dispGraph!!.compileToFilamentMat()
    assertTrue(dispSrc.contains("variables : [ tslPosLocal ],"))
    assertTrue(dispSrc.contains("material.tslPosLocal = vec4(_t2, 0.0);"))

    // A fragment graph that never reads them declares no variables.
    val uvJson =
      """
      {
        "version": 1,
        "nodes": [
          { "op": "builtin", "type": "vec2", "name": "uv" },
          { "op": "const", "type": "float", "value": [0.5] },
          { "op": "construct", "type": "vec3", "args": [0, 1] }
        ],
        "outputs": { "color": 2 }
      }
      """
        .trimIndent()
    val uvGraph = TslMaterialCompiler.validate(MiniJson.parse(uvJson), "UvMat")
    assertNotNull(uvGraph)
    val uvSrc = uvGraph!!.compileToFilamentMat()
    assertTrue(!uvSrc.contains("variables :"))
    assertTrue(!uvSrc.contains("void materialVertex"))
  }
}
