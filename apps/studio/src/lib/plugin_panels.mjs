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
 * Generalized contextual plugin panel registry for Three-Live Studio.
 *
 * Maps `@aether/three-live`'s `onSceneLoaded.detectedPluginsJson` descriptors
 * onto a single bounded contextual drawer slot so non-plugin scenes stay at
 * 4 tabs (`Edit | Inspect | XR | Project`), 1 active domain plugin surfaces as
 * a dedicated 5th tab (e.g. `Robot`), and 2+ active domain plugins collapse
 * into a single 5th `Plugins` tab (`<= 5` tabs on narrow mobile viewports).
 *
 * Follow-up domain panels (`animations`, `variants`, `simulation`) are
 * registered here with `hasDrawerPanel: false` until their UI components land
 * so detection metadata is normalized and testable across all platforms today.
 */

export const PLUGIN_TAB_PREFIX = 'plugin:';
export const PLUGIN_MULTI_TAB_ID = 'plugin:all';

export const PLUGIN_PANEL_REGISTRY = Object.freeze([
  Object.freeze({
    id: 'robotics',
    tabId: 'plugin:robotics',
    label: 'Robot',
    icon: '⚙',
    hasDrawerPanel: true,
  }),
  Object.freeze({
    id: 'simulation',
    tabId: 'plugin:simulation',
    label: 'Sim',
    icon: '▶',
    hasDrawerPanel: false,
  }),
  Object.freeze({
    id: 'animations',
    tabId: 'plugin:animations',
    label: 'Animate',
    icon: '◈',
    hasDrawerPanel: false,
  }),
  Object.freeze({
    id: 'variants',
    tabId: 'plugin:variants',
    label: 'Variants',
    icon: '◐',
    hasDrawerPanel: false,
  }),
]);

function safeStringList(raw, limit = 32) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const maxIter = Math.min(raw.length, 512);
  for (let i = 0; i < maxIter && out.length < limit; i++) {
    const s = typeof raw[i] === 'string' ? raw[i].trim() : '';
    if (s) out.push(s);
  }
  return out;
}

function nonNegInt(raw) {
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Safely parses `detectedPluginsJson` (JSON string or already-parsed array)
 * into normalized `DetectedPlugin` entries.
 */
export function parseDetectedPlugins(raw) {
  let list = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '[]') return [];
    try {
      list = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list) || list.length === 0) return [];
  const seen = new Set();
  const out = [];
  const maxIter = Math.min(list.length, 512);
  for (let i = 0; i < maxIter && out.length < 16; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim().toLowerCase() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (id === 'robotics') {
      out.push({
        id: 'robotics',
        version: nonNegInt(item.version) || 1,
        jointCount: nonNegInt(item.jointCount),
        frameCount: nonNegInt(item.frameCount),
        hasEmbeddedRecording: Boolean(item.hasEmbeddedRecording),
        robotIds: safeStringList(item.robotIds, 32),
      });
    } else if (id === 'simulation') {
      out.push({
        id: 'simulation',
        version: nonNegInt(item.version) || 1,
        bodyCount: nonNegInt(item.bodyCount),
        hasObjectives: Boolean(item.hasObjectives),
      });
    } else if (id === 'animations') {
      out.push({
        id: 'animations',
        count: nonNegInt(item.count),
        names: safeStringList(item.names, 32),
      });
    } else if (id === 'variants') {
      out.push({
        id: 'variants',
        count: nonNegInt(item.count),
        names: safeStringList(item.names, 32),
      });
    }
  }
  return out;
}

export function findDetectedPlugin(detectedPlugins, id) {
  if (!Array.isArray(detectedPlugins) || !id) return null;
  for (let i = 0; i < detectedPlugins.length; i++) {
    if (detectedPlugins[i] && detectedPlugins[i].id === id) return detectedPlugins[i];
  }
  return null;
}

/**
 * Resolves the 5th contextual drawer tab from detected scene plugins,
 * strictly bounding the drawer segmented nav to `<= 5` tabs across all viewports.
 */
export function resolveContextualDrawerTab(detectedPlugins, registry = PLUGIN_PANEL_REGISTRY) {
  const list = Array.isArray(detectedPlugins) ? detectedPlugins : [];
  const reg = Array.isArray(registry) ? registry : PLUGIN_PANEL_REGISTRY;
  const matched = [];
  for (let i = 0; i < reg.length; i++) {
    const entry = reg[i];
    if (!entry || !entry.hasDrawerPanel) continue;
    const hit = findDetectedPlugin(list, entry.id);
    if (hit) matched.push({entry, plugin: hit});
  }
  if (matched.length === 0) {
    return {
      visible: false,
      tabId: '',
      label: '',
      icon: '',
      mode: 'none',
      pluginIds: [],
      plugins: [],
    };
  }
  if (matched.length === 1) {
    const {entry, plugin} = matched[0];
    return {
      visible: true,
      tabId: entry.tabId,
      label: entry.label,
      icon: entry.icon || '',
      mode: 'single',
      pluginIds: [entry.id],
      plugins: [plugin],
    };
  }
  return {
    visible: true,
    tabId: PLUGIN_MULTI_TAB_ID,
    label: 'Plugins',
    icon: '❖',
    mode: 'multi',
    pluginIds: matched.map((m) => m.entry.id),
    plugins: matched.map((m) => m.plugin),
  };
}

export function isPluginTabId(tabId) {
  return typeof tabId === 'string' && tabId.startsWith(PLUGIN_TAB_PREFIX);
}

export function shouldAutoFocusDomainTab(opts) {
  const o = opts || {};
  if (!o.contextualTabVisible) return false;
  if (o.isEditing) return false;
  if (o.preserveView) return false;
  return true;
}
