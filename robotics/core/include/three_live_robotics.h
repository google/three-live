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

#ifndef THREE_LIVE_ROBOTICS_H
#define THREE_LIVE_ROBOTICS_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** Matches `three_live_robotics_abi_version()`. */
#define THREE_LIVE_ROBOTICS_ABI_VERSION 1u

/** Status codes (matching Three-Live's `native_layer.rs`). */
#define THREE_LIVE_ROBOTICS_OK 0
#define THREE_LIVE_ROBOTICS_ERR_HANDLE (-1)
#define THREE_LIVE_ROBOTICS_ERR_ARGUMENT (-2)
#define THREE_LIVE_ROBOTICS_ERR_PANIC (-3)
#define THREE_LIVE_ROBOTICS_ERR_BUSY (-4)

/** Indices into the 8-element `int32_t` array filled by `three_live_robotics_layout`. */
#define THREE_LIVE_ROBOTICS_LAYOUT_LEN 8
#define THREE_LIVE_ROBOTICS_LAYOUT_JOINT_COUNT 0
#define THREE_LIVE_ROBOTICS_LAYOUT_MOVABLE_NODE_COUNT 1
#define THREE_LIVE_ROBOTICS_LAYOUT_LINK_COUNT 2
#define THREE_LIVE_ROBOTICS_LAYOUT_FRAME_COUNT 3
#define THREE_LIVE_ROBOTICS_LAYOUT_RESOLVED_JOINTS_OFFSET 4
#define THREE_LIVE_ROBOTICS_LAYOUT_MOVABLE_LOCAL_TRS_OFFSET 5
#define THREE_LIVE_ROBOTICS_LAYOUT_LINK_WORLD_TRS_OFFSET 6
#define THREE_LIVE_ROBOTICS_LAYOUT_FRAME_WORLD_TRS_OFFSET 7

/** Doubles written per TRS pose: `[tx, ty, tz, qx, qy, qz, qw]`. */
#define THREE_LIVE_ROBOTICS_TRS_STRIDE 7

/** Returns `THREE_LIVE_ROBOTICS_ABI_VERSION`. */
uint32_t three_live_robotics_abi_version(void);

/**
 * Parses a binary GLB or UTF-8 glTF JSON scene and returns a positive handle (> 0).
 * On failure returns a negative status code and writes a UTF-8 NUL-terminated diagnostic
 * into `err_buf` (when `err_buf != NULL && err_cap > 0`).
 */
int64_t three_live_robotics_create(const uint8_t* data,
                                   size_t len,
                                   uint8_t* err_buf,
                                   size_t err_cap);

/** Disposes a handle created by `three_live_robotics_create`. */
int32_t three_live_robotics_destroy(int64_t handle);

/**
 * Writes the 8-int32 layout descriptor into `out_layout` (requires `out_len >= 8`)
 * and returns the required shared-buffer length in `double`s (>= 0), or a negative error code.
 */
int32_t three_live_robotics_layout(int64_t handle, int32_t* out_layout, size_t out_len);

/**
 * Writes the normalized robot metadata JSON into `out_buf` (at most `out_cap` bytes; pass
 * `out_buf == NULL` to query the required byte length) and returns the full byte length,
 * or a negative error code.
 */
int32_t three_live_robotics_metadata_json(int64_t handle, uint8_t* out_buf, size_t out_cap);

/**
 * Solves forward kinematics for one pose using a single host-owned buffer of `double`s.
 *
 * Host writes requested joint values to `buf[0 .. joint_count]` before calling.
 * On return (`THREE_LIVE_ROBOTICS_OK`):
 *   - `buf[resolved_offset .. +joint_count]` holds clamped & mimic-resolved joint values.
 *   - `buf[movable_offset .. +movable_node_count * 7]` holds local TRS per movable glTF node.
 *   - `buf[link_offset .. +link_count * 7]` holds glTF scene-space world TRS per link.
 *   - `buf[frame_offset .. +frame_count * 7]` holds glTF scene-space world TRS per named frame.
 */
int32_t three_live_robotics_solve(int64_t handle, double* buf, size_t buf_len);

#ifdef __cplusplus
}
#endif

#endif /* THREE_LIVE_ROBOTICS_H */
