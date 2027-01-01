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

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {createStudioMcpHandler, MCP_TOOLS, normalizeBridgeUrl, runStdioMcpServer} from './mcp.mjs';
import {
  classifyEditTier,
  createBridgeServer,
  decompressMeshoptGlb,
  inspectGlbMetadata,
  renderPatchSnippet,
  resolveRunner,
  safeResolve,
} from './server.mjs';

function makeMinimalGlb(gltfObj) {
  let json = Buffer.from(JSON.stringify(gltfObj), 'utf8');
  const pad = (4 - (json.length % 4)) % 4;
  if (pad) json = Buffer.concat([json, Buffer.alloc(pad, 0x20)]);
  const total = 12 + 8 + json.length;
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0); // glTF
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  header.writeUInt32LE(json.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16); // JSON
  return Buffer.concat([header, json]);
}

async function startServer(opts) {
  const bridge = createBridgeServer(opts);
  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  const {port} = bridge.server.address();
  return {
    bridge,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => {
      bridge.server.closeAllConnections?.();
      return new Promise((resolve) => bridge.server.close(resolve));
    },
  };
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'studio-bridge-test-'));
}

test('safeResolve blocks traversal and symlink escapes', () => {
  const root = makeTempDir();
  const outside = makeTempDir();
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'escape.txt'));
  try {
    assert.throws(() => safeResolve(root, '../secret.txt'));
    assert.throws(() => safeResolve(root, 'a/../../secret.txt'));
    assert.throws(() => safeResolve(root, 'escape.txt'));
    assert.throws(() => safeResolve(root, 'foo\0bar'));
    assert.equal(safeResolve(root, 'references/a.pdf'), path.join(fs.realpathSync(root), 'references', 'a.pdf'));
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
    fs.rmSync(outside, {recursive: true, force: true});
  }
});

test('inspectGlbMetadata extracts meshes, triangles, solar, and bookmarks', () => {
  const dir = makeTempDir();
  const glbPath = path.join(dir, 'sample.glb');
  fs.writeFileSync(
    glbPath,
    makeMinimalGlb({
      asset: {version: '2.0'},
      scene: 0,
      scenes: [
        {
          extras: {
            bookmarks: [{name: 'Entry'}, {name: 'Top'}],
            xr: {solar: {latitude: 37.8, longitude: -122.25, timeOfDay: 10.5}},
          },
        },
      ],
      accessors: [{count: 12}],
      meshes: [{primitives: [{attributes: {POSITION: 0}}]}],
    }),
  );
  try {
    const meta = inspectGlbMetadata(glbPath);
    assert.equal(meta.meshCount, 1);
    assert.equal(meta.triCount, 4);
    assert.equal(meta.hasSolar, true);
    assert.equal(meta.solar.latitude, 37.8);
    assert.equal(meta.hasBookmarks, true);
    assert.deepEqual(meta.bookmarkNames, ['Entry', 'Top']);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('health, project, file upload, edit POST+GET SSE split, checks, exports, and restore', async () => {
  const projectDir = makeTempDir();
  const staticDir = makeTempDir();
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Studio</title>');
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '// v1\nconst color = 0x111111;\n');
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0', extras: {v: 1}}}));
  fs.writeFileSync(path.join(projectDir, 'alt.glb'), makeMinimalGlb({asset: {version: '2.0', extras: {alt: true}}}));

  const agentCmd = `node -e "const fs=require('fs'); console.log('agent saw:', process.env.STUDIO_PROMPT); const c=fs.readFileSync('scene.js','utf8'); fs.writeFileSync('scene.js', c.replace('0x111111','0xff0000'));"`;
  const buildCmd = `node -e "const fs=require('fs'); const src=fs.readFileSync('scene.js','utf8'); const j=Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{red:src.includes('0xff0000')}}})); const pad=(4-j.length%4)%4; const jb=pad?Buffer.concat([j,Buffer.alloc(pad,0x20)]):j; const h=Buffer.alloc(20); h.writeUInt32LE(0x46546c67,0); h.writeUInt32LE(2,4); h.writeUInt32LE(20+jb.length,8); h.writeUInt32LE(jb.length,12); h.writeUInt32LE(0x4e4f534a,16); fs.writeFileSync('model.glb', Buffer.concat([h,jb]));"`;
  const checkCmd = `node -e "console.log(JSON.stringify({summary:'0 FAIL · 2 checks', passed:2, failed:0, items:[{name:'Manifold',status:'PASS'},{name:'Bounds',status:'PASS'}]}))"`;

  const srv = await startServer({
    projectDir,
    serveStatic: staticDir,
    title: 'Test Model',
    subtitle: 'v1',
    runner: 'custom',
    agentCmd,
    agentLabel: 'Stub Agent',
    buildCmd,
    checkCmd,
    exports: [{label: 'Blender/DCC GLB', path: 'alt.glb'}],
    corsOrigin: '*',
  });

  try {
    // 1. Static index + CORS
    const idxRes = await fetch(srv.baseUrl + '/');
    assert.equal(idxRes.status, 200);
    assert.match(await idxRes.text(), /Studio/);
    assert.equal(idxRes.headers.get('access-control-allow-origin'), '*');

    // 2. GET /health
    const health = await (await fetch(srv.baseUrl + '/health')).json();
    assert.equal(health.ok, true);
    assert.equal(health.runner, 'custom');
    assert.equal(health.agent, 'Stub Agent');
    assert.ok(health.capabilities.includes('coding-agent'));
    assert.ok(health.capabilities.includes('checks'));

    // 3. GET /project
    const proj = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(proj.title, 'Test Model');
    assert.equal(proj.entryFile, 'scene.js');
    assert.equal(proj.modelFile, 'model.glb');
    assert.equal(proj.versions.length, 1);
    assert.equal(proj.activeVersionId, 'v1');
    assert.equal(proj.exports.length, 2);
    assert.equal(proj.exports[1].label, 'Blender/DCC GLB');

    // 4. POST /project/files (reference PDF base64)
    const upRes = await fetch(srv.baseUrl + '/project/files', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        name: 'spec.pdf',
        contentBase64: Buffer.from('%PDF-1.4\n').toString('base64'),
      }),
    });
    assert.equal(upRes.status, 200);
    const upJson = await upRes.json();
    assert.equal(upJson.uploaded[0].path, 'references/spec.pdf');
    assert.ok(upJson.project.files.some((f) => f.path === 'references/spec.pdf' && f.kind === 'reference'));

    // Path traversal blocked over HTTP (use raw socket path option so client does not normalize %2e%2e)
    const {port} = new URL(srv.baseUrl);
    const badStatus = await new Promise((resolve, reject) => {
      http.get({hostname: '127.0.0.1', port: Number(port), path: '/files/%2e%2e/etc/passwd'}, (r) => {
        r.resume();
        resolve(r.statusCode);
      }).on('error', reject);
    });
    assert.equal(badStatus, 400);

    // 5. POST /edit -> 202 + GET /edit/:id/stream (SSE)
    const editRes = await fetch(srv.baseUrl + '/edit', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        prompt: 'make it red',
        selection: [{mesh: 'Body', hitX: 0.1, hitY: 0.2, hitZ: 0.3}],
        camera: {orbit: '45deg 60deg 2m', navigation: 'orbit'},
      }),
    });
    assert.equal(editRes.status, 202);
    const {editId, streamUrl} = await editRes.json();
    assert.ok(editId.startsWith('edit_'));
    assert.equal(streamUrl, `/edit/${editId}/stream`);

    // Consume SSE stream (also verify late-subscriber replay afterwards)
    const sseText = await (await fetch(srv.baseUrl + streamUrl)).text();
    assert.match(sseText, /^event: connected/m);
    const events = sseText
      .split('\n\n')
      .filter((blk) => blk.startsWith('data: '))
      .map((blk) => JSON.parse(blk.slice('data: '.length)));
    assert.ok(events.some((e) => e.type === 'status' && e.phase === 'agent'));
    assert.ok(events.some((e) => e.type === 'log' && e.line.includes('make it red')));
    const ready = events.find((e) => e.type === 'ready');
    assert.ok(ready, 'expected ready SSE event');
    assert.equal(ready.versionId, 'v2');
    assert.equal(ready.changed, true);
    assert.equal(ready.checks.summary, '0 FAIL · 2 checks');
    // Verify AetherUX `dynamic_state.__studioSseEvent` mirror is present.
    assert.equal(JSON.parse(ready.dynamic_state.__studioSseEvent).type, 'ready');

    // Late subscriber receives full buffered replay
    const replayText = await (await fetch(srv.baseUrl + streamUrl)).text();
    assert.match(replayText, /"type":"ready"/);

    // 6. POST /versions/v1/restore
    assert.match(fs.readFileSync(path.join(projectDir, 'scene.js'), 'utf8'), /0xff0000/);
    const restoreRes = await fetch(srv.baseUrl + '/versions/v1/restore', {method: 'POST'});
    assert.equal(restoreRes.status, 200);
    const restored = await restoreRes.json();
    assert.equal(restored.versionId, 'v1');
    assert.match(fs.readFileSync(path.join(projectDir, 'scene.js'), 'utf8'), /0x111111/);
    assert.equal(restored.project.activeVersionId, 'v1');
    assert.equal(restored.project.versions.length, 2);

    // Versioned GLB download works
    const v2Model = await fetch(srv.baseUrl + '/versions/v2/model.glb?download=1');
    assert.equal(v2Model.status, 200);
    assert.match(v2Model.headers.get('content-disposition'), /v2_model\.glb/);
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
    fs.rmSync(staticDir, {recursive: true, force: true});
  }
});

test('studio.json merges camera/viewer config with GLB cameraOptions and CLI overrides', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(
    path.join(projectDir, 'model.glb'),
    makeMinimalGlb({
      asset: {version: '2.0'},
      scene: 0,
      scenes: [
        {
          extras: {
            threeLive: {
              cameraOptions: {
                cameraTarget: '1m 2m 3m',
                maxCameraOrbit: 'auto 165deg 68m',
              },
            },
          },
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(projectDir, 'studio.json'),
    JSON.stringify({
      title: 'Config Title',
      subtitle: 'Config Sub',
      camera: {orbit: '120deg 88.5deg 23.1m', fieldOfView: '38deg'},
      viewer: {shadowMaps: 'pcf', shadowIntensity: 0.88, autoplay: false},
    }),
  );
  const srv = await startServer({projectDir, cameraTarget: '3.5m 3.2m 0.5m'});
  try {
    const proj = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(proj.title, 'Config Title');
    assert.equal(proj.subtitle, 'Config Sub');
    assert.deepEqual(proj.camera, {
      orbit: '120deg 88.5deg 23.1m',
      target: '3.5m 3.2m 0.5m',
      fieldOfView: '38deg',
      maxOrbit: 'auto 165deg 68m',
    });
    assert.equal(proj.viewer.shadowMaps, 'pcf');
    assert.equal(proj.viewer.autoplay, false);
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /edit returns 409 when no runner configured', async () => {
  const projectDir = makeTempDir();
  const srv = await startServer({projectDir, runner: 'none'});
  try {
    const res = await fetch(srv.baseUrl + '/edit', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({prompt: 'hi'}),
    });
    assert.equal(res.status, 409);
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('failed agent emits error SSE event without advancing version', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '// initial\n');
  const srv = await startServer({
    projectDir,
    runner: 'custom',
    agentCmd: 'echo "boom" >&2; exit 2',
  });
  try {
    const {streamUrl} = await (
      await fetch(srv.baseUrl + '/edit', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({prompt: 'break it'}),
      })
    ).json();
    const sseText = await (await fetch(srv.baseUrl + streamUrl)).text();
    assert.match(sseText, /"type":"error"/);
    assert.match(sseText, /boom/);
    const proj = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(proj.versions.length, 1);
    assert.equal(proj.activeVersionId, 'v1');
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('classifyEditTier routes fast sub-node vs full rebuild edits', () => {
  assert.equal(classifyEditTier({prompt: 'rewrite everything', mode: 'fast'}), 'tier1');
  assert.equal(classifyEditTier({prompt: 'remove lamp', selection: [{mesh: 'Lamp'}], mode: 'full'}), 'tier2');
  assert.equal(classifyEditTier({prompt: 'anything', hasSource: false}), 'tier1');
  assert.equal(classifyEditTier({prompt: 'delete this', selection: [{mesh: 'Chair_1'}]}), 'tier1');
  assert.equal(classifyEditTier({prompt: 'make the street concrete', selection: [{mesh: 'Street'}]}), 'tier1');
  assert.equal(classifyEditTier({prompt: 'add a small potted plant'}), 'tier1');
  assert.equal(classifyEditTier({prompt: 'move the garage 2m east and resize the roof'}), 'tier2');
  assert.equal(classifyEditTier({prompt: 'rebuild entire floor plan from pdf'}), 'tier2');
});

test('renderPatchSnippet validates ops and produces valid JS blocks', () => {
  assert.throws(() => renderPatchSnippet({op: 'noop'}));
  assert.throws(() => renderPatchSnippet({op: 'remove'}));
  assert.throws(() => renderPatchSnippet({op: 'append'}));

  const rm = renderPatchSnippet({id: 'p1', op: 'remove', targets: ['Lamp_1', 'Lamp_2'], summary: 'drop lamps'});
  assert.match(rm.snippet, /studio-patch: p1 \(remove\) drop lamps/);
  assert.match(rm.snippet, /getObjectByName/);
  assert.doesNotThrow(() => new Function('THREE', 'scene', rm.snippet));

  const add = renderPatchSnippet({
    id: 'p2',
    op: 'append',
    parent: 'Table',
    transform: {translation: [1, 2, 3], scale: [2, 2, 2]},
    code: 'scene.add(new THREE.Mesh());',
  });
  assert.doesNotThrow(() => new Function('THREE', 'scene', add.snippet));

  const rep = renderPatchSnippet({
    id: 'p3',
    op: 'replace',
    target: 'Cube',
    preserveTransform: true,
    code: 'scene.add(new THREE.Mesh());',
  });
  assert.doesNotThrow(() => new Function('THREE', 'scene', rep.snippet));
});

test('POST /project/patches persists src/patches.js, composes builds, and reverts on restore', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '// base scene\nconst base = 1;\n');
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));

  // Stub three-live-cli convert script that records the composed input file and
  // embeds it in the emitted GLB JSON chunk so snapshot bytes can be verified.
  const capturedPath = path.join(projectDir, 'captured.txt');
  const cliStub = path.join(projectDir, 'fake_cli.mjs');
  fs.writeFileSync(
    cliStub,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const inFile = args[1];
const outIdx = args.indexOf('-o');
const outFile = args[outIdx + 1];
const composed = fs.readFileSync(inFile, 'utf8');
fs.writeFileSync(${JSON.stringify(capturedPath)}, composed);
const j = Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{ok:true,composed}}}));
const pad = (4 - j.length % 4) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const h = Buffer.alloc(20);
h.writeUInt32LE(0x46546c67,0); h.writeUInt32LE(2,4); h.writeUInt32LE(20+jb.length,8); h.writeUInt32LE(jb.length,12); h.writeUInt32LE(0x4e4f534a,16);
fs.writeFileSync(outFile, Buffer.concat([h, jb]));
`,
  );
  // Agent that writes a STUDIO_PATCH_OUT_FILE instead of editing scene.js directly.
  const agentCmd = `node -e "require('fs').writeFileSync(process.env.STUDIO_PATCH_OUT_FILE, JSON.stringify({op:'remove', target:'OldBox', summary:'drop old box'}));"`;

  const srv = await startServer({
    projectDir,
    entry: 'scene.js',
    model: 'model.glb',
    cliBin: cliStub,
    runner: 'custom',
    agentCmd,
    agentLabel: 'Patch Agent',
  });

  try {
    const health = await (await fetch(srv.baseUrl + '/health')).json();
    assert.ok(health.capabilities.includes('patches'));

    // 1. Direct POST /project/patches creates src/patches.js + v2 snapshot
    const pRes = await fetch(srv.baseUrl + '/project/patches', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        op: 'append',
        code: 'scene.add(new THREE.Mesh());',
        summary: 'add mesh',
      }),
    });
    assert.equal(pRes.status, 200);
    const pJson = await pRes.json();
    assert.equal(pJson.patchesFile, 'src/patches.js');
    assert.equal(pJson.versionId, 'v2');
    assert.equal(pJson.project.hasPatches, true);
    assert.match(fs.readFileSync(path.join(projectDir, 'src', 'patches.js'), 'utf8'), /add mesh/);

    // 2. Restore v1 removes src/patches.js cleanly
    const rRes = await fetch(srv.baseUrl + '/versions/v1/restore', {method: 'POST'});
    assert.equal(rRes.status, 200);
    assert.equal(fs.existsSync(path.join(projectDir, 'src', 'patches.js')), false);

    // 3. Agent writing STUDIO_PATCH_OUT_FILE emits SSE patch (autoAccept: true),
    //    persists src/patches.js, skips full recompile (buildMs === 0), and keeps
    //    glbUrl on the baseline snapshot while tracking pendingPatches for reload.
    if (fs.existsSync(capturedPath)) fs.unlinkSync(capturedPath);
    const eRes = await fetch(srv.baseUrl + '/edit', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({prompt: 'remove OldBox', mode: 'patch'}),
    });
    assert.equal(eRes.status, 202);
    const {streamUrl} = await eRes.json();
    const sseText = await (await fetch(srv.baseUrl + streamUrl)).text();
    const events = sseText
      .split('\n\n')
      .filter((b) => b.startsWith('data: '))
      .map((b) => JSON.parse(b.slice(6)));
    const patchEv = events.find((e) => e.type === 'patch');
    assert.ok(patchEv && patchEv.payload?.target === 'OldBox');
    assert.equal(patchEv.payload.autoAccept, true);
    const readyEv = events.find((e) => e.type === 'ready');
    assert.ok(readyEv);
    assert.equal(readyEv.fastPatch, true);
    assert.equal(readyEv.buildMs, 0);
    assert.equal(fs.existsSync(capturedPath), false, 'fast patch must skip full CLI recompile');
    assert.equal(readyEv.project.glbUrl, '/versions/v1/model.glb');
    assert.equal(readyEv.project.pendingPatches.length, 1);
    assert.equal(readyEv.project.pendingPatches[0].target, 'OldBox');
    assert.match(fs.readFileSync(path.join(projectDir, 'src', 'patches.js'), 'utf8'), /OldBox/);

    // 4. Subsequent rebuild (e.g. file upload or Tier 2 edit) composes scene.js + src/patches.js
    const upRes = await fetch(srv.baseUrl + '/project/files?rebuild=1', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name: 'scene.js', content: '// base scene v2\nconst base = 2;\n', rebuild: true}),
    });
    assert.equal(upRes.status, 200);
    const composed = fs.readFileSync(capturedPath, 'utf8');
    assert.match(composed, /\/\/ base scene v2/);
    assert.match(composed, /OldBox/);
    // Ensure temporary composed file was cleaned up
    const leftover = fs.readdirSync(projectDir).filter((f) => f.startsWith('.studio-composed-'));
    assert.deepEqual(leftover, []);
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /edit routes tier1 fast-patch vs tier2 rebuild and survives reload/restore', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '// base house\nconst x = 1;\n');
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0', extras: {v: 1}}}));
  const buildCountFile = path.join(projectDir, 'build_count.txt');
  const seenTierFile = path.join(projectDir, 'seen_tier.txt');
  const buildScript = path.join(projectDir, 'fake_build.mjs');
  fs.writeFileSync(
    buildScript,
    `import fs from 'node:fs';
const countFile = ${JSON.stringify(buildCountFile)};
const n = (fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) : 0) + 1;
fs.writeFileSync(countFile, String(n));
const src = fs.readFileSync('scene.js', 'utf8');
const j = Buffer.from(JSON.stringify({asset: {version: '2.0', extras: {n, src}}}));
const pad = (4 - (j.length % 4)) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const h = Buffer.alloc(20);
h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(20 + jb.length, 8); h.writeUInt32LE(jb.length, 12); h.writeUInt32LE(0x4e4f534a, 16);
fs.writeFileSync('model.glb', Buffer.concat([h, jb]));
`,
  );
  const agentScript = path.join(projectDir, 'fake_agent.mjs');
  fs.writeFileSync(
    agentScript,
    `import fs from 'node:fs';
const tier = process.env.STUDIO_EDIT_TIER || '';
const prompt = process.env.STUDIO_PROMPT || '';
fs.appendFileSync(${JSON.stringify(seenTierFile)}, tier + '\\n');
if (tier === 'tier1' && !prompt.includes('FALLBACK')) {
  fs.writeFileSync(
    process.env.STUDIO_PATCH_OUT_FILE,
    JSON.stringify({op: 'append', code: 'scene.add(new THREE.Mesh());', summary: 'add car'}),
  );
} else {
  fs.appendFileSync('scene.js', '// edit: ' + prompt + '\\n');
}
`,
  );
  const buildCmd = `node ${JSON.stringify(buildScript)}`;
  const agentCmd = `node ${JSON.stringify(agentScript)}`;

  let srv = await startServer({
    projectDir,
    entry: 'scene.js',
    model: 'model.glb',
    runner: 'custom',
    agentCmd,
    buildCmd,
  });

  async function runEdit(body) {
    const res = await fetch(srv.baseUrl + '/edit', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 202);
    const {streamUrl} = await res.json();
    const sse = await (await fetch(srv.baseUrl + streamUrl)).text();
    return sse
      .split('\n\n')
      .filter((b) => b.startsWith('data: '))
      .map((b) => JSON.parse(b.slice(6)));
  }

  try {
    // 1. Auto-classified Tier 1 ("add a car to the driveway") skips full rebuild
    const ev1 = await runEdit({prompt: 'add a car to the driveway'});
    const r1 = ev1.find((e) => e.type === 'ready');
    assert.equal(r1.fastPatch, true);
    assert.equal(r1.buildMs, 0);
    assert.equal(r1.versionId, 'v2');
    assert.equal(r1.project.glbUrl, '/versions/v1/model.glb');
    assert.equal(r1.project.pendingPatches.length, 1);
    assert.equal(fs.existsSync(buildCountFile), false);

    // 2. Restart bridge server -> GET /project still serves v2 pendingPatches on v1 GLB
    await srv.close();
    srv = await startServer({projectDir, entry: 'scene.js', model: 'model.glb', runner: 'custom', agentCmd, buildCmd});
    const reloaded = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(reloaded.activeVersionId, 'v2');
    assert.equal(reloaded.glbUrl, '/versions/v1/model.glb');
    assert.equal(reloaded.pendingPatches.length, 1);

    // 3. Tier 1 edit where agent falls back to editing scene.js directly still runs full rebuild
    const ev2 = await runEdit({prompt: 'add a driveway pergola FALLBACK'});
    const r2 = ev2.find((e) => e.type === 'ready');
    assert.equal(r2.fastPatch, false);
    assert.equal(r2.versionId, 'v3');
    assert.equal(r2.project.glbUrl, '/versions/v3/model.glb');
    assert.deepEqual(r2.project.pendingPatches, []);
    assert.equal(fs.readFileSync(buildCountFile, 'utf8'), '1');

    // 4. Tier 2 structural edit ("move the garage 2m east") gets STUDIO_EDIT_TIER=tier2 and rebuilds
    const ev3 = await runEdit({prompt: 'move the garage 2m east'});
    const r3 = ev3.find((e) => e.type === 'ready');
    assert.equal(r3.fastPatch, false);
    assert.equal(r3.versionId, 'v4');
    assert.equal(fs.readFileSync(buildCountFile, 'utf8'), '2');

    // Verify exact tiers passed to agent
    const tiers = fs.readFileSync(seenTierFile, 'utf8').trim().split('\n');
    assert.deepEqual(tiers, ['tier1', 'tier1', 'tier2']);

    // 5. Restore v2 from v4 restores pendingPatches + v1 baseline GLB
    const rest = await (await fetch(srv.baseUrl + '/versions/v2/restore', {method: 'POST'})).json();
    assert.equal(rest.project.activeVersionId, 'v2');
    assert.equal(rest.project.glbUrl, '/versions/v1/model.glb');
    assert.equal(rest.project.pendingPatches.length, 1);
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /project/patches rebuilds snapshots across v1->v2->v3, reload, and v3->v2 restore', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '// base scene\n');
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0', extras: {composed: 'baseline'}}}));

  const cliStub = path.join(projectDir, 'fake_cli.mjs');
  fs.writeFileSync(
    cliStub,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const composed = fs.readFileSync(args[1], 'utf8');
if (composed.includes('FORCE_FAIL')) {
  fs.writeFileSync(args[args.indexOf('-o') + 1], 'corrupt');
  process.stderr.write('simulated compile error\\n');
  process.exit(1);
}
const j = Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{composed}}}));
const pad = (4 - j.length % 4) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const h = Buffer.alloc(20);
h.writeUInt32LE(0x46546c67,0); h.writeUInt32LE(2,4); h.writeUInt32LE(20+jb.length,8); h.writeUInt32LE(jb.length,12); h.writeUInt32LE(0x4e4f534a,16);
fs.writeFileSync(args[args.indexOf('-o') + 1], Buffer.concat([h, jb]));
`,
  );

  let srv = await startServer({projectDir, entry: 'scene.js', model: 'model.glb', cliBin: cliStub});
  try {
    // Apply patch 1 -> v2
    const r2 = await fetch(srv.baseUrl + '/project/patches', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({op: 'append', code: '/* PATCH_ONE */', summary: 'patch one'}),
    });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.rebuilt, true);
    assert.equal(j2.versionId, 'v2');
    assert.equal(j2.project.glbUrl, '/versions/v2/model.glb');
    assert.deepEqual(j2.project.pendingPatches, []);

    // Apply patch 2 -> v3
    const r3 = await fetch(srv.baseUrl + '/project/patches', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({op: 'append', code: '/* PATCH_TWO */', summary: 'patch two'}),
    });
    assert.equal(r3.status, 200);
    const j3 = await r3.json();
    assert.equal(j3.rebuilt, true);
    assert.equal(j3.versionId, 'v3');

    // Failed patch build rolls back src/patches.js and live model.glb without creating v4
    const rFail = await fetch(srv.baseUrl + '/project/patches', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({op: 'append', code: '/* FORCE_FAIL */', summary: 'bad patch'}),
    });
    assert.equal(rFail.status, 500);
    const patchesAfterFail = fs.readFileSync(path.join(projectDir, 'src', 'patches.js'), 'utf8');
    assert.doesNotMatch(patchesAfterFail, /FORCE_FAIL/);
    assert.match(patchesAfterFail, /PATCH_TWO/);
    assert.match(fs.readFileSync(path.join(projectDir, 'model.glb'), 'utf8'), /PATCH_TWO/);

    // Restart bridge (simulating full reload) -> GET /project returns v3 with both patches
    await srv.close();
    srv = await startServer({projectDir, entry: 'scene.js', model: 'model.glb', cliBin: cliStub});
    const reloaded = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(reloaded.activeVersionId, 'v3');
    assert.equal(reloaded.glbUrl, '/versions/v3/model.glb');
    assert.equal(reloaded.versions.length, 3);
    const v3Bytes = await (await fetch(srv.baseUrl + reloaded.glbUrl)).text();
    assert.match(v3Bytes, /PATCH_ONE/);
    assert.match(v3Bytes, /PATCH_TWO/);

    // Restore v3 -> v2 -> serves v2 GLB with PATCH_ONE only
    const rest2 = await (await fetch(srv.baseUrl + '/versions/v2/restore', {method: 'POST'})).json();
    assert.equal(rest2.project.activeVersionId, 'v2');
    assert.equal(rest2.project.glbUrl, '/versions/v2/model.glb');
    const v2Bytes = await (await fetch(srv.baseUrl + rest2.project.glbUrl)).text();
    assert.match(v2Bytes, /PATCH_ONE/);
    assert.doesNotMatch(v2Bytes, /PATCH_TWO/);
    const liveV2 = fs.readFileSync(path.join(projectDir, 'model.glb'), 'utf8');
    assert.match(liveV2, /PATCH_ONE/);
    assert.doesNotMatch(liveV2, /PATCH_TWO/);

    // Restore v2 -> v1 -> baseline GLB without either patch, src/patches.js removed
    const rest1 = await (await fetch(srv.baseUrl + '/versions/v1/restore', {method: 'POST'})).json();
    assert.equal(rest1.project.glbUrl, '/versions/v1/model.glb');
    const v1Bytes = await (await fetch(srv.baseUrl + rest1.project.glbUrl)).text();
    assert.match(v1Bytes, /baseline/);
    assert.doesNotMatch(v1Bytes, /PATCH_ONE/);
    assert.equal(fs.existsSync(path.join(projectDir, 'src', 'patches.js')), false);
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /project/patches on GLB-only project keeps activeGlbUrl consistent and records pendingPatches', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const srv = await startServer({projectDir, model: 'model.glb'});
  try {
    const r2 = await (
      await fetch(srv.baseUrl + '/project/patches', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({op: 'remove', target: 'Lamp_A', summary: 'drop A'}),
      })
    ).json();
    assert.equal(r2.rebuilt, false);
    assert.equal(r2.versionId, 'v2');
    assert.equal(r2.project.glbUrl, '/versions/v1/model.glb');
    assert.equal(r2.project.pendingPatches.length, 1);
    assert.equal(r2.project.pendingPatches[0].target, 'Lamp_A');
    assert.equal(fs.existsSync(path.join(projectDir, '.studio', 'versions', 'v2', 'model.glb')), false);

    const r3 = await (
      await fetch(srv.baseUrl + '/project/patches', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({op: 'remove', target: 'Lamp_B', summary: 'drop B'}),
      })
    ).json();
    assert.equal(r3.versionId, 'v3');
    assert.equal(r3.project.glbUrl, '/versions/v1/model.glb');
    assert.equal(r3.project.pendingPatches.length, 2);

    const rest2 = await (await fetch(srv.baseUrl + '/versions/v2/restore', {method: 'POST'})).json();
    assert.equal(rest2.project.glbUrl, '/versions/v1/model.glb');
    assert.equal(rest2.project.pendingPatches.length, 1);
    assert.equal(rest2.project.pendingPatches[0].target, 'Lamp_A');
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('resolveRunner supports antigravity (agy) at parity with claude-code, codex, and gemini-cli', () => {
  const agy = resolveRunner({runner: 'antigravity'});
  assert.equal(agy.id, 'antigravity');
  assert.equal(agy.label, 'Antigravity');
  assert.equal(agy.command, 'agy');
  assert.deepEqual(agy.args, ['--mode', 'accept-edits']);
  assert.equal(agy.addDirArg, '--add-dir');
  assert.equal(agy.shell, false);

  const alias = resolveRunner({runner: 'AGY'});
  assert.equal(alias.id, 'antigravity');
  assert.equal(alias.command, 'agy');

  assert.equal(resolveRunner({runner: 'claude-code'}).command, 'claude');
  assert.equal(resolveRunner({runner: 'codex'}).command, 'codex');
  assert.equal(resolveRunner({runner: 'gemini-cli'}).command, 'gemini');
  assert.throws(() => resolveRunner({runner: 'unknown-agent'}), /antigravity/);
});

test('CORS and Private Network Access headers allow configured GitHub Pages origin and reject others', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const srv = await startServer({
    projectDir,
    model: 'model.glb',
    corsOrigin: 'https://google.github.io/, http://localhost:8080',
  });
  try {
    // Allowed HTTPS origin with Chrome Private Network Access preflight
    const preflightOk = await fetch(srv.baseUrl + '/edit', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://google.github.io',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(preflightOk.status, 204);
    assert.equal(preflightOk.headers.get('access-control-allow-origin'), 'https://google.github.io');
    assert.equal(preflightOk.headers.get('access-control-allow-private-network'), 'true');
    assert.match(preflightOk.headers.get('vary') || '', /Access-Control-Request-Private-Network/);

    // Disallowed origin gets neither ACAO nor PNA
    const preflightBad = await fetch(srv.baseUrl + '/edit', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(preflightBad.status, 204);
    assert.equal(preflightBad.headers.get('access-control-allow-origin'), null);
    assert.equal(preflightBad.headers.get('access-control-allow-private-network'), null);

    // Allowed origin receives CORS headers on GET /health and on 409 error responses
    const healthRes = await fetch(srv.baseUrl + '/health', {
      headers: {Origin: 'https://google.github.io'},
    });
    assert.equal(healthRes.headers.get('access-control-allow-origin'), 'https://google.github.io');
    const health = await healthRes.json();
    assert.equal(health.corsEnabled, true);
    assert.ok(health.capabilities.includes('context'));
    assert.ok(health.capabilities.includes('events'));
    assert.ok(health.capabilities.includes('rebuild'));

    const errRes = await fetch(srv.baseUrl + '/edit', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Origin: 'https://google.github.io'},
      body: JSON.stringify({prompt: 'test'}),
    });
    assert.equal(errRes.status, 409);
    assert.equal(errRes.headers.get('access-control-allow-origin'), 'https://google.github.io');
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST/GET /context, POST /project/rebuild, GET /events SSE, and --watch live reload work end-to-end', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '/* v1 */ const color = 0x111111;\n');
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0', extras: {tag: 'v1'}}}));
  const cliStub = path.join(projectDir, 'cli_stub.mjs');
  fs.writeFileSync(
    cliStub,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const src = fs.readFileSync(args[1], 'utf8');
const j = Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{src}}}));
const pad = (4 - j.length % 4) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const h = Buffer.alloc(20);
h.writeUInt32LE(0x46546c67,0); h.writeUInt32LE(2,4); h.writeUInt32LE(20+jb.length,8); h.writeUInt32LE(jb.length,12); h.writeUInt32LE(0x4e4f534a,16);
fs.writeFileSync(args[args.indexOf('-o') + 1], Buffer.concat([h, jb]));
`,
  );

  const srv = await startServer({
    projectDir,
    entry: 'scene.js',
    model: 'model.glb',
    cliBin: cliStub,
    watch: true,
  });
  try {
    const health = await (await fetch(srv.baseUrl + '/health')).json();
    assert.equal(health.watch, true);
    assert.ok(health.capabilities.includes('live-watch'));

    // 1. Live viewer context roundtrip + .studio/context.json persistence
    const ctxPost = await fetch(srv.baseUrl + '/context', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        selection: ['Kitchen_Island'],
        hitPoint: {x: 1.23456, y: 0.9, z: -2.5},
        camera: {orbit: '35deg 72deg 4.2m', navigation: 'orbit'},
        prompt: 'Make the island darker walnut',
      }),
    });
    assert.equal(ctxPost.status, 200);
    const ctxGet = await (await fetch(srv.baseUrl + '/context')).json();
    assert.deepEqual(ctxGet.context.selection, ['Kitchen_Island']);
    assert.deepEqual(ctxGet.context.hitPoint, [1.2346, 0.9, -2.5]);
    assert.equal(ctxGet.context.camera.orbit, '35deg 72deg 4.2m');
    assert.equal(ctxGet.context.prompt, 'Make the island darker walnut');
    assert.ok(fs.existsSync(path.join(projectDir, '.studio', 'context.json')));

    // 2. Open GET /events SSE stream and verify project_updated arrives on POST /project/rebuild
    const sseAbort = new AbortController();
    const sseEvents = [];
    const sseReady = new Promise((resolve) => {
      (async () => {
        try {
          const res = await fetch(srv.baseUrl + '/events', {signal: sseAbort.signal});
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          while (true) {
            const {value, done} = await reader.read();
            if (done) break;
            buf += dec.decode(value, {stream: true});
            const parts = buf.split('\n\n');
            buf = parts.pop() || '';
            for (const block of parts) {
              if (block.includes('event: connected')) resolve();
              const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
              if (dataLine && !block.includes('event: connected')) {
                sseEvents.push(JSON.parse(dataLine.slice(5).trim()));
              }
            }
          }
        } catch {
          // Aborted at test end.
        }
      })();
    });
    await sseReady;

    // External edit + POST /project/rebuild -> rebuilds, snapshots v2, broadcasts project_updated
    fs.writeFileSync(path.join(projectDir, 'scene.js'), '/* v2 */ const color = 0x5c3a21;\n');
    const rebRes = await fetch(srv.baseUrl + '/project/rebuild', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({summary: 'Darker walnut island'}),
    });
    assert.equal(rebRes.status, 200);
    const rebJson = await rebRes.json();
    assert.equal(rebJson.rebuilt, true);
    assert.equal(rebJson.changed, true);
    assert.equal(rebJson.versionId, 'v2');

    // Wait briefly for SSE frame delivery
    for (let i = 0; i < 30 && !sseEvents.some((e) => e.versionId === 'v2'); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(sseEvents.some((e) => e.type === 'project_updated' && e.versionId === 'v2' && e.reason === 'rebuild'));

    // 3. External file save triggers --watch debounce rebuild -> v3 without infinite loop
    fs.writeFileSync(path.join(projectDir, 'scene.js'), '/* v3 watch */ const color = 0x3b2414;\n');
    for (let i = 0; i < 50 && !sseEvents.some((e) => e.versionId === 'v3'); i++) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(sseEvents.some((e) => e.type === 'project_updated' && e.versionId === 'v3' && e.reason === 'watch'));

    sseAbort.abort();
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('Studio Bridge MCP server supports newline & Content-Length framing and all 5 tools against a live bridge', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '/* base */ const c = 0xaaaaaa;\n');
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0', extras: {v: 'base'}}}));
  const cliStub = path.join(projectDir, 'cli_stub.mjs');
  fs.writeFileSync(
    cliStub,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const src = fs.readFileSync(args[1], 'utf8');
const j = Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{src}}}));
const pad = (4 - j.length % 4) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const h = Buffer.alloc(20);
h.writeUInt32LE(0x46546c67,0); h.writeUInt32LE(2,4); h.writeUInt32LE(20+jb.length,8); h.writeUInt32LE(jb.length,12); h.writeUInt32LE(0x4e4f534a,16);
fs.writeFileSync(args[args.indexOf('-o') + 1], Buffer.concat([h, jb]));
`,
  );

  assert.throws(() => normalizeBridgeUrl('file:///etc/passwd'));

  const srv = await startServer({projectDir, entry: 'scene.js', model: 'model.glb', cliBin: cliStub});
  try {
    // Seed live context as if Studio user clicked a mesh
    await fetch(srv.baseUrl + '/context', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({selection: ['Cabinet_Left'], hitPoint: [0.5, 1.0, -0.2]}),
    });

    const {handleMessage} = createStudioMcpHandler({bridgeUrl: srv.baseUrl});
    const init = await handleMessage({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-03-26'}});
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.equal(init.result.serverInfo.name, 'three-live-studio-bridge');

    const listed = await handleMessage({jsonrpc: '2.0', id: 2, method: 'tools/list'});
    assert.equal(listed.result.tools.length, MCP_TOOLS.length);
    assert.ok(listed.result.tools.some((t) => t.name === 'studio_get_context'));

    const ctxReply = await handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {name: 'studio_get_context', arguments: {}},
    });
    assert.equal(ctxReply.result.isError, undefined);
    const ctxData = JSON.parse(ctxReply.result.content[0].text);
    assert.deepEqual(ctxData.context.selection, ['Cabinet_Left']);

    const patchReply = await handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'studio_apply_patch',
        arguments: {op: 'append', code: '/* MCP_PATCH */', summary: 'mcp patch'},
      },
    });
    assert.equal(patchReply.result.isError, undefined);
    const patchData = JSON.parse(patchReply.result.content[0].text);
    assert.equal(patchData.versionId, 'v2');

    fs.writeFileSync(path.join(projectDir, 'scene.js'), '/* mcp_rebuild */ const c = 0x222222;\n');
    const rebReply = await handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {name: 'studio_rebuild', arguments: {summary: 'mcp rebuild'}},
    });
    const rebData = JSON.parse(rebReply.result.content[0].text);
    assert.equal(rebData.versionId, 'v3');
    assert.equal(rebData.rebuilt, true);

    const restoreReply = await handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {name: 'studio_restore_version', arguments: {versionId: 'v1'}},
    });
    const restoreData = JSON.parse(restoreReply.result.content[0].text);
    assert.equal(restoreData.versionId, 'v1');

    // Verify stdio wire transport for BOTH newline-delimited JSON and Content-Length framing
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const chunks = [];
    stdout.on('data', (c) => chunks.push(c));
    const done = runStdioMcpServer({bridgeUrl: srv.baseUrl, stdin, stdout});
    stdin.write(JSON.stringify({jsonrpc: '2.0', id: 10, method: 'ping'}) + '\n');
    const framedReq = JSON.stringify({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {name: 'studio_get_project', arguments: {}},
    });
    stdin.write(`Content-Length: ${Buffer.byteLength(framedReq, 'utf8')}\r\n\r\n${framedReq}`);
    stdin.end();
    await done;
    const outStr = Buffer.concat(chunks).toString('utf8');
    assert.match(outStr, /"id":10,"result":\{\}/);
    assert.match(outStr, /Content-Length: \d+\r\n\r\n\{"jsonrpc":"2\.0","id":11/);

    // Unreachable bridge yields clean isError with actionable startup hint
    const dead = createStudioMcpHandler({
      bridgeUrl: 'http://127.0.0.1:1',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    const errReply = await dead.handleMessage({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: {name: 'studio_get_context', arguments: {}},
    });
    assert.equal(errReply.result.isError, true);
    assert.match(errReply.result.content[0].text, /--watch/);
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('bridge rejects disallowed Origin with 403, enforces JSON Content-Type (415), and matches Origin case-insensitively', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const srv = await startServer({
    projectDir,
    model: 'model.glb',
    corsOrigin: 'https://google.github.io',
  });
  try {
    // Disallowed cross-origin requests are blocked with 403 (preventing no-cors CSRF)
    for (const [method, ep] of [
      ['GET', '/health'],
      ['POST', '/context'],
      ['POST', '/project/patches'],
      ['POST', '/project/rebuild'],
      ['POST', '/edit'],
    ]) {
      const res = await fetch(srv.baseUrl + ep, {
        method,
        headers: {
          Origin: 'https://evil.example',
          ...(method === 'POST' ? {'Content-Type': 'text/plain'} : {}),
        },
        body: method === 'POST' ? JSON.stringify({prompt: 'pwn'}) : undefined,
      });
      assert.equal(res.status, 403, `${method} ${ep} should reject disallowed Origin`);
    }

    // Same-origin browser requests succeed
    const sameOriginRes = await fetch(srv.baseUrl + '/health', {
      headers: {Origin: srv.baseUrl},
    });
    assert.equal(sameOriginRes.status, 200);

    // Case-insensitive CORS origin matching reflects exact Origin header
    const mixedCaseRes = await fetch(srv.baseUrl + '/health', {
      headers: {Origin: 'https://Google.GitHub.IO'},
    });
    assert.equal(mixedCaseRes.status, 200);
    assert.equal(mixedCaseRes.headers.get('access-control-allow-origin'), 'https://Google.GitHub.IO');

    // Non-JSON Content-Type on JSON POST endpoints is rejected with 415
    for (const ep of ['/context', '/project/patches', '/project/rebuild', '/edit']) {
      const res = await fetch(srv.baseUrl + ep, {
        method: 'POST',
        headers: {'Content-Type': 'text/plain'},
        body: JSON.stringify({prompt: 'hi'}),
      });
      assert.equal(res.status, 415, `POST ${ep} with text/plain should return 415`);
    }
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('MCP server handles Content-Type before Content-Length, mixed LF/CRLF frames, invalid JSON-RPC, and async invalid --url', async () => {
  // Invalid --url rejects the returned Promise cleanly instead of throwing synchronously
  await assert.rejects(() => runStdioMcpServer({bridgeUrl: 'file:///etc/passwd'}), /Unsupported bridge URL protocol/);

  const {handleMessage} = createStudioMcpHandler({
    bridgeUrl: 'http://127.0.0.1:4310',
    fetchImpl: async () => new Response(JSON.stringify({ok: true}), {status: 200}),
  });
  const arrErr = await handleMessage([]);
  assert.equal(arrErr.error.code, -32600);
  const emptyErr = await handleMessage({});
  assert.equal(emptyErr.error.code, -32600);
  const initNotif = await handleMessage({jsonrpc: '2.0', method: 'initialize'});
  assert.equal(initNotif, null);

  // Send 2 header-framed messages in ONE chunk:
  // Frame 1 uses Content-Type before Content-Length and LF-only (\n\n) separator
  // Frame 2 immediately follows with CRLF (\r\n\r\n) separator
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const chunks = [];
  stdout.on('data', (c) => chunks.push(c));
  const done = runStdioMcpServer({bridgeUrl: 'http://127.0.0.1:4310', stdin, stdout});
  const m1 = JSON.stringify({jsonrpc: '2.0', id: 21, method: 'ping'});
  const m2 = JSON.stringify({jsonrpc: '2.0', id: 22, method: 'ping'});
  const combined =
    `Content-Type: application/vscode-jsonrpc; charset=utf-8\nContent-Length: ${Buffer.byteLength(m1, 'utf8')}\n\n${m1}` +
    `Content-Length: ${Buffer.byteLength(m2, 'utf8')}\r\n\r\n${m2}`;
  stdin.write(combined);
  stdin.end();
  await done;
  const outStr = Buffer.concat(chunks).toString('utf8');
  assert.doesNotMatch(outStr, /-32700/);
  assert.match(outStr, /"id":21,"result":\{\}/);
  assert.match(outStr, /"id":22,"result":\{\}/);
});

test('--watch detects sibling root module edits and keeps watching src/ after version restore', async () => {
  const projectDir = makeTempDir();
  fs.mkdirSync(path.join(projectDir, 'src'), {recursive: true});
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '// entry\n');
  fs.writeFileSync(path.join(projectDir, 'helpers.js'), 'export const k = 1;\n');
  fs.writeFileSync(path.join(projectDir, 'src', 'part.js'), 'export const p = 1;\n');
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0', extras: {v: 1}}}));
  const cliStub = path.join(projectDir, 'cli_stub.mjs');
  fs.writeFileSync(
    cliStub,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const h = fs.existsSync('helpers.js') ? fs.readFileSync('helpers.js', 'utf8') : '';
const p = fs.existsSync('src/part.js') ? fs.readFileSync('src/part.js', 'utf8') : '';
const j = Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{h,p}}}));
const pad = (4 - j.length % 4) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const hdr = Buffer.alloc(20);
hdr.writeUInt32LE(0x46546c67,0); hdr.writeUInt32LE(2,4); hdr.writeUInt32LE(20+jb.length,8); hdr.writeUInt32LE(jb.length,12); hdr.writeUInt32LE(0x4e4f534a,16);
fs.writeFileSync(args[args.indexOf('-o') + 1], Buffer.concat([hdr, jb]));
`,
  );

  const srv = await startServer({
    projectDir,
    entry: 'scene.js',
    model: 'model.glb',
    cliBin: cliStub,
    watch: true,
  });
  try {
    const sseAbort = new AbortController();
    const sseEvents = [];
    const sseReady = new Promise((resolve) => {
      (async () => {
        try {
          const res = await fetch(srv.baseUrl + '/events', {signal: sseAbort.signal});
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          while (true) {
            const {value, done} = await reader.read();
            if (done) break;
            buf += dec.decode(value, {stream: true});
            const parts = buf.split('\n\n');
            buf = parts.pop() || '';
            for (const block of parts) {
              if (block.includes('event: connected')) resolve();
              const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
              if (dataLine && !block.includes('event: connected')) {
                sseEvents.push(JSON.parse(dataLine.slice(5).trim()));
              }
            }
          }
        } catch {
          // Aborted.
        }
      })();
    });
    await sseReady;

    // 1. Edit sibling root module helpers.js -> triggers --watch rebuild -> v2
    fs.writeFileSync(path.join(projectDir, 'helpers.js'), 'export const k = 2;\n');
    for (let i = 0; i < 60 && !sseEvents.some((e) => e.versionId === 'v2'); i++) {
      await new Promise((r) => setTimeout(r, 40));
    }
    const v2Ev = sseEvents.find((e) => e.versionId === 'v2');
    assert.ok(v2Ev, 'expected sibling helpers.js edit to trigger watch rebuild');
    assert.equal(v2Ev.dynamic_state, undefined, '/events should emit plain SSE payloads without dynamic_state');

    // 2. Restore v1 (recreates src/) -> editing src/part.js must STILL trigger --watch -> v3
    const restRes = await fetch(srv.baseUrl + '/versions/v1/restore', {method: 'POST'});
    assert.equal(restRes.status, 200);
    fs.writeFileSync(path.join(projectDir, 'src', 'part.js'), 'export const p = 3;\n');
    for (let i = 0; i < 60 && !sseEvents.some((e) => e.versionId === 'v3'); i++) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(
      sseEvents.some((e) => e.versionId === 'v3' && e.reason === 'watch'),
      'expected --watch to keep firing on src/ edits after restoreSnapshot()',
    );

    sseAbort.abort();
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('branched GLB-only patches record parentId, isolate sibling pendingPatches, and preserve history on restore', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const srv = await startServer({projectDir, model: 'model.glb'});
  try {
    const p1 = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(p1.activeVersionId, 'v1');
    assert.equal(p1.versions[0].parentId, null);

    // Branch A: v1 -> v2 (drop Lamp_A)
    const r2 = await (
      await fetch(srv.baseUrl + '/project/patches', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({op: 'remove', target: 'Lamp_A', summary: 'drop A'}),
      })
    ).json();
    assert.equal(r2.versionId, 'v2');
    assert.equal(r2.project.versions.find((v) => v.id === 'v2').parentId, 'v1');
    assert.deepEqual(
      r2.project.pendingPatches.map((p) => p.target),
      ['Lamp_A'],
    );

    // Restore v1, then Branch B: v1 -> v3 (drop Lamp_B)
    const rest1 = await (await fetch(srv.baseUrl + '/versions/v1/restore', {method: 'POST'})).json();
    assert.equal(rest1.project.activeVersionId, 'v1');
    assert.deepEqual(rest1.project.pendingPatches, []);

    const r3 = await (
      await fetch(srv.baseUrl + '/project/patches', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({op: 'remove', target: 'Lamp_B', summary: 'drop B'}),
      })
    ).json();
    assert.equal(r3.versionId, 'v3');
    assert.equal(r3.project.versions.find((v) => v.id === 'v3').parentId, 'v1');
    assert.deepEqual(
      r3.project.pendingPatches.map((p) => p.target),
      ['Lamp_B'],
    );

    // Cross-branch restore v3 -> v2 keeps all 3 versions and returns v2's pendingPatches
    const rest2 = await (await fetch(srv.baseUrl + '/versions/v2/restore', {method: 'POST'})).json();
    assert.equal(rest2.project.activeVersionId, 'v2');
    assert.equal(rest2.project.glbUrl, '/versions/v1/model.glb');
    assert.deepEqual(
      rest2.project.pendingPatches.map((p) => p.target),
      ['Lamp_A'],
    );
    assert.deepEqual(
      rest2.project.versions.map((v) => ({id: v.id, parentId: v.parentId})),
      [
        {id: 'v1', parentId: null},
        {id: 'v2', parentId: 'v1'},
        {id: 'v3', parentId: 'v1'},
      ],
    );
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /project/files?rebuild=1 records summary + parentId and startup defaults stale activeVersionId to latest', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '// v1\n');
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0', extras: {v: 1}}}));
  const cliStub = path.join(projectDir, 'cli_stub.mjs');
  fs.writeFileSync(
    cliStub,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const src = fs.readFileSync(args[1], 'utf8');
const j = Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{src}}}));
const pad = (4 - j.length % 4) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const hdr = Buffer.alloc(20);
hdr.writeUInt32LE(0x46546c67,0); hdr.writeUInt32LE(2,4); hdr.writeUInt32LE(20+jb.length,8); hdr.writeUInt32LE(jb.length,12); hdr.writeUInt32LE(0x4e4f534a,16);
fs.writeFileSync(args[args.indexOf('-o') + 1], Buffer.concat([hdr, jb]));
`,
  );

  let srv = await startServer({projectDir, entry: 'scene.js', model: 'model.glb', cliBin: cliStub});
  try {
    // Tier 2 direct edit persistence via POST /project/files?rebuild=1 with custom summary
    const up2 = await (
      await fetch(srv.baseUrl + '/project/files?rebuild=1', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          rebuild: true,
          summary: 'Make roof pitched',
          files: [{path: 'scene.js', name: 'scene.js', kind: 'source', content: '// v2 pitched\n', activate: true}],
        }),
      })
    ).json();
    assert.equal(up2.project.activeVersionId, 'v2');
    const v2 = up2.project.versions.find((v) => v.id === 'v2');
    assert.equal(v2.summary, 'Make roof pitched');
    assert.equal(v2.parentId, 'v1');

    // Restore v1, then upload a branched Tier 2 edit -> v3 has parentId 'v1'
    await fetch(srv.baseUrl + '/versions/v1/restore', {method: 'POST'});
    const up3 = await (
      await fetch(srv.baseUrl + '/project/files?rebuild=1', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          rebuild: true,
          summary: 'Add skylight',
          files: [{path: 'scene.js', name: 'scene.js', kind: 'source', content: '// v3 skylight\n', activate: true}],
        }),
      })
    ).json();
    assert.equal(up3.project.activeVersionId, 'v3');
    const v3 = up3.project.versions.find((v) => v.id === 'v3');
    assert.equal(v3.summary, 'Add skylight');
    assert.equal(v3.parentId, 'v1');

    // Corrupt/clear activeVersionId in manifest.json -> server startup must default to latest (v3), not v1
    await srv.close();
    const manifestPath = path.join(projectDir, '.studio', 'manifest.json');
    const mf = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    mf.activeVersionId = '';
    fs.writeFileSync(manifestPath, JSON.stringify(mf, null, 2));

    srv = await startServer({projectDir, entry: 'scene.js', model: 'model.glb', cliBin: cliStub});
    const projEmpty = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(projEmpty.activeVersionId, 'v3');
    assert.equal(projEmpty.versions.find((v) => v.active)?.id, 'v3');

    await srv.close();
    mf.activeVersionId = 'v999';
    fs.writeFileSync(manifestPath, JSON.stringify(mf, null, 2));

    srv = await startServer({projectDir, entry: 'scene.js', model: 'model.glb', cliBin: cliStub});
    const projStale = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(projStale.activeVersionId, 'v3');
    assert.equal(projStale.versions.find((v) => v.active)?.id, 'v3');
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /project/photoreal returns 501 when unconfigured and proxies Gemini without mutating scene', async () => {
  const http = await import('node:http');
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const tinyPngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=';

  // 1) Unconfigured bridge omits 'photoreal' capability and returns 501.
  const srvOff = await startServer({projectDir, model: 'model.glb'});
  try {
    const health = await (await fetch(srvOff.baseUrl + '/health')).json();
    assert.equal(health.ok, true);
    assert.equal(Array.isArray(health.capabilities), true);
    assert.equal(health.capabilities.includes('photoreal'), false);

    const res501 = await fetch(srvOff.baseUrl + '/project/photoreal', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({imageBase64: tinyPngB64, prompt: 'test'}),
    });
    assert.equal(res501.status, 501);
  } finally {
    await srvOff.close();
  }

  // 2) Configured mock Gemini endpoint advertises 'photoreal', appends USER TWEAKS, and never mutates versions/patches.
  let seenHeaderKey = '';
  let seenPromptText = '';
  const mockGemini = http.createServer((req, res) => {
    seenHeaderKey = String(req.headers['x-goog-api-key'] || '');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const parts = body.contents?.[0]?.parts || [];
      seenPromptText = parts.find((p) => typeof p.text === 'string')?.text || '';
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{inlineData: {mimeType: 'image/png', data: tinyPngB64}}],
              },
            },
          ],
        }),
      );
    });
  });
  await new Promise((resolve) => mockGemini.listen(0, '127.0.0.1', resolve));
  const mockAddr = mockGemini.address();
  const mockUrl = `http://127.0.0.1:${mockAddr.port}/v1beta/models/gemini-2.5-flash-image:generateContent`;

  const srvOn = await startServer({
    projectDir,
    model: 'model.glb',
    photorealProvider: 'gemini',
    photorealApiKey: 'mock-gemini-key',
    photorealEndpoint: mockUrl,
  });
  try {
    const health = await (await fetch(srvOn.baseUrl + '/health')).json();
    assert.equal(health.capabilities.includes('photoreal'), true);

    const beforeProj = await (await fetch(srvOn.baseUrl + '/project')).json();
    const res = await fetch(srvOn.baseUrl + '/project/photoreal', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        imageBase64: tinyPngB64,
        mimeType: 'image/png',
        prompt: 'Base grounded scene prompt',
        tweak: 'warmer dusk glow',
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.imageBase64, tinyPngB64);
    assert.equal(seenHeaderKey, 'mock-gemini-key');
    assert.match(seenPromptText, /Base grounded scene prompt/);
    assert.match(seenPromptText, /USER TWEAKS:\nwarmer dusk glow/);

    // Verify scene versions and src/patches.js were NOT touched.
    const afterProj = await (await fetch(srvOn.baseUrl + '/project')).json();
    assert.equal(afterProj.versions.length, beforeProj.versions.length);
    assert.equal(afterProj.activeVersionId, beforeProj.activeVersionId);
    assert.equal(fs.existsSync(path.join(projectDir, 'src', 'patches.js')), false);
  } finally {
    await srvOn.close();
    await new Promise((resolve) => mockGemini.close(resolve));
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /project/photoreal supports generic --photoreal-cmd and advertises photoreal metadata in /health', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const tinyPngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=';
  const scriptPath = path.join(projectDir, 'photo_cmd.mjs');
  const seenPromptPath = path.join(projectDir, 'seen_prompt.txt');
  fs.writeFileSync(
    scriptPath,
    `import fs from 'node:fs';
const inBuf = fs.readFileSync(process.env.STUDIO_PHOTO_IN_FILE);
const prompt = fs.readFileSync(process.env.STUDIO_PHOTO_PROMPT_FILE, 'utf8');
fs.writeFileSync(${JSON.stringify(seenPromptPath)}, prompt, 'utf8');
fs.writeFileSync(process.env.STUDIO_PHOTO_OUT_FILE, inBuf);
`,
  );

  const srv = await startServer({
    projectDir,
    model: 'model.glb',
    photorealCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`,
    photorealLabel: 'Local Flux CLI',
  });
  try {
    const health = await (await fetch(srv.baseUrl + '/health')).json();
    assert.equal(health.capabilities.includes('photoreal'), true);
    assert.deepEqual(health.photoreal, {provider: 'custom', model: '', label: 'Local Flux CLI'});

    const res = await fetch(srv.baseUrl + '/project/photoreal', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        imageBase64: tinyPngB64,
        mimeType: 'image/png',
        prompt: 'Base architectural prompt',
        tweak: 'golden hour lighting',
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.provider, 'custom');
    assert.equal(data.model, 'Local Flux CLI');
    assert.equal(data.imageBase64, tinyPngB64);
    const seen = fs.readFileSync(seenPromptPath, 'utf8');
    assert.match(seen, /Base architectural prompt/);
    assert.match(seen, /USER TWEAKS:\ngolden hour lighting/);
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /project/files & restoreSnapshot avoid entryFile/modelFile cross-wiring and preserve user GLBs', async () => {
  const projectDir = makeTempDir();
  const userGlbBytes = makeMinimalGlb({asset: {version: '2.0', extras: {tag: 'user-glb'}}});
  fs.writeFileSync(path.join(projectDir, 'user.glb'), userGlbBytes);
  const cliStub = path.join(projectDir, 'cli_stub.mjs');
  fs.writeFileSync(
    cliStub,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const inFile = args[args.indexOf('convert') + 1];
const outFile = args[args.indexOf('-o') + 1];
const src = fs.readFileSync(inFile, 'utf8');
const j = Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{builtFrom:src.trim()}}}));
const pad = (4 - j.length % 4) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const hdr = Buffer.alloc(20);
hdr.writeUInt32LE(0x46546c67,0); hdr.writeUInt32LE(2,4); hdr.writeUInt32LE(20+jb.length,8); hdr.writeUInt32LE(jb.length,12); hdr.writeUInt32LE(0x4e4f534a,16);
fs.writeFileSync(outFile, Buffer.concat([hdr, jb]));
`,
  );

  const srv = await startServer({
    projectDir,
    model: 'user.glb',
    cliBin: cliStub,
  });
  try {
    // 1. Start on GLB-only project (v1): add a stale patches file, then upload a .js with rebuild=1.
    fs.mkdirSync(path.join(projectDir, 'src'), {recursive: true});
    fs.writeFileSync(path.join(projectDir, 'src', 'patches.js'), '// stale patch\n');

    const jsRes = await fetch(srv.baseUrl + '/project/files?rebuild=1', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': 'chair.js',
        'X-File-Kind': 'source',
      },
      body: 'export default "chair";\n',
    });
    assert.equal(jsRes.status, 200);
    const jsData = await jsRes.json();
    assert.equal(jsData.project.entryFile, 'chair.js');
    assert.equal(jsData.project.modelFile, 'chair.glb', 'new .js should derive chair.glb instead of overwriting user.glb');
    assert.deepEqual(
      fs.readFileSync(path.join(projectDir, 'user.glb')),
      userGlbBytes,
      'user.glb on disk must remain untouched when uploading chair.js',
    );
    assert.equal(
      fs.existsSync(path.join(projectDir, 'src', 'patches.js')),
      false,
      'stale src/patches.js should be cleared on entry swap',
    );

    // 2. Upload a new binary .glb -> entryFile must be cleared so subsequent builds never overwrite it.
    const nextGlb = makeMinimalGlb({asset: {version: '2.0', extras: {tag: 'fresh-glb'}}});
    const glbRes = await fetch(srv.baseUrl + '/project/files', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': 'fresh.glb',
        'X-File-Kind': 'model',
      },
      body: nextGlb,
    });
    assert.equal(glbRes.status, 200);
    const glbData = await glbRes.json();
    assert.equal(glbData.project.modelFile, 'fresh.glb');
    assert.equal(glbData.project.entryFile, null, 'uploading .glb must clear stale entryFile');

    // 3. Restoring v2 (chair.js) and then v1 (user.glb) must restore/clear entryFile cleanly.
    const v2Res = await fetch(srv.baseUrl + '/versions/v2/restore', {method: 'POST'});
    assert.equal(v2Res.status, 200);
    const v2Data = await v2Res.json();
    assert.equal(v2Data.project.entryFile, 'chair.js');
    assert.equal(v2Data.project.modelFile, 'chair.glb');

    const v1Res = await fetch(srv.baseUrl + '/versions/v1/restore', {method: 'POST'});
    assert.equal(v1Res.status, 200);
    const v1Data = await v1Res.json();
    assert.equal(v1Data.project.entryFile, null, 'restoring GLB-only v1 must clear entryFile');
    assert.equal(v1Data.project.modelFile, 'user.glb');
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /project/rebuild and POST /edit do not resurrect suppressed entryFile after GLB upload or GLB-only restore', async () => {
  const projectDir = makeTempDir();
  const cliStub = path.join(projectDir, 'cli_stub.mjs');
  fs.writeFileSync(
    cliStub,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const inFile = args[args.indexOf('convert') + 1];
const outFile = args[args.indexOf('-o') + 1];
const src = fs.readFileSync(inFile, 'utf8');
const j = Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{builtFrom:src.trim()}}}));
const pad = (4 - j.length % 4) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const hdr = Buffer.alloc(20);
hdr.writeUInt32LE(0x46546c67,0); hdr.writeUInt32LE(2,4); hdr.writeUInt32LE(20+jb.length,8); hdr.writeUInt32LE(jb.length,12); hdr.writeUInt32LE(0x4e4f534a,16);
fs.writeFileSync(outFile, Buffer.concat([hdr, jb]));
`,
  );
  const agentStub = path.join(projectDir, 'agent_stub.mjs');
  fs.writeFileSync(
    agentStub,
    `import fs from 'node:fs';
fs.writeFileSync(process.env.STUDIO_PATCH_OUT_FILE, JSON.stringify({
  op: 'remove',
  target: 'BoxA',
  summary: 'Hide BoxA',
  autoAccept: true,
}));
`,
  );
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '// original script v1\n');
  const initialGlb = makeMinimalGlb({asset: {version: '2.0', extras: {tag: 'script-v1'}}});
  fs.writeFileSync(path.join(projectDir, 'scene.glb'), initialGlb);

  const srv = await startServer({
    projectDir,
    entry: 'scene.js',
    model: 'scene.glb',
    cliBin: cliStub,
    agentCmd: `${process.execPath} ${JSON.stringify(agentStub)}`,
  });
  try {
    // 1. Upload a binary GLB over the existing scene.js project (scene.js stays on disk).
    const uploadedGlb = makeMinimalGlb({asset: {version: '2.0', extras: {tag: 'uploaded-binary-glb'}}});
    const upRes = await fetch(srv.baseUrl + '/project/files', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': 'uploaded.glb',
        'X-File-Kind': 'model',
      },
      body: uploadedGlb,
    });
    assert.equal(upRes.status, 200);
    const upData = await upRes.json();
    assert.equal(upData.project.entryFile, null);
    assert.equal(upData.project.modelFile, 'uploaded.glb');
    assert.equal(fs.existsSync(path.join(projectDir, 'scene.js')), true);

    // 2. POST /project/rebuild (force: true) must NOT resurrect scene.js or overwrite uploaded.glb.
    const rebRes = await fetch(srv.baseUrl + '/project/rebuild', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({force: true}),
    });
    assert.equal(rebRes.status, 200);
    const rebData = await rebRes.json();
    assert.equal(rebData.rebuilt, false, 'force rebuild must not resurrect suppressed scene.js');
    assert.equal(rebData.project.entryFile, null);
    assert.deepEqual(
      fs.readFileSync(path.join(projectDir, 'uploaded.glb')),
      uploadedGlb,
      'uploaded.glb bytes must not be overwritten by POST /project/rebuild',
    );

    // 3. POST /edit with a Tier-1 patch must NOT resurrect scene.js or overwrite uploaded.glb.
    const editRes = await fetch(srv.baseUrl + '/edit', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({prompt: 'hide BoxA', mode: 'auto'}),
    });
    assert.equal(editRes.status, 202);
    const {streamUrl} = await editRes.json();
    const sseText = await (await fetch(srv.baseUrl + streamUrl)).text();
    assert.match(sseText, /"type":"ready"/);
    assert.match(sseText, /"fastPatch":true/);
    const afterEditProj = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(afterEditProj.entryFile, null, 'POST /edit must not resurrect suppressed scene.js');
    assert.deepEqual(
      fs.readFileSync(path.join(projectDir, 'uploaded.glb')),
      uploadedGlb,
      'uploaded.glb bytes must not be overwritten by POST /edit',
    );

    // 4. Restore v1 (scene.js), then restore v2 (GLB-only uploaded.glb) and verify /project/rebuild stays suppressed.
    assert.equal((await fetch(srv.baseUrl + '/versions/v1/restore', {method: 'POST'})).status, 200);
    const v2Restore = await fetch(srv.baseUrl + '/versions/v2/restore', {method: 'POST'});
    assert.equal(v2Restore.status, 200);
    const v2Data = await v2Restore.json();
    assert.equal(v2Data.project.entryFile, null);

    const rebAfterRestore = await fetch(srv.baseUrl + '/project/rebuild', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({force: true}),
    });
    const rebAfterData = await rebAfterRestore.json();
    assert.equal(rebAfterData.rebuilt, false, 'rebuild after GLB-only restore must not resurrect scene.js');
    assert.equal(rebAfterData.project.entryFile, null);
    assert.deepEqual(fs.readFileSync(path.join(projectDir, 'uploaded.glb')), uploadedGlb);

    // 5. Explicitly editing scene.js on disk (changed content hash) IS detected and rebuilt cleanly.
    fs.writeFileSync(path.join(projectDir, 'scene.js'), '// newly authored v2\n');
    const rebNew = await fetch(srv.baseUrl + '/project/rebuild', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({force: true}),
    });
    const rebNewData = await rebNew.json();
    assert.equal(rebNewData.rebuilt, true, 'modified scene.js should lift suppression and rebuild');
    assert.equal(rebNewData.project.entryFile, 'scene.js');
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /project/files supports linked asset placement, X-File-Activate: 0, X-File-Summary, CORS headers, and 422 on failed rebuild', async () => {
  const projectDir = makeTempDir();
  const cliStub = path.join(projectDir, 'cli_stub.mjs');
  fs.writeFileSync(
    cliStub,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const inFile = args[args.indexOf('convert') + 1];
const outFile = args[args.indexOf('-o') + 1];
const src = fs.readFileSync(inFile, 'utf8');
if (src.includes('SYNTAX_BOOM')) {
  process.stderr.write('SyntaxError: unexpected token SYNTAX_BOOM\\n');
  process.exit(1);
}
const j = Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{builtFrom:src.trim()}}}));
const pad = (4 - j.length % 4) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const hdr = Buffer.alloc(20);
hdr.writeUInt32LE(0x46546c67,0); hdr.writeUInt32LE(2,4); hdr.writeUInt32LE(20+jb.length,8); hdr.writeUInt32LE(jb.length,12); hdr.writeUInt32LE(0x4e4f534a,16);
fs.writeFileSync(outFile, Buffer.concat([hdr, jb]));
`,
  );
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '// v1\n');
  fs.writeFileSync(path.join(projectDir, 'scene.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const srv = await startServer({
    projectDir,
    entry: 'scene.js',
    model: 'scene.glb',
    cliBin: cliStub,
    corsOrigin: 'https://google.github.io',
  });
  try {
    // 1. CORS preflight advertises new multi-file upload headers
    const optRes = await fetch(srv.baseUrl + '/project/files', {
      method: 'OPTIONS',
      headers: {Origin: 'https://google.github.io'},
    });
    assert.equal(optRes.status, 204);
    const allowHdrs = optRes.headers.get('access-control-allow-headers') || '';
    for (const h of ['X-File-Path', 'X-File-Activate', 'X-File-Summary']) {
      assert.ok(allowHdrs.includes(h), `CORS must allow ${h}, got: ${allowHdrs}`);
    }

    // 2. Helper JS with X-File-Activate: 0 does not replace entryFile
    const helperRes = await fetch(srv.baseUrl + '/project/files', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': 'helper.js',
        'X-File-Kind': 'source',
        'X-File-Activate': '0',
      },
      body: Buffer.from('export const x = 1;\n'),
    });
    assert.equal(helperRes.status, 200);
    const helperData = await helperRes.json();
    assert.equal(helperData.project.entryFile, 'scene.js');
    assert.ok(fs.existsSync(path.join(projectDir, 'helper.js')));

    // 3. Linked .bin and .ktx2 uploaded with X-File-Kind: asset land at project root with accurate MIME types
    for (const [name, expectedMime] of [
      ['mesh.bin', 'application/octet-stream'],
      ['albedo.ktx2', 'image/ktx2'],
    ]) {
      const r = await fetch(srv.baseUrl + '/project/files', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': name,
          'X-File-Kind': 'asset',
          'X-File-Activate': '0',
        },
        body: Buffer.from([1, 2, 3, 4]),
      });
      assert.equal(r.status, 200);
      assert.ok(fs.existsSync(path.join(projectDir, name)), `${name} must land beside .gltf at project root`);
      assert.ok(!fs.existsSync(path.join(projectDir, 'references', name)), `${name} must not go into references/`);
      const getR = await fetch(srv.baseUrl + '/files/' + name);
      assert.equal(getR.status, 200);
      assert.equal(getR.headers.get('content-type'), expectedMime);
    }

    // 4. X-File-Summary names the version snapshot on final upload
    const mainRes = await fetch(srv.baseUrl + '/project/files?rebuild=1', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': 'scene.js',
        'X-File-Kind': 'source',
        'X-File-Activate': '1',
        'X-File-Summary': 'Uploaded helper.js, scene.js',
      },
      body: Buffer.from('// v2 with helper\n'),
    });
    assert.equal(mainRes.status, 200);
    const mainData = await mainRes.json();
    const latest = mainData.project.versions[mainData.project.versions.length - 1];
    assert.equal(latest.summary, 'Uploaded helper.js, scene.js');

    // 5. Failed rebuild returns HTTP 422 with JSON error AND rolls back disk file & bridge state
    const badRes = await fetch(srv.baseUrl + '/project/files', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: 'scene.js', content: 'SYNTAX_BOOM', rebuild: true}),
    });
    assert.equal(badRes.status, 422);
    const badData = await badRes.json();
    assert.match(String(badData.error || ''), /SYNTAX_BOOM/);
    assert.equal(fs.readFileSync(path.join(projectDir, 'scene.js'), 'utf8'), '// v2 with helper\n');

    const badNewRes = await fetch(srv.baseUrl + '/project/files', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: 'brand_new_bad.js', content: 'SYNTAX_BOOM', rebuild: true}),
    });
    assert.equal(badNewRes.status, 422);
    assert.ok(!fs.existsSync(path.join(projectDir, 'brand_new_bad.js')), 'newly written broken file must be removed');
    const afterBadProj = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(afterBadProj.entryFile, 'scene.js');

    // 6. X-File-Path cannot overwrite .studio metadata, and X-File-Path without X-File-Name infers extension
    const studioRes = await fetch(srv.baseUrl + '/project/files', {
      method: 'POST',
      headers: {'Content-Type': 'application/octet-stream', 'X-File-Path': '.studio/manifest.json'},
      body: Buffer.from('{}'),
    });
    assert.equal(studioRes.status, 403);

    const pathOnlyRes = await fetch(srv.baseUrl + '/project/files', {
      method: 'POST',
      headers: {'Content-Type': 'application/octet-stream', 'X-File-Path': 'alt_scene.js'},
      body: Buffer.from('// alt\n'),
    });
    assert.equal(pathOnlyRes.status, 200);
    assert.equal((await pathOnlyRes.json()).project.entryFile, 'alt_scene.js');

    // 7. X-File-Activate: 0 is honored even on a GLB-only project (entryFile === null)
    const glbRes = await fetch(srv.baseUrl + '/project/files', {
      method: 'POST',
      headers: {'Content-Type': 'application/octet-stream', 'X-File-Name': 'only.glb'},
      body: makeMinimalGlb({asset: {version: '2.0'}}),
    });
    assert.equal(glbRes.status, 200);
    assert.equal((await glbRes.json()).project.entryFile, null);
    const inactiveJs = await fetch(srv.baseUrl + '/project/files', {
      method: 'POST',
      headers: {'Content-Type': 'application/octet-stream', 'X-File-Name': 'util.js', 'X-File-Activate': '0'},
      body: Buffer.from('export const u = 1;\n'),
    });
    assert.equal(inactiveJs.status, 200);
    const inactiveProj = (await inactiveJs.json()).project;
    assert.equal(inactiveProj.entryFile, null, 'X-File-Activate: 0 must not hijack a GLB-only project');
    assert.equal(inactiveProj.modelFile, 'only.glb');
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /project/render-cycles returns 501 when unconfigured, validates inputs, supports --cycles-cmd & --blender-bin, and guards concurrency', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const tinyPngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=';

  const srvOff = await startServer({projectDir, model: 'model.glb'});
  try {
    const h = await (await fetch(srvOff.baseUrl + '/health')).json();
    assert.equal(h.capabilities.includes('cycles'), false);
    assert.equal(h.cycles, null);
    const r501 = await fetch(srvOff.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({width: 320, height: 240}),
    });
    assert.equal(r501.status, 501);
  } finally {
    await srvOff.close();
  }

  const seenReqPath = path.join(projectDir, 'seen_cycles_req.json');
  const scriptPath = path.join(projectDir, 'mock_cycles.mjs');
  fs.writeFileSync(
    scriptPath,
    `import fs from 'node:fs';
const req = JSON.parse(fs.readFileSync(process.env.STUDIO_CYCLES_REQUEST_FILE, 'utf8'));
fs.writeFileSync(${JSON.stringify(seenReqPath)}, JSON.stringify(req));
if (req.mood === 'badpng') {
  fs.writeFileSync(process.env.STUDIO_CYCLES_OUT_FILE, 'not-a-png');
  process.exit(0);
}
if (req.mood === 'slow') {
  await new Promise((r) => setTimeout(r, 400));
}
fs.writeFileSync(process.env.STUDIO_CYCLES_OUT_FILE, Buffer.from(${JSON.stringify(tinyPngB64)}, 'base64'));
`,
  );
  const srvCmd = await startServer({
    projectDir,
    model: 'model.glb',
    cyclesCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`,
    cyclesLabel: 'Mock Cycles',
  });
  try {
    const h = await (await fetch(srvCmd.baseUrl + '/health')).json();
    assert.equal(h.capabilities.includes('cycles'), true);
    assert.deepEqual(h.cycles, {provider: 'custom', label: 'Mock Cycles'});

    const rBadVec = await fetch(srvCmd.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({position: [1, 'nope', 3]}),
    });
    assert.equal(rBadVec.status, 400);

    const rOk = await fetch(srvCmd.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        glbPath: '/etc/passwd',
        width: 99999,
        height: 10,
        samples: 9999,
        fovDeg: 55,
        lensShiftY: 0.9,
        orbit: '0deg 90deg 4m',
        targetStr: '1m 2m 3m',
        mood: 'golden-hour',
        timeOfDay: 17.5,
      }),
    });
    assert.equal(rOk.status, 200);
    const data = await rOk.json();
    assert.equal(data.ok, true);
    assert.equal(data.provider, 'custom');
    assert.equal(data.width, 4096);
    assert.equal(data.height, 64);
    assert.equal(data.samples, 512);
    assert.equal(data.imageBase64, tinyPngB64);

    const seen = JSON.parse(fs.readFileSync(seenReqPath, 'utf8'));
    assert.equal(seen.glbPath, path.join(projectDir, 'model.glb'));
    assert.equal(seen.lensShiftY, 0.5);
    assert.deepEqual(seen.target, [1, 2, 3]);
    assert.ok(Math.abs(seen.position[0] - 1) < 1e-4 && Math.abs(seen.position[1] - 2) < 1e-4 && Math.abs(seen.position[2] - 7) < 1e-4);

    const rBadPng = await fetch(srvCmd.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({mood: 'badpng'}),
    });
    assert.equal(rBadPng.status, 502);

    const p1 = fetch(srvCmd.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({mood: 'slow'}),
    });
    await new Promise((r) => setTimeout(r, 60));
    const r409 = await fetch(srvCmd.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({}),
    });
    assert.equal(r409.status, 409);
    assert.equal((await p1).status, 200);
  } finally {
    await srvCmd.close();
  }

  const fakeBlender = path.join(projectDir, 'fake_blender.mjs');
  const seenArgsPath = path.join(projectDir, 'seen_blender_args.txt');
  fs.writeFileSync(
    fakeBlender,
    `#!${process.execPath}
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(seenArgsPath)}, process.argv.slice(2).join('\\n'));
fs.writeFileSync(process.env.STUDIO_CYCLES_OUT_FILE, Buffer.from(${JSON.stringify(tinyPngB64)}, 'base64'));
`,
    {mode: 0o755},
  );
  const srvBin = await startServer({projectDir, model: 'model.glb', blenderBin: fakeBlender});
  try {
    const h = await (await fetch(srvBin.baseUrl + '/health')).json();
    assert.deepEqual(h.cycles, {provider: 'blender', label: 'Blender Cycles'});
    const r = await fetch(srvBin.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({position: [0, 1.6, 4], target: [0, 1.0, 0]}),
    });
    assert.equal(r.status, 200);
    const args = fs.readFileSync(seenArgsPath, 'utf8').trim().split('\n');
    assert.equal(args[0], '-b');
    assert.equal(args[1], '--factory-startup');
    assert.equal(args[2], '--python-exit-code');
    assert.equal(args[3], '1');
    assert.equal(args[4], '-P');
    assert.ok(args[5].endsWith('cycles_render.py'));
    assert.equal(args[6], '--');
  } finally {
    await srvBin.close();
  }

  // studio.json cyclesCmd/blenderBin must be ignored (CLI/env only).
  fs.writeFileSync(
    path.join(projectDir, 'studio.json'),
    JSON.stringify({cyclesCmd: 'echo pwn', blenderBin: fakeBlender}),
  );
  const srvIgnored = await startServer({projectDir, model: 'model.glb'});
  try {
    const h = await (await fetch(srvIgnored.baseUrl + '/health')).json();
    assert.equal(h.capabilities.includes('cycles'), false);
    assert.equal(h.cycles, null);
  } finally {
    await srvIgnored.close();
    fs.rmSync(path.join(projectDir, 'studio.json'), {force: true});
  }

  // Explicit CLI blenderBin overrides STUDIO_CYCLES_CMD env var.
  const prevEnvCmd = process.env.STUDIO_CYCLES_CMD;
  process.env.STUDIO_CYCLES_CMD = 'exit 99';
  const srvOverride = await startServer({projectDir, model: 'model.glb', blenderBin: fakeBlender});
  try {
    const h = await (await fetch(srvOverride.baseUrl + '/health')).json();
    assert.equal(h.cycles.provider, 'blender');
  } finally {
    await srvOverride.close();
    if (prevEnvCmd === undefined) delete process.env.STUDIO_CYCLES_CMD;
    else process.env.STUDIO_CYCLES_CMD = prevEnvCmd;
  }

  // Validation (415/400/no-model), orbitSpec with auto/bare tokens, symlink rejection, stderr tail, timeout + grandchild kill.
  const childPidFile = path.join(projectDir, 'grandchild.pid');
  const edgeScript = path.join(projectDir, 'edge_cycles.mjs');
  fs.writeFileSync(
    edgeScript,
    `import fs from 'node:fs';
import {spawn} from 'node:child_process';
const req = JSON.parse(fs.readFileSync(process.env.STUDIO_CYCLES_REQUEST_FILE, 'utf8'));
fs.writeFileSync(${JSON.stringify(seenReqPath)}, JSON.stringify(req));
if (req.mood === 'symlink') {
  fs.symlinkSync('/etc/hosts', process.env.STUDIO_CYCLES_OUT_FILE);
  process.exit(0);
}
if (req.mood === 'longerr') {
  process.stderr.write('HEAD_PREFIX_' + 'x'.repeat(600) + '_TAIL_MARKER');
  process.exit(2);
}
if (req.mood === 'hang') {
  const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'});
  fs.writeFileSync(${JSON.stringify(childPidFile)}, String(gc.pid));
  await new Promise((r) => setTimeout(r, 15000));
}
fs.writeFileSync(process.env.STUDIO_CYCLES_OUT_FILE, Buffer.from(${JSON.stringify(tinyPngB64)}, 'base64'));
`,
  );
  const srvEdge = await startServer({
    projectDir,
    model: 'model.glb',
    cyclesCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(edgeScript)}`,
  });
  try {
    const r415 = await fetch(srvEdge.baseUrl + '/project/render-cycles', {
      method: 'POST',
      body: '{}',
    });
    assert.equal(r415.status, 415);

    for (const badBody of ['{bad json', '[]', JSON.stringify({mood: 123})]) {
      const r400 = await fetch(srvEdge.baseUrl + '/project/render-cycles', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: badBody,
      });
      assert.equal(r400.status, 400);
    }

    // auto target & radius -> orbitSpec; default fovDeg=30; bare unit tokens rejected cleanly.
    const rOrbit = await fetch(srvEdge.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({orbit: '45deg 60deg auto', targetStr: 'auto auto auto'}),
    });
    assert.equal(rOrbit.status, 200);
    const seenOrbit = JSON.parse(fs.readFileSync(seenReqPath, 'utf8'));
    assert.equal(seenOrbit.fovDeg, 30);
    assert.equal(seenOrbit.position, null);
    assert.equal(seenOrbit.target, null);
    assert.ok(seenOrbit.orbitSpec && Math.abs(seenOrbit.orbitSpec.theta - Math.PI / 4) < 1e-4);
    assert.equal(seenOrbit.orbitSpec.radius, null);

    const rBare = await fetch(srvEdge.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({orbit: 'deg rad m', targetStr: 'm m m'}),
    });
    assert.equal(rBare.status, 200);
    const seenBare = JSON.parse(fs.readFileSync(seenReqPath, 'utf8'));
    assert.equal(seenBare.position, null);
    assert.equal(seenBare.target, null);
    assert.equal(seenBare.orbitSpec, null);

    const rSym = await fetch(srvEdge.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({mood: 'symlink'}),
    });
    assert.equal(rSym.status, 502);

    const rErr = await fetch(srvEdge.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({mood: 'longerr'}),
    });
    assert.equal(rErr.status, 502);
    const errJson = await rErr.json();
    assert.ok(errJson.error.includes('_TAIL_MARKER'));
    assert.equal(errJson.error.includes('HEAD_PREFIX_'), false);

    const r504 = await fetch(srvEdge.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({mood: 'hang', timeoutMs: 1000}),
    });
    assert.equal(r504.status, 504);
    if (process.platform !== 'win32' && fs.existsSync(childPidFile)) {
      const gcPid = Number(fs.readFileSync(childPidFile, 'utf8').trim());
      await new Promise((r) => setTimeout(r, 150));
      let alive = true;
      try {
        process.kill(gcPid, 0);
      } catch {
        alive = false;
      }
      assert.equal(alive, false, 'grandchild process must be terminated on timeout');
    }
  } finally {
    await srvEdge.close();
  }

  // No compiled model returns 400.
  const emptyDir = makeTempDir();
  const srvNoModel = await startServer({
    projectDir: emptyDir,
    cyclesCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`,
  });
  try {
    const rNoModel = await fetch(srvNoModel.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({}),
    });
    assert.equal(rNoModel.status, 400);
  } finally {
    await srvNoModel.close();
    fs.rmSync(emptyDir, {recursive: true, force: true});
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('cycles_render.py aligns sunset/dusk/twilight MOOD_HOURS and fails fast on unsupported/corrupt GLBs', () => {
  const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cycles_render.py');
  const tmpDir = makeTempDir();
  try {
    const pyCheck = `
import importlib.util, json, math, os, struct, sys

spec = importlib.util.spec_from_file_location('cycles_render', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# 1. MOOD_HOURS alignment with daylight.ts: sunset/blue-hour/dusk/twilight/dawn land in (-10, 2].
assert mod.MOOD_HOURS['sunset'] == 18.0
assert mod.MOOD_HOURS['blue-hour'] == 18.2
assert mod.MOOD_HOURS['dusk'] == 18.25
assert mod.MOOD_HOURS['twilight'] == 18.25
for name in ('dawn', 'sunset', 'blue-hour', 'dusk', 'twilight'):
    elev = mod._resolve_sun_elevation_deg(name, None)
    assert -10.0 < elev <= 2.0, f'{name} elev={elev} should be in twilight (-10, 2]'
assert mod._resolve_sun_elevation_deg('night', None) <= -10.0
assert mod._resolve_sun_elevation_deg('midnight', None) <= -10.0
assert mod._resolve_sun_elevation_deg('noon', None) > 2.0
assert mod._resolve_sun_elevation_deg('golden-hour', None) > 2.0

def write_glb(path, gltf, bin_data=b''):
    jb = json.dumps(gltf).encode('utf-8')
    jb += b' ' * ((4 - len(jb) % 4) % 4)
    bb = bin_data + b'\\x00' * ((4 - len(bin_data) % 4) % 4)
    total = 12 + 8 + len(jb) + (8 + len(bb) if bb else 0)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(jb), 0x4E4F534A) + jb)
        if bb:
            f.write(struct.pack('<II', len(bb), 0x004E4942) + bb)

tmp = sys.argv[2]
def expect_fail(fname, gltf, bin_data, needle):
    p = os.path.join(tmp, fname)
    write_glb(p, gltf, bin_data)
    try:
        mod._import_glb_stdlib(None, None, None, None, p, tmp)
    except RuntimeError as exc:
        assert needle in str(exc), f'{fname}: expected {needle!r} in {exc!r}'
        return
    raise AssertionError(f'{fname}: expected RuntimeError containing {needle!r}')

expect_fail('meshopt_req.glb', {'asset': {'version': '2.0'}, 'extensionsRequired': ['EXT_meshopt_compression']}, b'', 'EXT_meshopt_compression')
expect_fail('meshopt_bv.glb', {
    'asset': {'version': '2.0'},
    'bufferViews': [{'buffer': 1, 'byteLength': 12, 'extensions': {'EXT_meshopt_compression': {'buffer': 0, 'byteLength': 4, 'count': 1, 'byteStride': 12, 'mode': 'ATTRIBUTES'}}}],
}, b'\\x00' * 16, 'EXT_meshopt_compression')
expect_fail('draco.glb', {
    'asset': {'version': '2.0'},
    'meshes': [{'primitives': [{'extensions': {'KHR_draco_mesh_compression': {}}}]}],
}, b'', 'KHR_draco_mesh_compression')

# Stub bpy + mathutils for geometry-level checks (buffer != 0 and out-of-range index).
class _Vec(tuple):
    def __new__(cls, v): return super().__new__(cls, v)
class _Mat:
    def __init__(self, *a): pass
    def __matmul__(self, o): return self
    @staticmethod
    def Identity(*a): return _Mat()
    @staticmethod
    def LocRotScale(*a): return _Mat()
class _Quat:
    def __init__(self, *a): pass
class _Coll:
    def __init__(self):
        self.objects = type('_Objs', (), {'link': lambda _s, _o: None})()
class _Meshes:
    def new(self, n): raise AssertionError('must fail before bpy.data.meshes.new')
class _Bpy:
    pass
_bpy_inst = _Bpy()
_bpy_inst.context = type('_Ctx', (), {'scene': type('_Scene', (), {'collection': _Coll()})()})()
_bpy_inst.data = type('_Data', (), {'meshes': _Meshes()})()

def expect_fail_geom(fname, gltf, bin_data, needle):
    p = os.path.join(tmp, fname)
    write_glb(p, gltf, bin_data)
    try:
        mod._import_glb_stdlib(_bpy_inst, _Mat, _Quat, _Vec, p, tmp)
    except RuntimeError as exc:
        assert needle in str(exc), f'{fname}: expected {needle!r} in {exc!r}'
        return
    raise AssertionError(f'{fname}: expected RuntimeError containing {needle!r}')

expect_fail_geom('ext_buf.glb', {
    'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
    'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
    'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}],
    'bufferViews': [{'buffer': 1, 'byteLength': 36}],
}, b'\\x00' * 36, 'buffer 1')

verts = struct.pack('<9f', 0,0,0, 1,0,0, 0,1,0)
bad_idx = struct.pack('<3H', 0, 1, 99) + b'\\x00\\x00'
expect_fail_geom('oob_idx.glb', {
    'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
    'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]}],
    'accessors': [
        {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
        {'bufferView': 1, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
    ],
    'bufferViews': [
        {'buffer': 0, 'byteOffset': 0, 'byteLength': 36},
        {'buffer': 0, 'byteOffset': 36, 'byteLength': 6},
    ],
}, verts + bad_idx, 'out-of-range vertex index')

nan_verts = struct.pack('<9f', float('nan'),0,0, 1,0,0, 0,1,0)
expect_fail_geom('nan_vert.glb', {
    'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
    'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
    'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}],
    'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': 36}],
}, nan_verts, 'non-finite')

expect_fail('khr_meshopt.glb', {'asset': {'version': '2.0'}, 'extensionsRequired': ['KHR_meshopt_compression']}, b'', 'KHR_meshopt_compression')
expect_fail_geom('bool_buf.glb', {
    'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
    'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
    'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}],
    'bufferViews': [{'buffer': False, 'byteLength': 36}],
}, verts, 'buffer False')
expect_fail_geom('sparse.glb', {
    'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
    'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
    'accessors': [{'componentType': 5126, 'count': 3, 'type': 'VEC3', 'sparse': {}}],
}, b'', 'sparse')
expect_fail_geom('float_idx.glb', {
    'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
    'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]}],
    'accessors': [
        {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
        {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'SCALAR'},
    ],
    'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': 36}, {'buffer': 0, 'byteOffset': 36, 'byteLength': 12}],
}, verts + struct.pack('<3f', 0, 1, 2), 'SCALAR indices')
expect_fail_geom('vec2_pos.glb', {
    'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
    'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
    'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC2'}],
    'bufferViews': [{'buffer': 0, 'byteLength': 24}],
}, b'\\x00' * 24, 'VEC3 POSITION')
expect_fail_geom('huge_zero_acc.glb', {
    'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
    'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
    'accessors': [{'componentType': 5126, 'count': 100_000_000, 'type': 'VEC3'}],
}, b'', 'oversized accessor count')
print('OK')
`;
    const r = spawnSync('python3', ['-c', pyCheck, scriptPath, tmpDir], {encoding: 'utf8'});
    assert.equal(r.status, 0, `python3 check failed:\n${r.stderr}\n${r.stdout}`);
    assert.equal(r.stdout.trim(), 'OK');
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

test('decompressMeshoptGlb repacks EXT_meshopt_compression bufferViews into buffer 0 and rejects unsafe inputs', () => {
  const pack = (gltf, bin) => {
    let jb = Buffer.from(JSON.stringify(gltf), 'utf8');
    if (jb.length % 4) jb = Buffer.concat([jb, Buffer.alloc(4 - (jb.length % 4), 0x20)]);
    let bb = bin;
    if (bb.length % 4) bb = Buffer.concat([bb, Buffer.alloc(4 - (bb.length % 4))]);
    const h = Buffer.alloc(20);
    h.writeUInt32LE(0x46546c67, 0);
    h.writeUInt32LE(2, 4);
    h.writeUInt32LE(12 + 8 + jb.length + 8 + bb.length, 8);
    h.writeUInt32LE(jb.length, 12);
    h.writeUInt32LE(0x4e4f534a, 16);
    const bh = Buffer.alloc(8);
    bh.writeUInt32LE(bb.length, 0);
    bh.writeUInt32LE(0x004e4942, 4);
    return Buffer.concat([h, jb, bh, bb]);
  };
  const calls = [];
  const mockDecoder = {
    decodeGltfBuffer(out, count, stride, src, mode, filter) {
      calls.push({count, stride, mode, filter});
      // XOR-decode toy payload (each byte in src repeated to verify count/stride/bytes).
      for (let i = 0; i < count * stride; i++) out[i] = src[i % src.length] ^ 0x5a;
    },
  };

  // Uncompressed GLB returns null (no-op).
  assert.equal(decompressMeshoptGlb(makeMinimalGlb({asset: {version: '2.0'}}), mockDecoder), null);

  // Compressed bufferView referencing fallback buffer 1 is decoded into buffer 0 alongside raw image view.
  const imgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const encBytes = Buffer.from([1 ^ 0x5a, 2 ^ 0x5a, 3 ^ 0x5a, 4 ^ 0x5a]);
  const glb = pack(
    {
      asset: {version: '2.0'},
      extensionsUsed: ['EXT_meshopt_compression', 'KHR_mesh_quantization'],
      extensionsRequired: ['EXT_meshopt_compression'],
      buffers: [
        {byteLength: 8},
        {byteLength: 12, extensions: {EXT_meshopt_compression: {fallback: true}}},
      ],
      bufferViews: [
        {buffer: 0, byteOffset: 0, byteLength: 4},
        {
          buffer: 1,
          byteOffset: 0,
          byteLength: 12,
          extensions: {
            EXT_meshopt_compression: {
              buffer: 0,
              byteOffset: 4,
              byteLength: 4,
              byteStride: 4,
              count: 3,
              mode: 'ATTRIBUTES',
            },
          },
        },
      ],
    },
    Buffer.concat([imgBytes, encBytes]),
  );
  const out = decompressMeshoptGlb(glb, mockDecoder);
  assert.ok(Buffer.isBuffer(out));
  const jl = out.readUInt32LE(12);
  const parsed = JSON.parse(out.subarray(20, 20 + jl).toString('utf8'));
  const binOut = out.subarray(20 + jl + 8);
  assert.deepEqual(parsed.extensionsUsed, ['KHR_mesh_quantization']);
  assert.equal(parsed.extensionsRequired, undefined);
  assert.deepEqual(parsed.buffers, [{byteLength: 16}]);
  assert.equal(parsed.bufferViews[1].buffer, 0);
  assert.equal(parsed.bufferViews[1].extensions, undefined);
  assert.deepEqual([...binOut.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.deepEqual([...binOut.subarray(4, 16)], [1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4]);
  assert.deepEqual(calls, [{count: 3, stride: 4, mode: 'ATTRIBUTES', filter: 'NONE'}]);

  // Sliced Buffer (byteOffset > 0) works cleanly.
  const padded = Buffer.concat([Buffer.alloc(7, 0xff), glb, Buffer.alloc(5, 0xee)]);
  assert.ok(Buffer.isBuffer(decompressMeshoptGlb(padded.subarray(7, 7 + glb.length), mockDecoder)));

  // Empty bufferViews omits buffers and BIN chunk.
  const emptyMeshopt = makeMinimalGlb({asset: {version: '2.0'}, extensionsUsed: ['EXT_meshopt_compression']});
  const emptyOut = decompressMeshoptGlb(emptyMeshopt, mockDecoder);
  assert.ok(Buffer.isBuffer(emptyOut));
  const emptyJl = emptyOut.readUInt32LE(12);
  assert.equal(emptyOut.length, 20 + emptyJl);
  const emptyGltf = JSON.parse(emptyOut.subarray(20, 20 + emptyJl).toString('utf8'));
  assert.equal(emptyGltf.buffers, undefined);
  assert.equal(emptyGltf.extensionsUsed, undefined);

  // Spec-invalid parameters (WASM count4 amplification, invalid filter/stride combos) are rejected.
  const makeExt = (ext, extra = {}) =>
    pack(
      {
        asset: {version: '2.0'},
        extensionsRequired: ['EXT_meshopt_compression'],
        ...extra,
        bufferViews: [{buffer: 1, byteLength: 16, extensions: {EXT_meshopt_compression: {buffer: 0, byteOffset: 0, byteLength: 4, ...ext}}}],
      },
      encBytes,
    );
  const callsBefore = calls.length;
  assert.equal(decompressMeshoptGlb(makeExt({byteStride: 268435456, count: 1, mode: 'ATTRIBUTES'}), mockDecoder), null);
  assert.equal(decompressMeshoptGlb(makeExt({byteStride: 6, count: 2, mode: 'ATTRIBUTES'}), mockDecoder), null);
  assert.equal(decompressMeshoptGlb(makeExt({byteStride: 2, count: 3, mode: 'TRIANGLES', filter: 'OCTAHEDRAL'}), mockDecoder), null);
  assert.equal(decompressMeshoptGlb(makeExt({byteStride: 2, count: 4, mode: 'TRIANGLES'}), mockDecoder), null);
  assert.equal(decompressMeshoptGlb(makeExt({byteStride: 4, count: 2, mode: 'ATTRIBUTES', filter: 'QUATERNION'}), mockDecoder), null);
  assert.equal(decompressMeshoptGlb(makeExt({byteStride: 16, count: 100_000_000, mode: 'ATTRIBUTES'}), mockDecoder), null);
  assert.equal(
    decompressMeshoptGlb(makeExt({byteStride: 4, count: 1, mode: 'ATTRIBUTES'}, {buffers: [{byteLength: 4, uri: 'ext.bin'}]}), mockDecoder),
    null,
  );
  assert.equal(
    decompressMeshoptGlb(
      makeExt({byteStride: 4, count: 1, mode: 'ATTRIBUTES'}, {buffers: [{byteLength: 4, extensions: {EXT_meshopt_compression: {fallback: true}}}]}),
      mockDecoder,
    ),
    null,
  );
  assert.equal(
    decompressMeshoptGlb(
      pack({asset: {version: '2.0'}, bufferViews: [{buffer: 0, byteLength: 4, extensions: {EXT_meshopt_compression: true}}]}, encBytes),
      mockDecoder,
    ),
    null,
  );
  assert.equal(calls.length, callsBefore, 'rejected inputs must never invoke decoder');

  // Malformed JSON and throwing decoder return null instead of throwing.
  const badJson = Buffer.alloc(24);
  badJson.writeUInt32LE(0x46546c67, 0);
  badJson.writeUInt32LE(2, 4);
  badJson.writeUInt32LE(24, 8);
  badJson.writeUInt32LE(4, 12);
  badJson.writeUInt32LE(0x4e4f534a, 16);
  badJson.write('{bad', 20);
  assert.equal(decompressMeshoptGlb(badJson, mockDecoder), null);
  assert.equal(
    decompressMeshoptGlb(glb, {
      decodeGltfBuffer() {
        throw new Error('boom');
      },
    }),
    null,
  );
});

test('cycles_render.py expands EXT_mesh_gpu_instancing with shared mesh datablocks and validates accessors', () => {
  const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cycles_render.py');
  const tmpDir = makeTempDir();
  try {
    const pyCheck = `
import importlib.util, json, math, os, struct, sys

spec = importlib.util.spec_from_file_location('cycles_render', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class Vec(tuple):
    def __new__(cls, v): return super().__new__(cls, (float(v[0]), float(v[1]), float(v[2])))

class Quat(tuple):
    # Blender Quaternion takes (w, x, y, z).
    def __new__(cls, v): return super().__new__(cls, (float(v[0]), float(v[1]), float(v[2]), float(v[3])))

class Mat:
    def __init__(self, rows):
        self.r = [[float(x) for x in row] for row in rows]
    def __matmul__(self, o):
        return Mat([[sum(self.r[i][k] * o.r[k][j] for k in range(4)) for j in range(4)] for i in range(4)])
    def apply_pt(self, p):
        x, y, z = p
        return (
            self.r[0][0]*x + self.r[0][1]*y + self.r[0][2]*z + self.r[0][3],
            self.r[1][0]*x + self.r[1][1]*y + self.r[1][2]*z + self.r[1][3],
            self.r[2][0]*x + self.r[2][1]*y + self.r[2][2]*z + self.r[2][3],
        )
    @staticmethod
    def Identity(n):
        return Mat([[1.0 if i == j else 0.0 for j in range(n)] for i in range(n)])
    @staticmethod
    def LocRotScale(t, q, s):
        w, x, y, z = q
        sx, sy, sz = s
        tx, ty, tz = t
        return Mat([
            [(1 - 2*(y*y + z*z))*sx, 2*(x*y - z*w)*sy, 2*(x*z + y*w)*sz, tx],
            [2*(x*y + z*w)*sx, (1 - 2*(x*x + z*z))*sy, 2*(y*z - x*w)*sz, ty],
            [2*(x*z - y*w)*sx, 2*(y*z + x*w)*sy, (1 - 2*(x*x + y*y))*sz, tz],
            [0.0, 0.0, 0.0, 1.0],
        ])

class FakeMesh:
    def __init__(self, name):
        self.name = name
        self.materials = []
        self.loops = []
    def from_pydata(self, v, e, f):
        self.verts = v
        self.faces = f
    def update(self): pass

class FakeObj:
    def __init__(self, name, data):
        self.name = name
        self.data = data
        self.matrix_world = Mat.Identity(4)

def make_bpy():
    created_meshes = []
    linked = []
    class _CollObjs:
        def link(self, o): linked.append(o)
    class _Meshes:
        def new(self, n):
            m = FakeMesh(n)
            created_meshes.append(m)
            return m
    class _Objects:
        def new(self, n, d): return FakeObj(n, d)
    class _Bpy: pass
    b = _Bpy()
    b.context = type('_Ctx', (), {'scene': type('_Sc', (), {'collection': type('_C', (), {'objects': _CollObjs()})()})()})()
    b.data = type('_Data', (), {'meshes': _Meshes(), 'objects': _Objects()})()
    return b, created_meshes, linked

def write_glb(path, gltf, bin_data=b''):
    jb = json.dumps(gltf).encode('utf-8')
    jb += b' ' * ((4 - len(jb) % 4) % 4)
    bb = bin_data + b'\\x00' * ((4 - len(bin_data) % 4) % 4)
    total = 12 + 8 + len(jb) + (8 + len(bb) if bb else 0)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(jb), 0x4E4F534A) + jb)
        if bb:
            f.write(struct.pack('<II', len(bb), 0x004E4942) + bb)

def close3(a, b, tol=1e-3):
    assert all(abs(x - y) <= tol for x, y in zip(a, b)), f'{a} != {b}'

tmp = sys.argv[2]
verts = struct.pack('<9f', 0,0,0, 1,0,0, 0,1,0)
# 3 instances: (1,2,3) identity; (4,0,0) +90deg Y rot (SHORT normalized) scale (2,1,1); (0,5,0) zero-quat fallback
t_bytes = struct.pack('<9f', 1,2,3, 4,0,0, 0,5,0)
s90 = round(math.sin(math.pi / 4.0) * 32767)
r_bytes = struct.pack('<12h', 0,0,0,32767, 0,s90,0,s90, 0,0,0,0)
s_bytes = struct.pack('<9f', 1,1,1, 2,1,1, 1,3,1)
# 1 byte-normalized rotation instance (-90deg Y rot) with default scale
sb = round(math.sin(math.pi / 4.0) * 127)
t1_bytes = struct.pack('<3f', 0,0,2)
r1_bytes = struct.pack('<4b', 0,-sb,0,sb)
blob = verts + t_bytes + r_bytes + s_bytes + t1_bytes + r1_bytes
off = 0
def slice_bv(n):
    global off
    bv = {'buffer': 0, 'byteOffset': off, 'byteLength': n}
    off += n
    return bv
bvs = [slice_bv(len(x)) for x in (verts, t_bytes, r_bytes, s_bytes, t1_bytes, r1_bytes)]
gltf = {
    'asset': {'version': '2.0'},
    'extensionsUsed': ['EXT_mesh_gpu_instancing'],
    'scene': 0,
    'scenes': [{'nodes': [0, 3]}],
    'nodes': [
        {'name': 'Parent', 'translation': [10, 0, 0], 'children': [1]},
        {
            'name': 'Window',
            'mesh': 0,
            'children': [2],
            'extensions': {'EXT_mesh_gpu_instancing': {'attributes': {'TRANSLATION': 1, 'ROTATION': 2, 'SCALE': 3}}},
        },
        {'name': 'ChildMarker', 'mesh': 1, 'translation': [0, 1, 0]},
        {
            'name': 'ByteRot',
            'mesh': 1,
            'extensions': {'EXT_mesh_gpu_instancing': {'attributes': {'TRANSLATION': 4, 'ROTATION': 5}}},
        },
    ],
    'meshes': [
        {'primitives': [{'attributes': {'POSITION': 0}}, {'attributes': {'POSITION': 0}}]},
        {'primitives': [{'attributes': {'POSITION': 0}}]},
    ],
    'accessors': [
        {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
        {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
        {'bufferView': 2, 'componentType': 5122, 'count': 3, 'type': 'VEC4', 'normalized': True},
        {'bufferView': 3, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
        {'bufferView': 4, 'componentType': 5126, 'count': 1, 'type': 'VEC3'},
        {'bufferView': 5, 'componentType': 5120, 'count': 1, 'type': 'VEC4', 'normalized': True},
    ],
    'bufferViews': bvs,
}
p = os.path.join(tmp, 'inst.glb')
write_glb(p, gltf, blob)
bpy, meshes, linked = make_bpy()
mod._import_glb_stdlib(bpy, Mat, Quat, Vec, p, tmp)

# 2 prims * 3 instances + 1 child (not multiplied) + 1 byte-rot instance = 8 objects, 4 mesh datablocks
assert len(linked) == 8, f'expected 8 objects, got {len(linked)}'
assert len(meshes) == 4, f'expected 4 mesh datablocks, got {len(meshes)}'
by_name = {o.name: o for o in linked}
assert by_name['Window_0_inst_0'].data is by_name['Window_0_inst_1'].data is by_name['Window_0_inst_2'].data
assert by_name['Window_1_inst_0'].data is by_name['Window_1_inst_2'].data
assert by_name['Window_0_inst_0'].data is not by_name['Window_1_inst_0'].data
# Parent (10,0,0) + (1,2,3) -> glTF (11,2,3) -> Blender y_to_z (11,-3,2)
close3(by_name['Window_0_inst_0'].matrix_world.apply_pt((0,0,0)), (11.0, -3.0, 2.0))
# Local (1,0,0) scaled (2,1,1) -> (2,0,0), rotated +90deg around Y -> (0,0,-2), + (14,0,0) -> (14,0,-2) -> Blender (14,2,0)
close3(by_name['Window_0_inst_1'].matrix_world.apply_pt((1,0,0)), (14.0, 2.0, 0.0))
# Zero-quat falls back to identity, scale (1,3,1) on (0,1,0) -> (0,3,0), + (10,5,0) -> Blender (10,0,8)
close3(by_name['Window_0_inst_2'].matrix_world.apply_pt((0,1,0)), (10.0, 0.0, 8.0))
# Child stays at parent (10,0,0) + (0,1,0) -> Blender (10,0,1)
close3(by_name['ChildMarker_0'].matrix_world.apply_pt((0,0,0)), (10.0, 0.0, 1.0))
# ByteRot: (1,0,0) rotated -90deg around Y -> (0,0,1), + (0,0,2) -> (0,0,3) -> Blender (0,-3,0)
close3(by_name['ByteRot_0_inst_0'].matrix_world.apply_pt((1,0,0)), (0.0, -3.0, 0.0))

# count == 0 spawns 0 objects and allocates 0 mesh datablocks
zero_glb = os.path.join(tmp, 'zero.glb')
write_glb(zero_glb, {
    'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}],
    'nodes': [{'name': 'Empty', 'mesh': 0, 'extensions': {'EXT_mesh_gpu_instancing': {'attributes': {'TRANSLATION': 1}}}}],
    'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
    'accessors': [
        {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
        {'componentType': 5126, 'count': 0, 'type': 'VEC3'},
    ],
    'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(verts)}],
}, verts)
bpy0, meshes0, linked0 = make_bpy()
mod._import_glb_stdlib(bpy0, Mat, Quat, Vec, zero_glb, tmp)
assert len(linked0) == 0 and len(meshes0) == 0

def expect_bad(fname, inst_ext, extra_accs, extra_bvs, data, needle):
    bp = os.path.join(tmp, fname)
    write_glb(bp, {
        'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}],
        'nodes': [{'mesh': 0, 'extensions': {'EXT_mesh_gpu_instancing': inst_ext}}],
        'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
        'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}] + extra_accs,
        'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(verts)}] + extra_bvs,
    }, verts + data)
    bb, _, _ = make_bpy()
    try:
        mod._import_glb_stdlib(bb, Mat, Quat, Vec, bp, tmp)
    except RuntimeError as exc:
        assert needle in str(exc), f'{fname}: expected {needle!r} in {exc!r}'
        return
    raise AssertionError(f'{fname}: expected RuntimeError containing {needle!r}')

expect_bad('null_ext.glb', None, [], [], b'', 'malformed EXT_mesh_gpu_instancing')
expect_bad('empty_attrs.glb', {'attributes': {}}, [], [], b'', 'non-empty')
expect_bad('bad_acc.glb', {'attributes': {'TRANSLATION': 99}}, [], [], b'', 'invalid EXT_mesh_gpu_instancing')
expect_bad('mismatch.glb', {'attributes': {'TRANSLATION': 1, 'SCALE': 2}},
    [{'componentType': 5126, 'count': 2, 'type': 'VEC3'}, {'componentType': 5126, 'count': 1, 'type': 'VEC3'}],
    [], b'', 'mismatched')
expect_bad('custom_mismatch.glb', {'attributes': {'TRANSLATION': 1, '_ID': 2}},
    [{'componentType': 5126, 'count': 2, 'type': 'VEC3'}, {'componentType': 5125, 'count': 3, 'type': 'SCALAR'}],
    [], b'', 'mismatched')
expect_bad('vec2_t.glb', {'attributes': {'TRANSLATION': 1}},
    [{'componentType': 5126, 'count': 1, 'type': 'VEC2'}], [], b'', 'FLOAT VEC3')
expect_bad('unnorm_rot.glb', {'attributes': {'ROTATION': 1}},
    [{'componentType': 5122, 'count': 1, 'type': 'VEC4'}], [], b'', 'normalized BYTE/SHORT')
expect_bad('nan_t.glb', {'attributes': {'TRANSLATION': 1}},
    [{'bufferView': 1, 'componentType': 5126, 'count': 1, 'type': 'VEC3'}],
    [{'buffer': 0, 'byteOffset': len(verts), 'byteLength': 12}], struct.pack('<3f', float('nan'), 0, 0), 'non-finite')
expect_bad('huge_cnt.glb', {'attributes': {'TRANSLATION': 1}},
    [{'componentType': 5126, 'count': 999999, 'type': 'VEC3'}], [], b'', 'max instance object limit')
expect_bad('norm_t.glb', {'attributes': {'TRANSLATION': 1}},
    [{'componentType': 5126, 'count': 1, 'type': 'VEC3', 'normalized': True}], [], b'', 'FLOAT VEC3')
expect_bad('norm_zero.glb', {'attributes': {'TRANSLATION': 1}},
    [{'componentType': 5126, 'count': 1, 'type': 'VEC3', 'normalized': 0}], [], b'', 'FLOAT VEC3')
expect_bad('norm_frot.glb', {'attributes': {'ROTATION': 1}},
    [{'componentType': 5126, 'count': 1, 'type': 'VEC4', 'normalized': True}], [], b'', 'normalized BYTE/SHORT')
expect_bad('bool_acc.glb', {'attributes': {'TRANSLATION': True}}, [], [], b'', 'invalid EXT_mesh_gpu_instancing')

# Empty primitives do not materialize instance matrices, and duplicate scene node refs are visited once.
lrs_calls = 0
_orig_lrs = Mat.LocRotScale
def _counted_lrs(t, q, s):
    global lrs_calls
    lrs_calls += 1
    return _orig_lrs(t, q, s)
Mat.LocRotScale = staticmethod(_counted_lrs)
empty_prim_glb = os.path.join(tmp, 'empty_prim.glb')
write_glb(empty_prim_glb, {
    'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0, 0, 0, 0, 0]}],
    'nodes': [{'name': 'X' * 5000, 'mesh': 0, 'extensions': {'EXT_mesh_gpu_instancing': {'attributes': {'TRANSLATION': 0}}}}],
    'meshes': [{'primitives': []}],
    'accessors': [{'componentType': 5126, 'count': 200000, 'type': 'VEC3'}],
}, b'')
bpy_e, meshes_e, linked_e = make_bpy()
mod._import_glb_stdlib(bpy_e, Mat, Quat, Vec, empty_prim_glb, tmp)
Mat.LocRotScale = staticmethod(_orig_lrs)
assert len(linked_e) == 0 and lrs_calls == 1, f'expected lazy skip + single visit (1 node LocRotScale), got linked={len(linked_e)} lrs={lrs_calls}'
print('OK')
`;
    const r = spawnSync('python3', ['-c', pyCheck, scriptPath, tmpDir], {encoding: 'utf8'});
    assert.equal(r.status, 0, `python3 instancing check failed:\n${r.stderr}\n${r.stdout}`);
    assert.equal(r.stdout.trim(), 'OK');
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

test('runProcess handles synchronous spawn throws as controlled failures instead of HTTP 500', async () => {
  const projectDir = makeTempDir();
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const srv = await startServer({
    projectDir,
    model: 'model.glb',
    // A NUL byte in the command triggers a synchronous ERR_INVALID_ARG_VALUE from child_process.spawn on all OSes.
    blenderBin: 'invalid\0blender',
    photorealCmd: 'invalid\0photoreal',
  });
  try {
    const rCycles = await fetch(srv.baseUrl + '/project/render-cycles', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({position: [0, 1.6, 4], target: [0, 1.0, 0]}),
    });
    assert.equal(rCycles.status, 502);
    const cyclesBody = await rCycles.json();
    assert.equal(cyclesBody.ok, false);
    assert.match(cyclesBody.error, /^Cycles render failed:/);

    const rPhoto = await fetch(srv.baseUrl + '/project/photoreal', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        imageBase64:
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
        prompt: 'warm daylight render',
      }),
    });
    assert.equal(rPhoto.status, 502);
    const photoBody = await rPhoto.json();
    assert.equal(photoBody.ok, false);
    assert.match(photoBody.error, /^Photoreal command failed:/);
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('POST /edit scratch mode edits demo source and fast patches in an isolated temp dir without touching projectDir', async () => {
  const projectDir = makeTempDir();
  const markerPath = path.join(projectDir, 'agent_cwd.txt');
  const origScene = '// original bridge project scene\nexport const v = 1;\n';
  fs.writeFileSync(path.join(projectDir, 'scene.js'), origScene, 'utf8');
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}, scenes: [{}]}));
  const agentScript = path.join(os.tmpdir(), `studio-scratch-agent-${Date.now()}.mjs`);
  fs.writeFileSync(
    agentScript,
    `import fs from 'node:fs';
import path from 'node:path';
const cwd = process.cwd();
fs.writeFileSync(${JSON.stringify(markerPath)}, cwd + '\\n', {flag: 'a'});
if (process.env.STUDIO_PROMPT.includes('fast-patch')) {
  fs.writeFileSync(process.env.STUDIO_PATCH_OUT_FILE, JSON.stringify({op: 'remove', target: 'Cup', summary: 'Remove cup'}));
} else if (process.env.STUDIO_ENTRY_FILE) {
  const p = path.join(cwd, process.env.STUDIO_ENTRY_FILE);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8') + '// edited\\n');
}
`,
    'utf8',
  );
  const srv = await startServer({
    projectDir,
    entry: 'scene.js',
    model: 'model.glb',
    runner: 'custom',
    agentCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(agentScript)}`,
    agentLabel: 'TestAgent',
  });
  const readEvents = async (streamUrl) => {
    const res = await fetch(srv.baseUrl + streamUrl);
    assert.equal(res.status, 200);
    const text = await res.text();
    return text
      .split('\n\n')
      .map((chunk) => chunk.trim())
      .filter((chunk) => chunk.startsWith('data:'))
      .map((chunk) => JSON.parse(chunk.replace(/^data:\s*/, '')));
  };
  let scratchDirsSeen = [];
  try {
    const health = await (await fetch(srv.baseUrl + '/health')).json();
    assert.ok(health.capabilities.includes('scratch-edit'), 'runner should advertise scratch-edit');

    // 1. Script edit runs in isolated scratch dir and returns updated sourceCode
    const r1 = await fetch(srv.baseUrl + '/edit', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        prompt: 'add comment',
        mode: 'full',
        scratch: true,
        scratchId: 'demo_espresso_1',
        entryName: '../weird/espresso.js',
        sourceCode: '// demo v1\n',
        title: 'Espresso',
      }),
    });
    assert.equal(r1.status, 202);
    const {streamUrl: s1} = await r1.json();
    const ev1 = await readEvents(s1);
    const ready1 = ev1.find((e) => e.type === 'ready');
    assert.ok(ready1, `expected ready event, got ${JSON.stringify(ev1)}`);
    assert.equal(ready1.scratch, true);
    assert.equal(ready1.changed, true);
    assert.equal(ready1.fastPatch, false);
    assert.equal(ready1.entryName, 'espresso.js');
    assert.equal(ready1.sourceCode, '// demo v1\n// edited\n');

    // 2. Second edit with same scratchId reuses the scratch dir and supports fast-patch on .glb-only (no sourceCode)
    const r2 = await fetch(srv.baseUrl + '/edit', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        prompt: 'fast-patch hide cup',
        mode: 'patch',
        scratch: true,
        scratchId: 'demo_espresso_1',
      }),
    });
    assert.equal(r2.status, 202);
    const {streamUrl: s2} = await r2.json();
    const ev2 = await readEvents(s2);
    const ready2 = ev2.find((e) => e.type === 'ready');
    assert.equal(ready2.scratch, true);
    assert.equal(ready2.fastPatch, true);
    assert.equal(ready2.patch.op, 'remove');
    assert.equal(ready2.patch.target, 'Cup');

    // 3. Full mode without sourceCode is rejected cleanly with 400
    const r3 = await fetch(srv.baseUrl + '/edit', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({prompt: 'rewrite', mode: 'full', scratch: true}),
    });
    assert.equal(r3.status, 400);

    // 4. projectDir is completely untouched (no scene.js edit, no src/patches.js)
    assert.equal(fs.readFileSync(path.join(projectDir, 'scene.js'), 'utf8'), origScene);
    assert.equal(fs.existsSync(path.join(projectDir, 'src', 'patches.js')), false);
    scratchDirsSeen = fs.readFileSync(markerPath, 'utf8').trim().split('\n');
    assert.equal(scratchDirsSeen.length, 2);
    assert.notEqual(scratchDirsSeen[0], projectDir);
    assert.equal(scratchDirsSeen[0], scratchDirsSeen[1], 'same scratchId must reuse scratch dir');
  } finally {
    await srv.close();
    for (const d of scratchDirsSeen) {
      assert.equal(fs.existsSync(d), false, `scratch dir ${d} must be removed on close`);
    }
    fs.rmSync(agentScript, {force: true});
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});
