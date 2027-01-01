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

//! C functions for the simulation, used directly by Swift and through JNI by Kotlin.
//!
//! The host owns one buffer of doubles per world, sized by [`three_live_kernel_sim_buffer_len`]:
//! a header, then one record per body, then the events of the latest step. Its layout is also
//! written down in `three_live_kernels.h` and `ThreeLiveNativeSim.kt`; raise
//! [`LAYOUT_VERSION`] whenever it changes, so that mismatched builds refuse to run together.

use super::json::Json;
use super::math::{Quat, Vec3};
use super::traits::CameraMode;
use super::world::{Body, Config, Event, Input, LoadError, World};
use crate::native_layer::{guard, shared_buffer, HandleTable, ERR_ARGUMENT, ERR_HANDLE, OK};

/// Version of the buffer layout below.
pub const LAYOUT_VERSION: i32 = 1;
/// The scene uses a frozen feature, so it has to run on the original code.
pub const ERR_USES_FROZEN_FEATURES: i32 = -5;

/// Doubles before the first body.
pub const HEADER_LEN: usize = 32;
/// Doubles per body.
pub const BODY_LEN: usize = 40;
/// Doubles per event.
pub const EVENT_LEN: usize = 8;

// Header fields the host writes before a step.
const H_MOVE_X: usize = 0;
const H_MOVE_Z: usize = 1;
const H_SPRINT: usize = 2;
/// Also cleared by a step once the character has jumped.
const H_JUMP: usize = 3;
const H_HEAD_POS: usize = 4;
const H_HEAD_QUAT: usize = 7;
const H_XR_ACTIVE: usize = 11;
const H_RIGID_BODIES: usize = 12;
// Header fields a step writes.
const H_TIME_MS: usize = 16;
const H_CHARACTER: usize = 17;
const H_EVENT_COUNT: usize = 18;
const H_EVENTS_DROPPED: usize = 19;
/// 0 for no camera, 1 for third person, 2 for first person, 3 for top down.
const H_CAMERA_MODE: usize = 20;
const H_CAMERA_TARGET: usize = 21;
const H_CAMERA_PHI: usize = 24;
const H_CAMERA_DISTANCE: usize = 25;
/// Not a number unless the camera is first person.
const H_CAMERA_THETA: usize = 26;
const H_GROUNDED: usize = 27;
const H_FALL_VELOCITY: usize = 28;
const H_ACCUMULATOR: usize = 29;
const H_CLIP: usize = 30;
const H_CAMERA_ENGAGED: usize = 31;

// Body fields the host may change between steps.
const B_POS: usize = 0;
const B_YAW: usize = 3;
const B_ROT: usize = 4;
const B_VEL: usize = 8;
const B_HIDDEN: usize = 11;
// Body fields a step writes.
const B_VIEW_HIDDEN: usize = 12;
const B_WORLD_QUAT: usize = 13;
// The solver's own state. Hosts only need it to hand a running scene over to the original code.
const B_SLEEPING: usize = 17;
const B_SLEEP_TICKS: usize = 18;
const B_ANG_VEL: usize = 19;
const B_HAS_STATE: usize = 22;
const B_HAS_JOINT: usize = 23;
const B_JOINT_TARGET_ANCHOR: usize = 24;
const B_JOINT_WORLD_ANCHOR: usize = 27;
const B_JOINT_REST_LEN: usize = 30;
const B_JOINT_ANGLE: usize = 31;
const B_JOINT_OMEGA: usize = 32;
const B_JOINT_SLIDE_POS: usize = 33;
const B_JOINT_SLIDE_VEL: usize = 34;
const B_JOINT_OMEGA_VEC: usize = 35;

static WORLDS: HandleTable<World> = HandleTable::new();

fn get<const N: usize>(b: &[f64], at: usize) -> [f64; N] {
    std::array::from_fn(|i| b[at + i])
}

fn put(b: &mut [f64], at: usize, v: &[f64]) {
    b[at..at + v.len()].copy_from_slice(v);
}

fn flag(v: bool) -> f64 {
    v as u8 as f64
}

fn buffer_len(w: &World) -> usize {
    HEADER_LEN + w.bodies.len() * BODY_LEN + w.event_capacity * EVENT_LEN
}

fn read_input(w: &mut World, buf: &[f64]) {
    w.input = Input {
        move_x: buf[H_MOVE_X],
        move_z: buf[H_MOVE_Z],
        sprint: buf[H_SPRINT] != 0.0,
        jump: buf[H_JUMP] != 0.0,
        head_pos: get::<3>(buf, H_HEAD_POS) as Vec3,
        head_quat: get::<4>(buf, H_HEAD_QUAT) as Quat,
        xr_active: buf[H_XR_ACTIVE] != 0.0,
        rigid_bodies_enabled: buf[H_RIGID_BODIES] != 0.0,
    };
}

fn read_body(b: &mut Body, r: &[f64]) {
    b.pos = get(r, B_POS);
    b.yaw = r[B_YAW];
    b.rot = get(r, B_ROT);
    b.vel = get(r, B_VEL);
    b.hidden = r[B_HIDDEN] != 0.0;
}

fn write_body(b: &Body, r: &mut [f64]) {
    put(r, B_POS, &b.pos);
    r[B_YAW] = b.yaw;
    put(r, B_ROT, &b.rot);
    put(r, B_VEL, &b.vel);
    r[B_HIDDEN] = flag(b.hidden);
    r[B_VIEW_HIDDEN] = flag(b.view_hidden);
    put(r, B_WORLD_QUAT, &b.world_quat());
    let st = b.state.unwrap_or_default();
    r[B_HAS_STATE] = flag(b.state.is_some());
    r[B_SLEEPING] = flag(st.sleeping);
    r[B_SLEEP_TICKS] = st.sleep_ticks as f64;
    put(r, B_ANG_VEL, &st.ang_vel);
    r[B_HAS_JOINT] = flag(b.joint_state.is_some());
    let js = b.joint_state.unwrap_or_default();
    put(r, B_JOINT_TARGET_ANCHOR, &js.target_local_anchor);
    put(r, B_JOINT_WORLD_ANCHOR, &js.world_anchor);
    r[B_JOINT_REST_LEN] = js.rest_len;
    r[B_JOINT_ANGLE] = js.angle;
    r[B_JOINT_OMEGA] = js.omega;
    r[B_JOINT_SLIDE_POS] = js.slide_pos;
    r[B_JOINT_SLIDE_VEL] = js.slide_vel;
    put(r, B_JOINT_OMEGA_VEC, &js.omega_vec);
}

fn write_camera(w: &World, buf: &mut [f64]) {
    let rig = w.camera_rig();
    buf[H_CAMERA_MODE] = match rig.map(|r| r.mode) {
        Some(CameraMode::ThirdPerson) => 1.0,
        Some(CameraMode::FirstPerson) => 2.0,
        Some(CameraMode::TopDown) => 3.0,
        Some(CameraMode::Fixed) | None => 0.0,
    };
    let Some(rig) = rig else { return };
    put(buf, H_CAMERA_TARGET, &rig.target);
    buf[H_CAMERA_PHI] = rig.phi_deg;
    buf[H_CAMERA_DISTANCE] = rig.distance;
    buf[H_CAMERA_THETA] = rig.theta_deg.unwrap_or(f64::NAN);
}

fn write_event(e: &Event, r: &mut [f64]) {
    let [x, y, z] = e.v;
    let fields =
        [e.kind as i32 as f64, e.body as f64, e.other as f64, x, y, z, e.amount, e.time_ms];
    put(r, 0, &fields);
}

fn write_all(w: &World, buf: &mut [f64]) {
    buf[H_JUMP] = flag(w.input.jump);
    buf[H_TIME_MS] = w.time_ms;
    buf[H_CHARACTER] = w.character.map_or(-1.0, |i| i as f64);
    buf[H_EVENT_COUNT] = w.events.len() as f64;
    buf[H_EVENTS_DROPPED] = w.dropped_events as f64;
    buf[H_ACCUMULATOR] = w.accumulator;
    let st = w.character_state;
    buf[H_GROUNDED] = flag(st.is_none_or(|s| s.grounded));
    buf[H_FALL_VELOCITY] = st.map_or(0.0, |s| s.vy);
    buf[H_CLIP] = st.and_then(|s| s.clip).map_or(-1.0, |c| c as f64);
    buf[H_CAMERA_ENGAGED] = flag(st.is_some_and(|s| s.camera_engaged));
    write_camera(w, buf);
    let (bodies, events) = buf[HEADER_LEN..].split_at_mut(w.bodies.len() * BODY_LEN);
    for (b, r) in w.bodies.iter().zip(bodies.as_chunks_mut::<BODY_LEN>().0) {
        write_body(b, r);
    }
    for (e, r) in w.events.iter().zip(events.as_chunks_mut::<EVENT_LEN>().0) {
        write_event(e, r);
    }
}

/// Runs `f` on a world and its buffer, with the host's changes to the bodies applied first.
///
/// # Safety
/// `data` must be null or point to `len` writable doubles that nothing else is using.
unsafe fn with_buffer(
    handle: i64,
    data: *mut f64,
    len: usize,
    f: impl FnOnce(&mut World, &mut [f64]) -> i32,
) -> i32 {
    // SAFETY: passed on from the caller.
    let Some(buf) = (unsafe { shared_buffer(data, len) }) else { return ERR_ARGUMENT };
    WORLDS.with(handle, |w| {
        if buf.len() < buffer_len(w) {
            return ERR_ARGUMENT;
        }
        for (b, r) in w.bodies.iter_mut().zip(buf[HEADER_LEN..].as_chunks::<BODY_LEN>().0) {
            read_body(b, r);
        }
        f(w, buf)
    })
}

/// Parses UTF-8 JSON from the host.
///
/// # Safety
/// `data` must be null or point to `len` readable bytes.
unsafe fn read_json(data: *const u8, len: usize) -> Option<Json> {
    if data.is_null() || len > isize::MAX as usize {
        return None;
    }
    // SAFETY: null and size were checked above; the caller guarantees the rest.
    let bytes = unsafe { std::slice::from_raw_parts(data, len) };
    Json::parse(std::str::from_utf8(bytes).ok()?)
}

/// Returns [`LAYOUT_VERSION`].
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_sim_layout_version() -> i32 {
    LAYOUT_VERSION
}

/// Creates a world from a JSON scene description (see [`World::from_json`]). Returns its handle,
/// or a negative error code.
///
/// # Safety
/// `json` must be null or point to `len` readable bytes.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_sim_create(json: *const u8, len: usize) -> i64 {
    let mut handle = 0;
    let status = guard(|| {
        // SAFETY: passed on from the caller.
        let Some(json) = (unsafe { read_json(json, len) }) else { return ERR_ARGUMENT };
        match World::from_json(&json) {
            Ok(world) => {
                handle = WORLDS.insert(world);
                OK
            }
            Err(LoadError::Invalid) => ERR_ARGUMENT,
            Err(LoadError::UsesFrozenFeatures) => ERR_USES_FROZEN_FEATURES,
        }
    });
    if status == OK {
        handle
    } else {
        status as i64
    }
}

/// Number of doubles a world's buffer must hold. Never changes for a world.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_sim_buffer_len(handle: i64) -> i32 {
    WORLDS.with(handle, |w| buffer_len(w).try_into().unwrap_or(ERR_ARGUMENT))
}

/// Applies host settings from JSON (see [`Config::from_json`]).
///
/// # Safety
/// `json` must be null or point to `len` readable bytes.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_sim_configure(
    handle: i64,
    json: *const u8,
    len: usize,
) -> i32 {
    // SAFETY: passed on from the caller.
    let Some(json) = (unsafe { read_json(json, len) }) else { return ERR_ARGUMENT };
    WORLDS.with(handle, |w| {
        w.config = Config::from_json(&json);
        OK
    })
}

/// Advances a world by `dt` seconds of real time. Returns the number of events written.
///
/// # Safety
/// `data` must be null or point to `len` writable doubles that nothing else is using.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_sim_step(
    handle: i64,
    dt: f64,
    data: *mut f64,
    len: usize,
) -> i32 {
    // SAFETY: passed on from the caller.
    unsafe {
        with_buffer(handle, data, len, |w, buf| {
            read_input(w, buf);
            w.advance(dt);
            write_all(w, buf);
            w.events.len() as i32
        })
    }
}

/// Returns everything to its starting state and writes that to the buffer. Hosts also call this
/// once after creating a world, to fill the buffer for the first time.
///
/// # Safety
/// `data` must be null or point to `len` writable doubles that nothing else is using.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_sim_reset(
    handle: i64,
    data: *mut f64,
    len: usize,
) -> i32 {
    // SAFETY: passed on from the caller.
    unsafe {
        with_buffer(handle, data, len, |w, buf| {
            w.reset();
            write_all(w, buf);
            OK
        })
    }
}

/// Updates the camera fields after the host changed a setting or moved the character.
///
/// # Safety
/// `data` must be null or point to `len` writable doubles that nothing else is using.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_sim_update_camera(
    handle: i64,
    data: *mut f64,
    len: usize,
) -> i32 {
    // SAFETY: passed on from the caller.
    unsafe {
        with_buffer(handle, data, len, |w, buf| {
            write_camera(w, buf);
            OK
        })
    }
}

/// Pushes one body. Returns 1 if it can be pushed and 0 if not.
///
/// # Safety
/// `data` must be null or point to `len` writable doubles that nothing else is using.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_sim_impulse(
    handle: i64,
    data: *mut f64,
    len: usize,
    body: i32,
    x: f64,
    y: f64,
    z: f64,
) -> i32 {
    // SAFETY: passed on from the caller.
    unsafe {
        with_buffer(handle, data, len, |w, buf| {
            let Some(i) = usize::try_from(body).ok().filter(|&i| i < w.bodies.len()) else {
                return ERR_ARGUMENT;
            };
            let pushed = w.apply_impulse(i, [x, y, z]);
            write_body(&w.bodies[i], &mut buf[HEADER_LEN + i * BODY_LEN..][..BODY_LEN]);
            pushed as i32
        })
    }
}

/// Frees a world. Its handle stops working.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_sim_dispose(handle: i64) -> i32 {
    guard(|| if WORLDS.remove(handle) { OK } else { ERR_HANDLE })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_layer::ERR_PANIC;

    const SCENE: &str = r#"{"floorY": 0, "bodies": [
        {"name": "Ball", "pos": [0, 2, 0], "half": [0.25, 0.25, 0.25], "xr": {"rigidBody": true}},
        {"name": "Hero", "pos": [3, 0, 0], "half": [0.25, 0.5, 0.25], "center": [0, 0.5, 0],
         "xr": {"character": {"clips": {"walk": "Walk"}}}},
        {"name": "Pad", "pos": [0, 0.5, 0], "xr": {"zone": {"size": 2}}}]}"#;

    fn create(scene: &str) -> i64 {
        unsafe { three_live_kernel_sim_create(scene.as_ptr(), scene.len()) }
    }

    fn open(scene: &str) -> (i64, Vec<f64>) {
        let h = create(scene);
        assert!(h > 0);
        let mut buf = vec![0.0; three_live_kernel_sim_buffer_len(h) as usize];
        assert_eq!(unsafe { three_live_kernel_sim_reset(h, buf.as_mut_ptr(), buf.len()) }, OK);
        buf[H_HEAD_QUAT + 3] = 1.0;
        buf[H_RIGID_BODIES] = 1.0;
        (h, buf)
    }

    fn step(h: i64, buf: &mut [f64]) -> i32 {
        unsafe { three_live_kernel_sim_step(h, 1.0 / 60.0, buf.as_mut_ptr(), buf.len()) }
    }

    fn body(buf: &[f64], i: usize) -> &[f64] {
        &buf[HEADER_LEN + i * BODY_LEN..][..BODY_LEN]
    }

    #[test]
    fn steps_through_a_shared_buffer() {
        let (h, mut buf) = open(SCENE);
        assert_eq!(body(&buf, 0)[..3], [0.0, 2.0, 0.0]);
        buf[H_MOVE_X] = 1.0;
        let mut kinds = Vec::new();
        for _ in 0..60 {
            let n = step(h, &mut buf);
            assert_eq!(n as f64, buf[H_EVENT_COUNT]);
            let events = &buf[HEADER_LEN + 3 * BODY_LEN..];
            kinds.extend(events.chunks(EVENT_LEN).take(n as usize).map(|e| (e[0], e[1], e[2])));
        }
        assert!(body(&buf, 0)[1] < 1.0, "the ball fell");
        assert!(body(&buf, 1)[0] > 4.0, "the character walked");
        assert_eq!(buf[H_CHARACTER], 1.0);
        assert_eq!(buf[H_CAMERA_MODE], 1.0);
        assert!((buf[H_TIME_MS] - 1000.0).abs() < 1e-6);
        assert!(kinds.contains(&(3.0, 0.0, -1.0)), "the ball hit the ground: {kinds:?}");
        assert!(kinds.contains(&(5.0, 2.0, 0.0)), "the ball entered the zone: {kinds:?}");
        assert!(kinds.contains(&(7.0, 1.0, -1.0)), "the walk clip started: {kinds:?}");
        assert_eq!(three_live_kernel_sim_dispose(h), OK);
    }

    #[test]
    fn host_changes_to_bodies_take_effect() {
        let (h, mut buf) = open(SCENE);
        buf[HEADER_LEN + B_POS] = 9.0;
        buf[HEADER_LEN + B_VEL + 1] = 5.0;
        step(h, &mut buf);
        assert_eq!(body(&buf, 0)[0], 9.0);
        let args = (buf.as_mut_ptr(), buf.len());
        let push =
            |i| unsafe { three_live_kernel_sim_impulse(h, args.0, args.1, i, 2.0, 0.0, 0.0) };
        assert_eq!((push(0), push(1), push(3), push(-1)), (1, 0, ERR_ARGUMENT, ERR_ARGUMENT));
        assert_eq!(body(&buf, 0)[B_VEL], 2.0);
        let config = r#"{"characterMode": "top-down"}"#;
        step(h, &mut buf);
        unsafe {
            assert_eq!(three_live_kernel_sim_configure(h, config.as_ptr(), config.len()), OK);
            assert_eq!(three_live_kernel_sim_update_camera(h, buf.as_mut_ptr(), buf.len()), OK);
        }
        assert_eq!(buf[H_CAMERA_MODE], 3.0);
        three_live_kernel_sim_dispose(h);
    }

    #[test]
    fn calls_after_dispose_do_nothing() {
        let (h, mut buf) = open(SCENE);
        assert_eq!(three_live_kernel_sim_dispose(h), OK);
        let before = buf.clone();
        assert_eq!(step(h, &mut buf), ERR_HANDLE);
        assert_eq!(buf, before);
        assert_eq!(three_live_kernel_sim_dispose(h), ERR_HANDLE);
        assert_eq!(three_live_kernel_sim_buffer_len(h), ERR_HANDLE);
    }

    #[test]
    fn bad_input_is_refused() {
        assert_eq!(create("{"), ERR_ARGUMENT as i64);
        assert_eq!(create(r#"{"bodies": [{"xr": {"zone": true}}]}"#), ERR_ARGUMENT as i64);
        assert_eq!(create(r#"{"bodies": 3}"#), ERR_ARGUMENT as i64);
        for frozen in ["agent", "integrity", "spawner", "objective"] {
            let s = format!(r#"{{"bodies": [{{"pos": [0,0,0], "xr": {{"{frozen}": {{}}}}}}]}}"#);
            assert_eq!(create(&s), ERR_USES_FROZEN_FEATURES as i64, "{frozen}");
        }
        let (h, mut buf) = open(SCENE);
        let short = buf.len() - 1;
        assert_eq!(step(h, &mut buf[..short]), ERR_ARGUMENT);
        let null = unsafe { three_live_kernel_sim_step(h, 0.1, std::ptr::null_mut(), 0) };
        assert_eq!(null, ERR_ARGUMENT);
        three_live_kernel_sim_dispose(h);
    }

    #[test]
    fn strange_numbers_do_not_panic() {
        let (h, mut buf) = open(SCENE);
        for v in [f64::NAN, f64::INFINITY, -f64::INFINITY, 1e308, -0.0] {
            for i in 0..HEADER_LEN + 3 * BODY_LEN {
                let fresh = buf[i];
                buf[i] = v;
                assert_ne!(step(h, &mut buf), ERR_PANIC);
                buf[i] = fresh;
                unsafe { three_live_kernel_sim_reset(h, buf.as_mut_ptr(), buf.len()) };
            }
        }
        three_live_kernel_sim_dispose(h);
    }

    #[test]
    fn loading_and_unloading_many_times_reuses_slots() {
        for _ in 0..2000 {
            let (h, mut buf) = open(SCENE);
            step(h, &mut buf);
            assert!((h as u32) < 64, "slots are reused");
            three_live_kernel_sim_dispose(h);
        }
    }
}
