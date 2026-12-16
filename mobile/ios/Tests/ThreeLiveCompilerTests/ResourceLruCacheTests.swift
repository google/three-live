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
import XCTest
@testable import ThreeLiveRuntime

final class ResourceLruCacheTests: XCTestCase {
  func testBoundedLruEvictionRefreshPinningAndDisposal() {
    var evicted: [String] = []
    let cache = BoundedLruCache<Data>(maxEntries: 3, maxBytes: 10) { key, _ in
      evicted.append(key)
    }
    XCTAssertTrue(cache.set("a", value: Data(repeating: 1, count: 4), bytes: 4))
    XCTAssertTrue(cache.set("b", value: Data(repeating: 2, count: 4), bytes: 4))
    // Refresh "a" so "b" is LRU.
    XCTAssertEqual(cache.get("a")?.first, 1)
    // Exceeds byte budget (12 > 10) -> evicts "b".
    XCTAssertTrue(cache.set("c", value: Data(repeating: 3, count: 4), bytes: 4))
    XCTAssertEqual(evicted, ["b"])
    XCTAssertEqual(cache.totalBytes, 8)

    // Oversized item is skipped without evicting warm entries.
    XCTAssertFalse(cache.set("huge", value: Data(repeating: 9, count: 11), bytes: 11))
    XCTAssertEqual(cache.count, 2)

    // Pinned LRU item is preserved across shrink; unpinned insert when full does not fire onEvict.
    XCTAssertTrue(cache.set("d", value: Data(repeating: 4, count: 2), bytes: 2))
    cache.setMaxEntries(1) { key, _ in key == "a" }
    XCTAssertNotNil(cache.get("a"))
    XCTAssertEqual(cache.count, 1)
    let evBefore = evicted.count
    XCTAssertFalse(cache.set("unpinned", value: Data([7]), bytes: 1) { key, _ in key == "a" })
    XCTAssertEqual(evicted.count, evBefore)

    // Setting maxEntries to 0 disables & clears and bumps generation.
    let g0 = cache.generation
    cache.setMaxEntries(0)
    XCTAssertGreaterThan(cache.generation, g0)
    XCTAssertEqual(cache.count, 0)
    XCTAssertFalse(cache.set("e", value: Data([5]), bytes: 1))

    // Same-instance reference replace must NOT invoke onEvict; Int.max byte cap must not trap.
    final class Box {}
    var refEvicted = 0
    let refCache = BoundedLruCache<Box>(maxEntries: 2, maxBytes: Int.max) { _, _ in
      refEvicted += 1
    }
    let b1 = Box()
    XCTAssertTrue(refCache.set("r1", value: b1, bytes: Int.max - 5))
    XCTAssertTrue(refCache.set("r1", value: b1, bytes: Int.max - 5))
    XCTAssertEqual(refEvicted, 0)
    XCTAssertTrue(refCache.set("r2", value: Box(), bytes: 10))
    XCTAssertEqual(refEvicted, 1)
    XCTAssertEqual(refCache.totalBytes, 10)
  }

  func testSharedResourceCachesDefaultsAndTrimMemory() {
    let caches = ThreeLiveResourceCaches()
    XCTAssertEqual(caches.modelCacheSize, 5)
    XCTAssertEqual(caches.modelCache.maxBytes, 128 * 1024 * 1024)
    XCTAssertEqual(caches.environmentCache.maxEntries, 4)
    XCTAssertEqual(caches.environmentCache.maxBytes, 64 * 1024 * 1024)
    let k1 = ThreeLiveResourceCaches.canonicalCacheKey(url: "https://example.com/a.glb", credentials: "same-origin")
    let k2 = ThreeLiveResourceCaches.canonicalCacheKey(url: "https://example.com/a.glb", credentials: "include")
    XCTAssertNotEqual(k1, k2)
    caches.modelCache.set(k1, value: Data([1, 2, 3]), bytes: 3)
    caches.environmentCache.set(k1, value: Data([4, 5]), bytes: 2)
    caches.trimMemory()
    XCTAssertEqual(caches.modelCache.count, 0)
    XCTAssertEqual(caches.environmentCache.count, 0)
  }
}
