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

#ifndef THREE_LIVE_KERNELS_H_  // NOLINT(build/header_guard)
#define THREE_LIVE_KERNELS_H_

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * ABI version of the stateless, Boa-free `three_live_kernels` library.
 */
#define THREE_LIVE_KERNELS_ABI_VERSION 1u

/** Status codes returned in `ThreeLiveKernelBuffer::status`. */
#define THREE_LIVE_KERNEL_OK 0u
#define THREE_LIVE_KERNEL_ERR_INVALID_ARG 1u
#define THREE_LIVE_KERNEL_ERR_QUOTA_EXCEEDED 2u
#define THREE_LIVE_KERNEL_ERR_INTERNAL 3u

/**
 * Borrowed read-only byte slice passed into a kernel.
 */
typedef struct ThreeLiveKernelSlice {
  const uint8_t* data;
  size_t len;
} ThreeLiveKernelSlice;

/**
 * Heap-allocated byte buffer returned by a kernel.
 *
 * `data` is 1-byte aligned (`uint8_t*`) and `NULL` whenever `len == 0` or
 * `status != 0`. Callers reading multi-byte fields (`uint32_t`, `float`,
 * `double`) must copy via `memcpy` or unaligned loads rather than casting
 * `data` directly to typed pointers. When `data != NULL`, release it with
 * `three_live_kernel_free(data, capacity)`.
 */
typedef struct ThreeLiveKernelBuffer {
  uint8_t* data;
  size_t len;
  size_t capacity;
  uint32_t status;
} ThreeLiveKernelBuffer;

/**
 * Generic C-ABI dispatcher signature shared by all entries in
 * `three_live_kernels_table(&count)`.
 */
typedef ThreeLiveKernelBuffer (*ThreeLiveKernelInvokeFn)(
    const double* scalars, size_t scalar_count,
    const ThreeLiveKernelSlice* slices, size_t slice_count);

/**
 * Static descriptor for one native kernel so host JS embedders (Boa, QuickJS,
 * JavaScriptCore, V8) can bind all `__three_live_native_*__` accelerators
 * generically without hardcoding per-kernel FFI glue.
 *
 * `signature` grammar (`(<inputs>)->output`):
 *   Inputs:
 *     - `f`: scalar `double` pushed to `scalars`
 *     - `b`: binary TypedArray/ArrayBuffer view pushed to `slices`
 *     - `u32s`: optional index TypedArray normalized to `uint32_t` LE bytes in
 * `slices`
 *     - `i`: Uint16Array/Uint32Array bytes in `slices` + `1.0` (`u16`) or `0.0`
 * (`u32`) in `scalars`
 *     - `s`: UTF-8 string bytes in `slices`
 *     - `a`: JS numeric `Array` packed as native-endian `double`s in `slices`
 *     - `z`: USDZ entry list `[count:u32][name_len:u32, name_utf8,
 * data_len:u32, data]*` in `slices` Outputs (`ThreeLiveKernelBuffer` payload
 * when `status == THREE_LIVE_KERNEL_OK`):
 *     - `geom`: `[pos_f32_len:u32, norm_f32_len:u32, uv_f32_len:u32,
 * idx_u32_len:u32]` + `positions(f32)` + `normals(f32)` + `uvs(f32)` +
 * `indices(u32)`
 *     - `f32`: raw `float` (`f32`) array bytes
 *     - `idx`: `[is_u32:u8, 0, 0, 0]` + `uint16_t` or `uint32_t` array bytes
 *     - `u8`: raw `uint8_t` bytes
 *     - `u8?`: `data == NULL` -> `null`, else `[1u8]` + raw `uint8_t` bytes
 *     - `str`: UTF-8 string bytes
 *     - `u32`: 4-byte `uint32_t`
 *     - `maps3?`: `data == NULL` -> `null`, else `[map_bytes:u32]` + `albedo` +
 * `normal` + `orm`
 *     - `maps2?`: `data == NULL` -> `null`, else `[map_bytes:u32]` + `normal` +
 * `orm`
 *     - `pnguri?`: `data == NULL` -> `null`, else `[avg_rgba:f64x4]` +
 * `uri_utf8`
 *     - `pngrgba?`: `data == NULL` -> `null`, else `[width:u32, height:u32]` +
 * `rgba_bytes`
 */
typedef struct ThreeLiveKernelDescriptor {
  uint32_t kernel_id;
  const char* name;
  const char* js_global_name;
  const char* signature;
  const void* fn_ptr;
  ThreeLiveKernelInvokeFn invoke;
} ThreeLiveKernelDescriptor;

/** Returns `THREE_LIVE_KERNELS_ABI_VERSION` (`1`). */
uint32_t three_live_kernels_abi_version(void);

/**
 * Returns a pointer to the static `ThreeLiveKernelDescriptor` table and writes
 * the number of descriptors to `*out_count` (when `out_count != NULL`).
 */
const ThreeLiveKernelDescriptor* three_live_kernels_table(size_t* out_count);

/**
 * Frees a buffer previously allocated by any `three_live_kernel_*` function.
 * Safe to call with `data == NULL`; ownership-checked against internal
 * registry.
 */
void three_live_kernel_free(uint8_t* data, size_t capacity);

/* Typed C-ABI entry points */

ThreeLiveKernelBuffer three_live_kernel_box(float width, float height,
                                            float depth);
ThreeLiveKernelBuffer three_live_kernel_plane(float width, float height,
                                              uint32_t width_segments,
                                              uint32_t height_segments);
ThreeLiveKernelBuffer three_live_kernel_sphere(float radius,
                                               uint32_t width_segments,
                                               uint32_t height_segments);
ThreeLiveKernelBuffer three_live_kernel_cylinder(float radius_top,
                                                 float radius_bottom,
                                                 float height,
                                                 uint32_t radial_segments);
ThreeLiveKernelBuffer three_live_kernel_torus(float radius, float tube,
                                              uint32_t radial_segments,
                                              uint32_t tubular_segments,
                                              float arc);
ThreeLiveKernelBuffer three_live_kernel_torus_knot(float radius, float tube,
                                                   uint32_t tubular_segments,
                                                   uint32_t radial_segments,
                                                   float p, float q);
ThreeLiveKernelBuffer three_live_kernel_compute_vertex_normals(
    ThreeLiveKernelSlice positions_f32, ThreeLiveKernelSlice indices_u32);
ThreeLiveKernelBuffer three_live_kernel_csg_boolean(
    ThreeLiveKernelSlice pos_a, ThreeLiveKernelSlice norm_a,
    ThreeLiveKernelSlice uv_a, ThreeLiveKernelSlice idx_a,
    ThreeLiveKernelSlice mat_a, ThreeLiveKernelSlice pos_b,
    ThreeLiveKernelSlice norm_b, ThreeLiveKernelSlice uv_b,
    ThreeLiveKernelSlice idx_b, ThreeLiveKernelSlice mat_b, uint32_t op_code);
ThreeLiveKernelBuffer three_live_kernel_f32_array(
    ThreeLiveKernelSlice numbers_f64);
ThreeLiveKernelBuffer three_live_kernel_index_array(
    ThreeLiveKernelSlice numbers_f64);
ThreeLiveKernelBuffer three_live_kernel_material_preset(
    uint32_t kind, uint32_t size, int64_t scale, uint32_t seed, double r,
    double g, double b, double r2, double g2, double b2, double roughness,
    double normal_strength);
ThreeLiveKernelBuffer three_live_kernel_derive_texture_maps(
    ThreeLiveKernelSlice albedo_rgba, uint32_t size, double normal_strength,
    double roughness, double metalness);
ThreeLiveKernelBuffer three_live_kernel_seam_blend(ThreeLiveKernelSlice rgba,
                                                   uint32_t size);
uint32_t three_live_kernel_crc32(ThreeLiveKernelSlice bytes);
ThreeLiveKernelBuffer three_live_kernel_format_usda_points(
    ThreeLiveKernelSlice positions_f32);
ThreeLiveKernelBuffer three_live_kernel_format_usda_uvs(
    ThreeLiveKernelSlice uvs_f32);
ThreeLiveKernelBuffer three_live_kernel_format_usda_ints(
    ThreeLiveKernelSlice ints_bytes, uint32_t is_u16);
ThreeLiveKernelBuffer three_live_kernel_build_usdz_zip(
    ThreeLiveKernelSlice packed_entries);
ThreeLiveKernelBuffer three_live_kernel_encode_rgba_png(
    ThreeLiveKernelSlice rgba, uint32_t src_w, uint32_t src_h, uint32_t flip_y,
    uint32_t is_linear, uint32_t max_dim);
ThreeLiveKernelBuffer three_live_kernel_compress_png_uri(
    ThreeLiveKernelSlice uri_utf8);
ThreeLiveKernelBuffer three_live_kernel_decode_b64_image(
    ThreeLiveKernelSlice uri_utf8);
ThreeLiveKernelBuffer three_live_kernel_decode_png(
    ThreeLiveKernelSlice png_bytes);
ThreeLiveKernelBuffer three_live_kernel_utf8_encode(
    ThreeLiveKernelSlice utf8_bytes);
ThreeLiveKernelBuffer three_live_kernel_utf8_decode(
    ThreeLiveKernelSlice raw_bytes);
ThreeLiveKernelBuffer three_live_kernel_ao_bake(
    ThreeLiveKernelSlice occ_pos_f32, ThreeLiveKernelSlice occ_idx_u32,
    ThreeLiveKernelSlice query_pos_f32, ThreeLiveKernelSlice query_norm_f32,
    uint32_t samples, float radius, float bias);
ThreeLiveKernelBuffer three_live_kernel_box_segmented(
    float width, float height, float depth, uint32_t width_segments,
    uint32_t height_segments, uint32_t depth_segments);
ThreeLiveKernelBuffer three_live_kernel_sanitize_f32(
    ThreeLiveKernelSlice data_f32, uint32_t count, uint32_t comps,
    uint32_t mode);
uint32_t three_live_kernel_validate_indices(ThreeLiveKernelSlice ints_bytes,
                                            uint32_t is_u16, uint32_t count,
                                            uint32_t vertex_count);
ThreeLiveKernelBuffer three_live_kernel_decompose_mat4_batch(
    ThreeLiveKernelSlice matrices_f32, uint32_t count);
ThreeLiveKernelBuffer three_live_kernel_transform_pos_norm(
    ThreeLiveKernelSlice pos_f32, ThreeLiveKernelSlice norm_f32,
    ThreeLiveKernelSlice mat16_f64);
ThreeLiveKernelBuffer three_live_kernel_max_edge_sq(
    ThreeLiveKernelSlice pos_f32, ThreeLiveKernelSlice idx_bytes,
    uint32_t is_u16, ThreeLiveKernelSlice mat16_f64);
ThreeLiveKernelBuffer three_live_kernel_format_usda_floats(
    ThreeLiveKernelSlice values_f32);
ThreeLiveKernelBuffer three_live_kernel_ao_weld_smooth(
    ThreeLiveKernelSlice w_pos_f32, ThreeLiveKernelSlice w_norm_f32,
    ThreeLiveKernelSlice colors_f32, ThreeLiveKernelSlice local_idx_u32,
    ThreeLiveKernelSlice mesh_counts_u32, ThreeLiveKernelSlice params_f32);
ThreeLiveKernelBuffer three_live_kernel_material_preset_ext(
    uint32_t kind, uint32_t size, int64_t scale, uint32_t seed, double r,
    double g, double b, double r2, double g2, double b2, double roughness,
    double normal_strength, int64_t butt_joints, double board_aspect,
    uint32_t grain, double waviness, double grout_width, double bevel,
    double variation, uint32_t weave);

/**
 * Native modules that keep state between calls.
 *
 * These functions return a negative code on failure. Hosts refer to objects by
 * handle; using a handle after its object is disposed returns
 * `THREE_LIVE_KERNEL_NATIVE_ERR_HANDLE` and does nothing. Shared buffers belong
 * to the host and are only used during the call they are passed to.
 */
#define THREE_LIVE_KERNEL_NATIVE_OK 0
#define THREE_LIVE_KERNEL_NATIVE_ERR_HANDLE (-1)
#define THREE_LIVE_KERNEL_NATIVE_ERR_ARGUMENT (-2)
#define THREE_LIVE_KERNEL_NATIVE_ERR_PANIC (-3)
#define THREE_LIVE_KERNEL_NATIVE_ERR_BUSY (-4)

/** Returns `a ^ b ^ bits(c)`, for checking the calling convention at startup. */
int64_t three_live_kernel_native_probe(int64_t a, int32_t b, float c);

/** Doubles `len` numbers in place and returns `len`. For tests and timing. */
int32_t three_live_kernel_native_double_all(double* data, size_t len);

/**
 * Decodes one `EXT_meshopt_compression` buffer view into `out`, which must hold
 * exactly `count * byte_stride` bytes. `mode` is 0 for ATTRIBUTES, 1 for
 * TRIANGLES, and 2 for INDICES. `filter` is 0 for none, 1 for OCTAHEDRAL, 2 for
 * QUATERNION, 3 for EXPONENTIAL, and 4 for COLOR. Returns 0, or a negative error
 * code when the input is not valid.
 */
int32_t three_live_kernel_meshopt_decode(const uint8_t* src, size_t src_len,
                                         size_t count, size_t byte_stride,
                                         int32_t mode, int32_t filter,
                                         uint8_t* out, size_t out_len);

/**
 * Simulation shared by Android, iOS, and the agent tools: rigid bodies, joints,
 * character movement, the follow camera, and trigger zones.
 *
 * Each world has one buffer of doubles that the host owns, holding
 * `three_live_kernel_sim_buffer_len` entries: a header, one record per body, and
 * the events of the latest step. The offsets below are counted in doubles.
 */
#define THREE_LIVE_KERNEL_SIM_LAYOUT_VERSION 1
#define THREE_LIVE_KERNEL_SIM_ERR_USES_FROZEN_FEATURES (-5)

#define THREE_LIVE_KERNEL_SIM_HEADER_LEN 32
#define THREE_LIVE_KERNEL_SIM_BODY_LEN 40
#define THREE_LIVE_KERNEL_SIM_EVENT_LEN 8

/* Header, written by the host before a step. */
#define THREE_LIVE_KERNEL_SIM_MOVE_X 0
#define THREE_LIVE_KERNEL_SIM_MOVE_Z 1
#define THREE_LIVE_KERNEL_SIM_SPRINT 2
#define THREE_LIVE_KERNEL_SIM_JUMP 3 /* Cleared by a step once handled. */
#define THREE_LIVE_KERNEL_SIM_HEAD_POS 4
#define THREE_LIVE_KERNEL_SIM_HEAD_QUAT 7
#define THREE_LIVE_KERNEL_SIM_XR_ACTIVE 11
#define THREE_LIVE_KERNEL_SIM_RIGID_BODIES_ENABLED 12
/* Header, written by a step. */
#define THREE_LIVE_KERNEL_SIM_TIME_MS 16
#define THREE_LIVE_KERNEL_SIM_CHARACTER 17 /* Body index, or -1. */
#define THREE_LIVE_KERNEL_SIM_EVENT_COUNT 18
#define THREE_LIVE_KERNEL_SIM_EVENTS_DROPPED 19
/* 0 none, 1 third person, 2 first person, 3 top down. */
#define THREE_LIVE_KERNEL_SIM_CAMERA_MODE 20
#define THREE_LIVE_KERNEL_SIM_CAMERA_TARGET 21
#define THREE_LIVE_KERNEL_SIM_CAMERA_PHI 24
#define THREE_LIVE_KERNEL_SIM_CAMERA_DISTANCE 25
#define THREE_LIVE_KERNEL_SIM_CAMERA_THETA 26 /* NaN unless first person. */
#define THREE_LIVE_KERNEL_SIM_GROUNDED 27
#define THREE_LIVE_KERNEL_SIM_FALL_VELOCITY 28
#define THREE_LIVE_KERNEL_SIM_ACCUMULATOR 29
#define THREE_LIVE_KERNEL_SIM_CLIP 30 /* 0 idle, 1 walk, 2 run, 3 jump, or -1. */
#define THREE_LIVE_KERNEL_SIM_CAMERA_ENGAGED 31

/* Body, read before and written after a step. */
#define THREE_LIVE_KERNEL_SIM_POS 0
#define THREE_LIVE_KERNEL_SIM_YAW 3
#define THREE_LIVE_KERNEL_SIM_ROT 4
#define THREE_LIVE_KERNEL_SIM_VEL 8
#define THREE_LIVE_KERNEL_SIM_HIDDEN 11
/* Body, written by a step. */
#define THREE_LIVE_KERNEL_SIM_VIEW_HIDDEN 12
#define THREE_LIVE_KERNEL_SIM_WORLD_QUAT 13
#define THREE_LIVE_KERNEL_SIM_SLEEPING 17
#define THREE_LIVE_KERNEL_SIM_SLEEP_TICKS 18
#define THREE_LIVE_KERNEL_SIM_ANGULAR_VEL 19
#define THREE_LIVE_KERNEL_SIM_HAS_STATE 22
#define THREE_LIVE_KERNEL_SIM_HAS_JOINT 23
#define THREE_LIVE_KERNEL_SIM_JOINT_TARGET_ANCHOR 24
#define THREE_LIVE_KERNEL_SIM_JOINT_WORLD_ANCHOR 27
#define THREE_LIVE_KERNEL_SIM_JOINT_REST_LENGTH 30
#define THREE_LIVE_KERNEL_SIM_JOINT_ANGLE 31
#define THREE_LIVE_KERNEL_SIM_JOINT_OMEGA 32
#define THREE_LIVE_KERNEL_SIM_JOINT_SLIDE_POS 33
#define THREE_LIVE_KERNEL_SIM_JOINT_SLIDE_VEL 34
#define THREE_LIVE_KERNEL_SIM_JOINT_OMEGA_VEC 35

/* Event: kind, body, other body, x, y, z, amount, time in milliseconds. The
 * other body is -1 for the ground or none, and -2 for the person in a headset. */
#define THREE_LIVE_KERNEL_SIM_EVENT_JUMP 1
#define THREE_LIVE_KERNEL_SIM_EVENT_LAND 2
#define THREE_LIVE_KERNEL_SIM_EVENT_COLLISION 3
#define THREE_LIVE_KERNEL_SIM_EVENT_SLEEP 4
#define THREE_LIVE_KERNEL_SIM_EVENT_ZONE_ENTER 5
#define THREE_LIVE_KERNEL_SIM_EVENT_ZONE_EXIT 6
#define THREE_LIVE_KERNEL_SIM_EVENT_CLIP 7

/** Returns `THREE_LIVE_KERNEL_SIM_LAYOUT_VERSION` of the linked library. */
int32_t three_live_kernel_sim_layout_version(void);

/**
 * Loads a scene from UTF-8 JSON:
 * `{"floorY": n, "bodies": [{"name", "xr", "pos", "quat", "center", "half"}]}`.
 * Returns a handle, or a negative error code.
 */
int64_t three_live_kernel_sim_create(const uint8_t* json, size_t len);

/** Number of doubles the world's buffer must hold, or a negative error code. */
int32_t three_live_kernel_sim_buffer_len(int64_t handle);

/**
 * Applies UTF-8 JSON settings:
 * `{characterMode, characterCamera, characterSpeed, characterJump}`.
 */
int32_t three_live_kernel_sim_configure(int64_t handle, const uint8_t* json,
                                        size_t len);

/**
 * Advances by `dt` seconds of real time. Returns the number of events written,
 * or a negative error code. The only call needed per frame.
 */
int32_t three_live_kernel_sim_step(int64_t handle, double dt, double* data,
                                   size_t len);

/** Puts everything back where it started. Also fills a new buffer. */
int32_t three_live_kernel_sim_reset(int64_t handle, double* data, size_t len);

/** Updates the camera fields after a setting or the character moved. */
int32_t three_live_kernel_sim_update_camera(int64_t handle, double* data,
                                            size_t len);

/** Pushes one body. Returns 1 if it can be pushed and 0 if not. */
int32_t three_live_kernel_sim_impulse(int64_t handle, double* data, size_t len,
                                      int32_t body, double x, double y,
                                      double z);

/** Frees a world. Later calls with its handle do nothing. */
int32_t three_live_kernel_sim_dispose(int64_t handle);

#ifdef __cplusplus
}
#endif

#endif  // THREE_LIVE_KERNELS_H_  // NOLINT(build/header_guard)
