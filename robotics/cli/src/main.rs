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

//! CLI entrypoint for `three-live-robotics`.

use clap::{Parser, Subcommand, ValueEnum};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;
use three_live_robotics::ValueType;
use three_live_robotics_cli::inspect::{
    inspect_bytes_to_json, inspect_mcap_dir, inspect_mcap_path, peek_is_mcap_or_sqlite,
};
use three_live_robotics_cli::mcap::{
    convert_mcap, parse_joint_map_file, parse_joint_map_spec, GapPolicy, JointMapEntry,
    McapConvertOptions, TimestampSource,
};
use three_live_robotics_cli::urdf::{
    convert_urdf_file_to_glb, normalize_lexical, read_bounded_file, ConvertUrdfOptions, FrontAxis,
};

const MAX_INSPECT_FILE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Parser, Debug)]
#[command(
    name = "three-live-robotics",
    version,
    about = "Offline robotics CLI for Three-Live (URDF-to-GLB and recording inspection/conversion)"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Convert URDF robot descriptions into self-contained GLB 2.0 files.
    Urdf {
        #[command(subcommand)]
        command: UrdfCommands,
    },
    /// Convert MCAP robot recordings into compact `.tlrec` sidecars or embedded GLB files.
    Mcap {
        #[command(subcommand)]
        command: McapCommands,
    },
    /// Inspect a robot GLB (`threeLive.robotics` v1), `.tlrec` v1 recording, `.mcap` file, or sharded episode directory.
    Inspect {
        /// Path to a `.glb`, `.tlrec`, `.mcap` file, or sharded MCAP episode directory.
        path: PathBuf,
    },
}

#[derive(Subcommand, Debug)]
enum McapCommands {
    /// Convert an MCAP file into a `.tlrec` v1 recording (or embed it into a robot GLB).
    Convert(Box<McapConvertArgs>),
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, ValueEnum)]
enum TimestampSourceArg {
    Auto,
    Header,
    Log,
}

impl From<TimestampSourceArg> for TimestampSource {
    fn from(v: TimestampSourceArg) -> Self {
        match v {
            TimestampSourceArg::Auto => TimestampSource::Auto,
            TimestampSourceArg::Header => TimestampSource::Header,
            TimestampSourceArg::Log => TimestampSource::Log,
        }
    }
}

#[derive(Parser, Debug)]
struct McapConvertArgs {
    /// Input `.mcap` file or sharded Gemini Robotics SDK (`safari_sdk`) episode directory.
    input: PathBuf,

    /// Output `.tlrec` path (required unless `--embed-into` is specified).
    #[arg(short = 'o', long = "output")]
    output: Option<PathBuf>,

    /// Embed the recording directly into a copy of `--robot` and write the combined GLB here.
    #[arg(long = "embed-into", value_name = "OUT_GLB")]
    embed_into: Option<PathBuf>,

    /// Robot GLB (`threeLive.robotics` v1) to validate joint bindings, infer `--base-frame`, or embed into.
    #[arg(long = "robot", value_name = "ROBOT_GLB")]
    robot: Option<PathBuf>,

    /// Specific joint/timestep topic(s) to read (ROS 2 `JointState` or Safari `/timestep`/`/action`; repeatable).
    #[arg(long = "joint-topic", value_name = "TOPIC")]
    joint_topics: Vec<String>,

    /// Fixed world frame for `/tf` base pose extraction (e.g. `odom`, `map`, `world`).
    #[arg(long = "fixed-frame", value_name = "FRAME")]
    fixed_frame: Option<String>,

    /// Robot base frame for `/tf` base pose extraction (defaults to root link when `--robot` is set).
    #[arg(long = "base-frame", value_name = "FRAME")]
    base_frame: Option<String>,

    /// Subtract initial `/tf` base translation so the robot starts at the scene origin.
    #[arg(long = "zero-origin")]
    zero_origin: bool,

    /// Gap detection threshold: `auto` (default: `max(0.25s, 4*median_dt)`) or seconds (e.g. `0.5`).
    #[arg(long = "gap-threshold", default_value = "auto", value_name = "AUTO|SECONDS")]
    gap_threshold: String,

    /// Timestamp source for ROS messages (`auto`, `header`, or `log`).
    #[arg(long = "timestamp-source", value_enum, default_value_t = TimestampSourceArg::Auto)]
    timestamp_source: TimestampSourceArg,

    /// Optional maximum output sample rate in Hz (decimates strictly within valid non-gap segments).
    #[arg(long = "max-hz", value_name = "HZ")]
    max_hz: Option<f64>,

    /// Store joint tracks as `f64` instead of compact `f32`.
    #[arg(long = "f64")]
    use_f64: bool,

    /// Optional task ID to store in `.tlrec` metadata.
    #[arg(long = "task-id")]
    task_id: Option<String>,

    /// Optional task instruction to store in `.tlrec` metadata.
    #[arg(long = "task-instruction")]
    task_instruction: Option<String>,

    /// Episode prefix or UUID when the input path is a sharded `safari_sdk` episode directory.
    #[arg(long = "episode", value_name = "EPISODE_ID")]
    episode: Option<String>,

    /// Explicit `tensorflow.Example` feature key for proprioceptive joints (e.g. `joints_pos`).
    #[arg(long = "proprio-key", value_name = "KEY")]
    proprio_key: Option<String>,

    /// Map positional vector index to joint ID (`<index>=<joint>[:<scale>[:<offset>]]`, repeatable).
    #[arg(long = "joint-map", value_name = "SPEC")]
    joint_map: Vec<String>,

    /// JSON file mapping positional indices to joint IDs (with optional `scale` and `offset`).
    #[arg(long = "joint-map-file", value_name = "PATH")]
    joint_map_file: Option<PathBuf>,
}

#[derive(Subcommand, Debug)]
enum UrdfCommands {
    /// Convert a URDF file into a self-contained binary GLB 2.0 with `threeLive.robotics` v1 metadata.
    Convert(UrdfConvertArgs),
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, ValueEnum)]
enum FrontAxisArg {
    Z,
    X,
}

impl From<FrontAxisArg> for FrontAxis {
    fn from(v: FrontAxisArg) -> Self {
        match v {
            FrontAxisArg::Z => FrontAxis::Z,
            FrontAxisArg::X => FrontAxis::X,
        }
    }
}

#[derive(Parser, Debug)]
struct UrdfConvertArgs {
    /// Input `.urdf` file path.
    input: PathBuf,

    /// Output `.glb` path.
    #[arg(short = 'o', long = "output")]
    output: PathBuf,

    /// Map a ROS `package://` name to a directory (`<pkg>=<dir>`, repeatable).
    #[arg(long = "package-map", value_name = "PKG=DIR")]
    package_map: Vec<String>,

    /// Search directory for ROS packages / `package.xml` (repeatable).
    #[arg(long = "package-root", value_name = "DIR")]
    package_roots: Vec<PathBuf>,

    /// glTF axis for ROS +X forward (`z` or `x`, default: `z`).
    #[arg(long = "front-axis", value_enum, default_value_t = FrontAxisArg::Z)]
    front_axis: FrontAxisArg,

    /// Include `<collision>` meshes on hidden "collision" layer (`KHR_node_visibility: false`).
    #[arg(long = "include-collision")]
    include_collision: bool,

    /// Also emit `extras.xr.joint` + `ANDROID_xr_scenecore` from `threeLive.robotics.joint`.
    #[arg(long = "physics")]
    physics: bool,

    /// Do not consult `ROS_PACKAGE_PATH` / `AMENT_PREFIX_PATH`.
    #[arg(long = "no-env")]
    no_env: bool,

    /// Allow mesh paths outside mapped roots.
    #[arg(long = "allow-outside-root")]
    allow_outside_root: bool,
}

fn parse_package_map(entries: &[String]) -> Result<BTreeMap<String, PathBuf>, String> {
    let mut map = BTreeMap::new();
    for pair in entries {
        let Some(eq) = pair.find('=') else {
            return Err(format!("--package-map expects <pkg>=<dir>, got \"{pair}\""));
        };
        let pkg = pair[..eq].trim();
        let dir = pair[eq + 1..].trim();
        if pkg.is_empty() || dir.is_empty() {
            return Err(format!("--package-map expects <pkg>=<dir>, got \"{pair}\""));
        }
        if pkg == "__proto__" || pkg == "constructor" || pkg == "prototype" {
            return Err(format!("invalid package name \"{pkg}\""));
        }
        map.insert(pkg.to_string(), PathBuf::from(dir));
    }
    Ok(map)
}

fn parse_gap_policy(raw: &str) -> Result<GapPolicy, String> {
    let t = raw.trim();
    if t.eq_ignore_ascii_case("auto") {
        return Ok(GapPolicy::Auto);
    }
    let sec: f64 = t.parse().map_err(|_| {
        format!("--gap-threshold expects \"auto\" or positive seconds, got \"{raw}\"")
    })?;
    if !sec.is_finite() || !(1e-9..=86_400.0).contains(&sec) {
        return Err(format!(
            "--gap-threshold seconds must be finite in [1e-9, 86400], got \"{raw}\""
        ));
    }
    Ok(GapPolicy::FixedNs((sec * 1e9).round().max(1.0) as u64))
}

fn run(cli: Cli) -> Result<ExitCode, String> {
    match cli.command {
        Commands::Inspect { path } => {
            if path.as_os_str().is_empty() {
                eprintln!("error: inspect requires a non-empty file path");
                return Ok(ExitCode::from(2));
            }
            let abs = normalize_lexical(&path);
            let val = if fs::metadata(&abs).is_ok_and(|m| m.is_dir()) {
                let info = inspect_mcap_dir(&abs)?;
                serde_json::to_value(&info).map_err(|e| format!("JSON serialize error: {e}"))?
            } else if peek_is_mcap_or_sqlite(&abs)? {
                let info = inspect_mcap_path(&abs)?;
                serde_json::to_value(&info).map_err(|e| format!("JSON serialize error: {e}"))?
            } else {
                let bytes = read_bounded_file(&abs, MAX_INSPECT_FILE_BYTES, "file")?;
                inspect_bytes_to_json(&bytes)?
            };
            let pretty = serde_json::to_string_pretty(&val)
                .map_err(|e| format!("JSON format error: {e}"))?;
            println!("{pretty}");
            Ok(ExitCode::SUCCESS)
        }
        Commands::Mcap { command: McapCommands::Convert(args) } => {
            let args = *args;
            if args.input.as_os_str().is_empty() {
                eprintln!("error: mcap convert requires a non-empty input path");
                return Ok(ExitCode::from(2));
            }
            if args.output.is_none() && args.embed_into.is_none() {
                eprintln!(
                    "error: mcap convert requires -o <out.tlrec> and/or --embed-into <out.glb>"
                );
                return Ok(ExitCode::from(2));
            }
            if args.output.as_ref().is_some_and(|p| p.as_os_str().is_empty()) {
                eprintln!("error: -o/--output requires a non-empty path");
                return Ok(ExitCode::from(2));
            }
            if args.embed_into.as_ref().is_some_and(|p| p.as_os_str().is_empty()) {
                eprintln!("error: --embed-into requires a non-empty path");
                return Ok(ExitCode::from(2));
            }
            let gap_policy = match parse_gap_policy(&args.gap_threshold) {
                Ok(p) => p,
                Err(e) => {
                    eprintln!("error: {e}");
                    return Ok(ExitCode::from(2));
                }
            };
            let mut joint_map: Vec<JointMapEntry> = Vec::new();
            if let Some(ref map_file) = args.joint_map_file {
                if map_file.as_os_str().is_empty() {
                    eprintln!("error: --joint-map-file requires a non-empty path");
                    return Ok(ExitCode::from(2));
                }
                match parse_joint_map_file(map_file) {
                    Ok(entries) => joint_map.extend(entries),
                    Err(e) => {
                        eprintln!("error: {e}");
                        return Ok(ExitCode::from(2));
                    }
                }
            }
            for spec in &args.joint_map {
                match parse_joint_map_spec(spec) {
                    Ok(entry) => joint_map.push(entry),
                    Err(e) => {
                        eprintln!("error: {e}");
                        return Ok(ExitCode::from(2));
                    }
                }
            }
            let opts = McapConvertOptions {
                robot_glb: args.robot,
                joint_topics: args.joint_topics,
                fixed_frame: args.fixed_frame,
                base_frame: args.base_frame,
                zero_origin: args.zero_origin,
                gap_policy,
                timestamp_source: args.timestamp_source.into(),
                max_hz: args.max_hz,
                value_type: if args.use_f64 { ValueType::F64 } else { ValueType::F32 },
                task_id: args.task_id,
                task_instruction: args.task_instruction,
                episode: args.episode,
                proprio_key: args.proprio_key,
                joint_map,
            };
            let res = convert_mcap(&args.input, &opts, args.embed_into.is_some())?;

            if let Some(ref out_path) = args.output {
                let abs_out = normalize_lexical(out_path);
                if let Some(parent) = abs_out.parent() {
                    fs::create_dir_all(parent).map_err(|e| {
                        format!("failed to create directory \"{}\": {e}", parent.display())
                    })?;
                }
                fs::write(&abs_out, &res.tlrec)
                    .map_err(|e| format!("failed to write \"{}\": {e}", abs_out.display()))?;
            }
            if let (Some(ref emb_path), Some(ref emb_bytes)) = (&args.embed_into, &res.embedded_glb)
            {
                let abs_emb = normalize_lexical(emb_path);
                if let Some(parent) = abs_emb.parent() {
                    fs::create_dir_all(parent).map_err(|e| {
                        format!("failed to create directory \"{}\": {e}", parent.display())
                    })?;
                }
                fs::write(&abs_emb, emb_bytes)
                    .map_err(|e| format!("failed to write \"{}\": {e}", abs_emb.display()))?;
            }

            let s = &res.stats;
            let dur_s = s.duration_ns as f64 / 1e9;
            let kb = s.tlrec_bytes as f64 / 1024.0;
            println!(
                "Converted MCAP [{}] ({dur_s:.2} s, {kb:.1} KB .tlrec)\n  Joint tracks: {} | Base pose tracks: {} | Time tables: {} | Gaps: {}\n  Chunks read: {} | Chunks skipped: {}",
                s.source_format,
                s.joint_track_count,
                s.base_pose_track_count,
                s.time_table_count,
                s.timeline_gap_count,
                s.chunks_read,
                s.chunks_skipped,
            );
            if s.shards_read > 1 {
                println!("  Shards read: {}", s.shards_read);
            }
            if s.skipped_bytes_features > 0 {
                println!("  Skipped binary/camera features: {}", s.skipped_bytes_features);
            }
            if let Some(matched) = s.matched_joint_count {
                println!("  Matched robot joints: {matched}");
            }
            for w in &s.warnings {
                eprintln!("warning: {w}");
            }
            Ok(ExitCode::SUCCESS)
        }
        Commands::Urdf { command: UrdfCommands::Convert(args) } => {
            if args.input.as_os_str().is_empty() {
                eprintln!("error: convert requires a non-empty <input.urdf> path");
                return Ok(ExitCode::from(2));
            }
            if args.output.as_os_str().is_empty() {
                eprintln!("error: -o/--output requires a non-empty output file path");
                return Ok(ExitCode::from(2));
            }
            if args.package_roots.iter().any(|r| r.as_os_str().is_empty()) {
                eprintln!("error: --package-root requires a non-empty directory");
                return Ok(ExitCode::from(2));
            }
            let package_map = match parse_package_map(&args.package_map) {
                Ok(m) => m,
                Err(e) => {
                    eprintln!("error: {e}");
                    return Ok(ExitCode::from(2));
                }
            };
            let res = convert_urdf_file_to_glb(
                &args.input,
                ConvertUrdfOptions {
                    front_axis: args.front_axis.into(),
                    include_collision: args.include_collision,
                    physics: args.physics,
                    package_map,
                    package_roots: args.package_roots,
                    use_env: !args.no_env,
                    allow_outside_root: args.allow_outside_root,
                },
            )?;

            let abs_out = normalize_lexical(&args.output);
            if let Some(parent) = abs_out.parent() {
                fs::create_dir_all(parent).map_err(|e| {
                    format!("failed to create directory \"{}\": {e}", parent.display())
                })?;
            }
            fs::write(&abs_out, &res.glb)
                .map_err(|e| format!("failed to write \"{}\": {e}", abs_out.display()))?;

            let s = &res.stats;
            let kb = s.glb_bytes as f64 / 1024.0;
            let mimic_suffix = if s.mimic_joint_count > 0 {
                format!(" ({} mimic)", s.mimic_joint_count)
            } else {
                String::new()
            };
            println!(
                "Converted \"{}\" -> {} ({kb:.1} KB)\n  Links: {} | Movable joints: {}{mimic_suffix} | Named frames: {}\n  Meshes: {} | Triangles: {}",
                s.robot_name,
                args.output.display(),
                s.link_count,
                s.movable_joint_count,
                s.frame_count,
                s.mesh_count,
                s.triangle_count
            );
            for w in &s.warnings {
                eprintln!("warning: {w}");
            }
            Ok(ExitCode::SUCCESS)
        }
    }
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli) {
        Ok(code) => code,
        Err(msg) => {
            eprintln!("error: {msg}");
            ExitCode::FAILURE
        }
    }
}
