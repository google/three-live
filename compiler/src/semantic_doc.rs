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
        // --- Industrial (Phase G8) ---
        registry.insert(
            "industrial.pump".into(),
            SemanticTypeDef {
                node_type: "industrial.pump",
                type_version: 1,
                description: "Parametric centrifugal process pump",
                fields: vec![
                    SemanticFieldDef {
                        name: "suctionSize",
                        kind: "string",
                        default: json!("DN80"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "dischargeSize",
                        kind: "string",
                        default: json!("DN50"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "motorPowerKw",
                        kind: "number",
                        default: json!(7.5),
                        min: Some(0.5),
                        max: Some(500.0),
                        unit: Some("kW"),
                    },
                    SemanticFieldDef {
                        name: "casingRadius",
                        kind: "number",
                        default: json!(0.18),
                        min: Some(0.05),
                        max: Some(1.5),
                        unit: Some("m"),
                    },
                ],
            },
        );
        registry.insert(
            "industrial.valve".into(),
            SemanticTypeDef {
                node_type: "industrial.valve",
                type_version: 1,
                description: "Parametric process isolation/control valve",
                fields: vec![
                    SemanticFieldDef {
                        name: "kind",
                        kind: "string",
                        default: json!("butterfly"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "size",
                        kind: "string",
                        default: json!("DN50"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "openFraction",
                        kind: "number",
                        default: json!(0.5),
                        min: Some(0.0),
                        max: Some(1.0),
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "includeActuator",
                        kind: "boolean",
                        default: json!(true),
                        min: None,
                        max: None,
                        unit: None,
                    },
                ],
            },
        );
        registry.insert(
            "industrial.pipeRun".into(),
            SemanticTypeDef {
                node_type: "industrial.pipeRun",
                type_version: 1,
                description: "Parametric process pipe run whose endpoints follow connected pump/valve frames",
                fields: vec![
                    SemanticFieldDef { name: "size", kind: "string", default: json!("DN50"), min: None, max: None, unit: None },
                    SemanticFieldDef { name: "startPoint", kind: "vec3", default: json!([0.0, 0.4, 0.0]), min: None, max: None, unit: Some("m") },
                    SemanticFieldDef { name: "endPoint", kind: "vec3", default: json!([1.5, 0.4, 0.0]), min: None, max: None, unit: Some("m") },
                    SemanticFieldDef { name: "bendRadius", kind: "number", default: json!(0.15), min: Some(0.02), max: Some(2.0), unit: Some("m") },
                    SemanticFieldDef { name: "flangedEnds", kind: "boolean", default: json!(true), min: None, max: None, unit: None },
                ],
            },
        );
        registry.insert(
            "industrial.conveyor".into(),
            SemanticTypeDef {
                node_type: "industrial.conveyor",
                type_version: 1,
                description: "Parametric roller or belt conveyor",
                fields: vec![
                    SemanticFieldDef {
                        name: "kind",
                        kind: "string",
                        default: json!("belt"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "length",
                        kind: "number",
                        default: json!(3.0),
                        min: Some(0.5),
                        max: Some(30.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "width",
                        kind: "number",
                        default: json!(0.6),
                        min: Some(0.15),
                        max: Some(3.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "height",
                        kind: "number",
                        default: json!(0.82),
                        min: Some(0.2),
                        max: Some(3.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "sideGuides",
                        kind: "boolean",
                        default: json!(true),
                        min: None,
                        max: None,
                        unit: None,
                    },
                ],
            },
        );
        // --- Science (Phase G8) ---
        registry.insert(
            "science.moleculeDataset".into(),
            SemanticTypeDef {
                node_type: "science.moleculeDataset",
                type_version: 1,
                description: "Molecular dataset anchor holding stable atom IDs shared across representations",
                fields: vec![
                    SemanticFieldDef { name: "preset", kind: "string", default: json!("ethanol"), min: None, max: None, unit: None },
                    SemanticFieldDef { name: "structureId", kind: "string", default: json!("MOL-1"), min: None, max: None, unit: None },
                    SemanticFieldDef { name: "scale", kind: "number", default: json!(0.1), min: Some(0.005), max: Some(5.0), unit: None },
                ],
            },
        );
        registry.insert(
            "science.representation".into(),
            SemanticTypeDef {
                node_type: "science.representation",
                type_version: 1,
                description: "Switchable molecular representation preserving atom IDs",
                fields: vec![
                    SemanticFieldDef {
                        name: "style",
                        kind: "string",
                        default: json!("ball-and-stick"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "colorScheme",
                        kind: "string",
                        default: json!("cpk"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "scale",
                        kind: "number",
                        default: json!(0.1),
                        min: Some(0.005),
                        max: Some(5.0),
                        unit: None,
                    },
                ],
            },
        );
        registry.insert(
            "science.scalarField".into(),
            SemanticTypeDef {
                node_type: "science.scalarField",
                type_version: 1,
                description: "Parametric 3D scalar isosurface field",
                fields: vec![
                    SemanticFieldDef {
                        name: "preset",
                        kind: "string",
                        default: json!("gyroid"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "isoLevel",
                        kind: "number",
                        default: json!(0.0),
                        min: Some(-10.0),
                        max: Some(10.0),
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "resolution",
                        kind: "integer",
                        default: json!(14),
                        min: Some(8.0),
                        max: Some(48.0),
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "bounds",
                        kind: "number",
                        default: json!(1.0),
                        min: Some(0.1),
                        max: Some(20.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "colormap",
                        kind: "string",
                        default: json!("viridis"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "unit",
                        kind: "string",
                        default: json!(""),
                        min: None,
                        max: None,
                        unit: None,
                    },
                ],
            },
        );
        // --- Electronics (Phase G8) ---
        registry.insert(
            "electronics.pcbBoard".into(),
            SemanticTypeDef {
                node_type: "electronics.pcbBoard",
                type_version: 1,
                description: "Parametric FR4 printed circuit board",
                fields: vec![
                    SemanticFieldDef {
                        name: "width",
                        kind: "number",
                        default: json!(0.095),
                        min: Some(0.01),
                        max: Some(1.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "depth",
                        kind: "number",
                        default: json!(0.07),
                        min: Some(0.01),
                        max: Some(1.0),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "thickness",
                        kind: "number",
                        default: json!(0.0016),
                        min: Some(0.0004),
                        max: Some(0.01),
                        unit: Some("m"),
                    },
                    SemanticFieldDef {
                        name: "cornerRadius",
                        kind: "number",
                        default: json!(0.002),
                        min: Some(0.0),
                        max: Some(0.05),
                        unit: Some("m"),
                    },
                ],
            },
        );
        registry.insert(
            "electronics.connector".into(),
            SemanticTypeDef {
                node_type: "electronics.connector",
                type_version: 1,
                description: "Parametric PCB connector with designator and net",
                fields: vec![
                    SemanticFieldDef {
                        name: "kind",
                        kind: "string",
                        default: json!("jst-xh"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "poles",
                        kind: "integer",
                        default: json!(4),
                        min: Some(2.0),
                        max: Some(16.0),
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "designator",
                        kind: "string",
                        default: json!("J1"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                    SemanticFieldDef {
                        name: "net",
                        kind: "string",
                        default: json!("SIG"),
                        min: None,
                        max: None,
                        unit: None,
                    },
                ],
            },
        );
        registry.insert(
            "electronics.wire".into(),
            SemanticTypeDef {
                node_type: "electronics.wire",
                type_version: 1,
                description: "Parametric wire whose endpoints follow connected connectors while preserving net",
                fields: vec![
                    SemanticFieldDef { name: "from", kind: "vec3", default: json!([0.0, 0.002, 0.0]), min: None, max: None, unit: Some("m") },
                    SemanticFieldDef { name: "to", kind: "vec3", default: json!([0.03, 0.002, 0.0]), min: None, max: None, unit: Some("m") },
                    SemanticFieldDef { name: "archHeight", kind: "number", default: json!(0.01), min: Some(0.0), max: Some(0.2), unit: Some("m") },
                    SemanticFieldDef { name: "radius", kind: "number", default: json!(0.0005), min: Some(0.0001), max: Some(0.01), unit: Some("m") },
                    SemanticFieldDef { name: "net", kind: "string", default: json!("SIG"), min: None, max: None, unit: None },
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

    fn enum_values_for(node_type: &str, field: &str) -> Option<&'static [&'static str]> {
        match (node_type, field) {
            ("architecture.window", "style") => {
                Some(&["fixed", "casement", "double-hung", "arched"])
            }
            ("architecture.window", "arch") => {
                Some(&["none", "semicircular", "segmental", "pointed"])
            }
            ("industrial.pump", "suctionSize")
            | ("industrial.pump", "dischargeSize")
            | ("industrial.valve", "size")
            | ("industrial.pipeRun", "size") => {
                Some(&["DN25", "DN40", "DN50", "DN80", "DN100", "DN150", "DN200"])
            }
            ("industrial.valve", "kind") => {
                Some(&["gate-handwheel", "ball-lever", "butterfly", "pneumatic-control", "check"])
            }
            ("industrial.conveyor", "kind") => Some(&["roller", "belt"]),
            ("science.moleculeDataset", "preset") => Some(&[
                "water",
                "methane",
                "ammonia",
                "co2",
                "ethene",
                "benzene",
                "ethanol",
                "cyclohexane",
                "caffeine",
            ]),
            ("science.representation", "style") => {
                Some(&["ball-and-stick", "space-filling", "licorice", "ribbon"])
            }
            ("science.representation", "colorScheme") => Some(&["cpk", "secondary", "spectrum"]),
            ("science.scalarField", "preset") => Some(&[
                "gyroid",
                "schwarz-p",
                "schwarz-d",
                "pi-orbital",
                "sp3-hybrid",
                "dipole-potential",
            ]),
            ("science.scalarField", "colormap") => {
                Some(&["viridis", "plasma", "turbo", "coolwarm", "plddt", "spectrum"])
            }
            ("electronics.connector", "kind") => Some(&[
                "usb-c",
                "usb-a",
                "rj45",
                "barrel-jack",
                "sma",
                "terminal-block",
                "hdmi",
                "microsd",
                "jst-xh",
            ]),
            _ => None,
        }
    }

    fn default_material_for(node_type: &str) -> (u32, f64, f64) {
        match node_type {
            "architecture.wall" => (0xe8e4dc, 0.8, 0.0),
            "architecture.window" => (0xf8fafc, 0.4, 0.1),
            "interior.cabinet" => (0xb68b5e, 0.6, 0.05),
            "industrial.pump" => (0x2563eb, 0.4, 0.65),
            "industrial.valve" => (0xdc2626, 0.4, 0.6),
            "industrial.pipeRun" => (0x94a3b8, 0.35, 0.75),
            "industrial.conveyor" => (0x475569, 0.45, 0.6),
            "science.representation" => (0xffffff, 0.38, 0.12),
            "science.scalarField" => (0xffffff, 0.45, 0.1),
            "electronics.pcbBoard" => (0x15803d, 0.55, 0.15),
            "electronics.connector" => (0xe2e8f0, 0.45, 0.35),
            "electronics.wire" => (0xef4444, 0.5, 0.1),
            _ => (0x94a3b8, 0.5, 0.1),
        }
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
                    } else if f.kind == "boolean" {
                        let b = v
                            .as_bool()
                            .ok_or_else(|| format!("Property \"{}\" must be boolean", f.name))?;
                        out.insert(f.name.into(), json!(b));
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
                        out.insert(f.name.into(), json!(nums));
                    } else if f.kind == "string" || f.kind == "enum" {
                        let s = v
                            .as_str()
                            .ok_or_else(|| format!("Property \"{}\" must be a string", f.name))?;
                        if let Some(allowed) = Self::enum_values_for(def.node_type, f.name) {
                            if !allowed.contains(&s) {
                                return Err(format!(
                                    "Property \"{}\" value \"{s}\" not in allowed enum {:?}",
                                    f.name, allowed
                                ));
                            }
                        }
                        out.insert(f.name.into(), json!(s));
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

    fn extract_dataset_atom_ids(ds: &SemanticNode) -> Vec<String> {
        if let Some(arr) =
            ds.dataset.as_ref().and_then(|d| d.get("atoms")).and_then(|a| a.as_array())
        {
            if !arr.is_empty() {
                return arr
                    .iter()
                    .enumerate()
                    .map(|(idx, a)| {
                        if let Some(id) =
                            a.get("id").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty())
                        {
                            return id.to_string();
                        }
                        let ch = a.get("chain").and_then(|v| v.as_str()).unwrap_or("A");
                        let rn = a.get("resName").and_then(|v| v.as_str()).unwrap_or("MOL");
                        let rs = a
                            .get("resSeq")
                            .and_then(|v| v.as_f64())
                            .filter(|x| x.is_finite())
                            .map(|x| x.round() as i64)
                            .unwrap_or(1);
                        let an = a
                            .get("atomName")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| {
                                format!(
                                    "{}{}",
                                    a.get("element").and_then(|v| v.as_str()).unwrap_or("C"),
                                    idx + 1
                                )
                            });
                        format!("{ch}:{rn}{rs}:{an}")
                    })
                    .collect();
            }
        }
        let preset = ds.props.get("preset").and_then(|v| v.as_str()).unwrap_or("ethanol");
        let sid = ds.props.get("structureId").and_then(|v| v.as_str()).unwrap_or(&ds.id);
        let count = match preset {
            "water" | "co2" => 3,
            "ammonia" => 4,
            "methane" => 5,
            "ethene" => 6,
            "benzene" => 12,
            "cyclohexane" => 18,
            "caffeine" => 24,
            _ => 9,
        };
        (1..=count).map(|i| format!("{sid}:{preset}:A{i}")).collect()
    }

    pub fn to_script(&self) -> Result<String, String> {
        let mut lines = vec![format!(
            "// SemanticDocument \"{}\" rev={}",
            Self::sanitize_comment(&self.doc.document_id),
            self.doc.revision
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
            let (def_col, def_rough, def_metal) = Self::default_material_for(&n.node_type);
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
                "industrial.pump" => {
                    let suc = serde_json::to_string(
                        n.props.get("suctionSize").and_then(|x| x.as_str()).unwrap_or("DN80"),
                    )
                    .unwrap();
                    let dis = serde_json::to_string(
                        n.props.get("dischargeSize").and_then(|x| x.as_str()).unwrap_or("DN50"),
                    )
                    .unwrap();
                    let kw = n.props.get("motorPowerKw").and_then(|x| x.as_f64()).unwrap_or(7.5);
                    let cr = n.props.get("casingRadius").and_then(|x| x.as_f64()).unwrap_or(0.18);
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Industrial.CentrifugalPumpGeometry({{suctionSize: {suc}, dischargeSize: {dis}, motorPowerKw: {kw}, casingRadius: {cr}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                }
                "industrial.valve" => {
                    let kind = serde_json::to_string(
                        n.props.get("kind").and_then(|x| x.as_str()).unwrap_or("butterfly"),
                    )
                    .unwrap();
                    let size = serde_json::to_string(
                        n.props.get("size").and_then(|x| x.as_str()).unwrap_or("DN50"),
                    )
                    .unwrap();
                    let of = n.props.get("openFraction").and_then(|x| x.as_f64()).unwrap_or(0.5);
                    let act =
                        n.props.get("includeActuator").and_then(|x| x.as_bool()).unwrap_or(true);
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Industrial.ValveGeometry({{kind: {kind}, size: {size}, openFraction: {of}, includeActuator: {act}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                }
                "industrial.pipeRun" => {
                    let size = serde_json::to_string(
                        n.props.get("size").and_then(|x| x.as_str()).unwrap_or("DN50"),
                    )
                    .unwrap();
                    let br = n.props.get("bendRadius").and_then(|x| x.as_f64()).unwrap_or(0.15);
                    let fl = n.props.get("flangedEnds").and_then(|x| x.as_bool()).unwrap_or(true);
                    let mut start_expr = n
                        .props
                        .get("startPoint")
                        .cloned()
                        .unwrap_or_else(|| json!([0.0, 0.4, 0.0]))
                        .to_string();
                    let mut end_expr = n
                        .props
                        .get("endPoint")
                        .cloned()
                        .unwrap_or_else(|| json!([1.5, 0.4, 0.0]))
                        .to_string();
                    let mut has_attached = false;
                    if let Some(rels) = &n.relationships {
                        for r in rels {
                            if r.kind != "attachedTo" {
                                continue;
                            }
                            if let Some(tv) = vars.get(r.target_id.as_str()) {
                                let cf = r.child_frame.as_deref().unwrap_or("start");
                                if cf == "start" || cf == "inlet" {
                                    let fk = serde_json::to_string(
                                        r.parent_frame.as_deref().unwrap_or("discharge"),
                                    )
                                    .unwrap();
                                    start_expr = format!("(() => {{ scene.updateMatrixWorld(true); {tv}.updateMatrixWorld(true); const _f = {tv}.geometry?.userData?.frames?.[{fk}] ?? {tv}.userData?.frames?.[{fk}]; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4({tv}.matrixWorld); return [_v.x, _v.y, _v.z]; }})()");
                                    has_attached = true;
                                } else if cf == "end" || cf == "outlet" {
                                    let fk = serde_json::to_string(
                                        r.parent_frame.as_deref().unwrap_or("inlet"),
                                    )
                                    .unwrap();
                                    end_expr = format!("(() => {{ scene.updateMatrixWorld(true); {tv}.updateMatrixWorld(true); const _f = {tv}.geometry?.userData?.frames?.[{fk}] ?? {tv}.userData?.frames?.[{fk}]; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4({tv}.matrixWorld); return [_v.x, _v.y, _v.z]; }})()");
                                    has_attached = true;
                                }
                            }
                        }
                    }
                    let parent_var = n
                        .relationships
                        .as_ref()
                        .and_then(|rs| {
                            rs.iter().find(|r| r.kind == "containedBy" || r.kind == "hostedBy")
                        })
                        .and_then(|c| vars.get(c.target_id.as_str()));
                    let (l0, l1) = if has_attached {
                        if let Some(pv) = parent_var {
                            (
                                format!("(() => {{ scene.updateMatrixWorld(true); {pv}.updateMatrixWorld(true); const _inv = {pv}.matrixWorld.clone().invert(); const _v = new THREE.Vector3({v}_p0[0], {v}_p0[1], {v}_p0[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; }})()"),
                                format!("(() => {{ scene.updateMatrixWorld(true); {pv}.updateMatrixWorld(true); const _inv = {pv}.matrixWorld.clone().invert(); const _v = new THREE.Vector3({v}_p1[0], {v}_p1[1], {v}_p1[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; }})()"),
                            )
                        } else {
                            (format!("{v}_p0"), format!("{v}_p1"))
                        }
                    } else {
                        (format!("{v}_p0"), format!("{v}_p1"))
                    };
                    lines.push(format!("const {v}_p0 = {start_expr};"));
                    lines.push(format!("const {v}_p1 = {end_expr};"));
                    lines.push(format!("const {v}_wp = (() => {{ const a = {l0}, b = {l1}; const dx = Math.abs(b[0]-a[0]), dy = Math.abs(b[1]-a[1]), dz = Math.abs(b[2]-a[2]); const d = (dx>1e-4?1:0)+(dy>1e-4?1:0)+(dz>1e-4?1:0); if (d<=1) return (dx+dy+dz<1e-4)?[a,[a[0]+0.5,a[1],a[2]]]:[a,b]; const m=[a[0],b[1],a[2]]; return (dx>1e-4&&dz>1e-4)?[a,m,[b[0],b[1],a[2]],b]:[a,m,b]; }})();"));
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Industrial.PipeRunGeometry({{size: {size}, waypoints: {v}_wp, bendRadius: {br}, flangedEnds: {fl}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                    lines.push(format!(
                        "{v}.userData = {{endpoints: {{start: {v}_p0, end: {v}_p1}}}};"
                    ));
                }
                "industrial.conveyor" => {
                    let kind = serde_json::to_string(
                        n.props.get("kind").and_then(|x| x.as_str()).unwrap_or("belt"),
                    )
                    .unwrap();
                    let len = n.props.get("length").and_then(|x| x.as_f64()).unwrap_or(3.0);
                    let w = n.props.get("width").and_then(|x| x.as_f64()).unwrap_or(0.6);
                    let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(0.82);
                    let sg = n.props.get("sideGuides").and_then(|x| x.as_bool()).unwrap_or(true);
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Industrial.ConveyorGeometry({{kind: {kind}, length: {len}, width: {w}, height: {h}, sideGuides: {sg}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                }
                "science.moleculeDataset" => {
                    let atom_ids = Self::extract_dataset_atom_ids(n);
                    lines.push(format!("const {v} = new THREE.Group();"));
                    lines.push(format!(
                        "{v}.userData = {};",
                        json!({
                            "structureId": n.props.get("structureId").and_then(|x| x.as_str()).unwrap_or("MOL-1"),
                            "preset": n.props.get("preset").and_then(|x| x.as_str()).unwrap_or("ethanol"),
                            "atomIds": atom_ids,
                        })
                    ));
                }
                "science.representation" => {
                    let style =
                        n.props.get("style").and_then(|x| x.as_str()).unwrap_or("ball-and-stick");
                    let scheme =
                        n.props.get("colorScheme").and_then(|x| x.as_str()).unwrap_or("cpk");
                    let scale = n.props.get("scale").and_then(|x| x.as_f64()).unwrap_or(0.1);
                    let ds = n.relationships.as_ref().and_then(|rs| {
                        rs.iter().find_map(|r| {
                            self.doc
                                .nodes
                                .get(&r.target_id)
                                .filter(|t| t.node_type == "science.moleculeDataset")
                        })
                    });
                    let atom_ids = ds.map(Self::extract_dataset_atom_ids).unwrap_or_default();
                    let ds_id = ds.map(|d| d.id.as_str());
                    if style == "ribbon" {
                        let valid_vec3 = |val: &Value| -> Option<Value> {
                            let arr = val.as_array().filter(|a| a.len() == 3)?;
                            let nums: Option<Vec<f64>> =
                                arr.iter().map(|x| x.as_f64().filter(|n| n.is_finite())).collect();
                            nums.map(|v| json!(v))
                        };
                        let ca_pts: Vec<Value> = ds
                            .and_then(|d| d.dataset.as_ref())
                            .and_then(|d| d.get("caPoints"))
                            .and_then(|v| v.as_array())
                            .map(|arr| arr.iter().filter_map(valid_vec3).collect())
                            .unwrap_or_default();
                        let atom_pts: Vec<Value> = ds
                            .and_then(|d| d.dataset.as_ref())
                            .and_then(|d| d.get("atoms"))
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|item| item.get("position").and_then(valid_vec3))
                                    .collect()
                            })
                            .unwrap_or_default();
                        let pts = if ca_pts.len() >= 2 {
                            ca_pts
                        } else if atom_pts.len() >= 2 {
                            atom_pts
                        } else {
                            vec![
                                json!([-3, 0, 0]),
                                json!([-1.5, 1.2, 0.8]),
                                json!([0, 0.2, 1.6]),
                                json!([1.5, -1.1, 0.8]),
                                json!([3, 0, 0]),
                            ]
                        };
                        let r_scheme = if scheme == "cpk" { "spectrum" } else { scheme };
                        let mut opts =
                            json!({"points": pts, "scale": scale, "colorScheme": r_scheme});
                        if let Some(spans) = ds
                            .and_then(|d| d.dataset.as_ref())
                            .and_then(|d| d.get("spans"))
                            .filter(|s| s.as_array().is_some_and(|a| !a.is_empty()))
                        {
                            opts["spans"] = spans.clone();
                        }
                        lines.push(format!(
                            "const {v} = new THREE.Mesh(new THREE.Science.RibbonGeometry({opts}), new THREE.MeshStandardMaterial({{color: {color}, vertexColors: true, roughness: {rough}, metalness: {metal}}}));"
                        ));
                        lines.push(format!(
                            "{v}.userData = Object.assign({v}.userData || {{}}, {});",
                            json!({"style": "ribbon", "datasetId": ds_id, "atomIds": atom_ids})
                        ));
                    } else {
                        let mut mol_opts = json!({
                            "name": n.id,
                            "style": style,
                            "scale": scale,
                            "sphereSegments": 10,
                        });
                        if let Some(layer) = &n.layer {
                            mol_opts["layer"] = json!(layer);
                        }
                        if let Some(atoms) = ds
                            .and_then(|d| d.dataset.as_ref())
                            .and_then(|d| d.get("atoms"))
                            .filter(|a| a.as_array().is_some_and(|x| !x.is_empty()))
                        {
                            mol_opts["atoms"] = atoms.clone();
                            if let Some(bonds) =
                                ds.and_then(|d| d.dataset.as_ref()).and_then(|d| d.get("bonds"))
                            {
                                mol_opts["bonds"] = bonds.clone();
                            }
                        } else {
                            let preset = ds
                                .and_then(|d| d.props.get("preset"))
                                .and_then(|x| x.as_str())
                                .unwrap_or("ethanol");
                            mol_opts["preset"] = json!(preset);
                        }
                        lines.push(format!(
                            "const {v}_mat = new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}});"
                        ));
                        lines.push(format!(
                            "const {v} = THREE.Science.createMoleculeGroup({mol_opts}, {{atom: {v}_mat, bond: {v}_mat}});"
                        ));
                        lines.push(format!(
                            "{v}.userData = Object.assign({v}.userData || {{}}, {});",
                            json!({"style": style, "datasetId": ds_id, "atomIds": atom_ids})
                        ));
                    }
                }
                "science.scalarField" => {
                    let preset = n.props.get("preset").and_then(|x| x.as_str()).unwrap_or("gyroid");
                    let iso = n.props.get("isoLevel").and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let res = n.props.get("resolution").and_then(|x| x.as_i64()).unwrap_or(14);
                    let bounds = n.props.get("bounds").and_then(|x| x.as_f64()).unwrap_or(1.0);
                    let cm = n.props.get("colormap").and_then(|x| x.as_str()).unwrap_or("viridis");
                    let unit = n.props.get("unit").and_then(|x| x.as_str()).unwrap_or("");
                    let mut opts = json!({"preset": preset, "isoLevel": iso, "resolution": res, "bounds": bounds, "colormap": cm, "vertexColors": true});
                    let mut sf_meta = json!({"colormap": cm});
                    if !unit.is_empty() {
                        opts["unit"] = json!(unit);
                        sf_meta["unit"] = json!(unit);
                    }
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Science.IsoSurfaceGeometry({opts}), new THREE.MeshStandardMaterial({{color: {color}, vertexColors: true, roughness: {rough}, metalness: {metal}}}));"
                    ));
                    lines.push(format!("{v}.userData = {sf_meta};"));
                }
                "electronics.pcbBoard" => {
                    let w = n.props.get("width").and_then(|x| x.as_f64()).unwrap_or(0.095);
                    let d = n.props.get("depth").and_then(|x| x.as_f64()).unwrap_or(0.07);
                    let t = n.props.get("thickness").and_then(|x| x.as_f64()).unwrap_or(0.0016);
                    let cr = n.props.get("cornerRadius").and_then(|x| x.as_f64()).unwrap_or(0.002);
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Electronics.PcbBoardGeometry({{width: {w}, depth: {d}, thickness: {t}, cornerRadius: {cr}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                }
                "electronics.connector" => {
                    let kind = serde_json::to_string(
                        n.props.get("kind").and_then(|x| x.as_str()).unwrap_or("jst-xh"),
                    )
                    .unwrap();
                    let poles = n.props.get("poles").and_then(|x| x.as_i64()).unwrap_or(4);
                    let des = serde_json::to_string(
                        n.props.get("designator").and_then(|x| x.as_str()).unwrap_or("J1"),
                    )
                    .unwrap();
                    let net = serde_json::to_string(
                        n.props.get("net").and_then(|x| x.as_str()).unwrap_or("SIG"),
                    )
                    .unwrap();
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Electronics.ConnectorGeometry({{kind: {kind}, poles: {poles}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                    lines.push(format!("{v}.userData = {{designator: {des}, net: {net}}};"));
                }
                "electronics.wire" => {
                    let ah = n.props.get("archHeight").and_then(|x| x.as_f64()).unwrap_or(0.01);
                    let rad = n.props.get("radius").and_then(|x| x.as_f64()).unwrap_or(0.0005);
                    let net = serde_json::to_string(
                        n.props.get("net").and_then(|x| x.as_str()).unwrap_or("SIG"),
                    )
                    .unwrap();
                    let mut from_expr = n
                        .props
                        .get("from")
                        .cloned()
                        .unwrap_or_else(|| json!([0.0, 0.002, 0.0]))
                        .to_string();
                    let mut to_expr = n
                        .props
                        .get("to")
                        .cloned()
                        .unwrap_or_else(|| json!([0.03, 0.002, 0.0]))
                        .to_string();
                    let mut has_attached = false;
                    if let Some(rels) = &n.relationships {
                        for r in rels {
                            if r.kind != "attachedTo" {
                                continue;
                            }
                            if let Some(tv) = vars.get(r.target_id.as_str()) {
                                let cf = r.child_frame.as_deref().unwrap_or("start");
                                let fk = serde_json::to_string(
                                    r.parent_frame.as_deref().unwrap_or("mate"),
                                )
                                .unwrap();
                                let expr = format!("(() => {{ scene.updateMatrixWorld(true); {tv}.updateMatrixWorld(true); const _f = {tv}.geometry?.userData?.frames?.[{fk}] ?? {tv}.userData?.frames?.[{fk}]; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4({tv}.matrixWorld); return [_v.x, _v.y, _v.z]; }})()");
                                if cf == "start" || cf == "from" {
                                    from_expr = expr;
                                    has_attached = true;
                                } else if cf == "end" || cf == "to" {
                                    to_expr = expr;
                                    has_attached = true;
                                }
                            }
                        }
                    }
                    let parent_var = n
                        .relationships
                        .as_ref()
                        .and_then(|rs| {
                            rs.iter().find(|r| r.kind == "containedBy" || r.kind == "hostedBy")
                        })
                        .and_then(|c| vars.get(c.target_id.as_str()));
                    let (la, lb) = if has_attached {
                        if let Some(pv) = parent_var {
                            (
                                format!("(() => {{ scene.updateMatrixWorld(true); {pv}.updateMatrixWorld(true); const _inv = {pv}.matrixWorld.clone().invert(); const _v = new THREE.Vector3({v}_a[0], {v}_a[1], {v}_a[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; }})()"),
                                format!("(() => {{ scene.updateMatrixWorld(true); {pv}.updateMatrixWorld(true); const _inv = {pv}.matrixWorld.clone().invert(); const _v = new THREE.Vector3({v}_b[0], {v}_b[1], {v}_b[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; }})()"),
                            )
                        } else {
                            (format!("{v}_a"), format!("{v}_b"))
                        }
                    } else {
                        (format!("{v}_a"), format!("{v}_b"))
                    };
                    lines.push(format!("const {v}_a = {from_expr};"));
                    lines.push(format!("const {v}_b = {to_expr};"));
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Electronics.WireHarnessGeometry({{from: {la}, to: {lb}, archHeight: {ah}, radius: {rad}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                    lines.push(format!(
                        "{v}.userData = {{net: {net}, endpoints: {{from: {v}_a, to: {v}_b}}}};"
                    ));
                }
                other => {
                    return Err(format!("No Rust script emitter for semantic type \"{other}\""))
                }
            }
            lines.push(format!("{v}.name = {};", serde_json::to_string(&n.id).unwrap()));
            let mut sem_ud = json!({"semanticId": n.id, "semanticType": n.node_type});
            if let Some(layer) = &n.layer {
                sem_ud["layer"] = json!(layer);
            }
            lines.push(format!("{v}.userData = Object.assign({v}.userData || {{}}, {sem_ud});"));
            let is_endpoint_routed =
                n.node_type == "industrial.pipeRun" || n.node_type == "electronics.wire";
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
                            let enum_vals = Self::enum_values_for(d.node_type, f.name);
                            let kind = if enum_vals.is_some() { "enum" } else { f.kind };
                            let mut obj = json!({
                                "name": f.name,
                                "kind": kind,
                                "default": f.default,
                                "min": f.min,
                                "max": f.max,
                                "unit": f.unit,
                            });
                            if let Some(vals) = enum_vals {
                                obj["values"] = json!(vals);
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
                            node_type: def.node_type.into(),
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
