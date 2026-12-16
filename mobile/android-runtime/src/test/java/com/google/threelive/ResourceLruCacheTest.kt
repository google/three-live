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

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ResourceLruCacheTest {
  @Test
  fun boundedLruEvictionRefreshPinningAndDisposal() {
    val evicted = ArrayList<String>()
    val cache = BoundedLruCache<ByteArray>(3, 10L) { k, _ -> evicted.add(k) }
    assertTrue(cache.set("a", byteArrayOf(1, 1, 1, 1), 4L))
    assertTrue(cache.set("b", byteArrayOf(2, 2, 2, 2), 4L))
    assertEquals(1.toByte(), cache.get("a")!![0])
    assertTrue(cache.set("c", byteArrayOf(3, 3, 3, 3), 4L))
    assertEquals(listOf("b"), evicted)
    assertEquals(8L, cache.totalBytes)

    // Oversized item rejected without evicting warm entries.
    assertFalse(cache.set("huge", ByteArray(11), 11L))
    assertEquals(2, cache.size)

    // Pinned LRU item spared during shrink; unpinned insert when full returns false without onEvict.
    assertTrue(cache.set("d", byteArrayOf(4, 4), 2L))
    cache.setMaxEntries(1) { k, _ -> k == "a" }
    assertNotNull(cache.get("a"))
    assertEquals(1, cache.size)
    val evBefore = evicted.size
    assertFalse(cache.set("unpinned", byteArrayOf(7), 1L) { k, _ -> k == "a" })
    assertEquals(evBefore, evicted.size)

    // Setting maxEntries to 0 disables, clears, and bumps generation.
    val g0 = cache.generation
    cache.setMaxEntries(0)
    assertTrue(cache.generation > g0)
    assertEquals(0, cache.size)
    assertFalse(cache.set("e", byteArrayOf(5), 1L))

    // Long.MAX_VALUE byte cap must evict without signed overflow, and throwing onEvict must not skip others.
    val disposed = ArrayList<String>()
    val big = BoundedLruCache<Int>(4, Long.MAX_VALUE) { k, _ ->
      disposed.add(k)
      if (k == "x") throw RuntimeException("boom")
    }
    assertTrue(big.set("x", 1, Long.MAX_VALUE - 5L))
    assertTrue(big.set("y", 2, 10L))
    assertEquals(10L, big.totalBytes)
    assertTrue(big.set("z", 3, 10L))
    big.clear()
    assertEquals(listOf("x", "y", "z"), disposed)
    assertEquals(0L, big.totalBytes)
  }

  @Test
  fun resourceCachesDefaultsDefensiveCopiesAndTrimMemory() {
    val caches = ThreeLiveResourceCaches()
    assertEquals(5, caches.modelCacheSize)
    assertEquals(128L * 1024L * 1024L, caches.modelCache.maxBytes)
    assertEquals(4, caches.environmentCache.maxEntries)
    assertEquals(64L * 1024L * 1024L, caches.environmentCache.maxBytes)
    assertNotEquals(
      ThreeLiveResourceCaches.canonicalCacheKey("https://example.com/a.glb", "same-origin"),
      ThreeLiveResourceCaches.canonicalCacheKey("https://example.com/a.glb", "include"),
    )

    val src = byteArrayOf(10, 20, 30)
    assertTrue(caches.putModelBytes("https://example.com/a.glb", src))
    src[0] = 99
    val got = caches.getModelBytes("https://example.com/a.glb")!!
    assertArrayEquals(byteArrayOf(10, 20, 30), got)
    got[1] = 88
    assertArrayEquals(byteArrayOf(10, 20, 30), caches.getModelBytes("https://example.com/a.glb"))

    assertTrue(caches.putEnvironmentBytes("https://example.com/s.hdr", byteArrayOf(4, 5)))
    caches.trimMemory()
    assertEquals(0, caches.modelCache.size)
    assertEquals(0, caches.environmentCache.size)
  }
}
