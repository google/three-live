#!/usr/bin/env node
// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0

/**
 * @fileoverview Zero-dependency host-side PDB / mmCIF / XYZ -> Three-Live
 * Science scene adapter (`adapters/pdb-to-scene.mjs`).
 *
 * Strictly host-side / CLI: NEVER bundled into `three-live` core, kits, or the
 * sandbox. Extracts polymer `ATOM` chains (first NMR `MODEL`, primary `altLoc`),
 * explicit `HELIX`/`SHEET` secondary structure records, and confirmed non-solvent
 * `HETATM` ligands (grouped per residue, plus `CONECT` bonds when present) into
 * a `THREE.Science` `RibbonGeometry` + `createMoleculeGroup` spec or executable
 * Three-Live scene script.
 *
 * Usage:
 *   node adapters/pdb-to-scene.mjs <input.pdb|cif|xyz> -o <out.js> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const SOLVENT_RES = new Set(['HOH', 'WAT', 'DOD', 'SOL']);
const ACCEPTED_ALTLOC = new Set(['', ' ', 'A', '1', '.']);

function sanitizeComment(s) {
  return String(s ?? '').replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
}

function inferElementFromAtomName(atomName, recordType = 'ATOM') {
  const s = String(atomName || '').trim().replace(/^[0-9]+/, '');
  if (!s) return 'C';
  // For polymer ATOM records, "CA" is alpha-carbon (C), not Calcium; only infer
  // two-letter metals/halogens when recordType is HETATM.
  if (
    recordType === 'HETATM' &&
    s.length >= 2 &&
    /^(CL|BR|FE|ZN|MG|CA|NA|MN|CU|SE|SI|AL)$/i.test(s.slice(0, 2))
  ) {
    return s[0].toUpperCase() + s[1].toLowerCase();
  }
  return s[0].toUpperCase();
}

function groupHetatmsIntoLigands(hetatms, conectPairs = []) {
  const groups = new Map();
  for (const h of hetatms) {
    const key = `${h.chain}:${h.resName}:${h.resSeq}`;
    if (!groups.has(key)) {
      groups.set(key, {resName: h.resName, resSeq: h.resSeq, chain: h.chain, entries: []});
    }
    groups.get(key).entries.push(h);
  }

  const ligands = [];
  for (const grp of groups.values()) {
    const serialToLocal = new Map();
    const atoms = grp.entries.map((a, idx) => {
      serialToLocal.set(a.serial, idx);
      return {
        id: `${a.chain}:${a.resName}${a.resSeq}:${a.atomName}`,
        element: a.element,
        position: a.position,
        chain: a.chain,
        resSeq: a.resSeq,
        resName: a.resName,
        atomName: a.atomName,
        recordType: 'HETATM',
        ...(a.scalar !== undefined ? {scalar: a.scalar} : {}),
      };
    });
    const bonds = [];
    const seen = new Set();
    for (const [sa, sb] of conectPairs) {
      const ia = serialToLocal.get(sa);
      const ib = serialToLocal.get(sb);
      if (ia !== undefined && ib !== undefined && ia !== ib) {
        const k = ia < ib ? `${ia}:${ib}` : `${ib}:${ia}`;
        if (!seen.has(k)) {
          seen.add(k);
          bonds.push([ia, ib]);
        }
      }
    }
    ligands.push({
      resName: grp.resName,
      resSeq: grp.resSeq,
      chain: grp.chain,
      atoms,
      ...(bonds.length > 0 ? {bonds} : {}),
    });
  }
  return ligands;
}

/** Parses fixed-column RCSB PDB text into chains, secondary structure spans, and HETATM ligands. */
export function parsePdb(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('PDB input is empty.');
  }
  const lines = text.split(/\r?\n|\u2028|\u2029/);
  let title = '';
  let pdbId = '';
  const helices = [];
  const sheets = [];
  const atoms = [];
  const hetatms = [];
  const conectPairs = [];
  let modelEnded = false;

  for (const line of lines) {
    const rec = line.slice(0, 6).trim().toUpperCase();
    if (rec === 'HEADER') {
      pdbId = line.slice(62, 66).trim() || pdbId;
    } else if (rec === 'TITLE') {
      title += (title ? ' ' : '') + line.slice(10, 80).trim();
    } else if (rec === 'ENDMDL') {
      modelEnded = true;
    } else if (rec === 'HELIX') {
      const chain = line.slice(19, 20).trim() || 'A';
      const start = parseInt(line.slice(21, 25).trim(), 10);
      const end = parseInt(line.slice(33, 37).trim(), 10);
      if (Number.isFinite(start) && Number.isFinite(end)) {
        helices.push({chain, start, end});
      }
    } else if (rec === 'SHEET') {
      const chain = line.slice(21, 22).trim() || 'A';
      const start = parseInt(line.slice(22, 26).trim(), 10);
      const end = parseInt(line.slice(33, 37).trim(), 10);
      if (Number.isFinite(start) && Number.isFinite(end)) {
        sheets.push({chain, start, end});
      }
    } else if ((rec === 'ATOM' || rec === 'HETATM') && !modelEnded) {
      const altLoc = line.slice(16, 17).trim();
      if (!ACCEPTED_ALTLOC.has(altLoc)) continue;
      const serial = parseInt(line.slice(6, 11).trim(), 10);
      const atomName = line.slice(12, 16).trim();
      const resName = line.slice(17, 20).trim() || 'UNK';
      const chain = line.slice(21, 22).trim() || 'A';
      const resSeq = parseInt(line.slice(22, 26).trim(), 10);
      const x = parseFloat(line.slice(30, 38).trim());
      const y = parseFloat(line.slice(38, 46).trim());
      const z = parseFloat(line.slice(46, 54).trim());
      const bFactor = parseFloat(line.slice(60, 66).trim());
      const rawEl = line.slice(76, 78).trim();
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const element = rawEl
        ? rawEl[0].toUpperCase() + rawEl.slice(1).toLowerCase()
        : inferElementFromAtomName(atomName, rec);
      const entry = {
        serial: Number.isFinite(serial) ? serial : atoms.length + hetatms.length + 1,
        recordType: rec,
        atomName: atomName || element,
        resName,
        chain,
        resSeq: Number.isFinite(resSeq) ? resSeq : 1,
        position: [x, y, z],
        element,
        ...(Number.isFinite(bFactor) ? {scalar: bFactor} : {}),
      };
      if (rec === 'ATOM') {
        atoms.push(entry);
      } else if (!SOLVENT_RES.has(resName.toUpperCase())) {
        hetatms.push(entry);
      }
    } else if (rec === 'CONECT') {
      const nums = [];
      for (let c = 6; c < Math.min(line.length, 31); c += 5) {
        const n = parseInt(line.slice(c, c + 5).trim(), 10);
        if (Number.isFinite(n)) nums.push(n);
      }
      if (nums.length >= 2) {
        const a = nums[0];
        for (let k = 1; k < nums.length; k++) {
          const b = nums[k];
          if (a !== b) conectPairs.push([a, b]);
        }
      }
    }
  }

  // Group polymer CA atoms by chain
  const chainsMap = new Map();
  for (const a of atoms) {
    if (a.atomName !== 'CA') continue;
    if (!chainsMap.has(a.chain)) chainsMap.set(a.chain, []);
    chainsMap.get(a.chain).push(a);
  }

  const chains = [];
  for (const [chainId, caList] of chainsMap.entries()) {
    const kinds = caList.map((ca) => {
      if (helices.some((h) => h.chain === chainId && ca.resSeq >= h.start && ca.resSeq <= h.end)) {
        return 'helix';
      }
      if (sheets.some((s) => s.chain === chainId && ca.resSeq >= s.start && ca.resSeq <= s.end)) {
        return 'sheet';
      }
      return 'coil';
    });
    const spans = [];
    for (let i = 0; i < kinds.length; i++) {
      if (spans.length === 0 || spans[spans.length - 1].kind !== kinds[i]) {
        spans.push({from: i, to: i, kind: kinds[i]});
      } else {
        spans[spans.length - 1].to = i;
      }
    }
    chains.push({
      chain: chainId,
      caPoints: caList.map((a) => a.position),
      residues: caList.map((a, idx) => ({
        chain: chainId,
        resSeq: a.resSeq,
        resName: a.resName,
        ss: kinds[idx],
        ...(a.scalar !== undefined ? {scalar: a.scalar} : {}),
      })),
      spans: helices.length > 0 || sheets.length > 0 ? spans : [],
      secondaryStructureExplicit: helices.length > 0 || sheets.length > 0,
    });
  }

  return {
    format: 'pdb',
    id: sanitizeComment(pdbId) || 'PDB-ENTRY',
    title: sanitizeComment(title) || 'PDB Structure',
    chains,
    ligands: groupHetatmsIntoLigands(hetatms, conectPairs),
    atomCount: atoms.length + hetatms.length,
  };
}

/** Parses mmCIF `_atom_site`, `_struct_conf` (helices), and `_struct_sheet_range` (sheets). */
export function parseMmcif(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('mmCIF input is empty.');
  }
  const lines = text.split(/\r?\n|\u2028|\u2029/);
  const tokenize = (line) => {
    const out = [];
    const re = /'([^']*)'|"([^"]*)"|(\S+)/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      out.push(m[1] ?? m[2] ?? m[3]);
    }
    return out;
  };

  let entryId = 'MMCIF-ENTRY';
  const helices = [];
  const sheets = [];
  const atoms = [];
  const hetatms = [];
  const singleKv = new Map();

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith('data_')) {
      entryId = sanitizeComment(t.slice(5)) || entryId;
    } else if (t.startsWith('_') && !t.startsWith('_atom_site.')) {
      const toks = tokenize(t);
      if (toks.length >= 2) {
        singleKv.set(toks[0], toks[1]);
      }
    } else if (t === 'loop_') {
      const cols = [];
      let j = i + 1;
      while (j < lines.length && lines[j].trim().startsWith('_')) {
        cols.push(lines[j].trim());
        j++;
      }
      const rows = [];
      let pending = [];
      while (j < lines.length) {
        const rawLine = lines[j];
        const rt = rawLine.trim();
        if (rawLine.startsWith(';')) {
          // Multi-line semicolon-delimited text field
          let buf = rawLine.slice(1);
          j++;
          while (j < lines.length && !lines[j].startsWith(';')) {
            buf += ' ' + lines[j];
            j++;
          }
          pending.push(buf.trim());
          j++;
        } else if (!rt || rt.startsWith('#') || rt === 'loop_' || rt.startsWith('_') || rt.startsWith('data_')) {
          break;
        } else {
          pending.push(...tokenize(rt));
          j++;
        }
        while (cols.length > 0 && pending.length >= cols.length) {
          rows.push(pending.splice(0, cols.length));
        }
      }
      i = j - 1;
      const colIdx = (name) => cols.indexOf(name);
      if (cols.some((c) => c.startsWith('_atom_site.'))) {
        const iGroup = colIdx('_atom_site.group_PDB');
        const iId = colIdx('_atom_site.id');
        const iSym = colIdx('_atom_site.type_symbol');
        const iAtom = colIdx('_atom_site.label_atom_id');
        const iAlt = colIdx('_atom_site.label_alt_id');
        const iComp = colIdx('_atom_site.label_comp_id');
        const iChain =
          colIdx('_atom_site.auth_asym_id') >= 0
            ? colIdx('_atom_site.auth_asym_id')
            : colIdx('_atom_site.label_asym_id');
        const iSeq =
          colIdx('_atom_site.auth_seq_id') >= 0
            ? colIdx('_atom_site.auth_seq_id')
            : colIdx('_atom_site.label_seq_id');
        const iModel = colIdx('_atom_site.pdbx_PDB_model_num');
        const iX = colIdx('_atom_site.Cartn_x');
        const iY = colIdx('_atom_site.Cartn_y');
        const iZ = colIdx('_atom_site.Cartn_z');
        const iB = colIdx('_atom_site.B_iso_or_equiv');
        let firstModel = null;
        for (const r of rows) {
          if (iModel >= 0 && r[iModel]) {
            if (firstModel === null) firstModel = r[iModel];
            else if (r[iModel] !== firstModel) continue;
          }
          if (iAlt >= 0 && r[iAlt] && !ACCEPTED_ALTLOC.has(r[iAlt])) continue;
          const rec = (iGroup >= 0 ? r[iGroup] : 'ATOM')?.toUpperCase();
          const x = parseFloat(r[iX]);
          const y = parseFloat(r[iY]);
          const z = parseFloat(r[iZ]);
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
          const resName = (iComp >= 0 ? r[iComp] : 'UNK') || 'UNK';
          const chain = (iChain >= 0 ? r[iChain] : 'A') || 'A';
          const parsedSeq = parseInt(iSeq >= 0 ? r[iSeq] : '1', 10);
          const resSeq = Number.isFinite(parsedSeq) ? parsedSeq : 1;
          const atomName = (iAtom >= 0 ? r[iAtom] : 'C') || 'C';
          const rawEl = iSym >= 0 ? r[iSym] : '';
          const recType = rec === 'HETATM' ? 'HETATM' : 'ATOM';
          const element = rawEl
            ? rawEl[0].toUpperCase() + rawEl.slice(1).toLowerCase()
            : inferElementFromAtomName(atomName, recType);
          const scalar = iB >= 0 ? parseFloat(r[iB]) : NaN;
          const parsedSerial = parseInt(iId >= 0 ? r[iId] : '0', 10);
          const entry = {
            serial: Number.isFinite(parsedSerial) ? parsedSerial : atoms.length + hetatms.length + 1,
            recordType: recType,
            atomName,
            resName,
            chain,
            resSeq,
            position: [x, y, z],
            element,
            ...(Number.isFinite(scalar) ? {scalar} : {}),
          };
          if (entry.recordType === 'ATOM') atoms.push(entry);
          else if (!SOLVENT_RES.has(resName.toUpperCase())) hetatms.push(entry);
        }
      } else if (cols.some((c) => c.startsWith('_struct_conf.'))) {
        const iType = colIdx('_struct_conf.conf_type_id');
        const iCh =
          colIdx('_struct_conf.beg_auth_asym_id') >= 0
            ? colIdx('_struct_conf.beg_auth_asym_id')
            : colIdx('_struct_conf.beg_label_asym_id');
        const iBeg =
          colIdx('_struct_conf.beg_auth_seq_id') >= 0
            ? colIdx('_struct_conf.beg_auth_seq_id')
            : colIdx('_struct_conf.beg_label_seq_id');
        const iEnd =
          colIdx('_struct_conf.end_auth_seq_id') >= 0
            ? colIdx('_struct_conf.end_auth_seq_id')
            : colIdx('_struct_conf.end_label_seq_id');
        for (const r of rows) {
          const confType = (iType >= 0 ? r[iType] : 'HELX_P') || '';
          if (!/^HELX/i.test(confType)) continue;
          const start = parseInt(r[iBeg], 10);
          const end = parseInt(r[iEnd], 10);
          if (Number.isFinite(start) && Number.isFinite(end)) {
            helices.push({chain: r[iCh] || 'A', start, end});
          }
        }
      } else if (cols.some((c) => c.startsWith('_struct_sheet_range.'))) {
        const iCh =
          colIdx('_struct_sheet_range.beg_auth_asym_id') >= 0
            ? colIdx('_struct_sheet_range.beg_auth_asym_id')
            : colIdx('_struct_sheet_range.beg_label_asym_id');
        const iBeg =
          colIdx('_struct_sheet_range.beg_auth_seq_id') >= 0
            ? colIdx('_struct_sheet_range.beg_auth_seq_id')
            : colIdx('_struct_sheet_range.beg_label_seq_id');
        const iEnd =
          colIdx('_struct_sheet_range.end_auth_seq_id') >= 0
            ? colIdx('_struct_sheet_range.end_auth_seq_id')
            : colIdx('_struct_sheet_range.end_label_seq_id');
        for (const r of rows) {
          const start = parseInt(r[iBeg], 10);
          const end = parseInt(r[iEnd], 10);
          if (Number.isFinite(start) && Number.isFinite(end)) {
            sheets.push({chain: r[iCh] || 'A', start, end});
          }
        }
      }
    }
  }

  // Support non-loop single-item _struct_conf / _struct_sheet_range blocks
  const singleConfType = singleKv.get('_struct_conf.conf_type_id');
  if (singleConfType && /^HELX/i.test(singleConfType)) {
    const start = parseInt(
      singleKv.get('_struct_conf.beg_auth_seq_id') ?? singleKv.get('_struct_conf.beg_label_seq_id') ?? '',
      10,
    );
    const end = parseInt(
      singleKv.get('_struct_conf.end_auth_seq_id') ?? singleKv.get('_struct_conf.end_label_seq_id') ?? '',
      10,
    );
    const ch =
      singleKv.get('_struct_conf.beg_auth_asym_id') ??
      singleKv.get('_struct_conf.beg_label_asym_id') ??
      'A';
    if (Number.isFinite(start) && Number.isFinite(end)) helices.push({chain: ch, start, end});
  }
  const singleSheetBeg = parseInt(
    singleKv.get('_struct_sheet_range.beg_auth_seq_id') ??
      singleKv.get('_struct_sheet_range.beg_label_seq_id') ??
      '',
    10,
  );
  const singleSheetEnd = parseInt(
    singleKv.get('_struct_sheet_range.end_auth_seq_id') ??
      singleKv.get('_struct_sheet_range.end_label_seq_id') ??
      '',
    10,
  );
  if (Number.isFinite(singleSheetBeg) && Number.isFinite(singleSheetEnd)) {
    const ch =
      singleKv.get('_struct_sheet_range.beg_auth_asym_id') ??
      singleKv.get('_struct_sheet_range.beg_label_asym_id') ??
      'A';
    sheets.push({chain: ch, start: singleSheetBeg, end: singleSheetEnd});
  }

  const chainsMap = new Map();
  for (const a of atoms) {
    if (a.atomName !== 'CA') continue;
    if (!chainsMap.has(a.chain)) chainsMap.set(a.chain, []);
    chainsMap.get(a.chain).push(a);
  }
  const chains = [];
  for (const [chainId, caList] of chainsMap.entries()) {
    const kinds = caList.map((ca) =>
      helices.some((h) => h.chain === chainId && ca.resSeq >= h.start && ca.resSeq <= h.end)
        ? 'helix'
        : sheets.some((s) => s.chain === chainId && ca.resSeq >= s.start && ca.resSeq <= s.end)
          ? 'sheet'
          : 'coil',
    );
    const spans = [];
    for (let i = 0; i < kinds.length; i++) {
      if (spans.length === 0 || spans[spans.length - 1].kind !== kinds[i]) {
        spans.push({from: i, to: i, kind: kinds[i]});
      } else {
        spans[spans.length - 1].to = i;
      }
    }
    chains.push({
      chain: chainId,
      caPoints: caList.map((a) => a.position),
      residues: caList.map((a, idx) => ({
        chain: chainId,
        resSeq: a.resSeq,
        resName: a.resName,
        ss: kinds[idx],
        ...(a.scalar !== undefined ? {scalar: a.scalar} : {}),
      })),
      spans: helices.length > 0 || sheets.length > 0 ? spans : [],
      secondaryStructureExplicit: helices.length > 0 || sheets.length > 0,
    });
  }

  return {
    format: 'mmcif',
    id: entryId,
    title: entryId,
    chains,
    ligands: groupHetatmsIntoLigands(hetatms),
    atomCount: atoms.length + hetatms.length,
  };
}

/** Parses standard XYZ molecular coordinates into a single ligand/molecule spec. */
export function parseXyz(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('XYZ input is empty.');
  }
  const lines = text.split(/\r?\n|\u2028|\u2029/).filter((l) => l.trim().length > 0);
  if (lines.length < 3) {
    throw new Error('Invalid XYZ: expected atom count, comment line, and coordinate lines.');
  }
  const declared = parseInt(lines[0].trim(), 10);
  const title = sanitizeComment(lines[1]) || 'XYZ Molecule';
  const atoms = [];
  for (let i = 2; i < lines.length && (!Number.isFinite(declared) || atoms.length < declared); i++) {
    const parts = lines[i].trim().split(/\s+/);
    if (parts.length < 4) continue;
    const x = parseFloat(parts[1]);
    const y = parseFloat(parts[2]);
    const z = parseFloat(parts[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const el = parts[0][0].toUpperCase() + parts[0].slice(1).toLowerCase();
    atoms.push({
      id: `A:MOL1:${el}${atoms.length + 1}`,
      element: el,
      position: [x, y, z],
      chain: 'A',
      resSeq: 1,
      resName: 'MOL',
      atomName: `${el}${atoms.length + 1}`,
      recordType: 'HETATM',
    });
  }
  if (atoms.length === 0) {
    throw new Error('Invalid XYZ: no valid finite atom coordinates found.');
  }
  return {
    format: 'xyz',
    id: 'XYZ-MOL',
    title,
    chains: [],
    ligands: [{resName: 'MOL', resSeq: 1, chain: 'A', atoms}],
    atomCount: atoms.length,
  };
}

/** Auto-detects format (`pdb`, `mmcif`, `xyz`) and parses molecular text. */
export function parseStructure(text, format = 'auto') {
  const f = String(format || 'auto').toLowerCase();
  if (f === 'pdb') return parsePdb(text);
  if (f === 'cif' || f === 'mmcif') return parseMmcif(text);
  if (f === 'xyz') return parseXyz(text);
  if (/^\s*data_|_atom_site\./m.test(text)) return parseMmcif(text);
  if (/^(HEADER|ATOM  |HETATM|HELIX |SHEET )/m.test(text)) return parsePdb(text);
  return parseXyz(text);
}

/** Emits a ready-to-compile Three-Live JS script using `THREE.Science.RibbonGeometry` + `createMoleculeGroup`. */
export function structureToThreeLiveScript(parsed, {scale = 0.1, namePrefix = 'PDB'} = {}) {
  const safeScale = Number(scale);
  if (!Number.isFinite(safeScale) || safeScale <= 0) {
    throw new Error(`Invalid scale "${scale}": expected a positive finite number.`);
  }
  const safeId = sanitizeComment(parsed.id || 'STRUCTURE');
  const safeFormat = sanitizeComment(parsed.format || 'pdb').toUpperCase();
  const safeTitle = sanitizeComment(parsed.title || '');
  const lines = [
    '// Generated by adapters/pdb-to-scene.mjs (host-side adapter)',
    `// Source: ${safeId} (${safeFormat}) — ${safeTitle}`,
    `const ANGSTROM = ${safeScale};`,
    'const ribbonMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, metalness: 0.15, roughness: 0.42 });',
    'const ligandMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.1, roughness: 0.35 });',
  ];

  for (let ci = 0; ci < parsed.chains.length; ci++) {
    const ch = parsed.chains[ci];
    if (ch.caPoints.length < 2) continue;
    const varName = `ribbon_${ci}`;
    const opts = {
      points: ch.caPoints,
      ...(ch.spans.length > 0 ? {spans: ch.spans} : {}),
      scale: safeScale,
      colorScheme: ch.secondaryStructureExplicit ? 'secondary' : 'spectrum',
    };
    lines.push(
      `const ${varName} = new THREE.Mesh(new THREE.Science.RibbonGeometry(${JSON.stringify(opts)}), ribbonMat);`,
      `${varName}.name = ${JSON.stringify(`${namePrefix}_Ribbon_${ch.chain}`)};`,
      `${varName}.userData = ${JSON.stringify({layer: 'ribbon', chain: ch.chain, structureId: safeId, residueCount: ch.residues.length})};`,
      `scene.add(${varName});`,
    );
  }

  for (let li = 0; li < parsed.ligands.length; li++) {
    const lig = parsed.ligands[li];
    const varName = `ligand_${li}`;
    const molOpts = {
      name: `${namePrefix}_Ligand_${lig.resName}_${lig.resSeq}`,
      layer: 'ligand',
      style: 'ball-and-stick',
      atoms: lig.atoms,
      ...(Array.isArray(lig.bonds) ? {bonds: lig.bonds} : {}),
      scale: safeScale,
      sphereSegments: 10,
    };
    lines.push(
      `const ${varName} = THREE.Science.createMoleculeGroup(${JSON.stringify(molOpts)}, { atom: ligandMat, bond: ligandMat });`,
      `scene.add(${varName});`,
    );
  }

  return lines.join('\n') + '\n';
}

// CLI entrypoint
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  let inputPath = '';
  let outPath = '';
  let asJson = false;
  let format = 'auto';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--out') outPath = args[++i] || '';
    else if (a === '--json') asJson = true;
    else if (a === '--format') format = args[++i] || 'auto';
    else if (!a.startsWith('-')) inputPath = a;
  }
  if (!inputPath) {
    console.error('Usage: node adapters/pdb-to-scene.mjs <input.pdb|cif|xyz> [-o <out.js>] [--json]');
    process.exit(1);
  }
  const text = fs.readFileSync(inputPath, 'utf8');
  const ext = path.extname(inputPath).slice(1).toLowerCase();
  const parsed = parseStructure(text, format === 'auto' && ext ? ext : format);
  const output = asJson
    ? JSON.stringify(parsed, null, 2) + '\n'
    : structureToThreeLiveScript(parsed);
  if (outPath) {
    fs.writeFileSync(outPath, output);
    console.log(`Converted ${parsed.format.toUpperCase()} "${parsed.id}" (${parsed.atomCount} atoms) -> ${outPath}`);
  } else {
    process.stdout.write(output);
  }
}
