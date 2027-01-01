/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Safe `package://`, `file://`, and relative URI resolver for URDF/DAE mesh assets.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {childByTag, parseXml} from './xml.js';

export interface PackageResolverOptions {
  /** Directory containing the URDF file (used for relative mesh paths). */
  urdfDir: string;
  /** Explicit `pkgName -> directory` overrides (`--package-map`). */
  packageMap?: Record<string, string>;
  /** Directories searched for `<dir>/<pkg>` and `package.xml` manifests (`--package-root`). */
  packageRoots?: string[];
  /** Whether to consult `ROS_PACKAGE_PATH` and `AMENT_PREFIX_PATH` (default `true`). */
  useEnv?: boolean;
  /** Allow paths outside the mapped root / URDF directory (default `false`). */
  allowOutsideRoot?: boolean;
}

export interface ResolvedAsset {
  absPath: string;
  rootDir: string;
}

const MAX_DISCOVERY_DEPTH = 4;
const MAX_DISCOVERY_DIRS = 512;

function isSubPath(parentDir: string, targetPath: string): boolean {
  const rel = path.relative(parentDir, targetPath);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/** Verifies `candidate` stays inside `root` after resolving symlinks (fails closed on errors). */
function isWithinRoot(candidate: string, root: string): boolean {
  const normRoot = path.resolve(root);
  const normCand = path.resolve(candidate);
  if (!isSubPath(normRoot, normCand)) {
    return false;
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(normRoot);
  } catch {
    return false;
  }

  // Check whether the candidate (or symlink itself) exists; if so, require realpath to succeed.
  let entryExists = false;
  try {
    fs.lstatSync(normCand);
    entryExists = true;
  } catch (e) {
    const code = (e as {code?: string})?.code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return false; // Fail closed on EACCES / ELOOP / IO errors.
    }
  }

  if (entryExists) {
    try {
      const realCand = fs.realpathSync(normCand);
      return isSubPath(realRoot, realCand);
    } catch {
      return false;
    }
  }

  // Candidate does not exist yet: verify its deepest existing ancestor stays within `realRoot`.
  let cur = path.dirname(normCand);
  while (true) {
    try {
      const realAnc = fs.realpathSync(cur);
      return isSubPath(realRoot, realAnc);
    } catch (e) {
      const code = (e as {code?: string})?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return false;
      }
      const next = path.dirname(cur);
      if (next === cur) return false;
      cur = next;
    }
  }
}

function isRegularFile(absPath: string): boolean {
  try {
    return fs.statSync(absPath).isFile();
  } catch {
    return false;
  }
}

function isFilesystemRoot(dir: string): boolean {
  const norm = path.resolve(dir);
  return path.dirname(norm) === norm;
}

/** Returns true if `dir` is `/` or an immediate child of `/` (e.g. `/tmp`, `/etc`, `/home`). */
function isShallowSystemDir(dir: string): boolean {
  const norm = path.resolve(dir);
  const p = path.dirname(norm);
  return p === norm || path.dirname(p) === p;
}

function safeDecodeUriSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Checks a single directory for `package.xml` without recursing into children. */
function checkSinglePackageDir(dir: string, out: Map<string, string>): void {
  if (isFilesystemRoot(dir)) return;
  const pkgXml = path.join(dir, 'package.xml');
  if (!isRegularFile(pkgXml)) return;
  try {
    const xml = parseXml(fs.readFileSync(pkgXml, 'utf8'));
    const nameEl = childByTag(xml, 'name');
    const pkgName = nameEl?.text.trim();
    if (pkgName && !out.has(pkgName)) {
      out.set(pkgName, dir);
    }
  } catch {
    // Ignore malformed unrelated package.xml files during discovery.
  }
  const base = path.basename(dir);
  if (base && !out.has(base)) {
    out.set(base, dir);
  }
}

/** Discovers ROS packages via `package.xml` under `rootDir` up to `MAX_DISCOVERY_DEPTH` / `MAX_DISCOVERY_DIRS`. */
function discoverPackagesInDir(rootDir: string, out: Map<string, string>): void {
  const absRoot = path.resolve(rootDir);
  if (isFilesystemRoot(absRoot) || !fs.existsSync(absRoot)) return;
  let visited = 0;

  const visit = (dir: string, depth: number): void => {
    if (visited >= MAX_DISCOVERY_DIRS) return;
    visited++;
    checkSinglePackageDir(dir, out);
    if (depth >= MAX_DISCOVERY_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const ent of entries) {
      if (visited >= MAX_DISCOVERY_DIRS) return;
      if (
        !ent.isDirectory() ||
        ent.isSymbolicLink() ||
        ent.name.startsWith('.') ||
        ent.name === 'node_modules' ||
        ent.name === 'target'
      ) {
        continue;
      }
      visit(path.join(dir, ent.name), depth + 1);
    }
  };
  visit(absRoot, 0);
}

export class PackageResolver {
  private readonly urdfDir: string;
  private readonly allowOutsideRoot: boolean;
  private readonly explicitMap = new Map<string, string>();
  private readonly discoveredMap = new Map<string, string>();
  /** Explicit package roots (from `--package-root` and env vars); safe for `<root>/<pkg>` lookup. */
  private readonly explicitRoots: string[] = [];
  /** Own non-system ancestor dirs (`urdfDir`, `parent1`) eligible ONLY for exact basename self-match. */
  private readonly ownAncestors: string[] = [];

  constructor(opts: PackageResolverOptions) {
    this.urdfDir = path.resolve(opts.urdfDir);
    this.allowOutsideRoot = Boolean(opts.allowOutsideRoot);

    if (opts.packageMap) {
      for (const [k, v] of Object.entries(opts.packageMap)) {
        const key = k.trim();
        if (key && v) {
          this.explicitMap.set(key, path.resolve(v));
        }
      }
    }

    const roots: string[] = [];
    for (const r of opts.packageRoots ?? []) {
      if (r) roots.push(path.resolve(r));
    }

    // Non-recursively check `urdfDir` and up to 2 non-root ancestors for `package.xml`.
    const ancDirs: string[] = [this.urdfDir];
    const parent1 = path.dirname(this.urdfDir);
    if (!isFilesystemRoot(parent1) && parent1 !== this.urdfDir) {
      ancDirs.push(parent1);
      const parent2 = path.dirname(parent1);
      if (!isFilesystemRoot(parent2) && parent2 !== parent1) {
        ancDirs.push(parent2);
      }
    }
    for (const anc of ancDirs) {
      checkSinglePackageDir(anc, this.discoveredMap);
    }
    // Only non-shallow `urdfDir` / `parent1` (e.g. `<repo>/go2_description/urdf` -> `go2_description`)
    // may self-match `path.basename(anc) === pkg` (never scanning siblings of `/tmp` or `/`).
    for (const anc of ancDirs.slice(0, 2)) {
      if (!isShallowSystemDir(anc)) {
        this.ownAncestors.push(anc);
      }
    }

    if (opts.useEnv !== false) {
      for (const envVar of ['ROS_PACKAGE_PATH', 'AMENT_PREFIX_PATH']) {
        const raw = process.env[envVar];
        if (!raw) continue;
        for (const entry of raw.split(path.delimiter)) {
          if (!entry.trim()) continue;
          const abs = path.resolve(entry.trim());
          roots.push(abs);
          // ROS 2 AMENT_PREFIX_PATH stores packages under `<prefix>/share/<pkg>`.
          const shareDir = path.join(abs, 'share');
          if (fs.existsSync(shareDir)) roots.push(shareDir);
        }
      }
    }

    const seenRoots = new Set<string>();
    for (const r of roots) {
      if (seenRoots.has(r)) continue;
      seenRoots.add(r);
      this.explicitRoots.push(r);
      discoverPackagesInDir(r, this.discoveredMap);
    }
  }

  /**
   * Resolves a URDF mesh filename (`package://pkg/rel`, `file:///...`, or relative path).
   * Throws with an actionable error on path traversal or missing package/file.
   */
  resolve(uri: string, baseDir?: string): ResolvedAsset {
    const raw = uri.trim();
    if (!raw) {
      throw new Error('empty mesh filename');
    }

    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      throw new Error(`remote mesh URL "${raw}" is not supported; download assets locally first`);
    }

    if (raw.startsWith('package://')) {
      const rest = raw.slice('package://'.length);
      const slash = rest.indexOf('/');
      if (slash <= 0 || slash === rest.length - 1) {
        throw new Error(`invalid package:// URI "${raw}" (expected package://<pkg>/<path>)`);
      }
      const pkg = rest.slice(0, slash);
      const rel = safeDecodeUriSegment(rest.slice(slash + 1));
      if (
        pkg === '.' ||
        pkg === '..' ||
        pkg.includes('..') ||
        pkg.includes('\\') ||
        pkg.includes('/') ||
        rel.includes('\0')
      ) {
        throw new Error(`invalid package name in URI "${raw}"`);
      }

      const pkgDir = this.findPackageDir(pkg);
      if (!pkgDir) {
        throw new Error(
          `cannot resolve ROS package "${pkg}" for "${raw}" (pass --package-map ${pkg}=/path/to/${pkg} or --package-root <dir>)`,
        );
      }
      const candidate = path.resolve(pkgDir, rel);
      if (!this.allowOutsideRoot && !isWithinRoot(candidate, pkgDir)) {
        throw new Error(`path traversal blocked for "${raw}" (escapes package root "${pkgDir}")`);
      }
      if (!isRegularFile(candidate)) {
        throw new Error(`missing mesh file "${candidate}" (resolved from "${raw}")`);
      }
      return {absPath: candidate, rootDir: pkgDir};
    }

    if (raw.startsWith('file://')) {
      let filePath: string;
      try {
        const u = new URL(raw);
        if (u.host && u.host !== 'localhost') {
          throw new Error(`remote file:// host "${u.host}" is not supported`);
        }
        filePath = fileURLToPath(u);
      } catch (e) {
        throw new Error(`invalid file:// URI "${raw}": ${(e as Error).message}`);
      }
      const abs = path.resolve(filePath);
      const root = baseDir ? path.resolve(baseDir) : this.urdfDir;
      if (!this.allowOutsideRoot && !isWithinRoot(abs, root) && !this.isInsideAnyAllowedRoot(abs)) {
        throw new Error(
          `file:// path "${raw}" is outside allowed roots (pass --package-root or --allow-outside-root)`,
        );
      }
      if (!isRegularFile(abs)) {
        throw new Error(`missing mesh file "${abs}" (resolved from "${raw}")`);
      }
      return {absPath: abs, rootDir: root};
    }

    // Relative (or absolute) filesystem path.
    const root = baseDir ? path.resolve(baseDir) : this.urdfDir;
    const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
    if (
      !this.allowOutsideRoot &&
      !isWithinRoot(candidate, root) &&
      !this.isInsideAnyAllowedRoot(candidate)
    ) {
      throw new Error(
        `path traversal blocked for "${raw}" (escapes "${root}"; pass --package-root if intentional)`,
      );
    }
    if (!isRegularFile(candidate)) {
      throw new Error(`missing mesh file "${candidate}" (referenced as "${raw}")`);
    }
    return {absPath: candidate, rootDir: root};
  }

  private findPackageDir(pkg: string): string | null {
    const explicit = this.explicitMap.get(pkg);
    if (explicit) return explicit;
    const discovered = this.discoveredMap.get(pkg);
    if (discovered) return discovered;
    // Check explicit `--package-root` / env roots for `<root>/<pkg>` (refusing symlinks escaping root).
    for (const root of this.explicitRoots) {
      if (path.basename(root) === pkg && fs.existsSync(root)) {
        return root;
      }
      const sub = path.join(root, pkg);
      try {
        const lstat = fs.lstatSync(sub);
        if (lstat.isSymbolicLink() && !this.allowOutsideRoot) {
          if (!isWithinRoot(sub, root)) continue;
        }
        if (fs.statSync(sub).isDirectory()) {
          return sub;
        }
      } catch {
        // Not present under this root.
      }
    }
    // Finally, allow exact self-match on `urdfDir` or its direct non-system parent (never child scans).
    for (const anc of this.ownAncestors) {
      if (path.basename(anc) === pkg && fs.existsSync(anc)) {
        return anc;
      }
    }
    return null;
  }

  private isInsideAnyAllowedRoot(absPath: string): boolean {
    if (isWithinRoot(absPath, this.urdfDir)) return true;
    for (const dir of this.explicitMap.values()) {
      if (isWithinRoot(absPath, dir)) return true;
    }
    for (const dir of this.discoveredMap.values()) {
      if (isWithinRoot(absPath, dir)) return true;
    }
    for (const dir of this.explicitRoots) {
      if (isWithinRoot(absPath, dir)) return true;
    }
    return false;
  }
}
