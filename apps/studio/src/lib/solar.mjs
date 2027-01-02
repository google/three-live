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
 * Pure solar time formatting and sunrise/sunset helpers shared across
 * Web, Android, and iOS.
 */

export function localTzOffsetHours() {
  const h = -new Date().getTimezoneOffset() / 60;
  return h === 0 ? 0 : h;
}

export function formatHour(h) {
  const clamped = ((Number(h) % 24) + 24) % 24;
  const hh = Math.floor(clamped);
  const mm = Math.round((clamped - hh) * 60);
  const fh = mm === 60 ? (hh + 1) % 24 : hh;
  const fm = mm === 60 ? 0 : mm;
  return String(fh).padStart(2, '0') + ':' + String(fm).padStart(2, '0');
}

export function computeSunHours(latDeg, lonDeg, tzHours, isoDate) {
  const lat = Math.max(-89, Math.min(89, Number(latDeg) || 0));
  const lon = Number(lonDeg) || 0;
  const tz = Number(tzHours) || 0;
  let doy = 172;
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const dt = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const jan1 = Date.UTC(Number(m[1]), 0, 1);
    doy = Math.floor((dt - jan1) / 86400000) + 1;
  }
  const rad = Math.PI / 180;
  const decl = 23.44 * rad * Math.sin(((2 * Math.PI) / 365) * (doy - 81));
  const cosH = Math.max(
    -1,
    Math.min(1, -Math.tan(lat * rad) * Math.tan(decl) - 0.0145 / (Math.cos(lat * rad) * Math.cos(decl))),
  );
  const halfDay = (Math.acos(cosH) / rad) / 15;
  const solarNoon = 12 + (tz * 15 - lon) / 15;
  const sunrise = Math.max(0.5, Math.min(11.5, solarNoon - halfDay));
  const sunset = Math.max(12.5, Math.min(23.5, solarNoon + halfDay));
  return {
    sunrise,
    sunset,
    sunriseLabel: formatHour(sunrise),
    sunsetLabel: formatHour(sunset),
  };
}

export function seasonIsoDate(monthDay, now = new Date()) {
  const md = String(monthDay || '').trim();
  if (!/^\d{2}-\d{2}$/.test(md)) return '';
  return String(now.getFullYear()).padStart(4, '0') + '-' + md;
}

export function computeSolarDateState(rawDate, solarLatitude, solarLongitude, solarTz, now = new Date()) {
  const raw = String(rawDate || '').trim();
  if (!raw) return null;
  const dateStr = /^\d{2}-\d{2}$/.test(raw) ? seasonIsoDate(raw, now) : raw;
  const latNum = solarLatitude === '' || solarLatitude == null ? NaN : Number(solarLatitude);
  const lonNum = solarLongitude === '' || solarLongitude == null ? NaN : Number(solarLongitude);
  const tzNum = solarTz === '' || solarTz == null ? NaN : Number(solarTz);
  const lat = Number.isFinite(latNum) ? latNum : 37.8;
  const lon = Number.isFinite(lonNum) ? lonNum : -122.25;
  const tz = Number.isFinite(tzNum) ? tzNum : localTzOffsetHours();
  const sun = computeSunHours(lat, lon, tz, dateStr);
  return {
    solarDate: dateStr,
    sunriseHour: sun.sunrise,
    sunsetHour: sun.sunset,
    sunriseLabel: sun.sunriseLabel,
    sunsetLabel: sun.sunsetLabel,
  };
}
