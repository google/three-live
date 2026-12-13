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
 * @fileoverview Core 3D hotspot projection & normal-facing fade for `<three-live>`.
 *
 * Projects `<button slot="hotspot-*">` / `[data-position]` annotations into 2D
 * viewport coordinates using `viewer.projectPointToScreen(pos, normal)` and
 * toggles both `<model-viewer>`-compatible `data-visible` and Three-Live's
 * `data-occluded` attributes with smooth opacity fading.
 */

export function parseHotspotVector(
  raw: string | null,
): [number, number, number] | null {
  if (!raw) return null;
  const parts = raw
    .trim()
    .split(/\s+/)
    .map((s) => parseFloat(s.replace(/m$/i, '')));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) {
    return null;
  }
  return [parts[0], parts[1], parts[2]];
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
          '[slot^="hotspot-"], [data-position]',
        )
      : []);

  for (let i = 0; i < hotspots.length; i++) {
    const el = hotspots[i];
    if (!el || typeof el.getAttribute !== 'function') continue;

    const pos = parseHotspotVector(el.getAttribute('data-position'));
    if (!pos) continue;

    const normal =
      parseHotspotVector(el.getAttribute('data-normal')) ?? undefined;

    const projected = v.projectPointToScreen(pos, normal);
    if (!projected) continue;

    if (el.style) {
      el.style.position = 'absolute';
      el.style.left = '0';
      el.style.top = '0';
      el.style.transform = `translate(-50%, -50%) translate3d(${projected.x}px, ${projected.y}px, 0)`;
      el.style.zIndex = '3';
      if (!el.style.transition) {
        el.style.transition = 'opacity .2s ease';
      }
    }

    const wasVisible =
      typeof (el as {hasAttribute?: (k: string) => boolean}).hasAttribute ===
      'function'
        ? (el as {hasAttribute: (k: string) => boolean}).hasAttribute('data-visible')
        : null;
    if (projected.visible) {
      if (el.style) {
        el.style.opacity = '1';
        el.style.pointerEvents = 'auto';
      }
      el.setAttribute?.('data-visible', '');
      el.removeAttribute?.('data-occluded');
    } else {
      if (el.style) {
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
      }
      el.removeAttribute?.('data-visible');
      el.setAttribute?.('data-occluded', '');
    }
    if (
      wasVisible !== null &&
      wasVisible !== projected.visible &&
      typeof (el as {dispatchEvent?: (e: Event) => boolean}).dispatchEvent ===
        'function' &&
      typeof CustomEvent !== 'undefined'
    ) {
      (el as {dispatchEvent: (e: Event) => boolean}).dispatchEvent(
        new CustomEvent('hotspot-visibility', {
          bubbles: false,
          detail: {visible: projected.visible},
        }),
      );
    }
  }
}
