/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {constants} from 'node:os';
import {test} from 'node:test';

function runLauncher(childCode: string) {
  const result = spawnSync(
    process.execPath,
    ['bin/three-live-cli.js', '-e', childCode],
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
