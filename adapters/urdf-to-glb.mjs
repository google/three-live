#!/usr/bin/env node
// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0

/**
 * @fileoverview Host-side URDF -> `.glb` adapter (`adapters/urdf-to-glb.mjs`).
 *
 * Strictly host-side / CLI: NEVER bundled into `three-live` core, kits, or the
 * sandbox. Parses URDF XML links, visuals, materials, and joints (`revolute`,
 * `continuous`, `prismatic`, `fixed`), converts ROS Z-up kinematics into glTF
 * Y-up, emits `node.extras.urdfJoint` metadata + optional interactive
 * `node.extras.interactivity` (`toggleTransform` clamped to URDF joint limits),
 * and exports a standard `.glb` consumable by `AssetResolver` / `--asset-dir`.
 *
 * Usage:
 *   node adapters/urdf-to-glb.mjs <input.urdf> -o <output.glb> [--no-interactivity]
 */

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  GlbBuilder,
  buildBoxMesh,
  buildCylinderMesh,
  buildSphereMesh,
} from './lib/glb-pack.mjs';

const VALID_JOINT_TYPES = new Set([
  'revolute',
  'continuous',
  'prismatic',
  'fixed',
  'floating',
  'planar',
]);

/** Validates that a URDF `<mesh filename="...">` is safe (no path traversal or URL schemes). */
export function isSafeUrdfMeshFilename(filename) {
  if (typeof filename !== 'string') return false;
  const s = filename.trim();
  if (!s || s.length > 256) return false;
  const stripped = s.startsWith('package://') ? s.slice('package://'.length) : s;
  if (!stripped || stripped.includes(':') || stripped.includes('\\')) return false;
  if (stripped.startsWith('/') || stripped.endsWith('/')) return false;
  if (!/^[a-zA-Z0-9._/-]+$/.test(stripped)) return false;
  const parts = stripped.split('/');
  for (const seg of parts) {
    if (!seg || seg === '..' || seg === '.') return false;
  }
  return true;
}

function unescapeXml(str) {
  return String(str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseNums(str, expected, fallback) {
  if (typeof str !== 'string') return fallback.slice();
  const parts = str.trim().split(/\s+/).map(Number);
  const out = fallback.slice();
  for (let i = 0; i < expected && i < parts.length; i++) {
    if (Number.isFinite(parts[i])) out[i] = parts[i];
  }
  return out;
}

function parseAttrs(attrStr) {
  const attrs = {};
  const re = /([a-zA-Z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = unescapeXml(m[2] !== undefined ? m[2] : m[3]);
  }
  return attrs;
}

/** Minimal zero-dependency XML tree parser sufficient for URDF documents. */
export function parseXmlElement(xml) {
  if (typeof xml !== 'string' || !xml.trim()) {
    throw new Error('URDF XML input is empty.');
  }
  const cleaned = xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '');
  const stack = [{tag: '__root__', attrs: {}, children: []}];
  const tagRe = /<\s*(\/?)\s*([a-zA-Z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)\s*>/g;
  let m;
  while ((m = tagRe.exec(cleaned)) !== null) {
    const isClose = m[1] === '/';
    const tag = m[2];
    const attrStr = m[3] || '';
    const isSelfClose = m[4] === '/';
    if (isClose) {
      if (stack.length <= 1 || stack[stack.length - 1].tag !== tag) {
        throw new Error(`Malformed URDF XML: unexpected closing tag </${tag}>.`);
      }
      stack.pop();
    } else {
      const el = {tag, attrs: parseAttrs(attrStr), children: []};
      stack[stack.length - 1].children.push(el);
      if (!isSelfClose) stack.push(el);
    }
  }
  if (stack.length !== 1) {
    throw new Error(`Malformed URDF XML: unclosed tag <${stack[stack.length - 1].tag}>.`);
  }
  const robot = stack[0].children.find((c) => c.tag === 'robot');
  if (!robot) {
    throw new Error('Invalid URDF: missing root <robot> element.');
  }
  return robot;
}

// Convert URDF XYZ (Z-up) -> glTF XYZ (Y-up): (x, y, z) -> (x, z, -y)
function zUpVecToYUp(v) {
  return [v[0], v[2], -v[1]];
}

// Convert URDF intrinsic ZYX (roll-X, pitch-Y, yaw-Z) Euler to unit quaternion in Z-up,
// then conjugate by basis-change M (+90 deg around X: M_zup->yup) so rotation is exact in glTF Y-up.
function urdfRpyToYUpQuat(rpy) {
  const cr = Math.cos(rpy[0] * 0.5), sr = Math.sin(rpy[0] * 0.5);
  const cp = Math.cos(rpy[1] * 0.5), sp = Math.sin(rpy[1] * 0.5);
  const cy = Math.cos(rpy[2] * 0.5), sy = Math.sin(rpy[2] * 0.5);
  // Standard ZYX (yaw-Z, pitch-Y, roll-X) quaternion in Z-up
  const qx = sr * cp * cy - cr * sp * sy;
  const qy = cr * sp * cy + sr * cp * sy;
  const qz = cr * cp * sy - sr * sp * cy;
  const qw = cr * cp * cy + sr * sp * sy;
  // Conjugating axis (qx, qy, qz) by orthogonal basis change (x, y, z) -> (x, z, -y) (det = +1)
  return normalizeQuat([qx, qz, -qy, qw]);
}

function axisAngleToQuat(axis, angleRad) {
  const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const half = angleRad * 0.5;
  const s = Math.sin(half) / len;
  return normalizeQuat([axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)]);
}

function mulQuat(a, b) {
  return normalizeQuat([
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ]);
}

function normalizeQuat(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function rotateVecByQuat(v, q) {
  const [vx, vy, vz] = v;
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function finiteOr(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/** Parses a URDF XML string into structured robot links, joints, and materials. */
export function parseUrdf(urdfXml) {
  const robotEl = parseXmlElement(urdfXml);
  const robotName = robotEl.attrs.name || 'urdf_robot';

  const namedMaterials = new Map();
  for (const child of robotEl.children) {
    if (child.tag === 'material' && child.attrs.name) {
      const colEl = child.children.find((c) => c.tag === 'color');
      const rgba = parseNums(colEl?.attrs.rgba, 4, [0.7, 0.7, 0.7, 1]);
      namedMaterials.set(child.attrs.name, rgba);
    }
  }

  const links = new Map();
  const joints = [];
  const childLinks = new Set();

  for (const child of robotEl.children) {
    if (child.tag === 'link') {
      const name = child.attrs.name;
      if (!name) continue;
      const visuals = [];
      for (const vEl of child.children) {
        if (vEl.tag !== 'visual') continue;
        const origEl = vEl.children.find((c) => c.tag === 'origin');
        const xyz = parseNums(origEl?.attrs.xyz, 3, [0, 0, 0]);
        const rpy = parseNums(origEl?.attrs.rpy, 3, [0, 0, 0]);
        const geomEl = vEl.children.find((c) => c.tag === 'geometry');
        const shapeEl = geomEl?.children[0];
        let geometry = null;
        if (shapeEl?.tag === 'box') {
          const size = parseNums(shapeEl.attrs.size, 3, [0.1, 0.1, 0.1]);
          geometry = {kind: 'box', size};
        } else if (shapeEl?.tag === 'cylinder') {
          geometry = {
            kind: 'cylinder',
            radius: Math.max(1e-4, Number(shapeEl.attrs.radius) || 0.05),
            length: Math.max(1e-4, Number(shapeEl.attrs.length) || 0.2),
          };
        } else if (shapeEl?.tag === 'sphere') {
          geometry = {
            kind: 'sphere',
            radius: Math.max(1e-4, Number(shapeEl.attrs.radius) || 0.05),
          };
        } else if (shapeEl?.tag === 'mesh') {
          const filename = shapeEl.attrs.filename || '';
          if (!isSafeUrdfMeshFilename(filename)) {
            throw new Error(`Rejected unsafe URDF mesh filename "${filename}".`);
          }
          const scale = parseNums(shapeEl.attrs.scale, 3, [1, 1, 1]);
          geometry = {kind: 'mesh', filename, scale};
        }
        const matEl = vEl.children.find((c) => c.tag === 'material');
        let color = [0.65, 0.7, 0.76, 1];
        let matName = matEl?.attrs.name || 'default';
        const inlineColor = matEl?.children.find((c) => c.tag === 'color');
        if (inlineColor?.attrs.rgba) {
          color = parseNums(inlineColor.attrs.rgba, 4, color);
        } else if (matEl?.attrs.name && namedMaterials.has(matEl.attrs.name)) {
          color = namedMaterials.get(matEl.attrs.name);
        }
        if (geometry) {
          visuals.push({
            name: vEl.attrs.name || `${name}_visual_${visuals.length}`,
            xyz,
            rpy,
            geometry,
            material: {name: matName, color},
          });
        }
      }
      links.set(name, {name, visuals});
    } else if (child.tag === 'joint') {
      const name = child.attrs.name;
      const type = (child.attrs.type || 'fixed').toLowerCase();
      if (!name || !VALID_JOINT_TYPES.has(type)) continue;
      const parentEl = child.children.find((c) => c.tag === 'parent');
      const childEl = child.children.find((c) => c.tag === 'child');
      const parentLink = parentEl?.attrs.link;
      const childLink = childEl?.attrs.link;
      if (!parentLink || !childLink) continue;
      const origEl = child.children.find((c) => c.tag === 'origin');
      const axisEl = child.children.find((c) => c.tag === 'axis');
      const limitEl = child.children.find((c) => c.tag === 'limit');
      const rawLower = finiteOr(limitEl?.attrs.lower, -Math.PI);
      const rawUpper = finiteOr(limitEl?.attrs.upper, Math.PI);
      const lower = Math.min(rawLower, rawUpper);
      const upper = Math.max(rawLower, rawUpper);
      const joint = {
        name,
        type,
        parentLink,
        childLink,
        xyz: parseNums(origEl?.attrs.xyz, 3, [0, 0, 0]),
        rpy: parseNums(origEl?.attrs.rpy, 3, [0, 0, 0]),
        axis: parseNums(axisEl?.attrs.xyz, 3, [1, 0, 0]),
        lower,
        upper,
        effort: finiteOr(limitEl?.attrs.effort, 0),
        velocity: finiteOr(limitEl?.attrs.velocity, 1),
      };
      joints.push(joint);
      childLinks.add(childLink);
    }
  }

  for (const j of joints) {
    if (!links.has(j.parentLink)) {
      throw new Error(`Invalid URDF: joint "${j.name}" references undefined parent link "${j.parentLink}".`);
    }
    if (!links.has(j.childLink)) {
      throw new Error(`Invalid URDF: joint "${j.name}" references undefined child link "${j.childLink}".`);
    }
  }

  const rootLinks = Array.from(links.keys()).filter((l) => !childLinks.has(l));
  if (rootLinks.length === 0 && links.size > 0) {
    throw new Error('Invalid URDF: cyclic kinematic tree with no root link.');
  }
  return {robotName, links, joints, rootLinks};
}

/**
 * Converts URDF XML into a glTF 2.0 binary `.glb` with `node.extras.urdfJoint`
 * metadata and optional interactive `node.extras.interactivity` joint toggles.
 */
export function convertUrdfToGlb({
  urdfXml,
  addInteractivity = true,
  layer = 'robotics',
} = {}) {
  const parsed = parseUrdf(urdfXml);
  const builder = new GlbBuilder('three-live-urdf-adapter/1.0');
  builder.assetExtras.urdf = {
    robotName: parsed.robotName,
    linkCount: parsed.links.size,
    jointCount: parsed.joints.length,
    joints: parsed.joints.map((j) => ({
      name: j.name,
      type: j.type,
      parentLink: j.parentLink,
      childLink: j.childLink,
      axis: zUpVecToYUp(j.axis),
      lower: j.lower,
      upper: j.upper,
    })),
  };

  const matCache = new Map();
  const getMatIdx = (mat) => {
    const key = `${mat.name}:${mat.color.map((c) => c.toFixed(3)).join(',')}`;
    if (matCache.has(key)) return matCache.get(key);
    const idx = builder.addMaterial({
      name: mat.name,
      color: mat.color,
      metallic: 0.35,
      roughness: 0.42,
    });
    matCache.set(key, idx);
    return idx;
  };

  const jointsByParent = new Map();
  for (const j of parsed.joints) {
    if (!jointsByParent.has(j.parentLink)) jointsByParent.set(j.parentLink, []);
    jointsByParent.get(j.parentLink).push(j);
  }

  const rootNodeIdx = builder.addNode({
    name: parsed.robotName,
    extras: {layer, provenance: 'urdf-to-glb'},
  });

  const visited = new Set();
  const emitLink = (linkName, parentNodeIdx) => {
    if (visited.has(linkName)) {
      throw new Error(`Invalid URDF: cycle detected at link "${linkName}".`);
    }
    visited.add(linkName);
    const link = parsed.links.get(linkName);
    const linkNodeIdx = builder.addNode({
      name: linkName,
      parent: parentNodeIdx,
      extras: {layer, urdfLink: linkName},
    });

    if (link) {
      for (const vis of link.visuals) {
        const g = vis.geometry;
        let meshData;
        if (g.kind === 'box') {
          // Box extents in Z-up (dx, dy, dz) -> Y-up (dx, dz, dy)
          meshData = buildBoxMesh(g.size[0], g.size[2], g.size[1]);
        } else if (g.kind === 'cylinder') {
          // URDF cylinders are aligned along +Z; buildCylinderMesh aligns along +Y (which IS URDF +Z in Y-up!)
          meshData = buildCylinderMesh(g.radius, g.length, 16);
        } else if (g.kind === 'sphere') {
          meshData = buildSphereMesh(g.radius, 14);
        } else {
          // Safe bounding-box stand-in for external mesh references when offline
          meshData = buildBoxMesh(
            0.08 * Math.abs(g.scale[0]),
            0.08 * Math.abs(g.scale[2]),
            0.08 * Math.abs(g.scale[1]),
          );
        }
        const matIdx = getMatIdx(vis.material);
        const meshIdx = builder.addMesh(vis.name, meshData, matIdx);
        builder.addNode({
          name: vis.name,
          mesh: meshIdx,
          translation: zUpVecToYUp(vis.xyz),
          rotation: urdfRpyToYUpQuat(vis.rpy),
          parent: linkNodeIdx,
          extras: {layer, urdfLink: linkName},
        });
      }
    }

    const childJoints = jointsByParent.get(linkName) || [];
    for (const j of childJoints) {
      const yUpAxis = zUpVecToYUp(j.axis);
      const axisLen = Math.hypot(yUpAxis[0], yUpAxis[1], yUpAxis[2]) || 1;
      const normAxis = [yUpAxis[0] / axisLen, yUpAxis[1] / axisLen, yUpAxis[2] / axisLen];
      const basePos = zUpVecToYUp(j.xyz);
      const baseRot = urdfRpyToYUpQuat(j.rpy);

      const extras = {
        layer,
        urdfJoint: {
          name: j.name,
          type: j.type,
          parentLink: j.parentLink,
          childLink: j.childLink,
          axis: normAxis,
          lower: j.lower,
          upper: j.upper,
          effort: j.effort,
          velocity: j.velocity,
        },
      };

      if (addInteractivity && (j.type === 'revolute' || j.type === 'continuous')) {
        const lo = Math.min(j.lower, j.upper);
        const hi = Math.max(j.lower, j.upper);
        let targetAngle = 0;
        let hasMotion = true;
        if (j.type === 'continuous') {
          targetAngle = Math.PI * 0.5;
        } else if (hi - lo <= 1e-5) {
          hasMotion = false;
        } else {
          // Pick a midpoint/half-limit target strictly within [lo, hi]
          const preferred =
            Math.abs(hi) >= Math.abs(lo) ? hi * 0.5 : lo * 0.5;
          targetAngle = Math.max(lo, Math.min(hi, preferred));
          if (Math.abs(targetAngle) <= 1e-5) {
            targetAngle = Math.max(lo, Math.min(hi, (lo + hi) * 0.5));
          }
          if (Math.abs(targetAngle) <= 1e-5) hasMotion = false;
        }
        if (hasMotion) {
          const deltaQ = axisAngleToQuat(normAxis, targetAngle);
          const toQ = mulQuat(baseRot, deltaQ);
          extras.interactivity = {
            onSelect: [
              {
                action: 'toggleTransform',
                property: 'rotation',
                to: toQ,
                duration: 0.6,
              },
            ],
          };
        }
      } else if (addInteractivity && j.type === 'prismatic') {
        const lo = Math.min(j.lower, j.upper);
        const hi = Math.max(j.lower, j.upper);
        if (hi - lo > 1e-5) {
          let stroke = Math.abs(hi) >= Math.abs(lo) ? hi : lo;
          stroke = Math.max(lo, Math.min(hi, stroke));
          if (Math.abs(stroke) > 1e-5) {
            // Rotate joint-local axis by baseRot into parent-link frame
            const parentAxis = rotateVecByQuat(normAxis, baseRot);
            extras.interactivity = {
              onSelect: [
                {
                  action: 'toggleTransform',
                  property: 'position',
                  to: [
                    basePos[0] + parentAxis[0] * stroke,
                    basePos[1] + parentAxis[1] * stroke,
                    basePos[2] + parentAxis[2] * stroke,
                  ],
                  duration: 0.5,
                },
              ],
            };
          }
        }
      }

      const jointNodeIdx = builder.addNode({
        name: j.name,
        translation: basePos,
        rotation: baseRot,
        parent: linkNodeIdx,
        extras,
      });
      emitLink(j.childLink, jointNodeIdx);
    }
  };

  for (const rl of parsed.rootLinks) {
    emitLink(rl, rootNodeIdx);
  }
  if (visited.size < parsed.links.size) {
    const unvisited = Array.from(parsed.links.keys()).find((l) => !visited.has(l));
    throw new Error(`Invalid URDF: disconnected cycle detected involving link "${unvisited}".`);
  }

  return {
    glb: builder.toGlb(),
    robotName: parsed.robotName,
    linkCount: parsed.links.size,
    jointCount: parsed.joints.length,
  };
}

// CLI entrypoint
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  let inputPath = '';
  let outPath = '';
  let addInteractivity = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--out') outPath = args[++i] || '';
    else if (a === '--no-interactivity') addInteractivity = false;
    else if (!a.startsWith('-')) inputPath = a;
  }
  if (!inputPath) {
    console.error('Usage: node adapters/urdf-to-glb.mjs <input.urdf> -o <out.glb> [--no-interactivity]');
    process.exit(1);
  }
  const urdfXml = fs.readFileSync(inputPath, 'utf8');
  const res = convertUrdfToGlb({urdfXml, addInteractivity});
  const dest = outPath || inputPath.replace(/\.urdf$/i, '.glb');
  fs.writeFileSync(dest, res.glb);
  console.log(
    `Converted URDF "${res.robotName}" (${res.linkCount} links, ${res.jointCount} joints) -> ${dest} (${res.glb.byteLength} bytes)`,
  );
}
