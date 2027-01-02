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
 * Shared pure-ESM articulated robotics & `.tlrec` replay controller across
 * Web, Android (Boa), and iOS (Boa). Communicates with `@aether/three-live`'s
 * `threeLive.robotics` host function and `<ThreeLive>` events, keeping all
 * binary recordings in `Aether.blobs` (`blobId`) well below the 256 KiB wire cap.
 */

import {openFilePickerHandles} from './create_queue.mjs';
import {currentUrlEnv} from './navigation.mjs';
import {
  findDetectedPlugin,
  isPluginTabId,
  parseDetectedPlugins,
  resolveContextualDrawerTab,
  shouldAutoFocusDomainTab,
} from './plugin_panels.mjs';
import {resolveRoboticsFallbackViewerConfig} from './viewer_state.mjs';
import {
  asBool,
  asNum,
  asStr,
  batch,
  callHost,
  read,
  readArray,
  readBool,
  readNum,
  readStr,
  releaseBlobSafe,
  sctx,
  showToast,
  write,
} from './studio_store.mjs';
import {isShareableRemoteModelUrl, resolveRecordingParamUrl} from './url_utils.mjs';

export const ROBOTICS_SPEED_PRESETS = Object.freeze([0.25, 0.5, 1, 2, 4]);
const MAX_GAP_SEGMENTS = 64;
const RAD_TO_DEG = 180 / Math.PI;

export function formatJointValue(kind, val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0.0';
  if (kind === 'prismatic') {
    return (n * 1000).toFixed(1) + ' mm';
  }
  return (n * RAD_TO_DEG).toFixed(1) + '°';
}

export function formatReplayTimeNs(ns) {
  const safe = Number.isFinite(Number(ns)) ? Math.max(0, Number(ns)) : 0;
  const cs = Math.round(safe / 1e7);
  const mins = Math.floor(cs / 6000);
  const secs = Math.floor((cs % 6000) / 100);
  const frac = cs % 100;
  const pad2 = (v) => (v < 10 ? '0' + String(v) : String(v));
  return pad2(mins) + ':' + pad2(secs) + '.' + pad2(frac);
}

export function formatPoseVecMeters(pose) {
  const t = pose && Array.isArray(pose.translation) ? pose.translation : null;
  if (!t || t.length < 3) return '';
  const x = Number(t[0]);
  const y = Number(t[1]);
  const z = Number(t[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return '';
  return x.toFixed(3) + ', ' + y.toFixed(3) + ', ' + z.toFixed(3) + ' m';
}

export function formatEePoseState(eePose) {
  if (!eePose || typeof eePose !== 'object') return null;
  const frameId = asStr(eePose.frameId, '').trim();
  if (!frameId) return null;
  const rosLabel = formatPoseVecMeters(eePose.robotSpace);
  const gltfLabel = formatPoseVecMeters(eePose.worldSpace);
  if (!rosLabel && !gltfLabel) return null;
  return {
    frameId,
    robotId: asStr(eePose.robotId, ''),
    rosLabel,
    gltfLabel,
  };
}

export function computeSliderBounds(joint) {
  const kind = asStr(joint && joint.kind, 'revolute');
  const defaultMin = kind === 'prismatic' ? -1.0 : -Math.PI;
  const defaultMax = kind === 'prismatic' ? 1.0 : Math.PI;
  const rawLo = joint && joint.lower !== undefined && joint.lower !== null ? Number(joint.lower) : NaN;
  const rawHi = joint && joint.upper !== undefined && joint.upper !== null ? Number(joint.upper) : NaN;
  let min = Number.isFinite(rawLo) ? rawLo : defaultMin;
  let max = Number.isFinite(rawHi) ? rawHi : defaultMax;
  if (max <= min) {
    min = defaultMin;
    max = defaultMax;
  }
  const step = kind === 'prismatic' ? 0.001 : 0.01;
  return {min, max, step};
}

export function jointValueToPermille(val, min, max) {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return 0;
  const n = Number.isFinite(Number(val)) ? Number(val) : min;
  const clamped = Math.max(min, Math.min(max, n));
  return Math.max(0, Math.min(1000, Math.round(((clamped - min) / span) * 1000)));
}

export function permilleToJointValue(row, rawPermille) {
  if (!row || typeof row !== 'object') return 0;
  const min = Number.isFinite(Number(row.min)) ? Number(row.min) : -Math.PI;
  const max = Number.isFinite(Number(row.max)) && Number(row.max) > min ? Number(row.max) : Math.PI;
  const step = Number.isFinite(Number(row.step)) && Number(row.step) > 0 ? Number(row.step) : 0.01;
  const p = Math.max(0, Math.min(1000, Number(rawPermille) || 0));
  const raw = min + (p / 1000) * (max - min);
  const snapped = Math.round(raw / step) * step;
  return Math.max(min, Math.min(max, Number(snapped.toFixed(6))));
}

export function buildJointUiRows(rawJoints) {
  if (!Array.isArray(rawJoints) || rawJoints.length === 0) return [];
  const multiRobot = new Set(rawJoints.map((j) => asStr(j && j.robotId, '')).filter(Boolean)).size > 1;
  const out = [];
  const maxIter = Math.min(rawJoints.length, 512);
  for (let i = 0; i < maxIter; i++) {
    const j = rawJoints[i];
    if (!j || typeof j !== 'object') continue;
    const id = asStr(j.id, '').trim();
    if (!id) continue;
    const robotId = asStr(j.robotId, '');
    const kind = asStr(j.kind, 'revolute');
    const val = Number.isFinite(Number(j.value)) ? Number(j.value) : 0;
    const bounds = computeSliderBounds(j);
    const ts = asStr(j.trackStatus, '');
    const isGap = ts === 'gap' || ts === 'no_data';
    const isMimic = Boolean(j.mimic && typeof j.mimic === 'object');
    out.push({
      id,
      qualifiedId: robotId ? robotId + '/' + id : id,
      label: multiRobot && robotId ? robotId + ' / ' + id : id,
      robotId,
      linkSemanticId: asStr(j.linkSemanticId, ''),
      kind,
      value: val,
      sliderPermille: jointValueToPermille(val, bounds.min, bounds.max),
      defaultValue: Number.isFinite(Number(j.defaultValue)) ? Number(j.defaultValue) : 0,
      valueLabel: formatJointValue(kind, val),
      min: bounds.min,
      max: bounds.max,
      step: bounds.step,
      isMimic,
      isGap,
      gapLabel: ts === 'no_data' ? 'no data' : isGap ? 'gap' : '',
    });
  }
  return out;
}

export function buildGapSegments(timelineGaps, durationNs) {
  const dur = Number(durationNs);
  if (!Array.isArray(timelineGaps) || timelineGaps.length === 0 || !Number.isFinite(dur) || dur <= 0) {
    return [];
  }
  const out = [];
  const maxIter = Math.min(timelineGaps.length, 512);
  for (let i = 0; i < maxIter && out.length < MAX_GAP_SEGMENTS; i++) {
    const g = timelineGaps[i];
    if (!g || typeof g !== 'object') continue;
    const s = Math.max(0, Math.min(dur, Number(g.startNs) || 0));
    const e = Math.max(s, Math.min(dur, Number(g.endNs) || 0));
    if (e <= s) continue;
    const leftPct = ((s / dur) * 100).toFixed(2) + '%';
    const widthPct = Math.max(0.6, ((e - s) / dur) * 100).toFixed(2) + '%';
    out.push({
      leftPct,
      widthPct,
      kind: g.kind === 'all' ? 'all' : 'partial',
    });
  }
  return out;
}

export function formatGapBadgeLabel(overallStatus, activeGap) {
  const st = asStr(overallStatus, 'valid');
  if (st === 'valid') return '';
  if (st === 'no_data') return 'No data';
  if (Array.isArray(activeGap) && activeGap.length >= 2) {
    const prefix = st === 'partial_gap' ? 'Partial gap ' : 'Data gap ';
    return prefix + formatReplayTimeNs(activeGap[0]) + '–' + formatReplayTimeNs(activeGap[1]);
  }
  return st === 'partial_gap' ? 'Partial gap' : 'Data gap';
}

export function formatSelectedLinkState(raw) {
  if (!raw || typeof raw !== 'object' || !raw.link || typeof raw.link !== 'object') return null;
  const semanticId = asStr(raw.link.semanticId, '').trim();
  if (!semanticId) return null;
  const joint = raw.joint && typeof raw.joint === 'object' ? raw.joint : null;
  const frames = Array.isArray(raw.frames) ? raw.frames : [];
  const frameIds = [];
  for (let i = 0; i < frames.length; i++) {
    const fid = asStr(frames[i] && frames[i].id, '').trim();
    if (fid) frameIds.push(fid);
  }
  return {
    semanticId,
    robotId: asStr(raw.link.robotId, ''),
    jointId: joint ? asStr(joint.id, '') : '',
    jointLabel: joint ? asStr(joint.id, '') + ' (' + formatJointValue(joint.kind, joint.value) + ')' : '',
    framesLabel: frameIds.join(', '),
  };
}

function parseJsonSafe(raw, fallback) {
  if (typeof raw !== 'string') return raw !== undefined ? raw : fallback;
  const s = raw.trim();
  if (!s) return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}

function applyReplayStateToStore(rs) {
  if (!rs || typeof rs !== 'object') {
    write('roboticsHasRecording', false);
    write('roboticsPlaying', false);
    write('roboticsCurrentTimeNs', 0);
    write('roboticsDurationNs', 0);
    write('roboticsTimeLabel', '00:00.00 / 00:00.00');
    write('roboticsProgressPct', 0);
    write('roboticsSpeed', 1);
    write('roboticsLooping', false);
    write('roboticsOverallStatus', 'valid');
    write('roboticsGapLabel', '');
    write('roboticsGapSegments', []);
    write('roboticsTaskInstruction', '');
    return;
  }
  const curNs = Math.max(0, asNum(rs.currentTimeNs, 0));
  const durNs = Math.max(0, asNum(rs.durationNs, 0));
  const pct = durNs > 0 ? Math.max(0, Math.min(1000, Math.round((curNs / durNs) * 1000))) : 0;
  const status = asStr(rs.overallStatus, 'valid');
  const meta = rs.metadata && typeof rs.metadata === 'object' ? rs.metadata : null;
  write('roboticsHasRecording', true);
  write('roboticsPlaying', Boolean(rs.playing));
  write('roboticsCurrentTimeNs', curNs);
  write('roboticsDurationNs', durNs);
  write('roboticsTimeLabel', formatReplayTimeNs(curNs) + ' / ' + formatReplayTimeNs(durNs));
  write('roboticsProgressPct', pct);
  write('roboticsSpeed', asNum(rs.speed, 1) || 1);
  write('roboticsLooping', Boolean(rs.looping));
  write('roboticsOverallStatus', status);
  write('roboticsGapLabel', formatGapBadgeLabel(status, rs.activeGap));
  if (meta) {
    write('roboticsGapSegments', buildGapSegments(meta.timelineGaps, durNs));
    write('roboticsTaskInstruction', asStr(meta.taskInstruction, '').trim());
    if (!readStr('roboticsRecordingSourceLabel', '').trim()) {
      const srcFmt = asStr(meta.sourceFormat, '').trim();
      write('roboticsRecordingSourceLabel', srcFmt ? 'Embedded (' + srcFmt + ')' : 'Embedded recording');
    }
  } else {
    write('roboticsGapSegments', []);
    write('roboticsTaskInstruction', '');
  }
}

function applySnapshotToStore(snap, opts) {
  if (!snap || typeof snap !== 'object') return;
  const preserveEePose = Boolean(opts && opts.preserveEePose);
  const supported = snap.supported !== false;
  const ready = Boolean(snap.ready);
  batch(() => {
    write('roboticsSupported', supported);
    write('roboticsReady', ready);
    if (!ready) {
      write('roboticsRobotIds', []);
      write('roboticsJoints', []);
      write('roboticsFrameCount', 0);
      write('roboticsSelectedLink', null);
      write('roboticsEePose', null);
      applyReplayStateToStore(null);
      return;
    }
    const joints = buildJointUiRows(snap.joints);
    const frames = Array.isArray(snap.frames) ? snap.frames : [];
    const robotIds = Array.isArray(snap.robotIds) ? snap.robotIds.map((r) => asStr(r, '')).filter(Boolean) : [];
    write('roboticsRobotIds', robotIds);
    write('roboticsJoints', joints);
    write('roboticsFrameCount', frames.length);
    if (typeof snap.framesVisible === 'boolean') {
      write('roboticsFramesVisible', snap.framesVisible);
    }
    write('roboticsSelectedLink', formatSelectedLinkState(snap.selectedLink));
    if (!preserveEePose || snap.eePose !== undefined) {
      write('roboticsEePose', formatEePoseState(snap.eePose));
    }
    applyReplayStateToStore(snap.replayState || null);
  });
}

export function clearPendingRoboticsRecording() {
  sctx.pendingRoboticsRecordingUrl = '';
  const staleBlob = sctx.pendingRoboticsRecordingBlobId;
  sctx.pendingRoboticsRecordingBlobId = '';
  sctx.pendingRoboticsRecordingName = '';
  if (staleBlob) void releaseBlobSafe(staleBlob);
}

export function resetRoboticsState(opts) {
  const keepPendingRecording = Boolean(opts && opts.keepPendingRecording);
  sctx.roboticsOpGen = (sctx.roboticsOpGen || 0) + 1;
  sctx.roboticsJointSeq = (sctx.roboticsJointSeq || 0) + 1;
  sctx.roboticsStateProbedGen = -1;
  sctx.activeModelRecordingUrl = '';
  if (!keepPendingRecording) clearPendingRoboticsRecording();

  batch(() => {
    write('roboticsReady', false);
    write('roboticsSupported', true);
    write('roboticsRobotIds', []);
    write('roboticsJoints', []);
    write('roboticsFramesVisible', false);
    write('roboticsFrameCount', 0);
    write('roboticsSelectedLink', null);
    write('roboticsEePose', null);
    write('roboticsRecordingSourceLabel', '');
    write('roboticsRecordingBusy', false);
    write('roboticsRecordingError', '');
    applyReplayStateToStore(null);
  });
}

export function clearDetectedPluginsOnClose() {
  resetRoboticsState();
  batch(() => {
    write('detectedPlugins', []);
    write('hasRoboticsPlugin', false);
    write('contextualTabVisible', false);
    write('contextualTabId', '');
    write('contextualTabLabel', '');
    write('contextualTabIcon', '');
    write('contextualTabMode', 'none');
    if (isPluginTabId(readStr('activeTab', 'edit'))) {
      write('activeTab', 'inspect');
    }
  });
}

function drainPendingRecordingIfReady() {
  const pendingBlobId = asStr(sctx.pendingRoboticsRecordingBlobId, '').trim();
  if (pendingBlobId) {
    const label = asStr(sctx.pendingRoboticsRecordingName, 'recording.tlrec');
    sctx.pendingRoboticsRecordingBlobId = '';
    sctx.pendingRoboticsRecordingName = '';
    sctx.pendingRoboticsRecordingUrl = '';
    void loadRobotRecordingBlob(pendingBlobId, label, {silentErrorToast: false});
    return true;
  }
  const pendingUrl = asStr(sctx.pendingRoboticsRecordingUrl, '').trim();
  if (!pendingUrl) return false;
  sctx.pendingRoboticsRecordingUrl = '';
  sctx.pendingRoboticsRecordingName = '';
  void loadRobotRecordingUrl(pendingUrl, {silentErrorToast: false});
  return true;
}

/**
 * Parses `onSceneLoaded.detectedPluginsJson`, syncs the generalized contextual
 * drawer tab slot, applies crisp default lighting for unlit robotics GLBs when
 * not overridden, probes native support, and clears robotics state on non-robotics scenes.
 */
export function syncDetectedPluginsOnSceneLoaded(rawDetectedPluginsJson, glbCfg) {
  const detected = parseDetectedPlugins(rawDetectedPluginsJson);
  const tab = resolveContextualDrawerTab(detected);
  const rob = findDetectedPlugin(detected, 'robotics');
  if (rob && !sctx.userTouchedView) {
    sctx.lastViewerConfig = resolveRoboticsFallbackViewerConfig(
      sctx.lastViewerConfig,
      sctx.activeExplicitConfig,
      glbCfg,
    );
  }
  batch(() => {
    write('detectedPlugins', detected);
    write('hasRoboticsPlugin', Boolean(rob));
    write('contextualTabVisible', tab.visible);
    write('contextualTabId', tab.tabId);
    write('contextualTabLabel', tab.label);
    write('contextualTabIcon', tab.icon);
    write('contextualTabMode', tab.mode);
    if (tab.visible) {
      if (
        shouldAutoFocusDomainTab({
          contextualTabVisible: true,
          isEditing: readBool('isEditing', false),
          preserveView: false,
        })
      ) {
        write('activeTab', tab.tabId);
        if (readStr('xrDevice', '') === 'desktop') {
          write('drawerOpen', true);
        }
      }
    } else if (isPluginTabId(readStr('activeTab', 'edit'))) {
      write('activeTab', 'inspect');
    }
  });
  if (!rob) {
    resetRoboticsState();
  } else {
    // Proactively probe `threeLive.robotics` so unlinked native builds
    // (`supported: false`) immediately surface the amber fallback notice
    // instead of spinning on "Initializing...", and ready bridges sync EE pose.
    const probeGen = sctx.roboticsOpGen;
    sctx.roboticsStateProbedGen = probeGen;
    void callHost('threeLive.robotics', {op: 'getState'})
      .then((snap) => {
        if (probeGen !== sctx.roboticsOpGen || !snap || typeof snap !== 'object') return;
        if (snap.supported === false) {
          clearPendingRoboticsRecording();
          applySnapshotToStore(snap);
        } else if (snap.ready) {
          applySnapshotToStore(snap);
          drainPendingRecordingIfReady();
        }
      })
      .catch(() => {});
  }
  return {detected, tab, robotics: rob};
}

export function onRoboticsState(ev) {
  const e = ev || {};
  const ready = asBool(e.ready, false);
  const robotIds = parseJsonSafe(e.robotIdsJson, []);
  const joints = parseJsonSafe(e.jointsJson, []);
  const frames = parseJsonSafe(e.framesJson, []);
  const selectedLink = parseJsonSafe(e.selectedLinkJson, null);
  const replayState = parseJsonSafe(e.replayStateJson, null);

  applySnapshotToStore(
    {
      supported: ready ? true : readBool('roboticsSupported', true),
      ready,
      robotIds: Array.isArray(robotIds) ? robotIds : [],
      joints: Array.isArray(joints) ? joints : [],
      frames: Array.isArray(frames) ? frames : [],
      selectedLink,
      replayState,
    },
    {preserveEePose: true},
  );

  if (ready) {
    if (drainPendingRecordingIfReady()) return;
    // Fetch initial EE pose & frame visibility once per scene/op generation
    // (avoiding an extra getState RPC on every slider drag or link click).
    const probeGen = sctx.roboticsOpGen;
    if (!read('roboticsEePose', null) && sctx.roboticsStateProbedGen !== probeGen) {
      sctx.roboticsStateProbedGen = probeGen;
      void callHost('threeLive.robotics', {op: 'getState'})
        .then((snap) => {
          if (probeGen !== sctx.roboticsOpGen || !snap || typeof snap !== 'object') return;
          applySnapshotToStore(snap);
        })
        .catch(() => {});
    }
  }
}

export function onRoboticsReplayTick(ev) {
  const e = ev || {};
  const curNs = Math.max(0, asNum(e.currentTimeNs, 0));
  const durNs = Math.max(0, asNum(e.durationNs, 0));
  const pct = durNs > 0 ? Math.max(0, Math.min(1000, Math.round((curNs / durNs) * 1000))) : 0;
  const status = asStr(e.overallStatus, 'valid');
  const activeGap = parseJsonSafe(e.activeGapJson, null);
  const eePose = formatEePoseState(parseJsonSafe(e.eePoseJson, null));

  batch(() => {
    write('roboticsHasRecording', true);
    write('roboticsPlaying', asBool(e.playing, false));
    write('roboticsCurrentTimeNs', curNs);
    write('roboticsDurationNs', durNs);
    write('roboticsTimeLabel', formatReplayTimeNs(curNs) + ' / ' + formatReplayTimeNs(durNs));
    write('roboticsProgressPct', pct);
    write('roboticsSpeed', asNum(e.speed, 1) || 1);
    write('roboticsLooping', asBool(e.looping, false));
    write('roboticsOverallStatus', status);
    write('roboticsGapLabel', formatGapBadgeLabel(status, activeGap));
    if (eePose) write('roboticsEePose', eePose);
  });
}

export async function setRobotJoint(jointId, rawValue) {
  const id = asStr(jointId, '').trim();
  const value = Number(rawValue);
  if (!id || !Number.isFinite(value)) return;
  const gen = sctx.roboticsOpGen;
  const seq = ++sctx.roboticsJointSeq;
  // Optimistic slider label & thumb update so dragging feels instantaneous.
  const prev = readArray('roboticsJoints');
  if (prev.length > 0) {
    const next = prev.map((row) =>
      row && (row.qualifiedId === id || row.id === id)
        ? {
            ...row,
            value,
            sliderPermille: jointValueToPermille(value, row.min, row.max),
            valueLabel: formatJointValue(row.kind, value),
          }
        : row,
    );
    write('roboticsJoints', next);
  }
  try {
    const snap = await callHost('threeLive.robotics', {op: 'setJoint', id, value});
    if (gen !== sctx.roboticsOpGen || seq !== sctx.roboticsJointSeq) return;
    if (snap && typeof snap === 'object') applySnapshotToStore(snap);
  } catch {
    // Ignore transient RPC failures during fast slider drags.
  }
}

export async function setRobotJointPermille(jointId, rawPermille) {
  const id = asStr(jointId, '').trim();
  if (!id) return;
  const rows = readArray('roboticsJoints');
  const row = rows.find((r) => r && (r.qualifiedId === id || r.id === id));
  if (!row || row.isMimic) return;
  const val = permilleToJointValue(row, rawPermille);
  await setRobotJoint(row.qualifiedId || id, val);
}

export async function resetRobotPose() {
  const gen = sctx.roboticsOpGen;
  sctx.roboticsJointSeq += 1;
  try {
    const snap = await callHost('threeLive.robotics', {op: 'resetPose'});
    if (gen !== sctx.roboticsOpGen) return;
    if (snap && typeof snap === 'object') applySnapshotToStore(snap);
  } catch (err) {
    showToast('Reset pose failed: ' + asStr(err && err.message, String(err)));
  }
}

export async function toggleRobotFrames() {
  const gen = sctx.roboticsOpGen;
  const next = !readBool('roboticsFramesVisible', false);
  write('roboticsFramesVisible', next);
  try {
    const snap = await callHost('threeLive.robotics', {op: 'setFramesVisible', visible: next});
    if (gen !== sctx.roboticsOpGen) return;
    if (snap && typeof snap === 'object') applySnapshotToStore(snap);
  } catch {
    // Keep UI synchronized on failure.
  }
}

export async function selectRobotLinkForNode(nodeIndex) {
  if (!readBool('roboticsReady', false)) return;
  const gen = sctx.roboticsOpGen;
  const ni = typeof nodeIndex === 'number' && Number.isInteger(nodeIndex) ? nodeIndex : -1;
  try {
    const snap = await callHost('threeLive.robotics', {op: 'selectLinkForNode', nodeIndex: ni});
    if (gen !== sctx.roboticsOpGen) return;
    if (snap && typeof snap === 'object') applySnapshotToStore(snap);
  } catch {
    // Ignore picking errors on non-link meshes.
  }
}

export async function loadRobotRecordingBlob(blobId, label, opts) {
  const o = opts || {};
  const id = asStr(blobId, '').trim();
  if (!id) return false;
  const gen = ++sctx.roboticsOpGen;
  batch(() => {
    write('roboticsRecordingBusy', true);
    write('roboticsRecordingError', '');
  });
  try {
    const snap = await callHost('threeLive.robotics', {op: 'loadRecording', blobId: id});
    if (gen !== sctx.roboticsOpGen) return false;
    if (!snap || typeof snap !== 'object' || snap.ok === false) {
      throw new Error(asStr(snap && snap.error, 'Failed to load recording'));
    }
    sctx.activeModelRecordingUrl = '';
    write('roboticsRecordingSourceLabel', asStr(label, 'recording.tlrec'));
    applySnapshotToStore(snap);
    return true;
  } catch (err) {
    if (gen !== sctx.roboticsOpGen) return false;
    const msg = asStr(err && err.message, String(err));
    write('roboticsRecordingError', msg);
    if (!o.silentErrorToast) showToast('Recording load failed: ' + msg);
    return false;
  } finally {
    void releaseBlobSafe(id);
    if (gen === sctx.roboticsOpGen) write('roboticsRecordingBusy', false);
  }
}

export async function loadRobotRecordingUrl(rawUrl, opts) {
  const o = opts || {};
  let resolved;
  try {
    resolved = resolveRecordingParamUrl(rawUrl, currentUrlEnv());
  } catch (err) {
    const msg = asStr(err && err.message, 'Invalid recording URL');
    write('roboticsRecordingError', msg);
    if (!o.silentErrorToast) showToast(msg);
    return false;
  }
  const gen = ++sctx.roboticsOpGen;
  batch(() => {
    write('roboticsRecordingBusy', true);
    write('roboticsRecordingError', '');
  });
  try {
    const snap = await callHost('threeLive.robotics', {op: 'loadRecording', url: resolved.url});
    if (gen !== sctx.roboticsOpGen) return false;
    if (!snap || typeof snap !== 'object' || snap.ok === false) {
      throw new Error(asStr(snap && snap.error, 'Failed to load recording'));
    }
    sctx.activeModelRecordingUrl = isShareableRemoteModelUrl(resolved.url) ? resolved.url : '';
    write('roboticsRecordingSourceLabel', resolved.name || 'Recording');
    applySnapshotToStore(snap);
    return true;
  } catch (err) {
    if (gen !== sctx.roboticsOpGen) return false;
    const msg = asStr(err && err.message, String(err));
    write('roboticsRecordingError', msg);
    if (!o.silentErrorToast) showToast('Recording load failed: ' + msg);
    return false;
  } finally {
    if (gen === sctx.roboticsOpGen) write('roboticsRecordingBusy', false);
  }
}

export async function pickRobotRecordingFile() {
  if (sctx.roboticsPickerOpen || readBool('roboticsRecordingBusy', false)) return false;
  sctx.roboticsPickerOpen = true;
  const startGen = sctx.roboticsOpGen;
  const isAndroid = sctx.platform === 'android';
  const mimeTypes = isAndroid
    ? ['*/*', 'application/octet-stream']
    : ['.tlrec', 'application/octet-stream'];
  let handles;
  try {
    handles = await openFilePickerHandles(mimeTypes, false);
  } catch (err) {
    showToast('File picker error: ' + asStr(err && err.message, String(err)));
    return false;
  } finally {
    sctx.roboticsPickerOpen = false;
  }
  if (!Array.isArray(handles) || handles.length === 0) return false;
  // Release any extra handles unconditionally before validating handles[0].
  for (let i = 1; i < handles.length; i++) {
    if (handles[i] && handles[i].blobId) void releaseBlobSafe(handles[i].blobId);
  }
  const picked = handles[0];
  const blobId = asStr(picked && picked.blobId, '').trim();
  if (startGen !== sctx.roboticsOpGen || !readBool('roboticsReady', false)) {
    if (blobId) void releaseBlobSafe(blobId);
    return false;
  }
  if (!blobId) {
    write('roboticsRecordingError', 'Picked recording did not provide a blob handle');
    return false;
  }
  return await loadRobotRecordingBlob(blobId, asStr(picked.name, 'recording.tlrec'), {
    silentErrorToast: false,
  });
}

export async function unloadRobotRecording() {
  const gen = ++sctx.roboticsOpGen;
  sctx.activeModelRecordingUrl = '';
  try {
    const snap = await callHost('threeLive.robotics', {op: 'unloadRecording'});
    if (gen !== sctx.roboticsOpGen) return;
    batch(() => {
      write('roboticsRecordingSourceLabel', '');
      write('roboticsRecordingError', '');
    });
    if (snap && typeof snap === 'object') applySnapshotToStore(snap);
  } catch (err) {
    showToast('Unload failed: ' + asStr(err && err.message, String(err)));
  }
}

export async function toggleRobotReplayPlay() {
  const playing = readBool('roboticsPlaying', false);
  const op = playing ? 'pause' : 'play';
  write('roboticsPlaying', !playing);
  try {
    const snap = await callHost('threeLive.robotics', {op});
    if (snap && typeof snap === 'object') applySnapshotToStore(snap);
  } catch {
    // Ignore transient errors.
  }
}

export async function seekRobotReplayPermille(rawPermille) {
  const p = Math.max(0, Math.min(1000, Number(rawPermille) || 0));
  const durNs = Math.max(0, readNum('roboticsDurationNs', 0));
  const timeNs = Math.round((p / 1000) * durNs);
  batch(() => {
    write('roboticsProgressPct', p);
    write('roboticsCurrentTimeNs', timeNs);
    write('roboticsTimeLabel', formatReplayTimeNs(timeNs) + ' / ' + formatReplayTimeNs(durNs));
  });
  try {
    const snap = await callHost('threeLive.robotics', {op: 'seek', timeNs});
    if (snap && typeof snap === 'object') applySnapshotToStore(snap);
  } catch {
    // Ignore transient errors.
  }
}

export async function cycleRobotReplaySpeed() {
  const cur = readNum('roboticsSpeed', 1);
  let idx = 0;
  for (let i = 0; i < ROBOTICS_SPEED_PRESETS.length; i++) {
    if (Math.abs(ROBOTICS_SPEED_PRESETS[i] - cur) < 0.01) {
      idx = (i + 1) % ROBOTICS_SPEED_PRESETS.length;
      break;
    }
  }
  const next = ROBOTICS_SPEED_PRESETS[idx];
  write('roboticsSpeed', next);
  try {
    const snap = await callHost('threeLive.robotics', {op: 'setSpeed', speed: next});
    if (snap && typeof snap === 'object') applySnapshotToStore(snap);
  } catch {
    // Ignore transient errors.
  }
}

export async function toggleRobotReplayLoop() {
  const next = !readBool('roboticsLooping', false);
  write('roboticsLooping', next);
  try {
    const snap = await callHost('threeLive.robotics', {op: 'setLoop', loop: next});
    if (snap && typeof snap === 'object') applySnapshotToStore(snap);
  } catch {
    // Ignore transient errors.
  }
}
