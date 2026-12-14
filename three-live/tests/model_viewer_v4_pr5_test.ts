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
 * @fileoverview `<model-viewer>` v4.4.0 parity, PR 5:
 * `<extra-model>` multi-model composition (`ExtraModelElement`, transforms,
 * `background`, deferred bounds, synced animation duration, `data-model-index`,
 * `remote_content` / `mapURLs` / `withCredentials`), AR extras (`prepareUSDZ`,
 * `ar-usdz-max-texture-size`, `ar-placement`, `ar-scale="fixed"`,
 * `quick-look-button-tapped`, `xr-environment`, `ar-tracking`), and
 * `registerEffectComposer` / `registerRenderer` hooks.
 */

import * as THREE from 'three';
import {launchQuickLook} from '../src/ar-handoff';
import {
  ExtraModelElement,
  defineExtraModel,
  eulerYXZToQuat,
  mergeGLBModels,
  parseExtraVec3,
} from '../src/extra-model';
import {packGLBDataToArrayBuffer, toGLBData, type GLBData} from '../src/glb-utils';
import {resolveHotspotPose} from '../src/hotspots';
import {webxrPlugin} from '../src/plugins/webxr';
import {decodeStoredPngRgba, encodeStoredPngBytes} from '../src/raw-image';
import {getSharedRegistry} from '../src/plugin';
import {createUSDZBlob, glbToUSDZ} from '../src/three-convert';
import {
  ThreeJsView,
  type EffectComposerInterface,
  type RendererInterface,
} from '../src/three-js-view';
import {
  ThreeLiveElement,
  getRegisteredPluginAttributes,
} from '../src/three-live-element';
import {xrEnginePlugin} from '../src/xr/xr-plugin';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

function near(a: number, b: number, eps = 1e-3): boolean {
  return Math.abs(a - b) <= eps;
}

/** Builds a minimal valid 1-triangle GLB (optionally with an embedded PNG texture and animation). */
function makeMinimalGLB(opts?: {
  offset?: [number, number, number];
  pngSize?: [number, number];
  animName?: string;
  animDuration?: number;
}): GLBData {
  const [ox, oy, oz] = opts?.offset ?? [0, 0, 0];
  const positions = new Float32Array([
    ox, oy, oz,
    ox + 1, oy, oz,
    ox, oy + 1, oz,
  ]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
  const indices = new Uint16Array([0, 1, 2]);

  const chunks: Uint8Array[] = [];
  const bvs: Array<{buffer: number; byteOffset: number; byteLength: number}> = [];
  let off = 0;
  const pushBytes = (bytes: Uint8Array): number => {
    const pad = (4 - (off % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      off += pad;
    }
    const idx = bvs.length;
    bvs.push({buffer: 0, byteOffset: off, byteLength: bytes.byteLength});
    chunks.push(bytes);
    off += bytes.byteLength;
    return idx;
  };

  const posBv = pushBytes(new Uint8Array(positions.buffer));
  const normBv = pushBytes(new Uint8Array(normals.buffer));
  const uvBv = pushBytes(new Uint8Array(uvs.buffer));
  const idxBv = pushBytes(new Uint8Array(indices.buffer));

  // tslint:disable-next-line:no-any
  const gltf: any = {
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: [0]}],
    nodes: [{name: 'TriNode', mesh: 0}],
    meshes: [
      {
        name: 'TriMesh',
        primitives: [
          {
            attributes: {POSITION: 0, NORMAL: 1, TEXCOORD_0: 2},
            indices: 3,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      {
        name: 'TriMat',
        pbrMetallicRoughness: {baseColorFactor: [0.8, 0.4, 0.2, 1]},
      },
    ],
    accessors: [
      {
        bufferView: posBv,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [ox, oy, oz],
        max: [ox + 1, oy + 1, oz],
      },
      {bufferView: normBv, componentType: 5126, count: 3, type: 'VEC3'},
      {bufferView: uvBv, componentType: 5126, count: 3, type: 'VEC2'},
      {bufferView: idxBv, componentType: 5123, count: 3, type: 'SCALAR'},
    ],
    bufferViews: bvs,
  };

  if (opts?.pngSize) {
    const [w, h] = opts.pngSize;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 200;
      rgba[i * 4 + 1] = 80;
      rgba[i * 4 + 2] = 40;
      rgba[i * 4 + 3] = 255;
    }
    const png = encodeStoredPngBytes({width: w, height: h, data: rgba});
    const imgBv = pushBytes(png);
    gltf.images = [{bufferView: imgBv, mimeType: 'image/png', name: 'tex0'}];
    gltf.textures = [{source: 0}];
    gltf.materials[0].pbrMetallicRoughness.baseColorTexture = {index: 0};
  }

  if (opts?.animName) {
    const dur = opts.animDuration ?? 1.5;
    const times = new Float32Array([0, dur]);
    const vals = new Float32Array([0, 0, 0, 1, 0, 0]);
    const tBv = pushBytes(new Uint8Array(times.buffer));
    const vBv = pushBytes(new Uint8Array(vals.buffer));
    const tAcc = gltf.accessors.length;
    gltf.accessors.push({
      bufferView: tBv,
      componentType: 5126,
      count: 2,
      type: 'SCALAR',
      min: [0],
      max: [dur],
    });
    const vAcc = gltf.accessors.length;
    gltf.accessors.push({
      bufferView: vBv,
      componentType: 5126,
      count: 2,
      type: 'VEC3',
    });
    gltf.animations = [
      {
        name: opts.animName,
        samplers: [{input: tAcc, output: vAcc, interpolation: 'LINEAR'}],
        channels: [{sampler: 0, target: {node: 0, path: 'translation'}}],
      },
    ];
  }

  const bin = new Uint8Array(off);
  let cursor = 0;
  for (const c of chunks) {
    bin.set(c, cursor);
    cursor += c.byteLength;
  }
  gltf.buffers = [{byteLength: bin.byteLength}];
  return {gltf, bin};
}

/** Extracts stored (uncompressed) entries from a USDZ zip archive. */
function readUsdzEntries(usdz: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(usdz.buffer, usdz.byteOffset, usdz.byteLength);
  const out = new Map<string, Uint8Array>();
  let pos = 0;
  while (pos + 30 <= usdz.byteLength) {
    const sig = view.getUint32(pos, true);
    if (sig !== 0x04034b50) break;
    const compSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = Buffer.from(usdz.subarray(pos + 30, pos + 30 + nameLen)).toString('utf8');
    const dataStart = pos + 30 + nameLen + extraLen;
    out.set(name, usdz.subarray(dataStart, dataStart + compSize));
    pos = dataStart + compSize;
  }
  return out;
}

/** Creates a lightweight mock DOM element supporting attributes, events, and child queries. */
function makeMockElement(tag: string) {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Array<(ev: Event) => void>>();
  // tslint:disable-next-line:no-any
  const el: any = {
    tagName: tag.toUpperCase(),
    style: {} as Record<string, string>,
    children: [] as unknown[],
    parentNode: null as unknown,
    dataset: {} as Record<string, string>,
    getAttribute(k: string) {
      return attrs.get(k) ?? null;
    },
    hasAttribute(k: string) {
      return attrs.has(k);
    },
    setAttribute(k: string, v: string) {
      const oldVal = attrs.get(k) ?? null;
      attrs.set(k, String(v));
      if (typeof el.attributeChangedCallback === 'function') {
        el.attributeChangedCallback(k, oldVal, String(v));
      }
    },
    removeAttribute(k: string) {
      const oldVal = attrs.get(k) ?? null;
      attrs.delete(k);
      if (typeof el.attributeChangedCallback === 'function') {
        el.attributeChangedCallback(k, oldVal, null);
      }
    },
    addEventListener(type: string, fn: (ev: Event) => void) {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(ev: Event) {
      const target = ev.target ?? el;
      try {
        Object.defineProperty(ev, 'target', {value: target, configurable: true});
      } catch {
        // Ignore non-configurable target in real DOM Event.
      }
      for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
      if ((ev as CustomEvent).bubbles && el.parentNode?.dispatchEvent) {
        el.parentNode.dispatchEvent(ev);
      }
      return true;
    },
    appendChild(child: any) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child: any) {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      child.parentNode = null;
      return child;
    },
    remove() {
      el.parentNode?.removeChild?.(el);
    },
    querySelectorAll(sel: string) {
      const want = sel.toUpperCase();
      return el.children.filter((c: any) => c.tagName === want);
    },
    querySelector(sel: string) {
      return el.querySelectorAll(sel)[0] ?? null;
    },
  };
  return el;
}

/** Instantiates a mock ExtraModelElement with prototype getters/setters & attributeChangedCallback. */
function makeExtraModelNode(): ExtraModelElement & ReturnType<typeof makeMockElement> {
  const node = makeMockElement('extra-model');
  Object.setPrototypeOf(node, ExtraModelElement.prototype);
  return node;
}

/** Builds a minimal headless ThreeJsView shell exercising real prototype methods without WebGL. */
function makeHeadlessView() {
  // tslint:disable-next-line:no-any
  const view: any = Object.create(ThreeJsView.prototype);
  view.destroyed = false;
  view.backendReady = true;
  view.scene = new THREE.Scene();
  view.backdropRoot = new THREE.Group();
  view.modelRoot = new THREE.Group();
  view.modelRoot.matrixAutoUpdate = false;
  view.modelRootMatrix = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  ]);
  view.scene.add(view.modelRoot);
  view.camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
  view.camera.position.set(0, 0, 5);
  view.camera.lookAt(0, 0, 0);
  view.camera.updateMatrixWorld(true);
  view.renderer = {
    shadowMap: {enabled: true},
    renderCalls: 0,
    setPixelRatio() {},
    setSize() {},
    render() {
      this.renderCalls++;
    },
  };
  view.canvas = {width: 640, height: 480};
  view.lastCssWidth = 640;
  view.lastCssHeight = 480;
  view.maxDpr = 1;
  view.dynamicDprScale = 1;
  view.opts = {};
  view.gltfRoot = null;
  view.gltf = null;
  view.gltfParser = null;
  view.meshObjects = [];
  view.primaryMeshObjects = [];
  view.extraModels = [];
  view.extraUrls = [];
  view.boundsAndShadowDirty = false;
  view.bounds = {min: [0, 0, 0], max: [0, 0, 0], center: [0, 0, 0], radius: 1};
  view.renderSphere = null;
  view.framingRadius = null;
  view.customTarget = null;
  view.followTarget = null;
  view.turntableRotation = 0;
  view.lastAppliedTurntable = 0;
  view.userAdjustedDistance = false;
  view.initialDistance = 5;
  view.currDistance = 5;
  view.targetDistance = 5;
  view.idealAspect = 1;
  view.threeClips = [];
  view.animations = [];
  view.mixer = null;
  view.activeAction = null;
  view.playingAnimation = false;
  view.autoplay = false;
  view.animationTimeScale = 1;
  view.animationCurrentTimeSec = 0;
  view.effectComposer = null;
  view.externalRenderer = null;
  view.lastEffectRenderTime = 0;
  view.stereoSBS = false;
  view.postProcessing = {
    render() {},
    renderOutlines() {},
    renderBloom() {},
    renderAO() {},
    clearScene() {},
  };
  view.adaptiveExposure = {enabled: false, settled: true, sample() {}};
  view.daylightSkyDome = null;
  view.projMatrix = new Float32Array(16);
  view.viewMatrix = new Float32Array(16);
  view.vp = new Float32Array(16);
  view.tmpMat4 = new THREE.Matrix4();
  view.createdTextures = new Set();
  view.createdVideos = new Set();
  view.activeVideoCount = 0;
  view.originalEmissives = new Map();
  view.originalEmissiveIntensities = new Map();
  view.meshMobilities = new Map();
  view.selectedMeshNames = new Set();
  view.syntheticMeshMap = new Map();
  view.sceneLights = [];
  view.studioLights = {visible: true};
  view.contactShadow = {invalidate() {}, render() {}};
  view.applySectionPlaneFromElement = () => {};
  view.syncXRLights = () => {};
  view.syncMeshesToThree = () => {};
  view.clearMeshBVHs = () => {};
  view.clearSceneLights = () => {};
  view.nodeObjects = [];
  view.meshes = [];
  view.renderCalls = 0;
  view.renderDirty = false;
  view.requestRender = () => {
    view.renderDirty = true;
  };
  view.getEffectiveDpr = () => 1;
  view.buildMeshBVHs = () => {};
  view.syncWorldMatrices = () => {
    view.scene.updateMatrixWorld(true);
  };
  view.updateGroundedSkybox = () => {};
  view.fitShadowCastingLight = () => {};
  view.invalidateShadowMap = () => {};
  view.updateCameraTransform = () => {
    view.camera.updateMatrixWorld(true);
  };
  view.computeDefaultInitialDistance = () => 5;
  view.clampDistance = (d: number) => d;
  view.disposeObjectSubtree = () => {};
  view.sanitizeGltfExternalUris = () => {};
  view.compressionLoaders = {
    preload: async () => {},
    prepareForGltf: () => {},
  };
  view.whenTexturesReady = async () => {};
  return view;
}

async function main(): Promise<void> {
  console.log('=== Model-Viewer v4.4.0 Parity PR 5 Tests ===');

  // -------------------------------------------------------------------------
  // 1. <extra-model> Element, Attribute Defaults, Events & Transform Parsers
  // -------------------------------------------------------------------------
  {
    const prevCE = (globalThis as any).customElements;
    const registry = new Map<string, unknown>();
    (globalThis as any).customElements = {
      get: (tag: string) => registry.get(tag),
      define: (tag: string, ctor: unknown) => registry.set(tag, ctor),
    };
    try {
      defineExtraModel();
      assert(registry.get('extra-model') === ExtraModelElement, 'defineExtraModel registers <extra-model>');
      assert(ExtraModelElement.is === 'extra-model', 'ExtraModelElement.is === "extra-model"');
      assert(
        ExtraModelElement.observedAttributes.join(',') ===
          'src,offset,orientation,scale,animation-name,background',
        'ExtraModelElement observes all 6 upstream attributes',
      );
    } finally {
      (globalThis as any).customElements = prevCE;
    }

    const parent = makeMockElement('model-viewer');
    const extra = makeExtraModelNode();
    parent.appendChild(extra);

    assert(extra.src === null, 'extra.src defaults to null');
    assert(extra.offset === '0m 0m 0m', 'extra.offset defaults to "0m 0m 0m"');
    assert(extra.orientation === '0deg 0deg 0deg', 'extra.orientation defaults to "0deg 0deg 0deg"');
    assert(extra.scale === '1 1 1', 'extra.scale defaults to "1 1 1"');
    assert(extra.animationName === null, 'extra.animationName defaults to null');
    assert(extra.background === false, 'extra.background defaults to false');

    const events: CustomEvent[] = [];
    parent.addEventListener('extra-model-changed', (ev: Event) => {
      events.push(ev as CustomEvent);
    });

    extra.src = 'chair.glb';
    extra.offset = '200cm 1000mm -1.5m';
    extra.orientation = '0deg 0deg 90deg';
    extra.scale = '2';
    extra.animationName = 'spin';
    extra.background = true;

    assert(events.length === 6, `all 6 property mutations fire extra-model-changed (got ${events.length})`);
    assert(events[0].detail.srcChanged === true && events[0].detail.src === 'chair.glb', 'src change sets detail.srcChanged=true');
    assert(events[1].detail.srcChanged === false && events[1].detail.offset === '200cm 1000mm -1.5m', 'offset change sets srcChanged=false');
    assert(events[4].detail.animationName === 'spin', 'animationName reflects animation-name attribute');
    assert(events[5].detail.background === true && extra.background === true, 'background boolean setter/getter works');

    extra.setAttribute('background', 'false');
    assert(extra.background === false, 'background="false" resolves to false');
    extra.background = false;
    assert(!extra.hasAttribute('background'), 'background=false removes attribute');

    const offNorm = parseExtraVec3('200cm 1000mm -1.5m', 0);
    assert(
      near(offNorm[0], 2) && near(offNorm[1], 1) && near(offNorm[2], -1.5),
      `parseExtraVec3 normalizes cm/mm/m to meters (got ${offNorm.join(',')})`,
    );
    const offCalc = parseExtraVec3('calc(1m + 50cm) 0m calc(-2m / 2)', 0);
    assert(
      near(offCalc[0], 1.5) && near(offCalc[1], 0) && near(offCalc[2], -1),
      `parseExtraVec3 evaluates calc() (got ${offCalc.join(',')})`,
    );
    const scScalar = parseExtraVec3('2.5', 1, true);
    assert(
      near(scScalar[0], 2.5) && near(scScalar[1], 2.5) && near(scScalar[2], 2.5),
      'parseExtraVec3 supports scalar scale shorthand',
    );
    const rotRad = parseExtraVec3('0deg 0deg 90deg', 0);
    const q = eulerYXZToQuat(rotRad[0], rotRad[1], rotRad[2]);
    assert(
      near(q[1], Math.sin(Math.PI / 4)) && near(q[3], Math.cos(Math.PI / 4)),
      `eulerYXZToQuat(0, 0, 90deg) produces expected Y-rotation quaternion (got ${q.join(',')})`,
    );

    // mergeGLBModels
    const glbA = makeMinimalGLB({offset: [0, 0, 0], pngSize: [4, 4]});
    const glbB = makeMinimalGLB({offset: [0, 0, 0], animName: 'slide', animDuration: 2.0});
    const merged = mergeGLBModels([
      {glb: glbA},
      {glb: glbB, offset: [5, 0, 0], orientation: [0, 0, Math.PI / 2], scale: [2, 2, 2]},
    ]);
    const reparsed = toGLBData(packGLBDataToArrayBuffer(merged));
    assert(reparsed.gltf.meshes.length === 2, 'mergeGLBModels merges meshes from both models');
    assert(reparsed.gltf.scenes[0].nodes.length === 2, 'mergeGLBModels puts both model roots in scene 0');
    const wrapperNode = reparsed.gltf.nodes[reparsed.gltf.scenes[0].nodes[1]];
    assert(
      wrapperNode.translation?.[0] === 5 &&
        wrapperNode.scale?.[0] === 2 &&
        near(wrapperNode.rotation?.[1] ?? 0, Math.sin(Math.PI / 4)),
      'mergeGLBModels wraps extra model with TRS node',
    );
    assert(reparsed.gltf.animations?.length === 1 && reparsed.gltf.animations[0].name === 'slide', 'mergeGLBModels preserves & rebases animations');
  }

  // -------------------------------------------------------------------------
  // 2. Multi-Model ThreeJsView: transforms, background, deferred bounds,
  //    synced animation duration, and hotspot data-model-index
  // -------------------------------------------------------------------------
  {
    const view = makeHeadlessView();
    // Primary model (index 0): 1x1x1 box at [0,0,0]..[1,1,1]
    const primaryRoot = new THREE.Group();
    const primaryGeo = new THREE.BufferGeometry();
    primaryGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3),
    );
    primaryGeo.setAttribute(
      'normal',
      new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3),
    );
    primaryGeo.setIndex([0, 1, 2]);
    const primaryMesh = new THREE.Mesh(primaryGeo, new THREE.MeshStandardMaterial({name: 'PrimaryMat'}));
    primaryMesh.userData = {__tlMeshIndex: 0, __tlModelIndex: 0, __tlGltfMesh: 0, __tlGltfPrim: 0};
    primaryRoot.add(primaryMesh);
    view.gltfRoot = primaryRoot;
    view.modelRoot.add(primaryRoot);
    view.primaryMeshObjects = [primaryMesh];
    view.meshObjects = [primaryMesh];
    view.gltf = {asset: {version: '2.0'}, materials: [{name: 'PrimaryMat'}], meshes: [{primitives: [{material: 0}]}]};

    // Mock GLTFLoader.parse for loadExtraModels
    const extraGlb1 = makeMinimalGLB({animName: 'horse_A_', animDuration: 1.25});
    const extraGlb2 = makeMinimalGLB({offset: [0, 0, 0]});
    let parseCount = 0;
    view.loader = {
      parse(_buf: ArrayBuffer, _path: string, onLoad: (res: any) => void) {
        const isFirst = parseCount++ % 2 === 0;
        const g = new THREE.Group();
        const geo = new THREE.BufferGeometry();
        geo.setAttribute(
          'position',
          new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3),
        );
        geo.setAttribute(
          'normal',
          new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3),
        );
        geo.setIndex([0, 1, 2]);
        const mat = new THREE.MeshStandardMaterial({name: isFirst ? 'ExtraMat1' : 'ExtraMat2'});
        const m = new THREE.Mesh(geo, mat);
        m.name = isFirst ? 'ExtraMesh1' : 'ExtraMesh2';
        g.add(m);
        const clip = isFirst
          ? new THREE.AnimationClip('horse_A_', 1.25, [
              new THREE.VectorKeyframeTrack('ExtraMesh1.position', [0, 1.25], [0, 0, 0, 1, 0, 0]),
            ])
          : null;
        onLoad({
          scene: g,
          animations: clip ? [clip] : [],
          parser: {associations: new Map([[m, {meshes: 0, primitives: 0}], [mat, {materials: 0}]])},
        });
      },
    };

    const wrappers = await view.loadExtraModels([
      {
        glb: extraGlb1,
        url: 'horse.glb',
        offset: '200cm 1000mm -1.5m',
        orientation: '0deg 0deg 90deg',
        scale: '1 1 1',
        animationName: 'horse_A_',
        background: false,
      },
      {
        glb: extraGlb2,
        url: 'bg-room.glb',
        offset: '50 0 0',
        orientation: '0deg 0deg 0deg',
        scale: '10 10 10',
        background: true,
      },
    ]);

    assert(wrappers.length === 2, 'loadExtraModels returns SceneGraphModel wrapper for each extra model');
    assert(view.getModels().length === 3, 'getModels() includes primary + 2 extra models');
    assert(view.extraUrls.join(',') === 'horse.glb,bg-room.glb', 'extraUrls tracks loaded extra model URLs');

    const m1 = view.getModels()[1];
    const m2 = view.getModels()[2];
    assert(
      near(m1.position.x, 2) && near(m1.position.y, 1) && near(m1.position.z, -1.5),
      'extra model 1 normalizes offset cm/mm/m to meters',
    );
    assert(
      near(m1.quaternion.y, Math.sin(Math.PI / 4)) && near(m1.quaternion.w, Math.cos(Math.PI / 4)),
      'extra model 1 applies YXZ Euler orientation quaternion',
    );
    assert(m2.userData.boundsIgnore === true, 'background extra model sets boundsIgnore=true');
    assert(view.bounds.max[0] < 10, `background extra model at x=50 is excluded from framing bounds (maxX=${view.bounds.max[0]})`);
    assert(
      view.getExtraModelExportEntries(false).length === 1 &&
        view.getExtraModelExportEntries(true).length === 2,
      'getExtraModelExportEntries(false) excludes background models (for USDZ) while (true) includes them',
    );

    // Deferred bounds recalculation (matching upstream extra-model-spec.ts test 7)
    const oldMaxX = view.bounds.max[0];
    view.updateModelTransforms(1, '10 0 0');
    assert(view.boundsAndShadowDirty === true, 'updateModelTransforms marks boundsAndShadowDirty=true');
    assert(view.bounds.max[0] === oldMaxX, 'boundingBox is NOT recalculated synchronously on offset change');
    view.updateBoundingBoxAndShadowIfDirty();
    assert(view.boundsAndShadowDirty === false, 'updateBoundingBoxAndShadowIfDirty clears dirty flag');
    assert(view.bounds.max[0] > oldMaxX, `boundingBox expands after flush (${oldMaxX} -> ${view.bounds.max[0]})`);

    // Animation duration syncing across primary (no clips) + extra model (1.25s clip)
    assert(near(view.getDuration(), 1.25), `getDuration() returns longest animation across all models (got ${view.getDuration()})`);
    view.playAnimation();
    assert(view.playingAnimation === true, 'playAnimation() activates extra model animation when primary has none');
    view.evaluateAnimation(0.6);
    assert(near(view.getCurrentTime(), 0.6), `evaluateAnimation scrubs extra model mixer (got ${view.getCurrentTime()})`);
    view.setTimeScale(2.5);
    assert(view.extraModels[0].mixer.timeScale === 2.5, 'setTimeScale updates extra model mixers');

    // Hotspot data-model-index attachment (surface override + static transform)
    const surfaceHotspot = makeMockElement('button');
    surfaceHotspot.setAttribute('data-model-index', '1');
    // Legacy 8-number data-surface implies index 0; data-model-index="1" must override it!
    surfaceHotspot.setAttribute('data-surface', '0 0 0 1 2 0.3 0.3 0.4');
    const surfPose = resolveHotspotPose(surfaceHotspot, view);
    assert(
      surfPose !== null && surfPose.position[0] > 9.5,
      `data-model-index="1" overrides 8-number data-surface to evaluate on extra model 1 at x=10 (got x=${surfPose?.position[0]})`,
    );

    const staticHotspot = makeMockElement('button');
    staticHotspot.setAttribute('data-model-index', '1');
    staticHotspot.setAttribute('data-position', '0m 0m 0m');
    staticHotspot.setAttribute('data-normal', '0m 1m 0m');
    const staticPose = resolveHotspotPose(staticHotspot, view);
    assert(
      staticPose !== null && near(staticPose.position[0], 10) && near(staticPose.position[1], 0),
      `data-model-index="1" transforms static hotspot into model 1 world space (got ${staticPose?.position.join(',')})`,
    );

    // Removal of extra models
    await view.loadExtraModels([], false);
    assert(view.getModels().length === 1 && view.extraUrls.length === 0, 'loadExtraModels([], false) keeps primary and removes extra models');

    // Clear all when primary src is null
    await view.loadExtraModels([], true);
    assert(view.getModels().length === 0 && view.extraUrls.length === 0, 'loadExtraModels([], true) clears all models');
  }

  // -------------------------------------------------------------------------
  // 3. ThreeLiveElement <extra-model> capability check, mapURLs, withCredentials,
  //    extraModels getter, src=null reset
  // -------------------------------------------------------------------------
  {
    const prevFetch = globalThis.fetch;
    const prevMap = ThreeLiveElement.mapURLs;
    const fetched: Array<{url: string; credentials?: RequestCredentials}> = [];
    const glbBytes = packGLBDataToArrayBuffer(makeMinimalGLB());

    // tslint:disable-next-line:no-any
    const el: any = Object.create(ThreeLiveElement.prototype);
    const attrs = new Map<string, string>([['with-credentials', '']]);
    const extraEl = makeExtraModelNode();
    extraEl.setAttribute('src', 'extra-chair.glb');
    extraEl.setAttribute('offset', '3 0 0');
    const children = [extraEl];
    const fired: Array<{type: string; detail: any}> = [];
    const view = makeHeadlessView();
    let loadedSpecs: any[] = [];
    view.loadExtraModels = async (specs: any[], clearPrimary: boolean) => {
      loadedSpecs = specs;
      if (clearPrimary) view.gltfRoot = null;
      view.extraModels = specs.map((s) => ({
        root: new THREE.Group(),
        meshes: [],
        gltf: s.glb.gltf,
        parser: null,
        model: {materials: []},
        mixer: null,
        clips: [],
        activeAction: null,
        animationName: s.animationName ?? null,
        background: Boolean(s.background),
        offset: [0, 0, 0],
        orientation: [0, 0, 0],
        scale: [1, 1, 1],
        glbData: s.glb,
      }));
      return view.extraModels.map((e: any) => e.model);
    };
    view.getExtraModels = () => view.extraModels.map((e: any) => e.model);
    view.clearScene = () => {
      view.gltfRoot = null;
      view.extraModels = [];
      view.extraUrls = [];
    };
    view.render = () => {};
    view.whenTexturesReady = async () => {};

    Object.assign(el, {
      viewer: view,
      isConnectedEl: true,
      isModelLoaded: false,
      isLoadingPrimary: false,
      posterForcedVisible: false,
      loadedExtraUrlsKey: '',
      extraModelSyncToken: 0,
      preparedUsdzCache: null,
      preparedUsdzUrls: new Set<string>(),
      currentModel: null,
      _originalGltfJson: null,
      getAttr: (k: string) => attrs.get(k) ?? null,
      hasAttribute: (k: string) => attrs.has(k),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      removeAttribute: (k: string) => attrs.delete(k),
      querySelectorAll: (sel: string) => (sel === 'extra-model' ? children : []),
      checkCapability: (cap: string) => cap === 'remote_content' ? !attrs.has('deny-remote') : true,
      fireEvent: (type: string, detail?: any) => fired.push({type, detail}),
      hidePoster: () => {},
      syncModelVisibility: () => {},
      updateHotspots: () => {},
      syncSchema: () => {},
    });

    try {
      ThreeLiveElement.mapURLs((u) => `https://cdn.example.com/${u}`);
      globalThis.fetch = (async (input: any, init?: RequestInit) => {
        fetched.push({url: String(input), credentials: init?.credentials});
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => glbBytes.slice(0),
        } as Response;
      }) as typeof fetch;

      await el.syncExtraModels(true);
      assert(
        fetched.length === 1 &&
          fetched[0].url === 'https://cdn.example.com/extra-chair.glb' &&
          fetched[0].credentials === 'include',
        'extra-model fetch respects mapURLs() and withCredentials',
      );
      assert(loadedSpecs.length === 1 && loadedSpecs[0].offset === '3 0 0', 'syncExtraModels passes extra-model transforms to viewer');
      assert(el.extraModels.length === 1 && Boolean(extraEl.model), 'el.extraModels and extraEl.model are populated');
      assert(fired.some((e) => e.type === 'load'), 'syncExtraModels emits load event');

      // Removing extra model when src is null clears scene
      children.length = 0;
      await el.syncExtraModels(true);
      assert(el.extraModels.length === 0 && el.isModelLoaded === false, 'removing all extra-models when src is null resets viewer');

      // Capability denial blocks extra-model fetch and fires error event
      children.push(extraEl);
      attrs.set('deny-remote', '1');
      fired.length = 0;
      await el.syncExtraModels(true);
      assert(
        fired.some((e) => e.type === 'error' && e.detail?.type === 'loadfailure'),
        'remote_content capability denial blocks extra-model fetch and fires error',
      );
    } finally {
      globalThis.fetch = prevFetch;
      ThreeLiveElement.mapURLs((u) => u);
      void prevMap;
    }
  }

  // -------------------------------------------------------------------------
  // 4. AR Extras: prepareUSDZ, ar-usdz-max-texture-size, ar-placement,
  //    ar-scale="fixed", src hash preservation & quick-look-button-tapped
  // -------------------------------------------------------------------------
  {
    // Direct glbToUSDZ texture downscale + anchoring test
    const texturedGlb = makeMinimalGLB({pngSize: [64, 32]});
    const fullUsdz = glbToUSDZ(packGLBDataToArrayBuffer(texturedGlb), {
      includeAnchoringProperties: true,
    });
    const fullEntries = readUsdzEntries(fullUsdz);
    const fullUsda = Buffer.from(fullEntries.get('model.usda')!).toString('utf8');
    assert(
      fullUsda.includes('preliminary:anchoring:type = "plane"') &&
        fullUsda.includes('preliminary:planeAnchoring:alignment = "horizontal"'),
      'glbToUSDZ with includeAnchoringProperties=true emits horizontal plane anchoring',
    );
    const fullTexEntry = [...fullEntries.entries()].find(([k]) => k.endsWith('.png'));
    const fullDec = fullTexEntry ? decodeStoredPngRgba(fullTexEntry[1], 4096) : null;
    assert(fullDec?.width === 64 && fullDec?.height === 32, 'unclamped USDZ preserves 64x32 embedded PNG');

    const cappedUsdz = glbToUSDZ(packGLBDataToArrayBuffer(texturedGlb), {
      includeAnchoringProperties: false,
      maxTextureSize: 16,
    });
    const cappedEntries = readUsdzEntries(cappedUsdz);
    const cappedUsda = Buffer.from(cappedEntries.get('model.usda')!).toString('utf8');
    assert(
      !cappedUsda.includes('preliminary:anchoring:type') &&
        !cappedUsda.includes('preliminary:planeAnchoring:alignment'),
      'glbToUSDZ with includeAnchoringProperties=false (wall) omits anchoring attributes',
    );
    const cappedTexEntry = [...cappedEntries.entries()].find(([k]) => k.endsWith('.png'));
    const cappedDec = cappedTexEntry ? decodeStoredPngRgba(cappedTexEntry[1], 4096) : null;
    assert(
      cappedDec?.width === 16 && cappedDec?.height === 8,
      `ar-usdz-max-texture-size=16 downscales 64x32 PNG to 16x8 (got ${cappedDec?.width}x${cappedDec?.height})`,
    );

    // ThreeLiveElement.prepareUSDZ() + caching + revocation + hash + ar-scale="fixed"
    const prevReg = getSharedRegistry().arProvider;
    const prevCreate = URL.createObjectURL;
    const prevRevoke = URL.revokeObjectURL;
    const createdBlobs = new Map<string, Blob>();
    const revokedUrls: string[] = [];
    let blobSeq = 0;
    let createUsdzCalls = 0;

    try {
      getSharedRegistry().arProvider = {
        ...prevReg,
        createUSDZBlob: (src: any, opts?: any) => {
          createUsdzCalls++;
          return createUSDZBlob(src, opts);
        },
        activateAR: prevReg?.activateAR ?? (async () => ({mode: null, success: false})),
      };
      (URL as any).createObjectURL = (blob: Blob) => {
        const u = `blob:https://test.local/usdz-${++blobSeq}`;
        createdBlobs.set(u, blob);
        return u;
      };
      (URL as any).revokeObjectURL = (url: string) => {
        revokedUrls.push(url);
      };

      // tslint:disable-next-line:no-any
      const el: any = Object.create(ThreeLiveElement.prototype);
      const attrs = new Map<string, string>([
        ['src', 'https://example.com/cube.glb#custom=banner.html'],
        ['ar-scale', 'fixed'],
        ['ar-placement', 'floor'],
        ['orientation', '0deg 0deg 45deg'],
        ['ar-usdz-max-texture-size', '16'],
      ]);
      Object.assign(el, {
        isModelLoaded: true,
        isConnectedEl: true,
        currentModel: texturedGlb,
        preparedUsdzCache: null,
        preparedUsdzUrls: new Set<string>(),
        viewer: {
          destroy: () => {},
          getModels: () => [new THREE.Group()],
          getExtraModelExportEntries: () => [],
          getExtraModels: () => [],
          getModel: () => ({
            exportToGltf: async (gltf: any, bin: Uint8Array) => ({gltf, bin}),
          }),
        },
        getAttr: (k: string) => attrs.get(k) ?? null,
        hasAttribute: (k: string) => attrs.has(k),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        setAttribute: (k: string, v: string) => {
          const old = attrs.get(k) ?? null;
          attrs.set(k, v);
          el.attributeChangedCallback(k, old, v);
        },
        removeAttribute: (k: string) => {
          const old = attrs.get(k) ?? null;
          attrs.delete(k);
          el.attributeChangedCallback(k, old, null);
        },
        querySelectorAll: () => [],
        syncModelTransform: () => {},
        syncScrollListener: () => {},
        fireEvent: () => {},
      });

      assert(el.arUsdzMaxTextureSize === 16, 'arUsdzMaxTextureSize getter parses attribute');
      el.arUsdzMaxTextureSize = 512;
      assert(attrs.get('ar-usdz-max-texture-size') === '512', 'arUsdzMaxTextureSize setter writes attribute');
      el.arUsdzMaxTextureSize = 'auto';
      assert(!attrs.has('ar-usdz-max-texture-size') && el.arUsdzMaxTextureSize === Infinity, 'arUsdzMaxTextureSize="auto" clears cap');
      el.arUsdzMaxTextureSize = 16;

      const u1 = await el.prepareUSDZ();
      assert(
        u1.startsWith('blob:') && u1.endsWith('#custom=banner.html&allowsContentScaling=0'),
        `prepareUSDZ preserves src hash and appends allowsContentScaling=0 (got ${u1})`,
      );
      assert(createUsdzCalls === 1, 'prepareUSDZ compiles USDZ once on first call');

      const u2 = await el.prepareUSDZ();
      assert(createUsdzCalls === 1 && u2.startsWith('blob:'), 'prepareUSDZ reuses cached Blob on repeated call');

      const blob1 = createdBlobs.get(u1.split('#')[0])!;
      const entries1 = readUsdzEntries(new Uint8Array(await blob1.arrayBuffer()));
      const usda1 = Buffer.from(entries1.get('model.usda')!).toString('utf8');
      assert(usda1.includes('preliminary:anchoring:type = "plane"'), 'prepareUSDZ floor includes plane anchoring');
      assert(usda1.includes('xformOp:orient'), 'prepareUSDZ applies element orientation transform');

      // Changing ar-placement invalidates cache & revokes prior URLs
      el.setAttribute('ar-placement', 'wall');
      assert(revokedUrls.length === 2, `cache invalidation revokes prior USDZ URLs (got ${revokedUrls.length})`);

      const u3 = await el.prepareUSDZ();
      assert(createUsdzCalls === 2, 'prepareUSDZ recompiles after ar-placement change');
      const blob3 = createdBlobs.get(u3.split('#')[0])!;
      const entries3 = readUsdzEntries(new Uint8Array(await blob3.arrayBuffer()));
      const usda3 = Buffer.from(entries3.get('model.usda')!).toString('utf8');
      assert(!usda3.includes('preliminary:anchoring:type'), 'prepareUSDZ wall omits plane anchoring');

      // disconnectedCallback revokes remaining tracked URLs
      el.disconnectedCallback();
      assert(revokedUrls.length === 3, 'disconnectedCallback revokes tracked prepared USDZ URLs');
    } finally {
      getSharedRegistry().arProvider = prevReg;
      (URL as any).createObjectURL = prevCreate;
      (URL as any).revokeObjectURL = prevRevoke;
    }

    // quick-look-button-tapped via launchQuickLook anchor message listener
    const prevDoc = (globalThis as any).document;
    try {
      const host = makeMockElement('model-viewer');
      host.setAttribute('capabilities', 'all');
      host.checkCapability = () => true;
      const anchor = makeMockElement('a');
      anchor.click = () => {};
      let tappedCount = 0;
      host.addEventListener('quick-look-button-tapped', () => tappedCount++);
      (globalThis as any).document = {
        createElement: (tag: string) => (tag === 'a' ? anchor : makeMockElement(tag)),
        body: makeMockElement('body'),
      };
      launchQuickLook('https://example.com/shoe.usdz#callToAction=Buy', {
        allowScale: false,
        host,
      });
      assert(
        anchor.getAttribute('href') === 'https://example.com/shoe.usdz#callToAction=Buy&allowsContentScaling=0',
        `launchQuickLook merges hash without duplicate # (got ${anchor.getAttribute('href')})`,
      );
      anchor.dispatchEvent({type: 'message', data: 'unrelated'} as unknown as Event);
      assert(tappedCount === 0, 'unrelated anchor message does not fire quick-look-button-tapped');
      anchor.dispatchEvent({type: 'message', data: '_apple_ar_quicklook_button_tapped'} as unknown as Event);
      assert(tappedCount === 1, '_apple_ar_quicklook_button_tapped fires quick-look-button-tapped');
    } finally {
      (globalThis as any).document = prevDoc;
    }
  }

  // -------------------------------------------------------------------------
  // 5. three-live-xr plugin-owned xr-environment & ar-tracking
  // -------------------------------------------------------------------------
  {
    void xrEnginePlugin;
    assert(
      getRegisteredPluginAttributes().includes('xr-environment'),
      'xrEnginePlugin registers plugin-owned "xr-environment" attribute',
    );
    assert(
      'xrEnvironment' in ThreeLiveElement.prototype,
      'xrEnginePlugin defines xrEnvironment property on ThreeLiveElement.prototype',
    );

    // xr-environment OFF on a DOM-like element omits light-estimation
    const hostOff = makeMockElement('three-live');
    const initOff: XRSessionInit = {optionalFeatures: []};
    webxrPlugin.onConfigureXRSessionInit!(hostOff, initOff);
    assert(
      !initOff.optionalFeatures!.includes('light-estimation') &&
        initOff.optionalFeatures!.includes('hit-test'),
      'onConfigureXRSessionInit omits light-estimation when xr-environment is unset',
    );

    // xr-environment ON includes light-estimation
    const hostOn = makeMockElement('three-live');
    hostOn.setAttribute('xr-environment', '');
    const initOn: XRSessionInit = {optionalFeatures: []};
    webxrPlugin.onConfigureXRSessionInit!(hostOn, initOn);
    assert(
      initOn.optionalFeatures!.includes('light-estimation'),
      'onConfigureXRSessionInit requests light-estimation when xr-environment is set',
    );

    // ar-tracking transitions + lightProbe gating
    const trackingEvents: string[] = [];
    hostOn.addEventListener('ar-tracking', (ev: Event) => {
      trackingEvents.push((ev as CustomEvent).detail.status);
    });
    let lightProbeRequested = 0;
    const fakeSession = {
      requestLightProbe: async () => {
        lightProbeRequested++;
        return {};
      },
    };
    const fakeView = {container: hostOn, lights: [], render() {}};
    const fakeRefSpace = {};

    // First frame with valid pose sets ar-tracking="tracking" and requests light probe
    webxrPlugin.onXRFrame!(fakeView, fakeSession, {getViewerPose: () => ({views: []})}, fakeRefSpace);
    assert(hostOn.getAttribute('ar-tracking') === 'tracking', 'initial XR frame sets ar-tracking="tracking"');
    assert(lightProbeRequested === 1, 'xr-environment=true requests WebXR light probe');

    // 31 consecutive frames with null pose -> fires not-tracking once
    for (let i = 0; i < 35; i++) {
      webxrPlugin.onXRFrame!(fakeView, fakeSession, {getViewerPose: () => null}, fakeRefSpace);
    }
    assert(
      trackingEvents.length === 1 &&
        trackingEvents[0] === 'not-tracking' &&
        hostOn.getAttribute('ar-tracking') === 'not-tracking',
      `sustained null viewer pose fires ar-tracking="not-tracking" (events=${trackingEvents.join(',')})`,
    );

    // Pose returns -> fires tracking
    webxrPlugin.onXRFrame!(fakeView, fakeSession, {getViewerPose: () => ({views: []})}, fakeRefSpace);
    assert(
      trackingEvents.length === 2 &&
        trackingEvents[1] === 'tracking' &&
        hostOn.getAttribute('ar-tracking') === 'tracking',
      'pose recovery fires ar-tracking="tracking"',
    );

    // Session end clears ar-tracking attribute
    webxrPlugin.onXRSessionEnd!(fakeView);
    assert(!hostOn.hasAttribute('ar-tracking'), 'onXRSessionEnd removes ar-tracking attribute');

    // Light probe NOT requested when xr-environment is off
    let offProbes = 0;
    webxrPlugin.onXRFrame!(
      {container: hostOff, lights: []},
      {requestLightProbe: async () => { offProbes++; return {}; }},
      {getViewerPose: () => ({views: []})},
      fakeRefSpace,
    );
    assert(offProbes === 0, 'xr-environment=false does NOT request WebXR light probe');
  }

  // -------------------------------------------------------------------------
  // 6. registerEffectComposer / unregisterEffectComposer &
  //    registerRenderer / unregisterRenderer
  // -------------------------------------------------------------------------
  {
    const view = makeHeadlessView();
    // tslint:disable-next-line:no-any
    const el: any = Object.create(ThreeLiveElement.prototype);
    Object.assign(el, {
      viewer: view,
      isConnectedEl: true,
      isModelLoaded: false,
      posterForcedVisible: false,
      registeredEffectComposer: null,
      registeredExternalRenderer: null,
      getAttr: () => null,
      updateProgress: () => {},
      fireEvent: () => {},
      hidePoster: () => {},
      syncModelVisibility: () => {},
    });

    const composerCalls: string[] = [];
    const composer: EffectComposerInterface = {
      setRenderer: () => composerCalls.push('setRenderer'),
      setMainScene: () => composerCalls.push('setMainScene'),
      setMainCamera: () => composerCalls.push('setMainCamera'),
      setSize: (w, h) => composerCalls.push(`setSize:${w}x${h}`),
      beforeRender: () => composerCalls.push('beforeRender'),
      render: () => composerCalls.push('render'),
    };

    el.registerEffectComposer(composer);
    assert(
      composerCalls.includes('setRenderer') &&
        composerCalls.includes('setMainScene') &&
        composerCalls.includes('setMainCamera') &&
        composerCalls.includes('setSize:640x480'),
      `registerEffectComposer initializes renderer/scene/camera/size (${composerCalls.join(',')})`,
    );

    view.render();
    assert(
      composerCalls.includes('beforeRender') &&
        composerCalls.includes('render') &&
        view.renderer.renderCalls === 0,
      'view.render() delegates to registered EffectComposer instead of raw renderer.render()',
    );

    view.syncPixelRatio(800, 600);
    assert(composerCalls.includes('setSize:800x600'), 'syncPixelRatio forwards resize to EffectComposer');

    el.unregisterEffectComposer();
    view.render();
    assert(view.renderer.renderCalls === 1, 'unregisterEffectComposer restores standard renderer.render()');

    // External RendererInterface
    const extCalls: string[] = [];
    let lastCam: {viewMatrix: number[]; projectionMatrix: number[]} | null = null;
    const extRenderer: RendererInterface = {
      async load(progressCb) {
        extCalls.push('load');
        progressCb(0.5);
        return {framedRadius: 3.5, fieldOfViewAspect: 1.5};
      },
      render(cam) {
        extCalls.push('render');
        lastCam = cam;
      },
      resize(w, h) {
        extCalls.push(`resize:${w}x${h}`);
      },
      dispose() {
        extCalls.push('dispose');
      },
    };

    el.registerRenderer(extRenderer);
    await new Promise((r) => setTimeout(r, 10));
    assert(extCalls.includes('load'), 'registerRenderer invokes external renderer.load()');
    assert(near(view.bounds.radius, 3.5) && near(view.idealAspect, 1.5), 'registerRenderer applies returned framing info');
    assert(
      extCalls.includes('render') &&
        lastCam !== null &&
        lastCam!.viewMatrix.length === 16 &&
        lastCam!.projectionMatrix.length === 16,
      'view.render() passes 4x4 viewMatrix & projectionMatrix to external renderer',
    );
    view.syncPixelRatio(1024, 768);
    assert(extCalls.includes('resize:1024x768'), 'syncPixelRatio forwards resize to external renderer');
    el.unregisterRenderer();
    assert(extCalls.includes('dispose'), 'unregisterRenderer calls external renderer.dispose()');
  }

  console.log(`Model-Viewer v4.4.0 Parity PR 5 tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
