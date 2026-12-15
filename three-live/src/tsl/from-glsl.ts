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
}

export interface GlslToTslSuccess {
  readonly ok: true;
  readonly graph: TslMaterialGraph;
  readonly validated: ValidatedTslGraph;
  readonly hasOpacity: boolean;
  readonly hasEmissive: boolean;
  readonly hasPosition: boolean;
  readonly usesTime: boolean;
  readonly unlit: boolean;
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

const TIME_UNIFORM_NAMES = new Set([
  'uTime',
  'u_time',
  'time',
  'iTime',
  'u_t',
  't',
]);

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
  const defines = new Map<string, string>();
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
        const take = evalSimpleIfCond(rest, defines);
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
            !top.branchTaken && evalSimpleIfCond(rest, defines);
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
      if (dir === 'version' || dir === 'extension' || dir === 'pragma') {
        outLines.push('');
        continue;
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
          const val = (dm[4] ?? '1').trim();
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
            const outTok = GLSL_TYPE_KEYWORDS.has(rep) ? rep : `(${rep})`;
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

function evalSimpleIfCond(expr: string, defines: Map<string, string>): boolean {
  const s = expr.trim();
  if (s === '0' || s === 'false') return false;
  if (s === '1' || s === 'true') return true;
  const dm = /^defined\s*\(?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)?$/.exec(s);
  if (dm) return defines.has(dm[1]);
  const ndm = /^!\s*defined\s*\(?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)?$/.exec(s);
  if (ndm) return !defines.has(ndm[1]);
  const val = defines.get(s);
  if (val !== undefined) return val !== '0' && val !== 'false';
  const num = Number(s);
  if (Number.isFinite(num)) return num !== 0;
  return false;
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
  | {readonly kind: 'var'; readonly type: GlslTypeName; readonly isConst: boolean; readonly decls: ReadonlyArray<{name: string; init?: Expr}>; readonly line: number}
  | {readonly kind: 'expr'; readonly expr: Expr; readonly line: number}
  | {readonly kind: 'block'; readonly stmts: readonly Stmt[]; readonly line: number}
  | {readonly kind: 'if'; readonly cond: Expr; readonly thenStmt: Stmt; readonly elseStmt?: Stmt; readonly line: number}
  | {readonly kind: 'for'; readonly init?: Stmt; readonly cond?: Expr; readonly step?: Expr; readonly body: Stmt; readonly line: number}
  | {readonly kind: 'return'; readonly expr?: Expr; readonly line: number};

interface FuncParam {
  readonly type: GlslTypeName;
  readonly name: string;
  readonly qualifier: string;
}

interface FuncDecl {
  readonly returnType: GlslTypeName;
  readonly name: string;
  readonly params: readonly FuncParam[];
  readonly body: readonly Stmt[];
  readonly line: number;
}

interface GlobalDecl {
  readonly qualifier: string;
  readonly type: GlslTypeName;
  readonly name: string;
  readonly init?: Expr;
  readonly line: number;
}

interface ParsedShader {
  readonly globals: GlobalDecl[];
  readonly functions: Map<string, FuncDecl[]>;
  readonly mainFn: FuncDecl | null;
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
      const glslType = normalizeGlslType(this.next().text);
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
    return {kind: 'var', type: glslType, isConst, decls, line};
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

  private addNode(node: TslIrNode, key: string, constVal?: readonly number[], line = 1, stage: 'vertex' | 'fragment' = 'fragment'): SsaVal {
    const existing = this.cse.get(key);
    if (existing) return existing;
    if (this.nodes.length >= MAX_TSL_NODES) {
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
      const f = foldUnary(op, a.constVal);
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
      const f = foldBinary(op, a.constVal, b.constVal, tslTypeArity(outTy));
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
    const ids = args.map((a) => a.id);
    return this.addNode(
      {op, type: outTy, args: ids},
      `OP:${op}:${outTy}:${ids.join(',')}`,
      undefined,
      line,
      stage,
    );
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

class StageLowerer {
  private readonly callStack = new Set<string>();
  private inlineDepth = 0;
  private lowerSteps = 0;
  private glPositionSourcePos: SsaVal | null = null;
  private readonly outVaryings = new Map<string, SsaVal>();
  private rootEnvRef: LowerEnv | null = null;

  constructor(
    private readonly stage: 'vertex' | 'fragment',
    private readonly parsed: ParsedShader,
    private readonly ssa: TslSsaBuilder,
    // tslint:disable-next-line:no-any Three.js uniform map
    private readonly rawUniforms: Record<string, any> | undefined,
    private readonly incomingVaryings?: ReadonlyMap<string, SsaVal>,
    private readonly maxUnroll = MAX_GLSL_UNROLL,
  ) {}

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
      rootEnv.vars.set(mName, symVal(mName, 'vec4'));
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
      if (this.incomingVaryings) {
        for (const [k, v] of this.incomingVaryings) {
          rootEnv.vars.set(k, v);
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
          rootEnv.vars.set(g.name, symVal(g.name, 'vec4'));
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
        if (tslTy === 'float' && TIME_UNIFORM_NAMES.has(g.name)) {
          rootEnv.vars.set(g.name, this.ssa.builtin('time', g.line, this.stage));
          continue;
        }
        const val = extractUniformValue(this.rawUniforms, g.name, tslTy);
        rootEnv.vars.set(g.name, this.ssa.uniform(g.name, tslTy, val, g.line, this.stage));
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
      rootEnv.vars.set(g.name, initVal);
    }

    if (!this.parsed.mainFn) {
      return {varyings: new Map(), displacedPosition: null, fragColor: null};
    }

    let wroteFragOut = false;
    const execBlock = (stmts: readonly Stmt[], env: LowerEnv): SsaVal | undefined => {
      for (const s of stmts) {
        const ret = this.lowerStmt(s, env, fragOutName, () => {
          wroteFragOut = true;
        });
        if (ret !== undefined) return ret;
      }
      return undefined;
    };

    execBlock(this.parsed.mainFn.body, rootEnv);

    if (this.stage === 'vertex') {
      for (const vName of declaredVaryingOutputs) {
        const v = rootEnv.vars.get(vName);
        if (v && !v.sym) this.outVaryings.set(vName, v);
      }
      // Check if `gl_Position` used a displaced local position (not identical to raw `builtin:positionLocal`)
      let displaced: SsaVal | null = null;
      if (this.glPositionSourcePos && !this.glPositionSourcePos.sym) {
        const rawPos = this.ssa.builtin('positionLocal', 1, 'vertex');
        if (this.glPositionSourcePos.id !== rawPos.id) {
          displaced = this.glPositionSourcePos;
        }
      }
      return {varyings: this.outVaryings, displacedPosition: displaced, fragColor: null};
    }

    const fc = wroteFragOut ? (rootEnv.vars.get(fragOutName) ?? null) : null;
    return {varyings: this.outVaryings, displacedPosition: null, fragColor: fc};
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
          env.vars.set(d.name, val);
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
        const cond = this.lowerExpr(stmt.cond, env, fragOutName, onFragWrite);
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
        if (thenGlPos && elseGlPos && thenGlPos.id !== elseGlPos.id && !thenGlPos.sym && !elseGlPos.sym) {
          this.glPositionSourcePos = this.ssa.mix(elseGlPos, thenGlPos, cond, stmt.line, this.stage);
        } else {
          this.glPositionSourcePos = thenGlPos ?? elseGlPos ?? beforeGlPos;
        }
        if (thenWrote || elseWrote) onFragWrite();
        if (thenRet !== undefined && elseRet !== undefined) {
          return this.ssa.mix(elseRet, thenRet, cond, stmt.line, this.stage);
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
          if (tv.id !== ev.id && !tv.sym && !ev.sym) {
            envSetExisting(env, name, this.ssa.mix(ev, tv, cond, stmt.line, this.stage));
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
      loopEnv.vars.set(iterName, initV);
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
      if (!envSetExisting(loopEnv, iterName, initV)) {
        loopEnv.vars.set(iterName, initV);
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
      case 'num':
        return this.ssa.constScalar(expr.value, expr.line, this.stage);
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
        if (base.sym) {
          // Handle `(modelMatrix * vec4(pos, 1.0)).xyz` / `.y` / `.xz` -> `positionWorld`,
          // `(modelMatrix * vec4(normal, 0.0)).xyz` -> `normalWorld`
          if (base.sym === 'worldPos4' || base.sym.startsWith('worldPos4:')) {
            const wp = this.ssa.builtin('positionWorld', expr.line, this.stage);
            return this.ssa.swizzle(wp, expr.mask, expr.line, this.stage);
          }
          if (base.sym === 'worldNorm4') {
            const wn = this.ssa.builtin('normalWorld', expr.line, this.stage);
            return this.ssa.swizzle(wn, expr.mask, expr.line, this.stage);
          }
          throw new GlslCompileError(
            this.stage,
            expr.line,
            `.${expr.mask}`,
            `Cannot swizzle symbolic value '${base.sym}' at line ${expr.line}.`,
          );
        }
        return this.ssa.swizzle(base, expr.mask, expr.line, this.stage);
      }
      case 'unary': {
        const a = this.lowerExpr(expr.arg, env, fragOutName, onFragWrite);
        if (expr.op === '+') return a;
        if (expr.op === '-') return this.ssa.unary('neg', a, expr.line, this.stage);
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
        if (!cur || cur.type !== 'float') {
          throw new GlslCompileError(this.stage, expr.line, expr.op, `'${expr.op}' requires a scalar variable at line ${expr.line}.`);
        }
        const delta = this.ssa.constScalar(1, expr.line, this.stage);
        const next = this.ssa.binary(expr.op === '++' ? 'add' : 'sub', cur, delta, expr.line, this.stage);
        envSetExisting(env, expr.arg.name, next);
        return expr.prefix ? next : cur;
      }
      case 'assign': {
        return this.lowerAssign(expr, env, fragOutName, onFragWrite);
      }
      case 'ternary': {
        const c = this.lowerExpr(expr.cond, env, fragOutName, onFragWrite);
        const tv = this.lowerExpr(expr.thenExpr, env, fragOutName, onFragWrite);
        const ev = this.lowerExpr(expr.elseExpr, env, fragOutName, onFragWrite);
        return this.ssa.mix(ev, tv, c, expr.line, this.stage);
      }
      case 'binary': {
        return this.lowerBinary(expr, env, fragOutName, onFragWrite);
      }
      case 'call': {
        return this.lowerCall(expr, env, fragOutName, onFragWrite);
      }
    }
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
      const fromSym = this.extractSymPosId(rhs);
      const extractedPos = fromSym ?? this.extractPositionFromGlPosition(expr.rhs, env);
      if (extractedPos) this.glPositionSourcePos = extractedPos;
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
        const binOp: TslOpName =
          expr.op === '+=' ? 'add' : expr.op === '-=' ? 'sub' : expr.op === '*=' ? 'mul' : 'div';
        nextVal = this.coerceType(
          this.ssa.binary(binOp, existing, rhs, expr.line, this.stage),
          existing.type,
          expr.line,
        );
      }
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
        const curSlice = this.ssa.swizzle(existing, mask, expr.line, this.stage);
        const binOp: TslOpName =
          expr.op === '+=' ? 'add' : expr.op === '-=' ? 'sub' : expr.op === '*=' ? 'mul' : 'div';
        patchVal = this.coerceType(
          this.ssa.binary(binOp, curSlice, rhs, expr.line, this.stage),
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
      envSetExisting(env, name, rebuilt);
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

  private extractSymPosId(v: SsaVal | undefined): SsaVal | null {
    if (!v?.sym) return null;
    const prefix = v.sym.startsWith('mvPos4:')
      ? 'mvPos4:'
      : v.sym.startsWith('worldPos4:')
        ? 'worldPos4:'
        : null;
    if (!prefix) return null;
    const srcId = Number(v.sym.slice(prefix.length));
    if (Number.isInteger(srcId) && srcId >= 0 && srcId < this.ssa.nodes.length) {
      return {id: srcId, type: 'vec3'};
    }
    return null;
  }

  /** Recognizes `projectionMatrix * modelViewMatrix * vec4(pos, 1.0)`, `projectionMatrix * viewMatrix * worldPos`, or `projectionMatrix * mvPos`. */
  private extractPositionFromGlPosition(rhs: Expr, env: LowerEnv): SsaVal | null {
    if (rhs.kind === 'binary' && rhs.op === '*') {
      const fromRight = this.extractPositionFromGlPosition(rhs.right, env);
      if (fromRight) return fromRight;
      return this.extractPositionFromGlPosition(rhs.left, env);
    }
    if (rhs.kind === 'call' && rhs.callee === 'vec4' && rhs.args.length >= 1) {
      const first = this.lowerExpr(rhs.args[0], env);
      if (!first.sym && first.type === 'vec3') return first;
      if (rhs.args.length >= 3 && !first.sym && first.type === 'float') {
        const y = this.lowerExpr(rhs.args[1], env);
        const z = this.lowerExpr(rhs.args[2], env);
        if (!y.sym && !z.sym && y.type === 'float' && z.type === 'float') {
          return this.ssa.construct('vec3', [first, y, z], rhs.line, this.stage);
        }
      }
    }
    if (rhs.kind === 'ident') {
      const v = envGet(env, rhs.name);
      const fromSym = this.extractSymPosId(v);
      if (fromSym) return fromSym;
      if (v && !v.sym && v.type === 'vec4') {
        return this.ssa.swizzle(v, 'xyz', rhs.line, this.stage);
      }
    }
    return null;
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
    if (l.sym || r.sym) {
      // `cameraPosition - worldPos` -> `viewDirection`
      if (expr.op === '-' && l.sym === 'cameraPosition') {
        return this.ssa.builtin('viewDirection', expr.line, this.stage);
      }
      // `normalMatrix * normal` / `mat3(modelMatrix) * normal` -> `normalWorld`
      if (
        expr.op === '*' &&
        (l.sym === 'normalMatrix' || l.sym === 'mat3_modelMatrix') &&
        !r.sym &&
        r.type === 'vec3'
      ) {
        return this.ssa.builtin('normalWorld', expr.line, this.stage);
      }
      // `modelMatrix * vec4(pos, 1.0)` or `modelMatrix * vec4(normal, 0.0)`
      if (expr.op === '*' && l.sym === 'modelMatrix') {
        if (expr.right.kind === 'call' && expr.right.callee === 'vec4' && expr.right.args.length === 2) {
          const wArg = this.lowerExpr(expr.right.args[1], env, fragOutName, onFragWrite);
          if (wArg.constVal && wArg.constVal[0] === 0) {
            return {id: -1, type: 'vec4', sym: 'worldNorm4'};
          }
        }
        const extracted = !r.sym && r.type === 'vec4'
          ? this.ssa.swizzle(r, 'xyz', expr.line, this.stage)
          : this.extractSymPosId(r) ?? this.extractPositionFromGlPosition(expr.right, env);
        return {
          id: -1,
          type: 'vec4',
          sym: extracted ? `worldPos4:${extracted.id}` : 'worldPos4',
        };
      }
      // `modelViewMatrix * vec4(pos, 1.0)` / `projectionMatrix * ...` / `viewMatrix * ...`
      if (
        expr.op === '*' &&
        (l.sym === 'modelViewMatrix' ||
          l.sym === 'projectionMatrix' ||
          l.sym === 'viewMatrix' ||
          l.sym === 'clipPos4' ||
          r.sym === 'modelViewMatrix' ||
          r.sym === 'worldPos4' ||
          r.sym?.startsWith('worldPos4:') ||
          r.sym?.startsWith('mvPos4:'))
      ) {
        const fromR = this.extractSymPosId(r);
        if (fromR) return {id: -1, type: 'vec4', sym: `mvPos4:${fromR.id}`};
        if (!r.sym && r.type === 'vec4') {
          const xyz = this.ssa.swizzle(r, 'xyz', expr.line, this.stage);
          return {id: -1, type: 'vec4', sym: `mvPos4:${xyz.id}`};
        }
        return {id: -1, type: 'vec4', sym: 'clipPos4'};
      }
      throw new GlslCompileError(
        this.stage,
        expr.line,
        expr.op,
        `Unsupported matrix/builtin expression '${l.sym ?? l.type} ${expr.op} ${r.sym ?? r.type}' at line ${expr.line}.`,
      );
    }

    switch (expr.op) {
      case '+': return this.ssa.binary('add', l, r, expr.line, this.stage);
      case '-': return this.ssa.binary('sub', l, r, expr.line, this.stage);
      case '*': return this.ssa.binary('mul', l, r, expr.line, this.stage);
      case '/': return this.ssa.binary('div', l, r, expr.line, this.stage);
      case '%': return this.ssa.binary('mod', l, r, expr.line, this.stage);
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
      return {id: -1, type: 'vec4', sym: 'mat3_modelMatrix'};
    }
    if (name === 'mat2' || name === 'mat3' || name === 'mat4') {
      throw new GlslCompileError(
        this.stage,
        expr.line,
        name,
        `GLSL matrix constructor '${name}()' at line ${expr.line} is unsupported.`,
      );
    }

    const args = expr.args.map((a) => this.lowerExpr(a, env, fragOutName, onFragWrite));

    // Type constructors
    if (name === 'float' || name === 'int' || name === 'uint' || name === 'bool') {
      return this.ssa.construct('float', args, expr.line, this.stage);
    }
    if (name === 'vec2' || name === 'ivec2' || name === 'bvec2') {
      return this.ssa.construct('vec2', args, expr.line, this.stage);
    }
    if (name === 'vec3' || name === 'ivec3' || name === 'bvec3') {
      return this.ssa.construct('vec3', args, expr.line, this.stage);
    }
    if (name === 'vec4' || name === 'ivec4' || name === 'bvec4') {
      return this.ssa.construct('vec4', args, expr.line, this.stage);
    }

    // User-defined helper function (supports overloads by arity & param types)
    const userOverloads = this.parsed.functions.get(name);
    if (userOverloads && userOverloads.length > 0) {
      // Canonical Ashima/simplex noise helper shortcut (avoids 128-node explosion)
      if (
        (name === 'snoise' || name === 'simplexNoise' || name === 'simplexNoise2D' || name === 'simplexNoise3D') &&
        args.length === 1 &&
        (args[0].type === 'vec2' || args[0].type === 'vec3')
      ) {
        const opName: TslOpName = args[0].type === 'vec2' ? 'simplexNoise2D' : 'simplexNoise3D';
        return this.ssa.op(opName, 'float', [args[0]], expr.line, this.stage);
      }
      const userFn =
        userOverloads.find(
          (f) =>
            f.params.length === args.length &&
            f.params.every((p, idx) => glslToTslType(p.type) === args[idx].type),
        ) ??
        userOverloads.find((f) => f.params.length === args.length) ??
        userOverloads[0];
      return this.inlineFunction(userFn, args, expr.line, fragOutName, onFragWrite);
    }

    // Standard GLSL built-ins
    if (args.length === 1) {
      const a = args[0];
      if (
        name === 'abs' || name === 'sign' || name === 'floor' || name === 'ceil' ||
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
      if (name === 'mod' || name === 'pow' || name === 'min' || name === 'max') {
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
        return this.ssa.op('clamp', a.type, [a, lo, hi], expr.line, this.stage);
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

  private inlineFunction(
    fn: FuncDecl,
    args: readonly SsaVal[],
    callLine: number,
    fragOutName: string,
    onFragWrite: () => void,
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

    // Build local scope inheriting root globals (uniforms, varyings, consts, cameraPosition) + bound params
    const fnEnv: LowerEnv = {
      vars: new Map(),
      parent: this.rootEnvRef ?? undefined,
    };
    for (let i = 0; i < fn.params.length; i++) {
      const pTy = glslToTslType(fn.params[i].type);
      if (!pTy) {
        throw new GlslCompileError(this.stage, callLine, fn.params[i].type, `Unsupported param type '${fn.params[i].type}'.`);
      }
      fnEnv.vars.set(fn.params[i].name, this.coerceType(args[i], pTy, callLine));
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
      return this.coerceType(ret, retTy, callLine);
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

  try {
    const ssa = new TslSsaBuilder();
    let varyings: Map<string, SsaVal> = new Map();
    let displacedPosition: SsaVal | null = null;

    if (rawVs.trim().length > 0) {
      const ppV = preprocessGlsl(rawVs, 'vertex', maxChars);
      const toksV = tokenizeGlsl(ppV.code, 'vertex');
      const parsedV = new GlslParser(toksV, 'vertex').parse();
      const loweredV = new StageLowerer('vertex', parsedV, ssa, input.uniforms, undefined, maxUnroll).lower();
      varyings = loweredV.varyings;
      displacedPosition = loweredV.displacedPosition;
    }

    let fragColor: SsaVal | null = null;
    if (rawFs.trim().length > 0) {
      const ppF = preprocessGlsl(rawFs, 'fragment', maxChars);
      const toksF = tokenizeGlsl(ppF.code, 'fragment');
      const parsedF = new GlslParser(toksF, 'fragment').parse();
      const loweredF = new StageLowerer(
        'fragment',
        parsedF,
        ssa,
        input.uniforms,
        varyings,
        maxUnroll,
      ).lower();
      fragColor = loweredF.fragColor;
    }

    const outputs: Record<string, number> = {};
    let hasOpacity = false;
    let hasEmissive = false;
    let hasPosition = false;

    if (fragColor) {
      const rgb =
        fragColor.type === 'vec4'
          ? ssa.swizzle(fragColor, 'xyz', 1, 'fragment')
          : fragColor.type === 'vec3'
            ? fragColor
            : ssa.construct('vec3', [fragColor], 1, 'fragment');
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
      unlit: !input.additive && fragColor !== null,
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
