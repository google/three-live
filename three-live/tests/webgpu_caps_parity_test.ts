/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as THREE from '../src/three-author';
import {parseGLB} from '../src/glb-utils';
import {ThreeView} from '../src/three-js-view';
import {installLightingRuntime} from '../src/lighting-runtime';
import {getSectionCapMesh, sectionCapsPlugin} from '../src/plugins/section-caps';
import {getSharedRegistry, registerPlugin} from '../src/plugin';
import {Image as SceneGraphImage} from '../src/scene-graph';
import {spatialMeasurePlugin} from '../src/xr/plugins/spatial-measure';
import {buildSandboxWorkerSource} from '../src/sandbox-runner';

function installMockCanvasDom() {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const canvases: Array<{
    width: number;
    height: number;
    lastImageData: {data: Uint8ClampedArray; width: number; height: number} | null;
  }> = [];
  (globalThis as Record<string, unknown>).document = {
    createElement(tag: string) {
      if (tag !== 'canvas') return {};
      const rec = {
        width: 0,
        height: 0,
        lastImageData: null as {data: Uint8ClampedArray; width: number; height: number} | null,
        getContext() {
          return {
            createImageData(w: number, h: number) {
              return {data: new Uint8ClampedArray(w * h * 4), width: w, height: h};
            },
            putImageData(img: {data: Uint8ClampedArray; width: number; height: number}) {
              rec.lastImageData = img;
            },
            drawImage() {},
          };
        },
        toDataURL() {
          return 'data:image/png;base64,iVBORw0KGgo=';
        },
      };
      canvases.push(rec);
      return rec;
    },
  };
  return {
    canvases,
    restore() {
      (globalThis as Record<string, unknown>).document = prevDoc;
    },
  };
}

async function run() {
  console.log('=== Starting WebGPU Readback, Section Caps, Measure Escape & Sandbox Kits Tests ===');

  // 1. WebGPU adaptive exposure uses readRenderTargetPixelsAsync (no sync readRenderTargetPixels)
  {
    let asyncCalls = 0;
    let renderCalls = 0;
    let requestRenderCalls = 0;
    let resolveRead!: (buf: Uint8Array) => void;
    const brightPixels = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < brightPixels.length; i += 4) {
      brightPixels[i] = 240;
      brightPixels[i + 1] = 240;
      brightPixels[i + 2] = 240;
      brightPixels[i + 3] = 255;
    }
    const mockViewer = {
      isWebGPURenderer: true,
      gl: null,
      scene: {children: [], environment: null, environmentIntensity: 1},
      camera: {position: {x: 0, y: 1, z: 4}, quaternion: {x: 0, y: 0, z: 0, w: 1}},
      renderer: {
        toneMapping: 0,
        toneMappingExposure: 1.0,
        shadowMap: {enabled: false, autoUpdate: true},
        getRenderTarget: () => null,
        setRenderTarget: () => {},
        render: () => {
          renderCalls++;
        },
        // WebGPURenderer exposes ONLY readRenderTargetPixelsAsync (no sync readRenderTargetPixels).
        readRenderTargetPixelsAsync: () => {
          asyncCalls++;
          return new Promise<Uint8Array>((resolve) => {
            resolveRead = resolve;
          });
        },
      },
      requestRender: () => {
        requestRenderCalls++;
      },
      getLightingBridge: () => ({
        d: () => false,
        si: () => 0,
        sc: () => 1,
        st: () => 1,
        setMoodExp: () => {},
        setExp: () => {},
        applyExp: () => {},
      }),
    };
    const fakeT = {
      WebGLRenderTarget: class {
        dispose() {}
      },
      NoToneMapping: 0,
    };

    installLightingRuntime();
    const lightingRuntimeHost = getSharedRegistry().lightingRuntimeHost!;
    lightingRuntimeHost.setExposure(mockViewer, 'auto');
    const beforeExp = lightingRuntimeHost.getAdaptiveExposure(mockViewer).targetExposure;
    lightingRuntimeHost.stepAdaptiveExposure(mockViewer, 0.016, fakeT);
    assert.strictEqual(asyncCalls, 1, 'WebGPU adaptive exposure should trigger readRenderTargetPixelsAsync');
    assert.strictEqual(renderCalls, 1, 'WebGPU adaptive exposure should render the 16x16 meter target');

    // While the first readback is still in-flight, a second call must not queue overlapping readbacks.
    lightingRuntimeHost.stepAdaptiveExposure(mockViewer, 0.5, fakeT);
    assert.strictEqual(asyncCalls, 1, 'In-flight async meter readback must guard against overlap');

    resolveRead(brightPixels);
    await new Promise((r) => setTimeout(r, 10));
    const afterExp = lightingRuntimeHost.getAdaptiveExposure(mockViewer).targetExposure;
    assert.ok(
      afterExp < beforeExp,
      `Bright WebGPU readback should lower adaptive exposure target (before=${beforeExp}, after=${afterExp})`,
    );
    assert.ok(requestRenderCalls >= 1, 'Async WebGPU exposure update should schedule a redraw');
    lightingRuntimeHost.onDispose(mockViewer);
    console.log('   [PASS] WebGPU exposure="auto" async readback');
  }

  // 2. DataTexture & KTX2 CompressedTexture rasterization / thumbnails under WebGPURenderer
  {
    const dom = installMockCanvasDom();
    try {
      // 2a. DataTexture direct CPU rasterization (works without GPU readback on both WebGL2 & WebGPU)
      const pixels = new Uint8Array([
        255, 0, 0, 255, 0, 255, 0, 255,
        0, 0, 255, 255, 255, 255, 0, 255,
      ]);
      const dataTex = {
        image: {data: pixels, width: 2, height: 2},
        colorSpace: 'srgb',
        flipY: false,
        isDataTexture: true,
      };
      const img = new SceneGraphImage(
        () => {},
        dataTex as unknown as import('three').Texture,
        {name: 'proc_albedo'},
      );
      const url = await img.createThumbnail(2, 2);
      assert.ok(url.startsWith('data:image/png') || url.startsWith('blob:'));
      const drawn = dom.canvases[dom.canvases.length - 1]?.lastImageData;
      assert.ok(drawn, 'DataTexture should write pixels directly to 2D canvas');
      assert.strictEqual(drawn!.data[0], 255);
      assert.strictEqual(drawn!.data[1], 0);
      assert.strictEqual(drawn!.data[5], 255);

      // 2b. KTX2 CompressedTexture under WebGPURenderer delegates to webgpuNodeShaderProvider.rasterizeTexture
      let providerCalled = false;
      const reg = getSharedRegistry();
      const prevProvider = reg.webgpuNodeShaderProvider;
      reg.webgpuNodeShaderProvider = {
        ...prevProvider,
        rasterizeTexture: async (_r, _t, w, h, toCanvas) => {
          providerCalled = true;
          const out = new Uint8Array(w * h * 4);
          for (let i = 0; i < out.length; i += 4) {
            out[i] = 128; out[i + 1] = 180; out[i + 2] = 220; out[i + 3] = 255;
          }
          return toCanvas(out, w, h, w, h, false, false);
        },
      } as typeof prevProvider;
      const fakeWebGpuViewer = Object.create(ThreeView.prototype);
      fakeWebGpuViewer.isWebGPURenderer = true;
      fakeWebGpuViewer.renderer = {
        readRenderTargetPixelsAsync: async () => new Uint8Array(2 * 2 * 4),
      };
      const ktxTex = {
        isCompressedTexture: true,
        image: {width: 2, height: 2},
        colorSpace: 'srgb',
        flipY: false,
      };
      try {
        const ktxCanvas = await ThreeView.prototype.rasterizeTextureToCanvas.call(
          fakeWebGpuViewer,
          ktxTex as unknown as import('three').Texture,
          2,
          2,
        );
        assert.ok(ktxCanvas, 'WebGPU rasterizeTextureToCanvas should return a canvas for KTX2');
        assert.strictEqual(providerCalled, true, 'WebGPU rasterize should invoke webgpuNodeShaderProvider.rasterizeTexture');
      } finally {
        reg.webgpuNodeShaderProvider = prevProvider;
      }
    } finally {
      dom.restore();
    }
    console.log('   [PASS] WebGPU DataTexture & KTX2 export/thumbnail rasterization');
  }

  // 3. section-cap="solid" and section-cap-color wired in ThreeJsView (WebGL2 & WebGPU)
  {
    registerPlugin(sectionCapsPlugin);
    const boxScene = new THREE.Scene();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial({color: 0xcccccc}),
    );
    box.name = 'SolidBox';
    boxScene.add(box);
    const glb = parseGLB(boxScene.toGLB());

    const attrs = new Map<string, string>();
    const container = {
      getAttribute: (k: string) => (attrs.has(k) ? attrs.get(k)! : null),
      hasAttribute: (k: string) => attrs.has(k),
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      removeAttribute: (k: string) => attrs.delete(k),
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({left: 0, top: 0, width: 400, height: 300}),
      clientWidth: 400,
      clientHeight: 300,
    };
    const canvas = {
      width: 400,
      height: 300,
      style: {},
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({left: 0, top: 0, width: 400, height: 300}),
      getContext: () => null,
    };
    const view = new ThreeView(container as unknown as HTMLElement, canvas as unknown as HTMLCanvasElement, {
      autoStart: false,
    });
    await view.loadGLBData(glb);

    attrs.set('section-plane', 'y:0');
    attrs.set('section-cap', 'solid');
    attrs.set('section-cap-color', '#ff5500');
    view.render();

    const capSpec = getSectionCapMesh(view);
    assert.ok(capSpec && capSpec.primitives?.[0]?.indexCount > 0, 'ThreeJsView should build solid section cap triangles');
    // tslint:disable-next-line:no-any
    const capObj = (view as any).scene.getObjectByName('__section_cap__');
    assert.ok(capObj, 'ThreeJsView should add __section_cap__ mesh to scene');
    assert.strictEqual(
      capObj.parent,
      // tslint:disable-next-line:no-any
      (view as any).scene,
      '__section_cap__ must live directly on scene (outside ClippingGroup) so it is not clipped',
    );
    assert.deepStrictEqual(capObj.material.clippingPlanes, [], 'Cap material must disable clippingPlanes');
    assert.strictEqual(capObj.material.polygonOffset, true, 'Cap material must enable polygonOffset');
    assert.ok(capObj.material.color.r > 0.9 && capObj.material.color.b < 0.05, 'Cap material should apply section-cap-color');

    // InstancedMesh capping: only instances crossing the section plane get capped.
    const instScene = new THREE.Scene();
    const inst = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0xdddddd}),
      3,
    );
    inst.name = 'Cabinets';
    const m4 = new THREE.Matrix4();
    m4.makeTranslation(0, 0, 0);
    inst.setMatrixAt(0, m4);
    m4.makeTranslation(0, 5, 0); // not cut by y:0.1
    inst.setMatrixAt(1, m4);
    m4.makeTranslation(3, 0, 0);
    inst.setMatrixAt(2, m4);
    instScene.add(inst);
    const instGlb = parseGLB(instScene.toGLB());
    await view.loadGLBData(instGlb);
    attrs.set('section-plane', 'y:0.1');
    attrs.set('section-cap', 'solid');
    view.render();
    const instCap = getSectionCapMesh(view);
    const instPrim = instCap?.primitives?.[0];
    assert.ok(instPrim && instPrim.indexCount > 0, 'InstancedMesh section-cap should generate cap triangles');
    let instArea = 0;
    const ip = instPrim.positions as Float32Array;
    const ii = instPrim.indices as Uint32Array;
    for (let t = 0; t < ii.length; t += 3) {
      const a = ii[t] * 3;
      const b = ii[t + 1] * 3;
      const c = ii[t + 2] * 3;
      const ux = ip[b] - ip[a];
      const uz = ip[b + 2] - ip[a + 2];
      const vx = ip[c] - ip[a];
      const vz = ip[c + 2] - ip[a + 2];
      // Cross product Y component for plane normal (0, 1, 0): uz*vx - ux*vz
      instArea += (uz * vx - ux * vz) * 0.5;
    }
    assert.ok(
      Math.abs(instArea - 2.0) < 1e-3,
      `InstancedMesh section-cap should cap exactly 2 intersecting 1x1x1 boxes (area=2.0), got ${instArea}`,
    );
    const capY0 = ip[1];
    for (let i = 0; i < ip.length; i += 3) {
      assert.ok(
        Math.abs(ip[i + 1] - capY0) < 1e-5,
        'InstancedMesh cap vertices should share one uniform nudged plane',
      );
      assert.ok(
        (ip[i] >= -0.51 && ip[i] <= 0.51) || (ip[i] >= 2.49 && ip[i] <= 3.51),
        `Unexpected instanced cap vertex X=${ip[i]}`,
      );
    }

    // Disabling section-cap removes and disposes the cap mesh
    attrs.set('section-cap', 'none');
    view.render();
    assert.strictEqual(getSectionCapMesh(view), null, 'Clearing section-cap should release cap cache');
    // tslint:disable-next-line:no-any
    assert.strictEqual((view as any).scene.getObjectByName('__section_cap__'), undefined);
    view.destroy();
    console.log('   [PASS] ThreeJsView section-cap="solid" & section-cap-color');
  }

  // 4. Web Tape Measure Escape cancels/clears via capture phase + emits measurecancel/measureclear
  {
    const prevWin = (globalThis as Record<string, unknown>).window;
    const winListeners: Array<{type: string; fn: (e: unknown) => void; capture: boolean}> = [];
    (globalThis as Record<string, unknown>).window = {
      addEventListener(type: string, fn: (e: unknown) => void, capture?: boolean) {
        winListeners.push({type, fn, capture: Boolean(capture)});
      },
      removeEventListener(type: string, fn: (e: unknown) => void, capture?: boolean) {
        const idx = winListeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === Boolean(capture));
        if (idx >= 0) winListeners.splice(idx, 1);
      },
    };
    try {
      const attrs = new Map<string, string>([['spatial-measure', 'tape']]);
      const dispatched: string[] = [];
      let renderCount = 0;
      const el = {
        getAttribute: (k: string) => attrs.get(k) ?? null,
        hasAttribute: (k: string) => attrs.has(k),
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent(ev: {type: string}) {
          dispatched.push(ev.type);
          return true;
        },
        viewer: {
          meshes: [],
          bounds: {center: [0, 0, 0], radius: 2},
          requestRender: () => {
            renderCount++;
          },
          addDynamicMesh: () => ({id: 1}),
          removeDynamicMesh: () => {},
        },
      };
      spatialMeasurePlugin.onElementConnected?.(el);
      const keyEntry = winListeners.find((l) => l.type === 'keydown');
      assert.ok(keyEntry && keyEntry.capture === true, 'Escape listener must bind in capture phase');

      // Idle Escape does NOT preventDefault so host drawer Escape still works
      let prevented = false;
      let stopped = false;
      keyEntry!.fn({
        key: 'Escape',
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
      });
      assert.strictEqual(prevented, false);
      assert.strictEqual(stopped, false);

      // Start an active tape segment -> Escape must stopImmediatePropagation + preventDefault + emit measurecancel
      const ctrl = (await import('../src/xr/plugins/spatial-measure')).getSpatialMeasureController(el);
      // tslint:disable-next-line:no-any
      ctrl.beginTape(el.viewer as any, [0, 0, 0], 'mouse', 'm');
      keyEntry!.fn({
        key: 'Escape',
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
      });
      assert.strictEqual(prevented, true, 'Active tape Escape must call preventDefault');
      assert.strictEqual(stopped, true, 'Active tape Escape must stop propagation');
      assert.ok(dispatched.includes('measurecancel'), 'Active tape Escape must emit measurecancel');
      assert.ok(renderCount >= 1);

      spatialMeasurePlugin.onElementDisconnected?.(el);
    } finally {
      (globalThis as Record<string, unknown>).window = prevWin;
    }
    console.log('   [PASS] Web tape measure Escape capture + measurecancel/measureclear');
  }

  // 5. Sandbox worker source inlines domain kits alongside inlineEngineSource
  {
    const src = buildSandboxWorkerSource('https://example.com/engine.js', 'nonce123', {
      inlineEngineSource: '/*ENGINE_BODY*/',
      kitSrcs: ['https://example.com/three-live-kits.min.js'],
      inlineKitSources: ['/*KIT_BODY*/'],
    });
    assert.ok(src.includes('/*ENGINE_BODY*/\n/*KIT_BODY*/\n'), 'Domain kit source must inline right after engine source');
    assert.ok(!src.includes('"kitSrcs"'), 'SandboxWorkerConfig must omit kitSrcs when kits are already inlined');
    console.log('   [PASS] Sandbox worker inlineKitSources');
  }

  console.log('=== All WebGPU Readback, Section Caps, Measure Escape & Sandbox Kits Tests Passed ===');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
