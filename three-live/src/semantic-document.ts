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

function sanitizeComment(s: string): string {
  return s.replace(/[\r\n\u2028\u2029\x00-\x1f]+/g, ' ').replace(/<\//g, '<\\/');
}

function safeJsonForScript(v: unknown): string {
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

const PIPE_SIZES = ['DN25', 'DN40', 'DN50', 'DN80', 'DN100', 'DN150', 'DN200'] as const;
const MOL_PRESETS = [
  'water',
  'methane',
  'ammonia',
  'co2',
  'ethene',
  'benzene',
  'ethanol',
  'cyclohexane',
  'caffeine',
] as const;

// tslint:disable-next-line:no-any
function resolveWorldFramePoint(obj: any, frameName: string | undefined, threeNs: any): [number, number, number] {
  if (typeof obj.updateWorldMatrix === 'function') {
    obj.updateWorldMatrix(true, false);
  } else {
    obj.updateMatrixWorld(true);
  }
  const f = frameName
    ? (obj.geometry?.userData?.frames?.[frameName] ?? obj.userData?.frames?.[frameName])
    : undefined;
  const v =
    f && Array.isArray(f.position) && f.position.length === 3
      ? new threeNs.Vector3(f.position[0], f.position[1], f.position[2])
      : new threeNs.Vector3(0, 0, 0);
  v.applyMatrix4(obj.matrixWorld);
  return [v.x, v.y, v.z];
}

// tslint:disable-next-line:no-any
function worldToParentLocal(pt: [number, number, number], parentObj: any, threeNs: any): [number, number, number] {
  if (!parentObj) return pt;
  if (typeof parentObj.updateWorldMatrix === 'function') {
    parentObj.updateWorldMatrix(true, false);
  } else {
    parentObj.updateMatrixWorld(true);
  }
  const inv = parentObj.matrixWorld.clone().invert();
  const v = new threeNs.Vector3(pt[0], pt[1], pt[2]).applyMatrix4(inv);
  return [v.x, v.y, v.z];
}

function emitWorldFrameExpr(targetVar: string, frameName: string | undefined): string {
  const fKey = safeJsonForScript(frameName ?? '');
  return `(() => { scene.updateMatrixWorld(true); ${targetVar}.updateMatrixWorld(true); const _f = ${fKey} ? (${targetVar}.geometry?.userData?.frames?.[${fKey}] ?? ${targetVar}.userData?.frames?.[${fKey}]) : null; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4(${targetVar}.matrixWorld); return [_v.x, _v.y, _v.z]; })()`;
}

function emitWorldToParentLocalExpr(ptExpr: string, parentVar: string | undefined): string {
  if (!parentVar) return ptExpr;
  return `(() => { scene.updateMatrixWorld(true); ${parentVar}.updateMatrixWorld(true); const _inv = ${parentVar}.matrixWorld.clone().invert(); const _p = ${ptExpr}; const _v = new THREE.Vector3(_p[0], _p[1], _p[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; })()`;
}

function buildPipeWaypoints(
  start: [number, number, number],
  end: [number, number, number],
): Array<[number, number, number]> {
  const dx = Math.abs(end[0] - start[0]);
  const dy = Math.abs(end[1] - start[1]);
  const dz = Math.abs(end[2] - start[2]);
  const axesDiff = (dx > 1e-4 ? 1 : 0) + (dy > 1e-4 ? 1 : 0) + (dz > 1e-4 ? 1 : 0);
  if (axesDiff <= 1) {
    if (dx + dy + dz < 1e-4) {
      return [start, [start[0] + 0.5, start[1], start[2]]];
    }
    return [start, end];
  }
  const mid: [number, number, number] = [start[0], end[1], start[2]];
  if (dz > 1e-4 && dx > 1e-4) {
    return [start, mid, [end[0], end[1], start[2]], end];
  }
  return [start, mid, end];
}

function extractDatasetAtomIds(datasetNode: SemanticNode | undefined): string[] {
  if (!datasetNode) return [];
  const rawAtoms = datasetNode.dataset?.atoms;
  if (Array.isArray(rawAtoms) && rawAtoms.length > 0) {
    return rawAtoms.map((a, idx) => {
      const rec = a as Record<string, unknown>;
      if (typeof rec.id === 'string' && rec.id.trim()) return rec.id;
      const chain = typeof rec.chain === 'string' ? rec.chain : 'A';
      const resName = typeof rec.resName === 'string' ? rec.resName : 'MOL';
      const resSeq = typeof rec.resSeq === 'number' ? rec.resSeq : 1;
      const atomName =
        typeof rec.atomName === 'string'
          ? rec.atomName
          : `${typeof rec.element === 'string' ? rec.element : 'C'}${idx + 1}`;
      return `${chain}:${resName}${resSeq}:${atomName}`;
    });
  }
  const preset = String(datasetNode.props?.preset ?? 'ethanol');
  const sid = String(datasetNode.props?.structureId ?? datasetNode.id);
  const presetCounts: Record<string, number> = {
    water: 3,
    methane: 5,
    ammonia: 4,
    co2: 3,
    ethene: 6,
    benzene: 12,
    ethanol: 9,
    cyclohexane: 18,
    caffeine: 24,
  };
  const count = presetCounts[preset] ?? 9;
  return Array.from({length: count}, (_, i) => `${sid}:${preset}:A${i + 1}`);
}

function findDatasetNode(ctx: SemanticBuildContext, node: SemanticNode): SemanticNode | undefined {
  for (const rel of node.relationships ?? []) {
    const target = ctx.doc.nodes[rel.targetId];
    if (target && target.type === 'science.moleculeDataset') return target;
  }
  return undefined;
}

/** Built-in domain node types across Mechanical, Architecture, Interior, Industrial, Science, and Electronics (Phases N5 & G8). */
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
    // --- Industrial (Phase G8) ---
    {
      type: 'industrial.pump',
      typeVersion: 1,
      description: 'Parametric centrifugal process pump (THREE.Industrial.CentrifugalPumpGeometry)',
      fields: [
        {name: 'suctionSize', kind: 'enum', default: 'DN80', values: PIPE_SIZES},
        {name: 'dischargeSize', kind: 'enum', default: 'DN50', values: PIPE_SIZES},
        {name: 'motorPowerKw', kind: 'number', default: 7.5, min: 0.5, max: 500, unit: 'kW'},
        {name: 'casingRadius', kind: 'number', default: 0.18, min: 0.05, max: 1.5, unit: 'm'},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          suctionSize: string;
          dischargeSize: string;
          motorPowerKw: number;
          casingRadius: number;
        };
        const geom = new THREE.Industrial.CentrifugalPumpGeometry({
          suctionSize: p.suctionSize,
          dischargeSize: p.dischargeSize,
          motorPowerKw: p.motorPowerKw,
          casingRadius: p.casingRadius,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0x2563eb,
          roughness: node.material?.roughness ?? 0.4,
          metalness: node.material?.metalness ?? 0.65,
        });
        return new THREE.Mesh(geom, mat);
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          suctionSize: string;
          dischargeSize: string;
          motorPowerKw: number;
          casingRadius: number;
        };
        const col = JSON.stringify(node.material?.color ?? 0x2563eb);
        return `const ${v} = new THREE.Mesh(new THREE.Industrial.CentrifugalPumpGeometry({suctionSize: ${JSON.stringify(p.suctionSize)}, dischargeSize: ${JSON.stringify(p.dischargeSize)}, motorPowerKw: ${p.motorPowerKw}, casingRadius: ${p.casingRadius}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.4}, metalness: ${node.material?.metalness ?? 0.65}}));`;
      },
    },
    {
      type: 'industrial.valve',
      typeVersion: 1,
      description: 'Parametric process isolation/control valve (THREE.Industrial.ValveGeometry)',
      fields: [
        {
          name: 'kind',
          kind: 'enum',
          default: 'butterfly',
          values: ['gate-handwheel', 'ball-lever', 'butterfly', 'pneumatic-control', 'check'],
        },
        {name: 'size', kind: 'enum', default: 'DN50', values: PIPE_SIZES},
        {name: 'openFraction', kind: 'number', default: 0.5, min: 0, max: 1},
        {name: 'includeActuator', kind: 'boolean', default: true},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          kind: string;
          size: string;
          openFraction: number;
          includeActuator: boolean;
        };
        const geom = new THREE.Industrial.ValveGeometry({
          kind: p.kind,
          size: p.size,
          openFraction: p.openFraction,
          includeActuator: p.includeActuator,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0xdc2626,
          roughness: node.material?.roughness ?? 0.4,
          metalness: node.material?.metalness ?? 0.6,
        });
        return new THREE.Mesh(geom, mat);
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          kind: string;
          size: string;
          openFraction: number;
          includeActuator: boolean;
        };
        const col = JSON.stringify(node.material?.color ?? 0xdc2626);
        return `const ${v} = new THREE.Mesh(new THREE.Industrial.ValveGeometry({kind: ${JSON.stringify(p.kind)}, size: ${JSON.stringify(p.size)}, openFraction: ${p.openFraction}, includeActuator: ${p.includeActuator}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.4}, metalness: ${node.material?.metalness ?? 0.6}}));`;
      },
    },
    {
      type: 'industrial.pipeRun',
      typeVersion: 1,
      description: 'Parametric process pipe run whose endpoints follow connected pump/valve frames',
      fields: [
        {name: 'size', kind: 'enum', default: 'DN50', values: PIPE_SIZES},
        {name: 'startPoint', kind: 'vec3', default: [0, 0.4, 0], unit: 'm'},
        {name: 'endPoint', kind: 'vec3', default: [1.5, 0.4, 0], unit: 'm'},
        {name: 'bendRadius', kind: 'number', default: 0.15, min: 0.02, max: 2.0, unit: 'm'},
        {name: 'flangedEnds', kind: 'boolean', default: true},
      ],
      build(ctx, node, THREE) {
        const p = node.props as {
          size: string;
          startPoint: [number, number, number];
          endPoint: [number, number, number];
          bendRadius: number;
          flangedEnds: boolean;
        };
        let start: [number, number, number] = [...p.startPoint];
        let end: [number, number, number] = [...p.endPoint];
        let hasAttached = false;
        for (const rel of node.relationships ?? []) {
          if (rel.kind !== 'attachedTo') continue;
          const targetObj = ctx.builtObjects?.get(rel.targetId);
          if (!targetObj) continue;
          const cf = rel.childFrame ?? 'start';
          if (cf === 'start' || cf === 'inlet') {
            start = resolveWorldFramePoint(targetObj, rel.parentFrame ?? 'discharge', THREE);
            hasAttached = true;
          } else if (cf === 'end' || cf === 'outlet') {
            end = resolveWorldFramePoint(targetObj, rel.parentFrame ?? 'inlet', THREE);
            hasAttached = true;
          }
        }
        const containRel = (node.relationships ?? []).find(
          (r) => r.kind === 'containedBy' || r.kind === 'hostedBy',
        );
        const parentObj = containRel ? ctx.builtObjects?.get(containRel.targetId) : undefined;
        const localStart = hasAttached ? worldToParentLocal(start, parentObj, THREE) : start;
        const localEnd = hasAttached ? worldToParentLocal(end, parentObj, THREE) : end;
        const waypoints = buildPipeWaypoints(localStart, localEnd);
        const geom = new THREE.Industrial.PipeRunGeometry({
          size: p.size,
          waypoints,
          bendRadius: p.bendRadius,
          flangedEnds: p.flangedEnds,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0x94a3b8,
          roughness: node.material?.roughness ?? 0.35,
          metalness: node.material?.metalness ?? 0.75,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.userData = {endpoints: {start, end}};
        return mesh;
      },
      emitScript(ctx, node, v) {
        const p = node.props as {
          size: string;
          startPoint: [number, number, number];
          endPoint: [number, number, number];
          bendRadius: number;
          flangedEnds: boolean;
        };
        let startExpr = safeJsonForScript(p.startPoint);
        let endExpr = safeJsonForScript(p.endPoint);
        let hasAttached = false;
        for (const rel of node.relationships ?? []) {
          if (rel.kind !== 'attachedTo') continue;
          const tv = ctx.varNames?.get(rel.targetId);
          if (!tv) continue;
          const cf = rel.childFrame ?? 'start';
          if (cf === 'start' || cf === 'inlet') {
            startExpr = emitWorldFrameExpr(tv, rel.parentFrame ?? 'discharge');
            hasAttached = true;
          } else if (cf === 'end' || cf === 'outlet') {
            endExpr = emitWorldFrameExpr(tv, rel.parentFrame ?? 'inlet');
            hasAttached = true;
          }
        }
        const containRel = (node.relationships ?? []).find(
          (r) => r.kind === 'containedBy' || r.kind === 'hostedBy',
        );
        const parentVar = containRel ? ctx.varNames?.get(containRel.targetId) : undefined;
        const col = safeJsonForScript(node.material?.color ?? 0x94a3b8);
        const l0 = hasAttached ? emitWorldToParentLocalExpr(`${v}_p0`, parentVar) : `${v}_p0`;
        const l1 = hasAttached ? emitWorldToParentLocalExpr(`${v}_p1`, parentVar) : `${v}_p1`;
        return [
          `const ${v}_p0 = ${startExpr};`,
          `const ${v}_p1 = ${endExpr};`,
          `const ${v}_wp = (() => { const a = ${l0}, b = ${l1}; const dx = Math.abs(b[0]-a[0]), dy = Math.abs(b[1]-a[1]), dz = Math.abs(b[2]-a[2]); const d = (dx>1e-4?1:0)+(dy>1e-4?1:0)+(dz>1e-4?1:0); if (d<=1) return (dx+dy+dz<1e-4)?[a,[a[0]+0.5,a[1],a[2]]]:[a,b]; const m=[a[0],b[1],a[2]]; return (dx>1e-4&&dz>1e-4)?[a,m,[b[0],b[1],a[2]],b]:[a,m,b]; })();`,
          `const ${v} = new THREE.Mesh(new THREE.Industrial.PipeRunGeometry({size: ${safeJsonForScript(p.size)}, waypoints: ${v}_wp, bendRadius: ${p.bendRadius}, flangedEnds: ${p.flangedEnds}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.35}, metalness: ${node.material?.metalness ?? 0.75}}));`,
          `${v}.userData = {endpoints: {start: ${v}_p0, end: ${v}_p1}};`,
        ].join('\n');
      },
    },
    {
      type: 'industrial.conveyor',
      typeVersion: 1,
      description: 'Parametric roller or belt conveyor (THREE.Industrial.ConveyorGeometry)',
      fields: [
        {name: 'kind', kind: 'enum', default: 'belt', values: ['roller', 'belt']},
        {name: 'length', kind: 'number', default: 3.0, min: 0.5, max: 30, unit: 'm'},
        {name: 'width', kind: 'number', default: 0.6, min: 0.15, max: 3.0, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.82, min: 0.2, max: 3.0, unit: 'm'},
        {name: 'sideGuides', kind: 'boolean', default: true},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          kind: string;
          length: number;
          width: number;
          height: number;
          sideGuides: boolean;
        };
        const geom = new THREE.Industrial.ConveyorGeometry({
          kind: p.kind,
          length: p.length,
          width: p.width,
          height: p.height,
          sideGuides: p.sideGuides,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0x475569,
          roughness: node.material?.roughness ?? 0.45,
          metalness: node.material?.metalness ?? 0.6,
        });
        return new THREE.Mesh(geom, mat);
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          kind: string;
          length: number;
          width: number;
          height: number;
          sideGuides: boolean;
        };
        const col = JSON.stringify(node.material?.color ?? 0x475569);
        return `const ${v} = new THREE.Mesh(new THREE.Industrial.ConveyorGeometry({kind: ${JSON.stringify(p.kind)}, length: ${p.length}, width: ${p.width}, height: ${p.height}, sideGuides: ${p.sideGuides}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.45}, metalness: ${node.material?.metalness ?? 0.6}}));`;
      },
    },
    // --- Science (Phase G8) ---
    {
      type: 'science.moleculeDataset',
      typeVersion: 1,
      description: 'Molecular dataset anchor holding stable atom IDs shared across representations',
      fields: [
        {name: 'preset', kind: 'enum', default: 'ethanol', values: MOL_PRESETS},
        {name: 'structureId', kind: 'string', default: 'MOL-1'},
        {name: 'scale', kind: 'number', default: 0.1, min: 0.005, max: 5.0},
      ],
      build(_ctx, node, THREE) {
        const grp = new THREE.Group();
        const atomIds = extractDatasetAtomIds(node);
        grp.userData = {
          structureId: node.props.structureId,
          preset: node.props.preset,
          atomIds,
        };
        return grp;
      },
      emitScript(_ctx, node, v) {
        const atomIds = extractDatasetAtomIds(node);
        return `const ${v} = new THREE.Group();\n${v}.userData = ${JSON.stringify({
          structureId: node.props.structureId,
          preset: node.props.preset,
          atomIds,
        })};`;
      },
    },
    {
      type: 'science.representation',
      typeVersion: 1,
      description: 'Switchable molecular representation (ball-and-stick/space-filling/licorice/ribbon) preserving atom IDs',
      fields: [
        {
          name: 'style',
          kind: 'enum',
          default: 'ball-and-stick',
          values: ['ball-and-stick', 'space-filling', 'licorice', 'ribbon'],
        },
        {name: 'colorScheme', kind: 'enum', default: 'cpk', values: ['cpk', 'secondary', 'spectrum']},
        {name: 'scale', kind: 'number', default: 0.1, min: 0.005, max: 5.0},
      ],
      build(ctx, node, THREE) {
        const p = node.props as {style: string; colorScheme: string; scale: number};
        const ds = findDatasetNode(ctx, node);
        const atomIds = extractDatasetAtomIds(ds);
        const dsAtoms = Array.isArray(ds?.dataset?.atoms) ? ds!.dataset!.atoms : null;
        const dsBonds = Array.isArray(ds?.dataset?.bonds) ? ds!.dataset!.bonds : null;
        const dsCa = Array.isArray(ds?.dataset?.caPoints) ? ds!.dataset!.caPoints : null;
        const dsSpans = Array.isArray(ds?.dataset?.spans) ? ds!.dataset!.spans : null;
        const scale = p.scale;

        if (p.style === 'ribbon') {
          const validCa = (dsCa ?? []).filter((pt): pt is [number, number, number] => isVec3(pt));
          const validAtomPts = (dsAtoms ?? [])
            .map((a) => (a && typeof a === 'object' ? (a as {position?: unknown}).position : null))
            .filter((pt): pt is [number, number, number] => isVec3(pt));
          const fallbackPts: Array<[number, number, number]> =
            validCa.length >= 2
              ? validCa
              : validAtomPts.length >= 2
                ? validAtomPts
                : [
                    [-3, 0, 0],
                    [-1.5, 1.2, 0.8],
                    [0, 0.2, 1.6],
                    [1.5, -1.1, 0.8],
                    [3, 0, 0],
                  ];
          const ribbonColorScheme = p.colorScheme === 'cpk' ? 'spectrum' : p.colorScheme;
          const geom = new THREE.Science.RibbonGeometry({
            points: fallbackPts,
            ...(dsSpans && dsSpans.length > 0 ? {spans: dsSpans} : {}),
            scale,
            colorScheme: ribbonColorScheme,
          });
          const mat = new THREE.MeshStandardMaterial({
            color: node.material?.color ?? 0xffffff,
            vertexColors: true,
            roughness: node.material?.roughness ?? 0.42,
            metalness: node.material?.metalness ?? 0.15,
          });
          const mesh = new THREE.Mesh(geom, mat);
          mesh.userData = {
            style: 'ribbon',
            datasetId: ds?.id ?? null,
            atomIds,
          };
          return mesh;
        }

        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0xffffff,
          roughness: node.material?.roughness ?? 0.35,
          metalness: node.material?.metalness ?? 0.1,
        });
        const molOpts: Record<string, unknown> = {
          name: node.id,
          style: p.style,
          scale,
          sphereSegments: 10,
          ...(node.layer ? {layer: node.layer} : {}),
        };
        if (dsAtoms && dsAtoms.length > 0) {
          molOpts.atoms = dsAtoms;
          if (dsBonds) molOpts.bonds = dsBonds;
        } else {
          molOpts.preset = String(ds?.props?.preset ?? 'ethanol');
        }
        const grp = THREE.Science.createMoleculeGroup(molOpts, {atom: mat, bond: mat});
        grp.userData = {
          ...(grp.userData ?? {}),
          style: p.style,
          datasetId: ds?.id ?? null,
          atomIds,
        };
        return grp;
      },
      emitScript(ctx, node, v) {
        const p = node.props as {style: string; colorScheme: string; scale: number};
        const ds = findDatasetNode(ctx, node);
        const atomIds = extractDatasetAtomIds(ds);
        const dsAtoms = Array.isArray(ds?.dataset?.atoms) ? ds!.dataset!.atoms : null;
        const dsBonds = Array.isArray(ds?.dataset?.bonds) ? ds!.dataset!.bonds : null;
        const dsCa = Array.isArray(ds?.dataset?.caPoints) ? ds!.dataset!.caPoints : null;
        const dsSpans = Array.isArray(ds?.dataset?.spans) ? ds!.dataset!.spans : null;
        const scale = p.scale;
        const col = safeJsonForScript(node.material?.color ?? 0xffffff);

        if (p.style === 'ribbon') {
          const validCa = (dsCa ?? []).filter((pt): pt is [number, number, number] => isVec3(pt));
          const validAtomPts = (dsAtoms ?? [])
            .map((a) => (a && typeof a === 'object' ? (a as {position?: unknown}).position : null))
            .filter((pt): pt is [number, number, number] => isVec3(pt));
          const pts =
            validCa.length >= 2
              ? validCa
              : validAtomPts.length >= 2
                ? validAtomPts
                : [
                    [-3, 0, 0],
                    [-1.5, 1.2, 0.8],
                    [0, 0.2, 1.6],
                    [1.5, -1.1, 0.8],
                    [3, 0, 0],
                  ];
          const ribbonScheme = p.colorScheme === 'cpk' ? 'spectrum' : p.colorScheme;
          const opts = {
            points: pts,
            ...(dsSpans && dsSpans.length > 0 ? {spans: dsSpans} : {}),
            scale,
            colorScheme: ribbonScheme,
          };
          return [
            `const ${v} = new THREE.Mesh(new THREE.Science.RibbonGeometry(${JSON.stringify(opts)}), new THREE.MeshStandardMaterial({color: ${col}, vertexColors: true, roughness: ${node.material?.roughness ?? 0.42}, metalness: ${node.material?.metalness ?? 0.15}}));`,
            `${v}.userData = Object.assign(${v}.userData || {}, ${JSON.stringify({style: 'ribbon', datasetId: ds?.id ?? null, atomIds})});`,
          ].join('\n');
        }
        const molOpts: Record<string, unknown> = {
          name: node.id,
          style: p.style,
          scale,
          sphereSegments: 10,
          ...(node.layer ? {layer: node.layer} : {}),
          ...(dsAtoms && dsAtoms.length > 0
            ? {atoms: dsAtoms, ...(dsBonds ? {bonds: dsBonds} : {})}
            : {preset: String(ds?.props?.preset ?? 'ethanol')}),
        };
        return [
          `const ${v}_mat = new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.35}, metalness: ${node.material?.metalness ?? 0.1}});`,
          `const ${v} = THREE.Science.createMoleculeGroup(${JSON.stringify(molOpts)}, {atom: ${v}_mat, bond: ${v}_mat});`,
          `${v}.userData = Object.assign(${v}.userData || {}, ${JSON.stringify({style: p.style, datasetId: ds?.id ?? null, atomIds})});`,
        ].join('\n');
      },
    },
    {
      type: 'science.scalarField',
      typeVersion: 1,
      description: 'Parametric 3D scalar isosurface field (THREE.Science.IsoSurfaceGeometry)',
      fields: [
        {
          name: 'preset',
          kind: 'enum',
          default: 'gyroid',
          values: ['gyroid', 'schwarz-p', 'schwarz-d', 'pi-orbital', 'sp3-hybrid', 'dipole-potential'],
        },
        {name: 'isoLevel', kind: 'number', default: 0, min: -10, max: 10},
        {name: 'resolution', kind: 'integer', default: 14, min: 8, max: 48},
        {name: 'bounds', kind: 'number', default: 1.0, min: 0.1, max: 20, unit: 'm'},
        {
          name: 'colormap',
          kind: 'enum',
          default: 'viridis',
          values: ['viridis', 'plasma', 'turbo', 'coolwarm', 'plddt', 'spectrum'],
        },
        {name: 'unit', kind: 'string', default: ''},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          preset: string;
          isoLevel: number;
          resolution: number;
          bounds: number;
          colormap: string;
          unit: string;
        };
        const geom = new THREE.Science.IsoSurfaceGeometry({
          preset: p.preset,
          isoLevel: p.isoLevel,
          resolution: p.resolution,
          bounds: p.bounds,
          colormap: p.colormap,
          ...(p.unit ? {unit: p.unit} : {}),
          vertexColors: true,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0xffffff,
          vertexColors: true,
          roughness: node.material?.roughness ?? 0.45,
          metalness: node.material?.metalness ?? 0.1,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.userData = {
          colormap: p.colormap,
          ...(p.unit ? {unit: p.unit} : {}),
        };
        return mesh;
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          preset: string;
          isoLevel: number;
          resolution: number;
          bounds: number;
          colormap: string;
          unit: string;
        };
        const col = JSON.stringify(node.material?.color ?? 0xffffff);
        const opts = {
          preset: p.preset,
          isoLevel: p.isoLevel,
          resolution: p.resolution,
          bounds: p.bounds,
          colormap: p.colormap,
          ...(p.unit ? {unit: p.unit} : {}),
          vertexColors: true,
        };
        const sfMeta = {colormap: p.colormap, ...(p.unit ? {unit: p.unit} : {})};
        return `const ${v} = new THREE.Mesh(new THREE.Science.IsoSurfaceGeometry(${safeJsonForScript(opts)}), new THREE.MeshStandardMaterial({color: ${col}, vertexColors: true, roughness: ${node.material?.roughness ?? 0.45}, metalness: ${node.material?.metalness ?? 0.1}}));\n${v}.userData = ${safeJsonForScript(sfMeta)};`;
      },
    },
    // --- Electronics (Phase G8) ---
    {
      type: 'electronics.pcbBoard',
      typeVersion: 1,
      description: 'Parametric FR4 printed circuit board (THREE.Electronics.PcbBoardGeometry)',
      fields: [
        {name: 'width', kind: 'number', default: 0.095, min: 0.01, max: 1.0, unit: 'm'},
        {name: 'depth', kind: 'number', default: 0.07, min: 0.01, max: 1.0, unit: 'm'},
        {name: 'thickness', kind: 'number', default: 0.0016, min: 0.0004, max: 0.01, unit: 'm'},
        {name: 'cornerRadius', kind: 'number', default: 0.002, min: 0, max: 0.05, unit: 'm'},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          width: number;
          depth: number;
          thickness: number;
          cornerRadius: number;
        };
        const geom = new THREE.Electronics.PcbBoardGeometry({
          width: p.width,
          depth: p.depth,
          thickness: p.thickness,
          cornerRadius: p.cornerRadius,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0x15803d,
          roughness: node.material?.roughness ?? 0.55,
          metalness: node.material?.metalness ?? 0.15,
        });
        return new THREE.Mesh(geom, mat);
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          width: number;
          depth: number;
          thickness: number;
          cornerRadius: number;
        };
        const col = JSON.stringify(node.material?.color ?? 0x15803d);
        return `const ${v} = new THREE.Mesh(new THREE.Electronics.PcbBoardGeometry({width: ${p.width}, depth: ${p.depth}, thickness: ${p.thickness}, cornerRadius: ${p.cornerRadius}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.55}, metalness: ${node.material?.metalness ?? 0.15}}));`;
      },
    },
    {
      type: 'electronics.connector',
      typeVersion: 1,
      description: 'Parametric PCB connector with designator and net (THREE.Electronics.ConnectorGeometry)',
      fields: [
        {
          name: 'kind',
          kind: 'enum',
          default: 'jst-xh',
          values: [
            'usb-c',
            'usb-a',
            'rj45',
            'barrel-jack',
            'sma',
            'terminal-block',
            'hdmi',
            'microsd',
            'jst-xh',
          ],
        },
        {name: 'poles', kind: 'integer', default: 4, min: 2, max: 16},
        {name: 'designator', kind: 'string', default: 'J1'},
        {name: 'net', kind: 'string', default: 'SIG'},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {kind: string; poles: number; designator: string; net: string};
        const geom = new THREE.Electronics.ConnectorGeometry({kind: p.kind, poles: p.poles});
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0xe2e8f0,
          roughness: node.material?.roughness ?? 0.45,
          metalness: node.material?.metalness ?? 0.35,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.userData = {designator: p.designator, net: p.net};
        return mesh;
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {kind: string; poles: number; designator: string; net: string};
        const col = JSON.stringify(node.material?.color ?? 0xe2e8f0);
        return `const ${v} = new THREE.Mesh(new THREE.Electronics.ConnectorGeometry({kind: ${JSON.stringify(p.kind)}, poles: ${p.poles}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.45}, metalness: ${node.material?.metalness ?? 0.35}}));\n${v}.userData = {designator: ${JSON.stringify(p.designator)}, net: ${JSON.stringify(p.net)}};`;
      },
    },
    {
      type: 'electronics.wire',
      typeVersion: 1,
      description: 'Parametric jumper/harness wire whose endpoints follow connected connectors while preserving net',
      fields: [
        {name: 'from', kind: 'vec3', default: [0, 0.002, 0], unit: 'm'},
        {name: 'to', kind: 'vec3', default: [0.03, 0.002, 0], unit: 'm'},
        {name: 'archHeight', kind: 'number', default: 0.01, min: 0, max: 0.2, unit: 'm'},
        {name: 'radius', kind: 'number', default: 0.0005, min: 0.0001, max: 0.01, unit: 'm'},
        {name: 'net', kind: 'string', default: 'SIG'},
      ],
      build(ctx, node, THREE) {
        const p = node.props as {
          from: [number, number, number];
          to: [number, number, number];
          archHeight: number;
          radius: number;
          net: string;
        };
        let fromPt: [number, number, number] = [...p.from];
        let toPt: [number, number, number] = [...p.to];
        let hasAttached = false;
        for (const rel of node.relationships ?? []) {
          if (rel.kind !== 'attachedTo') continue;
          const targetObj = ctx.builtObjects?.get(rel.targetId);
          if (!targetObj) continue;
          const cf = rel.childFrame ?? 'start';
          if (cf === 'start' || cf === 'from') {
            fromPt = resolveWorldFramePoint(targetObj, rel.parentFrame ?? 'mate', THREE);
            hasAttached = true;
          } else if (cf === 'end' || cf === 'to') {
            toPt = resolveWorldFramePoint(targetObj, rel.parentFrame ?? 'mate', THREE);
            hasAttached = true;
          }
        }
        const containRel = (node.relationships ?? []).find(
          (r) => r.kind === 'containedBy' || r.kind === 'hostedBy',
        );
        const parentObj = containRel ? ctx.builtObjects?.get(containRel.targetId) : undefined;
        const localFrom = hasAttached ? worldToParentLocal(fromPt, parentObj, THREE) : fromPt;
        const localTo = hasAttached ? worldToParentLocal(toPt, parentObj, THREE) : toPt;
        const geom = new THREE.Electronics.WireHarnessGeometry({
          from: localFrom,
          to: localTo,
          archHeight: p.archHeight,
          radius: p.radius,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0xef4444,
          roughness: node.material?.roughness ?? 0.5,
          metalness: node.material?.metalness ?? 0.1,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.userData = {net: p.net, endpoints: {from: fromPt, to: toPt}};
        return mesh;
      },
      emitScript(ctx, node, v) {
        const p = node.props as {
          from: [number, number, number];
          to: [number, number, number];
          archHeight: number;
          radius: number;
          net: string;
        };
        let fromExpr = safeJsonForScript(p.from);
        let toExpr = safeJsonForScript(p.to);
        let hasAttached = false;
        for (const rel of node.relationships ?? []) {
          if (rel.kind !== 'attachedTo') continue;
          const tv = ctx.varNames?.get(rel.targetId);
          if (!tv) continue;
          const cf = rel.childFrame ?? 'start';
          if (cf === 'start' || cf === 'from') {
            fromExpr = emitWorldFrameExpr(tv, rel.parentFrame ?? 'mate');
            hasAttached = true;
          } else if (cf === 'end' || cf === 'to') {
            toExpr = emitWorldFrameExpr(tv, rel.parentFrame ?? 'mate');
            hasAttached = true;
          }
        }
        const containRel = (node.relationships ?? []).find(
          (r) => r.kind === 'containedBy' || r.kind === 'hostedBy',
        );
        const parentVar = containRel ? ctx.varNames?.get(containRel.targetId) : undefined;
        const col = safeJsonForScript(node.material?.color ?? 0xef4444);
        const la = hasAttached ? emitWorldToParentLocalExpr(`${v}_a`, parentVar) : `${v}_a`;
        const lb = hasAttached ? emitWorldToParentLocalExpr(`${v}_b`, parentVar) : `${v}_b`;
        return [
          `const ${v}_a = ${fromExpr};`,
          `const ${v}_b = ${toExpr};`,
          `const ${v} = new THREE.Mesh(new THREE.Electronics.WireHarnessGeometry({from: ${la}, to: ${lb}, archHeight: ${p.archHeight}, radius: ${p.radius}}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.5}, metalness: ${node.material?.metalness ?? 0.1}}));`,
          `${v}.userData = {net: ${safeJsonForScript(p.net)}, endpoints: {from: ${v}_a, to: ${v}_b}};`,
        ].join('\n');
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
      const isEndpointRouted =
        node.type === 'industrial.pipeRun' || node.type === 'electronics.wire';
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
      const isEndpointRouted =
        node.type === 'industrial.pipeRun' || node.type === 'electronics.wire';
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
