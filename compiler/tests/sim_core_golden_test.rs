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

//! Checks the shared simulation core against `testdata/golden/sim_*`, the results recorded from
//! the web version. `xr_sim_test.ts`, `XRSimWorldTest.kt`, and `XRSimWorldTests.swift` check the
//! same files.

use serde_json::{json, Map, Value};
use std::path::PathBuf;
use three_live_compiler::sim_core::traits::{
    self, BodyMode, CameraMode, JointType, Shape, CLIP_STATES,
};
use three_live_compiler::sim_core::{math, Config, Event, EventKind, Json, World};

fn golden(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../testdata/golden").join(name);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path:?}: {e}"));
    serde_json::from_str(&text).unwrap()
}

fn r6(v: f64) -> f64 {
    (v * 1e6).round() / 1e6
}

fn list(v: &[f64]) -> Value {
    v.iter().map(|x| r6(*x)).collect()
}

fn floats(v: &Value) -> Vec<f64> {
    v.as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect()
}

fn vec3(v: &Value) -> [f64; 3] {
    v.as_array().map_or([0.0; 3], |_| floats(v).try_into().unwrap())
}

fn vec4(v: &Value) -> [f64; 4] {
    v.as_array().map_or([0.0, 0.0, 0.0, 1.0], |_| floats(v).try_into().unwrap())
}

/// Builds the core's scene description from a golden glTF. Golden scenes have at most one level
/// of children and no scaling.
fn describe(gltf: &Value) -> Value {
    let nodes = gltf["nodes"].as_array().unwrap();
    let mut parent = vec![None; nodes.len()];
    for (i, n) in nodes.iter().enumerate() {
        for c in n["children"].as_array().into_iter().flatten() {
            parent[c.as_u64().unwrap() as usize] = Some(i);
        }
    }
    let pose = |i: usize| (vec3(&nodes[i]["translation"]), vec4(&nodes[i]["rotation"]));
    let empty = || ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    let mut owned = vec![empty(); nodes.len()];
    let mut scene = empty();
    for (i, n) in nodes.iter().enumerate() {
        let Some(mesh) = n["mesh"].as_u64() else { continue };
        let acc = &gltf["meshes"][mesh as usize]["primitives"][0]["attributes"]["POSITION"];
        let acc = &gltf["accessors"][acc.as_u64().unwrap() as usize];
        let (lo, hi) = (vec3(&acc["min"]), vec3(&acc["max"]));
        let owner = parent[i].unwrap_or(i);
        for c in 0..8 {
            let mut p = std::array::from_fn(|k| if c >> k & 1 == 1 { hi[k] } else { lo[k] });
            for node in [Some(i), parent[i]].into_iter().flatten() {
                let (t, q) = pose(node);
                p = math::add(math::quat_rotate(q, p), t);
            }
            for b in [&mut owned[owner], &mut scene] {
                for k in 0..3 {
                    b.0[k] = b.0[k].min(p[k]);
                    b.1[k] = b.1[k].max(p[k]);
                }
            }
        }
    }
    let bodies: Vec<Value> = (0..nodes.len())
        .filter(|&i| nodes[i]["extras"]["xr"].is_object())
        .map(|i| {
            let (pos, quat) = pose(i);
            let (lo, hi) = owned[i];
            let some = lo[0].is_finite();
            let center: Vec<f64> =
                (0..3).map(|k| if some { (lo[k] + hi[k]) / 2.0 - pos[k] } else { 0.0 }).collect();
            let half: Vec<f64> =
                (0..3).map(|k| if some { (hi[k] - lo[k]) / 2.0 } else { 0.0 }).collect();
            json!({
                "name": nodes[i]["name"], "xr": nodes[i]["extras"]["xr"],
                "pos": pos, "quat": quat, "center": center, "half": half,
            })
        })
        .collect();
    json!({"floorY": if scene.0[1].is_finite() { scene.0[1] } else { 0.0 }, "bodies": bodies})
}

fn event_json(w: &World, frame: usize, e: &Event) -> Option<Value> {
    let name = |i: i32| match i {
        -2 => "user".to_string(),
        -1 => "ground".to_string(),
        i => w.bodies[i as usize].name.clone(),
    };
    let node = name(e.body);
    let zone = || {
        let group = ["neutral", "character", "physics", "user"][e.amount as usize];
        json!({"zoneId": node, "nodeId": name(e.other), "group": group})
    };
    let (kind, detail) = match e.kind {
        EventKind::Jump => ("characterjump", json!({"nodeId": node, "position": list(&e.v)})),
        EventKind::Land => (
            "characterland",
            json!({"nodeId": node, "position": list(&e.v), "fallSpeed": e.amount}),
        ),
        EventKind::Collision => (
            "xrcollision",
            json!({"nodeId": node, "otherId": name(e.other), "speed": e.amount,
                "normal": list(&e.v)}),
        ),
        EventKind::Sleep => ("xrsleep", json!({"nodeId": node, "position": list(&e.v)})),
        EventKind::ZoneEnter => ("xrzoneenter", zone()),
        EventKind::ZoneExit => ("xrzoneexit", zone()),
        EventKind::Clip => return None,
    };
    Some(json!({"frame": frame, "type": kind, "detail": detail}))
}

fn mode_name(m: CameraMode) -> &'static str {
    match m {
        CameraMode::ThirdPerson => "third-person",
        CameraMode::FirstPerson => "first-person",
        CameraMode::TopDown => "top-down",
        CameraMode::Fixed => "fixed",
    }
}

/// Steps a golden scene on the same schedule as the other platforms' tests. `nudge` moves every
/// starting position by a tiny amount.
fn run(scene: &Value, nudge: f64) -> Value {
    let desc = describe(&scene["gltf"]).to_string();
    let mut w = World::from_json(&Json::parse(&desc).unwrap()).unwrap();
    for (i, b) in w.bodies.iter_mut().enumerate() {
        for (k, p) in b.init_pos.iter_mut().enumerate() {
            *p += nudge * ((i * 7 + k * 5) % 11) as f64 - nudge * 5.0;
        }
        b.pos = b.init_pos;
    }
    let config = &scene["config"];
    w.config = Config::from_json(&Json::parse(&config.to_string()).unwrap());
    w.input.xr_active = config["inXRSession"] == json!(true);
    w.input.head_pos = vec3(&scene["headPose"]["position"]);
    w.input.head_quat = vec4(&scene["headPose"]["quaternion"]);
    let mut counts: Map<String, Value> =
        scene["events"].as_array().unwrap().iter().map(|e| (text(e), json!(0))).collect();
    let mut log = Vec::new();
    let mut checkpoints = Vec::new();
    let times = scene["frameTimes"]
        .as_array()
        .map_or(vec![1.0 / 60.0], |a| a.iter().map(|t| t.as_f64().unwrap()).collect::<Vec<_>>());
    let inputs = scene["inputs"].as_array().unwrap();
    let starts_with_input = inputs.iter().any(|i| i["frame"] == json!(0));
    for f in 0..scene["frames"].as_u64().unwrap() as usize {
        let mut advance = |w: &mut World| {
            w.advance(times[f % times.len()]);
            assert_eq!(w.dropped_events, 0);
            for e in w.events().iter().filter_map(|e| event_json(w, f + 1, e)) {
                if let Some(n) = counts.get_mut(e["type"].as_str().unwrap()) {
                    *n = json!(n.as_u64().unwrap() + 1);
                    log.push(e);
                }
            }
        };
        for i in inputs.iter().filter(|i| i["frame"] == json!(f)) {
            if f == 0 {
                advance(&mut w);
            }
            if i["reset"] == json!(true) {
                w.reset();
            }
            w.input.move_x = i["moveX"].as_f64().unwrap_or(0.0);
            w.input.move_z = i["moveZ"].as_f64().unwrap_or(0.0);
            w.input.jump |= i["jump"] == json!(true);
            w.input.sprint = i["sprint"] == json!(true);
            for p in i["impulses"].as_array().into_iter().flatten() {
                let body = w.bodies.iter().position(|b| json!(b.name) == p["node"]).unwrap();
                assert!(w.apply_impulse(body, vec3(&p["impulse"])));
            }
        }
        if f != 0 || !starts_with_input {
            advance(&mut w);
        }
        if scene["checkpoints"].as_array().unwrap().contains(&json!(f + 1)) {
            let per_body = |f: &dyn Fn(&three_live_compiler::sim_core::world::Body) -> Value| {
                w.bodies.iter().map(|b| (b.name.clone(), f(b))).collect::<Value>()
            };
            let mut cp = json!({
                "frame": f + 1,
                "bodies": per_body(&|b| list(&[b.pos[0], b.pos[1], b.pos[2], b.yaw])),
            });
            if scene["details"] == json!(true) {
                cp["rot"] = per_body(&|b| list(&b.rot));
                cp["vel"] = per_body(&|b| list(&b.vel));
                cp["camera"] = w.camera_rig().map_or(Value::Null, |rig| {
                    let mut c = json!({
                        "mode": mode_name(rig.mode), "target": list(&rig.target),
                        "phiDeg": r6(rig.phi_deg), "distance": r6(rig.distance),
                    });
                    if let Some(t) = rig.theta_deg {
                        c["thetaDeg"] = json!(r6(t));
                    }
                    c
                });
            }
            checkpoints.push(cp);
        }
    }
    json!({"checkpoints": checkpoints, "events": counts, "eventLog": log})
}

fn text(v: &Value) -> String {
    v.as_str().unwrap().to_string()
}

/// Compares two values, adding every difference larger than `eps` to `out`.
fn compare(path: &str, want: &Value, got: &Value, eps: f64, out: &mut Vec<String>) {
    match (want, got) {
        (Value::Number(a), Value::Number(b)) => {
            let (a, b) = (a.as_f64().unwrap(), b.as_f64().unwrap());
            if (a - b).abs() > eps {
                out.push(format!("{path}: want {a}, got {b}"));
            }
        }
        (Value::Array(a), Value::Array(b)) => {
            if a.len() != b.len() {
                out.push(format!("{path}: want {} entries, got {}", a.len(), b.len()));
            }
            for (i, (a, b)) in a.iter().zip(b).enumerate() {
                compare(&format!("{path}[{i}]"), a, b, eps, out);
            }
        }
        (Value::Object(a), Value::Object(b)) => {
            for k in a.keys().chain(b.keys().filter(|k| !a.contains_key(*k))) {
                compare(&format!("{path}.{k}"), &want[k], &got[k], eps, out);
            }
        }
        _ if want == got => {}
        _ => out.push(format!("{path}: want {want}, got {got}")),
    }
}

fn differences(name: &str, scene: &Value, want: &Value, got: &Value) -> Vec<String> {
    let mut diff = Vec::new();
    let eps = scene["tolerance"].as_f64().unwrap_or(1.5e-6);
    for (i, cp) in want["checkpoints"].as_array().unwrap().iter().enumerate() {
        for key in ["frame", "bodies", "rot", "vel", "camera"] {
            if !cp[key].is_null() || key == "camera" && scene["details"] == json!(true) {
                let path = format!("{name} frame {} {key}", cp["frame"]);
                compare(&path, &cp[key], &got["checkpoints"][i][key], eps, &mut diff);
            }
        }
    }
    compare("events", &want["events"], &got["events"], 0.0, &mut diff);
    if !want["eventLog"].is_null() {
        compare("eventLog", &want["eventLog"], &got["eventLog"], eps, &mut diff);
    }
    diff.truncate(20);
    diff
}

fn check(name: &str) {
    let scene = golden(&format!("sim_{name}_scene.json"));
    let want = golden(&format!("sim_{name}_expected.json"));
    let diff = differences(name, &scene, &want, &run(&scene, 0.0));
    assert!(diff.is_empty(), "{name} differs from its golden:\n{}", diff.join("\n"));
    // A golden whose result hangs on the last bit of a number would pass or fail by luck on
    // another platform, so make sure that a tiny change in the input stays tiny.
    if scene["details"] == json!(true) {
        for nudge in [1e-11, -1e-11, 3e-11] {
            let diff = differences(name, &scene, &want, &run(&scene, nudge));
            assert!(diff.is_empty(), "{name} depends on rounding:\n{}", diff.join("\n"));
        }
    }
}

#[test]
fn physics_golden() {
    check("physics");
}

#[test]
fn joints_golden() {
    check("joints");
}

#[test]
fn rigid_body_golden() {
    check("rigid_body");
}

#[test]
fn stack_golden() {
    check("stack");
}

#[test]
fn character_golden() {
    check("character");
}

#[test]
fn first_person_golden() {
    check("first_person");
}

#[test]
fn zones_golden() {
    check("zones");
}

#[test]
fn xr_zone_golden() {
    check("xr_zone");
}

#[test]
fn trait_golden() {
    let mut diff = Vec::new();
    for case in golden("sim_traits.json").as_array().unwrap() {
        let xr = Json::parse(&case["xr"].to_string()).unwrap();
        let t = traits::parse(&xr);
        let mut want = case["expected"].clone();
        // The core does not draw zones or play clips, so it keeps no colors and only notes which
        // clips exist.
        if let Some(z) = want["zone"].as_object_mut() {
            z.remove("color");
        }
        if want["character"].is_object() {
            let clips: Vec<bool> =
                CLIP_STATES.iter().map(|k| want["character"]["clips"][k].is_string()).collect();
            want["character"]["clips"] = json!(clips);
        }
        let got = json!({
            "character": t.character.map(|c| json!({
                "speed": c.speed, "runMultiplier": c.run_multiplier,
                "jumpVelocity": c.jump_velocity, "gravity": c.gravity, "radius": c.radius,
                "height": c.height, "cameraMode": mode_name(c.camera_mode),
                "cameraDistance": c.camera_distance, "cameraHeight": c.camera_height,
                "cameraEngage": if c.engage_on_input { "on-input" } else { "immediate" },
                "clips": c.clips,
            })),
            "zone": t.zone.map(|z| json!({
                "shape": if z.sphere { "sphere" } else { "box" }, "size": z.size,
                "radius": z.radius, "watchGroups": z.watch_groups,
            })),
            "rigidBody": t.rigid_body.map(|r| json!({
                "body": match r.body {
                    BodyMode::Dynamic => "dynamic",
                    BodyMode::Static => "static",
                    BodyMode::Kinematic => "kinematic",
                },
                "shape": match r.shape {
                    Shape::Auto => "auto",
                    Shape::Box => "box",
                    Shape::Sphere => "sphere",
                    Shape::Cylinder => "cylinder",
                },
                "mass": r.mass, "restitution": r.restitution, "friction": r.friction,
                "linearDamping": r.linear_damping, "angularDamping": r.angular_damping,
                "gravityScale": r.gravity_scale, "velocity": r.velocity,
                "angularVelocity": r.angular_velocity, "lockRotation": r.lock_rotation,
            })),
            "joint": t.joint.map(|j| json!({
                "type": match j.kind {
                    JointType::Hinge => "hinge",
                    JointType::Slider => "slider",
                    JointType::Spring => "spring",
                    JointType::Ball => "ball",
                },
                "target": j.target, "anchor": j.anchor, "axis": j.axis, "limits": j.limits,
                "stiffness": j.stiffness, "damping": j.damping, "restLength": j.rest_length,
                "motorSpeed": j.motor_speed, "motorMaxForce": j.motor_max_force,
            })),
            "collidable": t.collidable,
        });
        compare(&format!("traits of {}", case["xr"]), &want, &got, 1e-9, &mut diff);
    }
    assert!(diff.is_empty(), "{}", diff.join("\n"));
}
