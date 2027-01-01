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

//! Pure-Rust ROS 2 CDR (CDR_LE / CDR_BE) decoders for `sensor_msgs/msg/JointState`
//! and `tf2_msgs/msg/TFMessage`.

const MAX_CDR_STRING_BYTES: usize = 1024 * 1024;
const MAX_CDR_SEQ_LEN: usize = 65_536;

/// Decoded ROS 2 `sensor_msgs/msg/JointState` message.
#[derive(Debug, Clone)]
pub struct DecodedJointStateMsg {
    /// Header timestamp in nanoseconds if non-zero & valid, else `None`.
    pub stamp_ns: Option<i64>,
    pub frame_id: String,
    pub names: Vec<String>,
    pub positions: Vec<f64>,
}

/// Decoded ROS 2 `geometry_msgs/msg/TransformStamped` entry inside `tf2_msgs/msg/TFMessage`.
#[derive(Debug, Clone)]
pub struct DecodedTransformStamped {
    /// Header timestamp in nanoseconds if non-zero & valid, else `None`.
    pub stamp_ns: Option<i64>,
    pub parent_frame: String,
    pub child_frame: String,
    pub translation: [f64; 3],
    pub rotation_xyzw: [f64; 4],
}

/// Returns `true` if `schema_name` identifies ROS 2 `JointState`.
pub fn is_joint_state_schema(schema_name: &str) -> bool {
    matches!(schema_name.trim(), "sensor_msgs/msg/JointState" | "sensor_msgs/JointState")
}

/// Returns `true` if `schema_name` identifies ROS 2 `TFMessage`.
pub fn is_tf_message_schema(schema_name: &str) -> bool {
    matches!(schema_name.trim(), "tf2_msgs/msg/TFMessage" | "tf2_msgs/TFMessage")
}

struct CdrReader<'a> {
    /// Payload slice starting at byte 4 (immediately after the 4-byte encapsulation header).
    payload: &'a [u8],
    pos: usize,
    little_endian: bool,
}

impl<'a> CdrReader<'a> {
    fn new(bytes: &'a [u8]) -> Result<Self, String> {
        if bytes.len() < 4 {
            return Err("CDR message too short (missing 4-byte encapsulation header)".to_string());
        }
        let scheme = u16::from_be_bytes([bytes[0], bytes[1]]);
        let little_endian = match scheme {
            0x0001 => true,  // CDR_LE
            0x0000 => false, // CDR_BE
            0x0002 | 0x0003 => {
                return Err(format!(
                    "unsupported CDR encapsulation scheme 0x{scheme:04x} (PL_CDR parameter-list framing is not supported)"
                ));
            }
            _ => return Err(format!("unsupported CDR encapsulation scheme 0x{scheme:04x}")),
        };
        Ok(Self { payload: &bytes[4..], pos: 0, little_endian })
    }

    #[inline]
    fn align(&mut self, n: usize) -> Result<(), String> {
        debug_assert!(n.is_power_of_two());
        let rem = self.pos & (n - 1);
        if rem != 0 {
            let pad = n - rem;
            self.pos =
                self.pos.checked_add(pad).filter(|&p| p <= self.payload.len()).ok_or_else(
                    || "CDR alignment padding extends past end of message".to_string(),
                )?;
        }
        Ok(())
    }

    #[inline]
    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self
            .pos
            .checked_add(n)
            .filter(|&e| e <= self.payload.len())
            .ok_or_else(|| "unexpected EOF in CDR payload".to_string())?;
        let slice = &self.payload[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn read_u32(&mut self) -> Result<u32, String> {
        self.align(4)?;
        let b = self.take(4)?;
        let arr = [b[0], b[1], b[2], b[3]];
        Ok(if self.little_endian { u32::from_le_bytes(arr) } else { u32::from_be_bytes(arr) })
    }

    fn read_i32(&mut self) -> Result<i32, String> {
        Ok(self.read_u32()? as i32)
    }

    fn read_f64(&mut self) -> Result<f64, String> {
        self.align(8)?;
        let b = self.take(8)?;
        let arr = [b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]];
        Ok(if self.little_endian { f64::from_le_bytes(arr) } else { f64::from_be_bytes(arr) })
    }

    fn read_string(&mut self) -> Result<String, String> {
        let len = self.read_u32()? as usize;
        if len > MAX_CDR_STRING_BYTES {
            return Err(format!(
                "CDR string length ({len}) exceeds limit ({MAX_CDR_STRING_BYTES})"
            ));
        }
        let b = self.take(len)?;
        // ROS 2 CDR strings include a trailing NUL terminator.
        let trimmed = b.strip_suffix(&[0]).unwrap_or(b);
        String::from_utf8(trimmed.to_vec())
            .map_err(|_| "CDR string contains invalid UTF-8".to_string())
    }

    fn read_string_seq(&mut self) -> Result<Vec<String>, String> {
        let count = self.read_u32()? as usize;
        if count > MAX_CDR_SEQ_LEN {
            return Err(format!(
                "CDR string sequence length ({count}) exceeds limit ({MAX_CDR_SEQ_LEN})"
            ));
        }
        let mut out = Vec::with_capacity(count.min(256));
        for _ in 0..count {
            out.push(self.read_string()?);
        }
        Ok(out)
    }

    fn read_f64_seq(&mut self) -> Result<Vec<f64>, String> {
        let count = self.read_u32()? as usize;
        if count > MAX_CDR_SEQ_LEN {
            return Err(format!(
                "CDR float64 sequence length ({count}) exceeds limit ({MAX_CDR_SEQ_LEN})"
            ));
        }
        if count == 0 {
            return Ok(Vec::new());
        }
        self.align(8)?;
        let byte_len = count.checked_mul(8).ok_or_else(|| "CDR sequence overflow".to_string())?;
        let slice = self.take(byte_len)?;
        let mut out = Vec::with_capacity(count);
        for &c in slice.as_chunks::<8>().0 {
            out.push(if self.little_endian {
                f64::from_le_bytes(c)
            } else {
                f64::from_be_bytes(c)
            });
        }
        Ok(out)
    }

    fn read_ros_header(&mut self) -> Result<(Option<i64>, String), String> {
        let sec = self.read_i32()?;
        let nanosec = self.read_u32()?;
        let frame_id = self.read_string()?;
        let stamp_ns = if (sec == 0 && nanosec == 0) || nanosec >= 1_000_000_000 {
            None
        } else {
            (sec as i64).checked_mul(1_000_000_000).and_then(|s| s.checked_add(nanosec as i64))
        };
        Ok((stamp_ns, frame_id))
    }
}

/// Decodes a ROS 2 CDR `sensor_msgs/msg/JointState` payload.
pub fn decode_joint_state_cdr(bytes: &[u8]) -> Result<DecodedJointStateMsg, String> {
    let mut r = CdrReader::new(bytes)?;
    let (stamp_ns, frame_id) = r.read_ros_header()?;
    let names = r.read_string_seq()?;
    let positions = r.read_f64_seq()?;
    Ok(DecodedJointStateMsg { stamp_ns, frame_id, names, positions })
}

/// Decodes a ROS 2 CDR `tf2_msgs/msg/TFMessage` payload.
pub fn decode_tf_message_cdr(bytes: &[u8]) -> Result<Vec<DecodedTransformStamped>, String> {
    let mut r = CdrReader::new(bytes)?;
    let count = r.read_u32()? as usize;
    if count > MAX_CDR_SEQ_LEN {
        return Err(format!(
            "CDR TFMessage transform count ({count}) exceeds limit ({MAX_CDR_SEQ_LEN})"
        ));
    }
    let mut out = Vec::with_capacity(count.min(256));
    for _ in 0..count {
        let (stamp_ns, parent_frame) = r.read_ros_header()?;
        let child_frame = r.read_string()?;
        let tx = r.read_f64()?;
        let ty = r.read_f64()?;
        let tz = r.read_f64()?;
        let qx = r.read_f64()?;
        let qy = r.read_f64()?;
        let qz = r.read_f64()?;
        let qw = r.read_f64()?;
        out.push(DecodedTransformStamped {
            stamp_ns,
            parent_frame,
            child_frame,
            translation: [tx, ty, tz],
            rotation_xyzw: [qx, qy, qz, qw],
        });
    }
    Ok(out)
}
