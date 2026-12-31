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

//! Rigid bodies and joints: a sequential-impulse solver with fixed iteration counts.
//!
//! This is the same solver as `three-live/src/xr/sim/rigid-body.ts`, step for step. The golden
//! files in `testdata/golden/sim_*` check that the two stay in agreement, so a change here needs
//! the same change there.

use super::math::*;
use super::traits::{BodyMode, Joint, JointType, RigidBody, Shape};
use super::world::{Body, BodyState, EventKind, JointState, World, NO_BODY};

const GRAVITY: f64 = -9.81;
const SOLVER_ITERS: usize = 6;
/// Slower impacts than this do not bounce.
const RESTITUTION_SLOP: f64 = 0.25;
/// Slower impacts than this are not reported.
const COLLISION_SPEED_MIN: f64 = 0.5;
const SLEEP_LINEAR_EPS: f64 = 0.04;
const SLEEP_ANGULAR_EPS: f64 = 0.08;
const SLEEP_TICKS: u32 = 30;

#[derive(Debug, Clone, Copy)]
struct Contact {
    a: usize,
    /// `None` is the ground.
    b: Option<usize>,
    normal: Vec3,
    restitution: f64,
    friction: f64,
    inv_a: f64,
    inv_b: f64,
}

/// A body that can touch others, with its options resolved for this step.
#[derive(Debug, Clone, Copy)]
struct Collider {
    body: usize,
    opts: RigidBody,
    inv_mass: f64,
    sphere: bool,
    half: Vec3,
}

/// Lists reused between steps so that stepping does not allocate.
#[derive(Debug, Clone, Default)]
pub(super) struct Scratch {
    contacts: Vec<Contact>,
    colliders: Vec<Collider>,
}

fn is_sphere(b: &Body, opts: &RigidBody) -> bool {
    match opts.shape {
        Shape::Sphere => true,
        Shape::Box | Shape::Cylinder => false,
        Shape::Auto => {
            let [x, y, z] = b.half;
            let hi = x.max(y).max(z);
            let lo = x.min(y).min(z);
            hi > 1e-4 && hi - lo <= hi * 0.05
        }
    }
}

fn collider_half(b: &Body, sphere: bool) -> Vec3 {
    if sphere {
        [b.half[0].max(b.half[1]).max(b.half[2]).max(0.01); 3]
    } else {
        b.half.map(|h| h.max(0.01))
    }
}

fn inv_mass(opts: &RigidBody) -> f64 {
    if opts.body == BodyMode::Dynamic && opts.mass > 0.0 {
        1.0 / opts.mass
    } else {
        0.0
    }
}

/// Starts a body's physics state on first use, applying its authored velocity.
fn ensure_state<'a>(b: &'a mut Body, opts: &RigidBody) -> &'a mut BodyState {
    if b.state.is_none() {
        b.vel = opts.velocity;
    }
    b.state.get_or_insert(BodyState { ang_vel: opts.angular_velocity, ..Default::default() })
}

fn wake(b: &mut Body) {
    if let Some(st) = &mut b.state {
        st.sleeping = false;
        st.sleep_ticks = 0;
    }
}

fn is_sleeping(b: &Body) -> bool {
    b.state.is_some_and(|s| s.sleeping)
}

/// Contact normal (from `a` to `b`) and overlap depth.
fn collide(a: &Collider, ba: &Body, b: &Collider, bb: &Body) -> Option<(Vec3, f64)> {
    let d = sub(bb.world_center(), ba.world_center());
    if a.sphere && b.sphere {
        let reach = a.half[0] + b.half[0];
        let dist = len(d);
        if dist >= reach {
            return None;
        }
        let normal = if dist > 1e-9 { d.map(|x| x / dist) } else { [0.0, 1.0, 0.0] };
        return Some((normal, reach - dist));
    }
    let ox = a.half[0] + b.half[0] - d[0].abs();
    let oy = a.half[1] + b.half[1] - d[1].abs();
    let oz = a.half[2] + b.half[2] - d[2].abs();
    if ox <= 0.0 || oy <= 0.0 || oz <= 0.0 {
        return None;
    }
    let sign = |v: f64| if v >= 0.0 { 1.0 } else { -1.0 };
    Some(if oy <= ox && oy <= oz {
        ([0.0, sign(d[1]), 0.0], oy)
    } else if ox <= oz {
        ([sign(d[0]), 0.0, 0.0], ox)
    } else {
        ([0.0, 0.0, sign(d[2])], oz)
    })
}

impl World {
    /// Pushes a body with an impulse in newton-seconds. Returns whether the body can be pushed.
    pub fn apply_impulse(&mut self, body: usize, impulse: Vec3) -> bool {
        let Some(b) = self.bodies.get_mut(body) else { return false };
        if b.hidden || impulse.iter().any(|v| !v.is_finite()) {
            return false;
        }
        let inv = match b.traits.rigid_body {
            Some(opts) if opts.body == BodyMode::Dynamic => {
                ensure_state(b, &opts);
                wake(b);
                inv_mass(&opts)
            }
            None if b.traits.joint.is_some() => 1.0,
            _ => return false,
        };
        b.vel = clamp_speed(mul_add(b.vel, impulse, inv));
        true
    }

    pub(super) fn step_rigid_bodies(&mut self, dt: f64) {
        let active = self.bodies.iter().any(|b| {
            !b.hidden
                && (b.traits.joint.is_some()
                    || b.traits.rigid_body.is_some_and(|r| r.body != BodyMode::Static))
        });
        if !active {
            return;
        }
        let ground = self.floor_y.min(0.0);
        self.integrate(dt);
        self.push_with_character();

        let mut scratch = std::mem::take(&mut self.scratch);
        self.find_colliders(&mut scratch.colliders);
        self.find_contacts(&scratch.colliders, &mut scratch.contacts, ground);
        self.report_impacts(&scratch.contacts);
        self.solve_velocities(&scratch.contacts);
        self.separate(&scratch.colliders, ground);
        self.note_support(&scratch.contacts);
        self.scratch = scratch;

        self.step_joints(dt);
        self.update_sleep();
    }

    fn integrate(&mut self, dt: f64) {
        for b in self.bodies.iter_mut().filter(|b| !b.hidden) {
            let Some(opts) = b.traits.rigid_body else { continue };
            let mut st = *ensure_state(b, &opts);
            match opts.body {
                BodyMode::Kinematic => {}
                BodyMode::Dynamic if !st.sleeping => {
                    let linear = (1.0 - opts.linear_damping * dt).max(0.0);
                    let angular = (1.0 - opts.angular_damping * dt).max(0.0);
                    b.vel = clamp_speed([
                        b.vel[0] * linear,
                        (b.vel[1] + GRAVITY * opts.gravity_scale * dt) * linear,
                        b.vel[2] * linear,
                    ]);
                    st.ang_vel = scale(st.ang_vel, angular);
                    b.state = Some(st);
                }
                _ => continue,
            }
            b.pos = mul_add(b.pos, b.vel, dt);
            if !opts.lock_rotation && st.ang_vel[1] != 0.0 {
                b.yaw = wrap_angle(b.yaw + st.ang_vel[1] * dt);
            }
        }
    }

    fn push_with_character(&mut self) {
        let Some(ci) = self.character else { return };
        let ch = &self.bodies[ci];
        let Some(c) = &ch.traits.character else { return };
        if ch.hidden {
            return;
        }
        let (radius, pos) = (c.radius, ch.pos);
        let foot = pos[1] + ch.feet_offset();
        let top = foot + c.height;
        let speed = ch.vel[0].hypot(ch.vel[2]);
        for (i, b) in self.bodies.iter_mut().enumerate() {
            let Some(opts) = b.traits.rigid_body else { continue };
            if opts.body != BodyMode::Dynamic || b.hidden || i == ci {
                continue;
            }
            let (min, max) = b.aabb();
            if max[1] <= foot + 0.05 || min[1] >= top {
                continue;
            }
            let Some((x, z)) = push_circle_out(pos, radius, min, max) else { continue };
            let (dx, dz) = (pos[0] - x, pos[2] - z);
            let d = dx.hypot(dz);
            if d <= 1e-6 {
                continue;
            }
            ensure_state(b, &opts);
            wake(b);
            b.pos[0] += dx;
            b.pos[2] += dz;
            let (nx, nz) = (dx / d, dz / d);
            let push = speed.max(1.5) / (opts.mass * 0.5).max(0.5);
            let vn = b.vel[0] * nx + b.vel[2] * nz;
            if vn < push {
                b.vel[0] += (push - vn) * nx;
                b.vel[2] += (push - vn) * nz;
            }
        }
    }

    fn find_colliders(&mut self, out: &mut Vec<Collider>) {
        out.clear();
        for (i, b) in self.bodies.iter_mut().enumerate() {
            if b.hidden || self.character == Some(i) {
                continue;
            }
            let Some(opts) = b.physics() else { continue };
            ensure_state(b, &opts);
            let sphere = is_sphere(b, &opts);
            out.push(Collider {
                body: i,
                opts,
                inv_mass: inv_mass(&opts),
                sphere,
                half: collider_half(b, sphere),
            });
        }
    }

    /// How far a falling body has sunk below the ground.
    fn ground_depth(&self, i: usize, ground: f64) -> Option<(RigidBody, f64)> {
        let b = &self.bodies[i];
        let opts = b.traits.rigid_body.filter(|r| r.body == BodyMode::Dynamic && !b.hidden)?;
        let hy = collider_half(b, is_sphere(b, &opts))[1];
        let bottom = b.pos[1] + b.center[1] - hy;
        (bottom < ground).then_some((opts, ground - bottom))
    }

    fn find_contacts(&mut self, colliders: &[Collider], out: &mut Vec<Contact>, ground: f64) {
        out.clear();
        for i in 0..self.bodies.len() {
            if let Some((opts, _)) = self.ground_depth(i, ground) {
                out.push(Contact {
                    a: i,
                    b: None,
                    normal: [0.0, -1.0, 0.0],
                    restitution: opts.restitution,
                    friction: opts.friction,
                    inv_a: inv_mass(&opts),
                    inv_b: 0.0,
                });
            }
        }
        for (k, a) in colliders.iter().enumerate() {
            for b in &colliders[k + 1..] {
                if a.inv_mass == 0.0 && b.inv_mass == 0.0 {
                    continue;
                }
                let (ba, bb) = (&self.bodies[a.body], &self.bodies[b.body]);
                if is_sleeping(ba) && is_sleeping(bb) {
                    continue;
                }
                let Some((normal, _)) = collide(a, ba, b, bb) else { continue };
                if len(sub(bb.vel, ba.vel)) > SLEEP_LINEAR_EPS {
                    for c in [a, b] {
                        if c.inv_mass > 0.0 {
                            wake(&mut self.bodies[c.body]);
                        }
                    }
                }
                out.push(Contact {
                    a: a.body,
                    b: Some(b.body),
                    normal,
                    restitution: a.opts.restitution.max(b.opts.restitution),
                    friction: (a.opts.friction * b.opts.friction).sqrt(),
                    inv_a: a.inv_mass,
                    inv_b: b.inv_mass,
                });
            }
        }
    }

    /// Velocity of `b` relative to `a`.
    fn relative_velocity(&self, c: &Contact) -> Vec3 {
        sub(c.b.map_or([0.0; 3], |b| self.bodies[b].vel), self.bodies[c.a].vel)
    }

    fn report_impacts(&mut self, contacts: &[Contact]) {
        for c in contacts {
            let speed = -dot(self.relative_velocity(c), c.normal);
            if speed >= COLLISION_SPEED_MIN {
                let other = c.b.map_or(NO_BODY, |b| b as i32);
                let rounded = (speed * 1000.0).round() / 1000.0;
                self.emit(EventKind::Collision, c.a, other, neg(c.normal), rounded);
            }
        }
    }

    fn apply_contact_impulse(&mut self, c: &Contact, impulse: Vec3) {
        if c.inv_a > 0.0 {
            let b = &mut self.bodies[c.a];
            b.vel = sub(b.vel, scale(impulse, c.inv_a));
        }
        if let Some(b) = c.b.filter(|_| c.inv_b > 0.0) {
            let b = &mut self.bodies[b];
            b.vel = mul_add(b.vel, impulse, c.inv_b);
        }
    }

    fn solve_velocities(&mut self, contacts: &[Contact]) {
        for iter in 0..SOLVER_ITERS {
            for c in contacts {
                let inv_sum = c.inv_a + c.inv_b;
                if inv_sum <= 0.0 {
                    continue;
                }
                let rv = self.relative_velocity(c);
                let vn = dot(rv, c.normal);
                if vn >= 0.0 {
                    continue;
                }
                let e = if iter == 0 && -vn > RESTITUTION_SLOP { c.restitution } else { 0.0 };
                let j = -(1.0 + e) * vn / inv_sum;
                self.apply_contact_impulse(c, scale(c.normal, j));
                // Friction along the surface, up to a share of the normal impulse.
                let tangent = mul_add(rv, c.normal, -vn);
                let slip = len(tangent);
                if slip > 1e-7 {
                    let max = j * c.friction;
                    let jt = clamp(-slip / inv_sum, -max, max);
                    self.apply_contact_impulse(c, scale(tangent.map(|x| x / slip), jt));
                }
            }
        }
    }

    /// Moves overlapping bodies apart without changing their speed.
    fn separate(&mut self, colliders: &[Collider], ground: f64) {
        for _ in 0..SOLVER_ITERS {
            for i in 0..self.bodies.len() {
                if let Some((_, depth)) = self.ground_depth(i, ground) {
                    let b = &mut self.bodies[i];
                    b.pos[1] += depth;
                    if b.vel[1].abs() < 1e-4 {
                        b.vel[1] = 0.0;
                    }
                }
            }
            for (k, a) in colliders.iter().enumerate() {
                for b in &colliders[k + 1..] {
                    let inv_sum = a.inv_mass + b.inv_mass;
                    if inv_sum <= 0.0 {
                        continue;
                    }
                    let (ba, bb) = (&self.bodies[a.body], &self.bodies[b.body]);
                    if is_sleeping(ba) && is_sleeping(bb) {
                        continue;
                    }
                    let Some((normal, depth)) = collide(a, ba, b, bb) else { continue };
                    if depth <= 1e-5 {
                        continue;
                    }
                    let corr = depth / inv_sum;
                    for (c, way) in [(a, -1.0), (b, 1.0)] {
                        if c.inv_mass > 0.0 {
                            let p = &mut self.bodies[c.body].pos;
                            for x in 0..3 {
                                p[x] += way * (normal[x] * corr * c.inv_mass);
                            }
                        }
                    }
                }
            }
        }
        for i in 0..self.bodies.len() {
            if let Some((_, depth)) = self.ground_depth(i, ground) {
                let b = &mut self.bodies[i];
                b.pos[1] += depth;
                b.vel[1] = b.vel[1].max(0.0);
            }
        }
    }

    fn note_support(&mut self, contacts: &[Contact]) {
        // Resting bodies that have gone to sleep make no new contacts, so they keep what they had.
        for b in self.bodies.iter_mut().filter(|b| !is_sleeping(b)) {
            b.supported = false;
        }
        for c in contacts {
            if c.normal[1] < -0.5 {
                self.bodies[c.a].supported = true;
            } else if let Some(b) = c.b.filter(|_| c.normal[1] > 0.5) {
                self.bodies[b].supported = true;
            }
        }
    }

    fn update_sleep(&mut self) {
        for i in 0..self.bodies.len() {
            let b = &mut self.bodies[i];
            let Some(opts) = b.traits.rigid_body else { continue };
            if b.hidden || opts.body != BodyMode::Dynamic {
                continue;
            }
            let linear = len(b.vel);
            let st = ensure_state(b, &opts);
            if st.sleeping {
                continue;
            }
            if linear >= SLEEP_LINEAR_EPS || len(st.ang_vel) >= SLEEP_ANGULAR_EPS {
                st.sleep_ticks = 0;
                continue;
            }
            st.sleep_ticks += 1;
            if st.sleep_ticks >= SLEEP_TICKS {
                st.sleeping = true;
                st.ang_vel = [0.0; 3];
                b.vel = [0.0; 3];
                let pos = b.pos;
                self.emit(EventKind::Sleep, i, NO_BODY, pos, 0.0);
            }
        }
    }

    fn step_joints(&mut self, dt: f64) {
        for i in 0..self.bodies.len() {
            if self.bodies[i].hidden || self.bodies[i].traits.joint.is_none() {
                continue;
            }
            // Taken out for the duration of the step so that the body can be changed.
            let Some(joint) = self.bodies[i].traits.joint.take() else { continue };
            self.step_joint(i, &joint, dt);
            self.bodies[i].traits.joint = Some(joint);
        }
    }

    fn joint_start(&self, i: usize, jt: &Joint, target: Option<usize>) -> JointState {
        let world_anchor = add(self.bodies[i].init_pos, jt.anchor);
        let offset = match target {
            Some(t) => sub(world_anchor, self.bodies[t].init_pos),
            None => jt.anchor,
        };
        let spring = jt.kind == JointType::Spring;
        JointState {
            target_local_anchor: if spring || target.is_none() { [0.0; 3] } else { offset },
            world_anchor,
            rest_len: if jt.rest_length > 0.0 {
                jt.rest_length
            } else if spring {
                len(offset)
            } else {
                0.0
            },
            ..Default::default()
        }
    }

    fn step_joint(&mut self, i: usize, jt: &Joint, dt: f64) {
        let target = self.bodies[i].joint_targets.iter().copied().find(|&t| !self.bodies[t].hidden);
        let mut js = match self.bodies[i].joint_state {
            Some(js) => js,
            None => self.joint_start(i, jt, target),
        };
        let rb = self.bodies[i].traits.rigid_body;
        let dynamic = rb.filter(|r| r.body == BodyMode::Dynamic);
        let mass = dynamic.map_or(1.0, |r| r.mass);
        // Dynamic bodies already fell in `integrate`; fixed ones do not fall at all.
        let gravity = if rb.is_none() { mass * GRAVITY } else { 0.0 };
        let (pivot, pivot_vel) = match target {
            Some(t) => {
                let t = &self.bodies[t];
                (add(t.pos, quat_rotate(t.delta_quat(), js.target_local_anchor)), t.vel)
            }
            None => (js.world_anchor, [0.0; 3]),
        };
        let moving = match jt.kind {
            JointType::Hinge => {
                self.step_hinge(i, jt, &mut js, mass, gravity, pivot, pivot_vel, dt)
            }
            JointType::Slider => {
                self.step_slider(i, jt, &mut js, mass, gravity, pivot, pivot_vel, dt)
            }
            JointType::Spring => self.step_spring(i, jt, &js, target, mass, pivot_vel, dt),
            JointType::Ball => self.step_ball(i, jt, &mut js, mass, gravity, pivot, pivot_vel, dt),
        };
        self.bodies[i].joint_state = Some(js);
        if moving {
            wake(&mut self.bodies[i]);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn step_hinge(
        &mut self,
        i: usize,
        jt: &Joint,
        js: &mut JointState,
        mass: f64,
        gravity: f64,
        pivot: Vec3,
        pivot_vel: Vec3,
        dt: f64,
    ) -> bool {
        let b = &mut self.bodies[i];
        let u = jt.axis;
        let r0 = neg(jt.anchor);
        let r = quat_rotate(quat_from_axis_angle(u, js.angle), r0);
        let perp = mul_add(r, u, -dot(u, r));
        let perp2 = dot(perp, perp);
        let inertia = (mass * perp2.max(0.25)).max(0.05);
        let spin = cross(u, r);
        let dv = sub(b.vel, mul_add(pivot_vel, spin, js.omega));
        let mut omega = js.omega;
        if perp2 > 1e-6 {
            omega += dot(cross(r, dv), u) / perp2;
        }
        let torque = dot(cross(r, [0.0, gravity, 0.0]), u);
        let denom = inertia + jt.damping * dt + jt.stiffness * dt * dt;
        omega = (inertia * omega + (torque - jt.stiffness * js.angle) * dt) / denom;
        if jt.motor_max_force > 0.0 {
            let max = jt.motor_max_force / inertia * dt;
            omega += clamp(jt.motor_speed - omega, -max, max);
        }
        omega = clamp(omega, -50.0, 50.0);
        let mut angle = js.angle + omega * dt;
        if let Some([lo, hi]) = jt.limits {
            let pi = std::f64::consts::PI;
            (angle, omega) = limit(angle, omega, lo * pi / 180.0, hi * pi / 180.0);
        }
        js.angle = angle;
        js.omega = omega;
        let q = quat_from_axis_angle(u, angle);
        if u[1].abs() > 0.9999 {
            b.yaw = wrap_angle(if u[1] >= 0.0 { angle } else { -angle });
            b.rot = IDENTITY;
        } else {
            b.yaw = 0.0;
            b.rot = q;
        }
        let r = quat_rotate(q, r0);
        b.pos = add(pivot, r);
        b.vel = mul_add(pivot_vel, cross(u, r), omega);
        omega.abs() > SLEEP_ANGULAR_EPS
    }

    #[allow(clippy::too_many_arguments)]
    fn step_slider(
        &mut self,
        i: usize,
        jt: &Joint,
        js: &mut JointState,
        mass: f64,
        gravity: f64,
        pivot: Vec3,
        pivot_vel: Vec3,
        dt: f64,
    ) -> bool {
        let b = &mut self.bodies[i];
        let u = jt.axis;
        let origin = sub(pivot, jt.anchor);
        let dv = sub(b.vel, mul_add(pivot_vel, u, js.slide_vel));
        let mut v = js.slide_vel + dot(dv, u);
        let denom = mass + jt.damping * dt + jt.stiffness * dt * dt;
        v = (mass * v + (gravity * u[1] - jt.stiffness * js.slide_pos) * dt) / denom;
        if jt.motor_max_force > 0.0 {
            let max = jt.motor_max_force / mass * dt;
            v += clamp(jt.motor_speed - v, -max, max);
        }
        v = clamp(v, -200.0, 200.0);
        let mut s = js.slide_pos + v * dt;
        if let Some([lo, hi]) = jt.limits {
            (s, v) = limit(s, v, lo, hi);
        }
        js.slide_pos = s;
        js.slide_vel = v;
        b.pos = mul_add(origin, u, s);
        b.vel = mul_add(pivot_vel, u, v);
        v.abs() > SLEEP_LINEAR_EPS
    }

    #[allow(clippy::too_many_arguments)]
    fn step_spring(
        &mut self,
        i: usize,
        jt: &Joint,
        js: &JointState,
        target: Option<usize>,
        mass: f64,
        target_vel: Vec3,
        dt: f64,
    ) -> bool {
        let rb = self.bodies[i].traits.rigid_body;
        if rb.is_none() {
            self.bodies[i].vel[1] += GRAVITY * dt;
        }
        // Springs attach at the anchor when joined to another body, and at the origin otherwise.
        let arm = |w: &World| match target {
            Some(_) => quat_rotate(w.bodies[i].delta_quat(), jt.anchor),
            None => [0.0; 3],
        };
        let far = |w: &World| target.map_or(js.world_anchor, |t| w.bodies[t].pos);
        let d = sub(add(self.bodies[i].pos, arm(self)), far(self));
        let dist = len(d);
        let dir = if dist > 1e-6 { d.map(|x| x / dist) } else { jt.axis };
        let inv1 = 1.0 / mass;
        let heavy = target.filter(|&t| {
            self.bodies[t]
                .traits
                .rigid_body
                .is_some_and(|r| r.body == BodyMode::Dynamic && r.mass > 0.0)
        });
        let inv2 =
            heavy.and_then(|t| self.bodies[t].traits.rigid_body).map_or(0.0, |r| 1.0 / r.mass);
        let eff = 1.0 / (inv1 + inv2);
        let v_rel = dot(sub(self.bodies[i].vel, target_vel), dir);
        let denom = eff + jt.damping * dt + jt.stiffness * dt * dt;
        let v_new = (eff * v_rel - jt.stiffness * (dist - js.rest_len) * dt) / denom;
        let impulse = (v_new - v_rel) * eff;
        let dv1 = impulse * inv1;

        let b = &mut self.bodies[i];
        b.vel = clamp_speed(mul_add(b.vel, dir, dv1));
        match rb {
            None => {
                let sway = (1.0 - (jt.damping * 0.05).min(5.0) * dt).max(0.0);
                let along = scale(dir, dot(b.vel, dir));
                b.vel = mul_add(along, sub(b.vel, along), sway);
                b.pos = mul_add(b.pos, b.vel, dt);
            }
            Some(r) if r.body == BodyMode::Dynamic => b.pos = mul_add(b.pos, dir, dv1 * dt),
            _ => {}
        }
        if let Some(t) = heavy {
            let dv2 = -impulse * inv2;
            let t = &mut self.bodies[t];
            t.vel = clamp_speed(mul_add(t.vel, dir, dv2));
            t.pos = mul_add(t.pos, dir, dv2 * dt);
            if dv2.abs() > 1e-4 {
                wake(t);
            }
        }
        if let Some([lo, hi]) = jt.limits {
            let d = sub(add(self.bodies[i].pos, arm(self)), far(self));
            let dist = len(d);
            let clamped = clamp(dist, lo, hi);
            if (clamped - dist).abs() > 1e-6 {
                let n = if dist > 1e-6 { d.map(|x| x / dist) } else { jt.axis };
                let corr = (clamped - dist) / (inv1 + inv2);
                let b = &mut self.bodies[i];
                b.pos = mul_add(b.pos, n, corr * inv1);
                if let Some(t) = heavy {
                    let t = &mut self.bodies[t];
                    t.pos = mul_add(t.pos, n, -corr * inv2);
                }
                let other = target.map_or([0.0; 3], |t| self.bodies[t].vel);
                let rv = dot(sub(self.bodies[i].vel, other), n);
                if (dist > hi && rv > 0.0) || (dist < lo && rv < 0.0) {
                    let j = -rv / (inv1 + inv2);
                    let b = &mut self.bodies[i];
                    b.vel = mul_add(b.vel, n, j * inv1);
                    if let Some(t) = heavy {
                        let t = &mut self.bodies[t];
                        t.vel = mul_add(t.vel, n, -j * inv2);
                    }
                }
            }
        }
        len(self.bodies[i].vel) > SLEEP_LINEAR_EPS
    }

    #[allow(clippy::too_many_arguments)]
    fn step_ball(
        &mut self,
        i: usize,
        jt: &Joint,
        js: &mut JointState,
        mass: f64,
        gravity: f64,
        pivot: Vec3,
        pivot_vel: Vec3,
        dt: f64,
    ) -> bool {
        let b = &mut self.bodies[i];
        let r0 = neg(jt.anchor);
        let arm2 = dot(r0, r0);
        let r = quat_rotate(b.rot, r0);
        let inertia = (mass * arm2.max(0.25)).max(0.05);
        let mut w = js.omega_vec;
        if arm2 > 1e-8 {
            let dv = sub(b.vel, add(pivot_vel, cross(w, r)));
            w = add(w, cross(r, dv).map(|x| x / arm2));
        }
        let torque = [-r[2] * gravity, 0.0, r[0] * gravity];
        let (swing, axis) = swing_of(b.rot);
        let axis = axis.unwrap_or([0.0, 1.0, 0.0]);
        let denom = inertia + jt.damping * dt + jt.stiffness * dt * dt;
        for k in 0..3 {
            w[k] = (inertia * w[k] + (torque[k] - jt.stiffness * swing * axis[k]) * dt) / denom;
        }
        let speed = len(w);
        if speed > 50.0 {
            w = scale(w, 50.0 / speed);
        }
        let speed = len(w);
        if speed > 1e-8 {
            let turn = quat_from_axis_angle(w.map(|x| x / speed), speed * dt);
            b.rot = quat_normalize(quat_mul(turn, b.rot));
        }
        if let Some([lo, hi]) = jt.limits {
            let max = lo.abs().max(hi.abs()) * std::f64::consts::PI / 180.0;
            if let (swing, Some(axis)) = swing_of(b.rot) {
                if swing > max {
                    b.rot = quat_from_axis_angle(axis, max);
                    let outward = dot(w, axis);
                    if outward > 0.0 {
                        w = mul_add(w, axis, -outward);
                    }
                }
            }
        }
        js.omega_vec = w;
        let r = quat_rotate(b.rot, r0);
        b.pos = add(pivot, r);
        b.vel = add(pivot_vel, cross(w, r));
        len(w) > SLEEP_ANGULAR_EPS
    }
}

/// Stops `x` at `lo` or `hi`, along with any speed that points further out.
fn limit(x: f64, v: f64, lo: f64, hi: f64) -> (f64, f64) {
    if x < lo {
        (lo, v.max(0.0))
    } else if x > hi {
        (hi, v.min(0.0))
    } else {
        (x, v)
    }
}

/// Rotation angle and axis, or no axis when there is almost no rotation.
fn swing_of(q: Quat) -> (f64, Option<Vec3>) {
    let q = if q[3] < 0.0 { q.map(|x| -x) } else { q };
    let v = [q[0], q[1], q[2]];
    let s = len(v);
    let angle = 2.0 * s.atan2(clamp(q[3], 0.0, 1.0));
    (angle, (s > 1e-7).then(|| v.map(|x| x / s)))
}
