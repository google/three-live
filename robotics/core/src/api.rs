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
//!
//! Lock ordering invariant: whenever both tables are accessed in one call, `MODELS` is ALWAYS
//! locked outside `RECORDINGS` so cross-thread deadlocks are impossible.

use crate::fk::RobotModel;
use crate::native_layer::{
    guard, shared_buffer, HandleTable, ERR_ARGUMENT, ERR_HANDLE, ERR_PANIC, OK,
};
use crate::recording::{BoundRecording, RobotRecording};
use crate::schema::extract_embedded_recording_from_glb;

/// Matches `THREE_LIVE_ROBOTICS_ABI_VERSION` in `include/three_live_robotics.h`.
pub const ABI_VERSION: u32 = 3;

pub(crate) static MODELS: HandleTable<RobotModel> = HandleTable::new();
pub(crate) static RECORDINGS: HandleTable<BoundRecording> = HandleTable::new();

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

/// Parses a `.tlrec` v1 binary recording, binds it to `model_handle`, and returns a positive
/// recording handle (`> 0`), or a negative error code with a diagnostic in `err_buf`.
///
/// # Safety
/// `data` must point to `len` readable bytes; `err_buf` must be null or point to `err_cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn three_live_robotics_recording_create(
    model_handle: i64,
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
            unsafe { write_error("null or oversized recording buffer", err_buf, err_cap) };
            handle_out = ERR_ARGUMENT as i64;
            return ERR_ARGUMENT;
        };
        let recording = match RobotRecording::from_bytes(bytes) {
            Ok(r) => r,
            Err(e) => {
                // SAFETY: forwarded from caller contract.
                unsafe { write_error(&e.message, err_buf, err_cap) };
                handle_out = ERR_ARGUMENT as i64;
                return ERR_ARGUMENT;
            }
        };
        let mut bound_res: Option<Result<BoundRecording, String>> = None;
        let m_status = MODELS.with(model_handle, |model| {
            bound_res =
                Some(BoundRecording::bind(recording, model, model_handle).map_err(|e| e.message));
            OK
        });
        if m_status != OK {
            // SAFETY: forwarded from caller contract.
            unsafe { write_error("invalid or busy robot model handle", err_buf, err_cap) };
            handle_out = m_status as i64;
            return m_status;
        }
        match bound_res {
            Some(Ok(bound)) => {
                handle_out = RECORDINGS.insert(bound);
                OK
            }
            Some(Err(msg)) => {
                // SAFETY: forwarded from caller contract.
                unsafe { write_error(&msg, err_buf, err_cap) };
                handle_out = ERR_ARGUMENT as i64;
                ERR_ARGUMENT
            }
            None => {
                handle_out = ERR_ARGUMENT as i64;
                ERR_ARGUMENT
            }
        }
    });
    if status == ERR_PANIC {
        // SAFETY: forwarded from caller contract.
        unsafe { write_error("internal panic during recording creation", err_buf, err_cap) };
        return ERR_PANIC as i64;
    }
    handle_out
}

/// Extracts an optional embedded `.tlrec` recording from a binary GLB 2.0 buffer and binds it to
/// `model_handle`.
///
/// Returns:
/// - `> 0`: new recording handle
/// - `0`: valid GLB containing no embedded recording
/// - `< 0`: error code (diagnostic written to `err_buf`)
///
/// # Safety
/// `glb_data` must point to `glb_len` readable bytes; `err_buf` must be null or point to `err_cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn three_live_robotics_recording_create_from_glb(
    model_handle: i64,
    glb_data: *const u8,
    glb_len: usize,
    err_buf: *mut u8,
    err_cap: usize,
) -> i64 {
    let mut handle_out: i64 = ERR_PANIC as i64;
    let status = guard(|| {
        // Validate model_handle upfront so destroyed/invalid handles return ERR_HANDLE even when
        // the GLB carries no embedded recording.
        let m_probe = MODELS.with(model_handle, |_| OK);
        if m_probe != OK {
            // SAFETY: forwarded from caller contract.
            unsafe { write_error("invalid or busy robot model handle", err_buf, err_cap) };
            handle_out = m_probe as i64;
            return m_probe;
        }
        // SAFETY: forwarded from caller contract.
        let Some(bytes) = (unsafe { read_bytes(glb_data, glb_len) }) else {
            // SAFETY: forwarded from caller contract.
            unsafe { write_error("null or oversized GLB buffer", err_buf, err_cap) };
            handle_out = ERR_ARGUMENT as i64;
            return ERR_ARGUMENT;
        };
        let tlrec_opt = match extract_embedded_recording_from_glb(bytes) {
            Ok(opt) => opt,
            Err(e) => {
                // SAFETY: forwarded from caller contract.
                unsafe { write_error(&e.message, err_buf, err_cap) };
                handle_out = ERR_ARGUMENT as i64;
                return ERR_ARGUMENT;
            }
        };
        let Some(tlrec_bytes) = tlrec_opt else {
            handle_out = 0;
            return OK;
        };
        // SAFETY: `tlrec_bytes` is a valid subslice of `bytes`.
        let h = unsafe {
            three_live_robotics_recording_create(
                model_handle,
                tlrec_bytes.as_ptr(),
                tlrec_bytes.len(),
                err_buf,
                err_cap,
            )
        };
        handle_out = h;
        if h > 0 {
            OK
        } else {
            h as i32
        }
    });
    if status == ERR_PANIC {
        // SAFETY: forwarded from caller contract.
        unsafe {
            write_error("internal panic extracting embedded recording from GLB", err_buf, err_cap);
        }
        return ERR_PANIC as i64;
    }
    handle_out
}

/// Disposes a recording handle created by [`three_live_robotics_recording_create`] or
/// [`three_live_robotics_recording_create_from_glb`].
#[no_mangle]
pub extern "C" fn three_live_robotics_recording_destroy(rec_handle: i64) -> i32 {
    guard(|| if RECORDINGS.remove(rec_handle) { OK } else { ERR_HANDLE })
}

/// Copies bound recording metadata JSON (duration, bound/unmatched tracks, merged timeline gaps)
/// into `out_buf` (pass null to query required length) and returns full byte length or error code.
///
/// # Safety
/// `out_buf` must be null or point to `out_cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn three_live_robotics_recording_metadata_json(
    rec_handle: i64,
    out_buf: *mut u8,
    out_cap: usize,
) -> i32 {
    RECORDINGS.with(rec_handle, |rec| {
        // SAFETY: forwarded from caller contract.
        unsafe { copy_out(rec.metadata_json(), out_buf, out_cap) }
    })
}

/// Evaluates `rec_handle` deterministically at timestamp `t_ns` (nanoseconds from recording start)
/// against `model_handle` with zero heap allocations.
///
/// Writes into:
/// - `buf` (`buf_len >= layout.total_doubles + robot_count * 7 + bound_object_count * 7`): standard
///   FK outputs followed by `root_local_trs` and `object_local_trs` (`[tx, ty, tz, qx, qy, qz, qw]`).
/// - `out_track_status` (`status_len >= joint_count + robot_count + bound_object_count`): per-joint,
///   per-robot-base, then per-bound-object `TrackStatus` byte (`0=valid, 1=gap, 2=no_data, 3=untracked`).
/// - `out_gap_info` (`gap_info_len >= 3`): `[overall_status, active_gap_start_ns, active_gap_end_ns]`
///   (sentinels `UINT64_MAX` when `overall_status == 0` or when zero tracks are bound).
///
/// # Safety
/// Output pointers must be valid, properly aligned, non-aliasing, and writable for their lengths.
#[no_mangle]
pub unsafe extern "C" fn three_live_robotics_recording_sample(
    model_handle: i64,
    rec_handle: i64,
    t_ns: u64,
    buf: *mut f64,
    buf_len: usize,
    out_track_status: *mut u8,
    status_len: usize,
    out_gap_info: *mut u64,
    gap_info_len: usize,
) -> i32 {
    MODELS.with(model_handle, |model| {
        RECORDINGS.with(rec_handle, |rec| {
            if !rec.matches_model(model_handle, model) {
                return ERR_ARGUMENT;
            }
            if out_gap_info.is_null()
                || gap_info_len < 3
                || !(out_gap_info as usize).is_multiple_of(align_of::<u64>())
            {
                return ERR_ARGUMENT;
            }
            let needed_doubles = rec.recording_buffer_doubles(model);
            let needed_status = model.metadata().joints.len()
                + model.metadata().robots.len()
                + rec.bound_object_count();

            let mut empty_f64: [f64; 0] = [];
            let buf_slice: &mut [f64] = if needed_doubles == 0 {
                &mut empty_f64
            } else {
                if buf_len < needed_doubles {
                    return ERR_ARGUMENT;
                }
                // SAFETY: checked `buf_len >= needed_doubles`; slice strictly `needed_doubles`
                // elements so an overstated `buf_len` cannot construct an over-broad `&mut [f64]`.
                let Some(s) = (unsafe { shared_buffer(buf, needed_doubles) }) else {
                    return ERR_ARGUMENT;
                };
                s
            };

            let mut empty_u8: [u8; 0] = [];
            let status_slice: &mut [u8] = if needed_status == 0 {
                &mut empty_u8
            } else if out_track_status.is_null()
                || status_len < needed_status
                || status_len > isize::MAX as usize
            {
                return ERR_ARGUMENT;
            } else {
                // SAFETY: checked non-null, `status_len >= needed_status`, <= isize::MAX.
                unsafe { std::slice::from_raw_parts_mut(out_track_status, needed_status) }
            };

            let mut gap_info = [0u64; 3];
            match rec.sample_into_buffers(t_ns, model, buf_slice, status_slice, &mut gap_info) {
                Ok(()) => {
                    // SAFETY: checked non-null, aligned, and `gap_info_len >= 3`.
                    unsafe { std::ptr::copy_nonoverlapping(gap_info.as_ptr(), out_gap_info, 3) };
                    OK
                }
                Err(_) => ERR_ARGUMENT,
            }
        })
    })
}
