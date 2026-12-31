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

//! Reads the `userData.xr` settings the simulation core uses: `character`, `zone`, `rigidBody`,
//! `joint`, and `collidable`.
//!
//! Clamps and defaults match `three-live/src/xr-sim-schema.ts`; `testdata/golden/sim_traits.json`
//! checks that they stay in step. Only the canonical setting names are read here, as on Android
//! and iOS today.

use super::json::Json;

const MAX_WATCH_GROUPS: usize = 16;
const FORBIDDEN_IDS: [&str; 3] = ["__proto__", "constructor", "prototype"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CameraMode {
    ThirdPerson,
    FirstPerson,
    TopDown,
    Fixed,
}

impl CameraMode {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "third-person" => Self::ThirdPerson,
            "first-person" => Self::FirstPerson,
            "top-down" => Self::TopDown,
            "fixed" => Self::Fixed,
            _ => return None,
        })
    }
}

/// Animation states, in the order their codes are reported to hosts.
pub const CLIP_STATES: [&str; 4] = ["idle", "walk", "run", "jump"];

#[derive(Debug, Clone, PartialEq)]
pub struct Character {
    pub speed: f64,
    pub run_multiplier: f64,
    pub jump_velocity: f64,
    pub gravity: f64,
    pub radius: f64,
    pub height: f64,
    pub camera_mode: CameraMode,
    pub camera_distance: f64,
    pub camera_height: f64,
    /// Whether the camera waits for the first movement or jump input.
    pub engage_on_input: bool,
    /// Which of [`CLIP_STATES`] have a clip name.
    pub clips: [bool; 4],
}

#[derive(Debug, Clone, PartialEq)]
pub struct Zone {
    pub sphere: bool,
    pub size: [f64; 3],
    pub radius: f64,
    pub watch_groups: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BodyMode {
    Dynamic,
    Static,
    Kinematic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
    Auto,
    Box,
    Sphere,
    Cylinder,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RigidBody {
    pub body: BodyMode,
    pub shape: Shape,
    pub mass: f64,
    pub restitution: f64,
    pub friction: f64,
    pub linear_damping: f64,
    pub angular_damping: f64,
    pub gravity_scale: f64,
    pub velocity: [f64; 3],
    pub angular_velocity: [f64; 3],
    pub lock_rotation: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JointType {
    Hinge,
    Slider,
    Spring,
    Ball,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Joint {
    pub kind: JointType,
    /// Name of the connected node; empty when anchored to the world.
    pub target: String,
    pub anchor: [f64; 3],
    pub axis: [f64; 3],
    pub limits: Option<[f64; 2]>,
    pub stiffness: f64,
    pub damping: f64,
    pub rest_length: f64,
    pub motor_speed: f64,
    pub motor_max_force: f64,
}

/// The settings of one node.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Traits {
    pub character: Option<Character>,
    pub zone: Option<Zone>,
    pub rigid_body: Option<RigidBody>,
    pub joint: Option<Joint>,
    pub collidable: bool,
}

fn num(v: Option<&Json>, lo: f64, hi: f64, fallback: f64) -> f64 {
    clamp(v.and_then(Json::num).unwrap_or(fallback), lo, hi)
}

fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    lo.max(hi.min(v))
}

fn bounded3(v: Option<&Json>, bound: f64) -> [f64; 3] {
    v.and_then(Json::vec3).map_or([0.0; 3], |a| a.map(|x| clamp(x, -bound, bound)))
}

fn is_true(v: Option<&Json>) -> bool {
    v == Some(&Json::Bool(true))
}

fn disabled(r: &Json) -> bool {
    r.get("enabled") == Some(&Json::Bool(false))
}

/// `raw` as an object, a string under `key`, or an empty object.
fn options(raw: &Json, key: &str) -> Json {
    match raw {
        Json::Obj(_) => raw.clone(),
        Json::Str(_) => Json::Obj(vec![(key.to_string(), raw.clone())]),
        _ => Json::Obj(Vec::new()),
    }
}

/// Characters JavaScript's `trim` removes.
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() && c != '\u{85}' || c == '\u{feff}')
}

fn safe_group(v: &Json) -> Option<String> {
    let s = js_trim(v.str()?);
    let ok = (1..=64).contains(&s.len())
        && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.:-".contains(&c))
        && !FORBIDDEN_IDS.contains(&s);
    ok.then(|| s.to_string())
}

fn safe_node_name(v: Option<&Json>) -> String {
    let Some(s) = v.and_then(Json::str) else { return String::new() };
    let s = js_trim(s);
    // JavaScript, Kotlin and Swift strings are cut at 128 UTF-16 units.
    let mut units = 0;
    let end = s
        .char_indices()
        .find(|(_, c)| {
            units += c.len_utf16();
            units > 128
        })
        .map_or(s.len(), |(i, _)| i);
    let s = &s[..end];
    if FORBIDDEN_IDS.contains(&s) || s.bytes().any(|c| c < 0x20 || c == 0x7f) {
        return String::new();
    }
    s.to_string()
}

pub fn parse_character(raw: &Json) -> Option<Character> {
    if !raw.truthy() {
        return None;
    }
    let r = options(raw, "cameraMode");
    if disabled(&r) {
        return None;
    }
    let radius = num(r.get("radius"), 0.05, 5.0, 0.35);
    let clips = r.get("clips");
    let has_clip =
        |k: &str| clips.and_then(|c| c.get(k)).and_then(Json::str).is_some_and(|s| !s.is_empty());
    Some(Character {
        speed: num(r.get("speed"), 0.1, 20.0, 4.0),
        run_multiplier: num(r.get("runMultiplier"), 1.0, 4.0, 1.6),
        jump_velocity: num(r.get("jumpVelocity"), 0.0, 30.0, 5.5),
        gravity: num(r.get("gravity"), 0.0, 50.0, 15.0),
        radius,
        height: num(r.get("height"), radius * 2.0, 10.0, (radius * 2.0).max(1.4)),
        camera_mode: r
            .first(&["cameraMode", "mode"])
            .and_then(Json::str)
            .and_then(CameraMode::parse)
            .unwrap_or(CameraMode::ThirdPerson),
        camera_distance: num(r.get("cameraDistance"), 0.5, 50.0, 3.5),
        camera_height: num(r.get("cameraHeight"), -10.0, 50.0, 1.8),
        engage_on_input: r.get("cameraEngage").and_then(Json::str) == Some("on-input"),
        clips: CLIP_STATES.map(has_clip),
    })
}

pub fn parse_zone(raw: &Json) -> Option<Zone> {
    if !raw.truthy() {
        return None;
    }
    let r = options(raw, "shape");
    if disabled(&r) {
        return None;
    }
    let s = r.get("size");
    let side = |v: f64| clamp(v, 0.01, 1000.0);
    let single = s.and_then(Json::num);
    let size = match (s.and_then(Json::vec3), single) {
        (Some(v), _) => v.map(side),
        (None, Some(v)) => [side(v); 3],
        _ => [1.0; 3],
    };
    let radius = match r.get("radius") {
        None => clamp(single.unwrap_or(0.5), 0.01, 1000.0),
        v => num(v, 0.01, 1000.0, 0.5),
    };
    let mut watch_groups: Vec<String> = Vec::new();
    let list = match r.get("watchGroups") {
        Some(Json::Arr(a)) => a.as_slice(),
        Some(v) => std::slice::from_ref(v),
        None => &[],
    };
    for g in list.iter().filter_map(safe_group) {
        if watch_groups.len() < MAX_WATCH_GROUPS && !watch_groups.contains(&g) {
            watch_groups.push(g);
        }
    }
    Some(Zone {
        sphere: r.get("shape").and_then(Json::str) == Some("sphere"),
        size,
        radius,
        watch_groups,
    })
}

fn body_mode(s: &str) -> Option<BodyMode> {
    Some(match s {
        "dynamic" => BodyMode::Dynamic,
        "static" => BodyMode::Static,
        "kinematic" => BodyMode::Kinematic,
        _ => return None,
    })
}

pub fn parse_rigid_body(raw: &Json) -> Option<RigidBody> {
    let empty = Json::Obj(Vec::new());
    let (r, body) = match raw {
        Json::Str(s) => (&empty, body_mode(s)?),
        Json::Bool(true) => (&empty, BodyMode::Dynamic),
        Json::Obj(_) if !disabled(raw) => (
            raw,
            raw.first(&["body", "type", "mode"])
                .and_then(Json::str)
                .and_then(body_mode)
                .unwrap_or(BodyMode::Dynamic),
        ),
        _ => return None,
    };
    Some(RigidBody {
        body,
        shape: match r.first(&["shape", "collider"]).and_then(Json::str) {
            Some("box") => Shape::Box,
            Some("sphere") => Shape::Sphere,
            Some("cylinder") => Shape::Cylinder,
            _ => Shape::Auto,
        },
        mass: if body == BodyMode::Dynamic { num(r.get("mass"), 0.01, 1000.0, 1.0) } else { 0.0 },
        restitution: num(r.first(&["restitution", "bounciness"]), 0.0, 1.0, 0.35),
        friction: num(r.get("friction"), 0.0, 1.0, 0.5),
        linear_damping: num(r.first(&["linearDamping", "damping"]), 0.0, 20.0, 0.05),
        angular_damping: num(r.get("angularDamping"), 0.0, 20.0, 0.1),
        gravity_scale: num(r.get("gravityScale"), -5.0, 5.0, 1.0),
        velocity: bounded3(r.get("velocity"), 200.0),
        angular_velocity: bounded3(r.get("angularVelocity"), 100.0),
        lock_rotation: is_true(r.get("lockRotation")),
    })
}

fn joint_axis(raw: Option<&Json>, fallback: [f64; 3]) -> [f64; 3] {
    if let Some(s) = raw.and_then(Json::str) {
        return match js_trim(s).to_lowercase().as_str() {
            "x" | "+x" => [1.0, 0.0, 0.0],
            "-x" => [-1.0, 0.0, 0.0],
            "y" | "+y" => [0.0, 1.0, 0.0],
            "-y" => [0.0, -1.0, 0.0],
            "z" | "+z" => [0.0, 0.0, 1.0],
            "-z" => [0.0, 0.0, -1.0],
            _ => fallback,
        };
    }
    let Some(v) = raw.and_then(Json::vec3) else { return fallback };
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len > 1e-6 {
        v.map(|x| x / len)
    } else {
        fallback
    }
}

pub fn parse_joint(raw: &Json) -> Option<Joint> {
    if !raw.truthy() || raw.str() == Some("none") {
        return None;
    }
    if !matches!(raw, Json::Bool(_) | Json::Str(_) | Json::Obj(_)) {
        return None;
    }
    let r = options(raw, "type");
    if disabled(&r) {
        return None;
    }
    let kind = match r.first(&["type", "kind", "mode"]).and_then(Json::str) {
        None => JointType::Hinge,
        Some(s) => match js_trim(s).to_lowercase().as_str() {
            "hinge" | "revolute" => JointType::Hinge,
            "slider" | "prismatic" => JointType::Slider,
            "spring" | "distance" => JointType::Spring,
            "ball" | "spherical" => JointType::Ball,
            _ => return None,
        },
    };
    let raw_target = r.first(&["target", "connectedBody", "parent"]);
    let is_world =
        raw_target.and_then(Json::str).is_some_and(|s| js_trim(s).to_lowercase() == "world");
    let angular = matches!(kind, JointType::Hinge | JointType::Ball);
    let (lo, hi) = match kind {
        JointType::Hinge | JointType::Ball => (-360.0, 360.0),
        JointType::Spring => (0.0, 100.0),
        JointType::Slider => (-100.0, 100.0),
    };
    let list = r.get("limits").and_then(Json::arr);
    let (min, max) = match list {
        Some([a, b, ..]) => (Some(a), Some(b)),
        _ if angular => (r.first(&["min", "minAngle"]), r.first(&["max", "maxAngle"])),
        _ => (r.first(&["min", "minDistance"]), r.first(&["max", "maxDistance"])),
    };
    let (min, max) = (min.and_then(Json::num), max.and_then(Json::num));
    let has_limits = match list {
        Some(a) => a.len() >= 2 && min.is_some() && max.is_some(),
        None => min.is_some() || max.is_some(),
    };
    let limits = has_limits.then(|| {
        let a = clamp(min.unwrap_or(lo), lo, hi);
        let b = clamp(max.unwrap_or(hi), lo, hi);
        [a.min(b), a.max(b)]
    });
    let spring = kind == JointType::Spring;
    let motor_speed = num(r.get("motorSpeed"), -100.0, 100.0, 0.0);
    Some(Joint {
        kind,
        target: if is_world { String::new() } else { safe_node_name(raw_target) },
        anchor: bounded3(r.first(&["anchor", "pivot"]), 100.0),
        axis: joint_axis(
            r.get("axis"),
            match kind {
                JointType::Slider => [0.0, 0.0, 1.0],
                JointType::Spring => [0.0, -1.0, 0.0],
                _ => [0.0, 1.0, 0.0],
            },
        ),
        limits,
        stiffness: num(r.get("stiffness"), 0.0, 10000.0, if spring { 40.0 } else { 0.0 }),
        damping: num(r.get("damping"), 0.0, 1000.0, if spring { 4.0 } else { 0.5 }),
        rest_length: num(r.get("restLength"), 0.0, 100.0, 0.0),
        motor_speed,
        motor_max_force: num(
            r.first(&["motorMaxForce", "maxMotorForce"]),
            0.0,
            10000.0,
            if motor_speed != 0.0 { 50.0 } else { 0.0 },
        ),
    })
}

/// Reads one node's `userData.xr` object.
pub fn parse(xr: &Json) -> Traits {
    let physics = xr
        .get("physics")
        .filter(|p| p.is_obj() || **p == Json::Bool(true) || p.str() == Some("kinematic"));
    Traits {
        character: xr.get("character").and_then(parse_character),
        zone: xr.get("zone").and_then(parse_zone),
        rigid_body: xr.get("rigidBody").or(physics).and_then(parse_rigid_body),
        joint: xr.first(&["joint", "constraint"]).and_then(parse_joint),
        collidable: is_true(xr.get("collidable")),
    }
}

/// Whether the node uses a frozen feature (`agent`, `integrity`, `spawner`, or
/// `objective`). Scenes with one keep running on the original per-platform code.
pub fn uses_frozen_features(xr: &Json) -> bool {
    ["agent", "integrity", "spawner", "objective"]
        .iter()
        .any(|k| xr.get(k).is_some_and(|v| v.truthy() && !disabled(v)))
}
