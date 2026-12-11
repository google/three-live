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
 * - Cross-origin decoder/transcoder URLs strictly obey Three-Live's
 *   `remote_content` / `network` capability model (never silently phoning home
 *   to third-party CDNs).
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
import {getDecoder} from './glb-utils';
import {checkPluginCapability, getSharedRegistry} from './plugin';

const EXT_DRACO = 'KHR_draco_mesh_compression';
const EXT_KTX2 = 'KHR_texture_basisu';
const EXT_MESHOPT = 'EXT_meshopt_compression';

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
  const requiresMeshopt = req.has(EXT_MESHOPT);
  return {
    usesDraco: requiresDraco || used.has(EXT_DRACO),
    requiresDraco,
    usesKtx2: requiresKtx2 || used.has(EXT_KTX2),
    requiresKtx2,
    usesMeshopt: requiresMeshopt || used.has(EXT_MESHOPT),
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

export class CompressionLoaderManager {
  private hasManualDraco = false;
  private hasManualKtx2 = false;
  private hasManualMeshopt = false;

  private ownedDracoLoader: DRACOLoader | null = null;
  private ownedDracoPath: string | null = null;
  // tslint:disable-next-line:no-any
  private ownedKtx2Loader: {dispose?: () => void} | null = null;
  private wiredKtx2Path: string | null = null;
  private activeDraco = false;
  private activeKtx2 = false;
  private activeMeshopt = false;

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
      this.wireDraco(usage.requiresDraco, reg.dracoDecoderPath ?? null, loader, host);
    }
    if (usage.usesKtx2 && !this.hasManualKtx2) {
      this.wireKtx2(
        usage.requiresKtx2,
        reg.ktx2TranscoderPath ?? null,
        reg.ktx2Loader ?? getDecoder('ktx2') ?? null,
        loader,
        renderer,
        host,
      );
    }
    if (usage.usesMeshopt && !this.hasManualMeshopt) {
      this.wireMeshopt(
        usage.requiresMeshopt,
        reg.meshoptDecoder ?? getDecoder('meshopt') ?? null,
        loader,
      );
    }
    return usage;
  }

  private wireDraco(
    required: boolean,
    configuredPath: string | null,
    loader: GLTFLoader,
    host: unknown,
  ): void {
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

    const path = configuredPath?.trim() || '';
    if (!path) {
      if (required) {
        throw new Error(
          `Model requires ${EXT_DRACO}. Set ThreeLiveElement.dracoDecoderPath = "/draco/" (self-hosted decoder directory) or attach a DRACOLoader via viewer.setDRACOLoader().`,
        );
      }
      return;
    }

    if (!isDecoderPathAllowed(host, path, 'dracoDecoder')) {
      throw new Error(
        `Capability 'remote_content' denied for Draco decoder path "${sanitizeDiagnosticUrl(path)}". Grant 'remote_content' or self-host Draco on the same origin.`,
      );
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
    configuredPath: string | null,
    // tslint:disable-next-line:no-any
    configuredLoader: any,
    loader: GLTFLoader,
    renderer: THREE.WebGLRenderer,
    host: unknown,
  ): void {
    const path = configuredPath?.trim() || '';
    if (path && !isDecoderPathAllowed(host, path, 'ktx2Transcoder')) {
      throw new Error(
        `Capability 'remote_content' denied for KTX2 transcoder path "${sanitizeDiagnosticUrl(path)}". Grant 'remote_content' or self-host Basis/KTX2 on the same origin.`,
      );
    }

    if (!configuredLoader) {
      if (required) {
        const hint = path
          ? `Provide ThreeLiveElement.ktx2Loader = KTX2Loader (from "three/examples/jsm/loaders/KTX2Loader.js") alongside ThreeLiveElement.ktx2TranscoderPath, or call viewer.setKTX2Loader().`
          : `Set ThreeLiveElement.ktx2TranscoderPath = "/basis/" and ThreeLiveElement.ktx2Loader = KTX2Loader, or attach a KTX2Loader via viewer.setKTX2Loader().`;
        throw new Error(`Model requires ${EXT_KTX2}. ${hint}`);
      }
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

  private wireMeshopt(
    required: boolean,
    // tslint:disable-next-line:no-any
    decoder: any,
    loader: GLTFLoader,
  ): void {
    if (!decoder) {
      if (required) {
        throw new Error(
          `Model requires ${EXT_MESHOPT}. Set ThreeLiveElement.meshoptDecoder = MeshoptDecoder or attach one via viewer.setMeshoptDecoder().`,
        );
      }
      return;
    }
    loader.setMeshoptDecoder(decoder);
    this.activeMeshopt = true;
  }

  public dispose(): void {
    this.ownedDracoLoader?.dispose();
    this.ownedDracoLoader = null;
    this.ownedDracoPath = null;
    this.ownedKtx2Loader?.dispose?.();
    this.ownedKtx2Loader = null;
    this.wiredKtx2Path = null;
    this.activeDraco = false;
    this.activeKtx2 = false;
    this.activeMeshopt = false;
  }
}
