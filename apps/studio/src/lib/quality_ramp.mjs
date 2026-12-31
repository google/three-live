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
 * Platform-agnostic, frame-time-gated progressive heavy-effect ramp-in for
 * Studio's Web viewport. Keeps Stage 0 light so the loading curtain can reveal
 * immediately, then promotes shadows, AO, bloom/contact shadows, and full local
 * light counts only while settled frame times stay within budget.
 */

export const STAGE0_MAX_LOCAL_LIGHTS = 16;
export const RAMP_BASE_SHADOW_MAP_SIZE = 1024;
export const RAMP_MID_SHADOW_MAP_SIZE = 2048;
export const RAMP_BUDGET_MS = 28;
export const RAMP_WARMUP_FRAMES = 3;
export const RAMP_IDLE_RESUME_MS = 250;
export const RAMP_GOOD_FRAMES_REQUIRED = 2;
export const RAMP_BAD_FRAMES_REQUIRED = 2;

const SHADOW_KEYS = ['shadowMaps', 'shadowIntensity', 'shadowSoftness', 'shadowMapSize'];
const AO_KEYS = [
  'ambientOcclusion',
  'ambientOcclusionIntensity',
  'ambientOcclusionRadius',
  'ambientOcclusionQuality',
];
const POST_KEYS = [
  'bloom',
  'bloomThreshold',
  'bloomRadius',
  'screenSpaceContactShadows',
  'screenSpaceContactShadowDistance',
  'screenSpaceContactShadowIntensity',
];

function asLower(val) {
  return typeof val === 'string' ? val.trim().toLowerCase() : '';
}

function shadowsEnabled(cfg) {
  if (!cfg || typeof cfg !== 'object') return true;
  if (asLower(cfg.shadowMaps) === 'off') return false;
  const si = cfg.shadowIntensity;
  if (si === 0 || si === '0') return false;
  return true;
}

function hasAo(cfg) {
  if (!cfg || typeof cfg !== 'object') return false;
  const mode = asLower(cfg.ambientOcclusion);
  return mode === 'gtao' || mode === 'bake' || mode === 'auto';
}

function aoQuality(cfg) {
  const q = asLower(cfg && cfg.ambientOcclusionQuality);
  return q === 'low' || q === 'medium' || q === 'high' ? q : 'auto';
}

function requestedShadowSize(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  const n = Number(cfg.shadowMapSize);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function requestedLocalLights(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  const raw = cfg.maxActiveLocalLights;
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function makeStageViewer(cfg, {includeShadows, shadowMapSize, includeAo, aoQualityOverride, includePost, capLights}) {
  const base = cfg && typeof cfg === 'object' ? {...cfg} : {};
  if (!includeShadows) {
    for (const k of SHADOW_KEYS) delete base[k];
  } else if (shadowMapSize !== undefined) {
    if (shadowMapSize === null) delete base.shadowMapSize;
    else base.shadowMapSize = shadowMapSize;
  }
  if (!includeAo) {
    for (const k of AO_KEYS) delete base[k];
  } else if (aoQualityOverride) {
    base.ambientOcclusionQuality = aoQualityOverride;
  }
  if (!includePost) {
    for (const k of POST_KEYS) delete base[k];
  }
  if (capLights) {
    const reqL = requestedLocalLights(cfg);
    if (reqL !== null && reqL > STAGE0_MAX_LOCAL_LIGHTS) {
      base.maxActiveLocalLights = STAGE0_MAX_LOCAL_LIGHTS;
    }
  }
  if ((!cfg || typeof cfg !== 'object') && Object.keys(base).length === 0) return null;
  return base;
}

function stepKey(step) {
  const v = step.viewer && typeof step.viewer === 'object' ? step.viewer : null;
  return JSON.stringify([
    Boolean(step.includeHeavy),
    v ? v.shadowMaps ?? null : null,
    v ? v.shadowIntensity ?? null : null,
    v ? v.shadowSoftness ?? null : null,
    v ? v.shadowMapSize ?? null : null,
    v ? v.ambientOcclusion ?? null : null,
    v ? v.ambientOcclusionIntensity ?? null : null,
    v ? v.ambientOcclusionRadius ?? null : null,
    v ? v.ambientOcclusionQuality ?? null : null,
    v ? v.bloom ?? null : null,
    v ? v.bloomThreshold ?? null : null,
    v ? v.bloomRadius ?? null : null,
    v ? v.screenSpaceContactShadows ?? null : null,
    v ? v.screenSpaceContactShadowDistance ?? null : null,
    v ? v.screenSpaceContactShadowIntensity ?? null : null,
    v ? v.maxActiveLocalLights ?? null : null,
  ]);
}

function pushUnique(steps, step) {
  if (steps.length === 0 || stepKey(steps[steps.length - 1]) !== stepKey(step)) {
    steps.push(step);
  }
}

/**
 * Builds the deduplicated sequence of staged viewer configs for `viewer`.
 */
export function buildQualityRampSteps(viewer) {
  const cfg = viewer && typeof viewer === 'object' ? viewer : null;
  const steps = [];
  const wantShadows = shadowsEnabled(cfg);
  const reqSize = requestedShadowSize(cfg);
  const wantAo = hasAo(cfg);
  const reqAoQ = aoQuality(cfg);
  const baseSize = wantShadows
    ? reqSize !== null
      ? Math.min(reqSize, RAMP_BASE_SHADOW_MAP_SIZE)
      : RAMP_BASE_SHADOW_MAP_SIZE
    : undefined;

  // Stage 0: base geometry, IBL, sky, cached <= 1024 shadows (unless explicitly
  // disabled via shadowMaps: "off" or shadowIntensity: 0), and capped local lights.
  // Keeping shadows enabled in Stage 0 avoids flipping WebGPU's shadowMap.enabled
  // cache key from 0 -> 1 (which forces a full pipeline rebuild of all materials)
  // and ensures slow GPUs never get stuck in a shadowless scene.
  pushUnique(steps, {
    id: 'base',
    stage: 0,
    includeHeavy: true,
    viewer: makeStageViewer(cfg, {
      includeShadows: true,
      shadowMapSize: baseSize,
      includeAo: false,
      includePost: false,
      capLights: true,
    }),
  });

  // Stage 1: step shadows up toward 2048 (or runtime default if unspecified) and enable AO at low.
  if (wantShadows || wantAo) {
    const midSize = wantShadows
      ? reqSize !== null
        ? Math.min(reqSize, RAMP_MID_SHADOW_MAP_SIZE)
        : null
      : undefined;
    const lowAoQ = wantAo && reqAoQ !== 'low' ? 'low' : undefined;
    pushUnique(steps, {
      id: 'shadows-mid-ao-low',
      stage: 1,
      includeHeavy: true,
      viewer: makeStageViewer(cfg, {
        includeShadows: true,
        shadowMapSize: midSize,
        includeAo: wantAo,
        aoQualityOverride: lowAoQ,
        includePost: false,
        capLights: true,
      }),
    });

    // Stage 2: requested shadow resolution (e.g. 4096) and requested AO quality.
    pushUnique(steps, {
      id: 'shadows-full-ao-full',
      stage: 2,
      includeHeavy: true,
      viewer: makeStageViewer(cfg, {
        includeShadows: true,
        shadowMapSize: wantShadows ? reqSize : undefined,
        includeAo: wantAo,
        includePost: false,
        capLights: true,
      }),
    });
  }

  // Stage 3: bloom, screen-space contact shadows, and full requested local lights.
  pushUnique(steps, {
    id: 'post-and-lights',
    stage: 3,
    includeHeavy: true,
    viewer: cfg,
  });

  return steps;
}

/**
 * Stable signature for the ramped quality stages of `viewer`.
 */
export function qualityRampSignature(viewer) {
  return JSON.stringify(buildQualityRampSteps(viewer).map(stepKey));
}

/**
 * Creates a reusable progressive ramp controller for a single viewport.
 */
export function createQualityRampController(opts) {
  const o = opts || {};
  const applyStage = o.applyStage;
  const onReveal = o.onReveal || (() => {});
  const requestRender = o.requestRender || (() => {});
  const getPerfStats = o.getPerfStats || (() => null);
  const shouldCancel = o.shouldCancel || (() => false);
  const isPaused = o.isPaused || (() => false);
  const onStateChange = o.onStateChange || null;
  const hasCustomRaf = Object.prototype.hasOwnProperty.call(o, 'raf');
  const raf = hasCustomRaf
    ? o.raf
    : typeof globalThis.requestAnimationFrame === 'function'
      ? globalThis.requestAnimationFrame.bind(globalThis)
      : null;
  const caf =
    o.caf ||
    (typeof globalThis.cancelAnimationFrame === 'function'
      ? globalThis.cancelAnimationFrame.bind(globalThis)
      : () => {});
  const setTimer = o.setTimeout || globalThis.setTimeout.bind(globalThis);
  const clearTimer = o.clearTimeout || globalThis.clearTimeout.bind(globalThis);
  const now =
    o.now ||
    (() =>
      typeof globalThis.performance !== 'undefined' && typeof globalThis.performance.now === 'function'
        ? globalThis.performance.now()
        : Date.now());
  const budgetMs = Number.isFinite(o.budgetMs) ? o.budgetMs : RAMP_BUDGET_MS;
  const warmupFrames = Number.isFinite(o.warmupFrames) ? Math.max(0, Math.round(o.warmupFrames)) : RAMP_WARMUP_FRAMES;
  const idleResumeMs = Number.isFinite(o.idleResumeMs) ? o.idleResumeMs : RAMP_IDLE_RESUME_MS;
  const goodFramesRequired = Number.isFinite(o.goodFramesRequired)
    ? o.goodFramesRequired
    : RAMP_GOOD_FRAMES_REQUIRED;
  const badFramesRequired = Number.isFinite(o.badFramesRequired)
    ? o.badFramesRequired
    : RAMP_BAD_FRAMES_REQUIRED;

  let token = 0;
  let rafId = null;
  let timerId = null;
  let steps = [];
  let signature = '';
  let started = false;
  let activeIndex = -1;
  let halted = false;
  let revealed = false;
  let revealPending = false;
  let interactUntil = 0;

  const clearScheduled = () => {
    if (rafId !== null) {
      caf(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  };

  const emit = (status, lastFrameMs = 0, rolledBack = false) => {
    if (onStateChange) {
      onStateChange({status, activeIndex, steps, lastFrameMs, halted, rolledBack, revealed});
    }
  };

  const fireReveal = () => {
    if (revealed) return;
    revealed = true;
    revealPending = false;
    onReveal();
  };

  const cancel = () => {
    token += 1;
    clearScheduled();
    steps = [];
    signature = '';
    started = false;
    activeIndex = -1;
    halted = false;
    revealed = false;
    revealPending = false;
  };

  const notifyInteraction = () => {
    interactUntil = now() + idleResumeMs;
  };

  const scheduleRevealOnly = (myToken) => {
    if (typeof raf !== 'function') {
      fireReveal();
      return;
    }
    rafId = raf(() => {
      rafId = null;
      if (myToken !== token) return;
      rafId = raf(() => {
        rafId = null;
        if (myToken !== token) return;
        fireReveal();
      });
    });
  };

  const measureStage = (myToken, needsReveal) => {
    if (myToken !== token) return;
    if (shouldCancel()) {
      clearScheduled();
      if (needsReveal) scheduleRevealOnly(myToken);
      emit('cancelled');
      return;
    }
    let warmupLeft = warmupFrames;
    let framesSeen = 0;
    let good = 0;
    let bad = 0;
    let lastTs = 0;

    const scheduleNext = () => {
      if (myToken !== token) return;
      const waitMs = interactUntil - now();
      if (waitMs > 0 && !(needsReveal && !revealed)) {
        lastTs = 0;
        good = 0;
        timerId = setTimer(() => {
          timerId = null;
          if (myToken !== token) return;
          scheduleNext();
        }, waitMs);
        return;
      }
      requestRender();
      rafId = raf(onFrame);
    };

    const failStage = (frameMs) => {
      let rolledBack = false;
      if (activeIndex > 0) {
        activeIndex -= 1;
        applyStage(steps[activeIndex]);
        rolledBack = true;
      }
      halted = true;
      clearScheduled();
      emit('halted', frameMs, rolledBack);
    };

    const onFrame = (ts) => {
      rafId = null;
      if (myToken !== token) return;
      const cur = typeof ts === 'number' && Number.isFinite(ts) ? ts : now();
      if (shouldCancel()) {
        if (needsReveal && !revealed) fireReveal();
        emit('cancelled');
        return;
      }
      framesSeen += 1;
      // Reveal the loading curtain on Stage 0's 2nd rAF even while warmup continues.
      if (needsReveal && !revealed && framesSeen >= 2) {
        fireReveal();
      }
      if (activeIndex + 1 >= steps.length && activeIndex === 0) {
        if (!needsReveal || revealed) {
          emit('completed', 0, false);
          return;
        }
        scheduleNext();
        return;
      }
      if (warmupLeft > 0) {
        warmupLeft -= 1;
        lastTs = cur;
        scheduleNext();
        return;
      }
      if (isPaused() || now() < interactUntil) {
        lastTs = 0;
        good = 0;
        bad = 0;
        if (isPaused()) {
          timerId = setTimer(() => {
            timerId = null;
            if (myToken !== token) return;
            scheduleNext();
          }, idleResumeMs);
        } else {
          scheduleNext();
        }
        return;
      }
      if (lastTs <= 0) {
        lastTs = cur;
        scheduleNext();
        return;
      }
      const dt = Math.max(0, cur - lastTs);
      lastTs = cur;
      const stats = getPerfStats();
      const submitMs = stats && typeof stats.renderSubmitMs === 'number' && Number.isFinite(stats.renderSubmitMs)
        ? stats.renderSubmitMs
        : 0;
      const frameMs = Math.max(dt, submitMs);

      if (frameMs <= budgetMs) {
        good += 1;
        bad = 0;
        if (good >= goodFramesRequired) {
          if (activeIndex + 1 < steps.length) {
            activeIndex += 1;
            applyStage(steps[activeIndex]);
            emit('promoted', frameMs, false);
            measureStage(myToken, false);
          } else {
            emit('completed', frameMs, false);
          }
          return;
        }
      } else {
        bad += 1;
        good = 0;
        if (bad >= badFramesRequired) {
          failStage(frameMs);
          return;
        }
      }
      scheduleNext();
    };

    requestRender();
    rafId = raf(onFrame);
  };

  const start = (viewer, startOpts) => {
    const so = startOpts || {};
    const reveal = Boolean(so.reveal);
    const preserveProgress = Boolean(so.preserveProgress);
    const nextSteps = buildQualityRampSteps(viewer);
    const nextSig = qualityRampSignature(viewer);

    if (preserveProgress && started && nextSig === signature) {
      steps = nextSteps;
      if (!shouldCancel() && activeIndex >= 0 && steps[activeIndex]) {
        applyStage(steps[activeIndex]);
      }
      if (reveal && !revealed) {
        revealPending = true;
        fireReveal();
      }
      return;
    }

    if (preserveProgress && started && halted) {
      // Keep the previously halted cap so an async sceneLoaded commit does not
      // re-enable a stage that already exceeded the frame-time budget, while
      // re-syncing the halted stage to restore any StateStore drift.
      let keepIdx = 0;
      while (
        keepIdx < activeIndex &&
        keepIdx + 1 < nextSteps.length &&
        keepIdx + 1 < steps.length &&
        stepKey(nextSteps[keepIdx + 1]) === stepKey(steps[keepIdx + 1])
      ) {
        keepIdx += 1;
      }
      steps = nextSteps;
      signature = nextSig;
      activeIndex = keepIdx;
      if (!shouldCancel() && steps[activeIndex]) {
        applyStage(steps[activeIndex]);
      }
      if (reveal && !revealed) fireReveal();
      return;
    }

    let startIndex = 0;
    if (preserveProgress && started && activeIndex >= 0) {
      let match = 0;
      while (
        match < activeIndex &&
        match + 1 < nextSteps.length &&
        match + 1 < steps.length &&
        stepKey(nextSteps[match + 1]) === stepKey(steps[match + 1])
      ) {
        match += 1;
      }
      startIndex = match;
    }

    token += 1;
    const myToken = token;
    clearScheduled();
    steps = nextSteps;
    signature = nextSig;
    started = true;
    halted = false;
    if (!preserveProgress) {
      revealed = false;
      revealPending = reveal;
    } else if (reveal) {
      revealPending = true;
    }

    if (typeof raf !== 'function') {
      const finalIdx = steps.length - 1;
      activeIndex = finalIdx;
      applyStage(steps[finalIdx]);
      if (revealPending) fireReveal();
      emit('completed', 0, false);
      return;
    }

    if (shouldCancel()) {
      if (revealPending) scheduleRevealOnly(myToken);
      emit('cancelled');
      return;
    }

    activeIndex = startIndex;
    applyStage(steps[startIndex]);
    emit('started', 0, false);
    const needsReveal = Boolean(revealPending && !revealed);
    measureStage(myToken, needsReveal);
  };

  return {
    start,
    cancel,
    notifyInteraction,
    getState: () => ({started, activeIndex, steps, signature, halted, revealed}),
  };
}
