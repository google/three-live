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

//! Streaming MCAP v0 container reader with random-access `ChunkIndex` skipping,
//! pure-Rust LZ4/ZSTD multi-frame decompression, CRC-32 verification, single-pass
//! sequential fallback, and legacy ROS 2 `.db3` SQLite guard.

use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs::{self, File};
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::path::Path;

/// MCAP v0 8-byte file magic (header and footer).
pub const MCAP_MAGIC: &[u8; 8] = b"\x89MCAP0\r\n";

const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";

// MCAP v0 record opcodes.
const OP_HEADER: u8 = 0x01;
const OP_FOOTER: u8 = 0x02;
const OP_SCHEMA: u8 = 0x03;
const OP_CHANNEL: u8 = 0x04;
const OP_MESSAGE: u8 = 0x05;
const OP_CHUNK: u8 = 0x06;
const OP_CHUNK_INDEX: u8 = 0x08;
const OP_STATISTICS: u8 = 0x0B;
const OP_DATA_END: u8 = 0x0F;

const MAX_RECORD_BYTES: u64 = 64 * 1024 * 1024;
const MAX_COMPRESSED_CHUNK_BYTES: u64 = 256 * 1024 * 1024;
const MAX_UNCOMPRESSED_CHUNK_BYTES: usize = 256 * 1024 * 1024;
const MAX_TOTAL_DECOMPRESSED_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB cumulative budget
const MAX_ZSTD_WINDOW_BYTES: u64 = 32 * 1024 * 1024; // 32 MiB ceiling (blocks 128 MiB window bombs)
const MIN_ZSTD_WINDOW_BYTES: u64 = 8 * 1024 * 1024; // 8 MiB floor (covers zstd default levels 1..19)
const MAX_INITIAL_RECORD_CAP: usize = 4 * 1024 * 1024;
const MAX_SCHEMAS: usize = 65_535;
const MAX_CHANNELS: usize = 65_536;
const MAX_CHUNK_INDEXES: usize = 1_000_000;
const MAX_METADATA_YAML_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McapSchema {
    pub id: u16,
    pub name: String,
    pub encoding: String,
    #[serde(skip_serializing)]
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McapChannel {
    pub id: u16,
    pub schema_id: u16,
    pub topic: String,
    pub message_encoding: String,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub metadata: BTreeMap<String, String>,
}

#[derive(Debug, Clone)]
pub struct McapChunkIndex {
    pub message_start_time: u64,
    pub message_end_time: u64,
    pub chunk_start_offset: u64,
    pub chunk_length: u64,
    pub message_index_offsets: BTreeMap<u16, u64>,
    pub compression: String,
    pub compressed_size: u64,
    pub uncompressed_size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McapStatistics {
    pub message_count: u64,
    pub schema_count: u16,
    pub channel_count: u32,
    pub attachment_count: u32,
    pub metadata_count: u32,
    pub chunk_count: u32,
    pub message_start_time: u64,
    pub message_end_time: u64,
    pub channel_message_counts: BTreeMap<u16, u64>,
}

#[derive(Debug, Clone)]
pub struct McapSummary {
    pub profile: String,
    pub library: String,
    pub schemas: BTreeMap<u16, McapSchema>,
    pub channels: BTreeMap<u16, McapChannel>,
    pub chunk_indexes: Vec<McapChunkIndex>,
    pub compressions: Vec<String>,
    pub statistics: Option<McapStatistics>,
    pub has_summary: bool,
    pub summary_start: u64,
    pub footer_offset: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct McapMessageRef<'a> {
    pub channel_id: u16,
    pub sequence: u32,
    pub log_time: u64,
    pub publish_time: u64,
    pub data: &'a [u8],
}

#[derive(Debug, Clone, Default)]
pub struct McapStreamStats {
    pub chunks_read: usize,
    pub chunks_skipped: usize,
    pub messages_delivered: usize,
    pub used_chunk_index: bool,
}

/// Checks for legacy ROS 2 SQLite3 (`.db3`) bags and fails fast with exact conversion instructions.
/// Guards against blocking on FIFOs / character devices by verifying regular-file metadata before opening.
pub fn check_not_sqlite_bag(path: &Path) -> Result<(), String> {
    let sqlite_err = |detail: &str| {
        format!(
            "legacy ROS 2 SQLite3 bag ({detail}) is not supported directly; convert it to MCAP first:\n  ros2 bag convert -i <bag_dir> -o convert.yaml   # with output_bags: [{{uri: <out_dir>, storage_id: mcap}}]\n  # or record new bags directly in MCAP: ros2 bag record -s mcap <topics...>"
        )
    };

    let Ok(meta) = fs::metadata(path) else {
        // Let caller report the exact open error, unless extension already marks `.db3`.
        if path
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("db3"))
        {
            return Err(sqlite_err(".db3 file"));
        }
        return Ok(());
    };

    if meta.is_dir() {
        let meta_yaml = path.join("metadata.yaml");
        if fs::metadata(&meta_yaml).is_ok_and(|m| m.is_file()) {
            if let Ok(meta_file) = File::open(&meta_yaml) {
                if meta_file.metadata().is_ok_and(|m| m.is_file()) {
                    let mut content = String::new();
                    let _ = meta_file.take(MAX_METADATA_YAML_BYTES).read_to_string(&mut content);
                    if content.lines().any(|l| {
                        let t = l.trim();
                        t.starts_with("storage_identifier:") && t.contains("sqlite3")
                    }) {
                        return Err(sqlite_err("metadata.yaml storage_identifier: sqlite3"));
                    }
                }
            }
        }
        if let Ok(rd) = fs::read_dir(path) {
            let mut has_db3 = false;
            let mut has_mcap = false;
            for ent in rd.flatten() {
                let p = ent.path();
                if let Some(ext) = p.extension().and_then(|s| s.to_str()) {
                    if ext.eq_ignore_ascii_case("db3") {
                        has_db3 = true;
                    } else if ext.eq_ignore_ascii_case("mcap") {
                        has_mcap = true;
                    }
                }
            }
            if has_db3 && !has_mcap {
                return Err(sqlite_err(".db3 files in directory"));
            }
        }
        return Ok(());
    }

    if path.extension().and_then(|s| s.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("db3"))
    {
        return Err(sqlite_err(".db3 file"));
    }

    if !meta.is_file() {
        return Err(format!("path \"{}\" is not a regular file", path.display()));
    }

    if let Ok(mut f) = File::open(path) {
        if f.metadata().is_ok_and(|m| m.is_file()) {
            let mut head = [0u8; 16];
            if f.read_exact(&mut head).is_ok() && &head == SQLITE_MAGIC {
                return Err(sqlite_err("SQLite3 header"));
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Table-driven IEEE CRC-32 (pure Rust, zero crates)
// ---------------------------------------------------------------------------

const fn make_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut crc = i as u32;
        let mut j = 0;
        while j < 8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xedb8_8320;
            } else {
                crc >>= 1;
            }
            j += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
}

const CRC32_TABLE: [u32; 256] = make_crc32_table();

#[inline]
fn crc32_update(mut state: u32, bytes: &[u8]) -> u32 {
    for &b in bytes {
        let idx = ((state ^ (b as u32)) & 0xff) as usize;
        state = (state >> 8) ^ CRC32_TABLE[idx];
    }
    state
}

#[inline]
fn crc32_ieee(bytes: &[u8]) -> u32 {
    !crc32_update(0xffff_ffff, bytes)
}

fn verify_file_range_crc32(
    file: &mut File,
    start: u64,
    end: u64,
    expected_crc: u32,
    label: &str,
) -> Result<(), String> {
    if end < start {
        return Err(format!("invalid {label} byte range [{start}..{end}]"));
    }
    file.seek(SeekFrom::Start(start))
        .map_err(|e| format!("failed to seek for {label} CRC-32: {e}"))?;
    let mut remaining = end - start;
    let mut state = 0xffff_ffffu32;
    let mut scratch = [0u8; 64 * 1024];
    while remaining > 0 {
        let want = (remaining as usize).min(scratch.len());
        file.read_exact(&mut scratch[..want])
            .map_err(|e| format!("I/O error verifying {label} CRC-32: {e}"))?;
        state = crc32_update(state, &scratch[..want]);
        remaining -= want as u64;
    }
    let actual = !state;
    if actual != expected_crc {
        return Err(format!(
            "{label} CRC-32 mismatch: expected 0x{expected_crc:08x}, computed 0x{actual:08x}"
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Little-endian binary slice reader for MCAP record bodies
// ---------------------------------------------------------------------------

struct BinReader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> BinReader<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    fn read_bytes(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self
            .pos
            .checked_add(n)
            .filter(|&e| e <= self.buf.len())
            .ok_or_else(|| "unexpected EOF in MCAP record".to_string())?;
        let slice = &self.buf[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn read_u16(&mut self) -> Result<u16, String> {
        let b = self.read_bytes(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    fn read_u32(&mut self) -> Result<u32, String> {
        let b = self.read_bytes(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_u64(&mut self) -> Result<u64, String> {
        let b = self.read_bytes(8)?;
        Ok(u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]))
    }

    fn read_string(&mut self) -> Result<String, String> {
        let len = self.read_u32()? as usize;
        let b = self.read_bytes(len)?;
        String::from_utf8(b.to_vec()).map_err(|_| "invalid UTF-8 string in MCAP record".to_string())
    }

    fn read_prefixed_bytes(&mut self) -> Result<&'a [u8], String> {
        let len = self.read_u32()? as usize;
        self.read_bytes(len)
    }

    fn read_string_map(&mut self) -> Result<BTreeMap<String, String>, String> {
        let map_bytes = self.read_prefixed_bytes()?;
        let mut sub = BinReader::new(map_bytes);
        let mut out = BTreeMap::new();
        while sub.remaining() > 0 {
            let k = sub.read_string()?;
            let v = sub.read_string()?;
            out.insert(k, v);
        }
        Ok(out)
    }

    fn read_u16_u64_map(&mut self) -> Result<BTreeMap<u16, u64>, String> {
        let map_bytes = self.read_prefixed_bytes()?;
        let mut sub = BinReader::new(map_bytes);
        let mut out = BTreeMap::new();
        while sub.remaining() > 0 {
            let k = sub.read_u16()?;
            let v = sub.read_u64()?;
            out.insert(k, v);
        }
        Ok(out)
    }
}

fn parse_header_body(body: &[u8]) -> Result<(String, String), String> {
    let mut r = BinReader::new(body);
    let profile = r.read_string()?;
    let library = r.read_string()?;
    Ok((profile, library))
}

fn parse_schema_body(body: &[u8]) -> Result<McapSchema, String> {
    let mut r = BinReader::new(body);
    let id = r.read_u16()?;
    if id == 0 {
        return Err("invalid MCAP Schema record: schema_id 0 is reserved".to_string());
    }
    let name = r.read_string()?;
    let encoding = r.read_string()?;
    let data = r.read_prefixed_bytes()?.to_vec();
    Ok(McapSchema { id, name, encoding, data })
}

fn parse_channel_body(body: &[u8]) -> Result<McapChannel, String> {
    let mut r = BinReader::new(body);
    let id = r.read_u16()?;
    let schema_id = r.read_u16()?;
    let topic = r.read_string()?;
    let message_encoding = r.read_string()?;
    let metadata = r.read_string_map()?;
    Ok(McapChannel { id, schema_id, topic, message_encoding, metadata })
}

fn parse_chunk_index_body(body: &[u8]) -> Result<McapChunkIndex, String> {
    let mut r = BinReader::new(body);
    let message_start_time = r.read_u64()?;
    let message_end_time = r.read_u64()?;
    let chunk_start_offset = r.read_u64()?;
    let chunk_length = r.read_u64()?;
    let message_index_offsets = r.read_u16_u64_map()?;
    let _message_index_length = r.read_u64()?;
    let compression = r.read_string()?;
    let compressed_size = r.read_u64()?;
    let uncompressed_size = r.read_u64()?;
    Ok(McapChunkIndex {
        message_start_time,
        message_end_time,
        chunk_start_offset,
        chunk_length,
        message_index_offsets,
        compression,
        compressed_size,
        uncompressed_size,
    })
}

fn parse_statistics_body(body: &[u8]) -> Result<McapStatistics, String> {
    let mut r = BinReader::new(body);
    let message_count = r.read_u64()?;
    let schema_count = r.read_u16()?;
    let channel_count = r.read_u32()?;
    let attachment_count = r.read_u32()?;
    let metadata_count = r.read_u32()?;
    let chunk_count = r.read_u32()?;
    let message_start_time = r.read_u64()?;
    let message_end_time = r.read_u64()?;
    let channel_message_counts = r.read_u16_u64_map()?;
    Ok(McapStatistics {
        message_count,
        schema_count,
        channel_count,
        attachment_count,
        metadata_count,
        chunk_count,
        message_start_time,
        message_end_time,
        channel_message_counts,
    })
}

fn decompress_lz4_multiframe(compressed: &[u8], expected_size: usize) -> Result<Vec<u8>, String> {
    if expected_size == 0 && compressed.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::with_capacity(expected_size.min(MAX_INITIAL_RECORD_CAP));
    let mut cursor = Cursor::new(compressed);
    while (cursor.position() as usize) < compressed.len() {
        let pos = cursor.position() as usize;
        // Handle LZ4 skippable frames (magic 0x184D2A50..=0x184D2A5F + 4-byte LE payload size).
        if compressed.len() - pos >= 8 {
            let magic = u32::from_le_bytes(compressed[pos..pos + 4].try_into().expect("4 bytes"));
            if (0x184d_2a50..=0x184d_2a5f).contains(&magic) {
                let skip_len =
                    u32::from_le_bytes(compressed[pos + 4..pos + 8].try_into().expect("4 bytes"));
                let next = (pos as u64)
                    .checked_add(8)
                    .and_then(|v| v.checked_add(u64::from(skip_len)))
                    .filter(|&p| p <= compressed.len() as u64)
                    .ok_or_else(|| "truncated LZ4 skippable frame in MCAP chunk".to_string())?;
                cursor.set_position(next);
                continue;
            }
        }
        let remaining_cap = expected_size.saturating_sub(out.len()) as u64;
        let dec = lz4_flex::frame::FrameDecoder::new(&mut cursor);
        dec.take(remaining_cap.saturating_add(1))
            .read_to_end(&mut out)
            .map_err(|e| format!("failed to decompress LZ4 MCAP chunk: {e}"))?;
        if out.len() > expected_size {
            return Err(format!(
                "LZ4 MCAP chunk decompressed size exceeds expected {expected_size} bytes"
            ));
        }
        if cursor.position() as usize == pos {
            return Err("LZ4 MCAP chunk decoder made no progress".to_string());
        }
    }
    if out.len() != expected_size {
        return Err(format!(
            "LZ4 MCAP chunk decompressed size mismatch: expected {expected_size}, got {}",
            out.len()
        ));
    }
    Ok(out)
}

fn decompress_zstd_multiframe(compressed: &[u8], expected_size: usize) -> Result<Vec<u8>, String> {
    if expected_size == 0 && compressed.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::with_capacity(expected_size.min(MAX_INITIAL_RECORD_CAP));
    let mut cursor = Cursor::new(compressed);
    let mut dec = ruzstd::decoding::FrameDecoder::new();
    let max_win = (expected_size as u64)
        .max(MIN_ZSTD_WINDOW_BYTES)
        .next_power_of_two()
        .min(MAX_ZSTD_WINDOW_BYTES);
    dec.set_max_window_size(max_win);

    while (cursor.position() as usize) < compressed.len() {
        let pos_before = cursor.position();
        match dec.reset(&mut cursor) {
            Ok(()) => {}
            Err(ruzstd::decoding::errors::FrameDecoderError::ReadFrameHeaderError(
                ruzstd::decoding::errors::ReadFrameHeaderError::SkipFrame { length, .. },
            )) => {
                let next = cursor
                    .position()
                    .checked_add(u64::from(length))
                    .filter(|&p| p <= compressed.len() as u64)
                    .ok_or_else(|| "truncated ZSTD skippable frame in MCAP chunk".to_string())?;
                cursor.set_position(next);
                continue;
            }
            Err(e) => {
                return Err(format!("failed to decode ZSTD frame header in MCAP chunk: {e}"));
            }
        }

        let remaining_budget = (expected_size - out.len()) as u64;
        let frame_cs = dec.content_size();
        if frame_cs > remaining_budget {
            return Err(format!(
                "ZSTD frame declared content size ({frame_cs}) exceeds remaining MCAP chunk size ({remaining_budget})"
            ));
        }

        while !dec.is_finished() {
            dec.decode_blocks(&mut cursor, ruzstd::decoding::BlockDecodingStrategy::UptoBlocks(1))
                .map_err(|e| format!("failed to decompress ZSTD MCAP chunk: {e}"))?;
            let avail = dec.can_collect();
            if out.len().checked_add(avail).is_none_or(|n| n > expected_size) {
                return Err(format!(
                    "ZSTD MCAP chunk decompressed size exceeds expected {expected_size} bytes"
                ));
            }
            if avail > 0 {
                dec.collect_to_writer(&mut out)
                    .map_err(|e| format!("failed to drain ZSTD MCAP chunk: {e}"))?;
            }
        }
        let avail = dec.can_collect();
        if out.len().checked_add(avail).is_none_or(|n| n > expected_size) {
            return Err(format!(
                "ZSTD MCAP chunk decompressed size exceeds expected {expected_size} bytes"
            ));
        }
        if avail > 0 {
            dec.collect_to_writer(&mut out)
                .map_err(|e| format!("failed to drain ZSTD MCAP chunk: {e}"))?;
        }
        if let (Some(expected_ck), Some(actual_ck)) =
            (dec.get_checksum_from_data(), dec.get_calculated_checksum())
        {
            if expected_ck != actual_ck {
                return Err(format!(
                    "ZSTD frame checksum mismatch in MCAP chunk: expected 0x{expected_ck:08x}, got 0x{actual_ck:08x}"
                ));
            }
        }
        if cursor.position() == pos_before {
            return Err("ZSTD MCAP chunk decoder made no progress".to_string());
        }
    }

    if out.len() != expected_size {
        return Err(format!(
            "ZSTD MCAP chunk decompressed size mismatch: expected {expected_size}, got {}",
            out.len()
        ));
    }
    Ok(out)
}

fn decompress_chunk_body(
    body: &[u8],
    total_decompressed: &mut u64,
) -> Result<(String, Vec<u8>), String> {
    let mut r = BinReader::new(body);
    let _msg_start = r.read_u64()?;
    let _msg_end = r.read_u64()?;
    let uncompressed_size = r.read_u64()?;
    let uncompressed_crc = r.read_u32()?;
    let compression = r.read_string()?;
    let records_len = r.read_u64()?;

    if uncompressed_size > MAX_UNCOMPRESSED_CHUNK_BYTES as u64 {
        return Err(format!(
            "MCAP chunk uncompressed size ({uncompressed_size} bytes) exceeds limit ({MAX_UNCOMPRESSED_CHUNK_BYTES} bytes)"
        ));
    }
    let next_total = total_decompressed
        .checked_add(uncompressed_size)
        .filter(|&n| n <= MAX_TOTAL_DECOMPRESSED_BYTES)
        .ok_or_else(|| {
            format!(
                "MCAP cumulative decompressed bytes exceed limit ({MAX_TOTAL_DECOMPRESSED_BYTES} bytes)"
            )
        })?;
    *total_decompressed = next_total;

    let expected_size = uncompressed_size as usize;
    let rec_len_usize = usize::try_from(records_len)
        .map_err(|_| "MCAP chunk records length overflow".to_string())?;
    let compressed = r.read_bytes(rec_len_usize)?;

    let out = match compression.as_str() {
        "" => {
            if compressed.len() != expected_size {
                return Err(format!(
                    "uncompressed MCAP chunk size mismatch: header says {expected_size}, payload has {}",
                    compressed.len()
                ));
            }
            compressed.to_vec()
        }
        "lz4" => decompress_lz4_multiframe(compressed, expected_size)?,
        "zstd" => decompress_zstd_multiframe(compressed, expected_size)?,
        other => {
            return Err(format!(
                "unsupported MCAP chunk compression \"{other}\" (supported: none, lz4, zstd)"
            ));
        }
    };

    if uncompressed_crc != 0 {
        let actual = crc32_ieee(&out);
        if actual != uncompressed_crc {
            return Err(format!(
                "MCAP chunk CRC-32 mismatch: expected 0x{uncompressed_crc:08x}, computed 0x{actual:08x}"
            ));
        }
    }
    Ok((compression, out))
}

fn read_record_header(file: &mut File) -> Result<Option<(u8, u64)>, String> {
    let mut hdr = [0u8; 9];
    let mut got = 0usize;
    while got < hdr.len() {
        let n = file
            .read(&mut hdr[got..])
            .map_err(|e| format!("I/O error reading MCAP record header: {e}"))?;
        if n == 0 {
            if got == 0 {
                return Ok(None);
            }
            return Err("truncated MCAP record header".to_string());
        }
        got += n;
    }
    let op = hdr[0];
    let len = u64::from_le_bytes([hdr[1], hdr[2], hdr[3], hdr[4], hdr[5], hdr[6], hdr[7], hdr[8]]);
    Ok(Some((op, len)))
}

fn read_record_body(file: &mut File, len: u64, max_len: u64) -> Result<Vec<u8>, String> {
    if len > max_len {
        return Err(format!("MCAP record length ({len} bytes) exceeds limit ({max_len} bytes)"));
    }
    let len_usize = usize::try_from(len).map_err(|_| "MCAP record length overflow".to_string())?;
    // Cap initial allocation so a corrupt length header never OOMs before hitting EOF.
    let mut buf = Vec::with_capacity(len_usize.min(MAX_INITIAL_RECORD_CAP));
    file.by_ref()
        .take(len)
        .read_to_end(&mut buf)
        .map_err(|e| format!("I/O error reading MCAP record body: {e}"))?;
    if buf.len() != len_usize {
        return Err(format!(
            "truncated MCAP record body: expected {len_usize} bytes, got {}",
            buf.len()
        ));
    }
    Ok(buf)
}

struct OpenedMcap {
    file: File,
    profile: String,
    library: String,
    header_end: u64,
    summary_start: u64,
    footer_offset: u64,
}

fn open_verified_mcap(path: &Path) -> Result<OpenedMcap, String> {
    check_not_sqlite_bag(path)?;
    let pre_meta = fs::metadata(path)
        .map_err(|e| format!("failed to stat MCAP \"{}\": {e}", path.display()))?;
    if !pre_meta.is_file() {
        return Err(format!("MCAP path \"{}\" is not a regular file", path.display()));
    }
    let mut file =
        File::open(path).map_err(|e| format!("failed to open MCAP \"{}\": {e}", path.display()))?;
    let meta =
        file.metadata().map_err(|e| format!("failed to stat MCAP \"{}\": {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("MCAP path \"{}\" is not a regular file", path.display()));
    }
    let file_len = meta.len();
    if file_len < (MCAP_MAGIC.len() * 2 + 29) as u64 {
        return Err(format!("file \"{}\" is too short to be a valid MCAP", path.display()));
    }
    let footer_offset = file_len - 8 - 29;

    // Verify leading magic.
    let mut magic = [0u8; 8];
    file.read_exact(&mut magic).map_err(|e| format!("failed to read MCAP header magic: {e}"))?;
    if &magic != MCAP_MAGIC {
        return Err(format!(
            "file \"{}\" is not an MCAP v0 file (bad leading magic)",
            path.display()
        ));
    }

    // Read leading Header record (0x01).
    let (h_op, h_len) = read_record_header(&mut file)?
        .ok_or_else(|| "MCAP file missing leading Header record".to_string())?;
    if h_op != OP_HEADER {
        return Err(format!("expected MCAP Header record (0x01), got opcode 0x{h_op:02x}"));
    }
    let header_end = 17u64
        .checked_add(h_len)
        .filter(|&e| e <= footer_offset)
        .ok_or_else(|| "MCAP Header record extends past Footer".to_string())?;
    let h_body = read_record_body(&mut file, h_len, MAX_RECORD_BYTES)?;
    let (profile, library) = parse_header_body(&h_body)?;

    // Verify trailing magic and Footer record (29 bytes immediately preceding trailing magic).
    file.seek(SeekFrom::Start(footer_offset))
        .map_err(|e| format!("failed to seek to MCAP footer: {e}"))?;
    let mut tail = [0u8; 29 + 8];
    file.read_exact(&mut tail).map_err(|e| format!("failed to read MCAP footer: {e}"))?;
    if &tail[29..37] != MCAP_MAGIC {
        return Err(format!(
            "file \"{}\" is truncated or not an MCAP v0 file (bad trailing magic)",
            path.display()
        ));
    }
    if tail[0] != OP_FOOTER {
        return Err(format!(
            "expected MCAP Footer record (0x02) before trailing magic, got opcode 0x{:02x}",
            tail[0]
        ));
    }
    let footer_body_len = u64::from_le_bytes(tail[1..9].try_into().expect("8 bytes"));
    if footer_body_len != 20 {
        return Err(format!("invalid MCAP Footer length {footer_body_len} (expected 20)"));
    }
    let summary_start = u64::from_le_bytes(tail[9..17].try_into().expect("8 bytes"));
    let summary_offset_start = u64::from_le_bytes(tail[17..25].try_into().expect("8 bytes"));
    let summary_crc = u32::from_le_bytes(tail[25..29].try_into().expect("4 bytes"));

    if summary_start != 0 && (summary_start < header_end || summary_start > footer_offset) {
        return Err(format!("invalid MCAP Footer summary_start offset {summary_start}"));
    }
    if summary_offset_start != 0
        && (summary_start == 0
            || summary_offset_start < summary_start
            || summary_offset_start > footer_offset)
    {
        return Err(format!(
            "invalid MCAP Footer summary_offset_start offset {summary_offset_start}"
        ));
    }
    if summary_crc != 0 {
        if summary_start == 0 {
            return Err("invalid MCAP Footer: non-zero summary_crc without Summary".to_string());
        }
        // Per MCAP v0 spec, summary_crc covers [summary_start .. footer_offset + 25]
        // (Summary + Summary Offset + Footer opcode/len/summary_start/summary_offset_start).
        verify_file_range_crc32(
            &mut file,
            summary_start,
            footer_offset + 25,
            summary_crc,
            "MCAP Summary",
        )?;
    }

    Ok(OpenedMcap { file, profile, library, header_end, summary_start, footer_offset })
}

fn read_summary_section(opened: &mut OpenedMcap) -> Result<McapSummary, String> {
    let mut schemas = BTreeMap::new();
    let mut channels = BTreeMap::new();
    let mut chunk_indexes = Vec::new();
    let mut comp_set = BTreeSet::new();
    let mut statistics = None;

    opened
        .file
        .seek(SeekFrom::Start(opened.summary_start))
        .map_err(|e| format!("failed to seek to MCAP Summary section: {e}"))?;
    while opened.file.stream_position().unwrap_or(opened.footer_offset) < opened.footer_offset {
        let Some((op, len)) = read_record_header(&mut opened.file)? else { break };
        let cur = opened.file.stream_position().unwrap_or(opened.footer_offset);
        if cur.checked_add(len).is_none_or(|e| e > opened.footer_offset) {
            return Err("MCAP Summary record extends past Footer".to_string());
        }
        match op {
            OP_SCHEMA => {
                if schemas.len() >= MAX_SCHEMAS {
                    return Err(format!("MCAP exceeds maximum schema count ({MAX_SCHEMAS})"));
                }
                let body = read_record_body(&mut opened.file, len, MAX_RECORD_BYTES)?;
                let s = parse_schema_body(&body)?;
                schemas.insert(s.id, s);
            }
            OP_CHANNEL => {
                if channels.len() >= MAX_CHANNELS {
                    return Err(format!("MCAP exceeds maximum channel count ({MAX_CHANNELS})"));
                }
                let body = read_record_body(&mut opened.file, len, MAX_RECORD_BYTES)?;
                let c = parse_channel_body(&body)?;
                channels.insert(c.id, c);
            }
            OP_CHUNK_INDEX => {
                if chunk_indexes.len() >= MAX_CHUNK_INDEXES {
                    return Err(format!(
                        "MCAP exceeds maximum chunk index count ({MAX_CHUNK_INDEXES})"
                    ));
                }
                let body = read_record_body(&mut opened.file, len, MAX_RECORD_BYTES)?;
                let ci = parse_chunk_index_body(&body)?;
                comp_set.insert(if ci.compression.is_empty() {
                    "none".to_string()
                } else {
                    ci.compression.clone()
                });
                chunk_indexes.push(ci);
            }
            OP_STATISTICS => {
                let body = read_record_body(&mut opened.file, len, MAX_RECORD_BYTES)?;
                statistics = Some(parse_statistics_body(&body)?);
            }
            OP_FOOTER => break,
            _ => {
                opened
                    .file
                    .seek(SeekFrom::Current(
                        i64::try_from(len).map_err(|_| "MCAP record skip overflow".to_string())?,
                    ))
                    .map_err(|e| format!("failed to skip MCAP Summary record: {e}"))?;
            }
        }
    }

    Ok(McapSummary {
        profile: opened.profile.clone(),
        library: opened.library.clone(),
        schemas,
        channels,
        chunk_indexes,
        compressions: comp_set.into_iter().collect(),
        statistics,
        has_summary: true,
        summary_start: opened.summary_start,
        footer_offset: opened.footer_offset,
    })
}

#[allow(clippy::too_many_arguments)]
fn dispatch_chunk_records<P, F>(
    raw: &[u8],
    selected: &HashSet<u16>,
    schemas: &mut BTreeMap<u16, McapSchema>,
    channels: &mut BTreeMap<u16, McapChannel>,
    dynamic_select: bool,
    channel_pred: &P,
    on_message: &mut F,
    stats: &mut McapStreamStats,
    mut track_counts: Option<&mut (BTreeMap<u16, u64>, u64, u64, u64)>,
) -> Result<(), String>
where
    P: Fn(&McapChannel, Option<&McapSchema>) -> bool,
    F: FnMut(&McapChannel, Option<&McapSchema>, McapMessageRef<'_>) -> Result<(), String>,
{
    let mut pos = 0usize;
    while pos < raw.len() {
        if pos + 9 > raw.len() {
            return Err("truncated record header inside MCAP chunk".to_string());
        }
        let op = raw[pos];
        let len_u64 = u64::from_le_bytes(raw[pos + 1..pos + 9].try_into().expect("8 bytes"));
        let len = usize::try_from(len_u64)
            .map_err(|_| "record length overflow inside MCAP chunk".to_string())?;
        let start = pos + 9;
        let Some(end) = start.checked_add(len).filter(|&e| e <= raw.len()) else {
            return Err("truncated record body inside MCAP chunk".to_string());
        };
        let rec = &raw[start..end];
        match op {
            OP_SCHEMA => {
                if schemas.len() < MAX_SCHEMAS {
                    let s = parse_schema_body(rec)?;
                    schemas.entry(s.id).or_insert(s);
                }
            }
            OP_CHANNEL => {
                if channels.len() < MAX_CHANNELS {
                    let c = parse_channel_body(rec)?;
                    channels.entry(c.id).or_insert(c);
                }
            }
            OP_MESSAGE => {
                if rec.len() < 22 {
                    return Err("truncated Message record inside MCAP chunk".to_string());
                }
                let ch_id = u16::from_le_bytes([rec[0], rec[1]]);
                let log_time = u64::from_le_bytes(rec[6..14].try_into().expect("8 bytes"));
                if let Some((counts, total, min_t, max_t)) = track_counts.as_deref_mut() {
                    *counts.entry(ch_id).or_default() += 1;
                    *total += 1;
                    *min_t = (*min_t).min(log_time);
                    *max_t = (*max_t).max(log_time);
                }
                let keep = if dynamic_select {
                    channels
                        .get(&ch_id)
                        .is_some_and(|ch| channel_pred(ch, schemas.get(&ch.schema_id)))
                } else {
                    selected.contains(&ch_id)
                };
                if keep {
                    if let Some(ch) = channels.get(&ch_id) {
                        let schema = schemas.get(&ch.schema_id);
                        let msg = McapMessageRef {
                            channel_id: ch_id,
                            sequence: u32::from_le_bytes(rec[2..6].try_into().expect("4 bytes")),
                            log_time,
                            publish_time: u64::from_le_bytes(
                                rec[14..22].try_into().expect("8 bytes"),
                            ),
                            data: &rec[22..],
                        };
                        on_message(ch, schema, msg)?;
                        stats.messages_delivered += 1;
                    }
                }
            }
            _ => {}
        }
        pos = end;
    }
    Ok(())
}

/// Scans the Data section sequentially in a single pass, collecting summary metadata AND
/// optionally delivering matching messages (or only top-level unchunked messages when `skip_chunks` is true).
#[allow(clippy::too_many_arguments)]
fn scan_data_section<P, F>(
    opened: &mut OpenedMcap,
    data_limit: u64,
    schemas: &mut BTreeMap<u16, McapSchema>,
    channels: &mut BTreeMap<u16, McapChannel>,
    skip_chunks: bool,
    total_decompressed: &mut u64,
    channel_pred: &P,
    on_message: &mut F,
    stats: &mut McapStreamStats,
) -> Result<(McapStatistics, Vec<String>), String>
where
    P: Fn(&McapChannel, Option<&McapSchema>) -> bool,
    F: FnMut(&McapChannel, Option<&McapSchema>, McapMessageRef<'_>) -> Result<(), String>,
{
    opened.file.seek(SeekFrom::Start(opened.header_end)).map_err(|e| format!("seek error: {e}"))?;
    let empty_set = HashSet::new();
    let mut comp_set = BTreeSet::new();
    let mut chunk_count = 0u32;
    let mut count_state: (BTreeMap<u16, u64>, u64, u64, u64) = (BTreeMap::new(), 0, u64::MAX, 0);

    while opened.file.stream_position().unwrap_or(data_limit) < data_limit {
        let Some((op, len)) = read_record_header(&mut opened.file)? else { break };
        let cur = opened.file.stream_position().unwrap_or(data_limit);
        if cur.checked_add(len).is_none_or(|e| e > data_limit) {
            return Err("MCAP Data record extends past Data section".to_string());
        }
        match op {
            OP_SCHEMA => {
                if schemas.len() >= MAX_SCHEMAS {
                    return Err(format!("MCAP exceeds maximum schema count ({MAX_SCHEMAS})"));
                }
                let body = read_record_body(&mut opened.file, len, MAX_RECORD_BYTES)?;
                let s = parse_schema_body(&body)?;
                schemas.insert(s.id, s);
            }
            OP_CHANNEL => {
                if channels.len() >= MAX_CHANNELS {
                    return Err(format!("MCAP exceeds maximum channel count ({MAX_CHANNELS})"));
                }
                let body = read_record_body(&mut opened.file, len, MAX_RECORD_BYTES)?;
                let c = parse_channel_body(&body)?;
                channels.insert(c.id, c);
            }
            OP_MESSAGE => {
                let body = read_record_body(&mut opened.file, len, MAX_RECORD_BYTES)?;
                if body.len() < 22 {
                    return Err("truncated MCAP Message record".to_string());
                }
                let ch_id = u16::from_le_bytes([body[0], body[1]]);
                let log_time = u64::from_le_bytes(body[6..14].try_into().expect("8 bytes"));
                *count_state.0.entry(ch_id).or_default() += 1;
                count_state.1 += 1;
                count_state.2 = count_state.2.min(log_time);
                count_state.3 = count_state.3.max(log_time);
                if let Some(ch) = channels.get(&ch_id) {
                    let schema = schemas.get(&ch.schema_id);
                    if channel_pred(ch, schema) {
                        let msg = McapMessageRef {
                            channel_id: ch_id,
                            sequence: u32::from_le_bytes(body[2..6].try_into().expect("4 bytes")),
                            log_time,
                            publish_time: u64::from_le_bytes(
                                body[14..22].try_into().expect("8 bytes"),
                            ),
                            data: &body[22..],
                        };
                        on_message(ch, schema, msg)?;
                        stats.messages_delivered += 1;
                    }
                }
            }
            OP_CHUNK => {
                chunk_count = chunk_count.saturating_add(1);
                if skip_chunks {
                    opened
                        .file
                        .seek(SeekFrom::Current(
                            i64::try_from(len)
                                .map_err(|_| "MCAP chunk skip overflow".to_string())?,
                        ))
                        .map_err(|e| format!("failed to skip MCAP chunk: {e}"))?;
                } else {
                    let body = read_record_body(&mut opened.file, len, MAX_COMPRESSED_CHUNK_BYTES)?;
                    let (comp, raw) = decompress_chunk_body(&body, total_decompressed)?;
                    comp_set.insert(if comp.is_empty() { "none".to_string() } else { comp });
                    stats.chunks_read += 1;
                    dispatch_chunk_records(
                        &raw,
                        &empty_set,
                        schemas,
                        channels,
                        true,
                        channel_pred,
                        on_message,
                        stats,
                        Some(&mut count_state),
                    )?;
                }
            }
            OP_DATA_END | OP_FOOTER => break,
            _ => {
                opened
                    .file
                    .seek(SeekFrom::Current(
                        i64::try_from(len).map_err(|_| "MCAP record skip overflow".to_string())?,
                    ))
                    .map_err(|e| format!("failed to skip MCAP record: {e}"))?;
            }
        }
    }

    let statistics = McapStatistics {
        message_count: count_state.1,
        schema_count: u16::try_from(schemas.len()).unwrap_or(u16::MAX),
        channel_count: channels.len() as u32,
        attachment_count: 0,
        metadata_count: 0,
        chunk_count,
        message_start_time: if count_state.1 > 0 { count_state.2 } else { 0 },
        message_end_time: if count_state.1 > 0 { count_state.3 } else { 0 },
        channel_message_counts: count_state.0,
    };

    Ok((statistics, comp_set.into_iter().collect()))
}

/// Reads the MCAP Summary section (or performs a single-pass metadata scan if Summary is absent).
pub fn read_mcap_summary(path: &Path) -> Result<McapSummary, String> {
    let mut opened = open_verified_mcap(path)?;
    if opened.summary_start > 0 {
        return read_summary_section(&mut opened);
    }

    let mut schemas = BTreeMap::new();
    let mut channels = BTreeMap::new();
    let mut total_decompressed = 0u64;
    let mut dummy_stats = McapStreamStats::default();
    let footer_offset = opened.footer_offset;
    let (statistics, compressions) = scan_data_section(
        &mut opened,
        footer_offset,
        &mut schemas,
        &mut channels,
        false,
        &mut total_decompressed,
        &|_, _| false,
        &mut |_, _, _| Ok(()),
        &mut dummy_stats,
    )?;

    Ok(McapSummary {
        profile: opened.profile,
        library: opened.library,
        schemas,
        channels,
        chunk_indexes: Vec::new(),
        compressions,
        statistics: Some(statistics),
        has_summary: false,
        summary_start: 0,
        footer_offset: opened.footer_offset,
    })
}

/// Streams messages matching `channel_pred`, skipping unrelated chunks via `ChunkIndex` when available.
/// Opens the MCAP file exactly once (preventing TOCTOU races and 2x decompression on unindexed files).
pub fn stream_mcap_messages<P, F>(
    path: &Path,
    channel_pred: P,
    on_message: F,
) -> Result<(McapSummary, McapStreamStats), String>
where
    P: Fn(&McapChannel, Option<&McapSchema>) -> bool,
    F: FnMut(&McapChannel, Option<&McapSchema>, McapMessageRef<'_>) -> Result<(), String>,
{
    let mut total_decompressed = 0u64;
    stream_mcap_messages_with_budget(path, &mut total_decompressed, false, channel_pred, on_message)
}

/// Streams messages with a caller-owned cumulative decompression budget (shared across shards).
/// When `indexed_only` is `true`, returns immediately with zero chunk reads if the file has no
/// Summary/ChunkIndex or no channels match `channel_pred` (preventing double-decompression).
pub fn stream_mcap_messages_with_budget<P, F>(
    path: &Path,
    total_decompressed: &mut u64,
    indexed_only: bool,
    channel_pred: P,
    mut on_message: F,
) -> Result<(McapSummary, McapStreamStats), String>
where
    P: Fn(&McapChannel, Option<&McapSchema>) -> bool,
    F: FnMut(&McapChannel, Option<&McapSchema>, McapMessageRef<'_>) -> Result<(), String>,
{
    let mut opened = open_verified_mcap(path)?;
    let mut stats = McapStreamStats::default();

    // Single-pass scan for unindexed MCAPs (`summary_start == 0`).
    if opened.summary_start == 0 {
        if indexed_only {
            let summary = McapSummary {
                profile: opened.profile,
                library: opened.library,
                schemas: BTreeMap::new(),
                channels: BTreeMap::new(),
                chunk_indexes: Vec::new(),
                compressions: Vec::new(),
                statistics: None,
                has_summary: false,
                summary_start: 0,
                footer_offset: opened.footer_offset,
            };
            return Ok((summary, stats));
        }
        let mut schemas = BTreeMap::new();
        let mut channels = BTreeMap::new();
        let footer_offset = opened.footer_offset;
        let (statistics, compressions) = scan_data_section(
            &mut opened,
            footer_offset,
            &mut schemas,
            &mut channels,
            false,
            total_decompressed,
            &channel_pred,
            &mut on_message,
            &mut stats,
        )?;
        let summary = McapSummary {
            profile: opened.profile,
            library: opened.library,
            schemas,
            channels,
            chunk_indexes: Vec::new(),
            compressions,
            statistics: Some(statistics),
            has_summary: false,
            summary_start: 0,
            footer_offset: opened.footer_offset,
        };
        return Ok((summary, stats));
    }

    let summary = read_summary_section(&mut opened)?;
    let mut schemas = summary.schemas.clone();
    let mut channels = summary.channels.clone();
    let data_limit = opened.summary_start;

    let can_use_chunk_index = summary.has_summary
        && !summary.chunk_indexes.is_empty()
        && !summary.channels.is_empty()
        && summary
            .statistics
            .as_ref()
            .is_none_or(|st| (st.chunk_count as usize) <= summary.chunk_indexes.len());

    if indexed_only && !can_use_chunk_index {
        return Ok((summary, stats));
    }

    if can_use_chunk_index {
        let selected: HashSet<u16> = channels
            .values()
            .filter(|ch| channel_pred(ch, schemas.get(&ch.schema_id)))
            .map(|ch| ch.id)
            .collect();
        if indexed_only && selected.is_empty() {
            return Ok((summary, stats));
        }

        // Validate ALL chunk index ranges are within [header_end, data_limit] and strictly non-overlapping!
        let mut by_offset: Vec<&McapChunkIndex> = summary.chunk_indexes.iter().collect();
        by_offset.sort_by_key(|ci| ci.chunk_start_offset);
        let mut prev_end = opened.header_end;
        for ci in &by_offset {
            if ci.chunk_length < 9 {
                return Err(format!(
                    "MCAP ChunkIndex at offset {} has invalid chunk_length {}",
                    ci.chunk_start_offset, ci.chunk_length
                ));
            }
            let Some(end) = ci.chunk_start_offset.checked_add(ci.chunk_length) else {
                return Err(format!(
                    "MCAP ChunkIndex offset {} + len {} overflow",
                    ci.chunk_start_offset, ci.chunk_length
                ));
            };
            if ci.chunk_start_offset < opened.header_end || end > data_limit {
                return Err(format!(
                    "MCAP ChunkIndex offset {} (len {}) is out of Data section bounds [{}..{}]",
                    ci.chunk_start_offset, ci.chunk_length, opened.header_end, data_limit
                ));
            }
            if ci.chunk_start_offset < prev_end {
                return Err(format!(
                    "overlapping or duplicate MCAP ChunkIndex at offset {} (previous chunk ended at {})",
                    ci.chunk_start_offset, prev_end
                ));
            }
            prev_end = end;
        }

        stats.used_chunk_index = true;

        let expected_selected_msgs: Option<u64> = summary.statistics.as_ref().map(|st| {
            selected
                .iter()
                .map(|cid| st.channel_message_counts.get(cid).copied().unwrap_or(0))
                .sum()
        });

        let mut sorted_idx: Vec<&McapChunkIndex> = summary.chunk_indexes.iter().collect();
        sorted_idx.sort_by_key(|ci| (ci.message_start_time, ci.chunk_start_offset));

        for ci in sorted_idx {
            if selected.is_empty()
                || (!ci.message_index_offsets.is_empty()
                    && !ci.message_index_offsets.keys().any(|cid| selected.contains(cid)))
            {
                stats.chunks_skipped += 1;
                continue;
            }
            opened
                .file
                .seek(SeekFrom::Start(ci.chunk_start_offset))
                .map_err(|e| format!("failed to seek to MCAP chunk: {e}"))?;
            let Some((op, len)) = read_record_header(&mut opened.file)? else {
                return Err("unexpected EOF at MCAP ChunkIndex offset".to_string());
            };
            if op != OP_CHUNK {
                return Err(format!(
                    "expected MCAP Chunk record (0x06) at offset {}, got 0x{op:02x}",
                    ci.chunk_start_offset
                ));
            }
            if 9u64.checked_add(len) != Some(ci.chunk_length) {
                return Err(format!(
                    "MCAP Chunk record length ({len} + 9) does not match ChunkIndex.chunk_length ({}) at offset {}",
                    ci.chunk_length, ci.chunk_start_offset
                ));
            }
            let body = read_record_body(&mut opened.file, len, MAX_COMPRESSED_CHUNK_BYTES)?;
            let (_comp, raw) = decompress_chunk_body(&body, total_decompressed)?;
            stats.chunks_read += 1;
            dispatch_chunk_records(
                &raw,
                &selected,
                &mut schemas,
                &mut channels,
                false,
                &channel_pred,
                &mut on_message,
                &mut stats,
                None,
            )?;
        }

        // If Statistics is absent OR fewer messages were delivered from chunks than Statistics reports,
        // scan top-level records while skipping every OP_CHUNK (zero decompression) to pick up any
        // unchunked top-level OP_MESSAGE records (mixed chunked + unchunked MCAP compliance).
        let need_top_level_scan = match expected_selected_msgs {
            Some(expected) => (stats.messages_delivered as u64) < expected,
            None => true,
        };
        if need_top_level_scan && !selected.is_empty() {
            let _ = scan_data_section(
                &mut opened,
                data_limit,
                &mut schemas,
                &mut channels,
                true,
                total_decompressed,
                &channel_pred,
                &mut on_message,
                &mut stats,
            )?;
        }

        return Ok((summary, stats));
    }

    // Sequential fallback (unchunked MCAP or incomplete Summary).
    let _ = scan_data_section(
        &mut opened,
        data_limit,
        &mut schemas,
        &mut channels,
        false,
        total_decompressed,
        &channel_pred,
        &mut on_message,
        &mut stats,
    )?;

    Ok((summary, stats))
}
