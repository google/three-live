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

//! Entities, time, events, and commands.

use crate::scene::{BodyKind, Scene};
use serde::Serialize;

#[cfg(feature = "physics")]
use crate::physics::Physics;

/// Length of one tick in seconds.
pub const STEP: f32 = 1.0 / 60.0;
/// Most events kept for one tick. Later ones are counted in [`World::events_dropped`].
pub const MAX_EVENTS: usize = 256;

/// What happened, with the codes reported to hosts. Codes shared with Three-Live's basic
/// simulation have the same numbers there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[repr(i32)]
pub enum EventKind {
    /// `a` left the ground by jumping.
    Jump = 1,
    /// `a` landed; `amount` is the fall speed.
    Land = 2,
    /// `b` entered trigger `a`.
    Enter = 5,
    /// `b` left trigger `a`.
    Exit = 6,
    /// `a` fell below the scene's `fallHeight`.
    Fell = 8,
    /// `a` was spawned by the command with token `amount`.
    Spawned = 9,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Event {
    pub kind: EventKind,
    pub a: u32,
    /// The other entity, or 0.
    pub b: u32,
    pub at: [f32; 3],
    pub amount: f32,
}

/// What the player asks for during one tick.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Input {
    /// Direction to move in world space, at most 1 long.
    pub move_x: f32,
    pub move_z: f32,
    pub jump: bool,
}

/// A change requested from outside. Applied at the start of the next tick.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Command {
    /// `token` comes back in the `Spawned` event.
    Spawn {
        prefab: u32,
        at: [f32; 3],
        token: f32,
    },
    Remove {
        entity: u32,
    },
    Place {
        entity: u32,
        at: [f32; 3],
    },
    SetVelocity {
        entity: u32,
        velocity: [f32; 3],
    },
}

#[derive(Debug, Clone)]
pub struct Entity {
    /// Changes whenever a slot is reused, so an old id never refers to a new entity.
    generation: u32,
    pub live: bool,
    pub name: String,
    pub prefab: u32,
    pub scale: [f32; 3],
    /// Where its author wrote it, if known.
    pub source: Option<String>,
    pub position: [f32; 3],
    pub rotation: [f32; 4],
    pub velocity: [f32; 3],
    previous_position: [f32; 3],
    previous_rotation: [f32; 4],
}

/// How many low bits of an entity id are its slot number plus one.
const SLOT_BITS: u32 = 13;
const GENERATION_MASK: u32 = (1 << 18) - 1;

#[derive(Clone)]
pub struct World {
    pub(crate) scene: Scene,
    entities: Vec<Entity>,
    pub(crate) character: Option<usize>,
    pub(crate) grounded: bool,
    tick: u64,
    random: u64,
    events: Vec<Event>,
    events_dropped: u32,
    commands_rejected: u32,
    /// Real time not yet simulated.
    pending: f64,
    /// Real time given up because the host could not keep up.
    slowed: f64,
    #[cfg(feature = "physics")]
    physics: Physics,
}

impl World {
    pub fn new(scene: Scene) -> World {
        let mut world = World {
            entities: Vec::with_capacity(scene.capacity),
            character: None,
            grounded: false,
            tick: 0,
            random: scene.seed,
            events: Vec::with_capacity(MAX_EVENTS),
            events_dropped: 0,
            commands_rejected: 0,
            pending: 0.0,
            slowed: 0.0,
            #[cfg(feature = "physics")]
            physics: Physics::new(&scene),
            scene,
        };
        for placement in world.scene.entities.clone() {
            let prefab = world.scene.prefabs.iter().position(|p| p.name == placement.prefab);
            let Some(prefab) = prefab else { continue };
            let name = placement.name.unwrap_or_default();
            let slot =
                world.add(prefab as u32, name, placement.at, placement.rotation, placement.scale);
            if let Some(slot) = slot {
                world.entities[slot].source = placement.source;
            }
        }
        world
    }

    pub fn scene(&self) -> &Scene {
        &self.scene
    }

    /// Slots in use or used before. Empty ones have `live` unset.
    pub fn slots(&self) -> &[Entity] {
        &self.entities
    }

    pub fn tick_count(&self) -> u64 {
        self.tick
    }

    pub fn events(&self) -> &[Event] {
        &self.events
    }

    pub fn events_dropped(&self) -> u32 {
        self.events_dropped
    }

    /// Commands that named a missing entity or prefab, or had no room to spawn.
    pub fn commands_rejected(&self) -> u32 {
        self.commands_rejected
    }

    /// Seconds of real time given up because the host could not keep up.
    pub fn slowed(&self) -> f64 {
        self.slowed
    }

    pub fn grounded(&self) -> bool {
        self.grounded
    }

    pub fn character(&self) -> Option<u32> {
        self.character.map(|slot| self.id(slot))
    }

    pub fn id(&self, slot: usize) -> u32 {
        (self.entities[slot].generation << SLOT_BITS) | (slot as u32 + 1)
    }

    /// Counts how often a slot has been reused.
    pub fn generation(&self, slot: usize) -> u32 {
        self.entities[slot].generation
    }

    /// Index of a live entity.
    pub fn slot(&self, id: u32) -> Option<usize> {
        let slot = (id & ((1 << SLOT_BITS) - 1)).checked_sub(1)? as usize;
        let entity = self.entities.get(slot)?;
        (entity.live && entity.generation == id >> SLOT_BITS).then_some(slot)
    }

    pub fn find(&self, name: &str) -> Option<usize> {
        self.entities.iter().position(|e| e.live && e.name == name)
    }

    /// A number from 0 up to but not including 1, from the scene's seed (SplitMix64).
    pub fn random(&mut self) -> f64 {
        self.random = self.random.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.random;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
    }

    /// Adds `dt` seconds of real time and returns how many ticks to run now.
    ///
    /// When more than `most` ticks are due, the rest of the time is given up: the simulation runs
    /// slower than real time, but no tick is ever skipped.
    pub fn advance(&mut self, dt: f64, most: u32) -> u32 {
        const TICK: f64 = 1.0 / 60.0;
        if dt.is_finite() && dt > 0.0 {
            self.pending += dt;
        }
        // Tolerates rounding, so that a 60 Hz host runs one tick per frame.
        let due = ((self.pending / TICK) + 1e-6) as u64;
        let run = due.min(most as u64);
        self.pending = (self.pending - due as f64 * TICK).max(0.0);
        self.slowed += (due - run) as f64 * TICK;
        run as u32
    }

    /// How far real time is between the last two ticks, from 0 to 1.
    pub fn blend(&self) -> f32 {
        (self.pending * 60.0).clamp(0.0, 1.0) as f32
    }

    /// Runs one tick: commands, movement, physics, then events.
    pub fn tick(&mut self, input: Input, commands: &[Command]) {
        self.tick += 1;
        self.events.clear();
        for e in &mut self.entities {
            e.previous_position = e.position;
            e.previous_rotation = e.rotation;
        }
        for command in commands {
            if !self.apply(*command) {
                self.commands_rejected += 1;
            }
        }
        for slot in 0..self.entities.len() {
            let prefab = self.entities[slot].prefab as usize;
            let e = &mut self.entities[slot];
            if e.live && self.scene.prefabs[prefab].body == BodyKind::None {
                for axis in 0..3 {
                    e.position[axis] += e.velocity[axis] * STEP;
                }
            }
        }
        #[cfg(feature = "physics")]
        self.tick_physics(input);
        #[cfg(not(feature = "physics"))]
        let _ = input;
        for slot in 0..self.entities.len() {
            let e = &self.entities[slot];
            let limit = self.scene.fall_height;
            if e.live && e.position[1] < limit && e.previous_position[1] >= limit {
                let at = e.position;
                let a = self.id(slot);
                self.emit(Event { kind: EventKind::Fell, a, b: 0, at, amount: 0.0 });
            }
        }
    }

    #[cfg(feature = "physics")]
    fn tick_physics(&mut self, input: Input) {
        if let Some(slot) = self.character {
            let prefab = &self.scene.prefabs[self.entities[slot].prefab as usize];
            let was_grounded = self.grounded;
            let e = &mut self.entities[slot];
            let falling = -e.velocity[1];
            let (grounded, jumped) =
                self.physics.move_character(slot, prefab, e, input, was_grounded);
            self.grounded = grounded;
            let (at, a) = (e.position, self.id(slot));
            if jumped {
                self.emit(Event { kind: EventKind::Jump, a, b: 0, at, amount: 0.0 });
            }
            if grounded && !was_grounded {
                let amount = falling.max(0.0);
                self.emit(Event { kind: EventKind::Land, a, b: 0, at, amount });
            }
        }
        let overlaps = self.physics.step(&mut self.entities);
        for (entered, trigger, other) in overlaps {
            // An entity removed during this tick no longer has anything to report.
            if !self.entities[trigger].live || !self.entities[other].live {
                continue;
            }
            self.emit(Event {
                kind: if entered { EventKind::Enter } else { EventKind::Exit },
                a: self.id(trigger),
                b: self.id(other),
                at: self.entities[other].position,
                amount: 0.0,
            });
        }
    }

    fn emit(&mut self, event: Event) {
        if self.events.len() < MAX_EVENTS {
            self.events.push(event);
        } else {
            self.events_dropped += 1;
        }
    }

    fn apply(&mut self, command: Command) -> bool {
        match command {
            Command::Spawn { prefab, at, token } => {
                let Some(p) = self.scene.prefabs.get(prefab as usize) else { return false };
                // Movement follows one character, so a second one could never move.
                if p.body == BodyKind::Character && self.character.is_some() {
                    return false;
                }
                let name = format!("{}#{}", p.name, self.tick);
                let Some(slot) = self.add(prefab, name, at, [0.0, 0.0, 0.0, 1.0], [1.0; 3]) else {
                    return false;
                };
                let a = self.id(slot);
                self.emit(Event { kind: EventKind::Spawned, a, b: 0, at, amount: token });
                true
            }
            Command::Remove { entity } => {
                let Some(slot) = self.slot(entity) else { return false };
                let e = &mut self.entities[slot];
                e.live = false;
                e.generation = (e.generation + 1) & GENERATION_MASK;
                if self.character == Some(slot) {
                    self.character = None;
                    self.grounded = false;
                }
                #[cfg(feature = "physics")]
                self.physics.remove(slot);
                true
            }
            Command::Place { entity, at } => {
                let Some(slot) = self.slot(entity) else { return false };
                let e = &mut self.entities[slot];
                // Jumps there rather than gliding.
                e.position = at;
                e.previous_position = at;
                e.velocity = [0.0; 3];
                if self.character == Some(slot) {
                    self.grounded = false;
                }
                #[cfg(feature = "physics")]
                self.physics.place(slot, at);
                true
            }
            Command::SetVelocity { entity, velocity } => {
                let Some(slot) = self.slot(entity) else { return false };
                self.entities[slot].velocity = velocity;
                #[cfg(feature = "physics")]
                self.physics.set_velocity(slot, velocity);
                true
            }
        }
    }

    fn add(
        &mut self,
        prefab: u32,
        name: String,
        at: [f32; 3],
        rotation: [f32; 4],
        scale: [f32; 3],
    ) -> Option<usize> {
        let slot = match self.entities.iter().position(|e| !e.live) {
            Some(slot) => slot,
            None if self.entities.len() < self.scene.capacity => self.entities.len(),
            None => return None,
        };
        let generation = self.entities.get(slot).map_or(0, |e| e.generation);
        let entity = Entity {
            generation,
            live: true,
            name,
            prefab,
            scale,
            source: None,
            position: at,
            rotation,
            velocity: [0.0; 3],
            previous_position: at,
            previous_rotation: rotation,
        };
        #[cfg(feature = "physics")]
        self.physics.add(slot, &self.scene.prefabs[prefab as usize], &entity);
        if self.scene.prefabs[prefab as usize].body == BodyKind::Character {
            self.character = Some(slot);
        }
        if slot == self.entities.len() {
            self.entities.push(entity);
        } else {
            self.entities[slot] = entity;
        }
        Some(slot)
    }

    /// Where to draw `slot`, `blend` of the way from the previous tick to the latest.
    pub fn pose(&self, slot: usize, blend: f32) -> ([f32; 3], [f32; 4]) {
        let e = &self.entities[slot];
        let mut position = [0.0; 3];
        for (axis, value) in position.iter_mut().enumerate() {
            let from = e.previous_position[axis];
            *value = from + (e.position[axis] - from) * blend;
        }
        (position, mix(e.previous_rotation, e.rotation, blend))
    }

    /// A number that is equal on every platform exactly when the simulation state is.
    pub fn state_hash(&self) -> u64 {
        let mut hash = 0xcbf2_9ce4_8422_2325u64;
        let mut add = |value: u64| {
            for byte in value.to_le_bytes() {
                hash = (hash ^ byte as u64).wrapping_mul(0x0100_0000_01b3);
            }
        };
        add(self.tick);
        add(self.random);
        add(self.grounded as u64);
        for (slot, e) in self.entities.iter().enumerate() {
            add(if e.live { self.id(slot) as u64 } else { 0 });
            if e.live {
                let numbers = e.position.iter().chain(&e.rotation).chain(&e.velocity);
                numbers.for_each(|n| add(n.to_bits() as u64));
            }
        }
        hash
    }
}

/// Shortest blend between two rotations. Uses only operations that round the same everywhere.
pub(crate) fn mix(a: [f32; 4], b: [f32; 4], t: f32) -> [f32; 4] {
    let dot: f32 = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    let sign = if dot < 0.0 { -1.0 } else { 1.0 };
    let mut out = [0.0; 4];
    for i in 0..4 {
        out[i] = a[i] + (b[i] * sign - a[i]) * t;
    }
    let length =
        (out[0] * out[0] + out[1] * out[1] + out[2] * out[2] + out[3] * out[3]).sqrt().max(1e-9);
    out.map(|v| v / length)
}
