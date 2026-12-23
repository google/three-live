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
  installExtraModel,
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

installExtraModel();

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
    view.update(0.1);
    assert(near(view.getCurrentTime(), 0.85, 0.02), `setTimeScale advances extra model mixer at 2.5x (got ${view.getCurrentTime()})`);
    view.setTimeScale(1);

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
    });
    const cappedEntries = readUsdzEntries(cappedUsdz);
    const cappedUsda = Buffer.from(cappedEntries.get('model.usda')!).toString('utf8');
    assert(
      !cappedUsda.includes('preliminary:anchoring:type') &&
        !cappedUsda.includes('preliminary:planeAnchoring:alignment'),
      'glbToUSDZ with includeAnchoringProperties=false (wall) omits anchoring attributes',
    );

    // ThreeLiveElement.prepareUSDZ(): plain blob: URL (no #hash), forwards maxTextureSize to exportToGltf,
    // does NOT prematurely revoke caller's URL on attribute changes (matching upstream ar.ts)
    const prevReg = getSharedRegistry().arProvider;
    const prevCreate = URL.createObjectURL;
    const prevRevoke = URL.revokeObjectURL;
    const createdBlobs = new Map<string, Blob>();
    const revokedUrls: string[] = [];
    const seenMaxTex: Array<number | undefined> = [];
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
        viewer: {
          destroy: () => {},
          hasPrimaryModel: () => true,
          getModels: () => [new THREE.Group()],
          getExtraModelExportEntries: () => [],
          getExtraModels: () => [],
          getModel: () => ({
            exportToGltf: async (gltf: any, bin: Uint8Array, maxTex?: number) => {
              seenMaxTex.push(maxTex);
              return {gltf, bin};
            },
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

      assert(el.arUsdzMaxTextureSize === '16', 'arUsdzMaxTextureSize getter returns string attribute');
      el.arUsdzMaxTextureSize = '512';
      assert(attrs.get('ar-usdz-max-texture-size') === '512' && el.arUsdzMaxTextureSize === '512', 'arUsdzMaxTextureSize setter accepts string');
      el.arUsdzMaxTextureSize = 256;
      assert(attrs.get('ar-usdz-max-texture-size') === '256' && el.arUsdzMaxTextureSize === '256', 'arUsdzMaxTextureSize setter accepts number and reflects string');
      el.arUsdzMaxTextureSize = 'auto';
      assert(!attrs.has('ar-usdz-max-texture-size') && el.arUsdzMaxTextureSize === 'auto', 'arUsdzMaxTextureSize="auto" returns "auto"');
      el.arUsdzMaxTextureSize = null;
      assert(!attrs.has('ar-usdz-max-texture-size') && el.arUsdzMaxTextureSize === 'auto', 'arUsdzMaxTextureSize=null resets to "auto"');
      el.arUsdzMaxTextureSize = Infinity;
      assert(el.arUsdzMaxTextureSize === 'auto', 'arUsdzMaxTextureSize=Infinity resets to "auto"');
      el.arUsdzMaxTextureSize = '8';
      assert(el.arUsdzMaxTextureSize === '8', 'arUsdzMaxTextureSize preserves raw string reflection');
      assert((el as any).resolveArUsdzMaxTextureSize() === 16, 'resolveArUsdzMaxTextureSize clamps numeric values < 16 to 16');
      el.arUsdzMaxTextureSize = '0';
      assert((el as any).resolveArUsdzMaxTextureSize() === 16, 'resolveArUsdzMaxTextureSize clamps 0 to 16 matching upstream');
      el.arUsdzMaxTextureSize = '1024px';
      assert((el as any).resolveArUsdzMaxTextureSize() === undefined, 'resolveArUsdzMaxTextureSize treats non-numeric string as uncapped');
      el.arUsdzMaxTextureSize = '1e3';
      assert((el as any).resolveArUsdzMaxTextureSize() === 1000, 'resolveArUsdzMaxTextureSize resolves scientific notation numerically');
      el.setAttribute('ar-usdz-max-texture-size', 'AUTO');
      assert(el.arUsdzMaxTextureSize === 'auto' && (el as any).resolveArUsdzMaxTextureSize() === undefined, 'ar-usdz-max-texture-size="AUTO" normalizes to "auto"');
      el.arUsdzMaxTextureSize = -10;
      assert(el.arUsdzMaxTextureSize === '-10' && (el as any).resolveArUsdzMaxTextureSize() === 16, 'negative arUsdzMaxTextureSize clamps to 16');
      el.arUsdzMaxTextureSize = '  1024.9  ';
      assert(el.arUsdzMaxTextureSize === '1024.9' && (el as any).resolveArUsdzMaxTextureSize() === 1024, 'whitespace-padded float truncates cleanly');
      el.arUsdzMaxTextureSize = Number.NaN;
      assert(el.arUsdzMaxTextureSize === 'auto', 'NaN resets arUsdzMaxTextureSize to "auto"');
      el.arUsdzMaxTextureSize = 'auto';
      const uAuto = await el.prepareUSDZ();
      assert(seenMaxTex[seenMaxTex.length - 1] === undefined && uAuto.startsWith('blob:'), 'prepareUSDZ forwards undefined cap when arUsdzMaxTextureSize="auto"');
      createUsdzCalls = 0;
      seenMaxTex.length = 0;
      el.arUsdzMaxTextureSize = '16';

      const u1 = await el.prepareUSDZ();
      assert(
        u1.startsWith('blob:') && !u1.includes('#'),
        `prepareUSDZ returns a clean blob: URL without #hash (got ${u1})`,
      );
      assert(createUsdzCalls === 1 && seenMaxTex[0] === 16, 'prepareUSDZ forwards ar-usdz-max-texture-size=16 to exportToGltf');

      const blob1 = createdBlobs.get(u1)!;
      const entries1 = readUsdzEntries(new Uint8Array(await blob1.arrayBuffer()));
      const usda1 = Buffer.from(entries1.get('model.usda')!).toString('utf8');
      assert(usda1.includes('preliminary:anchoring:type = "plane"'), 'prepareUSDZ floor includes plane anchoring');
      assert(usda1.includes('xformOp:orient'), 'prepareUSDZ applies element orientation transform');

      // Changing ar-placement does NOT revoke caller-owned URLs prematurely
      el.setAttribute('ar-placement', 'wall');
      assert(revokedUrls.length === 0, 'prepareUSDZ does not prematurely revoke caller-owned URL on attribute change');

      const u2 = await el.prepareUSDZ();
      assert(createUsdzCalls === 2 && u2 !== u1, 'prepareUSDZ generates fresh USDZ blob reflecting updated ar-placement');
      const blob2 = createdBlobs.get(u2)!;
      const entries2 = readUsdzEntries(new Uint8Array(await blob2.arrayBuffer()));
      const usda2 = Buffer.from(entries2.get('model.usda')!).toString('utf8');
      assert(!usda2.includes('preliminary:anchoring:type'), 'prepareUSDZ wall omits plane anchoring');
      el.disconnectedCallback();
    } finally {
      getSharedRegistry().arProvider = prevReg;
      (URL as any).createObjectURL = prevCreate;
      (URL as any).revokeObjectURL = prevRevoke;
    }

    // quick-look-button-tapped + srcHash + allowsContentScaling=0 + revokeUrl via launchQuickLook
    const prevDoc = (globalThis as any).document;
    const prevRevoke2 = URL.revokeObjectURL;
    const qlRevoked: string[] = [];
    try {
      (URL as any).revokeObjectURL = (u: string) => qlRevoked.push(u);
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
      launchQuickLook('blob:https://example.com/prepared-usdz-1', {
        allowScale: false,
        srcHash: 'custom=path-to-banner.html',
        revokeUrl: true,
        host,
      });
      assert(
        anchor.getAttribute('href') ===
          'blob:https://example.com/prepared-usdz-1#custom=path-to-banner.html&allowsContentScaling=0',
        `launchQuickLook merges srcHash and allowsContentScaling=0 on blob URL (got ${anchor.getAttribute('href')})`,
      );
      anchor.dispatchEvent({type: 'message', data: 'unrelated'} as unknown as Event);
      assert(tappedCount === 0, 'unrelated anchor message does not fire quick-look-button-tapped');
      anchor.dispatchEvent({type: 'message', data: '_apple_ar_quicklook_button_tapped'} as unknown as Event);
      assert(tappedCount === 1, '_apple_ar_quicklook_button_tapped fires quick-look-button-tapped');
    } finally {
      (globalThis as any).document = prevDoc;
      (URL as any).revokeObjectURL = prevRevoke2;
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
    let boundScene: {queueRender?: () => void} | null = null;
    let lastUpdateStyle: boolean | undefined;
    const composer: EffectComposerInterface = {
      setRenderer: () => composerCalls.push('setRenderer'),
      setMainScene: (s) => {
        boundScene = s as {queueRender?: () => void};
        composerCalls.push('setMainScene');
      },
      setMainCamera: () => composerCalls.push('setMainCamera'),
      setSize: (w, h, updateStyle) => {
        lastUpdateStyle = updateStyle;
        composerCalls.push(`setSize:${w}x${h}`);
      },
      beforeRender: () => composerCalls.push('beforeRender'),
      render: () => {
        view.renderer.toneMapping = 0; // simulate postRender overwriting toneMapping
        composerCalls.push('render');
      },
    };

    // `@google/model-viewer-effects` locates `Symbol('renderer')` on the prototype chain.
    let proto: object | null = el;
    let rendererSym: symbol | undefined;
    while (proto && !rendererSym) {
      rendererSym = Object.getOwnPropertySymbols(proto).find((s) => s.description === 'renderer');
      proto = Object.getPrototypeOf(proto);
    }
    assert(
      rendererSym !== undefined &&
        (el as unknown as Record<symbol, {threeRenderer: unknown}>)[rendererSym]?.threeRenderer ===
          view.renderer,
      'Symbol("renderer") exposes {threeRenderer} for @google/model-viewer-effects',
    );

    el.registerEffectComposer(composer);
    assert(
      composerCalls.includes('setRenderer') &&
        composerCalls.includes('setMainScene') &&
        composerCalls.includes('setMainCamera') &&
        composerCalls.includes('setSize:640x480') &&
        lastUpdateStyle === false &&
        typeof boundScene?.queueRender === 'function',
      `registerEffectComposer initializes renderer/scene.queueRender/camera/size (${composerCalls.join(',')})`,
    );

    let reqRenderCalls = 0;
    const origReqRender = view.requestRender;
    view.requestRender = () => {
      reqRenderCalls++;
      origReqRender.call(view);
    };
    boundScene!.queueRender!();
    view.requestRender = origReqRender;
    assert(reqRenderCalls === 1, 'scene.queueRender() triggers view.requestRender()');

    view.render();
    assert(
      composerCalls.includes('beforeRender') &&
        composerCalls.includes('render') &&
        view.renderer.renderCalls === 0,
      'view.render() delegates to registered EffectComposer instead of raw renderer.render()',
    );

    view.syncPixelRatio(800, 600);
    assert(
      composerCalls.includes('setSize:800x600') && lastUpdateStyle === false,
      'syncPixelRatio forwards resize (updateStyle=false) to EffectComposer',
    );

    el.unregisterEffectComposer();
    assert(
      view.renderer.toneMapping !== 0,
      'unregisterEffectComposer restores configured renderer.toneMapping',
    );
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
    const disposeCount = extCalls.filter((c) => c === 'dispose').length;
    assert(disposeCount === 1, `unregisterRenderer calls external renderer.dispose() exactly once (got ${disposeCount})`);
  }

  // -------------------------------------------------------------------------
  // 7. Regression tests for P0 / P1 / P2 audit findings
  // -------------------------------------------------------------------------
  {
    // P0-1: materialFromPoint prioritizes exact object identity across primary & extra models
    {
      const primaryMat0 = {index: 0, name: 'Primary0'};
      const extraMat0 = {index: 0, name: 'Extra0'};
      // tslint:disable-next-line:no-any
      const el: any = Object.create(ThreeLiveElement.prototype);
      Object.assign(el, {
        viewer: {
          materialFromPoint: () => extraMat0,
          getModel: () => ({materials: [primaryMat0]}),
          getExtraModels: () => [{materials: [extraMat0]}],
        },
      });
      const picked = el.materialFromPoint(100, 100);
      assert(
        picked === extraMat0 && picked !== primaryMat0,
        'P0-1: materialFromPoint returns extra-model material at index 0 instead of primary materials[0]',
      );
    }

    // P0-3: loadExtraModels async race disposes stale load
    {
      const view = makeHeadlessView();
      const disposedRoots: THREE.Object3D[] = [];
      view.disposeObjectSubtree = (o: THREE.Object3D) => disposedRoots.push(o);
      let resolveFirst!: () => void;
      let call = 0;
      view.compressionLoaders = {
        preload: async () => {
          if (++call === 1) await new Promise<void>((r) => { resolveFirst = r; });
        },
        prepareForGltf: () => {},
      };
      view.loader = {
        parse(_buf: ArrayBuffer, _p: string, onLoad: (r: any) => void) {
          const g = new THREE.Group();
          g.name = `Root_${call}`;
          onLoad({scene: g, animations: [], parser: {associations: new Map()}});
        },
      };
      const p1 = view.loadExtraModels([{glb: makeMinimalGLB(), url: 'slow.glb'}], true);
      const p2 = view.loadExtraModels([{glb: makeMinimalGLB(), url: 'fast.glb'}], true);
      await p2;
      resolveFirst();
      await p1;
      assert(
        view.getModels().length === 1 && view.extraUrls[0] === 'fast.glb',
        `P0-3: superseding loadExtraModels wins race (models=${view.getModels().length}, url=${view.extraUrls[0]})`,
      );
    }

    // P1-3: background extra-model excluded from prepareUSDZ when src is null
    {
      const prevReg = getSharedRegistry().arProvider;
      try {
        getSharedRegistry().arProvider = {
          ...prevReg,
          createUSDZBlob: (src: any, opts?: any) => createUSDZBlob(src, opts),
          activateAR: prevReg?.activateAR ?? (async () => ({mode: null, success: false})),
        };
        // tslint:disable-next-line:no-any
        const el: any = Object.create(ThreeLiveElement.prototype);
        const bgGlb = makeMinimalGLB();
        Object.assign(el, {
          isModelLoaded: true,
          currentModel: bgGlb,
          viewer: {
            hasPrimaryModel: () => false,
            getModels: () => [new THREE.Group()],
            getExtraModelExportEntries: (includeBg: boolean) => (includeBg ? [{glb: bgGlb}] : []),
            getExtraModels: () => [{materials: []}],
          },
          getAttr: () => null,
          querySelectorAll: () => [],
        });
        let rejected = false;
        try {
          await el.prepareUSDZ();
        } catch {
          rejected = true;
        }
        assert(rejected, 'P1-3: prepareUSDZ does not export background-only extra model as primary when src is null');
      } finally {
        getSharedRegistry().arProvider = prevReg;
      }
    }

    // P1-4: mergeGLBModels remaps Draco/KTX2/WebP/variants/instancing/meshopt, data-URI buffers, strips camera/lights
    {
      const dataBuf = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer).toString('base64');
      const glb1: GLBData = {
        gltf: {
          asset: {version: '2.0'},
          extensionsUsed: ['KHR_materials_variants', 'KHR_lights_punctual'],
          extensions: {KHR_materials_variants: {variants: [{name: 'Red'}]}},
          buffers: [{uri: `data:application/octet-stream;base64,${dataBuf}`, byteLength: 36}],
          bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 36}],
          accessors: [{bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'}],
          images: [{bufferView: 0, mimeType: 'image/png'}],
          textures: [{source: 0}],
          materials: [{name: 'M0'}],
          meshes: [{primitives: [{attributes: {POSITION: 0}, material: 0}]}],
          nodes: [{mesh: 0, camera: 0, extensions: {KHR_lights_punctual: {light: 0}}}],
          scenes: [{nodes: [0]}],
          scene: 0,
        },
        bin: new ArrayBuffer(0),
      };
      const glb2: GLBData = {
        gltf: {
          asset: {version: '2.0'},
          extensionsUsed: [
            'KHR_draco_mesh_compression',
            'KHR_texture_basisu',
            'EXT_texture_webp',
            'KHR_materials_variants',
            'EXT_mesh_gpu_instancing',
            'EXT_meshopt_compression',
          ],
          extensions: {KHR_materials_variants: {variants: [{name: 'Red'}, {name: 'Blue'}]}},
          buffers: [{byteLength: 16}],
          bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 16, extensions: {EXT_meshopt_compression: {buffer: 0, byteOffset: 4, byteLength: 12}}}],
          accessors: [{bufferView: 0, componentType: 5126, count: 1, type: 'VEC3'}],
          images: [{bufferView: 0, mimeType: 'image/ktx2'}],
          textures: [{extensions: {KHR_texture_basisu: {source: 0}, EXT_texture_webp: {source: 0}}}],
          materials: [{name: 'M1'}],
          meshes: [{
            primitives: [{
              attributes: {POSITION: 0},
              material: 0,
              extensions: {
                KHR_draco_mesh_compression: {bufferView: 0, attributes: {POSITION: 0}},
                KHR_materials_variants: {mappings: [{material: 0, variants: [0, 1]}]},
              },
            }],
          }],
          nodes: [{mesh: 0, extensions: {EXT_mesh_gpu_instancing: {attributes: {TRANSLATION: 0}}}}],
          scenes: [{nodes: [0]}],
          scene: 0,
        },
        bin: new Uint8Array(16).buffer,
      };
      const merged = mergeGLBModels([{glb: glb1}, {glb: glb2}]);
      const g = merged.gltf;
      assert(merged.bin instanceof ArrayBuffer, 'P0-2: mergeGLBModels returns ArrayBuffer bin');
      assert(g.bufferViews[1].extensions.EXT_meshopt_compression.byteOffset === 40, `P1-4: EXT_meshopt_compression byteOffset rebased (got ${g.bufferViews[1].extensions.EXT_meshopt_compression.byteOffset})`);
      assert(g.textures[1].extensions.KHR_texture_basisu.source === 1 && g.textures[1].extensions.EXT_texture_webp.source === 1, 'P1-4: KTX2/WebP texture source rebased');
      assert(g.meshes[1].primitives[0].extensions.KHR_draco_mesh_compression.bufferView === 1, 'P1-4: Draco bufferView rebased');
      assert(
        g.extensions.KHR_materials_variants.variants.length === 2 &&
          g.meshes[1].primitives[0].extensions.KHR_materials_variants.mappings[0].material === 1 &&
          g.meshes[1].primitives[0].extensions.KHR_materials_variants.mappings[0].variants.join(',') === '0,1',
        'P1-4: KHR_materials_variants merged & remapped',
      );
      assert(g.nodes[1].extensions.EXT_mesh_gpu_instancing.attributes.TRANSLATION === 1, 'P1-4: EXT_mesh_gpu_instancing attributes rebased');
      assert(g.nodes[0].camera === undefined && g.nodes[0].extensions === undefined, 'P1-4: dangling camera & KHR_lights_punctual stripped');
    }

    // P1-6: setARStatus('not-presenting') removes ar-tracking attribute
    {
      // tslint:disable-next-line:no-any
      const el: any = Object.create(ThreeLiveElement.prototype);
      const attrs = new Map<string, string>([['ar-tracking', 'tracking']]);
      Object.assign(el, {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
        fireEvent: () => {},
      });
      el.setARStatus('not-presenting');
      assert(!attrs.has('ar-tracking'), 'P1-6: setARStatus("not-presenting") clears ar-tracking attribute');
    }

    // P1-7: externalRenderer viewMatrix does NOT double-add bounds.center
    {
      const view = makeHeadlessView();
      view.bounds = {min: [9, 0, 0], max: [11, 2, 2], center: [10, 1, 1], radius: 2};
      view.camera.position.set(10, 1, 6);
      view.camera.lookAt(10, 1, 1);
      view.camera.updateMatrix();
      let seenX = NaN;
      view.setExternalRenderer({
        load: async () => ({framedRadius: 2, fieldOfViewAspect: 1}),
        render: (cam) => { seenX = cam.viewMatrix[12]; },
        resize: () => {},
      });
      view.render();
      assert(near(seenX, 10), `P1-7: externalRenderer viewMatrix[12] is camera x=10, not double-offset 20 (got ${seenX})`);
    }

    // P1-8: replacing externalRenderer while viewer is null disposes previous renderer once
    {
      // tslint:disable-next-line:no-any
      const el: any = Object.create(ThreeLiveElement.prototype);
      el.viewer = null;
      let d1 = 0, d2 = 0;
      const r1: RendererInterface = {load: async () => ({framedRadius: 1, fieldOfViewAspect: 1}), render() {}, resize() {}, dispose: () => { d1++; }};
      const r2: RendererInterface = {load: async () => ({framedRadius: 1, fieldOfViewAspect: 1}), render() {}, resize() {}, dispose: () => { d2++; }};
      el.registerRenderer(r1);
      el.registerRenderer(r2);
      el.unregisterRenderer();
      assert(d1 === 1 && d2 === 1, `P1-8: viewer-null replace & unregister disposes each renderer once (d1=${d1}, d2=${d2})`);
    }

    // P1-9: setEffectComposer(null) restores render target & autoClear; composer suppresses built-in outlines/bloom
    {
      const view = makeHeadlessView();
      let rtCalls = 0, outlineCalls = 0, bloomCalls = 0;
      view.renderer.autoClear = false;
      view.renderer.setRenderTarget = (t: unknown) => { if (t === null) rtCalls++; };
      view.postProcessing.renderOutlines = () => { outlineCalls++; };
      view.postProcessing.renderBloom = () => { bloomCalls++; };
      view.setEffectComposer({render() {}});
      view.render();
      assert(outlineCalls === 0 && bloomCalls === 0, 'P1-9: EffectComposer skips built-in renderOutlines and renderBloom');
      view.setEffectComposer(null);
      assert(rtCalls >= 1 && view.renderer.autoClear === true, 'P1-9: setEffectComposer(null) restores render target & autoClear');
    }

    // P1-10: LoopOnce primary finishing does NOT freeze running extra-model animation, and setAutoplay(true) works on extra-only clips
    {
      const view = makeHeadlessView();
      const g0 = new THREE.Group(), g1 = new THREE.Group();
      const c0 = new THREE.AnimationClip('short', 0.1, [new THREE.VectorKeyframeTrack('.position', [0, 0.1], [0, 0, 0, 1, 0, 0])]);
      const c1 = new THREE.AnimationClip('long', 2.0, [new THREE.VectorKeyframeTrack('.position', [0, 2.0], [0, 0, 0, 2, 0, 0])]);
      const c2 = new THREE.AnimationClip('alt', 3.0, [new THREE.VectorKeyframeTrack('.position', [0, 3.0], [0, 0, 0, 3, 0, 0])]);
      view.gltfRoot = g0;
      view.modelRoot.add(g0);
      view.threeClips = [c0];
      view.mixer = new THREE.AnimationMixer(g0);
      view.loader = {
        parse(_b: ArrayBuffer, _p: string, onLoad: (r: any) => void) {
          onLoad({scene: g1, animations: [c1, c2], parser: {associations: new Map()}});
        },
      };
      await view.loadExtraModels([{glb: makeMinimalGLB(), url: 'long.glb', animationName: '1'}], false);
      // Numeric animation-name="1" picks clip index 1 ('alt', duration 3.0)
      view.playAnimation(undefined, {repetitions: 1, modelIndex: 0});
      view.playAnimation(undefined, {modelIndex: 1});
      assert(near(view.getDuration(), 3.0), `P2: numeric animation-name="1" selects second clip (dur=${view.getDuration()})`);
      // Advance past primary 0.1s clip; extra model loop should keep playingAnimation === true
      view.update(0.1);
      view.update(0.1);
      assert(view.playingAnimation === true, 'P1-10: LoopOnce primary completion does not freeze running extra-model animation');

      // setAutoplay(true) with 0 primary clips starts extra-model animation
      view.threeClips = [];
      view.mixer = null;
      view.activeAction = null;
      view.playingAnimation = false;
      view.setAutoplay(true);
      assert(view.playingAnimation === true, 'P1-10: setAutoplay(true) starts extra-model animation when primary has no clips');
    }

    // P1-11: data-model-index="0" transforms static hotspots when src == null and first extra model is at index 0
    {
      const view = makeHeadlessView();
      view.loader = {
        parse(_b: ArrayBuffer, _p: string, onLoad: (r: any) => void) {
          const g = new THREE.Group();
          const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
          g.add(m);
          onLoad({scene: g, animations: [], parser: {associations: new Map()}});
        },
      };
      await view.loadExtraModels([{glb: makeMinimalGLB(), url: 'only-extra.glb', offset: '7 2 0'}], true);
      const hs = makeMockElement('button');
      hs.setAttribute('data-model-index', '0');
      hs.setAttribute('data-position', '0m 0m 0m');
      hs.setAttribute('data-normal', '0m 1m 0m');
      const pose = resolveHotspotPose(hs, view);
      assert(
        pose !== null && near(pose.position[0], 7) && near(pose.position[1], 2),
        `P1-11: data-model-index="0" transforms static hotspot when src==null (got ${pose?.position.join(',')})`,
      );
    }
  }

  console.log(`Model-Viewer v4.4.0 Parity PR 5 tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
