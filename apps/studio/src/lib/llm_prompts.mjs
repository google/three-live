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
 * Shared prompts, limits, and pure edit-classification / parsing helpers for
 * Direct LLM edits and media-to-3D builds.
 */

import {asStr, callHost, releaseBlobSafe} from './studio_store.mjs';
import {MAX_HOST_WIRE_BYTES, fitsHostJson} from './url_utils.mjs';

export const MAX_DIRECT_MEDIA_FILES = 8;
export const MAX_DIRECT_MEDIA_TOTAL_BYTES = 20 * 1024 * 1024;
export const DIRECT_MEDIA_MAX_IMAGE_EDGE = 1600;
export const DIRECT_MEDIA_VISUAL_TURNS = 2;
export const DIRECT_MEDIA_REPAIR_TURNS = 1;
// Capped at 15 so adding 1 viewport screenshot during visual refinement stays
// within AetherUX's 16-entry `bodyBlobSubstitutions` limit.
export const MAX_DIRECT_PDF_PAGES = 15;
export const MAX_DIRECT_RASTER_PARTS = 15;
export const MAX_INLINE_REGEX_CHARS = 16384;
export const MAX_INLINE_HOST_TEXT_BYTES = 200000;

export const SAMPLE_ADU_PROMPT =
  'Build the Pacific ADU from these 5 architectural sheets in meters (+Y up). Match overall footprint, 14° shed roof, door/window schedule (tags, sizes, sills, swings/pocket cavity), kitchen/bath fixtures, interior/exterior finishes, and curated bookmarks.';

export const DEFAULT_ARCH_PROMPT =
  'Build an accurate 3D architectural model from these drawing sheet(s) in meters (+Y up). Match overall footprint, roof geometry, door/window schedule (sizes, sills, swings/pocket cavities), interior layout, fixtures, finishes, and curated bookmarks.';

export const DIRECT_MEDIA_SYSTEM_PROMPT =
  'You create a complete standalone Three.js scene script for Three-Live matching the supplied reference image(s) or PDF sheet(s). ' +
  'Reply with ONLY a single ```js code block (no prose before or after). ' +
  'Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). ' +
  'No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up). Give meshes clean semantic names.';

export const DIRECT_PROMPT_SYSTEM_PROMPT =
  'You create a complete standalone Three.js scene script for Three-Live from the user\'s text description. ' +
  'Reply with ONLY a single ```js code block (no prose before or after). ' +
  'Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). ' +
  'No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up) with grounded geometry, cohesive PBR materials, balanced lighting, and clean semantic mesh names.';

export const TIER1_PATCH_SYSTEM_PROMPT = [
  'You generate a single compact JSON sub-node patch for a live Three-Live 3D scene.',
  'Reply with ONLY a single JSON object (no markdown prose outside the JSON).',
  'Supported schemas:',
  '1) Remove: {"op":"remove","target":"MeshName","summary":"short summary"} (or "targets":["A","B"]).',
  '2) Append: {"op":"append","parent":"OptionalParent","transform":{"translation":[0,0,0],"scale":[1,1,1]},"code":"...","summary":"short summary"}.',
  '3) Replace: {"op":"replace","target":"MeshName","preserveTransform":true,"preserveTargetName":true,"code":"...","summary":"short summary"}.',
  'Rules for "code": use only pre-defined globals THREE and scene; call scene.add(...) for the new Mesh or Group; no imports, renderer, DOM, network, or timers; meters (+Y up).',
].join('\n');

export const TIER2_EDIT_SYSTEM_PROMPT =
  'You edit a standalone Three.js scene script for Three-Live according to the user instruction. ' +
  'Reply with ONLY a single complete updated ```js code block (no prose before or after). ' +
  'Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). ' +
  'No imports, require, fetch, DOM, renderer, loaders, or timers. Keep existing mesh names and framing unless asked to change them.';

const TIER2_CUES =
  /\b(move|shift|slide|reposition|relocate|resize|scale\s+whole|rescale|reshape|restructure|refactor|rewrite|rebuild|regenerate|redesign|re-?layout|layout|multi-?file|from\s+pdf|from\s+image|from\s+plan|floor\s*plan|entire|whole\s+scene|all\s+rooms|all\s+walls|rotate\s+the\s+building|import|animation|animate|keyframes|interactivity|wireframe|elevation|section)\b/i;

const TIER1_REMOVE_CUES = /\b(remove|delete|hide|erase|strip|drop|clear)\b/i;
const TIER1_ADD_CUES = /\b(add|place|put|insert|spawn|set\s+down)\b/i;
const TIER1_REPLACE_CUES =
  /\b(replace|swap|recolor|repaint|paint|tint|change\s+color|make\s+.{1,40}\s+(red|blue|green|white|black|gray|grey|brown|yellow|orange|purple|pink|gold|silver|brass|copper|bronze|chrome|steel|wood|oak|walnut|concrete|asphalt|brick|marble|stone|glass|matte|glossy|darker|lighter|brighter))\b/i;

export const ARCH_BRIDGE_NOTE =
  '\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks).';

export const ARCH_DIRECT_NOTE =
  '\n\nFollow this architectural modeling specification. Note: `CDHelpers` is not preloaded in the Direct sandbox, so use native `THREE.Architecture` / `THREE.Interior` / `THREE.Furniture` / `THREE.Landscape` APIs directly and keep dimension-chain checks inline.\n\n';

const SLUG_STOP_WORDS = new Set(['a', 'an', 'the', 'of', 'with', 'in', 'on', 'and', 'to', 'for']);

export function slugFromPrompt(prompt) {
  const words = asStr(prompt, '')
    .toLowerCase()
    .slice(0, 512)
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w && !SLUG_STOP_WORDS.has(w))
    .slice(0, 4);
  const slug = words.join('_').slice(0, 28).replace(/_+$/, '');
  return slug || 'prompt_scene';
}

export function classifyEditTier(prompt, selections, mode, hasSource) {
  const norm = asStr(mode, 'auto').toLowerCase();
  if (norm === 'fast' || norm === 'patch') return 'tier1';
  if (norm === 'full') return 'tier2';
  if (!hasSource) return 'tier1';
  const text = asStr(prompt, '').trim().slice(0, MAX_INLINE_REGEX_CHARS);
  if (!text) return 'tier2';
  const hasSel = Array.isArray(selections) && selections.length > 0;
  if (TIER2_CUES.test(text)) return 'tier2';
  if (hasSel && TIER1_REMOVE_CUES.test(text)) return 'tier1';
  if (hasSel && TIER1_REPLACE_CUES.test(text)) return 'tier1';
  if (TIER1_ADD_CUES.test(text) && text.length <= 200) return 'tier1';
  return 'tier2';
}

export function parsePatchJson(rawText) {
  let s = asStr(rawText, '').trim();
  if (s.length <= MAX_INLINE_REGEX_CHARS) {
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
  }
  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    s = s.slice(firstBrace, lastBrace + 1);
  }
  const parsed = JSON.parse(s);
  if (!parsed || typeof parsed !== 'object') throw new Error('Patch response was not a JSON object');
  const op = asStr(parsed.op, '').trim().toLowerCase();
  if (op !== 'remove' && op !== 'append' && op !== 'replace') {
    throw new Error('Unsupported patch op: ' + op);
  }
  parsed.op = op;
  return parsed;
}

export function resolveAnthropicMaxTokens(model) {
  const m = asStr(model, '').toLowerCase();
  if (/^claude-3-(?:opus|sonnet|haiku)(?:[-@]|$)/.test(m)) return 4096;
  if (/^claude-3[.-]5/.test(m)) return 8192;
  return 12000;
}

export function guessMediaMime(name, fallback) {
  const low = asStr(name, '').toLowerCase();
  if (low.endsWith('.pdf')) return 'application/pdf';
  if (low.endsWith('.jpg') || low.endsWith('.jpeg')) return 'image/jpeg';
  if (low.endsWith('.webp')) return 'image/webp';
  if (low.endsWith('.gif')) return 'image/gif';
  if (low.endsWith('.png')) return 'image/png';
  return asStr(fallback, '') || 'image/png';
}

export function isJsFilename(name) {
  const low = asStr(name, '').toLowerCase();
  return low.endsWith('.js') || low.endsWith('.mjs');
}

export function isModelFilename(name) {
  const low = asStr(name, '').toLowerCase();
  return low.endsWith('.glb') || low.endsWith('.gltf');
}

export function isGltfFilename(name) {
  return asStr(name, '').toLowerCase().endsWith('.gltf');
}

export function isImageFilename(name) {
  const low = asStr(name, '').toLowerCase();
  return (
    low.endsWith('.png') ||
    low.endsWith('.jpg') ||
    low.endsWith('.jpeg') ||
    low.endsWith('.webp') ||
    low.endsWith('.gif')
  );
}

export function isPdfFilename(name) {
  return asStr(name, '').toLowerCase().endsWith('.pdf');
}

export function isMediaFilename(name) {
  return isImageFilename(name) || isPdfFilename(name);
}

export function stripYamlFrontmatter(raw) {
  const s = asStr(raw, '');
  if (!s.startsWith('---')) return s.trim();
  const nl = s.indexOf('\n');
  if (nl < 0) return s.trim();
  const first = s.slice(0, nl).replace(/\r$/, '');
  if (first !== '---') return s.trim();
  const closeIdx = s.indexOf('\n---', nl);
  if (closeIdx < 0) return s.trim();
  const after = s.indexOf('\n', closeIdx + 4);
  return (after >= 0 ? s.slice(after + 1) : '').trim();
}

export function extractJsBlockLocal(raw) {
  const s = asStr(raw, '').trim();
  if (!s) return '';
  const openIdx = s.indexOf('```');
  if (openIdx < 0) return s;
  let after = openIdx + 3;
  const tail = s.slice(after, after + 11).toLowerCase();
  const skipLang = (len) => {
    const ch = tail.charAt(len);
    if (!ch || ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t' || ch === '`') after += len;
  };
  if (tail.startsWith('javascript')) skipLang(10);
  else if (tail.startsWith('mjs')) skipLang(3);
  else if (tail.startsWith('js')) skipLang(2);
  const rest = s.slice(after);
  const closeRel = rest.indexOf('```');
  if (closeRel >= 0) return rest.slice(0, closeRel).trim();
  if (openIdx === 0) {
    const nl = rest.indexOf('\n');
    if (nl >= 0 && rest.slice(0, nl).trim() === '') return rest.slice(nl + 1).trim();
  }
  return s;
}

/**
 * Reads a text blob across `studio.host.text.readBlob` in UTF-8-aligned chunks
 * until `done`, throwing if the blob exceeds `maxTotalBytes` before EOF.
 */
export async function readBlobUtf8Chunked(blobId, maxTotalBytes = 1024 * 1024) {
  const id = asStr(blobId, '').trim();
  if (!id) return '';
  let offset = 0;
  const parts = [];
  for (let i = 0; i < 500; i++) {
    const rd = await callHost('studio.host.text.readBlob', {
      blobId: id,
      offset,
      maxBytes: MAX_HOST_WIRE_BYTES,
    });
    if (!rd || rd.error || typeof rd.text !== 'string') {
      throw new Error(asStr(rd && rd.error, 'Failed to read text blob'));
    }
    const step = Number(rd.byteLength) || 0;
    if (offset + step > maxTotalBytes) {
      throw new Error('Text blob exceeds ' + Math.round(maxTotalBytes / (1024 * 1024)) + ' MB limit.');
    }
    parts.push(rd.text);
    offset += step;
    if (rd.done) return parts.join('');
    if (step <= 0) break;
  }
  throw new Error('Text blob read exceeded maximum chunk count.');
}

/**
 * Writes an arbitrary UTF-8 string into a native/web `BlobHandle` using
 * `studio.host.text.writeBlob` chunks whose JSON-serialized wire args strictly
 * fit within `MAX_HOST_WIRE_BYTES` (240 KB). Releases intermediate blobs.
 */
export async function writeTextToBlob(text, mimeType = 'text/plain', name = 'payload.txt') {
  const s = asStr(text, '');
  const mime = asStr(mimeType, 'text/plain') || 'text/plain';
  const safeName = asStr(name, 'payload.txt') || 'payload.txt';
  let prevBlobId = '';
  let pos = 0;
  try {
    if (s.length === 0) {
      const res = await callHost('studio.host.text.writeBlob', {text: '', mimeType: mime, name: safeName});
      if (!res || res.error || !res.blobId) throw new Error(asStr(res && res.error, 'Failed to write blob'));
      return asStr(res.blobId, '');
    }
    while (pos < s.length) {
      let end = Math.min(s.length, pos + 32000);
      while (end > pos + 1) {
        if (end < s.length) {
          const code = s.charCodeAt(end - 1);
          if (code >= 0xd800 && code <= 0xdbff) end -= 1;
        }
        const args = {text: s.slice(pos, end), mimeType: mime, name: safeName};
        if (prevBlobId) args.appendToBlobId = prevBlobId;
        if (fitsHostJson(args, MAX_HOST_WIRE_BYTES)) break;
        end = pos + Math.max(1, Math.floor((end - pos) / 2));
      }
      const chunk = s.slice(pos, end);
      const args = {text: chunk, mimeType: mime, name: safeName};
      if (prevBlobId) args.appendToBlobId = prevBlobId;
      const res = await callHost('studio.host.text.writeBlob', args);
      if (!res || res.error || !res.blobId) {
        throw new Error(asStr(res && res.error, 'Failed to write blob chunk'));
      }
      const nextId = asStr(res.blobId, '');
      if (prevBlobId && prevBlobId !== nextId) await releaseBlobSafe(prevBlobId);
      prevBlobId = nextId;
      pos = end;
    }
    return prevBlobId;
  } catch (err) {
    if (prevBlobId) await releaseBlobSafe(prevBlobId);
    throw err;
  }
}

/**
 * Extracts a fenced JS block (or strips YAML frontmatter) safely outside Boa's
 * 64 KiB regex limit whenever given a `blobId` or text exceeding 16 KiB.
 * Returns `{text, blobId, byteLength, found}`. Caller must release `blobId` if
 * non-empty and distinct from `opts.blobId`.
 */
export async function extractJsBlockSafe(opts) {
  const o = opts || {};
  const blobId = asStr(o.blobId, '').trim();
  const text = typeof o.text === 'string' ? o.text : '';
  const stripFm = Boolean(o.stripFrontmatter);
  if (!blobId && text.length <= MAX_INLINE_REGEX_CHARS) {
    const out = stripFm ? stripYamlFrontmatter(text) : extractJsBlockLocal(text);
    return {text: out, blobId: '', byteLength: out.length, found: Boolean(out)};
  }
  const payload = {stripFrontmatter: stripFm};
  let tempInBlobId = '';
  try {
    if (blobId) {
      payload.blobId = blobId;
    } else if (fitsHostJson({stripFrontmatter: stripFm, text}, MAX_HOST_WIRE_BYTES)) {
      payload.text = text;
    } else {
      tempInBlobId = await writeTextToBlob(text, 'text/plain', 'extract-input.txt');
      payload.blobId = tempInBlobId;
    }
    const res = await callHost('studio.host.text.extractJsBlock', payload);
    if (!res || res.error) {
      throw new Error(asStr(res && res.error, 'Failed to extract script block'));
    }
    const outBlobId = asStr(res.blobId, '');
    let outText = typeof res.text === 'string' ? res.text : '';
    const byteLength = Number(res.byteLength) || outText.length;
    if (!outText && outBlobId && byteLength > 0 && byteLength <= MAX_INLINE_REGEX_CHARS) {
      try {
        const rd = await callHost('studio.host.text.readBlob', {
          blobId: outBlobId,
          offset: 0,
          maxBytes: MAX_INLINE_REGEX_CHARS,
        });
        if (rd && typeof rd.text === 'string') outText = rd.text;
      } catch (err) {
        if (outBlobId !== blobId) await releaseBlobSafe(outBlobId);
        throw err;
      }
    }
    return {
      text: outText,
      blobId: outBlobId,
      byteLength,
      found: Boolean(res.found || outText || byteLength > 0),
    };
  } finally {
    if (tempInBlobId) await releaseBlobSafe(tempInBlobId);
  }
}
