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
 * @fileoverview Pure-TypeScript, zero-dependency restricted JS AST ->
 * `KHR_interactivity` `event/onTick` compiler (Phase C8b).
 *
 * Lowers simple continuous procedural `animate(t)` / `animate(dt)` functions
 * into ratified Khronos `KHR_interactivity` behavior graphs for seamless
 * infinite motion without loop seams. Any unsupported construct (loops,
 * dynamic indexing, arbitrary calls, unresolved closures, `Math.random`,
 * non-XYZ Euler orders, etc.) cleanly returns `null` so the caller falls back
 * to lossless C1/C2 keyframe baking.
 */

import {getSharedRegistry, type SharedRegistry} from './plugin';

// Capture `Function.prototype.toString` at module load time before
// `installSandboxHardening()` replaces `globalThis.Function` with a blocker.
const origFnToString = Function.prototype.toString;

const MAX_SOURCE_CHARS = 8192;
const MAX_TOKENS = 1024;
const MAX_PARSE_DEPTH = 24;
const MAX_STATEMENTS = 64;
const MAX_EMITTED_NODES = 256;

export interface CompileAnimateToOnTickContext {
  // tslint:disable-next-line:no-any
  animateFn: (...args: any[]) => unknown;
  /** Optional captured source text for engines (e.g. Boa) whose `Function.prototype.toString()` returns `[native code]`. */
  fallbackSource?: string | null;
  takesDt: boolean;
  isMs: boolean;
  // tslint:disable-next-line:no-any
  scene: any;
  // tslint:disable-next-line:no-any
  nodeObjects: readonly any[];
  // tslint:disable-next-line:no-any
  gltfNodes: readonly any[];
  // tslint:disable-next-line:no-any
  materialObjects: readonly any[];
  // tslint:disable-next-line:no-any
  gltfMaterials: readonly any[];
}

export interface CompileAnimateToOnTickResult {
  /** Standalone `KHR_interactivity` extension payload (`{ graphs: [...] }`). */
  // tslint:disable-next-line:no-any
  interactivityExt: Record<string, any>;
  /** Extensions newly required/used by emitted pointers (e.g. `KHR_node_visibility`, `KHR_materials_emissive_strength`). */
  extensionsUsed: string[];
  /** Node indices whose `KHR_node_visibility` extension should be initialized. */
  visibilityNodeIndices: number[];
  /** Material indices whose `KHR_materials_emissive_strength` extension should be initialized. */
  emissiveStrengthMaterialIndices: number[];
  /** Material indices whose `alphaMode` should be ensured `'BLEND'` due to opacity animation. */
  opacityMaterialIndices: number[];
  /** Number of graph nodes emitted in the `event/onTick` graph. */
  nodeCount: number;
}

// ============================================================================
// 1. Bounded Lexer
// ============================================================================

type TokKind = 'num' | 'str' | 'id' | 'op' | 'punc' | 'eof';

interface Token {
  kind: TokKind;
  val: string;
}

const MULTI_OPS = [
  '===',
  '!==',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '=>',
  '+=',
  '-=',
  '*=',
  '/=',
  '++',
  '--',
];

function tokenize(src: string): Token[] | null {
  if (src.length > MAX_SOURCE_CHARS) return null;
  const out: Token[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    if (out.length >= MAX_TOKENS) return null;
    const ch = src[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '/' && i + 1 < n && src[i + 1] === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && i + 1 < n && src[i + 1] === '*') {
      i += 2;
      let closed = false;
      while (i + 1 < n) {
        if (src[i] === '*' && src[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let s = '';
      let closed = false;
      while (i < n) {
        const c = src[i]!;
        if (c === '\\') {
          if (i + 1 >= n) return null;
          const next = src[i + 1]!;
          if (next === 'n') s += '\n';
          else if (next === 't') s += '\t';
          else if (next === 'r') s += '\r';
          else if (next === '\\' || next === "'" || next === '"') s += next;
          else return null; // Reject \uXXXX, \xXX, octal, or unknown escapes cleanly
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          closed = true;
          break;
        }
        s += c;
        i++;
      }
      if (!closed) return null;
      out.push({kind: 'str', val: s});
      continue;
    }
    if (
      (ch >= '0' && ch <= '9') ||
      (ch === '.' && i + 1 < n && src[i + 1]! >= '0' && src[i + 1]! <= '9')
    ) {
      const start = i;
      if (ch === '0' && i + 1 < n && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        return null; // Reject hex/binary/octal literals
      }
      if (ch === '0' && i + 1 < n && src[i + 1]! >= '0' && src[i + 1]! <= '9') {
        // Legacy octal (`010` === 8 in sloppy mode) / `09`-style decimal
        // literals have mode-dependent semantics; reject (INTERACT-13).
        return null;
      }
      if (
        ch === '0' &&
        i + 1 < n &&
        (src[i + 1] === 'b' || src[i + 1] === 'B' || src[i + 1] === 'o' || src[i + 1] === 'O')
      ) {
        return null;
      }
      let hasDot = false;
      while (i < n) {
        const c = src[i]!;
        if (c >= '0' && c <= '9') {
          i++;
        } else if (c === '.' && !hasDot) {
          hasDot = true;
          i++;
        } else {
          break;
        }
      }
      if (i < n && (src[i] === 'e' || src[i] === 'E')) {
        i++;
        if (i < n && (src[i] === '+' || src[i] === '-')) i++;
        const expStart = i;
        while (i < n && src[i]! >= '0' && src[i]! <= '9') i++;
        if (i === expStart) return null;
      }
      const raw = src.slice(start, i);
      if (!Number.isFinite(Number(raw))) return null;
      out.push({kind: 'num', val: raw});
      continue;
    }
    if (
      (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z') ||
      ch === '_' ||
      ch === '$'
    ) {
      const start = i;
      i++;
      while (i < n) {
        const c = src[i]!;
        if (
          (c >= 'a' && c <= 'z') ||
          (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') ||
          c === '_' ||
          c === '$'
        ) {
          i++;
        } else {
          break;
        }
      }
      out.push({kind: 'id', val: src.slice(start, i)});
      continue;
    }
    let matchedMulti = false;
    for (const op of MULTI_OPS) {
      if (src.startsWith(op, i)) {
        if (op === '++' || op === '--') return null; // Reject increment/decrement
        out.push({kind: 'op', val: op});
        i += op.length;
        matchedMulti = true;
        break;
      }
    }
    if (matchedMulti) continue;
    if ('+-*/%=<>!?:'.includes(ch)) {
      out.push({kind: 'op', val: ch});
      i++;
      continue;
    }
    if ('(){},;.'.includes(ch)) {
      out.push({kind: 'punc', val: ch});
      i++;
      continue;
    }
    // Unsupported characters (`[`, `]`, `` ` ``, `&`, `|`, `^`, `~`, etc.)
    return null;
  }
  out.push({kind: 'eof', val: ''});
  return out;
}

// ============================================================================
// 2. Restricted AST & Parser
// ============================================================================

type Expr =
  | {type: 'num'; value: number}
  | {type: 'bool'; value: boolean}
  | {type: 'str'; value: string}
  | {type: 'id'; name: string}
  | {type: 'member'; object: Expr; prop: string}
  | {type: 'unary'; op: '-' | '+' | '!'; arg: Expr}
  | {type: 'binary'; op: string; left: Expr; right: Expr}
  | {type: 'ternary'; test: Expr; consequent: Expr; alternate: Expr}
  | {type: 'call'; callee: Expr; args: Expr[]};

type Stmt =
  | {type: 'varDecl'; kind: 'const' | 'let'; name: string; init: Expr}
  | {type: 'assign'; target: Expr; op: '=' | '+=' | '-=' | '*=' | '/='; value: Expr}
  | {type: 'callStmt'; callee: Expr; args: Expr[]}
  | {type: 'if'; test: Expr; consequent: Stmt[]; alternate: Stmt[] | null}
  | {type: 'block'; body: Stmt[]}
  | {type: 'return'};

const FORBIDDEN_KEYWORDS = new Set([
  'for',
  'while',
  'do',
  'switch',
  'try',
  'catch',
  'finally',
  'throw',
  'new',
  'class',
  'async',
  'await',
  'yield',
  'function',
  'var',
  'with',
  'delete',
  'typeof',
  'instanceof',
  'in',
  'of',
  'this',
  'super',
  'import',
  'export',
  'debugger',
  'break',
  'continue',
]);

const RESERVED_BINDING_NAMES = new Set([
  'const',
  'let',
  'true',
  'false',
  'null',
  'undefined',
  'Math',
  '__proto__',
  'constructor',
  'prototype',
]);

function isInvalidBindingName(name: string): boolean {
  return FORBIDDEN_KEYWORDS.has(name) || RESERVED_BINDING_NAMES.has(name);
}

class Parser {
  private pos = 0;
  private depth = 0;
  private stmtCount = 0;

  constructor(private readonly toks: Token[]) {}

  private peek(offset = 0): Token {
    return this.toks[this.pos + offset] ?? {kind: 'eof', val: ''};
  }

  private next(): Token {
    const t = this.peek();
    if (this.pos < this.toks.length - 1) this.pos++;
    return t;
  }

  private match(kind: TokKind, val?: string): boolean {
    const t = this.peek();
    if (t.kind !== kind) return false;
    if (val !== undefined && t.val !== val) return false;
    this.next();
    return true;
  }

  parseFunction(): {params: string[]; body: Stmt[]} | null {
    const t0 = this.peek();
    if (t0.kind === 'id' && t0.val === 'async') return null;

    const params: string[] = [];
    if (t0.kind === 'id' && t0.val === 'function') {
      this.next();
      // Reject generator `function*`
      if (this.peek().kind === 'op' && this.peek().val === '*') return null;
      // Optional function name
      if (this.peek().kind === 'id') this.next();
      if (!this.match('punc', '(')) return null;
      if (!this.parseParamList(params)) return null;
      if (!this.match('punc', '{')) return null;
      const body = this.parseBlockBody();
      if (!body || this.peek().kind !== 'eof') return null;
      return {params, body};
    }

    // Arrow function: `(a, b) => ...` or `a => ...`
    if (t0.kind === 'punc' && t0.val === '(') {
      this.next();
      if (!this.parseParamList(params)) return null;
    } else if (t0.kind === 'id' && !isInvalidBindingName(t0.val)) {
      params.push(this.next().val);
    } else {
      return null;
    }
    if (!this.match('op', '=>')) return null;
    if (this.match('punc', '{')) {
      const body = this.parseBlockBody();
      if (!body || this.peek().kind !== 'eof') return null;
      return {params, body};
    }
    // Single-expression arrow body: must be an assignment or method call
    const st = this.parseExprStatement(false);
    if (!st || this.peek().kind !== 'eof') return null;
    return {params, body: [st]};
  }

  private parseParamList(out: string[]): boolean {
    if (this.match('punc', ')')) return true;
    while (true) {
      const t = this.peek();
      if (t.kind !== 'id' || isInvalidBindingName(t.val)) return false;
      this.next();
      if (out.includes(t.val)) return false;
      out.push(t.val);
      if (out.length > 2) return false;
      if (this.match('punc', ')')) return true;
      if (!this.match('punc', ',')) return false;
      if (this.match('punc', ')')) return true; // trailing comma
    }
  }

  private parseBlockBody(): Stmt[] | null {
    const stmts: Stmt[] = [];
    while (this.peek().kind !== 'eof' && !(this.peek().kind === 'punc' && this.peek().val === '}')) {
      if (this.match('punc', ';')) continue;
      const parsed = this.parseStatement();
      if (!parsed) return null;
      for (const s of parsed) stmts.push(s);
    }
    if (!this.match('punc', '}')) return null;
    return stmts;
  }

  private parseStatement(): Stmt[] | null {
    this.stmtCount++;
    if (this.stmtCount > MAX_STATEMENTS) return null;
    this.depth++;
    if (this.depth > MAX_PARSE_DEPTH) return null;
    try {
      const t = this.peek();
      if (t.kind === 'punc' && t.val === '{') {
        this.next();
        const body = this.parseBlockBody();
        return body ? [{type: 'block', body}] : null;
      }
      if (t.kind === 'id' && (t.val === 'const' || t.val === 'let')) {
        const kind = t.val as 'const' | 'let';
        this.next();
        const decls: Stmt[] = [];
        while (true) {
          const idTok = this.peek();
          if (idTok.kind !== 'id' || isInvalidBindingName(idTok.val)) {
            return null;
          }
          this.next();
          if (!this.match('op', '=')) return null;
          const init = this.parseExpr();
          if (!init) return null;
          decls.push({type: 'varDecl', kind, name: idTok.val, init});
          if (!this.match('punc', ',')) break;
        }
        this.match('punc', ';');
        return decls;
      }
      if (t.kind === 'id' && t.val === 'if') {
        this.next();
        if (!this.match('punc', '(')) return null;
        const test = this.parseExpr();
        if (!test || !this.match('punc', ')')) return null;
        const cons = this.parseBranchBody();
        if (!cons) return null;
        let alt: Stmt[] | null = null;
        if (this.peek().kind === 'id' && this.peek().val === 'else') {
          this.next();
          alt = this.parseBranchBody();
          if (!alt) return null;
        }
        return [{type: 'if', test, consequent: cons, alternate: alt}];
      }
      if (t.kind === 'id' && t.val === 'return') {
        this.next();
        // Only bare `return;` allowed (and only at end of top-level body, checked later)
        if (
          this.peek().kind === 'punc' &&
          (this.peek().val === ';' || this.peek().val === '}')
        ) {
          this.match('punc', ';');
          return [{type: 'return'}];
        }
        return null;
      }
      if (t.kind === 'id' && FORBIDDEN_KEYWORDS.has(t.val)) return null;
      const st = this.parseExprStatement(true);
      return st ? [st] : null;
    } finally {
      this.depth--;
    }
  }

  private parseBranchBody(): Stmt[] | null {
    if (this.match('punc', '{')) return this.parseBlockBody();
    return this.parseStatement();
  }

  private parseExprStatement(allowSemi: boolean): Stmt | null {
    const lhs = this.parsePostfix();
    if (!lhs) return null;
    const t = this.peek();
    if (
      t.kind === 'op' &&
      (t.val === '=' || t.val === '+=' || t.val === '-=' || t.val === '*=' || t.val === '/=')
    ) {
      this.next();
      const rhs = this.parseExpr();
      if (!rhs) return null;
      if (allowSemi) this.match('punc', ';');
      return {
        type: 'assign',
        target: lhs,
        op: t.val as '=' | '+=' | '-=' | '*=' | '/=',
        value: rhs,
      };
    }
    if (lhs.type === 'call') {
      if (allowSemi) this.match('punc', ';');
      return {type: 'callStmt', callee: lhs.callee, args: lhs.args};
    }
    return null;
  }

  private parseExpr(): Expr | null {
    this.depth++;
    if (this.depth > MAX_PARSE_DEPTH) return null;
    try {
      return this.parseTernary();
    } finally {
      this.depth--;
    }
  }

  private parseTernary(): Expr | null {
    const cond = this.parseOr();
    if (!cond) return null;
    if (this.match('op', '?')) {
      const cons = this.parseExpr();
      if (!cons || !this.match('op', ':')) return null;
      const alt = this.parseExpr();
      if (!alt) return null;
      return {type: 'ternary', test: cond, consequent: cons, alternate: alt};
    }
    return cond;
  }

  private parseOr(): Expr | null {
    let left = this.parseAnd();
    if (!left) return null;
    while (this.match('op', '||')) {
      const right = this.parseAnd();
      if (!right) return null;
      left = {type: 'binary', op: '||', left, right};
    }
    return left;
  }

  private parseAnd(): Expr | null {
    let left = this.parseEq();
    if (!left) return null;
    while (this.match('op', '&&')) {
      const right = this.parseEq();
      if (!right) return null;
      left = {type: 'binary', op: '&&', left, right};
    }
    return left;
  }

  private parseEq(): Expr | null {
    let left = this.parseRel();
    if (!left) return null;
    while (
      this.peek().kind === 'op' &&
      (this.peek().val === '===' ||
        this.peek().val === '!==' ||
        this.peek().val === '==' ||
        this.peek().val === '!=')
    ) {
      const op = this.next().val;
      const right = this.parseRel();
      if (!right) return null;
      left = {type: 'binary', op, left, right};
    }
    return left;
  }

  private parseRel(): Expr | null {
    let left = this.parseAdd();
    if (!left) return null;
    while (
      this.peek().kind === 'op' &&
      (this.peek().val === '<' ||
        this.peek().val === '<=' ||
        this.peek().val === '>' ||
        this.peek().val === '>=')
    ) {
      const op = this.next().val;
      const right = this.parseAdd();
      if (!right) return null;
      left = {type: 'binary', op, left, right};
    }
    return left;
  }

  private parseAdd(): Expr | null {
    let left = this.parseMul();
    if (!left) return null;
    while (
      this.peek().kind === 'op' &&
      (this.peek().val === '+' || this.peek().val === '-')
    ) {
      const op = this.next().val;
      const right = this.parseMul();
      if (!right) return null;
      left = {type: 'binary', op, left, right};
    }
    return left;
  }

  private parseMul(): Expr | null {
    let left = this.parseUnary();
    if (!left) return null;
    while (
      this.peek().kind === 'op' &&
      (this.peek().val === '*' || this.peek().val === '/' || this.peek().val === '%')
    ) {
      const op = this.next().val;
      const right = this.parseUnary();
      if (!right) return null;
      left = {type: 'binary', op, left, right};
    }
    return left;
  }

  private parseUnary(): Expr | null {
    const t = this.peek();
    if (t.kind === 'op' && (t.val === '-' || t.val === '+' || t.val === '!')) {
      this.next();
      const arg = this.parseUnary();
      if (!arg) return null;
      return {type: 'unary', op: t.val as '-' | '+' | '!', arg};
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr | null {
    let expr = this.parsePrimary();
    if (!expr) return null;
    while (true) {
      if (this.match('punc', '.')) {
        const prop = this.peek();
        if (prop.kind !== 'id') return null;
        this.next();
        expr = {type: 'member', object: expr, prop: prop.val};
        continue;
      }
      if (this.match('punc', '(')) {
        const args: Expr[] = [];
        if (!this.match('punc', ')')) {
          while (true) {
            const a = this.parseExpr();
            if (!a) return null;
            args.push(a);
            if (args.length > 8) return null;
            if (this.match('punc', ')')) break;
            if (!this.match('punc', ',')) return null;
          }
        }
        expr = {type: 'call', callee: expr, args};
        continue;
      }
      break;
    }
    return expr;
  }

  private parsePrimary(): Expr | null {
    const t = this.peek();
    if (t.kind === 'num') {
      this.next();
      return {type: 'num', value: Number(t.val)};
    }
    if (t.kind === 'str') {
      this.next();
      return {type: 'str', value: t.val};
    }
    if (t.kind === 'id') {
      if (t.val === 'true') {
        this.next();
        return {type: 'bool', value: true};
      }
      if (t.val === 'false') {
        this.next();
        return {type: 'bool', value: false};
      }
      if (FORBIDDEN_KEYWORDS.has(t.val)) return null;
      this.next();
      return {type: 'id', name: t.val};
    }
    if (this.match('punc', '(')) {
      const inner = this.parseExpr();
      if (!inner || !this.match('punc', ')')) return null;
      return inner;
    }
    return null;
  }
}

// ============================================================================
// 3. KHR_interactivity Graph Builder & Symbolic Lowering
// ============================================================================

type GraphVal =
  | {kind: 'constNum'; value: number}
  | {kind: 'constBool'; value: boolean}
  | {kind: 'node'; node: number; socket: string; valType: 'float' | 'bool' | 'vec3' | 'vec4'};

type RefBinding =
  | {kind: 'scene'; inferred?: boolean}
  | {kind: 'node'; index: number; inferred?: boolean}
  | {kind: 'material'; index: number; inferred?: boolean};

interface LocalVar {
  constFlag: boolean;
  val: GraphVal;
}

type Axis = 'x' | 'y' | 'z';
const AXES: readonly Axis[] = ['x', 'y', 'z'];

function isFiniteNum(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Closed numeric interval `[lo, hi]` (may be unbounded) used to prove op safety. */
type Interval = readonly [number, number];
const UNBOUNDED: Interval = [-Infinity, Infinity];
/**
 * Runtimes sanitize `|divisor| <= 1e-12` to `0` (and `sqrt` of negatives to
 * `0`), while JS yields `±Infinity` / `NaN`. Divisors must provably stay
 * outside this band for the lowering to remain exact (INTERACT-14/PARITY-17).
 */
const DIV_EPS = 1e-12;
/**
 * Tree-expanded evaluation budget for one `event/onTick` invocation. Web,
 * Android and iOS evaluate value sockets without memoization (10k evals per
 * invocation shared across every flow node) and Rust caps recursion depth at
 * 48, so graphs above these conservative limits fall back to the bake
 * (INTERACT-2).
 */
const MAX_EXPANDED_EVALS = 2000;
const MAX_EVAL_DEPTH = 40;

function ivNorm(lo: number, hi: number): Interval {
  if (Number.isNaN(lo) || Number.isNaN(hi)) return UNBOUNDED;
  return lo <= hi ? [lo, hi] : [hi, lo];
}

function ivMul(a: Interval, b: Interval): Interval {
  const c = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]];
  if (c.some((x) => Number.isNaN(x))) return UNBOUNDED;
  return [Math.min(...c), Math.max(...c)];
}

const ivFinite = (iv: Interval): boolean => Number.isFinite(iv[0]) && Number.isFinite(iv[1]);

/**
 * Elapsed-time horizon (seconds, ~31.7 years) used to bound `event/onTick`
 * time sockets so that overflow to `±Infinity` (which runtimes sanitize to
 * defaults, unlike JS) can be proven impossible (COMPILER-R-2).
 */
const TIME_HORIZON_S = 1e9;

/** Interval of `x ** y` (or `null` when it may be NaN); `x ** y` is monotone per argument on each sign branch. */
function ivPow(ra: Interval, rb: Interval, expInt: number | null): Interval | null {
  const c = [ra[0] ** rb[0], ra[0] ** rb[1], ra[1] ** rb[0], ra[1] ** rb[1]];
  if (c.some((x) => Number.isNaN(x))) return null;
  if (expInt !== null && expInt > 0 && expInt % 2 === 0 && ra[0] < 0 && ra[1] > 0) c.push(0);
  return [Math.min(...c), Math.max(...c)];
}

class GraphBuilder {
  readonly declarations: Array<{op: string}> = [];
  private readonly declMap = new Map<string, number>();
  // tslint:disable-next-line:no-any
  readonly nodes: any[] = [];
  // tslint:disable-next-line:no-any
  readonly variables: Array<{id: string; type: string; value: any}> = [];
  readonly onTickNode: number;
  overflowed = false;
  /** Set when an op could diverge from JS numeric semantics (unsafe div/sqrt/pow, non-finite const). */
  unsafe = false;
  private readonly ranges = new Map<string, Interval>();

  constructor() {
    this.onTickNode = this.addNode('event/onTick', {});
  }

  setRange(node: number, socket: string, iv: Interval): void {
    this.ranges.set(`${node}:${socket}`, iv);
  }

  rangeOf(v: GraphVal): Interval {
    if (v.kind === 'constNum') return [v.value, v.value];
    if (v.kind === 'constBool') return UNBOUNDED;
    return this.ranges.get(`${v.node}:${v.socket}`) ?? UNBOUNDED;
  }

  /** Records `out` as the range of a float output; flags overflow when finite inputs can yield `±Infinity`. */
  private setOut(idx: number, out: Interval, ...inputs: Interval[]): void {
    if (!ivFinite(out) && inputs.every(ivFinite)) this.unsafe = true;
    this.setRange(idx, 'value', out);
  }

  private static excludesZeroBand(iv: Interval): boolean {
    return iv[0] > DIV_EPS || iv[1] < -DIV_EPS;
  }

  ensureDecl(op: string): number {
    let idx = this.declMap.get(op);
    if (idx === undefined) {
      idx = this.declarations.length;
      this.declarations.push({op});
      this.declMap.set(op, idx);
    }
    return idx;
  }

  // tslint:disable-next-line:no-any
  addNode(op: string, spec: Record<string, any> = {}): number {
    if (this.nodes.length >= MAX_EMITTED_NODES) {
      this.overflowed = true;
      return Math.max(0, this.nodes.length - 1);
    }
    return this.nodes.push({declaration: this.ensureDecl(op), ...spec}) - 1;
  }

  // tslint:disable-next-line:no-any
  addVar(id: string, type: string, value: any): number {
    return this.variables.push({id, type, value}) - 1;
  }

  // tslint:disable-next-line:no-any
  valInput(v: GraphVal): Record<string, any> {
    if (v.kind === 'constNum') return {value: v.value};
    if (v.kind === 'constBool') return {value: v.value};
    return {node: v.node, socket: v.socket};
  }

  numConst(v: number): GraphVal {
    if (!Number.isFinite(v)) {
      // JS would propagate Infinity/NaN; runtimes sanitize to 0. Reject.
      this.unsafe = true;
      return {kind: 'constNum', value: 0};
    }
    return {kind: 'constNum', value: v};
  }

  boolConst(v: boolean): GraphVal {
    return {kind: 'constBool', value: v};
  }

  emitUnary(op: string, a: GraphVal, outType: 'float' | 'bool' = 'float'): GraphVal {
    if (op === 'math/sqrt' && outType === 'float' && !(this.rangeOf(a)[0] >= 0)) {
      // `Math.sqrt(negative)` is NaN in JS but 0 on every runtime.
      this.unsafe = true;
    }
    if (a.kind === 'constNum' && outType === 'float') {
      const x = a.value;
      if (op === 'math/neg') return this.numConst(-x);
      if (op === 'math/abs') return this.numConst(Math.abs(x));
      if (op === 'math/sin') return this.numConst(Math.sin(x));
      if (op === 'math/cos') return this.numConst(Math.cos(x));
      if (op === 'math/tan') return this.numConst(Math.tan(x));
      if (op === 'math/floor') return this.numConst(Math.floor(x));
      if (op === 'math/ceil') return this.numConst(Math.ceil(x));
      if (op === 'math/sqrt') return this.numConst(Math.sqrt(x));
    }
    if (a.kind === 'constBool' && op === 'math/not') {
      return this.boolConst(!a.value);
    }
    const idx = this.addNode(op, {values: {a: this.valInput(a)}});
    if (outType === 'float') {
      const r = this.rangeOf(a);
      let out: Interval = UNBOUNDED;
      if (op === 'math/neg') out = [-r[1], -r[0]];
      else if (op === 'math/abs') {
        out =
          r[0] >= 0
            ? r
            : r[1] <= 0
              ? [-r[1], -r[0]]
              : [0, Math.max(-r[0], r[1])];
      } else if (op === 'math/sin' || op === 'math/cos') out = [-1, 1];
      // |tan(x)| < 1.7e16 for every double x (pi/2 is not representable).
      else if (op === 'math/tan') out = [-1.7e16, 1.7e16];
      else if (op === 'math/floor') out = ivNorm(Math.floor(r[0]), Math.floor(r[1]));
      else if (op === 'math/ceil') out = ivNorm(Math.ceil(r[0]), Math.ceil(r[1]));
      else if (op === 'math/sqrt') out = [Math.sqrt(Math.max(0, r[0])), Math.sqrt(Math.max(0, r[1]))];
      this.setOut(idx, out, r);
    }
    return {kind: 'node', node: idx, socket: 'value', valType: outType};
  }

  emitBinary(
    op: string,
    a: GraphVal,
    b: GraphVal,
    outType: 'float' | 'bool' = 'float',
  ): GraphVal {
    const ra = this.rangeOf(a);
    const rb = this.rangeOf(b);
    if ((op === 'math/div' || op === 'math/rem') && !GraphBuilder.excludesZeroBand(rb)) {
      // Divisor may reach (or come within 1e-12 of) zero: JS gives ±Infinity/NaN,
      // runtimes give 0. Reject so the caller falls back to the exact bake.
      this.unsafe = true;
    }
    const expConstInt =
      op === 'math/pow' && b.kind === 'constNum' && Number.isInteger(b.value) ? b.value : null;
    if (op === 'math/pow') {
      const baseSafe =
        ra[0] > 0 ||
        (ra[0] >= 0 && b.kind === 'constNum' && b.value > 0) ||
        (expConstInt !== null && (expConstInt >= 0 || GraphBuilder.excludesZeroBand(ra)));
      if (!baseSafe) this.unsafe = true;
    }
    if (a.kind === 'constNum' && b.kind === 'constNum') {
      const x = a.value;
      const y = b.value;
      if (op === 'math/add') return this.numConst(x + y);
      if (op === 'math/sub') return this.numConst(x - y);
      if (op === 'math/mul') return this.numConst(x * y);
      if (op === 'math/div') return this.numConst(x / y);
      if (op === 'math/rem') return this.numConst(x % y);
      if (op === 'math/min') return this.numConst(Math.min(x, y));
      if (op === 'math/max') return this.numConst(Math.max(x, y));
      if (op === 'math/pow') return this.numConst(Math.pow(x, y));
      if (op === 'math/lt') return this.boolConst(x < y);
      if (op === 'math/le') return this.boolConst(x <= y);
      if (op === 'math/gt') return this.boolConst(x > y);
      if (op === 'math/ge') return this.boolConst(x >= y);
      if (op === 'math/eq') return this.boolConst(x === y);
      if (op === 'math/ne') return this.boolConst(x !== y);
    }
    if (a.kind === 'constBool' && b.kind === 'constBool') {
      if (op === 'math/and') return this.boolConst(a.value && b.value);
      if (op === 'math/or') return this.boolConst(a.value || b.value);
      if (op === 'math/eq') return this.boolConst(a.value === b.value);
      if (op === 'math/ne') return this.boolConst(a.value !== b.value);
    }
    // Algebraic identities to keep graphs compact. `x * 0 -> 0` is exact here
    // because every emitted value is provably finite (unsafe div/sqrt/pow and
    // non-finite constants are rejected above).
    if (op === 'math/add') {
      if (a.kind === 'constNum' && a.value === 0) return b;
      if (b.kind === 'constNum' && b.value === 0) return a;
    }
    if (op === 'math/sub' && b.kind === 'constNum' && b.value === 0) return a;
    if (op === 'math/mul') {
      if (a.kind === 'constNum' && a.value === 1) return b;
      if (b.kind === 'constNum' && b.value === 1) return a;
      if ((a.kind === 'constNum' && a.value === 0) || (b.kind === 'constNum' && b.value === 0)) {
        return this.numConst(0);
      }
    }
    const idx = this.addNode(op, {
      values: {a: this.valInput(a), b: this.valInput(b)},
    });
    if (outType === 'float') {
      let out: Interval = UNBOUNDED;
      if (op === 'math/add') out = ivNorm(ra[0] + rb[0], ra[1] + rb[1]);
      else if (op === 'math/sub') out = ivNorm(ra[0] - rb[1], ra[1] - rb[0]);
      else if (op === 'math/mul') {
        // `x * x` is a square (COMPILER-R-3): never negative.
        out = sameVal(a, b) ? ivPow(ra, [2, 2], 2)! : ivMul(ra, rb);
      } else if (op === 'math/div' && GraphBuilder.excludesZeroBand(rb)) {
        out = ivMul(ra, ivNorm(1 / rb[0], 1 / rb[1]));
      } else if (op === 'math/rem') {
        const m = Math.max(Math.abs(rb[0]), Math.abs(rb[1]));
        out = ra[0] >= 0 ? [0, m] : ra[1] <= 0 ? [-m, 0] : [-m, m];
      } else if (op === 'math/min') out = [Math.min(ra[0], rb[0]), Math.min(ra[1], rb[1])];
      else if (op === 'math/max') out = [Math.max(ra[0], rb[0]), Math.max(ra[1], rb[1])];
      else if (op === 'math/pow') out = ivPow(ra, rb, expConstInt) ?? UNBOUNDED;
      this.setOut(idx, out, ra, rb);
    }
    return {kind: 'node', node: idx, socket: 'value', valType: outType};
  }

  emitSelect(cond: GraphVal, a: GraphVal, b: GraphVal): GraphVal {
    if (cond.kind === 'constBool') return cond.value ? a : b;
    const outType =
      a.kind === 'constBool' || (a.kind === 'node' && a.valType === 'bool')
        ? 'bool'
        : 'float';
    const idx = this.addNode('math/select', {
      values: {
        condition: this.valInput(cond),
        a: this.valInput(a),
        b: this.valInput(b),
      },
    });
    if (outType === 'float') {
      const ra = this.rangeOf(a);
      const rb = this.rangeOf(b);
      this.setOut(idx, [Math.min(ra[0], rb[0]), Math.max(ra[1], rb[1])], ra, rb);
    }
    return {kind: 'node', node: idx, socket: 'value', valType: outType};
  }

  emitQuatFromAxisAngle(axis: [number, number, number], angle: GraphVal): GraphVal {
    const idx = this.addNode('math/quatFromAxisAngle', {
      values: {
        axis: {value: axis},
        angle: this.valInput(angle),
      },
    });
    return {kind: 'node', node: idx, socket: 'value', valType: 'vec4'};
  }

  emitQuatMul(a: GraphVal, b: GraphVal): GraphVal {
    const idx = this.addNode('math/quatMul', {
      values: {
        a: this.valInput(a),
        b: this.valInput(b),
      },
    });
    return {kind: 'node', node: idx, socket: 'value', valType: 'vec4'};
  }
}

interface StateSlot {
  key: string;
  varIdx: number;
  valType: 'float' | 'bool';
  initial: number | boolean;
  readNode: GraphVal;
}

function sameVal(a: GraphVal, b: GraphVal): boolean {
  return a.kind === 'node' && b.kind === 'node' && a.node === b.node && a.socket === b.socket;
}

function getValType(v: GraphVal): 'float' | 'bool' {
  if (v.kind === 'constBool') return 'bool';
  if (v.kind === 'constNum') return 'float';
  return v.valType === 'bool' ? 'bool' : 'float';
}

/**
 * Compiles a restricted procedural `animate(t)` / `animate(dt)` function into a
 * Khronos `KHR_interactivity` `event/onTick` behavior graph. Returns `null` if
 * any construct falls outside the verified lossless subset.
 */
/**
 * Extracts a single unambiguous top-level `function animate(...) { ... }` or
 * `const/let/var animate = (...) => { ... }` source slice from a standalone
 * user script for JS engines (such as Boa) whose `Function.prototype.toString()`
 * omits user function bodies.
 */
export function extractAnimateSourceFromScript(script: string): string | null {
  if (!script || script.length > 512 * 1024 || script.indexOf('animate') === -1) {
    return null;
  }
  const n = script.length;
  let i = 0;
  let braceDepth = 0;
  let found: string | null = null;

  // Use integer charCodeAt comparisons so interpreted VMs (Boa) allocate zero
  // single-character GC strings during scanning.
  const isIdentStartCode = (c: number) =>
    (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 36;
  const isIdentCharCode = (c: number) =>
    isIdentStartCode(c) || (c >= 48 && c <= 57);
  const isIdentChar = (c: string) => isIdentCharCode(c.charCodeAt(0));

  const skipWsAndComments = (pos: number): number => {
    let p = pos;
    while (p < n) {
      const ch = script.charCodeAt(p);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
        p++;
      } else if (ch === 47 && p + 1 < n) {
        const next = script.charCodeAt(p + 1);
        if (next === 47) {
          p += 2;
          // Avoid String.prototype.indexOf(needle, fromIndex) in loops: Boa 0.21's
          // JsStr::index_of does `.windows().skip(from_index)`, which is O(N) per call.
          while (p < n && script.charCodeAt(p) !== 10) p++;
        } else if (next === 42) {
          p += 2;
          while (p + 1 < n && !(script.charCodeAt(p) === 42 && script.charCodeAt(p + 1) === 47)) {
            p++;
          }
          p += 2;
        } else {
          break;
        }
      } else {
        break;
      }
    }
    return p;
  };

  const skipQuoted = (pos: number): number => {
    const q = script.charCodeAt(pos);
    let p = pos + 1;
    while (p < n) {
      const c = script.charCodeAt(p);
      if (c === 92) {
        p += 2;
        continue;
      }
      if (c === q) return p + 1;
      p++;
    }
    return n;
  };

  const scanBalancedBraces = (openIdx: number): number => {
    if (openIdx >= n || script.charCodeAt(openIdx) !== 123) return -1;
    let d = 0;
    let p = openIdx;
    while (p < n) {
      const ch = script.charCodeAt(p);
      if (ch === 39 || ch === 34 || ch === 96) {
        p = skipQuoted(p);
        continue;
      }
      if (ch === 47 && p + 1 < n) {
        const next = script.charCodeAt(p + 1);
        if (next === 47) {
          p += 2;
          while (p < n && script.charCodeAt(p) !== 10) p++;
          continue;
        }
        if (next === 42) {
          p += 2;
          while (p + 1 < n && !(script.charCodeAt(p) === 42 && script.charCodeAt(p + 1) === 47)) {
            p++;
          }
          p += 2;
          continue;
        }
      }
      if (ch === 123) d++;
      else if (ch === 125) {
        d--;
        if (d === 0) return p + 1;
      }
      p++;
    }
    return -1;
  };

  while (i < n) {
    const ch = script.charCodeAt(i);
    if (ch === 39 || ch === 34 || ch === 96) {
      i = skipQuoted(i);
      continue;
    }
    if (ch === 47 && i + 1 < n) {
      const next = script.charCodeAt(i + 1);
      if (next === 47) {
        i += 2;
        while (i < n && script.charCodeAt(i) !== 10) i++;
        continue;
      }
      if (next === 42) {
        i += 2;
        while (i + 1 < n && !(script.charCodeAt(i) === 42 && script.charCodeAt(i + 1) === 47)) {
          i++;
        }
        i += 2;
        continue;
      }
    }
    if (ch === 123) {
      braceDepth++;
      i++;
      continue;
    }
    if (ch === 125) {
      braceDepth = Math.max(0, braceDepth - 1);
      i++;
      continue;
    }
    if (braceDepth === 0 && isIdentStartCode(ch)) {
      const idStart = i;
      i++;
      while (i < n && isIdentCharCode(script.charCodeAt(i))) i++;
      const wLen = i - idStart;
      // Fast filter by length & first char before slicing a JS string:
      // 'function'(8), 'const'(5), 'let'(3), 'var'(3), 'animate'(7), 'globalThis'(10), 'window'(6).
      if (
        !(
          (wLen === 8 && ch === 102) ||
          (wLen === 5 && ch === 99) ||
          (wLen === 3 && (ch === 108 || ch === 118)) ||
          (wLen === 7 && ch === 97) ||
          (wLen === 10 && ch === 103) ||
          (wLen === 6 && ch === 119)
        )
      ) {
        continue;
      }
      const word = script.slice(idStart, i);

      if (word === 'function') {
        const namePos = skipWsAndComments(i);
        let p = namePos;
        while (p < n && isIdentChar(script[p]!)) p++;
        if (script.slice(namePos, p) === 'animate') {
          const parenPos = skipWsAndComments(p);
          if (parenPos < n && script[parenPos] === '(') {
            let q = parenPos + 1;
            let pd = 1;
            while (q < n && pd > 0) {
              if (script[q] === '(') pd++;
              else if (script[q] === ')') pd--;
              q++;
            }
            const bodyOpen = skipWsAndComments(q);
            const bodyEnd = scanBalancedBraces(bodyOpen);
            if (bodyEnd > bodyOpen) {
              if (found !== null) return null; // Ambiguous multiple animate definitions
              found = script.slice(idStart, bodyEnd);
              if (found.length > MAX_SOURCE_CHARS) return null;
              i = bodyEnd;
              continue;
            }
          }
        }
      } else if (word === 'const' || word === 'let' || word === 'var') {
        const namePos = skipWsAndComments(i);
        let p = namePos;
        while (p < n && isIdentChar(script[p]!)) p++;
        if (script.slice(namePos, p) === 'animate') {
          const eqPos = skipWsAndComments(p);
          if (eqPos < n && script[eqPos] === '=' && script[eqPos + 1] !== '=') {
            const rhsStart = skipWsAndComments(eqPos + 1);
            // Scan forward to opening `{` of arrow or function expression
            let q = rhsStart;
            let pd = 0;
            let bodyOpen = -1;
            while (q < n && q - rhsStart < 256) {
              const c = script[q]!;
              if (c === '(') pd++;
              else if (c === ')') pd = Math.max(0, pd - 1);
              else if (c === '{' && pd === 0) {
                bodyOpen = q;
                break;
              } else if (c === ';' && pd === 0) {
                break;
              }
              q++;
            }
            const bodyEnd = bodyOpen >= 0 ? scanBalancedBraces(bodyOpen) : -1;
            if (bodyEnd > bodyOpen) {
              if (found !== null) return null;
              found = script.slice(rhsStart, bodyEnd);
              if (found.length > MAX_SOURCE_CHARS) return null;
              i = bodyEnd;
              continue;
            }
            // Single-expression arrow: `const animate = t => expr;`
            if (bodyOpen < 0 && q < n && script[q] === ';') {
              const candidate = script.slice(rhsStart, q).trim();
              if (candidate.includes('=>') && candidate.length <= MAX_SOURCE_CHARS) {
                if (found !== null) return null;
                found = candidate;
                i = q + 1;
                continue;
              }
            }
          }
        }
      } else if (word === 'animate') {
        const after = skipWsAndComments(i);
        if (after < n && script[after] === '=' && script[after + 1] !== '=') {
          // Top-level reassignment `animate = ...` invalidates static capture.
          return null;
        }
      } else if (word === 'globalThis' || word === 'window') {
        const dot = skipWsAndComments(i);
        if (dot < n && script[dot] === '.') {
          const propStart = skipWsAndComments(dot + 1);
          let p = propStart;
          while (p < n && isIdentChar(script[p]!)) p++;
          if (script.slice(propStart, p) === 'animate') {
            const after = skipWsAndComments(p);
            if (after < n && script[after] === '=' && script[after + 1] !== '=') {
              return null;
            }
          }
        }
      }
      continue;
    }
    i++;
  }
  return found;
}

export const compileAnimateToOnTick = Object.freeze(function compileAnimateToOnTick(
  ctx: CompileAnimateToOnTickContext,
): CompileAnimateToOnTickResult | null {
  if (typeof ctx.animateFn !== 'function') return null;
  let src = '';
  try {
    src = origFnToString.call(ctx.animateFn).trim();
  } catch {
    src = '';
  }
  if ((!src || src.includes('[native code]')) && typeof ctx.fallbackSource === 'string') {
    src = ctx.fallbackSource.trim();
  }
  if (!src || src.includes('[native code]') || src.length > MAX_SOURCE_CHARS) {
    return null;
  }

  const toks = tokenize(src);
  if (!toks) return null;
  const parsed = new Parser(toks).parseFunction();
  if (!parsed || parsed.params.length === 0 || parsed.body.length === 0) {
    return null;
  }
  // rAF / setAnimationLoop callbacks receive only a millisecond timestamp (plus
  // an XRFrame/undefined), never a numeric delta: a 2nd parameter is not a
  // time value we can lower exactly (INTERACT-16).
  if (ctx.isMs && parsed.params.length > 1) return null;

  // Build unambiguous lookup tables for nodes, materials, and explicit bindings.
  // Names are matched exactly (case-sensitive, like Three.js); any binding made
  // by name is later verified by a dynamic write-set probe (INTERACT-1/12).
  const nodeObjToIdx = new Map<unknown, number>();
  const nodeNameExact = new Map<string, number | -1>();
  for (let i = 0; i < ctx.nodeObjects.length; i++) {
    nodeObjToIdx.set(ctx.nodeObjects[i], i);
    const rawName =
      typeof ctx.nodeObjects[i]?.name === 'string' && ctx.nodeObjects[i].name
        ? ctx.nodeObjects[i].name
        : typeof ctx.gltfNodes[i]?.name === 'string'
          ? ctx.gltfNodes[i].name
          : '';
    if (!rawName) continue;
    nodeNameExact.set(rawName, nodeNameExact.has(rawName) ? -1 : i);
  }

  const matObjToIdx = new Map<unknown, number>();
  const matNameExact = new Map<string, number | -1>();
  for (let i = 0; i < ctx.materialObjects.length; i++) {
    matObjToIdx.set(ctx.materialObjects[i], i);
    const rawName =
      typeof ctx.materialObjects[i]?.name === 'string' && ctx.materialObjects[i].name
        ? ctx.materialObjects[i].name
        : typeof ctx.gltfMaterials[i]?.name === 'string'
          ? ctx.gltfMaterials[i].name
          : '';
    if (!rawName) continue;
    matNameExact.set(rawName, matNameExact.has(rawName) ? -1 : i);
  }

  const resolveUniqueNodeByName = (name: string): number => {
    const ex = nodeNameExact.get(name);
    return typeof ex === 'number' && ex >= 0 ? ex : -1;
  };

  const resolveUniqueMatByName = (name: string): number => {
    const ex = matNameExact.get(name);
    return typeof ex === 'number' && ex >= 0 ? ex : -1;
  };

  /**
   * `scene.getObjectByName(name)` with exact Three.js semantics (case-sensitive,
   * depth-first, first match wins). Returns -1 when unresolvable/not exported.
   */
  const resolveGetObjectByName = (name: string): number => {
    const sc = ctx.scene;
    if (sc && typeof sc.getObjectByName === 'function') {
      let obj: unknown;
      try {
        obj = sc.getObjectByName(name);
      } catch {
        return -1;
      }
      const idx = obj ? nodeObjToIdx.get(obj) : undefined;
      return idx === undefined ? -1 : idx;
    }
    return resolveUniqueNodeByName(name);
  };

  /** Targets whose binding was inferred (by name) rather than given by object identity. */
  const inferredNodes = new Set<number>();
  const inferredMats = new Set<number>();
  const noteTarget = (b: RefBinding): void => {
    if (!b.inferred) return;
    if (b.kind === 'node') inferredNodes.add(b.index);
    else if (b.kind === 'material') inferredMats.add(b.index);
  };

  const refBindings = new Map<string, RefBinding>();
  const constBindings = new Map<string, number>();
  // The free identifier `scene` is assumed to be the exported scene (by name).
  refBindings.set('scene', {kind: 'scene', inferred: true});

  const rawAnimBindings = ctx.scene?.userData?.animBindings;
  if (rawAnimBindings && typeof rawAnimBindings === 'object' && !Array.isArray(rawAnimBindings)) {
    for (const [k, v] of Object.entries(rawAnimBindings)) {
      if (isInvalidBindingName(k)) continue;
      if (typeof v === 'number' && Number.isFinite(v)) {
        constBindings.set(k, v);
      } else if (v === ctx.scene) {
        refBindings.set(k, {kind: 'scene'});
      } else if (nodeObjToIdx.has(v)) {
        refBindings.set(k, {kind: 'node', index: nodeObjToIdx.get(v)!});
      } else if (matObjToIdx.has(v)) {
        refBindings.set(k, {kind: 'material', index: matObjToIdx.get(v)!});
      }
    }
  }

  const gb = new GraphBuilder();
  const elapsedRaw: GraphVal = {
    kind: 'node',
    node: gb.onTickNode,
    socket: 'timeSinceStart',
    valType: 'float',
  };
  const dtRaw: GraphVal = {
    kind: 'node',
    node: gb.onTickNode,
    socket: 'timeSinceLastTick',
    valType: 'float',
  };
  const elapsedVal = ctx.isMs ? gb.emitBinary('math/mul', elapsedRaw, gb.numConst(1000)) : elapsedRaw;

  // Elapsed time and tick delta are non-negative and bounded by the horizon.
  gb.setRange(elapsedRaw.node, elapsedRaw.socket, [0, TIME_HORIZON_S]);
  gb.setRange(dtRaw.node, dtRaw.socket, [0, TIME_HORIZON_S]);
  if (elapsedVal.kind === 'node' && elapsedVal !== elapsedRaw) {
    gb.setRange(elapsedVal.node, elapsedVal.socket, [0, TIME_HORIZON_S * 1000]);
  }
  const locals = new Map<string, LocalVar>();
  if (parsed.params.length === 1) {
    const p0 = parsed.params[0]!;
    locals.set(p0, {
      constFlag: true,
      val: ctx.isMs ? elapsedVal : ctx.takesDt ? dtRaw : elapsedVal,
    });
  } else {
    const p0 = parsed.params[0]!;
    const p1 = parsed.params[1]!;
    const p0IsDt = !ctx.isMs && ctx.takesDt;
    locals.set(p0, {constFlag: true, val: p0IsDt ? dtRaw : elapsedVal});
    locals.set(p1, {constFlag: true, val: p0IsDt ? elapsedVal : dtRaw});
  }

  // Persistent state variables allocated on demand (rotation Euler axes,
  // read-before-write components, visibility toggles, and one-sided `if` targets).
  const stateSlots = new Map<string, StateSlot>();
  const ensureStateSlot = (
    key: string,
    initial: number | boolean,
    valType: 'float' | 'bool' = 'float',
  ): StateSlot => {
    let slot = stateSlots.get(key);
    if (!slot) {
      const varIdx = gb.addVar(`c8b_${key}`, valType, initial);
      const getIdx = gb.addNode('variable/get', {
        configuration: {variable: varIdx},
      });
      slot = {
        key,
        varIdx,
        valType,
        initial,
        readNode: {kind: 'node', node: getIdx, socket: 'value', valType},
      };
      stateSlots.set(key, slot);
    }
    return slot;
  };

  // Current SSA values of mutated / read target channels during this tick.
  // Keys:
  //   `pos:{ni}:{x|y|z}`, `rot:{ni}:{x|y|z}`, `scl:{ni}:{x|y|z}`, `vis:{ni}`,
  //   `emInt:{mi}`, `opac:{mi}`
  const targetValues = new Map<string, GraphVal>();
  const writtenKeys = new Set<string>();
  const stateReadKeys = new Set<string>();

  const getNodeInitPos = (ni: number, axis: Axis): number => {
    const obj = ctx.nodeObjects[ni];
    return isFiniteNum(obj?.position?.[axis], 0);
  };
  const getNodeInitRot = (ni: number, axis: Axis): number | null => {
    const obj = ctx.nodeObjects[ni];
    const order = obj?.rotation?.order;
    if (typeof order === 'string' && order !== 'XYZ') return null;
    return isFiniteNum(obj?.rotation?.[axis], 0);
  };
  const getNodeInitScale = (ni: number, axis: Axis): number => {
    const obj = ctx.nodeObjects[ni];
    return isFiniteNum(obj?.scale?.[axis], 1);
  };
  const getNodeInitVis = (ni: number): boolean => {
    const obj = ctx.nodeObjects[ni];
    return obj?.visible !== false;
  };
  const getMatInitEmissiveIntensity = (mi: number): number => {
    const obj = ctx.materialObjects[mi];
    return Math.max(0, isFiniteNum(obj?.emissiveIntensity, 1));
  };
  const getMatInitOpacity = (mi: number): number => {
    const obj = ctx.materialObjects[mi];
    return Math.max(0, Math.min(1, isFiniteNum(obj?.opacity, 1)));
  };

  const resolveRefExpr = (
    expr: Expr,
    curLocals: Map<string, LocalVar>,
    localRefs: Map<string, RefBinding>,
  ): RefBinding | null => {
    if (expr.type === 'id') {
      if (curLocals.has(expr.name)) return null;
      const bound = localRefs.get(expr.name) ?? refBindings.get(expr.name);
      if (bound) return bound;
      const ni = resolveUniqueNodeByName(expr.name);
      if (ni >= 0) return {kind: 'node', index: ni, inferred: true};
      const mi = resolveUniqueMatByName(expr.name);
      if (mi >= 0) return {kind: 'material', index: mi, inferred: true};
      return null;
    }
    if (expr.type === 'member' && expr.prop === 'material') {
      const parent = resolveRefExpr(expr.object, curLocals, localRefs);
      if (!parent || parent.kind !== 'node') return null;
      const obj = ctx.nodeObjects[parent.index];
      const mat = obj?.material;
      if (!mat || Array.isArray(mat)) return null;
      const mi = matObjToIdx.get(mat);
      if (mi === undefined) return null;
      return parent.inferred
        ? {kind: 'material', index: mi, inferred: true}
        : {kind: 'material', index: mi};
    }
    return null;
  };

  type TargetRef =
    | {kind: 'pos'; ni: number; axis: Axis; key: string}
    | {kind: 'rot'; ni: number; axis: Axis; key: string}
    | {kind: 'scl'; ni: number; axis: Axis; key: string}
    | {kind: 'vis'; ni: number; key: string}
    | {kind: 'emInt'; mi: number; key: string}
    | {kind: 'opac'; mi: number; key: string};

  const resolveTargetRef = (
    expr: Expr,
    curLocals: Map<string, LocalVar>,
    localRefs: Map<string, RefBinding>,
  ): TargetRef | null => {
    if (expr.type !== 'member') return null;
    if (expr.prop === 'x' || expr.prop === 'y' || expr.prop === 'z') {
      if (expr.object.type !== 'member') return null;
      const vecProp = expr.object.prop;
      if (vecProp !== 'position' && vecProp !== 'rotation' && vecProp !== 'scale') {
        return null;
      }
      const nodeRef = resolveRefExpr(expr.object.object, curLocals, localRefs);
      if (!nodeRef || nodeRef.kind !== 'node') return null;
      noteTarget(nodeRef);
      if (vecProp === 'rotation') {
        if (getNodeInitRot(nodeRef.index, expr.prop) === null) return null;
        return {
          kind: 'rot',
          ni: nodeRef.index,
          axis: expr.prop,
          key: `rot_${nodeRef.index}_${expr.prop}`,
        };
      }
      const k = vecProp === 'position' ? 'pos' : 'scl';
      return {
        kind: k,
        ni: nodeRef.index,
        axis: expr.prop,
        key: `${k}_${nodeRef.index}_${expr.prop}`,
      };
    }
    if (expr.prop === 'visible') {
      const nodeRef = resolveRefExpr(expr.object, curLocals, localRefs);
      if (!nodeRef || nodeRef.kind !== 'node') return null;
      noteTarget(nodeRef);
      return {kind: 'vis', ni: nodeRef.index, key: `vis_${nodeRef.index}`};
    }
    if (expr.prop === 'emissiveIntensity' || expr.prop === 'opacity') {
      const matRef = resolveRefExpr(expr.object, curLocals, localRefs);
      if (!matRef || matRef.kind !== 'material') return null;
      noteTarget(matRef);
      const k = expr.prop === 'emissiveIntensity' ? 'emInt' : 'opac';
      return {kind: k, mi: matRef.index, key: `${k}_${matRef.index}`};
    }
    return null;
  };

  const readTargetRef = (
    tr: TargetRef,
    curTargets: Map<string, GraphVal>,
  ): GraphVal | null => {
    const existing = curTargets.get(tr.key);
    if (existing) return existing;
    if (tr.kind === 'vis') {
      stateReadKeys.add(tr.key);
      const slot = ensureStateSlot(tr.key, getNodeInitVis(tr.ni), 'bool');
      curTargets.set(tr.key, slot.readNode);
      return slot.readNode;
    }
    let init = 0;
    if (tr.kind === 'pos') init = getNodeInitPos(tr.ni, tr.axis);
    else if (tr.kind === 'rot') {
      const r = getNodeInitRot(tr.ni, tr.axis);
      if (r === null) return null;
      init = r;
    } else if (tr.kind === 'scl') init = getNodeInitScale(tr.ni, tr.axis);
    else if (tr.kind === 'emInt') init = getMatInitEmissiveIntensity(tr.mi);
    else if (tr.kind === 'opac') init = getMatInitOpacity(tr.mi);
    stateReadKeys.add(tr.key);
    const slot = ensureStateSlot(tr.key, init, 'float');
    curTargets.set(tr.key, slot.readNode);
    return slot.readNode;
  };

  const evalExpr = (
    expr: Expr,
    curLocals: Map<string, LocalVar>,
    curTargets: Map<string, GraphVal>,
    curRefs: Map<string, RefBinding>,
  ): GraphVal | null => {
    if (gb.overflowed) return null;
    switch (expr.type) {
      case 'num':
        return gb.numConst(expr.value);
      case 'bool':
        return gb.boolConst(expr.value);
      case 'str':
        return null;
      case 'id': {
        const loc = curLocals.get(expr.name);
        if (loc) return loc.val;
        const c = constBindings.get(expr.name);
        if (c !== undefined) return gb.numConst(c);
        return null;
      }
      case 'member': {
        if (expr.object.type === 'id' && expr.object.name === 'Math') {
          if (expr.prop === 'PI') return gb.numConst(Math.PI);
          if (expr.prop === 'E') return gb.numConst(Math.E);
          return null;
        }
        const tr = resolveTargetRef(expr, curLocals, curRefs);
        if (tr) return readTargetRef(tr, curTargets);
        return null;
      }
      case 'unary': {
        const a = evalExpr(expr.arg, curLocals, curTargets, curRefs);
        if (!a) return null;
        if (expr.op === '+') return getValType(a) === 'float' ? a : null;
        if (expr.op === '-') {
          return getValType(a) === 'float' ? gb.emitUnary('math/neg', a, 'float') : null;
        }
        if (expr.op === '!') {
          return getValType(a) === 'bool' ? gb.emitUnary('math/not', a, 'bool') : null;
        }
        return null;
      }
      case 'binary': {
        const l = evalExpr(expr.left, curLocals, curTargets, curRefs);
        const r = evalExpr(expr.right, curLocals, curTargets, curRefs);
        if (!l || !r) return null;
        const lt = getValType(l);
        const rt = getValType(r);
        switch (expr.op) {
          case '+':
            return lt === 'float' && rt === 'float'
              ? gb.emitBinary('math/add', l, r, 'float')
              : null;
          case '-':
            return lt === 'float' && rt === 'float'
              ? gb.emitBinary('math/sub', l, r, 'float')
              : null;
          case '*':
            return lt === 'float' && rt === 'float'
              ? gb.emitBinary('math/mul', l, r, 'float')
              : null;
          case '/':
            return lt === 'float' && rt === 'float'
              ? gb.emitBinary('math/div', l, r, 'float')
              : null;
          case '%':
            return lt === 'float' && rt === 'float'
              ? gb.emitBinary('math/rem', l, r, 'float')
              : null;
          case '<':
            return lt === 'float' && rt === 'float'
              ? gb.emitBinary('math/lt', l, r, 'bool')
              : null;
          case '<=':
            return lt === 'float' && rt === 'float'
              ? gb.emitBinary('math/le', l, r, 'bool')
              : null;
          case '>':
            return lt === 'float' && rt === 'float'
              ? gb.emitBinary('math/gt', l, r, 'bool')
              : null;
          case '>=':
            return lt === 'float' && rt === 'float'
              ? gb.emitBinary('math/ge', l, r, 'bool')
              : null;
          case '==':
          case '===':
            return lt === rt ? gb.emitBinary('math/eq', l, r, 'bool') : null;
          case '!=':
          case '!==':
            return lt === rt ? gb.emitBinary('math/ne', l, r, 'bool') : null;
          case '&&':
            return lt === 'bool' && rt === 'bool'
              ? gb.emitBinary('math/and', l, r, 'bool')
              : null;
          case '||':
            return lt === 'bool' && rt === 'bool'
              ? gb.emitBinary('math/or', l, r, 'bool')
              : null;
          default:
            return null;
        }
      }
      case 'ternary': {
        const cond = evalExpr(expr.test, curLocals, curTargets, curRefs);
        const a = evalExpr(expr.consequent, curLocals, curTargets, curRefs);
        const b = evalExpr(expr.alternate, curLocals, curTargets, curRefs);
        if (!cond || !a || !b) return null;
        if (getValType(cond) !== 'bool' || getValType(a) !== getValType(b)) return null;
        return gb.emitSelect(cond, a, b);
      }
      case 'call': {
        if (
          expr.callee.type !== 'member' ||
          expr.callee.object.type !== 'id' ||
          expr.callee.object.name !== 'Math'
        ) {
          return null;
        }
        const fn = expr.callee.prop;
        const evalArgs: GraphVal[] = [];
        for (const a of expr.args) {
          const ev = evalExpr(a, curLocals, curTargets, curRefs);
          if (!ev || getValType(ev) !== 'float') return null;
          evalArgs.push(ev);
        }
        if (
          (fn === 'sin' ||
            fn === 'cos' ||
            fn === 'tan' ||
            fn === 'abs' ||
            fn === 'floor' ||
            fn === 'ceil' ||
            fn === 'sqrt') &&
          evalArgs.length === 1
        ) {
          return gb.emitUnary(`math/${fn}`, evalArgs[0]!, 'float');
        }
        if (fn === 'pow' && evalArgs.length === 2) {
          return gb.emitBinary('math/pow', evalArgs[0]!, evalArgs[1]!, 'float');
        }
        if ((fn === 'min' || fn === 'max') && evalArgs.length >= 2) {
          let acc = evalArgs[0]!;
          for (let i = 1; i < evalArgs.length; i++) {
            acc = gb.emitBinary(`math/${fn}`, acc, evalArgs[i]!, 'float');
          }
          return acc;
        }
        return null;
      }
      default:
        return null;
    }
  };

  const applyCompound = (
    op: '=' | '+=' | '-=' | '*=' | '/=',
    prev: GraphVal,
    rhs: GraphVal,
  ): GraphVal => {
    if (op === '=') return rhs;
    if (op === '+=') return gb.emitBinary('math/add', prev, rhs, 'float');
    if (op === '-=') return gb.emitBinary('math/sub', prev, rhs, 'float');
    if (op === '*=') return gb.emitBinary('math/mul', prev, rhs, 'float');
    return gb.emitBinary('math/div', prev, rhs, 'float');
  };

  const execStmts = (
    stmts: Stmt[],
    curLocals: Map<string, LocalVar>,
    curTargets: Map<string, GraphVal>,
    curRefs: Map<string, RefBinding>,
    allowTrailingReturn: boolean,
  ): boolean => {
    for (let si = 0; si < stmts.length; si++) {
      if (gb.overflowed) return false;
      const st = stmts[si]!;
      if (st.type === 'return') {
        if (!allowTrailingReturn || si !== stmts.length - 1) return false;
        return true;
      }
      if (st.type === 'block') {
        const innerLocals = new Map(curLocals);
        const innerRefs = new Map(curRefs);
        if (!execStmts(st.body, innerLocals, curTargets, innerRefs, false)) return false;
        // Propagate mutations to outer `let` locals
        for (const [k, v] of curLocals.entries()) {
          if (!v.constFlag && innerLocals.has(k)) {
            curLocals.set(k, innerLocals.get(k)!);
          }
        }
        continue;
      }
      if (st.type === 'varDecl') {
        // Reject shadowing outer locals or refs to keep lexical scoping 100% sound.
        if (curLocals.has(st.name) || curRefs.has(st.name)) return false;
        // Check for object/material reference binding:
        // `const w = scene.getObjectByName('Wheel')` or `const m = w.material`
        if (
          st.init.type === 'call' &&
          st.init.callee.type === 'member' &&
          st.init.callee.prop === 'getObjectByName' &&
          st.init.args.length === 1 &&
          st.init.args[0]!.type === 'str'
        ) {
          const objRef = resolveRefExpr(st.init.callee.object, curLocals, curRefs);
          if (!objRef || objRef.kind !== 'scene') return false;
          const ni = resolveGetObjectByName(st.init.args[0]!.value);
          if (ni < 0) return false;
          curRefs.set(
            st.name,
            objRef.inferred
              ? {kind: 'node', index: ni, inferred: true}
              : {kind: 'node', index: ni},
          );
          continue;
        }
        const maybeRef = resolveRefExpr(st.init, curLocals, curRefs);
        if (maybeRef && st.init.type === 'member' && st.init.prop === 'material') {
          curRefs.set(st.name, maybeRef);
          continue;
        }
        const ev = evalExpr(st.init, curLocals, curTargets, curRefs);
        if (!ev) return false;
        curLocals.set(st.name, {constFlag: st.kind === 'const', val: ev});
        continue;
      }
      if (st.type === 'assign') {
        // Local scalar/boolean variable assignment
        if (st.target.type === 'id') {
          const existing = curLocals.get(st.target.name);
          if (!existing || existing.constFlag) return false;
          const rhs = evalExpr(st.value, curLocals, curTargets, curRefs);
          if (!rhs) return false;
          if (st.op !== '=' && (getValType(existing.val) !== 'float' || getValType(rhs) !== 'float')) {
            return false;
          }
          if (st.op === '=' && getValType(existing.val) !== getValType(rhs)) {
            return false;
          }
          curLocals.set(st.target.name, {
            constFlag: false,
            val: applyCompound(st.op, existing.val, rhs),
          });
          continue;
        }
        // Scene target property assignment
        const tr = resolveTargetRef(st.target, curLocals, curRefs);
        if (!tr) return false;
        if (tr.kind === 'vis' && st.op !== '=') return false;
        const rhs = evalExpr(st.value, curLocals, curTargets, curRefs);
        if (!rhs) return false;
        const expectedType = tr.kind === 'vis' ? 'bool' : 'float';
        if (getValType(rhs) !== expectedType) return false;
        let nextVal: GraphVal;
        if (st.op === '=') {
          nextVal = rhs;
        } else {
          const prev = readTargetRef(tr, curTargets);
          if (!prev) return false;
          nextVal = applyCompound(st.op, prev, rhs);
        }
        curTargets.set(tr.key, nextVal);
        writtenKeys.add(tr.key);
        continue;
      }
      if (st.type === 'callStmt') {
        // Support `.position.set(x,y,z)`, `.rotation.set(x,y,z)`, `.scale.set(x,y,z)`, `.scale.setScalar(s)`
        if (
          st.callee.type !== 'member' ||
          st.callee.object.type !== 'member'
        ) {
          return false;
        }
        const method = st.callee.prop;
        const vecProp = st.callee.object.prop;
        const nodeRef = resolveRefExpr(st.callee.object.object, curLocals, curRefs);
        if (!nodeRef || nodeRef.kind !== 'node') return false;
        noteTarget(nodeRef);
        if (method === 'setScalar' && vecProp === 'scale' && st.args.length === 1) {
          const sv = evalExpr(st.args[0]!, curLocals, curTargets, curRefs);
          if (!sv || getValType(sv) !== 'float') return false;
          for (const ax of AXES) {
            const key = `scl_${nodeRef.index}_${ax}`;
            curTargets.set(key, sv);
            writtenKeys.add(key);
          }
          continue;
        }
        if (
          method === 'set' &&
          (vecProp === 'position' || vecProp === 'rotation' || vecProp === 'scale') &&
          st.args.length === 3
        ) {
          const vx = evalExpr(st.args[0]!, curLocals, curTargets, curRefs);
          const vy = evalExpr(st.args[1]!, curLocals, curTargets, curRefs);
          const vz = evalExpr(st.args[2]!, curLocals, curTargets, curRefs);
          if (
            !vx ||
            !vy ||
            !vz ||
            getValType(vx) !== 'float' ||
            getValType(vy) !== 'float' ||
            getValType(vz) !== 'float'
          ) {
            return false;
          }
          if (vecProp === 'rotation' && getNodeInitRot(nodeRef.index, 'x') === null) {
            return false;
          }
          const prefix = vecProp === 'position' ? 'pos' : vecProp === 'rotation' ? 'rot' : 'scl';
          const vals: [GraphVal, GraphVal, GraphVal] = [vx, vy, vz];
          for (let ai = 0; ai < 3; ai++) {
            const key = `${prefix}_${nodeRef.index}_${AXES[ai]!}`;
            curTargets.set(key, vals[ai]!);
            writtenKeys.add(key);
          }
          continue;
        }
        return false;
      }
      if (st.type === 'if') {
        const cond = evalExpr(st.test, curLocals, curTargets, curRefs);
        if (!cond || getValType(cond) !== 'bool') return false;
        const thenLocals = new Map(curLocals);
        const thenTargets = new Map(curTargets);
        const thenRefs = new Map(curRefs);
        if (!execStmts(st.consequent, thenLocals, thenTargets, thenRefs, false)) return false;

        const elseLocals = new Map(curLocals);
        const elseTargets = new Map(curTargets);
        const elseRefs = new Map(curRefs);
        if (st.alternate) {
          if (!execStmts(st.alternate, elseLocals, elseTargets, elseRefs, false)) return false;
        }

        // Merge any outer `let` locals modified in either branch
        for (const [k, orig] of curLocals.entries()) {
          if (orig.constFlag) continue;
          const tv = thenLocals.get(k)?.val ?? orig.val;
          const ev = elseLocals.get(k)?.val ?? orig.val;
          if (tv !== orig.val || ev !== orig.val) {
            if (getValType(tv) !== getValType(ev)) return false;
            curLocals.set(k, {constFlag: false, val: gb.emitSelect(cond, tv, ev)});
          }
        }
        // Merge any target properties modified in either branch.
        // If only one branch wrote a target not yet written this tick, allocate a
        // persistent state variable so the untouched branch retains the previous
        // tick's value instead of resetting to the t=0 constant.
        const branchKeys = new Set<string>([
          ...thenTargets.keys(),
          ...elseTargets.keys(),
        ]);
        for (const k of branchKeys) {
          const orig = curTargets.get(k);
          const tv = thenTargets.get(k);
          const ev = elseTargets.get(k);
          if (tv === orig && ev === orig) continue;
          let fallbackVal = orig;
          if (!fallbackVal) {
            if (tv && ev) {
              fallbackVal = tv; // unreachable fallback (both branches wrote k)
            } else {
              fallbackVal = ensurePersistentValueForKey(k) ?? undefined;
            }
          }
          if (!fallbackVal) return false;
          const tOut = tv ?? fallbackVal;
          const eOut = ev ?? fallbackVal;
          if (getValType(tOut) !== getValType(eOut)) return false;
          curTargets.set(k, gb.emitSelect(cond, tOut, eOut));
          writtenKeys.add(k);
        }
        continue;
      }
      return false;
    }
    return true;
  };

  const ensurePersistentValueForKey = (key: string): GraphVal | null => {
    const existingSlot = stateSlots.get(key);
    if (existingSlot) {
      stateReadKeys.add(key);
      return existingSlot.readNode;
    }
    const parts = key.split('_');
    const kind = parts[0];
    const idx = Number(parts[1]);
    if (!Number.isInteger(idx) || idx < 0) return null;
    if (kind === 'vis') {
      stateReadKeys.add(key);
      return ensureStateSlot(key, getNodeInitVis(idx), 'bool').readNode;
    }
    const ax = parts[2] as Axis | undefined;
    let init: number | null = null;
    if (kind === 'pos' && ax) init = getNodeInitPos(idx, ax);
    else if (kind === 'rot' && ax) init = getNodeInitRot(idx, ax);
    else if (kind === 'scl' && ax) init = getNodeInitScale(idx, ax);
    else if (kind === 'emInt') init = getMatInitEmissiveIntensity(idx);
    else if (kind === 'opac') init = getMatInitOpacity(idx);
    if (init === null) return null;
    stateReadKeys.add(key);
    return ensureStateSlot(key, init, 'float').readNode;
  };

  if (!execStmts(parsed.body, locals, targetValues, new Map(), true)) {
    return null;
  }
  if (writtenKeys.size === 0 || gb.overflowed || gb.unsafe) return null;

  // INTERACT-18: target channels that are read but never written must observe
  // live values (another graph or clip may drive them), not a frozen
  // compile-time snapshot. Translation/scale/visibility read via `pointer/get`;
  // Euler rotation / material reads have no exact pointer form -> bake.
  const liveReads: Array<{getIdx: number; key: string}> = [];
  const extraVisNodes = new Set<number>();
  for (const key of stateReadKeys) {
    if (writtenKeys.has(key)) continue;
    const kind = key.split('_')[0];
    if (kind !== 'pos' && kind !== 'scl' && kind !== 'vis') return null;
    const slot = stateSlots.get(key);
    if (!slot || slot.readNode.kind !== 'node') return null;
    liveReads.push({getIdx: slot.readNode.node, key});
  }
  // Opacity on a non-transparent Three.js material has no visible effect: keep
  // the JS state (for reads) but never emit an alpha write / force BLEND.
  const isTransparentMat = (mi: number): boolean =>
    ctx.materialObjects[mi]?.transparent === true;

  // Group written keys by glTF pointer target
  const posNodes = new Set<number>();
  const rotNodes = new Set<number>();
  const sclNodes = new Set<number>();
  const visNodes = new Set<number>();
  const emIntMats = new Set<number>();
  const opacMats = new Set<number>();

  for (const key of writtenKeys) {
    const parts = key.split('_');
    const idx = Number(parts[1]);
    if (parts[0] === 'pos') posNodes.add(idx);
    else if (parts[0] === 'rot') rotNodes.add(idx);
    else if (parts[0] === 'scl') sclNodes.add(idx);
    else if (parts[0] === 'vis') visNodes.add(idx);
    else if (parts[0] === 'emInt') emIntMats.add(idx);
    else if (parts[0] === 'opac') opacMats.add(idx);
  }

  const flowActions: number[] = [];
  const extensionsUsed = new Set<string>();

  // 1. Emit `pointer/set` for all modified targets FIRST (while all state
  //    variables still hold their start-of-tick values!).
  for (const ni of posNodes) {
    const hasAll =
      writtenKeys.has(`pos_${ni}_x`) &&
      writtenKeys.has(`pos_${ni}_y`) &&
      writtenKeys.has(`pos_${ni}_z`);
    let ptrGetIdx = -1;
    let extractIdx = -1;
    const axisVal = (ax: Axis, sock: string): GraphVal => {
      const k = `pos_${ni}_${ax}`;
      if (targetValues.has(k)) return targetValues.get(k)!;
      if (!hasAll) {
        if (ptrGetIdx < 0) {
          ptrGetIdx = gb.addNode('pointer/get', {
            configuration: {pointer: `/nodes/${ni}/translation`},
          });
          extractIdx = gb.addNode('math/extract3', {
            values: {a: {node: ptrGetIdx, socket: 'value'}},
          });
        }
        return {kind: 'node', node: extractIdx, socket: sock, valType: 'float'};
      }
      return gb.numConst(getNodeInitPos(ni, ax));
    };
    const vx = axisVal('x', '0');
    const vy = axisVal('y', '1');
    const vz = axisVal('z', '2');
    const combIdx = gb.addNode('math/combine3', {
      values: {
        a: gb.valInput(vx),
        b: gb.valInput(vy),
        c: gb.valInput(vz),
      },
    });
    flowActions.push(
      gb.addNode('pointer/set', {
        configuration: {pointer: `/nodes/${ni}/translation`},
        values: {value: {node: combIdx, socket: 'value'}},
      }),
    );
  }

  for (const ni of rotNodes) {
    const rx0 = getNodeInitRot(ni, 'x');
    const ry0 = getNodeInitRot(ni, 'y');
    const rz0 = getNodeInitRot(ni, 'z');
    if (rx0 === null || ry0 === null || rz0 === null) return null;
    const rx = targetValues.get(`rot_${ni}_x`) ?? gb.numConst(rx0);
    const ry = targetValues.get(`rot_${ni}_y`) ?? gb.numConst(ry0);
    const rz = targetValues.get(`rot_${ni}_z`) ?? gb.numConst(rz0);

    const isZeroConst = (v: GraphVal): boolean =>
      v.kind === 'constNum' && Math.abs(v.value) <= 1e-9;

    const quats: GraphVal[] = [];
    if (!isZeroConst(rx)) quats.push(gb.emitQuatFromAxisAngle([1, 0, 0], rx));
    if (!isZeroConst(ry)) quats.push(gb.emitQuatFromAxisAngle([0, 1, 0], ry));
    if (!isZeroConst(rz)) quats.push(gb.emitQuatFromAxisAngle([0, 0, 1], rz));

    // Three.js Euler `'XYZ'` order: q = qx * qy * qz
    let finalQ: GraphVal | null = null;
    for (const q of quats) {
      finalQ = finalQ ? gb.emitQuatMul(finalQ, q) : q;
    }
    const qInput = finalQ ? gb.valInput(finalQ) : {value: [0, 0, 0, 1]};
    flowActions.push(
      gb.addNode('pointer/set', {
        configuration: {pointer: `/nodes/${ni}/rotation`},
        values: {value: qInput},
      }),
    );
  }

  for (const ni of sclNodes) {
    const hasAll =
      writtenKeys.has(`scl_${ni}_x`) &&
      writtenKeys.has(`scl_${ni}_y`) &&
      writtenKeys.has(`scl_${ni}_z`);
    let ptrGetIdx = -1;
    let extractIdx = -1;
    const axisVal = (ax: Axis, sock: string): GraphVal => {
      const k = `scl_${ni}_${ax}`;
      if (targetValues.has(k)) return targetValues.get(k)!;
      if (!hasAll) {
        if (ptrGetIdx < 0) {
          ptrGetIdx = gb.addNode('pointer/get', {
            configuration: {pointer: `/nodes/${ni}/scale`},
          });
          extractIdx = gb.addNode('math/extract3', {
            values: {a: {node: ptrGetIdx, socket: 'value'}},
          });
        }
        return {kind: 'node', node: extractIdx, socket: sock, valType: 'float'};
      }
      return gb.numConst(getNodeInitScale(ni, ax));
    };
    const vx = axisVal('x', '0');
    const vy = axisVal('y', '1');
    const vz = axisVal('z', '2');
    const combIdx = gb.addNode('math/combine3', {
      values: {
        a: gb.valInput(vx),
        b: gb.valInput(vy),
        c: gb.valInput(vz),
      },
    });
    flowActions.push(
      gb.addNode('pointer/set', {
        configuration: {pointer: `/nodes/${ni}/scale`},
        values: {value: {node: combIdx, socket: 'value'}},
      }),
    );
  }

  for (const ni of visNodes) {
    const v = targetValues.get(`vis_${ni}`)!;
    extensionsUsed.add('KHR_node_visibility');
    flowActions.push(
      gb.addNode('pointer/set', {
        configuration: {
          pointer: `/nodes/${ni}/extensions/KHR_node_visibility/visible`,
        },
        values: {value: gb.valInput(v)},
      }),
    );
  }

  for (const mi of emIntMats) {
    const v = targetValues.get(`emInt_${mi}`)!;
    const clamped = gb.emitBinary('math/max', v, gb.numConst(0), 'float');
    extensionsUsed.add('KHR_materials_emissive_strength');
    flowActions.push(
      gb.addNode('pointer/set', {
        configuration: {
          pointer: `/materials/${mi}/extensions/KHR_materials_emissive_strength/emissiveStrength`,
        },
        values: {value: gb.valInput(clamped)},
      }),
    );
  }

  for (const mi of opacMats) {
    if (!isTransparentMat(mi)) continue;
    const v = targetValues.get(`opac_${mi}`)!;
    const clamped = gb.addNode('math/clamp', {
      values: {
        a: gb.valInput(v),
        b: {value: 0},
        c: {value: 1},
      },
    });
    const ptrGetIdx = gb.addNode('pointer/get', {
      configuration: {
        pointer: `/materials/${mi}/pbrMetallicRoughness/baseColorFactor`,
      },
    });
    const extIdx = gb.addNode('math/extract4', {
      values: {a: {node: ptrGetIdx, socket: 'value'}},
    });
    const combIdx = gb.addNode('math/combine4', {
      values: {
        a: {node: extIdx, socket: '0'},
        b: {node: extIdx, socket: '1'},
        c: {node: extIdx, socket: '2'},
        d: {node: clamped, socket: 'value'},
      },
    });
    flowActions.push(
      gb.addNode('pointer/set', {
        configuration: {
          pointer: `/materials/${mi}/pbrMetallicRoughness/baseColorFactor`,
        },
        values: {value: {node: combIdx, socket: 'value'}},
      }),
    );
  }

  // 2. Commit updated persistent state variables atomically (two-phase via
  //    temp vars when >1 state var is updated so cross-variable reads never alias).
  const dirtySlots: Array<{slot: StateSlot; nextVal: GraphVal}> = [];
  for (const key of stateReadKeys) {
    if (!writtenKeys.has(key)) continue;
    const slot = stateSlots.get(key);
    const nextVal = targetValues.get(key);
    if (slot && nextVal) dirtySlots.push({slot, nextVal});
  }
  if (dirtySlots.length === 1) {
    const {slot, nextVal} = dirtySlots[0]!;
    flowActions.push(
      gb.addNode('variable/set', {
        configuration: {variable: slot.varIdx},
        values: {value: gb.valInput(nextVal)},
      }),
    );
  } else if (dirtySlots.length > 1) {
    const tmpVars: number[] = [];
    for (let i = 0; i < dirtySlots.length; i++) {
      const {slot, nextVal} = dirtySlots[i]!;
      const tmpIdx = gb.addVar(`c8b_tmp_${i}`, slot.valType, slot.initial);
      tmpVars.push(tmpIdx);
      flowActions.push(
        gb.addNode('variable/set', {
          configuration: {variable: tmpIdx},
          values: {value: gb.valInput(nextVal)},
        }),
      );
    }
    for (let i = 0; i < dirtySlots.length; i++) {
      const {slot} = dirtySlots[i]!;
      const getTmpIdx = gb.addNode('variable/get', {
        configuration: {variable: tmpVars[i]!},
      });
      flowActions.push(
        gb.addNode('variable/set', {
          configuration: {variable: slot.varIdx},
          values: {value: {node: getTmpIdx, socket: 'value'}},
        }),
      );
    }
  }

  if (flowActions.length === 0 || gb.overflowed || gb.unsafe) return null;
  if (hasGeometricStateGrowth(gb, dirtySlots)) return null;

  // Rewire read-only channels (INTERACT-18) to live `pointer/get` reads.
  for (const {getIdx, key} of liveReads) {
    const parts = key.split('_');
    const ni = Number(parts[1]);
    if (parts[0] === 'vis') {
      gb.nodes[getIdx] = {
        declaration: gb.ensureDecl('pointer/get'),
        configuration: {pointer: `/nodes/${ni}/extensions/KHR_node_visibility/visible`},
      };
      extensionsUsed.add('KHR_node_visibility');
      extraVisNodes.add(ni);
      continue;
    }
    const prop = parts[0] === 'pos' ? 'translation' : 'scale';
    const sock = parts[2] === 'x' ? '0' : parts[2] === 'y' ? '1' : '2';
    const ptrIdx = gb.addNode('pointer/get', {configuration: {pointer: `/nodes/${ni}/${prop}`}});
    gb.nodes[getIdx] = {
      declaration: gb.ensureDecl('math/extract3'),
      values: {a: {node: ptrIdx, socket: 'value'}},
    };
    for (const n of gb.nodes) {
      const vals = n?.values;
      if (!vals || typeof vals !== 'object') continue;
      for (const v of Object.values(vals) as Array<Record<string, unknown>>) {
        if (v && v['node'] === getIdx && v['socket'] === 'value') v['socket'] = sock;
      }
    }
  }
  if (gb.overflowed) return null;

  // INTERACT-2: bound the tree-expanded (non-memoized) evaluation cost and the
  // recursion depth of every value socket the tick pulls, so that all four
  // runtimes (Web/Android/iOS: no memo + 10k eval cap; Rust: depth 48) compute
  // the same exact result. Above these limits fall back to the bake.
  {
    const costMemo = new Map<number, number>();
    const depthMemo = new Map<number, number>();
    // tslint:disable-next-line:no-any
    const inputsOf = (n: any): number[] => {
      const out: number[] = [];
      const vals = n?.values;
      if (vals && typeof vals === 'object') {
        for (const v of Object.values(vals) as Array<Record<string, unknown>>) {
          if (v && typeof v['node'] === 'number') out.push(v['node'] as number);
        }
      }
      return out;
    };
    const visit = (idx: number, stack: Set<number>): void => {
      if (costMemo.has(idx)) return;
      if (stack.has(idx)) {
        costMemo.set(idx, Infinity);
        depthMemo.set(idx, Infinity);
        return;
      }
      const n = gb.nodes[idx];
      // Event/flow nodes expose cached outputs (1 eval, no recursion).
      const isLeaf = idx === gb.onTickNode;
      let cost = 1;
      let depth = 1;
      if (!isLeaf) {
        stack.add(idx);
        for (const c of inputsOf(n)) {
          visit(c, stack);
          cost += costMemo.get(c)!;
          depth = Math.max(depth, 1 + depthMemo.get(c)!);
        }
        stack.delete(idx);
      }
      costMemo.set(idx, Math.min(cost, 1e12));
      depthMemo.set(idx, depth);
    };
    let total = 0;
    let maxDepth = 0;
    for (const fa of flowActions) {
      for (const c of inputsOf(gb.nodes[fa])) {
        visit(c, new Set());
        total += costMemo.get(c)!;
        maxDepth = Math.max(maxDepth, depthMemo.get(c)!);
      }
    }
    if (!(total <= MAX_EXPANDED_EVALS) || !(maxDepth <= MAX_EVAL_DEPTH)) return null;
  }

  // INTERACT-1: verify every name-inferred binding (free identifiers matched to
  // node/material names, `scene`, `scene.getObjectByName`) against the real
  // closure by probing `animateFn` and diffing the scene. The observed write set
  // must be covered by the compiled write set, and every inferred target must be
  // observed changing; otherwise the closure refers to different objects.
  if (!probeAnimateWriteSet(ctx, writtenKeys, inferredNodes, inferredMats, gb, flowActions)) {
    return null;
  }

  // Wire sequential flow chain from `event/onTick` through all actions.
  gb.nodes[gb.onTickNode].flows = {
    out: {node: flowActions[0]!, socket: 'in'},
  };
  for (let i = 0; i < flowActions.length - 1; i++) {
    gb.nodes[flowActions[i]!].flows = {
      out: {node: flowActions[i + 1]!, socket: 'in'},
    };
  }

  return {
    interactivityExt: {
      graphs: [
        {
          declarations: gb.declarations,
          nodes: gb.nodes,
          ...(gb.variables.length > 0 ? {variables: gb.variables} : {}),
        },
      ],
      graph: 0,
    },
    extensionsUsed: [...extensionsUsed],
    visibilityNodeIndices: [...new Set([...visNodes, ...extraVisNodes])],
    emissiveStrengthMaterialIndices: [...emIntMats],
    opacityMaterialIndices: [...opacMats].filter(isTransparentMat),
    nodeCount: gb.nodes.length,
  };
});

/** Ops whose output stays within a linear bound of their inputs. */
const LINEAR_OPS = /^math\/(add|sub|neg|abs|min|max|floor|ceil|sqrt|select|combine\d|extract\d)$/;
/** Ops with a bounded (or boolean) output: growth cannot propagate through them. */
const BOUNDED_OPS = /^math\/(sin|cos|tan|rem|clamp|lt|le|gt|ge|eq|ne|and|or|not|quat)/;

/**
 * True when persistent state could grow geometrically (e.g. `s *= 1.01`,
 * `s = s * v`): a dependency cycle between state slots through a
 * multiplicative edge. Such state overflows to `±Infinity` after finite time,
 * where JS and the runtimes (which sanitize non-finite values) diverge
 * (COMPILER-R-2). Additive accumulators (`s += dt`) are fine.
 */
function hasGeometricStateGrowth(
  gb: GraphBuilder,
  slots: ReadonlyArray<{slot: StateSlot; nextVal: GraphVal}>,
): boolean {
  const readIdx = slots.map(({slot}) => (slot.readNode.kind === 'node' ? slot.readNode.node : -1));
  const memo = new Map<number, Map<number, boolean>>();
  // Slot reads reachable from `idx`, each flagged if reached through a multiplicative op.
  const deps = (idx: number): Map<number, boolean> => {
    let m = memo.get(idx);
    if (m) return m;
    m = new Map();
    memo.set(idx, m);
    const si = readIdx.indexOf(idx);
    if (si >= 0) return m.set(si, false);
    const n = gb.nodes[idx];
    const op = gb.declarations[n?.declaration]?.op ?? '';
    if (BOUNDED_OPS.test(op)) return m;
    const vals = n?.values ?? {};
    for (const k of Object.keys(vals)) {
      const v = vals[k];
      if (!v || typeof v.node !== 'number' || (op === 'math/select' && k === 'condition')) continue;
      let growth = !LINEAR_OPS.test(op);
      const other = op === 'math/mul' ? vals[k === 'a' ? 'b' : 'a'] : op === 'math/div' && k === 'a' ? vals['b'] : null;
      if (other && typeof other.value === 'number') {
        growth = op === 'math/mul' ? Math.abs(other.value) > 1 : Math.abs(other.value) < 1;
      }
      for (const [s, g] of deps(v.node)) m.set(s, m.get(s) || g || growth);
    }
    return m;
  };
  // edges[t] = slots feeding slot t's next value (flagged when multiplicative).
  const edges = slots.map(({nextVal}) =>
    nextVal.kind === 'node' ? deps(nextVal.node) : new Map<number, boolean>(),
  );
  const reaches = (from: number, to: number): boolean => {
    const seen = new Set<number>();
    const stack = [from];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === to) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      edges.forEach((e, t) => {
        if (e.has(cur)) stack.push(t);
      });
    }
    return false;
  };
  return edges.some((e, t) => [...e].some(([src, g]) => g && reaches(t, src)));
}

/**
 * Executes the emitted onTick flow chain headlessly with the Web runtime's
 * value semantics. `state` maps glTF pointers to values; `vars` holds graph
 * variables. Throws on any op outside the C8b emission set.
 */
function runOnTickGraph(
  gb: GraphBuilder,
  flowActions: readonly number[],
  state: Map<string, unknown>,
  vars: unknown[],
  elapsed: number,
  dt: number,
): void {
  type V = unknown;
  const bad = (): never => {
    throw new Error('c8b');
  };
  const num = (v: V): number => (typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : NaN);
  const arr = (v: V): number[] => {
    return Array.isArray(v) ? (v as number[]) : bad();
  };
  const evalNode = (idx: number, sock: string): V => {
    if (idx === gb.onTickNode) {
      return /elapsed|Start/i.test(sock) ? elapsed : dt;
    }
    const n = gb.nodes[idx];
    const op: string = gb.declarations[n?.declaration]?.op ?? '';
    const inp = (k: string): V => {
      const b = n.values?.[k];
      if (!b) bad();
      return typeof b.node === 'number' ? evalNode(b.node, b.socket ?? 'value') : b.value;
    };
    if (op === 'variable/get') return vars[n.configuration.variable];
    if (op === 'pointer/get') {
      if (!state.has(n.configuration.pointer)) bad();
      return state.get(n.configuration.pointer);
    }
    const m = op.slice(5);
    if (m.startsWith('extract')) return arr(inp('a'))[Number(sock)];
    if (m.startsWith('combine')) return ['a', 'b', 'c', 'd'].slice(0, Number(m[7])).map((k) => num(inp(k)));
    if (m === 'select') return inp('condition') ? inp('a') : inp('b');
    if (m === 'not') return !inp('a');
    if (m === 'clamp') return Math.min(Math.max(num(inp('a')), num(inp('b'))), num(inp('c')));
    if (m === 'quatFromAxisAngle') {
      const [x, y, z] = arr(inp(n.values?.axis ? 'axis' : 'a'));
      const l = Math.hypot(x!, y!, z!);
      const h = num(inp(n.values?.angle ? 'angle' : 'b')) * 0.5;
      const sn = Math.sin(h) / l;
      return [x! * sn, y! * sn, z! * sn, Math.cos(h)];
    }
    if (m === 'quatMul') {
      const [ax, ay, az, aw] = arr(inp('a')) as [number, number, number, number];
      const [bx, by, bz, bw] = arr(inp('b')) as [number, number, number, number];
      const q = [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
      ];
      const l = Math.hypot(...q);
      return q.map((c) => c / l);
    }
    const un: Record<string, (x: number) => number> = {
      neg: (x) => -x,
      abs: Math.abs,
      floor: Math.floor,
      ceil: Math.ceil,
      sqrt: (x) => Math.sqrt(Math.max(0, x)),
      sin: Math.sin,
      cos: Math.cos,
      tan: Math.tan,
    };
    if (un[m] && !n.values?.b) return un[m]!(num(inp('a')));
    const a = inp('a');
    const b = inp('b');
    const x = num(a);
    const y = num(b);
    switch (m) {
      case 'add': return x + y;
      case 'sub': return x - y;
      case 'mul': return x * y;
      case 'div': return Math.abs(y) < 1e-12 ? 0 : x / y;
      case 'rem': return Math.abs(y) < 1e-12 ? 0 : x % y;
      case 'min': return Math.min(x, y);
      case 'max': return Math.max(x, y);
      case 'pow': return Math.pow(x, y);
      case 'lt': return x < y;
      case 'le': return x <= y;
      case 'gt': return x > y;
      case 'ge': return x >= y;
      case 'eq': return a === b;
      case 'ne': return a !== b;
      case 'and': return Boolean(a) && Boolean(b);
      case 'or': return Boolean(a) || Boolean(b);
      default: return bad();
    }
  };
  for (const fa of flowActions) {
    const n = gb.nodes[fa];
    const op = gb.declarations[n.declaration]?.op;
    const b = n.values.value;
    const v = typeof b.node === 'number' ? evalNode(b.node, b.socket ?? 'value') : b.value;
    if (op === 'pointer/set') state.set(n.configuration.pointer, v);
    else if (op === 'variable/set') vars[n.configuration.variable] = v;
    else bad();
  }
}

const closeTo = (a: unknown, b: number): boolean =>
  typeof a === 'number' && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/** Deterministic probe times (seconds); irregular to avoid coincidental equality. */
const PROBE_TIMES = [0.7313, 1.9177, 3.4109, 7.7731, 13.0517];

function sameChannel(a: number | boolean, b: number | boolean): boolean {
  // tslint:disable-next-line:triple-equals
  return a === b || (typeof a === 'number' && typeof b === 'number' && a !== a && b !== b);
}

/**
 * Invokes `animateFn` at a few deterministic times on the live scene, diffs
 * node TRS/visibility and material opacity/emissiveIntensity against the
 * pre-probe state, restores everything, and checks the write set (INTERACT-1).
 * Compiled functions are restricted to `Math.*` calls and scene-target writes,
 * so the probe has no side effects beyond the restored channels.
 */
function probeAnimateWriteSet(
  ctx: CompileAnimateToOnTickContext,
  writtenKeys: ReadonlySet<string>,
  inferredNodes: ReadonlySet<number>,
  inferredMats: ReadonlySet<number>,
  gb: GraphBuilder,
  flowActions: readonly number[],
): boolean {
  const snap = (): Map<string, number | boolean> => {
    const m = new Map<string, number | boolean>();
    for (let i = 0; i < ctx.nodeObjects.length; i++) {
      const o = ctx.nodeObjects[i];
      if (!o || typeof o !== 'object') continue;
      for (const ax of AXES) {
        m.set(`pos_${i}_${ax}`, Number(o.position?.[ax]));
        m.set(`rot_${i}_${ax}`, Number(o.rotation?.[ax]));
        m.set(`scl_${i}_${ax}`, Number(o.scale?.[ax]));
      }
      m.set(`vis_${i}`, o.visible !== false);
    }
    for (let i = 0; i < ctx.materialObjects.length; i++) {
      const mo = ctx.materialObjects[i];
      if (!mo || typeof mo !== 'object') continue;
      m.set(`emInt_${i}`, Number(mo.emissiveIntensity));
      m.set(`opac_${i}`, Number(mo.opacity));
    }
    return m;
  };
  const before = snap();
  const changed = new Set<string>();
  let ok = true;
  // COMPILER-R-1: the emitted graph is run headlessly alongside `animateFn`
  // and must reproduce every written channel's value at every probe time
  // (catches swapped / mis-inferred bindings that touch the same write set).
  const ptrState = new Map<string, unknown>();
  const nodePtr = (i: number, p: string) => `/nodes/${i}/${p}`;
  const visPtr = (i: number) => nodePtr(i, 'extensions/KHR_node_visibility/visible');
  const emPtr = (i: number) => `/materials/${i}/extensions/KHR_materials_emissive_strength/emissiveStrength`;
  const bcfPtr = (i: number) => `/materials/${i}/pbrMetallicRoughness/baseColorFactor`;
  const quatOf = (o: {quaternion?: {x: number; y: number; z: number; w: number}}): number[] => {
    const q = o.quaternion;
    return q ? [q.x, q.y, q.z, q.w].map(Number) : [0, 0, 0, 1];
  };
  for (let i = 0; i < ctx.nodeObjects.length; i++) {
    const o = ctx.nodeObjects[i];
    if (!o || typeof o !== 'object') continue;
    const g = (p: string) => AXES.map((ax) => before.get(`${p}_${i}_${ax}`) as number);
    ptrState.set(nodePtr(i, 'translation'), g('pos'));
    ptrState.set(nodePtr(i, 'scale'), g('scl'));
    ptrState.set(nodePtr(i, 'rotation'), quatOf(o));
    ptrState.set(visPtr(i), before.get(`vis_${i}`));
  }
  for (let i = 0; i < ctx.materialObjects.length; i++) {
    const mo = ctx.materialObjects[i];
    if (!mo || typeof mo !== 'object') continue;
    ptrState.set(emPtr(i), before.get(`emInt_${i}`));
    ptrState.set(bcfPtr(i), [1, 1, 1, before.get(`opac_${i}`)]);
  }
  const graphVars = gb.variables.map((v) => v.value);
  const valueMismatch = (): boolean => {
    for (const k of writtenKeys) {
      const [kind, si, ax] = k.split('_');
      const i = Number(si);
      const axi = ax === 'x' ? 0 : ax === 'y' ? 1 : 2;
      const o = ctx.nodeObjects[i];
      const mo = ctx.materialObjects[i];
      if (kind === 'pos' || kind === 'scl') {
        const js = Number((kind === 'pos' ? o.position : o.scale)[ax!]);
        const gv = ptrState.get(nodePtr(i, kind === 'pos' ? 'translation' : 'scale')) as number[];
        if (!closeTo(gv?.[axi], js)) return true;
      } else if (kind === 'rot') {
        const q = quatOf(o);
        const gq = ptrState.get(nodePtr(i, 'rotation')) as number[];
        const dot = q.reduce((sum, c, j) => sum + c * Number(gq?.[j]), 0);
        if (!(Math.abs(dot) >= 1 - 1e-6)) return true;
      } else if (kind === 'vis') {
        if (Boolean(ptrState.get(visPtr(i))) !== (o.visible !== false)) return true;
      } else if (kind === 'emInt') {
        if (!closeTo(ptrState.get(emPtr(i)), Math.max(0, Number(mo.emissiveIntensity)))) return true;
      } else if (kind === 'opac' && mo?.transparent === true) {
        const gv = (ptrState.get(bcfPtr(i)) as number[])?.[3];
        if (!closeTo(gv, Math.min(1, Math.max(0, Number(mo.opacity))))) return true;
      }
    }
    return false;
  };
  try {
    let prevT = 0;
    for (const t of PROBE_TIMES) {
      const dt = t - prevT;
      prevT = t;
      if (ctx.isMs) {
        ctx.animateFn(t * 1000);
      } else {
        ctx.animateFn(ctx.takesDt ? dt : t, ctx.takesDt ? t : dt);
      }
      const cur = snap();
      for (const [k, v] of cur) {
        const b = before.get(k);
        if (b === undefined || !sameChannel(b, v)) changed.add(k);
      }
      runOnTickGraph(gb, flowActions, ptrState, graphVars, t, dt);
      if (valueMismatch()) ok = false;
    }
  } catch {
    ok = false;
  } finally {
    // Restore every channel that moved (grouped per object so Euler/quaternion
    // stay in sync through Three's own setters).
    const nodesToRestore = new Set<number>();
    const matsToRestore = new Set<number>();
    for (const k of changed) {
      const parts = k.split('_');
      const idx = Number(parts[1]);
      if (parts[0] === 'emInt' || parts[0] === 'opac') matsToRestore.add(idx);
      else nodesToRestore.add(idx);
    }
    for (const i of nodesToRestore) {
      const o = ctx.nodeObjects[i];
      try {
        const g = (p: string, ax: Axis) => before.get(`${p}_${i}_${ax}`) as number;
        if (typeof o.position?.set === 'function') o.position.set(g('pos', 'x'), g('pos', 'y'), g('pos', 'z'));
        if (typeof o.rotation?.set === 'function') {
          o.rotation.set(g('rot', 'x'), g('rot', 'y'), g('rot', 'z'), o.rotation.order);
        }
        if (typeof o.scale?.set === 'function') o.scale.set(g('scl', 'x'), g('scl', 'y'), g('scl', 'z'));
        const vis = before.get(`vis_${i}`) as boolean;
        if ((o.visible !== false) !== vis) o.visible = vis;
      } catch {
        ok = false;
      }
    }
    for (const i of matsToRestore) {
      const mo = ctx.materialObjects[i];
      try {
        const ei = before.get(`emInt_${i}`) as number;
        const op = before.get(`opac_${i}`) as number;
        if (!sameChannel(Number(mo.emissiveIntensity), ei)) mo.emissiveIntensity = ei;
        if (!sameChannel(Number(mo.opacity), op)) mo.opacity = op;
      } catch {
        ok = false;
      }
    }
  }
  if (!ok) return false;
  for (const k of changed) {
    if (!writtenKeys.has(k)) return false;
  }
  for (const ni of inferredNodes) {
    let seen = false;
    for (const k of changed) {
      const parts = k.split('_');
      if (parts[0] !== 'emInt' && parts[0] !== 'opac' && Number(parts[1]) === ni) {
        seen = true;
        break;
      }
    }
    if (!seen) return false;
  }
  for (const mi of inferredMats) {
    if (!changed.has(`emInt_${mi}`) && !changed.has(`opac_${mi}`)) return false;
  }
  return true;
}

const MAX_MERGED_GRAPH_NODES = 1024;
const MAX_MERGED_GRAPH_VARIABLES = 256;
const FORBIDDEN_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Merges an emitted `event/onTick` `KHR_interactivity` payload into an existing
 * `KHR_interactivity` extension (preserving all existing nodes, declarations,
 * variables, and events with remapped indices). Returns `null` if the combined
 * graph would exceed runtime security caps (`1024` nodes or `256` variables).
 */
export function mergeInteractivityGraphs(
  // tslint:disable-next-line:no-any
  existing: Record<string, any> | null | undefined,
  // tslint:disable-next-line:no-any
  addition: Record<string, any>,
  // tslint:disable-next-line:no-any
): Record<string, any> | null {
  if (!existing) return addition;
  const baseGraph = Array.isArray(existing.graphs)
    ? existing.graphs[existing.graph ?? 0]
    : existing;
  const addGraph = Array.isArray(addition.graphs)
    ? addition.graphs[addition.graph ?? 0]
    : addition;
  if (!baseGraph || !Array.isArray(baseGraph.nodes)) return addition;
  if (!addGraph || !Array.isArray(addGraph.nodes)) return existing;

  const baseVarCount = Array.isArray(baseGraph.variables) ? baseGraph.variables.length : 0;
  const addVarCount = Array.isArray(addGraph.variables) ? addGraph.variables.length : 0;
  if (
    baseGraph.nodes.length + addGraph.nodes.length > MAX_MERGED_GRAPH_NODES ||
    baseVarCount + addVarCount > MAX_MERGED_GRAPH_VARIABLES
  ) {
    return null;
  }

  const declarations: Array<{op: string}> = Array.isArray(baseGraph.declarations)
    ? [...baseGraph.declarations]
    : [];
  const declMap = new Map<string, number>();
  declarations.forEach((d, idx) => {
    if (d?.op && !declMap.has(d.op)) declMap.set(d.op, idx);
  });
  const ensureDecl = (op: string): number => {
    let idx = declMap.get(op);
    if (idx === undefined) {
      idx = declarations.length;
      declarations.push({op});
      declMap.set(op, idx);
    }
    return idx;
  };

  // tslint:disable-next-line:no-any
  const variables: any[] = Array.isArray(baseGraph.variables)
    ? [...baseGraph.variables]
    : [];
  const varOffset = variables.length;
  if (Array.isArray(addGraph.variables)) {
    variables.push(...addGraph.variables);
  }

  // tslint:disable-next-line:no-any
  const nodes: any[] = [...baseGraph.nodes];
  const nodeOffset = nodes.length;
  const addDecls = Array.isArray(addGraph.declarations) ? addGraph.declarations : [];

  for (const rn of addGraph.nodes) {
    if (!rn || typeof rn !== 'object') continue;
    const opStr =
      typeof rn.op === 'string'
        ? rn.op
        : typeof rn.declaration === 'number'
          ? addDecls[rn.declaration]?.op
          : '';
    // tslint:disable-next-line:no-any
    const nextNode: Record<string, any> = {
      ...rn,
      ...(opStr ? {declaration: ensureDecl(opStr)} : {}),
    };
    if (rn.flows && typeof rn.flows === 'object') {
      // tslint:disable-next-line:no-any
      const remappedFlows: Record<string, any> = {};
      for (const [k, f] of Object.entries(rn.flows)) {
        if (FORBIDDEN_MAP_KEYS.has(k)) continue;
        // tslint:disable-next-line:no-any
        const ft = f as any;
        remappedFlows[k] =
          ft && typeof ft.node === 'number'
            ? {...ft, node: ft.node + nodeOffset}
            : ft;
      }
      nextNode.flows = remappedFlows;
    }
    if (rn.values && typeof rn.values === 'object') {
      // tslint:disable-next-line:no-any
      const remappedValues: Record<string, any> = {};
      for (const [k, v] of Object.entries(rn.values)) {
        if (FORBIDDEN_MAP_KEYS.has(k)) continue;
        // tslint:disable-next-line:no-any
        const vt = v as any;
        remappedValues[k] =
          vt && typeof vt.node === 'number'
            ? {...vt, node: vt.node + nodeOffset}
            : vt;
      }
      nextNode.values = remappedValues;
    }
    if (varOffset > 0 && (opStr === 'variable/get' || opStr === 'variable/set')) {
      const rawVar = rn.configuration?.variable;
      if (typeof rawVar === 'number') {
        nextNode.configuration = {
          ...rn.configuration,
          variable: rawVar + varOffset,
        };
      } else if (
        rawVar?.value &&
        Array.isArray(rawVar.value) &&
        typeof rawVar.value[0] === 'number'
      ) {
        nextNode.configuration = {
          ...rn.configuration,
          variable: {
            ...rawVar,
            value: [rawVar.value[0] + varOffset],
          },
        };
      }
    }
    nodes.push(nextNode);
  }

  return {
    graphs: [
      {
        declarations,
        nodes,
        ...(variables.length > 0 ? {variables} : {}),
        ...(Array.isArray(baseGraph.events) && baseGraph.events.length > 0
          ? {events: baseGraph.events}
          : {}),
      },
    ],
    graph: 0,
  };
}

/** Registers the Phase C8b `animate -> event/onTick` compiler on the shared plugin registry. */
export function installAnimateToInteractivity(registry: SharedRegistry): void {
  if (!registry.compileAnimateToOnTick) {
    registry.compileAnimateToOnTick = compileAnimateToOnTick;
  }
  if (!registry.mergeInteractivityGraphs) {
    registry.mergeInteractivityGraphs = mergeInteractivityGraphs;
  }
}

// Self-register on the shared three-live plugin registry when this authoring
// module is imported so `three-live-viewer.min.js` remains 0 B unaffected.
installAnimateToInteractivity(getSharedRegistry());
