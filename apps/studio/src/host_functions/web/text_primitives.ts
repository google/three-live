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
 * Thin Web host primitives for UTF-8 text extraction/chunking, PDF rendering
 * (unsupported on Web — Gemini/Anthropic take native PDFs), QR encoding, and
 * room preview.
 */

import {utf8ByteLength} from '../../lib/url_utils.mjs';
import {qrDataUrl} from './qr.ts';
import {applyRoomPreview, clearRoomPreview} from './room_preview.ts';
import {aether, write} from './state.ts';
import {sanitizeSaveFilename, sanitizeSaveMimeType, studioAssetUrl} from './utils.ts';
import {viewportElement} from './viewport.ts';

const MAX_TEXT_BLOB_BYTES = 32 * 1024 * 1024;
const MAX_CHUNK_BYTES = 240 * 1024;
export const MAX_HOST_WIRE_BYTES = 240_000;
const EXTRACT_LLM_INLINE_ONLY_BYTES = 16_384;
const SAFE_ASSET_LEAF_RE = /^[A-Za-z0-9._-]{1,128}$/;

export function fitsHostJsonReply(obj, maxBytes = MAX_HOST_WIRE_BYTES) {
  try {
    return utf8ByteLength(JSON.stringify(obj)) <= maxBytes;
  } catch {
    return false;
  }
}

function getBlobs() {
  const a = aether();
  return a && a.blobs && typeof a.blobs.read === 'function' && typeof a.blobs.register === 'function'
    ? a.blobs
    : null;
}

function stripYamlFrontmatter(raw) {
  return String(raw || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '').trim();
}

function extractJsBlock(raw) {
  const s = String(raw || '').trim();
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

function extractLlmTextFromJson(provider, rawText) {
  let json = null;
  try {
    json = JSON.parse(rawText);
  } catch {
    return {error: 'Invalid JSON response from model'};
  }
  if (!json || typeof json !== 'object') return {error: 'Invalid JSON response from model'};
  const p = String(provider || '').toLowerCase();
  if (p === 'gemini') {
    const blockReason = json.promptFeedback && json.promptFeedback.blockReason;
    if (blockReason && blockReason !== 'BLOCK_REASON_UNSPECIFIED') {
      return {error: 'Gemini blocked the request (' + blockReason + ').'};
    }
    const cands = Array.isArray(json.candidates) ? json.candidates : [];
    const first = cands[0];
    const finishReason = first && first.finishReason;
    if (
      finishReason &&
      (finishReason === 'SAFETY' ||
        finishReason === 'RECITATION' ||
        finishReason === 'BLOCKLIST' ||
        finishReason === 'PROHIBITED_CONTENT' ||
        finishReason === 'SPII')
    ) {
      return {error: 'Gemini stopped generating (' + finishReason + ').'};
    }
    const parts = (first && first.content && Array.isArray(first.content.parts) && first.content.parts) || [];
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] && !parts[i].thought && typeof parts[i].text === 'string') out.push(parts[i].text);
    }
    const text = out.join('');
    if (!text.trim() && finishReason === 'MAX_TOKENS') {
      return {error: 'Gemini hit the output token limit before producing code.'};
    }
    return {text};
  }
  if (p === 'anthropic') {
    const blocks = Array.isArray(json.content) ? json.content : [];
    const out = [];
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i] && blocks[i].type === 'text' && typeof blocks[i].text === 'string') {
        out.push(blocks[i].text);
      }
    }
    return {text: out.join('')};
  }
  const msg = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
  return {text: typeof msg === 'string' ? msg : ''};
}

export async function readBlobUtf8(blobId) {
  const id = String(blobId || '').trim();
  if (!id) return null;
  const blobs = getBlobs();
  if (!blobs) return null;
  const blob = await blobs.read(id);
  if (!blob || Number(blob.size) > MAX_TEXT_BLOB_BYTES) return null;
  return await blob.text();
}

export async function readBundledAssetWeb(relPath, asBlob, mimeType) {
  const p = String(relPath || '').trim();
  let allowed = p === 'skills/three-live-architecture.md' || p === 'samples/pacific-adu/manifest.json';
  let leaf = 'asset';
  if (!allowed && p.startsWith('samples/pacific-adu/')) {
    leaf = p.slice('samples/pacific-adu/'.length);
    allowed = SAFE_ASSET_LEAF_RE.test(leaf) && leaf !== '.' && !leaf.includes('..');
  } else {
    leaf = p.split('/').pop() || 'asset';
  }
  if (!allowed) return {error: 'Disallowed asset path'};
  const url = studioAssetUrl(p.split('/').map(encodeURIComponent).join('/'));
  const res = await fetch(url, {cache: 'no-store'});
  if (!res || !res.ok) return {error: 'Asset not found: ' + p};
  if (asBlob) {
    const blobs = getBlobs();
    if (!blobs) return {error: 'Aether.blobs unavailable'};
    const blob = await res.blob();
    const mime = sanitizeSaveMimeType(mimeType, blob.type || 'application/octet-stream').split(';')[0];
    const handle = await blobs.register(blob, {mimeType: mime, name: leaf});
    return {
      blobId: handle.blobId,
      mimeType: handle.mimeType,
      byteLength: handle.byteLength,
      name: leaf,
    };
  }
  return {text: await res.text()};
}

export const textAndPdfPrimitiveHandlers = {
  'studio.host.pdf.renderPages': {
    run: () => ({unsupported: true, pages: []}),
  },

  'studio.host.text.extractJsBlock': {
    run: async ({args}) => {
      const a = args || {};
      const op = String(a.op || 'extractJs');
      const blobs = getBlobs();
      let input = '';
      if (a.blobId) {
        if (!blobs) return {error: 'Aether.blobs unavailable'};
        const blob = await blobs.read(String(a.blobId).trim());
        if (!blob) return {error: 'Blob not found'};
        if (Number(blob.size) > MAX_TEXT_BLOB_BYTES) return {error: 'Text exceeds 32 MB limit'};
        input = await blob.text();
      } else {
        input = String(a.text || '');
      }
      if (op === 'extractLlmText') {
        const res = extractLlmTextFromJson(a.provider, input);
        if (res.error) return {error: res.error};
        const out = res.text || '';
        const bytes = new Blob([out], {type: 'text/plain;charset=utf-8'});
        if (bytes.size <= EXTRACT_LLM_INLINE_ONLY_BYTES) {
          const inlineReply = {text: out, blobId: '', byteLength: bytes.size};
          if (fitsHostJsonReply(inlineReply)) return inlineReply;
        }
        if (!blobs) {
          const inlineReply = {text: out, blobId: '', byteLength: bytes.size};
          return fitsHostJsonReply(inlineReply) ? inlineReply : {error: 'Aether.blobs unavailable'};
        }
        const handle = await blobs.register(bytes, {mimeType: 'text/plain', name: 'llm-reply.txt'});
        const withText = {text: out, blobId: handle.blobId, byteLength: handle.byteLength};
        return fitsHostJsonReply(withText)
          ? withText
          : {text: '', blobId: handle.blobId, byteLength: handle.byteLength};
      }
      const extracted = a.stripFrontmatter ? stripYamlFrontmatter(input) : extractJsBlock(input);
      const found = Boolean(extracted);
      const bytes = new Blob([extracted], {type: 'text/javascript;charset=utf-8'});
      if (blobs) {
        const handle = await blobs.register(bytes, {mimeType: 'text/javascript', name: 'extracted.js'});
        const withText = {blobId: handle.blobId, byteLength: handle.byteLength, found, text: extracted};
        return fitsHostJsonReply(withText)
          ? withText
          : {blobId: handle.blobId, byteLength: handle.byteLength, found, text: ''};
      }
      const inlineOnly = {blobId: '', byteLength: bytes.size, found, text: extracted};
      return fitsHostJsonReply(inlineOnly) ? inlineOnly : {error: 'Aether.blobs unavailable'};
    },
  },

  'studio.host.text.readBlob': {
    run: async ({args}) => {
      const a = args || {};
      const blobs = getBlobs();
      if (!blobs) return {error: 'Aether.blobs unavailable'};
      const blobId = String(a.blobId || '').trim();
      if (!blobId) return {error: 'Missing blobId'};
      const blob = await blobs.read(blobId);
      if (!blob) return {error: 'Blob not found'};
      const total = Number(blob.size) || 0;
      if (total > MAX_TEXT_BLOB_BYTES) return {error: 'Blob exceeds 32 MB limit'};
      const offset = Math.max(0, Math.min(total, Math.floor(Number(a.offset) || 0)));
      const rawMax =
        a.maxBytes === undefined || a.maxBytes === null || a.maxBytes === ''
          ? MAX_CHUNK_BYTES
          : Number(a.maxBytes);
      const maxBytes = Math.max(1, Math.min(MAX_CHUNK_BYTES, Math.floor(Number.isFinite(rawMax) ? rawMax : MAX_CHUNK_BYTES)));
      const alignEnd = async (candidate) => {
        if (candidate <= offset || candidate >= total) return candidate;
        const probeStart = Math.max(offset, candidate - 3);
        const tail = new Uint8Array(await blob.slice(probeStart, candidate + 1).arrayBuffer());
        let adj = candidate;
        while (adj > offset && (tail[adj - probeStart] & 0xc0) === 0x80) adj -= 1;
        return adj > offset ? adj : candidate;
      };
      let end = await alignEnd(Math.min(total, offset + maxBytes));
      while (true) {
        const slice = blob.slice(offset, end);
        const text = await slice.text();
        const reply = {text, offset, byteLength: slice.size, totalBytes: total, done: end >= total};
        if (end <= offset + 1 || fitsHostJsonReply(reply)) return reply;
        const nextLen = Math.max(1, Math.floor((end - offset) / 2));
        const nextEnd = await alignEnd(offset + nextLen);
        end = nextEnd < end ? nextEnd : offset + nextLen;
      }
    },
  },

  'studio.host.text.writeBlob': {
    run: async ({args}) => {
      const a = args || {};
      const blobs = getBlobs();
      if (!blobs) return {error: 'Aether.blobs unavailable'};
      const text = String(a.text || '');
      const chunk = new Blob([text], {type: 'text/plain;charset=utf-8'});
      if (chunk.size > MAX_CHUNK_BYTES) return {error: 'Chunk exceeds 240 KB limit'};
      const mime = sanitizeSaveMimeType(a.mimeType, 'text/plain').split(';')[0];
      const name = sanitizeSaveFilename(a.name, 'text.txt');
      let combined = chunk;
      const appendTo = String(a.appendToBlobId || '').trim();
      if (appendTo) {
        const prev = await blobs.read(appendTo);
        if (!prev) return {error: 'Source blob not found'};
        if (Number(prev.size) + chunk.size > MAX_TEXT_BLOB_BYTES) return {error: 'Blob exceeds 32 MB limit'};
        combined = new Blob([prev, chunk], {type: mime});
      }
      const handle = await blobs.register(combined, {mimeType: mime, name});
      return {blobId: handle.blobId, byteLength: handle.byteLength, mimeType: handle.mimeType};
    },
  },

  'studio.host.qr.encode': {
    run: ({args}) => {
      const text = String((args && args.text) || '');
      if (!text) return {dataUrl: ''};
      return {dataUrl: qrDataUrl(text)};
    },
  },

  'studio.host.roomPreview.set': {
    run: async ({args}) => {
      if (args && args.on) {
        if (viewportElement()?.viewer?.bounds) await applyRoomPreview();
      } else {
        write('roomPreview', false);
        write('roomBusy', false);
        clearRoomPreview();
      }
      return {ok: true};
    },
  },
};
