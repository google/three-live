/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Thin React Three Fiber (R3F) adapter (`three-live/r3f`).
 *
 * Mounts sandbox-generated Three.js scenes directly inside any existing R3F
 * `<Canvas>` alongside ordinary R3F components, Drei helpers, and custom
 * post-processing — with automatic `KHR_interactivity` `useFrame` ticking,
 * pointer click routing, React 18 StrictMode-safe cancellation, and
 * deterministic GPU resource disposal on recompile or unmount.
 *
 * Zero bundled copies of `react`, `three`, or `@react-three/fiber`: consumers
 * pass them via peer dependencies (or explicit factory bindings for custom
 * bundlers / headless tests).
 */

import type {resolveAssetsInGlb} from './asset-resolver';
import {
  type AssetResolutionRecord,
  type AssetResolveDiagnostic,
  type HydratedSceneStats,
  type HydratedThreeScene,
  type HydrateOptions,
  type SandboxOptions,
  type ThreeInteractivityEvent,
  type ThreeInteractivityRuntime,
  ThreeLiveSandbox,
} from './sandbox';
import type {
  EditSandboxedNode,
  SandboxNodeEdit,
  SandboxNodeEditResult,
} from './sandbox-edits';

export type SandboxedSceneStatus = 'idle' | 'compiling' | 'ready' | 'error';

export interface UseSandboxedSceneOptions
  extends SandboxOptions,
    HydrateOptions {
  /** Called whenever a `KHR_interactivity` `event/send` fires. */
  readonly onEvent?: (event: ThreeInteractivityEvent) => void;
  /** Called once a new scene finishes compiling and hydrating. */
  readonly onReady?: (scene: HydratedThreeScene) => void;
  /** Called if sandbox compilation or validation fails. */
  readonly onError?: (error: Error) => void;
}

export interface UseSandboxedSceneResult {
  readonly scene: HydratedThreeScene | null;
  readonly status: SandboxedSceneStatus;
  readonly error: Error | null;
  readonly interactivity: ThreeInteractivityRuntime | null;
  readonly compileMs: number | null;
  readonly stats: HydratedSceneStats | null;
  readonly resolvedAssets: readonly AssetResolutionRecord[];
  readonly assetDiagnostics: readonly AssetResolveDiagnostic[];
  /**
   * Replaces one node with a sandbox-compiled script (see
   * `three-live/sandbox/edits`). Swaps the scene in only when every
   * constraint passes. Requires `edits` in `createR3FAdapter`.
   */
  readonly editNode: (edit: SandboxNodeEdit) => Promise<SandboxNodeEditResult>;
}

/** Minimal React hooks surface required by the R3F adapter. */
export interface ReactAdapterDeps {
  useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void];
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  useRef<T>(initial: T): {current: T};
  useCallback<T extends (...args: never[]) => unknown>(
    fn: T,
    deps: readonly unknown[],
  ): T;
  // tslint:disable-next-line:no-any
  createElement(type: any, props?: Record<string, any> | null, ...children: any[]): any;
}

/** Minimal `@react-three/fiber` surface required by the adapter. */
export interface R3FAdapterDeps {
  useFrame(callback: (state: unknown, delta: number) => void): void;
}

export interface SandboxedSceneProps extends UseSandboxedSceneOptions {
  /** Untrusted/AI-generated Three.js script string to compile in the sandbox. */
  readonly code: string | null | undefined;
  /** Optional click callback invoked alongside `KHR_interactivity` `onSelect`. */
  // tslint:disable-next-line:no-any
  readonly onSelect?: (event: any) => void;
  /** Optional transform props forwarded to the mounted `<primitive>` / wrapper. */
  readonly position?: readonly [number, number, number];
  readonly rotation?: readonly [number, number, number];
  readonly scale?: number | readonly [number, number, number];
}

/**
 * Creates a typed `{ useSandboxedScene, SandboxedScene }` pair bound to the
 * host application's `React`, `THREE`, and `@react-three/fiber` instances.
 *
 * This factory pattern guarantees zero duplicate React/Three.js copies across
 * ESM, CJS, monorepos, and headless tests while keeping the standard
 * `three-live/r3f` default exports a 3-line wrapper around peer dependencies.
 */
export function createR3FAdapter(deps: {
  readonly React: ReactAdapterDeps;
  // tslint:disable-next-line:no-any
  readonly THREE: any;
  readonly r3f: R3FAdapterDeps;
  /**
   * Optional `editSandboxedNode` from `three-live/sandbox/edits`. Pass it to
   * enable `editNode`; leaving it out keeps the edit splicer out of your bundle.
   */
  readonly edits?: EditSandboxedNode;
  /** Optional `resolveAssetsInGlb` from `three-live/assets` for `userData.asset` placeholders. */
  readonly resolveAssets?: typeof resolveAssetsInGlb;
}) {
  const {React, THREE, r3f, edits, resolveAssets} = deps;

  function useSandboxedScene(
    code: string | null | undefined,
    options: UseSandboxedSceneOptions = {},
  ): UseSandboxedSceneResult {
    const [scene, setScene] = React.useState<HydratedThreeScene | null>(null);
    const [status, setStatus] = React.useState<SandboxedSceneStatus>(
      code ? 'compiling' : 'idle',
    );
    const [error, setError] = React.useState<Error | null>(null);
    const [compileMs, setCompileMs] = React.useState<number | null>(null);
    const [resolvedAssets, setResolvedAssets] = React.useState<
      readonly AssetResolutionRecord[]
    >([]);
    const [assetDiagnostics, setAssetDiagnostics] = React.useState<
      readonly AssetResolveDiagnostic[]
    >([]);

    const sandboxRef = React.useRef<ThreeLiveSandbox | null>(null);
    const sceneRef = React.useRef<HydratedThreeScene | null>(null);
    const genRef = React.useRef(0);
    const callbacksRef = React.useRef({
      onEvent: options.onEvent,
      onReady: options.onReady,
      onError: options.onError,
    });
    callbacksRef.current = {
      onEvent: options.onEvent,
      onReady: options.onReady,
      onError: options.onError,
    };

    const kitsKey = options.kits ? options.kits.join(',') : '';
    const limitsKey =
      options.limits == null
        ? ''
        : typeof options.limits === 'string'
          ? options.limits
          : JSON.stringify(options.limits);
    const al = options.assetResolverLimits;
    const assetLimitsKey =
      al === null
        ? 'null'
        : al === undefined
          ? 'undef'
          : `${al.maxAssetBytes ?? ''}|${al.maxTotalBytes ?? ''}|${al.maxTriangles ?? ''}|${al.maxTotalTriangles ?? ''}|${al.maxAssetRefs ?? ''}|${al.skipPackGlb ?? ''}`;
    const assetLimitSignal = al?.signal;
    const activeResolveAssets = options.resolveAssets ?? resolveAssets;

    // Compile whenever `code`, `mode`, `transfer`, `kits`, `limits`, or `assetResolver` change.
    React.useEffect(() => {
      if (!code || !code.trim()) {
        const prev = sceneRef.current;
        sceneRef.current = null;
        prev?.dispose();
        setScene(null);
        setStatus('idle');
        setError(null);
        setCompileMs(null);
        setResolvedAssets([]);
        setAssetDiagnostics([]);
        return;
      }

      const gen = ++genRef.current;
      const controller =
        typeof AbortController !== 'undefined' ? new AbortController() : null;
      const sandbox =
        sandboxRef.current ??
        (sandboxRef.current = new ThreeLiveSandbox({
          mode: options.mode,
          transfer: options.transfer,
          kits: options.kits,
          engineSrc: options.engineSrc,
          engineSource: options.engineSource,
          iframeSrc: options.iframeSrc,
          runner: options.runner,
          allowClientScripts: options.allowClientScripts,
          limits: options.limits,
          assetResolver: options.assetResolver,
          assetResolverLimits: options.assetResolverLimits,
          resolveAssets: activeResolveAssets,
        }));

      setStatus('compiling');
      setError(null);

      let unsubEvent: (() => void) | null = null;

      sandbox
        .compile(code, {
          mode: options.mode,
          transfer: options.transfer,
          kits: options.kits,
          texturePack: options.texturePack,
          runner: options.runner,
          allowClientScripts: options.allowClientScripts,
          limits: options.limits,
          assetResolver: options.assetResolver,
          assetResolverLimits: options.assetResolverLimits,
          resolveAssets: activeResolveAssets,
          signal: controller?.signal,
        })
        .then((compiled) => {
          if (gen !== genRef.current) return;
          const hydrated = compiled.toThree(THREE, {
            autoStartInteractivity: options.autoStartInteractivity,
            decodeTexture: options.decodeTexture,
          });
          if (gen !== genRef.current) {
            hydrated.dispose();
            return;
          }
          if (hydrated.interactivity) {
            unsubEvent = hydrated.interactivity.onEvent((ev) => {
              callbacksRef.current.onEvent?.(ev);
            });
          }
          const prev = sceneRef.current;
          sceneRef.current = hydrated;
          prev?.dispose();
          setScene(hydrated);
          setCompileMs(compiled.compileMs);
          setResolvedAssets(compiled.resolvedAssets ?? []);
          setAssetDiagnostics(compiled.assetDiagnostics ?? []);
          setStatus('ready');
          callbacksRef.current.onReady?.(hydrated);
        })
        .catch((err) => {
          if (gen !== genRef.current) return;
          const normalized =
            err instanceof Error ? err : new Error(String(err));
          setResolvedAssets([]);
          setAssetDiagnostics([]);
          setError(normalized);
          setStatus('error');
          callbacksRef.current.onError?.(normalized);
        });

      return () => {
        genRef.current++;
        controller?.abort();
        unsubEvent?.();
      };
    }, [
      code,
      options.mode,
      options.transfer,
      kitsKey,
      limitsKey,
      options.assetResolver,
      assetLimitsKey,
      assetLimitSignal,
      activeResolveAssets,
      options.engineSrc,
      options.iframeSrc,
    ]);

    // Dispose active scene + sandbox on unmount.
    React.useEffect(() => {
      return () => {
        sceneRef.current?.dispose();
        sceneRef.current = null;
        sandboxRef.current?.dispose();
        sandboxRef.current = null;
      };
    }, []);

    // Drive `KHR_interactivity` tweens, delays, onTick, and AnimationMixer on R3F's frame loop.
    r3f.useFrame((_state, delta) => {
      sceneRef.current?.interactivity?.tick(delta);
    });

    const editNode = React.useCallback(
      async (edit: SandboxNodeEdit): Promise<SandboxNodeEditResult> => {
        if (!edits) {
          throw new Error(
            'editNode needs `edits: editSandboxedNode` (from three-live/sandbox/edits) in createR3FAdapter.',
          );
        }
        const current = sceneRef.current;
        if (!current) {
          throw new Error('Cannot editNode before a sandboxed scene is ready.');
        }
        const editOpts = {...options, resolveAssets: activeResolveAssets};
        const sandbox =
          sandboxRef.current ??
          (sandboxRef.current = new ThreeLiveSandbox(editOpts));
        const res = await edits(sandbox, current, edit, THREE, editOpts);
        // A rejected edit (failed constraint) leaves the current scene in place.
        if (res.scene && sceneRef.current === current) {
          sceneRef.current = res.scene;
          current.dispose();
          setScene(res.scene);
        } else if (res.scene) {
          res.scene.dispose();
        }
        return res;
      },
      [
        options.mode,
        options.transfer,
        kitsKey,
        limitsKey,
        options.assetResolver,
        assetLimitsKey,
        assetLimitSignal,
        activeResolveAssets,
      ],
    );

    return {
      scene,
      status,
      error,
      interactivity: scene?.interactivity ?? null,
      compileMs,
      stats: scene?.stats ?? null,
      resolvedAssets,
      assetDiagnostics,
      editNode,
    };
  }

  function SandboxedScene(props: SandboxedSceneProps) {
    const {
      code,
      onSelect,
      position,
      rotation,
      scale,
      ...hookOptions
    } = props;
    const {scene} = useSandboxedScene(code, hookOptions);

    if (!scene) return null;

    // tslint:disable-next-line:no-any
    const handleClick = (e: any) => {
      e?.stopPropagation?.();
      scene.interactivity?.select(e);
      onSelect?.(e);
    };

    return React.createElement('primitive', {
      object: scene.scene,
      position,
      rotation,
      scale,
      onClick: handleClick,
    });
  }

  return {useSandboxedScene, SandboxedScene};
}
