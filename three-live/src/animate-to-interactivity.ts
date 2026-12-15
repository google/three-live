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
  | {kind: 'scene'}
  | {kind: 'node'; index: number}
  | {kind: 'material'; index: number};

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

class GraphBuilder {
  readonly declarations: Array<{op: string}> = [];
  private readonly declMap = new Map<string, number>();
  // tslint:disable-next-line:no-any
  readonly nodes: any[] = [];
  // tslint:disable-next-line:no-any
  readonly variables: Array<{id: string; type: string; value: any}> = [];
  readonly onTickNode: number;
  overflowed = false;

  constructor() {
    this.onTickNode = this.addNode('event/onTick', {});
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
    return {kind: 'constNum', value: Number.isFinite(v) ? v : 0};
  }

  boolConst(v: boolean): GraphVal {
    return {kind: 'constBool', value: v};
  }

  emitUnary(op: string, a: GraphVal, outType: 'float' | 'bool' = 'float'): GraphVal {
    if (a.kind === 'constNum' && outType === 'float') {
      const x = a.value;
      if (op === 'math/neg') return this.numConst(-x);
      if (op === 'math/abs') return this.numConst(Math.abs(x));
      if (op === 'math/sin') return this.numConst(Math.sin(x));
      if (op === 'math/cos') return this.numConst(Math.cos(x));
      if (op === 'math/tan') return this.numConst(Math.tan(x));
      if (op === 'math/floor') return this.numConst(Math.floor(x));
      if (op === 'math/ceil') return this.numConst(Math.ceil(x));
      if (op === 'math/sqrt') return this.numConst(Math.sqrt(Math.max(0, x)));
    }
    if (a.kind === 'constBool' && op === 'math/not') {
      return this.boolConst(!a.value);
    }
    const idx = this.addNode(op, {values: {a: this.valInput(a)}});
    return {kind: 'node', node: idx, socket: 'value', valType: outType};
  }

  emitBinary(
    op: string,
    a: GraphVal,
    b: GraphVal,
    outType: 'float' | 'bool' = 'float',
  ): GraphVal {
    if (a.kind === 'constNum' && b.kind === 'constNum') {
      const x = a.value;
      const y = b.value;
      if (op === 'math/add') return this.numConst(x + y);
      if (op === 'math/sub') return this.numConst(x - y);
      if (op === 'math/mul') return this.numConst(x * y);
      if (op === 'math/div' && Math.abs(y) > 1e-12) return this.numConst(x / y);
      if (op === 'math/rem' && Math.abs(y) > 1e-12) return this.numConst(x % y);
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
    // Algebraic identities to keep graphs compact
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
  if (!script || script.length > 512 * 1024) return null;
  const n = script.length;
  let i = 0;
  let braceDepth = 0;
  let found: string | null = null;

  const isIdentStart = (c: string) =>
    (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$';
  const isIdentChar = (c: string) => isIdentStart(c) || (c >= '0' && c <= '9');

  const skipWsAndComments = (pos: number): number => {
    let p = pos;
    while (p < n) {
      const ch = script[p]!;
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        p++;
      } else if (ch === '/' && p + 1 < n && script[p + 1] === '/') {
        p += 2;
        while (p < n && script[p] !== '\n') p++;
      } else if (ch === '/' && p + 1 < n && script[p + 1] === '*') {
        p += 2;
        while (p + 1 < n && !(script[p] === '*' && script[p + 1] === '/')) p++;
        p += 2;
      } else {
        break;
      }
    }
    return p;
  };

  const skipQuoted = (pos: number): number => {
    const q = script[pos]!;
    let p = pos + 1;
    while (p < n) {
      const c = script[p]!;
      if (c === '\\') {
        p += 2;
        continue;
      }
      if (c === q) return p + 1;
      p++;
    }
    return n;
  };

  const scanBalancedBraces = (openIdx: number): number => {
    if (openIdx >= n || script[openIdx] !== '{') return -1;
    let d = 0;
    let p = openIdx;
    while (p < n) {
      const ch = script[p]!;
      if (ch === "'" || ch === '"' || ch === '`') {
        p = skipQuoted(p);
        continue;
      }
      if (ch === '/' && p + 1 < n && script[p + 1] === '/') {
        p += 2;
        while (p < n && script[p] !== '\n') p++;
        continue;
      }
      if (ch === '/' && p + 1 < n && script[p + 1] === '*') {
        p += 2;
        while (p + 1 < n && !(script[p] === '*' && script[p + 1] === '/')) p++;
        p += 2;
        continue;
      }
      if (ch === '{') d++;
      else if (ch === '}') {
        d--;
        if (d === 0) return p + 1;
      }
      p++;
    }
    return -1;
  };

  while (i < n) {
    const ch = script[i]!;
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipQuoted(i);
      continue;
    }
    if (ch === '/' && i + 1 < n && script[i + 1] === '/') {
      i += 2;
      while (i < n && script[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && i + 1 < n && script[i + 1] === '*') {
      i += 2;
      while (i + 1 < n && !(script[i] === '*' && script[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      i++;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      i++;
      continue;
    }
    if (braceDepth === 0 && isIdentStart(ch)) {
      const idStart = i;
      i++;
      while (i < n && isIdentChar(script[i]!)) i++;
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

  // Build unambiguous lookup tables for nodes, materials, and explicit bindings
  const nodeObjToIdx = new Map<unknown, number>();
  const nodeNameExact = new Map<string, number | -1>();
  const nodeNameLower = new Map<string, number | -1>();
  for (let i = 0; i < ctx.nodeObjects.length; i++) {
    nodeObjToIdx.set(ctx.nodeObjects[i], i);
    const rawName =
      typeof ctx.gltfNodes[i]?.name === 'string'
        ? ctx.gltfNodes[i].name
        : typeof ctx.nodeObjects[i]?.name === 'string'
          ? ctx.nodeObjects[i].name
          : '';
    if (!rawName) continue;
    nodeNameExact.set(rawName, nodeNameExact.has(rawName) ? -1 : i);
    const low = rawName.toLowerCase();
    nodeNameLower.set(low, nodeNameLower.has(low) ? -1 : i);
  }

  const matObjToIdx = new Map<unknown, number>();
  const matNameExact = new Map<string, number | -1>();
  const matNameLower = new Map<string, number | -1>();
  for (let i = 0; i < ctx.materialObjects.length; i++) {
    matObjToIdx.set(ctx.materialObjects[i], i);
    const rawName =
      typeof ctx.gltfMaterials[i]?.name === 'string'
        ? ctx.gltfMaterials[i].name
        : typeof ctx.materialObjects[i]?.name === 'string'
          ? ctx.materialObjects[i].name
          : '';
    if (!rawName) continue;
    matNameExact.set(rawName, matNameExact.has(rawName) ? -1 : i);
    const low = rawName.toLowerCase();
    matNameLower.set(low, matNameLower.has(low) ? -1 : i);
  }

  const resolveUniqueNodeByName = (name: string): number => {
    const ex = nodeNameExact.get(name);
    if (typeof ex === 'number' && ex >= 0) return ex;
    if (ex === -1) return -1;
    const lo = nodeNameLower.get(name.toLowerCase());
    return typeof lo === 'number' && lo >= 0 ? lo : -1;
  };

  const resolveUniqueMatByName = (name: string): number => {
    const ex = matNameExact.get(name);
    if (typeof ex === 'number' && ex >= 0) return ex;
    if (ex === -1) return -1;
    const lo = matNameLower.get(name.toLowerCase());
    return typeof lo === 'number' && lo >= 0 ? lo : -1;
  };

  const refBindings = new Map<string, RefBinding>();
  const constBindings = new Map<string, number>();
  refBindings.set('scene', {kind: 'scene'});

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
      if (ni >= 0) return {kind: 'node', index: ni};
      const mi = resolveUniqueMatByName(expr.name);
      if (mi >= 0) return {kind: 'material', index: mi};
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
      return {kind: 'material', index: mi};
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
      return {kind: 'vis', ni: nodeRef.index, key: `vis_${nodeRef.index}`};
    }
    if (expr.prop === 'emissiveIntensity' || expr.prop === 'opacity') {
      const matRef = resolveRefExpr(expr.object, curLocals, localRefs);
      if (!matRef || matRef.kind !== 'material') return null;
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
          const ni = resolveUniqueNodeByName(st.init.args[0]!.value);
          if (ni < 0) return false;
          curRefs.set(st.name, {kind: 'node', index: ni});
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
  if (writtenKeys.size === 0 || gb.overflowed) return null;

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

  if (flowActions.length === 0 || gb.overflowed) return null;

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
    visibilityNodeIndices: [...visNodes],
    emissiveStrengthMaterialIndices: [...emIntMats],
    opacityMaterialIndices: [...opacMats],
    nodeCount: gb.nodes.length,
  };
});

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
