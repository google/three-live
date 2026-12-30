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
 * @fileoverview Lightweight native mobile AR handoff helpers shared by both
 * `three-live-viewer` (Quick Look + Scene Viewer, zero WebXR) and `three-xr`.
 */

import {checkPluginCapability} from './plugin';

export interface QuickLookOptions {
  allowScale?: boolean;
  canonicalWebPageUrl?: string;
  checkoutTitle?: string;
  checkoutSubtitle?: string;
  price?: string;
  host?: unknown;
  /** Optional pre-created persistent `<a>` element (for iOS Quick Look banner message events). */
  anchor?: HTMLAnchorElement;
  /** Optional `download` filename (e.g. `'model.usdz'` for blob USDZ URLs). */
  download?: string;
  /** Optional URL hash fragment copied from the source `src` (without leading `#`). */
  srcHash?: string;
  /** When `true`, revokes the passed `blob:` URL after launching Quick Look. */
  revokeUrl?: boolean;
}

export interface SceneViewerOptions {
  title?: string;
  link?: string;
  resizable?: boolean;
  enableVerticalPlacement?: boolean;
  mode?: 'ar_preferred' | 'ar_only' | '3d_preferred' | '3d_only';
  host?: unknown;
}

/**
 * Checks whether Apple Quick Look (USDZ) is supported by the current client.
 */
export function isQuickLookSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  if (!isIOS) return false;

  // These browsers open Quick Look but report `supports('ar') === false`.
  if (/(CriOS|EdgiOS|FxiOS|GSA|DuckDuckGo)\//.test(ua)) return true;

  const tempAnchor = document.createElement('a');
  return (
    tempAnchor.relList !== undefined &&
    tempAnchor.relList.supports !== undefined &&
    tempAnchor.relList.supports('ar')
  );
}

/**
 * Checks whether Google Scene Viewer (Android ARCore) is supported.
 */
export function isSceneViewerSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /android/i.test(ua);
}

export function sanitizeSceneViewerUrl(url: string, allowBlob = false): string {
  if (typeof url !== 'string') return '';
  // Strip ASCII C0 control characters and DEL before checking scheme so
  // "java\tscript:..." cannot bypass the scheme regex.
  const cleaned = url.replace(/[\x00-\x1f\x7f]+/g, '').trim();
  if (!cleaned) return '';
  if (/^[\\/]{2}/.test(cleaned)) {
    throw new Error(
      `[XR-Live Security] Rejected protocol-relative URL in Scene Viewer intent: ${cleaned.slice(0, 32)}`,
    );
  }
  const lower = cleaned.toLowerCase();
  if (
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    (allowBlob && lower.startsWith('blob:'))
  ) {
    return cleaned;
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(cleaned)) {
    return cleaned;
  }
  throw new Error(
    `[XR-Live Security] Rejected unsafe URL scheme in Scene Viewer intent: ${cleaned.slice(0, 32)}`,
  );
}

/**
 * Allowlists the scheme of a URL destined for an `<a rel="ar" href>` that we
 * click programmatically. Permits https/http, blob, and relative URLs; rejects
 * `javascript:` and `data:`.
 */
export function sanitizeQuickLookUrl(url: string): string {
  try {
    return sanitizeSceneViewerUrl(url, /* allowBlob= */ true);
  } catch {
    throw new Error(
      `[XR-Live Security] Rejected unsafe URL scheme in Quick Look launch: ${(url || '').trim().slice(0, 32)}`,
    );
  }
}

/**
 * Launches Apple AR Quick Look via an `<a rel="ar">` element.
 */
export function launchQuickLook(
  usdzBlobOrUrl: Blob | string,
  options: QuickLookOptions = {},
): void {
  if (typeof document === 'undefined') {
    throw new Error('launchQuickLook requires a browser DOM environment');
  }
  if (!checkPluginCapability(options.host, 'external_handoff', 'quick-look')) {
    throw new Error("Capability 'external_handoff' denied for AR Quick Look.");
  }

  let url: string;
  let shouldRevoke = Boolean(options.revokeUrl);

  if (typeof usdzBlobOrUrl === 'string') {
    url = sanitizeQuickLookUrl(usdzBlobOrUrl);
    if (!url) {
      throw new Error('[XR-Live Security] Quick Look URL is empty.');
    }
    if (
      !checkPluginCapability(options.host, 'remote_content', 'quick-look', {
        url,
      })
    ) {
      throw new Error(
        "Capability 'remote_content' or 'network' denied for AR Quick Look URL.",
      );
    }
  } else {
    url = URL.createObjectURL(usdzBlobOrUrl);
    shouldRevoke = true;
  }

  const hashParams: string[] = [];
  if (options.allowScale === false) {
    hashParams.push('allowsContentScaling=0');
  }
  if (options.canonicalWebPageUrl) {
    const safeCanonical = sanitizeSceneViewerUrl(
      options.canonicalWebPageUrl,
      false,
    );
    if (safeCanonical) {
      hashParams.push(
        `canonicalWebPageURL=${encodeURIComponent(safeCanonical)}`,
      );
    }
  }
  if (options.checkoutTitle) {
    hashParams.push(
      `checkoutTitle=${encodeURIComponent(options.checkoutTitle)}`,
    );
  }
  if (options.checkoutSubtitle) {
    hashParams.push(
      `checkoutSubtitle=${encodeURIComponent(options.checkoutSubtitle)}`,
    );
  }
  if (options.price) {
    hashParams.push(`price=${encodeURIComponent(options.price)}`);
  }

  const hashIdx = url.indexOf('#');
  const existing = hashIdx >= 0 ? url.slice(hashIdx + 1).split('&').filter(Boolean) : [];
  const srcParts = options.srcHash ? options.srcHash.replace(/^#/, '').split('&').filter(Boolean) : [];
  const merged = [...existing];
  for (const p of [...srcParts, ...hashParams]) {
    if (!merged.includes(p)) merged.push(p);
  }
  if (merged.length > 0) {
    const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
    url = `${base}#${merged.join('&')}`;
  }

  const reusedAnchor = Boolean(options.anchor);
  const anchor = options.anchor ?? document.createElement('a');
  anchor.setAttribute('rel', 'ar');
  anchor.setAttribute('href', url);
  if (options.download) {
    anchor.setAttribute('download', options.download);
  } else if (reusedAnchor) {
    anchor.removeAttribute?.('download');
  }

  // Wire iOS 16+ AR Quick Look banner tap callback (`quick-look-button-tapped`).
  const hostTarget = options.host as {dispatchEvent?: (ev: Event) => boolean; shadowRoot?: ShadowRoot | null} | undefined;
  let onMessage: ((event: Event) => void) | null = null;
  if (!reusedAnchor && hostTarget?.dispatchEvent) {
    onMessage = (event: Event) => {
      if ((event as MessageEvent).data === '_apple_ar_quicklook_button_tapped') {
        hostTarget.dispatchEvent!(
          new CustomEvent('quick-look-button-tapped', {bubbles: true, composed: true}),
        );
      }
    };
    anchor.addEventListener?.('message', onMessage);
  }

  // iOS Safari requires a child <img> element inside <a rel="ar"> to trigger Quick Look
  const img = document.createElement('img');
  img.setAttribute('src', 'data:image/svg+xml;utf8,<svg/>');
  img.style.display = 'none';
  anchor.appendChild(img);

  if (!reusedAnchor) {
    document.body.appendChild(anchor);
  } else if (!anchor.isConnected) {
    anchor.style.display = 'none';
    (hostTarget?.shadowRoot ?? document.body)?.appendChild(anchor);
  }
  anchor.click();
  if (reusedAnchor) {
    try {
      anchor.removeChild(img);
    } catch {
      // Ignore mock DOM cleanup errors.
    }
    if (shouldRevoke) {
      URL.revokeObjectURL(url.split('#')[0]);
    }
    return;
  }

  const cleanupTimer = setTimeout(() => {
    if (onMessage) anchor.removeEventListener?.('message', onMessage);
    if (typeof document !== 'undefined' && document.body) {
      try {
        document.body.removeChild(anchor);
      } catch {
        anchor.remove?.();
      }
    }
    if (shouldRevoke) {
      URL.revokeObjectURL(url.split('#')[0]);
    }
  }, 3000);
  (cleanupTimer as {unref?: () => void}).unref?.();
}

/**
 * Builds the canonical Android Scene Viewer intent URI for ARCore.
 */
export function createSceneViewerIntent(
  glbUrl: string,
  options: SceneViewerOptions = {},
): string {
  const safeGlbUrl = sanitizeSceneViewerUrl(glbUrl, true).split('#')[0];
  const mode = options.mode || 'ar_preferred';
  const params = new URLSearchParams({
    file: safeGlbUrl,
    mode,
    resizable: options.resizable !== false ? 'true' : 'false',
    enable_vertical_placement: options.enableVerticalPlacement
      ? 'true'
      : 'false',
  });

  if (options.title) params.set('title', options.title);
  if (options.link) {
    params.set('link', sanitizeSceneViewerUrl(options.link, false));
  }

  return `intent://arvr.google.com/scene-viewer/1.0?${params.toString()}#Intent;scheme=https;package=com.google.ar.core;action=android.intent.action.VIEW;end;`;
}

/**
 * Launches Android Google Scene Viewer.
 */
export function launchSceneViewer(
  glbUrl: string,
  options: SceneViewerOptions = {},
): void {
  if (typeof window === 'undefined') {
    throw new Error('launchSceneViewer requires a browser environment');
  }
  if (
    !checkPluginCapability(options.host, 'external_handoff', 'scene-viewer')
  ) {
    throw new Error("Capability 'external_handoff' denied for Scene Viewer.");
  }
  const safeGlbUrl = sanitizeSceneViewerUrl(glbUrl, true);
  if (
    !checkPluginCapability(options.host, 'remote_content', 'scene-viewer', {
      url: safeGlbUrl,
    })
  ) {
    throw new Error(
      "Capability 'remote_content' or 'network' denied for Scene Viewer URL.",
    );
  }
  const intentUrl = createSceneViewerIntent(safeGlbUrl, options);
  window.location.href = intentUrl;
}
