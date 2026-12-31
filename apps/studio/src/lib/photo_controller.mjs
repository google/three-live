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
 * Shared Photo Mode / Viewfinder / AI-settings modal controller across Web,
 * Android, and iOS. Heavy pixel capture, photoreal/Cycles rendering, and
 * binary photo save/share remain in host code until `S5` (`Aether.blobs`).
 */

import {normalizePhotoOrientation} from './photoreal_prompt.mjs';
import {clearSelection} from './selection.mjs';
import {
  asStr,
  batch,
  callHost,
  isBridgeProjectActive,
  readBool,
  readNum,
  readStr,
  showToast,
  write,
} from './studio_store.mjs';

export function enterPhotoMode() {
  if (!readBool('hasModel', false)) {
    showToast('Open a model before opening Photo mode');
    return;
  }
  batch(() => {
    write('photoMode', true);
    write('photoOpen', false);
    write('layersOpen', false);
    write('sunOpen', false);
    write('frameOpen', false);
    write('frameSaveOpen', false);
    write('frameAutoError', '');
    write('photoError', '');
  });
  void callHost('studio.host.photo', {op: 'enter'}).catch(() => {});
}

export function reframePhoto() {
  batch(() => {
    write('photoRendering', false);
    write('photoBusy', false);
    write('photoOpen', false);
    write('photoError', '');
  });
  void callHost('studio.host.photo', {op: 'reframe'}).catch(() => {});
}

export function exitPhotoMode() {
  const keepSel = readBool('drawerOpen', false) && readStr('activeTab', 'edit') === 'edit';
  batch(() => {
    write('photoMode', false);
    write('photoOpen', false);
    write('photoBusy', false);
    write('photoRendering', false);
    write('photoError', '');
    write('frameOpen', false);
    write('frameSaveOpen', false);
    write('sunOpen', false);
    write('frameAutoBusy', false);
    write('frameAutoError', '');
    write('frameAutoStatus', '');
  });
  if (!keepSel) clearSelection();
  void callHost('studio.host.photo', {op: 'exit', keepSel}).catch(() => {});
}

export async function setPhotoOrientation(rawOrientation) {
  const raw = rawOrientation !== undefined && rawOrientation !== null ? asStr(rawOrientation, '').trim() : '';
  const cur = readStr('photoOrientation', '');
  const open = readBool('photoOpen', false);
  const busy = readBool('photoBusy', false);
  const explicit = raw === 'landscape' || raw === 'portrait' ? normalizePhotoOrientation(raw) : '';
  if (explicit && cur === explicit && open && !busy) return;
  if (open && readBool('hasModel', false)) {
    await callHost('studio.host.photo', {op: 'setOrientation', orientation: raw, recapture: true}).catch(() => {});
    return;
  }
  if (explicit) {
    write('photoOrientation', explicit);
  }
  await callHost('studio.host.photo', {op: 'setOrientation', orientation: raw, recapture: false}).catch(() => {});
}

export function openPhotoAiSettings() {
  batch(() => {
    write('backendModalTab', '');
    write('backendModalNotice', '');
    write('backendModalContext', '');
    write('photoSettingsOpen', true);
    write('backendModalOpen', true);
  });
  void callHost('studio.host.handleBridgeEvent', {type: 'update_backend'}).catch(() => {});
}

export function openAutoFrameAiSettings() {
  const connected = readBool('bridgeConnected', false);
  const bridgeActive = isBridgeProjectActive();
  const tab = connected && bridgeActive ? 'bridge' : 'direct';
  const notice =
    connected && bridgeActive
      ? 'Auto-frame needs a vision backend. Restart your bridge with --frame-cmd, or switch to Direct API to add a key.'
      : connected
        ? 'Auto-frame uses Direct API on local or demo scenes. Add a key below, or reopen your bridge project.'
        : 'Auto-frame needs a vision backend. Add a Direct API key below, or connect a bridge started with --frame-cmd.';
  batch(() => {
    write('photoSettingsOpen', false);
    write('bridgeSetupOpen', false);
    write('backendModalTab', tab);
    write('backendModalNotice', notice);
    write('backendModalContext', 'auto-frame');
    write('backendModalOpen', true);
  });
  void callHost('studio.host.handleBridgeEvent', {type: 'update_backend'}).catch(() => {});
}

export function dismissPhotoError() {
  batch(() => {
    write('photoError', '');
    write('photoErrorSource', '');
  });
  if (readBool('photoOpen', false)) {
    void callHost('studio.host.photo', {
      op: 'syncStage',
      photoWidth: readNum('photoWidth', 0),
      photoHeight: readNum('photoHeight', 0),
    }).catch(() => {});
  }
}
