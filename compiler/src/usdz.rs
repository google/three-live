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

//! High-performance native Rust accelerators for Apple USDZ export.
//!
//! Provides hardware-accelerated CRC-32, rapid USDA floating-point formatting,
//! and 64-byte payload-aligned uncompressed ZIP archiving for Apple RealityKit.
//!
//! Note on scene environment metadata: USD lacks a native universal distance-fog
//! prim, so `three-live/src/three-convert.ts` preserves `extras.xr.{fog,sky,solar}`
//! (alongside `bloom`) in the root prim's `customData = { dictionary xr = { ... } }`
//! metadata during USDA generation.

use crate::constants::active_limits;
#[cfg(feature = "boa")]
use boa_engine::{
    js_string,
    object::{
        builtins::{JsArray, JsArrayBuffer, JsTypedArray, JsUint8Array},
        IndexPropertyValues,
    },
    Context, JsNativeError, JsResult, JsStr, JsString, JsValue, NativeFunction,
};

/// Rejects a zero-copy native-hook input larger than the per-context heap ceiling.
///
/// The slow `extract_byte_buffer` fallback has always enforced this, but the fast
/// paths below slice the backing `ArrayBuffer` directly and were unbounded. Because
/// these hooks are installed as frozen, non-deletable globals, a script could hand
/// one an arbitrarily large buffer and force a proportional Rust allocation — and a
/// Rust allocation failure aborts the process, which `catch_unwind` cannot contain.
#[cfg(feature = "boa")]
#[inline]
fn check_native_input_size(len: usize, hook: &str) -> JsResult<()> {
    let max_heap = active_limits().max_heap_bytes;
    if len > max_heap {
        return Err(JsNativeError::range()
            .with_message(format!(
                "{} input ({} bytes) exceeds SECURITY_3D_MAX_HEAP_BYTES ({})",
                hook, len, max_heap
            ))
            .into());
    }
    Ok(())
}

/// Precomputed IEEE 802.3 CRC-32 slicing-by-8 lookup tables generated at compile time.
const CRC_TABLES: [[u32; 256]; 8] = {
    let mut tables = [[0u32; 256]; 8];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            if c & 1 != 0 {
                c = 0xedb88320 ^ (c >> 1);
            } else {
                c >>= 1;
            }
            k += 1;
        }
        tables[0][i] = c;
        i += 1;
    }
    let mut t = 1;
    while t < 8 {
        let mut i = 0;
        while i < 256 {
            let prev = tables[t - 1][i];
            tables[t][i] = (prev >> 8) ^ tables[0][(prev & 0xff) as usize];
            i += 1;
        }
        t += 1;
    }
    tables
};

/// Updates a running (pre-inverted) IEEE 802.3 CRC-32 accumulator using slicing-by-8.
#[inline]
fn update_crc32(mut crc: u32, bytes: &[u8]) -> u32 {
    let (chunks, tail) = bytes.as_chunks::<8>();
    for chunk in chunks {
        let lo = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) ^ crc;
        let hi = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]);
        crc = CRC_TABLES[7][(lo & 0xff) as usize]
            ^ CRC_TABLES[6][((lo >> 8) & 0xff) as usize]
            ^ CRC_TABLES[5][((lo >> 16) & 0xff) as usize]
            ^ CRC_TABLES[4][((lo >> 24) & 0xff) as usize]
            ^ CRC_TABLES[3][(hi & 0xff) as usize]
            ^ CRC_TABLES[2][((hi >> 8) & 0xff) as usize]
            ^ CRC_TABLES[1][((hi >> 16) & 0xff) as usize]
            ^ CRC_TABLES[0][((hi >> 24) & 0xff) as usize];
    }
    for &b in tail {
        crc = (crc >> 8) ^ CRC_TABLES[0][((crc ^ (b as u32)) & 0xff) as usize];
    }
    crc
}

/// Calculates the standard IEEE 802.3 CRC-32 checksum of a byte slice.
pub fn calculate_crc32(bytes: &[u8]) -> u32 {
    update_crc32(0xffff_ffffu32, bytes) ^ 0xffff_ffffu32
}

/// Appends the ASCII decimal representation of `v` without heap allocation.
#[inline]
fn push_u64_ascii(mut v: u64, out: &mut Vec<u8>) {
    let mut buf = [0u8; 20];
    let mut i = 20;
    loop {
        i -= 1;
        buf[i] = b'0' + (v % 10) as u8;
        v /= 10;
        if v == 0 {
            break;
        }
    }
    out.extend_from_slice(&buf[i..]);
}

/// Appends a single 32-bit float in compact USDA ASCII syntax without per-value heap allocation.
///
/// Matches `format!("{:.5}", n)` with trailing zeros trimmed (preserving `.0` for integers)
/// bit-for-bit across all normal `f32` values in `[1e-5, 1e12)`: `f32` has 24 significand bits
/// and `100_000 = 2^5 * 5^5` adds 12 bits (`36 <= 53`), so `(abs as f64) * 100_000.0` is exact
/// and `round_ties_even()` performs exact IEEE-754 half-to-even rounding.
#[inline]
fn push_f32_usda(n: f32, out: &mut Vec<u8>) {
    if !n.is_finite() || n == 0.0 {
        out.push(b'0');
        return;
    }
    let abs = n.abs();
    // Five fixed decimals is compact and matches USDA convention at the scales models
    // normally use, but it rounds anything below 1e-5 away to zero. Geometry authored
    // in meters with millimeter detail lives exactly there, and collapsing it
    // degenerates the mesh. Below the threshold, fall back to the shortest round-trip
    // decimal form — Rust's `Display` never renders f32 in scientific notation, so the
    // result stays directly parseable as USDA.
    if abs < 1e-5 {
        use std::io::Write;
        let _ = write!(out, "{}", n);
        return;
    }
    if abs < 1e12 {
        if n.is_sign_negative() {
            out.push(b'-');
        }
        let scaled = ((abs as f64) * 100_000.0).round_ties_even() as u64;
        let int_part = scaled / 100_000;
        let frac = (scaled % 100_000) as u32;
        push_u64_ascii(int_part, out);
        out.push(b'.');
        if frac == 0 {
            out.push(b'0');
        } else {
            let fbuf = [
                b'0' + (frac / 10_000) as u8,
                b'0' + ((frac / 1_000) % 10) as u8,
                b'0' + ((frac / 100) % 10) as u8,
                b'0' + ((frac / 10) % 10) as u8,
                b'0' + (frac % 10) as u8,
            ];
            let mut end = 5;
            while end > 1 && fbuf[end - 1] == b'0' {
                end -= 1;
            }
            out.extend_from_slice(&fbuf[..end]);
        }
        return;
    }
    let raw = format!("{:.5}", n);
    let trimmed = raw.trim_end_matches('0');
    out.extend_from_slice(trimmed.as_bytes());
    if trimmed.ends_with('.') {
        out.push(b'0');
    } else if !trimmed.contains('.') {
        out.extend_from_slice(b".0");
    }
}

#[cfg(feature = "boa")]
#[inline]
fn ascii_bytes_to_js_string(bytes: &[u8]) -> JsString {
    debug_assert!(bytes.is_ascii());
    JsString::from(JsStr::latin1(bytes))
}

/// Rapidly formats a flat slice of 3D point triplets into USDA point3f syntax.
pub fn format_usda_points(positions: &[f32]) -> String {
    let pos_count = positions.len() / 3;
    let mut out = Vec::with_capacity(pos_count * 32);
    for (i, tri) in positions.as_chunks::<3>().0.iter().enumerate() {
        out.push(b'(');
        push_f32_usda(tri[0], &mut out);
        out.extend_from_slice(b", ");
        push_f32_usda(tri[1], &mut out);
        out.extend_from_slice(b", ");
        push_f32_usda(tri[2], &mut out);
        out.push(b')');
        if i + 1 < pos_count {
            out.extend_from_slice(b", ");
        }
    }
    String::from_utf8(out).unwrap_or_default()
}

/// Rapidly formats a flat slice of scalar floats into USDA `float[]` body syntax.
pub fn format_usda_floats(values: &[f32]) -> String {
    let count = values.len();
    let mut out = Vec::with_capacity(count * 10);
    for (i, &v) in values.iter().enumerate() {
        push_f32_usda(v, &mut out);
        if i + 1 < count {
            out.extend_from_slice(b", ");
        }
    }
    String::from_utf8(out).unwrap_or_default()
}

/// An entry in a USDZ zip archive.
#[derive(Debug, Clone)]
pub struct ZipEntry {
    pub filename: String,
    pub data: Vec<u8>,
}

/// Borrowed view of an entry in a USDZ zip archive for zero-copy assembly.
#[derive(Debug, Clone, Copy)]
pub struct ZipEntryRef<'a> {
    pub filename: &'a str,
    pub data: &'a [u8],
}

#[cfg(feature = "boa")]
thread_local! {
    static CAPTURE_USDZ_DIRECT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static STASHED_USDZ_BYTES: std::cell::RefCell<Option<Vec<u8>>> = const { std::cell::RefCell::new(None) };
    static CAPTURE_GLB_DIRECT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static STASHED_GLB_BYTES: std::cell::RefCell<Option<Vec<u8>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(feature = "boa")]
struct DirectCaptureGuard;

#[cfg(feature = "boa")]
impl Drop for DirectCaptureGuard {
    fn drop(&mut self) {
        CAPTURE_USDZ_DIRECT.with(|c| c.set(false));
        STASHED_USDZ_BYTES.with(|s| {
            let _ = s.borrow_mut().take();
        });
    }
}

/// Runs a closure with direct Rust USDZ buffer capture enabled, bypassing the Boa JS heap
/// round-trip.
#[cfg(feature = "boa")]
pub fn with_direct_usdz_capture<F, R>(f: F) -> (R, Option<Vec<u8>>)
where
    F: FnOnce() -> R,
{
    let _guard = DirectCaptureGuard;
    CAPTURE_USDZ_DIRECT.with(|c| c.set(true));
    STASHED_USDZ_BYTES.with(|s| *s.borrow_mut() = None);
    let res = f();
    let captured = STASHED_USDZ_BYTES.with(|s| s.borrow_mut().take());
    (res, captured)
}

#[cfg(feature = "boa")]
struct DirectGlbCaptureGuard;

#[cfg(feature = "boa")]
impl Drop for DirectGlbCaptureGuard {
    fn drop(&mut self) {
        CAPTURE_GLB_DIRECT.with(|c| c.set(false));
        STASHED_GLB_BYTES.with(|s| {
            let _ = s.borrow_mut().take();
        });
    }
}

/// Runs a closure with direct Rust GLB buffer capture enabled, capturing the `Uint8Array`
/// emitted by `sceneToGLB` without returning or re-extracting a JS TypedArray value.
#[cfg(feature = "boa")]
pub fn with_direct_glb_capture<F, R>(f: F) -> (R, Option<Vec<u8>>)
where
    F: FnOnce() -> R,
{
    let _guard = DirectGlbCaptureGuard;
    CAPTURE_GLB_DIRECT.with(|c| c.set(true));
    STASHED_GLB_BYTES.with(|s| *s.borrow_mut() = None);
    let res = f();
    let captured = STASHED_GLB_BYTES.with(|s| s.borrow_mut().take());
    (res, captured)
}

/// Creates a Boa `JsUint8Array` from a byte slice with a single exact-sized 64-byte aligned
/// allocation, avoiding `JsUint8Array::from_iter`'s `FlatMap` `size_hint() == 0` reallocation loop.
#[cfg(feature = "boa")]
pub fn js_uint8_array_from_slice(slice: &[u8], context: &mut Context) -> JsResult<JsUint8Array> {
    let mut aligned = boa_engine::object::builtins::AlignedVec::with_capacity(64, slice.len());
    aligned.extend_from_slice(slice);
    let arr_buf = JsArrayBuffer::from_byte_block(aligned, context)?;
    JsUint8Array::from_array_buffer(arr_buf, context)
}

/// Sanitizes a ZIP entry filename to prevent Zip Slip path traversal (`../`, leading `/`)
/// and enforces the 255-byte filename length limit.
pub fn sanitize_zip_filename(name: &str, idx: usize) -> String {
    let segments: Vec<String> = name
        .replace('\\', "/")
        .split('/')
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .map(|seg| {
            seg.chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '_' || *c == '-')
                .collect::<String>()
        })
        .filter(|seg| !seg.is_empty() && seg != "." && seg != "..")
        .collect();
    let joined = segments.join("/");
    if joined.is_empty() {
        format!("file_{}.bin", idx)
    } else if joined.len() > 255 {
        joined[..255].to_string()
    } else {
        joined
    }
}

/// Shared zero-copy 64-byte-aligned Store ZIP writer accepting either single-slice or
/// multi-chunk payloads without materializing a joined intermediate buffer.
fn try_build_usdz_zip_with<T, FName, FVisit>(
    entries: &[T],
    name_of: FName,
    mut visit_chunks: FVisit,
) -> Result<Vec<u8>, String>
where
    FName: Fn(&T) -> &str,
    FVisit: FnMut(&T, &mut dyn FnMut(&[u8])),
{
    if entries.len() > u16::MAX as usize {
        return Err(format!("Too many ZIP entries ({})", entries.len()));
    }

    struct LocalHeaderMeta {
        offset: u32,
        uncompressed_size: u32,
        crc: u32,
        filename_bytes: Vec<u8>,
        extra_padding: u16,
    }

    let max_usdz_archive_bytes = active_limits().max_usdz_archive_bytes();
    let mut file_headers = Vec::with_capacity(entries.len());
    let mut current_offset = 0usize;

    for (i, entry) in entries.iter().enumerate() {
        let safe_name = sanitize_zip_filename(name_of(entry), i);
        let filename_bytes = safe_name.into_bytes();
        if filename_bytes.len() > u16::MAX as usize {
            return Err(format!("Filename too long in entry {}", i));
        }

        let mut data_len = 0usize;
        let mut crc_acc = 0xffff_ffffu32;
        let mut overflowed = false;
        visit_chunks(entry, &mut |chunk| {
            if overflowed {
                return;
            }
            match data_len.checked_add(chunk.len()) {
                Some(next) => {
                    data_len = next;
                    crc_acc = update_crc32(crc_acc, chunk);
                }
                None => overflowed = true,
            }
        });
        if overflowed {
            return Err(format!("Entry {} data size exceeds 4GB limit", i));
        }
        let uncompressed_size = u32::try_from(data_len)
            .map_err(|_| format!("Entry {} data size exceeds 4GB limit", i))?;
        let offset_u32 = u32::try_from(current_offset)
            .map_err(|_| "ZIP archive offset exceeds 4GB limit".to_string())?;
        let crc = crc_acc ^ 0xffff_ffffu32;

        let local_header_base = 30 + filename_bytes.len();
        let potential_data_offset = current_offset + local_header_base;
        let rem = potential_data_offset % 64;
        let mut extra_padding = if rem != 0 { 64 - rem } else { 0 };

        // ZIP extra fields require at least 4 bytes for standard sub-header ID and length
        if extra_padding > 0 && extra_padding < 4 {
            extra_padding += 64;
        }

        let header_len = local_header_base + extra_padding;
        file_headers.push(LocalHeaderMeta {
            offset: offset_u32,
            uncompressed_size,
            crc,
            filename_bytes,
            extra_padding: extra_padding as u16,
        });

        current_offset = current_offset
            .checked_add(header_len)
            .and_then(|v| v.checked_add(data_len))
            .ok_or_else(|| "ZIP archive total size overflow".to_string())?;
    }

    let central_dir_start = current_offset;
    let mut central_dir_size = 0usize;
    for h in &file_headers {
        central_dir_size = central_dir_size
            .checked_add(46 + h.filename_bytes.len())
            .ok_or_else(|| "Central directory size overflow".to_string())?;
    }
    let exact_total_size = central_dir_start
        .checked_add(central_dir_size)
        .and_then(|v| v.checked_add(22))
        .ok_or_else(|| "ZIP total size overflow".to_string())?;

    // Enforce maximum archive size budget (2x heap limit; 32 MB in strict mode)
    if exact_total_size > max_usdz_archive_bytes {
        return Err(format!(
            "USDZ archive size ({} bytes) exceeds maximum allowed ceiling ({} bytes)",
            exact_total_size, max_usdz_archive_bytes
        ));
    }

    let cd_start_u32 = u32::try_from(central_dir_start)
        .map_err(|_| "Central directory offset exceeds 4GB limit".to_string())?;
    let cd_size_u32 = u32::try_from(central_dir_size)
        .map_err(|_| "Central directory size exceeds 4GB limit".to_string())?;

    let mut output = Vec::with_capacity(exact_total_size);

    for (entry, h) in entries.iter().zip(file_headers.iter()) {
        // 1. Local File Header (30 bytes base + filename + extra padding)
        output.extend_from_slice(&0x04034b50u32.to_le_bytes());
        output.extend_from_slice(&20u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u32.to_le_bytes());
        output.extend_from_slice(&h.crc.to_le_bytes());
        output.extend_from_slice(&h.uncompressed_size.to_le_bytes());
        output.extend_from_slice(&h.uncompressed_size.to_le_bytes());
        output.extend_from_slice(&(h.filename_bytes.len() as u16).to_le_bytes());
        output.extend_from_slice(&h.extra_padding.to_le_bytes());
        output.extend_from_slice(&h.filename_bytes);

        let extra_pad = h.extra_padding as usize;
        if extra_pad >= 4 {
            output.extend_from_slice(&0x1986u16.to_le_bytes());
            output.extend_from_slice(&((extra_pad - 4) as u16).to_le_bytes());
            output.resize(output.len() + (extra_pad - 4), 0);
        } else if extra_pad > 0 {
            output.resize(output.len() + extra_pad, 0);
        }

        // 2. Payload bytes
        visit_chunks(entry, &mut |chunk| output.extend_from_slice(chunk));
    }

    // 3. Central Directory Records
    for h in &file_headers {
        output.extend_from_slice(&0x02014b50u32.to_le_bytes());
        output.extend_from_slice(&20u16.to_le_bytes());
        output.extend_from_slice(&20u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u32.to_le_bytes());
        output.extend_from_slice(&h.crc.to_le_bytes());
        output.extend_from_slice(&h.uncompressed_size.to_le_bytes());
        output.extend_from_slice(&h.uncompressed_size.to_le_bytes());
        output.extend_from_slice(&(h.filename_bytes.len() as u16).to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u32.to_le_bytes());
        output.extend_from_slice(&h.offset.to_le_bytes());
        output.extend_from_slice(&h.filename_bytes);
    }

    // 4. End of Central Directory Record (22 bytes, signature 0x06054b50)
    let entries_count = file_headers.len() as u16;
    output.extend_from_slice(&0x06054b50u32.to_le_bytes());
    output.extend_from_slice(&0u16.to_le_bytes());
    output.extend_from_slice(&0u16.to_le_bytes());
    output.extend_from_slice(&entries_count.to_le_bytes());
    output.extend_from_slice(&entries_count.to_le_bytes());
    output.extend_from_slice(&cd_size_u32.to_le_bytes());
    output.extend_from_slice(&cd_start_u32.to_le_bytes());
    output.extend_from_slice(&0u16.to_le_bytes());

    debug_assert_eq!(output.len(), exact_total_size);
    Ok(output)
}

/// Fallible version of `build_usdz_zip_refs` that enforces entry count, filename length,
/// and total output buffer size limits to prevent integer truncation and OOM aborts.
pub fn try_build_usdz_zip_refs(entries: &[ZipEntryRef<'_>]) -> Result<Vec<u8>, String> {
    try_build_usdz_zip_with(entries, |e| e.filename, |e, emit| emit(e.data))
}

/// Packs borrowed file slices into a ZIP archive with strict Apple 64-byte payload offset alignment
/// using a single exact-capacity allocation and zero intermediate buffers.
pub fn build_usdz_zip_refs(entries: &[ZipEntryRef<'_>]) -> Vec<u8> {
    try_build_usdz_zip_refs(entries).unwrap_or_default()
}

/// Packs owned `ZipEntry` items into a 64-byte aligned USDZ ZIP archive.
pub fn build_usdz_zip(entries: &[ZipEntry]) -> Vec<u8> {
    let refs: Vec<ZipEntryRef<'_>> =
        entries.iter().map(|e| ZipEntryRef { filename: &e.filename, data: &e.data }).collect();
    build_usdz_zip_refs(&refs)
}

/// Helper to extract binary buffer bytes from either a TypedArray, ArrayBuffer, or Array.
#[cfg(feature = "boa")]
pub fn extract_byte_buffer(val: &JsValue, context: &mut Context) -> Result<Vec<u8>, String> {
    if let Some(obj) = val.as_object() {
        if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
            let buf_val =
                typed_arr.buffer(context).map_err(|e| format!("Buffer access error: {}", e))?;
            if let Some(buf_obj) = buf_val.as_object() {
                if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) {
                    if let Some(data) = arr_buf.data() {
                        let offset = typed_arr.byte_offset(context).unwrap_or(0);
                        let len = typed_arr.byte_length(context).unwrap_or(0);
                        let start = offset.min(data.len());
                        let end = offset.saturating_add(len).min(data.len());
                        let slice = &data[start..end];
                        let max_heap = active_limits().max_heap_bytes;
                        if slice.len() > max_heap {
                            return Err(format!(
                                "Buffer length ({}) exceeds SECURITY_3D_MAX_HEAP_BYTES ({})",
                                slice.len(),
                                max_heap
                            ));
                        }
                        return Ok(slice.to_vec());
                    }
                }
            }
        }
        if let Ok(arr_buf) = JsArrayBuffer::from_object(obj.clone()) {
            if let Some(data) = arr_buf.data() {
                let max_heap = active_limits().max_heap_bytes;
                if data.len() > max_heap {
                    return Err(format!(
                        "ArrayBuffer length ({}) exceeds SECURITY_3D_MAX_HEAP_BYTES ({})",
                        data.len(),
                        max_heap
                    ));
                }
                return Ok(data.to_vec());
            }
        }
        if let Ok(js_arr) = JsArray::from_object(obj.clone()) {
            let len = js_arr.length(context).unwrap_or(0) as usize;
            let max_heap = active_limits().max_heap_bytes;
            if len > max_heap {
                return Err(format!(
                    "Array length ({}) exceeds SECURITY_3D_MAX_HEAP_BYTES ({})",
                    len, max_heap
                ));
            }
            let mut bytes = Vec::with_capacity(len);
            for i in 0..len {
                let v = js_arr.at(i as i64, context).unwrap_or(JsValue::undefined());
                bytes.push(v.as_number().unwrap_or(0.0) as u8);
            }
            return Ok(bytes);
        }
    }
    Ok(Vec::new())
}

/// Native Boa hook for computing CRC-32 without copying `ArrayBuffer` memory.
#[cfg(feature = "boa")]
pub fn native_crc32(_this: &JsValue, args: &[JsValue], context: &mut Context) -> JsResult<JsValue> {
    if let Some(val) = args.first() {
        if let Some(obj) = val.as_object() {
            if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
                if let Ok(buf_val) = typed_arr.buffer(context) {
                    if let Some(buf_obj) = buf_val.as_object() {
                        if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) {
                            let offset = typed_arr.byte_offset(context).unwrap_or(0);
                            let len = typed_arr.byte_length(context).unwrap_or(0);
                            if let Some(data) = arr_buf.data() {
                                let end = offset.saturating_add(len).min(data.len());
                                let start = offset.min(end);
                                let slice = &data[start..end];
                                check_native_input_size(slice.len(), "native_crc32")?;
                                return Ok(JsValue::new(calculate_crc32(slice)));
                            }
                        }
                    }
                }
            } else if let Ok(arr_buf) = JsArrayBuffer::from_object(obj.clone()) {
                if let Some(data) = arr_buf.data() {
                    check_native_input_size(data.len(), "native_crc32")?;
                    return Ok(JsValue::new(calculate_crc32(&data)));
                }
            }
        }
        let bytes =
            extract_byte_buffer(val, context).map_err(|e| JsNativeError::typ().with_message(e))?;
        return Ok(JsValue::new(calculate_crc32(&bytes)));
    }
    Ok(JsValue::new(calculate_crc32(&[])))
}

fn format_usda_points_ascii(bytes: &[u8]) -> Vec<u8> {
    let chunks = bytes.as_chunks::<12>().0;
    let pos_count = chunks.len();
    let mut out = Vec::with_capacity(pos_count * 32);
    for (i, c) in chunks.iter().enumerate() {
        let x = f32::from_ne_bytes([c[0], c[1], c[2], c[3]]);
        let y = f32::from_ne_bytes([c[4], c[5], c[6], c[7]]);
        let z = f32::from_ne_bytes([c[8], c[9], c[10], c[11]]);
        out.push(b'(');
        push_f32_usda(x, &mut out);
        out.extend_from_slice(b", ");
        push_f32_usda(y, &mut out);
        out.extend_from_slice(b", ");
        push_f32_usda(z, &mut out);
        out.push(b')');
        if i + 1 < pos_count {
            out.extend_from_slice(b", ");
        }
    }
    out
}

/// Formats USDA point3f triplets directly from raw IEEE-754 float bytes without intermediate
/// Vec<f32> allocation.
pub fn format_usda_points_from_bytes(bytes: &[u8]) -> String {
    String::from_utf8(format_usda_points_ascii(bytes)).unwrap_or_default()
}

/// Native Boa hook for formatting USDA points directly from JS TypedArray buffers.
#[cfg(feature = "boa")]
pub fn native_format_usda_points(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    if let Some(val) = args.first() {
        if let Some(obj) = val.as_object() {
            if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
                if typed_arr.kind()
                    == Some(boa_engine::builtins::typed_array::TypedArrayKind::Float32)
                {
                    if let Ok(buf_val) = typed_arr.buffer(context) {
                        if let Some(buf_obj) = buf_val.as_object() {
                            if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) {
                                let offset = typed_arr.byte_offset(context).unwrap_or(0);
                                let len = typed_arr.byte_length(context).unwrap_or(0);
                                if let Some(data) = arr_buf.data() {
                                    let end = offset.saturating_add(len).min(data.len());
                                    let start = offset.min(end);
                                    let slice = &data[start..end];
                                    check_native_input_size(
                                        slice.len(),
                                        "native_format_usda_points",
                                    )?;
                                    let formatted = format_usda_points_ascii(slice);
                                    return Ok(JsValue::from(ascii_bytes_to_js_string(&formatted)));
                                }
                            }
                        }
                    }
                }
            }
        }
        let positions = crate::engine::extract_float_buffer(val, context)
            .map_err(|e| JsNativeError::typ().with_message(e))?;
        let formatted = format_usda_points(&positions);
        return Ok(JsValue::from(ascii_bytes_to_js_string(formatted.as_bytes())));
    }
    Ok(JsValue::from(js_string!("")))
}

fn format_usda_uvs_ascii(bytes: &[u8]) -> Vec<u8> {
    let chunks = bytes.as_chunks::<8>().0;
    let uv_count = chunks.len();
    let mut out = Vec::with_capacity(uv_count * 24);
    for (i, c) in chunks.iter().enumerate() {
        let u = f32::from_ne_bytes([c[0], c[1], c[2], c[3]]);
        let v = f32::from_ne_bytes([c[4], c[5], c[6], c[7]]);
        out.push(b'(');
        push_f32_usda(u, &mut out);
        out.extend_from_slice(b", ");
        push_f32_usda(1.0 - v, &mut out);
        out.push(b')');
        if i + 1 < uv_count {
            out.extend_from_slice(b", ");
        }
    }
    out
}

/// Formats USDA texCoord2f (u, 1 - v) pairs directly from raw IEEE-754 float bytes.
pub fn format_usda_uvs_from_bytes(bytes: &[u8]) -> String {
    String::from_utf8(format_usda_uvs_ascii(bytes)).unwrap_or_default()
}

/// Native Boa hook for formatting USDA UVs directly from JS Float32Array buffers.
#[cfg(feature = "boa")]
pub fn native_format_usda_uvs(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    if let Some(val) = args.first() {
        if let Some(obj) = val.as_object() {
            if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
                if typed_arr.kind()
                    == Some(boa_engine::builtins::typed_array::TypedArrayKind::Float32)
                {
                    if let Ok(buf_val) = typed_arr.buffer(context) {
                        if let Some(buf_obj) = buf_val.as_object() {
                            if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) {
                                let offset = typed_arr.byte_offset(context).unwrap_or(0);
                                let len = typed_arr.byte_length(context).unwrap_or(0);
                                if let Some(data) = arr_buf.data() {
                                    let end = offset.saturating_add(len).min(data.len());
                                    let start = offset.min(end);
                                    let slice = &data[start..end];
                                    check_native_input_size(slice.len(), "native_format_usda_uvs")?;
                                    let formatted = format_usda_uvs_ascii(slice);
                                    return Ok(JsValue::from(ascii_bytes_to_js_string(&formatted)));
                                }
                            }
                        }
                    }
                }
            }
        }
        let uvs = crate::engine::extract_float_buffer(val, context)
            .map_err(|e| JsNativeError::typ().with_message(e))?;
        let pairs = uvs.as_chunks::<2>().0;
        let uv_count = pairs.len();
        let mut out = Vec::with_capacity(uv_count * 24);
        for (i, p) in pairs.iter().enumerate() {
            out.push(b'(');
            push_f32_usda(p[0], &mut out);
            out.extend_from_slice(b", ");
            push_f32_usda(1.0 - p[1], &mut out);
            out.push(b')');
            if i + 1 < uv_count {
                out.extend_from_slice(b", ");
            }
        }
        return Ok(JsValue::from(ascii_bytes_to_js_string(&out)));
    }
    Ok(JsValue::from(js_string!("")))
}

fn format_usda_floats_ascii(bytes: &[u8]) -> Vec<u8> {
    let chunks = bytes.as_chunks::<4>().0;
    let count = chunks.len();
    let mut out = Vec::with_capacity(count * 10);
    for (i, c) in chunks.iter().enumerate() {
        push_f32_usda(f32::from_ne_bytes(*c), &mut out);
        if i + 1 < count {
            out.extend_from_slice(b", ");
        }
    }
    out
}

/// Formats USDA scalar `float[]` values directly from raw IEEE-754 `f32` bytes.
pub fn format_usda_floats_from_bytes(bytes: &[u8]) -> String {
    String::from_utf8(format_usda_floats_ascii(bytes)).unwrap_or_default()
}

/// Native Boa hook for formatting USDA scalar `float[]` arrays directly from JS Float32Array buffers.
#[cfg(feature = "boa")]
pub fn native_format_usda_floats(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    if let Some(val) = args.first() {
        if let Some(obj) = val.as_object() {
            if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
                if typed_arr.kind()
                    == Some(boa_engine::builtins::typed_array::TypedArrayKind::Float32)
                {
                    if let Ok(buf_val) = typed_arr.buffer(context) {
                        if let Some(buf_obj) = buf_val.as_object() {
                            if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) {
                                let offset = typed_arr.byte_offset(context).unwrap_or(0);
                                let len = typed_arr.byte_length(context).unwrap_or(0);
                                if let Some(data) = arr_buf.data() {
                                    let end = offset.saturating_add(len).min(data.len());
                                    let start = offset.min(end);
                                    let slice = &data[start..end];
                                    check_native_input_size(
                                        slice.len(),
                                        "native_format_usda_floats",
                                    )?;
                                    let formatted = format_usda_floats_ascii(slice);
                                    return Ok(JsValue::from(ascii_bytes_to_js_string(&formatted)));
                                }
                            }
                        }
                    }
                }
            }
        }
        let values = crate::engine::extract_float_buffer(val, context)
            .map_err(|e| JsNativeError::typ().with_message(e))?;
        let formatted = format_usda_floats(&values);
        return Ok(JsValue::from(ascii_bytes_to_js_string(formatted.as_bytes())));
    }
    Ok(JsValue::from(js_string!("")))
}

fn format_usda_ints_ascii(slice: &[u8], is_u16: bool) -> Vec<u8> {
    if is_u16 {
        let chunks = slice.as_chunks::<2>().0;
        let count = chunks.len();
        let mut out = Vec::with_capacity(count * 7);
        for (i, c) in chunks.iter().enumerate() {
            push_u64_ascii(u16::from_ne_bytes(*c) as u64, &mut out);
            if i + 1 < count {
                out.extend_from_slice(b", ");
            }
        }
        out
    } else {
        let chunks = slice.as_chunks::<4>().0;
        let count = chunks.len();
        let mut out = Vec::with_capacity(count * 8);
        for (i, c) in chunks.iter().enumerate() {
            push_u64_ascii(u32::from_ne_bytes(*c) as u64, &mut out);
            if i + 1 < count {
                out.extend_from_slice(b", ");
            }
        }
        out
    }
}

/// Formats USDA integer index arrays directly from raw `u16` (`is_u16 = true`) or `u32` bytes.
pub fn format_usda_ints_from_bytes(slice: &[u8], is_u16: bool) -> String {
    String::from_utf8(format_usda_ints_ascii(slice, is_u16)).unwrap_or_default()
}

/// Native Boa hook for formatting integer index arrays directly from JS Uint16Array/Uint32Array.
#[cfg(feature = "boa")]
pub fn native_format_usda_ints(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    if let Some(val) = args.first() {
        if let Some(obj) = val.as_object() {
            if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
                if let Ok(buf_val) = typed_arr.buffer(context) {
                    if let Some(buf_obj) = buf_val.as_object() {
                        if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) {
                            let offset = typed_arr.byte_offset(context).unwrap_or(0);
                            let len = typed_arr.byte_length(context).unwrap_or(0);
                            if let Some(data) = arr_buf.data() {
                                let end = offset.saturating_add(len).min(data.len());
                                let start = offset.min(end);
                                let slice = &data[start..end];
                                check_native_input_size(slice.len(), "native_format_usda_ints")?;
                                let is_u16 = typed_arr.kind()
                                    == Some(
                                        boa_engine::builtins::typed_array::TypedArrayKind::Uint16,
                                    );
                                let out = format_usda_ints_ascii(slice, is_u16);
                                return Ok(JsValue::from(ascii_bytes_to_js_string(&out)));
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(JsValue::from(js_string!("")))
}

#[cfg(feature = "boa")]
enum ZipStringChunk {
    /// Pure-ASCII Latin-1 `JsString` whose backing bytes are already valid UTF-8 (zero copy).
    Ascii(JsString),
    /// Non-ASCII UTF-8 encoded string bytes.
    Utf8(Vec<u8>),
}

#[cfg(feature = "boa")]
impl ZipStringChunk {
    #[inline]
    fn from_js_string(s: JsString) -> (Self, usize) {
        if let Some(lat) = s.as_str().as_latin1() {
            if lat.is_ascii() {
                let len = lat.len();
                return (Self::Ascii(s), len);
            }
        }
        let bytes = s.to_std_string_escaped().into_bytes();
        let len = bytes.len();
        (Self::Utf8(bytes), len)
    }

    #[inline]
    fn with_bytes(&self, f: &mut dyn FnMut(&[u8])) {
        match self {
            Self::Ascii(s) => {
                if let Some(lat) = s.as_str().as_latin1() {
                    f(lat);
                }
            }
            Self::Utf8(v) => f(v.as_slice()),
        }
    }
}

/// Native Boa hook for assembling a 64-byte aligned USDZ ZIP package with zero entry copies.
///
/// Entries may provide `data` as a `Uint8Array` / `ArrayBuffer` / `string` or `dataChunks` as
/// a `string[]` (streamed straight into CRC-32 and the aligned ZIP buffer without joining a
/// giant JS string or allocating an intermediate `Uint8Array`).
#[cfg(feature = "boa")]
pub fn native_build_usdz_zip(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    enum RawEntrySource {
        ArrayBuf { buf: JsArrayBuffer, offset: usize, len: usize },
        Owned(Vec<u8>),
        StrChunks(Vec<ZipStringChunk>),
    }

    let entries_val =
        args.first().ok_or_else(|| JsNativeError::typ().with_message("Expected entries array"))?;

    let entries_obj = entries_val
        .as_object()
        .ok_or_else(|| JsNativeError::typ().with_message("Entries must be an array"))?;

    let js_arr = JsArray::from_object(entries_obj.clone())
        .map_err(|e| JsNativeError::typ().with_message(format!("Not an array: {}", e)))?;

    let len = js_arr
        .length(context)
        .map_err(|e| JsNativeError::typ().with_message(format!("Array length error: {}", e)))?
        as usize;

    const MAX_ZIP_ENTRIES: usize = 1024;
    if len > MAX_ZIP_ENTRIES {
        return Err(JsNativeError::range()
            .with_message(format!(
                "USDZ archive entry count ({}) exceeds limit ({})",
                len, MAX_ZIP_ENTRIES
            ))
            .into());
    }

    let max_archive_bytes = active_limits().max_usdz_archive_bytes();
    let mut raw_entries = Vec::with_capacity(len);
    for i in 0..len {
        let item_val = js_arr
            .at(i as i64, context)
            .map_err(|e| JsNativeError::typ().with_message(format!("Item error: {}", e)))?;
        let item_obj = item_val.as_object().ok_or_else(|| {
            JsNativeError::typ().with_message(format!("Entry {} must be an object", i))
        })?;

        let raw_filename = item_obj
            .get(js_string!("filename"), context)
            .ok()
            .and_then(|v| v.as_string().map(|s| s.to_std_string_escaped()))
            .unwrap_or_else(|| format!("file_{}", i));
        let filename = sanitize_zip_filename(&raw_filename, i);

        let chunks_val =
            item_obj.get(js_string!("dataChunks"), context).unwrap_or(JsValue::undefined());

        let mut source_opt = None;
        if let Some(chunks_obj) = chunks_val.as_object() {
            if let Ok(chunks_arr) = JsArray::from_object(chunks_obj.clone()) {
                let c_len = chunks_arr.length(context)? as usize;
                let mut out_chunks = Vec::with_capacity(c_len);
                let mut total_bytes = 0usize;
                let fast_done = {
                    let borrowed = chunks_obj.borrow();
                    if chunks_obj.is_array() {
                        if let IndexPropertyValues::DenseElement(iter) =
                            borrowed.properties().index_property_values()
                        {
                            let slice = iter.as_slice();
                            if slice.len() == c_len && slice.iter().all(|v| v.is_string()) {
                                for v in slice {
                                    if let Some(s) = v.as_string() {
                                        let (chunk, clen) =
                                            ZipStringChunk::from_js_string(s.clone());
                                        total_bytes = total_bytes.saturating_add(clen);
                                        if total_bytes > max_archive_bytes {
                                            return Err(JsNativeError::range()
                                                .with_message(format!(
                                                    "USDZ archive size ({} bytes) exceeds maximum allowed ceiling ({} bytes)",
                                                    total_bytes, max_archive_bytes
                                                ))
                                                .into());
                                        }
                                        out_chunks.push(chunk);
                                    }
                                }
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                };
                if !fast_done {
                    out_chunks.clear();
                    total_bytes = 0;
                    for ci in 0..c_len {
                        let cv = chunks_obj.get(ci as u32, context)?;
                        let s = cv.to_string(context)?;
                        let (chunk, clen) = ZipStringChunk::from_js_string(s);
                        total_bytes = total_bytes.saturating_add(clen);
                        if total_bytes > max_archive_bytes {
                            return Err(JsNativeError::range()
                                .with_message(format!(
                                    "USDZ archive size ({} bytes) exceeds maximum allowed ceiling ({} bytes)",
                                    total_bytes, max_archive_bytes
                                ))
                                .into());
                        }
                        out_chunks.push(chunk);
                    }
                }
                source_opt = Some(RawEntrySource::StrChunks(out_chunks));
            }
        }

        if source_opt.is_none() {
            let data_val =
                item_obj.get(js_string!("data"), context).unwrap_or(JsValue::undefined());

            if let Some(s) = data_val.as_string() {
                check_native_input_size(s.len(), "native_build_usdz_zip")?;
                let (chunk, clen) = ZipStringChunk::from_js_string(s.clone());
                check_native_input_size(clen, "native_build_usdz_zip")?;
                source_opt = Some(RawEntrySource::StrChunks(vec![chunk]));
            } else if let Some(obj) = data_val.as_object() {
                if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
                    if let Ok(buf_val) = typed_arr.buffer(context) {
                        if let Some(buf_obj) = buf_val.as_object() {
                            if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) {
                                let offset = typed_arr.byte_offset(context).unwrap_or(0);
                                let byte_len = typed_arr.byte_length(context).unwrap_or(0);
                                source_opt = Some(RawEntrySource::ArrayBuf {
                                    buf: arr_buf,
                                    offset,
                                    len: byte_len,
                                });
                            }
                        }
                    }
                } else if let Ok(arr_buf) = JsArrayBuffer::from_object(obj.clone()) {
                    let byte_len = arr_buf.data().map(|d| d.len()).unwrap_or(0);
                    source_opt =
                        Some(RawEntrySource::ArrayBuf { buf: arr_buf, offset: 0, len: byte_len });
                }
            }

            if source_opt.is_none() {
                let bytes = extract_byte_buffer(&data_val, context).map_err(|e| {
                    JsNativeError::typ().with_message(format!("Entry {} data error: {}", i, e))
                })?;
                source_opt = Some(RawEntrySource::Owned(bytes));
            }
        }

        raw_entries.push((filename, source_opt.unwrap()));
    }

    // Borrow ArrayBuffer slices and ASCII JsString chunks in-place and assemble the USDZ ZIP
    // in a single exact-capacity allocation.
    let zip_bytes = {
        let borrows: Vec<Option<_>> = raw_entries
            .iter()
            .map(|(_, src)| match src {
                RawEntrySource::ArrayBuf { buf, .. } => buf.data(),
                RawEntrySource::Owned(_) | RawEntrySource::StrChunks(_) => None,
            })
            .collect();

        let pairs: Vec<(&str, usize)> =
            raw_entries.iter().enumerate().map(|(i, (name, _))| (name.as_str(), i)).collect();
        try_build_usdz_zip_with(
            &pairs,
            |&(name, _)| name,
            |&(_, idx), emit| match (&raw_entries[idx].1, &borrows[idx]) {
                (RawEntrySource::ArrayBuf { offset, len, .. }, Some(guard)) => {
                    let end = offset.saturating_add(*len).min(guard.len());
                    let start = (*offset).min(end);
                    emit(&guard[start..end]);
                }
                (RawEntrySource::Owned(vec), _) => emit(vec.as_slice()),
                (RawEntrySource::StrChunks(chunks), _) => {
                    for chunk in chunks {
                        chunk.with_bytes(emit);
                    }
                }
                _ => {}
            },
        )
        .map_err(|e| JsNativeError::range().with_message(e))?
    };

    // If direct Rust capture is active (compile_usdz / glb_to_usdz), stash the Vec<u8>
    // directly without copying it into or out of the Boa JS heap.
    if CAPTURE_USDZ_DIRECT.with(|c| c.get()) {
        STASHED_USDZ_BYTES.with(|s| *s.borrow_mut() = Some(zip_bytes));
        let empty_arr = js_uint8_array_from_slice(&[], context)?;
        return Ok(JsValue::from(empty_arr));
    }

    let uint8_arr = js_uint8_array_from_slice(&zip_bytes, context)?;
    Ok(JsValue::from(uint8_arr))
}

/// Native Boa hook for UTF-8 encoding strings (`TextEncoder.prototype.encode`) in O(1) JS loop
/// iterations so large USDA scene graphs (>250 KB) do not trip Boa's loop iteration limit.
#[cfg(feature = "boa")]
pub fn native_utf8_encode(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    let val = args.first().cloned().unwrap_or(JsValue::undefined());
    if val.is_undefined() {
        let empty = js_uint8_array_from_slice(&[], context)?;
        return Ok(JsValue::from(empty));
    }
    let js_str = val.to_string(context)?;
    check_native_input_size(js_str.len(), "native_utf8_encode")?;
    // Fast path: pure-ASCII Latin-1 JsStrings are already valid UTF-8 bytes — memcpy directly.
    if let Some(lat) = js_str.as_str().as_latin1() {
        if lat.is_ascii() {
            let arr = js_uint8_array_from_slice(lat, context)?;
            return Ok(JsValue::from(arr));
        }
    }
    let rust_str = js_str.to_std_string_escaped();
    check_native_input_size(rust_str.len(), "native_utf8_encode")?;
    let arr = js_uint8_array_from_slice(rust_str.as_bytes(), context)?;
    Ok(JsValue::from(arr))
}

/// Native Boa hook for UTF-8 decoding byte buffers (`TextDecoder.prototype.decode`) in O(1) JS
/// loop iterations.
#[cfg(feature = "boa")]
pub fn native_utf8_decode(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    let val = args.first().cloned().unwrap_or(JsValue::undefined());
    if val.is_undefined() || val.is_null() {
        return Ok(JsValue::from(js_string!("")));
    }
    let bytes =
        extract_byte_buffer(&val, context).map_err(|e| JsNativeError::typ().with_message(e))?;
    let decoded = String::from_utf8_lossy(&bytes).into_owned();
    Ok(JsValue::from(js_string!(decoded)))
}

const B64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

#[inline]
fn srgb_byte_to_linear(b: u8) -> f64 {
    let c = (b as f64) / 255.0;
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

pub fn encode_rgba_png_data_uri_impl(
    src: &[u8],
    src_w: usize,
    src_h: usize,
    flip_y: bool,
    is_linear: bool,
    max_dim: usize,
) -> Option<(String, [f64; 4])> {
    let max_tex_dim = (crate::constants::active_limits().max_texture_dimension as usize).max(1);
    if src_w == 0 || src_h == 0 || src_w > max_tex_dim || src_h > max_tex_dim {
        return None;
    }
    let needed = src_w.checked_mul(src_h)?.checked_mul(4)?;
    if src.len() < needed {
        return None;
    }
    let cap_dim = max_dim.clamp(1, max_tex_dim);
    let scale = if src_w > cap_dim || src_h > cap_dim {
        (cap_dim as f64) / (src_w.max(src_h) as f64)
    } else {
        1.0
    };
    let dst_w = ((src_w as f64 * scale).round() as usize).max(1);
    let dst_h = ((src_h as f64 * scale).round() as usize).max(1);
    let stride = 1 + dst_w * 4;
    let raw_len = dst_h * stride;
    let num_blocks = raw_len.div_ceil(65535).max(1);
    let idat_len = 2 + num_blocks * 5 + raw_len + 4;

    let mut raw = Vec::with_capacity(raw_len);
    // u64 accumulators: a 2048-px row adds up to ~1.8e10 to `s2` before the
    // per-row modulo, which would overflow (and panic in debug) as u32.
    let mut s1: u64 = 1;
    let mut s2: u64 = 0;
    let mut sum_lin_r = 0.0f64;
    let mut sum_lin_g = 0.0f64;
    let mut sum_lin_b = 0.0f64;
    let mut sum_a = 0.0f64;
    let exact_1to1 = dst_w == src_w && dst_h == src_h;

    let mut srgb_lut = [0.0f64; 256];
    if !is_linear {
        for (i, slot) in srgb_lut.iter_mut().enumerate() {
            *slot = srgb_byte_to_linear(i as u8);
        }
    }

    for y in 0..dst_h {
        raw.push(0);
        s2 = (s2 + s1) % 65521;
        let py = if flip_y { dst_h - 1 - y } else { y };
        let sy0 = if exact_1to1 { py } else { (py * src_h) / dst_h };
        let sy1 = if exact_1to1 { py + 1 } else { (((py + 1) * src_h) / dst_h).max(sy0 + 1) };
        for x in 0..dst_w {
            let (r, g, b, a) = if exact_1to1 {
                let idx = (sy0 * src_w + x) * 4;
                (src[idx], src[idx + 1], src[idx + 2], src[idx + 3])
            } else {
                let sx0 = (x * src_w) / dst_w;
                let sx1 = (((x + 1) * src_w) / dst_w).max(sx0 + 1);
                let mut rr = 0u32;
                let mut gg = 0u32;
                let mut bb = 0u32;
                let mut aa = 0u32;
                let mut cnt = 0u32;
                for yy in sy0..sy1.min(src_h) {
                    for xx in sx0..sx1.min(src_w) {
                        let idx = (yy * src_w + xx) * 4;
                        rr += src[idx] as u32;
                        gg += src[idx + 1] as u32;
                        bb += src[idx + 2] as u32;
                        aa += src[idx + 3] as u32;
                        cnt += 1;
                    }
                }
                if cnt > 1 {
                    let half = cnt / 2;
                    (
                        ((rr + half) / cnt) as u8,
                        ((gg + half) / cnt) as u8,
                        ((bb + half) / cnt) as u8,
                        ((aa + half) / cnt) as u8,
                    )
                } else {
                    (rr as u8, gg as u8, bb as u8, aa as u8)
                }
            };
            raw.extend_from_slice(&[r, g, b, a]);
            s1 += r as u64;
            s2 += s1;
            s1 += g as u64;
            s2 += s1;
            s1 += b as u64;
            s2 += s1;
            s1 += a as u64;
            s2 += s1;
            if is_linear {
                sum_lin_r += (r as f64) / 255.0;
                sum_lin_g += (g as f64) / 255.0;
                sum_lin_b += (b as f64) / 255.0;
            } else {
                sum_lin_r += srgb_lut[r as usize];
                sum_lin_g += srgb_lut[g as usize];
                sum_lin_b += srgb_lut[b as usize];
            }
            sum_a += (a as f64) / 255.0;
        }
        s1 %= 65521;
        s2 %= 65521;
    }

    let mut png = Vec::with_capacity(57 + idat_len);
    png.extend_from_slice(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    png.extend_from_slice(&13u32.to_be_bytes());
    png.extend_from_slice(b"IHDR");
    png.extend_from_slice(&(dst_w as u32).to_be_bytes());
    png.extend_from_slice(&(dst_h as u32).to_be_bytes());
    png.extend_from_slice(&[8, 6, 0, 0, 0]);
    let ihdr_crc = calculate_crc32(&png[12..29]);
    png.extend_from_slice(&ihdr_crc.to_be_bytes());

    png.extend_from_slice(&(idat_len as u32).to_be_bytes());
    let idat_type_start = png.len();
    png.extend_from_slice(b"IDAT");
    png.extend_from_slice(&[0x78, 0x01]);

    let mut roff = 0usize;
    let mut rem = raw.len();
    loop {
        let blk_len = rem.min(65535);
        let is_final = u8::from(rem - blk_len == 0);
        png.push(is_final);
        let len16 = blk_len as u16;
        png.extend_from_slice(&len16.to_le_bytes());
        png.extend_from_slice(&(!len16).to_le_bytes());
        if blk_len > 0 {
            png.extend_from_slice(&raw[roff..roff + blk_len]);
            roff += blk_len;
            rem -= blk_len;
        }
        if is_final == 1 {
            break;
        }
    }
    let adler = ((s2 << 16) | s1) as u32;
    png.extend_from_slice(&adler.to_be_bytes());
    let idat_crc = calculate_crc32(&png[idat_type_start..]);
    png.extend_from_slice(&idat_crc.to_be_bytes());
    png.extend_from_slice(&[0, 0, 0, 0, b'I', b'E', b'N', b'D', 0xae, 0x42, 0x60, 0x82]);

    const PREFIX: &str = "data:image/png;base64,";
    let b64_len = png.len().div_ceil(3) * 4;
    let mut uri = String::with_capacity(PREFIX.len() + b64_len);
    uri.push_str(PREFIX);
    let mut chunks = png.chunks_exact(3);
    for c in &mut chunks {
        let n = ((c[0] as u32) << 16) | ((c[1] as u32) << 8) | (c[2] as u32);
        uri.push(B64_ALPHABET[((n >> 18) & 63) as usize] as char);
        uri.push(B64_ALPHABET[((n >> 12) & 63) as usize] as char);
        uri.push(B64_ALPHABET[((n >> 6) & 63) as usize] as char);
        uri.push(B64_ALPHABET[(n & 63) as usize] as char);
    }
    let rem_bytes = chunks.remainder();
    if !rem_bytes.is_empty() {
        let n = ((rem_bytes[0] as u32) << 16)
            | if rem_bytes.len() == 2 { (rem_bytes[1] as u32) << 8 } else { 0 };
        uri.push(B64_ALPHABET[((n >> 18) & 63) as usize] as char);
        uri.push(B64_ALPHABET[((n >> 12) & 63) as usize] as char);
        uri.push(if rem_bytes.len() == 2 {
            B64_ALPHABET[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        uri.push('=');
    }

    let n_px = (dst_w * dst_h).max(1) as f64;
    Some((uri, [sum_lin_r / n_px, sum_lin_g / n_px, sum_lin_b / n_px, sum_a / n_px]))
}

/// Native Boa hook for encoding RGBA8 pixel buffers (`THREE.CanvasTexture`) into stored-DEFLATE
/// `data:image/png;base64,...` URIs + linear `avgColor` in O(1) JS loop iterations.
#[cfg(feature = "boa")]
pub fn native_encode_rgba_png(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    let Some(val) = args.first() else {
        return Ok(JsValue::null());
    };
    let src_w = args.get(1).and_then(|v| v.as_number()).unwrap_or(0.0) as usize;
    let src_h = args.get(2).and_then(|v| v.as_number()).unwrap_or(0.0) as usize;
    let flip_y = args.get(3).map(|v| v.to_boolean()).unwrap_or(false);
    let is_linear = args.get(4).map(|v| v.to_boolean()).unwrap_or(false);
    let max_dim =
        args.get(5).and_then(|v| v.as_number()).unwrap_or(512.0).clamp(1.0, 2048.0) as usize;

    let mut fast_encoded = None;
    if let Some(obj) = val.as_object() {
        if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
            if let Ok(buf_val) = typed_arr.buffer(context) {
                if let Some(buf_obj) = buf_val.as_object() {
                    if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) {
                        if let Some(data) = arr_buf.data() {
                            let offset = typed_arr.byte_offset(context).unwrap_or(0);
                            let len = typed_arr.byte_length(context).unwrap_or(0);
                            let end = offset.saturating_add(len).min(data.len());
                            let start = offset.min(end);
                            let slice = &data[start..end];
                            check_native_input_size(slice.len(), "native_encode_rgba_png")?;
                            fast_encoded = Some(encode_rgba_png_data_uri_impl(
                                slice, src_w, src_h, flip_y, is_linear, max_dim,
                            ));
                        }
                    }
                }
            }
        }
    }
    let encoded = match fast_encoded {
        Some(res) => res,
        None => {
            let bytes = extract_byte_buffer(val, context)
                .map_err(|e| JsNativeError::typ().with_message(e))?;
            encode_rgba_png_data_uri_impl(&bytes, src_w, src_h, flip_y, is_linear, max_dim)
        }
    };

    let Some((uri, avg)) = encoded else {
        return Ok(JsValue::null());
    };
    let arr = JsArray::from_iter(
        [
            JsValue::from(js_string!(uri)),
            JsValue::new(avg[0]),
            JsValue::new(avg[1]),
            JsValue::new(avg[2]),
            JsValue::new(avg[3]),
        ],
        context,
    );
    Ok(JsValue::from(arr))
}

/// Decodes `data:image/(png|jpeg|jpg);base64,...` URIs into raw PNG/JPEG bytes, recompressing
/// uncompressed stored PNGs via `miniz_oxide` for compact USDZ archives.
pub fn decode_b64_image_data_uri(s: &str) -> Option<Vec<u8>> {
    let max_heap = active_limits().max_heap_bytes;
    if s.len() > max_heap {
        return None;
    }
    let comma_idx = s.find(',')?;
    let header = s[..comma_idx].to_ascii_lowercase();
    if !(header.starts_with("data:image/png")
        || header.starts_with("data:image/jpeg")
        || header.starts_with("data:image/jpg"))
        || !header.ends_with(";base64")
    {
        return None;
    }
    let payload = s[comma_idx + 1..].as_bytes();
    let mut out = Vec::with_capacity((payload.len() * 3) / 4);
    let mut quad = [0u8; 4];
    let mut qlen = 0usize;
    let mut pad = 0usize;
    for (byte_idx, &b) in payload.iter().enumerate() {
        if b.is_ascii_whitespace() {
            continue;
        }
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => {
                pad += 1;
                if pad > 2 || qlen < 2 {
                    return None;
                }
                0
            }
            _ => return None,
        };
        if pad > 0 && b != b'=' {
            return None;
        }
        quad[qlen] = v;
        qlen += 1;
        if qlen == 4 {
            let n = ((quad[0] as u32) << 18)
                | ((quad[1] as u32) << 12)
                | ((quad[2] as u32) << 6)
                | (quad[3] as u32);
            out.push(((n >> 16) & 0xff) as u8);
            if pad < 2 {
                out.push(((n >> 8) & 0xff) as u8);
            }
            if pad == 0 {
                out.push((n & 0xff) as u8);
            }
            qlen = 0;
            if pad > 0 {
                if payload[byte_idx + 1..].iter().any(|c| !c.is_ascii_whitespace()) {
                    return None;
                }
                break;
            }
        }
    }
    if qlen != 0 || out.len() > max_heap {
        return None;
    }
    if let Some(packed) =
        crate::kernels::optimize_png_level(&out, crate::kernels::TEXTURE_PNG_LEVEL)
    {
        out = packed;
    }
    Some(out)
}

/// Native Boa hook for decoding `data:image/(png|jpeg);base64,...` URIs during USDZ packaging
/// in O(1) JS loop iterations.
#[cfg(feature = "boa")]
pub fn native_decode_b64_image(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    let Some(val) = args.first() else {
        return Ok(JsValue::null());
    };
    let Some(js_str) = val.as_string() else {
        return Ok(JsValue::null());
    };
    check_native_input_size(js_str.len(), "native_decode_b64_image")?;
    let s = js_str.to_std_string_escaped();
    check_native_input_size(s.len(), "native_decode_b64_image")?;
    let Some(out) = decode_b64_image_data_uri(&s) else {
        return Ok(JsValue::null());
    };
    let arr = js_uint8_array_from_slice(&out, context)?;
    Ok(JsValue::from(arr))
}

/// Native Boa hook for capturing compiled GLB bytes directly from `sceneToGLB()` when
/// `with_direct_glb_capture` is active.
#[cfg(feature = "boa")]
pub fn native_stash_glb(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    if !CAPTURE_GLB_DIRECT.with(|c| c.get()) {
        return Ok(JsValue::new(false));
    }
    let Some(val) = args.first() else {
        return Ok(JsValue::new(false));
    };
    if let Some(obj) = val.as_object() {
        if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
            if let Ok(buf_val) = typed_arr.buffer(context) {
                if let Some(buf_obj) = buf_val.as_object() {
                    if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj) {
                        if let Some(data) = arr_buf.data() {
                            let offset = typed_arr.byte_offset(context).unwrap_or(0);
                            let len = typed_arr.byte_length(context).unwrap_or(0);
                            let end = offset.saturating_add(len).min(data.len());
                            let start = offset.min(end);
                            let slice = &data[start..end];
                            check_native_input_size(slice.len(), "native_stash_glb")?;
                            STASHED_GLB_BYTES.with(|s| *s.borrow_mut() = Some(slice.to_vec()));
                            return Ok(JsValue::new(true));
                        }
                    }
                }
            }
        }
    }
    let bytes =
        extract_byte_buffer(val, context).map_err(|e| JsNativeError::typ().with_message(e))?;
    STASHED_GLB_BYTES.with(|s| *s.borrow_mut() = Some(bytes));
    Ok(JsValue::new(true))
}

/// Native Boa hook for DEFLATE-recompressing stored `data:image/png;base64,...` URIs emitted by
/// procedural and AI texture encoders during `sceneToGLB`.
#[cfg(feature = "boa")]
pub fn native_compress_png_uri(
    _this: &JsValue,
    args: &[JsValue],
    _context: &mut Context,
) -> JsResult<JsValue> {
    let Some(val) = args.first() else {
        return Ok(JsValue::null());
    };
    let Some(js_str) = val.as_string() else {
        return Ok(JsValue::null());
    };
    check_native_input_size(js_str.len(), "native_compress_png_uri")?;
    let s = js_str.to_std_string_escaped();
    check_native_input_size(s.len(), "native_compress_png_uri")?;
    let compressed = crate::kernels::compress_png_data_uri(&s);
    Ok(JsValue::from(js_string!(compressed.as_ref())))
}

/// Native Boa hook for decoding PNG bytes into `[width, height, rgba_uint8_array]`.
#[cfg(feature = "boa")]
pub fn native_decode_png(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    let Some(val) = args.first() else {
        return Ok(JsValue::null());
    };
    let bytes =
        extract_byte_buffer(val, context).map_err(|e| JsNativeError::typ().with_message(e))?;
    let Ok((w, h, rgba)) = crate::kernels::decode_png_rgba(&bytes) else {
        return Ok(JsValue::null());
    };
    let arr = js_uint8_array_from_slice(&rgba, context)?;
    let res = JsArray::from_iter([JsValue::new(w), JsValue::new(h), JsValue::from(arr)], context);
    Ok(JsValue::from(res))
}

/// Registers native USDZ & GLB accelerator functions on the Boa global object.
#[cfg(feature = "boa")]
pub fn register_native_usdz_callables(context: &mut Context) -> JsResult<()> {
    context.register_global_builtin_callable(
        js_string!("__three_live_native_crc32__"),
        1,
        NativeFunction::from_fn_ptr(native_crc32),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_build_usdz_zip__"),
        1,
        NativeFunction::from_fn_ptr(native_build_usdz_zip),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_build_usdz_zip_chunks__"),
        1,
        NativeFunction::from_fn_ptr(native_build_usdz_zip),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_format_usda_points__"),
        1,
        NativeFunction::from_fn_ptr(native_format_usda_points),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_format_usda_uvs__"),
        1,
        NativeFunction::from_fn_ptr(native_format_usda_uvs),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_format_usda_ints__"),
        1,
        NativeFunction::from_fn_ptr(native_format_usda_ints),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_format_usda_floats__"),
        1,
        NativeFunction::from_fn_ptr(native_format_usda_floats),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_utf8_encode__"),
        1,
        NativeFunction::from_fn_ptr(native_utf8_encode),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_utf8_decode__"),
        1,
        NativeFunction::from_fn_ptr(native_utf8_decode),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_encode_rgba_png__"),
        6,
        NativeFunction::from_fn_ptr(native_encode_rgba_png),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_decode_b64_image__"),
        1,
        NativeFunction::from_fn_ptr(native_decode_b64_image),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_stash_glb__"),
        1,
        NativeFunction::from_fn_ptr(native_stash_glb),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_compress_png_uri__"),
        1,
        NativeFunction::from_fn_ptr(native_compress_png_uri),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_decode_png__"),
        1,
        NativeFunction::from_fn_ptr(native_decode_png),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_calculate_crc32() {
        let test_bytes = b"123456789";
        let crc = calculate_crc32(test_bytes);
        assert_eq!(crc, 0xcbf43926);
    }

    #[test]
    fn test_encode_rgba_png_adler32_valid_at_max_width() {
        // All-0xff 2048x2 RGBA rows maximize the Adler-32 accumulators.
        let (w, h) = (2048usize, 2usize);
        let src = vec![0xffu8; w * h * 4];
        let (uri, avg) = encode_rgba_png_data_uri_impl(&src, w, h, false, true, 2048).unwrap();
        assert!((avg[3] - 1.0).abs() < 1e-9);

        let b64 = uri.strip_prefix("data:image/png;base64,").unwrap().trim_end_matches('=');
        let mut lut = [0u8; 128];
        for (i, &c) in B64_ALPHABET.iter().enumerate() {
            lut[c as usize] = i as u8;
        }
        let (mut png, mut buf, mut bits) = (Vec::new(), 0u32, 0u32);
        for c in b64.bytes() {
            buf = (buf << 6) | lut[c as usize] as u32;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                png.push((buf >> bits) as u8);
            }
        }

        // Walk the stored-DEFLATE blocks inside IDAT (after the 2-byte zlib header).
        let mut p = 43usize;
        let mut raw = Vec::new();
        loop {
            let is_final = png[p] & 1 == 1;
            let len = u16::from_le_bytes([png[p + 1], png[p + 2]]) as usize;
            raw.extend_from_slice(&png[p + 5..p + 5 + len]);
            p += 5 + len;
            if is_final {
                break;
            }
        }
        assert_eq!(raw.len(), h * (1 + w * 4));
        let (mut a, mut b) = (1u64, 0u64);
        for &byte in &raw {
            a = (a + byte as u64) % 65521;
            b = (b + a) % 65521;
        }
        let stored = u32::from_be_bytes([png[p], png[p + 1], png[p + 2], png[p + 3]]);
        assert_eq!(stored, ((b << 16) | a) as u32);
    }

    #[test]
    fn test_format_usda_points() {
        let positions = vec![0.0f32, 1.0f32, 2.5f32, -1.25f32, 0.0f32, 3.14159f32];
        let formatted = format_usda_points(&positions);
        assert_eq!(formatted, "(0, 1.0, 2.5), (-1.25, 0, 3.14159)");
    }

    #[test]
    fn test_build_usdz_zip_64_byte_alignment() {
        let entry1 = ZipEntry {
            filename: "model.usda".to_string(),
            data: b"#usda 1.0\ndef Xform \"Root\" {}\n".to_vec(),
        };
        let entry2 = ZipEntry {
            filename: "texture.png".to_string(),
            data: vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00],
        };

        let zip = build_usdz_zip(&[entry1, entry2]);
        assert!(zip.len() > 100);

        // Verify alignment of all local headers
        let mut offset = 0;
        let mut entries_found = 0;
        while offset < zip.len() {
            let sig = u32::from_le_bytes([
                zip[offset],
                zip[offset + 1],
                zip[offset + 2],
                zip[offset + 3],
            ]);
            if sig == 0x04034b50 {
                entries_found += 1;
                let fn_len = u16::from_le_bytes([zip[offset + 26], zip[offset + 27]]) as usize;
                let extra_len = u16::from_le_bytes([zip[offset + 28], zip[offset + 29]]) as usize;
                let compressed_size = u32::from_le_bytes([
                    zip[offset + 18],
                    zip[offset + 19],
                    zip[offset + 20],
                    zip[offset + 21],
                ]) as usize;
                let payload_offset = offset + 30 + fn_len + extra_len;
                assert_eq!(
                    payload_offset % 64,
                    0,
                    "Payload offset {} is not 64-byte aligned",
                    payload_offset
                );
                offset = payload_offset + compressed_size;
            } else {
                break;
            }
        }
        assert_eq!(entries_found, 2);
    }

    #[cfg(feature = "boa")]
    #[test]
    fn test_direct_usdz_capture_and_from_slice() {
        let mut context = Context::default();
        register_native_usdz_callables(&mut context).unwrap();

        let data = b"hello zero-realloc 64-byte aligned buffer";
        let arr = js_uint8_array_from_slice(data, &mut context).unwrap();
        let extracted = extract_byte_buffer(&arr.into(), &mut context).unwrap();
        assert_eq!(extracted, data);

        // Verify direct USDZ capture bypasses JS heap copy
        let entry1 = ZipEntry {
            filename: "model.usda".to_string(),
            data: b"#usda 1.0\ndef Xform \"Root\" {}\n".to_vec(),
        };
        let expected_zip = build_usdz_zip(&[entry1]);

        let (js_res, captured) = with_direct_usdz_capture(|| {
            // `TextEncoder` is a Web API rather than a JS builtin, so it does not exist in a
            // bare Boa context. Build the byte array directly; the payload is ASCII, so
            // `charCodeAt` is byte-exact.
            let script = r#"
                const text = '#usda 1.0\ndef Xform "Root" {}\n';
                const usda = new Uint8Array(text.length);
                for (let i = 0; i < text.length; i++) { usda[i] = text.charCodeAt(i); }
                __three_live_native_build_usdz_zip__([{ filename: "model.usda", data: usda }]);
            "#;
            context.eval(boa_engine::Source::from_bytes(script.as_bytes())).unwrap()
        });

        let captured_bytes = captured.expect("Direct USDZ bytes should be captured");
        assert_eq!(captured_bytes, expected_zip);

        // The returned JS array during direct capture is intentionally empty (0 bytes)
        let js_returned_bytes = extract_byte_buffer(&js_res, &mut context).unwrap();
        assert!(js_returned_bytes.is_empty());
    }

    #[test]
    fn test_push_f32_usda_matches_format_5_exact() {
        fn ref_format(n: f32) -> String {
            if !n.is_finite() || n == 0.0 {
                return "0".to_string();
            }
            if n.abs() < 1e-5 {
                return n.to_string();
            }
            let raw = format!("{:.5}", n);
            let trimmed = raw.trim_end_matches('0');
            if trimmed.ends_with('.') {
                format!("{}0", trimmed)
            } else if !trimmed.contains('.') {
                format!("{}.0", trimmed)
            } else {
                trimmed.to_string()
            }
        }

        let specials: &[f32] = &[
            0.0,
            -0.0,
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::MIN_POSITIVE,
            1e-7,
            -1e-7,
            9.999999e-6,
            -9.999999e-6,
            1e-5,
            -1e-5,
            1.5e-5,
            2.5e-5,
            0.000005,
            0.000015,
            0.000025,
            0.1,
            0.12345,
            0.123455,
            0.123445,
            0.999996,
            -0.999996,
            1.0,
            -1.0,
            42.0,
            123456.78,
            999999999.0,
            1e12,
            -1e12,
            1e20,
            f32::MAX,
            f32::MIN,
        ];
        let mut buf = Vec::new();
        for &v in specials {
            buf.clear();
            push_f32_usda(v, &mut buf);
            assert_eq!(std::str::from_utf8(&buf).unwrap(), ref_format(v), "mismatch for {v:?}");
        }
        // Deterministic sweep across 50,000 finite f32 bit patterns across all scales.
        let mut state: u32 = 0x1234_5678;
        for _ in 0..50_000 {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            let v = f32::from_bits(state);
            buf.clear();
            push_f32_usda(v, &mut buf);
            assert_eq!(
                std::str::from_utf8(&buf).unwrap(),
                ref_format(v),
                "mismatch for bits=0x{state:08x} ({v:?})"
            );
        }
        // Also test dense [0, 1] grid + negative integers and powers of two.
        for k in 0..=2000 {
            let v = (k as f32) / 2000.0;
            buf.clear();
            push_f32_usda(v, &mut buf);
            assert_eq!(std::str::from_utf8(&buf).unwrap(), ref_format(v), "grid {v:?}");
        }
    }

    #[test]
    fn test_crc32_slicing_by_8_matches_bytewise() {
        fn ref_crc32(bytes: &[u8]) -> u32 {
            let mut crc = 0xffff_ffffu32;
            for &b in bytes {
                crc ^= b as u32;
                for _ in 0..8 {
                    crc = if crc & 1 != 0 { 0xedb8_8320 ^ (crc >> 1) } else { crc >> 1 };
                }
            }
            crc ^ 0xffff_ffffu32
        }
        assert_eq!(calculate_crc32(b"123456789"), 0xcbf4_3926);
        let data: Vec<u8> = (0..4096usize).map(|i| ((i * 31 + 17) & 0xff) as u8).collect();
        for len in 0..=130 {
            assert_eq!(calculate_crc32(&data[..len]), ref_crc32(&data[..len]), "len={len}");
        }
        assert_eq!(calculate_crc32(&data), ref_crc32(&data));
        // Split streaming update must match contiguous CRC-32.
        let acc = update_crc32(0xffff_ffff, &data[..777]);
        let acc = update_crc32(acc, &data[777..2345]);
        let acc = update_crc32(acc, &data[2345..]);
        assert_eq!(acc ^ 0xffff_ffff, ref_crc32(&data));
    }

    #[test]
    fn test_format_usda_floats_and_ints_from_bytes() {
        let floats: Vec<u8> = [0.0f32, 0.5, 1.0, 0.875, -0.25, f32::NAN]
            .iter()
            .flat_map(|v| v.to_ne_bytes())
            .collect();
        assert_eq!(format_usda_floats_from_bytes(&floats), "0, 0.5, 1.0, 0.875, -0.25, 0");
        let u16s: Vec<u8> = [0u16, 1, 42, 65535].iter().flat_map(|v| v.to_ne_bytes()).collect();
        assert_eq!(format_usda_ints_from_bytes(&u16s, true), "0, 1, 42, 65535");
        let u32s: Vec<u8> = [0u32, 70000, u32::MAX].iter().flat_map(|v| v.to_ne_bytes()).collect();
        assert_eq!(format_usda_ints_from_bytes(&u32s, false), "0, 70000, 4294967295");
    }

    #[cfg(feature = "boa")]
    #[test]
    fn test_build_usdz_zip_data_chunks_and_utf8_encode_parity() {
        let mut context = Context::default();
        register_native_usdz_callables(&mut context).unwrap();

        let full_usda = "#usda 1.0\ndef Xform \"Root\" {\n  string note = \"café 🚀\"\n}\n";
        let expected_zip = build_usdz_zip(&[
            ZipEntry { filename: "model.usda".to_string(), data: full_usda.as_bytes().to_vec() },
            ZipEntry { filename: "tex.png".to_string(), data: vec![1, 2, 3, 4, 5] },
        ]);
        let (_res, captured) = with_direct_usdz_capture(|| {
            let script = r#"
                const chunks = ['#usda 1.0\n', 'def Xform "Root" {\n', '  string note = "caf\u00e9 \uD83D\uDE80"\n', '}\n'];
                const tex = new Uint8Array([1, 2, 3, 4, 5]);
                __three_live_native_build_usdz_zip_chunks__([
                    { filename: 'model.usda', dataChunks: chunks },
                    { filename: 'tex.png', data: tex },
                ]);
            "#;
            context.eval(boa_engine::Source::from_bytes(script.as_bytes())).unwrap()
        });
        assert_eq!(captured.expect("captured zip"), expected_zip);

        // Verify native_utf8_encode ASCII fast path and non-ASCII fallback.
        let ascii_v = context
            .eval(boa_engine::Source::from_bytes(b"__three_live_native_utf8_encode__('abc 123')"))
            .unwrap();
        assert_eq!(extract_byte_buffer(&ascii_v, &mut context).unwrap(), b"abc 123");
        let utf8_v = context
            .eval(boa_engine::Source::from_bytes(
                b"__three_live_native_utf8_encode__('caf\\u00e9')",
            ))
            .unwrap();
        assert_eq!(extract_byte_buffer(&utf8_v, &mut context).unwrap(), "café".as_bytes());

        // Verify native_format_usda_floats hook.
        let fv = context
            .eval(boa_engine::Source::from_bytes(
                b"__three_live_native_format_usda_floats__(new Float32Array([0, 0.25, 1]))",
            ))
            .unwrap();
        assert_eq!(fv.as_string().unwrap().to_std_string_escaped(), "0, 0.25, 1.0");
    }
}
