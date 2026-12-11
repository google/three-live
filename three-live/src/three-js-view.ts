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
 * @fileoverview Upstream Three.js (`THREE.WebGLRenderer` + `GLTFLoader`)
 * adapter implementing `WebSceneRenderer` for `<three-live>`.
 *
 * Consumes the exact sandbox-compiled `.glb` (`GLBData` or `ArrayBuffer`)
 * produced by `three-author` / `three-convert` so sandboxing and cross-platform
 * glTF/USDZ parity remain 100% intact.
 */

import * as THREE from 'three';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';
import {type GLTF, GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {parseGLBDataWithLoader} from './gltf-structured';
import {
  AdaptiveExposureController,
  parseExposureValue,
  type AdaptiveExposureConfig,
} from './adaptive-exposure';
import {
  evaluateDaylightState,
  evaluateLampFactor,
  parseDaylightLampsMode,
  parseSunAzimuth,
  parseTimeOfDay,
  type DaylightLampsMode,
} from './daylight';
import {
  normalizeToneMapping,
  packGLBDataToArrayBuffer,
  parseGLB,
  type AnimationClip,
  type GLBData,
  type HitDetail,
  type HostSceneLimits,
  type OrbitLimits,
  type ToneMappingMode,
  type ViewOptions,
} from './glb-utils';
import {getRegisteredPlugins} from './plugin';
import type {RendererBounds, WebSceneRenderer} from './renderer-adapter';
import {resolveSectionPlane} from './section-plane';
import {createThreeRendererBackend} from './three-renderer-backend';
import type {MobilityMode} from './xr-trait-schema';

function inferRawNodeMobility(
  // tslint:disable-next-line:no-any
  rawXr: any,
  hasAnimation: boolean,
  hasSkin: boolean,
): MobilityMode {
  const explicit =
    typeof rawXr?.mobility === 'string'
      ? rawXr.mobility.trim().toLowerCase()
      : '';
  if (explicit === 'static' || explicit === 'dynamic') return explicit;
  if (hasAnimation || hasSkin) return 'dynamic';
  if (
    rawXr &&
    typeof rawXr === 'object' &&
    (rawXr.grab ||
      rawXr.follow ||
      rawXr.orbit ||
      rawXr.character ||
      rawXr.agent ||
      rawXr.physics === 'dynamic' ||
      rawXr.rigidBody?.body === 'dynamic' ||
      rawXr.rigidBody?.body === 'kinematic')
  ) {
    return 'dynamic';
  }
  return 'static';
}
import {
  parseLightingTrait,
  type LightingTraitOptions,
} from './xr-trait-schema';

export {packGLBDataToArrayBuffer};

const DEFAULT_FOV_DEG = 45;
const DEFAULT_THETA = 0;
const DEFAULT_PHI = 0.35;
const MIN_PHI_DEFAULT = -Math.PI / 2 + 0.05;
const MAX_PHI_DEFAULT = Math.PI / 2 - 0.05;

function mapToneMappingToThree(mode: ToneMappingMode): THREE.ToneMapping {
  switch (mode) {
    case 'none':
      return THREE.NoToneMapping;
    case 'reinhard':
      return THREE.ReinhardToneMapping;
    case 'aces':
      return THREE.ACESFilmicToneMapping;
    case 'agx':
      return THREE.AgXToneMapping;
    case 'neutral':
    default:
      // NeutralToneMapping landed in Three.js r162; fall back to AgX on r161.
      const neutralKey = 'NeutralToneMapping';
      return (
        ((THREE as Record<string, unknown>)[neutralKey] as
          | THREE.ToneMapping
          | undefined) ?? THREE.AgXToneMapping
      );
  }
}

export class ThreeJsView implements WebSceneRenderer {
  public readonly backendName = 'threejs';
  public canvas: HTMLCanvasElement;
  public container: HTMLElement;
  public opts: ViewOptions;

  // Compatibility fields exposed for portable plugins (`layers`, `section`,
  // `interactivity`, `walkthrough`, `ai-select`).
  // tslint:disable-next-line:no-any
  public gltf: any = null;
  // tslint:disable-next-line:no-any
  public meshes: any[] = [];
  public bounds: RendererBounds = {
    min: [-0.5, -0.5, -0.5],
    max: [0.5, 0.5, 0.5],
    center: [0, 0, 0],
    radius: 1,
  };
  public animations: AnimationClip[] = [];
  public worldMatrices: Float32Array[] = [];
  public initialNodeTransforms: Array<{
    translation: [number, number, number];
    rotation: [number, number, number, number];
    scale: [number, number, number];
  }> = [];
  public cutawayEnabled = false;
  public turntableRotation = 0;

  // Three.js core objects
  public renderer: THREE.WebGLRenderer;
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  private modelRoot: THREE.Group;
  private loader: GLTFLoader;
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private defaultEnvTarget: THREE.WebGLRenderTarget | null = null;
  private customEnvTarget: THREE.WebGLRenderTarget | null = null;
  private customSkyboxTexture: THREE.Texture | null = null;
  private envLoadSeq = 0;
  private skyboxLoadSeq = 0;
  private textureLoader = new THREE.TextureLoader();
  public environmentSource: string | HTMLImageElement | ImageBitmap | null = null;
  public environmentTexture: THREE.Texture | null = null;
  public skyboxTexture: THREE.Texture | null = null;
  public xrSessionActive = false;
  public followTarget: [number, number, number] | null = null;
  private followNodeName: string | null = null;
  private distanceMode: 'auto' | 'relative' | 'absolute' = 'auto';
  public modelRootMatrix = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  ]);
  private studioLights: THREE.Group;
  private daylightGroup: THREE.Group;
  private daylightSun: THREE.DirectionalLight;
  private daylightHemi: THREE.HemisphereLight;
  private daylightBgColor = new THREE.Color();
  private hasSceneLights = false;
  private timeOfDay: number | null = null;
  private sunAzimuth = 145;
  private daylightLamps: DaylightLampsMode = 'auto';
  private sceneLightEntries: Array<{
    light: THREE.Light;
    originalIntensity: number;
    trait: LightingTraitOptions | null;
  }> = [];
  private selfTaggedFixtureEntries: Array<{
    mesh: THREE.Mesh;
    trait: LightingTraitOptions;
  }> = [];
  private originalEmissiveIntensities = new Map<THREE.Material, number>();
  private mixer: THREE.AnimationMixer | null = null;
  private threeClips: THREE.AnimationClip[] = [];
  private activeAction: THREE.AnimationAction | null = null;
  private playingAnimation = false;
  private animationName: string | null = null;
  private autoplay = false;
  private raycaster = new THREE.Raycaster();

  // Camera / orbit state (matching ThreeView spherical conventions)
  private currTheta = DEFAULT_THETA;
  private targetTheta = DEFAULT_THETA;
  private initialTheta = DEFAULT_THETA;
  private currPhi = DEFAULT_PHI;
  private targetPhi = DEFAULT_PHI;
  private initialPhi = DEFAULT_PHI;
  private currDistance = 2.5;
  private targetDistance = 2.5;
  private initialDistance = 2.5;
  private userAdjustedDistance = false;
  private customTarget: [number, number, number] | null = null;
  private fovDeg = DEFAULT_FOV_DEG;
  private cameraFitFill: number | null = null;
  private minThetaLimit?: number;
  private maxThetaLimit?: number;
  private minPhiLimit?: number;
  private maxPhiLimit?: number;
  private minDistanceLimit?: number;
  private maxDistanceLimit?: number;

  // Interaction & animation loop
  private autoRotate = false;
  private autoRotateSpeed = 0.5;
  private autoRotateDelay = 3000;
  private lastInteractTime = 0;
  private interactive = true;
  private dragging = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private rafId: number | null = null;
  private lastFrameTime = 0;
  private destroyed = false;

  // Appearance state
  private exposure = 1.0;
  public adaptiveExposure = new AdaptiveExposureController();
  private meterTarget: THREE.WebGLRenderTarget | null = null;
  private meterPixels = new Uint8Array(16 * 16 * 4);
  private lastMeterTimeMs = 0;
  private toneMappingMode: ToneMappingMode = 'neutral';
  private shadowIntensity = 0;
  private shadowSoftness = 1;
  private maxDpr = 2;
  private clearColor: [number, number, number, number] = [0, 0, 0, 0];
  private selectedMeshNames = new Set<string>();
  private variantName: string | null = null;
  private availableVariants: string[] = [];
  private gltfVariantsExt: {
    selectVariant?: (scene: THREE.Object3D, name: string | null) => Promise<void>;
    variants?: string[];
  } | null = null;
  private clippingPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  private pendingLoadPromise: Promise<void> = Promise.resolve();
  private meshObjects: THREE.Mesh[] = [];
  private originalEmissives = new Map<THREE.Material, THREE.Color>();
  private meshMobilities = new Map<THREE.Mesh, MobilityMode>();
  public hasDynamicMeshes = false;
  // Optional upstream `three-mesh-bvh` constructor supplied via `enableMeshBVH()`
  // or auto-detected via `BufferGeometry.prototype.computeBoundsTree`.
  // tslint:disable-next-line:no-any
  private meshBVHConstructor: (new (geometry: THREE.BufferGeometry) => any) | null = null;
  private bvhGeometries = new Set<THREE.BufferGeometry>();

  // Bound event listeners
  private onPointerDownBound: (e: PointerEvent) => void;
  private onPointerMoveBound: (e: PointerEvent) => void;
  private onPointerUpBound: (e: PointerEvent) => void;
  private onWheelBound: (e: WheelEvent) => void;

  constructor(
    container: HTMLElement,
    canvas: HTMLCanvasElement,
    opts: ViewOptions = {},
  ) {
    this.container = container;
    this.canvas = canvas;
    this.opts = opts;

    this.maxDpr =
      typeof opts.maxDpr === 'number' && opts.maxDpr > 0 ? opts.maxDpr : 2;
    this.adaptiveExposure.configure({
      min: opts.exposureMin,
      max: opts.exposureMax,
      speed: opts.exposureSpeed,
    });
    const parsedExposure = parseExposureValue(opts.exposure, 1.0);
    this.adaptiveExposure.setMode(parsedExposure);
    this.exposure = this.adaptiveExposure.currentExposure;
    this.timeOfDay = parseTimeOfDay(opts.timeOfDay);
    this.sunAzimuth = parseSunAzimuth(opts.sunAzimuth, 145);
    this.daylightLamps = parseDaylightLampsMode(opts.daylightLamps);
    this.toneMappingMode = normalizeToneMapping(opts.toneMapping ?? 'neutral');
    this.shadowIntensity = opts.shadowIntensity ?? 0;
    this.shadowSoftness = opts.shadowSoftness ?? 1;
    this.autoRotate = Boolean(opts.autoRotate);
    this.autoRotateSpeed = opts.autoRotateSpeed ?? 0.5;
    this.autoRotateDelay = opts.autoRotateDelay ?? 3000;
    this.autoplay = Boolean(opts.autoplay);
    this.animationName = opts.animationName ?? null;
    this.variantName = opts.variantName ?? null;
    this.fovDeg = opts.fieldOfView ?? DEFAULT_FOV_DEG;
    this.cameraFitFill = opts.cameraFitFill ?? null;
    if (opts.distanceMode) this.distanceMode = opts.distanceMode;
    if (opts.cameraTarget) this.customTarget = [...opts.cameraTarget];
    if (opts.minCameraOrbit) {
      this.minThetaLimit = opts.minCameraOrbit.theta;
      this.minPhiLimit = opts.minCameraOrbit.phi;
      this.minDistanceLimit = opts.minCameraOrbit.distance;
    }
    if (opts.maxCameraOrbit) {
      this.maxThetaLimit = opts.maxCameraOrbit.theta;
      this.maxPhiLimit = opts.maxCameraOrbit.phi;
      this.maxDistanceLimit = opts.maxCameraOrbit.distance;
    }
    if (opts.clearColor) this.clearColor = [...opts.clearColor];

    // Initialize Three.js renderer via build-time backend (WebGLRenderer on r161,
    // WebGPURenderer with automatic WebGL2 fallback on OSS r171+).
    const backendHandle = createThreeRendererBackend(canvas);
    this.renderer = backendHandle.renderer;
    this.pendingLoadPromise = backendHandle.ready;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = mapToneMappingToThree(this.toneMappingMode);
    this.renderer.toneMappingExposure = this.exposure;
    this.renderer.shadowMap.enabled =
      opts.shadowMaps !== 'off' && (opts.shadowMaps === 'pcf' || opts.shadowMaps === 'pcss' || this.shadowIntensity > 0);
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(
      new THREE.Color(this.clearColor[0], this.clearColor[1], this.clearColor[2]),
      this.clearColor[3],
    );

    this.scene = new THREE.Scene();
    this.modelRoot = new THREE.Group();
    this.modelRoot.name = '__three_live_model_root__';
    this.scene.add(this.modelRoot);

    this.camera = new THREE.PerspectiveCamera(this.fovDeg, 1, 0.01, 1000);

    // Default studio lighting + PMREM RoomEnvironment (matches PBR IBL)
    this.studioLights = new THREE.Group();
    const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.8);
    hemi.position.set(0, 10, 0);
    const key = new THREE.DirectionalLight(0xffffff, 1.8);
    key.position.set(4, 8, 6);
    key.castShadow = this.renderer.shadowMap.enabled;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0005;
    const fill = new THREE.DirectionalLight(0xdbeafe, 0.6);
    fill.position.set(-5, 3, -4);
    this.studioLights.add(hemi, key, fill);
    this.scene.add(this.studioLights);

    // Physical time-of-day rig (hidden unless `time-of-day` != 'off')
    this.daylightGroup = new THREE.Group();
    this.daylightGroup.name = '__three_live_daylight__';
    this.daylightGroup.visible = false;
    this.daylightHemi = new THREE.HemisphereLight(0x88b8ff, 0x444444, 0.9);
    this.daylightSun = new THREE.DirectionalLight(0xffffff, 2.5);
    this.daylightSun.castShadow = this.renderer.shadowMap.enabled;
    this.daylightSun.shadow.mapSize.set(1024, 1024);
    this.daylightSun.shadow.bias = -0.0005;
    this.daylightGroup.add(
      this.daylightHemi,
      this.daylightSun,
      this.daylightSun.target,
    );
    this.scene.add(this.daylightGroup);
    if (this.timeOfDay !== null) {
      this.applyDaylight();
    }

    try {
      this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
      this.defaultEnvTarget = this.pmremGenerator.fromScene(
        new RoomEnvironment(),
        0.04,
      );
      this.scene.environment = this.defaultEnvTarget.texture;
    } catch {
      // Fallback safely in minimal WebGL mock environments
    }

    this.loader = new GLTFLoader();

    if (opts.camera) {
      this.setInitialCamera(
        opts.camera.theta,
        opts.camera.phi,
        opts.camera.distance,
        opts.camera.zoom,
      );
    }

    this.onPointerDownBound = (e) => this.handlePointerDown(e);
    this.onPointerMoveBound = (e) => this.handlePointerMove(e);
    this.onPointerUpBound = (e) => this.handlePointerUp(e);
    this.onWheelBound = (e) => this.handleWheel(e);

    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('pointerdown', this.onPointerDownBound);
      canvas.addEventListener('pointermove', this.onPointerMoveBound);
      canvas.addEventListener('pointerup', this.onPointerUpBound);
      canvas.addEventListener('wheel', this.onWheelBound, {passive: false});
    }

    this.resize();
    this.updateCameraTransform();

    if (opts.autoStart !== false) {
      this.start();
    }
  }

  public getGLContext(): WebGL2RenderingContext | WebGLRenderingContext {
    return this.renderer.getContext();
  }

  public async loadGLB(
    data: ArrayBuffer | Uint8Array,
    limits?: HostSceneLimits,
  ): Promise<void> {
    const buf =
      data instanceof Uint8Array
        ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        : data;
    const parsed = parseGLB(buf as ArrayBuffer);
    return this.loadGLBBuffer(buf as ArrayBuffer, parsed, limits);
  }

  public async loadGLBData(
    glbData: GLBData,
    limits?: HostSceneLimits,
  ): Promise<void> {
    // In-memory GLBData (sandbox output, AI-edit hot reloads) goes straight to
    // GLTFLoader without packing a .glb and re-parsing its JSON.
    return this.loadGLBBuffer(null, glbData, limits);
  }

  private async loadGLBBuffer(
    buf: ArrayBuffer | null,
    glbData: GLBData,
    limits?: HostSceneLimits,
  ): Promise<void> {
    this.clearScene();
    this.gltf = glbData.gltf ?? null;

    // Enforce HostSceneLimits (e.g. SANDBOX_HOST_SCENE_LIMITS) before GPU upload
    if (limits && this.gltf) {
      const meshCount = Array.isArray(this.gltf.meshes)
        ? this.gltf.meshes.length
        : 0;
      const texCount = Array.isArray(this.gltf.images)
        ? this.gltf.images.length
        : 0;
      if (meshCount > limits.maxMeshes) {
        throw new Error(
          `Scene exceeds maxMeshes limit (${meshCount} > ${limits.maxMeshes})`,
        );
      }
      if (texCount > limits.maxTextures) {
        throw new Error(
          `Scene exceeds maxTextures limit (${texCount} > ${limits.maxTextures})`,
        );
      }
      let totalVerts = 0;
      let totalIndices = 0;
      const accessors = Array.isArray(this.gltf.accessors)
        ? this.gltf.accessors
        : [];
      for (const mesh of this.gltf.meshes ?? []) {
        for (const prim of mesh.primitives ?? []) {
          const posIdx = prim.attributes?.POSITION;
          if (typeof posIdx === 'number' && accessors[posIdx]) {
            totalVerts += Number(accessors[posIdx].count) || 0;
          }
          if (typeof prim.indices === 'number' && accessors[prim.indices]) {
            totalIndices += Number(accessors[prim.indices].count) || 0;
          }
        }
      }
      if (totalVerts > limits.maxVertices) {
        throw new Error(
          `Scene exceeds maxVertices limit (${totalVerts} > ${limits.maxVertices})`,
        );
      }
      if (totalIndices > limits.maxIndices) {
        throw new Error(
          `Scene exceeds maxIndices limit (${totalIndices} > ${limits.maxIndices})`,
        );
      }
    }

    if (typeof glbData.exposure === 'number' && Number.isFinite(glbData.exposure)) {
      this.setExposure(glbData.exposure);
    }

    const p = new Promise<void>((resolve, reject) => {
      (buf
        ? new Promise<GLTF>((res, rej) => this.loader.parse(buf, '', res, rej))
        : parseGLBDataWithLoader(this.loader, glbData)
      ).then(
        (gltfResult) => {
          if (this.destroyed) {
            resolve();
            return;
          }
          const root = gltfResult.scene;
          this.modelRoot.add(root);
          this.modelRoot.updateMatrixWorld(true);

          // Collect meshes & bounds
          this.meshObjects = [];
          this.meshes = [];
          this.meshMobilities.clear();
          this.hasDynamicMeshes = false;
          const animatedNodeNames = new Set<string>();
          for (const anim of this.gltf?.animations ?? []) {
            for (const ch of anim?.channels ?? []) {
              const idx = ch?.target?.node;
              const nodeName =
                typeof idx === 'number' ? this.gltf?.nodes?.[idx]?.name : undefined;
              if (typeof nodeName === 'string' && nodeName.length > 0) {
                animatedNodeNames.add(nodeName);
              }
            }
          }
          const box = new THREE.Box3();
          let meshIdx = 0;

          root.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
              const m = obj as THREE.Mesh;
              m.castShadow = this.renderer.shadowMap.enabled;
              m.receiveShadow = this.renderer.shadowMap.enabled;
              m.userData.__tlMeshIndex = meshIdx;
              const mob = inferRawNodeMobility(
                m.userData?.xr,
                Boolean(m.name && animatedNodeNames.has(m.name)),
                Boolean((m as unknown as {isSkinnedMesh?: boolean}).isSkinnedMesh),
              );
              this.meshMobilities.set(m, mob);
              if (mob === 'dynamic') this.hasDynamicMeshes = true;
              this.meshObjects.push(m);
              this.meshes.push({
                name: m.name || `mesh_${meshIdx}`,
                nodeIndex: meshIdx,
                visible: m.visible,
                mobility: mob,
                object3d: m,
              });
              box.expandByObject(m);
              meshIdx++;
            }
          });
          this.buildMeshBVHs();
          this.invalidateShadowMap();

          if (!box.isEmpty()) {
            const center = new THREE.Vector3();
            box.getCenter(center);
            const sphere = new THREE.Sphere();
            box.getBoundingSphere(sphere);
            this.bounds = {
              min: [box.min.x, box.min.y, box.min.z],
              max: [box.max.x, box.max.y, box.max.z],
              center: [center.x, center.y, center.z],
              radius: Math.max(sphere.radius, 0.001),
            };
          } else {
            this.bounds = {
              min: [-0.5, -0.5, -0.5],
              max: [0.5, 0.5, 0.5],
              center: [0, 0, 0],
              radius: 1,
            };
          }

          // World matrices & initial transforms snapshot
          this.syncWorldMatrices();

          // Animations
          this.threeClips = gltfResult.animations ?? [];
          this.animations = this.threeClips.map((c) => ({
            name: c.name,
            duration: c.duration,
            channels: [],
          }));
          if (this.threeClips.length > 0) {
            this.mixer = new THREE.AnimationMixer(root);
            if (this.autoplay) {
              this.playAnimation(this.animationName ?? undefined);
            }
          }

          // Variants (KHR_materials_variants if present in glTF JSON)
          const rawVariants =
            this.gltf?.extensions?.KHR_materials_variants?.variants;
          this.availableVariants = Array.isArray(rawVariants)
            ? rawVariants.map((v: {name?: string}, i: number) => v?.name || `Variant ${i}`)
            : [];
          this.gltfVariantsExt =
            (gltfResult.userData as {gltfExtensions?: Record<string, unknown>})
              ?.gltfExtensions?.KHR_materials_variants as typeof this.gltfVariantsExt ??
            null;
          if (this.variantName) {
            this.selectVariant(this.variantName);
          }

          // Toggle studio lights if scene defines its own KHR_lights_punctual
          this.hasSceneLights =
            Array.isArray(this.gltf?.extensions?.KHR_lights_punctual?.lights) &&
            this.gltf.extensions.KHR_lights_punctual.lights.length > 0;
          this.studioLights.visible = !this.hasSceneLights;
          this.collectSceneLights(root);
          this.applyDaylight();

          // Frame camera if user hasn't manually set distance
          if (!this.userAdjustedDistance) {
            this.fitCameraToBounds(this.cameraFitFill ?? undefined);
          } else {
            this.updateCameraTransform();
          }

          this.applySectionPlaneFromElement();

          for (const plugin of getRegisteredPlugins()) {
            plugin.onLoadModel?.(this, this.gltf);
            plugin.onSceneLoaded?.(this);
          }

          this.render();
          resolve();
        },
        (err) => {
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });

    this.pendingLoadPromise = p;
    return p;
  }

  public clearScene(): void {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    this.activeAction = null;
    this.playingAnimation = false;
    this.threeClips = [];
    this.animations = [];
    this.meshObjects = [];
    this.meshes = [];
    this.worldMatrices = [];
    this.initialNodeTransforms = [];
    this.originalEmissives.clear();
    this.meshMobilities.clear();
    this.hasDynamicMeshes = false;
    this.clearMeshBVHs();
    this.originalEmissiveIntensities.clear();
    this.sceneLightEntries = [];
    this.selfTaggedFixtureEntries = [];
    this.hasSceneLights = false;
    this.selectedMeshNames.clear();

    while (this.modelRoot.children.length > 0) {
      const child = this.modelRoot.children[0];
      this.modelRoot.remove(child);
      child.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
          const mats = Array.isArray(mesh.material)
            ? mesh.material
            : [mesh.material];
          for (const mat of mats) mat.dispose();
        }
      });
    }

    for (const plugin of getRegisteredPlugins()) {
      plugin.onClearScene?.(this);
    }
  }

  public whenTexturesReady(): Promise<void> {
    return this.pendingLoadPromise;
  }

  public resize(): void {
    const rect =
      typeof this.container?.getBoundingClientRect === 'function'
        ? this.container.getBoundingClientRect()
        : {width: this.canvas.width || 300, height: this.canvas.height || 150};
    const w = Math.max(1, Math.round(rect.width || this.canvas.clientWidth || this.canvas.width || 300));
    const h = Math.max(1, Math.round(rect.height || this.canvas.clientHeight || this.canvas.height || 150));
    const dpr = Math.min(
      typeof window !== 'undefined' && window.devicePixelRatio
        ? window.devicePixelRatio
        : 1,
      this.maxDpr,
    );
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  public render(): void {
    if (this.destroyed) return;
    this.applySectionPlaneFromElement();
    // Sync visibility flags from portable plugins (e.g. layers)
    for (let i = 0; i < this.meshes.length && i < this.meshObjects.length; i++) {
      if (typeof this.meshes[i].visible === 'boolean') {
        this.meshObjects[i].visible = this.meshes[i].visible;
      }
    }
    this.modelRoot.rotation.y = this.turntableRotation;
    this.updateCameraTransform();
    this.renderer.render(this.scene, this.camera);
  }

  public stepFrame(dtSec = 1 / 60): void {
    if (this.destroyed) return;
    const dt = Math.max(0, Math.min(dtSec, 0.1));

    // Smooth camera damping
    this.currTheta += (this.targetTheta - this.currTheta) * 0.12;
    this.currPhi += (this.targetPhi - this.currPhi) * 0.12;
    this.currDistance += (this.targetDistance - this.currDistance) * 0.12;

    if (
      this.autoRotate &&
      !this.dragging &&
      performance.now() - this.lastInteractTime >= this.autoRotateDelay
    ) {
      this.targetTheta += this.autoRotateSpeed * dt;
    }

    if (this.mixer && this.playingAnimation) {
      this.mixer.update(dt);
      this.syncWorldMatrices();
      this.invalidateShadowMap();
    }

    for (const plugin of getRegisteredPlugins()) {
      plugin.onUpdate?.(this, dt);
    }

    if (this.adaptiveExposure.enabled) {
      const nowMs =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (nowMs - this.lastMeterTimeMs >= 100) {
        this.lastMeterTimeMs = nowMs;
        this.sampleAdaptiveExposure();
      }
      if (!this.adaptiveExposure.settled) {
        const res = this.adaptiveExposure.step(dt);
        this.exposure = res.exposure;
        this.renderer.toneMappingExposure = res.exposure;
      }
    }

    this.render();
  }

  public start(): void {
    if (this.rafId !== null || typeof requestAnimationFrame === 'undefined') {
      return;
    }
    this.lastFrameTime = performance.now();
    const tick = (now: number) => {
      if (this.destroyed) return;
      const dt = (now - this.lastFrameTime) / 1000;
      this.lastFrameTime = now;
      this.stepFrame(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public stop(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public destroy(): void {
    this.dispose();
  }

  public dispose(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stop();
    this.clearScene();
    if (typeof this.canvas?.removeEventListener === 'function') {
      this.canvas.removeEventListener('pointerdown', this.onPointerDownBound);
      this.canvas.removeEventListener('pointermove', this.onPointerMoveBound);
      this.canvas.removeEventListener('pointerup', this.onPointerUpBound);
      this.canvas.removeEventListener('wheel', this.onWheelBound);
    }
    this.defaultEnvTarget?.dispose();
    this.customEnvTarget?.dispose();
    this.customSkyboxTexture?.dispose();
    this.meterTarget?.dispose();
    this.meterTarget = null;
    this.pmremGenerator?.dispose();
    this.renderer.dispose();
    for (const plugin of getRegisteredPlugins()) {
      plugin.onDispose?.(this);
    }
  }

  // ---- Camera & Orbit ----

  private clampTheta(theta: number): number {
    let t = theta;
    if (this.minThetaLimit !== undefined) t = Math.max(this.minThetaLimit, t);
    if (this.maxThetaLimit !== undefined) t = Math.min(this.maxThetaLimit, t);
    return t;
  }

  private clampPhi(phi: number): number {
    const minP = this.minPhiLimit ?? MIN_PHI_DEFAULT;
    const maxP = this.maxPhiLimit ?? MAX_PHI_DEFAULT;
    return Math.max(minP, Math.min(maxP, phi));
  }

  private clampDistance(distance: number): number {
    const minD = this.minDistanceLimit ?? Math.max(0.05, this.bounds.radius * 0.25);
    const maxD = this.maxDistanceLimit ?? Math.max(50, this.bounds.radius * 20);
    return Math.max(minD, Math.min(maxD, distance));
  }

  private updateCameraTransform(): void {
    const c = this.followTarget ?? this.customTarget ?? this.bounds.center;
    const cosPhi = this.currDistance * Math.cos(this.currPhi);
    const eyeX = c[0] + cosPhi * Math.sin(this.currTheta);
    const eyeY = c[1] + this.currDistance * Math.sin(this.currPhi);
    const eyeZ = c[2] + cosPhi * Math.cos(this.currTheta);

    this.camera.position.set(eyeX, eyeY, eyeZ);
    this.camera.lookAt(c[0], c[1], c[2]);
    this.camera.near = Math.max(0.01, this.bounds.radius * 0.01);
    this.camera.far = Math.max(1000, this.bounds.radius * 100);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  public get customDistance(): boolean {
    return this.userAdjustedDistance;
  }

  public set customDistance(value: boolean) {
    this.userAdjustedDistance = Boolean(value);
  }

  public setCamera(
    thetaDeg?: number,
    phiDeg?: number,
    distance?: number,
    zoom?: number,
  ): void {
    if (thetaDeg !== undefined) {
      this.targetTheta = this.clampTheta((thetaDeg * Math.PI) / 180);
    }
    if (phiDeg !== undefined) {
      this.targetPhi = this.clampPhi((phiDeg * Math.PI) / 180);
    }
    if (distance !== undefined && distance > 0) {
      this.targetDistance = this.clampDistance(distance);
      this.userAdjustedDistance = true;
    }
    if (zoom !== undefined && zoom > 0) {
      this.targetDistance = this.clampDistance((this.bounds.radius * 2.5) / zoom);
      this.userAdjustedDistance = true;
    }
  }

  public setInitialCamera(
    thetaDeg?: number,
    phiDeg?: number,
    distance?: number,
    zoom?: number,
  ): void {
    this.setCamera(thetaDeg, phiDeg, distance, zoom);
    if (thetaDeg !== undefined) this.initialTheta = this.currTheta = this.targetTheta;
    if (phiDeg !== undefined) this.initialPhi = this.currPhi = this.targetPhi;
    if ((distance && distance > 0) || (zoom && zoom > 0)) {
      this.initialDistance = this.currDistance = this.targetDistance;
    }
    this.updateCameraTransform();
  }

  public getCameraOrbit(): {
    theta: number;
    phi: number;
    radius: number;
    toString(): string;
  } {
    const theta = this.currTheta;
    const phi = this.currPhi;
    const radius = this.currDistance;
    return {
      theta,
      phi,
      radius,
      toString() {
        return `${theta.toFixed(4)}rad ${phi.toFixed(4)}rad ${radius.toFixed(4)}m`;
      },
    };
  }

  public getCameraTarget(): {
    x: number;
    y: number;
    z: number;
    toString(): string;
  } {
    const c = this.customTarget ?? this.bounds.center;
    return {
      x: c[0],
      y: c[1],
      z: c[2],
      toString() {
        return `${c[0].toFixed(4)}m ${c[1].toFixed(4)}m ${c[2].toFixed(4)}m`;
      },
    };
  }

  public setTarget(
    x: number | [number, number, number] | null,
    y?: number,
    z?: number,
  ): void {
    if (x === null) {
      this.customTarget = null;
    } else if (Array.isArray(x)) {
      this.customTarget = [x[0], x[1], x[2]];
    } else {
      this.customTarget = [x, y ?? 0, z ?? 0];
    }
    this.updateCameraTransform();
  }

  public clearTarget(): void {
    this.customTarget = null;
    this.updateCameraTransform();
  }

  public computeFitDistance(fill?: number): number {
    if (this.distanceMode === 'absolute') {
      return 3.0;
    }
    const f = fill ?? this.cameraFitFill;
    if (f && f > 0 && f < 1) {
      const halfFov = ((this.fovDeg * Math.PI) / 180) * 0.5;
      return this.bounds.radius / (Math.sin(halfFov) * f);
    }
    return this.bounds.radius * 2.5;
  }

  public fitCameraToBounds(fill?: number): void {
    const dist = this.clampDistance(this.computeFitDistance(fill));
    this.initialDistance = this.currDistance = this.targetDistance = dist;
    this.updateCameraTransform();
  }

  public resetCamera(): void {
    this.targetTheta = this.initialTheta;
    this.targetPhi = this.initialPhi;
    this.targetDistance = this.initialDistance;
    this.customTarget = null;
  }

  public jumpCameraToGoal(): void {
    this.currTheta = this.targetTheta;
    this.currPhi = this.targetPhi;
    this.currDistance = this.targetDistance;
    this.updateCameraTransform();
    this.render();
  }

  public setFieldOfView(fovDeg: number): void {
    this.fovDeg = Math.max(10, Math.min(120, fovDeg));
    this.camera.fov = this.fovDeg;
    this.camera.updateProjectionMatrix();
  }

  public getFieldOfView(): number {
    return this.fovDeg;
  }

  public setCameraFitFill(fill: number | null): void {
    this.cameraFitFill = fill;
  }

  public getCameraFitFill(): number | null {
    return this.cameraFitFill;
  }

  public setOrbitLimits(limits: OrbitLimits): void {
    const r = Math.PI / 180;
    const p = Math.PI * 0.48;
    if (limits.minTheta !== undefined) this.minThetaLimit = limits.minTheta * r;
    if (limits.maxTheta !== undefined) this.maxThetaLimit = limits.maxTheta * r;
    if (limits.minPhi !== undefined) {
      this.minPhiLimit = Math.max(-p, limits.minPhi * r);
    }
    if (limits.maxPhi !== undefined) {
      this.maxPhiLimit = Math.min(p, limits.maxPhi * r);
    }
    if (limits.minDistance !== undefined) {
      this.minDistanceLimit = limits.minDistance;
    }
    if (limits.maxDistance !== undefined) {
      this.maxDistanceLimit = limits.maxDistance;
    }
    this.targetTheta = this.clampTheta(this.targetTheta);
    this.targetPhi = this.clampPhi(this.targetPhi);
    this.targetDistance = this.clampDistance(this.targetDistance);
  }

  public getOrbitLimits(): OrbitLimits {
    const d = 180 / Math.PI;
    return {
      minTheta:
        this.minThetaLimit !== undefined ? this.minThetaLimit * d : undefined,
      maxTheta:
        this.maxThetaLimit !== undefined ? this.maxThetaLimit * d : undefined,
      minPhi:
        this.minPhiLimit !== undefined ? this.minPhiLimit * d : undefined,
      maxPhi:
        this.maxPhiLimit !== undefined ? this.maxPhiLimit * d : undefined,
      minDistance: this.minDistanceLimit,
      maxDistance: this.maxDistanceLimit,
    };
  }

  public setAutoRotate(enabled: boolean): void {
    this.autoRotate = enabled;
  }

  public getAutoRotate(): boolean {
    return this.autoRotate;
  }

  public setAutoRotateSpeed(radPerSec: number): void {
    this.autoRotateSpeed = radPerSec;
  }

  public getAutoRotateSpeed(): number {
    return this.autoRotateSpeed;
  }

  public setAutoRotateDelay(ms: number): void {
    this.autoRotateDelay = ms;
  }

  public getAutoRotateDelay(): number {
    return this.autoRotateDelay;
  }

  public setInteractive(interactive: boolean): void {
    this.interactive = interactive;
  }

  public isInteractive(): boolean {
    return this.interactive;
  }

  public setVisible(visible: boolean): void {
    this.modelRoot.visible = visible;
  }

  public setDistanceMode(mode: 'auto' | 'relative' | 'absolute'): void {
    this.distanceMode = mode;
  }

  public getDistanceMode(): 'auto' | 'relative' | 'absolute' {
    return this.distanceMode;
  }

  public follow(meshName: string | null): void {
    this.followNodeName = meshName;
    if (!meshName) {
      this.followTarget = null;
      return;
    }
    this.frameFollow();
  }

  public frameFollow(): void {
    if (!this.followNodeName) return;
    const m = this.meshObjects.find((obj) => obj.name === this.followNodeName);
    if (!m) return;
    const pos = new THREE.Vector3();
    m.getWorldPosition(pos);
    this.followTarget = [pos.x, pos.y, pos.z];
    this.updateCameraTransform();
  }

  public setXRSessionActive(active: boolean): void {
    this.xrSessionActive = active;
    if (this.renderer.xr) {
      this.renderer.xr.enabled = active;
    }
  }

  public stepXRUpdate(dtSec = 1 / 60): void {
    if (this.mixer && this.playingAnimation) {
      this.mixer.update(dtSec);
      this.syncWorldMatrices();
    }
    for (const plugin of getRegisteredPlugins()) {
      plugin.onUpdate?.(this, dtSec);
    }
  }

  public projectPointToScreen(
    worldPos: [number, number, number],
  ): {x: number; y: number; visible: boolean} | null {
    const v = new THREE.Vector3(worldPos[0], worldPos[1], worldPos[2]);
    v.project(this.camera);
    const rect =
      typeof this.canvas.getBoundingClientRect === 'function'
        ? this.canvas.getBoundingClientRect()
        : {width: this.canvas.width || 300, height: this.canvas.height || 150};
    const w = rect.width || this.canvas.width || 300;
    const h = rect.height || this.canvas.height || 150;
    return {
      x: (v.x * 0.5 + 0.5) * w,
      y: (-v.y * 0.5 + 0.5) * h,
      visible: v.z >= -1 && v.z <= 1,
    };
  }

  // ---- Picking & Selection ----

  public raycastFromScreenPoint(clientX: number, clientY: number): HitDetail | null {
    const rect =
      typeof this.canvas.getBoundingClientRect === 'function'
        ? this.canvas.getBoundingClientRect()
        : {left: 0, top: 0, width: this.canvas.width || 300, height: this.canvas.height || 150};
    const w = rect.width || this.canvas.width || 300;
    const h = rect.height || this.canvas.height || 150;
    const ndcX = ((clientX - rect.left) / w) * 2 - 1;
    const ndcY = -((clientY - rect.top) / h) * 2 + 1;

    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hits = this.raycaster.intersectObjects(this.meshObjects, false);
    if (hits.length === 0) return null;

    const hit = hits[0];
    const m = hit.object as THREE.Mesh;
    const meshIndex =
      typeof m.userData.__tlMeshIndex === 'number'
        ? m.userData.__tlMeshIndex
        : this.meshObjects.indexOf(m);
    const normal = hit.face
      ? hit.face.normal.clone().transformDirection(m.matrixWorld)
      : new THREE.Vector3(0, 1, 0);

    return {
      meshIndex,
      meshName: m.name || `mesh_${meshIndex}`,
      nodeIndex: meshIndex,
      distance: hit.distance,
      hitPoint: [hit.point.x, hit.point.y, hit.point.z],
      normal: [normal.x, normal.y, normal.z],
      screenX: clientX - rect.left,
      screenY: clientY - rect.top,
    };
  }

  public setSelectedMesh(meshName: string): void {
    this.setSelectedMeshes(meshName ? [meshName] : []);
  }

  public setSelectedMeshes(names: readonly string[]): void {
    // Restore previous emissive highlights
    for (const [mat, color] of this.originalEmissives.entries()) {
      const std = mat as THREE.MeshStandardMaterial;
      if (std.emissive) std.emissive.copy(color);
    }
    this.originalEmissives.clear();

    this.selectedMeshNames = new Set(names.filter(Boolean));

    for (const m of this.meshObjects) {
      if (!this.selectedMeshNames.has(m.name)) continue;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        const std = mat as THREE.MeshStandardMaterial;
        if (std && std.emissive) {
          this.originalEmissives.set(mat, std.emissive.clone());
          std.emissive.setRGB(0.15, 0.35, 0.6);
        }
      }
    }
  }

  public getSelectedMesh(): string {
    return [...this.selectedMeshNames][0] || '';
  }

  // ---- Animations, Variants & Transforms ----

  public getAvailableAnimations(): string[] {
    return this.threeClips.map((c) => c.name);
  }

  public playAnimation(name?: string): void {
    if (!this.mixer || this.threeClips.length === 0) return;
    const clip = name
      ? this.threeClips.find((c) => c.name === name) ?? this.threeClips[0]
      : this.threeClips[0];
    if (!clip) return;
    this.activeAction?.stop();
    this.activeAction = this.mixer.clipAction(clip);
    this.activeAction.play();
    this.playingAnimation = true;
  }

  /** Smoothly cross-fades to a named glTF animation clip via `THREE.AnimationMixer`. */
  public crossFadeAnimation(name: string, durationSec = 0.3): void {
    if (!this.mixer || this.threeClips.length === 0) return;
    const clip = this.threeClips.find((c) => c.name === name);
    if (!clip) return;
    const next = this.mixer.clipAction(clip);
    next.reset().play();
    if (this.activeAction && this.activeAction !== next) {
      this.activeAction.crossFadeTo(next, Math.max(0, durationSec), true);
    }
    this.activeAction = next;
    this.playingAnimation = true;
  }

  /** Wires an optional Meshopt decoder directly into `GLTFLoader`. */
  // tslint:disable-next-line:no-any
  public setMeshoptDecoder(decoder: any): void {
    this.loader.setMeshoptDecoder(decoder);
  }

  /** Wires an optional `DRACOLoader` directly into `GLTFLoader`. */
  // tslint:disable-next-line:no-any
  public setDRACOLoader(dracoLoader: any): void {
    this.loader.setDRACOLoader(dracoLoader);
  }

  /** Wires an optional `KTX2Loader` directly into `GLTFLoader`. */
  // tslint:disable-next-line:no-any
  public setKTX2Loader(ktx2Loader: any): void {
    this.loader.setKTX2Loader(ktx2Loader);
  }

  public pauseAnimation(): void {
    this.playingAnimation = false;
  }

  public setAnimationName(name: string | null): void {
    this.animationName = name;
    if (this.playingAnimation && name) {
      this.playAnimation(name);
    }
  }

  public setAutoplay(enabled: boolean): void {
    this.autoplay = enabled;
    if (enabled && this.threeClips.length > 0) {
      this.playAnimation(this.animationName ?? undefined);
    } else if (!enabled) {
      this.pauseAnimation();
    }
  }

  public evaluateAnimation(timeSec: number): void {
    if (!this.mixer || this.threeClips.length === 0) return;
    if (!this.activeAction) {
      this.activeAction = this.mixer.clipAction(this.threeClips[0]);
      this.activeAction.play();
    }
    this.mixer.setTime(timeSec);
    this.syncWorldMatrices();
    this.invalidateShadowMap();
  }

  public getAvailableVariants(): string[] {
    return [...this.availableVariants];
  }

  public getVariantName(): string | null {
    return this.variantName;
  }

  public selectVariant(name: string | null): void {
    this.variantName = name;
    if (this.gltfVariantsExt?.selectVariant && this.modelRoot.children[0]) {
      this.gltfVariantsExt
        .selectVariant(this.modelRoot.children[0], name)
        .then(() => this.render())
        .catch(() => {});
    }
  }

  public getModelMaterials(): Array<{
    name: string;
    index: number;
    baseColorFactor?: number[];
    metallicFactor?: number;
    roughnessFactor?: number;
  }> {
    const out: Array<{
      name: string;
      index: number;
      baseColorFactor?: number[];
      metallicFactor?: number;
      roughnessFactor?: number;
    }> = [];
    const seen = new Set<THREE.Material>();
    let idx = 0;
    for (const m of this.meshObjects) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (!mat || seen.has(mat)) continue;
        seen.add(mat);
        const std = mat as THREE.MeshStandardMaterial;
        out.push({
          name: mat.name || `material_${idx}`,
          index: idx++,
          baseColorFactor: std.color
            ? [std.color.r, std.color.g, std.color.b, std.opacity ?? 1]
            : undefined,
          metallicFactor: std.metalness,
          roughnessFactor: std.roughness,
        });
      }
    }
    return out;
  }

  // tslint:disable-next-line:no-any
  public updateMeshTransforms(transforms: any): void {
    if (!transforms) return;
    const entries = Array.isArray(transforms)
      ? transforms
      : Object.entries(transforms).map(([k, v]) => ({
          ...(v as Record<string, unknown>),
          name: k,
        }));
    for (const item of entries) {
      const mesh =
        typeof item.meshIndex === 'number'
          ? this.meshObjects[item.meshIndex]
          : this.meshObjects.find((m) => m.name === item.name);
      if (!mesh) continue;
      if (Array.isArray(item.position) && item.position.length === 3) {
        mesh.position.set(item.position[0], item.position[1], item.position[2]);
      }
      if (Array.isArray(item.rotation) && item.rotation.length === 3) {
        mesh.rotation.set(item.rotation[0], item.rotation[1], item.rotation[2]);
      }
      if (Array.isArray(item.scale) && item.scale.length === 3) {
        mesh.scale.set(item.scale[0], item.scale[1], item.scale[2]);
      }
      if (Array.isArray(item.matrix) && item.matrix.length === 16) {
        mesh.matrixAutoUpdate = false;
        mesh.matrix.fromArray(item.matrix);
      }
    }
    this.syncWorldMatrices();
    this.invalidateShadowMap();
  }

  // ---- Mobility, Shadow-Map Caching & Optional three-mesh-bvh ----

  /** Marks cached static shadow maps dirty so the next render refreshes them. */
  public invalidateShadowMap(): void {
    if (this.renderer?.shadowMap) {
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  /** Returns the resolved `'static' | 'dynamic'` mobility for a loaded mesh. */
  public getNodeMobility(meshOrName: THREE.Mesh | string): MobilityMode {
    const mesh =
      typeof meshOrName === 'string'
        ? this.meshObjects.find((m) => m.name === meshOrName)
        : meshOrName;
    if (!mesh) return 'static';
    return this.meshMobilities.get(mesh) ?? 'static';
  }

  /**
   * Wires an upstream `three-mesh-bvh` `MeshBVH` constructor onto this view so
   * every unique loaded `BufferGeometry` builds a shared local-space `boundsTree`
   * (automatically shared across `InstancedMesh` instances) and `raycaster.firstHitOnly`
   * accelerates picking and walkthrough queries.
   */
  // tslint:disable-next-line:no-any
  public enableMeshBVH(MeshBVHClass: new (geometry: THREE.BufferGeometry) => any): void {
    this.meshBVHConstructor = MeshBVHClass;
    (this.raycaster as unknown as {firstHitOnly?: boolean}).firstHitOnly = true;
    this.buildMeshBVHs();
  }

  private buildMeshBVHs(): void {
    const seen = new Set<THREE.BufferGeometry>();
    for (const m of this.meshObjects) {
      const geo = m.geometry;
      if (!geo || seen.has(geo)) continue;
      seen.add(geo);
      // tslint:disable-next-line:no-any
      const geoAny = geo as any;
      if (geoAny.boundsTree) {
        this.bvhGeometries.add(geo);
        continue;
      }
      if (typeof geoAny.computeBoundsTree === 'function') {
        try {
          geoAny.computeBoundsTree();
          this.bvhGeometries.add(geo);
          (this.raycaster as unknown as {firstHitOnly?: boolean}).firstHitOnly = true;
        } catch {
          // Ignore malformed/empty geometries.
        }
      } else if (this.meshBVHConstructor) {
        try {
          geoAny.boundsTree = new this.meshBVHConstructor(geo);
          this.bvhGeometries.add(geo);
        } catch {
          // Ignore malformed/empty geometries.
        }
      }
    }
  }

  private clearMeshBVHs(): void {
    for (const geo of this.bvhGeometries) {
      // tslint:disable-next-line:no-any
      const geoAny = geo as any;
      if (typeof geoAny.disposeBoundsTree === 'function') {
        try {
          geoAny.disposeBoundsTree();
        } catch {
          // Ignore disposal errors.
        }
      } else if (geoAny.boundsTree) {
        geoAny.boundsTree = null;
      }
    }
    this.bvhGeometries.clear();
  }

  // ---- Appearance & Lighting ----

  public setExposure(exposure: number | 'auto'): void {
    this.adaptiveExposure.setMode(parseExposureValue(exposure, 1.0));
    this.exposure = this.adaptiveExposure.currentExposure;
    this.renderer.toneMappingExposure = this.exposure;
  }

  public getExposure(): number {
    return this.exposure;
  }

  public setAdaptiveExposureConfig(config: AdaptiveExposureConfig): void {
    this.adaptiveExposure.configure(config);
  }

  public isAdaptiveExposureEnabled(): boolean {
    return this.adaptiveExposure.enabled;
  }

  private sampleAdaptiveExposure(): void {
    if (this.destroyed || !this.adaptiveExposure.enabled) return;
    if (
      typeof this.renderer.setRenderTarget !== 'function' ||
      typeof this.renderer.readRenderTargetPixels !== 'function'
    ) {
      return;
    }
    const prevTarget = this.renderer.getRenderTarget();
    const prevToneMapping = this.renderer.toneMapping;
    const prevExposure = this.renderer.toneMappingExposure;
    try {
      if (!this.meterTarget) {
        this.meterTarget = new THREE.WebGLRenderTarget(16, 16, {
          depthBuffer: true,
          stencilBuffer: false,
        });
      }
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.toneMappingExposure = 1.0;
      this.renderer.setRenderTarget(this.meterTarget);
      this.renderer.render(this.scene, this.camera);
      this.renderer.readRenderTargetPixels(
        this.meterTarget,
        0,
        0,
        16,
        16,
        this.meterPixels,
      );
      this.adaptiveExposure.updateFromRgba(this.meterPixels, false);
    } catch {
      // Headless / minimal WebGL mock contexts safely skip GPU readback.
    } finally {
      try {
        this.renderer.setRenderTarget(prevTarget);
      } catch {
        // Ignore if context is lost.
      }
      this.renderer.toneMapping = prevToneMapping;
      this.renderer.toneMappingExposure = prevExposure;
    }
  }

  public setToneMapping(mode: ToneMappingMode | string): void {
    this.toneMappingMode = normalizeToneMapping(mode);
    this.renderer.toneMapping = mapToneMappingToThree(this.toneMappingMode);
  }

  public getToneMapping(): ToneMappingMode {
    return this.toneMappingMode;
  }

  public setTimeOfDay(value: string | number | null): void {
    this.timeOfDay = parseTimeOfDay(value);
    this.applyDaylight();
  }

  public getTimeOfDay(): number | null {
    return this.timeOfDay;
  }

  public setSunAzimuth(deg: number): void {
    this.sunAzimuth = parseSunAzimuth(deg, 145);
    if (this.timeOfDay !== null) {
      this.applyDaylight();
    }
  }

  public getSunAzimuth(): number {
    return this.sunAzimuth;
  }

  public setDaylightLamps(mode: DaylightLampsMode): void {
    this.daylightLamps = parseDaylightLampsMode(mode);
    if (this.timeOfDay !== null) {
      this.applyDaylight();
    }
  }

  public getDaylightLamps(): DaylightLampsMode {
    return this.daylightLamps;
  }

  private collectSceneLights(root: THREE.Object3D): void {
    this.sceneLightEntries = [];
    this.selfTaggedFixtureEntries = [];
    this.originalEmissiveIntensities.clear();

    // Build fallback lookup from glTF nodes[].extras.xr.lighting by node name
    const gltfLightingByName = new Map<string, LightingTraitOptions>();
    const rawNodes = Array.isArray(this.gltf?.nodes) ? this.gltf.nodes : [];
    for (const n of rawNodes) {
      const trait = parseLightingTrait(
        n?.extras?.xr?.lighting ?? n?.extensions?.ANDROID_xr_scenecore?.lighting,
      );
      if (trait && typeof n?.name === 'string' && n.name.length > 0) {
        gltfLightingByName.set(n.name, trait);
      }
    }

    const cacheMeshMaterials = (mesh: THREE.Mesh) => {
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const mat of mats) {
        if (!mat || this.originalEmissiveIntensities.has(mat)) continue;
        const std = mat as THREE.MeshStandardMaterial;
        if (typeof std.emissiveIntensity === 'number') {
          this.originalEmissiveIntensities.set(mat, std.emissiveIntensity);
        }
      }
    };

    const meshByName = new Map<string, THREE.Mesh>();
    for (const m of this.meshObjects) {
      if (m.name) meshByName.set(m.name, m);
    }

    root.traverse((obj) => {
      const light = obj as THREE.Light;
      if (light.isLight) {
        const directTrait =
          parseLightingTrait(obj.userData?.xr?.lighting) ??
          parseLightingTrait(obj.parent?.userData?.xr?.lighting) ??
          (obj.name ? gltfLightingByName.get(obj.name) ?? null : null) ??
          (obj.parent?.name
            ? gltfLightingByName.get(obj.parent.name) ?? null
            : null);
        this.sceneLightEntries.push({
          light,
          originalIntensity: light.intensity,
          trait: directTrait,
        });
        if (directTrait?.targetMesh) {
          const target = meshByName.get(directTrait.targetMesh);
          if (target) cacheMeshMaterials(target);
        }
        return;
      }
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        const meshTrait =
          parseLightingTrait(mesh.userData?.xr?.lighting) ??
          (mesh.name ? gltfLightingByName.get(mesh.name) ?? null : null);
        if (meshTrait && meshTrait.role !== 'sun') {
          this.selfTaggedFixtureEntries.push({mesh, trait: meshTrait});
          cacheMeshMaterials(mesh);
        }
      }
    });
  }

  private applyDaylight(): void {
    if (this.timeOfDay === null) {
      this.daylightGroup.visible = false;
      this.studioLights.visible = !this.hasSceneLights;
      this.scene.environmentIntensity = 1;
      if (!this.customSkyboxTexture) {
        this.scene.background = null;
      }
      for (const entry of this.sceneLightEntries) {
        entry.light.intensity = entry.originalIntensity;
      }
      for (const [mat, orig] of this.originalEmissiveIntensities) {
        (mat as THREE.MeshStandardMaterial).emissiveIntensity = orig;
      }
      return;
    }

    const state = evaluateDaylightState(this.timeOfDay, this.sunAzimuth);
    this.studioLights.visible = false;
    this.daylightGroup.visible = true;

    const r = Math.max(this.bounds.radius, 1);
    const dist = Math.max(8, r * 3);
    const c = this.bounds.center;
    this.daylightSun.position.set(
      c[0] + state.lightDirection[0] * dist,
      c[1] + state.lightDirection[1] * dist,
      c[2] + state.lightDirection[2] * dist,
    );
    this.daylightSun.target.position.set(c[0], c[1], c[2]);
    this.daylightSun.target.updateMatrixWorld();
    this.daylightSun.color.setRGB(
      state.sunColor[0],
      state.sunColor[1],
      state.sunColor[2],
    );
    this.daylightSun.intensity = state.sunIntensity;
    this.daylightSun.castShadow = this.renderer.shadowMap.enabled;
    const shadowCam = this.daylightSun.shadow.camera;
    const span = Math.max(5, r * 1.6);
    shadowCam.left = -span;
    shadowCam.right = span;
    shadowCam.top = span;
    shadowCam.bottom = -span;
    shadowCam.near = 0.1;
    shadowCam.far = dist + span * 2;
    shadowCam.updateProjectionMatrix();

    this.daylightHemi.color.setRGB(
      state.skyZenithColor[0],
      state.skyZenithColor[1],
      state.skyZenithColor[2],
    );
    this.daylightHemi.groundColor.setRGB(
      state.groundColor[0],
      state.groundColor[1],
      state.groundColor[2],
    );
    this.daylightHemi.intensity = 0.9 * state.ambientIntensity;
    this.scene.environmentIntensity = state.ambientIntensity;

    if (!this.customSkyboxTexture) {
      // Blend zenith and horizon for a clean sky backdrop matching solar elevation.
      this.daylightBgColor.setRGB(
        state.skyZenithColor[0] * 0.45 + state.skyHorizonColor[0] * 0.55,
        state.skyZenithColor[1] * 0.45 + state.skyHorizonColor[1] * 0.55,
        state.skyZenithColor[2] * 0.45 + state.skyHorizonColor[2] * 0.55,
      );
      this.scene.background = this.daylightBgColor;
    }

    const meshByName = new Map<string, THREE.Mesh>();
    for (const m of this.meshObjects) {
      if (m.name) meshByName.set(m.name, m);
    }

    const targetEmissives = new Map<THREE.Material, number>();
    const bumpMeshEmissive = (mesh: THREE.Mesh, emissiveVal: number) => {
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const mat of mats) {
        if (!mat || !this.originalEmissiveIntensities.has(mat)) continue;
        const prev = targetEmissives.get(mat) ?? 0;
        if (emissiveVal > prev) targetEmissives.set(mat, emissiveVal);
      }
    };

    for (const entry of this.sceneLightEntries) {
      const factor = evaluateLampFactor(
        state.elevationDeg,
        this.daylightLamps,
        entry.trait,
      );
      entry.light.intensity = entry.originalIntensity * factor;
      if (entry.trait?.targetMesh) {
        const target = meshByName.get(entry.trait.targetMesh);
        if (target) {
          bumpMeshEmissive(target, factor * entry.trait.emissivePeak);
        }
      }
    }

    for (const fixture of this.selfTaggedFixtureEntries) {
      const factor = evaluateLampFactor(
        state.elevationDeg,
        this.daylightLamps,
        fixture.trait,
      );
      bumpMeshEmissive(fixture.mesh, factor * fixture.trait.emissivePeak);
    }

    for (const [mat] of this.originalEmissiveIntensities) {
      (mat as THREE.MeshStandardMaterial).emissiveIntensity =
        targetEmissives.get(mat) ?? 0;
    }
  }

  public setShadow(intensity: number, softness?: number): void {
    this.shadowIntensity = Math.max(0, Math.min(2, intensity));
    if (softness !== undefined) this.shadowSoftness = softness;
    const enabled = this.shadowIntensity > 0;
    this.renderer.shadowMap.enabled = enabled;
    this.daylightSun.castShadow = enabled;
    for (const m of this.meshObjects) {
      m.castShadow = enabled;
      m.receiveShadow = enabled;
    }
    this.invalidateShadowMap();
  }

  public getShadowIntensity(): number {
    return this.shadowIntensity;
  }

  public getShadowSoftness(): number {
    return this.shadowSoftness;
  }

  private async loadEquirectTexture(
    src: string | HTMLImageElement | ImageBitmap,
  ): Promise<THREE.Texture> {
    if (typeof src === 'string') {
      return new Promise<THREE.Texture>((resolve, reject) => {
        this.textureLoader.load(
          src,
          (tex) => {
            tex.mapping = THREE.EquirectangularReflectionMapping;
            tex.colorSpace = THREE.SRGBColorSpace;
            resolve(tex);
          },
          undefined,
          (err) => reject(err instanceof Error ? err : new Error(String(err))),
        );
      });
    }
    const tex = new THREE.Texture(src);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  public async setEnvironmentImage(
    src: string | HTMLImageElement | ImageBitmap | null,
  ): Promise<void> {
    const seq = ++this.envLoadSeq;
    this.environmentSource = src;
    if (!src) {
      this.customEnvTarget?.dispose();
      this.customEnvTarget = null;
      this.scene.environment = this.defaultEnvTarget?.texture ?? null;
      this.environmentTexture = this.scene.environment;
      this.render();
      return;
    }
    const tex = await this.loadEquirectTexture(src);
    if (this.destroyed || seq !== this.envLoadSeq) {
      tex.dispose();
      return;
    }
    this.customEnvTarget?.dispose();
    if (this.pmremGenerator) {
      this.customEnvTarget = this.pmremGenerator.fromEquirectangular(tex);
      tex.dispose();
      this.scene.environment = this.customEnvTarget.texture;
    } else {
      this.scene.environment = tex;
    }
    this.environmentTexture = this.scene.environment;
    this.render();
  }

  public async setSkyboxImage(
    src: string | HTMLImageElement | ImageBitmap | null,
  ): Promise<void> {
    const seq = ++this.skyboxLoadSeq;
    if (!src) {
      this.customSkyboxTexture?.dispose();
      this.customSkyboxTexture = null;
      this.scene.background =
        this.timeOfDay !== null ? this.daylightBgColor : null;
      this.skyboxTexture = null;
      this.render();
      return;
    }
    const tex = await this.loadEquirectTexture(src);
    if (this.destroyed || seq !== this.skyboxLoadSeq) {
      tex.dispose();
      return;
    }
    this.customSkyboxTexture?.dispose();
    this.customSkyboxTexture = tex;
    this.scene.background = tex;
    this.skyboxTexture = tex;
    this.render();
  }

  public setClearColor(rgba: [number, number, number, number]): void {
    this.clearColor = [...rgba];
    this.renderer.setClearColor(
      new THREE.Color(rgba[0], rgba[1], rgba[2]),
      rgba[3],
    );
  }

  public setMaxDpr(maxDpr: number): void {
    this.maxDpr = Math.max(0.25, Math.min(4, maxDpr));
    this.resize();
  }

  public resetTurntableRotation(): void {
    this.turntableRotation = 0;
  }

  // ---- Internal Helpers ----

  private syncWorldMatrices(): void {
    this.modelRoot.updateMatrixWorld(true);
    this.modelRootMatrix.set(this.modelRoot.matrixWorld.elements);
    this.worldMatrices = this.meshObjects.map((m, i) => {
      const mat = new Float32Array(m.matrixWorld.elements);
      if (this.meshes[i]) {
        this.meshes[i].worldMatrix = mat;
      }
      return mat;
    });
    if (this.initialNodeTransforms.length === 0) {
      this.initialNodeTransforms = this.meshObjects.map((m) => ({
        translation: [m.position.x, m.position.y, m.position.z],
        rotation: [m.quaternion.x, m.quaternion.y, m.quaternion.z, m.quaternion.w],
        scale: [m.scale.x, m.scale.y, m.scale.z],
      }));
    }
  }

  private applySectionPlaneFromElement(): void {
    const resolved = resolveSectionPlane(this);
    if (!resolved || !resolved.enabled) {
      this.renderer.clippingPlanes = [];
      return;
    }
    // ThreeView discards geometry where dot(n, p) > constant; Three.js clips
    // where dot(plane.normal, p) + plane.constant < 0 -> normal = -n, constant = d.
    this.clippingPlane.set(
      new THREE.Vector3(
        -resolved.normal[0],
        -resolved.normal[1],
        -resolved.normal[2],
      ),
      resolved.constant,
    );
    this.renderer.clippingPlanes = [this.clippingPlane];
  }

  private handlePointerDown(e: PointerEvent): void {
    if (!this.interactive) return;
    this.dragging = true;
    this.pointerDownX = this.lastPointerX = e.clientX;
    this.pointerDownY = this.lastPointerY = e.clientY;
    this.lastInteractTime = performance.now();
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.interactive || !this.dragging) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.targetTheta = this.clampTheta(this.targetTheta - dx * 0.01);
    this.targetPhi = this.clampPhi(this.targetPhi + dy * 0.01);
    this.lastInteractTime = performance.now();
  }

  private handlePointerUp(e: PointerEvent): void {
    if (!this.dragging) return;
    this.dragging = false;
    const dist = Math.hypot(
      e.clientX - this.pointerDownX,
      e.clientY - this.pointerDownY,
    );
    if (dist < 5 && this.opts.onMeshClick) {
      const hit = this.raycastFromScreenPoint(e.clientX, e.clientY);
      if (hit) this.opts.onMeshClick(hit);
    }
  }

  private handleWheel(e: WheelEvent): void {
    if (!this.interactive) return;
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.1 : 0.9;
    this.targetDistance = this.clampDistance(this.targetDistance * factor);
    this.userAdjustedDistance = true;
    this.lastInteractTime = performance.now();
  }
}
