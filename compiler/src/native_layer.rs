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
//! Stateful modules follow four rules, so that common mistakes in the host cannot corrupt memory:
//!
//! - Hosts hold a [`HandleTable`] handle rather than a pointer. A handle stops working once its
//!   object is disposed, even if the slot is used again.
//! - The host owns the shared buffer and passes it on every call. Nothing here keeps its address.
//!   The host must not use the buffer from another thread during a call.
//! - [`guard`] turns a panic into an error code instead of letting it cross into the host.
//! - Work happens in one call per frame, which reads inputs from and writes results to the buffer.
//!
//! This module exports no C symbols, so other native libraries can include it too.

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
    catch_unwind(AssertUnwindSafe(f)).unwrap_or_else(|payload| {
        // Freeing the panic's payload could panic again, outside of any handler.
        std::mem::forget(payload);
        ERR_PANIC
    })
}

/// The last generation of a slot, kept below the sign bit so that handles are always positive.
const MAX_GENERATION: u32 = 0x7fff_ffff;

struct Slot<T> {
    generation: u32,
    item: Option<Arc<Mutex<T>>>,
}

/// Objects that hosts refer to by number.
///
/// The low half of a handle is the slot number plus one and the high half is the slot's
/// generation, which goes up on every reuse. A slot that runs out of generations is retired, so no
/// handle is ever given out twice. Zero is never a valid handle. Handles belong to one table.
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
        let i = slots.iter().position(|s| s.item.is_none() && s.generation < MAX_GENERATION);
        let i = i.unwrap_or_else(|| {
            slots.push(Slot { generation: 0, item: None });
            slots.len() - 1
        });
        let slot = &mut slots[i];
        slot.generation += 1;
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
        // The outer guard covers freeing the object, if it was disposed during the call.
        guard(|| match self.find(handle) {
            Some(item) => self.run(handle, &item, f),
            None => ERR_HANDLE,
        })
    }

    fn run(&self, handle: i64, item: &Mutex<T>, f: impl FnOnce(&mut T) -> i32) -> i32 {
        let Ok(mut item) = item.try_lock() else { return ERR_BUSY };
        // Another thread may have disposed the object, or panicked while using it, since it was
        // found. A call that panics removes its object before unlocking it.
        if !self.is_alive(handle) {
            return ERR_HANDLE;
        }
        let mut finished = false;
        let result = guard(|| {
            let result = f(&mut item);
            finished = true;
            result
        });
        if !finished {
            self.remove(handle);
        }
        result
    }

    /// Disposes the object. Returns whether it was still alive.
    pub fn remove(&self, handle: i64) -> bool {
        let Some((i, generation)) = Self::index(handle) else { return false };
        let item = {
            let mut slots = self.slots();
            slots.get_mut(i).filter(|s| s.generation == generation).and_then(|s| s.item.take())
        };
        let was_alive = item.is_some();
        // Dropped here, after the table is unlocked, because freeing a large object takes time.
        guard(|| {
            drop(item);
            OK
        });
        was_alive
    }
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
        // Passing on the error of some other object does not count as a panic.
        let h = table.insert(ERR_PANIC);
        assert_eq!(table.with(h, |v| *v), ERR_PANIC);
        assert!(table.is_alive(h));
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

    /// Another thread can find an object just before it is disposed or a call on it panics.
    #[test]
    fn no_call_runs_on_an_object_that_was_already_found_but_is_gone() {
        let table = HandleTable::new();
        let h = table.insert(1);
        let found = table.find(h).unwrap();
        assert_eq!(table.with(h, |_| panic!("on purpose")), ERR_PANIC);
        assert_eq!(table.run(h, &found, |v| *v), ERR_HANDLE);

        let h = table.insert(1);
        let found = table.find(h).unwrap();
        table.remove(h);
        assert_eq!(table.run(h, &found, |v| *v), ERR_HANDLE);
    }

    #[test]
    fn a_panic_while_freeing_does_not_escape() {
        struct PanicsOnDrop;
        impl Drop for PanicsOnDrop {
            fn drop(&mut self) {
                panic!("on purpose");
            }
        }
        let table = HandleTable::new();
        assert!(table.remove(table.insert(PanicsOnDrop)));
        let h = table.insert(PanicsOnDrop);
        assert_eq!(table.with(h, |_| i32::from(table.remove(h))), ERR_PANIC);
        let h = table.insert(PanicsOnDrop);
        assert_eq!(table.with(h, |_| panic!("on purpose")), ERR_PANIC);
        assert!(!table.is_alive(h));
        assert_eq!(guard(|| std::panic::panic_any(PanicsOnDrop)), ERR_PANIC);
    }

    #[test]
    fn a_slot_is_retired_when_its_generations_run_out() {
        let table = HandleTable::new();
        let first = table.insert(1);
        table.remove(first);
        table.slots()[0].generation = MAX_GENERATION - 1;
        let last = table.insert(2);
        assert!(last > 0);
        table.remove(last);
        let next = table.insert(3);
        assert_ne!(next as u32, last as u32);
        assert_eq!(table.with(first, |v| *v), ERR_HANDLE);
        assert_eq!(table.with(next, |v| *v), 3);
    }

    #[test]
    fn buffers_are_checked() {
        let mut data = [1.0, 2.5];
        unsafe {
            assert_eq!(shared_buffer(data.as_mut_ptr(), 2).unwrap(), [1.0, 2.5]);
            assert!(shared_buffer(std::ptr::null_mut(), 2).is_none());
            assert!(shared_buffer(data.as_mut_ptr().byte_add(4), 1).is_none());
            assert!(shared_buffer(data.as_mut_ptr(), usize::MAX).is_none());
        }
    }
}
