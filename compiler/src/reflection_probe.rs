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

//! Cross-platform per-room reflection probe parser and deterministic resolver.
//!
//! Mirrors `three-live/src/reflection-probes.ts`, `ReflectionProbeController.kt`,
//! and `ReflectionProbeController.swift`.

use serde_json::Value;

pub const MAX_REFLECTION_PROBES: usize = 32;
pub const DEFAULT_REFLECTION_PROBE_RESOLUTION: u32 = 128;
pub const AUTO_REFLECTION_PROBE_RESOLUTION: u32 = 64;
pub const DEFAULT_REFLECTION_PROBE_RADIUS: f64 = 6.0;
pub const AUTO_REFLECTION_PROBE_RADIUS: f64 = 5.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReflectionProbeUpdate {
    Once,
    Mood,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ReflectionProbeBounds {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

#[derive(Debug, Clone, PartialEq)]
pub struct ReflectionProbe {
    pub id: String,
    pub position: [f64; 3],
    pub bounds: Option<ReflectionProbeBounds>,
    pub radius: Option<f64>,
    pub resolution: u32,
    pub update: ReflectionProbeUpdate,
    pub priority: f64,
}

fn read_vec3(v: Option<&Value>) -> Option<[f64; 3]> {
    let arr = v?.as_array()?;
    if arr.len() < 3 {
        return None;
    }
    let x = arr[0].as_f64()?;
    let y = arr[1].as_f64()?;
    let z = arr[2].as_f64()?;
    if !x.is_finite() || !y.is_finite() || !z.is_finite() {
        return None;
    }
    Some([x, y, z])
}

/// Clamps a requested cubemap size into `{32, 64, 128, 256}` deterministically.
pub fn clamp_reflection_probe_resolution(raw: Option<f64>, fallback: u32) -> u32 {
    let n = match raw {
        Some(v) if v.is_finite() => v,
        _ => fallback as f64,
    };
    if n < 48.0 {
        32
    } else if n < 96.0 {
        64
    } else if n < 192.0 {
        128
    } else {
        256
    }
}

fn parse_bounds(v: Option<&Value>) -> Option<ReflectionProbeBounds> {
    let obj = v?.as_object()?;
    let a = read_vec3(obj.get("min"))?;
    let b = read_vec3(obj.get("max"))?;
    Some(ReflectionProbeBounds {
        min: [a[0].min(b[0]), a[1].min(b[1]), a[2].min(b[2])],
        max: [a[0].max(b[0]), a[1].max(b[1]), a[2].max(b[2])],
    })
}

/// Parses an explicit `reflectionProbes` JSON array (capped at 32 valid entries).
pub fn parse_reflection_probes(raw: &Value) -> Vec<ReflectionProbe> {
    let Some(arr) = raw.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        if out.len() >= MAX_REFLECTION_PROBES {
            break;
        }
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(position) = read_vec3(obj.get("position")) else {
            continue;
        };
        let bounds = parse_bounds(obj.get("bounds"));
        let radius = match obj.get("radius").and_then(Value::as_f64) {
            Some(r) if r.is_finite() && r > 0.0 => Some(r),
            _ if bounds.is_some() => None,
            _ => Some(DEFAULT_REFLECTION_PROBE_RADIUS),
        };
        let id = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("probe_{}", out.len()));
        let update = match obj.get("update").and_then(Value::as_str).map(str::trim) {
            Some(s) if s.eq_ignore_ascii_case("once") => ReflectionProbeUpdate::Once,
            _ => ReflectionProbeUpdate::Mood,
        };
        let priority = match obj.get("priority").and_then(Value::as_f64) {
            Some(p) if p.is_finite() => p,
            _ => 0.0,
        };
        let resolution = clamp_reflection_probe_resolution(
            obj.get("resolution").and_then(Value::as_f64),
            DEFAULT_REFLECTION_PROBE_RESOLUTION,
        );
        out.push(ReflectionProbe { id, position, bounds, radius, resolution, update, priority });
    }
    out
}

/// Parses `extras.xr.reflectionProbes` from the active glTF scene (falling back to
/// `asset.extras.xr.reflectionProbes`), supporting `"auto"` bookmark derivation.
pub fn parse_reflection_probes_from_gltf(gltf: &Value) -> Vec<ReflectionProbe> {
    let scenes = gltf.get("scenes").and_then(Value::as_array);
    let si = gltf
        .get("scene")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0 && v.fract() == 0.0)
        .map(|i| i as usize)
        .filter(|&i| scenes.is_some_and(|s| i < s.len()))
        .unwrap_or(0);
    let sx = scenes.and_then(|s| s.get(si)).and_then(|s| s.get("extras"));
    let ax = gltf.get("asset").and_then(|a| a.get("extras"));
    let raw = sx
        .and_then(|e| e.get("xr"))
        .and_then(|x| x.get("reflectionProbes"))
        .or_else(|| ax.and_then(|e| e.get("xr")).and_then(|x| x.get("reflectionProbes")));
    let Some(raw) = raw else {
        return Vec::new();
    };
    if raw.as_str().is_some_and(|s| s.trim().eq_ignore_ascii_case("auto")) {
        let mut out = Vec::new();
        let Some(arr) = sx
            .and_then(|e| e.get("threeLive"))
            .and_then(|tl| tl.get("bookmarks"))
            .and_then(Value::as_array)
        else {
            return out;
        };
        for bm in arr {
            if out.len() >= MAX_REFLECTION_PROBES {
                break;
            }
            let Some(obj) = bm.as_object() else {
                continue;
            };
            let Some(position) = read_vec3(obj.get("eye")) else {
                continue;
            };
            let id = obj
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("bookmark_{}", out.len()));
            out.push(ReflectionProbe {
                id,
                position,
                bounds: None,
                radius: Some(AUTO_REFLECTION_PROBE_RADIUS),
                resolution: AUTO_REFLECTION_PROBE_RESOLUTION,
                update: ReflectionProbeUpdate::Mood,
                priority: 0.0,
            });
        }
        return out;
    }
    parse_reflection_probes(raw)
}

/// Resolves the winning reflection probe index for `camera_pos`, or `None` outside all probes.
pub fn resolve_active_reflection_probe(
    probes: &[ReflectionProbe],
    camera_pos: [f64; 3],
) -> Option<usize> {
    if probes.is_empty()
        || !camera_pos[0].is_finite()
        || !camera_pos[1].is_finite()
        || !camera_pos[2].is_finite()
    {
        return None;
    }
    let mut best: Option<(usize, bool, f64, f64)> = None;
    for (i, p) in probes.iter().enumerate() {
        let dx = camera_pos[0] - p.position[0];
        let dy = camera_pos[1] - p.position[1];
        let dz = camera_pos[2] - p.position[2];
        let d2 = dx * dx + dy * dy + dz * dz;
        let bounded = if let Some(b) = p.bounds {
            if camera_pos[0] < b.min[0]
                || camera_pos[0] > b.max[0]
                || camera_pos[1] < b.min[1]
                || camera_pos[1] > b.max[1]
                || camera_pos[2] < b.min[2]
                || camera_pos[2] > b.max[2]
            {
                continue;
            }
            true
        } else if let Some(r) = p.radius.filter(|&r| r > 0.0) {
            if d2 > r * r {
                continue;
            }
            false
        } else {
            continue;
        };
        let better = match best {
            None => true,
            Some((_, bb, bp, bd2)) => {
                (bounded && !bb)
                    || (bounded == bb && (p.priority > bp || (p.priority == bp && d2 < bd2)))
            }
        };
        if better {
            best = Some((i, bounded, p.priority, d2));
        }
    }
    best.map(|(i, _, _, _)| i)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_bounds_radius_priority_and_resolution() {
        let gltf = json!({
            "scene": 0,
            "scenes": [{
                "extras": {
                    "xr": {
                        "reflectionProbes": [
                            {"id": "hall", "position": [0, 1.5, 0], "radius": 8.0, "resolution": 1000, "priority": 10},
                            {"id": "bath", "position": [1, 1.5, 1], "bounds": {"min": [2, 0, 2], "max": [0, 3, 0]}, "resolution": 50, "update": "once"},
                            {"id": "bad"}
                        ]
                    }
                }
            }]
        });
        let probes = parse_reflection_probes_from_gltf(&gltf);
        assert_eq!(probes.len(), 2);
        assert_eq!(probes[0].resolution, 256);
        assert_eq!(probes[0].update, ReflectionProbeUpdate::Mood);
        assert_eq!(probes[1].resolution, 64);
        assert_eq!(probes[1].update, ReflectionProbeUpdate::Once);
        assert_eq!(probes[1].bounds.unwrap().min, [0.0, 0.0, 0.0]);
        assert_eq!(probes[1].bounds.unwrap().max, [2.0, 3.0, 2.0]);
        // Bounded bath beats radial hall even though hall has higher priority.
        assert_eq!(resolve_active_reflection_probe(&probes, [1.5, 1.5, 1.5]), Some(1));
        assert_eq!(resolve_active_reflection_probe(&probes, [-2.0, 1.5, 0.0]), Some(0));
        assert_eq!(resolve_active_reflection_probe(&probes, [20.0, 1.5, 0.0]), None);
    }

    #[test]
    fn auto_mode_derives_from_bookmarks() {
        let gltf = json!({
            "asset": {
                "extras": {
                    "bookmarks": [{"name": "LegacyAsset", "eye": [9, 9, 9]}]
                }
            },
            "scenes": [{
                "extras": {
                    "xr": {
                        "reflectionProbes": "AUTO",
                        "bookmarks": [{"name": "LegacyXr", "eye": [8, 8, 8]}]
                    },
                    "bookmarks": [{"name": "LegacyScene", "eye": [7, 7, 7]}],
                    "threeLive": {
                        "bookmarks": [
                            {"name": "Kitchen", "eye": [2, 1.3, -1]},
                            {"name": "Living", "eye": [0, 1.65, 4]},
                            {"name": "IgnoredEyePos", "eyePosition": [1, 2, 3]},
                            {"name": "IgnoredPos", "position": [0, 0, 4]}
                        ]
                    }
                }
            }]
        });
        let probes = parse_reflection_probes_from_gltf(&gltf);
        assert_eq!(probes.len(), 2);
        assert_eq!(probes[0].id, "Kitchen");
        assert_eq!(probes[0].position, [2.0, 1.3, -1.0]);
        assert_eq!(probes[0].resolution, 64);
        assert_eq!(probes[1].id, "Living");
        assert_eq!(probes[1].position, [0.0, 1.65, 4.0]);
    }

    fn wrap_glb(doc: &Value) -> Vec<u8> {
        let mut json = serde_json::to_vec(doc).unwrap();
        while !json.len().is_multiple_of(4) {
            json.push(b' ');
        }
        let total = (12 + 8 + json.len()) as u32;
        let mut out = Vec::with_capacity(total as usize);
        out.extend_from_slice(&0x46546C67u32.to_le_bytes());
        out.extend_from_slice(&2u32.to_le_bytes());
        out.extend_from_slice(&total.to_le_bytes());
        out.extend_from_slice(&(json.len() as u32).to_le_bytes());
        out.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
        out.extend_from_slice(&json);
        out
    }

    #[test]
    fn glb_validate_and_html_export_handle_reflection_probes() {
        let valid = wrap_glb(&json!({
            "asset": {"version": "2.0"},
            "scenes": [{
                "extras": {
                    "xr": {
                        "reflectionProbes": [
                            {"id": "bath", "position": [1.0, 1.5, 1.0], "bounds": {"min": [0, 0, 0], "max": [2, 3, 2]}, "resolution": 128, "update": "mood"}
                        ]
                    }
                }
            }]
        }));
        let (_, diags) = crate::glb_validate::validate_glb_bytes(&valid);
        let rp_diags: Vec<_> =
            diags.iter().filter(|d| d.message.contains("reflectionProbes")).collect();
        assert!(
            rp_diags.is_empty(),
            "valid reflectionProbes should emit 0 diags, got {:?}",
            rp_diags
        );
        assert!(
            crate::html_export::inspect_glb_features(&valid).uses_lighting,
            "reflectionProbes should trigger uses_lighting"
        );

        let invalid = wrap_glb(&json!({
            "asset": {"version": "2.0"},
            "scenes": [{
                "extras": {
                    "xr": {
                        "reflectionProbes": [
                            {"id": "bad", "position": [1.0], "radius": -2.0, "resolution": 512, "update": "hourly"}
                        ]
                    }
                }
            }]
        }));
        let (_, bad_diags) = crate::glb_validate::validate_glb_bytes(&invalid);
        let bad_rp: Vec<_> =
            bad_diags.iter().filter(|d| d.message.contains("reflectionProbes")).collect();
        assert!(
            bad_rp.len() >= 4,
            "malformed probe should warn on position/radius/resolution/update, got {:?}",
            bad_rp
        );
    }
}
