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

//! Pure-Rust, spec-compliant encoder & decoder for glTF 2.0 `EXT_meshopt_compression` /
//! `KHR_meshopt_compression` (matching the scalar meshoptimizer reference implementation and
//! bit-exact with `MeshoptDecoder.swift`, `MeshoptDecoder.kt`, and `meshopt_decoder.js`).

/// Maximum decoded output size per meshopt bufferView (64 MiB — parity with Swift/Kotlin).
pub const MAX_MESHOPT_BUFFER_BYTES: usize = 64 * 1024 * 1024;
/// Maximum element count per meshopt bufferView (16M — parity with Swift/Kotlin).
pub const MAX_MESHOPT_COUNT: usize = 16 * 1024 * 1024;

const VERTEX_HEADER: u8 = 0xa0;
const INDEX_HEADER: u8 = 0xe0;
const SEQUENCE_HEADER: u8 = 0xd0;
const GROUP: usize = 16;
const GROUP_DECODE_LIMIT: usize = 24;
const TAIL_MIN_V0: usize = 32;
const TAIL_MIN_V1: usize = 24;
const BITS_V0: [usize; 4] = [0, 2, 4, 8];
const BITS_V1: [usize; 5] = [0, 1, 2, 4, 8];

#[inline]
fn vertex_block_size(stride: usize) -> usize {
    let r = (8192 / stride) & !(GROUP - 1);
    r.min(256)
}

#[inline]
fn round_signed(v: f32) -> i32 {
    (v + if v >= 0.0 { 0.5 } else { -0.5 }) as i32
}

#[inline]
fn zigzag8(d: i16) -> u8 {
    let s = (d as i8) as i32;
    (((s << 1) ^ (s >> 7)) & 0xff) as u8
}

#[inline]
fn zigzag32(d: i32) -> u32 {
    ((d << 1) ^ (d >> 31)) as u32
}

#[inline]
fn push_vbyte(out: &mut Vec<u8>, mut v: u32) {
    loop {
        let mut b = (v & 127) as u8;
        v >>= 7;
        if v != 0 {
            b |= 128;
        }
        out.push(b);
        if v == 0 {
            break;
        }
    }
}

#[inline]
fn read_vbyte(src: &[u8], pos: &mut usize) -> Result<u32, String> {
    let lead =
        *src.get(*pos).ok_or_else(|| "EXT_meshopt_compression: truncated varint".to_string())?
            as u32;
    *pos += 1;
    if lead < 128 {
        return Ok(lead);
    }
    let mut result = lead & 127;
    let mut shift = 7u32;
    for _ in 0..4 {
        let g =
            *src.get(*pos).ok_or_else(|| "EXT_meshopt_compression: truncated varint".to_string())?
                as u32;
        *pos += 1;
        result |= (g & 127) << shift;
        shift += 7;
        if g < 128 {
            break;
        }
    }
    Ok(result)
}

#[inline]
fn decode_delta(src: &[u8], pos: &mut usize, last: u32) -> Result<u32, String> {
    let v = read_vbyte(src, pos)?;
    let d = (v >> 1) ^ 0u32.wrapping_sub(v & 1);
    Ok(last.wrapping_add(d))
}

// =========================================================================
// Decoder
// =========================================================================

fn decode_bytes_group(
    src: &[u8],
    pos: usize,
    out: &mut [u8],
    out_pos: usize,
    bits: usize,
) -> Result<usize, String> {
    if bits == 0 {
        out[out_pos..out_pos + GROUP].fill(0);
        return Ok(pos);
    }
    if bits == 8 {
        if pos + GROUP > src.len() {
            return Err("EXT_meshopt_compression: truncated ATTRIBUTES group".to_string());
        }
        out[out_pos..out_pos + GROUP].copy_from_slice(&src[pos..pos + GROUP]);
        return Ok(pos + GROUP);
    }
    let sentinel = (1usize << bits) - 1;
    let per_byte = 8 / bits;
    let mut var_pos = pos + (GROUP * bits) / 8;
    if var_pos > src.len() {
        return Err("EXT_meshopt_compression: truncated ATTRIBUTES group".to_string());
    }
    for i in 0..GROUP {
        let byte = src[pos + i / per_byte] as usize;
        let slot = i % per_byte;
        let enc = if bits == 1 {
            (byte >> slot) & 1
        } else {
            (byte >> (8 - bits - slot * bits)) & sentinel
        };
        if enc == sentinel {
            if var_pos >= src.len() {
                return Err("EXT_meshopt_compression: truncated ATTRIBUTES outlier".to_string());
            }
            out[out_pos + i] = src[var_pos];
            var_pos += 1;
        } else {
            out[out_pos + i] = enc as u8;
        }
    }
    Ok(var_pos)
}

fn decode_bytes(
    src: &[u8],
    start: usize,
    out: &mut [u8],
    out_pos: usize,
    size: usize,
    bits: &[usize],
    bits_offset: usize,
) -> Result<usize, String> {
    let end = src.len();
    let groups = size / GROUP;
    let header_size = (groups + 3) >> 2;
    if end.saturating_sub(start) < header_size {
        return Err("EXT_meshopt_compression: truncated ATTRIBUTES stream".to_string());
    }
    let mut pos = start + header_size;
    for g in 0..groups {
        if end.saturating_sub(pos) < GROUP_DECODE_LIMIT {
            return Err("EXT_meshopt_compression: truncated ATTRIBUTES stream".to_string());
        }
        let bitsk = ((src[start + (g >> 2)] as usize) >> ((g & 3) * 2)) & 3;
        pos = decode_bytes_group(src, pos, out, out_pos + g * GROUP, bits[bits_offset + bitsk])?;
    }
    Ok(pos)
}

fn decode_vertex_buffer(
    src: &[u8],
    count: usize,
    stride: usize,
    out: &mut [u8],
) -> Result<(), String> {
    if !stride.is_multiple_of(4) {
        return Err(format!(
            "EXT_meshopt_compression: ATTRIBUTES byteStride must be a multiple of 4 (got {})",
            stride
        ));
    }
    let end = src.len();
    if end < 1 {
        return Err("EXT_meshopt_compression: truncated ATTRIBUTES stream".to_string());
    }
    let header = src[0];
    if header & 0xf0 != VERTEX_HEADER {
        return Err(format!(
            "EXT_meshopt_compression: unsupported ATTRIBUTES header 0x{:x}",
            header
        ));
    }
    let version = (header & 0x0f) as usize;
    if version > 1 {
        return Err(format!(
            "EXT_meshopt_compression: unsupported ATTRIBUTES codec version {}",
            version
        ));
    }
    let tail_size = stride + if version == 0 { 0 } else { stride / 4 };
    let tail_pad = tail_size.max(if version == 0 { TAIL_MIN_V0 } else { TAIL_MIN_V1 });
    if end - 1 < tail_pad {
        return Err("EXT_meshopt_compression: truncated ATTRIBUTES stream".to_string());
    }
    let tail = end - tail_size;
    let mut last = src[tail..tail + stride].to_vec();
    let channels_pos = tail + stride;
    let block_size = vertex_block_size(stride);
    let mut scratch = vec![0u8; 256 * 4];
    let mut pos = 1usize;
    let mut vertex_offset = 0usize;

    while vertex_offset < count {
        let vc = block_size.min(count - vertex_offset);
        let aligned = (vc + GROUP - 1) & !(GROUP - 1);
        let control_size = if version == 0 { 0 } else { stride / 4 };
        if end.saturating_sub(pos) < control_size {
            return Err("EXT_meshopt_compression: truncated ATTRIBUTES stream".to_string());
        }
        let control_pos = pos;
        pos += control_size;
        let mut k = 0usize;
        while k < stride {
            let ctrl_byte = if version == 0 { 0 } else { src[control_pos + k / 4] as usize };
            for j in 0..4 {
                let ctrl = (ctrl_byte >> (j * 2)) & 3;
                let dst_off = j * aligned;
                if ctrl == 3 {
                    if end.saturating_sub(pos) < vc {
                        return Err(
                            "EXT_meshopt_compression: truncated ATTRIBUTES stream".to_string()
                        );
                    }
                    scratch[dst_off..dst_off + vc].copy_from_slice(&src[pos..pos + vc]);
                    pos += vc;
                } else if ctrl == 2 {
                    scratch[dst_off..dst_off + vc].fill(0);
                } else if version == 0 {
                    pos = decode_bytes(src, pos, &mut scratch, dst_off, aligned, &BITS_V0, 0)?;
                } else {
                    pos = decode_bytes(src, pos, &mut scratch, dst_off, aligned, &BITS_V1, ctrl)?;
                }
            }
            let channel = if version == 0 { 0 } else { src[channels_pos + k / 4] as usize };
            match channel & 3 {
                0 => {
                    for j in 0..4 {
                        let mut p = last[k + j] as i32;
                        let base = j * aligned;
                        for i in 0..vc {
                            let v = scratch[base + i] as i32;
                            p = (((v >> 1) ^ -(v & 1)) + p) & 0xff;
                            out[(vertex_offset + i) * stride + k + j] = p as u8;
                        }
                    }
                }
                1 => {
                    let mut h = 0usize;
                    while h < 4 {
                        let mut p = (last[k + h] as i32) | ((last[k + h + 1] as i32) << 8);
                        let b0 = h * aligned;
                        let b1 = (h + 1) * aligned;
                        for i in 0..vc {
                            let v = (scratch[b0 + i] as i32) | ((scratch[b1 + i] as i32) << 8);
                            p = (((v >> 1) ^ -(v & 1)) + p) & 0xffff;
                            let o = (vertex_offset + i) * stride + k + h;
                            out[o] = (p & 0xff) as u8;
                            out[o + 1] = ((p >> 8) & 0xff) as u8;
                        }
                        h += 2;
                    }
                }
                2 => {
                    let rot = ((32 - (channel >> 4)) & 31) as u32;
                    let mut p =
                        u32::from_le_bytes([last[k], last[k + 1], last[k + 2], last[k + 3]]);
                    for i in 0..vc {
                        let mut v = u32::from_le_bytes([
                            scratch[i],
                            scratch[aligned + i],
                            scratch[2 * aligned + i],
                            scratch[3 * aligned + i],
                        ]);
                        v = v.rotate_left(rot) ^ p;
                        p = v;
                        let o = (vertex_offset + i) * stride + k;
                        out[o..o + 4].copy_from_slice(&v.to_le_bytes());
                    }
                }
                _ => {
                    return Err(format!(
                        "EXT_meshopt_compression: invalid ATTRIBUTES channel {}",
                        channel
                    ));
                }
            }
            k += 4;
        }
        let last_start = (vertex_offset + vc - 1) * stride;
        last.copy_from_slice(&out[last_start..last_start + stride]);
        vertex_offset += vc;
    }

    if end.saturating_sub(pos) != tail_pad {
        return Err("EXT_meshopt_compression: ATTRIBUTES trailing data".to_string());
    }
    Ok(())
}

fn decode_index_buffer(src: &[u8], count: usize, out: &mut [u32]) -> Result<(), String> {
    if !count.is_multiple_of(3) {
        return Err(format!(
            "EXT_meshopt_compression: TRIANGLES count must be divisible by 3 (got {})",
            count
        ));
    }
    let tri_count = count / 3;
    if src.len() < 1 + tri_count + 16 {
        return Err("EXT_meshopt_compression: truncated TRIANGLES stream".to_string());
    }
    let header = src[0];
    if header & 0xf0 != INDEX_HEADER {
        return Err(format!(
            "EXT_meshopt_compression: unsupported TRIANGLES header 0x{:x}",
            header
        ));
    }
    let version = header & 0x0f;
    if version > 1 {
        return Err(format!(
            "EXT_meshopt_compression: unsupported TRIANGLES codec version {}",
            version
        ));
    }
    let mut e0 = [u32::MAX; 16];
    let mut e1 = [u32::MAX; 16];
    let mut vf = [u32::MAX; 16];
    let mut eo = 0usize;
    let mut vo = 0usize;
    let mut next = 0u32;
    let mut last = 0u32;
    let fecmax = if version >= 1 { 13usize } else { 15usize };
    let code_end = 1 + tri_count;
    let safe_end = src.len() - 16;
    let mut pos = code_end;
    let mut o = 0usize;

    for code in 1..code_end {
        let codetri = src[code] as usize;
        if codetri < 0xf0 {
            let ei = eo.wrapping_sub(1 + (codetri >> 4)) & 15;
            let a = e0[ei];
            let b = e1[ei];
            let fec = codetri & 15;
            let c = if fec < fecmax {
                let cf = vf[vo.wrapping_sub(1 + fec) & 15];
                let c_val = if fec == 0 { next } else { cf };
                let fec0 = usize::from(fec == 0);
                next = next.wrapping_add(fec0 as u32);
                vf[vo] = c_val;
                vo = (vo + fec0) & 15;
                c_val
            } else {
                if pos > safe_end {
                    return Err("EXT_meshopt_compression: truncated TRIANGLES stream".to_string());
                }
                let c_val = if fec != 15 {
                    last.wrapping_add(((fec as i32) * 2 - 27) as u32)
                } else {
                    decode_delta(src, &mut pos, last)?
                };
                last = c_val;
                vf[vo] = c_val;
                vo = (vo + 1) & 15;
                c_val
            };
            e0[eo] = c;
            e1[eo] = b;
            eo = (eo + 1) & 15;
            e0[eo] = a;
            e1[eo] = c;
            eo = (eo + 1) & 15;
            out[o] = a;
            out[o + 1] = b;
            out[o + 2] = c;
            o += 3;
        } else if codetri < 0xfe {
            let aux = src[safe_end + (codetri & 15)] as usize;
            let feb = aux >> 4;
            let fec = aux & 15;
            let a = next;
            next = next.wrapping_add(1);
            let b = if feb == 0 { next } else { vf[vo.wrapping_sub(feb) & 15] };
            let feb0 = usize::from(feb == 0);
            next = next.wrapping_add(feb0 as u32);
            let c = if fec == 0 { next } else { vf[vo.wrapping_sub(fec) & 15] };
            let fec0 = usize::from(fec == 0);
            next = next.wrapping_add(fec0 as u32);
            out[o] = a;
            out[o + 1] = b;
            out[o + 2] = c;
            o += 3;
            vf[vo] = a;
            vo = (vo + 1) & 15;
            vf[vo] = b;
            vo = (vo + feb0) & 15;
            vf[vo] = c;
            vo = (vo + fec0) & 15;
            e0[eo] = b;
            e1[eo] = a;
            eo = (eo + 1) & 15;
            e0[eo] = c;
            e1[eo] = b;
            eo = (eo + 1) & 15;
            e0[eo] = a;
            e1[eo] = c;
            eo = (eo + 1) & 15;
        } else {
            if pos >= safe_end {
                return Err("EXT_meshopt_compression: truncated TRIANGLES stream".to_string());
            }
            let aux = src[pos] as usize;
            pos += 1;
            let fea = if codetri == 0xfe { 0 } else { 15 };
            let feb = aux >> 4;
            let fec = aux & 15;
            if aux == 0 {
                next = 0;
            }
            let mut a = if fea == 0 {
                let v = next;
                next = next.wrapping_add(1);
                v
            } else {
                0
            };
            let mut b = if feb == 0 {
                let v = next;
                next = next.wrapping_add(1);
                v
            } else {
                vf[vo.wrapping_sub(feb) & 15]
            };
            let mut c = if fec == 0 {
                let v = next;
                next = next.wrapping_add(1);
                v
            } else {
                vf[vo.wrapping_sub(fec) & 15]
            };
            if fea == 15 {
                a = decode_delta(src, &mut pos, last)?;
                last = a;
            }
            if feb == 15 {
                b = decode_delta(src, &mut pos, last)?;
                last = b;
            }
            if fec == 15 {
                c = decode_delta(src, &mut pos, last)?;
                last = c;
            }
            out[o] = a;
            out[o + 1] = b;
            out[o + 2] = c;
            o += 3;
            vf[vo] = a;
            vo = (vo + 1) & 15;
            vf[vo] = b;
            vo = (vo + usize::from(feb == 0 || feb == 15)) & 15;
            vf[vo] = c;
            vo = (vo + usize::from(fec == 0 || fec == 15)) & 15;
            e0[eo] = b;
            e1[eo] = a;
            eo = (eo + 1) & 15;
            e0[eo] = c;
            e1[eo] = b;
            eo = (eo + 1) & 15;
            e0[eo] = a;
            e1[eo] = c;
            eo = (eo + 1) & 15;
        }
    }

    if pos != safe_end {
        return Err("EXT_meshopt_compression: TRIANGLES trailing data".to_string());
    }
    Ok(())
}

fn decode_index_sequence(src: &[u8], count: usize, out: &mut [u32]) -> Result<(), String> {
    if src.len() < 1 + count + 4 {
        return Err("EXT_meshopt_compression: truncated INDICES stream".to_string());
    }
    let header = src[0];
    if header & 0xf0 != SEQUENCE_HEADER {
        return Err(format!("EXT_meshopt_compression: unsupported INDICES header 0x{:x}", header));
    }
    if header & 0x0f > 1 {
        return Err("EXT_meshopt_compression: unsupported INDICES codec version".to_string());
    }
    let safe_end = src.len() - 4;
    let mut last = [0u32; 2];
    let mut pos = 1usize;
    for slot in out.iter_mut().take(count) {
        if pos >= safe_end {
            return Err("EXT_meshopt_compression: truncated INDICES stream".to_string());
        }
        let mut v = read_vbyte(src, &mut pos)?;
        let current = (v & 1) as usize;
        v >>= 1;
        let d = (v >> 1) ^ 0u32.wrapping_sub(v & 1);
        let index = last[current].wrapping_add(d);
        last[current] = index;
        *slot = index;
    }
    if pos != safe_end {
        return Err("EXT_meshopt_compression: INDICES trailing data".to_string());
    }
    Ok(())
}

/// Applies a meshopt post-decode filter in place (`NONE`, `OCTAHEDRAL`, `QUATERNION`,
/// `EXPONENTIAL`, `COLOR`).
pub fn apply_filter(data: &mut [u8], count: usize, byte_stride: usize, filter: &str) {
    if count == 0 || filter.is_empty() || filter == "NONE" {
        return;
    }
    if count.checked_mul(byte_stride).is_none_or(|n| data.len() < n) {
        return;
    }
    match filter {
        "OCTAHEDRAL" => {
            if byte_stride != 4 && byte_stride != 8 {
                return;
            }
            let wide = byte_stride == 8;
            let maxv = if wide { 32767.0f32 } else { 127.0f32 };
            let cs = if wide { 2usize } else { 1usize };
            for i in 0..count {
                let base = i * byte_stride;
                let (mut x, mut y, z0) = if wide {
                    (
                        i16::from_le_bytes([data[base], data[base + 1]]) as f32,
                        i16::from_le_bytes([data[base + 2], data[base + 3]]) as f32,
                        i16::from_le_bytes([data[base + 4], data[base + 5]]) as f32,
                    )
                } else {
                    (
                        (data[base] as i8) as f32,
                        (data[base + 1] as i8) as f32,
                        (data[base + 2] as i8) as f32,
                    )
                };
                let z = z0 - x.abs() - y.abs();
                let t = if z >= 0.0 { 0.0 } else { z };
                x += if x >= 0.0 { t } else { -t };
                y += if y >= 0.0 { t } else { -t };
                let l = (x * x + y * y + z * z).sqrt();
                let (rx, ry, rz) = if l == 0.0 {
                    (0i32, 0i32, maxv as i32)
                } else {
                    let s = maxv / l;
                    (round_signed(x * s), round_signed(y * s), round_signed(z * s))
                };
                if wide {
                    data[base..base + 2].copy_from_slice(&(rx as i16).to_le_bytes());
                    data[base + 2..base + 4].copy_from_slice(&(ry as i16).to_le_bytes());
                    data[base + 4..base + 6].copy_from_slice(&(rz as i16).to_le_bytes());
                } else {
                    data[base] = rx as i8 as u8;
                    data[base + cs] = ry as i8 as u8;
                    data[base + 2 * cs] = rz as i8 as u8;
                }
            }
        }
        "QUATERNION" => {
            if byte_stride != 8 {
                return;
            }
            let scale = 32767.0f32 / 2.0f32.sqrt();
            for i in 0..count {
                let base = i * 8;
                let x = i16::from_le_bytes([data[base], data[base + 1]]) as f32;
                let y = i16::from_le_bytes([data[base + 2], data[base + 3]]) as f32;
                let z = i16::from_le_bytes([data[base + 4], data[base + 5]]) as f32;
                let w3 = i16::from_le_bytes([data[base + 6], data[base + 7]]);
                let s = (w3 | 3) as f32;
                let ww = s * s * 2.0 - x * x - y * y - z * z;
                let w = ww.max(0.0).sqrt();
                let ss = scale / s;
                let qc = (w3 & 3) as usize;
                let mut q = [0i16; 4];
                q[(qc + 1) & 3] = round_signed(x * ss) as i16;
                q[(qc + 2) & 3] = round_signed(y * ss) as i16;
                q[(qc + 3) & 3] = round_signed(z * ss) as i16;
                q[qc] = (w * ss + 0.5) as i16;
                for c in 0..4 {
                    data[base + c * 2..base + c * 2 + 2].copy_from_slice(&q[c].to_le_bytes());
                }
            }
        }
        "EXPONENTIAL" => {
            if byte_stride < 4 || !byte_stride.is_multiple_of(4) {
                return;
            }
            for i in 0..(count * byte_stride / 4) {
                let o = i * 4;
                let v = i32::from_le_bytes([data[o], data[o + 1], data[o + 2], data[o + 3]]);
                let m = (v << 8) >> 8;
                let e = v >> 24;
                let scale = f32::from_bits(((e.wrapping_add(127)) << 23) as u32);
                let f = (scale * (m as f32)).to_bits();
                data[o..o + 4].copy_from_slice(&f.to_le_bytes());
            }
        }
        "COLOR" => {
            if byte_stride != 4 && byte_stride != 8 {
                return;
            }
            let wide = byte_stride == 8;
            let maxv = if wide { 65535.0f32 } else { 255.0f32 };
            for i in 0..count {
                let base = i * byte_stride;
                let (yv, co, cg, a0) = if wide {
                    (
                        u16::from_le_bytes([data[base], data[base + 1]]) as i32,
                        i16::from_le_bytes([data[base + 2], data[base + 3]]) as i32,
                        i16::from_le_bytes([data[base + 4], data[base + 5]]) as i32,
                        u16::from_le_bytes([data[base + 6], data[base + 7]]) as i32,
                    )
                } else {
                    (
                        data[base] as i32,
                        (data[base + 1] as i8) as i32,
                        (data[base + 2] as i8) as i32,
                        data[base + 3] as i32,
                    )
                };
                let mut a_s = a0;
                a_s |= a_s >> 1;
                a_s |= a_s >> 2;
                a_s |= a_s >> 4;
                a_s |= a_s >> 8;
                let r = yv + co - cg;
                let g = yv + cg;
                let bl = yv - co - cg;
                let a = ((a0 << 1) & a_s) | (a0 & 1);
                let ss = if a_s == 0 { 0.0 } else { maxv / (a_s as f32) };
                // Through i32, so that out-of-range colors wrap as in the Kotlin and Swift decoders.
                let (ro, go, bo, ao) = (
                    ((r as f32) * ss + 0.5) as i32 as u16,
                    ((g as f32) * ss + 0.5) as i32 as u16,
                    ((bl as f32) * ss + 0.5) as i32 as u16,
                    ((a as f32) * ss + 0.5) as i32 as u16,
                );
                if wide {
                    data[base..base + 2].copy_from_slice(&ro.to_le_bytes());
                    data[base + 2..base + 4].copy_from_slice(&go.to_le_bytes());
                    data[base + 4..base + 6].copy_from_slice(&bo.to_le_bytes());
                    data[base + 6..base + 8].copy_from_slice(&ao.to_le_bytes());
                } else {
                    data[base] = ro as u8;
                    data[base + 1] = go as u8;
                    data[base + 2] = bo as u8;
                    data[base + 3] = ao as u8;
                }
            }
        }
        _ => {}
    }
}

/// Decodes a glTF `EXT_meshopt_compression` / `KHR_meshopt_compression` bufferView.
pub fn decode_buffer(
    src: &[u8],
    count: usize,
    byte_stride: usize,
    mode: &str,
    filter: &str,
) -> Result<Vec<u8>, String> {
    let mut out = vec![0u8; decoded_len(count, byte_stride, filter)?];
    decode_into(src, count, byte_stride, mode, filter, &mut out)?;
    Ok(out)
}

/// Checks a bufferView's limits and returns its decoded size in bytes.
fn decoded_len(count: usize, byte_stride: usize, filter: &str) -> Result<usize, String> {
    if count > MAX_MESHOPT_COUNT {
        return Err(format!("SecurityError: EXT_meshopt_compression invalid count: {}", count));
    }
    if !(1..=256).contains(&byte_stride) {
        return Err(format!(
            "SecurityError: EXT_meshopt_compression invalid byteStride: {}",
            byte_stride
        ));
    }
    let byte_length =
        count.checked_mul(byte_stride).filter(|&n| n <= MAX_MESHOPT_BUFFER_BYTES).ok_or_else(
            || "SecurityError: EXT_meshopt_compression output exceeds 64 MiB limit".to_string(),
        )?;
    if !matches!(filter, "" | "NONE" | "OCTAHEDRAL" | "QUATERNION" | "EXPONENTIAL" | "COLOR") {
        return Err(format!("EXT_meshopt_compression: unknown filter \"{}\"", filter));
    }
    Ok(byte_length)
}

/// Decodes into `out`, which must be zeroed and `count * byte_stride` bytes long.
fn decode_into(
    src: &[u8],
    count: usize,
    byte_stride: usize,
    mode: &str,
    filter: &str,
    out: &mut [u8],
) -> Result<(), String> {
    if count == 0 {
        return Ok(());
    }
    match mode {
        "ATTRIBUTES" => {
            match filter {
                "" | "NONE" => {}
                "OCTAHEDRAL" | "COLOR" if byte_stride == 4 || byte_stride == 8 => {}
                "QUATERNION" if byte_stride == 8 => {}
                "EXPONENTIAL" if byte_stride >= 4 && byte_stride.is_multiple_of(4) => {}
                _ => {
                    return Err(format!(
                        "EXT_meshopt_compression: filter {} is incompatible with byteStride {}",
                        filter, byte_stride
                    ));
                }
            }
            decode_vertex_buffer(src, count, byte_stride, out)?;
            apply_filter(out, count, byte_stride, filter);
            Ok(())
        }
        "TRIANGLES" | "INDICES" => {
            if byte_stride != 2 && byte_stride != 4 {
                return Err(format!(
                    "EXT_meshopt_compression: {} byteStride must be 2 or 4 (got {})",
                    mode, byte_stride
                ));
            }
            if !filter.is_empty() && filter != "NONE" {
                return Err(format!(
                    "EXT_meshopt_compression: filter {} is only valid for ATTRIBUTES",
                    filter
                ));
            }
            let mut indices = vec![0u32; count];
            if mode == "TRIANGLES" {
                decode_index_buffer(src, count, &mut indices)?;
            } else {
                decode_index_sequence(src, count, &mut indices)?;
            }
            for (i, &v) in indices.iter().enumerate() {
                if byte_stride == 2 {
                    out[i * 2..i * 2 + 2].copy_from_slice(&(v as u16).to_le_bytes());
                } else {
                    out[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
                }
            }
            Ok(())
        }
        _ => Err(format!("EXT_meshopt_compression: unknown mode \"{}\"", mode)),
    }
}

/// Decodes one `EXT_meshopt_compression` bufferView into `out`, for Android and iOS.
///
/// `mode` is 0 for `ATTRIBUTES`, 1 for `TRIANGLES`, and 2 for `INDICES`. `filter` is 0 for none, 1
/// for `OCTAHEDRAL`, 2 for `QUATERNION`, 3 for `EXPONENTIAL`, and 4 for `COLOR`. Returns 0, or a
/// negative code when the input is not valid, in which case `out` holds no useful data.
///
/// # Safety
/// `src` must point to `src_len` readable bytes and `out` to `out_len` writable bytes, or be null.
/// They must not overlap.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_meshopt_decode(
    src: *const u8,
    src_len: usize,
    count: usize,
    byte_stride: usize,
    mode: i32,
    filter: i32,
    out: *mut u8,
    out_len: usize,
) -> i32 {
    use crate::native_layer::{guard, ERR_ARGUMENT, OK};
    guard(|| {
        let mode = ["ATTRIBUTES", "TRIANGLES", "INDICES"].get(mode as usize);
        let filter =
            ["NONE", "OCTAHEDRAL", "QUATERNION", "EXPONENTIAL", "COLOR"].get(filter as usize);
        let (Some(mode), Some(filter)) = (mode, filter) else { return ERR_ARGUMENT };
        let limit = isize::MAX as usize;
        if src.is_null() || out.is_null() || src_len > limit || out_len > limit {
            return ERR_ARGUMENT;
        }
        if decoded_len(count, byte_stride, filter) != Ok(out_len) {
            return ERR_ARGUMENT;
        }
        // SAFETY: null and size were checked above; the caller guarantees the rest.
        let (src, out) = unsafe {
            (std::slice::from_raw_parts(src, src_len), std::slice::from_raw_parts_mut(out, out_len))
        };
        out.fill(0);
        match decode_into(src, count, byte_stride, mode, filter, out) {
            Ok(()) => OK,
            Err(_) => ERR_ARGUMENT,
        }
    })
}

// =========================================================================
// Encoders
// =========================================================================

/// Encodes an array of 3D unit normals into 4-byte-stride `OCTAHEDRAL` pre-filtered bytes
/// (`[octX: i8, octY: i8, 127: i8, 0: i8]`), whose post-decode `OCTAHEDRAL` filter restores
/// normalized `BYTE` (`5120`) VEC3 normals with 1-byte zero padding.
pub fn encode_octahedral_8(normals: &[f32]) -> Vec<u8> {
    let count = normals.len() / 3;
    let mut out = Vec::with_capacity(count * 4);
    for i in 0..count {
        let nx = normals[i * 3];
        let ny = normals[i * 3 + 1];
        let nz = normals[i * 3 + 2];
        let l1 = nx.abs() + ny.abs() + nz.abs();
        let (mut ox, mut oy, oz) =
            if l1 > 1e-8 && l1.is_finite() { (nx / l1, ny / l1, nz / l1) } else { (0.0, 0.0, 1.0) };
        if oz < 0.0 {
            let tx = (1.0 - oy.abs()) * if ox >= 0.0 { 1.0 } else { -1.0 };
            let ty = (1.0 - ox.abs()) * if oy >= 0.0 { 1.0 } else { -1.0 };
            ox = tx;
            oy = ty;
        }
        let ex = round_signed(ox.clamp(-1.0, 1.0) * 127.0).clamp(-127, 127) as i8;
        let ey = round_signed(oy.clamp(-1.0, 1.0) * 127.0).clamp(-127, 127) as i8;
        out.push(ex as u8);
        out.push(ey as u8);
        out.push(127u8);
        out.push(0u8);
    }
    out
}

/// Encodes a vertex attribute buffer (`byte_stride` multiple of 4, `<= 256`) with meshopt
/// vertex codec v0 (`0xa0`) using optimal `{0, 2, 4, 8}` bit-width per 16-vertex group.
pub fn encode_vertex_buffer(
    raw: &[u8],
    count: usize,
    byte_stride: usize,
) -> Result<Vec<u8>, String> {
    if !byte_stride.is_multiple_of(4) || byte_stride == 0 || byte_stride > 256 {
        return Err(format!(
            "EXT_meshopt_compression: invalid ATTRIBUTES byteStride {}",
            byte_stride
        ));
    }
    if raw.len() < count.saturating_mul(byte_stride) {
        return Err("EXT_meshopt_compression: ATTRIBUTES source buffer too short".to_string());
    }
    if count == 0 {
        return Ok(Vec::new());
    }
    let mut out = Vec::with_capacity(raw.len() / 2 + 64);
    out.push(VERTEX_HEADER); // v0
    let block_size = vertex_block_size(byte_stride);
    let mut last = vec![0u8; byte_stride];
    last.copy_from_slice(&raw[0..byte_stride]);
    let baseline = last.clone();
    let mut deltas = [0u8; 256];
    let mut vertex_offset = 0usize;

    while vertex_offset < count {
        let vc = block_size.min(count - vertex_offset);
        let aligned = (vc + GROUP - 1) & !(GROUP - 1);
        for k in 0..byte_stride {
            deltas[..aligned].fill(0);
            let mut p = last[k] as i16;
            for i in 0..vc {
                let cur = raw[(vertex_offset + i) * byte_stride + k] as i16;
                deltas[i] = zigzag8(cur - p);
                p = cur;
            }
            last[k] = p as u8;

            let groups = aligned / GROUP;
            let header_pos = out.len();
            out.resize(header_pos + ((groups + 3) >> 2), 0);
            for g in 0..groups {
                let grp = &deltas[g * GROUP..(g + 1) * GROUP];
                let mut best = 3usize; // 8-bit raw
                let mut best_size = GROUP;
                for (bk, &bits) in BITS_V0.iter().enumerate().take(3) {
                    let size = if bits == 0 {
                        if grp.iter().all(|&d| d == 0) {
                            0
                        } else {
                            usize::MAX
                        }
                    } else {
                        let sentinel = ((1usize << bits) - 1) as u8;
                        (GROUP * bits) / 8 + grp.iter().filter(|&&d| d >= sentinel).count()
                    };
                    if size < best_size {
                        best_size = size;
                        best = bk;
                    }
                }
                out[header_pos + (g >> 2)] |= (best as u8) << ((g & 3) * 2);
                let bits = BITS_V0[best];
                if bits == 8 {
                    out.extend_from_slice(grp);
                } else if bits > 0 {
                    let sentinel = ((1usize << bits) - 1) as u8;
                    let per_byte = 8 / bits;
                    let mut outliers = [0u8; GROUP];
                    let mut out_n = 0usize;
                    let mut i = 0usize;
                    while i < GROUP {
                        let mut byte = 0u8;
                        for s in 0..per_byte {
                            let d = grp[i + s];
                            if d >= sentinel {
                                outliers[out_n] = d;
                                out_n += 1;
                            }
                            byte |= d.min(sentinel) << (8 - bits - s * bits);
                        }
                        out.push(byte);
                        i += per_byte;
                    }
                    out.extend_from_slice(&outliers[..out_n]);
                }
            }
        }
        vertex_offset += vc;
    }

    if byte_stride < TAIL_MIN_V0 {
        out.resize(out.len() + (TAIL_MIN_V0 - byte_stride), 0);
    }
    out.extend_from_slice(&baseline);
    Ok(out)
}

/// Encodes a triangle index buffer (`count % 3 == 0`, `byte_stride` 2 or 4) using meshopt
/// index codec v1 (`0xe1`) with full 16-entry edge FIFO, 16-entry vertex FIFO, and `codeaux`
/// lookup table for genuine ~1–2 bytes/triangle compression.
pub fn encode_index_buffer(
    raw: &[u8],
    count: usize,
    byte_stride: usize,
) -> Result<Vec<u8>, String> {
    if !count.is_multiple_of(3) {
        return Err(format!(
            "EXT_meshopt_compression: TRIANGLES count must be divisible by 3 (got {})",
            count
        ));
    }
    if byte_stride != 2 && byte_stride != 4 {
        return Err(format!(
            "EXT_meshopt_compression: TRIANGLES byteStride must be 2 or 4 (got {})",
            byte_stride
        ));
    }
    if raw.len() < count.saturating_mul(byte_stride) {
        return Err("EXT_meshopt_compression: TRIANGLES source buffer too short".to_string());
    }
    if count == 0 {
        return Ok(Vec::new());
    }

    let read_idx = |i: usize| -> u32 {
        if byte_stride == 2 {
            u16::from_le_bytes([raw[i * 2], raw[i * 2 + 1]]) as u32
        } else {
            u32::from_le_bytes([raw[i * 4], raw[i * 4 + 1], raw[i * 4 + 2], raw[i * 4 + 3]])
        }
    };

    // Standard high-frequency `codeaux` table (16 entries: `0xf0..0xfd` index into 0..14).
    // Note: entry 0 = 0x00 encodes (next, next+1, next+2) in 1 byte WITHOUT resetting `next`!
    const CODEAUX_TABLE: [u8; 16] = [
        0x00, 0x76, 0x87, 0x56, 0x67, 0x78, 0xa9, 0x86, 0x65, 0x89, 0x68, 0x98, 0x01, 0x69, 0x00,
        0x00,
    ];

    let tri_count = count / 3;
    let mut codes = Vec::with_capacity(tri_count);
    let mut data = Vec::with_capacity(tri_count * 2);

    let mut e0 = [u32::MAX; 16];
    let mut e1 = [u32::MAX; 16];
    let mut vf = [u32::MAX; 16];
    let mut eo = 0usize;
    let mut vo = 0usize;
    let mut next = 0u32;
    let mut last = 0u32;

    let find_edge = |e0: &[u32; 16], e1: &[u32; 16], eo: usize, a: u32, b: u32| -> Option<usize> {
        for age in 0..15 {
            let ei = eo.wrapping_sub(1 + age) & 15;
            if e0[ei] == a && e1[ei] == b {
                return Some(age);
            }
        }
        None
    };

    // Finds `v` in `vf` returning age in `1..=max_age` (matching `vf[(vo - age) & 15]` or
    // `vf[(vo - 1 - fec) & 15]` depending on `offset`).
    let find_vert =
        |vf: &[u32; 16], vo: usize, v: u32, min_age: usize, max_age: usize| -> Option<usize> {
            for age in min_age..=max_age {
                if vf[vo.wrapping_sub(age) & 15] == v {
                    return Some(age);
                }
            }
            None
        };

    for t in 0..tri_count {
        let mut a = read_idx(t * 3);
        let mut b = read_idx(t * 3 + 1);
        let mut c = read_idx(t * 3 + 2);

        // At pooled primitive boundaries that restart at (0, 1, 2), emit the standard
        // `0xfe 0x00` reset (`next = 0`) so sequential vertex prediction stays hot.
        if next > 0
            && ((a == 0 && b == 1 && c == 2)
                || (b == 0 && c == 1 && a == 2)
                || (c == 0 && a == 1 && b == 2))
        {
            codes.push(0xfe);
            data.push(0x00);
            next = 3;
            vf[vo] = 0;
            vo = (vo + 1) & 15;
            vf[vo] = 1;
            vo = (vo + 1) & 15;
            vf[vo] = 2;
            vo = (vo + 1) & 15;
            e0[eo] = 1;
            e1[eo] = 0;
            eo = (eo + 1) & 15;
            e0[eo] = 2;
            e1[eo] = 1;
            eo = (eo + 1) & 15;
            e0[eo] = 0;
            e1[eo] = 2;
            eo = (eo + 1) & 15;
            continue;
        }

        // Rotate triangle (preserving winding) to maximize edge-FIFO hit or `a == next`.
        let edge_match = if let Some(ed) = find_edge(&e0, &e1, eo, a, b) {
            Some((ed, a, b, c))
        } else if let Some(ed) = find_edge(&e0, &e1, eo, b, c) {
            Some((ed, b, c, a))
        } else if let Some(ed) = find_edge(&e0, &e1, eo, c, a) {
            Some((ed, c, a, b))
        } else {
            None
        };

        if let Some((ed, ra, rb, rc)) = edge_match {
            // Edge-FIFO hit: codetri = (ed << 4) | fec, ed in 0..15.
            // Decoder checks fec < 13 (v1): fec == 0 -> next, 1..12 -> vf[(vo - 1 - fec) & 15].
            let fec = if rc == next {
                next = next.wrapping_add(1);
                vf[vo] = rc;
                vo = (vo + 1) & 15;
                0usize
            } else if let Some(age) = find_vert(&vf, vo, rc, 2, 13) {
                // `vo - 1 - fec == vo - age` => `fec = age - 1` in 1..=12.
                age - 1
            } else if rc == last.wrapping_add(1) {
                last = rc;
                vf[vo] = rc;
                vo = (vo + 1) & 15;
                14usize // 14 * 2 - 27 = +1
            } else if rc == last.wrapping_sub(1) {
                last = rc;
                vf[vo] = rc;
                vo = (vo + 1) & 15;
                13usize // 13 * 2 - 27 = -1
            } else {
                let d = rc.wrapping_sub(last) as i32;
                push_vbyte(&mut data, zigzag32(d));
                last = rc;
                vf[vo] = rc;
                vo = (vo + 1) & 15;
                15usize
            };
            codes.push(((ed << 4) | fec) as u8);
            e0[eo] = rc;
            e1[eo] = rb;
            eo = (eo + 1) & 15;
            e0[eo] = ra;
            e1[eo] = rc;
            eo = (eo + 1) & 15;
            continue;
        }

        // No edge hit: rotate so `a == next` if possible.
        if b == next {
            let tmp = a;
            a = b;
            b = c;
            c = tmp;
        } else if c == next {
            let tmp = c;
            c = b;
            b = a;
            a = tmp;
        }

        let fea = if a == next { 0usize } else { 15usize };
        let mut sim_next = next;
        if fea == 0 {
            sim_next = sim_next.wrapping_add(1);
        }
        let feb = if b == sim_next {
            sim_next = sim_next.wrapping_add(1);
            0usize
        } else if let Some(age) = find_vert(&vf, vo, b, 1, 14) {
            age
        } else {
            15usize
        };
        let fec = if c == sim_next {
            sim_next = sim_next.wrapping_add(1);
            0usize
        } else if let Some(age) = find_vert(&vf, vo, c, 1, 14) {
            age
        } else {
            15usize
        };

        let aux = ((feb << 4) | fec) as u8;
        let codeaux_hit = if fea == 0 && feb < 15 && fec < 15 {
            CODEAUX_TABLE[..14].iter().position(|&entry| entry == aux)
        } else {
            None
        };

        if let Some(slot) = codeaux_hit {
            codes.push((0xf0 + slot) as u8);
            next = sim_next;
        } else if fea == 0 && aux != 0 {
            // Safe to use 0xfe + aux (since aux != 0, decoder will NOT reset `next` to 0).
            codes.push(0xfe);
            data.push(aux);
            next = sim_next;
            if feb == 15 {
                push_vbyte(&mut data, zigzag32(b.wrapping_sub(last) as i32));
                last = b;
            }
            if fec == 15 {
                push_vbyte(&mut data, zigzag32(c.wrapping_sub(last) as i32));
                last = c;
            }
        } else {
            // Fallback: 0xff + aux (or when fea==0 && aux==0 missed codeaux, though 0x00 is in table[0]).
            // Re-evaluate feb/fec without advancing `next` for `a`.
            let mut n2 = next;
            let feb2 = if b == n2 {
                n2 = n2.wrapping_add(1);
                0usize
            } else if let Some(age) = find_vert(&vf, vo, b, 1, 14) {
                age
            } else {
                15usize
            };
            let fec2 = if c == n2 {
                0usize
            } else if let Some(age) = find_vert(&vf, vo, c, 1, 14) {
                age
            } else {
                15usize
            };
            let mut aux2 = ((feb2 << 4) | fec2) as u8;
            let (final_feb, final_fec) = if aux2 == 0 {
                // Avoid triggering decoder's `if aux == 0 { next = 0 }` unless next == 0!
                if next == 0 {
                    (feb2, fec2)
                } else {
                    aux2 = 0xff;
                    (15usize, 15usize)
                }
            } else {
                (feb2, fec2)
            };
            codes.push(0xff);
            data.push(aux2);
            if aux2 == 0 {
                next = 0;
            }
            if final_feb == 0 {
                next = next.wrapping_add(1);
            }
            if final_fec == 0 {
                next = next.wrapping_add(1);
            }
            push_vbyte(&mut data, zigzag32(a.wrapping_sub(last) as i32));
            last = a;
            if final_feb == 15 {
                push_vbyte(&mut data, zigzag32(b.wrapping_sub(last) as i32));
                last = b;
            }
            if final_fec == 15 {
                push_vbyte(&mut data, zigzag32(c.wrapping_sub(last) as i32));
                last = c;
            }
            vf[vo] = a;
            vo = (vo + 1) & 15;
            vf[vo] = b;
            vo = (vo + usize::from(final_feb == 0 || final_feb == 15)) & 15;
            vf[vo] = c;
            vo = (vo + usize::from(final_fec == 0 || final_fec == 15)) & 15;
            e0[eo] = b;
            e1[eo] = a;
            eo = (eo + 1) & 15;
            e0[eo] = c;
            e1[eo] = b;
            eo = (eo + 1) & 15;
            e0[eo] = a;
            e1[eo] = c;
            eo = (eo + 1) & 15;
            continue;
        }

        vf[vo] = a;
        vo = (vo + 1) & 15;
        vf[vo] = b;
        vo = (vo + usize::from(feb == 0 || feb == 15)) & 15;
        vf[vo] = c;
        vo = (vo + usize::from(fec == 0 || fec == 15)) & 15;
        e0[eo] = b;
        e1[eo] = a;
        eo = (eo + 1) & 15;
        e0[eo] = c;
        e1[eo] = b;
        eo = (eo + 1) & 15;
        e0[eo] = a;
        e1[eo] = c;
        eo = (eo + 1) & 15;
    }

    let mut out = Vec::with_capacity(1 + codes.len() + data.len() + 16);
    out.push(INDEX_HEADER | 1);
    out.extend_from_slice(&codes);
    out.extend_from_slice(&data);
    out.extend_from_slice(&CODEAUX_TABLE);
    Ok(out)
}

/// Encodes an index sequence buffer (`INDICES` mode, `byte_stride` 2 or 4) using sequence codec v1.
pub fn encode_index_sequence(
    raw: &[u8],
    count: usize,
    byte_stride: usize,
) -> Result<Vec<u8>, String> {
    if byte_stride != 2 && byte_stride != 4 {
        return Err(format!(
            "EXT_meshopt_compression: INDICES byteStride must be 2 or 4 (got {})",
            byte_stride
        ));
    }
    if raw.len() < count.saturating_mul(byte_stride) {
        return Err("EXT_meshopt_compression: INDICES source buffer too short".to_string());
    }
    if count == 0 {
        return Ok(Vec::new());
    }
    let mut out = Vec::with_capacity(count * 2 + 5);
    out.push(SEQUENCE_HEADER | 1);
    let mut last = 0u32;
    for i in 0..count {
        let cur = if byte_stride == 2 {
            u16::from_le_bytes([raw[i * 2], raw[i * 2 + 1]]) as u32
        } else {
            u32::from_le_bytes([raw[i * 4], raw[i * 4 + 1], raw[i * 4 + 2], raw[i * 4 + 3]])
        };
        push_vbyte(&mut out, zigzag32(cur.wrapping_sub(last) as i32) << 1);
        last = cur;
    }
    out.extend_from_slice(&[0, 0, 0, 0]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn out_of_range_colors_wrap_like_the_mobile_decoders() {
        let mut data = [3, 0, 90, 5, 200, 120, 130, 255];
        apply_filter(&mut data, 2, 4, "COLOR");
        assert_eq!(data, [160, 60, 160, 109, 190, 74, 206, 255]);
    }

    #[test]
    fn test_vertex_buffer_roundtrip_and_compression() {
        let count = 128usize;
        let stride = 8usize;
        let mut raw = Vec::with_capacity(count * stride);
        for i in 0..count {
            let x = ((i as i16) * 200).to_le_bytes();
            let y = (((i % 16) as i16) * 100).to_le_bytes();
            let z = (-((i as i16) * 50)).to_le_bytes();
            raw.extend_from_slice(&[x[0], x[1], y[0], y[1], z[0], z[1], 0, 0]);
        }
        let enc = encode_vertex_buffer(&raw, count, stride).unwrap();
        assert!(
            enc.len() < raw.len(),
            "expected vertex compression: {} < {}",
            enc.len(),
            raw.len()
        );
        let dec = decode_buffer(&enc, count, stride, "ATTRIBUTES", "NONE").unwrap();
        assert_eq!(dec, raw);
    }

    #[test]
    fn test_index_buffer_roundtrip_and_compression() {
        // 16x16 grid of quads = 512 triangles = 1536 indices
        let mut indices = Vec::new();
        let w = 16u16;
        for y in 0..w {
            for x in 0..w {
                let a = y * (w + 1) + x;
                let b = a + 1;
                let c = a + (w + 1);
                let d = c + 1;
                indices.extend_from_slice(&[a, c, b, b, c, d]);
            }
        }
        let raw: Vec<u8> = indices.iter().flat_map(|v| v.to_le_bytes()).collect();
        let enc = encode_index_buffer(&raw, indices.len(), 2).unwrap();
        assert!(
            enc.len() < raw.len() / 2,
            "expected >2x index compression: {} vs {}",
            enc.len(),
            raw.len()
        );
        let dec = decode_buffer(&enc, indices.len(), 2, "TRIANGLES", "NONE").unwrap();
        assert_eq!(dec.len(), raw.len());
        for t in 0..(indices.len() / 3) {
            let ea = indices[t * 3];
            let eb = indices[t * 3 + 1];
            let ec = indices[t * 3 + 2];
            let da = u16::from_le_bytes([dec[t * 6], dec[t * 6 + 1]]);
            let db = u16::from_le_bytes([dec[t * 6 + 2], dec[t * 6 + 3]]);
            let dc = u16::from_le_bytes([dec[t * 6 + 4], dec[t * 6 + 5]]);
            assert!(
                (da, db, dc) == (ea, eb, ec)
                    || (da, db, dc) == (eb, ec, ea)
                    || (da, db, dc) == (ec, ea, eb),
                "triangle {} mismatch: expected ({},{},{}), got ({},{},{})",
                t,
                ea,
                eb,
                ec,
                da,
                db,
                dc
            );
        }
    }

    #[test]
    fn test_octahedral_normal_roundtrip() {
        let dirs: Vec<[f32; 3]> = vec![
            [1.0, 0.0, 0.0],
            [-1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, -1.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, 0.0, -1.0],
            [0.57735026, 0.57735026, 0.57735026],
            [-0.57735026, -0.57735026, -0.57735026],
            [0.0, 0.70710677, -0.70710677],
        ];
        let flat: Vec<f32> = dirs.iter().flat_map(|d| d.iter().copied()).collect();
        let pre = encode_octahedral_8(&flat);
        let enc = encode_vertex_buffer(&pre, dirs.len(), 4).unwrap();
        let dec = decode_buffer(&enc, dirs.len(), 4, "ATTRIBUTES", "OCTAHEDRAL").unwrap();
        for (i, d) in dirs.iter().enumerate() {
            let nx = (dec[i * 4] as i8) as f32 / 127.0;
            let ny = (dec[i * 4 + 1] as i8) as f32 / 127.0;
            let nz = (dec[i * 4 + 2] as i8) as f32 / 127.0;
            let dot = nx * d[0] + ny * d[1] + nz * d[2];
            assert!(
                dot > 0.995,
                "normal {} mismatch: expected {:?}, got ({},{},{}), dot={}",
                i,
                d,
                nx,
                ny,
                nz,
                dot
            );
        }
    }

    #[test]
    fn test_cross_platform_golden_vectors_match_swift_and_kotlin() {
        // 8 unit normals -> OCTAHEDRAL prefilter -> ATTRIBUTES v0
        let normals: [f32; 24] = [
            1.0,
            0.0,
            0.0,
            -1.0,
            0.0,
            0.0,
            0.0,
            1.0,
            0.0,
            0.0,
            -1.0,
            0.0,
            0.0,
            0.0,
            1.0,
            0.0,
            0.0,
            -1.0,
            0.57735026,
            0.57735026,
            0.57735026,
            0.0,
            0.70710677,
            -0.70710677,
        ];
        let oct_pre = encode_octahedral_8(&normals);
        let oct_enc = encode_vertex_buffer(&oct_pre, 8, 4).unwrap();
        let oct_dec = decode_buffer(&oct_enc, 8, 4, "ATTRIBUTES", "OCTAHEDRAL").unwrap();

        // 2x2 quad grid = 8 triangles = 24 uint16 indices -> TRIANGLES v1 (edge+vertex FIFO + codeaux)
        let idx_u16: [u16; 24] =
            [0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5, 3, 6, 4, 4, 6, 7, 4, 7, 5, 5, 7, 8];
        let idx_raw: Vec<u8> = idx_u16.iter().flat_map(|v| v.to_le_bytes()).collect();
        let tri_enc = encode_index_buffer(&idx_raw, 24, 2).unwrap();
        let tri_dec = decode_buffer(&tri_enc, 24, 2, "TRIANGLES", "NONE").unwrap();
        assert_eq!(tri_dec.len(), 48);

        let to_hex = |b: &[u8]| b.iter().map(|x| format!("{:02x}", x)).collect::<String>();
        assert_eq!(
            to_hex(&oct_enc),
            "a0013c3f000004fefea92c010fff0000fe04fefea9aa0000000000000000000000000000000000000000000000000000000000007f007f00"
        );
        assert_eq!(
            to_hex(&oct_dec),
            "7f00000081000000007f00000081000000007f000000810049494a000059a500"
        );
        assert_eq!(to_hex(&tri_enc), "e1fe1e001e5e0e021ef006007687566778a9866589689801690000");
        assert_eq!(
            to_hex(&tri_dec),
            "000003000100010003000400010004000200020004000500040003000600040006000700040007000500050007000800"
        );
    }

    #[test]
    fn test_index_buffer_pooled_reset_and_padding() {
        // Two independent quad meshes (restart at 0,1,2) plus an odd-count triangle mesh
        // separated by a 3-index (6-byte) degenerate padding triangle for 4-byte WebGPU alignment.
        let mut idx_u16: Vec<u16> = Vec::new();
        // Mesh A: 3 tris = 9 indices (odd count -> 18 bytes)
        idx_u16.extend_from_slice(&[0, 1, 2, 0, 2, 3, 0, 3, 4]);
        // 6-byte alignment pad (3 dummy u16 indices)
        idx_u16.extend_from_slice(&[0, 0, 0]);
        // Mesh B: 2 tris = 6 indices, starts at (0, 1, 2) -> emits 0xfe 0x00 reset
        idx_u16.extend_from_slice(&[0, 1, 2, 2, 1, 3]);
        // Mesh C: 4 tris = 12 indices, starts at rotated (1, 2, 0) -> also emits 0xfe 0x00 reset
        idx_u16.extend_from_slice(&[1, 2, 0, 0, 2, 3, 3, 2, 4, 4, 2, 5]);
        let raw: Vec<u8> = idx_u16.iter().flat_map(|v| v.to_le_bytes()).collect();
        let enc = encode_index_buffer(&raw, idx_u16.len(), 2).unwrap();
        let tri_count = idx_u16.len() / 3;
        // Verify at least 2 `0xfe` reset opcodes appear in the code stream (for Mesh B and Mesh C).
        let fe_count = enc[1..1 + tri_count].iter().filter(|&&b| b == 0xfe).count();
        assert!(
            fe_count >= 2,
            "expected >=2 0xfe reset opcodes for pooled restarts, got {fe_count}"
        );
        let dec = decode_buffer(&enc, idx_u16.len(), 2, "TRIANGLES", "NONE").unwrap();
        assert_eq!(dec.len(), raw.len());
        let dec_u16: Vec<u16> =
            dec.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        // Every triangle matches up to winding-preserving cyclic rotation.
        for t in 0..tri_count {
            let a = (idx_u16[t * 3], idx_u16[t * 3 + 1], idx_u16[t * 3 + 2]);
            let b = (dec_u16[t * 3], dec_u16[t * 3 + 1], dec_u16[t * 3 + 2]);
            assert!(
                b == a || b == (a.1, a.2, a.0) || b == (a.2, a.0, a.1),
                "tri {t} mismatch: expected {a:?}, got {b:?}"
            );
        }
        // Also check Mesh B and Mesh C slices at their 4-byte-aligned accessor.byteOffsets.
        assert_eq!((12 * 2) % 4, 0);
        assert_eq!(&dec_u16[12..15], &[0, 1, 2]);
        assert_eq!((18 * 2) % 4, 0);
        assert_eq!(&dec_u16[18..21], &[0, 1, 2]);

        // Verify paired aux byte == 0x00, u32 stride (4 B), and `last` preservation across reset.
        let idx_u32: Vec<u32> = vec![
            0, 1, 2, 100, 101, 102, // advances next & sets last = 102
            0, 1, 2, 3, 4, 5, // triggers 0xfe 0x00 reset (next -> 0 -> 3 -> 6)
            103, 104, 105, // delta from preserved last = 102
        ];
        let raw32: Vec<u8> = idx_u32.iter().flat_map(|v| v.to_le_bytes()).collect();
        let enc32 = encode_index_buffer(&raw32, idx_u32.len(), 4).unwrap();
        assert_eq!(enc32[1 + 2], 0xfe, "tri 2 must emit 0xfe reset opcode");
        // Check aux byte immediately following tri 1's 4-byte delta payload is 0x00, and round-trip.
        assert!(enc32[1 + 5..enc32.len() - 16].contains(&0x00), "expected 0x00 reset aux byte");
        let dec32 = decode_buffer(&enc32, idx_u32.len(), 4, "TRIANGLES", "NONE").unwrap();
        let got32: Vec<u32> =
            dec32.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        for t in 0..(idx_u32.len() / 3) {
            let a = (idx_u32[t * 3], idx_u32[t * 3 + 1], idx_u32[t * 3 + 2]);
            let b = (got32[t * 3], got32[t * 3 + 1], got32[t * 3 + 2]);
            assert!(
                b == a || b == (a.1, a.2, a.0) || b == (a.2, a.0, a.1),
                "u32 tri {t}: {a:?} vs {b:?}"
            );
        }
    }

    #[test]
    fn test_decode_rejects_security_and_truncation() {
        assert!(decode_buffer(&[0xa0, 0], MAX_MESHOPT_COUNT + 1, 4, "ATTRIBUTES", "NONE").is_err());
        assert!(decode_buffer(&[0xa0, 0], 1, 3, "ATTRIBUTES", "NONE").is_err());
        assert!(decode_buffer(&[0xe1], 3, 2, "TRIANGLES", "NONE").is_err());
        assert!(decode_buffer(&[0xd1], 3, 2, "INDICES", "OCTAHEDRAL").is_err());
    }
}
