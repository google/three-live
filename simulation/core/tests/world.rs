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

//! Entities, movement, triggers, time, and the C ABI.

use three_live_sim::api::*;
use three_live_sim::{Command, EventKind, Input, Scene, World};

fn world(json: &str) -> World {
    World::new(Scene::from_json(json.as_bytes()).unwrap())
}

/// The gem collector in miniature: a player, the ground, a platform, and a gem on top of it.
fn level(platform_height: f32) -> String {
    format!(
        r#"{{"seed": 7,
        "prefabs": [
            {{"name": "hero", "body": "character", "speed": 4, "jumpHeight": 1.2,
              "collider": {{"shape": "capsule", "radius": 0.3, "height": 1.4}}}},
            {{"name": "ground", "body": "static", "collider": {{"shape": "box", "size": [20, 1, 20], "offset": [0, -0.5, 0]}}}},
            {{"name": "platform", "body": "static", "collider": {{"shape": "box", "size": [3, {platform_height}, 3]}}}},
            {{"name": "gem", "body": "trigger", "collider": {{"shape": "sphere", "radius": 0.3}}}},
            {{"name": "crate", "body": "dynamic", "collider": {{"shape": "box", "size": [0.5, 0.5, 0.5]}}}}],
        "entities": [
            {{"prefab": "ground"}},
            {{"prefab": "platform", "at": [4, 0, 0], "source": "arena.ts:14"}},
            {{"prefab": "gem", "at": [4, {}, 0]}},
            {{"prefab": "hero", "at": [0, 0, 0]}}]}}"#,
        platform_height + 0.3
    )
}

const RIGHT: Input = Input { move_x: 1.0, move_z: 0.0, jump: false };
const STILL: Input = Input { move_x: 0.0, move_z: 0.0, jump: false };

fn kinds(w: &World) -> Vec<EventKind> {
    w.events().iter().map(|e| e.kind).collect()
}

fn height(w: &World) -> f32 {
    w.slots()[w.find("hero").unwrap()].position[1]
}

#[test]
fn character_stands_walks_and_turns() {
    let mut w = world(&level(1.0));
    for _ in 0..30 {
        w.tick(STILL, &[]);
    }
    assert!(w.grounded());
    assert!(height(&w).abs() < 0.02, "{}", height(&w));
    for _ in 0..30 {
        w.tick(RIGHT, &[]);
    }
    let hero = &w.slots()[w.find("hero").unwrap()];
    assert!((hero.velocity[0] - 4.0).abs() < 0.01, "{:?}", hero.velocity);
    assert!(hero.position[0] > 1.5 && hero.position[2].abs() < 1e-5, "{:?}", hero.position);
    // Faces +X: a quarter turn about Y.
    assert!((hero.rotation[1] - 0.5f32.sqrt()).abs() < 0.01, "{:?}", hero.rotation);
}

#[test]
fn jump_reaches_its_height_and_reports_landing() {
    let mut w = world(&level(1.0));
    w.tick(STILL, &[]);
    w.tick(STILL, &[]);
    assert!(w.grounded());
    let floor = height(&w);
    let (mut peak, mut landed) = (0.0f32, false);
    for i in 0..90 {
        w.tick(Input { jump: i == 0, ..STILL }, &[]);
        if i == 0 {
            assert_eq!(kinds(&w), [EventKind::Jump]);
        }
        peak = peak.max(height(&w) - floor);
        landed |= kinds(&w).contains(&EventKind::Land);
    }
    assert!((peak - 1.2).abs() < 0.01, "peak {peak}");
    assert!(landed && w.grounded());
}

/// Walks right, jumping whenever it is on the ground; returns whether the gem was touched.
fn plays_through(w: &mut World) -> bool {
    (0..300).any(|i| {
        w.tick(Input { jump: i % 5 == 0 && height(w) < 0.1, ..RIGHT }, &[]);
        kinds(w).contains(&EventKind::Enter)
    })
}

#[test]
fn reach_agrees_with_playing() {
    for height in [0.5, 1.0, 1.15, 1.35, 2.2, 3.0] {
        let mut w = world(&level(height));
        w.tick(STILL, &[]);
        let reach = three_live_sim::reach::reach(&w, "gem").unwrap();
        assert_eq!(reach.reachable, height < 1.2, "{height}: {}", reach.explanation);
        assert_eq!(plays_through(&mut w), reach.reachable, "{height}: {}", reach.explanation);
    }
}

#[test]
fn uneven_scale_changes_a_box() {
    let scene = level(1.0)
        .replace(r#""at": [4, 0, 0],"#, r#""at": [4, 0, 0], "scale": [2, 2.2, 0.5],"#)
        .replace("[4, 1.3, 0]", "[4, 2.5, 0]");
    let mut w = world(&scene);
    let gap = three_live_sim::reach::reach(&w, "gem").unwrap().blocked_by.unwrap();
    assert_eq!(gap.rise, 2.2);
    for _ in 0..120 {
        w.tick(RIGHT, &[]);
    }
    // The platform is now 6 m wide, so its near side is at x = 1, where the hero stops.
    let x = w.slots()[w.find("hero").unwrap()].position[0];
    assert!((x - 0.7).abs() < 0.02, "{x}");
}

#[test]
fn reach_names_the_obstacle_and_the_numbers() {
    let w = world(&level(2.2));
    let reach = three_live_sim::reach::reach(&w, "gem").unwrap();
    let text = &reach.explanation;
    assert!(
        text.contains("'platform' (arena.ts:14)") && text.contains("2.20 m above 'ground'"),
        "{text}"
    );
    assert!(text.contains("highest jump is 1.20 m"), "{text}");
    let gap = reach.blocked_by.unwrap();
    assert_eq!((gap.from.as_str(), gap.to.as_str(), gap.rise), ("ground", "platform", 2.2));
    assert!(three_live_sim::reach::reach(&w, "coin").unwrap_err().contains("gem"));
}

#[test]
fn commands_spawn_move_and_remove() {
    let mut w = world(&level(1.0));
    w.tick(STILL, &[Command::Spawn { prefab: 4, at: [0.0, 5.0, 3.0], token: 42.0 }]);
    let spawned = w.events()[0];
    assert_eq!((spawned.kind, spawned.amount), (EventKind::Spawned, 42.0));
    let id = spawned.a;
    for _ in 0..120 {
        w.tick(STILL, &[]);
    }
    let y = w.slots()[w.slot(id).unwrap()].position[1];
    assert!(y.abs() < 0.02, "the crate fell to the ground: {y}");
    w.tick(STILL, &[Command::Place { entity: id, at: [1.0, 2.0, 1.0] }]);
    assert!(w.slots()[w.slot(id).unwrap()].position[1] > 1.9);
    w.tick(STILL, &[Command::Remove { entity: id }]);
    assert_eq!(w.slot(id), None);
    // The slot is used again, and the old id still means nothing.
    w.tick(STILL, &[Command::Spawn { prefab: 4, at: [0.0; 3], token: 1.0 }]);
    assert_ne!(w.events()[0].a, id);
    w.tick(STILL, &[Command::Remove { entity: id }]);
    assert_eq!(w.commands_rejected(), 1);
}

#[test]
fn falling_off_is_reported_once() {
    let mut w = world(&level(1.0));
    let hero = w.character().unwrap();
    w.tick(STILL, &[Command::Place { entity: hero, at: [50.0, 0.0, 0.0] }]);
    let falls = (0..240).filter(|_| {
        w.tick(STILL, &[]);
        kinds(&w).contains(&EventKind::Fell)
    });
    assert_eq!(falls.count(), 1);
}

#[test]
fn a_trigger_reports_entering_and_leaving() {
    let scene = level(1.0).replace("[4, 1.3, 0]", "[1, 0.3, 0]");
    let mut w = world(&scene);
    let mut seen = vec![];
    for _ in 0..50 {
        w.tick(RIGHT, &[]);
        seen.extend(w.events().iter().filter(|e| e.b != 0).map(|e| (e.kind, e.a, e.b)));
    }
    let (gem, hero) = (w.id(w.find("gem").unwrap()), w.character().unwrap());
    assert_eq!(seen, [(EventKind::Enter, gem, hero), (EventKind::Exit, gem, hero)]);
}

#[test]
fn time_slows_down_instead_of_skipping_ticks() {
    let mut w = world(&level(1.0));
    assert_eq!(w.advance(1.0 / 60.0, 4), 1);
    assert_eq!(w.advance(1.0 / 120.0, 4), 0);
    assert!((w.blend() - 0.5).abs() < 1e-4);
    assert_eq!(w.advance(1.0 / 120.0, 4), 1);
    // A 10-tick hitch runs 4 ticks, gives up the other 6, and leaves no backlog.
    assert_eq!(w.advance(10.0 / 60.0, 4), 4);
    assert!((w.slowed() - 0.1).abs() < 1e-6, "{}", w.slowed());
    assert_eq!(w.advance(1.0 / 60.0, 4), 1);
    // A steady 60 Hz host gets one tick per frame despite rounding.
    assert!((0..10_000).all(|_| w.advance(1.0 / 60.0, 4) == 1));
}

#[test]
fn snapshots_continue_identically() {
    let mut w = world(&level(1.0));
    for i in 0..40 {
        let spawn = Command::Spawn { prefab: 4, at: [0.1 * i as f32, 3.0, 2.0], token: 0.0 };
        w.tick(RIGHT, &[spawn]);
    }
    let mut copy = w.clone();
    for i in 0..120 {
        let input = Input { jump: i % 7 == 0, ..RIGHT };
        w.tick(input, &[]);
        copy.tick(input, &[]);
        assert_eq!(w.state_hash(), copy.state_hash(), "tick {i}");
    }
}

#[test]
fn bad_scenes_say_what_is_wrong() {
    let error = |from: &str, to: &str| {
        let scene = level(1.0);
        assert!(scene.contains(from), "{from}");
        Scene::from_json(scene.replacen(from, to, 1).as_bytes()).unwrap_err()
    };
    assert!(error(r#""prefab": "gem""#, r#""prefab": "gme""#).contains("this scene has: hero"));
    assert!(error("jumpHeight", "jumpheight").contains("expected one of"));
    assert!(error(r#""height": 1.4"#, r#""height": 0.4"#).contains("twice its radius"));
    assert!(error(r#"{"prefab": "ground"}"#, r#"{"prefab": "hero"}"#).contains("one character"));
    let uneven = r#""at": [0, 0, 0], "scale": [1, 2, 1]"#;
    assert!(error(r#""at": [0, 0, 0]"#, uneven).contains("only box colliders"));
    let tilted = r#""at": [0, 0, 0], "rotation": [0.3, 0, 0, 0.95]"#;
    assert!(error(r#""at": [0, 0, 0]"#, tilted).contains("not tilt"));
}

#[test]
fn c_abi_runs_a_scene_and_survives_misuse() {
    let scene = level(1.0);
    let ask = |handle: i64, request: &str| {
        let mut out = vec![0u8; 4096];
        // SAFETY: both pointers come from live buffers of the given lengths.
        let n = unsafe {
            three_live_sim_inspect(
                handle,
                request.as_ptr(),
                request.len(),
                out.as_mut_ptr(),
                out.len(),
            )
        };
        serde_json::from_slice::<serde_json::Value>(&out[..n as usize]).unwrap()
    };
    // SAFETY: every pointer below comes from a live buffer of the given length.
    unsafe {
        let mut message = [0u8; 200];
        let bad = three_live_sim_create(b"{}".as_ptr(), 2, message.as_mut_ptr(), message.len());
        assert_eq!(bad, -2);
        assert!(std::str::from_utf8(&message).unwrap().contains("prefabs"));

        let handle = three_live_sim_create(scene.as_ptr(), scene.len(), std::ptr::null_mut(), 0);
        assert!(handle > 0);
        let mut data = vec![0.0f64; three_live_sim_buffer_len(handle) as usize];
        assert_eq!(three_live_sim_reset(handle, data.as_mut_ptr(), data.len()), 0);
        let start = ask(handle, r#"{"get": "hash"}"#);
        assert_eq!(three_live_sim_advance(handle, 1.0 / 60.0, 4), 1);
        data[0] = 1.0;
        for _ in 0..20 {
            assert_eq!(three_live_sim_tick(handle, data.as_mut_ptr(), data.len()), 0);
        }
        assert_eq!(data[16], 20.0);
        assert_ne!(ask(handle, r#"{"get": "hash"}"#), start);
        let mut poses = vec![0.0f32; 4 * 12];
        assert_eq!(three_live_sim_pose(handle, poses.as_mut_ptr(), poses.len()), 4);
        assert_eq!(poses[0], 2.0, "the first entity is the second prefab, the ground");
        assert_eq!(three_live_sim_pose(handle, poses.as_mut_ptr(), 12), -2);
        assert_eq!(ask(handle, r#"{"get": "reach", "target": "gem"}"#)["reachable"], true);

        assert_eq!(three_live_sim_save(handle), 0);
        let saved = ask(handle, r#"{"get": "hash"}"#);
        three_live_sim_tick(handle, data.as_mut_ptr(), data.len());
        assert_eq!(three_live_sim_restore(handle, data.as_mut_ptr(), data.len()), 0);
        assert_eq!(ask(handle, r#"{"get": "hash"}"#), saved);
        assert_eq!(three_live_sim_reset(handle, data.as_mut_ptr(), data.len()), 0);
        assert_eq!(ask(handle, r#"{"get": "hash"}"#), start);

        data[3] = 1e9; // Far more commands than fit.
        assert_eq!(three_live_sim_tick(handle, data.as_mut_ptr(), data.len()), -2);
        assert_eq!(three_live_sim_tick(handle, data.as_mut_ptr(), 10), -2);
        assert_eq!(three_live_sim_dispose(handle), 0);
        assert_eq!(three_live_sim_tick(handle, data.as_mut_ptr(), data.len()), -1);
        assert!(three_live_sim_random(handle).is_nan());
    }
}
