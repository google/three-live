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
 * Headless Three.js authoring runtime & sandboxed compiler with 1:1
 * Canvas3D / glTF 2.0 / Apple USDZ parity.
 *
 * Built on real headless Three.js (`three`, aliased to `./three-headless` in
 * OSS `r171` or `//third_party/javascript/threejs/r161` in Blaze) with:
 * - Pre-allocation `SECURITY_3D_*` security caps and Rust native geometry hooks
 *   (`./three-sandbox-wrappers`).
 * - Structured compiler & lowering diagnostics (`TL110`–`TL114`) replacing the
 *   legacy silent `noopProxy` (`./three-diagnostics`).
 * - Standard LLM `WebGLRenderer` + `requestAnimationFrame` boilerplate capture.
 * - Cross-platform Web Worker / iframe sandboxing (`authorScriptRunner`) and
 *   Boa / Rust native extraction (`ENABLE_SERVER_EXTRACT`).
 */

import {applyTextureTransform, textureTransformOf} from './accessor';
import {compileInteractivityGraph} from './interactivity-compiler';
import {installArchitectureKit} from './kits/architecture';
import {installElectronicsKit} from './kits/electronics';
import {installIndustrialKit} from './kits/industrial';
import {installInteriorKit} from './kits/interior';
import {installMechanicalKit} from './kits/mechanical';
import {installScienceKit} from './kits/science';
import {
  CLIENT_SCRIPTS_DISABLED_ERROR,
  CLIENT_SCRIPTS_DISABLED_TOAST,
} from './messages';
import {getSharedRegistry} from './plugin';
import {installCadExtension} from './plugins/cad';
import {installIKExtension} from './plugins/ik';
import {installLodExtension} from './plugins/lod';
import {installProceduralExtension} from './plugins/procedural';
import {makePngDeflater, PngDeflater} from './png-deflate';
import {encodeRgbaToPngDataUri} from './png-encode';
import {
  auditSceneForLowering,
  generateUSDZ,
  glbToUSDZ,
  sceneToCanvas3D,
  sceneToGLB,
  sceneToUSDZ,
  withAITextureKey,
} from './three-convert';
import {
  type AuthorDiagnostic,
  clearAuthorDiagnostics,
  DiagnosticRawShaderMaterial,
  DiagnosticShaderMaterial,
  getAuthorDiagnostics,
  recordAuthorDiagnostic,
  suggestClosestSymbol,
  ThreeLiveUnsupportedAPIError,
  UNSUPPORTED_BROWSER_APIS,
} from './three-diagnostics';
import * as RawThree from 'three';
import {
  installBufferGeometryGuards,
  installObject3DGuards,
  MAX_SANDBOX_INSTANCES_PER_MESH,
  SafeBoxGeometry,
  SafeBufferAttribute,
  SafeCapsuleGeometry,
  SafeCircleGeometry,
  SafeConeGeometry,
  SafeCylinderGeometry,
  SafeDataTexture,
  SafeDodecahedronGeometry,
  SafeExtrudeGeometry,
  SafeFloat32BufferAttribute,
  SafeIcosahedronGeometry,
  SafeInstancedMesh,
  SafeLatheGeometry,
  SafeMeshPhysicalMaterial,
  SafeMeshStandardMaterial,
  SafeOctahedronGeometry,
  SafePerspectiveCamera,
  SafePlaneGeometry,
  SafePolyhedronGeometry,
  SafeRawShaderMaterial,
  SafeRingGeometry,
  SafeShaderMaterial,
  SafeSphereGeometry,
  SafeTetrahedronGeometry,
  SafeTexture,
  SafeTextureLoader,
  SafeTorusGeometry,
  SafeTorusKnotGeometry,
  SafeTubeGeometry,
  SafeUint16BufferAttribute,
  SafeUint32BufferAttribute,
} from './three-sandbox-wrappers';
import {type GLBData} from './three-view';
import {installTslExtension} from './tsl/author';
import {serializeTslToUsda} from './tsl/usdz';
import {registerSimTraitSchema} from './xr-sim-schema';
import {
  buildHubsExtension,
  buildXRSceneCoreExtension,
  normalizeXRTraits,
  registerXRTraitSerializer,
  type SchemaDiagnostic,
  validateXRTraits,
} from './xr-trait-schema';

declare const SECURITY_3D_MAX_CONCURRENT_TASKS: number;
declare const SECURITY_3D_MAX_HEAP_BYTES: number;
declare const SECURITY_3D_MAX_INDICES: number;
declare const SECURITY_3D_MAX_MESHES: number;
declare const SECURITY_3D_MAX_SCRIPT_BYTES: number;
declare const SECURITY_3D_MAX_TEXTURES: number;
declare const SECURITY_3D_MAX_TEXTURE_DIMENSION: number;
declare const SECURITY_3D_MAX_VERTICES: number;
declare const SECURITY_3D_SANDBOX_TIMEOUT_MS: number;

// Compile-time feature flags configured via esbuild --define
declare const ENABLE_NATIVE_HOOKS: boolean;
declare const ENABLE_SERVER_EXTRACT: boolean;

installBufferGeometryGuards();
installObject3DGuards();

// =========================================================================
// 1. Real Three.js r161 Core + Sandbox-Hardened Wrappers
// =========================================================================

export type GeometryGroup = {
  start: number;
  count: number;
  materialIndex?: number;
};

export const MAX_INSTANCES_PER_MESH = MAX_SANDBOX_INSTANCES_PER_MESH;

// Re-export real headless Three.js r161 symbols, overridden below by
// sandbox-capped / diagnostic subclasses where needed.
export const {
  Vector2,
  Vector3,
  Vector4,
  Euler,
  Quaternion,
  Matrix4,
  Matrix3,
  Color,
  Box2,
  Box3,
  Sphere,
  Plane,
  Ray,
  Triangle,
  Frustum,
  Spherical,
  Cylindrical,
  BufferGeometry,
  Curve,
  CurvePath,
  Path,
  Shape,
  ShapeGeometry,
  LineCurve,
  LineCurve3,
  QuadraticBezierCurve,
  QuadraticBezierCurve3,
  CubicBezierCurve,
  CubicBezierCurve3,
  SplineCurve,
  CatmullRomCurve3,
  EllipseCurve,
  ArcCurve,
  WireframeGeometry,
  EdgesGeometry,
  Material,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshPhongMaterial,
  MeshToonMaterial,
  MeshMatcapMaterial,
  MeshNormalMaterial,
  MeshDepthMaterial,
  MeshDistanceMaterial,
  PointsMaterial,
  LineBasicMaterial,
  LineDashedMaterial,
  SpriteMaterial,
  Object3D,
  Group,
  Mesh,
  Camera,
  OrthographicCamera,
  LightShadow,
  Light,
  AmbientLight,
  DirectionalLight,
  PointLight,
  SpotLight,
  HemisphereLight,
  LOD,
  Sprite,
  Skeleton,
  Bone,
  SkinnedMesh,
  Raycaster,
  AnimationClip,
  KeyframeTrack,
  VectorKeyframeTrack,
  QuaternionKeyframeTrack,
  NumberKeyframeTrack,
  BooleanKeyframeTrack,
  ColorKeyframeTrack,
  StringKeyframeTrack,
  AnimationUtils,
  DataUtils,
  FrontSide,
  BackSide,
  DoubleSide,
  NoBlending,
  NormalBlending,
  AdditiveBlending,
  MultiplyBlending,
  RepeatWrapping,
  ClampToEdgeWrapping,
  MirroredRepeatWrapping,
  NearestFilter,
  NearestMipmapNearestFilter,
  NearestMipmapLinearFilter,
  LinearFilter,
  LinearMipmapNearestFilter,
  LinearMipmapLinearFilter,
  UnsignedByteType,
  ByteType,
  ShortType,
  UnsignedShortType,
  IntType,
  UnsignedIntType,
  FloatType,
  HalfFloatType,
  AlphaFormat,
  RGBFormat,
  RGBAFormat,
  RedFormat,
  RGFormat,
  NoColorSpace,
  SRGBColorSpace,
  LinearSRGBColorSpace,
  StaticDrawUsage,
  DynamicDrawUsage,
  ACESFilmicToneMapping,
  BasicShadowMap,
  PCFShadowMap,
  PCFSoftShadowMap,
  VSMShadowMap,
} = RawThree;

export const MathUtils = {
  ...RawThree.MathUtils,
  seededRandom(s?: number): number {
    return s !== undefined
      ? RawThree.MathUtils.seededRandom(Number.isFinite(s) ? s | 0 : 0)
      : RawThree.MathUtils.seededRandom();
  },
};

export const Curve3 = RawThree.Curve;
const PerspectiveCamera = SafePerspectiveCamera;
const MeshStandardMaterial = SafeMeshStandardMaterial;
const InstancedMesh = RawThree.InstancedMesh;

export {
  SafeBufferAttribute as BufferAttribute,
  SafeFloat32BufferAttribute as Float32BufferAttribute,
  SafeUint16BufferAttribute as Uint16BufferAttribute,
  SafeUint32BufferAttribute as Uint32BufferAttribute,
  SafeBoxGeometry as BoxGeometry,
  SafePlaneGeometry as PlaneGeometry,
  SafeSphereGeometry as SphereGeometry,
  SafeCylinderGeometry as CylinderGeometry,
  SafeConeGeometry as ConeGeometry,
  SafeTorusGeometry as TorusGeometry,
  SafeTorusKnotGeometry as TorusKnotGeometry,
  SafeLatheGeometry as LatheGeometry,
  SafeTubeGeometry as TubeGeometry,
  SafeExtrudeGeometry as ExtrudeGeometry,
  SafePolyhedronGeometry as PolyhedronGeometry,
  SafePolyhedronGeometry as PolyhedronFallbackGeometry,
  SafeTetrahedronGeometry as TetrahedronGeometry,
  SafeOctahedronGeometry as OctahedronGeometry,
  SafeDodecahedronGeometry as DodecahedronGeometry,
  SafeIcosahedronGeometry as IcosahedronGeometry,
  SafeCapsuleGeometry as CapsuleGeometry,
  SafeRingGeometry as RingGeometry,
  SafeCircleGeometry as CircleGeometry,
  SafeInstancedMesh as InstancedMesh,
  SafeMeshStandardMaterial as MeshStandardMaterial,
  SafeMeshPhysicalMaterial as MeshPhysicalMaterial,
  SafePerspectiveCamera as PerspectiveCamera,
  SafeTexture as Texture,
  SafeDataTexture as DataTexture,
  SafeTextureLoader as TextureLoader,
  SafeShaderMaterial as ShaderMaterial,
  SafeRawShaderMaterial as RawShaderMaterial,
  getAuthorDiagnostics,
  clearAuthorDiagnostics,
  ThreeLiveUnsupportedAPIError,
  type AuthorDiagnostic,
};

function materializeDeclarativeGeometry(node: RawThree.Object3D): void {
  if (typeof (node as any)?._bakeAuthorGeometry === 'function') {
    (node as any)._bakeAuthorGeometry();
  }
  const hook = getSharedRegistry().materializeDeclarativeGeometry;
  if (typeof hook === 'function') hook(node);
}

// Patch Object3D.prototype.updateMatrixWorld once so declarative geometry
// (CSG / LOD / presets / baked Line & Points) materializes on traversal and
// hostile parent/child cycles cannot exhaust the call stack.
{
  const objProto = RawThree.Object3D.prototype as any;
  if (!objProto.__threeLiveMatWorldPatched) {
    objProto.__threeLiveMatWorldPatched = true;
    objProto.updateMatrixWorld = function patchedUpdateMatrixWorld(
      force = false,
    ) {
      const seen = new Set<object>();
      const stack: Array<[any, boolean]> = [[this, Boolean(force)]];
      while (stack.length > 0) {
        const [n, f] = stack.pop()!;
        if (!n || typeof n !== 'object' || seen.has(n)) continue;
        seen.add(n);
        materializeDeclarativeGeometry(n);
        if (n.matrixAutoUpdate) n.updateMatrix?.();
        let nextForce = f;
        if (n.matrixWorldNeedsUpdate || f) {
          if (n.matrixWorldAutoUpdate !== false) {
            if (n.parent && n.parent.matrixWorld) {
              n.matrixWorld?.multiplyMatrices(n.parent.matrixWorld, n.matrix);
            } else if (n.matrix) {
              n.matrixWorld?.copy(n.matrix);
            }
          }
          n.matrixWorldNeedsUpdate = false;
          nextForce = true;
        }
        const kids = n.children;
        if (Array.isArray(kids)) {
          for (let i = kids.length - 1; i >= 0; i--) {
            stack.push([kids[i], nextForce]);
          }
        }
      }
    };
  }
}

// =========================================================================
// 2. Scene, Quota Validator, WebGLRenderer & Clock
// =========================================================================

export class Scene extends RawThree.Scene {
  public environmentIntensity: number = 1.0;

  // Quota enforcement lives here rather than in the renderer because these
  // three methods are the only way a scene leaves the authoring sandbox. The
  // renderer is not on the path taken by the script runner.
  public toCanvas3D(): GLBData {
    SceneQuotaValidator.validate(this);
    return sceneToCanvas3D(this as any);
  }

  public toGLB(): Uint8Array {
    SceneQuotaValidator.validate(this);
    return sceneToGLB(this as any);
  }

  public toUSDZ(options?: import('./three-convert').USDZOptions): Uint8Array {
    SceneQuotaValidator.validate(this);
    return sceneToUSDZ(this as any, options);
  }

  public getMeshTransforms(): Map<string | number, Float32Array> {
    this.updateMatrixWorld(true);
    const map = new Map<string | number, Float32Array>();
    let meshIdx = 0;
    this.traverse((node) => {
      if (node instanceof RawThree.Mesh || (node as any).isMesh) {
        const trans = new Float32Array(node.matrixWorld.elements);
        map.set(meshIdx, trans);
        if (node.name) map.set(node.name, trans);
        meshIdx++;
      }
    });
    return map;
  }
}

export const exportSceneToCanvas3D = sceneToCanvas3D;
export const exportSceneToGLB = sceneToGLB;
export const exportSceneToUSDZ = sceneToUSDZ;

// Shared with host-side plugins (AI texture pack export) to avoid a second copy.
getSharedRegistry().makePngDeflater = makePngDeflater;

export {generateUSDZ, glbToUSDZ, sceneToCanvas3D, sceneToGLB, sceneToUSDZ};

export class SceneQuotaValidator {
  public static validate(scene: RawThree.Scene): void {
    let totalVerts = 0;
    let totalIndices = 0;
    let meshCount = 0;
    const textures = new Set<unknown>();
    const textureObjs = new Set<unknown>();
    const fail = (name: string, max: number, found: number): never => {
      throw new Error(
        `SecurityError: Scene exceeds SECURITY_3D_MAX_${name} (${max}). Found: ${found}`,
      );
    };
    const finite = (name: string, value: number): number => {
      if (!Number.isFinite(value)) {
        throw new Error(
          `SecurityError: Scene reports a non-finite ${name} count (${String(value)}), which cannot be bounds-checked.`,
        );
      }
      return value;
    };

    scene.traverse((obj) => {
      materializeDeclarativeGeometry(obj);
      const anyObj = obj as any;
      if (
        obj instanceof RawThree.Mesh ||
        Boolean(anyObj.geometry?.attributes?.position?.count)
      ) {
        meshCount++;
        if (meshCount > SECURITY_3D_MAX_MESHES) {
          fail('MESHES', SECURITY_3D_MAX_MESHES, meshCount);
        }
        if (obj instanceof RawThree.InstancedMesh || anyObj.isInstancedMesh) {
          const instCount = finite('instance', anyObj.count);
          if (instCount < 0 || instCount > MAX_INSTANCES_PER_MESH) {
            fail('INSTANCES', MAX_INSTANCES_PER_MESH, instCount);
          }
        }
        const geo = anyObj.geometry;
        if (geo) {
          let posCount = 0;
          if (geo.attributes?.position) {
            posCount = finite('vertex', geo.attributes.position.count);
            totalVerts += posCount;
            if (totalVerts > SECURITY_3D_MAX_VERTICES) {
              fail('VERTICES', SECURITY_3D_MAX_VERTICES, totalVerts);
            }
          }
          if (geo.index) {
            const idxCount = finite('index', geo.index.count);
            totalIndices += idxCount;
            if (totalIndices > SECURITY_3D_MAX_INDICES) {
              fail('INDICES', SECURITY_3D_MAX_INDICES, totalIndices);
            }
            const idxArray = geo.index.array;
            if (idxArray && posCount > 0) {
              const checkLen = Math.min(idxCount, idxArray.length);
              for (let i = 0; i < checkLen; i++) {
                const idx = idxArray[i];
                if (!Number.isFinite(idx) || idx < 0 || idx >= posCount) {
                  throw new Error(
                    `SecurityError: Index buffer value (${String(idx)}) out of vertex bounds [0, ${posCount}).`,
                  );
                }
              }
            }
          }
        }
        if (anyObj.material) {
          const matList = Array.isArray(anyObj.material)
            ? anyObj.material
            : [anyObj.material];
          for (const mat of matList) {
            if (!mat) continue;
            for (const k of [
              'map',
              'normalMap',
              'roughnessMap',
              'metalnessMap',
              'emissiveMap',
              'aoMap',
              'bumpMap',
            ]) {
              const tex = (mat as Record<string, unknown>)[k];
              if (!tex) continue;
              textureObjs.add(tex);
              const img = (tex as {image?: unknown}).image;
              const src = (tex as {source?: unknown}).source;
              textures.add(
                img && typeof img === 'object'
                  ? img
                  : typeof src === 'string' && src
                    ? src
                    : tex,
              );
            }
          }
        }
      }
    });

    if (textures.size > SECURITY_3D_MAX_TEXTURES) {
      fail('TEXTURES', SECURITY_3D_MAX_TEXTURES, textures.size);
    }

    for (const tex of textureObjs) {
      const texRecord = tex as {
        image?: {width?: unknown; height?: unknown};
        width?: unknown;
        height?: unknown;
      };
      const img = texRecord.image;
      const width = Number(img?.width ?? texRecord.width ?? 0) || 0;
      const height = Number(img?.height ?? texRecord.height ?? 0) || 0;
      if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width > SECURITY_3D_MAX_TEXTURE_DIMENSION ||
        height > SECURITY_3D_MAX_TEXTURE_DIMENSION
      ) {
        fail(
          'TEXTURE_DIMENSION',
          SECURITY_3D_MAX_TEXTURE_DIMENSION,
          Math.max(width, height),
        );
      }
    }
  }
}

export class WebGLRenderer {
  public domElement: HTMLElement;
  public shadowMap = {enabled: false, type: RawThree.PCFSoftShadowMap};
  public toneMapping = RawThree.ACESFilmicToneMapping;
  public toneMappingExposure = 1.0;
  public outputColorSpace = RawThree.SRGBColorSpace;
  public capabilities = {isWebGL2: true, maxTextures: 16};
  private boundViewer: any = null;
  public isSandboxed: boolean;
  public containerId: string;
  private hasInitialModelRendered: boolean = false;

  constructor(opts: Record<string, any> = {}) {
    this.domElement =
      opts.canvas ||
      (typeof document !== 'undefined'
        ? document.createElement('canvas')
        : ({style: {}, width: 800, height: 600} as any));
    if (opts.viewer) this.boundViewer = opts.viewer;
    if (opts.container?.threeLiveViewer)
      this.boundViewer = opts.container.threeLiveViewer;
    if (opts.canvas?.parentElement?.threeLiveViewer) {
      this.boundViewer = opts.canvas.parentElement.threeLiveViewer;
    }
    const isWorkerEnv =
      typeof WorkerGlobalScope !== 'undefined' &&
      typeof self !== 'undefined' &&
      self instanceof WorkerGlobalScope;
    this.isSandboxed = opts.isSandboxed || isWorkerEnv;
    this.containerId = opts.containerId || '';
  }

  public setSize(_w: number, _h: number): this {
    return this;
  }
  public setPixelRatio(_dpr: number): this {
    return this;
  }
  public setClearColor(color: any, alpha: number = 1.0): this {
    const col = new Color(color);
    if (
      this.boundViewer &&
      typeof this.boundViewer.setClearColor === 'function'
    ) {
      this.boundViewer.setClearColor(col.r, col.g, col.b, alpha);
    }
    return this;
  }
  public setAnimationLoop(_cb: ((time: number) => void) | null): this {
    return this;
  }
  public clear(): this {
    return this;
  }
  public dispose(): void {}

  private unsupportedMethod(method: string, hint: string): never {
    const message = `THREE.WebGLRenderer.${method}() is browser/GPU-only and cannot execute in the Three-Live headless compiler.`;
    recordAuthorDiagnostic({
      code: 'TL111',
      severity: 'error',
      symbol: `WebGLRenderer.${method}`,
      message,
      hint,
    });
    throw new ThreeLiveUnsupportedAPIError(
      'TL111',
      message,
      hint,
      `WebGLRenderer.${method}`,
    );
  }

  public setRenderTarget(): never {
    return this.unsupportedMethod(
      'setRenderTarget',
      'Offscreen render targets are browser-only; return the THREE.Scene directly.',
    );
  }
  public readRenderTargetPixels(): never {
    return this.unsupportedMethod(
      'readRenderTargetPixels',
      'GPU pixel readback is unavailable in the headless scene compiler.',
    );
  }
  public compile(): never {
    return this.unsupportedMethod(
      'compile',
      'Shader precompilation is managed automatically by the target renderer (WebGL2/WebGPU/Filament/RealityKit).',
    );
  }
  public getContext(): never {
    return this.unsupportedMethod(
      'getContext',
      'Direct WebGL context calls are browser-only; use standard Three.js meshes/materials or THREE.TSL.',
    );
  }

  public render(scene: RawThree.Scene, camera?: RawThree.Camera): void {
    // Capture standard LLM boilerplate (`const scene = new THREE.Scene(); renderer.render(scene, camera)`)
    // for headless/Boa extraction when no DOM viewer is attached.
    if (typeof globalThis !== 'undefined') {
      (globalThis as any).__three_live_captured_scene__ = scene;
      if (camera) (globalThis as any).__three_live_captured_camera__ = camera;
    }

    if (this.isSandboxed) {
      SceneQuotaValidator.validate(scene);
      const post = (msg: any, transfer?: Transferable[]) => {
        if (
          typeof self !== 'undefined' &&
          typeof (self as any).postMessage === 'function'
        ) {
          if (transfer && transfer.length)
            (self as any).postMessage(msg, transfer);
          else (self as any).postMessage(msg);
        }
      };

      if (!this.hasInitialModelRendered) {
        this.hasInitialModelRendered = true;
        const payload = exportSceneToCanvas3D(scene as any);
        const glb = exportSceneToGLB(scene as any);
        const dynamicLights = (payload.lights || []).map((l: any) => ({
          type: l.type,
          color: l.color,
          intensity: l.intensity,
          position: l.position,
        }));
        post(
          {
            type: '3D_MODEL_READY',
            containerId: this.containerId,
            glbBuffer: glb.buffer,
            dynamicLights,
            camera: camera
              ? {
                  fov: (camera as any).fov || 60,
                  position: [
                    camera.position.x,
                    camera.position.y,
                    camera.position.z,
                  ],
                }
              : undefined,
          },
          [glb.buffer],
        );
      } else {
        const transformsMap =
          typeof (scene as any).getMeshTransforms === 'function'
            ? (scene as Scene).getMeshTransforms()
            : Scene.prototype.getMeshTransforms.call(scene);
        const plainTransforms: Record<string, number[]> = {};
        for (const [k, v] of transformsMap.entries()) {
          plainTransforms[k] = Array.from(v);
        }
        post({
          type: '3D_UPDATE_TRANSFORMS',
          containerId: this.containerId,
          transforms: plainTransforms,
        });
      }
      return;
    }

    let viewer = this.boundViewer;
    if (
      !viewer &&
      this.domElement?.parentElement &&
      (this.domElement.parentElement as any).threeLiveViewer
    ) {
      viewer = (this.domElement.parentElement as any).threeLiveViewer;
      this.boundViewer = viewer;
    }
    if (!viewer && typeof window !== 'undefined') {
      viewer = (window as any).__three_live_active_viewer__;
      this.boundViewer = viewer;
    }
    if (viewer && typeof viewer.loadModel === 'function') {
      if (!viewer._hasThreeLiveModelLoaded) {
        const c3d =
          typeof (scene as any).toCanvas3D === 'function'
            ? (scene as Scene).toCanvas3D()
            : (SceneQuotaValidator.validate(scene),
              exportSceneToCanvas3D(scene as any));
        viewer.loadModel(c3d);
        viewer._hasThreeLiveModelLoaded = true;
      } else if (typeof viewer.updateMeshTransforms === 'function') {
        const transforms =
          typeof (scene as any).getMeshTransforms === 'function'
            ? (scene as Scene).getMeshTransforms()
            : Scene.prototype.getMeshTransforms.call(scene);
        viewer.updateMeshTransforms(transforms);
      }
    }
  }
}

function readClockTimeMs(): number {
  if (
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as any).__three_live_sim_time_ms__ === 'number'
  ) {
    return (globalThis as any).__three_live_sim_time_ms__;
  }
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export class Clock {
  public autoStart: boolean;
  public startTime: number = 0;
  public oldTime: number = 0;
  public elapsedTime: number = 0;
  public running: boolean = false;

  constructor(autoStart: boolean = true) {
    this.autoStart = autoStart;
    if (autoStart) this.start();
  }

  public start(): void {
    this.startTime = readClockTimeMs();
    this.oldTime = this.startTime;
    this.elapsedTime = 0;
    this.running = true;
  }

  public stop(): void {
    this.getElapsedTime();
    this.running = false;
    this.autoStart = false;
  }

  public getElapsedTime(): number {
    this.getDelta();
    return this.elapsedTime;
  }

  public getDelta(): number {
    let diff = 0;
    if (this.autoStart && !this.running) this.start();
    if (this.running) {
      const newTime = readClockTimeMs();
      diff = (newTime - this.oldTime) / 1000;
      this.oldTime = newTime;
      this.elapsedTime += diff;
    }
    return diff;
  }
}

export interface ScriptExecutionCallbacks {
  onModelReady: (glbBuffer: ArrayBuffer | GLBData) => void;
  onUpdateTransforms?: (transforms: any) => void;
  onError?: (err: Error) => void;
  onToast?: (message: string) => void;
}

export interface ScriptExecutionHandle {
  terminate: () => void;
}

/**
 * Mandatory sandbox mode for procedural script execution.
 *
 * - `'worker'` (default): the script runs in a dedicated Web Worker with
 *   network, storage and thread-spawning capabilities revoked across the
 *   prototype chain.
 * - `'iframe'`: the script runs in a dedicated Web Worker inside an
 *   opaque-origin `<iframe sandbox="allow-scripts">` (`three-live-sandbox.html`)
 *   with a strict `connect-src 'none'` Content Security Policy.
 */
export type SandboxMode = 'worker' | 'iframe';

/** Options controlling procedural script execution security policy. */
/** Decoded AI texture pack entries (content key → seamless RGBA8 albedo). */
export type SandboxTexturePack = Readonly<
  Record<string, {readonly size: number; readonly rgba: Uint8Array}>
>;

export interface ScriptExecutionOptions {
  readonly allowClientScripts?: boolean;
  /** AI textures for `userData.xr.material.prompt` (B5). */
  readonly texturePack?: SandboxTexturePack | null;
  /**
   * A-la-carte domain kits (`mechanical`, `architecture`, `industrial`,
   * `science`, `electronics`, or `all`) to load inside the sandbox before the
   * scene script runs. Mirrors the `kits` attribute.
   */
  readonly kits?: readonly string[];
}

export interface ScriptRunner {
  execute(
    script: string,
    sandbox: SandboxMode | string,
    callbacks: ScriptExecutionCallbacks,
    options?: ScriptExecutionOptions,
  ): Promise<ScriptExecutionHandle | void>;
  executeUrl?(
    scriptUrl: string,
    sandbox: SandboxMode | string,
    callbacks: ScriptExecutionCallbacks,
    options?: ScriptExecutionOptions,
  ): Promise<ScriptExecutionHandle | void>;
}

// -------------------------------------------------------------------------
// 7a. Sandbox engine URL resolution & Trusted Types support
// -------------------------------------------------------------------------

/**
 * URL of a Three-Live IIFE bundle (e.g. `three-live.min.js`) that the worker
 * sandbox loads to obtain the `THREE` namespace.
 *
 * Auto-detected when the library is loaded via a classic `<script src="...">`
 * tag. Bundler users must set it explicitly, the same way Monaco, PDF.js and
 * Tesseract.js require their worker asset to be pointed at.
 *
 * Backed by the shared registry so `ThreeLiveElement.sandboxEngineSrc` and this
 * module agree even when they end up in different bundles.
 */

/** Captured at module-evaluation time; `document.currentScript` is only valid then. */
const autoDetectedEngineSrc: string | null = (() => {
  try {
    if (typeof document === 'undefined') return null;
    // Narrow SVGScriptElement | HTMLScriptElement union to HTMLScriptElement
    // to read the standard `src` property.
    const current = document.currentScript as HTMLScriptElement | null;
    if (current?.src) return current.src;
    if (
      current?.textContent &&
      typeof Blob !== 'undefined' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      return URL.createObjectURL(
        new Blob([current.textContent], {type: 'text/javascript'}),
      );
    }
    return null;
  } catch {
    return null;
  }
})();

/** Options for validating a candidate sandbox engine URL. */
export interface SandboxEngineUrlValidationOptions {
  readonly requireSameOrigin?: boolean;
}

function getBaseHref(): string {
  if (typeof document !== 'undefined' && document.baseURI) {
    return document.baseURI;
  }
  if (typeof location !== 'undefined' && location.href) {
    return location.href;
  }
  return 'https://localhost/';
}

/**
 * Validates that a candidate worker/engine script URL uses a safe protocol
 * (`https:`, `http:`, or `blob:`) and, when `options.requireSameOrigin` is set,
 * matches the host document's origin.
 */
export function isAllowedSandboxEngineUrl(
  rawUrl: string,
  options?: SandboxEngineUrlValidationOptions,
): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed, getBaseHref());
    if (
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'blob:'
    ) {
      return false;
    }
    if (
      options?.requireSameOrigin &&
      parsed.protocol !== 'blob:' &&
      typeof location !== 'undefined' &&
      location.origin &&
      location.origin !== 'null'
    ) {
      if (parsed.origin !== location.origin) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

interface TrustedScriptURLLike {
  toString(): string;
}

interface TrustedTypePolicyLike {
  createScriptURL(input: string): TrustedScriptURLLike;
}

interface TrustedTypePolicyFactoryLike {
  createPolicy(
    policyName: string,
    policyOptions: {createScriptURL: (input: string) => string},
  ): TrustedTypePolicyLike;
}

let cachedTrustedTypesFactory: TrustedTypePolicyFactoryLike | undefined;
let cachedWorkerTrustedTypesPolicy: TrustedTypePolicyLike | null | undefined;

/**
 * Wraps a validated Worker or engine script URL in a `TrustedScriptURL` when
 * the host environment enforces `require-trusted-types-for 'script'`.
 */
export function toTrustedWorkerScriptURL(
  url: string,
): string | TrustedScriptURLLike {
  if (!isAllowedSandboxEngineUrl(url)) {
    throw new Error(
      `SecurityError: Refusing to create TrustedScriptURL for disallowed URL "${url}".`,
    );
  }
  // Access the ambient browser Trusted Types API, which is not present on
  // standard ES2020 globalThis typings.
  const globalWithTrustedTypes = globalThis as {
    trustedTypes?: TrustedTypePolicyFactoryLike;
  };
  const factory = globalWithTrustedTypes.trustedTypes;
  if (!factory || typeof factory.createPolicy !== 'function') {
    return url;
  }
  if (
    cachedWorkerTrustedTypesPolicy === undefined ||
    cachedTrustedTypesFactory !== factory
  ) {
    cachedTrustedTypesFactory = factory;
    try {
      cachedWorkerTrustedTypesPolicy = factory.createPolicy(
        'three-live#worker',
        {
          createScriptURL: (input: string) => {
            if (!isAllowedSandboxEngineUrl(input)) {
              throw new TypeError(
                `SecurityError: Disallowed Three-Live worker script URL "${input}".`,
              );
            }
            return input;
          },
        },
      );
    } catch {
      cachedWorkerTrustedTypesPolicy = null;
    }
  }
  return cachedWorkerTrustedTypesPolicy
    ? cachedWorkerTrustedTypesPolicy.createScriptURL(url)
    : url;
}

/**
 * Overrides the bundle URL used by the worker sandbox. Pass `null` to fall back
 * to auto-detection.
 */
export function setSandboxEngineSrc(src: string | null): void {
  getSharedRegistry().sandboxEngineSrc = src;
}

/**
 * Sets or clears the self-contained JavaScript source of the Three-Live IIFE
 * bundle prepended directly into sandbox workers so they do not require network
 * `importScripts` calls on opaque-origin hosts.
 */
export function setSandboxEngineSource(source: string | null): void {
  getSharedRegistry().sandboxEngineSource = source;
}

/** Returns the inline bundle source for the worker sandbox, or `null`. */
export function getSandboxEngineSource(): string | null {
  return getSharedRegistry().sandboxEngineSource ?? null;
}

/** Returns the bundle URL the worker sandbox would use, or `null`. */
export function getSandboxEngineSrc(): string | null {
  const configured = getSharedRegistry().sandboxEngineSrc;
  if (configured) return configured;
  if (autoDetectedEngineSrc) return autoDetectedEngineSrc;
  try {
    if (typeof document === 'undefined') return null;
    const baseHref = getBaseHref();
    const scripts = Array.from(
      document.querySelectorAll<HTMLScriptElement>('script[src]'),
    );
    for (const scriptElement of scripts) {
      const src = scriptElement.src;
      if (!src) continue;
      const pathname = new URL(src, baseHref).pathname;
      if (
        /(?:^|\/)(?:three|xr)-live[^/]*\.js$/.test(pathname) &&
        isAllowedSandboxEngineUrl(src, {requireSameOrigin: true})
      ) {
        return src;
      }
    }
  } catch {
    // Fall through to the fail-closed path below.
  }
  return null;
}

function resolveAllowedUrl(url: string, label: string): string {
  if (!isAllowedSandboxEngineUrl(url)) {
    throw new Error(
      `SecurityError: Disallowed ${label} URL "${url}" (http:, https:, or blob: required).`,
    );
  }
  return new URL(url, getBaseHref()).href;
}

function resolveSandboxEngineSrc(): string {
  const src = getSandboxEngineSrc();
  if (!src) {
    if (getSandboxEngineSource()) {
      return 'inline:three-live-bundle';
    }
    throw new Error(
      'SecurityError: Could not locate Three-Live bundle URL for worker sandbox; set ThreeLiveElement.sandboxEngineSrc explicitly.',
    );
  }
  return resolveAllowedUrl(src, 'sandbox engine');
}

/** Domain kits loadable inside the sandbox via the `kits` attribute. */
const SANDBOX_KIT_NAMES: readonly string[] = [
  'mechanical',
  'architecture',
  'industrial',
  'science',
  'electronics',
  'interior',
];

/**
 * Normalizes a `kits` attribute value (comma- or space-separated) or list into
 * unique lowercase kit names. `all` subsumes every individual kit. Unknown
 * names are kept so the sandbox can reject them with a clear error.
 */
export function parseSandboxKits(
  raw: string | readonly string[] | null | undefined,
): string[] {
  const out: string[] = [];
  for (const part of typeof raw === 'string' ? raw.split(/[\s,]+/) : raw || []) {
    const name = String(part).trim().toLowerCase();
    if (name && out.indexOf(name) < 0) out.push(name);
  }
  return out.indexOf('all') < 0
    ? out
    : ['all', ...out.filter((n) => n !== 'all' && SANDBOX_KIT_NAMES.indexOf(n) < 0)];
}

/**
 * Overrides the IIFE bundle URL for one domain kit (`architecture`, ..., or
 * `all`). Pass `null` to fall back to deriving it next to the engine bundle.
 */
export function setSandboxKitSrc(name: string, src: string | null): void {
  const reg = getSharedRegistry();
  const next = {...reg.sandboxKitSrcs};
  const key = name.trim().toLowerCase();
  if (src) next[key] = src;
  else delete next[key];
  reg.sandboxKitSrcs = next;
}

/** Returns the bundle URL the sandbox would load for kit `name`, or `null`. */
export function getSandboxKitSrc(name: string): string | null {
  const key = name.trim().toLowerCase();
  if (key !== 'all' && SANDBOX_KIT_NAMES.indexOf(key) < 0) return null;
  const configured = getSharedRegistry().sandboxKitSrcs?.[key];
  if (configured) return configured;
  const engineSrc = getSandboxEngineSrc();
  if (!engineSrc || !isAllowedSandboxEngineUrl(engineSrc)) return null;
  const engineUrl = new URL(engineSrc, getBaseHref());
  if (engineUrl.protocol === 'blob:') return null;
  return new URL(
    key === 'all' ? 'three-live-kits.min.js' : `three-live-kit-${key}.min.js`,
    engineUrl,
  ).href;
}

/**
 * Resolves requested kit names to allowlisted bundle URLs. Kits whose
 * namespaces the host page already installed are skipped, because their
 * self-contained installers are serialized into the worker anyway.
 */
function resolveSandboxKitSrcs(kits: readonly string[] | undefined): string[] {
  const hostNs = getSharedRegistry().authorNamespace || {};
  const srcs: string[] = [];
  for (const name of parseSandboxKits(kits)) {
    const isAll = name === 'all';
    if (!isAll && SANDBOX_KIT_NAMES.indexOf(name) < 0) {
      throw new Error(`SecurityError: Unknown domain kit "${name}".`);
    }
    // `architecture` -> `Architecture`, the namespace the kit installs.
    if (
      (isAll ? SANDBOX_KIT_NAMES : [name]).every(
        (n) => hostNs[n[0].toUpperCase() + n.slice(1)],
      )
    ) {
      continue;
    }
    const src = getSandboxKitSrc(name);
    if (!src) {
      throw new Error(
        `SecurityError: Could not locate domain kit "${name}"; call setSandboxKitSrc() explicitly.`,
      );
    }
    srcs.push(resolveAllowedUrl(src, 'domain kit'));
  }
  return srcs;
}

export function setSandboxIframeSrc(src: string | null): void {
  getSharedRegistry().sandboxIframeSrc = src;
}

export function getSandboxIframeSrc(): string | null {
  const configured = getSharedRegistry().sandboxIframeSrc;
  if (configured) return configured;
  const engineSrc = getSandboxEngineSrc();
  if (!engineSrc || !isAllowedSandboxEngineUrl(engineSrc)) return null;
  const engineUrl = new URL(engineSrc, getBaseHref());
  if (engineUrl.protocol === 'blob:') return null;
  return new URL('three-live-sandbox.html', engineUrl).href;
}

function resolveSandboxIframeSrc(): string {
  const src = getSandboxIframeSrc();
  if (!src) {
    throw new Error(
      'SecurityError: Could not locate three-live-sandbox.html; set ThreeLiveElement.sandboxIframeSrc explicitly.',
    );
  }
  return resolveAllowedUrl(src, 'sandbox iframe');
}

export function setAllowClientScripts(allow: boolean): void {
  getSharedRegistry().allowClientScripts = allow;
}

export function getAllowClientScripts(): boolean {
  return Boolean(getSharedRegistry().allowClientScripts);
}

function resolveSandboxScriptUrl(scriptUrl: string): string {
  return resolveAllowedUrl(scriptUrl, 'procedural scene script');
}

const REVOKED_WORKER_GLOBALS: readonly string[] =
  'fetch XMLHttpRequest WebSocket WebSocketStream WebTransport EventSource importScripts Request Response Headers navigator WorkerNavigator WorkerLocation RTCPeerConnection RTCDataChannel FontFace FontFaceSet fonts PerformanceObserver ReportingObserver indexedDB IDBFactory caches CacheStorage Cache cookieStore StorageManager FileSystemHandle Worker SharedWorker ServiceWorker ServiceWorkerContainer ServiceWorkerRegistration registration clients BroadcastChannel MessageChannel MessagePort createImageBitmap OffscreenCanvas WebAssembly WorkerGlobalScope DedicatedWorkerGlobalScope trustedTypes TrustedTypePolicyFactory SharedArrayBuffer Atomics'.split(
    ' ',
  );

/** Options controlling the execution capabilities of a generated sandbox worker. */
export interface SandboxWorkerSourceOptions {
  readonly allowClientScripts?: boolean;
  readonly allowedScriptUrl?: string | null;
  readonly inlineEngineSource?: string | null;
  /** Allowlisted domain kit bundle URLs imported right after the engine. */
  readonly kitSrcs?: readonly string[] | null;
}

/** Values baked into a generated sandbox worker. */
interface SandboxWorkerConfig {
  readonly nonce: string;
  readonly engineSrc: string;
  readonly allowedScriptUrl: string | null;
  readonly allowClientScripts: boolean;
  readonly revoked: readonly string[];
  readonly inlineEngine?: boolean;
  readonly kitSrcs?: readonly string[];
}

/**
 * The sandbox worker's entry point.
 *
 * This function is never called in the host realm. `buildSandboxWorkerSource`
 * serializes it with `Function.prototype.toString` and the worker evaluates it,
 * so it must stay self-contained: it may only use its `cfg` argument and worker
 * globals, never anything from this module's scope. Keeping it as real code
 * (rather than a template string) lets esbuild minify it.
 */
function sandboxWorkerMain(
  cfg: SandboxWorkerConfig,
  extInstallers?: Array<(threeNs: unknown, reg: unknown) => void>,
  makeDeflater?: typeof makePngDeflater,
) {
  // The worker global is a WorkerGlobalScope whose members are revoked and
  // patched dynamically below, so it is deliberately untyped here.
  // tslint:disable-next-line:no-any
  const scope: any = self;
  const NONCE = cfg.nonce;
  const ENGINE_SRC = cfg.engineSrc;
  const ALLOWED_SCRIPT_URL = cfg.allowedScriptUrl;
  const ALLOW_CLIENT_SCRIPTS = cfg.allowClientScripts;
  const REVOKED = cfg.revoked;
  const KIT_SRCS: readonly string[] = cfg.kitSrcs || [];

  // Capture the channel back to the host before the author script can see it,
  // so it cannot forge a 3D_MODEL_READY message.
  const rawPost = scope.postMessage.bind(scope);
  // Texture PNGs leave the synchronous exporters stored (uncompressed); they
  // are DEFLATEd asynchronously before the GLB is posted. Later messages queue
  // behind that so the host still sees the model before DONE.
  let deflater: PngDeflater | null = null;
  try {
    deflater = makeDeflater ? makeDeflater(scope.CompressionStream) : null;
  } catch {}
  let queue: Promise<unknown> | null = null;
  // tslint:disable-next-line:no-any
  function post(msg: any, transfer?: Transferable[]) {
    const send = () =>
      transfer && transfer.length ? rawPost(msg, transfer) : rawPost(msg);
    if (queue) queue = queue.then(send, send);
    else send();
  }

  function fail(message: unknown) {
    post({type: 'ERROR', nonce: NONCE, message: String(message)});
  }

  // Capture importScripts in a private closure before scrubbing it from self
  // and WorkerGlobalScope.prototype, so Use Case 2 (server-generated scriptUrl)
  // can load the allowlisted script URL without exposing importScripts to the
  // scene script or requiring 'unsafe-eval'.
  let nativeImportScripts =
    typeof scope.importScripts === 'function'
      ? scope.importScripts.bind(scope)
      : null;
  let sceneScriptUrlToLoad: unknown = ALLOWED_SCRIPT_URL;
  // tslint:disable-next-line:no-any
  let createClientScript: any = null;
  let kitUrlsToLoad: unknown[] = KIT_SRCS.slice();

  try {
    let scriptUrlToLoad: unknown = ENGINE_SRC;
    if (
      typeof scope.trustedTypes !== 'undefined' &&
      scope.trustedTypes &&
      typeof scope.trustedTypes.createPolicy === 'function'
    ) {
      try {
        // tslint:disable-next-line:no-any
        const policyRules: any = {
          createScriptURL: function (u: string) {
            if (
              u !== ENGINE_SRC &&
              (!ALLOWED_SCRIPT_URL || u !== ALLOWED_SCRIPT_URL) &&
              KIT_SRCS.indexOf(u) === -1
            ) {
              throw new TypeError('Disallowed worker importScripts URL');
            }
            return u;
          },
        };
        if (ALLOW_CLIENT_SCRIPTS) {
          policyRules.createScript = function (s: string) {
            return String(s);
          };
        }
        const bootPolicy = scope.trustedTypes.createPolicy(
          'three-live#worker-boot',
          policyRules,
        );
        if (!cfg.inlineEngine) {
          scriptUrlToLoad = bootPolicy.createScriptURL(ENGINE_SRC);
        }
        if (ALLOWED_SCRIPT_URL) {
          sceneScriptUrlToLoad = bootPolicy.createScriptURL(ALLOWED_SCRIPT_URL);
        }
        kitUrlsToLoad = KIT_SRCS.map((u) => bootPolicy.createScriptURL(u));
        if (
          ALLOW_CLIENT_SCRIPTS &&
          typeof bootPolicy.createScript === 'function'
        ) {
          createClientScript = bootPolicy.createScript.bind(bootPolicy);
        }
      } catch (trustedTypesError) {
        // Fall back to raw URLs if a restrictive policy list blocks creation.
      }
    }
    if (!cfg.inlineEngine) {
      nativeImportScripts(scriptUrlToLoad);
    }
  } catch (err) {
    fail(
      'Sandbox failed to load "' +
        ENGINE_SRC +
        '" (must be an IIFE bundle like three-live.min.js): ' +
        ((err && (err as any).message) || err),
    );
    return;
  }

  const THREE = scope.THREE;
  if (!THREE || typeof THREE.Scene !== 'function') {
    fail(
      'Sandbox "' +
        ENGINE_SRC +
        '" did not install THREE; point sandboxEngineSrc at three-live.min.js.',
    );
    return;
  }

  // A-la-carte domain kits (`kits="architecture"`) register on the shared
  // registry the engine just created, before ambient authority is revoked.
  for (let k = 0; k < kitUrlsToLoad.length; k++) {
    try {
      if (!nativeImportScripts) throw new Error('importScripts unavailable');
      nativeImportScripts(kitUrlsToLoad[k]);
    } catch (kitErr) {
      fail(
        'Sandbox failed to load domain kit "' +
          KIT_SRCS[k] +
          '": ' +
          ((kitErr && (kitErr as any).message) || kitErr),
      );
      return;
    }
  }

  if (Array.isArray(extInstallers)) {
    const reg = scope.__THREE_LIVE_REGISTRY__;
    for (let i = 0; i < extInstallers.length; i++) {
      if (typeof extInstallers[i] === 'function') {
        try {
          extInstallers[i](THREE, reg);
        } catch (extErr) {}
      }
    }
  }

  // Revoke ambient authority on self AND every prototype along the worker's
  // prototype chain (DedicatedWorkerGlobalScope.prototype -> WorkerGlobalScope.prototype)
  // so scripts cannot bypass self.fetch = undefined via
  // Object.getPrototypeOf(self).fetch.call(self, ...).
  function lockProto(key: string, val: unknown, ownOnly?: boolean) {
    let p = scope;
    while (p && p !== Object.prototype) {
      if (!ownOnly && p !== scope) {
        try {
          delete p[key];
        } catch {}
      }
      if (
        !ownOnly ||
        p === scope ||
        Object.prototype.hasOwnProperty.call(p, key)
      ) {
        try {
          Object.defineProperty(
            p,
            key,
            ownOnly
              ? {value: val, writable: false, configurable: false}
              : {
                  value: val,
                  writable: false,
                  configurable: false,
                  enumerable: false,
                },
          );
        } catch {}
      }
      try {
        p = Object.getPrototypeOf(p);
      } catch {
        break;
      }
    }
  }

  for (let i = 0; i < REVOKED.length; i++) {
    lockProto(REVOKED[i], undefined);
  }

  // Coarsen self.performance to millisecond resolution and strip resource-timing
  // methods while keeping performance.now() functional for THREE.Clock.
  lockProto(
    'performance',
    Object.freeze({
      now: function () {
        return Date.now();
      },
    }),
  );

  // The sandboxed WebGLRenderer legitimately posts scene updates via
  // self.postMessage, so this cannot simply throw. Instead, allowlist the two
  // scene message types and stamp the nonce on self AND across the prototype chain.
  const SCENE_MESSAGE_TYPES = ['3D_MODEL_READY', '3D_UPDATE_TRANSFORMS'];
  let sentModel = false;

  // tslint:disable-next-line:no-any
  function emit(msg: any, transfer?: Transferable[]) {
    if (msg.type === '3D_MODEL_READY') {
      if (sentModel) return;
      sentModel = true;
    }
    msg.nonce = NONCE;
    if (
      msg.type === '3D_MODEL_READY' &&
      deflater &&
      msg.glbBuffer instanceof ArrayBuffer
    ) {
      const original = msg.glbBuffer as ArrayBuffer;
      const prior = queue || Promise.resolve();
      queue = prior
        .then(() => deflater!.glb(new Uint8Array(original)))
        .then(
          (out: Uint8Array) => {
            if (out.buffer !== original) {
              msg.glbBuffer =
                out.byteOffset === 0 && out.byteLength === out.buffer.byteLength
                  ? out.buffer
                  : out.slice().buffer;
            }
            rawPost(msg, [msg.glbBuffer]);
          },
          () => rawPost(msg, [original]),
        );
      return;
    }
    if (transfer && transfer.length) post(msg, transfer);
    else post(msg);
  }

  // tslint:disable-next-line:no-any
  const guardedPostMessage = function (msg: any, transfer?: Transferable[]) {
    if (!msg || SCENE_MESSAGE_TYPES.indexOf(msg.type) === -1) {
      throw new Error(
        'Sandboxed scripts may only post Three-Live scene messages (' +
          SCENE_MESSAGE_TYPES.join(', ') +
          ').',
      );
    }
    emit(msg, transfer);
  };

  lockProto('postMessage', guardedPostMessage, true);

  let started = false;

  // tslint:disable-next-line:no-any
  scope.onmessage = function (e: any) {
    const data = e && e.data;
    if (!data || data.nonce !== NONCE) return;
    if (data.type !== 'EXECUTE' && data.type !== 'EXECUTE_URL') return;
    if (started) return;
    started = true;

    // AI texture pack (B5): plain data read by the procedural plugin. Keep
    // only well-formed entries; scripts may read it but gain nothing.
    const tp = data.texturePack;
    if (tp && typeof tp === 'object') {
      const clean = Object.create(null);
      let count = 0;
      for (const k of Object.keys(tp)) {
        const e = tp[k];
        const sz = e && e.size;
        if (
          count < 64 &&
          /^[0-9a-f]{16}$/.test(k) &&
          (sz === 256 || sz === 512 || sz === 1024) &&
          e.rgba instanceof Uint8Array &&
          e.rgba.length === sz * sz * 4
        ) {
          clean[k] = Object.freeze({size: sz, rgba: e.rgba});
          count++;
        }
      }
      scope.__three_live_texture_pack__ = Object.freeze(clean);
    }

    try {
      let scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
      const renderer = new THREE.WebGLRenderer({isSandboxed: true});

      if (data.type === 'EXECUTE_URL') {
        if (
          !ALLOWED_SCRIPT_URL ||
          data.scriptUrl !== ALLOWED_SCRIPT_URL ||
          typeof nativeImportScripts !== 'function'
        ) {
          fail(
            'SecurityError: Refusing to execute unapproved script URL inside sandbox worker.',
          );
          return;
        }
        const urlToImport = sceneScriptUrlToLoad || ALLOWED_SCRIPT_URL;
        const runImport = nativeImportScripts;
        nativeImportScripts = null;
        sceneScriptUrlToLoad = null;
        scope.THREE = THREE;
        scope.scene = scene;
        scope.camera = camera;
        scope.renderer = renderer;
        runImport(urlToImport);
        if (typeof scope.__THREE_LIVE_SCENE__ === 'function') {
          const cbRet = scope.__THREE_LIVE_SCENE__(
            THREE,
            scene,
            camera,
            renderer,
          );
          if (cbRet && typeof cbRet.toGLB === 'function') {
            scene = cbRet;
          }
        } else if (scope.scene && typeof scope.scene.toGLB === 'function') {
          scene = scope.scene;
        }
      } else {
        if (!ALLOW_CLIENT_SCRIPTS) {
          fail(
            'SecurityError: Client-modified script compilation (Use Case 1) is disabled in this sandbox worker.',
          );
          return;
        }
        const runClientFn = createClientScript
          ? (0, eval)(
              createClientScript(
                '(function (THREE, scene, camera, renderer) {\n' +
                  'return (function () {\n' +
                  data.script +
                  '\n;\nreturn typeof scene === "object" && scene ? scene : undefined;\n})();\n})',
              ),
            )
          : new Function(
              'THREE',
              'scene',
              'camera',
              'renderer',
              'return (function () {\n' +
                data.script +
                '\n;\nreturn typeof scene === "object" && scene ? scene : undefined;\n})();',
            );
        createClientScript = null;
        const ret = runClientFn(THREE, scene, camera, renderer);
        if (ret && typeof ret.toGLB === 'function') {
          scene = ret;
        }
      }

      // Scripts that never call renderer.render() still get serialized.
      if (!sentModel) {
        if (THREE.SceneQuotaValidator) {
          THREE.SceneQuotaValidator.validate(scene);
        }
        const glbBytes = scene.toGLB();
        const glbBuffer =
          glbBytes instanceof ArrayBuffer
            ? glbBytes
            : glbBytes.buffer.slice(
                glbBytes.byteOffset,
                glbBytes.byteOffset + glbBytes.byteLength,
              );
        emit(
          {
            type: '3D_MODEL_READY',
            glbBuffer: glbBuffer,
          },
          [glbBuffer],
        );
      }
      post({type: 'DONE', nonce: NONCE});
    } catch (err) {
      // tslint:disable-next-line:no-any
      fail((err && (err as any).message) || err);
    }
  };

  post({type: 'READY', nonce: NONCE});
}

/**
 * Builds the body of the sandbox worker.
 *
 * Exported so tests can execute it against a stub worker global: the result is
 * a plain string evaluated in another realm, so the compiler offers no
 * protection across that boundary.
 */
export function buildSandboxWorkerSource(
  engineSrc: string,
  nonce: string,
  options?: SandboxWorkerSourceOptions,
): string {
  const allowedScriptUrl = options?.allowedScriptUrl ?? null;
  const allowClientScripts =
    options?.allowClientScripts ?? allowedScriptUrl === null;
  const inlineSource = options?.inlineEngineSource ?? null;
  const hasInlineEngine =
    typeof inlineSource === 'string' && inlineSource.length > 0;
  const kitSrcs = options?.kitSrcs ?? [];
  const cfg: SandboxWorkerConfig = {
    nonce,
    engineSrc,
    allowedScriptUrl,
    allowClientScripts,
    revoked: REVOKED_WORKER_GLOBALS,
    ...(hasInlineEngine ? {inlineEngine: true} : {}),
    ...(kitSrcs.length > 0 ? {kitSrcs: [...kitSrcs]} : {}),
  };
  const installerExprs = (getSharedRegistry().workerExtensionInstallers ?? [])
    .map((fn) => `(${fn.toString()})`)
    .join(',');
  const prefix = hasInlineEngine ? `${inlineSource}\n` : '';
  // The 'use strict' prologue applies to the whole worker script; a directive
  // inside the function could be stripped when the bundle is itself strict.
  return `'use strict';${prefix}(${sandboxWorkerMain.toString()})(${JSON.stringify(cfg)},[${installerExprs}],(${makePngDeflater.toString()}));`;
}

/** Reports a sandbox job that hit SECURITY_3D_SANDBOX_TIMEOUT_MS. */
function reportSandboxTimeout(callbacks: ScriptExecutionCallbacks): void {
  callbacks.onError?.(
    new Error(
      'SecurityError: Sandboxed script exceeded ' +
        `SECURITY_3D_SANDBOX_TIMEOUT_MS (${SECURITY_3D_SANDBOX_TIMEOUT_MS} ms) ` +
        'and was terminated.',
    ),
  );
  callbacks.onToast?.('Security Error: script timed out and was stopped.');
}

/** Number of sandbox workers currently alive, capped by MAX_CONCURRENT_TASKS. */
let liveSandboxWorkers = 0;

function newSandboxNonce(): string {
  try {
    const randomBuffer = new Uint32Array(4);
    // Access Web Crypto API on globalThis across browser and worker runtimes.
    const globalWithCrypto = globalThis as {
      crypto?: {getRandomValues(arr: Uint32Array): void};
    };
    globalWithCrypto.crypto?.getRandomValues(randomBuffer);
    return Array.from(randomBuffer, (n) =>
      n.toString(16).padStart(8, '0'),
    ).join('');
  } catch {
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
  }
}

function scriptByteLength(script: string): number {
  try {
    return new TextEncoder().encode(script).length;
  } catch {
    return script.length;
  }
}

/** Validated message payload accepted from a sandboxed Web Worker (P1-6 / WEB-15). */
export type ValidatedSandboxWorkerMessage =
  | {type: 'READY'}
  | {type: 'DONE'}
  | {type: 'ERROR'; message: string}
  | {
      type: '3D_UPDATE_TRANSFORMS';
      transforms:
        | Array<number[] | Float32Array>
        | Record<string, number[] | Float32Array>;
    }
  | {type: '3D_MODEL_READY'; payload: ArrayBuffer};

const MAX_WORKER_ERROR_LENGTH = 1024;
const MAX_TRANSFORM_KEY_LENGTH = 256;

function isValidMatrix16(val: unknown): val is number[] | Float32Array {
  if (!Array.isArray(val) && !(val instanceof Float32Array)) {
    return false;
  }
  if (val.length !== 16) return false;
  for (let i = 0; i < 16; i++) {
    const num = val[i];
    if (typeof num !== 'number' || !Number.isFinite(num)) {
      return false;
    }
  }
  return true;
}

/**
 * Validates and sanitizes a raw postMessage payload arriving from a sandboxed
 * Web Worker before handing any field to the host viewer (P1-6 / WEB-15).
 * Returns `null` if the nonce mismatches or the payload violates size/schema bounds.
 */
export function validateSandboxWorkerMessage(
  raw: unknown,
  expectedNonce: string,
): ValidatedSandboxWorkerMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  // Safe cast: `raw` is verified to be a non-null object above.
  const record = raw as Record<string, unknown>;
  if (record['nonce'] !== expectedNonce) return null;
  const type = record['type'];
  switch (type) {
    case 'READY':
      return {type: 'READY'};
    case 'DONE':
      return {type: 'DONE'};
    case 'ERROR': {
      const rawMessage =
        typeof record['message'] === 'string'
          ? record['message']
          : String(record['message'] ?? 'Unknown worker error');
      const cleaned = rawMessage
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
        .slice(0, MAX_WORKER_ERROR_LENGTH);
      return {type: 'ERROR', message: cleaned};
    }
    case '3D_UPDATE_TRANSFORMS': {
      const transforms = record['transforms'];
      if (Array.isArray(transforms)) {
        if (transforms.length > SECURITY_3D_MAX_MESHES) {
          return null;
        }
        for (const item of transforms) {
          if (!isValidMatrix16(item)) return null;
        }
        // Safe cast: every element of `transforms` passed `isValidMatrix16`.
        return {
          type: '3D_UPDATE_TRANSFORMS',
          transforms: transforms as Array<number[] | Float32Array>,
        };
      }
      if (transforms && typeof transforms === 'object') {
        const keys = Object.keys(transforms);
        if (keys.length > SECURITY_3D_MAX_MESHES) {
          return null;
        }
        const safeMap = Object.create(null) as Record<
          string,
          number[] | Float32Array
        >;
        // Safe cast: `transforms` is verified to be a non-null object above.
        const transformRecord = transforms as Record<string, unknown>;
        for (const key of keys) {
          if (
            key.length > MAX_TRANSFORM_KEY_LENGTH ||
            key === '__proto__' ||
            key === 'constructor' ||
            key === 'prototype'
          ) {
            return null;
          }
          const mat = transformRecord[key];
          if (!isValidMatrix16(mat)) return null;
          safeMap[key] = mat;
        }
        return {
          type: '3D_UPDATE_TRANSFORMS',
          transforms: safeMap,
        };
      }
      return null;
    }
    case '3D_MODEL_READY': {
      const glbBuffer = record['glbBuffer'];
      if (
        !(glbBuffer instanceof ArrayBuffer) ||
        glbBuffer.byteLength > SECURITY_3D_MAX_HEAP_BYTES
      ) {
        return null;
      }
      return {type: '3D_MODEL_READY', payload: glbBuffer};
    }
    default:
      return null;
  }
}

function assertScriptWithinBudget(script: string): void {
  const bytes = scriptByteLength(script);
  if (bytes > SECURITY_3D_MAX_SCRIPT_BYTES) {
    throw new Error(
      `SecurityError: Script length (${bytes} bytes) exceeds ` +
        `SECURITY_3D_MAX_SCRIPT_BYTES (${SECURITY_3D_MAX_SCRIPT_BYTES}).`,
    );
  }
}

interface SandboxDispatchState {
  modelDispatched: boolean;
}

function dispatchValidatedSandboxMessage(
  validated: ValidatedSandboxWorkerMessage,
  callbacks: ScriptExecutionCallbacks,
  shutdown: () => void,
  state: SandboxDispatchState,
): void {
  switch (validated.type) {
    case 'READY':
      return;
    case '3D_UPDATE_TRANSFORMS':
      callbacks.onUpdateTransforms?.(validated.transforms);
      return;
    case '3D_MODEL_READY':
      if (state.modelDispatched) return;
      state.modelDispatched = true;
      callbacks.onModelReady(validated.payload);
      return;
    case 'DONE':
      // The script has finished and flushed every frame it is going to
      // send, so the sandbox can be retired.
      shutdown();
      return;
    case 'ERROR':
      shutdown();
      callbacks.onError?.(
        new Error(`Worker script error: ${validated.message}`),
      );
      return;
    default: {
      const exhaustiveCheck: never = validated;
      return exhaustiveCheck;
    }
  }
}

type SandboxExecutionJob = (
  | {readonly kind: 'script'; readonly script: string}
  | {readonly kind: 'url'; readonly scriptUrl: string}
) & {
  readonly texturePack?: SandboxTexturePack | null;
  readonly kits?: readonly string[];
};

function executeInSandboxIframe(
  job: SandboxExecutionJob,
  engineSrc: string,
  iframeSrc: string,
  callbacks: ScriptExecutionCallbacks,
  kitSrcs: readonly string[] = [],
): ScriptExecutionHandle {
  const nonce = newSandboxNonce();
  const inlineEngineSource = getSandboxEngineSource();
  const workerSource = buildSandboxWorkerSource(
    engineSrc,
    nonce,
    job.kind === 'url'
      ? {
          allowClientScripts: false,
          allowedScriptUrl: job.scriptUrl,
          inlineEngineSource,
          kitSrcs,
        }
      : {
          allowClientScripts: true,
          allowedScriptUrl: null,
          inlineEngineSource,
          kitSrcs,
        },
  );
  const iframe = document.createElement('iframe');
  // Omit `allow-same-origin` so the iframe and its Worker run in a unique
  // opaque origin (`origin === "null"`) with an independent CSP.
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.tabIndex = -1;
  iframe.style.display = 'none';
  iframe.src = iframeSrc;

  liveSandboxWorkers++;
  let settled = false;
  let runMessageSent = false;
  const dispatchState: SandboxDispatchState = {modelDispatched: false};
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  const sendRunPayload = (): void => {
    if (settled || runMessageSent) return;
    const targetWindow = iframe.contentWindow;
    if (!targetWindow || typeof targetWindow.postMessage !== 'function') {
      return;
    }
    runMessageSent = true;
    targetWindow.postMessage(
      job.kind === 'url'
        ? {
            type: 'SANDBOX_RUN',
            nonce,
            workerSource,
            scriptUrl: job.scriptUrl,
            texturePack: job.texturePack ?? null,
          }
        : {
            type: 'SANDBOX_RUN',
            nonce,
            workerSource,
            script: job.script,
            texturePack: job.texturePack ?? null,
          },
      '*',
    );
  };

  let shutdown = (): void => {};

  const onWindowMessage = (event: MessageEvent): void => {
    if (settled) return;
    if (!iframe.contentWindow || event.source !== iframe.contentWindow) {
      return;
    }
    const rawData = event.data;
    if (
      rawData &&
      typeof rawData === 'object' &&
      // Safe cast: `rawData` is verified to be a non-null object above.
      (rawData as Record<string, unknown>)['type'] === 'IFRAME_READY'
    ) {
      sendRunPayload();
      return;
    }
    const validated = validateSandboxWorkerMessage(rawData, nonce);
    if (!validated) return;
    dispatchValidatedSandboxMessage(
      validated,
      callbacks,
      shutdown,
      dispatchState,
    );
  };

  shutdown = (): void => {
    if (settled) return;
    settled = true;
    if (watchdog !== undefined) clearTimeout(watchdog);
    liveSandboxWorkers = Math.max(0, liveSandboxWorkers - 1);
    if (typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('message', onWindowMessage);
    }
    if (typeof iframe.remove === 'function') {
      iframe.remove();
    } else if (iframe.parentNode) {
      iframe.parentNode.removeChild(iframe);
    }
  };

  watchdog = setTimeout(() => {
    if (settled) return;
    shutdown();
    reportSandboxTimeout(callbacks);
  }, SECURITY_3D_SANDBOX_TIMEOUT_MS);

  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('message', onWindowMessage);
  }

  iframe.onload = (): void => {
    sendRunPayload();
  };
  iframe.onerror = (): void => {
    shutdown();
    callbacks.onError?.(
      new Error(
        `Sandbox iframe failed to load "${iframeSrc}". Verify that three-live-sandbox.html is served at that URL.`,
      ),
    );
  };

  const container = document.body || document.documentElement;
  if (!container || typeof container.appendChild !== 'function') {
    shutdown();
    const error = new Error(
      'SecurityError: Cannot mount sandbox iframe because document.body is unavailable.',
    );
    callbacks.onError?.(error);
    throw error;
  }
  container.appendChild(iframe);
  return {terminate: shutdown};
}

function runSandboxedJob(
  job: SandboxExecutionJob,
  sandbox: SandboxMode | string,
  callbacks: ScriptExecutionCallbacks,
  reject: (
    message: string,
    toast?: string,
  ) => Promise<ScriptExecutionHandle | void>,
): Promise<ScriptExecutionHandle | void> {
  if (sandbox === 'worker' && typeof Worker === 'undefined') {
    return reject(
      'SecurityError: Web Workers are unavailable for sandboxed execution.',
      'Security Error: Web Workers unavailable.',
    );
  }

  if (
    sandbox === 'iframe' &&
    (typeof document === 'undefined' ||
      typeof document.createElement !== 'function')
  ) {
    return reject(
      'SecurityError: DOM unavailable for iframe sandbox execution.',
      'Security Error: DOM unavailable for iframe sandbox.',
    );
  }

  if (liveSandboxWorkers >= SECURITY_3D_MAX_CONCURRENT_TASKS) {
    return reject(
      `SecurityError: ${liveSandboxWorkers} workers running, meeting SECURITY_3D_MAX_CONCURRENT_TASKS (${SECURITY_3D_MAX_CONCURRENT_TASKS}).`,
      'Security Error: too many concurrent sandboxed scripts.',
    );
  }

  let engineSrc: string;
  try {
    engineSrc = resolveSandboxEngineSrc();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return reject(
      message,
      'Security Error: sandbox engine URL is not configured.',
    );
  }

  let kitSrcs: string[];
  try {
    kitSrcs = resolveSandboxKitSrcs(job.kits);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return reject(message, 'Security Error: domain kit could not be loaded.');
  }

  if (sandbox === 'iframe') {
    let iframeSrc: string;
    try {
      iframeSrc = resolveSandboxIframeSrc();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return reject(
        message,
        'Security Error: sandbox iframe URL is not configured.',
      );
    }
    try {
      return Promise.resolve(
        executeInSandboxIframe(job, engineSrc, iframeSrc, callbacks, kitSrcs),
      );
    } catch (error: unknown) {
      return Promise.reject(error);
    }
  }

  const nonce = newSandboxNonce();
  const inlineEngineSource = getSandboxEngineSource();
  const workerSource = buildSandboxWorkerSource(
    engineSrc,
    nonce,
    job.kind === 'url'
      ? {
          allowClientScripts: false,
          allowedScriptUrl: job.scriptUrl,
          inlineEngineSource,
          kitSrcs,
        }
      : {
          allowClientScripts: true,
          allowedScriptUrl: null,
          inlineEngineSource,
          kitSrcs,
        },
  );
  let worker: Worker;
  try {
    const blob = new Blob([workerSource], {
      type: 'application/javascript',
    });
    const workerUrl = URL.createObjectURL(blob);
    try {
      const trustedUrl = toTrustedWorkerScriptURL(workerUrl);
      // Double cast is necessary to bridge `TrustedScriptURLLike` to the
      // `Worker` constructor parameter, which browsers accept at runtime
      // under `require-trusted-types-for 'script'` even though `lib.dom.d.ts`
      // types it as `string | URL`.
      worker = new Worker(trustedUrl as unknown as string);
    } finally {
      URL.revokeObjectURL(workerUrl);
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return reject(
      'Failed to initialize Web Worker for sandboxed execution (CSP may ' +
        `block blob workers): ${message}`,
      'Security Error: Failed to start Worker sandbox.',
    );
  }

  liveSandboxWorkers++;
  let settled = false;
  const dispatchState: SandboxDispatchState = {modelDispatched: false};
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  const shutdown = (): void => {
    if (settled) return;
    settled = true;
    if (watchdog !== undefined) clearTimeout(watchdog);
    liveSandboxWorkers = Math.max(0, liveSandboxWorkers - 1);
    worker.terminate();
  };

  watchdog = setTimeout(() => {
    if (settled) return;
    shutdown();
    reportSandboxTimeout(callbacks);
  }, SECURITY_3D_SANDBOX_TIMEOUT_MS);

  worker.onmessage = (event: MessageEvent): void => {
    const validated = validateSandboxWorkerMessage(event.data, nonce);
    if (!validated) return;
    dispatchValidatedSandboxMessage(
      validated,
      callbacks,
      shutdown,
      dispatchState,
    );
  };

  worker.onerror = (event: ErrorEvent): void => {
    shutdown();
    callbacks.onError?.(new Error(`Worker execution error: ${event.message}`));
  };

  if (job.kind === 'url') {
    worker.postMessage({
      type: 'EXECUTE_URL',
      scriptUrl: job.scriptUrl,
      nonce,
      texturePack: job.texturePack ?? null,
    });
  } else {
    worker.postMessage({
      type: 'EXECUTE',
      script: job.script,
      nonce,
      texturePack: job.texturePack ?? null,
    });
  }
  return Promise.resolve({terminate: shutdown});
}

function validateRequestedSandboxMode(
  sandbox: SandboxMode | string,
  reject: (
    message: string,
    toast?: string,
  ) => Promise<ScriptExecutionHandle | void>,
): Promise<ScriptExecutionHandle | void> | null {
  if (sandbox !== 'worker' && sandbox !== 'iframe') {
    return reject(
      `SecurityError: Unsupported sandbox="${sandbox}"; require "worker" or "iframe".`,
      `Security Error: sandbox="${sandbox}" is not permitted.`,
    );
  }
  return null;
}

const makeRunnerReject =
  (callbacks: ScriptExecutionCallbacks) =>
  (message: string, toast?: string): Promise<ScriptExecutionHandle | void> => {
    const error = new Error(message);
    callbacks.onError?.(error);
    if (toast) callbacks.onToast?.(toast);
    return Promise.reject(error);
  };

/**
 * Sandboxed procedural Three.js script runner supporting both server-generated
 * script URLs (`executeUrl`) and opt-in client script strings (`execute`).
 */
export const authorScriptRunner: ScriptRunner = {
  execute(
    script: string,
    sandbox: SandboxMode | string,
    callbacks: ScriptExecutionCallbacks,
    options?: ScriptExecutionOptions,
  ): Promise<ScriptExecutionHandle | void> {
    const reject = makeRunnerReject(callbacks);

    const modeError = validateRequestedSandboxMode(sandbox, reject);
    if (modeError) return modeError;

    try {
      assertScriptWithinBudget(script);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return reject(message, 'Security Error: script exceeds the size limit.');
    }

    const clientScriptsAllowed =
      options?.allowClientScripts ?? getAllowClientScripts();
    if (!clientScriptsAllowed) {
      return reject(
        CLIENT_SCRIPTS_DISABLED_ERROR,
        CLIENT_SCRIPTS_DISABLED_TOAST,
      );
    }

    return runSandboxedJob(
      {
        kind: 'script',
        script,
        texturePack: options?.texturePack,
        kits: options?.kits,
      },
      sandbox,
      callbacks,
      reject,
    );
  },

  executeUrl(
    scriptUrl: string,
    sandbox: SandboxMode | string,
    callbacks: ScriptExecutionCallbacks,
    options?: ScriptExecutionOptions,
  ): Promise<ScriptExecutionHandle | void> {
    const reject = makeRunnerReject(callbacks);

    const modeError = validateRequestedSandboxMode(sandbox, reject);
    if (modeError) return modeError;

    let resolvedScriptUrl: string;
    try {
      resolvedScriptUrl = resolveSandboxScriptUrl(scriptUrl);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return reject(message, 'Security Error: disallowed scene script URL.');
    }

    return runSandboxedJob(
      {
        kind: 'url',
        scriptUrl: resolvedScriptUrl,
        texturePack: options?.texturePack,
        kits: options?.kits,
      },
      sandbox,
      callbacks,
      reject,
    );
  },
};


const unsupportedWarnings = new Set<string>();

export function warnUnsupported(feature: string, fallback: string): void {
  const msg = `[three-live] ${feature} is unsupported; degraded to ${fallback}.`;
  if (!unsupportedWarnings.has(msg)) {
    unsupportedWarnings.add(msg);
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn(msg);
    }
  }
}

export function getAuthorWarnings(): string[] {
  return Array.from(unsupportedWarnings);
}

export function clearAuthorWarnings(): void {
  unsupportedWarnings.clear();
  clearAuthorDiagnostics();
}

// =========================================================================
// 4. Cross-Platform Triangle Baking for Line / LineSegments / LineLoop / Points
//    and Diagnostic RectAreaLight Wrapper
// =========================================================================

const OCTA_V = [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
const OCTA_I = [
  0, 2, 4, 0, 4, 3, 0, 3, 5, 0, 5, 2, 1, 2, 5, 1, 5, 3, 1, 3, 4, 1, 4, 2,
];

function buildLinePrismGeometry(
  sourceGeo: RawThree.BufferGeometry,
  mode: 'strip' | 'loop' | 'segments',
  linewidth = 1,
): RawThree.BufferGeometry {
  const outGeo = new RawThree.BufferGeometry();
  (outGeo as any).__baked = true;
  const posAttr = sourceGeo?.attributes?.position;
  if (!posAttr?.array || posAttr.count < 2) return outGeo;
  const pos = posAttr.array as Float32Array,
    idx = sourceGeo.index?.array,
    effMode =
      (sourceGeo as any).__isSegmentPairs ||
      sourceGeo.type === 'EdgesGeometry' ||
      sourceGeo.type === 'WireframeGeometry'
        ? 'segments'
        : mode,
    count = idx ? idx.length : posAttr.count,
    segCount = Math.min(
      4096,
      Math.max(
        0,
        effMode === 'segments'
          ? Math.floor(count / 2)
          : effMode === 'loop' && count >= 3
            ? count
            : count - 1,
      ),
    );
  if (segCount === 0) return outGeo;
  sourceGeo.computeBoundingBox();
  const bb = sourceGeo.boundingBox,
    diag = bb && bb.max.x >= bb.min.x ? bb.max.distanceTo(bb.min) || 1 : 1,
    r =
      Math.max(0.0015, Math.min(0.025, diag * 0.003)) *
      (0.5 + 0.5 * Math.max(0.5, Math.min(6, Number(linewidth) || 1))),
    positions: number[] = [],
    normals: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];

  for (let s = 0; s < segCount; s++) {
    const iA = effMode === 'segments' ? s * 2 : s,
      iB = effMode === 'segments' ? s * 2 + 1 : (s + 1) % count,
      v0 = idx ? idx[iA]! : iA,
      v1 = idx ? idx[iB]! : iB,
      x0 = pos[v0 * 3] || 0,
      y0 = pos[v0 * 3 + 1] || 0,
      z0 = pos[v0 * 3 + 2] || 0,
      dx = (pos[v1 * 3] || 0) - x0,
      dy = (pos[v1 * 3 + 1] || 0) - y0,
      dz = (pos[v1 * 3 + 2] || 0) - z0,
      len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) continue;
    const tx = dx / len,
      ty = dy / len,
      tz = dz / len,
      uLen =
        (Math.abs(ty) < 0.9 ? Math.hypot(tz, tx) : Math.hypot(tz, ty)) || 1,
      ux = Math.abs(ty) < 0.9 ? tz / uLen : 0,
      uy = Math.abs(ty) < 0.9 ? 0 : -tz / uLen,
      uz = Math.abs(ty) < 0.9 ? -tx / uLen : ty / uLen,
      vx = ty * uz - tz * uy,
      vy = tz * ux - tx * uz,
      vz = tx * uy - ty * ux,
      base = positions.length / 3,
      dirs = [
        [ux, uy, uz],
        [vx, vy, vz],
        [-ux, -uy, -uz],
        [-vx, -vy, -vz],
      ];
    for (let end = 0; end < 2; end++) {
      const px = x0 + end * dx,
        py = y0 + end * dy,
        pz = z0 + end * dz;
      for (let d = 0; d < 4; d++) {
        const dir = dirs[d]!;
        positions.push(px + dir[0]! * r, py + dir[1]! * r, pz + dir[2]! * r);
        normals.push(dir[0]!, dir[1]!, dir[2]!);
        uvs.push(d / 4, end);
      }
    }
    for (let d = 0; d < 4; d++) {
      const d1 = (d + 1) % 4;
      indices.push(
        base + d,
        base + d1,
        base + 4 + d1,
        base + d,
        base + 4 + d1,
        base + 4 + d,
      );
    }
  }
  if (positions.length > 0)
    (outGeo as any).setFromBuffers(positions, normals, uvs, indices);
  return outGeo;
}

function buildPointsOctahedraGeometry(
  sourceGeo: RawThree.BufferGeometry,
  pointSize = 0.05,
): RawThree.BufferGeometry {
  const outGeo = new RawThree.BufferGeometry();
  (outGeo as any).__baked = true;
  const posAttr = sourceGeo?.attributes?.position;
  if (!posAttr?.array || posAttr.count < 1) return outGeo;
  const pos = posAttr.array as Float32Array,
    totalPts = posAttr.count,
    emitPts = Math.min(totalPts, 5000),
    r = Math.max(0.003, Math.min(0.25, (Number(pointSize) || 0.05) * 0.6)),
    positions: number[] = [],
    normals: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  for (let p = 0; p < emitPts; p++) {
    const srcIdx = totalPts <= 5000 ? p : Math.floor((p * totalPts) / emitPts),
      cx = pos[srcIdx * 3] || 0,
      cy = pos[srcIdx * 3 + 1] || 0,
      cz = pos[srcIdx * 3 + 2] || 0,
      vBase = p * 6;
    for (let k = 0; k < 6; k++) {
      const ox = OCTA_V[k * 3]!,
        oy = OCTA_V[k * 3 + 1]!,
        oz = OCTA_V[k * 3 + 2]!;
      positions.push(cx + ox * r, cy + oy * r, cz + oz * r);
      normals.push(ox, oy, oz);
      uvs.push(0.5, 0.5);
    }
    for (let t = 0; t < 24; t++) indices.push(vBase + OCTA_I[t]!);
  }
  (outGeo as any).setFromBuffers(positions, normals, uvs, indices);
  return outGeo;
}

export class Line extends RawThree.Line {
  protected _lineMode: 'strip' | 'loop' | 'segments' = 'strip';
  protected _sourceGeo: RawThree.BufferGeometry;

  constructor(
    geometry?: RawThree.BufferGeometry,
    material?: RawThree.Material | RawThree.Material[],
  ) {
    const srcGeo =
      geometry instanceof RawThree.BufferGeometry
        ? geometry
        : new RawThree.BufferGeometry();
    const mat =
      material instanceof RawThree.Material || Array.isArray(material)
        ? material
        : new RawThree.LineBasicMaterial(
            material && typeof material === 'object' ? (material as any) : {},
          );
    super(srcGeo, mat);
    this._sourceGeo = srcGeo;
  }

  public _bakeAuthorGeometry(): void {
    if (this.geometry && !(this.geometry as any).__baked) {
      this._sourceGeo = this.geometry;
    }
    if (
      !(this.geometry as any)?.__baked &&
      this._sourceGeo?.attributes?.position?.count >= 2
    ) {
      this.geometry = buildLinePrismGeometry(
        this._sourceGeo,
        this._lineMode,
        (this.material as any)?.linewidth ?? 1,
      );
    }
  }
}

export class LineLoop extends RawThree.LineLoop {
  protected _sourceGeo: RawThree.BufferGeometry;

  constructor(
    geometry?: RawThree.BufferGeometry,
    material?: RawThree.Material | RawThree.Material[],
  ) {
    const srcGeo =
      geometry instanceof RawThree.BufferGeometry
        ? geometry
        : new RawThree.BufferGeometry();
    const mat =
      material instanceof RawThree.Material || Array.isArray(material)
        ? material
        : new RawThree.LineBasicMaterial(
            material && typeof material === 'object' ? (material as any) : {},
          );
    super(srcGeo, mat);
    this._sourceGeo = srcGeo;
  }

  public _bakeAuthorGeometry(): void {
    if (this.geometry && !(this.geometry as any).__baked) {
      this._sourceGeo = this.geometry;
    }
    if (
      !(this.geometry as any)?.__baked &&
      this._sourceGeo?.attributes?.position?.count >= 2
    ) {
      this.geometry = buildLinePrismGeometry(
        this._sourceGeo,
        'loop',
        (this.material as any)?.linewidth ?? 1,
      );
    }
  }
}

export class LineSegments extends RawThree.LineSegments {
  protected _sourceGeo: RawThree.BufferGeometry;

  constructor(
    geometry?: RawThree.BufferGeometry,
    material?: RawThree.Material | RawThree.Material[],
  ) {
    const srcGeo =
      geometry instanceof RawThree.BufferGeometry
        ? geometry
        : new RawThree.BufferGeometry();
    const mat =
      material instanceof RawThree.Material || Array.isArray(material)
        ? material
        : new RawThree.LineBasicMaterial(
            material && typeof material === 'object' ? (material as any) : {},
          );
    super(srcGeo, mat);
    this._sourceGeo = srcGeo;
  }

  public _bakeAuthorGeometry(): void {
    if (this.geometry && !(this.geometry as any).__baked) {
      this._sourceGeo = this.geometry;
    }
    if (
      !(this.geometry as any)?.__baked &&
      this._sourceGeo?.attributes?.position?.count >= 2
    ) {
      this.geometry = buildLinePrismGeometry(
        this._sourceGeo,
        'segments',
        (this.material as any)?.linewidth ?? 1,
      );
    }
  }
}

export class Points extends RawThree.Points {
  protected _sourceGeo: RawThree.BufferGeometry;

  constructor(
    geometry?: RawThree.BufferGeometry,
    material?: RawThree.Material | RawThree.Material[],
  ) {
    const srcGeo =
      geometry instanceof RawThree.BufferGeometry
        ? geometry
        : new RawThree.BufferGeometry();
    const mat =
      material instanceof RawThree.Material || Array.isArray(material)
        ? material
        : new RawThree.PointsMaterial(
            material && typeof material === 'object' ? (material as any) : {},
          );
    super(srcGeo, mat);
    this._sourceGeo = srcGeo;
  }

  public _bakeAuthorGeometry(): void {
    if (this.geometry && !(this.geometry as any).__baked) {
      this._sourceGeo = this.geometry;
    }
    const colAttr = this._sourceGeo?.attributes?.color;
    const mat0 = (
      Array.isArray(this.material) ? this.material[0] : this.material
    ) as any;
    if (
      colAttr?.array &&
      colAttr.count > 0 &&
      mat0?.color?.r === 1 &&
      mat0.color.g === 1 &&
      mat0.color.b === 1
    ) {
      const cArr = colAttr.array as Float32Array,
        n = Math.min(colAttr.count, 64);
      let rS = 0,
        gS = 0,
        bS = 0;
      for (let i = 0; i < n; i++) {
        rS += cArr[i * 3] || 0;
        gS += cArr[i * 3 + 1] || 0;
        bS += cArr[i * 3 + 2] || 0;
      }
      mat0.color.setRGB(rS / n, gS / n, bS / n);
    }
    if (
      !(this.geometry as any)?.__baked &&
      this._sourceGeo?.attributes?.position?.count >= 1
    ) {
      this.geometry = buildPointsOctahedraGeometry(
        this._sourceGeo,
        (this.material as any)?.size ?? 0.05,
      );
    }
  }
}

export class RectAreaLight extends RawThree.RectAreaLight {
  constructor(
    color?: RawThree.ColorRepresentation,
    intensity?: number,
    width?: number,
    height?: number,
  ) {
    super(color, intensity, width, height);
    warnUnsupported('RectAreaLight', 'AmbientLight');
    recordAuthorDiagnostic({
      code: 'TL114',
      severity: 'warning',
      symbol: 'RectAreaLight',
      message:
        'THREE.RectAreaLight is not in glTF KHR_lights_punctual and degrades to ambient lighting.',
      hint: 'Use THREE.DirectionalLight, THREE.SpotLight, THREE.PointLight, or an emissive MeshStandardMaterial panel.',
    });
  }
}

// =========================================================================
// 5. Strict Diagnostic THREE Namespace (Real Three.js r161 + Plugins)
// =========================================================================

// Plugin extensions that intentionally replace raw Three.js r161/r171 classes
// when installed (headless virtual CanvasTexture, glTF/USDZ billboard Sprite,
// ANDROID_xr_scenecore LOD, cycle-safe Box3/Sphere, CAD Path/Shape/Extrude).
// Kept out of the frozen `threeExports` target in `overridableDefaults` so
// `Object.freeze(threeExports)` satisfies `Object.isFrozen(THREE) === true`
// without violating ECMAScript Proxy invariants when plugins override them.
const PLUGIN_OVERRIDE_KEYS = new Set<string>([
  'Box3',
  'Sphere',
  'CanvasTexture',
  'Sprite',
  'SpriteMaterial',
  'LOD',
  'Path',
  'Shape',
  'ShapeGeometry',
  'ExtrudeGeometry',
  'GridHelper',
  'AxesHelper',
  'ArrowHelper',
  'Box3Helper',
  'BoxHelper',
]);

// Freeze pure-JS 2D curve prototypes against sandbox prototype pollution.
for (const curveCtor of [
  RawThree.LineCurve,
  RawThree.QuadraticBezierCurve,
  RawThree.CubicBezierCurve,
  RawThree.SplineCurve,
  RawThree.EllipseCurve,
  RawThree.ArcCurve,
  RawThree.CurvePath,
]) {
  try {
    Object.freeze(curveCtor.prototype);
  } catch {}
}

const allThreeExports: Record<string, any> = {
  ...RawThree,
  MathUtils,
  Curve3,
  BufferAttribute: SafeBufferAttribute,
  Float32BufferAttribute: SafeFloat32BufferAttribute,
  Uint16BufferAttribute: SafeUint16BufferAttribute,
  Uint32BufferAttribute: SafeUint32BufferAttribute,
  BoxGeometry: SafeBoxGeometry,
  PlaneGeometry: SafePlaneGeometry,
  SphereGeometry: SafeSphereGeometry,
  CylinderGeometry: SafeCylinderGeometry,
  ConeGeometry: SafeConeGeometry,
  TorusGeometry: SafeTorusGeometry,
  TorusKnotGeometry: SafeTorusKnotGeometry,
  LatheGeometry: SafeLatheGeometry,
  TubeGeometry: SafeTubeGeometry,
  ExtrudeGeometry: SafeExtrudeGeometry,
  PolyhedronGeometry: SafePolyhedronGeometry,
  PolyhedronFallbackGeometry: SafePolyhedronGeometry,
  TetrahedronGeometry: SafeTetrahedronGeometry,
  OctahedronGeometry: SafeOctahedronGeometry,
  DodecahedronGeometry: SafeDodecahedronGeometry,
  IcosahedronGeometry: SafeIcosahedronGeometry,
  CapsuleGeometry: SafeCapsuleGeometry,
  RingGeometry: SafeRingGeometry,
  CircleGeometry: SafeCircleGeometry,
  Texture: SafeTexture,
  DataTexture: SafeDataTexture,
  TextureLoader: SafeTextureLoader,
  MeshStandardMaterial: SafeMeshStandardMaterial,
  MeshPhysicalMaterial: SafeMeshPhysicalMaterial,
  ShaderMaterial: SafeShaderMaterial,
  RawShaderMaterial: SafeRawShaderMaterial,
  InstancedMesh: SafeInstancedMesh,
  Line,
  LineLoop,
  LineSegments,
  Points,
  RectAreaLight,
  PerspectiveCamera: SafePerspectiveCamera,
  Scene,
  WebGLRenderer,
  Clock,
  SceneQuotaValidator,
  exportSceneToCanvas3D,
  exportSceneToGLB,
  exportSceneToUSDZ,
  generateUSDZ,
  glbToUSDZ,
  sceneToCanvas3D,
  sceneToGLB,
  sceneToUSDZ,
  authorScriptRunner,
  buildSandboxWorkerSource,
  setSandboxEngineSrc,
  getSandboxEngineSrc,
  setSandboxEngineSource,
  getSandboxEngineSource,
  setSandboxKitSrc,
  getSandboxKitSrc,
  parseSandboxKits,
  warnUnsupported,
  getAuthorWarnings,
  clearAuthorWarnings,
  getAuthorDiagnostics,
  clearAuthorDiagnostics,
  ThreeLiveUnsupportedAPIError,
};

const threeExports: Record<string, any> = Object.create(null);
const overridableDefaults: Record<string, any> = Object.create(null);
for (const key of Object.keys(allThreeExports)) {
  if (PLUGIN_OVERRIDE_KEYS.has(key)) {
    overridableDefaults[key] = allThreeExports[key];
  } else {
    threeExports[key] = allThreeExports[key];
  }
}

Object.freeze(SceneQuotaValidator);
Object.freeze(SceneQuotaValidator.prototype);
Object.freeze(Scene.prototype);
Object.freeze(overridableDefaults);
Object.freeze(threeExports);

const REFLECTION_PROPS = new Set<string>([
  'then',
  '__esModule',
  'default',
  'toJSON',
  'valueOf',
  'toString',
  'inspect',
  '$$typeof',
  'constructor',
  'prototype',
  '__proto__',
]);

const unsupportedApiStubCache = new Map<string, unknown>();

function getUnsupportedApiStub(symbol: string, hint: string): unknown {
  const cached = unsupportedApiStubCache.get(symbol);
  if (cached) return cached;
  const Stub = function UnsupportedThreeAPI(this: unknown) {
    const message = `THREE.${symbol} is browser/renderer-only and unsupported in the Three-Live headless compiler.`;
    recordAuthorDiagnostic({
      code: 'TL111',
      severity: 'error',
      symbol,
      message,
      hint,
    });
    throw new ThreeLiveUnsupportedAPIError('TL111', message, hint, symbol);
  };
  try {
    Object.defineProperty(Stub, 'name', {value: symbol, configurable: true});
  } catch {}
  unsupportedApiStubCache.set(symbol, Stub);
  return Stub;
}

export const THREE: any = new Proxy(threeExports, {
  get: (target, prop) => {
    if (typeof prop === 'symbol') {
      return (target as Record<PropertyKey, unknown>)[prop];
    }
    if (REFLECTION_PROPS.has(prop) || prop.startsWith('__')) {
      return undefined;
    }
    const ext = getSharedRegistry().authorNamespace;
    if (PLUGIN_OVERRIDE_KEYS.has(prop)) {
      if (ext && prop in ext) return ext[prop];
      if (prop in overridableDefaults) return overridableDefaults[prop];
    }
    if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
    if (ext && prop in ext) {
      return ext[prop];
    }
    const browserHint = UNSUPPORTED_BROWSER_APIS[prop];
    if (browserHint) {
      return getUnsupportedApiStub(prop, browserHint);
    }
    const allKeys = ext
      ? [
          ...Object.keys(target),
          ...Object.keys(overridableDefaults),
          ...Object.keys(ext),
        ]
      : [...Object.keys(target), ...Object.keys(overridableDefaults)];
    const suggestion = suggestClosestSymbol(prop, allKeys);
    const hint = suggestion
      ? `Did you mean THREE.${suggestion}?`
      : 'Check the Three.js r171 headless API or Three-Live plugin documentation.';
    const message = `Unknown Three.js symbol 'THREE.${prop}'.`;
    recordAuthorDiagnostic({
      code: 'TL110',
      severity: 'error',
      symbol: prop,
      message,
      hint,
    });
    throw new ThreeLiveUnsupportedAPIError('TL110', message, hint, prop);
  },
  has: (target, prop) => {
    if (prop in target) return true;
    if (typeof prop === 'string' && prop in overridableDefaults) return true;
    const ext = getSharedRegistry().authorNamespace;
    return Boolean(ext && typeof prop === 'string' && prop in ext);
  },
  set: (_target, prop) => {
    throw new TypeError(
      `Cannot assign to read only property '${String(prop)}' of #<THREE>`,
    );
  },
  defineProperty: (_target, prop) => {
    throw new TypeError(
      `Cannot define property '${String(prop)}', object is not extensible`,
    );
  },
  deleteProperty: (_target, prop) => {
    throw new TypeError(`Cannot delete property '${String(prop)}' of #<THREE>`);
  },
  setPrototypeOf: () => {
    throw new TypeError('#<THREE> is not extensible');
  },
});

const sharedRegForAuthor = getSharedRegistry();
sharedRegForAuthor.threeNamespace = THREE;
// Shared with the procedural add-on's CanvasTexture (also inside sandboxes,
// where its installer is serialized and must not import modules itself).
sharedRegForAuthor.encodeRgbaPng = encodeRgbaToPngDataUri;
if (sharedRegForAuthor.workerExtensionInstallers) {
  for (const installer of sharedRegForAuthor.workerExtensionInstallers) {
    installer(THREE, sharedRegForAuthor);
  }
}

export const threeAuthorPlugin = {
  name: 'three_author',
  THREE,
};

export const threeMicroPlugin = threeAuthorPlugin;

const globalRoot = (
  typeof globalThis !== 'undefined'
    ? globalThis
    : typeof window !== 'undefined'
      ? window
      : this
) as any;

if (typeof globalRoot.THREE === 'undefined') {
  globalRoot.THREE = THREE;
}
if (typeof globalRoot.requestAnimationFrame !== 'function') {
  globalRoot.requestAnimationFrame = (cb?: unknown) => {
    if (
      typeof cb === 'function' &&
      typeof globalRoot.__three_live_raf_cb__ !== 'function'
    ) {
      globalRoot.__three_live_raf_cb__ = cb;
    }
    if (!globalRoot.__three_live_in_step__) {
      warnUnsupported(
        'requestAnimationFrame',
        'single-frame static evaluation',
      );
    }
    return 0;
  };
}
if (typeof globalRoot.cancelAnimationFrame !== 'function') {
  globalRoot.cancelAnimationFrame = () => {};
}

if (typeof window !== 'undefined') {
  const win = window as any;
  win.ThreeLive = win.ThreeLive || {};
  win.ThreeLive.THREE = THREE;
  win.ThreeLivePlugins = win.ThreeLivePlugins || {};
  win.ThreeLivePlugins.threeAuthor = threeAuthorPlugin;
  win.ThreeLivePlugins['three_author'] = threeAuthorPlugin;
  win.ThreeLivePlugins['three-author'] = threeAuthorPlugin;
}

if (typeof ENABLE_SERVER_EXTRACT !== 'undefined' && ENABLE_SERVER_EXTRACT) {
  // Native GLB/USDZ exports carry the full canonical spatial trait set and CAD/IK/LOD authoring extensions.
  registerXRTraitSerializer();
  registerSimTraitSchema();
  installCadExtension(THREE, getSharedRegistry());
  installMechanicalKit(THREE, getSharedRegistry());
  installArchitectureKit(THREE, getSharedRegistry());
  installIndustrialKit(THREE, getSharedRegistry());
  installScienceKit(THREE, getSharedRegistry());
  installElectronicsKit(THREE, getSharedRegistry());
  installInteriorKit(THREE, getSharedRegistry());
  installIKExtension(THREE, getSharedRegistry());
  installLodExtension(THREE, getSharedRegistry());
  installProceduralExtension(THREE, getSharedRegistry());
  installTslExtension(THREE, getSharedRegistry());
  getSharedRegistry().tslUsdzSerializer = serializeTslToUsda;
  // Only the server-extract engine needs a default scene; web builds skip it.
  let defaultScene = new Scene();
  let defaultCamera = new PerspectiveCamera(45, 1, 0.1, 1000);
  defaultCamera.position.set(0, 2, 5);
  globalRoot.scene = defaultScene;
  globalRoot.camera = defaultCamera;
  if (typeof globalRoot.window === 'undefined') {
    globalRoot.window = {
      innerWidth: 1024,
      innerHeight: 768,
      devicePixelRatio: 1,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  }
  if (typeof globalRoot.document === 'undefined') {
    globalRoot.document = {
      createElement: (tag?: string) => {
        if (
          typeof tag === 'string' &&
          tag.toLowerCase() === 'canvas' &&
          typeof getSharedRegistry().createCanvas === 'function'
        ) {
          return getSharedRegistry().createCanvas!();
        }
        return {
          getContext: () => null,
          style: {},
          addEventListener: () => {},
        };
      },
      body: {appendChild: () => {}, style: {}},
      addEventListener: () => {},
    };
  }
  const resetSceneFn = function (): void {
    clearAuthorWarnings();
    // Reset Mulberry32 seed inside Three.js MathUtils.seededRandom cleanly.
    MathUtils.seededRandom(1234567 - 0x6d2b79f5);
    delete globalRoot.__three_live_sim_time_ms__;
    delete globalRoot.__three_live_raf_cb__;
    delete globalRoot.__three_live_in_step__;
    delete globalRoot.__three_live_interactivity_fired__;
    delete globalRoot.__three_live_captured_scene__;
    delete globalRoot.__three_live_captured_camera__;
    delete globalRoot.animate;
    delete globalRoot.__three_live_animate_takes_dt__;
    defaultScene = new Scene();
    defaultCamera = new SafePerspectiveCamera(45, 1, 0.1, 1000);
    defaultCamera.position.set(0, 2, 5);
    globalRoot.scene = defaultScene;
    globalRoot.camera = defaultCamera;
  };
  Object.defineProperty(globalRoot, '__three_live_reset_scene__', {
    value: resetSceneFn,
    writable: false,
    configurable: false,
  });
  const stepJsFn = function (elapsedSec: number, dtSec: number): void {
    globalRoot.__three_live_sim_time_ms__ = elapsedSec * 1000;
    globalRoot.__three_live_in_step__ = true;
    try {
      const fireSelect =
        !globalRoot.__three_live_interactivity_fired__ && elapsedSec >= 0.15;
      if (fireSelect) globalRoot.__three_live_interactivity_fired__ = true;
      const seenInter = new Set<object>();
      globalRoot.scene?.traverse?.((n: any) => {
        const inter = n?.userData?.interactivity;
        if (!inter || typeof inter !== 'object' || seenInter.has(inter)) return;
        seenInter.add(inter);
        if (fireSelect) {
          for (const fn of [
            inter.onSelect,
            inter.onClick,
            inter.toggle,
            inter.onActivate,
          ]) {
            if (typeof fn === 'function') {
              try {
                fn.call(inter, n);
              } catch {}
              break;
            }
          }
        }
        if (typeof inter.update === 'function') {
          try {
            inter.update(dtSec, elapsedSec);
          } catch {}
        }
      });
      if (typeof globalRoot.animate === 'function') {
        let takesDt = Boolean(globalRoot.__three_live_animate_takes_dt__);
        if (!takesDt) {
          const src = String(globalRoot.animate);
          const m = src.match(
            /^(?:function\s*\w*\s*\(\s*([^,)=]*)|\(\s*([^,)=]*)|([a-zA-Z_$][\w$]*)\s*=>)/,
          );
          const p0 = ((m?.[1] || m?.[2] || m?.[3]) ?? '').trim().toLowerCase();
          takesDt =
            p0 === 'dt' ||
            p0 === 'delta' ||
            p0 === 'deltatime' ||
            p0 === 'step';
        }
        if (takesDt) {
          globalRoot.animate(dtSec, elapsedSec);
        } else {
          globalRoot.animate(elapsedSec, dtSec);
        }
      } else if (typeof globalRoot.__three_live_raf_cb__ === 'function') {
        globalRoot.__three_live_raf_cb__(elapsedSec * 1000);
      }
    } finally {
      globalRoot.__three_live_in_step__ = false;
    }
  };
  Object.defineProperty(globalRoot, '__three_live_step_js__', {
    value: stepJsFn,
    writable: false,
    configurable: false,
  });

  /**
   * Deep-copies JSON-safe data with explicit depth / size limits, dropping
   * functions, non-finite numbers, cycles, and prototype keys. Never recurses
   * deeper than 32 levels, so hostile nesting cannot exhaust the native stack.
   */
  const toSafeJson = function (value: unknown): any {
    // Fast path: most nodes carry no `userData.xr` / `interactivity`.
    if (value === undefined || value === null) return null;
    let budget = 20000;
    let autoNodeId = 0;
    const seen = new Set<object>();
    const copy = (v: unknown, depth: number): unknown => {
      if (--budget < 0 || depth > 32) return undefined;
      if (v === null || typeof v === 'string' || typeof v === 'boolean')
        return v;
      if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
      if (v instanceof Object3D) {
        if (!v.name) v.name = `Node_ref_${++autoNodeId}`;
        return v.name;
      }
      if (v instanceof Vector3) {
        return [
          Number.isFinite(v.x) ? v.x : 0,
          Number.isFinite(v.y) ? v.y : 0,
          Number.isFinite(v.z) ? v.z : 0,
        ];
      }
      if (v instanceof Color) {
        return `#${v.getHex().toString(16).padStart(6, '0')}`;
      }
      if (typeof v !== 'object' || seen.has(v as object)) return undefined;
      seen.add(v as object);
      let out: any;
      if (Array.isArray(v)) {
        out = [];
        for (const item of v) out.push(copy(item, depth + 1) ?? null);
      } else {
        out = {};
        for (const k of Object.keys(v as object)) {
          if (k === '__proto__' || k === 'prototype' || k === 'constructor')
            continue;
          const c = copy((v as Record<string, unknown>)[k], depth + 1);
          if (c !== undefined) out[k] = c;
        }
      }
      seen.delete(v as object);
      return out;
    };
    try {
      return copy(value, 0) ?? null;
    } catch {
      return null;
    }
  };

  /** The per-mesh trait payload cap enforced by the Rust engine (bytes). */
  const MAX_XR_JSON_CHARS = 15 * 1024;

  /** The glTF node cap enforced by the Rust engine (`SECURITY_3D_MAX_MESHES * 4`). */
  const MAX_RAW_NODES = SECURITY_3D_MAX_MESHES * 4;

  /** Canonical XR trait payloads consumed by the Rust GLB / USDZ writers. */
  const serializeXRForCompiler = function (
    safe: unknown,
  ): Record<string, string | null> {
    const normalized = normalizeXRTraits(safe);
    if (!normalized) return {};
    // Unknown authored keys (e.g. `restitution`) are preserved when they fit
    // the native size cap; otherwise only the canonical traits are kept.
    let merged = JSON.stringify({...(safe as object), ...normalized});
    if (merged.length > MAX_XR_JSON_CHARS) {
      warnUnsupported(
        `userData.xr larger than ${MAX_XR_JSON_CHARS} characters`,
        'canonical XR traits only',
      );
      merged = JSON.stringify(normalized);
    }
    return {
      xr_normalized_json: merged,
      xr_scenecore_json: JSON.stringify(buildXRSceneCoreExtension(normalized)),
      xr_hubs_json: JSON.stringify(buildHubsExtension(normalized)),
    };
  };

  const extractSceneRawFn = function () {
    const rawMeshes: any[] = [];
    const materials: any[] = [];
    const lights: any[] = [];

    const materialRefs: RawThree.Material[] = [];
    function getMaterialIndex(mat: RawThree.Material | null): number | null {
      if (!mat) return null;
      let idx = materialRefs.indexOf(mat);
      if (idx === -1) {
        materialRefs.push(mat);
        const m = mat as any;
        const tUri = (t: unknown): string => {
          if (!t) return '';
          if (typeof t === 'string') return t;
          const r = t as {
            source?: unknown;
            image?: any;
            userData?: {sourceUri?: unknown};
          };
          if (typeof r.userData?.sourceUri === 'string' && r.userData.sourceUri) {
            return r.userData.sourceUri;
          }
          if (typeof r.source === 'string' && r.source) return r.source;
          if (typeof r.image === 'string' && r.image) return r.image;
          if (r.image && typeof r.image.toDataURL === 'function') {
            try {
              const d = r.image.toDataURL('image/png');
              if (typeof d === 'string' && d.startsWith('data:')) return d;
            } catch {}
          }
          return '';
        };
        const mapUrl = tUri(m.map);
        const pk = m._packPbr?.() as
          | {mrUri?: string; normUri?: string; normScale?: number}
          | undefined;
        const mrUri = pk?.mrUri || tUri(m.roughnessMap || m.metalnessMap);
        const normUri = pk?.normUri || tUri(m.normalMap);
        const rawNs = m.normalScale as unknown;
        const nsRaw =
          typeof rawNs === 'number'
            ? rawNs
            : rawNs && typeof rawNs === 'object'
              ? (Number((rawNs as RawThree.Vector2).x ?? 1) +
                  Number((rawNs as RawThree.Vector2).y ?? 1)) *
                0.5
              : 1;
        const normScale = pk?.normUri
          ? (pk.normScale ?? 1)
          : Number.isFinite(nsRaw)
            ? Math.max(0, nsRaw)
            : 1;
        const aoUri = tUri(m.aoMap);
        const aoRaw = Number(m.aoMapIntensity);
        const aoStrength = Number.isFinite(aoRaw)
          ? Math.max(0, Math.min(1, aoRaw))
          : 1;
        const emUri = tUri(m.emissiveMap);
        const ei = Number.isFinite(m.emissiveIntensity)
          ? Math.max(0, m.emissiveIntensity)
          : 1;
        const emR = m.emissive?.r ?? 0;
        const emG = m.emissive?.g ?? 0;
        const emB = m.emissive?.b ?? 0;
        const hasEm = emR > 0 || emG > 0 || emB > 0;
        const emFactor: [number, number, number] = hasEm
          ? [emR * ei, emG * ei, emB * ei]
          : emUri && !m._em
            ? [ei, ei, ei]
            : [0, 0, 0];
        const tslGraph = (
          mat as {_serializeTslGraph?: () => Record<string, unknown> | null}
        )._serializeTslGraph?.();
        materials.push({
          name: mat.name || `Material_${materials.length}`,
          base_color: [
            m.color?.r ?? 1,
            m.color?.g ?? 1,
            m.color?.b ?? 1,
            m.opacity !== undefined ? m.opacity : 1.0,
          ],
          metallic: m.metalness !== undefined ? m.metalness : 0.0,
          roughness: m.roughness !== undefined ? m.roughness : 0.5,
          double_sided:
            m.side !== undefined
              ? m.side === 2
              : Boolean(m.doubleSided ?? true),
          alpha_blend: Boolean(m.transparent || (m.opacity ?? 1) < 1),
          base_color_texture: mapUrl || null,
          metallic_roughness_texture: mrUri || null,
          normal_texture: normUri || null,
          normal_scale: normScale,
          emissive_factor: emFactor,
          emissive_texture: emUri || null,
          occlusion_texture: aoUri || null,
          occlusion_strength: aoStrength,
          clearcoat: m.clearcoat || 0.0,
          clearcoat_roughness: m.clearcoatRoughness || 0.0,
          transmission: m.transmission || 0.0,
          ior: m.ior !== undefined ? m.ior : 1.5,
          thickness: m.thickness || 0.0,
          tsl_json: tslGraph ? JSON.stringify(tslGraph) : null,
        });
        idx = materials.length - 1;
      }
      return idx;
    }

    /**
     * Bakes the material's first texture UV transform into the raw UVs read
     * by the native preview renderer (`ThreeView` bakes the exported
     * `KHR_texture_transform` the same way).
     */
    const rawUvsWithTransform = (
      uvs: ArrayLike<number> | null,
      mat: Material | null | undefined,
    ): ArrayLike<number> | null => {
      if (!uvs || !mat) return uvs;
      const m = mat as unknown as Record<string, unknown>;
      // First non-identity transform, in `materialTextureTransform` order.
      let xf: ReturnType<typeof textureTransformOf> = null;
      for (const t of [
        m['map'],
        m['roughnessMap'] || m['metalnessMap'],
        m['normalMap'] || m['bumpMap'],
        m['aoMap'],
        m['emissiveMap'],
      ]) {
        xf = textureTransformOf(t);
        if (xf) break;
      }
      if (!xf) return uvs;
      const out = Float32Array.from(uvs);
      applyTextureTransform(out, xf);
      return out;
    };

    /** Finite number or `fallback` (scripts can assign anything to a vector). */
    const fin = (v: unknown, fallback: number): number =>
      typeof v === 'number' && Number.isFinite(v) ? v : fallback;

    /**
     * Raw glTF node list, in exactly `sceneToCanvas3D`'s order: every
     * descendant `Object3D` of the scene (the scene root itself is not a
     * node) in pre-order DFS, with LOCAL translation / rotation / scale.
     * The Rust GLB writer reproduces this list 1:1, so node indices used by
     * `KHR_interactivity` (raw graphs, `targetNode`, explicit pointers) match
     * the web exporter.
     */
    const rawNodes: any[] = [];
    const variantNames: string[] = [];
    /** Per-node `userData.interactivity`, kept off `rawNodes` (read by Rust). */
    const nodeInteractivity: unknown[] = [];
    let anyNodeInteractivity = false;
    const activeScene =
      globalRoot.__three_live_captured_scene__ ||
      globalRoot.scene ||
      defaultScene;
    const sceneWorld = new Matrix4().compose(
      {
        x: fin(activeScene.position?.x, 0),
        y: fin(activeScene.position?.y, 0),
        z: fin(activeScene.position?.z, 0),
      } as Vector3,
      {
        x: fin(activeScene.quaternion?.x, 0),
        y: fin(activeScene.quaternion?.y, 0),
        z: fin(activeScene.quaternion?.z, 0),
        w: fin(activeScene.quaternion?.w, 1),
      } as Quaternion,
      {
        x: fin(activeScene.scale?.x, 1),
        y: fin(activeScene.scale?.y, 1),
        z: fin(activeScene.scale?.z, 1),
      } as Vector3,
    );

    // Iterative (explicit stack) pre-order walk: deep hierarchies cannot hit
    // the VM recursion limit, and `seen` breaks parent/child cycles that a
    // hostile script can build by hand.
    const seen = new Set<Object3D>([activeScene]);

    // Cheap pre-pass: count nodes (stopping one past the cap) before doing any
    // per-node work, so an oversized hierarchy is refused without serializing
    // thousands of nodes first. Rust rejects `nodes.length > MAX_RAW_NODES`.
    {
      const counted = new Set<Object3D>([activeScene]);
      const pending: unknown[] = Array.isArray(activeScene.children)
        ? [...activeScene.children]
        : [];
      let count = 0;
      while (pending.length > 0 && count <= MAX_RAW_NODES) {
        const n = pending.pop();
        if (!(n instanceof Object3D) || counted.has(n)) continue;
        counted.add(n);
        count++;
        if (Array.isArray(n.children)) {
          for (const c of n.children) pending.push(c);
        }
      }
      if (count > MAX_RAW_NODES) {
        return {meshes: [], nodes: new Array(count), materials: [], lights: []};
      }
    }

    const stack: Array<[Object3D, number]> = [];
    const pushChildren = (obj: Object3D, parentIdx: number) => {
      const kids = Array.isArray(obj.children) ? obj.children : [];
      for (let i = kids.length - 1; i >= 0; i--) {
        stack.push([kids[i], parentIdx]);
      }
    };
    pushChildren(activeScene, -1);

    /**
     * World matrix of raw node `idx`, composed lazily from the local TRS of
     * its ancestors. Only lights need world positions, so ordinary nodes skip
     * the matrix math entirely (it dominated extraction time for large
     * hierarchies).
     */
    const worldOf = (idx: number): Matrix4 => {
      const chain: number[] = [];
      for (
        let i = idx;
        i >= 0 && chain.length <= rawNodes.length;
        i = rawNodes[i].parent
      ) {
        chain.push(i);
      }
      const world = sceneWorld.clone();
      for (let c = chain.length - 1; c >= 0; c--) {
        const n = rawNodes[chain[c]];
        world.multiply(
          new Matrix4().compose(
            {
              x: n.translation[0],
              y: n.translation[1],
              z: n.translation[2],
            } as Vector3,
            {
              x: n.rotation[0],
              y: n.rotation[1],
              z: n.rotation[2],
              w: n.rotation[3],
            } as Quaternion,
            {x: n.scale[0], y: n.scale[1], z: n.scale[2]} as Vector3,
          ),
        );
      }
      return world;
    };

    while (stack.length > 0) {
      const [node, parentIdx] = stack.pop()!;
      if (!(node instanceof Object3D) || seen.has(node)) continue;
      seen.add(node);

      const translation = [
        fin(node.position?.x, 0),
        fin(node.position?.y, 0),
        fin(node.position?.z, 0),
      ];
      const rotation = [
        fin(node.quaternion?.x, 0),
        fin(node.quaternion?.y, 0),
        fin(node.quaternion?.z, 0),
        fin(node.quaternion?.w, 1),
      ];
      const scale = [
        fin(node.scale?.x, 1),
        fin(node.scale?.y, 1),
        fin(node.scale?.z, 1),
      ];
      // Same mesh predicate as `sceneToCanvas3D`: any node with a non-empty
      // position attribute. Empty geometry yields a mesh-less node.
      materializeDeclarativeGeometry(node);
      let meshIdx = -1;
      const geo = (node as any).geometry;
      const posAttr = geo?.attributes?.position;
      if (posAttr && posAttr.array && posAttr.count > 0) {
        const matField = (node as any).material;
        const isMatArray = Array.isArray(matField);
        let rawGroups: Uint32Array | null = null;
        let primaryMatIdx: number | null = null;
        const activeMats: any[] = [];

        if (isMatArray && geo.groups?.length) {
          const lim = geo.index?.array ? geo.index.array.length : posAttr.count;
          const triples: number[] = [];
          for (const g of geo.groups) {
            if (!g || typeof g !== 'object') continue;
            const s = Math.max(0, Math.floor(Number(g.start) || 0));
            const c = Math.min(
              lim - s,
              g.count === undefined || g.count === Infinity
                ? lim - s
                : Math.floor(Number(g.count) || 0),
            );
            const mi =
              g.materialIndex === undefined
                ? 0
                : Math.floor(Number(g.materialIndex));
            const gm =
              c > 0 && mi >= 0 && mi < matField.length ? matField[mi] : null;
            if (!gm || gm.visible === false) continue;
            const ri = getMaterialIndex(gm instanceof Material ? gm : null);
            triples.push(s, c, ri ?? 0xffffffff, 0);
            activeMats.push(gm);
          }
          if (triples.length) {
            rawGroups = new Uint32Array(triples);
            primaryMatIdx = triples[2] === 0xffffffff ? null : triples[2]!;
          }
        } else {
          const rawMat = isMatArray ? matField[0] : matField;
          if (!(isMatArray && !rawMat) && rawMat?.visible !== false) {
            primaryMatIdx = getMaterialIndex(
              rawMat instanceof Material ? rawMat : null,
            );
            activeMats.push(rawMat);
          }
        }

        if (activeMats.length) {
          meshIdx = rawMeshes.length;
          let variantMappingsJson: string | null = null;
          let variantWantsVertexColors = false;
          const rawVariants = node.userData?.variants;
          if (rawVariants && typeof rawVariants === 'object') {
            const matToVarIndices = new Map<number, number[]>();
            for (const k of Object.keys(rawVariants)) {
              if (
                !k ||
                k === '__proto__' ||
                k === 'constructor' ||
                k === 'prototype'
              ) {
                continue;
              }
              const vMat = rawVariants[k];
              const matObj =
                vMat instanceof Material
                  ? vMat
                  : vMat && typeof vMat === 'object'
                    ? new MeshStandardMaterial(vMat)
                    : null;
              if (!matObj) continue;
              if ((vMat as {vertexColors?: boolean})?.vertexColors === true) {
                variantWantsVertexColors = true;
              }
              let vIdx = variantNames.indexOf(k);
              if (vIdx === -1 && variantNames.length < 256) {
                vIdx = variantNames.length;
                variantNames.push(k);
              }
              if (vIdx === -1) continue;
              const mIdx = getMaterialIndex(matObj);
              if (mIdx !== null) {
                let list = matToVarIndices.get(mIdx);
                if (!list) {
                  list = [];
                  matToVarIndices.set(mIdx, list);
                }
                list.push(vIdx);
              }
            }
            if (matToVarIndices.size > 0) {
              const mappings: Array<{material: number; variants: number[]}> =
                [];
              for (const [mIdx, vIndices] of matToVarIndices.entries()) {
                mappings.push({material: mIdx, variants: vIndices});
              }
              variantMappingsJson = JSON.stringify({mappings});
            }
          }
          let rawColors: Float32Array | null = null;
          const colAttr = geo.attributes.color;
          const cStep = colAttr?.itemSize === 4 ? 4 : 3;
          if (
            colAttr?.array &&
            colAttr.count >= posAttr.count &&
            colAttr.array.length >= posAttr.count * cStep
          ) {
            let exportColor = false;
            for (let gi = 0; gi < activeMats.length; gi++) {
              const m = activeMats[gi];
              if (
                variantWantsVertexColors ||
                !m ||
                m.vertexColors === true ||
                (!m._vcExplicitFalse &&
                  !m.map &&
                  (!m.color ||
                    ((m.color.r ?? 1) >= 0.999 &&
                      (m.color.g ?? 1) >= 0.999 &&
                      (m.color.b ?? 1) >= 0.999)))
              ) {
                exportColor = true;
                if (rawGroups) rawGroups[gi * 4 + 3] = 1;
              }
            }
            if (exportColor) {
              const cSrc = colAttr.array as ArrayLike<number>;
              const cNorm =
                cSrc instanceof Uint8Array
                  ? 1 / 255
                  : cSrc instanceof Uint16Array
                    ? 1 / 65535
                    : 1;
              rawColors = new Float32Array(posAttr.count * 3);
              for (let i = 0; i < posAttr.count; i++) {
                const si = i * cStep;
                const di = i * 3;
                for (let k = 0; k < 3; k++) {
                  const v = cSrc[si + k]! * cNorm;
                  rawColors[di + k] = Number.isFinite(v) ? Math.max(0, v) : 1;
                }
              }
            }
          }
          rawMeshes.push({
            name: node.name || `Mesh_${rawMeshes.length}`,
            raw_positions: posAttr.array,
            raw_normals: geo.attributes.normal
              ? geo.attributes.normal.array
              : null,
            raw_uvs: rawUvsWithTransform(
              geo.attributes.uv ? geo.attributes.uv.array : null,
              primaryMatIdx === null ? null : materialRefs[primaryMatIdx],
            ),
            raw_colors: rawColors,
            raw_indices: geo.index ? geo.index.array : null,
            raw_groups: rawGroups,
            vertex_count: posAttr.count,
            material_index: primaryMatIdx,
            variant_mappings_json: variantMappingsJson,
          });
        }
      }

      const safeXR = withAITextureKey(toSafeJson(node.userData?.xr), node);
      // `sceneToCanvas3D` only serializes truthy `userData.xr`.
      const hasXR = Boolean(node.userData?.xr) && safeXR !== null;
      const inter = toSafeJson(node.userData?.interactivity);
      const nodeIdx = rawNodes.length;
      const isInstanced =
        node instanceof InstancedMesh &&
        node.count > 0 &&
        node.instanceMatrix?.array;
      const interEvents: string[] = [];
      if (inter && typeof inter === 'object') {
        for (const evKey of [
          'onSelect',
          'onHoverIn',
          'onHoverOut',
          'onStart',
          'onReceive',
        ]) {
          if ((inter as Record<string, unknown>)[evKey]) {
            interEvents.push(evKey);
          }
        }
      }
      rawNodes.push({
        name: typeof node.name === 'string' ? node.name.slice(0, 1024) : '',
        parent: parentIdx,
        translation,
        rotation,
        scale,
        mesh: meshIdx,
        visible: node.visible !== false,
        ...(node instanceof Light ||
        (!node.castShadow &&
          !node.receiveShadow &&
          !(node as any)._castShdSet &&
          !(node as any)._recvShdSet)
          ? {}
          : {
              cast_shadow: Boolean(node.castShadow),
              receive_shadow: (node as any)._recvShdSet
                ? Boolean(node.receiveShadow)
                : Boolean(node.receiveShadow || node.castShadow),
            }),
        xr_traits_json: hasXR ? JSON.stringify(safeXR) : null,
        interactivity_events_json:
          interEvents.length > 0 ? JSON.stringify(interEvents) : null,
        interactivity_raw_json: inter ? JSON.stringify(inter) : null,
        ...(hasXR ? serializeXRForCompiler(safeXR) : {}),
        ...(isInstanced
          ? {
              instance_matrices: (
                node.instanceMatrix.array as Float32Array
              ).subarray(0, node.count * 16),
              instance_colors: node.instanceColor?.array
                ? (node.instanceColor.array as Float32Array).subarray(
                    0,
                    node.count * 3,
                  )
                : null,
            }
          : {}),
      });
      nodeInteractivity.push(inter);
      if (inter) anyNodeInteractivity = true;
      // One past the Rust cap is enough for it to reject the scene; stop
      // walking so a huge hierarchy is not serialized just to be refused.
      if (rawNodes.length > MAX_RAW_NODES) break;

      if (node instanceof Light) {
        const e = worldOf(nodeIdx).elements;
        const px = fin(e[12], 0);
        const py = fin(e[13], 0);
        const pz = fin(e[14], 0);
        const normalizedLightType = (node as any).isDirectionalLight
          ? 'directional'
          : (node as any).isSpotLight
            ? 'spot'
            : (node as any).isPointLight
              ? 'point'
              : (node as any).isHemisphereLight
                ? 'hemisphere'
                : (node as any).isAmbientLight || (node as any).isRectAreaLight
                  ? 'ambient'
                  : node.type === 'DirectionalLight'
                    ? 'directional'
                    : node.type === 'SpotLight'
                      ? 'spot'
                      : node.type === 'PointLight'
                        ? 'point'
                        : node.type === 'HemisphereLight'
                          ? 'hemisphere'
                          : node.type === 'AmbientLight' ||
                              node.type === 'RectAreaLight'
                            ? 'ambient'
                            : node.type;
        const lightEntry: Record<string, any> = {
          light_type: normalizedLightType,
          color: [node.color.r, node.color.g, node.color.b],
          intensity: node.intensity,
          position: [px, py, pz],
        };
        if (node instanceof SpotLight || node instanceof DirectionalLight) {
          const tgt = node.target;
          let tx = fin(tgt?.position?.x, 0);
          let ty = fin(tgt?.position?.y, 0);
          let tz = fin(tgt?.position?.z, 0);
          if (tgt?.parent) {
            const chain: Object3D[] = [];
            for (
              let cur: Object3D | null = tgt;
              cur && cur !== activeScene && chain.length < 64;
              cur = cur.parent
            ) {
              chain.push(cur);
            }
            const m = new Matrix4();
            for (let ci = chain.length - 1; ci >= 0; ci--) {
              const cObj = chain[ci]!;
              cObj.updateMatrix();
              m.multiply(cObj.matrix);
            }
            tx = fin(m.elements[12], tx);
            ty = fin(m.elements[13], ty);
            tz = fin(m.elements[14], tz);
          }
          if (node instanceof SpotLight) {
            let dx = tx - px;
            let dy = ty - py;
            let dz = tz - pz;
            const dLen = Math.hypot(dx, dy, dz);
            if (dLen > 1e-6) {
              dx /= dLen;
              dy /= dLen;
              dz /= dLen;
            } else {
              dx = 0;
              dy = -1;
              dz = 0;
            }
            lightEntry.direction = [dx, dy, dz];
            const outerAngle = Math.max(
              0.01,
              Math.min(Math.PI / 2, fin(node.angle, Math.PI / 3)),
            );
            const pen = Math.max(0, Math.min(1, fin(node.penumbra, 0)));
            lightEntry.outer_cone_angle = outerAngle;
            lightEntry.inner_cone_angle = Math.max(0, outerAngle * (1 - pen));
            lightEntry.range = Math.max(0, fin(node.distance, 0));
          } else {
            const ox = px - tx;
            const oy = py - ty;
            const oz = pz - tz;
            const oLen = Math.hypot(ox, oy, oz);
            lightEntry.position = [ox, oy, oz];
            lightEntry.direction =
              oLen > 1e-6 ? [ox / oLen, oy / oLen, oz / oLen] : [0, 1, 0];
          }
        } else if (node instanceof PointLight) {
          lightEntry.range = Math.max(0, fin(node.distance, 0));
        } else if (node instanceof HemisphereLight) {
          lightEntry.ground_color = [
            node.groundColor.r,
            node.groundColor.g,
            node.groundColor.b,
          ];
        }
        if (
          node.castShadow &&
          (normalizedLightType === 'directional' ||
            normalizedLightType === 'spot' ||
            normalizedLightType === 'point')
        ) {
          const sh = node.shadow as any;
          const ms = Math.max(
            256,
            Math.min(
              2048,
              Math.round(fin(sh?.mapSize?.x ?? sh?.mapSize?.width, 1024)),
            ),
          );
          lightEntry.node_index = nodeIdx;
          lightEntry.shadow = {
            cast: true,
            map_size:
              ms <= 384 ? 256 : ms <= 768 ? 512 : ms <= 1536 ? 1024 : 2048,
            bias: Math.max(-0.05, Math.min(0.05, fin(sh?.bias, -0.0005))),
            normal_bias: Math.max(0, Math.min(0.2, fin(sh?.normalBias, 0.015))),
            radius: Math.max(0, Math.min(8, fin(sh?.radius, 1.5))),
            light_size: Math.max(0.01, Math.min(5, fin(sh?.lightSize, 0.15))),
          };
        }
        lights.push(lightEntry);
      }

      pushChildren(node, nodeIdx);
    }

    const diagnostics: SchemaDiagnostic[] = [];
    const seenDiagKeys = new Set<string>();
    const pushDiag = (
      code: string,
      message: string,
      hint: string,
      node?: string,
      severity: 'error' | 'warning' | 'info' = 'warning',
    ) => {
      const k = `${code}|${node ?? ''}|${message}`;
      if (seenDiagKeys.has(k)) return;
      seenDiagKeys.add(k);
      diagnostics.push(
        node
          ? {code, severity, node, message, hint}
          : {code, severity, message, hint},
      );
    };
    const seenAuthorDiagSymbols = new Set<string>();
    for (const d of getAuthorDiagnostics()) {
      seenAuthorDiagSymbols.add(`${d.code}|${d.symbol ?? ''}`);
      pushDiag(
        d.code,
        d.message,
        d.hint ?? '',
        d.nodeName,
        d.severity === 'error' ? 'error' : 'warning',
      );
    }
    for (const d of auditSceneForLowering(activeScene)) {
      if (seenAuthorDiagSymbols.has(`${d.code}|${d.symbol ?? ''}`)) continue;
      pushDiag(
        d.code,
        d.message,
        d.hint ?? '',
        d.nodeName,
        d.severity === 'error' ? 'error' : 'warning',
      );
    }
    for (const message of getAuthorWarnings()) {
      if (
        message.includes('RectAreaLight') &&
        seenAuthorDiagSymbols.has('TL114|RectAreaLight')
      ) {
        continue;
      }
      const tslTag = /\[(TL50[1-4])\]/.exec(message);
      const [code, hint] = tslTag
        ? [
            tslTag[1],
            tslTag[1] === 'TL504'
              ? 'Three-Live TSL requires loop-free acyclic expressions; replace TSL.Loop/While with fixed unrolled octaves.'
              : tslTag[1] === 'TL503'
                ? 'Do not wire fragment-only nodes (viewDirection, fresnel, bumpFromHeight) into positionNode.'
                : tslTag[1] === 'TL502'
                  ? 'Keep TSL materials within <= 128 SSA nodes and <= 16 uniforms.'
                  : 'Ensure TSL expressions use valid types and swizzle masks on THREE.MeshStandardNodeMaterial.',
          ]
        : message.includes('ShaderMaterial') ||
            message.includes('RawShaderMaterial') ||
            message.includes('unsupported material')
          ? [
              'TL101',
              'Use THREE.MeshStandardMaterial({ color, metalness, roughness }) or THREE.MeshStandardNodeMaterial with THREE.TSL instead of custom GLSL shaders.',
            ]
          : message.includes('requestAnimationFrame')
            ? [
                'TL104',
                'Static exports evaluate a single frame; use userData.xr.orbit, userData.interactivity, or define function animate(t) for time-stepped rendering.',
              ]
            : message.includes('Controls')
              ? [
                  'TL106',
                  'Remove THREE.OrbitControls; <three-live camera-controls> and <xr-live> provide built-in camera controls.',
                ]
              : message.includes('EffectComposer') || message.includes('Pass')
                ? [
                    'TL107',
                    'Use <three-live bloom="0.5" outline-selected> or mesh.userData.xr = { bloom, outline } instead of EffectComposer passes.',
                  ]
                : /THREE\.[A-Za-z0-9_]*Loader\b/.test(message)
                  ? [
                      'TL103',
                      "Load external models via <three-live src='...'> or <xr-anchor src='...'>; camera controls and post-processing are managed by the host viewer.",
                    ]
                  : /THREE\.(?:Video|Framebuffer)Texture/.test(message)
                    ? [
                        'TL102',
                        'Live DOM video/framebuffer textures cannot run in the headless sandbox; use THREE.CanvasTexture or THREE.DataTexture instead.',
                      ]
                    : message.includes('larger than')
                      ? [
                          'TL105',
                          'Keep per-node userData.xr metadata under 15 KB.',
                        ]
                      : [
                          'TL102',
                          'Use supported geometries (Box, Sphere, Cylinder, Cone, Torus, TorusKnot, Plane, Lathe, Tube, Extrude, Shape, TextGeometry, CSG, or BufferGeometry) and DirectionalLight / PointLight / SpotLight / AmbientLight / HemisphereLight.',
                        ];
      pushDiag(code, message, hint);
    }

    const nodeNameSet = new Set<string>();
    for (const rn of rawNodes) {
      if (typeof rn.name === 'string' && rn.name.trim().length > 0) {
        nodeNameSet.add(rn.name);
      }
    }

    for (let i = 0; i < rawNodes.length; i++) {
      const rn = rawNodes[i];
      const explicitName =
        typeof rn.name === 'string' && rn.name.trim().length > 0 ? rn.name : '';
      let nodeLabel =
        explicitName ||
        (rn.mesh >= 0 && rawMeshes[rn.mesh]?.name) ||
        `Node_${i}`;
      if (!explicitName && nodeNameSet.has(nodeLabel)) {
        nodeLabel = `Node_${i}`;
      }
      const inter = nodeInteractivity[i];
      let parsedXR: Record<string, any> | null = null;
      if (rn.xr_traits_json) {
        try {
          parsedXR = JSON.parse(rn.xr_traits_json);
        } catch {
          parsedXR = null;
        }
      }

      if ((parsedXR || inter) && !explicitName) {
        rn.name = nodeLabel;
        nodeNameSet.add(nodeLabel);
        pushDiag(
          'TL205',
          `Interactive node '${nodeLabel}' is missing an explicit mesh.name (auto-named '${nodeLabel}').`,
          "Assign a unique mesh.name = '...' so raycasting, meshclick, and WebMCP tools can target it.",
          nodeLabel,
          'info',
        );
      }

      if (parsedXR !== null) {
        for (const d of validateXRTraits(parsedXR, nodeLabel)) {
          diagnostics.push(d);
        }
        const checkTargetNode = (fieldPath: string, targetName: unknown) => {
          if (
            typeof targetName === 'string' &&
            targetName.trim().length > 0 &&
            !nodeNameSet.has(targetName)
          ) {
            pushDiag(
              'TL204',
              `userData.xr.${fieldPath} on node '${nodeLabel}' references target node '${targetName}', which does not exist in scene.`,
              `Ensure a node with mesh.name = '${targetName}' is added to scene via scene.add().`,
              nodeLabel,
            );
          }
        };
        if (parsedXR.orbit && typeof parsedXR.orbit === 'object') {
          checkTargetNode('orbit.target', parsedXR.orbit.target);
        }
        if (typeof parsedXR.spawner === 'string') {
          checkTargetNode('spawner.template', parsedXR.spawner);
        } else if (parsedXR.spawner && typeof parsedXR.spawner === 'object') {
          checkTargetNode('spawner.template', parsedXR.spawner.template);
        }
        if (parsedXR.agent && typeof parsedXR.agent === 'object') {
          const at = parsedXR.agent.target;
          if (at !== 'user' && at !== 'camera') {
            checkTargetNode('agent.target', at);
          }
        }
        if (
          parsedXR.ik &&
          typeof parsedXR.ik === 'object' &&
          parsedXR.ik.enabled !== false
        ) {
          checkTargetNode('ik.root', parsedXR.ik.root);
          checkTargetNode('ik.mid', parsedXR.ik.mid);
          checkTargetNode('ik.effector', parsedXR.ik.effector);
          if (!Array.isArray(parsedXR.ik.target)) {
            checkTargetNode('ik.target', parsedXR.ik.target);
          }
          const poleRef = parsedXR.ik.pole ?? parsedXR.ik.poleTarget;
          if (!Array.isArray(poleRef)) {
            checkTargetNode('ik.pole', poleRef);
          }
        }
        const rawJoint = parsedXR.joint ?? parsedXR.constraint;
        if (
          rawJoint &&
          typeof rawJoint === 'object' &&
          rawJoint.enabled !== false
        ) {
          const jt =
            rawJoint.target ?? rawJoint.connectedBody ?? rawJoint.parent;
          if (typeof jt === 'string' && jt.trim().toLowerCase() !== 'world') {
            checkTargetNode('joint.target', jt);
          }
        }
      }

      if (inter && typeof inter === 'object') {
        const VALID_TRIGGERS = new Set([
          'onSelect',
          'onHoverIn',
          'onHoverOut',
          'onStart',
          'onReceive',
        ]);
        const VALID_ACTIONS = new Set([
          'interpolate',
          'toggleTransform',
          'setProperty',
          'toggleVisibility',
          'cycleMaterialColor',
          'playAnimation',
          'stopAnimation',
          'sendEvent',
        ]);
        const inspectActionList = (list: unknown, triggerName: string) => {
          const arr = Array.isArray(list) ? list : [list];
          for (const act of arr) {
            if (!act || typeof act !== 'object') continue;
            const actionKind = (act as Record<string, unknown>)['action'];
            if (
              typeof actionKind === 'string' &&
              !VALID_ACTIONS.has(actionKind)
            ) {
              pushDiag(
                'TL201',
                `Unrecognized action '${actionKind}' in userData.interactivity.${triggerName} on node '${nodeLabel}'.`,
                'Supported interactivity actions: interpolate, toggleTransform, setProperty, toggleVisibility, cycleMaterialColor, playAnimation, stopAnimation, sendEvent.',
                nodeLabel,
              );
            }
            const target = (act as Record<string, unknown>)['target'];
            if (
              typeof target === 'string' &&
              target.length > 0 &&
              !nodeNameSet.has(target)
            ) {
              pushDiag(
                'TL204',
                `userData.interactivity.${triggerName} on node '${nodeLabel}' references target node '${target}', which does not exist in scene.`,
                `Ensure a node with mesh.name = '${target}' is added to scene via scene.add().`,
                nodeLabel,
              );
            }
            const targetNode = (act as Record<string, unknown>)['targetNode'];
            if (
              typeof targetNode === 'number' &&
              (targetNode < 0 || targetNode >= rawNodes.length)
            ) {
              pushDiag(
                'TL204',
                `userData.interactivity.${triggerName} on node '${nodeLabel}' references out-of-range targetNode ${targetNode} (scene has ${rawNodes.length} nodes).`,
                "Prefer referencing nodes by name via target: '<nodeName>'.",
                nodeLabel,
              );
            }
          }
        };
        const interObj = inter as Record<string, unknown>;
        for (const key of Object.keys(interObj)) {
          if (!VALID_TRIGGERS.has(key)) {
            const lowerK = key.toLowerCase();
            const suggested =
              lowerK === 'onclick' ||
              lowerK === 'ontap' ||
              lowerK === 'onpointerdown'
                ? 'onSelect'
                : lowerK === 'onhover' || lowerK === 'onmouseenter'
                  ? 'onHoverIn'
                  : lowerK === 'onmouseleave'
                    ? 'onHoverOut'
                    : null;
            pushDiag(
              'TL201',
              suggested
                ? `Unrecognized trigger '${key}' in userData.interactivity on node '${nodeLabel}'; did you mean '${suggested}'?`
                : `Unrecognized trigger '${key}' in userData.interactivity on node '${nodeLabel}'.`,
              'Supported interactivity triggers: onSelect, onHoverIn, onHoverOut, onStart, onReceive.',
              nodeLabel,
            );
          }
        }
        for (const trig of ['onSelect', 'onHoverIn', 'onHoverOut', 'onStart']) {
          if (interObj[trig]) inspectActionList(interObj[trig], trig);
        }
        if (
          interObj['onReceive'] &&
          typeof interObj['onReceive'] === 'object'
        ) {
          for (const [evKey, acts] of Object.entries(
            interObj['onReceive'] as Record<string, unknown>,
          )) {
            inspectActionList(acts, `onReceive.${evKey}`);
          }
        }
      }
    }

    // Compile `userData.interactivity` with the same compiler as the web
    // exporter, over node stubs that mirror `sceneToCanvas3D`'s nodes (same
    // order, names, mesh indices and non-default TRS), so every node index in
    // the graph matches the web export.
    const isDefault = (v: number[], d: number[]) =>
      v.every((c, i) => c === d[i]);
    const sceneInteractivity = toSafeJson({
      interactivity: activeScene.userData?.interactivity,
      gltfExtensions: {
        KHR_interactivity:
          activeScene.userData?.gltfExtensions?.KHR_interactivity,
      },
    });
    const hasSceneGraph = Boolean(
      sceneInteractivity?.interactivity ??
        sceneInteractivity?.gltfExtensions?.KHR_interactivity,
    );
    // Without any authored interactivity the compiler emits nothing; skip
    // building per-node stubs (a measurable cost for large hierarchies).
    let interactivityExt: Record<string, unknown> | null = null;
    if (anyNodeInteractivity || hasSceneGraph) {
      interactivityExt = compileInteractivityGraph(
        rawNodes.map((n, i) => ({
          name: n.name,
          ...(n.mesh >= 0 ? {mesh: n.mesh} : {}),
          ...(isDefault(n.translation, [0, 0, 0])
            ? {}
            : {translation: n.translation}),
          ...(isDefault(n.rotation, [0, 0, 0, 1])
            ? {}
            : {rotation: n.rotation}),
          ...(isDefault(n.scale, [1, 1, 1]) ? {} : {scale: n.scale}),
          extras: nodeInteractivity[i]
            ? {interactivity: nodeInteractivity[i]}
            : undefined,
        })),
        rawMeshes.map((m) => ({
          primitives: m.raw_groups
            ? Array.from({length: m.raw_groups.length / 4}, (_, k) => ({
                material:
                  m.raw_groups[k * 4 + 2] === 0xffffffff
                    ? 0
                    : m.raw_groups[k * 4 + 2]!,
              }))
            : [{material: m.material_index ?? 0}],
        })),
        sceneInteractivity ?? undefined,
      );
    }

    const activeCam =
      globalRoot.__three_live_captured_camera__ ||
      globalRoot.camera ||
      defaultCamera;
    return {
      meshes: rawMeshes,
      nodes: rawNodes,
      materials,
      lights,
      interactivity_json: interactivityExt
        ? JSON.stringify(interactivityExt)
        : null,
      variants_json:
        variantNames.length > 0
          ? JSON.stringify({variants: variantNames.map((name) => ({name}))})
          : null,
      diagnostics_json:
        diagnostics.length > 0 ? JSON.stringify(diagnostics) : null,
      camera: {
        fov: activeCam.fov || 45,
        position: activeCam.position
          ? [activeCam.position.x, activeCam.position.y, activeCam.position.z]
          : [0, 2, 5],
        target: activeCam.target
          ? [activeCam.target.x, activeCam.target.y, activeCam.target.z]
          : [0, 0, 0],
      },
    };
  };

  Object.defineProperty(globalRoot, '__three_live_extract_scene_raw__', {
    value: extractSceneRawFn,
    writable: false,
    configurable: false,
  });
}

export default THREE;
