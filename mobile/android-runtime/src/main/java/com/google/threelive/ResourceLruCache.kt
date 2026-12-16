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

import java.net.URI
import java.util.Locale
import kotlin.math.max

/**
 * Thread-safe entry- and byte-bounded LRU cache with pin-aware eviction, monotonic
 * [generation] stamping, and disposal callbacks invoked outside the lock.
 *
 * Mirrors Web (`resource-lru-cache.ts`), iOS (`ResourceLruCache.swift`), and
 * Rust (`compiler/src/resource_cache.rs`).
 */
class BoundedLruCache<V>
@JvmOverloads
constructor(
  maxEntries: Int,
  maxBytes: Long,
  private val onEvict: ((String, V) -> Unit)? = null,
) {
  private class Entry<V>(val value: V, val bytes: Long)

  private val lock = Any()
  private val entries = LinkedHashMap<String, Entry<V>>(16, 0.75f, true)
  private var cap: Int = max(0, maxEntries)
  val maxBytes: Long = max(0L, maxBytes)
  private var curBytes: Long = 0L
  private var gen: Long = 0L

  val maxEntries: Int
    get() = synchronized(lock) { cap }

  val size: Int
    get() = synchronized(lock) { entries.size }

  val totalBytes: Long
    get() = synchronized(lock) { curBytes }

  val generation: Long
    get() = synchronized(lock) { gen }

  /** Looks up [key] and promotes it to most-recently-used on hit. */
  fun get(key: String): V? = synchronized(lock) { entries[key]?.value }

  /**
   * Inserts `(key, value)` accounting for [bytes]. Returns `true` if stored.
   * Oversized entries (`bytes > maxBytes`) or disabled caches (`maxEntries == 0`)
   * return `false` without evicting unrelated warm entries.
   */
  @JvmOverloads
  fun set(
    key: String,
    value: V,
    bytes: Long,
    isPinned: ((String, V) -> Boolean)? = null,
  ): Boolean {
    val dropped = ArrayList<Pair<String, V>>()
    val stored: Boolean
    synchronized(lock) {
      val prev = entries.remove(key)
      if (prev != null) {
        curBytes = max(0L, curBytes - prev.bytes)
        if (prev.value !== value) dropped.add(key to prev.value)
      }
      if (cap <= 0 || bytes < 0L || bytes > maxBytes) {
        stored = false
      } else {
        val byteHeadroom = maxBytes - bytes
        evictLocked(cap - 1, byteHeadroom, isPinned, dropped)
        if (
          ((entries.size >= cap || curBytes > byteHeadroom) &&
            (isPinned == null || !isPinned(key, value))) ||
            bytes > Long.MAX_VALUE - curBytes
        ) {
          stored = false
        } else {
          entries[key] = Entry(value, bytes)
          curBytes += bytes
          stored = true
        }
      }
    }
    notifyDropped(dropped)
    return stored
  }

  /** Dynamically updates [maxEntries] (`0` disables caching and clears non-pinned entries). */
  @JvmOverloads
  fun setMaxEntries(next: Int, isPinned: ((String, V) -> Boolean)? = null) {
    val clamped = max(0, next)
    val dropped = ArrayList<Pair<String, V>>()
    synchronized(lock) {
      cap = clamped
      if (clamped == 0) {
        gen += 1L
        clearLocked(isPinned, dropped)
      } else {
        evictLocked(cap, maxBytes, isPinned, dropped)
      }
    }
    notifyDropped(dropped)
  }

  /** Removes [key] and increments [generation]. */
  fun delete(key: String): Boolean {
    val removed: Entry<V>?
    synchronized(lock) {
      gen += 1L
      removed = entries.remove(key)
      if (removed != null) curBytes = max(0L, curBytes - removed.bytes)
    }
    if (removed != null) notifyDropped(listOf(key to removed.value))
    return removed != null
  }

  /** Evicts oldest non-pinned entries until `totalBytes <= targetBytes`. */
  @JvmOverloads
  fun trimToBytes(targetBytes: Long, isPinned: ((String, V) -> Boolean)? = null) {
    val dropped = ArrayList<Pair<String, V>>()
    synchronized(lock) {
      evictLocked(cap, max(0L, targetBytes), isPinned, dropped)
    }
    notifyDropped(dropped)
  }

  /** Clears all non-pinned entries and increments [generation]. */
  @JvmOverloads
  fun clear(isPinned: ((String, V) -> Boolean)? = null) {
    val dropped = ArrayList<Pair<String, V>>()
    synchronized(lock) {
      gen += 1L
      clearLocked(isPinned, dropped)
    }
    notifyDropped(dropped)
  }

  private fun clearLocked(
    isPinned: ((String, V) -> Boolean)?,
    dropped: MutableList<Pair<String, V>>,
  ) {
    val it = entries.entries.iterator()
    while (it.hasNext()) {
      val e = it.next()
      if (isPinned != null && isPinned(e.key, e.value.value)) continue
      curBytes = max(0L, curBytes - e.value.bytes)
      dropped.add(e.key to e.value.value)
      it.remove()
    }
    if (entries.isEmpty()) curBytes = 0L
  }

  private fun evictLocked(
    entryCap: Int,
    byteCap: Long,
    isPinned: ((String, V) -> Boolean)?,
    dropped: MutableList<Pair<String, V>>,
  ) {
    val it = entries.entries.iterator()
    while ((entries.size > entryCap || curBytes > byteCap) && it.hasNext()) {
      val e = it.next()
      if (isPinned != null && isPinned(e.key, e.value.value)) continue
      curBytes = max(0L, curBytes - e.value.bytes)
      dropped.add(e.key to e.value.value)
      it.remove()
    }
  }

  private fun notifyDropped(dropped: List<Pair<String, V>>) {
    val cb = onEvict ?: return
    for ((k, v) in dropped) {
      try {
        cb(k, v)
      } catch (_: Throwable) {
        // Never allow one callback failure to skip remaining disposals.
      }
    }
  }
}

/**
 * Shared URL-keyed model byte (`modelCacheSize = 5`, 128 MiB) and environment/skybox
 * payload (`4`, 64 MiB) LRU caches with defensive byte-array copies for Android/Filament hosts.
 */
class ThreeLiveResourceCaches
@JvmOverloads
constructor(
  modelCacheSize: Int = DEFAULT_MODEL_CACHE_SIZE,
  modelCacheBytes: Long = DEFAULT_MODEL_CACHE_BYTES,
  environmentCacheSize: Int = DEFAULT_ENV_CACHE_SIZE,
  environmentCacheBytes: Long = DEFAULT_ENV_CACHE_BYTES,
) {
  val modelCache = BoundedLruCache<ByteArray>(modelCacheSize, modelCacheBytes)
  val environmentCache = BoundedLruCache<ByteArray>(environmentCacheSize, environmentCacheBytes)

  var modelCacheSize: Int
    get() = modelCache.maxEntries
    set(value) {
      modelCache.setMaxEntries(value)
    }

  @JvmOverloads
  fun getModelBytes(url: String, credentials: String = "same-origin"): ByteArray? =
    modelCache.get(canonicalCacheKey(url, credentials))?.copyOf()

  @JvmOverloads
  fun putModelBytes(url: String, bytes: ByteArray, credentials: String = "same-origin"): Boolean {
    val key = canonicalCacheKey(url, credentials)
    val len = bytes.size.toLong()
    if (modelCache.maxEntries <= 0 || len > modelCache.maxBytes) {
      return modelCache.set(key, bytes, len)
    }
    return modelCache.set(key, bytes.copyOf(), len)
  }

  @JvmOverloads
  fun getEnvironmentBytes(url: String, credentials: String = "same-origin"): ByteArray? =
    environmentCache.get(canonicalCacheKey(url, credentials))?.copyOf()

  @JvmOverloads
  fun putEnvironmentBytes(
    url: String,
    bytes: ByteArray,
    credentials: String = "same-origin",
  ): Boolean {
    val key = canonicalCacheKey(url, credentials)
    val len = bytes.size.toLong()
    if (environmentCache.maxEntries <= 0 || len > environmentCache.maxBytes) {
      return environmentCache.set(key, bytes, len)
    }
    return environmentCache.set(key, bytes.copyOf(), len)
  }

  fun clearModelCache() = modelCache.clear()

  fun clearEnvironmentCache() = environmentCache.clear()

  /** Clears both caches in response to `ComponentCallbacks2.onTrimMemory`. */
  fun trimMemory() {
    modelCache.clear()
    environmentCache.clear()
  }

  companion object {
    const val DEFAULT_MODEL_CACHE_SIZE = 5
    const val DEFAULT_MODEL_CACHE_BYTES = 128L * 1024L * 1024L
    const val DEFAULT_ENV_CACHE_SIZE = 4
    const val DEFAULT_ENV_CACHE_BYTES = 64L * 1024L * 1024L

    @JvmField val shared = ThreeLiveResourceCaches()

    @JvmStatic
    @JvmOverloads
    fun canonicalCacheKey(url: String, credentials: String = "same-origin"): String {
      val trimmed = url.trim()
      val low = trimmed.lowercase(Locale.ROOT)
      if (low.startsWith("data:") || low.startsWith("blob:")) {
        return "$credentials\u0000$trimmed"
      }
      val resolved =
        try {
          URI(trimmed).normalize().toString()
        } catch (_: Exception) {
          trimmed
        }
      return "$credentials\u0000$resolved"
    }
  }
}
