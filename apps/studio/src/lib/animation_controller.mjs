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
 * Shared pure-ESM glTF animation playback transport controller across Web,
 * Android (Boa), and iOS (Boa). Communicates with `@aether/three-live`'s
 * `threeLive.animation` host function and `onAnimationTick` event.
 */

import {findDetectedPlugin} from './plugin_panels.mjs';
import {dispatchSliderCommit, dispatchSliderInput, isSliderChannelBusy} from './slider_throttle.mjs';
import {
  asBool,
  asNum,
  asStr,
  batch,
  callHost,
  readArray,
  readBool,
  readNum,
  sctx,
  write,
} from './studio_store.mjs';

export const ANIMATION_SPEED_PRESETS = Object.freeze([0.25, 0.5, 1, 2]);

export function formatAnimTimeSec(sec) {
  const safe = Number.isFinite(Number(sec)) ? Math.max(0, Number(sec)) : 0;
  const cs = Math.round(safe * 100);
  const mins = Math.floor(cs / 6000);
  const secs = Math.floor((cs % 6000) / 100);
  const frac = cs % 100;
  const pad2 = (v) => (v < 10 ? '0' + String(v) : String(v));
  return pad2(mins) + ':' + pad2(secs) + '.' + pad2(frac);
}

export function buildAnimationClipRows(rawClips) {
  if (!Array.isArray(rawClips) || rawClips.length === 0) return [];
  const out = [];
  const maxIter = Math.min(rawClips.length, 64);
  for (let i = 0; i < maxIter; i++) {
    const c = rawClips[i];
    if (!c || typeof c !== 'object') continue;
    const idx = Number.isInteger(c.index) ? c.index : i;
    const name = asStr(c.name, '').trim() || 'Animation ' + (idx + 1);
    const dur = Math.max(0, asNum(c.durationSec, 0));
    out.push({
      index: idx,
      name,
      durationSec: dur,
      durationLabel: formatAnimTimeSec(dur),
    });
  }
  return out;
}

function applyAnimationSnapshotToStore(snap) {
  if (!snap || typeof snap !== 'object') return;
  const ready = Boolean(snap.ready);
  const clips = buildAnimationClipRows(snap.clips);
  const activeIndex = ready ? asNum(snap.activeIndex, 0) : -1;
  const activeClip = clips.find((c) => c && c.index === activeIndex) || null;
  const activeName = ready
    ? asStr(snap.activeName, '').trim() || (activeClip ? activeClip.name : '')
    : '';
  const curSec = ready ? Math.max(0, asNum(snap.currentTimeSec, 0)) : 0;
  const durSec = ready ? Math.max(0, asNum(snap.durationSec, 0)) : 0;
  const pct = durSec > 0 ? Math.max(0, Math.min(1000, Math.round((curSec / durSec) * 1000))) : 0;
  const playing = ready && Boolean(snap.playing);
  const speed = asNum(snap.speed, 1) || 1;
  const looping = snap.looping !== false;

  batch(() => {
    write('animationReady', ready);
    write('animationClips', clips);
    write('animationActiveIndex', activeIndex);
    write('animationActiveName', activeName);
    write('animationPlaying', playing);
    write('animationCurrentTimeSec', curSec);
    write('animationDurationSec', durSec);
    write('animationTimeLabel', formatAnimTimeSec(curSec) + ' / ' + formatAnimTimeSec(durSec));
    write('animationProgressPct', pct);
    write('animationSpeed', speed);
    write('animationLooping', looping);
  });
}

export function resetAnimationState(opts) {
  const keepPending = Boolean(opts && opts.keepPending);
  sctx.animationOpGen = (sctx.animationOpGen || 0) + 1;
  if (!keepPending) sctx.pendingAnimationName = '';
  batch(() => {
    write('hasAnimationsPlugin', false);
    write('animationReady', false);
    write('animationClips', []);
    write('animationActiveIndex', -1);
    write('animationActiveName', '');
    write('animationPlaying', false);
    write('animationCurrentTimeSec', 0);
    write('animationDurationSec', 0);
    write('animationTimeLabel', '00:00.00 / 00:00.00');
    write('animationProgressPct', 0);
    write('animationSpeed', 1);
    write('animationLooping', true);
  });
}

export function syncAnimationsOnSceneLoaded(detectedPlugins) {
  const anim = findDetectedPlugin(detectedPlugins, 'animations');
  const pendingName = asStr(sctx.pendingAnimationName, '').trim();
  sctx.pendingAnimationName = '';

  if (!anim) {
    resetAnimationState();
    return null;
  }

  const probeGen = (sctx.animationOpGen = (sctx.animationOpGen || 0) + 1);
  const seedClips = Array.isArray(anim.names)
    ? anim.names.map((n, idx) => ({
        index: idx,
        name: asStr(n, '').trim() || 'Animation ' + (idx + 1),
        durationSec: 0,
        durationLabel: '00:00.00',
      }))
    : [];
  batch(() => {
    write('hasAnimationsPlugin', true);
    if (seedClips.length > 0 && readArray('animationClips').length === 0) {
      write('animationClips', seedClips);
      write('animationActiveIndex', 0);
      write('animationActiveName', seedClips[0].name);
    }
  });

  void callHost('threeLive.animation', {op: 'getState'})
    .then(async (snap) => {
      if (probeGen !== sctx.animationOpGen || !snap || typeof snap !== 'object') return;
      if (snap.ok === false) {
        if (snap.supported === false) write('animationReady', false);
        return;
      }
      applyAnimationSnapshotToStore(snap);
      if (pendingName && snap.ready) {
        const clips = Array.isArray(snap.clips) ? snap.clips : [];
        const lower = pendingName.toLowerCase();
        const byName = clips.find((c) => c && asStr(c.name, '').trim().toLowerCase() === lower);
        let selectArgs = {op: 'selectClip', name: pendingName};
        if (byName && Number.isInteger(byName.index)) {
          selectArgs = {op: 'selectClip', index: byName.index};
        } else if (/^\d+$/.test(pendingName)) {
          const parsedIdx = Number(pendingName);
          if (parsedIdx >= 0 && parsedIdx < clips.length) {
            selectArgs = {op: 'selectClip', index: parsedIdx};
          }
        }
        const res = await callHost('threeLive.animation', selectArgs);
        if (probeGen === sctx.animationOpGen && res && typeof res === 'object' && res.ok !== false) {
          applyAnimationSnapshotToStore(res);
        }
      }
    })
    .catch(() => {});

  return anim;
}

export function onAnimationTick(ev) {
  const e = ev || {};
  const idx = asNum(e.activeIndex, -1);
  if (idx < 0) {
    batch(() => {
      write('animationReady', false);
      write('animationActiveIndex', -1);
      write('animationActiveName', '');
      write('animationPlaying', false);
      write('animationCurrentTimeSec', 0);
      write('animationDurationSec', 0);
      write('animationTimeLabel', '00:00.00 / 00:00.00');
      write('animationProgressPct', 0);
    });
    return;
  }
  const curSec = Math.max(0, asNum(e.currentTimeSec, 0));
  const durSec = Math.max(0, asNum(e.durationSec, 0));
  const pct = durSec > 0 ? Math.max(0, Math.min(1000, Math.round((curSec / durSec) * 1000))) : 0;
  const speed = asNum(e.speed, 1) || 1;
  const looping = e.looping !== false;
  const activeName = asStr(e.activeName, '').trim();

  const scrubbing = isSliderChannelBusy('anim:seek');
  batch(() => {
    write('animationReady', true);
    write('animationActiveIndex', idx);
    if (activeName) write('animationActiveName', activeName);
    write('animationPlaying', asBool(e.playing, false));
    if (!scrubbing) {
      write('animationCurrentTimeSec', curSec);
      write('animationDurationSec', durSec);
      write('animationTimeLabel', formatAnimTimeSec(curSec) + ' / ' + formatAnimTimeSec(durSec));
      write('animationProgressPct', pct);
    }
    write('animationSpeed', speed);
    write('animationLooping', looping);
  });
}

export async function selectAnimationClip(index) {
  const idx = Math.floor(Number(index));
  if (!Number.isInteger(idx) || idx < 0) return;
  const gen = (sctx.animationOpGen = (sctx.animationOpGen || 0) + 1);
  const clips = readArray('animationClips');
  const row = clips.find((c) => c && c.index === idx) || clips[idx] || null;
  if (row) {
    batch(() => {
      write('animationActiveIndex', idx);
      write('animationActiveName', row.name);
      write('animationCurrentTimeSec', 0);
      write('animationDurationSec', row.durationSec);
      write('animationTimeLabel', '00:00.00 / ' + formatAnimTimeSec(row.durationSec));
      write('animationProgressPct', 0);
    });
  }
  try {
    const snap = await callHost('threeLive.animation', {op: 'selectClip', index: idx});
    if (gen !== sctx.animationOpGen) return;
    if (snap && typeof snap === 'object' && snap.ok !== false) applyAnimationSnapshotToStore(snap);
  } catch {
    // Ignore transient host RPC errors.
  }
}

export async function toggleAnimationPlay() {
  const gen = (sctx.animationOpGen = (sctx.animationOpGen || 0) + 1);
  const playing = readBool('animationPlaying', false);
  const op = playing ? 'pause' : 'play';
  write('animationPlaying', !playing);
  try {
    const snap = await callHost('threeLive.animation', {op});
    if (gen !== sctx.animationOpGen) return;
    if (snap && typeof snap === 'object' && snap.ok !== false) applyAnimationSnapshotToStore(snap);
  } catch {
    // Ignore transient errors.
  }
}

export async function restartAnimation() {
  const gen = (sctx.animationOpGen = (sctx.animationOpGen || 0) + 1);
  const durSec = Math.max(0, readNum('animationDurationSec', 0));
  batch(() => {
    write('animationCurrentTimeSec', 0);
    write('animationProgressPct', 0);
    write('animationTimeLabel', '00:00.00 / ' + formatAnimTimeSec(durSec));
  });
  try {
    const snap = await callHost('threeLive.animation', {op: 'seek', timeSec: 0});
    if (gen !== sctx.animationOpGen) return;
    if (snap && typeof snap === 'object' && snap.ok !== false) applyAnimationSnapshotToStore(snap);
  } catch {
    // Ignore transient errors.
  }
}

async function applySeekAnimationPermille(rawPermille) {
  const gen = (sctx.animationOpGen = (sctx.animationOpGen || 0) + 1);
  const p = Math.max(0, Math.min(1000, Number(rawPermille) || 0));
  const durSec = Math.max(0, readNum('animationDurationSec', 0));
  const timeSec = (p / 1000) * durSec;
  batch(() => {
    write('animationProgressPct', p);
    write('animationCurrentTimeSec', timeSec);
    write('animationTimeLabel', formatAnimTimeSec(timeSec) + ' / ' + formatAnimTimeSec(durSec));
  });
  try {
    const snap = await callHost('threeLive.animation', {op: 'seek', timeSec});
    if (gen !== sctx.animationOpGen) return;
    if (snap && typeof snap === 'object' && snap.ok !== false) applyAnimationSnapshotToStore(snap);
  } catch {
    // Ignore transient errors.
  }
}

export async function seekAnimationPermille(rawPermille, isLive) {
  const p = Math.max(0, Math.min(1000, Number(rawPermille) || 0));
  if (isLive) {
    dispatchSliderInput('anim:seek', p, applySeekAnimationPermille, {
      onPreview: (val) => {
        const durSec = Math.max(0, readNum('animationDurationSec', 0));
        batch(() => {
          write('animationProgressPct', val);
          write('animationTimeLabel', formatAnimTimeSec((val / 1000) * durSec) + ' / ' + formatAnimTimeSec(durSec));
        });
      },
    });
    return;
  }
  await dispatchSliderCommit('anim:seek', p, applySeekAnimationPermille);
}

export async function setAnimationSpeed(rawSpeed) {
  const gen = (sctx.animationOpGen = (sctx.animationOpGen || 0) + 1);
  const s = Number(rawSpeed);
  if (!Number.isFinite(s) || s <= 0) return;
  const clamped = Math.max(0.1, Math.min(4.0, s));
  write('animationSpeed', clamped);
  try {
    const snap = await callHost('threeLive.animation', {op: 'setSpeed', speed: clamped});
    if (gen !== sctx.animationOpGen) return;
    if (snap && typeof snap === 'object' && snap.ok !== false) applyAnimationSnapshotToStore(snap);
  } catch {
    // Ignore transient errors.
  }
}

export async function cycleAnimationSpeed() {
  const cur = readNum('animationSpeed', 1);
  let idx = 0;
  for (let i = 0; i < ANIMATION_SPEED_PRESETS.length; i++) {
    if (Math.abs(ANIMATION_SPEED_PRESETS[i] - cur) < 0.01) {
      idx = (i + 1) % ANIMATION_SPEED_PRESETS.length;
      break;
    }
  }
  await setAnimationSpeed(ANIMATION_SPEED_PRESETS[idx]);
}

export async function toggleAnimationLoop() {
  const gen = (sctx.animationOpGen = (sctx.animationOpGen || 0) + 1);
  const next = !readBool('animationLooping', true);
  write('animationLooping', next);
  try {
    const snap = await callHost('threeLive.animation', {op: 'setLoop', looping: next});
    if (gen !== sctx.animationOpGen) return;
    if (snap && typeof snap === 'object' && snap.ok !== false) applyAnimationSnapshotToStore(snap);
  } catch {
    // Ignore transient errors.
  }
}
