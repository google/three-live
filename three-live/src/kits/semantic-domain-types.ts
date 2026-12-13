/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Layer 4 pluggable semantic domain-type packs for the first-party
 * parametric kits (`mechanical`, `architecture`, `interior`, `industrial`,
 * `science`, `landscape`). Kept separate from `semantic-document.ts` (Layer 3)
 * so core semantic document storage, transactions, and compilation have zero
 * static dependency on domain kits.
 */

import {
  isVec3,
  registerSemanticDomainPacks,
  safeJsonForScript,
  type SemanticBuildContext,
  type SemanticDocumentStore,
  type SemanticDomainPack,
  type SemanticNode,
  type SemanticNodeTypeDefinition,
} from '../semantic-document';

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

/** Built-in domain node types across Mechanical, Architecture, Interior, Industrial, and Science (Phases N5 & G8). */

/** Parametric semantic node types for the Mechanical domain kit. */
export function createMechanicalSemanticTypes(): SemanticNodeTypeDefinition[] {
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
  ];
}

/** Parametric semantic node types for the Architecture domain kit. */
export function createArchitectureSemanticTypes(): SemanticNodeTypeDefinition[] {
  return [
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
  ];
}

/** Parametric semantic node types for the Interior domain kit. */
export function createInteriorSemanticTypes(): SemanticNodeTypeDefinition[] {
  return [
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

/** Parametric semantic node types for the Industrial domain kit. */
export function createIndustrialSemanticTypes(): SemanticNodeTypeDefinition[] {
  return [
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
      endpointRouted: true,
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
  ];
}

/** Parametric semantic node types for the Science domain kit. */
export function createScienceSemanticTypes(): SemanticNodeTypeDefinition[] {
  return [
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
  ];
}

export const mechanicalSemanticPack: SemanticDomainPack = {
  name: 'mechanical',
  types: createMechanicalSemanticTypes(),
};

export const architectureSemanticPack: SemanticDomainPack = {
  name: 'architecture',
  types: createArchitectureSemanticTypes(),
};

export const interiorSemanticPack: SemanticDomainPack = {
  name: 'interior',
  types: createInteriorSemanticTypes(),
};

export const industrialSemanticPack: SemanticDomainPack = {
  name: 'industrial',
  types: createIndustrialSemanticTypes(),
};

export const scienceSemanticPack: SemanticDomainPack = {
  name: 'science',
  types: createScienceSemanticTypes(),
};

/** Parametric semantic node types for the Landscape domain kit (`landscape.tree`, `plantPatch`, `terrain`). */
export function createLandscapeSemanticTypes(): SemanticNodeTypeDefinition[] {
  const treeHabits = ['spreading', 'oval', 'columnar', 'conifer', 'multi-stem', 'palm'] as const;
  const plantKinds = ['shrub', 'grass', 'fern', 'groundcover'] as const;
  const detailLevels = ['low', 'medium', 'high'] as const;
  return [
    {
      type: 'landscape.tree',
      typeVersion: 1,
      description: 'Parametric seeded tree with instanced foliage (THREE.Landscape.createTree)',
      fields: [
        {name: 'habit', kind: 'enum', default: 'spreading', values: [...treeHabits]},
        {name: 'height', kind: 'number', default: 8.0, min: 0.8, max: 40.0, unit: 'm'},
        {name: 'spread', kind: 'number', default: 7.0, min: 0.3, max: 40.0, unit: 'm'},
        {name: 'trunkDiameter', kind: 'number', default: 0.45, min: 0.03, max: 3.0, unit: 'm'},
        {name: 'seed', kind: 'integer', default: 1, min: 1, max: 1000000},
        {name: 'detail', kind: 'enum', default: 'medium', values: [...detailLevels]},
        {name: 'foliage', kind: 'boolean', default: true},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          habit: string;
          height: number;
          spread: number;
          trunkDiameter: number;
          seed: number;
          detail: string;
          foliage: boolean;
        };
        return THREE.Landscape.createTree({
          habit: p.habit,
          height: p.height,
          spread: p.spread,
          trunkDiameter: p.trunkDiameter,
          seed: p.seed,
          detail: p.detail,
          foliage: p.foliage,
        });
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          habit: string;
          height: number;
          spread: number;
          trunkDiameter: number;
          seed: number;
          detail: string;
          foliage: boolean;
        };
        const opts = {
          habit: p.habit,
          height: p.height,
          spread: p.spread,
          trunkDiameter: p.trunkDiameter,
          seed: p.seed,
          detail: p.detail,
          foliage: p.foliage,
        };
        return `const ${v} = THREE.Landscape.createTree(${safeJsonForScript(opts)});`;
      },
    },
    {
      type: 'landscape.plantPatch',
      typeVersion: 1,
      description: 'Parametric instanced plant patch (THREE.Landscape.createPlantPatch)',
      fields: [
        {name: 'kind', kind: 'enum', default: 'shrub', values: [...plantKinds]},
        {name: 'radius', kind: 'number', default: 1.5, min: 0.15, max: 50.0, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.85, min: 0.03, max: 6.0, unit: 'm'},
        {name: 'spread', kind: 'number', default: 1.0, min: 0.05, max: 6.0, unit: 'm'},
        {name: 'count', kind: 'integer', default: 8, min: 1, max: 1024},
        {name: 'seed', kind: 'integer', default: 1, min: 1, max: 1000000},
        {name: 'detail', kind: 'enum', default: 'medium', values: [...detailLevels]},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          kind: string;
          radius: number;
          height: number;
          spread: number;
          count: number;
          seed: number;
          detail: string;
        };
        return THREE.Landscape.createPlantPatch({
          kind: p.kind,
          radius: p.radius,
          height: p.height,
          spread: p.spread,
          count: p.count,
          seed: p.seed,
          detail: p.detail,
        });
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          kind: string;
          radius: number;
          height: number;
          spread: number;
          count: number;
          seed: number;
          detail: string;
        };
        const opts = {
          kind: p.kind,
          radius: p.radius,
          height: p.height,
          spread: p.spread,
          count: p.count,
          seed: p.seed,
          detail: p.detail,
        };
        return `const ${v} = THREE.Landscape.createPlantPatch(${safeJsonForScript(opts)});`;
      },
    },
    {
      type: 'landscape.terrain',
      typeVersion: 1,
      description: 'Parametric walkable terrain heightfield (THREE.Landscape.TerrainGeometry)',
      fields: [
        {name: 'width', kind: 'number', default: 20.0, min: 0.5, max: 500.0, unit: 'm'},
        {name: 'depth', kind: 'number', default: 20.0, min: 0.5, max: 500.0, unit: 'm'},
        {name: 'segmentsX', kind: 'integer', default: 24, min: 1, max: 128},
        {name: 'segmentsZ', kind: 'integer', default: 24, min: 1, max: 128},
        {name: 'skirtDepth', kind: 'number', default: 0.6, min: 0.0, max: 50.0, unit: 'm'},
        {name: 'uvScale', kind: 'number', default: 2.0, min: 0.05, max: 100.0, unit: 'm'},
        {name: 'detail', kind: 'enum', default: 'medium', values: [...detailLevels]},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as {
          width: number;
          depth: number;
          segmentsX: number;
          segmentsZ: number;
          skirtDepth: number;
          uvScale: number;
          detail: string;
        };
        const geom = new THREE.Landscape.TerrainGeometry({
          width: p.width,
          depth: p.depth,
          segmentsX: p.segmentsX,
          segmentsZ: p.segmentsZ,
          skirtDepth: p.skirtDepth,
          uvScale: p.uvScale,
          detail: p.detail,
        });
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? 0x5c7a3e,
          roughness: node.material?.roughness ?? 0.92,
          metalness: node.material?.metalness ?? 0.0,
        });
        return new THREE.Mesh(geom, mat);
      },
      emitScript(_ctx, node, v) {
        const p = node.props as {
          width: number;
          depth: number;
          segmentsX: number;
          segmentsZ: number;
          skirtDepth: number;
          uvScale: number;
          detail: string;
        };
        const col = JSON.stringify(node.material?.color ?? 0x5c7a3e);
        const opts = {
          width: p.width,
          depth: p.depth,
          segmentsX: p.segmentsX,
          segmentsZ: p.segmentsZ,
          skirtDepth: p.skirtDepth,
          uvScale: p.uvScale,
          detail: p.detail,
        };
        return `const ${v} = new THREE.Mesh(new THREE.Landscape.TerrainGeometry(${safeJsonForScript(opts)}), new THREE.MeshStandardMaterial({color: ${col}, roughness: ${node.material?.roughness ?? 0.92}, metalness: ${node.material?.metalness ?? 0.0}}));`;
      },
    },
  ];
}

export const landscapeSemanticPack: SemanticDomainPack = {
  name: 'landscape',
  types: createLandscapeSemanticTypes(),
};

/** Parametric semantic node types for the Furniture domain kit (12 `furniture.*` types). */
export function createFurnitureSemanticTypes(): SemanticNodeTypeDefinition[] {
  const detailLevels = ['low', 'medium', 'high'] as const;
  const caseBases = ['legs', 'tapered-legs', 'sled', 'plinth', 'floating'] as const;
  const caseFronts = ['slab', 'shaker', 'fluted', 'slatted', 'glass', 'recessed-pull'] as const;
  const caseHw = ['none', 'knob', 'bar', 'edge', 'recessed'] as const;

  const makeMeshType = (
    type: string,
    ctor: string,
    description: string,
    fields: SemanticNodeTypeDefinition['fields'],
    pickOpts: (p: Record<string, unknown>) => Record<string, unknown>,
  ): SemanticNodeTypeDefinition => ({
    type,
    typeVersion: 1,
    description,
    fields,
    build(_ctx, node, THREE) {
      const opts = pickOpts(node.props as Record<string, unknown>);
      const geom = new THREE.Furniture[ctor](opts);
      const mats =
        typeof THREE.Furniture.materials === 'function'
          ? THREE.Furniture.materials(geom)
          : new THREE.MeshStandardMaterial({
              color: node.material?.color ?? 0xd8d1c4,
              roughness: node.material?.roughness ?? 0.72,
              metalness: node.material?.metalness ?? 0.05,
            });
      return new THREE.Mesh(geom, mats);
    },
    emitScript(_ctx, node, v) {
      const opts = pickOpts(node.props as Record<string, unknown>);
      return [
        `const ${v}_g = new THREE.Furniture.${ctor}(${safeJsonForScript(opts)});`,
        `const ${v} = new THREE.Mesh(${v}_g, THREE.Furniture.materials(${v}_g));`,
      ].join('\n');
    },
  });

  return [
    makeMeshType(
      'furniture.sofa',
      'SofaGeometry',
      'Parametric sofa / sectional / daybed (THREE.Furniture.SofaGeometry)',
      [
        {name: 'seats', kind: 'integer', default: 3, min: 1, max: 4},
        {name: 'width', kind: 'number', default: 2.18, min: 0.72, max: 4.2, unit: 'm'},
        {name: 'depth', kind: 'number', default: 0.92, min: 0.65, max: 1.35, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.82, min: 0.55, max: 1.15, unit: 'm'},
        {name: 'shape', kind: 'enum', default: 'straight', values: ['straight', 'l-left', 'l-right', 'daybed']},
        {name: 'arms', kind: 'enum', default: 'track', values: ['track', 'rolled', 'sloped', 'none']},
        {name: 'back', kind: 'enum', default: 'cushioned', values: ['cushioned', 'tight', 'tufted', 'low']},
        {name: 'legs', kind: 'enum', default: 'tapered', values: ['tapered', 'straight', 'sled', 'plinth']},
        {name: 'throwPillows', kind: 'integer', default: 2, min: 0, max: 4},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        seats: p.seats,
        width: p.width,
        depth: p.depth,
        height: p.height,
        shape: p.shape,
        arms: p.arms,
        back: p.back,
        legs: p.legs,
        throwPillows: p.throwPillows,
        detail: p.detail,
      }),
    ),
    makeMeshType(
      'furniture.loungeChair',
      'LoungeChairGeometry',
      'Parametric armchair, accent lounge chair, or chaise lounger (THREE.Furniture.LoungeChairGeometry)',
      [
        {name: 'type', kind: 'enum', default: 'armchair', values: ['armchair', 'accent', 'chaise']},
        {name: 'width', kind: 'number', default: 0.84, min: 0.58, max: 1.25, unit: 'm'},
        {name: 'depth', kind: 'number', default: 0.86, min: 0.65, max: 2.35, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.82, min: 0.55, max: 1.12, unit: 'm'},
        {name: 'arms', kind: 'enum', default: 'track', values: ['track', 'wood-open', 'sloped', 'none']},
        {name: 'legs', kind: 'enum', default: 'tapered', values: ['tapered', 'straight', 'sled', 'swivel']},
        {name: 'reclineDeg', kind: 'number', default: 14, min: 6, max: 65, unit: 'deg'},
        {name: 'ottoman', kind: 'boolean', default: false},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        type: p.type,
        width: p.width,
        depth: p.depth,
        height: p.height,
        arms: p.arms,
        legs: p.legs,
        reclineDeg: p.reclineDeg,
        ottoman: p.ottoman,
        detail: p.detail,
      }),
    ),
    makeMeshType(
      'furniture.bed',
      'BedGeometry',
      'Parametric bed with platform/panel/upholstered/canopy frame and bedding (THREE.Furniture.BedGeometry)',
      [
        {name: 'size', kind: 'enum', default: 'queen', values: ['twin', 'full', 'queen', 'king', 'cal-king']},
        {name: 'frame', kind: 'enum', default: 'platform', values: ['platform', 'panel', 'upholstered', 'canopy']},
        {name: 'headboard', kind: 'enum', default: 'panel', values: ['panel', 'upholstered', 'slatted', 'tufted', 'wingback', 'none']},
        {name: 'legs', kind: 'enum', default: 'recessed', values: ['recessed', 'tapered', 'straight', 'plinth']},
        {name: 'headboardHeight', kind: 'number', default: 1.12, min: 0.65, max: 2.4, unit: 'm'},
        {name: 'footboard', kind: 'boolean', default: false},
        {name: 'bedding', kind: 'boolean', default: true},
        {name: 'pillows', kind: 'integer', default: 2, min: 0, max: 4},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        size: p.size,
        frame: p.frame,
        headboard: p.headboard,
        legs: p.legs,
        headboardHeight: p.headboardHeight,
        footboard: p.footboard,
        bedding: p.bedding,
        pillows: p.pillows,
        detail: p.detail,
      }),
    ),
    makeMeshType(
      'furniture.nightstand',
      'NightstandGeometry',
      'Parametric bedside table / nightstand with top anchor frame (THREE.Furniture.NightstandGeometry)',
      [
        {name: 'width', kind: 'number', default: 0.56, min: 0.32, max: 0.95, unit: 'm'},
        {name: 'depth', kind: 'number', default: 0.44, min: 0.28, max: 0.70, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.56, min: 0.35, max: 0.85, unit: 'm'},
        {name: 'storage', kind: 'enum', default: 'two-drawer', values: ['drawer', 'two-drawer', 'drawer-shelf', 'open-shelf', 'door']},
        {name: 'base', kind: 'enum', default: 'tapered-legs', values: caseBases},
        {name: 'frontStyle', kind: 'enum', default: 'slab', values: caseFronts},
        {name: 'hardware', kind: 'enum', default: 'bar', values: caseHw},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        width: p.width,
        depth: p.depth,
        height: p.height,
        storage: p.storage,
        base: p.base,
        frontStyle: p.frontStyle,
        hardware: p.hardware,
        detail: p.detail,
      }),
    ),
    makeMeshType(
      'furniture.table',
      'TableGeometry',
      'Parametric dining, coffee, side, or console table (THREE.Furniture.TableGeometry)',
      [
        {name: 'width', kind: 'number', default: 1.80, min: 0.30, max: 4.20, unit: 'm'},
        {name: 'depth', kind: 'number', default: 0.95, min: 0.25, max: 2.20, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.75, min: 0.26, max: 1.15, unit: 'm'},
        {name: 'topShape', kind: 'enum', default: 'rectangle', values: ['rectangle', 'round', 'oval', 'racetrack']},
        {name: 'base', kind: 'enum', default: 'four-leg', values: ['four-leg', 'tapered-leg', 'pedestal', 'double-pedestal', 'trestle', 'sled', 'drum']},
        {name: 'apron', kind: 'boolean', default: true},
        {name: 'lowerShelf', kind: 'boolean', default: false},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        width: p.width,
        depth: p.depth,
        height: p.height,
        topShape: p.topShape,
        base: p.base,
        apron: p.apron,
        lowerShelf: p.lowerShelf,
        detail: p.detail,
      }),
    ),
    makeMeshType(
      'furniture.chair',
      'ChairGeometry',
      'Parametric dining or swivel/caster desk chair (THREE.Furniture.ChairGeometry)',
      [
        {name: 'width', kind: 'number', default: 0.48, min: 0.36, max: 0.72, unit: 'm'},
        {name: 'depth', kind: 'number', default: 0.52, min: 0.38, max: 0.72, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.82, min: 0.62, max: 1.18, unit: 'm'},
        {name: 'base', kind: 'enum', default: 'four-leg', values: ['four-leg', 'tapered-leg', 'cantilever', 'sled', 'swivel', 'caster-5star']},
        {name: 'back', kind: 'enum', default: 'crest', values: ['crest', 'spindle', 'slat', 'solid', 'wishbone', 'mesh']},
        {name: 'arms', kind: 'enum', default: 'none', values: ['none', 'open', 'closed', 't-arm']},
        {name: 'seat', kind: 'enum', default: 'upholstered', values: ['upholstered', 'wood', 'molded']},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        width: p.width,
        depth: p.depth,
        height: p.height,
        base: p.base,
        back: p.back,
        arms: p.arms,
        seat: p.seat,
        detail: p.detail,
      }),
    ),
    makeMeshType(
      'furniture.desk',
      'DeskGeometry',
      'Parametric work desk (panel, four-leg, trestle, pedestal, standing) (THREE.Furniture.DeskGeometry)',
      [
        {name: 'width', kind: 'number', default: 1.50, min: 0.80, max: 2.60, unit: 'm'},
        {name: 'depth', kind: 'number', default: 0.74, min: 0.48, max: 1.15, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.75, min: 0.64, max: 1.25, unit: 'm'},
        {name: 'base', kind: 'enum', default: 'panel', values: ['four-leg', 'panel', 'trestle', 'sled', 'pedestal-left', 'pedestal-right', 'pedestal-both', 'standing']},
        {name: 'drawers', kind: 'integer', default: 0, min: 0, max: 3},
        {name: 'modestyPanel', kind: 'boolean', default: false},
        {name: 'returnSide', kind: 'enum', default: 'none', values: ['none', 'left', 'right']},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        width: p.width,
        depth: p.depth,
        height: p.height,
        base: p.base,
        drawers: p.drawers,
        modestyPanel: p.modestyPanel,
        returnSide: p.returnSide,
        detail: p.detail,
      }),
    ),
    makeMeshType(
      'furniture.stool',
      'StoolGeometry',
      'Parametric counter, bar, or low stool (THREE.Furniture.StoolGeometry)',
      [
        {name: 'height', kind: 'number', default: 0.66, min: 0.36, max: 0.90, unit: 'm'},
        {name: 'base', kind: 'enum', default: 'pedestal', values: ['pedestal', 'four-leg', 'tapered-leg', 'sled']},
        {name: 'seatShape', kind: 'enum', default: 'round', values: ['round', 'saddle', 'square']},
        {name: 'back', kind: 'enum', default: 'low', values: ['none', 'low', 'mid']},
        {name: 'footrest', kind: 'enum', default: 'ring', values: ['ring', 'rail', 'none']},
        {name: 'cushion', kind: 'boolean', default: true},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        height: p.height,
        base: p.base,
        seatShape: p.seatShape,
        back: p.back,
        footrest: p.footrest,
        cushion: p.cushion,
        detail: p.detail,
      }),
    ),
    makeMeshType(
      'furniture.credenza',
      'CredenzaGeometry',
      'Parametric credenza / sideboard / media console (THREE.Furniture.CredenzaGeometry)',
      [
        {name: 'width', kind: 'number', default: 1.80, min: 0.90, max: 3.20, unit: 'm'},
        {name: 'depth', kind: 'number', default: 0.46, min: 0.30, max: 0.68, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.76, min: 0.45, max: 1.05, unit: 'm'},
        {name: 'bays', kind: 'integer', default: 3, min: 2, max: 6},
        {name: 'layout', kind: 'enum', default: 'doors', values: ['doors', 'drawers', 'doors-center-drawers', 'doors-open-shelf']},
        {name: 'base', kind: 'enum', default: 'tapered-legs', values: caseBases},
        {name: 'frontStyle', kind: 'enum', default: 'fluted', values: caseFronts},
        {name: 'hardware', kind: 'enum', default: 'bar', values: caseHw},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        width: p.width,
        depth: p.depth,
        height: p.height,
        bays: p.bays,
        layout: p.layout,
        base: p.base,
        frontStyle: p.frontStyle,
        hardware: p.hardware,
        detail: p.detail,
      }),
    ),
    makeMeshType(
      'furniture.rug',
      'RugGeometry',
      'Parametric grounded walkable area rug (THREE.Furniture.RugGeometry)',
      [
        {name: 'width', kind: 'number', default: 2.40, min: 0.50, max: 8.00, unit: 'm'},
        {name: 'depth', kind: 'number', default: 1.70, min: 0.40, max: 8.00, unit: 'm'},
        {name: 'thickness', kind: 'number', default: 0.016, min: 0.005, max: 0.045, unit: 'm'},
        {name: 'shape', kind: 'enum', default: 'rectangle', values: ['rectangle', 'round', 'oval', 'runner']},
        {name: 'border', kind: 'boolean', default: true},
        {name: 'fringe', kind: 'boolean', default: false},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        width: p.width,
        depth: p.depth,
        thickness: p.thickness,
        shape: p.shape,
        border: p.border,
        fringe: p.fringe,
        detail: p.detail,
      }),
    ),
    makeMeshType(
      'furniture.lamp',
      'LampGeometry',
      'Parametric freestanding table, floor, arc, or desk lamp (THREE.Furniture.LampGeometry)',
      [
        {name: 'mount', kind: 'enum', default: 'table', values: ['table', 'floor', 'arc', 'desk']},
        {name: 'height', kind: 'number', default: 0.56, min: 0.24, max: 2.60, unit: 'm'},
        {name: 'shadeRadius', kind: 'number', default: 0.16, min: 0.055, max: 0.42, unit: 'm'},
        {name: 'shade', kind: 'enum', default: 'drum', values: ['drum', 'empire', 'dome', 'globe', 'lantern', 'cone', 'cylinder']},
        {name: 'base', kind: 'enum', default: 'ceramic-vase', values: ['ceramic-vase', 'column', 'tripod', 'weighted-disc', 'block']},
        {name: 'lit', kind: 'boolean', default: true},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      (p) => ({
        mount: p.mount,
        height: p.height,
        shadeRadius: p.shadeRadius,
        shade: p.shade,
        base: p.base,
        lit: p.lit,
        detail: p.detail,
      }),
    ),
    {
      type: 'furniture.planter',
      typeVersion: 1,
      description: 'Parametric planter container delegating optional foliage to THREE.Landscape (THREE.Furniture.createPlanter)',
      fields: [
        {name: 'diameter', kind: 'number', default: 0.38, min: 0.14, max: 1.40, unit: 'm'},
        {name: 'height', kind: 'number', default: 0.42, min: 0.14, max: 1.20, unit: 'm'},
        {name: 'shape', kind: 'enum', default: 'cylinder', values: ['cylinder', 'tapered', 'bowl', 'cube', 'trough', 'fluted']},
        {name: 'stand', kind: 'enum', default: 'none', values: ['none', 'wood-cross', 'metal-ring', 'legs']},
        {name: 'saucer', kind: 'boolean', default: false},
        {name: 'soil', kind: 'boolean', default: true},
        {name: 'plant', kind: 'enum', default: 'none', values: ['none', 'shrub', 'fern', 'grass', 'groundcover', 'asset']},
        {name: 'detail', kind: 'enum', default: 'medium', values: detailLevels},
      ],
      build(_ctx, node, THREE) {
        const p = node.props as Record<string, unknown>;
        const opts: Record<string, unknown> = {
          diameter: p.diameter,
          height: p.height,
          shape: p.shape,
          stand: p.stand,
          saucer: p.saucer,
          soil: p.soil,
          detail: p.detail,
        };
        if (p.plant && p.plant !== 'none') {
          opts.plant = p.plant;
          return THREE.Furniture.createPlanter(opts);
        }
        const geom = new THREE.Furniture.PlanterGeometry(opts);
        return new THREE.Mesh(geom, THREE.Furniture.materials(geom));
      },
      emitScript(_ctx, node, v) {
        const p = node.props as Record<string, unknown>;
        const opts: Record<string, unknown> = {
          diameter: p.diameter,
          height: p.height,
          shape: p.shape,
          stand: p.stand,
          saucer: p.saucer,
          soil: p.soil,
          detail: p.detail,
        };
        if (p.plant && p.plant !== 'none') {
          opts.plant = p.plant;
          return `const ${v} = THREE.Furniture.createPlanter(${safeJsonForScript(opts)});`;
        }
        return [
          `const ${v}_g = new THREE.Furniture.PlanterGeometry(${safeJsonForScript(opts)});`,
          `const ${v} = new THREE.Mesh(${v}_g, THREE.Furniture.materials(${v}_g));`,
        ].join('\n');
      },
    },
  ];
}

export const furnitureSemanticPack: SemanticDomainPack = {
  name: 'furniture',
  types: createFurnitureSemanticTypes(),
};

/** All seven first-party Layer 4 semantic domain-type packs. */
export const STANDARD_SEMANTIC_DOMAIN_PACKS: readonly SemanticDomainPack[] = [
  mechanicalSemanticPack,
  architectureSemanticPack,
  interiorSemanticPack,
  industrialSemanticPack,
  scienceSemanticPack,
  landscapeSemanticPack,
  furnitureSemanticPack,
];

/** Returns fresh definitions for all first-party Layer 4 domain semantic node types combined. */
export function createDomainSemanticTypes(): SemanticNodeTypeDefinition[] {
  return [
    ...createMechanicalSemanticTypes(),
    ...createArchitectureSemanticTypes(),
    ...createInteriorSemanticTypes(),
    ...createIndustrialSemanticTypes(),
    ...createScienceSemanticTypes(),
    ...createLandscapeSemanticTypes(),
    ...createFurnitureSemanticTypes(),
  ];
}

/**
 * Atomically registers all seven first-party Layer 4 semantic domain packs into
 * `store` (when supplied) or globally via `registerSemanticDomainPacks()` so
 * subsequent `new SemanticDocumentStore(...)` instances include them
 * automatically.
 */
export function registerStandardSemanticDomainPacks(
  store?: SemanticDocumentStore,
): void {
  if (store) {
    for (const pack of STANDARD_SEMANTIC_DOMAIN_PACKS) {
      store.registerDomainPack(pack);
    }
  } else {
    registerSemanticDomainPacks(STANDARD_SEMANTIC_DOMAIN_PACKS);
  }
}
