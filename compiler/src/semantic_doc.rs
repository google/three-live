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

//! Phase N4 Semantic Scene Document store & JSON protocol in pure Rust.
//!
//! Mirrors `three-live/src/semantic-document.ts` (`get`, `find`, `describeType`,
//! `listTypes`, `apply`, `undo`, `redo`, `serialize`, `load`, `toScript`) and
//! compiles documents via the existing `transcode_three_to_glb` pipeline.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::sync::{Arc, OnceLock, RwLock};

pub const MAX_SEMANTIC_UNDO_DEPTH: usize = 32;
pub const MAX_SEMANTIC_NODES: usize = 1024;
pub const MAX_SEMANTIC_DOMAIN_PACKS: usize = 64;
pub const MAX_SEMANTIC_DOMAIN_PACK_NAME_CHARS: usize = 128;
pub const DEFAULT_SEMANTIC_MATERIAL: (u32, f64, f64) = (0x94a3b8, 0.5, 0.1);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticTransform {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rotation: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scale: Option<[f64; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticRelationship {
    pub kind: String,
    pub target_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub child_frame: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_frame: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub oppose: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roll_deg: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticNode {
    pub id: String,
    #[serde(rename = "type")]
    pub node_type: String,
    pub type_version: u32,
    pub props: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transform: Option<SemanticTransform>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relationships: Option<Vec<SemanticRelationship>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub material: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dataset: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticDocumentJson {
    pub schema_version: u32,
    pub document_id: String,
    pub revision: u64,
    pub nodes: BTreeMap<String, SemanticNode>,
    #[serde(default)]
    pub lighting_stale: bool,
}

/// Context passed to a registered [`SemanticScriptEmitter`] during `to_script()`.
pub struct SemanticScriptContext<'a> {
    pub id: &'a str,
    pub node: &'a SemanticNode,
    pub var_name: &'a str,
    pub nodes: &'a BTreeMap<String, SemanticNode>,
    pub vars: &'a BTreeMap<String, String>,
    pub color: &'a Value,
    pub roughness: f64,
    pub metalness: f64,
}

/// Callback emitting Three.js construction statements for one semantic node.
pub type SemanticScriptEmitter =
    Arc<dyn Fn(&SemanticScriptContext<'_>, &mut Vec<String>) -> Result<(), String> + Send + Sync>;

#[derive(Debug, Clone)]
pub struct SemanticFieldDef {
    pub name: Cow<'static, str>,
    pub kind: Cow<'static, str>,
    pub default: Value,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub unit: Option<Cow<'static, str>>,
    pub enum_values: Vec<Cow<'static, str>>,
}

#[derive(Clone)]
pub struct SemanticTypeDef {
    pub node_type: Cow<'static, str>,
    pub type_version: u32,
    pub description: Cow<'static, str>,
    pub fields: Vec<SemanticFieldDef>,
    pub default_material: (u32, f64, f64),
    pub endpoint_routed: bool,
    pub emit_script: Option<SemanticScriptEmitter>,
}

impl fmt::Debug for SemanticTypeDef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SemanticTypeDef")
            .field("node_type", &self.node_type)
            .field("type_version", &self.type_version)
            .field("description", &self.description)
            .field("fields", &self.fields)
            .field("default_material", &self.default_material)
            .field("endpoint_routed", &self.endpoint_routed)
            .field("has_emit_script", &self.emit_script.is_some())
            .finish()
    }
}

/// Named bundle of pluggable Layer 4 or third-party semantic node types.
#[derive(Debug, Clone)]
pub struct SemanticDomainPack {
    pub name: String,
    pub types: Vec<SemanticTypeDef>,
}

static SEMANTIC_DOMAIN_PACKS: OnceLock<RwLock<Vec<SemanticDomainPack>>> = OnceLock::new();

fn domain_pack_registry() -> &'static RwLock<Vec<SemanticDomainPack>> {
    SEMANTIC_DOMAIN_PACKS.get_or_init(|| RwLock::new(Vec::new()))
}

fn trim_identifier(raw: &str) -> &str {
    raw.trim_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}')
}

fn validate_identifier(raw: &str, label: &str) -> Result<String, String> {
    if raw.contains('\0') {
        return Err(format!("{label} must not contain NUL bytes"));
    }
    let trimmed = trim_identifier(raw);
    if trimmed.is_empty() || trimmed.chars().count() > MAX_SEMANTIC_DOMAIN_PACK_NAME_CHARS {
        return Err(format!(
            "{label} must be 1..={MAX_SEMANTIC_DOMAIN_PACK_NAME_CHARS} characters"
        ));
    }
    Ok(trimmed.to_string())
}

fn normalize_domain_pack(pack: SemanticDomainPack) -> Result<SemanticDomainPack, String> {
    let name = validate_identifier(&pack.name, "SemanticDomainPack.name")?;
    let mut seen = BTreeSet::new();
    let mut types = Vec::with_capacity(pack.types.len());
    for mut t in pack.types {
        let tn = validate_identifier(t.node_type.as_ref(), "SemanticTypeDef.node_type")?;
        if !seen.insert(tn.clone()) {
            return Err(format!("SemanticDomainPack '{name}': duplicate semantic type '{tn}'"));
        }
        if tn != t.node_type.as_ref() {
            t.node_type = Cow::Owned(tn);
        }
        types.push(t);
    }
    Ok(SemanticDomainPack { name, types })
}

/// Atomically validates and registers (or replaces by `pack.name`) a batch of pluggable semantic
/// domain-type packs globally. Either all packs are registered or none are.
pub fn register_semantic_domain_packs(
    packs_in: impl IntoIterator<Item = SemanticDomainPack>,
) -> Result<(), String> {
    let normalized: Vec<SemanticDomainPack> =
        packs_in.into_iter().map(normalize_domain_pack).collect::<Result<_, _>>()?;
    let mut packs = domain_pack_registry().write().unwrap_or_else(|p| p.into_inner());
    let mut new_names = BTreeSet::new();
    for p in &normalized {
        if !packs.iter().any(|existing| existing.name == p.name) {
            new_names.insert(p.name.as_str());
        }
    }
    if packs.len() + new_names.len() > MAX_SEMANTIC_DOMAIN_PACKS {
        return Err(format!(
            "Cannot register {} new semantic domain pack(s): limit of {MAX_SEMANTIC_DOMAIN_PACKS} packs exceeded (currently {})",
            new_names.len(),
            packs.len()
        ));
    }
    for norm in normalized {
        if let Some(existing) = packs.iter_mut().find(|p| p.name == norm.name) {
            *existing = norm;
        } else {
            packs.push(norm);
        }
    }
    Ok(())
}

/// Registers (or replaces by `pack.name`) a pluggable semantic domain-type pack globally so
/// subsequent [`SemanticDocumentStore::new`] instances include it automatically.
pub fn register_semantic_domain_pack(pack: SemanticDomainPack) -> Result<(), String> {
    register_semantic_domain_packs(std::iter::once(pack))
}

/// Removes a globally registered semantic domain pack by name. Returns `true` if removed.
pub fn unregister_semantic_domain_pack(name: &str) -> bool {
    let trimmed = trim_identifier(name);
    if trimmed.is_empty() {
        return false;
    }
    let mut packs = domain_pack_registry().write().unwrap_or_else(|p| p.into_inner());
    let before = packs.len();
    packs.retain(|p| p.name != trimmed);
    packs.len() != before
}

/// Clears all globally registered semantic domain packs.
pub fn clear_semantic_domain_packs() {
    domain_pack_registry().write().unwrap_or_else(|p| p.into_inner()).clear();
}

/// Returns the names of all globally registered semantic domain packs in registration order.
pub fn registered_semantic_domain_packs() -> Vec<String> {
    domain_pack_registry()
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .iter()
        .map(|p| p.name.clone())
        .collect()
}

/// Built-in core Layer 3 node types (`core.box`, `core.cylinder`, `core.group`).
pub fn core_semantic_types() -> Vec<SemanticTypeDef> {
    vec![
        SemanticTypeDef {
            node_type: Cow::Borrowed("core.box"),
            type_version: 1,
            description: Cow::Borrowed("Axis-aligned parametric box primitive"),
            fields: vec![
                SemanticFieldDef {
                    name: Cow::Borrowed("width"),
                    kind: Cow::Borrowed("number"),
                    default: json!(1.0),
                    min: Some(0.001),
                    max: Some(100.0),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("height"),
                    kind: Cow::Borrowed("number"),
                    default: json!(1.0),
                    min: Some(0.001),
                    max: Some(100.0),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("depth"),
                    kind: Cow::Borrowed("number"),
                    default: json!(1.0),
                    min: Some(0.001),
                    max: Some(100.0),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
            ],
            default_material: DEFAULT_SEMANTIC_MATERIAL,
            endpoint_routed: false,
            emit_script: Some(Arc::new(|ctx, lines| {
                let (n, v, color, rough, metal) =
                    (ctx.node, ctx.var_name, ctx.color, ctx.roughness, ctx.metalness);
                let w = n.props.get("width").and_then(|x| x.as_f64()).unwrap_or(1.0);
                let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(1.0);
                let d = n.props.get("depth").and_then(|x| x.as_f64()).unwrap_or(1.0);
                lines.push(format!(
                    "const {v} = new THREE.Mesh(new THREE.BoxGeometry({w}, {h}, {d}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                ));
                Ok(())
            })),
        },
        SemanticTypeDef {
            node_type: Cow::Borrowed("core.cylinder"),
            type_version: 1,
            description: Cow::Borrowed("Parametric cylinder primitive"),
            fields: vec![
                SemanticFieldDef {
                    name: Cow::Borrowed("radiusTop"),
                    kind: Cow::Borrowed("number"),
                    default: json!(0.5),
                    min: Some(0.0),
                    max: Some(100.0),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("radiusBottom"),
                    kind: Cow::Borrowed("number"),
                    default: json!(0.5),
                    min: Some(0.0),
                    max: Some(100.0),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("height"),
                    kind: Cow::Borrowed("number"),
                    default: json!(1.0),
                    min: Some(0.001),
                    max: Some(100.0),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("radialSegments"),
                    kind: Cow::Borrowed("integer"),
                    default: json!(24),
                    min: Some(3.0),
                    max: Some(128.0),
                    unit: None,
                    enum_values: Vec::new(),
                },
            ],
            default_material: DEFAULT_SEMANTIC_MATERIAL,
            endpoint_routed: false,
            emit_script: Some(Arc::new(|ctx, lines| {
                let (n, v, color, rough, metal) =
                    (ctx.node, ctx.var_name, ctx.color, ctx.roughness, ctx.metalness);
                let rt = n.props.get("radiusTop").and_then(|x| x.as_f64()).unwrap_or(0.5);
                let rb = n.props.get("radiusBottom").and_then(|x| x.as_f64()).unwrap_or(0.5);
                let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(1.0);
                let segs = n.props.get("radialSegments").and_then(|x| x.as_i64()).unwrap_or(24);
                lines.push(format!(
                    "const {v} = new THREE.Mesh(new THREE.CylinderGeometry({rt}, {rb}, {h}, {segs}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                ));
                Ok(())
            })),
        },
        SemanticTypeDef {
            node_type: Cow::Borrowed("core.group"),
            type_version: 1,
            description: Cow::Borrowed("Semantic grouping node"),
            fields: Vec::new(),
            default_material: DEFAULT_SEMANTIC_MATERIAL,
            endpoint_routed: false,
            emit_script: Some(Arc::new(|ctx, lines| {
                lines.push(format!("const {} = new THREE.Group();", ctx.var_name));
                Ok(())
            })),
        },
    ]
}

pub struct SemanticDocumentStore {
    doc: SemanticDocumentJson,
    registry: BTreeMap<String, SemanticTypeDef>,
    undo_stack: Vec<SemanticDocumentJson>,
    redo_stack: Vec<SemanticDocumentJson>,
}

impl SemanticDocumentStore {
    /// Creates a pure Layer 3 store containing only core types (`core.box`, `core.cylinder`,
    /// `core.group`), ignoring any globally registered domain packs.
    pub fn new_core(document_id: impl Into<String>) -> Self {
        let mut registry = BTreeMap::new();
        for def in core_semantic_types() {
            registry.insert(def.node_type.to_string(), def);
        }
        Self {
            doc: SemanticDocumentJson {
                schema_version: 1,
                document_id: document_id.into(),
                revision: 0,
                nodes: BTreeMap::new(),
                lighting_stale: false,
            },
            registry,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        }
    }

    /// Creates a store with core Layer 3 types plus any domain packs registered globally via
    /// [`register_semantic_domain_pack`].
    pub fn new(document_id: impl Into<String>) -> Self {
        let mut store = Self::new_core(document_id);
        let packs = domain_pack_registry().read().unwrap_or_else(|p| p.into_inner()).clone();
        for pack in packs {
            for def in pack.types {
                store.registry.insert(def.node_type.to_string(), def);
            }
        }
        store
    }

    /// Creates a store with core types, globally registered packs, and the explicit `packs`.
    pub fn with_domain_packs(
        document_id: impl Into<String>,
        packs: impl IntoIterator<Item = SemanticDomainPack>,
    ) -> Result<Self, String> {
        let mut store = Self::new(document_id);
        for pack in packs {
            store.register_domain_pack(pack)?;
        }
        Ok(store)
    }

    /// Creates a store with only core types plus the explicit `packs` (ignoring global packs).
    pub fn with_domain_packs_core(
        document_id: impl Into<String>,
        packs: impl IntoIterator<Item = SemanticDomainPack>,
    ) -> Result<Self, String> {
        let mut store = Self::new_core(document_id);
        for pack in packs {
            store.register_domain_pack(pack)?;
        }
        Ok(store)
    }

    /// Registers (or replaces) a single semantic node type definition on this store.
    pub fn register_type(&mut self, mut def: SemanticTypeDef) -> Result<(), String> {
        let tn = validate_identifier(def.node_type.as_ref(), "SemanticTypeDef.node_type")?;
        if tn != def.node_type.as_ref() {
            def.node_type = Cow::Owned(tn.clone());
        }
        self.registry.insert(tn, def);
        Ok(())
    }

    /// Unregisters a node type definition from this store. Returns `true` if removed.
    pub fn unregister_type(&mut self, type_name: &str) -> bool {
        let trimmed = trim_identifier(type_name);
        if trimmed.is_empty() {
            return false;
        }
        self.registry.remove(trimmed).is_some()
    }

    /// Atomically validates and registers all type definitions in `pack` on this store.
    pub fn register_domain_pack(&mut self, pack: SemanticDomainPack) -> Result<(), String> {
        let normalized = normalize_domain_pack(pack)?;
        for def in normalized.types {
            self.registry.insert(def.node_type.to_string(), def);
        }
        Ok(())
    }

    pub fn revision(&self) -> u64 {
        self.doc.revision
    }

    pub fn owns_node(&self, id: &str) -> bool {
        self.doc.nodes.contains_key(id)
    }

    fn validate_transform(t: &SemanticTransform) -> Result<(), String> {
        for (name, opt) in [("position", t.position), ("rotation", t.rotation), ("scale", t.scale)]
        {
            if let Some(arr) = opt {
                if !arr.iter().all(|v| v.is_finite()) {
                    return Err(format!("transform.{name} must be finite [x, y, z]"));
                }
            }
        }
        Ok(())
    }

    fn validate_material(m: &Map<String, Value>) -> Result<(), String> {
        if let Some(c) = m.get("color") {
            let ok_num = c.as_f64().is_some_and(|n| n.is_finite());
            let ok_str = c.as_str().is_some_and(|s| s.len() <= 64);
            if !ok_num && !ok_str {
                return Err("material.color must be a finite number or color string".into());
            }
        }
        for key in ["roughness", "metalness"] {
            if let Some(v) = m.get(key) {
                let ok = v.as_f64().is_some_and(|n| n.is_finite() && (0.0..=1.0).contains(&n));
                if !ok {
                    return Err(format!("material.{key} must be a finite number in [0, 1]"));
                }
            }
        }
        Ok(())
    }

    fn sanitize_comment(s: &str) -> String {
        s.chars()
            .map(|c| {
                if c == '\r' || c == '\n' || c == '\u{2028}' || c == '\u{2029}' || c.is_control() {
                    ' '
                } else {
                    c
                }
            })
            .collect::<String>()
            .replace("</", "<\\/")
    }

    fn validate_props(
        def: &SemanticTypeDef,
        raw: &Map<String, Value>,
    ) -> Result<Map<String, Value>, String> {
        let mut out = Map::new();
        for k in raw.keys() {
            if !def.fields.iter().any(|f| f.name.as_ref() == k) {
                return Err(format!("Unknown property \"{k}\" for type \"{}\"", def.node_type));
            }
        }
        for f in &def.fields {
            match raw.get(f.name.as_ref()) {
                None => {
                    out.insert(f.name.to_string(), f.default.clone());
                }
                Some(v) => {
                    if f.kind == "number" || f.kind == "integer" {
                        let n = v.as_f64().filter(|x| x.is_finite()).ok_or_else(|| {
                            format!("Property \"{}\" must be finite {}", f.name, f.kind)
                        })?;
                        let val = if f.kind == "integer" { n.round() } else { n };
                        if let Some(lo) = f.min {
                            if val < lo {
                                return Err(format!(
                                    "Property \"{}\" ({val}) below min {lo}",
                                    f.name
                                ));
                            }
                        }
                        if let Some(hi) = f.max {
                            if val > hi {
                                return Err(format!(
                                    "Property \"{}\" ({val}) above max {hi}",
                                    f.name
                                ));
                            }
                        }
                        out.insert(
                            f.name.to_string(),
                            if f.kind == "integer" { json!(val as i64) } else { json!(val) },
                        );
                    } else if f.kind == "boolean" {
                        let b = v
                            .as_bool()
                            .ok_or_else(|| format!("Property \"{}\" must be boolean", f.name))?;
                        out.insert(f.name.to_string(), json!(b));
                    } else if f.kind == "vec3" {
                        let arr = v.as_array().filter(|a| a.len() == 3).ok_or_else(|| {
                            format!("Property \"{}\" must be a finite [x, y, z] tuple", f.name)
                        })?;
                        let mut nums = Vec::with_capacity(3);
                        for item in arr {
                            let x = item.as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                                format!("Property \"{}\" must be a finite [x, y, z] tuple", f.name)
                            })?;
                            nums.push(x);
                        }
                        out.insert(f.name.to_string(), json!(nums));
                    } else if f.kind == "string" || f.kind == "enum" {
                        let s = v
                            .as_str()
                            .ok_or_else(|| format!("Property \"{}\" must be a string", f.name))?;
                        if f.kind == "enum" || !f.enum_values.is_empty() {
                            let allowed = &f.enum_values;
                            if !allowed.iter().any(|a| a.as_ref() == s) {
                                return Err(format!(
                                    "Property \"{}\" value \"{s}\" not in allowed enum {:?}",
                                    f.name, allowed
                                ));
                            }
                        }
                        out.insert(f.name.to_string(), json!(s));
                    } else {
                        out.insert(f.name.to_string(), v.clone());
                    }
                }
            }
        }
        Ok(out)
    }

    fn check_acyclic(nodes: &BTreeMap<String, SemanticNode>) -> Result<(), (&'static str, String)> {
        let mut state: BTreeMap<&str, u8> = BTreeMap::new();
        fn dfs<'a>(
            id: &'a str,
            nodes: &'a BTreeMap<String, SemanticNode>,
            state: &mut BTreeMap<&'a str, u8>,
        ) -> Result<(), (&'static str, String)> {
            state.insert(id, 1);
            if let Some(node) = nodes.get(id) {
                if let Some(rels) = &node.relationships {
                    for rel in rels {
                        if rel.kind == "associatedWith" {
                            continue;
                        }
                        if !nodes.contains_key(&rel.target_id) {
                            return Err((
                                "VALIDATION_ERROR",
                                format!(
                                    "Node \"{id}\" references missing target \"{}\"",
                                    rel.target_id
                                ),
                            ));
                        }
                        match state.get(rel.target_id.as_str()).copied().unwrap_or(0) {
                            1 => {
                                return Err((
                                    "CYCLE_ERROR",
                                    format!(
                                        "Acyclic relationship cycle detected: \"{id}\" -> \"{}\" ({})",
                                        rel.target_id, rel.kind
                                    ),
                                ));
                            }
                            0 => dfs(rel.target_id.as_str(), nodes, state)?,
                            _ => {}
                        }
                    }
                }
            }
            state.insert(id, 2);
            Ok(())
        }
        for id in nodes.keys() {
            if state.get(id.as_str()).copied().unwrap_or(0) == 0 {
                dfs(id.as_str(), nodes, &mut state)?;
            }
        }
        Ok(())
    }

    pub fn to_script(&self) -> Result<String, String> {
        let mut lines = vec![format!(
            "// SemanticDocument \"{}\" rev={}",
            Self::sanitize_comment(&self.doc.document_id),
            self.doc.revision
        )];
        let mut visited = BTreeSet::new();
        let mut ordered: Vec<&str> = Vec::new();
        fn topo<'a>(
            id: &'a str,
            nodes: &'a BTreeMap<String, SemanticNode>,
            visited: &mut BTreeSet<&'a str>,
            ordered: &mut Vec<&'a str>,
        ) {
            if !visited.insert(id) {
                return;
            }
            if let Some(n) = nodes.get(id) {
                if let Some(rels) = &n.relationships {
                    for r in rels {
                        if r.kind != "associatedWith" {
                            if let Some((k, _)) = nodes.get_key_value(&r.target_id) {
                                topo(k.as_str(), nodes, visited, ordered);
                            }
                        }
                    }
                }
            }
            ordered.push(id);
        }
        for id in self.doc.nodes.keys() {
            topo(id.as_str(), &self.doc.nodes, &mut visited, &mut ordered);
        }
        let mut vars: BTreeMap<String, String> = BTreeMap::new();
        for (i, id) in ordered.iter().enumerate() {
            vars.insert((*id).to_string(), format!("n_{i}"));
        }
        for id in &ordered {
            let n = &self.doc.nodes[*id];
            let v = &vars[*id];
            let def = self.registry.get(&n.node_type);
            let (def_col, def_rough, def_metal) =
                def.map(|d| d.default_material).unwrap_or(DEFAULT_SEMANTIC_MATERIAL);
            let color = n
                .material
                .as_ref()
                .and_then(|m| m.get("color"))
                .cloned()
                .unwrap_or_else(|| json!(def_col));
            let rough = n
                .material
                .as_ref()
                .and_then(|m| m.get("roughness"))
                .and_then(|x| x.as_f64())
                .unwrap_or(def_rough);
            let metal = n
                .material
                .as_ref()
                .and_then(|m| m.get("metalness"))
                .and_then(|x| x.as_f64())
                .unwrap_or(def_metal);
            let Some(emitter) = def.and_then(|d| d.emit_script.as_ref()) else {
                return Err(format!(
                    "No Rust script emitter for semantic type \"{}\"",
                    n.node_type
                ));
            };
            let ctx = SemanticScriptContext {
                id,
                node: n,
                var_name: v.as_str(),
                nodes: &self.doc.nodes,
                vars: &vars,
                color: &color,
                roughness: rough,
                metalness: metal,
            };
            emitter(&ctx, &mut lines)?;
            lines.push(format!("{v}.name = {};", serde_json::to_string(&n.id).unwrap()));
            let mut sem_ud = json!({"semanticId": n.id, "semanticType": n.node_type});
            if let Some(layer) = &n.layer {
                sem_ud["layer"] = json!(layer);
            }
            lines.push(format!("{v}.userData = Object.assign({v}.userData || {{}}, {sem_ud});"));
            let is_endpoint_routed = def.is_some_and(|d| d.endpoint_routed);
            let has_attached_endpoints = is_endpoint_routed
                && n.relationships
                    .as_ref()
                    .is_some_and(|rs| rs.iter().any(|r| r.kind == "attachedTo"));
            if !has_attached_endpoints {
                if let Some(tr) = &n.transform {
                    if let Some(p) = tr.position {
                        lines.push(format!("{v}.position.set({}, {}, {});", p[0], p[1], p[2]));
                    }
                    if let Some(r) = tr.rotation {
                        lines.push(format!("{v}.rotation.set({}, {}, {});", r[0], r[1], r[2]));
                    }
                    if let Some(s) = tr.scale {
                        lines.push(format!("{v}.scale.set({}, {}, {});", s[0], s[1], s[2]));
                    }
                }
            }
            let attach_rel = if is_endpoint_routed {
                None
            } else {
                n.relationships.as_ref().and_then(|rs| rs.iter().find(|r| r.kind == "attachedTo"))
            };
            let contain = n
                .relationships
                .as_ref()
                .and_then(|rs| rs.iter().find(|r| r.kind == "containedBy" || r.kind == "hostedBy"));
            if let Some(att) = attach_rel {
                if let Some(tv) = vars.get(att.target_id.as_str()) {
                    let cf = serde_json::to_string(att.child_frame.as_deref().unwrap_or("base"))
                        .unwrap();
                    let pf = serde_json::to_string(att.parent_frame.as_deref().unwrap_or("top"))
                        .unwrap();
                    lines.push(format!("THREE.Frames.attach({v}, {cf}, {tv}, {pf});"));
                    continue;
                }
            }
            if let Some(c) = contain {
                if let Some(tv) = vars.get(c.target_id.as_str()) {
                    lines.push(format!("{tv}.add({v});"));
                    continue;
                }
            }
            lines.push(format!("scene.add({v});"));
        }
        Ok(lines
            .join("\n")
            .replace('\u{2028}', "\\u2028")
            .replace('\u{2029}', "\\u2029")
            .replace("</", "<\\/"))
    }

    #[cfg(feature = "boa")]
    pub fn compile_to_glb(&self) -> Result<Vec<u8>, String> {
        let script = self.to_script()?;
        crate::transcode_three_to_glb(&script)
    }

    /// Executes one JSON host call (`get`, `find`, `describeType`, `listTypes`,
    /// `apply`, `undo`, `redo`, `serialize`, `load`, `toScript`).
    pub fn call(&mut self, request_json: &str) -> String {
        let req: Value = match serde_json::from_str(request_json) {
            Ok(v) => v,
            Err(e) => {
                return json!({"ok": false, "error": format!("Invalid JSON: {e}")}).to_string()
            }
        };
        let op = req.get("op").and_then(|v| v.as_str()).unwrap_or("");
        match op {
            "get" => {
                if let Some(id) = req.get("id").and_then(|v| v.as_str()) {
                    json!({"ok": true, "result": self.doc.nodes.get(id)}).to_string()
                } else {
                    json!({"ok": true, "result": self.doc}).to_string()
                }
            }
            "find" => {
                let ty = req.get("type").and_then(|v| v.as_str());
                let layer = req.get("layer").and_then(|v| v.as_str());
                let found: Vec<&SemanticNode> = self
                    .doc
                    .nodes
                    .values()
                    .filter(|n| ty.map_or(true, |t| n.node_type == t))
                    .filter(|n| layer.map_or(true, |l| n.layer.as_deref() == Some(l)))
                    .collect();
                json!({"ok": true, "result": found}).to_string()
            }
            "listTypes" => {
                let types: Vec<&String> = self.registry.keys().collect();
                json!({"ok": true, "result": types}).to_string()
            }
            "describeType" => {
                let t = req.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let desc = self.registry.get(t).map(|d| {
                    json!({
                        "type": d.node_type,
                        "typeVersion": d.type_version,
                        "description": d.description,
                        "fields": d.fields.iter().map(|f| {
                            let is_enum = f.kind == "enum"
                                || (f.kind == "string" && !f.enum_values.is_empty());
                            let kind = if is_enum { "enum" } else { f.kind.as_ref() };
                            let mut obj = json!({
                                "name": f.name,
                                "kind": kind,
                                "default": f.default,
                                "min": f.min,
                                "max": f.max,
                                "unit": f.unit,
                            });
                            if is_enum {
                                obj["values"] = json!(&f.enum_values);
                            }
                            obj
                        }).collect::<Vec<_>>()
                    })
                });
                json!({"ok": true, "result": desc}).to_string()
            }
            "apply" => self.apply_value(&req).to_string(),
            "undo" => {
                if let Some(prev) = self.undo_stack.pop() {
                    self.redo_stack.push(self.doc.clone());
                    self.doc = prev;
                    json!({
                        "ok": true,
                        "revision": self.doc.revision,
                        "lightingStale": self.doc.lighting_stale,
                        "changedIds": self.doc.nodes.keys().collect::<Vec<_>>()
                    })
                    .to_string()
                } else {
                    json!({"ok": false, "code": "NOT_FOUND", "error": "Nothing to undo"})
                        .to_string()
                }
            }
            "redo" => {
                if let Some(next) = self.redo_stack.pop() {
                    self.undo_stack.push(self.doc.clone());
                    self.doc = next;
                    json!({
                        "ok": true,
                        "revision": self.doc.revision,
                        "lightingStale": self.doc.lighting_stale,
                        "changedIds": self.doc.nodes.keys().collect::<Vec<_>>()
                    })
                    .to_string()
                } else {
                    json!({"ok": false, "code": "NOT_FOUND", "error": "Nothing to redo"})
                        .to_string()
                }
            }
            "serialize" => {
                let s = serde_json::to_string(&self.doc).unwrap_or_default();
                json!({"ok": true, "json": s}).to_string()
            }
            "load" => {
                let raw = req.get("json").and_then(|v| v.as_str()).unwrap_or("");
                let mut parsed: SemanticDocumentJson = match serde_json::from_str(raw) {
                    Ok(d) => d,
                    Err(e) => {
                        return json!({"ok": false, "code": "VALIDATION_ERROR", "error": format!("Invalid document JSON: {e}")}).to_string();
                    }
                };
                if parsed.schema_version != 1 {
                    return json!({"ok": false, "code": "VALIDATION_ERROR", "error": "Unsupported schemaVersion"}).to_string();
                }
                if parsed.nodes.len() > MAX_SEMANTIC_NODES {
                    return json!({"ok": false, "code": "VALIDATION_ERROR", "error": "Exceeded MAX_SEMANTIC_NODES"}).to_string();
                }
                for (id, node) in &mut parsed.nodes {
                    let def = match self.registry.get(&node.node_type) {
                        Some(d) => d,
                        None => {
                            return json!({"ok": false, "code": "UNKNOWN_TYPE", "error": format!("Unknown node type \"{}\" on node \"{id}\"", node.node_type)}).to_string();
                        }
                    };
                    match Self::validate_props(def, &node.props) {
                        Ok(norm) => node.props = norm,
                        Err(e) => {
                            return json!({"ok": false, "code": "VALIDATION_ERROR", "error": e})
                                .to_string();
                        }
                    }
                    if let Some(tr) = &node.transform {
                        if let Err(e) = Self::validate_transform(tr) {
                            return json!({"ok": false, "code": "VALIDATION_ERROR", "error": e})
                                .to_string();
                        }
                    }
                    if let Some(mat) = &node.material {
                        if let Err(e) = Self::validate_material(mat) {
                            return json!({"ok": false, "code": "VALIDATION_ERROR", "error": e})
                                .to_string();
                        }
                    }
                }
                if let Err((code, err)) = Self::check_acyclic(&parsed.nodes) {
                    return json!({"ok": false, "code": code, "error": err}).to_string();
                }
                self.undo_stack.clear();
                self.redo_stack.clear();
                self.doc = parsed;
                json!({
                    "ok": true,
                    "revision": self.doc.revision,
                    "lightingStale": self.doc.lighting_stale,
                    "changedIds": self.doc.nodes.keys().collect::<Vec<_>>()
                })
                .to_string()
            }
            "toScript" => match self.to_script() {
                Ok(script) => json!({"ok": true, "script": script}).to_string(),
                Err(e) => json!({"ok": false, "error": e}).to_string(),
            },
            other => {
                json!({"ok": false, "error": format!("Unknown semantic document op \"{other}\"")})
                    .to_string()
            }
        }
    }

    fn apply_value(&mut self, req: &Value) -> Value {
        if let Some(base) = req.get("baseRevision").and_then(|v| v.as_u64()) {
            if base != self.doc.revision {
                return json!({
                    "ok": false,
                    "revision": self.doc.revision,
                    "code": "CONFLICT",
                    "error": format!("Stale baseRevision {base} (current revision is {})", self.doc.revision)
                });
            }
        }
        let ops = match req.get("ops").and_then(|v| v.as_array()) {
            Some(a) if !a.is_empty() => a,
            _ => {
                return json!({"ok": false, "revision": self.doc.revision, "code": "VALIDATION_ERROR", "error": "apply requires non-empty ops array"});
            }
        };

        let mut candidate = self.doc.clone();
        let mut changed = BTreeSet::new();

        for op in ops {
            let kind = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
            match kind {
                "addNode" => {
                    let n = match op.get("node") {
                        Some(v) => v,
                        None => {
                            return json!({"ok": false, "code": "VALIDATION_ERROR", "error": "addNode missing node"})
                        }
                    };
                    let id = match n.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        Some(s) => s.to_string(),
                        None => {
                            return json!({"ok": false, "code": "VALIDATION_ERROR", "error": "addNode requires non-empty id"})
                        }
                    };
                    if candidate.nodes.contains_key(&id) {
                        return json!({"ok": false, "code": "VALIDATION_ERROR", "error": format!("Duplicate node id \"{id}\"")});
                    }
                    if candidate.nodes.len() >= MAX_SEMANTIC_NODES {
                        return json!({"ok": false, "code": "VALIDATION_ERROR", "error": "Exceeded MAX_SEMANTIC_NODES"});
                    }
                    let ty = n.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    let def = match self.registry.get(ty) {
                        Some(d) => d,
                        None => {
                            return json!({"ok": false, "code": "UNKNOWN_TYPE", "error": format!("Unknown node type \"{ty}\"")})
                        }
                    };
                    let raw_props =
                        n.get("props").and_then(|v| v.as_object()).cloned().unwrap_or_default();
                    let props = match Self::validate_props(def, &raw_props) {
                        Ok(p) => p,
                        Err(e) => {
                            return json!({"ok": false, "code": "VALIDATION_ERROR", "error": e})
                        }
                    };
                    let transform = match n.get("transform") {
                        None | Some(Value::Null) => None,
                        Some(v) => match serde_json::from_value::<SemanticTransform>(v.clone()) {
                            Ok(tr) => {
                                if let Err(e) = Self::validate_transform(&tr) {
                                    return json!({"ok": false, "code": "VALIDATION_ERROR", "error": e});
                                }
                                Some(tr)
                            }
                            Err(e) => {
                                return json!({"ok": false, "code": "VALIDATION_ERROR", "error": format!("Invalid transform: {e}")});
                            }
                        },
                    };
                    let relationships = match n.get("relationships") {
                        None | Some(Value::Null) => None,
                        Some(v) => {
                            match serde_json::from_value::<Vec<SemanticRelationship>>(v.clone()) {
                                Ok(rs) => Some(rs),
                                Err(e) => {
                                    return json!({"ok": false, "code": "VALIDATION_ERROR", "error": format!("Invalid relationships: {e}")});
                                }
                            }
                        }
                    };
                    let material = match n.get("material") {
                        None | Some(Value::Null) => None,
                        Some(v) => match v.as_object() {
                            Some(m) => {
                                if let Err(e) = Self::validate_material(m) {
                                    return json!({"ok": false, "code": "VALIDATION_ERROR", "error": e});
                                }
                                Some(m.clone())
                            }
                            None => {
                                return json!({"ok": false, "code": "VALIDATION_ERROR", "error": "material must be an object"});
                            }
                        },
                    };
                    let layer = n.get("layer").and_then(|v| v.as_str()).map(|s| s.to_string());
                    let dataset = n.get("dataset").cloned();
                    candidate.nodes.insert(
                        id.clone(),
                        SemanticNode {
                            id: id.clone(),
                            node_type: def.node_type.to_string(),
                            type_version: def.type_version,
                            props,
                            transform,
                            relationships,
                            material,
                            layer,
                            dataset,
                        },
                    );
                    changed.insert(id);
                }
                "updateProps" => {
                    let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let existing = match candidate.nodes.get_mut(id) {
                        Some(n) => n,
                        None => {
                            return json!({"ok": false, "code": "NOT_FOUND", "error": format!("Unknown node id \"{id}\"")})
                        }
                    };
                    let def = match self.registry.get(&existing.node_type) {
                        Some(d) => d,
                        None => {
                            return json!({"ok": false, "code": "UNKNOWN_TYPE", "error": "Unknown type"})
                        }
                    };
                    let mut merged = existing.props.clone();
                    if let Some(patch) = op.get("props").and_then(|v| v.as_object()) {
                        for (k, v) in patch {
                            merged.insert(k.clone(), v.clone());
                        }
                    }
                    match Self::validate_props(def, &merged) {
                        Ok(p) => existing.props = p,
                        Err(e) => {
                            return json!({"ok": false, "code": "VALIDATION_ERROR", "error": e})
                        }
                    }
                    changed.insert(id.to_string());
                }
                "setTransform" => {
                    let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let existing = match candidate.nodes.get_mut(id) {
                        Some(n) => n,
                        None => {
                            return json!({"ok": false, "code": "NOT_FOUND", "error": format!("Unknown node id \"{id}\"")})
                        }
                    };
                    existing.transform = match op.get("transform") {
                        None | Some(Value::Null) => None,
                        Some(v) => match serde_json::from_value::<SemanticTransform>(v.clone()) {
                            Ok(tr) => {
                                if let Err(e) = Self::validate_transform(&tr) {
                                    return json!({"ok": false, "code": "VALIDATION_ERROR", "error": e});
                                }
                                Some(tr)
                            }
                            Err(e) => {
                                return json!({"ok": false, "code": "VALIDATION_ERROR", "error": format!("Invalid transform: {e}")});
                            }
                        },
                    };
                    changed.insert(id.to_string());
                }
                "setRelationships" => {
                    let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let existing = match candidate.nodes.get_mut(id) {
                        Some(n) => n,
                        None => {
                            return json!({"ok": false, "code": "NOT_FOUND", "error": format!("Unknown node id \"{id}\"")})
                        }
                    };
                    existing.relationships = match op.get("relationships") {
                        None | Some(Value::Null) => None,
                        Some(v) => {
                            match serde_json::from_value::<Vec<SemanticRelationship>>(v.clone()) {
                                Ok(rs) => Some(rs),
                                Err(e) => {
                                    return json!({"ok": false, "code": "VALIDATION_ERROR", "error": format!("Invalid relationships: {e}")});
                                }
                            }
                        }
                    };
                    changed.insert(id.to_string());
                }
                "setMaterial" => {
                    let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let existing = match candidate.nodes.get_mut(id) {
                        Some(n) => n,
                        None => {
                            return json!({"ok": false, "code": "NOT_FOUND", "error": format!("Unknown node id \"{id}\"")})
                        }
                    };
                    existing.material = match op.get("material") {
                        None | Some(Value::Null) => None,
                        Some(v) => match v.as_object() {
                            Some(m) => {
                                if let Err(e) = Self::validate_material(m) {
                                    return json!({"ok": false, "code": "VALIDATION_ERROR", "error": e});
                                }
                                Some(m.clone())
                            }
                            None => {
                                return json!({"ok": false, "code": "VALIDATION_ERROR", "error": "material must be an object"});
                            }
                        },
                    };
                    changed.insert(id.to_string());
                }
                "removeNode" => {
                    let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    if candidate.nodes.remove(id).is_none() {
                        return json!({"ok": false, "code": "NOT_FOUND", "error": format!("Unknown node id \"{id}\"")});
                    }
                    changed.insert(id.to_string());
                }
                other => {
                    return json!({"ok": false, "code": "VALIDATION_ERROR", "error": format!("Unsupported op \"{other}\"")});
                }
            }
        }

        if let Err((code, err)) = Self::check_acyclic(&candidate.nodes) {
            return json!({"ok": false, "revision": self.doc.revision, "code": code, "error": err});
        }

        self.undo_stack.push(self.doc.clone());
        if self.undo_stack.len() > MAX_SEMANTIC_UNDO_DEPTH {
            self.undo_stack.remove(0);
        }
        self.redo_stack.clear();
        candidate.revision = self.doc.revision + 1;
        candidate.lighting_stale = true;
        self.doc = candidate;

        json!({
            "ok": true,
            "revision": self.doc.revision,
            "lightingStale": true,
            "changedIds": changed.into_iter().collect::<Vec<_>>()
        })
    }
}

#[cfg(test)]
mod pluggable_pack_tests {
    use super::*;

    struct ClearGuard;
    impl Drop for ClearGuard {
        fn drop(&mut self) {
            clear_semantic_domain_packs();
        }
    }

    #[test]
    fn pluggable_domain_packs_and_core_isolation() {
        let _guard = ClearGuard;
        clear_semantic_domain_packs();

        // 1. Default & new_core expose only core Layer 3 types.
        let mut core = SemanticDocumentStore::new("core_only");
        let list: Value = serde_json::from_str(&core.call(r#"{"op":"listTypes"}"#)).unwrap();
        assert_eq!(list["result"], json!(["core.box", "core.cylinder", "core.group"]));

        let rej: Value = serde_json::from_str(&core.call(
            r#"{"op":"apply","baseRevision":0,"ops":[{"op":"addNode","node":{"id":"u1","type":"external.widget","props":{}}}]}"#,
        ))
        .unwrap();
        assert_eq!(rej["ok"], false);
        assert_eq!(rej["code"], "UNKNOWN_TYPE");

        // 2. Custom third-party pack with enum_values, default_material, endpoint_routed, emit_script.
        let custom_pack = SemanticDomainPack {
            name: "acme.custom".to_string(),
            types: vec![SemanticTypeDef {
                node_type: Cow::Borrowed("acme.conduit"),
                type_version: 1,
                description: Cow::Borrowed("Custom endpoint-routed conduit"),
                fields: vec![SemanticFieldDef {
                    name: Cow::Borrowed("grade"),
                    kind: Cow::Borrowed("string"),
                    default: json!("std"),
                    min: None,
                    max: None,
                    unit: None,
                    enum_values: vec![Cow::Borrowed("std"), Cow::Borrowed("heavy")],
                }],
                default_material: (0x123456, 0.25, 0.8),
                endpoint_routed: true,
                emit_script: Some(Arc::new(|ctx, lines| {
                    let grade =
                        ctx.node.props.get("grade").and_then(|v| v.as_str()).unwrap_or("std");
                    lines.push(format!(
                        "const {} = new THREE.Group(); {}.userData = {{grade: {}, color: {}, r: {}, m: {}}};",
                        ctx.var_name,
                        ctx.var_name,
                        serde_json::to_string(grade).map_err(|e| e.to_string())?,
                        ctx.color,
                        ctx.roughness,
                        ctx.metalness
                    ));
                    Ok(())
                })),
            }],
        };

        let mut custom =
            SemanticDocumentStore::with_domain_packs("custom_doc", [custom_pack.clone()]).unwrap();
        let desc: Value =
            serde_json::from_str(&custom.call(r#"{"op":"describeType","type":"acme.conduit"}"#))
                .unwrap();
        assert_eq!(desc["result"]["fields"][0]["kind"], "enum");
        assert_eq!(desc["result"]["fields"][0]["values"], json!(["std", "heavy"]));

        let bad_enum: Value = serde_json::from_str(&custom.call(
            r#"{"op":"apply","baseRevision":0,"ops":[{"op":"addNode","node":{"id":"c1","type":"acme.conduit","props":{"grade":"invalid"}}}]}"#,
        ))
        .unwrap();
        assert_eq!(bad_enum["ok"], false);
        assert_eq!(bad_enum["code"], "VALIDATION_ERROR");

        let ok_add: Value = serde_json::from_str(&custom.call(
            r#"{"op":"apply","baseRevision":0,"ops":[
                {"op":"addNode","node":{"id":"anchor","type":"core.box","props":{}}},
                {"op":"addNode","node":{"id":"c1","type":"acme.conduit","props":{"grade":"heavy"},"relationships":[{"kind":"attachedTo","targetId":"anchor","childFrame":"start","parentFrame":"out"}]}}
            ]}"#,
        ))
        .unwrap();
        assert_eq!(ok_add["ok"], true);
        let script = custom.to_script().unwrap();
        assert!(script.contains(r#"grade: "heavy""#));
        assert!(script.contains("r: 0.25, m: 0.8"));
        assert!(script.contains(&format!("color: {}", 0x123456)));
        assert!(!script.contains("THREE.Frames.attach"));
        assert!(custom.unregister_type("acme.conduit"));
        assert!(!custom.unregister_type("acme.conduit"));

        // 3. Global registry: register, replace-in-place, new_core isolation, unregister.
        register_semantic_domain_pack(custom_pack).unwrap();
        register_semantic_domain_pack(SemanticDomainPack {
            name: "  acme.custom  ".to_string(),
            types: vec![SemanticTypeDef {
                node_type: Cow::Borrowed("acme.beacon"),
                type_version: 1,
                description: Cow::Borrowed("Replacement type"),
                fields: vec![],
                default_material: DEFAULT_SEMANTIC_MATERIAL,
                endpoint_routed: false,
                emit_script: None,
            }],
        })
        .unwrap();
        assert_eq!(registered_semantic_domain_packs(), vec!["acme.custom".to_string()]);
        let mut inherited = SemanticDocumentStore::new("inherits");
        let mut isolated = SemanticDocumentStore::new_core("isolated");
        let inh_list: Value =
            serde_json::from_str(&inherited.call(r#"{"op":"listTypes"}"#)).unwrap();
        let iso_list: Value =
            serde_json::from_str(&isolated.call(r#"{"op":"listTypes"}"#)).unwrap();
        assert!(inh_list["result"].as_array().unwrap().iter().any(|v| v == "acme.beacon"));
        assert!(!inh_list["result"].as_array().unwrap().iter().any(|v| v == "acme.conduit"));
        assert_eq!(iso_list["result"], json!(["core.box", "core.cylinder", "core.group"]));
        assert!(unregister_semantic_domain_pack("acme.custom"));
        assert!(!unregister_semantic_domain_pack("acme.custom"));

        // 4. Validation rejections + atomic pack validation + MAX_SEMANTIC_DOMAIN_PACKS cap.
        assert!(register_semantic_domain_pack(SemanticDomainPack {
            name: "   ".to_string(),
            types: vec![],
        })
        .is_err());
        assert!(register_semantic_domain_pack(SemanticDomainPack {
            name: "bad\0name".to_string(),
            types: vec![],
        })
        .is_err());
        assert!(register_semantic_domain_pack(SemanticDomainPack {
            name: "a".repeat(MAX_SEMANTIC_DOMAIN_PACK_NAME_CHARS + 1),
            types: vec![],
        })
        .is_err());
        assert!(isolated
            .register_domain_pack(SemanticDomainPack {
                name: "partial".to_string(),
                types: vec![
                    SemanticTypeDef {
                        node_type: Cow::Borrowed("partial.ok"),
                        type_version: 1,
                        description: Cow::Borrowed("ok"),
                        fields: vec![],
                        default_material: DEFAULT_SEMANTIC_MATERIAL,
                        endpoint_routed: false,
                        emit_script: None,
                    },
                    SemanticTypeDef {
                        node_type: Cow::Borrowed("  "),
                        type_version: 1,
                        description: Cow::Borrowed("bad"),
                        fields: vec![],
                        default_material: DEFAULT_SEMANTIC_MATERIAL,
                        endpoint_routed: false,
                        emit_script: None,
                    },
                ],
            })
            .is_err());
        let iso_after: Value =
            serde_json::from_str(&isolated.call(r#"{"op":"listTypes"}"#)).unwrap();
        assert!(!iso_after["result"].as_array().unwrap().iter().any(|v| v == "partial.ok"));

        clear_semantic_domain_packs();
        for i in 0..MAX_SEMANTIC_DOMAIN_PACKS {
            register_semantic_domain_pack(SemanticDomainPack {
                name: format!("cap.pack.{i}"),
                types: vec![],
            })
            .unwrap();
        }
        assert!(register_semantic_domain_pack(SemanticDomainPack {
            name: "cap.pack.overflow".to_string(),
            types: vec![],
        })
        .is_err());
        // Replacing an existing entry at capacity succeeds.
        register_semantic_domain_pack(SemanticDomainPack {
            name: "cap.pack.0".to_string(),
            types: vec![],
        })
        .unwrap();

        // 5. Audit hardening: atomic bulk registration near cap, duplicate type rejection,
        //    trimmed unregister_type, empty kind="enum" rejection, with_domain_packs_core,
        //    and endpoint_routed transform suppression.
        clear_semantic_domain_packs();
        for i in 0..(MAX_SEMANTIC_DOMAIN_PACKS - 2) {
            register_semantic_domain_pack(SemanticDomainPack {
                name: format!("bulk.pre.{i}"),
                types: vec![],
            })
            .unwrap();
        }
        assert!(register_semantic_domain_packs([
            SemanticDomainPack { name: "bulk.new.1".to_string(), types: vec![] },
            SemanticDomainPack { name: "bulk.new.2".to_string(), types: vec![] },
            SemanticDomainPack { name: "bulk.new.3".to_string(), types: vec![] },
        ])
        .is_err());
        assert_eq!(registered_semantic_domain_packs().len(), MAX_SEMANTIC_DOMAIN_PACKS - 2);

        // Duplicate normalized type name in a single pack is rejected.
        assert!(isolated
            .register_domain_pack(SemanticDomainPack {
                name: "dup.pack".to_string(),
                types: vec![
                    SemanticTypeDef {
                        node_type: Cow::Borrowed("dup.item"),
                        type_version: 1,
                        description: Cow::Borrowed("a"),
                        fields: vec![],
                        default_material: DEFAULT_SEMANTIC_MATERIAL,
                        endpoint_routed: false,
                        emit_script: None,
                    },
                    SemanticTypeDef {
                        node_type: Cow::Borrowed("  dup.item  "),
                        type_version: 1,
                        description: Cow::Borrowed("b"),
                        fields: vec![],
                        default_material: DEFAULT_SEMANTIC_MATERIAL,
                        endpoint_routed: false,
                        emit_script: None,
                    },
                ],
            })
            .is_err());

        // Empty kind="enum" rejects all strings; non-string enum_values do not coerce kind;
        // endpoint_routed suppresses explicit transform when attachedTo; unregister_type trims.
        let mut edge = SemanticDocumentStore::with_domain_packs_core(
            "edge_doc",
            [SemanticDomainPack {
                name: "edge.pack".to_string(),
                types: vec![SemanticTypeDef {
                    node_type: Cow::Borrowed("edge.node"),
                    type_version: 1,
                    description: Cow::Borrowed("edge"),
                    fields: vec![
                        SemanticFieldDef {
                            name: Cow::Borrowed("emptyEnum"),
                            kind: Cow::Borrowed("enum"),
                            default: json!(""),
                            min: None,
                            max: None,
                            unit: None,
                            enum_values: vec![],
                        },
                        SemanticFieldDef {
                            name: Cow::Borrowed("count"),
                            kind: Cow::Borrowed("number"),
                            default: json!(1.0),
                            min: None,
                            max: None,
                            unit: None,
                            enum_values: vec![Cow::Borrowed("ignored")],
                        },
                    ],
                    default_material: DEFAULT_SEMANTIC_MATERIAL,
                    endpoint_routed: true,
                    emit_script: Some(Arc::new(|ctx, lines| {
                        lines.push(format!("const {} = new THREE.Group();", ctx.var_name));
                        Ok(())
                    })),
                }],
            }],
        )
        .unwrap();
        let edge_desc: Value =
            serde_json::from_str(&edge.call(r#"{"op":"describeType","type":"edge.node"}"#))
                .unwrap();
        assert_eq!(edge_desc["result"]["fields"][0]["kind"], "enum");
        assert_eq!(edge_desc["result"]["fields"][0]["values"], json!([]));
        assert_eq!(edge_desc["result"]["fields"][1]["kind"], "number");
        let empty_enum_rej: Value = serde_json::from_str(&edge.call(
            r#"{"op":"apply","baseRevision":0,"ops":[{"op":"addNode","node":{"id":"e1","type":"edge.node","props":{"emptyEnum":"anything"}}}]}"#,
        ))
        .unwrap();
        assert_eq!(empty_enum_rej["ok"], false);
        assert!(edge.unregister_type("  edge.node\u{FEFF} "));

        // Transform suppression for endpoint_routed node with attachedTo.
        let mut routed = SemanticDocumentStore::new_core("routed_doc");
        routed
            .register_type(SemanticTypeDef {
                node_type: Cow::Borrowed("edge.link"),
                type_version: 1,
                description: Cow::Borrowed("link"),
                fields: vec![],
                default_material: DEFAULT_SEMANTIC_MATERIAL,
                endpoint_routed: true,
                emit_script: Some(Arc::new(|ctx, lines| {
                    lines.push(format!("const {} = new THREE.Group();", ctx.var_name));
                    Ok(())
                })),
            })
            .unwrap();
        let ok_routed: Value = serde_json::from_str(&routed.call(
            r#"{"op":"apply","baseRevision":0,"ops":[
                {"op":"addNode","node":{"id":"a","type":"core.box","props":{}}},
                {"op":"addNode","node":{"id":"l","type":"edge.link","props":{},"transform":{"position":[9,8,7]},"relationships":[{"kind":"attachedTo","targetId":"a","childFrame":"start","parentFrame":"out"}]}}
            ]}"#,
        ))
        .unwrap();
        assert_eq!(ok_routed["ok"], true);
        let routed_script = routed.to_script().unwrap();
        assert!(!routed_script.contains("position.set(9, 8, 7)"));
        assert!(!routed_script.contains("THREE.Frames.attach"));
    }
}
