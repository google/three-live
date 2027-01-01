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

//! Zero-dependency, XXE-safe XML DOM parser for URDF and COLLADA (`.dae`) files.
//!
//! Intentionally ignores external DTD / entity declarations (never performs I/O or entity
//! expansion beyond the five XML built-ins and numeric character references) and enforces
//! bounded element count and nesting depth.

use std::collections::BTreeMap;

const MAX_XML_NODES: usize = 2_000_000;
const MAX_XML_DEPTH: usize = 512;

#[derive(Debug, Clone)]
pub struct XmlElement {
    pub tag: String,
    pub attrs: BTreeMap<String, String>,
    pub children: Vec<XmlElement>,
    pub text: String,
    pub line: usize,
}

impl XmlElement {
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.get(name).map(String::as_str)
    }
}

fn decode_entities(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    // All XML built-ins and valid Unicode numeric character references (`&#x10FFFF;`) are <= 10 bytes.
    const MAX_ENTITY_SCAN: usize = 16;
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            let scan_end = (i + 1 + MAX_ENTITY_SCAN).min(bytes.len());
            let mut semi_pos = None;
            let mut j = i + 1;
            while j < scan_end {
                let b = bytes[j];
                if b == b';' {
                    semi_pos = Some(j);
                    break;
                }
                if b == b'&' || is_ws(b) {
                    break;
                }
                j += 1;
            }
            if let Some(semi) = semi_pos {
                let tok = &raw[i + 1..semi];
                let decoded = match tok {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    _ if tok.starts_with("#x") || tok.starts_with("#X") => {
                        u32::from_str_radix(&tok[2..], 16)
                            .ok()
                            .filter(|&cp| cp != 0)
                            .and_then(char::from_u32)
                    }
                    _ if tok.starts_with('#') => {
                        tok[1..].parse::<u32>().ok().filter(|&cp| cp != 0).and_then(char::from_u32)
                    }
                    _ => None,
                };
                if let Some(ch) = decoded {
                    out.push(ch);
                    i = semi + 1;
                    continue;
                }
            }
        }
        let ch = raw[i..].chars().next().expect("valid UTF-8 char");
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

#[inline]
fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r')
}

#[inline]
fn is_name_byte(b: u8) -> bool {
    !is_ws(b) && !matches!(b, b'=' | b'/' | b'>' | b'<' | b'"' | b'\'')
}

/// Parses an XML document string and returns its root element.
pub fn parse_xml(source: &str) -> Result<XmlElement, String> {
    let s = source.strip_prefix('\u{feff}').unwrap_or(source);
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut pos = 0usize;
    let mut line = 1usize;
    let mut node_count = 0usize;

    let count_newlines = |from: usize, to: usize| -> usize {
        bytes[from..to].iter().filter(|&&b| b == b'\n').count()
    };

    let skip_ws = |pos: &mut usize, line: &mut usize| {
        while *pos < len && is_ws(bytes[*pos]) {
            if bytes[*pos] == b'\n' {
                *line += 1;
            }
            *pos += 1;
        }
    };

    let mut stack: Vec<XmlElement> = Vec::new();
    let mut root: Option<XmlElement> = None;

    while pos < len {
        let Some(rel_lt) = s[pos..].find('<') else {
            if let Some(top) = stack.last_mut() {
                let chunk = &s[pos..];
                top.text.push_str(&decode_entities(chunk));
            } else if !s[pos..].trim().is_empty() {
                return Err(format!(
                    "XML parse error at line {line}: unexpected text outside root element"
                ));
            }
            break;
        };
        let lt = pos + rel_lt;
        if lt > pos {
            let chunk = &s[pos..lt];
            line += count_newlines(pos, lt);
            if let Some(top) = stack.last_mut() {
                top.text.push_str(&decode_entities(chunk));
            } else if !chunk.trim().is_empty() {
                return Err(format!(
                    "XML parse error at line {line}: unexpected text outside root element"
                ));
            }
            pos = lt;
        }

        // Comments: <!-- ... -->
        if s[pos..].starts_with("<!--") {
            let Some(rel_end) = s[pos + 4..].find("-->") else {
                return Err(format!("XML parse error at line {line}: unterminated comment"));
            };
            let next = pos + 4 + rel_end + 3;
            line += count_newlines(pos, next);
            pos = next;
            continue;
        }

        // CDATA: <![CDATA[ ... ]]>
        if s[pos..].starts_with("<![CDATA[") {
            let Some(rel_end) = s[pos + 9..].find("]]>") else {
                return Err(format!("XML parse error at line {line}: unterminated CDATA section"));
            };
            let cdata_end = pos + 9 + rel_end;
            if let Some(top) = stack.last_mut() {
                top.text.push_str(&s[pos + 9..cdata_end]);
            }
            let next = cdata_end + 3;
            line += count_newlines(pos, next);
            pos = next;
            continue;
        }

        // Processing instruction / XML declaration: <? ... ?>
        if s[pos..].starts_with("<?") {
            let Some(rel_end) = s[pos + 2..].find("?>") else {
                return Err(format!(
                    "XML parse error at line {line}: unterminated processing instruction"
                ));
            };
            let next = pos + 2 + rel_end + 2;
            line += count_newlines(pos, next);
            pos = next;
            continue;
        }

        // DOCTYPE declaration: skip without expanding DTDs (XXE-safe).
        if s[pos..].starts_with("<!DOCTYPE") || s[pos..].starts_with("<!doctype") {
            let mut depth = 0usize;
            let mut i = pos + 9;
            let mut quote = 0u8;
            while i < len {
                let c = bytes[i];
                if c == b'\n' {
                    line += 1;
                }
                if quote != 0 {
                    if c == quote {
                        quote = 0;
                    }
                } else if c == b'"' || c == b'\'' {
                    quote = c;
                } else if c == b'[' {
                    depth += 1;
                } else if c == b']' {
                    depth = depth.saturating_sub(1);
                } else if c == b'>' && depth == 0 {
                    i += 1;
                    break;
                }
                i += 1;
            }
            pos = i;
            continue;
        }

        // Closing tag: </tag>
        if s[pos..].starts_with("</") {
            let start_line = line;
            pos += 2;
            skip_ws(&mut pos, &mut line);
            let name_start = pos;
            while pos < len && is_name_byte(bytes[pos]) {
                pos += 1;
            }
            let close_tag = &s[name_start..pos];
            skip_ws(&mut pos, &mut line);
            if pos >= len || bytes[pos] != b'>' {
                return Err(format!(
                    "XML parse error at line {start_line}: expected '>' in closing tag </{close_tag}>"
                ));
            }
            pos += 1;
            let Some(open) = stack.pop() else {
                return Err(format!(
                    "XML parse error at line {start_line}: unexpected closing tag </{close_tag}>"
                ));
            };
            if open.tag != close_tag {
                return Err(format!(
                    "XML parse error at line {start_line}: mismatched closing tag </{close_tag}> (expected </{}>)",
                    open.tag
                ));
            }
            if let Some(parent) = stack.last_mut() {
                parent.children.push(open);
            } else if root.is_some() {
                return Err(format!(
                    "XML parse error at line {start_line}: multiple root elements"
                ));
            } else {
                root = Some(open);
            }
            continue;
        }

        // Opening tag: <tag attr="val" ... [/]>
        let tag_line = line;
        pos += 1; // skip '<'
        let name_start = pos;
        while pos < len && is_name_byte(bytes[pos]) {
            pos += 1;
        }
        let tag = s[name_start..pos].to_string();
        if tag.is_empty() {
            return Err(format!("XML parse error at line {tag_line}: empty tag name"));
        }

        let mut attrs = BTreeMap::new();
        let mut self_closing = false;
        while pos < len {
            skip_ws(&mut pos, &mut line);
            if pos >= len {
                return Err(format!(
                    "XML parse error at line {tag_line}: unterminated tag <{tag}>"
                ));
            }
            let c = bytes[pos];
            if c == b'/' {
                if pos + 1 >= len || bytes[pos + 1] != b'>' {
                    return Err(format!(
                        "XML parse error at line {line}: expected '/>' in <{tag}>"
                    ));
                }
                self_closing = true;
                pos += 2;
                break;
            }
            if c == b'>' {
                pos += 1;
                break;
            }

            let attr_start = pos;
            while pos < len && is_name_byte(bytes[pos]) {
                pos += 1;
            }
            let attr_name = &s[attr_start..pos];
            if attr_name.is_empty() {
                return Err(format!(
                    "XML parse error at line {line}: invalid attribute in <{tag}>"
                ));
            }
            skip_ws(&mut pos, &mut line);
            if pos >= len || bytes[pos] != b'=' {
                return Err(format!(
                    "XML parse error at line {line}: expected '=' after attribute '{attr_name}' in <{tag}>"
                ));
            }
            pos += 1;
            skip_ws(&mut pos, &mut line);
            if pos >= len {
                return Err(format!(
                    "XML parse error at line {line}: missing value for attribute '{attr_name}'"
                ));
            }
            let q = bytes[pos];
            if q != b'"' && q != b'\'' {
                return Err(format!(
                    "XML parse error at line {line}: unquoted attribute '{attr_name}' in <{tag}>"
                ));
            }
            pos += 1;
            let val_start = pos;
            let q_char = q as char;
            let Some(rel_end) = s[pos..].find(q_char) else {
                return Err(format!(
                    "XML parse error at line {line}: unterminated attribute value '{attr_name}'"
                ));
            };
            let val_end = pos + rel_end;
            line += count_newlines(val_start, val_end);
            attrs.insert(attr_name.to_string(), decode_entities(&s[val_start..val_end]));
            pos = val_end + 1;
        }

        node_count += 1;
        if node_count > MAX_XML_NODES {
            return Err(format!("XML document exceeds maximum element count ({MAX_XML_NODES})"));
        }
        if stack.len() >= MAX_XML_DEPTH {
            return Err(format!("XML document exceeds maximum nesting depth ({MAX_XML_DEPTH})"));
        }

        let elem =
            XmlElement { tag, attrs, children: Vec::new(), text: String::new(), line: tag_line };
        if self_closing {
            if let Some(parent) = stack.last_mut() {
                parent.children.push(elem);
            } else if let Some(ref existing) = root {
                return Err(format!(
                    "XML parse error at line {tag_line}: multiple root elements (<{}> and <{}>)",
                    existing.tag, elem.tag
                ));
            } else {
                root = Some(elem);
            }
        } else {
            if stack.is_empty() {
                if let Some(ref existing) = root {
                    return Err(format!(
                        "XML parse error at line {tag_line}: multiple root elements (<{}> and <{}>)",
                        existing.tag, elem.tag
                    ));
                }
            }
            stack.push(elem);
        }
    }

    if let Some(open) = stack.last() {
        return Err(format!(
            "XML parse error: unclosed tag <{}> opened at line {}",
            open.tag, open.line
        ));
    }
    root.ok_or_else(|| "XML parse error: empty document".to_string())
}

/// Strips an optional namespace prefix (`foo:bar` -> `bar`).
#[inline]
pub fn local_tag(tag: &str) -> &str {
    match tag.find(':') {
        Some(idx) => &tag[idx + 1..],
        None => tag,
    }
}

/// Returns the first direct child matching `tag` (ignoring optional namespace prefix).
pub fn child_by_tag<'a>(el: &'a XmlElement, tag: &str) -> Option<&'a XmlElement> {
    el.children.iter().find(|c| local_tag(&c.tag) == tag)
}

/// Returns an iterator over all direct children matching `tag`.
pub fn children_by_tag<'a>(
    el: &'a XmlElement,
    tag: &'a str,
) -> impl Iterator<Item = &'a XmlElement> {
    el.children.iter().filter(move |c| local_tag(&c.tag) == tag)
}
