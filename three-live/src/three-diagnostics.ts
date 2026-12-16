/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Structured compiler & lowering diagnostics (`TL110`–`TL115`)
 * for Three-Live's headless Three.js r161 authoring runtime.
 *
 * Replaces the legacy silent `noopProxy` with explicit, actionable errors and
 * warnings surfaced to `three-live-cli`, MCP (`three_live_validate`), and
 * `editScene` auto-repair loops.
 */

import {Color, MeshStandardMaterial} from 'three';

export type AuthorDiagnosticCode =
  | 'TL110'
  | 'TL111'
  | 'TL112'
  | 'TL113'
  | 'TL114'
  | 'TL115'
  | 'TL116'
  | 'TL117'
  | 'TL201'
  | 'TL202'
  | 'TL210'
  | 'TL211';

export type AuthorDiagnosticSeverity = 'error' | 'warning';

export interface AuthorDiagnostic {
  readonly code: AuthorDiagnosticCode;
  readonly severity: AuthorDiagnosticSeverity;
  readonly message: string;
  readonly hint?: string;
  readonly symbol?: string;
  readonly nodeName?: string;
}

/** Error thrown when a scene script invokes an unknown or browser-only API. */
export class ThreeLiveUnsupportedAPIError extends Error {
  public readonly code: AuthorDiagnosticCode;
  public readonly hint?: string;
  public readonly symbol?: string;

  constructor(
    code: AuthorDiagnosticCode,
    message: string,
    hint?: string,
    symbol?: string,
  ) {
    super(hint ? `[${code}] ${message} ${hint}` : `[${code}] ${message}`);
    // Use defineProperty rather than `this.name = ...` so construction works
    // even when Error.prototype is frozen by installSandboxHardening().
    Object.defineProperty(this, 'name', {
      value: 'ThreeLiveUnsupportedAPIError',
      configurable: true,
    });
    this.code = code;
    this.hint = hint;
    this.symbol = symbol;
  }
}

const MAX_DIAGNOSTICS = 64;
const recordedDiagnostics: AuthorDiagnostic[] = [];
const recordedKeys = new Set<string>();

/** Records a deduplicated structured diagnostic for the current compile run. */
export function recordAuthorDiagnostic(diag: AuthorDiagnostic): void {
  const key = `${diag.code}|${diag.symbol ?? ''}|${diag.nodeName ?? ''}|${diag.message}`;
  if (recordedKeys.has(key) || recordedDiagnostics.length >= MAX_DIAGNOSTICS) {
    return;
  }
  recordedKeys.add(key);
  recordedDiagnostics.push(diag);
}

/**
 * Replaces a previously recorded diagnostic (matched by code/symbol/message,
 * so every instance sharing it is covered) with `next`, e.g. to retract a
 * "lowered losslessly" claim once a lossy diagnostic fires for the same API.
 */
export function replaceAuthorDiagnostic(prev: AuthorDiagnostic, next: AuthorDiagnostic): void {
  const keyOf = (d: AuthorDiagnostic) => `${d.code}|${d.symbol ?? ''}|${d.nodeName ?? ''}|${d.message}`;
  const key = keyOf(prev);
  const i = recordedDiagnostics.findIndex((d) => keyOf(d) === key);
  if (i >= 0) {
    recordedDiagnostics.splice(i, 1);
    recordedKeys.delete(key);
  }
  recordAuthorDiagnostic(next);
}

/** Returns all structured diagnostics recorded during the current compile. */
export function getAuthorDiagnostics(): AuthorDiagnostic[] {
  return recordedDiagnostics.slice();
}

/** Formats recorded diagnostics as legacy human-readable warning strings. */
export function formatAuthorDiagnosticsAsStrings(): string[] {
  return recordedDiagnostics.map((d) =>
    d.hint ? `[${d.code}] ${d.message} ${d.hint}` : `[${d.code}] ${d.message}`,
  );
}

/** Clears all recorded diagnostics before starting a new script compile. */
export function clearAuthorDiagnostics(): void {
  recordedDiagnostics.length = 0;
  recordedKeys.clear();
}

let _edPrev = new Int32Array(64);
let _edCurr = new Int32Array(64);

/** Computes bounded Levenshtein edit distance for symbol typo suggestions. */
function editDistance(a: string, b: string): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 4) return 5;
  const need = lb + 1;
  if (_edPrev.length < need) {
    _edPrev = new Int32Array(need);
    _edCurr = new Int32Array(need);
  }
  const prev = _edPrev;
  const curr = _edCurr;
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    for (let j = 0; j <= lb; j++) prev[j] = curr[j];
  }
  return prev[lb];
}

const kitKeyCache = new Map<string, {keys: string[]; set: Set<string>}>();
const kitEnumCache = new Map<
  string,
  {ci: boolean; vals: string[]; set: Set<string>}
>();

/**
 * Validates options passed to a domain kit constructor or rig helper against
 * its known option keys and optional string enum domains.
 *
 * - Unknown keys emit `TL210` with a Levenshtein "Did you mean?" hint.
 * - Invalid string enum values emit `TL211` listing allowed choices (prefix an
 *   enum string with `'~'` for case-insensitive matching, e.g. `'~DIP-8 SOIC-8'`).
 * - Never throws so backwards compatibility with existing scripts is preserved.
 * - Attaches diagnostics to a non-enumerable `__tlKitDiags` property on `target`
 *   (author-time only; never serialized into glTF) so `auditSceneForLowering()`
 *   reports them per-scene with `nodeName` and zero cross-scene leakage.
 */
export function validateKitOptions(
  ctorName: string,
  options: unknown,
  allowedKeys: readonly string[] | string,
  enums?: Readonly<Record<string, readonly string[] | string>>,
  // tslint:disable-next-line:no-any Heterogeneous BufferGeometry / Group targets.
  target?: any,
): AuthorDiagnostic[] {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    (Object.prototype.hasOwnProperty.call(options, '__tlSpec') &&
      (options as {__tlSpec?: boolean}).__tlSpec === true)
  ) {
    return [];
  }
  let keys: readonly string[];
  let keySet: Set<string>;
  if (typeof allowedKeys === 'string') {
    let cached = kitKeyCache.get(allowedKeys);
    if (!cached) {
      const split = allowedKeys.split(' ').filter(Boolean);
      cached = {keys: split, set: new Set(split)};
      kitKeyCache.set(allowedKeys, cached);
    }
    keys = cached.keys;
    keySet = cached.set;
  } else {
    keys = allowedKeys;
    keySet = new Set(keys);
  }
  let diags: AuthorDiagnostic[] | null = null;
  const rec = options as Record<string, unknown>;

  for (const k in rec) {
    if (!Object.prototype.hasOwnProperty.call(rec, k)) continue;
    const val = rec[k];
    if (val === undefined) continue;
    if (!keySet.has(k)) {
      const closest = suggestClosestSymbol(k, keys);
      const diag: AuthorDiagnostic = {
        code: 'TL210',
        severity: 'warning',
        symbol: `${ctorName}.${k}`,
        message: `Unknown option '${k}' passed to ${ctorName}.`,
        hint: closest
          ? `Did you mean '${closest}'? Valid options: ${keys.join(', ')}.`
          : `Valid options: ${keys.join(', ')}.`,
      };
      recordAuthorDiagnostic(diag);
      if (!diags) diags = [];
      diags.push(diag);
    } else if (enums && Object.prototype.hasOwnProperty.call(enums, k) && typeof val === 'string') {
      const rawSpec = enums[k];
      let matched: boolean;
      let allowedVals: readonly string[];
      if (typeof rawSpec === 'string') {
        let cachedEnum = kitEnumCache.get(rawSpec);
        if (!cachedEnum) {
          const ci = rawSpec.startsWith('~');
          const vals = (ci ? rawSpec.slice(1) : rawSpec).split(' ').filter(Boolean);
          cachedEnum = {
            ci,
            vals,
            set: new Set(ci ? vals.map((v) => v.toLowerCase()) : vals),
          };
          kitEnumCache.set(rawSpec, cachedEnum);
        }
        allowedVals = cachedEnum.vals;
        matched = cachedEnum.set.has(cachedEnum.ci ? val.toLowerCase() : val);
      } else {
        allowedVals = rawSpec;
        matched = allowedVals.includes(val);
      }
      if (!matched) {
        const closest = suggestClosestSymbol(val, allowedVals);
        const diag: AuthorDiagnostic = {
          code: 'TL211',
          severity: 'warning',
          symbol: `${ctorName}.${k}`,
          message: `Invalid ${ctorName} option ${k}='${val}'.`,
          hint: closest
            ? `Did you mean '${closest}'? Allowed values: ${allowedVals.join(', ')}.`
            : `Allowed values: ${allowedVals.join(', ')}.`,
        };
        recordAuthorDiagnostic(diag);
        if (!diags) diags = [];
        diags.push(diag);
      }
    }
  }

  if (diags && diags.length > 0 && target && typeof target === 'object') {
    const prev: AuthorDiagnostic[] = Array.isArray(target.__tlKitDiags)
      ? target.__tlKitDiags
      : [];
    try {
      Object.defineProperty(target, '__tlKitDiags', {
        value: [...prev, ...diags],
        enumerable: false,
        configurable: true,
        writable: true,
      });
    } catch {
      // Ignore frozen targets.
    }
  }
  return diags || [];
}

/** Finds the closest valid `THREE.*` export name for typo hints (`TL110`). */
export function suggestClosestSymbol(
  unknownName: string,
  candidates: Iterable<string>,
): string | undefined {
  const needle = unknownName.toLowerCase();
  if (!needle) return undefined;
  let best: string | undefined;
  let bestScore = 4;
  for (const cand of candidates) {
    if (!cand || cand.startsWith('_')) continue;
    const low = cand.toLowerCase();
    if (low === needle) return cand;
    if (
      low.startsWith(needle) &&
      needle.length >= 3 &&
      cand.length - unknownName.length <= 6
    ) {
      return cand;
    }
    const d = editDistance(needle, low);
    if (d < bestScore) {
      bestScore = d;
      best = cand;
    }
  }
  return bestScore <= 3 ? best : undefined;
}

/**
 * Browser/DOM/renderer-only Three.js APIs that cannot execute in the
 * cross-platform headless compiler (`TL111`), paired with concrete fix hints.
 */
export const UNSUPPORTED_BROWSER_APIS: Readonly<Record<string, string>> =
  Object.freeze(
    Object.assign(Object.create(null), {
      // Post-processing passes & controls without 1:1 cross-platform schema
      ShaderPass:
        'Arbitrary post-processing ShaderPass shaders are browser-only; use THREE.TSL material shaders or UnrealBloomPass / userData.xr.bloom instead.',
      SSAOPass:
        'Ambient occlusion is managed automatically by host viewers; configure <three-live ambient-occlusion> instead of SSAOPass.',
      BokehPass:
        'Custom post-processing BokehPass is browser-only and unavailable in the headless scene compiler.',
      OutlinePass:
        'Use <three-live outline-selected> or mesh.userData.xr.outline instead of OutlinePass.',
      TrackballControls:
        'Camera controls are built into <three-live> and native mobile viewers automatically; remove TrackballControls from the scene script.',
      FlyControls:
        'Use the three-live-walkthrough plugin (<three-live navigation-mode="walk">) instead of FlyControls.',
      FirstPersonControls:
        'Use the three-live-walkthrough plugin (<three-live navigation-mode="walk">) instead of FirstPersonControls.',
      TransformControls:
        'Use declarative userData.xr.grab / handles traits for cross-platform manipulation instead of TransformControls.',
      // Web Audio
      AudioListener:
        'Web Audio is browser-only; use declarative userData.xr.audio / audioEmitter traits for cross-platform spatial audio.',
      Audio:
        'Web Audio is browser-only; use declarative userData.xr.audio / audioEmitter traits for cross-platform spatial audio.',
      PositionalAudio:
        'Web Audio is browser-only; use declarative userData.xr.audioEmitter traits for cross-platform spatial audio.',
      AudioAnalyser:
        'Web Audio is browser-only and unavailable in the headless scene compiler.',
      AudioContext:
        'Web Audio is browser-only and unavailable in the headless scene compiler.',
      AudioLoader:
        'Network audio loading is blocked in the offline sandbox; use declarative userData.xr.audioEmitter traits.',
      // Network / file loaders
      GLTFLoader:
        'External network/file loaders are blocked in the offline sandbox; place a placeholder mesh with node.userData.asset = { id: "catalog/item", fit: "contain", anchor: "bottom" } and resolve approved GLBs on the host via three-live/assets (ThreeLiveElement.assetResolver / ThreeLiveSandbox({ assetResolver })) or three-live-cli --asset-dir, load a single GLB via <three-live src="...">, or build geometry procedurally.',
      FBXLoader:
        'FBXLoader is unavailable in the offline sandbox; convert assets to .glb and reference them via node.userData.asset = { id } (resolved by host AssetResolver / --asset-dir) or author procedurally.',
      OBJLoader:
        'OBJLoader is unavailable in the offline sandbox; convert assets to .glb and reference them via node.userData.asset = { id } (resolved by host AssetResolver / --asset-dir) or author procedurally.',
      RGBELoader:
        'HDRI loading is configured via <three-live environment-image="...">, not inside scene scripts.',
      EXRLoader:
        'HDRI loading is configured via <three-live environment-image="...">, not inside scene scripts.',
      ImageLoader:
        'External image loading is blocked in the offline sandbox; use THREE.ProceduralTextures, THREE.DataTexture, THREE.CanvasTexture, or inline data:image/png;base64,... URIs.',
      ImageBitmapLoader:
        'External image loading is blocked in the offline sandbox; use THREE.ProceduralTextures or THREE.DataTexture.',
      FileLoader:
        'Network/file fetches are blocked in the offline sandbox; inline data or construct geometry procedurally.',
      // DOM / GPU-only textures & render targets
      VideoTexture:
        'VideoTexture requires a browser <video> element and cannot compile to .glb/.usdz.',
      PMREMGenerator:
        'IBL environment prefiltering is handled automatically by <three-live>, Filament, and RealityKit; remove PMREMGenerator.',
      WebGL1Renderer:
        'WebGL1Renderer is unsupported; return the THREE.Scene directly (or use standard THREE.WebGLRenderer boilerplate).',
      WebGLRenderTarget:
        'Offscreen WebGLRenderTarget rendering is browser-only and cannot compile to .glb/.usdz.',
      WebGLMultipleRenderTargets:
        'Offscreen WebGLMultipleRenderTargets rendering is browser-only and cannot compile to .glb/.usdz.',
      WebGLCubeRenderTarget:
        'Offscreen WebGLCubeRenderTarget rendering is browser-only and cannot compile to .glb/.usdz.',
      WebGLArrayRenderTarget:
        'Offscreen WebGLArrayRenderTarget rendering is browser-only and cannot compile to .glb/.usdz.',
      WebGL3DRenderTarget:
        'Offscreen WebGL3DRenderTarget rendering is browser-only and cannot compile to .glb/.usdz.',
      ShaderLib:
        'Internal WebGL ShaderLib chunks are browser-only; use THREE.TSL for cross-platform shaders.',
      ShaderChunk:
        'Internal WebGL ShaderChunk GLSL snippets are browser-only; use THREE.TSL for cross-platform shaders.',
      UniformsLib:
        'Internal WebGL UniformsLib is browser-only; use THREE.TSL uniforms for cross-platform shaders.',
      UniformsUtils:
        'Internal WebGL UniformsUtils is browser-only; use THREE.TSL uniforms for cross-platform shaders.',
    }),
  );

/**
 * Cross-platform diagnostic replacement for `THREE.ShaderMaterial` and
 * `THREE.RawShaderMaterial`: records `TL112` (suggesting `THREE.TSL`) and
 * preserves a best-effort PBR fallback (`MeshStandardMaterial`) so scenes can
 * still be previewed while CLI/MCP repair rewrites custom GLSL to `THREE.TSL`.
 */
export class DiagnosticShaderMaterial extends MeshStandardMaterial {
  public readonly isShaderMaterial = true;
  public uniforms: Record<string, {value: unknown}>;
  public vertexShader: string;
  public fragmentShader: string;

  constructor(params: Record<string, any> = {}, raw = false) {
    const u = params.uniforms ?? {};
    const inferredColor =
      u.color?.value ?? u.uColor?.value ?? u.baseColor?.value ?? params.color;
    super({
      ...(inferredColor !== undefined
        ? {
            color:
              inferredColor instanceof Color
                ? inferredColor
                : new Color(inferredColor),
          }
        : {}),
      transparent: Boolean(params.transparent),
      opacity: typeof params.opacity === 'number' ? params.opacity : 1,
      ...(params.side !== undefined ? {side: params.side} : {}),
      wireframe: Boolean(params.wireframe),
    });
    const symbol = raw ? 'RawShaderMaterial' : 'ShaderMaterial';
    this.type = symbol;
    this.uniforms = u;
    this.vertexShader = String(params.vertexShader ?? '');
    this.fragmentShader = String(params.fragmentShader ?? '');
    recordAuthorDiagnostic({
      code: 'TL112',
      severity: 'warning',
      symbol,
      message: `THREE.${symbol} uses custom GLSL shaders that cannot compile to Android Filament or Apple RealityKit (degraded to MeshStandardMaterial PBR fallback).`,
      hint: 'Use THREE.TSL (loop-free node materials) for cross-platform procedural shaders.',
    });
  }
}

export class DiagnosticRawShaderMaterial extends DiagnosticShaderMaterial {
  public readonly isRawShaderMaterial = true;
  constructor(params: Record<string, any> = {}) {
    super(params, true);
  }
}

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

/**
 * Optional plugin/kit namespaces that may or may not be loaded in a given
 * compiler or Web Worker sandbox. Probing them (e.g. `if (THREE.AOBaker)`)
 * returns `undefined` cleanly instead of throwing fatal `TL110`, so the same
 * script runs identically across CLI, browser sandbox, iOS, and Android.
 */
export const OPTIONAL_PLUGIN_NAMESPACES: ReadonlySet<string> = new Set([
  'AOBaker',
  'Mechanical',
  'Architecture',
  'Industrial',
  'Science',
  'Interior',
  'Landscape',
  'Furniture',
  'Frames',
  'ProceduralTexture',
  'IKSolver',
  'TSL',
  'MeshStandardNodeMaterial',
  'MeshPhysicalNodeMaterial',
  'CSG',
]);

export interface ThreeDiagnosticsProxyOptions {
  /**
   * When `true` (default), accessing an unknown `THREE.*` symbol (`TL110`) or
   * calling an unsupported browser-only API (`TL111`) throws
   * `ThreeLiveUnsupportedAPIError` instead of silently returning `undefined` or
   * a no-op stub.
   */
  strict?: boolean;
}

/**
 * Wraps the headless `THREE` namespace in a strict diagnostic `Proxy`:
 * - Known browser/renderer-only APIs (`UNSUPPORTED_BROWSER_APIS`) return a
 *   constructor/callable that records `TL111` (and throws when `strict: true`).
 * - Unknown symbols record `TL110` with a Levenshtein "Did you mean?" hint
 *   (and throw when `strict: true`).
 * - Never returns a silent chaining `noopProxy`.
 */
export function wrapThreeNamespaceWithDiagnostics<
  T extends Record<string, any>,
>(target: T, options: ThreeDiagnosticsProxyOptions = {}): T {
  const strict = options.strict !== false;
  const stubCache = new Map<string, unknown>();

  const makeUnsupportedStub = (symbol: string, hint: string) => {
    const cached = stubCache.get(symbol);
    if (cached) return cached;
    const trigger = () => {
      const message = `THREE.${symbol} is browser/renderer-only and unsupported in the Three-Live headless compiler.`;
      recordAuthorDiagnostic({
        code: 'TL111',
        severity: 'error',
        symbol,
        message,
        hint,
      });
      if (strict) {
        throw new ThreeLiveUnsupportedAPIError('TL111', message, hint, symbol);
      }
      return {};
    };
    const Stub = function UnsupportedThreeAPI(this: unknown) {
      return trigger();
    };
    try {
      Object.defineProperty(Stub, 'name', {value: symbol, configurable: true});
    } catch {}
    stubCache.set(symbol, Stub);
    return Stub;
  };

  return new Proxy(target, {
    get(obj, prop, receiver) {
      if (typeof prop === 'symbol') {
        return Reflect.get(obj, prop, receiver);
      }
      if (REFLECTION_PROPS.has(prop)) {
        return prop in obj ? Reflect.get(obj, prop, receiver) : undefined;
      }
      if (Object.prototype.hasOwnProperty.call(UNSUPPORTED_BROWSER_APIS, prop)) {
        return makeUnsupportedStub(prop, UNSUPPORTED_BROWSER_APIS[prop]!);
      }
      if (prop in obj) {
        return Reflect.get(obj, prop, receiver);
      }
      if (OPTIONAL_PLUGIN_NAMESPACES.has(prop)) {
        return undefined;
      }
      const suggestion = suggestClosestSymbol(prop, Object.keys(obj));
      const hint = suggestion
        ? `Did you mean THREE.${suggestion}?`
        : 'Check the Three.js r161 headless API or Three-Live plugin documentation.';
      const message = `Unknown Three.js symbol 'THREE.${prop}'.`;
      recordAuthorDiagnostic({
        code: 'TL110',
        severity: 'error',
        symbol: prop,
        message,
        hint,
      });
      if (strict) {
        throw new ThreeLiveUnsupportedAPIError('TL110', message, hint, prop);
      }
      return undefined;
    },
    set(obj, prop, value, receiver) {
      return Reflect.set(obj, prop, value, receiver);
    },
  });
}
