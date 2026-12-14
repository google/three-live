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

import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ThreeCompilerBackendTest {

  private class FakeHostBackend : ThreeCompilerBackend {
    val calls = mutableListOf<String>()

    override suspend fun compileToGlb(script: String): ByteArray {
      calls.add("glb:$script")
      return byteArrayOf(0x67, 0x6C, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0)
    }

    override suspend fun compileToUsdz(script: String): ByteArray {
      calls.add("usdz:$script")
      return byteArrayOf(0x50, 0x4B, 0x03, 0x04)
    }

    override suspend fun glbToUsdz(glbBytes: ByteArray): ByteArray {
      calls.add("glbToUsdz:${glbBytes.size}")
      return byteArrayOf(0x50, 0x4B, 0x03, 0x04, glbBytes.size.toByte())
    }

    override suspend fun aiCall(requestJson: String, usesEngine: Boolean): String {
      calls.add("ai:$usesEngine:$requestJson")
      return """{"ok":true,"usesEngine":$usesEngine}"""
    }
  }

  @After
  fun tearDown() {
    ThreeCompiler.setBackend(null)
  }

  @Test
  fun customBackendHandlesGlbUsdzAndAiWithoutNativeLibrary() = runBlocking {
    val backend = FakeHostBackend()
    ThreeCompiler.setBackend(backend)
    assertSame(backend, ThreeCompiler.getBackend())

    ThreeCompiler.compile("const m = 1;").use { glbBuf ->
      assertTrue("GlbBuffer.byteBuffer must be direct for Filament", glbBuf.byteBuffer.isDirect)
      assertEquals(12, glbBuf.size)
      val bytes = glbBuf.toByteArray()
      assertEquals('g'.code.toByte(), bytes[0])
      assertEquals('l'.code.toByte(), bytes[1])
      assertEquals('T'.code.toByte(), bytes[2])
      assertEquals('F'.code.toByte(), bytes[3])
    }

    val glbBytes = ThreeCompiler.compileToBytes("const m = 2;")
    assertEquals(12, glbBytes.size)

    val usdzBytes = ThreeCompiler.compileToUsdz("const m = 3;")
    assertArrayEquals(byteArrayOf(0x50, 0x4B, 0x03, 0x04), usdzBytes)

    val converted = ThreeCompiler.glbToUsdz(glbBytes)
    assertArrayEquals(byteArrayOf(0x50, 0x4B, 0x03, 0x04, 12), converted)

    val aiEngine = ThreeCompiler.aiCall("""{"op":"validate"}""")
    assertEquals("""{"ok":true,"usesEngine":true}""", aiEngine)

    val aiPure = ThreeCompiler.aiCallPure("""{"op":"describe"}""")
    assertEquals("""{"ok":true,"usesEngine":false}""", aiPure)

    assertEquals(
      listOf(
        "glb:const m = 1;",
        "glb:const m = 2;",
        "usdz:const m = 3;",
        "glbToUsdz:12",
        """ai:true:{"op":"validate"}""",
        """ai:false:{"op":"describe"}""",
      ),
      backend.calls,
    )
  }

  @Test
  fun capabilitiesBlockScriptCompilationBeforeReachingCustomBackend() = runBlocking {
    val backend = FakeHostBackend()
    ThreeCompiler.setBackend(backend)
    val noScripts = ThreeLiveCapabilities(scripts = false)
    val deniedFeatures = mutableListOf<String>()

    for (op in
      listOf<suspend () -> Any>(
        { ThreeCompiler.compile("1+1", noScripts) { deniedFeatures.add(it.feature) } },
        { ThreeCompiler.compileToBytes("1+1", noScripts) { deniedFeatures.add(it.feature) } },
        { ThreeCompiler.compileToUsdz("1+1", noScripts) { deniedFeatures.add(it.feature) } },
      )) {
      try {
        op()
        fail("Expected ThreeCompilerException when scripts capability is disabled")
      } catch (e: ThreeCompilerException) {
        assertTrue(e.message?.contains("scripts") == true)
      }
    }

    assertEquals(listOf("compile", "compile", "compile"), deniedFeatures)
    assertTrue("Backend must never be invoked when capability check fails", backend.calls.isEmpty())
  }

  @Test
  fun clearingCustomBackendInPureRuntimeReportsActionableConfigurationError() = runBlocking {
    ThreeCompiler.setBackend(null)
    try {
      ThreeCompiler.compileToBytes("scene.add(new THREE.Mesh());")
      fail("Expected ThreeCompilerException without backend or native lib")
    } catch (e: ThreeCompilerException) {
      assertTrue(
        "Expected actionable error naming libthree_live_compiler: ${e.message}",
        e.message?.contains("libthree_live_compiler") == true,
      )
    }
  }

  @Test
  fun pluggableCompilerExtensionRegistryValidatesForwardsAndSyncsOnBackendSwap() {
    class RecordingExtBackend : ThreeCompilerBackend {
      val registered = mutableListOf<CompilerExtension>()
      val unregistered = mutableListOf<String>()
      var clearedCount = 0
      val defaultKitsHistory = mutableListOf<Boolean>()
      val observedInCallback = mutableListOf<List<CompilerExtension>>()
      var rejectNext = false

      override suspend fun compileToGlb(script: String) = ByteArray(0)
      override suspend fun compileToUsdz(script: String) = ByteArray(0)
      override suspend fun glbToUsdz(glbBytes: ByteArray) = ByteArray(0)
      override suspend fun aiCall(requestJson: String, usesEngine: Boolean) = "{}"
      override fun registerExtension(extension: CompilerExtension) {
        observedInCallback.add(ThreeCompiler.getRegisteredExtensions())
        if (rejectNext) {
          rejectNext = false
          throw ThreeCompilerException("rejected by backend")
        }
        registered.add(extension)
      }
      override fun unregisterExtension(name: String): Boolean {
        unregistered.add(name)
        return true
      }
      override fun clearExtensions() { clearedCount++ }
      override fun setDefaultKitsEnabled(enabled: Boolean) { defaultKitsHistory.add(enabled) }
    }

    try {
      val b1 = RecordingExtBackend()
      ThreeCompiler.setBackend(b1)
      assertTrue(ThreeCompiler.isDefaultKitsEnabled())

      // Validation errors
      for ((badName, badScript) in listOf(
        "   " to "1;",
        "bad\u0000name" to "1;",
        "a".repeat(129) to "1;",
        "ok" to "   ",
        "ok" to "var s = '\u0000';",
      )) {
        try {
          ThreeCompiler.registerExtension(badName, badScript)
          fail("Expected validation failure for name='$badName'")
        } catch (_: ThreeCompilerException) {}
      }
      assertTrue(b1.registered.isEmpty())

      // Trim (including Unicode whitespace) & replace-in-place; callback sees committed entry
      ThreeCompiler.registerExtension("\u00A0acme ", "/* v1 */")
      ThreeCompiler.registerExtension("acme", "/* v2 */")
      assertEquals(listOf(CompilerExtension("acme", "/* v2 */")), ThreeCompiler.getRegisteredExtensions())
      assertEquals(listOf(CompilerExtension("acme", "/* v2 */")), b1.observedInCallback.last())

      // Rollback when backend rejects registration
      b1.rejectNext = true
      try {
        ThreeCompiler.registerExtension("failing", "1;")
        fail("Expected backend rejection")
      } catch (_: ThreeCompilerException) {}
      assertEquals(1, ThreeCompiler.getRegisteredExtensions().size)

      // Toggle default kits and verify setBackend clears then replays state onto new backend
      ThreeCompiler.setDefaultKitsEnabled(false)
      assertFalse(ThreeCompiler.isDefaultKitsEnabled())
      val b2 = RecordingExtBackend()
      ThreeCompiler.setBackend(b2)
      assertEquals(1, b2.clearedCount)
      assertEquals(listOf(false), b2.defaultKitsHistory)
      assertEquals(listOf(CompilerExtension("acme", "/* v2 */")), b2.registered)

      // Enforce max extension count (64) while allowing in-place replacement at limit
      ThreeCompiler.clearExtensions()
      assertEquals(2, b2.clearedCount)
      // Resetting back to defaults still syncs clear + defaultKits=true onto next backend
      ThreeCompiler.setDefaultKitsEnabled(true)
      val b3 = RecordingExtBackend()
      ThreeCompiler.setBackend(b3)
      assertEquals(1, b3.clearedCount)
      assertEquals(listOf(true), b3.defaultKitsHistory)
      assertTrue(b3.registered.isEmpty())
      for (i in 0 until ThreeCompiler.MAX_EXTENSIONS) {
        ThreeCompiler.registerExtension("ext-$i", "/* $i */")
      }
      ThreeCompiler.registerExtension("ext-0", "/* replaced */")
      assertEquals(ThreeCompiler.MAX_EXTENSIONS, ThreeCompiler.getRegisteredExtensions().size)
      try {
        ThreeCompiler.registerExtension("ext-overflow", "/* x */")
        fail("Expected max extension cap failure")
      } catch (_: ThreeCompilerException) {}

      assertTrue(ThreeCompiler.unregisterExtension("ext-0"))
      assertEquals(ThreeCompiler.MAX_EXTENSIONS - 1, ThreeCompiler.getRegisteredExtensions().size)
    } finally {
      ThreeCompiler.clearExtensions()
      ThreeCompiler.setDefaultKitsEnabled(true)
      ThreeCompiler.setBackend(null)
    }
  }

  @Test
  fun compileTrustedForwardsLimitsProfileAndCustomBackendFailsClosed() = runBlocking {
    val seenProfiles = mutableListOf<CompilerLimitsProfile>()
    val trustedBackend = object : ThreeCompilerBackend {
      override suspend fun compileToGlb(script: String): ByteArray = byteArrayOf(0x67, 0x6C, 0x54, 0x46)
      override suspend fun compileTrustedToGlb(script: String, limits: CompilerLimitsProfile): ByteArray {
        seenProfiles.add(limits)
        return byteArrayOf(0x67, 0x6C, 0x54, 0x46)
      }
      override suspend fun compileToUsdz(script: String): ByteArray = byteArrayOf(0x50, 0x4B, 0x03, 0x04)
      override suspend fun compileTrustedToUsdz(script: String, limits: CompilerLimitsProfile): ByteArray {
        seenProfiles.add(limits)
        return byteArrayOf(0x50, 0x4B, 0x03, 0x04)
      }
      override suspend fun glbToUsdz(glbBytes: ByteArray): ByteArray = byteArrayOf(0x50, 0x4B, 0x03, 0x04)
      override suspend fun aiCall(requestJson: String, usesEngine: Boolean): String = "{}"
    }
    val strictOnlyBackend = object : ThreeCompilerBackend {
      override suspend fun compileToGlb(script: String): ByteArray = byteArrayOf(0x67, 0x6C, 0x54, 0x46)
      override suspend fun compileToUsdz(script: String): ByteArray = byteArrayOf(0x50, 0x4B, 0x03, 0x04)
      override suspend fun glbToUsdz(glbBytes: ByteArray): ByteArray = byteArrayOf(0x50, 0x4B, 0x03, 0x04)
      override suspend fun aiCall(requestJson: String, usesEngine: Boolean): String = "{}"
    }
    try {
      ThreeCompiler.setBackend(trustedBackend)
      val glb = ThreeCompiler.compileTrustedToBytes("scene.add(x);", CompilerLimitsProfile.WEB)
      assertEquals(4, glb.size)
      ThreeCompiler.compileTrusted("scene.add(x);", CompilerLimitsProfile.STUDIO).use { buf ->
        assertEquals(4, buf.size)
      }
      val usdz = ThreeCompiler.compileTrustedToUsdz("scene.add(x);", CompilerLimitsProfile.STRICT)
      assertEquals(4, usdz.size)
      assertEquals(
        listOf(CompilerLimitsProfile.WEB, CompilerLimitsProfile.STUDIO, CompilerLimitsProfile.STRICT),
        seenProfiles,
      )

      // Custom backend without trusted override delegates STRICT cleanly and fails closed on WEB/STUDIO
      ThreeCompiler.setBackend(strictOnlyBackend)
      assertEquals(4, ThreeCompiler.compileTrustedToBytes("scene.add(x);", CompilerLimitsProfile.STRICT).size)
      try {
        ThreeCompiler.compileTrustedToBytes("scene.add(x);", CompilerLimitsProfile.WEB)
        fail("Expected custom backend without trusted override to fail closed on WEB profile")
      } catch (_: ThreeCompilerException) {}
    } finally {
      ThreeCompiler.setBackend(null)
    }
  }
}
