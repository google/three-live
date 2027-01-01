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

//! The scene description a [`crate::World`] is created from.
//!
//! Units are meters and seconds, Y is up, models face +Z, and a prefab's origin is at its feet, so
//! a collider without an `offset` stands on the origin.

use serde::{Deserialize, Serialize};

/// Most entities alive at once.
pub const MAX_CAPACITY: usize = 4096;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Scene {
    /// Downward acceleration.
    #[serde(default = "default_gravity")]
    pub gravity: f32,
    #[serde(default)]
    pub seed: u64,
    /// Room for entities, including ones spawned later.
    #[serde(default = "default_capacity")]
    pub capacity: usize,
    /// Something that falls below this height reports a `fell` event.
    #[serde(default = "default_fall_height")]
    pub fall_height: f32,
    pub prefabs: Vec<Prefab>,
    #[serde(default)]
    pub entities: Vec<Placement>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Prefab {
    pub name: String,
    #[serde(default)]
    pub body: BodyKind,
    #[serde(default)]
    pub collider: Option<Collider>,
    /// Top speed of a character.
    #[serde(default = "default_speed")]
    pub speed: f32,
    /// How high a character's feet rise in one jump.
    #[serde(default = "default_jump_height")]
    pub jump_height: f32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BodyKind {
    /// Not part of physics. Moves at its velocity, if it has one.
    #[default]
    None,
    /// Solid and never moves.
    Static,
    /// Pushed around by physics.
    Dynamic,
    /// Moved by the input. A scene has at most one.
    Character,
    /// Reports what enters and leaves it. Nothing bumps into it.
    Trigger,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(tag = "shape", rename_all = "camelCase", deny_unknown_fields)]
pub enum Collider {
    Box {
        size: [f32; 3],
        #[serde(default)]
        offset: Option<[f32; 3]>,
    },
    Sphere {
        radius: f32,
        #[serde(default)]
        offset: Option<[f32; 3]>,
    },
    /// An upright capsule. `height` includes the round ends.
    Capsule {
        radius: f32,
        height: f32,
        #[serde(default)]
        offset: Option<[f32; 3]>,
    },
}

impl Collider {
    /// Half the size of the box around the shape.
    pub fn half_extents(&self) -> [f32; 3] {
        match *self {
            Collider::Box { size, .. } => size.map(|s| s * 0.5),
            Collider::Sphere { radius, .. } => [radius; 3],
            Collider::Capsule { radius, height, .. } => [radius, height * 0.5, radius],
        }
    }

    /// Center of the shape relative to the entity. Stands on the origin unless told otherwise.
    pub fn center(&self) -> [f32; 3] {
        let offset = match *self {
            Collider::Box { offset, .. }
            | Collider::Sphere { offset, .. }
            | Collider::Capsule { offset, .. } => offset,
        };
        offset.unwrap_or([0.0, self.half_extents()[1], 0.0])
    }

    fn problem(&self) -> Option<String> {
        let sizes = self.half_extents();
        if !sizes.iter().all(|s| s.is_finite() && *s > 0.0) {
            return Some("collider sizes must be greater than 0".into());
        }
        if !self.center().iter().all(|c| c.is_finite()) {
            return Some("collider offset must be finite".into());
        }
        match *self {
            Collider::Capsule { radius, height, .. } if height < radius * 2.0 => Some(format!(
                "capsule height {height} is less than twice its radius {radius}; height includes \
                 the round ends"
            )),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Placement {
    pub prefab: String,
    /// Unique name to refer to this entity by. Defaults to the prefab's name, numbered if taken.
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub at: [f32; 3],
    /// Turn about the vertical axis, in degrees.
    #[serde(default)]
    pub turn: f32,
    #[serde(default = "one")]
    pub scale: f32,
}

fn default_gravity() -> f32 {
    9.81
}
fn default_capacity() -> usize {
    256
}
fn default_fall_height() -> f32 {
    -20.0
}
fn default_speed() -> f32 {
    4.0
}
fn default_jump_height() -> f32 {
    1.2
}
fn one() -> f32 {
    1.0
}

impl Scene {
    /// Reads and checks a scene. Errors say what to change.
    pub fn from_json(json: &[u8]) -> Result<Scene, String> {
        let mut scene: Scene = serde_json::from_slice(json).map_err(|e| format!("scene: {e}"))?;
        scene.check()?;
        Ok(scene)
    }

    fn check(&mut self) -> Result<(), String> {
        if !(self.gravity.is_finite() && self.gravity >= 0.0) {
            return Err("scene: gravity is a downward acceleration and can't be negative".into());
        }
        if self.capacity > MAX_CAPACITY || self.entities.len() > self.capacity {
            return Err(format!(
                "scene: {} entities with capacity {}; the most is {MAX_CAPACITY}",
                self.entities.len(),
                self.capacity
            ));
        }
        for (i, prefab) in self.prefabs.iter().enumerate() {
            let at = format!("prefab '{}'", prefab.name);
            if self.prefabs[..i].iter().any(|p| p.name == prefab.name) {
                return Err(format!("{at}: defined twice"));
            }
            if prefab.collider.is_none() && prefab.body != BodyKind::None {
                return Err(format!("{at}: body '{}' needs a collider", prefab.body.name()));
            }
            if let Some(problem) = prefab.collider.as_ref().and_then(Collider::problem) {
                return Err(format!("{at}: {problem}"));
            }
            if prefab.body == BodyKind::Character {
                if !matches!(prefab.collider, Some(Collider::Capsule { .. })) {
                    return Err(format!("{at}: a character needs a capsule collider"));
                }
                let positive = |v: f32| v.is_finite() && v >= 0.0;
                if !positive(prefab.speed) || !positive(prefab.jump_height) {
                    return Err(format!("{at}: speed and jumpHeight can't be negative"));
                }
            }
        }
        let mut names: Vec<String> = self.entities.iter().filter_map(|e| e.name.clone()).collect();
        for (i, name) in names.iter().enumerate() {
            if names[..i].contains(name) {
                return Err(format!("entity '{name}': two entities have this name"));
            }
        }
        let mut characters = 0;
        for entity in &mut self.entities {
            let Some(prefab) = self.prefabs.iter().find(|p| p.name == entity.prefab) else {
                let known: Vec<&str> = self.prefabs.iter().map(|p| p.name.as_str()).collect();
                return Err(format!(
                    "entity: unknown prefab '{}'; this scene has: {}",
                    entity.prefab,
                    known.join(", ")
                ));
            };
            characters += usize::from(prefab.body == BodyKind::Character);
            let name = entity.name.get_or_insert_with(|| {
                let mut name = prefab.name.clone();
                let mut n = 2;
                while names.contains(&name) {
                    name = format!("{}{n}", prefab.name);
                    n += 1;
                }
                names.push(name.clone());
                name
            });
            let numbers = [entity.at[0], entity.at[1], entity.at[2], entity.turn, entity.scale];
            if !numbers.iter().all(|n| n.is_finite()) || entity.scale <= 0.0 {
                return Err(format!("entity '{name}': positions must be finite and scale above 0"));
            }
        }
        if characters > 1 {
            return Err("scene: only one character is supported".into());
        }
        Ok(())
    }
}

impl BodyKind {
    pub fn name(self) -> &'static str {
        match self {
            BodyKind::None => "none",
            BodyKind::Static => "static",
            BodyKind::Dynamic => "dynamic",
            BodyKind::Character => "character",
            BodyKind::Trigger => "trigger",
        }
    }
}
