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
 * @fileoverview Unified Plugin Architecture for Three-Live.
 * Provides extensible hooks across lifecycle, glTF parsing, shaders, and rendering.
 */

import {LOG_PREFIX_LOWER, SHARED_REGISTRY_KEY} from './brand';
import type {
  CapabilityDeniedDetail,
  checkHostCapability,
  ThreeLiveCapabilities,
  ThreeLiveCapabilityName,
} from './capabilities';

export interface ThreeLivePlugin {
  readonly name: string;
  /**
   * Optional list of plugin-owned HTML attribute names observed automatically
   * by `ThreeLiveElement` via a lazy `MutationObserver` (allocated only when
   * at least one registered plugin declares custom attributes).
   */
  readonly observedAttributes?: readonly string[];
  /**
   * Optional property descriptors installed on `ThreeLiveElement.prototype`
   * when this plugin registers (supports both pre-registration and late
   * registration after `<three-live>` / `<model-viewer>` is already defined).
   */
  readonly elementProperties?: Readonly<Record<string, PropertyDescriptor>>;
  onRegister?(): void;
  onElementConnected?(element: any): void;
  onAttributeChanged?(
    element: any,
    name: string,
    oldVal: string | null,
    newVal: string | null,
  ): void;
  onCameraChange?(viewer: any, element?: any): void;
  onElementDisconnected?(element: any): void;
  onParseGLB?(glbData: any): void;
  onLoadModel?(viewer: any, gltf?: any): void;
  onSceneLoaded?(viewer: any): void;
  onClearScene?(viewer: any): void;
  onMeshSelect?(viewer: any, hit: any): void;
  /**
   * A finger tap hit no mesh. `touchEye` and `dir` are its world-space ray, so
   * plugins can still accept a small target it just missed.
   */
  onTapMiss?(
    viewer: any,
    tap: {touchEye: [number, number, number]; dir: [number, number, number]},
  ): void;
  /**
   * The desktop pointer (mouse / pen) now hovers glTF node `nodeIndex` (`-1`
   * for empty space or after leaving the canvas). Dispatched by `ThreeJsView`
   * from throttled `pointermove` raycasts, once per change of hovered node.
   */
  onMeshHover?(viewer: any, nodeIndex: number): void;
  /** Whether `viewer` needs hover raycasts for this plugin (default `true`). */
  wantsMeshHover?(viewer: any): boolean;
  onResolveShader?(
    primitiveDef: any,
    materialDef: any,
    defaultVS: string,
    defaultFS: string,
  ): {vs: string; fs: string} | null;
  onBuildPrimitiveVAO?(
    gl: WebGL2RenderingContext,
    vao: WebGLVertexArrayObject,
    primitiveDef: any,
    gltf: any,
    bin: ArrayBuffer,
  ): any;
  onComputePrimitiveBounds?(
    primitiveDef: any,
    nodeIndex: number,
    positions: Float32Array,
    nodeWorldMatrices: Float32Array[],
    gltf: any,
    bin: ArrayBuffer,
  ): {min: [number, number, number]; max: [number, number, number]} | null;
  onUpdate?(viewer: any, dt: number): void;
  /**
   * Optional hook returning `true` when this plugin requires continuous
   * `requestAnimationFrame` ticks for `viewer` (e.g., XR spatial traits,
   * walkthrough motion, or active interactivity timers). Returning `false` or
   * omitting allows `ThreeJsView` to sleep at 0% idle GPU once camera damping
   * and animations settle.
   */
  needsContinuousFrame?(viewer: any): boolean;
  /**
   * Optional hook returning `true` while the user is actively interacting via
   * this plugin (e.g., walkthrough drag-look or held movement keys), informing
   * the adaptive quality ladder even when motion is clamped against a wall.
   */
  isInteracting?(viewer: any): boolean;
  onBeforeDrawPrimitive?(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    primitiveGpu: any,
    meshGpu: any,
    nodeWorldMatrices: Float32Array[],
    gltf: any,
  ): void;
  onBeforeTransmissivePass?(gl: WebGL2RenderingContext, viewer: unknown): void;
  onAfterRender?(
    gl: WebGL2RenderingContext,
    viewer: any,
    vpMatrix: Float32Array,
    eye?: 'left' | 'right' | 'none',
    viewport?: readonly number[],
    projection?: Float32Array,
  ): void;
  onBeforeDrawScene?(
    viewer: any,
    gl: WebGL2RenderingContext,
    vpMatrix: Float32Array,
    cameraPos: [number, number, number],
    toneMappingMode: number,
  ): void;
  setSkyboxImage?(
    viewer: any,
    imageOrUrl: string | HTMLImageElement | ImageBitmap | null,
  ): Promise<void>;
  onConfigureXRSessionInit?(element: any, sessionInit: any): void;
  onXRFrame?(
    viewer: unknown,
    session: unknown,
    frame: unknown,
    refSpace: unknown,
  ): void;
  onXRSessionEnd?(viewer: unknown): void;
  /**
   * Called after a lost WebGL context is restored (`webglcontextrestored`), so
   * plugins drop GL objects cached for `gl`, which are no longer valid.
   */
  // tslint:disable-next-line:no-any
  onContextRestored?(gl: WebGL2RenderingContext, viewer: any): void;
  onDestroy?(gl: WebGL2RenderingContext, viewer: any): void;
  onDispose?(viewer: any): void;
  /**
   * Captures plugin runtime state for `viewer` before `<three-live>` rebuilds
   * it (WebGL context restore, context-pool eviction). Return plain,
   * structured-cloneable data, or `undefined` for nothing to keep.
   */
  // tslint:disable-next-line:no-any
  captureViewerState?(viewer: any): unknown;
  /**
   * Re-applies {@link captureViewerState} output to the rebuilt viewer once
   * the same model has reloaded (after `onLoadModel`, before `'load'`).
   */
  // tslint:disable-next-line:no-any
  restoreViewerState?(viewer: any, state: unknown): void;
}

/**
 * Local-space Y of the `<xr-live>` scene that `WebXRSessionManager` pins to
 * the detected AR surface. `<three-live>` pins the bottom of the model instead,
 * so AR physics floors, table anchors, and contact shadows must use the
 * viewer's `xrSurfaceY` for objects to rest on the real surface.
 */
export const XR_LIVE_AR_SURFACE_Y = -0.25;

/** Host `<three-live>` / `<xr-live>` `shadow-maps` attribute mode. */
export type ShadowMapsMode = 'auto' | 'pcf' | 'pcss' | 'off';

/** Host `<three-live>` / `<xr-live>` `ambient-occlusion` attribute mode. */
export type AmbientOcclusionMode = 'off' | 'gtao' | 'bake' | 'auto';

/** Host `<three-live>` / `<xr-live>` `ambient-occlusion-quality` preset. */
export type AmbientOcclusionQuality = 'low' | 'medium' | 'high';

/**
 * Screen-space ambient occlusion pass installed by `three-live` /
 * `three-live-full` (WebGL `GTAOPass`) or `three-live-webgpu` (`three/tsl`
 * `ao()`). `ThreeJsView` calls it right after the scene draw; it multiplies
 * the occlusion term into the frame when `ambient-occlusion` asks for it.
 */
export interface ScreenSpaceAOProvider {
  /** Returns `true` when AO was applied this frame. */
  render(params: {
    // tslint:disable-next-line:no-any
    viewer: any;
    renderer: unknown;
    scene: unknown;
    camera: unknown;
    /** Drawing-buffer size in device pixels. */
    width: number;
    height: number;
    /** Forces half-resolution AO without altering compiled sample counts (adaptive Tier 1). */
    forceHalfRes?: boolean;
    /** Optional AO resolution multiplier (e.g. `0.5` or `0.25`); capped by `forceHalfRes` and preset `halfRes`. */
    resolutionScale?: number;
    /** Optional AO blend multiplier in `[0, 1]` used to ramp intensity smoothly across adaptive transitions. */
    intensityScale?: number;
  }): boolean;
  /** Releases GPU resources owned for `viewer`. */
  dispose?(viewer: unknown): void;
}

/** Multi-light shadow-map chunk spliced into `ThreeView`'s render shader. */
export interface ShadowMapShaderChunk {
  /** GLSL uniform declarations + PCF helper replacing `SHD_U`. */
  uniformsGLSL: string;
  /** GLSL directional light attenuation suffix replacing `SHD_D`. */
  dirGLSL: string;
  /** GLSL point/spot light attenuation suffix replacing `SHD_P`. */
  ptGLSL: string;
  /** Uniform names to resolve on render programs. */
  uniformNames: readonly string[];
  /** Binds per-draw shadow map uniforms and array texture on Unit 9. */
  bind(
    gl: WebGL2RenderingContext,
    u: Record<string, WebGLUniformLocation | null>,
    viewer: unknown,
    mesh: unknown,
  ): void;
}

/** WebXR depth-occlusion chunk spliced into `ThreeView`'s render shader. */
export interface XRDepthShaderChunk {
  /** GLSL uniform declarations replacing the `XRD_U` placeholder. */
  uniformsGLSL: string;
  /** GLSL occlusion block (may scale `outAlpha` or discard). */
  occlusionGLSL: string;
  /** Uniform names to resolve on render programs. */
  uniformNames: readonly string[];
  /** Binds per-draw depth uniforms and textures. */
  bind(
    gl: WebGL2RenderingContext,
    u: Record<string, WebGLUniformLocation | null>,
    depthState: any,
    viewMatrix: Float32Array,
    viewport: [number, number, number, number],
  ): void;
}

export interface SharedThreeLiveRegistry {
  plugins: ThreeLivePlugin[];
  decoders: Map<string, any>;
  rendererFactories?: Map<string, any>;
  arProvider?: any;
  scriptRunner?: any;
  xrExtrasProvider?: any;
  xrSceneConverter?: any;
  /**
   * WebXR depth-occlusion shader chunk installed by `xr-depth-shader.ts`.
   * `ThreeView` splices it into its render program only when present, so the
   * lean viewer bundle carries no XR depth code.
   */
  xrDepthShader?: XRDepthShaderChunk;
  /**
   * Multi-light shadow-map shader chunk installed by `shadow-maps.ts`.
   */
  shadowMapShader?: ShadowMapShaderChunk;
  /** Screen-space AO pass (see {@link ScreenSpaceAOProvider}). */
  screenSpaceAO?: ScreenSpaceAOProvider;
  /** Backend-specific AO providers behind the `screenSpaceAO` dispatcher. */
  screenSpaceAOProviders?: {
    webgl?: ScreenSpaceAOProvider;
    webgpu?: ScreenSpaceAOProvider;
  };
  /**
   * Optional USDZ baked-AO helper installed by `ao-baker.ts` (`three-live-lighting`
   * and `three-live-compiler-bundle`) so `sceneToUSDZ` / `glbToUSDZ` can auto-bake
   * static vertex AO into `primvars:displayColor` with zero core bundle overhead.
   */
  bakeUsdzMeshesAO?: (
    // tslint:disable-next-line:no-any Heterogeneous USDAMeshData tree.
    meshes: any[],
    options?: {intensity?: number; radius?: number | 'auto'},
  ) => void;
  /**
   * Optional animated / skinned USD writer extension (`usdz-anim-ext.ts`)
   * installed by `three-live/animation`, `three-live`, `three-live-full`,
   * `three-live-webgpu`, `three-author`, and the compiler bundle. When absent
   * (lean `three-live-viewer`), `glbToUSDZ` exports static USDZ (no UsdSkel,
   * BlendShapes, or `timeSamples`), matching `<model-viewer>`.
   */
  usdzAnimExt?: import('./three-convert').UsdzAnimExt;
  /**
   * Optional `KHR_animation_pointer` runtime (`khr-animation-pointer.ts`:
   * material, node-visibility, and punctual-light tracks) installed by
   * `three-live/animation`, `three-live`, `three-live-full`, and
   * `three-live-webgpu`. Absent in lean `three-live-viewer` (pointer channels
   * are ignored, like `<model-viewer>`); live viewers re-hydrate pointer clips
   * when it registers late.
   */
  animationPointer?: Omit<typeof import('./khr-animation-pointer').animationPointerHost, 'setup'> &
    // `setup` arrived after `parse` / `Player`; older plugin bundles lack it.
    Partial<Pick<typeof import('./khr-animation-pointer').animationPointerHost, 'setup'>>;
  /**
   * Optional kit option validator (`three-diagnostics.ts`) shared with domain kit
   * installers so unknown option keys (`TL210`) and invalid enum values (`TL211`)
   * emit structured diagnostics without bloating each kit bundle.
   */
  // tslint:disable-next-line:no-any
  validateKitOptions?: (
    ctorName: string,
    options: unknown,
    allowedKeys: readonly string[] | string,
    enums?: Readonly<Record<string, readonly string[] | string>>,
    target?: any,
  ) => unknown[];
  /**
   * Optional `userData.xr` validator (`xr-trait-schema.ts`) used by
   * `three-convert.ts` to emit `TL201`/`TL202` diagnostics during GLB/USDZ
   * lowering without bundling the full trait schema into lean viewers.
   */
  validateXRTraits?: (
    raw: unknown,
    nodeName: string,
  ) => ReadonlyArray<{
    readonly code: string;
    readonly severity: string;
    readonly message: string;
    readonly hint?: string;
    readonly node?: string;
  }>;
  /**
   * Canonical `userData.xr` serializer (`xr-trait-schema.ts`). When present,
   * GLB/USDZ exports emit fully normalized spatial traits.
   */
  xrTraitSerializer?: import('./xr-trait-schema').XRTraitSerializer;
  /**
   * URL of the Three-Live IIFE bundle the worker sandbox loads to obtain THREE.
   * Lives on the shared registry so the lean element bundle can set it without
   * taking a dependency on three-author.
   */
  sandboxEngineSrc?: string | null;
  /**
   * Optional self-contained JavaScript source of the Three-Live IIFE bundle.
   * When set, `buildSandboxWorkerSource` prepends this source directly into the
   * blob worker script so the worker does not need to call `importScripts` over
   * the network (which is blocked by CORS when the host page runs in an opaque
   * `null` origin).
   */
  sandboxEngineSource?: string | null;
  /**
   * Explicit IIFE bundle URLs for a-la-carte domain kits requested via the
   * `kits` attribute (keyed by kit name, e.g. `architecture` or `all`). When a
   * kit is not listed, its URL is derived next to `sandboxEngineSrc`
   * (`three-live-kit-<name>.min.js` / `three-live-kits.min.js`).
   */
  sandboxKitSrcs?: Record<string, string> | null;
  /**
   * URL of `three-live-sandbox.html` used when executing procedural scripts in
   * `'iframe'` sandbox mode (`<iframe sandbox="allow-scripts">`).
   */
  sandboxIframeSrc?: string | null;
  /**
   * Optional host-configured sandbox resource limits (frozen `SandboxLimits`).
   * Trusted JS API only — never parsed from untrusted HTML attributes.
   */
  sandboxLimits?: Readonly<import('./security-limits').SandboxLimits> | null;
  /**
   * Optional page-wide host GLB asset resolver (`userData.asset = { id }`).
   * Trusted JS API only — never parsed from untrusted HTML attributes.
   */
  assetResolver?: import('./asset-resolver').AssetBytesResolver | null;
  /** Optional default limits for host GLB asset resolution. */
  assetResolverLimits?: import('./asset-resolver').AssetResolverLimits | null;
  /**
   * GLB placeholder splicer registered by `three-live/assets`,
   * keeping core/full/sandbox bundles free of splicer bytes when unused.
   */
  assetResolveGlb?: typeof import('./asset-resolver').resolveAssetsInGlb;
  /**
   * Explicit opt-in flag allowing client-modified Three.js script strings
   * (Use Case 1: `executeScript(code)` and inline `<script type="text/three-live">`).
   * Defaults to `false` so only server-generated script URLs (`script-src`) are
   * permitted unless explicitly enabled.
   */
  allowClientScripts?: boolean;
  /** Process/page-wide default capability policy (`CAPABILITIES_NONE` by default). */
  defaultCapabilities?: ThreeLiveCapabilities;
  /** Process/page-wide listener invoked whenever any capability check is denied. */
  onCapabilityDenied?: ((detail: CapabilityDeniedDetail) => void) | null;
  /** Shared capability check installed by `capabilities.ts` so add-on bundles add ~0 B. */
  checkCapability?: typeof checkHostCapability;
  /** Silent capability query installed by `capabilities.ts` (no denial event). */
  hasCapability?: (
    host: unknown,
    capability: ThreeLiveCapabilityName,
    url?: string,
  ) => boolean;
  /** Shared diagnostic URL sanitizer installed by `capabilities.ts`. */
  sanitizeDiagnosticUrl?: (raw: string) => string;
  /**
   * `makePngDeflater` from `png-deflate.ts`, published by `three-author.ts` so
   * host-side plugins (AI texture packs) reuse it instead of bundling a copy.
   */
  makePngDeflater?: (
    compressionStream: unknown,
  ) => import('./png-deflate').PngDeflater | null;
  /** Reference to the host `THREE` namespace installed by `three-author.ts`. */
  threeNamespace?: unknown;
  /** Page-wide LRU WebGL context budget manager shared across `<three-live>` elements. */
  webglContextBudget?: unknown;
  /** Optional directory URL hosting self-hosted Draco WASM/JS decoder assets. */
  dracoDecoderPath?: string | null;
  /** Optional directory URL hosting self-hosted Basis/KTX2 transcoder WASM/JS assets. */
  ktx2TranscoderPath?: string | null;
  /** Optional `KTX2Loader` constructor, factory `(renderer) => loader`, or instance. */
  ktx2Loader?: unknown;
  /** Optional Meshopt decoder object (e.g. `MeshoptDecoder`) wired lazily into `GLTFLoader`. */
  meshoptDecoder?: unknown;
  /**
   * Lazy default `KTX2Loader` class (`() => import(...)`) registered by the
   * drop-in viewer bundles; used with `ktx2TranscoderLocation` when the host
   * sets no `ktx2Loader`.
   */
  ktx2DefaultLoader?: () => Promise<unknown>;
  /** `<model-viewer>` `meshoptDecoderLocation` (no default). */
  meshoptDecoderLocation?: string | null;
  /** `<model-viewer>` `lottieLoaderLocation` (`null` uses the default). */
  lottieLoaderLocation?: string | null;
  /** `<model-viewer>` `minimumRenderScale` (0.25–1, default 0.5). */
  minimumRenderScale?: number;
  /** `<model-viewer>` `modelCacheSize`. */
  modelCacheSize?: number;
  /** Shared page-wide bounded LRU model byte cache (`resource-lru-cache.ts`). */
  modelByteCache?: unknown;
  /** Shared page-wide bounded LRU decoded HDR/UltraHDR environment payload cache (`rgbe-env.ts`). */
  envPayloadCache?: unknown;
  /** Callbacks clearing per-renderer GPU PMREM/skybox caches on live viewers. */
  envCacheClearers?: Set<() => void>;
  /** Optional bounded LRU model & environment cache host (`installResourceCache`). */
  // tslint:disable-next-line:no-any
  resourceCacheHost?: {
    createLru: <V>(maxEntries: number, maxBytes: number, onEvict?: (v: V, key: string) => void) => any;
    fetchModelBuffer: (
      url: string,
      credentials: RequestCredentials,
      signal?: AbortSignal,
      onProgress?: (fraction: number) => void,
      httpErrorMessage?: (status: number) => string,
    ) => Promise<ArrayBuffer>;
    clearModelCache: () => void;
    setModelCacheSize: (value: number) => void;
    isLargeDataUri: (s: string) => boolean;
    resolveCacheKey: (url: string, credentials: string) => string;
    isNoStoreResponse: (res: Response) => boolean;
  };
  /** Optional adaptive-quality ladder host (`installAdaptiveQuality`). */
  // tslint:disable-next-line:no-any
  adaptiveQualityHost?: {create: () => any};
  /** Optional `<extra-model>` transform & GLB merge host (`installExtraModel`). */
  // tslint:disable-next-line:no-any
  extraModelHost?: {
    parseVec3: (raw: string | null | undefined, def: number, allowScalar?: boolean) => [number, number, number];
    mergeGLBModels: (entries: any[]) => any;
  };
  /** Optional `section-plane` resolver (`installSectionPlane`). */
  // tslint:disable-next-line:no-any
  resolveSectionPlane?: (viewerObj: unknown) => any;
  /** Optional raw-image PNG materializer (`installRawImages`). */
  // tslint:disable-next-line:no-any
  materializeRawImages?: (glbData: any) => any;
  /** `<model-viewer>` `mapURLs()` callback applied to model resource URLs. */
  mapURL?: ((url: string) => string) | null;
  /**
   * Optional authoring constructors (`Path`, `Shape`, `ShapeGeometry`,
   * `ExtrudeGeometry`, `TextGeometry`, `CSG`, `IKSolver`) registered by
   * `cadPlugin` and `ikPlugin` and exposed on `THREE`.
   */
  authorNamespace?: Record<string, unknown>;
  /**
   * Hook invoked before world-matrix and GLB/USDZ serialization to materialize
   * declarative `userData.xr.text`, `userData.csg`, and `userData.xr.lod`
   * meshes when `cadPlugin` / `lodPlugin` are loaded.
   */
  materializeDeclarativeGeometry?: (node: unknown) => void;
  _cadMaterialize?: (node: unknown) => void;
  _lodMaterialize?: (node: unknown) => void;
  /**
   * Self-contained worker bootstrap functions `(THREE, reg) => void` serialized
   * into `buildSandboxWorkerSource` so Web Worker sandboxes install optional
   * authoring extensions (`cadPlugin`, `ikPlugin`).
   */
  workerExtensionInstallers?: Array<(threeNs: unknown, reg: unknown) => void>;
  /**
   * Procedural extension installer alone, used by trusted `PRESET_FILL` workers
   * so they never serialize or execute unrelated domain kits.
   */
  proceduralExtensionInstaller?: (threeNs: unknown, reg: unknown) => void;
  /** Listeners installed by `ThreeLiveElement` bundles to wire plugin-owned attributes & prototype properties. */
  pluginRegisteredListeners?: Array<(plugin: ThreeLivePlugin) => void>;
  /**
   * Shared RGBA8 -> PNG data URI encoder (`png-encode.ts`) installed by the
   * three-author engine so serialized worker installers (`CanvasTexture`) can
   * reuse it without bundling their own copy.
   */
  encodeRgbaPng?: (
    srcData: ArrayLike<number>,
    srcW: number,
    srcH: number,
    flipY: boolean,
    isLinearColorSpace: boolean,
    maxDim?: number,
  ) => {uri: string; avgColor: [number, number, number, number]};
  /**
   * Optional pluggable Layer 4 semantic domain-type packs registered via
   * `registerSemanticDomainPack()` so `SemanticDocumentStore` stays independent
   * of domain kits across separate module bundles.
   */
  semanticDomainPacks?: Map<string, unknown>;
  /**
   * Optional WebGPU Gaussian Splatting compute & render accelerator installed
   * by `xr-live-webgpu.min.js`. Pure TypeScript hook so core bundles add 0 B.
   */
  splatAccelerator?: SplatGPUAccelerator;
  /**
   * Optional WebGPU `GPURenderBundle` scene accelerator installed by
   * `three-live-webgpu.min.js` for multi-thousand-part CAD & glTF scenes.
   */
  gpuSceneAccelerator?: GPUSceneAccelerator;
  /**
   * Optional `section-cap="solid"` renderer installed by the section-caps
   * add-on (`three-live-studio`, `xr-live-spatial`, full bundles). Returns the
   * world-space cap mesh for `viewer` cut by `plane` (cached), or releases its
   * GPU buffers when `plane` is `null`.
   */
  sectionCapRenderer?: (
    viewer: unknown,
    plane: {normal: readonly number[]; constant: number; enabled?: boolean} | null,
    color?: readonly number[] | null,
    isHidden?: (mesh: unknown) => boolean,
    threeNs?: unknown,
  ) => unknown;
  /**
   * Optional shared WebGPU device provider so multiple WebGPU add-ons on the
   * same page reuse a single `GPUDevice`.
   */
  webgpuDeviceProvider?: SharedWebGPUDeviceProvider;
  /**
   * Optional Loop-Free TSL -> WGSL compiler installed by `three-live-tsl`.
   */
  tslWgslCompiler?: TslWgslCompiler;
  /**
   * Optional per-viewer TSL material uniform/time state resolver installed by
   * `three-live-tsl` for `three-live-webgpu` `GPURenderBundle` synchronization.
   */
  tslMaterialResolver?: TslMaterialResolver;
  /**
   * Optional Loop-Free TSL -> USDZ `UsdShade` / MaterialX serializer installed
   * by `three-live-tsl` (`B3`).
   */
  tslUsdzSerializer?: TslUsdzSerializer;
  /**
   * Optional non-PBR Three.js material (`MeshNormalMaterial`, `MeshToonMaterial`)
   * -> `extras.tsl` v1 preset lowerer installed by `installTslExtension` (`C4`).
   */
  // tslint:disable-next-line:no-any Dynamic Three.js material across realms.
  tslNonPbrLowerer?: (
    mat: any,
    baseRgb: readonly [number, number, number],
    lightDir?: readonly [number, number, number],
  ) => {
    readonly tslGraph: Record<string, unknown>;
    readonly unlit?: boolean;
    readonly roughness?: number;
    readonly metalness?: number;
  } | null;
  /**
   * Optional pure-TS loop-free GLSL (`ShaderMaterial`/`RawShaderMaterial`) ->
   * `extras.tsl` v1 transpiler (`C7`). Absent in lean viewer bundles (`0 B`).
   */
  // tslint:disable-next-line:no-any Dynamic ShaderMaterial inputs across realms.
  glslToTsl?: (input: {
    readonly vertexShader?: string;
    readonly fragmentShader?: string;
    readonly uniforms?: Record<string, any>;
    readonly transparent?: boolean;
    readonly additive?: boolean;
    readonly materialLabel?: string;
    readonly maxSourceChars?: number;
    readonly maxUnroll?: number;
    readonly defines?: Readonly<Record<string, unknown>>;
    readonly timeUniformNames?: readonly string[];
    readonly measuredTimeUniformNames?: readonly string[];
    readonly rawShader?: boolean;
    readonly glslVersion?: string | null;
  }) => any;
  /**
   * Optional portable static PBR texture baker / 16x16 mean-color prober for
   * `extras.tsl` v1 graphs (`C7`). Absent in lean viewer bundles (`0 B`).
   */
  // tslint:disable-next-line:no-any Dynamic TSL graph & bake options across realms.
  tslPbrBaker?: (rawGraph: any, validated?: any, opts?: any) => any;
  /**
   * Optional `three/tsl` `NodeMaterial` shader provider installed by
   * `three-live/webgpu` for WebGPURenderer-native contact shadows, planar
   * reflection mirrors, outlines, and transparent-safe Dual-Kawase bloom.
   */
  webgpuNodeShaderProvider?: WebGPUNodeShaderProvider;
  /**
   * Optional `extras.tsl` -> native `three/tsl` `MeshStandardNodeMaterial`
   * hydrator installed by `three-live/webgpu`.
   */
  tslWebGPUHydrator?: TslWebGPUHydrator;
  /**
   * Optional planar mirror controller factory installed by `three-live/mirrors`
   * (and bundled in `three-live`, `three-live-full`, and `three-live-webgpu`).
   * Absent in the lean `three-live-viewer` bundle, where `planarMirror` meshes
   * fall back cleanly to standard PMREM environment reflections.
   */
  // tslint:disable-next-line:no-any
  createPlanarMirrorController?: (
    threeDeps?: Record<string, any>,
    config?: {
      readonly maxVramBytes?: number;
      readonly maxInactiveFrames?: number;
      readonly webgpuShaderProvider?: WebGPUNodeShaderProvider;
    },
  ) => PlanarMirrorControllerLike;
  /**
   * Optional synthetic-mesh synchronization host installed by `three-xr` and
   * `xr/plugins/common` for dynamically generated XR/plugin geometry (reticle,
   * spatial UI slots, paint strokes, measure lines). Absent in `three-live-viewer`.
   */
  syntheticMeshHost?: SyntheticMeshHost;
  /**
   * Optional WebXR view/render host installed by `three-xr` and `plugins/webxr`
   * (`renderXRView`, `setXRSessionActive`, `stepXRUpdate`, `syncXRLights`,
   * `setEnvironmentSH`, and per-eye `xrOverride` camera/viewport setup).
   */
  xrViewHost?: XRViewHost;
  /**
   * Optional desktop Side-by-Side stereo render & pick host installed by
   * `three-xr` / `three-live-xr`.
   */
  stereoViewHost?: StereoViewHost;
  /**
   * Optional follow-camera host (`follow`, `frameFollow`) installed by
   * `three-live-sim` (`character-controller`) and `three-xr`.
   */
  followHost?: FollowCameraHost;
  /**
   * Optional WebGPU scene pass context extractor installed by
   * `three-live/webgpu` and `three-live/splat-webgpu`.
   */
  // tslint:disable-next-line:no-any
  getWebGPUScenePassContext?: (viewer: any) => any;
  /**
   * Optional real `THREE.LightProbe` constructor registered by `three-live/webgpu`
   * so WebXR SH lighting creates a node-compatible `LightProbe` on `WebGPURenderer`
   * while `three-live-viewer` keeps `LightProbe` tree-shaken out.
   */
  // tslint:disable-next-line:no-any
  webgpuLightProbeCtor?: new () => any;
  /**
   * Optional `THREE.ClippingGroup` constructor registered by `three-live/webgpu`
   * so section-plane clipping works natively on `WebGPURenderer` (which ignores
   * WebGL2 `material.clippingPlanes`).
   */
  // tslint:disable-next-line:no-any
  webgpuClippingGroupCtor?: new () => any;
  /**
   * Optional incremental mesh-transform updater installed by `three-author` /
   * `script-host` for procedural script animations.
   */
  // tslint:disable-next-line:no-any
  updateMeshTransforms?: (viewer: any, transforms: any) => void;
  /**
   * Optional script execution & sandbox-limits host installed by `script-host.ts`
   * (`three-live`, `three-live-full`, `three-author`). Absent in `three-live-viewer`.
   */
  scriptHost?: ScriptElementHost;
  /**
   * Optional element-level GLB asset-placeholder resolution hook installed by
   * `three-live/assets`. Absent in `three-live-viewer`.
   */
  assetHook?: AssetElementHook;
  /**
   * Optional `KHR_interactivity` TRS sync hook installed by
   * `plugins/interactivity.ts` (`three-live/studio`, `three-live-full`) so
   * `AnimationMixer` / clamped `toggleAnimation` poses are mirrored back into
   * `gltf.nodes` when `toggleTransform` fires without bloating `three-live-viewer`.
   */
  interactivityTrsSync?: InteractivityTrsSyncHost;
  /**
   * Optional procedural daylight, declarative mood presets, and adaptive
   * exposure host installed by `lighting-runtime.ts` (`three-live/lighting`,
   * `three-live`, `three-live-full`, `three-live-webgpu`). Absent in lean
   * `three-live-viewer`, where static exposure & standard IBL work normally and
   * pending daylight/mood/auto-exposure settings activate automatically if the
   * plugin loads later.
   */
  lightingRuntimeHost?: LightingRuntimeHost;
  /**
   * Optional `MOZ_lightmap` + `extras.xr.lightMapMoods` hydration and
   * nearest-N local shadow-light selection host (`lightmap-shadows.ts`)
   * installed with `lightingRuntimeHost` (`three-live/lighting`, `three-live`,
   * `three-live-full`, `three-live-webgpu`). Absent in lean
   * `three-live-viewer`: lightmaps are ignored and the first
   * `max-local-shadow-lights` authored local shadow lights are kept (no
   * nearest-to-camera selection) until it registers, after which loaded models
   * re-hydrate.
   */
  lightmapShadows?: typeof import('./lightmap-shadows').lightmapShadowHost;
  /**
   * Optional fixed-identity local light pool factory (`local-light-pool.ts`,
   * `max-active-local-lights`) installed by `three-live/lighting`,
   * `three-live`, `three-live-full`, `three-live-webgpu`, and `three-view.js`.
   * Absent in lean `three-live-viewer`: every authored local light stays as
   * authored until it registers, after which live viewers configure the pool.
   */
  localLightPool?: typeof import('./local-light-pool').localLightPoolHost;
  /**
   * Optional throttled hover raycast host for `onMeshHover` plugins
   * (`mesh-hover.ts`) installed by `three-live/interactivity` (and the
   * bundles that ship it) and `three-live`. Absent in lean `three-live-viewer`.
   */
  meshHover?: typeof import('./mesh-hover').meshHoverHost;
  /**
   * Optional post-processing controller factory (`bloom`, `outline`,
   * `outline-selected`) installed by `three-live/postprocessing` (and eagerly
   * bundled in `three-live`, `three-live-full`, and `three-live-webgpu`).
   * Absent in lean `three-live-viewer`, activating lazily if loaded later.
   */
  // tslint:disable-next-line:no-any
  createPostProcessingController?: (threeDeps?: Record<string, any>) => PostProcessingControllerLike;
  /**
   * Optional state-diff callback tracer (`callback-tracer.ts`) translating
   * deterministic `userData.interactivity` JS function handlers into
   * declarative `KHR_interactivity` actions before graph compilation.
   */
  // tslint:disable-next-line:no-any
  traceInteractivityCallbacks?: (ctx: any) => void;
  /**
   * Optional restricted JS AST -> `KHR_interactivity` `event/onTick` compiler
   * (`animate-to-interactivity.ts`, Phase C8b) lowering continuous procedural
   * `animate(t)` / `animate(dt)` loops into seamless infinite behavior graphs.
   */
  // tslint:disable-next-line:no-any
  compileAnimateToOnTick?: (ctx: any) => any;
  /**
   * Merges an emitted `event/onTick` `KHR_interactivity` graph into an
   * existing compiled `KHR_interactivity` payload.
   */
  // tslint:disable-next-line:no-any
  mergeInteractivityGraphs?: (existing: any, addition: any) => any;
  /**
   * Optional deferred procedural PBR preset hydration host installed lazily by
   * `plugins/procedural.ts` (`three-live-procedural`, `three-author`, `full`).
   * Absent in lean `three-live-viewer` and `three-live-webgpu`, which render
   * average linear PBR fallback factors cleanly until the plugin registers.
   */
  proceduralMaterialHost?: ProceduralMaterialHost;
  /**
   * Deferred procedural hydration glue for `ThreeJsView` (abort slots, anisotropy
   * refresh, texture tracking), installed by `proceduralPlugin` registration
   * (`three-live/procedural`, `three-live-full`), `three-view.js`, and the
   * compiler-only `three-author` path (`ENABLE_SERVER_EXTRACT`). Absent in the
   * lean viewer core.
   */
  proceduralViewHost?: typeof import('./procedural-view').proceduralViewHost;
  /**
   * Bound render-waker callbacks registered by live `ThreeJsView` instances so
   * late-loaded visual plugins (`lighting`, `postprocessing`, `mirrors`,
   * `procedural`) wake idle viewers immediately without waiting for user input.
   */
  liveViewerWakers?: Set<() => void>;
}

/** Canonical glTF `material.extras.xr.material` recipe for procedural PBR presets. */
export interface ProceduralMaterialRecipe {
  preset: string;
  size: number;
  scale: number;
  color: string;
  color2: string;
  roughness: number;
  normalStrength: number;
  seed: number;
  repeat?: [number, number];
  rotation?: number;
  offset?: [number, number];
  buttJoints?: number;
  boardAspect?: number;
  grain?: 'cathedral' | 'straight';
  waviness?: number;
  groutWidth?: number;
  bevel?: number;
  variation?: number;
  weave?: 'plain' | 'twill' | 'linen';
  aoStrength?: number;
  aoMapIntensity?: number;
  includeAo?: boolean;
  slots?: string[];
  deferred?: boolean;
  baseTint?: [number, number, number];
  baseRoughness?: number;
  baseMetalness?: number;
  normalScale?: number;
}

/** Options controlling progressive deferred procedural texture hydration. */
export interface HydrateProceduralMaterialsOptions {
  onBatch?: () => void;
  signal?: {aborted: boolean};
  maxBatchMs?: number;
  sync?: boolean;
  registerDisposable?: (d: {dispose?: () => void}) => void;
  maxAnisotropy?: number;
  materials?: readonly unknown[];
}

/** Shared cross-bundle host synthesizing deferred `extras.xr.material` PBR presets. */
export interface ProceduralMaterialHost {
  hydrateMaterials(
    root: unknown,
    gltf: unknown,
    THREE: unknown,
    opts?: HydrateProceduralMaterialsOptions,
  ): Promise<number>;
  parseRecipe?(raw: unknown): (ProceduralMaterialRecipe & {
    kind: number;
    hasAo: boolean;
    memoKey: string;
    colorRgb: [number, number, number];
    color2Rgb: [number, number, number];
    repeat: [number, number];
    offset: [number, number];
    rotation: number;
    buttJoints: number;
    boardAspect: number;
    grain: 'cathedral' | 'straight';
    waviness: number;
    groutWidth: number;
    bevel: number;
    variation: number;
    weave: 'plain' | 'twill' | 'linen';
    aoStrength: number;
    includeAo: boolean;
    slots: string[];
    baseTint: [number, number, number];
    baseRoughness: number;
    baseMetalness: number;
    normalScale: number;
  }) | null;
  synthesize?(raw: unknown): {
    size: number;
    albedo: Uint8Array;
    normal: Uint8Array;
    orm: Uint8Array;
    hasAo: boolean;
  } | null;
}

/** Shared cross-bundle hook syncing animated glTF node TRS back into `gltf.nodes`. */
export interface InteractivityTrsSyncHost {
  // tslint:disable-next-line:no-any
  collectActiveClips(
    activeAction: any,
    threeClips: readonly any[],
    blended?: {a: readonly string[]; f: ReadonlySet<any>} | null,
  ): any[];
  // tslint:disable-next-line:no-any
  syncClips(
    gltf: any,
    nodeObjects: ReadonlyArray<any>,
    threeClips: readonly any[],
    clips: readonly any[],
    tmpMat4: any,
    three: Record<string, any>,
  ): void;
  /**
   * Every posed clip to mirror after a late `KHR_interactivity` load or a
   * restore: active/blended mixer clips plus the primary and clamped clips.
   */
  // tslint:disable-next-line:no-any
  posed?(active: any[] | null, primary: any, clamped?: ReadonlyMap<string, {clip?: any}> | null): any[] | null;
  /** Mirrors `_matDirty` interactivity material-pointer writes onto live materials. */
  // tslint:disable-next-line:no-any
  mat?(prim: any, material: any): void;
  /** `isAnimationSupersededByInteractivity` (glTF animation owned by `event/onTick`). */
  sup?(gltf: unknown, animationIndex: number): boolean;
  /** `gltfHasOnTickInteractivity`. */
  tick?(gltf: unknown): boolean;
}

/** Shared cross-bundle host for procedural daylight, mood presets, and adaptive exposure. */
export interface LightingRuntimeHost {
  // tslint:disable-next-line:no-any
  syncLateLoad(viewer: any, three: Record<string, any>, deferApply?: boolean): void;
  // tslint:disable-next-line:no-any
  onLoadModel(viewer: any, root: any, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  onClearScene(viewer: any): void;
  // tslint:disable-next-line:no-any
  onDispose(viewer: any): void;
  // tslint:disable-next-line:no-any
  setExposure(viewer: any, exposure: number | 'auto'): void;
  // tslint:disable-next-line:no-any
  setAdaptiveExposureConfig(viewer: any, config: {min?: number; max?: number; speed?: number}): void;
  // tslint:disable-next-line:no-any
  isAdaptiveExposureEnabled(viewer: any): boolean;
  // tslint:disable-next-line:no-any
  needsAdaptiveExposureFrame(viewer: any): boolean;
  // tslint:disable-next-line:no-any
  stepAdaptiveExposure(viewer: any, dt: number, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  setTimeOfDay(viewer: any, value: string | number | null, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  setMood(viewer: any, value: any, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  getMood(viewer: any): string | null;
  // tslint:disable-next-line:no-any
  getActiveMoodPreset(viewer: any): any | null;
  // tslint:disable-next-line:no-any
  getAvailableMoods(viewer: any): string[];
  // tslint:disable-next-line:no-any
  setSunAzimuth(viewer: any, deg: number, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  setDaylightLamps(viewer: any, mode: any, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  wantsDaylight?(viewer: any): boolean;
  // tslint:disable-next-line:no-any
  setFog?(viewer: any, value: unknown, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  getFog?(viewer: any): any | null;
  // tslint:disable-next-line:no-any
  getEffectiveBloom?(viewer: any): any | null;
  // tslint:disable-next-line:no-any
  applyDaylight(viewer: any, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  deactivateDaylight(viewer: any, three?: Record<string, any>): boolean;
  // tslint:disable-next-line:no-any
  onShadowMapSizeChanged(viewer: any, size: number, three?: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  syncShadowState(
    viewer: any,
    enabled: boolean,
    radius: number,
    blurSamples: number,
    shaderDirty: boolean,
  ): void;
  // tslint:disable-next-line:no-any
  updateSkyDomePosition(viewer: any, cameraPos: any): void;
  // tslint:disable-next-line:no-any
  getDaylightEnvTexture(viewer: any): any | null;
  // tslint:disable-next-line:no-any
  getAdaptiveExposure(viewer: any): any | null;
  // tslint:disable-next-line:no-any
  onPmremReady(viewer: any, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  onSkyboxChanged(viewer: any, hasCustomSkybox: boolean, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  syncControls?(viewer: any): void;
  // tslint:disable-next-line:no-any
  isSyncingControls?(viewer: any): boolean;
  // tslint:disable-next-line:no-any
  setScrubbing?(viewer: any, active: boolean, three?: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  flushIbl?(viewer: any, three?: Record<string, any>): void;
  /** Infers solar `lightMapMoods` candidates for empty/numeric inputs, or `undefined` to parse normally. */
  // tslint:disable-next-line:no-any
  lm?(viewer: any, mood: unknown): readonly string[] | undefined;
  // tslint:disable-next-line:no-any
  applyLightMapScale?(
    viewer: any,
    three?: Record<string, any>,
    mood?: string | readonly string[] | null,
  ): void;
}

/** Minimal runtime interface for `ThreePostProcessingController` across bundles. */
export interface PostProcessingControllerLike {
  readonly activeOutlineCount: number;
  readonly hasPulsingOutline: boolean;
  // tslint:disable-next-line:no-any
  readonly activeBloom: any | null;
  // tslint:disable-next-line:no-any
  renderOutlines(
    viewer: any,
    renderer: any,
    camera: any,
    vpWidth: number,
    vpHeight: number,
    resolveSourceObject: (entry: any) => any,
    clippingPlanes: any[] | null,
  ): number;
  // tslint:disable-next-line:no-any
  renderBloom(
    viewer: any,
    renderer: any,
    width: number,
    height: number,
    bypass: boolean,
  ): any | null;
  clearScene(): void;
  dispose(): void;
}

/**
 * A scene script that was already compiled (and validated) in the element's
 * sandbox, e.g. by `editScene()` / `compileFromImage()` dry runs. Stashed
 * one-shot on the element as `__tlPrecompiledScript` right before
 * `el.executeScript(code)` so the script host loads `model` instead of
 * compiling `code` a second time. Ignored unless `code` (and `sandbox`) match
 * the executed script exactly.
 */
export interface PrecompiledScript {
  readonly code: string;
  /** Structured `GLBData` (or binary GLB) produced by the sandbox. */
  readonly model: unknown;
  /** Sandbox mode the model was compiled in. */
  readonly sandbox?: string;
}

/** Shared cross-bundle script & sandbox-limits host for `ThreeLiveElement`. */
export interface ScriptElementHost {
  // tslint:disable-next-line:no-any
  resolveLimits(value: any): Readonly<import('./security-limits').SandboxLimits>;
  // tslint:disable-next-line:no-any
  scriptKits(el: any): string[];
  // tslint:disable-next-line:no-any
  loadScriptFromSrc(el: any, src: string): Promise<any>;
  // tslint:disable-next-line:no-any
  executeScript(el: any, script: string): Promise<any>;
}

/** Shared cross-bundle GLB asset-placeholder resolution hook for `ThreeLiveElement`. */
export interface AssetElementHook {
  // tslint:disable-next-line:no-any
  resolveForElement(
    glbData: any,
    resolver: import('./asset-resolver').AssetBytesResolver,
    resolverLimits: import('./asset-resolver').AssetResolverLimits | null | undefined,
    sceneLimits: any,
    signal: AbortSignal,
  ): Promise<{
    glbData: any;
    effectiveLimits: any;
    summary: {
      resolved: readonly import('./asset-resolver').AssetResolutionRecord[];
      diagnostics: readonly import('./asset-resolver').AssetResolveDiagnostic[];
    };
  } | null>;
  isResolved(model: object): boolean;
}

/** Optional preset scaling, occlusion, and zero-realloc throttling knobs for planar mirror rendering. */
export interface PlanarMirrorRenderOptions {
  /** Caps recursive reflection bounce count without reallocating targets. */
  readonly maxBouncesCap?: number;
  /** Limits how many dirty mirrors re-render per frame (round-robin across active mirrors). */
  readonly maxUpdatesPerFrame?: number;
  /** Raises the eye-translation dirty threshold (meters) for this frame. */
  readonly dirtyThresholdMin?: number;
  /** Resolution multiplier (`0.25..1.0`, preset-driven; reallocates only when changed). */
  readonly resolutionScale?: number;
  /** Maximum MSAA samples (`0..8`, preset-driven; `0` disables MSAA completely). */
  readonly maxSamples?: number;
  /** Enables 5-ray opaque-wall occlusion culling from eye to mirror quad (default `false`). */
  readonly occlusionCheck?: boolean;
  /** Optional callback run right before each virtual-camera mirror render pass (e.g. light-pool re-ranking). */
  readonly onBeforeRenderCamera?: (camera: unknown) => void;
}

/** Minimal runtime interface for `PlanarMirrorController` across bundles. */
export interface PlanarMirrorControllerLike {
  readonly count: number;
  readonly isDormant?: boolean;
  readonly lastActiveCount?: number;
  readonly lastRenderedCount?: number;
  readonly vramUsageBytes?: number;
  readonly maxVramBytes?: number;
  readonly evictionCount?: number;
  readonly mirrors?: readonly unknown[];
  releaseInactiveTargets?(): number;
  invalidate(): void;
  collectFromScene(root: unknown, gltf?: unknown): void;
  render(
    renderer: unknown,
    scene: unknown,
    camera: unknown,
    isStereoOrXR: boolean,
    depthZeroToOne: boolean,
    opts?: PlanarMirrorRenderOptions,
  ): number;
  dispose(): void;
}

/** Shared cross-bundle host for dynamic XR/plugin synthetic meshes. */
export interface SyntheticMeshHost {
  // tslint:disable-next-line:no-any
  sync(
    viewer: any,
    entry: any,
    seen: Set<object>,
    eyePos: readonly [number, number, number],
    three: Record<string, any>,
  ): void;
  // tslint:disable-next-line:no-any
  prune(viewer: any, seen: Set<object> | null): boolean;
  // tslint:disable-next-line:no-any
  clear(viewer: any): void;
  // tslint:disable-next-line:no-any
  getObject(viewer: any, entry: object): unknown;
}

/** Shared cross-bundle host for WebXR view rendering & lighting probes. */
export interface XRViewHost {
  // tslint:disable-next-line:no-any
  renderXRView(
    viewer: any,
    xrView: any,
    placementMatrix?: Float32Array | null,
    isPlaced?: boolean,
    viewport?: [number, number, number, number],
    isAR?: boolean,
    viewIndex?: number,
  ): void;
  // tslint:disable-next-line:no-any
  setXRSessionActive(viewer: any, active: boolean): void;
  // tslint:disable-next-line:no-any
  stepXRUpdate(viewer: any, dtSec?: number): void;
  // tslint:disable-next-line:no-any
  syncXRLights(viewer: any, three: Record<string, any>): void;
  // tslint:disable-next-line:no-any
  setEnvironmentSH(
    viewer: any,
    shCoeffs: ArrayLike<number> | null,
    three: Record<string, any>,
  ): void;
  // tslint:disable-next-line:no-any
  beginOverride(
    viewer: any,
    xrOverride: any,
    activeView: Float32Array,
    activeProj: Float32Array,
    vpX: number,
    vpY: number,
    vpW: number,
    vpH: number,
    three: Record<string, any>,
  ): {renderCam: any; renderTarget?: any; restore: () => void};
}

/** Shared cross-bundle host for desktop Side-by-Side stereo rendering & picking. */
export interface StereoViewHost {
  // tslint:disable-next-line:no-any
  mapPickX(viewer: any, canvasX: number, fullW: number): number;
  // tslint:disable-next-line:no-any
  renderStereo(viewer: any): boolean;
}

/** Shared cross-bundle host for character follow camera (`follow` / `frameFollow`). */
export interface FollowCameraHost {
  // tslint:disable-next-line:no-any
  follow(
    viewer: any,
    target: readonly [number, number, number] | string | null,
  ): void;
  // tslint:disable-next-line:no-any
  frameFollow(
    viewer: any,
    polarDeg?: number,
    distanceMeters?: number,
    thetaDeg?: number,
  ): void;
}

/** WebGPURenderer TSL `NodeMaterial` bundle for `StudioContactShadow`. */
export interface WebGPUContactShadowMaterials {
  depthMat: unknown;
  blurMatsH: readonly unknown[];
  blurMatsV: readonly unknown[];
  catcherMat: unknown;
  setBlurStep(passIndex: number, step: number): void;
  setCatcherOpacity(opacity: number): void;
  dispose(): void;
}

/** WebGPURenderer TSL `NodeMaterial` handle for a single outline shell. */
export interface WebGPUOutlineMaterialHandle {
  material: unknown;
  setParams(
    vpW: number,
    vpH: number,
    thickness: number,
    r: number,
    g: number,
    b: number,
  ): void;
}

/** WebGPURenderer TSL `NodeMaterial` bundle for 3-mip Dual-Kawase bloom. */
export interface WebGPUBloomMaterials {
  downMats: readonly unknown[];
  upMats: readonly unknown[];
  setDownParams(mipIndex: number, tx: number, ty: number, threshold: number): void;
  setUpParams(
    passIndex: number,
    tx: number,
    ty: number,
    radius: number,
    strength: number,
  ): void;
  dispose(): void;
}

/** Native `three/tsl` `NodeMaterial` handle for planar mirror reflections on `WebGPURenderer`. */
export interface WebGPUPlanarMirrorMaterialHandle {
  material: unknown;
  setParams(
    texture: unknown,
    textureMatrixElements: ArrayLike<number>,
    tint: {readonly r: number; readonly g: number; readonly b: number},
    fallbackColor: {readonly r: number; readonly g: number; readonly b: number},
    worldNormal: {readonly x: number; readonly y: number; readonly z: number},
    roughness: number,
    distFade: number,
    texelSizeX: number,
    texelSizeY: number,
    side: number,
  ): void;
  dispose(): void;
}

/** Native `three/tsl` flat room-neutral depth-termination fallback material for WebGPU mirrors. */
export interface WebGPUPlanarMirrorFallbackHandle {
  material: unknown;
  setColor(
    color: {readonly r: number; readonly g: number; readonly b: number},
    side: number,
  ): void;
  dispose(): void;
}

/** Provider installed by `three-live/webgpu` supplying TSL `NodeMaterial`s. */
export interface WebGPUNodeShaderProvider {
  createContactShadowMaterials(
    rtATexture: unknown,
    rtBTexture: unknown,
    initialOpacity: number,
  ): WebGPUContactShadowMaterials;
  createOutlineMaterial(
    vpW: number,
    vpH: number,
    thickness: number,
  ): WebGPUOutlineMaterialHandle;
  createBloomMaterials(
    sceneTex: unknown,
    mipTextures: readonly unknown[],
    width: number,
    height: number,
  ): WebGPUBloomMaterials;
  createPlanarMirrorMaterial?(
    initialTexture: unknown,
    side: number,
  ): WebGPUPlanarMirrorMaterialHandle;
  createPlanarMirrorFallbackMaterial?(
    initialColor: {readonly r: number; readonly g: number; readonly b: number},
    side: number,
  ): WebGPUPlanarMirrorFallbackHandle;
  rasterizeTexture?(
    renderer: unknown,
    tex: unknown,
    w: number,
    h: number,
    toCanvas: (
      src: ArrayLike<number>,
      sw: number,
      sh: number,
      w: number,
      h: number,
      flipY: boolean,
      encSrgb: boolean,
    ) => HTMLCanvasElement | null,
  ): Promise<HTMLCanvasElement | null> | null;
  syncSceneEnvironmentNode?(scene: unknown, envTex: unknown): void;
}

/** Hydrated native `three/tsl` `MeshStandardNodeMaterial` with live uniforms. */
export interface HydratedWebGPUTslMaterial {
  material: unknown;
  setUniform(slot: number, vec4: readonly [number, number, number, number]): void;
  setTime(elapsedSec: number): void;
}

/** Optional `extras.tsl` -> `MeshStandardNodeMaterial` hydrator for WebGPU. */
export type TslWebGPUHydrator = (
  sourceMat: unknown,
  graph: unknown,
  elapsedSec: number,
) => HydratedWebGPUTslMaterial | null;

/** Compiled WebGPU WGSL shaders for a validated `extras.tsl` graph. */
export interface CompiledTslWgsl {
  readonly hash: string;
  readonly pbrWgsl: string;
  readonly shadowDepthWgsl: string | null;
}

/** Runtime TSL material uniform/time state shared with WebGPU accelerator. */
export interface TslMaterialRuntimeState {
  readonly hash: string;
  readonly graph: unknown;
  /** 68-float (`272 B`) staging buffer: `[0..63] = params`, `[64] = uTslTime`. */
  readonly buf68: Float32Array;
  readonly usesTime: boolean;
  readonly usesVertexPosition: boolean;
  readonly version: number;
}

/** Optional TSL-to-WGSL compiler registered by `three-live-tsl`. */
export type TslWgslCompiler = (
  graph: unknown,
  basePbrWgsl: string,
  baseShadowDepthWgsl: string,
) => CompiledTslWgsl | null;

/** Resolves live TSL runtime state for `(viewer, materialIndex)`. */
export type TslMaterialResolver = (
  viewer: object,
  materialIndex: number | undefined,
) => TslMaterialRuntimeState | null;

/** Optional TSL-to-USDA `UsdShade` / MaterialX NodeGraph serializer (`B3`). */
export type TslUsdzSerializer = (
  rawTsl: unknown,
  matSafeId: string,
  basePbrInputsUsda: string,
) => {
  readonly nodeGraphUsda: string;
  readonly surfaceConnections: Readonly<Record<string, string>>;
  readonly surfaceInputsUsda?: string;
  readonly usesTime?: boolean;
} | null;

/** Host `<three-live>` / `<xr-live>` `renderer` attribute preference. */
export type RendererPreference = 'auto' | 'webgpu' | 'webgl2' | 'threejs';

/** Per-pass parameters forwarded from `ThreeView.render` to `GPUSceneAccelerator`. */
export interface GPUSceneRenderParams {
  readonly viewer: object;
  readonly vp: Float32Array;
  readonly proj: Float32Array;
  readonly view: Float32Array;
  readonly eyePos: readonly [number, number, number];
  readonly toneMappingIndex: number;
  readonly viewport: readonly [number, number, number, number];
  readonly eye: 'left' | 'right' | 'none';
  readonly clear: boolean;
  readonly isAR: boolean;
}

/** Optional WebGPU scene renderer registered on `SharedThreeLiveRegistry`. */
export interface GPUSceneAccelerator {
  /**
   * Renders `params.viewer`'s scene via WebGPU (`GPURenderBundle` + storage
   * matrix buffer). Returns `true` when the WebGPU layer drew the pass so
   * `ThreeView` skips its per-mesh WebGL2 uniform/draw loop, or `false` to fall
   * back seamlessly to WebGL2 for this frame.
   */
  renderScene(
    viewer: object,
    vp: Float32Array,
    proj: Float32Array,
    view: Float32Array,
    eyePos: readonly [number, number, number],
    toneMappingIndex: number,
    viewport: readonly [number, number, number, number],
    eye: 'left' | 'right' | 'none',
    clear: boolean,
    isAR: boolean,
  ): boolean;
  /**
   * Optional coarse GPU Color-ID mesh pick (`>= 0` mesh index, `-1` miss, or
   * `null` to fall back to WebGL2/CPU picking).
   */
  pickMesh?(
    viewer: object,
    canvasX: number,
    canvasY: number,
    vp: Float32Array,
  ): number | null;
  /** Returns true when WebGPU is ready to render `viewer` this frame. */
  willRenderScene?(viewer: object): boolean;
  /** Hides any WebGPU scene layer associated with `viewer`. */
  hideLayer?(viewer: object): void;
  /** Releases all WebGPU buffers, textures, and canvas state for `viewer`. */
  disposeViewer?(viewer: object): void;
}

/** Shared `GPUDevice` provider stored on `SharedThreeLiveRegistry`. */
export interface SharedWebGPUDeviceProvider {
  acquireDevice(): Promise<unknown>;
  peekDevice(): unknown;
  getCanvasFormat(): string;
}

/** Parameters passed from `XRSplatLoader` to an installed WebGPU splat accelerator. */
export interface SplatGPUDrawParams {
  readonly viewer: unknown;
  readonly mesh: object;
  readonly data: unknown;
  readonly vp: Float32Array;
  readonly mvp: Float32Array;
  readonly model: Float32Array;
  readonly modelView: Float32Array | null;
  readonly cameraPos: readonly number[] | null;
  readonly focalX: number;
  readonly focalY: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly highQualitySH: boolean;
  readonly eye: 'left' | 'right' | 'none';
  readonly standalone?: boolean;
}

/** Pre-sorted indices / SH colors returned in hybrid WebGPU coprocessor mode. */
export interface SplatGPUFrameOutput {
  readonly order?: Uint32Array | null;
  readonly colors?: Uint8Array | null;
  readonly shHandled?: boolean;
}

/** Optional WebGPU Gaussian Splatting accelerator registered on `SharedThreeLiveRegistry`. */
export interface SplatGPUAccelerator {
  beginFrame?(viewer: object): void;
  drawCloud(
    params: SplatGPUDrawParams,
  ): 'rendered' | SplatGPUFrameOutput | null;
  endFrame?(viewer: object): void;
  hideOverlay?(viewer: object): void;
  disposeCloud?(data: unknown): void;
  disposeViewer?(viewer: object): void;
}

/** Mutable per-run procedural state (survives the hardened, frozen registry). */
export interface ProceduralRunState {
  proceduralRunEpoch: number;
  proceduralTexturesMode: 'embed' | 'defer';
  /** Warm realms keep preset pixels in the private memo across compiles. */
  retainPixels?: boolean;
}

/**
 * Returns the shared `reg.proceduralRun` holder (`proceduralTexturesMode` +
 * `proceduralRunEpoch`), creating it while the registry is still extensible.
 */
export function getProceduralRunState(): ProceduralRunState | null {
  const reg = getSharedRegistry() as {proceduralRun?: ProceduralRunState};
  if (!reg.proceduralRun && Object.isExtensible(reg)) {
    reg.proceduralRun = {proceduralRunEpoch: 0, proceduralTexturesMode: 'embed'};
  }
  return reg.proceduralRun ?? null;
}

export function getSharedRegistry(): SharedThreeLiveRegistry {
  const g = (typeof globalThis !== 'undefined' ? globalThis : {}) as Record<
    string,
    unknown
  >;
  if (!g[SHARED_REGISTRY_KEY]) {
    const registry: SharedThreeLiveRegistry = {
      plugins: [],
      decoders: new Map<string, unknown>(),
    };
    try {
      Object.defineProperty(g, SHARED_REGISTRY_KEY, {
        value: registry,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    } catch {
      g[SHARED_REGISTRY_KEY] = registry;
    }
  }
  return g[SHARED_REGISTRY_KEY] as SharedThreeLiveRegistry;
}

export const registeredPlugins: ThreeLivePlugin[] = getSharedRegistry().plugins;

/**
 * Schedules a fresh render frame on every live `ThreeJsView` instance so
 * late-loaded visual plugins activate immediately even on idle viewers.
 */
export function wakeLiveViewers(): void {
  const wakers = getSharedRegistry().liveViewerWakers;
  if (!wakers || wakers.size === 0) return;
  for (const wake of wakers) {
    try {
      wake();
    } catch {
      // Ignore disposed or headless viewer errors during late-load wakeup.
    }
  }
}

/**
 * Registers a self-contained installer function that extends `THREE` and the
 * shared registry both on the host thread and inside isolated Web Worker
 * sandboxes.
 */
export function registerWorkerExtensionInstaller(
  installer: (threeNs: unknown, reg: unknown) => void,
): void {
  const reg = getSharedRegistry();
  if (!reg.workerExtensionInstallers) {
    reg.workerExtensionInstallers = [];
  }
  if (!reg.workerExtensionInstallers.includes(installer)) {
    reg.workerExtensionInstallers.push(installer);
  }
}

export function registerPlugin(plugin: ThreeLivePlugin): void {
  const reg = getSharedRegistry();
  if (!reg.plugins.some((p) => p.name === plugin.name)) {
    reg.plugins.push(plugin);
  }
  if (reg.pluginRegisteredListeners) {
    for (const listener of reg.pluginRegisteredListeners) {
      listener(plugin);
    }
  }
  plugin.onRegister?.();
  if (plugin.onMeshHover && !reg.meshHover) {
    console.warn(
      `${LOG_PREFIX_LOWER} plugin "${plugin.name}" defines onMeshHover but no hover host is installed; ` +
        'load three-live/interactivity or call installMeshHover().',
    );
  }
}

export function getRegisteredPlugins(): readonly ThreeLivePlugin[] {
  return getSharedRegistry().plugins;
}

/**
 * Evaluates `capability` at a plugin access point via the shared registry
 * (with a fail-closed fallback when loaded without `ThreeLiveElement`).
 */
export function checkPluginCapability(
  host: unknown,
  capability: ThreeLiveCapabilityName,
  feature: string,
  options?: {readonly url?: string; readonly dedup?: boolean},
): boolean {
  const reg = getSharedRegistry();
  if (reg.checkCapability) {
    return reg.checkCapability(host, capability, feature, options);
  }
  const h = (host && typeof host === 'object' ? host : null) as {
    checkCapability?: (
      c: string,
      f: string,
      o?: {readonly url?: string; readonly dedup?: boolean},
    ) => boolean;
  } | null;
  if (typeof h?.checkCapability === 'function') {
    return h.checkCapability(capability, feature, options);
  }
  return false;
}

/**
 * Evaluates whether `capability` is currently granted on `host` without
 * logging a warning or dispatching `three-capability-denied`.
 */
export function hasPluginCapability(
  host: unknown,
  capability: ThreeLiveCapabilityName,
  url?: string,
): boolean {
  const reg = getSharedRegistry();
  if (reg.hasCapability) return reg.hasCapability(host, capability, url);
  const h = (host && typeof host === 'object' ? host : null) as {
    hasCapability?: (c: string, u?: string) => boolean;
  } | null;
  return typeof h?.hasCapability === 'function'
    ? h.hasCapability(capability, url)
    : false;
}
