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

//! C ABI for `three-live-robotics-core` (`include/three_live_robotics.h`).
//!
//! Used directly on iOS/macOS via Swift C interop and wrapped by `jni.rs` on Android.

use crate::fk::RobotModel;
use crate::native_layer::{
    guard, shared_buffer, HandleTable, ERR_ARGUMENT, ERR_HANDLE, ERR_PANIC, OK,
};

/// Matches `THREE_LIVE_ROBOTICS_ABI_VERSION` in `include/three_live_robotics.h`.
pub const ABI_VERSION: u32 = 1;

pub(crate) static MODELS: HandleTable<RobotModel> = HandleTable::new();

/// Returns `THREE_LIVE_ROBOTICS_ABI_VERSION`.
#[no_mangle]
pub extern "C" fn three_live_robotics_abi_version() -> u32 {
    ABI_VERSION
}

/// # Safety
/// `data` must be null or point to `len` readable bytes.
unsafe fn read_bytes<'a>(data: *const u8, len: usize) -> Option<&'a [u8]> {
    if data.is_null() || len > isize::MAX as usize {
        return None;
    }
    // SAFETY: caller guarantees `len` readable bytes.
    Some(unsafe { std::slice::from_raw_parts(data, len) })
}

/// Writes a UTF-8 NUL-terminated error message into `err_buf` (truncating cleanly at char bounds).
///
/// # Safety
/// `err_buf` must be null or point to `err_cap` writable bytes.
unsafe fn write_error(msg: &str, err_buf: *mut u8, err_cap: usize) {
    if err_buf.is_null() || err_cap == 0 {
        return;
    }
    let max_bytes = err_cap - 1;
    let mut n = msg.len().min(max_bytes);
    while n > 0 && !msg.is_char_boundary(n) {
        n -= 1;
    }
    // SAFETY: caller guarantees `err_cap` writable bytes and `n + 1 <= err_cap`.
    unsafe {
        if n > 0 {
            std::ptr::copy_nonoverlapping(msg.as_ptr(), err_buf, n);
        }
        *err_buf.add(n) = 0;
    }
}

/// Copies up to `out_cap` bytes of `text` into `out_buf` and returns the full UTF-8 byte length.
///
/// # Safety
/// `out_buf` must be null or point to `out_cap` writable bytes.
unsafe fn copy_out(text: &str, out_buf: *mut u8, out_cap: usize) -> i32 {
    let Ok(full_len) = i32::try_from(text.len()) else {
        return ERR_ARGUMENT;
    };
    if !out_buf.is_null() && out_cap > 0 {
        let n = text.len().min(out_cap);
        // SAFETY: caller guarantees `out_cap` writable bytes and non-overlapping buffers.
        unsafe { std::ptr::copy_nonoverlapping(text.as_ptr(), out_buf, n) };
    }
    full_len
}

/// Parses a binary GLB 2.0 or UTF-8 glTF JSON scene and returns a positive handle (`> 0`),
/// or a negative error code after writing a diagnostic into `err_buf`.
///
/// # Safety
/// `data` must point to `len` readable bytes; `err_buf` must be null or point to `err_cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn three_live_robotics_create(
    data: *const u8,
    len: usize,
    err_buf: *mut u8,
    err_cap: usize,
) -> i64 {
    let mut handle_out: i64 = ERR_PANIC as i64;
    let status = guard(|| {
        // SAFETY: forwarded from caller contract.
        let Some(bytes) = (unsafe { read_bytes(data, len) }) else {
            // SAFETY: forwarded from caller contract.
            unsafe { write_error("null or oversized input buffer", err_buf, err_cap) };
            handle_out = ERR_ARGUMENT as i64;
            return ERR_ARGUMENT;
        };
        match RobotModel::from_bytes(bytes) {
            Ok(model) => {
                handle_out = MODELS.insert(model);
                OK
            }
            Err(e) => {
                // SAFETY: forwarded from caller contract.
                unsafe { write_error(&e.message, err_buf, err_cap) };
                handle_out = ERR_ARGUMENT as i64;
                ERR_ARGUMENT
            }
        }
    });
    if status == ERR_PANIC {
        // SAFETY: forwarded from caller contract.
        unsafe { write_error("internal panic during robot creation", err_buf, err_cap) };
        return ERR_PANIC as i64;
    }
    handle_out
}

/// Disposes a handle created by [`three_live_robotics_create`].
#[no_mangle]
pub extern "C" fn three_live_robotics_destroy(handle: i64) -> i32 {
    guard(|| if MODELS.remove(handle) { OK } else { ERR_HANDLE })
}

/// Writes the 8-int32 shared-buffer layout into `out_layout` and returns the total required
/// buffer length in `double`s, or a negative error code.
///
/// # Safety
/// `out_layout` must be null or point to `out_len` writable `i32`s.
#[no_mangle]
pub unsafe extern "C" fn three_live_robotics_layout(
    handle: i64,
    out_layout: *mut i32,
    out_len: usize,
) -> i32 {
    MODELS.with(handle, |model| {
        if out_layout.is_null()
            || out_len < 8
            || !(out_layout as usize).is_multiple_of(align_of::<i32>())
        {
            return ERR_ARGUMENT;
        }
        let l = model.layout();
        let arr = l.as_i32_array();
        // SAFETY: checked non-null, aligned, and `out_len >= 8`.
        unsafe { std::ptr::copy_nonoverlapping(arr.as_ptr(), out_layout, 8) };
        l.total_doubles as i32
    })
}

/// Copies normalized robot metadata JSON into `out_buf` (pass null to query length) and returns
/// the full byte length, or a negative error code.
///
/// # Safety
/// `out_buf` must be null or point to `out_cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn three_live_robotics_metadata_json(
    handle: i64,
    out_buf: *mut u8,
    out_cap: usize,
) -> i32 {
    MODELS.with(handle, |model| {
        // SAFETY: forwarded from caller contract.
        unsafe { copy_out(model.metadata_json(), out_buf, out_cap) }
    })
}

/// Solves forward kinematics in-place on a single host-owned shared buffer of `double`s.
///
/// # Safety
/// `buf` must be null or point to `buf_len` writable, 8-byte aligned `f64`s not accessed
/// concurrently by another thread.
#[no_mangle]
pub unsafe extern "C" fn three_live_robotics_solve(
    handle: i64,
    buf: *mut f64,
    buf_len: usize,
) -> i32 {
    MODELS.with(handle, |model| {
        if model.layout().total_doubles == 0 {
            return OK;
        }
        // SAFETY: forwarded from caller contract.
        let Some(slice) = (unsafe { shared_buffer(buf, buf_len) }) else {
            return ERR_ARGUMENT;
        };
        match model.solve_into_buffer(slice) {
            Ok(()) => OK,
            Err(_) => ERR_ARGUMENT,
        }
    })
}
