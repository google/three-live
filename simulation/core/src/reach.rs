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

//! Explains whether a character could get to something, and if not, what would have to change.
//!
//! This compares heights and distances between the flat tops of static boxes. It doesn't look for
//! walls or ceilings in the way, so "reachable" means "not too high or too far", while
//! "unreachable" is a real obstacle. Playing through the scene is the way to prove it can be done.

use crate::scene::{BodyKind, Collider};
use crate::world::World;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reach {
    pub target: String,
    pub reachable: bool,
    /// Surfaces to cross on the way, starting under the character.
    pub route: Vec<String>,
    /// One or two sentences, with measurements in meters.
    pub explanation: String,
    /// How high the character's feet rise in one jump.
    pub jump_height: f64,
    /// How far it travels in a jump that lands at the same height.
    pub jump_distance: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked_by: Option<Gap>,
}

/// The step that can't be made.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gap {
    pub from: String,
    pub to: String,
    /// How far up it is.
    pub rise: f64,
    /// How far across it is.
    pub distance: f64,
}

/// An upright box around something.
#[derive(Debug, Clone)]
struct Bounds {
    name: String,
    /// The name in quotes, and where it was written if known.
    label: String,
    min: [f32; 3],
    max: [f32; 3],
}

impl Bounds {
    /// Horizontal distance between two boxes, 0 if one is above the other.
    fn across(&self, other: &Bounds) -> f32 {
        let gap = |axis: usize| {
            (other.min[axis] - self.max[axis]).max(self.min[axis] - other.max[axis]).max(0.0)
        };
        (gap(0) * gap(0) + gap(2) * gap(2)).sqrt()
    }

    /// How far `inner` is from this box's nearest edge. Negative if it sticks out.
    fn inset(&self, inner: &Bounds) -> f32 {
        let edge =
            |axis: usize| (inner.min[axis] - self.min[axis]).min(self.max[axis] - inner.max[axis]);
        edge(0).min(edge(2))
    }

    /// Whether `other` is over this box.
    fn is_under(&self, other: &Bounds) -> bool {
        let middle = |axis: usize| (other.min[axis] + other.max[axis]) * 0.5;
        let over = |axis: usize| middle(axis) >= self.min[axis] && middle(axis) <= self.max[axis];
        over(0) && over(2) && other.max[1] > self.max[1]
    }
}

fn bounds(world: &World, slot: usize) -> Option<Bounds> {
    let e = &world.slots()[slot];
    let collider = world.scene().prefabs[e.prefab as usize].collider.as_ref()?;
    let (mut half, mut center) = (collider.half_extents(), collider.center());
    for axis in 0..3 {
        half[axis] *= e.scale[axis];
        center[axis] *= e.scale[axis];
    }
    // Columns of the rotation matrix, whose sizes give the box around the turned shape.
    let [x, y, z, w] = e.rotation;
    let m = [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - w * z), 2.0 * (x * z + w * y)],
        [2.0 * (x * y + w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - w * x)],
        [2.0 * (x * z - w * y), 2.0 * (y * z + w * x), 1.0 - 2.0 * (x * x + y * y)],
    ];
    let (mut min, mut max) = ([0.0; 3], [0.0; 3]);
    for axis in 0..3 {
        let middle: f32 = e.position[axis] + (0..3).map(|i| m[axis][i] * center[i]).sum::<f32>();
        let size: f32 = match collider {
            Collider::Sphere { .. } => half[axis],
            _ => (0..3).map(|i| m[axis][i].abs() * half[i]).sum(),
        };
        min[axis] = middle - size;
        max[axis] = middle + size;
    }
    let label = match &e.source {
        Some(source) => format!("'{}' ({source})", e.name),
        None => format!("'{}'", e.name),
    };
    Some(Bounds { name: e.name.clone(), label, min, max })
}

struct Jumper {
    radius: f32,
    height: f32,
    gravity: f32,
    jump: f32,
    speed: f32,
}

/// Slack for rounding and the small gap physics keeps around a character.
const SLACK: f32 = 0.02;

impl Jumper {
    /// Farthest it can go across while its feet are at least `rise` above the takeoff.
    fn distance(&self, rise: f32) -> f32 {
        if rise > self.jump + SLACK || self.gravity <= 0.0 {
            return 0.0;
        }
        let up = (2.0 * self.jump / self.gravity).sqrt();
        let down = (2.0 * (self.jump - rise).max(0.0) / self.gravity).sqrt();
        self.speed * (up + down)
    }

    fn can_step(&self, from: &Bounds, to: &Bounds) -> bool {
        let rise = to.max[1] - from.max[1];
        rise <= self.jump + SLACK && from.across(to) <= self.distance(rise) + SLACK
    }

    /// How much too high `target` is for a character jumping from `from`, or 0.
    fn touch_rise(&self, from: &Bounds, target: &Bounds) -> f32 {
        (target.min[1] - (from.max[1] + self.height)).max(0.0)
    }

    fn can_touch(&self, from: &Bounds, target: &Bounds, surfaces: &[Bounds]) -> bool {
        let rise = self.touch_rise(from, target);
        let across = (from.across(target) - self.radius).max(0.0);
        if rise > self.jump + SLACK || across > self.distance(rise) + SLACK {
            return false;
        }
        // Something solid under the target also keeps the character from walking up to it from
        // below, unless the target is close enough to the edge to touch from the side.
        surfaces.iter().all(|s| {
            s.name == from.name
                || !s.is_under(target)
                || s.max[1] <= from.max[1] + SLACK
                || s.inset(target) <= self.radius + SLACK
                || self.can_step(from, s)
        })
    }
}

/// To centimeters.
fn round(v: f32) -> f64 {
    (v as f64 * 100.0).round() / 100.0
}

/// Checks whether the character could get to the entity called `target`.
pub fn reach(world: &World, target: &str) -> Result<Reach, String> {
    let live = || world.slots().iter().enumerate().filter(|(_, e)| e.live);
    let body = |prefab: u32| world.scene().prefabs[prefab as usize].body;
    let Some(slot) = world.find(target) else {
        let names: Vec<&str> = live().map(|(_, e)| e.name.as_str()).collect();
        return Err(format!("no entity called '{target}'; there are: {}", names.join(", ")));
    };
    let goal = bounds(world, slot)
        .ok_or_else(|| format!("'{target}' has no collider, so nothing can touch it"))?;
    let Some(player) = world.character.and_then(|slot| bounds(world, slot)) else {
        return Err("the scene has no character".into());
    };
    let prefab = world
        .character
        .map(|slot| &world.scene().prefabs[world.slots()[slot].prefab as usize])
        .ok_or("the scene has no character")?;
    let me = Jumper {
        radius: (player.max[0] - player.min[0]) * 0.5,
        height: player.max[1] - player.min[1],
        gravity: world.scene().gravity,
        jump: prefab.jump_height,
        speed: prefab.speed,
    };
    let surfaces: Vec<Bounds> = live()
        .filter(|(_, e)| body(e.prefab) == BodyKind::Static)
        .filter_map(|(slot, _)| bounds(world, slot))
        .collect();

    let mut result = Reach {
        target: target.to_string(),
        reachable: false,
        route: Vec::new(),
        explanation: String::new(),
        jump_height: round(me.jump),
        jump_distance: round(me.distance(0.0)),
        blocked_by: None,
    };

    // The highest surface under the character's feet.
    let start = (0..surfaces.len())
        .filter(|&i| {
            surfaces[i].across(&player) <= 0.0 && surfaces[i].max[1] <= player.min[1] + 0.1
        })
        .max_by(|&a, &b| surfaces[a].max[1].total_cmp(&surfaces[b].max[1]));
    let Some(start) = start else {
        result.explanation = format!(
            "Nothing static is under {}, so it falls. Add ground below it or move it.",
            player.label
        );
        return Ok(result);
    };

    // Breadth first, so the route has the fewest jumps.
    let mut came_from: Vec<Option<usize>> = vec![None; surfaces.len()];
    let mut visited = vec![start];
    let mut next = 0;
    while next < visited.len() {
        let from = visited[next];
        next += 1;
        for to in 0..surfaces.len() {
            if !visited.contains(&to) && me.can_step(&surfaces[from], &surfaces[to]) {
                came_from[to] = Some(from);
                visited.push(to);
            }
        }
    }

    if let Some(&last) = visited.iter().find(|&&i| me.can_touch(&surfaces[i], &goal, &surfaces)) {
        let mut at = Some(last);
        while let Some(i) = at {
            result.route.insert(0, surfaces[i].name.clone());
            at = came_from[i];
        }
        result.reachable = true;
        result.explanation = format!(
            "{} is within jumping height and distance by way of: {}. Walls and ceilings \
             aren't checked; play it through to be sure.",
            goal.label,
            result.route.join(", ")
        );
        return Ok(result);
    }

    // Blame the surface the target stands on if that can't be reached, otherwise the target.
    let support = (0..surfaces.len())
        .filter(|i| !visited.contains(i) && surfaces[*i].is_under(&goal))
        .max_by(|&a, &b| surfaces[a].max[1].total_cmp(&surfaces[b].max[1]));
    let rise_to = |from: &Bounds| match support {
        Some(s) => surfaces[s].max[1] - from.max[1],
        None => me.touch_rise(from, &goal),
    };
    let across_to = |from: &Bounds| match support {
        Some(s) => from.across(&surfaces[s]),
        None => (from.across(&goal) - me.radius).max(0.0),
    };
    // The reachable surface that comes closest.
    let miss = |i: usize| {
        let (rise, across) = (rise_to(&surfaces[i]), across_to(&surfaces[i]));
        (rise - me.jump).max(0.0) + (across - me.distance(rise.min(me.jump))).max(0.0)
    };
    let from =
        visited.iter().copied().min_by(|&a, &b| miss(a).total_cmp(&miss(b))).unwrap_or(start);
    let from = &surfaces[from];
    let (rise, across) = (rise_to(from), across_to(from));
    let to = support.map_or(&goal, |s| &surfaces[s]);
    let gap = Gap {
        from: from.name.clone(),
        to: to.name.clone(),
        rise: round(rise),
        distance: round(across),
    };
    let lead = match support {
        None => format!("{} can't be reached: ", goal.label),
        Some(_) => format!("{} can't be reached because {} can't be: ", goal.label, to.label),
    };
    let why = if rise > me.jump + SLACK {
        let above = if support.is_none() {
            format!("it is {rise:.2} m above the head of {} standing on", player.label)
        } else {
            format!("its top is {rise:.2} m above")
        };
        format!(
            "{above} {}, and the highest jump is {:.2} m. Lower it by at least {:.2} m, raise \
             jumpHeight, or add a step in between.",
            from.label,
            me.jump,
            rise - me.jump
        )
    } else {
        format!(
            "it is {across:.2} m across from {}, and a jump {} covers {:.2} m. Move it closer, \
             raise speed or jumpHeight, or add something to stand on in between.",
            from.label,
            if rise > SLACK { format!("that rises {rise:.2} m") } else { "there".into() },
            me.distance(rise)
        )
    };
    result.explanation = lead + &why;
    result.blocked_by = Some(gap);
    Ok(result)
}
