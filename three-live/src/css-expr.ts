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
 * @fileoverview Small evaluator for the CSS-like math `<model-viewer>`
 * accepts in camera attributes: `calc()` with `+ - * /` and parentheses,
 * nested `calc()`, `env(window-scroll-y)` (0 at the top of the page, 1 at
 * the bottom), and unit normalization (`deg` → `rad`, `cm` / `mm` → `m`).
 */

/** A number with a normalized unit (`rad`, `m`, `%`, or `''`). */
export interface CssNumber {
  n: number;
  u: string;
}

/** `<model-viewer>` `env(window-scroll-y)`: page scroll as a 0..1 fraction. */
export function windowScrollY(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 0;
  const b = document.body;
  const d = document.documentElement;
  const max = Math.max(
    b?.scrollHeight ?? 0,
    b?.offsetHeight ?? 0,
    d?.clientHeight ?? 0,
    d?.scrollHeight ?? 0,
    d?.offsetHeight ?? 0,
  );
  return window.pageYOffset / (max - window.innerHeight) || 0;
}

function unit(n: number, u: string): CssNumber {
  u = u.toLowerCase();
  if (u === 'deg') return {n: (n * Math.PI) / 180, u: 'rad'};
  if (u === 'turn') return {n: n * Math.PI * 2, u: 'rad'};
  if (u === 'cm') return {n: n / 100, u: 'm'};
  if (u === 'mm') return {n: n / 1000, u: 'm'};
  return {n, u};
}

const MAX_TOKENS = 512;
const MAX_DEPTH = 64;
const TOKEN =
  /calc\(|env\(\s*window-scroll-y\s*\)|(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?[a-z%]*|[-+*/()]|[^\s()]+/gi;

/**
 * Evaluates a space-separated list of terms (for example
 * `"calc(10deg + env(window-scroll-y) * 90deg) 75deg 2m"`). Unknown words
 * (like `auto`) come back as `NaN` with the word as the unit.
 */
export function evaluateCssTerms(input: string): CssNumber[] {
  const tokens = String(input ?? '').match(TOKEN) ?? [];
  if (tokens.length > MAX_TOKENS) return [{n: NaN, u: ''}];
  let i = 0;
  let depth = 0;
  const peek = () => tokens[i];
  const primary = (): CssNumber => {
    if (++depth > MAX_DEPTH) {
      i = tokens.length;
      depth--;
      return {n: NaN, u: ''};
    }
    try {
      const t = tokens[i++] ?? '';
      if (t === '(' || t.toLowerCase() === 'calc(') {
        const v = sum();
        if (peek() === ')') i++;
        return v;
      }
      if (/^env\(/i.test(t)) return {n: windowScrollY(), u: ''};
      if (t === '+' || t === '-') {
        const next = peek();
        if (next === undefined || next === ')') return {n: NaN, u: ''};
        const v = primary();
        return t === '-' ? {n: -v.n, u: v.u} : v;
      }
      const m = /^((?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([a-z%]*)$/i.exec(t);
      return m ? unit(parseFloat(m[1]), m[2]) : {n: NaN, u: t};
    } finally {
      depth--;
    }
  };
  const product = (): CssNumber => {
    let a = primary();
    while (peek() === '*' || peek() === '/') {
      const op = tokens[i++];
      const b = primary();
      if (Number.isNaN(a.n) || Number.isNaN(b.n)) {
        a = {n: NaN, u: ''};
      } else if (op === '*') {
        a = a.u && b.u ? {n: NaN, u: ''} : {n: a.n * b.n, u: a.u || b.u};
      } else if (b.u) {
        a = a.u && a.u === b.u ? {n: a.n / b.n, u: ''} : {n: NaN, u: ''};
      } else {
        a = {n: a.n / b.n, u: a.u};
      }
    }
    return a;
  };
  const sum = (): CssNumber => {
    let a = product();
    while (peek() === '+' || peek() === '-') {
      const op = tokens[i++];
      const b = product();
      if (Number.isNaN(a.n) || Number.isNaN(b.n) || (a.u && b.u && a.u !== b.u)) {
        a = {n: NaN, u: ''};
      } else {
        a = {n: op === '+' ? a.n + b.n : a.n - b.n, u: a.u || b.u};
      }
    }
    return a;
  };
  const out: CssNumber[] = [];
  // Top level: operators only appear inside calc(), so each primary is a term.
  while (i < tokens.length) out.push(primary());
  return out;
}

/**
 * Rewrites `calc()` / `env()` / `deg` / `turn` / `cm` / `mm` terms into plain
 * values (`rad`, `m`, `%`) that the attribute parsers already understand. Words
 * such as `auto` pass through unchanged.
 */
export function normalizeCssValue(input: string | null): string | null {
  if (input == null || !/calc\(|env\(|deg|turn|cm|mm/i.test(input)) return input;
  return evaluateCssTerms(input)
    .map((t) => (Number.isNaN(t.n) ? t.u || 'NaN' : `${t.n}${t.u}`))
    .join(' ');
}

/** `true` when the value depends on page scroll (`env(window-scroll-y)`). */
export function usesScroll(input: string | null): boolean {
  return /env\(\s*window-scroll-y/i.test(input ?? '');
}
