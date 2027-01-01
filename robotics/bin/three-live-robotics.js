#!/usr/bin/env node
// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * @fileoverview Zero-install Node/npx launcher for `three-live-robotics`.
 *
 * Locates a locally compiled `three-live-robotics` binary (`target/release`
 * or `target/debug`) or downloads the matching platform binary from GitHub
 * Releases into `~/.cache/three-live/v<version>/` on first invocation.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const {spawnSync} = require('child_process');

const DOWNLOAD_TIMEOUT_MS = 60_000;

const pkg = (() => {
  for (const rel of ['../package.json', '../../package.json']) {
    const p = path.resolve(__dirname, rel);
    if (fs.existsSync(p)) return require(p);
  }
  return {version: '0.0.0'};
})();

function isAllowedDownloadHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'github.com' || host.endsWith('.githubusercontent.com');
}

function resolvePlatformInfo(platform = process.platform, arch = process.arch) {
  let osTag;
  let archTag;
  let ext = '';
  if (platform === 'darwin') {
    osTag = 'macos';
    if (arch === 'arm64' || arch === 'x64') {
      archTag = arch === 'arm64' ? 'arm64' : 'x86_64';
    } else {
      throw new Error(`Unsupported macOS architecture for three-live-robotics: ${arch}`);
    }
  } else if (platform === 'linux') {
    osTag = 'linux';
    if (arch === 'arm64' || arch === 'x64') {
      archTag = arch === 'arm64' ? 'aarch64' : 'x86_64';
    } else {
      throw new Error(`Unsupported Linux architecture for three-live-robotics: ${arch}`);
    }
  } else if (platform === 'win32') {
    osTag = 'windows';
    ext = '.exe';
    if (arch === 'x64' || arch === 'arm64') {
      // GitHub Releases publishes windows-x86_64.exe, which also runs on Windows ARM64.
      archTag = 'x86_64';
    } else {
      throw new Error(`Unsupported Windows architecture for three-live-robotics: ${arch}`);
    }
  } else {
    throw new Error(`Unsupported platform for three-live-robotics: ${platform}/${arch}`);
  }

  const artifactName = `three-live-robotics-${osTag}-${archTag}${ext}`;
  const parentDir = path.resolve(__dirname, '..');
  const grandparentDir = path.resolve(__dirname, '../..');
  const cacheDir = path.join(
    os.homedir() || os.tmpdir(),
    '.cache',
    'three-live',
    `v${pkg.version}`,
  );
  const cachedBin = path.join(cacheDir, artifactName);
  const localRoots = [];
  if (process.env.THREE_LIVE_ROBOTICS_SKIP_LOCAL !== '1') {
    localRoots.push(parentDir);
    if (fs.existsSync(path.join(grandparentDir, 'Cargo.toml'))) {
      localRoots.push(grandparentDir);
    }
  }
  const localCandidates = [];
  for (const root of localRoots) {
    localCandidates.push(
      path.join(root, 'target', 'release', `three-live-robotics${ext}`),
      path.join(root, 'target', 'debug', `three-live-robotics${ext}`),
    );
  }
  const candidatePaths = [
    process.env.THREE_LIVE_ROBOTICS_BIN || '',
    ...localCandidates,
    cachedBin,
  ].filter(Boolean);
  const releaseUrl = `https://github.com/google/three-live/releases/download/v${pkg.version}/${artifactName}`;
  const latestReleaseUrl = `https://github.com/google/three-live/releases/latest/download/${artifactName}`;
  return {
    version: pkg.version,
    platform,
    arch,
    artifactName,
    releaseUrl,
    latestReleaseUrl,
    cachedBin,
    localCandidates,
    candidatePaths,
  };
}

function isRegularFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch (_) {
    return false;
  }
}

function findExistingBinary(info) {
  const envBin = process.env.THREE_LIVE_ROBOTICS_BIN;
  if (envBin) {
    if (!isRegularFile(envBin)) {
      throw new Error(
        `THREE_LIVE_ROBOTICS_BIN points to a missing or non-regular file: ${envBin}`,
      );
    }
    return envBin;
  }
  const localSet = new Set(info.localCandidates || []);
  let newestLocal = null;
  let newestMtime = -1;
  for (const candidate of info.candidatePaths) {
    if (!isRegularFile(candidate)) continue;
    if (localSet.has(candidate)) {
      try {
        const mtime = fs.statSync(candidate).mtimeMs;
        if (mtime > newestMtime) {
          newestMtime = mtime;
          newestLocal = candidate;
        }
      } catch (_) {
        if (!newestLocal) newestLocal = candidate;
      }
    } else if (!newestLocal) {
      return candidate;
    }
  }
  return newestLocal;
}

function unlinkQuietly(p) {
  try {
    fs.unlinkSync(p);
  } catch (_) {}
}

function downloadFile(url, destPath, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (e) {
      reject(e);
      return;
    }
    if (parsed.protocol !== 'https:') {
      reject(new Error(`Refusing non-HTTPS download URL: ${url}`));
      return;
    }
    if (!isAllowedDownloadHost(parsed.hostname)) {
      reject(new Error(`Refusing download from untrusted host: ${parsed.hostname}`));
      return;
    }

    let settled = false;
    const fail = (err, tmpPath) => {
      if (settled) return;
      settled = true;
      if (tmpPath) unlinkQuietly(tmpPath);
      reject(err);
    };

    const req = https.get(
      url,
      {headers: {'User-Agent': 'three-live-robotics'}},
      (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume();
          if (redirectsLeft <= 0) {
            fail(new Error('Too many HTTP redirects downloading three-live-robotics'));
            return;
          }
          const nextUrl = new URL(res.headers.location, url).toString();
          downloadFile(nextUrl, destPath, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          const err = new Error(`HTTP ${res.statusCode} for ${url}`);
          err.statusCode = res.statusCode;
          fail(err);
          return;
        }

        const expectedLenHeader = res.headers['content-length'];
        const expectedLen =
          expectedLenHeader !== undefined && /^\d+$/.test(String(expectedLenHeader))
            ? Number(expectedLenHeader)
            : null;
        if (expectedLen !== null && expectedLen === 0) {
          res.resume();
          fail(new Error(`Empty response body for ${url}`));
          return;
        }

        fs.mkdirSync(path.dirname(destPath), {recursive: true});
        const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
        const file = fs.createWriteStream(tmpPath, {mode: 0o755});
        let bytesReceived = 0;

        res.on('data', (chunk) => {
          bytesReceived += chunk.length;
        });
        res.on('aborted', () => {
          file.destroy();
          fail(new Error(`Download aborted before completion: ${url}`), tmpPath);
        });
        res.on('error', (err) => {
          file.destroy();
          fail(err, tmpPath);
        });
        file.on('error', (err) => {
          res.destroy();
          fail(err, tmpPath);
        });

        res.pipe(file);
        file.on('finish', () => {
          file.close((closeErr) => {
            if (settled) {
              unlinkQuietly(tmpPath);
              return;
            }
            if (closeErr) {
              fail(closeErr, tmpPath);
              return;
            }
            if (!res.complete) {
              fail(new Error(`Truncated download response for ${url}`), tmpPath);
              return;
            }
            if (bytesReceived === 0 || (expectedLen !== null && bytesReceived !== expectedLen)) {
              fail(
                new Error(
                  `Incomplete download for ${url} (received ${bytesReceived} bytes, expected ${expectedLen})`,
                ),
                tmpPath,
              );
              return;
            }
            if (process.platform !== 'win32') {
              try {
                fs.chmodSync(tmpPath, 0o755);
              } catch (_) {}
            }
            try {
              fs.renameSync(tmpPath, destPath);
            } catch (renameErr) {
              unlinkQuietly(tmpPath);
              // On Windows, concurrent first-run invocations racing to populate destPath can fail
              // renameSync with EPERM/EEXIST/EBUSY after another process already placed destPath.
              if (process.platform === 'win32' && isRegularFile(destPath)) {
                settled = true;
                resolve(destPath);
                return;
              }
              fail(renameErr);
              return;
            }
            settled = true;
            resolve(destPath);
          });
        });
      },
    );

    req.setTimeout(DOWNLOAD_TIMEOUT_MS, () => {
      req.destroy(new Error(`Timed out downloading ${url}`));
    });
    req.on('error', (err) => fail(err));
  });
}

async function main() {
  const args = process.argv.slice(2);
  let info;
  try {
    info = resolvePlatformInfo();
  } catch (err) {
    process.stderr.write(`[three-live-robotics] ${err.message}\n`);
    process.exit(1);
  }

  let binPath;
  try {
    binPath = findExistingBinary(info);
  } catch (err) {
    process.stderr.write(`[three-live-robotics] ${err.message}\n`);
    process.exit(1);
  }

  if (args.includes('--locate-only')) {
    process.stdout.write(
      JSON.stringify({...info, resolvedBinary: binPath}, null, 2) + '\n',
    );
    return;
  }

  if (!binPath) {
    try {
      binPath = await downloadFile(info.releaseUrl, info.cachedBin);
    } catch (err) {
      if (err && err.statusCode === 404 && info.latestReleaseUrl) {
        try {
          binPath = await downloadFile(info.latestReleaseUrl, info.cachedBin);
        } catch (fallbackErr) {
          process.stderr.write(
            `[three-live-robotics] Prebuilt binary not found locally and could not be downloaded (${fallbackErr.message}).\n` +
              `Build locally with: cargo build --locked --release -p three-live-robotics-cli --bin three-live-robotics\n`,
          );
          process.exit(1);
        }
      } else {
        process.stderr.write(
          `[three-live-robotics] Prebuilt binary not found locally and could not be downloaded (${err.message}).\n` +
            `Build locally with: cargo build --locked --release -p three-live-robotics-cli --bin three-live-robotics\n`,
        );
        process.exit(1);
      }
    }
  }

  const result = spawnSync(binPath, args, {stdio: 'inherit'});
  if (result.error) {
    process.stderr.write(
      `[three-live-robotics] Failed to spawn ${binPath}: ${result.error.message}\n`,
    );
    process.exit(1);
  }
  if (result.signal) {
    const signalNumber = os.constants.signals[result.signal];
    process.stderr.write(
      `[three-live-robotics] CLI terminated by ${result.signal}.\n`,
    );
    process.exit(signalNumber === undefined ? 1 : 128 + signalNumber);
  }
  process.exit(result.status ?? 1);
}

if (require.main === module) {
  main();
}

module.exports = {resolvePlatformInfo, findExistingBinary, isAllowedDownloadHost};
