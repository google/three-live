/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Opt-in floating `<three-live daylight-controls>` UI pill.
 *
 * Strictly imported ONLY by `lighting-runtime.ts` (ships in
 * `three-live-lighting.min.js`, `three-live.min.js`, `three-live-full.min.js`,
 * and `three-live-webgpu.min.js`; 0 B in `three-live-viewer.min.js` and
 * `three-live-viewer.bundler.mjs`).
 *
 * Safe DOM construction only (`document.createElement` + `textContent`; zero
 * `innerHTML`), stops pointer/wheel propagation so scrubbing never orbits the
 * camera, supports bidirectional attribute sync, and tears down cleanly.
 */

import {
  dayOfYearFromIsoDate,
  isoDateFromDayOfYear,
  solveSolarEvents,
  type DaylightState,
  type SolarEvents,
  type SolarOptions,
} from './daylight';

function isValidIsoDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = +m[1]!;
  return y >= 1 && y <= 9999 && isoDateFromDayOfYear(dayOfYearFromIsoDate(s), y) === s;
}

export type DaylightControlsMode = 'full' | 'compact';

/** Parses `<three-live daylight-controls>` attribute/property into `'full' | 'compact' | null`. */
export function parseDaylightControlsMode(raw: unknown): DaylightControlsMode | null {
  if (raw === null || raw === undefined || raw === false) return null;
  if (raw === true) return 'full';
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (s === 'false' || s === '0' || s === 'none' || s === 'off') return null;
  return s === 'compact' ? 'compact' : 'full';
}

/** Formats a clock hour in `[0, 24)` as zero-padded `HH:MM`. */
export function formatHourHHMM(hour: number): string {
  const norm = Number.isFinite(hour) ? ((hour % 24) + 24) % 24 : 12;
  let totalMin = Math.round(norm * 60);
  if (totalMin >= 24 * 60) totalMin = 0;
  const hh = Math.floor(totalMin / 60);
  const mm = totalMin % 60;
  return `${hh < 10 ? '0' : ''}${hh}:${mm < 10 ? '0' : ''}${mm}`;
}

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** Maps compass azimuth degrees (`0 = N, 90 = E, 180 = S, 270 = W`) to an 8-point cardinal label. */
export function formatCompassDirection(azimuthDeg: number): string {
  const a = Number.isFinite(azimuthDeg) ? ((azimuthDeg % 360) + 360) % 360 : 0;
  return COMPASS_8[Math.round(a / 45) % 8]!;
}

/** Returns meteorological/astronomical season label for day-of-year (hemisphere-aware). */
export function formatSolarSeason(dayOfYear: number, latitudeDeg = 37.7749): string {
  const d = Number.isFinite(dayOfYear) ? dayOfYear : 172;
  const south = Number.isFinite(latitudeDeg) && latitudeDeg < 0;
  // Northern hemisphere boundaries: Mar 20 (79), Jun 21 (172), Sep 22 (265), Dec 21 (355).
  let idx: number;
  if (d >= 79 && d < 172) idx = 0;
  else if (d >= 172 && d < 265) idx = 1;
  else if (d >= 265 && d < 355) idx = 2;
  else idx = 3;
  if (south) idx = (idx + 2) % 4;
  return ['Spring', 'Summer', 'Autumn', 'Winter'][idx]!;
}

const EVENT_CHIPS: ReadonlyArray<readonly [label: string, key: string]> = [
  ['Dawn', 'dawn'],
  ['Sunrise', 'sunrise'],
  ['Midday', 'midday'],
  ['Golden', 'golden-hour'],
  ['Sunset', 'sunset'],
  ['Blue', 'blue-hour'],
  ['Night', 'night'],
];

export interface DaylightControlsSnapshot {
  readonly mode: DaylightControlsMode;
  readonly state: DaylightState;
  readonly solar: SolarOptions | null;
  readonly activeEvent: string | null;
}

export interface DaylightControlsCallbacks {
  onScrubStart(): void;
  onTimeInput(hour: number): void;
  /** Fired at most once per drag/change; `hour` is `null` if the slider value never changed. */
  onScrubEnd(hour: number | null): void;
  onDateChange(isoDate: string): void;
  onEventSelect(eventKey: string): void;
}

export interface DaylightControlsHandle {
  // tslint:disable-next-line:no-any
  readonly root: any;
  // tslint:disable-next-line:no-any
  readonly mount: any;
  sync(snap: DaylightControlsSnapshot): void;
  dispose(): void;
}

// tslint:disable-next-line:no-any
function setStyle(el: any, css: string): void {
  if (el?.style) el.style.cssText = css;
}

// tslint:disable-next-line:no-any
function setAttr(el: any, name: string, val: string): void {
  if (typeof el?.setAttribute === 'function') el.setAttribute(name, val);
}

/**
 * Creates and mounts the floating translucent solar lighting scrubber pill on `mount`.
 * Returns `null` when `document.createElement` or `mount.appendChild` is unavailable.
 */
export function createDaylightControls(
  // tslint:disable-next-line:no-any
  mount: any,
  callbacks: DaylightControlsCallbacks,
  initialMode: DaylightControlsMode = 'full',
): DaylightControlsHandle | null {
  if (
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function' ||
    !mount ||
    typeof mount.appendChild !== 'function'
  ) {
    return null;
  }

  // tslint:disable-next-line:no-any
  const cleanups: Array<() => void> = [];
  // tslint:disable-next-line:no-any
  const on = (el: any, evt: string, fn: (e: any) => void): void => {
    if (typeof el?.addEventListener !== 'function') return;
    el.addEventListener(evt, fn);
    cleanups.push(() => {
      if (typeof el?.removeEventListener === 'function') {
        el.removeEventListener(evt, fn);
      }
    });
  };

  const root = document.createElement('div');
  root.className = 'tl-daylight-controls';
  setAttr(root, 'data-tl-daylight-controls', initialMode);
  setAttr(root, 'role', 'group');
  setAttr(root, 'aria-label', 'Solar lighting controls');
  setStyle(
    root,
    'position:absolute;bottom:var(--tl-daylight-bottom,calc(12px + var(--tl-bottom-inset,0px)));left:50%;transform:translateX(-50%);z-index:21;' +
      'max-width:calc(100% - 24px);width:min(420px,calc(100% - 24px));box-sizing:border-box;' +
      'background:rgba(15,23,42,.84);color:#f1f5f9;font:12px/1.35 system-ui,-apple-system,sans-serif;' +
      'padding:8px 12px;border-radius:12px;border:1px solid rgba(148,163,184,.26);' +
      'backdrop-filter:blur(10px);box-shadow:0 6px 24px rgba(0,0,0,.35);' +
      'pointer-events:auto;display:flex;flex-direction:column;gap:6px;user-select:none',
  );

  // Stop pointer/wheel/keyboard events from reaching orbit controls or host shortcuts underneath.
  // tslint:disable-next-line:no-any
  const stopProp = (e: any) => {
    if (typeof e?.stopPropagation === 'function') e.stopPropagation();
  };
  for (const evName of [
    'pointerdown',
    'pointermove',
    'mousedown',
    'touchstart',
    'wheel',
    'keydown',
    'keyup',
  ]) {
    on(root, evName, stopProp);
  }

  // Row 1: Time readout, elevation/azimuth, polar badge, date + season.
  const header = document.createElement('div');
  setStyle(
    header,
    'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap',
  );

  const infoGroup = document.createElement('div');
  setStyle(infoGroup, 'display:flex;align-items:baseline;gap:8px;flex-wrap:wrap');

  const timeEl = document.createElement('span');
  setAttr(timeEl, 'data-tl-dc', 'time');
  setStyle(timeEl, 'font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;color:#f8fafc');
  timeEl.textContent = '12:00';

  const solarEl = document.createElement('span');
  setAttr(solarEl, 'data-tl-dc', 'solar');
  setStyle(solarEl, 'font-size:11px;font-variant-numeric:tabular-nums;color:#cbd5e1');
  solarEl.textContent = '0.0° S';

  const polarEl = document.createElement('span');
  setAttr(polarEl, 'data-tl-dc', 'polar');
  setAttr(polarEl, 'role', 'status');
  setStyle(
    polarEl,
    'display:none;font-size:10px;font-weight:700;letter-spacing:.02em;padding:1px 6px;' +
      'border-radius:999px;background:rgba(251,191,36,.22);color:#fde68a;border:1px solid rgba(251,191,36,.45)',
  );

  infoGroup.appendChild(timeEl);
  infoGroup.appendChild(solarEl);
  infoGroup.appendChild(polarEl);

  const dateGroup = document.createElement('label');
  setAttr(dateGroup, 'data-tl-dc', 'date-group');
  setStyle(dateGroup, 'display:flex;align-items:center;gap:5px;font-size:11px;color:#cbd5e1');

  const seasonEl = document.createElement('span');
  setAttr(seasonEl, 'data-tl-dc', 'season');
  setStyle(seasonEl, 'font-size:10px;color:#94a3b8;text-transform:uppercase;letter-spacing:.04em');
  seasonEl.textContent = 'Summer';

  const dateInput = document.createElement('input');
  dateInput.type = 'date';
  setAttr(dateInput, 'data-tl-dc', 'date');
  setAttr(dateInput, 'aria-label', 'Solar date');
  setStyle(
    dateInput,
    'background:rgba(30,41,59,.9);color:#f1f5f9;border:1px solid rgba(148,163,184,.3);' +
      'border-radius:6px;padding:1px 5px;font:11px/1.3 system-ui,sans-serif;color-scheme:dark',
  );
  on(dateInput, 'change', () => {
    const val = typeof dateInput.value === 'string' ? dateInput.value.trim() : '';
    if (isValidIsoDate(val)) {
      callbacks.onDateChange(val);
    }
  });

  dateGroup.appendChild(seasonEl);
  dateGroup.appendChild(dateInput);
  header.appendChild(infoGroup);
  header.appendChild(dateGroup);
  root.appendChild(header);

  // Row 2: Time-of-day slider with sunrise/sunset ticks.
  const sliderWrap = document.createElement('div');
  setStyle(sliderWrap, 'position:relative;display:flex;align-items:center;height:20px');

  const makeTick = (tag: string, color: string, title: string) => {
    const t = document.createElement('span');
    setAttr(t, 'data-tl-dc', tag);
    setAttr(t, 'aria-hidden', 'true');
    t.title = title;
    setStyle(
      t,
      `position:absolute;top:2px;bottom:2px;width:2px;border-radius:1px;background:${color};` +
        'pointer-events:none;transform:translateX(-1px);display:none',
    );
    return t;
  };
  const sunriseTick = makeTick('tick-sunrise', '#fbbf24', 'Sunrise');
  const sunsetTick = makeTick('tick-sunset', '#fb923c', 'Sunset');

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '24';
  slider.step = '0.05';
  slider.value = '12';
  setAttr(slider, 'data-tl-dc', 'slider');
  setAttr(slider, 'aria-label', 'Time of day');
  setStyle(slider, 'width:100%;margin:0;cursor:pointer;accent-color:#f59e0b;position:relative;z-index:1');

  let scrubbing = false;
  let dirty = false;
  let lastSliderVal = '12.00';
  let detachGlobalRelease: (() => void) | null = null;
  const clearGlobalRelease = () => {
    if (detachGlobalRelease) {
      detachGlobalRelease();
      detachGlobalRelease = null;
    }
  };
  cleanups.push(clearGlobalRelease);
  const attachGlobalRelease = () => {
    clearGlobalRelease();
    // tslint:disable-next-line:no-any
    const target: any =
      typeof window !== 'undefined' && typeof window.addEventListener === 'function'
        ? window
        : typeof document !== 'undefined' && typeof document.addEventListener === 'function'
          ? document
          : null;
    if (!target || target === slider) return;
    const onGlobalEnd = () => endScrub(false);
    const evs = ['pointerup', 'mouseup', 'pointercancel', 'touchend', 'touchcancel'];
    for (const ev of evs) target.addEventListener(ev, onGlobalEnd);
    detachGlobalRelease = () => {
      if (typeof target.removeEventListener !== 'function') return;
      for (const ev of evs) target.removeEventListener(ev, onGlobalEnd);
    };
  };
  const startScrub = () => {
    if (!scrubbing) {
      scrubbing = true;
      attachGlobalRelease();
      callbacks.onScrubStart();
    }
  };
  const endScrub = (fromChange: boolean) => {
    const h = Number(slider.value);
    const norm = Number.isFinite(h) ? (h >= 24 ? 23.99 : Math.max(0, h)) : 12;
    if (fromChange && !dirty) {
      const prev = Number(lastSliderVal);
      if (Number.isFinite(prev) && Math.abs(norm - prev) > 1e-4) {
        dirty = true;
      }
    }
    if (!scrubbing && !(fromChange && dirty)) return;
    const commitHour = dirty ? norm : null;
    if (dirty) lastSliderVal = slider.value;
    scrubbing = false;
    dirty = false;
    clearGlobalRelease();
    callbacks.onScrubEnd(commitHour);
  };
  for (const evName of ['pointerdown', 'mousedown', 'touchstart']) {
    on(slider, evName, startScrub);
  }
  on(slider, 'input', () => {
    const h = Number(slider.value);
    if (!Number.isFinite(h)) return;
    const norm = h >= 24 ? 23.99 : Math.max(0, h);
    dirty = true;
    lastSliderVal = slider.value;
    startScrub();
    callbacks.onTimeInput(norm);
  });
  for (const evName of ['pointerup', 'mouseup', 'touchend', 'pointercancel', 'touchcancel', 'blur']) {
    on(slider, evName, () => endScrub(false));
  }
  on(slider, 'change', () => endScrub(true));

  sliderWrap.appendChild(sunriseTick);
  sliderWrap.appendChild(sunsetTick);
  sliderWrap.appendChild(slider);
  root.appendChild(sliderWrap);

  // Row 3: Compact solar-event shortcut chips.
  const chipsRow = document.createElement('div');
  setAttr(chipsRow, 'data-tl-dc', 'chips');
  setAttr(chipsRow, 'role', 'group');
  setAttr(chipsRow, 'aria-label', 'Solar events');
  setStyle(chipsRow, 'display:flex;gap:4px;flex-wrap:wrap;justify-content:space-between');

  // tslint:disable-next-line:no-any
  const chipBtns = new Map<string, any>();
  const chipStyle = (active: boolean) =>
    `flex:1 1 auto;background:${active ? '#f59e0b' : 'rgba(30,41,59,.88)'};` +
    `color:${active ? '#0f172a' : '#e2e8f0'};border:1px solid ${active ? '#fbbf24' : 'rgba(148,163,184,.2)'};` +
    'border-radius:999px;padding:2px 6px;font:600 10.5px/1.35 system-ui,sans-serif;cursor:pointer;white-space:nowrap';

  for (const [label, key] of EVENT_CHIPS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    setAttr(btn, 'data-tl-dc-event', key);
    setAttr(btn, 'aria-pressed', 'false');
    setStyle(btn, chipStyle(false));
    on(btn, 'click', () => {
      scrubbing = false;
      dirty = false;
      clearGlobalRelease();
      callbacks.onEventSelect(key);
    });
    chipBtns.set(key, btn);
    chipsRow.appendChild(btn);
  }
  root.appendChild(chipsRow);

  mount.appendChild(root);

  let disposed = false;
  // Avoid overlapping walkthrough's bottom-centered `bookmarks-ui` pill.
  // If `mount` already provides `--tl-bottom-inset` (e.g. set by walkthrough),
  // clear any inline fallback on `root` so CSS inherits `mount`'s value live;
  // otherwise measure a visible `[data-tl-walkthrough-bookmarks]` sibling.
  // tslint:disable-next-line:no-any
  const findBookmarksEl = (): any => {
    if (typeof mount.querySelector === 'function') {
      return mount.querySelector('[data-tl-walkthrough-bookmarks]');
    }
    if (Array.isArray(mount.children)) {
      return (
        // tslint:disable-next-line:no-any
        mount.children.find((c: any) =>
          typeof c?.getAttribute === 'function'
            ? c.getAttribute('data-tl-walkthrough-bookmarks') !== null
            : Boolean(c?.attrs && 'data-tl-walkthrough-bookmarks' in c.attrs),
        ) ?? null
      );
    }
    return null;
  };
  // tslint:disable-next-line:no-any
  let bottomMo: any = null;
  // tslint:disable-next-line:no-any
  let observedBm: any = null;
  const setRootBottomInset = (val: string | null) => {
    if (!root.style) return;
    if (typeof root.style.setProperty === 'function') {
      if (val === null) root.style.removeProperty?.('--tl-bottom-inset');
      else root.style.setProperty('--tl-bottom-inset', val);
    } else if (val === null) {
      delete root.style['--tl-bottom-inset'];
    } else {
      root.style['--tl-bottom-inset'] = val;
    }
  };
  const syncBottomOffset = () => {
    if (disposed || !root.style) return;
    const bm = findBookmarksEl();
    if (bottomMo && bm !== observedBm) {
      bottomMo.disconnect();
      observedBm = null;
      try {
        bottomMo.observe(mount, {childList: true, attributes: true, attributeFilter: ['style']});
        if (bm) {
          bottomMo.observe(bm, {attributes: true, attributeFilter: ['style', 'hidden']});
          observedBm = bm;
        }
      } catch {
        // Headless mock mounts may not satisfy native Node checks; `sync()` still updates.
      }
    }
    const mountInset =
      typeof mount.style?.getPropertyValue === 'function'
        ? String(mount.style.getPropertyValue('--tl-bottom-inset') || '').trim()
        : typeof mount.style?.['--tl-bottom-inset'] === 'string'
          ? mount.style['--tl-bottom-inset'].trim()
          : '';
    if (mountInset) {
      setRootBottomInset(null);
      return;
    }
    const bmVisible =
      Boolean(bm) &&
      bm.isConnected !== false &&
      !bm.hidden &&
      bm.style?.display !== 'none';
    if (bmVisible) {
      const rectH =
        typeof bm.getBoundingClientRect === 'function'
          ? Number(bm.getBoundingClientRect()?.height)
          : NaN;
      const offH = Number(bm.offsetHeight);
      const rawH =
        Number.isFinite(rectH) && rectH > 0
          ? rectH
          : Number.isFinite(offH) && offH > 0
            ? offH
            : 44;
      setRootBottomInset(`${Math.max(44, Math.ceil(rawH)) + 8}px`);
    } else {
      setRootBottomInset(null);
    }
  };
  if (typeof MutationObserver === 'function') {
    try {
      bottomMo = new MutationObserver(() => syncBottomOffset());
      bottomMo.observe(mount, {childList: true, attributes: true, attributeFilter: ['style']});
      cleanups.push(() => {
        bottomMo?.disconnect?.();
        bottomMo = null;
        observedBm = null;
      });
    } catch {
      bottomMo = null;
    }
  }
  syncBottomOffset();

  const placeTick = (
    // tslint:disable-next-line:no-any
    el: any,
    hour: number | null,
    label: string,
  ) => {
    if (!el?.style) return;
    if (hour === null || !Number.isFinite(hour)) {
      el.style.display = 'none';
      return;
    }
    const pct = (((hour % 24) + 24) % 24) / 24 * 100;
    el.style.display = 'block';
    el.style.left = `${pct.toFixed(2)}%`;
    el.title = `${label} ${formatHourHHMM(hour)}`;
  };

  return {
    root,
    mount,
    sync(snap: DaylightControlsSnapshot) {
      if (disposed) return;
      syncBottomOffset();
      setAttr(root, 'data-tl-daylight-controls', snap.mode);
      if (dateGroup.style) {
        dateGroup.style.display = snap.mode === 'compact' ? 'none' : 'flex';
      }
      const hr = Number.isFinite(snap.state.hour) ? ((snap.state.hour % 24) + 24) % 24 : 12;
      const hrStr = (Math.round(hr * 20) / 20).toFixed(2);
      if (slider.value !== hrStr) slider.value = hrStr;
      if (!dirty) lastSliderVal = hrStr;
      const hhmm = formatHourHHMM(hr);
      timeEl.textContent = hhmm;
      setAttr(slider, 'aria-valuetext', hhmm);
      const elDeg = Number.isFinite(snap.state.solarElevationDeg)
        ? snap.state.solarElevationDeg
        : snap.state.elevationDeg;
      const azDeg = Number.isFinite(snap.state.solarAzimuthDeg)
        ? snap.state.solarAzimuthDeg
        : snap.state.sunAzimuthDeg;
      solarEl.textContent = `${elDeg.toFixed(1)}° ${formatCompassDirection(azDeg)}`;

      let events: SolarEvents | null = null;
      if (snap.solar && Number.isFinite(snap.solar.latitude)) {
        events = solveSolarEvents(
          snap.solar.latitude,
          snap.solar.date,
          snap.solar.northYawDeg,
          snap.solar.longitude,
          snap.solar.tzOffsetHours,
        );
      }
      if (events) {
        const rawDate = typeof snap.solar?.date === 'string' ? snap.solar.date.trim() : '';
        const iso = isValidIsoDate(rawDate) ? rawDate : isoDateFromDayOfYear(events.dayOfYear);
        if (dateInput.value !== iso) dateInput.value = iso;
        seasonEl.textContent = formatSolarSeason(events.dayOfYear, snap.solar!.latitude);
        placeTick(sunriseTick, events.sunrise, 'Sunrise');
        placeTick(sunsetTick, events.sunset, 'Sunset');
        if (polarEl.style) {
          if (events.polarState === 'polar-day') {
            polarEl.textContent = 'Polar Day';
            polarEl.style.display = 'inline-block';
          } else if (events.polarState === 'polar-night') {
            polarEl.textContent = 'Polar Night';
            polarEl.style.display = 'inline-block';
          } else {
            polarEl.textContent = '';
            polarEl.style.display = 'none';
          }
        }
      } else {
        if (!dateInput.value) dateInput.value = '2026-06-21';
        seasonEl.textContent = formatSolarSeason(172, 37.7749);
        placeTick(sunriseTick, 6.0, 'Sunrise');
        placeTick(sunsetTick, 18.0, 'Sunset');
        if (polarEl.style) {
          polarEl.textContent = '';
          polarEl.style.display = 'none';
        }
      }

      const normEv =
        snap.activeEvent === 'noon' || snap.activeEvent === 'day'
          ? 'midday'
          : snap.activeEvent === 'golden-hour-evening'
            ? 'golden-hour'
            : snap.activeEvent === 'blue-hour-evening'
              ? 'blue-hour'
              : snap.activeEvent;
      for (const [key, btn] of chipBtns) {
        const active = normEv === key;
        setAttr(btn, 'aria-pressed', active ? 'true' : 'false');
        setStyle(btn, chipStyle(active));
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const fn of cleanups) fn();
      cleanups.length = 0;
      if (typeof root.remove === 'function') {
        root.remove();
      } else if (root.parentNode && typeof root.parentNode.removeChild === 'function') {
        root.parentNode.removeChild(root);
      }
    },
  };
}
