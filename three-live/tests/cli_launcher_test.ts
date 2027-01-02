/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import https from 'node:https';
import {constants, tmpdir} from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import {test} from 'node:test';

function findRepoRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'bin', 'three-live-cli.js'))
    ) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

const LAUNCHER_PATH = path.join(findRepoRoot(), 'bin', 'three-live-cli.js');

function runLauncher(childCode: string) {
  const result = spawnSync(
    process.execPath,
    [LAUNCHER_PATH, '-e', childCode],
    {
      encoding: 'utf8',
      env: {...process.env, THREE_LIVE_CLI_BIN: process.execPath},
      timeout: 10_000,
    },
  );
  assert.ifError(result.error);
  return result;
}

test('CLI launcher preserves normal child exit codes', () => {
  for (const code of [0, 7]) {
    assert.equal(runLauncher(`process.exit(${code})`).status, code);
  }
});

// Windows reports this termination as an ordinary nonzero child exit code.
test('CLI launcher reports a child terminated by SIGTERM', {
  skip: process.platform === 'win32',
}, () => {
  const result = runLauncher('process.kill(process.pid, "SIGTERM")');
  assert.equal(result.status, 128 + constants.signals.SIGTERM);
  assert.match(result.stderr, /CLI terminated by SIGTERM/);
});

test('CLI launcher refuses to launch itself', () => {
  const result = spawnSync(process.execPath, [LAUNCHER_PATH, '--version'], {
    encoding: 'utf8',
    env: {...process.env, THREE_LIVE_CLI_BIN: LAUNCHER_PATH},
    timeout: 10_000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /is this launcher/);
});

test('CLI launcher downloads appear whole or not at all', async (t) => {
  const folder = fs.mkdtempSync(path.join(tmpdir(), 'cli-launcher-'));
  t.after(() => fs.rmSync(folder, {recursive: true, force: true}));
  const dest = path.join(folder, 'three-live-cli');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {downloadFile} = require(LAUNCHER_PATH);
  const responses: PassThrough[] = [];
  t.mock.method(https, 'get', (_url: unknown, _options: unknown, reply: (res: unknown) => void) => {
    const response = Object.assign(new PassThrough(), {statusCode: 200, headers: {}});
    responses.push(response);
    reply(response);
    return new EventEmitter();
  });

  const cut = downloadFile('https://example.com/cli', dest);
  responses[0].write('half');
  responses[0].destroy(new Error('connection lost'));
  await assert.rejects(cut, /connection lost/);
  assert.deepEqual(fs.readdirSync(folder), []);

  const whole = downloadFile('https://example.com/cli', dest);
  responses[1].write('half');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fs.existsSync(dest), false);
  responses[1].end(' and half');
  assert.equal(await whole, dest);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'half and half');
  assert.deepEqual(fs.readdirSync(folder), ['three-live-cli']);
});

const ROBOTICS_LAUNCHER_PATH = path.join(
  findRepoRoot(),
  'robotics',
  'bin',
  'three-live-robotics.js',
);

function runRoboticsLauncher(childCode: string) {
  const result = spawnSync(
    process.execPath,
    [ROBOTICS_LAUNCHER_PATH, '-e', childCode],
    {
      encoding: 'utf8',
      env: {...process.env, THREE_LIVE_ROBOTICS_BIN: process.execPath},
      timeout: 10_000,
    },
  );
  assert.ifError(result.error);
  return result;
}

test('Robotics CLI launcher resolves release artifacts and enforces download host allowlist', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require(ROBOTICS_LAUNCHER_PATH);
  assert.equal(
    mod.resolvePlatformInfo('linux', 'x64').artifactName,
    'three-live-robotics-linux-x86_64',
  );
  assert.equal(
    mod.resolvePlatformInfo('linux', 'arm64').artifactName,
    'three-live-robotics-linux-aarch64',
  );
  assert.equal(
    mod.resolvePlatformInfo('darwin', 'x64').artifactName,
    'three-live-robotics-macos-x86_64',
  );
  assert.equal(
    mod.resolvePlatformInfo('darwin', 'arm64').artifactName,
    'three-live-robotics-macos-arm64',
  );
  assert.equal(
    mod.resolvePlatformInfo('win32', 'x64').artifactName,
    'three-live-robotics-windows-x86_64.exe',
  );
  assert.equal(
    mod.resolvePlatformInfo('win32', 'arm64').artifactName,
    'three-live-robotics-windows-x86_64.exe',
  );
  assert.throws(() => mod.resolvePlatformInfo('freebsd', 'x64'), /Unsupported platform/);
  assert.throws(() => mod.resolvePlatformInfo('linux', 'ia32'), /Unsupported Linux architecture/);

  assert.equal(mod.isAllowedDownloadHost('github.com'), true);
  assert.equal(mod.isAllowedDownloadHost('objects.githubusercontent.com'), true);
  assert.equal(mod.isAllowedDownloadHost('evil-github.com'), false);
  assert.equal(mod.isAllowedDownloadHost('example.com'), false);
});

test('Robotics CLI launcher fails fast on invalid THREE_LIVE_ROBOTICS_BIN and propagates exit codes', () => {
  const bad = spawnSync(
    process.execPath,
    [ROBOTICS_LAUNCHER_PATH, '--locate-only'],
    {
      encoding: 'utf8',
      env: {...process.env, THREE_LIVE_ROBOTICS_BIN: '/nonexistent/three-live-robotics-missing'},
      timeout: 10_000,
    },
  );
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /missing or non-regular file/);

  for (const code of [0, 5]) {
    assert.equal(runRoboticsLauncher(`process.exit(${code})`).status, code);
  }
});

test('Robotics CLI launcher reports a child terminated by SIGTERM', {
  skip: process.platform === 'win32',
}, () => {
  const result = runRoboticsLauncher('process.kill(process.pid, "SIGTERM")');
  assert.equal(result.status, 128 + constants.signals.SIGTERM);
  assert.match(result.stderr, /CLI terminated by SIGTERM/);
});
