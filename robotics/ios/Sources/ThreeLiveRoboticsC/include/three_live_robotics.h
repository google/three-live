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
#define THREE_LIVE_ROBOTICS_ABI_VERSION 3u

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

/** Per-track sampling status codes written to `out_track_status` during recording sampling. */
#define THREE_LIVE_ROBOTICS_TRACK_VALID 0u
#define THREE_LIVE_ROBOTICS_TRACK_GAP 1u
#define THREE_LIVE_ROBOTICS_TRACK_NO_DATA 2u
#define THREE_LIVE_ROBOTICS_TRACK_UNTRACKED 3u

/** Overall recording sample status written to `out_gap_info[0]`. */
#define THREE_LIVE_ROBOTICS_REPLAY_VALID 0u
#define THREE_LIVE_ROBOTICS_REPLAY_PARTIAL_GAP 1u
#define THREE_LIVE_ROBOTICS_REPLAY_ALL_GAP 2u
#define THREE_LIVE_ROBOTICS_REPLAY_NO_DATA 3u

/** Length of `out_gap_info`: `[overall_status, active_gap_start_ns, active_gap_end_ns]`. */
#define THREE_LIVE_ROBOTICS_GAP_INFO_LEN 3
#define THREE_LIVE_ROBOTICS_NO_GAP_SENTINEL UINT64_MAX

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

/**
 * Parses a `.tlrec` v1 binary recording, binds it to `model_handle`, and returns a positive
 * recording handle (> 0), or a negative status code with a diagnostic in `err_buf`.
 */
int64_t three_live_robotics_recording_create(int64_t model_handle,
                                             const uint8_t* data,
                                             size_t len,
                                             uint8_t* err_buf,
                                             size_t err_cap);

/**
 * Extracts an optional embedded `.tlrec` recording from a binary GLB 2.0 buffer and binds it
 * to `model_handle`. Returns:
 *   - `> 0`: new recording handle
 *   - `0`: valid GLB containing no embedded recording
 *   - `< 0`: error code (diagnostic written to `err_buf`)
 */
int64_t three_live_robotics_recording_create_from_glb(int64_t model_handle,
                                                      const uint8_t* glb_data,
                                                      size_t glb_len,
                                                      uint8_t* err_buf,
                                                      size_t err_cap);

/** Disposes a recording handle. */
int32_t three_live_robotics_recording_destroy(int64_t rec_handle);

/**
 * Writes bound recording metadata JSON (duration, bound/unmatched tracks, timelineGaps) into
 * `out_buf` (pass `out_buf == NULL` to query length) and returns the full byte length or error.
 */
int32_t three_live_robotics_recording_metadata_json(int64_t rec_handle,
                                                    uint8_t* out_buf,
                                                    size_t out_cap);

/**
 * Evaluates a bound recording deterministically at `t_ns` (nanoseconds from recording start)
 * with zero heap allocations.
 *
 *   - `buf` (`buf_len >= total_doubles + (robot_count + bound_object_count) * 7`): standard FK
 *     outputs followed by `robot_count * 7` local TRS doubles for each
 *     `metadata.robots[i].nodeIndex`, then `bound_object_count * 7` local TRS doubles for each
 *     `recordingMetadata.boundObjectNodeIndices[i]`.
 *   - `out_track_status` (`status_len >= joint_count + robot_count + bound_object_count`):
 *     per-joint, per-robot-base, then per-bound-object `THREE_LIVE_ROBOTICS_TRACK_*` status byte.
 *   - `out_gap_info` (`gap_info_len >= 3`): `[overall_status, active_gap_start_ns, active_gap_end_ns]`.
 */
int32_t three_live_robotics_recording_sample(int64_t model_handle,
                                             int64_t rec_handle,
                                             uint64_t t_ns,
                                             double* buf,
                                             size_t buf_len,
                                             uint8_t* out_track_status,
                                             size_t status_len,
                                             uint64_t* out_gap_info,
                                             size_t gap_info_len);

#ifdef __cplusplus
}
#endif

#endif /* THREE_LIVE_ROBOTICS_H */
