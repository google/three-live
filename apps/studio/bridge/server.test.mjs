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
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {classifyEditTier, createBridgeServer, inspectGlbMetadata, renderPatchSnippet, safeResolve} from './server.mjs';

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
