#!/usr/bin/env node
/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * @fileoverview External-consumer smoke test for the `three-live` npm package.
 *
 * Installs either a local `npm pack` tarball (`--tarball=<path>`) or a published
 * version (`--version=<ver>`) into an isolated temporary directory with a clean
 * HOME/NPM_CONFIG_CACHE and stripped GitHub tokens, then verifies:
 *   1. Every file and type declaration referenced in `package.json` `exports` exists.
 *   2. Key public subpath exports type-check (`tsc --noEmit`) and bundle (`esbuild`).
 *   3. `three-live-cli` validates, converts to `.glb` and `.usdz`, and responds to
 *      an MCP stdio JSON-RPC `initialize` -> `tools/list` -> `three_live_validate`
 *      round-trip.
 */

import {execFileSync, spawn} from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SUBPATHS = [
  'three-live',
  'three-live/sandbox',
  'three-live/r3f',
  'three-live/kits/mechanical',
  'three-live/viewer',
  'three-live/viewer/bundler',
  'three-live/assets',
  'three-live/edits',
  'three-live/xr',
  'three-live/sim',
  'three-live/robotics',
];

const SAMPLE_SCENE = [
  'const box = new THREE.Mesh(',
  '  new THREE.BoxGeometry(1, 1, 1),',
  '  new THREE.MeshStandardMaterial({ color: 0x3b82f6 })',
  ');',
  'box.name = "cube";',
  'box.position.y = 0.5;',
  'scene.add(box);',
  'scene.add(new THREE.AmbientLight(0xffffff, 0.7));',
  'camera.position.set(2.5, 2.0, 2.5);',
  'camera.lookAt(0, 0.5, 0);',
].join('\n');

function parseArgs(argv) {
  let tarball = null;
  let version = null;
  let skipCli = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--tarball=')) {
      tarball = path.resolve(arg.slice('--tarball='.length));
    } else if (arg === '--tarball' && i + 1 < argv.length) {
      tarball = path.resolve(argv[++i]);
    } else if (arg.startsWith('--version=')) {
      version = arg.slice('--version='.length);
    } else if (arg === '--version' && i + 1 < argv.length) {
      version = argv[++i];
    } else if (arg === '--skip-cli') {
      skipCli = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/verify-npm-consumer.mjs (--tarball=<path> | --version=<ver>) [--skip-cli]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (tarball && version) {
    throw new Error('Pass either --tarball or --version, not both.');
  }
  if (!tarball && !version) {
    version = 'latest';
  }
  return {tarball, version, skipCli};
}

function collectExportTargets(node, out) {
  if (typeof node === 'string') {
    out.push(node);
    return;
  }
  if (node && typeof node === 'object') {
    for (const val of Object.values(node)) {
      collectExportTargets(val, out);
    }
  }
}

function verifyExportsExist(pkgDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const targets = [];
  collectExportTargets(pkg.exports, targets);
  const missing = [];
  for (const rel of new Set(targets)) {
    if (rel.includes('*')) continue;
    const full = path.join(pkgDir, rel);
    if (!fs.existsSync(full)) {
      missing.push(rel);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing files referenced in package.json exports:\n  - ${missing.join('\n  - ')}`);
  }
  console.log(`[ok] Verified ${new Set(targets).size} package.json export targets exist on disk.`);
}

function verifyDtsRelativeImports(pkgDir) {
  const distDir = path.join(pkgDir, 'dist');
  const broken = [];
  let checkedFiles = 0;
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (/\.d\.[cm]?ts$/.test(ent.name)) {
        checkedFiles++;
        const src = fs.readFileSync(full, 'utf8');
        const re = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g;
        let m;
        while ((m = re.exec(src))) {
          const spec = m[1];
          if (!spec.startsWith('.')) continue;
          const base = path.resolve(path.dirname(full), spec);
          const inside = base === pkgDir || base.startsWith(pkgDir + path.sep);
          const candidates = [
            base,
            `${base}.d.ts`,
            `${base}.d.mts`,
            `${base}.d.cts`,
            base.replace(/\.js$/, '.d.ts'),
            base.replace(/\.mjs$/, '.d.mts'),
            base.replace(/\.cjs$/, '.d.cts'),
            path.join(base, 'index.d.ts'),
          ];
          if (!inside || !candidates.some((c) => fs.existsSync(c))) {
            broken.push(`${path.relative(pkgDir, full)} -> ${spec}`);
          }
        }
      }
    }
  }
  walk(distDir);
  if (broken.length > 0) {
    throw new Error(
      `Broken relative imports in published .d.ts files (${broken.length}):\n  - ${broken.slice(0, 30).join('\n  - ')}`,
    );
  }
  console.log(`[ok] Verified ${checkedFiles} published .d.ts files have zero broken relative imports.`);
}

async function verifyMcpRoundTrip(cliBin, cwd, env) {
  const requests = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: {name: 'three-live-consumer-smoke', version: '0.0.1'},
      },
    },
    {jsonrpc: '2.0', method: 'notifications/initialized'},
    {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}},
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {name: 'three_live_validate', arguments: {code: SAMPLE_SCENE}},
    },
  ];

  await new Promise((resolve, reject) => {
    const child = spawn(cliBin, ['mcp'], {cwd, env, stdio: ['pipe', 'pipe', 'pipe']});
    const responses = new Map();
    let stdoutBuf = '';
    let stderrBuf = '';
    let settled = false;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve();
    };

    const timer = setTimeout(() => {
      finish(
        new Error(
          `MCP stdio smoke test timed out after 30s (got ids: ${[...responses.keys()].join(', ')}).\nstderr: ${stderrBuf}`,
        ),
      );
    }, 30_000);

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });
    child.on('error', (err) => finish(err));
    child.on('exit', (code) => {
      if (!settled && responses.size < 3) {
        finish(
          new Error(
            `MCP server exited early (code=${code}) after ${responses.size}/3 responses.\nstderr: ${stderrBuf}`,
          ),
        );
      }
    });

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let nl;
      while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg && typeof msg.id !== 'undefined') {
            responses.set(msg.id, msg);
          }
        } catch (err) {
          finish(new Error(`Invalid JSON from MCP server: ${line}\n${err}`));
          return;
        }
      }
      if (responses.has(1) && responses.has(2) && responses.has(3)) {
        try {
          const r1 = responses.get(1);
          if (!r1.result?.capabilities?.tools) {
            throw new Error(`MCP initialize missing tools capability: ${JSON.stringify(r1)}`);
          }
          const r2 = responses.get(2);
          const toolNames = (r2.result?.tools ?? []).map((t) => t.name);
          if (!toolNames.includes('three_live_validate')) {
            throw new Error(`MCP tools/list missing three_live_validate: ${toolNames.join(', ')}`);
          }
          const r3 = responses.get(3);
          if (r3.result?.isError) {
            throw new Error(`MCP three_live_validate returned error: ${JSON.stringify(r3)}`);
          }
          const textBlock = (r3.result?.content ?? []).find((b) => typeof b.text === 'string');
          const parsed = JSON.parse(textBlock?.text ?? '{}');
          if (parsed.valid !== true || parsed.summary?.meshCount !== 1) {
            throw new Error(`Unexpected MCP validate payload: ${JSON.stringify(parsed)}`);
          }
          console.log(
            `[ok] MCP stdio round-trip passed (${toolNames.length} tools; three_live_validate valid=true, meshCount=1).`,
          );
          finish();
        } catch (err) {
          finish(err);
        }
      }
    });

    child.stdin.write(requests.map((r) => JSON.stringify(r)).join('\n') + '\n');
    child.stdin.end();
  });
}

async function main() {
  const {tarball, version, skipCli} = parseArgs(process.argv.slice(2));
  if (tarball && !fs.existsSync(tarball)) {
    throw new Error(`Tarball does not exist: ${tarball}`);
  }
  const spec = tarball ?? `three-live@${version}`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'three-live-npm-consumer-'));
  try {
    const tmpHome = path.join(tmpDir, 'home');
    const tmpCache = path.join(tmpDir, 'npm-cache');
    fs.mkdirSync(tmpHome, {recursive: true});
    fs.mkdirSync(tmpCache, {recursive: true});

    const env = {
      ...process.env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      XDG_CACHE_HOME: path.join(tmpHome, '.cache'),
      NPM_CONFIG_CACHE: tmpCache,
    };
    delete env.GITHUB_TOKEN;
    delete env.GH_TOKEN;
    delete env.THREE_LIVE_CLI_BIN;
    delete env.THREE_LIVE_ROBOTICS_BIN;
    delete env.THREE_LIVE_ROBOTICS_SKIP_LOCAL;

    fs.writeFileSync(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({name: 'three-live-consumer-smoke', private: true, type: 'module'}, null, 2) +
        '\n',
    );

    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    console.log(`[info] Installing ${spec} + esbuild + typescript + three + @types/three into ${tmpDir}...`);
    execFileSync(
      npmCmd,
      ['install', '--no-audit', '--no-fund', spec, 'three', '@types/three', 'esbuild', 'typescript'],
      {cwd: tmpDir, env, stdio: 'inherit'},
    );

    const pkgDir = path.join(tmpDir, 'node_modules', 'three-live');
    verifyExportsExist(pkgDir);
    verifyDtsRelativeImports(pkgDir);

    const importLines = SUBPATHS.map((s, i) => `import * as m${i} from '${s}';`);
    const typeChecks = [
      "import {ThreeLiveElement, type ThreeLiveAttributes} from 'three-live';",
      'type IsAny<T> = 0 extends 1 & T ? true : false;',
      'export const threeLiveElementNotAny: IsAny<typeof ThreeLiveElement> = false;',
      'export const sampleAttrs: ThreeLiveAttributes = {src: "model.glb"};',
      'export const elCtor: typeof ThreeLiveElement = ThreeLiveElement;',
    ];
    const refLines = `export const loaded = [${SUBPATHS.map((_, i) => `m${i}`).join(', ')}];`;
    fs.writeFileSync(
      path.join(tmpDir, 'index.ts'),
      [...importLines, ...typeChecks, refLines, ''].join('\n'),
    );
    fs.writeFileSync(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'bundler',
            strict: false,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ['index.ts'],
        },
        null,
        2,
      ) + '\n',
    );

    const binExt = process.platform === 'win32' ? '.cmd' : '';
    const tscBin = path.join(tmpDir, 'node_modules', '.bin', `tsc${binExt}`);
    execFileSync(tscBin, ['--noEmit'], {cwd: tmpDir, env, stdio: 'inherit'});
    console.log(`[ok] tsc --noEmit passed across ${SUBPATHS.length} subpath imports.`);

    // Also type-check with skipLibCheck disabled, failing only on diagnostics
    // inside `node_modules/three-live/` (ignoring unrelated third-party @types).
    try {
      execFileSync(tscBin, ['--noEmit', '--skipLibCheck', 'false', '--pretty', 'false'], {
        cwd: tmpDir,
        env,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (err) {
      const out = `${err.stdout ?? ''}\n${err.stderr ?? ''}`;
      const ownErrors = out
        .split('\n')
        .filter((l) => /node_modules[\\/]three-live[\\/].*error TS\d+:/.test(l));
      if (ownErrors.length > 0) {
        throw new Error(
          `tsc --skipLibCheck false reported ${ownErrors.length} error(s) in three-live .d.ts:\n${ownErrors.slice(0, 40).join('\n')}`,
        );
      }
    }
    console.log('[ok] tsc --noEmit --skipLibCheck false passed with zero errors in three-live declarations.');

    const esbuildBin = path.join(tmpDir, 'node_modules', '.bin', `esbuild${binExt}`);
    execFileSync(
      esbuildBin,
      [
        'index.ts',
        '--bundle',
        '--format=esm',
        '--platform=browser',
        '--external:react',
        '--external:react/jsx-runtime',
        '--external:@react-three/fiber',
        '--outfile=bundle.mjs',
      ],
      {cwd: tmpDir, env, stdio: 'inherit'},
    );
    const bundleBytes = fs.statSync(path.join(tmpDir, 'bundle.mjs')).size;
    console.log(`[ok] esbuild bundled ${SUBPATHS.length} subpath imports (${bundleBytes} bytes).`);

    if (!skipCli) {
      const launcher = path.join(pkgDir, 'dist', 'three-live-cli.js');
      execFileSync(process.execPath, [launcher, '--help'], {cwd: tmpDir, env, stdio: 'pipe'});
      const locateJson = JSON.parse(
        execFileSync(process.execPath, [launcher, '--locate-only'], {
          cwd: tmpDir,
          env,
          encoding: 'utf8',
        }),
      );
      const cliBin = locateJson.resolvedBinary;
      if (!cliBin || !fs.existsSync(cliBin)) {
        throw new Error(`CLI launcher did not resolve a valid binary: ${JSON.stringify(locateJson)}`);
      }
      console.log(`[ok] CLI launcher resolved ${cliBin}.`);

      const roboticsLauncher = path.join(pkgDir, 'dist', 'three-live-robotics-bin.js');
      if (!fs.existsSync(roboticsLauncher)) {
        throw new Error(`Missing packaged robotics CLI launcher: ${roboticsLauncher}`);
      }
      const roboticsLocate = JSON.parse(
        execFileSync(process.execPath, [roboticsLauncher, '--locate-only'], {
          cwd: tmpDir,
          env,
          encoding: 'utf8',
        }),
      );
      if (
        !roboticsLocate.artifactName?.startsWith('three-live-robotics-') ||
        !roboticsLocate.releaseUrl?.includes(roboticsLocate.artifactName)
      ) {
        throw new Error(`Invalid robotics launcher locate payload: ${JSON.stringify(roboticsLocate)}`);
      }
      console.log(`[ok] Robotics CLI launcher metadata verified (${roboticsLocate.artifactName}).`);

      const scenePath = path.join(tmpDir, 'scene.js');
      fs.writeFileSync(scenePath, SAMPLE_SCENE + '\n');

      const valJson = JSON.parse(
        execFileSync(cliBin, ['validate', '--json', scenePath], {
          cwd: tmpDir,
          env,
          encoding: 'utf8',
        }),
      );
      if (valJson.valid !== true || valJson.summary?.meshCount !== 1) {
        throw new Error(`three-live-cli validate failed: ${JSON.stringify(valJson)}`);
      }
      console.log('[ok] three-live-cli validate --json passed.');

      const glbPath = path.join(tmpDir, 'out.glb');
      const usdzPath = path.join(tmpDir, 'out.usdz');
      execFileSync(cliBin, ['convert', scenePath, '-o', glbPath], {cwd: tmpDir, env, stdio: 'pipe'});
      execFileSync(cliBin, ['convert', scenePath, '-o', usdzPath], {cwd: tmpDir, env, stdio: 'pipe'});
      const glbHdr = fs.readFileSync(glbPath).subarray(0, 4).toString('ascii');
      const usdzHdr = fs.readFileSync(usdzPath).subarray(0, 2).toString('ascii');
      if (glbHdr !== 'glTF') {
        throw new Error(`Invalid GLB header: ${JSON.stringify(glbHdr)}`);
      }
      if (usdzHdr !== 'PK') {
        throw new Error(`Invalid USDZ header: ${JSON.stringify(usdzHdr)}`);
      }
      console.log(
        `[ok] three-live-cli convert produced valid GLB (${fs.statSync(glbPath).size} B) and USDZ (${fs.statSync(usdzPath).size} B).`,
      );

      await verifyMcpRoundTrip(cliBin, tmpDir, env);
    }

    console.log(`\n[PASS] External npm consumer verification succeeded for ${spec}.`);
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

main().catch((err) => {
  console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
