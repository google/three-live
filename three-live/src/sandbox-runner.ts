/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Renderer-independent host-side sandbox runner.
 *
 * Launches untrusted procedural Three.js scripts inside a locked-down Web
 * Worker (`sandbox="worker"`) or an opaque-origin iframe + Worker
 * (`sandbox="iframe"`), and validates every message that crosses back into
 * the host realm.
 *
 * This module deliberately has no dependency on the authoring `THREE`
 * namespace, `three-convert`, `ThreeView`, `ThreeJsView`, or
 * `<three-live>`: the authoring engine is only ever evaluated *inside* the
 * worker (loaded from `sandboxEngineSrc` / `sandboxEngineSource`). That keeps
 * the main-thread cost of `three-live/sandbox` small. `three-author.ts`
 * re-exports everything here for backwards compatibility.
 */

import type {GLBData} from './glb-utils';
import {
  CLIENT_SCRIPTS_DISABLED_ERROR,
  CLIENT_SCRIPTS_DISABLED_TOAST,
} from './messages';
import {SHARED_REGISTRY_KEY} from './brand';
import {getSharedRegistry} from './plugin';
import {makePngDeflater, type PngDeflater} from './png-deflate';
import {decodeStoredPngRgba, type RawImage} from './raw-image';
import {
  getDefaultSandboxLimits,
  getSandboxLimitsPreset,
  resolveSandboxLimits,
  toRuntimeSecurityLimits,
  type RuntimeSecurityLimits,
  type SandboxLimits,
  type SandboxLimitsInput,
  type SandboxLimitsProfile,
} from './security-limits';

export {
  getDefaultSandboxLimits,
  getSandboxLimitsPreset,
  resolveSandboxLimits,
  type RuntimeSecurityLimits,
  type SandboxLimits,
  type SandboxLimitsInput,
  type SandboxLimitsProfile,
};

export interface ScriptExecutionCallbacks {
  onModelReady: (glbBuffer: ArrayBuffer | GLBData) => void;
  onUpdateTransforms?: (transforms: any) => void;
  onError?: (err: Error) => void;
  onToast?: (message: string) => void;
  /** The script finished (after its last model / transforms); the sandbox is retired. */
  onDone?: () => void;
}

export interface ScriptExecutionHandle {
  terminate: () => void;
  /** The runner calls `onDone` once the script has finished. */
  reportsDone?: boolean;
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

/**
 * Scene transfer format across the sandbox boundary:
 * - `'glb'` (default): binary glTF 2.0 `.glb` `ArrayBuffer`.
 * - `'structured'`: sanitized glTF JSON descriptor plus a transferred `bin`
 *   `ArrayBuffer` (`GLBData`). Skips GLB framing on the worker side and JSON
 *   re-parsing on the host, for hosts that hydrate into their own scene graph.
 */
export type SandboxTransferMode = 'glb' | 'structured';

/**
 * Per-run sandbox asset locations. Each one overrides the matching shared
 * setting (`setSandboxEngineSrc`, `setSandboxEngineSource`,
 * `setSandboxIframeSrc`) for this run only, so independent sandboxes on one
 * page (or a sandbox next to `<three-live>`) never change each other's
 * configuration.
 */
export interface SandboxEngineOverrides {
  /** Worker engine bundle URL (`http:`, `https:`, or `blob:`). */
  readonly engineSrc?: string | null;
  /** Inline worker engine source; takes precedence over `engineSrc`. */
  readonly engineSource?: string | null;
  /** `three-live-sandbox.html` URL for `sandbox="iframe"`. */
  readonly iframeSrc?: string | null;
}

export interface ScriptExecutionOptions extends SandboxEngineOverrides {
  readonly allowClientScripts?: boolean;
  /** Scene transfer format (default `'glb'`). */
  readonly transferMode?: SandboxTransferMode;
  /** AI textures for `userData.xr.material.prompt` (B5). */
  readonly texturePack?: SandboxTexturePack | null;
  /**
   * A-la-carte domain kits (`mechanical`, `architecture`, `industrial`,
   * `science`, `interior`, or `all`) to load inside the sandbox before the
   * scene script runs. Mirrors the `kits` attribute.
   */
  readonly kits?: readonly string[];
  /**
   * Optional fail-closed resource quotas (`'strict'`, `'web'`, `'studio'`, or
   * positive finite overrides). Defaults to `getSandboxLimits() ?? 'strict'`.
   * Trusted host JS only; never derive from untrusted scene scripts or markup.
   */
  readonly limits?: SandboxLimitsInput | null;
  /**
   * Procedural preset serialization: `'embed'` (default) bakes preset PNG
   * maps; `'defer'` skips full-res `THREE.ProceduralTexture` rasterization in
   * the sandbox (lazy pixels, bit-identical fallback averages) and emits
   * deferred recipes that three-live runtimes hydrate bit-identically.
   */
  readonly proceduralTextures?: 'embed' | 'defer';
  /**
   * Host-side procedural preset pixel cache (from
   * `createProceduralPresetCache()`), scoped to one sandbox session or
   * element. Matching presets are injected read-only into each fresh worker
   * and newly synthesized ones are reported back; outputs are byte-identical
   * with or without it. `null` / omitted disables it.
   */
  readonly presetCache?: ProceduralPresetCache | null;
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

/**
 * Inline engine source for one run: a per-run `engineSource` wins; a per-run
 * `engineSrc` URL opts out of any shared inline source; otherwise the shared
 * `setSandboxEngineSource` value applies.
 */
function resolveInlineEngineSource(
  override?: SandboxEngineOverrides,
): string | null {
  if (override?.engineSource) return override.engineSource;
  if (override?.engineSrc) return null;
  return getSandboxEngineSource();
}

function pickEngineOverrides(
  options?: SandboxEngineOverrides,
): SandboxEngineOverrides | undefined {
  if (!options) return undefined;
  const {engineSrc, engineSource, iframeSrc} = options;
  return engineSrc || engineSource || iframeSrc
    ? {engineSrc, engineSource, iframeSrc}
    : undefined;
}

function resolveSandboxEngineSrc(override?: SandboxEngineOverrides): string {
  if (override?.engineSource) return 'inline:three-live-bundle';
  const src = override?.engineSrc || getSandboxEngineSrc();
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
  'interior',
  'landscape',
  'furniture',
];

/** Optional add-on authoring bundles loadable via `kits` (not part of `three-live-kits.min.js`). */
const SANDBOX_ADDON_BUNDLES: Readonly<Record<string, {file: string; namespace: string}>> = {
  lighting: {file: 'three-live-lighting.min.js', namespace: 'AOBaker'},
  cad: {file: 'three-live-cad.min.js', namespace: 'TextGeometry'},
};

/**
 * Normalizes a `kits` attribute value (comma- or space-separated) or list into
 * unique lowercase kit names. `all` subsumes every individual domain kit (while
 * preserving optional add-ons like `lighting` and `cad`). Unknown names are kept so the
 * sandbox can reject them with a clear error.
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
 * Overrides the IIFE bundle URL for one domain kit (`architecture`, ...,
 * `landscape`, `furniture`, `lighting`, `cad`, or `all`). Pass `null` to fall back to
 * deriving it next to the engine bundle.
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
export function getSandboxKitSrc(
  name: string,
  engineSrcOverride?: string | null,
): string | null {
  const key = name.trim().toLowerCase();
  const addon = Object.prototype.hasOwnProperty.call(SANDBOX_ADDON_BUNDLES, key)
    ? SANDBOX_ADDON_BUNDLES[key]
    : null;
  if (key !== 'all' && SANDBOX_KIT_NAMES.indexOf(key) < 0 && !addon) return null;
  const configured = getSharedRegistry().sandboxKitSrcs?.[key];
  if (configured) return configured;
  const engineSrc = engineSrcOverride || getSandboxEngineSrc();
  if (!engineSrc || !isAllowedSandboxEngineUrl(engineSrc)) return null;
  const engineUrl = new URL(engineSrc, getBaseHref());
  if (engineUrl.protocol === 'blob:') return null;
  const file =
    key === 'all'
      ? 'three-live-kits.min.js'
      : addon
        ? addon.file
        : `three-live-kit-${key}.min.js`;
  return new URL(file, engineUrl).href;
}

/**
 * Resolves requested kit names to allowlisted bundle URLs. Kits whose
 * namespaces the host page already installed are skipped, because their
 * self-contained installers are serialized into the worker anyway.
 */
function resolveSandboxKitSrcs(
  kits: readonly string[] | undefined,
  engineSrcOverride?: string | null,
): string[] {
  const hostNs = getSharedRegistry().authorNamespace || {};
  const srcs: string[] = [];
  for (const name of parseSandboxKits(kits)) {
    const isAll = name === 'all';
    const addon = Object.prototype.hasOwnProperty.call(SANDBOX_ADDON_BUNDLES, name)
      ? SANDBOX_ADDON_BUNDLES[name]
      : null;
    if (!isAll && SANDBOX_KIT_NAMES.indexOf(name) < 0 && !addon) {
      throw new Error(`SecurityError: Unknown domain kit "${name}".`);
    }
    // `architecture` -> `Architecture`, `lighting` -> `AOBaker`, `cad` -> `TextGeometry`.
    if (addon) {
      if (hostNs[addon.namespace]) continue;
    } else if (
      (isAll ? SANDBOX_KIT_NAMES : [name]).every(
        (n) => hostNs[n[0].toUpperCase() + n.slice(1)],
      )
    ) {
      continue;
    }
    const src = getSandboxKitSrc(name, engineSrcOverride);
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

export function getSandboxIframeSrc(
  engineSrcOverride?: string | null,
): string | null {
  const configured = getSharedRegistry().sandboxIframeSrc;
  if (configured) return configured;
  const engineSrc = engineSrcOverride || getSandboxEngineSrc();
  if (!engineSrc || !isAllowedSandboxEngineUrl(engineSrc)) return null;
  const engineUrl = new URL(engineSrc, getBaseHref());
  if (engineUrl.protocol === 'blob:') return null;
  return new URL('three-live-sandbox.html', engineUrl).href;
}

function resolveSandboxIframeSrc(override?: SandboxEngineOverrides): string {
  const src = override?.iframeSrc || getSandboxIframeSrc(override?.engineSrc);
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

/**
 * Sets page-wide default sandbox quotas for `authorScriptRunner` and
 * `<three-live>` (passing `null` resets to strict defaults). Fails closed by
 * throwing a `SecurityError` on unknown profiles or non-positive/non-finite
 * field values without altering the previous policy.
 */
export function setSandboxLimits(limits: SandboxLimitsInput | null): void {
  getSharedRegistry().sandboxLimits =
    limits === null ? null : resolveSandboxLimits(limits);
}

/** Returns the configured page-wide sandbox limits, or `null` when using strict defaults. */
export function getSandboxLimits(): Readonly<SandboxLimits> | null {
  return getSharedRegistry().sandboxLimits ?? null;
}

function resolveSandboxScriptUrl(scriptUrl: string): string {
  return resolveAllowedUrl(scriptUrl, 'procedural scene script');
}

const REVOKED_WORKER_GLOBALS: readonly string[] =
  'fetch XMLHttpRequest WebSocket WebSocketStream WebTransport EventSource importScripts Request Response Headers navigator WorkerNavigator WorkerLocation RTCPeerConnection RTCDataChannel FontFace FontFaceSet fonts PerformanceObserver ReportingObserver indexedDB IDBFactory caches CacheStorage Cache cookieStore StorageManager FileSystemHandle Worker SharedWorker ServiceWorker ServiceWorkerContainer ServiceWorkerRegistration registration clients BroadcastChannel MessageChannel MessagePort createImageBitmap OffscreenCanvas WebAssembly WorkerGlobalScope DedicatedWorkerGlobalScope trustedTypes TrustedTypePolicyFactory SharedArrayBuffer Atomics __three_live_set_limits__ __three_live_worker_hooks__'.split(
    ' ',
  );

/** Options controlling the execution capabilities of a generated sandbox worker. */
export interface SandboxWorkerSourceOptions {
  readonly allowClientScripts?: boolean;
  readonly allowedScriptUrl?: string | null;
  readonly inlineEngineSource?: string | null;
  /** Allowlisted domain kit bundle URLs imported right after the engine. */
  readonly kitSrcs?: readonly string[] | null;
  readonly transferMode?: SandboxTransferMode;
  /** Optional host-validated resource quotas baked into the worker bootstrap. */
  readonly limits?: SandboxLimitsInput | null;
}

/** Values baked into a generated sandbox worker. */
interface SandboxWorkerConfig {
  readonly nonce: string;
  readonly engineSrc: string;
  readonly registryKey: string;
  readonly allowedScriptUrl: string | null;
  readonly allowClientScripts: boolean;
  readonly revoked: readonly string[];
  readonly inlineEngine?: boolean;
  readonly kitSrcs?: readonly string[];
  readonly transferMode?: SandboxTransferMode;
  readonly limits?: RuntimeSecurityLimits;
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
  decodeStoredPng?: typeof decodeStoredPngRgba,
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
  const STRUCTURED = cfg.transferMode === 'structured';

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
    const reg = scope[cfg.registryKey];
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

  // Apply host-baked resource limits (or seal strict defaults on the one-shot
  // setter) before revoking `__three_live_set_limits__` across self and its
  // prototype chain, so untrusted scene scripts can never raise quotas.
  const applyLimits = scope.__three_live_set_limits__;
  if (typeof applyLimits === 'function') {
    try {
      applyLimits(cfg.limits);
    } catch (limErr) {
      lockProto('__three_live_set_limits__', undefined);
      fail(
        'SecurityError: Failed to apply sandbox limits: ' +
          ((limErr && (limErr as any).message) || limErr),
      );
      return;
    }
  }
  const workerHooks =
    scope.__three_live_worker_hooks__ &&
    typeof scope.__three_live_worker_hooks__ === 'object'
      ? scope.__three_live_worker_hooks__
      : null;
  lockProto('__three_live_set_limits__', undefined);
  lockProto('__three_live_worker_hooks__', undefined);

  for (let i = 0; i < REVOKED.length; i++) {
    lockProto(REVOKED[i], undefined);
  }

  // Lock the engine's synchronous requestAnimationFrame / cancelAnimationFrame
  // capture shims onto self and its prototype chain so real browser Workers
  // cannot fall through to native DedicatedWorkerGlobalScope.requestAnimationFrame.
  if (typeof scope.requestAnimationFrame === 'function') {
    lockProto('requestAnimationFrame', scope.requestAnimationFrame);
  }
  if (typeof scope.cancelAnimationFrame === 'function') {
    lockProto('cancelAnimationFrame', scope.cancelAnimationFrame);
  }

  // Coarsen self.performance to millisecond resolution and strip resource-timing
  // methods while keeping performance.now() / Date.now() driven by the closure-private
  // virtual bake clock when active.
  const origWorkerDateNow = Date.now.bind(Date);
  const readWorkerSimMs = function () {
    const ms =
      workerHooks && typeof workerHooks.getSimTimeMs === 'function'
        ? workerHooks.getSimTimeMs()
        : null;
    return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
  };
  try {
    const virtualWorkerDateNow = Object.freeze(function () {
      const ms = readWorkerSimMs();
      return ms !== null ? Math.floor(1700000000000 + ms) : origWorkerDateNow();
    });
    Object.defineProperty(Date, 'now', {
      value: virtualWorkerDateNow,
      writable: false,
      configurable: false,
    });
  } catch {}
  lockProto(
    'performance',
    Object.freeze({
      now: Object.freeze(function () {
        const ms = readWorkerSimMs();
        return ms !== null ? ms : origWorkerDateNow();
      }),
    }),
  );

  // The sandboxed WebGLRenderer legitimately posts scene updates via
  // self.postMessage, so this cannot simply throw. Instead, allowlist the two
  // scene message types and stamp the nonce on self AND across the prototype chain.
  const SCENE_MESSAGE_TYPES = [
    '3D_MODEL_READY',
    '3D_SCENE_DATA_READY',
    '3D_UPDATE_TRANSFORMS',
  ];
  let sentModel = false;

  // tslint:disable-next-line:no-any
  function emit(msg: any, transfer?: Transferable[]) {
    if (msg.type === '3D_MODEL_READY' || msg.type === '3D_SCENE_DATA_READY') {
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
      const maxPackEntries = Math.max(
        64,
        (cfg.limits && cfg.limits.maxTextures) || 16,
      );
      for (const k of Object.keys(tp)) {
        const e = tp[k];
        const sz = e && e.size;
        if (
          count < maxPackEntries &&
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
    // `proceduralTextures: 'defer'`: zero-rasterize presets + deferred export.
    const DEFER = data.proceduralTextures === 'defer';
    // Host preset pixel cache: keep only exact-size, bounded entries (plain
    // data, structured-cloned per worker so the host copy stays untouched).
    const pc = data.presetCache;
    const REPORT_PRESETS =
      !!pc &&
      typeof pc === 'object' &&
      !!workerHooks &&
      typeof workerHooks.setPresetCache === 'function';
    if (REPORT_PRESETS) {
      const inj = new Map();
      const list = Array.isArray(pc.entries) ? pc.entries : [];
      let injBytes = 0;
      for (let i = 0; i < list.length && inj.size < 256; i++) {
        const e = list[i];
        const sz = e && e.size;
        const len = sz * sz * 4;
        if (
          e &&
          typeof e.key === 'string' &&
          e.key.length <= 256 &&
          sz === (sz | 0) &&
          sz >= 16 &&
          sz <= 512 &&
          e.albedo instanceof Uint8Array &&
          e.albedo.length === len &&
          e.normal instanceof Uint8Array &&
          e.normal.length === len &&
          e.orm instanceof Uint8Array &&
          e.orm.length === len &&
          (injBytes += 3 * len) <= 256 * 1024 * 1024
        ) {
          inj.set(e.key, Object.freeze({size: sz, albedo: e.albedo, normal: e.normal, orm: e.orm}));
        }
      }
      workerHooks.setPresetCache(inj, true);
    }

    try {
      if (workerHooks && typeof workerHooks.setSimTimeMs === 'function') {
        workerHooks.setSimTimeMs(0);
      }
      if (workerHooks && typeof workerHooks.setProceduralTexturesMode === 'function') {
        workerHooks.setProceduralTexturesMode(DEFER ? 'defer' : 'embed');
      }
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
                  '\n;\nif (typeof animate === "function") globalThis.animate = animate;\nreturn typeof scene === "object" && scene ? scene : undefined;\n})();\n})',
              ),
            )
          : new Function(
              'THREE',
              'scene',
              'camera',
              'renderer',
              'return (function () {\n' +
                data.script +
                '\n;\nif (typeof animate === "function") globalThis.animate = animate;\nreturn typeof scene === "object" && scene ? scene : undefined;\n})();',
            );
        createClientScript = null;
        const ret = runClientFn(THREE, scene, camera, renderer);
        if (ret && typeof ret.toGLB === 'function') {
          scene = ret;
        }
      }

      // Scripts that never call renderer.render() still get serialized.
      if (!sentModel) {
        if (
          scene.children.length === 0 &&
          workerHooks &&
          typeof workerHooks.resolveActiveScene === 'function'
        ) {
          const resolved = workerHooks.resolveActiveScene(scene);
          if (resolved && resolved.children && resolved.children.length > 0) {
            scene = resolved;
          }
        }
        if (THREE.SceneQuotaValidator) {
          THREE.SceneQuotaValidator.validate(scene);
        }
        if (STRUCTURED && typeof scene.toCanvas3D === 'function') {
          const data = scene.toCanvas3D(
            DEFER ? {rawImages: true, proceduralTextures: 'defer'} : {rawImages: true},
          );
          const rawBin = data.bin;
          const binBuffer =
            rawBin instanceof ArrayBuffer
              ? rawBin
              : ArrayBuffer.isView(rawBin)
                ? rawBin.buffer.slice(
                    rawBin.byteOffset,
                    rawBin.byteOffset + rawBin.byteLength,
                  )
                : new ArrayBuffer(0);
          // Hand procedural RGBA8 textures straight over as transferable ArrayBuffers
          // without PNG/Base64 round-trips; also decode any remaining stored PNG URIs.
          const transfer: ArrayBuffer[] = [binBuffer];
          const transferSet = new Set<ArrayBuffer>([binBuffer]);
          const pushTransfer = (ab: ArrayBuffer) => {
            if (!transferSet.has(ab)) {
              transferSet.add(ab);
              transfer.push(ab);
            }
          };
          const rawImages: Array<{
            index: number;
            width: number;
            height: number;
            data: ArrayBuffer;
          }> = [];
          const preRaw = Array.isArray(data.rawImages) ? data.rawImages : null;
          if (preRaw) {
            for (let ii = 0; ii < preRaw.length; ii++) {
              const entry = preRaw[ii];
              if (!entry || !entry.data) continue;
              const pxData = entry.data;
              let buf: ArrayBuffer | null = null;
              if (pxData instanceof ArrayBuffer) {
                buf = pxData;
              } else if (ArrayBuffer.isView(pxData)) {
                if (
                  pxData.buffer instanceof ArrayBuffer &&
                  pxData.byteOffset === 0 &&
                  pxData.byteLength === pxData.buffer.byteLength &&
                  !transferSet.has(pxData.buffer)
                ) {
                  buf = pxData.buffer;
                } else {
                  const copy = new Uint8Array(pxData.byteLength);
                  copy.set(
                    new Uint8Array(
                      pxData.buffer,
                      pxData.byteOffset,
                      pxData.byteLength,
                    ),
                  );
                  buf = copy.buffer;
                }
              }
              if (!buf) continue;
              rawImages.push({
                index: ii,
                width: entry.width,
                height: entry.height,
                data: buf,
              });
              pushTransfer(buf);
            }
          }
          const imgs = data.gltf && data.gltf.images;
          if (Array.isArray(imgs) && decodeStoredPng && typeof atob === 'function') {
            for (let ii = 0; ii < imgs.length; ii++) {
              const uri = imgs[ii] && imgs[ii].uri;
              const prefix = 'data:image/png;base64,';
              if (typeof uri !== 'string' || uri.indexOf(prefix) !== 0) continue;
              try {
                const bin = atob(uri.slice(prefix.length));
                const bytes = new Uint8Array(bin.length);
                for (let bi = 0; bi < bin.length; bi++) bytes[bi] = bin.charCodeAt(bi);
                const maxTexDim =
                  (cfg.limits && cfg.limits.maxTextureDimension) || 2048;
                const px = decodeStoredPng(bytes, maxTexDim);
                if (!px) continue;
                const buf = px.data.buffer as ArrayBuffer;
                const extras = Object.assign({}, imgs[ii].extras || {});
                extras.threeLiveRawImage = true;
                const name = imgs[ii].name;
                imgs[ii] =
                  typeof name === 'string'
                    ? {name, mimeType: 'image/png', extras}
                    : {mimeType: 'image/png', extras};
                rawImages.push({index: ii, width: px.width, height: px.height, data: buf});
                transfer.push(buf);
              } catch (e) {
                // Leave the data URI in place; the host decodes it normally.
              }
            }
          }
          emit(
            {
              type: '3D_SCENE_DATA_READY',
              gltf: data.gltf,
              bin: binBuffer,
              rawImages,
            },
            transfer,
          );
        } else {
          const glbBytes = scene.toGLB(
            DEFER ? {proceduralTextures: 'defer'} : undefined,
          );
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
      }
      if (REPORT_PRESETS && typeof workerHooks.takePresetCacheOut === 'function') {
        const out = workerHooks.takePresetCacheOut();
        const presets: unknown[] = [];
        const xfer: ArrayBuffer[] = [];
        let outBytes = 0;
        for (let i = 0; i < out.length && presets.length < 128; i++) {
          const e = out[i];
          const len = e.size * e.size * 4;
          if ((outBytes += 3 * len) > 64 * 1024 * 1024) break;
          const own = (a: Uint8Array) => {
            const b =
              a.byteOffset === 0 && a.byteLength === a.buffer.byteLength && xfer.indexOf(a.buffer as ArrayBuffer) < 0
                ? a
                : new Uint8Array(a);
            xfer.push(b.buffer as ArrayBuffer);
            return b;
          };
          presets.push({key: e.key, size: e.size, albedo: own(e.albedo), normal: own(e.normal), orm: own(e.orm)});
        }
        if (presets.length) post({type: 'PRESET_CACHE', nonce: NONCE, presets}, xfer);
      }
      post({type: 'DONE', nonce: NONCE});
    } catch (err) {
      // tslint:disable-next-line:no-any
      fail((err && (err as any).message) || err);
    } finally {
      if (workerHooks && typeof workerHooks.setSimTimeMs === 'function') {
        workerHooks.setSimTimeMs(null);
      }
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
  const resolvedLimits =
    options?.limits != null
      ? toRuntimeSecurityLimits(resolveSandboxLimits(options.limits))
      : null;
  const cfg: SandboxWorkerConfig = {
    nonce,
    engineSrc,
    registryKey: SHARED_REGISTRY_KEY,
    allowedScriptUrl,
    allowClientScripts,
    revoked: REVOKED_WORKER_GLOBALS,
    ...(hasInlineEngine ? {inlineEngine: true} : {}),
    ...(kitSrcs.length > 0 ? {kitSrcs: [...kitSrcs]} : {}),
    ...(options?.transferMode === 'structured'
      ? {transferMode: 'structured' as const}
      : {}),
    ...(resolvedLimits ? {limits: resolvedLimits} : {}),
  };
  const installerExprs = (getSharedRegistry().workerExtensionInstallers ?? [])
    .map((fn) => `(${fn.toString()})`)
    .join(',');
  const prefix = hasInlineEngine ? `${inlineSource}\n` : '';
  // The 'use strict' prologue applies to the whole worker script; a directive
  // inside the function could be stripped when the bundle is itself strict.
  return `'use strict';${prefix}(${sandboxWorkerMain.toString()})(${JSON.stringify(cfg)},[${installerExprs}],(${makePngDeflater.toString()}),(${decodeStoredPngRgba.toString()}));`;
}

/** Reports a sandbox job that hit the active execution watchdog timeout. */
function reportSandboxTimeout(
  callbacks: ScriptExecutionCallbacks,
  timeoutMs: number,
): void {
  callbacks.onError?.(
    new Error(
      'SecurityError: Sandboxed script exceeded ' +
        `SECURITY_3D_SANDBOX_TIMEOUT_MS (${timeoutMs} ms) ` +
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
  | {type: 'PRESET_CACHE'; presets: PresetCacheEntry[]}
  | {type: 'ERROR'; message: string}
  | {
      type: '3D_UPDATE_TRANSFORMS';
      transforms:
        | Array<number[] | Float32Array>
        | Record<string, number[] | Float32Array>;
    }
  | {type: '3D_MODEL_READY'; payload: ArrayBuffer | GLBData};

const MAX_WORKER_ERROR_LENGTH = 1024;

// -------------------------------------------------------------------------
// Host-side procedural preset pixel cache (fresh workers only)
// -------------------------------------------------------------------------

/** One cached preset: exact-size RGBA8 maps keyed by the versioned memo key. */
interface PresetCacheEntry {
  readonly key: string;
  readonly size: number;
  readonly albedo: Uint8Array;
  readonly normal: Uint8Array;
  readonly orm: Uint8Array;
}

/** Most presets / bytes accepted from one worker report. */
const MAX_PRESET_REPORT_COUNT = 128;
const MAX_PRESET_REPORT_BYTES = 64 * 1024 * 1024;
/** `<algo hash>:<kind>,<size>,<scale>,...` (see procedural.ts `presetCacheKey`). */
const PRESET_KEY_RE = /^[0-9a-f]{8}:\d{1,2},\d{2,3},[0-9a-z.,\-]{1,220}$/;

/**
 * Session-scoped LRU cache of synthesized procedural preset pixels. Entries
 * are plain data (never code) reported by fresh sandbox workers after a
 * validated run and injected read-only into later workers of the same
 * session/element, so `THREE.ProceduralTexture` presets are not re-rasterized
 * on every compile. Outputs are byte-identical with or without the cache.
 */
export interface ProceduralPresetCache {
  /** Cached presets. */
  readonly size: number;
  /** Cached RGBA8 bytes. */
  readonly byteLength: number;
  /** Drops every cached preset. */
  clear(): void;
}

class PresetPixelCache implements ProceduralPresetCache {
  private readonly map = new Map<string, PresetCacheEntry>();
  private bytes = 0;
  constructor(private readonly budget: number) {}
  get size(): number {
    return this.map.size;
  }
  get byteLength(): number {
    return this.bytes;
  }
  put(e: PresetCacheEntry): void {
    const b = 3 * e.size * e.size * 4;
    if (b > this.budget) return;
    const prev = this.map.get(e.key);
    if (prev) {
      this.map.delete(e.key);
      this.bytes -= 3 * prev.size * prev.size * 4;
    }
    this.map.set(e.key, Object.freeze({...e}));
    this.bytes += b;
    for (const [k, v] of this.map) {
      if (this.bytes <= this.budget) break;
      this.map.delete(k);
      this.bytes -= 3 * v.size * v.size * 4;
    }
  }
  entries(): PresetCacheEntry[] {
    return Array.from(this.map.values());
  }
  clear(): void {
    this.map.clear();
    this.bytes = 0;
  }
}

/**
 * Creates a procedural preset pixel cache for one sandbox session or element
 * (default budget 64 MiB of RGBA8, LRU eviction).
 */
export function createProceduralPresetCache(options?: {
  readonly maxBytes?: number;
}): ProceduralPresetCache {
  const mb = options?.maxBytes;
  return new PresetPixelCache(
    typeof mb === 'number' && mb > 0 && Number.isFinite(mb) ? mb : 64 * 1024 * 1024,
  );
}
(getSharedRegistry() as {createProceduralPresetCache?: unknown}).createProceduralPresetCache =
  createProceduralPresetCache;

function toPresetCache(v: unknown): PresetPixelCache | null {
  return v instanceof PresetPixelCache ? v : null;
}

function validatePresetReport(raw: unknown): PresetCacheEntry[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_PRESET_REPORT_COUNT) return null;
  const out: PresetCacheEntry[] = [];
  let bytes = 0;
  for (const p of raw) {
    if (!p || typeof p !== 'object') return null;
    const r = p as Record<string, unknown>;
    const key = r['key'];
    const size = r['size'];
    if (
      typeof key !== 'string' ||
      !PRESET_KEY_RE.test(key) ||
      !Number.isInteger(size) ||
      (size as number) < 16 ||
      (size as number) > 512 ||
      key.split(',')[1] !== String(size)
    ) {
      return null;
    }
    const len = (size as number) * (size as number) * 4;
    const maps: Uint8Array[] = [];
    for (const k of ['albedo', 'normal', 'orm']) {
      const a = r[k];
      const u = a instanceof Uint8Array ? a : a instanceof ArrayBuffer ? new Uint8Array(a) : null;
      if (!u || u.length !== len) return null;
      maps.push(u);
    }
    bytes += 3 * len;
    if (bytes > MAX_PRESET_REPORT_BYTES) return null;
    out.push({key, size: size as number, albedo: maps[0], normal: maps[1], orm: maps[2]});
  }
  return out;
}
const MAX_TRANSFORM_KEY_LENGTH = 256;
const MAX_STRUCTURED_JSON_DEPTH = 32;
const MAX_STRUCTURED_JSON_NODES = 1_000_000;
const FORBIDDEN_SANDBOX_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Deep-copies an untrusted structured-cloned glTF descriptor from a sandbox
 * worker into null-prototype plain data: drops prototype-pollution keys,
 * non-plain objects (functions cannot be structured-cloned, but typed arrays,
 * Maps, Dates, etc. can), and non-finite numbers, and bounds nesting depth and
 * total value count.
 */
export function sanitizeSandboxJson(
  value: unknown,
  maxNodes = MAX_STRUCTURED_JSON_NODES,
): unknown {
  let budget = maxNodes;
  const walk = (v: unknown, depth: number): unknown => {
    if (--budget < 0) {
      throw new Error('SecurityError: Structured scene descriptor is too large.');
    }
    if (depth > MAX_STRUCTURED_JSON_DEPTH) {
      throw new Error(
        'SecurityError: Structured scene descriptor exceeds max depth.',
      );
    }
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    if (Array.isArray(v)) {
      const out: unknown[] = new Array(v.length);
      for (let i = 0; i < v.length; i++) out[i] = walk(v[i], depth + 1);
      return out;
    }
    if (typeof v === 'object') {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return undefined;
      const out: Record<string, unknown> = Object.create(null);
      for (const key of Object.keys(v as object)) {
        if (FORBIDDEN_SANDBOX_KEYS.has(key)) continue;
        const child = walk((v as Record<string, unknown>)[key], depth + 1);
        if (child !== undefined) out[key] = child;
      }
      return out;
    }
    return undefined;
  };
  return walk(value, 0);
}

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
  limits?: SandboxLimitsInput | null,
): ValidatedSandboxWorkerMessage | null {
  let lim: Readonly<SandboxLimits>;
  try {
    lim = limits != null ? resolveSandboxLimits(limits) : getDefaultSandboxLimits();
  } catch {
    return null;
  }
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
    case 'PRESET_CACHE': {
      const presets = validatePresetReport(record['presets']);
      return presets ? {type: 'PRESET_CACHE', presets} : null;
    }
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
        if (transforms.length > lim.maxMeshes) {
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
        if (keys.length > lim.maxMeshes) {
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
        glbBuffer.byteLength > lim.maxHeapBytes
      ) {
        return null;
      }
      return {type: '3D_MODEL_READY', payload: glbBuffer};
    }
    case '3D_SCENE_DATA_READY': {
      const bin = record['bin'];
      const rawGltf = record['gltf'];
      if (
        !(bin instanceof ArrayBuffer) ||
        bin.byteLength > lim.maxHeapBytes ||
        !rawGltf ||
        typeof rawGltf !== 'object' ||
        Array.isArray(rawGltf)
      ) {
        return null;
      }
      try {
        const maxJsonNodes = Math.max(
          MAX_STRUCTURED_JSON_NODES,
          lim.maxMeshes * 200,
        );
        // tslint:disable-next-line:no-any
        const gltf = sanitizeSandboxJson(rawGltf, maxJsonNodes) as Record<
          string,
          any
        >;
        if (
          (Array.isArray(gltf['nodes']) &&
            gltf['nodes'].length > lim.maxMeshes * 4) ||
          (Array.isArray(gltf['meshes']) &&
            gltf['meshes'].length > lim.maxMeshes)
        ) {
          return null;
        }
        // Lights travel only as glTF `KHR_lights_punctual`, exactly like the
        // `.glb` path, so both transfer modes describe the same scene.
        const rawImages = validateRawImages(
          record['rawImages'],
          gltf,
          lim.maxHeapBytes - bin.byteLength,
          lim,
        );
        if (rawImages === null) return null;
        return {
          type: '3D_MODEL_READY',
          payload: {gltf, bin, ...(rawImages.length ? {rawImages} : {})},
        };
      } catch {
        return null;
      }
    }
    default:
      return null;
  }
}

/**
 * Validates the raw RGBA8 images of a structured payload against the already
 * sanitized glTF: each must target a distinct `gltf.images` entry that the
 * worker marked as raw (and that has no `uri` / `bufferView`), stay within the
 * texture count and dimension caps, and carry exactly `width * height * 4`
 * bytes. Returns a sparse array indexed by image, or `null` to reject the
 * whole message.
 */
function validateRawImages(
  raw: unknown,
  // tslint:disable-next-line:no-any Sanitized glTF JSON.
  gltf: Record<string, any>,
  byteBudget: number,
  lim: Readonly<SandboxLimits>,
): Array<RawImage | undefined> | null {
  const out: Array<RawImage | undefined> = [];
  if (raw === undefined || raw === null) return out;
  const images = Array.isArray(gltf['images']) ? gltf['images'] : [];
  if (!Array.isArray(raw) || raw.length > lim.maxTextures) return null;
  let total = 0;
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') return null;
    const {index, width, height, data} = entry as Record<string, unknown>;
    if (
      !Number.isInteger(index) ||
      (index as number) < 0 ||
      (index as number) >= images.length ||
      out[index as number] ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      (width as number) < 1 ||
      (height as number) < 1 ||
      (width as number) > lim.maxTextureDimension ||
      (height as number) > lim.maxTextureDimension ||
      !(data instanceof ArrayBuffer) ||
      data.byteLength !== (width as number) * (height as number) * 4
    ) {
      return null;
    }
    const img = images[index as number];
    if (
      !img ||
      img.uri !== undefined ||
      img.bufferView !== undefined ||
      img.extras?.threeLiveRawImage !== true
    ) {
      return null;
    }
    total += data.byteLength;
    if (total > byteBudget) return null;
    out[index as number] = {
      width: width as number,
      height: height as number,
      data: new Uint8Array(data),
    };
  }
  // Every image the worker marked raw must have pixels.
  for (let i = 0; i < images.length; i++) {
    if (images[i]?.extras?.threeLiveRawImage === true && !out[i]) return null;
  }
  return out;
}

function assertScriptWithinBudget(
  script: string,
  maxScriptBytes: number,
): void {
  const bytes = scriptByteLength(script);
  if (bytes > maxScriptBytes) {
    throw new Error(
      `SecurityError: Script length (${bytes} bytes) exceeds ` +
        `SECURITY_3D_MAX_SCRIPT_BYTES (${maxScriptBytes}).`,
    );
  }
}

interface SandboxDispatchState {
  modelDispatched: boolean;
  presetCache?: PresetPixelCache | null;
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
    case 'PRESET_CACHE':
      for (const e of validated.presets) state.presetCache?.put(e);
      return;
    case 'DONE':
      // The script has finished and flushed every frame it is going to
      // send, so the sandbox can be retired.
      shutdown();
      callbacks.onDone?.();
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
  readonly transferMode?: SandboxTransferMode;
  readonly engine?: SandboxEngineOverrides;
  readonly limits: Readonly<SandboxLimits>;
  readonly proceduralTextures?: 'embed' | 'defer';
  readonly presetCache?: PresetPixelCache | null;
};

/**
 * Per-URL in-memory cache of fetched sandbox engine IIFE bundle source.
 * Eliminates repeated `importScripts(engineSrc)` network roundtrips across
 * compiles and provides automatic recovery on authenticated/proxied or
 * opaque-origin hosts where `importScripts` inside a blob Worker can fail.
 */
const cachedEngineSources = new Map<string, string>();
const pendingEngineSourceFetches = new Map<string, Promise<string | null>>();

function fetchEngineSourceForInline(url: string): Promise<string | null> {
  const hit = cachedEngineSources.get(url);
  if (hit) return Promise.resolve(hit);
  if (typeof fetch !== 'function' || !/^https?:/i.test(url)) {
    return Promise.resolve(null);
  }
  let pending = pendingEngineSourceFetches.get(url);
  if (!pending) {
    pending = fetch(url, {credentials: 'same-origin'})
      .then((res) => (res && res.ok ? res.text() : null))
      .then((text) => {
        if (typeof text === 'string' && text.length > 0) {
          cachedEngineSources.set(url, text);
          return text;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        pendingEngineSourceFetches.delete(url);
      });
    pendingEngineSourceFetches.set(url, pending);
  }
  return pending;
}

function executeInSandboxIframe(
  job: SandboxExecutionJob,
  engineSrc: string,
  iframeSrc: string,
  callbacks: ScriptExecutionCallbacks,
  kitSrcs: readonly string[] = [],
): ScriptExecutionHandle {
  const nonce = newSandboxNonce();
  const inlineEngineSource =
    resolveInlineEngineSource(job.engine) ??
    cachedEngineSources.get(engineSrc) ??
    null;
  const workerSource = buildSandboxWorkerSource(
    engineSrc,
    nonce,
    job.kind === 'url'
      ? {
          allowClientScripts: false,
          allowedScriptUrl: job.scriptUrl,
          inlineEngineSource,
          kitSrcs,
          transferMode: job.transferMode,
          limits: job.limits,
        }
      : {
          allowClientScripts: true,
          allowedScriptUrl: null,
          inlineEngineSource,
          kitSrcs,
          transferMode: job.transferMode,
          limits: job.limits,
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
  const dispatchState: SandboxDispatchState = {
    modelDispatched: false,
    presetCache: job.presetCache,
  };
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
            proceduralTextures: job.proceduralTextures ?? 'embed',
            presetCache: job.presetCache ? {entries: job.presetCache.entries()} : null,
          }
        : {
            type: 'SANDBOX_RUN',
            nonce,
            workerSource,
            script: job.script,
            texturePack: job.texturePack ?? null,
            proceduralTextures: job.proceduralTextures ?? 'embed',
            presetCache: job.presetCache ? {entries: job.presetCache.entries()} : null,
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
    const validated = validateSandboxWorkerMessage(rawData, nonce, job.limits);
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
    reportSandboxTimeout(callbacks, job.limits.timeoutMs);
  }, job.limits.timeoutMs);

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
  return {terminate: shutdown, reportsDone: true};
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

  if (liveSandboxWorkers >= job.limits.maxConcurrentTasks) {
    return reject(
      `SecurityError: ${liveSandboxWorkers} workers running, meeting SECURITY_3D_MAX_CONCURRENT_TASKS (${job.limits.maxConcurrentTasks}).`,
      'Security Error: too many concurrent sandboxed scripts.',
    );
  }

  let engineSrc: string;
  try {
    engineSrc = resolveSandboxEngineSrc(job.engine);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return reject(
      message,
      'Security Error: sandbox engine URL is not configured.',
    );
  }

  let kitSrcs: string[];
  try {
    kitSrcs = resolveSandboxKitSrcs(job.kits, job.engine?.engineSrc);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return reject(message, 'Security Error: domain kit could not be loaded.');
  }

  if (sandbox === 'iframe') {
    let iframeSrc: string;
    try {
      iframeSrc = resolveSandboxIframeSrc(job.engine);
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

  const explicitInline = resolveInlineEngineSource(job.engine);
  const initialInline =
    explicitInline ?? cachedEngineSources.get(engineSrc) ?? null;
  if (
    !initialInline &&
    typeof window !== 'undefined' &&
    typeof document !== 'undefined'
  ) {
    // Warm-cache engine source in the background so subsequent compiles run
    // directly from memory without repeating network importScripts calls.
    void fetchEngineSourceForInline(engineSrc);
  }

  let cancelled = false;
  let activeShutdown: () => void = () => {};

  const spawnWorkerAttempt = (
    activeInline: string | null,
    allowInlineRetry: boolean,
  ): {ok: true} | {ok: false; message: string} => {
    const nonce = newSandboxNonce();
    const workerSource = buildSandboxWorkerSource(
      engineSrc,
      nonce,
      job.kind === 'url'
        ? {
            allowClientScripts: false,
            allowedScriptUrl: job.scriptUrl,
            inlineEngineSource: activeInline,
            kitSrcs,
            transferMode: job.transferMode,
            limits: job.limits,
          }
        : {
            allowClientScripts: true,
            allowedScriptUrl: null,
            inlineEngineSource: activeInline,
            kitSrcs,
            transferMode: job.transferMode,
            limits: job.limits,
          },
    );
    let worker: Worker;
    let workerUrl: string | null = null;
    const revokeWorkerUrl = (): void => {
      if (workerUrl !== null) {
        const u = workerUrl;
        workerUrl = null;
        URL.revokeObjectURL(u);
      }
    };
    try {
      const blob = new Blob([workerSource], {
        type: 'application/javascript',
      });
      workerUrl = URL.createObjectURL(blob);
      const trustedUrl = toTrustedWorkerScriptURL(workerUrl);
      // Double cast is necessary to bridge `TrustedScriptURLLike` to the
      // `Worker` constructor parameter, which browsers accept at runtime
      // under `require-trusted-types-for 'script'` even though `lib.dom.d.ts`
      // types it as `string | URL`.
      worker = new Worker(trustedUrl as unknown as string);
    } catch (error: unknown) {
      revokeWorkerUrl();
      const message = error instanceof Error ? error.message : String(error);
      return {ok: false, message};
    }

    liveSandboxWorkers++;
    let settled = false;
    let readyReceived = false;
    const dispatchState: SandboxDispatchState = {
    modelDispatched: false,
    presetCache: job.presetCache,
  };
    let watchdog: ReturnType<typeof setTimeout> | undefined;

    const shutdown = (): void => {
      if (settled) return;
      settled = true;
      if (watchdog !== undefined) clearTimeout(watchdog);
      liveSandboxWorkers = Math.max(0, liveSandboxWorkers - 1);
      revokeWorkerUrl();
      worker.terminate();
    };
    activeShutdown = shutdown;

    const recoverOrFail = (originalError: Error): void => {
      shutdown();
      if (cancelled) return;
      if (allowInlineRetry && !activeInline && !readyReceived) {
        void fetchEngineSourceForInline(engineSrc).then((fetched) => {
          if (cancelled) return;
          if (!fetched) {
            callbacks.onError?.(originalError);
            return;
          }
          const retry = spawnWorkerAttempt(fetched, false);
          if (!retry.ok) {
            callbacks.onError?.(originalError);
          }
        });
        return;
      }
      callbacks.onError?.(originalError);
    };

    watchdog = setTimeout(() => {
      if (settled) return;
      shutdown();
      reportSandboxTimeout(callbacks, job.limits.timeoutMs);
    }, job.limits.timeoutMs);

    worker.onmessage = (event: MessageEvent): void => {
      if (settled || cancelled) return;
      const validated = validateSandboxWorkerMessage(
        event.data,
        nonce,
        job.limits,
      );
      if (!validated) return;
      if (validated.type === 'READY') {
        readyReceived = true;
        revokeWorkerUrl();
        return;
      }
      if (
        validated.type === 'ERROR' &&
        allowInlineRetry &&
        !activeInline &&
        !readyReceived &&
        validated.message.startsWith('Sandbox failed to load "')
      ) {
        recoverOrFail(new Error(`Worker script error: ${validated.message}`));
        return;
      }
      dispatchValidatedSandboxMessage(
        validated,
        callbacks,
        shutdown,
        dispatchState,
      );
    };

    worker.onerror = (event: ErrorEvent): void => {
      if (settled || cancelled) return;
      recoverOrFail(new Error(`Worker execution error: ${event.message}`));
    };

    if (job.kind === 'url') {
      worker.postMessage({
        type: 'EXECUTE_URL',
        scriptUrl: job.scriptUrl,
        nonce,
        texturePack: job.texturePack ?? null,
        proceduralTextures: job.proceduralTextures ?? 'embed',
        presetCache: job.presetCache ? {entries: job.presetCache.entries()} : null,
      });
    } else {
      worker.postMessage({
        type: 'EXECUTE',
        script: job.script,
        nonce,
        texturePack: job.texturePack ?? null,
        proceduralTextures: job.proceduralTextures ?? 'embed',
        presetCache: job.presetCache ? {entries: job.presetCache.entries()} : null,
      });
    }
    return {ok: true};
  };

  const started = spawnWorkerAttempt(initialInline, true);
  if (!started.ok) {
    return reject(
      'Failed to initialize Web Worker for sandboxed execution (CSP may ' +
        `block blob workers): ${started.message}`,
      'Security Error: Failed to start Worker sandbox.',
    );
  }
  return Promise.resolve({
    terminate: () => {
      cancelled = true;
      activeShutdown();
    },
    reportsDone: true,
  });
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

    let limits: Readonly<SandboxLimits>;
    try {
      limits = resolveSandboxLimits(options?.limits ?? getSandboxLimits());
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return reject(message, 'Security Error: invalid sandbox limits.');
    }

    try {
      assertScriptWithinBudget(script, limits.maxScriptBytes);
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
        transferMode: options?.transferMode,
        engine: pickEngineOverrides(options),
        limits,
        proceduralTextures: options?.proceduralTextures,
        presetCache: toPresetCache(options?.presetCache),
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

    let limits: Readonly<SandboxLimits>;
    try {
      limits = resolveSandboxLimits(options?.limits ?? getSandboxLimits());
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return reject(message, 'Security Error: invalid sandbox limits.');
    }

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
        transferMode: options?.transferMode,
        engine: pickEngineOverrides(options),
        limits,
        proceduralTextures: options?.proceduralTextures,
        presetCache: toPresetCache(options?.presetCache),
      },
      sandbox,
      callbacks,
      reject,
    );
  },
};
