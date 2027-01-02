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
 * Shared constants, bridge setup command builders, and small provider/date
 * normalizers used across Web, Android, and iOS.
 */

import {batch, readStr, sctx, write} from './studio_store.mjs';
import {normalizeBaseUrl} from './url_utils.mjs';

export const DEFAULT_TIME_OF_DAY = 12.0;
export const DEFAULT_VIEW_EXPOSURE = 1.0;
export const DEFAULT_VIEW_TONE_MAPPING = 'neutral';
export const DEFAULT_SHADOW_INTENSITY = 0.82;
export const MAX_NAV_SESSION_ENTRIES = 6;
export const MAX_SELECTED_MESHES = 50;

export const DEMO_VIEWER_CONFIG = Object.freeze({
  exposure: 1.15,
  toneMapping: 'aces',
  bloom: 0,
  shadowIntensity: DEFAULT_SHADOW_INTENSITY,
});

export const ROBOTICS_DEFAULT_VIEWER_CONFIG = Object.freeze({
  environmentImage: 'legacy',
  toneMapping: 'aces',
  exposure: 0.92,
  shadowMaps: 'pcf',
  shadowMapSize: 2048,
  ambientOcclusion: 'gtao',
  ambientOcclusionIntensity: 1.25,
  ambientOcclusionRadius: '0.08m',
  ambientOcclusionQuality: 'medium',
});

export const DEFERRED_QUALITY_KEYS = new Set([
  'shadowMaps',
  'shadowIntensity',
  'shadowSoftness',
  'shadowMapSize',
  'ambientOcclusion',
  'ambientOcclusionIntensity',
  'ambientOcclusionRadius',
  'ambientOcclusionQuality',
  'screenSpaceContactShadows',
  'screenSpaceContactShadowDistance',
  'screenSpaceContactShadowIntensity',
  'bloom',
  'bloomThreshold',
  'bloomRadius',
]);

export function localIsoDate() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

export function normalizeSetupRunner(raw) {
  const r = String(raw == null ? '' : raw).trim().toLowerCase();
  if (
    r === 'antigravity' ||
    r === 'claude-code' ||
    r === 'codex' ||
    r === 'gemini-cli' ||
    r === 'watch' ||
    r === 'custom'
  ) {
    return r;
  }
  if (r === 'agy') return 'antigravity';
  if (r === 'claude') return 'claude-code';
  if (r === 'gemini') return 'gemini-cli';
  return 'antigravity';
}

export function normalizeEditSpeedMode(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  return s === 'fast' || s === 'full' ? s : 'auto';
}

export function buildBridgeSetupCommands(runnerRaw, bridgeUrlRaw, originRaw) {
  const runner = normalizeSetupRunner(runnerRaw);
  const origin = originRaw ? String(originRaw).trim() : '';
  const corsFlag = origin ? ' --cors-origin ' + origin : '';
  let cmd;
  if (runner === 'watch') {
    cmd = 'node apps/studio/bridge/cli.mjs --watch --project .' + corsFlag;
  } else if (runner === 'custom') {
    cmd = 'node apps/studio/bridge/cli.mjs --runner custom --agent-cmd "<cmd>" --project .' + corsFlag;
  } else {
    cmd = 'node apps/studio/bridge/cli.mjs --runner ' + runner + ' --project .' + corsFlag;
  }
  const base = normalizeBaseUrl(bridgeUrlRaw || '');
  const mcpCmd =
    base && base !== 'http://127.0.0.1:4310'
      ? 'node apps/studio/bridge/cli.mjs mcp --url ' + base
      : 'node apps/studio/bridge/cli.mjs mcp';
  const hint = origin
    ? 'Hosted over ' +
      origin +
      ': command includes --cors-origin ' +
      origin +
      ' (works in Chrome/Edge/Firefox; Safari blocks HTTPS→localhost — use --serve-static).'
    : '';
  return {runner, cmd, mcpCmd, hint};
}

export function refreshBridgeSetupUi(runnerRaw, bridgeUrlRaw) {
  const origin = sctx.isHostedCrossOrigin ? sctx.origin : '';
  const info = buildBridgeSetupCommands(
    runnerRaw !== undefined ? runnerRaw : readStr('bridgeSetupRunner', 'antigravity'),
    bridgeUrlRaw !== undefined ? bridgeUrlRaw : readStr('bridgeUrl', ''),
    origin,
  );
  batch(() => {
    write('bridgeSetupRunner', info.runner);
    write('bridgeSetupCmd', info.cmd);
    write('bridgeMcpCmd', info.mcpCmd);
    write('bridgeOriginHint', info.hint);
  });
}
