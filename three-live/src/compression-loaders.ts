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
 * @fileoverview Capability-safe lazy compression loader wiring (`Draco`,
 * `KTX2`, `Meshopt`) for `ThreeJsView`.
 *
 * Inspects glTF `extensionsUsed` / `extensionsRequired` before parsing so:
 * - Uncompressed `.glb` assets incur zero worker/loader allocations.
 * - Decoder locations default to the same CDN URLs as `<model-viewer>` v4.4.0
 *   (gstatic Draco / Basis), unless the host sets them or the build compiles
 *   the defaults out (`THREE_LIVE_DEFAULT_DECODER_LOCATIONS=false`, see
 *   `decoder-locations.ts`).
 * - Every cross-origin decoder/transcoder URL, default or not, goes through
 *   Three-Live's `remote_content` / `network` capability check. The viewer
 *   bundle grants them by default (`CAPABILITIES_VIEWER`), like
 *   `<model-viewer>`; a `<three-live>` without them fails with a capability
 *   error instead of fetching.
 * - Missing required decoders fail with clear, actionable configuration errors.
 * - Owned decoder worker pools are disposed cleanly on `ThreeJsView.dispose()`.
 */

import type * as THREE from 'three';
import {DRACOLoader} from 'three/examples/jsm/loaders/DRACOLoader.js';
import type {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  isNonNetworkUrl,
  isSameOriginRelativeUrl,
  sanitizeDiagnosticUrl,
} from './capabilities';
import {
  resolveDracoDecoderLocation,
  resolveKtx2TranscoderLocation,
} from './decoder-locations';
import {getDecoder} from './glb-utils';
import {
  checkPluginCapability,
  getSharedRegistry,
  hasPluginCapability,
} from './plugin';

const EXT_DRACO = 'KHR_draco_mesh_compression';
const EXT_KTX2 = 'KHR_texture_basisu';
const EXT_MESHOPT = 'EXT_meshopt_compression';
const KHR_MESHOPT = 'KHR_meshopt_compression';

export interface CompressionExtensionUsage {
  readonly usesDraco: boolean;
  readonly requiresDraco: boolean;
  readonly usesKtx2: boolean;
  readonly requiresKtx2: boolean;
  readonly usesMeshopt: boolean;
  readonly requiresMeshopt: boolean;
}

/**
 * Inspects glTF JSON `extensionsUsed` / `extensionsRequired` for Draco, KTX2,
 * and Meshopt compression extensions.
 */
// tslint:disable-next-line:no-any
export function detectCompressionExtensions(gltf: any): CompressionExtensionUsage {
  const used = new Set<string>(
    Array.isArray(gltf?.extensionsUsed) ? gltf.extensionsUsed : [],
  );
  const req = new Set<string>(
    Array.isArray(gltf?.extensionsRequired) ? gltf.extensionsRequired : [],
  );
  const requiresDraco = req.has(EXT_DRACO);
  const requiresKtx2 = req.has(EXT_KTX2);
  const requiresMeshopt = req.has(EXT_MESHOPT) || req.has(KHR_MESHOPT);
  return {
    usesDraco: requiresDraco || used.has(EXT_DRACO),
    requiresDraco,
    usesKtx2: requiresKtx2 || used.has(EXT_KTX2),
    requiresKtx2,
    usesMeshopt: requiresMeshopt || used.has(EXT_MESHOPT) || used.has(KHR_MESHOPT),
    requiresMeshopt,
  };
}

/**
 * Enforces capability checks on decoder/transcoder URLs: same-origin relative
 * paths and `blob:`/`data:` URLs are permitted without `remote_content`, while
 * cross-origin URLs strictly require `remote_content` (and `network`).
 */
export function isDecoderPathAllowed(
  host: unknown,
  rawPath: string,
  feature: string,
): boolean {
  const trimmed = String(rawPath ?? '').trim();
  if (!trimmed) return false;
  if (isNonNetworkUrl(trimmed) || isSameOriginRelativeUrl(trimmed)) {
    return true;
  }
  return checkPluginCapability(host, 'remote_content', feature, {url: trimmed});
}

/** Same-origin / `blob:` / `data:` paths, or `remote_content` granted (no event). */
function isDecoderPathPermitted(host: unknown, path: string): boolean {
  return (
    isNonNetworkUrl(path) ||
    isSameOriginRelativeUrl(path) ||
    hasPluginCapability(host, 'remote_content', path)
  );
}

function capabilityError(what: string, path: string): Error {
  return new Error(
    `Capability 'remote_content' denied for ${what} "${sanitizeDiagnosticUrl(path)}". Grant 'remote_content' or self-host it on the same origin.`,
  );
}

const meshoptScripts = new Map<string, Promise<unknown>>();

/**
 * Loads a `meshopt_decoder.js` script (which defines `self.MeshoptDecoder`)
 * once per URL, like `<model-viewer>`'s `meshoptDecoderLocation`.
 */
function loadMeshoptDecoderScript(url: string): Promise<unknown> {
  let p = meshoptScripts.get(url);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.onload = () => resolve();
      script.onerror = () =>
        reject(new Error(`Failed to load Meshopt decoder "${sanitizeDiagnosticUrl(url)}".`));
      script.async = true;
      script.src = url;
      document.head.appendChild(script);
    }).then(async () => {
      // tslint:disable-next-line:no-any
      const decoder = (globalThis as any).MeshoptDecoder;
      if (!decoder) throw new Error('Meshopt decoder script did not define MeshoptDecoder.');
      await decoder.ready;
      return decoder;
    });
    p.catch(() => meshoptScripts.delete(url));
    meshoptScripts.set(url, p);
  }
  return p;
}

interface SharedKtx2 {
  // tslint:disable-next-line:no-any
  loader: any;
  refs: number;
}

/**
 * Default `KTX2Loader` instances shared by every view, one per transcoder
 * path (like `<model-viewer>`'s single static loader), so N elements do not
 * spin up N worker pools.
 */
const sharedKtx2 = new Map<string, SharedKtx2>();

function acquireSharedKtx2(
  // tslint:disable-next-line:no-any
  ctor: any,
  path: string,
  renderer: THREE.WebGLRenderer,
): unknown {
  let entry = sharedKtx2.get(path);
  if (!entry) {
    const loader = new ctor();
    loader.setTranscoderPath?.(path);
    try {
      loader.detectSupport?.(renderer);
    } catch {
      // Mock renderers without full WebGL extension queries.
    }
    entry = {loader, refs: 0};
    sharedKtx2.set(path, entry);
  }
  entry.refs++;
  return entry.loader;
}

function releaseSharedKtx2(path: string): void {
  const entry = sharedKtx2.get(path);
  if (entry && --entry.refs <= 0) {
    sharedKtx2.delete(path);
    entry.loader.dispose?.();
  }
}

export class CompressionLoaderManager {
  private hasManualDraco = false;
  private hasManualKtx2 = false;
  private hasManualMeshopt = false;

  private ownedDracoLoader: DRACOLoader | null = null;
  private ownedDracoPath: string | null = null;
  // tslint:disable-next-line:no-any
  private ownedKtx2Loader: {dispose?: () => void} | null = null;
  private wiredKtx2Path: string | null = null;
  /** Transcoder path of the shared default `KTX2Loader` this view holds. */
  private sharedKtx2Path: string | null = null;
  private activeDraco = false;
  private activeKtx2 = false;
  private activeMeshopt = false;
  /** Default `KTX2Loader` class resolved by {@link preload}. */
  // tslint:disable-next-line:no-any
  private defaultKtx2: any = null;
  /** `MeshoptDecoder` loaded from `meshoptDecoderLocation` by {@link preload}. */
  private locationMeshopt: unknown = null;
  /** Registered meshopt decoder whose `.ready` promise rejected (skip wiring on optional extensions). */
  private failedMeshopt: unknown = null;

  public get hasActiveDracoLoader(): boolean {
    return this.activeDraco;
  }

  public get hasActiveKtx2Loader(): boolean {
    return this.activeKtx2;
  }

  public get hasActiveMeshoptDecoder(): boolean {
    return this.activeMeshopt;
  }

  public markManualDraco(attached: boolean): void {
    this.hasManualDraco = attached;
    this.activeDraco = attached;
  }

  public markManualKtx2(attached: boolean): void {
    this.hasManualKtx2 = attached;
    this.activeKtx2 = attached;
  }

  public markManualMeshopt(attached: boolean): void {
    this.hasManualMeshopt = attached;
    this.activeMeshopt = attached;
  }

  /**
   * Async step run before {@link prepareForGltf}: resolves the bundle's
   * default `KTX2Loader` (registered as `ktx2DefaultLoader`, a lazy import)
   * and loads `meshoptDecoderLocation`, only when `gltf` needs them and the
   * host has not provided its own. Failures only reject the load when the
   * extension is required (or the host-set location is denied).
   */
  // tslint:disable-next-line:no-any
  public preload(gltf: any, host: unknown): Promise<void> | null {
    const usage = detectCompressionExtensions(gltf);
    const reg = getSharedRegistry();
    const needKtx2 =
      usage.usesKtx2 &&
      !this.hasManualKtx2 &&
      !this.defaultKtx2 &&
      !reg.ktx2Loader &&
      !getDecoder('ktx2') &&
      typeof reg.ktx2DefaultLoader === 'function' &&
      Boolean(resolveKtx2TranscoderLocation());
    const url = reg.meshoptDecoderLocation?.trim();
    // tslint:disable-next-line:no-any
    const registeredMeshopt = (reg.meshoptDecoder ?? getDecoder('meshopt')) as any;
    const needMeshoptReady =
      usage.usesMeshopt &&
      !this.hasManualMeshopt &&
      Boolean(registeredMeshopt?.ready) &&
      registeredMeshopt?.isReady !== true;
    const needMeshopt =
      usage.usesMeshopt &&
      Boolean(url) &&
      !this.locationMeshopt &&
      !this.hasManualMeshopt &&
      !registeredMeshopt;
    if (!needKtx2 && !needMeshopt && !needMeshoptReady) return null;
    return (async () => {
      if (needKtx2) {
        try {
          this.defaultKtx2 = await reg.ktx2DefaultLoader!();
        } catch (err) {
          if (usage.requiresKtx2) throw err;
        }
      }
      if (needMeshoptReady) {
        try {
          await registeredMeshopt.ready;
          if (this.failedMeshopt === registeredMeshopt) {
            this.failedMeshopt = null;
          }
        } catch (err) {
          this.failedMeshopt = registeredMeshopt;
          if (usage.requiresMeshopt) throw err;
        }
      }
      if (needMeshopt) {
        if (!isDecoderPathAllowed(host, url!, 'meshoptDecoder')) {
          throw capabilityError('Meshopt decoder', url!);
        }
        try {
          this.locationMeshopt = await loadMeshoptDecoderScript(url!);
        } catch (err) {
          if (usage.requiresMeshopt) throw err;
        }
      }
    })();
  }

  /**
   * Lazily attaches configured Draco, KTX2, and Meshopt decoders to `loader`
   * ONLY when `gltf` actually references the corresponding extension.
   */
  public prepareForGltf(
    // tslint:disable-next-line:no-any
    gltf: any,
    loader: GLTFLoader,
    renderer: THREE.WebGLRenderer,
    host: unknown,
  ): CompressionExtensionUsage {
    const usage = detectCompressionExtensions(gltf);
    if (!usage.usesDraco && !usage.usesKtx2 && !usage.usesMeshopt) {
      return usage;
    }

    const reg = getSharedRegistry();

    if (usage.usesDraco && !this.hasManualDraco) {
      this.wireDraco(usage.requiresDraco, loader, host);
    }
    if (usage.usesKtx2 && !this.hasManualKtx2) {
      this.wireKtx2(usage.requiresKtx2, loader, renderer, host);
    }
    if (usage.usesMeshopt && !this.hasManualMeshopt) {
      const candidate =
        reg.meshoptDecoder ?? getDecoder('meshopt') ?? this.locationMeshopt ?? null;
      const effectiveDecoder =
        candidate && candidate === this.failedMeshopt ? null : candidate;
      const reqList = Array.isArray(gltf?.extensionsRequired) ? gltf.extensionsRequired : [];
      const extLabel =
        reqList.includes(KHR_MESHOPT) && !reqList.includes(EXT_MESHOPT)
          ? KHR_MESHOPT
          : EXT_MESHOPT;
      this.wireMeshopt(usage.requiresMeshopt, effectiveDecoder, loader, extLabel);
    }
    return usage;
  }

  private wireDraco(required: boolean, loader: GLTFLoader, host: unknown): void {
    // tslint:disable-next-line:no-any
    const registered = getDecoder('draco') as any;
    if (
      registered &&
      typeof registered === 'object' &&
      (typeof registered.decodeDracoFile === 'function' ||
        typeof registered.setDecoderPath === 'function')
    ) {
      loader.setDRACOLoader(registered);
      this.activeDraco = true;
      return;
    }

    const path = resolveDracoDecoderLocation();
    if (!path) {
      if (required) {
        throw new Error(
          `Model requires ${EXT_DRACO}. Set ModelViewerElement.dracoDecoderLocation (alias ThreeLiveElement.dracoDecoderPath) = "/draco/" (decoder directory) or attach a DRACOLoader via viewer.setDRACOLoader().`,
        );
      }
      return;
    }

    // A default (not host-set) location for an optional extension is skipped
    // quietly when the host may not fetch it.
    const isDefault = getSharedRegistry().dracoDecoderPath == null;
    if (!required && isDefault && !isDecoderPathPermitted(host, path)) return;
    if (!isDecoderPathAllowed(host, path, 'dracoDecoder')) {
      throw capabilityError('Draco decoder path', path);
    }

    if (!this.ownedDracoLoader || this.ownedDracoPath !== path) {
      this.ownedDracoLoader?.dispose();
      const draco = new DRACOLoader();
      draco.setDecoderPath(path);
      this.ownedDracoLoader = draco;
      this.ownedDracoPath = path;
    }
    loader.setDRACOLoader(this.ownedDracoLoader);
    this.activeDraco = true;
  }

  private wireKtx2(
    required: boolean,
    loader: GLTFLoader,
    renderer: THREE.WebGLRenderer,
    host: unknown,
  ): void {
    const reg = getSharedRegistry();
    const hostLoader = reg.ktx2Loader ?? getDecoder('ktx2') ?? null;
    const explicitPath = reg.ktx2TranscoderPath?.trim() || '';
    const defaultCtor = hostLoader ? null : this.defaultKtx2;
    const configuredLoader = hostLoader ?? defaultCtor;

    if (!configuredLoader) {
      if (required) {
        const hint = explicitPath
          ? `Provide ThreeLiveElement.ktx2Loader = KTX2Loader (from "three/examples/jsm/loaders/KTX2Loader.js") alongside ThreeLiveElement.ktx2TranscoderPath, or use the three-live-viewer bundle, or call viewer.setKTX2Loader().`
          : `Set ThreeLiveElement.ktx2TranscoderPath (alias ModelViewerElement.ktx2TranscoderLocation) = "/basis/" and ThreeLiveElement.ktx2Loader = KTX2Loader, or attach a KTX2Loader via viewer.setKTX2Loader().`;
        throw new Error(`Model requires ${EXT_KTX2}. ${hint}`);
      }
      return;
    }

    // The default transcoder location only applies to loaders built here; a
    // host-provided instance keeps its own transcoder path.
    const path =
      explicitPath ||
      (typeof configuredLoader !== 'object' ? resolveKtx2TranscoderLocation() : '');
    if (path) {
      if (!required && !explicitPath && !isDecoderPathPermitted(host, path)) {
        return;
      }
      if (!isDecoderPathAllowed(host, path, 'ktx2Transcoder')) {
        throw capabilityError('KTX2 transcoder path', path);
      }
    }

    if (defaultCtor) {
      if (this.sharedKtx2Path !== path) {
        this.releaseShared();
        loader.setKTX2Loader(acquireSharedKtx2(defaultCtor, path, renderer) as never);
        this.sharedKtx2Path = path;
      } else {
        loader.setKTX2Loader(sharedKtx2.get(path)!.loader);
      }
      this.activeKtx2 = true;
      return;
    }

    // tslint:disable-next-line:no-any
    let instance: any = null;
    let isOwned = false;
    if (typeof configuredLoader === 'function') {
      if (this.ownedKtx2Loader && this.wiredKtx2Path === path) {
        instance = this.ownedKtx2Loader;
        isOwned = true;
      } else {
        this.ownedKtx2Loader?.dispose?.();
        const isCtor = Boolean(
          configuredLoader.prototype &&
            (typeof configuredLoader.prototype.setTranscoderPath === 'function' ||
              typeof configuredLoader.prototype.detectSupport === 'function' ||
              typeof configuredLoader.prototype.parse === 'function'),
        );
        instance = isCtor ? new configuredLoader() : configuredLoader(renderer);
        isOwned = true;
      }
    } else if (typeof configuredLoader === 'object') {
      instance = configuredLoader;
    }

    if (!instance) {
      if (required) {
        throw new Error(`Model requires ${EXT_KTX2}, but configured ktx2Loader returned empty.`);
      }
      return;
    }

    if (path && typeof instance.setTranscoderPath === 'function') {
      instance.setTranscoderPath(path);
    }
    if (typeof instance.detectSupport === 'function') {
      try {
        instance.detectSupport(renderer);
      } catch {
        // Ignore mock renderers that lack full WebGL extension queries.
      }
    }
    if (isOwned) {
      this.ownedKtx2Loader = instance;
      this.wiredKtx2Path = path;
    }
    loader.setKTX2Loader(instance);
    this.activeKtx2 = true;
  }

  private releaseShared(): void {
    if (this.sharedKtx2Path !== null) {
      releaseSharedKtx2(this.sharedKtx2Path);
      this.sharedKtx2Path = null;
    }
  }

  private wireMeshopt(
    required: boolean,
    // tslint:disable-next-line:no-any
    decoder: any,
    loader: GLTFLoader,
    extLabel: string = EXT_MESHOPT,
  ): void {
    if (!decoder || decoder.supported === false) {
      if (required) {
        throw new Error(
          `Model requires ${extLabel}. Import 'three-live/meshopt' (or load three-live-meshopt.min.js) for offline decoding, set ThreeLiveElement.meshoptDecoder = MeshoptDecoder, set ModelViewerElement.meshoptDecoderLocation = "<meshopt_decoder.js URL>", or attach one via viewer.setMeshoptDecoder().`,
        );
      }
      loader.setMeshoptDecoder(null as never);
      this.activeMeshopt = false;
      return;
    }
    loader.setMeshoptDecoder(decoder);
    this.activeMeshopt = true;
  }

  /**
   * Resolves a configured or default `KTX2Loader` instance for standalone KTX2
   * texture loading (`el.createTexture(uri, 'image/ktx2')`).
   */
  public async resolveKtx2Loader(
    renderer: THREE.WebGLRenderer,
    host: unknown,
    manualLoader?: unknown,
    // tslint:disable-next-line:no-any
  ): Promise<any> {
    if (manualLoader) return manualLoader;
    const reg = getSharedRegistry();
    if (
      !this.defaultKtx2 &&
      !reg.ktx2Loader &&
      !getDecoder('ktx2') &&
      typeof reg.ktx2DefaultLoader === 'function' &&
      resolveKtx2TranscoderLocation()
    ) {
      this.defaultKtx2 = await reg.ktx2DefaultLoader();
    }
    // tslint:disable-next-line:no-any
    let captured: any = null;
    this.wireKtx2(
      true,
      {setKTX2Loader: (inst: unknown) => (captured = inst)} as unknown as GLTFLoader,
      renderer,
      host,
    );
    return captured;
  }

  public dispose(): void {
    this.ownedDracoLoader?.dispose();
    this.ownedDracoLoader = null;
    this.ownedDracoPath = null;
    this.ownedKtx2Loader?.dispose?.();
    this.ownedKtx2Loader = null;
    this.wiredKtx2Path = null;
    this.releaseShared();
    this.defaultKtx2 = null;
    this.locationMeshopt = null;
    this.failedMeshopt = null;
    this.activeDraco = false;
    this.activeKtx2 = false;
    this.activeMeshopt = false;
  }
}
