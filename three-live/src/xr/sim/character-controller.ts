/**
 * @license
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * @fileoverview `character-controller` plugin for `xr-live-sim`.
 *
 * Moves the first node with a `character` trait from keyboard (WASD / arrows,
 * Space to jump, Shift to sprint), gamepad, or the touch joystick. Movement is
 * relative to the camera heading; the capsule slides along `collidable` nodes,
 * stands on their tops, and falls back to its spawn height as the floor. The
 * orbit camera follows the character unless `cameraMode` is `'fixed'` or an
 * immersive session is presenting; with `cameraEngage: 'on-input'` (or
 * `character-camera="on-input"`) it only starts following after the first
 * movement or jump input. Animation clips switch between `idle`,
 * `walk`, `run`, and `jump` through the viewer's clip player.
 *
 * Host attributes: `character-controller` (`third-person` | `first-person` |
 * `top-down` | `fixed-camera` | `none`), `character-camera` (`immediate` |
 * `on-input`), `character-speed`, `character-jump`, `touch-joystick` (`auto` |
 * `always` | `none`).
 */

import type {
  CharacterCameraMode,
  CharacterClipState,
  CharacterOptions,
} from '../../xr-sim-schema';
import {clampNum} from '../../xr-trait-schema';
import {installFollowHost} from '../../view-xr-hosts';
import type {Vec3} from '../plugins/common';

installFollowHost();
import {
  bodyAABB,
  pushCircleOutOfAABB,
  registerSimSystem,
  turnToward,
  wrapAngle,
  yawFromDir,
  type SimBody,
  type SimSystem,
  type SimWorld,
} from './core';
import {
  disposeSimInput,
  ensureSimInput,
  isTouchDevice,
  updateSimInput,
} from './input';

/** Horizontal velocity smoothing rate (1/s). */
export const CHARACTER_ACCEL = 12;
/** Maximum character turn rate (rad/s). */
export const CHARACTER_TURN_SPEED = 12;
/** Ledge height the character steps onto without jumping (m). */
export const CHARACTER_STEP_HEIGHT = 0.05;

/** Effective controller options after host attribute overrides. */
export interface ResolvedCharacterOptions extends CharacterOptions {
  readonly touchJoystick: boolean;
}

interface CharacterState {
  body: SimBody;
  grounded: boolean;
  vy: number;
  clip: CharacterClipState | null;
  cameraMode: CharacterCameraMode | null;
  /** False until the first movement / jump input when `cameraEngage` is `on-input`. */
  cameraEngaged: boolean;
}

const STATE_KEY = 'character-controller';

/** Returns null when the host disables the controller. */
export function resolveCharacterOptions(
  world: SimWorld,
  base: CharacterOptions,
): ResolvedCharacterOptions | null {
  const mode = world.attr('character-controller')?.trim().toLowerCase();
  if (mode === 'none' || mode === 'false') return null;
  const cameraMode: CharacterCameraMode =
    mode === 'fixed-camera' || mode === 'fixed'
      ? 'fixed'
      : mode === 'first-person' ||
          mode === 'top-down' ||
          mode === 'third-person'
        ? mode
        : base.cameraMode;
  const joy = world.attr('touch-joystick')?.trim().toLowerCase() ?? 'auto';
  // `character-camera="on-input" | "immediate"` overrides the trait.
  const engageAttr = world.attr('character-camera')?.trim().toLowerCase();
  const onInput =
    engageAttr === 'on-input' ||
    (engageAttr !== 'immediate' && base.cameraEngage === 'on-input');
  return {
    ...base,
    cameraEngage: onInput ? 'on-input' : undefined,
    cameraMode,
    speed: clampNum(world.numAttr('character-speed'), 0.1, 20, base.speed),
    jumpVelocity: clampNum(
      world.numAttr('character-jump'),
      0,
      30,
      base.jumpVelocity,
    ),
    touchJoystick: joy === 'always' || (joy !== 'none' && isTouchDevice()),
  };
}

/** Picks the animation state for a horizontal speed and grounded flag. */
export function characterClipState(
  speed: number,
  maxSpeed: number,
  grounded: boolean,
): CharacterClipState {
  if (!grounded) return 'jump';
  if (speed < 0.05) return 'idle';
  return speed < 0.7 * maxSpeed ? 'walk' : 'run';
}

function feetOffset(b: SimBody): number {
  return b.half[1] > 0 ? b.center[1] - b.half[1] : 0;
}

function playClip(world: SimWorld, name: string | undefined): void {
  // tslint:disable-next-line:no-any ThreeView clip player.
  const v = world.viewer as any;
  if (!name) return;
  const available: string[] =
    typeof v.getAvailableAnimations === 'function'
      ? v.getAvailableAnimations()
      : [];
  if (!available.includes(name)) return;
  v.setAnimationName?.(name);
  v.playAnimation?.(name);
}

/**
 * Camera framing for the controlled character, shared with the Android and
 * iOS hosts: the orbit target to follow every frame, plus the polar angle
 * (`phiDeg`, 0 = straight down) and distance to apply when `mode` changes.
 */
export interface CharacterCameraRig {
  readonly mode: 'third-person' | 'first-person' | 'top-down';
  readonly target: Vec3;
  readonly phiDeg: number;
  readonly distance: number;
  /** Initial orbit azimuth (deg) when entering `first-person`, aligned to `body.yaw`. */
  readonly thetaDeg?: number;
}

function wrapDeg180(deg: number): number {
  const m = ((((deg + 180) % 360) + 360) % 360) - 180;
  return m === -180 ? 180 : m;
}

/**
 * Returns the camera rig for the controlled character, or null when there is
 * none, it is hidden, the camera is `fixed`, or an immersive session drives
 * the camera.
 */
export function characterCameraRig(world: SimWorld): CharacterCameraRig | null {
  const st = world.state.get(STATE_KEY) as CharacterState | undefined;
  if (!st || st.body.hidden || world.xrActive) return null;
  const opts = resolveCharacterOptions(world, st.body.traits.character!);
  if (!opts || opts.cameraMode === 'fixed') return null;
  if (opts.cameraEngage === 'on-input' && !st.cameraEngaged) return null;
  const b = st.body;
  const feet = b.pos[1] + feetOffset(b);
  const mode = opts.cameraMode;
  const fp = mode === 'first-person';
  const target: Vec3 = [
    b.pos[0],
    feet + opts.height * (fp ? 0.9 : 0.6),
    b.pos[2],
  ];
  if (fp) {
    // `initYaw + b.yaw` faces `[sin(yaw), 0, cos(yaw)]`; orbit `theta` looks along
    // `[-sin(theta), 0, -cos(theta)]`, so `theta = yaw + PI` looks straight ahead.
    const worldYaw = (b.initYaw ?? 0) + b.yaw;
    const thetaDeg = wrapDeg180(((worldYaw + Math.PI) * 180) / Math.PI);
    return {mode, target, phiDeg: 90, distance: 0.05, thetaDeg};
  }
  if (mode === 'top-down') {
    return {
      mode,
      target,
      phiDeg: 1,
      distance: Math.hypot(opts.cameraDistance, opts.cameraHeight),
    };
  }
  const h = Math.max(0.01, opts.cameraHeight);
  return {
    mode,
    target,
    phiDeg: (Math.atan2(opts.cameraDistance, h) * 180) / Math.PI,
    distance: Math.hypot(opts.cameraDistance, h),
  };
}

function clearFollowCamera(world: SimWorld, st: CharacterState): void {
  st.body.data['viewHidden'] = false;
  if (st.cameraMode !== null) {
    st.cameraMode = null;
    // tslint:disable-next-line:no-any ThreeView camera internals.
    (world.viewer as any)?.follow?.(null);
  }
}

function updateCamera(
  world: SimWorld,
  st: CharacterState,
  opts: ResolvedCharacterOptions,
): void {
  // The first-person camera sits inside the character; hide its meshes.
  st.body.data['viewHidden'] =
    opts.cameraMode === 'first-person' && !world.xrActive;
  const rig = characterCameraRig(world);
  if (!rig) {
    if (st.cameraMode !== null) {
      st.cameraMode = null;
      // tslint:disable-next-line:no-any ThreeView camera internals.
      (world.viewer as any)?.follow?.(null);
    }
    return;
  }
  // tslint:disable-next-line:no-any ThreeView camera internals.
  const v = world.viewer as any;
  if (typeof v.follow === 'function') {
    v.follow(rig.target);
  } else {
    v.customTarget = [...rig.target];
  }
  if (st.cameraMode === rig.mode) return;
  st.cameraMode = rig.mode;
  if (typeof v.frameFollow === 'function') {
    v.frameFollow(rig.phiDeg, rig.distance, rig.thetaDeg);
  } else {
    v.setAutoRotate?.(false);
    v.setCamera?.(rig.thetaDeg, 90 - rig.phiDeg, rig.distance);
  }
}

/**
 * Fallback floor height for a character: the scene's lowest point when the
 * scene has `collidable` platforms (so the character can fall off them), else
 * its spawn height.
 */
export function characterFloor(world: SimWorld, b: SimBody): number {
  const platforms = world.bodies.some(
    (o) =>
      o !== b &&
      (o.traits.collidable || o.traits.rigidBody?.body === 'static') &&
      !o.isTemplate,
  );
  const spawnFeet = b.initPos[1] + feetOffset(b);
  return platforms ? Math.min(world.floorY, spawnFeet) : spawnFeet;
}

/**
 * Advances one character by `dt`. Exposed for tests and native-parity
 * fixtures; `move` is the camera-relative input already rotated into the
 * scene's XZ plane (length at most 1).
 */
export function stepCharacter(
  world: SimWorld,
  st: CharacterState,
  opts: CharacterOptions,
  move: readonly [number, number],
  sprint: boolean,
  jump: boolean,
  dt: number,
): void {
  const b = st.body;
  const len = Math.min(1, Math.hypot(move[0], move[1]));
  const target = opts.speed * (sprint ? opts.runMultiplier : 1) * len;
  const dir = len > 1e-6 ? [move[0] / len, move[1] / len] : [0, 0];
  const k = Math.min(1, dt * CHARACTER_ACCEL);
  b.vel[0] += (dir[0] * target - b.vel[0]) * k;
  b.vel[2] += (dir[1] * target - b.vel[2]) * k;
  if (len > 0.05) {
    b.yaw = turnToward(
      b.yaw,
      wrapAngle(yawFromDir([dir[0], 0, dir[1]]) - (b.initYaw ?? 0)),
      CHARACTER_TURN_SPEED * dt,
    );
  }
  if (jump && st.grounded && opts.jumpVelocity > 0) {
    st.vy = opts.jumpVelocity;
    st.grounded = false;
    world.emit(
      'characterjump',
      {nodeId: b.name, position: [...b.pos]},
      {body: b},
    );
  }
  st.vy -= opts.gravity * dt;
  const next: Vec3 = [
    b.pos[0] + b.vel[0] * dt,
    b.pos[1] + st.vy * dt,
    b.pos[2] + b.vel[2] * dt,
  ];
  const foot = feetOffset(b);
  let feet = next[1] + foot;
  let ground = characterFloor(world, b);
  for (const o of world.bodies) {
    if (
      o === b ||
      o.hidden ||
      o.isTemplate ||
      (!o.traits.collidable && o.traits.rigidBody?.body !== 'static')
    ) {
      continue;
    }
    const [min, max] = bodyAABB(o);
    const top = max[1];
    // Tops at or below the feet (plus a small step) are floors, not walls.
    if (top <= feet + CHARACTER_STEP_HEIGHT + Math.max(0, -st.vy * dt)) {
      const cx = Math.max(min[0], Math.min(max[0], next[0]));
      const cz = Math.max(min[2], Math.min(max[2], next[2]));
      if (Math.hypot(next[0] - cx, next[2] - cz) < opts.radius * 0.7) {
        ground = Math.max(ground, top);
      }
      continue;
    }
    if (min[1] >= feet + opts.height) continue;
    const pushed = pushCircleOutOfAABB(next, opts.radius, min, max);
    if (pushed) {
      next[0] = pushed[0];
      next[2] = pushed[1];
    }
  }
  if (feet <= ground) {
    if (!st.grounded && st.vy < 0) {
      world.emit(
        'characterland',
        {
          nodeId: b.name,
          position: [next[0], ground - foot, next[2]],
          fallSpeed: Math.round(-st.vy * 1000) / 1000,
        },
        {body: b},
      );
    }
    feet = ground;
    st.vy = 0;
    st.grounded = true;
  } else if (feet > ground + 0.01) {
    st.grounded = false;
  }
  b.pos = [next[0], feet - foot, next[2]];
}

/** `SimSystem` driving the controlled character. */
export const characterControllerSystem: SimSystem = {
  name: 'character-controller',
  priority: 10,
  step(world: SimWorld, dt: number): void {
    let st = world.state.get(STATE_KEY) as CharacterState | undefined;
    if (!st || !world.bodies.includes(st.body)) {
      const body = world
        .active()
        .find((b) => b.traits.character && b.spawnedFrom === undefined);
      world.character = null;
      if (!body) return;
      st = {
        body,
        grounded: true,
        vy: 0,
        clip: null,
        cameraMode: null,
        cameraEngaged: false,
      };
      world.state.set(STATE_KEY, st);
    }
    const opts = resolveCharacterOptions(world, st.body.traits.character!);
    if (!opts || st.body.hidden) {
      world.character = opts ? st.body : null;
      return;
    }
    world.character = st.body;
    const fireOn = /^(|projectile|hitscan)$/.test(
      world.attr('hit-zones') ?? 'off',
    );
    ensureSimInput(world, opts.touchJoystick, opts.touchJoystick && fireOn);
    updateSimInput(world);
    const fwd = world.cameraForwardXZ();
    const right = [-fwd[2], fwd[0]];
    const {x, z} = world.input;
    const move: [number, number] = [
      right[0] * x + fwd[0] * z,
      right[1] * x + fwd[2] * z,
    ];
    const jump = world.input.jumpQueued;
    world.input.jumpQueued = false;
    if (!st.cameraEngaged && (Math.hypot(x, z) > 0.05 || jump)) {
      st.cameraEngaged = true;
    }
    stepCharacter(world, st, opts, move, world.input.sprint, jump, dt);
    const speed = Math.hypot(st.body.vel[0], st.body.vel[2]);
    const clip = characterClipState(
      speed,
      opts.speed * opts.runMultiplier,
      st.grounded,
    );
    if (clip !== st.clip) {
      st.clip = clip;
      playClip(world, opts.clips[clip]);
    }
  },
  sync(world: SimWorld): void {
    const st = world.state.get(STATE_KEY) as CharacterState | undefined;
    if (!st) return;
    if (st.body.hidden) {
      clearFollowCamera(world, st);
      return;
    }
    const opts = resolveCharacterOptions(world, st.body.traits.character!);
    if (!opts) {
      clearFollowCamera(world, st);
      return;
    }
    updateCamera(world, st, opts);
  },
  reset(world: SimWorld): void {
    const st = world.state.get(STATE_KEY) as CharacterState | undefined;
    if (st) {
      st.grounded = true;
      st.vy = 0;
      st.clip = null;
      st.cameraEngaged = false;
      clearFollowCamera(world, st);
    }
  },
  dispose(world: SimWorld): void {
    const st = world.state.get(STATE_KEY) as CharacterState | undefined;
    if (st) clearFollowCamera(world, st);
    disposeSimInput(world);
    world.state.delete(STATE_KEY);
    world.character = null;
  },
};

registerSimSystem(characterControllerSystem);
