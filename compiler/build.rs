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

use std::env;
use std::path::Path;
use std::process::Command;

fn main() {
    // Notify rustc that this build is executed under Cargo
    println!("cargo:rustc-check-cfg=cfg(cargo_build)");
    println!("cargo:rustc-cfg=cargo_build");
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let manifest_dir = env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR not set");
    if target_os == "android" {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-z,max-page-size=16384");
        println!("cargo:rustc-cdylib-link-arg=-Wl,-z,common-page-size=16384");
    }
    if env::var_os("CARGO_FEATURE_BOA").is_none() {
        let lds_path = Path::new(&manifest_dir).join("exported_symbols_kernels.lds");
        println!("cargo:rerun-if-changed=exported_symbols_kernels.lds");
        if target_os == "android" || target_os == "linux" {
            assert!(lds_path.exists(), "Missing linker script at {}", lds_path.display());
            println!("cargo:rustc-cdylib-link-arg=-Wl,-soname,libthree_live_kernels.so");
            println!("cargo:rustc-cdylib-link-arg=-Wl,--version-script={}", lds_path.display());
        }
        return;
    }
    if target_os == "android" {
        let compiler_lds = Path::new(&manifest_dir).join("exported_symbols_compiler.lds");
        println!("cargo:rerun-if-changed=exported_symbols_compiler.lds");
        if compiler_lds.exists() {
            println!("cargo:rustc-cdylib-link-arg=-Wl,--version-script={}", compiler_lds.display());
        }
    }
    println!("cargo:rerun-if-changed=../three-live/src/brand.ts");
    println!("cargo:rerun-if-changed=../three-live/src/constants.ts");
    println!("cargo:rerun-if-changed=../three-live/src/plugin.ts");
    println!("cargo:rerun-if-changed=../three-live/src/compiler-bundle.ts");
    println!("cargo:rerun-if-changed=../three-live/src/compiler-polyfills.ts");
    println!("cargo:rerun-if-changed=../three-live/src/compiler-state.ts");
    println!("cargo:rerun-if-changed=../three-live/src/animate-to-interactivity.ts");
    println!("cargo:rerun-if-changed=../three-live/src/callback-tracer.ts");
    println!("cargo:rerun-if-changed=../three-live/src/interactivity-compiler.ts");
    println!("cargo:rerun-if-changed=../three-live/src/ai-protocol.ts");
    println!("cargo:rerun-if-changed=../three-live/src/three-author.ts");
    println!("cargo:rerun-if-changed=../three-live/src/three-headless.ts");
    println!("cargo:rerun-if-changed=../three-live/src/three-diagnostics.ts");
    println!("cargo:rerun-if-changed=../three-live/src/three-sandbox-wrappers.ts");
    println!("cargo:rerun-if-changed=../three-live/src/three-convert.ts");
    println!("cargo:rerun-if-changed=../three-live/src/daylight.ts");
    println!("cargo:rerun-if-changed=../three-live/src/three-view.ts");
    println!("cargo:rerun-if-changed=../three-live/src/xr-trait-schema.ts");
    println!("cargo:rerun-if-changed=../three-live/src/xr-sim-schema.ts");
    println!("cargo:rerun-if-changed=../three-live/src/plugins/procedural.ts");
    println!("cargo:rerun-if-changed=../three-live/src/plugins/cad.ts");
    println!("cargo:rerun-if-changed=../three-live/src/plugins/ik.ts");
    println!("cargo:rerun-if-changed=../three-live/src/plugins/lod.ts");
    println!("cargo:rerun-if-changed=../three-live/src/tsl/ir.ts");
    println!("cargo:rerun-if-changed=../three-live/src/tsl/cpu.ts");
    println!("cargo:rerun-if-changed=../three-live/src/tsl/author.ts");
    println!("cargo:rerun-if-changed=../three-live/src/tsl/presets.ts");
    println!("cargo:rerun-if-changed=../three-live/src/tsl/from-glsl.ts");
    println!("cargo:rerun-if-changed=../three-live/src/tsl/bake.ts");
    println!("cargo:rerun-if-changed=../three-live/src/tsl/usdz.ts");
    println!("cargo:rerun-if-changed=../three-live/src/ao-baker.ts");
    println!("cargo:rerun-if-changed=assets/three-author-engine.min.js");

    let out_dir = env::var("OUT_DIR").expect("OUT_DIR must be set by Cargo");
    let repo_root = Path::new(&manifest_dir).join("..");
    let esbuild_bin = find_esbuild(&repo_root);
    let dest_path = Path::new(&out_dir).join("three-author-engine.min.js");

    let entry_path = Path::new(&manifest_dir).join("../three-live/src/compiler-bundle.ts");
    let vendored_path = Path::new(&manifest_dir).join("assets/three-author-engine.min.js");

    let mut built_from_source = false;
    if entry_path.exists() {
        let headless_path = repo_root.join("three-live/src/three-headless.ts");
        let three_src_dir = env::var("THREE_SRC_DIR")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| repo_root.join("node_modules/three/src"));
        let three_examples_dir = repo_root.join("node_modules/three/examples");
        if let Some(ref esbuild) = esbuild_bin {
            let mut cmd = esbuild_command(esbuild);
            let legacy_source = three_src_dir.join("textures/Source.js");
            let texture_source = three_src_dir.join("textures/TextureSource.js");

            cmd.arg(&entry_path)
                .arg("--bundle")
                .arg("--format=iife")
                .arg("--global-name=ThreeEngine")
                .arg("--preserve-symlinks")
                .arg("--loader:.ts=ts")
                .arg("--minify")
                .arg(format!("--alias:three={}", headless_path.display()));
            if !legacy_source.exists() && texture_source.exists() {
                cmd.arg(format!(
                    "--alias:three/src/textures/Source.js={}",
                    texture_source.display()
                ));
            }
            cmd.arg(format!("--alias:three/src={}", three_src_dir.display()));
            if three_examples_dir.exists() {
                cmd.arg(format!("--alias:three/examples={}", three_examples_dir.display()));
            }
            let status = cmd
                .arg("--define:IS_DEV=false")
                .arg("--define:ENABLE_NATIVE_HOOKS=true")
                .arg("--define:ENABLE_SERVER_EXTRACT=true")
                .arg("--define:SECURITY_3D_EXECUTION_CEILING_MS=250")
                .arg("--define:SECURITY_3D_INTERRUPT_CHECK_OPCODES=100000")
                .arg("--define:SECURITY_3D_MAX_HEAP_BYTES=16777216")
                .arg("--define:SECURITY_3D_MAX_VERTICES=100000")
                .arg("--define:SECURITY_3D_MAX_MESHES=1000")
                .arg("--define:SECURITY_3D_MAX_INDICES=300000")
                .arg("--define:SECURITY_3D_MAX_TEXTURES=16")
                .arg("--define:SECURITY_3D_MAX_TEXTURE_DIMENSION=2048")
                .arg("--define:SECURITY_3D_SANDBOX_TIMEOUT_MS=3000")
                .arg("--define:SECURITY_3D_MAX_SCRIPT_BYTES=1048576")
                .arg("--define:SECURITY_3D_MAX_CONCURRENT_TASKS=32")
                .arg("--target=es2020")
                .arg(format!("--outfile={}", dest_path.display()))
                .status();

            if let Ok(st) = status {
                if st.success() {
                    built_from_source = true;
                    // Keep the vendored copy fresh if writable
                    if let Ok(content) = std::fs::read(&dest_path) {
                        let _ = std::fs::create_dir_all(vendored_path.parent().unwrap());
                        let _ = std::fs::write(&vendored_path, content);
                    }
                }
            }
        }
    }

    if !built_from_source {
        if vendored_path.exists() {
            std::fs::copy(&vendored_path, &dest_path)
                .expect("Failed to copy vendored three-author-engine.min.js to OUT_DIR");
        } else {
            panic!(
                "Could not compile three-author-engine.js from source and no vendored asset \
                 found at {}. Please install esbuild.",
                vendored_path.display()
            );
        }
    }

    // Layer 4 domain kits bundle — compiled separately from `compiler-bundle.ts`
    // and embedded only when the `kits` Cargo feature is enabled.
    if env::var_os("CARGO_FEATURE_KITS").is_some() {
        const LAZY_KIT_SLUGS: &[&str] = &[
            "frames",
            "mechanical",
            "architecture",
            "industrial",
            "science",
            "interior",
            "landscape",
            "furniture",
        ];
        for rel in [
            "../three-live/src/kits.ts",
            "../three-live/src/kit-mechanical.ts",
            "../three-live/src/kit-architecture.ts",
            "../three-live/src/kit-industrial.ts",
            "../three-live/src/kit-science.ts",
            "../three-live/src/kit-interior.ts",
            "../three-live/src/kit-landscape.ts",
            "../three-live/src/kit-furniture.ts",
            "../three-live/src/kits/semantic-domain-types.ts",
            "../three-live/src/kits/frames.ts",
            "../three-live/src/kits/mechanical.ts",
            "../three-live/src/kits/architecture.ts",
            "../three-live/src/kits/industrial.ts",
            "../three-live/src/kits/science.ts",
            "../three-live/src/kits/interior.ts",
            "../three-live/src/kits/landscape.ts",
            "../three-live/src/kits/furniture.ts",
            "assets/three-live-kits.min.js",
        ] {
            println!("cargo:rerun-if-changed={}", rel);
        }
        build_or_copy_kit_iife(
            &manifest_dir,
            &out_dir,
            esbuild_bin.as_deref(),
            "../three-live/src/kits.ts",
            "three-live-kits.min.js",
            "ThreeLiveKits",
        );
        for slug in LAZY_KIT_SLUGS {
            let asset = format!("lazy-kit-{}.min.js", slug);
            println!("cargo:rerun-if-changed=assets/{}", asset);
            build_or_copy_kit_iife(
                &manifest_dir,
                &out_dir,
                esbuild_bin.as_deref(),
                &format!("../three-live/src/kits/{}.ts", slug),
                &asset,
                "__tl_kit",
            );
        }
    }
}

fn build_or_copy_kit_iife(
    manifest_dir: &str,
    out_dir: &str,
    esbuild_bin: Option<&str>,
    entry_rel: &str,
    asset_name: &str,
    global_name: &str,
) {
    let dest = Path::new(out_dir).join(asset_name);
    let entry = Path::new(manifest_dir).join(entry_rel);
    let vendored = Path::new(manifest_dir).join("assets").join(asset_name);
    let mut built = false;
    if entry.exists() {
        if let Some(esbuild) = esbuild_bin {
            let status = esbuild_command(esbuild)
                .arg(&entry)
                .arg("--bundle")
                .arg("--format=iife")
                .arg(format!("--global-name={}", global_name))
                .arg("--preserve-symlinks")
                .arg("--loader:.ts=ts")
                .arg("--minify")
                .arg("--define:IS_DEV=false")
                .arg("--target=es2020")
                .arg(format!("--outfile={}", dest.display()))
                .status();
            if let Ok(st) = status {
                if st.success() {
                    built = true;
                    if let Ok(content) = std::fs::read(&dest) {
                        let _ = std::fs::create_dir_all(vendored.parent().unwrap());
                        let _ = std::fs::write(&vendored, content);
                    }
                }
            }
        }
    }
    if !built {
        if vendored.exists() {
            std::fs::copy(&vendored, &dest).unwrap_or_else(|e| {
                panic!("Failed to copy vendored {} to OUT_DIR: {}", asset_name, e)
            });
        } else {
            panic!(
                "Could not compile {} from source and no vendored asset \
                 found at {}. Build with `npm run build` or disable the `kits` feature.",
                asset_name,
                vendored.display()
            );
        }
    }
}

fn esbuild_command(esbuild: &str) -> Command {
    if esbuild.starts_with("npx ") {
        let mut c = Command::new("npx");
        c.arg("esbuild");
        c
    } else {
        Command::new(esbuild)
    }
}

fn find_esbuild(repo_root: &Path) -> Option<String> {
    let local = repo_root.join("node_modules/.bin/esbuild");
    if local.exists() {
        return Some(local.display().to_string());
    }
    if Command::new("esbuild").arg("--version").output().is_ok() {
        return Some("esbuild".to_string());
    }
    if let Ok(home) = env::var("HOME") {
        let candidate = format!("{}/.local/bin/esbuild", home);
        if Path::new(&candidate).exists() {
            return Some(candidate);
        }
    }
    if Command::new("npx").arg("esbuild").arg("--version").output().is_ok() {
        return Some("npx esbuild".to_string());
    }
    None
}
