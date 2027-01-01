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

//! The operations of `api.rs` for scripts that run in another library's script engine.
//!
//! This is the kernel table format of `three_live_kernels.h` (ABI version 1), under its own symbol
//! names: a host registers the table and each entry becomes a function in the script. Numbers
//! cross as doubles in byte arrays. On the web a script calls the functions of `api.rs` instead.

use crate::api::*;
use crate::native_layer::{ERR_ARGUMENT, OK};
use std::ffi::{c_char, c_void, CStr};
use std::panic::{catch_unwind, AssertUnwindSafe};

/// Most random numbers in one call.
const MAX_RANDOM: usize = 1024;

#[repr(C)]
pub struct Slice {
    data: *const u8,
    len: usize,
}

#[repr(C)]
pub struct Buffer {
    data: *mut u8,
    len: usize,
    capacity: usize,
    /// 0 when the call worked.
    status: u32,
}

type Invoke = unsafe extern "C" fn(*const f64, usize, *const Slice, usize) -> Buffer;

#[repr(C)]
pub struct Descriptor {
    kernel_id: u32,
    name: *const c_char,
    js_global_name: *const c_char,
    signature: *const c_char,
    fn_ptr: *const c_void,
    invoke: Invoke,
}

// SAFETY: every pointer is to a constant.
unsafe impl Sync for Descriptor {}

const fn entry(
    id: u32,
    name: &'static CStr,
    signature: &'static CStr,
    invoke: Invoke,
) -> Descriptor {
    Descriptor {
        kernel_id: id,
        name: name.as_ptr(),
        js_global_name: name.as_ptr(),
        signature: signature.as_ptr(),
        fn_ptr: std::ptr::null(),
        invoke,
    }
}

static TABLE: [Descriptor; 9] = [
    entry(1, c"__three_live_sim_create", c"(s)->str", create),
    entry(2, c"__three_live_sim_advance", c"(f,f,f)->u32", advance),
    entry(3, c"__three_live_sim_tick", c"(f,b)->u8", tick),
    entry(4, c"__three_live_sim_pose", c"(f)->f32", pose),
    entry(5, c"__three_live_sim_control", c"(f,f)->u32", control),
    entry(6, c"__three_live_sim_random", c"(f,f)->u8", random),
    entry(7, c"__three_live_sim_math", c"(f,f,f)->u8", math),
    entry(8, c"__three_live_sim_inspect", c"(f,s)->str", inspect),
    entry(9, c"__three_live_sim_frame", c"(f,b,s)->u8", frame),
];

/// Writes the number of entries to `count` and returns the table.
///
/// # Safety
/// `count` must be null or writable.
#[no_mangle]
pub unsafe extern "C" fn three_live_sim_kernel_table(count: *mut usize) -> *const Descriptor {
    if !count.is_null() {
        // SAFETY: the caller promises it is writable.
        unsafe { *count = TABLE.len() };
    }
    TABLE.as_ptr()
}

/// Version of the table format.
#[no_mangle]
pub extern "C" fn three_live_sim_kernel_abi_version() -> u32 {
    1
}

/// Frees a buffer returned by an entry of the table.
///
/// # Safety
/// `data` and `capacity` must come from one buffer, freed once.
#[no_mangle]
pub unsafe extern "C" fn three_live_sim_kernel_free(data: *mut u8, capacity: usize) {
    if !data.is_null() {
        // SAFETY: `Buffer`s are made from a `Vec<u8>` with this capacity.
        drop(unsafe { Vec::from_raw_parts(data, 0, capacity) });
    }
}

/// Runs `f` on the arguments. A failure becomes a status, which the script sees as an exception.
///
/// # Safety
/// The pointers must hold as many items as the counts say, as the table format promises.
unsafe fn call(
    numbers: *const f64,
    number_count: usize,
    slices: *const Slice,
    slice_count: usize,
    f: impl FnOnce(&[f64], &[&[u8]]) -> Result<Vec<u8>, i32>,
) -> Buffer {
    let run = || {
        let numbers = match number_count {
            0 => &[],
            // SAFETY: promised by the caller.
            n => unsafe { std::slice::from_raw_parts(numbers, n) },
        };
        let slices = match slice_count {
            0 => &[],
            // SAFETY: promised by the caller.
            n => unsafe { std::slice::from_raw_parts(slices, n) },
        };
        let bytes: Vec<&[u8]> = slices
            .iter()
            .map(|s| match s.len {
                0 => &[][..],
                // SAFETY: promised by the caller.
                len => unsafe { std::slice::from_raw_parts(s.data, len) },
            })
            .collect();
        f(numbers, &bytes)
    };
    match catch_unwind(AssertUnwindSafe(run)) {
        Ok(Ok(bytes)) => {
            let mut bytes = std::mem::ManuallyDrop::new(bytes);
            let (data, len, capacity) = (bytes.as_mut_ptr(), bytes.len(), bytes.capacity());
            Buffer { data, len, capacity, status: 0 }
        }
        _ => Buffer { data: std::ptr::null_mut(), len: 0, capacity: 0, status: 1 },
    }
}

/// Runs `f` on the session, whose result replaces the status code.
fn with_session<T>(handle: f64, f: impl FnOnce(&mut Session) -> Result<T, i32>) -> Result<T, i32> {
    let mut result = Err(ERR_ARGUMENT);
    let status = SESSIONS.with(handle as i64, |session| {
        result = f(session);
        OK
    });
    if status == OK {
        result
    } else {
        Err(status)
    }
}

fn checked(status: i32) -> Result<Vec<u8>, i32> {
    if status < 0 {
        Err(status)
    } else {
        Ok((status as u32).to_ne_bytes().to_vec())
    }
}

fn doubles(numbers: &[f64]) -> Vec<u8> {
    numbers.iter().flat_map(|n| n.to_ne_bytes()).collect()
}

macro_rules! kernel {
    ($(#[$doc:meta])* fn $name:ident($numbers:pat, $bytes:pat) $body:block) => {
        $(#[$doc])*
        ///
        /// # Safety
        /// As the table format promises.
        unsafe extern "C" fn $name(n: *const f64, nc: usize, s: *const Slice, sc: usize) -> Buffer {
            fn run(numbers: &[f64], bytes: &[&[u8]]) -> Result<Vec<u8>, i32> {
                #[allow(irrefutable_let_patterns)]
                let ($numbers, $bytes) = (numbers, bytes) else { return Err(ERR_ARGUMENT) };
                $body
            }
            // SAFETY: passed on from the caller.
            unsafe { call(n, nc, s, sc, run) }
        }
    };
}

kernel! {
    /// `create(sceneJson)` returns `{"handle": n}` or `{"error": "..."}`.
    fn create(_, &[json]) {
        let mut message = [0u8; 1024];
        // SAFETY: both pointers come from live buffers of the lengths given.
        let handle = unsafe {
            three_live_sim_create(json.as_ptr(), json.len(), message.as_mut_ptr(), message.len())
        };
        let answer = if handle > 0 {
            serde_json::json!({"handle": handle})
        } else {
            let end = message.iter().position(|b| *b == 0).unwrap_or(message.len());
            serde_json::json!({"error": String::from_utf8_lossy(&message[..end])})
        };
        Ok(answer.to_string().into_bytes())
    }
}

kernel! {
    /// `advance(handle, seconds, most)` returns how many ticks to run now.
    fn advance(&[handle, dt, most], _) {
        checked(three_live_sim_advance(handle as i64, dt, most as u32))
    }
}

kernel! {
    /// `tick(handle, request)`, where the request is the input, a count, and that many commands.
    /// Returns the header, one record per slot in use, and the events, with no gaps.
    fn tick(&[handle], &[request]) {
        let request: Vec<f64> = request
            .chunks_exact(8)
            .map(|b| f64::from_ne_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]))
            .collect();
        if request.len() < 4 {
            return Err(ERR_ARGUMENT);
        }
        let capacity = with_session(handle, |s| Ok(s.world.scene().capacity))?;
        let (events_at, commands_at, len) = layout(capacity);
        let commands = &request[4..];
        if commands.len() > MAX_COMMANDS * COMMAND_LEN {
            return Err(ERR_ARGUMENT);
        }
        let mut data = vec![0.0; len];
        data[..4].copy_from_slice(&request[..4]);
        data[commands_at..commands_at + commands.len()].copy_from_slice(commands);
        // SAFETY: `data` has the length given.
        let status = unsafe { three_live_sim_tick(handle as i64, data.as_mut_ptr(), len) };
        if status < 0 {
            return Err(status);
        }
        let entities = HEADER_LEN + data[17] as usize * ENTITY_LEN;
        let events = events_at + data[18] as usize * EVENT_LEN;
        let mut out = doubles(&data[..entities]);
        out.extend(doubles(&data[events_at..events]));
        Ok(out)
    }
}

kernel! {
    /// `pose(handle)` returns 12 floats per slot, as for `three_live_sim_pose`.
    fn pose(&[handle], _) {
        with_session(handle, |s| {
            let mut out = vec![0.0f32; s.world.slots().len() * POSE_LEN];
            write_poses(&s.world, &mut out);
            Ok(out.iter().flat_map(|n| n.to_ne_bytes()).collect())
        })
    }
}

kernel! {
    /// `frame(handle, camera, text)` packs what a host needs to draw one frame into one block:
    /// the version, the bytes of text and the number of pose floats as `u32`, then the camera (any
    /// number of doubles) and the poses as `f32`, then the text.
    fn frame(&[handle], &[camera, text]) {
        let poses = with_session(handle, |s| {
            let mut out = vec![0.0f32; s.world.slots().len() * POSE_LEN];
            write_poses(&s.world, &mut out);
            Ok(out)
        })?;
        let camera = camera
            .chunks_exact(8)
            .map(|b| f64::from_ne_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]) as f32);
        let mut out = Vec::with_capacity(64 + poses.len() * 4 + text.len());
        for n in [API_VERSION, text.len() as u32, poses.len() as u32] {
            out.extend_from_slice(&n.to_ne_bytes());
        }
        camera.chain(poses.iter().copied()).for_each(|n| out.extend_from_slice(&n.to_ne_bytes()));
        out.extend_from_slice(text);
        Ok(out)
    }
}

kernel! {
    /// `control(handle, action)`: 0 resets, 1 saves, 2 goes back to what was saved, 3 disposes.
    /// The next tick returns the resulting state.
    fn control(&[handle, action], _) {
        let handle = handle as i64;
        let len = three_live_sim_buffer_len(handle);
        if len < 0 {
            return Err(len);
        }
        let mut data = vec![0.0f64; len as usize];
        let (at, len) = (data.as_mut_ptr(), data.len());
        // SAFETY: `data` has the length given.
        checked(unsafe {
            match action as i32 {
                0 => three_live_sim_reset(handle, at, len),
                1 => three_live_sim_save(handle),
                2 => three_live_sim_restore(handle, at, len),
                3 => three_live_sim_dispose(handle),
                _ => ERR_ARGUMENT,
            }
        })
    }
}

kernel! {
    /// `random(handle, count)` returns that many of the scene's random numbers.
    fn random(&[handle, count], _) {
        let count = (count as usize).min(MAX_RANDOM);
        with_session(handle, |s| Ok(doubles(&(0..count).map(|_| s.world.random()).collect::<Vec<_>>())))
    }
}

kernel! {
    /// `math(function, a, b)` returns one number, as for `three_live_sim_math`.
    fn math(&[function, a, b], _) {
        Ok(doubles(&[three_live_sim_math(function as u32, a, b)]))
    }
}

kernel! {
    /// `inspect(handle, requestJson)` returns JSON, as for `three_live_sim_inspect`.
    fn inspect(&[handle], &[request]) {
        with_session(handle, |s| Ok(crate::api::inspect(&s.world, request).to_string().into_bytes()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(name: &str, numbers: &[f64], text: &[u8]) -> Result<Vec<u8>, u32> {
        run_all(name, numbers, &[text])
    }

    fn run_all(name: &str, numbers: &[f64], bytes: &[&[u8]]) -> Result<Vec<u8>, u32> {
        let wanted = |d: &&Descriptor| {
            // SAFETY: table names are constant C strings.
            unsafe { CStr::from_ptr(d.js_global_name) }.to_str() == Ok(name)
        };
        let kernel = TABLE.iter().find(wanted).unwrap();
        let slices: Vec<Slice> =
            bytes.iter().map(|b| Slice { data: b.as_ptr(), len: b.len() }).collect();
        // SAFETY: the pointers and counts describe live arrays, and the buffer is freed once.
        unsafe {
            let out =
                (kernel.invoke)(numbers.as_ptr(), numbers.len(), slices.as_ptr(), slices.len());
            if out.status != 0 {
                return Err(out.status);
            }
            let bytes = std::slice::from_raw_parts(out.data, out.len).to_vec();
            three_live_sim_kernel_free(out.data, out.capacity);
            Ok(bytes)
        }
    }

    fn numbers(bytes: &[u8]) -> Vec<f64> {
        bytes.chunks_exact(8).map(|b| f64::from_ne_bytes(b.try_into().unwrap())).collect()
    }

    #[test]
    fn a_script_can_run_a_scene() {
        let scene = br#"{"prefabs": [{"name": "drone"}], "entities": [{"prefab": "drone"}]}"#;
        let made = run("__three_live_sim_create", &[], scene).unwrap();
        let made: serde_json::Value = serde_json::from_slice(&made).unwrap();
        let handle = made["handle"].as_f64().unwrap();
        // One command: give the drone a velocity of 60 m/s along X, which is 1 m per tick.
        let request = doubles(&[0.0, 0.0, 0.0, 1.0, 4.0, 1.0, 60.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
        let state = numbers(&run("__three_live_sim_tick", &[handle], &request).unwrap());
        assert_eq!(state.len(), HEADER_LEN + ENTITY_LEN);
        assert!((state[HEADER_LEN + 2] - 1.0).abs() < 1e-6);
        let pose = run("__three_live_sim_pose", &[handle], &[]).unwrap();
        assert_eq!(pose.len(), POSE_LEN * 4);
        let camera = doubles(&[1.0, 2.0]);
        let frame = run_all("__three_live_sim_frame", &[handle], &[&camera, b"{}"]).unwrap();
        assert_eq!(frame.len(), 12 + 2 * 4 + pose.len() + 2);
        assert_eq!(frame[4..12], [2, 0, 0, 0, POSE_LEN as u8, 0, 0, 0]);
        assert!(frame.ends_with(b"{}"));
        let two = numbers(&run("__three_live_sim_random", &[handle, 2.0], &[]).unwrap());
        assert!(two.len() == 2 && two[0] != two[1]);
        let hash = run("__three_live_sim_inspect", &[handle], br#"{"get": "hash"}"#).unwrap();
        assert!(hash.starts_with(br#"{"hash":"#));
        assert!(run("__three_live_sim_control", &[handle, 3.0], &[]).is_ok());
        assert!(run("__three_live_sim_tick", &[handle], &request).is_err());
        assert!(run("__three_live_sim_tick", &[handle], &[1, 2]).is_err());
        assert!(run("__three_live_sim_advance", &[], &[]).is_err());
        let refused = run("__three_live_sim_create", &[], b"{}").unwrap();
        assert!(String::from_utf8(refused).unwrap().contains("prefabs"));
    }
}
