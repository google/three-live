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

//! Layer 4 pluggable semantic domain-type packs for the first-party parametric kits
//! (`mechanical`, `architecture`, `interior`, `industrial`, `science`, `landscape`).
//!
//! Kept separate from [`crate::semantic_doc`] (Layer 3) so core semantic document
//! storage, transactions, and script generation have zero static dependency on kits.

use crate::semantic_doc::{
    register_semantic_domain_packs, SemanticDocumentStore, SemanticDomainPack, SemanticFieldDef,
    SemanticNode, SemanticScriptContext, SemanticTypeDef, DEFAULT_SEMANTIC_MATERIAL,
};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::sync::Arc;

fn pipe_sizes() -> Vec<Cow<'static, str>> {
    vec![
        "DN25".into(),
        "DN40".into(),
        "DN50".into(),
        "DN80".into(),
        "DN100".into(),
        "DN150".into(),
        "DN200".into(),
    ]
}

fn extract_dataset_atom_ids(ds: &SemanticNode) -> Vec<String> {
    if let Some(arr) = ds.dataset.as_ref().and_then(|d| d.get("atoms")).and_then(|a| a.as_array()) {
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

/// Mechanical domain kit semantic pack (`mechanical.spurGear`).
pub fn mechanical_pack() -> SemanticDomainPack {
    SemanticDomainPack {
        name: "mechanical".to_string(),
        types: vec![SemanticTypeDef {
            node_type: Cow::Borrowed("mechanical.spurGear"),
            type_version: 1,
            description: Cow::Borrowed("Parametric involute spur gear"),
            fields: vec![
                SemanticFieldDef {
                    name: Cow::Borrowed("teeth"),
                    kind: Cow::Borrowed("integer"),
                    default: json!(20),
                    min: Some(6.0),
                    max: Some(120.0),
                    unit: None,
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("module"),
                    kind: Cow::Borrowed("number"),
                    default: json!(0.006),
                    min: Some(0.001),
                    max: Some(0.1),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("faceWidth"),
                    kind: Cow::Borrowed("number"),
                    default: json!(0.02),
                    min: Some(0.002),
                    max: Some(0.5),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("boreRadius"),
                    kind: Cow::Borrowed("number"),
                    default: json!(0.01),
                    min: Some(0.0),
                    max: Some(0.5),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
            ],

            default_material: DEFAULT_SEMANTIC_MATERIAL,
            endpoint_routed: false,
            emit_script: Some(Arc::new(
                |ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
                    let (id, n, v, vars, color, rough, metal) = (
                        ctx.id,
                        ctx.node,
                        ctx.var_name,
                        ctx.vars,
                        ctx.color,
                        ctx.roughness,
                        ctx.metalness,
                    );
                    let _ = (id, n, v, vars, color, rough, metal);
                    let teeth = n.props.get("teeth").and_then(|x| x.as_i64()).unwrap_or(20);
                    let module = n.props.get("module").and_then(|x| x.as_f64()).unwrap_or(0.006);
                    let fw = n.props.get("faceWidth").and_then(|x| x.as_f64()).unwrap_or(0.02);
                    let br = n.props.get("boreRadius").and_then(|x| x.as_f64()).unwrap_or(0.01);
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({{teeth: {teeth}, module: {module}, faceWidth: {fw}, boreRadius: {br}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                    Ok(())
                },
            )),
        }],
    }
}

/// Architecture domain kit semantic pack (`architecture.wall`, `architecture.window`).
pub fn architecture_pack() -> SemanticDomainPack {
    SemanticDomainPack {
        name: "architecture".to_string(),
        types: vec![
            SemanticTypeDef {
                node_type: Cow::Borrowed("architecture.wall"),
                type_version: 1,
                description: Cow::Borrowed("Parametric wall hosting openings via hostedBy"),
                fields: vec![
                    SemanticFieldDef {
                        name: Cow::Borrowed("length"),
                        kind: Cow::Borrowed("number"),
                        default: json!(4.0),
                        min: Some(0.3),
                        max: Some(50.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("height"),
                        kind: Cow::Borrowed("number"),
                        default: json!(2.8),
                        min: Some(0.5),
                        max: Some(15.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("thickness"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.2),
                        min: Some(0.05),
                        max: Some(1.5),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                ],

                default_material: (0xe8e4dc, 0.8, 0.0),
                endpoint_routed: false,
                emit_script: Some(Arc::new(
                    |ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
                        let (id, n, v, vars, color, rough, metal) = (
                            ctx.id,
                            ctx.node,
                            ctx.var_name,
                            ctx.vars,
                            ctx.color,
                            ctx.roughness,
                            ctx.metalness,
                        );
                        let _ = (id, n, v, vars, color, rough, metal);
                        let len = n.props.get("length").and_then(|x| x.as_f64()).unwrap_or(4.0);
                        let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(2.8);
                        let t = n.props.get("thickness").and_then(|x| x.as_f64()).unwrap_or(0.2);
                        let openings: Vec<Value> = ctx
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
                        Ok(())
                    },
                )),
            },
            SemanticTypeDef {
                node_type: Cow::Borrowed("architecture.window"),
                type_version: 1,
                description: Cow::Borrowed("Parametric window hosted by architecture.wall"),
                fields: vec![
                    SemanticFieldDef {
                        name: Cow::Borrowed("width"),
                        kind: Cow::Borrowed("number"),
                        default: json!(1.2192),
                        min: Some(0.3),
                        max: Some(6.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("height"),
                        kind: Cow::Borrowed("number"),
                        default: json!(1.2192),
                        min: Some(0.3),
                        max: Some(4.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("sillHeight"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.9),
                        min: Some(0.0),
                        max: Some(4.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("offsetX"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.0),
                        min: Some(-25.0),
                        max: Some(25.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("style"),
                        kind: Cow::Borrowed("string"),
                        default: json!("arched"),
                        min: None,
                        max: None,
                        unit: None,
                        enum_values: vec![
                            "fixed".into(),
                            "casement".into(),
                            "double-hung".into(),
                            "arched".into(),
                        ],
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("arch"),
                        kind: Cow::Borrowed("string"),
                        default: json!("semicircular"),
                        min: None,
                        max: None,
                        unit: None,
                        enum_values: vec![
                            "none".into(),
                            "semicircular".into(),
                            "segmental".into(),
                            "pointed".into(),
                        ],
                    },
                ],

                default_material: (0xf8fafc, 0.4, 0.1),
                endpoint_routed: false,
                emit_script: Some(Arc::new(
                    |ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
                        let (id, n, v, vars, color, rough, metal) = (
                            ctx.id,
                            ctx.node,
                            ctx.var_name,
                            ctx.vars,
                            ctx.color,
                            ctx.roughness,
                            ctx.metalness,
                        );
                        let _ = (id, n, v, vars, color, rough, metal);
                        let w = n.props.get("width").and_then(|x| x.as_f64()).unwrap_or(1.2192);
                        let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(1.2192);
                        let style =
                            n.props.get("style").and_then(|x| x.as_str()).unwrap_or("arched");
                        lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Architecture.WindowGeometry({{width: {w}, height: {h}, style: {}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));",
                        serde_json::to_string(style).unwrap()
                    ));
                        if n.relationships
                            .as_ref()
                            .map_or(false, |rs| rs.iter().any(|r| r.kind == "hostedBy"))
                        {
                            let ox = n.props.get("offsetX").and_then(|x| x.as_f64()).unwrap_or(0.0);
                            let sy =
                                n.props.get("sillHeight").and_then(|x| x.as_f64()).unwrap_or(0.9);
                            lines.push(format!("{v}.position.set({ox}, {sy}, 0);"));
                        }
                        Ok(())
                    },
                )),
            },
        ],
    }
}

/// Interior domain kit semantic pack (`interior.cabinet`).
pub fn interior_pack() -> SemanticDomainPack {
    SemanticDomainPack {
        name: "interior".to_string(),
        types: vec![SemanticTypeDef {
            node_type: Cow::Borrowed("interior.cabinet"),
            type_version: 1,
            description: Cow::Borrowed("Parametric kitchen/millwork cabinet"),
            fields: vec![
                SemanticFieldDef {
                    name: Cow::Borrowed("width"),
                    kind: Cow::Borrowed("number"),
                    default: json!(0.8),
                    min: Some(0.2),
                    max: Some(2.4),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("height"),
                    kind: Cow::Borrowed("number"),
                    default: json!(0.9),
                    min: Some(0.3),
                    max: Some(2.6),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("depth"),
                    kind: Cow::Borrowed("number"),
                    default: json!(0.6),
                    min: Some(0.2),
                    max: Some(1.2),
                    unit: Some(Cow::Borrowed("m")),
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("doors"),
                    kind: Cow::Borrowed("integer"),
                    default: json!(2),
                    min: Some(0.0),
                    max: Some(4.0),
                    unit: None,
                    enum_values: Vec::new(),
                },
                SemanticFieldDef {
                    name: Cow::Borrowed("drawers"),
                    kind: Cow::Borrowed("integer"),
                    default: json!(1),
                    min: Some(0.0),
                    max: Some(6.0),
                    unit: None,
                    enum_values: Vec::new(),
                },
            ],

            default_material: (0xb68b5e, 0.6, 0.05),
            endpoint_routed: false,
            emit_script: Some(Arc::new(
                |ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
                    let (id, n, v, vars, color, rough, metal) = (
                        ctx.id,
                        ctx.node,
                        ctx.var_name,
                        ctx.vars,
                        ctx.color,
                        ctx.roughness,
                        ctx.metalness,
                    );
                    let _ = (id, n, v, vars, color, rough, metal);
                    let w = n.props.get("width").and_then(|x| x.as_f64()).unwrap_or(0.8);
                    let h = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(0.9);
                    let d = n.props.get("depth").and_then(|x| x.as_f64()).unwrap_or(0.6);
                    let doors = n.props.get("doors").and_then(|x| x.as_i64()).unwrap_or(2);
                    let drawers = n.props.get("drawers").and_then(|x| x.as_i64()).unwrap_or(1);
                    lines.push(format!(
                        "const {v} = new THREE.Mesh(new THREE.Interior.CabinetGeometry({{width: {w}, height: {h}, depth: {d}, doors: {doors}, drawers: {drawers}}}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                    ));
                    Ok(())
                },
            )),
        }],
    }
}

/// Industrial domain kit semantic pack (`industrial.pump`, `valve`, `pipeRun`, `conveyor`).
pub fn industrial_pack() -> SemanticDomainPack {
    SemanticDomainPack {
        name: "industrial".to_string(),
        types: vec![
            SemanticTypeDef {
                node_type: Cow::Borrowed("industrial.pump"),
                type_version: 1,
                description: Cow::Borrowed("Parametric centrifugal process pump"),
                fields: vec![
                    SemanticFieldDef {
                        name: Cow::Borrowed("suctionSize"),
                        kind: Cow::Borrowed("string"),
                        default: json!("DN80"),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: pipe_sizes() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("dischargeSize"),
                        kind: Cow::Borrowed("string"),
                        default: json!("DN50"),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: pipe_sizes() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("motorPowerKw"),
                        kind: Cow::Borrowed("number"),
                        default: json!(7.5),
                        min: Some(0.5),
                        max: Some(500.0),
                        unit: Some(Cow::Borrowed("kW")),
                     enum_values: Vec::new() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("casingRadius"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.18),
                        min: Some(0.05),
                        max: Some(1.5),
                        unit: Some(Cow::Borrowed("m")),
                     enum_values: Vec::new() },
                ],

        default_material: (0x2563eb, 0.4, 0.65),
        endpoint_routed: false,
        emit_script: Some(Arc::new(|ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
        let (id, n, v, vars, color, rough, metal) = (
            ctx.id,
            ctx.node,
            ctx.var_name,
            ctx.vars,
            ctx.color,
            ctx.roughness,
            ctx.metalness,
        );
        let _ = (id, n, v, vars, color, rough, metal);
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
        Ok(())
    })),
    },
            SemanticTypeDef {
                node_type: Cow::Borrowed("industrial.valve"),
                type_version: 1,
                description: Cow::Borrowed("Parametric process isolation/control valve"),
                fields: vec![
                    SemanticFieldDef {
                        name: Cow::Borrowed("kind"),
                        kind: Cow::Borrowed("string"),
                        default: json!("butterfly"),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: vec!["gate-handwheel".into(), "ball-lever".into(), "butterfly".into(), "pneumatic-control".into(), "check".into()] },
                    SemanticFieldDef {
                        name: Cow::Borrowed("size"),
                        kind: Cow::Borrowed("string"),
                        default: json!("DN50"),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: pipe_sizes() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("openFraction"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.5),
                        min: Some(0.0),
                        max: Some(1.0),
                        unit: None,
                     enum_values: Vec::new() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("includeActuator"),
                        kind: Cow::Borrowed("boolean"),
                        default: json!(true),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: Vec::new() },
                ],

        default_material: (0xdc2626, 0.4, 0.6),
        endpoint_routed: false,
        emit_script: Some(Arc::new(|ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
        let (id, n, v, vars, color, rough, metal) = (
            ctx.id,
            ctx.node,
            ctx.var_name,
            ctx.vars,
            ctx.color,
            ctx.roughness,
            ctx.metalness,
        );
        let _ = (id, n, v, vars, color, rough, metal);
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
        Ok(())
    })),
    },
            SemanticTypeDef {
                node_type: Cow::Borrowed("industrial.pipeRun"),
                type_version: 1,
                description: Cow::Borrowed("Parametric process pipe run whose endpoints follow connected pump/valve frames"),
                fields: vec![
                    SemanticFieldDef { name: Cow::Borrowed("size"), kind: Cow::Borrowed("string"), default: json!("DN50"), min: None, max: None, unit: None,  enum_values: pipe_sizes() },
                    SemanticFieldDef { name: Cow::Borrowed("startPoint"), kind: Cow::Borrowed("vec3"), default: json!([0.0, 0.4, 0.0]), min: None, max: None, unit: Some(Cow::Borrowed("m")),  enum_values: Vec::new() },
                    SemanticFieldDef { name: Cow::Borrowed("endPoint"), kind: Cow::Borrowed("vec3"), default: json!([1.5, 0.4, 0.0]), min: None, max: None, unit: Some(Cow::Borrowed("m")),  enum_values: Vec::new() },
                    SemanticFieldDef { name: Cow::Borrowed("bendRadius"), kind: Cow::Borrowed("number"), default: json!(0.15), min: Some(0.02), max: Some(2.0), unit: Some(Cow::Borrowed("m")),  enum_values: Vec::new() },
                    SemanticFieldDef { name: Cow::Borrowed("flangedEnds"), kind: Cow::Borrowed("boolean"), default: json!(true), min: None, max: None, unit: None,  enum_values: Vec::new() },
                ],

        default_material: (0x94a3b8, 0.35, 0.75),
        endpoint_routed: true,
        emit_script: Some(Arc::new(|ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
        let (id, n, v, vars, color, rough, metal) = (
            ctx.id,
            ctx.node,
            ctx.var_name,
            ctx.vars,
            ctx.color,
            ctx.roughness,
            ctx.metalness,
        );
        let _ = (id, n, v, vars, color, rough, metal);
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
        Ok(())
    })),
    },
            SemanticTypeDef {
                node_type: Cow::Borrowed("industrial.conveyor"),
                type_version: 1,
                description: Cow::Borrowed("Parametric roller or belt conveyor"),
                fields: vec![
                    SemanticFieldDef {
                        name: Cow::Borrowed("kind"),
                        kind: Cow::Borrowed("string"),
                        default: json!("belt"),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: vec!["roller".into(), "belt".into()] },
                    SemanticFieldDef {
                        name: Cow::Borrowed("length"),
                        kind: Cow::Borrowed("number"),
                        default: json!(3.0),
                        min: Some(0.5),
                        max: Some(30.0),
                        unit: Some(Cow::Borrowed("m")),
                     enum_values: Vec::new() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("width"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.6),
                        min: Some(0.15),
                        max: Some(3.0),
                        unit: Some(Cow::Borrowed("m")),
                     enum_values: Vec::new() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("height"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.82),
                        min: Some(0.2),
                        max: Some(3.0),
                        unit: Some(Cow::Borrowed("m")),
                     enum_values: Vec::new() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("sideGuides"),
                        kind: Cow::Borrowed("boolean"),
                        default: json!(true),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: Vec::new() },
                ],

        default_material: (0x475569, 0.45, 0.6),
        endpoint_routed: false,
        emit_script: Some(Arc::new(|ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
        let (id, n, v, vars, color, rough, metal) = (
            ctx.id,
            ctx.node,
            ctx.var_name,
            ctx.vars,
            ctx.color,
            ctx.roughness,
            ctx.metalness,
        );
        let _ = (id, n, v, vars, color, rough, metal);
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
        Ok(())
    })),
    },
        ],
    }
}

/// Science domain kit semantic pack (`science.moleculeDataset`, `representation`, `scalarField`).
pub fn science_pack() -> SemanticDomainPack {
    SemanticDomainPack {
        name: "science".to_string(),
        types: vec![
            SemanticTypeDef {
                node_type: Cow::Borrowed("science.moleculeDataset"),
                type_version: 1,
                description: Cow::Borrowed("Molecular dataset anchor holding stable atom IDs shared across representations"),
                fields: vec![
                    SemanticFieldDef { name: Cow::Borrowed("preset"), kind: Cow::Borrowed("string"), default: json!("ethanol"), min: None, max: None, unit: None,  enum_values: vec!["water".into(), "methane".into(), "ammonia".into(), "co2".into(), "ethene".into(), "benzene".into(), "ethanol".into(), "cyclohexane".into(), "caffeine".into()] },
                    SemanticFieldDef { name: Cow::Borrowed("structureId"), kind: Cow::Borrowed("string"), default: json!("MOL-1"), min: None, max: None, unit: None,  enum_values: Vec::new() },
                    SemanticFieldDef { name: Cow::Borrowed("scale"), kind: Cow::Borrowed("number"), default: json!(0.1), min: Some(0.005), max: Some(5.0), unit: None,  enum_values: Vec::new() },
                ],

        default_material: DEFAULT_SEMANTIC_MATERIAL,
        endpoint_routed: false,
        emit_script: Some(Arc::new(|ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
        let (id, n, v, vars, color, rough, metal) = (
            ctx.id,
            ctx.node,
            ctx.var_name,
            ctx.vars,
            ctx.color,
            ctx.roughness,
            ctx.metalness,
        );
        let _ = (id, n, v, vars, color, rough, metal);
                    let atom_ids = extract_dataset_atom_ids(n);
                    lines.push(format!("const {v} = new THREE.Group();"));
                    lines.push(format!(
                        "{v}.userData = {};",
                        json!({
                            "structureId": n.props.get("structureId").and_then(|x| x.as_str()).unwrap_or("MOL-1"),
                            "preset": n.props.get("preset").and_then(|x| x.as_str()).unwrap_or("ethanol"),
                            "atomIds": atom_ids,
                        })
                    ));
        Ok(())
    })),
    },
            SemanticTypeDef {
                node_type: Cow::Borrowed("science.representation"),
                type_version: 1,
                description: Cow::Borrowed("Switchable molecular representation preserving atom IDs"),
                fields: vec![
                    SemanticFieldDef {
                        name: Cow::Borrowed("style"),
                        kind: Cow::Borrowed("string"),
                        default: json!("ball-and-stick"),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: vec!["ball-and-stick".into(), "space-filling".into(), "licorice".into(), "ribbon".into()] },
                    SemanticFieldDef {
                        name: Cow::Borrowed("colorScheme"),
                        kind: Cow::Borrowed("string"),
                        default: json!("cpk"),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: vec!["cpk".into(), "secondary".into(), "spectrum".into()] },
                    SemanticFieldDef {
                        name: Cow::Borrowed("scale"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.1),
                        min: Some(0.005),
                        max: Some(5.0),
                        unit: None,
                     enum_values: Vec::new() },
                ],

        default_material: (0xffffff, 0.38, 0.12),
        endpoint_routed: false,
        emit_script: Some(Arc::new(|ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
        let (id, n, v, vars, color, rough, metal) = (
            ctx.id,
            ctx.node,
            ctx.var_name,
            ctx.vars,
            ctx.color,
            ctx.roughness,
            ctx.metalness,
        );
        let _ = (id, n, v, vars, color, rough, metal);
                    let style =
                        n.props.get("style").and_then(|x| x.as_str()).unwrap_or("ball-and-stick");
                    let scheme =
                        n.props.get("colorScheme").and_then(|x| x.as_str()).unwrap_or("cpk");
                    let scale = n.props.get("scale").and_then(|x| x.as_f64()).unwrap_or(0.1);
                    let ds = n.relationships.as_ref().and_then(|rs| {
                        rs.iter().find_map(|r| {
                            ctx.nodes
                                .get(&r.target_id)
                                .filter(|t| t.node_type == "science.moleculeDataset")
                        })
                    });
                    let atom_ids = ds.map(extract_dataset_atom_ids).unwrap_or_default();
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
        Ok(())
    })),
    },
            SemanticTypeDef {
                node_type: Cow::Borrowed("science.scalarField"),
                type_version: 1,
                description: Cow::Borrowed("Parametric 3D scalar isosurface field"),
                fields: vec![
                    SemanticFieldDef {
                        name: Cow::Borrowed("preset"),
                        kind: Cow::Borrowed("string"),
                        default: json!("gyroid"),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: vec!["gyroid".into(), "schwarz-p".into(), "schwarz-d".into(), "pi-orbital".into(), "sp3-hybrid".into(), "dipole-potential".into()] },
                    SemanticFieldDef {
                        name: Cow::Borrowed("isoLevel"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.0),
                        min: Some(-10.0),
                        max: Some(10.0),
                        unit: None,
                     enum_values: Vec::new() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("resolution"),
                        kind: Cow::Borrowed("integer"),
                        default: json!(14),
                        min: Some(8.0),
                        max: Some(48.0),
                        unit: None,
                     enum_values: Vec::new() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("bounds"),
                        kind: Cow::Borrowed("number"),
                        default: json!(1.0),
                        min: Some(0.1),
                        max: Some(20.0),
                        unit: Some(Cow::Borrowed("m")),
                     enum_values: Vec::new() },
                    SemanticFieldDef {
                        name: Cow::Borrowed("colormap"),
                        kind: Cow::Borrowed("string"),
                        default: json!("viridis"),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: vec!["viridis".into(), "plasma".into(), "turbo".into(), "coolwarm".into(), "plddt".into(), "spectrum".into()] },
                    SemanticFieldDef {
                        name: Cow::Borrowed("unit"),
                        kind: Cow::Borrowed("string"),
                        default: json!(""),
                        min: None,
                        max: None,
                        unit: None,
                     enum_values: Vec::new() },
                ],

        default_material: (0xffffff, 0.45, 0.1),
        endpoint_routed: false,
        emit_script: Some(Arc::new(|ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
        let (id, n, v, vars, color, rough, metal) = (
            ctx.id,
            ctx.node,
            ctx.var_name,
            ctx.vars,
            ctx.color,
            ctx.roughness,
            ctx.metalness,
        );
        let _ = (id, n, v, vars, color, rough, metal);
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
        Ok(())
    })),
    },
        ],
    }
}

/// Landscape domain kit semantic pack (`landscape.tree`, `landscape.plantPatch`, `landscape.terrain`).
pub fn landscape_pack() -> SemanticDomainPack {
    let detail_values = || vec!["low".into(), "medium".into(), "high".into()];
    SemanticDomainPack {
        name: "landscape".to_string(),
        types: vec![
            SemanticTypeDef {
                node_type: Cow::Borrowed("landscape.tree"),
                type_version: 1,
                description: Cow::Borrowed(
                    "Parametric seeded tree with instanced foliage (THREE.Landscape.createTree)",
                ),
                fields: vec![
                    SemanticFieldDef {
                        name: Cow::Borrowed("habit"),
                        kind: Cow::Borrowed("string"),
                        default: json!("spreading"),
                        min: None,
                        max: None,
                        unit: None,
                        enum_values: vec![
                            "spreading".into(),
                            "oval".into(),
                            "columnar".into(),
                            "conifer".into(),
                            "multi-stem".into(),
                            "palm".into(),
                        ],
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("height"),
                        kind: Cow::Borrowed("number"),
                        default: json!(8.0),
                        min: Some(0.8),
                        max: Some(40.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("spread"),
                        kind: Cow::Borrowed("number"),
                        default: json!(7.0),
                        min: Some(0.3),
                        max: Some(40.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("trunkDiameter"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.45),
                        min: Some(0.03),
                        max: Some(3.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("seed"),
                        kind: Cow::Borrowed("integer"),
                        default: json!(1),
                        min: Some(1.0),
                        max: Some(1000000.0),
                        unit: None,
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("detail"),
                        kind: Cow::Borrowed("string"),
                        default: json!("medium"),
                        min: None,
                        max: None,
                        unit: None,
                        enum_values: detail_values(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("foliage"),
                        kind: Cow::Borrowed("boolean"),
                        default: json!(true),
                        min: None,
                        max: None,
                        unit: None,
                        enum_values: Vec::new(),
                    },
                ],
                default_material: (0x496d38, 0.78, 0.0),
                endpoint_routed: false,
                emit_script: Some(Arc::new(
                    |ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
                        let n = ctx.node;
                        let v = ctx.var_name;
                        let habit =
                            n.props.get("habit").and_then(|x| x.as_str()).unwrap_or("spreading");
                        let height = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(8.0);
                        let spread = n.props.get("spread").and_then(|x| x.as_f64()).unwrap_or(7.0);
                        let trunk_d =
                            n.props.get("trunkDiameter").and_then(|x| x.as_f64()).unwrap_or(0.45);
                        let seed = n.props.get("seed").and_then(|x| x.as_i64()).unwrap_or(1);
                        let detail =
                            n.props.get("detail").and_then(|x| x.as_str()).unwrap_or("medium");
                        let foliage =
                            n.props.get("foliage").and_then(|x| x.as_bool()).unwrap_or(true);
                        let opts = json!({
                            "habit": habit,
                            "height": height,
                            "spread": spread,
                            "trunkDiameter": trunk_d,
                            "seed": seed,
                            "detail": detail,
                            "foliage": foliage,
                        });
                        lines.push(format!("const {v} = THREE.Landscape.createTree({opts});"));
                        Ok(())
                    },
                )),
            },
            SemanticTypeDef {
                node_type: Cow::Borrowed("landscape.plantPatch"),
                type_version: 1,
                description: Cow::Borrowed(
                    "Parametric instanced plant patch (THREE.Landscape.createPlantPatch)",
                ),
                fields: vec![
                    SemanticFieldDef {
                        name: Cow::Borrowed("kind"),
                        kind: Cow::Borrowed("string"),
                        default: json!("shrub"),
                        min: None,
                        max: None,
                        unit: None,
                        enum_values: vec![
                            "shrub".into(),
                            "grass".into(),
                            "fern".into(),
                            "groundcover".into(),
                        ],
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("radius"),
                        kind: Cow::Borrowed("number"),
                        default: json!(1.5),
                        min: Some(0.15),
                        max: Some(50.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("height"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.85),
                        min: Some(0.03),
                        max: Some(6.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("spread"),
                        kind: Cow::Borrowed("number"),
                        default: json!(1.0),
                        min: Some(0.05),
                        max: Some(6.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("count"),
                        kind: Cow::Borrowed("integer"),
                        default: json!(8),
                        min: Some(1.0),
                        max: Some(1024.0),
                        unit: None,
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("seed"),
                        kind: Cow::Borrowed("integer"),
                        default: json!(1),
                        min: Some(1.0),
                        max: Some(1000000.0),
                        unit: None,
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("detail"),
                        kind: Cow::Borrowed("string"),
                        default: json!("medium"),
                        min: None,
                        max: None,
                        unit: None,
                        enum_values: detail_values(),
                    },
                ],
                default_material: (0x47733a, 0.8, 0.0),
                endpoint_routed: false,
                emit_script: Some(Arc::new(
                    |ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
                        let n = ctx.node;
                        let v = ctx.var_name;
                        let kind = n.props.get("kind").and_then(|x| x.as_str()).unwrap_or("shrub");
                        let radius = n.props.get("radius").and_then(|x| x.as_f64()).unwrap_or(1.5);
                        let height = n.props.get("height").and_then(|x| x.as_f64()).unwrap_or(0.85);
                        let spread = n.props.get("spread").and_then(|x| x.as_f64()).unwrap_or(1.0);
                        let count = n.props.get("count").and_then(|x| x.as_i64()).unwrap_or(8);
                        let seed = n.props.get("seed").and_then(|x| x.as_i64()).unwrap_or(1);
                        let detail =
                            n.props.get("detail").and_then(|x| x.as_str()).unwrap_or("medium");
                        let opts = json!({
                            "kind": kind,
                            "radius": radius,
                            "height": height,
                            "spread": spread,
                            "count": count,
                            "seed": seed,
                            "detail": detail,
                        });
                        lines
                            .push(format!("const {v} = THREE.Landscape.createPlantPatch({opts});"));
                        Ok(())
                    },
                )),
            },
            SemanticTypeDef {
                node_type: Cow::Borrowed("landscape.terrain"),
                type_version: 1,
                description: Cow::Borrowed(
                    "Parametric walkable terrain heightfield (THREE.Landscape.TerrainGeometry)",
                ),
                fields: vec![
                    SemanticFieldDef {
                        name: Cow::Borrowed("width"),
                        kind: Cow::Borrowed("number"),
                        default: json!(20.0),
                        min: Some(0.5),
                        max: Some(500.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("depth"),
                        kind: Cow::Borrowed("number"),
                        default: json!(20.0),
                        min: Some(0.5),
                        max: Some(500.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("segmentsX"),
                        kind: Cow::Borrowed("integer"),
                        default: json!(24),
                        min: Some(1.0),
                        max: Some(128.0),
                        unit: None,
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("segmentsZ"),
                        kind: Cow::Borrowed("integer"),
                        default: json!(24),
                        min: Some(1.0),
                        max: Some(128.0),
                        unit: None,
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("skirtDepth"),
                        kind: Cow::Borrowed("number"),
                        default: json!(0.6),
                        min: Some(0.0),
                        max: Some(50.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("uvScale"),
                        kind: Cow::Borrowed("number"),
                        default: json!(2.0),
                        min: Some(0.05),
                        max: Some(100.0),
                        unit: Some(Cow::Borrowed("m")),
                        enum_values: Vec::new(),
                    },
                    SemanticFieldDef {
                        name: Cow::Borrowed("detail"),
                        kind: Cow::Borrowed("string"),
                        default: json!("medium"),
                        min: None,
                        max: None,
                        unit: None,
                        enum_values: detail_values(),
                    },
                ],
                default_material: (0x5c7a3e, 0.92, 0.0),
                endpoint_routed: false,
                emit_script: Some(Arc::new(
                    |ctx: &SemanticScriptContext<'_>, lines: &mut Vec<String>| {
                        let (n, v, color, rough, metal) =
                            (ctx.node, ctx.var_name, ctx.color, ctx.roughness, ctx.metalness);
                        let width = n.props.get("width").and_then(|x| x.as_f64()).unwrap_or(20.0);
                        let depth = n.props.get("depth").and_then(|x| x.as_f64()).unwrap_or(20.0);
                        let sx = n.props.get("segmentsX").and_then(|x| x.as_i64()).unwrap_or(24);
                        let sz = n.props.get("segmentsZ").and_then(|x| x.as_i64()).unwrap_or(24);
                        let skirt =
                            n.props.get("skirtDepth").and_then(|x| x.as_f64()).unwrap_or(0.6);
                        let uv_scale =
                            n.props.get("uvScale").and_then(|x| x.as_f64()).unwrap_or(2.0);
                        let detail =
                            n.props.get("detail").and_then(|x| x.as_str()).unwrap_or("medium");
                        let opts = json!({
                            "width": width,
                            "depth": depth,
                            "segmentsX": sx,
                            "segmentsZ": sz,
                            "skirtDepth": skirt,
                            "uvScale": uv_scale,
                            "detail": detail,
                        });
                        lines.push(format!(
                            "const {v} = new THREE.Mesh(new THREE.Landscape.TerrainGeometry({opts}), new THREE.MeshStandardMaterial({{color: {color}, roughness: {rough}, metalness: {metal}}}));"
                        ));
                        Ok(())
                    },
                )),
            },
        ],
    }
}

/// All six first-party Layer 4 semantic domain-type packs.
pub fn standard_domain_packs() -> Vec<SemanticDomainPack> {
    vec![
        mechanical_pack(),
        architecture_pack(),
        interior_pack(),
        industrial_pack(),
        science_pack(),
        landscape_pack(),
    ]
}

/// Registers all six first-party Layer 4 domain packs onto a single store instance.
pub fn register_standard_domain_packs(store: &mut SemanticDocumentStore) {
    for pack in standard_domain_packs() {
        store.register_domain_pack(pack).expect("standard semantic domain pack must be valid");
    }
}

/// Creates a new [`SemanticDocumentStore`] pre-loaded with all six first-party Layer 4 domain packs.
pub fn store_with_standard_domain_packs(document_id: impl Into<String>) -> SemanticDocumentStore {
    let mut store = SemanticDocumentStore::new(document_id);
    register_standard_domain_packs(&mut store);
    store
}

/// Atomically registers all six first-party Layer 4 domain packs globally so subsequent
/// `SemanticDocumentStore::new(...)` instances include them automatically.
pub fn register_default_standard_domain_packs() -> Result<(), String> {
    register_semantic_domain_packs(standard_domain_packs())
}
