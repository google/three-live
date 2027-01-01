/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview End-to-end verification of the standalone renderer-independent
 * sandbox (`three-live/sandbox`), Three.js hydrator (`three-hydrate.ts`),
 * `KHR_interactivity` Three.js bridge (`three-interactivity.ts`), semantic
 * node editing (`editNode`), security boundaries, resource disposal, multi-scene
 * isolation, and React Three Fiber adapter (`three-live/r3f`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Real upstream Three.js (aliased by scripts/build.js to three@0.171.0).
import * as THREE from 'three';

import {packGLBDataToArrayBuffer, parseGLB} from '../src/glb-utils';
import {createR3FAdapter} from '../src/r3f';
import {createAIEditableSession} from '../src/sandbox-ai';
import {editSandboxedNode} from '../src/sandbox-edits';
import {decodeStoredPngRgba, materializeRawImages} from '../src/raw-image';
import {
  authorScriptRunner,
  buildSandboxWorkerSource,
  getDefaultSandboxLimits,
  getSandboxEngineSrc,
  getSandboxIframeSrc,
  getSandboxKitSrc,
  getSandboxLimits,
  getSandboxLimitsPreset,
  hydrateGLBDataToThree,
  resolveSandboxLimits,
  sanitizeSandboxJson,
  type ScriptExecutionCallbacks,
  type ScriptExecutionOptions,
  type ScriptRunner,
  setSandboxLimits,
  ThreeLiveSandbox,
  validateSandboxWorkerMessage,
} from '../src/sandbox';
import THREE_AUTHOR, {
  setSandboxEngineSource,
  setSandboxEngineSrc,
} from '../src/three-author';

/**
 * Creates a real isolated-realm `ScriptRunner` that evaluates
 * `buildSandboxWorkerSource(...)` inside a Node `vm.Context` with `THREE`
 * pre-installed (mirroring `three-live`'s real Worker bootstrap and
 * `validateSandboxWorkerMessage` boundary).
 */
function createVmSandboxRunner(): ScriptRunner {
  return {
    async execute(
      script: string,
      _sandbox: string,
      callbacks: ScriptExecutionCallbacks,
      options?: ScriptExecutionOptions,
    ) {
      const nonce = 'test-nonce-' + Math.random().toString(16).slice(2);
      const workerSource = buildSandboxWorkerSource(
        'inline:three-live-bundle',
        nonce,
        {
          allowClientScripts: options?.allowClientScripts ?? true,
          inlineEngineSource: '/* inline engine provided via context */',
          transferMode: options?.transferMode,
        },
      );

      let onMessageHandler: ((e: {data: unknown}) => void) | null = null;
      let terminated = false;

      const hostReceive = (rawMsg: unknown) => {
        if (terminated) return;
        const validated = validateSandboxWorkerMessage(rawMsg, nonce);
        if (!validated) return;
        if (validated.type === 'READY') {
          onMessageHandler?.({
            data: {
              type: 'EXECUTE',
              nonce,
              script,
              texturePack: options?.texturePack ?? null,
            },
          });
        } else if (validated.type === '3D_MODEL_READY') {
          callbacks.onModelReady(validated.payload);
        } else if (validated.type === 'ERROR') {
          terminated = true;
          callbacks.onError?.(new Error(validated.message));
        } else if (validated.type === 'DONE') {
          terminated = true;
        }
      };

      // Simulate DedicatedWorkerGlobalScope prototype chain to verify lockProto.
      const workerProto = {
        fetch: () => {
          throw new Error('SHOULD_BE_REVOKED');
        },
        WebSocket: function () {},
        importScripts: () => {},
        postMessage: (msg: unknown) => hostReceive(structuredClone(msg)),
      };
      const workerGlobal = Object.create(workerProto);
      workerGlobal.self = workerGlobal;
      workerGlobal.THREE = THREE_AUTHOR;
      workerGlobal.postMessage = (msg: unknown) => hostReceive(structuredClone(msg));
      Object.defineProperty(workerGlobal, 'onmessage', {
        configurable: true,
        set(fn) {
          onMessageHandler = fn;
        },
        get() {
          return onMessageHandler;
        },
      });
      // Expose standard JS builtins needed by author code.
      workerGlobal.Uint8Array = Uint8Array;
      workerGlobal.Float32Array = Float32Array;
      workerGlobal.Uint16Array = Uint16Array;
      workerGlobal.Uint32Array = Uint32Array;
      workerGlobal.Int32Array = Int32Array;
      workerGlobal.ArrayBuffer = ArrayBuffer;
      workerGlobal.DataView = DataView;
      workerGlobal.Math = Math;
      workerGlobal.Date = Date;
      workerGlobal.JSON = JSON;
      workerGlobal.Object = Object;
      workerGlobal.Array = Array;
      workerGlobal.Map = Map;
      workerGlobal.Set = Set;
      workerGlobal.Promise = Promise;
      workerGlobal.Error = Error;
      workerGlobal.TypeError = TypeError;
      workerGlobal.Number = Number;
      workerGlobal.String = String;
      workerGlobal.Boolean = Boolean;
      workerGlobal.RegExp = RegExp;
      workerGlobal.console = console;
      workerGlobal.atob = atob;

      const ctx = vm.createContext(workerGlobal);
      vm.runInContext(workerSource, ctx, {timeout: 3000});

      return {
        terminate() {
          terminated = true;
        },
      };
    },
  };
}

const INTERACTIVE_SCENE_SCRIPT = `
  const root = new THREE.Group();
  root.name = 'DeskAssembly';

  const base = new THREE.Mesh(
    new THREE.BoxGeometry(2, 0.2, 1),
    new THREE.MeshStandardMaterial({
      name: 'OakTop',
      color: 0x8b5a2b,
      roughness: 0.6,
      metalness: 0.1,
    }),
  );
  base.name = 'TableTop';
  base.position.set(0, 0.75, 0);
  base.userData.xr = { anchor: 'floor' };
  root.add(base);

  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.18, 12, 8),
    new THREE.MeshPhysicalMaterial({
      name: 'LampShade',
      color: 0x3366ff,
      roughness: 0.2,
      metalness: 0.0,
      clearcoat: 0.8,
    }),
  );
  lamp.name = 'DeskLamp';
  lamp.position.set(0.6, 1.05, 0);
  lamp.userData.interactivity = {
    onSelect: [
      { action: 'toggleTransform', property: 'translation', to: [0.6, 1.35, 0], duration: 0.2 },
      { action: 'cycleMaterialColor', colors: [[0.2, 0.4, 1, 1], [1, 0.3, 0.2, 1]], duration: 0.1 },
    ],
  };
  root.add(lamp);

  // GPU instanced pins
  const pinGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.1, 6);
  const pinMat = new THREE.MeshStandardMaterial({ name: 'BrassPin', color: 0xd4af37, metalness: 0.9, roughness: 0.2 });
  const pins = new THREE.InstancedMesh(pinGeo, pinMat, 4);
  pins.name = 'CornerPins';
  const m = new THREE.Matrix4();
  for (let i = 0; i < 4; i++) {
    m.makeTranslation(i * 0.2 - 0.3, 0.9, 0.3);
    pins.setMatrixAt(i, m);
  }
  root.add(pins);

  const sun = new THREE.DirectionalLight(0xffffff, 2.0);
  sun.name = 'KeySun';
  sun.castShadow = true;
  sun.position.set(4, 8, 5);
  scene.add(sun);

  scene.add(root);
`;

async function run() {
  setSandboxEngineSource('/* test */');
  const runner = createVmSandboxRunner();
  const sandbox = new ThreeLiveSandbox({runner, mode: 'worker'});

  // -------------------------------------------------------------------------
  // 1. Structured vs GLB transfer parity into real upstream Three.js
  // -------------------------------------------------------------------------
  {
    const structuredRes = await sandbox.compile(INTERACTIVE_SCENE_SCRIPT, {
      transfer: 'structured',
    });
    assert.equal(structuredRes.transfer, 'structured');
    assert.equal(structuredRes.glbBuffer, null);
    assert.ok(structuredRes.glbData.bin instanceof ArrayBuffer);
    assert.ok(structuredRes.glbData.bin.byteLength > 0);

    const glbRes = await sandbox.compile(INTERACTIVE_SCENE_SCRIPT, {
      transfer: 'glb',
    });
    assert.equal(glbRes.transfer, 'glb');
    assert.ok(glbRes.glbBuffer instanceof ArrayBuffer);
    assert.ok(glbRes.glbBuffer.byteLength > 0);

    const hydratedStructured = structuredRes.toThree(THREE);
    const hydratedGlb = glbRes.toThree(THREE);

    assert.ok(hydratedStructured.scene instanceof THREE.Group);
    assert.equal(
      hydratedStructured.stats.nodeCount,
      hydratedGlb.stats.nodeCount,
    );
    assert.equal(
      hydratedStructured.stats.vertexCount,
      hydratedGlb.stats.vertexCount,
    );
    assert.equal(
      hydratedStructured.stats.triangleCount,
      hydratedGlb.stats.triangleCount,
    );

    // Semantic identities & real upstream Three.js classes preserved
    const tableTop = hydratedStructured.nodesByName.get('TableTop');
    const deskLamp = hydratedStructured.nodesByName.get('DeskLamp');
    const cornerPins = hydratedStructured.nodesByName.get('CornerPins');
    assert.ok(tableTop instanceof THREE.Mesh);
    assert.ok(deskLamp instanceof THREE.Mesh);
    assert.ok(cornerPins instanceof THREE.InstancedMesh);
    assert.equal(cornerPins.count, 4);
    assert.equal(tableTop.userData.semanticId, 'TableTop');

    // An authored semanticId survives reload; blank or non-string IDs fall back to the name.
    for (const [authored, expected] of [
      ['table-7', 'table-7'],
      ['  ', 'TableTop'],
      [7, 'TableTop'],
    ]) {
      const {gltf, bin} = structuredRes.glbData;
      const tagged = {
        bin,
        gltf: {
          ...gltf,
          // tslint:disable-next-line:no-any Raw glTF node JSON.
          nodes: gltf.nodes.map((n: any) =>
            n.name === 'TableTop' ? {...n, extras: {...n.extras, semanticId: authored}} : n,
          ),
        },
      };
      const reloaded = hydrateGLBDataToThree(tagged, THREE).nodesByName.get('TableTop');
      assert.equal(reloaded?.userData.semanticId, expected);
      assert.equal(reloaded?.name, 'TableTop');
    }
    assert.equal(tableTop.userData.xr.anchor, 'floor');
    assert.equal(Object.getPrototypeOf(tableTop.userData.xr), null);
    assert.ok(deskLamp.material instanceof THREE.MeshPhysicalMaterial);
    assert.ok(hydratedStructured.lights.length >= 1);
    assert.ok(hydratedStructured.lights[0] instanceof THREE.DirectionalLight);

    // -----------------------------------------------------------------------
    // 2. KHR_interactivity behavior runtime on standard Three.js objects
    // -----------------------------------------------------------------------
    assert.ok(hydratedStructured.interactivity !== null);
    const initialY = deskLamp.position.y;
    assert.ok(Math.abs(initialY - 1.05) < 1e-4);

    // Simulate a Three.js Raycaster click on DeskLamp
    hydratedStructured.interactivity.select({
      object: deskLamp,
      point: new THREE.Vector3(0.6, 1.05, 0),
      distance: 2.5,
    });
    // Advance 0.25s (> 0.2s tween duration)
    hydratedStructured.interactivity.tick(0.25);
    assert.ok(
      Math.abs(deskLamp.position.y - 1.35) < 1e-3,
      `Expected DeskLamp y=1.35 after toggleTransform, got ${deskLamp.position.y}`,
    );
    // Color should have cycled to [1, 0.3, 0.2]
    assert.ok(
      Math.abs(deskLamp.material.color.r - 1.0) < 0.02 &&
        Math.abs(deskLamp.material.color.g - 0.3) < 0.02,
      `Expected DeskLamp color cycled to red-orange, got (${deskLamp.material.color.r}, ${deskLamp.material.color.g}, ${deskLamp.material.color.b})`,
    );

    // Second click toggles back to 1.05
    hydratedStructured.interactivity.select(deskLamp);
    hydratedStructured.interactivity.tick(0.25);
    assert.ok(Math.abs(deskLamp.position.y - 1.05) < 1e-3);

    // -----------------------------------------------------------------------
    // 3. Semantic node editing (`editNode` + constraint grading)
    // -----------------------------------------------------------------------
    const editRes = await editSandboxedNode(
      sandbox,
      hydratedStructured,
      {
        target: 'TableTop',
        replacementScript: `
          const replacement = new THREE.Mesh(
            new THREE.BoxGeometry(2.0, 0.2, 1.0),
            new THREE.MeshStandardMaterial({ name: 'WalnutTop', color: 0x3b2314, roughness: 0.4 }),
          );
          replacement.name = 'TableTop';
          scene.add(replacement);
        `,
        preserveTransform: true,
        preserveTargetName: true,
        constraints: {preserveHeight: {tolerance: 0.05}},
      },
      THREE,
    );
    assert.equal(editRes.receipt.applied, true);
    assert.deepEqual(editRes.receipt.targets, ['TableTop']);
    assert.equal(editRes.receipt.constraints[0]?.passed, true);
    assert.ok(editRes.scene);
    const editedTable = editRes.scene!.nodesByName.get('TableTop');
    assert.ok(editedTable instanceof THREE.Object3D);
    const editedTableMesh =
      editedTable instanceof THREE.Mesh
        ? editedTable
        : editedTable.children.find((c: any) => c instanceof THREE.Mesh);
    assert.ok(editedTableMesh instanceof THREE.Mesh);
    assert.equal(editedTableMesh.material.name, 'WalnutTop');
    // Unedited sibling remains intact
    assert.ok(editRes.scene!.nodesByName.get('DeskLamp') instanceof THREE.Mesh);

    // A failed constraint rejects the edit and returns no scene.
    const rejected = await editSandboxedNode(
      sandbox,
      hydratedStructured,
      {
        target: 'TableTop',
        replacementScript: `
          const tall = new THREE.Mesh(new THREE.BoxGeometry(2, 3, 1), new THREE.MeshStandardMaterial());
          tall.name = 'TableTop';
          scene.add(tall);
        `,
        preserveTransform: true,
        constraints: {preserveHeight: {tolerance: 0.05}},
      },
      THREE,
    );
    assert.equal(rejected.receipt.applied, false);
    assert.equal(rejected.receipt.status, 'rejected');
    assert.equal(rejected.scene, null);
    assert.ok(rejected.receipt.errors[0].includes('preserveHeight'));

    // -----------------------------------------------------------------------
    // 4. Deterministic GPU resource disposal (zero leaks)
    // -----------------------------------------------------------------------
    let geoDisposed = 0;
    let matDisposed = 0;
    hydratedGlb.scene.traverse((obj: any) => {
      if (obj.geometry) {
        const orig = obj.geometry.dispose.bind(obj.geometry);
        obj.geometry.dispose = () => {
          geoDisposed++;
          orig();
        };
      }
      if (obj.material) {
        const orig = obj.material.dispose.bind(obj.material);
        obj.material.dispose = () => {
          matDisposed++;
          orig();
        };
      }
    });
    const expectedGeos = hydratedGlb.stats.geometryCount;
    hydratedGlb.dispose();
    assert.equal(
      geoDisposed,
      expectedGeos,
      `Expected all ${expectedGeos} geometries disposed, got ${geoDisposed}`,
    );
    assert.ok(matDisposed >= 1, 'Expected materials disposed');
    assert.equal(hydratedGlb.scene.children.length, 0);

    hydratedStructured.dispose();
    editRes.scene!.dispose();
  }

  // -------------------------------------------------------------------------
  // 5. Security boundary verification
  // -------------------------------------------------------------------------
  {
    // 5a. Revoked worker globals (direct and prototype-chain escape)
    await assert.rejects(
      sandbox.compile(`
        const f = self.fetch || Object.getPrototypeOf(self).fetch;
        if (typeof f === 'function') throw new Error('ESCAPE_SUCCEEDED');
        throw new Error('REVOKED_AS_EXPECTED');
      `),
      /REVOKED_AS_EXPECTED/,
    );

    // 5b. Prototype pollution & function stripping in structured transfer
    const hostilePayload = {
      type: '3D_SCENE_DATA_READY',
      nonce: 'n1',
      bin: new ArrayBuffer(16),
      gltf: {
        asset: {version: '2.0'},
        nodes: [
          {
            name: 'SafeNode',
            ['__proto__']: {polluted: true},
            extras: {
              evilFn: () => 'pwned',
              nested: {constructor: {prototype: {pwned: true}}, ok: 42},
            },
          },
        ],
      },
    };
    const validated = validateSandboxWorkerMessage(hostilePayload, 'n1');
    assert.ok(validated && validated.type === '3D_MODEL_READY');
    const cleanGltf = (validated.payload as {gltf: any}).gltf;
    assert.equal(({} as any).polluted, undefined);
    assert.equal(cleanGltf.nodes[0].extras.evilFn, undefined);
    assert.equal(cleanGltf.nodes[0].extras.nested.ok, 42);
    assert.equal(cleanGltf.nodes[0].extras.nested.constructor, undefined);

    // 5c. Wrong nonce rejected
    assert.equal(validateSandboxWorkerMessage(hostilePayload, 'wrong'), null);

    // 5d. Oversized binary buffer rejected
    assert.equal(
      validateSandboxWorkerMessage(
        {
          type: '3D_SCENE_DATA_READY',
          nonce: 'n1',
          bin: new ArrayBuffer(32 * 1024 * 1024),
          gltf: {nodes: []},
        },
        'n1',
      ),
      null,
    );

    // 5e. Deeply nested JSON rejected by sanitizeSandboxJson
    let deep: any = {a: 1};
    for (let i = 0; i < 40; i++) deep = {child: deep};
    assert.throws(() => sanitizeSandboxJson(deep), /exceeds max depth/);

    // 5f. External image URLs rejected by hydrator (network isolation)
    const externalTexScene = hydrateGLBDataToThree(
      {
        gltf: {
          asset: {version: '2.0'},
          images: [{uri: 'https://evil.example/exfil.png'}],
          textures: [{source: 0}],
          materials: [
            {
              name: 'HostileMat',
              pbrMetallicRoughness: {baseColorTexture: {index: 0}},
            },
          ],
          nodes: [],
        },
        bin: new ArrayBuffer(0),
      },
      THREE,
    );
    assert.equal(externalTexScene.materials[0].map, null);
    assert.equal(externalTexScene.stats.textureCount, 0);
    externalTexScene.dispose();

    // 5g. EXT_texture_webp source resolves when texture.source is omitted (and still blocks external URLs)
    const webpTexScene = hydrateGLBDataToThree(
      {
        gltf: {
          asset: {version: '2.0'},
          extensionsUsed: ['EXT_texture_webp'],
          extensionsRequired: ['EXT_texture_webp'],
          images: [
            {mimeType: 'image/webp', bufferView: 0},
            {uri: 'https://evil.example/exfil.webp'},
            {mimeType: 'image/png', bufferView: 1},
          ],
          textures: [
            {extensions: {EXT_texture_webp: {source: 0}}},
            {extensions: {EXT_texture_webp: {source: 1}}},
            // When both source and EXT_texture_webp.source exist, WebP takes precedence per spec.
            {source: 2, extensions: {EXT_texture_webp: {source: 0}}},
          ],
          materials: [
            {
              name: 'WebPMat',
              pbrMetallicRoughness: {baseColorTexture: {index: 0}},
            },
            {
              name: 'HostileWebPMat',
              pbrMetallicRoughness: {baseColorTexture: {index: 1}},
            },
            {
              name: 'WebPPrefMat',
              pbrMetallicRoughness: {baseColorTexture: {index: 2}},
            },
          ],
          nodes: [],
        },
        bin: new ArrayBuffer(0),
        rawImages: [
          {width: 2, height: 2, data: new Uint8Array(16).fill(200)},
          undefined as any,
          {width: 2, height: 2, data: new Uint8Array(16).fill(50)},
        ],
      },
      THREE,
    );
    assert.ok(webpTexScene.materials[0].map !== null, 'EXT_texture_webp source should hydrate');
    assert.equal(webpTexScene.materials[1].map, null, 'external EXT_texture_webp URI must be rejected');
    assert.equal(
      webpTexScene.materials[2].map?.image?.data?.[0],
      200,
      'EXT_texture_webp.source must take precedence over fallback texture.source',
    );
    assert.equal(webpTexScene.stats.textureCount, 2);
    webpTexScene.dispose();
  }

  // -------------------------------------------------------------------------
  // 6. Multiple independent scenes concurrently in one host THREE.Scene
  // -------------------------------------------------------------------------
  {
    const hostScene = new THREE.Scene();
    const [sceneA, sceneB, sceneC] = await Promise.all([
      sandbox.compileToThree(INTERACTIVE_SCENE_SCRIPT, THREE),
      sandbox.compileToThree(INTERACTIVE_SCENE_SCRIPT, THREE),
      sandbox.compileToThree(INTERACTIVE_SCENE_SCRIPT, THREE),
    ]);
    sceneA.scene.position.set(-3, 0, 0);
    sceneB.scene.position.set(0, 0, 0);
    sceneC.scene.position.set(3, 0, 0);
    hostScene.add(sceneA.scene, sceneB.scene, sceneC.scene);

    // Trigger interactivity ONLY on sceneA
    sceneA.interactivity!.select('DeskLamp');
    sceneA.interactivity!.tick(0.25);
    sceneB.interactivity!.tick(0.25);
    sceneC.interactivity!.tick(0.25);

    assert.ok(Math.abs(sceneA.nodesByName.get('DeskLamp').position.y - 1.35) < 1e-3);
    assert.ok(Math.abs(sceneB.nodesByName.get('DeskLamp').position.y - 1.05) < 1e-3);
    assert.ok(Math.abs(sceneC.nodesByName.get('DeskLamp').position.y - 1.05) < 1e-3);

    // Dispose sceneB while A and C continue working cleanly
    hostScene.remove(sceneB.scene);
    sceneB.dispose();
    sceneC.interactivity!.select('DeskLamp');
    sceneC.interactivity!.tick(0.25);
    assert.ok(Math.abs(sceneC.nodesByName.get('DeskLamp').position.y - 1.35) < 1e-3);

    sceneA.dispose();
    sceneC.dispose();
  }

  // -------------------------------------------------------------------------
  // 7. React Three Fiber adapter lifecycle (`useSandboxedScene` + `SandboxedScene`)
  // -------------------------------------------------------------------------
  {
    // Minimal deterministic React + R3F test harness
    let frameCallback: ((state: unknown, delta: number) => void) | null = null;
    const states: unknown[] = [];
    const refs: Array<{current: unknown}> = [];
    const cleanups: Array<() => void> = [];
    let stateIdx = 0;
    let refIdx = 0;
    let mounted = false;

    const mockReact = {
      useState<T>(initial: T | (() => T)) {
        const idx = stateIdx++;
        if (states.length <= idx) {
          states.push(typeof initial === 'function' ? (initial as () => T)() : initial);
        }
        const set = (next: T | ((prev: T) => T)) => {
          states[idx] =
            typeof next === 'function'
              ? (next as (prev: T) => T)(states[idx] as T)
              : next;
        };
        return [states[idx] as T, set] as [T, typeof set];
      },
      useEffect(effect: () => void | (() => void), _deps?: readonly unknown[]) {
        if (!mounted) {
          const cleanup = effect();
          if (typeof cleanup === 'function') cleanups.push(cleanup);
        }
      },
      useRef<T>(initial: T) {
        const idx = refIdx++;
        if (refs.length <= idx) refs.push({current: initial});
        return refs[idx] as {current: T};
      },
      useCallback<T extends (...args: never[]) => unknown>(fn: T) {
        return fn;
      },
      createElement(type: unknown, props?: Record<string, unknown> | null) {
        return {type, props};
      },
    };

    const {SandboxedScene} = createR3FAdapter({
      React: mockReact,
      THREE,
      r3f: {
        useFrame(cb) {
          frameCallback = cb;
        },
      },
    });

    let readyScene: any = null;
    const render = () => {
      stateIdx = 0;
      refIdx = 0;
      return SandboxedScene({
        code: INTERACTIVE_SCENE_SCRIPT,
        runner,
        onReady: (s) => {
          readyScene = s;
        },
      });
    };

    // Initial mount triggers sandbox compile
    const firstRender = render();
    mounted = true;
    assert.equal(firstRender, null); // compiling

    // Wait for async sandbox compile to settle
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(readyScene !== null, 'Expected R3F onReady to fire');

    // Re-render returns <primitive object={...} onClick={...} />
    const secondRender = render();
    assert.equal(secondRender.type, 'primitive');
    assert.ok(secondRender.props.object instanceof THREE.Group);

    // Click through R3F primitive onClick + tick via useFrame
    const lampObj = readyScene.nodesByName.get('DeskLamp');
    secondRender.props.onClick({
      object: lampObj,
      stopPropagation() {},
    });
    assert.ok(frameCallback !== null);
    frameCallback!({}, 0.25);
    assert.ok(Math.abs(lampObj.position.y - 1.35) < 1e-3);

    // Unmount runs cleanups and disposes the scene cleanly
    for (const c of cleanups) c();
    assert.equal(readyScene.scene.children.length, 0);
  }

  // -------------------------------------------------------------------------
  // 8. Per-instance engine URLs never touch the shared registry
  // -------------------------------------------------------------------------
  {
    const g = globalThis as any;
    const saved = {Worker: g.Worker, Blob: g.Blob, URL: g.URL};
    const workerSources: string[] = [];
    class FakeBlob {
      readonly parts: unknown[];
      constructor(parts: unknown[]) {
        this.parts = parts;
      }
    }
    class FakeWorker {
      onmessage: unknown = null;
      onerror: unknown = null;
      constructor(_url: string) {}
      postMessage() {}
      terminate() {}
    }
    g.Blob = FakeBlob;
    g.Worker = FakeWorker;
    g.URL = Object.assign(function (u: string, b?: string) {
      return new saved.URL(u, b);
    }, {
      createObjectURL: (b: FakeBlob) => {
        workerSources.push(String(b.parts[0]));
        return 'blob:https://host.example/worker';
      },
      revokeObjectURL: () => {},
    });
    try {
      setSandboxEngineSrc('https://host.example/shared-engine.min.js');
      setSandboxEngineSource(null);
      const a = new ThreeLiveSandbox({
        engineSrc: 'https://cdn-a.example/three-live-sandbox-engine.min.js',
      });
      const b = new ThreeLiveSandbox({
        engineSrc: 'https://cdn-b.example/three-live-sandbox-engine.min.js',
      });
      const c = new ThreeLiveSandbox({engineSource: '/* inline engine */'});
      const shared = new ThreeLiveSandbox();
      for (const sb of [a, b, c, shared]) {
        sb.compile('scene.add(new THREE.Group());').catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(getSandboxEngineSrc(), 'https://host.example/shared-engine.min.js');
      assert.equal(workerSources.length, 4);
      assert.ok(workerSources[0].includes('"engineSrc":"https://cdn-a.example/three-live-sandbox-engine.min.js"'));
      assert.ok(workerSources[1].includes('"engineSrc":"https://cdn-b.example/three-live-sandbox-engine.min.js"'));
      assert.ok(workerSources[2].includes('"engineSrc":"inline:three-live-bundle"'));
      assert.ok(workerSources[2].includes('/* inline engine */'));
      assert.ok(workerSources[3].includes('"engineSrc":"https://host.example/shared-engine.min.js"'));
      // Kits and the iframe page resolve next to the per-instance engine.
      assert.equal(
        getSandboxKitSrc('architecture', 'https://cdn-a.example/three-live-sandbox-engine.min.js'),
        'https://cdn-a.example/three-live-kit-architecture.min.js',
      );
      assert.equal(
        getSandboxIframeSrc('https://cdn-b.example/three-live-sandbox-engine.min.js'),
        'https://cdn-b.example/three-live-sandbox.html',
      );
      // Disallowed per-instance URLs are rejected, not silently replaced.
      await assert.rejects(
        new ThreeLiveSandbox({engineSrc: 'javascript:alert(1)'}).compile('1'),
        /Disallowed sandbox engine URL/,
      );
      for (const sb of [a, b, c, shared]) sb.dispose();
    } finally {
      setSandboxEngineSrc(null);
      setSandboxEngineSource('/* test */');
      g.Worker = saved.Worker;
      g.Blob = saved.Blob;
      g.URL = saved.URL;
    }
  }

  // 15b. Automatic recovery & caching when importScripts fails inside a blob worker
  {
    const g = globalThis as Record<string, unknown>;
    const saved = {
      Worker: g.Worker,
      Blob: g.Blob,
      URL: g.URL as typeof URL,
      fetch: g.fetch,
    };
    const retryUrl = 'https://retry-host.example/three-live.js';
    const spawnedSources: string[] = [];
    let fetchCalls = 0;
    class RetryFakeBlob {
      readonly parts: unknown[];
      constructor(parts: unknown[]) {
        this.parts = parts;
      }
    }
    class RetryFakeWorker {
      onmessage: ((ev: {data: unknown}) => void) | null = null;
      onerror: ((ev: {message: string}) => void) | null = null;
      readonly src: string;
      constructor(_url: string) {
        this.src = spawnedSources[spawnedSources.length - 1] ?? '';
      }
      postMessage(msg: {nonce?: string}) {
        const nonce = msg?.nonce ?? '';
        setTimeout(() => {
          if (!this.onmessage) return;
          if (!this.src.includes('"inlineEngine":true')) {
            this.onmessage({
              data: {
                type: 'ERROR',
                nonce,
                message: `Sandbox failed to load "${retryUrl}" (must be an IIFE bundle): Failed to execute 'importScripts'`,
              },
            });
          } else {
            const validGlb = new THREE_AUTHOR.Scene().toGLB();
            const glbBuf = validGlb.buffer.slice(
              validGlb.byteOffset,
              validGlb.byteOffset + validGlb.byteLength,
            );
            this.onmessage({data: {type: 'READY', nonce}});
            this.onmessage({
              data: {type: '3D_MODEL_READY', nonce, glbBuffer: glbBuf},
            });
            this.onmessage({data: {type: 'DONE', nonce}});
          }
        }, 0);
      }
      terminate() {}
    }
    g.Blob = RetryFakeBlob;
    g.Worker = RetryFakeWorker;
    g.URL = Object.assign(
      function (u: string, b?: string) {
        return new saved.URL(u, b);
      },
      {
        createObjectURL: (b: RetryFakeBlob) => {
          spawnedSources.push(String(b.parts[0]));
          return 'blob:https://retry-host.example/worker';
        },
        revokeObjectURL: () => {},
      },
    );
    g.fetch = async (url: string, opts?: {credentials?: string}) => {
      fetchCalls++;
      assert.equal(url, retryUrl);
      assert.equal(opts?.credentials, 'same-origin');
      return {
        ok: true,
        text: async () => '/* fetched three-live bundle */',
      };
    };
    try {
      setSandboxEngineSrc(retryUrl);
      setSandboxEngineSource(null);
      const sb = new ThreeLiveSandbox({engineSrc: retryUrl});
      const res1 = await sb.compile('scene.add(new THREE.Group());', {transfer: 'glb'});
      assert.ok(res1.glbBuffer && res1.glbBuffer.byteLength > 12, 'retry compile recovers with inline engine');
      assert.equal(fetchCalls, 1, 'fetches engine source once on importScripts failure');
      assert.equal(spawnedSources.length, 2, 'first attempt failed importScripts, second ran inline');
      assert.ok(
        spawnedSources[1].startsWith("'use strict';/* fetched three-live bundle */\n") &&
          spawnedSources[1].includes('"inlineEngine":true'),
        'retry worker prepends fetched engine source inline',
      );
      const res2 = await sb.compile('scene.add(new THREE.Group());', {transfer: 'glb'});
      assert.ok(res2.glbBuffer && res2.glbBuffer.byteLength > 12, 'subsequent compile succeeds from cached inline source');
      assert.equal(fetchCalls, 1, 'subsequent compile reuses cached inline source without refetching');
      assert.equal(spawnedSources.length, 3, 'subsequent compile succeeds on first worker attempt');
      assert.ok(spawnedSources[2].includes('"inlineEngine":true'));
      sb.dispose();
    } finally {
      setSandboxEngineSrc(null);
      setSandboxEngineSource('/* test */');
      g.Worker = saved.Worker;
      g.Blob = saved.Blob;
      g.URL = saved.URL;
      g.fetch = saved.fetch;
    }
  }

  // -------------------------------------------------------------------------
  // 9. Lights are identical across transfer modes (KHR_lights_punctual only)
  // -------------------------------------------------------------------------
  {
    const unshadowed = `
      scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
      const key = new THREE.DirectionalLight(0xffffff, 2);
      key.position.set(3, 5, 2);
      scene.add(key);
      scene.add(new THREE.PointLight(0xffaa66, 4, 10));
      scene.add(new THREE.AmbientLight(0x404040, 1));
    `;
    const shadowed = unshadowed.replace(
      'scene.add(key);',
      'key.castShadow = true; key.name = "Key"; scene.add(key);',
    );
    const describe = (h: any) =>
      h.lights
        .map((l: any) =>
          [l.type, l.intensity.toFixed(3), l.position.toArray().map((v: number) => v.toFixed(3)).join(',')].join(':'),
        )
        .sort()
        .join('|');
    for (const code of [unshadowed, shadowed]) {
      const s = await sandbox.compileToThree(code, THREE, {transfer: 'structured'});
      const g = await sandbox.compileToThree(code, THREE, {transfer: 'glb'});
      assert.equal(describe(s), describe(g));
      assert.equal(s.stats.lightCount, g.stats.lightCount);
      s.dispose();
      g.dispose();
    }
    const ambientOnly = `
      scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
      scene.add(new THREE.AmbientLight(0x404040, 1));
    `;
    const none = await sandbox.compileToThree(ambientOnly, THREE, {transfer: 'structured'});
    assert.equal(none.lights.length, 0, 'ambient only -> studio lighting, no KHR lights');
    none.dispose();
    const plain = await sandbox.compileToThree(unshadowed, THREE, {transfer: 'structured'});
    // Unshadowed punctual lights emit KHR_lights_punctual with castShadow = false;
    // ambient has no KHR_lights_punctual equivalent.
    assert.equal(plain.lights.length, 2);
    assert.ok(plain.lights.some((l: any) => l instanceof THREE.DirectionalLight && !l.castShadow));
    assert.ok(plain.lights.some((l: any) => l instanceof THREE.PointLight && !l.castShadow));
    plain.dispose();
    const some = await sandbox.compileToThree(shadowed, THREE, {transfer: 'structured'});
    assert.equal(some.lights.length, 2);
    assert.ok(some.lights.some((l: any) => l instanceof THREE.DirectionalLight && l.castShadow));
    assert.ok(some.lights.some((l: any) => l instanceof THREE.PointLight && !l.castShadow));
    some.dispose();
  }

  // -------------------------------------------------------------------------
  // 10. AI editing session over the sandbox (no <three-live>)
  // -------------------------------------------------------------------------
  {
    const replies: string[] = [
      // Turn 1: broken script -> rejected by the sandbox, triggers a repair.
      '```js\nconst m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), ;\n```',
      // Turn 2 (repair): valid SEARCH/REPLACE edit.
      '<<<<<<< SEARCH\ncolor: 0x3366ff\n=======\ncolor: 0xff3300\n>>>>>>> REPLACE',
    ];
    const prompts: string[] = [];
    const provider = {
      async complete({messages}: {messages: readonly {content: unknown}[]}) {
        prompts.push(String(messages[messages.length - 1].content));
        return replies.shift() ?? '';
      },
    };
    const swaps: Array<[string | null, string | null]> = [];
    const events: string[] = [];
    const session = createAIEditableSession({
      sandbox,
      THREE,
      provider,
      onScene: (next, prev) =>
        swaps.push([
          prev ? prev.nodesByName.get('Cube').material.color.getHexString() : null,
          next.nodesByName.get('Cube').material.color.getHexString(),
        ]),
      onEvent: (type) => events.push(type),
    });
    await assert.rejects(session.editScene('make it red'), /load\(source\)/);
    const base = `
      const cube = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: 0x3366ff }),
      );
      cube.name = 'Cube';
      scene.add(cube);
    `;
    const first = await session.load(base);
    session.selection = ['Cube'];
    const res = await session.editScene('make the cube red');
    assert.equal(res.applied, true, res.error);
    assert.equal(res.repairs, 1);
    assert.ok(prompts[0].includes('The user selected the mesh named "Cube"'));
    assert.ok(prompts[1].includes('rejected by the Three-Live sandbox'));
    assert.ok(session.source.includes('0xff3300'));
    assert.deepEqual(events, ['three-live-edit-start', 'three-live-edit']);
    assert.equal(swaps.length, 2);
    assert.notEqual(swaps[1][1], swaps[0][1], 'edited scene has a new color');
    // The replaced scene was disposed after onScene.
    assert.equal(first.scene.children.length, 0);
    assert.ok(await session.undoEdit());
    assert.ok(session.source.includes('0x3366ff'));
    assert.equal(swaps.length, 3);
    assert.equal(swaps[2][1], swaps[0][1]);
    assert.equal(await session.undoEdit(), false);
    // A reply that never compiles leaves the scene untouched.
    replies.push('```js\nthrow new Error("nope");\n```', '```js\nthrow new Error("still nope");\n```');
    const shown = session.scene;
    const bad = await session.editScene('break it');
    assert.equal(bad.applied, false);
    assert.ok(bad.error?.includes('still nope'));
    assert.equal(session.scene, shown);
    session.dispose();
    assert.equal(session.scene, null);
  }

  // -------------------------------------------------------------------------
  // 11. Raw RGBA8 textures in structured mode
  // -------------------------------------------------------------------------
  {
    const texScript = `
      const w = 8, h = 4;
      const px = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        px[i * 4] = (i * 29) & 255; px[i * 4 + 1] = (i * 53) & 255;
        px[i * 4 + 2] = (i * 97) & 255; px[i * 4 + 3] = 255;
      }
      const tex = new THREE.DataTexture(px, w, h, THREE.RGBAFormat);
      tex.needsUpdate = true;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
        new THREE.MeshStandardMaterial({ map: tex }));
      m.name = 'Poster';
      scene.add(m);
    `;
    const expected = new Uint8Array(8 * 4 * 4);
    for (let i = 0; i < 32; i++) {
      expected[i * 4] = (i * 29) & 255;
      expected[i * 4 + 1] = (i * 53) & 255;
      expected[i * 4 + 2] = (i * 97) & 255;
      expected[i * 4 + 3] = 255;
    }
    const res = await sandbox.compile(texScript, {transfer: 'structured'});
    const img0 = res.glbData.gltf.images[0];
    assert.equal(img0.uri, undefined, 'raw image carries no data URI');
    assert.equal(img0.extras.threeLiveRawImage, true);
    const raw0 = res.glbData.rawImages![0]!;
    assert.equal(raw0.width, 8);
    assert.equal(raw0.height, 4);
    assert.deepEqual(Array.from(raw0.data), Array.from(expected));

    const h = res.toThree(THREE);
    const map = h.nodesByName.get('Poster').material.map;
    assert.ok(map instanceof THREE.DataTexture, 'uploaded as DataTexture');
    assert.equal(map.image.width, 8);
    assert.equal(map.flipY, false);
    assert.equal(map.colorSpace, THREE.SRGBColorSpace);
    h.dispose();

    // GLB mode keeps the PNG; both modes describe the same pixels.
    const glb = await sandbox.compile(texScript, {transfer: 'glb'});
    assert.equal(glb.glbData.rawImages, undefined);
    const glbUri = glb.glbData.gltf.images[0].uri ?? '';
    const glbBytes = glbUri
      ? Uint8Array.from(atob(glbUri.split(',')[1]), (c) => c.charCodeAt(0))
      : (() => {
          const bv = glb.glbData.gltf.bufferViews[glb.glbData.gltf.images[0].bufferView];
          return new Uint8Array(glb.glbData.bin, bv.byteOffset || 0, bv.byteLength);
        })();
    const fromGlb = decodeStoredPngRgba(glbBytes);
    if (fromGlb) assert.deepEqual(Array.from(fromGlb.data), Array.from(expected));

    // Strict glTF on demand: materialize + GLB packing round-trip losslessly.
    const strict = materializeRawImages(res.glbData);
    assert.equal(strict.rawImages, undefined);
    assert.ok(strict.gltf.images[0].uri.startsWith('data:image/png;base64,'));
    assert.equal(strict.gltf.images[0].extras, undefined);
    const back = decodeStoredPngRgba(
      Uint8Array.from(atob(strict.gltf.images[0].uri.split(',')[1]), (c) => c.charCodeAt(0)),
    )!;
    assert.deepEqual(Array.from(back.data), Array.from(expected));
    const packed = parseGLB(packGLBDataToArrayBuffer(res.glbData));
    assert.ok(packed.gltf.images[0].uri.startsWith('data:image/png;base64,'));

    // Host-side validation rejects malformed raw images.
    const msg = (rawImages: unknown, images: unknown[] = [{mimeType: 'image/png', extras: {threeLiveRawImage: true}}]) =>
      validateSandboxWorkerMessage(
        {type: '3D_SCENE_DATA_READY', nonce: 'n', bin: new ArrayBuffer(8), gltf: {images}, rawImages},
        'n',
      );
    const good = {index: 0, width: 2, height: 2, data: new ArrayBuffer(16)};
    assert.ok(msg([good]));
    assert.equal(msg([{...good, data: new ArrayBuffer(15)}]), null, 'wrong byte length');
    assert.equal(msg([{...good, width: 4096, height: 1, data: new ArrayBuffer(4096 * 4)}]), null, 'too wide');
    assert.equal(msg([{...good, index: 3}]), null, 'index out of range');
    assert.equal(msg([good, good]), null, 'duplicate index');
    assert.equal(msg([good], [{uri: 'data:image/png;base64,AAAA'}]), null, 'image not marked raw');
    assert.equal(msg([]), null, 'marked raw but no pixels');
    assert.equal(msg('nope'), null);
  }

  // -------------------------------------------------------------------------
  // Fail-closed browser Web Worker resource limits
  // -------------------------------------------------------------------------
  {
    const strict = getDefaultSandboxLimits();
    const web = getSandboxLimitsPreset('web');
    const studio = getSandboxLimitsPreset('studio');
    assert.equal(strict.maxVertices, 100_000);
    assert.equal(strict.maxTextures, 16);
    assert.equal(strict.maxTextureDimension, 2048);
    assert.equal(strict.timeoutMs, 3000);
    assert.ok(strict.maxVertices < web.maxVertices && web.maxVertices < studio.maxVertices);
    assert.ok(strict.maxTextures < web.maxTextures && web.maxTextures < studio.maxTextures);
    assert.ok(strict.maxHeapBytes < web.maxHeapBytes && web.maxHeapBytes < studio.maxHeapBytes);
    assert.ok(strict.timeoutMs < web.timeoutMs && web.timeoutMs < studio.timeoutMs);

    // Null/undefined resolve to strict; partial overrides layer onto optional profile.
    assert.deepEqual(resolveSandboxLimits(undefined), strict);
    assert.deepEqual(resolveSandboxLimits(null), strict);
    const custom = resolveSandboxLimits({profile: 'web', maxTextures: 96, timeoutMs: 15000});
    assert.equal(custom.maxVertices, web.maxVertices);
    assert.equal(custom.maxTextures, 96);
    assert.equal(custom.timeoutMs, 15000);
    assert.ok(Object.isFrozen(custom));

    // Fail-closed rejection of unknown profiles ('none', 'unlimited') and bad numbers.
    const badInputs: unknown[] = [
      'none',
      'unlimited',
      '',
      42,
      [],
      {profile: 'none'},
      {maxVertices: 0},
      {maxVertices: -10},
      {maxVertices: NaN},
      {maxVertices: Infinity},
      {maxTextures: '64'},
      {timeoutMs: 0},
      {maxConcurrentTasks: 0},
      {maxHeapBytes: Number.MAX_SAFE_INTEGER + 10},
    ];
    for (const bad of badInputs) {
      assert.throws(
        // tslint:disable-next-line:no-any Intentional invalid input verification.
        () => resolveSandboxLimits(bad as any),
        /SecurityError/,
        `expected SecurityError for ${String(bad)}`,
      );
      assert.equal(
        // tslint:disable-next-line:no-any Intentional invalid input verification.
        validateSandboxWorkerMessage({type: 'READY', nonce: 'n'}, 'n', bad as any),
        null,
        `validateSandboxWorkerMessage must fail closed for ${String(bad)}`,
      );
    }

    // setSandboxLimits rejects bad values without clobbering the prior policy.
    try {
      setSandboxLimits('web');
      assert.equal(getSandboxLimits()?.maxTextures, 64);
      assert.throws(
        // tslint:disable-next-line:no-any
        () => setSandboxLimits('none' as any),
        /SecurityError/,
      );
      assert.equal(getSandboxLimits()?.maxTextures, 64, 'prior policy preserved on failure');
    } finally {
      setSandboxLimits(null);
      assert.equal(getSandboxLimits(), null);
    }

    // validateSandboxWorkerMessage enforces active (relaxed or tightened) caps.
    const wideRawMsg = {
      type: '3D_SCENE_DATA_READY',
      nonce: 'n',
      bin: new ArrayBuffer(8),
      gltf: {images: [{mimeType: 'image/png', extras: {threeLiveRawImage: true}}]},
      rawImages: [{index: 0, width: 4096, height: 1, data: new ArrayBuffer(4096 * 4)}],
    };
    assert.equal(validateSandboxWorkerMessage(wideRawMsg, 'n'), null, 'strict rejects 4096px');
    assert.ok(validateSandboxWorkerMessage(wideRawMsg, 'n', 'web'), 'web allows 4096px');
    const twoMeshMsg = {
      type: '3D_SCENE_DATA_READY',
      nonce: 'n',
      bin: new ArrayBuffer(8),
      gltf: {meshes: [{}, {}]},
    };
    assert.equal(
      validateSandboxWorkerMessage(twoMeshMsg, 'n', {maxMeshes: 1}),
      null,
      'tightened maxMeshes=1 rejects 2 meshes',
    );
    assert.ok(
      validateSandboxWorkerMessage(twoMeshMsg, 'n', {maxMeshes: 2}),
      'maxMeshes=2 accepts 2 meshes',
    );

    // authorScriptRunner rejects invalid limits and respects tightened maxScriptBytes.
    await assert.rejects(
      () =>
        authorScriptRunner.execute(
          'const x = 1;',
          'worker',
          {onModelReady: () => {}},
          // tslint:disable-next-line:no-any
          {allowClientScripts: true, limits: 'none' as any},
        ),
      /SecurityError: Invalid sandbox limits profile/,
    );
    await assert.rejects(
      () =>
        authorScriptRunner.execute(
          'const x = "0123456789abcdef";',
          'worker',
          {onModelReady: () => {}},
          {allowClientScripts: true, limits: {maxScriptBytes: 8}},
        ),
      /SECURITY_3D_MAX_SCRIPT_BYTES \(8\)/,
    );

    // ThreeLiveSandbox forwards `limits` to the configured ScriptRunner.
    let seenLimits: unknown = null;
    const captureSandbox = new ThreeLiveSandbox({
      limits: {profile: 'web', maxTextures: 80},
      runner: {
        async execute(_s, _m, cbs, opts) {
          seenLimits = opts?.limits;
          cbs.onModelReady({gltf: {asset: {version: '2.0'}}, bin: new ArrayBuffer(0)});
        },
      },
    });
    await captureSandbox.compile('// ok');
    assert.deepEqual(seenLimits, {profile: 'web', maxTextures: 80});
    captureSandbox.dispose();

    // Real built `three-live-sandbox-engine.min.js` inside buildSandboxWorkerSource:
    // enforces strict by default, relaxes under `limits: 'web'`, and permanently
    // deletes & locks `self.__three_live_set_limits__` (and keeps it one-shot).
    const engineCandidates = [
      path.resolve(__dirname, '../three-live-sandbox-engine.min.js'),
      path.resolve(__dirname, '../../dist/three-live-sandbox-engine.min.js'),
      path.resolve(__dirname, '../../../dist/three-live-sandbox-engine.min.js'),
    ];
    const enginePath = engineCandidates.find((p) => fs.existsSync(p));
    assert.ok(enginePath, 'expected built three-live-sandbox-engine.min.js for worker limits test');
    const engineBundle = fs.readFileSync(enginePath!, 'utf8');

    const runRealEngineWorker = (
      userScript: string,
      limits?: 'strict' | 'web' | 'studio' | {maxTextures?: number; maxTextureDimension?: number},
    ): {ok: boolean; error?: string; rawWidth?: number; gltf?: any} => {
      const nonce = 'real-lim-nonce';
      const workerSrc = buildSandboxWorkerSource('inline:engine', nonce, {
        allowClientScripts: true,
        inlineEngineSource: engineBundle,
        transferMode: 'structured',
        limits,
      });
      let onMsg: ((ev: {data: unknown}) => void) | null = null;
      let result: {ok: boolean; error?: string; rawWidth?: number; gltf?: any} = {ok: false, error: 'no message'};
      const proto = {
        // Simulate modern browser DedicatedWorkerGlobalScope.prototype.requestAnimationFrame
        requestAnimationFrame(_cb: unknown) {
          return 999;
        },
        cancelAnimationFrame(_id: number) {},
        postMessage(raw: unknown) {
          const v = validateSandboxWorkerMessage(structuredClone(raw), nonce, limits);
          if (!v) {
            result = {ok: false, error: 'rejected by validateSandboxWorkerMessage'};
            return;
          }
          if (v.type === 'READY') {
            onMsg?.({data: {type: 'EXECUTE', nonce, script: userScript, texturePack: null}});
          } else if (v.type === '3D_MODEL_READY') {
            const payload = v.payload as {
              gltf?: any;
              rawImages?: Array<{width: number} | undefined>;
            };
            result = {
              ok: true,
              rawWidth: payload.rawImages?.[0]?.width,
              gltf: payload.gltf,
            };
          } else if (v.type === 'ERROR') {
            result = {ok: false, error: v.message};
          }
        },
      };
      const wGlobal = Object.create(proto);
      wGlobal.self = wGlobal;
      wGlobal.atob = (s: string) => Buffer.from(s, 'base64').toString('binary');
      wGlobal.btoa = (s: string) => Buffer.from(s, 'binary').toString('base64');
      wGlobal.console = {log() {}, warn() {}, error() {}};
      Object.defineProperty(wGlobal, 'onmessage', {
        get: () => onMsg,
        set: (fn) => { onMsg = fn; },
        configurable: true,
      });
      const ctx = vm.createContext(wGlobal);
      vm.runInContext(workerSrc, ctx);
      return result;
    };

    const wideAndLockCheck = `
      if (typeof self.__three_live_set_limits__ !== 'undefined' ||
          typeof globalThis.__three_live_set_limits__ !== 'undefined') {
        throw new Error('__three_live_set_limits__ leaked');
      }
      const d = Object.getOwnPropertyDescriptor(self, '__three_live_set_limits__');
      if (!d || d.writable !== false || d.configurable !== false || d.value !== undefined) {
        throw new Error('__three_live_set_limits__ not locked');
      }
      if (self.ThreeLiveSandboxEngine &&
          typeof self.ThreeLiveSandboxEngine.configureSecurityLimits === 'function') {
        throw new Error('configureSecurityLimits leaked on ThreeLiveSandboxEngine');
      }
      const tex = new THREE.DataTexture(new Uint8Array(2100 * 4), 2100, 1);
      tex.needsUpdate = true;
      scene.add(new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({map: tex}),
      ));
    `;
    const strictRes = runRealEngineWorker(wideAndLockCheck);
    assert.equal(strictRes.ok, false, 'strict worker must reject 2100px texture');
    assert.match(strictRes.error ?? '', /SECURITY_3D_MAX_TEXTURE_DIMENSION/);

    const webRes = runRealEngineWorker(wideAndLockCheck, 'web');
    assert.equal(webRes.ok, true, `web worker must accept 2100px texture (got: ${webRes.error})`);
    assert.equal(webRes.rawWidth, 2100, 'structured rawImages decodes >2048px under web limits');

    // Verify 18 unique textures rejected under strict, accepted under web.
    const manyTex = `
      const g = new THREE.BoxGeometry(0.1, 0.1, 0.1);
      for (let i = 0; i < 18; i++) {
        const t = new THREE.DataTexture(new Uint8Array([i * 11, i * 23, i * 37, 255]), 1, 1);
        t.needsUpdate = true;
        scene.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({map: t})));
      }
    `;
    assert.equal(runRealEngineWorker(manyTex).ok, false, 'strict worker rejects 18 textures');
    assert.equal(runRealEngineWorker(manyTex, 'web').ok, true, 'web worker accepts 18 textures');

    // Verify one-shot setter ignores a second invocation even before lockProto.
    const oneShotRealm = vm.createContext({console: {log() {}, warn() {}, error() {}}});
    vm.runInContext(engineBundle, oneShotRealm);
    const secondCallIgnored = vm.runInContext(`(() => {
      const fn = globalThis.__three_live_set_limits__;
      fn({maxTextureDimension: 128});
      fn({maxTextureDimension: 4096});
      try { new THREE.DataTexture(new Uint8Array(256 * 4), 256, 1); return false; } catch { return true; }
    })()`, oneShotRealm);
    assert.equal(secondCallIgnored, true, 'worker bootstrap setter is strictly one-shot');

    // C1 Web Worker test: native DedicatedWorkerGlobalScope.requestAnimationFrame
    // is overridden & locked, __three_live_worker_hooks__ is revoked, and rAF bakes cleanly.
    const workerRafRes = runRealEngineWorker(`
      if (typeof self.__three_live_worker_hooks__ !== 'undefined') {
        throw new Error('__three_live_worker_hooks__ leaked');
      }
      const rafDesc = Object.getOwnPropertyDescriptor(self, 'requestAnimationFrame');
      if (!rafDesc || rafDesc.writable !== false || rafDesc.configurable !== false) {
        throw new Error('requestAnimationFrame not locked in worker');
      }
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({color: 0x3b82f6}),
      );
      box.name = 'WorkerRafBox';
      scene.add(box);
      scene.userData.animationDuration = 2.0;
      scene.userData.animationFps = 10;
      const clock = new THREE.Clock();
      function animate(ts) {
        requestAnimationFrame(animate);
        const dt = clock.getDelta();
        if (dt < -1e-9) throw new Error('negative clock delta: ' + dt);
        box.rotation.y = (ts * 0.001) * Math.PI * 0.5;
      }
      requestAnimationFrame(animate);
    `);
    assert.equal(
      workerRafRes.ok,
      true,
      `worker rAF + Clock compile failed: ${workerRafRes.error}`,
    );
    assert.equal(
      Array.isArray(workerRafRes.gltf?.animations) &&
        workerRafRes.gltf.animations.length === 1,
      true,
      'worker rAF bakes 1 animation even when native DedicatedWorkerGlobalScope.requestAnimationFrame exists',
    );
  }

  sandbox.dispose();
  console.log('ALL STANDALONE SANDBOX + R3F TESTS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
