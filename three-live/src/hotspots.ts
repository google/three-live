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
 * @fileoverview Core 3D hotspot projection, surface pinning & normal-facing fade for `<three-live>`.
 */

export interface ParsedSurfaceHotspot {
  modelIndex: number;
  meshIndex: number;
  primitiveIndex: number;
  tri: [number, number, number];
  bary: [number, number, number];
}

export function parseHotspotVector(
  raw: string | null,
): [number, number, number] | null {
  if (!raw) return null;
  const p = raw.trim().split(/\s+/);
  if (p.length < 3) return null;
  const o: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const n = parseFloat(p[i]);
    if (!Number.isFinite(n)) return null;
    o[i] = /mm$/i.test(p[i]) ? n * 0.001 : /cm$/i.test(p[i]) ? n * 0.01 : n;
  }
  return o;
}

export function parseSurfaceString(
  raw: string | null | undefined,
): ParsedSurfaceHotspot | null {
  if (!raw || typeof raw !== 'string') return null;
  const nums = raw.trim().split(/\s+/).map(Number);
  const len = nums.length;
  if (len !== 8 && len !== 9) return null;
  const off = len - 8;
  for (let i = 0; i < len; i++) {
    if (!Number.isFinite(nums[i]) || (i < off + 5 && (!Number.isInteger(nums[i]) || nums[i] < 0))) {
      return null;
    }
  }
  return {
    modelIndex: off ? nums[0] : 0,
    meshIndex: nums[off],
    primitiveIndex: nums[off + 1],
    tri: [nums[off + 2], nums[off + 3], nums[off + 4]],
    bary: [nums[off + 5], nums[off + 6], nums[off + 7]],
  };
}

const VALID_ATTR = /^[a-zA-Z0-9._:-]+$/;
const setFlag = (el: HTMLElement, k: string, on: boolean) =>
  on ? el.setAttribute?.(k, '') : el.removeAttribute?.(k);

export function findHotspotElements(
  root: HTMLElement,
  name: string,
): HTMLElement[] {
  if (!name || !name.startsWith('hotspot') || typeof root.querySelectorAll !== 'function') {
    return [];
  }
  return [...root.querySelectorAll<HTMLElement>('[slot^="hotspot"]')].filter(
    (e) => e?.getAttribute?.('slot') === name,
  );
}

export function resolveHotspotPose(
  el: HTMLElement,
  // tslint:disable-next-line:no-any
  viewer: any,
): {
  position: [number, number, number];
  normal: [number, number, number];
  modelIndex?: number;
} | null {
  const rawModelIdx = el.getAttribute?.('data-model-index');
  const parsedIdx =
    rawModelIdx != null && rawModelIdx.trim() !== ''
      ? parseInt(rawModelIdx, 10)
      : NaN;
  const modelIndex =
    Number.isInteger(parsedIdx) && parsedIdx >= 0 ? parsedIdx : undefined;

  const surface = el.getAttribute?.('data-surface');
  if (surface && typeof viewer?.evaluateSurfaceHotspot === 'function') {
    const res = viewer.evaluateSurfaceHotspot(surface, modelIndex);
    if (res) return res;
  }
  const pos = parseHotspotVector(el.getAttribute?.('data-position') ?? null);
  const normal: [number, number, number] =
    parseHotspotVector(el.getAttribute?.('data-normal') ?? null) ?? [0, 1, 0];
  const basePose = pos
    ? {position: pos, normal}
    : (el.getAttribute?.('slot') ?? '').startsWith('hotspot') && !surface
      ? {position: [0, 0, 0] as [number, number, number], normal}
      : null;
  if (!basePose) return null;
  if (
    modelIndex !== undefined &&
    modelIndex >= 0 &&
    typeof viewer?.transformHotspotForModel === 'function'
  ) {
    const xformed = viewer.transformHotspotForModel(
      basePose.position,
      basePose.normal,
      modelIndex,
    );
    return {...xformed, modelIndex};
  }
  return modelIndex !== undefined ? {...basePose, modelIndex} : basePose;
}

export function updateHotspotsForElement(
  element: HTMLElement,
  // tslint:disable-next-line:no-any
  viewer?: any,
): void {
  const v = viewer || (element as unknown as {viewer?: unknown}).viewer;
  if (!v || typeof v.projectPointToScreen !== 'function') return;

  const hotspots: ArrayLike<HTMLElement> =
    (element as unknown as {mockHotspots?: HTMLElement[]}).mockHotspots ||
    (typeof element.querySelectorAll === 'function'
      ? element.querySelectorAll<HTMLElement>(
          '[slot^="hotspot"], [data-position], [data-surface]',
        )
      : []);

  const hasShadow = Boolean(
    (element as unknown as {shadowRoot?: ShadowRoot | null}).shadowRoot,
  );
  const slotWrappers = (
    element as unknown as {hotspotSlots?: Map<string, HTMLElement>}
  ).hotspotSlots;
  const seenSlots = new Map<
    string,
    {x: number; y: number; z?: number; visible: boolean} | null
  >();

  for (let i = 0; i < hotspots.length; i++) {
    const el = hotspots[i];
    if (!el || typeof el.getAttribute !== 'function') continue;

    const slotName = el.getAttribute('slot') ?? '';
    const isSlot = slotName.startsWith('hotspot');
    let projected: {x: number; y: number; z?: number; visible: boolean} | null;
    if (isSlot && seenSlots.has(slotName)) {
      projected = seenSlots.get(slotName) ?? null;
    } else {
      const pose = resolveHotspotPose(el, v);
      projected = pose ? v.projectPointToScreen(pose.position, pose.normal) : null;
      if (isSlot) seenSlots.set(slotName, projected);
    }

    const vis = Boolean(projected?.visible);
    const st = el.style;
    if (projected && st) {
      st.position = 'absolute';
      st.left = '0';
      st.top = '0';
      st.transform = `translate(-50%, -50%) translate3d(${projected.x}px, ${projected.y}px, 0)`;
      st.zIndex = '3';
    }

    const wrapper = isSlot ? slotWrappers?.get(slotName) : undefined;
    if (hasShadow && wrapper) {
      wrapper.classList?.toggle?.('hide', !vis);
    } else if (st) {
      if (!st.transition) st.transition = 'opacity .2s ease';
      st.opacity = vis ? '1' : '0';
      st.pointerEvents = vis ? 'auto' : 'none';
    }

    const prevVis =
      el.hasAttribute?.('data-visible')
        ? true
        : el.hasAttribute?.('data-occluded')
          ? false
          : null;

    setFlag(el, 'data-visible', vis);
    setFlag(el, 'data-occluded', !vis);
    const visAttr = el.getAttribute('data-visibility-attribute');
    if (visAttr && VALID_ATTR.test(visAttr)) setFlag(el, `data-${visAttr}`, vis);

    if (prevVis !== vis && typeof CustomEvent !== 'undefined') {
      el.dispatchEvent?.(
        new CustomEvent('hotspot-visibility', {
          bubbles: false,
          detail: {visible: vis},
        }),
      );
    }
  }
}
