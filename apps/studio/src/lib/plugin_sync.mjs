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
 * Coordinates all contextual Studio plugin panels (`robotics`, `animations`,
 * `variants`) and the bounded 5th drawer slot (`plugin:<id>` or `plugin:all`)
 * on scene load and scene close across Web, Android, and iOS.
 */

import {resetAnimationState, syncAnimationsOnSceneLoaded} from './animation_controller.mjs';
import {
  findDetectedPlugin,
  isPluginTabId,
  parseDetectedPlugins,
  resolveActivePluginSubTab,
  resolveContextualDrawerTab,
  shouldAutoFocusDomainTab,
} from './plugin_panels.mjs';
import {probeRoboticsOnSceneLoaded, resetRoboticsState} from './robotics_controller.mjs';
import {resetSliderDragChannels} from './slider_throttle.mjs';
import {batch, readBool, readStr, sctx, write} from './studio_store.mjs';
import {resetVariantsState, syncVariantsOnSceneLoaded} from './variants_controller.mjs';
import {resolveRoboticsFallbackViewerConfig} from './viewer_state.mjs';

export function resetAllPluginStates(opts) {
  resetSliderDragChannels();
  resetRoboticsState(opts);
  resetAnimationState(opts);
  resetVariantsState(opts);
}

export function clearDetectedPluginsOnClose() {
  resetAllPluginStates();
  batch(() => {
    write('detectedPlugins', []);
    write('hasRoboticsPlugin', false);
    write('hasAnimationsPlugin', false);
    write('hasVariantsPlugin', false);
    write('contextualTabVisible', false);
    write('contextualTabId', '');
    write('contextualTabLabel', '');
    write('contextualTabIcon', '');
    write('contextualTabMode', 'none');
    write('activePluginSubTab', '');
    if (isPluginTabId(readStr('activeTab', 'edit'))) {
      write('activeTab', 'inspect');
    }
  });
}

/**
 * Parses `onSceneLoaded.detectedPluginsJson`, updates the 5th contextual
 * drawer tab (dedicated plugin tab or multi-plugin `❖ Plugins` container),
 * and syncs robotics, animations, and material variants controllers.
 */
export function syncDetectedPluginsOnSceneLoaded(rawDetectedPluginsJson, glbCfg) {
  const detected = parseDetectedPlugins(rawDetectedPluginsJson);
  const tab = resolveContextualDrawerTab(detected);
  const rob = findDetectedPlugin(detected, 'robotics');
  const preferredSubTab =
    sctx.pendingRoboticsRecordingUrl || sctx.pendingRoboticsRecordingBlobId
      ? 'robotics'
      : sctx.pendingAnimationName
        ? 'animations'
        : sctx.pendingVariantName
          ? 'variants'
          : readStr('activePluginSubTab', '');
  const nextSubTab = resolveActivePluginSubTab(tab, preferredSubTab);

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
    write('activePluginSubTab', nextSubTab);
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
    probeRoboticsOnSceneLoaded();
  }
  const animations = syncAnimationsOnSceneLoaded(detected);
  const variants = syncVariantsOnSceneLoaded(detected);

  return {detected, tab, robotics: rob, animations, variants};
}
