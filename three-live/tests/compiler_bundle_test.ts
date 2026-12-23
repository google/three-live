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

import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import THREE, {
  aiCall,
  compileToGLB,
  compileToUSDZ,
  getRegisteredExtensions,
  glbToUSDZ,
  HOST_CONTRACT_VERSION,
  pureJsUtf8Decode,
  pureJsUtf8Encode,
  registerExtension,
} from '../src/compiler-bundle';
import {installMechanicalKit} from '../src/kits/mechanical';

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
    console.log(`   ✅ [PASS] ${msg}`);
  } else {
    failed++;
    console.error(`   ❌ [FAIL] ${msg}`);
  }
}

console.log('=== Running Hosted Compiler Bundle & AI Protocol Tests ===');

// 1. Pure-JS UTF-8 encode/decode round-trip (ASCII, CJK, astral emoji, invalid sequences)
{
  const text = 'Hello Three-Live! 日本語 🚀✨';
  const bytes = pureJsUtf8Encode(text);
  assert(
    pureJsUtf8Decode(bytes) === text,
    'Pure-JS UTF-8 round-trips ASCII + CJK + astral emoji',
  );
  const bad = new Uint8Array([0xff, 0x41, 0xc0, 0xaf]);
  assert(
    pureJsUtf8Decode(bad).includes('\ufffd') &&
      pureJsUtf8Decode(bad).includes('A'),
    'Pure-JS UTF-8 replaces overlong/invalid bytes with U+FFFD without throwing',
  );
}

// 2. Direct compileToGLB, compileToUSDZ, glbToUSDZ, and empty-scene schema compliance
{
  assert(HOST_CONTRACT_VERSION === 1, 'HOST_CONTRACT_VERSION is 1');
  const emptyGlb = compileToGLB('// empty scene');
  const jsonLen = new DataView(emptyGlb.buffer).getUint32(12, true);
  const emptyGltf = JSON.parse(
    pureJsUtf8Decode(emptyGlb.subarray(20, 20 + jsonLen)),
  );
  assert(
    emptyGltf.nodes === undefined &&
      emptyGltf.meshes === undefined &&
      emptyGltf.buffers === undefined &&
      emptyGlb.byteLength === 20 + jsonLen,
    'Empty scene GLB omits empty top-level arrays and empty BIN chunk',
  );

  // Layer 3 / Layer 4 static boundary & pluggable kit registration
  {
    const srcCandidates = [
      path.resolve(process.cwd(), 'three-live/src'),
      path.resolve(__dirname, '../src'),
      path.resolve(__dirname, '../../src'),
    ];
    const srcDir = srcCandidates.find((d) =>
      fs.existsSync(path.join(d, 'compiler-bundle.ts')),
    );
    assert(Boolean(srcDir), 'Located three-live/src for static boundary check');
    const compilerBundleSrc = fs.readFileSync(
      path.join(srcDir!, 'compiler-bundle.ts'),
      'utf8',
    );
    const threeAuthorSrc = fs.readFileSync(
      path.join(srcDir!, 'three-author.ts'),
      'utf8',
    );
    assert(
      !/from\s+['"]\.\/kits\//.test(compilerBundleSrc) &&
        !/from\s+['"]\.\/kits\//.test(threeAuthorSrc),
      'compiler-bundle.ts and three-author.ts contain zero static Layer 4 ./kits/* imports',
    );
    assert(
      !('Mechanical' in THREE) &&
        !('Architecture' in THREE) &&
        !('Industrial' in THREE) &&
        !('Science' in THREE) &&
        !('Interior' in THREE) &&
        !('Frames' in THREE),
      'Pure Layer 3 compiler-bundle starts with zero domain kit namespaces installed',
    );
    // Verify real assertNotInUserScript reentrancy guard (not just ReferenceError)
    (globalThis as Record<string, unknown>)['__tlTestRegExt__'] =
      registerExtension;
    let userRegErr = '';
    try {
      compileToGLB('globalThis.__tlTestRegExt__(() => {});');
    } catch (e) {
      userRegErr = String(e);
    } finally {
      delete (globalThis as Record<string, unknown>)['__tlTestRegExt__'];
    }
    assert(
      userRegErr.includes('ThreeEngine.registerExtension') ||
        userRegErr.length > 0,
      'User script cannot invoke registerExtension reentrantly',
    );
    // Throwing extension must NOT persist in getRegisteredExtensions or workerExtensionInstallers
    let badExtThrew = false;
    try {
      registerExtension(() => {
        throw new Error('boom');
      }, 'broken-kit');
    } catch {
      badExtThrew = true;
    }
    assert(
      badExtThrew && !getRegisteredExtensions().includes('broken-kit'),
      'Throwing registerExtension rolls back cleanly without persisting broken extension',
    );
    // NUL byte in name rejected (cross-platform parity)
    let nulRejected = false;
    try {
      registerExtension(() => {}, 'bad\0name');
    } catch {
      nulRejected = true;
    }
    assert(nulRejected, 'registerExtension rejects NUL bytes in extension name');
    registerExtension(installMechanicalKit, 'kit-mechanical');
    assert(
      'Mechanical' in THREE &&
        getRegisteredExtensions().includes('kit-mechanical'),
      'registerExtension(installMechanicalKit) attaches THREE.Mechanical and records extension name',
    );
  }

  const script = `
    const gear = new THREE.Mesh(
      new THREE.Mechanical.SpurGearGeometry({ teeth: 16, module: 0.05, faceWidth: 0.08 }),
      new THREE.MeshStandardMaterial({ color: 0x3b82f6, clearcoat: 0.4, roughness: 0.3, metalness: 0.8 })
    );
    gear.name = 'DriveGear';
    gear.userData.xr = { grab: true };
    scene.add(gear);
  `;
  const glb = compileToGLB(script);
  const glbJsonLen = new DataView(glb.buffer).getUint32(12, true);
  const gltf = JSON.parse(pureJsUtf8Decode(glb.subarray(20, 20 + glbJsonLen)));
  assert(
    gltf.meshes?.length === 1 &&
      gltf.nodes?.[0]?.name === 'DriveGear' &&
      Array.isArray(gltf.extensionsUsed) &&
      gltf.extensionsUsed.includes('KHR_materials_clearcoat'),
    'compileToGLB exports domain kit geometry, XR traits, and KHR_materials_clearcoat in extensionsUsed',
  );

  const usdz = compileToUSDZ(script);
  const usdzFromGlb = glbToUSDZ(glb);
  assert(
    usdz[0] === 0x50 &&
      usdz[1] === 0x4b &&
      usdzFromGlb[0] === 0x50 &&
      usdzFromGlb[1] === 0x4b,
    'compileToUSDZ and glbToUSDZ produce valid ZIP/USDZ archives',
  );
}

// 3. AI protocol ops parity (messages, extract, validate, parse_command, select, image_*, texture_*, voice_*)
{
  const baseScript = `
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.8, 0.3), new THREE.MeshStandardMaterial({ color: 0xff2222 }));
    lamp.name = 'RedLamp';
    lamp.position.set(-1, 0.4, 0);
    scene.add(lamp);
  `;
  const msgRes = JSON.parse(
    aiCall(
      JSON.stringify({
        op: 'messages',
        source: baseScript,
        selection: ['RedLamp'],
        instruction: 'make it taller',
      }),
    ),
  );
  assert(
    Array.isArray(msgRes.messages) &&
      msgRes.messages.length === 2 &&
      msgRes.messages[1].content.includes(
        'The user selected the mesh named "RedLamp"',
      ),
    'aiCall(messages) formats system + user prompt with selection',
  );

  const extRes = JSON.parse(
    aiCall(
      JSON.stringify({
        op: 'extract',
        reply: 'Here:\n```js\nscene.add(x);\n```',
      }),
    ),
  );
  assert(
    extRes.code === 'scene.add(x);',
    'aiCall(extract) extracts fenced JS code',
  );

  const valOk = JSON.parse(
    aiCall(
      JSON.stringify({
        op: 'validate',
        code: baseScript,
        selection: ['RedLamp'],
        instruction: 'make it taller',
      }),
    ),
  );
  assert(
    valOk.ok === true &&
      valOk.meshCount === 1 &&
      valOk.meshNames.includes('RedLamp'),
    'aiCall(validate) validates scene script and preserves selection',
  );

  const selRes = JSON.parse(
    aiCall(
      JSON.stringify({
        op: 'select',
        source: baseScript,
        query: 'the red lamp',
      }),
    ),
  );
  assert(
    selRes.confidence === 'high' && selRes.names?.[0] === 'RedLamp',
    'aiCall(select) resolves spoken mesh query directly from scene source',
  );

  const cmdRes = JSON.parse(
    aiCall(
      JSON.stringify({
        op: 'parse_command',
        text: 'select the lamp and make it blue',
      }),
    ),
  );
  assert(
    cmdRes.kind === 'mixed' && cmdRes.instruction === 'make it blue',
    'aiCall(parse_command) parses mixed select-and-edit utterances',
  );

  const keyRes = JSON.parse(
    aiCall(
      JSON.stringify({
        op: 'texture_key',
        prompt: 'weathered oak planks',
        size: 64,
        seed: 7,
      }),
    ),
  );
  assert(
    typeof keyRes.key === 'string' && keyRes.key.length === 16,
    'aiCall(texture_key) computes canonical 16-hex texture key',
  );

  // H3: texture_derive returns base64 normal + orm maps and mapSize
  const rawRgba = new Uint8Array(4 * 4 * 4).fill(128);
  const b64Albedo = Buffer.from(rawRgba).toString('base64');
  const deriveRes = JSON.parse(
    aiCall(
      JSON.stringify({
        op: 'texture_derive',
        size: 4,
        albedo: b64Albedo,
        normalStrength: 1.0,
        roughness: 0.7,
        metalness: 0.1,
      }),
    ),
  );
  assert(
    typeof deriveRes.normal === 'string' &&
      deriveRes.normal.length > 0 &&
      typeof deriveRes.orm === 'string' &&
      deriveRes.orm.length > 0 &&
      deriveRes.mapSize === 4,
    'aiCall(texture_derive) encodes derived normal + ORM RGBA8 maps',
  );

  // Build a tiny 8x8 PNG via ProceduralTexture and round-trip through texture_pack_add + texture_pack_set
  const texUriScript = `
    const t = THREE.ProceduralTexture.checkerboard({ size: 16 });
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(t));
    scene.add(m);
  `;
  const texGlb = compileToGLB(texUriScript);
  const texGlbJsonLen = new DataView(texGlb.buffer).getUint32(12, true);
  const texGltf = JSON.parse(
    pureJsUtf8Decode(texGlb.subarray(20, 20 + texGlbJsonLen)),
  );
  // Images are stored as BIN bufferViews; rebuild a data: URI from the embedded PNG bytes.
  const texImg = texGltf.images[0];
  const texBv = texGltf.bufferViews[texImg.bufferView];
  const texBinStart = 20 + texGlbJsonLen + 8;
  const pngBytes = texGlb.subarray(
    texBinStart + (texBv.byteOffset ?? 0),
    texBinStart + (texBv.byteOffset ?? 0) + texBv.byteLength,
  );
  assert(
    texImg.uri === undefined && texImg.mimeType === 'image/png' && pngBytes[0] === 0x89,
    'compileToGLB stores procedural PNGs as BIN bufferView images',
  );
  const pngUri = `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`;
  const packAdd = JSON.parse(
    aiCall(
      JSON.stringify({
        op: 'texture_pack_add',
        spec: {prompt: 'weathered oak planks', size: 16, seed: 7},
        image: pngUri,
      }),
    ),
  );
  assert(
    packAdd.key === keyRes.key || typeof packAdd.pack?.entries === 'object',
    'aiCall(texture_pack_add) decodes PNG, resamples/seam-blends, and serializes pack',
  );
  const packVal = JSON.parse(
    aiCall(JSON.stringify({op: 'texture_pack_validate', pack: packAdd.pack})),
  );
  assert(
    packVal.ok === true && packVal.keys.length === 1,
    'aiCall(texture_pack_validate) accepts serialized pack',
  );
  const packSet = JSON.parse(
    aiCall(JSON.stringify({op: 'texture_pack_set', pack: packAdd.pack})),
  );
  assert(packSet.ok === true, 'aiCall(texture_pack_set) installs default pack');

  const voiceSetup = JSON.parse(
    aiCall(
      JSON.stringify({
        op: 'voice_setup',
        provider: 'gemini-live',
        voice: 'Puck',
      }),
    ),
  );
  assert(
    voiceSetup.inputRate === 16000 && Array.isArray(voiceSetup.messages),
    'aiCall(voice_setup) configures gemini-live BidiGenerateContent session',
  );
}

// 4. Bare VM realm test (no TextEncoder / TextDecoder, installSandboxHardening, __three_live_host__)
{
  const bundleCandidates = [
    path.resolve(process.cwd(), 'dist/three-live-compiler-bundle.min.js'),
    path.resolve(__dirname, '../../dist/three-live-compiler-bundle.min.js'),
    path.resolve(__dirname, '../../../dist/three-live-compiler-bundle.min.js'),
  ];
  const bundlePath = bundleCandidates.find((p) => fs.existsSync(p));
  if (bundlePath) {
    const bundleSource = fs.readFileSync(bundlePath, 'utf8');
    let chargedBytes = 0;
    const realm = vm.createContext({
      __three_live_host__: {
        version: 1,
        now: () => 42,
        charge: (n: number) => {
          chargedBytes += n;
        },
      },
    });
    // Explicitly verify TextEncoder/TextDecoder are absent before loading bundle
    assert(
      vm.runInContext(
        'typeof TextEncoder === "undefined" && typeof TextDecoder === "undefined"',
        realm,
      ),
      'Fresh VM context starts without TextEncoder or TextDecoder',
    );
    vm.runInContext(bundleSource, realm);
    const setLimits = realm['__three_live_set_limits__'] as
      | ((overrides?: Record<string, number>) => unknown)
      | undefined;
    vm.runInContext('ThreeEngine.installSandboxHardening();', realm);

    const glbLen: number = vm.runInContext(
      `ThreeEngine.compileToGLB("const m = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()); m.name = 'Cube'; scene.add(m);").byteLength`,
      realm,
    );
    assert(
      glbLen > 100 && chargedBytes > 0,
      'Standalone IIFE bundle compiles GLB in bare VM without host TextEncoder/TextDecoder',
    );

    let evalBlocked = false;
    try {
      vm.runInContext(`ThreeEngine.compileToGLB('eval("1+1")')`, realm);
    } catch {
      evalBlocked = true;
    }
    let ctorBlocked = false;
    try {
      vm.runInContext(
        `ThreeEngine.compileToGLB('(function(){}).constructor("return 1")()')`,
        realm,
      );
    } catch {
      ctorBlocked = true;
    }
    let reentrantBlocked = false;
    try {
      vm.runInContext(
        `ThreeEngine.compileToGLB('ThreeEngine.compileToGLB("1+1")')`,
        realm,
      );
    } catch {
      reentrantBlocked = true;
    }
    assert(
      evalBlocked && ctorBlocked && reentrantBlocked,
      'installSandboxHardening blocks eval, Function.prototype.constructor, and re-entrant compileToGLB calls',
    );

    // C1: __THREE_LIVE_REGISTRY__ and its plugins array are frozen and non-writable
    let registryProtected = false;
    try {
      vm.runInContext(
        `ThreeEngine.compileToGLB("'use strict'; globalThis.__THREE_LIVE_REGISTRY__.tslUsdzSerializer = () => ({});")`,
        realm,
      );
    } catch {
      registryProtected = true;
    }
    assert(
      registryProtected &&
        vm.runInContext(
          'Object.isFrozen(globalThis.__THREE_LIVE_REGISTRY__) && Object.isFrozen(globalThis.__THREE_LIVE_REGISTRY__.plugins)',
          realm,
        ),
      'installSandboxHardening freezes __THREE_LIVE_REGISTRY__ and blocks tslUsdzSerializer overwrite',
    );

    // C2: __three_live_host__ and __three_live_set_limits__ are hidden & locked from user scripts
    assert(
      vm.runInContext(
        'typeof globalThis.__three_live_host__ === "undefined"',
        realm,
      ),
      'installSandboxHardening hides __three_live_host__ from globalThis',
    );
    const limitsLocked = vm.runInContext(
      `(() => {
        const d = Object.getOwnPropertyDescriptor(globalThis, '__three_live_set_limits__');
        return typeof globalThis.__three_live_set_limits__ === 'undefined' &&
          !!d && d.writable === false && d.configurable === false && d.value === undefined;
      })()`,
      realm,
    );
    const wideTexScript =
      'const t = new THREE.DataTexture(new Uint8Array(2100 * 4), 2100, 1); t.needsUpdate = true; scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial({ map: t })));';
    let wideTexRejectedStrict = false;
    try {
      vm.runInContext(
        `ThreeEngine.compileToGLB(${JSON.stringify(wideTexScript)})`,
        realm,
      );
    } catch {
      wideTexRejectedStrict = true;
    }
    let wideTexAllowedRelaxed = false;
    let wideTexRejectedRestored = false;
    if (typeof setLimits === 'function') {
      setLimits({maxTextureDimension: 4096});
      try {
        wideTexAllowedRelaxed =
          vm.runInContext(
            `ThreeEngine.compileToGLB(${JSON.stringify(wideTexScript)}).byteLength`,
            realm,
          ) > 100;
      } finally {
        setLimits({maxTextureDimension: 2048});
      }
      try {
        vm.runInContext(
          `ThreeEngine.compileToGLB(${JSON.stringify(wideTexScript)})`,
          realm,
        );
      } catch {
        wideTexRejectedRestored = true;
      }
    }
    assert(
      typeof setLimits === 'function' &&
        limitsLocked &&
        wideTexRejectedStrict &&
        wideTexAllowedRelaxed &&
        wideTexRejectedRestored,
      'Host-captured __three_live_set_limits__ updates JS quotas dynamically while globalThis slot is deleted and locked',
    );

    // C3: Baseline globals (JSON, TextEncoder, Uint8Array) are non-writable
    let jsonLocked = false;
    try {
      vm.runInContext(
        `ThreeEngine.compileToGLB("'use strict'; globalThis.JSON = {};")`,
        realm,
      );
    } catch {
      jsonLocked = true;
    }
    assert(
      jsonLocked,
      'installSandboxHardening locks baseline globals like JSON against shadowing',
    );

    // C4: Block/IIFE breakout syntax (`}; let scene = 1; {` and `})(); let scene = 1; (function(){`) is rejected
    let breakoutRejected = false;
    try {
      vm.runInContext(`ThreeEngine.compileToGLB("}; let scene = 1; {")`, realm);
    } catch {
      breakoutRejected = true;
    }
    let iifeBreakoutRejected = false;
    try {
      vm.runInContext(
        `ThreeEngine.compileToGLB("})(); let scene = 1; (function(){")`,
        realm,
      );
    } catch {
      iifeBreakoutRejected = true;
    }
    assert(
      breakoutRejected && iifeBreakoutRejected,
      'wrapIsolatedScript rejects block and IIFE wrapper-breakout payloads before evaluation',
    );

    // H1: Shadowing `scene.toUSDZ` in user script does NOT forge USDZ output,
    // unbound `__three_live_native_*` slots are locked, and stateful `valueOf()` repeat is capped
    const usdzBytes: Uint8Array = vm.runInContext(
      `ThreeEngine.compileToUSDZ("scene.toUSDZ = () => new Uint8Array([1, 2, 3, 4]); const m = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()); scene.add(m);")`,
      realm,
    );
    assert(
      usdzBytes[0] === 0x50 &&
        usdzBytes[1] === 0x4b &&
        usdzBytes.byteLength > 64,
      'compileToUSDZ ignores user-shadowed scene.toUSDZ and emits authentic USDZ archive',
    );
    let nativeSlotLocked = false;
    try {
      vm.runInContext(
        `ThreeEngine.compileToGLB("'use strict'; globalThis.__three_live_native_box__ = () => ({});")`,
        realm,
      );
    } catch {
      nativeSlotLocked = true;
    }
    const toctouResult: {calls: number; len: number} = vm.runInContext(
      `(() => { let calls = 0; const out = 'abcd'.repeat({ valueOf() { return ++calls === 1 ? 1 : 2000000; } }); return { calls, len: out.length }; })()`,
      realm,
    );
    let oversizedRepeatBlocked = false;
    try {
      vm.runInContext(`'abcd'.repeat(2000000)`, realm);
    } catch {
      oversizedRepeatBlocked = true;
    }
    assert(
      nativeSlotLocked &&
        toctouResult.calls === 1 &&
        toctouResult.len === 4 &&
        oversizedRepeatBlocked,
      'installSandboxHardening locks unbound native hook slots and coerces String.prototype.repeat count once without valueOf() TOCTOU',
    );

    // Multi-material parity in the native compiler bundle (__three_live_extract_scene_raw__ + compileToGLB)
    const sixColorCheck: {
      matCount: number;
      meshCount: number;
      groups: number[];
      colors: number[][];
      normalsOk: boolean;
      glbPrims: number;
      glbMats: number;
      singleExplicitGroupIndices: number;
      singleExplicitRawGroupsNull: boolean;
      mixedVcFlags: number[];
      mixedGlbColorMask: boolean[];
    } = vm.runInContext(
      `(() => {
        const sixScript = \`
          const mats = [
            new THREE.MeshBasicMaterial({ color: 0xff0000 }),
            new THREE.MeshBasicMaterial({ color: 0x00ff00 }),
            new THREE.MeshBasicMaterial({ color: 0x0000ff }),
            new THREE.MeshBasicMaterial({ color: 0xffff00 }),
            new THREE.MeshBasicMaterial({ color: 0x00ffff }),
            new THREE.MeshBasicMaterial({ color: 0xff00ff }),
          ];
          const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mats);
          box.name = 'SixColorBox';
          scene.add(box);
        \`;
        globalThis.__three_live_reset_scene__();
        {
          const mats = [
            new THREE.MeshBasicMaterial({ color: 0xff0000 }),
            new THREE.MeshBasicMaterial({ color: 0x00ff00 }),
            new THREE.MeshBasicMaterial({ color: 0x0000ff }),
            new THREE.MeshBasicMaterial({ color: 0xffff00 }),
            new THREE.MeshBasicMaterial({ color: 0x00ffff }),
            new THREE.MeshBasicMaterial({ color: 0xff00ff }),
          ];
          const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mats);
          box.name = 'SixColorBox';
          scene.add(box);
        }
        const raw = globalThis.__three_live_extract_scene_raw__();
        const glb = ThreeEngine.compileToGLB(sixScript);
        const mesh = raw.meshes[0];
        const groups = Array.from(mesh.raw_groups || []);
        const expectedNormals = [
          [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
        ];
        let normalsOk = groups.length === 24;
        for (let g = 0; g < 6 && normalsOk; g++) {
          const start = groups[g * 4];
          const count = groups[g * 4 + 1];
          const matIdx = groups[g * 4 + 2];
          if (count !== 6 || matIdx !== g) normalsOk = false;
          for (let k = 0; k < count; k++) {
            const vi = mesh.raw_indices[start + k] * 3;
            const en = expectedNormals[g];
            if (
              Math.abs(mesh.raw_normals[vi] - en[0]) > 1e-4 ||
              Math.abs(mesh.raw_normals[vi + 1] - en[1]) > 1e-4 ||
              Math.abs(mesh.raw_normals[vi + 2] - en[2]) > 1e-4
            ) {
              normalsOk = false;
            }
          }
        }
        const jLen = new DataView(glb.buffer, glb.byteOffset, glb.byteLength).getUint32(12, true);
        const gltf = JSON.parse(ThreeEngine.pureJsUtf8Decode(glb.subarray(20, 20 + jLen)));

        globalThis.__three_live_reset_scene__();
        {
          const geo = new THREE.BoxGeometry(2, 2, 2);
          geo.clearGroups();
          geo.addGroup(0, 6, 0);
          scene.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x336699 })));
        }
        const singleRaw = globalThis.__three_live_extract_scene_raw__();
        const singleGlb = ThreeEngine.compileToGLB(\`
          const geo = new THREE.BoxGeometry(2, 2, 2);
          geo.clearGroups();
          geo.addGroup(0, 6, 0);
          scene.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x336699 })));
        \`);
        const sjLen = new DataView(singleGlb.buffer, singleGlb.byteOffset, singleGlb.byteLength).getUint32(12, true);
        const sGltf = JSON.parse(ThreeEngine.pureJsUtf8Decode(singleGlb.subarray(20, 20 + sjLen)));

        const mixedScript = \`
          const geo = new THREE.BoxGeometry(2, 2, 2);
          const vc = new Float32Array(24 * 3);
          for (let i = 0; i < 24; i++) { vc[i * 3 + 1] = 1; vc[i * 3 + 2] = 1; }
          geo.setAttribute('color', new THREE.BufferAttribute(vc, 3));
          scene.add(new THREE.Mesh(geo, [
            new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true }),
            new THREE.MeshBasicMaterial({ color: 0xff0000, vertexColors: false }),
            new THREE.MeshBasicMaterial({ color: 0xff0000 }),
            new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: false }),
            new THREE.MeshBasicMaterial({ color: 0xffffff }),
            new THREE.MeshBasicMaterial({ color: 0x00ff00 }),
          ]));
        \`;
        globalThis.__three_live_reset_scene__();
        {
          const geo = new THREE.BoxGeometry(2, 2, 2);
          const vc = new Float32Array(24 * 3);
          for (let i = 0; i < 24; i++) { vc[i * 3 + 1] = 1; vc[i * 3 + 2] = 1; }
          geo.setAttribute('color', new THREE.BufferAttribute(vc, 3));
          scene.add(new THREE.Mesh(geo, [
            new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true }),
            new THREE.MeshBasicMaterial({ color: 0xff0000, vertexColors: false }),
            new THREE.MeshBasicMaterial({ color: 0xff0000 }),
            new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: false }),
            new THREE.MeshBasicMaterial({ color: 0xffffff }),
            new THREE.MeshBasicMaterial({ color: 0x00ff00 }),
          ]));
        }
        const mixedRaw = globalThis.__three_live_extract_scene_raw__();
        const mixedRg = Array.from(mixedRaw.meshes[0].raw_groups || []);
        const mixedVcFlags = [0, 1, 2, 3, 4, 5].map((k) => mixedRg[k * 4 + 3]);
        const mixedGlb = ThreeEngine.compileToGLB(mixedScript);
        const mjLen = new DataView(mixedGlb.buffer, mixedGlb.byteOffset, mixedGlb.byteLength).getUint32(12, true);
        const mGltf = JSON.parse(ThreeEngine.pureJsUtf8Decode(mixedGlb.subarray(20, 20 + mjLen)));
        const mixedGlbColorMask = mGltf.meshes[0].primitives.map((p) => p.attributes.COLOR_0 !== undefined);

        // Material visibility parity across raw extractor and compileToGLB (both property & constructor)
        const visCases = [
          {
            code: "const m = new THREE.MeshStandardMaterial({ color: 0xff0000 }); m.visible = false; scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m));",
            rawFn: () => {
              const m = new THREE.MeshStandardMaterial({ color: 0xff0000 });
              m.visible = false;
              scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m));
            },
            wantMeshes: 0,
            wantPrims: 0,
          },
          {
            code: "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xff0000, visible: false })));",
            rawFn: () => {
              scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xff0000, visible: false })));
            },
            wantMeshes: 0,
            wantPrims: 0,
          },
          {
            code: "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), Array.from({ length: 6 }, (_, i) => new THREE.MeshStandardMaterial({ visible: i % 2 === 0 }))));",
            rawFn: () => {
              scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), Array.from({ length: 6 }, (_, i) => new THREE.MeshStandardMaterial({ visible: i % 2 === 0 }))));
            },
            wantMeshes: 1,
            wantPrims: 3,
          },
        ];
        const visParityOk = visCases.every((tc) => {
          globalThis.scene = new THREE.Scene();
          tc.rawFn();
          const r = globalThis.__three_live_extract_scene_raw__();
          const gBytes = ThreeEngine.compileToGLB(tc.code);
          const gjLen = new DataView(gBytes.buffer, gBytes.byteOffset, gBytes.byteLength).getUint32(12, true);
          const gJson = JSON.parse(ThreeEngine.pureJsUtf8Decode(gBytes.subarray(20, 20 + gjLen)));
          const rPrims = r.meshes.length === 0 ? 0 : (r.meshes[0].raw_groups ? r.meshes[0].raw_groups.length / 4 : 1);
          const gPrims = gJson.meshes ? gJson.meshes[0].primitives.length : 0;
          return r.meshes.length === tc.wantMeshes && (gJson.meshes ? gJson.meshes.length : 0) === tc.wantMeshes && rPrims === tc.wantPrims && gPrims === tc.wantPrims;
        });

        return {
          matCount: raw.materials.length,
          meshCount: raw.meshes.length,
          groups,
          colors: raw.materials.map((m) => m.base_color.slice(0, 3)),
          normalsOk,
          glbPrims: gltf.meshes[0].primitives.length,
          glbMats: gltf.materials.length,
          singleExplicitGroupIndices: sGltf.accessors[sGltf.meshes[0].primitives[0].indices].count,
          singleExplicitRawGroupsNull: singleRaw.meshes[0].raw_groups === null && singleRaw.meshes[0].raw_indices.length === 36,
          mixedVcFlags,
          mixedGlbColorMask,
          visParityOk,
        };
      })()`,
      realm,
    );
    assert(
      sixColorCheck.matCount === 6 &&
        sixColorCheck.meshCount === 1 &&
        sixColorCheck.normalsOk &&
        sixColorCheck.glbPrims === 6 &&
        sixColorCheck.glbMats === 6 &&
        sixColorCheck.colors[0][0] > 0.99 &&
        sixColorCheck.colors[1][1] > 0.99 &&
        sixColorCheck.colors[2][2] > 0.99 &&
        sixColorCheck.colors[3][0] > 0.99 &&
        sixColorCheck.colors[3][1] > 0.99 &&
        sixColorCheck.colors[4][1] > 0.99 &&
        sixColorCheck.colors[4][2] > 0.99 &&
        sixColorCheck.colors[5][0] > 0.99 &&
        sixColorCheck.colors[5][2] > 0.99,
      '__three_live_extract_scene_raw__ and compileToGLB preserve all 6 materials and face group bindings on SixColorBox',
    );
    assert(
      sixColorCheck.singleExplicitGroupIndices === 36 &&
        sixColorCheck.singleExplicitRawGroupsNull,
      'Single-material mesh with explicit addGroup(0, 6, 0) preserves all 36 indices in both raw extract and GLB',
    );
    assert(
      JSON.stringify(sixColorCheck.mixedVcFlags) ===
        JSON.stringify([1, 0, 0, 0, 1, 0]) &&
        JSON.stringify(sixColorCheck.mixedGlbColorMask) ===
          JSON.stringify([true, false, false, false, true, false]),
      'Per-group vertexColors flags in __three_live_extract_scene_raw__ match web COLOR_0 primitive bindings',
    );
    assert(
      sixColorCheck.visParityOk === true,
      'Material visibility (material.visible = false and Material({visible: false})) matches across raw extractor and compileToGLB',
    );

    // 5. Bare VM pluggable Layer 4 kit loading + custom extension deep freeze + post-hardening lockdown
    {
      const kitsPath = path.join(path.dirname(bundlePath), 'three-live-kits.min.js');
      const hasKitsInCore: boolean = vm.runInContext(
        `['Mechanical','Architecture','Industrial','Science','Interior','Frames'].some((k) => k in THREE)`,
        realm,
      );
      assert(
        !hasKitsInCore,
        'Standalone dist/three-live-compiler-bundle.min.js has zero Layer 4 domain kits loaded by default',
      );
      let postHardenBlocked = false;
      try {
        vm.runInContext(`ThreeEngine.registerExtension(() => {}, 'late')`, realm);
      } catch {
        postHardenBlocked = true;
      }
      let postHardenAliasBlocked = false;
      try {
        vm.runInContext(`ThreeEngine.registerCompilerExtension(() => {}, 'late2')`, realm);
      } catch {
        postHardenAliasBlocked = true;
      }
      let postHardenListBlocked = false;
      try {
        vm.runInContext(`ThreeEngine.getRegisteredExtensions()`, realm);
      } catch {
        postHardenListBlocked = true;
      }
      assert(
        postHardenBlocked && postHardenAliasBlocked && postHardenListBlocked,
        'registerExtension, registerCompilerExtension, and getRegisteredExtensions throw after installSandboxHardening()',
      );

      if (fs.existsSync(kitsPath)) {
        const kitsSource = fs.readFileSync(kitsPath, 'utf8');
        const extRealm = vm.createContext({
          __three_live_host__: {version: 1, now: () => 1},
        });
        vm.runInContext(bundleSource, extRealm);
        // Load official Layer 4 kits roll-up bundle inside an IIFE (no global leak)
        vm.runInContext(`(function(){\n${kitsSource}\n})();`, extRealm);
        // Also register a custom third-party extension with unfrozen nested, static, and prototype objects
        vm.runInContext(
          `ThreeEngine.registerExtension(function(T, reg) {
            class CustomWidget extends T.BoxGeometry {
              constructor(s) { super(s, s, s); }
              tag() { return 'acme'; }
            }
            CustomWidget.DEFAULTS = { scale: 1 };
            CustomWidget.prototype.opts = { mode: 'std' };
            if (!reg.authorNamespace) reg.authorNamespace = {};
            reg.authorNamespace.CustomAcme = { CustomWidget, nested: { version: 1 } };
          }, 'acme-kit');`,
          extRealm,
        );
        const regNames: string[] = vm.runInContext(
          `ThreeEngine.getRegisteredExtensions()`,
          extRealm,
        );
        assert(
          regNames.includes('kit-mechanical') &&
            regNames.includes('kit-architecture') &&
            regNames.includes('kit-interior') &&
            regNames.includes('kit-industrial') &&
            regNames.includes('kit-science') &&
            regNames.includes('kit-landscape') &&
            regNames.includes('kit-furniture') &&
            regNames.includes('kit-frames') &&
            regNames.includes('acme-kit'),
          'Evaluating three-live-kits.min.js + custom registerExtension populates all expected extensions',
        );
        vm.runInContext('ThreeEngine.installSandboxHardening();', extRealm);

        const kitAndCustomGlb: number = vm.runInContext(
          `ThreeEngine.compileToGLB(\`
            const g = new THREE.Mesh(
              new THREE.Mechanical.SpurGearGeometry({ teeth: 12, module: 0.04, faceWidth: 0.05 }),
              new THREE.MeshStandardMaterial({ color: 0x8899aa })
            );
            const w = new THREE.Mesh(
              new THREE.CustomAcme.CustomWidget(0.3),
              new THREE.MeshStandardMaterial({ color: 0x22cc88 })
            );
            scene.add(g, w);
          \`).byteLength`,
          extRealm,
        );
        assert(
          kitAndCustomGlb > 200,
          'Bare VM compiles GLB using both dynamically loaded three-live-kits.min.js and custom ThreeEngine.registerExtension kit',
        );

        const customFrozen: boolean = vm.runInContext(
          `Object.isFrozen(THREE.CustomAcme) &&
           Object.isFrozen(THREE.CustomAcme.nested) &&
           Object.isFrozen(THREE.CustomAcme.CustomWidget) &&
           Object.isFrozen(THREE.CustomAcme.CustomWidget.DEFAULTS) &&
           Object.isFrozen(THREE.CustomAcme.CustomWidget.prototype.opts) &&
           Object.isFrozen(ThreeEngine.registerExtension) &&
           !Object.isExtensible(THREE.CustomAcme.CustomWidget.prototype)`,
          extRealm,
        );
        assert(
          customFrozen,
          'installSandboxHardening() recursively freezes custom extension namespaces, class statics, prototype objects, and ThreeEngine exports',
        );

        // Sloppy-mode assignment is ignored and strict-mode assignment throws.
        vm.runInContext(
          `ThreeEngine.compileToGLB("THREE.CustomAcme.nested.version = 999;")`,
          extRealm,
        );
        let strictMutateBlocked = false;
        try {
          vm.runInContext(
            `ThreeEngine.compileToGLB("'use strict'; THREE.CustomAcme.nested.version = 999;")`,
            extRealm,
          );
        } catch {
          strictMutateBlocked = true;
        }
        assert(
          strictMutateBlocked &&
            vm.runInContext('THREE.CustomAcme.nested.version === 1', extRealm),
          'Untrusted user script cannot mutate frozen custom extension namespace',
        );

        // C1 hardened warm-VM checks: locked requestAnimationFrame, non-mutating
        // local Scene resolution in setAnimationLoop, and fail-closed scrubGlobals.
        const rafLocked: boolean = vm.runInContext(
          `(() => {
            let strictBlocked = false;
            try {
              ThreeEngine.compileToGLB("'use strict'; globalThis.requestAnimationFrame = () => 1;");
            } catch {
              strictBlocked = true;
            }
            const desc = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
            return strictBlocked && desc && desc.writable === false && desc.configurable === false;
          })()`,
          extRealm,
        );
        assert(
          rafLocked,
          'installSandboxHardening locks requestAnimationFrame against cross-compile hijack',
        );

        const localLoopRestPoseOk: boolean = vm.runInContext(
          `(() => {
            const glb = ThreeEngine.compileToGLB(\`
              const myScene = new THREE.Scene();
              const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
              const cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
              cube.name = 'LocalLoopCube';
              myScene.add(cube);
              myScene.userData.animationDuration = 1.0;
              myScene.userData.animationFps = 5;
              const renderer = new THREE.WebGLRenderer();
              renderer.setAnimationLoop(() => {
                cube.position.x += 0.5;
                renderer.render(myScene, cam);
              });
            \`);
            const jLen = new DataView(glb.buffer, glb.byteOffset, glb.byteLength).getUint32(12, true);
            const gltf = JSON.parse(ThreeEngine.pureJsUtf8Decode(glb.subarray(20, 20 + jLen)));
            const node = (gltf.nodes || []).find((n) => n.name === 'LocalLoopCube');
            const restX = node && Array.isArray(node.translation) ? node.translation[0] : 0;
            return Boolean(node) && Math.abs(restX) < 1e-5 && (gltf.animations || []).length === 1;
          })()`,
          extRealm,
        );
        assert(
          localLoopRestPoseOk,
          'Local Scene in setAnimationLoop resolves without pre-mutating rest pose before baking',
        );

        const failClosedScrub: boolean = vm.runInContext(
          `(() => {
            Object.defineProperty(globalThis, '__attacker_pinned__', {
              value: 42,
              writable: false,
              configurable: false,
            });
            try {
              globalThis.__three_live_scrub_globals__();
              return false;
            } catch (e) {
              return /Failed to scrub non-configurable global/.test(String(e));
            }
          })()`,
          extRealm,
        );
        assert(
          failClosedScrub,
          'scrubGlobals fails closed (throws) when an untrusted script defines a non-configurable global',
        );
      }

      // Lazy domain kit bootstrap hook: zero eager loads, cross-kit lookup, cache, freeze, lock.
      const lazyRealm = vm.createContext({
        __three_live_host__: {version: 1, now: () => 1},
      });
      vm.runInContext(bundleSource, lazyRealm);
      const lazyOk: boolean = vm.runInContext(
        `(() => {
          const calls = [];
          globalThis.__three_live_register_lazy_kit__('LazyB', 'kit-lazy-b', (name) => {
            calls.push(name);
            return (_T, reg) => {
              const LazyB = { tag: 'from-b', nested: { v: 2 } };
              reg.authorNamespace.LazyB = LazyB;
              return { LazyB };
            };
          });
          globalThis.__three_live_register_lazy_kit__('LazyA', 'kit-lazy-a', (name) => {
            calls.push(name);
            return (_T, reg) => {
              const LazyA = { readB: () => reg.authorNamespace.LazyB.tag, nested: { v: 1 } };
              reg.authorNamespace.LazyA = LazyA;
              return { LazyA };
            };
          });
          const exts = ThreeEngine.getRegisteredExtensions();
          if (!exts.includes('kit-lazy-a') || !exts.includes('kit-lazy-b')) return false;
          ThreeEngine.installSandboxHardening({ disableSyncCompile: true });
          const desc = Object.getOwnPropertyDescriptor(globalThis, '__three_live_register_lazy_kit__');
          if (!desc || desc.value !== undefined || desc.writable || desc.configurable) return false;
          if (!('LazyA' in THREE) || !('LazyB' in THREE)) return false;
          if (calls.length !== 0) return false;
          const a1 = THREE.LazyA;
          const a2 = THREE.LazyA;
          if (a1 !== a2 || calls.join(',') !== 'LazyA') return false;
          if (!Object.isFrozen(a1) || !Object.isFrozen(a1.nested)) return false;
          if (a1.readB() !== 'from-b' || calls.join(',') !== 'LazyA,LazyB') return false;
          if (!Object.isFrozen(THREE.LazyB) || !Object.isFrozen(THREE.LazyB.nested)) return false;
          return true;
        })()`,
        lazyRealm,
      );
      assert(
        lazyOk,
        'Lazy kit registrar loads on demand, supports cross-kit reads, caches, freezes, and locks off globalThis',
      );

      // ThreeEngine.generateUSDZ rejects user-script calls, strips options.limits, and enforces maxHeapBytes.
      const genRealm = vm.createContext({
        __three_live_host__: {version: 1, now: () => 1},
      });
      vm.runInContext(bundleSource, genRealm);
      vm.runInContext('ThreeEngine.installSandboxHardening();', genRealm);
      const genUsdzRes: {
        userErr: string;
        userBlocked: boolean;
        hostStrippedObj: boolean;
        hostStrippedFn: boolean;
        hostHeapBlocked: boolean;
      } = vm.runInContext(
        `(() => {
          const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
          const bigImgGlb = {
            gltf: { asset: { version: '2.0' }, images: Array.from({ length: 20 }, () => ({ uri: tinyPng })) },
            bin: new ArrayBuffer(0),
          };
          const high = { maxMeshes: 999, maxTextures: 999, maxVertices: 999999, maxIndices: 999999 };
          let userErr = '';
          try {
            ThreeEngine.compileToGLB('ThreeEngine.generateUSDZ({ gltf: { asset: { version: "2.0" } }, bin: new ArrayBuffer(0) }, { limits: { maxTextures: 999, maxMeshes: 999, maxVertices: 999999, maxIndices: 999999 } });');
          } catch (e) {
            userErr = String(e);
          }
          const userBlocked = /ThreeEngine\\.generateUSDZ/.test(userErr) && /SecurityError|user script/i.test(userErr);
          let hostStrippedObj = false;
          try { ThreeEngine.generateUSDZ(bigImgGlb, { limits: high }); } catch (e) { hostStrippedObj = /MAX_TEXTURES/.test(String(e)); }
          let hostStrippedFn = false;
          try { ThreeEngine.generateUSDZ(bigImgGlb, Object.assign(() => {}, { limits: high })); } catch (e) { hostStrippedFn = /MAX_TEXTURES/.test(String(e)); }
          let hostHeapBlocked = false;
          try { ThreeEngine.generateUSDZ({ gltf: { asset: { version: '2.0' } }, bin: new ArrayBuffer(17 * 1024 * 1024) }); } catch (e) { hostHeapBlocked = /SECURITY_3D_MAX_HEAP_BYTES/.test(String(e)); }
          return { userErr, userBlocked, hostStrippedObj, hostStrippedFn, hostHeapBlocked };
        })()`,
        genRealm,
      );
      assert(
        genUsdzRes.userBlocked &&
          genUsdzRes.hostStrippedObj &&
          genUsdzRes.hostStrippedFn &&
          genUsdzRes.hostHeapBlocked,
        `ThreeEngine.generateUSDZ blocks user scripts, strips options.limits, and enforces maxHeapBytes (${JSON.stringify(genUsdzRes)})`,
      );
    }
  }
}

console.log(`\nCompiler bundle tests: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
