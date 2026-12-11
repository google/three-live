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
  /** Optional script emitter used by cross-platform full-rebuild compilation. */
  emitScript?: (ctx: SemanticBuildContext, node: SemanticNode, varName: string) => string;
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

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function isVec3(v: unknown): v is [number, number, number] {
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

/** Built-in domain node types across Mechanical, Architecture, and Interior (Phase N5). */
export function createDomainSemanticTypes(): SemanticNodeTypeDefinition[] {
  return [
    {
      type: 'mechanical.spurGear',
      typeVersion: 1,
      description: 'Parametric involute spur gear (THREE.Mechanical.SpurGearGeometry)',
      fields: [
        {name: 'teeth', kind: 'integer', default: 20, min: 6, max: 120},
        {name: 'module', kind: 'number', default: 0.006, min: 0.001, max: 0.1, unit: 'm'},
        {name: 'faceWidth', kind: 'number', default: 0.02, min: 0.002, max: 0.5, unit: 'm'},
        {name: 'boreRadius', kind: 'number', default: 0.01, min: 0, max: 0.5, unit: 'm'},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          teeth: number;
          module: number;
          faceWidth: number;
          boreRadius: number;
        };
        const geom = new THREE.Mechanical.SpurGearGeometry({
          teeth: p.teeth,
          module: p.module,
          faceWidth: p.faceWidth,
          boreRadius: p.boreRadius,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0xd4a34a,
          roughness: node.material?.roughness ?? 0.3,
          metalness: node.material?.metalness ?? 0.85,
        });
        return new THREE.Mesh(geom, mat);
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          teeth: number;
          module: number;
          faceWidth: number;
          boreRadius: number;
        };
        const col = JSON.stringify(node.material?.color ?? 0xd4a34a);
        return `const ${v} = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({teeth: ${p.teeth}, module: ${p.module}, faceWidth: ${p.faceWidth}, boreRadius: ${p.boreRadius}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.3}, metalness: ${node.material?.metalness ?? 0.85}}));`;
      },
    },
    {
      type: 'architecture.wall',
      typeVersion: 1,
      description: 'Parametric architectural wall with openings derived from hostedBy children',
      fields: [
        {name: 'length', kind: 'number', default: 4.0, min: 0.3, max: 50, unit: 'm'},
        {name: 'height', kind: 'number', default: 2.8, min: 0.5, max: 15, unit: 'm'},
        {name: 'thickness', kind: 'number', default: 0.2, min: 0.05, max: 1.5, unit: 'm'},
      ],
      build(ctx, node, THREE) {
        const p = node.props as {length: number; height: number; thickness: number};
        const openings = ctx.hostedChildrenOf(node.id).map((child) => {
          const cp = child.props as {
            offsetX?: number;
            sillHeight?: number;
            width?: number;
            height?: number;
            arch?: string;
          };
          return {
            x: cp.offsetX ?? 0,
            y: cp.sillHeight ?? 0.9,
            width: cp.width ?? 1.2,
            height: cp.height ?? 1.2,
            ...(cp.arch && cp.arch !== 'none' ? {arch: cp.arch} : {}),
          };
        });
        const geom = new THREE.Architecture.WallGeometry({
          length: p.length,
          height: p.height,
          thickness: p.thickness,
          openings,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0xe8e4dc,
          roughness: node.material?.roughness ?? 0.8,
          metalness: node.material?.metalness ?? 0.0,
        });
        return new THREE.Mesh(geom, mat);
      },
      emitScript(ctx, node, v) {
        const p = node.props as {length: number; height: number; thickness: number};
        const openings = ctx.hostedChildrenOf(node.id).map((child) => {
          const cp = child.props as {
            offsetX?: number;
            sillHeight?: number;
            width?: number;
            height?: number;
            arch?: string;
          };
          return {
            x: cp.offsetX ?? 0,
            y: cp.sillHeight ?? 0.9,
            width: cp.width ?? 1.2,
            height: cp.height ?? 1.2,
            ...(cp.arch && cp.arch !== 'none' ? {arch: cp.arch} : {}),
          };
        });
        const col = JSON.stringify(node.material?.color ?? 0xe8e4dc);
        return `const ${v} = new THREE.Mesh(new THREE.Architecture.WallGeometry({length: ${p.length}, height: ${p.height}, thickness: ${p.thickness}, openings: ${JSON.stringify(openings)}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.8}, metalness: ${node.material?.metalness ?? 0.0}}));`;
      },
    },
    {
      type: 'architecture.window',
      typeVersion: 1,
      description: 'Parametric architectural window (hosted inside an architecture.wall via hostedBy)',
      fields: [
        {name: 'width', kind: 'number', default: 1.2192, min: 0.3, max: 6.0, unit: 'm'},
        {name: 'height', kind: 'number', default: 1.2192, min: 0.3, max: 4.0, unit: 'm'},
        {name: 'sillHeight', kind: 'number', default: 0.9, min: 0, max: 4.0, unit: 'm'},
        {name: 'offsetX', kind: 'number', default: 0, min: -25, max: 25, unit: 'm'},
        {
          name: 'style',
          kind: 'enum',
          default: 'arched',
          values: ['fixed', 'casement', 'double-hung', 'arched'],
        },
        {
          name: 'arch',
          kind: 'enum',
          default: 'semicircular',
          values: ['none', 'semicircular', 'segmental', 'pointed'],
        },
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          width: number;
          height: number;
          sillHeight: number;
          offsetX: number;
          style: string;
        };
        const geom = new THREE.Architecture.WindowGeometry({
          width: p.width,
          height: p.height,
          style: p.style,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0xf8fafc,
          roughness: node.material?.roughness ?? 0.4,
          metalness: node.material?.metalness ?? 0.1,
        });
        const mesh = new THREE.Mesh(geom, mat);
        if ((node.relationships ?? []).some((r) => r.kind === 'hostedBy')) {
          mesh.position.set(p.offsetX, p.sillHeight, 0);
        }
        return mesh;
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          width: number;
          height: number;
          sillHeight: number;
          offsetX: number;
          style: string;
        };
        const col = JSON.stringify(node.material?.color ?? 0xf8fafc);
        const posLine = (node.relationships ?? []).some((r) => r.kind === 'hostedBy')
          ? `\n${v}.position.set(${p.offsetX}, ${p.sillHeight}, 0);`
          : '';
        return `const ${v} = new THREE.Mesh(new THREE.Architecture.WindowGeometry({width: ${p.width}, height: ${p.height}, style: ${JSON.stringify(p.style)}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.4}, metalness: ${node.material?.metalness ?? 0.1}}));${posLine}`;
      },
    },
    {
      type: 'interior.cabinet',
      typeVersion: 1,
      description: 'Parametric kitchen/millwork cabinet (THREE.Interior.CabinetGeometry)',
      fields: [
        {name: 'width', kind: 'number', default: 0.8, min: 0.2, max: 2.4, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.9, min: 0.3, max: 2.6, unit: 'm'},
        {name: 'depth', kind: 'number', default: 0.6, min: 0.2, max: 1.2, unit: 'm'},
        {name: 'doors', kind: 'integer', default: 2, min: 0, max: 4},
        {name: 'drawers', kind: 'integer', default: 1, min: 0, max: 6},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          width: number;
          height: number;
          depth: number;
          doors: number;
          drawers: number;
        };
        const geom = new THREE.Interior.CabinetGeometry({
          width: p.width,
          height: p.height,
          depth: p.depth,
          doors: p.doors,
          drawers: p.drawers,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0xb68b5e,
          roughness: node.material?.roughness ?? 0.6,
          metalness: node.material?.metalness ?? 0.05,
        });
        return new THREE.Mesh(geom, mat);
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          width: number;
          height: number;
          depth: number;
          doors: number;
          drawers: number;
        };
        const col = JSON.stringify(node.material?.color ?? 0xb68b5e);
        return `const ${v} = new THREE.Mesh(new THREE.Interior.CabinetGeometry({width: ${p.width}, height: ${p.height}, depth: ${p.depth}, doors: ${p.doors}, drawers: ${p.drawers}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.6}, metalness: ${node.material?.metalness ?? 0.05}}));`;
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

  constructor(documentId = 'doc_default', initialTypes?: readonly SemanticNodeTypeDefinition[]) {
    this.doc = {
      schemaVersion: 1,
      documentId,
      revision: 0,
      nodes: {},
      lightingStale: false,
    };
    for (const t of createCoreSemanticTypes()) {
      this.registry.set(t.type, t);
    }
    for (const t of createDomainSemanticTypes()) {
      this.registry.set(t.type, t);
    }
    if (initialTypes) {
      for (const t of initialTypes) this.registry.set(t.type, t);
    }
  }

  /** Registers a built-in or third-party parametric node type definition. */
  registerType(def: SemanticNodeTypeDefinition): void {
    if (!def.type || typeof def.type !== 'string') {
      throw new Error('SemanticDocumentStore.registerType: type name required');
    }
    this.registry.set(def.type, def);
  }

  describeType(typeName: string): Omit<SemanticNodeTypeDefinition, 'build' | 'emitScript'> | null {
    const def = this.registry.get(typeName);
    if (!def) return null;
    return {
      type: def.type,
      typeVersion: def.typeVersion,
      description: def.description,
      fields: deepClone(def.fields),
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
    for (const id of Object.keys(parsed.nodes)) {
      const n = parsed.nodes[id];
      const def = this.registry.get(n.type);
      if (!def) return this.fail('UNKNOWN_TYPE', `Unknown node type "${n.type}" on node "${id}"`);
      const norm = validateAndNormalizeProps(def, n.props ?? {});
      if (norm.error || !norm.props) {
        return this.fail('VALIDATION_ERROR', norm.error ?? `Invalid props on "${id}"`);
      }
      const tErr = validateTransform(n.transform);
      if (tErr) return this.fail('VALIDATION_ERROR', tErr);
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
      if (node.transform?.position) {
        obj.position.set(...node.transform.position);
      }
      if (node.transform?.rotation) {
        obj.rotation.set(...node.transform.rotation);
      }
      if (node.transform?.scale) {
        obj.scale.set(...node.transform.scale);
      }
      built.set(id, obj);

      // Apply containment, hosting, or attachment relationships
      const contain = (node.relationships ?? []).find(
        (r) => r.kind === 'containedBy' || r.kind === 'hostedBy',
      );
      const attachRel = (node.relationships ?? []).find((r) => r.kind === 'attachedTo');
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
    const ctx: SemanticBuildContext = {
      doc: this.doc,
      hostedChildrenOf: (parentId: string) =>
        Object.values(this.doc.nodes).filter((n) =>
          (n.relationships ?? []).some((r) => r.kind === 'hostedBy' && r.targetId === parentId),
        ),
    };
    const lines: string[] = [
      `// SemanticDocument "${this.doc.documentId}" rev=${this.doc.revision}`,
    ];
    const ordered = this.topologicalOrder();
    const varNames = new Map<string, string>();
    ordered.forEach((id, i) => varNames.set(id, `n_${i}`));

    for (const id of ordered) {
      const node = this.doc.nodes[id];
      const def = this.registry.get(node.type);
      if (!def?.emitScript) {
        throw new Error(`No script emitter registered for semantic type "${node.type}"`);
      }
      const v = varNames.get(id)!;
      lines.push(def.emitScript(ctx, node, v));
      lines.push(`${v}.name = ${JSON.stringify(node.id)};`);
      lines.push(
        `${v}.userData = Object.assign(${v}.userData || {}, ${JSON.stringify({
          semanticId: node.id,
          semanticType: node.type,
          ...(node.layer ? {layer: node.layer} : {}),
        })});`,
      );
      if (node.transform?.position) {
        lines.push(`${v}.position.set(${node.transform.position.join(', ')});`);
      }
      if (node.transform?.rotation) {
        lines.push(`${v}.rotation.set(${node.transform.rotation.join(', ')});`);
      }
      if (node.transform?.scale) {
        lines.push(`${v}.scale.set(${node.transform.scale.join(', ')});`);
      }
      const contain = (node.relationships ?? []).find(
        (r) => r.kind === 'containedBy' || r.kind === 'hostedBy',
      );
      const attachRel = (node.relationships ?? []).find((r) => r.kind === 'attachedTo');
      if (attachRel && varNames.has(attachRel.targetId)) {
        const tv = varNames.get(attachRel.targetId)!;
        const opts = JSON.stringify({
          ...(attachRel.oppose !== undefined ? {oppose: attachRel.oppose} : {}),
          ...(attachRel.rollDeg !== undefined ? {rollDeg: attachRel.rollDeg} : {}),
          ...(attachRel.offset !== undefined ? {offset: attachRel.offset} : {}),
        });
        lines.push(
          `THREE.Frames.attach(${v}, ${JSON.stringify(attachRel.childFrame ?? 'base')}, ${tv}, ${JSON.stringify(attachRel.parentFrame ?? 'top')}, ${opts});`,
        );
      } else if (contain && varNames.has(contain.targetId)) {
        lines.push(`${varNames.get(contain.targetId)!}.add(${v});`);
      } else {
        lines.push(`scene.add(${v});`);
      }
    }
    return lines.join('\n');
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
