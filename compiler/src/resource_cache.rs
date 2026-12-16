// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

//! Bounded LRU cache primitives for fetched model bytes and decoded environment
//! payloads — cross-platform parity with Web (`resource-lru-cache.ts`), iOS
//! (`ResourceLruCache.swift`), and Android (`ResourceLruCache.kt`).
//!
//! Single-shot CLI invocations exit immediately and do not retain state across
//! runs; persistent hosts (MCP servers, Node/Rust worker loops, embedded runtimes)
//! can reuse [`BoundedLruCache`] and [`ThreeLiveResourceCaches`] with identical
//! entry/byte caps, `0`-to-disable semantics, pinning, and generation stamping.

use std::collections::{HashMap, VecDeque};

/// Default entry capacity for the model byte LRU (`<model-viewer>` `modelCacheSize = 5`).
pub const DEFAULT_MODEL_CACHE_SIZE: usize = 5;
/// Default total byte budget for cached model bytes (128 MiB).
pub const DEFAULT_MODEL_CACHE_BYTES: usize = 128 * 1024 * 1024;
/// Default entry capacity for URL-keyed environment / skybox LRU caches.
pub const DEFAULT_ENV_CACHE_SIZE: usize = 4;
/// Default total byte budget for decoded HDR/UltraHDR environment payloads (64 MiB).
pub const DEFAULT_ENV_CACHE_BYTES: usize = 64 * 1024 * 1024;

/// Namespaces a trimmed resource URL by fetch credentials mode (`"${credentials}\0${url}"`).
pub fn canonical_cache_key(url: &str, credentials: &str) -> String {
    let trimmed = url.trim();
    let mut out = String::with_capacity(credentials.len() + 1 + trimmed.len());
    out.push_str(credentials);
    out.push('\0');
    out.push_str(trimmed);
    out
}

#[derive(Debug)]
struct CacheEntry<V> {
    value: V,
    bytes: usize,
    stamp: u64,
}

/// Entry- and byte-bounded LRU cache with pin-aware eviction and monotonic
/// `generation()` stamping so async loads started prior to `clear()` never
/// repopulate stale data.
#[derive(Debug)]
pub struct BoundedLruCache<V> {
    entries: HashMap<String, CacheEntry<V>>,
    /// Lazy recency queue of `(key, stamp)`; stale stamps are skipped on eviction.
    order: VecDeque<(String, u64)>,
    next_stamp: u64,
    max_entries: usize,
    max_bytes: usize,
    total_bytes: usize,
    generation: u64,
}

impl<V> BoundedLruCache<V> {
    /// Creates a new cache bounded by `max_entries` (`0` disables caching) and `max_bytes`.
    pub fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            next_stamp: 0,
            max_entries,
            max_bytes,
            total_bytes: 0,
            generation: 0,
        }
    }

    pub fn max_entries(&self) -> usize {
        self.max_entries
    }

    pub fn max_bytes(&self) -> usize {
        self.max_bytes
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    fn next_stamp(&mut self) -> u64 {
        self.next_stamp = self.next_stamp.wrapping_add(1);
        self.next_stamp
    }

    fn record_order(&mut self, key: String, stamp: u64) {
        self.order.push_back((key, stamp));
        if self.order.len() > self.entries.len().saturating_mul(4).saturating_add(32) {
            self.compact_order();
        }
    }

    fn compact_order(&mut self) {
        let entries = &self.entries;
        self.order.retain(|(k, s)| entries.get(k).is_some_and(|e| e.stamp == *s));
    }

    /// Looks up `key` and refreshes its LRU recency on hit.
    pub fn get(&mut self, key: &str) -> Option<&V> {
        if !self.entries.contains_key(key) {
            return None;
        }
        let stamp = self.next_stamp();
        if let Some(entry) = self.entries.get_mut(key) {
            entry.stamp = stamp;
        }
        self.record_order(key.to_owned(), stamp);
        self.entries.get(key).map(|e| &e.value)
    }

    /// Inserts `(key, value)` accounting for `bytes`, returning `(stored, evicted)`.
    /// Oversized entries (`bytes > max_bytes`) or disabled caches (`max_entries == 0`)
    /// return `(false, ...)` without evicting unrelated warm entries.
    pub fn insert_with_pin<P>(
        &mut self,
        key: impl Into<String>,
        value: V,
        bytes: usize,
        mut is_pinned: P,
    ) -> (bool, Vec<(String, V)>)
    where
        P: FnMut(&str, &V) -> bool,
    {
        let key = key.into();
        let mut evicted = Vec::new();
        if let Some(prev) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes);
            evicted.push((key.clone(), prev.value));
        }
        if self.max_entries == 0 || bytes > self.max_bytes {
            if self.entries.is_empty() {
                self.order.clear();
            }
            return (false, evicted);
        }
        let byte_headroom = self.max_bytes - bytes;
        self.evict_into(self.max_entries - 1, byte_headroom, &mut is_pinned, &mut evicted);
        if (self.entries.len() >= self.max_entries || self.total_bytes > byte_headroom)
            && !is_pinned(&key, &value)
        {
            return (false, evicted);
        }
        let Some(new_total) = self.total_bytes.checked_add(bytes) else {
            return (false, evicted);
        };
        let stamp = self.next_stamp();
        self.entries.insert(key.clone(), CacheEntry { value, bytes, stamp });
        self.total_bytes = new_total;
        self.record_order(key, stamp);
        (true, evicted)
    }

    /// Convenience insert without pinning.
    pub fn insert(
        &mut self,
        key: impl Into<String>,
        value: V,
        bytes: usize,
    ) -> (bool, Vec<(String, V)>) {
        self.insert_with_pin(key, value, bytes, |_, _| false)
    }

    /// Updates the entry cap (`0` disables & clears) and returns evicted entries.
    pub fn set_max_entries_with_pin<P>(&mut self, next: usize, is_pinned: P) -> Vec<(String, V)>
    where
        P: FnMut(&str, &V) -> bool,
    {
        self.max_entries = next;
        if next == 0 {
            return self.clear_with_pin(is_pinned);
        }
        let mut evicted = Vec::new();
        self.evict_into(self.max_entries, self.max_bytes, is_pinned, &mut evicted);
        evicted
    }

    pub fn set_max_entries(&mut self, next: usize) -> Vec<(String, V)> {
        self.set_max_entries_with_pin(next, |_, _| false)
    }

    /// Removes `key`, increments `generation`, and returns the removed value if present.
    pub fn remove(&mut self, key: &str) -> Option<V> {
        self.generation = self.generation.wrapping_add(1);
        let prev = self.entries.remove(key)?;
        self.total_bytes = self.total_bytes.saturating_sub(prev.bytes);
        if self.entries.is_empty() {
            self.order.clear();
            self.total_bytes = 0;
        }
        Some(prev.value)
    }

    /// Evicts oldest non-pinned entries until `total_bytes <= target_bytes` (memory pressure hook).
    pub fn trim_to_bytes_with_pin<P>(
        &mut self,
        target_bytes: usize,
        is_pinned: P,
    ) -> Vec<(String, V)>
    where
        P: FnMut(&str, &V) -> bool,
    {
        let mut evicted = Vec::new();
        self.evict_into(self.max_entries, target_bytes, is_pinned, &mut evicted);
        evicted
    }

    /// Clears all non-pinned entries, increments `generation`, and returns removed values.
    pub fn clear_with_pin<P>(&mut self, mut is_pinned: P) -> Vec<(String, V)>
    where
        P: FnMut(&str, &V) -> bool,
    {
        self.generation = self.generation.wrapping_add(1);
        let mut evicted = Vec::new();
        let keys: Vec<String> = self.entries.keys().cloned().collect();
        for k in keys {
            let keep = self.entries.get(&k).is_some_and(|e| is_pinned(&k, &e.value));
            if !keep {
                if let Some(e) = self.entries.remove(&k) {
                    self.total_bytes = self.total_bytes.saturating_sub(e.bytes);
                    evicted.push((k, e.value));
                }
            }
        }
        if self.entries.is_empty() {
            self.order.clear();
            self.total_bytes = 0;
        } else {
            self.compact_order();
        }
        evicted
    }

    pub fn clear(&mut self) -> Vec<(String, V)> {
        self.clear_with_pin(|_, _| false)
    }

    fn evict_into<P>(
        &mut self,
        entry_cap: usize,
        byte_cap: usize,
        mut is_pinned: P,
        out: &mut Vec<(String, V)>,
    ) where
        P: FnMut(&str, &V) -> bool,
    {
        if self.entries.len() <= entry_cap && self.total_bytes <= byte_cap {
            return;
        }
        let mut deferred = Vec::new();
        while (self.entries.len() > entry_cap || self.total_bytes > byte_cap)
            && !self.order.is_empty()
        {
            let Some((k, s)) = self.order.pop_front() else { break };
            let is_live = self.entries.get(&k).is_some_and(|e| e.stamp == s);
            if !is_live {
                continue;
            }
            if self.entries.get(&k).is_some_and(|e| is_pinned(&k, &e.value)) {
                deferred.push((k, s));
                continue;
            }
            if let Some(e) = self.entries.remove(&k) {
                self.total_bytes = self.total_bytes.saturating_sub(e.bytes);
                out.push((k, e.value));
            }
        }
        for item in deferred.into_iter().rev() {
            self.order.push_front(item);
        }
    }
}

/// Paired model-byte and environment-payload LRU caches matching Web/iOS/Android defaults.
#[derive(Debug)]
pub struct ThreeLiveResourceCaches {
    pub models: BoundedLruCache<Vec<u8>>,
    pub environments: BoundedLruCache<Vec<u8>>,
}

impl Default for ThreeLiveResourceCaches {
    fn default() -> Self {
        Self::new()
    }
}

impl ThreeLiveResourceCaches {
    pub fn new() -> Self {
        Self {
            models: BoundedLruCache::new(DEFAULT_MODEL_CACHE_SIZE, DEFAULT_MODEL_CACHE_BYTES),
            environments: BoundedLruCache::new(DEFAULT_ENV_CACHE_SIZE, DEFAULT_ENV_CACHE_BYTES),
        }
    }

    pub fn set_model_cache_size(&mut self, max_entries: usize) {
        self.models.set_max_entries(max_entries);
    }

    pub fn clear_model_cache(&mut self) {
        self.models.clear();
    }

    pub fn clear_environment_cache(&mut self) {
        self.environments.clear();
    }

    pub fn trim_memory(&mut self) {
        self.models.clear();
        self.environments.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lru_eviction_refresh_byte_cap_and_disable() {
        let mut c = BoundedLruCache::new(3, 10);
        assert!(c.insert("a", vec![1u8; 4], 4).0);
        assert!(c.insert("b", vec![2u8; 4], 4).0);
        // Touch "a" so "b" becomes LRU.
        assert_eq!(c.get("a").map(|v| v[0]), Some(1));
        // Inserting 4 bytes exceeds byte cap 10 -> evicts LRU "b", keeps "a".
        let (stored, ev) = c.insert("c", vec![3u8; 4], 4);
        assert!(stored);
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].0, "b");
        assert_eq!(c.total_bytes(), 8);

        // Oversized item (> max_bytes) is rejected without evicting warm entries.
        let (stored_big, ev_big) = c.insert("huge", vec![9u8; 11], 11);
        assert!(!stored_big && ev_big.is_empty());
        assert_eq!(c.len(), 2);

        // Pinned LRU entry is spared during eviction.
        let (stored_d, ev_d) = c.insert_with_pin("d", vec![4u8; 2], 2, |k, _| k == "a");
        assert!(stored_d && ev_d.is_empty());
        let ev_shrink = c.set_max_entries_with_pin(1, |k, _| k == "a");
        assert_eq!(ev_shrink.len(), 2);
        assert!(c.get("a").is_some());

        // Inserting unpinned entry when all existing entries are pinned returns (false, empty).
        let (stored_p, ev_p) = c.insert_with_pin("unpinned", vec![7u8], 1, |k, _| k == "a");
        assert!(!stored_p && ev_p.is_empty());
        assert_eq!(c.len(), 1);

        // Setting max_entries = 0 clears & disables future inserts and bumps generation.
        let g0 = c.generation();
        let ev_zero = c.set_max_entries(0);
        assert_eq!(ev_zero.len(), 1);
        assert!(c.generation() > g0);
        assert!(!c.insert("e", vec![5u8], 1).0);
        assert!(c.is_empty());
    }

    #[test]
    fn order_compaction_and_max_usize_byte_cap_do_not_orphan_entries() {
        // Trigger repeated order compaction on both get() and insert(), then verify eviction still works.
        let mut c = BoundedLruCache::new(2, 100);
        assert!(c.insert("a", 1u32, 10).0);
        for _ in 0..50 {
            assert_eq!(c.get("a"), Some(&1));
        }
        assert!(c.insert("b", 2, 10).0);
        let (stored_c, ev_c) = c.insert("c", 3, 10);
        assert!(stored_c);
        assert_eq!(ev_c, vec![("a".to_string(), 1)]);
        let ev_shrink = c.set_max_entries(1);
        assert_eq!(ev_shrink, vec![("b".to_string(), 2)]);
        assert_eq!(c.len(), 1);
        assert_eq!(c.get("c"), Some(&3));

        // max_bytes == usize::MAX must evict cleanly instead of saturating total_bytes.
        let mut big = BoundedLruCache::new(4, usize::MAX);
        assert!(big.insert("x", 10u32, usize::MAX - 5).0);
        let (stored_y, ev_y) = big.insert("y", 20, 10);
        assert!(stored_y);
        assert_eq!(ev_y, vec![("x".to_string(), 10)]);
        assert_eq!(big.total_bytes(), 10);
    }

    #[test]
    fn canonical_key_and_default_caches_match_contract() {
        assert_ne!(
            canonical_cache_key(" https://example.com/a.glb ", "same-origin"),
            canonical_cache_key("https://example.com/a.glb", "include")
        );
        let mut caches = ThreeLiveResourceCaches::new();
        assert_eq!(caches.models.max_entries(), 5);
        assert_eq!(caches.models.max_bytes(), 128 * 1024 * 1024);
        assert_eq!(caches.environments.max_entries(), 4);
        assert_eq!(caches.environments.max_bytes(), 64 * 1024 * 1024);
        caches.models.insert(canonical_cache_key("m.glb", "same-origin"), vec![1, 2, 3], 3);
        caches.environments.insert(canonical_cache_key("e.hdr", "same-origin"), vec![4, 5], 2);
        caches.trim_memory();
        assert!(caches.models.is_empty() && caches.environments.is_empty());
    }
}
