/**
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
 */

/**
 * Build-time compaction of the inline GLSL shader sources in
 * `three-live/src/**\/*.ts` (comments + whitespace only).
 *
 * `scripts/build.js` uses `esbuild.buildSync`, which cannot run plugins, so
 * instead of an `onLoad` plugin this works in two steps:
 *   1. `collectGlslTemplates()` parses the sources with the TypeScript scanner
 *      and records every substitution-free template literal that is clearly
 *      GLSL (`void main` / `gl_Position` / `gl_FragColor` / `#include`),
 *      mapping its exact raw text to a compacted version.
 *   2. `applyGlslMinify()` replaces `` `<raw>` `` with `` `<compacted>` `` in a
 *      bundle. Only exact, backtick-delimited matches of text that exists
 *      verbatim in three-live's own sources are touched, so three.js shader
 *      chunks and templates with `${...}` interpolations are never rewritten.
 *
 * Preprocessor lines (`#define`, `#include <x>`, `#ifdef`, ...) are kept
 * verbatim on their own lines (three.js resolves `#include +<x>` with a
 * line-anchored regex, and macro whitespace is significant).
 */

const fs = require('fs');
const path = require('path');

const GLSL_HINT = /void\s+main\s*\(|gl_Position|gl_FragColor|#include\s+</;
// Characters around which whitespace is never significant in GLSL...
const PUNCT = new Set('{}()[];,+-*/%<>=!&|^~?:'.split(''));
// ...unless both neighbours are operator characters (`a - -b`, `a + ++i`).
const OPERATOR = new Set('+-*/%<>=!&|^~?:'.split(''));

/** Returns a comment/whitespace-compacted copy of a GLSL source string. */
function minifyGlsl(src) {
  // Strip block and line comments in a single left-to-right pass so `/*` inside
  // a `//` comment never swallows subsequent live shader code.
  const noComments = src.replace(
      /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
      (m) => (m.startsWith('/*') ? ' ' : ''));
  const out = [];
  let pending = '';
  let inDirective = false;
  const flush = () => {
    if (pending) out.push(compactLine(pending));
    pending = '';
  };
  for (const rawLine of noComments.split('\n')) {
    const line = rawLine.trim();
    if (!line) {
      if (inDirective) {
        out.push('');
        inDirective = false;
      }
      continue;
    }
    if (inDirective || line.startsWith('#')) {
      flush();
      out.push(line.replace(/[ \t]+$/, ''));
      inDirective = line.endsWith('\\');
    } else {
      pending = pending ? `${pending} ${line}` : line;
    }
  }
  flush();
  return out.join('\n');
}

function compactLine(line) {
  const s = line.replace(/\s+/g, ' ');
  let r = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === ' ') {
      const prev = r[r.length - 1];
      const next = s[i + 1];
      const touchesPunct = PUNCT.has(prev) || PUNCT.has(next);
      const joinsOperators = OPERATOR.has(prev) && OPERATOR.has(next);
      const makesTemplateExpr = prev === '$' && next === '{';
      if (touchesPunct && !joinsOperators && !makesTemplateExpr) continue;
    }
    r += c;
  }
  return r;
}

function listTsFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) listTsFiles(p, out);
    else if (ent.name.endsWith('.ts') && !ent.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

/**
 * Scans `srcDir` for GLSL template literals. Returns an array of
 * `[raw, compacted]` pairs (only entries that actually shrink), or `null`
 * when the TypeScript scanner is unavailable.
 */
function collectGlslTemplates(srcDir, rootDir) {
  let ts;
  try {
    ts = require(require.resolve('typescript', {paths: [rootDir, __dirname]}));
  } catch (e) {
    return null;
  }
  const pairs = new Map();
  for (const file of listTsFiles(srcDir)) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('`') || !GLSL_HINT.test(text)) continue;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (node) => {
      if (node.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral &&
          node.parent && node.parent.kind !== ts.SyntaxKind.TaggedTemplateExpression) {
        // Raw source text between the backticks (CRLF normalized like esbuild).
        const raw = text.slice(node.getStart(sf) + 1, node.getEnd() - 1).replace(/\r\n?/g, '\n');
        // Skip escapes (`\n`, `\\`) so raw === cooked and the bundle text matches.
        if (!raw.includes('\\') && GLSL_HINT.test(raw)) {
          const min = minifyGlsl(raw);
          if (min.length < raw.length &&
              !min.includes('${') && !min.includes('`') && !min.includes('\\')) {
            pairs.set(raw, min);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return [...pairs];
}

/** Rewrites every exact `` `raw` `` occurrence in `code`. */
function applyGlslMinify(code, pairs) {
  let saved = 0;
  for (const [raw, min] of pairs) {
    const needle = '`' + raw + '`';
    if (!code.includes(needle)) continue;
    const parts = code.split(needle);
    saved += (parts.length - 1) * (raw.length - min.length);
    code = parts.join('`' + min + '`');
  }
  return {code, saved};
}

module.exports = {minifyGlsl, collectGlslTemplates, applyGlslMinify};
