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
 */

/**
 * @fileoverview Pure-TypeScript Loop-Free GLSL (`ShaderMaterial` /
 * `RawShaderMaterial`) -> `THREE.TSL` (`extras.tsl` v1) Transpiler.
 *
 * Zero external dependencies. Supports a bounded GLSL ES 1.0 / 3.0 subset:
 *   - `#define` numeric/ident constants, `#ifdef`/`#ifndef`/`#if`/`#else`/`#endif`,
 *     `#version`, `precision`, `layout(...)`
 *   - `uniform`, `varying`/`in`/`out`, `attribute`, `const`, pure non-recursive
 *     helper functions (SSA-inlined up to depth 4), `void main()`
 *   - `float`, `int`, `vec2`, `vec3`, `vec4`, `bool`, swizzles (incl. LHS),
 *     constructors, arithmetic/unary/compound ops, comparisons, ternary & simple
 *     `if/else` (branchless via `step`/`mix`), and constant-bound `for` loops
 *     unrolled up to `MAX_GLSL_UNROLL = 8` iterations.
 *   - Vertex shader varying extraction (`uv`, `normalLocal`, `normalWorld`,
 *     `positionLocal`, `positionWorld`, `vertexColor`, `viewDirection`) and
 *     vertex displacement lowering (`outputs.position`).
 *   - Strict validation via `validateTslGraph()` (`MAX_TSL_NODES = 128`,
 *     `MAX_TSL_UNIFORMS = 16`). Any unsupported construct (`sampler2D`/`texture2D`,
 *     `dFdx`/`dFdy`, `discard`, dynamic loops, recursion, node overflow) returns
 *     a structured `TL117` failure citing the exact 1-based line and construct.
 */

import {
  MAX_TSL_NODES,
  MAX_TSL_UNIFORMS,
  tslTypeArity,
  tslTypeFromArity,
  validateTslGraph,
  type TslBuiltinName,
  type TslIrNode,
  type TslMaterialGraph,
  type TslOpName,
  type TslOutputs,
  type TslType,
  type TslUniformDef,
  type ValidatedTslGraph,
} from './ir';
import {tslSimplexNoise2D, tslSimplexNoise3D} from './cpu';

export const MAX_GLSL_SOURCE_CHARS = 16_384;
export const MAX_GLSL_AST_NODES = 512;
export const MAX_GLSL_PARSE_DEPTH = 32;
export const MAX_GLSL_UNROLL = 8;
export const MAX_GLSL_INLINE_DEPTH = 4;
export const MAX_GLSL_LOWER_STEPS = 2048;

const FORBIDDEN_UNIFORM_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface GlslToTslInput {
  readonly vertexShader?: string;
  readonly fragmentShader?: string;
  // tslint:disable-next-line:no-any Heterogeneous Three.js uniform map.
  readonly uniforms?: Record<string, any>;
  readonly transparent?: boolean;
  readonly additive?: boolean;
  readonly materialLabel?: string;
  readonly maxSourceChars?: number;
  readonly maxUnroll?: number;
  /**
   * `material.defines` (Three.js prepends `#define NAME VALUE` for each entry
   * whose value is not `false`). `GL_ES` and `__VERSION__` are always
   * predefined: 300 for ShaderMaterial (Three.js prepends `#version 300 es`),
   * and for RawShaderMaterial the stage's own `#version` / `glslVersion`
   * (100 when neither is given, i.e. GLSL ES 1.00).
   */
  readonly defines?: Readonly<Record<string, unknown>>;
  /**
   * Uniform names known to be driven per frame with elapsed seconds (mapped to
   * the `time` builtin). When omitted, the conventional names `uTime`,
   * `u_time`, `iTime` and `u_t` are assumed to be elapsed seconds (a TL115
   * note is emitted). Pass an empty list when nothing animates the material,
   * so every uniform keeps its static value.
   */
  readonly timeUniformNames?: readonly string[];
  /**
   * Uniform names measured (by sampling the scene's animate loop) to hold
   * elapsed seconds every frame. Mapped to the `time` builtin in addition to
   * `timeUniformNames` / the conventional names, without the assumption note.
   */
  readonly measuredTimeUniformNames?: readonly string[];
  /** RawShaderMaterial: no Three.js prefix, so `#version` decides `__VERSION__`. */
  readonly rawShader?: boolean;
  /** `material.glslVersion` (THREE.GLSL1 = '100', THREE.GLSL3 = '300 es'). */
  readonly glslVersion?: string | null;
}

export interface GlslToTslSuccess {
  readonly ok: true;
  readonly graph: TslMaterialGraph;
  readonly validated: ValidatedTslGraph;
  readonly hasOpacity: boolean;
  readonly hasEmissive: boolean;
  readonly hasPosition: boolean;
  readonly usesTime: boolean;
  /** Float uniform names that were mapped to the `time` builtin. */
  readonly timeUniforms: readonly string[];
  readonly unlit: boolean;
  /**
   * Lossy-but-accepted lowering notes (surface as TL115): time-uniform
   * assumptions, per-fragment evaluation of non-affine varyings, and so on.
   */
  readonly notes: readonly string[];
}

export interface GlslToTslFailure {
  readonly ok: false;
  readonly code: 'TL117';
  readonly stage: 'vertex' | 'fragment' | 'validate';
  readonly line: number;
  readonly construct: string;
  readonly reason: string;
}

export type GlslToTslResult = GlslToTslSuccess | GlslToTslFailure;

class GlslCompileError extends Error {
  readonly stage: 'vertex' | 'fragment' | 'validate';
  readonly line: number;
  readonly construct: string;
  constructor(
    stage: 'vertex' | 'fragment' | 'validate',
    line: number,
    construct: string,
    reason: string,
  ) {
    super(reason);
    this.stage = stage;
    this.line = line;
    this.construct = construct;
  }
}

// ---- Preprocessor (preserves 1-based line numbering) ----

const UNSUPPORTED_TYPES = new Set([
  'sampler2D',
  'samplerCube',
  'sampler3D',
  'sampler2DShadow',
  'samplerCubeShadow',
  'sampler2DArray',
  'isampler2D',
  'usampler2D',
  'isampler3D',
  'usampler3D',
  'isamplerCube',
  'usamplerCube',
  'samplerBuffer',
]);

const UNSUPPORTED_CALLS = new Set([
  'texture2D',
  'texture',
  'textureCube',
  'textureProj',
  'textureLod',
  'texture2DLod',
  'texture2DLodEXT',
  'texture2DProj',
  'texture2DGradEXT',
  'textureGrad',
  'texelFetch',
  'textureSize',
  'dFdx',
  'dFdy',
  'fwidth',
  'emitVertex',
  'EmitVertex',
  'EndPrimitive',
]);

// Conventional elapsed-seconds uniform names. Generic names such as `t` or
// `time` are deliberately excluded: they are just as often static parameters.
const TIME_UNIFORM_NAMES = new Set(['uTime', 'u_time', 'iTime', 'u_t']);

const BUILTIN_MATRIX_NAMES = new Set([
  'modelMatrix',
  'modelViewMatrix',
  'projectionMatrix',
  'viewMatrix',
  'normalMatrix',
]);

function stripCommentsPreserveLines(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = i + 1 < n ? src[i + 1] : '';
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      let hadNewline = false;
      while (i < n) {
        if (src[i] === '*' && i + 1 < n && src[i + 1] === '/') {
          i += 2;
          break;
        }
        if (src[i] === '\n') {
          out += '\n';
          hadNewline = true;
        }
        i++;
      }
      if (!hadNewline) out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

interface PreprocessResult {
  readonly code: string;
  readonly defines: Map<string, string>;
}

function preprocessGlsl(
  raw: string,
  stage: 'vertex' | 'fragment',
  maxSourceChars = MAX_GLSL_SOURCE_CHARS,
  initialDefines?: ReadonlyMap<string, string>,
): PreprocessResult {
  const maxChars = Math.max(1, Math.min(MAX_GLSL_SOURCE_CHARS, maxSourceChars));
  if (raw.length > maxChars) {
    throw new GlslCompileError(
      stage,
      1,
      'source_length',
      `GLSL ${stage} shader exceeds ${maxChars} characters (${raw.length}).`,
    );
  }
  const maxExpandedChars = maxChars * 2;
  let totalExpandedChars = 0;
  const noComments = stripCommentsPreserveLines(raw);
  const lines = noComments.split('\n');
  const defines = new Map<string, string>(initialDefines ?? []);
  const outLines: string[] = [];
  // Conditional compilation stack: each entry tracks `{parentActive, branchTaken, active}`
  const condStack: Array<{
    parentActive: boolean;
    branchTaken: boolean;
    active: boolean;
  }> = [];

  const isActive = (): boolean =>
    condStack.length === 0 || condStack[condStack.length - 1].active;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('#')) {
      const m = /^#\s*([A-Za-z_][A-Za-z0-9_]*)(.*)$/.exec(trimmed);
      if (!m) {
        outLines.push('');
        continue;
      }
      const dir = m[1];
      const rest = m[2].trim();
      if (dir === 'ifdef' || dir === 'ifndef') {
        const name = rest.split(/\s+/)[0] || '';
        const defined = defines.has(name);
        const take = dir === 'ifdef' ? defined : !defined;
        const parent = isActive();
        condStack.push({
          parentActive: parent,
          branchTaken: take,
          active: parent && take,
        });
        outLines.push('');
        continue;
      }
      if (dir === 'if') {
        const parent = isActive();
        // Groups nested in a skipped group are not evaluated (C semantics).
        const take = parent && evalPreprocessorCond(rest, defines, stage, lineNo, '#if');
        condStack.push({
          parentActive: parent,
          branchTaken: take,
          active: parent && take,
        });
        outLines.push('');
        continue;
      }
      if (dir === 'elif') {
        if (condStack.length > 0) {
          const top = condStack[condStack.length - 1];
          const take =
            top.parentActive &&
            !top.branchTaken &&
            evalPreprocessorCond(rest, defines, stage, lineNo, '#elif');
          top.active = top.parentActive && take;
          if (take) top.branchTaken = true;
        }
        outLines.push('');
        continue;
      }
      if (dir === 'else') {
        if (condStack.length > 0) {
          const top = condStack[condStack.length - 1];
          top.active = top.parentActive && !top.branchTaken;
          top.branchTaken = true;
        }
        outLines.push('');
        continue;
      }
      if (dir === 'endif') {
        condStack.pop();
        outLines.push('');
        continue;
      }
      if (!isActive()) {
        outLines.push('');
        continue;
      }
      if (dir === 'version' || dir === 'extension' || dir === 'pragma' || dir === 'line') {
        outLines.push('');
        continue;
      }
      if (dir === 'error') {
        throw new GlslCompileError(
          stage,
          lineNo,
          '#error',
          `GLSL #error directive at line ${lineNo}${rest ? `: ${rest}` : ''} (the shader fails to compile in Three.js).`,
        );
      }
      if (dir === 'undef') {
        const name = rest.split(/\s+/)[0] || '';
        defines.delete(name);
        outLines.push('');
        continue;
      }
      if (dir === 'define') {
        const dm = /^([A-Za-z_][A-Za-z0-9_]*)(\(([^)]*)\))?(?:\s+(.*))?$/.exec(
          rest,
        );
        if (dm) {
          if (dm[2]) {
            throw new GlslCompileError(
              stage,
              lineNo,
              `#define ${dm[1]}(...)`,
              `Function-like #define macro '${dm[1]}' at line ${lineNo} is unsupported.`,
            );
          }
          // `#define NAME` defines NAME with an empty replacement list.
          const val = (dm[4] ?? '').trim();
          defines.set(dm[1], val);
        }
        outLines.push('');
        continue;
      }
      if (dir === 'include') {
        throw new GlslCompileError(
          stage,
          lineNo,
          '#include',
          `GLSL #include directive at line ${lineNo} is unsupported.`,
        );
      }
      outLines.push('');
      continue;
    }

    if (!isActive()) {
      outLines.push('');
      continue;
    }
    // Expand simple object-like #define constants (token-boundary safe, bounded size)
    let line = rawLine;
    if (defines.size > 0) {
      for (let pass = 0; pass < 3; pass++) {
        let changed = false;
        let nextLen = 0;
        line = line.replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (tok) => {
          const rep = defines.get(tok);
          if (rep !== undefined && rep !== tok) {
            changed = true;
            const outTok =
              rep === '' ? '' : GLSL_TYPE_KEYWORDS.has(rep) ? rep : `(${rep})`;
            nextLen += outTok.length;
            if (nextLen > maxExpandedChars) {
              throw new GlslCompileError(
                stage,
                lineNo,
                'macro_expansion',
                `GLSL #define expansion at line ${lineNo} exceeds ${maxExpandedChars} characters.`,
              );
            }
            return outTok;
          }
          nextLen += tok.length;
          return tok;
        });
        if (line.length > maxExpandedChars) {
          throw new GlslCompileError(
            stage,
            lineNo,
            'macro_expansion',
            `GLSL #define expansion at line ${lineNo} exceeds ${maxExpandedChars} characters.`,
          );
        }
        if (!changed) break;
      }
    }
    totalExpandedChars += line.length + 1;
    if (totalExpandedChars > maxExpandedChars) {
      throw new GlslCompileError(
        stage,
        lineNo,
        'macro_expansion',
        `Total GLSL #define expansion exceeds ${maxExpandedChars} characters at line ${lineNo}.`,
      );
    }
    outLines.push(line);
  }
  return {code: outLines.join('\n'), defines};
}

/**
 * Evaluates a GLSL ES `#if` / `#elif` integer constant expression
 * (`defined`, macros, `! ~ * / % + - << >> < > <= >= == != & ^ | && ||`,
 * parentheses). Anything else (undefined identifiers, float literals, unknown
 * tokens) is a TL117 error rather than a silent `false`.
 */
function evalPreprocessorCond(
  expr: string,
  defines: ReadonlyMap<string, string>,
  stage: 'vertex' | 'fragment',
  line: number,
  dir: '#if' | '#elif',
): boolean {
  const fail = (why: string): never => {
    throw new GlslCompileError(
      stage,
      line,
      dir,
      `Unsupported ${dir} expression '${expr.trim()}' at line ${line}: ${why}.`,
    );
  };
  type PTok = {k: 'num'; v: number} | {k: 'id'; v: string} | {k: 'op'; v: string};
  const lex = (src: string): PTok[] => {
    const out: PTok[] = [];
    const re =
      /\s*(?:(0[xX][0-9a-fA-F]+|\d+)([uU]?)(?![\w.])|([A-Za-z_]\w*)|(<<|>>|<=|>=|==|!=|&&|\|\||[()!~*/%+\-<>&^|])|(\S))/y;
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    while (re.lastIndex < src.length && (m = re.exec(src)) !== null) {
      if (m[0].trim() === '') break;
      if (m[1] !== undefined) {
        const t = m[1];
        const v = /^0[xX]/.test(t)
          ? parseInt(t.slice(2), 16)
          : t.length > 1 && t[0] === '0'
            ? parseInt(t, 8)
            : parseInt(t, 10);
        if (!Number.isFinite(v)) fail(`invalid integer literal '${t}'`);
        out.push({k: 'num', v: v | 0});
      } else if (m[3] !== undefined) {
        out.push({k: 'id', v: m[3]});
      } else if (m[4] !== undefined) {
        out.push({k: 'op', v: m[4]});
      } else {
        fail(`unexpected token '${m[5]}'`);
      }
    }
    return out;
  };
  let budget = 512;
  const expand = (toks: PTok[], depth: number, active: ReadonlySet<string>): PTok[] => {
    if (depth > 8) fail('macro expansion too deep');
    const out: PTok[] = [];
    for (let i = 0; i < toks.length; i++) {
      if (--budget < 0) fail('expression too large');
      const t = toks[i];
      if (t.k === 'id' && t.v === 'defined') {
        let j = i + 1;
        const paren = toks[j]?.k === 'op' && toks[j].v === '(';
        if (paren) j++;
        const nameTok = toks[j];
        if (!nameTok || nameTok.k !== 'id') fail("'defined' requires an identifier");
        if (paren) {
          j++;
          if (!(toks[j]?.k === 'op' && toks[j].v === ')')) fail("missing ')' after defined(");
        }
        out.push({k: 'num', v: defines.has((nameTok as {v: string}).v) ? 1 : 0});
        i = j;
        continue;
      }
      if (t.k === 'id') {
        const rep = defines.get(t.v);
        if (rep === undefined || active.has(t.v)) {
          fail(`identifier '${t.v}' is not a defined macro`);
        }
        const next = new Set(active);
        next.add(t.v);
        const sub = expand(lex(rep as string), depth + 1, next);
        if (sub.length === 0) fail(`macro '${t.v}' expands to nothing`);
        out.push({k: 'op', v: '('}, ...sub, {k: 'op', v: ')'});
        continue;
      }
      out.push(t);
    }
    return out;
  };
  const toks = expand(lex(expr), 0, new Set());
  if (toks.length === 0) fail('empty expression');
  let pos = 0;
  const BIN_PREC: Readonly<Record<string, number>> = {
    '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6,
    '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8,
    '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
  };
  const parseUnaryP = (): number => {
    const t = toks[pos];
    if (!t) return fail('unexpected end of expression');
    if (t.k === 'num') {
      pos++;
      return t.v;
    }
    if (t.k === 'op' && t.v === '(') {
      pos++;
      const v = parseBin(0);
      if (!(toks[pos]?.k === 'op' && toks[pos].v === ')')) fail("missing ')'");
      pos++;
      return v;
    }
    if (t.k === 'op' && (t.v === '!' || t.v === '~' || t.v === '-' || t.v === '+')) {
      pos++;
      const a = parseUnaryP();
      return t.v === '!' ? (a === 0 ? 1 : 0) : t.v === '~' ? ~a : t.v === '-' ? -a | 0 : a;
    }
    return fail(`unexpected token '${t.v}'`);
  };
  const parseBin = (minPrec: number): number => {
    let lhs = parseUnaryP();
    while (pos < toks.length) {
      const t = toks[pos];
      if (t.k !== 'op') fail(`unexpected token '${t.v}'`);
      const prec = BIN_PREC[t.v];
      if (prec === undefined || prec <= minPrec) break;
      pos++;
      const rhs = parseBin(prec);
      switch (t.v) {
        case '||': lhs = lhs !== 0 || rhs !== 0 ? 1 : 0; break;
        case '&&': lhs = lhs !== 0 && rhs !== 0 ? 1 : 0; break;
        case '|': lhs = lhs | rhs; break;
        case '^': lhs = lhs ^ rhs; break;
        case '&': lhs = lhs & rhs; break;
        case '==': lhs = lhs === rhs ? 1 : 0; break;
        case '!=': lhs = lhs !== rhs ? 1 : 0; break;
        case '<': lhs = lhs < rhs ? 1 : 0; break;
        case '>': lhs = lhs > rhs ? 1 : 0; break;
        case '<=': lhs = lhs <= rhs ? 1 : 0; break;
        case '>=': lhs = lhs >= rhs ? 1 : 0; break;
        case '<<': lhs = lhs << rhs; break;
        case '>>': lhs = lhs >> rhs; break;
        case '+': lhs = (lhs + rhs) | 0; break;
        case '-': lhs = (lhs - rhs) | 0; break;
        case '*': lhs = Math.imul(lhs, rhs); break;
        case '/':
          if (rhs === 0) fail('division by zero');
          lhs = Math.trunc(lhs / rhs) | 0;
          break;
        case '%':
          if (rhs === 0) fail('division by zero');
          lhs = lhs % rhs | 0;
          break;
        default: break;
      }
    }
    return lhs;
  };
  const result = parseBin(0);
  if (pos !== toks.length) fail(`unexpected trailing token '${toks[pos].v}'`);
  return result !== 0;
}

// ---- Lexer ----

type TokKind = 'ident' | 'num' | 'op' | 'eof';

interface Token {
  readonly kind: TokKind;
  readonly text: string;
  readonly line: number;
}

const TWO_CHAR_OPS = new Set([
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
]);

function tokenizeGlsl(
  code: string,
  stage: 'vertex' | 'fragment',
): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f') {
      i++;
      continue;
    }
    // Identifier / keyword
    if (
      (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z') ||
      ch === '_'
    ) {
      const start = i;
      i++;
      while (i < n) {
        const c = code[i];
        if (
          (c >= 'a' && c <= 'z') ||
          (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') ||
          c === '_'
        ) {
          i++;
        } else {
          break;
        }
      }
      tokens.push({kind: 'ident', text: code.slice(start, i), line});
      continue;
    }
    // Number literal (float/int, optional leading dot or exponent, optional f/u suffix)
    if (
      (ch >= '0' && ch <= '9') ||
      (ch === '.' && i + 1 < n && code[i + 1] >= '0' && code[i + 1] <= '9')
    ) {
      const start = i;
      let hasDot = ch === '.';
      i++;
      while (i < n) {
        const c = code[i];
        if (c >= '0' && c <= '9') {
          i++;
        } else if (c === '.' && !hasDot) {
          hasDot = true;
          i++;
        } else if (c === 'e' || c === 'E') {
          i++;
          if (i < n && (code[i] === '+' || code[i] === '-')) i++;
        } else {
          break;
        }
      }
      const numStr = code.slice(start, i);
      // Optional GLSL literal suffix `f`, `F`, `u`, `U`
      if (i < n && (code[i] === 'f' || code[i] === 'F' || code[i] === 'u' || code[i] === 'U')) {
        i++;
      }
      tokens.push({kind: 'num', text: numStr, line});
      continue;
    }
    // Two-char operator
    if (i + 1 < n) {
      const two = code.slice(i, i + 2);
      if (TWO_CHAR_OPS.has(two)) {
        tokens.push({kind: 'op', text: two, line});
        i += 2;
        continue;
      }
    }
    // Single-char operator/punctuator
    if ('+-*/%<>=!&|?:.,;()[]{}'.includes(ch)) {
      tokens.push({kind: 'op', text: ch, line});
      i++;
      continue;
    }
    throw new GlslCompileError(
      stage,
      line,
      ch,
      `Unexpected character '${ch}' in GLSL ${stage} shader at line ${line}.`,
    );
  }
  tokens.push({kind: 'eof', text: '', line});
  return tokens;
}

// ---- AST ----

type GlslTypeName =
  | 'void'
  | 'float'
  | 'int'
  | 'uint'
  | 'bool'
  | 'vec2'
  | 'vec3'
  | 'vec4'
  | 'mat2'
  | 'mat3'
  | 'mat4';

const GLSL_TYPE_KEYWORDS = new Set<string>([
  'void',
  'float',
  'int',
  'uint',
  'bool',
  'vec2',
  'vec3',
  'vec4',
  'ivec2',
  'ivec3',
  'ivec4',
  'bvec2',
  'bvec3',
  'bvec4',
  'mat2',
  'mat3',
  'mat4',
]);

const PRECISION_KEYWORDS = new Set(['highp', 'mediump', 'lowp']);
const STORAGE_QUALIFIERS = new Set([
  'uniform',
  'varying',
  'attribute',
  'in',
  'out',
  'inout',
  'const',
  'flat',
  'smooth',
  'centroid',
]);

type Expr =
  | {readonly kind: 'num'; readonly value: number; readonly isInt: boolean; readonly line: number}
  | {readonly kind: 'bool'; readonly value: boolean; readonly line: number}
  | {readonly kind: 'ident'; readonly name: string; readonly line: number}
  | {readonly kind: 'swizzle'; readonly target: Expr; readonly mask: string; readonly line: number}
  | {readonly kind: 'unary'; readonly op: string; readonly arg: Expr; readonly line: number}
  | {readonly kind: 'binary'; readonly op: string; readonly left: Expr; readonly right: Expr; readonly line: number}
  | {readonly kind: 'ternary'; readonly cond: Expr; readonly thenExpr: Expr; readonly elseExpr: Expr; readonly line: number}
  | {readonly kind: 'call'; readonly callee: string; readonly args: readonly Expr[]; readonly line: number}
  | {readonly kind: 'assign'; readonly op: string; readonly lhs: Expr; readonly rhs: Expr; readonly line: number}
  | {readonly kind: 'update'; readonly op: '++' | '--'; readonly prefix: boolean; readonly arg: Expr; readonly line: number};

type Stmt =
  | {readonly kind: 'var'; readonly type: GlslTypeName; readonly isInt: boolean; readonly isConst: boolean; readonly decls: ReadonlyArray<{name: string; init?: Expr}>; readonly line: number}
  | {readonly kind: 'expr'; readonly expr: Expr; readonly line: number}
  | {readonly kind: 'block'; readonly stmts: readonly Stmt[]; readonly line: number}
  | {readonly kind: 'if'; readonly cond: Expr; readonly thenStmt: Stmt; readonly elseStmt?: Stmt; readonly line: number}
  | {readonly kind: 'for'; readonly init?: Stmt; readonly cond?: Expr; readonly step?: Expr; readonly body: Stmt; readonly line: number}
  | {readonly kind: 'return'; readonly expr?: Expr; readonly line: number};

interface FuncParam {
  readonly type: GlslTypeName;
  readonly isInt: boolean;
  readonly name: string;
  readonly qualifier: string;
}

interface FuncDecl {
  readonly returnType: GlslTypeName;
  readonly returnsInt: boolean;
  readonly name: string;
  readonly params: readonly FuncParam[];
  readonly body: readonly Stmt[];
  readonly line: number;
}

interface GlobalDecl {
  readonly qualifier: string;
  readonly type: GlslTypeName;
  readonly isInt: boolean;
  readonly name: string;
  readonly init?: Expr;
  readonly line: number;
}

interface ParsedShader {
  readonly globals: GlobalDecl[];
  readonly functions: Map<string, FuncDecl[]>;
  readonly mainFn: FuncDecl | null;
}

/** `int`, `uint` and `ivecN` carry integer (truncating) semantics. */
function isIntTypeName(raw: string): boolean {
  return raw === 'int' || raw === 'uint' || raw === 'ivec2' || raw === 'ivec3' || raw === 'ivec4';
}

function normalizeGlslType(raw: string): GlslTypeName {
  if (raw === 'ivec2' || raw === 'bvec2') return 'vec2';
  if (raw === 'ivec3' || raw === 'bvec3') return 'vec3';
  if (raw === 'ivec4' || raw === 'bvec4') return 'vec4';
  return raw as GlslTypeName;
}

function glslToTslType(t: GlslTypeName): TslType | null {
  if (t === 'float' || t === 'int' || t === 'uint' || t === 'bool') return 'float';
  if (t === 'vec2' || t === 'vec3' || t === 'vec4') return t;
  return null;
}

// ---- Recursive-Descent Parser ----

class GlslParser {
  private pos = 0;
  private astCount = 0;
  private depth = 0;

  constructor(
    private readonly tokens: readonly Token[],
    private readonly stage: 'vertex' | 'fragment',
  ) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  private next(): Token {
    const t = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return t;
  }

  private match(text: string): boolean {
    if (this.peek().text === text) {
      this.next();
      return true;
    }
    return false;
  }

  private expect(text: string): Token {
    const t = this.peek();
    if (t.text !== text) {
      throw new GlslCompileError(
        this.stage,
        t.line,
        t.text || 'EOF',
        `Expected '${text}' but found '${t.text || 'EOF'}' at line ${t.line}.`,
      );
    }
    return this.next();
  }

  private bumpAst(line: number, what: string): void {
    this.astCount++;
    if (this.astCount > MAX_GLSL_AST_NODES) {
      throw new GlslCompileError(
        this.stage,
        line,
        what,
        `GLSL ${this.stage} shader exceeds MAX_GLSL_AST_NODES (${MAX_GLSL_AST_NODES}) at line ${line}.`,
      );
    }
  }

  private enterDepth(line: number, what: string): void {
    this.depth++;
    if (this.depth > MAX_GLSL_PARSE_DEPTH) {
      throw new GlslCompileError(
        this.stage,
        line,
        what,
        `GLSL ${this.stage} shader exceeds MAX_GLSL_PARSE_DEPTH (${MAX_GLSL_PARSE_DEPTH}) at line ${line}.`,
      );
    }
  }

  private leaveDepth(): void {
    this.depth--;
  }

  parse(): ParsedShader {
    const globals: GlobalDecl[] = [];
    const functions = new Map<string, FuncDecl[]>();
    let mainFn: FuncDecl | null = null;

    while (this.peek().kind !== 'eof') {
      const t = this.peek();
      // Skip stray semicolons
      if (this.match(';')) continue;

      // Precision declaration: `precision highp float;`
      if (t.text === 'precision') {
        this.next();
        while (this.peek().kind !== 'eof' && !this.match(';')) this.next();
        continue;
      }

      // Reject `struct`
      if (t.text === 'struct') {
        throw new GlslCompileError(
          this.stage,
          t.line,
          'struct',
          `GLSL 'struct' declaration at line ${t.line} is unsupported.`,
        );
      }

      // Optional `layout(...)` qualifier
      if (t.text === 'layout') {
        this.next();
        if (this.match('(')) {
          let paren = 1;
          while (this.peek().kind !== 'eof' && paren > 0) {
            const p = this.next();
            if (p.text === '(') paren++;
            else if (p.text === ')') paren--;
          }
        }
      }

      let qualifier = '';
      while (
        STORAGE_QUALIFIERS.has(this.peek().text) ||
        PRECISION_KEYWORDS.has(this.peek().text)
      ) {
        const q = this.next().text;
        if (STORAGE_QUALIFIERS.has(q)) {
          if (q === 'uniform' || q === 'varying' || q === 'in' || q === 'out' || q === 'attribute' || q === 'const') {
            qualifier = q;
          }
        }
      }

      const typeTok = this.peek();
      if (UNSUPPORTED_TYPES.has(typeTok.text)) {
        throw new GlslCompileError(
          this.stage,
          typeTok.line,
          typeTok.text,
          `GLSL sampler type '${typeTok.text}' at line ${typeTok.line} is unsupported in loop-free TSL.`,
        );
      }
      if (!GLSL_TYPE_KEYWORDS.has(typeTok.text)) {
        throw new GlslCompileError(
          this.stage,
          typeTok.line,
          typeTok.text,
          `Unsupported GLSL declaration starting with '${typeTok.text}' at line ${typeTok.line}.`,
        );
      }
      const rawTypeText = this.next().text;
      const glslType = normalizeGlslType(rawTypeText);
      const typeIsInt = isIntTypeName(rawTypeText);
      const nameTok = this.next();
      if (nameTok.kind !== 'ident') {
        throw new GlslCompileError(
          this.stage,
          nameTok.line,
          nameTok.text,
          `Expected identifier after '${glslType}' at line ${nameTok.line}.`,
        );
      }

      // Function declaration or prototype
      if (this.peek().text === '(') {
        this.next(); // '('
        const params: FuncParam[] = [];
        if (!this.match(')')) {
          while (this.peek().kind !== 'eof') {
            let pQual = 'in';
            while (
              STORAGE_QUALIFIERS.has(this.peek().text) ||
              PRECISION_KEYWORDS.has(this.peek().text)
            ) {
              const qTok = this.next();
              const q = qTok.text;
              if (q === 'out' || q === 'inout') {
                throw new GlslCompileError(
                  this.stage,
                  qTok.line,
                  q,
                  `Function parameter qualifier '${q}' at line ${qTok.line} is unsupported.`,
                );
              }
              if (STORAGE_QUALIFIERS.has(q)) pQual = q;
            }
            const pt = this.next();
            if (pt.text === 'void' && this.peek().text === ')') {
              this.next();
              break;
            }
            if (UNSUPPORTED_TYPES.has(pt.text) || !GLSL_TYPE_KEYWORDS.has(pt.text)) {
              throw new GlslCompileError(
                this.stage,
                pt.line,
                pt.text,
                `Unsupported parameter type '${pt.text}' at line ${pt.line}.`,
              );
            }
            let pName = `_p${params.length}`;
            if (this.peek().kind === 'ident') {
              pName = this.next().text;
            }
            if (this.peek().text === '[') {
              throw new GlslCompileError(
                this.stage,
                this.peek().line,
                'array_param',
                `Array parameter '${pName}' at line ${this.peek().line} is unsupported.`,
              );
            }
            params.push({
              type: normalizeGlslType(pt.text),
              isInt: isIntTypeName(pt.text),
              name: pName,
              qualifier: pQual,
            });
            if (this.match(')')) break;
            this.expect(',');
          }
        }
        // Forward declaration prototype (`float foo(vec2 p);`)
        if (this.match(';')) continue;
        const block = this.parseBlock();
        const fn: FuncDecl = {
          returnType: glslType,
          returnsInt: typeIsInt,
          name: nameTok.text,
          params,
          body: block.stmts,
          line: nameTok.line,
        };
        if (fn.name === 'main') mainFn = fn;
        else {
          const list = functions.get(fn.name) ?? [];
          list.push(fn);
          functions.set(fn.name, list);
        }
        continue;
      }

      // Global variable(s)
      let curName = nameTok.text;
      let curLine = nameTok.line;
      while (true) {
        if (this.peek().text === '[') {
          throw new GlslCompileError(
            this.stage,
            this.peek().line,
            'array',
            `GLSL array '${curName}[...]' at line ${this.peek().line} is unsupported.`,
          );
        }
        let init: Expr | undefined;
        if (this.match('=')) {
          init = this.parseExpr();
        }
        globals.push({
          qualifier,
          type: glslType,
          isInt: typeIsInt,
          name: curName,
          init,
          line: curLine,
        });
        if (this.match(',')) {
          const nt = this.next();
          if (nt.kind !== 'ident') {
            throw new GlslCompileError(
              this.stage,
              nt.line,
              nt.text,
              `Expected identifier in declaration at line ${nt.line}.`,
            );
          }
          curName = nt.text;
          curLine = nt.line;
          continue;
        }
        this.expect(';');
        break;
      }
    }

    return {globals, functions, mainFn};
  }

  private parseBlock(): {readonly kind: 'block'; readonly stmts: readonly Stmt[]; readonly line: number} {
    const open = this.expect('{');
    this.enterDepth(open.line, '{');
    const stmts: Stmt[] = [];
    while (this.peek().kind !== 'eof' && this.peek().text !== '}') {
      if (this.match(';')) continue;
      stmts.push(this.parseStmt());
    }
    this.expect('}');
    this.leaveDepth();
    return {kind: 'block', stmts, line: open.line};
  }

  private parseStmt(): Stmt {
    const t = this.peek();
    this.bumpAst(t.line, t.text);
    if (t.text === '{') return this.parseBlock();

    if (t.text === 'discard') {
      throw new GlslCompileError(
        this.stage,
        t.line,
        'discard',
        `GLSL 'discard' at line ${t.line} is unsupported in cross-platform TSL.`,
      );
    }
    if (t.text === 'while' || t.text === 'do' || t.text === 'switch') {
      throw new GlslCompileError(
        this.stage,
        t.line,
        t.text,
        `GLSL '${t.text}' control flow at line ${t.line} is unsupported in loop-free TSL.`,
      );
    }
    if (t.text === 'break' || t.text === 'continue') {
      throw new GlslCompileError(
        this.stage,
        t.line,
        t.text,
        `GLSL '${t.text}' at line ${t.line} is unsupported in loop-free TSL.`,
      );
    }
    if (t.text === 'if') {
      this.next();
      this.enterDepth(t.line, 'if');
      this.expect('(');
      const cond = this.parseExpr();
      this.expect(')');
      const thenStmt = this.parseStmt();
      let elseStmt: Stmt | undefined;
      if (this.match('else')) {
        elseStmt = this.parseStmt();
      }
      this.leaveDepth();
      return {kind: 'if', cond, thenStmt, elseStmt, line: t.line};
    }
    if (t.text === 'for') {
      this.next();
      this.enterDepth(t.line, 'for');
      this.expect('(');
      let init: Stmt | undefined;
      if (!this.match(';')) {
        if (this.isVarDeclStart()) {
          init = this.parseVarDeclStmt();
        } else {
          const e = this.parseExpr();
          this.expect(';');
          init = {kind: 'expr', expr: e, line: e.line};
        }
      }
      let cond: Expr | undefined;
      if (!this.match(';')) {
        cond = this.parseExpr();
        this.expect(';');
      }
      let step: Expr | undefined;
      if (!this.match(')')) {
        step = this.parseExpr();
        this.expect(')');
      }
      const body = this.parseStmt();
      this.leaveDepth();
      return {kind: 'for', init, cond, step, body, line: t.line};
    }
    if (t.text === 'return') {
      this.next();
      let expr: Expr | undefined;
      if (this.peek().text !== ';') {
        expr = this.parseExpr();
      }
      this.expect(';');
      return {kind: 'return', expr, line: t.line};
    }

    if (this.isVarDeclStart()) {
      return this.parseVarDeclStmt();
    }

    const expr = this.parseExpr();
    this.expect(';');
    return {kind: 'expr', expr, line: t.line};
  }

  private isVarDeclStart(): boolean {
    let off = 0;
    while (
      this.peek(off).text === 'const' ||
      PRECISION_KEYWORDS.has(this.peek(off).text)
    ) {
      off++;
    }
    const tyTok = this.peek(off);
    if (!GLSL_TYPE_KEYWORDS.has(tyTok.text) || tyTok.text === 'void') {
      return false;
    }
    // Distinguish `vec3 x = ...` (decl) from `vec3(...)` (constructor expr)
    return this.peek(off + 1).kind === 'ident';
  }

  private parseVarDeclStmt(): Stmt {
    const line = this.peek().line;
    let isConst = false;
    while (
      this.peek().text === 'const' ||
      PRECISION_KEYWORDS.has(this.peek().text)
    ) {
      if (this.next().text === 'const') isConst = true;
    }
    const typeTok = this.next();
    const glslType = normalizeGlslType(typeTok.text);
    const isInt = isIntTypeName(typeTok.text);
    const decls: Array<{name: string; init?: Expr}> = [];
    while (true) {
      const nt = this.next();
      if (nt.kind !== 'ident') {
        throw new GlslCompileError(
          this.stage,
          nt.line,
          nt.text,
          `Expected variable name at line ${nt.line}.`,
        );
      }
      if (this.peek().text === '[') {
        throw new GlslCompileError(
          this.stage,
          this.peek().line,
          'array',
          `GLSL local array '${nt.text}[...]' at line ${this.peek().line} is unsupported.`,
        );
      }
      let init: Expr | undefined;
      if (this.match('=')) {
        init = this.parseExpr();
      }
      decls.push({name: nt.text, init});
      if (!this.match(',')) break;
    }
    this.expect(';');
    return {kind: 'var', type: glslType, isInt, isConst, decls, line};
  }

  private parseExpr(): Expr {
    return this.parseAssign();
  }

  private parseAssign(): Expr {
    const left = this.parseTernary();
    const op = this.peek().text;
    if (op === '=' || op === '+=' || op === '-=' || op === '*=' || op === '/=') {
      const tok = this.next();
      this.bumpAst(tok.line, op);
      this.enterDepth(tok.line, op);
      const right = this.parseAssign();
      this.leaveDepth();
      return {kind: 'assign', op, lhs: left, rhs: right, line: tok.line};
    }
    return left;
  }

  private parseTernary(): Expr {
    const cond = this.parseLogicalOr();
    if (this.match('?')) {
      const line = cond.line;
      this.bumpAst(line, '?:');
      this.enterDepth(line, '?:');
      const thenExpr = this.parseExpr();
      this.expect(':');
      const elseExpr = this.parseTernary();
      this.leaveDepth();
      return {kind: 'ternary', cond, thenExpr, elseExpr, line};
    }
    return cond;
  }

  private parseLogicalOr(): Expr {
    let left = this.parseLogicalAnd();
    while (this.peek().text === '||') {
      const tok = this.next();
      this.bumpAst(tok.line, '||');
      const right = this.parseLogicalAnd();
      left = {kind: 'binary', op: '||', left, right, line: tok.line};
    }
    return left;
  }

  private parseLogicalAnd(): Expr {
    let left = this.parseEquality();
    while (this.peek().text === '&&') {
      const tok = this.next();
      this.bumpAst(tok.line, '&&');
      const right = this.parseEquality();
      left = {kind: 'binary', op: '&&', left, right, line: tok.line};
    }
    return left;
  }

  private parseEquality(): Expr {
    let left = this.parseRelational();
    while (this.peek().text === '==' || this.peek().text === '!=') {
      const tok = this.next();
      this.bumpAst(tok.line, tok.text);
      const right = this.parseRelational();
      left = {kind: 'binary', op: tok.text, left, right, line: tok.line};
    }
    return left;
  }

  private parseRelational(): Expr {
    let left = this.parseAdditive();
    while (
      this.peek().text === '<' ||
      this.peek().text === '<=' ||
      this.peek().text === '>' ||
      this.peek().text === '>='
    ) {
      const tok = this.next();
      this.bumpAst(tok.line, tok.text);
      const right = this.parseAdditive();
      left = {kind: 'binary', op: tok.text, left, right, line: tok.line};
    }
    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    while (this.peek().text === '+' || this.peek().text === '-') {
      const tok = this.next();
      this.bumpAst(tok.line, tok.text);
      const right = this.parseMultiplicative();
      left = {kind: 'binary', op: tok.text, left, right, line: tok.line};
    }
    return left;
  }

  private parseMultiplicative(): Expr {
    let left = this.parseUnary();
    while (
      this.peek().text === '*' ||
      this.peek().text === '/' ||
      this.peek().text === '%'
    ) {
      const tok = this.next();
      this.bumpAst(tok.line, tok.text);
      const right = this.parseUnary();
      left = {kind: 'binary', op: tok.text, left, right, line: tok.line};
    }
    return left;
  }

  private parseUnary(): Expr {
    const t = this.peek();
    if (t.text === '-' || t.text === '+' || t.text === '!') {
      this.next();
      this.bumpAst(t.line, t.text);
      this.enterDepth(t.line, t.text);
      const arg = this.parseUnary();
      this.leaveDepth();
      return {kind: 'unary', op: t.text, arg, line: t.line};
    }
    if (t.text === '++' || t.text === '--') {
      this.next();
      this.bumpAst(t.line, t.text);
      this.enterDepth(t.line, t.text);
      const arg = this.parseUnary();
      this.leaveDepth();
      return {kind: 'update', op: t.text, prefix: true, arg, line: t.line};
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();
    while (true) {
      if (this.match('.')) {
        const mt = this.next();
        if (mt.kind !== 'ident') {
          throw new GlslCompileError(
            this.stage,
            mt.line,
            mt.text,
            `Expected swizzle mask after '.' at line ${mt.line}.`,
          );
        }
        this.bumpAst(mt.line, `.${mt.text}`);
        expr = {kind: 'swizzle', target: expr, mask: mt.text, line: mt.line};
        continue;
      }
      if (this.peek().text === '[') {
        const bt = this.peek();
        throw new GlslCompileError(
          this.stage,
          bt.line,
          'indexing',
          `GLSL array/matrix indexing '[...]' at line ${bt.line} is unsupported.`,
        );
      }
      if (this.peek().text === '++' || this.peek().text === '--') {
        const ut = this.next();
        this.bumpAst(ut.line, ut.text);
        expr = {
          kind: 'update',
          op: ut.text as '++' | '--',
          prefix: false,
          arg: expr,
          line: ut.line,
        };
        continue;
      }
      break;
    }
    return expr;
  }

  private parsePrimary(): Expr {
    const t = this.peek();
    this.bumpAst(t.line, t.text);
    if (t.kind === 'num') {
      this.next();
      const val = Number(t.text);
      if (!Number.isFinite(val)) {
        throw new GlslCompileError(
          this.stage,
          t.line,
          t.text,
          `Non-finite numeric literal '${t.text}' at line ${t.line}.`,
        );
      }
      const isInt = !t.text.includes('.') && !t.text.includes('e') && !t.text.includes('E');
      return {kind: 'num', value: val, isInt, line: t.line};
    }
    if (t.kind === 'ident') {
      if (t.text === 'true' || t.text === 'false') {
        this.next();
        return {kind: 'bool', value: t.text === 'true', line: t.line};
      }
      this.next();
      if (this.match('(')) {
        this.enterDepth(t.line, `${t.text}()`);
        const args: Expr[] = [];
        if (!this.match(')')) {
          while (this.peek().kind !== 'eof') {
            args.push(this.parseExpr());
            if (this.match(')')) break;
            this.expect(',');
          }
        }
        this.leaveDepth();
        return {kind: 'call', callee: t.text, args, line: t.line};
      }
      return {kind: 'ident', name: t.text, line: t.line};
    }
    if (this.match('(')) {
      this.enterDepth(t.line, '(');
      const inner = this.parseExpr();
      this.expect(')');
      this.leaveDepth();
      return inner;
    }
    throw new GlslCompileError(
      this.stage,
      t.line,
      t.text || 'EOF',
      `Unexpected token '${t.text || 'EOF'}' in GLSL ${this.stage} expression at line ${t.line}.`,
    );
  }
}

// ---- SSA TSL Graph Builder (with constant folding & CSE) ----

interface SsaVal {
  readonly id: number;
  readonly type: TslType;
  /** GLSL integer-typed value (`int`/`ivecN`): division truncates. */
  readonly isInt?: boolean;
  /** Present when the SSA node is a known compile-time constant vector/scalar. */
  readonly constVal?: readonly number[];
  /** Present for symbolic Three.js matrices or `cameraPosition` marker. */
  readonly sym?: string;
}

function normalizeSwizzleMask(mask: string, line: number, stage: 'vertex' | 'fragment'): string {
  if (mask.length < 1 || mask.length > 4) {
    throw new GlslCompileError(stage, line, `.${mask}`, `Invalid swizzle '.${mask}' at line ${line}.`);
  }
  const map: Record<string, string> = {
    x: 'x', y: 'y', z: 'z', w: 'w',
    r: 'x', g: 'y', b: 'z', a: 'w',
    s: 'x', t: 'y', p: 'z', q: 'w',
  };
  let out = '';
  for (let i = 0; i < mask.length; i++) {
    const ch = map[mask[i]];
    if (!ch) {
      throw new GlslCompileError(stage, line, `.${mask}`, `Invalid swizzle component '${mask[i]}' at line ${line}.`);
    }
    out += ch;
  }
  return out;
}

class TslSsaBuilder {
  readonly nodes: TslIrNode[] = [];
  readonly uniforms: Record<string, TslUniformDef> = Object.create(null);
  private readonly cse = new Map<string, SsaVal>();

  /**
   * @param maxNodes node budget (MAX_TSL_NODES for real graphs).
   * @param foldAll when true, also constant-folds `op()` nodes (used only by
   *     throwaway probe builders that evaluate helpers on constant inputs).
   */
  constructor(
    private readonly maxNodes = MAX_TSL_NODES,
    private readonly foldAll = false,
  ) {}

  private addNode(node: TslIrNode, key: string, constVal?: readonly number[], line = 1, stage: 'vertex' | 'fragment' = 'fragment'): SsaVal {
    const existing = this.cse.get(key);
    if (existing) return existing;
    if (node.args?.some((a) => a < 0)) {
      // Symbolic values (matrices, `cameraPosition`, ...) have no SSA node.
      throw new GlslCompileError(
        stage,
        line,
        node.op,
        `Symbolic Three.js built-in (matrix / cameraPosition / gl_Position) used as an operand of '${node.op}' at line ${line} is unsupported.`,
      );
    }
    if (this.nodes.length >= this.maxNodes) {
      throw new GlslCompileError(
        stage,
        line,
        'node_limit',
        `Transpiled GLSL exceeds MAX_TSL_NODES (${MAX_TSL_NODES}) at line ${line}.`,
      );
    }
    const id = this.nodes.length;
    this.nodes.push(node);
    const val: SsaVal = {id, type: node.type, ...(constVal ? {constVal} : {})};
    this.cse.set(key, val);
    return val;
  }

  constScalar(v: number, line = 1, stage: 'vertex' | 'fragment' = 'fragment'): SsaVal {
    const f = Number.isFinite(v) ? Math.fround(v) : 0;
    const key = `C1:${Object.is(f, -0) ? 0 : f}`;
    return this.addNode({op: 'const', type: 'float', value: [f]}, key, [f], line, stage);
  }

  constVec(vals: readonly number[], line = 1, stage: 'vertex' | 'fragment' = 'fragment'): SsaVal {
    const ty = tslTypeFromArity(vals.length) ?? 'float';
    const clean = vals.map((x) => {
      const f = Number.isFinite(x) ? Math.fround(x) : 0;
      return Object.is(f, -0) ? 0 : f;
    });
    const key = `C${clean.length}:${clean.join(',')}`;
    return this.addNode({op: 'const', type: ty, value: clean}, key, clean, line, stage);
  }

  builtin(name: TslBuiltinName, line = 1, stage: 'vertex' | 'fragment' = 'fragment'): SsaVal {
    const ty: TslType =
      name === 'uv'
        ? 'vec2'
        : name === 'vertexColor'
          ? 'vec4'
          : name === 'time' || name === 'instanceIndex'
            ? 'float'
            : 'vec3';
    return this.addNode({op: 'builtin', type: ty, name}, `B:${name}`, undefined, line, stage);
  }

  uniform(name: string, type: TslType, rawVal: number | readonly number[], line: number, stage: 'vertex' | 'fragment'): SsaVal {
    if (FORBIDDEN_UNIFORM_KEYS.has(name)) {
      throw new GlslCompileError(
        stage,
        line,
        name,
        `Forbidden GLSL uniform name '${name}' at line ${line}.`,
      );
    }
    if (!Object.prototype.hasOwnProperty.call(this.uniforms, name)) {
      if (Object.keys(this.uniforms).length >= MAX_TSL_UNIFORMS) {
        throw new GlslCompileError(
          stage,
          line,
          name,
          `GLSL shader exceeds MAX_TSL_UNIFORMS (${MAX_TSL_UNIFORMS}) at uniform '${name}' (line ${line}).`,
        );
      }
      this.uniforms[name] = {type, value: rawVal};
    }
    return this.addNode({op: 'uniform', type, name}, `U:${name}:${type}`, undefined, line, stage);
  }

  /** SSA handle for an existing node (constants keep their folded value). */
  valueOf(id: number): SsaVal {
    const n = this.nodes[id];
    return {id, type: n.type, ...(n.op === 'const' && n.value ? {constVal: n.value} : {})};
  }

  swizzle(src: SsaVal, rawMask: string, line: number, stage: 'vertex' | 'fragment'): SsaVal {
    const mask = normalizeSwizzleMask(rawMask, line, stage);
    const srcAr = tslTypeArity(src.type);
    const dstTy = tslTypeFromArity(mask.length)!;
    // Validate bounds
    for (let i = 0; i < mask.length; i++) {
      if ('xyzw'.indexOf(mask[i]) >= srcAr) {
        throw new GlslCompileError(
          stage,
          line,
          `.${rawMask}`,
          `Swizzle '.${rawMask}' out of bounds for ${src.type} at line ${line}.`,
        );
      }
    }
    // Identity swizzle
    if (mask === 'xyzw'.slice(0, srcAr)) return src;
    // Constant fold
    if (src.constVal) {
      const folded = Array.from(mask, (c) => src.constVal!['xyzw'.indexOf(c)] ?? 0);
      return this.constVec(folded, line, stage);
    }
    // Scalar broadcast swizzle `.xxx` -> construct
    if (src.type === 'float') {
      return mask.length === 1 ? src : this.construct(dstTy, [src], line, stage);
    }
    // Algebraic simplification: swizzles that read a single argument of a
    // `construct`, or a swizzle of a swizzle, re-target the underlying value
    // (so e.g. `vec4(p, 1.0).xyz` is exactly `p`).
    const srcNode = src.id >= 0 ? this.nodes[src.id] : undefined;
    if (srcNode?.op === 'swizzle' && srcNode.args && srcNode.mask) {
      const composed = Array.from(mask, (c) => srcNode.mask![('xyzw').indexOf(c)]).join('');
      return this.swizzle(this.valueOf(srcNode.args[0]), composed, line, stage);
    }
    if (srcNode?.op === 'construct' && srcNode.args && srcNode.args.length > 1) {
      const spans: Array<{id: number; off: number; ar: number}> = [];
      let off = 0;
      for (const a of srcNode.args) {
        const ar = tslTypeArity(this.nodes[a].type);
        spans.push({id: a, off, ar});
        off += ar;
      }
      const idxs = Array.from(mask, (c) => 'xyzw'.indexOf(c));
      const owner = spans.find((sp) => idxs[0] >= sp.off && idxs[0] < sp.off + sp.ar);
      if (owner && idxs.every((i) => i >= owner.off && i < owner.off + owner.ar)) {
        const sub = idxs.map((i) => 'xyzw'[i - owner.off]).join('');
        return this.swizzle(this.valueOf(owner.id), sub, line, stage);
      }
    }
    return this.addNode(
      {op: 'swizzle', type: dstTy, args: [src.id], mask},
      `SW:${src.id}:${mask}`,
      undefined,
      line,
      stage,
    );
  }

  construct(targetType: TslType, parts: readonly SsaVal[], line: number, stage: 'vertex' | 'fragment'): SsaVal {
    const targetAr = tslTypeArity(targetType);
    if (parts.length === 0) {
      return this.constVec(new Array(targetAr).fill(0), line, stage);
    }
    // Same-type pass-through
    if (parts.length === 1 && parts[0].type === targetType) return parts[0];
    // Narrowing constructor e.g. `vec3(v4)` or `float(v2)`
    if (parts.length === 1 && tslTypeArity(parts[0].type) > targetAr) {
      return this.swizzle(parts[0], 'xyzw'.slice(0, targetAr), line, stage);
    }
    // Constant fold
    if (parts.every((p) => p.constVal !== undefined)) {
      if (parts.length === 1 && parts[0].type === 'float') {
        return this.constVec(new Array(targetAr).fill(parts[0].constVal![0]), line, stage);
      }
      const flat: number[] = [];
      for (const p of parts) flat.push(...p.constVal!);
      if (flat.length >= targetAr) {
        return this.constVec(flat.slice(0, targetAr), line, stage);
      }
    }
    // Scalar broadcast `vec3(f)`
    if (parts.length === 1 && parts[0].type === 'float') {
      return this.addNode(
        {op: 'construct', type: targetType, args: [parts[0].id]},
        `CT:${targetType}:${parts[0].id}`,
        undefined,
        line,
        stage,
      );
    }
    const sum = parts.reduce((acc, p) => acc + tslTypeArity(p.type), 0);
    if (sum !== targetAr) {
      // Allow truncation if slightly oversized (valid GLSL for single arg already handled; reject mismatched multi-arg)
      throw new GlslCompileError(
        stage,
        line,
        targetType,
        `Constructor '${targetType}(...)' expects ${targetAr} components, got ${sum} at line ${line}.`,
      );
    }
    const args = parts.map((p) => p.id);
    return this.addNode(
      {op: 'construct', type: targetType, args},
      `CT:${targetType}:${args.join(',')}`,
      undefined,
      line,
      stage,
    );
  }

  unary(op: TslOpName, a: SsaVal, line: number, stage: 'vertex' | 'fragment'): SsaVal {
    if (a.constVal) {
      const f = foldUnary(op, a.constVal) ?? (this.foldAll ? foldOpAll(op, a.type, [a.constVal]) : null);
      if (f) return this.constVec(f, line, stage);
    }
    return this.addNode(
      {op, type: a.type, args: [a.id]},
      `U1:${op}:${a.id}`,
      undefined,
      line,
      stage,
    );
  }

  binary(op: TslOpName, a: SsaVal, b: SsaVal, line: number, stage: 'vertex' | 'fragment'): SsaVal {
    const outTy = resolveBroadcastType(a.type, b.type, line, stage, op);
    // Constant fold
    if (a.constVal && b.constVal) {
      const f =
        foldBinary(op, a.constVal, b.constVal, tslTypeArity(outTy)) ??
        (this.foldAll ? foldOpAll(op, outTy, [a.constVal, b.constVal]) : null);
      if (f) return this.constVec(f, line, stage);
    }
    // Simple algebraic simplifications
    if (op === 'add' && b.constVal?.every((x) => x === 0) && a.type === outTy) return a;
    if (op === 'add' && a.constVal?.every((x) => x === 0) && b.type === outTy) return b;
    if (op === 'sub' && b.constVal?.every((x) => x === 0) && a.type === outTy) return a;
    if (op === 'mul' && b.constVal?.every((x) => x === 1) && a.type === outTy) return a;
    if (op === 'mul' && a.constVal?.every((x) => x === 1) && b.type === outTy) return b;
    if (op === 'div' && b.constVal?.every((x) => x === 1) && a.type === outTy) return a;
    return this.addNode(
      {op, type: outTy, args: [a.id, b.id]},
      `B2:${op}:${outTy}:${a.id},${b.id}`,
      undefined,
      line,
      stage,
    );
  }

  op(op: TslOpName, outTy: TslType, args: readonly SsaVal[], line: number, stage: 'vertex' | 'fragment'): SsaVal {
    if (this.foldAll && args.every((a) => a.constVal !== undefined)) {
      const f = foldOpAll(op, outTy, args.map((a) => a.constVal!));
      if (f) return this.constVec(f, line, stage);
    }
    const ids = args.map((a) => a.id);
    return this.addNode(
      {op, type: outTy, args: ids},
      `OP:${op}:${outTy}:${ids.join(',')}`,
      undefined,
      line,
      stage,
    );
  }

  /** Re-creates `node` with new args (used when rewriting varying subgraphs). */
  withArgs(node: TslIrNode, args: readonly number[], line: number, stage: 'vertex' | 'fragment'): SsaVal {
    const key = `RW:${node.op}:${node.type}:${node.mask ?? ''}:${node.name ?? ''}:${args.join(',')}`;
    return this.addNode({...node, args}, key, undefined, line, stage);
  }

  mix(a: SsaVal, b: SsaVal, t: SsaVal, line: number, stage: 'vertex' | 'fragment'): SsaVal {
    // Align a and b types if one is scalar and the other is vector
    let aa = a;
    let bb = b;
    if (aa.type !== bb.type) {
      const outTy = resolveBroadcastType(aa.type, bb.type, line, stage, 'mix');
      if (aa.type === 'float') aa = this.construct(outTy, [aa], line, stage);
      if (bb.type === 'float') bb = this.construct(outTy, [bb], line, stage);
    }
    if (aa.id === bb.id) return aa;
    if (t.constVal && t.type === 'float') {
      if (t.constVal[0] === 0) return aa;
      if (t.constVal[0] === 1) return bb;
    }
    if (t.type !== 'float' && t.type !== aa.type) {
      throw new GlslCompileError(stage, line, 'mix', `Incompatible mix weight type '${t.type}' for '${aa.type}' at line ${line}.`);
    }
    return this.op('mix', aa.type, [aa, bb, t], line, stage);
  }

  step(edge: SsaVal, x: SsaVal, line: number, stage: 'vertex' | 'fragment'): SsaVal {
    let e = edge;
    let xv = x;
    if (e.type !== xv.type && e.type !== 'float') {
      if (xv.type === 'float') {
        xv = this.construct(e.type, [xv], line, stage);
      } else {
        throw new GlslCompileError(stage, line, 'step', `Incompatible step types '${e.type}', '${xv.type}' at line ${line}.`);
      }
    }
    if (e.constVal && xv.constVal) {
      const ar = tslTypeArity(xv.type);
      const out: number[] = [];
      for (let i = 0; i < ar; i++) {
        const ev = e.constVal.length === 1 ? e.constVal[0] : e.constVal[i];
        const xval = xv.constVal.length === 1 ? xv.constVal[0] : xv.constVal[i];
        out.push(xval < ev ? 0 : 1);
      }
      return this.constVec(out, line, stage);
    }
    return this.op('step', xv.type, [e, xv], line, stage);
  }
}

function resolveBroadcastType(
  a: TslType,
  b: TslType,
  line: number,
  stage: 'vertex' | 'fragment',
  op: string,
): TslType {
  if (a === b) return a;
  if (a === 'float') return b;
  if (b === 'float') return a;
  throw new GlslCompileError(
    stage,
    line,
    op,
    `Incompatible operand types '${a}' and '${b}' for '${op}' at line ${line}.`,
  );
}

function foldUnary(op: TslOpName, v: readonly number[]): number[] | null {
  switch (op) {
    case 'neg': return v.map((x) => -x);
    case 'abs': return v.map((x) => Math.abs(x));
    case 'sign': return v.map((x) => (x > 0 ? 1 : x < 0 ? -1 : 0));
    case 'floor': return v.map((x) => Math.floor(x));
    case 'ceil': return v.map((x) => Math.ceil(x));
    case 'fract': return v.map((x) => x - Math.floor(x));
    case 'sqrt': return v.map((x) => Math.sqrt(Math.max(x, 0)));
    case 'sin': return v.map((x) => Math.sin(x));
    case 'cos': return v.map((x) => Math.cos(x));
    case 'exp': return v.map((x) => Math.exp(Math.max(-80, Math.min(80, x))));
    case 'log': return v.map((x) => Math.log(Math.max(x, 1e-8)));
    default: return null;
  }
}

/**
 * Constant folding for the remaining ops, mirroring `cpu.ts` semantics. Only
 * used by probe builders (`foldAll`), never for emitted graphs.
 */
function foldOpAll(
  op: TslOpName,
  outTy: TslType,
  args: ReadonlyArray<readonly number[]>,
): number[] | null {
  const ar = tslTypeArity(outTy);
  const comp = (v: readonly number[], i: number) => (v.length === 1 ? v[0] : v[i] ?? 0);
  const each = (f: (i: number) => number) => Array.from({length: ar}, (_, i) => f(i));
  const [a, b, c] = args;
  switch (op) {
    case 'dot': {
      let s = 0;
      for (let i = 0; i < a.length; i++) s += a[i] * comp(b, i);
      return [s];
    }
    case 'length':
      return [Math.hypot(...a)];
    case 'distance':
      return [Math.hypot(...a.map((x, i) => x - comp(b, i)))];
    case 'normalize': {
      const l = Math.hypot(...a);
      return a.map((x) => (l > 1e-6 ? x / l : 0));
    }
    case 'mod':
      return each((i) => {
        const x = comp(a, i);
        const y = comp(b, i);
        return Math.abs(y) < 1e-6 ? 0 : x - y * Math.floor(x / y);
      });
    case 'clamp':
      return each((i) => {
        const lo = Math.min(comp(b, i), comp(c, i));
        const hi = Math.max(comp(b, i), comp(c, i));
        return Math.min(Math.max(comp(a, i), lo), hi);
      });
    case 'mix':
      return each((i) => comp(a, i) + (comp(b, i) - comp(a, i)) * comp(c, i));
    case 'cross':
      return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
      ];
    default:
      return null;
  }
}

function foldBinary(
  op: TslOpName,
  a: readonly number[],
  b: readonly number[],
  ar: number,
): number[] | null {
  const out: number[] = [];
  for (let i = 0; i < ar; i++) {
    const av = a.length === 1 ? a[0] : a[i];
    const bv = b.length === 1 ? b[0] : b[i];
    switch (op) {
      case 'add': out.push(av + bv); break;
      case 'sub': out.push(av - bv); break;
      case 'mul': out.push(av * bv); break;
      case 'div': {
        const d = Math.abs(bv) < 1e-6 ? (bv < 0 ? -1e-6 : 1e-6) : bv;
        out.push(av / d);
        break;
      }
      case 'min': out.push(Math.min(av, bv)); break;
      case 'max': out.push(Math.max(av, bv)); break;
      default: return null;
    }
  }
  return out;
}

// ---- Uniform Value Extractor ----

// tslint:disable-next-line:no-any Heterogeneous Three.js uniform objects.
function extractUniformValue(rawUniforms: Record<string, any> | undefined, name: string, type: TslType): number | number[] {
  const entry =
    rawUniforms && Object.prototype.hasOwnProperty.call(rawUniforms, name)
      ? rawUniforms[name]
      : undefined;
  const val = entry && typeof entry === 'object' && 'value' in entry ? entry.value : entry;
  const ar = tslTypeArity(type);
  if (ar === 1) {
    if (typeof val === 'number' && Number.isFinite(val)) return Math.fround(val);
    if (typeof val === 'boolean') return val ? 1 : 0;
    return 0;
  }
  if (val && typeof val === 'object') {
    // THREE.Color (r, g, b)
    if (val.isColor || (typeof val.r === 'number' && typeof val.g === 'number' && typeof val.b === 'number')) {
      const arr = [
        Number.isFinite(val.r) ? Math.fround(val.r) : 0,
        Number.isFinite(val.g) ? Math.fround(val.g) : 0,
        Number.isFinite(val.b) ? Math.fround(val.b) : 0,
        1,
      ];
      return arr.slice(0, ar);
    }
    // THREE.Vector2 / Vector3 / Vector4
    if (typeof val.x === 'number' && typeof val.y === 'number') {
      const arr = [
        Number.isFinite(val.x) ? Math.fround(val.x) : 0,
        Number.isFinite(val.y) ? Math.fround(val.y) : 0,
        typeof val.z === 'number' && Number.isFinite(val.z) ? Math.fround(val.z) : 0,
        typeof val.w === 'number' && Number.isFinite(val.w) ? Math.fround(val.w) : 0,
      ];
      return arr.slice(0, ar);
    }
    if (Array.isArray(val) || ArrayBuffer.isView(val)) {
      const seq = Array.from(val as ArrayLike<number>);
      const out: number[] = [];
      for (let i = 0; i < ar; i++) {
        const n = Number(seq[i] ?? 0);
        out.push(Number.isFinite(n) ? Math.fround(n) : 0);
      }
      return out;
    }
  }
  // Hex number for Color uniform (e.g. `0xff0000`)
  if (typeof val === 'number' && Number.isFinite(val) && ar >= 3) {
    const hex = Math.floor(val);
    const srgbToLin = (c: number) =>
      c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    const r = srgbToLin(((hex >> 16) & 255) / 255);
    const g = srgbToLin(((hex >> 8) & 255) / 255);
    const b = srgbToLin((hex & 255) / 255);
    return ar === 3 ? [Math.fround(r), Math.fround(g), Math.fround(b)] : [Math.fround(r), Math.fround(g), Math.fround(b), 1];
  }
  return new Array(ar).fill(0);
}

// ---- SSA Evaluator / Lowerer ----

interface LowerEnv {
  readonly vars: Map<string, SsaVal>;
  readonly parent?: LowerEnv;
}

function envGet(env: LowerEnv, name: string): SsaVal | undefined {
  let cur: LowerEnv | undefined = env;
  while (cur) {
    const v = cur.vars.get(name);
    if (v !== undefined) return v;
    cur = cur.parent;
  }
  return undefined;
}

function envSetExisting(env: LowerEnv, name: string, val: SsaVal): boolean {
  let cur: LowerEnv | undefined = env;
  while (cur) {
    if (cur.vars.has(name)) {
      cur.vars.set(name, val);
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function envSnapshotNames(env: LowerEnv): Map<string, SsaVal> {
  const snap = new Map<string, SsaVal>();
  const chain: LowerEnv[] = [];
  let cur: LowerEnv | undefined = env;
  while (cur) {
    chain.push(cur);
    cur = cur.parent;
  }
  for (let i = chain.length - 1; i >= 0; i--) {
    for (const [k, v] of chain[i].vars) snap.set(k, v);
  }
  return snap;
}

function cloneEnv(env: LowerEnv): LowerEnv {
  return {
    vars: new Map(env.vars),
    parent: env.parent ? cloneEnv(env.parent) : undefined,
  };
}

/** Symbolic varyings that stay exact when interpolated and normalized per fragment. */
const PASSABLE_VARYING_SYMS = new Set(['worldNormalDir', 'viewDirUnnorm', 'viewDirUnnormNeg']);

const SNOISE_NAMES = new Set(['snoise', 'simplexNoise', 'simplexNoise2D', 'simplexNoise3D']);

const SNOISE_PROBES_2D: ReadonlyArray<readonly number[]> = [
  [0.3, 0.7], [1.7, -2.2], [12.5, 3.1], [-5.3, 8.9], [100.1, -50.7], [0.05, 0.02],
];
const SNOISE_PROBES_3D: ReadonlyArray<readonly number[]> = [
  [0.3, 0.7, 0.1], [1.7, -2.2, 3.3], [12.5, 3.1, -7.4], [-5.3, 8.9, 0.6], [40.1, -20.7, 9.2], [0.05, 0.02, 0.4],
];

const MATRIX_CHAIN_BY_NAME: Readonly<Record<string, string>> = {
  modelMatrix: 'M',
  viewMatrix: 'V',
  projectionMatrix: 'P',
  modelViewMatrix: 'VM',
  normalMatrix: 'N',
};

const CHAIN_LETTER_NAMES: Readonly<Record<string, string>> = {
  P: 'projectionMatrix',
  V: 'viewMatrix',
  M: 'modelMatrix',
  N: 'normalMatrix',
  m: 'mat3(modelMatrix)',
};

function chainName(chain: string): string {
  return Array.from(chain, (c) => CHAIN_LETTER_NAMES[c] ?? c).join(' * ');
}

function matChain(v: SsaVal): string | null {
  return v.sym?.startsWith('mat:') ? v.sym.slice(4) : null;
}

function parseTransformedSym(
  v: SsaVal,
): {kind: 'pos' | 'dir'; chain: string; id: number} | null {
  const m = v.sym ? /^(pos|dir):([A-Za-z]+):(\d+)$/.exec(v.sym) : null;
  return m ? {kind: m[1] as 'pos' | 'dir', chain: m[2], id: Number(m[3])} : null;
}

function describeSym(sym: string, poison?: ReadonlyMap<string, string>): string {
  if (sym.startsWith('poison:')) {
    const n = sym.slice(7);
    return `varying '${n}' (written in the vertex shader as ${poison?.get(n) ?? 'an unsupported built-in expression'})`;
  }
  if (sym.startsWith('mat:')) return `matrix '${chainName(sym.slice(4))}'`;
  const t = /^(pos|dir):([A-Za-z]+):\d+$/.exec(sym);
  if (t) {
    return `${t[1] === 'pos' ? 'position' : 'direction'} transformed by '${chainName(t[2])}'`;
  }
  switch (sym) {
    case 'cameraPosition':
      return "'cameraPosition'";
    case 'viewNormalDir':
      return 'a view-space normal (normalMatrix * normal: not representable in extras.tsl, use normalize(mat3(modelMatrix) * normal) for a world-space normal)';
    case 'worldNormalDir':
      return 'an unnormalized world normal (mat3(modelMatrix) * normal: only normalize() of it is supported)';
    case 'viewDirUnnorm':
      return 'an unnormalized view vector (cameraPosition - worldPosition: only normalize() of it is supported)';
    case 'viewDirUnnormNeg':
      return 'an unnormalized camera-to-surface vector (worldPosition - cameraPosition: only normalize() of it is supported)';
    case 'gl_Position':
      return "'gl_Position'";
    default:
      return `'${sym}'`;
  }
}

interface StageLowererOptions {
  readonly incomingVaryings?: ReadonlyMap<string, SsaVal>;
  /** Vertex varyings whose value is not representable (name -> description). */
  readonly poisonedVaryings?: ReadonlyMap<string, string>;
  readonly maxUnroll?: number;
  readonly timeUniformNames: ReadonlySet<string>;
  /** True when time uniforms were inferred from naming conventions (TL115 note). */
  readonly timeAssumed: boolean;
  /** Uniforms measured to hold elapsed seconds (mapped without a note). */
  readonly measuredTimeUniformNames?: ReadonlySet<string>;
  /** Collects the uniform names mapped to the `time` builtin. */
  readonly timeUniformsOut?: Set<string>;
  /** Probe mode: evaluate a helper on constant inputs (no builtin substitution). */
  readonly probe?: boolean;
}

class StageLowerer {
  private readonly callStack = new Set<string>();
  private inlineDepth = 0;
  private lowerSteps = 0;
  private glPositionSourcePos: SsaVal | null = null;
  private glPositionWritten = false;
  private readonly outVaryings = new Map<string, SsaVal>();
  private readonly poisoned = new Map<string, string>();
  private readonly worldPosSources = new Set<number>();
  private readonly canonicalNoiseCache = new Map<FuncDecl, boolean>();
  private rootEnvRef: LowerEnv | null = null;
  readonly notes: string[] = [];

  constructor(
    private readonly stage: 'vertex' | 'fragment',
    private readonly parsed: ParsedShader,
    private readonly ssa: TslSsaBuilder,
    // tslint:disable-next-line:no-any Three.js uniform map
    private readonly rawUniforms: Record<string, any> | undefined,
    private readonly opts: StageLowererOptions,
  ) {}

  private get maxUnroll(): number {
    return this.opts.maxUnroll ?? MAX_GLSL_UNROLL;
  }

  private fail(line: number, construct: string, reason: string): never {
    throw new GlslCompileError(this.stage, line, construct, reason);
  }

  private note(msg: string): void {
    if (!this.notes.includes(msg)) this.notes.push(msg);
  }

  /** SHADE-20: symbolic built-ins must never leak into ordinary arithmetic. */
  private requireValue(v: SsaVal, line: number, construct: string): SsaVal {
    if (v.sym || v.id < 0) {
      this.fail(
        line,
        construct,
        `${describeSym(v.sym ?? '?', this.opts.poisonedVaryings)} cannot be used in '${construct}' at line ${line}.`,
      );
    }
    return v;
  }

  private bumpStep(line: number, what: string): void {
    this.lowerSteps++;
    if (this.lowerSteps > MAX_GLSL_LOWER_STEPS) {
      throw new GlslCompileError(
        this.stage,
        line,
        'complexity_limit',
        `GLSL ${this.stage} shader exceeded MAX_GLSL_LOWER_STEPS (${MAX_GLSL_LOWER_STEPS}) at '${what}' (line ${line}).`,
      );
    }
  }

  lower(): {
    readonly varyings: Map<string, SsaVal>;
    readonly poisonedVaryings: Map<string, string>;
    readonly displacedPosition: SsaVal | null;
    readonly fragColor: SsaVal | null;
  } {
    const rootEnv: LowerEnv = {vars: new Map()};
    this.rootEnvRef = rootEnv;

    // Seed stage builtins
    const symVal = (sym: string, type: TslType = 'vec3'): SsaVal => ({
      id: -1,
      type,
      sym,
    });
    for (const mName of BUILTIN_MATRIX_NAMES) {
      rootEnv.vars.set(mName, symVal(`mat:${MATRIX_CHAIN_BY_NAME[mName]}`, 'vec4'));
    }
    rootEnv.vars.set('cameraPosition', symVal('cameraPosition', 'vec3'));

    if (this.stage === 'vertex') {
      rootEnv.vars.set('position', this.ssa.builtin('positionLocal', 1, 'vertex'));
      rootEnv.vars.set('normal', this.ssa.builtin('normalLocal', 1, 'vertex'));
      rootEnv.vars.set('uv', this.ssa.builtin('uv', 1, 'vertex'));
      rootEnv.vars.set('color', this.ssa.builtin('vertexColor', 1, 'vertex'));
      rootEnv.vars.set('gl_Position', symVal('gl_Position', 'vec4'));
    } else {
      // Implicit fragment outputs & common Three.js varying aliases
      rootEnv.vars.set('gl_FragColor', this.ssa.constVec([0, 0, 0, 1], 1, 'fragment'));
      if (this.opts.incomingVaryings) {
        for (const [k, v] of this.opts.incomingVaryings) {
          rootEnv.vars.set(k, v);
        }
      }
      if (this.opts.poisonedVaryings) {
        for (const k of this.opts.poisonedVaryings.keys()) {
          rootEnv.vars.set(k, symVal(`poison:${k}`, 'vec3'));
        }
      }
    }

    // Track explicit fragment `out vec4` variable name (GLSL ES 3.0)
    let fragOutName = 'gl_FragColor';
    const declaredVaryingOutputs = new Set<string>();

    // Register global declarations
    for (const g of this.parsed.globals) {
      if (g.type === 'mat2' || g.type === 'mat3' || g.type === 'mat4') {
        if (g.qualifier === 'uniform' && BUILTIN_MATRIX_NAMES.has(g.name)) {
          rootEnv.vars.set(g.name, symVal(`mat:${MATRIX_CHAIN_BY_NAME[g.name]}`, 'vec4'));
          continue;
        }
        throw new GlslCompileError(
          this.stage,
          g.line,
          g.type,
          `GLSL matrix '${g.type} ${g.name}' at line ${g.line} is unsupported.`,
        );
      }
      const tslTy = glslToTslType(g.type);
      if (!tslTy) {
        throw new GlslCompileError(
          this.stage,
          g.line,
          g.type,
          `Unsupported global type '${g.type}' at line ${g.line}.`,
        );
      }
      if (g.qualifier === 'uniform') {
        if (g.name === 'cameraPosition' && tslTy === 'vec3') {
          rootEnv.vars.set(g.name, symVal('cameraPosition', 'vec3'));
          continue;
        }
        const measuredTime = this.opts.measuredTimeUniformNames?.has(g.name) === true;
        if (
          tslTy === 'float' &&
          !g.isInt &&
          (measuredTime || this.opts.timeUniformNames.has(g.name))
        ) {
          rootEnv.vars.set(g.name, this.ssa.builtin('time', g.line, this.stage));
          this.opts.timeUniformsOut?.add(g.name);
          if (this.opts.timeAssumed && !measuredTime) {
            this.note(
              `uniform '${g.name}' is assumed to hold elapsed seconds and is mapped to the TSL time builtin; a different clock scale or offset animates differently.`,
            );
          }
          continue;
        }
        let val = extractUniformValue(this.rawUniforms, g.name, tslTy);
        if (g.isInt) {
          // WebGL `uniform1i` truncates toward zero.
          val = Array.isArray(val) ? val.map((x) => Math.trunc(x)) : Math.trunc(val as number);
        }
        const u = this.ssa.uniform(g.name, tslTy, val, g.line, this.stage);
        rootEnv.vars.set(g.name, g.isInt ? {...u, isInt: true} : u);
        continue;
      }
      if (this.stage === 'vertex' && (g.qualifier === 'attribute' || g.qualifier === 'in')) {
        if (g.name === 'position') {
          rootEnv.vars.set(g.name, this.ssa.builtin('positionLocal', g.line, 'vertex'));
        } else if (g.name === 'normal') {
          rootEnv.vars.set(g.name, this.ssa.builtin('normalLocal', g.line, 'vertex'));
        } else if (g.name === 'uv') {
          rootEnv.vars.set(g.name, this.ssa.builtin('uv', g.line, 'vertex'));
        } else if (g.name === 'color') {
          rootEnv.vars.set(g.name, this.ssa.builtin('vertexColor', g.line, 'vertex'));
        } else {
          throw new GlslCompileError(
            this.stage,
            g.line,
            g.name,
            `Unsupported vertex attribute '${g.name}' at line ${g.line}.`,
          );
        }
        continue;
      }
      if (this.stage === 'vertex' && (g.qualifier === 'varying' || g.qualifier === 'out')) {
        declaredVaryingOutputs.add(g.name);
        rootEnv.vars.set(g.name, this.ssa.constVec(new Array(tslTypeArity(tslTy)).fill(0), g.line, 'vertex'));
        continue;
      }
      if (this.stage === 'fragment' && (g.qualifier === 'varying' || g.qualifier === 'in')) {
        if (!rootEnv.vars.has(g.name)) {
          rootEnv.vars.set(g.name, this.inferFragmentVaryingBuiltin(g.name, tslTy, g.line));
        }
        continue;
      }
      if (this.stage === 'fragment' && g.qualifier === 'out') {
        if (tslTy === 'vec4') {
          fragOutName = g.name;
          rootEnv.vars.set(g.name, this.ssa.constVec([0, 0, 0, 1], g.line, 'fragment'));
        }
        continue;
      }
      // `const` or plain global
      const initVal = g.init
        ? this.coerceType(this.lowerExpr(g.init, rootEnv), tslTy, g.line)
        : this.ssa.constVec(new Array(tslTypeArity(tslTy)).fill(0), g.line, this.stage);
      rootEnv.vars.set(g.name, {...initVal, isInt: g.isInt});
    }

    if (!this.parsed.mainFn) {
      return {varyings: new Map(), poisonedVaryings: new Map(), displacedPosition: null, fragColor: null};
    }

    let wroteFragOut = false;
    // SHADE-18: `main()` locals live in their own scope so helper functions
    // (which only see globals) are never affected by them.
    const mainEnv: LowerEnv = {vars: new Map(), parent: rootEnv};
    for (const s of this.parsed.mainFn.body) {
      const ret = this.lowerStmt(s, mainEnv, fragOutName, () => {
        wroteFragOut = true;
      });
      if (ret !== undefined) break;
    }

    if (this.stage === 'vertex') {
      if (!this.glPositionWritten || !this.glPositionSourcePos) {
        this.fail(
          this.parsed.mainFn.line,
          'gl_Position',
          `Vertex shader never writes gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0).`,
        );
      }
      const rawPos = this.ssa.builtin('positionLocal', 1, 'vertex');
      const src = this.glPositionSourcePos!;
      const displaced = src.id !== rawPos.id ? src : null;
      // SHADE-4: `positionWorld` in extras.tsl is the world position of the
      // vertex actually rendered; any other world position is inexpressible.
      const expectedWorldSrc = displaced ? displaced.id : rawPos.id;
      for (const id of this.worldPosSources) {
        if (id !== expectedWorldSrc) {
          this.fail(
            this.parsed.mainFn.line,
            'modelMatrix',
            displaced
              ? `World position of the undisplaced (or a differently displaced) vertex is used while gl_Position is displaced; extras.tsl positionWorld always refers to the rendered vertex.`
              : `World position of a modified vertex position is used while gl_Position is not displaced; extras.tsl positionWorld always refers to the rendered vertex.`,
          );
        }
      }
      for (const vName of declaredVaryingOutputs) {
        const v = rootEnv.vars.get(vName);
        if (!v) continue;
        if (v.sym) {
          if (PASSABLE_VARYING_SYMS.has(v.sym)) this.outVaryings.set(vName, v);
          else this.poisoned.set(vName, describeSym(v.sym));
          continue;
        }
        const rewritten = displaced
          ? this.rewriteVaryingForFragment(vName, v, displaced, rawPos)
          : v;
        if (this.varyingDegree(rewritten.id, new Map()) > 1) {
          this.note(
            `varying '${vName}' is a non-affine function of vertex attributes; extras.tsl evaluates it per fragment instead of interpolating per-vertex values.`,
          );
        }
        this.outVaryings.set(vName, rewritten);
      }
      return {
        varyings: this.outVaryings,
        poisonedVaryings: this.poisoned,
        displacedPosition: displaced,
        fragColor: null,
      };
    }

    const fc = wroteFragOut ? (rootEnv.vars.get(fragOutName) ?? null) : null;
    if (fc) this.requireValue(fc, this.parsed.mainFn.line, fragOutName);
    return {varyings: this.outVaryings, poisonedVaryings: this.poisoned, displacedPosition: null, fragColor: fc};
  }

  /**
   * Follows `construct` / `swizzle` chains to the node component that provides
   * component `c` of `v` (`id === -2` with `value` for constants).
   */
  private componentSource(v: SsaVal, c: number): {id: number; comp: number; value?: number} {
    if (v.constVal) {
      return {id: -2, comp: c, value: v.constVal.length === 1 ? v.constVal[0] : v.constVal[c]};
    }
    let id = v.id;
    let comp = c;
    for (let guard = 0; guard < 64 && id >= 0; guard++) {
      const n = this.ssa.nodes[id];
      if (n.op === 'const') {
        const vals = n.value ?? [0];
        return {id: -2, comp, value: vals.length === 1 ? vals[0] : vals[comp]};
      }
      if (n.op === 'swizzle' && n.args && n.mask) {
        const idx = 'xyzw'.indexOf(n.mask[comp] ?? 'x');
        id = n.args[0];
        comp = idx;
        continue;
      }
      if (n.op === 'construct' && n.args) {
        const args = n.args;
        if (args.length === 1 && this.ssa.nodes[args[0]].type === 'float') {
          id = args[0];
          comp = 0;
          continue;
        }
        let off = 0;
        let found = false;
        for (const a of args) {
          const ar = tslTypeArity(this.ssa.nodes[a].type);
          if (comp < off + ar) {
            id = a;
            comp -= off;
            found = true;
            break;
          }
          off += ar;
        }
        if (!found) break;
        continue;
      }
      break;
    }
    return {id, comp};
  }

  /**
   * SHADE-6: in the fragment stage `positionLocal` is the *displaced* position,
   * so varyings are rewritten in terms of it. References to the undisplaced
   * position that the displacement does not preserve are rejected.
   */
  private rewriteVaryingForFragment(
    name: string,
    v: SsaVal,
    displaced: SsaVal,
    rawPos: SsaVal,
  ): SsaVal {
    const memo = new Map<number, number>();
    const line = this.parsed.mainFn?.line ?? 1;
    const preserved = (comp: number): boolean => {
      const s = this.componentSource(displaced, comp);
      return s.id === rawPos.id && s.comp === comp;
    };
    // Nodes (or node components) that *are* components of the displaced
    // position map to the fragment-stage (displaced) positionLocal component.
    const compKey = new Map<string, number>();
    for (let c = 0; c < 3; c++) {
      const s = this.componentSource(displaced, c);
      if (s.id >= 0) compKey.set(`${s.id}:${s.comp}`, c);
    }
    const visit = (id: number): number => {
      if (id === displaced.id) return rawPos.id;
      const hit = memo.get(id);
      if (hit !== undefined) return hit;
      const node = this.ssa.nodes[id];
      let out = id;
      const ar = tslTypeArity(node.type);
      const comps: number[] = [];
      for (let k = 0; k < ar; k++) {
        const c = compKey.get(`${id}:${k}`);
        if (c === undefined) break;
        comps.push(c);
      }
      if (comps.length === ar && id !== rawPos.id) {
        out = this.ssa.swizzle(
          this.ssa.valueOf(rawPos.id),
          comps.map((c) => 'xyzw'[c]).join(''),
          line,
          'vertex',
        ).id;
      } else if (id === rawPos.id) {
        if (![0, 1, 2].every(preserved)) {
          this.fail(
            line,
            name,
            `Varying '${name}' depends on the undisplaced vertex position while gl_Position is displaced; extras.tsl only exposes the displaced position to the fragment stage.`,
          );
        }
      } else if (node.op === 'swizzle' && node.args?.[0] === rawPos.id && node.mask) {
        if (!Array.from(node.mask, (ch) => 'xyzw'.indexOf(ch)).every(preserved)) {
          this.fail(
            line,
            name,
            `Varying '${name}' depends on undisplaced position component(s) '.${node.mask}' while gl_Position displaces them; extras.tsl only exposes the displaced position to the fragment stage.`,
          );
        }
      } else if (node.args && node.args.length > 0) {
        const newArgs = node.args.map(visit);
        if (newArgs.some((a, i) => a !== node.args![i])) {
          out = this.ssa.withArgs(node, newArgs, line, 'vertex').id;
        }
      }
      memo.set(id, out);
      return out;
    };
    const id = visit(v.id);
    if (id === v.id) return v;
    return {id, type: v.type, ...(v.isInt ? {isInt: true} : {})};
  }

  /** Polynomial degree of a varying in the vertex attributes (capped at 2). */
  private varyingDegree(id: number, memo: Map<number, number>): number {
    const hit = memo.get(id);
    if (hit !== undefined) return hit;
    const n = this.ssa.nodes[id];
    const args = n.args ?? [];
    const deg = (i: number) => this.varyingDegree(args[i], memo);
    let d: number;
    switch (n.op) {
      case 'const':
      case 'uniform':
        d = 0;
        break;
      case 'builtin':
        d = n.name === 'time' || n.name === 'instanceIndex' ? 0 : 1;
        break;
      case 'neg':
      case 'swizzle':
      case 'construct':
      case 'add':
      case 'sub':
        d = Math.max(0, ...args.map((_, i) => deg(i)));
        break;
      case 'mul':
        d = deg(0) + deg(1);
        break;
      case 'div':
        d = deg(1) === 0 ? deg(0) : 2;
        break;
      case 'mix':
        d = Math.max(deg(0), deg(1)) + deg(2);
        break;
      default:
        d = args.every((_, i) => deg(i) === 0) ? 0 : 2;
        break;
    }
    d = Math.min(2, d);
    memo.set(id, d);
    return d;
  }

  private inferFragmentVaryingBuiltin(name: string, type: TslType, line: number): SsaVal {
    const low = name.toLowerCase();
    if (type === 'vec2' && (low.includes('uv') || low.includes('texcoord'))) {
      return this.ssa.builtin('uv', line, 'fragment');
    }
    if (type === 'vec3' && low.includes('normal')) {
      return this.ssa.builtin(low.includes('local') ? 'normalLocal' : 'normalWorld', line, 'fragment');
    }
    if (type === 'vec3' && (low.includes('view') || low.includes('eye'))) {
      return this.ssa.builtin('viewDirection', line, 'fragment');
    }
    if (type === 'vec3' && (low.includes('worldpos') || low.includes('worldposition') || low.includes('wpos'))) {
      return this.ssa.builtin('positionWorld', line, 'fragment');
    }
    if (type === 'vec3' && low.includes('pos')) {
      return this.ssa.builtin('positionLocal', line, 'fragment');
    }
    if ((type === 'vec3' || type === 'vec4') && low.includes('color')) {
      const vc = this.ssa.builtin('vertexColor', line, 'fragment');
      return type === 'vec3' ? this.ssa.swizzle(vc, 'xyz', line, 'fragment') : vc;
    }
    throw new GlslCompileError(
      'fragment',
      line,
      name,
      `Unbound varying '${name}' (${type}) at line ${line}; provide matching vertexShader or standard varying name.`,
    );
  }

  private coerceType(v: SsaVal, dstTy: TslType, line: number): SsaVal {
    if (v.sym) return v;
    if (v.type === dstTy) return v;
    if (v.type === 'float') return this.ssa.construct(dstTy, [v], line, this.stage);
    throw new GlslCompileError(
      this.stage,
      line,
      dstTy,
      `Cannot assign '${v.type}' to '${dstTy}' at line ${line}.`,
    );
  }

  /** GLSL integer truncation toward zero: `sign(x) * floor(abs(x))`. */
  private truncInt(v: SsaVal, line: number): SsaVal {
    const s = this.ssa.unary('sign', v, line, this.stage);
    const f = this.ssa.unary('floor', this.ssa.unary('abs', v, line, this.stage), line, this.stage);
    return {...this.ssa.binary('mul', s, f, line, this.stage), isInt: true};
  }

  /** Arithmetic with GLSL integer semantics when both operands are integers. */
  private arith(op: 'add' | 'sub' | 'mul' | 'div' | 'mod', a: SsaVal, b: SsaVal, line: number): SsaVal {
    this.requireValue(a, line, op);
    this.requireValue(b, line, op);
    const r = this.ssa.binary(op, a, b, line, this.stage);
    if (a.isInt && b.isInt) {
      return op === 'div' ? this.truncInt(r, line) : {...r, isInt: true};
    }
    return r.isInt ? {...r, isInt: false} : r;
  }

  private lowerStmt(
    stmt: Stmt,
    env: LowerEnv,
    fragOutName: string,
    onFragWrite: () => void,
  ): SsaVal | undefined {
    this.bumpStep(stmt.line, stmt.kind);
    switch (stmt.kind) {
      case 'var': {
        if (stmt.type === 'mat2' || stmt.type === 'mat3' || stmt.type === 'mat4') {
          throw new GlslCompileError(
            this.stage,
            stmt.line,
            stmt.type,
            `GLSL matrix variable '${stmt.type}' at line ${stmt.line} is unsupported.`,
          );
        }
        const tslTy = glslToTslType(stmt.type)!;
        for (const d of stmt.decls) {
          const val = d.init
            ? this.coerceType(this.lowerExpr(d.init, env, fragOutName, onFragWrite), tslTy, stmt.line)
            : this.ssa.constVec(new Array(tslTypeArity(tslTy)).fill(0), stmt.line, this.stage);
          env.vars.set(d.name, {...val, isInt: stmt.isInt});
        }
        return undefined;
      }
      case 'expr': {
        this.lowerExpr(stmt.expr, env, fragOutName, onFragWrite);
        return undefined;
      }
      case 'block': {
        const childEnv: LowerEnv = {vars: new Map(), parent: env};
        for (const s of stmt.stmts) {
          const r = this.lowerStmt(s, childEnv, fragOutName, onFragWrite);
          if (r !== undefined) return r;
        }
        return undefined;
      }
      case 'return': {
        if (!stmt.expr) return this.ssa.constScalar(0, stmt.line, this.stage);
        return this.lowerExpr(stmt.expr, env, fragOutName, onFragWrite);
      }
      case 'if': {
        const cond = this.requireValue(this.lowerExpr(stmt.cond, env, fragOutName, onFragWrite), stmt.line, 'if');
        if (cond.type !== 'float') {
          throw new GlslCompileError(
            this.stage,
            stmt.line,
            'if',
            `Condition of 'if' at line ${stmt.line} must be scalar/bool.`,
          );
        }
        // Compile-time constant branch pruning
        if (cond.constVal) {
          if (cond.constVal[0] !== 0) {
            return this.lowerStmt(stmt.thenStmt, env, fragOutName, onFragWrite);
          }
          if (stmt.elseStmt) {
            return this.lowerStmt(stmt.elseStmt, env, fragOutName, onFragWrite);
          }
          return undefined;
        }
        // Branchless merge via `mix(elseVal, thenVal, cond)`
        const beforeSnap = envSnapshotNames(env);
        const beforeGlPos = this.glPositionSourcePos;
        const thenEnv = cloneEnv(env);
        const elseEnv = cloneEnv(env);
        const thenScope: LowerEnv = {vars: new Map(), parent: thenEnv};
        const elseScope: LowerEnv = {vars: new Map(), parent: elseEnv};
        let thenWrote = false;
        let elseWrote = false;
        this.glPositionSourcePos = beforeGlPos;
        const thenRet = this.lowerStmt(stmt.thenStmt, thenScope, fragOutName, () => {
          thenWrote = true;
        });
        const thenGlPos = this.glPositionSourcePos;
        this.glPositionSourcePos = beforeGlPos;
        const elseRet = stmt.elseStmt
          ? this.lowerStmt(stmt.elseStmt, elseScope, fragOutName, () => {
              elseWrote = true;
            })
          : undefined;
        const elseGlPos = this.glPositionSourcePos;
        if (thenGlPos && elseGlPos && thenGlPos.id !== elseGlPos.id) {
          this.glPositionSourcePos = this.ssa.mix(elseGlPos, thenGlPos, cond, stmt.line, this.stage);
        } else {
          this.glPositionSourcePos = thenGlPos ?? elseGlPos ?? beforeGlPos;
        }
        if (thenWrote || elseWrote) onFragWrite();
        if (thenRet !== undefined && elseRet !== undefined) {
          const merged = this.ssa.mix(
            this.requireValue(elseRet, stmt.line, 'return'),
            this.requireValue(thenRet, stmt.line, 'return'),
            cond,
            stmt.line,
            this.stage,
          );
          return {...merged, isInt: Boolean(thenRet.isInt && elseRet.isInt)};
        }
        if (thenRet !== undefined || elseRet !== undefined) {
          throw new GlslCompileError(
            this.stage,
            stmt.line,
            'if_return',
            `Conditional early 'return' without matching 'else return' at line ${stmt.line} is unsupported.`,
          );
        }
        for (const [name, origVal] of beforeSnap) {
          const tv = envGet(thenEnv, name) ?? origVal;
          const ev = envGet(elseEnv, name) ?? origVal;
          if (tv.sym || ev.sym) {
            if (tv.sym !== ev.sym || tv.id !== ev.id) {
              this.fail(
                stmt.line,
                name,
                `Conditional assignment of ${describeSym(tv.sym ?? ev.sym ?? '?', this.opts.poisonedVaryings)} to '${name}' at line ${stmt.line} is unsupported.`,
              );
            }
            // SHADE-R-5: both branches assigned the same value.
            if (tv !== origVal) envSetExisting(env, name, tv);
            continue;
          }
          if (tv.id !== ev.id) {
            const merged = this.ssa.mix(ev, tv, cond, stmt.line, this.stage);
            envSetExisting(env, name, {...merged, isInt: Boolean(tv.isInt && ev.isInt)});
          } else if (tv.id !== origVal.id || tv !== origVal) {
            // SHADE-R-5: both branches assigned the same (CSE'd) value, which
            // differs from the value before the `if`.
            envSetExisting(env, name, {...tv, isInt: Boolean(tv.isInt && ev.isInt)});
          }
        }
        return undefined;
      }
      case 'for': {
        this.unrollForLoop(stmt, env, fragOutName, onFragWrite);
        return undefined;
      }
    }
  }

  private unrollForLoop(
    stmt: Extract<Stmt, {kind: 'for'}>,
    env: LowerEnv,
    fragOutName: string,
    onFragWrite: () => void,
  ): void {
    const loopEnv: LowerEnv = {vars: new Map(), parent: env};
    if (!stmt.init || !stmt.cond || !stmt.step) {
      throw new GlslCompileError(
        this.stage,
        stmt.line,
        'for',
        `Dynamic or unbounded 'for' loop at line ${stmt.line} is unsupported (requires constant bounds <= ${MAX_GLSL_UNROLL}).`,
      );
    }
    // Extract induction variable initial constant
    let iterName = '';
    if (stmt.init.kind === 'var' && stmt.init.decls.length === 1 && stmt.init.decls[0].init) {
      iterName = stmt.init.decls[0].name;
      const initV = this.lowerExpr(stmt.init.decls[0].init, loopEnv, fragOutName, onFragWrite);
      if (!initV.constVal || initV.type !== 'float') {
        throw new GlslCompileError(
          this.stage,
          stmt.line,
          'for',
          `Non-constant 'for' loop initializer at line ${stmt.line} is unsupported.`,
        );
      }
      loopEnv.vars.set(iterName, {...initV, isInt: stmt.init.isInt});
    } else if (
      stmt.init.kind === 'expr' &&
      stmt.init.expr.kind === 'assign' &&
      stmt.init.expr.op === '=' &&
      stmt.init.expr.lhs.kind === 'ident'
    ) {
      iterName = stmt.init.expr.lhs.name;
      const initV = this.lowerExpr(stmt.init.expr.rhs, loopEnv, fragOutName, onFragWrite);
      if (!initV.constVal || initV.type !== 'float') {
        throw new GlslCompileError(
          this.stage,
          stmt.line,
          'for',
          `Non-constant 'for' loop initializer at line ${stmt.line} is unsupported.`,
        );
      }
      const prev = envGet(loopEnv, iterName);
      const typed = {...initV, isInt: Boolean(prev?.isInt)};
      if (!envSetExisting(loopEnv, iterName, typed)) {
        loopEnv.vars.set(iterName, typed);
      }
    } else {
      throw new GlslCompileError(
        this.stage,
        stmt.line,
        'for',
        `Unsupported 'for' loop initializer at line ${stmt.line}.`,
      );
    }

    let iters = 0;
    const unrollCap = Math.max(1, Math.min(MAX_GLSL_UNROLL, this.maxUnroll));
    while (true) {
      this.bumpStep(stmt.line, 'for');
      const condVal = this.lowerExpr(stmt.cond, loopEnv, fragOutName, onFragWrite);
      if (!condVal.constVal || condVal.type !== 'float') {
        throw new GlslCompileError(
          this.stage,
          stmt.line,
          'for',
          `Dynamic 'for' loop condition at line ${stmt.line} is unsupported (must evaluate to a compile-time constant).`,
        );
      }
      if (condVal.constVal[0] === 0) break;
      iters++;
      if (iters > unrollCap) {
        throw new GlslCompileError(
          this.stage,
          stmt.line,
          'for',
          `'for' loop at line ${stmt.line} exceeds MAX_GLSL_UNROLL (${unrollCap}) iterations.`,
        );
      }
      const bodyRet = this.lowerStmt(stmt.body, loopEnv, fragOutName, onFragWrite);
      if (bodyRet !== undefined) {
        throw new GlslCompileError(
          this.stage,
          stmt.line,
          'for_return',
          `'return' inside unrolled 'for' loop at line ${stmt.line} is unsupported.`,
        );
      }
      this.lowerExpr(stmt.step, loopEnv, fragOutName, onFragWrite);
      const nextIter = envGet(loopEnv, iterName);
      if (!nextIter?.constVal) {
        throw new GlslCompileError(
          this.stage,
          stmt.line,
          'for',
          `Loop counter '${iterName}' became non-constant at line ${stmt.line}.`,
        );
      }
    }
  }

  private lowerExpr(
    expr: Expr,
    env: LowerEnv,
    fragOutName = 'gl_FragColor',
    onFragWrite: () => void = () => {},
  ): SsaVal {
    this.bumpStep(expr.line, expr.kind);
    switch (expr.kind) {
      case 'num': {
        const c = this.ssa.constScalar(expr.value, expr.line, this.stage);
        return expr.isInt ? {...c, isInt: true} : c;
      }
      case 'bool':
        return this.ssa.constScalar(expr.value ? 1 : 0, expr.line, this.stage);
      case 'ident': {
        const v = envGet(env, expr.name);
        if (v !== undefined) return v;
        if (this.stage === 'fragment') {
          if (expr.name === 'gl_FragCoord') {
            throw new GlslCompileError(
              'fragment',
              expr.line,
              'gl_FragCoord',
              `GLSL 'gl_FragCoord' at line ${expr.line} is screen-space dependent and unsupported; use UV varyings.`,
            );
          }
          if (expr.name === 'vUv' || expr.name === 'uv') {
            return this.ssa.builtin('uv', expr.line, 'fragment');
          }
        }
        throw new GlslCompileError(
          this.stage,
          expr.line,
          expr.name,
          `Undeclared GLSL identifier '${expr.name}' at line ${expr.line}.`,
        );
      }
      case 'swizzle': {
        const base = this.lowerExpr(expr.target, env, fragOutName, onFragWrite);
        if (base.sym) return this.lowerSymSwizzle(base, expr.mask, expr.line);
        const sw = this.ssa.swizzle(base, expr.mask, expr.line, this.stage);
        return base.isInt ? {...sw, isInt: true} : sw;
      }
      case 'unary': {
        const a = this.requireValue(this.lowerExpr(expr.arg, env, fragOutName, onFragWrite), expr.line, expr.op);
        if (expr.op === '+') return a;
        if (expr.op === '-') {
          const n = this.ssa.unary('neg', a, expr.line, this.stage);
          return a.isInt ? {...n, isInt: true} : n;
        }
        if (expr.op === '!') {
          const one = this.ssa.constScalar(1, expr.line, this.stage);
          return this.ssa.binary('sub', one, this.ssa.step(this.ssa.constScalar(0.5, expr.line, this.stage), a, expr.line, this.stage), expr.line, this.stage);
        }
        throw new GlslCompileError(this.stage, expr.line, expr.op, `Unsupported unary op '${expr.op}' at line ${expr.line}.`);
      }
      case 'update': {
        if (expr.arg.kind !== 'ident') {
          throw new GlslCompileError(this.stage, expr.line, expr.op, `Unsupported target for '${expr.op}' at line ${expr.line}.`);
        }
        const cur = envGet(env, expr.arg.name);
        if (!cur || cur.sym || cur.type !== 'float') {
          throw new GlslCompileError(this.stage, expr.line, expr.op, `'${expr.op}' requires a scalar variable at line ${expr.line}.`);
        }
        const delta = {...this.ssa.constScalar(1, expr.line, this.stage), isInt: cur.isInt};
        const next = this.arith(expr.op === '++' ? 'add' : 'sub', cur, delta, expr.line);
        envSetExisting(env, expr.arg.name, next);
        return expr.prefix ? next : cur;
      }
      case 'assign': {
        return this.lowerAssign(expr, env, fragOutName, onFragWrite);
      }
      case 'ternary': {
        const c = this.requireValue(this.lowerExpr(expr.cond, env, fragOutName, onFragWrite), expr.line, '?:');
        const tv = this.requireValue(this.lowerExpr(expr.thenExpr, env, fragOutName, onFragWrite), expr.line, '?:');
        const ev = this.requireValue(this.lowerExpr(expr.elseExpr, env, fragOutName, onFragWrite), expr.line, '?:');
        const m = this.ssa.mix(ev, tv, c, expr.line, this.stage);
        return {...m, isInt: Boolean(tv.isInt && ev.isInt)};
      }
      case 'binary': {
        return this.lowerBinary(expr, env, fragOutName, onFragWrite);
      }
      case 'call': {
        return this.lowerCall(expr, env, fragOutName, onFragWrite);
      }
    }
  }

  /** Swizzles of symbolic transform results (SHADE-2/4). */
  private lowerSymSwizzle(base: SsaVal, mask: string, line: number): SsaVal {
    const t = parseTransformedSym(base);
    if (t && t.chain === 'M' && t.kind === 'pos') {
      // `(modelMatrix * vec4(p, 1.0)).xyz` -> positionWorld (validated against
      // the rendered vertex position once gl_Position is known).
      this.worldPosSources.add(t.id);
      const wp = this.ssa.builtin('positionWorld', line, this.stage);
      return this.ssa.swizzle(wp, mask, line, this.stage);
    }
    if (t && t.chain === 'M' && t.kind === 'dir' && normalizeSwizzleMask(mask, line, this.stage) === 'xyz') {
      const rawN = this.ssa.builtin('normalLocal', line, this.stage);
      if (this.stage === 'vertex' && t.id === rawN.id) {
        return {id: -1, type: 'vec3', sym: 'worldNormalDir'};
      }
      this.fail(
        line,
        `.${mask}`,
        `'(modelMatrix * vec4(X, 0.0)).xyz' at line ${line} is only supported for the raw 'normal' attribute.`,
      );
    }
    return this.fail(
      line,
      `.${mask}`,
      `Cannot swizzle ${describeSym(base.sym!, this.opts.poisonedVaryings)} at line ${line}; only world-space positions (modelMatrix * vec4(position, 1.0)) are representable.`,
    );
  }

  private lowerAssign(
    expr: Extract<Expr, {kind: 'assign'}>,
    env: LowerEnv,
    fragOutName: string,
    onFragWrite: () => void,
  ): SsaVal {
    const rhs = this.lowerExpr(expr.rhs, env, fragOutName, onFragWrite);

    // Special vertex sink: `gl_Position = ...`
    if (
      this.stage === 'vertex' &&
      expr.lhs.kind === 'ident' &&
      expr.lhs.name === 'gl_Position'
    ) {
      if (expr.op !== '=') {
        this.fail(expr.line, 'gl_Position', `Compound assignment to gl_Position at line ${expr.line} is unsupported.`);
      }
      this.glPositionSourcePos = this.extractGlPositionSource(rhs, expr.line);
      this.glPositionWritten = true;
      return rhs;
    }

    if (expr.lhs.kind === 'ident') {
      const name = expr.lhs.name;
      const existing = envGet(env, name);
      if (!existing) {
        throw new GlslCompileError(
          this.stage,
          expr.line,
          name,
          `Assignment to undeclared variable '${name}' at line ${expr.line}.`,
        );
      }
      let nextVal: SsaVal;
      if (expr.op === '=') {
        nextVal = this.coerceType(rhs, existing.type, expr.line);
      } else {
        const binOp =
          expr.op === '+=' ? 'add' : expr.op === '-=' ? 'sub' : expr.op === '*=' ? 'mul' : 'div';
        nextVal = this.coerceType(
          this.arith(binOp, this.requireValue(existing, expr.line, expr.op), rhs, expr.line),
          existing.type,
          expr.line,
        );
      }
      nextVal = {...nextVal, isInt: Boolean(existing.isInt)};
      envSetExisting(env, name, nextVal);
      if (this.stage === 'fragment' && name === fragOutName) onFragWrite();
      return nextVal;
    }

    // Swizzled LHS assignment e.g. `pos.y += wave;`, `col.rg = uv;`
    if (expr.lhs.kind === 'swizzle' && expr.lhs.target.kind === 'ident') {
      const name = expr.lhs.target.name;
      const existing = envGet(env, name);
      if (!existing || existing.sym) {
        throw new GlslCompileError(
          this.stage,
          expr.line,
          name,
          `Invalid swizzle assignment target '${name}' at line ${expr.line}.`,
        );
      }
      this.requireValue(rhs, expr.line, `${name}.${expr.lhs.mask}`);
      const mask = normalizeSwizzleMask(expr.lhs.mask, expr.line, this.stage);
      const ar = tslTypeArity(existing.type);
      const seenComps = new Set<string>();
      for (let i = 0; i < mask.length; i++) {
        const ch = mask[i];
        if ('xyzw'.indexOf(ch) >= ar) {
          throw new GlslCompileError(
            this.stage,
            expr.line,
            `.${expr.lhs.mask}`,
            `LHS swizzle '.${expr.lhs.mask}' out of bounds for ${existing.type} at line ${expr.line}.`,
          );
        }
        if (seenComps.has(ch)) {
          throw new GlslCompileError(
            this.stage,
            expr.line,
            `.${expr.lhs.mask}`,
            `Duplicate component '${ch}' in LHS swizzle '.${expr.lhs.mask}' at line ${expr.line}.`,
          );
        }
        seenComps.add(ch);
      }
      const maskTy = tslTypeFromArity(mask.length)!;
      let patchVal: SsaVal;
      if (expr.op === '=') {
        patchVal = this.coerceType(rhs, maskTy, expr.line);
      } else {
        const curSlice = {
          ...this.ssa.swizzle(existing, mask, expr.line, this.stage),
          isInt: Boolean(existing.isInt),
        };
        const binOp =
          expr.op === '+=' ? 'add' : expr.op === '-=' ? 'sub' : expr.op === '*=' ? 'mul' : 'div';
        patchVal = this.coerceType(
          this.arith(binOp, curSlice, rhs, expr.line),
          maskTy,
          expr.line,
        );
      }
      const comps: SsaVal[] = [];
      for (let c = 0; c < ar; c++) {
        const ch = 'xyzw'[c];
        const idxInMask = mask.indexOf(ch);
        if (idxInMask >= 0) {
          comps.push(
            mask.length === 1
              ? patchVal
              : this.ssa.swizzle(patchVal, 'xyzw'[idxInMask], expr.line, this.stage),
          );
        } else {
          comps.push(this.ssa.swizzle(existing, ch, expr.line, this.stage));
        }
      }
      const rebuilt = this.ssa.construct(existing.type, comps, expr.line, this.stage);
      envSetExisting(env, name, {...rebuilt, isInt: Boolean(existing.isInt)});
      if (this.stage === 'fragment' && name === fragOutName) onFragWrite();
      return patchVal;
    }

    throw new GlslCompileError(
      this.stage,
      expr.line,
      expr.op,
      `Unsupported assignment target at line ${expr.line}.`,
    );
  }

  /**
   * SHADE-4/5: `gl_Position` must be the standard object-space chain
   * `projectionMatrix * viewMatrix * modelMatrix * vec4(p, 1.0)` (in any
   * grouping, incl. `modelViewMatrix`). Returns the local position `p`.
   */
  private extractGlPositionSource(rhs: SsaVal, line: number): SsaVal {
    const t = parseTransformedSym(rhs);
    if (t && t.kind === 'pos' && t.chain === 'PVM') {
      return {id: t.id, type: 'vec3'};
    }
    if (t && t.kind === 'pos' && t.chain === 'PV') {
      const pw = this.ssa.builtin('positionWorld', line, 'vertex');
      if (t.id === pw.id) return this.ssa.builtin('positionLocal', line, 'vertex');
      return this.fail(
        line,
        'gl_Position',
        `World-space vertex displacement (projectionMatrix * viewMatrix * vec4(worldPos, 1.0) with a modified world position) at line ${line} is unsupported; displace the local 'position' before applying modelMatrix.`,
      );
    }
    const what = t
      ? `${t.kind === 'pos' ? 'a position' : 'a direction'} transformed by '${chainName(t.chain)}'`
      : rhs.sym
        ? describeSym(rhs.sym, this.opts.poisonedVaryings)
        : 'a value without the projection/model-view transform (clip-space quad, HUD or skybox)';
    return this.fail(
      line,
      'gl_Position',
      `gl_Position at line ${line} is ${what}; only projectionMatrix * modelViewMatrix * vec4(position, 1.0) (or projectionMatrix * viewMatrix * modelMatrix * ...) is supported.`,
    );
  }

  private lowerBinary(
    expr: Extract<Expr, {kind: 'binary'}>,
    env: LowerEnv,
    fragOutName: string,
    onFragWrite: () => void,
  ): SsaVal {
    const l = this.lowerExpr(expr.left, env, fragOutName, onFragWrite);
    const r = this.lowerExpr(expr.right, env, fragOutName, onFragWrite);

    // Symbolic Three.js matrix / cameraPosition patterns
    if (l.sym || r.sym) return this.lowerSymBinary(expr, l, r);

    switch (expr.op) {
      case '+': return this.arith('add', l, r, expr.line);
      case '-': return this.arith('sub', l, r, expr.line);
      case '*': return this.arith('mul', l, r, expr.line);
      case '/': return this.arith('div', l, r, expr.line);
      case '%': return this.arith('mod', l, r, expr.line);
      case '>=': return this.ssa.step(r, l, expr.line, this.stage); // l >= r  <=> step(r, l)
      case '<=': return this.ssa.step(l, r, expr.line, this.stage); // l <= r  <=> step(l, r)
      case '<': {
        // l < r  <=> 1.0 - step(r, l)
        const one = this.ssa.constScalar(1, expr.line, this.stage);
        return this.ssa.binary('sub', one, this.ssa.step(r, l, expr.line, this.stage), expr.line, this.stage);
      }
      case '>': {
        // l > r  <=> 1.0 - step(l, r)
        const one = this.ssa.constScalar(1, expr.line, this.stage);
        return this.ssa.binary('sub', one, this.ssa.step(l, r, expr.line, this.stage), expr.line, this.stage);
      }
      case '==': {
        const sub = this.ssa.binary('sub', l, r, expr.line, this.stage);
        const dist =
          sub.type === 'float'
            ? this.ssa.unary('abs', sub, expr.line, this.stage)
            : this.ssa.op('length', 'float', [sub], expr.line, this.stage);
        const eps = this.ssa.constScalar(1e-5, expr.line, this.stage);
        const one = this.ssa.constScalar(1, expr.line, this.stage);
        return this.ssa.binary('sub', one, this.ssa.step(eps, dist, expr.line, this.stage), expr.line, this.stage);
      }
      case '!=': {
        const sub = this.ssa.binary('sub', l, r, expr.line, this.stage);
        const dist =
          sub.type === 'float'
            ? this.ssa.unary('abs', sub, expr.line, this.stage)
            : this.ssa.op('length', 'float', [sub], expr.line, this.stage);
        const eps = this.ssa.constScalar(1e-5, expr.line, this.stage);
        return this.ssa.step(eps, dist, expr.line, this.stage);
      }
      case '&&': return this.ssa.binary('mul', l, r, expr.line, this.stage);
      case '||': {
        const s = this.ssa.binary('max', l, r, expr.line, this.stage);
        return this.ssa.step(this.ssa.constScalar(0.5, expr.line, this.stage), s, expr.line, this.stage);
      }
      default:
        throw new GlslCompileError(this.stage, expr.line, expr.op, `Unsupported operator '${expr.op}' at line ${expr.line}.`);
    }
  }

  /**
   * Symbolic matrix algebra. Matrices are tracked as transform chains
   * (`mat:PVM`), transformed vectors as `pos:<chain>:<id>` / `dir:<chain>:<id>`
   * (w = 1 / w = 0) so the space of every value is known exactly.
   */
  private lowerSymBinary(expr: Extract<Expr, {kind: 'binary'}>, l: SsaVal, r: SsaVal): SsaVal {
    const line = expr.line;
    const lc = matChain(l);
    const rc = matChain(r);
    if (expr.op === '*' && lc !== null) {
      if (rc !== null) {
        if (/[Nm]/.test(lc + rc)) {
          this.fail(line, '*', `Products of normalMatrix / mat3(modelMatrix) with other matrices at line ${line} are unsupported.`);
        }
        return {id: -1, type: 'vec4', sym: `mat:${lc}${rc}`};
      }
      if (lc === 'N' || lc === 'm') {
        const rawN = this.ssa.builtin('normalLocal', line, this.stage);
        if (this.stage === 'vertex' && !r.sym && r.type === 'vec3' && r.id === rawN.id) {
          return {id: -1, type: 'vec3', sym: lc === 'N' ? 'viewNormalDir' : 'worldNormalDir'};
        }
        this.fail(
          line,
          lc === 'N' ? 'normalMatrix' : 'mat3(modelMatrix)',
          `'${chainName(lc)} * X' at line ${line} is only supported for the raw 'normal' attribute.`,
        );
      }
      const rt = parseTransformedSym(r);
      if (rt) return {id: -1, type: 'vec4', sym: `${rt.kind}:${lc}${rt.chain}:${rt.id}`};
      if (!r.sym && r.type === 'vec4') {
        const w = this.componentSource(r, 3).value;
        const xyz = this.ssa.swizzle(r, 'xyz', line, this.stage);
        if (w === 1) return {id: -1, type: 'vec4', sym: `pos:${lc}:${xyz.id}`};
        if (w === 0) return {id: -1, type: 'vec4', sym: `dir:${lc}:${xyz.id}`};
        this.fail(
          line,
          '*',
          `'${chainName(lc)} * vec4(...)' at line ${line} requires a constant w of 1.0 (position) or 0.0 (direction).`,
        );
      }
    }
    if (expr.op === '-' && l.sym === 'cameraPosition') {
      const pw = this.ssa.builtin('positionWorld', line, this.stage);
      if (!r.sym && r.id === pw.id) return {id: -1, type: 'vec3', sym: 'viewDirUnnorm'};
      this.fail(
        line,
        'cameraPosition',
        `'cameraPosition - X' at line ${line} is only supported as normalize(cameraPosition - worldPosition) (there is no camera-position / distance builtin in extras.tsl).`,
      );
    }
    // SHADE-R-10: normalize(worldPosition - cameraPosition) == -viewDirection.
    if (expr.op === '-' && r.sym === 'cameraPosition') {
      const pw = this.ssa.builtin('positionWorld', line, this.stage);
      if (!l.sym && l.id === pw.id) return {id: -1, type: 'vec3', sym: 'viewDirUnnormNeg'};
      this.fail(
        line,
        'cameraPosition',
        `'X - cameraPosition' at line ${line} is only supported as normalize(worldPosition - cameraPosition) (there is no camera-position / distance builtin in extras.tsl).`,
      );
    }
    const desc = (v: SsaVal) => (v.sym ? describeSym(v.sym, this.opts.poisonedVaryings) : v.type);
    return this.fail(
      line,
      expr.op,
      `Unsupported matrix/builtin expression '${desc(l)} ${expr.op} ${desc(r)}' at line ${line}.`,
    );
  }

  private lowerCall(
    expr: Extract<Expr, {kind: 'call'}>,
    env: LowerEnv,
    fragOutName: string,
    onFragWrite: () => void,
  ): SsaVal {
    const name = expr.callee;
    if (UNSUPPORTED_CALLS.has(name)) {
      throw new GlslCompileError(
        this.stage,
        expr.line,
        name,
        `GLSL built-in '${name}()' at line ${expr.line} is unsupported in loop-free TSL.`,
      );
    }
    // `mat3(modelMatrix)` idiom in vertex shaders
    if (name === 'mat3' && expr.args.length === 1 && expr.args[0].kind === 'ident' && expr.args[0].name === 'modelMatrix') {
      return {id: -1, type: 'vec4', sym: 'mat:m'};
    }
    if (name === 'mat2' || name === 'mat3' || name === 'mat4') {
      throw new GlslCompileError(
        this.stage,
        expr.line,
        name,
        `GLSL matrix constructor '${name}()' at line ${expr.line} is unsupported.`,
      );
    }

    const rawArgs = expr.args.map((a) => this.lowerExpr(a, env, fragOutName, onFragWrite));

    // `normalize()` of the representable symbolic directions.
    if (name === 'normalize' && rawArgs.length === 1 && rawArgs[0].sym) {
      const s = rawArgs[0].sym;
      if (s === 'worldNormalDir') return this.ssa.builtin('normalWorld', expr.line, this.stage);
      if (s === 'viewDirUnnorm') return this.ssa.builtin('viewDirection', expr.line, this.stage);
      if (s === 'viewDirUnnormNeg') {
        return this.ssa.unary('neg', this.ssa.builtin('viewDirection', expr.line, this.stage), expr.line, this.stage);
      }
      if (s === 'viewNormalDir') return rawArgs[0];
    }
    const args = rawArgs.map((a) => this.requireValue(a, expr.line, `${name}()`));
    const allInt = args.length > 0 && args.every((a) => a.isInt);

    // Type constructors (SHADE-7: integer truncation and bool conversion)
    if (name === 'int' || name === 'uint' || name === 'ivec2' || name === 'ivec3' || name === 'ivec4') {
      const ty: TslType = name === 'ivec2' ? 'vec2' : name === 'ivec3' ? 'vec3' : name === 'ivec4' ? 'vec4' : 'float';
      const c = this.ssa.construct(ty, args, expr.line, this.stage);
      return allInt ? {...c, isInt: true} : this.truncInt(c, expr.line);
    }
    if (name === 'bool' || name === 'bvec2' || name === 'bvec3' || name === 'bvec4') {
      const ty: TslType = name === 'bvec2' ? 'vec2' : name === 'bvec3' ? 'vec3' : name === 'bvec4' ? 'vec4' : 'float';
      const c = this.ssa.construct(ty, args, expr.line, this.stage);
      // bool(x) == (x != 0): 1 - step(abs(x), 0)
      const one = this.ssa.constScalar(1, expr.line, this.stage);
      const isZero = this.ssa.step(
        this.ssa.unary('abs', c, expr.line, this.stage),
        this.ssa.constScalar(0, expr.line, this.stage),
        expr.line,
        this.stage,
      );
      return this.ssa.binary('sub', one, isZero, expr.line, this.stage);
    }
    if (name === 'float' || name === 'vec2' || name === 'vec3' || name === 'vec4') {
      const c = this.ssa.construct(name === 'float' ? 'float' : name, args, expr.line, this.stage);
      return c.isInt ? {...c, isInt: false} : c;
    }

    // User-defined helper function (supports overloads by arity & param types)
    const userOverloads = this.parsed.functions.get(name);
    if (userOverloads && userOverloads.length > 0) {
      const userFn =
        userOverloads.find(
          (f) =>
            f.params.length === args.length &&
            f.params.every((p, idx) => glslToTslType(p.type) === args[idx].type),
        ) ??
        userOverloads.find((f) => f.params.length === args.length) ??
        userOverloads[0];
      // SHADE-11: only substitute the builtin simplex op when the user's
      // helper is verified (by evaluation) to be the matching Ashima noise.
      if (
        !this.opts.probe &&
        SNOISE_NAMES.has(name) &&
        args.length === 1 &&
        (args[0].type === 'vec2' || args[0].type === 'vec3') &&
        this.isCanonicalSimplex(userFn, args[0].type)
      ) {
        const opName: TslOpName = args[0].type === 'vec2' ? 'simplexNoise2D' : 'simplexNoise3D';
        const n01 = this.ssa.op(opName, 'float', [args[0]], expr.line, this.stage);
        // extras.tsl noise is remapped to [0, 1]; Ashima snoise returns [-1, 1].
        return this.ssa.binary(
          'sub',
          this.ssa.binary('mul', n01, this.ssa.constScalar(2, expr.line, this.stage), expr.line, this.stage),
          this.ssa.constScalar(1, expr.line, this.stage),
          expr.line,
          this.stage,
        );
      }
      return this.inlineFunction(userFn, args, expr.line, fragOutName, onFragWrite, env);
    }

    const withInt = (v: SsaVal): SsaVal => (allInt ? {...v, isInt: true} : v);

    // Standard GLSL built-ins
    if (args.length === 1) {
      const a = args[0];
      if (name === 'abs' || name === 'sign') {
        return withInt(this.ssa.unary(name, a, expr.line, this.stage));
      }
      if (
        name === 'floor' || name === 'ceil' ||
        name === 'fract' || name === 'sqrt' || name === 'exp' || name === 'log' ||
        name === 'sin' || name === 'cos' || name === 'normalize'
      ) {
        return this.ssa.unary(name, a, expr.line, this.stage);
      }
      if (name === 'length') {
        return this.ssa.op('length', 'float', [a], expr.line, this.stage);
      }
      if (name === 'tan') {
        return this.ssa.binary(
          'div',
          this.ssa.unary('sin', a, expr.line, this.stage),
          this.ssa.unary('cos', a, expr.line, this.stage),
          expr.line,
          this.stage,
        );
      }
      if (name === 'inversesqrt') {
        return this.ssa.binary(
          'div',
          this.ssa.constScalar(1, expr.line, this.stage),
          this.ssa.unary('sqrt', a, expr.line, this.stage),
          expr.line,
          this.stage,
        );
      }
      if (name === 'radians') {
        return this.ssa.binary('mul', a, this.ssa.constScalar(Math.PI / 180, expr.line, this.stage), expr.line, this.stage);
      }
      if (name === 'degrees') {
        return this.ssa.binary('mul', a, this.ssa.constScalar(180 / Math.PI, expr.line, this.stage), expr.line, this.stage);
      }
      if (name === 'exp2') {
        return this.ssa.unary('exp', this.ssa.binary('mul', a, this.ssa.constScalar(Math.LN2, expr.line, this.stage), expr.line, this.stage), expr.line, this.stage);
      }
      if (name === 'log2') {
        return this.ssa.binary('mul', this.ssa.unary('log', a, expr.line, this.stage), this.ssa.constScalar(1 / Math.LN2, expr.line, this.stage), expr.line, this.stage);
      }
      if (name === 'saturate') {
        const z = this.ssa.constScalar(0, expr.line, this.stage);
        const o = this.ssa.constScalar(1, expr.line, this.stage);
        return this.ssa.op('clamp', a.type, [a, z, o], expr.line, this.stage);
      }
      if (name === 'atan') {
        return this.ssa.binary('atan2', a, this.ssa.constScalar(1, expr.line, this.stage), expr.line, this.stage);
      }
      if (name === 'fresnel' && a.type === 'float') {
        return this.ssa.op('fresnel', 'float', [a], expr.line, this.stage);
      }
      if ((name === 'snoise' || name === 'simplexNoise' || name === 'simplexNoise2D') && a.type === 'vec2') {
        return this.ssa.op('simplexNoise2D', 'float', [a], expr.line, this.stage);
      }
      if ((name === 'snoise' || name === 'simplexNoise' || name === 'simplexNoise3D') && a.type === 'vec3') {
        return this.ssa.op('simplexNoise3D', 'float', [a], expr.line, this.stage);
      }
      if (name === 'checker' && a.type === 'vec2') {
        return this.ssa.op('checker', 'float', [a], expr.line, this.stage);
      }
    }

    if (args.length === 2) {
      const [a, b] = args;
      if (name === 'min' || name === 'max') {
        return withInt(this.ssa.binary(name, a, b, expr.line, this.stage));
      }
      if (name === 'mod' || name === 'pow') {
        return this.ssa.binary(name, a, b, expr.line, this.stage);
      }
      if (name === 'atan' || name === 'atan2') {
        return this.ssa.binary('atan2', a, b, expr.line, this.stage);
      }
      if (name === 'step') {
        return this.ssa.step(a, b, expr.line, this.stage);
      }
      if (name === 'dot' || name === 'distance') {
        if (a.type !== b.type) {
          throw new GlslCompileError(this.stage, expr.line, name, `'${name}()' requires matching types at line ${expr.line}.`);
        }
        return this.ssa.op(name, 'float', [a, b], expr.line, this.stage);
      }
      if (name === 'cross') {
        if (a.type !== 'vec3' || b.type !== 'vec3') {
          throw new GlslCompileError(this.stage, expr.line, 'cross', `'cross()' requires vec3 arguments at line ${expr.line}.`);
        }
        return this.ssa.op('cross', 'vec3', [a, b], expr.line, this.stage);
      }
      if (name === 'reflect') {
        if (a.type !== b.type || a.type === 'float') {
          throw new GlslCompileError(this.stage, expr.line, 'reflect', `'reflect()' requires matching vector arguments at line ${expr.line}.`);
        }
        return this.ssa.op('reflect', a.type, [a, b], expr.line, this.stage);
      }
      if (name === 'voronoi2D' && a.type === 'vec2' && b.type === 'float') {
        return this.ssa.op('voronoi2D', 'float', [a, b], expr.line, this.stage);
      }
      if (name === 'triplanar' && a.type === 'vec3' && b.type === 'float') {
        return this.ssa.op('triplanar', 'float', [a, b], expr.line, this.stage);
      }
      if (name === 'hueShift' && a.type === 'vec3' && b.type === 'float') {
        return this.ssa.op('hueShift', 'vec3', [a, b], expr.line, this.stage);
      }
    }

    if (args.length === 3) {
      const [a, b, c] = args;
      if (name === 'mix') {
        return this.ssa.mix(a, b, c, expr.line, this.stage);
      }
      if (name === 'clamp') {
        let lo = b;
        let hi = c;
        if (lo.type !== hi.type) {
          const t = resolveBroadcastType(lo.type, hi.type, expr.line, this.stage, 'clamp');
          if (lo.type === 'float') lo = this.ssa.construct(t, [lo], expr.line, this.stage);
          if (hi.type === 'float') hi = this.ssa.construct(t, [hi], expr.line, this.stage);
        }
        if ((lo.type !== a.type && lo.type !== 'float') || lo.type !== hi.type) {
          throw new GlslCompileError(this.stage, expr.line, 'clamp', `Invalid 'clamp()' argument types at line ${expr.line}.`);
        }
        return withInt(this.ssa.op('clamp', a.type, [a, lo, hi], expr.line, this.stage));
      }
      if (name === 'smoothstep') {
        let e0 = a;
        let e1 = b;
        if (e0.type !== e1.type) {
          const t = resolveBroadcastType(e0.type, e1.type, expr.line, this.stage, 'smoothstep');
          if (e0.type === 'float') e0 = this.ssa.construct(t, [e0], expr.line, this.stage);
          if (e1.type === 'float') e1 = this.ssa.construct(t, [e1], expr.line, this.stage);
        }
        if ((e0.type !== c.type && e0.type !== 'float') || e0.type !== e1.type) {
          throw new GlslCompileError(this.stage, expr.line, 'smoothstep', `Invalid 'smoothstep()' argument types at line ${expr.line}.`);
        }
        return this.ssa.op('smoothstep', c.type, [e0, e1, c], expr.line, this.stage);
      }
    }

    throw new GlslCompileError(
      this.stage,
      expr.line,
      name,
      `Unsupported GLSL function call '${name}(${args.map((a) => a.type).join(', ')})' at line ${expr.line}.`,
    );
  }

  /**
   * Verifies by constant evaluation that a user `snoise` helper is the Ashima
   * simplex noise implemented by the extras.tsl `simplexNoise2D/3D` ops
   * (remapped to [-1, 1]); anything else is inlined verbatim.
   */
  private isCanonicalSimplex(fn: FuncDecl, argTy: 'vec2' | 'vec3'): boolean {
    const cached = this.canonicalNoiseCache.get(fn);
    if (cached !== undefined) return cached;
    let ok =
      fn.params.length === 1 &&
      glslToTslType(fn.params[0].type) === argTy &&
      glslToTslType(fn.returnType) === 'float';
    const probes = argTy === 'vec2' ? SNOISE_PROBES_2D : SNOISE_PROBES_3D;
    for (const p of probes) {
      if (!ok) break;
      const got = this.probeUserFunction(fn, [p]);
      const ref =
        argTy === 'vec2'
          ? 2 * tslSimplexNoise2D(p[0], p[1]) - 1
          : 2 * tslSimplexNoise3D(p[0], p[1], p[2]) - 1;
      ok = got !== null && Math.abs(got - ref) <= 2e-3;
    }
    this.canonicalNoiseCache.set(fn, ok);
    return ok;
  }

  /** Evaluates a helper on constant inputs in a throwaway builder (or null). */
  private probeUserFunction(fn: FuncDecl, argVals: ReadonlyArray<readonly number[]>): number | null {
    try {
      const ssa = new TslSsaBuilder(4096, true);
      const lw = new StageLowerer(this.stage, this.parsed, ssa, undefined, {
        maxUnroll: this.maxUnroll,
        timeUniformNames: new Set(),
        timeAssumed: false,
        probe: true,
      });
      const root: LowerEnv = {vars: new Map()};
      lw.rootEnvRef = root;
      const args = argVals.map((v) => ssa.constVec(v));
      const r = lw.inlineFunction(fn, args, fn.line, 'gl_FragColor', () => {}, root);
      return r.constVal && r.type === 'float' ? r.constVal[0] : null;
    } catch {
      return null;
    }
  }

  private inlineFunction(
    fn: FuncDecl,
    args: readonly SsaVal[],
    callLine: number,
    fragOutName: string,
    onFragWrite: () => void,
    callerEnv?: LowerEnv,
  ): SsaVal {
    if (this.callStack.has(fn.name)) {
      throw new GlslCompileError(
        this.stage,
        callLine,
        fn.name,
        `Recursive GLSL function '${fn.name}()' at line ${callLine} is unsupported.`,
      );
    }
    if (this.inlineDepth >= MAX_GLSL_INLINE_DEPTH) {
      throw new GlslCompileError(
        this.stage,
        callLine,
        fn.name,
        `GLSL helper inline depth exceeds MAX_GLSL_INLINE_DEPTH (${MAX_GLSL_INLINE_DEPTH}) at '${fn.name}()' (line ${callLine}).`,
      );
    }
    if (args.length !== fn.params.length) {
      throw new GlslCompileError(
        this.stage,
        callLine,
        fn.name,
        `Function '${fn.name}()' expects ${fn.params.length} args, got ${args.length} at line ${callLine}.`,
      );
    }

    // SHADE-18: helpers see only globals (the outermost scope of the caller's
    // environment chain, which is a branch-local copy inside `if` merges) plus
    // their bound parameters, never the caller's locals.
    let globalsEnv: LowerEnv | undefined = callerEnv ?? this.rootEnvRef ?? undefined;
    while (globalsEnv?.parent) globalsEnv = globalsEnv.parent;
    const fnEnv: LowerEnv = {
      vars: new Map(),
      parent: globalsEnv,
    };
    for (let i = 0; i < fn.params.length; i++) {
      const pTy = glslToTslType(fn.params[i].type);
      if (!pTy) {
        throw new GlslCompileError(this.stage, callLine, fn.params[i].type, `Unsupported param type '${fn.params[i].type}'.`);
      }
      const bound = this.coerceType(args[i], pTy, callLine);
      fnEnv.vars.set(fn.params[i].name, {...bound, isInt: fn.params[i].isInt});
    }

    this.callStack.add(fn.name);
    this.inlineDepth++;
    try {
      let ret: SsaVal | undefined;
      for (const s of fn.body) {
        ret = this.lowerStmt(s, fnEnv, fragOutName, onFragWrite);
        if (ret !== undefined) break;
      }
      const retTy = glslToTslType(fn.returnType);
      if (!retTy) {
        return this.ssa.constScalar(0, callLine, this.stage);
      }
      if (!ret) {
        throw new GlslCompileError(
          this.stage,
          fn.line,
          fn.name,
          `Helper function '${fn.name}()' did not return a value.`,
        );
      }
      const out = this.coerceType(ret, retTy, callLine);
      return {...out, isInt: fn.returnsInt};
    } finally {
      this.inlineDepth--;
      this.callStack.delete(fn.name);
    }
  }
}

/**
 * Checks whether a `ShaderMaterial` has non-trivial shader source worth
 * transpiling (as opposed to a blank or empty `void main() {}` stub).
 */
export function hasTranspilableGlslSource(
  vertexShader?: string,
  fragmentShader?: string,
): boolean {
  const fs = stripCommentsPreserveLines(String(fragmentShader ?? '')).trim();
  const vs = stripCommentsPreserveLines(String(vertexShader ?? '')).trim();
  if (!fs && !vs) return false;
  // Empty `void main() {}` without gl_FragColor / out writes is treated as a stub
  const hasFragBody =
    fs.length > 0 &&
    (/\bgl_FragColor\b/.test(fs) ||
      /\bout\s+(?:(?:highp|mediump|lowp)\s+)?vec4\b/.test(fs) ||
      /\bdiscard\b/.test(fs) ||
      /\btexture2D\b|\btexture\b|\bdFdx\b|\bdFdy\b|\bwhile\b/.test(fs));
  const hasVertBody = vs.length > 0 && /\bgl_Position\b/.test(vs);
  return hasFragBody || hasVertBody;
}

/**
 * Transpiles a loop-free GLSL `ShaderMaterial` / `RawShaderMaterial` into a
 * validated `extras.tsl` v1 `TslMaterialGraph`.
 */
export function compileGlslToTsl(input: GlslToTslInput): GlslToTslResult {
  const label = input.materialLabel || 'ShaderMaterial';
  const rawVs = String(input.vertexShader ?? '');
  const rawFs = String(input.fragmentShader ?? '');
  const maxChars = input.maxSourceChars ?? MAX_GLSL_SOURCE_CHARS;
  const maxUnroll = input.maxUnroll ?? MAX_GLSL_UNROLL;
  const notes: string[] = [];
  const addNotes = (ns: readonly string[]) => {
    for (const n of ns) if (!notes.includes(n)) notes.push(n);
  };

  // SHADE-9/19: predefined macros + `material.defines` (Three.js emits
  // `#define NAME VALUE` for every entry whose value is not `false`).
  const initialDefines = new Map<string, string>([
    ['GL_ES', '1'],
    ['__VERSION__', '300'],
  ]);
  if (input.defines && typeof input.defines === 'object') {
    for (const [k, v] of Object.entries(input.defines)) {
      if (v === false || v === undefined || v === null) continue;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || FORBIDDEN_UNIFORM_KEYS.has(k)) continue;
      const str = String(v);
      if (str.length > 256 || /[\r\n]/.test(str)) continue;
      initialDefines.set(k, str.trim());
    }
  }
  // SHADE-10: explicit per-frame time uniforms, or naming conventions (noted).
  const timeAssumed = input.timeUniformNames === undefined;
  const timeUniformNames = new Set<string>(
    timeAssumed ? TIME_UNIFORM_NAMES : input.timeUniformNames,
  );
  const measuredTimeUniformNames = new Set<string>(
    (input.measuredTimeUniformNames ?? []).filter((n) => typeof n === 'string'),
  );
  const timeUniformsOut = new Set<string>();
  // SHADE-R-6: __VERSION__ per stage (see GlslToTslInput.defines).
  // Also honor an explicit `#version` on direct calls where `rawShader` is omitted;
  // explicit `ShaderMaterial` (`rawShader: false`) always gets 300 (Three.js WebGL2).
  const definesFor = (src: string): Map<string, string> => {
    const gv = String(input.glslVersion ?? '').trim();
    const m = /^[ \t]*#[ \t]*version[ \t]+(\d+)/m.exec(
      stripCommentsPreserveLines(src),
    );
    if (!input.rawShader && !(input.rawShader === undefined && m)) {
      return initialDefines;
    }
    const ver = gv ? (gv.startsWith('300') ? '300' : '100') : m ? (m[1] === '300' ? '300' : '100') : '100';
    if (ver === '300') return initialDefines;
    const d = new Map(initialDefines);
    d.set('__VERSION__', ver);
    return d;
  };

  try {
    // Allow bounded dead pre-compaction nodes (e.g. unreferenced constants or
    // inlined single-call legacy snoise); validateTslGraph enforces MAX_TSL_NODES
    // strictly on the compacted live graph below.
    const ssa = new TslSsaBuilder(MAX_TSL_NODES * 4);
    let varyings: Map<string, SsaVal> = new Map();
    let poisonedVaryings: Map<string, string> = new Map();
    let displacedPosition: SsaVal | null = null;

    if (rawVs.trim().length > 0) {
      const ppV = preprocessGlsl(rawVs, 'vertex', maxChars, definesFor(rawVs));
      const toksV = tokenizeGlsl(ppV.code, 'vertex');
      const parsedV = new GlslParser(toksV, 'vertex').parse();
      const lowererV = new StageLowerer('vertex', parsedV, ssa, input.uniforms, {
        maxUnroll,
        timeUniformNames,
        timeAssumed,
        measuredTimeUniformNames,
        timeUniformsOut,
      });
      const loweredV = lowererV.lower();
      varyings = loweredV.varyings;
      poisonedVaryings = loweredV.poisonedVaryings;
      displacedPosition = loweredV.displacedPosition;
      addNotes(lowererV.notes);
    }

    let fragColor: SsaVal | null = null;
    if (rawFs.trim().length > 0) {
      const ppF = preprocessGlsl(rawFs, 'fragment', maxChars, definesFor(rawFs));
      const toksF = tokenizeGlsl(ppF.code, 'fragment');
      const parsedF = new GlslParser(toksF, 'fragment').parse();
      const lowererF = new StageLowerer('fragment', parsedF, ssa, input.uniforms, {
        incomingVaryings: varyings,
        poisonedVaryings,
        maxUnroll,
        timeUniformNames,
        timeAssumed,
        measuredTimeUniformNames,
        timeUniformsOut,
      });
      fragColor = lowererF.lower().fragColor;
      addNotes(lowererF.notes);
    }

    const outputs: Record<string, number> = {};
    let hasOpacity = false;
    let hasEmissive = false;
    let hasPosition = false;

    if (fragColor) {
      const rawRgb =
        fragColor.type === 'vec4'
          ? ssa.swizzle(fragColor, 'xyz', 1, 'fragment')
          : fragColor.type === 'vec3'
            ? fragColor
            : ssa.construct('vec3', [fragColor], 1, 'fragment');
      // SHADE-1: ShaderMaterial / RawShaderMaterial output is written to the
      // (sRGB) framebuffer unconverted (no `colorspace_fragment`; `#include`
      // is rejected), so the displayed value is clamp(gl_FragColor.rgb, 0, 1)
      // interpreted as sRGB. extras.tsl / glTF colors are linear, so decode.
      const rgb = srgbDecodeClamped(ssa, rawRgb);
      outputs.color = rgb.id;

      if (input.additive) {
        outputs.emissive = rgb.id;
        hasEmissive = true;
      }

      if (fragColor.type === 'vec4') {
        const alpha = ssa.swizzle(fragColor, 'w', 1, 'fragment');
        const isConstOpaque =
          alpha.constVal !== undefined && alpha.constVal[0] >= 0.999;
        if (!isConstOpaque || input.transparent) {
          outputs.opacity = alpha.id;
          hasOpacity = true;
        }
      }
    }

    if (displacedPosition) {
      outputs.position = displacedPosition.id;
      hasPosition = true;
    }

    if (Object.keys(outputs).length === 0) {
      return {
        ok: false,
        code: 'TL117',
        stage: 'fragment',
        line: 1,
        construct: 'empty_output',
        reason: `GLSL shader on '${label}' wrote neither gl_FragColor nor displaced gl_Position.`,
      };
    }

    // Compact dead nodes so only nodes reachable from `outputs` are serialized
    const {nodes: compactedNodes, outputs: compactedOutputs} = compactSsaGraph(
      ssa.nodes,
      outputs,
    );

    const usedUniforms: Record<string, TslUniformDef> = Object.create(null);
    for (const n of compactedNodes) {
      if (
        n.op === 'uniform' &&
        n.name &&
        !FORBIDDEN_UNIFORM_KEYS.has(n.name) &&
        Object.prototype.hasOwnProperty.call(ssa.uniforms, n.name)
      ) {
        usedUniforms[n.name] = ssa.uniforms[n.name];
      }
    }

    const graph: TslMaterialGraph = {
      version: 1,
      ...(Object.keys(usedUniforms).length > 0 ? {uniforms: usedUniforms} : {}),
      nodes: compactedNodes,
      outputs: compactedOutputs,
    };

    const validated = validateTslGraph(graph, label);
    if (!validated.ok) {
      return {
        ok: false,
        code: 'TL117',
        stage: 'validate',
        line: 1,
        construct: validated.issue.code,
        reason: `${validated.issue.code}: ${validated.issue.message}`,
      };
    }

    return {
      ok: true,
      graph,
      validated: validated.graph,
      hasOpacity,
      hasEmissive,
      hasPosition,
      usesTime: validated.graph.usesTime,
      timeUniforms: [...timeUniformsOut],
      unlit: !input.additive && fragColor !== null,
      notes,
    };
  } catch (err) {
    if (err instanceof GlslCompileError) {
      return {
        ok: false,
        code: 'TL117',
        stage: err.stage,
        line: err.line,
        construct: err.construct,
        reason: err.message,
      };
    }
    return {
      ok: false,
      code: 'TL117',
      stage: 'fragment',
      line: 1,
      construct: 'parse_error',
      reason: String((err as Error)?.message || err),
    };
  }
}

/**
 * Exact sRGB EOTF on a clamped color, built from extras.tsl ops:
 * `mix(c / 12.92, pow((c + 0.055) / 1.055, 2.4), step(0.04045, c))`.
 */
function srgbDecodeClamped(ssa: TslSsaBuilder, rgb: SsaVal): SsaVal {
  const st = 'fragment' as const;
  if (rgb.constVal) {
    return ssa.constVec(
      rgb.constVal.map((v) => {
        const x = Math.min(1, Math.max(0, v));
        return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      }),
      1,
      st,
    );
  }
  const c = ssa.op('clamp', rgb.type, [rgb, ssa.constScalar(0, 1, st), ssa.constScalar(1, 1, st)], 1, st);
  const lo = ssa.binary('div', c, ssa.constScalar(12.92, 1, st), 1, st);
  const hiBase = ssa.binary(
    'div',
    ssa.binary('add', c, ssa.constScalar(0.055, 1, st), 1, st),
    ssa.constScalar(1.055, 1, st),
    1,
    st,
  );
  const hi = ssa.binary('pow', hiBase, ssa.constScalar(2.4, 1, st), 1, st);
  const sel = ssa.step(ssa.constScalar(0.04045, 1, st), c, 1, st);
  return ssa.mix(lo, hi, sel, 1, st);
}

function compactSsaGraph(
  nodes: readonly TslIrNode[],
  outputs: Record<string, number>,
): {nodes: TslIrNode[]; outputs: TslOutputs} {
  const used = new Uint8Array(nodes.length);
  for (const idx of Object.values(outputs)) {
    if (idx >= 0 && idx < nodes.length) used[idx] = 1;
  }
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (!used[i]) continue;
    const args = nodes[i].args;
    if (args) {
      for (const a of args) used[a] = 1;
    }
  }
  const remap = new Int32Array(nodes.length).fill(-1);
  const outNodes: TslIrNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    if (!used[i]) continue;
    const n = nodes[i];
    remap[i] = outNodes.length;
    outNodes.push({
      ...n,
      ...(n.args ? {args: n.args.map((a) => remap[a])} : {}),
    });
  }
  const outMap: Record<string, number> = {};
  for (const [k, v] of Object.entries(outputs)) {
    outMap[k] = remap[v];
  }
  return {nodes: outNodes, outputs: outMap as TslOutputs};
}
