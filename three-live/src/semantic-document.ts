/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase N4 Semantic Scene Document (store, typed node registry,
 * atomic transactions, bounded undo/redo, JSON call protocol, and full-rebuild
 * script/scene compiler).
 *
 * Guardrails: optional, per-document isolated, no solver, no editor UI, no new
 * code-execution path, and supports both built-in domain kits and third-party
 * parametric constructors registered via `registerType()`.
 */

import {getSharedRegistry} from './plugin';

export type SemanticFieldKind =
  | 'number'
  | 'integer'
  | 'string'
  | 'boolean'
  | 'enum'
  | 'vec3';

export interface SemanticFieldSchema {
  name: string;
  kind: SemanticFieldKind;
  default: unknown;
  min?: number;
  max?: number;
  values?: readonly string[];
  unit?: string;
  required?: boolean;
}

export interface SemanticTransform {
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
}

export type SemanticRelationshipKind =
  | 'hostedBy'
  | 'attachedTo'
  | 'containedBy'
  | 'associatedWith';

export interface SemanticRelationship {
  kind: SemanticRelationshipKind;
  targetId: string;
  childFrame?: string;
  parentFrame?: string;
  oppose?: boolean;
  rollDeg?: number;
  offset?: number | [number, number, number];
}

export interface SemanticMaterialSpec {
  color?: number | string;
  roughness?: number;
  metalness?: number;
}

export interface SemanticNode {
  id: string;
  type: string;
  typeVersion: number;
  props: Record<string, unknown>;
  transform?: SemanticTransform;
  relationships?: SemanticRelationship[];
  material?: SemanticMaterialSpec;
  layer?: string;
  /** Optional dataset payload for large sets (atoms, bolt patterns) as a single document node. */
  dataset?: Record<string, unknown>;
}

export interface SemanticDocumentJson {
  schemaVersion: 1;
  documentId: string;
  revision: number;
  nodes: Record<string, SemanticNode>;
  lightingStale?: boolean;
}

export interface SemanticBuildContext {
  doc: SemanticDocumentJson;
  hostedChildrenOf(parentId: string): SemanticNode[];
  /** Built Three.js objects indexed by semantic node ID (available during `buildScene`). */
  // tslint:disable-next-line:no-any
  builtObjects?: ReadonlyMap<string, any>;
  /** Emitted JS variable names indexed by semantic node ID (available during `toScript`). */
  varNames?: ReadonlyMap<string, string>;
}

export interface SemanticNodeTypeDefinition {
  type: string;
  typeVersion: number;
  description?: string;
  fields: readonly SemanticFieldSchema[];
  /**
   * Optional direct Three.js object builder (for built-in kits or third-party
   * parametric constructors running on real headless Three.js r171).
   */
  // tslint:disable-next-line:no-any Dynamic THREE namespace & Object3D.
  build?: (ctx: SemanticBuildContext, node: SemanticNode, threeNs: any) => any;
  /**
   * When `true`, `attachedTo` relationships route endpoints inside `build` /
   * `emitScript` instead of applying single-anchor `THREE.Frames.attach()`, and
   * explicit node transforms are suppressed while endpoints are attached.
   */
  endpointRouted?: boolean;
  /** Optional script emitter used by cross-platform full-rebuild compilation. */
  emitScript?: (ctx: SemanticBuildContext, node: SemanticNode, varName: string) => string;
}

/** Named bundle of pluggable Layer 4 / third-party semantic node types. */
export interface SemanticDomainPack {
  readonly name: string;
  readonly types: readonly SemanticNodeTypeDefinition[];
}

/** Construction options for `SemanticDocumentStore`. */
export interface SemanticDocumentStoreOptions {
  /** Whether to include globally registered domain packs (default: `true`). */
  readonly includeRegisteredDomainPacks?: boolean;
  /** Domain packs to register on this store instance only. */
  readonly domainPacks?: readonly SemanticDomainPack[];
  /** Individual type definitions to register on this store instance only. */
  readonly initialTypes?: readonly SemanticNodeTypeDefinition[];
}

export type SemanticOperation =
  | {op: 'addNode'; node: Omit<SemanticNode, 'typeVersion'> & {typeVersion?: number}}
  | {op: 'updateProps'; id: string; props: Record<string, unknown>}
  | {op: 'setTransform'; id: string; transform: SemanticTransform}
  | {op: 'setRelationships'; id: string; relationships: SemanticRelationship[]}
  | {op: 'setMaterial'; id: string; material: SemanticMaterialSpec}
  | {op: 'removeNode'; id: string};

export interface SemanticApplyRequest {
  baseRevision?: number;
  ops: readonly SemanticOperation[];
}

export interface SemanticApplyResult {
  ok: boolean;
  revision: number;
  lightingStale: boolean;
  changedIds: string[];
  error?: string;
  code?: 'CONFLICT' | 'VALIDATION_ERROR' | 'CYCLE_ERROR' | 'UNKNOWN_TYPE' | 'NOT_FOUND' | 'BUILD_ERROR';
}

export const MAX_SEMANTIC_UNDO_DEPTH = 32;
export const MAX_SEMANTIC_NODES = 1024;
export const MAX_SEMANTIC_DOMAIN_PACKS = 64;
export const MAX_SEMANTIC_DOMAIN_PACK_NAME_LENGTH = 128;

function validatePackIdentifier(raw: unknown, label: string): string {
  if (typeof raw !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  if (raw.includes('\0')) {
    throw new RangeError(`${label} must not contain NUL characters`);
  }
  const trimmed = raw.trim();
  const scalarLen = Array.from(trimmed).length;
  if (scalarLen === 0 || scalarLen > MAX_SEMANTIC_DOMAIN_PACK_NAME_LENGTH) {
    throw new RangeError(
      `${label} must be 1..${MAX_SEMANTIC_DOMAIN_PACK_NAME_LENGTH} characters`,
    );
  }
  return trimmed;
}

function cloneFieldSchema(f: SemanticFieldSchema): SemanticFieldSchema {
  if (!f || typeof f !== 'object') {
    throw new TypeError('SemanticFieldSchema must be an object');
  }
  const cloned: SemanticFieldSchema = {
    ...f,
    default: f.default === undefined ? undefined : deepClone(f.default),
  };
  if (Array.isArray(f.values)) {
    cloned.values = [...f.values];
  }
  return cloned;
}

function cloneTypeDef(
  t: SemanticNodeTypeDefinition,
  typeName: string,
  label: string,
): SemanticNodeTypeDefinition {
  if (!Array.isArray(t.fields)) {
    throw new TypeError(`${label} "${typeName}": fields must be an array`);
  }
  return {
    ...t,
    type: typeName,
    fields: t.fields.map(cloneFieldSchema),
  };
}

function normalizeDomainPack(pack: SemanticDomainPack): SemanticDomainPack {
  if (!pack || typeof pack !== 'object') {
    throw new TypeError('SemanticDomainPack must be an object');
  }
  const name = validatePackIdentifier(pack.name, 'SemanticDomainPack.name');
  if (!Array.isArray(pack.types)) {
    throw new TypeError(`SemanticDomainPack "${name}": types must be an array`);
  }
  const seen = new Set<string>();
  const normalizedTypes: SemanticNodeTypeDefinition[] = [];
  for (const t of pack.types) {
    if (!t || typeof t !== 'object') {
      throw new TypeError(`SemanticDomainPack "${name}": type definition must be an object`);
    }
    const typeName = validatePackIdentifier(t.type, `SemanticDomainPack "${name}" type`);
    if (seen.has(typeName)) {
      throw new RangeError(
        `SemanticDomainPack "${name}": duplicate semantic type "${typeName}"`,
      );
    }
    seen.add(typeName);
    normalizedTypes.push(cloneTypeDef(t, typeName, `SemanticDomainPack "${name}" type`));
  }
  return {name, types: normalizedTypes};
}

function getGlobalDomainPackMap(create: true): Map<string, SemanticDomainPack>;
function getGlobalDomainPackMap(create: false): Map<string, SemanticDomainPack> | null;
function getGlobalDomainPackMap(create: boolean): Map<string, SemanticDomainPack> | null {
  const reg = getSharedRegistry();
  if (reg.semanticDomainPacks instanceof Map) {
    return reg.semanticDomainPacks as Map<string, SemanticDomainPack>;
  }
  if (!create) return null;
  const fresh = new Map<string, unknown>();
  reg.semanticDomainPacks = fresh;
  return fresh as Map<string, SemanticDomainPack>;
}

/**
 * Atomically validates and registers (or replaces by `pack.name`) a batch of
 * pluggable semantic domain-type packs globally. Either all packs succeed or
 * none are registered.
 */
export function registerSemanticDomainPacks(packs: readonly SemanticDomainPack[]): void {
  if (!Array.isArray(packs)) {
    throw new TypeError('registerSemanticDomainPacks: packs must be an array');
  }
  const normalized = packs.map(normalizeDomainPack);
  const map = getGlobalDomainPackMap(true);
  const newNames = new Set<string>();
  for (const p of normalized) {
    if (!map.has(p.name)) newNames.add(p.name);
  }
  if (map.size + newNames.size > MAX_SEMANTIC_DOMAIN_PACKS) {
    throw new RangeError(
      `Cannot register ${newNames.size} new semantic domain pack(s): limit of ${MAX_SEMANTIC_DOMAIN_PACKS} packs exceeded (currently ${map.size})`,
    );
  }
  for (const p of normalized) {
    map.set(p.name, p);
  }
}

/**
 * Registers (or replaces by `pack.name`) a pluggable semantic domain-type pack
 * globally on the shared registry so new `SemanticDocumentStore` instances load
 * it automatically (unless constructed with `createCore()` or
 * `{includeRegisteredDomainPacks: false}`).
 */
export function registerSemanticDomainPack(pack: SemanticDomainPack): void {
  registerSemanticDomainPacks([pack]);
}

/** Removes a globally registered semantic domain pack by name. Returns `true` if removed. */
export function unregisterSemanticDomainPack(name: string): boolean {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  return getGlobalDomainPackMap(false)?.delete(trimmed) ?? false;
}

/** Clears all globally registered semantic domain packs. */
export function clearSemanticDomainPacks(): void {
  getGlobalDomainPackMap(false)?.clear();
}

/** Returns a defensive snapshot of all globally registered semantic domain packs. */
export function getRegisteredSemanticDomainPacks(): SemanticDomainPack[] {
  const map = getGlobalDomainPackMap(false);
  if (!map) return [];
  const out: SemanticDomainPack[] = [];
  for (const p of map.values()) {
    if (!p || typeof p.name !== 'string' || !Array.isArray(p.types)) continue;
    out.push({
      name: p.name,
      types: p.types.map((t) => cloneTypeDef(t, t.type, `SemanticDomainPack "${p.name}" type`)),
    });
  }
  return out;
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** @internal Shared finite 3-vector guard reused by Layer 4 semantic domain packs. */
export function isVec3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function validateAndNormalizeProps(
  def: SemanticNodeTypeDefinition,
  rawProps: Record<string, unknown>,
): {props?: Record<string, unknown>; error?: string} {
  const out: Record<string, unknown> = {};
  const fieldMap = new Map<string, SemanticFieldSchema>();
  for (const f of def.fields) fieldMap.set(f.name, f);

  for (const key of Object.keys(rawProps)) {
    if (!fieldMap.has(key)) {
      return {error: `Unknown property "${key}" for type "${def.type}"`};
    }
  }

  for (const f of def.fields) {
    const raw = rawProps[f.name];
    if (raw === undefined) {
      if (f.required) {
        return {error: `Missing required property "${f.name}" for type "${def.type}"`};
      }
      out[f.name] = deepClone(f.default);
      continue;
    }
    switch (f.kind) {
      case 'number':
      case 'integer': {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          return {error: `Property "${f.name}" must be a finite ${f.kind}`};
        }
        let val = f.kind === 'integer' ? Math.round(raw) : raw;
        if (f.min !== undefined && val < f.min) {
          return {error: `Property "${f.name}" (${val}) below min ${f.min}`};
        }
        if (f.max !== undefined && val > f.max) {
          return {error: `Property "${f.name}" (${val}) above max ${f.max}`};
        }
        out[f.name] = val;
        break;
      }
      case 'boolean': {
        if (typeof raw !== 'boolean') {
          return {error: `Property "${f.name}" must be boolean`};
        }
        out[f.name] = raw;
        break;
      }
      case 'string': {
        if (typeof raw !== 'string') {
          return {error: `Property "${f.name}" must be string`};
        }
        if (Array.isArray(f.values) && f.values.length > 0 && !f.values.includes(raw)) {
          return {
            error: `Property "${f.name}" must be one of [${f.values.join(', ')}]`,
          };
        }
        out[f.name] = raw;
        break;
      }
      case 'enum': {
        if (typeof raw !== 'string' || !f.values?.includes(raw)) {
          return {
            error: `Property "${f.name}" must be one of [${(f.values ?? []).join(', ')}]`,
          };
        }
        out[f.name] = raw;
        break;
      }
      case 'vec3': {
        if (!isVec3(raw)) {
          return {error: `Property "${f.name}" must be a finite [x, y, z] tuple`};
        }
        out[f.name] = [raw[0], raw[1], raw[2]];
        break;
      }
    }
  }
  return {props: out};
}

function validateTransform(t?: SemanticTransform): string | null {
  if (!t) return null;
  if (typeof t !== 'object') return 'transform must be an object';
  if (t.position !== undefined && !isVec3(t.position)) {
    return 'transform.position must be finite [x, y, z]';
  }
  if (t.rotation !== undefined && !isVec3(t.rotation)) {
    return 'transform.rotation must be finite [x, y, z]';
  }
  if (t.scale !== undefined && !isVec3(t.scale)) {
    return 'transform.scale must be finite [x, y, z]';
  }
  return null;
}

function validateMaterial(m?: SemanticMaterialSpec): string | null {
  if (m === undefined || m === null) return null;
  if (typeof m !== 'object' || Array.isArray(m)) return 'material must be an object';
  if (m.color !== undefined) {
    const okNum = typeof m.color === 'number' && Number.isFinite(m.color);
    const okStr = typeof m.color === 'string' && m.color.length <= 64;
    if (!okNum && !okStr) return 'material.color must be a finite number or color string';
  }
  if (
    m.roughness !== undefined &&
    (typeof m.roughness !== 'number' || !Number.isFinite(m.roughness) || m.roughness < 0 || m.roughness > 1)
  ) {
    return 'material.roughness must be a finite number in [0, 1]';
  }
  if (
    m.metalness !== undefined &&
    (typeof m.metalness !== 'number' || !Number.isFinite(m.metalness) || m.metalness < 0 || m.metalness > 1)
  ) {
    return 'material.metalness must be a finite number in [0, 1]';
  }
  return null;
}

export function sanitizeComment(s: string): string {
  return s.replace(/[\r\n\u2028\u2029\x00-\x1f]+/g, ' ').replace(/<\//g, '<\\/');
}

export function safeJsonForScript(v: unknown): string {
  return JSON.stringify(v)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
    .replace(/<\//g, '<\\/');
}

/** Checks that containment, hosting, and attachment edges form a DAG (associations may cycle). */
function detectRelationshipCycle(nodes: Record<string, SemanticNode>): string | null {
  const acyclicKinds = new Set<SemanticRelationshipKind>([
    'hostedBy',
    'attachedTo',
    'containedBy',
  ]);
  // 0 = unvisited, 1 = visiting, 2 = done
  const state = new Map<string, number>();

  const visit = (id: string): string | null => {
    state.set(id, 1);
    const node = nodes[id];
    for (const rel of node?.relationships ?? []) {
      if (!acyclicKinds.has(rel.kind)) continue;
      if (!nodes[rel.targetId]) {
        return `Node "${id}" references missing target "${rel.targetId}" via ${rel.kind}`;
      }
      const s = state.get(rel.targetId) ?? 0;
      if (s === 1) {
        return `Acyclic relationship cycle detected: "${id}" -> "${rel.targetId}" (${rel.kind})`;
      }
      if (s === 0) {
        const err = visit(rel.targetId);
        if (err) return err;
      }
    }
    state.set(id, 2);
    return null;
  };

  for (const id of Object.keys(nodes)) {
    if ((state.get(id) ?? 0) === 0) {
      const err = visit(id);
      if (err) return err;
    }
  }
  return null;
}

/** Built-in core node types available without loading any domain kit. */
export function createCoreSemanticTypes(): SemanticNodeTypeDefinition[] {
  return [
    {
      type: 'core.box',
      typeVersion: 1,
      description: 'Axis-aligned parametric box primitive',
      fields: [
        {name: 'width', kind: 'number', default: 1.0, min: 0.001, max: 100, unit: 'm'},
        {name: 'height', kind: 'number', default: 1.0, min: 0.001, max: 100, unit: 'm'},
        {name: 'depth', kind: 'number', default: 1.0, min: 0.001, max: 100, unit: 'm'},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {width: number; height: number; depth: number};
        const geom = new THREE.BoxGeometry(p.width, p.height, p.depth);
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0x94a3b8,
          roughness: node.material?.roughness ?? 0.5,
          metalness: node.material?.metalness ?? 0.1,
        });
        return new THREE.Mesh(geom, mat);
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {width: number; height: number; depth: number};
        const col = JSON.stringify(node.material?.color ?? 0x94a3b8);
        return `const ${v} = new THREE.Mesh(new THREE.BoxGeometry(${p.width}, ${p.height}, ${p.depth}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.5}, metalness: ${node.material?.metalness ?? 0.1}}));`;
      },
    },
    {
      type: 'core.cylinder',
      typeVersion: 1,
      description: 'Parametric cylinder primitive',
      fields: [
        {name: 'radiusTop', kind: 'number', default: 0.5, min: 0, max: 100, unit: 'm'},
        {name: 'radiusBottom', kind: 'number', default: 0.5, min: 0, max: 100, unit: 'm'},
        {name: 'height', kind: 'number', default: 1.0, min: 0.001, max: 100, unit: 'm'},
        {name: 'radialSegments', kind: 'integer', default: 24, min: 3, max: 128},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          radiusTop: number;
          radiusBottom: number;
          height: number;
          radialSegments: number;
        };
        const geom = new THREE.CylinderGeometry(
          p.radiusTop,
          p.radiusBottom,
          p.height,
          p.radialSegments,
        );
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0x94a3b8,
          roughness: node.material?.roughness ?? 0.45,
          metalness: node.material?.metalness ?? 0.2,
        });
        return new THREE.Mesh(geom, mat);
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          radiusTop: number;
          radiusBottom: number;
          height: number;
          radialSegments: number;
        };
        const col = JSON.stringify(node.material?.color ?? 0x94a3b8);
        return `const ${v} = new THREE.Mesh(new THREE.CylinderGeometry(${p.radiusTop}, ${p.radiusBottom}, ${p.height}, ${p.radialSegments}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.45}, metalness: ${node.material?.metalness ?? 0.2}}));`;
      },
    },
    {
      type: 'core.group',
      typeVersion: 1,
      description: 'Semantic grouping node',
      fields: [],
      build(_ctx, _node, THREE) {
        return new THREE.Group();
      },
      emitScript(_ctx, _node, v) {
        return `const ${v} = new THREE.Group();`;
      },
    },
  ];
}


/**
 * Isolated per-document semantic scene store with typed registry, atomic
 * transactions, conflict detection, bounded undo/redo, and scene rebuild.
 */
export class SemanticDocumentStore {
  private doc: SemanticDocumentJson;
  private readonly registry = new Map<string, SemanticNodeTypeDefinition>();
  private readonly undoStack: SemanticDocumentJson[] = [];
  private readonly redoStack: SemanticDocumentJson[] = [];

  constructor(
    documentId = 'doc_default',
    initialTypesOrOptions?:
      | readonly SemanticNodeTypeDefinition[]
      | SemanticDocumentStoreOptions,
  ) {
    this.doc = {
      schemaVersion: 1,
      documentId,
      revision: 0,
      nodes: {},
      lightingStale: false,
    };
    const opts: SemanticDocumentStoreOptions = Array.isArray(initialTypesOrOptions)
      ? {initialTypes: initialTypesOrOptions}
      : ((initialTypesOrOptions as SemanticDocumentStoreOptions | undefined) ?? {});
    for (const t of createCoreSemanticTypes()) {
      this.registry.set(t.type, t);
    }
    if (opts.includeRegisteredDomainPacks !== false) {
      const globalMap = getGlobalDomainPackMap(false);
      if (globalMap) {
        for (const pack of globalMap.values()) {
          if (!pack || !Array.isArray(pack.types)) continue;
          for (const t of pack.types) {
            if (!t || typeof t.type !== 'string' || !Array.isArray(t.fields)) continue;
            this.registry.set(t.type, cloneTypeDef(t, t.type, 'SemanticDocumentStore'));
          }
        }
      }
    }
    if (opts.domainPacks) {
      for (const pack of opts.domainPacks) this.registerDomainPack(pack);
    }
    if (opts.initialTypes) {
      for (const t of opts.initialTypes) this.registerType(t);
    }
  }

  /** Creates a pure Layer 3 store with only core types (ignores globally registered packs). */
  static createCore(
    documentId = 'doc_default',
    initialTypes?: readonly SemanticNodeTypeDefinition[],
  ): SemanticDocumentStore {
    return new SemanticDocumentStore(documentId, {
      includeRegisteredDomainPacks: false,
      initialTypes,
    });
  }

  /** Registers a domain or third-party parametric node type definition on this store. */
  registerType(def: SemanticNodeTypeDefinition): void {
    if (!def || typeof def !== 'object') {
      throw new TypeError('SemanticDocumentStore.registerType: definition object required');
    }
    const typeName = validatePackIdentifier(def.type, 'SemanticDocumentStore.registerType');
    this.registry.set(typeName, cloneTypeDef(def, typeName, 'SemanticDocumentStore.registerType'));
  }

  /** Unregisters a node type definition from this store. Returns `true` if removed. */
  unregisterType(typeName: string): boolean {
    if (typeof typeName !== 'string') return false;
    const trimmed = typeName.trim();
    if (!trimmed) return false;
    return this.registry.delete(trimmed);
  }

  /** Atomically validates and registers all type definitions from a domain pack on this store. */
  registerDomainPack(pack: SemanticDomainPack): void {
    const normalized = normalizeDomainPack(pack);
    for (const t of normalized.types) {
      this.registry.set(t.type, t);
    }
  }

  describeType(typeName: string): Omit<SemanticNodeTypeDefinition, 'build' | 'emitScript'> | null {
    const def = this.registry.get(typeName);
    if (!def) return null;
    const fields = def.fields.map((f) => {
      const cloned = deepClone(f);
      if (cloned.kind === 'string' && Array.isArray(cloned.values) && cloned.values.length > 0) {
        cloned.kind = 'enum';
      } else if (cloned.kind === 'enum') {
        cloned.values = Array.isArray(cloned.values) ? cloned.values : [];
      }
      return cloned;
    });
    return {
      type: def.type,
      typeVersion: def.typeVersion,
      description: def.description,
      fields,
    };
  }

  listTypes(): string[] {
    return Array.from(this.registry.keys()).sort();
  }

  get(id?: string): SemanticDocumentJson | SemanticNode | null {
    if (id === undefined) return deepClone(this.doc);
    const n = this.doc.nodes[id];
    return n ? deepClone(n) : null;
  }

  find(filter: {type?: string; layer?: string} = {}): SemanticNode[] {
    const out: SemanticNode[] = [];
    for (const id of Object.keys(this.doc.nodes).sort()) {
      const n = this.doc.nodes[id];
      if (filter.type && n.type !== filter.type) continue;
      if (filter.layer && n.layer !== filter.layer) continue;
      out.push(deepClone(n));
    }
    return out;
  }

  /** Current monotonic revision counter of this semantic document. */
  get revision(): number {
    return this.doc.revision;
  }

  /** Returns true when a scene node name or ID is owned by this semantic document. */
  ownsNode(idOrName: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.doc.nodes, idOrName);
  }

  apply(req: SemanticApplyRequest): SemanticApplyResult {
    if (req.baseRevision !== undefined && req.baseRevision !== this.doc.revision) {
      return {
        ok: false,
        revision: this.doc.revision,
        lightingStale: Boolean(this.doc.lightingStale),
        changedIds: [],
        code: 'CONFLICT',
        error: `Stale baseRevision ${req.baseRevision} (current revision is ${this.doc.revision})`,
      };
    }
    if (!Array.isArray(req.ops) || req.ops.length === 0) {
      return {
        ok: false,
        revision: this.doc.revision,
        lightingStale: Boolean(this.doc.lightingStale),
        changedIds: [],
        code: 'VALIDATION_ERROR',
        error: 'apply requires a non-empty ops array',
      };
    }

    const candidate = deepClone(this.doc);
    const changed = new Set<string>();

    for (const op of req.ops) {
      if (op.op === 'addNode') {
        const n = op.node;
        if (!n?.id || typeof n.id !== 'string') {
          return this.fail('VALIDATION_ERROR', 'addNode requires a non-empty string id');
        }
        if (candidate.nodes[n.id]) {
          return this.fail('VALIDATION_ERROR', `Duplicate node id "${n.id}"`);
        }
        if (Object.keys(candidate.nodes).length >= MAX_SEMANTIC_NODES) {
          return this.fail('VALIDATION_ERROR', `Exceeded MAX_SEMANTIC_NODES (${MAX_SEMANTIC_NODES})`);
        }
        const def = this.registry.get(n.type);
        if (!def) {
          return this.fail('UNKNOWN_TYPE', `Unknown node type "${n.type}"`);
        }
        const tErr = validateTransform(n.transform);
        if (tErr) return this.fail('VALIDATION_ERROR', tErr);
        const mErr = validateMaterial(n.material);
        if (mErr) return this.fail('VALIDATION_ERROR', mErr);
        const norm = validateAndNormalizeProps(def, n.props ?? {});
        if (norm.error || !norm.props) {
          return this.fail('VALIDATION_ERROR', norm.error ?? 'Invalid props');
        }
        candidate.nodes[n.id] = {
          id: n.id,
          type: def.type,
          typeVersion: n.typeVersion ?? def.typeVersion,
          props: norm.props,
          ...(n.transform ? {transform: deepClone(n.transform)} : {}),
          ...(n.relationships ? {relationships: deepClone(n.relationships)} : {}),
          ...(n.material ? {material: deepClone(n.material)} : {}),
          ...(n.layer ? {layer: n.layer} : {}),
          ...(n.dataset ? {dataset: deepClone(n.dataset)} : {}),
        };
        changed.add(n.id);
      } else if (op.op === 'updateProps') {
        const existing = candidate.nodes[op.id];
        if (!existing) return this.fail('NOT_FOUND', `Unknown node id "${op.id}"`);
        const def = this.registry.get(existing.type);
        if (!def) return this.fail('UNKNOWN_TYPE', `Unknown node type "${existing.type}"`);
        const merged = {...existing.props, ...(op.props ?? {})};
        const norm = validateAndNormalizeProps(def, merged);
        if (norm.error || !norm.props) {
          return this.fail('VALIDATION_ERROR', norm.error ?? 'Invalid props');
        }
        existing.props = norm.props;
        changed.add(op.id);
      } else if (op.op === 'setTransform') {
        const existing = candidate.nodes[op.id];
        if (!existing) return this.fail('NOT_FOUND', `Unknown node id "${op.id}"`);
        const tErr = validateTransform(op.transform);
        if (tErr) return this.fail('VALIDATION_ERROR', tErr);
        existing.transform = deepClone(op.transform);
        changed.add(op.id);
      } else if (op.op === 'setRelationships') {
        const existing = candidate.nodes[op.id];
        if (!existing) return this.fail('NOT_FOUND', `Unknown node id "${op.id}"`);
        existing.relationships = deepClone(op.relationships ?? []);
        changed.add(op.id);
      } else if (op.op === 'setMaterial') {
        const existing = candidate.nodes[op.id];
        if (!existing) return this.fail('NOT_FOUND', `Unknown node id "${op.id}"`);
        const mErr = validateMaterial(op.material);
        if (mErr) return this.fail('VALIDATION_ERROR', mErr);
        existing.material = deepClone(op.material);
        changed.add(op.id);
      } else if (op.op === 'removeNode') {
        if (!candidate.nodes[op.id]) {
          return this.fail('NOT_FOUND', `Unknown node id "${op.id}"`);
        }
        delete candidate.nodes[op.id];
        changed.add(op.id);
      } else {
        return this.fail('VALIDATION_ERROR', `Unsupported op "${String((op as {op?: unknown}).op)}"`);
      }
    }

    // Validate full candidate relationship graph (missing targets & acyclic constraint)
    const graphErr = detectRelationshipCycle(candidate.nodes);
    if (graphErr) {
      return this.fail(graphErr.includes('cycle') ? 'CYCLE_ERROR' : 'VALIDATION_ERROR', graphErr);
    }

    // Commit atomically
    this.undoStack.push(deepClone(this.doc));
    if (this.undoStack.length > MAX_SEMANTIC_UNDO_DEPTH) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
    candidate.revision = this.doc.revision + 1;
    candidate.lightingStale = true;
    this.doc = candidate;

    return {
      ok: true,
      revision: this.doc.revision,
      lightingStale: true,
      changedIds: Array.from(changed).sort(),
    };
  }

  undo(): SemanticApplyResult {
    const prev = this.undoStack.pop();
    if (!prev) {
      return this.fail('NOT_FOUND', 'Nothing to undo');
    }
    this.redoStack.push(deepClone(this.doc));
    this.doc = prev;
    return {
      ok: true,
      revision: this.doc.revision,
      lightingStale: Boolean(this.doc.lightingStale),
      changedIds: Object.keys(this.doc.nodes).sort(),
    };
  }

  redo(): SemanticApplyResult {
    const next = this.redoStack.pop();
    if (!next) {
      return this.fail('NOT_FOUND', 'Nothing to redo');
    }
    this.undoStack.push(deepClone(this.doc));
    this.doc = next;
    return {
      ok: true,
      revision: this.doc.revision,
      lightingStale: Boolean(this.doc.lightingStale),
      changedIds: Object.keys(this.doc.nodes).sort(),
    };
  }

  serialize(): string {
    return JSON.stringify(this.doc);
  }

  load(jsonStr: string): SemanticApplyResult {
    let parsed: SemanticDocumentJson;
    try {
      parsed = JSON.parse(jsonStr) as SemanticDocumentJson;
    } catch (e) {
      return this.fail('VALIDATION_ERROR', `Invalid JSON: ${String(e)}`);
    }
    if (!parsed || parsed.schemaVersion !== 1 || typeof parsed.nodes !== 'object') {
      return this.fail('VALIDATION_ERROR', 'Unsupported semantic document schemaVersion');
    }
    const candidate: SemanticDocumentJson = {
      schemaVersion: 1,
      documentId: typeof parsed.documentId === 'string' ? parsed.documentId : this.doc.documentId,
      revision: typeof parsed.revision === 'number' && Number.isFinite(parsed.revision) ? parsed.revision : 0,
      nodes: {},
      lightingStale: Boolean(parsed.lightingStale),
    };
    const nodeKeys = Object.keys(parsed.nodes);
    if (nodeKeys.length > MAX_SEMANTIC_NODES) {
      return this.fail('VALIDATION_ERROR', `Exceeded MAX_SEMANTIC_NODES (${MAX_SEMANTIC_NODES})`);
    }
    for (const id of nodeKeys) {
      const n = parsed.nodes[id];
      const def = this.registry.get(n.type);
      if (!def) return this.fail('UNKNOWN_TYPE', `Unknown node type "${n.type}" on node "${id}"`);
      const norm = validateAndNormalizeProps(def, n.props ?? {});
      if (norm.error || !norm.props) {
        return this.fail('VALIDATION_ERROR', norm.error ?? `Invalid props on "${id}"`);
      }
      const tErr = validateTransform(n.transform);
      if (tErr) return this.fail('VALIDATION_ERROR', tErr);
      const mErr = validateMaterial(n.material);
      if (mErr) return this.fail('VALIDATION_ERROR', mErr);
      candidate.nodes[id] = {...deepClone(n), id, props: norm.props};
    }
    const graphErr = detectRelationshipCycle(candidate.nodes);
    if (graphErr) {
      return this.fail(graphErr.includes('cycle') ? 'CYCLE_ERROR' : 'VALIDATION_ERROR', graphErr);
    }
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.doc = candidate;
    return {
      ok: true,
      revision: this.doc.revision,
      lightingStale: Boolean(this.doc.lightingStale),
      changedIds: Object.keys(this.doc.nodes).sort(),
    };
  }

  /**
   * Builds a Three.js `Scene` directly from the semantic document using registered
   * node builders (all-platform full-rebuild baseline). Throws cleanly if any builder fails.
   */
  // tslint:disable-next-line:no-any Dynamic THREE namespace & Scene.
  buildScene(threeNs: any): any {
    const scene = new threeNs.Scene();
    scene.name = `SemanticDoc_${this.doc.documentId}`;
    const ctx: SemanticBuildContext = {
      doc: this.doc,
      hostedChildrenOf: (parentId: string) =>
        Object.values(this.doc.nodes).filter((n) =>
          (n.relationships ?? []).some((r) => r.kind === 'hostedBy' && r.targetId === parentId),
        ),
    };
    // Topological order: targets before dependents
    const ordered = this.topologicalOrder();
    // tslint:disable-next-line:no-any
    const built = new Map<string, any>();
    ctx.builtObjects = built;

    for (const id of ordered) {
      const node = this.doc.nodes[id];
      const def = this.registry.get(node.type);
      if (!def?.build) {
        throw new Error(`No Three.js builder registered for semantic type "${node.type}"`);
      }
      const obj = def.build(ctx, node, threeNs);
      obj.name = node.id;
      obj.userData = {
        ...(obj.userData ?? {}),
        semanticId: node.id,
        semanticType: node.type,
        ...(node.layer ? {layer: node.layer} : {}),
      };
      const isEndpointRouted = Boolean(def.endpointRouted);
      const hasAttachedEndpoints =
        isEndpointRouted && (node.relationships ?? []).some((r) => r.kind === 'attachedTo');
      if (!hasAttachedEndpoints) {
        if (node.transform?.position) {
          obj.position.set(...node.transform.position);
        }
        if (node.transform?.rotation) {
          obj.rotation.set(...node.transform.rotation);
        }
        if (node.transform?.scale) {
          obj.scale.set(...node.transform.scale);
        }
      }
      built.set(id, obj);

      // Apply containment, hosting, or attachment relationships
      const contain = (node.relationships ?? []).find(
        (r) => r.kind === 'containedBy' || r.kind === 'hostedBy',
      );
      const attachRel = isEndpointRouted
        ? undefined
        : (node.relationships ?? []).find((r) => r.kind === 'attachedTo');
      if (attachRel && built.has(attachRel.targetId) && threeNs.Frames?.attach) {
        threeNs.Frames.attach(
          obj,
          attachRel.childFrame ?? 'base',
          built.get(attachRel.targetId),
          attachRel.parentFrame ?? 'top',
          {
            oppose: attachRel.oppose,
            rollDeg: attachRel.rollDeg,
            offset: attachRel.offset,
          },
        );
      } else if (contain && built.has(contain.targetId)) {
        built.get(contain.targetId).add(obj);
      } else {
        scene.add(obj);
      }
    }
    return scene;
  }

  /** Emits a deterministic Three.js script for the shared compiler (Web, iOS, Android, CLI). */
  toScript(): string {
    const ordered = this.topologicalOrder();
    const varNames = new Map<string, string>();
    ordered.forEach((id, i) => varNames.set(id, `n_${i}`));
    const ctx: SemanticBuildContext = {
      doc: this.doc,
      hostedChildrenOf: (parentId: string) =>
        Object.values(this.doc.nodes).filter((n) =>
          (n.relationships ?? []).some((r) => r.kind === 'hostedBy' && r.targetId === parentId),
        ),
      varNames,
    };
    const lines: string[] = [
      `// SemanticDocument "${sanitizeComment(this.doc.documentId)}" rev=${this.doc.revision}`,
    ];

    for (const id of ordered) {
      const node = this.doc.nodes[id];
      const def = this.registry.get(node.type);
      if (!def?.emitScript) {
        throw new Error(`No script emitter registered for semantic type "${node.type}"`);
      }
      const v = varNames.get(id)!;
      lines.push(def.emitScript(ctx, node, v));
      lines.push(`${v}.name = ${safeJsonForScript(node.id)};`);
      lines.push(
        `${v}.userData = Object.assign(${v}.userData || {}, ${safeJsonForScript({
          semanticId: node.id,
          semanticType: node.type,
          ...(node.layer ? {layer: node.layer} : {}),
        })});`,
      );
      const isEndpointRouted = Boolean(def.endpointRouted);
      const hasAttachedEndpoints =
        isEndpointRouted && (node.relationships ?? []).some((r) => r.kind === 'attachedTo');
      if (!hasAttachedEndpoints) {
        if (node.transform?.position) {
          lines.push(`${v}.position.set(${node.transform.position.join(', ')});`);
        }
        if (node.transform?.rotation) {
          lines.push(`${v}.rotation.set(${node.transform.rotation.join(', ')});`);
        }
        if (node.transform?.scale) {
          lines.push(`${v}.scale.set(${node.transform.scale.join(', ')});`);
        }
      }
      const contain = (node.relationships ?? []).find(
        (r) => r.kind === 'containedBy' || r.kind === 'hostedBy',
      );
      const attachRel = isEndpointRouted
        ? undefined
        : (node.relationships ?? []).find((r) => r.kind === 'attachedTo');
      if (attachRel && varNames.has(attachRel.targetId)) {
        const tv = varNames.get(attachRel.targetId)!;
        const opts = safeJsonForScript({
          ...(attachRel.oppose !== undefined ? {oppose: attachRel.oppose} : {}),
          ...(attachRel.rollDeg !== undefined ? {rollDeg: attachRel.rollDeg} : {}),
          ...(attachRel.offset !== undefined ? {offset: attachRel.offset} : {}),
        });
        lines.push(
          `THREE.Frames.attach(${v}, ${safeJsonForScript(attachRel.childFrame ?? 'base')}, ${tv}, ${safeJsonForScript(attachRel.parentFrame ?? 'top')}, ${opts});`,
        );
      } else if (contain && varNames.has(contain.targetId)) {
        lines.push(`${varNames.get(contain.targetId)!}.add(${v});`);
      } else {
        lines.push(`scene.add(${v});`);
      }
    }
    return lines
      .join('\n')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

  private topologicalOrder(): string[] {
    const visited = new Set<string>();
    const out: string[] = [];
    const visit = (id: string) => {
      if (visited.has(id)) return;
      visited.add(id);
      const node = this.doc.nodes[id];
      for (const rel of node?.relationships ?? []) {
        if (rel.kind !== 'associatedWith' && this.doc.nodes[rel.targetId]) {
          visit(rel.targetId);
        }
      }
      out.push(id);
    };
    for (const id of Object.keys(this.doc.nodes).sort()) {
      visit(id);
    }
    return out;
  }

  private fail(code: NonNullable<SemanticApplyResult['code']>, error: string): SemanticApplyResult {
    return {
      ok: false,
      revision: this.doc.revision,
      lightingStale: Boolean(this.doc.lightingStale),
      changedIds: [],
      code,
      error,
    };
  }
}

/**
 * Resolves the owning semantic ID by walking up an Object3D or glTF node
 * ancestor chain to the nearest node tagged with `semanticId`.
 */
// tslint:disable-next-line:no-any
export function resolveSemanticIdFromObject(obj: any): string | null {
  let cur = obj;
  let guard = 0;
  while (cur && guard++ < 256) {
    const sid = cur.userData?.semanticId ?? cur.extras?.semanticId;
    if (typeof sid === 'string' && sid.length > 0) return sid;
    cur = cur.parent;
  }
  return null;
}

/**
 * Single JSON host API matching the `ai_call` pattern across Web, iOS, Android, and CLI:
 * `get`, `find`, `describeType`, `listTypes`, `apply`, `undo`, `redo`, `serialize`, `load`, `toScript`.
 */
export function executeSemanticDocumentCall(
  store: SemanticDocumentStore,
  requestJson: string,
): string {
  try {
    const req = JSON.parse(requestJson) as Record<string, unknown>;
    const op = req.op;
    switch (op) {
      case 'get':
        return JSON.stringify({
          ok: true,
          result: store.get(typeof req.id === 'string' ? req.id : undefined),
        });
      case 'find':
        return JSON.stringify({
          ok: true,
          result: store.find({
            type: typeof req.type === 'string' ? req.type : undefined,
            layer: typeof req.layer === 'string' ? req.layer : undefined,
          }),
        });
      case 'describeType':
        return JSON.stringify({
          ok: true,
          result: store.describeType(String(req.type ?? '')),
        });
      case 'listTypes':
        return JSON.stringify({ok: true, result: store.listTypes()});
      case 'apply':
        return JSON.stringify(
          store.apply({
            baseRevision:
              typeof req.baseRevision === 'number' ? req.baseRevision : undefined,
            ops: (req.ops as SemanticOperation[]) ?? [],
          }),
        );
      case 'undo':
        return JSON.stringify(store.undo());
      case 'redo':
        return JSON.stringify(store.redo());
      case 'serialize':
        return JSON.stringify({ok: true, json: store.serialize()});
      case 'load':
        return JSON.stringify(store.load(String(req.json ?? '')));
      case 'toScript':
        return JSON.stringify({ok: true, script: store.toScript()});
      default:
        return JSON.stringify({
          ok: false,
          error: `Unknown semantic document op "${String(op)}"`,
        });
    }
  } catch (e) {
    return JSON.stringify({
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    });
  }
}
