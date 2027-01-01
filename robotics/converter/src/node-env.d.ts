// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0

// Minimal ambient declarations for Node built-ins used by `three-live-urdf`, so
// `tsc` builds cleanly without adding `@types/node` to the monorepo devDependencies.

declare module 'node:fs' {
  export interface Dirent {
    name: string;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }
  export interface Stats {
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
    size: number;
  }
  export function existsSync(p: string): boolean;
  export function lstatSync(p: string): Stats;
  export function mkdirSync(p: string, opts?: {recursive?: boolean}): void;
  export function readdirSync(p: string, opts: {withFileTypes: true}): Dirent[];
  export function readFileSync(p: string): Uint8Array;
  export function readFileSync(p: string, encoding: 'utf8'): string;
  export function realpathSync(p: string): string;
  export function statSync(p: string): Stats;
  export function writeFileSync(p: string, data: Uint8Array | string): void;
}

declare module 'node:path' {
  export const delimiter: string;
  export const sep: string;
  export function basename(p: string): string;
  export function dirname(p: string): string;
  export function extname(p: string): string;
  export function isAbsolute(p: string): boolean;
  export function join(...paths: string[]): string;
  export function relative(from: string, to: string): string;
  export function resolve(...paths: string[]): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string;
}

declare module 'node:crypto' {
  export interface Hash {
    update(data: Uint8Array | string): Hash;
    digest(encoding: 'hex'): string;
  }
  export function createHash(algorithm: string): Hash;
}

declare const process: {
  readonly argv: string[];
  readonly env: Record<string, string | undefined>;
  exitCode?: number;
  readonly stdout: {write(s: string): void};
  readonly stderr: {write(s: string): void};
};
