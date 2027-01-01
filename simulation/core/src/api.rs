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

//! C ABI, used directly on Android and iOS and through WebAssembly on the web. **Experimental**:
//! it may change until the first stable release. `include/three_live_sim.h` describes it.
//!
//! The host owns the shared buffer and passes it on every call. `kernels.rs` offers the same
//! operations to scripts.

use crate::native_layer::{guard, shared_buffer, HandleTable, ERR_ARGUMENT, ERR_HANDLE, OK};
use crate::reach::reach;
use crate::scene::{Scene, MAX_CAPACITY};
use crate::world::{Command, Input, World, MAX_EVENTS};
use serde_json::json;

/// Changes whenever a function or the layout below does.
pub const API_VERSION: u32 = 1;

/// Version of the functions and buffer layout, for hosts to check before anything else.
#[no_mangle]
pub extern "C" fn three_live_sim_version() -> u32 {
    API_VERSION
}

/// The shared buffer is doubles: a header, then entities, events, and commands.
pub const HEADER_LEN: usize = 32;
pub const ENTITY_LEN: usize = 12;
pub const EVENT_LEN: usize = 8;
pub const COMMAND_LEN: usize = 8;
pub const MAX_COMMANDS: usize = 256;
/// Floats per entity written by `pose`.
pub const POSE_LEN: usize = 12;

// Header fields the host writes before a tick.
const MOVE_X: usize = 0;
const MOVE_Z: usize = 1;
const JUMP: usize = 2;
const COMMAND_COUNT: usize = 3;
// Header fields a tick writes.
const TICK: usize = 16;
const SLOT_COUNT: usize = 17;
const EVENT_COUNT: usize = 18;
const EVENTS_DROPPED: usize = 19;
const CHARACTER: usize = 20;
const GROUNDED: usize = 21;
const COMMANDS_REJECTED: usize = 22;
const SLOWED: usize = 23;

pub(crate) struct Session {
    pub world: World,
    start: World,
    saved: Option<World>,
}

pub(crate) static SESSIONS: HandleTable<Session> = HandleTable::new();

/// # Safety
/// `data` must be null or point to `len` readable bytes.
unsafe fn bytes<'a>(data: *const u8, len: usize) -> Option<&'a [u8]> {
    if data.is_null() || len > isize::MAX as usize {
        return None;
    }
    // SAFETY: the caller promises `len` readable bytes.
    Some(unsafe { std::slice::from_raw_parts(data, len) })
}

/// Copies as much of `text` as fits and returns its full length.
///
/// # Safety
/// `out` must be null or point to `cap` writable bytes.
unsafe fn copy_out(text: &str, out: *mut u8, cap: usize) -> i32 {
    if !out.is_null() {
        // SAFETY: the caller promises `cap` writable bytes, and the two can't overlap.
        unsafe { std::ptr::copy_nonoverlapping(text.as_ptr(), out, text.len().min(cap)) };
    }
    text.len().min(i32::MAX as usize) as i32
}

/// Loads a scene from UTF-8 JSON and returns a handle, or a negative error code after writing a
/// message of up to `message_cap` bytes to `message`, padded with zeros.
///
/// # Safety
/// `json` must point to `len` bytes, and `message` be null or point to `message_cap` bytes.
#[no_mangle]
pub unsafe extern "C" fn three_live_sim_create(
    json: *const u8,
    len: usize,
    message: *mut u8,
    message_cap: usize,
) -> i64 {
    let mut handle = 0;
    let status = guard(|| {
        // SAFETY: passed on from the caller.
        let scene = match unsafe { bytes(json, len) } {
            Some(json) => Scene::from_json(json),
            None => Err("scene: no data".into()),
        };
        match scene {
            Ok(scene) => {
                let world = World::new(scene);
                handle = SESSIONS.insert(Session { start: world.clone(), world, saved: None });
                OK
            }
            Err(problem) => {
                if !message.is_null() {
                    // SAFETY: the caller promises `message_cap` writable bytes.
                    unsafe {
                        std::ptr::write_bytes(message, 0, message_cap);
                        copy_out(&problem, message, message_cap);
                    }
                }
                ERR_ARGUMENT
            }
        }
    });
    if status == OK {
        handle
    } else {
        status as i64
    }
}

pub(crate) fn layout(capacity: usize) -> (usize, usize, usize) {
    let events = HEADER_LEN + capacity * ENTITY_LEN;
    let commands = events + MAX_EVENTS * EVENT_LEN;
    (events, commands, commands + MAX_COMMANDS * COMMAND_LEN)
}

/// Number of doubles the shared buffer must hold.
#[no_mangle]
pub extern "C" fn three_live_sim_buffer_len(handle: i64) -> i32 {
    SESSIONS.with(handle, |s| layout(s.world.scene().capacity).2 as i32)
}

/// Adds real time, in seconds, and returns how many ticks to run now: at most `most`. Time that
/// doesn't fit is given up, so the simulation slows down rather than skipping a tick.
#[no_mangle]
pub extern "C" fn three_live_sim_advance(handle: i64, dt: f64, most: u32) -> i32 {
    SESSIONS.with(handle, |s| s.world.advance(dt, most.min(i32::MAX as u32)) as i32)
}

/// Runs `f` with the session and its buffer, then writes the results.
///
/// # Safety
/// `data` must be null or point to `len` doubles that nothing else uses during the call.
unsafe fn with_buffer(
    handle: i64,
    data: *mut f64,
    len: usize,
    f: impl FnOnce(&mut Session, &mut [f64]) -> i32,
) -> i32 {
    SESSIONS.with(handle, |session| {
        // SAFETY: passed on from the caller.
        let Some(data) = (unsafe { shared_buffer(data, len) }) else { return ERR_ARGUMENT };
        if data.len() < layout(session.world.scene().capacity).2 {
            return ERR_ARGUMENT;
        }
        let status = f(session, data);
        if status == OK {
            write(&session.world, data);
        }
        status
    })
}

pub(crate) fn write(world: &World, data: &mut [f64]) {
    let (events_at, _, _) = layout(world.scene().capacity);
    data[JUMP] = 0.0;
    data[COMMAND_COUNT] = 0.0;
    data[TICK] = world.tick_count() as f64;
    data[SLOT_COUNT] = world.slots().len() as f64;
    data[EVENT_COUNT] = world.events().len() as f64;
    data[EVENTS_DROPPED] = world.events_dropped() as f64;
    data[CHARACTER] = world.character().unwrap_or(0) as f64;
    data[GROUNDED] = f64::from(world.grounded());
    data[COMMANDS_REJECTED] = world.commands_rejected() as f64;
    data[SLOWED] = world.slowed();
    let records = data[HEADER_LEN..events_at].chunks_exact_mut(ENTITY_LEN);
    for (slot, (e, out)) in world.slots().iter().zip(records).enumerate() {
        out[0] = if e.live { world.id(slot) as f64 } else { 0.0 };
        out[1] = e.prefab as f64;
        let numbers = e.position.iter().chain(&e.rotation).chain(&e.velocity);
        out[2..].iter_mut().zip(numbers).for_each(|(o, n)| *o = *n as f64);
    }
    for (event, out) in world.events().iter().zip(data[events_at..].chunks_exact_mut(EVENT_LEN)) {
        out.copy_from_slice(&[
            event.kind as i32 as f64,
            event.a as f64,
            event.b as f64,
            event.at[0] as f64,
            event.at[1] as f64,
            event.at[2] as f64,
            event.amount as f64,
            0.0,
        ]);
    }
}

fn read_command(c: &[f64]) -> Option<Command> {
    let at = [c[2] as f32, c[3] as f32, c[4] as f32];
    if !at.iter().all(|v| v.is_finite()) {
        return None;
    }
    let entity = c[1] as u32;
    Some(match c[0] as i32 {
        1 => Command::Spawn { prefab: entity, at, token: c[5] as f32 },
        2 => Command::Remove { entity },
        3 => Command::Place { entity, at },
        4 => Command::SetVelocity { entity, velocity: at },
        _ => return None,
    })
}

/// Runs one tick: reads the input and commands from the buffer, then writes entities and events.
///
/// # Safety
/// `data` must point to `len` doubles that nothing else uses during the call.
#[no_mangle]
pub unsafe extern "C" fn three_live_sim_tick(handle: i64, data: *mut f64, len: usize) -> i32 {
    let run = |session: &mut Session, data: &mut [f64]| {
        let (_, commands_at, end) = layout(session.world.scene().capacity);
        let count = data[COMMAND_COUNT];
        if !(0.0..=MAX_COMMANDS as f64).contains(&count) {
            return ERR_ARGUMENT;
        }
        let list = data[commands_at..end].chunks_exact(COMMAND_LEN).take(count as usize);
        let Some(commands) = list.map(read_command).collect::<Option<Vec<_>>>() else {
            return ERR_ARGUMENT;
        };
        let finite = |v: f64| if v.is_finite() { v as f32 } else { 0.0 };
        let input = Input {
            move_x: finite(data[MOVE_X]),
            move_z: finite(data[MOVE_Z]),
            jump: data[JUMP] != 0.0,
        };
        session.world.tick(input, &commands);
        OK
    };
    // SAFETY: passed on from the caller.
    unsafe { with_buffer(handle, data, len, run) }
}

/// Writes where to draw each entity now, between the last two ticks, and returns how many slots
/// there are. Each slot is 12 floats: prefab index plus one (0 if empty), generation, position,
/// rotation, and scale along each axis.
///
/// # Safety
/// `out` must point to `len` floats.
#[no_mangle]
pub unsafe extern "C" fn three_live_sim_pose(handle: i64, out: *mut f32, len: usize) -> i32 {
    SESSIONS.with(handle, |session| {
        let world = &session.world;
        let slots = world.slots();
        if out.is_null() || len < slots.len() * POSE_LEN {
            return ERR_ARGUMENT;
        }
        // SAFETY: the caller promises `len` floats.
        write_poses(world, unsafe { std::slice::from_raw_parts_mut(out, len) });
        slots.len() as i32
    })
}

/// Fills 12 floats per slot, as for [`three_live_sim_pose`].
pub(crate) fn write_poses(world: &World, out: &mut [f32]) {
    let blend = world.blend();
    for (slot, (e, o)) in world.slots().iter().zip(out.chunks_exact_mut(POSE_LEN)).enumerate() {
        let (p, r) = world.pose(slot, blend);
        o[0] = if e.live { e.prefab as f32 + 1.0 } else { 0.0 };
        o[1] = world.generation(slot) as f32;
        o[2..5].copy_from_slice(&p);
        o[5..9].copy_from_slice(&r);
        o[9..12].copy_from_slice(&e.scale);
    }
}

/// Puts everything back where it started. Also fills a new buffer.
///
/// # Safety
/// As for [`three_live_sim_tick`].
#[no_mangle]
pub unsafe extern "C" fn three_live_sim_reset(handle: i64, data: *mut f64, len: usize) -> i32 {
    let run = |s: &mut Session, _: &mut [f64]| {
        s.world = s.start.clone();
        OK
    };
    // SAFETY: passed on from the caller.
    unsafe { with_buffer(handle, data, len, run) }
}

/// Keeps a copy of the current state for [`three_live_sim_restore`], replacing any earlier one.
#[no_mangle]
pub extern "C" fn three_live_sim_save(handle: i64) -> i32 {
    SESSIONS.with(handle, |s| {
        s.saved = Some(s.world.clone());
        OK
    })
}

/// Goes back to the saved state, or reports [`ERR_ARGUMENT`] if there is none.
///
/// # Safety
/// As for [`three_live_sim_tick`].
#[no_mangle]
pub unsafe extern "C" fn three_live_sim_restore(handle: i64, data: *mut f64, len: usize) -> i32 {
    let run = |s: &mut Session, _: &mut [f64]| match &s.saved {
        Some(saved) => {
            s.world = saved.clone();
            OK
        }
        None => ERR_ARGUMENT,
    };
    // SAFETY: passed on from the caller.
    unsafe { with_buffer(handle, data, len, run) }
}

/// The scene's next random number, from 0 up to but not including 1. Not a number if the handle
/// is no longer valid.
#[no_mangle]
pub extern "C" fn three_live_sim_random(handle: i64) -> f64 {
    let mut value = f64::NAN;
    SESSIONS.with(handle, |s| {
        value = s.world.random();
        OK
    });
    value
}

/// Math functions whose results are the same on every platform, which JavaScript's are not.
#[no_mangle]
pub extern "C" fn three_live_sim_math(function: u32, a: f64, b: f64) -> f64 {
    match function {
        0 => libm::sin(a),
        1 => libm::cos(a),
        2 => libm::tan(a),
        3 => libm::asin(a),
        4 => libm::acos(a),
        5 => libm::atan(a),
        6 => libm::atan2(a, b),
        7 => libm::exp(a),
        8 => libm::log(a),
        9 => libm::pow(a, b),
        _ => f64::NAN,
    }
}

/// Answers a question about the scene. The request and the answer are JSON:
/// `{"get": "entities"}`, `{"get": "reach", "target": "<name>"}`, or `{"get": "hash"}`. Returns
/// the length of the answer; if that is more than `cap`, call again with more room.
///
/// # Safety
/// `request` must point to `len` bytes, and `out` be null or point to `cap` bytes.
#[no_mangle]
pub unsafe extern "C" fn three_live_sim_inspect(
    handle: i64,
    request: *const u8,
    len: usize,
    out: *mut u8,
    cap: usize,
) -> i32 {
    // SAFETY: passed on from the caller.
    let Some(request) = (unsafe { bytes(request, len) }) else { return ERR_ARGUMENT };
    SESSIONS.with(handle, |session| {
        let answer = inspect(&session.world, request);
        // SAFETY: passed on from the caller.
        unsafe { copy_out(&answer.to_string(), out, cap) }
    })
}

/// Answers a request for [`three_live_sim_inspect`].
pub(crate) fn inspect(world: &World, request: &[u8]) -> serde_json::Value {
    let request: serde_json::Value = match serde_json::from_slice(request) {
        Ok(request) => request,
        Err(e) => return json!({"error": format!("request: {e}")}),
    };
    match request["get"].as_str() {
        Some("entities") => {
            let live = world.slots().iter().enumerate().filter(|(_, e)| e.live);
            let list: Vec<_> = live
                .map(|(slot, e)| {
                    let prefab = &world.scene().prefabs[e.prefab as usize];
                    let mut item = json!({
                        "id": world.id(slot),
                        "name": e.name,
                        "prefab": prefab.name,
                        "body": prefab.body.name(),
                        "at": e.position,
                        "velocity": e.velocity,
                    });
                    if let Some(source) = &e.source {
                        item["source"] = source.as_str().into();
                    }
                    if world.character == Some(slot) {
                        item["grounded"] = world.grounded().into();
                    }
                    item
                })
                .collect();
            json!({"tick": world.tick_count(), "entities": list})
        }
        Some("reach") => match reach(world, request["target"].as_str().unwrap_or_default()) {
            Ok(result) => json!(result),
            Err(problem) => json!({"error": problem}),
        },
        // As text, because JavaScript numbers can't hold 64 bits.
        Some("hash") => json!({"hash": format!("{:016x}", world.state_hash())}),
        _ => json!({"error": "request: 'get' must be entities, reach, or hash"}),
    }
}

/// Frees the scene. Later calls with its handle report an error and do nothing else.
#[no_mangle]
pub extern "C" fn three_live_sim_dispose(handle: i64) -> i32 {
    guard(|| if SESSIONS.remove(handle) { OK } else { ERR_HANDLE })
}

/// Reserves `len` bytes, aligned for doubles, in WebAssembly memory. JavaScript can't otherwise
/// share memory with the functions above.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn three_live_sim_alloc(len: usize) -> *mut u8 {
    let words = vec![0u64; len.div_ceil(8).max(1)].into_boxed_slice();
    Box::into_raw(words).cast()
}

/// Frees memory from [`three_live_sim_alloc`].
///
/// # Safety
/// `data` and `len` must be exactly what was returned by and passed to that function.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn three_live_sim_free(data: *mut u8, len: usize) {
    let words = std::ptr::slice_from_raw_parts_mut(data.cast::<u64>(), len.div_ceil(8).max(1));
    // SAFETY: the same pointer and length that `three_live_sim_alloc` leaked.
    drop(unsafe { Box::from_raw(words) });
}

const _: () = assert!(MAX_CAPACITY < 1 << 13, "slots must fit in an entity id");
