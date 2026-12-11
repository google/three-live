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
use std::collections::{BTreeMap, BTreeSet};

pub const MAX_SEMANTIC_UNDO_DEPTH: usize = 32;
pub const MAX_SEMANTIC_NODES: usize = 1024;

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

#[derive(Debug, Clone)]
pub struct SemanticFieldDef {
    pub name: &'static str,
    pub kind: &'static str,
    pub default: Value,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub unit: Option<&'static str>,
}

#[derive(Debug, Clone)]
pub struct SemanticTypeDef {
    pub node_type: &'static str,
    pub type_version: u32,
    pub description: &'static str,
    pub fields: Vec<SemanticFieldDef>,
}

pub struct SemanticDocumentStore {
    doc: SemanticDocumentJson,
    registry: BTreeMap<String, SemanticTypeDef>,
    undo_stack: Vec<SemanticDocumentJson>,
    redo_stack: Vec<SemanticDocumentJson>,
}

impl SemanticDocumentStore {
    pub fn new(document_id: impl Into<String>) -> Self {
        let mut registry = BTreeMap::new();
        registry.insert(
            "core.box".into(),
            SemanticTypeDef {
                node_type: "core.box",
                type_version: 1,
                description: "Axis-aligned parametric box primitive",
                fields: vec![
                    SemanticFieldDef {
                        name: "width",
                        kind: "number",
                        default: json!(1.0),
                        min: Some(0.001),
                        max: Some(100.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "height",
                        kind: "number",
                        default: json!(1.0),
                        min: Some(0.001),
                        max: Some(100.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "depth",
                        kind: "number",
                        default: json!(1.0),
                        min: Some(0.001),
                        max: Some(100.0),
                        unit: Some("m"),
                    },
                ],
            },
        );
        registry.insert(
            "core.cylinder".into(),
            SemanticTypeDef {
                node_type: "core.cylinder",
                type_version: 1,
                description: "Parametric cylinder primitive",
                fields: vec![
                    SemanticFieldDef {
                        name: "radiusTop",
                        kind: "number",
                        default: json!(0.5),
                        min: Some(0.0),
                        max: Some(100.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "radiusBottom",
                        kind: "number",
                        default: json!(0.5),
                        min: Some(0.0),
                        max: Some(100.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "height",
                        kind: "number",
                        default: json!(1.0),
                        min: Some(0.001),
                        max: Some(100.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "radialSegments",
                        kind: "integer",
                        default: json!(24),
                        min: Some(3.0),
                        max: Some(128.0),
                        unit: None,
                    },
                ],
            },
        );
        registry.insert(
            "core.group".into(),
            SemanticTypeDef {
                node_type: "core.group",
                type_version: 1,
                description: "Semantic grouping node",
                fields: vec![],
            },
        );
        registry.insert(
            "mechanical.spurGear".into(),
            SemanticTypeDef {
                node_type: "mechanical.spurGear",
                type_version: 1,
                description: "Parametric involute spur gear",
                fields: vec![
                    SemanticFieldDef {
                        name: "teeth",
                        kind: "integer",
                        default: json!(20),
                        min: Some(6.0),
                        max: Some(120.0),
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "module",
                        kind: "number",
                        default: json!(0.006),
                        min: Some(0.001),
                        max: Some(0.1),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "faceWidth",
                        kind: "number",
                        default: json!(0.02),
                        min: Some(0.002),
                        max: Some(0.5),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "boreRadius",
                        kind: "number",
                        default: json!(0.01),
                        min: Some(0.0),
                        max: Some(0.5),
                        unit: Some("m"),
                    },
                ],
            },
        );
        registry.insert(
            "architecture.wall".into(),
            SemanticTypeDef {
                node_type: "architecture.wall",
                type_version: 1,
                description: "Parametric wall hosting openings via hostedBy",
                fields: vec![
                    SemanticFieldDef {
                        name: "length",
                        kind: "number",
                        default: json!(4.0),
                        min: Some(0.3),
                        max: Some(50.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "height",
                        kind: "number",
                        default: json!(2.8),
                        min: Some(0.5),
                        max: Some(15.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "thickness",
                        kind: "number",
                        default: json!(0.2),
                        min: Some(0.05),
                        max: Some(1.5),
                        unit: Some("m"),
                    },
                ],
            },
        );
        registry.insert(
            "architecture.window".into(),
            SemanticTypeDef {
                node_type: "architecture.window",
                type_version: 1,
                description: "Parametric window hosted by architecture.wall",
                fields: vec![
                    SemanticFieldDef {
                        name: "width",
                        kind: "number",
                        default: json!(1.2192),
                        min: Some(0.3),
                        max: Some(6.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "height",
                        kind: "number",
                        default: json!(1.2192),
                        min: Some(0.3),
                        max: Some(4.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "sillHeight",
                        kind: "number",
                        default: json!(0.9),
                        min: Some(0.0),
                        max: Some(4.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "offsetX",
                        kind: "number",
                        default: json!(0.0),
                        min: Some(-25.0),
                        max: Some(25.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "style",
                        kind: "string",
                        default: json!("arched"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "arch",
                        kind: "string",
                        default: json!("semicircular"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                ],
            },
        );
        registry.insert(
            "interior.cabinet".into(),
            SemanticTypeDef {
                node_type: "interior.cabinet",
                type_version: 1,
                description: "Parametric kitchen/millwork cabinet",
                fields: vec![
                    SemanticFieldDef {
                        name: "width",
                        kind: "number",
                        default: json!(0.8),
                        min: Some(0.2),
                        max: Some(2.4),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "height",
                        kind: "number",
                        default: json!(0.9),
                        min: Some(0.3),
                        max: Some(2.6),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "depth",
                        kind: "number",
                        default: json!(0.6),
                        min: Some(0.2),
                        max: Some(1.2),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "doors",
                        kind: "integer",
                        default: json!(2),
                        min: Some(0.0),
                        max: Some(4.0),
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "drawers",
                        kind: "integer",
                        default: json!(1),
                        min: Some(0.0),
                        max: Some(6.0),
                        unit: None,
                    },
                ],
            },
        );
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

    pub fn owns_node(&self, id: &str) -> bool {
        self.doc.nodes.contains_key(id)
    }

    fn validate_props(
        def: &SemanticTypeDef,
        raw: &Map<String, Value>,
    ) -> Result<Map<String, Value>, String> {
        let mut out = Map::new();
        for k in raw.keys() {
            if !def.fields.iter().any(|f| f.name == k) {
                return Err(format!("Unknown property \"{k}\" for type \"{}\"", def.node_type));
            }
        }
        for f in &def.fields {
            match raw.get(f.name) {
                None => {
                    out.insert(f.name.into(), f.default.clone());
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
                            f.name.into(),
                            if f.kind == "integer" { json!(val as i64) } else { json!(val) },
                        );
                    } else {
                        out.insert(f.name.into(), v.clone());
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
            self.doc.document_id, self.doc.revision
        )];
        let mut visited = BTreeSet::new();
        let mut ordered = Vec::new();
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
                        if r.kind != "associatedWith" && nodes.contains_key(&r.target_id) {
                            topo(r.target_id.as_str(), nodes, visited, ordered);
                        }
                    }
                }
            }
            ordered.push(id);
        }
        for id in self.doc.nodes.keys() {
            topo(id.as_str(), &self.doc.nodes, &mut visited, &mut ordered);
        }
        let mut vars = BTreeMap::new();
        for (i, id) in ordered.iter().enumerate() {
            vars.insert(*id, format!("n_{i}"));
        }
        for id in &ordered {
            let n = &self.doc.nodes[*id];
            let v = &vars[*id];
            let color = n
                .material
                .as_ref()
                .and_then(|m| m.get("color"))
                .cloned()
                .unwrap_or_else(|| json!(0x94a3b8));
            let rough = n
                .material
                .as_ref()
                .and_then(|m| m.get("roughness"))
                .and_then(|x| x.as_f64())
                .unwrap_or(0.5);
            let metal = n
                .material
                .as_ref()
                .and_then(|m| m.get("metalness"))
                .and_then(|x| x.as_f64())
                .unwrap_or(0.1);
            match n.node_type.as_str() {
                "core.box" => {
                    let w = n.props.get("width").and_then(|x| x.as_f64()).unwrap_or(1.0);
                    let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(1.0);
                    let d = n.props.get("depth").and_then(|x| x.as_f64()).unwrap_or(1.0);
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.BoxGeometry({w}, {h}, {d}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                }
                "core.cylinder" => {
                    let rt = n.props.get("radiusTop").and_then(|x| x.as_f64()).unwrap_or(0.5);
                    let rb = n.props.get("radiusBottom").and_then(|x| x.as_f64()).unwrap_or(0.5);
                    let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(1.0);
                    let segs = n.props.get("radialSegments").and_then(|x| x.as_i64()).unwrap_or(24);
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.CylinderGeometry({rt}, {rb}, {h}, {segs}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                }
                "core.group" => {
                    lines.push(format!("const {v} = new THREE.Group();"));
                }
                "mechanical.spurGear" => {
                    let teeth = n.props.get("teeth").and_then(|x| x.as_i64()).unwrap_or(20);
                    let module = n.props.get("module").and_then(|x| x.as_f64()).unwrap_or(0.006);
                    let fw = n.props.get("faceWidth").and_then(|x| x.as_f64()).unwrap_or(0.02);
                    let br = n.props.get("boreRadius").and_then(|x| x.as_f64()).unwrap_or(0.01);
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({{teeth: {teeth}, module: {module}, faceWidth: {fw}, boreRadius: {br}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                }
                "architecture.wall" => {
                    let len = n.props.get("length").and_then(|x| x.as_f64()).unwrap_or(4.0);
                    let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(2.8);
                    let t = n.props.get("thickness").and_then(|x| x.as_f64()).unwrap_or(0.2);
                    let openings: Vec<Value> = self
                        .doc
                        .nodes
                        .values()
                        .filter(|c| {
                            c.relationships.as_ref().map_or(false, |rs| {
                                rs.iter().any(|r| r.kind == "hostedBy" && r.target_id == n.id)
                            })
                        })
                        .map(|c| {
                            let arch = c.props.get("arch").and_then(|x| x.as_str()).unwrap_or("none");
                            let mut op = json!({
                                "x": c.props.get("offsetX").and_then(|x| x.as_f64()).unwrap_or(0.0),
                                "y": c.props.get("sillHeight").and_then(|x| x.as_f64()).unwrap_or(0.9),
                                "width": c.props.get("width").and_then(|x| x.as_f64()).unwrap_or(1.2),
                                "height": c.props.get("height").and_then(|x| x.as_f64()).unwrap_or(1.2),
                            });
                            if arch != "none" {
                                op["arch"] = json!(arch);
                            }
                            op
                        })
                        .collect();
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Architecture.WallGeometry({{length: {len}, height: {h}, thickness: {t}, openings: {}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));",
                        Value::Array(openings)
                    ));
                }
                "architecture.window" => {
                    let w = n.props.get("width").and_then(|x| x.as_f64()).unwrap_or(1.2192);
                    let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(1.2192);
                    let style = n.props.get("style").and_then(|x| x.as_str()).unwrap_or("arched");
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Architecture.WindowGeometry({{width: {w}, height: {h}, style: {}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));",
                        serde_json::to_string(style).unwrap()
                    ));
                    if n.relationships
                        .as_ref()
                        .map_or(false, |rs| rs.iter().any(|r| r.kind == "hostedBy"))
                    {
                        let ox = n.props.get("offsetX").and_then(|x| x.as_f64()).unwrap_or(0.0);
                        let sy = n.props.get("sillHeight").and_then(|x| x.as_f64()).unwrap_or(0.9);
                        lines.push(format!("{v}.position.set({ox}, {sy}, 0);"));
                    }
                }
                "interior.cabinet" => {
                    let w = n.props.get("width").and_then(|x| x.as_f64()).unwrap_or(0.8);
                    let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(0.9);
                    let d = n.props.get("depth").and_then(|x| x.as_f64()).unwrap_or(0.6);
                    let doors = n.props.get("doors").and_then(|x| x.as_i64()).unwrap_or(2);
                    let drawers = n.props.get("drawers").and_then(|x| x.as_i64()).unwrap_or(1);
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Interior.CabinetGeometry({{width: {w}, height: {h}, depth: {d}, doors: {doors}, drawers: {drawers}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                }
                other => {
                    return Err(format!("No Rust script emitter for semantic type \"{other}\""))
                }
            }
            lines.push(format!("{v}.name = {};", serde_json::to_string(&n.id).unwrap()));
            lines.push(format!(
                "{v}.userData = Object.assign({v}.userData || {{}}, {});",
                json!({"semanticId": n.id, "semanticType": n.node_type})
            ));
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
            let attach_rel =
                n.relationships.as_ref().and_then(|rs| rs.iter().find(|r| r.kind == "attachedTo"));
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
        Ok(lines.join("\n"))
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
                        "fields": d.fields.iter().map(|f| json!({
                            "name": f.name,
                            "kind": f.kind,
                            "default": f.default,
                            "min": f.min,
                            "max": f.max,
                            "unit": f.unit,
                        })).collect::<Vec<_>>()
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
                let parsed: SemanticDocumentJson = match serde_json::from_str(raw) {
                    Ok(d) => d,
                    Err(e) => {
                        return json!({"ok": false, "code": "VALIDATION_ERROR", "error": format!("Invalid document JSON: {e}")}).to_string();
                    }
                };
                if parsed.schema_version != 1 {
                    return json!({"ok": false, "code": "VALIDATION_ERROR", "error": "Unsupported schemaVersion"}).to_string();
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
                    let transform =
                        n.get("transform").and_then(|v| serde_json::from_value(v.clone()).ok());
                    let relationships =
                        n.get("relationships").and_then(|v| serde_json::from_value(v.clone()).ok());
                    let material = n.get("material").and_then(|v| v.as_object()).cloned();
                    let layer = n.get("layer").and_then(|v| v.as_str()).map(|s| s.to_string());
                    candidate.nodes.insert(
                        id.clone(),
                        SemanticNode {
                            id: id.clone(),
                            node_type: def.node_type.into(),
                            type_version: def.type_version,
                            props,
                            transform,
                            relationships,
                            material,
                            layer,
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
                    existing.transform =
                        op.get("transform").and_then(|v| serde_json::from_value(v.clone()).ok());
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
                    existing.relationships = op
                        .get("relationships")
                        .and_then(|v| serde_json::from_value(v.clone()).ok());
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
