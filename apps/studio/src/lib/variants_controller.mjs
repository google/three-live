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
 * Shared pure-ESM KHR_materials_variants controller across Web, Android (Boa),
 * and iOS (Boa). Drives `<ThreeLive variantName={activeVariantName} />`
 * reactively and handles `?variant=` deep-link activation and scene resets.
 */

import {findDetectedPlugin} from './plugin_panels.mjs';
import {asStr, batch, readArray, readStr, sctx, write} from './studio_store.mjs';

export function resolveVariantMatch(availableNames, requested) {
  const names = Array.isArray(availableNames) ? availableNames : [];
  const raw = asStr(requested, '').trim();
  if (!raw || raw.toLowerCase() === 'default') return '';
  for (let i = 0; i < names.length; i++) {
    if (names[i] === raw) return names[i];
  }
  const lower = raw.toLowerCase();
  for (let i = 0; i < names.length; i++) {
    if (asStr(names[i], '').toLowerCase() === lower) return names[i];
  }
  return null;
}

export function resetVariantsState(opts) {
  const keepPending = Boolean(opts && opts.keepPending);
  if (!keepPending) sctx.pendingVariantName = '';
  batch(() => {
    write('hasVariantsPlugin', false);
    write('availableVariants', []);
    write('activeVariantName', '');
  });
}

export function syncVariantsOnSceneLoaded(detectedPlugins) {
  const vp = findDetectedPlugin(detectedPlugins, 'variants');
  const names = vp && Array.isArray(vp.names) ? vp.names : [];
  const pending = asStr(sctx.pendingVariantName, '').trim();
  sctx.pendingVariantName = '';

  if (!vp || names.length === 0) {
    batch(() => {
      write('hasVariantsPlugin', false);
      write('availableVariants', []);
      write('activeVariantName', '');
    });
    return null;
  }

  let initialActive = '';
  if (pending) {
    const matched = resolveVariantMatch(names, pending);
    if (matched) initialActive = matched;
  }

  batch(() => {
    write('hasVariantsPlugin', true);
    write('availableVariants', names);
    write('activeVariantName', initialActive);
  });
  return vp;
}

export function selectVariant(rawName) {
  const trimmed = asStr(rawName, '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'default') {
    write('activeVariantName', '');
    return '';
  }
  const available = readArray('availableVariants');
  const matched = resolveVariantMatch(available, trimmed);
  if (available.length > 0 && matched === null) return readStr('activeVariantName', '');
  const next = matched !== null ? matched : trimmed;
  write('activeVariantName', next);
  return next;
}

export function onVariantApplied(ev) {
  const e = ev || {};
  const applied = asStr(e.variantName, '').trim();
  const normalized = applied.toLowerCase() === 'default' ? '' : applied;
  if (readStr('activeVariantName', '') !== normalized) {
    write('activeVariantName', normalized);
  }
}
