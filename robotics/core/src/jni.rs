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
    three_live_robotics_solve, MODELS,
};
use crate::fk::RobotModel;
use crate::native_layer::{guard, ERR_ARGUMENT, ERR_PANIC, OK};
use crate::schema::{parse_glb_header, GLB_MAGIC, MAX_GLTF_JSON_BYTES};
use jni::objects::{JByteArray, JClass, JIntArray, JObject, JObjectArray, JString};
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
