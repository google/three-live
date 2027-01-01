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

//! URDF XML parser and kinematic tree validator.

use crate::urdf::math::{hypot3, Vec3, Vec4};
use crate::urdf::xml::{child_by_tag, children_by_tag, parse_xml, XmlElement};
use std::collections::{BTreeMap, HashMap, HashSet};

pub const MAX_URDF_LINKS: usize = 4_096;
pub const MAX_URDF_JOINTS: usize = 4_096;
pub const MAX_KINEMATIC_DEPTH: usize = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrdfJointKind {
    Fixed,
    Revolute,
    Continuous,
    Prismatic,
}

impl UrdfJointKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Fixed => "fixed",
            Self::Revolute => "revolute",
            Self::Continuous => "continuous",
            Self::Prismatic => "prismatic",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct UrdfOrigin {
    pub xyz: Vec3,
    pub rpy: Vec3,
}

impl Default for UrdfOrigin {
    fn default() -> Self {
        Self { xyz: [0.0; 3], rpy: [0.0; 3] }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct UrdfMaterial {
    pub name: Option<String>,
    /// sRGB RGBA in `[0, 1]`.
    pub rgba: Option<Vec4>,
    pub texture_filename: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum UrdfGeometry {
    Box { size: Vec3 },
    Cylinder { radius: f64, length: f64 },
    Sphere { radius: f64 },
    Mesh { filename: String, scale: Vec3 },
}

#[derive(Debug, Clone, PartialEq)]
pub struct UrdfVisualOrCollision {
    pub name: Option<String>,
    pub origin: UrdfOrigin,
    pub geometry: UrdfGeometry,
    pub material: Option<UrdfMaterial>,
}

#[derive(Debug, Clone)]
pub struct UrdfLink {
    pub name: String,
    pub visuals: Vec<UrdfVisualOrCollision>,
    pub collisions: Vec<UrdfVisualOrCollision>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct UrdfMimic {
    pub joint: String,
    pub multiplier: f64,
    pub offset: f64,
}

#[derive(Debug, Clone)]
pub struct UrdfJoint {
    pub name: String,
    pub kind: UrdfJointKind,
    pub parent: String,
    pub child: String,
    pub origin: UrdfOrigin,
    /// Unit axis in the joint's local frame (URDF default is `[1, 0, 0]`).
    pub axis: Vec3,
    pub lower: Option<f64>,
    pub upper: Option<f64>,
    pub mimic: Option<UrdfMimic>,
}

#[derive(Debug, Clone)]
pub struct ParsedUrdf {
    pub robot_name: String,
    pub root_link: String,
    /// Preserves link declaration order deterministically.
    pub link_order: Vec<String>,
    pub links: HashMap<String, UrdfLink>,
    pub joints: Vec<UrdfJoint>,
    pub materials: BTreeMap<String, UrdfMaterial>,
    pub children_by_link: HashMap<String, Vec<usize>>,
    pub warnings: Vec<String>,
}

fn parse_nums(
    raw: Option<&str>,
    count: usize,
    label: &str,
    fallback: Option<&[f64]>,
) -> Result<Vec<f64>, String> {
    let trimmed = raw.map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        if let Some(fb) = fallback {
            return Ok(fb.to_vec());
        }
        return Err(format!("{label}: missing numeric attribute"));
    }
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    if parts.len() != count {
        return Err(format!("{label}: expected {count} numbers, got \"{trimmed}\""));
    }
    let mut out = Vec::with_capacity(count);
    for p in parts {
        let v: f64 =
            p.parse().map_err(|_| format!("{label}: non-finite number in \"{trimmed}\""))?;
        if !v.is_finite() {
            return Err(format!("{label}: non-finite number in \"{trimmed}\""));
        }
        out.push(v);
    }
    Ok(out)
}

fn parse_opt_num(raw: Option<&str>, label: &str) -> Result<Option<f64>, String> {
    let trimmed = raw.map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        return Ok(None);
    }
    let v: f64 =
        trimmed.parse().map_err(|_| format!("{label}: non-finite number \"{trimmed}\""))?;
    if !v.is_finite() {
        return Err(format!("{label}: non-finite number \"{trimmed}\""));
    }
    Ok(Some(v))
}

fn parse_origin(el: Option<&XmlElement>, label: &str) -> Result<UrdfOrigin, String> {
    let Some(el) = el else {
        return Ok(UrdfOrigin::default());
    };
    let xyz =
        parse_nums(el.attr("xyz"), 3, &format!("{label} origin xyz"), Some(&[0.0, 0.0, 0.0]))?;
    let rpy =
        parse_nums(el.attr("rpy"), 3, &format!("{label} origin rpy"), Some(&[0.0, 0.0, 0.0]))?;
    Ok(UrdfOrigin { xyz: [xyz[0], xyz[1], xyz[2]], rpy: [rpy[0], rpy[1], rpy[2]] })
}

fn parse_material(el: &XmlElement, label: &str) -> Result<UrdfMaterial, String> {
    let name = el.attr("name").map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let rgba = if let Some(color_el) = child_by_tag(el, "color") {
        let c =
            parse_nums(color_el.attr("rgba"), 4, &format!("{label} material color rgba"), None)?;
        Some([c[0], c[1], c[2], c[3]])
    } else {
        None
    };
    let texture_filename = child_by_tag(el, "texture")
        .and_then(|t| t.attr("filename"))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Ok(UrdfMaterial { name, rgba, texture_filename })
}

fn parse_geometry(el: &XmlElement, label: &str) -> Result<UrdfGeometry, String> {
    if let Some(box_el) = child_by_tag(el, "box") {
        let s = parse_nums(box_el.attr("size"), 3, &format!("{label} box size"), None)?;
        if s.iter().any(|&v| v <= 0.0) {
            return Err(format!("{label}: box size must be positive"));
        }
        return Ok(UrdfGeometry::Box { size: [s[0], s[1], s[2]] });
    }
    if let Some(cyl) = child_by_tag(el, "cylinder") {
        let radius = parse_opt_num(cyl.attr("radius"), &format!("{label} cylinder radius"))?;
        let length = parse_opt_num(cyl.attr("length"), &format!("{label} cylinder length"))?;
        match (radius, length) {
            (Some(r), Some(l)) if r > 0.0 && l > 0.0 => {
                return Ok(UrdfGeometry::Cylinder { radius: r, length: l });
            }
            _ => return Err(format!("{label}: cylinder requires positive radius and length")),
        }
    }
    if let Some(sph) = child_by_tag(el, "sphere") {
        let radius = parse_opt_num(sph.attr("radius"), &format!("{label} sphere radius"))?;
        match radius {
            Some(r) if r > 0.0 => return Ok(UrdfGeometry::Sphere { radius: r }),
            _ => return Err(format!("{label}: sphere requires positive radius")),
        }
    }
    if let Some(mesh) = child_by_tag(el, "mesh") {
        let filename = mesh.attr("filename").map(str::trim).unwrap_or("");
        if filename.is_empty() {
            return Err(format!("{label}: <mesh> missing filename attribute"));
        }
        let sc = parse_nums(
            mesh.attr("scale"),
            3,
            &format!("{label} mesh scale"),
            Some(&[1.0, 1.0, 1.0]),
        )?;
        if sc.iter().any(|v| v.abs() < 1e-12) {
            return Err(format!("{label}: mesh scale cannot contain zero"));
        }
        return Ok(UrdfGeometry::Mesh {
            filename: filename.to_string(),
            scale: [sc[0], sc[1], sc[2]],
        });
    }
    Err(format!("{label}: unsupported or empty <geometry> element"))
}

fn detect_xacro(root: &XmlElement) -> Option<String> {
    let mut stack = vec![root];
    while let Some(cur) = stack.pop() {
        if cur.tag.starts_with("xacro:") {
            return Some(format!(
                "found unexpanded Xacro tag <{}> at line {}. Expand it first with: xacro input.urdf.xacro > output.urdf",
                cur.tag, cur.line
            ));
        }
        for val in cur.attrs.values() {
            if val.contains("${") || val.contains("$(find ") || val.contains("$(arg ") {
                return Some(format!(
                    "found unexpanded Xacro expression \"{val}\" at line {}. Expand it first with: xacro input.urdf.xacro > output.urdf",
                    cur.line
                ));
            }
        }
        if cur.text.contains("${") || cur.text.contains("$(find ") || cur.text.contains("$(arg ") {
            return Some(format!(
                "found unexpanded Xacro expression in <{}> text at line {}. Expand it first with: xacro input.urdf.xacro > output.urdf",
                cur.tag, cur.line
            ));
        }
        for c in &cur.children {
            stack.push(c);
        }
    }
    None
}

/// Parses and validates a URDF XML string, collecting all schema errors in one pass.
pub fn parse_urdf(xml_source: &str) -> Result<ParsedUrdf, String> {
    let root = parse_xml(xml_source)?;
    if root.tag != "robot" {
        return Err(format!("expected root <robot> element, got <{}>", root.tag));
    }
    if let Some(xacro_err) = detect_xacro(&root) {
        return Err(format!("URDF error: {xacro_err}"));
    }

    let robot_name =
        root.attr("name").map(str::trim).filter(|s| !s.is_empty()).unwrap_or("robot").to_string();
    let mut errors: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    // 1. Robot-level <material> catalog (direct children of <robot>, concrete definitions only).
    let mut materials: BTreeMap<String, UrdfMaterial> = BTreeMap::new();
    for mat_el in children_by_tag(&root, "material") {
        match parse_material(mat_el, &format!("robot material (line {})", mat_el.line)) {
            Ok(m) => {
                if let Some(ref name) = m.name {
                    if m.rgba.is_some() || m.texture_filename.is_some() {
                        materials.insert(name.clone(), m);
                    }
                }
            }
            Err(e) => errors.push(e),
        }
    }

    // 2. Direct child <link> elements.
    let mut link_order: Vec<String> = Vec::new();
    let mut links: HashMap<String, UrdfLink> = HashMap::new();
    for link_el in children_by_tag(&root, "link") {
        if links.len() >= MAX_URDF_LINKS {
            return Err(format!("URDF exceeds maximum link count ({MAX_URDF_LINKS})"));
        }
        let name = link_el.attr("name").map(str::trim).unwrap_or("");
        if name.is_empty() {
            errors.push(format!("line {}: <link> missing name attribute", link_el.line));
            continue;
        }
        if links.contains_key(name) {
            errors.push(format!("line {}: duplicate link \"{name}\"", link_el.line));
            continue;
        }

        let mut visuals = Vec::new();
        for v_el in children_by_tag(link_el, "visual") {
            let Some(geom_el) = child_by_tag(v_el, "geometry") else {
                errors.push(format!(
                    "link \"{name}\" (line {}): <visual> missing <geometry>",
                    v_el.line
                ));
                continue;
            };
            let origin = match parse_origin(
                child_by_tag(v_el, "origin"),
                &format!("link \"{name}\" visual"),
            ) {
                Ok(o) => o,
                Err(e) => {
                    errors.push(e);
                    continue;
                }
            };
            let geometry = match parse_geometry(geom_el, &format!("link \"{name}\" visual")) {
                Ok(g) => g,
                Err(e) => {
                    errors.push(e);
                    continue;
                }
            };
            let material = if let Some(mat_el) = child_by_tag(v_el, "material") {
                match parse_material(mat_el, &format!("link \"{name}\" visual")) {
                    Ok(m) => {
                        if let Some(ref mname) = m.name {
                            if (m.rgba.is_some() || m.texture_filename.is_some())
                                && !materials.contains_key(mname)
                            {
                                materials.insert(mname.clone(), m.clone());
                            }
                        }
                        Some(m)
                    }
                    Err(e) => {
                        errors.push(e);
                        continue;
                    }
                }
            } else {
                None
            };
            let vname =
                v_el.attr("name").map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
            visuals.push(UrdfVisualOrCollision { name: vname, origin, geometry, material });
        }

        let mut collisions = Vec::new();
        for c_el in children_by_tag(link_el, "collision") {
            let Some(geom_el) = child_by_tag(c_el, "geometry") else { continue };
            let origin = match parse_origin(
                child_by_tag(c_el, "origin"),
                &format!("link \"{name}\" collision"),
            ) {
                Ok(o) => o,
                Err(e) => {
                    errors.push(e);
                    continue;
                }
            };
            let geometry = match parse_geometry(geom_el, &format!("link \"{name}\" collision")) {
                Ok(g) => g,
                Err(e) => {
                    errors.push(e);
                    continue;
                }
            };
            let cname =
                c_el.attr("name").map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
            collisions.push(UrdfVisualOrCollision {
                name: cname,
                origin,
                geometry,
                material: None,
            });
        }

        link_order.push(name.to_string());
        links.insert(name.to_string(), UrdfLink { name: name.to_string(), visuals, collisions });
    }

    // Second pass: resolve name-only visual material references (supports forward inline definitions).
    for link in links.values_mut() {
        for vis in &mut link.visuals {
            if let Some(ref m) = vis.material {
                if m.rgba.is_none() && m.texture_filename.is_none() {
                    if let Some(ref mname) = m.name {
                        if let Some(resolved) = materials.get(mname) {
                            vis.material = Some(resolved.clone());
                        }
                    }
                }
            }
        }
    }

    if links.is_empty() {
        errors.push("URDF contains no <link> elements".to_string());
    }

    // 3. Direct child <joint> elements (ignores <transmission><joint> / <ros2_control><joint>).
    let mut joints: Vec<UrdfJoint> = Vec::new();
    let mut seen_joint_names: HashSet<String> = HashSet::new();
    let mut parent_joint_by_child: HashMap<String, String> = HashMap::new();
    let mut children_by_link: HashMap<String, Vec<usize>> = HashMap::new();

    for j_el in children_by_tag(&root, "joint") {
        if joints.len() >= MAX_URDF_JOINTS {
            return Err(format!("URDF exceeds maximum joint count ({MAX_URDF_JOINTS})"));
        }
        let name = j_el.attr("name").map(str::trim).unwrap_or("");
        if name.is_empty() {
            errors.push(format!("line {}: <joint> missing name attribute", j_el.line));
            continue;
        }
        if !seen_joint_names.insert(name.to_string()) {
            errors.push(format!("line {}: duplicate joint \"{name}\"", j_el.line));
            continue;
        }

        let raw_type = j_el.attr("type").map(str::trim).unwrap_or("");
        if raw_type.is_empty() {
            errors.push(format!("joint \"{name}\" (line {}): missing type attribute", j_el.line));
            continue;
        }
        let kind = match raw_type {
            "fixed" => UrdfJointKind::Fixed,
            "revolute" => UrdfJointKind::Revolute,
            "continuous" => UrdfJointKind::Continuous,
            "prismatic" => UrdfJointKind::Prismatic,
            other => {
                errors.push(format!(
                    "joint \"{name}\" (line {}): unsupported joint type \"{other}\" (supported: fixed, revolute, continuous, prismatic)",
                    j_el.line
                ));
                continue;
            }
        };

        let parent =
            child_by_tag(j_el, "parent").and_then(|e| e.attr("link")).map(str::trim).unwrap_or("");
        let child =
            child_by_tag(j_el, "child").and_then(|e| e.attr("link")).map(str::trim).unwrap_or("");
        if parent.is_empty() || child.is_empty() {
            errors.push(format!(
                "joint \"{name}\" (line {}): missing <parent link=.../> or <child link=.../>",
                j_el.line
            ));
            continue;
        }
        if !links.contains_key(parent) {
            errors.push(format!("joint \"{name}\": parent link \"{parent}\" is not defined"));
        }
        if !links.contains_key(child) {
            errors.push(format!("joint \"{name}\": child link \"{child}\" is not defined"));
        }
        if parent == child {
            errors.push(format!("joint \"{name}\": parent and child cannot both be \"{parent}\""));
        }

        let origin = match parse_origin(child_by_tag(j_el, "origin"), &format!("joint \"{name}\""))
        {
            Ok(o) => o,
            Err(e) => {
                errors.push(e);
                UrdfOrigin::default()
            }
        };

        // Per URDF spec, default joint axis is [1, 0, 0]; fixed joints ignore <axis>.
        let mut axis = [1.0, 0.0, 0.0];
        if kind != UrdfJointKind::Fixed {
            if let Some(axis_el) = child_by_tag(j_el, "axis") {
                match parse_nums(axis_el.attr("xyz"), 3, &format!("joint \"{name}\" axis"), None) {
                    Ok(raw) => {
                        let alen = hypot3(raw[0], raw[1], raw[2]);
                        if !alen.is_finite() || alen < 1e-6 {
                            errors.push(format!("joint \"{name}\": axis has zero length"));
                        } else {
                            axis = [raw[0] / alen, raw[1] / alen, raw[2] / alen];
                        }
                    }
                    Err(e) => errors.push(e),
                }
            }
        }

        let mut lower = None;
        let mut upper = None;
        let limit_el = child_by_tag(j_el, "limit");
        if matches!(kind, UrdfJointKind::Revolute | UrdfJointKind::Prismatic) {
            if let Some(le) = limit_el {
                match (
                    parse_opt_num(le.attr("lower"), &format!("joint \"{name}\" limit.lower")),
                    parse_opt_num(le.attr("upper"), &format!("joint \"{name}\" limit.upper")),
                ) {
                    (Ok(lo), Ok(hi)) => {
                        let l = lo.unwrap_or(0.0);
                        let u = hi.unwrap_or(0.0);
                        if l > u {
                            errors.push(format!(
                                "joint \"{name}\": lower limit ({l}) exceeds upper limit ({u})"
                            ));
                        }
                        lower = Some(l);
                        upper = Some(u);
                    }
                    (Err(e), _) | (_, Err(e)) => errors.push(e),
                }
            } else {
                errors.push(format!(
                    "joint \"{name}\" ({}): missing <limit lower=\"...\" upper=\"...\"/>",
                    kind.as_str()
                ));
            }
        } else if kind == UrdfJointKind::Continuous {
            if let Some(le) = limit_el {
                if le.attr("lower").is_some() || le.attr("upper").is_some() {
                    warnings.push(format!(
                        "joint \"{name}\" (continuous): ignoring lower/upper limits on continuous joint"
                    ));
                }
            }
        }

        let mut mimic = None;
        if let Some(m_el) = child_by_tag(j_el, "mimic") {
            if kind == UrdfJointKind::Fixed {
                errors.push(format!("joint \"{name}\": fixed joint cannot declare <mimic>"));
            } else {
                let target = m_el.attr("joint").map(str::trim).unwrap_or("");
                if target.is_empty() {
                    errors.push(format!("joint \"{name}\": <mimic> missing joint attribute"));
                } else {
                    match (
                        parse_opt_num(
                            m_el.attr("multiplier"),
                            &format!("joint \"{name}\" mimic.multiplier"),
                        ),
                        parse_opt_num(
                            m_el.attr("offset"),
                            &format!("joint \"{name}\" mimic.offset"),
                        ),
                    ) {
                        (Ok(mult), Ok(off)) => {
                            mimic = Some(UrdfMimic {
                                joint: target.to_string(),
                                multiplier: mult.unwrap_or(1.0),
                                offset: off.unwrap_or(0.0),
                            });
                        }
                        (Err(e), _) | (_, Err(e)) => errors.push(e),
                    }
                }
            }
        }

        if let Some(prev) = parent_joint_by_child.get(child) {
            errors.push(format!(
                "link \"{child}\" has multiple parent joints (\"{prev}\" and \"{name}\") — closed kinematic loops are not supported"
            ));
        } else {
            parent_joint_by_child.insert(child.to_string(), name.to_string());
        }
        let j_idx = joints.len();
        children_by_link.entry(parent.to_string()).or_default().push(j_idx);
        joints.push(UrdfJoint {
            name: name.to_string(),
            kind,
            parent: parent.to_string(),
            child: child.to_string(),
            origin,
            axis,
            lower,
            upper,
            mimic,
        });
    }

    // 4. Validate single root link, connectivity, and acyclicity.
    let roots: Vec<String> = link_order
        .iter()
        .filter(|name| !parent_joint_by_child.contains_key(*name))
        .cloned()
        .collect();
    if roots.is_empty() && !links.is_empty() {
        errors.push("cycle detected in URDF kinematic tree (no root link found)".to_string());
    } else if roots.len() > 1 {
        errors.push(format!("URDF has multiple disconnected root links: {}", roots.join(", ")));
    }

    if roots.len() == 1 {
        let mut visited: HashSet<String> = HashSet::new();
        let mut stack: Vec<(String, usize)> = vec![(roots[0].clone(), 0)];
        while let Some((cur, depth)) = stack.pop() {
            if depth > MAX_KINEMATIC_DEPTH {
                errors.push(format!(
                    "URDF kinematic tree exceeds maximum depth ({MAX_KINEMATIC_DEPTH}) at link \"{cur}\""
                ));
                break;
            }
            if !visited.insert(cur.clone()) {
                errors.push(format!(
                    "cycle detected in URDF kinematic tree involving link \"{cur}\""
                ));
                break;
            }
            if let Some(child_idxs) = children_by_link.get(&cur) {
                for &ji in child_idxs {
                    stack.push((joints[ji].child.clone(), depth + 1));
                }
            }
        }
        if visited.len() != links.len() {
            let unreachable: Vec<&str> =
                link_order.iter().filter(|l| !visited.contains(*l)).map(String::as_str).collect();
            errors.push(format!(
                "URDF contains unreachable/cyclic links: {}",
                unreachable.join(", ")
            ));
        }
    }

    // 5. Validate mimic references & acyclicity.
    let joint_by_name: HashMap<&str, usize> =
        joints.iter().enumerate().map(|(i, j)| (j.name.as_str(), i)).collect();
    for j in &joints {
        let Some(ref m) = j.mimic else { continue };
        match joint_by_name.get(m.joint.as_str()) {
            Some(&ti) if joints[ti].kind != UrdfJointKind::Fixed => {
                if joints[ti].name == j.name {
                    errors.push(format!("joint \"{}\" cannot mimic itself", j.name));
                }
            }
            _ => {
                errors.push(format!(
                    "joint \"{}\" mimics unknown or fixed joint \"{}\"",
                    j.name, m.joint
                ));
            }
        }
    }
    let mut m_state = vec![0u8; joints.len()]; // 0=unvisited, 1=visiting, 2=done
    for i in 0..joints.len() {
        if joints[i].mimic.is_none() || m_state[i] != 0 {
            continue;
        }
        let mut cur = Some(i);
        let mut path_idxs: Vec<usize> = Vec::new();
        while let Some(idx) = cur {
            if m_state[idx] == 1 {
                errors
                    .push(format!("mimic cycle detected involving joint \"{}\"", joints[idx].name));
                break;
            }
            if m_state[idx] == 2 {
                break;
            }
            m_state[idx] = 1;
            path_idxs.push(idx);
            cur = joints[idx]
                .mimic
                .as_ref()
                .and_then(|m| joint_by_name.get(m.joint.as_str()).copied());
        }
        for idx in path_idxs {
            m_state[idx] = 2;
        }
    }

    if !errors.is_empty() {
        let plural = if errors.len() == 1 { "" } else { "s" };
        return Err(format!(
            "URDF validation failed ({} error{plural}):\n- {}",
            errors.len(),
            errors.join("\n- ")
        ));
    }

    Ok(ParsedUrdf {
        robot_name,
        root_link: roots[0].clone(),
        link_order,
        links,
        joints,
        materials,
        children_by_link,
        warnings,
    })
}
