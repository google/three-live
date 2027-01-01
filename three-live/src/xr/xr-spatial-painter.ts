/**
 * @license
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * @fileoverview Self-contained DOM-box Canvas 2D painter for stereoscopic WebXR
 * `<SpatialPanel>` / `<div slot="spatial">` UI surfaces. Walks real browser
 * layout (`getBoundingClientRect` + `getComputedStyle`) and paints Aether's
 * primitive set: rounded cards/borders/shadows, multi-line wrapped text,
 * buttons (with hover/active rings), `<input type="range">` sliders,
 * checkboxes/radios, `<button role="switch">` toggles, selects, text inputs,
 * `<img>`/`<canvas>`/inline `<svg>`, clipped scrollable containers with
 * scrollbars, and a live 3D ray hover reticle.
 */

export interface SpatialPainterState {
  hoveredElement?: HTMLElement | null;
  activeElement?: HTMLElement | null;
  hoverUV?: [number, number] | null;
  onAsyncAssetReady?: () => void;
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'LINK', 'META']);
const INTERACTIVE_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A']);
const MAX_SVG_CACHE = 64;
const svgImageCache = new Map<string, HTMLImageElement>();

function isTransparentColor(raw: string | undefined | null): boolean {
  if (!raw) return true;
  const s = raw.trim().toLowerCase();
  if (!s || s === 'transparent' || s === 'none') return true;
  const m = s.match(/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/);
  if (m && parseFloat(m[1]) <= 0.001) return true;
  return false;
}

function parsePx(raw: string | undefined | null, fallback = 0): number {
  if (!raw) return fallback;
  const v = parseFloat(raw);
  return Number.isFinite(v) ? v : fallback;
}

function parseBorderRadius(raw: string | undefined | null, w: number, h: number): number {
  if (!raw) return 0;
  const first = raw.trim().split(/\s+/)[0] || '';
  const maxR = Math.min(w, h) * 0.5;
  if (first.endsWith('%')) {
    const pct = parseFloat(first);
    return Number.isFinite(pct) ? Math.min(maxR, Math.max(0, (pct / 100) * Math.min(w, h))) : 0;
  }
  const px = parseFloat(first);
  return Number.isFinite(px) ? Math.min(maxR, Math.max(0, px)) : 0;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  if (rad <= 0.25) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function getStyleOf(el: any): Record<string, string> {
  if (typeof getComputedStyle === 'function') {
    try {
      return getComputedStyle(el) as unknown as Record<string, string>;
    } catch (_) {}
  }
  return (el?.style as Record<string, string>) || {};
}

function parseBoxShadow(raw: string | undefined | null): {
  color: string;
  ox: number;
  oy: number;
  blur: number;
} | null {
  if (!raw || raw === 'none') return null;
  if (/\binset\b/i.test(raw)) return null;
  // Extract color token (`rgba(...)`, `rgb(...)`, or `#hex`) + numeric px offsets/blur.
  const colorMatch = raw.match(/(rgba?\([^)]+\)|#[0-9a-fA-F]{3,8})/);
  const color = colorMatch ? colorMatch[1] : 'rgba(0,0,0,0.35)';
  const rest = colorMatch ? raw.replace(colorMatch[0], ' ') : raw;
  const nums = rest.match(/-?\d+(?:\.\d+)?(?=px|\b)/g)?.map(Number) || [];
  if (nums.length < 2) return null;
  return {
    color,
    ox: nums[0] || 0,
    oy: nums[1] || 0,
    blur: Math.max(0, nums[2] || 0),
  };
}

function buildFontString(style: Record<string, string>): {font: string; sizePx: number; lineHeightPx: number} {
  const fontStyle = style.fontStyle && style.fontStyle !== 'normal' ? `${style.fontStyle} ` : '';
  const fontWeight = style.fontWeight && style.fontWeight !== 'normal' && style.fontWeight !== '400'
    ? `${style.fontWeight} `
    : '';
  const sizePx = Math.max(9, parsePx(style.fontSize, 14));
  const family = style.fontFamily || 'system-ui, -apple-system, sans-serif';
  const rawLh = style.lineHeight;
  let lineHeightPx = sizePx * 1.35;
  if (rawLh && rawLh !== 'normal') {
    const lhVal = parseFloat(rawLh);
    if (Number.isFinite(lhVal) && lhVal > 0) {
      lineHeightPx = rawLh.endsWith('px') ? lhVal : lhVal * sizePx;
    }
  }
  return {font: `${fontStyle}${fontWeight}${sizePx}px ${family}`, sizePx, lineHeightPx};
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (!(maxWidth > 4) || typeof ctx.measureText !== 'function') return [clean];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (!current || ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawSvgElement(
  ctx: CanvasRenderingContext2D,
  el: any,
  x: number,
  y: number,
  w: number,
  h: number,
  onReady?: () => void,
): void {
  if (typeof Image === 'undefined') return;
  let markup = '';
  try {
    if (typeof XMLSerializer !== 'undefined') {
      markup = new XMLSerializer().serializeToString(el);
    } else if (typeof el.outerHTML === 'string') {
      markup = el.outerHTML;
    }
  } catch (_) {
    return;
  }
  if (!markup) return;
  if (!markup.includes('xmlns=')) {
    markup = markup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  let img = svgImageCache.get(markup);
  if (!img) {
    if (svgImageCache.size >= MAX_SVG_CACHE) {
      const oldestKey = svgImageCache.keys().next().value;
      if (oldestKey !== undefined) svgImageCache.delete(oldestKey);
    }
    img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    svgImageCache.set(markup, img);
  }
  if (!img.complete && onReady) {
    if (typeof img.addEventListener === 'function') {
      img.addEventListener('load', () => onReady(), {once: true});
    } else {
      const prevOnload = img.onload;
      img.onload = (ev) => {
        if (typeof prevOnload === 'function') prevOnload.call(img!, ev);
        onReady();
      };
    }
  }
  if (img.complete && img.naturalWidth > 0) {
    try {
      ctx.drawImage(img, x, y, w, h);
    } catch (_) {}
  }
}

function paintSlider(
  ctx: CanvasRenderingContext2D,
  el: any,
  x: number,
  y: number,
  w: number,
  h: number,
  style: Record<string, string>,
  hovered: boolean,
  active: boolean,
): void {
  const min = Number.isFinite(parseFloat(el.min)) ? parseFloat(el.min) : 0;
  const max = Number.isFinite(parseFloat(el.max)) ? parseFloat(el.max) : 100;
  const span = max > min ? max - min : 1;
  const val = Number.isFinite(parseFloat(el.value)) ? parseFloat(el.value) : min + span * 0.5;
  const t = Math.max(0, Math.min(1, (val - min) / span));

  const accent = !isTransparentColor(style.accentColor) ? style.accentColor : '#38bdf8';
  const thumbR = Math.max(5, Math.min(10, h * 0.42));
  const trackX = x + thumbR;
  const trackW = Math.max(4, w - thumbR * 2);
  const trackH = Math.max(4, Math.min(6, h * 0.26));
  const cy = y + h * 0.5;
  const thumbX = trackX + t * trackW;

  // Background track
  roundRectPath(ctx, trackX, cy - trackH * 0.5, trackW, trackH, trackH * 0.5);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.34)';
  ctx.fill();

  // Active fill
  if (t > 0.001) {
    roundRectPath(ctx, trackX, cy - trackH * 0.5, Math.max(trackH, t * trackW), trackH, trackH * 0.5);
    ctx.fillStyle = accent;
    ctx.fill();
  }

  // Hover / active halo
  if (hovered || active) {
    ctx.beginPath();
    ctx.arc(thumbX, cy, thumbR + (active ? 4 : 3), 0, Math.PI * 2);
    ctx.fillStyle = active ? 'rgba(56, 189, 248, 0.34)' : 'rgba(125, 211, 252, 0.24)';
    ctx.fill();
  }

  // Thumb knob
  ctx.beginPath();
  ctx.arc(thumbX, cy, thumbR, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = accent;
  ctx.stroke();
}

function paintCheckboxOrRadio(
  ctx: CanvasRenderingContext2D,
  el: any,
  x: number,
  y: number,
  w: number,
  h: number,
  style: Record<string, string>,
  isRadio: boolean,
): void {
  const size = Math.max(12, Math.min(w, h, 24));
  const bx = x + (w - size) * 0.5;
  const by = y + (h - size) * 0.5;
  const checked = Boolean(el.checked);
  const accent = !isTransparentColor(style.accentColor) ? style.accentColor : '#38bdf8';

  roundRectPath(ctx, bx, by, size, size, isRadio ? size * 0.5 : 4);
  ctx.fillStyle = checked ? accent : 'rgba(15, 23, 42, 0.72)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = checked ? accent : 'rgba(148, 163, 184, 0.65)';
  ctx.stroke();

  if (checked) {
    if (isRadio) {
      ctx.beginPath();
      ctx.arc(bx + size * 0.5, by + size * 0.5, size * 0.24, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(bx + size * 0.24, by + size * 0.52);
      ctx.lineTo(bx + size * 0.43, by + size * 0.72);
      ctx.lineTo(bx + size * 0.77, by + size * 0.30);
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#0f172a';
      ctx.stroke();
    }
  }
}

function paintSwitch(
  ctx: CanvasRenderingContext2D,
  el: any,
  x: number,
  y: number,
  w: number,
  h: number,
  style: Record<string, string>,
): void {
  const checked =
    el.getAttribute?.('aria-checked') === 'true' || Boolean(el.checked);
  const trackH = Math.max(16, Math.min(h, 28));
  const trackW = Math.max(trackH * 1.6, Math.min(w, 52));
  const tx = x + (w - trackW) * 0.5;
  const ty = y + (h - trackH) * 0.5;
  const accent = !isTransparentColor(style.accentColor) ? style.accentColor : '#38bdf8';

  roundRectPath(ctx, tx, ty, trackW, trackH, trackH * 0.5);
  ctx.fillStyle = checked ? accent : 'rgba(148, 163, 184, 0.38)';
  ctx.fill();

  const knobR = trackH * 0.38;
  const knobX = checked ? tx + trackW - trackH * 0.5 : tx + trackH * 0.5;
  ctx.beginPath();
  ctx.arc(knobX, ty + trackH * 0.5, knobR, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
}

function paintTextInBox(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  style: Record<string, string>,
  centerVertical: boolean,
  colorOverride?: string,
): void {
  const {font, sizePx, lineHeightPx} = buildFontString(style);
  const padL = parsePx(style.paddingLeft, centerVertical ? 8 : 0);
  const padR = parsePx(style.paddingRight, centerVertical ? 8 : 0);
  const padT = parsePx(style.paddingTop, 0);
  const contentW = Math.max(8, w - padL - padR);
  ctx.font = font;
  const lines = wrapTextLines(ctx, text, contentW);
  if (lines.length === 0) return;

  ctx.fillStyle =
    colorOverride ||
    (!isTransparentColor(style.color) ? style.color : '#f8fafc');
  ctx.textBaseline = 'middle';
  const align = (style.textAlign || (centerVertical ? 'center' : 'left')).toLowerCase();
  let tx = x + padL;
  if (align === 'center') {
    ctx.textAlign = 'center';
    tx = x + padL + contentW * 0.5;
  } else if (align === 'right' || align === 'end') {
    ctx.textAlign = 'right';
    tx = x + w - padR;
  } else {
    ctx.textAlign = 'left';
  }

  const totalH = lines.length * lineHeightPx;
  let startY = centerVertical
    ? y + (h - totalH) * 0.5 + lineHeightPx * 0.5
    : y + padT + Math.max(sizePx * 0.55, lineHeightPx * 0.5);
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], tx, startY + i * lineHeightPx);
  }
  ctx.textAlign = 'left';
}

function paintTextNode(
  ctx: CanvasRenderingContext2D,
  textNode: any,
  parentEl: any,
  parentRect: {left: number; top: number; width: number; height: number},
  rootRect: {left: number; top: number},
  style: Record<string, string>,
): void {
  const raw = String(textNode.nodeValue || '');
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return;

  // Prefer Range.getClientRects() in real browsers for exact multi-line layout boxes.
  if (
    typeof document !== 'undefined' &&
    typeof document.createRange === 'function' &&
    typeof textNode.nodeType === 'number'
  ) {
    try {
      const range = document.createRange();
      range.selectNodeContents(textNode);
      const rects = range.getClientRects?.();
      if (rects && rects.length > 0) {
        const first = rects[0];
        if (first.width > 0 && first.height > 0) {
          const {font, lineHeightPx} = buildFontString(style);
          ctx.font = font;
          ctx.fillStyle = !isTransparentColor(style.color) ? style.color : '#f8fafc';
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          if (rects.length === 1) {
            ctx.fillText(
              trimmed,
              first.left - rootRect.left,
              first.top - rootRect.top + first.height * 0.5,
            );
            return;
          }
          // Multi-line range: wrap to the widest line box and place each line on its rect's Y.
          let maxLineW = 0;
          for (let i = 0; i < rects.length; i++) {
            if (rects[i].width > maxLineW) maxLineW = rects[i].width;
          }
          const lines = wrapTextLines(ctx, trimmed, maxLineW + 4);
          for (let i = 0; i < lines.length; i++) {
            const r = rects[Math.min(i, rects.length - 1)];
            const ry =
              i < rects.length
                ? r.top - rootRect.top + r.height * 0.5
                : rects[rects.length - 1].top -
                  rootRect.top +
                  rects[rects.length - 1].height * 0.5 +
                  (i - rects.length + 1) * lineHeightPx;
            ctx.fillText(lines[i], r.left - rootRect.left, ry);
          }
          return;
        }
      }
    } catch (_) {}
  }

  const tag = String(parentEl?.tagName || '').toUpperCase();
  const centerV = tag === 'BUTTON' || parentEl?.getAttribute?.('role') === 'button';
  paintTextInBox(
    ctx,
    trimmed,
    parentRect.left - rootRect.left,
    parentRect.top - rootRect.top,
    parentRect.width,
    parentRect.height,
    style,
    centerV,
  );
}

/**
 * Walks `rootEl`'s DOM layout boxes and renders them into `ctx` in CSS pixel coordinates
 * (`0..cssW`, `0..cssH`). Returns the number of painted element boxes.
 */
export function paintSpatialPanelDOM(
  ctx: CanvasRenderingContext2D,
  rootEl: HTMLElement,
  cssW: number,
  cssH: number,
  state: SpatialPainterState = {},
): number {
  ctx.clearRect(0, 0, cssW, cssH);

  const rootRectRaw =
    typeof rootEl.getBoundingClientRect === 'function'
      ? rootEl.getBoundingClientRect()
      : {left: 0, top: 0, width: cssW, height: cssH};
  const rootRect = {
    left: Number.isFinite(rootRectRaw.left) ? rootRectRaw.left : 0,
    top: Number.isFinite(rootRectRaw.top) ? rootRectRaw.top : 0,
    width: rootRectRaw.width > 0 ? rootRectRaw.width : cssW,
    height: rootRectRaw.height > 0 ? rootRectRaw.height : cssH,
  };

  // Determine whether rootEl (or a single full-bleed card child) already provides a surface background.
  const rootStyle = getStyleOf(rootEl);
  let hasSurfaceBg = !isTransparentColor(rootStyle.backgroundColor);
  if (!hasSurfaceBg && rootEl.children?.length === 1) {
    const firstChild = rootEl.children[0] as HTMLElement;
    const cs = getStyleOf(firstChild);
    if (!isTransparentColor(cs.backgroundColor)) {
      hasSurfaceBg = true;
    }
  }
  if (!hasSurfaceBg) {
    roundRectPath(ctx, 0.5, 0.5, cssW - 1, cssH - 1, 14);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.30)';
    ctx.stroke();
  }

  let paintedBoxes = 0;

  const walkElement = (el: any, parentAlpha: number, depth: number): void => {
    if (!el || depth > 48) return;
    const tag = String(el.tagName || '').toUpperCase();
    if (SKIP_TAGS.has(tag) || el.hidden) return;
    const style = getStyleOf(el);
    if (style.display === 'none') return;
    const op = parseFloat(style.opacity);
    const alpha = parentAlpha * (Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 1);
    if (alpha <= 0.001) return;

    const r =
      typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect()
        : null;
    const rect =
      r && (r.width > 0 || r.height > 0)
        ? r
        : el === rootEl
          ? rootRect
          : null;

    const visible = style.visibility !== 'hidden';
    const x = rect ? rect.left - rootRect.left : 0;
    const y = rect ? rect.top - rootRect.top : 0;
    const w = rect ? rect.width : 0;
    const h = rect ? rect.height : 0;
    const radius = parseBorderRadius(style.borderRadius, w, h);

    const isOverflowClip =
      rect &&
      w > 0 &&
      h > 0 &&
      (style.overflow === 'hidden' ||
        style.overflow === 'clip' ||
        style.overflow === 'auto' ||
        style.overflow === 'scroll' ||
        style.overflowY === 'hidden' ||
        style.overflowY === 'auto' ||
        style.overflowY === 'scroll');

    const prevAlpha = ctx.globalAlpha;
    ctx.globalAlpha = alpha;

    const role = String(el.getAttribute?.('role') || '').toLowerCase();
    const isHovered = el === state.hoveredElement;
    const isActive = el === state.activeElement;
    const isInput = tag === 'INPUT';
    const inputType = isInput ? String(el.type || 'text').toLowerCase() : '';
    const isSwitch = role === 'switch';

    if (visible && rect && w > 0 && h > 0) {
      paintedBoxes++;

      // 1. Box background + shadow
      const bg = style.backgroundColor;
      const isPlainButton =
        (tag === 'BUTTON' || role === 'button') && !isSwitch && isTransparentColor(bg);
      const isPlainTextInput =
        ((isInput &&
          inputType !== 'range' &&
          inputType !== 'checkbox' &&
          inputType !== 'radio') ||
          tag === 'SELECT' ||
          tag === 'TEXTAREA') &&
        isTransparentColor(bg);
      const effectiveRadius =
        radius > 0 ? radius : isPlainButton || isPlainTextInput ? 8 : 0;

      if (!isSwitch && !(isInput && (inputType === 'range' || inputType === 'checkbox' || inputType === 'radio'))) {
        const fillBg = !isTransparentColor(bg)
          ? bg
          : isPlainButton
            ? 'rgba(51, 65, 85, 0.92)'
            : isPlainTextInput
              ? 'rgba(15, 23, 42, 0.72)'
              : null;
        if (fillBg) {
          const shadow = parseBoxShadow(style.boxShadow);
          if (shadow) {
            ctx.save();
            ctx.shadowColor = shadow.color;
            ctx.shadowOffsetX = shadow.ox;
            ctx.shadowOffsetY = shadow.oy;
            ctx.shadowBlur = shadow.blur;
          }
          roundRectPath(ctx, x, y, w, h, effectiveRadius);
          ctx.fillStyle = fillBg;
          ctx.fill();
          if (shadow) ctx.restore();
        }

        // 2. Border
        const bw = parsePx(style.borderTopWidth || style.borderWidth, isPlainButton || isPlainTextInput ? 1 : 0);
        const borderStyle = style.borderTopStyle || style.borderStyle || '';
        const borderColor =
          !isTransparentColor(style.borderTopColor || style.borderColor)
            ? style.borderTopColor || style.borderColor
            : isPlainButton || isPlainTextInput
              ? 'rgba(148, 163, 184, 0.35)'
              : null;
        if (bw > 0 && borderStyle !== 'none' && borderColor) {
          roundRectPath(ctx, x + bw * 0.5, y + bw * 0.5, Math.max(0, w - bw), Math.max(0, h - bw), effectiveRadius);
          ctx.lineWidth = bw;
          ctx.strokeStyle = borderColor;
          ctx.stroke();
        }
      }

      // 3. Specialized form / media primitives
      if (isInput && inputType === 'range') {
        paintSlider(ctx, el, x, y, w, h, style, isHovered, isActive);
      } else if (isInput && (inputType === 'checkbox' || inputType === 'radio')) {
        paintCheckboxOrRadio(ctx, el, x, y, w, h, style, inputType === 'radio');
      } else if (isSwitch) {
        paintSwitch(ctx, el, x, y, w, h, style);
      } else if (tag === 'SELECT') {
        const label =
          el.options?.[el.selectedIndex]?.text ?? String(el.value || '');
        paintTextInBox(ctx, label, x, y, Math.max(0, w - 20), h, style, true);
        // Right chevron
        ctx.fillStyle = 'rgba(203, 213, 225, 0.85)';
        ctx.beginPath();
        const cx = x + w - 12;
        const cy = y + h * 0.5;
        ctx.moveTo(cx - 4, cy - 2);
        ctx.lineTo(cx + 4, cy - 2);
        ctx.lineTo(cx, cy + 3);
        ctx.closePath();
        ctx.fill();
      } else if (isInput || tag === 'TEXTAREA') {
        const rawVal = String(el.value || '');
        const shown = rawVal
          ? inputType === 'password'
            ? '\u2022'.repeat(rawVal.length)
            : rawVal
          : String(el.placeholder || '');
        if (shown) {
          paintTextInBox(
            ctx,
            shown,
            x,
            y,
            w,
            h,
            style,
            tag !== 'TEXTAREA',
            rawVal ? undefined : 'rgba(148, 163, 184, 0.72)',
          );
        }
      } else if (tag === 'IMG' || tag === 'CANVAS') {
        const ready =
          tag === 'CANVAS'
            ? el.width > 0 && el.height > 0
            : Boolean(el.complete) && (el.naturalWidth > 0 || el.width > 0);
        if (ready) {
          try {
            ctx.save();
            if (radius > 0) {
              roundRectPath(ctx, x, y, w, h, radius);
              ctx.clip();
            }
            ctx.drawImage(el, x, y, w, h);
            ctx.restore();
          } catch (_) {}
        }
      } else if (tag === 'SVG') {
        drawSvgElement(ctx, el, x, y, w, h, state.onAsyncAssetReady);
      }

      // 4. Hover / Active feedback ring on interactive controls
      if (
        (isHovered || isActive) &&
        !(isInput && inputType === 'range') &&
        (INTERACTIVE_TAGS.has(tag) || role === 'button' || role === 'switch' || el.hasAttribute?.('data-xr-action'))
      ) {
        roundRectPath(ctx, x + 0.75, y + 0.75, Math.max(0, w - 1.5), Math.max(0, h - 1.5), effectiveRadius || 8);
        ctx.fillStyle = isActive ? 'rgba(56, 189, 248, 0.22)' : 'rgba(255, 255, 255, 0.09)';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = isActive ? 'rgba(56, 189, 248, 0.92)' : 'rgba(125, 211, 252, 0.72)';
        ctx.stroke();
      }
    }

    // Recurse into children (skipping SVG internals & replaced form controls).
    const skipChildren =
      tag === 'SVG' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'INPUT' || isSwitch;
    if (!skipChildren) {
      if (isOverflowClip) {
        ctx.save();
        roundRectPath(ctx, x, y, w, h, radius);
        ctx.clip();
      }

      const childNodes = el.childNodes || el.children || [];
      for (let i = 0; i < childNodes.length; i++) {
        const child = childNodes[i];
        if (!child) continue;
        if (child.nodeType === 3) {
          if (visible && rect && w > 0 && h > 0) {
            paintTextNode(ctx, child, el, rect, rootRect, style);
          }
        } else if (child.nodeType === 1 || child.tagName) {
          walkElement(child, alpha, depth + 1);
        }
      }

      // Draw subtle scrollbar indicator on scrollable containers when content overflows vertically.
      if (
        visible &&
        rect &&
        h > 20 &&
        typeof el.scrollHeight === 'number' &&
        typeof el.clientHeight === 'number' &&
        el.scrollHeight > el.clientHeight + 2
      ) {
        const ratio = el.clientHeight / el.scrollHeight;
        const thumbH = Math.max(16, (h - 8) * ratio);
        const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
        const scrollRatio = Math.max(0, Math.min(1, (el.scrollTop || 0) / maxScroll));
        const thumbY = y + 4 + scrollRatio * Math.max(0, h - 8 - thumbH);
        roundRectPath(ctx, x + w - 6, thumbY, 4, thumbH, 2);
        ctx.fillStyle = 'rgba(148, 163, 184, 0.52)';
        ctx.fill();
      }

      if (isOverflowClip) {
        ctx.restore();
      }
    }

    ctx.globalAlpha = prevAlpha;
  };

  walkElement(rootEl, 1, 0);

  // Headless / non-layout fallback: if no child boxes were laid out (e.g. Node unit tests with
  // plain mock objects that only expose `textContent`), render wrapped text cleanly inside the card.
  const hasChildLayout = paintedBoxes > 1 || (rootEl.childNodes?.length ?? 0) > 0;
  if (!hasChildLayout) {
    const textLines = String(rootEl.textContent || '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (textLines.length > 0) {
      ctx.fillStyle = '#f8fafc';
      ctx.font = '600 15px system-ui, -apple-system, sans-serif';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      let y = 16;
      for (const rawLine of textLines.slice(0, 12)) {
        for (const wrapped of wrapTextLines(ctx, rawLine, Math.max(24, cssW - 32))) {
          if (y > cssH - 18) break;
          ctx.fillText(wrapped, 16, y);
          y += 22;
        }
      }
    }
  }

  // Hover pointer cursor reticle dot on top of panel content.
  if (state.hoverUV && state.hoverUV.length >= 2) {
    const hx = Math.max(0, Math.min(cssW, state.hoverUV[0] * cssW));
    const hy = Math.max(0, Math.min(cssH, (1 - state.hoverUV[1]) * cssH));
    const pressing = Boolean(state.activeElement);
    ctx.save();
    ctx.beginPath();
    ctx.arc(hx, hy, pressing ? 9 : 7, 0, Math.PI * 2);
    ctx.fillStyle = pressing ? 'rgba(56, 189, 248, 0.34)' : 'rgba(125, 211, 252, 0.24)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(hx, hy, pressing ? 4.5 : 3.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = '#38bdf8';
    ctx.stroke();
    ctx.restore();
  }

  return paintedBoxes;
}
