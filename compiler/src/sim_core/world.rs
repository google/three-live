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

//! The simulated world: bodies, the fixed 60 Hz step, character movement, and trigger zones.

use super::json::Json;
use super::math::*;
use super::traits::{self, BodyMode, CameraMode, Character, RigidBody, Shape, Traits};

/// Length of one simulation step in seconds.
pub const STEP: f64 = 1.0 / 60.0;
/// Most steps run for one rendered frame.
pub const MAX_SUBSTEPS: f64 = 5.0;
/// Most bodies in one world.
pub const MAX_BODIES: usize = 4096;

const CHARACTER_ACCEL: f64 = 12.0;
const CHARACTER_TURN_SPEED: f64 = 12.0;
const CHARACTER_STEP_HEIGHT: f64 = 0.05;

/// Body index meaning "the ground" or "none" in an [`Event`].
pub const NO_BODY: i32 = -1;
/// Body index meaning "the person wearing the headset" in an [`Event`].
pub const USER: i32 = -2;

/// What happened, with the codes reported to hosts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum EventKind {
    /// `body` jumped; `v` is its position.
    Jump = 1,
    /// `body` landed at `v`; `amount` is the fall speed.
    Land = 2,
    /// `body` hit `other`; `v` is the contact normal and `amount` the speed.
    Collision = 3,
    /// `body` came to rest at `v`.
    Sleep = 4,
    /// `other` entered zone `body`; `amount` is the [`Group`] code.
    ZoneEnter = 5,
    /// `other` left zone `body`; `amount` is the [`Group`] code.
    ZoneExit = 6,
    /// Character `body` switched to clip `amount` of [`traits::CLIP_STATES`].
    Clip = 7,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Event {
    pub kind: EventKind,
    pub body: i32,
    pub other: i32,
    pub v: Vec3,
    pub amount: f64,
    /// Simulated time in milliseconds.
    pub time_ms: f64,
}

/// Group names zones can watch, with the codes reported to hosts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum Group {
    Neutral = 0,
    Character = 1,
    Physics = 2,
    User = 3,
}

impl Group {
    fn name(self) -> &'static str {
        match self {
            Group::Neutral => "neutral",
            Group::Character => "character",
            Group::Physics => "physics",
            Group::User => "user",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(super) struct BodyState {
    pub ang_vel: Vec3,
    pub sleeping: bool,
    pub sleep_ticks: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(super) struct JointState {
    pub target_local_anchor: Vec3,
    pub world_anchor: Vec3,
    pub rest_len: f64,
    pub angle: f64,
    pub omega: f64,
    pub slide_pos: f64,
    pub slide_vel: f64,
    pub omega_vec: Vec3,
}

/// One simulated node.
#[derive(Debug, Clone)]
pub struct Body {
    pub name: String,
    pub traits: Traits,
    pub init_pos: Vec3,
    pub init_quat: Quat,
    init_yaw: f64,
    /// Bounding box center relative to `pos` when unrotated.
    pub center: Vec3,
    /// Bounding box half size.
    pub half: Vec3,
    pub pos: Vec3,
    /// Rotation about +Y since the start.
    pub yaw: f64,
    /// Extra rotation from joints that do not turn about +Y.
    pub rot: Quat,
    pub vel: Vec3,
    pub hidden: bool,
    /// Hidden only from the camera (a first-person character).
    pub view_hidden: bool,
    pub(super) state: Option<BodyState>,
    pub(super) joint_state: Option<JointState>,
    /// Whether something held the body up in the last step.
    pub(super) supported: bool,
    /// Bodies a joint's `target` name can refer to, in order.
    pub(super) joint_targets: Vec<usize>,
    /// Zone occupants by body index, [`USER`] for the headset, in entry order.
    inside: Vec<i32>,
}

impl Body {
    /// Bounding box center in scene space.
    pub fn world_center(&self) -> Vec3 {
        add(self.pos, rotate_y(self.center, self.yaw))
    }

    pub(super) fn aabb(&self) -> (Vec3, Vec3) {
        let c = self.world_center();
        (sub(c, self.half), add(c, self.half))
    }

    /// Height of the feet relative to `pos`.
    pub(super) fn feet_offset(&self) -> f64 {
        if self.half[1] > 0.0 {
            self.center[1] - self.half[1]
        } else {
            0.0
        }
    }

    /// Full rotation in scene space, including the authored rotation.
    pub fn world_quat(&self) -> Quat {
        quat_mul(self.delta_quat(), self.init_quat)
    }

    /// Rotation since the start.
    pub fn delta_quat(&self) -> Quat {
        let yaw = quat_from_yaw(self.yaw);
        if self.rot == IDENTITY {
            yaw
        } else {
            quat_mul(self.rot, yaw)
        }
    }

    /// Solid to characters.
    fn is_platform(&self) -> bool {
        self.traits.collidable || self.traits.rigid_body.is_some_and(|r| r.body == BodyMode::Static)
    }

    /// Rigid-body options, treating plain `collidable` nodes as fixed boxes.
    pub(super) fn physics(&self) -> Option<RigidBody> {
        self.traits.rigid_body.or_else(|| {
            (self.traits.collidable && self.traits.character.is_none()).then_some(RigidBody {
                body: BodyMode::Static,
                shape: Shape::Box,
                mass: 0.0,
                restitution: 0.25,
                friction: 0.6,
                linear_damping: 0.0,
                angular_damping: 0.0,
                gravity_scale: 0.0,
                velocity: [0.0; 3],
                angular_velocity: [0.0; 3],
                lock_rotation: true,
            })
        })
    }
}

/// Input for the next [`World::advance`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Input {
    /// Sideways movement, `-1..1`.
    pub move_x: f64,
    /// Forward movement away from the camera, `-1..1`.
    pub move_z: f64,
    pub sprint: bool,
    /// Cleared once the character has handled it.
    pub jump: bool,
    pub head_pos: Vec3,
    pub head_quat: Quat,
    /// Whether an immersive session is running.
    pub xr_active: bool,
    pub rigid_bodies_enabled: bool,
}

impl Default for Input {
    fn default() -> Self {
        Input {
            move_x: 0.0,
            move_z: 0.0,
            sprint: false,
            jump: false,
            head_pos: [0.0, 1.6, 0.0],
            head_quat: IDENTITY,
            xr_active: false,
            rigid_bodies_enabled: true,
        }
    }
}

/// Host settings that override the character's own.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Config {
    character_off: bool,
    camera_mode: Option<CameraMode>,
    engage_on_input: Option<bool>,
    speed: Option<f64>,
    jump_velocity: Option<f64>,
}

impl Config {
    /// Reads `{characterMode, characterCamera, characterSpeed, characterJump}`.
    pub fn from_json(v: &Json) -> Config {
        let word = |k: &str| {
            v.get(k).and_then(Json::str).map(|s| s.trim().to_lowercase()).unwrap_or_default()
        };
        let mode = word("characterMode");
        Config {
            character_off: mode == "none" || mode == "false",
            camera_mode: if mode == "fixed-camera" {
                Some(CameraMode::Fixed)
            } else {
                CameraMode::parse(&mode)
            },
            engage_on_input: match word("characterCamera").as_str() {
                "on-input" => Some(true),
                "immediate" => Some(false),
                _ => None,
            },
            speed: v.get("characterSpeed").and_then(Json::num).map(|s| clamp(s, 0.1, 20.0)),
            jump_velocity: v.get("characterJump").and_then(Json::num).map(|s| clamp(s, 0.0, 30.0)),
        }
    }
}

/// Where a follow camera should look.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CameraRig {
    pub mode: CameraMode,
    pub target: Vec3,
    pub phi_deg: f64,
    pub distance: f64,
    /// Starting direction for a first-person camera.
    pub theta_deg: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct CharacterState {
    pub body: usize,
    pub grounded: bool,
    pub vy: f64,
    pub clip: Option<usize>,
    pub camera_engaged: bool,
}

/// A scene being simulated.
#[derive(Debug, Clone)]
pub struct World {
    pub bodies: Vec<Body>,
    pub floor_y: f64,
    pub config: Config,
    pub input: Input,
    pub time_ms: f64,
    pub(super) accumulator: f64,
    /// The controlled character, once a step has run.
    pub character: Option<usize>,
    pub(super) character_state: Option<CharacterState>,
    pub(super) events: Vec<Event>,
    pub(super) event_capacity: usize,
    /// Events left out because the list was full.
    pub dropped_events: u32,
    pub(super) scratch: super::rigid_body::Scratch,
    tracked: Vec<(i32, Group, Vec3)>,
    occupants: Vec<i32>,
}

/// Why a scene description was not accepted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoadError {
    /// Not valid JSON, or a body is missing its position.
    Invalid,
    /// Uses a frozen feature, which only the original code supports.
    UsesFrozenFeatures,
}

impl World {
    /// Builds a world from
    /// `{"floorY": n, "bodies": [{"name", "xr", "pos", "quat", "center", "half"}]}`, where the
    /// positions are in scene space and `xr` is the node's `userData.xr`.
    pub fn from_json(v: &Json) -> Result<World, LoadError> {
        let list = v.get("bodies").and_then(Json::arr).ok_or(LoadError::Invalid)?;
        if list.len() > MAX_BODIES {
            return Err(LoadError::Invalid);
        }
        let mut bodies = Vec::with_capacity(list.len());
        for b in list {
            let xr = b.get("xr").ok_or(LoadError::Invalid)?;
            if traits::uses_frozen_features(xr) {
                return Err(LoadError::UsesFrozenFeatures);
            }
            let pos = b.get("pos").and_then(Json::vec3).ok_or(LoadError::Invalid)?;
            let vec = |k: &str| b.get(k).and_then(Json::vec3).unwrap_or_default();
            let init_quat = b.get("quat").and_then(Json::vec4).unwrap_or(IDENTITY);
            bodies.push(Body {
                name: b.get("name").and_then(Json::str).unwrap_or_default().to_string(),
                traits: traits::parse(xr),
                init_pos: pos,
                init_quat,
                init_yaw: yaw_of(init_quat),
                center: vec("center"),
                half: vec("half"),
                pos,
                yaw: 0.0,
                rot: IDENTITY,
                vel: [0.0; 3],
                hidden: false,
                view_hidden: false,
                state: None,
                joint_state: None,
                supported: false,
                joint_targets: Vec::new(),
                inside: Vec::new(),
            });
        }
        for i in 0..bodies.len() {
            let Some(joint) = &bodies[i].traits.joint else { continue };
            if !joint.target.is_empty() {
                bodies[i].joint_targets = (0..bodies.len())
                    .filter(|&k| k != i && bodies[k].name == joint.target)
                    .collect();
            }
        }
        let event_capacity = 256 + 32 * bodies.len();
        Ok(World {
            bodies,
            floor_y: v.get("floorY").and_then(Json::num).unwrap_or(0.0),
            config: Config::default(),
            input: Input::default(),
            time_ms: 0.0,
            accumulator: 0.0,
            character: None,
            character_state: None,
            events: Vec::with_capacity(event_capacity),
            event_capacity,
            dropped_events: 0,
            scratch: Default::default(),
            tracked: Vec::new(),
            occupants: Vec::new(),
        })
    }

    /// Events since the last [`World::advance`] began.
    pub fn events(&self) -> &[Event] {
        &self.events
    }

    pub(super) fn emit(&mut self, kind: EventKind, body: usize, other: i32, v: Vec3, amount: f64) {
        if self.events.len() >= self.event_capacity {
            self.dropped_events += 1;
            return;
        }
        let time_ms = self.time_ms;
        self.events.push(Event { kind, body: body as i32, other, v, amount, time_ms });
    }

    /// Runs as many fixed steps as `dt` seconds of real time call for, at most five.
    pub fn advance(&mut self, dt: f64) {
        self.events.clear();
        self.dropped_events = 0;
        if self.bodies.is_empty() {
            return;
        }
        let frame = if dt.is_finite() { clamp(dt, 0.0, 0.25) } else { 0.0 };
        self.accumulator = (self.accumulator + frame).min(STEP * MAX_SUBSTEPS);
        while self.accumulator >= STEP - 1e-9 {
            self.accumulator -= STEP;
            self.time_ms += STEP * 1000.0;
            self.step_character(STEP);
            if self.input.rigid_bodies_enabled {
                self.step_rigid_bodies(STEP);
            }
            self.step_zones();
        }
    }

    /// Puts everything back where it started.
    pub fn reset(&mut self) {
        for b in &mut self.bodies {
            b.pos = b.init_pos;
            b.yaw = 0.0;
            b.rot = IDENTITY;
            b.vel = [0.0; 3];
            b.hidden = false;
            b.state = None;
            b.joint_state = None;
            b.supported = false;
            b.inside.clear();
        }
        self.time_ms = 0.0;
        self.accumulator = 0.0;
        self.input.jump = false;
        self.events.clear();
        self.dropped_events = 0;
        if let Some(st) = &mut self.character_state {
            st.grounded = true;
            st.vy = 0.0;
            st.clip = None;
            st.camera_engaged = false;
        }
    }

    /// The character's settings with host overrides, or `None` when it is turned off.
    fn character_options(&self, body: usize) -> Option<Character> {
        let base = self.bodies[body].traits.character.as_ref()?;
        let c = &self.config;
        if c.character_off {
            return None;
        }
        let mut o = base.clone();
        o.camera_mode = c.camera_mode.unwrap_or(o.camera_mode);
        o.engage_on_input = c.engage_on_input.unwrap_or(o.engage_on_input);
        o.speed = c.speed.unwrap_or(o.speed);
        o.jump_velocity = c.jump_velocity.unwrap_or(o.jump_velocity);
        Some(o)
    }

    fn step_character(&mut self, dt: f64) {
        let mut st = match self.character_state {
            Some(st) => st,
            None => {
                self.character = None;
                let Some(body) = self.bodies.iter().position(|b| b.traits.character.is_some())
                else {
                    return;
                };
                CharacterState { body, grounded: true, vy: 0.0, clip: None, camera_engaged: false }
            }
        };
        self.character_state = Some(st);
        let i = st.body;
        let opts = self.character_options(i);
        self.character = opts.is_some().then_some(i);
        let Some(opts) = opts.filter(|_| !self.bodies[i].hidden) else {
            self.bodies[i].view_hidden = false;
            return;
        };
        self.bodies[i].view_hidden =
            opts.camera_mode == CameraMode::FirstPerson && !self.input.xr_active;

        let head_yaw = yaw_of(self.input.head_quat);
        let (fx, fz) = (-head_yaw.sin(), -head_yaw.cos());
        let finite = |v: f64| if v.is_finite() { v } else { 0.0 };
        let (mut x, mut z) = (finite(self.input.move_x), finite(self.input.move_z));
        let l = x.hypot(z);
        if l > 1.0 {
            x /= l;
            z /= l;
        }
        let mv = [-fz * x + fx * z, fx * x + fz * z];
        let jump = std::mem::take(&mut self.input.jump);
        if x.hypot(z) > 0.05 || jump {
            st.camera_engaged = true;
        }
        self.move_character(&mut st, &opts, mv, jump, dt);

        let v = self.bodies[i].vel;
        let speed = v[0].hypot(v[2]);
        let clip = if !st.grounded {
            3
        } else if speed < 0.05 {
            0
        } else if speed < 0.7 * (opts.speed * opts.run_multiplier) {
            1
        } else {
            2
        };
        if st.clip != Some(clip) {
            st.clip = Some(clip);
            if opts.clips[clip] {
                self.emit(EventKind::Clip, i, NO_BODY, [0.0; 3], clip as f64);
            }
        }
        self.character_state = Some(st);
    }

    fn move_character(
        &mut self,
        st: &mut CharacterState,
        opts: &Character,
        mv: [f64; 2],
        jump: bool,
        dt: f64,
    ) {
        let i = st.body;
        let len = mv[0].hypot(mv[1]).min(1.0);
        let run = if self.input.sprint { opts.run_multiplier } else { 1.0 };
        let target = opts.speed * run * len;
        let (dx, dz) = if len > 1e-6 { (mv[0] / len, mv[1] / len) } else { (0.0, 0.0) };
        let k = (dt * CHARACTER_ACCEL).min(1.0);
        let b = &mut self.bodies[i];
        b.vel[0] += (dx * target - b.vel[0]) * k;
        b.vel[2] += (dz * target - b.vel[2]) * k;
        if len > 0.05 {
            let facing = wrap_angle(dx.atan2(dz) - b.init_yaw);
            b.yaw = turn_toward(b.yaw, facing, CHARACTER_TURN_SPEED * dt);
        }
        let pos = b.pos;
        let vel = b.vel;
        let foot = b.feet_offset();
        let spawn_feet = b.init_pos[1] + foot;
        if jump && st.grounded && opts.jump_velocity > 0.0 {
            st.vy = opts.jump_velocity;
            st.grounded = false;
            self.emit(EventKind::Jump, i, NO_BODY, pos, 0.0);
        }
        st.vy -= opts.gravity * dt;
        let mut next = [pos[0] + vel[0] * dt, pos[1] + st.vy * dt, pos[2] + vel[2] * dt];
        let mut feet = next[1] + foot;
        let others = || self.bodies.iter().enumerate().filter(|(k, o)| *k != i && o.is_platform());
        // With platforms the character can fall to the lowest point of the scene; without any it
        // stays at the height it started from.
        let mut ground =
            if others().next().is_some() { self.floor_y.min(spawn_feet) } else { spawn_feet };
        for (_, o) in others().filter(|(_, o)| !o.hidden) {
            let (min, max) = o.aabb();
            let top = max[1];
            // Tops at or just above the feet are floors rather than walls.
            if top <= feet + CHARACTER_STEP_HEIGHT + (-st.vy * dt).max(0.0) {
                let cx = clamp(next[0], min[0], max[0]);
                let cz = clamp(next[2], min[2], max[2]);
                if (next[0] - cx).hypot(next[2] - cz) < opts.radius * 0.7 {
                    ground = ground.max(top);
                }
                continue;
            }
            if min[1] >= feet + opts.height {
                continue;
            }
            if let Some((x, z)) = push_circle_out(next, opts.radius, min, max) {
                next[0] = x;
                next[2] = z;
            }
        }
        if feet <= ground {
            if !st.grounded && st.vy < 0.0 {
                let fall = (-st.vy * 1000.0).round() / 1000.0;
                self.emit(EventKind::Land, i, NO_BODY, [next[0], ground - foot, next[2]], fall);
            }
            feet = ground;
            st.vy = 0.0;
            st.grounded = true;
        } else if feet > ground + 0.01 {
            st.grounded = false;
        }
        self.bodies[i].pos = [next[0], feet - foot, next[2]];
    }

    /// The follow camera, or `None` when nothing should be followed.
    pub fn camera_rig(&self) -> Option<CameraRig> {
        let st = self.character_state?;
        let b = &self.bodies[st.body];
        if b.hidden || self.input.xr_active {
            return None;
        }
        let opts = self.character_options(st.body)?;
        if opts.camera_mode == CameraMode::Fixed || (opts.engage_on_input && !st.camera_engaged) {
            return None;
        }
        let mode = opts.camera_mode;
        let first = mode == CameraMode::FirstPerson;
        let feet = b.pos[1] + b.feet_offset();
        let eye = opts.height * if first { 0.9 } else { 0.6 };
        let target = [b.pos[0], feet + eye, b.pos[2]];
        let (phi_deg, distance, theta_deg) = match mode {
            CameraMode::FirstPerson => {
                let deg = (b.init_yaw + b.yaw + std::f64::consts::PI).to_degrees();
                let wrapped = ((deg + 180.0) % 360.0 + 360.0) % 360.0 - 180.0;
                (90.0, 0.05, Some(if wrapped == -180.0 { 180.0 } else { wrapped }))
            }
            CameraMode::TopDown => (1.0, opts.camera_distance.hypot(opts.camera_height), None),
            _ => {
                let h = opts.camera_height.max(0.01);
                let phi = opts.camera_distance.atan2(h).to_degrees();
                (phi, opts.camera_distance.hypot(h), None)
            }
        };
        Some(CameraRig { mode, target, phi_deg, distance, theta_deg })
    }

    /// Whether a body stands on the ground or on another body.
    pub fn is_supported(&self, body: usize) -> bool {
        match self.character_state {
            Some(st) if st.body == body => st.grounded,
            _ => self.bodies.get(body).is_some_and(|b| b.supported),
        }
    }

    /// The group a body counts as for zones.
    fn group_of(&self, i: usize) -> Group {
        if self.character == Some(i) {
            Group::Character
        } else if self.bodies[i].traits.rigid_body.is_some_and(|r| r.body == BodyMode::Dynamic) {
            Group::Physics
        } else {
            Group::Neutral
        }
    }

    fn step_zones(&mut self) {
        if !self.bodies.iter().any(|b| b.traits.zone.is_some()) {
            return;
        }
        let mut tracked = std::mem::take(&mut self.tracked);
        let mut now = std::mem::take(&mut self.occupants);
        tracked.clear();
        for (i, b) in self.bodies.iter().enumerate() {
            let group = self.group_of(i);
            if !b.hidden && group != Group::Neutral {
                tracked.push((i as i32, group, b.world_center()));
            }
        }
        if self.input.xr_active {
            tracked.push((USER, Group::User, self.input.head_pos));
        }
        for z in 0..self.bodies.len() {
            let body = &self.bodies[z];
            let Some(zone) = &body.traits.zone else { continue };
            now.clear();
            if !body.hidden {
                for &(key, group, p) in &tracked {
                    let watched = zone.watch_groups.is_empty()
                        || zone.watch_groups.iter().any(|g| g == group.name());
                    if key == z as i32 || !watched {
                        continue;
                    }
                    let l = rotate_y(sub(p, body.pos), -body.yaw);
                    let inside = if zone.sphere {
                        len(l) <= zone.radius
                    } else {
                        (0..3).all(|k| l[k].abs() <= zone.size[k] / 2.0)
                    };
                    if inside {
                        now.push(key);
                    }
                }
            }
            let mut before = std::mem::take(&mut self.bodies[z].inside);
            for &(key, group, _) in &tracked {
                let (was, is) = (before.contains(&key), now.contains(&key));
                if was != is {
                    let kind = if is { EventKind::ZoneEnter } else { EventKind::ZoneExit };
                    self.emit(kind, z, key, [0.0; 3], group as i32 as f64);
                }
            }
            // Anything no longer tracked, such as a hidden body, also leaves.
            for &key in &before {
                if !now.contains(&key) && !tracked.iter().any(|t| t.0 == key) {
                    let group = if key == USER { -1 } else { self.group_of(key as usize) as i32 };
                    self.emit(EventKind::ZoneExit, z, key, [0.0; 3], group as f64);
                }
            }
            before.clear();
            before.extend_from_slice(&now);
            self.bodies[z].inside = before;
        }
        self.tracked = tracked;
        self.occupants = now;
    }
}
