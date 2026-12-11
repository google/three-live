/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Author-time attachment frames & `THREE.Frames.attach()` helper
 * (Phase N3). Self-contained for `Function.prototype.toString()` worker & Boa
 * serialization; attaches `THREE.Frames = { attach, getFrames, materializeSnapSocket }`.
 */

import {
  getSharedRegistry,
  registerWorkerExtensionInstaller,
  type ThreeLivePlugin,
} from '../plugin';

/** Author-time local attachment frame (`geometry.userData.frames` or `group.userData.frames`). */
export interface AttachFrame {
  position: [number, number, number];
  normal: [number, number, number];
  up?: [number, number, number];
}

/** Options for `THREE.Frames.attach(child, childFrame, parent, parentFrame, opts)`. */
export interface AttachOptions {
  /**
   * When `true` (default), `childFrame.normal` opposes `parentFrame.normal`
   * (face-to-face mating). When `false`, both normals align in the same direction.
   */
  oppose?: boolean;
  /** Roll rotation in degrees around the mated normal axis (default `0`). */
  rollDeg?: number;
  /** Offset along `parentFrame.normal` (meters) or `[dx, dy, dz]` in parent local space. */
  offset?: number | [number, number, number];
  /**
   * Reparent `child` under `parent` so moving `parent` keeps `child` aligned
   * (default `true`). Pass `false` to position `child` as a sibling in world space.
   */
  reparent?: boolean;
}

/** Options for `THREE.Frames.materializeSnapSocket(obj, frameName, opts)`. */
export interface MaterializeSnapSocketOptions {
  name?: string;
  radius?: number;
  group?: string;
}

/**
 * Self-contained installer for `THREE.Frames` (zero module-scope closures so
 * `Function.prototype.toString()` works in Web Workers and `boa_engine`).
 */
// tslint:disable-next-line:no-any Dynamic THREE namespace & shared registry.
export function installFramesHelper(threeNs: any, reg?: any): Record<string, unknown> {
  if (reg?.authorNamespace?.Frames?.attach) {
    return {Frames: reg.authorNamespace.Frames};
  }

  const attachedTo = new WeakMap<object, object>();

  function isVec3(v: unknown): v is [number, number, number] {
    return (
      Array.isArray(v) &&
      v.length === 3 &&
      Number.isFinite(v[0]) &&
      Number.isFinite(v[1]) &&
      Number.isFinite(v[2])
    );
  }

  function norm3(v: [number, number, number]): [number, number, number] {
    const l = Math.hypot(v[0], v[1], v[2]);
    if (!Number.isFinite(l) || l < 1e-9) {
      throw new Error('THREE.Frames: frame normal/up vector has zero or non-finite length');
    }
    return [v[0] / l, v[1] / l, v[2] / l];
  }

  function cross3(
    a: [number, number, number],
    b: [number, number, number],
  ): [number, number, number] {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  }

  function buildBasis(
    normal: [number, number, number],
    upHint?: [number, number, number],
  ): [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ] {
    const z = norm3(normal);
    let up: [number, number, number] = isVec3(upHint)
      ? upHint
      : Math.abs(z[1]) < 0.99
        ? [0, 1, 0]
        : [0, 0, 1];
    let xRaw = cross3(up, z);
    if (Math.hypot(xRaw[0], xRaw[1], xRaw[2]) < 1e-6) {
      up = Math.abs(z[0]) < 0.99 ? [1, 0, 0] : [0, 0, 1];
      xRaw = cross3(up, z);
    }
    const x = norm3(xRaw);
    const y = cross3(z, x);
    return [x, y, z];
  }

  // Convert 3x3 column-major rotation matrix (cols c0, c1, c2) to unit quaternion [x, y, z, w].
  function mat3ToQuat(
    c0: [number, number, number],
    c1: [number, number, number],
    c2: [number, number, number],
  ): [number, number, number, number] {
    const m00 = c0[0], m10 = c0[1], m20 = c0[2];
    const m01 = c1[0], m11 = c1[1], m21 = c1[2];
    const m02 = c2[0], m12 = c2[1], m22 = c2[2];
    const tr = m00 + m11 + m22;
    let x: number, y: number, z: number, w: number;
    if (tr > 0) {
      const s = 0.5 / Math.sqrt(tr + 1.0);
      w = 0.25 / s;
      x = (m21 - m12) * s;
      y = (m02 - m20) * s;
      z = (m10 - m01) * s;
    } else if (m00 > m11 && m00 > m22) {
      const s = 2.0 * Math.sqrt(1.0 + m00 - m11 - m22);
      w = (m21 - m12) / s;
      x = 0.25 * s;
      y = (m01 + m10) / s;
      z = (m02 + m20) / s;
    } else if (m11 > m22) {
      const s = 2.0 * Math.sqrt(1.0 + m11 - m00 - m22);
      w = (m02 - m20) / s;
      x = (m01 + m10) / s;
      y = 0.25 * s;
      z = (m12 + m21) / s;
    } else {
      const s = 2.0 * Math.sqrt(1.0 + m22 - m00 - m11);
      w = (m10 - m01) / s;
      x = (m02 + m20) / s;
      y = (m12 + m21) / s;
      z = 0.25 * s;
    }
    const l = Math.hypot(x, y, z, w) || 1;
    return [x / l, y / l, z / l, w / l];
  }

  // tslint:disable-next-line:no-any
  function getFrames(target: any): Record<string, AttachFrame> {
    if (!target || typeof target !== 'object') return {};
    const direct = target.userData?.frames;
    if (direct && typeof direct === 'object') return direct;
    const geomFrames = target.geometry?.userData?.frames;
    if (geomFrames && typeof geomFrames === 'object') return geomFrames;
    // Derive door / window frames from existing userData.leaves or userData.window.sashes
    const leaves = target.userData?.leaves ?? target.geometry?.userData?.leaves;
    if (Array.isArray(leaves) && leaves.length > 0) {
      return {
        threshold: {position: [0, 0, 0], normal: [0, 0, 1], up: [0, 1, 0]},
        front: {position: [0, 0, 0], normal: [0, 0, 1], up: [0, 1, 0]},
        back: {position: [0, 0, 0], normal: [0, 0, -1], up: [0, 1, 0]},
      };
    }
    const sashes =
      target.userData?.window?.sashes ?? target.geometry?.userData?.window?.sashes;
    if (Array.isArray(sashes) && sashes.length > 0) {
      return {
        sill: {position: [0, 0, 0], normal: [0, 0, 1], up: [0, 1, 0]},
        front: {position: [0, 0, 0], normal: [0, 0, 1], up: [0, 1, 0]},
        back: {position: [0, 0, 0], normal: [0, 0, -1], up: [0, 1, 0]},
      };
    }
    return {};
  }

  function resolveFrame(
    // tslint:disable-next-line:no-any
    target: any,
    frameName: string,
    role: string,
  ): AttachFrame {
    const frames = getFrames(target);
    const f = frames[frameName];
    if (!f) {
      const valid = Object.keys(frames);
      throw new Error(
        `THREE.Frames: unknown ${role} frame "${frameName}". Valid frames: [${valid.join(', ')}]`,
      );
    }
    if (!isVec3(f.position) || !isVec3(f.normal)) {
      throw new Error(
        `THREE.Frames: non-finite position or normal on ${role} frame "${frameName}"`,
      );
    }
    if (f.up !== undefined && !isVec3(f.up)) {
      throw new Error(
        `THREE.Frames: non-finite up vector on ${role} frame "${frameName}"`,
      );
    }
    return f;
  }

  function checkCycle(child: object, parent: object): void {
    if (child === parent) {
      throw new Error('THREE.Frames.attach: cycle detected (cannot attach an object to itself)');
    }
    // Check scene-graph ancestry
    // tslint:disable-next-line:no-any
    let cur: any = parent;
    let guard = 0;
    while (cur && guard++ < 512) {
      if (cur === child) {
        throw new Error('THREE.Frames.attach: cycle detected in scene hierarchy');
      }
      cur = cur.parent;
    }
    // Check logical attachment graph (covers reparent: false)
    let aCur: object | undefined = parent;
    guard = 0;
    while (aCur && guard++ < 512) {
      if (aCur === child) {
        throw new Error('THREE.Frames.attach: cycle detected in attachment graph');
      }
      aCur = attachedTo.get(aCur);
    }
  }

  function attach(
    // tslint:disable-next-line:no-any
    child: any,
    childFrameName: string,
    // tslint:disable-next-line:no-any
    parent: any,
    parentFrameName: string,
    opts: AttachOptions = {},
  ): void {
    if (!child || typeof child !== 'object' || !parent || typeof parent !== 'object') {
      throw new Error('THREE.Frames.attach: child and parent must be Object3D instances');
    }
    checkCycle(child, parent);

    const cf = resolveFrame(child, childFrameName, 'child');
    const pf = resolveFrame(parent, parentFrameName, 'parent');

    const oppose = opts.oppose !== false;
    const rollDeg = opts.rollDeg ?? 0;
    if (typeof rollDeg !== 'number' || !Number.isFinite(rollDeg)) {
      throw new Error('THREE.Frames.attach: rollDeg must be finite');
    }

    let offVec: [number, number, number] = [0, 0, 0];
    if (typeof opts.offset === 'number') {
      if (!Number.isFinite(opts.offset)) {
        throw new Error('THREE.Frames.attach: offset must be finite');
      }
      const pn = norm3(pf.normal);
      offVec = [pn[0] * opts.offset, pn[1] * opts.offset, pn[2] * opts.offset];
    } else if (opts.offset !== undefined) {
      if (!isVec3(opts.offset)) {
        throw new Error('THREE.Frames.attach: offset vector must have 3 finite numbers');
      }
      offVec = opts.offset;
    }

    const [xc, yc, zc] = buildBasis(cf.normal, cf.up);
    const [xp0, yp0, zp] = buildBasis(pf.normal, pf.up);

    // Apply rollDeg around zp
    const rad = (rollDeg * Math.PI) / 180;
    const cr = Math.cos(rad);
    const sr = Math.sin(rad);
    const xp: [number, number, number] = [
      xp0[0] * cr + yp0[0] * sr,
      xp0[1] * cr + yp0[1] * sr,
      xp0[2] * cr + yp0[2] * sr,
    ];
    const yp: [number, number, number] = [
      -xp0[0] * sr + yp0[0] * cr,
      -xp0[1] * sr + yp0[1] * cr,
      -xp0[2] * sr + yp0[2] * cr,
    ];

    // Target basis Bt (right-handed, det = +1):
    // oppose=true maps child +Z -> -zp, +Y -> +yp, +X -> -xp
    // oppose=false maps child +Z -> +zp, +Y -> +yp, +X -> +xp
    const xt: [number, number, number] = oppose ? [-xp[0], -xp[1], -xp[2]] : xp;
    const yt: [number, number, number] = yp;
    const zt: [number, number, number] = oppose ? [-zp[0], -zp[1], -zp[2]] : zp;

    // R = Bt * Bc^T (column j of R is xt*xc[j] + yt*yc[j] + zt*zc[j])
    const col = (j: number): [number, number, number] => [
      xt[0] * xc[j] + yt[0] * yc[j] + zt[0] * zc[j],
      xt[1] * xc[j] + yt[1] * yc[j] + zt[1] * zc[j],
      xt[2] * xc[j] + yt[2] * yc[j] + zt[2] * zc[j],
    ];
    const r0 = col(0);
    const r1 = col(1);
    const r2 = col(2);
    const [qx, qy, qz, qw] = mat3ToQuat(r0, r1, r2);

    // Rotate child frame local position by R
    const cp = cf.position;
    const rcp: [number, number, number] = [
      r0[0] * cp[0] + r1[0] * cp[1] + r2[0] * cp[2],
      r0[1] * cp[0] + r1[1] * cp[1] + r2[1] * cp[2],
      r0[2] * cp[0] + r1[2] * cp[1] + r2[2] * cp[2],
    ];
    const lx = pf.position[0] + offVec[0] - rcp[0];
    const ly = pf.position[1] + offVec[1] - rcp[1];
    const lz = pf.position[2] + offVec[2] - rcp[2];

    const reparent = opts.reparent !== false;
    if (reparent && typeof parent.add === 'function') {
      parent.add(child);
      child.position.set(lx, ly, lz);
      child.quaternion.set(qx, qy, qz, qw);
    } else if (threeNs.Matrix4 && threeNs.Vector3 && threeNs.Quaternion) {
      if (typeof parent.updateMatrixWorld === 'function') {
        parent.updateMatrixWorld(true);
      }
      const rel = new threeNs.Matrix4().compose(
        new threeNs.Vector3(lx, ly, lz),
        new threeNs.Quaternion(qx, qy, qz, qw),
        new threeNs.Vector3(1, 1, 1),
      );
      const world = new threeNs.Matrix4().multiplyMatrices(parent.matrixWorld, rel);
      const wp = new threeNs.Vector3();
      const wq = new threeNs.Quaternion();
      const ws = new threeNs.Vector3();
      world.decompose(wp, wq, ws);
      child.position.copy(wp);
      child.quaternion.copy(wq);
    } else {
      child.position.set(lx, ly, lz);
      child.quaternion.set(qx, qy, qz, qw);
    }

    attachedTo.set(child, parent);
  }

  function materializeSnapSocket(
    // tslint:disable-next-line:no-any
    obj: any,
    frameName: string,
    opts: MaterializeSnapSocketOptions = {},
    // tslint:disable-next-line:no-any
  ): any {
    const f = resolveFrame(obj, frameName, 'socket');
    const socket = new threeNs.Object3D();
    socket.name = opts.name ?? `snap_${frameName}`;
    socket.position.set(f.position[0], f.position[1], f.position[2]);
    const radius =
      typeof opts.radius === 'number' && Number.isFinite(opts.radius) && opts.radius > 0
        ? opts.radius
        : 0.08;
    socket.userData = {
      xr: {
        snapSocket: {
          id: frameName,
          normal: norm3(f.normal),
          radius,
          ...(opts.group ? {group: opts.group} : {}),
        },
      },
    };
    if (typeof obj.add === 'function') obj.add(socket);
    return socket;
  }

  const Frames = Object.freeze({
    attach,
    getFrames,
    materializeSnapSocket,
  });

  if (reg && typeof reg === 'object') {
    if (!reg.authorNamespace) reg.authorNamespace = {};
    reg.authorNamespace.Frames = Frames;
  } else {
    try {
      threeNs.Frames = Frames;
    } catch {
      // Frozen THREE proxy resolves via reg.authorNamespace.
    }
  }
  return {Frames};
}

/** Plugin registering `THREE.Frames` (`attach`, `getFrames`, `materializeSnapSocket`). */
export const framesPlugin: ThreeLivePlugin = {
  name: 'kit-frames',
  onRegister(): void {
    registerWorkerExtensionInstaller(installFramesHelper);
    const reg = getSharedRegistry();
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    if (threeNs) {
      installFramesHelper(threeNs, reg);
    }
  },
};
