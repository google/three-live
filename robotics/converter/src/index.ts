/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Public API for `three-live-urdf` — optional URDF-to-GLB converter for Three-Live.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {buildRobotGlb, type ConversionResult, type ConversionStats, type GlbBuildOptions} from './glb-writer.js';
import {PackageResolver, type PackageResolverOptions} from './package-resolver.js';
import {parseUrdf} from './urdf.js';

export type {ConversionResult, ConversionStats, GlbBuildOptions, PackageResolverOptions};
export {parseUrdf} from './urdf.js';
export {PackageResolver} from './package-resolver.js';

export interface ConvertUrdfOptions extends GlbBuildOptions {
  /** Explicit `pkgName -> directory` overrides (`--package-map`). */
  packageMap?: Record<string, string>;
  /** Directories searched for ROS packages / `package.xml` (`--package-root`). */
  packageRoots?: string[];
  /** Consult `ROS_PACKAGE_PATH` / `AMENT_PREFIX_PATH` (default `true`). */
  useEnv?: boolean;
  /** Allow mesh paths outside mapped package roots (default `false`). */
  allowOutsideRoot?: boolean;
}

/** Converts a URDF file on disk into a self-contained binary GLB 2.0 with `threeLive.robotics` v1 metadata. */
export function convertUrdfFileToGlb(
  urdfPath: string,
  options: ConvertUrdfOptions = {},
): ConversionResult {
  const absUrdf = path.resolve(urdfPath);
  const xml = fs.readFileSync(absUrdf, 'utf8');
  return convertUrdfXmlToGlb(xml, {
    ...options,
    urdfDir: path.dirname(absUrdf),
  });
}

/** Converts a URDF XML string into a self-contained binary GLB 2.0. */
export function convertUrdfXmlToGlb(
  xml: string,
  options: ConvertUrdfOptions & {urdfDir: string},
): ConversionResult {
  const urdf = parseUrdf(xml);
  const resolver = new PackageResolver({
    urdfDir: options.urdfDir,
    packageMap: options.packageMap,
    packageRoots: options.packageRoots,
    useEnv: options.useEnv,
    allowOutsideRoot: options.allowOutsideRoot,
  });
  return buildRobotGlb(urdf, resolver, {
    frontAxis: options.frontAxis,
    includeCollision: options.includeCollision,
    physics: options.physics,
  });
}

export interface InspectedRobot {
  robots: Array<{id: string; sourceFormat?: string; sourceFrame?: string}>;
  joints: Array<{
    id: string;
    kind: string;
    lower?: number;
    upper?: number;
    mimic?: {joint: string; multiplier?: number; offset?: number};
  }>;
  links: string[];
  frames: string[];
}

/** Extracts a summary of `threeLive.robotics` metadata from a binary GLB 2.0 buffer. */
export function inspectRobotGlb(glb: Uint8Array): InspectedRobot {
  if (glb.byteLength < 20) throw new Error('GLB is too short');
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (
    glb[0] !== 0x67 ||
    glb[1] !== 0x6c ||
    glb[2] !== 0x54 ||
    glb[3] !== 0x46 ||
    dv.getUint32(4, true) !== 2
  ) {
    throw new Error('invalid GLB 2.0 header');
  }
  const jsonLen = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== 0x4e4f534a || 20 + jsonLen > glb.byteLength) {
    throw new Error('invalid GLB JSON chunk');
  }
  const gltf = JSON.parse(new TextDecoder('utf-8').decode(glb.subarray(20, 20 + jsonLen)));
  const robots: InspectedRobot['robots'] = [];
  const joints: InspectedRobot['joints'] = [];
  const links: string[] = [];
  const frames: string[] = [];

  for (const node of gltf.nodes ?? []) {
    const ex = node.extras;
    if (!ex || typeof ex !== 'object') continue;
    const st = ex.semanticType;
    const sid = ex.semanticId ?? node.name ?? '';
    const rob = ex.threeLive?.robotics;
    if (st === 'robotics.robot') {
      robots.push({id: sid, sourceFormat: rob?.sourceFormat, sourceFrame: rob?.sourceFrame});
    } else if (st === 'robotics.link') {
      links.push(sid);
    } else if (st === 'robotics.frame') {
      frames.push(sid);
    }
    if (rob?.joint && rob.joint.kind !== 'fixed') {
      joints.push({
        id: rob.joint.id,
        kind: rob.joint.kind,
        ...(rob.joint.lower !== undefined ? {lower: rob.joint.lower} : {}),
        ...(rob.joint.upper !== undefined ? {upper: rob.joint.upper} : {}),
        ...(rob.joint.mimic !== undefined ? {mimic: rob.joint.mimic} : {}),
      });
    }
  }
  return {robots, joints, links, frames};
}
