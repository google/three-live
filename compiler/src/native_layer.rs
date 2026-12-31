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

//! The call layer between Kotlin or Swift and native modules that keep state between calls.
//!
//! Stateful modules follow four rules, so that a mistake in the host cannot corrupt memory:
//!
//! - Hosts hold a [`HandleTable`] handle rather than a pointer. A handle stops working once its
//!   object is disposed, even if the slot is used again.
//! - The host owns the shared buffer and passes it on every call. Nothing here keeps its address.
//! - [`guard`] turns a panic into an error code instead of letting it cross into the host.
//! - Work happens in one call per frame, which reads inputs from and writes results to the buffer.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// Returned when a call succeeds and has nothing else to report.
pub const OK: i32 = 0;
/// The handle was never valid, or its object has been disposed.
pub const ERR_HANDLE: i32 = -1;
/// A null pointer, a buffer of the wrong size, or malformed input.
pub const ERR_ARGUMENT: i32 = -2;
/// The native code failed. The object it was working on is no longer usable.
pub const ERR_PANIC: i32 = -3;
/// Another thread is using the same object.
pub const ERR_BUSY: i32 = -4;

/// Runs `f`, returning [`ERR_PANIC`] if it panics.
pub fn guard(f: impl FnOnce() -> i32) -> i32 {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or(ERR_PANIC)
}

struct Slot<T> {
    generation: u32,
    item: Option<Arc<Mutex<T>>>,
}

/// Objects that hosts refer to by number.
///
/// The low half of a handle is the slot number plus one and the high half is the slot's
/// generation, which changes on every reuse. Zero is never a valid handle.
pub struct HandleTable<T> {
    slots: Mutex<Vec<Slot<T>>>,
}

impl<T> Default for HandleTable<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T> HandleTable<T> {
    pub const fn new() -> Self {
        HandleTable { slots: Mutex::new(Vec::new()) }
    }

    /// Only ever held to look up or replace one slot, so waiting for it is brief.
    fn slots(&self) -> MutexGuard<'_, Vec<Slot<T>>> {
        self.slots.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn index(handle: i64) -> Option<(usize, u32)> {
        let slot = (handle as u32).checked_sub(1)?;
        Some((slot as usize, (handle as u64 >> 32) as u32))
    }

    /// Stores `item` and returns its handle.
    pub fn insert(&self, item: T) -> i64 {
        let item = Some(Arc::new(Mutex::new(item)));
        let mut slots = self.slots();
        let i = slots.iter().position(|s| s.item.is_none()).unwrap_or_else(|| {
            slots.push(Slot { generation: 0, item: None });
            slots.len() - 1
        });
        let slot = &mut slots[i];
        // Stays below the sign bit so that handles are always positive.
        slot.generation = (slot.generation + 1) & 0x7fff_ffff;
        slot.item = item;
        ((slot.generation as i64) << 32) | (i as i64 + 1)
    }

    fn find(&self, handle: i64) -> Option<Arc<Mutex<T>>> {
        let (i, generation) = Self::index(handle)?;
        let slots = self.slots();
        slots.get(i).filter(|s| s.generation == generation)?.item.clone()
    }

    pub fn is_alive(&self, handle: i64) -> bool {
        self.find(handle).is_some()
    }

    /// Runs `f` on the object, returning its result or an error code. An object whose earlier call
    /// panicked is disposed, because its contents can no longer be trusted.
    pub fn with(&self, handle: i64, f: impl FnOnce(&mut T) -> i32) -> i32 {
        let Some(item) = self.find(handle) else { return ERR_HANDLE };
        let Ok(mut item) = item.try_lock() else { return ERR_BUSY };
        let result = catch_unwind(AssertUnwindSafe(|| f(&mut item)));
        result.unwrap_or_else(|_| {
            self.remove(handle);
            ERR_PANIC
        })
    }

    /// Disposes the object. Returns whether it was still alive.
    pub fn remove(&self, handle: i64) -> bool {
        let Some((i, generation)) = Self::index(handle) else { return false };
        let item = {
            let mut slots = self.slots();
            slots.get_mut(i).filter(|s| s.generation == generation).and_then(|s| s.item.take())
        };
        // Dropped here, after the table is unlocked, because freeing a large object takes time.
        item.is_some()
    }
}

/// The value [`three_live_kernel_native_probe`] returns for its arguments.
fn probe(a: i64, b: i32, c: f32) -> i64 {
    a ^ b as i64 ^ c.to_bits() as i64
}

/// Mixes its arguments into one number, so that a host can check at startup that it and this
/// library agree on how arguments are passed.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_native_probe(a: i64, b: i32, c: f32) -> i64 {
    probe(a, b, c)
}

/// Doubles `len` numbers in place and returns `len`. Used to test and time shared buffers.
///
/// # Safety
/// `data` must be null or point to `len` writable, aligned doubles that nothing else is using.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_native_double_all(data: *mut f64, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let Some(data) = (unsafe { shared_buffer(data, len) }) else { return ERR_ARGUMENT };
    for v in data.iter_mut() {
        *v *= 2.0;
    }
    data.len().min(i32::MAX as usize) as i32
}

/// Checks a host buffer and borrows it for one call.
///
/// # Safety
/// When `data` is not null it must point to `len` writable doubles that nothing else is using.
pub unsafe fn shared_buffer<'a>(data: *mut f64, len: usize) -> Option<&'a mut [f64]> {
    if data.is_null() || !(data as usize).is_multiple_of(align_of::<f64>()) {
        return None;
    }
    if len > isize::MAX as usize / size_of::<f64>() {
        return None;
    }
    // SAFETY: null, alignment, and size were checked above; the caller guarantees the rest.
    Some(unsafe { std::slice::from_raw_parts_mut(data, len) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_stop_working_after_removal() {
        let table = HandleTable::new();
        let a = table.insert(1);
        assert!(a > 0 && table.is_alive(a));
        assert_eq!(table.with(a, |v| *v), 1);
        assert!(table.remove(a) && !table.remove(a));
        assert_eq!(table.with(a, |v| *v), ERR_HANDLE);
        // The slot is used again, and the old handle still does not reach the new object.
        let b = table.insert(2);
        assert_eq!(a as u32, b as u32);
        assert_ne!(a, b);
        assert_eq!(table.with(a, |v| *v), ERR_HANDLE);
        assert_eq!(table.with(b, |v| *v), 2);
    }

    #[test]
    fn made_up_handles_are_refused() {
        let table = HandleTable::new();
        table.insert(1);
        for h in [0, 1, -1, 2, i64::MIN, i64::MAX, 5 << 32 | 1] {
            assert_eq!(table.with(h, |v| *v), ERR_HANDLE, "{h}");
            assert!(!table.remove(h));
        }
    }

    #[test]
    fn a_panic_disposes_the_object_and_returns_an_error() {
        let table = HandleTable::new();
        let h = table.insert(1);
        assert_eq!(table.with(h, |_| panic!("on purpose")), ERR_PANIC);
        assert_eq!(table.with(h, |v| *v), ERR_HANDLE);
        assert_eq!(guard(|| panic!("on purpose")), ERR_PANIC);
    }

    #[test]
    fn an_object_in_use_is_reported_as_busy() {
        let table = HandleTable::new();
        let h = table.insert(1);
        assert_eq!(table.with(h, |_| table.with(h, |v| *v)), ERR_BUSY);
        // Disposing during a call takes effect without freeing memory the call still uses.
        assert_eq!(table.with(h, |v| if table.remove(h) { *v } else { 0 }), 1);
        assert!(!table.is_alive(h));
    }

    #[test]
    fn handles_survive_many_threads() {
        let table = HandleTable::new();
        std::thread::scope(|s| {
            for t in 0..8 {
                let table = &table;
                s.spawn(move || {
                    for i in 0..2000 {
                        let h = table.insert(t * 10_000 + i);
                        assert_eq!(table.with(h, |v| *v), t * 10_000 + i);
                        assert!(table.remove(h));
                        assert_eq!(table.with(h, |v| *v), ERR_HANDLE);
                    }
                });
            }
        });
        assert!(table.slots().len() <= 8);
    }

    #[test]
    fn buffers_are_checked() {
        let mut data = [1.0, 2.5];
        unsafe {
            assert_eq!(three_live_kernel_native_double_all(data.as_mut_ptr(), 2), 2);
            assert_eq!(three_live_kernel_native_double_all(std::ptr::null_mut(), 2), ERR_ARGUMENT);
            let odd = data.as_mut_ptr().byte_add(4);
            assert_eq!(three_live_kernel_native_double_all(odd, 1), ERR_ARGUMENT);
        }
        assert_eq!(data, [2.0, 5.0]);
        assert_eq!(three_live_kernel_native_probe(1, 2, 0.0), 3);
    }
}
