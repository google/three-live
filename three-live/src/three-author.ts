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
import {LOG_PREFIX_LOWER} from './brand';
import {
  getCapturedCamera,
  getRafCallback,
  getRafIsMs,
  getSimClockEpoch,
  getSimTimeMs,
  isInStep,
  recordConstructedScene,
  resetCompilerState,
  resolveActiveScene,
  resolveOrbitControlsForScene,
  setCapturedScene,
  setInStep,
  setInteractivityFired,
  setRafCallback,
  setSimTimeMs,
  syncEffectComposersForScene,
  wasInteractivityFired,
} from './compiler-state';
import {installAnimateToInteractivity} from './animate-to-interactivity';
import {installCallbackTracer} from './callback-tracer';
import {compileInteractivityGraph} from './interactivity-compiler';
import {
  configureSecurityLimits,
  type RuntimeSecurityLimits,
  securityLimits,
} from './security-limits';
import {
  getProceduralRunState,
  getSharedRegistry,
  registerWorkerExtensionInstaller,
} from './plugin';
import {installCadExtension} from './plugins/cad';
import {installIKExtension} from './plugins/ik';
import {installLodExtension} from './plugins/lod';
import {installProceduralExtension} from './plugins/procedural';
import {installProceduralView} from './procedural-view';
import {installScriptHost} from './script-host';
import {installMeshTransformsHost} from './view-xr-hosts';

installScriptHost();
installMeshTransformsHost();
import {makePngDeflater} from './png-deflate';
import {encodeRgbaToPngDataUri} from './png-encode';
// Imported right after png-encode (which first pulls in three-convert) so the
// animated USD writer lands next to the static writer (optional gzip locality).
import {installUsdzAnimExt} from './usdz-anim-ext';
import {
  auditSceneForLowering,
  detectAnimateTakesDt,
  generateUSDZ,
  glbToUSDZ,
  sceneToCanvas3D,
  sceneToGLB,
  sceneToUSDZ,
  withAITextureKey,
} from './three-convert';
import {
  collectDynamicUvNodes,
  projectWorldMetricPrimitive,
  resolveWorldMetricUvSpec,
  validateNodeMaterialUvs,
  type WorldMetricUvSpec,
} from './world-metric-uv';
import {
  type AuthorDiagnostic,
  clearAuthorDiagnostics,
  DiagnosticRawShaderMaterial,
  DiagnosticShaderMaterial,
  getAuthorDiagnostics,
  OPTIONAL_PLUGIN_NAMESPACES,
  recordAuthorDiagnostic,
  suggestClosestSymbol,
  ThreeLiveUnsupportedAPIError,
  UNSUPPORTED_BROWSER_APIS,
  validateKitOptions,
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
  SafeEffectComposer,
  SafeExtrudeGeometry,
  SafeFloat32BufferAttribute,
  SafeIcosahedronGeometry,
  SafeInstancedMesh,
  SafeLatheGeometry,
  SafeMeshPhysicalMaterial,
  SafeMeshStandardMaterial,
  SafeOctahedronGeometry,
  SafeOrbitControls,
  SafePerspectiveCamera,
  SafePlaneGeometry,
  SafePolyhedronGeometry,
  SafeRawShaderMaterial,
  SafeRenderPass,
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
  SafeUnrealBloomPass,
  TrackedAnimationMixer,
} from './three-sandbox-wrappers';
import {type GLBData} from './glb-utils';
import {installTslExtension} from './tsl/author';
import {bakeTslFallbackPbr, classifyTslGraphForBake} from './tsl/bake';
import {compileGlslToTsl, hasTranspilableGlslSource} from './tsl/from-glsl';
import {lowerNonPbrMaterialToTsl} from './tsl/presets';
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
  AnimationAction,
  AnimationClip,
  KeyframeTrack,
  VectorKeyframeTrack,
  QuaternionKeyframeTrack,
  NumberKeyframeTrack,
  BooleanKeyframeTrack,
  ColorKeyframeTrack,
  StringKeyframeTrack,
  AnimationUtils,
  InterpolateDiscrete,
  InterpolateLinear,
  InterpolateSmooth,
  ZeroCurvatureEnding,
  ZeroSlopeEnding,
  WrapAroundEnding,
  LoopOnce,
  LoopRepeat,
  LoopPingPong,
  NormalAnimationBlendMode,
  AdditiveAnimationBlendMode,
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
  SafeOrbitControls as OrbitControls,
  SafeEffectComposer as EffectComposer,
  SafeRenderPass as RenderPass,
  SafeUnrealBloomPass as UnrealBloomPass,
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

  constructor() {
    super();
    recordConstructedScene(this);
  }

  // Quota enforcement lives here rather than in the renderer because these
  // three methods are the only way a scene leaves the authoring sandbox. The
  // renderer is not on the path taken by the script runner.
  public toCanvas3D(options?: import('./three-convert').ConvertAnimOptions): GLBData {
    SceneQuotaValidator.validate(this);
    return sceneToCanvas3D(this as any, options);
  }

  public toGLB(options?: Parameters<typeof sceneToGLB>[1]): Uint8Array {
    SceneQuotaValidator.validate(this);
    return sceneToGLB(this as any, options);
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
// Authoring / compiler / headless USDZ export keeps the full animated writer.
installUsdzAnimExt();

const stripUsdzLimits = (o?: import('./three-convert').USDZOptions) =>
  o != null ? {...o, limits: undefined} : o;
const safeGenerateUSDZ = (
  s: Parameters<typeof generateUSDZ>[0],
  o?: Parameters<typeof generateUSDZ>[1],
) => generateUSDZ(s, stripUsdzLimits(o));
const safeGlbToUSDZ = (
  s: Parameters<typeof glbToUSDZ>[0],
  o?: Parameters<typeof glbToUSDZ>[1],
) => glbToUSDZ(s, stripUsdzLimits(o));

export {
  safeGenerateUSDZ as generateUSDZ,
  safeGlbToUSDZ as glbToUSDZ,
  sceneToCanvas3D,
  sceneToGLB,
  sceneToUSDZ,
};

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
        if (meshCount > securityLimits.maxMeshes) {
          fail('MESHES', securityLimits.maxMeshes, meshCount);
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
            if (totalVerts > securityLimits.maxVertices) {
              fail('VERTICES', securityLimits.maxVertices, totalVerts);
            }
          }
          if (geo.index) {
            const idxCount = finite('index', geo.index.count);
            totalIndices += idxCount;
            if (totalIndices > securityLimits.maxIndices) {
              fail('INDICES', securityLimits.maxIndices, totalIndices);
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
            const recordTex = (tex: unknown) => {
              if (!tex) return;
              textureObjs.add(tex);
              const img = (tex as {image?: unknown}).image;
              // Only read `source` without an image object: on CanvasTextures it
              // synthesizes + PNG-encodes pixels (defeats deferred presets).
              let src: unknown;
              if (!img || typeof img !== 'object') src = (tex as {source?: unknown}).source;
              textures.add(
                img && typeof img === 'object'
                  ? img
                  : typeof src === 'string' && src
                    ? src
                    : tex,
              );
            };
            for (const k of [
              'map',
              'normalMap',
              'roughnessMap',
              'metalnessMap',
              'emissiveMap',
              'aoMap',
              'lightMap',
              'bumpMap',
            ]) {
              recordTex((mat as Record<string, unknown>)[k]);
            }
            const lmMoods = (mat as {userData?: {xr?: {lightMapMoods?: unknown}}})
              .userData?.xr?.lightMapMoods;
            if (lmMoods && typeof lmMoods === 'object') {
              for (const entry of Object.values(lmMoods as Record<string, unknown>)) {
                const moodMap =
                  entry && typeof entry === 'object' && 'map' in entry
                    ? (entry as {map?: unknown}).map
                    : entry;
                recordTex(moodMap);
              }
            }
          }
        }
      }
    });

    if (textures.size > securityLimits.maxTextures) {
      fail('TEXTURES', securityLimits.maxTextures, textures.size);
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
        width > securityLimits.maxTextureDimension ||
        height > securityLimits.maxTextureDimension
      ) {
        fail(
          'TEXTURE_DIMENSION',
          securityLimits.maxTextureDimension,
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
  public setAnimationLoop(cb: ((time: number) => void) | null): this {
    if (typeof cb === 'function') {
      setRafCallback(cb, true);
    } else if (cb === null) {
      setRafCallback(null);
    }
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
    setCapturedScene(scene, camera);
    // Never recursively serialize or postMessage while stepping an animation bake / sim tick.
    if (isInStep()) {
      return;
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
        // Skip baking on the Canvas3D light-extraction pass so stateful loops / THREE.Clock
        // are only baked once by `exportSceneToGLB`.
        const payload = exportSceneToCanvas3D(scene as any, {
          bakeAnimations: false,
        });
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

const clockEpochs = new WeakMap<Clock, number>();

function readClockTimeMs(): number {
  const simMs = getSimTimeMs();
  if (simMs !== null) {
    return simMs;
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
    clockEpochs.set(this, getSimClockEpoch());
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
      const curEpoch = getSimClockEpoch();
      const newTime = readClockTimeMs();
      if (
        clockEpochs.get(this) !== curEpoch ||
        (getSimTimeMs() !== null && newTime < this.oldTime)
      ) {
        this.startTime = newTime;
        this.oldTime = newTime;
        this.elapsedTime = 0;
        clockEpochs.set(this, curEpoch);
      }
      diff = (newTime - this.oldTime) / 1000;
      this.oldTime = newTime;
      this.elapsedTime += diff;
    }
    return diff;
  }
}

export * from './sandbox-runner';
import {
  authorScriptRunner,
  buildSandboxWorkerSource,
  getSandboxEngineSource,
  getSandboxEngineSrc,
  getSandboxKitSrc,
  parseSandboxKits,
  setSandboxEngineSource,
  setSandboxEngineSrc,
  setSandboxKitSrc,
} from './sandbox-runner';

const unsupportedWarnings = new Set<string>();

export function warnUnsupported(feature: string, fallback: string): void {
  const msg = `${LOG_PREFIX_LOWER} ${feature} is unsupported; degraded to ${fallback}.`;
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

export const AnimationMixer = TrackedAnimationMixer;

export class RectAreaLight extends RawThree.RectAreaLight {
  constructor(
    color?: RawThree.ColorRepresentation,
    intensity?: number,
    width?: number,
    height?: number,
  ) {
    super(color, intensity, width, height);
    warnUnsupported('RectAreaLight', 'KHR_lights_punctual spot / USD RectLight');
    recordAuthorDiagnostic({
      code: 'TL114',
      severity: 'warning',
      symbol: 'RectAreaLight',
      message:
        'THREE.RectAreaLight is approximated as a flux-matched KHR_lights_punctual spot light in glTF and exported as a native RectLight in USDZ.',
      hint: 'Set light.userData.emitPanel = true (or options.rectAreaEmitPanel) to also emit a visible emissive panel.',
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
  'TSL',
  'TSLNode',
  'MeshStandardNodeMaterial',
  'MeshPhysicalNodeMaterial',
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

class StrictOrbitControls extends SafeOrbitControls {
  // tslint:disable-next-line:no-any
  constructor(camera?: any, domElement?: any) {
    super(camera, domElement, true);
  }
}

class StrictEffectComposer extends SafeEffectComposer {
  // tslint:disable-next-line:no-any
  constructor(renderer?: any, renderTarget?: any) {
    super(renderer, renderTarget, true);
  }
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
  OrbitControls: StrictOrbitControls,
  EffectComposer: StrictEffectComposer,
  RenderPass: SafeRenderPass,
  UnrealBloomPass: SafeUnrealBloomPass,
  Scene,
  WebGLRenderer,
  Clock,
  AnimationMixer,
  SceneQuotaValidator,
  exportSceneToCanvas3D,
  exportSceneToGLB,
  exportSceneToUSDZ,
  generateUSDZ: safeGenerateUSDZ,
  glbToUSDZ: safeGlbToUSDZ,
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
  // Never copy browser-only APIs from unaliased `RawThree` onto the frozen
  // export table so they always route through `UNSUPPORTED_BROWSER_APIS` -> TL111.
  if (Object.prototype.hasOwnProperty.call(UNSUPPORTED_BROWSER_APIS, key)) {
    continue;
  }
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
    if (OPTIONAL_PLUGIN_NAMESPACES.has(prop)) {
      return undefined;
    }
    if (Object.prototype.hasOwnProperty.call(UNSUPPORTED_BROWSER_APIS, prop)) {
      return getUnsupportedApiStub(prop, UNSUPPORTED_BROWSER_APIS[prop]!);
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

/**
 * Self-contained installer function extending the authoring `THREE` namespace
 * and shared plugin registry (e.g. a domain kit like `installArchitectureKit`
 * or a third-party procedural geometry pack).
 */
export type CompilerExtensionInstaller = (
  // tslint:disable-next-line:no-any
  threeNs: any,
  // tslint:disable-next-line:no-any
  reg: any,
) => void;

const appliedAuthorExtensions = new WeakSet<CompilerExtensionInstaller>();

/**
 * Registers and immediately installs a pluggable authoring extension / domain
 * kit onto `THREE` and the shared registry (idempotent per installer function).
 * Throws if called after the shared registry has been frozen by sandbox lockdown.
 */
export function registerCompilerExtension(
  installer: CompilerExtensionInstaller,
): void {
  if (typeof installer !== 'function') {
    throw new TypeError(
      'registerCompilerExtension: installer must be a function',
    );
  }
  const reg = getSharedRegistry();
  if (
    Object.isFrozen(reg) ||
    (reg.authorNamespace && Object.isFrozen(reg.authorNamespace))
  ) {
    throw new Error(
      'registerCompilerExtension: cannot register extensions after sandbox hardening',
    );
  }
  if (!appliedAuthorExtensions.has(installer)) {
    appliedAuthorExtensions.add(installer);
    try {
      installer(THREE, reg);
    } catch (err) {
      appliedAuthorExtensions.delete(installer);
      throw err;
    }
  }
  registerWorkerExtensionInstaller(installer);
}

/** Replays any queued `workerExtensionInstallers` not yet applied to `THREE`. */
export function applyPendingCompilerExtensions(): void {
  const reg = getSharedRegistry();
  const installers = reg.workerExtensionInstallers;
  if (!installers) return;
  for (const installer of installers) {
    if (!appliedAuthorExtensions.has(installer)) {
      appliedAuthorExtensions.add(installer);
      try {
        installer(THREE, reg);
      } catch (err) {
        appliedAuthorExtensions.delete(installer);
        throw err;
      }
    }
  }
}

const sharedRegForAuthor = getSharedRegistry();
sharedRegForAuthor.threeNamespace = THREE;
// Shared with the procedural add-on's CanvasTexture (also inside sandboxes,
// where its installer is serialized and must not import modules itself).
sharedRegForAuthor.encodeRgbaPng = encodeRgbaToPngDataUri;
// Exposed BEFORE replaying pre-registered kit installers so kits loaded prior
// to `three-author` see `validateKitOptions` immediately.
sharedRegForAuthor.validateKitOptions = validateKitOptions;
applyPendingCompilerExtensions();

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
// One-shot worker bootstrap setter: invoked once by `sandboxWorkerMain` and
// immediately deleted & locked off `self` (and its prototype chain) before any
// untrusted scene script runs. `compiler-bundle.ts` replaces this with its own
// `assertNotInUserScript`-guarded host setter for warm Boa/Node VMs.
if (
  typeof globalRoot.document === 'undefined' &&
  typeof globalRoot.__three_live_set_limits__ === 'undefined'
) {
  let applied = false;
  globalRoot.__three_live_set_limits__ = (
    overrides?: Partial<RuntimeSecurityLimits>,
  ) => {
    if (applied) return;
    applied = true;
    configureSecurityLimits(overrides);
  };
}
// One-shot worker bootstrap hook bundle: captured by `sandboxWorkerMain` and
// immediately revoked & locked off `self` before any untrusted script runs.
if (
  typeof globalRoot.document === 'undefined' &&
  typeof globalRoot.__three_live_worker_hooks__ === 'undefined'
) {
  globalRoot.__three_live_worker_hooks__ = Object.freeze({
    getSimTimeMs,
    setSimTimeMs,
    resolveActiveScene: (s?: unknown) =>
      resolveActiveScene(s, () => new Scene()),
    // `proceduralTextures: 'defer'` -> zero-rasterize ProceduralTexture presets.
    setProceduralTexturesMode: (mode: unknown) => {
      const st = getProceduralRunState();
      if (st) st.proceduralTexturesMode = mode === 'defer' ? 'defer' : 'embed';
    },
  });
}
if (
  typeof globalRoot.requestAnimationFrame !== 'function' ||
  typeof window === 'undefined'
) {
  const rafShim = Object.freeze((cb?: unknown) => {
    if (isInStep()) return 0;
    if (typeof cb === 'function' && !getRafCallback()) {
      setRafCallback(cb as (timeMs: number) => unknown, true);
    }
    warnUnsupported('requestAnimationFrame', 'single-frame static evaluation');
    return 0;
  });
  const cafShim = Object.freeze(() => {});
  try {
    globalRoot.requestAnimationFrame = rafShim;
  } catch {}
  try {
    globalRoot.cancelAnimationFrame = cafShim;
  } catch {}
} else if (typeof globalRoot.cancelAnimationFrame !== 'function') {
  globalRoot.cancelAnimationFrame = Object.freeze(() => {});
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

if (!getSharedRegistry().tslNonPbrLowerer) {
  getSharedRegistry().tslNonPbrLowerer = lowerNonPbrMaterialToTsl;
}
installCallbackTracer(getSharedRegistry());
installAnimateToInteractivity(getSharedRegistry());

if (typeof ENABLE_SERVER_EXTRACT !== 'undefined' && ENABLE_SERVER_EXTRACT) {
  getSharedRegistry().validateXRTraits = validateXRTraits;
  // Native GLB/USDZ exports carry the full canonical spatial trait set and core Layer 3
  // authoring extensions (CAD/IK/LOD/procedural/TSL). Layer 4 domain kits are pluggable
  // via `registerCompilerExtension()` / `registerPlugin()` (e.g. `three-live-kits.min.js`).
  registerXRTraitSerializer();
  registerSimTraitSchema();
  installCadExtension(THREE, getSharedRegistry());
  installIKExtension(THREE, getSharedRegistry());
  installLodExtension(THREE, getSharedRegistry());
  installProceduralExtension(THREE, getSharedRegistry());
  installProceduralView();
  installTslExtension(THREE, getSharedRegistry());
  applyPendingCompilerExtensions();
  getSharedRegistry().tslUsdzSerializer = serializeTslToUsda;
  getSharedRegistry().glslToTsl = compileGlslToTsl;
  getSharedRegistry().tslPbrBaker = bakeTslFallbackPbr;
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
    resetCompilerState();
    // New procedural run epoch: never hand the previous script's Texture objects out.
    const pr = getProceduralRunState();
    if (pr) {
      pr.proceduralRunEpoch++;
      // Warm realm: keep the private preset pixel memo across compiles.
      pr.retainPixels = true;
    }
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
  Object.defineProperty(globalRoot, '__three_live_has_raf_cb__', {
    value: Object.freeze(() => typeof getRafCallback() === 'function'),
    writable: false,
    configurable: false,
  });
  const stepJsFn = function (elapsedSec: number, dtSec: number): void {
    setSimTimeMs(elapsedSec * 1000);
    setInStep(true);
    try {
      const fireSelect = !wasInteractivityFired() && elapsedSec >= 0.15;
      if (fireSelect) setInteractivityFired(true);
      const seenInter = new Set<object>();
      const activeScene = resolveActiveScene(
        globalRoot.scene,
        () => defaultScene,
      );
      activeScene?.traverse?.((n: any) => {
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
      const rafCb = getRafCallback();
      if (typeof rafCb === 'function') {
        rafCb(getRafIsMs() ? elapsedSec * 1000 : elapsedSec);
      } else if (typeof globalRoot.animate === 'function') {
        const takesDt =
          Boolean(globalRoot.__three_live_animate_takes_dt__) ||
          detectAnimateTakesDt(globalRoot.animate);
        if (takesDt) {
          globalRoot.animate(dtSec, elapsedSec);
        } else {
          globalRoot.animate(elapsedSec, dtSec);
        }
      }
    } finally {
      setInStep(false);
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
  const toSafeJsonRaw = function (
    value: unknown,
    names?: Map<object, string>,
  ): any {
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
        if (v.name) return v.name;
        let n = names?.get(v);
        if (!n) {
          n = `Node_ref_${++autoNodeId}`;
          if (names) names.set(v, n);
          else v.name = n;
        }
        return n;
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

  /** The glTF node cap enforced by the Rust engine (`maxMeshes * 4`). */
  const maxRawNodes = () => securityLimits.maxMeshes * 4;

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

  // `{trace: false}` skips interactivity callback tracing (which invokes user
  // handlers) and avoids mutating unnamed `Object3D.name` or rasterizing lazy
  // deferred procedural textures, so the scene stays pristine for GLB export.
  const extractSceneRawFn = function (opts?: {trace?: boolean}) {
    const autoNames =
      opts?.trace === false ? new Map<object, string>() : undefined;
    const toSafeJson = (v: unknown) => toSafeJsonRaw(v, autoNames);
    const rawMeshes: any[] = [];
    const materials: any[] = [];
    const lights: any[] = [];
    const autoLmMats: Array<{
      matIdx: number;
      autoBase: boolean;
      autoMoods: string[];
      moods: Record<string, {texture: string; tex_coord: number; intensity: number}> | null;
    }> = [];

    const materialRefs: RawThree.Material[] = [];
    let rawBakedShaderTexCount = 0;
    // SHADE-10 / SHADE-R-7: same rule as sceneToGLB -- when nothing can step
    // the scene (no rAF / animate() / interactivity.update), no uniform can
    // advance, so conventional time-uniform names keep their static values.
    let rawSceneAnimates =
      typeof getRafCallback() === 'function' ||
      typeof globalRoot.animate === 'function';
    if (!rawSceneAnimates) {
      const activeForTime = resolveActiveScene(
        globalRoot.scene,
        () => defaultScene,
      );
      if (typeof activeForTime?.userData?.animate === 'function') {
        rawSceneAnimates = true;
      }
      activeForTime?.traverse?.((n: any) => {
        if (typeof n?.userData?.interactivity?.update === 'function') {
          rawSceneAnimates = true;
        }
      });
    }
    const maxRawBakedShaderTex =
      securityLimits.maxBakedShaderTextures > 0
        ? securityLimits.maxBakedShaderTextures
        : 8;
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
          const img = r.image;
          if (
            autoNames &&
            img &&
            typeof img === 'object' &&
            Object.getOwnPropertyDescriptor(img, '_data')?.get
          ) {
            let k = autoNames.get(img);
            if (!k) autoNames.set(img, (k = `tl:${autoNames.size}`));
            return k;
          }
          if (typeof r.source === 'string' && r.source) return r.source;
          if (typeof img === 'string' && img) return img;
          if (img && typeof img.toDataURL === 'function') {
            try {
              const d = img.toDataURL('image/png');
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
        const lmObj = (m as unknown as {lightMap?: {channel?: unknown}}).lightMap;
        const lmUri = tUri(lmObj);
        const lmRawInt = (m as unknown as {lightMapIntensity?: unknown}).lightMapIntensity;
        const lmIntensity =
          typeof lmRawInt === 'number' && Number.isFinite(lmRawInt)
            ? Math.max(0, lmRawInt)
            : 1;
        const lmExplicitCh =
          typeof lmObj?.channel === 'number' &&
          Number.isInteger(lmObj.channel) &&
          lmObj.channel > 0
            ? lmObj.channel
            : null;
        const lmTexCoord = lmExplicitCh ?? 1;
        const lmAutoBase = Boolean(lmUri) && lmTexCoord === 1;
        const rawLmMoods = (
          m as unknown as {userData?: {xr?: {lightMapMoods?: unknown}}}
        ).userData?.xr?.lightMapMoods;
        let lmMoodsMap: Record<
          string,
          {texture: string; tex_coord: number; intensity: number}
        > | null = null;
        const lmAutoMoods: string[] = [];
        if (rawLmMoods && typeof rawLmMoods === 'object' && !Array.isArray(rawLmMoods)) {
          let count = 0;
          for (const [mName, entry] of Object.entries(
            rawLmMoods as Record<string, unknown>,
          )) {
            if (
              count >= 16 ||
              !mName ||
              mName === '__proto__' ||
              mName === 'constructor' ||
              mName === 'prototype'
            ) {
              continue;
            }
            const eObj =
              entry && typeof entry === 'object'
                ? (entry as {map?: unknown; texCoord?: unknown; intensity?: unknown})
                : null;
            const moodTex = eObj && 'map' in eObj ? eObj.map : entry;
            const moodUri = tUri(moodTex);
            if (!moodUri) continue;
            const tc =
              typeof eObj?.texCoord === 'number' &&
              Number.isInteger(eObj.texCoord) &&
              eObj.texCoord >= 0
                ? eObj.texCoord
                : typeof (moodTex as {channel?: unknown})?.channel === 'number' &&
                    Number.isInteger((moodTex as {channel?: unknown}).channel) &&
                    ((moodTex as {channel?: number}).channel as number) > 0
                  ? ((moodTex as {channel: number}).channel)
                  : 1;
            const mi = eObj?.intensity;
            const mInt =
              typeof mi === 'number' && Number.isFinite(mi)
                ? Math.max(0, mi)
                : lmIntensity;
            if (!lmMoodsMap) lmMoodsMap = Object.create(null);
            lmMoodsMap![mName] = {texture: moodUri, tex_coord: tc, intensity: mInt};
            if (tc === 1) lmAutoMoods.push(mName);
            count++;
          }
        }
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
        let tslGraph: Record<string, unknown> | null | undefined = (
          mat as {_serializeTslGraph?: () => Record<string, unknown> | null}
        )._serializeTslGraph?.();
        let matBaseColor: [number, number, number, number] = [
          m.color?.r ?? 1,
          m.color?.g ?? 1,
          m.color?.b ?? 1,
          m.opacity !== undefined ? m.opacity : 1.0,
        ];
        let matMetallic = m.metalness !== undefined ? m.metalness : 0.0;
        let matRoughness = m.roughness !== undefined ? m.roughness : 0.5;
        let matAlphaBlend = Boolean(
          m.transparent || (m.opacity ?? 1) < 1 || (m as any).opacityNode,
        );
        let matBaseTex: string | null = mapUrl || null;
        let matMrTex: string | null = mrUri || null;
        let matEmFactor: [number, number, number] = emFactor;
        let matEmTex: string | null = emUri || null;

        if (
          !tslGraph &&
          (m.isShaderMaterial ||
            m.isRawShaderMaterial ||
            mat.type === 'ShaderMaterial' ||
            mat.type === 'RawShaderMaterial')
        ) {
          const sym =
            m.isRawShaderMaterial || mat.type === 'RawShaderMaterial'
              ? 'RawShaderMaterial'
              : 'ShaderMaterial';
          if (hasTranspilableGlslSource(m.vertexShader, m.fragmentShader)) {
            const res = compileGlslToTsl({
              vertexShader: m.vertexShader,
              fragmentShader: m.fragmentShader,
              uniforms: m.uniforms,
              transparent: Boolean(m.transparent),
              additive: m.blending === 2,
              materialLabel: mat.name || sym,
              maxSourceChars: securityLimits.maxGlslSourceChars,
              maxUnroll: securityLimits.maxGlslUnroll,
              defines: m.defines,
              rawShader: sym === 'RawShaderMaterial',
              glslVersion: m.glslVersion ?? null,
              ...(rawSceneAnimates ? {} : {timeUniformNames: []}),
            });
            if (res.ok) {
              tslGraph = res.graph as unknown as Record<string, unknown>;
              if (res.hasOpacity) matAlphaBlend = true;
              recordAuthorDiagnostic({
                code: 'TL115',
                severity: 'warning',
                symbol: sym,
                message: `Transpiled GLSL ${sym} '${mat.name || sym}' to cross-platform THREE.TSL.`,
                hint: 'Author THREE.TSL node materials directly for full live uniform control.',
              });
              // SHADE-16: name the lossy portable fallbacks.
              const bakeMode = classifyTslGraphForBake(res.validated).mode;
              const lossy: string[] = [
                ...(res.hasPosition
                  ? ['vertex displacement is carried only by extras.tsl outputs.position (plain glTF viewers render the undisplaced mesh; USDZ keeps only the normal component and RealityKit ignores it)']
                  : []),
                ...(res.usesTime ? ['the portable fallback texture/factor is frozen at t = 0'] : []),
                ...(bakeMode === 'factor-probe' && res.graph.nodes.some((n) => n.op === 'builtin' && n.name !== 'uv' && n.name !== 'time')
                  ? ['the view/normal/position-dependent shading is averaged into a single portable baseColorFactor']
                  : []),
              ];
              for (let li = 0; li < lossy.length; li++) {
                recordAuthorDiagnostic({
                  code: 'TL115',
                  severity: 'warning',
                  symbol: `${sym}.fallback${li}`,
                  message: `GLSL ${sym} '${mat.name || sym}': ${lossy[li]}.`,
                  hint: 'Viewers that evaluate extras.tsl render the shader exactly.',
                });
              }
              for (let ni = 0; ni < res.notes.length; ni++) {
                recordAuthorDiagnostic({
                  code: 'TL115',
                  severity: 'warning',
                  symbol: `${sym}.note${ni}`,
                  message: `GLSL ${sym} '${mat.name || sym}': ${res.notes[ni]}`,
                  hint: 'Author THREE.TSL node materials directly for exact control.',
                });
              }
              const baked = bakeTslFallbackPbr(res.graph, res.validated, {
                baseColor: matBaseColor,
                baseRoughness: matRoughness,
                baseMetallic: matMetallic,
                allowTextures: rawBakedShaderTexCount < maxRawBakedShaderTex,
              });
              if (baked) {
                if (
                  baked.baseColorUri &&
                  !matBaseTex &&
                  rawBakedShaderTexCount < maxRawBakedShaderTex
                ) {
                  matBaseTex = baked.baseColorUri;
                  matBaseColor = [1, 1, 1, 1];
                  rawBakedShaderTexCount++;
                } else if (baked.baseColorFactor && !matBaseTex) {
                  matBaseColor = baked.baseColorFactor;
                }
                if (
                  baked.metallicRoughnessUri &&
                  !matMrTex &&
                  rawBakedShaderTexCount < maxRawBakedShaderTex
                ) {
                  matMrTex = baked.metallicRoughnessUri;
                  matRoughness = 1;
                  matMetallic = 1;
                  rawBakedShaderTexCount++;
                } else {
                  if (typeof baked.roughnessFactor === 'number') {
                    matRoughness = baked.roughnessFactor;
                  }
                  if (typeof baked.metalnessFactor === 'number') {
                    matMetallic = baked.metalnessFactor;
                  }
                }
                if (
                  baked.emissiveUri &&
                  !matEmTex &&
                  rawBakedShaderTexCount < maxRawBakedShaderTex
                ) {
                  matEmTex = baked.emissiveUri;
                  matEmFactor = [1, 1, 1];
                  rawBakedShaderTexCount++;
                } else if (baked.emissiveFactor) {
                  matEmFactor = baked.emissiveFactor;
                }
              }
            } else {
              recordAuthorDiagnostic({
                code: 'TL117',
                severity: 'warning',
                symbol: sym,
                message: `${sym} GLSL could not be transpiled (${res.stage} line ${res.line}, '${res.construct}'): ${res.reason}. Retained PBR fallback.`,
                hint: 'Use loop-free GLSL (no samplers/dFdx/discard/dynamic loops) or author THREE.TSL directly.',
              });
            }
          }
        }
        const posCh = (t: unknown): number => {
          const c = (t as {channel?: unknown} | null)?.channel;
          return typeof c === 'number' && Number.isInteger(c) && c > 0 ? c : 0;
        };
        const rawAlphaTest =
          typeof m.alphaTest === 'number' && Number.isFinite(m.alphaTest) ? m.alphaTest : 0;
        const matAlphaMask = !matAlphaBlend && rawAlphaTest > 0;
        const matAlphaCutoff = matAlphaMask ? Math.max(0, Math.min(1, rawAlphaTest)) : 0.5;
        materials.push({
          name: mat.name || `Material_${materials.length}`,
          base_color: matBaseColor,
          metallic: matMetallic,
          roughness: matRoughness,
          double_sided:
            m.side !== undefined
              ? m.side === 2
              : Boolean(m.doubleSided ?? false),
          alpha_blend: matAlphaBlend,
          alpha_mask: matAlphaMask,
          alpha_cutoff: matAlphaCutoff,
          base_color_texture: matBaseTex,
          base_color_tex_coord: posCh(m.map),
          metallic_roughness_texture: matMrTex,
          metallic_roughness_tex_coord: posCh(m.roughnessMap || m.metalnessMap),
          normal_texture: normUri || null,
          normal_tex_coord: posCh(m.normalMap || m.bumpMap),
          normal_scale: normScale,
          emissive_factor: matEmFactor,
          emissive_texture: matEmTex,
          emissive_tex_coord: posCh(m.emissiveMap),
          occlusion_texture: aoUri || null,
          occlusion_tex_coord: posCh(m.aoMap),
          occlusion_strength: aoStrength,
          lightmap_texture: lmUri || null,
          lightmap_tex_coord: lmTexCoord,
          lightmap_intensity: lmIntensity,
          lightmap_role: (() => {
            const xr = (m as unknown as {userData?: {xr?: {lightMapRole?: unknown; light_map_role?: unknown}}}).userData?.xr;
            const raw = xr?.lightMapRole ?? xr?.light_map_role;
            if (typeof raw !== 'string') return null;
            const s = raw.trim().toLowerCase().replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '');
            return s === 'sky-ambient' || s === 'skyambient'
              ? 'sky-ambient'
              : s === 'electric' || s === 'combined'
                ? s
                : null;
          })(),
          lightmap_moods_json: lmMoodsMap ? JSON.stringify(lmMoodsMap) : null,
          clearcoat: m.clearcoat || 0.0,
          clearcoat_roughness: m.clearcoatRoughness || 0.0,
          transmission: m.transmission || 0.0,
          ior: m.ior !== undefined ? m.ior : 1.5,
          thickness: m.thickness || 0.0,
          env_map_intensity:
            typeof m.envMapIntensity === 'number' &&
            Number.isFinite(m.envMapIntensity) &&
            Math.abs(m.envMapIntensity - 1) > 1e-4
              ? Math.max(0, m.envMapIntensity)
              : null,
          tsl_json: tslGraph ? JSON.stringify(tslGraph) : null,
        });
        idx = materials.length - 1;
        if (lmAutoBase || lmAutoMoods.length > 0) {
          autoLmMats.push({
            matIdx: idx,
            autoBase: lmAutoBase,
            autoMoods: lmAutoMoods,
            moods: lmMoodsMap,
          });
        }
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
      targetCh = 0,
      hasUv1 = false,
    ): ArrayLike<number> | null => {
      if (!uvs || !mat) return uvs;
      const m = mat as unknown as Record<string, unknown>;
      // First non-identity transform targeting `targetCh`, in `materialTextureTransform` order.
      let xf: ReturnType<typeof textureTransformOf> = null;
      for (const t of [
        m['map'],
        m['roughnessMap'] || m['metalnessMap'],
        m['normalMap'] || m['bumpMap'],
        m['aoMap'],
        m['emissiveMap'],
      ]) {
        const rawCh = (t as {channel?: unknown} | null)?.channel;
        const ch = typeof rawCh === 'number' && Number.isInteger(rawCh) && rawCh > 0 ? rawCh : 0;
        if (ch !== targetCh) continue;
        xf = textureTransformOf(t);
        if (xf) break;
      }
      if (!xf && m['lightMap']) {
        const rawLmCh = (m['lightMap'] as {channel?: unknown}).channel;
        const lmCh =
          typeof rawLmCh === 'number' && Number.isInteger(rawLmCh) && rawLmCh > 0
            ? rawLmCh
            : hasUv1
              ? 1
              : 0;
        if (lmCh === targetCh) {
          xf = textureTransformOf(m['lightMap']);
        }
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
    const rawNodeObjects: any[] = [];
    const pendingRawWm: Array<{
      nodeIdx: number;
      meshIdx: number;
      origUvs: ArrayLike<number> | null;
      specs: Array<WorldMetricUvSpec | null>;
      groupMats: Array<Material | null>;
    }> = [];
    const variantNames: string[] = [];
    /** Per-node `userData.interactivity`, kept off `rawNodes` (read by Rust). */
    const nodeInteractivity: unknown[] = [];
    let anyNodeInteractivity = false;
    const activeScene = resolveActiveScene(
      globalRoot.scene,
      () => defaultScene,
    );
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
      const rawNodeCap = maxRawNodes();
      let count = 0;
      while (pending.length > 0 && count <= rawNodeCap) {
        const n = pending.pop();
        if (!(n instanceof Object3D) || counted.has(n)) continue;
        counted.add(n);
        count++;
        if (Array.isArray(n.children)) {
          for (const c of n.children) pending.push(c);
        }
      }
      if (count > rawNodeCap) {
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
    const worldOf = (idx: number, includeScene = true): Matrix4 => {
      const chain: number[] = [];
      for (
        let i = idx;
        i >= 0 && chain.length <= rawNodes.length;
        i = rawNodes[i].parent
      ) {
        chain.push(i);
      }
      const world = includeScene ? sceneWorld.clone() : new Matrix4();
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
          const origRawUvs = geo.attributes.uv ? geo.attributes.uv.array : null;
          const primaryMatRef =
            primaryMatIdx === null ? null : (materialRefs[primaryMatIdx] ?? null);
          const uv1Attr = geo.attributes.uv1 ?? geo.attributes.uv2;
          const origRawUvs1: ArrayLike<number> | null =
            uv1Attr?.array &&
            (uv1Attr.itemSize === undefined || uv1Attr.itemSize === 2)
              ? uv1Attr.array
              : null;
          const hasUv1 = Boolean(origRawUvs1);
          const rawUvs1 = rawUvsWithTransform(origRawUvs1, primaryMatRef, 1, hasUv1);
          rawMeshes.push({
            name: autoNames?.get(node) || node.name || `Mesh_${rawMeshes.length}`,
            raw_positions: posAttr.array,
            raw_normals: geo.attributes.normal
              ? geo.attributes.normal.array
              : null,
            raw_uvs: rawUvsWithTransform(origRawUvs, primaryMatRef, 0, hasUv1),
            raw_uvs1: rawUvs1,
            raw_colors: rawColors,
            raw_indices: geo.index ? geo.index.array : null,
            raw_groups: rawGroups,
            vertex_count: posAttr.count,
            material_index: primaryMatIdx,
            variant_mappings_json: variantMappingsJson,
          });
          const isTriMesh =
            !(node as any).isPoints &&
            !(node as any).isLine &&
            !(node as any).isLineSegments &&
            !(node as any).isLineLoop;
          if (isTriMesh) {
            const specs = activeMats.map((am) =>
              resolveWorldMetricUvSpec(node, geo, am),
            );
            if (specs.some((s) => s !== null)) {
              pendingRawWm.push({
                nodeIdx: rawNodes.length,
                meshIdx,
                origUvs: origRawUvs,
                specs,
                groupMats: activeMats.map((am) =>
                  am instanceof Material ? am : null,
                ),
              });
            }
          }
        }
      }

      const safeXR = withAITextureKey(toSafeJson(node.userData?.xr), node);
      // `sceneToCanvas3D` only serializes truthy `userData.xr`.
      const hasXR = Boolean(node.userData?.xr) && safeXR !== null;
      const safeAsset = toSafeJson(node.userData?.asset);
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
        name: (
          autoNames?.get(node) ||
          (typeof node.name === 'string' ? node.name : '')
        ).slice(0, 1024),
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
        asset_json:
          safeAsset && typeof safeAsset === 'object' && !Array.isArray(safeAsset)
            ? JSON.stringify(safeAsset)
            : null,
        interactivity_events_json:
          interEvents.length > 0 ? JSON.stringify(interEvents) : null,
        interactivity_raw_json:
          inter &&
          typeof inter === 'object' &&
          Object.keys(inter as Record<string, unknown>).length > 0
            ? JSON.stringify(inter)
            : null,
        ...(node.userData?.__tlAOTarget === 1 ? {ao_target: true} : {}),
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
      rawNodeObjects.push(node);
      nodeInteractivity.push(inter);
      if (inter) anyNodeInteractivity = true;
      // One past the Rust cap is enough for it to reject the scene; stop
      // walking so a huge hierarchy is not serialized just to be refused.
      if (rawNodes.length > maxRawNodes()) break;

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
          node_index: nodeIdx,
        };
        const rawDecay = (node as any).decay;
        if (typeof rawDecay === 'number' && Number.isFinite(rawDecay) && rawDecay >= 0) {
          lightEntry.decay = Math.min(4, rawDecay);
        }
        const lxr = node.userData?.xr;
        if (lxr && typeof lxr === 'object' && !Array.isArray(lxr)) {
          const rawRole =
            lxr.role ??
            (lxr.lighting && typeof lxr.lighting === 'object' ? lxr.lighting.role : undefined) ??
            lxr.lightRole ??
            lxr.emissiveRole;
          if (typeof rawRole === 'string' && rawRole.trim()) {
            lightEntry.role = rawRole.trim().toLowerCase().slice(0, 64);
          }
          if (lxr.moods && typeof lxr.moods === 'object' && !Array.isArray(lxr.moods)) {
            const safeLM = toSafeJson(lxr.moods);
            if (safeLM && typeof safeLM === 'object') {
              lightEntry.moods_json = JSON.stringify(safeLM);
            }
          }
        }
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
            const local = new Matrix4();
            for (let ci = chain.length - 1; ci >= 0; ci--) {
              const cObj = chain[ci]!;
              // Read-only: honor hand-set matrices (matrixAutoUpdate = false).
              m.multiply(
                cObj.matrixAutoUpdate === false
                  ? cObj.matrix
                  : local.compose(cObj.position, cObj.quaternion, cObj.scale),
              );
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
    // Run scene lowering audit first so node-attributed diagnostics (including
    // `TL210`/`TL211` kit warnings) keep their `nodeName`; skip `TL201`/`TL202`
    // here because the per-node `validateXRTraits(parsedXR, nodeLabel)` loop
    // below emits the full canonical XR schema diagnostics with resolved names.
    for (const d of auditSceneForLowering(activeScene)) {
      if ((d.code === 'TL201' || d.code === 'TL202') && !d.symbol?.startsWith('bookmark')) continue;
      seenAuthorDiagSymbols.add(`${d.code}|${d.symbol ?? ''}`);
      pushDiag(
        d.code,
        d.message,
        d.hint ?? '',
        d.nodeName,
        d.severity === 'error' ? 'error' : 'warning',
      );
    }
    for (const d of getAuthorDiagnostics()) {
      const symKey = `${d.code}|${d.symbol ?? ''}`;
      if (d.symbol && seenAuthorDiagSymbols.has(symKey)) continue;
      seenAuthorDiagSymbols.add(symKey);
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

    let hasFnCb = false;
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

      validateNodeMaterialUvs(
        rawNodeObjects[i],
        nodeLabel,
        (code, msg, hint) => pushDiag(code, msg, hint, nodeLabel),
        parsedXR === null,
      );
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
          'cycleStates',
          'playAnimation',
          'stopAnimation',
          'toggleAnimation',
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
                'Supported interactivity actions: interpolate, toggleTransform, setProperty, toggleVisibility, cycleMaterialColor, playAnimation, stopAnimation, toggleAnimation, sendEvent.',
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
        const liveInter = rawNodeObjects[i]?.userData?.interactivity as
          | Record<string, unknown>
          | undefined;
        const CALLBACK_TRIGGERS = new Set([
          'onSelect',
          'onClick',
          'toggle',
          'onActivate',
          'onHoverIn',
          'onHoverOut',
          'update',
        ]);
        const hasLiveCallback = Boolean(
          liveInter &&
            typeof liveInter === 'object' &&
            !Array.isArray(liveInter) &&
            Array.from(CALLBACK_TRIGGERS).some((ck) => {
              const fn = typeof liveInter[ck] === 'function';
              if (fn && ck !== 'update') hasFnCb = true;
              return fn;
            }),
        );
        for (const key of Object.keys(interObj)) {
          if (!VALID_TRIGGERS.has(key)) {
            if (hasLiveCallback) {
              continue;
            }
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
    let traceSkipped = false;
    if (anyNodeInteractivity || hasSceneGraph) {
      const nodeStubs = rawNodes.map((n, i) => ({
        name: n.name,
        ...(n.mesh >= 0 ? {mesh: n.mesh} : {}),
        ...(isDefault(n.translation, [0, 0, 0])
          ? {}
          : {translation: n.translation}),
        ...(isDefault(n.rotation, [0, 0, 0, 1])
          ? {}
          : {rotation: n.rotation}),
        ...(isDefault(n.scale, [1, 1, 1]) ? {} : {scale: n.scale}),
        ...(n.visible === false
          ? {extensions: {KHR_node_visibility: {visible: false}}}
          : {}),
        extras: nodeInteractivity[i]
          ? {interactivity: nodeInteractivity[i]}
          : undefined,
      }));
      const cbTracer = getSharedRegistry().traceInteractivityCallbacks;
      if (typeof cbTracer === 'function') {
        if (autoNames) {
          traceSkipped = hasFnCb;
        } else {
          cbTracer({
            scene: activeScene,
            nodeObjects: rawNodeObjects,
            gltfNodes: nodeStubs,
            materialObjects: materialRefs,
            gltfMaterials: materials,
            gltfAnimations: Array.isArray(activeScene.animations)
              ? activeScene.animations
              : [],
            budgetMs: Math.min(
              500,
              Math.max(50, Math.floor(securityLimits.maxExecTimeMs / 4)),
            ),
            recordDiagnostic: (d: {
              code: string;
              message: string;
              hint?: string;
              nodeName?: string;
            }) => {
              pushDiag(d.code, d.message, d.hint || '', d.nodeName);
            },
          });
        }
      }
      interactivityExt = compileInteractivityGraph(
        nodeStubs,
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

    if (pendingRawWm.length) {
      const aNames = new Set<string>();
      const trackRe =
        /(?:^|[./:])([^./:[\]]+)(?:\[([^\]]+)\])?\.(position|quaternion|rotation|scale|morphTargetInfluences)(?:\[[^\]]*\])?$/;
      for (const cl of (activeScene as any).animations || []) {
        for (const tr of cl?.tracks || []) {
          const m = typeof tr?.name === 'string' && trackRe.exec(tr.name);
          if (m) {
            aNames.add(m[1]!);
            if (m[2]) aNames.add(m[2]);
          }
        }
      }
      const synthCh: Array<{target: {node: number; path: string}}> = [];
      for (let i = 0; aNames.size && i < rawNodes.length; i++) {
        if (aNames.has(rawNodes[i].name)) synthCh.push({target: {node: i, path: 'translation'}});
      }
      const dynRaw = collectDynamicUvNodes(
        rawNodes,
        rawNodeObjects,
        synthCh.length ? [{channels: synthCh}] : undefined,
        interactivityExt,
      );
      let cumV = 0, cumI = 0;
      for (const m of rawMeshes) {
        cumV += m.vertex_count || 0;
        cumI += m.raw_indices?.length || 0;
      }
      for (const pw of pendingRawWm) {
        const rm = rawMeshes[pw.meshIdx], vc0 = rm?.vertex_count;
        if (!rm || vc0 > securityLimits.maxVertices || rm.raw_positions.length < vc0 * 3) continue;
        const pos = rm.raw_positions instanceof Float32Array ? rm.raw_positions : new Float32Array(rm.raw_positions);
        const norm = rm.raw_normals?.length >= vc0 * 3 ? rm.raw_normals : null;
        const uv1 = rm.raw_uvs1?.length >= vc0 * 2 ? rm.raw_uvs1 : null;
        const col: Float32Array | null = rm.raw_colors, si: ArrayLike<number> | null = rm.raw_indices;
        if (si) {
          let ok = true;
          for (let k = 0; k < si.length; k++) {
            const v = si[k]!;
            if ((v | 0) !== v || v < 0 || v >= vc0) { ok = false; break; }
          }
          if (!ok) continue;
        }
        // Ignore scene root transform to match glTF `resolveNodeWorldMatrices`.
        const wMat = worldOf(pw.nodeIdx, false).elements, isDyn = dynRaw[pw.nodeIdx] === 1;
        const rg: Uint32Array | null = rm.raw_groups;
        const vBudget = Math.max(0, securityLimits.maxVertices - (cumV - vc0));
        const iBudget = Math.max(0, securityLimits.maxIndices - (cumI - (si ? si.length : 0)));
        if (!rg) {
          const res = projectWorldMetricPrimitive(pos, norm, si, 0, vc0, wMat, isDyn, pw.specs[0]!, 3, vBudget);
          if (!res.remap) {
            rm.raw_uvs = rawUvsWithTransform(res.uvs, pw.groupMats[0], 0, Boolean(uv1));
            continue;
          }
          const n = res.vertexCount;
          const oP = new Float32Array(n * 3), oN = norm ? new Float32Array(n * 3) : null, oC = col ? new Float32Array(n * 3) : null, oU1 = uv1 ? new Float32Array(n * 2) : null;
          for (let k = 0; k < n; k++) {
            const ri = res.remap[k]!, ov = ri * 3, db = k * 3;
            oP[db] = pos[ov]!; oP[db + 1] = pos[ov + 1]!; oP[db + 2] = pos[ov + 2]!;
            if (oN && norm) { oN[db] = norm[ov]!; oN[db + 1] = norm[ov + 1]!; oN[db + 2] = norm[ov + 2]!; }
            if (oC && col) { oC[db] = col[ov]!; oC[db + 1] = col[ov + 1]!; oC[db + 2] = col[ov + 2]!; }
            if (oU1 && uv1) { oU1[k * 2] = uv1[ri * 2]!; oU1[k * 2 + 1] = uv1[ri * 2 + 1]!; }
          }
          rm.raw_positions = oP;
          if (oN) rm.raw_normals = oN;
          if (oC) rm.raw_colors = oC;
          if (oU1) rm.raw_uvs1 = oU1; else if (rm.raw_uvs1) rm.raw_uvs1 = null;
          rm.raw_uvs = rawUvsWithTransform(res.uvs, pw.groupMats[0], 0, Boolean(rm.raw_uvs1));
          if (res.indices) rm.raw_indices = res.indices;
          rm.vertex_count = n;
          cumV += n - vc0;
          cumI += (res.indices?.length || 0) - (si ? si.length : 0);
          continue;
        }
        const nRg = new Uint32Array(rg);
        const oP: number[] = [], oN: number[] = [], oC: number[] = [], oU: number[] = [], oU1: number[] = [], oI: number[] = [];
        for (let gi = 0; gi < rg.length >> 2; gi++) {
          const s = rg[gi * 4]!, c = rg[gi * 4 + 1]!, sp = pw.specs[gi], vO = oP.length / 3;
          const sl: ArrayLike<number> | null = si
            ? (ArrayBuffer.isView(si) && 'subarray' in si
                ? (si as Uint16Array | Uint32Array).subarray(s, s + c)
                : Array.prototype.slice.call(si, s, s + c))
            : null;
          let gRm: ArrayLike<number> | null = null, gUv: Float32Array, gIdx: ArrayLike<number> | null = null, n: number;
          if (sp) {
            const res = projectWorldMetricPrimitive(pos, norm, sl, sl ? 0 : s, c, wMat, isDyn, sp, 3, Math.max(0, vBudget - vO));
            gRm = res.remap; gUv = res.uvs; gIdx = res.indices ?? sl; n = res.vertexCount;
          } else {
            // Compact non-WM group vertices via remap table to preserve indexing.
            const gMap = new Map<number, number>(), rmL: number[] = [], idxL = new Uint32Array(c);
            for (let k = 0; k < c; k++) {
              const ov = sl ? sl[k]! : s + k;
              let nv = gMap.get(ov);
              if (nv === undefined) {
                if (vO + rmL.length + 1 > vBudget) {
                  throw new Error(`Scene exceeds maximum allowed vertices (${vO + rmL.length + 1}/${vBudget})`);
                }
                nv = rmL.length; gMap.set(ov, nv); rmL.push(ov);
              }
              idxL[k] = nv;
            }
            n = rmL.length; gRm = rmL; gIdx = idxL;
            gUv = new Float32Array(n * 2);
            if (pw.origUvs) for (let k = 0; k < n; k++) {
              const ov = rmL[k]! * 2;
              gUv[k * 2] = pw.origUvs[ov] ?? 0; gUv[k * 2 + 1] = pw.origUvs[ov + 1] ?? 0;
            }
          }
          if (vO + n > vBudget) {
            throw new Error(`Scene exceeds maximum allowed vertices (${vO + n}/${vBudget})`);
          }
          const xfUv = rawUvsWithTransform(gUv, pw.groupMats[gi], 0, Boolean(uv1)) || gUv;
          for (let k = 0; k < n; k++) {
            const ri = gRm ? gRm[k]! : (sl ? k : s + k), ov = ri * 3;
            oP.push(pos[ov]!, pos[ov + 1]!, pos[ov + 2]!);
            if (norm) oN.push(norm[ov]!, norm[ov + 1]!, norm[ov + 2]!);
            if (col) oC.push(col[ov]!, col[ov + 1]!, col[ov + 2]!);
            oU.push(xfUv[k * 2]!, xfUv[k * 2 + 1]!);
            if (uv1) oU1.push(uv1[ri * 2]!, uv1[ri * 2 + 1]!);
          }
          const ic = gIdx ? gIdx.length : n;
          if (oI.length + ic > iBudget) {
            throw new Error(`Scene exceeds maximum allowed indices (${oI.length + ic}/${iBudget})`);
          }
          nRg[gi * 4] = oI.length; nRg[gi * 4 + 1] = ic;
          for (let k = 0; k < ic; k++) oI.push((gIdx ? gIdx[k]! : k) + vO);
        }
        const tv = oP.length / 3;
        rm.raw_positions = new Float32Array(oP);
        if (norm) rm.raw_normals = new Float32Array(oN);
        if (col) rm.raw_colors = new Float32Array(oC);
        rm.raw_uvs = new Float32Array(oU);
        if (uv1) rm.raw_uvs1 = new Float32Array(oU1); else if (rm.raw_uvs1) rm.raw_uvs1 = null;
        rm.raw_indices = tv > 65535 ? new Uint32Array(oI) : new Uint16Array(oI);
        rm.raw_groups = nRg;
        rm.vertex_count = tv;
        cumV += tv - vc0;
        cumI += oI.length - (si ? si.length : 0);
      }
    }

    const activeControls = resolveOrbitControlsForScene(activeScene);
    if (activeControls) {
      activeControls.applyLookAt();
    }
    syncEffectComposersForScene(activeScene);
    const activeCam =
      activeControls?.camera ||
      getCapturedCamera() ||
      globalRoot.camera ||
      defaultCamera;
    const camTarget = activeControls
      ? activeControls.getTargetTuple()
      : activeCam.target
        ? [activeCam.target.x, activeCam.target.y, activeCam.target.z]
        : [0, 0, 0];
    const envXr: Record<string, unknown> = {};
    const axr = activeScene?.userData?.xr;
    const afog = activeScene?.fog;
    if (afog?.isFog || afog?.isFogExp2) {
      const col = afog.color?.getHexString
        ? '#' + String(afog.color.getHexString()).toLowerCase()
        : '#dbe8f2';
      const ah = axr?.fog?.autoMatchHorizon ? {autoMatchHorizon: true} : {};
      if (afog.isFogExp2) {
        const d =
          typeof afog.density === 'number' && Number.isFinite(afog.density)
            ? Math.max(0, Math.min(10, afog.density))
            : 0.01;
        envXr.fog = {type: 'exp2', color: col, density: d, ...ah};
      } else {
        const near =
          typeof afog.near === 'number' && Number.isFinite(afog.near)
            ? Math.max(0, Math.min(1e6, afog.near))
            : 10;
        const farRaw =
          typeof afog.far === 'number' && Number.isFinite(afog.far)
            ? Math.max(0, Math.min(1e6, afog.far))
            : Math.max(near + 1, 100);
        envXr.fog = {type: 'linear', color: col, near, far: Math.max(near + 0.01, farRaw), ...ah};
      }
    } else if (axr?.fog !== undefined && axr.fog !== null) {
      envXr.fog = toSafeJson(axr.fog);
    }
    if (axr?.sky !== undefined && axr.sky !== null) {
      envXr.sky = typeof axr.sky === 'string' ? {mode: axr.sky} : toSafeJson(axr.sky);
    }
    if (axr?.solar && typeof axr.solar === 'object' && !Array.isArray(axr.solar)) {
      envXr.solar = toSafeJson(axr.solar);
    }
    if (axr?.bloom !== undefined && axr.bloom !== null) {
      envXr.bloom = toSafeJson(axr.bloom);
    }
    if (autoLmMats.length > 0) {
      const matsWithUv1 = new Set<number>();
      for (const rm of rawMeshes) {
        if (!rm.raw_uvs1) continue;
        if (typeof rm.material_index === 'number') {
          matsWithUv1.add(rm.material_index);
        }
        if (rm.raw_groups) {
          for (let k = 0; k < rm.raw_groups.length; k += 4) {
            const gi = rm.raw_groups[k + 2];
            if (typeof gi === 'number' && gi !== 0xffffffff) {
              matsWithUv1.add(gi);
            }
          }
        }
        if (rm.variant_mappings_json) {
          try {
            for (const vm of JSON.parse(rm.variant_mappings_json)) {
              if (typeof vm?.material === 'number') matsWithUv1.add(vm.material);
            }
          } catch {}
        }
      }
      for (const item of autoLmMats) {
        const tc = matsWithUv1.has(item.matIdx) ? 1 : 0;
        const matRec = materials[item.matIdx];
        if (!matRec) continue;
        if (item.autoBase) matRec.lightmap_tex_coord = tc;
        if (item.moods && item.autoMoods.length > 0) {
          for (const mk of item.autoMoods) item.moods[mk]!.tex_coord = tc;
          matRec.lightmap_moods_json = JSON.stringify(item.moods);
        }
      }
    }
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
      moods_json:
        activeScene?.userData?.xr?.moods &&
        typeof activeScene.userData.xr.moods === 'object' &&
        !Array.isArray(activeScene.userData.xr.moods)
          ? JSON.stringify(toSafeJson(activeScene.userData.xr.moods))
          : null,
      env_xr_json: Object.keys(envXr).length > 0 ? JSON.stringify(envXr) : null,
      diagnostics_json:
        diagnostics.length > 0 ? JSON.stringify(diagnostics) : null,
      ...(traceSkipped ? {trace_skipped: true} : {}),
      camera: {
        fov: activeCam.fov || 45,
        position: activeCam.position
          ? [activeCam.position.x, activeCam.position.y, activeCam.position.z]
          : [0, 2, 5],
        target: camTarget,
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
