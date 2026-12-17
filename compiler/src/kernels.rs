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

//! Stateless, Boa-free C-ABI native geometry, texture, PNG, CRC-32, and USDZ accelerators
//! (`THREE_LIVE_KERNELS_ABI_VERSION = 1`).
//!
//! Host applications that already embed a JavaScript engine (such as Boa, QuickJS,
//! JavaScriptCore, or V8) can link `three_live_kernels` without pulling in a second JS engine
//! and bind all `__three_live_native_*__` hooks generically via [`three_live_kernels_table`].

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::os::raw::c_char;
use std::sync::{Arc, Mutex, OnceLock};

use crate::constants::{
    SECURITY_3D_MAX_HEAP_BYTES, SECURITY_3D_MAX_INDICES, SECURITY_3D_MAX_VERTICES,
};
use crate::geometry::{
    buffers_to_csg_polygons, compute_vertex_normals_slice, csg_polygons_to_geometry,
    decompose_mat4_batch_bytes, evaluate_csg, generate_box, generate_box_segmented,
    generate_cylinder, generate_plane, generate_sphere, generate_torus, generate_torus_knot,
    max_world_edge_sq_bytes, sanitize_f32_bytes, transform_pos_norm_bytes, validate_indices_bytes,
    NativeGeometry,
};
use crate::material_preset::{
    generate_material_preset, generate_material_preset_with_preset_options, height_to_normal,
    unit_to_byte, PresetOptions, PresetParams, MATERIAL_PRESETS,
};
use crate::usdz::{
    calculate_crc32, decode_b64_image_data_uri, encode_rgba_png_data_uri_impl,
    format_usda_floats_from_bytes, format_usda_ints_from_bytes, format_usda_points_from_bytes,
    format_usda_uvs_from_bytes, try_build_usdz_zip_refs, ZipEntryRef,
};

/// ABI version of `three_live_kernels.h`.
pub const THREE_LIVE_KERNELS_ABI_VERSION: u32 = 1;

pub const THREE_LIVE_KERNEL_OK: u32 = 0;
pub const THREE_LIVE_KERNEL_ERR_INVALID_ARG: u32 = 1;
pub const THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED: u32 = 2;
pub const THREE_LIVE_KERNEL_ERR_INTERNAL: u32 = 3;

/// Maximum PNG byte size accepted by [`decode_png_rgba`].
pub const MAX_KERNEL_PNG_BYTES: usize = 32 * 1024 * 1024;
/// Maximum PNG dimension accepted by [`decode_png_rgba`].
pub const MAX_KERNEL_PNG_DIM: u32 = 8192;
const MAX_KERNEL_PNG_PIXELS: u64 = 40_000_000;
/// Largest derived normal / ORM map edge (`1024` albedos downsample 2x to `512`).
pub const MAX_DERIVED_MAP_SIZE: usize = 512;
/// `miniz_oxide` DEFLATE level for stored-PNG recompression.
pub const TEXTURE_PNG_LEVEL: u8 = 3;

const BASE64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// FNV-1a 64-bit hash.
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// Encodes arbitrary bytes as standard RFC 4648 base64.
pub fn encode_base64(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(BASE64_TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(BASE64_TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(BASE64_TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(BASE64_TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Decodes standard RFC 4648 base64 (ignoring ASCII whitespace) up to `max_out` bytes.
pub fn decode_base64_str(b64: &str, max_out: usize) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity((b64.len() / 4 * 3).min(max_out));
    let mut buf = 0u32;
    let mut bits = 0u32;
    let mut seen_pad = false;
    for b in b64.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            seen_pad = true;
            continue;
        }
        if seen_pad {
            return None;
        }
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            if out.len() >= max_out {
                return None;
            }
            out.push((buf >> bits) as u8);
        }
    }
    if bits >= 6 || (bits > 0 && ((buf & ((1 << bits) - 1)) != 0)) {
        return None;
    }
    Some(out)
}

/// Decodes a PNG image (all standard color types, bit depths 1/2/4/8/16, `tRNS`, and Adam7
/// interlacing) into `(width, height, rgba_bytes)`.
pub fn decode_png_rgba(png: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let bad = |m: &str| format!("Invalid PNG reference: {}", m);
    if png.len() < 8 || &png[0..8] != b"\x89PNG\r\n\x1a\n" {
        return Err(bad("missing PNG signature"));
    }
    let mut pos = 8usize;
    let mut ihdr: Option<(u32, u32, u8, u8, u8)> = None;
    let mut idat = Vec::new();
    let mut plte: Vec<[u8; 3]> = Vec::new();
    let mut trns: Vec<u8> = Vec::new();
    while pos + 12 <= png.len() {
        let len = u32::from_be_bytes([png[pos], png[pos + 1], png[pos + 2], png[pos + 3]]) as usize;
        let ctype = &png[pos + 4..pos + 8];
        let start = pos + 8;
        let end = start.checked_add(len).ok_or_else(|| bad("chunk length overflow"))?;
        if end + 4 > png.len() {
            return Err(bad("truncated chunk"));
        }
        let data = &png[start..end];
        match ctype {
            b"IHDR" => {
                if len != 13 {
                    return Err(bad("IHDR length"));
                }
                let w = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
                let h = u32::from_be_bytes([data[4], data[5], data[6], data[7]]);
                ihdr = Some((w, h, data[8], data[9], data[12]));
            }
            b"PLTE" => {
                plte = data.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect();
            }
            b"tRNS" => trns = data.to_vec(),
            b"IDAT" => {
                if idat.len() + data.len() > MAX_KERNEL_PNG_BYTES {
                    return Err(bad("IDAT too large"));
                }
                idat.extend_from_slice(data);
            }
            b"IEND" => break,
            _ => {}
        }
        pos = end + 4;
    }
    let (w, h, depth, ctype, interlace) = ihdr.ok_or_else(|| bad("missing IHDR"))?;
    if w == 0 || h == 0 {
        return Err("Reference image has zero width or height".to_string());
    }
    if w > MAX_KERNEL_PNG_DIM
        || h > MAX_KERNEL_PNG_DIM
        || (w as u64) * (h as u64) > MAX_KERNEL_PNG_PIXELS
    {
        return Err(format!(
            "Reference image {}x{} is too large (max {} px per side, 40 MP total)",
            w, h, MAX_KERNEL_PNG_DIM
        ));
    }
    let channels: usize = match ctype {
        0 => 1,
        2 => 3,
        3 => 1,
        4 => 2,
        6 => 4,
        _ => return Err(bad("unknown color type")),
    };
    let depth_ok = match ctype {
        0 => matches!(depth, 1 | 2 | 4 | 8 | 16),
        3 => matches!(depth, 1 | 2 | 4 | 8),
        _ => matches!(depth, 8 | 16),
    };
    if !depth_ok {
        return Err(bad("invalid bit depth for color type"));
    }
    if ctype == 3 && plte.is_empty() {
        return Err(bad("palette image without PLTE"));
    }
    if interlace > 1 {
        return Err(bad("unknown interlace method"));
    }
    let (wu, hu) = (w as usize, h as usize);
    let bits_pp = channels * depth as usize;
    let bpp = bits_pp.div_ceil(8).max(1);
    let passes: &[(usize, usize, usize, usize)] = if interlace == 1 {
        &[
            (0, 0, 8, 8),
            (4, 0, 8, 8),
            (0, 4, 4, 8),
            (2, 0, 4, 4),
            (0, 2, 2, 4),
            (1, 0, 2, 2),
            (0, 1, 1, 2),
        ]
    } else {
        &[(0, 0, 1, 1)]
    };
    let pass_dims: Vec<(usize, usize)> = passes
        .iter()
        .map(|&(x0, y0, dx, dy)| {
            let pw = if wu > x0 { (wu - x0).div_ceil(dx) } else { 0 };
            let ph = if hu > y0 { (hu - y0).div_ceil(dy) } else { 0 };
            (pw, ph)
        })
        .collect();
    let expected: usize = pass_dims
        .iter()
        .filter(|(pw, ph)| *pw > 0 && *ph > 0)
        .map(|&(pw, ph)| ph * (1 + (pw * bits_pp).div_ceil(8)))
        .sum();
    let raw = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&idat, expected + 4096)
        .map_err(|_| bad("corrupt or oversized zlib stream"))?;
    if raw.len() < expected {
        return Err(bad("image data is truncated"));
    }

    let max_v = (1u32 << depth) - 1;
    let mut out = vec![0u8; wu * hu * 4];
    let mut off = 0usize;
    for (pi, &(x0, y0, dx, dy)) in passes.iter().enumerate() {
        let (pw, ph) = pass_dims[pi];
        if pw == 0 || ph == 0 {
            continue;
        }
        let row_len = (pw * bits_pp).div_ceil(8);
        let mut prev = vec![0u8; row_len];
        let mut cur = vec![0u8; row_len];
        for ry in 0..ph {
            let ft = raw[off];
            cur.copy_from_slice(&raw[off + 1..off + 1 + row_len]);
            off += 1 + row_len;
            unfilter_png_row(ft, &mut cur, &prev, bpp).map_err(|e| bad(&e))?;
            for rx in 0..pw {
                let px = convert_png_pixel(&cur, rx, ctype, depth, channels, max_v, &plte, &trns);
                let (x, y) = (x0 + rx * dx, y0 + ry * dy);
                let o = (y * wu + x) * 4;
                out[o..o + 4].copy_from_slice(&px);
            }
            std::mem::swap(&mut prev, &mut cur);
        }
    }
    Ok((w, h, out))
}

fn unfilter_png_row(ft: u8, cur: &mut [u8], prev: &[u8], bpp: usize) -> Result<(), String> {
    match ft {
        0 => {}
        1 => {
            for i in bpp..cur.len() {
                cur[i] = cur[i].wrapping_add(cur[i - bpp]);
            }
        }
        2 => {
            for i in 0..cur.len() {
                cur[i] = cur[i].wrapping_add(prev[i]);
            }
        }
        3 => {
            for i in 0..cur.len() {
                let a = if i >= bpp { cur[i - bpp] as u16 } else { 0 };
                cur[i] = cur[i].wrapping_add(((a + prev[i] as u16) / 2) as u8);
            }
        }
        4 => {
            for i in 0..cur.len() {
                let a = if i >= bpp { cur[i - bpp] as i16 } else { 0 };
                let b = prev[i] as i16;
                let c = if i >= bpp { prev[i - bpp] as i16 } else { 0 };
                let p = a + b - c;
                let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
                let pred = if pa <= pb && pa <= pc {
                    a
                } else if pb <= pc {
                    b
                } else {
                    c
                };
                cur[i] = cur[i].wrapping_add(pred as u8);
            }
        }
        _ => return Err(format!("unknown filter type {}", ft)),
    }
    Ok(())
}

#[inline]
fn read_png_sample(row: &[u8], idx: usize, depth: u8) -> u32 {
    match depth {
        8 => row[idx] as u32,
        16 => ((row[idx * 2] as u32) << 8) | row[idx * 2 + 1] as u32,
        _ => {
            let bit = idx * depth as usize;
            let byte = row[bit / 8];
            let shift = 8 - depth as usize - (bit % 8);
            ((byte >> shift) as u32) & ((1u32 << depth) - 1)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn convert_png_pixel(
    row: &[u8],
    x: usize,
    ctype: u8,
    depth: u8,
    channels: usize,
    max_v: u32,
    plte: &[[u8; 3]],
    trns: &[u8],
) -> [u8; 4] {
    let to8 = |v: u32| -> u8 {
        if depth == 16 {
            (v >> 8) as u8
        } else if depth == 8 {
            v as u8
        } else {
            ((v * 255 + max_v / 2) / max_v) as u8
        }
    };
    let base = x * channels;
    match ctype {
        0 => {
            let v = read_png_sample(row, base, depth);
            let key = (trns.len() >= 2).then(|| u16::from_be_bytes([trns[0], trns[1]]) as u32);
            let g = to8(v);
            [g, g, g, if key == Some(v) { 0 } else { 255 }]
        }
        2 => {
            let (r, g, b) = (
                read_png_sample(row, base, depth),
                read_png_sample(row, base + 1, depth),
                read_png_sample(row, base + 2, depth),
            );
            let keyed = trns.len() >= 6
                && r == u16::from_be_bytes([trns[0], trns[1]]) as u32
                && g == u16::from_be_bytes([trns[2], trns[3]]) as u32
                && b == u16::from_be_bytes([trns[4], trns[5]]) as u32;
            [to8(r), to8(g), to8(b), if keyed { 0 } else { 255 }]
        }
        3 => {
            let i = read_png_sample(row, base, depth) as usize;
            let c = plte.get(i).copied().unwrap_or([0, 0, 0]);
            [c[0], c[1], c[2], trns.get(i).copied().unwrap_or(255)]
        }
        4 => {
            let g = to8(read_png_sample(row, base, depth));
            [g, g, g, to8(read_png_sample(row, base + 1, depth))]
        }
        _ => [
            to8(read_png_sample(row, base, depth)),
            to8(read_png_sample(row, base + 1, depth)),
            to8(read_png_sample(row, base + 2, depth)),
            to8(read_png_sample(row, base + 3, depth)),
        ],
    }
}

/// Encodes RGBA8 pixels into a compressed PNG at an explicit `miniz_oxide` level (`1..=9`),
/// automatically stripping opaque images to RGB8 (`colorType = 2`) or Gray8 (`colorType = 0`)
/// with 5-filter adaptive per-row prediction (lossless on decoded RGBA).
pub fn encode_png_rgba_level(
    width: u32,
    height: u32,
    rgba: &[u8],
    level: u8,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("PNG dimensions must be >= 1x1".to_string());
    }
    let w = width as usize;
    let h = height as usize;
    let rgba_row = w.checked_mul(4).ok_or("PNG width overflow")?;
    let needed = rgba_row.checked_mul(h).ok_or("PNG size overflow")?;
    if rgba.len() < needed {
        return Err(format!(
            "RGBA buffer too small for {}x{} PNG ({} < {})",
            w,
            h,
            rgba.len(),
            needed
        ));
    }
    let src_rgba = &rgba[..needed];
    let mut all_opaque = true;
    let mut all_gray = true;
    for px in src_rgba.chunks_exact(4) {
        if px[3] != 255 {
            all_opaque = false;
            all_gray = false;
            break;
        }
        if all_gray && (px[0] != px[1] || px[1] != px[2]) {
            all_gray = false;
        }
    }
    let (color_type, bpp): (u8, usize) = if all_gray {
        (0, 1)
    } else if all_opaque {
        (2, 3)
    } else {
        (6, 4)
    };
    let row_bytes = w * bpp;
    let packed_buf: Vec<u8>;
    let pixels: &[u8] = if bpp == 4 {
        src_rgba
    } else if bpp == 3 {
        let mut buf = Vec::with_capacity(row_bytes * h);
        for px in src_rgba.chunks_exact(4) {
            buf.extend_from_slice(&px[0..3]);
        }
        packed_buf = buf;
        &packed_buf
    } else {
        let mut buf = Vec::with_capacity(row_bytes * h);
        for px in src_rgba.chunks_exact(4) {
            buf.push(px[0]);
        }
        packed_buf = buf;
        &packed_buf
    };
    let mut raw = Vec::with_capacity(h * (1 + row_bytes));
    let mut cand = vec![0u8; row_bytes];
    let mut best = vec![0u8; row_bytes];
    for y in 0..h {
        let cur = &pixels[y * row_bytes..(y + 1) * row_bytes];
        let prev = if y > 0 { Some(&pixels[(y - 1) * row_bytes..y * row_bytes]) } else { None };
        let mut best_ft = 0u8;
        let mut best_score = u64::MAX;
        for ft in 0u8..5 {
            // On row 0, Up == None and Paeth == Sub; Avg (a / 2) remains distinct.
            if prev.is_none() && (ft == 2 || ft == 4) {
                continue;
            }
            let mut score = 0u64;
            for i in 0..row_bytes {
                let a = if i >= bpp { cur[i - bpp] as i16 } else { 0 };
                let b = prev.map(|p| p[i] as i16).unwrap_or(0);
                let c = if i >= bpp { prev.map(|p| p[i - bpp] as i16).unwrap_or(0) } else { 0 };
                let pred = match ft {
                    0 => 0,
                    1 => a,
                    2 => b,
                    3 => (a + b) / 2,
                    _ => {
                        let pp = a + b - c;
                        let (pa, pb, pc) = ((pp - a).abs(), (pp - b).abs(), (pp - c).abs());
                        if pa <= pb && pa <= pc {
                            a
                        } else if pb <= pc {
                            b
                        } else {
                            c
                        }
                    }
                };
                let v = (cur[i] as i16 - pred) as u8;
                cand[i] = v;
                score += (v as i8).unsigned_abs() as u64;
            }
            if score < best_score {
                best_score = score;
                best_ft = ft;
                best.copy_from_slice(&cand);
            }
        }
        raw.push(best_ft);
        raw.extend_from_slice(&best);
    }
    let zlib = miniz_oxide::deflate::compress_to_vec_zlib(&raw, level.clamp(1, 9));

    let mut png = Vec::with_capacity(64 + zlib.len());
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let write_chunk = |out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]| {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let crc_start = out.len();
        out.extend_from_slice(chunk_type);
        out.extend_from_slice(data);
        let crc = calculate_crc32(&out[crc_start..]);
        out.extend_from_slice(&crc.to_be_bytes());
    };
    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&height.to_be_bytes());
    ihdr[8] = 8;
    ihdr[9] = color_type;
    write_chunk(&mut png, b"IHDR", &ihdr);
    write_chunk(&mut png, b"IDAT", &zlib);
    write_chunk(&mut png, b"IEND", &[]);
    Ok(png)
}

/// Inspects PNG IHDR + chunks: returns `(color_type, is_stored_deflate, has_preserved_chunk)` for
/// 8-bit non-interlaced PNGs (color types 0, 2, 6) with valid standard zlib header (no FDICT).
fn inspect_png8(png: &[u8]) -> Option<(u8, bool, bool)> {
    if png.len() < 33
        || &png[0..8] != b"\x89PNG\r\n\x1a\n"
        || png[8..12] != 13u32.to_be_bytes()
        || &png[12..16] != b"IHDR"
    {
        return None;
    }
    let ct = png[25];
    if png[24] != 8 || !matches!(ct, 0 | 2 | 6) || png[26] != 0 || png[27] != 0 || png[28] != 0 {
        return None;
    }
    let mut pos = 8usize;
    let mut z3 = [0u8; 3];
    let mut z3_len = 0usize;
    let mut has_preserved = false;
    while pos + 12 <= png.len() {
        let len = u32::from_be_bytes([png[pos], png[pos + 1], png[pos + 2], png[pos + 3]]) as usize;
        let ctype = &png[pos + 4..pos + 8];
        let next = pos.checked_add(12)?.checked_add(len)?;
        if next > png.len() {
            return None;
        }
        if matches!(
            ctype,
            b"iCCP" | b"cHRM" | b"gAMA" | b"cICP" | b"mDCV" | b"cLLI" | b"acTL" | b"sBIT"
        ) {
            has_preserved = true;
        } else if ctype == b"IDAT" && z3_len < 3 && len > 0 {
            let take = (3 - z3_len).min(len);
            z3[z3_len..z3_len + take].copy_from_slice(&png[pos + 8..pos + 8 + take]);
            z3_len += take;
        } else if ctype == b"IEND" {
            break;
        }
        pos = next;
    }
    if z3_len < 3
        || (z3[0] & 0x0f) != 8
        || !u16::from_be_bytes([z3[0], z3[1]]).is_multiple_of(31)
        || (z3[1] & 0x20) != 0
    {
        return None;
    }
    Some((ct, (z3[2] >> 1) & 3 == 0, has_preserved))
}

/// Re-encodes an 8-bit RGBA PNG whose zlib stream starts with a stored (uncompressed) DEFLATE
/// block with opaque RGB8/Gray8 stripping, adaptive filtering, and DEFLATE. Returns `None` when
/// already compressed, not 8-bit RGBA, carries color-profile/HDR/APNG chunks, or would not shrink.
pub fn recompress_stored_png(png: &[u8]) -> Option<Vec<u8>> {
    let (ct, is_stored, has_preserved) = inspect_png8(png)?;
    if ct != 6 || !is_stored || has_preserved {
        return None;
    }
    let (w, h, rgba) = decode_png_rgba(png).ok()?;
    let out = encode_png_rgba_level(w, h, &rgba, TEXTURE_PNG_LEVEL).ok()?;
    (out.len() < png.len()).then_some(out)
}

/// Losslessly optimizes an 8-bit non-interlaced PNG for GLB/USDZ embedding: recompresses stored
/// DEFLATE streams, strips opaque RGBA (`colorType = 6`) to RGB8 (`2`) or Gray8 (`0`), strips
/// opaque grayscale RGB8 (`2`) to Gray8 (`0`), and re-deflates at `level` (e.g. `9` under
/// `--compress`). Preserves PNGs with color-profile/HDR/APNG/sBIT chunks (`iCCP`/`cHRM`/`gAMA`/
/// `cICP`/`mDCV`/`cLLI`/`acTL`/`sBIT`) and returns `None` unless the output is strictly smaller.
pub fn optimize_png_level(png: &[u8], level: u8) -> Option<Vec<u8>> {
    let (ct, is_stored, has_preserved) = inspect_png8(png)?;
    if has_preserved {
        return None;
    }
    let level = level.clamp(1, 9);
    // Fast-path skip already-compressed Gray8 unless caller asked for max compression.
    if !is_stored && ct == 0 && level < 9 {
        return None;
    }
    let (w, h, rgba) = decode_png_rgba(png).ok()?;
    let can_strip = (ct == 6 && rgba.chunks_exact(4).all(|p| p[3] == 255))
        || (ct == 2 && rgba.chunks_exact(4).all(|p| p[3] == 255 && p[0] == p[1] && p[1] == p[2]));
    if !is_stored && !can_strip && level < 9 {
        return None;
    }
    let out = encode_png_rgba_level(w, h, &rgba, level).ok()?;
    (out.len() < png.len()).then_some(out)
}

thread_local! {
    static PNG_URI_CACHE: RefCell<Vec<((u64, usize), Arc<str>, Arc<str>)>> = const { RefCell::new(Vec::new()) };
}
const PNG_URI_CACHE_ENTRIES: usize = 24;

/// [`optimize_png_level`] (at [`TEXTURE_PNG_LEVEL`]) for a `data:image/png;base64,...` URI (cached per thread).
pub fn compress_png_data_uri(uri: &str) -> Arc<str> {
    let Some(b64) = uri.strip_prefix("data:image/png;base64,") else {
        return Arc::from(uri);
    };
    let id = (fnv1a64(uri.as_bytes()), uri.len());
    if let Some(hit) = PNG_URI_CACHE.with(|c| {
        c.borrow()
            .iter()
            .find(|(k, orig, _)| *k == id && orig.as_ref() == uri)
            .map(|(_, _, v)| v.clone())
    }) {
        return hit;
    }
    let key: Arc<str> = Arc::from(uri);
    let out: Arc<str> = decode_base64_str(b64, 17 * 1024 * 1024)
        .and_then(|png| optimize_png_level(&png, TEXTURE_PNG_LEVEL))
        .map(|png| Arc::from(format!("data:image/png;base64,{}", encode_base64(&png))))
        .unwrap_or_else(|| key.clone());
    PNG_URI_CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if c.len() >= PNG_URI_CACHE_ENTRIES {
            c.remove(0);
        }
        c.push((id, key, out.clone()));
    });
    out
}

/// Edge length of the normal / ORM maps derived from an `n x n` albedo.
pub fn derived_map_size(n: usize) -> usize {
    if n > MAX_DERIVED_MAP_SIZE && n.is_multiple_of(2) {
        n / 2
    } else {
        n
    }
}

/// Exact 2x2 box downsample of an even `n x n` RGBA8 image (`(a + b + c + d + 2) >> 2`).
pub fn box_downsample_2x(rgba: &[u8], n: usize) -> Vec<u8> {
    let m = n / 2;
    let mut out = vec![0u8; m * m * 4];
    for y in 0..m {
        for x in 0..m {
            let i0 = (2 * y * n + 2 * x) * 4;
            let i1 = i0 + n * 4;
            let o = (y * m + x) * 4;
            for c in 0..4 {
                let s = rgba[i0 + c] as u32
                    + rgba[i0 + 4 + c] as u32
                    + rgba[i1 + c] as u32
                    + rgba[i1 + 4 + c] as u32;
                out[o + c] = ((s + 2) >> 2) as u8;
            }
        }
    }
    out
}

#[inline]
fn clamp_unit(v: f64) -> f64 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Derives `(normal, orm)` RGBA8 maps from a seamless `n x n` sRGB albedo, matching the JS
/// kernels in `three-live/src/plugins/procedural.ts` bit-for-bit.
pub fn derive_texture_maps(
    albedo: &[u8],
    n: usize,
    normal_strength: f64,
    roughness: f64,
    metalness: f64,
) -> (Vec<u8>, Vec<u8>) {
    assert_eq!(albedo.len(), n * n * 4, "albedo must be n*n*4 bytes");
    if derived_map_size(n) != n {
        let half = box_downsample_2x(albedo, n);
        return derive_texture_maps(&half, n / 2, normal_strength, roughness, metalness);
    }
    let mut lum = vec![0i64; n * n];
    for (i, l) in lum.iter_mut().enumerate() {
        let o = i * 4;
        *l = 2126 * albedo[o] as i64 + 7152 * albedo[o + 1] as i64 + 722 * albedo[o + 2] as i64;
    }
    let r = 4usize.min(n.saturating_sub(1) / 2);
    let mut hsum = vec![0i64; n * n];
    for y in 0..n {
        for x in 0..n {
            let mut s = 0i64;
            for d in 0..=2 * r {
                s += lum[y * n + (x + n + d - r) % n];
            }
            hsum[y * n + x] = s;
        }
    }
    let taps = ((2 * r + 1) * (2 * r + 1)) as i64;
    let mut hp = vec![0i64; n * n];
    let (mut lo, mut hi) = (i64::MAX, i64::MIN);
    for y in 0..n {
        for x in 0..n {
            let mut s = 0i64;
            for d in 0..=2 * r {
                s += hsum[((y + n + d - r) % n) * n + x];
            }
            let v = taps * lum[y * n + x] - s;
            hp[y * n + x] = v;
            lo = lo.min(v);
            hi = hi.max(v);
        }
    }
    let range = hi - lo;
    let height: Vec<f64> =
        hp.iter().map(|&v| if range == 0 { 0.5 } else { (v - lo) as f64 / range as f64 }).collect();
    let ns = if normal_strength.is_finite() { normal_strength.clamp(0.0, 8.0) } else { 1.0 };
    let normal = height_to_normal(&height, n, ns);
    let rough = clamp_unit(roughness);
    let metal = unit_to_byte(clamp_unit(metalness));
    let mut orm = vec![0u8; n * n * 4];
    for (i, h) in height.iter().enumerate() {
        let o = i * 4;
        orm[o] = 255;
        orm[o + 1] = unit_to_byte(rough + 0.35 * (0.5 - h));
        orm[o + 2] = metal;
        orm[o + 3] = 255;
    }
    (normal, orm)
}

/// Seam-blends an `n x n` RGBA8 image across opposite wrap edges (`n / 8` band).
pub fn seam_blend(rgba: &[u8], n: usize) -> Vec<u8> {
    let band = (n / 8).max(1) as f64;
    let half = n / 2;
    let smooth = |t: f64| {
        let t = t.clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    };
    let mut out = vec![0u8; n * n * 4];
    for y in 0..n {
        let dy = (y.min(n - 1 - y) as f64 + 0.5) / band;
        for x in 0..n {
            let dx = (x.min(n - 1 - x) as f64 + 0.5) / band;
            let w = 1.0 - smooth(dx.min(dy));
            let o = (y * n + x) * 4;
            let s = (((y + half) % n) * n + (x + half) % n) * 4;
            for c in 0..3 {
                let a = rgba[o + c] as f64;
                let b = rgba[s + c] as f64;
                out[o + c] = (a + (b - a) * w + 0.5).floor().clamp(0.0, 255.0) as u8;
            }
            out[o + 3] = 255;
        }
    }
    out
}

// =============================================================================================
// C-ABI Types, Ownership-Tracked Buffer Allocator, and Table Descriptors
// =============================================================================================

/// Borrowed byte slice passed into a C-ABI kernel.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct ThreeLiveKernelSlice {
    pub data: *const u8,
    pub len: usize,
}

impl ThreeLiveKernelSlice {
    /// Converts into a safe Rust byte slice (empty when `len == 0`, `data.is_null()`, or
    /// `len > isize::MAX as usize`). Prefer [`Self::as_bytes_capped`] in FFI entrypoints.
    ///
    /// # Safety
    /// When `0 < len <= isize::MAX as usize` and `!data.is_null()`, `data` must point to `len`
    /// readable bytes.
    #[inline]
    pub unsafe fn as_bytes<'a>(&self) -> &'a [u8] {
        if self.len == 0 || self.data.is_null() || self.len > isize::MAX as usize {
            &[]
        } else {
            std::slice::from_raw_parts(self.data, self.len)
        }
    }

    /// Validates `len <= max_bytes` (and `len <= isize::MAX`) **before** forming a Rust slice.
    ///
    /// # Safety
    /// When `0 < len <= max_bytes` and `!data.is_null()`, `data` must point to `len` readable
    /// bytes.
    #[inline]
    pub unsafe fn as_bytes_capped<'a>(&self, max_bytes: usize) -> Result<&'a [u8], u32> {
        if self.len == 0 || self.data.is_null() {
            return Ok(&[]);
        }
        if self.len > max_bytes || self.len > isize::MAX as usize {
            return Err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        Ok(std::slice::from_raw_parts(self.data, self.len))
    }
}

/// Owned byte buffer returned by a C-ABI kernel. Free with [`three_live_kernel_free`].
#[repr(C)]
#[derive(Debug)]
pub struct ThreeLiveKernelBuffer {
    pub data: *mut u8,
    pub len: usize,
    pub capacity: usize,
    pub status: u32,
}

impl ThreeLiveKernelBuffer {
    #[inline]
    pub fn empty_ok() -> Self {
        Self { data: std::ptr::null_mut(), len: 0, capacity: 0, status: THREE_LIVE_KERNEL_OK }
    }

    #[inline]
    pub fn err(status: u32) -> Self {
        Self { data: std::ptr::null_mut(), len: 0, capacity: 0, status }
    }

    pub fn from_vec(bytes: Vec<u8>) -> Self {
        if bytes.is_empty() {
            return Self::empty_ok();
        }
        let boxed = bytes.into_boxed_slice();
        let len = boxed.len();
        let ptr = Box::into_raw(boxed) as *mut u8;
        register_kernel_alloc(ptr, len);
        Self { data: ptr, len, capacity: len, status: THREE_LIVE_KERNEL_OK }
    }
}

static KERNEL_ALLOCATIONS: OnceLock<Mutex<HashMap<usize, usize>>> = OnceLock::new();

fn lock_kernel_allocs() -> std::sync::MutexGuard<'static, HashMap<usize, usize>> {
    KERNEL_ALLOCATIONS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn register_kernel_alloc(ptr: *mut u8, cap: usize) {
    lock_kernel_allocs().insert(ptr as usize, cap);
}

fn unregister_kernel_alloc(ptr: *mut u8) -> Option<usize> {
    lock_kernel_allocs().remove(&(ptr as usize))
}

/// Generic C-ABI invoke function signature.
pub type ThreeLiveKernelInvokeFn = unsafe extern "C" fn(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer;

/// Static C-ABI descriptor entry returned by [`three_live_kernels_table`].
#[repr(C)]
pub struct ThreeLiveKernelDescriptor {
    pub kernel_id: u32,
    pub name: *const c_char,
    pub js_global_name: *const c_char,
    pub signature: *const c_char,
    pub fn_ptr: *const c_void,
    pub invoke: ThreeLiveKernelInvokeFn,
}

unsafe impl Sync for ThreeLiveKernelDescriptor {}

/// Frees a buffer returned by any `three_live_kernel_*` function.
///
/// # Safety
/// `data` must be `NULL` or a pointer returned by a `three_live_kernel_*` function.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_free(data: *mut u8, _capacity: usize) {
    if data.is_null() {
        return;
    }
    let _ = std::panic::catch_unwind(|| {
        if let Some(alloc_len) = unregister_kernel_alloc(data) {
            let _ = Box::from_raw(std::ptr::slice_from_raw_parts_mut(data, alloc_len));
        }
    });
}

/// Returns [`THREE_LIVE_KERNELS_ABI_VERSION`] (`1`).
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernels_abi_version() -> u32 {
    THREE_LIVE_KERNELS_ABI_VERSION
}

// =============================================================================================
// Binary Packing Helpers
// =============================================================================================

fn pack_geometry(geo: &NativeGeometry) -> ThreeLiveKernelBuffer {
    let pos_len = geo.positions.len();
    let norm_len = geo.normals.len();
    let uv_len = geo.uvs.len();
    let idx_len = geo.indices.len();
    let total_bytes = 16 + (pos_len + norm_len + uv_len + idx_len) * 4;
    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(&(pos_len as u32).to_ne_bytes());
    out.extend_from_slice(&(norm_len as u32).to_ne_bytes());
    out.extend_from_slice(&(uv_len as u32).to_ne_bytes());
    out.extend_from_slice(&(idx_len as u32).to_ne_bytes());
    for &v in &geo.positions {
        out.extend_from_slice(&v.to_ne_bytes());
    }
    for &v in &geo.normals {
        out.extend_from_slice(&v.to_ne_bytes());
    }
    for &v in &geo.uvs {
        out.extend_from_slice(&v.to_ne_bytes());
    }
    for &v in &geo.indices {
        out.extend_from_slice(&v.to_ne_bytes());
    }
    ThreeLiveKernelBuffer::from_vec(out)
}

fn bytes_to_f32_vec(bytes: &[u8]) -> Vec<f32> {
    bytes.as_chunks::<4>().0.iter().map(|c| f32::from_ne_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn bytes_to_u32_vec(bytes: &[u8]) -> Vec<u32> {
    bytes.as_chunks::<4>().0.iter().map(|c| u32::from_ne_bytes([c[0], c[1], c[2], c[3]])).collect()
}

#[inline]
unsafe fn scalar_at_raw(ptr: *const f64, count: usize, idx: usize, default: f64) -> f64 {
    if ptr.is_null() || idx >= count || idx > isize::MAX as usize / std::mem::size_of::<f64>() {
        return default;
    }
    let v = ptr.add(idx).read_unaligned();
    if v.is_nan() {
        default
    } else {
        v
    }
}

#[inline]
unsafe fn slice_at_raw(
    ptr: *const ThreeLiveKernelSlice,
    count: usize,
    idx: usize,
) -> ThreeLiveKernelSlice {
    if ptr.is_null()
        || idx >= count
        || idx > isize::MAX as usize / std::mem::size_of::<ThreeLiveKernelSlice>()
    {
        return ThreeLiveKernelSlice { data: std::ptr::null(), len: 0 };
    }
    ptr.add(idx).read_unaligned()
}

fn catch_kernel<F: FnOnce() -> ThreeLiveKernelBuffer>(f: F) -> ThreeLiveKernelBuffer {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f))
        .unwrap_or_else(|_| ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_INTERNAL))
}

// =============================================================================================
// Typed C-ABI Kernel Implementations
// =============================================================================================

#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_box(
    width: f32,
    height: f32,
    depth: f32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| pack_geometry(&generate_box(width, height, depth)))
}

#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_plane(
    width: f32,
    height: f32,
    width_segments: u32,
    height_segments: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let ws = (width_segments as usize).clamp(1, 2048);
        let hs = (height_segments as usize).clamp(1, 2048);
        if (ws + 1) * (hs + 1) > SECURITY_3D_MAX_VERTICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        pack_geometry(&generate_plane(width, height, ws, hs))
    })
}

#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_sphere(
    radius: f32,
    width_segments: u32,
    height_segments: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let ws = (width_segments as usize).clamp(3, 2048);
        let hs = (height_segments as usize).clamp(2, 2048);
        if (ws + 1) * (hs + 1) > SECURITY_3D_MAX_VERTICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        pack_geometry(&generate_sphere(radius, ws, hs))
    })
}

#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_cylinder(
    radius_top: f32,
    radius_bottom: f32,
    height: f32,
    radial_segments: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let rs = (radial_segments as usize).clamp(3, 2048);
        if (rs + 1) * 2 > SECURITY_3D_MAX_VERTICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        pack_geometry(&generate_cylinder(radius_top, radius_bottom, height, rs))
    })
}

#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_torus(
    radius: f32,
    tube: f32,
    radial_segments: u32,
    tubular_segments: u32,
    arc: f32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let rs = (radial_segments as usize).clamp(3, 2048);
        let ts = (tubular_segments as usize).clamp(3, 2048);
        if (rs + 1) * (ts + 1) > SECURITY_3D_MAX_VERTICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        pack_geometry(&generate_torus(radius, tube, rs, ts, arc))
    })
}

#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_torus_knot(
    radius: f32,
    tube: f32,
    tubular_segments: u32,
    radial_segments: u32,
    p: f32,
    q: f32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let ts = (tubular_segments as usize).clamp(3, 2048);
        let rs = (radial_segments as usize).clamp(3, 2048);
        if (ts + 1) * (rs + 1) > SECURITY_3D_MAX_VERTICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        pack_geometry(&generate_torus_knot(radius, tube, ts, rs, p, q))
    })
}

/// # Safety
/// `positions_f32` and `indices_u32` must reference valid memory when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_compute_vertex_normals(
    positions_f32: ThreeLiveKernelSlice,
    indices_u32: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let pos_bytes = match positions_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let idx_bytes = match indices_u32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let positions = bytes_to_f32_vec(pos_bytes);
        let vert_count = positions.len() / 3;
        if vert_count == 0 {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        if vert_count > SECURITY_3D_MAX_VERTICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        let indices_opt =
            if idx_bytes.is_empty() { None } else { Some(bytes_to_u32_vec(idx_bytes)) };
        let normals = compute_vertex_normals_slice(&positions, indices_opt.as_deref());
        let mut out = Vec::with_capacity(normals.len() * 4);
        for &n in &normals {
            out.extend_from_slice(&n.to_ne_bytes());
        }
        ThreeLiveKernelBuffer::from_vec(out)
    })
}

/// # Safety
/// All non-empty `ThreeLiveKernelSlice` arguments must point to valid memory.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_csg_boolean(
    pos_a: ThreeLiveKernelSlice,
    norm_a: ThreeLiveKernelSlice,
    uv_a: ThreeLiveKernelSlice,
    idx_a: ThreeLiveKernelSlice,
    mat_a: ThreeLiveKernelSlice,
    pos_b: ThreeLiveKernelSlice,
    norm_b: ThreeLiveKernelSlice,
    uv_b: ThreeLiveKernelSlice,
    idx_b: ThreeLiveKernelSlice,
    mat_b: ThreeLiveKernelSlice,
    op_code: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let pa = match pos_a.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let pb = match pos_b.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        if pa.is_empty() || pb.is_empty() {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_INVALID_ARG);
        }
        let na = match norm_a.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let ua = match uv_a.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let ia = match idx_a.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let ma = match mat_a.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let nb = match norm_b.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let ub = match uv_b.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let ib = match idx_b.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let mb = match mat_b.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };

        let pos_a_v = bytes_to_f32_vec(pa);
        let norm_a_v = (!na.is_empty()).then(|| bytes_to_f32_vec(na));
        let uv_a_v = (!ua.is_empty()).then(|| bytes_to_f32_vec(ua));
        let idx_a_v = (!ia.is_empty()).then(|| bytes_to_u32_vec(ia));
        let mat_a_v = (!ma.is_empty()).then(|| bytes_to_f32_vec(ma));

        let pos_b_v = bytes_to_f32_vec(pb);
        let norm_b_v = (!nb.is_empty()).then(|| bytes_to_f32_vec(nb));
        let uv_b_v = (!ub.is_empty()).then(|| bytes_to_f32_vec(ub));
        let idx_b_v = (!ib.is_empty()).then(|| bytes_to_u32_vec(ib));
        let mat_b_v = (!mb.is_empty()).then(|| bytes_to_f32_vec(mb));

        let polys_a = buffers_to_csg_polygons(
            &pos_a_v,
            norm_a_v.as_deref(),
            uv_a_v.as_deref(),
            idx_a_v.as_deref(),
            mat_a_v.as_deref(),
        );
        let polys_b = buffers_to_csg_polygons(
            &pos_b_v,
            norm_b_v.as_deref(),
            uv_b_v.as_deref(),
            idx_b_v.as_deref(),
            mat_b_v.as_deref(),
        );

        if polys_a.len() + polys_b.len() > SECURITY_3D_MAX_VERTICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        let result_polys = evaluate_csg(&polys_a, &polys_b, op_code);
        let geo = csg_polygons_to_geometry(&result_polys);
        if geo.positions.len() / 3 > SECURITY_3D_MAX_VERTICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        pack_geometry(&geo)
    })
}

/// # Safety
/// `numbers_f64` must reference valid `f64` bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_f32_array(
    numbers_f64: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let max_bytes = (SECURITY_3D_MAX_VERTICES * 16 * 8).min(SECURITY_3D_MAX_HEAP_BYTES);
        let bytes = match numbers_f64.as_bytes_capped(max_bytes) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let count = bytes.len() / 8;
        if count > SECURITY_3D_MAX_VERTICES * 16 {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        let mut out = Vec::with_capacity(count * 4);
        for c in bytes.as_chunks::<8>().0 {
            let v = f64::from_ne_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]) as f32;
            out.extend_from_slice(&v.to_ne_bytes());
        }
        ThreeLiveKernelBuffer::from_vec(out)
    })
}

/// # Safety
/// `numbers_f64` must reference valid `f64` bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_index_array(
    numbers_f64: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match numbers_f64.as_bytes_capped(SECURITY_3D_MAX_INDICES * 8) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let count = bytes.len() / 8;
        if count > SECURITY_3D_MAX_INDICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        let mut vals = Vec::with_capacity(count);
        let mut max_idx = 0u32;
        for c in bytes.as_chunks::<8>().0 {
            let v = f64::from_ne_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]) as u32;
            if v > max_idx {
                max_idx = v;
            }
            vals.push(v);
        }
        if max_idx > 65535 {
            let mut out = Vec::with_capacity(4 + vals.len() * 4);
            out.extend_from_slice(&[1u8, 0, 0, 0]);
            for &v in &vals {
                out.extend_from_slice(&v.to_ne_bytes());
            }
            ThreeLiveKernelBuffer::from_vec(out)
        } else {
            let mut out = Vec::with_capacity(4 + vals.len() * 2);
            out.extend_from_slice(&[0u8, 0, 0, 0]);
            for &v in &vals {
                out.extend_from_slice(&(v as u16).to_ne_bytes());
            }
            ThreeLiveKernelBuffer::from_vec(out)
        }
    })
}

#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_material_preset(
    kind: u32,
    size: u32,
    scale: i64,
    seed: u32,
    r: f64,
    g: f64,
    b: f64,
    r2: f64,
    g2: f64,
    b2: f64,
    roughness: f64,
    normal_strength: f64,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        if kind as usize >= MATERIAL_PRESETS.len()
            || !(4..=512).contains(&size)
            || !(1..=256).contains(&scale)
            || [r, g, b, r2, g2, b2, roughness, normal_strength].iter().any(|v| !v.is_finite())
        {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        let p = PresetParams {
            kind,
            size: size as usize,
            scale,
            seed,
            color: [r, g, b],
            color2: [r2, g2, b2],
            roughness,
            normal_strength,
        };
        let maps = generate_material_preset(&p);
        let map_len = maps.albedo.len();
        let mut out = Vec::with_capacity(4 + map_len * 3);
        out.extend_from_slice(&(map_len as u32).to_ne_bytes());
        out.extend_from_slice(&maps.albedo);
        out.extend_from_slice(&maps.normal);
        out.extend_from_slice(&maps.orm);
        ThreeLiveKernelBuffer::from_vec(out)
    })
}

#[allow(clippy::too_many_arguments)]
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_material_preset_ext(
    kind: u32,
    size: u32,
    scale: i64,
    seed: u32,
    r: f64,
    g: f64,
    b: f64,
    r2: f64,
    g2: f64,
    b2: f64,
    roughness: f64,
    normal_strength: f64,
    butt_joints: i64,
    board_aspect: f64,
    grain: u32,
    waviness: f64,
    grout_width: f64,
    bevel: f64,
    variation: f64,
    weave: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        if kind as usize >= MATERIAL_PRESETS.len()
            || !(4..=512).contains(&size)
            || !(1..=256).contains(&scale)
            || !(0..=16).contains(&butt_joints)
            || grain > 1
            || weave > 2
            || [
                r,
                g,
                b,
                r2,
                g2,
                b2,
                roughness,
                normal_strength,
                board_aspect,
                waviness,
                grout_width,
                bevel,
                variation,
            ]
            .iter()
            .any(|v| !v.is_finite())
            || !(0.125..=16.0).contains(&board_aspect)
            || !(0.0..=1.0).contains(&waviness)
            || !(0.005..=0.25).contains(&grout_width)
            || !(0.0..=1.0).contains(&bevel)
            || !(0.0..=1.0).contains(&variation)
        {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        let p = PresetParams {
            kind,
            size: size as usize,
            scale,
            seed,
            color: [r, g, b],
            color2: [r2, g2, b2],
            roughness,
            normal_strength,
        };
        let opts = PresetOptions {
            butt_joints,
            board_aspect,
            grain: grain as u8,
            waviness,
            grout_width,
            bevel,
            variation,
            weave: weave as u8,
        };
        let maps = generate_material_preset_with_preset_options(&p, &opts);
        let map_len = maps.albedo.len();
        let mut out = Vec::with_capacity(4 + map_len * 3);
        out.extend_from_slice(&(map_len as u32).to_ne_bytes());
        out.extend_from_slice(&maps.albedo);
        out.extend_from_slice(&maps.normal);
        out.extend_from_slice(&maps.orm);
        ThreeLiveKernelBuffer::from_vec(out)
    })
}

/// # Safety
/// `albedo_rgba` must reference valid RGBA8 bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_derive_texture_maps(
    albedo_rgba: ThreeLiveKernelSlice,
    size: u32,
    normal_strength: f64,
    roughness: f64,
    metalness: f64,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let n = size as usize;
        if !(4..=1024).contains(&n) {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        let Ok(albedo) = albedo_rgba.as_bytes_capped(n * n * 4) else {
            return ThreeLiveKernelBuffer::empty_ok();
        };
        if albedo.len() != n * n * 4 {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        let (normal, orm) = derive_texture_maps(albedo, n, normal_strength, roughness, metalness);
        let map_len = normal.len();
        let mut out = Vec::with_capacity(4 + map_len * 2);
        out.extend_from_slice(&(map_len as u32).to_ne_bytes());
        out.extend_from_slice(&normal);
        out.extend_from_slice(&orm);
        ThreeLiveKernelBuffer::from_vec(out)
    })
}

/// # Safety
/// `rgba` must reference valid RGBA8 bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_seam_blend(
    rgba: ThreeLiveKernelSlice,
    size: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let n = size as usize;
        if !(2..=2048).contains(&n) {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        let Ok(src) = rgba.as_bytes_capped(n * n * 4) else {
            return ThreeLiveKernelBuffer::empty_ok();
        };
        if src.len() != n * n * 4 {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        let blended = seam_blend(src, n);
        let mut out = Vec::with_capacity(1 + blended.len());
        out.push(1u8);
        out.extend_from_slice(&blended);
        ThreeLiveKernelBuffer::from_vec(out)
    })
}

/// # Safety
/// `bytes` must reference valid memory when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_crc32(bytes: ThreeLiveKernelSlice) -> u32 {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        bytes.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES).map(calculate_crc32).unwrap_or(0)
    }))
    .unwrap_or(0)
}

/// # Safety
/// `positions_f32` must reference valid `f32` bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_format_usda_points(
    positions_f32: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match positions_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let s = format_usda_points_from_bytes(bytes);
        ThreeLiveKernelBuffer::from_vec(s.into_bytes())
    })
}

/// # Safety
/// `uvs_f32` must reference valid `f32` bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_format_usda_uvs(
    uvs_f32: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match uvs_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let s = format_usda_uvs_from_bytes(bytes);
        ThreeLiveKernelBuffer::from_vec(s.into_bytes())
    })
}

/// # Safety
/// `ints_bytes` must reference valid integer bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_format_usda_ints(
    ints_bytes: ThreeLiveKernelSlice,
    is_u16: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match ints_bytes.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let s = format_usda_ints_from_bytes(bytes, is_u16 != 0);
        ThreeLiveKernelBuffer::from_vec(s.into_bytes())
    })
}

/// # Safety
/// `values_f32` must reference valid `f32` bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_format_usda_floats(
    values_f32: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match values_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let s = format_usda_floats_from_bytes(bytes);
        ThreeLiveKernelBuffer::from_vec(s.into_bytes())
    })
}

/// Builds a 64-byte aligned USDZ archive from packed entries:
/// `[count: u32][name_len: u32, name_utf8, data_len: u32, data_bytes]*` (little-endian `u32`).
///
/// # Safety
/// `packed_entries` must reference valid memory when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_build_usdz_zip(
    packed_entries: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let buf = match packed_entries.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        if buf.len() < 4 {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_INVALID_ARG);
        }
        let count = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
        if count > 1024 {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        let mut off = 4usize;
        let mut names = Vec::with_capacity(count);
        let mut payloads: Vec<&[u8]> = Vec::with_capacity(count);
        for _ in 0..count {
            if off + 4 > buf.len() {
                return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_INVALID_ARG);
            }
            let name_len =
                u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]]) as usize;
            off += 4;
            if off.checked_add(name_len).is_none_or(|e| e + 4 > buf.len()) {
                return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_INVALID_ARG);
            }
            let name = String::from_utf8_lossy(&buf[off..off + name_len]).into_owned();
            off += name_len;
            let data_len =
                u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]]) as usize;
            off += 4;
            if off.checked_add(data_len).is_none_or(|e| e > buf.len()) {
                return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_INVALID_ARG);
            }
            names.push(name);
            payloads.push(&buf[off..off + data_len]);
            off += data_len;
        }
        let refs: Vec<ZipEntryRef<'_>> = names
            .iter()
            .zip(payloads.iter())
            .map(|(n, d)| ZipEntryRef { filename: n.as_str(), data: *d })
            .collect();
        match try_build_usdz_zip_refs(&refs) {
            Ok(zip) => ThreeLiveKernelBuffer::from_vec(zip),
            Err(_) => ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED),
        }
    })
}

/// # Safety
/// `rgba` must reference valid RGBA8 bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_encode_rgba_png(
    rgba: ThreeLiveKernelSlice,
    src_w: u32,
    src_h: u32,
    flip_y: u32,
    is_linear: u32,
    max_dim: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match rgba.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let Some((uri, avg)) = encode_rgba_png_data_uri_impl(
            bytes,
            src_w as usize,
            src_h as usize,
            flip_y != 0,
            is_linear != 0,
            (max_dim as usize).clamp(1, 2048),
        ) else {
            return ThreeLiveKernelBuffer::empty_ok();
        };
        let mut out = Vec::with_capacity(32 + uri.len());
        for &c in &avg {
            out.extend_from_slice(&c.to_ne_bytes());
        }
        out.extend_from_slice(uri.as_bytes());
        ThreeLiveKernelBuffer::from_vec(out)
    })
}

/// # Safety
/// `uri_utf8` must reference valid UTF-8 bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_compress_png_uri(
    uri_utf8: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match uri_utf8.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let Ok(s) = std::str::from_utf8(bytes) else {
            return ThreeLiveKernelBuffer::from_vec(bytes.to_vec());
        };
        let compressed = compress_png_data_uri(s);
        ThreeLiveKernelBuffer::from_vec(compressed.as_bytes().to_vec())
    })
}

/// # Safety
/// `uri_utf8` must reference valid UTF-8 bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_decode_b64_image(
    uri_utf8: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match uri_utf8.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let Ok(s) = std::str::from_utf8(bytes) else {
            return ThreeLiveKernelBuffer::empty_ok();
        };
        let Some(decoded) = decode_b64_image_data_uri(s) else {
            return ThreeLiveKernelBuffer::empty_ok();
        };
        let mut out = Vec::with_capacity(1 + decoded.len());
        out.push(1u8);
        out.extend_from_slice(&decoded);
        ThreeLiveKernelBuffer::from_vec(out)
    })
}

/// # Safety
/// `png_bytes` must reference valid bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_decode_png(
    png_bytes: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match png_bytes.as_bytes_capped(MAX_KERNEL_PNG_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let Ok((w, h, rgba)) = decode_png_rgba(bytes) else {
            return ThreeLiveKernelBuffer::empty_ok();
        };
        let mut out = Vec::with_capacity(8 + rgba.len());
        out.extend_from_slice(&w.to_ne_bytes());
        out.extend_from_slice(&h.to_ne_bytes());
        out.extend_from_slice(&rgba);
        ThreeLiveKernelBuffer::from_vec(out)
    })
}

/// # Safety
/// `utf8_bytes` must reference valid bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_utf8_encode(
    utf8_bytes: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match utf8_bytes.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        ThreeLiveKernelBuffer::from_vec(bytes.to_vec())
    })
}

/// # Safety
/// `raw_bytes` must reference valid bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_utf8_decode(
    raw_bytes: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match raw_bytes.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let decoded = String::from_utf8_lossy(bytes).into_owned();
        ThreeLiveKernelBuffer::from_vec(decoded.into_bytes())
    })
}

/// Computes deterministic per-vertex ambient occlusion in `[0.0, 1.0]` for
/// `query_pos_f32` / `query_norm_f32` against world-space occluders
/// `(occ_pos_f32, occ_idx_u32)` via the shared flat-array 8-bin SAH BVH.
///
/// # Safety
/// All non-empty `ThreeLiveKernelSlice` arguments must point to valid memory.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_ao_bake(
    occ_pos_f32: ThreeLiveKernelSlice,
    occ_idx_u32: ThreeLiveKernelSlice,
    query_pos_f32: ThreeLiveKernelSlice,
    query_norm_f32: ThreeLiveKernelSlice,
    samples: u32,
    radius: f32,
    bias: f32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let occ_pos_bytes = match occ_pos_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let occ_idx_bytes = match occ_idx_u32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let query_pos_bytes = match query_pos_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let query_norm_bytes = match query_norm_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };

        let occ_pos = bytes_to_f32_vec(occ_pos_bytes);
        let occ_idx = bytes_to_u32_vec(occ_idx_bytes);
        let query_pos = bytes_to_f32_vec(query_pos_bytes);
        let query_norm = bytes_to_f32_vec(query_norm_bytes);

        let q_verts = (query_pos.len() / 3).min(query_norm.len() / 3);
        if q_verts == 0 {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        if q_verts > SECURITY_3D_MAX_VERTICES
            || occ_pos.len() / 3 > SECURITY_3D_MAX_VERTICES
            || occ_idx.len() > SECURITY_3D_MAX_INDICES
        {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }

        let eff_samples = samples.clamp(4, 128);
        let eff_radius = if radius.is_finite() { radius.clamp(0.05, 10.0) } else { 0.6 };
        let eff_bias = if bias.is_finite() { bias } else { (eff_radius * 0.01).max(0.002) };

        let ao = crate::ao_bake::compute_vertex_ao_native(
            &occ_pos,
            &occ_idx,
            &query_pos,
            &query_norm,
            eff_samples,
            eff_radius,
            eff_bias,
        );
        let mut out = Vec::with_capacity(ao.len() * 4);
        for &v in &ao {
            out.extend_from_slice(&v.to_ne_bytes());
        }
        ThreeLiveKernelBuffer::from_vec(out)
    })
}

/// Welds vertex colors across coplanar same-normal vertices and performs optional per-mesh
/// symmetric triangle-edge Laplacian smoothing (with post-smooth coplanar re-weld).
///
/// # Safety
/// All non-empty `ThreeLiveKernelSlice` arguments must point to valid memory.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_ao_weld_smooth(
    w_pos_f32: ThreeLiveKernelSlice,
    w_norm_f32: ThreeLiveKernelSlice,
    colors_f32: ThreeLiveKernelSlice,
    local_idx_u32: ThreeLiveKernelSlice,
    mesh_counts_u32: ThreeLiveKernelSlice,
    params_f32: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let wp_b = match w_pos_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let wn_b = match w_norm_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let col_b = match colors_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let idx_b = match local_idx_u32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let cnt_b = match mesh_counts_u32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let prm_b = match params_f32.as_bytes_capped(1024) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };

        let w_pos = bytes_to_f32_vec(wp_b);
        let w_norm = bytes_to_f32_vec(wn_b);
        let colors = bytes_to_f32_vec(col_b);
        let local_idx = bytes_to_u32_vec(idx_b);
        let mesh_counts = bytes_to_u32_vec(cnt_b);
        let params_raw = bytes_to_f32_vec(prm_b);

        let total_verts = (w_pos.len() / 3).min(w_norm.len() / 3).min(colors.len() / 3);
        if total_verts == 0 {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        if total_verts > SECURITY_3D_MAX_VERTICES
            || local_idx.len() > SECURITY_3D_MAX_INDICES
            || mesh_counts.len() > SECURITY_3D_MAX_VERTICES.saturating_mul(2)
        {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        let params = crate::ao_bake::AoWeldSmoothParams::from_f32_slice(&params_raw);
        let out = crate::ao_bake::weld_and_smooth_ao_native(
            &w_pos,
            &w_norm,
            &colors,
            &local_idx,
            &mesh_counts,
            &params,
        );
        f32_slice_to_kernel_buf(&out)
    })
}

fn f32_slice_to_kernel_buf(vals: &[f32]) -> ThreeLiveKernelBuffer {
    let mut out = Vec::with_capacity(vals.len() * 4);
    for &v in vals {
        out.extend_from_slice(&v.to_ne_bytes());
    }
    ThreeLiveKernelBuffer::from_vec(out)
}

#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_box_segmented(
    width: f32,
    height: f32,
    depth: f32,
    width_segments: u32,
    height_segments: u32,
    depth_segments: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let ws = (width_segments as usize).clamp(1, 2048);
        let hs = (height_segments as usize).clamp(1, 2048);
        let ds = (depth_segments as usize).clamp(1, 2048);
        let est_verts =
            2usize.saturating_mul((ws + 1) * (hs + 1) + (ws + 1) * (ds + 1) + (hs + 1) * (ds + 1));
        let est_idx = 12usize.saturating_mul(ws * hs + ws * ds + hs * ds);
        if est_verts > SECURITY_3D_MAX_VERTICES || est_idx > SECURITY_3D_MAX_INDICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        pack_geometry(&generate_box_segmented(width, height, depth, ws, hs, ds))
    })
}

/// # Safety
/// `data_f32` must reference valid `f32` bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_sanitize_f32(
    data_f32: ThreeLiveKernelSlice,
    count: u32,
    comps: u32,
    mode: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match data_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        if comps == 0 || comps > 16 {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        f32_slice_to_kernel_buf(&sanitize_f32_bytes(bytes, count as usize, comps as usize, mode))
    })
}

/// # Safety
/// `ints_bytes` must reference valid `u16` or `u32` bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_validate_indices(
    ints_bytes: ThreeLiveKernelSlice,
    is_u16: u32,
    count: u32,
    vertex_count: u32,
) -> u32 {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        ints_bytes
            .as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES)
            .map(|b| validate_indices_bytes(b, is_u16 != 0, count as usize, vertex_count as usize))
            .unwrap_or(u32::MAX)
    }))
    .unwrap_or(u32::MAX)
}

/// # Safety
/// `matrices_f32` must reference valid `f32` bytes when non-empty.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_decompose_mat4_batch(
    matrices_f32: ThreeLiveKernelSlice,
    count: u32,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let bytes = match matrices_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        if count == 0 || count > 65536 {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        f32_slice_to_kernel_buf(&decompose_mat4_batch_bytes(bytes, count as usize))
    })
}

/// # Safety
/// `pos_f32`/`norm_f32` must point to valid `f32` memory and `mat16_f64` to 16 native-endian `f64`s (128 bytes).
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_transform_pos_norm(
    pos_f32: ThreeLiveKernelSlice,
    norm_f32: ThreeLiveKernelSlice,
    mat16_f64: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let pb = match pos_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let nb = match norm_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let mb = match mat16_f64.as_bytes_capped(1024) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        if pb.len() / 12 > SECURITY_3D_MAX_VERTICES {
            return ThreeLiveKernelBuffer::err(THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        }
        f32_slice_to_kernel_buf(&transform_pos_norm_bytes(pb, nb, mb))
    })
}

/// # Safety
/// All non-empty `ThreeLiveKernelSlice` arguments must point to valid memory (`mat16_f64`: 16 `f64`s, 128 bytes).
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_max_edge_sq(
    pos_f32: ThreeLiveKernelSlice,
    idx_bytes: ThreeLiveKernelSlice,
    is_u16: u32,
    mat16_f64: ThreeLiveKernelSlice,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let pb = match pos_f32.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let ib = match idx_bytes.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let mb = match mat16_f64.as_bytes_capped(1024) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let max_sq = max_world_edge_sq_bytes(pb, ib, is_u16 != 0, mb);
        f32_slice_to_kernel_buf(&[max_sq])
    })
}

// =============================================================================================
// Uniform C-ABI Dispatcher Trampolines & Descriptor Table
// =============================================================================================

unsafe extern "C" fn invoke_box(
    scalars: *const f64,
    scalar_count: usize,
    _slices: *const ThreeLiveKernelSlice,
    _slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_box(
            scalar_at_raw(scalars, scalar_count, 0, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 1, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 2, 1.0) as f32,
        )
    })
}

unsafe extern "C" fn invoke_plane(
    scalars: *const f64,
    scalar_count: usize,
    _slices: *const ThreeLiveKernelSlice,
    _slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_plane(
            scalar_at_raw(scalars, scalar_count, 0, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 1, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 2, 1.0).max(1.0) as u32,
            scalar_at_raw(scalars, scalar_count, 3, 1.0).max(1.0) as u32,
        )
    })
}

unsafe extern "C" fn invoke_sphere(
    scalars: *const f64,
    scalar_count: usize,
    _slices: *const ThreeLiveKernelSlice,
    _slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_sphere(
            scalar_at_raw(scalars, scalar_count, 0, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 1, 16.0).max(3.0) as u32,
            scalar_at_raw(scalars, scalar_count, 2, 12.0).max(2.0) as u32,
        )
    })
}

unsafe extern "C" fn invoke_cylinder(
    scalars: *const f64,
    scalar_count: usize,
    _slices: *const ThreeLiveKernelSlice,
    _slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_cylinder(
            scalar_at_raw(scalars, scalar_count, 0, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 1, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 2, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 3, 16.0).max(3.0) as u32,
        )
    })
}

unsafe extern "C" fn invoke_torus(
    scalars: *const f64,
    scalar_count: usize,
    _slices: *const ThreeLiveKernelSlice,
    _slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_torus(
            scalar_at_raw(scalars, scalar_count, 0, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 1, 0.4) as f32,
            scalar_at_raw(scalars, scalar_count, 2, 12.0).max(3.0) as u32,
            scalar_at_raw(scalars, scalar_count, 3, 48.0).max(3.0) as u32,
            scalar_at_raw(scalars, scalar_count, 4, std::f64::consts::TAU) as f32,
        )
    })
}

unsafe extern "C" fn invoke_torus_knot(
    scalars: *const f64,
    scalar_count: usize,
    _slices: *const ThreeLiveKernelSlice,
    _slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_torus_knot(
            scalar_at_raw(scalars, scalar_count, 0, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 1, 0.4) as f32,
            scalar_at_raw(scalars, scalar_count, 2, 64.0).max(3.0) as u32,
            scalar_at_raw(scalars, scalar_count, 3, 8.0).max(3.0) as u32,
            scalar_at_raw(scalars, scalar_count, 4, 2.0) as f32,
            scalar_at_raw(scalars, scalar_count, 5, 3.0) as f32,
        )
    })
}

unsafe extern "C" fn invoke_compute_vertex_normals(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_compute_vertex_normals(
            slice_at_raw(slices, slice_count, 0),
            slice_at_raw(slices, slice_count, 1),
        )
    })
}

unsafe extern "C" fn invoke_csg_boolean(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_csg_boolean(
            slice_at_raw(slices, slice_count, 0),
            slice_at_raw(slices, slice_count, 1),
            slice_at_raw(slices, slice_count, 2),
            slice_at_raw(slices, slice_count, 3),
            slice_at_raw(slices, slice_count, 4),
            slice_at_raw(slices, slice_count, 5),
            slice_at_raw(slices, slice_count, 6),
            slice_at_raw(slices, slice_count, 7),
            slice_at_raw(slices, slice_count, 8),
            slice_at_raw(slices, slice_count, 9),
            scalar_at_raw(scalars, scalar_count, 0, 0.0) as u32,
        )
    })
}

unsafe extern "C" fn invoke_f32_array(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_f32_array(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_index_array(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_index_array(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_material_preset(
    scalars: *const f64,
    scalar_count: usize,
    _slices: *const ThreeLiveKernelSlice,
    _slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        if scalars.is_null() || scalar_count < 12 {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        let mut a = [0.0f64; 12];
        for (i, slot) in a.iter_mut().enumerate() {
            *slot = scalars.add(i).read_unaligned();
        }
        if a.iter().any(|v| !v.is_finite())
            || a[0] < 0.0
            || a[0] >= MATERIAL_PRESETS.len() as f64
            || !(4.0..=512.0).contains(&a[1])
            || !(1.0..=256.0).contains(&a[2])
            || a[0].fract() != 0.0
            || a[1].fract() != 0.0
            || a[2].fract() != 0.0
            || a[3] < 0.0
            || a[3] > u32::MAX as f64
            || a[3].fract() != 0.0
        {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        three_live_kernel_material_preset(
            a[0] as u32,
            a[1] as u32,
            a[2] as i64,
            a[3] as u32,
            a[4],
            a[5],
            a[6],
            a[7],
            a[8],
            a[9],
            a[10],
            a[11],
        )
    })
}

unsafe extern "C" fn invoke_material_preset_ext(
    scalars: *const f64,
    scalar_count: usize,
    _slices: *const ThreeLiveKernelSlice,
    _slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        if scalars.is_null() || scalar_count < 14 {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        let mut a = [0.0f64; 14];
        for (i, slot) in a.iter_mut().enumerate() {
            *slot = scalars.add(i).read_unaligned();
        }
        if a.iter().any(|v| !v.is_finite())
            || a[0] < 0.0
            || a[0] >= MATERIAL_PRESETS.len() as f64
            || !(4.0..=512.0).contains(&a[1])
            || !(1.0..=256.0).contains(&a[2])
            || a[0].fract() != 0.0
            || a[1].fract() != 0.0
            || a[2].fract() != 0.0
            || a[3] < 0.0
            || a[3] > u32::MAX as f64
            || a[3].fract() != 0.0
            || a[12].fract() != 0.0
            || !(0.0..=16.0).contains(&a[12])
            || !(0.125..=16.0).contains(&a[13])
        {
            return ThreeLiveKernelBuffer::empty_ok();
        }
        let kind = a[0] as u32;
        let def = PresetOptions::default_for_kind(kind);
        let (grain, waviness, grout_width, bevel, variation, weave) = if scalar_count >= 20 {
            let mut ext = [0.0f64; 6];
            for (i, slot) in ext.iter_mut().enumerate() {
                *slot = scalars.add(14 + i).read_unaligned();
            }
            if ext.iter().all(|v| v.is_nan()) {
                (
                    def.grain as u32,
                    def.waviness,
                    def.grout_width,
                    def.bevel,
                    def.variation,
                    def.weave as u32,
                )
            } else {
                if ext.iter().any(|v| !v.is_finite())
                    || ext[0].fract() != 0.0
                    || !(0.0..=1.0).contains(&ext[0])
                    || !(0.0..=1.0).contains(&ext[1])
                    || !(0.005..=0.25).contains(&ext[2])
                    || !(0.0..=1.0).contains(&ext[3])
                    || !(0.0..=1.0).contains(&ext[4])
                    || ext[5].fract() != 0.0
                    || !(0.0..=2.0).contains(&ext[5])
                {
                    return ThreeLiveKernelBuffer::empty_ok();
                }
                (ext[0] as u32, ext[1], ext[2], ext[3], ext[4], ext[5] as u32)
            }
        } else {
            (
                def.grain as u32,
                def.waviness,
                def.grout_width,
                def.bevel,
                def.variation,
                def.weave as u32,
            )
        };
        three_live_kernel_material_preset_ext(
            kind,
            a[1] as u32,
            a[2] as i64,
            a[3] as u32,
            a[4],
            a[5],
            a[6],
            a[7],
            a[8],
            a[9],
            a[10],
            a[11],
            a[12] as i64,
            a[13],
            grain,
            waviness,
            grout_width,
            bevel,
            variation,
            weave,
        )
    })
}

unsafe extern "C" fn invoke_derive_texture_maps(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_derive_texture_maps(
            slice_at_raw(slices, slice_count, 0),
            scalar_at_raw(scalars, scalar_count, 0, 0.0) as u32,
            scalar_at_raw(scalars, scalar_count, 1, 1.0),
            scalar_at_raw(scalars, scalar_count, 2, 0.5),
            scalar_at_raw(scalars, scalar_count, 3, 0.0),
        )
    })
}

unsafe extern "C" fn invoke_seam_blend(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_seam_blend(
            slice_at_raw(slices, slice_count, 0),
            scalar_at_raw(scalars, scalar_count, 0, 0.0) as u32,
        )
    })
}

unsafe extern "C" fn invoke_crc32(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let s = slice_at_raw(slices, slice_count, 0);
        let bytes = match s.as_bytes_capped(SECURITY_3D_MAX_HEAP_BYTES) {
            Ok(b) => b,
            Err(status) => return ThreeLiveKernelBuffer::err(status),
        };
        let crc = calculate_crc32(bytes);
        ThreeLiveKernelBuffer::from_vec(crc.to_ne_bytes().to_vec())
    })
}

unsafe extern "C" fn invoke_format_usda_points(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_format_usda_points(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_format_usda_uvs(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_format_usda_uvs(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_format_usda_ints(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_format_usda_ints(
            slice_at_raw(slices, slice_count, 0),
            u32::from(scalar_at_raw(scalars, scalar_count, 0, 0.0) != 0.0),
        )
    })
}

unsafe extern "C" fn invoke_build_usdz_zip(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_build_usdz_zip(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_encode_rgba_png(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_encode_rgba_png(
            slice_at_raw(slices, slice_count, 0),
            scalar_at_raw(scalars, scalar_count, 0, 0.0).max(0.0) as u32,
            scalar_at_raw(scalars, scalar_count, 1, 0.0).max(0.0) as u32,
            u32::from(scalar_at_raw(scalars, scalar_count, 2, 0.0) != 0.0),
            u32::from(scalar_at_raw(scalars, scalar_count, 3, 0.0) != 0.0),
            scalar_at_raw(scalars, scalar_count, 4, 512.0).clamp(1.0, 2048.0) as u32,
        )
    })
}

unsafe extern "C" fn invoke_compress_png_uri(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_compress_png_uri(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_decode_b64_image(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_decode_b64_image(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_decode_png(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_decode_png(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_utf8_encode(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_utf8_encode(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_utf8_decode(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_utf8_decode(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_ao_bake(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let raw_samples = scalar_at_raw(scalars, scalar_count, 0, 32.0);
        let samples =
            if raw_samples.is_finite() { raw_samples.clamp(4.0, 128.0) as u32 } else { 32 };
        let raw_radius = scalar_at_raw(scalars, scalar_count, 1, 0.6);
        let radius = if raw_radius.is_finite() { raw_radius.clamp(0.05, 10.0) as f32 } else { 0.6 };
        let default_bias = (radius as f64 * 0.01).max(0.002);
        let raw_bias = scalar_at_raw(scalars, scalar_count, 2, default_bias);
        let bias = if raw_bias.is_finite() { raw_bias as f32 } else { default_bias as f32 };
        three_live_kernel_ao_bake(
            slice_at_raw(slices, slice_count, 0),
            slice_at_raw(slices, slice_count, 1),
            slice_at_raw(slices, slice_count, 2),
            slice_at_raw(slices, slice_count, 3),
            samples,
            radius,
            bias,
        )
    })
}

unsafe extern "C" fn invoke_box_segmented(
    scalars: *const f64,
    scalar_count: usize,
    _slices: *const ThreeLiveKernelSlice,
    _slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_box_segmented(
            scalar_at_raw(scalars, scalar_count, 0, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 1, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 2, 1.0) as f32,
            scalar_at_raw(scalars, scalar_count, 3, 1.0).max(1.0) as u32,
            scalar_at_raw(scalars, scalar_count, 4, 1.0).max(1.0) as u32,
            scalar_at_raw(scalars, scalar_count, 5, 1.0).max(1.0) as u32,
        )
    })
}

unsafe extern "C" fn invoke_sanitize_f32(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let count = scalar_at_raw(scalars, scalar_count, 0, 0.0).max(0.0) as u32;
        let comps = scalar_at_raw(scalars, scalar_count, 1, 0.0).max(0.0) as u32;
        let mode = scalar_at_raw(scalars, scalar_count, 2, 0.0).max(0.0) as u32;
        three_live_kernel_sanitize_f32(slice_at_raw(slices, slice_count, 0), count, comps, mode)
    })
}

unsafe extern "C" fn invoke_validate_indices(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let is_u16 = if scalar_at_raw(scalars, scalar_count, 0, 0.0) != 0.0 { 1 } else { 0 };
        let count = scalar_at_raw(scalars, scalar_count, 1, 0.0).max(0.0) as u32;
        let vc = scalar_at_raw(scalars, scalar_count, 2, 0.0).max(0.0) as u32;
        let max_idx = three_live_kernel_validate_indices(
            slice_at_raw(slices, slice_count, 0),
            is_u16,
            count,
            vc,
        );
        ThreeLiveKernelBuffer::from_vec(max_idx.to_ne_bytes().to_vec())
    })
}

unsafe extern "C" fn invoke_decompose_mat4_batch(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let count = scalar_at_raw(scalars, scalar_count, 0, 0.0).max(0.0) as u32;
        three_live_kernel_decompose_mat4_batch(slice_at_raw(slices, slice_count, 0), count)
    })
}

unsafe extern "C" fn invoke_transform_pos_norm(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_transform_pos_norm(
            slice_at_raw(slices, slice_count, 0),
            slice_at_raw(slices, slice_count, 1),
            slice_at_raw(slices, slice_count, 2),
        )
    })
}

unsafe extern "C" fn invoke_max_edge_sq(
    scalars: *const f64,
    scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        let is_u16 = if scalar_at_raw(scalars, scalar_count, 0, 0.0) != 0.0 { 1 } else { 0 };
        three_live_kernel_max_edge_sq(
            slice_at_raw(slices, slice_count, 0),
            slice_at_raw(slices, slice_count, 1),
            is_u16,
            slice_at_raw(slices, slice_count, 2),
        )
    })
}

unsafe extern "C" fn invoke_format_usda_floats(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| three_live_kernel_format_usda_floats(slice_at_raw(slices, slice_count, 0)))
}

unsafe extern "C" fn invoke_ao_weld_smooth(
    _scalars: *const f64,
    _scalar_count: usize,
    slices: *const ThreeLiveKernelSlice,
    slice_count: usize,
) -> ThreeLiveKernelBuffer {
    catch_kernel(|| {
        three_live_kernel_ao_weld_smooth(
            slice_at_raw(slices, slice_count, 0),
            slice_at_raw(slices, slice_count, 1),
            slice_at_raw(slices, slice_count, 2),
            slice_at_raw(slices, slice_count, 3),
            slice_at_raw(slices, slice_count, 4),
            slice_at_raw(slices, slice_count, 5),
        )
    })
}

macro_rules! cstr {
    ($s:literal) => {
        concat!($s, "\0").as_ptr() as *const c_char
    };
}

static KERNEL_DESCRIPTORS: [ThreeLiveKernelDescriptor; 34] = [
    ThreeLiveKernelDescriptor {
        kernel_id: 1,
        name: cstr!("box"),
        js_global_name: cstr!("__three_live_native_box__"),
        signature: cstr!("(f,f,f)->geom"),
        fn_ptr: three_live_kernel_box as *const c_void,
        invoke: invoke_box,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 2,
        name: cstr!("plane"),
        js_global_name: cstr!("__three_live_native_plane__"),
        signature: cstr!("(f,f,f,f)->geom"),
        fn_ptr: three_live_kernel_plane as *const c_void,
        invoke: invoke_plane,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 3,
        name: cstr!("sphere"),
        js_global_name: cstr!("__three_live_native_sphere__"),
        signature: cstr!("(f,f,f)->geom"),
        fn_ptr: three_live_kernel_sphere as *const c_void,
        invoke: invoke_sphere,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 4,
        name: cstr!("cylinder"),
        js_global_name: cstr!("__three_live_native_cylinder__"),
        signature: cstr!("(f,f,f,f)->geom"),
        fn_ptr: three_live_kernel_cylinder as *const c_void,
        invoke: invoke_cylinder,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 5,
        name: cstr!("torus"),
        js_global_name: cstr!("__three_live_native_torus__"),
        signature: cstr!("(f,f,f,f,f)->geom"),
        fn_ptr: three_live_kernel_torus as *const c_void,
        invoke: invoke_torus,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 6,
        name: cstr!("torus_knot"),
        js_global_name: cstr!("__three_live_native_torus_knot__"),
        signature: cstr!("(f,f,f,f,f,f)->geom"),
        fn_ptr: three_live_kernel_torus_knot as *const c_void,
        invoke: invoke_torus_knot,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 7,
        name: cstr!("compute_vertex_normals"),
        js_global_name: cstr!("__three_live_native_compute_vertex_normals__"),
        signature: cstr!("(b,u32s)->f32"),
        fn_ptr: three_live_kernel_compute_vertex_normals as *const c_void,
        invoke: invoke_compute_vertex_normals,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 8,
        name: cstr!("csg_boolean"),
        js_global_name: cstr!("__three_live_native_csg_boolean__"),
        signature: cstr!("(b,b,b,u32s,b,b,b,b,u32s,b,f)->geom"),
        fn_ptr: three_live_kernel_csg_boolean as *const c_void,
        invoke: invoke_csg_boolean,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 9,
        name: cstr!("f32_array"),
        js_global_name: cstr!("__three_live_native_f32_array__"),
        signature: cstr!("(a)->f32"),
        fn_ptr: three_live_kernel_f32_array as *const c_void,
        invoke: invoke_f32_array,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 10,
        name: cstr!("index_array"),
        js_global_name: cstr!("__three_live_native_index_array__"),
        signature: cstr!("(a)->idx"),
        fn_ptr: three_live_kernel_index_array as *const c_void,
        invoke: invoke_index_array,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 11,
        name: cstr!("material_preset"),
        js_global_name: cstr!("__three_live_native_material_preset__"),
        signature: cstr!("(f,f,f,f,f,f,f,f,f,f,f,f)->maps3?"),
        fn_ptr: three_live_kernel_material_preset as *const c_void,
        invoke: invoke_material_preset,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 12,
        name: cstr!("derive_texture_maps"),
        js_global_name: cstr!("__three_live_native_derive_texture_maps__"),
        signature: cstr!("(b,f,f,f,f)->maps2?"),
        fn_ptr: three_live_kernel_derive_texture_maps as *const c_void,
        invoke: invoke_derive_texture_maps,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 13,
        name: cstr!("seam_blend"),
        js_global_name: cstr!("__three_live_native_seam_blend__"),
        signature: cstr!("(b,f)->u8?"),
        fn_ptr: three_live_kernel_seam_blend as *const c_void,
        invoke: invoke_seam_blend,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 14,
        name: cstr!("crc32"),
        js_global_name: cstr!("__three_live_native_crc32__"),
        signature: cstr!("(b)->u32"),
        fn_ptr: three_live_kernel_crc32 as *const c_void,
        invoke: invoke_crc32,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 15,
        name: cstr!("format_usda_points"),
        js_global_name: cstr!("__three_live_native_format_usda_points__"),
        signature: cstr!("(b)->str"),
        fn_ptr: three_live_kernel_format_usda_points as *const c_void,
        invoke: invoke_format_usda_points,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 16,
        name: cstr!("format_usda_uvs"),
        js_global_name: cstr!("__three_live_native_format_usda_uvs__"),
        signature: cstr!("(b)->str"),
        fn_ptr: three_live_kernel_format_usda_uvs as *const c_void,
        invoke: invoke_format_usda_uvs,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 17,
        name: cstr!("format_usda_ints"),
        js_global_name: cstr!("__three_live_native_format_usda_ints__"),
        signature: cstr!("(i)->str"),
        fn_ptr: three_live_kernel_format_usda_ints as *const c_void,
        invoke: invoke_format_usda_ints,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 18,
        name: cstr!("build_usdz_zip"),
        js_global_name: cstr!("__three_live_native_build_usdz_zip__"),
        signature: cstr!("(z)->u8"),
        fn_ptr: three_live_kernel_build_usdz_zip as *const c_void,
        invoke: invoke_build_usdz_zip,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 19,
        name: cstr!("encode_rgba_png"),
        js_global_name: cstr!("__three_live_native_encode_rgba_png__"),
        signature: cstr!("(b,f,f,f,f,f)->pnguri?"),
        fn_ptr: three_live_kernel_encode_rgba_png as *const c_void,
        invoke: invoke_encode_rgba_png,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 20,
        name: cstr!("compress_png_uri"),
        js_global_name: cstr!("__three_live_native_compress_png_uri__"),
        signature: cstr!("(s)->str"),
        fn_ptr: three_live_kernel_compress_png_uri as *const c_void,
        invoke: invoke_compress_png_uri,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 21,
        name: cstr!("decode_b64_image"),
        js_global_name: cstr!("__three_live_native_decode_b64_image__"),
        signature: cstr!("(s)->u8?"),
        fn_ptr: three_live_kernel_decode_b64_image as *const c_void,
        invoke: invoke_decode_b64_image,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 22,
        name: cstr!("decode_png"),
        js_global_name: cstr!("__three_live_native_decode_png__"),
        signature: cstr!("(b)->pngrgba?"),
        fn_ptr: three_live_kernel_decode_png as *const c_void,
        invoke: invoke_decode_png,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 23,
        name: cstr!("utf8_encode"),
        js_global_name: cstr!("__three_live_native_utf8_encode__"),
        signature: cstr!("(s)->u8"),
        fn_ptr: three_live_kernel_utf8_encode as *const c_void,
        invoke: invoke_utf8_encode,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 24,
        name: cstr!("utf8_decode"),
        js_global_name: cstr!("__three_live_native_utf8_decode__"),
        signature: cstr!("(b)->str"),
        fn_ptr: three_live_kernel_utf8_decode as *const c_void,
        invoke: invoke_utf8_decode,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 25,
        name: cstr!("ao_bake"),
        js_global_name: cstr!("__three_live_native_ao_bake__"),
        signature: cstr!("(b,u32s,b,b,f,f,f)->f32"),
        fn_ptr: three_live_kernel_ao_bake as *const c_void,
        invoke: invoke_ao_bake,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 26,
        name: cstr!("box_segmented"),
        js_global_name: cstr!("__three_live_native_box_segmented__"),
        signature: cstr!("(f,f,f,f,f,f)->geom"),
        fn_ptr: three_live_kernel_box_segmented as *const c_void,
        invoke: invoke_box_segmented,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 27,
        name: cstr!("sanitize_f32"),
        js_global_name: cstr!("__three_live_native_sanitize_f32__"),
        signature: cstr!("(b,f,f,f)->f32"),
        fn_ptr: three_live_kernel_sanitize_f32 as *const c_void,
        invoke: invoke_sanitize_f32,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 28,
        name: cstr!("validate_indices"),
        js_global_name: cstr!("__three_live_native_validate_indices__"),
        signature: cstr!("(i,f,f)->u32"),
        fn_ptr: three_live_kernel_validate_indices as *const c_void,
        invoke: invoke_validate_indices,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 29,
        name: cstr!("decompose_mat4_batch"),
        js_global_name: cstr!("__three_live_native_decompose_mat4_batch__"),
        signature: cstr!("(b,f)->f32"),
        fn_ptr: three_live_kernel_decompose_mat4_batch as *const c_void,
        invoke: invoke_decompose_mat4_batch,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 30,
        name: cstr!("transform_pos_norm"),
        js_global_name: cstr!("__three_live_native_transform_pos_norm__"),
        signature: cstr!("(b,b,b)->f32"),
        fn_ptr: three_live_kernel_transform_pos_norm as *const c_void,
        invoke: invoke_transform_pos_norm,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 31,
        name: cstr!("max_edge_sq"),
        js_global_name: cstr!("__three_live_native_max_edge_sq__"),
        signature: cstr!("(b,i,b)->f32"),
        fn_ptr: three_live_kernel_max_edge_sq as *const c_void,
        invoke: invoke_max_edge_sq,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 32,
        name: cstr!("format_usda_floats"),
        js_global_name: cstr!("__three_live_native_format_usda_floats__"),
        signature: cstr!("(b)->str"),
        fn_ptr: three_live_kernel_format_usda_floats as *const c_void,
        invoke: invoke_format_usda_floats,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 33,
        name: cstr!("ao_weld_smooth"),
        js_global_name: cstr!("__three_live_native_ao_weld_smooth__"),
        signature: cstr!("(b,b,b,u32s,u32s,b)->f32"),
        fn_ptr: three_live_kernel_ao_weld_smooth as *const c_void,
        invoke: invoke_ao_weld_smooth,
    },
    ThreeLiveKernelDescriptor {
        kernel_id: 34,
        name: cstr!("material_preset_ext"),
        js_global_name: cstr!("__three_live_native_material_preset_ext__"),
        signature: cstr!("(f,f,f,f,f,f,f,f,f,f,f,f,f,f,f,f,f,f,f,f)->maps3?"),
        fn_ptr: three_live_kernel_material_preset_ext as *const c_void,
        invoke: invoke_material_preset_ext,
    },
];

/// Returns a pointer to the static [`ThreeLiveKernelDescriptor`] table and writes its length to
/// `*out_count` (when `out_count != NULL`).
///
/// # Safety
/// `out_count`, if non-null, must point to a valid writable `usize`.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernels_table(
    out_count: *mut usize,
) -> *const ThreeLiveKernelDescriptor {
    if !out_count.is_null() {
        *out_count = KERNEL_DESCRIPTORS.len();
    }
    KERNEL_DESCRIPTORS.as_ptr()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CStr;

    #[test]
    fn table_has_34_valid_descriptors_and_safe_deallocation() {
        assert_eq!(three_live_kernels_abi_version(), THREE_LIVE_KERNELS_ABI_VERSION);
        let mut count = 0usize;
        let ptr = unsafe { three_live_kernels_table(&mut count) };
        assert_eq!(count, 34);
        assert!(!ptr.is_null());

        let slice = unsafe { std::slice::from_raw_parts(ptr, count) };
        for (i, d) in slice.iter().enumerate() {
            assert_eq!(d.kernel_id, (i + 1) as u32);
            let name = unsafe { CStr::from_ptr(d.name).to_str().unwrap() };
            let js_name = unsafe { CStr::from_ptr(d.js_global_name).to_str().unwrap() };
            let sig = unsafe { CStr::from_ptr(d.signature).to_str().unwrap() };
            assert!(!name.is_empty());
            assert!(js_name.starts_with("__three_live_native_"));
            assert!(sig.contains(")->"));
            assert!(!d.fn_ptr.is_null());
        }

        let buf = three_live_kernel_box(2.0, 3.0, 4.0);
        assert_eq!(buf.status, THREE_LIVE_KERNEL_OK);
        assert!(!buf.data.is_null());
        assert!(buf.len > 16);
        unsafe {
            three_live_kernel_free(buf.data, buf.capacity);
            // Double-free and null-free must be safe no-ops
            three_live_kernel_free(buf.data, buf.capacity);
            three_live_kernel_free(std::ptr::null_mut(), 0);
        }

        // Empty Vec never leaks a dangling 0x1 pointer into KERNEL_ALLOCATIONS
        let empty = ThreeLiveKernelBuffer::from_vec(Vec::new());
        assert!(empty.data.is_null());
        assert_eq!(empty.len, 0);
        assert_eq!(empty.status, THREE_LIVE_KERNEL_OK);

        // Oversized slice length is rejected BEFORE std::slice::from_raw_parts
        let bogus = ThreeLiveKernelSlice { data: 1usize as *const u8, len: usize::MAX };
        let err_buf = unsafe { three_live_kernel_utf8_encode(bogus) };
        assert_eq!(err_buf.status, THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        assert!(err_buf.data.is_null());

        // C-ABI ao_bake darkens wall-floor crease relative to open floor
        let pos: Vec<f32> = vec![
            -1.0, 0.0, -1.0, 1.0, 0.0, -1.0, 1.0, 0.0, 1.0, -1.0, 0.0, 1.0, -1.0, 0.0, -1.0, 1.0,
            0.0, -1.0, 1.0, 2.0, -1.0, -1.0, 2.0, -1.0,
        ];
        let idx: Vec<u32> = vec![0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7];
        let q_pos: Vec<f32> = vec![0.0, 0.0, -0.95, 0.0, 0.0, 0.95];
        let q_norm: Vec<f32> = vec![0.0, 1.0, 0.0, 0.0, 1.0, 0.0];
        let to_bytes_f32 =
            |v: &[f32]| -> Vec<u8> { v.iter().flat_map(|x| x.to_ne_bytes()).collect() };
        let to_bytes_u32 =
            |v: &[u32]| -> Vec<u8> { v.iter().flat_map(|x| x.to_ne_bytes()).collect() };
        let pos_b = to_bytes_f32(&pos);
        let idx_b = to_bytes_u32(&idx);
        let qp_b = to_bytes_f32(&q_pos);
        let qn_b = to_bytes_f32(&q_norm);
        let ao_buf = unsafe {
            three_live_kernel_ao_bake(
                ThreeLiveKernelSlice { data: pos_b.as_ptr(), len: pos_b.len() },
                ThreeLiveKernelSlice { data: idx_b.as_ptr(), len: idx_b.len() },
                ThreeLiveKernelSlice { data: qp_b.as_ptr(), len: qp_b.len() },
                ThreeLiveKernelSlice { data: qn_b.as_ptr(), len: qn_b.len() },
                64,
                0.8,
                0.005,
            )
        };
        assert_eq!(ao_buf.status, THREE_LIVE_KERNEL_OK);
        assert_eq!(ao_buf.len, 8);
        let ao_out = unsafe {
            let bytes = std::slice::from_raw_parts(ao_buf.data, ao_buf.len);
            let a0 = f32::from_ne_bytes(bytes[0..4].try_into().unwrap());
            let a1 = f32::from_ne_bytes(bytes[4..8].try_into().unwrap());
            three_live_kernel_free(ao_buf.data, ao_buf.capacity);
            (a0, a1)
        };
        assert!(ao_out.0 < 0.75 && ao_out.1 > 0.95 && ao_out.0 < ao_out.1, "got {:?}", ao_out);
    }

    #[test]
    fn encode_png_strips_opaque_rgb8_and_gray8_losslessly() {
        // Helper to build a baseline compressed RGBA (colorType = 6) PNG for comparison.
        fn encode_rgba6(w: u32, h: u32, rgba: &[u8], level: u8) -> Vec<u8> {
            let rb = w as usize * 4;
            let mut raw = Vec::with_capacity(h as usize * (1 + rb));
            for y in 0..h as usize {
                raw.push(1); // Sub filter
                let row = &rgba[y * rb..(y + 1) * rb];
                for i in 0..rb {
                    let a = if i >= 4 { row[i - 4] } else { 0 };
                    raw.push(row[i].wrapping_sub(a));
                }
            }
            let z = miniz_oxide::deflate::compress_to_vec_zlib(&raw, level);
            let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
            let mut chunk = |t: &[u8; 4], d: &[u8]| {
                out.extend_from_slice(&(d.len() as u32).to_be_bytes());
                let s = out.len();
                out.extend_from_slice(t);
                out.extend_from_slice(d);
                out.extend_from_slice(&calculate_crc32(&out[s..]).to_be_bytes());
            };
            let mut ihdr = [0u8; 13];
            ihdr[0..4].copy_from_slice(&w.to_be_bytes());
            ihdr[4..8].copy_from_slice(&h.to_be_bytes());
            ihdr[8] = 8;
            ihdr[9] = 6;
            chunk(b"IHDR", &ihdr);
            chunk(b"IDAT", &z);
            chunk(b"IEND", &[]);
            out
        }

        // 1. Opaque RGB -> colorType 2, lossless decode, and >= 10% smaller on 256x256 bark normal.
        let bark = generate_material_preset(&PresetParams {
            kind: 20,
            size: 256,
            scale: 12,
            seed: 1,
            color: [0.45, 0.41, 0.37],
            color2: [0.18, 0.15, 0.13],
            roughness: 0.92,
            normal_strength: 1.0,
        });
        let rgb_png = encode_png_rgba_level(256, 256, &bark.normal, 9).unwrap();
        let rgba6_png = encode_rgba6(256, 256, &bark.normal, 9);
        assert_eq!(rgb_png[25], 2, "opaque color PNG must use colorType = 2 (RGB8)");
        assert!(
            rgb_png.len() * 100 <= rgba6_png.len() * 90,
            "RGB8 bark normal ({}) should be >=10% smaller than RGBA8 ({})",
            rgb_png.len(),
            rgba6_png.len()
        );
        let (dw, dh, dec) = decode_png_rgba(&rgb_png).unwrap();
        assert_eq!((dw, dh, dec), (256, 256, bark.normal.clone()));

        // Already-compressed opaque RGBA8: recompress_stored_png returns None, optimize_png_level strips to RGB8.
        assert!(recompress_stored_png(&rgba6_png).is_none());
        let opt = optimize_png_level(&rgba6_png, 9).expect("should strip compressed opaque RGBA");
        assert_eq!(opt[25], 2);
        assert!(opt.len() < rgba6_png.len());
        assert_eq!(decode_png_rgba(&opt).unwrap().2, bark.normal);

        // 2. Opaque grayscale -> colorType 0 (Gray8), lossless decode.
        let mut gray = Vec::with_capacity(32 * 32 * 4);
        for i in 0..(32 * 32) {
            let v = ((i * 37 + 13) & 255) as u8;
            gray.extend_from_slice(&[v, v, v, 255]);
        }
        let gray_png = encode_png_rgba_level(32, 32, &gray, 6).unwrap();
        assert_eq!(gray_png[25], 0, "opaque grayscale PNG must use colorType = 0 (Gray8)");
        assert_eq!(decode_png_rgba(&gray_png).unwrap().2, gray);

        // 3. Semi-transparent image stays colorType 6 (RGBA8), lossless decode.
        let mut alpha = gray.clone();
        alpha[3] = 128;
        let alpha_png = encode_png_rgba_level(32, 32, &alpha, 6).unwrap();
        assert_eq!(alpha_png[25], 6, "transparent PNG must stay colorType = 6 (RGBA8)");
        assert_eq!(decode_png_rgba(&alpha_png).unwrap().2, alpha);

        // 4. 1x1 edge cases for Gray8, RGB8, RGBA8.
        for (px, exp_ct) in [([90u8, 90, 90, 255], 0), ([10, 20, 30, 255], 2), ([10, 20, 30, 0], 6)]
        {
            let p = encode_png_rgba_level(1, 1, &px, 6).unwrap();
            assert_eq!(p[25], exp_ct);
            assert_eq!(decode_png_rgba(&p).unwrap().2, px);
        }

        // 5. PNGs with color-profile / HDR / APNG / sBIT chunks are preserved verbatim.
        let verify_crcs = |png: &[u8]| {
            let mut p = 8usize;
            while p + 12 <= png.len() {
                let len = u32::from_be_bytes(png[p..p + 4].try_into().unwrap()) as usize;
                let got = u32::from_be_bytes(png[p + 8 + len..p + 12 + len].try_into().unwrap());
                assert_eq!(got, calculate_crc32(&png[p + 4..p + 8 + len]), "bad PNG chunk CRC32");
                if &png[p + 4..p + 8] == b"IEND" {
                    break;
                }
                p += 12 + len;
            }
        };
        verify_crcs(&rgb_png);
        verify_crcs(&opt);
        verify_crcs(&gray_png);
        verify_crcs(&alpha_png);
        for tag in [b"iCCP", b"cHRM", b"gAMA", b"cICP", b"mDCV", b"cLLI", b"acTL", b"sBIT"] {
            let mut with_chunk = rgba6_png[..33].to_vec();
            let payload = b"p\0\0\x01";
            with_chunk.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            let s = with_chunk.len();
            with_chunk.extend_from_slice(tag);
            with_chunk.extend_from_slice(payload);
            with_chunk.extend_from_slice(&calculate_crc32(&with_chunk[s..]).to_be_bytes());
            with_chunk.extend_from_slice(&rgba6_png[33..]);
            assert!(optimize_png_level(&with_chunk, 9).is_none(), "must preserve {:?}", tag);
        }

        // 6. Compressed grayscale RGB8 (ct=2) strips to Gray8 (ct=0); split IDATs and FDICT handled.
        let mut raw_g2 = Vec::with_capacity(32 * (1 + 32 * 3));
        for y in 0..32 {
            raw_g2.push(0);
            for x in 0..32 {
                let v = gray[(y * 32 + x) * 4];
                raw_g2.extend_from_slice(&[v, v, v]);
            }
        }
        let z_g2 = miniz_oxide::deflate::compress_to_vec_zlib(&raw_g2, 6);
        let mut g2_png = Vec::from(&gray_png[..33]);
        g2_png[25] = 2;
        let ihdr_crc = calculate_crc32(&g2_png[12..29]);
        g2_png[29..33].copy_from_slice(&ihdr_crc.to_be_bytes());
        let push_chunk = |dst: &mut Vec<u8>, tag: &[u8; 4], body: &[u8]| {
            dst.extend_from_slice(&(body.len() as u32).to_be_bytes());
            let s = dst.len();
            dst.extend_from_slice(tag);
            dst.extend_from_slice(body);
            dst.extend_from_slice(&calculate_crc32(&dst[s..]).to_be_bytes());
        };
        // Split zlib bytes across 0 + 1 + 1 + rest IDAT chunks to exercise inspect_png8.
        for part in [&z_g2[..0], &z_g2[..1], &z_g2[1..2], &z_g2[2..]] {
            push_chunk(&mut g2_png, b"IDAT", part);
        }
        push_chunk(&mut g2_png, b"IEND", &[]);
        let g2_opt = optimize_png_level(&g2_png, 3).expect("grayscale ct=2 should strip to ct=0");
        assert_eq!(g2_opt[25], 0);
        verify_crcs(&g2_opt);
        assert_eq!(decode_png_rgba(&g2_opt).unwrap().2, gray);

        // FDICT zlib flag rejected cleanly by inspect_png8.
        let mut fdict_png = Vec::from(&gray_png[..33]);
        push_chunk(&mut fdict_png, b"IDAT", &[0x78, 0xbb, 0x00, 0x00, 0x00, 0x01]);
        push_chunk(&mut fdict_png, b"IEND", &[]);
        assert!(inspect_png8(&fdict_png).is_none());

        // Trailing non-255 bytes beyond w*h*4 are ignored; 0x0 fails cleanly.
        let mut padded = vec![50u8, 60, 70, 255, 0, 0, 0, 0];
        let p1 = encode_png_rgba_level(1, 1, &padded, 6).unwrap();
        assert_eq!(p1[25], 2);
        padded.clear();
        assert!(encode_png_rgba_level(0, 1, &padded, 6).is_err());

        // 1-row image exercises row-0 Avg filter losslessly.
        let row: Vec<u8> =
            (0..64).flat_map(|x| [(x * 4) as u8, 255 - (x * 4) as u8, 80, 255]).collect();
        let row_png = encode_png_rgba_level(64, 1, &row, 6).unwrap();
        assert_eq!(row_png[25], 2);
        verify_crcs(&row_png);
        assert_eq!(decode_png_rgba(&row_png).unwrap().2, row);
    }

    #[test]
    fn tier1_fast_path_kernels_c_abi_and_quotas() {
        let to_f32_bytes =
            |v: &[f32]| -> Vec<u8> { v.iter().flat_map(|x| x.to_ne_bytes()).collect() };
        let read_f32_and_free = |buf: ThreeLiveKernelBuffer| -> Vec<f32> {
            assert_eq!(buf.status, THREE_LIVE_KERNEL_OK);
            assert_eq!(buf.len % 4, 0);
            let vals = if buf.len == 0 {
                Vec::new()
            } else {
                let bytes = unsafe { std::slice::from_raw_parts(buf.data, buf.len) };
                bytes.as_chunks::<4>().0.iter().map(|c| f32::from_ne_bytes(*c)).collect()
            };
            unsafe { three_live_kernel_free(buf.data, buf.capacity) };
            vals
        };

        // 26: box_segmented (2x3x4 -> 94 verts, 312 indices; oversized -> quota error)
        let box_buf = three_live_kernel_box_segmented(2.0, 3.0, 4.0, 2, 3, 4);
        assert_eq!(box_buf.status, THREE_LIVE_KERNEL_OK);
        unsafe {
            let b = std::slice::from_raw_parts(box_buf.data, box_buf.len);
            let pos_len = u32::from_le_bytes(b[0..4].try_into().unwrap());
            let norm_len = u32::from_le_bytes(b[4..8].try_into().unwrap());
            let uv_len = u32::from_le_bytes(b[8..12].try_into().unwrap());
            let idx_len = u32::from_le_bytes(b[12..16].try_into().unwrap());
            assert_eq!((pos_len, norm_len, uv_len, idx_len), (282, 282, 188, 312));
            // First face is +X (matches Three.js BoxGeometry)
            let nx0 = f32::from_le_bytes(b[16 + 282 * 4..16 + 283 * 4].try_into().unwrap());
            assert!((nx0 - 1.0).abs() < 1e-6, "expected +X first face normal, got {nx0}");
            three_live_kernel_free(box_buf.data, box_buf.capacity);
        }
        let quota_buf = three_live_kernel_box_segmented(1.0, 1.0, 1.0, 500, 500, 500);
        assert_eq!(quota_buf.status, THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED);
        assert!(quota_buf.data.is_null());

        // 27: sanitize_f32 (modes 0/1/2/3 clean 8-float header + dirty 8+n payload)
        let clean_pos = to_f32_bytes(&[-1.5, 2.0, 0.25, 3.5, -4.0, 1.75]);
        let clean_res = read_f32_and_free(unsafe {
            three_live_kernel_sanitize_f32(
                ThreeLiveKernelSlice { data: clean_pos.as_ptr(), len: clean_pos.len() },
                2,
                3,
                1,
            )
        });
        assert_eq!(clean_res, vec![0.0, -1.5, -4.0, 0.25, 3.5, 2.0, 1.75, 1.0]);

        let dirty_pos = to_f32_bytes(&[f32::NAN, 2.0, f32::INFINITY, -1.0, 0.5, 3.0]);
        let dirty_res = read_f32_and_free(unsafe {
            three_live_kernel_sanitize_f32(
                ThreeLiveKernelSlice { data: dirty_pos.as_ptr(), len: dirty_pos.len() },
                2,
                3,
                1,
            )
        });
        assert_eq!(dirty_res.len(), 14);
        assert_eq!(dirty_res[0], 1.0);
        assert_eq!(&dirty_res[1..7], &[-1.0, 0.5, 0.0, 0.0, 2.0, 3.0]);
        assert_eq!(&dirty_res[8..14], &[0.0, 2.0, 0.0, -1.0, 0.5, 3.0]);

        // Mode 2 (COLOR_0): NaN -> 1, <0 -> 0, tracks inUnit (<= 1.0)
        let dirty_col = to_f32_bytes(&[-0.2, 1.5, f32::NAN]);
        let col_res = read_f32_and_free(unsafe {
            three_live_kernel_sanitize_f32(
                ThreeLiveKernelSlice { data: dirty_col.as_ptr(), len: dirty_col.len() },
                1,
                3,
                2,
            )
        });
        assert_eq!(col_res[0], 1.0);
        assert_eq!(col_res[7], 0.0); // 1.5 > 1.0 => not inUnit
        assert_eq!(&col_res[8..11], &[0.0, 1.5, 1.0]);

        // Mode 3 (instanceColor): non-finite -> 1.0
        let inst_col = to_f32_bytes(&[0.5, f32::NEG_INFINITY, 0.25]);
        let ic_res = read_f32_and_free(unsafe {
            three_live_kernel_sanitize_f32(
                ThreeLiveKernelSlice { data: inst_col.as_ptr(), len: inst_col.len() },
                1,
                3,
                3,
            )
        });
        assert_eq!(ic_res[0], 1.0);
        assert_eq!(&ic_res[8..11], &[0.5, 1.0, 0.25]);

        // Mode 0 (generic): clean returns 8-float header
        let uv_b = to_f32_bytes(&[0.0, 1.0, 0.5, 0.5]);
        let uv_res = read_f32_and_free(unsafe {
            three_live_kernel_sanitize_f32(
                ThreeLiveKernelSlice { data: uv_b.as_ptr(), len: uv_b.len() },
                2,
                2,
                0,
            )
        });
        assert_eq!(uv_res.len(), 8);
        assert_eq!(uv_res[0], 0.0);

        // 28: validate_indices (u16/u32 valid, OOB -> u32::MAX, truncated -> u32::MAX)
        let u16_b: Vec<u8> = [0u16, 4, 2].iter().flat_map(|x| x.to_ne_bytes()).collect();
        let u16_s = ThreeLiveKernelSlice { data: u16_b.as_ptr(), len: u16_b.len() };
        assert_eq!(unsafe { three_live_kernel_validate_indices(u16_s, 1, 3, 5) }, 4);
        assert_eq!(unsafe { three_live_kernel_validate_indices(u16_s, 1, 3, 4) }, u32::MAX);
        assert_eq!(unsafe { three_live_kernel_validate_indices(u16_s, 1, 4, 10) }, u32::MAX);
        let u32_b: Vec<u8> = [1u32, 70000, 3].iter().flat_map(|x| x.to_ne_bytes()).collect();
        let u32_s = ThreeLiveKernelSlice { data: u32_b.as_ptr(), len: u32_b.len() };
        assert_eq!(unsafe { three_live_kernel_validate_indices(u32_s, 0, 3, 70001) }, 70000);
        assert_eq!(unsafe { three_live_kernel_validate_indices(u32_s, 0, 3, 70000) }, u32::MAX);

        // 29: decompose_mat4_batch (90deg Y rot + scale + translate, and mirrored negative det)
        #[rustfmt::skip]
        let mats = to_f32_bytes(&[
            // Mat 0: rotY(+90deg) * scale(2, 3, 4) + translate(10, 20, 30)
            0.0, 0.0, -2.0, 0.0,
            0.0, 3.0,  0.0, 0.0,
            4.0, 0.0,  0.0, 0.0,
            10.0, 20.0, 30.0, 1.0,
            // Mat 1: mirror X (det < 0), NaN tx -> 0
            -1.0, 0.0, 0.0, 0.0,
             0.0, 2.0, 0.0, 0.0,
             0.0, 0.0, 3.0, 0.0,
            f32::NAN, 1.0, -2.0, 1.0,
        ]);
        let trs = read_f32_and_free(unsafe {
            three_live_kernel_decompose_mat4_batch(
                ThreeLiveKernelSlice { data: mats.as_ptr(), len: mats.len() },
                2,
            )
        });
        assert_eq!(trs.len(), 20);
        assert_eq!(&trs[0..6], &[10.0, 20.0, 30.0, 0.0, 1.0, -2.0]);
        let s2 = std::f32::consts::FRAC_1_SQRT_2;
        assert!(
            (trs[6]).abs() < 1e-5
                && (trs[7] - s2).abs() < 1e-5
                && (trs[8]).abs() < 1e-5
                && (trs[9] - s2).abs() < 1e-5
        );
        assert!(
            (trs[14] - 2.0).abs() < 1e-5
                && (trs[15] - 3.0).abs() < 1e-5
                && (trs[16] - 4.0).abs() < 1e-5
        );
        assert!(
            (trs[17] - -1.0).abs() < 1e-5
                && (trs[18] - 2.0).abs() < 1e-5
                && (trs[19] - 3.0).abs() < 1e-5
        );

        // 30: transform_pos_norm with f64 matrix: non-uniform scale (2, 1, 1) + translate (5, 0, 0)
        let to_f64_bytes =
            |v: &[f64]| -> Vec<u8> { v.iter().flat_map(|x| x.to_ne_bytes()).collect() };
        let p = to_f32_bytes(&[1.0, 2.0, 3.0]);
        let n = to_f32_bytes(&[s2, s2, 0.0]);
        #[rustfmt::skip]
        let m_scale = to_f64_bytes(&[
            2.0, 0.0, 0.0, 0.0,
            0.0, 1.0, 0.0, 0.0,
            0.0, 0.0, 1.0, 0.0,
            5.0, 0.0, 0.0, 1.0,
        ]);
        let pn = read_f32_and_free(unsafe {
            three_live_kernel_transform_pos_norm(
                ThreeLiveKernelSlice { data: p.as_ptr(), len: p.len() },
                ThreeLiveKernelSlice { data: n.as_ptr(), len: n.len() },
                ThreeLiveKernelSlice { data: m_scale.as_ptr(), len: m_scale.len() },
            )
        });
        assert_eq!(&pn[0..3], &[7.0, 2.0, 3.0]);
        // Inverse-transpose scales nx by 0.5, ny by 1.0 -> normalize(0.5, 1.0, 0.0)
        let inv_l = (0.25f32 + 1.0).sqrt();
        assert!(
            (pn[3] - 0.5 / inv_l).abs() < 1e-5
                && (pn[4] - 1.0 / inv_l).abs() < 1e-5
                && pn[5].abs() < 1e-5
        );

        // Verify f64 translation precision (non-f32-exact offset survives intact)
        let exact_off: f64 = 100000.3;
        let local_x: f32 = -100000.0;
        let p_hi = to_f32_bytes(&[local_x, 0.0, 0.0]);
        #[rustfmt::skip]
        let m_hi = to_f64_bytes(&[
            1.0, 0.0, 0.0, 0.0,
            0.0, 1.0, 0.0, 0.0,
            0.0, 0.0, 1.0, 0.0,
            exact_off, 0.0, 0.0, 1.0,
        ]);
        let pn_hi = read_f32_and_free(unsafe {
            three_live_kernel_transform_pos_norm(
                ThreeLiveKernelSlice { data: p_hi.as_ptr(), len: p_hi.len() },
                ThreeLiveKernelSlice { data: std::ptr::null(), len: 0 },
                ThreeLiveKernelSlice { data: m_hi.as_ptr(), len: m_hi.len() },
            )
        });
        assert_eq!(pn_hi[0].to_bits(), ((local_x as f64 + exact_off) as f32).to_bits());
        assert_ne!(
            pn_hi[0].to_bits(),
            ((local_x as f64 + (exact_off as f32) as f64) as f32).to_bits()
        );
        // Short 64-byte f32 slice is cleanly rejected (returns empty)
        let m_short = to_f32_bytes(&[1.0; 16]);
        let pn_short = read_f32_and_free(unsafe {
            three_live_kernel_transform_pos_norm(
                ThreeLiveKernelSlice { data: p_hi.as_ptr(), len: p_hi.len() },
                ThreeLiveKernelSlice { data: std::ptr::null(), len: 0 },
                ThreeLiveKernelSlice { data: m_short.as_ptr(), len: m_short.len() },
            )
        });
        assert!(pn_short.is_empty());

        // 31: max_edge_sq (non-indexed and u16 indexed with scale(2,1,1))
        let tri_p = to_f32_bytes(&[0.0, 0.0, 0.0, 3.0, 0.0, 0.0, 0.0, 4.0, 0.0]);
        let tri_i: Vec<u8> = [0u16, 1, 2].iter().flat_map(|x| x.to_ne_bytes()).collect();
        // World vertices: (5,0,0), (11,0,0), (5,4,0) -> hypotenuse^2 = 36 + 16 = 52
        let me_non_idx = read_f32_and_free(unsafe {
            three_live_kernel_max_edge_sq(
                ThreeLiveKernelSlice { data: tri_p.as_ptr(), len: tri_p.len() },
                ThreeLiveKernelSlice { data: std::ptr::null(), len: 0 },
                0,
                ThreeLiveKernelSlice { data: m_scale.as_ptr(), len: m_scale.len() },
            )
        });
        assert!((me_non_idx[0] - 52.0).abs() < 1e-4, "got {:?}", me_non_idx);
        let me_u16 = read_f32_and_free(unsafe {
            three_live_kernel_max_edge_sq(
                ThreeLiveKernelSlice { data: tri_p.as_ptr(), len: tri_p.len() },
                ThreeLiveKernelSlice { data: tri_i.as_ptr(), len: tri_i.len() },
                1,
                ThreeLiveKernelSlice { data: m_scale.as_ptr(), len: m_scale.len() },
            )
        });
        assert!((me_u16[0] - 52.0).abs() < 1e-4, "got {:?}", me_u16);

        // 27 (extended): sanitize_f32 mode 4 (normalize VEC3) & mode 5 (neutral vertex AO)
        let n_unit = to_f32_bytes(&[0.0, 1.0, 0.0, -1.0, 0.0, 0.0]);
        let n_clean = read_f32_and_free(unsafe {
            three_live_kernel_sanitize_f32(
                ThreeLiveKernelSlice { data: n_unit.as_ptr(), len: n_unit.len() },
                2,
                3,
                4,
            )
        });
        assert_eq!(n_clean.len(), 8);
        assert_eq!(n_clean[0], 0.0);
        let n_raw = to_f32_bytes(&[0.0, 1.0, 0.0, 3.0, 4.0, 0.0, 0.0, 0.0, 0.0]);
        let n_norm = read_f32_and_free(unsafe {
            three_live_kernel_sanitize_f32(
                ThreeLiveKernelSlice { data: n_raw.as_ptr(), len: n_raw.len() },
                3,
                3,
                4,
            )
        });
        assert_eq!(n_norm.len(), 17);
        assert_eq!(n_norm[0], 1.0);
        assert!((n_norm[11] - 0.6).abs() < 1e-6 && (n_norm[12] - 0.8).abs() < 1e-6);
        assert_eq!(&n_norm[14..17], &[0.0, 0.0, 0.0]);

        let ao_rgb = to_f32_bytes(&[0.5, 0.5, 0.5, 1.0, 1.0, 1.0]);
        let ao_out = read_f32_and_free(unsafe {
            three_live_kernel_sanitize_f32(
                ThreeLiveKernelSlice { data: ao_rgb.as_ptr(), len: ao_rgb.len() },
                2,
                3,
                5,
            )
        });
        assert_eq!(ao_out.len(), 10);
        assert_eq!(ao_out[0], 1.0);
        assert!((ao_out[8] - 0.5).abs() < 1e-6 && (ao_out[9] - 1.0).abs() < 1e-6);

        let tinted_rgb = to_f32_bytes(&[0.9, 0.2, 0.2]);
        let tinted_out = read_f32_and_free(unsafe {
            three_live_kernel_sanitize_f32(
                ThreeLiveKernelSlice { data: tinted_rgb.as_ptr(), len: tinted_rgb.len() },
                1,
                3,
                5,
            )
        });
        assert_eq!(tinted_out.len(), 8);
        assert_eq!(tinted_out[0], 0.0);

        // 32: format_usda_floats
        let f_bytes = to_f32_bytes(&[0.0, 0.5, 1.0]);
        let f_buf = unsafe {
            three_live_kernel_format_usda_floats(ThreeLiveKernelSlice {
                data: f_bytes.as_ptr(),
                len: f_bytes.len(),
            })
        };
        assert_eq!(f_buf.status, THREE_LIVE_KERNEL_OK);
        let f_str = unsafe {
            std::str::from_utf8(std::slice::from_raw_parts(f_buf.data, f_buf.len))
                .unwrap()
                .to_string()
        };
        unsafe { three_live_kernel_free(f_buf.data, f_buf.capacity) };
        assert_eq!(f_str, "0, 0.5, 1.0");

        // 33: ao_weld_smooth (coplanar weld keeps orthogonal 90-deg corner crisp)
        let ws_p = to_f32_bytes(&[1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        let ws_n = to_f32_bytes(&[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0]);
        let ws_c = to_f32_bytes(&[0.4, 0.4, 0.4, 0.8, 0.8, 0.8, 0.2, 0.2, 0.2]);
        let ws_cnt: Vec<u8> = [1u32, 0, 2, 0].iter().flat_map(|x| x.to_ne_bytes()).collect();
        let ws_prm = to_f32_bytes(&[1.0, 0.0, 0.55, 50.0, 4.0, 9.0, 8000.0]);
        let ws_out = read_f32_and_free(unsafe {
            three_live_kernel_ao_weld_smooth(
                ThreeLiveKernelSlice { data: ws_p.as_ptr(), len: ws_p.len() },
                ThreeLiveKernelSlice { data: ws_n.as_ptr(), len: ws_n.len() },
                ThreeLiveKernelSlice { data: ws_c.as_ptr(), len: ws_c.len() },
                ThreeLiveKernelSlice { data: std::ptr::null(), len: 0 },
                ThreeLiveKernelSlice { data: ws_cnt.as_ptr(), len: ws_cnt.len() },
                ThreeLiveKernelSlice { data: ws_prm.as_ptr(), len: ws_prm.len() },
            )
        });
        assert_eq!(ws_out.len(), 9);
        assert!((ws_out[0] - 0.6).abs() < 1e-6);
        assert!((ws_out[3] - 0.6).abs() < 1e-6);
        assert!((ws_out[6] - 0.2).abs() < 1e-6);

        // 34: material_preset_ext (wood straight vs cathedral, fabric twill vs plain)
        let wood_cat = three_live_kernel_material_preset_ext(
            2, 16, 10, 1, 0.55, 0.35, 0.17, 0.55, 0.35, 0.17, 0.6, 1.0, 2, 1.0, 0, 0.45, 0.024,
            0.5, 0.5, 0,
        );
        let wood_str = three_live_kernel_material_preset_ext(
            2, 16, 10, 1, 0.55, 0.35, 0.17, 0.55, 0.35, 0.17, 0.6, 1.0, 2, 1.0, 1, 0.12, 0.024,
            0.5, 0.5, 0,
        );
        assert_eq!(wood_cat.status, THREE_LIVE_KERNEL_OK);
        assert_eq!(wood_str.status, THREE_LIVE_KERNEL_OK);
        assert_eq!(wood_cat.len, 4 + 16 * 16 * 4 * 3);
        assert_eq!(wood_str.len, 4 + 16 * 16 * 4 * 3);
        let cat_bytes = unsafe { std::slice::from_raw_parts(wood_cat.data, wood_cat.len).to_vec() };
        let str_bytes = unsafe { std::slice::from_raw_parts(wood_str.data, wood_str.len).to_vec() };
        unsafe {
            three_live_kernel_free(wood_cat.data, wood_cat.capacity);
            three_live_kernel_free(wood_str.data, wood_str.capacity);
        }
        assert_ne!(cat_bytes, str_bytes, "straight wood grain must differ from cathedral grain");
    }
}
