/*
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

#ifndef THREE_LIVE_COMPILER_H
#define THREE_LIVE_COMPILER_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * Representation of a zero-copy wire memory buffer allocated by Rust.
 *
 * Ownership semantics:
 * - If `error_msg` is non-null, compilation failed. Free with `three_live_free_error(error_msg)`.
 * - If `data` is non-null, compilation succeeded. Free with `three_live_free_buffer(data, capacity)`.
 */
typedef struct {
    uint8_t* data;
    size_t len;
    size_t capacity;
    char* error_msg;
} ThreeLiveGlbBuffer;

typedef ThreeLiveGlbBuffer ThreeLiveBuffer;

/**
 * Compiles a procedural Three.js scene script into a binary GLB wire buffer.
 *
 * @param script Null-terminated UTF-8 string containing the Three.js code.
 * @return A `ThreeLiveGlbBuffer` struct containing either the GLB data pointer or error string.
 */
ThreeLiveGlbBuffer three_live_compile(const char* script);

/** Trusted local limits profile codes for `three_live_compile*_trusted`. */
#define THREE_LIVE_LIMITS_STRICT 0u
#define THREE_LIVE_LIMITS_WEB 1u
#define THREE_LIVE_LIMITS_STUDIO 2u

/**
 * Compiles a trusted local Three.js scene script into a binary GLB wire buffer using the
 * requested limits profile (`THREE_LIVE_LIMITS_STRICT` = 0, `WEB` = 1, or `STUDIO` = 2).
 *
 * Untrusted inputs must continue calling `three_live_compile` (hard-pinned to strict).
 */
ThreeLiveGlbBuffer three_live_compile_trusted(const char* script, uint8_t limits_profile);

/**
 * Compiles a trusted local Three.js scene script directly into a binary USDZ wire buffer using
 * the requested limits profile (`THREE_LIVE_LIMITS_STRICT` = 0, `WEB` = 1, or `STUDIO` = 2).
 */
ThreeLiveBuffer three_live_compile_usdz_trusted(const char* script, uint8_t limits_profile);

/**
 * Compiles a procedural Three.js scene script directly into a binary USDZ wire buffer.
 *
 * @param script Null-terminated UTF-8 string containing the Three.js code.
 * @return A `ThreeLiveBuffer` struct containing either the USDZ data pointer or error string.
 */
ThreeLiveBuffer three_live_compile_usdz(const char* script);

/** Ambient occlusion mode values for `three_live_*_usdz_with_ao`. */
#define THREE_LIVE_AO_OFF 0u
#define THREE_LIVE_AO_GTAO 1u
#define THREE_LIVE_AO_BAKE 2u
#define THREE_LIVE_AO_AUTO 3u

/**
 * Compiles a procedural Three.js scene script directly into a binary USDZ wire buffer,
 * optionally auto-baking static vertex AO into `primvars:displayColor` for RealityKit.
 *
 * @param script Null-terminated UTF-8 string containing the Three.js code.
 * @param ao_mode One of `THREE_LIVE_AO_OFF` (0), `GTAO` (1), `BAKE` (2), or `AUTO` (3).
 * @param intensity Baked AO intensity multiplier (`0..2`, default `1.0`).
 * @param radius World-space AO radius in meters (`<= 0.0` selects automatic scene-scaled radius).
 * @return A `ThreeLiveBuffer` struct containing either the USDZ data pointer or error string.
 */
ThreeLiveBuffer three_live_compile_usdz_with_ao(
    const char* script, uint32_t ao_mode, float intensity, float radius);

/**
 * Transcodes a binary GLB model directly into a binary USDZ wire buffer.
 *
 * @param data Pointer to the GLB binary buffer.
 * @param len Byte length of the GLB binary buffer.
 * @return A `ThreeLiveBuffer` struct containing either the USDZ data pointer or error string.
 */
ThreeLiveBuffer three_live_glb_to_usdz(const uint8_t* data, size_t len);

/**
 * Transcodes a binary GLB model into a binary USDZ wire buffer, optionally auto-baking static
 * vertex AO into `primvars:displayColor` (skipping GLBs already marked `threeLiveAOBaked`).
 *
 * @param data Pointer to the GLB binary buffer.
 * @param len Byte length of the GLB binary buffer.
 * @param ao_mode One of `THREE_LIVE_AO_OFF` (0), `GTAO` (1), `BAKE` (2), or `AUTO` (3).
 * @param intensity Baked AO intensity multiplier (`0..2`, default `1.0`).
 * @param radius World-space AO radius in meters (`<= 0.0` selects automatic scene-scaled radius).
 * @return A `ThreeLiveBuffer` struct containing either the USDZ data pointer or error string.
 */
ThreeLiveBuffer three_live_glb_to_usdz_with_ao(
    const uint8_t* data, size_t len, uint32_t ao_mode, float intensity, float radius);

/**
 * Frees a wire buffer previously allocated by `three_live_compile`, `three_live_compile_usdz`, or `three_live_glb_to_usdz`.
 *
 * @param data Pointer to the memory buffer to free.
 * @param capacity The capacity of the buffer as reported in `ThreeLiveBuffer.capacity`.
 */
void three_live_free_buffer(uint8_t* data, size_t capacity);

/**
 * Frees an error message string previously allocated by `three_live_compile`, `three_live_compile_usdz`, or `three_live_glb_to_usdz`.
 *
 * @param error_msg Pointer to the error message string to free.
 */
void three_live_free_error(char* error_msg);

/**
 * Runs one AI scene-editing or voice-protocol request for Tap & Speak (`three-live-ai` parity).
 *
 * @param request Null-terminated UTF-8 JSON object, e.g.
 *     `{"op":"validate","code":"...","selection":"Roof","instruction":"make it red"}`.
 *     Ops: `messages`, `repair`, `extract`, `validate`, `describe`, `voice_setup`, `voice_audio`,
 *     `voice_text`, `voice_tool_result`, `voice_parse`, `voice_tools`.
 * @return A newly allocated null-terminated JSON string (never null; `{"error": ...}` on bad
 *     input). Free with `three_live_free_string`. `validate` compiles with the calling thread's
 *     warm engine: call it from the same worker thread as `three_live_compile`.
 */
char* three_live_ai_call(const char* request);

/**
 * Frees a string returned by `three_live_ai_call`.
 *
 * @param s Pointer returned by `three_live_ai_call`.
 */
void three_live_free_string(char* s);

/**
 * Registers (or replaces by `name`) a trusted JavaScript compiler extension / domain kit
 * (e.g. `three-live-kit-interior.min.js` or a script calling `ThreeEngine.registerExtension(...)`)
 * evaluated before `ThreeEngine.installSandboxHardening()`. Invalidates cached warm VMs across
 * all threads.
 *
 * @param name Null-terminated UTF-8 extension name (1..128 Unicode scalars).
 * @param script Null-terminated UTF-8 JavaScript source (<= 16 MiB).
 * @return `NULL` on success, or an error string to be freed with `three_live_free_error`.
 */
char* three_live_register_extension(const char* name, const char* script);

/**
 * Removes a previously registered custom compiler extension by `name`.
 *
 * @return `1` if an extension was removed, `0` otherwise.
 */
int32_t three_live_unregister_extension(const char* name);

/** Removes all registered custom compiler extensions without changing default-kits enablement. */
void three_live_clear_extensions(void);

/**
 * Enables (`enabled != 0`) or disables (`enabled == 0`) automatic loading of the embedded Layer 4
 * standard domain kits bundle in new compiler realms.
 */
void three_live_set_default_kits_enabled(int32_t enabled);

/** Returns `1` if automatic loading of embedded Layer 4 standard domain kits is enabled, else `0`. */
int32_t three_live_get_default_kits_enabled(void);

#ifdef __cplusplus
}
#endif

#endif  // THREE_LIVE_COMPILER_H
