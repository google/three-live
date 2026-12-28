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

//! Optional warm Node.js (V8) JavaScript engine backend for trusted local CLI/MCP authoring.
//!
//! # Security model
//! - **`--engine boa` (default):** In-process, zero-dependency pure-Rust Boa VM with preemptive
//!   opcode-level deadlines, loop-iteration/recursion/stack caps, and `HostHooks` allocation caps.
//!   Use `boa` for untrusted scripts; mobile FFI/JNI entry points are permanently pinned to `boa`.
//! - **`--engine node`:** Spawns a persistent local `node` subprocess executing the already-embedded
//!   `three-author-engine.min.js` bundle inside a hardened `node:vm` context (no `process`,
//!   `require`, `fs`, `child_process`, or `fetch`, WebAssembly disabled, `installSandboxHardening`
//!   enforced, and Node's `--permission` flag with zero `--allow-*` grants enabled automatically
//!   when supported by the installed Node version). Because `node:vm` is not a full security
//!   boundary against hostile code, reserve `--engine node` for trusted local authoring loops
//!   where V8 JIT speed matters.
//!
//! Note: `CompilerLimits::loop_iteration_limit` is Boa-specific. Under `--engine node`, runaway
//! loops are stopped by `execution_ceiling_ms` (both V8's `vm` timeout and a hard Rust wall-clock
//! watchdog that issues `SIGKILL` and respawns a clean worker on the next request).

use crate::constants::{active_limits, active_node_bin, CompilerLimits};
use crate::engine::{
    finite_or, unit_quaternion, UsdzAoOptions, EMBEDDED_THREE_AUTHOR_ENGINE_JS,
    MAX_INTERACTIVITY_JSON_BYTES, MAX_XR_JSON_BYTES, TIME_VARYING_PROBE_JS,
};
use crate::scene::{
    CameraConfig, Diagnostic, Light3D, LightShadowConfig, Material3D, Mesh3D, MeshMaterialGroup,
    NodeShadowConfig, SceneGraph, SceneNode,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Extra wall-clock slack above the JS ceiling before Rust forcibly kills the Node worker,
/// giving V8's internal `vm.runInContext({ timeout })` a chance to format a clean error first.
const WATCHDOG_IPC_SLACK_MS: u64 = 1_500;
/// Maximum time allowed for spawning Node and evaluating the embedded authoring bundle once.
const INIT_TIMEOUT_MS: u64 = 20_000;
/// Maximum bytes retained from worker stderr for crash diagnostics.
const MAX_STDERR_TAIL: usize = 8 * 1024;
/// Hard ceiling on single IPC frame header/binary size when validating responses.
const MIN_HEADER_CAP_BYTES: usize = 16 * 1024 * 1024;
const MIN_BIN_CAP_BYTES: usize = 32 * 1024 * 1024;

/// Self-contained persistent Node.js worker script communicating via length-prefixed binary frames
/// over stdin/stdout: `[u32 LE headerLen][UTF-8 JSON header][u32 LE binLen][raw binary payload]`.
///
/// Stdout is strictly reserved for protocol frames so `three-live-cli mcp` stdio is never polluted.
const NODE_WORKER_JS: &str = r#"'use strict';
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const protoOut = process.stdout;

function writeFrame(headerObj, binBuf) {
  const hBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const bBuf = binBuf && binBuf.byteLength > 0
    ? (Buffer.isBuffer(binBuf) ? binBuf : Buffer.from(binBuf.buffer, binBuf.byteOffset, binBuf.byteLength))
    : Buffer.alloc(0);
  const hLen = Buffer.allocUnsafe(4);
  hLen.writeUInt32LE(hBuf.byteLength, 0);
  const bLen = Buffer.allocUnsafe(4);
  bLen.writeUInt32LE(bBuf.byteLength, 0);
  protoOut.write(hLen);
  protoOut.write(hBuf);
  protoOut.write(bLen);
  if (bBuf.byteLength > 0) protoOut.write(bBuf);
}

// Standard ES intrinsics bound lexically on Node < 22.8 (where `vm.constants.DONT_CONTEXTIFY`
// is unavailable), bypassing V8's C++ NamedPropertyInterceptor on every `Math.*` / TypedArray
// lookup inside hot procedural texture and geometry loops (~50-90x speedup on Node 20).
const FAST_INTRINSICS =
  'Math,Object,Array,Float32Array,Float64Array,Uint8Array,Uint16Array,Uint32Array,' +
  'Int8Array,Int16Array,Int32Array,Uint8ClampedArray,ArrayBuffer,DataView,' +
  'Number,String,Boolean,JSON,Map,Set,WeakMap,WeakSet,RegExp,Date,' +
  'Error,TypeError,RangeError,SyntaxError,Symbol,Reflect,Proxy,Promise,' +
  'isNaN,isFinite,parseInt,parseFloat';

let ctx = null;
let ctxGlobal = null;
let useDontContextify = false;
let InnerU8 = null;
let setLimitsFn = null;
let setDeferredAoFn = null;
let takeDeferredAoFn = null;
let setProcTexFn = null;
let wrapIsolatedScript = null;
let scrubGlobals = null;
let extractRawScript = null;
let serializeGlbScript = null;
let serializeGlbDeferScript = null;
let serializeGlbNoBakeScript = null;
let serializeGlbNoBakeDeferScript = null;
let probeScript = null;
let packToken = 0;
let packEntries = new Map();
let reqLookups = [];
let reqSeenKeys = new Set();

function formatJsError(err) {
  if (!err) return 'Unknown JS error';
  const msg = (typeof err === 'object' && err !== null)
    ? (err.name && err.message && !String(err.message).startsWith(err.name)
        ? `${err.name}: ${err.message}`
        : String(err.message || err))
    : String(err);
  const stack = (typeof err === 'object' && err !== null && typeof err.stack === 'string') ? err.stack : '';
  const m = stack.match(/scene\.js:(\d+):(\d+)/);
  if (m && !/line\s+\d+/i.test(msg)) {
    return `${msg} at line ${m[1]}, col ${m[2]}`;
  }
  return msg;
}

function isTimeoutError(err) {
  return !!(err && typeof err === 'object' && (
    err.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ||
    String(err.message || '').includes('Script execution timed out')
  ));
}

function packScenes(rawScenes) {
  const chunks = [];
  let offset = 0;

  function align4() {
    const rem = offset & 3;
    if (rem !== 0) {
      const pad = 4 - rem;
      chunks.push(Buffer.alloc(pad));
      offset += pad;
    }
  }

  function pushF32(val) {
    if (!val || typeof val.length !== 'number' || val.length === 0) return null;
    align4();
    let buf;
    if (val instanceof Float32Array || (val.constructor && val.constructor.name === 'Float32Array' && val.buffer)) {
      buf = Buffer.from(val.buffer, val.byteOffset, val.byteLength);
    } else {
      const tmp = new Float32Array(val.length);
      for (let i = 0; i < val.length; i++) {
        const n = Number(val[i]);
        tmp[i] = Number.isFinite(n) ? n : 0;
      }
      buf = Buffer.from(tmp.buffer, tmp.byteOffset, tmp.byteLength);
    }
    const o = offset;
    const n = val.length;
    chunks.push(buf);
    offset += buf.byteLength;
    return [o, n];
  }

  function pushU32(val) {
    if (!val || typeof val.length !== 'number' || val.length === 0) return null;
    align4();
    let buf;
    if (val instanceof Uint32Array || (val.constructor && val.constructor.name === 'Uint32Array' && val.buffer)) {
      buf = Buffer.from(val.buffer, val.byteOffset, val.byteLength);
    } else {
      const tmp = new Uint32Array(val.length);
      for (let i = 0; i < val.length; i++) {
        const n = Number(val[i]);
        if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) {
          throw new Error(`Invalid index value at ${i}: ${val[i]}`);
        }
        tmp[i] = n >>> 0;
      }
      buf = Buffer.from(tmp.buffer, tmp.byteOffset, tmp.byteLength);
    }
    const o = offset;
    const n = val.length;
    chunks.push(buf);
    offset += buf.byteLength;
    return [o, n];
  }

  function numArr(v) {
    if (!v || typeof v.length !== 'number') return null;
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = Number(v[i]);
    return out;
  }

  const packed = rawScenes.map((raw) => {
    const meshes = Array.isArray(raw.meshes) ? raw.meshes.map((m) => ({
      name: typeof m.name === 'string' ? m.name : null,
      pos: numArr(m.pos),
      scale: numArr(m.scale),
      raw_positions: pushF32(m.raw_positions),
      raw_normals: pushF32(m.raw_normals),
      raw_uvs: pushF32(m.raw_uvs),
      raw_uvs1: pushF32(m.raw_uvs1),
      raw_colors: pushF32(m.raw_colors),
      raw_indices: pushU32(m.raw_indices),
      raw_groups: pushU32(m.raw_groups),
      material_index: typeof m.material_index === 'number' ? m.material_index : null,
      xr_traits_json: typeof m.xr_traits_json === 'string' ? m.xr_traits_json : null,
      xr_normalized_json: typeof m.xr_normalized_json === 'string' ? m.xr_normalized_json : null,
      xr_scenecore_json: typeof m.xr_scenecore_json === 'string' ? m.xr_scenecore_json : null,
      xr_hubs_json: typeof m.xr_hubs_json === 'string' ? m.xr_hubs_json : null,
      variant_mappings_json: typeof m.variant_mappings_json === 'string' ? m.variant_mappings_json : null,
    })) : [];

    const materials = Array.isArray(raw.materials) ? raw.materials.map((m) => ({
      name: typeof m.name === 'string' ? m.name : null,
      base_color: numArr(m.base_color),
      metallic: typeof m.metallic === 'number' ? m.metallic : null,
      roughness: typeof m.roughness === 'number' ? m.roughness : null,
      double_sided: typeof m.double_sided === 'boolean' ? m.double_sided : null,
      base_color_texture: typeof m.base_color_texture === 'string' ? m.base_color_texture : null,
      base_color_tex_coord: typeof m.base_color_tex_coord === 'number' ? m.base_color_tex_coord : null,
      metallic_roughness_texture: typeof m.metallic_roughness_texture === 'string' ? m.metallic_roughness_texture : null,
      metallic_roughness_tex_coord: typeof m.metallic_roughness_tex_coord === 'number' ? m.metallic_roughness_tex_coord : null,
      normal_texture: typeof m.normal_texture === 'string' ? m.normal_texture : null,
      normal_tex_coord: typeof m.normal_tex_coord === 'number' ? m.normal_tex_coord : null,
      normal_scale: typeof m.normal_scale === 'number' ? m.normal_scale : null,
      emissive_factor: numArr(m.emissive_factor),
      emissive_texture: typeof m.emissive_texture === 'string' ? m.emissive_texture : null,
      emissive_tex_coord: typeof m.emissive_tex_coord === 'number' ? m.emissive_tex_coord : null,
      occlusion_texture: typeof m.occlusion_texture === 'string' ? m.occlusion_texture : null,
      occlusion_tex_coord: typeof m.occlusion_tex_coord === 'number' ? m.occlusion_tex_coord : null,
      occlusion_strength: typeof m.occlusion_strength === 'number' ? m.occlusion_strength : null,
      lightmap_texture: typeof m.lightmap_texture === 'string' ? m.lightmap_texture : null,
      lightmap_tex_coord: typeof m.lightmap_tex_coord === 'number' ? m.lightmap_tex_coord : null,
      lightmap_intensity: typeof m.lightmap_intensity === 'number' ? m.lightmap_intensity : null,
      lightmap_role: typeof m.lightmap_role === 'string' ? m.lightmap_role : null,
      lightmap_moods_json: typeof m.lightmap_moods_json === 'string' ? m.lightmap_moods_json : null,
      clearcoat: typeof m.clearcoat === 'number' ? m.clearcoat : null,
      clearcoat_roughness: typeof m.clearcoat_roughness === 'number' ? m.clearcoat_roughness : null,
      transmission: typeof m.transmission === 'number' ? m.transmission : null,
      ior: typeof m.ior === 'number' ? m.ior : null,
      thickness: typeof m.thickness === 'number' ? m.thickness : null,
      alpha_blend: typeof m.alpha_blend === 'boolean' ? m.alpha_blend : null,
      alpha_mask: typeof m.alpha_mask === 'boolean' ? m.alpha_mask : null,
      alpha_cutoff: typeof m.alpha_cutoff === 'number' ? m.alpha_cutoff : null,
      env_map_intensity: typeof m.env_map_intensity === 'number' && Number.isFinite(m.env_map_intensity) ? m.env_map_intensity : null,
      tsl_json: typeof m.tsl_json === 'string' ? m.tsl_json : null,
    })) : [];

    const lights = Array.isArray(raw.lights) ? raw.lights.map((l) => ({
      light_type: typeof l.light_type === 'string' ? l.light_type : null,
      color: numArr(l.color),
      ground_color: l.ground_color == null ? null : numArr(l.ground_color),
      intensity: typeof l.intensity === 'number' ? l.intensity : null,
      position: numArr(l.position),
      direction: l.direction == null ? null : numArr(l.direction),
      range: typeof l.range === 'number' ? l.range : null,
      inner_cone_angle: typeof l.inner_cone_angle === 'number' ? l.inner_cone_angle : null,
      outer_cone_angle: typeof l.outer_cone_angle === 'number' ? l.outer_cone_angle : null,
      node_index: typeof l.node_index === 'number' ? l.node_index : null,
      decay: typeof l.decay === 'number' && Number.isFinite(l.decay) && l.decay >= 0 ? l.decay : null,
      role: typeof l.role === 'string' ? l.role : null,
      moods_json: typeof l.moods_json === 'string' ? l.moods_json : null,
      shadow: l.shadow && typeof l.shadow === 'object' ? {
        cast: Boolean(l.shadow.cast),
        map_size: typeof l.shadow.map_size === 'number' ? l.shadow.map_size : (typeof l.shadow.mapSize === 'number' ? l.shadow.mapSize : null),
        bias: typeof l.shadow.bias === 'number' ? l.shadow.bias : null,
        normal_bias: typeof l.shadow.normal_bias === 'number' ? l.shadow.normal_bias : (typeof l.shadow.normalBias === 'number' ? l.shadow.normalBias : null),
        radius: typeof l.shadow.radius === 'number' ? l.shadow.radius : null,
        light_size: typeof l.shadow.light_size === 'number' ? l.shadow.light_size : (typeof l.shadow.lightSize === 'number' ? l.shadow.lightSize : null),
      } : null,
    })) : [];

    const camera = raw.camera && typeof raw.camera === 'object' ? {
      fov: typeof raw.camera.fov === 'number' ? raw.camera.fov : null,
      position: numArr(raw.camera.position),
      target: numArr(raw.camera.target),
    } : null;

    const nodes = Array.isArray(raw.nodes) ? raw.nodes.map((n) => ({
      name: typeof n.name === 'string' ? n.name : null,
      parent: typeof n.parent === 'number' ? n.parent : null,
      mesh: typeof n.mesh === 'number' ? n.mesh : null,
      translation: numArr(n.translation),
      rotation: numArr(n.rotation),
      scale: numArr(n.scale),
      xr_traits_json: typeof n.xr_traits_json === 'string' ? n.xr_traits_json : null,
      asset_json: typeof n.asset_json === 'string' ? n.asset_json : null,
      xr_normalized_json: typeof n.xr_normalized_json === 'string' ? n.xr_normalized_json : null,
      xr_scenecore_json: typeof n.xr_scenecore_json === 'string' ? n.xr_scenecore_json : null,
      xr_hubs_json: typeof n.xr_hubs_json === 'string' ? n.xr_hubs_json : null,
      instance_matrices: pushF32(n.instance_matrices),
      instance_colors: pushF32(n.instance_colors),
      interactivity_events_json: typeof n.interactivity_events_json === 'string' ? n.interactivity_events_json : null,
      interactivity_raw_json: typeof n.interactivity_raw_json === 'string' ? n.interactivity_raw_json : null,
      visible: typeof n.visible === 'boolean' ? n.visible : null,
      ao_target: Boolean(n.ao_target),
      cast_shadow: typeof n.cast_shadow === 'boolean' ? n.cast_shadow : (typeof n.shadow_cast === 'boolean' ? n.shadow_cast : null),
      receive_shadow: typeof n.receive_shadow === 'boolean' ? n.receive_shadow : (typeof n.shadow_receive === 'boolean' ? n.shadow_receive : null),
    })) : [];

    return {
      meshes,
      materials,
      lights,
      camera,
      interactivity_json: typeof raw.interactivity_json === 'string' ? raw.interactivity_json : null,
      variants_json: typeof raw.variants_json === 'string' ? raw.variants_json : null,
      moods_json: typeof raw.moods_json === 'string' ? raw.moods_json : null,
      env_xr_json: typeof raw.env_xr_json === 'string' ? raw.env_xr_json : null,
      diagnostics_json: typeof raw.diagnostics_json === 'string' ? raw.diagnostics_json : null,
      nodes,
    };
  });

  return { scenes: packed, bin: chunks.length > 0 ? Buffer.concat(chunks, offset) : Buffer.alloc(0) };
}

function remainingMs(t0, ceilingMs, ceilingName) {
  const elapsed = performance.now() - t0;
  const rem = ceilingMs - elapsed;
  if (rem <= 0) {
    const e = new Error(`3D execution time (${elapsed.toFixed(1)} ms) exceeded ${ceilingName} (${ceilingMs} ms)`);
    e._isCeiling = true;
    throw e;
  }
  return Math.max(1, Math.ceil(rem));
}

function evalIsolated(script, t0, execMs) {
  scrubGlobals();
  reqLookups = [];
  reqSeenKeys = new Set();
  let wrapped;
  try {
    wrapped = wrapIsolatedScript(script);
  } catch (err) {
    throw new Error(`Three.js script error: ${formatJsError(err)}`);
  }
  const code = useDontContextify
    ? wrapped
    : `(function(${FAST_INTRINSICS}){${wrapped}\n})(${FAST_INTRINSICS});`;
  const rem = remainingMs(t0, execMs, 'SECURITY_3D_EXECUTION_CEILING_MS');
  try {
    vm.runInContext(code, ctx, { timeout: rem, filename: 'scene.js' });
  } catch (err) {
    if (isTimeoutError(err)) {
      const elapsed = performance.now() - t0;
      const e = new Error(`3D execution time (${elapsed.toFixed(1)} ms) exceeded SECURITY_3D_EXECUTION_CEILING_MS (${execMs} ms)`);
      e._poisoned = true;
      throw e;
    }
    throw new Error(`Three.js script error: ${formatJsError(err)}`);
  }
}

function safeScrub() {
  try {
    if (scrubGlobals) scrubGlobals();
    return false;
  } catch (_) {
    return true;
  }
}

function toBytesBuffer(val, label) {
  if (val && typeof val.byteLength === 'number' && val.buffer) {
    return Buffer.from(val.buffer, val.byteOffset || 0, val.byteLength);
  }
  if (val instanceof ArrayBuffer || (val && val.constructor && val.constructor.name === 'ArrayBuffer')) {
    return Buffer.from(val);
  }
  throw new Error(`Failed to extract ${label} binary bytes`);
}

function handleRequest(req, bin) {
  const op = req.op;
  if (op === 'init') {
    const bundleLen = Number.isInteger(req.bundleLen) && req.bundleLen >= 0 && req.bundleLen <= bin.byteLength
      ? req.bundleLen
      : bin.byteLength;
    const bundleSource = bin.subarray(0, bundleLen).toString('utf8');
    const silentConsole = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
    const hostBridge = {
      version: 1,
      now: () => performance.now(),
      texturePackToken: () => packToken,
      texturePackLookup: (key, spec) => {
        const entry = packEntries.get(key);
        const hit = !!entry;
        if (!reqSeenKeys.has(key) && spec) {
          reqSeenKeys.add(key);
          reqLookups.push({
            key: String(key),
            prompt: String(spec.prompt || ''),
            size: Number(spec.size || 256),
            seed: Number(spec.seed || 0),
            hit,
          });
        }
        if (!entry) return null;
        const out = new InnerU8(entry.byteLength);
        out.set(entry);
        return out;
      },
    };
    const vmOpts = {
      name: 'three-live-node-sandbox',
      codeGeneration: { strings: true, wasm: false },
      microtaskMode: 'afterEvaluate',
    };
    // Prefer `vm.constants.DONT_CONTEXTIFY` (Node 22.8+) so global lookups hit V8's fast
    // JSGlobalObject directly without a C++ NamedPropertyInterceptor; fall back to a contextified
    // realm with lexically bound ES intrinsics on Node 20.
    useDontContextify = Boolean(vm.constants && vm.constants.DONT_CONTEXTIFY);
    if (useDontContextify) {
      ctx = vm.createContext(vm.constants.DONT_CONTEXTIFY, vmOpts);
      ctxGlobal = vm.runInContext('globalThis', ctx);
      ctxGlobal.console = silentConsole;
      ctxGlobal.__three_live_host__ = hostBridge;
    } else {
      ctx = vm.createContext({ console: silentConsole, __three_live_host__: hostBridge }, vmOpts);
      ctxGlobal = vm.runInContext('globalThis', ctx);
    }
    const initCode = useDontContextify
      ? bundleSource
      : `(function(${FAST_INTRINSICS}){\n${bundleSource}\nif (typeof ThreeEngine !== 'undefined') globalThis.ThreeEngine = ThreeEngine;\n})(${FAST_INTRINSICS});`;
    vm.runInContext(initCode, ctx, { filename: 'three-author-engine.min.js' });
    InnerU8 = ctxGlobal.Uint8Array;
    setLimitsFn = typeof ctxGlobal.__three_live_set_limits__ === 'function' ? ctxGlobal.__three_live_set_limits__ : null;
    setDeferredAoFn = typeof ctxGlobal.__three_live_set_deferred_ao__ === 'function' ? ctxGlobal.__three_live_set_deferred_ao__ : null;
    takeDeferredAoFn = typeof ctxGlobal.__three_live_take_deferred_ao__ === 'function' ? ctxGlobal.__three_live_take_deferred_ao__ : null;
    setProcTexFn = typeof ctxGlobal.__three_live_set_procedural_textures__ === 'function' ? ctxGlobal.__three_live_set_procedural_textures__ : null;
    const te = ctxGlobal.ThreeEngine;
    if (!te || typeof te.installSandboxHardening !== 'function') {
      throw new Error('ThreeEngine is missing from embedded compiler bundle');
    }
    if (Array.isArray(req.extensions)) {
      for (const ext of req.extensions) {
        const extName = String(ext && ext.name ? ext.name : 'extension');
        const off = Number(ext && ext.offset);
        const len = Number(ext && ext.len);
        if (!Number.isInteger(off) || !Number.isInteger(len) || off < bundleLen || len < 0 || off + len > bin.byteLength) {
          throw new Error(`Invalid extension slice bounds for '${extName}'`);
        }
        const extSrc = bin.subarray(off, off + len).toString('utf8');
        const extCode = useDontContextify
          ? `(function(){\n${extSrc}\n})();`
          : `(function(${FAST_INTRINSICS}){\n${extSrc}\n})(${FAST_INTRINSICS});`;
        const safeName = extName.replace(/[^A-Za-z0-9._-]/g, '_');
        const extTimeout = Number.isFinite(req.initTimeoutMs) && req.initTimeoutMs > 0 ? req.initTimeoutMs : 20000;
        try {
          vm.runInContext(extCode, ctx, { filename: `three-live-ext-${safeName}.js`, timeout: extTimeout });
        } catch (err) {
          throw new Error(`Failed to load compiler extension '${extName}': ${formatJsError(err)}`);
        }
      }
    }
    wrapIsolatedScript = te.wrapIsolatedScript.bind(te);
    te.installSandboxHardening({ disableSyncCompile: true });
    scrubGlobals = ctxGlobal.__three_live_scrub_globals__;
    extractRawScript = new vm.Script('__three_live_extract_scene_raw__()');
    serializeGlbScript = new vm.Script('ThreeEngine.serializeCurrentSceneToGLB()');
    serializeGlbDeferScript = new vm.Script("ThreeEngine.serializeCurrentSceneToGLB({ proceduralTextures: 'defer' })");
    serializeGlbNoBakeScript = new vm.Script('ThreeEngine.serializeCurrentSceneToGLB({ bakeAnimations: false })');
    serializeGlbNoBakeDeferScript = new vm.Script("ThreeEngine.serializeCurrentSceneToGLB({ bakeAnimations: false, proceduralTextures: 'defer' })");
    probeScript = new vm.Script(req.timeVaryingProbeJs);
    if (req.limits && setLimitsFn) setLimitsFn(req.limits);
    writeFrame({ ok: true }, null);
    return;
  }

  if (op === 'set_pack') {
    packToken = Number(req.token) || 0;
    packEntries = new Map();
    if (Array.isArray(req.entries)) {
      for (const e of req.entries) {
        const slice = Buffer.from(bin.subarray(e.offset, e.offset + e.len));
        packEntries.set(String(e.key), slice);
      }
    }
    writeFrame({ ok: true }, null);
    return;
  }

  if (!ctx) throw new Error('Node worker not initialized');
  if (req.limits && setLimitsFn) {
    setLimitsFn(req.limits);
  }

  const t0 = performance.now();
  const execMs = Math.max(1, Number(req.execMs) || 1000);
  const transcodeMs = Math.max(1, Number(req.transcodeMs) || 2000);
  let poisoned = false;

  try {
    if (op === 'execute') {
      let deferredAo = null;
      if (setDeferredAoFn) setDeferredAoFn(true);
      try {
        evalIsolated(req.script, t0, execMs);
        deferredAo = takeDeferredAoFn ? takeDeferredAoFn() : null;
      } finally {
        if (setDeferredAoFn) setDeferredAoFn(false);
      }
      const rem = remainingMs(t0, execMs, 'SECURITY_3D_EXECUTION_CEILING_MS');
      let raw;
      try {
        raw = vm.runInContext('__three_live_extract_scene_raw__()', ctx, { timeout: rem });
      } catch (err) {
        if (isTimeoutError(err)) {
          const e = new Error(`3D total execution time (${(performance.now() - t0).toFixed(1)} ms) exceeded SECURITY_3D_EXECUTION_CEILING_MS (${execMs} ms)`);
          e._poisoned = true;
          throw e;
        }
        throw err;
      }
      const elapsed = performance.now() - t0;
      if (elapsed > execMs) {
        throw new Error(`3D total execution time (${elapsed.toFixed(1)} ms) exceeded SECURITY_3D_EXECUTION_CEILING_MS (${execMs} ms)`);
      }
      const packed = packScenes([raw]);
      poisoned = safeScrub();
      writeFrame({ ok: true, scenes: packed.scenes, deferredAo, lookups: reqLookups, poisoned }, packed.bin);
      return;
    }

    if (op === 'execute_time_series_probed') {
      const seriesMs = transcodeMs * 3;
      let deferredAo = null;
      if (setDeferredAoFn) setDeferredAoFn(true);
      try {
        evalIsolated(req.script, t0, execMs);
        deferredAo = takeDeferredAoFn ? takeDeferredAoFn() : null;
      } finally {
        if (setDeferredAoFn) setDeferredAoFn(false);
      }
      let timeVarying;
      try {
        timeVarying = Boolean(probeScript.runInContext(ctx, {
          timeout: remainingMs(t0, seriesMs, 'SECURITY_3D_TRANSCODE_CEILING_MS'),
        }));
      } catch (err) {
        if (isTimeoutError(err)) {
          const e = new Error(`3D animation probe time (${(performance.now() - t0).toFixed(1)} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS (${seriesMs} ms)`);
          e._poisoned = true;
          throw e;
        }
        throw new Error(`animation probe error: ${formatJsError(err)}`);
      }
      const times = Array.isArray(req.times) && req.times.length > 0 ? req.times : [0.0];
      const raws = [];
      let currentT = 0.0;
      const dt = 1.0 / 60.0;
      for (const rawT of times) {
        const clampedT = Math.max(0.0, Math.min(60.0, Number(rawT) || 0.0));
        const spanDt = Math.max((clampedT - currentT) / 16.0, dt);
        while (currentT + 1e-6 < clampedT) {
          const stepDt = Math.min(clampedT - currentT, spanDt);
          currentT += stepDt;
          try {
            vm.runInContext(
              `__three_live_step_js__(${currentT.toFixed(6)}, ${stepDt.toFixed(6)});`,
              ctx,
              { timeout: remainingMs(t0, seriesMs, 'SECURITY_3D_TRANSCODE_CEILING_MS') },
            );
          } catch (err) {
            if (isTimeoutError(err)) {
              const e = new Error(`3D animate(t) time (${(performance.now() - t0).toFixed(1)} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS (${seriesMs} ms)`);
              e._poisoned = true;
              throw e;
            }
            throw new Error(`animate(t) step error: ${formatJsError(err)}`);
          }
        }
        raws.push(extractRawScript.runInContext(ctx, {
          timeout: remainingMs(t0, seriesMs, 'SECURITY_3D_TRANSCODE_CEILING_MS'),
        }));
      }
      const packed = packScenes(raws);
      poisoned = safeScrub();
      writeFrame(
        { ok: true, scenes: packed.scenes, deferredAo, timeVarying, lookups: reqLookups, poisoned },
        packed.bin,
      );
      return;
    }

    if (op === 'compile_glb') {
      let deferredAo = null;
      const deferProc = req.proceduralTextures === 'defer';
      if (setDeferredAoFn) setDeferredAoFn(true);
      // Zero-rasterize deferred presets: skip full-res ProceduralTexture synthesis.
      if (setProcTexFn) setProcTexFn(deferProc ? 'defer' : 'embed');
      try {
        evalIsolated(req.script, t0, execMs);
        deferredAo = takeDeferredAoFn ? takeDeferredAoFn() : null;
      } finally {
        if (setDeferredAoFn) setDeferredAoFn(false);
        if (setProcTexFn) setProcTexFn('embed');
      }
      let glbVal;
      const bakeAnim = req.bakeAnimations !== false;
      const serScript = bakeAnim
        ? (deferProc ? serializeGlbDeferScript : serializeGlbScript)
        : (deferProc ? serializeGlbNoBakeDeferScript : serializeGlbNoBakeScript);
      try {
        glbVal = serScript.runInContext(ctx, {
          timeout: remainingMs(t0, transcodeMs, 'SECURITY_3D_TRANSCODE_CEILING_MS'),
        });
      } catch (err) {
        if (isTimeoutError(err)) {
          const e = new Error(`3D GLB compilation time (${(performance.now() - t0).toFixed(1)} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS (${transcodeMs} ms)`);
          e._poisoned = true;
          throw e;
        }
        throw new Error(`sceneToGLB() evaluation failed: ${formatJsError(err)}`);
      }
      const out = toBytesBuffer(glbVal, 'GLB');
      const elapsed = performance.now() - t0;
      if (elapsed > transcodeMs) {
        throw new Error(`3D GLB compilation time (${elapsed.toFixed(1)} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS (${transcodeMs} ms)`);
      }
      poisoned = safeScrub();
      writeFrame({ ok: true, deferredAo, lookups: reqLookups, poisoned }, out);
      return;
    }

    if (op === 'compile_usdz') {
      evalIsolated(req.script, t0, execMs);
      const call = req.aoJsLiteral
        ? `ThreeEngine.serializeCurrentSceneToUSDZ(${req.aoJsLiteral})`
        : 'ThreeEngine.serializeCurrentSceneToUSDZ()';
      let usdzVal;
      try {
        usdzVal = vm.runInContext(call, ctx, {
          timeout: remainingMs(t0, transcodeMs, 'SECURITY_3D_TRANSCODE_CEILING_MS'),
        });
      } catch (err) {
        if (isTimeoutError(err)) {
          const e = new Error(`3D USDZ compilation time (${(performance.now() - t0).toFixed(1)} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS (${transcodeMs} ms)`);
          e._poisoned = true;
          throw e;
        }
        throw new Error(`sceneToUSDZ() evaluation failed: ${formatJsError(err)}`);
      }
      const out = toBytesBuffer(usdzVal, 'USDZ');
      const elapsed = performance.now() - t0;
      if (elapsed > transcodeMs) {
        throw new Error(`3D USDZ compilation time (${elapsed.toFixed(1)} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS (${transcodeMs} ms)`);
      }
      poisoned = safeScrub();
      writeFrame({ ok: true, lookups: reqLookups, poisoned }, out);
      return;
    }

    if (op === 'glb_to_usdz') {
      const inner = new InnerU8(bin.byteLength);
      inner.set(bin);
      ctxGlobal.__three_live_temp_glb__ = inner;
      const call = req.aoJsLiteral
        ? `(() => { try { return ThreeEngine.glbToUSDZ(__three_live_temp_glb__, ${req.aoJsLiteral}); } finally { delete globalThis.__three_live_temp_glb__; } })()`
        : `(() => { try { return ThreeEngine.glbToUSDZ(__three_live_temp_glb__); } finally { delete globalThis.__three_live_temp_glb__; } })()`;
      let usdzVal;
      try {
        usdzVal = vm.runInContext(call, ctx, {
          timeout: remainingMs(t0, transcodeMs, 'SECURITY_3D_TRANSCODE_CEILING_MS'),
        });
      } catch (err) {
        delete ctxGlobal.__three_live_temp_glb__;
        if (isTimeoutError(err)) {
          const e = new Error(`GLB to USDZ conversion time (${(performance.now() - t0).toFixed(1)} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS (${transcodeMs} ms)`);
          e._poisoned = true;
          throw e;
        }
        throw new Error(`THREE.glbToUSDZ() failed: ${formatJsError(err)}`);
      }
      const out = toBytesBuffer(usdzVal, 'converted USDZ');
      const elapsed = performance.now() - t0;
      if (elapsed > transcodeMs) {
        throw new Error(`GLB to USDZ conversion time (${elapsed.toFixed(1)} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS (${transcodeMs} ms)`);
      }
      writeFrame({ ok: true, lookups: [], poisoned: false }, out);
      return;
    }

    throw new Error(`Unknown worker op: ${String(op)}`);
  } catch (err) {
    const timedOut = isTimeoutError(err);
    const poisonedErr = Boolean((err && err._poisoned) || timedOut);
    const scrubFailed = !poisonedErr ? safeScrub() : true;
    const message = timedOut
      ? `3D execution time (${(performance.now() - t0).toFixed(1)} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS (${transcodeMs} ms)`
      : formatJsError(err);
    writeFrame(
      {
        ok: false,
        error: message,
        lookups: reqLookups,
        poisoned: Boolean(poisonedErr || scrubFailed),
      },
      null,
    );
  }
}

// Incremental non-copying stdin frame accumulator.
let pending = [];
let pendingBytes = 0;

function readExact(n) {
  if (pendingBytes < n) return null;
  if (n === 0) return Buffer.alloc(0);
  if (pending[0].byteLength >= n) {
    const head = pending[0];
    const out = head.subarray(0, n);
    if (head.byteLength === n) pending.shift();
    else pending[0] = head.subarray(n);
    pendingBytes -= n;
    return out;
  }
  const out = Buffer.allocUnsafe(n);
  let pos = 0;
  while (pos < n) {
    const head = pending[0];
    const take = Math.min(head.byteLength, n - pos);
    head.copy(out, pos, 0, take);
    pos += take;
    if (take === head.byteLength) pending.shift();
    else pending[0] = head.subarray(take);
  }
  pendingBytes -= n;
  return out;
}

let state = 0; // 0: headerLen, 1: header, 2: binLen, 3: bin
let headerLen = 0;
let currentHeader = null;
let binLen = 0;

function pump() {
  while (true) {
    if (state === 0) {
      const b = readExact(4);
      if (!b) return;
      headerLen = b.readUInt32LE(0);
      state = 1;
    } else if (state === 1) {
      const b = readExact(headerLen);
      if (!b) return;
      currentHeader = JSON.parse(b.toString('utf8'));
      state = 2;
    } else if (state === 2) {
      const b = readExact(4);
      if (!b) return;
      binLen = b.readUInt32LE(0);
      state = 3;
    } else {
      const b = readExact(binLen);
      if (!b) return;
      const req = currentHeader;
      currentHeader = null;
      state = 0;
      try {
        handleRequest(req, b);
      } catch (err) {
        writeFrame({ ok: false, error: formatJsError(err), poisoned: true }, null);
      }
    }
  }
}

process.stdin.on('data', (chunk) => {
  pending.push(chunk);
  pendingBytes += chunk.byteLength;
  pump();
});
process.stdin.on('end', () => protoOut.end());
"#;

struct FrameResponse {
    header: Value,
    bin: Vec<u8>,
}

struct NodeWorker {
    child: Child,
    stdin: Option<ChildStdin>,
    rx: Receiver<Result<FrameResponse, String>>,
    stderr_tail: Arc<Mutex<Vec<u8>>>,
    node_bin: String,
    heap_mb: usize,
    applied_limits: Option<CompilerLimits>,
    extensions_generation: u64,
    cached_pack_token: u64,
}

impl Drop for NodeWorker {
    fn drop(&mut self) {
        // Close stdin first, then force-terminate and reap so no orphan Node worker survives.
        drop(self.stdin.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

static NODE_WORKER: Mutex<Option<NodeWorker>> = Mutex::new(None);
static PERMISSION_FLAG_CACHE: OnceLock<Mutex<HashMap<String, Vec<&'static str>>>> = OnceLock::new();

/// Shuts down any cached persistent Node.js worker subprocess.
pub fn clear_node_worker() {
    let mut guard = NODE_WORKER.lock().unwrap_or_else(|p| p.into_inner());
    let _ = guard.take();
}

fn limits_to_json(lim: CompilerLimits) -> Value {
    json!({
        "maxHeapBytes": lim.max_heap_bytes,
        "maxVertices": lim.max_vertices,
        "maxMeshes": lim.max_meshes,
        "maxIndices": lim.max_indices,
        "maxTextures": lim.max_textures,
        "maxTextureDimension": lim.max_texture_dimension,
        "maxScriptBytes": lim.max_script_bytes,
    })
}

fn desired_v8_heap_mb(lim: CompilerLimits) -> usize {
    let mb = lim.max_heap_bytes.div_ceil(1024 * 1024);
    mb.saturating_mul(4).clamp(128, 4096)
}

fn missing_node_error(node_bin: &str, err: &io::Error) -> String {
    format!(
        "--engine node requires Node.js (failed to execute {:?}: {}). \
         Install Node.js on PATH, pass --node-bin / set THREE_LIVE_NODE_BIN, \
         or use --engine boa for zero-dependency execution.",
        node_bin, err
    )
}

/// Probes whether `node_bin` supports Node's permission model with zero grants alongside `node:vm`
/// (Node 22.13+/24: `--permission`; Node 20: `--experimental-permission --no-warnings`).
fn probe_permission_flags(node_bin: &str) -> Result<Vec<&'static str>, String> {
    let cache = PERMISSION_FLAG_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some(flags) = map.get(node_bin) {
            return Ok(flags.clone());
        }
    }

    let probe_js = "const vm=require('node:vm');vm.runInContext('1',vm.createContext({}));";
    let candidates: &[&[&'static str]] =
        &[&["--permission"], &["--experimental-permission", "--no-warnings"]];
    let mut chosen: Vec<&'static str> = Vec::new();
    for cand in candidates {
        let mut cmd = Command::new(node_bin);
        cmd.args(*cand)
            .args(["-e", probe_js])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        match cmd.status() {
            Ok(status) if status.success() => {
                chosen = cand.to_vec();
                break;
            }
            Ok(_) => continue,
            Err(e) => return Err(missing_node_error(node_bin, &e)),
        }
    }

    if let Ok(mut map) = cache.lock() {
        map.insert(node_bin.to_string(), chosen.clone());
    }
    Ok(chosen)
}

fn spawn_response_reader(
    mut stdout: impl Read + Send + 'static,
    max_header_bytes: Arc<std::sync::atomic::AtomicUsize>,
    max_bin_bytes: Arc<std::sync::atomic::AtomicUsize>,
) -> Receiver<Result<FrameResponse, String>> {
    use std::sync::atomic::Ordering;
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
        .name("three-live-node-stdout".to_string())
        .spawn(move || loop {
            let mut len_buf = [0u8; 4];
            if let Err(e) = stdout.read_exact(&mut len_buf) {
                let _ = tx.send(Err(format!("Node worker stdout closed: {}", e)));
                return;
            }
            let h_len = u32::from_le_bytes(len_buf) as usize;
            let h_cap = max_header_bytes.load(Ordering::Relaxed);
            if h_len > h_cap {
                let _ = tx.send(Err(format!(
                    "Node worker response header ({} bytes) exceeded cap ({} bytes)",
                    h_len, h_cap
                )));
                return;
            }
            let mut h_bytes = vec![0u8; h_len];
            if let Err(e) = stdout.read_exact(&mut h_bytes) {
                let _ = tx.send(Err(format!("Node worker truncated header: {}", e)));
                return;
            }
            if let Err(e) = stdout.read_exact(&mut len_buf) {
                let _ = tx.send(Err(format!("Node worker truncated bin length: {}", e)));
                return;
            }
            let b_len = u32::from_le_bytes(len_buf) as usize;
            let b_cap = max_bin_bytes.load(Ordering::Relaxed);
            if b_len > b_cap {
                let _ = tx.send(Err(format!(
                    "Node worker binary payload ({} bytes) exceeded cap ({} bytes)",
                    b_len, b_cap
                )));
                return;
            }
            let mut bin = vec![0u8; b_len];
            if b_len > 0 {
                if let Err(e) = stdout.read_exact(&mut bin) {
                    let _ = tx.send(Err(format!("Node worker truncated binary payload: {}", e)));
                    return;
                }
            }
            let header: Value = match serde_json::from_slice(&h_bytes) {
                Ok(v) => v,
                Err(e) => {
                    let _ = tx.send(Err(format!("Node worker returned invalid JSON: {}", e)));
                    return;
                }
            };
            if tx.send(Ok(FrameResponse { header, bin })).is_err() {
                return;
            }
        })
        .ok();
    rx
}

fn spawn_stderr_drainer(mut stderr: impl Read + Send + 'static) -> Arc<Mutex<Vec<u8>>> {
    let tail = Arc::new(Mutex::new(Vec::new()));
    let tail_clone = tail.clone();
    std::thread::Builder::new()
        .name("three-live-node-stderr".to_string())
        .spawn(move || {
            let mut buf = [0u8; 2048];
            while let Ok(n) = stderr.read(&mut buf) {
                if n == 0 {
                    break;
                }
                if let Ok(mut guard) = tail_clone.lock() {
                    guard.extend_from_slice(&buf[..n]);
                    if guard.len() > MAX_STDERR_TAIL {
                        let drop_n = guard.len() - MAX_STDERR_TAIL;
                        guard.drain(..drop_n);
                    }
                }
            }
        })
        .ok();
    tail
}

impl NodeWorker {
    fn spawn(node_bin: &str, lim: CompilerLimits) -> Result<Self, String> {
        let perm_flags = probe_permission_flags(node_bin)?;
        let heap_mb = desired_v8_heap_mb(lim);

        let mut cmd = Command::new(node_bin);
        cmd.args(&perm_flags)
            .arg(format!("--max-old-space-size={}", heap_mb))
            .args(["-e", NODE_WORKER_JS])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| missing_node_error(node_bin, &e))?;
        let stdin = child.stdin.take().ok_or_else(|| "Failed to capture Node stdin".to_string())?;
        let stdout =
            child.stdout.take().ok_or_else(|| "Failed to capture Node stdout".to_string())?;
        let stderr =
            child.stderr.take().ok_or_else(|| "Failed to capture Node stderr".to_string())?;

        // Set generous caps scaled to the worker's configured V8 heap ceiling (exact per-scene
        // quotas are still enforced strictly when decoding every SceneGraph / GLB / USDZ).
        let max_hdr = Arc::new(std::sync::atomic::AtomicUsize::new(
            (heap_mb.saturating_mul(1024 * 1024)).max(MIN_HEADER_CAP_BYTES),
        ));
        let max_bin = Arc::new(std::sync::atomic::AtomicUsize::new(
            (heap_mb.saturating_mul(1024 * 1024).saturating_mul(2)).max(MIN_BIN_CAP_BYTES),
        ));
        let rx = spawn_response_reader(stdout, max_hdr, max_bin);
        let stderr_tail = spawn_stderr_drainer(stderr);

        let (ext_gen, ext_scripts) = crate::engine::active_extension_scripts_with_gen();
        let mut init_bin = Vec::with_capacity(
            EMBEDDED_THREE_AUTHOR_ENGINE_JS.len()
                + ext_scripts.iter().map(|(_, s)| s.len()).sum::<usize>(),
        );
        init_bin.extend_from_slice(EMBEDDED_THREE_AUTHOR_ENGINE_JS.as_bytes());
        let bundle_len = init_bin.len();
        let mut ext_meta = Vec::with_capacity(ext_scripts.len());
        for (name, src) in &ext_scripts {
            let offset = init_bin.len();
            let bytes = src.as_bytes();
            init_bin.extend_from_slice(bytes);
            ext_meta.push(json!({
                "name": name,
                "offset": offset,
                "len": bytes.len(),
            }));
        }

        let mut worker = Self {
            child,
            stdin: Some(stdin),
            rx,
            stderr_tail,
            node_bin: node_bin.to_string(),
            heap_mb,
            applied_limits: None,
            extensions_generation: ext_gen,
            cached_pack_token: 0,
        };

        let init_timeout_ms = INIT_TIMEOUT_MS.max(lim.execution_ceiling_ms);
        let init_hdr = json!({
            "op": "init",
            "bundleLen": bundle_len,
            "extensions": ext_meta,
            "initTimeoutMs": init_timeout_ms,
            "timeVaryingProbeJs": TIME_VARYING_PROBE_JS,
            "limits": limits_to_json(lim),
        });
        let (resp, _) = worker.round_trip(
            &init_hdr,
            &init_bin,
            Duration::from_millis(init_timeout_ms),
            "SECURITY_3D_EXECUTION_CEILING_MS",
            init_timeout_ms,
        )?;
        if resp.header.get("ok").and_then(Value::as_bool) != Some(true) {
            let msg = resp
                .header
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("unknown initialization error");
            return Err(format!("Failed to initialize Node/V8 THREE shim: {}", msg));
        }
        worker.applied_limits = Some(lim);
        Ok(worker)
    }

    fn stderr_snippet(&self) -> String {
        self.stderr_tail
            .lock()
            .ok()
            .map(|b| String::from_utf8_lossy(&b).trim().to_string())
            .unwrap_or_default()
    }

    /// Sends one request frame and waits up to `timeout` for its response.
    /// Returns `(response, should_discard_worker)`.
    fn round_trip(
        &mut self,
        header: &Value,
        bin: &[u8],
        timeout: Duration,
        ceiling_name: &str,
        reported_ceiling_ms: u64,
    ) -> Result<(FrameResponse, bool), String> {
        let h_bytes = serde_json::to_vec(header)
            .map_err(|e| format!("Failed encoding Node request: {}", e))?;
        let h_len = u32::try_from(h_bytes.len())
            .map_err(|_| "Node request header exceeds 4 GiB framing cap".to_string())?;
        let b_len = u32::try_from(bin.len())
            .map_err(|_| "Node request binary payload exceeds 4 GiB framing cap".to_string())?;

        let started = Instant::now();
        let stdin = self.stdin.as_mut().ok_or_else(|| "Node worker stdin closed".to_string())?;
        let write_res = (|| -> io::Result<()> {
            stdin.write_all(&h_len.to_le_bytes())?;
            stdin.write_all(&h_bytes)?;
            stdin.write_all(&b_len.to_le_bytes())?;
            if !bin.is_empty() {
                stdin.write_all(bin)?;
            }
            stdin.flush()
        })();
        if let Err(e) = write_res {
            let err_tail = self.stderr_snippet();
            let suffix = if err_tail.is_empty() {
                String::new()
            } else {
                format!(" (stderr: {})", err_tail)
            };
            return Err(format!("Node worker write failed: {}{}", e, suffix));
        }

        match self.rx.recv_timeout(timeout) {
            Ok(Ok(resp)) => {
                let poisoned =
                    resp.header.get("poisoned").and_then(Value::as_bool).unwrap_or(false);
                Ok((resp, poisoned))
            }
            Ok(Err(e)) => {
                let err_tail = self.stderr_snippet();
                let suffix = if err_tail.is_empty() {
                    String::new()
                } else {
                    format!(" (stderr: {})", err_tail)
                };
                Err(format!("{}{}", e, suffix))
            }
            Err(RecvTimeoutError::Timeout) => {
                let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
                Err(format!(
                    "3D execution time ({:.1} ms) exceeded {} ({} ms) [Node worker killed]",
                    elapsed_ms, ceiling_name, reported_ceiling_ms
                ))
            }
            Err(RecvTimeoutError::Disconnected) => {
                let err_tail = self.stderr_snippet();
                let suffix = if err_tail.is_empty() {
                    String::new()
                } else {
                    format!(" (stderr: {})", err_tail)
                };
                Err(format!("Node worker exited unexpectedly{}", suffix))
            }
        }
    }

    fn sync_texture_pack(&mut self, lim: CompilerLimits) -> Result<(), String> {
        let (pack_opt, token) = crate::ai_texture::active_pack();
        if self.cached_pack_token == token {
            return Ok(());
        }
        let mut entries_json = Vec::new();
        let mut bin = Vec::new();
        if let Some(pack) = pack_opt {
            for (key, entry) in &pack.entries {
                let offset = bin.len();
                let len = entry.rgba.len();
                bin.extend_from_slice(&entry.rgba);
                entries_json.push(json!({
                    "key": key,
                    "size": entry.spec.size,
                    "offset": offset,
                    "len": len,
                }));
            }
        }
        let hdr = json!({
            "op": "set_pack",
            "token": token,
            "entries": entries_json,
        });
        let timeout_ms = lim.transcode_ceiling_ms.max(10_000);
        let (resp, _) = self.round_trip(
            &hdr,
            &bin,
            Duration::from_millis(timeout_ms),
            "SECURITY_3D_TRANSCODE_CEILING_MS",
            timeout_ms,
        )?;
        if resp.header.get("ok").and_then(Value::as_bool) != Some(true) {
            let msg = resp
                .header
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("unknown set_pack error");
            return Err(format!("Failed syncing AI texture pack to Node worker: {}", msg));
        }
        self.cached_pack_token = token;
        Ok(())
    }
}

fn replay_lookups(header: &Value) {
    let Some(arr) = header.get("lookups").and_then(Value::as_array) else {
        return;
    };
    for item in arr {
        let Some(key) = item.get("key").and_then(Value::as_str) else {
            continue;
        };
        let Some(prompt) = item.get("prompt").and_then(Value::as_str) else {
            continue;
        };
        let size = item.get("size").and_then(Value::as_f64);
        let seed = item.get("seed").and_then(Value::as_f64);
        let hit = item.get("hit").and_then(Value::as_bool).unwrap_or(false);
        if let Some(spec) = crate::ai_texture::TextureSpec::new(prompt, size, seed) {
            crate::ai_texture::record_lookup(&spec, key, hit);
        }
    }
}

/// Executes a request against the persistent warm Node worker, transparently spawning on first
/// use, respawning when `node_bin` or required V8 heap grows, and forcibly terminating/discarding
/// on timeout, IPC failure, or poisoned state.
fn call_worker(
    mut header: Value,
    bin: &[u8],
    lim: CompilerLimits,
    ceiling_name: &str,
    ceiling_ms: u64,
    sync_pack: bool,
) -> Result<FrameResponse, String> {
    let node_bin = active_node_bin();
    let needed_heap_mb = desired_v8_heap_mb(lim);

    let mut guard = NODE_WORKER.lock().unwrap_or_else(|p| p.into_inner());
    let expected_ext_gen = crate::engine::compiler_extensions_generation();
    let needs_spawn = match guard.as_ref() {
        None => true,
        Some(w) => {
            w.node_bin != node_bin
                || w.heap_mb < needed_heap_mb
                || w.extensions_generation != expected_ext_gen
        }
    };
    if needs_spawn {
        // Drop previous worker first to release its subprocess and memory.
        *guard = None;
        *guard = Some(NodeWorker::spawn(&node_bin, lim)?);
    }

    let worker = guard.as_mut().unwrap();
    if sync_pack {
        if let Err(e) = worker.sync_texture_pack(lim) {
            *guard = None;
            return Err(e);
        }
    }

    if worker.applied_limits != Some(lim) {
        header["limits"] = limits_to_json(lim);
    }

    let watchdog = Duration::from_millis(ceiling_ms.saturating_add(WATCHDOG_IPC_SLACK_MS));
    let (resp, poisoned) = match worker.round_trip(&header, bin, watchdog, ceiling_name, ceiling_ms)
    {
        Ok(pair) => pair,
        Err(e) => {
            // Dropping the worker closes stdin, kills the subprocess, and reaps it.
            *guard = None;
            return Err(e);
        }
    };

    worker.applied_limits = Some(lim);
    replay_lookups(&resp.header);

    let ok = resp.header.get("ok").and_then(Value::as_bool).unwrap_or(false);
    if poisoned || !ok {
        // On timeout or scrub failure, always respawn cleanly; on ordinary script errors, keep the
        // worker warm if `scrubGlobals()` succeeded (or drop it if poisoned or if caching is off).
        if poisoned || !crate::is_thread_local_cache_enabled() {
            *guard = None;
        }
        if !ok {
            let msg = resp
                .header
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Unknown Node/V8 execution error")
                .to_string();
            return Err(msg);
        }
    } else if !crate::is_thread_local_cache_enabled() {
        *guard = None;
    }

    Ok(resp)
}

fn check_script_len(script: &str, lim: CompilerLimits) -> Result<(), String> {
    if script.len() > lim.max_script_bytes {
        return Err(format!(
            "Script length ({} bytes) exceeds SECURITY_3D_MAX_SCRIPT_BYTES ({})",
            script.len(),
            lim.max_script_bytes
        ));
    }
    Ok(())
}

// =========================================================================
// Public entry points (dispatched from `lib.rs` when `JsEngineKind::Node`)
// =========================================================================

fn extract_ao_targets(raw: &Value) -> Vec<bool> {
    raw.get("nodes")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|n| n.get("ao_target").and_then(Value::as_bool).unwrap_or(false))
                .collect()
        })
        .unwrap_or_default()
}

pub fn execute(script: &str) -> Result<SceneGraph, String> {
    let lim = active_limits();
    check_script_len(script, lim)?;
    let deadline = Instant::now() + Duration::from_millis(lim.execution_ceiling_ms);
    let hdr = json!({
        "op": "execute",
        "script": script,
        "execMs": lim.execution_ceiling_ms,
        "transcodeMs": lim.transcode_ceiling_ms,
    });
    let resp = call_worker(
        hdr,
        &[],
        lim,
        "SECURITY_3D_EXECUTION_CEILING_MS",
        lim.execution_ceiling_ms,
        true,
    )?;
    let scenes = resp
        .header
        .get("scenes")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .ok_or_else(|| "Node worker response missing scene graph".to_string())?;
    let mut graph = decode_packed_scene_graph(scenes, &resp.bin, lim)?;
    if let Some(ao_req) =
        resp.header.get("deferredAo").and_then(crate::ao_bake::DeferredNativeAoRequest::from_json)
    {
        let targets = extract_ao_targets(scenes);
        crate::ao_bake::bake_scene_graph_ao_parallel(
            &mut graph,
            &ao_req,
            &targets,
            lim,
            Some(deadline),
        )?;
    }
    Ok(graph)
}

pub fn execute_time_series(
    script: &str,
    sample_times_sec: &[f64],
) -> Result<Vec<SceneGraph>, String> {
    execute_time_series_probed(script, sample_times_sec).map(|(graphs, _)| graphs)
}

pub fn execute_time_series_probed(
    script: &str,
    sample_times_sec: &[f64],
) -> Result<(Vec<SceneGraph>, bool), String> {
    let lim = active_limits();
    check_script_len(script, lim)?;
    let series_ms = lim.transcode_ceiling_ms.saturating_mul(3);
    let deadline = Instant::now() + Duration::from_millis(series_ms);
    let times: Vec<f64> =
        if sample_times_sec.is_empty() { vec![0.0] } else { sample_times_sec.to_vec() };
    let hdr = json!({
        "op": "execute_time_series_probed",
        "script": script,
        "times": times,
        "execMs": lim.execution_ceiling_ms,
        "transcodeMs": lim.transcode_ceiling_ms,
    });
    let resp = call_worker(hdr, &[], lim, "SECURITY_3D_TRANSCODE_CEILING_MS", series_ms, true)?;
    let time_varying = resp.header.get("timeVarying").and_then(Value::as_bool).unwrap_or(false);
    let deferred_ao =
        resp.header.get("deferredAo").and_then(crate::ao_bake::DeferredNativeAoRequest::from_json);
    let scenes_val = resp
        .header
        .get("scenes")
        .and_then(Value::as_array)
        .ok_or_else(|| "Node worker response missing time-series scenes".to_string())?;
    let mut graphs = Vec::with_capacity(scenes_val.len());
    for s in scenes_val {
        graphs.push(decode_packed_scene_graph(s, &resp.bin, lim)?);
    }
    // Bake deferred AO once on the rest-pose frame (matching Boa) and propagate baked
    // vertex colors to subsequent time frames.
    if let (Some(ref ao_req), Some(first_raw)) = (deferred_ao, scenes_val.first()) {
        if let Some(first_g) = graphs.first_mut() {
            let targets = extract_ao_targets(first_raw);
            crate::ao_bake::bake_scene_graph_ao_parallel(
                first_g,
                ao_req,
                &targets,
                lim,
                Some(deadline),
            )?;
        }
        let baked_colors: Vec<Vec<[f32; 3]>> =
            graphs[0].meshes.iter().map(|m| m.colors.clone()).collect();
        for g in graphs.iter_mut().skip(1) {
            for (mi, mesh) in g.meshes.iter_mut().enumerate() {
                if let Some(cols) = baked_colors.get(mi) {
                    if cols.len() == mesh.positions.len() {
                        mesh.colors = cols.clone();
                    }
                }
            }
        }
    }
    Ok((graphs, time_varying))
}

pub fn compile_glb(script: &str) -> Result<Vec<u8>, String> {
    compile_glb_with_options(script, true)
}

pub fn compile_glb_with_options(script: &str, bake_animations: bool) -> Result<Vec<u8>, String> {
    let lim = active_limits();
    check_script_len(script, lim)?;
    let deadline = Instant::now() + Duration::from_millis(lim.transcode_ceiling_ms);
    let proc_mode = crate::constants::active_procedural_textures_mode().as_str();
    let hdr = json!({
        "op": "compile_glb",
        "script": script,
        "bakeAnimations": bake_animations,
        "proceduralTextures": proc_mode,
        "execMs": lim.execution_ceiling_ms,
        "transcodeMs": lim.transcode_ceiling_ms,
    });
    let resp = call_worker(
        hdr,
        &[],
        lim,
        "SECURITY_3D_TRANSCODE_CEILING_MS",
        lim.transcode_ceiling_ms,
        true,
    )?;
    if resp.bin.len() > lim.max_heap_bytes {
        return Err(format!(
            "GLB output size ({} bytes) exceeds SECURITY_3D_MAX_HEAP_BYTES ({})",
            resp.bin.len(),
            lim.max_heap_bytes
        ));
    }
    let glb_bytes = if let Some(ao_req) =
        resp.header.get("deferredAo").and_then(crate::ao_bake::DeferredNativeAoRequest::from_json)
    {
        crate::ao_bake::bake_glb_ao_parallel(
            resp.bin,
            &ao_req,
            lim.max_indices / 3,
            lim.max_vertices,
            Some(deadline),
        )?
    } else {
        resp.bin
    };
    Ok(crate::glb_compress::recompress_glb_png_uris(glb_bytes))
}

pub fn compile_usdz_with_ao(script: &str, ao: UsdzAoOptions) -> Result<Vec<u8>, String> {
    let lim = active_limits();
    check_script_len(script, lim)?;
    let hdr = json!({
        "op": "compile_usdz",
        "script": script,
        "aoJsLiteral": ao.to_js_literal(),
        "execMs": lim.execution_ceiling_ms,
        "transcodeMs": lim.transcode_ceiling_ms,
    });
    let resp = call_worker(
        hdr,
        &[],
        lim,
        "SECURITY_3D_TRANSCODE_CEILING_MS",
        lim.transcode_ceiling_ms,
        true,
    )?;
    let max_usdz = lim.max_usdz_archive_bytes();
    if resp.bin.len() > max_usdz {
        return Err(format!(
            "USDZ output size ({} bytes) exceeds maximum allowed ({})",
            resp.bin.len(),
            max_usdz
        ));
    }
    Ok(resp.bin)
}

pub fn glb_to_usdz_with_ao(glb: &[u8], ao: UsdzAoOptions) -> Result<Vec<u8>, String> {
    let lim = active_limits();
    if glb.len() > lim.max_heap_bytes {
        return Err(format!(
            "GLB input size ({} bytes) exceeds SECURITY_3D_MAX_HEAP_BYTES ({})",
            glb.len(),
            lim.max_heap_bytes
        ));
    }
    let hdr = json!({
        "op": "glb_to_usdz",
        "aoJsLiteral": ao.to_js_literal(),
        "execMs": lim.execution_ceiling_ms,
        "transcodeMs": lim.transcode_ceiling_ms,
    });
    let resp = call_worker(
        hdr,
        glb,
        lim,
        "SECURITY_3D_TRANSCODE_CEILING_MS",
        lim.transcode_ceiling_ms,
        false,
    )?;
    let max_usdz = lim.max_usdz_archive_bytes();
    if resp.bin.len() > max_usdz {
        return Err(format!(
            "USDZ output size ({} bytes) exceeds maximum allowed ({})",
            resp.bin.len(),
            max_usdz
        ));
    }
    Ok(resp.bin)
}

// =========================================================================
// Packed SceneGraph decoder (matches `engine.rs::extract_scene_raw` quotas)
// =========================================================================

fn read_span(val: &Value) -> Option<(usize, usize)> {
    let arr = val.as_array()?;
    if arr.len() != 2 {
        return None;
    }
    let off = arr[0].as_u64()? as usize;
    let count = arr[1].as_u64()? as usize;
    Some((off, count))
}

fn unpack_f32(obj: &Value, key: &str, bin: &[u8], max_floats: usize) -> Result<Vec<f32>, String> {
    let Some(v) = obj.get(key) else {
        return Ok(Vec::new());
    };
    if v.is_null() {
        return Ok(Vec::new());
    }
    let (off, count) =
        read_span(v).ok_or_else(|| format!("Invalid f32 span for field {:?}", key))?;
    if count > max_floats {
        return Err(format!(
            "Float32Array length ({}) exceeds SECURITY_3D_MAX_VERTICES * 3 ({})",
            count, max_floats
        ));
    }
    let byte_len =
        count.checked_mul(4).ok_or_else(|| format!("Float32Array overflow for {:?}", key))?;
    let end = off
        .checked_add(byte_len)
        .filter(|&e| e <= bin.len())
        .ok_or_else(|| format!("Float32Array span out of bounds for {:?}", key))?;
    let mut out = Vec::with_capacity(count);
    for c in bin[off..end].chunks_exact(4) {
        let f = f32::from_le_bytes([c[0], c[1], c[2], c[3]]);
        out.push(if f.is_finite() { f } else { 0.0 });
    }
    Ok(out)
}

fn unpack_u32(
    obj: &Value,
    key: &str,
    bin: &[u8],
    max_elems: usize,
    vertex_count: Option<usize>,
) -> Result<Vec<u32>, String> {
    let Some(v) = obj.get(key) else {
        return Ok(Vec::new());
    };
    if v.is_null() {
        return Ok(Vec::new());
    }
    let (off, count) =
        read_span(v).ok_or_else(|| format!("Invalid u32 span for field {:?}", key))?;
    if count > max_elems {
        return Err(format!(
            "Index buffer count ({}) exceeds SECURITY_3D_MAX_INDICES ({})",
            count, max_elems
        ));
    }
    let byte_len =
        count.checked_mul(4).ok_or_else(|| format!("Uint32Array overflow for {:?}", key))?;
    let end = off
        .checked_add(byte_len)
        .filter(|&e| e <= bin.len())
        .ok_or_else(|| format!("Uint32Array span out of bounds for {:?}", key))?;
    let mut out = Vec::with_capacity(count);
    for c in bin[off..end].chunks_exact(4) {
        let idx = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
        if let Some(vc) = vertex_count {
            if (idx as usize) >= vc {
                return Err(format!("Vertex index {} out of bounds (vertex count: {})", idx, vc));
            }
        }
        out.push(idx);
    }
    Ok(out)
}

fn json_f32_arr<const N: usize>(obj: &Value, key: &str, default: [f32; N]) -> [f32; N] {
    let Some(arr) = obj.get(key).and_then(Value::as_array) else {
        return default;
    };
    let mut out = default;
    for (i, slot) in out.iter_mut().enumerate() {
        if let Some(n) = arr.get(i).and_then(Value::as_f64) {
            let f = n as f32;
            if f.is_finite() {
                *slot = f;
            }
        }
    }
    out
}

fn parse_json_str(obj: &Value, key: &str, max_bytes: usize) -> Option<Value> {
    obj.get(key)
        .and_then(Value::as_str)
        .filter(|s| s.len() <= max_bytes)
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
}

fn read_opt_index(obj: &Value, key: &str) -> Result<Option<usize>, ()> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => match v.as_f64() {
            Some(n) if n == -1.0 => Ok(None),
            Some(n) if n >= 0.0 && n.fract() == 0.0 && n < usize::MAX as f64 => {
                Ok(Some(n as usize))
            }
            _ => Err(()),
        },
    }
}

fn read_capped_string(obj: &Value, key: &str, max_bytes: usize) -> Option<String> {
    obj.get(key).and_then(Value::as_str).filter(|s| s.len() <= max_bytes).map(str::to_string)
}

fn decode_packed_scene_graph(
    raw: &Value,
    bin: &[u8],
    lim: CompilerLimits,
) -> Result<SceneGraph, String> {
    let max_attr_floats = lim.max_attribute_floats();
    let max_group_u32 = lim.max_heap_bytes / 4;

    // 1. Meshes
    let meshes_arr = raw.get("meshes").and_then(Value::as_array).ok_or_else(|| {
        "Direct scene graph extraction failed: Meshes is not an array".to_string()
    })?;
    if meshes_arr.len() > lim.max_meshes {
        return Err(format!(
            "Scene exceeds maximum allowed meshes ({}/{})",
            meshes_arr.len(),
            lim.max_meshes
        ));
    }
    let mut total_vertices = 0usize;
    let mut total_indices = 0usize;
    let mut rust_meshes = Vec::with_capacity(meshes_arr.len());
    for (i, m) in meshes_arr.iter().enumerate() {
        let name = read_capped_string(m, "name", 1024).unwrap_or_else(|| format!("Mesh_{}", i));
        let translation = json_f32_arr(m, "pos", [0.0, 0.0, 0.0]);
        let scale = json_f32_arr(m, "scale", [1.0, 1.0, 1.0]);

        let raw_pos = unpack_f32(m, "raw_positions", bin, max_attr_floats)?;
        let vertex_count = raw_pos.len() / 3;
        total_vertices = total_vertices.saturating_add(vertex_count);
        if total_vertices > lim.max_vertices {
            return Err(format!(
                "Scene exceeds maximum allowed vertices ({}/{})",
                total_vertices, lim.max_vertices
            ));
        }
        let positions: Vec<[f32; 3]> =
            raw_pos.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect();
        let raw_norm = unpack_f32(m, "raw_normals", bin, max_attr_floats)?;
        let normals: Vec<[f32; 3]> = raw_norm.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect();
        let raw_uv = unpack_f32(m, "raw_uvs", bin, max_attr_floats)?;
        let uvs: Vec<[f32; 2]> = raw_uv.chunks_exact(2).map(|c| [c[0], c[1]]).collect();
        let raw_uv1 = unpack_f32(m, "raw_uvs1", bin, max_attr_floats)?;
        let uvs1: Vec<[f32; 2]> = raw_uv1.chunks_exact(2).map(|c| [c[0], c[1]]).collect();
        let raw_col = unpack_f32(m, "raw_colors", bin, max_attr_floats)?;
        let colors: Vec<[f32; 3]> = raw_col.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect();

        let indices = unpack_u32(m, "raw_indices", bin, lim.max_indices, Some(vertex_count))?;
        let raw_groups = unpack_u32(m, "raw_groups", bin, max_group_u32, None)?;
        let mut groups = Vec::with_capacity(raw_groups.len() / 4);
        let mut group_index_sum = 0usize;
        for c in raw_groups.chunks_exact(4) {
            let start = (c[0] as usize).min(indices.len());
            let count = (c[1] as usize).min(indices.len().saturating_sub(start));
            if count == 0 {
                continue;
            }
            group_index_sum = group_index_sum.saturating_add(count);
            let material_index = (c[2] != u32::MAX).then_some(c[2] as usize);
            let use_vertex_colors = c[3] != 0;
            groups.push(MeshMaterialGroup { start, count, material_index, use_vertex_colors });
        }
        total_indices = total_indices.saturating_add(indices.len().max(group_index_sum));
        if total_indices > lim.max_indices {
            return Err(format!(
                "Scene exceeds maximum allowed indices ({}/{})",
                total_indices, lim.max_indices
            ));
        }

        let material_index = m
            .get("material_index")
            .and_then(Value::as_f64)
            .filter(|n| *n >= 0.0 && n.is_finite())
            .map(|n| n as usize);

        rust_meshes.push(Mesh3D {
            name,
            positions,
            normals,
            uvs,
            uvs1,
            colors,
            indices,
            material_index,
            groups,
            morph_targets: Vec::new(),
            morph_weights: Vec::new(),
            joint_indices: Vec::new(),
            joint_weights: Vec::new(),
            variant_mappings: parse_json_str(m, "variant_mappings_json", MAX_XR_JSON_BYTES),
            xr_traits: parse_json_str(m, "xr_traits_json", MAX_XR_JSON_BYTES),
            xr_normalized: parse_json_str(m, "xr_normalized_json", MAX_XR_JSON_BYTES),
            xr_scenecore: parse_json_str(m, "xr_scenecore_json", MAX_XR_JSON_BYTES),
            xr_hubs: parse_json_str(m, "xr_hubs_json", MAX_XR_JSON_BYTES),
            translation,
            scale,
        });
    }

    // 2. Materials
    let mut rust_materials = Vec::new();
    let read_tc = |m: &Value, key: &str| -> u32 {
        m.get(key)
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| v.round() as u32)
            .unwrap_or(0)
    };
    if let Some(mats_arr) = raw.get("materials").and_then(Value::as_array) {
        for (i, m) in mats_arr.iter().take(lim.max_meshes).enumerate() {
            rust_materials.push(Material3D {
                name: read_capped_string(m, "name", 1024)
                    .unwrap_or_else(|| format!("Material_{}", i)),
                base_color: json_f32_arr(m, "base_color", [1.0, 1.0, 1.0, 1.0]),
                metallic: m.get("metallic").and_then(Value::as_f64).unwrap_or(0.0) as f32,
                roughness: m.get("roughness").and_then(Value::as_f64).unwrap_or(0.5) as f32,
                double_sided: m.get("double_sided").and_then(Value::as_bool).unwrap_or(false),
                base_color_texture: read_capped_string(m, "base_color_texture", lim.max_heap_bytes),
                base_color_tex_coord: read_tc(m, "base_color_tex_coord"),
                metallic_roughness_texture: read_capped_string(
                    m,
                    "metallic_roughness_texture",
                    lim.max_heap_bytes,
                ),
                metallic_roughness_tex_coord: read_tc(m, "metallic_roughness_tex_coord"),
                normal_texture: read_capped_string(m, "normal_texture", lim.max_heap_bytes),
                normal_tex_coord: read_tc(m, "normal_tex_coord"),
                normal_scale: m
                    .get("normal_scale")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .unwrap_or(1.0) as f32,
                emissive_factor: json_f32_arr(m, "emissive_factor", [0.0, 0.0, 0.0]),
                emissive_texture: read_capped_string(m, "emissive_texture", lim.max_heap_bytes),
                emissive_tex_coord: read_tc(m, "emissive_tex_coord"),
                occlusion_texture: read_capped_string(m, "occlusion_texture", lim.max_heap_bytes),
                occlusion_tex_coord: read_tc(m, "occlusion_tex_coord"),
                occlusion_strength: m
                    .get("occlusion_strength")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .unwrap_or(1.0)
                    .clamp(0.0, 1.0) as f32,
                lightmap_texture: read_capped_string(m, "lightmap_texture", lim.max_heap_bytes),
                lightmap_tex_coord: m
                    .get("lightmap_tex_coord")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite() && *v >= 0.0)
                    .map(|v| v.round() as u32)
                    .unwrap_or(1),
                lightmap_intensity: crate::scene::sanitize_lightmap_intensity(
                    m.get("lightmap_intensity").and_then(Value::as_f64),
                    1.0,
                ),
                lightmap_role: crate::scene::parse_lightmap_role(
                    m.get("lightmap_role").and_then(Value::as_str),
                ),
                lightmap_moods: read_capped_string(m, "lightmap_moods_json", lim.max_heap_bytes)
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .map(|raw| {
                        let base_i = crate::scene::sanitize_lightmap_intensity(
                            m.get("lightmap_intensity").and_then(Value::as_f64),
                            1.0,
                        );
                        crate::scene::sanitize_lightmap_moods(raw, base_i)
                    })
                    .unwrap_or_default(),
                lightmap_electric: None,
                clearcoat: m.get("clearcoat").and_then(Value::as_f64).unwrap_or(0.0) as f32,
                clearcoat_roughness: m
                    .get("clearcoat_roughness")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0) as f32,
                transmission: m.get("transmission").and_then(Value::as_f64).unwrap_or(0.0) as f32,
                ior: m.get("ior").and_then(Value::as_f64).unwrap_or(1.5) as f32,
                thickness: m.get("thickness").and_then(Value::as_f64).unwrap_or(0.0) as f32,
                alpha_blend: m.get("alpha_blend").and_then(Value::as_bool).unwrap_or(false),
                alpha_mask: m.get("alpha_mask").and_then(Value::as_bool).unwrap_or(false),
                alpha_cutoff: m
                    .get("alpha_cutoff")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .map(|v| (v as f32).clamp(0.0, 1.0))
                    .unwrap_or(0.5),
                env_map_intensity: m
                    .get("env_map_intensity")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .map(|v| (v as f32).max(0.0)),
                tsl: parse_json_str(m, "tsl_json", MAX_INTERACTIVITY_JSON_BYTES),
                emissive_base_factor: None,
                emissive_strength: 1.0,
            });
        }
    }

    // 3. Lights
    let mut rust_lights = Vec::new();
    if let Some(lights_arr) = raw.get("lights").and_then(Value::as_array) {
        for l in lights_arr.iter().take(64) {
            let direction = l
                .get("direction")
                .filter(|v| !v.is_null())
                .map(|_| json_f32_arr(l, "direction", [0.0, -1.0, 0.0]));
            let ground_color = l
                .get("ground_color")
                .filter(|v| !v.is_null())
                .map(|_| json_f32_arr(l, "ground_color", [0.2, 0.2, 0.2]));
            let shadow = l.get("shadow").and_then(Value::as_object).and_then(|sh| {
                if !sh.get("cast").and_then(Value::as_bool).unwrap_or(false) {
                    return None;
                }
                let map_size = sh
                    .get("map_size")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .map(|v| (v.round() as i64).clamp(256, 2048) as u32)
                    .unwrap_or(1024);
                let bias = sh
                    .get("bias")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .map(|v| v.clamp(-0.05, 0.05) as f32)
                    .unwrap_or(-0.0005);
                let normal_bias = sh
                    .get("normal_bias")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .map(|v| {
                        v.clamp(0.0, crate::scene::MAX_EXPLICIT_SHADOW_NORMAL_BIAS as f64) as f32
                    })
                    .unwrap_or(0.015);
                let radius = sh
                    .get("radius")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .map(|v| v.clamp(0.0, 16.0) as f32)
                    .unwrap_or(1.5);
                let light_size = sh
                    .get("light_size")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                    .map(|v| v.clamp(0.01, 5.0) as f32)
                    .unwrap_or(0.15);
                Some(LightShadowConfig {
                    cast: true,
                    map_size,
                    bias,
                    normal_bias,
                    radius,
                    light_size,
                })
            });
            let decay = l
                .get("decay")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|v| v.min(4.0) as f32);
            let role = l
                .get("role")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| {
                    !s.is_empty()
                        && !matches!(s.as_str(), "__proto__" | "constructor" | "prototype")
                })
                .map(|s| s.chars().take(64).collect());
            let mood_overrides = parse_json_str(l, "moods_json", MAX_INTERACTIVITY_JSON_BYTES)
                .map(|v| crate::daylight::parse_light_mood_overrides(&v))
                .unwrap_or_default();
            rust_lights.push(Light3D {
                light_type: l
                    .get("light_type")
                    .and_then(Value::as_str)
                    .unwrap_or("directional")
                    .to_string(),
                color: json_f32_arr(l, "color", [1.0, 1.0, 1.0]),
                ground_color,
                intensity: l.get("intensity").and_then(Value::as_f64).unwrap_or(1.0) as f32,
                position: json_f32_arr(l, "position", [0.0, 10.0, 10.0]),
                direction,
                range: l.get("range").and_then(Value::as_f64).unwrap_or(0.0) as f32,
                inner_cone_angle: l.get("inner_cone_angle").and_then(Value::as_f64).unwrap_or(0.0)
                    as f32,
                outer_cone_angle: l
                    .get("outer_cone_angle")
                    .and_then(Value::as_f64)
                    .unwrap_or(std::f64::consts::FRAC_PI_3)
                    as f32,
                node_index: read_opt_index(l, "node_index").ok().flatten(),
                shadow,
                decay,
                rect_width: None,
                rect_height: None,
                role,
                mood_overrides,
            });
        }
    }

    // 4. Camera & root metadata
    let camera = raw.get("camera").filter(|v| v.is_object()).map(|c| CameraConfig {
        fov: c.get("fov").and_then(Value::as_f64).unwrap_or(45.0) as f32,
        position: json_f32_arr(c, "position", [0.0, 0.0, 5.0]),
        target: json_f32_arr(c, "target", [0.0, 0.0, 0.0]),
    });
    let interactivity = parse_json_str(raw, "interactivity_json", MAX_INTERACTIVITY_JSON_BYTES)
        .filter(Value::is_object);
    let variants =
        parse_json_str(raw, "variants_json", MAX_INTERACTIVITY_JSON_BYTES).filter(Value::is_object);
    let moods =
        parse_json_str(raw, "moods_json", MAX_INTERACTIVITY_JSON_BYTES).filter(Value::is_object);
    let env_xr =
        parse_json_str(raw, "env_xr_json", MAX_INTERACTIVITY_JSON_BYTES).filter(Value::is_object);
    let fog = env_xr.as_ref().and_then(crate::daylight::parse_fog_from_xr);
    let sky = env_xr.as_ref().and_then(crate::daylight::parse_sky_from_xr);
    let solar = env_xr.as_ref().and_then(crate::daylight::parse_solar_from_xr);
    let bloom = env_xr.as_ref().and_then(crate::daylight::parse_bloom_from_xr);
    let mut diagnostics: Vec<Diagnostic> = raw
        .get("diagnostics_json")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= MAX_INTERACTIVITY_JSON_BYTES)
        .and_then(|s| serde_json::from_str::<Vec<Diagnostic>>(s).ok())
        .unwrap_or_default();

    for mat in &mut rust_materials {
        if let Some(ref tsl_val) = mat.tsl {
            if let Err(diag) = crate::tsl::validate_tsl_graph(tsl_val, &mat.name) {
                diagnostics.push(diag);
                mat.tsl = None;
            }
        }
    }

    // 5. Nodes
    let mut nodes = Vec::new();
    if let Some(nodes_arr) = raw.get("nodes").and_then(Value::as_array) {
        let max_nodes = lim.max_scene_nodes();
        if nodes_arr.len() > max_nodes {
            return Err(format!(
                "Scene exceeds maximum allowed nodes ({}/{})",
                nodes_arr.len(),
                max_nodes
            ));
        }
        nodes.reserve(nodes_arr.len());
        for (i, n) in nodes_arr.iter().enumerate() {
            let parent = match read_opt_index(n, "parent") {
                Ok(None) => None,
                Ok(Some(p)) if p < i => Some(p),
                _ => {
                    return Err(format!(
                        "Direct scene graph extraction failed: Node {} has an invalid parent",
                        i
                    ))
                }
            };
            let mesh = match read_opt_index(n, "mesh") {
                Ok(None) => None,
                Ok(Some(m)) if m < rust_meshes.len() => Some(m),
                _ => {
                    return Err(format!(
                        "Direct scene graph extraction failed: Node {} references an invalid mesh",
                        i
                    ))
                }
            };
            let shadow_cast = n.get("cast_shadow").and_then(Value::as_bool);
            let shadow_receive = n.get("receive_shadow").and_then(Value::as_bool);
            let shadow = if shadow_cast.is_some() || shadow_receive.is_some() {
                Some(NodeShadowConfig {
                    cast: shadow_cast.unwrap_or(false),
                    receive: shadow_receive.unwrap_or(true),
                })
            } else {
                None
            };
            let interactivity_events = n
                .get("interactivity_events_json")
                .and_then(Value::as_str)
                .filter(|s| s.len() <= 4096)
                .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
                .unwrap_or_default();
            nodes.push(SceneNode {
                name: read_capped_string(n, "name", 1024).unwrap_or_default(),
                parent,
                translation: finite_or(json_f32_arr(n, "translation", [0.0; 3]), [0.0; 3]),
                rotation: unit_quaternion(json_f32_arr(n, "rotation", [0.0, 0.0, 0.0, 1.0])),
                scale: finite_or(json_f32_arr(n, "scale", [1.0; 3]), [1.0; 3]),
                mesh,
                skin: None,
                xr_traits: parse_json_str(n, "xr_traits_json", MAX_XR_JSON_BYTES),
                xr_normalized: parse_json_str(n, "xr_normalized_json", MAX_XR_JSON_BYTES),
                xr_scenecore: parse_json_str(n, "xr_scenecore_json", MAX_XR_JSON_BYTES),
                xr_hubs: parse_json_str(n, "xr_hubs_json", MAX_XR_JSON_BYTES),
                instance_matrices: unpack_f32(n, "instance_matrices", bin, max_attr_floats)
                    .unwrap_or_default(),
                instance_colors: unpack_f32(n, "instance_colors", bin, max_attr_floats)
                    .unwrap_or_default(),
                interactivity_events,
                interactivity: parse_json_str(n, "interactivity_raw_json", MAX_XR_JSON_BYTES),
                visible: n.get("visible").and_then(Value::as_bool).unwrap_or(true),
                shadow,
                asset: parse_json_str(n, "asset_json", MAX_XR_JSON_BYTES),
            });
        }
    }

    Ok(SceneGraph {
        meshes: rust_meshes,
        materials: rust_materials,
        lights: rust_lights,
        camera,
        interactivity,
        variants,
        nodes,
        diagnostics,
        animations: Vec::new(),
        skins: Vec::new(),
        moods,
        exposure: None,
        fog,
        sky,
        solar,
        bloom,
    })
}
