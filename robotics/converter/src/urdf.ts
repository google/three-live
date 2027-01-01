/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview URDF XML parser and kinematic tree validator.
 */

import {type Vec3, type Vec4} from './math.js';
import {childByTag, childrenByTag, parseXml, type XmlElement} from './xml.js';

export type UrdfJointKind = 'fixed' | 'revolute' | 'continuous' | 'prismatic';

export interface UrdfOrigin {
  xyz: Vec3;
  rpy: Vec3;
}

export interface UrdfMaterial {
  name?: string;
  /** sRGB RGBA in `[0, 1]`. */
  rgba?: Vec4;
  textureFilename?: string;
}

export type UrdfGeometry =
  | {kind: 'box'; size: Vec3}
  | {kind: 'cylinder'; radius: number; length: number}
  | {kind: 'sphere'; radius: number}
  | {kind: 'mesh'; filename: string; scale: Vec3};

export interface UrdfVisualOrCollision {
  name?: string;
  origin: UrdfOrigin;
  geometry: UrdfGeometry;
  material?: UrdfMaterial;
}

export interface UrdfLink {
  name: string;
  visuals: UrdfVisualOrCollision[];
  collisions: UrdfVisualOrCollision[];
}

export interface UrdfMimic {
  joint: string;
  multiplier: number;
  offset: number;
}

export interface UrdfJoint {
  name: string;
  kind: UrdfJointKind;
  parent: string;
  child: string;
  origin: UrdfOrigin;
  /** Unit axis in the joint's local frame (URDF default is `[1, 0, 0]`). */
  axis: Vec3;
  lower?: number;
  upper?: number;
  mimic?: UrdfMimic;
}

export interface ParsedUrdf {
  robotName: string;
  rootLink: string;
  links: Map<string, UrdfLink>;
  joints: UrdfJoint[];
  materials: Map<string, UrdfMaterial>;
  childrenByLink: Map<string, UrdfJoint[]>;
  warnings: string[];
}

function parseNums(raw: string | undefined, count: number, label: string, fallback?: number[]): number[] {
  if (raw === undefined || raw.trim() === '') {
    if (fallback) return [...fallback];
    throw new Error(`${label}: missing numeric attribute`);
  }
  const parts = raw.trim().split(/\s+/);
  if (parts.length !== count) {
    throw new Error(`${label}: expected ${count} numbers, got "${raw}"`);
  }
  const out = parts.map(Number);
  if (out.some((n) => !Number.isFinite(n))) {
    throw new Error(`${label}: non-finite number in "${raw}"`);
  }
  return out;
}

function parseOptNum(raw: string | undefined, label: string): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) {
    throw new Error(`${label}: non-finite number "${raw}"`);
  }
  return n;
}

function parseOrigin(el: XmlElement | undefined, label: string): UrdfOrigin {
  if (!el) return {xyz: [0, 0, 0], rpy: [0, 0, 0]};
  const xyz = parseNums(el.attrs['xyz'], 3, `${label} origin xyz`, [0, 0, 0]) as Vec3;
  const rpy = parseNums(el.attrs['rpy'], 3, `${label} origin rpy`, [0, 0, 0]) as Vec3;
  return {xyz, rpy};
}

function parseMaterial(el: XmlElement, label: string): UrdfMaterial {
  const name = el.attrs['name']?.trim() || undefined;
  const colorEl = childByTag(el, 'color');
  const texEl = childByTag(el, 'texture');
  const rgba = colorEl
    ? (parseNums(colorEl.attrs['rgba'], 4, `${label} material color rgba`) as Vec4)
    : undefined;
  const textureFilename = texEl?.attrs['filename']?.trim() || undefined;
  return {name, rgba, textureFilename};
}

function parseGeometry(el: XmlElement, label: string): UrdfGeometry {
  const box = childByTag(el, 'box');
  if (box) {
    const size = parseNums(box.attrs['size'], 3, `${label} box size`) as Vec3;
    if (size.some((s) => s <= 0)) {
      throw new Error(`${label}: box size must be positive`);
    }
    return {kind: 'box', size};
  }
  const cyl = childByTag(el, 'cylinder');
  if (cyl) {
    const radius = parseOptNum(cyl.attrs['radius'], `${label} cylinder radius`);
    const length = parseOptNum(cyl.attrs['length'], `${label} cylinder length`);
    if (radius === undefined || length === undefined || radius <= 0 || length <= 0) {
      throw new Error(`${label}: cylinder requires positive radius and length`);
    }
    return {kind: 'cylinder', radius, length};
  }
  const sph = childByTag(el, 'sphere');
  if (sph) {
    const radius = parseOptNum(sph.attrs['radius'], `${label} sphere radius`);
    if (radius === undefined || radius <= 0) {
      throw new Error(`${label}: sphere requires positive radius`);
    }
    return {kind: 'sphere', radius};
  }
  const mesh = childByTag(el, 'mesh');
  if (mesh) {
    const filename = mesh.attrs['filename']?.trim();
    if (!filename) {
      throw new Error(`${label}: <mesh> missing filename attribute`);
    }
    const scale = parseNums(mesh.attrs['scale'], 3, `${label} mesh scale`, [1, 1, 1]) as Vec3;
    if (scale.some((s) => Math.abs(s) < 1e-12)) {
      throw new Error(`${label}: mesh scale cannot contain zero`);
    }
    return {kind: 'mesh', filename, scale};
  }
  throw new Error(`${label}: unsupported or empty <geometry> element`);
}

function detectXacro(root: XmlElement): string | null {
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur.tag.startsWith('xacro:')) {
      return `found unexpanded Xacro tag <${cur.tag}> at line ${cur.line}. Expand it first with: xacro input.urdf.xacro > output.urdf`;
    }
    for (const val of Object.values(cur.attrs)) {
      if (val.includes('${') || val.includes('$(find ') || val.includes('$(arg ')) {
        return `found unexpanded Xacro expression "${val}" at line ${cur.line}. Expand it first with: xacro input.urdf.xacro > output.urdf`;
      }
    }
    if (cur.text.includes('${') || cur.text.includes('$(find ') || cur.text.includes('$(arg ')) {
      return `found unexpanded Xacro expression in <${cur.tag}> text at line ${cur.line}. Expand it first with: xacro input.urdf.xacro > output.urdf`;
    }
    for (const c of cur.children) stack.push(c);
  }
  return null;
}

/** Parses and validates a URDF XML string. Collects all schema errors in one pass where possible. */
export function parseUrdf(xmlSource: string): ParsedUrdf {
  const root = parseXml(xmlSource);
  if (root.tag !== 'robot') {
    throw new Error(`expected root <robot> element, got <${root.tag}>`);
  }
  const xacroErr = detectXacro(root);
  if (xacroErr) {
    throw new Error(`URDF error: ${xacroErr}`);
  }

  const robotName = root.attrs['name']?.trim() || 'robot';
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. Robot-level <material> catalog (direct children of <robot>, only concrete definitions).
  const materials = new Map<string, UrdfMaterial>();
  for (const matEl of childrenByTag(root, 'material')) {
    try {
      const m = parseMaterial(matEl, `robot material (line ${matEl.line})`);
      if (m.name && (m.rgba || m.textureFilename)) {
        materials.set(m.name, m);
      }
    } catch (e) {
      errors.push((e as Error).message);
    }
  }

  // 2. Direct child <link> elements.
  const links = new Map<string, UrdfLink>();
  for (const linkEl of childrenByTag(root, 'link')) {
    const name = linkEl.attrs['name']?.trim();
    if (!name) {
      errors.push(`line ${linkEl.line}: <link> missing name attribute`);
      continue;
    }
    if (links.has(name)) {
      errors.push(`line ${linkEl.line}: duplicate link "${name}"`);
      continue;
    }
    const visuals: UrdfVisualOrCollision[] = [];
    for (const vEl of childrenByTag(linkEl, 'visual')) {
      const geomEl = childByTag(vEl, 'geometry');
      if (!geomEl) {
        errors.push(`link "${name}" (line ${vEl.line}): <visual> missing <geometry>`);
        continue;
      }
      try {
        const origin = parseOrigin(childByTag(vEl, 'origin'), `link "${name}" visual`);
        const geometry = parseGeometry(geomEl, `link "${name}" visual`);
        const matEl = childByTag(vEl, 'material');
        const material = matEl ? parseMaterial(matEl, `link "${name}" visual`) : undefined;
        if (material && material.name && (material.rgba || material.textureFilename) && !materials.has(material.name)) {
          // URDF allows defining a named material inline and referencing it by name elsewhere.
          materials.set(material.name, material);
        }
        visuals.push({name: vEl.attrs['name']?.trim() || undefined, origin, geometry, material});
      } catch (e) {
        errors.push((e as Error).message);
      }
    }

    const collisions: UrdfVisualOrCollision[] = [];
    for (const cEl of childrenByTag(linkEl, 'collision')) {
      const geomEl = childByTag(cEl, 'geometry');
      if (!geomEl) continue;
      try {
        const origin = parseOrigin(childByTag(cEl, 'origin'), `link "${name}" collision`);
        const geometry = parseGeometry(geomEl, `link "${name}" collision`);
        collisions.push({name: cEl.attrs['name']?.trim() || undefined, origin, geometry});
      } catch (e) {
        errors.push((e as Error).message);
      }
    }

    links.set(name, {name, visuals, collisions});
  }

  // Second pass: resolve name-only visual material references (supports forward inline definitions).
  for (const link of links.values()) {
    for (const vis of link.visuals) {
      if (vis.material && !vis.material.rgba && !vis.material.textureFilename && vis.material.name) {
        const resolved = materials.get(vis.material.name);
        if (resolved) vis.material = resolved;
      }
    }
  }

  if (links.size === 0) {
    errors.push('URDF contains no <link> elements');
  }

  // 3. Direct child <joint> elements (ignores <transmission><joint> / <ros2_control><joint>).
  const joints: UrdfJoint[] = [];
  const seenJointNames = new Set<string>();
  const parentJointByChild = new Map<string, UrdfJoint>();
  const childrenByLink = new Map<string, UrdfJoint[]>();

  for (const jEl of childrenByTag(root, 'joint')) {
    const name = jEl.attrs['name']?.trim();
    if (!name) {
      errors.push(`line ${jEl.line}: <joint> missing name attribute`);
      continue;
    }
    if (seenJointNames.has(name)) {
      errors.push(`line ${jEl.line}: duplicate joint "${name}"`);
      continue;
    }
    seenJointNames.add(name);

    const rawType = jEl.attrs['type']?.trim();
    if (!rawType) {
      errors.push(`joint "${name}" (line ${jEl.line}): missing type attribute`);
      continue;
    }
    let kind: UrdfJointKind;
    switch (rawType) {
      case 'fixed':
      case 'revolute':
      case 'continuous':
      case 'prismatic':
        kind = rawType;
        break;
      default:
        errors.push(
          `joint "${name}" (line ${jEl.line}): unsupported joint type "${rawType}" (Release 1 supports fixed, revolute, continuous, prismatic)`,
        );
        continue;
    }

    const parent = childByTag(jEl, 'parent')?.attrs['link']?.trim();
    const child = childByTag(jEl, 'child')?.attrs['link']?.trim();
    if (!parent || !child) {
      errors.push(`joint "${name}" (line ${jEl.line}): missing <parent link=.../> or <child link=.../>`);
      continue;
    }
    if (!links.has(parent)) {
      errors.push(`joint "${name}": parent link "${parent}" is not defined`);
    }
    if (!links.has(child)) {
      errors.push(`joint "${name}": child link "${child}" is not defined`);
    }
    if (parent === child) {
      errors.push(`joint "${name}": parent and child cannot both be "${parent}"`);
    }

    let origin: UrdfOrigin = {xyz: [0, 0, 0], rpy: [0, 0, 0]};
    try {
      origin = parseOrigin(childByTag(jEl, 'origin'), `joint "${name}"`);
    } catch (e) {
      errors.push((e as Error).message);
    }

    // Per URDF specification, default joint axis is [1, 0, 0] when <axis> is omitted.
    // Fixed joints ignore <axis> (exporters like onshape-to-robot emit `<axis xyz="0 0 0"/>`).
    let axis: Vec3 = [1, 0, 0];
    const axisEl = childByTag(jEl, 'axis');
    if (axisEl && kind !== 'fixed') {
      try {
        const rawAxis = parseNums(axisEl.attrs['xyz'], 3, `joint "${name}" axis`) as Vec3;
        const alen = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]);
        if (alen < 1e-6) {
          errors.push(`joint "${name}": axis has zero length`);
        } else {
          axis = [rawAxis[0] / alen, rawAxis[1] / alen, rawAxis[2] / alen];
        }
      } catch (e) {
        errors.push((e as Error).message);
      }
    }

    let lower: number | undefined;
    let upper: number | undefined;
    const limitEl = childByTag(jEl, 'limit');
    if (kind === 'revolute' || kind === 'prismatic') {
      if (!limitEl) {
        errors.push(`joint "${name}" (${kind}): missing <limit lower="..." upper="..."/>`);
      } else {
        try {
          lower = parseOptNum(limitEl.attrs['lower'], `joint "${name}" limit.lower`) ?? 0;
          upper = parseOptNum(limitEl.attrs['upper'], `joint "${name}" limit.upper`) ?? 0;
          if (lower > upper) {
            errors.push(`joint "${name}": lower limit (${lower}) exceeds upper limit (${upper})`);
          }
        } catch (e) {
          errors.push((e as Error).message);
        }
      }
    } else if (kind === 'continuous' && limitEl && (limitEl.attrs['lower'] || limitEl.attrs['upper'])) {
      warnings.push(`joint "${name}" (continuous): ignoring lower/upper limits on continuous joint`);
    }

    let mimic: UrdfMimic | undefined;
    const mimicEl = childByTag(jEl, 'mimic');
    if (mimicEl) {
      if (kind === 'fixed') {
        errors.push(`joint "${name}": fixed joint cannot declare <mimic>`);
      } else {
        const target = mimicEl.attrs['joint']?.trim();
        if (!target) {
          errors.push(`joint "${name}": <mimic> missing joint attribute`);
        } else {
          try {
            const multiplier = parseOptNum(mimicEl.attrs['multiplier'], `joint "${name}" mimic.multiplier`) ?? 1;
            const offset = parseOptNum(mimicEl.attrs['offset'], `joint "${name}" mimic.offset`) ?? 0;
            mimic = {joint: target, multiplier, offset};
          } catch (e) {
            errors.push((e as Error).message);
          }
        }
      }
    }

    const joint: UrdfJoint = {name, kind, parent, child, origin, axis, lower, upper, mimic};
    if (parentJointByChild.has(child)) {
      errors.push(
        `link "${child}" has multiple parent joints ("${parentJointByChild.get(child)!.name}" and "${name}") — closed kinematic loops are not supported`,
      );
    } else {
      parentJointByChild.set(child, joint);
    }
    const list = childrenByLink.get(parent) ?? [];
    list.push(joint);
    childrenByLink.set(parent, list);
    joints.push(joint);
  }

  // 4. Validate single root link, connectivity, and acyclicity.
  const roots: string[] = [];
  for (const name of links.keys()) {
    if (!parentJointByChild.has(name)) {
      roots.push(name);
    }
  }
  if (roots.length === 0 && links.size > 0) {
    errors.push('cycle detected in URDF kinematic tree (no root link found)');
  } else if (roots.length > 1) {
    errors.push(`URDF has multiple disconnected root links: ${roots.join(', ')}`);
  }

  if (roots.length === 1) {
    const visited = new Set<string>();
    const stack = [roots[0]];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (visited.has(cur)) {
        errors.push(`cycle detected in URDF kinematic tree involving link "${cur}"`);
        break;
      }
      visited.add(cur);
      for (const cj of childrenByLink.get(cur) ?? []) {
        stack.push(cj.child);
      }
    }
    if (visited.size !== links.size) {
      const unreachable = [...links.keys()].filter((l) => !visited.has(l));
      errors.push(`URDF contains unreachable/cyclic links: ${unreachable.join(', ')}`);
    }
  }

  // 5. Validate mimic references & acyclicity.
  const jointByName = new Map<string, UrdfJoint>();
  for (const j of joints) jointByName.set(j.name, j);
  for (const j of joints) {
    if (!j.mimic) continue;
    const target = jointByName.get(j.mimic.joint);
    if (!target || target.kind === 'fixed') {
      errors.push(`joint "${j.name}" mimics unknown or fixed joint "${j.mimic.joint}"`);
    } else if (target.name === j.name) {
      errors.push(`joint "${j.name}" cannot mimic itself`);
    }
  }
  const mState = new Map<string, number>();
  for (const j of joints) {
    if (!j.mimic || mState.get(j.name)) continue;
    let cur: UrdfJoint | undefined = j;
    const pathSet = new Set<string>();
    while (cur?.mimic) {
      if (pathSet.has(cur.name)) {
        errors.push(`mimic cycle detected involving joint "${cur.name}"`);
        break;
      }
      if (mState.get(cur.name) === 2) break;
      pathSet.add(cur.name);
      cur = jointByName.get(cur.mimic.joint);
    }
    for (const n of pathSet) mState.set(n, 2);
  }

  if (errors.length > 0) {
    throw new Error(`URDF validation failed (${errors.length} error${errors.length === 1 ? '' : 's'}):\n- ${errors.join('\n- ')}`);
  }

  return {
    robotName,
    rootLink: roots[0],
    links,
    joints,
    materials,
    childrenByLink,
    warnings,
  };
}
