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

import Foundation

/// Default entry capacity for the model byte LRU (`<model-viewer>` `modelCacheSize = 5`).
public let defaultModelCacheSize: Int = 5
/// Default total byte budget for cached model bytes (128 MiB).
public let defaultModelCacheBytes: Int = 128 * 1024 * 1024
/// Default entry capacity for URL-keyed environment / skybox LRU caches.
public let defaultEnvironmentCacheSize: Int = 4
/// Default total byte budget for decoded HDR/UltraHDR environment payloads (64 MiB).
public let defaultEnvironmentCacheBytes: Int = 64 * 1024 * 1024

/// Thread-safe entry- and byte-bounded LRU cache with pin-aware eviction,
/// monotonic `generation` stamping, and disposal callbacks invoked outside the lock.
///
/// Mirrors Web (`resource-lru-cache.ts`), Android (`ResourceLruCache.kt`), and
/// Rust (`compiler/src/resource_cache.rs`).
public final class BoundedLruCache<Value>: @unchecked Sendable {
  private struct Entry {
    var value: Value
    var bytes: Int
  }

  private let lock = NSLock()
  private var entries: [String: Entry] = [:]
  private var lruOrder: [String] = []
  private var cap: Int
  private let maxBytesLimit: Int
  private var curBytes: Int = 0
  private var gen: UInt64 = 0
  private let onEvict: ((String, Value) -> Void)?

  public init(
    maxEntries: Int,
    maxBytes: Int,
    onEvict: ((String, Value) -> Void)? = nil
  ) {
    self.cap = Swift.max(0, maxEntries)
    self.maxBytesLimit = Swift.max(0, maxBytes)
    self.onEvict = onEvict
  }

  public var maxEntries: Int {
    lock.lock()
    defer { lock.unlock() }
    return cap
  }

  public var maxBytes: Int { maxBytesLimit }

  public var count: Int {
    lock.lock()
    defer { lock.unlock() }
    return entries.count
  }

  public var totalBytes: Int {
    lock.lock()
    defer { lock.unlock() }
    return curBytes
  }

  public var generation: UInt64 {
    lock.lock()
    defer { lock.unlock() }
    return gen
  }

  /// Looks up `key` and refreshes its LRU recency on hit.
  public func get(_ key: String) -> Value? {
    lock.lock()
    defer { lock.unlock() }
    guard let entry = entries[key] else { return nil }
    if let idx = lruOrder.firstIndex(of: key) {
      lruOrder.remove(at: idx)
    }
    lruOrder.append(key)
    return entry.value
  }

  /// Inserts `(key, value)` accounting for `bytes`. Returns `true` if stored.
  /// Oversized entries (`bytes > maxBytes`) or disabled caches (`maxEntries == 0`)
  /// return `false` without evicting unrelated warm entries.
  @discardableResult
  public func set(
    _ key: String,
    value: Value,
    bytes: Int,
    isPinned: (String, Value) -> Bool = { _, _ in false }
  ) -> Bool {
    var dropped: [(key: String, value: Value)] = []
    let stored: Bool
    lock.lock()
    if let prev = entries.removeValue(forKey: key) {
      curBytes = Swift.max(0, curBytes - prev.bytes)
      if let idx = lruOrder.firstIndex(of: key) { lruOrder.remove(at: idx) }
      let sameRef =
        (type(of: prev.value) is AnyClass) && ((prev.value as AnyObject) === (value as AnyObject))
      if !sameRef { dropped.append((key: key, value: prev.value)) }
    }
    if cap <= 0 || bytes < 0 || bytes > maxBytesLimit {
      stored = false
    } else {
      let byteHeadroom = maxBytesLimit - bytes
      evictLocked(entryCap: cap - 1, byteCap: byteHeadroom, isPinned: isPinned, dropped: &dropped)
      if (entries.count >= cap || curBytes > byteHeadroom) && !isPinned(key, value) {
        stored = false
      } else {
        let (sum, overflow) = curBytes.addingReportingOverflow(bytes)
        if overflow {
          stored = false
        } else {
          entries[key] = Entry(value: value, bytes: bytes)
          lruOrder.append(key)
          curBytes = sum
          stored = true
        }
      }
    }
    lock.unlock()
    if let cb = onEvict {
      for item in dropped { cb(item.key, item.value) }
    }
    return stored
  }

  /// Dynamically adjusts `maxEntries` (`0` disables caching and clears non-pinned entries).
  public func setMaxEntries(
    _ next: Int,
    isPinned: (String, Value) -> Bool = { _, _ in false }
  ) {
    let clamped = Swift.max(0, next)
    var dropped: [(key: String, value: Value)] = []
    lock.lock()
    cap = clamped
    if clamped == 0 {
      gen &+= 1
      clearLocked(isPinned: isPinned, dropped: &dropped)
    } else {
      evictLocked(entryCap: cap, byteCap: maxBytesLimit, isPinned: isPinned, dropped: &dropped)
    }
    lock.unlock()
    if let cb = onEvict {
      for item in dropped { cb(item.key, item.value) }
    }
  }

  /// Removes `key` and increments `generation`.
  @discardableResult
  public func delete(_ key: String) -> Bool {
    var removed: Value? = nil
    lock.lock()
    gen &+= 1
    if let prev = entries.removeValue(forKey: key) {
      curBytes = Swift.max(0, curBytes - prev.bytes)
      if let idx = lruOrder.firstIndex(of: key) { lruOrder.remove(at: idx) }
      removed = prev.value
    }
    lock.unlock()
    if let v = removed { onEvict?(key, v) }
    return removed != nil
  }

  /// Evicts oldest non-pinned entries until `totalBytes <= targetBytes`.
  public func trimToBytes(
    _ targetBytes: Int,
    isPinned: (String, Value) -> Bool = { _, _ in false }
  ) {
    var dropped: [(key: String, value: Value)] = []
    lock.lock()
    evictLocked(
      entryCap: cap, byteCap: Swift.max(0, targetBytes), isPinned: isPinned, dropped: &dropped
    )
    lock.unlock()
    if let cb = onEvict {
      for item in dropped { cb(item.key, item.value) }
    }
  }

  /// Clears all non-pinned entries and increments `generation`.
  public func clear(isPinned: (String, Value) -> Bool = { _, _ in false }) {
    var dropped: [(key: String, value: Value)] = []
    lock.lock()
    gen &+= 1
    clearLocked(isPinned: isPinned, dropped: &dropped)
    lock.unlock()
    if let cb = onEvict {
      for item in dropped { cb(item.key, item.value) }
    }
  }

  private func clearLocked(
    isPinned: (String, Value) -> Bool,
    dropped: inout [(key: String, value: Value)]
  ) {
    var kept: [String] = []
    for k in lruOrder {
      guard let e = entries[k] else { continue }
      if isPinned(k, e.value) {
        kept.append(k)
      } else {
        entries.removeValue(forKey: k)
        curBytes = Swift.max(0, curBytes - e.bytes)
        dropped.append((key: k, value: e.value))
      }
    }
    lruOrder = kept
    if entries.isEmpty { curBytes = 0 }
  }

  private func evictLocked(
    entryCap: Int,
    byteCap: Int,
    isPinned: (String, Value) -> Bool,
    dropped: inout [(key: String, value: Value)]
  ) {
    var i = 0
    while (entries.count > entryCap || curBytes > byteCap) && i < lruOrder.count {
      let k = lruOrder[i]
      guard let e = entries[k] else {
        lruOrder.remove(at: i)
        continue
      }
      if isPinned(k, e.value) {
        i += 1
        continue
      }
      lruOrder.remove(at: i)
      entries.removeValue(forKey: k)
      curBytes = Swift.max(0, curBytes - e.bytes)
      dropped.append((key: k, value: e.value))
    }
  }
}

/// Shared URL-keyed model byte (`modelCacheSize = 5`, 128 MiB) and environment/skybox
/// payload (`4`, 64 MiB) LRU caches for `ThreeLiveRuntime` / RealityKit sessions.
public final class ThreeLiveResourceCaches: @unchecked Sendable {
  public static let shared = ThreeLiveResourceCaches()

  public let modelCache: BoundedLruCache<Data>
  public let environmentCache: BoundedLruCache<Data>

  public init(
    modelCacheSize: Int = defaultModelCacheSize,
    modelCacheBytes: Int = defaultModelCacheBytes,
    environmentCacheSize: Int = defaultEnvironmentCacheSize,
    environmentCacheBytes: Int = defaultEnvironmentCacheBytes
  ) {
    self.modelCache = BoundedLruCache<Data>(maxEntries: modelCacheSize, maxBytes: modelCacheBytes)
    self.environmentCache = BoundedLruCache<Data>(
      maxEntries: environmentCacheSize, maxBytes: environmentCacheBytes
    )
  }

  /// Namespaces a trimmed URL by credentials mode (`"\(credentials)\0\(url)"`).
  public static func canonicalCacheKey(url: String, credentials: String = "same-origin") -> String {
    let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
    let low = trimmed.lowercased()
    if low.hasPrefix("data:") || low.hasPrefix("blob:") {
      return "\(credentials)\0\(trimmed)"
    }
    let resolved: String
    if let parsed = URL(string: trimmed) {
      let scheme = parsed.scheme?.lowercased()
      resolved =
        (scheme == "http" || scheme == "https" || scheme == "file")
        ? parsed.standardized.absoluteString
        : parsed.absoluteString
    } else {
      resolved = trimmed
    }
    return "\(credentials)\0\(resolved)"
  }

  public var modelCacheSize: Int {
    get { modelCache.maxEntries }
    set { modelCache.setMaxEntries(newValue) }
  }

  public func clearModelCache() {
    modelCache.clear()
  }

  public func clearEnvironmentCache() {
    environmentCache.clear()
  }

  /// Clears both caches on iOS memory pressure warnings.
  public func trimMemory() {
    modelCache.clear()
    environmentCache.clear()
  }
}
