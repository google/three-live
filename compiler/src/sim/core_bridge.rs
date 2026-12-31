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

//! Runs the agent tools' rigid bodies, joints, characters, and zones on [`crate::sim_core`], the
//! same code that Android and iOS use.
//!
//! Scenes that use a frozen feature, or a form of physics the core does not cover, keep
//! using the original steps in `sim.rs`.

use super::{fire_audio_cue, NodeSimState};
use crate::scene::SceneGraph;
use crate::sim_core::math::{self, Quat, Vec3};
use crate::sim_core::traits::{self, Traits};
use crate::sim_core::world::{NO_BODY, STEP};
use crate::sim_core::{Event, EventKind, Json, World};
use serde_json::{json, Value};

/// Zone kinds that change health or end the scenario.
const GAME_ZONE_KINDS: [&str; 3] = ["damage", "heal", "finish"];

/// Movement requested for the current tick.
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Move {
    pub direction: [f32; 3],
    pub jump: bool,
}

/// One body and the node it moves.
#[derive(Debug, Clone)]
struct Link {
    node: usize,
    /// Node pose the body's starting pose stands for. Follows changes made by animation.
    base_pos: Vec3,
    base_quat: Quat,
    /// Node pose written after the previous tick.
    written_pos: [f32; 3],
    written_quat: [f32; 4],
}

/// The core's world for one scene.
#[derive(Debug, Clone)]
pub(super) struct CoreBridge {
    world: World,
    links: Vec<Link>,
}

/// Position, rotation, and size of a node in scene space.
#[derive(Debug, Clone, Copy)]
struct Pose {
    pos: Vec3,
    quat: Quat,
    scale: Vec3,
}

impl Pose {
    const ORIGIN: Pose = Pose { pos: [0.0; 3], quat: math::IDENTITY, scale: [1.0; 3] };

    fn of(s: &NodeSimState) -> Pose {
        Pose {
            pos: s.translation.map(f64::from),
            quat: s.rotation.map(f64::from),
            scale: s.scale.map(f64::from),
        }
    }

    fn apply(&self, p: Vec3) -> Vec3 {
        let scaled = std::array::from_fn(|k| p[k] * self.scale[k]);
        math::add(self.pos, math::quat_rotate(self.quat, scaled))
    }

    /// Scene-space point to this node's space.
    fn unapply(&self, p: Vec3) -> Vec3 {
        let v = math::quat_rotate(self.inverse_quat(), math::sub(p, self.pos));
        std::array::from_fn(|k| if self.scale[k] != 0.0 { v[k] / self.scale[k] } else { 0.0 })
    }

    fn inverse_quat(&self) -> Quat {
        let [x, y, z, w] = self.quat;
        [-x, -y, -z, w]
    }

    /// Pose of a child given its pose relative to this node.
    fn child(&self, c: &Pose) -> Pose {
        Pose {
            pos: self.apply(c.pos),
            quat: math::quat_mul(self.quat, c.quat),
            scale: std::array::from_fn(|k| self.scale[k] * c.scale[k]),
        }
    }
}

/// Scene-space pose of a node, or of the scene itself for `None`.
fn world_pose(states: &[NodeSimState], node: Option<usize>) -> Pose {
    let mut chain = Vec::new();
    let mut next = node;
    while let Some(i) = next.filter(|&i| i < states.len() && chain.len() < 256) {
        chain.push(i);
        next = states[i].parent;
    }
    chain.iter().rev().fold(Pose::ORIGIN, |p, &i| p.child(&Pose::of(&states[i])))
}

fn to_json(xr: &Value) -> Json {
    Json::parse(&xr.to_string()).unwrap_or(Json::Null)
}

/// Whether the core covers everything this node does.
fn is_covered(s: &NodeSimState, xr: &Json) -> bool {
    let game_zone = s.zone_kind.as_deref().is_some_and(|k| GAME_ZONE_KINDS.contains(&k));
    // `physics: 'dynamic'` without options and `role: 'player'` are looser forms that phones do
    // not simulate as rigid bodies or characters.
    let loose_physics = s.physics_mode.is_some() && traits::parse(xr).rigid_body.is_none();
    let loose_character = s.is_character && xr.get("character").is_none();
    !traits::uses_frozen_features(xr) && !game_zone && !loose_physics && !loose_character
}

impl CoreBridge {
    /// Builds the core's world, or returns `None` when the scene must use the original steps.
    pub(super) fn new(states: &[NodeSimState], scene: &SceneGraph) -> Option<CoreBridge> {
        let settings: Vec<Json> = states.iter().map(|s| to_json(&s.xr)).collect();
        if !states.iter().zip(&settings).all(|(s, xr)| is_covered(s, xr)) {
            return None;
        }
        let has_settings: Vec<bool> =
            settings.iter().map(|xr| traits::parse(xr) != Traits::default()).collect();
        let is_body = |i: usize| has_settings[i];
        // Characters are controlled one at a time, and the core always picks the first.
        if states.iter().filter(|s| s.is_character).count() > 1 || !(0..states.len()).any(is_body) {
            return None;
        }

        let empty = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        let mut bounds = vec![empty; states.len()];
        let mut floor = f64::INFINITY;
        for (i, s) in states.iter().enumerate() {
            let Some(mesh) = s.mesh.and_then(|m| scene.meshes.get(m)) else { continue };
            let Some((lo, hi)) = mesh_bounds(&mesh.positions) else { continue };
            let pose = world_pose(states, Some(i));
            // A mesh belongs to the nearest body above it.
            let mut owner = Some(i);
            while let Some(k) = owner.filter(|&k| !is_body(k)) {
                owner = states[k].parent;
            }
            for c in 0..8 {
                let corner = std::array::from_fn(|k| if c >> k & 1 == 1 { hi[k] } else { lo[k] });
                let p = pose.apply(corner);
                floor = floor.min(p[1]);
                if let Some(o) = owner {
                    for k in 0..3 {
                        bounds[o].0[k] = bounds[o].0[k].min(p[k]);
                        bounds[o].1[k] = bounds[o].1[k].max(p[k]);
                    }
                }
            }
        }

        let mut links = Vec::new();
        let mut bodies = Vec::new();
        for (i, s) in states.iter().enumerate().filter(|(i, _)| is_body(*i)) {
            let pose = world_pose(states, Some(i));
            let (lo, hi) = bounds[i];
            let has_mesh = lo[0].is_finite();
            let of = |f: &dyn Fn(usize) -> f64| -> Vec3 {
                std::array::from_fn(|k| if has_mesh { f(k) } else { 0.0 })
            };
            bodies.push(json!({
                "name": s.name,
                "xr": s.xr,
                "pos": pose.pos,
                "quat": pose.quat,
                "center": of(&|k| (lo[k] + hi[k]) / 2.0 - pose.pos[k]),
                "half": of(&|k| (hi[k] - lo[k]) / 2.0),
            }));
            links.push(Link {
                node: i,
                base_pos: pose.pos,
                base_quat: pose.quat,
                written_pos: s.translation,
                written_quat: s.rotation,
            });
        }
        let floor = if floor.is_finite() { floor } else { 0.0 };
        let world = World::from_json(&to_json(&json!({"floorY": floor, "bodies": bodies})));
        Some(CoreBridge { world: world.ok()?, links })
    }

    /// Runs one tick, then moves the nodes. Returns names of custom events that zones ask for.
    pub(super) fn step(
        &mut self,
        states: &mut [NodeSimState],
        movement: Option<Move>,
        events: &mut Vec<String>,
        audio: &mut Vec<String>,
    ) -> Vec<String> {
        // Animation and interactivity move nodes too. Carry their changes over to the bodies.
        for (link, body) in self.links.iter_mut().zip(&mut self.world.bodies) {
            let s = &states[link.node];
            if s.translation == link.written_pos && s.rotation == link.written_quat {
                continue;
            }
            let parent = world_pose(states, s.parent);
            let now = world_pose(states, Some(link.node));
            let before = parent.apply(link.written_pos.map(f64::from));
            let moved = math::sub(now.pos, before);
            link.base_pos = math::add(link.base_pos, moved);
            body.pos = math::add(body.pos, moved);
            if s.rotation != link.written_quat {
                let [x, y, z, w] = body.delta_quat();
                link.base_quat = math::quat_mul([-x, -y, -z, w], now.quat);
            }
        }

        // The agent gives directions in scene space. A camera that looks along -Z makes the
        // core's sideways and forward axes the same as the scene's.
        let input = &mut self.world.input;
        let m = movement.unwrap_or_default();
        input.move_x = m.direction[0] as f64;
        input.move_z = -m.direction[2] as f64;
        input.jump = m.jump;
        self.world.advance(STEP);

        for i in 0..self.links.len() {
            let link = &self.links[i];
            let body = &self.world.bodies[i];
            let parent = world_pose(states, states[link.node].parent);
            let start = math::sub(link.base_pos, body.init_pos);
            let pos = parent.unapply(math::add(body.pos, start));
            let quat = math::quat_mul(body.delta_quat(), link.base_quat);
            let quat = math::quat_normalize(math::quat_mul(parent.inverse_quat(), quat));
            let resting = body.pos == body.init_pos && body.delta_quat() == math::IDENTITY;
            let s = &mut states[link.node];
            if !(resting && s.translation == link.written_pos && s.rotation == link.written_quat) {
                s.translation = pos.map(|v| v as f32);
                s.rotation = quat.map(|v| v as f32);
            }
            s.velocity = body.vel.map(|v| v as f32);
            s.grounded = self.world.is_supported(i);
            let written = (s.translation, s.rotation);
            let link = &mut self.links[i];
            (link.written_pos, link.written_quat) = written;
        }
        let happened = self.world.events().to_vec();
        happened.iter().filter_map(|e| self.report(e, states, events, audio)).collect()
    }

    fn report(
        &self,
        e: &Event,
        states: &[NodeSimState],
        events: &mut Vec<String>,
        audio: &mut Vec<String>,
    ) -> Option<String> {
        let node = &states[self.links.get(e.body as usize)?.node];
        match e.kind {
            EventKind::Jump => fire_audio_cue(node, "onJump", audio),
            EventKind::Land => fire_audio_cue(node, "onLand", audio),
            EventKind::ZoneEnter | EventKind::ZoneExit => {
                let enter = e.kind == EventKind::ZoneEnter;
                let who = &states[self.links.get(e.other as usize)?.node];
                let (event, cue) =
                    if enter { ("zoneEnter", "onZoneEnter") } else { ("zoneExit", "onZoneExit") };
                fire_audio_cue(node, cue, audio);
                if !who.is_character {
                    events.push(format!("{event}:{}:{}", node.name, who.name));
                    return None;
                }
                events.push(format!("{event}:{}", node.name));
                if enter {
                    fire_audio_cue(node, "onEnter", audio);
                    return node.zone_event.clone();
                }
            }
            EventKind::Collision | EventKind::Sleep | EventKind::Clip => {
                debug_assert!(e.other >= NO_BODY);
            }
        }
        None
    }
}

fn mesh_bounds(positions: &[[f32; 3]]) -> Option<(Vec3, Vec3)> {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for p in positions {
        for k in 0..3 {
            lo[k] = lo[k].min(p[k] as f64);
            hi[k] = hi[k].max(p[k] as f64);
        }
    }
    lo[0].is_finite().then_some((lo, hi))
}

#[cfg(test)]
mod tests {
    use super::super::{advance_sim_loop, init_sim_loop, sim_loop_report, SimAction};
    use super::*;
    use crate::scene::{Mesh3D, SceneNode};
    use serde_json::from_value;

    fn golden(name: &str) -> Value {
        let path = format!("{}/../testdata/golden/{name}", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(&path).expect(&path)).unwrap()
    }

    fn or<T: serde::de::DeserializeOwned>(v: &Value, default: T) -> T {
        from_value(v.clone()).unwrap_or(default)
    }

    fn scene_of(gltf: &Value) -> SceneGraph {
        let mut scene = SceneGraph::default();
        for m in gltf["meshes"].as_array().unwrap() {
            let at = m["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap() as usize;
            let bounds = &gltf["accessors"][at];
            let mesh = json!({
                "name": m["name"], "positions": [bounds["min"], bounds["max"]], "normals": [],
                "uvs": [], "indices": [], "material_index": null,
                "translation": [0, 0, 0], "scale": [1, 1, 1],
            });
            scene.meshes.push(from_value::<Mesh3D>(mesh).unwrap());
        }
        let nodes = gltf["nodes"].as_array().unwrap();
        for (i, n) in nodes.iter().enumerate() {
            let parent = nodes
                .iter()
                .position(|p| p["children"].as_array().is_some_and(|c| c.contains(&json!(i))));
            scene.nodes.push(SceneNode {
                name: or(&n["name"], String::new()),
                parent,
                translation: or(&n["translation"], [0.0; 3]),
                rotation: or(&n["rotation"], [0.0, 0.0, 0.0, 1.0]),
                scale: [1.0; 3],
                mesh: n["mesh"].as_u64().map(|m| m as usize),
                xr_traits: Some(n["extras"]["xr"].clone()),
                visible: true,
                ..Default::default()
            });
        }
        scene
    }

    /// Plays a golden scene through the agent tools up to its first input they can't express.
    fn check(name: &str, least_checkpoints: usize) {
        let golden_scene = golden(&format!("sim_{name}_scene.json"));
        let want = golden(&format!("sim_{name}_expected.json"));
        let inputs = golden_scene["inputs"].as_array().unwrap();
        let end = inputs
            .iter()
            .filter(|i| i["reset"] == json!(true) || i["impulses"].is_array())
            .map(|i| i["frame"].as_u64().unwrap())
            .min()
            .unwrap_or(u64::MAX);
        let mut actions: Vec<SimAction> = Vec::new();
        for (k, i) in inputs.iter().enumerate() {
            let axis = |key: &str| i[key].as_f64().unwrap_or(0.0);
            // An input at frame 0 applies after the first step, so it starts one tick later.
            let tick = |i: &Value| i["frame"].as_f64().unwrap().max(1.0);
            let start = tick(i);
            let stop = inputs.get(k + 1).map_or(1e4, tick);
            actions.push(
                from_value(json!({
                    "type": "moveCharacter",
                    "direction": [axis("moveX"), 0.0, -axis("moveZ")],
                    "jump": i["jump"] == json!(true),
                    "at": (start + 0.5) / 60.0,
                    "duration": (stop - start) / 60.0,
                }))
                .unwrap(),
            );
        }
        let scene = scene_of(&golden_scene["gltf"]);
        let mut st = init_sim_loop(&scene, &[], &[]);
        assert!(st.core.is_some(), "{name} runs on the shared core");
        let mut checked = 0;
        for cp in want["checkpoints"].as_array().unwrap() {
            let frame = cp["frame"].as_u64().unwrap();
            if frame > end {
                break;
            }
            advance_sim_loop(&mut st, &scene, &[], frame as usize, &actions, &[]);
            let report = sim_loop_report(&st, 0.0);
            for (body, pose) in cp["bodies"].as_object().unwrap() {
                let got = report.bodies.iter().find(|b| &b.name == body).unwrap();
                for k in 0..3 {
                    let (want, got) = (pose[k].as_f64().unwrap(), got.final_translation[k] as f64);
                    // Reports use 32-bit numbers, which hold about seven digits.
                    let eps = golden_scene["tolerance"].as_f64().unwrap_or(0.0).max(5e-6);
                    assert!((want - got).abs() < eps, "{name} {frame} {body}[{k}]: {want} {got}");
                }
            }
            checked += 1;
        }
        assert!(checked >= least_checkpoints, "{name}: checked {checked}");
    }

    #[test]
    fn agent_tools_match_the_phone_goldens() {
        check("physics", 4);
        check("joints", 3);
        check("rigid_body", 6);
        check("stack", 3);
        check("zones", 5);
    }

    #[test]
    fn scenes_the_core_does_not_cover_use_the_original_steps() {
        for xr in [
            json!({"agent": "wander", "collidable": true}),
            json!({"integrity": 50, "rigidBody": true}),
            json!({"physics": "dynamic"}),
            json!({"role": "player", "collidable": true}),
            json!({"zone": {"kind": "damage"}}),
        ] {
            let mut scene = SceneGraph::default();
            scene.nodes.push(SceneNode {
                name: "A".into(),
                scale: [1.0; 3],
                visible: true,
                xr_traits: Some(xr.clone()),
                ..Default::default()
            });
            assert!(init_sim_loop(&scene, &[], &[]).core.is_none(), "{xr}");
        }
    }
}
