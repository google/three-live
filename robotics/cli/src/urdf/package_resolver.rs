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

//! Safe `package://`, `file://`, and relative URI resolver for URDF/DAE mesh assets.

use crate::urdf::xml::{child_by_tag, parse_xml};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::{Component, Path, PathBuf};

const MAX_DISCOVERY_DEPTH: usize = 4;
const MAX_DISCOVERY_DIRS: usize = 512;
const MAX_PACKAGE_XML_BYTES: u64 = 1024 * 1024;

/// Reads a regular file up to `max_bytes` using a bounded `Take` reader (blocks FIFOs/devices/OOM).
pub fn read_bounded_file(path: &Path, max_bytes: u64, kind: &str) -> Result<Vec<u8>, String> {
    let pre_meta = fs::metadata(path)
        .map_err(|e| format!("failed to stat {kind} \"{}\": {e}", path.display()))?;
    if !pre_meta.is_file() {
        return Err(format!("{kind} path \"{}\" is not a regular file", path.display()));
    }
    let file = File::open(path)
        .map_err(|e| format!("failed to open {kind} \"{}\": {e}", path.display()))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("failed to stat {kind} \"{}\": {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{kind} path \"{}\" is not a regular file", path.display()));
    }
    if meta.len() > max_bytes {
        return Err(format!(
            "{kind} \"{}\" ({} bytes) exceeds size limit ({max_bytes} bytes)",
            path.display(),
            meta.len()
        ));
    }
    let mut buf = Vec::with_capacity((meta.len() as usize).min(1024 * 1024));
    file.take(max_bytes.saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|e| format!("failed to read {kind} \"{}\": {e}", path.display()))?;
    if buf.len() as u64 > max_bytes {
        return Err(format!(
            "{kind} \"{}\" exceeds size limit ({max_bytes} bytes)",
            path.display()
        ));
    }
    Ok(buf)
}

/// Reads a bounded UTF-8 regular file.
pub fn read_bounded_string(path: &Path, max_bytes: u64, kind: &str) -> Result<String, String> {
    let bytes = read_bounded_file(path, max_bytes, kind)?;
    String::from_utf8(bytes)
        .map_err(|e| format!("{kind} \"{}\" is not valid UTF-8: {e}", path.display()))
}

#[derive(Debug, Clone)]
pub struct PackageResolverOptions {
    /// Directory containing the URDF file (used for relative mesh paths).
    pub urdf_dir: PathBuf,
    /// Explicit `pkgName -> directory` overrides (`--package-map`).
    pub package_map: BTreeMap<String, PathBuf>,
    /// Directories searched for `<dir>/<pkg>` and `package.xml` manifests (`--package-root`).
    pub package_roots: Vec<PathBuf>,
    /// Whether to consult `ROS_PACKAGE_PATH` and `AMENT_PREFIX_PATH` (default `true`).
    pub use_env: bool,
    /// Allow paths outside the mapped root / URDF directory (default `false`).
    pub allow_outside_root: bool,
}

impl PackageResolverOptions {
    pub fn new(urdf_dir: impl Into<PathBuf>) -> Self {
        Self {
            urdf_dir: urdf_dir.into(),
            package_map: BTreeMap::new(),
            package_roots: Vec::new(),
            use_env: true,
            allow_outside_root: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ResolvedAsset {
    pub abs_path: PathBuf,
    pub root_dir: PathBuf,
}

/// Lexically resolves `path` to an absolute, normalized path (without touching symlinks).
pub fn normalize_lexical(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir().map(|cwd| cwd.join(path)).unwrap_or_else(|_| path.to_path_buf())
    };
    let mut out = PathBuf::new();
    for comp in abs.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                // Only pop Normal components, never RootDir or Prefix.
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                }
            }
            Component::Normal(s) => out.push(s),
        }
    }
    out
}

fn is_sub_path(parent_dir: &Path, target_path: &Path) -> bool {
    target_path.starts_with(parent_dir)
}

/// Verifies `candidate` stays inside `root` after resolving symlinks (fails closed on errors).
fn is_within_root(candidate: &Path, root: &Path) -> bool {
    let norm_root = normalize_lexical(root);
    let norm_cand = normalize_lexical(candidate);
    if !is_sub_path(&norm_root, &norm_cand) {
        return false;
    }

    let Ok(real_root) = fs::canonicalize(&norm_root) else {
        return false;
    };

    // Check whether the candidate (or symlink itself) exists; if so, require canonicalize to succeed.
    match fs::symlink_metadata(&norm_cand) {
        Ok(_) => match fs::canonicalize(&norm_cand) {
            Ok(real_cand) => is_sub_path(&real_root, &real_cand),
            Err(_) => false,
        },
        Err(e) if e.kind() == ErrorKind::NotFound => {
            // Candidate does not exist yet: verify its deepest existing ancestor stays within `real_root`.
            let mut cur = norm_cand.parent();
            while let Some(anc) = cur {
                match fs::canonicalize(anc) {
                    Ok(real_anc) => return is_sub_path(&real_root, &real_anc),
                    Err(err) if err.kind() == ErrorKind::NotFound => {
                        cur = anc.parent();
                    }
                    Err(_) => return false,
                }
            }
            false
        }
        Err(_) => false, // Fail closed on EACCES / ELOOP / ENOTDIR / IO errors.
    }
}

fn is_regular_file(abs_path: &Path) -> bool {
    fs::metadata(abs_path).map(|m| m.is_file()).unwrap_or(false)
}

fn is_filesystem_root(dir: &Path) -> bool {
    dir.parent().is_none()
}

/// Returns true if `dir` is `/` or an immediate child of `/` (e.g. `/tmp`, `/etc`, `/home`).
fn is_shallow_system_dir(dir: &Path) -> bool {
    match dir.parent() {
        None => true,
        Some(p) => p.parent().is_none(),
    }
}

pub fn percent_decode(raw: &str) -> String {
    if !raw.contains('%') {
        return raw.to_string();
    }
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_string())
}

#[inline]
fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn parse_file_uri(raw: &str) -> Result<PathBuf, String> {
    let rest =
        raw.strip_prefix("file://").ok_or_else(|| format!("invalid file:// URI \"{raw}\""))?;
    let slash_idx =
        rest.find('/').ok_or_else(|| format!("invalid file:// URI \"{raw}\": missing path"))?;
    let host = &rest[..slash_idx];
    if !host.is_empty() && !host.eq_ignore_ascii_case("localhost") {
        return Err(format!(
            "invalid file:// URI \"{raw}\": remote file:// host \"{host}\" is not supported"
        ));
    }
    let raw_path = &rest[slash_idx..];
    let trimmed = raw_path
        .split_once('#')
        .map(|(p, _)| p)
        .unwrap_or(raw_path)
        .split_once('?')
        .map(|(p, _)| p)
        .unwrap_or(raw_path);
    let decoded = percent_decode(trimmed);
    if decoded.contains('\0') {
        return Err(format!("invalid file:// URI \"{raw}\": contains NUL byte"));
    }
    #[cfg(windows)]
    {
        // Strip leading slash before Windows drive letter (e.g. "/C:/foo" -> "C:/foo").
        let bytes = decoded.as_bytes();
        if bytes.len() >= 3
            && bytes[0] == b'/'
            && bytes[1].is_ascii_alphabetic()
            && bytes[2] == b':'
        {
            return Ok(PathBuf::from(&decoded[1..]));
        }
    }
    Ok(PathBuf::from(decoded))
}

/// Checks a single directory for `package.xml` without recursing into children.
fn check_single_package_dir(dir: &Path, out: &mut BTreeMap<String, PathBuf>) {
    if is_shallow_system_dir(dir) {
        return;
    }
    let pkg_xml = dir.join("package.xml");
    let Ok(lmeta) = fs::symlink_metadata(&pkg_xml) else {
        return;
    };
    if lmeta.file_type().is_symlink() || !lmeta.is_file() {
        return;
    }
    if let Ok(content) = read_bounded_string(&pkg_xml, MAX_PACKAGE_XML_BYTES, "package.xml") {
        if let Ok(xml) = parse_xml(&content) {
            if let Some(name_el) = child_by_tag(&xml, "name") {
                let pkg_name = name_el.text.trim();
                if !pkg_name.is_empty() && !out.contains_key(pkg_name) {
                    out.insert(pkg_name.to_string(), dir.to_path_buf());
                }
            }
        }
    }
    if let Some(base) = dir.file_name().and_then(|s| s.to_str()) {
        if !base.is_empty() && !out.contains_key(base) {
            out.insert(base.to_string(), dir.to_path_buf());
        }
    }
}

/// Discovers ROS packages via `package.xml` under `root_dir` up to bounded depth and count.
fn discover_packages_in_dir(root_dir: &Path, out: &mut BTreeMap<String, PathBuf>) {
    let abs_root = normalize_lexical(root_dir);
    if is_filesystem_root(&abs_root) || !abs_root.exists() {
        return;
    }
    let mut visited = 0usize;

    fn visit(dir: &Path, depth: usize, visited: &mut usize, out: &mut BTreeMap<String, PathBuf>) {
        if *visited >= MAX_DISCOVERY_DIRS {
            return;
        }
        *visited += 1;
        check_single_package_dir(dir, out);
        if depth >= MAX_DISCOVERY_DEPTH {
            return;
        }
        let Ok(rd) = fs::read_dir(dir) else {
            return;
        };
        let mut child_dirs: Vec<PathBuf> = Vec::new();
        for ent in rd.flatten() {
            let Ok(ft) = ent.file_type() else { continue };
            if !ft.is_dir() || ft.is_symlink() {
                continue;
            }
            let name = ent.file_name();
            let Some(name_str) = name.to_str() else { continue };
            if name_str.starts_with('.') || name_str == "node_modules" || name_str == "target" {
                continue;
            }
            child_dirs.push(ent.path());
        }
        child_dirs.sort();
        for child in child_dirs {
            if *visited >= MAX_DISCOVERY_DIRS {
                return;
            }
            visit(&child, depth + 1, visited, out);
        }
    }

    visit(&abs_root, 0, &mut visited, out);
}

#[derive(Debug)]
pub struct PackageResolver {
    urdf_dir: PathBuf,
    allow_outside_root: bool,
    explicit_map: BTreeMap<String, PathBuf>,
    discovered_map: BTreeMap<String, PathBuf>,
    /// Explicit package roots (from `--package-root` and env vars); safe for `<root>/<pkg>` lookup.
    explicit_roots: Vec<PathBuf>,
    /// Own non-system ancestor dirs (`urdf_dir`, `parent1`) eligible ONLY for exact basename self-match.
    own_ancestors: Vec<PathBuf>,
}

impl PackageResolver {
    pub fn new(opts: PackageResolverOptions) -> Self {
        let urdf_dir = normalize_lexical(&opts.urdf_dir);
        let mut explicit_map = BTreeMap::new();
        for (k, v) in opts.package_map {
            let key = k.trim();
            if !key.is_empty() && !v.as_os_str().is_empty() {
                explicit_map.insert(key.to_string(), normalize_lexical(&v));
            }
        }

        let mut roots: Vec<PathBuf> = opts
            .package_roots
            .into_iter()
            .filter(|r| !r.as_os_str().is_empty())
            .map(|r| normalize_lexical(&r))
            .collect();

        // Non-recursively check `urdf_dir` and up to 2 non-root ancestors for `package.xml`.
        let mut discovered_map = BTreeMap::new();
        let mut anc_dirs: Vec<PathBuf> = vec![urdf_dir.clone()];
        if let Some(p1) = urdf_dir.parent() {
            if !is_filesystem_root(p1) && p1 != urdf_dir {
                anc_dirs.push(p1.to_path_buf());
                if let Some(p2) = p1.parent() {
                    if !is_filesystem_root(p2) && p2 != p1 {
                        anc_dirs.push(p2.to_path_buf());
                    }
                }
            }
        }
        for anc in &anc_dirs {
            check_single_package_dir(anc, &mut discovered_map);
        }

        // Only non-shallow `urdf_dir` / `parent1` may self-match `basename(anc) == pkg`.
        let mut own_ancestors = Vec::new();
        for anc in anc_dirs.iter().take(2) {
            if !is_shallow_system_dir(anc) {
                own_ancestors.push(anc.clone());
            }
        }

        if opts.use_env {
            for env_var in ["ROS_PACKAGE_PATH", "AMENT_PREFIX_PATH"] {
                if let Some(raw) = std::env::var_os(env_var) {
                    for entry in std::env::split_paths(&raw) {
                        if entry.as_os_str().is_empty() {
                            continue;
                        }
                        let abs = normalize_lexical(&entry);
                        let share_dir = abs.join("share");
                        roots.push(abs);
                        if share_dir.exists() {
                            roots.push(share_dir);
                        }
                    }
                }
            }
        }

        let mut seen_roots = HashSet::new();
        let mut explicit_roots = Vec::new();
        for r in roots {
            if seen_roots.insert(r.clone()) {
                discover_packages_in_dir(&r, &mut discovered_map);
                explicit_roots.push(r);
            }
        }

        Self {
            urdf_dir,
            allow_outside_root: opts.allow_outside_root,
            explicit_map,
            discovered_map,
            explicit_roots,
            own_ancestors,
        }
    }

    /// Resolves a URDF mesh filename (`package://pkg/rel`, `file:///...`, or relative path).
    pub fn resolve(&self, uri: &str, base_dir: Option<&Path>) -> Result<ResolvedAsset, String> {
        let raw = uri.trim();
        if raw.is_empty() {
            return Err("empty mesh filename".to_string());
        }

        if raw.starts_with("http://") || raw.starts_with("https://") {
            return Err(format!(
                "remote mesh URL \"{raw}\" is not supported; download assets locally first"
            ));
        }

        if let Some(rest) = raw.strip_prefix("package://") {
            let Some(slash) = rest.find('/') else {
                return Err(format!(
                    "invalid package:// URI \"{raw}\" (expected package://<pkg>/<path>)"
                ));
            };
            if slash == 0 || slash == rest.len() - 1 {
                return Err(format!(
                    "invalid package:// URI \"{raw}\" (expected package://<pkg>/<path>)"
                ));
            }
            let pkg = &rest[..slash];
            let rel = percent_decode(&rest[slash + 1..]);
            let mut pkg_comps = Path::new(pkg).components();
            let is_single_normal = matches!(pkg_comps.next(), Some(Component::Normal(_)))
                && pkg_comps.next().is_none();
            if !is_single_normal
                || pkg == "."
                || pkg == ".."
                || pkg.contains("..")
                || pkg.contains('\\')
                || pkg.contains('/')
                || pkg.contains(':')
                || pkg.contains('\0')
                || rel.contains('\0')
            {
                return Err(format!("invalid package name in URI \"{raw}\""));
            }

            let pkg_dir = self.find_package_dir(pkg).ok_or_else(|| {
                format!(
                    "cannot resolve ROS package \"{pkg}\" for \"{raw}\" (pass --package-map {pkg}=/path/to/{pkg} or --package-root <dir>)"
                )
            })?;
            let rel_path = Path::new(&rel);
            let rel_is_rooted = rel.starts_with('/')
                || rel.starts_with('\\')
                || matches!(
                    rel_path.components().next(),
                    Some(Component::RootDir | Component::Prefix(_))
                );
            if !self.allow_outside_root && rel_is_rooted {
                return Err(format!(
                    "path traversal blocked for \"{raw}\" (escapes package root \"{}\")",
                    pkg_dir.display()
                ));
            }
            let candidate = normalize_lexical(&pkg_dir.join(rel_path));
            if !self.allow_outside_root && !is_within_root(&candidate, &pkg_dir) {
                return Err(format!(
                    "path traversal blocked for \"{raw}\" (escapes package root \"{}\")",
                    pkg_dir.display()
                ));
            }
            if !is_regular_file(&candidate) {
                return Err(format!(
                    "missing mesh file \"{}\" (resolved from \"{raw}\")",
                    candidate.display()
                ));
            }
            return Ok(ResolvedAsset { abs_path: candidate, root_dir: pkg_dir });
        }

        if raw.starts_with("file://") {
            let file_path = parse_file_uri(raw)?;
            let abs = normalize_lexical(&file_path);
            let root = base_dir.map(normalize_lexical).unwrap_or_else(|| self.urdf_dir.clone());
            if !self.allow_outside_root
                && !is_within_root(&abs, &root)
                && !self.is_inside_any_allowed_root(&abs)
            {
                return Err(format!(
                    "file:// path \"{raw}\" is outside allowed roots (pass --package-root or --allow-outside-root)"
                ));
            }
            if !is_regular_file(&abs) {
                return Err(format!(
                    "missing mesh file \"{}\" (resolved from \"{raw}\")",
                    abs.display()
                ));
            }
            return Ok(ResolvedAsset { abs_path: abs, root_dir: root });
        }

        if raw.contains('\0') {
            return Err(format!("invalid mesh filename \"{raw}\": contains NUL byte"));
        }

        // Relative (or absolute) filesystem path.
        let root = base_dir.map(normalize_lexical).unwrap_or_else(|| self.urdf_dir.clone());
        let p = Path::new(raw);
        let candidate =
            if p.is_absolute() { normalize_lexical(p) } else { normalize_lexical(&root.join(p)) };
        if !self.allow_outside_root
            && !is_within_root(&candidate, &root)
            && !self.is_inside_any_allowed_root(&candidate)
        {
            return Err(format!(
                "path traversal blocked for \"{raw}\" (escapes \"{}\"; pass --package-root if intentional)",
                root.display()
            ));
        }
        if !is_regular_file(&candidate) {
            return Err(format!(
                "missing mesh file \"{}\" (referenced as \"{raw}\")",
                candidate.display()
            ));
        }
        Ok(ResolvedAsset { abs_path: candidate, root_dir: root })
    }

    fn find_package_dir(&self, pkg: &str) -> Option<PathBuf> {
        if let Some(dir) = self.explicit_map.get(pkg) {
            return Some(dir.clone());
        }
        if let Some(dir) = self.discovered_map.get(pkg) {
            return Some(dir.clone());
        }
        // Check explicit `--package-root` / env roots for `<root>/<pkg>` (refusing symlinks escaping root).
        for root in &self.explicit_roots {
            if root.file_name().and_then(|s| s.to_str()) == Some(pkg) && root.exists() {
                return Some(root.clone());
            }
            let sub = root.join(pkg);
            if let Ok(lmeta) = fs::symlink_metadata(&sub) {
                if lmeta.file_type().is_symlink()
                    && !self.allow_outside_root
                    && !is_within_root(&sub, root)
                {
                    continue;
                }
                if fs::metadata(&sub).map(|m| m.is_dir()).unwrap_or(false) {
                    return Some(sub);
                }
            }
        }
        // Exact self-match on `urdf_dir` or its direct non-system parent (never child scans).
        for anc in &self.own_ancestors {
            if anc.file_name().and_then(|s| s.to_str()) == Some(pkg) && anc.exists() {
                return Some(anc.clone());
            }
        }
        None
    }

    fn is_inside_any_allowed_root(&self, abs_path: &Path) -> bool {
        if is_within_root(abs_path, &self.urdf_dir) {
            return true;
        }
        for dir in self.explicit_map.values() {
            if is_within_root(abs_path, dir) {
                return true;
            }
        }
        for dir in self.discovered_map.values() {
            if is_within_root(abs_path, dir) {
                return true;
            }
        }
        for dir in &self.explicit_roots {
            if is_within_root(abs_path, dir) {
                return true;
            }
        }
        false
    }
}
