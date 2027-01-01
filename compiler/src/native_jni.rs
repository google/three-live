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

//! JNI functions for `ThreeLiveNativeLayer`, `ThreeLiveNativeMeshopt`, and
//! `ThreeLiveNativeSim` in `:mobile:android-kernels`.
//!
//! Three kinds of call are used:
//!
//! - `@CriticalNative` for tiny calls that only take numbers. Android passes these no `JNIEnv` and
//!   no class, and expects them to return quickly without waiting. They return `long` because
//!   Android reads the whole register, and the upper half of a shorter result is undefined.
//! - `@FastNative` for short calls that need a Java object.
//! - Plain JNI for everything else.
//!
//! Desktop Java ignores both annotations and always passes `JNIEnv` and the class, so [`critical`]
//! builds the right form for each platform. Android 8 to 11 can only find the annotated functions
//! when they are registered by hand, which [`JNI_OnLoad`] does.

use crate::sim_core::ffi as sim;
use crate::{native_layer, native_probe};
use jni::sys::{
    jbyteArray, jclass, jdouble, jfloat, jint, jlong, jobject, jstring, JNIEnv, JNINativeMethod,
    JavaVM, JNI_OK, JNI_VERSION_1_6,
};
use std::ffi::{c_void, CStr};
use std::sync::atomic::{AtomicBool, Ordering};

/// Matches `ThreeLiveNativeLayer.LAYER_VERSION` in Kotlin. Increase both when adding or changing a
/// function in this file.
const LAYER_VERSION: jint = 2;

/// Whether every function was registered for the classes that the app includes.
static REGISTERED: AtomicBool = AtomicBool::new(false);

/// Defines a function for a Kotlin `@CriticalNative` declaration.
macro_rules! critical {
    ($(#[$meta:meta])* fn $name:ident($($arg:ident: $ty:ty),*) -> $ret:ty $body:block) => {
        $(#[$meta])*
        #[cfg(target_os = "android")]
        #[no_mangle]
        pub extern "C" fn $name($($arg: $ty),*) -> $ret $body

        $(#[$meta])*
        #[cfg(not(target_os = "android"))]
        #[no_mangle]
        pub extern "system" fn $name(_env: *mut JNIEnv, _class: jclass, $($arg: $ty),*) -> $ret $body
    };
}

/// The version of this layer, or 0 if Java refused to register its functions.
///
/// Plain JNI, because it is the first call made. Calling an annotated function that an older library
/// doesn't have may crash on Android 8 to 11 instead of throwing an error.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_ThreeLiveNativeLayer_nativeLayerVersion(
    _env: *mut JNIEnv,
    _class: jclass,
) -> jint {
    if REGISTERED.load(Ordering::Acquire) {
        LAYER_VERSION
    } else {
        0
    }
}

critical! {
    /// `@CriticalNative`: arithmetic only.
    fn Java_com_google_threelive_ThreeLiveNativeLayer_nativeProbe(
        a: jlong, b: jint, c: jfloat
    ) -> jlong {
        native_probe::three_live_kernel_native_probe(a, b, c)
    }
}

/// `@FastNative`: creates one short string.
///
/// # Safety
/// Called by the Java runtime, which passes a valid `env`.
#[no_mangle]
pub unsafe extern "system" fn Java_com_google_threelive_ThreeLiveNativeLayer_nativeVersion(
    env: *mut JNIEnv,
    _class: jclass,
) -> jstring {
    const VERSION: &CStr =
        match CStr::from_bytes_with_nul(concat!(env!("CARGO_PKG_VERSION"), "\0").as_bytes()) {
            Ok(v) => v,
            Err(_) => panic!("version contains a zero byte"),
        };
    // SAFETY: `env` is valid and the string ends in a zero byte.
    unsafe { ((**env).NewStringUTF.unwrap_unchecked())(env, VERSION.as_ptr()) }
}

/// Plain JNI: the time it takes depends on the size of the buffer.
///
/// # Safety
/// Called by the Java runtime, which passes a valid `env` and `buffer`.
#[no_mangle]
pub unsafe extern "system" fn Java_com_google_threelive_ThreeLiveNativeLayer_nativeDoubleAll(
    env: *mut JNIEnv,
    _class: jclass,
    buffer: jobject,
    count: jint,
) -> jint {
    // SAFETY: passed on from the caller.
    let Some(data) = (unsafe { direct_doubles(env, buffer, count) }) else {
        return native_layer::ERR_ARGUMENT;
    };
    // SAFETY: `data` was just checked to hold `count` doubles.
    unsafe { native_probe::three_live_kernel_native_double_all(data, count as usize) }
}

/// Address of a direct `ByteBuffer` holding at least `count` doubles. JNI can't tell whether the
/// buffer is read-only or in which byte order Java uses it, so Kotlin checks both.
///
/// # Safety
/// `env` must be valid and `buffer` must be null or a `java.nio.ByteBuffer`.
pub(crate) unsafe fn direct_doubles(
    env: *mut JNIEnv,
    buffer: jobject,
    count: jint,
) -> Option<*mut f64> {
    if buffer.is_null() || count < 0 {
        return None;
    }
    // SAFETY: `env` is valid and `buffer` is not null.
    let (address, bytes) = unsafe {
        (
            ((**env).GetDirectBufferAddress.unwrap_unchecked())(env, buffer),
            ((**env).GetDirectBufferCapacity.unwrap_unchecked())(env, buffer),
        )
    };
    let enough = bytes >= count as jlong * size_of::<f64>() as jlong;
    (!address.is_null() && enough).then_some(address.cast())
}

critical! {
    /// `@CriticalNative`: returns a constant.
    fn Java_com_google_threelive_ThreeLiveNativeSim_nativeLayoutVersion() -> jlong {
        sim::three_live_kernel_sim_layout_version() as jlong
    }
}

/// Copies a Java byte array.
///
/// # Safety
/// `env` must be valid and `array` must be null or a `byte[]`.
unsafe fn bytes(env: *mut JNIEnv, array: jbyteArray) -> Vec<u8> {
    if array.is_null() {
        return Vec::new();
    }
    // SAFETY: `env` and `array` are valid, and `out` has room for the whole array.
    unsafe {
        let len = ((**env).GetArrayLength.unwrap_unchecked())(env, array).max(0);
        let mut out = vec![0u8; len as usize];
        ((**env).GetByteArrayRegion.unwrap_unchecked())(
            env,
            array,
            0,
            len,
            out.as_mut_ptr().cast(),
        );
        out
    }
}

/// Plain JNI: reads a whole scene.
///
/// # Safety
/// Called by the Java runtime, which passes a valid `env` and `json`.
#[no_mangle]
pub unsafe extern "system" fn Java_com_google_threelive_ThreeLiveNativeSim_nativeCreate(
    env: *mut JNIEnv,
    _class: jclass,
    json: jbyteArray,
) -> jlong {
    // SAFETY: passed on from the caller; the bytes outlive the call.
    unsafe {
        let json = bytes(env, json);
        sim::three_live_kernel_sim_create(json.as_ptr(), json.len())
    }
}

/// Plain JNI: looks up a world, which takes a lock.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_ThreeLiveNativeSim_nativeBufferLength(
    _env: *mut JNIEnv,
    _class: jclass,
    handle: jlong,
) -> jint {
    sim::three_live_kernel_sim_buffer_len(handle)
}

/// Plain JNI: reads JSON.
///
/// # Safety
/// Called by the Java runtime, which passes a valid `env` and `json`.
#[no_mangle]
pub unsafe extern "system" fn Java_com_google_threelive_ThreeLiveNativeSim_nativeConfigure(
    env: *mut JNIEnv,
    _class: jclass,
    handle: jlong,
    json: jbyteArray,
) -> jint {
    // SAFETY: passed on from the caller; the bytes outlive the call.
    unsafe {
        let json = bytes(env, json);
        sim::three_live_kernel_sim_configure(handle, json.as_ptr(), json.len())
    }
}

/// Plain JNI: the one call per frame, which runs the simulation.
///
/// # Safety
/// Called by the Java runtime, which passes a valid `env` and `buffer`.
#[no_mangle]
pub unsafe extern "system" fn Java_com_google_threelive_ThreeLiveNativeSim_nativeStep(
    env: *mut JNIEnv,
    _class: jclass,
    handle: jlong,
    dt: jdouble,
    buffer: jobject,
    length: jint,
) -> jint {
    // SAFETY: passed on from the caller; `data` is checked to hold `length` doubles.
    unsafe {
        let Some(data) = direct_doubles(env, buffer, length) else {
            return native_layer::ERR_ARGUMENT;
        };
        sim::three_live_kernel_sim_step(handle, dt, data, length as usize)
    }
}

/// Plain JNI: visits every body.
///
/// # Safety
/// Called by the Java runtime, which passes a valid `env` and `buffer`.
#[no_mangle]
pub unsafe extern "system" fn Java_com_google_threelive_ThreeLiveNativeSim_nativeReset(
    env: *mut JNIEnv,
    _class: jclass,
    handle: jlong,
    buffer: jobject,
    length: jint,
) -> jint {
    // SAFETY: passed on from the caller; `data` is checked to hold `length` doubles.
    unsafe {
        let Some(data) = direct_doubles(env, buffer, length) else {
            return native_layer::ERR_ARGUMENT;
        };
        sim::three_live_kernel_sim_reset(handle, data, length as usize)
    }
}

/// Plain JNI: reads every body.
///
/// # Safety
/// Called by the Java runtime, which passes a valid `env` and `buffer`.
#[no_mangle]
pub unsafe extern "system" fn Java_com_google_threelive_ThreeLiveNativeSim_nativeUpdateCamera(
    env: *mut JNIEnv,
    _class: jclass,
    handle: jlong,
    buffer: jobject,
    length: jint,
) -> jint {
    // SAFETY: passed on from the caller; `data` is checked to hold `length` doubles.
    unsafe {
        let Some(data) = direct_doubles(env, buffer, length) else {
            return native_layer::ERR_ARGUMENT;
        };
        sim::three_live_kernel_sim_update_camera(handle, data, length as usize)
    }
}

/// Plain JNI: reads every body.
///
/// # Safety
/// Called by the Java runtime, which passes a valid `env` and `buffer`.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "system" fn Java_com_google_threelive_ThreeLiveNativeSim_nativeImpulse(
    env: *mut JNIEnv,
    _class: jclass,
    handle: jlong,
    buffer: jobject,
    length: jint,
    body: jint,
    x: jdouble,
    y: jdouble,
    z: jdouble,
) -> jint {
    // SAFETY: passed on from the caller; `data` is checked to hold `length` doubles.
    unsafe {
        let Some(data) = direct_doubles(env, buffer, length) else {
            return native_layer::ERR_ARGUMENT;
        };
        sim::three_live_kernel_sim_impulse(handle, data, length as usize, body, x, y, z)
    }
}

/// Plain JNI: frees a whole world.
#[no_mangle]
pub extern "system" fn Java_com_google_threelive_ThreeLiveNativeSim_nativeDispose(
    _env: *mut JNIEnv,
    _class: jclass,
    handle: jlong,
) -> jint {
    sim::three_live_kernel_sim_dispose(handle)
}

/// Plain JNI: decodes up to 64 MB. Returns null when the input is not valid.
///
/// # Safety
/// Called by the Java runtime, which passes a valid `env` and `source`.
#[no_mangle]
pub unsafe extern "system" fn Java_com_google_threelive_ThreeLiveNativeMeshopt_nativeDecode(
    env: *mut JNIEnv,
    _class: jclass,
    source: jbyteArray,
    count: jint,
    stride: jint,
    mode: jint,
    filter: jint,
) -> jbyteArray {
    let size = i64::from(count) * i64::from(stride);
    if count <= 0 || stride <= 0 || size > crate::meshopt::MAX_MESHOPT_BUFFER_BYTES as i64 {
        return std::ptr::null_mut();
    }
    // SAFETY: `env` and `source` are valid; `out` holds `size` bytes, and so does the new array.
    unsafe {
        let source = bytes(env, source);
        let mut out = vec![0u8; size as usize];
        let status = crate::meshopt::three_live_kernel_meshopt_decode(
            source.as_ptr(),
            source.len(),
            count as usize,
            stride as usize,
            mode,
            filter,
            out.as_mut_ptr(),
            out.len(),
        );
        if status != native_layer::OK {
            return std::ptr::null_mut();
        }
        // Null, with an OutOfMemoryError pending, when Java has no room for it.
        let array = ((**env).NewByteArray.unwrap_unchecked())(env, size as jint);
        if !array.is_null() {
            let data = out.as_ptr().cast();
            ((**env).SetByteArrayRegion.unwrap_unchecked())(env, array, 0, size as jint, data);
        }
        array
    }
}

/// Name, signature, and function for `RegisterNatives`.
type Method = (&'static CStr, &'static CStr, *mut c_void);

/// Binds `methods` to `class`. Returns whether that worked or the app does not include the class.
///
/// # Safety
/// `env` must be valid and every signature must match its function.
unsafe fn register(env: *mut JNIEnv, class: &CStr, methods: &[Method]) -> bool {
    let table: Vec<JNINativeMethod> = methods
        .iter()
        .map(|(name, signature, f)| JNINativeMethod {
            name: name.as_ptr().cast_mut(),
            signature: signature.as_ptr().cast_mut(),
            fnPtr: *f,
        })
        .collect();
    // SAFETY: `env` is valid; `table` outlives the call.
    unsafe {
        let class = ((**env).FindClass.unwrap_unchecked())(env, class.as_ptr());
        if class.is_null() {
            ((**env).ExceptionClear.unwrap_unchecked())(env);
            return true;
        }
        let registered = ((**env).RegisterNatives.unwrap_unchecked())(
            env,
            class,
            table.as_ptr(),
            table.len() as jint,
        ) == JNI_OK;
        if !registered {
            // Leave the library usable for other callers. `ThreeLiveNativeLayer` finds out
            // through its startup check.
            ((**env).ExceptionClear.unwrap_unchecked())(env);
        }
        ((**env).DeleteLocalRef.unwrap_unchecked())(env, class);
        registered
    }
}

/// Called when Java loads the library.
///
/// # Safety
/// Called by the Java runtime, which passes a valid `vm`.
#[no_mangle]
pub unsafe extern "system" fn JNI_OnLoad(vm: *mut JavaVM, _reserved: *mut c_void) -> jint {
    let mut env: *mut c_void = std::ptr::null_mut();
    // SAFETY: `vm` is valid.
    if unsafe { ((**vm).GetEnv.unwrap_unchecked())(vm, &mut env, JNI_VERSION_1_6) } != JNI_OK {
        return JNI_VERSION_1_6;
    }
    // SAFETY: `GetEnv` succeeded, and the signatures match the functions above.
    let registered = unsafe {
        register(
            env.cast(),
            c"com/google/threelive/ThreeLiveNativeLayer",
            &[
                (
                    c"nativeLayerVersion",
                    c"()I",
                    Java_com_google_threelive_ThreeLiveNativeLayer_nativeLayerVersion
                        as *mut c_void,
                ),
                (
                    c"nativeProbe",
                    c"(JIF)J",
                    Java_com_google_threelive_ThreeLiveNativeLayer_nativeProbe as *mut c_void,
                ),
                (
                    c"nativeVersion",
                    c"()Ljava/lang/String;",
                    Java_com_google_threelive_ThreeLiveNativeLayer_nativeVersion as *mut c_void,
                ),
                (
                    c"nativeDoubleAll",
                    c"(Ljava/nio/ByteBuffer;I)I",
                    Java_com_google_threelive_ThreeLiveNativeLayer_nativeDoubleAll as *mut c_void,
                ),
            ],
        ) & register(
            env.cast(),
            c"com/google/threelive/ThreeLiveNativeMeshopt",
            &[(
                c"nativeDecode",
                c"([BIIII)[B",
                Java_com_google_threelive_ThreeLiveNativeMeshopt_nativeDecode as *mut c_void,
            )],
        );
        register(
            env.cast(),
            c"com/google/threelive/ThreeLiveNativeSim",
            &[
                (
                    c"nativeLayoutVersion",
                    c"()J",
                    Java_com_google_threelive_ThreeLiveNativeSim_nativeLayoutVersion as *mut c_void,
                ),
                (
                    c"nativeCreate",
                    c"([B)J",
                    Java_com_google_threelive_ThreeLiveNativeSim_nativeCreate as *mut c_void,
                ),
                (
                    c"nativeBufferLength",
                    c"(J)I",
                    Java_com_google_threelive_ThreeLiveNativeSim_nativeBufferLength as *mut c_void,
                ),
                (
                    c"nativeConfigure",
                    c"(J[B)I",
                    Java_com_google_threelive_ThreeLiveNativeSim_nativeConfigure as *mut c_void,
                ),
                (
                    c"nativeStep",
                    c"(JDLjava/nio/ByteBuffer;I)I",
                    Java_com_google_threelive_ThreeLiveNativeSim_nativeStep as *mut c_void,
                ),
                (
                    c"nativeReset",
                    c"(JLjava/nio/ByteBuffer;I)I",
                    Java_com_google_threelive_ThreeLiveNativeSim_nativeReset as *mut c_void,
                ),
                (
                    c"nativeUpdateCamera",
                    c"(JLjava/nio/ByteBuffer;I)I",
                    Java_com_google_threelive_ThreeLiveNativeSim_nativeUpdateCamera as *mut c_void,
                ),
                (
                    c"nativeImpulse",
                    c"(JLjava/nio/ByteBuffer;IIDDD)I",
                    Java_com_google_threelive_ThreeLiveNativeSim_nativeImpulse as *mut c_void,
                ),
                (
                    c"nativeDispose",
                    c"(J)I",
                    Java_com_google_threelive_ThreeLiveNativeSim_nativeDispose as *mut c_void,
                ),
            ],
        )
    };
    REGISTERED.store(registered, Ordering::Release);
    JNI_VERSION_1_6
}
