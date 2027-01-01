/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Zero-dependency, XXE-safe XML DOM parser for URDF and COLLADA (.dae) files.
 *
 * Intentionally ignores external DTD / entity declarations (never performs I/O or entity
 * expansion beyond the five XML built-ins and numeric character references) and enforces
 * bounded element count and nesting depth.
 */

export interface XmlElement {
  readonly tag: string;
  readonly attrs: Record<string, string>;
  readonly children: XmlElement[];
  text: string;
  readonly line: number;
}

const MAX_XML_NODES = 2_000_000;
const MAX_XML_DEPTH = 512;

function decodeEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g,
    (full, tok: string) => {
      switch (tok) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default:
          if (tok.startsWith('#x') || tok.startsWith('#X')) {
            const cp = parseInt(tok.slice(2), 16);
            return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
              ? String.fromCodePoint(cp)
              : full;
          }
          if (tok.startsWith('#')) {
            const cp = parseInt(tok.slice(1), 10);
            return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
              ? String.fromCodePoint(cp)
              : full;
          }
          return full;
      }
    },
  );
}

function isWs(ch: number): boolean {
  return ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d;
}

function isNameChar(ch: number): boolean {
  // Accept standard XML name characters plus non-ASCII UTF-8 letters (e.g. CJK in DAE ids).
  return (
    !isWs(ch) &&
    ch !== 0x3d /* = */ &&
    ch !== 0x2f /* / */ &&
    ch !== 0x3e /* > */ &&
    ch !== 0x3c /* < */ &&
    ch !== 0x22 /* " */ &&
    ch !== 0x27 /* ' */
  );
}

/** Parses an XML document string and returns its root element. */
export function parseXml(source: string): XmlElement {
  const s = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const len = s.length;
  let pos = 0;
  let line = 1;
  let nodeCount = 0;

  const advanceLine = (from: number, to: number): void => {
    for (let i = from; i < to; i++) {
      if (s.charCodeAt(i) === 0x0a) line++;
    }
  };

  const skipWs = (): void => {
    while (pos < len && isWs(s.charCodeAt(pos))) {
      if (s.charCodeAt(pos) === 0x0a) line++;
      pos++;
    }
  };

  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  while (pos < len) {
    const lt = s.indexOf('<', pos);
    if (lt === -1) {
      if (stack.length > 0) {
        const chunk = s.slice(pos);
        advanceLine(pos, len);
        stack[stack.length - 1].text += decodeEntities(chunk);
      }
      break;
    }

    if (lt > pos) {
      const chunk = s.slice(pos, lt);
      advanceLine(pos, lt);
      if (stack.length > 0) {
        stack[stack.length - 1].text += decodeEntities(chunk);
      } else if (chunk.trim().length > 0) {
        throw new Error(`XML parse error at line ${line}: unexpected text outside root element`);
      }
      pos = lt;
    }

    // Comments: <!-- ... -->
    if (s.startsWith('<!--', pos)) {
      const end = s.indexOf('-->', pos + 4);
      if (end === -1) {
        throw new Error(`XML parse error at line ${line}: unterminated comment`);
      }
      advanceLine(pos, end + 3);
      pos = end + 3;
      continue;
    }

    // CDATA: <![CDATA[ ... ]]>
    if (s.startsWith('<![CDATA[', pos)) {
      const end = s.indexOf(']]>', pos + 9);
      if (end === -1) {
        throw new Error(`XML parse error at line ${line}: unterminated CDATA section`);
      }
      if (stack.length > 0) {
        stack[stack.length - 1].text += s.slice(pos + 9, end);
      }
      advanceLine(pos, end + 3);
      pos = end + 3;
      continue;
    }

    // Processing instruction / XML declaration: <? ... ?>
    if (s.startsWith('<?', pos)) {
      const end = s.indexOf('?>', pos + 2);
      if (end === -1) {
        throw new Error(`XML parse error at line ${line}: unterminated processing instruction`);
      }
      advanceLine(pos, end + 2);
      pos = end + 2;
      continue;
    }

    // DOCTYPE declaration: skip without expanding DTDs (XXE-safe)
    if (s.startsWith('<!DOCTYPE', pos) || s.startsWith('<!doctype', pos)) {
      let depth = 0;
      let i = pos + 9;
      let quote = 0;
      while (i < len) {
        const c = s.charCodeAt(i);
        if (c === 0x0a) line++;
        if (quote !== 0) {
          if (c === quote) quote = 0;
        } else if (c === 0x22 || c === 0x27) {
          quote = c;
        } else if (c === 0x5b /* [ */) {
          depth++;
        } else if (c === 0x5d /* ] */) {
          depth = Math.max(0, depth - 1);
        } else if (c === 0x3e /* > */ && depth === 0) {
          i++;
          break;
        }
        i++;
      }
      pos = i;
      continue;
    }

    // Closing tag: </tag>
    if (s.startsWith('</', pos)) {
      const startLine = line;
      pos += 2;
      skipWs();
      const nameStart = pos;
      while (pos < len && isNameChar(s.charCodeAt(pos))) pos++;
      const closeTag = s.slice(nameStart, pos);
      skipWs();
      if (pos >= len || s.charCodeAt(pos) !== 0x3e /* > */) {
        throw new Error(`XML parse error at line ${startLine}: expected '>' in closing tag </${closeTag}>`);
      }
      pos++;
      const open = stack.pop();
      if (!open || open.tag !== closeTag) {
        throw new Error(
          `XML parse error at line ${startLine}: mismatched closing tag </${closeTag}>` +
            (open ? ` (expected </${open.tag}>)` : ''),
        );
      }
      continue;
    }

    // Opening tag: <tag attr="val" ... [/]>
    const tagLine = line;
    pos++; // skip '<'
    const nameStart = pos;
    while (pos < len && isNameChar(s.charCodeAt(pos))) pos++;
    const tag = s.slice(nameStart, pos);
    if (!tag) {
      throw new Error(`XML parse error at line ${tagLine}: empty tag name`);
    }

    const attrs: Record<string, string> = Object.create(null);
    let selfClosing = false;
    while (pos < len) {
      skipWs();
      if (pos >= len) {
        throw new Error(`XML parse error at line ${tagLine}: unterminated tag <${tag}>`);
      }
      const c = s.charCodeAt(pos);
      if (c === 0x2f /* / */) {
        if (pos + 1 >= len || s.charCodeAt(pos + 1) !== 0x3e /* > */) {
          throw new Error(`XML parse error at line ${line}: expected '/>' in <${tag}>`);
        }
        selfClosing = true;
        pos += 2;
        break;
      }
      if (c === 0x3e /* > */) {
        pos++;
        break;
      }

      const attrStart = pos;
      while (pos < len && isNameChar(s.charCodeAt(pos))) pos++;
      const attrName = s.slice(attrStart, pos);
      if (!attrName) {
        throw new Error(`XML parse error at line ${line}: invalid attribute in <${tag}>`);
      }
      skipWs();
      if (pos >= len || s.charCodeAt(pos) !== 0x3d /* = */) {
        throw new Error(`XML parse error at line ${line}: expected '=' after attribute '${attrName}' in <${tag}>`);
      }
      pos++;
      skipWs();
      if (pos >= len) {
        throw new Error(`XML parse error at line ${line}: missing value for attribute '${attrName}'`);
      }
      const q = s.charCodeAt(pos);
      if (q !== 0x22 /* " */ && q !== 0x27 /* ' */) {
        throw new Error(`XML parse error at line ${line}: unquoted attribute '${attrName}' in <${tag}>`);
      }
      pos++;
      const valStart = pos;
      const valEnd = s.indexOf(q === 0x22 ? '"' : "'", pos);
      if (valEnd === -1) {
        throw new Error(`XML parse error at line ${line}: unterminated attribute value '${attrName}'`);
      }
      advanceLine(valStart, valEnd);
      const rawVal = s.slice(valStart, valEnd);
      if (attrName !== '__proto__' && attrName !== 'constructor' && attrName !== 'prototype') {
        attrs[attrName] = decodeEntities(rawVal);
      }
      pos = valEnd + 1;
    }

    if (++nodeCount > MAX_XML_NODES) {
      throw new Error(`XML document exceeds maximum element count (${MAX_XML_NODES})`);
    }
    if (stack.length >= MAX_XML_DEPTH) {
      throw new Error(`XML document exceeds maximum nesting depth (${MAX_XML_DEPTH})`);
    }

    const elem: XmlElement = { tag, attrs, children: [], text: '', line: tagLine };
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(elem);
    } else if (root !== null) {
      throw new Error(`XML parse error at line ${tagLine}: multiple root elements (<${root.tag}> and <${tag}>)`);
    } else {
      root = elem;
    }
    if (!selfClosing) {
      stack.push(elem);
    }
  }

  if (stack.length > 0) {
    const open = stack[stack.length - 1];
    throw new Error(`XML parse error: unclosed tag <${open.tag}> opened at line ${open.line}`);
  }
  if (!root) {
    throw new Error('XML parse error: empty document');
  }
  return root;
}

/** Returns the first direct child with the given tag name (stripping optional XML namespace prefix). */
export function childByTag(el: XmlElement, tag: string): XmlElement | undefined {
  for (const c of el.children) {
    if (localTag(c.tag) === tag) return c;
  }
  return undefined;
}

/** Returns all direct children with the given tag name. */
export function childrenByTag(el: XmlElement, tag: string): XmlElement[] {
  const out: XmlElement[] = [];
  for (const c of el.children) {
    if (localTag(c.tag) === tag) out.push(c);
  }
  return out;
}

/** Strips an optional namespace prefix (`foo:bar` -> `bar`). */
export function localTag(tag: string): string {
  const colon = tag.indexOf(':');
  return colon >= 0 ? tag.slice(colon + 1) : tag;
}
