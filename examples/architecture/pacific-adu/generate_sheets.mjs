#!/usr/bin/env node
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
 * Deterministic architectural sheet generator for the synthetic Pacific ADU.
 * Emits five clean CAD-style SVG drawings (A1–A5) matching `cd_manifest.json`.
 * Pass `--render` to rasterize PNGs and a combined PDF (requires ImageMagick
 * `magick` or `convert`). Pass `--svg-only` to write only SVGs (zero deps).
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = path.join(SCRIPT_DIR, 'sheets');

// Shared dimensions (meters) — exact match with cd_manifest.json & pacific_adu.js
const SPEC = {
  w: 8.6, d: 6.2, hw: 4.3, hd: 3.1,
  tExt: 0.20, tInt: 0.14,
  hClg: 2.90, tSlab: 0.25,
  xSleep: 0.80, zBath: 0.20,
  pitchDeg: 14, overhang: 0.55, roofThk: 0.26, wedgeFascia: 0.08,
  lat: 37.77, lon: -122.42, northYawDeg: 0,
};
const OUTER_W = SPEC.w + SPEC.tExt; // 8.80
const OUTER_D = SPEC.d + SPEC.tExt; // 6.40
const ROOF_RISE = OUTER_D * Math.tan((SPEC.pitchDeg * Math.PI) / 180); // ~1.5957 m
const H_NORTH_TOP = SPEC.hClg + SPEC.wedgeFascia + SPEC.roofThk; // ~3.24 m
const H_SOUTH_TOP = H_NORTH_TOP + ROOF_RISE; // ~4.84 m (at south wall face; overhang tip ~4.97 m)

const SHEETS = [
  { id: 'A1', file: 'A1_floor_plan', title: 'FLOOR PLAN — LEVEL 1', scale: '1 : 50 @ 1200×850' },
  { id: 'A2', file: 'A2_elevations_ns', title: 'EXTERIOR ELEVATIONS — SOUTH & NORTH', scale: 'METRIC (m)' },
  { id: 'A3', file: 'A3_elevations_ew', title: 'EXTERIOR ELEVATIONS — EAST & WEST', scale: 'METRIC (m)' },
  { id: 'A4', file: 'A4_section_aa', title: 'TRANSVERSE SECTION A–A (X = +2.00 m)', scale: 'METRIC (m)' },
  { id: 'A5', file: 'A5_schedules_rcp', title: 'REFLECTED CEILING PLAN & SCHEDULES', scale: 'NTS / METRIC' },
];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f2 = (n) => Number(n).toFixed(2);
const f1 = (n) => Number(n).toFixed(1);

function sheetFrame(sheet, body) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="850" viewBox="0 0 1200 850">`,
    `<defs><style>`,
    `text { font-family: "DejaVu Sans", "Liberation Sans", Arial, sans-serif; fill: #111827; }`,
    `.title { font-size: 16px; font-weight: 700; letter-spacing: 0.6px; }`,
    `.sub { font-size: 11px; fill: #374151; }`,
    `.dim { font-size: 11px; font-weight: 600; fill: #1f2937; text-anchor: middle; }`,
    `.room { font-size: 13px; font-weight: 700; fill: #111827; text-anchor: middle; }`,
    `.room-sub { font-size: 10px; fill: #4b5563; text-anchor: middle; }`,
    `.tag { font-size: 10px; font-weight: 700; text-anchor: middle; dominant-baseline: central; }`,
    `.hdr { font-size: 13px; font-weight: 700; fill: #0f172a; }`,
    `.tbl { font-size: 10.5px; fill: #111827; }`,
    `.tbl-h { font-size: 10px; font-weight: 700; fill: #ffffff; }`,
    `</style></defs>`,
    `<rect x="0" y="0" width="1200" height="850" fill="#ffffff"/>`,
    `<rect x="18" y="18" width="1164" height="814" fill="none" stroke="#111827" stroke-width="2"/>`,
    `<rect x="24" y="24" width="1152" height="802" fill="none" stroke="#374151" stroke-width="0.8"/>`,
    body,
    // Title block (bottom strip)
    `<rect x="24" y="772" width="1152" height="54" fill="#f8fafc" stroke="#111827" stroke-width="1.2"/>`,
    `<line x1="290" y1="772" x2="290" y2="826" stroke="#111827" stroke-width="1"/>`,
    `<line x1="820" y1="772" x2="820" y2="826" stroke="#111827" stroke-width="1"/>`,
    `<line x1="1060" y1="772" x2="1060" y2="826" stroke="#111827" stroke-width="1"/>`,
    `<text x="40" y="796" class="title">PACIFIC ADU</text>`,
    `<text x="40" y="814" class="sub">SYNTHETIC SAMPLE • 8.6 × 6.2 m (53.3 m²)</text>`,
    `<text x="308" y="796" class="title">${esc(sheet.title)}</text>`,
    `<text x="308" y="814" class="sub">DATUM: +X = EAST, -Z = NORTH, +Y = UP (Y = 0.00 m F1 FFE) • REV 1</text>`,
    `<text x="836" y="795" class="sub">SCALE: ${esc(sheet.scale)}</text>`,
    `<text x="836" y="813" class="sub">UNITS: METERS • NORTH YAW: 0°</text>`,
    `<text x="1118" y="806" style="font-size:24px;font-weight:700;text-anchor:middle">${esc(sheet.id)}</text>`,
    `</svg>`,
  ].join('\n');
}

function dimH(x0, x1, y, label, extFromY) {
  const mx = (x0 + x1) / 2;
  const parts = [
    `<line x1="${f1(x0)}" y1="${f1(y)}" x2="${f1(x1)}" y2="${f1(y)}" stroke="#374151" stroke-width="1"/>`,
    `<line x1="${f1(x0 - 4)}" y1="${f1(y + 4)}" x2="${f1(x0 + 4)}" y2="${f1(y - 4)}" stroke="#111827" stroke-width="1.4"/>`,
    `<line x1="${f1(x1 - 4)}" y1="${f1(y + 4)}" x2="${f1(x1 + 4)}" y2="${f1(y - 4)}" stroke="#111827" stroke-width="1.4"/>`,
    `<rect x="${f1(mx - 22)}" y="${f1(y - 16)}" width="44" height="14" fill="#ffffff"/>`,
    `<text x="${f1(mx)}" y="${f1(y - 5)}" class="dim">${esc(label)}</text>`,
  ];
  if (extFromY != null) {
    parts.unshift(
      `<line x1="${f1(x0)}" y1="${f1(extFromY)}" x2="${f1(x0)}" y2="${f1(y + (y < extFromY ? -6 : 6))}" stroke="#9ca3af" stroke-width="0.7"/>`,
      `<line x1="${f1(x1)}" y1="${f1(extFromY)}" x2="${f1(x1)}" y2="${f1(y + (y < extFromY ? -6 : 6))}" stroke="#9ca3af" stroke-width="0.7"/>`,
    );
  }
  return parts.join('');
}

function dimV(x, y0, y1, label, extFromX) {
  const my = (y0 + y1) / 2;
  const parts = [
    `<line x1="${f1(x)}" y1="${f1(y0)}" x2="${f1(x)}" y2="${f1(y1)}" stroke="#374151" stroke-width="1"/>`,
    `<line x1="${f1(x - 4)}" y1="${f1(y0 + 4)}" x2="${f1(x + 4)}" y2="${f1(y0 - 4)}" stroke="#111827" stroke-width="1.4"/>`,
    `<line x1="${f1(x - 4)}" y1="${f1(y1 + 4)}" x2="${f1(x + 4)}" y2="${f1(y1 - 4)}" stroke="#111827" stroke-width="1.4"/>`,
    `<rect x="${f1(x - 24)}" y="${f1(my - 7)}" width="48" height="14" fill="#ffffff"/>`,
    `<text x="${f1(x)}" y="${f1(my + 4)}" class="dim">${esc(label)}</text>`,
  ];
  if (extFromX != null) {
    parts.unshift(
      `<line x1="${f1(extFromX)}" y1="${f1(y0)}" x2="${f1(x + (x < extFromX ? -6 : 6))}" y2="${f1(y0)}" stroke="#9ca3af" stroke-width="0.7"/>`,
      `<line x1="${f1(extFromX)}" y1="${f1(y1)}" x2="${f1(x + (x < extFromX ? -6 : 6))}" y2="${f1(y1)}" stroke="#9ca3af" stroke-width="0.7"/>`,
    );
  }
  return parts.join('');
}

function tagCircle(x, y, label, stroke = '#0369a1') {
  return `<circle cx="${f1(x)}" cy="${f1(y)}" r="12" fill="#ffffff" stroke="${stroke}" stroke-width="1.4"/><text x="${f1(x)}" y="${f1(y)}" class="tag" fill="${stroke}">${esc(label)}</text>`;
}

function tagHex(x, y, label, stroke = '#b45309') {
  const r = 13;
  const pts = Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i;
    return `${f1(x + r * Math.cos(a))},${f1(y + r * Math.sin(a))}`;
  }).join(' ');
  return `<polygon points="${pts}" fill="#ffffff" stroke="${stroke}" stroke-width="1.4"/><text x="${f1(x)}" y="${f1(y)}" class="tag" fill="${stroke}">${esc(label)}</text>`;
}

function renderA1(sheet) {
  // Exact 80 px/m centered at (608, 426) — matches cd_manifest.json registration:
  // p0 (-4.3, -3.1) -> (264, 178); p1 (4.3, 3.1) -> (952, 674)
  const S = 80;
  const CX = 608;
  const CZ = 426;
  const px = (x) => CX + x * S;
  const pz = (z) => CZ + z * S;
  const out = [];

  // Roof overhang dashed line
  const ox0 = px(-SPEC.hw - SPEC.tExt / 2 - SPEC.overhang);
  const oz0 = pz(-SPEC.hd - SPEC.tExt / 2 - SPEC.overhang);
  const ow = (OUTER_W + 2 * SPEC.overhang) * S;
  const od = (OUTER_D + 2 * SPEC.overhang) * S;
  out.push(`<rect x="${f1(ox0)}" y="${f1(oz0)}" width="${f1(ow)}" height="${f1(od)}" fill="none" stroke="#94a3b8" stroke-width="1" stroke-dasharray="6,4"/>`);

  // Floor tint + bath tile tint
  out.push(`<rect x="${f1(px(-4.2))}" y="${f1(pz(-3.0))}" width="${f1(8.4 * S)}" height="${f1(6.0 * S)}" fill="#fdfcf9"/>`);
  out.push(`<rect x="${f1(px(0.87))}" y="${f1(pz(0.27))}" width="${f1(3.33 * S)}" height="${f1(2.73 * S)}" fill="#f1f5f9"/>`);

  // Entry deck
  out.push(`<rect x="${f1(px(-3.6))}" y="${f1(pz(3.2))}" width="${f1(3.0 * S)}" height="${f1(1.1 * S)}" fill="#fef3c7" stroke="#78350f" stroke-width="1.2"/>`);
  for (let i = 1; i <= 5; i++) {
    const yy = pz(3.2 + i * (1.1 / 6));
    out.push(`<line x1="${f1(px(-3.6))}" y1="${f1(yy)}" x2="${f1(px(-0.6))}" y2="${f1(yy)}" stroke="#d97706" stroke-width="0.6" stroke-opacity="0.5"/>`);
  }
  out.push(`<text x="${f1(px(-2.1))}" y="${f1(pz(3.8))}" class="room-sub">ENTRY DECK 3.0 × 1.1 m</text>`);

  // Built-in millwork & dashed furniture footprints
  out.push(`<rect x="${f1(px(-3.4))}" y="${f1(pz(-3.0))}" width="${f1(3.4 * S)}" height="${f1(0.62 * S)}" fill="#e5e7eb" stroke="#4b5563" stroke-width="1"/>`);
  out.push(`<text x="${f1(px(-1.7))}" y="${f1(pz(-2.65))}" class="room-sub">KITCHEN 3.4 m</text>`);
  out.push(`<rect x="${f1(px(1.8))}" y="${f1(pz(2.46))}" width="${f1(1.4 * S)}" height="${f1(0.54 * S)}" fill="#e5e7eb" stroke="#4b5563" stroke-width="1"/>`);
  out.push(`<text x="${f1(px(2.5))}" y="${f1(pz(2.77))}" class="room-sub">VANITY</text>`);
  // Sofa (-3.25, 0.1) size 0.95 x 2.1
  out.push(`<rect x="${f1(px(-3.725))}" y="${f1(pz(-0.95))}" width="${f1(0.95 * S)}" height="${f1(2.1 * S)}" fill="none" stroke="#64748b" stroke-width="1.2" stroke-dasharray="5,3"/>`);
  out.push(`<text x="${f1(px(-3.25))}" y="${f1(pz(0.14))}" class="room-sub">SOFA</text>`);
  // Bed (2.9, -1.6) size 1.6 x 2.05
  out.push(`<rect x="${f1(px(2.1))}" y="${f1(pz(-2.625))}" width="${f1(1.6 * S)}" height="${f1(2.05 * S)}" fill="none" stroke="#64748b" stroke-width="1.2" stroke-dasharray="5,3"/>`);
  out.push(`<text x="${f1(px(2.9))}" y="${f1(pz(-1.95))}" class="room-sub">QUEEN BED</text>`);

  // Solid wall poché (with opening gaps cut out cleanly)
  const wallRect = (x0, z0, x1, z1) =>
    out.push(`<rect x="${f1(px(x0))}" y="${f1(pz(z0))}" width="${f1((x1 - x0) * S)}" height="${f1((z1 - z0) * S)}" fill="#1f2937" stroke="#0f172a" stroke-width="0.8"/>`);
  // North wall (W1: -2.60..-0.80)
  wallRect(-4.4, -3.2, -2.6, -3.0);
  wallRect(-0.8, -3.2, 4.4, -3.0);
  // South wall (D1: -2.625..-1.575, W2: -1.20..0.40)
  wallRect(-4.4, 3.0, -2.625, 3.2);
  wallRect(-1.575, 3.0, -1.20, 3.2);
  wallRect(0.40, 3.0, 4.4, 3.2);
  // West wall (solid)
  wallRect(-4.4, -3.2, -4.2, 3.2);
  // East wall (W3: -2.15..-0.75, W4: 1.15..2.15)
  wallRect(4.2, -3.2, 4.4, -2.15);
  wallRect(4.2, -0.75, 4.4, 1.15);
  wallRect(4.2, 2.15, 4.4, 3.2);
  // Sleep partition x=0.80 (0.73..0.87), D2: -1.375..-0.425
  wallRect(0.73, -3.0, 0.87, -1.375);
  wallRect(0.73, -0.425, 0.87, 3.0);
  // Bath partition z=0.20 (0.13..0.27), D3: 2.125..2.975
  wallRect(0.87, 0.13, 2.125, 0.27);
  wallRect(2.975, 0.13, 4.2, 0.27);

  // Windows (double-line glazing)
  const winH = (x0, x1, z) => {
    out.push(`<rect x="${f1(px(x0))}" y="${f1(pz(z - 0.1))}" width="${f1((x1 - x0) * S)}" height="${f1(0.2 * S)}" fill="#e0f2fe" stroke="#0369a1" stroke-width="1.2"/>`);
    out.push(`<line x1="${f1(px(x0))}" y1="${f1(pz(z))}" x2="${f1(px(x1))}" y2="${f1(pz(z))}" stroke="#0284c7" stroke-width="1.6"/>`);
  };
  const winV = (x, z0, z1) => {
    out.push(`<rect x="${f1(px(x - 0.1))}" y="${f1(pz(z0))}" width="${f1(0.2 * S)}" height="${f1((z1 - z0) * S)}" fill="#e0f2fe" stroke="#0369a1" stroke-width="1.2"/>`);
    out.push(`<line x1="${f1(px(x))}" y1="${f1(pz(z0))}" x2="${f1(px(x))}" y2="${f1(pz(z1))}" stroke="#0284c7" stroke-width="1.6"/>`);
  };
  winH(-2.6, -0.8, -3.1);
  winH(-1.2, 0.4, 3.1);
  winV(4.3, -2.15, -0.75);
  winV(4.3, 1.15, 2.15);

  // Doors: D1 swing (hinge -2.625, 3.0, inward North -Z, r=1.05)
  const r1 = 1.05 * S;
  out.push(`<line x1="${f1(px(-2.625))}" y1="${f1(pz(3.0))}" x2="${f1(px(-2.625))}" y2="${f1(pz(3.0 - 1.05))}" stroke="#92400e" stroke-width="2.4"/>`);
  out.push(`<path d="M ${f1(px(-2.625))} ${f1(pz(1.95))} A ${f1(r1)} ${f1(r1)} 0 0 1 ${f1(px(-1.575))} ${f1(pz(3.0))}" fill="none" stroke="#b45309" stroke-width="1.1" stroke-dasharray="4,3"/>`);
  // D2 swing (hinge 0.87, -1.375, inward East +X, r=0.95)
  const r2 = 0.95 * S;
  out.push(`<line x1="${f1(px(0.87))}" y1="${f1(pz(-1.375))}" x2="${f1(px(0.87 + 0.95))}" y2="${f1(pz(-1.375))}" stroke="#92400e" stroke-width="2.4"/>`);
  out.push(`<path d="M ${f1(px(1.82))} ${f1(pz(-1.375))} A ${f1(r2)} ${f1(r2)} 0 0 1 ${f1(px(0.87))} ${f1(pz(-0.425))}" fill="none" stroke="#b45309" stroke-width="1.1" stroke-dasharray="4,3"/>`);
  // D3 pocket (2.125..2.975, slides East +X into 2.975..3.825)
  out.push(`<line x1="${f1(px(2.125))}" y1="${f1(pz(0.20))}" x2="${f1(px(2.975))}" y2="${f1(pz(0.20))}" stroke="#b45309" stroke-width="2.4"/>`);
  out.push(`<rect x="${f1(px(2.975))}" y="${f1(pz(0.165))}" width="${f1(0.85 * S)}" height="${f1(0.07 * S)}" fill="#fef3c7" stroke="#f59e0b" stroke-width="1" stroke-dasharray="3,2"/>`);
  out.push(`<line x1="${f1(px(2.55))}" y1="${f1(pz(0.45))}" x2="${f1(px(3.55))}" y2="${f1(pz(0.45))}" stroke="#059669" stroke-width="1.6"/>`);
  out.push(`<polygon points="${f1(px(3.60))},${f1(pz(0.45))} ${f1(px(3.45))},${f1(pz(0.39))} ${f1(px(3.45))},${f1(pz(0.51))}" fill="#059669"/>`);
  out.push(`<text x="${f1(px(3.10))}" y="${f1(pz(0.62))}" class="room-sub" fill="#047857">POCKET → +X</text>`);

  // Tags
  out.push(tagCircle(px(-1.7), pz(-3.48), 'W1'));
  out.push(tagCircle(px(-0.4), pz(3.48), 'W2'));
  out.push(tagCircle(px(4.72), pz(-1.45), 'W3'));
  out.push(tagCircle(px(4.72), pz(1.65), 'W4'));
  out.push(tagHex(px(-2.1), pz(2.45), 'D1'));
  out.push(tagHex(px(1.30), pz(-0.90), 'D2'));
  out.push(tagHex(px(2.55), pz(-0.18), 'D3'));

  // Room labels (offset clear of Section A-A cut at X = 2.00 m)
  out.push(`<text x="${f1(px(-1.4))}" y="${f1(pz(-0.05))}" class="room">LIVING &amp; KITCHEN</text>`);
  out.push(`<text x="${f1(px(-1.4))}" y="${f1(pz(0.18))}" class="room-sub">4.93 × 6.00 m (29.6 m²)</text>`);
  out.push(`<text x="${f1(px(3.05))}" y="${f1(pz(-0.92))}" class="room">BEDROOM</text>`);
  out.push(`<text x="${f1(px(3.05))}" y="${f1(pz(-0.70))}" class="room-sub">3.33 × 3.13 m (10.4 m²)</text>`);
  out.push(`<text x="${f1(px(3.05))}" y="${f1(pz(1.48))}" class="room">BATH</text>`);
  out.push(`<text x="${f1(px(3.05))}" y="${f1(pz(1.70))}" class="room-sub">3.33 × 2.73 m (9.1 m²)</text>`);

  // Section cut A-A marker (X = +2.00 m)
  out.push(`<line x1="${f1(px(2.0))}" y1="${f1(pz(-3.65))}" x2="${f1(px(2.0))}" y2="${f1(pz(3.65))}" stroke="#dc2626" stroke-width="1" stroke-dasharray="10,4,2,4"/>`);
  out.push(`<circle cx="${f1(px(2.0))}" cy="${f1(pz(-3.78))}" r="11" fill="#dc2626"/><text x="${f1(px(2.0))}" y="${f1(pz(-3.78))}" class="tag" fill="#ffffff">A</text>`);
  out.push(`<circle cx="${f1(px(2.0))}" cy="${f1(pz(3.78))}" r="11" fill="#dc2626"/><text x="${f1(px(2.0))}" y="${f1(pz(3.78))}" class="tag" fill="#ffffff">A</text>`);

  // Registration fiducials at NW (-4.3,-3.1) and SE (4.3,3.1) centerlines
  for (const [wx, wz] of [[-4.3, -3.1], [4.3, 3.1]]) {
    const fx = px(wx), fz = pz(wz);
    out.push(`<circle cx="${f1(fx)}" cy="${f1(fz)}" r="6" fill="none" stroke="#dc2626" stroke-width="1.2"/>`);
    out.push(`<line x1="${f1(fx - 10)}" y1="${f1(fz)}" x2="${f1(fx + 10)}" y2="${f1(fz)}" stroke="#dc2626" stroke-width="1"/>`);
    out.push(`<line x1="${f1(fx)}" y1="${f1(fz - 10)}" x2="${f1(fx)}" y2="${f1(fz + 10)}" stroke="#dc2626" stroke-width="1"/>`);
  }

  // Dimension chains (outer-to-outer + interior clear)
  out.push(dimH(px(-4.4), px(4.4), 76, '8.80', pz(-3.2)));
  out.push(dimH(px(-4.2), px(0.73), 108, '4.93', pz(-3.0)));
  out.push(dimH(px(0.87), px(4.2), 108, '3.33', pz(-3.0)));
  out.push(dimV(145, pz(-3.2), pz(3.2), '6.40', px(-4.4)));
  out.push(dimV(192, pz(-3.0), pz(3.0), '6.00', px(-4.2)));
  out.push(dimV(1035, pz(-3.0), pz(0.13), '3.13', px(4.2)));
  out.push(dimV(1035, pz(0.27), pz(3.0), '2.73', px(4.2)));
  out.push(dimV(1088, pz(-3.2), pz(3.2), '6.40', px(4.4)));

  // North arrow (top right) & metric scale bar (bottom left)
  out.push(`<g transform="translate(1115, 108)"><circle r="28" fill="none" stroke="#111827" stroke-width="1.4"/><polygon points="0,-24 -8,8 0,2 8,8" fill="#111827"/><text y="-32" class="dim">N (-Z)</text></g>`);
  out.push(`<g transform="translate(56, 725)"><text x="0" y="-8" class="sub">SCALE BAR (m)</text>`);
  for (let i = 0; i < 4; i++) {
    out.push(`<rect x="${i * 40}" y="0" width="40" height="8" fill="${i % 2 === 0 ? '#111827' : '#ffffff'}" stroke="#111827" stroke-width="1"/>`);
    out.push(`<text x="${i * 40}" y="22" class="sub">${i * 0.5}</text>`);
  }
  out.push(`<text x="160" y="22" class="sub">2.0 m</text></g>`);

  // Wall-thickness legend (right-aligned inside border)
  out.push(`<text x="1158" y="748" class="sub" text-anchor="end">EXT WALL: 0.20 m • INT WALL: 0.14 m • SHED ROOF 14° (HIGH SOUTH +Z)</text>`);
  return sheetFrame(sheet, out.join('\n'));
}

function drawElevation(x0, yBase, widthM, scale, label, drawFn) {
  const out = [];
  const ex = (u) => x0 + (u + widthM / 2) * scale;
  const ey = (y) => yBase - y * scale;
  // Ground line
  out.push(`<line x1="${f1(x0 - 55)}" y1="${f1(ey(-SPEC.tSlab))}" x2="${f1(x0 + widthM * scale + 55)}" y2="${f1(ey(-SPEC.tSlab))}" stroke="#111827" stroke-width="2"/>`);
  // Slab
  out.push(`<rect x="${f1(ex(-widthM / 2))}" y="${f1(ey(0))}" width="${f1(widthM * scale)}" height="${f1(SPEC.tSlab * scale)}" fill="#d1d5db" stroke="#111827" stroke-width="1.2"/>`);
  drawFn(out, ex, ey);
  // Datum markers on right (clear of roof overhang at any scale)
  const datumEndX = x0 + widthM * scale + SPEC.overhang * scale + 12;
  for (const [yy, txt] of [[0, 'FFE 0.00'], [SPEC.hClg, 'CLG +2.90'], [H_NORTH_TOP, `N ROOF +${f2(H_NORTH_TOP)}`], [H_SOUTH_TOP, `S ROOF +${f2(H_SOUTH_TOP)}`]]) {
    const ry = ey(yy);
    out.push(`<line x1="${f1(x0 - 16)}" y1="${f1(ry)}" x2="${f1(datumEndX)}" y2="${f1(ry)}" stroke="#94a3b8" stroke-width="0.7" stroke-dasharray="4,3"/>`);
    out.push(`<text x="${f1(datumEndX + 6)}" y="${f1(ry + 3)}" class="sub">${txt}</text>`);
  }
  out.push(`<text x="${f1(x0 + (widthM * scale) / 2)}" y="${f1(yBase + 38)}" class="hdr" text-anchor="middle">${esc(label)}</text>`);
  return out.join('\n');
}

function renderA2(sheet) {
  const S = 56;
  const x0 = 288;
  const ohDrop = SPEC.overhang * Math.tan((SPEC.pitchDeg * Math.PI) / 180);
  const south = drawElevation(x0, 330, OUTER_W, S, '1. SOUTH ELEVATION (FRONT, LOOKING -Z)', (out, ex, ey) => {
    const hHigh = SPEC.hClg + SPEC.wedgeFascia + ROOF_RISE;
    const southTop = H_SOUTH_TOP + ohDrop;
    const southFasciaBot = southTop - SPEC.roofThk;
    out.push(`<rect x="${f1(ex(-4.4))}" y="${f1(ey(hHigh))}" width="${f1(OUTER_W * S)}" height="${f1(hHigh * S)}" fill="#f5f2eb" stroke="#111827" stroke-width="1.5"/>`);
    // Visible underside soffit of the rising south overhang between wall top (hHigh) and fascia bottom
    out.push(`<rect x="${f1(ex(-4.4 - SPEC.overhang))}" y="${f1(ey(southFasciaBot))}" width="${f1((OUTER_W + 2 * SPEC.overhang) * S)}" height="${f1((southFasciaBot - hHigh) * S)}" fill="#94a3b8" stroke="#1e293b" stroke-width="1"/>`);
    out.push(`<rect x="${f1(ex(-4.4 - SPEC.overhang))}" y="${f1(ey(southTop))}" width="${f1((OUTER_W + 2 * SPEC.overhang) * S)}" height="${f1(SPEC.roofThk * S)}" fill="#334155" stroke="#0f172a" stroke-width="1.5"/>`);
    // Entry deck
    out.push(`<rect x="${f1(ex(-3.6))}" y="${f1(ey(-0.03))}" width="${f1(3.0 * S)}" height="${f1(0.22 * S)}" fill="#b45309" stroke="#451a03" stroke-width="1"/>`);
    // D1 (-2.1, w=1.05, h=2.15)
    out.push(`<rect x="${f1(ex(-2.625))}" y="${f1(ey(2.15))}" width="${f1(1.05 * S)}" height="${f1(2.15 * S)}" fill="#b68d63" stroke="#111827" stroke-width="1.5"/>`);
    out.push(`<rect x="${f1(ex(-2.45))}" y="${f1(ey(1.98))}" width="${f1(0.70 * S)}" height="${f1(0.95 * S)}" fill="#bae6fd" stroke="#0369a1" stroke-width="1"/>`);
    out.push(tagHex(ex(-2.1), ey(2.45), 'D1'));
    // W2 (-0.4, w=1.60, sill=0.75, h=1.55)
    out.push(`<rect x="${f1(ex(-1.2))}" y="${f1(ey(2.30))}" width="${f1(1.60 * S)}" height="${f1(1.55 * S)}" fill="#bae6fd" stroke="#1e293b" stroke-width="2"/>`);
    out.push(`<line x1="${f1(ex(-0.4))}" y1="${f1(ey(0.75))}" x2="${f1(ex(-0.4))}" y2="${f1(ey(2.30))}" stroke="#1e293b" stroke-width="1.5"/>`);
    out.push(tagCircle(ex(-0.4), ey(2.60), 'W2'));
  });
  const north = drawElevation(x0, 698, OUTER_W, S, '2. NORTH ELEVATION (REAR, LOOKING +Z)', (out, ex, ey) => {
    const hLow = SPEC.hClg + SPEC.wedgeFascia;
    const northBot = hLow - ohDrop;
    const northTop = northBot + SPEC.roofThk;
    const southTop = H_SOUTH_TOP + ohDrop;
    out.push(`<rect x="${f1(ex(-4.4))}" y="${f1(ey(hLow))}" width="${f1(OUTER_W * S)}" height="${f1(hLow * S)}" fill="#f5f2eb" stroke="#111827" stroke-width="1.5"/>`);
    // Sloped roof visible from north overhang tip up to south ridge tip
    out.push(`<rect x="${f1(ex(-4.4 - SPEC.overhang))}" y="${f1(ey(southTop))}" width="${f1((OUTER_W + 2 * SPEC.overhang) * S)}" height="${f1((southTop - northBot) * S)}" fill="#475569" stroke="#0f172a" stroke-width="1.4"/>`);
    out.push(`<line x1="${f1(ex(-4.4 - SPEC.overhang))}" y1="${f1(ey(northTop))}" x2="${f1(ex(4.4 + SPEC.overhang))}" y2="${f1(ey(northTop))}" stroke="#0f172a" stroke-width="1.4"/>`);
    // W1 (world x=-1.7 -> looking +Z mirrors left/right to u=+1.7; sill=1.00, h=1.30, head=2.30)
    out.push(`<rect x="${f1(ex(0.8))}" y="${f1(ey(2.30))}" width="${f1(1.80 * S)}" height="${f1(1.30 * S)}" fill="#bae6fd" stroke="#1e293b" stroke-width="2"/>`);
    out.push(tagCircle(ex(1.7), ey(2.60), 'W1'));
  });
  return sheetFrame(sheet, south + '\n' + north);
}

function renderA3(sheet) {
  const S = 52;
  const x0 = 362;
  const east = drawElevation(x0, 326, OUTER_D, S, '1. EAST ELEVATION (LOOKING -X; LEFT = SOUTH +Z, RIGHT = NORTH -Z)', (out, ex, ey) => {
    const hS = SPEC.hClg + 0.08 + ROOF_RISE;
    const hN = SPEC.hClg + 0.08;
    // u = -z, so South (+3.2) is left (-3.2), North (-3.2) is right (+3.2)
    out.push(`<polygon points="${f1(ex(-3.2))},${f1(ey(0))} ${f1(ex(3.2))},${f1(ey(0))} ${f1(ex(3.2))},${f1(ey(hN))} ${f1(ex(-3.2))},${f1(ey(hS))}" fill="#f5f2eb" stroke="#111827" stroke-width="1.5"/>`);
    const ohDrop = SPEC.overhang * Math.tan((SPEC.pitchDeg * Math.PI) / 180);
    out.push(`<polygon points="${f1(ex(-3.2 - SPEC.overhang))},${f1(ey(hS + ohDrop))} ${f1(ex(3.2 + SPEC.overhang))},${f1(ey(hN - ohDrop))} ${f1(ex(3.2 + SPEC.overhang))},${f1(ey(hN - ohDrop + SPEC.roofThk))} ${f1(ex(-3.2 - SPEC.overhang))},${f1(ey(hS + ohDrop + SPEC.roofThk))}" fill="#334155" stroke="#0f172a" stroke-width="1.5"/>`);
    // W3 (z=-1.45 -> u=+1.45, w=1.4, sill=0.9, h=1.3)
    out.push(`<rect x="${f1(ex(0.75))}" y="${f1(ey(2.20))}" width="${f1(1.40 * S)}" height="${f1(1.30 * S)}" fill="#bae6fd" stroke="#1e293b" stroke-width="2"/>`);
    out.push(tagCircle(ex(1.45), ey(2.50), 'W3'));
    // W4 (z=+1.65 -> u=-1.65, w=1.0, sill=1.4, h=0.9)
    out.push(`<rect x="${f1(ex(-2.15))}" y="${f1(ey(2.30))}" width="${f1(1.00 * S)}" height="${f1(0.90 * S)}" fill="#bae6fd" stroke="#1e293b" stroke-width="2"/>`);
    out.push(tagCircle(ex(-1.65), ey(2.60), 'W4'));
    out.push(`<text x="${f1(ex(-0.2))}" y="${f1(ey(hS - 0.1))}" class="sub">14° SHED</text>`);
  });
  const west = drawElevation(x0, 698, OUTER_D, S, '2. WEST ELEVATION (LOOKING +X; LEFT = NORTH -Z, RIGHT = SOUTH +Z)', (out, ex, ey) => {
    const hS = SPEC.hClg + 0.08 + ROOF_RISE;
    const hN = SPEC.hClg + 0.08;
    const ohDrop = SPEC.overhang * Math.tan((SPEC.pitchDeg * Math.PI) / 180);
    out.push(`<polygon points="${f1(ex(-3.2))},${f1(ey(0))} ${f1(ex(3.2))},${f1(ey(0))} ${f1(ex(3.2))},${f1(ey(hS))} ${f1(ex(-3.2))},${f1(ey(hN))}" fill="#f5f2eb" stroke="#111827" stroke-width="1.5"/>`);
    out.push(`<polygon points="${f1(ex(-3.2 - SPEC.overhang))},${f1(ey(hN - ohDrop))} ${f1(ex(3.2 + SPEC.overhang))},${f1(ey(hS + ohDrop))} ${f1(ex(3.2 + SPEC.overhang))},${f1(ey(hS + ohDrop + SPEC.roofThk))} ${f1(ex(-3.2 - SPEC.overhang))},${f1(ey(hN - ohDrop + SPEC.roofThk))}" fill="#334155" stroke="#0f172a" stroke-width="1.5"/>`);
    out.push(`<text x="${f1(ex(0))}" y="${f1(ey(1.45))}" class="room-sub">SOLID STUCCO WALL (NO OPENINGS)</text>`);
  });
  return sheetFrame(sheet, east + '\n' + west);
}

function renderA4(sheet) {
  const S = 88;
  const x0 = 270;
  const yBase = 600;
  const body = drawElevation(x0, yBase, OUTER_D, S, 'SECTION A–A THROUGH BEDROOM & BATH (LOOKING +X; LEFT = NORTH -Z, RIGHT = SOUTH +Z)', (out, ex, ey) => {
    const hS = SPEC.hClg + 0.08 + ROOF_RISE;
    const hN = SPEC.hClg + 0.08;
    const ohDrop = SPEC.overhang * Math.tan((SPEC.pitchDeg * Math.PI) / 180);
    // Exterior walls cut
    out.push(`<rect x="${f1(ex(-3.2))}" y="${f1(ey(SPEC.hClg))}" width="${f1(0.20 * S)}" height="${f1(SPEC.hClg * S)}" fill="#1f2937"/>`);
    out.push(`<rect x="${f1(ex(3.0))}" y="${f1(ey(SPEC.hClg))}" width="${f1(0.20 * S)}" height="${f1(SPEC.hClg * S)}" fill="#1f2937"/>`);
    // Flat ceiling slab
    out.push(`<rect x="${f1(ex(-3.2))}" y="${f1(ey(SPEC.hClg + 0.04))}" width="${f1(OUTER_D * S)}" height="${f1(0.04 * S)}" fill="#374151"/>`);
    // Attic wedge + roof deck
    out.push(`<polygon points="${f1(ex(-3.2))},${f1(ey(SPEC.hClg + 0.04))} ${f1(ex(3.2))},${f1(ey(SPEC.hClg + 0.04))} ${f1(ex(3.2))},${f1(ey(hS))} ${f1(ex(-3.2))},${f1(ey(hN))}" fill="#e2e8f0" stroke="#111827" stroke-width="1.2"/>`);
    out.push(`<polygon points="${f1(ex(-3.2 - SPEC.overhang))},${f1(ey(hN - ohDrop))} ${f1(ex(3.2 + SPEC.overhang))},${f1(ey(hS + ohDrop))} ${f1(ex(3.2 + SPEC.overhang))},${f1(ey(hS + ohDrop + SPEC.roofThk))} ${f1(ex(-3.2 - SPEC.overhang))},${f1(ey(hN - ohDrop + SPEC.roofThk))}" fill="#334155" stroke="#0f172a" stroke-width="1.5"/>`);
    // Bath partition at z = +0.20 (0.13..0.27)
    out.push(`<rect x="${f1(ex(0.13))}" y="${f1(ey(SPEC.hClg))}" width="${f1(0.14 * S)}" height="${f1(SPEC.hClg * S)}" fill="#1f2937"/>`);
    out.push(`<text x="${f1(ex(-1.45))}" y="${f1(ey(1.45))}" class="room">BEDROOM</text>`);
    out.push(`<text x="${f1(ex(1.65))}" y="${f1(ey(1.45))}" class="room">BATH</text>`);
    out.push(`<text x="${f1(ex(1.0))}" y="${f1(ey(3.35))}" class="room-sub">VENTED ROOF PLENUM (14°)</text>`);
    // Vertical dimensions
    out.push(dimV(x0 - 88, ey(SPEC.hClg), ey(0), '2.90', ex(-3.2)));
    out.push(dimV(x0 - 88, ey(0), ey(-SPEC.tSlab), '0.25', ex(-3.2)));
  });
  return sheetFrame(sheet, body);
}

function table(x, y, cols, rows, title) {
  const out = [`<text x="${x}" y="${y - 8}" class="hdr">${esc(title)}</text>`];
  const totalW = cols.reduce((a, c) => a + c.w, 0);
  out.push(`<rect x="${x}" y="${y}" width="${totalW}" height="22" fill="#0f172a"/>`);
  let cx = x;
  for (const c of cols) {
    out.push(`<text x="${cx + 6}" y="${y + 15}" class="tbl-h">${esc(c.label)}</text>`);
    cx += c.w;
  }
  rows.forEach((r, ri) => {
    const ry = y + 22 + ri * 22;
    out.push(`<rect x="${x}" y="${ry}" width="${totalW}" height="22" fill="${ri % 2 === 0 ? '#ffffff' : '#f8fafc'}" stroke="#cbd5e1" stroke-width="0.6"/>`);
    cx = x;
    cols.forEach((c, ci) => {
      out.push(`<text x="${cx + 6}" y="${ry + 15}" class="tbl">${esc(r[ci])}</text>`);
      cx += c.w;
    });
  });
  return out.join('\n');
}

function renderA5(sheet) {
  const out = [];
  // Left: mini RCP (52 px/m)
  const S = 52;
  const CX = 288;
  const CZ = 270;
  const px = (x) => CX + x * S;
  const pz = (z) => CZ + z * S;
  out.push(`<text x="${CX}" y="68" class="hdr" text-anchor="middle">REFLECTED CEILING PLAN (Y = +2.90 m FLAT)</text>`);
  out.push(`<rect x="${f1(px(-4.4))}" y="${f1(pz(-3.2))}" width="${f1(OUTER_W * S)}" height="${f1(OUTER_D * S)}" fill="#f8fafc" stroke="#111827" stroke-width="4"/>`);
  out.push(`<line x1="${f1(px(0.8))}" y1="${f1(pz(-3.1))}" x2="${f1(px(0.8))}" y2="${f1(pz(3.1))}" stroke="#111827" stroke-width="2.5"/>`);
  out.push(`<line x1="${f1(px(0.8))}" y1="${f1(pz(0.2))}" x2="${f1(px(4.3))}" y2="${f1(pz(0.2))}" stroke="#111827" stroke-width="2.5"/>`);
  for (const [fx, fz, tag, desc, above] of [[-1.8, 0.0, 'L1', 'Pendant', false], [2.5, -1.5, 'L2', 'Pendant', false], [2.5, 2.98, 'L3', 'Wall Sconce', true]]) {
    out.push(`<circle cx="${f1(px(fx))}" cy="${f1(pz(fz))}" r="9" fill="#fef08a" stroke="#ca8a04" stroke-width="1.8"/>`);
    const dy1 = above ? -26 : 22;
    const dy2 = above ? -14 : 34;
    out.push(`<text x="${f1(px(fx))}" y="${f1(pz(fz) + dy1)}" class="dim">${tag} ${desc}</text>`);
    out.push(`<text x="${f1(px(fx))}" y="${f1(pz(fz) + dy2)}" class="room-sub">(${f2(fx)}, ${f2(fz)})</text>`);
  }
  out.push(`<text x="${CX}" y="468" class="sub" text-anchor="middle" style="font-weight:700">NOTE: 3 FIXTURES TOTAL. NO OTHER RECESSED CEILING CANS.</text>`);

  // Schedules on right
  out.push(table(560, 82,
    [{ label: 'TAG', w: 46 }, { label: 'SIZE (W×H)', w: 92 }, { label: 'TYPE', w: 72 }, { label: 'STYLE', w: 80 }, { label: 'OPERATION / DIR', w: 290 }],
    [
      ['D1', '1.05 × 2.15 m', 'Swing', 'Half-lite', 'Front entry (x=-2.10); hinge W, swings -Z (in)'],
      ['D2', '0.95 × 2.10 m', 'Swing', 'Panel-2', 'Bedroom (z=-0.90); hinge N, swings +X (in)'],
      ['D3', '0.85 × 2.10 m', 'Pocket', 'Flush', 'Bath (x=+2.55); slides +X into east cavity'],
    ],
    'DOOR SCHEDULE',
  ));
  out.push(table(560, 210,
    [{ label: 'TAG', w: 46 }, { label: 'SIZE (W×H)', w: 92 }, { label: 'SILL', w: 62 }, { label: 'STYLE', w: 100 }, { label: 'WALL / CENTER', w: 280 }],
    [
      ['W1', '1.80 × 1.30 m', '1.00 m', 'Casement', 'North ext (z=-3.10), center x=-1.70 m'],
      ['W2', '1.60 × 1.55 m', '0.75 m', 'Picture (2×)', 'South ext (z=+3.10), center x=-0.40 m'],
      ['W3', '1.40 × 1.30 m', '0.90 m', 'Double-hung', 'East ext (x=+4.30), center z=-1.45 m'],
      ['W4', '1.00 × 0.90 m', '1.40 m', 'Awning', 'East ext (x=+4.30), center z=+1.65 m'],
    ],
    'WINDOW SCHEDULE',
  ));
  out.push(table(560, 362,
    [{ label: 'CATEGORY', w: 150 }, { label: 'FINISH / MATERIAL', w: 430 }],
    [
      ['Exterior cladding', 'Warm off-white smooth stucco'],
      ['Roofing', 'Dark charcoal standing-seam metal, 14° shed, 0.55 m overhang'],
      ['Windows', 'Dark bronze/aluminum frames, clear low-E glazing (non-shadow-casting)'],
      ['Entry deck', 'Natural cedar planks (3.0 × 1.1 m, -0.03 m top)'],
      ['Interior walls / clg', 'Matte warm white gypsum drywall (flat 2.90 m ceiling)'],
      ['Flooring', 'Natural oak plank (Living/Bed); light gray ceramic tile (Bath)'],
      ['Millwork', 'Natural oak cabinets, white quartz countertops'],
    ],
    'FINISH SCHEDULE',
  ));
  out.push(table(560, 578,
    [{ label: 'TAG', w: 46 }, { label: 'MOUNT', w: 74 }, { label: 'POS (X, Y, Z) m', w: 170 }, { label: 'DESCRIPTION', w: 290 }],
    [
      ['L1', 'Ceiling', '(-1.80, 2.35, 0.00)', 'Living & Kitchen brass pendant'],
      ['L2', 'Ceiling', '(+2.50, 2.40, -1.50)', 'Bedroom Suite brass pendant'],
      ['L3', 'Wall', '(+2.50, 1.85, +2.98)', 'Bath vanity linear sconce (south wall)'],
    ],
    'LIGHTING FIXTURE SCHEDULE',
  ));
  out.push(`<rect x="56" y="510" width="464" height="224" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>`);
  out.push(`<text x="72" y="538" class="hdr">GENERAL &amp; SOLAR NOTES</text>`);
  const notes = [
    '1. Footprint centerline: 8.60 m (E–W) × 6.20 m (N–S).',
    '2. Outer wall-to-wall: 8.80 m × 6.40 m (ext 0.20 m, int 0.14 m).',
    '3. Floor slab: 0.25 m thick (Y = -0.25 to 0.00 m FFE).',
    '4. Interior ceiling: flat at Y = +2.90 m; vented 14° shed roof above.',
    '5. Roof slopes down to North (-Z) and rises toward South (+Z).',
    '6. Synthetic site solar: lat 37.77°, lon -122.42°, northYawDeg = 0°.',
    '7. All coordinates verified against cd_manifest.json.',
  ];
  notes.forEach((n, i) => out.push(`<text x="72" y="${566 + i * 22}" class="tbl">${esc(n)}</text>`));
  return sheetFrame(sheet, out.join('\n'));
}

export function buildSheetSvgs() {
  const renderers = [renderA1, renderA2, renderA3, renderA4, renderA5];
  return SHEETS.map((sheet, i) => ({
    ...sheet,
    svg: renderers[i](sheet) + '\n',
  }));
}

function findBin(names) {
  for (const bin of names) {
    if (!bin) continue;
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      try {
        execFileSync(bin, ['-version'], { stdio: 'ignore' });
        return bin;
      } catch {
        // try next
      }
    }
  }
  return null;
}

function rasterizeSvg(svgPath, pngPath, tools) {
  if (tools.rsvg) {
    execFileSync(tools.rsvg, ['-w', '1200', '-h', '850', '-b', 'white', '-o', pngPath, svgPath]);
  } else if (tools.chrome) {
    execFileSync(tools.chrome, [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-extensions',
      '--hide-scrollbars', '--disable-dev-shm-usage',
      '--window-size=1200,850', '--force-device-scale-factor=1',
      `--screenshot=${pngPath}`, pathToFileURL(path.resolve(svgPath)).href,
    ], { stdio: 'ignore' });
  } else {
    execFileSync(tools.magick, [
      '-density', '120', svgPath,
      '-background', 'white', '-alpha', 'remove', '-alpha', 'off',
      '-resize', '1200x850!', pngPath,
    ]);
  }
  if (tools.magick) {
    execFileSync(tools.magick, [
      pngPath, '-background', 'white', '-alpha', 'remove', '-alpha', 'off',
      '-crop', '1200x850+0+0', '+repage',
      '-strip', '-define', 'png:exclude-chunks=date,time,tEXt,zTXt,iTXt',
      'PNG8:' + pngPath,
    ]);
  }
}

function main() {
  const argv = process.argv.slice(2);
  let outDir = DEFAULT_OUT;
  let render = false;
  let keepSvg = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        console.error('ERROR: --out requires a directory path.');
        process.exit(2);
      }
      outDir = path.resolve(argv[++i]);
    } else if (argv[i] === '--render') render = true;
    else if (argv[i] === '--svg-only') { render = false; keepSvg = true; }
    else if (argv[i] === '--keep-svg') keepSvg = true;
    else {
      console.error(`ERROR: Unknown argument '${argv[i]}'.`);
      process.exit(2);
    }
  }
  let tools = null;
  if (render) {
    tools = {
      rsvg: findBin(['rsvg-convert']),
      chrome: findBin([
        process.env.CHROME_BIN,
        'google-chrome', 'chromium', 'chromium-browser',
        '/usr/bin/google-chrome', '/usr/bin/chromium',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ]),
      magick: findBin(['magick', 'convert']),
    };
    if (!tools.magick) {
      console.error('ImageMagick (`magick` or `convert`) is required for --render (PDF assembly).');
      process.exit(1);
    }
  }
  if (!render) keepSvg = true;
  fs.mkdirSync(outDir, { recursive: true });
  const generated = buildSheetSvgs();
  const svgPaths = [];
  for (const item of generated) {
    const svgPath = path.join(outDir, `${item.file}.svg`);
    fs.writeFileSync(svgPath, item.svg, 'utf8');
    svgPaths.push({ item, svgPath });
  }
  if (render) {
    const pngPaths = [];
    for (const { item, svgPath } of svgPaths) {
      const pngPath = path.join(outDir, `${item.file}.png`);
      rasterizeSvg(svgPath, pngPath, tools);
      pngPaths.push(pngPath);
      if (!keepSvg) fs.unlinkSync(svgPath);
    }
    const pdfPath = path.join(outDir, 'pacific_adu_drawings.pdf');
    execFileSync(tools.magick, [...pngPaths, '-strip', '-compress', 'Zip', pdfPath]);
    // Pin PDF /CreationDate and /ModDate in-place (preserving exact byte length & xref offsets).
    const pdfBuf = fs.readFileSync(pdfPath);
    const pdfLatin = pdfBuf.toString('latin1').replace(
      /(\/(?:CreationDate|ModDate)\s*\()D:\d{14}([^)]*\))/g,
      (_, pre, post) => `${pre}D:20260101000000${post.replace(/\d/g, '0')}`,
    );
    fs.writeFileSync(pdfPath, Buffer.from(pdfLatin, 'latin1'));
    const manifest = {
      id: 'pacific-adu',
      title: 'Pacific ADU (Sample Drawings)',
      description: '5 synthetic architectural sheets (floor plan, elevations, section, RCP & schedules) for an 8.6 × 6.2 m shed-roof ADU.',
      pdf: 'pacific_adu_drawings.pdf',
      sheets: SHEETS.map((s) => ({ id: s.id, title: s.title, file: `${s.file}.png`, mimeType: 'image/png' })),
    };
    fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`Rendered ${pngPaths.length} PNGs + PDF into ${outDir}`);
  } else {
    console.log(`Wrote ${svgPaths.length} SVGs into ${outDir}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
