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

/**
 * Cross-platform scene camera options harvested from `THREE.OrbitControls`
 * and serialized into `scenes[0].extras.threeLive.cameraOptions` (and USDZ
 * root `customData`), matching the `<three-live>` attribute grammar.
 */
export interface SceneCameraOptionsExtra {
  cameraTarget?: string;
  minCameraOrbit?: string;
  maxCameraOrbit?: string;
  autoRotate?: boolean;
  rotationPerSecond?: string;
  cameraControls?: boolean;
  disablePan?: boolean;
  disableZoom?: boolean;
}

export interface TrackedOrbitControls {
  // tslint:disable-next-line:no-any
  readonly camera: any;
  readonly createdSeq: number;
  applyLookAt(): void;
  toCameraOptionsExtra(): SceneCameraOptionsExtra;
  getTargetTuple(): [number, number, number];
}

export interface TrackedEffectComposer {
  readonly createdSeq: number;
  // tslint:disable-next-line:no-any
  syncBloomForScene(scene: any): void;
}

export interface TrackedMixerCall {
  readonly op: 'play' | 'stop';
  readonly clipName: string;
  // tslint:disable-next-line:no-any
  readonly clip: any;
  // tslint:disable-next-line:no-any
  readonly action: any;
}

const realDateNow = Date.now.bind(Date);
const MAX_TRACKED_MIXER_ACTIONS = 64;
const MAX_TRACKED_MIXER_CALLS = 64;
const MAX_TRACKED_SCENES = 16;
const MAX_TRACKED_CONTROLS = 16;
const MAX_TRACKED_COMPOSERS = 16;

let stateSeq = 0;
let simTimeMs: number | null = null;
let simClockEpoch = 0;
let rafCb: ((timeMs: number) => unknown) | null = null;
let rafIsMs = true;
let inStep = false;
let probedAtZero = false;
let interactivityFired = false;
let callbackTraceDepth = 0;
let callbackRandomUsed = false;
const callbackMixerCalls: TrackedMixerCall[] = [];
let capturedAnimateSource: string | null = null;

export function setCapturedAnimateSource(src: string | null): void {
  capturedAnimateSource = typeof src === 'string' && src.length > 0 ? src : null;
}

export function getCapturedAnimateSource(): string | null {
  return capturedAnimateSource;
}
// tslint:disable-next-line:no-any
let capturedScene: any = null;
// tslint:disable-next-line:no-any
let capturedCamera: any = null;
// tslint:disable-next-line:no-any
const constructedScenes: any[] = [];
const sceneSeqMap = new WeakMap<object, number>();
const mixerActions: TrackedMixerAction[] = [];
const trackedOrbitControls: TrackedOrbitControls[] = [];
const trackedEffectComposers: TrackedEffectComposer[] = [];

export function nextCompilerSeq(): number {
  stateSeq = (stateSeq + 1) | 0;
  return stateSeq;
}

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
  // Never let a traced callback or animation step overwrite/clear the scene's rAF loop.
  if (inStep) return;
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

/** Real wall-clock milliseconds, immune to virtual-clock `Date.now` patching in hardened VMs. */
export function getRealNowMs(): number {
  return realDateNow();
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
  if (!sceneSeqMap.has(scene)) {
    sceneSeqMap.set(scene, nextCompilerSeq());
  }
  if (
    constructedScenes.length < MAX_TRACKED_SCENES &&
    !constructedScenes.includes(scene)
  ) {
    constructedScenes.push(scene);
  }
}

export function recordOrbitControls(ctrl: TrackedOrbitControls): void {
  if (!ctrl || typeof ctrl !== 'object') return;
  if (!trackedOrbitControls.includes(ctrl)) {
    if (trackedOrbitControls.length >= MAX_TRACKED_CONTROLS) {
      trackedOrbitControls.shift();
    }
    trackedOrbitControls.push(ctrl);
  }
}

// tslint:disable-next-line:no-any
function findAncestorScene(obj: any): any {
  let cur = obj;
  let depth = 0;
  while (cur && typeof cur === 'object' && depth < 64) {
    if (cur.isScene === true || cur.type === 'Scene') return cur;
    cur = cur.parent;
    depth++;
  }
  return null;
}

/**
 * Resolves the active `OrbitControls` instance associated with `scene`:
 * 1. Controls whose camera is a descendant of `scene`.
 * 2. Controls whose camera matches `getCapturedCamera()` when `scene` is `getCapturedScene()`.
 * 3. Latest standalone controls (camera not attached to a different scene) created at or after `scene`.
 */
// tslint:disable-next-line:no-any
export function resolveOrbitControlsForScene(scene: any): TrackedOrbitControls | null {
  if (trackedOrbitControls.length === 0) return null;
  for (let i = trackedOrbitControls.length - 1; i >= 0; i--) {
    const ctrl = trackedOrbitControls[i]!;
    if (ctrl.camera && findAncestorScene(ctrl.camera) === scene) {
      return ctrl;
    }
  }
  if (scene && capturedScene === scene && capturedCamera) {
    for (let i = trackedOrbitControls.length - 1; i >= 0; i--) {
      const ctrl = trackedOrbitControls[i]!;
      if (ctrl.camera === capturedCamera) {
        return ctrl;
      }
    }
  }
  const sceneSeq =
    scene && typeof scene === 'object' ? (sceneSeqMap.get(scene) ?? 0) : 0;
  let nextSceneSeq = Infinity;
  if (sceneSeq > 0) {
    for (let i = 0; i < constructedScenes.length; i++) {
      const otherSeq = sceneSeqMap.get(constructedScenes[i]!) ?? 0;
      if (otherSeq > sceneSeq && otherSeq < nextSceneSeq) {
        nextSceneSeq = otherSeq;
      }
    }
  }
  for (let i = trackedOrbitControls.length - 1; i >= 0; i--) {
    const ctrl = trackedOrbitControls[i]!;
    const camScene = ctrl.camera ? findAncestorScene(ctrl.camera) : null;
    if (camScene && camScene !== scene) continue;
    if (
      (ctrl.createdSeq >= sceneSeq && ctrl.createdSeq < nextSceneSeq) ||
      sceneSeq === 0
    ) {
      return ctrl;
    }
  }
  return null;
}

export function recordEffectComposer(composer: TrackedEffectComposer): void {
  if (!composer || typeof composer !== 'object') return;
  if (!trackedEffectComposers.includes(composer)) {
    if (trackedEffectComposers.length >= MAX_TRACKED_COMPOSERS) {
      trackedEffectComposers.shift();
    }
    trackedEffectComposers.push(composer);
  }
}

// tslint:disable-next-line:no-any
export function syncEffectComposersForScene(scene: any): void {
  if (!scene || typeof scene !== 'object') return;
  for (let i = 0; i < trackedEffectComposers.length; i++) {
    trackedEffectComposers[i]!.syncBloomForScene(scene);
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

export function isTracingCallbacks(): boolean {
  return callbackTraceDepth > 0;
}

export function beginCallbackMixerTrace(): void {
  callbackTraceDepth++;
  callbackRandomUsed = false;
  callbackMixerCalls.length = 0;
}

export function markCallbackRandomUsed(): void {
  if (callbackTraceDepth > 0) {
    callbackRandomUsed = true;
  }
}

export function resetCallbackRandomUsed(): void {
  callbackRandomUsed = false;
}

export function wasCallbackRandomUsed(): boolean {
  return callbackRandomUsed;
}

export function takeCallbackMixerCalls(): TrackedMixerCall[] {
  const out = callbackMixerCalls.slice();
  callbackMixerCalls.length = 0;
  return out;
}

export function endCallbackMixerTrace(): void {
  if (callbackTraceDepth > 0) callbackTraceDepth--;
  callbackRandomUsed = false;
  callbackMixerCalls.length = 0;
}

// tslint:disable-next-line:no-any
export function recordCallbackMixerCall(op: 'play' | 'stop', clip: any, action?: any): void {
  if (callbackTraceDepth <= 0) return;
  if (callbackMixerCalls.length >= MAX_TRACKED_MIXER_CALLS) return;
  const clipName =
    typeof clip?.name === 'string' && clip.name.trim() ? clip.name.trim() : '';
  callbackMixerCalls.push({op, clipName, clip, action});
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
  trackedOrbitControls.length = 0;
  trackedEffectComposers.length = 0;
  callbackTraceDepth = 0;
  callbackRandomUsed = false;
  callbackMixerCalls.length = 0;
  capturedAnimateSource = null;
}
