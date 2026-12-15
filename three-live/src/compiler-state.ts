/**
 * @fileoverview Closure-private per-compile runtime state shared across the
 * authoring shims (`three-author.ts`, `three-sandbox-wrappers.ts`), the scene
 * serializer (`three-convert.ts`), and the hosted compiler bundle
 * (`compiler-bundle.ts`).
 *
 * Keeping mutable compile state off `globalThis` ensures untrusted scripts in
 * warm Boa / Node VMs cannot pin hostile callbacks or getters across compiles
 * via `Object.defineProperty(globalThis, ..., { configurable: false })`.
 */

export interface TrackedMixerAction {
  // tslint:disable-next-line:no-any
  readonly mixer: any;
  // tslint:disable-next-line:no-any
  readonly action: any;
  // tslint:disable-next-line:no-any
  readonly clip: any;
  // tslint:disable-next-line:no-any
  readonly root: any;
}

const MAX_TRACKED_MIXER_ACTIONS = 64;
const MAX_TRACKED_SCENES = 16;

let simTimeMs: number | null = null;
let simClockEpoch = 0;
let rafCb: ((timeMs: number) => unknown) | null = null;
let rafIsMs = true;
let inStep = false;
let probedAtZero = false;
let interactivityFired = false;
// tslint:disable-next-line:no-any
let capturedScene: any = null;
// tslint:disable-next-line:no-any
let capturedCamera: any = null;
// tslint:disable-next-line:no-any
const constructedScenes: any[] = [];
const mixerActions: TrackedMixerAction[] = [];

export function getSimTimeMs(): number | null {
  return simTimeMs;
}

export function setSimTimeMs(ms: number | null): void {
  simTimeMs = typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
}

export function getSimClockEpoch(): number {
  return simClockEpoch;
}

export function bumpSimClockEpoch(): number {
  simClockEpoch = (simClockEpoch + 1) | 0;
  return simClockEpoch;
}

export function getRafCallback(): ((timeMs: number) => unknown) | null {
  return rafCb;
}

export function getRafIsMs(): boolean {
  return rafIsMs;
}

export function setRafCallback(
  cb: ((timeMs: number) => unknown) | null,
  isMs = true,
): void {
  if (typeof cb === 'function') {
    rafCb = cb;
    rafIsMs = isMs;
    probedAtZero = false;
  } else {
    rafCb = null;
    rafIsMs = true;
    probedAtZero = false;
  }
}

export function isInStep(): boolean {
  return inStep;
}

export function setInStep(active: boolean): void {
  inStep = Boolean(active);
}

export function wasProbedAtZero(): boolean {
  return probedAtZero;
}

export function setProbedAtZero(probed: boolean): void {
  probedAtZero = Boolean(probed);
}

export function wasInteractivityFired(): boolean {
  return interactivityFired;
}

export function setInteractivityFired(fired: boolean): void {
  interactivityFired = Boolean(fired);
}

// tslint:disable-next-line:no-any
export function getCapturedScene(): any {
  return capturedScene;
}

// tslint:disable-next-line:no-any
export function getCapturedCamera(): any {
  return capturedCamera;
}

// tslint:disable-next-line:no-any
export function setCapturedScene(scene: any, camera?: any): void {
  if (scene && typeof scene === 'object') {
    capturedScene = scene;
  }
  if (camera && typeof camera === 'object') {
    capturedCamera = camera;
  }
}

// tslint:disable-next-line:no-any
export function recordConstructedScene(scene: any): void {
  if (!scene || typeof scene !== 'object') return;
  if (
    constructedScenes.length < MAX_TRACKED_SCENES &&
    !constructedScenes.includes(scene)
  ) {
    constructedScenes.push(scene);
  }
}

export function recordMixerAction(entry: TrackedMixerAction): void {
  if (!entry || !entry.clip || !entry.action) return;
  if (
    mixerActions.length < MAX_TRACKED_MIXER_ACTIONS &&
    !mixerActions.some(
      (e) => e.action === entry.action && e.clip === entry.clip,
    )
  ) {
    mixerActions.push(entry);
  }
}

export function getMixerActions(): readonly TrackedMixerAction[] {
  return mixerActions;
}

// tslint:disable-next-line:no-any
function hasSceneChildren(s: any): boolean {
  return Boolean(s && typeof s === 'object' && Array.isArray(s.children) && s.children.length > 0);
}

/**
 * Resolves the active `Scene` for serialization or raw extraction without
 * mutating rest poses whenever a constructed or rendered scene already has
 * children. Only probes `rafCb(0)` once as a last resort when a script lazily
 * creates its scene inside the first animation callback.
 */
// tslint:disable-next-line:no-any
export function resolveActiveScene(defaultScene?: any, fallbackCtor?: () => any): any {
  if (hasSceneChildren(defaultScene)) return defaultScene;
  if (hasSceneChildren(capturedScene)) return capturedScene;
  for (let i = constructedScenes.length - 1; i >= 0; i--) {
    const candidate = constructedScenes[i];
    if (candidate !== defaultScene && hasSceneChildren(candidate)) {
      return candidate;
    }
  }
  if (rafCb && !probedAtZero) {
    const prevInStep = inStep;
    const prevSimTime = simTimeMs;
    inStep = true;
    simTimeMs = 0;
    probedAtZero = true;
    try {
      rafCb(0);
    } catch {} finally {
      inStep = prevInStep;
      simTimeMs = prevSimTime;
    }
    if (hasSceneChildren(capturedScene)) return capturedScene;
    for (let i = constructedScenes.length - 1; i >= 0; i--) {
      const candidate = constructedScenes[i];
      if (candidate !== defaultScene && hasSceneChildren(candidate)) {
        return candidate;
      }
    }
  }
  if (defaultScene && typeof defaultScene === 'object' && Array.isArray(defaultScene.children)) {
    return defaultScene;
  }
  if (capturedScene && typeof capturedScene === 'object' && Array.isArray(capturedScene.children)) {
    return capturedScene;
  }
  return fallbackCtor ? fallbackCtor() : null;
}

export function resetCompilerState(): void {
  simTimeMs = null;
  bumpSimClockEpoch();
  rafCb = null;
  rafIsMs = true;
  inStep = false;
  probedAtZero = false;
  interactivityFired = false;
  capturedScene = null;
  capturedCamera = null;
  constructedScenes.length = 0;
  mixerActions.length = 0;
}
