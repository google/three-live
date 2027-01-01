#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview CLI entrypoint for `three-live-urdf`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {convertUrdfFileToGlb, inspectRobotGlb} from './index.js';

function usage(): string {
  return `Usage:
  three-live-urdf convert <input.urdf> -o <output.glb> [options]
  three-live-urdf inspect <robot.glb>

Options:
  -o, --output <path>           Output GLB path (required for convert)
  --package-map <pkg>=<dir>     Map a ROS package:// name to a directory (repeatable)
  --package-root <dir>          Search directory for ROS packages / package.xml (repeatable)
  --front-axis <z|x>            glTF axis for ROS +X forward (default: z)
  --include-collision           Include <collision> meshes on hidden "collision" layer
  --physics                     Also emit extras.xr.joint from threeLive.robotics.joint
  --no-env                      Do not consult ROS_PACKAGE_PATH / AMENT_PREFIX_PATH
  --allow-outside-root          Allow mesh paths outside mapped roots
  -h, --help                    Show this help
`;
}

function splitLongOption(arg: string): [string, string | undefined] {
  if (arg.startsWith('--')) {
    const eq = arg.indexOf('=');
    if (eq > 2) return [arg.slice(0, eq), arg.slice(eq + 1)];
  }
  return [arg, undefined];
}

function main(argv: string[]): number {
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help') {
    process.stdout.write(usage());
    return 0;
  }

  const cmd = argv[0];
  if (cmd === 'inspect') {
    let target = '';
    let endOfFlags = false;
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i];
      if (!endOfFlags && (a === '-h' || a === '--help')) {
        process.stdout.write(usage());
        return 0;
      }
      if (!endOfFlags && a === '--') {
        endOfFlags = true;
        continue;
      }
      if (!endOfFlags && a.startsWith('-')) {
        process.stderr.write(`error: unknown flag "${a}" for inspect\n`);
        return 2;
      }
      if (!target) {
        target = a;
      } else {
        process.stderr.write(`error: unexpected argument "${a}" for inspect\n`);
        return 2;
      }
    }
    if (!target) {
      process.stderr.write('error: inspect requires a <robot.glb> path\n');
      return 2;
    }
    const bytes = new Uint8Array(fs.readFileSync(path.resolve(target)));
    const info = inspectRobotGlb(bytes);
    process.stdout.write(JSON.stringify(info, null, 2) + '\n');
    return 0;
  }

  if (cmd !== 'convert') {
    process.stderr.write(`error: unknown command "${cmd}"\n${usage()}`);
    return 2;
  }

  let inputPath = '';
  let outputPath = '';
  const packageMap: Record<string, string> = Object.create(null);
  const packageRoots: string[] = [];
  let frontAxis: 'z' | 'x' = 'z';
  let includeCollision = false;
  let physics = false;
  let useEnv = true;
  let allowOutsideRoot = false;
  let endOfFlags = false;

  const takeValue = (flag: string, inlineVal: string | undefined, idx: number): [string | null, number] => {
    if (inlineVal !== undefined) {
      return inlineVal.length > 0 ? [inlineVal, idx] : [null, idx];
    }
    const next = argv[idx + 1];
    if (next === undefined || next === '' || next.startsWith('-')) {
      return [null, idx];
    }
    return [next, idx + 1];
  };

  for (let i = 1; i < argv.length; i++) {
    const raw = argv[i];
    if (!endOfFlags && raw === '--') {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && (raw === '-h' || raw === '--help')) {
      process.stdout.write(usage());
      return 0;
    }
    if (!endOfFlags && raw.startsWith('-')) {
      const [flag, inlineVal] = splitLongOption(raw);
      if (flag === '-o' || flag === '--output') {
        const [val, nextI] = takeValue(flag, inlineVal, i);
        if (!val) {
          process.stderr.write(`error: ${flag} requires an output file path\n`);
          return 2;
        }
        outputPath = val;
        i = nextI;
      } else if (flag === '--package-map') {
        const [pair, nextI] = takeValue(flag, inlineVal, i);
        const eq = pair ? pair.indexOf('=') : -1;
        if (!pair || eq <= 0 || eq === pair.length - 1) {
          process.stderr.write(`error: --package-map expects <pkg>=<dir>, got "${pair ?? ''}"\n`);
          return 2;
        }
        const pkg = pair.slice(0, eq);
        if (pkg === '__proto__' || pkg === 'constructor' || pkg === 'prototype') {
          process.stderr.write(`error: invalid package name "${pkg}"\n`);
          return 2;
        }
        packageMap[pkg] = pair.slice(eq + 1);
        i = nextI;
      } else if (flag === '--package-root') {
        const [dir, nextI] = takeValue(flag, inlineVal, i);
        if (!dir) {
          process.stderr.write('error: --package-root requires a directory\n');
          return 2;
        }
        packageRoots.push(dir);
        i = nextI;
      } else if (flag === '--front-axis') {
        const [val, nextI] = takeValue(flag, inlineVal, i);
        if (val !== 'z' && val !== 'x') {
          process.stderr.write(`error: --front-axis must be "z" or "x", got "${val ?? ''}"\n`);
          return 2;
        }
        frontAxis = val;
        i = nextI;
      } else if (raw === '--include-collision') {
        includeCollision = true;
      } else if (raw === '--physics') {
        physics = true;
      } else if (raw === '--no-env') {
        useEnv = false;
      } else if (raw === '--allow-outside-root') {
        allowOutsideRoot = true;
      } else {
        process.stderr.write(`error: unknown flag "${raw}"\n`);
        return 2;
      }
    } else if (!inputPath) {
      inputPath = raw;
    } else {
      process.stderr.write(`error: unexpected argument "${raw}"\n`);
      return 2;
    }
  }

  if (!inputPath || !outputPath) {
    process.stderr.write('error: convert requires <input.urdf> and -o <output.glb>\n');
    return 2;
  }

  const res = convertUrdfFileToGlb(inputPath, {
    packageMap,
    packageRoots,
    frontAxis,
    includeCollision,
    physics,
    useEnv,
    allowOutsideRoot,
  });

  const absOut = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(absOut), {recursive: true});
  fs.writeFileSync(absOut, res.glb);

  const s = res.stats;
  const kb = (s.glbBytes / 1024).toFixed(1);
  process.stdout.write(
    `Converted "${s.robotName}" -> ${outputPath} (${kb} KB)\n` +
      `  Links: ${s.linkCount} | Movable joints: ${s.movableJointCount}` +
      (s.mimicJointCount > 0 ? ` (${s.mimicJointCount} mimic)` : '') +
      ` | Named frames: ${s.frameCount}\n` +
      `  Meshes: ${s.meshCount} | Triangles: ${s.triangleCount}\n`,
  );
  for (const w of s.warnings) {
    process.stderr.write(`warning: ${w}\n`);
  }
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`error: ${(err as Error).message}\n`);
  process.exitCode = 1;
}
