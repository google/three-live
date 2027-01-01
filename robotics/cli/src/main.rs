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
use three_live_robotics_cli::inspect::inspect_bytes_to_json;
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
    /// Inspect a robot GLB (`threeLive.robotics` v1) or `.tlrec` v1 binary recording.
    Inspect {
        /// Path to a `.glb` or `.tlrec` file.
        path: PathBuf,
    },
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

fn run(cli: Cli) -> Result<ExitCode, String> {
    match cli.command {
        Commands::Inspect { path } => {
            if path.as_os_str().is_empty() {
                eprintln!("error: inspect requires a non-empty file path");
                return Ok(ExitCode::from(2));
            }
            let abs = normalize_lexical(&path);
            let bytes = read_bounded_file(&abs, MAX_INSPECT_FILE_BYTES, "file")?;
            let val = inspect_bytes_to_json(&bytes)?;
            let pretty = serde_json::to_string_pretty(&val)
                .map_err(|e| format!("JSON format error: {e}"))?;
            println!("{pretty}");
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
