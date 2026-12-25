#!/usr/bin/env node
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
 * Project-agnostic automated glTF/GLB architectural contract auditor & exact 2D SVG cutter.
 * Zero changes to three-live required — reads raw, KHR_mesh_quantization, EXT_meshopt_compression,
 * EXT_mesh_gpu_instancing, extras.door, KHR_interactivity, and KHR_lights_punctual directly!
 *
 * Modes:
 *   1) Zero-manifest discovery (--auto):
 *        node scripts/core/audit_glb.mjs --glb model.glb --auto \
 *             --levels "F1:0:3.0,F2:3.4:6.4" --out ~/.cache/proj/cd_audit
 *      Immediately audits every pocket/swing door's world slide direction & solid host-wall cavity,
 *      runs 2D BFS room-connectivity to expose sealed zero-door enclosed voids, detects dropped
 *      linear ceiling lips & cove polarity near Cove* nodes/LEDs, prints a full inventory of every
 *      ceiling/wall/exterior light fixture (flagging instanced grids for RCP verification!), checks
 *      wall-to-floor, wall-to-ceiling & wall-corner join gaps, and emits annotated SVG plan/RCP cuts.
 *
 *   2) Full strict CI contract (--manifest docs/cd_manifest.json):
 *        node scripts/core/audit_glb.mjs --glb model.glb --manifest docs/cd_manifest.json \
 *             --studio-config studio.json --out ~/.cache/proj/cd_audit
 *      Runs all 13 checks (DIM_CHAIN, WALL_PLACE, DOOR_OPENING, ROOM_CONNECT, DOOR_MOTION,
 *      COVE_POLARITY, RCP_FIXTURES, STAIR_DETAIL, JOIN_GAPS, FURNITURE_PLAN, SITE_SOLAR,
 *      SITE_GRADING, SITE_LANDSCAPE) and emits plan, RCP, furniture, site_plan & section SVGs.
 *      Exits 1 if any FAIL.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ============================================================================
// CLI ARGUMENT PARSING
// ============================================================================
function parseArgs(argv) {
  const args = { auto: false, sections: [], failOnError: true, meshoptPath: null, levels: null, wallColor: '#111111', viewer: null, studioConfig: null };
  const VALUE_FLAGS = new Set(['--glb', '--manifest', '--out', '--levels', '--meshopt', '--wall-color', '--viewer', '--studio-config', '--section']);
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      console.log('Usage: audit_glb.mjs --glb <file.glb> (--manifest <m.json> | --auto [--levels "F1:0:3.0,F2:3.4:6.4"]) --out <dir> [--studio-config <studio.json>] [--viewer <index.html|studio.json>] [--meshopt <path>] [--wall-color "#dc1414"] [--no-fail]');
      process.exit(0);
    } else if (a === '--auto') args.auto = true;
    else if (a === '--no-fail') args.failOnError = false;
    else if (VALUE_FLAGS.has(a)) {
      const next = argv[i + 1];
      if (next === undefined || next === '' || VALUE_FLAGS.has(next) || next === '--auto' || next === '--no-fail' || next === '--help' || next === '-h') {
        console.error(`ERROR: ${a} requires a value.`);
        process.exit(2);
      }
      i++;
      if (a === '--glb') args.glb = next;
      else if (a === '--manifest') args.manifest = next;
      else if (a === '--out') args.out = next;
      else if (a === '--levels') args.levels = next;
      else if (a === '--meshopt') args.meshoptPath = next;
      else if (a === '--wall-color') args.wallColor = next;
      else if (a === '--viewer') args.viewer = next;
      else if (a === '--studio-config') args.studioConfig = next;
      else if (a === '--section') args.sections.push(next); // "id:X:coord:u0,u1:v0,v1"
    } else {
      console.error(`ERROR: Unknown argument '${a}'.`);
      process.exit(2);
    }
  }
  if (!args.glb || !args.out) {
    console.error('ERROR: --glb and --out are required.');
    process.exit(2);
  }
  if (!args.manifest && !args.auto) args.auto = true;
  return args;
}

// ============================================================================
// MINIMAL 4x4 MATRIX & QUATERNION MATH (column-major, glTF convention)
// ============================================================================
function mat4Id() {
  return new Float64Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
}
function mat4Mul(a, b) {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c*4], b1 = b[c*4+1], b2 = b[c*4+2], b3 = b[c*4+3];
    o[c*4]   = a[0]*b0 + a[4]*b1 + a[8]*b2  + a[12]*b3;
    o[c*4+1] = a[1]*b0 + a[5]*b1 + a[9]*b2  + a[13]*b3;
    o[c*4+2] = a[2]*b0 + a[6]*b1 + a[10]*b2 + a[14]*b3;
    o[c*4+3] = a[3]*b0 + a[7]*b1 + a[11]*b2 + a[15]*b3;
  }
  return o;
}
function mat4FromTRS(t, r, s) {
  const [tx, ty, tz] = t || [0, 0, 0];
  const [qx, qy, qz, qw] = r || [0, 0, 0, 1];
  const [sx, sy, sz] = s || [1, 1, 1];
  const x2 = qx+qx, y2 = qy+qy, z2 = qz+qz;
  const xx = qx*x2, xy = qx*y2, xz = qx*z2;
  const yy = qy*y2, yz = qy*z2, zz = qz*z2;
  const wx = qw*x2, wy = qw*y2, wz = qw*z2;
  return new Float64Array([
    (1-(yy+zz))*sx, (xy+wz)*sx,     (xz-wy)*sx,     0,
    (xy-wz)*sy,     (1-(xx+zz))*sy, (yz+wx)*sy,     0,
    (xz+wy)*sz,     (yz-wx)*sz,     (1-(xx+yy))*sz, 0,
    tx, ty, tz, 1,
  ]);
}
function xformPt(m, x, y, z) {
  return [
    m[0]*x + m[4]*y + m[8]*z  + m[12],
    m[1]*x + m[5]*y + m[9]*z  + m[13],
    m[2]*x + m[6]*y + m[10]*z + m[14],
  ];
}
function xformDir(m, x, y, z) {
  return [
    m[0]*x + m[4]*y + m[8]*z,
    m[1]*x + m[5]*y + m[9]*z,
    m[2]*x + m[6]*y + m[10]*z,
  ];
}

// ============================================================================
// GLB + MESHOPT + QUANTIZATION + INSTANCING DECODER
// ============================================================================
function isRegularFile(p) {
  try { return Boolean(p) && fs.statSync(p).isFile(); } catch { return false; }
}

async function loadMeshopt(explicitPath) {
  if (explicitPath) {
    const resolved = path.resolve(explicitPath);
    if (!isRegularFile(resolved)) {
      throw new Error(`Explicit --meshopt decoder not found: ${explicitPath}`);
    }
    const mod = await import(pathToFileURL(resolved).href);
    const dec = mod.MeshoptDecoder || mod.default;
    if (dec && dec.ready) await dec.ready;
    return dec;
  }
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [process.env.MESHOPT_DECODER].filter(Boolean);
  let cur = scriptDir;
  for (let depth = 0; depth < 6; depth++) {
    candidates.push(path.join(cur, 'node_modules/meshoptimizer/meshopt_decoder.mjs'));
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  candidates.push(path.resolve('node_modules/meshoptimizer/meshopt_decoder.mjs'));
  try {
    candidates.push(path.join(os.homedir(), 'three-live/node_modules/meshoptimizer/meshopt_decoder.mjs'));
  } catch {
    // Ignore when HOME / passwd entry is unavailable in minimal containers.
  }
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      const mod = await import(pathToFileURL(c).href);
      const dec = mod.MeshoptDecoder || mod.default;
      if (dec && dec.ready) await dec.ready;
      return dec;
    }
  }
  return null;
}

const COMP_INFO = {
  5120: { size: 1, normDiv: 127,   get: (dv, o) => dv.getInt8(o) },
  5121: { size: 1, normDiv: 255,   get: (dv, o) => dv.getUint8(o) },
  5122: { size: 2, normDiv: 32767, get: (dv, o) => dv.getInt16(o, true) },
  5123: { size: 2, normDiv: 65535, get: (dv, o) => dv.getUint16(o, true) },
  5125: { size: 4, normDiv: 1,     get: (dv, o) => dv.getUint32(o, true) },
  5126: { size: 4, normDiv: 1,     get: (dv, o) => dv.getFloat32(o, true) },
};
const TYPE_NUM = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

async function loadGlb(glbPath, meshoptPath) {
  const raw = fs.readFileSync(glbPath);
  const magic = raw.readUInt32LE(0);
  if (magic !== 0x46546c67) throw new Error(`Not a valid GLB: ${glbPath}`);
  let off = 12;
  let gltf = null, bin = null;
  while (off < raw.length) {
    const clen = raw.readUInt32LE(off);
    const ctype = raw.readUInt32LE(off + 4);
    const slice = raw.subarray(off + 8, off + 8 + clen);
    if (ctype === 0x4e4f534a) gltf = JSON.parse(slice.toString('utf8'));
    else if (ctype === 0x004e4942) bin = new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength);
    off += 8 + clen;
  }
  const bvs = gltf.bufferViews || [];
  const needsMeshopt = bvs.some((bv) => bv.extensions && bv.extensions.EXT_meshopt_compression);
  let meshopt = null;
  if (needsMeshopt) {
    meshopt = await loadMeshopt(meshoptPath);
    if (!meshopt) {
      throw new Error('GLB uses EXT_meshopt_compression but meshopt_decoder.mjs was not found. Pass --meshopt <path> or export an uncompressed/quantized GLB.');
    }
  }
  const decodedBVs = new Array(bvs.length);
  function getBV(idx) {
    if (decodedBVs[idx]) return decodedBVs[idx];
    const bv = bvs[idx];
    const mo = bv.extensions && bv.extensions.EXT_meshopt_compression;
    if (mo) {
      const srcOff = mo.byteOffset || 0;
      const src = bin.subarray(srcOff, srcOff + mo.byteLength);
      const dst = new Uint8Array(mo.count * mo.byteStride);
      meshopt.decodeGltfBuffer(dst, mo.count, mo.byteStride, src, mo.mode, mo.filter || 'NONE');
      decodedBVs[idx] = dst;
      return dst;
    }
    const bo = bv.byteOffset || 0;
    const dst = bin.subarray(bo, bo + bv.byteLength);
    decodedBVs[idx] = dst;
    return dst;
  }
  function readAccessor(accIdx) {
    const acc = gltf.accessors[accIdx];
    const nComp = TYPE_NUM[acc.type];
    const ci = COMP_INFO[acc.componentType];
    const out = (acc.componentType === 5125 || acc.componentType === 5123) && !acc.normalized && nComp === 1
      ? new Uint32Array(acc.count)
      : new Float32Array(acc.count * nComp);
    if (acc.bufferView != null) {
      const bv = gltf.bufferViews[acc.bufferView];
      const buf = getBV(acc.bufferView);
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const stride = bv.byteStride || (nComp * ci.size);
      const base = acc.byteOffset || 0;
      const norm = Boolean(acc.normalized);
      for (let i = 0; i < acc.count; i++) {
        const p = base + i * stride;
        for (let k = 0; k < nComp; k++) {
          let v = ci.get(dv, p + k * ci.size);
          if (norm) {
            v = v / ci.normDiv;
            if (v < -1) v = -1;
          }
          out[i * nComp + k] = v;
        }
      }
    }
    return { data: out, count: acc.count, nComp };
  }

  // Compute parent links, world matrices, inherited layer & door ancestor
  const nodes = gltf.nodes || [];
  const parent = new Int32Array(nodes.length).fill(-1);
  for (let i = 0; i < nodes.length; i++) {
    for (const ch of (nodes[i].children || [])) parent[ch] = i;
  }
  const worldMat = new Array(nodes.length);
  const nodeLayer = new Array(nodes.length).fill('');
  const doorAnc = new Int32Array(nodes.length).fill(-1);
  const nodePath = new Array(nodes.length).fill('');
  const roots = (gltf.scenes && gltf.scenes[gltf.scene || 0]?.nodes) || [];

  const LAYER_NAMES = new Set(['Floor 1','Floor 2','Floor 3','Basement','Roof','Interiors','Furnishings','Lighting','Site & Ground','Neighborhood']);
  function visit(ni, pMat, pLayer, pDoor, pPath) {
    const nd = nodes[ni];
    const loc = nd.matrix ? new Float64Array(nd.matrix) : mat4FromTRS(nd.translation, nd.rotation, nd.scale);
    const wm = mat4Mul(pMat, loc);
    worldMat[ni] = wm;
    const ex = nd.extras || {};
    const myName = nd.name || `Node_${ni}`;
    let lay = ex.layer || ex.xr?.layer || pLayer;
    if (!lay && LAYER_NAMES.has(myName)) lay = myName;
    if (!lay && myName.startsWith('Batch_')) {
      for (const ln of LAYER_NAMES) {
        if (myName.startsWith('Batch_' + ln.replace(/\s+/g, '_'))) { lay = ln; break; }
      }
    }
    nodeLayer[ni] = lay;
    const dAnc = (ex.door || /_leaf\d*$|_frame$/i.test(myName)) ? (pDoor >= 0 ? pDoor : ni) : pDoor;
    doorAnc[ni] = dAnc;
    const np = pPath ? `${pPath}/${myName}` : myName;
    nodePath[ni] = np;
    for (const ch of (nd.children || [])) visit(ch, wm, lay, dAnc, np);
  }
  for (const r of roots) visit(r, mat4Id(), '', -1, '');
  // Visit any unattached nodes just in case
  for (let i = 0; i < nodes.length; i++) if (!worldMat[i]) visit(i, mat4Id(), '', -1, '');

  return { gltf, nodes, parent, worldMat, nodeLayer, doorAnc, nodePath, readAccessor };
}

// ============================================================================
// EXTRACT WORLD-SPACE TRIANGLES, DOORS, FIXTURES & COVE MARKERS
// ============================================================================
function extractScene(sceneData, manifest) {
  const { gltf, nodes, worldMat, nodeLayer, doorAnc, readAccessor } = sceneData;
  const roles = manifest.layerRoles || {};
  // Exclude non-structural layers from wall-cut/connectivity/gap audits (millwork/cabinets have
  // hollow boxes & 100mm toe-kicks that otherwise mimic sealed voids & floating walls!)
  const ignoreWallLayers = new Set(roles.ignoreForWallCut || ['Interiors', 'Furnishings', 'Lighting', 'Site & Ground', 'Neighborhood']);
  const furnitureLayers = new Set(roles.furniture || ['Furnishings']);
  const siteLayers = new Set(roles.site || ['Site & Ground']);
  const fxRe = new RegExp(roles.fixtureNameRegex || '^(L\\d+_|Sconce_|Pendant_|Recessed_|Downlight_|Can_|Track_|StepLight_|PathLight_|Chandelier_|SurfaceMount_|LinearPendant_|FlushMount_)', 'i');
  const ceilFxRe = new RegExp(roles.ceilingFixtureNameRegex || '^(Recessed_|Downlight_|Can_|Pendant_|Chandelier_|SurfaceMount_|LinearPendant_|FlushMount_|CeilingLight_)', 'i');
  const extFxRe = new RegExp(roles.exteriorFixtureNameRegex || '^(PathLight_|Uplight_|Bollard_|StepLight_|LandscapeLight_|WallPack_|FloodLight_|ExteriorLight_)', 'i');
  const linearFxRe = new RegExp(roles.linearFixtureNameRegex || '(cove|strip|linear|led)', 'i');
  const coveRe = new RegExp(roles.coveNameRegex || '(Cove|Valance|LightSlot|CurtainPocket)', 'i');
  const stairRe = new RegExp(roles.stairNameRegex || '(Stair|Tread|Riser|Landing|Flight)', 'i');

  const wallMatRe = new RegExp(roles.wallMatRegex || '(wall|stucco|drywall|tile|concrete|plaster|gwb|gypsum|siding|cladding|masonry|brick|stone|panel)', 'i');
  const floorMatRe = new RegExp(roles.floorMatRegex || '(floor|slab|paver|deck|concrete|wood|hardwood|tile|stone|carpet|terrazzo|roof|porch)', 'i');
  const ceilingMatRe = new RegExp(roles.ceilingMatRegex || '(ceil|soffit|drywall|gypsum|gwb|plaster|roof)', 'i');
  const millworkRe = new RegExp(roles.millworkNameRegex || '^(?:Kit_|Kitchen_|Vanity_|Bath\\d*_|Pwdr_|Powder_|Clo_|Closet_|WIC_|HallCab_|Cabinet_|Casework_|Millwork_|Toilet_|Tub_|Sink_|Faucet_|Ref_|Fridge_|Oven_|Range_|WD_|Washer|Dryer|Towel|Mirror_)', 'i');

  const siteTerrainRe = new RegExp(roles.terrainMatRegex || '(terrain|meadow|turf|grass|soil|mulch|ground|lawn|earth|bank|gravel|dirt)', 'i');
  const siteWaterRe = new RegExp(roles.waterMatRegex || '(water|pond|pool|stream|fountain)', 'i');
  const siteDeckRe = new RegExp(roles.deckMatRegex || '(deck|plank|wood_?deck|composite_?deck|terrace_?wood)', 'i');
  const siteHardscapeRe = new RegExp(roles.hardscapeMatRegex || '(paver|walk|drive|patio|asphalt|street|curb|gutter|apron|sidewalk|concrete_?pad|hardscape)', 'i');
  const siteRetainingRe = new RegExp(roles.retainingMatRegex || '(retwall|retaining|ret_?wall)', 'i');
  const siteFenceRe = new RegExp(roles.fenceMatRegex || '(fence|trellis|picket|privacy_?screen|slat_?fence)', 'i');
  const siteGateRe = new RegExp(roles.gateMatRegex || '(^gate|gate\\d|_gate)', 'i');
  const siteRailRe = new RegExp(roles.railingMatRegex || '(rail|guardrail|balustrade|handrail|parapet_?rail)', 'i');
  const siteBarkRe = new RegExp(roles.treeTrunkMatRegex || '(bark|trunk)', 'i');
  const siteFoliageRe = new RegExp(roles.foliageMatRegex || '(foliage|leaf|leaves|canopy|fern|shrub|bush|hedge|plant|tree_?crown|grass)', 'i');
  const siteUtilRe = new RegExp(roles.utilityMatRegex || '(mail|hvac|bin_|waste|meter|condenser)', 'i');

  function classifySiteRole(nm, parentNm, matName, explicitRole) {
    if (explicitRole) return explicitRole;
    const tag = `${nm} ${parentNm || ''} ${matName || ''}`;
    if (siteWaterRe.test(tag)) return 'water';
    if (siteFoliageRe.test(tag)) return 'foliage';
    if (siteBarkRe.test(tag)) return 'tree';
    if (siteUtilRe.test(tag)) return 'utility';
    if (siteGateRe.test(nm) || siteGateRe.test(parentNm || '')) return 'gate';
    if (siteFenceRe.test(tag)) return 'fence';
    if (siteRetainingRe.test(tag)) return 'retaining';
    if (siteHardscapeRe.test(tag)) return 'hardscape';
    if (siteDeckRe.test(tag)) return 'deck';
    if (siteRailRe.test(tag)) return 'railing';
    if (siteTerrainRe.test(tag)) return 'terrain';
    return 'other';
  }

  const mats = gltf.materials || [];
  function matInfo(mi) {
    const m = mi != null ? mats[mi] : null;
    if (!m) return { name: '', isGlass: false, isMirror: false, isEmissive: false, isWallLike: false, isFloorLike: false, isCeilingLike: false };
    const nm = m.name || '';
    const alpha = m.alphaMode === 'BLEND' || (m.pbrMetallicRoughness?.baseColorFactor?.[3] ?? 1) < 0.85;
    const isGlass = alpha || /glass|glaz|water|mirror/i.test(nm);
    const isMirror = Boolean(m.extras?.planarMirror || m.extras?.xr?.planarMirror || /mirror/i.test(nm));
    const em = m.emissiveFactor || [0,0,0];
    const isEmissive = (em[0] + em[1] + em[2]) > 0.25 || /led|emissive|lamp|lens|bulb|diffuser/i.test(nm);
    const isWallLike = wallMatRe.test(nm);
    const isFloorLike = floorMatRe.test(nm);
    const isCeilingLike = ceilingMatRe.test(nm);
    return { name: nm, isGlass, isMirror, isEmissive, isWallLike, isFloorLike, isCeilingLike };
  }

  // Classify triangles: store compact flat structures for fast slicing/probing
  // archTris: opaque structural triangles excluding door leaves/frames & non-structural layers
  const archTris = [];      // { ax,ay,az, bx,by,bz, cx,cy,cz, nx,ny,nz, minY,maxY, minX,maxX, minZ,maxZ, isWall, isHorizUp, isHorizDown, isStair, isMillwork, isCove, nodeIdx, name, layer, matIdx, matName, doubleSided }
  const glassTris = [];     // translucent glazing in structural layers
  const furnTris = [];      // furniture-layer triangles for Check 10 (FURNITURE_PLAN) + furniture plan overlay SVGs
  const siteTris = [];      // site/grading/landscape triangles for Checks 12-13 (SITE_GRADING, SITE_LANDSCAPE) + site_plan.svg
  const siteTrees = [];     // { name, x, z, baseY, topY, baseRadius, layer }
  const extFixtures = [];   // exterior landscape lights (PathLight/Uplight/Bollard or layerRoles.exteriorFixtureNameRegex) for Check 13
  const doorBoxes = new Map(); // doorNodeIdx -> { minX,maxX,minY,maxY,minZ,maxZ }
  const leafBoxes = new Map(); // leafNodeIdx -> { minX,maxX,minY,maxY,minZ,maxZ }
  const leafSpanT = new Map(); // leafNodeIdx -> { minT, maxT } along door localX XZ tangent
  const fixtures = [];      // { name, layer, kind, isCeilingCandidate, isInstanced, instCount, pos:[x,y,z], role, matName, auditFill }
  const coveMarkers = [];   // { name, minX,maxX,minY,maxY,minZ,maxZ, isLed }
  const meshStats = { totalTris: 0, archTris: 0, siteTris: 0, instancedNodes: 0 };

  function pushBox(map, key, x, y, z) {
    let b = map.get(key);
    if (!b) { b = { minX: x, maxX: x, minY: y, maxY: y, minZ: z, maxZ: z }; map.set(key, b); }
    else {
      if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x;
      if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
      if (z < b.minZ) b.minZ = z; if (z > b.maxZ) b.maxZ = z;
    }
  }

  // Pre-index named door parent groups (including full-lite doors even without extras.door)
  const isDoorNodeName = (nm) => /^(?:D|GD)\d+[A-Z]?_|_Door\b|_OXO|_OXXO|_Slider\b|_Pocket\b/i.test(nm || '');
  const isMillworkName = (nm) => millworkRe.test(nm || '');
  const isFullLiteDoorAnc = new Int32Array(nodes.length).fill(-1);
  for (let i = 0; i < nodes.length; i++) {
    let cur = i;
    while (cur >= 0) {
      if (nodes[cur].extras?.door || isDoorNodeName(nodes[cur].name)) { isFullLiteDoorAnc[i] = cur; break; }
      cur = sceneData.parent[cur];
    }
  }

  // Collect fixture groups (so multi-part pendants count once per pendant, while instanced cans expand to N!)
  const fixtureGroupSeen = new Set();
  for (let ni = 0; ni < nodes.length; ni++) {
    const nd = nodes[ni];
    const nm = nd.name || '';
    const lay = nodeLayer[ni];
    const ex = nd.extras || {};
    const lRole = ex.xr?.lighting?.role || null;
    const isInst = Boolean(nd.extensions?.EXT_mesh_gpu_instancing);

    // Check punctual lights (skip invisible auditFill if tagged)
    if (nd.extensions?.KHR_lights_punctual) {
      const p = xformPt(worldMat[ni], 0, 0, 0);
      if (!ex.xr?.auditFill) {
        // Record separately as punctual light (not counted as physical ceiling trim mesh)
      }
      void p;
    }

    // Track fixture instances from EXT_mesh_gpu_instancing
    if (isInst) {
      meshStats.instancedNodes++;
      const instExt = nd.extensions.EXT_mesh_gpu_instancing;
      const tAcc = instExt.attributes?.TRANSLATION != null ? readAccessor(instExt.attributes.TRANSLATION) : null;
      if (tAcc && (lay === 'Lighting' || fxRe.test(nm) || lRole)) {
        // Deduplicate Trims + Lenses pair by checking name (still list both in raw summary, mark Lenses as part of Trims if matching!)
        const isLensDup = /_Lenses$|_Lens$/i.test(nm) && nodes.some((o) => (o.name || '') === nm.replace(/_Lenses?$/i, '_Trims'));
        if (!isLensDup) {
          for (let k = 0; k < tAcc.count; k++) {
            const p = xformPt(worldMat[ni], tAcc.data[k*3], tAcc.data[k*3+1], tAcc.data[k*3+2]);
            fixtures.push({
              name: `${nm}[${k}]`,
              groupName: nm,
              layer: lay,
              isCeilingCandidate: ceilFxRe.test(nm) || /recessed|downlight|can|pendant|ceil/i.test(nm),
              isInstanced: true,
              instCount: tAcc.count,
              pos: p.map((v) => +v.toFixed(3)),
              role: lRole || 'unknown',
            });
          }
        }
      }
      continue; // Don't slice foliage/can InstancedMeshes as structural walls!
    }

    if (nd.mesh == null) continue;
    const mesh = gltf.meshes[nd.mesh];
    const wm = worldMat[ni];
    const dAnc = doorAnc[ni] >= 0 ? doorAnc[ni] : isFullLiteDoorAnc[ni];
    // Walk ancestors up to the door root so intermediate wrappers under `*_leafN` still resolve.
    let leafAnc = -1;
    let isDoorLeaf = /_leaf\d*/i.test(nm);
    if (dAnc >= 0) {
      let cur = ni;
      while (cur >= 0) {
        const cn = nodes[cur].name || '';
        if (/_leaf\d*$/i.test(cn)) { leafAnc = cur; isDoorLeaf = true; break; }
        if (cur === dAnc) break;
        cur = sceneData.parent[cur];
      }
    } else if (/_leaf\d*$/i.test(nm)) {
      leafAnc = ni;
    } else if (sceneData.parent[ni] >= 0 && /_leaf\d*$/i.test(nodes[sceneData.parent[ni]].name || '')) {
      leafAnc = sceneData.parent[ni];
      isDoorLeaf = true;
    }
    let leafTang = null;
    if (isDoorLeaf && leafAnc >= 0 && dAnc >= 0) {
      const dlx = xformDir(worldMat[dAnc], 1, 0, 0);
      const dlen = Math.hypot(dlx[0], dlx[2]) || 1;
      leafTang = [dlx[0] / dlen, dlx[2] / dlen];
    }

    const cdv = ex.cdVerify || ex.xr || {};
    const isCoveNode = coveRe.test(nm) || cdv.archRole === 'recessed-cove';
    const isStairNode = stairRe.test(nm) || cdv.archRole === 'stair';
    const isMillNode = isMillworkName(nm) || cdv.archRole === 'millwork';
    const inStructLayer = !ignoreWallLayers.has(lay);
    const inSiteLayer = siteLayers.has(lay);
    const parentNm = sceneData.parent[ni] >= 0 ? (nodes[sceneData.parent[ni]].name || '') : '';

    // Compute node world AABB & check if it's a fixture, site feature, or cove marker
    let nMinX = Infinity, nMaxX = -Infinity, nMinY = Infinity, nMaxY = -Infinity, nMinZ = Infinity, nMaxZ = -Infinity;
    let isTreeTrunkNode = false;
    let trunkPts = null;
    for (const prim of (mesh.primitives || [])) {
      if (prim.mode != null && prim.mode !== 4) continue; // TRIANGLES only
      if (prim.attributes?.POSITION == null) continue;
      const pos = readAccessor(prim.attributes.POSITION);
      const idx = prim.indices != null ? readAccessor(prim.indices).data : null;
      const mi = matInfo(prim.material);
      const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(pos.count / 3);
      meshStats.totalTris += triCount;

      const wantArch = inStructLayer && dAnc < 0 && !mi.isGlass && !mi.isMirror && !mi.isEmissive && !isMillNode && !/railing|rail\d|handrail|gutter|downspout|vent|fascia|mailbox|bin|fence|gate|trellis|tree|plant|terrain/i.test(nm);
      const wantGlass = inStructLayer && dAnc < 0 && mi.isGlass && !mi.isMirror;
      const wantFurn = furnitureLayers.has(lay) && !/art|frame|canvas|rug/i.test(nm);
      const sRole = inSiteLayer ? classifySiteRole(nm, parentNm, mi.name, cdv.siteRole) : null;
      const wantSite = inSiteLayer && sRole !== 'foliage' && sRole !== 'tree';
      if (inSiteLayer && sRole === 'tree') {
        isTreeTrunkNode = true;
        if (!trunkPts) trunkPts = [];
      }

      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx[t*3] : t*3;
        const i1 = idx ? idx[t*3+1] : t*3+1;
        const i2 = idx ? idx[t*3+2] : t*3+2;
        const [ax, ay, az] = xformPt(wm, pos.data[i0*3], pos.data[i0*3+1], pos.data[i0*3+2]);
        const [bx, by, bz] = xformPt(wm, pos.data[i1*3], pos.data[i1*3+1], pos.data[i1*3+2]);
        const [cx, cy, cz] = xformPt(wm, pos.data[i2*3], pos.data[i2*3+1], pos.data[i2*3+2]);

        if (ax < nMinX) nMinX = ax; if (ax > nMaxX) nMaxX = ax;
        if (bx < nMinX) nMinX = bx; if (bx > nMaxX) nMaxX = bx;
        if (cx < nMinX) nMinX = cx; if (cx > nMaxX) nMaxX = cx;
        if (ay < nMinY) nMinY = ay; if (ay > nMaxY) nMaxY = ay;
        if (by < nMinY) nMinY = by; if (by > nMaxY) nMaxY = by;
        if (cy < nMinY) nMinY = cy; if (cy > nMaxY) nMaxY = cy;
        if (az < nMinZ) nMinZ = az; if (az > nMaxZ) nMaxZ = az;
        if (bz < nMinZ) nMinZ = bz; if (bz > nMaxZ) nMaxZ = bz;
        if (cz < nMinZ) nMinZ = cz; if (cz > nMaxZ) nMaxZ = cz;

        if (trunkPts) {
          trunkPts.push(ax, ay, az, bx, by, bz, cx, cy, cz);
        }

        if (dAnc >= 0) {
          pushBox(doorBoxes, dAnc, ax, ay, az);
          pushBox(doorBoxes, dAnc, bx, by, bz);
          pushBox(doorBoxes, dAnc, cx, cy, cz);
        }
        if (isDoorLeaf && leafAnc >= 0) {
          pushBox(leafBoxes, leafAnc, ax, ay, az);
          pushBox(leafBoxes, leafAnc, bx, by, bz);
          pushBox(leafBoxes, leafAnc, cx, cy, cz);
          if (leafTang) {
            const ta = ax * leafTang[0] + az * leafTang[1];
            const tb = bx * leafTang[0] + bz * leafTang[1];
            const tc = cx * leafTang[0] + cz * leafTang[1];
            let sp = leafSpanT.get(leafAnc);
            if (!sp) { sp = { minT: Infinity, maxT: -Infinity }; leafSpanT.set(leafAnc, sp); }
            if (ta < sp.minT) sp.minT = ta; if (ta > sp.maxT) sp.maxT = ta;
            if (tb < sp.minT) sp.minT = tb; if (tb > sp.maxT) sp.maxT = tb;
            if (tc < sp.minT) sp.minT = tc; if (tc > sp.maxT) sp.maxT = tc;
          }
        }
        if (wantFurn) {
          furnTris.push({
            ax, ay, az, bx, by, bz, cx, cy, cz,
            minX: Math.min(ax, bx, cx), maxX: Math.max(ax, bx, cx),
            minY: Math.min(ay, by, cy), maxY: Math.max(ay, by, cy),
            minZ: Math.min(az, bz, cz), maxZ: Math.max(az, bz, cz),
            name: nm,
          });
        }
        if (!wantArch && !wantGlass && !wantSite) continue;

        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        let nx = uy*vz - uz*vy, ny = uz*vx - ux*vz, nz = ux*vy - uy*vx;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen < 1e-9) continue;
        const wmDet = wm[0]*(wm[5]*wm[10] - wm[6]*wm[9]) - wm[4]*(wm[1]*wm[10] - wm[2]*wm[9]) + wm[8]*(wm[1]*wm[6] - wm[2]*wm[5]);
        const nSign = wmDet < 0 ? -1 : 1;
        nx = (nx / nLen) * nSign; ny = (ny / nLen) * nSign; nz = (nz / nLen) * nSign;
        const rec = {
          ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz,
          minX: Math.min(ax, bx, cx), maxX: Math.max(ax, bx, cx),
          minY: Math.min(ay, by, cy), maxY: Math.max(ay, by, cy),
          minZ: Math.min(az, bz, cz), maxZ: Math.max(az, bz, cz),
          isWall: Math.abs(ny) < 0.25,
          isHorizUp: ny > 0.85,
          isHorizDown: ny < -0.85,
          isUpSlope: ny > 0.25,
          isStair: isStairNode || /stair/i.test(mi.name),
          isCove: isCoveNode,
          isCeilingMat: mi.isCeilingLike,
          isFloorMat: mi.isFloorLike,
          isWallMat: mi.isWallLike,
          isWallNetwork: nm === 'WallNetwork' || /wall/i.test(nm) || wallMatRe.test(mi.name),
          siteRole: sRole,
          nodeIdx: ni,
          name: nm,
          layer: lay,
          matIdx: prim.material ?? -1,
          matName: mi.name,
          doubleSided: Boolean(prim.material != null && mats[prim.material]?.doubleSided),
        };
        if (wantArch) { archTris.push(rec); meshStats.archTris++; }
        else if (wantGlass) glassTris.push(rec);
        else if (wantSite) { siteTris.push(rec); meshStats.siteTris++; }
      }
    }

    if (isTreeTrunkNode && trunkPts && Number.isFinite(nMinY)) {
      const yCut = nMinY + 0.65;
      let bMinX = Infinity, bMaxX = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity, cnt = 0;
      for (let k = 0; k < trunkPts.length; k += 3) {
        const px = trunkPts[k], py = trunkPts[k + 1], pz = trunkPts[k + 2];
        if (py <= yCut) {
          if (px < bMinX) bMinX = px; if (px > bMaxX) bMaxX = px;
          if (pz < bMinZ) bMinZ = pz; if (pz > bMaxZ) bMaxZ = pz;
          cnt++;
        }
      }
      const tx = cnt > 0 ? 0.5 * (bMinX + bMaxX) : 0.5 * (nMinX + nMaxX);
      const tz = cnt > 0 ? 0.5 * (bMinZ + bMaxZ) : 0.5 * (nMinZ + nMaxZ);
      const rad = cnt > 0 ? 0.25 * ((bMaxX - bMinX) + (bMaxZ - bMinZ)) : 0.25;
      siteTrees.push({
        name: parentNm && parentNm !== lay ? parentNm : nm,
        x: +tx.toFixed(3),
        z: +tz.toFixed(3),
        baseY: +nMinY.toFixed(3),
        topY: +nMaxY.toFixed(3),
        baseRadius: +Math.max(0.08, rad).toFixed(3),
        canopyRadius: +Math.max(rad, 0.25 * ((nMaxX - nMinX) + (nMaxZ - nMinZ))).toFixed(2),
        layer: lay,
      });
    }

    if (isCoveNode && Number.isFinite(nMinX)) {
      coveMarkers.push({
        name: nm, minX: nMinX, maxX: nMaxX, minY: nMinY, maxY: nMaxY, minZ: nMinZ, maxZ: nMaxZ,
        isLed: lay === 'Lighting' || /^L\d+_|_LED$/i.test(nm) || lRole != null,
      });
    }

    // Track non-instanced fixture meshes (dedupe to top-level Lighting child group)
    if ((lay === 'Lighting' || lRole) && Number.isFinite(nMinX)) {
      let fRoot = ni;
      while (sceneData.parent[fRoot] >= 0 && (nodeLayer[sceneData.parent[fRoot]] === 'Lighting' && nodes[sceneData.parent[fRoot]].name !== 'Lighting')) {
        fRoot = sceneData.parent[fRoot];
      }
      const fName = nodes[fRoot].name || nm;
      if (!fixtureGroupSeen.has(fRoot) && extFxRe.test(fName) && !/^Pt_|_Pool$|_Glow$|_Light$/i.test(fName)) {
        fixtureGroupSeen.add(fRoot);
        extFixtures.push({
          name: fName,
          layer: lay,
          pos: [+(0.5*(nMinX+nMaxX)).toFixed(3), +(0.5*(nMinY+nMaxY)).toFixed(3), +(0.5*(nMinZ+nMaxZ)).toFixed(3)],
          role: lRole || 'exterior',
        });
      }
      // Only collect RCP fixtures from Lighting layer (or interior ceiling candidates); skip millwork/mirror/shelf/cove-pocket/exterior-path LEDs
      const isSubOrExtLed = lay === 'Interiors' || extFxRe.test(fName) || /_LED(_[TBLR]|dn|up)?$|^Cove_.*_LED$/i.test(fName);
      if (!fixtureGroupSeen.has(fRoot) && !isSubOrExtLed && (fxRe.test(fName) || lRole) && !/^Pt_|_Pool$|_Glow$|_Light$/i.test(fName)) {
        fixtureGroupSeen.add(fRoot);
        const isLinear = linearFxRe.test(fName);
        fixtures.push({
          name: fName,
          groupName: fName,
          layer: lay,
          isLinear,
          isCeilingCandidate: !isLinear && (ceilFxRe.test(fName) || /pendant|can|downlight|recessed|chandelier|flushmount|surfacemount/i.test(fName)),
          isInstanced: false,
          instCount: 1,
          pos: [+(0.5*(nMinX+nMaxX)).toFixed(3), +(0.5*(nMinY+nMaxY)).toFixed(3), +(0.5*(nMinZ+nMaxZ)).toFixed(3)],
          bbox: [nMinX, nMaxX, nMinY, nMaxY, nMinZ, nMaxZ].map((v) => +v.toFixed(3)),
          role: lRole || 'unknown',
        });
      }
    }
  }

  // Extract all doors with extras.door + compute exact world-space slide/swing trajectories
  const doors = [];
  for (let ni = 0; ni < nodes.length; ni++) {
    const nd = nodes[ni];
    const dr = nd.extras?.door;
    if (!dr || !Array.isArray(dr.leaves)) continue;
    const wm = worldMat[ni];
    const origin = xformPt(wm, 0, 0, 0);
    const localX = xformDir(wm, 1, 0, 0);
    const localZ = xformDir(wm, 0, 0, 1);
    const lxLen = Math.hypot(localX[0], localX[2]) || 1;
    const lzLen = Math.hypot(localZ[0], localZ[2]) || 1;
    const tx = localX[0] / lxLen, tz = localX[2] / lxLen;
    const nx = localZ[0] / lzLen, nz = localZ[2] / lzLen;
    const box = doorBoxes.get(ni) || { minX: origin[0]-0.4, maxX: origin[0]+0.4, minY: origin[1], maxY: origin[1]+2.4, minZ: origin[2]-0.05, maxZ: origin[2]+0.05 };
    const findDescendantLeaf = (suffix) => {
      const stack = [...(nd.children || [])];
      while (stack.length) {
        const ch = stack.shift();
        if ((nodes[ch].name || '').endsWith(suffix)) return ch;
        if (nodes[ch].children) stack.push(...nodes[ch].children);
      }
      return undefined;
    };
    const leaves = dr.leaves.map((lv) => {
      const childLeaf = findDescendantLeaf(`leaf${lv.index ?? 0}`);
      const lBox = childLeaf != null ? leafBoxes.get(childLeaf) : null;
      const out = { ...lv, leafNodeIdx: childLeaf ?? -1, leafBox: lBox };
      if (lv.motion === 'slide') {
        const wd = xformDir(wm, lv.axis[0], lv.axis[1], lv.axis[2]);
        const wl = Math.hypot(wd[0], wd[1], wd[2]) || 1;
        const axLen = Math.hypot(lv.axis[0], lv.axis[1], lv.axis[2]) || 1;
        out.worldSlideDir = [wd[0]/wl, wd[1]/wl, wd[2]/wl];
        out.worldTravel = lv.travel * (wl / axLen);
        out.worldSlideDelta = [out.worldSlideDir[0]*out.worldTravel, out.worldSlideDir[1]*out.worldTravel, out.worldSlideDir[2]*out.worldTravel];
        const lSpan = childLeaf != null ? leafSpanT.get(childLeaf) : null;
        if (lSpan && Number.isFinite(lSpan.minT) && lSpan.maxT > lSpan.minT) {
          out.leafWidth = +(lSpan.maxT - lSpan.minT).toFixed(4);
        }
      } else if (lv.motion === 'rotate') {
        const pivW = xformPt(wm, lv.pivot[0], lv.pivot[1], lv.pivot[2]);
        const wEst = Math.abs(lv.pivot[0]) * 2 || 0.9;
        // Local free-edge offset from pivot when closed
        const fx0 = lv.pivot[0] > 0 ? -wEst : wEst;
        const rad = (lv.openAngleDeg || 85) * Math.PI / 180;
        // Right-hand rotation around +Y: (x', z') = (x cos + z sin, -x sin + z cos)
        const fx1 = fx0 * Math.cos(rad);
        const fz1 = -fx0 * Math.sin(rad);
        const closedTipW = xformPt(wm, lv.pivot[0] + fx0, 0, lv.pivot[2]);
        const openTipW   = xformPt(wm, lv.pivot[0] + fx1, 0, lv.pivot[2] + fz1);
        const swDir = xformDir(wm, 0, 0, fz1 >= 0 ? 1 : -1);
        const sl = Math.hypot(swDir[0], swDir[2]) || 1;
        out.pivotWorld = pivW;
        out.closedTipWorld = closedTipW;
        out.openTipWorld = openTipW;
        out.worldSwingDir = [swDir[0]/sl, swDir[2]/sl];
        out.leafWidth = wEst;
      }
      return out;
    });
    const op = leaves[0]?.operation || 'unknown';
    const spanW = Math.hypot((box.maxX - box.minX) * tx, (box.maxZ - box.minZ) * tz) || Math.max(box.maxX - box.minX, box.maxZ - box.minZ);
    doors.push({
      nodeIdx: ni,
      name: nd.name || `Door_${ni}`,
      layer: nodeLayer[ni],
      operation: op,
      origin,
      tangentXZ: [tx, tz],
      normalXZ: [nx, nz],
      box,
      widthEst: +spanW.toFixed(3),
      leaves,
    });
  }

  return { archTris, glassTris, furnTris, siteTris, siteTrees, extFixtures, doors, fixtures, coveMarkers, meshStats };
}

// ============================================================================
// EXACT TRIANGLE-PLANE SLICING & 2D GEOMETRY HELPERS
// ============================================================================
function sliceTrisAtY(tris, y, verticalOnly = true) {
  const segs = [];
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    if (verticalOnly && !t.isWall) continue;
    if (y < t.minY || y > t.maxY) continue;
    const da = t.ay - y, db = t.by - y, dc = t.cy - y;
    const pts = [];
    if ((da <= 0 && db > 0) || (da > 0 && db <= 0)) {
      const f = da / (da - db); pts.push([t.ax + f*(t.bx-t.ax), t.az + f*(t.bz-t.az)]);
    }
    if ((db <= 0 && dc > 0) || (db > 0 && dc <= 0)) {
      const f = db / (db - dc); pts.push([t.bx + f*(t.cx-t.bx), t.bz + f*(t.cz-t.bz)]);
    }
    if ((dc <= 0 && da > 0) || (dc > 0 && da <= 0)) {
      const f = dc / (dc - da); pts.push([t.cx + f*(t.ax-t.cx), t.cz + f*(t.az-t.cz)]);
    }
    if (pts.length === 2) {
      const len = Math.hypot(pts[1][0]-pts[0][0], pts[1][1]-pts[0][1]);
      if (len > 0.002) {
        segs.push({ x0: pts[0][0], z0: pts[0][1], x1: pts[1][0], z1: pts[1][1], nx: t.nx, nz: t.nz, len, tri: t });
      }
    }
  }
  return segs;
}

function sliceTrisAtVerticalPlane(tris, axis, coord) {
  // axis === 'X' => plane x = coord, returns segments in (u=z, v=y)
  // axis === 'Z' => plane z = coord, returns segments in (u=x, v=y)
  const segs = [];
  const isX = axis.toUpperCase() === 'X';
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    if (isX ? (coord < t.minX || coord > t.maxX) : (coord < t.minZ || coord > t.maxZ)) continue;
    const da = (isX ? t.ax : t.az) - coord;
    const db = (isX ? t.bx : t.bz) - coord;
    const dc = (isX ? t.cx : t.cz) - coord;
    const ua = isX ? t.az : t.ax, ub = isX ? t.bz : t.bx, uc = isX ? t.cz : t.cx;
    const pts = [];
    if ((da <= 0 && db > 0) || (da > 0 && db <= 0)) {
      const f = da / (da - db); pts.push([ua + f*(ub-ua), t.ay + f*(t.by-t.ay)]);
    }
    if ((db <= 0 && dc > 0) || (db > 0 && dc <= 0)) {
      const f = db / (db - dc); pts.push([ub + f*(uc-ub), t.by + f*(t.cy-t.by)]);
    }
    if ((dc <= 0 && da > 0) || (dc > 0 && da <= 0)) {
      const f = dc / (dc - da); pts.push([uc + f*(ua-uc), t.cy + f*(t.ay-t.cy)]);
    }
    if (pts.length === 2 && Math.hypot(pts[1][0]-pts[0][0], pts[1][1]-pts[0][1]) > 0.002) {
      segs.push({ u0: pts[0][0], v0: pts[0][1], u1: pts[1][0], v1: pts[1][1], tri: t });
    }
  }
  return segs;
}

function pointInTriXZ(px, pz, t) {
  if (px < t.minX - 1e-4 || px > t.maxX + 1e-4 || pz < t.minZ - 1e-4 || pz > t.maxZ + 1e-4) return null;
  const v0x = t.cx - t.ax, v0z = t.cz - t.az;
  const v1x = t.bx - t.ax, v1z = t.bz - t.az;
  const v2x = px - t.ax,   v2z = pz - t.az;
  const d00 = v0x*v0x + v0z*v0z;
  const d01 = v0x*v1x + v0z*v1z;
  const d02 = v0x*v2x + v0z*v2z;
  const d11 = v1x*v1x + v1z*v1z;
  const d12 = v1x*v2x + v1z*v2z;
  const denom = d00*d11 - d01*d01;
  if (Math.abs(denom) < 1e-10) return null;
  const inv = 1 / denom;
  const u = (d11*d02 - d01*d12) * inv;
  const v = (d00*d12 - d01*d02) * inv;
  if (u >= -1e-4 && v >= -1e-4 && (u + v) <= 1.0001) {
    return t.ay + u*(t.cy - t.ay) + v*(t.by - t.ay);
  }
  return null;
}

function segIntersect2D(ax, az, bx, bz, cx, cz, dx, dz) {
  const rX = bx - ax, rZ = bz - az;
  const sX = dx - cx, sZ = dz - cz;
  const denom = rX*sZ - rZ*sX;
  if (Math.abs(denom) < 1e-9) return null;
  const qpx = cx - ax, qpz = cz - az;
  const t = (qpx*sZ - qpz*sX) / denom;
  const u = (qpx*rZ - qpz*rX) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return t;
  return null;
}

function distPtToSeg2D(px, pz, x0, z0, x1, z1) {
  const dx = x1 - x0, dz = z1 - z0;
  const l2 = dx*dx + dz*dz;
  if (l2 < 1e-10) return Math.hypot(px - x0, pz - z0);
  const t = Math.max(0, Math.min(1, ((px - x0)*dx + (pz - z0)*dz) / l2));
  return Math.hypot(px - (x0 + t*dx), pz - (z0 + t*dz));
}

function dirStr(dx, dz) {
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? '+X (E)' : '-X (W)';
  return dz >= 0 ? '+Z (S)' : '-Z (N)';
}

function parseDirToken(d) {
  const map = { '+x':[1,0], '-x':[-1,0], 'e':[1,0], 'w':[-1,0], '+z':[0,1], '-z':[0,-1], 's':[0,1], 'n':[0,-1] };
  if (typeof d === 'string') return map[d.trim().toLowerCase()] || null;
  if (Array.isArray(d) && d.length === 2) {
    const l = Math.hypot(d[0], d[1]) || 1;
    return [d[0]/l, d[1]/l];
  }
  return null;
}

// ============================================================================
// BUILD 2D SOLID-WALL GRID (rasterize cut segments + test wall interior via rays)
// ============================================================================
function buildSpatialSegGrid(segs, bounds, cellM = 0.5) {
  const [x0, x1, z0, z1] = bounds;
  const nx = Math.max(1, Math.ceil((x1 - x0) / cellM));
  const nz = Math.max(1, Math.ceil((z1 - z0) / cellM));
  const cells = new Array(nx * nz);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const ix0 = Math.max(0, Math.floor((Math.min(s.x0, s.x1) - x0) / cellM));
    const ix1 = Math.min(nx-1, Math.floor((Math.max(s.x0, s.x1) - x0) / cellM));
    const iz0 = Math.max(0, Math.floor((Math.min(s.z0, s.z1) - z0) / cellM));
    const iz1 = Math.min(nz-1, Math.floor((Math.max(s.z0, s.z1) - z0) / cellM));
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const k = iz * nx + ix;
        if (!cells[k]) cells[k] = [];
        cells[k].push(s);
      }
    }
  }
  function queryBox(qx0, qx1, qz0, qz1) {
    const ix0 = Math.max(0, Math.floor((qx0 - x0) / cellM));
    const ix1 = Math.min(nx-1, Math.floor((qx1 - x0) / cellM));
    const iz0 = Math.max(0, Math.floor((qz0 - z0) / cellM));
    const iz1 = Math.min(nz-1, Math.floor((qz1 - z0) / cellM));
    const seen = new Set();
    const out = [];
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const arr = cells[iz * nx + ix];
        if (!arr) continue;
        for (const s of arr) if (!seen.has(s)) { seen.add(s); out.push(s); }
      }
    }
    return out;
  }
  return { queryBox };
}

function buildSpatialTriGridXZ(tris, bounds, cellM = 0.8) {
  const [x0, x1, z0, z1] = bounds;
  const nx = Math.max(1, Math.ceil((x1 - x0) / cellM));
  const nz = Math.max(1, Math.ceil((z1 - z0) / cellM));
  const cells = new Array(nx * nz);
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    if (t.maxX < x0 || t.minX > x1 || t.maxZ < z0 || t.minZ > z1) continue;
    const ix0 = Math.max(0, Math.floor((t.minX - x0) / cellM));
    const ix1 = Math.min(nx-1, Math.floor((t.maxX - x0) / cellM));
    const iz0 = Math.max(0, Math.floor((t.minZ - z0) / cellM));
    const iz1 = Math.min(nz-1, Math.floor((t.maxZ - z0) / cellM));
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const k = iz * nx + ix;
        if (!cells[k]) cells[k] = [];
        cells[k].push(t);
      }
    }
  }
  function at(px, pz) {
    const ix = Math.floor((px - x0) / cellM);
    const iz = Math.floor((pz - z0) / cellM);
    if (ix < 0 || ix >= nx || iz < 0 || iz >= nz) return [];
    return cells[iz * nx + ix] || [];
  }
  return { at };
}

function isPointInsideHostWall(
  px, pz, wallNormX, wallNormZ, segGrid, halfSearch = 0.14, faceTargetD = null, faceTol = null,
) {
  // Check that solid wall face segments straddle (px, pz) on BOTH +normal and -normal sides
  // (each within 1.2cm..halfSearch). Also tracks outward-facing surfaces closest to `faceTargetD`
  // (or farthest within `halfSearch` when omitted) so multi-wythe exterior walls report accurate
  // outer thickness and face materials without being fooled by internal seams or nearby panels.
  const nearby = segGrid.queryBox(px - halfSearch, px + halfSearch, pz - halfSearch, pz + halfSearch);
  let hasPos = false, hasNeg = false;
  let posD = Infinity, negD = Infinity;
  let hasPosFace = false, hasNegFace = false;
  let posFaceD = -1, negFaceD = -1;
  let posFaceErr = Infinity, negFaceErr = Infinity;
  let posMatIdx = -1, negMatIdx = -1;
  let posMatName = '', negMatName = '';
  const pickBetter = (d, mIdx, prevHas, prevD, prevErr, prevMat) => {
    if (faceTargetD != null) {
      const err = Math.abs(d - faceTargetD);
      if (faceTol != null && err > faceTol) return false;
      if (!prevHas || err < prevErr - 1e-6) return true;
      if (Math.abs(err - prevErr) <= 1e-6) return d > prevD + 1e-6 || (Math.abs(d - prevD) <= 1e-6 && mIdx < prevMat);
      return false;
    }
    if (!prevHas || d > prevD + 1e-6) return true;
    return Math.abs(d - prevD) <= 1e-6 && mIdx < prevMat;
  };
  for (const s of nearby) {
    const dot = s.nx * wallNormX + s.nz * wallNormZ;
    const ds = Boolean(s.tri?.doubleSided);
    const mIdx = s.tri?.matIdx ?? -1;
    const t1 = segIntersect2D(px, pz, px + wallNormX * halfSearch, pz + wallNormZ * halfSearch, s.x0, s.z0, s.x1, s.z1);
    if (t1 != null) {
      const d1 = t1 * halfSearch;
      if (d1 >= 0.012) {
        hasPos = true;
        posD = Math.min(posD, d1);
        const alignedPos = ds ? Math.abs(dot) >= 0.5 : dot >= 0.5;
        if (alignedPos && pickBetter(d1, mIdx, hasPosFace, posFaceD, posFaceErr, posMatIdx)) {
          hasPosFace = true;
          posFaceD = d1;
          posFaceErr = faceTargetD != null ? Math.abs(d1 - faceTargetD) : 0;
          posMatIdx = mIdx;
          posMatName = s.tri?.matName || '';
        }
      }
    }
    const t2 = segIntersect2D(px, pz, px - wallNormX * halfSearch, pz - wallNormZ * halfSearch, s.x0, s.z0, s.x1, s.z1);
    if (t2 != null) {
      const d2 = t2 * halfSearch;
      if (d2 >= 0.012) {
        hasNeg = true;
        negD = Math.min(negD, d2);
        const alignedNeg = ds ? Math.abs(dot) >= 0.5 : dot <= -0.5;
        if (alignedNeg && pickBetter(d2, mIdx, hasNegFace, negFaceD, negFaceErr, negMatIdx)) {
          hasNegFace = true;
          negFaceD = d2;
          negFaceErr = faceTargetD != null ? Math.abs(d2 - faceTargetD) : 0;
          negMatIdx = mIdx;
          negMatName = s.tri?.matName || '';
        }
      }
    }
  }
  return {
    enclosed: hasPos && hasNeg,
    thickness: (hasPos && hasNeg) ? (posD + negD) : 0,
    outerThickness: (hasPosFace && hasNegFace) ? (posFaceD + negFaceD) : 0,
    hasPosFace,
    hasNegFace,
    posMatIdx,
    negMatIdx,
    posMatName,
    negMatName,
  };
}

// ============================================================================
// AUTO-DETECT LEVELS WHEN --levels NOT PASSED
// ============================================================================
function inferLevels(archTris, levelsFlag) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const t of archTris) {
    if (!t.isWall) continue;
    if (t.minX < minX) minX = t.minX; if (t.maxX > maxX) maxX = t.maxX;
    if (t.minZ < minZ) minZ = t.minZ; if (t.maxZ > maxZ) maxZ = t.maxZ;
  }
  const pad = 1.0;
  const boundsXZ = [+(minX-pad).toFixed(2), +(maxX+pad).toFixed(2), +(minZ-pad).toFixed(2), +(maxZ+pad).toFixed(2)];
  if (levelsFlag) {
    return levelsFlag.split(',').map((tok) => {
      const [id, ffe, clg] = tok.split(':');
      const ffeY = parseFloat(ffe), ceilingY = parseFloat(clg);
      return {
        id: id.trim(), name: id.trim(), ffeY, ceilingY, plenumTopY: ceilingY + 0.42,
        planCutY: +(ffeY + 1.22).toFixed(3),
        rcpBandMinY: +(ceilingY - 0.70).toFixed(3),
        rcpBandMaxY: +(ceilingY + 0.40).toFixed(3),
        boundsXZ,
      };
    });
  }
  // Histogram horizontal upward/downward surface area by 5cm Y bins (tracking 2mm sub-bins for exact datum recovery).
  // Exclude ceiling/plenum/roof/cove tops from floor FFE candidates, and prefer finished ceiling undersides below plenum slabs.
  const CEIL_OR_ROOF_NAME_RE = /ceil|clg|soffit|plenum|cove|roof|parapet|coping|gutter|fascia/i;
  const FLOOR_NAME_RE = /floor|slab|deck|balcony|paver|terrace|garage/i;
  const CEIL_OR_ROOF_MAT_RE = /ceil|clg|soffit|plenum|roof|shingle|membrane|gutter|coping/i;
  const FLOOR_ONLY_MAT_RE = /floor|paver|hardwood|carpet|parquet|terrazzo|plank|deck|tile/i;

  function addBin(map, y, a) {
    const bin = Math.round(y * 20) / 20;
    const sub = Math.round(y * 500) / 500;
    let e = map.get(bin);
    if (!e) { e = { area: 0, subs: new Map() }; map.set(bin, e); }
    e.area += a;
    e.subs.set(sub, (e.subs.get(sub) || 0) + a);
  }
  function exactBinY(bin, entry) {
    let bestY = bin, bestA = -1;
    for (const [sy, sa] of entry.subs.entries()) {
      if (sa > bestA) { bestA = sa; bestY = sy; }
    }
    return +bestY.toFixed(3);
  }

  const upFloorBins = new Map(), upAllBins = new Map();
  const dnCeilBins = new Map(), dnAllBins = new Map();
  for (const t of archTris) {
    const a = 0.5 * Math.abs((t.bx-t.ax)*(t.cz-t.az) - (t.cx-t.ax)*(t.bz-t.az));
    if (a < 0.01) continue;
    const triY = (t.ay + t.by + t.cy) / 3;
    const nm = t.name || '';
    const mn = t.matName || '';
    const isRoofLayer = /^roof$/i.test(t.layer || '');
    const isCeilOrRoof =
      isRoofLayer ||
      t.isCove ||
      (CEIL_OR_ROOF_NAME_RE.test(nm) && !FLOOR_NAME_RE.test(nm)) ||
      CEIL_OR_ROOF_MAT_RE.test(mn);
    const isFloorSlabUnderside =
      !CEIL_OR_ROOF_NAME_RE.test(nm) &&
      !CEIL_OR_ROOF_MAT_RE.test(mn) &&
      (FLOOR_NAME_RE.test(nm) || FLOOR_ONLY_MAT_RE.test(mn));

    if (t.isHorizUp && triY >= -0.15) {
      addBin(upAllBins, triY, a);
      if (!isCeilOrRoof) addBin(upFloorBins, triY, a);
    }
    if (t.isHorizDown && triY > 2.0) {
      addBin(dnAllBins, triY, a);
      if (!isFloorSlabUnderside) addBin(dnCeilBins, triY, a);
    }
  }

  const floorSource = [...upFloorBins.values()].some((e) => e.area > 25) ? upFloorBins : upAllBins;
  const floors = [...floorSource.entries()]
    .filter(([, e]) => e.area > 25)
    .map(([bin, e]) => ({ bin, y: exactBinY(bin, e), a: e.area }))
    .sort((a, b) => a.y - b.y);
  const dedup = [];
  for (const cand of floors) {
    if (!dedup.length || cand.y - dedup[dedup.length - 1].y > 2.0) {
      dedup.push(cand);
    } else {
      const prev = dedup[dedup.length - 1];
      const gap = cand.y - prev.y;
      const prevDn =
        (dnAllBins.get(prev.bin)?.area || 0) +
        (dnAllBins.get(Math.round((prev.bin - 0.05) * 20) / 20)?.area || 0);
      // Untagged graybox fallback: if a lower upward plane is a thin ceiling sheet right below a floor slab, prefer the upper floor slab.
      const prevLooksLikeCeilingTop = gap >= 0.15 && gap <= 0.75 && prevDn > prev.a * 0.5 && cand.a >= prev.a * 0.5;
      if (prevLooksLikeCeilingTop || cand.a > prev.a) dedup[dedup.length - 1] = cand;
    }
  }
  // Pair each floor with dominant finished ceiling underside 2.3..4.2m above (excluding plenum slab undersides & roof top)
  const levels = [];
  for (let i = 0; i < dedup.length; i++) {
    const fl = dedup[i];
    const nextFl = dedup[i + 1] || null;
    const maxCeilY = nextFl ? Math.min(fl.y + 4.2, nextFl.y - 0.05) : fl.y + 4.2;
    const collectCands = (binMap) =>
      [...binMap.entries()]
        .map(([bin, e]) => ({ bin, y: exactBinY(bin, e), a: e.area }))
        .filter((c) => c.y - fl.y >= 2.3 && c.y <= maxCeilY && c.a > 20)
        .sort((a, b) => b.a - a.a);
    let cands = collectCands(dnCeilBins);
    if (!cands.length) cands = collectCands(dnAllBins);
    if (!cands.length) continue;
    const top = cands[0];
    let chosen = top;
    for (const c of cands) {
      if (c.y < top.y && top.y - c.y >= 0.10 && top.y - c.y <= 0.65 && c.a >= top.a * 0.55) {
        if (chosen === top || c.a > chosen.a) chosen = c;
      }
    }
    const ceilingY = chosen.y;
    const plenumTopY = nextFl ? nextFl.y : +(ceilingY + 0.45).toFixed(3);
    const id = `F${levels.length + 1}`;
    levels.push({
      id, name: `Level ${levels.length + 1}`, ffeY: fl.y, ceilingY, plenumTopY,
      planCutY: +(fl.y + 1.22).toFixed(3),
      rcpBandMinY: +(ceilingY - 0.70).toFixed(3),
      rcpBandMaxY: +(ceilingY + 0.40).toFixed(3),
      boundsXZ,
    });
  }
  return levels;
}

// ============================================================================
// 2D ROOM-CONNECTIVITY BFS (catches walls with no door opening / sealed rooms!)
// ============================================================================
function runConnectivityBFS(segs, glassSegs, floorGrid, lv, cellM, minVoidAreaM2, doorList, manifestRooms) {
  const [x0, x1, z0, z1] = lv.boundsXZ;
  const W = Math.ceil((x1 - x0) / cellM);
  const H = Math.ceil((z1 - z0) / cellM);
  // 0 = free, 1 = blocked (wall or fixed glass)
  const grid = new Uint8Array(W * H);
  function rasterSeg(s) {
    const steps = Math.max(1, Math.ceil(s.len / (cellM * 0.4)));
    for (let k = 0; k <= steps; k++) {
      const f = k / steps;
      const ix = Math.floor(((s.x0 + f*(s.x1-s.x0)) - x0) / cellM);
      const iz = Math.floor(((s.z0 + f*(s.z1-s.z0)) - z0) / cellM);
      if (ix >= 0 && ix < W && iz >= 0 && iz < H) grid[iz*W + ix] = 1;
    }
  }
  for (const s of segs) rasterSeg(s);
  for (const s of glassSegs) rasterSeg(s);

  // Determine which cells have a floor slab near lv.ffeY (so we only report interior sealed rooms, not wall cavities or exterior)
  const hasFloor = new Uint8Array(W * H);
  for (let iz = 0; iz < H; iz++) {
    const pz = z0 + (iz + 0.5) * cellM;
    for (let ix = 0; ix < W; ix++) {
      if (grid[iz*W + ix]) continue;
      const px = x0 + (ix + 0.5) * cellM;
      const tris = floorGrid.at(px, pz);
      for (const t of tris) {
        if (t.minY > lv.ffeY + 0.25 || t.maxY < lv.ffeY - 0.35) continue;
        const hy = pointInTriXZ(px, pz, t);
        if (hy != null && Math.abs(hy - lv.ffeY) <= 0.30) { hasFloor[iz*W + ix] = 1; break; }
      }
    }
  }

  // BFS from outside border (exterior reaches every exterior door opening -> inside every connected room!)
  // plus any declared entrySeedsXZ (essential for upper floors reached by stairs!)
  const visited = new Uint8Array(W * H);
  const q = new Int32Array(W * H);
  let qh = 0, qt = 0;
  function seed(ix, iz) {
    if (ix < 0 || ix >= W || iz < 0 || iz >= H) return;
    const k = iz*W + ix;
    if (grid[k] || visited[k]) return;
    visited[k] = 1;
    q[qt++] = k;
  }
  // Seed perimeter
  for (let ix = 0; ix < W; ix++) { seed(ix, 0); seed(ix, H-1); }
  for (let iz = 0; iz < H; iz++) { seed(0, iz); seed(W-1, iz); }
  // Seed declared entry seeds
  for (const [sx, sz] of (lv.entrySeedsXZ || [])) {
    seed(Math.floor((sx - x0) / cellM), Math.floor((sz - z0) / cellM));
  }
  // In auto mode (no entrySeedsXZ), also seed both sides of every door on this level? NO — only seed the
  // largest interior component + exterior so a sealed room with ZERO doors still gets caught!
  // Wait: for F2 with an enclosed stair, seed stairwell/open-to-below cells (no floor inside bounds) OR largest floor component!
  function drain() {
    while (qh < qt) {
      const k = q[qh++];
      const ix = k % W, iz = (k / W) | 0;
      if (ix > 0)   seed(ix-1, iz);
      if (ix < W-1) seed(ix+1, iz);
      if (iz > 0)   seed(ix, iz-1);
      if (iz < H-1) seed(ix, iz+1);
    }
  }
  drain();

  // Label every remaining unvisited connected component that has floor area
  const compId = new Int32Array(W * H).fill(-1);
  const comps = [];
  for (let k = 0; k < W * H; k++) {
    if (grid[k] || visited[k] || compId[k] >= 0) continue;
    const cid = comps.length;
    let count = 0, floorCount = 0, sumX = 0, sumZ = 0;
    let bMinX = Infinity, bMaxX = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity;
    let lh = 0, lt = 0;
    compId[k] = cid; q[lt++] = k;
    const sampleCells = [];
    while (lh < lt) {
      const ck = q[lh++];
      const ix = ck % W, iz = (ck / W) | 0;
      count++;
      if (hasFloor[ck]) floorCount++;
      const px = x0 + (ix + 0.5) * cellM;
      const pz = z0 + (iz + 0.5) * cellM;
      sumX += px; sumZ += pz;
      if (px < bMinX) bMinX = px; if (px > bMaxX) bMaxX = px;
      if (pz < bMinZ) bMinZ = pz; if (pz > bMaxZ) bMaxZ = pz;
      if ((ix + iz) % 2 === 0 && sampleCells.length < 2500) sampleCells.push([px, pz]);
      const nbrs = [];
      if (ix > 0) nbrs.push(ck-1);
      if (ix < W-1) nbrs.push(ck+1);
      if (iz > 0) nbrs.push(ck-W);
      if (iz < H-1) nbrs.push(ck+W);
      for (const nk of nbrs) {
        if (!grid[nk] && !visited[nk] && compId[nk] < 0) { compId[nk] = cid; q[lt++] = nk; }
      }
    }
    const areaM2 = count * cellM * cellM;
    const floorAreaM2 = floorCount * cellM * cellM;
    // Compute max clearance from walls: reject thin L-shaped hollow wall cavities (radius <= 20cm)!
    const clearR = Math.max(2, Math.ceil(0.18 / cellM));
    let hasRoomCore = false;
    let coreX = sumX / count, coreZ = sumZ / count;
    const renderCells = [];
    for (let i = 0; i < sampleCells.length; i++) {
      const [px, pz] = sampleCells[i];
      const ix = Math.floor((px - x0) / cellM), iz = Math.floor((pz - z0) / cellM);
      if (!hasRoomCore && ix >= clearR && ix < W - clearR && iz >= clearR && iz < H - clearR) {
        let ok = true;
        for (let dz = -clearR; dz <= clearR && ok; dz++) {
          for (let dx = -clearR; dx <= clearR; dx++) {
            if (grid[(iz+dz)*W + (ix+dx)]) { ok = false; break; }
          }
        }
        if (ok) { hasRoomCore = true; coreX = px; coreZ = pz; }
      }
      renderCells.push([px, pz]);
    }
    if (floorAreaM2 >= minVoidAreaM2 && hasRoomCore) {
      const touchingDoors = doorList.filter((d) =>
        d.origin[0] >= bMinX - 0.35 && d.origin[0] <= bMaxX + 0.35 &&
        d.origin[2] >= bMinZ - 0.35 && d.origin[2] <= bMaxZ + 0.35
      ).map((d) => d.name);
      // Coalesce interior cells into compact horizontal spans for crisp exact-shape SVG shading
      const rowSpans = [];
      const izLo = Math.max(0, Math.floor((bMinZ - z0) / cellM));
      const izHi = Math.min(H - 1, Math.floor((bMaxZ - z0) / cellM));
      const ixLo = Math.max(0, Math.floor((bMinX - x0) / cellM));
      const ixHi = Math.min(W - 1, Math.floor((bMaxX - x0) / cellM));
      for (let iz = izLo; iz <= izHi; iz++) {
        let runStart = -1;
        for (let ix = ixLo; ix <= ixHi + 1; ix++) {
          const hit = ix <= ixHi && compId[iz*W + ix] === cid && hasFloor[iz*W + ix];
          if (hit && runStart < 0) runStart = ix;
          else if (!hit && runStart >= 0) {
            rowSpans.push([x0 + runStart*cellM, x0 + ix*cellM, z0 + iz*cellM, z0 + (iz+1)*cellM]);
            runStart = -1;
          }
        }
      }
      comps.push({
        cid, areaM2: +areaM2.toFixed(2), floorAreaM2: +floorAreaM2.toFixed(2),
        center: [+coreX.toFixed(2), +coreZ.toFixed(2)],
        bbox: [+bMinX.toFixed(2), +bMaxX.toFixed(2), +bMinZ.toFixed(2), +bMaxZ.toFixed(2)],
        touchingDoors, rowSpans,
      });
    }
  }

  // Check declared manifest rooms
  const roomResults = [];
  for (const r of (manifestRooms || [])) {
    const ix = Math.floor((r.seedXZ[0] - x0) / cellM);
    const iz = Math.floor((r.seedXZ[1] - z0) / cellM);
    const inB = ix >= 0 && ix < W && iz >= 0 && iz < H;
    const k = inB ? iz*W + ix : -1;
    const blocked = k < 0 || grid[k] === 1;
    const reached = k >= 0 && visited[k] === 1;
    roomResults.push({ ...r, blocked, reached, compId: k >= 0 ? compId[k] : -1 });
  }
  return { W, H, cellM, bounds: lv.boundsXZ, sealedVoids: comps, roomResults };
}

// ============================================================================
// SVG DIAGNOSTIC RENDERERS (exact metric world bounds for direct PDF overlay!)
// ============================================================================
function esc(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

function writePlanSvg(outPath, lv, segs, glassSegs, doorFindings, bfs, gapMarkers, manifestWalls, manifestRooms, wallColor = '#111111') {
  const [x0, x1, z0, z1] = lv.boundsXZ;
  const spanX = x1 - x0, spanZ = z1 - z0;
  const pxPerM = 90;
  const W = Math.round(spanX * pxPerM), H = Math.round(spanZ * pxPerM);
  const sx = (x) => ((x - x0) * pxPerM).toFixed(1);
  const sz = (z) => ((z - z0) * pxPerM).toFixed(1);

  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-bounds="${x0},${x1},${z0},${z1}">`,
    `<rect width="100%" height="100%" fill="white"/>`,
    // Subtle 1m metric grid (faint)
    `<g stroke="#eeeeee" stroke-width="0.6">`,
  ];
  for (let x = Math.ceil(x0); x <= Math.floor(x1); x++) lines.push(`<line x1="${sx(x)}" y1="0" x2="${sx(x)}" y2="${H}"/>`);
  for (let z = Math.ceil(z0); z <= Math.floor(z1); z++) lines.push(`<line x1="0" y1="${sz(z)}" x2="${W}" y2="${sz(z)}"/>`);
  lines.push(`</g>`);

  // Sealed unreachable voids — exact cell spans (no giant L-shaped bbox leak!)
  if (bfs.sealedVoids.length) {
    lines.push(`<g>`);
    for (const v of bfs.sealedVoids) {
      for (const [rx0, rx1, rz0, rz1] of (v.rowSpans || [])) {
        lines.push(`<rect x="${sx(rx0)}" y="${sz(rz0)}" width="${((rx1-rx0)*pxPerM+0.4).toFixed(1)}" height="${((rz1-rz0)*pxPerM+0.4).toFixed(1)}" fill="#ff00aa" fill-opacity="0.22" stroke="none"/>`);
      }
      lines.push(`<text x="${sx(v.center[0])}" y="${sz(v.center[1])}" fill="#990066" font-size="13" font-family="monospace" text-anchor="middle" font-weight="bold">SEALED ${v.floorAreaM2}m²</text>`);
    }
    lines.push(`</g>`);
  }

  // Expected manifest walls (faint blue dashed centerline)
  if (manifestWalls.length) {
    lines.push(`<g>`);
    for (const w of manifestWalls) {
      lines.push(`<line x1="${sx(w.start[0])}" y1="${sz(w.start[1])}" x2="${sx(w.end[0])}" y2="${sz(w.end[1])}" stroke="#0066ff" stroke-opacity="0.45" stroke-width="2.2" stroke-dasharray="6,3"/>`);
    }
    lines.push(`</g>`);
  }

  // Glazing cut segments (cyan)
  lines.push(`<g>`);
  for (const s of glassSegs) lines.push(`<line x1="${sx(s.x0)}" y1="${sz(s.z0)}" x2="${sx(s.x1)}" y2="${sz(s.z1)}" stroke="#0099cc" stroke-width="2.2"/>`);
  lines.push(`</g>`);

  // Structural wall cut segments (configurable --wall-color, e.g. #dc1414 for direct vivid overlays!)
  lines.push(`<g>`);
  for (const s of segs) lines.push(`<line x1="${sx(s.x0)}" y1="${sz(s.z0)}" x2="${sx(s.x1)}" y2="${sz(s.z1)}" stroke="${esc(wallColor)}" stroke-width="2.4"/>`);
  lines.push(`</g>`);

  // Doors: bold pocket arrows w/ explicit polygon arrowheads & swing arcs (100% renderer-portable!)
  lines.push(`<g font-family="monospace" font-size="10">`);
  for (const df of doorFindings) {
    const d = df.door;
    const col = df.status === 'FAIL' ? '#dd1111' : (df.status === 'WARN' ? '#dd7700' : '#009933');
    const hw = d.widthEst * 0.5;
    const ax0 = d.origin[0] - d.tangentXZ[0]*hw, az0 = d.origin[2] - d.tangentXZ[1]*hw;
    const ax1 = d.origin[0] + d.tangentXZ[0]*hw, az1 = d.origin[2] + d.tangentXZ[1]*hw;
    lines.push(`<line x1="${sx(ax0)}" y1="${sz(az0)}" x2="${sx(ax1)}" y2="${sz(az1)}" stroke="${col}" stroke-width="3.5"/>`);
    for (const lv of d.leaves) {
      if (lv.operation === 'pocket' || lv.operation === 'sliding') {
        const dx = lv.worldSlideDelta[0], dz = lv.worldSlideDelta[2];
        const dl = Math.hypot(dx, dz) || 1;
        const ux = dx / dl, uz = dz / dl;
        const px = -uz, pz = ux;
        // Draw parallel offset arrow + swept pocket line so it stands out sharply from wall lines!
        const ex = d.origin[0] + dx, ez = d.origin[2] + dz;
        const tipX = (ex - x0) * pxPerM, tipZ = (ez - z0) * pxPerM;
        const ah = 12, aw = 6;
        const p1x = (tipX - ux*ah + px*aw).toFixed(1), p1z = (tipZ - uz*ah + pz*aw).toFixed(1);
        const p2x = (tipX - ux*ah - px*aw).toFixed(1), p2z = (tipZ - uz*ah - pz*aw).toFixed(1);
        lines.push(`<line x1="${sx(d.origin[0])}" y1="${sz(d.origin[2])}" x2="${sx(ex)}" y2="${sz(ez)}" stroke="${col}" stroke-width="3.6"/>`);
        lines.push(`<polygon points="${tipX.toFixed(1)},${tipZ.toFixed(1)} ${p1x},${p1z} ${p2x},${p2z}" fill="${col}" stroke="${col}"/>`);
      } else if (lv.operation === 'swing' && lv.pivotWorld) {
        const [px, , pz] = lv.pivotWorld;
        const [cx, , cz] = lv.closedTipWorld;
        const [ox, , oz] = lv.openTipWorld;
        // Polyline arc for 100% SVG renderer portability
        const a0 = Math.atan2(cz - pz, cx - px);
        let da = Math.atan2(oz - pz, ox - px) - a0;
        while (da > Math.PI) da -= 2*Math.PI;
        while (da < -Math.PI) da += 2*Math.PI;
        const arcPts = [];
        for (let k = 0; k <= 12; k++) {
          const a = a0 + (k/12)*da;
          arcPts.push(`${sx(px + Math.cos(a)*lv.leafWidth)},${sz(pz + Math.sin(a)*lv.leafWidth)}`);
        }
        lines.push(`<line x1="${sx(px)}" y1="${sz(pz)}" x2="${sx(ox)}" y2="${sz(oz)}" stroke="${col}" stroke-width="3.0"/>`);
        lines.push(`<polyline points="${arcPts.join(' ')}" fill="none" stroke="${col}" stroke-width="1.8"/>`);
      }
    }
    const shortNm = d.name.split('_').slice(0, 2).join('_');
    lines.push(`<text x="${sx(d.origin[0])}" y="${(+sz(d.origin[2]) - 7).toFixed(1)}" fill="${col}" text-anchor="middle" font-weight="bold">${esc(shortNm)}</text>`);
  }
  lines.push(`</g>`);

  // Join gap markers (vivid red rings)
  if (gapMarkers.length) {
    lines.push(`<g>`);
    for (const gm of gapMarkers.slice(0, 200)) {
      lines.push(`<circle cx="${sx(gm.x)}" cy="${sz(gm.z)}" r="7" fill="none" stroke="#ff2200" stroke-width="2.5"/>`);
    }
    lines.push(`</g>`);
  }

  // Room labels
  if (manifestRooms.length) {
    lines.push(`<g font-family="sans-serif" font-size="10" fill="#334466" text-anchor="middle">`);
    for (const r of manifestRooms) {
      lines.push(`<text x="${sx(r.seedXZ[0])}" y="${sz(r.seedXZ[1])}">${esc(r.name)}</text>`);
    }
    lines.push(`</g>`);
  }

  // Header legend strip (small, translucent top-left)
  lines.push(`<rect x="8" y="8" width="520" height="24" rx="4" fill="white" fill-opacity="0.88" stroke="#cccccc"/>`);
  lines.push(`<text x="16" y="24" font-family="monospace" font-size="11" fill="#222">PLAN ${esc(lv.id)} cutY=${lv.planCutY}m | walls=black glass=cyan doors=green(OK)/red(FAIL) sealed=magenta gaps=redO</text>`);
  lines.push(`</svg>`);
  fs.writeFileSync(outPath, lines.join('\n'));
}

function writeRcpSvg(outPath, lv, segs, downGrid, fixtureFindings, coveRects) {
  const [x0, x1, z0, z1] = lv.boundsXZ;
  const pxPerM = 90;
  const W = Math.round((x1 - x0) * pxPerM), H = Math.round((z1 - z0) * pxPerM);
  const sx = (x) => ((x - x0) * pxPerM).toFixed(1);
  const sz = (z) => ((z - z0) * pxPerM).toFixed(1);
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-bounds="${x0},${x1},${z0},${z1}">`,
    `<rect width="100%" height="100%" fill="white"/>`,
    `<g stroke="none">`,
  ];
  // Elevation-colored upward ceiling heatmap (6cm resolution w/ horizontal run-length coalescing ->
  // catches even 3" dropped cove lips while keeping SVG tiny & super fast!)
  const step = 0.06;
  const hPx = (step * pxPerM + 0.4).toFixed(1);
  for (let pz = z0 + step*0.5; pz < z1; pz += step) {
    let runCol = null, runX0 = 0;
    const flush = (xEnd) => {
      if (runCol) lines.push(`<rect x="${sx(runX0)}" y="${sz(pz - step*0.5)}" width="${((xEnd - runX0)*pxPerM + 0.4).toFixed(1)}" height="${hPx}" fill="${runCol}"/>`);
    };
    for (let px = x0 + step*0.5; px < x1; px += step) {
      const tris = downGrid.at(px, pz);
      let bestY = Infinity;
      for (const t of tris) {
        if (t.maxY < lv.rcpBandMinY || t.minY > lv.rcpBandMaxY + 0.35) continue;
        const hy = pointInTriXZ(px, pz, t);
        if (hy != null && hy >= lv.rcpBandMinY && hy <= lv.rcpBandMaxY + 0.35 && hy < bestY) bestY = hy;
      }
      let fill = null;
      if (Number.isFinite(bestY)) {
        const dy = bestY - lv.ceilingY;
        fill = '#e9ecef';
        if (dy > 0.03) fill = '#40c057';        // GREEN = TRUE RECESSED ABOVE Y_CLG!
        else if (dy < -0.35) fill = '#fd7e14';  // ORANGE = dropped soffit (e.g. 8' clg)
        else if (dy < -0.025) fill = '#fa5252'; // RED = shallow dropped lip below Y_CLG (fake cove!)
      }
      if (fill !== runCol) { flush(px - step*0.5); runCol = fill; runX0 = px - step*0.5; }
    }
    flush(x1);
  }
  lines.push(`</g>`);

  // Wall outlines
  lines.push(`<g stroke="#222" stroke-width="1.4">`);
  for (const s of segs) lines.push(`<line x1="${sx(s.x0)}" y1="${sz(s.z0)}" x2="${sx(s.x1)}" y2="${sz(s.z1)}"/>`);
  lines.push(`</g>`);

  // Cove outlines
  if (coveRects.length) {
    lines.push(`<g fill="none" stroke-width="2.2" stroke-dasharray="5,3">`);
    for (const cr of coveRects) {
      const col = cr.status === 'FAIL' ? '#c92a2a' : '#087f5b';
      lines.push(`<rect x="${sx(cr.x0)}" y="${sz(cr.z0)}" width="${((cr.x1-cr.x0)*pxPerM).toFixed(1)}" height="${((cr.z1-cr.z0)*pxPerM).toFixed(1)}" stroke="${col}"/>`);
    }
    lines.push(`</g>`);
  }

  // Every physical light fixture plotted (green=matched RCP, red=UNLISTED/HALLUCINATED, blue=missing RCP!)
  lines.push(`<g font-family="monospace" font-size="8">`);
  for (const ff of fixtureFindings) {
    const [fx, , fz] = ff.pos;
    if (ff.status === 'MATCHED') {
      lines.push(`<circle cx="${sx(fx)}" cy="${sz(fz)}" r="5" fill="#2b8a3e" stroke="white" stroke-width="1"/>`);
    } else if (ff.status === 'UNLISTED' || ff.status === 'REVIEW') {
      const col = ff.status === 'UNLISTED' ? '#e03131' : '#e67700';
      lines.push(`<circle cx="${sx(fx)}" cy="${sz(fz)}" r="6" fill="none" stroke="${col}" stroke-width="2.2"/>`);
      lines.push(`<circle cx="${sx(fx)}" cy="${sz(fz)}" r="2" fill="${col}"/>`);
    } else if (ff.status === 'MISSING') {
      lines.push(`<rect x="${(+sx(fx)-5).toFixed(1)}" y="${(+sz(fz)-5).toFixed(1)}" width="10" height="10" fill="none" stroke="#1971c2" stroke-width="2"/>`);
    }
    if (!ff.isInstanced) {
      lines.push(`<text x="${(+sx(fx)+7).toFixed(1)}" y="${(+sz(fz)+3).toFixed(1)}" fill="#111">${esc(ff.label)}</text>`);
    }
  }
  lines.push(`</g>`);

  lines.push(`<rect x="8" y="8" width="640" height="24" rx="4" fill="white" fill-opacity="0.9" stroke="#ccc"/>`);
  lines.push(`<text x="16" y="24" font-family="monospace" font-size="11" fill="#222">RCP ${esc(lv.id)} nomY=${lv.ceilingY}m | GREEN=recessed(&gt;Y) GRAY=nom RED=lip(-2.5..-35cm) ORG=drop | O=fixture(red/org=verify!)</text>`);
  lines.push(`</svg>`);
  fs.writeFileSync(outPath, lines.join('\n'));
}

function writeSectionSvg(outPath, sec, segs, siteSegs = []) {
  const [u0, u1] = sec.uRange;
  const [v0, v1] = sec.vRange;
  const uMin = Math.min(u0, u1), uMax = Math.max(u0, u1);
  const vMin = Math.min(v0, v1), vMax = Math.max(v0, v1);
  const W = sec.widthPx || 1100;
  const H = sec.heightPx || Math.min(1800, Math.max(320, Math.round(W * (vMax - vMin) / Math.max(0.1, uMax - uMin))));
  const su = (u) => ((u - u0) / (u1 - u0) * W).toFixed(1);
  const sv = (v) => ((v1 - v) / (v1 - v0) * H).toFixed(1);
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-bounds="${u0},${u1},${v0},${v1}">`,
    `<rect width="100%" height="100%" fill="white"/>`,
  ];
  // Datum reference lines (FFE / CLG / cove top / grade datums)
  if (Array.isArray(sec.datumY)) {
    lines.push(`<g stroke="#1971c2" stroke-width="1" stroke-dasharray="6,4" font-family="monospace" font-size="10" fill="#1971c2">`);
    for (const dy of sec.datumY) {
      const y = sv(dy);
      lines.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}"/>`);
      lines.push(`<text x="8" y="${(+y - 3).toFixed(1)}">Y=${dy.toFixed(3)}m (${(dy/0.3048).toFixed(2)}')</text>`);
    }
    lines.push(`</g>`);
  }
  // Optional Site & Ground cut segments (terrain, retaining walls, deck, stairs, fences, water)
  if (siteSegs.length) {
    const roleColors = {
      terrain: '#4f772d',
      water: '#1c7ed6',
      hardscape: '#3b5bdb',
      deck: '#a66321',
      retaining: '#c2255c',
      fence: '#0b7285',
      gate: '#0b7285',
      railing: '#e8590c',
      utility: '#666666',
      other: '#777777',
    };
    const byRole = new Map();
    for (const s of siteSegs) {
      if (Math.max(s.u0, s.u1) < uMin || Math.min(s.u0, s.u1) > uMax) continue;
      if (Math.max(s.v0, s.v1) < vMin || Math.min(s.v0, s.v1) > vMax) continue;
      const r = s.tri?.siteRole || 'other';
      if (!byRole.has(r)) byRole.set(r, []);
      byRole.get(r).push(s);
    }
    for (const [r, arr] of byRole) {
      const col = roleColors[r] || '#666';
      const sw = r === 'terrain' || r === 'retaining' ? 2.6 : 1.9;
      lines.push(`<g stroke="${col}" stroke-width="${sw}" stroke-linecap="round">`);
      for (const s of arr) lines.push(`<line x1="${su(s.u0)}" y1="${sv(s.v0)}" x2="${su(s.u1)}" y2="${sv(s.v1)}"/>`);
      lines.push(`</g>`);
    }
  }
  lines.push(`<g stroke="#111" stroke-width="2" stroke-linecap="round">`);
  for (const s of segs) {
    if (Math.max(s.u0, s.u1) < uMin || Math.min(s.u0, s.u1) > uMax) continue;
    if (Math.max(s.v0, s.v1) < vMin || Math.min(s.v0, s.v1) > vMax) continue;
    lines.push(`<line x1="${su(s.u0)}" y1="${sv(s.v0)}" x2="${su(s.u1)}" y2="${sv(s.v1)}"/>`);
  }
  lines.push(`</g>`);
  lines.push(`<rect x="8" y="8" width="${siteSegs.length ? 600 : 420}" height="22" rx="4" fill="white" fill-opacity="0.9" stroke="#ccc"/>`);
  lines.push(`<text x="16" y="23" font-family="monospace" font-size="11" fill="#222">SECTION ${esc(sec.id)} ${sec.axis}=${sec.coord.toFixed(2)}m (${esc(sec.sheetRef || '')})${siteSegs.length ? ' | green=grade mag=retWall brown=deck' : ''}</text>`);
  lines.push(`</svg>`);
  fs.writeFileSync(outPath, lines.join('\n'));
}

function rasterizeFurnitureGrid(furnTris, lv, cellM = 0.06) {
  const [x0, x1, z0, z1] = lv.boundsXZ;
  const nx = Math.max(1, Math.ceil((x1 - x0) / cellM));
  const nz = Math.max(1, Math.ceil((z1 - z0) / cellM));
  const occ = new Uint8Array(nx * nz);
  const yMin = lv.ffeY + 0.05;
  const yMax = lv.ffeY + 1.35;
  const mark = (px, pz) => {
    const ix = Math.floor((px - x0) / cellM);
    const iz = Math.floor((pz - z0) / cellM);
    if (ix >= 0 && ix < nx && iz >= 0 && iz < nz) occ[iz * nx + ix] = 1;
  };
  const edgeStep = cellM * 0.5;
  const markEdge = (xA, zA, xB, zB) => {
    const d = Math.hypot(xB - xA, zB - zA);
    const steps = Math.max(1, Math.ceil(d / edgeStep));
    for (let k = 0; k <= steps; k++) {
      const f = k / steps;
      mark(xA + (xB - xA) * f, zA + (zB - zA) * f);
    }
  };
  for (const t of furnTris) {
    if (t.maxY < yMin || t.minY > yMax) continue;
    if (t.maxX < x0 || t.minX > x1 || t.maxZ < z0 || t.minZ > z1) continue;
    markEdge(t.ax, t.az, t.bx, t.bz);
    markEdge(t.bx, t.bz, t.cx, t.cz);
    markEdge(t.cx, t.cz, t.ax, t.az);
    const area2 = (t.bx - t.ax) * (t.cz - t.az) - (t.bz - t.az) * (t.cx - t.ax);
    if (Math.abs(area2) < 1e-5) continue;
    const ix0 = Math.max(0, Math.floor((t.minX - x0) / cellM));
    const ix1 = Math.min(nx - 1, Math.floor((t.maxX - x0) / cellM));
    const iz0 = Math.max(0, Math.floor((t.minZ - z0) / cellM));
    const iz1 = Math.min(nz - 1, Math.floor((t.maxZ - z0) / cellM));
    const sgn = area2 > 0 ? 1 : -1;
    for (let iz = iz0; iz <= iz1; iz++) {
      const pz = z0 + (iz + 0.5) * cellM;
      for (let ix = ix0; ix <= ix1; ix++) {
        if (occ[iz * nx + ix]) continue;
        const px = x0 + (ix + 0.5) * cellM;
        const c1 = ((t.bx - t.ax) * (pz - t.az) - (t.bz - t.az) * (px - t.ax)) * sgn;
        if (c1 < -1e-6) continue;
        const c2 = ((t.cx - t.bx) * (pz - t.bz) - (t.cz - t.bz) * (px - t.bx)) * sgn;
        if (c2 < -1e-6) continue;
        const c3 = ((t.ax - t.cx) * (pz - t.cz) - (t.az - t.cz) * (px - t.cx)) * sgn;
        if (c3 < -1e-6) continue;
        occ[iz * nx + ix] = 1;
      }
    }
  }
  return { occ, nx, nz, x0, z0, cellM };
}

function writeFurniturePlanSvg(outPath, lv, segs, glassSegs, doorFindings, fGrid, furnBoxes, unlistedClusters) {
  const [x0, x1, z0, z1] = lv.boundsXZ;
  const pxPerM = 90;
  const W = Math.round((x1 - x0) * pxPerM), H = Math.round((z1 - z0) * pxPerM);
  const sx = (x) => ((x - x0) * pxPerM).toFixed(1);
  const sz = (z) => ((z - z0) * pxPerM).toFixed(1);
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-bounds="${x0},${x1},${z0},${z1}">`,
    `<rect width="100%" height="100%" fill="white"/>`,
  ];
  // 3D Furniture silhouettes (run-length coalesced vivid blue rectangles)
  lines.push(`<g fill="#0066dd" fill-opacity="0.58" stroke="none">`);
  const { occ, nx, nz, cellM } = fGrid;
  const hPx = (cellM * pxPerM + 0.35).toFixed(1);
  for (let iz = 0; iz < nz; iz++) {
    let runStart = -1;
    const pz = fGrid.z0 + iz * cellM;
    for (let ix = 0; ix <= nx; ix++) {
      const on = ix < nx && occ[iz * nx + ix] === 1;
      if (on && runStart < 0) runStart = ix;
      else if (!on && runStart >= 0) {
        const rx = fGrid.x0 + runStart * cellM;
        const rw = (ix - runStart) * cellM;
        lines.push(`<rect x="${sx(rx)}" y="${sz(pz)}" width="${(rw * pxPerM + 0.35).toFixed(1)}" height="${hPx}"/>`);
        runStart = -1;
      }
    }
  }
  lines.push(`</g>`);

  // Structural walls in muted gray & glazing in pale cyan
  lines.push(`<g stroke="#66bbdd" stroke-width="1.6">`);
  for (const s of glassSegs) lines.push(`<line x1="${sx(s.x0)}" y1="${sz(s.z0)}" x2="${sx(s.x1)}" y2="${sz(s.z1)}"/>`);
  lines.push(`</g>`);
  lines.push(`<g stroke="#555555" stroke-width="1.8">`);
  for (const s of segs) lines.push(`<line x1="${sx(s.x0)}" y1="${sz(s.z0)}" x2="${sx(s.x1)}" y2="${sz(s.z1)}"/>`);
  lines.push(`</g>`);

  // Subtle door swing arcs so clearance is visually obvious
  lines.push(`<g fill="none" stroke="#44aa66" stroke-width="1.2" stroke-opacity="0.75">`);
  for (const df of doorFindings) {
    for (const dlv of df.door.leaves) {
      if (dlv.operation === 'swing' && dlv.pivotWorld) {
        const [px, , pz] = dlv.pivotWorld;
        const [cx, , cz] = dlv.closedTipWorld;
        const [ox, , oz] = dlv.openTipWorld;
        const a0 = Math.atan2(cz - pz, cx - px);
        let da = Math.atan2(oz - pz, ox - px) - a0;
        while (da > Math.PI) da -= 2 * Math.PI;
        while (da < -Math.PI) da += 2 * Math.PI;
        const pts = [];
        for (let k = 0; k <= 10; k++) {
          const a = a0 + (k / 10) * da;
          pts.push(`${sx(px + Math.cos(a) * dlv.leafWidth)},${sz(pz + Math.sin(a) * dlv.leafWidth)}`);
        }
        lines.push(`<line x1="${sx(px)}" y1="${sz(pz)}" x2="${sx(ox)}" y2="${sz(oz)}"/>`);
        lines.push(`<polyline points="${pts.join(' ')}"/>`);
      }
    }
  }
  lines.push(`</g>`);

  // Expected manifest furniture boxes (dashed green = PASS, solid red = FAIL)
  if (furnBoxes.length) {
    lines.push(`<g font-family="monospace" font-size="9">`);
    for (const fb of furnBoxes) {
      const col = fb.status === 'FAIL' ? '#dd1111' : (fb.exempt ? '#777777' : '#008833');
      const bx0 = fb.centerXZ[0] - fb.sizeXZ[0] * 0.5;
      const bz0 = fb.centerXZ[1] - fb.sizeXZ[1] * 0.5;
      lines.push(`<rect x="${sx(bx0)}" y="${sz(bz0)}" width="${(fb.sizeXZ[0] * pxPerM).toFixed(1)}" height="${(fb.sizeXZ[1] * pxPerM).toFixed(1)}" fill="none" stroke="${col}" stroke-width="${fb.status === 'FAIL' ? 2.6 : 1.8}" stroke-dasharray="${fb.status === 'FAIL' ? 'none' : '5,3'}"/>`);
      lines.push(`<text x="${sx(fb.centerXZ[0])}" y="${(+sz(bz0) - 3).toFixed(1)}" fill="${col}" text-anchor="middle" font-weight="bold">${esc(fb.id)}</text>`);
    }
    lines.push(`</g>`);
  }

  // Unlisted / extra furniture clusters (vivid orange-red boxes)
  if (unlistedClusters.length) {
    lines.push(`<g font-family="monospace" font-size="10">`);
    for (const uc of unlistedClusters) {
      lines.push(`<rect x="${sx(uc.minX)}" y="${sz(uc.minZ)}" width="${((uc.maxX - uc.minX) * pxPerM).toFixed(1)}" height="${((uc.maxZ - uc.minZ) * pxPerM).toFixed(1)}" fill="#ff4400" fill-opacity="0.18" stroke="#ee2200" stroke-width="2.4"/>`);
      lines.push(`<text x="${sx(uc.cx)}" y="${sz(uc.cz)}" fill="#cc1100" text-anchor="middle" font-weight="bold">EXTRA ${uc.areaM2}m²</text>`);
    }
    lines.push(`</g>`);
  }

  lines.push(`<rect x="8" y="8" width="580" height="24" rx="4" fill="white" fill-opacity="0.9" stroke="#ccc"/>`);
  lines.push(`<text x="16" y="24" font-family="monospace" font-size="11" fill="#222">FURNITURE ${esc(lv.id)} | blue=3D furniture dashed-green=CD match red=missing/extra gray=walls</text>`);
  lines.push(`</svg>`);
  fs.writeFileSync(outPath, lines.join('\n'));
}

// ============================================================================
// SITE GRADING & LANDSCAPING AUDIT ENGINE (CHECKS 12 & 13 + site_plan.svg)
// ============================================================================
function pointInPoly2D(px, pz, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1];
    const xj = poly[j][0], zj = poly[j][1];
    const intersect = ((zi > pz) !== (zj > pz)) && (px < (xj - xi) * (pz - zi) / ((zj - zi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function polyBounds2D(poly) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of poly) {
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  return [x0, x1, z0, z1];
}

function samplePolyline(pts, stepM = 0.5) {
  const out = [];
  let accDist = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    const tx = dx / len, tz = dz / len;
    const nx = -tz, nz = tx;
    const n = Math.max(1, Math.ceil(len / stepM));
    for (let k = 0; k < n; k++) {
      const f = (k + 0.5) / n;
      out.push({ x: x0 + dx * f, z: z0 + dz * f, tx, tz, nx, nz, dist: accDist + len * f });
    }
    accDist += len;
  }
  return out;
}

function distPtToTriXZ(px, pz, t) {
  if (pointInTriXZ(px, pz, t) != null) return 0;
  return Math.min(
    distPtToSeg2D(px, pz, t.ax, t.az, t.bx, t.bz),
    distPtToSeg2D(px, pz, t.bx, t.bz, t.cx, t.cz),
    distPtToSeg2D(px, pz, t.cx, t.cz, t.ax, t.az),
  );
}

function probeTopSurfaceY(grid, px, pz, yMin = -50, yMax = 50) {
  let best = -Infinity;
  for (const t of grid.at(px, pz)) {
    if (!t.isUpSlope || t.maxY < yMin || t.minY > yMax) continue;
    const hy = pointInTriXZ(px, pz, t);
    if (hy != null && hy >= yMin && hy <= yMax && hy > best) best = hy;
  }
  return Number.isFinite(best) ? best : null;
}

function probeRoleNear(grid, px, pz, radiusM, yMin = -50, yMax = 50) {
  let minY = Infinity, maxY = -Infinity, hit = false;
  const step = Math.max(0.25, radiusM);
  const seen = new Set();
  for (let dx = -radiusM; dx <= radiusM + 1e-4; dx += step) {
    for (let dz = -radiusM; dz <= radiusM + 1e-4; dz += step) {
      for (const t of grid.at(px + dx, pz + dz)) {
        if (seen.has(t)) continue;
        seen.add(t);
        if (t.maxY < yMin || t.minY > yMax) continue;
        if (t.maxX < px - radiusM || t.minX > px + radiusM || t.maxZ < pz - radiusM || t.minZ > pz + radiusM) continue;
        if (distPtToTriXZ(px, pz, t) <= radiusM) {
          hit = true;
          if (t.minY < minY) minY = t.minY;
          if (t.maxY > maxY) maxY = t.maxY;
        }
      }
    }
  }
  return hit ? { hit: true, minY, maxY } : { hit: false, minY: null, maxY: null };
}

function computeMarchingContours(gridVals, nx, nz, x0, z0, cellM, levelVal) {
  const segs = [];
  const interp = (v0, v1) => {
    const d = v1 - v0;
    return Math.abs(d) < 1e-9 ? 0.5 : (levelVal - v0) / d;
  };
  for (let iz = 0; iz < nz - 1; iz++) {
    const zA = z0 + iz * cellM, zB = zA + cellM;
    for (let ix = 0; ix < nx - 1; ix++) {
      const v0 = gridVals[iz * nx + ix];         // TL (xA, zA)
      const v1 = gridVals[iz * nx + ix + 1];     // TR (xB, zA)
      const v2 = gridVals[(iz + 1) * nx + ix + 1]; // BR (xB, zB)
      const v3 = gridVals[(iz + 1) * nx + ix];   // BL (xA, zB)
      if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2) || !Number.isFinite(v3)) continue;
      const mask = (v0 >= levelVal ? 1 : 0) | (v1 >= levelVal ? 2 : 0) | (v2 >= levelVal ? 4 : 0) | (v3 >= levelVal ? 8 : 0);
      if (mask === 0 || mask === 15) continue;
      const xA = x0 + ix * cellM, xB = xA + cellM;
      const eTop = [xA + interp(v0, v1) * cellM, zA];
      const eRight = [xB, zA + interp(v1, v2) * cellM];
      const eBot = [xA + interp(v3, v2) * cellM, zB];
      const eLeft = [xA, zA + interp(v0, v3) * cellM];
      switch (mask) {
        case 1: case 14: segs.push([eTop, eLeft]); break;
        case 2: case 13: segs.push([eTop, eRight]); break;
        case 3: case 12: segs.push([eLeft, eRight]); break;
        case 4: case 11: segs.push([eRight, eBot]); break;
        case 5: segs.push([eTop, eRight], [eLeft, eBot]); break;
        case 6: case 9: segs.push([eTop, eBot]); break;
        case 7: case 8: segs.push([eLeft, eBot]); break;
        case 10: segs.push([eTop, eLeft], [eRight, eBot]); break;
      }
    }
  }
  return segs;
}

function runSiteAudit(siteTris, siteTrees, extFixtures, archTris, levels, manifest, tol, add) {
  const sg = manifest.siteGrading || {};
  const sl = manifest.siteLandscape || {};
  const hasExplicitSite = Boolean(manifest.siteGrading || manifest.siteLandscape);
  if (siteTris.length === 0 && !hasExplicitSite) return null;

  // Determine site bounds (manifest.siteGrading.boundsXZ or building bounds + 16m margin)
  let bounds = sg.boundsXZ;
  if (!bounds) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const lv of levels) {
      if (lv.boundsXZ[0] < minX) minX = lv.boundsXZ[0];
      if (lv.boundsXZ[1] > maxX) maxX = lv.boundsXZ[1];
      if (lv.boundsXZ[2] < minZ) minZ = lv.boundsXZ[2];
      if (lv.boundsXZ[3] > maxZ) maxZ = lv.boundsXZ[3];
    }
    if (!Number.isFinite(minX)) { minX = -15; maxX = 15; minZ = -15; maxZ = 15; }
    bounds = [+(minX - 18).toFixed(1), +(maxX + 14).toFixed(1), +(minZ - 6).toFixed(1), +(maxZ + 6).toFixed(1)];
  }
  const [sx0, sx1, sz0, sz1] = bounds;

  // Partition site triangles into role-specific spatial grids (fast O(1) cell lookup!)
  const byRole = { terrain: [], water: [], hardscape: [], deck: [], retaining: [], fence: [], gate: [], railing: [], utility: [], allWalkable: [] };
  for (const t of siteTris) {
    if (t.maxX < sx0 - 3 || t.minX > sx1 + 3 || t.maxZ < sz0 - 3 || t.minZ > sz1 + 3) continue;
    if (byRole[t.siteRole]) byRole[t.siteRole].push(t);
    if (t.siteRole === 'terrain' || t.siteRole === 'hardscape' || t.siteRole === 'deck' || t.siteRole === 'retaining') {
      byRole.allWalkable.push(t);
    }
  }
  const grids = {};
  for (const [k, arr] of Object.entries(byRole)) grids[k] = buildSpatialTriGridXZ(arr, [sx0 - 2, sx1 + 2, sz0 - 2, sz1 + 2], 0.9);
  const roleGrid = (name) => {
    if (name === 'any' || name === 'walkable') return grids.allWalkable;
    if (name === 'pavers' || name === 'driveway' || name === 'walkway' || name === 'patio') return grids.hardscape;
    if (name === 'meadow' || name === 'ground') return grids.terrain;
    return grids[name] || grids.allWalkable;
  };

  const siteMarkers = []; // visual overlay diagnostics for site_plan.svg

  // ---- 12a: SPOT ELEVATIONS (contours, corners, curb, stream/slope bank) ----
  for (const sp of (sg.spotElevations || [])) {
    const g = roleGrid(sp.surface || 'terrain');
    const yAct = probeTopSurfaceY(g, sp.x, sp.z);
    const tM = sp.tolM ?? tol.siteSpotGradeTolM;
    const err = yAct != null ? (yAct - sp.expectedY) : Infinity;
    const ok = yAct != null && Math.abs(err) <= tM;
    siteMarkers.push({ kind: 'spot', x: sp.x, z: sp.z, label: sp.id, ok, yAct, yExp: sp.expectedY });
    add('SITE_GRADING', ok ? 'PASS' : 'FAIL',
      `Spot ${sp.id} (${sp.sheetRef || ''}) @[${sp.x.toFixed(2)},${sp.z.toFixed(2)}]: ` +
      (yAct != null ? `actual=${yAct.toFixed(2)}m vs expected=${sp.expectedY.toFixed(2)}m (diff=${(err >= 0 ? '+' : '')}${(err * 100).toFixed(0)}cm, tol=${(tM * 100).toFixed(0)}cm)` : `NO ${sp.surface || 'terrain'} surface found!`),
      { id: sp.id });
  }

  // ---- 12b: ENGINEERED TERRACES / LEVEL PADS (elevation + flatness!) ----
  for (const tr of (sg.terraces || [])) {
    const [bx0, bx1, bz0, bz1] = polyBounds2D(tr.polygonXZ);
    const step = tr.sampleStepM || 0.45;
    const g = roleGrid(tr.surface || 'terrain');
    const ys = [];
    let tot = 0;
    for (let pz = bz0 + step * 0.5; pz < bz1; pz += step) {
      for (let px = bx0 + step * 0.5; px < bx1; px += step) {
        if (!pointInPoly2D(px, pz, tr.polygonXZ)) continue;
        tot++;
        const hy = probeTopSurfaceY(g, px, pz);
        if (hy != null) ys.push(hy);
      }
    }
    const cov = tot > 0 ? ys.length / tot : 0;
    const meanY = ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : null;
    const minY = ys.length ? Math.min(...ys) : null;
    const maxY = ys.length ? Math.max(...ys) : null;
    const rangeY = ys.length ? (maxY - minY) : Infinity;
    const tM = tr.tolM ?? tol.siteTerraceTolM;
    const maxR = tr.maxRangeM ?? Math.max(0.22, tM * 2.2);
    const issues = [];
    if (cov < 0.70) issues.push(`only ${(cov * 100).toFixed(0)}% surface coverage`);
    if (meanY == null || Math.abs(meanY - tr.expectedY) > tM) {
      issues.push(`mean=${meanY != null ? meanY.toFixed(2) + 'm' : 'none'} vs expected=${tr.expectedY.toFixed(2)}m (tol=${(tM * 100).toFixed(0)}cm)`);
    }
    if (rangeY > maxR) issues.push(`not level: range=${(rangeY * 100).toFixed(0)}cm (${minY.toFixed(2)}..${maxY.toFixed(2)}m > max ${(maxR * 100).toFixed(0)}cm)`);
    const ok = issues.length === 0;
    siteMarkers.push({ kind: 'poly', poly: tr.polygonXZ, label: tr.id, ok });
    add('SITE_GRADING', ok ? 'PASS' : 'FAIL',
      `Terrace ${tr.id} (${tr.sheetRef || ''}): ${ys.length}/${tot} pts, mean=${meanY != null ? meanY.toFixed(2) + 'm' : 'n/a'} [${minY != null ? minY.toFixed(2) : '?'}..${maxY != null ? maxY.toFixed(2) : '?'}] vs ${tr.expectedY.toFixed(2)}m` +
      (issues.length ? ` — ${issues.join('; ')}` : ' — OK'),
      { id: tr.id });
  }

  // ---- 12c: RETAINING WALLS (presence, topY, uphill soil retention, downhill drop, guardrail!) ----
  for (const rw of (sg.retainingWalls || [])) {
    const samps = samplePolyline(rw.pathXZ, 0.55);
    const wallTolY = rw.topTolM ?? 0.22;
    const soilTol = rw.soilTolM ?? tol.siteRetWallSoilTolM;
    const minDrop = rw.minDropM ?? 0.30;
    let wallHits = 0, soilRetainedHits = 0, soilChecked = 0, dropHits = 0, dropChecked = 0, railHits = 0;
    let maxDropSeen = 0;
    const fixedRetDir = parseDirToken(rw.retainedSide);
    for (const s of samps) {
      const rwRes = probeRoleNear(grids.retaining, s.x, s.z, 0.45, rw.topY - 2.5, rw.topY + 0.5);
      // Also allow concrete curb coping near topY
      const curbRes = !rwRes.hit ? probeRoleNear(grids.hardscape, s.x, s.z, 0.35, rw.topY - 0.35, rw.topY + 0.35) : rwRes;
      const topSeen = rwRes.hit ? rwRes.maxY : (curbRes.hit ? curbRes.maxY : null);
      if (topSeen != null && Math.abs(topSeen - rw.topY) <= wallTolY + 0.15) wallHits++;

      // Determine uphill (retained) side normal
      let ux = s.nx, uz = s.nz;
      if (rw.retainedSide === 'right') { ux = -s.nx; uz = -s.nz; }
      else if (fixedRetDir) {
        const dot = s.nx * fixedRetDir[0] + s.nz * fixedRetDir[1];
        if (dot < 0) { ux = -s.nx; uz = -s.nz; }
      }
      const upY = probeTopSurfaceY(grids.allWalkable, s.x + ux * 0.55, s.z + uz * 0.55);
      const dnY = probeTopSurfaceY(grids.terrain, s.x - ux * 0.90, s.z - uz * 0.90);
      if (upY != null) {
        soilChecked++;
        if (Math.abs(upY - rw.topY) <= soilTol) soilRetainedHits++;
      }
      if (dnY != null) {
        dropChecked++;
        const drop = rw.topY - dnY;
        if (drop > maxDropSeen) maxDropSeen = drop;
        if (drop >= minDrop) dropHits++;
      }
      if (rw.requireRailing) {
        const rlRes = probeRoleNear(grids.railing, s.x, s.z, 0.45, rw.topY + 0.35, rw.topY + 1.35);
        if (rlRes.hit) railHits++;
      }
    }
    const cov = samps.length ? wallHits / samps.length : 0;
    const soilCov = soilChecked ? soilRetainedHits / soilChecked : 0;
    const dropCov = dropChecked ? dropHits / dropChecked : 1;
    const railCov = samps.length ? railHits / samps.length : 0;
    const issues = [];
    if (cov < (rw.minCoverage ?? tol.siteRetWallMinCov)) issues.push(`wall coverage ${(cov * 100).toFixed(0)}% < ${((rw.minCoverage ?? tol.siteRetWallMinCov) * 100).toFixed(0)}% (missing/misplaced curve!)`);
    if (rw.checkRetainedSoil !== false && soilChecked > 0 && soilCov < 0.65) issues.push(`uphill soil retained at only ${(soilCov * 100).toFixed(0)}% of wall (detached/floating wall or wrong terrace elevation!)`);
    if (rw.checkDownhillDrop !== false && dropChecked > 0 && dropCov < 0.55) issues.push(`downhill grade drops >=${minDrop.toFixed(2)}m at only ${(dropCov * 100).toFixed(0)}% of wall`);
    if (rw.requireRailing && railCov < 0.65) issues.push(`guardrail coverage ${(railCov * 100).toFixed(0)}% < 65% along wall drop (maxDrop=${maxDropSeen.toFixed(2)}m)`);
    const ok = issues.length === 0;
    siteMarkers.push({ kind: 'path', path: rw.pathXZ, label: rw.id, ok });
    add('SITE_GRADING', ok ? 'PASS' : 'FAIL',
      `RetWall ${rw.id} (${rw.sheetRef || ''}): wallCov=${(cov * 100).toFixed(0)}% soilRet=${(soilCov * 100).toFixed(0)}% dropCov=${(dropCov * 100).toFixed(0)}%${rw.requireRailing ? ` railCov=${(railCov * 100).toFixed(0)}%` : ''}` +
      (issues.length ? ` — ${issues.join('; ')}` : ' — OK'),
      { id: rw.id });
  }

  // ---- 12d: EXTERIOR STAIRS (monotonic treads, landing grade match, ZERO exit obstruction!) ----
  for (const es of (sg.exteriorStairs || [])) {
    const [sx, sz] = es.startXZ;
    const [dx, dz] = es.dirXZ;
    const dl = Math.hypot(dx, dz) || 1;
    const ux = dx / dl, uz = dz / dl;
    const pxN = -uz, pzN = ux; // lateral perpendicular
    const runLen = es.runLength;
    const nSteps = Math.max(8, Math.ceil(runLen / 0.10));
    const observedYs = [];
    let maxSlopeErr = 0;
    for (let k = 1; k < nSteps; k++) {
      const f = k / nSteps;
      const cx = sx + ux * (f * runLen), cz = sz + uz * (f * runLen);
      const expY = es.startY + f * (es.endY - es.startY);
      const yHere = probeTopSurfaceY(grids.allWalkable, cx, cz, Math.min(es.startY, es.endY) - 0.5, Math.max(es.startY, es.endY) + 0.5);
      if (yHere != null) {
        if (!observedYs.length || Math.abs(yHere - observedYs[observedYs.length - 1]) > 0.04) observedYs.push(+yHere.toFixed(3));
        maxSlopeErr = Math.max(maxSlopeErr, Math.abs(yHere - expY));
      }
    }
    const endX = sx + ux * runLen, endZ = sz + uz * runLen;
    const landDist = es.landingCheckDistM ?? 0.45;
    const landX = endX + ux * landDist, landZ = endZ + uz * landDist;
    const landY = probeTopSurfaceY(grids.allWalkable, landX, landZ, es.endY - 1.5, es.endY + 1.5);
    // Obstruction sweep across the exit of the stairs (catches retaining walls / railings / fences crossing the stair foot!)
    const blockers = new Set();
    const halfW = (es.width || 1.2) * 0.35;
    for (const fwd of [0.15, 0.35, 0.55]) {
      for (const lat of [-halfW, 0, halfW]) {
        const bx = endX + ux * fwd + pxN * lat;
        const bz = endZ + uz * fwd + pzN * lat;
        for (const role of ['railing', 'retaining', 'fence']) {
          const hit = probeRoleNear(grids[role], bx, bz, 0.14, es.endY + 0.18, es.endY + 1.45);
          if (hit.hit) blockers.add(role);
        }
      }
    }
    const issues = [];
    const expectedRisers = es.risers || 3;
    if (observedYs.length < Math.max(2, expectedRisers - 2)) issues.push(`only ${observedYs.length} step elevations detected vs ${expectedRisers} risers`);
    if (maxSlopeErr > 0.35) issues.push(`step profile diverges up to ${(maxSlopeErr * 100).toFixed(0)}cm from linear slope`);
    if (landY == null || Math.abs(landY - es.endY) > 0.20) {
      issues.push(`landing grade=${landY != null ? landY.toFixed(2) + 'm' : 'missing'} vs expected endY=${es.endY.toFixed(2)}m`);
    }
    if (blockers.size > 0) issues.push(`STAIR EXIT BLOCKED by ${[...blockers].join('/')} across landing foot!`);
    const ok = issues.length === 0;
    siteMarkers.push({ kind: 'stair', x0: sx, z0: sz, x1: endX, z1: endZ, label: es.id, ok });
    add('SITE_GRADING', ok ? 'PASS' : 'FAIL',
      `ExtStair ${es.id} (${es.sheetRef || ''}): steps=${observedYs.length}/${expectedRisers} landY=${landY != null ? landY.toFixed(2) + 'm' : 'n/a'} (exp ${es.endY.toFixed(2)}m)` +
      (issues.length ? ` — ${issues.join('; ')}` : ' — OK (clear landing)'),
      { id: es.id });
  }

  // ---- 12e: AUTO TERRAIN-VS-INTERIOR-FLOOR CLEARANCE (always runs when terrain & F1 exist!) ----
  if (sg.checkFoundationAndFloorClearance !== false && levels.length > 0 && byRole.terrain.length > 0) {
    const f1 = levels[0];
    const upF1 = buildSpatialTriGridXZ(archTris.filter((t) => t.isHorizUp && Math.abs(t.ay - f1.ffeY) <= 0.12), f1.boundsXZ, 0.8);
    let intrudeCount = 0, worstIntrude = 0, worstPt = null;
    for (let pz = f1.boundsXZ[2] + 0.5; pz < f1.boundsXZ[3] - 0.5; pz += 0.6) {
      for (let px = f1.boundsXZ[0] + 0.5; px < f1.boundsXZ[1] - 0.5; px += 0.6) {
        const flY = probeTopSurfaceY(upF1, px, pz, f1.ffeY - 0.10, f1.ffeY + 0.10);
        if (flY == null) continue;
        const gY = probeTopSurfaceY(grids.terrain, px, pz);
        if (gY != null && gY > flY - 0.015) {
          intrudeCount++;
          if (gY - flY > worstIntrude) { worstIntrude = gY - flY; worstPt = [px, pz]; }
        }
      }
    }
    add('SITE_GRADING', intrudeCount === 0 ? 'PASS' : 'FAIL',
      intrudeCount === 0
        ? `Terrain cleanly excavated below ${f1.id} interior floor slab (0 intrusions)`
        : `Terrain pokes through ${f1.id} floor slab at ${intrudeCount} pts (worst +${(worstIntrude * 100).toFixed(0)}cm @[${worstPt?.[0].toFixed(2)},${worstPt?.[1].toFixed(2)}])`,
      { id: 'terrain_floor_clearance' });
  }

  // ---- 13a: HARDSCAPE / DECK / MEADOW FOOTPRINT & MATERIAL ROLE AUDIT ----
  for (const hs of (sl.hardscapes || [])) {
    const [bx0, bx1, bz0, bz1] = polyBounds2D(hs.polygonXZ);
    const step = hs.sampleStepM || 0.35;
    const g = roleGrid(hs.expectedRole || hs.kind || 'hardscape');
    let tot = 0, hit = 0, ySum = 0, yCnt = 0;
    for (let pz = bz0 + step * 0.5; pz < bz1; pz += step) {
      for (let px = bx0 + step * 0.5; px < bx1; px += step) {
        if (!pointInPoly2D(px, pz, hs.polygonXZ)) continue;
        tot++;
        const hy = probeTopSurfaceY(g, px, pz);
        if (hy != null) { hit++; ySum += hy; yCnt++; }
      }
    }
    const fill = tot > 0 ? hit / tot : 0;
    const minFill = hs.minFillFrac ?? tol.siteHardscapeMinFill;
    const meanY = yCnt > 0 ? ySum / yCnt : null;
    const issues = [];
    if (fill < minFill) issues.push(`${hs.expectedRole || hs.kind} coverage ${(fill * 100).toFixed(0)}% < ${(minFill * 100).toFixed(0)}%`);
    if (hs.expectedY != null && (meanY == null || Math.abs(meanY - hs.expectedY) > (hs.tolY ?? 0.14))) {
      issues.push(`elev=${meanY != null ? meanY.toFixed(2) + 'm' : 'none'} vs expected=${hs.expectedY.toFixed(2)}m`);
    }
    const ok = issues.length === 0;
    siteMarkers.push({ kind: 'poly', poly: hs.polygonXZ, label: hs.id, ok });
    add('SITE_LANDSCAPE', ok ? 'PASS' : 'FAIL',
      `Hardscape ${hs.id} (${hs.expectedRole || hs.kind}, ${hs.sheetRef || ''}): fill=${(fill * 100).toFixed(0)}%${meanY != null ? ` y=${meanY.toFixed(2)}m` : ''}` +
      (issues.length ? ` — ${issues.join('; ')}` : ' — OK'),
      { id: hs.id });
  }

  // ---- 13b: EXCLUDED / FORBIDDEN ZONES (tree cutouts, NO FENCE zones, unpaved meadows!) ----
  for (const ez of (sl.excludedZones || [])) {
    const [bx0, bx1, bz0, bz1] = polyBounds2D(ez.polygonXZ);
    const step = ez.sampleStepM || 0.30;
    const roles = ez.forbidRoles || ['hardscape'];
    let tot = 0, bad = 0;
    const badRoles = new Set();
    for (let pz = bz0 + step * 0.5; pz < bz1; pz += step) {
      for (let px = bx0 + step * 0.5; px < bx1; px += step) {
        if (!pointInPoly2D(px, pz, ez.polygonXZ)) continue;
        tot++;
        let hitHere = false;
        for (const r of roles) {
          const g = roleGrid(r);
          const isVert = r === 'fence' || r === 'retaining' || r === 'railing' || r === 'gate';
          const res = isVert
            ? probeRoleNear(g, px, pz, 0.22, ez.yMin ?? -10, ez.yMax ?? 10).hit
            : (probeTopSurfaceY(g, px, pz, ez.yMin ?? -10, ez.yMax ?? 10) != null);
          if (res) { hitHere = true; badRoles.add(r); }
        }
        if (hitHere) bad++;
      }
    }
    const badFrac = tot > 0 ? bad / tot : 0;
    const maxFrac = ez.maxFillFrac ?? tol.siteExcludeMaxFill;
    const ok = badFrac <= maxFrac;
    siteMarkers.push({ kind: 'exclude', poly: ez.polygonXZ, label: ez.id, ok });
    add('SITE_LANDSCAPE', ok ? 'PASS' : 'FAIL',
      `ExcludedZone ${ez.id} (${ez.sheetRef || ''}, forbid=[${roles.join(',')}]): intrude=${(badFrac * 100).toFixed(0)}% (${bad}/${tot} pts${badRoles.size ? `, found ${[...badRoles].join('/')}` : ''})` +
      (ok ? ' — OK' : ` > ${(maxFrac * 100).toFixed(0)}% (${ez.note || 'forbidden site element present!'})`),
      { id: ez.id });
  }

  // ---- 13c: FENCES (extent, grade seating, height!) ----
  for (const fn of (sl.fences || [])) {
    const samps = samplePolyline(fn.pathXZ, 0.65);
    let hits = 0, floatCount = 0, heightOk = 0, hChecked = 0;
    for (const s of samps) {
      const fRes = probeRoleNear(grids.fence, s.x, s.z, 0.35, -10, 10);
      if (!fRes.hit) continue;
      hits++;
      const gY = probeTopSurfaceY(grids.terrain, s.x, s.z);
      if (gY != null) {
        if (fRes.minY > gY + 0.18) floatCount++;
        if (fn.heightM != null) {
          hChecked++;
          const expTop = gY + fn.heightM;
          if (Math.abs(fRes.maxY - expTop) <= (fn.tolHeightM ?? 0.45)) heightOk++;
        }
      }
    }
    const cov = samps.length ? hits / samps.length : 0;
    const issues = [];
    if (cov < (fn.minCoverage ?? tol.siteFenceMinCov)) issues.push(`coverage ${(cov * 100).toFixed(0)}% < ${((fn.minCoverage ?? tol.siteFenceMinCov) * 100).toFixed(0)}%`);
    if (floatCount > Math.max(1, samps.length * 0.15)) issues.push(`floating >18cm above grade at ${floatCount}/${samps.length} pts`);
    if (hChecked > 0 && heightOk / hChecked < 0.65) issues.push(`height matches ${fn.heightM}m at only ${(heightOk / hChecked * 100).toFixed(0)}% of span`);
    const ok = issues.length === 0;
    siteMarkers.push({ kind: 'path', path: fn.pathXZ, label: fn.id, ok });
    add('SITE_LANDSCAPE', ok ? 'PASS' : 'FAIL',
      `Fence ${fn.id} (${fn.sheetRef || ''}): cov=${(cov * 100).toFixed(0)}% floats=${floatCount}` +
      (issues.length ? ` — ${issues.join('; ')}` : ' — OK'),
      { id: fn.id });
  }

  // ---- 13d: GATES ----
  for (const gt of (sl.gates || [])) {
    const [gx, gz] = gt.centerXZ;
    const roleList = gt.expectedRoles || (gt.expectedRole ? [gt.expectedRole] : ['gate', 'fence', 'railing']);
    let found = false;
    for (const r of roleList) {
      if (probeRoleNear(roleGrid(r), gx, gz, gt.searchRadiusM ?? 0.55, -8, 6).hit) { found = true; break; }
    }
    siteMarkers.push({ kind: 'spot', x: gx, z: gz, label: gt.id, ok: found });
    add('SITE_LANDSCAPE', found ? 'PASS' : 'FAIL',
      `Gate ${gt.id} (${gt.sheetRef || ''}) @[${gx.toFixed(2)},${gz.toFixed(2)}]: ${found ? 'OK' : 'MISSING gate geometry!'}`,
      { id: gt.id });
  }

  // ---- 13e: TREE SURVEY PARITY (preserved present, removed absent, zero building/deck trunk collisions!) ----
  for (const mt of (sl.trees || [])) {
    let bestD = Infinity, bestTree = null;
    for (const at of siteTrees) {
      const d = Math.hypot(at.x - mt.x, at.z - mt.z);
      if (d < bestD) { bestD = d; bestTree = at; }
    }
    if (mt.status === 'preserve') {
      const tM = mt.tolM ?? tol.siteTreeMatchM;
      const ok = bestD <= tM;
      siteMarkers.push({ kind: 'tree', x: mt.x, z: mt.z, label: mt.id, ok, status: 'preserve' });
      add('SITE_LANDSCAPE', ok ? 'PASS' : 'FAIL',
        `Tree ${mt.id} [PRESERVE] (${mt.sheetRef || ''}) @[${mt.x.toFixed(2)},${mt.z.toFixed(2)}]: ` +
        (ok ? `matched '${bestTree.name}' (off=${(bestD * 100).toFixed(0)}cm)` : `MISSING or DRIFTED (nearest=${bestTree ? `'${bestTree.name}' ${bestD.toFixed(2)}m away` : 'none'}, tol=${tM}m)`),
        { id: mt.id });
    } else if (mt.status === 'remove') {
      const clr = mt.clearRadiusM ?? tol.siteTreeRemoveClearM;
      const ok = bestD > clr;
      siteMarkers.push({ kind: 'tree', x: mt.x, z: mt.z, label: mt.id, ok, status: 'remove' });
      add('SITE_LANDSCAPE', ok ? 'PASS' : 'FAIL',
        `Tree ${mt.id} [REMOVE] (${mt.sheetRef || ''}) @[${mt.x.toFixed(2)},${mt.z.toFixed(2)}]: ` +
        (ok ? 'cleanly removed' : `STILL PRESENT ('${bestTree.name}' only ${bestD.toFixed(2)}m away < ${clr}m)!`),
        { id: mt.id });
    }
  }
  // Auto trunk-vs-deck collision check (catches a tree trunk punching straight through solid deck planking!)
  if (siteTrees.length > 0 && byRole.deck.length > 0) {
    for (const at of siteTrees) {
      const deckY = probeTopSurfaceY(grids.deck, at.x, at.z);
      if (deckY != null && deckY > at.baseY + 0.15 && deckY < at.topY - 0.5) {
        add('SITE_LANDSCAPE', 'FAIL', `Tree '${at.name}' @[${at.x.toFixed(2)},${at.z.toFixed(2)}] trunk pierces solid deck slab at Y=${deckY.toFixed(2)}m (missing deck tree cutout!)`, { id: `tree_deck_${at.name}` });
      }
    }
  }

  // ---- 13f: EXTERIOR SITE LIGHTS ----
  for (const ml of (sl.siteLights || [])) {
    let bestD = Infinity, bestL = null;
    for (const al of extFixtures) {
      const d = Math.hypot(al.pos[0] - ml.x, al.pos[2] - ml.z);
      if (d < bestD) { bestD = d; bestL = al; }
    }
    const tM = ml.tolM ?? 0.65;
    const ok = bestD <= tM;
    siteMarkers.push({ kind: 'light', x: ml.x, z: ml.z, label: ml.tag || ml.id, ok });
    add('SITE_LANDSCAPE', ok ? 'PASS' : 'FAIL',
      `SiteLight ${ml.id} (${ml.tag || ''}, ${ml.sheetRef || ''}) @[${ml.x.toFixed(2)},${ml.z.toFixed(2)}]: ` +
      (ok ? `matched '${bestL.name}' (off=${(bestD * 100).toFixed(0)}cm)` : `MISSING/DRIFTED (nearest=${bestL ? `'${bestL.name}' ${bestD.toFixed(2)}m` : 'none'}, tol=${tM}m)`),
      { id: ml.id });
  }

  return { bounds, grids, byRole, siteMarkers, sg, sl };
}

function writeSitePlanSvg(outPath, siteCtx, f1Segs, siteTrees, extFixtures) {
  const { bounds, grids, byRole, siteMarkers, sg } = siteCtx;
  const [x0, x1, z0, z1] = bounds;
  const pxPerM = 46;
  const W = Math.round((x1 - x0) * pxPerM), H = Math.round((z1 - z0) * pxPerM);
  const sx = (x) => ((x - x0) * pxPerM).toFixed(1);
  const sz = (z) => ((z - z0) * pxPerM).toFixed(1);

  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-bounds="${x0},${x1},${z0},${z1}">`,
    `<rect width="100%" height="100%" fill="white"/>`,
  ];

  // 1. Rasterize actual 3D GLB Hardscape (slate blue), Deck (warm amber), Water (cyan) via fast 0.25m grid
  const cellM = 0.28;
  const nx = Math.max(2, Math.ceil((x1 - x0) / cellM)) + 1;
  const nz = Math.max(2, Math.ceil((z1 - z0) / cellM)) + 1;
  const terrVals = new Float32Array(nx * nz).fill(NaN);
  const surfCode = new Uint8Array(nx * nz); // 1=water, 2=hardscape, 3=deck
  let minY = Infinity, maxY = -Infinity;
  for (let iz = 0; iz < nz; iz++) {
    const wz = z0 + iz * cellM;
    for (let ix = 0; ix < nx; ix++) {
      const wx = x0 + ix * cellM;
      const ty = probeTopSurfaceY(grids.terrain, wx, wz);
      if (ty != null) {
        terrVals[iz * nx + ix] = ty;
        if (ty < minY) minY = ty;
        if (ty > maxY) maxY = ty;
      }
      if (probeTopSurfaceY(grids.deck, wx, wz) != null) surfCode[iz * nx + ix] = 3;
      else if (probeTopSurfaceY(grids.hardscape, wx, wz) != null) surfCode[iz * nx + ix] = 2;
      else if (probeTopSurfaceY(grids.water, wx, wz) != null) surfCode[iz * nx + ix] = 1;
    }
  }
  const codeFill = { 1: '#74c0fc', 2: '#748ffc', 3: '#e8a855' };
  const hPx = (cellM * pxPerM + 0.5).toFixed(1);
  for (const code of [1, 2, 3]) {
    lines.push(`<g fill="${codeFill[code]}" fill-opacity="${code === 3 ? '0.62' : '0.45'}" stroke="none">`);
    for (let iz = 0; iz < nz - 1; iz++) {
      let run = -1;
      const wz = z0 + iz * cellM;
      for (let ix = 0; ix <= nx - 1; ix++) {
        const on = ix < nx - 1 && surfCode[iz * nx + ix] === code;
        if (on && run < 0) run = ix;
        else if (!on && run >= 0) {
          lines.push(`<rect x="${sx(x0 + run * cellM)}" y="${sz(wz)}" width="${((ix - run) * cellM * pxPerM + 0.5).toFixed(1)}" height="${hPx}"/>`);
          run = -1;
        }
      }
    }
    lines.push(`</g>`);
  }

  // 2. Topographic elevation contours from actual 3D GLB terrain (Marching Squares!)
  if (Number.isFinite(minY) && Number.isFinite(maxY)) {
    const datumOff = sg.surveyDatumOffsetM ?? 0;
    const useFt = (sg.displayUnits || 'ft') === 'ft';
    const intervalM = sg.contourIntervalM ?? (useFt ? 0.3048 : 0.5);
    const idxEvery = sg.indexEvery ?? 5;
    const kMin = Math.ceil((minY + datumOff) / intervalM);
    const kMax = Math.floor((maxY + datumOff) / intervalM);
    const thinLines = [], boldLines = [], labels = [];
    for (let k = kMin; k <= kMax; k++) {
      const worldLevel = k * intervalM - datumOff;
      const isIndex = (k % idxEvery) === 0;
      const cSegs = computeMarchingContours(terrVals, nx, nz, x0, z0, cellM, worldLevel);
      if (!cSegs.length) continue;
      for (const [[ax, az], [bx, bz]] of cSegs) {
        const lineStr = `<line x1="${sx(ax)}" y1="${sz(az)}" x2="${sx(bx)}" y2="${sz(bz)}"/>`;
        if (isIndex) boldLines.push(lineStr);
        else thinLines.push(lineStr);
      }
      if (isIndex) {
        const mid = cSegs[Math.floor(cSegs.length * 0.5)];
        const lbl = useFt ? `${Math.round((worldLevel + datumOff) / 0.3048)}'` : `${(worldLevel + datumOff).toFixed(1)}m`;
        labels.push(`<text x="${sx(mid[0][0])}" y="${sz(mid[0][1])}">${esc(lbl)}</text>`);
      }
    }
    lines.push(`<g stroke="#7a9a58" stroke-width="0.8" stroke-opacity="0.72">${thinLines.join('')}</g>`);
    lines.push(`<g stroke="#3d6120" stroke-width="1.8" stroke-opacity="0.92">${boldLines.join('')}</g>`);
    lines.push(`<g font-family="monospace" font-size="10" font-weight="bold" fill="#2b4a14">${labels.join('')}</g>`);
  }

  // 3. Property Line (dashed black)
  if (Array.isArray(sg.propertyLineXZ) && sg.propertyLineXZ.length >= 3) {
    const pts = sg.propertyLineXZ.map(([x, z]) => `${sx(x)},${sz(z)}`).join(' ');
    lines.push(`<polygon points="${pts}" fill="none" stroke="#111111" stroke-width="1.6" stroke-dasharray="10,4,2,4"/>`);
  }

  // 4. Actual 3D Retaining Walls (magenta), Exterior Railings (orange), Fences/Gates (dark teal)
  const drawVertProj = (arr, col, sw) => {
    if (!arr.length) return;
    lines.push(`<g stroke="${col}" stroke-width="${sw}" stroke-linecap="round">`);
    for (const t of arr) {
      if (!t.isWall) continue;
      // Draw longest horizontal edge of vertical triangle
      const e1 = Math.hypot(t.bx - t.ax, t.bz - t.az);
      const e2 = Math.hypot(t.cx - t.bx, t.cz - t.bz);
      const e3 = Math.hypot(t.ax - t.cx, t.az - t.cz);
      let xA = t.ax, zA = t.az, xB = t.bx, zB = t.bz, m = e1;
      if (e2 > m) { m = e2; xA = t.bx; zA = t.bz; xB = t.cx; zB = t.cz; }
      if (e3 > m) { m = e3; xA = t.cx; zA = t.cz; xB = t.ax; zB = t.az; }
      if (m >= 0.08) lines.push(`<line x1="${sx(xA)}" y1="${sz(zA)}" x2="${sx(xB)}" y2="${sz(zB)}"/>`);
    }
    lines.push(`</g>`);
  };
  drawVertProj(byRole.retaining, '#c2255c', 3.0);
  drawVertProj(byRole.fence, '#0b7285', 2.4);
  drawVertProj(byRole.gate, '#0b7285', 3.2);
  // Exterior railings: plot horizontal top-rail segments (ny > 0.5) cleanly
  if (byRole.railing.length) {
    lines.push(`<g stroke="#e8590c" stroke-width="2.0">`);
    for (const t of byRole.railing) {
      if (!t.isHorizUp) continue;
      const e1 = Math.hypot(t.bx - t.ax, t.bz - t.az);
      const e2 = Math.hypot(t.cx - t.bx, t.cz - t.bz);
      const e3 = Math.hypot(t.ax - t.cx, t.az - t.cz);
      let xA = t.ax, zA = t.az, xB = t.bx, zB = t.bz, m = e1;
      if (e2 > m) { m = e2; xA = t.bx; zA = t.bz; xB = t.cx; zB = t.cz; }
      if (e3 > m) { m = e3; xA = t.cx; zA = t.cz; xB = t.ax; zB = t.az; }
      if (m >= 0.12) lines.push(`<line x1="${sx(xA)}" y1="${sz(zA)}" x2="${sx(xB)}" y2="${sz(zB)}"/>`);
    }
    lines.push(`</g>`);
  }

  // 5. House F1 Structural Walls (crisp charcoal reference)
  lines.push(`<g stroke="#222222" stroke-width="2.0">`);
  for (const s of f1Segs) lines.push(`<line x1="${sx(s.x0)}" y1="${sz(s.z0)}" x2="${sx(s.x1)}" y2="${sz(s.z1)}"/>`);
  lines.push(`</g>`);

  // 6. Actual 3D Trees (trunk dot + canopy dashed ring) & Exterior Lights
  lines.push(`<g font-family="monospace" font-size="8">`);
  for (const t of siteTrees) {
    if (t.x < x0 - 2 || t.x > x1 + 2 || t.z < z0 - 2 || t.z > z1 + 2) continue;
    lines.push(`<circle cx="${sx(t.x)}" cy="${sz(t.z)}" r="${Math.max(8, t.canopyRadius * pxPerM * 0.55).toFixed(1)}" fill="#2b8a3e" fill-opacity="0.10" stroke="#2b8a3e" stroke-width="1.2" stroke-dasharray="4,3"/>`);
    lines.push(`<circle cx="${sx(t.x)}" cy="${sz(t.z)}" r="${Math.max(4, t.baseRadius * pxPerM).toFixed(1)}" fill="#1b5e20" stroke="white" stroke-width="1"/>`);
  }
  for (const el of extFixtures) {
    lines.push(`<circle cx="${sx(el.pos[0])}" cy="${sz(el.pos[2])}" r="3.5" fill="#f59f00" stroke="#333" stroke-width="0.8"/>`);
  }
  lines.push(`</g>`);

  // 7. Manifest Audit Pass/Fail Overlays
  lines.push(`<g font-family="monospace" font-size="9" font-weight="bold">`);
  for (const m of siteMarkers) {
    const col = m.ok ? '#087f5b' : '#e03131';
    if (m.kind === 'spot' || m.kind === 'tree' || m.kind === 'light') {
      lines.push(`<circle cx="${sx(m.x)}" cy="${sz(m.z)}" r="${m.ok ? 5 : 8}" fill="none" stroke="${col}" stroke-width="${m.ok ? 1.5 : 2.6}"/>`);
      if (!m.ok) lines.push(`<text x="${(+sx(m.x) + 9).toFixed(1)}" y="${(+sz(m.z) + 3).toFixed(1)}" fill="${col}">FAIL ${esc(m.label)}</text>`);
    } else if (m.kind === 'path') {
      const pts = m.path.map(([x, z]) => `${sx(x)},${sz(z)}`).join(' ');
      lines.push(`<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="${m.ok ? 1.4 : 2.8}" stroke-dasharray="${m.ok ? '5,4' : 'none'}"/>`);
    } else if (m.kind === 'poly' || m.kind === 'exclude') {
      const pts = m.poly.map(([x, z]) => `${sx(x)},${sz(z)}`).join(' ');
      lines.push(`<polygon points="${pts}" fill="${m.ok ? 'none' : col}" fill-opacity="0.16" stroke="${col}" stroke-width="${m.ok ? 1.4 : 2.6}" stroke-dasharray="${m.kind === 'exclude' ? '3,3' : '6,3'}"/>`);
    } else if (m.kind === 'stair') {
      lines.push(`<line x1="${sx(m.x0)}" y1="${sz(m.z0)}" x2="${sx(m.x1)}" y2="${sz(m.z1)}" stroke="${col}" stroke-width="3.2"/>`);
      if (!m.ok) lines.push(`<text x="${sx(m.x1)}" y="${(+sz(m.z1) - 6).toFixed(1)}" fill="${col}" text-anchor="middle">FAIL ${esc(m.label)}</text>`);
    }
  }
  lines.push(`</g>`);

  lines.push(`<rect x="8" y="8" width="760" height="24" rx="4" fill="white" fill-opacity="0.92" stroke="#ccc"/>`);
  lines.push(`<text x="16" y="24" font-family="monospace" font-size="11" fill="#222">SITE PLAN &amp; GRADING | olive=contours blue=pavers amber=deck mag=retWall orange=rail teal=fence green=trees red=FAIL</text>`);
  lines.push(`</svg>`);
  fs.writeFileSync(outPath, lines.join('\n'));
}

// ============================================================================
// MAIN AUDIT PIPELINE (13 CHECKS)
// ============================================================================
async function main() {
  const args = parseArgs(process.argv);
  fs.mkdirSync(args.out, { recursive: true });
  const manifest = args.manifest ? JSON.parse(fs.readFileSync(args.manifest, 'utf8')) : { _auto: true };
  const isStrict = !manifest._auto;
  const tol = Object.assign({
    dimChainM: 0.0064,
    wallOffsetM: 0.013,
    wallMinCoverage: 0.70,
    pocketWallCoverage: 0.75,
    doorDirMinDot: 0.95,
    coveDropTolM: 0.002,
    fixtureMatchM: 0.18,
    stairRiserTolM: 0.004,
    stairTreadTolM: 0.006,
    stairDeltaFfeTolM: 0.008,
    stairMinHeadroomM: 2.032,
    wallFloorGapM: 0.003,
    wallCeilingGapM: 0.003,
    wallCornerGapMinM: 0.003,
    wallCornerGapMaxM: 0.080,
    bfsCellM: 0.05,
    minSealedVoidAreaM2: 0.40,
    furnitureCellM: 0.06,
    furnitureCenterTolM: 0.55,
    furnitureMinFillFrac: 0.18,
    unlistedFurnitureAreaM2: 0.50,
    siteSpotGradeTolM: 0.25,
    siteTerraceTolM: 0.12,
    siteRetWallMinCov: 0.75,
    siteRetWallSoilTolM: 0.30,
    siteFenceMinCov: 0.75,
    siteTreeMatchM: 0.75,
    siteTreeRemoveClearM: 1.20,
    siteHardscapeMinFill: 0.55,
    siteExcludeMaxFill: 0.08,
  }, manifest.tolerances || {});

  const sceneData = await loadGlb(args.glb, args.meshoptPath);
  const { archTris, glassTris, furnTris, siteTris, siteTrees, extFixtures, doors, fixtures, coveMarkers, meshStats } = extractScene(sceneData, manifest);
  const levels = manifest.levels?.length ? manifest.levels : inferLevels(archTris, args.levels);

  const findings = []; // { check, status:'PASS'|'WARN'|'FAIL', level?, id?, detail }
  const add = (check, status, detail, extra = {}) => findings.push({ check, status, detail, ...extra });

  // Pre-build horizontal surface grids
  const upTris = archTris.filter((t) => t.isHorizUp);
  const downTris = archTris.filter((t) => t.isHorizDown);
  const globalBounds = levels.reduce((b, l) => [
    Math.min(b[0], l.boundsXZ[0]), Math.max(b[1], l.boundsXZ[1]),
    Math.min(b[2], l.boundsXZ[2]), Math.max(b[3], l.boundsXZ[3]),
  ], [Infinity, -Infinity, Infinity, -Infinity]);
  const upGrid = buildSpatialTriGridXZ(upTris, globalBounds, 0.8);
  const downGrid = buildSpatialTriGridXZ(downTris, globalBounds, 0.8);

  // ---- CHECK 1: CLOSED DIMENSION CHAINS ----
  for (const ch of (manifest.dimensionChains || [])) {
    const sum = ch.segments.reduce((a, s) => a + s.m, 0);
    const err = sum - ch.expectedM;
    const ok = Math.abs(err) <= tol.dimChainM;
    add('DIM_CHAIN', ok ? 'PASS' : 'FAIL',
      `${ch.name} (${ch.sheetRef || ''}): sum=${sum.toFixed(4)}m vs expected=${ch.expectedM.toFixed(4)}m (diff=${(err*1000).toFixed(1)}mm)`,
      { level: ch.level, id: ch.name });
  }

  // Per-level slicing & checks 2, 3, 4, 5, 6, 7, 9
  const levelOutputs = [];
  for (const lv of levels) {
    const segs = sliceTrisAtY(archTris, lv.planCutY, true);
    const glassSegs = sliceTrisAtY(glassTris, lv.planCutY, true);
    const segGrid = buildSpatialSegGrid(segs, lv.boundsXZ, 0.45);
    const lvDoors = doors.filter((d) => d.origin[1] >= lv.ffeY - 0.35 && d.origin[1] <= lv.ffeY + 0.5);
    const lvWalls = (manifest.walls || []).filter((w) => w.level === lv.id);
    const lvRooms = (manifest.rooms || []).filter((r) => r.level === lv.id);
    const lvManifestDoors = (manifest.doors || []).filter((d) => d.level === lv.id);

    // ---- CHECK 2: WALL PLACEMENT VS MANIFEST ----
    for (const w of lvWalls) {
      const dx = w.end[0] - w.start[0], dz = w.end[1] - w.start[1];
      const len = Math.hypot(dx, dz);
      const tx = dx / len, tz = dz / len;
      const nx = -tz, nz = tx;
      const nSamp = Math.max(6, Math.floor(len / 0.12));
      const endSkip = w.thickness * 1.15; // skip L/T-corner hub junctions where perpendicular wall widens cross-section
      let solidSamp = 0, hitSamp = 0, matSamp = 0, sameMatSamp = 0;
      const sharedMatCounts = new Map();
      for (let k = 1; k < nSamp; k++) {
        const s = (k / nSamp) * len;
        if (s < endSkip || s > len - endSkip) continue;
        const px = w.start[0] + tx * s, pz = w.start[1] + tz * s;
        // Skip opening spans (+ 5cm jamb return clearance)
        const inOp = (w.openings || []).some((o) => Math.hypot(px - o.centerXZ[0], pz - o.centerXZ[1]) < o.width * 0.50 + 0.06);
        if (inOp) continue;
        solidSamp++;
        const faceTol = Math.max(0.018, tol.wallOffsetM + 0.005);
        const res = isPointInsideHostWall(
          px, pz, nx, nz, segGrid, w.thickness * 0.5 + tol.wallOffsetM + 0.04, w.thickness * 0.5, faceTol,
        );
        const effThickness =
          res.outerThickness > 0 && Math.abs(res.outerThickness - w.thickness) < Math.abs(res.thickness - w.thickness)
            ? res.outerThickness
            : res.thickness;
        if (res.enclosed && Math.abs(effThickness - w.thickness) <= Math.max(0.035, tol.wallOffsetM * 2.5)) {
          hitSamp++;
          if (w.exterior === true && res.hasPosFace && res.hasNegFace) {
            matSamp++;
            if (res.posMatIdx === res.negMatIdx) {
              sameMatSamp++;
              const label = res.posMatIdx < 0 ? 'default' : (res.posMatName || `material[${res.posMatIdx}]`);
              sharedMatCounts.set(label, (sharedMatCounts.get(label) || 0) + 1);
            }
          }
        }
      }
      const cov = solidSamp ? hitSamp / solidSamp : 1;
      add('WALL_PLACE', cov >= tol.wallMinCoverage ? 'PASS' : 'FAIL',
        `Wall ${w.id} (${w.sheetRef || ''}): solid coverage ${(cov*100).toFixed(0)}% (${hitSamp}/${solidSamp} samples, expected t=${(w.thickness*1000).toFixed(0)}mm)`,
        { level: lv.id, id: w.id });
      if (w.exterior === true && matSamp > 0 && sameMatSamp / matSamp >= 0.5) {
        let topMat = '';
        let topCnt = -1;
        for (const [m, c] of sharedMatCounts.entries()) {
          if (c > topCnt || (c === topCnt && m < topMat)) { topMat = m; topCnt = c; }
        }
        add('WALL_PLACE', 'WARN',
          `Wall ${w.id} (exterior) shares material "${topMat}" on both indoor and outdoor faces (${sameMatSamp}/${matSamp} samples); assign distinct frontMaterial/backMaterial (and returnSplit) so daylight IBL and baked lightmaps do not mix indoor and outdoor surfaces.`,
          { level: lv.id, id: `${w.id}:material` });
      }
    }

    // ---- CHECK 3: DOOR SCHEDULE PARITY & BLOCKED-OPENING RAYCAST ----
    for (const md of lvManifestDoors) {
      const found = doors.find((d) => d.name === md.nodeName || d.name === md.id);
      if (!found) {
        add('DOOR_OPENING', 'FAIL', `Schedule door ${md.scheduleTag} (${md.id}, ${md.sheetRef || ''}) missing from GLB!`, { level: lv.id, id: md.id });
      }
      const [cx, cz] = md.centerXZ;
      const [wnx, wnz] = md.wallNormal || (found ? found.normalXZ : [0, 1]);
      // Cast 3 parallel rays through opening (center & ±25% width) across ±0.35m normal
      const tx = -wnz, tz = wnx;
      const near = segGrid.queryBox(cx - 0.8, cx + 0.8, cz - 0.8, cz + 0.8);
      let blockedRays = 0;
      for (const off of [-0.25, 0, 0.25]) {
        const ox = cx + tx * md.width * off, oz = cz + tz * md.width * off;
        const hit = near.some((s) => segIntersect2D(ox - wnx*0.35, oz - wnz*0.35, ox + wnx*0.35, oz + wnz*0.35, s.x0, s.z0, s.x1, s.z1) != null);
        if (hit) blockedRays++;
      }
      add('DOOR_OPENING', blockedRays === 0 ? 'PASS' : 'FAIL',
        blockedRays === 0
          ? `Door ${md.id} opening clear through wall`
          : `Door ${md.id} (${md.sheetRef || ''}) BLOCKED by un-cut or overlapping wall (${blockedRays}/3 rays hit!)`,
        { level: lv.id, id: md.id });
    }
    // Also check EVERY actual GLB door for blocked opening (even in --auto mode!)
    if (!isStrict) {
      for (const d of lvDoors) {
        if (d.operation === 'sectional') continue;
        const [cx, , cz] = d.origin;
        const [wnx, wnz] = d.normalXZ;
        const [tx, tz] = d.tangentXZ;
        const near = segGrid.queryBox(cx - 0.8, cx + 0.8, cz - 0.8, cz + 0.8);
        let hitCount = 0;
        let hitNames = new Set();
        for (const off of [-0.22, 0, 0.22]) {
          const ox = cx + tx * d.widthEst * off, oz = cz + tz * d.widthEst * off;
          for (const s of near) {
            if (segIntersect2D(ox - wnx*0.28, oz - wnz*0.28, ox + wnx*0.28, oz + wnz*0.28, s.x0, s.z0, s.x1, s.z1) != null) {
              hitCount++; hitNames.add(s.tri.name); break;
            }
          }
        }
        if (hitCount >= 2) {
          add('DOOR_OPENING', 'FAIL', `Door ${d.name} @[${cx.toFixed(2)},${cz.toFixed(2)}] appears BLOCKED by uncut wall (${[...hitNames].slice(0,2).join(',')})`, { level: lv.id, id: d.name });
        }
      }
    }

    // ---- CHECK 4: ROOM-CONNECTIVITY BFS (sealed rooms / walls with no opening) ----
    const bfs = runConnectivityBFS(segs, glassSegs, upGrid, lv, tol.bfsCellM, tol.minSealedVoidAreaM2, lvDoors, lvRooms);
    for (const rr of bfs.roomResults) {
      if (rr.mustBeReachable !== false) {
        add('ROOM_CONNECT', rr.reached ? 'PASS' : 'FAIL',
          rr.reached
            ? `Room '${rr.name}' reachable`
            : `Room '${rr.name}' (${rr.sheetRef || ''}) UNREACHABLE (${rr.blocked ? 'seed inside wall' : 'NO open door path — check wall openings!'})`,
          { level: lv.id, id: rr.id });
      }
    }
    for (const sv of bfs.sealedVoids) {
      // If a void has 0 doors AND area >= 0.4m2, it's a wall enclosure with NO door opening!
      const isNoDoor = sv.touchingDoors.length === 0;
      add('ROOM_CONNECT', isNoDoor ? 'FAIL' : 'WARN',
        `Sealed interior enclosure ${sv.floorAreaM2}m² center=[${sv.center}] bbox=[${sv.bbox}] touchingDoors=[${sv.touchingDoors.join(', ') || 'NONE — wall has no door opening!'}]`,
        { level: lv.id, id: `sealed_${lv.id}_${sv.cid}` });
    }

    // ---- CHECK 5: POCKET & SWING DOOR WORLD DIRECTION & SOLID CAVITY ----
    const doorFindings = [];
    for (const d of lvDoors) {
      const md = lvManifestDoors.find((m) => m.nodeName === d.name || m.id === d.name);
      let dStatus = 'PASS';
      for (const lvLeaf of d.leaves) {
        if (lvLeaf.operation === 'pocket') {
          const [sdx, , sdz] = lvLeaf.worldSlideDir;
          const travel = Number.isFinite(lvLeaf.worldTravel) ? lvLeaf.worldTravel : lvLeaf.travel;
          const dirLabel = dirStr(sdx, sdz);
          const issues = [];

          // 5a) Compare against manifest slideToward
          if (md?.slideToward) {
            const want = parseDirToken(md.slideToward);
            if (want) {
              const dot = sdx * want[0] + sdz * want[1];
              if (dot < tol.doorDirMinDot) {
                issues.push(`WRONG DIRECTION: slides ${dirLabel} (dot=${dot.toFixed(2)}), CD requires ${md.slideToward}!`);
              }
            }
          }

          // 5b) Check travel vs leaf width (excluding outer casing/trim so stock proud pocket doors
          // with default pocketTravelFraction=0.88 pass while jammed/truncated doors still fail).
          const pocketLeafCount = d.leaves.filter((l) => l.operation === 'pocket').length || 1;
          const hasLeafW = Number.isFinite(lvLeaf.leafWidth) && lvLeaf.leafWidth > 0.05;
          const refWidth = hasLeafW
            ? lvLeaf.leafWidth
            : (md?.width > 0 ? md.width / pocketLeafCount : d.widthEst / pocketLeafCount);
          const refLabel = hasLeafW
            ? 'leaf width'
            : (md?.width > 0 ? 'nominal leaf width' : 'opening width');
          const minTravelFrac = tol.pocketMinTravelFrac ?? 0.80;
          if (refWidth > 0.35 && travel < refWidth * minTravelFrac) {
            issues.push(`short travel ${(travel*1000).toFixed(0)}mm vs ${refLabel} ${(refWidth*1000).toFixed(0)}mm (${(travel/refWidth*100).toFixed(0)}%)`);
          }

          // 5c) Sample swept open-leaf centerline to confirm it stays 100% INSIDE solid host wall!
          // Anchor at the nominal rough-opening jamb (not outer trim casing).
          const openingW = md?.width > 0
            ? md.width
            : (hasLeafW ? lvLeaf.leafWidth * pocketLeafCount : d.widthEst);
          const startS = openingW * 0.5 + 0.06;
          const endS = openingW * 0.5 + travel - 0.05;
          const nSamp = 8;
          let inside = 0, total = 0, minT = Infinity;
          let hitOtherDoor = null;
          for (let k = 0; k < nSamp; k++) {
            const s = startS + (endS > startS ? (k / (nSamp - 1)) * (endS - startS) : 0);
            const px = d.origin[0] + sdx * s;
            const pz = d.origin[2] + sdz * s;
            total++;
            const chk = isPointInsideHostWall(px, pz, d.normalXZ[0], d.normalXZ[1], segGrid, 0.21);
            if (chk.enclosed) { inside++; minT = Math.min(minT, chk.thickness); }
            for (const o of lvDoors) {
              if (o.nodeIdx === d.nodeIdx) continue;
              if (px >= o.box.minX - 0.03 && px <= o.box.maxX + 0.03 && pz >= o.box.minZ - 0.03 && pz <= o.box.maxZ + 0.03) {
                hitOtherDoor = o.name;
              }
            }
          }
          const cov = total ? inside / total : 0;
          // Also check the OPPOSITE side so the error message tells you immediately if flipping fixes it!
          let oppInside = 0;
          for (let k = 0; k < nSamp; k++) {
            const s = startS + (endS > startS ? (k / (nSamp - 1)) * (endS - startS) : 0);
            const px = d.origin[0] - sdx * s;
            const pz = d.origin[2] - sdz * s;
            if (isPointInsideHostWall(px, pz, d.normalXZ[0], d.normalXZ[1], segGrid, 0.21).enclosed) oppInside++;
          }
          const oppCov = total ? oppInside / total : 0;
          if (hitOtherDoor) issues.push(`pocket collides with door '${hitOtherDoor}'`);
          if (cov < tol.pocketWallCoverage) {
            const hint = oppCov >= tol.pocketWallCoverage
              ? ` (OPPOSITE side ${dirStr(-sdx,-sdz)} has ${(oppCov*100).toFixed(0)}% solid wall — likely FLIPPED slideSide!)`
              : ` (opposite side ${dirStr(-sdx,-sdz)} also only ${(oppCov*100).toFixed(0)}% solid)`;
            issues.push(`only ${(cov*100).toFixed(0)}% enclosed in solid wall${hint}`);
          }
          const st = issues.length ? 'FAIL' : 'PASS';
          if (st === 'FAIL') dStatus = 'FAIL';
          add('DOOR_MOTION', st,
            `Pocket ${d.name} @[${d.origin[0].toFixed(2)},${d.origin[2].toFixed(2)}] slides ${dirLabel} ${(travel*1000).toFixed(0)}mm` +
            (issues.length ? ` — ${issues.join('; ')}` : ` — OK (wall cov ${(cov*100).toFixed(0)}%, t=${(minT*1000).toFixed(0)}mm; verify arrow vs CD plan!)`),
            { level: lv.id, id: d.name, slideDir: dirLabel, wallCov: +cov.toFixed(2), oppCov: +oppCov.toFixed(2) });
        } else if (lvLeaf.operation === 'swing' && (md?.swingToward || md?.hingeToward)) {
          const swIssues = [];
          if (md.swingToward) {
            const want = parseDirToken(md.swingToward);
            if (want) {
              const dot = lvLeaf.worldSwingDir[0]*want[0] + lvLeaf.worldSwingDir[1]*want[1];
              if (dot < tol.doorDirMinDot) swIssues.push(`swings ${dirStr(lvLeaf.worldSwingDir[0], lvLeaf.worldSwingDir[1])} vs required ${md.swingToward}`);
            }
          }
          if (md.hingeToward && lvLeaf.pivotWorld) {
            const wantH = parseDirToken(md.hingeToward);
            if (wantH) {
              const hx = lvLeaf.pivotWorld[0] - d.origin[0], hz = lvLeaf.pivotWorld[2] - d.origin[2];
              const hl = Math.hypot(hx, hz) || 1;
              const dotH = (hx/hl)*wantH[0] + (hz/hl)*wantH[1];
              if (dotH < tol.doorDirMinDot) swIssues.push(`hinged ${dirStr(hx/hl, hz/hl)} vs required ${md.hingeToward}`);
            }
          }
          const ok = swIssues.length === 0;
          if (!ok) dStatus = 'FAIL';
          add('DOOR_MOTION', ok ? 'PASS' : 'FAIL',
            ok
              ? `Swing ${d.name} OK (hinge=${md.hingeToward || 'any'}, swings ${dirStr(lvLeaf.worldSwingDir[0], lvLeaf.worldSwingDir[1])})`
              : `Swing ${d.name}: ${swIssues.join('; ')}`,
            { level: lv.id, id: d.name });
        }
      }
      doorFindings.push({ door: d, status: dStatus });
    }

    // ---- CHECK 6: CEILING COVE POLARITY (RECESSED UP vs DROPPED DOWN!) ----
    const coveRects = [];
    const lvCoves = (manifest.ceilingCoves || []).filter((c) => c.level === lv.id);
    // In --auto mode, synthesize probe zones around every Cove LED/marker on this level!
    const probeCoves = lvCoves.length ? lvCoves : coveMarkers
      .filter((cm) => cm.maxY >= lv.ceilingY - 0.5 && cm.minY <= lv.ceilingY + 0.5)
      .map((cm) => ({
        id: cm.name, level: lv.id, polarity: 'recessed', hostCeilingY: lv.ceilingY, pocketTopY: lv.ceilingY + 0.15,
        rectXZ: [cm.minX - 0.16, cm.maxX + 0.16, cm.minZ - 0.16, cm.maxZ + 0.16],
        autoDetected: true,
      }));
    for (const cv of probeCoves) {
      const [cx0, cx1, cz0, cz1] = cv.rectXZ;
      let lowestDownY = Infinity, highestRecessY = -Infinity, hasBlockedNominal = 0, samples = 0;
      const nx = 6, nz = 6;
      for (let ix = 0; ix < nx; ix++) {
        const px = cx0 + ((ix + 0.5) / nx) * (cx1 - cx0);
        for (let iz = 0; iz < nz; iz++) {
          const pz = cz0 + ((iz + 0.5) / nz) * (cz1 - cz0);
          samples++;
          const tris = downGrid.at(px, pz);
          let lowHere = Infinity;
          for (const t of tris) {
            if (t.maxY < cv.hostCeilingY - 0.45 || t.minY > cv.hostCeilingY + 0.45) continue;
            const hy = pointInTriXZ(px, pz, t);
            if (hy != null && hy >= cv.hostCeilingY - 0.45 && hy <= cv.hostCeilingY + 0.45 && hy < lowHere) lowHere = hy;
          }
          if (Number.isFinite(lowHere)) {
            if (lowHere < lowestDownY) lowestDownY = lowHere;
            if (lowHere > highestRecessY) highestRecessY = lowHere;
            if (Math.abs(lowHere - cv.hostCeilingY) < 0.015) hasBlockedNominal++;
          }
        }
      }
      const issues = [];
      if (cv.polarity === 'recessed') {
        if (lowestDownY < cv.hostCeilingY - tol.coveDropTolM - 0.01) {
          issues.push(`DROPPED BELOW CEILING! lowest underside=${lowestDownY.toFixed(3)}m is ${((cv.hostCeilingY - lowestDownY)*1000).toFixed(0)}mm BELOW hostCeilingY=${cv.hostCeilingY.toFixed(3)}m (drawn as dropped cove instead of recessed!)`);
        }
        const needUp = (cv.pocketTopY || cv.hostCeilingY + 0.12) - cv.hostCeilingY;
        if (highestRecessY < cv.hostCeilingY + needUp * 0.5) {
          issues.push(`NO UPWARD RECESS CAVITY above yClg=${cv.hostCeilingY.toFixed(3)}m (ceiling slab not cut open; highest underside=${Number.isFinite(highestRecessY)?highestRecessY.toFixed(3):'none'}m)`);
        }
      }
      const st = issues.length ? 'FAIL' : 'PASS';
      coveRects.push({ x0: cx0, x1: cx1, z0: cz0, z1: cz1, status: st });
      add('COVE_POLARITY', st,
        `Cove ${cv.id}${cv.autoDetected ? ' (auto)' : ''}: ${issues.length ? issues.join('; ') : `OK recessed up to ${highestRecessY.toFixed(3)}m (>= yClg ${cv.hostCeilingY.toFixed(3)}m)`}`,
        { level: lv.id, id: cv.id, lowestDownY: Number.isFinite(lowestDownY)?+lowestDownY.toFixed(3):null, highestRecessY: Number.isFinite(highestRecessY)?+highestRecessY.toFixed(3):null });
    }

    // ---- CHECK 7: ANTI-HALLUCINATION RCP FIXTURE AUDIT ----
    const lvActualFx = fixtures.filter((f) => f.pos[1] >= lv.ffeY + 0.3 && f.pos[1] <= lv.ceilingY + 0.35);
    const lvExpectedFx = (manifest.fixtures || []).filter((f) => f.level === lv.id);
    const fixtureFindings = [];
    if (isStrict) {
      const used = new Set();
      for (const ef of lvExpectedFx) {
        let bestI = -1, bestD = Infinity;
        for (let i = 0; i < lvActualFx.length; i++) {
          if (used.has(i)) continue;
          const d = Math.hypot(lvActualFx[i].pos[0] - ef.pos[0], lvActualFx[i].pos[2] - ef.pos[2]);
          if (d < bestD) { bestD = d; bestI = i; }
        }
        if (bestI >= 0 && bestD <= tol.fixtureMatchM) {
          used.add(bestI);
          fixtureFindings.push({ status: 'MATCHED', pos: lvActualFx[bestI].pos, label: ef.tag, isInstanced: lvActualFx[bestI].isInstanced });
        } else {
          fixtureFindings.push({ status: 'MISSING', pos: ef.pos, label: ef.tag, isInstanced: false });
          add('RCP_FIXTURES', 'FAIL', `Missing RCP fixture ${ef.tag} (${ef.id}, ${ef.sheetRef}) expected @[${ef.pos}] (nearest=${Number.isFinite(bestD)?bestD.toFixed(2)+'m':'none'})`, { level: lv.id, id: ef.id });
        }
      }
      // Group unlisted by groupName so 50 cans give a crisp summary instead of spam
      const unlistedByGrp = new Map();
      for (let i = 0; i < lvActualFx.length; i++) {
        if (used.has(i)) continue;
        const af = lvActualFx[i];
        const isUnlistedFail = lv.noUnlistedCeilingFixtures !== false && af.isCeilingCandidate;
        fixtureFindings.push({ status: isUnlistedFail ? 'UNLISTED' : 'REVIEW', pos: af.pos, label: af.name, isInstanced: af.isInstanced });
        const key = af.groupName;
        if (!unlistedByGrp.has(key)) unlistedByGrp.set(key, { count: 0, fail: isUnlistedFail });
        unlistedByGrp.get(key).count++;
      }
      for (const [gn, info] of unlistedByGrp) {
        add('RCP_FIXTURES', info.fail ? 'FAIL' : 'WARN',
          `UNLISTED fixture '${gn}' x${info.count} NOT in RCP manifest (remove if hallucinated / not on RCP!)`,
          { level: lv.id, id: gn });
      }
    } else {
      // Auto mode: summarize fixture groups & flag any instanced ceiling grids (>=4) as WARN for RCP check!
      const byGrp = new Map();
      for (const af of lvActualFx) {
        fixtureFindings.push({ status: af.isInstanced && af.isCeilingCandidate ? 'UNLISTED' : 'REVIEW', pos: af.pos, label: af.name, isInstanced: af.isInstanced });
        if (!byGrp.has(af.groupName)) byGrp.set(af.groupName, { count: 0, isCeil: af.isCeilingCandidate, isInst: af.isInstanced });
        byGrp.get(af.groupName).count++;
      }
      for (const [gn, info] of byGrp) {
        const isGrid = info.isInst && info.isCeil && info.count >= 4;
        add('RCP_FIXTURES', isGrid ? 'WARN' : 'PASS',
          isGrid
            ? `CEILING LIGHT GRID '${gn}' has ${info.count} instanced fixtures on ${lv.id} — VERIFY EVERY ONE against RCP sheet (remove if not on plans!)`
            : `Fixture '${gn}' x${info.count} (${info.isCeil ? 'ceiling' : 'linear/wall'}) — verify vs RCP`,
          { level: lv.id, id: gn });
      }
    }

    // ---- CHECK 9: WALL-TO-FLOOR, WALL-TO-CEILING & WALL-CORNER JOIN GAPS ----
    const gapMarkers = [];
    // Index vertical wall triangles in XZ so AOBaker-subdivided columns merge to true [colMinY, colMaxY]
    const lvWallTris = archTris.filter((t) => t.isWall && !t.isStair && t.maxY >= lv.ffeY - 0.15 && t.minY <= lv.ceilingY + 0.15);
    const wallTriGrid = buildSpatialTriGridXZ(lvWallTris, lv.boundsXZ, 0.45);
    const floorGapIssues = [];
    const ceilGapIssues = [];
    const checkedWallCells = new Set();
    for (const s of segs) {
      if (s.len < 0.12 || s.tri.isStair) continue;
      // Avoid duplicate probes within 0.35m along same wall face
      const mx = 0.5*(s.x0 + s.x1), mz = 0.5*(s.z0 + s.z1);
      const ck = `${Math.round(mx*2.5)}_${Math.round(mz*2.5)}`;
      if (checkedWallCells.has(ck)) continue;
      checkedWallCells.add(ck);

      // Compute true merged lowest & highest Y across coplanar vertical triangles at (mx, mz)
      const t = s.tri;
      let colMinY = t.minY, colMaxY = t.maxY;
      for (const wt of wallTriGrid.at(mx, mz)) {
        if (mx < wt.minX - 0.03 || mx > wt.maxX + 0.03 || mz < wt.minZ - 0.03 || mz > wt.maxZ + 0.03) continue;
        const ndot = Math.abs(wt.nx * s.nx + wt.nz * s.nz);
        if (ndot < 0.90) continue;
        const pd = Math.abs((mx - wt.ax) * wt.nx + (mz - wt.az) * wt.nz);
        if (pd > 0.025) continue;
        if (wt.minY < colMinY) colMinY = wt.minY;
        if (wt.maxY > colMaxY) colMaxY = wt.maxY;
      }
      // Skip window sill / header / low pony-wall columns (only probe walls reaching near floor or ceiling)
      if (colMinY >= lv.ffeY - 0.15 && colMinY <= lv.ffeY + 0.12 && colMinY > lv.ffeY + tol.wallFloorGapM) {
        // Confirm there's actually a floor slab beneath (probe both sides ±0.14m along normal)
        let floorY = -Infinity;
        for (const side of [-0.14, 0, 0.14]) {
          const px = mx + s.nx * side, pz = mz + s.nz * side;
          for (const ft of upGrid.at(px, pz)) {
            if (ft.minY > lv.ffeY + 0.10 || ft.maxY < lv.ffeY - 0.20) continue;
            const hy = pointInTriXZ(px, pz, ft);
            if (hy != null && hy <= colMinY + 0.001 && hy > floorY) floorY = hy;
          }
        }
        if (Number.isFinite(floorY) && (colMinY - floorY) > tol.wallFloorGapM) {
          floorGapIssues.push({ x: +mx.toFixed(2), z: +mz.toFixed(2), gapMm: +((colMinY - floorY)*1000).toFixed(1), wallBot: +colMinY.toFixed(3), floorY: +floorY.toFixed(3), name: t.name });
          gapMarkers.push({ x: mx, z: mz, kind: 'wall-floor' });
        }
      }
      // Check wall-top to ceiling underside (only for walls terminating within 15cm below nominal ceilingY)
      if (colMaxY >= lv.ceilingY - 0.15 && colMaxY < lv.ceilingY - tol.wallCeilingGapM) {
        let ceilY = Infinity;
        for (const side of [-0.14, 0, 0.14]) {
          const px = mx + s.nx * side, pz = mz + s.nz * side;
          for (const ct of downGrid.at(px, pz)) {
            if (ct.maxY < lv.ceilingY - 0.05 || ct.minY > lv.ceilingY + 0.15) continue;
            const hy = pointInTriXZ(px, pz, ct);
            if (hy != null && hy >= colMaxY - 0.001 && hy < ceilY) ceilY = hy;
          }
        }
        if (Number.isFinite(ceilY) && (ceilY - colMaxY) > tol.wallCeilingGapM) {
          ceilGapIssues.push({ x: +mx.toFixed(2), z: +mz.toFixed(2), gapMm: +((ceilY - colMaxY)*1000).toFixed(1), wallTop: +colMaxY.toFixed(3), ceilY: +ceilY.toFixed(3), name: t.name });
          gapMarkers.push({ x: mx, z: mz, kind: 'wall-ceil' });
        }
      }
    }
    // Check floor-to-wall perimeter gap: just inside every wall (+normal 4cm), verify floor exists if +normal 25cm has floor!
    const floorEdgeGaps = [];
    for (const s of segs) {
      if (s.len < 0.25 || s.tri.isStair) continue;
      const mx = 0.5*(s.x0 + s.x1), mz = 0.5*(s.z0 + s.z1);
      // Sample 0.30m in front (interior check) vs 0.025m in front (right at baseboard!)
      const hasFl = (px, pz) => {
        for (const ft of upGrid.at(px, pz)) {
          if (ft.minY > lv.ffeY + 0.15 || ft.maxY < lv.ffeY - 0.20) continue;
          const hy = pointInTriXZ(px, pz, ft);
          if (hy != null && Math.abs(hy - lv.ffeY) <= 0.12) return true;
        }
        return false;
      };
      if (hasFl(mx + s.nx * 0.32, mz + s.nz * 0.32) && !hasFl(mx + s.nx * 0.02, mz + s.nz * 0.02)) {
        // Ignore right beside stairwells or openings where a single vertical face borders a drop
        if (hasFl(mx + s.nx * 0.14, mz + s.nz * 0.14)) {
          floorEdgeGaps.push({ x: +mx.toFixed(2), z: +mz.toFixed(2), name: s.tri.name });
          gapMarkers.push({ x: mx, z: mz, kind: 'floor-wall' });
        }
      }
    }
    // Check wall-to-wall horizontal corner hairline cracks (free endpoints 3..80mm from another wall)
    const endPts = [];
    for (const s of segs) { endPts.push([s.x0, s.z0, s]); endPts.push([s.x1, s.z1, s]); }
    const cornerGaps = [];
    const seenCG = new Set();
    for (const [ex, ez, own] of endPts) {
      const near = segGrid.queryBox(ex - 0.10, ex + 0.10, ez - 0.10, ez + 0.10);
      let connected = false, minGap = Infinity;
      for (const o of near) {
        if (o === own) continue;
        const d = distPtToSeg2D(ex, ez, o.x0, o.z0, o.x1, o.z1);
        if (d <= tol.wallCornerGapMinM) { connected = true; break; }
        if (d < minGap) minGap = d;
      }
      if (!connected && minGap > tol.wallCornerGapMinM && minGap <= tol.wallCornerGapMaxM) {
        const key = `${Math.round(ex*5)}_${Math.round(ez*5)}`;
        if (!seenCG.has(key)) {
          seenCG.add(key);
          cornerGaps.push({ x: +ex.toFixed(2), z: +ez.toFixed(2), gapMm: +(minGap*1000).toFixed(1), name: own.tri.name });
          gapMarkers.push({ x: ex, z: ez, kind: 'wall-corner' });
        }
      }
    }
    // Also detect horizontal floor-to-floor slab seam cracks (0.04m gaps inside building footprint!)
    add('JOIN_GAPS', floorGapIssues.length ? 'FAIL' : 'PASS',
      floorGapIssues.length
        ? `${lv.id}: ${floorGapIssues.length} wall-to-floor vertical gap(s) > ${(tol.wallFloorGapM*1000).toFixed(0)}mm (worst ${Math.max(...floorGapIssues.map(g=>g.gapMm))}mm): ` +
          floorGapIssues.slice(0, 6).map((g) => `${g.name}@[${g.x},${g.z}]=${g.gapMm}mm`).join(', ')
        : `${lv.id}: 0 wall-to-floor vertical gaps`,
      { level: lv.id, id: `wall_floor_${lv.id}`, samples: floorGapIssues.slice(0, 20) });
    add('JOIN_GAPS', ceilGapIssues.length ? 'FAIL' : 'PASS',
      ceilGapIssues.length
        ? `${lv.id}: ${ceilGapIssues.length} wall-to-ceiling vertical gap(s) > ${(tol.wallCeilingGapM*1000).toFixed(0)}mm (worst ${Math.max(...ceilGapIssues.map(g=>g.gapMm))}mm): ` +
          ceilGapIssues.slice(0, 6).map((g) => `${g.name}@[${g.x},${g.z}]=${g.gapMm}mm`).join(', ')
        : `${lv.id}: 0 wall-to-ceiling vertical gaps`,
      { level: lv.id, id: `wall_ceil_${lv.id}`, samples: ceilGapIssues.slice(0, 20) });
    add('JOIN_GAPS', floorEdgeGaps.length ? 'FAIL' : 'PASS',
      floorEdgeGaps.length
        ? `${lv.id}: ${floorEdgeGaps.length} floor-slab-to-wall baseboard gap(s) (slab stops 2–14cm short of wall!): ` +
          floorEdgeGaps.slice(0, 6).map((g) => `${g.name}@[${g.x},${g.z}]`).join(', ')
        : `${lv.id}: 0 floor-slab-to-wall perimeter gaps`,
      { level: lv.id, id: `floor_wall_${lv.id}`, samples: floorEdgeGaps.slice(0, 20) });
    add('JOIN_GAPS', cornerGaps.length ? 'WARN' : 'PASS',
      cornerGaps.length
        ? `${lv.id}: ${cornerGaps.length} wall-to-wall hairline corner gap(s) (${(tol.wallCornerGapMinM*1000).toFixed(0)}–${(tol.wallCornerGapMaxM*1000).toFixed(0)}mm): ` +
          cornerGaps.slice(0, 6).map((g) => `${g.name}@[${g.x},${g.z}]=${g.gapMm}mm`).join(', ')
        : `${lv.id}: 0 wall-to-wall corner hairline gaps`,
      { level: lv.id, id: `wall_corner_${lv.id}`, samples: cornerGaps.slice(0, 20) });

    // ---- CHECK 10: FURNITURE PLAN ALIGNMENT & DOOR-SWING CLEARANCE ----
    const fGrid = rasterizeFurnitureGrid(furnTris, lv, tol.furnitureCellM);
    const lvFurn = (manifest.furniture || []).filter((f) => f.level === lv.id);
    const explained = new Uint8Array(fGrid.nx * fGrid.nz);
    const furnBoxes = [];
    const unlistedClusters = [];

    for (const mf of lvFurn) {
      const [cx, cz] = mf.centerXZ;
      const [sx, sz] = mf.sizeXZ;
      const bx0 = cx - sx * 0.5, bx1 = cx + sx * 0.5;
      const bz0 = cz - sz * 0.5, bz1 = cz + sz * 0.5;
      const pad = mf.padM ?? 0.25;
      const expPad = mf.explainPadM ?? 0.40;

      // Mark explained zone around declared footprint
      const ex0 = Math.max(0, Math.floor((bx0 - expPad - fGrid.x0) / fGrid.cellM));
      const ex1 = Math.min(fGrid.nx - 1, Math.floor((bx1 + expPad - fGrid.x0) / fGrid.cellM));
      const ez0 = Math.max(0, Math.floor((bz0 - expPad - fGrid.z0) / fGrid.cellM));
      const ez1 = Math.min(fGrid.nz - 1, Math.floor((bz1 + expPad - fGrid.z0) / fGrid.cellM));
      for (let iz = ez0; iz <= ez1; iz++) {
        for (let ix = ex0; ix <= ex1; ix++) explained[iz * fGrid.nx + ix] = 1;
      }

      if (mf.exempt) {
        furnBoxes.push({ ...mf, status: 'PASS' });
        continue;
      }

      let inOcc = 0, inTot = 0, padOcc = 0, sumX = 0, sumZ = 0;
      const px0 = Math.max(0, Math.floor((bx0 - pad - fGrid.x0) / fGrid.cellM));
      const px1 = Math.min(fGrid.nx - 1, Math.floor((bx1 + pad - fGrid.x0) / fGrid.cellM));
      const pz0 = Math.max(0, Math.floor((bz0 - pad - fGrid.z0) / fGrid.cellM));
      const pz1 = Math.min(fGrid.nz - 1, Math.floor((bz1 + pad - fGrid.z0) / fGrid.cellM));
      for (let iz = pz0; iz <= pz1; iz++) {
        const wz = fGrid.z0 + (iz + 0.5) * fGrid.cellM;
        for (let ix = px0; ix <= px1; ix++) {
          const wx = fGrid.x0 + (ix + 0.5) * fGrid.cellM;
          const inside = wx >= bx0 && wx <= bx1 && wz >= bz0 && wz <= bz1;
          if (inside) inTot++;
          if (fGrid.occ[iz * fGrid.nx + ix]) {
            if (inside) inOcc++;
            padOcc++;
            sumX += wx;
            sumZ += wz;
          }
        }
      }
      const fillFrac = inTot > 0 ? inOcc / inTot : 0;
      const occCx = padOcc > 0 ? sumX / padOcc : cx;
      const occCz = padOcc > 0 ? sumZ / padOcc : cz;
      const offsetM = padOcc > 0 ? Math.hypot(occCx - cx, occCz - cz) : Infinity;
      const minFill = mf.minFillFrac ?? tol.furnitureMinFillFrac;
      const maxOff = mf.maxCenterOffsetM ?? tol.furnitureCenterTolM;
      const issues = [];
      if (fillFrac < minFill) issues.push(`fill ${(fillFrac * 100).toFixed(0)}% < ${(minFill * 100).toFixed(0)}% (missing/moved/rotated?)`);
      if (offsetM > maxOff) issues.push(`centroid offset ${Number.isFinite(offsetM) ? offsetM.toFixed(2) + 'm' : 'missing'} > ${maxOff.toFixed(2)}m`);
      const st = issues.length ? 'FAIL' : 'PASS';
      furnBoxes.push({ ...mf, status: st });
      add('FURNITURE_PLAN', st,
        `Furniture ${mf.id} (${mf.room || ''}, ${mf.sheetRef || ''}): fill=${(fillFrac * 100).toFixed(0)}% off=${Number.isFinite(offsetM) ? offsetM.toFixed(2) + 'm' : 'n/a'}` +
        (issues.length ? ` — ${issues.join('; ')}` : ' — OK'),
        { level: lv.id, id: mf.id });
    }

    // Detect large unexplained furniture blobs when furniture plan is declared
    if (lvFurn.length > 0) {
      const vis = new Uint8Array(fGrid.nx * fGrid.nz);
      const cellArea = fGrid.cellM * fGrid.cellM;
      for (let iz = 0; iz < fGrid.nz; iz++) {
        for (let ix = 0; ix < fGrid.nx; ix++) {
          const idx0 = iz * fGrid.nx + ix;
          if (!fGrid.occ[idx0] || explained[idx0] || vis[idx0]) continue;
          const q = [idx0];
          vis[idx0] = 1;
          let cnt = 0, sx = 0, sz = 0, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (let qi = 0; qi < q.length; qi++) {
            const c = q[qi];
            const cxI = c % fGrid.nx, czI = (c - cxI) / fGrid.nx;
            const wx = fGrid.x0 + (cxI + 0.5) * fGrid.cellM;
            const wz = fGrid.z0 + (czI + 0.5) * fGrid.cellM;
            cnt++; sx += wx; sz += wz;
            if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
            if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
            for (const [dx, dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
              const nxI = cxI + dx, nzI = czI + dz;
              if (nxI < 0 || nxI >= fGrid.nx || nzI < 0 || nzI >= fGrid.nz) continue;
              const ni = nzI * fGrid.nx + nxI;
              if (fGrid.occ[ni] && !explained[ni] && !vis[ni]) { vis[ni] = 1; q.push(ni); }
            }
          }
          const areaM2 = +(cnt * cellArea).toFixed(2);
          if (areaM2 >= tol.unlistedFurnitureAreaM2) {
            const cl = { cx: +(sx / cnt).toFixed(2), cz: +(sz / cnt).toFixed(2), minX, maxX, minZ, maxZ, areaM2 };
            unlistedClusters.push(cl);
            add('FURNITURE_PLAN', lv.noUnlistedFurniture === false ? 'WARN' : 'FAIL',
              `UNLISTED furniture cluster ${areaM2}m² @[${cl.cx},${cl.cz}] (bbox [${minX.toFixed(2)}..${maxX.toFixed(2)}, ${minZ.toFixed(2)}..${maxZ.toFixed(2)}]) NOT on furniture plan!`,
              { level: lv.id, id: `unlisted_furn_${lv.id}_${unlistedClusters.length}` });
          }
        }
      }
    }

    // Check swing door clearance against furniture occupancy
    for (const d of lvDoors) {
      for (const dlv of d.leaves) {
        if (dlv.operation !== 'swing' || !dlv.pivotWorld) continue;
        const [px, , pz] = dlv.pivotWorld;
        const [cx, , cz] = dlv.closedTipWorld;
        const [ox, , oz] = dlv.openTipWorld;
        let hits = 0;
        for (let a = 1; a <= 4; a++) {
          for (let b = 1; b <= 4 - a; b++) {
            const u = a / 5.5, v = b / 5.5;
            const wx = px + (cx - px) * u + (ox - px) * v;
            const wz = pz + (cz - pz) * u + (oz - pz) * v;
            const ix = Math.floor((wx - fGrid.x0) / fGrid.cellM);
            const iz = Math.floor((wz - fGrid.z0) / fGrid.cellM);
            if (ix >= 0 && ix < fGrid.nx && iz >= 0 && iz < fGrid.nz && fGrid.occ[iz * fGrid.nx + ix]) hits++;
          }
        }
        if (hits >= 3) {
          add('FURNITURE_PLAN', 'WARN', `Furniture intrudes into swing arc of ${d.name} (${hits} interior samples hit)`, { level: lv.id, id: `swing_clr_${d.name}` });
        }
      }
    }

    // Emit Plan, RCP & Furniture Plan SVGs for Gate 4 direct overlay!
    const planSvg = path.join(args.out, `plan_${lv.id}.svg`);
    const rcpSvg = path.join(args.out, `rcp_${lv.id}.svg`);
    const furnSvg = path.join(args.out, `plan_${lv.id}_furniture.svg`);
    writePlanSvg(planSvg, lv, segs, glassSegs, doorFindings, bfs, gapMarkers, lvWalls, lvRooms, args.wallColor);
    writeRcpSvg(rcpSvg, lv, segs, downGrid, fixtureFindings, coveRects);
    if (furnTris.length > 0) {
      writeFurniturePlanSvg(furnSvg, lv, segs, glassSegs, doorFindings, fGrid, furnBoxes, unlistedClusters);
    }
    levelOutputs.push({ level: lv.id, planSvg, rcpSvg, furnSvg: furnTris.length > 0 ? furnSvg : null, boundsXZ: lv.boundsXZ, cutSegs: segs.length, doors: lvDoors.length });
  }

  // ---- CHECK 8: STAIR DETAIL CONTRACT (risers, treads, ΔFFE, headroom) ----
  for (const st of (manifest.stairs || [])) {
    const sumR = (st.flights || []).reduce((a, f) => a + f.risers, 0);
    const dY = st.endY - st.startY;
    if (Math.abs(sumR * st.riserH - dY) > tol.stairDeltaFfeTolM) {
      add('STAIR_DETAIL', 'FAIL', `Stair ${st.id} (${st.detailRef}): ${sumR}x${st.riserH.toFixed(4)}m != ΔFFE ${dY.toFixed(4)}m`, { id: st.id });
    }
    for (const fl of (st.flights || [])) {
      const [sx, sz] = fl.startXZ;
      const [dx, dz] = fl.dirXZ;
      const dl = Math.hypot(dx, dz) || 1;
      const ux = dx/dl, uz = dz/dl;
      const observedYs = [];
      let minHead = Infinity;
      const runLen = (fl.treads || fl.risers) * st.treadD;
      for (let d = 0.04; d < runLen; d += 0.04) {
        const px = sx + ux * d, pz = sz + uz * d;
        const expY = fl.startY + (d / runLen) * (fl.endY - fl.startY);
        let treadY = -Infinity;
        for (const t of upGrid.at(px, pz)) {
          if (t.maxY < fl.startY - 0.1 || t.minY > fl.endY + 0.15) continue;
          const hy = pointInTriXZ(px, pz, t);
          if (hy != null && Math.abs(hy - expY) < 0.40 && hy > treadY) treadY = hy;
        }
        if (Number.isFinite(treadY)) {
          if (!observedYs.length || Math.abs(treadY - observedYs[observedYs.length-1]) > 0.04) observedYs.push(+treadY.toFixed(3));
          // Vertical headroom probe above this tread!
          let ovY = Infinity;
          for (const ct of downGrid.at(px, pz)) {
            if (ct.maxY <= treadY + 0.15) continue;
            const hy = pointInTriXZ(px, pz, ct);
            if (hy != null && hy > treadY + 0.15 && hy < ovY) ovY = hy;
          }
          if (Number.isFinite(ovY)) minHead = Math.min(minHead, ovY - treadY);
        }
      }
      const issues = [];
      if (observedYs.length < fl.risers - 1) issues.push(`detected only ${observedYs.length} distinct step elevations vs expected ${fl.risers} risers`);
      if (Number.isFinite(minHead) && minHead < tol.stairMinHeadroomM) issues.push(`headroom ${minHead.toFixed(2)}m < ${(tol.stairMinHeadroomM).toFixed(2)}m (6'-8")!`);
      add('STAIR_DETAIL', issues.length ? 'FAIL' : 'PASS',
        `Stair ${st.id}/${fl.name} (${st.detailRef}): steps=${observedYs.length}/${fl.risers} minHeadroom=${Number.isFinite(minHead)?minHead.toFixed(2)+'m':'open'}` +
        (issues.length ? ` — ${issues.join('; ')}` : ' — OK'),
        { id: `${st.id}_${fl.name}` });
    }
  }

  // ---- CHECK 11: SITE SOLAR ORIENTATION (studio.json, viewer HTML, or GLB extras.xr.solar) ----
  if (manifest.siteSolar) {
    const ss = manifest.siteSolar;
    const mDir = args.manifest ? path.dirname(path.resolve(args.manifest)) : null;
    const resolveRel = (p) => {
      if (!p) return [];
      const out = [];
      if (mDir) {
        out.push(path.resolve(mDir, p));
        out.push(path.resolve(mDir, '..', p));
      }
      out.push(path.resolve(p));
      return out;
    };
    const explicitList = [
      args.studioConfig ? { flag: '--studio-config', val: args.studioConfig } : null,
      args.viewer ? { flag: '--viewer', val: args.viewer } : null,
    ].filter(Boolean);
    const hasExplicit = explicitList.length > 0;
    let vPath = null;
    for (const ex of explicitList) {
      const resolvedExplicit = path.resolve(ex.val);
      if (!isRegularFile(resolvedExplicit)) {
        add('SITE_SOLAR', 'FAIL', `Explicit ${ex.flag} file not found: ${ex.val}`, { id: `site_solar_missing_${ex.flag.replace(/^-+/, '')}` });
      } else if (!vPath) {
        vPath = resolvedExplicit;
      }
    }
    if (!hasExplicit) {
      const candidates = [
        ...resolveRel(ss.studioConfigPath),
        ...resolveRel(ss.viewerHtmlPath),
        mDir ? path.join(mDir, 'studio.json') : null,
        mDir ? path.resolve(mDir, '..', 'studio.json') : null,
      ].filter(Boolean);
      vPath = candidates.find((p) => isRegularFile(p)) || null;
    }
    const activeScene = sceneData.gltf?.scenes?.[sceneData.gltf?.scene || 0];
    const glbSolar = activeScene?.extras?.xr?.solar || sceneData.gltf?.asset?.extras?.xr?.solar || null;
    // Match Studio's strict numeric check for JSON/GLB solar fields (strings are ignored by Studio).
    const readJsonNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
    const readHtmlNum = (v) => (typeof v === 'string' && v.trim() !== '' ? Number(v.trim()) : NaN);

    let solarSource = null;
    let nyVal = NaN, latVal = NaN, lonVal = NaN, tzVal = NaN;
    let nyStr = null, latStr = null, lonStr = null, tzStr = null, cutStr = null;
    let hasExplicitTzKey = false;
    let hasDynamicTz = false;
    let isJsonOrGlb = false;

    const assignJsonSolar = (s, src) => {
      solarSource = src;
      if (s.northYawDeg !== undefined || s.northYaw !== undefined) {
        const rawNy = s.northYawDeg !== undefined ? s.northYawDeg : s.northYaw;
        nyStr = JSON.stringify(rawNy); nyVal = readJsonNum(rawNy);
      }
      if (s.latitude !== undefined) { latStr = JSON.stringify(s.latitude); latVal = readJsonNum(s.latitude); }
      if (s.longitude !== undefined) { lonStr = JSON.stringify(s.longitude); lonVal = readJsonNum(s.longitude); }
      if (s.tzOffsetHours !== undefined || s.tz !== undefined) {
        hasExplicitTzKey = true;
        const rawTz = s.tzOffsetHours !== undefined ? s.tzOffsetHours : s.tz;
        tzStr = JSON.stringify(rawTz); tzVal = readJsonNum(rawTz);
      }
      hasDynamicTz = true;
    };

    if (vPath && /\.json$/i.test(vPath)) {
      isJsonOrGlb = true;
      let parsed = undefined;
      let parseOk = false;
      try {
        parsed = JSON.parse(fs.readFileSync(vPath, 'utf8'));
        parseOk = true;
      } catch (err) {
        add('SITE_SOLAR', 'FAIL', `Failed to parse ${path.basename(vPath)}: ${err.message}`, { id: 'site_solar_parse' });
      }
      if (parseOk) {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          add('SITE_SOLAR', 'FAIL', `Expected JSON object in ${path.basename(vPath)}`, { id: 'site_solar_type' });
        } else {
          const viewerObj = parsed.viewer && typeof parsed.viewer === 'object' && !Array.isArray(parsed.viewer) ? parsed.viewer : {};
          const s = (viewerObj.solar && typeof viewerObj.solar === 'object' && !Array.isArray(viewerObj.solar)) ? viewerObj.solar
            : (parsed.solar && typeof parsed.solar === 'object' && !Array.isArray(parsed.solar) ? parsed.solar : null);
          if (!s) {
            add('SITE_SOLAR', 'FAIL', `No viewer.solar (or solar) object found in ${path.basename(vPath)}`, { id: 'site_solar_tag' });
          } else {
            assignJsonSolar(s, path.basename(vPath));
            if (viewerObj.cutaway != null) cutStr = String(viewerObj.cutaway).trim().toLowerCase();
          }
        }
      }
    } else if (vPath) {
      const htmlRaw = fs.readFileSync(vPath, 'utf8');
      const html = htmlRaw.replace(/<!--[\s\S]*?-->/g, '');
      const tagM = html.match(/<three-live(?:\s+([\s\S]*?))?>/i);
      if (!tagM) {
        add('SITE_SOLAR', 'FAIL', `No <three-live> element found in ${path.basename(vPath)}`, { id: 'site_solar_tag' });
      } else {
        solarSource = path.basename(vPath);
        const attrs = tagM[1] || '';
        const getAttr = (k) => {
          const m = attrs.match(new RegExp(`(?:^|\\s)${k}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
          if (!m) return null;
          const val = (m[1] !== undefined ? m[1] : m[2]).trim();
          return val;
        };
        const rawNy = getAttr('north-yaw');
        if (rawNy !== null) { nyStr = rawNy === '' ? '""' : rawNy; nyVal = readHtmlNum(rawNy); }
        const rawLat = getAttr('solar-latitude');
        if (rawLat !== null) { latStr = rawLat === '' ? '""' : rawLat; latVal = readHtmlNum(rawLat); }
        const rawLon = getAttr('solar-longitude');
        if (rawLon !== null) { lonStr = rawLon === '' ? '""' : rawLon; lonVal = readHtmlNum(rawLon); }
        const rawTz = getAttr('solar-tz');
        if (rawTz !== null) { hasExplicitTzKey = true; tzStr = rawTz === '' ? '""' : rawTz; tzVal = readHtmlNum(rawTz); }
        const rawCut = getAttr('cutaway');
        if (rawCut !== null) cutStr = rawCut.toLowerCase();
        hasDynamicTz = /setAttribute\s*\(\s*['"]solar-tz['"]/i.test(html) || /\bsolarTz\s*=/i.test(html);
      }
    } else if (!hasExplicit && glbSolar && typeof glbSolar === 'object' && !Array.isArray(glbSolar)) {
      isJsonOrGlb = true;
      assignJsonSolar(glbSolar, `${path.basename(args.glb)} extras.xr.solar`);
    } else if (!hasExplicit) {
      add('SITE_SOLAR', 'WARN', `No studio.json, viewer HTML, or GLB extras.xr.solar found (${ss.studioConfigPath || ss.viewerHtmlPath || '--studio-config'}); skipping solar check`, { id: 'site_solar_viewer' });
    }

    if (solarSource) {
      const tolDeg = ss.northYawTolDeg ?? 2.0;
      if (Number.isFinite(ss.northYawDeg)) {
        const diff = Number.isFinite(nyVal) ? Math.abs((((((nyVal - ss.northYawDeg) % 360) + 540) % 360) - 180)) : Infinity;
        add('SITE_SOLAR', diff <= tolDeg ? 'PASS' : 'FAIL',
          `[${solarSource}] north-yaw=${nyStr ?? 'MISSING'} vs manifest ${ss.northYawDeg}° (${ss.sheetRef || ''}, front=${ss.frontBearing || '?'}; diff=${Number.isFinite(diff) ? diff.toFixed(2) + '°' : 'n/a'})`,
          { id: 'site_solar_north_yaw' });
      }
      if (Number.isFinite(ss.latitudeDeg)) {
        const ok = Number.isFinite(latVal) && Math.abs(latVal - ss.latitudeDeg) <= 0.5;
        add('SITE_SOLAR', ok ? 'PASS' : 'FAIL',
          `[${solarSource}] solar-latitude=${latStr ?? 'MISSING'} vs manifest ${ss.latitudeDeg}°`,
          { id: 'site_solar_lat' });
      }
      if (Number.isFinite(ss.longitudeDeg)) {
        const ok = Number.isFinite(lonVal) && Math.abs(lonVal - ss.longitudeDeg) <= 0.5;
        add('SITE_SOLAR', ok ? 'PASS' : 'FAIL',
          `[${solarSource}] solar-longitude=${lonStr ?? 'MISSING'} vs manifest ${ss.longitudeDeg}°`,
          { id: 'site_solar_lon' });
      }
      if (Number.isFinite(ss.tzOffsetHours) || Number.isFinite(ss.longitudeDeg)) {
        if (hasExplicitTzKey) {
          let ok, detail;
          if (Number.isFinite(ss.tzOffsetHours)) {
            ok = Number.isFinite(tzVal) && Math.abs(tzVal - ss.tzOffsetHours) <= 1.0;
            detail = `[${solarSource}] solar-tz=${tzStr} vs manifest UTC${ss.tzOffsetHours >= 0 ? '+' : ''}${ss.tzOffsetHours}${hasDynamicTz && !isJsonOrGlb ? ' (+ dynamic DST sync)' : ''}`;
          } else {
            const approxTz = ss.longitudeDeg / 15;
            ok = Number.isFinite(tzVal) && tzVal >= -12 && tzVal <= 14 && Math.abs(tzVal - approxTz) <= 3.0;
            detail = `[${solarSource}] solar-tz=${tzStr} (expected ~${approxTz.toFixed(1)}h ±3h for lon ${ss.longitudeDeg}°${hasDynamicTz && !isJsonOrGlb ? ', + dynamic DST sync' : ''})`;
          }
          add('SITE_SOLAR', ok ? 'PASS' : 'FAIL', detail, { id: 'site_solar_tz' });
        } else if (hasDynamicTz) {
          add('SITE_SOLAR', 'PASS',
            `[${solarSource}] solar-tz=${isJsonOrGlb ? 'viewer local-tz default' : "dynamic (setAttribute('solar-tz', ...))"}${Number.isFinite(ss.tzOffsetHours) ? `, manifest UTC${ss.tzOffsetHours >= 0 ? '+' : ''}${ss.tzOffsetHours}` : ''}`,
            { id: 'site_solar_tz' });
        } else {
          add('SITE_SOLAR', 'FAIL',
            `[${solarSource}] solar-tz=MISSING (set static solar-tz or dynamic setAttribute('solar-tz', ...) for local solar clock alignment)`,
            { id: 'site_solar_tz' });
        }
      }
      if (ss.requireCutawayOff) {
        add('SITE_SOLAR', cutStr === 'off' ? 'PASS' : 'FAIL',
          `[${solarSource}] cutaway=${cutStr ?? 'default(auto)'} (require cutaway="off" so glazing passes direct sunlight into interiors)`,
          { id: 'site_solar_cutaway' });
      }
    }
  }

  // ---- CHECKS 12 & 13: SITE GRADING & LANDSCAPING + site_plan.svg ----
  let sitePlanSvg = null;
  const siteCtx = runSiteAudit(siteTris, siteTrees, extFixtures, archTris, levels, manifest, tol, add);
  if (siteCtx) {
    sitePlanSvg = path.join(args.out, 'site_plan.svg');
    const f1Cut = levels.length > 0 ? sliceTrisAtY(archTris, levels[0].planCutY, true) : [];
    writeSitePlanSvg(sitePlanSvg, siteCtx, f1Cut, siteTrees, extFixtures);
  }

  // ---- EMIT SECTION SVGs (manifest.sections + CLI --section) ----
  const allSections = [...(manifest.sections || [])];
  for (const raw of args.sections) {
    const [id, axis, cStr, uStr, vStr] = raw.split(':');
    const [u0, u1] = uStr.split(',').map(Number);
    const [v0, v1] = vStr.split(',').map(Number);
    allSections.push({ id, axis, coord: Number(cStr), uRange: [u0, u1], vRange: [v0, v1], datumY: levels.flatMap((l) => [l.ffeY, l.ceilingY]) });
  }
  const sectionOutputs = [];
  for (const sec of allSections) {
    const segs = sliceTrisAtVerticalPlane(archTris, sec.axis, sec.coord);
    const siteSegs = sec.includeSite ? sliceTrisAtVerticalPlane(siteTris, sec.axis, sec.coord) : [];
    const sp = path.join(args.out, `section_${sec.id}.svg`);
    writeSectionSvg(sp, sec, segs, siteSegs);
    sectionOutputs.push({ id: sec.id, svg: sp, segs: segs.length, siteSegs: siteSegs.length });
  }

  // ---- WRITE JSON + MARKDOWN REPORTS ----
  const counts = {
    FAIL: findings.filter((f) => f.status === 'FAIL').length,
    WARN: findings.filter((f) => f.status === 'WARN').length,
    PASS: findings.filter((f) => f.status === 'PASS').length,
  };
  const report = {
    timestamp: new Date().toISOString(),
    glb: path.resolve(args.glb),
    mode: isStrict ? 'strict-manifest' : 'auto-discovery',
    manifest: args.manifest ? path.resolve(args.manifest) : null,
    meshStats,
    levels,
    summary: counts,
    outputs: { levels: levelOutputs, sitePlanSvg, sections: sectionOutputs },
    findings,
  };
  fs.writeFileSync(path.join(args.out, 'audit_report.json'), JSON.stringify(report, null, 2));

  const md = [
    `# Architectural GLB Audit Report`,
    `- **GLB:** \`${path.basename(args.glb)}\` | **Mode:** \`${report.mode}\` | **Tris:** ${meshStats.totalTris.toLocaleString()} (${meshStats.archTris.toLocaleString()} structural, ${meshStats.siteTris.toLocaleString()} site)`,
    `- **Result:** **${counts.FAIL} FAIL** · **${counts.WARN} WARN** · **${counts.PASS} PASS**`,
    `- **Generated SVGs:** ${levelOutputs.map((l) => `\`plan_${l.level}.svg\`, \`rcp_${l.level}.svg\`${l.furnSvg ? `, \`plan_${l.level}_furniture.svg\`` : ''}`).join(', ')}${sitePlanSvg ? ', `site_plan.svg`' : ''}${sectionOutputs.length ? ', ' + sectionOutputs.map((s) => `\`section_${s.id}.svg\``).join(', ') : ''}`,
    ``,
    `## Failures & Warnings`,
  ];
  for (const f of findings.filter((x) => x.status !== 'PASS')) {
    md.push(`- **[${f.status}] \`${f.check}\`**${f.level ? ` (${f.level})` : ''}: ${f.detail}`);
  }
  if (counts.FAIL === 0 && counts.WARN === 0) md.push(`- None! All checks clean.`);
  md.push(``, `## Passing Checks (${counts.PASS})`);
  for (const f of findings.filter((x) => x.status === 'PASS')) {
    md.push(`- [PASS] \`${f.check}\`${f.level ? ` (${f.level})` : ''}: ${f.detail}`);
  }
  fs.writeFileSync(path.join(args.out, 'audit_report.md'), md.join('\n') + '\n');

  // Concise stdout summary
  console.log(`=== CD GLB Audit (${report.mode}): ${counts.FAIL} FAIL | ${counts.WARN} WARN | ${counts.PASS} PASS ===`);
  console.log(`Levels: ${levels.map((l) => `${l.id}(FFE=${l.ffeY},CLG=${l.ceilingY})`).join(', ')} | Doors: ${doors.length} | Fixtures: ${fixtures.length} | CoveMarkers: ${coveMarkers.length}`);
  for (const f of findings.filter((x) => x.status === 'FAIL')) console.log(`  FAIL [${f.check}] ${f.detail}`);
  for (const f of findings.filter((x) => x.status === 'WARN')) console.log(`  WARN [${f.check}] ${f.detail}`);
  console.log(`Wrote report + SVGs -> ${args.out}`);
  if (args.failOnError && counts.FAIL > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(2); });
