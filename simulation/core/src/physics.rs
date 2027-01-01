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

//! Rapier behind the few operations a [`crate::World`] needs.

use crate::scene::{BodyKind, Collider, Prefab, Scene};
use crate::world::{mix, Entity, Input, STEP};
use rapier3d::control::{CharacterLength, KinematicCharacterController};
use rapier3d::prelude::*;
use std::sync::Mutex;

/// How quickly a character reaches its speed, in meters per second squared.
const ACCELERATION: f32 = 40.0;
/// Gap Rapier keeps between a character and what it touches.
const SKIN: f32 = 0.01;
/// How much of the way a character turns toward its heading each tick.
const TURN: f32 = 0.25;

/// `(entered, trigger slot, other slot)`.
pub type Overlap = (bool, usize, usize);

pub struct Physics {
    world: PhysicsWorld,
    bodies: Vec<Option<RigidBodyHandle>>,
}

impl Clone for Physics {
    fn clone(&self) -> Self {
        let w = &self.world;
        // The pipelines and the CCD solver only hold scratch space.
        let world = PhysicsWorld {
            gravity: w.gravity,
            integration_parameters: w.integration_parameters,
            islands: w.islands.clone(),
            broad_phase: w.broad_phase.clone(),
            narrow_phase: w.narrow_phase.clone(),
            bodies: w.bodies.clone(),
            colliders: w.colliders.clone(),
            impulse_joints: w.impulse_joints.clone(),
            multibody_joints: w.multibody_joints.clone(),
            ..PhysicsWorld::new()
        };
        Physics { world, bodies: self.bodies.clone() }
    }
}

/// Collects trigger events from Rapier.
#[derive(Default)]
struct Overlaps(Mutex<Vec<Overlap>>);

impl EventHandler for Overlaps {
    fn handle_collision_event(
        &self,
        _bodies: &RigidBodySet,
        colliders: &ColliderSet,
        event: CollisionEvent,
        _pair: Option<&ContactPair>,
    ) {
        let (Some(a), Some(b)) =
            (colliders.get(event.collider1()), colliders.get(event.collider2()))
        else {
            return;
        };
        let (trigger, other) = if a.is_sensor() { (a, b) } else { (b, a) };
        if trigger.is_sensor() && !other.is_sensor() {
            if let Ok(mut list) = self.0.lock() {
                list.push((event.started(), trigger.user_data as usize, other.user_data as usize));
            }
        }
    }

    fn handle_contact_force_event(
        &self,
        _dt: Real,
        _bodies: &RigidBodySet,
        _colliders: &ColliderSet,
        _pair: &ContactPair,
        _force: Real,
    ) {
    }

    fn handle_soft_body_tear_event(&self, _bodies: &SoftBodySet, _event: &SoftBodyTearEvent) {}
}

impl Overlaps {
    /// In a fixed order, whatever order Rapier found them in.
    fn take(self) -> Vec<Overlap> {
        let mut list = self.0.into_inner().unwrap_or_default();
        list.sort_unstable();
        list
    }
}

/// Half the size of the box around the shape.
fn half_size(collider: &Collider, scale: [f32; 3]) -> [f32; 3] {
    let half = collider.half_extents();
    [half[0] * scale[0], half[1] * scale[1], half[2] * scale[2]]
}

fn shape(collider: &Collider, scale: [f32; 3]) -> SharedShape {
    let [x, y, z] = half_size(collider, scale);
    // Round shapes are scaled evenly, which `Scene` checks.
    let scale = scale[0];
    match *collider {
        Collider::Box { .. } => SharedShape::cuboid(x, y, z),
        Collider::Sphere { radius, .. } => SharedShape::ball(radius * scale),
        Collider::Capsule { radius, height, .. } => {
            // Rapier rejects an exactly flat middle section.
            let half = ((height * 0.5 - radius) * scale).max(1e-4);
            SharedShape::capsule_y(half, radius * scale)
        }
    }
}

fn vector(v: [f32; 3]) -> Vector {
    Vector::new(v[0], v[1], v[2])
}

fn center(collider: &Collider, scale: [f32; 3]) -> Vector {
    let c = collider.center();
    Vector::new(c[0] * scale[0], c[1] * scale[1], c[2] * scale[2])
}

impl Physics {
    pub fn new(scene: &Scene) -> Physics {
        let mut world = PhysicsWorld::new();
        world.gravity = Vector::new(0.0, -scene.gravity, 0.0);
        world.integration_parameters.dt = STEP;
        Physics { world, bodies: Vec::new() }
    }

    pub fn add(&mut self, slot: usize, prefab: &Prefab, entity: &Entity) {
        if self.bodies.len() <= slot {
            self.bodies.resize(slot + 1, None);
        }
        let Some(collider) = &prefab.collider else { return };
        let body = match prefab.body {
            BodyKind::None => return,
            BodyKind::Static | BodyKind::Trigger => RigidBodyBuilder::fixed(),
            BodyKind::Dynamic => RigidBodyBuilder::dynamic(),
            BodyKind::Character => RigidBodyBuilder::kinematic_position_based(),
        };
        let [x, y, z, w] = entity.rotation;
        let body =
            body.pose(Pose::from_parts(vector(entity.position), Rotation::from_xyzw(x, y, z, w)));
        let mut built = ColliderBuilder::new(shape(collider, entity.scale))
            .translation(center(collider, entity.scale))
            .user_data(slot as u128);
        if prefab.body == BodyKind::Trigger {
            built = built
                .sensor(true)
                .active_events(ActiveEvents::COLLISION_EVENTS)
                .active_collision_types(ActiveCollisionTypes::all());
        }
        let (body, collider) = self.world.insert(body, built);
        self.bodies[slot] = Some(body);
        // Makes it solid to a character that moves before the next step.
        let aabb = self.world.colliders[collider].compute_aabb();
        self.world.broad_phase.set_aabb(&self.world.integration_parameters, collider, aabb);
    }

    pub fn remove(&mut self, slot: usize) {
        if let Some(handle) = self.bodies.get_mut(slot).and_then(Option::take) {
            self.world.remove_body(handle);
        }
    }

    fn body(&mut self, slot: usize) -> Option<&mut RigidBody> {
        let handle = (*self.bodies.get(slot)?)?;
        self.world.bodies.get_mut(handle)
    }

    pub fn place(&mut self, slot: usize, at: [f32; 3]) {
        if let Some(body) = self.body(slot) {
            body.set_translation(vector(at), true);
            if body.is_dynamic() {
                body.set_linvel(Vector::ZERO, true);
            }
        }
    }

    pub fn set_velocity(&mut self, slot: usize, velocity: [f32; 3]) {
        if let Some(body) = self.body(slot).filter(|b| b.is_dynamic()) {
            body.set_linvel(vector(velocity), true);
        }
    }

    /// Moves a character by the input and gravity, and returns whether it stands on something and
    /// whether it jumped.
    pub fn move_character(
        &mut self,
        slot: usize,
        prefab: &Prefab,
        entity: &mut Entity,
        input: Input,
        grounded: bool,
    ) -> (bool, bool) {
        let (Some(Some(handle)), Some(collider)) = (self.bodies.get(slot), &prefab.collider) else {
            return (false, false);
        };
        let handle = *handle;
        let gravity = -self.world.gravity.y;

        // Head toward the requested speed.
        let (mut x, mut z) = (input.move_x, input.move_z);
        let length = (x * x + z * z).sqrt();
        if length > 1.0 {
            (x, z) = (x / length, z / length);
        }
        let (dx, dz) =
            (x * prefab.speed - entity.velocity[0], z * prefab.speed - entity.velocity[2]);
        let change = (dx * dx + dz * dz).sqrt();
        let share = if change > 0.0 { (ACCELERATION * STEP / change).min(1.0) } else { 0.0 };
        entity.velocity[0] += dx * share;
        entity.velocity[2] += dz * share;

        let jumped = input.jump && grounded && prefab.jump_height > 0.0;
        if jumped {
            entity.velocity[1] = (2.0 * gravity * prefab.jump_height).sqrt();
        } else if grounded {
            entity.velocity[1] = 0.0;
        }
        // Exact for constant gravity, so a jump peaks at `jumpHeight` whatever the step length.
        let walking = grounded && !jumped;
        let rise = if walking {
            0.0 // Snapping to the ground follows it down.
        } else {
            entity.velocity[1] * STEP - 0.5 * gravity * STEP * STEP
        };
        entity.velocity[1] -= gravity * STEP;

        let wanted = Vector::new(entity.velocity[0] * STEP, rise, entity.velocity[2] * STEP);
        let controller = KinematicCharacterController {
            offset: CharacterLength::Absolute(SKIN),
            snap_to_ground: Some(CharacterLength::Absolute(0.1)),
            ..Default::default()
        };
        let solid = QueryFilter::default().exclude_rigid_body(handle).exclude_sensors();
        let queries = self.world.query_pipeline().with_filter(solid);
        let at = vector(entity.position) + center(collider, entity.scale);
        // Smaller by the gap, so that feet rest on the ground rather than above it.
        let half = half_size(collider, entity.scale);
        let (radius, tall) = ((half[0] - SKIN).max(SKIN), half[1] - half[0]);
        let moved = controller.move_shape(
            STEP,
            &queries,
            &Capsule::new_y(tall.max(1e-4), radius),
            &Pose::from_translation(at),
            wanted,
            |_| {},
        );
        if rise > 0.0 && moved.translation.y < rise * 0.5 {
            entity.velocity[1] = 0.0; // Hit its head.
        }
        for axis in [0, 2] {
            // A wall takes away speed, so a character doesn't shoot off when it gets past.
            entity.velocity[axis] = moved.translation[axis] / STEP;
        }

        if x * x + z * z > 1e-4 {
            entity.rotation = mix(entity.rotation, heading(x, z), TURN);
        }
        let to = vector(entity.position) + moved.translation;
        entity.position = [to.x, to.y, to.z];
        let [qx, qy, qz, qw] = entity.rotation;
        if let Some(body) = self.world.bodies.get_mut(handle) {
            let rotation = Rotation::from_xyzw(qx, qy, qz, qw);
            body.set_next_kinematic_position(Pose::from_parts(to, rotation));
        }
        let grounded = moved.grounded && rise <= 0.0;
        if grounded {
            entity.velocity[1] = 0.0;
        }
        (grounded, jumped)
    }

    /// Runs one step and copies where dynamic bodies ended up.
    pub fn step(&mut self, entities: &mut [Entity]) -> Vec<Overlap> {
        let overlaps = Overlaps::default();
        self.world.step_with_events(&(), &overlaps);
        for (slot, handle) in self.bodies.iter().enumerate() {
            let Some(body) = handle.and_then(|h| self.world.bodies.get(h)) else { continue };
            if body.is_dynamic() {
                let (t, r, v) = (body.translation(), body.rotation(), body.linvel());
                let e = &mut entities[slot];
                e.position = [t.x, t.y, t.z];
                e.rotation = [r.x, r.y, r.z, r.w];
                e.velocity = [v.x, v.y, v.z];
            }
        }
        overlaps.take()
    }
}

/// Rotation that turns +Z toward `(x, z)`, without trigonometry so that it is exact everywhere.
fn heading(x: f32, z: f32) -> [f32; 4] {
    let length = (x * x + z * z).sqrt();
    let (sin, cos) = (x / length, z / length);
    let half_cos = ((1.0 + cos) * 0.5).max(0.0).sqrt();
    let half_sin = ((1.0 - cos) * 0.5).max(0.0).sqrt();
    [0.0, if sin < 0.0 { -half_sin } else { half_sin }, 0.0, half_cos]
}
