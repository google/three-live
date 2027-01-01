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

//! Gemini Robotics SDK (`safari_sdk`) helpers: sharded episode directory discovery,
//! `--joint-map` / `--joint-map-file` parsing, and proprioceptive feature selection.

use crate::mcap::reader::check_not_sqlite_bag;
use crate::urdf::package_resolver::read_bounded_string;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_JOINT_MAP_FILE_BYTES: u64 = 1024 * 1024;
const MAX_SHARDS_PER_EPISODE: usize = 4096;
const MAX_EPISODES_PER_DIR: usize = 4096;
const MAX_DIR_ENTRIES: usize = 65_536;

/// Maps an element `index` of a positional proprioceptive/joint vector to a named robot joint
/// with optional linear calibration `value = raw[index] * scale + offset`.
#[derive(Debug, Clone, PartialEq)]
pub struct JointMapEntry {
    pub joint_id: String,
    pub index: usize,
    pub scale: f64,
    pub offset: f64,
}

/// Parses a single CLI `--joint-map` spec:
/// `<index>=<joint_id>[:<scale>[:<offset>]]` or `<joint_id>=<index>[:<scale>[:<offset>]]`.
///
/// Parses trailing numeric `:scale[:offset]` from the right so joint IDs containing `:`
/// (when not followed by numeric calibration values) remain supported.
pub fn parse_joint_map_spec(raw: &str) -> Result<JointMapEntry, String> {
    let trimmed = raw.trim();
    let Some(eq) = trimmed.find('=') else {
        return Err(format!(
            "--joint-map expects <index>=<joint_id>[:<scale>[:<offset>]], got \"{raw}\""
        ));
    };
    let lhs = trimmed[..eq].trim();
    let rhs = trimmed[eq + 1..].trim();
    if lhs.is_empty() || rhs.is_empty() {
        return Err(format!(
            "--joint-map expects <index>=<joint_id>[:<scale>[:<offset>]], got \"{raw}\""
        ));
    }

    let parse_finite_f64 = |tok: &str| -> Result<f64, String> {
        let v: f64 = tok.trim().parse().map_err(|_| format!("invalid number \"{tok}\""))?;
        if !v.is_finite() {
            return Err(format!("non-finite number \"{tok}\""));
        }
        Ok(v)
    };

    // Split optional trailing `:scale` or `:scale:offset` when rhs contains `:`.
    // Reject explicit non-finite literals like `:NaN` / `:inf` immediately.
    let (rhs_head, scale, offset) = if let Some(last_colon) = rhs.rfind(':') {
        let tail = rhs[last_colon + 1..].trim();
        let tail_lower = tail.to_ascii_lowercase();
        if tail_lower == "nan"
            || tail_lower == "inf"
            || tail_lower == "-inf"
            || tail_lower == "infinity"
        {
            return Err(format!("non-finite scale/offset in --joint-map \"{raw}\""));
        }
        if let Ok(last_num) = parse_finite_f64(tail) {
            let before_last = &rhs[..last_colon];
            if let Some(prev_colon) = before_last.rfind(':') {
                let mid = before_last[prev_colon + 1..].trim();
                let mid_lower = mid.to_ascii_lowercase();
                if mid_lower == "nan"
                    || mid_lower == "inf"
                    || mid_lower == "-inf"
                    || mid_lower == "infinity"
                {
                    return Err(format!("non-finite scale in --joint-map \"{raw}\""));
                }
                if let Ok(mid_num) = parse_finite_f64(mid) {
                    (before_last[..prev_colon].trim(), mid_num, last_num)
                } else {
                    (before_last.trim(), last_num, 0.0)
                }
            } else {
                (before_last.trim(), last_num, 0.0)
            }
        } else {
            (rhs, 1.0, 0.0)
        }
    } else {
        (rhs, 1.0, 0.0)
    };

    if rhs_head.is_empty() {
        return Err(format!("missing target in --joint-map \"{raw}\""));
    }
    if let Ok(index) = lhs.parse::<usize>() {
        Ok(JointMapEntry { joint_id: rhs_head.to_string(), index, scale, offset })
    } else if let Ok(index) = rhs_head.parse::<usize>() {
        Ok(JointMapEntry { joint_id: lhs.to_string(), index, scale, offset })
    } else {
        Err(format!(
            "--joint-map requires a non-negative integer index on either side of '=', got \"{raw}\""
        ))
    }
}

/// Parses a JSON `--joint-map-file` supporting either:
/// - Object: `{ "shoulder_pan": 0, "elbow": { "index": 2, "scale": -1.0, "offset": 0.1 } }`
/// - Array: `[ { "joint": "shoulder_pan", "index": 0, "scale": 1.0, "offset": 0.0 }, ... ]`
pub fn parse_joint_map_file(path: &Path) -> Result<Vec<JointMapEntry>, String> {
    let text = read_bounded_string(path, MAX_JOINT_MAP_FILE_BYTES, "joint map file")?;
    let val: Value = serde_json::from_str(&text)
        .map_err(|e| format!("failed to parse --joint-map-file \"{}\": {e}", path.display()))?;
    parse_joint_map_json(&val)
}

pub fn parse_joint_map_json(val: &Value) -> Result<Vec<JointMapEntry>, String> {
    let mut out = Vec::new();
    let parse_obj =
        |jid: &str, obj: &serde_json::Map<String, Value>| -> Result<JointMapEntry, String> {
            let jid = jid.trim();
            if jid.is_empty() {
                return Err("joint map entry has empty joint name".to_string());
            }
            let index_u64 = obj.get("index").and_then(Value::as_u64).ok_or_else(|| {
                format!("joint map entry \"{jid}\" missing non-negative integer `index`")
            })?;
            let index = usize::try_from(index_u64)
                .map_err(|_| format!("joint map entry \"{jid}\" index overflow"))?;
            let scale = match obj.get("scale") {
                None | Some(Value::Null) => 1.0,
                Some(v) => v
                    .as_f64()
                    .filter(|x| x.is_finite())
                    .ok_or_else(|| format!("joint map entry \"{jid}\" scale must be finite"))?,
            };
            let offset = match obj.get("offset") {
                None | Some(Value::Null) => 0.0,
                Some(v) => v
                    .as_f64()
                    .filter(|x| x.is_finite())
                    .ok_or_else(|| format!("joint map entry \"{jid}\" offset must be finite"))?,
            };
            Ok(JointMapEntry { joint_id: jid.to_string(), index, scale, offset })
        };

    match val {
        Value::Object(map) => {
            for (k, v) in map {
                match v {
                    Value::Number(n) => {
                        let idx_u64 = n.as_u64().ok_or_else(|| {
                            format!("joint map \"{k}\" expects a non-negative integer index")
                        })?;
                        let index = usize::try_from(idx_u64)
                            .map_err(|_| format!("joint map \"{k}\" index overflow"))?;
                        out.push(JointMapEntry {
                            joint_id: k.trim().to_string(),
                            index,
                            scale: 1.0,
                            offset: 0.0,
                        });
                    }
                    Value::Object(inner) => out.push(parse_obj(k, inner)?),
                    _ => {
                        return Err(format!(
                            "joint map \"{k}\" must be an integer index or {{index, scale, offset}} object"
                        ));
                    }
                }
            }
        }
        Value::Array(arr) => {
            for (i, item) in arr.iter().enumerate() {
                let obj = item
                    .as_object()
                    .ok_or_else(|| format!("joint map array[{i}] must be an object"))?;
                let jid = obj
                    .get("joint")
                    .or_else(|| obj.get("jointId"))
                    .or_else(|| obj.get("joint_id"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("joint map array[{i}] missing string `joint` field"))?;
                out.push(parse_obj(jid, obj)?);
            }
        }
        _ => return Err("joint map JSON must be an object or array".to_string()),
    }

    validate_unique_joint_map(&out)?;
    Ok(out)
}

pub fn validate_unique_joint_map(entries: &[JointMapEntry]) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    for e in entries {
        let norm = e.joint_id.trim();
        if norm.is_empty() {
            return Err("joint map entry has empty joint ID".to_string());
        }
        if !e.scale.is_finite() || !e.offset.is_finite() {
            return Err(format!("joint map entry \"{norm}\" has non-finite scale/offset"));
        }
        if !seen.insert(norm.to_string()) {
            return Err(format!("duplicate joint ID \"{norm}\" in joint map"));
        }
    }
    Ok(())
}

/// Splits `<prefix>_shard<N>`, `<prefix>_shard_<N>`, `<prefix>-shard<N>`, or `<prefix>-shard-<N>`
/// into `(prefix, N)` (matching both Python `safari_sdk` `-shard<N>` and C++ `_shard<N>` naming).
fn parse_shard_stem(stem: &str) -> Option<(String, u32)> {
    let lower = stem.to_ascii_lowercase();
    let idx = match (lower.rfind("_shard"), lower.rfind("-shard")) {
        (Some(a), Some(b)) => a.max(b),
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => return None,
    };
    let prefix = &stem[..idx];
    if prefix.is_empty() {
        return None;
    }
    let rest = &stem[idx + 6..]; // len("_shard") == len("-shard") == 6
    let digits = rest.strip_prefix('_').or_else(|| rest.strip_prefix('-')).unwrap_or(rest);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let num: u32 = digits.parse().ok()?;
    Some((prefix.to_string(), num))
}

/// Lists all MCAP episodes in `dir`, grouping `_shard<N>` / `-shard<N>` files in ascending shard order.
/// Ignores symlinks that escape `dir` and caps directory entries / episodes to prevent DoS.
pub fn list_mcap_episodes_in_dir(dir: &Path) -> Result<BTreeMap<String, Vec<PathBuf>>, String> {
    check_not_sqlite_bag(dir)?;
    let canon_dir = fs::canonicalize(dir).ok();
    let mut sharded_groups: BTreeMap<String, Vec<(u32, String, PathBuf)>> = BTreeMap::new();
    let mut single_files: BTreeMap<String, PathBuf> = BTreeMap::new();
    let rd = fs::read_dir(dir)
        .map_err(|e| format!("failed to read directory \"{}\": {e}", dir.display()))?;
    let mut dir_entries = 0usize;
    for entry in rd {
        dir_entries += 1;
        if dir_entries > MAX_DIR_ENTRIES {
            return Err(format!(
                "directory \"{}\" exceeds maximum entry scan limit ({MAX_DIR_ENTRIES})",
                dir.display()
            ));
        }
        let ent = entry.map_err(|e| format!("error reading directory entry: {e}"))?;
        let p = ent.path();
        // Filter extension BEFORE calling metadata/stat to avoid unnecessary syscalls.
        let Some(ext) = p.extension().and_then(|s| s.to_str()) else { continue };
        if !ext.eq_ignore_ascii_case("mcap") {
            continue;
        }
        let Ok(lmeta) = fs::symlink_metadata(&p) else { continue };
        if lmeta.file_type().is_symlink() {
            // Only follow symlinks that stay inside `dir` and resolve to regular files.
            let (Some(ref root), Ok(target)) = (&canon_dir, fs::canonicalize(&p)) else {
                continue;
            };
            if !target.starts_with(root) || !fs::metadata(&target).is_ok_and(|m| m.is_file()) {
                continue;
            }
        } else if !lmeta.is_file() {
            continue;
        }

        let Some(fname) = p.file_name().and_then(|s| s.to_str()) else { continue };
        let stem = &fname[..fname.len() - ext.len() - 1];
        if let Some((ep_id, shard_num)) = parse_shard_stem(stem) {
            if !sharded_groups.contains_key(&ep_id)
                && sharded_groups.len() + single_files.len() >= MAX_EPISODES_PER_DIR
            {
                return Err(format!(
                    "directory \"{}\" exceeds maximum episode count ({MAX_EPISODES_PER_DIR})",
                    dir.display()
                ));
            }
            let slot = sharded_groups.entry(ep_id).or_default();
            if slot.len() >= MAX_SHARDS_PER_EPISODE {
                return Err(format!(
                    "episode exceeds maximum shard count ({MAX_SHARDS_PER_EPISODE})"
                ));
            }
            slot.push((shard_num, fname.to_string(), p));
        } else {
            if !single_files.contains_key(stem)
                && sharded_groups.len() + single_files.len() >= MAX_EPISODES_PER_DIR
            {
                return Err(format!(
                    "directory \"{}\" exceeds maximum episode count ({MAX_EPISODES_PER_DIR})",
                    dir.display()
                ));
            }
            single_files.insert(stem.to_string(), p);
        }
    }

    if sharded_groups.is_empty() && single_files.is_empty() {
        return Err(format!("no .mcap files found in directory \"{}\"", dir.display()));
    }

    let mut out = BTreeMap::new();
    for (ep, mut shards) in sharded_groups {
        shards.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        out.insert(ep, shards.into_iter().map(|(_, _, p)| p).collect());
    }
    for (stem, p) in single_files {
        // Avoid silently merging `episode_abc.mcap` into `episode_abc_shard*.mcap`.
        let key = if out.contains_key(&stem) {
            p.file_name().and_then(|s| s.to_str()).unwrap_or(&stem).to_string()
        } else {
            stem
        };
        out.insert(key, vec![p]);
    }
    Ok(out)
}

/// Resolves a single `.mcap` file OR a sharded Gemini Robotics SDK episode directory
/// (`episode_<uuid>_shard<N>.mcap` or `episode-<uuid>-shard<N>.mcap`) into ordered `.mcap` paths.
pub fn resolve_mcap_input_shards(
    input: &Path,
    episode_filter: Option<&str>,
) -> Result<Vec<PathBuf>, String> {
    check_not_sqlite_bag(input)?;
    let meta = fs::metadata(input)
        .map_err(|e| format!("failed to stat input \"{}\": {e}", input.display()))?;
    if !meta.is_dir() {
        if episode_filter.is_some() {
            return Err(
                "--episode can only be used when the input path is a directory of MCAP episodes"
                    .to_string(),
            );
        }
        return Ok(vec![input.to_path_buf()]);
    }

    let mut groups = list_mcap_episodes_in_dir(input)?;

    let selected_key = if let Some(ep_raw) = episode_filter {
        let ep = ep_raw.trim();
        if ep.is_empty() {
            return Err("--episode must be non-empty".to_string());
        }
        if groups.contains_key(ep) {
            ep.to_string()
        } else {
            let matches: Vec<&String> = groups.keys().filter(|k| k.contains(ep)).collect();
            if matches.len() == 1 {
                matches[0].clone()
            } else {
                let avail: Vec<&str> = groups.keys().map(String::as_str).collect();
                return Err(format!(
                    "episode \"{ep}\" matched {} episodes; available episodes: {}",
                    matches.len(),
                    avail.join(", ")
                ));
            }
        }
    } else if groups.len() == 1 {
        groups.keys().next().expect("non-empty").clone()
    } else {
        let avail: Vec<&str> = groups.keys().map(String::as_str).collect();
        return Err(format!(
            "directory \"{}\" contains {} episodes; select one with --episode <id> (available: {})",
            input.display(),
            groups.len(),
            avail.join(", ")
        ));
    };

    Ok(groups.remove(&selected_key).expect("selected"))
}

/// Resolves candidate feature keys in a `tensorflow.Example` given an optional `--proprio-key`
/// and optional `/session` `proprioceptive_observation_keys`.
///
/// When multiple `session_proprio_keys` are configured, requires ALL keys to be present on a
/// frame (returning `None` on partial frames rather than silently shifting joint indices).
pub fn extract_proprio_vector(
    features: &BTreeMap<String, Vec<f64>>,
    explicit_key: Option<&str>,
    session_proprio_keys: &[String],
) -> Option<Vec<f64>> {
    let lookup_one = |key: &str| -> Option<&Vec<f64>> {
        let k = key.trim();
        if let Some(v) = features.get(k) {
            return Some(v);
        }
        if !k.contains('/') {
            if let Some(v) = features.get(&format!("observation/{k}")) {
                return Some(v);
            }
            if let Some(v) = features.get(&format!("action/{k}")) {
                return Some(v);
            }
        }
        None
    };

    if let Some(ek) = explicit_key {
        return lookup_one(ek).cloned();
    }

    if !session_proprio_keys.is_empty() {
        let mut combined = Vec::new();
        for sk in session_proprio_keys {
            let v = lookup_one(sk)?;
            combined.extend_from_slice(v);
        }
        if !combined.is_empty() {
            return Some(combined);
        }
    }

    for common in [
        "observation/joints_pos",
        "observation/joint_positions",
        "observation/qpos",
        "observation/state",
        "joints_pos",
        "joint_positions",
        "action",
        "action/joints_pos",
    ] {
        if let Some(v) = features.get(common) {
            return Some(v.clone());
        }
    }

    // Last resort: first non-scalar-metadata `observation/*` numeric feature.
    for (k, v) in features {
        if k.starts_with("observation/")
            && !matches!(
                k.as_str(),
                "observation/step_type" | "observation/reward" | "observation/discount"
            )
            && !v.is_empty()
        {
            return Some(v.clone());
        }
    }
    None
}
