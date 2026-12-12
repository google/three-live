#!/usr/bin/env node
// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0

/**
 * @fileoverview Host-side tscircuit / Circuit JSON -> `.glb` adapter
 * (`adapters/tscircuit-to-glb.mjs`).
 *
 * Strictly host-side / CLI: NEVER bundled into `three-live` core, kits, or the
 * sandbox. Supports two modes:
 * 1. Zero-dependency Circuit JSON -> watertight multi-layer `.glb` (default,
 *    100% offline/hermetic for CI & local builds).
 * 2. Optional `--base-glb` / `--tsci` enrichment pass that merges copper-layer
 *    (`F.Cu`, `B.Cu`, `F.SilkS`), designator, pin, and net `extras` onto an
 *    externally exported `tsci export --format glb` model.
 *
 * Usage:
 *   node adapters/tscircuit-to-glb.mjs <input.circuit.json> -o <out.glb> [--base-glb <model.glb>]
 */

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  GlbBuilder,
  buildBoxMesh,
  buildCylinderMesh,
  packGlb,
  parseGlb,
} from './lib/glb-pack.mjs';

const MM = 0.001; // Circuit JSON coordinates are in mm -> glTF meters

function layerTag(rawLayer) {
  const s = String(rawLayer || 'top').toLowerCase();
  if (s === 'bottom' || s === 'b.cu' || s === 'bottom_copper') return 'B.Cu';
  if (s === 'f.silks' || s === 'top_silkscreen' || s === 'silkscreen') return 'F.SilkS';
  if (s === 'b.silks' || s === 'bottom_silkscreen') return 'B.SilkS';
  return 'F.Cu';
}

/** Parses tscircuit Circuit JSON (array of soup elements or `{ elements }`). */
export function parseCircuitJson(input) {
  const raw = typeof input === 'string' ? JSON.parse(input) : input;
  const elements = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.elements)
      ? raw.elements
      : null;
  if (!elements || elements.length === 0) {
    throw new Error('Invalid Circuit JSON: expected non-empty array of Circuit JSON elements.');
  }

  const board = elements.find((e) => e?.type === 'pcb_board') || {
    width: 60,
    height: 40,
    thickness: 1.6,
    center: {x: 0, y: 0},
  };
  const sourceComponents = new Map();
  const sourcePorts = new Map();
  const pcbPorts = new Map();
  const sourceNets = new Map();
  const sourceTraceToNet = new Map();
  const portToNet = new Map();

  for (const el of elements) {
    if (!el || typeof el !== 'object') continue;
    if (el.type === 'source_component' && el.source_component_id) {
      sourceComponents.set(el.source_component_id, el);
    } else if (el.type === 'source_port' && el.source_port_id) {
      sourcePorts.set(el.source_port_id, el);
      if (el.net_name) portToNet.set(el.source_port_id, el.net_name);
    } else if (el.type === 'pcb_port' && el.pcb_port_id) {
      pcbPorts.set(el.pcb_port_id, el);
    } else if (el.type === 'source_net' && el.source_net_id) {
      sourceNets.set(el.source_net_id, el.name || el.source_net_id);
    }
  }
  for (const el of elements) {
    if (el?.type === 'source_trace') {
      const netName =
        el.net_name ||
        (el.connected_source_net_ids?.[0] && sourceNets.get(el.connected_source_net_ids[0])) ||
        el.display_name ||
        `NET_${el.source_trace_id || '0'}`;
      if (el.source_trace_id) sourceTraceToNet.set(el.source_trace_id, netName);
      if (Array.isArray(el.connected_source_port_ids)) {
        for (const pid of el.connected_source_port_ids) {
          if (!portToNet.has(pid)) portToNet.set(pid, netName);
        }
      }
    }
  }

  const pcbComponents = elements.filter((e) => e?.type === 'pcb_component');
  const smtPads = elements.filter((e) => e?.type === 'pcb_smtpad');
  const platedHoles = elements.filter((e) => e?.type === 'pcb_plated_hole');
  const traces = elements.filter((e) => e?.type === 'pcb_trace');
  const silkTexts = elements.filter((e) => e?.type === 'pcb_silkscreen_text');
  const copperPours = elements.filter((e) => e?.type === 'pcb_copper_pour');

  return {
    board,
    sourceComponents,
    sourcePorts,
    pcbPorts,
    sourceNets,
    sourceTraceToNet,
    portToNet,
    pcbComponents,
    smtPads,
    platedHoles,
    traces,
    silkTexts,
    copperPours,
  };
}

/**
 * Enriches an existing `.glb` (e.g. from `tsci export --format glb`) with
 * standardized copper-layer, designator, pin, and net metadata in `asset.extras.pcb`
 * and matching `node.extras`.
 */
export function enrichGlbWithCircuitMetadata(baseGlbBytes, parsed) {
  const {gltf, bin} = parseGlb(baseGlbBytes);
  const nets = new Set(parsed.sourceNets.values());
  for (const n of parsed.portToNet.values()) nets.add(n);
  const componentsMeta = parsed.pcbComponents.map((pc) => {
    const sc = parsed.sourceComponents.get(pc.source_component_id);
    return {
      designator: sc?.name || pc.designator || pc.pcb_component_id || 'U?',
      partName: sc?.ftype || sc?.manufacturer_part_number || 'component',
      layer: layerTag(pc.layer),
      positionMm: [pc.center?.x || 0, pc.center?.y || 0],
    };
  });
  gltf.asset = gltf.asset || {version: '2.0'};
  gltf.asset.extras = {
    ...(gltf.asset.extras || {}),
    pcb: {
      layers: ['pcb', 'F.Cu', 'B.Cu', 'F.SilkS'],
      nets: Array.from(nets),
      components: componentsMeta,
    },
  };
  if (Array.isArray(gltf.nodes)) {
    for (const node of gltf.nodes) {
      const n = String(node.name || '');
      const comp = componentsMeta.find(
        (c) => n === c.designator || n === `Comp_${c.designator}`,
      );
      if (comp) {
        node.extras = {
          ...(node.extras || {}),
          layer: comp.layer,
          designator: comp.designator,
          partName: comp.partName,
        };
      }
    }
  }
  return packGlb(gltf, bin);
}

/**
 * Converts tscircuit Circuit JSON into a multi-layer glTF 2.0 `.glb` with
 * `F.Cu`, `B.Cu`, `F.SilkS`, and `pcb` layer tags, component designators,
 * pin coordinates, and net names in `node.extras`.
 */
export function convertCircuitJsonToGlb({circuitJson, baseGlb = null} = {}) {
  const parsed = parseCircuitJson(circuitJson);
  if (baseGlb) {
    const glb = enrichGlbWithCircuitMetadata(baseGlb, parsed);
    const nets = new Set(parsed.sourceNets.values());
    for (const n of parsed.portToNet.values()) nets.add(n);
    return {
      glb,
      layers: ['pcb', 'F.Cu', 'B.Cu', 'F.SilkS'],
      nets: Array.from(nets),
      componentCount: parsed.pcbComponents.length,
      traceCount: parsed.traces.length,
    };
  }

  const builder = new GlbBuilder('three-live-tscircuit-adapter/1.0');
  const bw = Math.max(5, Number(parsed.board.width) || 60) * MM;
  const bd = Math.max(5, Number(parsed.board.height) || 40) * MM;
  const bt = Math.max(0.4, Number(parsed.board.thickness) || 1.6) * MM;
  const cx = (Number(parsed.board.center?.x) || 0) * MM;
  const cz = -(Number(parsed.board.center?.y) || 0) * MM;
  const copperH = 0.035 * MM;
  const silkH = 0.02 * MM;

  const fr4Mat = builder.addMaterial({name: 'FR4_SolderMask', color: [0.08, 0.45, 0.22, 1], metallic: 0.1, roughness: 0.55});
  const copperMat = builder.addMaterial({name: 'Copper_Cu', color: [0.83, 0.63, 0.09, 1], metallic: 0.88, roughness: 0.25});
  const goldMat = builder.addMaterial({name: 'ENIG_Gold', color: [0.92, 0.72, 0.12, 1], metallic: 0.92, roughness: 0.22});
  const silkMat = builder.addMaterial({name: 'Silkscreen_White', color: [0.96, 0.97, 0.98, 1], metallic: 0.0, roughness: 0.8});
  const pkgMat = builder.addMaterial({name: 'IC_Epoxy', color: [0.12, 0.14, 0.18, 1], metallic: 0.15, roughness: 0.48});

  const rootIdx = builder.addNode({
    name: 'TscircuitBoard',
    extras: {layer: 'pcb', provenance: 'tscircuit-to-glb', boardThicknessMm: bt / MM},
  });

  // 1. FR4 substrate
  const boardMesh = builder.addMesh('PCB_Substrate', buildBoxMesh(bw, bt, bd), fr4Mat);
  builder.addNode({
    name: 'PCB_Substrate',
    mesh: boardMesh,
    translation: [cx, 0, cz],
    parent: rootIdx,
    extras: {layer: 'pcb'},
  });

  // 2. Copper & Silkscreen layer groups
  const fCuGroup = builder.addNode({name: 'Layer_F.Cu', parent: rootIdx, extras: {layer: 'F.Cu'}});
  const bCuGroup = builder.addNode({name: 'Layer_B.Cu', parent: rootIdx, extras: {layer: 'B.Cu'}});
  const fSilkGroup = builder.addNode({name: 'Layer_F.SilkS', parent: rootIdx, extras: {layer: 'F.SilkS'}});
  const hasBottomSilk = parsed.silkTexts.some((st) => {
    const s = String(st.layer || '').toLowerCase();
    return s === 'bottom' || s === 'b.silks' || s === 'bottom_silkscreen';
  });
  const bSilkGroup = hasBottomSilk
    ? builder.addNode({name: 'Layer_B.SilkS', parent: rootIdx, extras: {layer: 'B.SilkS'}})
    : null;
  const activeLayers = hasBottomSilk
    ? ['pcb', 'F.Cu', 'B.Cu', 'F.SilkS', 'B.SilkS']
    : ['pcb', 'F.Cu', 'B.Cu', 'F.SilkS'];

  const allNets = new Set(parsed.sourceNets.values());
  for (const n of parsed.portToNet.values()) allNets.add(n);

  const yawQuatDeg = (deg) => {
    const d = Number(deg);
    if (!Number.isFinite(d) || Math.abs(d) < 1e-6) return undefined;
    const half = (d * Math.PI) / 360;
    return [0, Math.sin(half), 0, Math.cos(half)];
  };

  // 3. Components with designator + compact pin/net metadata (fits iOS/Android 64-value cap)
  const compMeta = [];
  for (let i = 0; i < parsed.pcbComponents.length; i++) {
    const pc = parsed.pcbComponents[i];
    const sc = parsed.sourceComponents.get(pc.source_component_id);
    const designator = sc?.name || pc.designator || `U${i + 1}`;
    const compLayer = layerTag(pc.layer);
    const cw = Math.max(1.2, Number(pc.width) || 6) * MM;
    const cd = Math.max(1.2, Number(pc.height) || 6) * MM;
    const ch = Math.max(0.6, Number(pc.thickness_mm) || (designator.startsWith('J') ? 4.5 : 1.6)) * MM;
    const px = (Number(pc.center?.x) || 0) * MM;
    const pz = -(Number(pc.center?.y) || 0) * MM;
    const isBottom = compLayer === 'B.Cu';
    const py = isBottom ? -(bt * 0.5 + ch * 0.5) : bt * 0.5 + ch * 0.5;
    const rot = yawQuatDeg(pc.rotation ?? pc.ccw_rotation);

    const detailedPins = [];
    const compactPins = [];
    const compNets = new Set();
    for (const pad of [...parsed.smtPads, ...parsed.platedHoles]) {
      const pcbPort = pad.pcb_port_id ? parsed.pcbPorts.get(pad.pcb_port_id) : undefined;
      const padCompId = pad.pcb_component_id || pcbPort?.pcb_component_id;
      if (padCompId && padCompId === pc.pcb_component_id) {
        const spId = pad.source_port_id || pcbPort?.source_port_id || pad.pcb_port_id;
        const sp = spId ? parsed.sourcePorts.get(spId) : undefined;
        const net =
          pad.net ||
          (spId ? parsed.portToNet.get(spId) : undefined) ||
          sp?.net_name ||
          'NC';
        if (net !== 'NC') {
          allNets.add(net);
          compNets.add(net);
        }
        const padLayer = layerTag(pad.layer || pc.layer);
        const pinY = padLayer === 'B.Cu' ? -bt * 0.5 : bt * 0.5;
        const pinId = `${designator}.${sp?.pin_number || sp?.name || pad.port_hints?.[0] || detailedPins.length + 1}`;
        detailedPins.push({
          id: pinId,
          net,
          position: [(Number(pad.x) || 0) * MM, pinY, -(Number(pad.y) || 0) * MM],
        });
        if (compactPins.length < 24) {
          compactPins.push(`${pinId}:${net}`);
        }
      }
    }

    const cMesh = builder.addMesh(
      `Comp_${designator}`,
      buildBoxMesh(cw, ch, cd),
      designator.startsWith('J') ? goldMat : pkgMat,
    );
    builder.addNode({
      name: `Comp_${designator}`,
      mesh: cMesh,
      translation: [px, py, pz],
      ...(rot ? {rotation: rot} : {}),
      parent: isBottom ? bCuGroup : fCuGroup,
      extras: {
        designator,
        layer: compLayer,
        ...(compNets.size > 0 ? {nets: Array.from(compNets).slice(0, 24)} : {}),
        partName: sc?.ftype || sc?.manufacturer_part_number || 'component',
        pinCount: detailedPins.length,
        ...(compactPins.length > 0 ? {pins: compactPins} : {}),
      },
    });
    compMeta.push({
      designator,
      layer: compLayer,
      pinCount: detailedPins.length,
      ...(detailedPins.length > 0 ? {pins: detailedPins} : {}),
    });
  }

  // 4. SMD pads & plated through-holes
  for (let i = 0; i < parsed.smtPads.length; i++) {
    const pad = parsed.smtPads[i];
    const lTag = layerTag(pad.layer);
    const isCircle = String(pad.shape || '').toLowerCase() === 'circle';
    const px = (Number(pad.x) || 0) * MM;
    const pz = -(Number(pad.y) || 0) * MM;
    const py = lTag === 'B.Cu' ? -(bt * 0.5 + copperH * 0.5) : bt * 0.5 + copperH * 0.5;
    const padRot = yawQuatDeg(pad.ccw_rotation ?? pad.rotation);
    const pcbPort = pad.pcb_port_id ? parsed.pcbPorts.get(pad.pcb_port_id) : undefined;
    const spId = pad.source_port_id || pcbPort?.source_port_id || pad.pcb_port_id;
    const net = pad.net || (spId ? parsed.portToNet.get(spId) : undefined) || undefined;
    if (net) allNets.add(net);
    const geom = isCircle
      ? buildCylinderMesh(Math.max(0.2, Number(pad.radius) || (Number(pad.width) || 0.8) * 0.5) * MM, copperH, 12)
      : buildBoxMesh(
          Math.max(0.3, Number(pad.width) || 0.8) * MM,
          copperH,
          Math.max(0.3, Number(pad.height) || 0.8) * MM,
        );
    const padMesh = builder.addMesh(`Pad_${i}`, geom, goldMat);
    builder.addNode({
      name: `Pad_${i}`,
      mesh: padMesh,
      translation: [px, py, pz],
      ...(padRot ? {rotation: padRot} : {}),
      parent: lTag === 'B.Cu' ? bCuGroup : fCuGroup,
      extras: {layer: lTag, ...(net ? {net} : {})},
    });
  }

  for (let i = 0; i < parsed.platedHoles.length; i++) {
    const ph = parsed.platedHoles[i];
    const od = Math.max(0.6, Number(ph.outer_diameter) || 1.6) * MM;
    const px = (Number(ph.x) || 0) * MM;
    const pz = -(Number(ph.y) || 0) * MM;
    const pcbPort = ph.pcb_port_id ? parsed.pcbPorts.get(ph.pcb_port_id) : undefined;
    const spId = ph.source_port_id || pcbPort?.source_port_id || ph.pcb_port_id;
    const net = ph.net || (spId ? parsed.portToNet.get(spId) : undefined) || undefined;
    if (net) allNets.add(net);
    const holeMesh = builder.addMesh(`PTH_${i}`, buildCylinderMesh(od * 0.5, bt + copperH * 2, 12), goldMat);
    builder.addNode({
      name: `PTH_${i}`,
      mesh: holeMesh,
      translation: [px, 0, pz],
      parent: fCuGroup,
      extras: {layer: 'F.Cu', ...(net ? {net} : {})},
    });
  }

  // 5. Copper traces
  const traceNetCounts = new Map();
  for (let ti = 0; ti < parsed.traces.length; ti++) {
    const tr = parsed.traces[ti];
    const route = Array.isArray(tr.route) ? tr.route : [];
    const net =
      tr.net ||
      parsed.sourceTraceToNet.get(tr.source_trace_id) ||
      parsed.sourceNets.get(tr.source_net_id || tr.source_trace_id) ||
      `NET_${ti}`;
    allNets.add(net);
    for (let si = 0; si + 1 < route.length; si++) {
      const a = route[si];
      const b = route[si + 1];
      const lTag = layerTag(a.layer || b.layer || tr.layer);
      const ax = (Number(a.x) || 0) * MM;
      const az = -(Number(a.y) || 0) * MM;
      const bx = (Number(b.x) || 0) * MM;
      const bz = -(Number(b.y) || 0) * MM;
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-6) continue;
      const tw = Math.max(0.15, Number(a.width || tr.width) || 0.25) * MM;
      const yaw = Math.atan2(-(bz - az), bx - ax);
      const py = lTag === 'B.Cu' ? -(bt * 0.5 + copperH * 0.5) : bt * 0.5 + copperH * 0.5;
      const segIndex = traceNetCounts.get(net) || 0;
      traceNetCounts.set(net, segIndex + 1);
      const segMesh = builder.addMesh(`Trace_${net}_${segIndex}`, buildBoxMesh(len + tw, copperH, tw), copperMat);
      builder.addNode({
        name: `Trace_${net}_${segIndex}`,
        mesh: segMesh,
        translation: [(ax + bx) * 0.5, py, (az + bz) * 0.5],
        rotation: [0, Math.sin(yaw * 0.5), 0, Math.cos(yaw * 0.5)],
        parent: lTag === 'B.Cu' ? bCuGroup : fCuGroup,
        extras: {layer: lTag, net},
      });
    }
  }

  // 6. Copper pours (e.g. bottom GND plane)
  for (let pi = 0; pi < parsed.copperPours.length; pi++) {
    const pour = parsed.copperPours[pi];
    const lTag = layerTag(pour.layer || 'bottom');
    const pw = Math.max(2, Number(pour.width) || (bw / MM - 4)) * MM;
    const pd = Math.max(2, Number(pour.height) || (bd / MM - 4)) * MM;
    const px = (Number(pour.center?.x) || 0) * MM;
    const pz = -(Number(pour.center?.y) || 0) * MM;
    const py = lTag === 'B.Cu' ? -(bt * 0.5 + copperH * 0.5) : bt * 0.5 + copperH * 0.5;
    const net = pour.net || parsed.sourceNets.get(pour.source_net_id) || 'GND';
    allNets.add(net);
    const pourMesh = builder.addMesh(`Pour_${lTag}_${net}`, buildBoxMesh(pw, copperH, pd), copperMat);
    builder.addNode({
      name: `Pour_${lTag}_${net}`,
      mesh: pourMesh,
      translation: [px, py, pz],
      parent: lTag === 'B.Cu' ? bCuGroup : fCuGroup,
      extras: {layer: lTag, net},
    });
  }

  // 7. Silkscreen labels
  for (let si = 0; si < parsed.silkTexts.length; si++) {
    const st = parsed.silkTexts[si];
    const text = String(st.text || `SILK_${si}`);
    const fontMm = Math.max(0.8, Number(st.font_size) || 1.2);
    const sw = Math.max(fontMm, text.length * fontMm * 0.65) * MM;
    const sd = fontMm * MM;
    const px = (Number(st.anchor_position?.x ?? st.x) || 0) * MM;
    const pz = -(Number(st.anchor_position?.y ?? st.y) || 0) * MM;
    const rawSilk = String(st.layer || 'top').toLowerCase();
    const isBottomSilk =
      rawSilk === 'bottom' || rawSilk === 'b.silks' || rawSilk === 'bottom_silkscreen';
    const lTag = isBottomSilk ? 'B.SilkS' : 'F.SilkS';
    const py = isBottomSilk ? -(bt * 0.5 + copperH + silkH) : bt * 0.5 + copperH + silkH;
    const silkRot = yawQuatDeg(st.ccw_rotation ?? st.rotation);
    const sMesh = builder.addMesh(`Silk_${si}`, buildBoxMesh(sw, silkH, sd), silkMat);
    builder.addNode({
      name: `Silk_${text.replace(/[^a-zA-Z0-9._-]/g, '_')}`,
      mesh: sMesh,
      translation: [px, py, pz],
      ...(silkRot ? {rotation: silkRot} : {}),
      parent: isBottomSilk && bSilkGroup !== null ? bSilkGroup : fSilkGroup,
      extras: {layer: lTag, text},
    });
  }

  builder.assetExtras.pcb = {
    layers: activeLayers,
    nets: Array.from(allNets),
    components: compMeta,
  };

  return {
    glb: builder.toGlb(),
    layers: activeLayers,
    nets: Array.from(allNets),
    componentCount: parsed.pcbComponents.length,
    traceCount: parsed.traces.length,
  };
}

// CLI entrypoint
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  let inputPath = '';
  let outPath = '';
  let baseGlbPath = '';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--out') outPath = args[++i] || '';
    else if (a === '--base-glb') baseGlbPath = args[++i] || '';
    else if (!a.startsWith('-')) inputPath = a;
  }
  if (!inputPath) {
    console.error('Usage: node adapters/tscircuit-to-glb.mjs <input.circuit.json> -o <out.glb> [--base-glb <model.glb>]');
    process.exit(1);
  }
  const circuitJson = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const baseGlb = baseGlbPath ? fs.readFileSync(baseGlbPath) : null;
  const res = convertCircuitJsonToGlb({circuitJson, baseGlb});
  const dest = outPath || inputPath.replace(/\.circuit\.json$|\.json$/i, '.glb');
  fs.writeFileSync(dest, res.glb);
  console.log(
    `Converted Circuit JSON (${res.componentCount} components, ${res.traceCount} traces) -> ${dest} (${res.glb.byteLength} bytes)`,
  );
}
