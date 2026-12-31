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

//! A small JSON reader for the simulation core.
//!
//! The mobile `kernels` library is built without `serde_json`, so the scene description and
//! `userData.xr` settings are read with this instead. It accepts standard JSON, with limits on
//! nesting depth so hostile input cannot overflow the stack.

/// Deepest allowed nesting of arrays and objects.
const MAX_DEPTH: usize = 64;

/// A parsed JSON value. Object keys keep their order; the last duplicate wins on lookup.
#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    /// Parses a complete document, or returns `None` when it is not valid JSON.
    pub fn parse(text: &str) -> Option<Json> {
        let mut p = Parser { s: text.as_bytes(), text, i: 0 };
        let v = p.value(0)?;
        p.space();
        (p.i == p.s.len()).then_some(v)
    }

    /// Looks up an object member. `null` members count as missing, like `??` in TypeScript.
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(m) => {
                m.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v).filter(|v| **v != Json::Null)
            }
            _ => None,
        }
    }

    /// The first present member among `keys`.
    pub fn first(&self, keys: &[&str]) -> Option<&Json> {
        keys.iter().find_map(|k| self.get(k))
    }

    pub fn num(&self) -> Option<f64> {
        match self {
            Json::Num(v) if v.is_finite() => Some(*v),
            _ => None,
        }
    }

    pub fn str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s),
            _ => None,
        }
    }

    pub fn arr(&self) -> Option<&[Json]> {
        match self {
            Json::Arr(a) => Some(a),
            _ => None,
        }
    }

    pub fn is_obj(&self) -> bool {
        matches!(self, Json::Obj(_))
    }

    /// JavaScript truthiness.
    pub fn truthy(&self) -> bool {
        match self {
            Json::Null => false,
            Json::Bool(b) => *b,
            Json::Num(n) => *n != 0.0 && !n.is_nan(),
            Json::Str(s) => !s.is_empty(),
            _ => true,
        }
    }

    /// The first three entries when they are all finite numbers.
    pub fn vec3(&self) -> Option<[f64; 3]> {
        let a = self.arr()?;
        Some([a.first()?.num()?, a.get(1)?.num()?, a.get(2)?.num()?])
    }

    /// The first four entries when they are all finite numbers.
    pub fn vec4(&self) -> Option<[f64; 4]> {
        let [x, y, z] = self.vec3()?;
        Some([x, y, z, self.arr()?.get(3)?.num()?])
    }
}

struct Parser<'a> {
    s: &'a [u8],
    text: &'a str,
    i: usize,
}

impl Parser<'_> {
    fn space(&mut self) {
        while matches!(self.s.get(self.i), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.i += 1;
        }
    }

    fn eat(&mut self, c: u8) -> bool {
        self.space();
        let hit = self.s.get(self.i) == Some(&c);
        self.i += hit as usize;
        hit
    }

    fn word(&mut self, w: &str, v: Json) -> Option<Json> {
        let hit = self.s[self.i..].starts_with(w.as_bytes());
        self.i += w.len();
        hit.then_some(v)
    }

    fn value(&mut self, depth: usize) -> Option<Json> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.space();
        match *self.s.get(self.i)? {
            b'n' => self.word("null", Json::Null),
            b't' => self.word("true", Json::Bool(true)),
            b'f' => self.word("false", Json::Bool(false)),
            b'"' => self.string().map(Json::Str),
            b'[' => {
                self.i += 1;
                let mut out = Vec::new();
                if self.eat(b']') {
                    return Some(Json::Arr(out));
                }
                loop {
                    out.push(self.value(depth + 1)?);
                    if self.eat(b']') {
                        return Some(Json::Arr(out));
                    }
                    if !self.eat(b',') {
                        return None;
                    }
                }
            }
            b'{' => {
                self.i += 1;
                let mut out = Vec::new();
                if self.eat(b'}') {
                    return Some(Json::Obj(out));
                }
                loop {
                    self.space();
                    let k = self.string()?;
                    if !self.eat(b':') {
                        return None;
                    }
                    out.push((k, self.value(depth + 1)?));
                    if self.eat(b'}') {
                        return Some(Json::Obj(out));
                    }
                    if !self.eat(b',') {
                        return None;
                    }
                }
            }
            b'-' | b'0'..=b'9' => {
                let start = self.i;
                while matches!(
                    self.s.get(self.i),
                    Some(b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E')
                ) {
                    self.i += 1;
                }
                self.text[start..self.i].parse().ok().map(Json::Num)
            }
            _ => None,
        }
    }

    fn hex4(&mut self) -> Option<u32> {
        let v = u32::from_str_radix(self.text.get(self.i..self.i + 4)?, 16).ok()?;
        self.i += 4;
        Some(v)
    }

    fn string(&mut self) -> Option<String> {
        if self.s.get(self.i) != Some(&b'"') {
            return None;
        }
        self.i += 1;
        let mut out = String::new();
        loop {
            let start = self.i;
            while !matches!(self.s.get(self.i)?, b'"' | b'\\') {
                self.i += 1;
            }
            out.push_str(&self.text[start..self.i]);
            self.i += 1;
            if self.s[self.i - 1] == b'"' {
                return Some(out);
            }
            let c = *self.s.get(self.i)?;
            self.i += 1;
            out.push(match c {
                b'"' | b'\\' | b'/' => c as char,
                b'b' => '\u{8}',
                b'f' => '\u{c}',
                b'n' => '\n',
                b'r' => '\r',
                b't' => '\t',
                b'u' => {
                    let mut u = self.hex4()?;
                    if (0xD800..0xDC00).contains(&u) && self.s[self.i..].starts_with(b"\\u") {
                        self.i += 2;
                        let lo = self.hex4()?;
                        if (0xDC00..0xE000).contains(&lo) {
                            u = 0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00);
                        }
                    }
                    char::from_u32(u).unwrap_or('\u{FFFD}')
                }
                _ => return None,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_values_and_escapes() {
        let v = Json::parse(
            r#" {"a": [1, -2.5e1, true, null], "b": "x\n\u00e9\ud83d\ude00\"", "c": {}} "#,
        )
        .unwrap();
        assert_eq!(v.get("a").unwrap().arr().unwrap()[1], Json::Num(-25.0));
        assert_eq!(v.get("b").unwrap().str().unwrap(), "x\né😀\"");
        assert!(v.get("c").unwrap().is_obj());
        assert_eq!(Json::parse(r#"{"k":1,"k":2}"#).unwrap().get("k"), Some(&Json::Num(2.0)));
        assert_eq!(Json::parse(r#"{"k":null}"#).unwrap().get("k"), None);
    }

    #[test]
    fn rejects_bad_input_without_panicking() {
        for bad in [
            "",
            "{",
            "[1,",
            "\"abc",
            "{\"a\"}",
            "nul",
            "1 2",
            "\"\\u12",
            "\"\\u12é4\"",
            "-",
            "[1 2]",
        ] {
            assert_eq!(Json::parse(bad), None, "{bad}");
        }
        assert_eq!(Json::parse(&"[".repeat(100_000)), None);
    }
}
