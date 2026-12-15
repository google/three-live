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
 * @fileoverview In-Browser WebXR Augmented Reality Plugin Suite for three-live.
 * Augments `WebXRSessionManager` with:
 * - Custom `[slot="ar-overlay"]` DOM Overlay binding + `beforexrselect` event shielding
 *   (never binding the opaque `<three-live>` / `<xr-live>` host element itself)
 * - Real-World Environmental Lighting Estimation (`light-estimation` probe
 *   syncing directional sun vector + 9-band Spherical Harmonics `uSH[9]`)
 */

import type {ThreeLivePlugin} from '../plugin';
import {installXRViewHost} from '../view-xr-hosts';

installXRViewHost();

interface XRPluginState {
  lp: any | null;
  req: boolean;
  tr: 'tracking' | 'not-tracking';
  nf: number;
  host: any | null;
}

const states = new WeakMap<object, XRPluginState>();
const vStates = new WeakMap<object, XRPluginState>();

const wantEnv = (el: any): boolean =>
  !el || typeof el !== 'object' || typeof el.hasAttribute !== 'function'
    ? true
    : el.hasAttribute('xr-environment')
      ? el.getAttribute('xr-environment') !== 'false'
      : Boolean(el.xrEnvironment);

const setTracking = (st: XRPluginState, status: 'tracking' | 'not-tracking') => {
  if (st.tr === status) return;
  st.tr = status;
  st.host?.setAttribute?.('ar-tracking', status);
  if (typeof CustomEvent !== 'undefined') {
    st.host?.dispatchEvent?.(
      new CustomEvent('ar-tracking', {bubbles: true, composed: true, detail: {status}}),
    );
  }
};

export const webxrPlugin: ThreeLivePlugin = {
  name: 'webxr-suite',

  onConfigureXRSessionInit(element: any, sessionInit: XRSessionInit): void {
    const opt = new Set<string>(sessionInit.optionalFeatures || []);
    opt.add('hit-test');
    if (wantEnv(element)) opt.add('light-estimation');
    else opt.delete('light-estimation');

    const overlay = element?.querySelector?.('[slot="ar-overlay"]') || null;
    if (overlay) {
      opt.add('dom-overlay');
      (sessionInit as any).domOverlay = {root: overlay};
      overlay.addEventListener?.('beforexrselect', (e: Event) => e.preventDefault());
    }
    sessionInit.optionalFeatures = Array.from(opt);
  },

  onXRFrame(view: any, session: any, frame: any, refSpace: any): void {
    if (!view || !session || !frame || !refSpace) return;
    let st = states.get(session);
    if (!st) {
      st = {lp: null, req: false, tr: 'tracking', nf: 0, host: view.container ?? null};
      states.set(session, st);
      vStates.set(view, st);
      st.host?.setAttribute?.('ar-tracking', 'tracking');
    } else if (!st.host && view.container) {
      st.host = view.container;
    }

    if (typeof frame.getViewerPose === 'function') {
      if (!frame.getViewerPose(refSpace)) {
        if (++st.nf > 30) setTracking(st, 'not-tracking');
      } else {
        st.nf = 0;
        if (st.tr === 'not-tracking') setTracking(st, 'tracking');
      }
    }

    if (!wantEnv(st.host)) return;
    if (!st.req && typeof session.requestLightProbe === 'function') {
      st.req = true;
      session.requestLightProbe().then((p: any) => { if (p) st!.lp = p; }).catch(() => {});
    }
    const est = st.lp && typeof frame.getLightEstimate === 'function' ? frame.getLightEstimate(st.lp) : null;
    if (!est) return;
    const dir = est.primaryLightDirection, inten = est.primaryLightIntensity;
    if (dir && inten && Array.isArray(view.lights)) {
      let l = view.lights.find((x: any) => x.type === 'directional');
      if (!l) view.lights.push((l = {type: 'directional', direction: [0.5, 1, 0.8], color: [1, 1, 1], intensity: 1}));
      l.direction = [dir.x, dir.y, dir.z];
      l.worldSpace = true;
      const mx = Math.max(inten.x, inten.y, inten.z, 0.001);
      l.color = [inten.x / mx, inten.y / mx, inten.z / mx];
      l.intensity = mx;
    }
    if (est.sphericalHarmonicsCoefficients) {
      view.setEnvironmentSH?.(est.sphericalHarmonicsCoefficients);
    }
  },

  onXRSessionEnd(view: any): void {
    if (!view || typeof view !== 'object') return;
    (vStates.get(view)?.host ?? view.container)?.removeAttribute?.('ar-tracking');
    vStates.delete(view);
  },
};
