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

//! Plain-JNI bridge for `com.google.threelive.robotics.ThreeLiveRoboticsNative`.
//!
//! Uses standard JNI (no `@CriticalNative` / `@FastNative`), so Android 8+ and desktop JVM tests
//! discover every symbol automatically without `RegisterNatives`.

use crate::api::{
    three_live_robotics_abi_version, three_live_robotics_destroy, three_live_robotics_layout,
    three_live_robotics_recording_destroy, three_live_robotics_recording_sample,
    three_live_robotics_solve, MODELS, RECORDINGS,
};
use crate::fk::RobotModel;
use crate::native_layer::{guard, ERR_ARGUMENT, ERR_PANIC, OK};
use crate::recording::{BoundRecording, RobotRecording, MAX_RECORDING_BYTES};
use crate::schema::{
    parse_embedded_recording_slice_spec, parse_glb_header, GLB_CHUNK_BIN, GLB_MAGIC,
    MAX_GLTF_JSON_BYTES,
};
use jni::objects::{JByteArray, JClass, JIntArray, JLongArray, JObject, JObjectArray, JString};
use jni::sys::{jbyte, jint, jlong, jstring};
use jni::JNIEnv;

/// Returns `THREE_LIVE_ROBOTICS_ABI_VERSION`.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeAbiVersion(
    _env: JNIEnv,
    _class: JClass,
) -> jint {
    three_live_robotics_abi_version() as jint
}

/// Parses binary GLB or UTF-8 glTF JSON bytes and returns a positive handle (`> 0`),
/// or a negative error code after writing the diagnostic message into `err_out[0]` when non-null.
///
/// For binary GLB inputs, only the 20-byte header and JSON chunk are copied out of the JVM array,
/// avoiding duplicating large binary mesh/texture payloads in mobile RAM.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeCreate(
    mut env: JNIEnv,
    _class: JClass,
    data: JByteArray,
    err_out: JObjectArray,
) -> jlong {
    let mut handle_out: jlong = ERR_PANIC as jlong;
    let status = guard(|| {
        if data.is_null() {
            set_err_out(&mut env, &err_out, "null input byte array");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let Ok(raw_len) = env.get_array_length(&data) else {
            let _ = env.exception_clear();
            set_err_out(&mut env, &err_out, "failed to read input byte array length");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        };
        if raw_len <= 0 {
            set_err_out(&mut env, &err_out, "empty input byte array");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let len = raw_len as usize;

        // Peek first 4 bytes to check whether this is a binary GLB without copying the whole file.
        let mut magic = [0 as jbyte; 4];
        if len >= 4 {
            if env.get_byte_array_region(&data, 0, &mut magic).is_err() {
                let _ = env.exception_clear();
                set_err_out(&mut env, &err_out, "failed to read input header");
                handle_out = ERR_ARGUMENT as jlong;
                return ERR_ARGUMENT;
            }
            let magic_u8 = [magic[0] as u8, magic[1] as u8, magic[2] as u8, magic[3] as u8];
            if &magic_u8 == GLB_MAGIC {
                if len < 20 {
                    set_err_out(&mut env, &err_out, "GLB is too short (minimum 20 bytes)");
                    handle_out = ERR_ARGUMENT as jlong;
                    return ERR_ARGUMENT;
                }
                let mut hdr_i8 = [0 as jbyte; 20];
                if env.get_byte_array_region(&data, 0, &mut hdr_i8).is_err() {
                    let _ = env.exception_clear();
                    set_err_out(&mut env, &err_out, "failed to read GLB header");
                    handle_out = ERR_ARGUMENT as jlong;
                    return ERR_ARGUMENT;
                }
                let mut hdr = [0u8; 20];
                for (d, s) in hdr.iter_mut().zip(hdr_i8.iter()) {
                    *d = *s as u8;
                }
                let (_, chunk_len) = match parse_glb_header(&hdr, len) {
                    Ok(v) => v,
                    Err(e) => {
                        set_err_out(&mut env, &err_out, &e.message);
                        handle_out = ERR_ARGUMENT as jlong;
                        return ERR_ARGUMENT;
                    }
                };
                let mut json_i8 = vec![0 as jbyte; chunk_len];
                if env.get_byte_array_region(&data, 20, &mut json_i8).is_err() {
                    let _ = env.exception_clear();
                    set_err_out(&mut env, &err_out, "failed to read GLB JSON chunk");
                    handle_out = ERR_ARGUMENT as jlong;
                    return ERR_ARGUMENT;
                }
                let json_u8: Vec<u8> = json_i8.into_iter().map(|b| b as u8).collect();
                let json_str = match std::str::from_utf8(&json_u8) {
                    Ok(s) => s,
                    Err(e) => {
                        set_err_out(
                            &mut env,
                            &err_out,
                            &format!("GLB JSON chunk is not valid UTF-8: {e}"),
                        );
                        handle_out = ERR_ARGUMENT as jlong;
                        return ERR_ARGUMENT;
                    }
                };
                return match RobotModel::from_gltf_json(json_str) {
                    Ok(model) => {
                        handle_out = MODELS.insert(model);
                        OK
                    }
                    Err(e) => {
                        set_err_out(&mut env, &err_out, &e.message);
                        handle_out = ERR_ARGUMENT as jlong;
                        ERR_ARGUMENT
                    }
                };
            }
        }

        // Plain UTF-8 glTF JSON path: enforce size limit before copying out of the JVM.
        if len > MAX_GLTF_JSON_BYTES {
            set_err_out(
                &mut env,
                &err_out,
                &format!("glTF JSON ({len} bytes) exceeds limit ({MAX_GLTF_JSON_BYTES} bytes)"),
            );
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let bytes = match env.convert_byte_array(&data) {
            Ok(b) => b,
            Err(_) => {
                let _ = env.exception_clear();
                set_err_out(&mut env, &err_out, "failed to read input byte array");
                handle_out = ERR_ARGUMENT as jlong;
                return ERR_ARGUMENT;
            }
        };
        match RobotModel::from_bytes(&bytes) {
            Ok(model) => {
                handle_out = MODELS.insert(model);
                OK
            }
            Err(e) => {
                set_err_out(&mut env, &err_out, &e.message);
                handle_out = ERR_ARGUMENT as jlong;
                ERR_ARGUMENT
            }
        }
    });
    if status == ERR_PANIC {
        let _ = guard(|| {
            let _ = env.exception_clear();
            set_err_out(&mut env, &err_out, "internal panic during robot creation");
            OK
        });
        return ERR_PANIC as jlong;
    }
    handle_out
}

/// Disposes a handle.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeDestroy(
    _env: JNIEnv,
    _class: JClass,
    handle: jlong,
) -> jint {
    three_live_robotics_destroy(handle)
}

/// Fills an 8-element `IntArray` with the buffer layout and returns total required doubles,
/// or a negative error code.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeLayout(
    env: JNIEnv,
    _class: JClass,
    handle: jlong,
    out_layout: JIntArray,
) -> jint {
    guard(|| {
        if out_layout.is_null() {
            return ERR_ARGUMENT;
        }
        let Ok(len) = env.get_array_length(&out_layout) else {
            let _ = env.exception_clear();
            return ERR_ARGUMENT;
        };
        if len < 8 {
            return ERR_ARGUMENT;
        }
        let mut arr = [0i32; 8];
        // SAFETY: `arr` is an 8-element local i32 array.
        let total = unsafe { three_live_robotics_layout(handle, arr.as_mut_ptr(), arr.len()) };
        if total < 0 {
            return total;
        }
        if env.set_int_array_region(&out_layout, 0, &arr).is_err() {
            let _ = env.exception_clear();
            return ERR_ARGUMENT;
        }
        total
    })
}

/// Returns the normalized metadata JSON string, or `null` if the handle is invalid, busy, or fails.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeMetadataJson(
    env: JNIEnv,
    _class: JClass,
    handle: jlong,
) -> jstring {
    let mut result: jstring = std::ptr::null_mut();
    let _ = guard(|| {
        let mut out_json: Option<String> = None;
        let status = MODELS.with(handle, |model| {
            out_json = Some(model.metadata_json().to_string());
            OK
        });
        if status != OK {
            return status;
        }
        let Some(json) = out_json else {
            return ERR_ARGUMENT;
        };
        match env.new_string(json) {
            Ok(s) => {
                result = s.into_raw();
                OK
            }
            Err(_) => {
                let _ = env.exception_clear();
                ERR_ARGUMENT
            }
        }
    });
    result
}

/// Solves forward kinematics in-place on a host-owned direct `ByteBuffer` holding at least
/// `double_count` native-order doubles.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeSolve(
    env: JNIEnv,
    _class: JClass,
    handle: jlong,
    buffer: JObject,
    double_count: jint,
) -> jint {
    guard(|| {
        if double_count < 0 {
            return ERR_ARGUMENT;
        }
        // Short-circuit 0-double models (e.g., non-robot GLBs) before requiring a non-null direct
        // buffer address, which Android ART may return as NULL for `ByteBuffer.allocateDirect(0)`.
        let mut is_empty_model = false;
        let probe = MODELS.with(handle, |model| {
            is_empty_model = model.layout().total_doubles == 0;
            OK
        });
        if probe != OK {
            return probe;
        }
        if is_empty_model {
            return OK;
        }
        if buffer.is_null() {
            return ERR_ARGUMENT;
        }
        let Some(needed_bytes) = (double_count as u64).checked_mul(size_of::<f64>() as u64) else {
            return ERR_ARGUMENT;
        };
        let raw_env = env.get_raw();
        let raw_buf = buffer.as_raw();
        // SAFETY: `raw_env` is valid and `raw_buf` is a non-null Java object.
        let (addr, cap) = unsafe {
            let fns = **raw_env;
            let addr = (fns.GetDirectBufferAddress.unwrap_unchecked())(raw_env, raw_buf);
            let cap = (fns.GetDirectBufferCapacity.unwrap_unchecked())(raw_env, raw_buf);
            (addr, cap)
        };
        let Ok(cap_u64) = u64::try_from(cap) else {
            return ERR_ARGUMENT;
        };
        if addr.is_null() || cap_u64 < needed_bytes {
            return ERR_ARGUMENT;
        }
        // SAFETY: verified direct buffer non-null and capacity >= `double_count * 8`;
        // alignment and bounds are additionally checked inside `three_live_robotics_solve`.
        unsafe { three_live_robotics_solve(handle, addr.cast::<f64>(), double_count as usize) }
    })
}

/// Parses a `.tlrec` v1 binary recording and binds it to `model_handle`, returning a positive
/// recording handle (`> 0`) or a negative error code with diagnostic in `err_out[0]`.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeRecordingCreate(
    mut env: JNIEnv,
    _class: JClass,
    model_handle: jlong,
    data: JByteArray,
    err_out: JObjectArray,
) -> jlong {
    let mut handle_out: jlong = ERR_PANIC as jlong;
    let status = guard(|| {
        if data.is_null() {
            set_err_out(&mut env, &err_out, "null recording byte array");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let Ok(raw_len) = env.get_array_length(&data) else {
            let _ = env.exception_clear();
            set_err_out(&mut env, &err_out, "failed to read recording byte array length");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        };
        if raw_len <= 0 || (raw_len as usize) > MAX_RECORDING_BYTES {
            set_err_out(
                &mut env,
                &err_out,
                &format!("recording byte array length ({raw_len}) out of allowed range"),
            );
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let bytes = match env.convert_byte_array(&data) {
            Ok(b) => b,
            Err(_) => {
                let _ = env.exception_clear();
                set_err_out(&mut env, &err_out, "failed to copy recording byte array");
                handle_out = ERR_ARGUMENT as jlong;
                return ERR_ARGUMENT;
            }
        };
        let recording = match RobotRecording::from_bytes(&bytes) {
            Ok(r) => r,
            Err(e) => {
                set_err_out(&mut env, &err_out, &e.message);
                handle_out = ERR_ARGUMENT as jlong;
                return ERR_ARGUMENT;
            }
        };
        let mut bound_res: Option<Result<BoundRecording, String>> = None;
        let m_status = MODELS.with(model_handle, |model| {
            bound_res =
                Some(BoundRecording::bind(recording, model, model_handle).map_err(|e| e.message));
            OK
        });
        if m_status != OK {
            set_err_out(&mut env, &err_out, "invalid or busy robot model handle");
            handle_out = m_status as jlong;
            return m_status;
        }
        match bound_res {
            Some(Ok(bound)) => {
                handle_out = RECORDINGS.insert(bound);
                OK
            }
            Some(Err(msg)) => {
                set_err_out(&mut env, &err_out, &msg);
                handle_out = ERR_ARGUMENT as jlong;
                ERR_ARGUMENT
            }
            None => {
                handle_out = ERR_ARGUMENT as jlong;
                ERR_ARGUMENT
            }
        }
    });
    if status == ERR_PANIC {
        let _ = guard(|| {
            let _ = env.exception_clear();
            set_err_out(&mut env, &err_out, "internal panic during recording creation");
            OK
        });
        return ERR_PANIC as jlong;
    }
    handle_out
}

/// Extracts an optional embedded `.tlrec` recording from a binary GLB byte array and binds it to
/// `model_handle`. Returns `> 0` handle, `0` if GLB has no embedded recording, or `< 0` on error.
///
/// Only the 20-byte GLB header, JSON chunk (`<= MAX_GLTF_JSON_BYTES`), 8-byte BIN chunk header,
/// and the embedded `.tlrec` byte slice (`<= MAX_RECORDING_BYTES`) are copied out of the JVM
/// array, avoiding duplicating multi-hundred-MB mesh/texture payloads in mobile RAM.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeRecordingCreateFromGlb(
    mut env: JNIEnv,
    _class: JClass,
    model_handle: jlong,
    glb_data: JByteArray,
    err_out: JObjectArray,
) -> jlong {
    let mut handle_out: jlong = ERR_PANIC as jlong;
    let status = guard(|| {
        // Validate `model_handle` upfront so invalid/destroyed handles return ERR_HANDLE even
        // when the GLB carries no embedded recording.
        let m_probe = MODELS.with(model_handle, |_| OK);
        if m_probe != OK {
            set_err_out(&mut env, &err_out, "invalid or busy robot model handle");
            handle_out = m_probe as jlong;
            return m_probe;
        }
        if glb_data.is_null() {
            set_err_out(&mut env, &err_out, "null GLB byte array");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let Ok(raw_len) = env.get_array_length(&glb_data) else {
            let _ = env.exception_clear();
            set_err_out(&mut env, &err_out, "failed to read GLB byte array length");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        };
        if raw_len < 20 {
            set_err_out(&mut env, &err_out, "GLB is too short (minimum 20 bytes)");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let len = raw_len as usize;

        // 1. Peek 20-byte GLB header.
        let mut hdr_i8 = [0 as jbyte; 20];
        if env.get_byte_array_region(&glb_data, 0, &mut hdr_i8).is_err() {
            let _ = env.exception_clear();
            set_err_out(&mut env, &err_out, "failed to read GLB header");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let mut hdr = [0u8; 20];
        for (d, &s) in hdr.iter_mut().zip(hdr_i8.iter()) {
            *d = s as u8;
        }
        let (total_len, json_len) = match parse_glb_header(&hdr, len) {
            Ok(v) => v,
            Err(e) => {
                set_err_out(&mut env, &err_out, &e.message);
                handle_out = ERR_ARGUMENT as jlong;
                return ERR_ARGUMENT;
            }
        };

        // 2. Copy only the JSON chunk (`<= MAX_GLTF_JSON_BYTES`) to check for an embedded recording.
        let mut json_i8 = vec![0 as jbyte; json_len];
        if env.get_byte_array_region(&glb_data, 20, &mut json_i8).is_err() {
            let _ = env.exception_clear();
            set_err_out(&mut env, &err_out, "failed to read GLB JSON chunk");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let json_u8: Vec<u8> = json_i8.into_iter().map(|b| b as u8).collect();
        let json_str = match std::str::from_utf8(&json_u8) {
            Ok(s) => s,
            Err(e) => {
                set_err_out(&mut env, &err_out, &format!("GLB JSON chunk is not valid UTF-8: {e}"));
                handle_out = ERR_ARGUMENT as jlong;
                return ERR_ARGUMENT;
            }
        };

        let slice_spec = match parse_embedded_recording_slice_spec(json_str) {
            Ok(opt) => opt,
            Err(e) => {
                set_err_out(&mut env, &err_out, &e.message);
                handle_out = ERR_ARGUMENT as jlong;
                return ERR_ARGUMENT;
            }
        };
        let Some((bv_offset, rec_len)) = slice_spec else {
            handle_out = 0;
            return OK;
        };
        if rec_len > MAX_RECORDING_BYTES {
            set_err_out(
                &mut env,
                &err_out,
                &format!(
                    "embedded recording ({rec_len} bytes) exceeds limit ({MAX_RECORDING_BYTES} bytes)"
                ),
            );
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }

        // 3. Peek the 8-byte BIN chunk header right after the JSON chunk.
        let bin_hdr_pos = 20 + json_len;
        let Some(bin_data_pos) = bin_hdr_pos.checked_add(8) else {
            set_err_out(&mut env, &err_out, "GLB BIN chunk offset overflow");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        };
        if bin_data_pos > total_len {
            set_err_out(
                &mut env,
                &err_out,
                "GLB declares an embedded recording bufferView but has no BIN chunk",
            );
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let mut bin_hdr_i8 = [0 as jbyte; 8];
        let Ok(bin_hdr_pos_i32) = i32::try_from(bin_hdr_pos) else {
            set_err_out(&mut env, &err_out, "GLB BIN chunk offset exceeds JVM array index");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        };
        if env.get_byte_array_region(&glb_data, bin_hdr_pos_i32, &mut bin_hdr_i8).is_err() {
            let _ = env.exception_clear();
            set_err_out(&mut env, &err_out, "failed to read GLB BIN chunk header");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let bh = [
            bin_hdr_i8[0] as u8,
            bin_hdr_i8[1] as u8,
            bin_hdr_i8[2] as u8,
            bin_hdr_i8[3] as u8,
            bin_hdr_i8[4] as u8,
            bin_hdr_i8[5] as u8,
            bin_hdr_i8[6] as u8,
            bin_hdr_i8[7] as u8,
        ];
        let bin_len = u32::from_le_bytes([bh[0], bh[1], bh[2], bh[3]]) as usize;
        let bin_type = u32::from_le_bytes([bh[4], bh[5], bh[6], bh[7]]);
        if bin_type != GLB_CHUNK_BIN || !bin_len.is_multiple_of(4) {
            set_err_out(&mut env, &err_out, "GLB chunk 1 is not a valid 4-byte-aligned BIN chunk");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let Some(bin_end) = bin_data_pos.checked_add(bin_len) else {
            set_err_out(&mut env, &err_out, "GLB BIN chunk length overflow");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        };
        if bin_end > total_len {
            set_err_out(&mut env, &err_out, "GLB BIN chunk extends past declared GLB length");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let Some(slice_end) = bv_offset.checked_add(rec_len) else {
            set_err_out(&mut env, &err_out, "embedded recording offset + length overflow");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        };
        if slice_end > bin_len {
            set_err_out(
                &mut env,
                &err_out,
                &format!(
                    "embedded recording slice [{bv_offset}..{slice_end}] exceeds GLB BIN chunk ({bin_len} bytes)"
                ),
            );
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }

        // 4. Copy ONLY the embedded `.tlrec` slice from the JVM array.
        let Some(rec_start_pos) = bin_data_pos.checked_add(bv_offset) else {
            set_err_out(&mut env, &err_out, "embedded recording start offset overflow");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        };
        let Ok(rec_start_i32) = i32::try_from(rec_start_pos) else {
            set_err_out(&mut env, &err_out, "embedded recording offset exceeds JVM array index");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        };
        let mut rec_i8 = vec![0 as jbyte; rec_len];
        if rec_len > 0 && env.get_byte_array_region(&glb_data, rec_start_i32, &mut rec_i8).is_err()
        {
            let _ = env.exception_clear();
            set_err_out(&mut env, &err_out, "failed to copy embedded recording slice");
            handle_out = ERR_ARGUMENT as jlong;
            return ERR_ARGUMENT;
        }
        let rec_u8: Vec<u8> = rec_i8.into_iter().map(|b| b as u8).collect();
        let recording = match RobotRecording::from_bytes(&rec_u8) {
            Ok(r) => r,
            Err(e) => {
                set_err_out(&mut env, &err_out, &e.message);
                handle_out = ERR_ARGUMENT as jlong;
                return ERR_ARGUMENT;
            }
        };
        let mut bound_res: Option<Result<BoundRecording, String>> = None;
        let m_status = MODELS.with(model_handle, |model| {
            bound_res =
                Some(BoundRecording::bind(recording, model, model_handle).map_err(|e| e.message));
            OK
        });
        if m_status != OK {
            set_err_out(&mut env, &err_out, "invalid or busy robot model handle");
            handle_out = m_status as jlong;
            return m_status;
        }
        match bound_res {
            Some(Ok(bound)) => {
                handle_out = RECORDINGS.insert(bound);
                OK
            }
            Some(Err(msg)) => {
                set_err_out(&mut env, &err_out, &msg);
                handle_out = ERR_ARGUMENT as jlong;
                ERR_ARGUMENT
            }
            None => {
                handle_out = ERR_ARGUMENT as jlong;
                ERR_ARGUMENT
            }
        }
    });
    if status == ERR_PANIC {
        let _ = guard(|| {
            let _ = env.exception_clear();
            set_err_out(&mut env, &err_out, "internal panic extracting embedded recording");
            OK
        });
        return ERR_PANIC as jlong;
    }
    handle_out
}

/// Disposes a recording handle.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeRecordingDestroy(
    _env: JNIEnv,
    _class: JClass,
    rec_handle: jlong,
) -> jint {
    three_live_robotics_recording_destroy(rec_handle)
}

/// Returns the bound recording metadata JSON string, or `null` on failure.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeRecordingMetadataJson(
    env: JNIEnv,
    _class: JClass,
    rec_handle: jlong,
) -> jstring {
    let mut result: jstring = std::ptr::null_mut();
    let _ = guard(|| {
        let mut out_json: Option<String> = None;
        let status = RECORDINGS.with(rec_handle, |rec| {
            out_json = Some(rec.metadata_json().to_string());
            OK
        });
        if status != OK {
            return status;
        }
        let Some(json) = out_json else {
            return ERR_ARGUMENT;
        };
        match env.new_string(json) {
            Ok(s) => {
                result = s.into_raw();
                OK
            }
            Err(_) => {
                let _ = env.exception_clear();
                ERR_ARGUMENT
            }
        }
    });
    result
}

/// Evaluates `rec_handle` deterministically at `t_ns` into a host-owned direct `ByteBuffer`
/// (`double_count >= layout.total_doubles + robot_count * 7`), `out_track_status` (`ByteArray`),
/// and `out_gap_info` (`LongArray` of length >= 3).
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_robotics_ThreeLiveRoboticsNative_nativeRecordingSample(
    env: JNIEnv,
    _class: JClass,
    model_handle: jlong,
    rec_handle: jlong,
    t_ns: jlong,
    buffer: JObject,
    double_count: jint,
    out_track_status: JByteArray,
    out_gap_info: JLongArray,
) -> jint {
    guard(|| {
        if t_ns < 0 || double_count < 0 || out_gap_info.is_null() {
            return ERR_ARGUMENT;
        }
        let Ok(gap_len) = env.get_array_length(&out_gap_info) else {
            let _ = env.exception_clear();
            return ERR_ARGUMENT;
        };
        if gap_len < 3 {
            return ERR_ARGUMENT;
        }

        let mut needed_doubles = 0usize;
        let mut needed_status = 0usize;
        let probe = MODELS.with(model_handle, |model| {
            RECORDINGS.with(rec_handle, |rec| {
                if !rec.matches_model(model_handle, model) {
                    return ERR_ARGUMENT;
                }
                needed_doubles = rec.recording_buffer_doubles(model);
                needed_status = model.metadata().joints.len()
                    + model.metadata().robots.len()
                    + rec.bound_object_count();
                OK
            })
        });
        if probe != OK {
            return probe;
        }

        let mut addr: *mut std::ffi::c_void = std::ptr::null_mut();
        if needed_doubles > 0 {
            if buffer.is_null() || (double_count as usize) < needed_doubles {
                return ERR_ARGUMENT;
            }
            let Some(needed_bytes) = (double_count as u64).checked_mul(size_of::<f64>() as u64)
            else {
                return ERR_ARGUMENT;
            };
            let raw_env = env.get_raw();
            let raw_buf = buffer.as_raw();
            // SAFETY: `raw_env` is valid and `raw_buf` is a non-null Java object.
            let (buf_addr, cap) = unsafe {
                let fns = **raw_env;
                let a = (fns.GetDirectBufferAddress.unwrap_unchecked())(raw_env, raw_buf);
                let c = (fns.GetDirectBufferCapacity.unwrap_unchecked())(raw_env, raw_buf);
                (a, c)
            };
            let Ok(cap_u64) = u64::try_from(cap) else {
                return ERR_ARGUMENT;
            };
            if buf_addr.is_null() || cap_u64 < needed_bytes {
                return ERR_ARGUMENT;
            }
            addr = buf_addr;
        }

        if needed_status > 0 {
            if out_track_status.is_null() {
                return ERR_ARGUMENT;
            }
            let Ok(s_len) = env.get_array_length(&out_track_status) else {
                let _ = env.exception_clear();
                return ERR_ARGUMENT;
            };
            if s_len < 0 || (s_len as usize) < needed_status {
                return ERR_ARGUMENT;
            }
        }

        // Stack fast path avoids per-frame heap allocations for typical robots (<= 128 tracks).
        let mut stack_status = [0u8; 128];
        let mut heap_status: Vec<u8> = Vec::new();
        let status_slice: &mut [u8] = if needed_status <= stack_status.len() {
            &mut stack_status[..needed_status]
        } else {
            heap_status.resize(needed_status, 0);
            &mut heap_status[..]
        };

        let mut gap_u64 = [0u64; 3];
        // SAFETY: validated non-null/bounds for `addr` (when needed_doubles > 0), `status_slice`, and `gap_u64`.
        let rc = unsafe {
            three_live_robotics_recording_sample(
                model_handle,
                rec_handle,
                t_ns as u64,
                addr.cast::<f64>(),
                double_count as usize,
                status_slice.as_mut_ptr(),
                status_slice.len(),
                gap_u64.as_mut_ptr(),
                gap_u64.len(),
            )
        };
        if rc != OK {
            return rc;
        }

        if needed_status > 0 {
            // SAFETY: `u8` and `jbyte` (`i8`) have identical size (1) and alignment (1); all values
            // written are 0..=3 so bit reinterpretation is exact and allocation-free.
            let status_i8: &[jbyte] = unsafe {
                std::slice::from_raw_parts(status_slice.as_ptr().cast::<jbyte>(), needed_status)
            };
            if env.set_byte_array_region(&out_track_status, 0, status_i8).is_err() {
                let _ = env.exception_clear();
                return ERR_ARGUMENT;
            }
        }
        // Map `NO_GAP_SENTINEL_NS` (`u64::MAX`) cleanly to `-1L` in Java `long` (bit-identical in two's complement).
        let gap_i64: [jlong; 3] = [gap_u64[0] as jlong, gap_u64[1] as jlong, gap_u64[2] as jlong];
        if env.set_long_array_region(&out_gap_info, 0, &gap_i64).is_err() {
            let _ = env.exception_clear();
            return ERR_ARGUMENT;
        }
        OK
    })
}

fn set_err_out(env: &mut JNIEnv, err_out: &JObjectArray, msg: &str) {
    if err_out.is_null() {
        return;
    }
    let Ok(len) = env.get_array_length(err_out) else {
        let _ = env.exception_clear();
        return;
    };
    if len < 1 {
        return;
    }
    if let Ok(jstr) = env.new_string(msg) {
        let obj: JString = jstr;
        if env.set_object_array_element(err_out, 0, obj).is_err() {
            let _ = env.exception_clear();
        }
    } else {
        let _ = env.exception_clear();
    }
}
