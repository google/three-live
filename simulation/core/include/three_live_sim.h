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

/**
 * C interface of the simulation package's core. EXPERIMENTAL: it may change until the first
 * release, and THREE_LIVE_SIM_VERSION changes with it.
 *
 * The caller owns the shared buffer and passes it on every call; the library never keeps its
 * address. A scene may be used from any thread, but only one at a time. Functions that return a
 * status return 0 or a count when they work, and a negative THREE_LIVE_SIM_ERR_* when they don't.
 */
#ifndef THREE_LIVE_SIM_H_
#define THREE_LIVE_SIM_H_

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define THREE_LIVE_SIM_VERSION 1

#define THREE_LIVE_SIM_ERR_HANDLE (-1)   /* Disposed, or never valid. */
#define THREE_LIVE_SIM_ERR_ARGUMENT (-2) /* A missing or small buffer, or malformed input. */
#define THREE_LIVE_SIM_ERR_PANIC (-3)    /* The scene is no longer usable. */
#define THREE_LIVE_SIM_ERR_BUSY (-4)     /* Another thread is using the scene. */

/*
 * The buffer holds doubles: a header, `capacity` entities, 256 events, and 256 commands.
 */
#define THREE_LIVE_SIM_HEADER_LEN 32
#define THREE_LIVE_SIM_ENTITY_LEN 12
#define THREE_LIVE_SIM_EVENT_LEN 8
#define THREE_LIVE_SIM_COMMAND_LEN 8
#define THREE_LIVE_SIM_POSE_LEN 12

/* Header, written by the caller before a tick. A tick clears the last two. */
#define THREE_LIVE_SIM_MOVE_X 0
#define THREE_LIVE_SIM_MOVE_Z 1
#define THREE_LIVE_SIM_JUMP 2
#define THREE_LIVE_SIM_COMMAND_COUNT 3
/* Header, written by a tick. */
#define THREE_LIVE_SIM_TICK 16
#define THREE_LIVE_SIM_SLOT_COUNT 17 /* Entity records in use, including empty ones. */
#define THREE_LIVE_SIM_EVENT_COUNT 18
#define THREE_LIVE_SIM_EVENTS_DROPPED 19
#define THREE_LIVE_SIM_CHARACTER 20 /* Entity id, or 0. */
#define THREE_LIVE_SIM_GROUNDED 21
#define THREE_LIVE_SIM_COMMANDS_REJECTED 22
#define THREE_LIVE_SIM_SLOWED 23 /* Seconds of real time given up. */

/* Entity: id (0 if empty), prefab index, position xyz, rotation xyzw, velocity xyz. */

/* Event: kind, entity, other entity or 0, position xyz, amount, unused. */
#define THREE_LIVE_SIM_EVENT_JUMP 1
#define THREE_LIVE_SIM_EVENT_LAND 2    /* amount: fall speed */
#define THREE_LIVE_SIM_EVENT_ENTER 5   /* entity: the trigger */
#define THREE_LIVE_SIM_EVENT_EXIT 6    /* entity: the trigger */
#define THREE_LIVE_SIM_EVENT_FELL 8    /* below the scene's fallHeight */
#define THREE_LIVE_SIM_EVENT_SPAWNED 9 /* amount: the command's token */

/* Command: kind, entity id (or prefab index to spawn), xyz, token, two unused. */
#define THREE_LIVE_SIM_COMMAND_SPAWN 1
#define THREE_LIVE_SIM_COMMAND_REMOVE 2
#define THREE_LIVE_SIM_COMMAND_PLACE 3
#define THREE_LIVE_SIM_COMMAND_SET_VELOCITY 4

/** Returns THREE_LIVE_SIM_VERSION of the linked library. Check it first. */
uint32_t three_live_sim_version(void);

/**
 * Loads a scene from UTF-8 JSON (simulation/README.md). Returns a handle, or a negative error
 * after writing what is wrong to `message`, which may be null.
 */
int64_t three_live_sim_create(const uint8_t* json, size_t len, uint8_t* message,
                              size_t message_cap);

/** Number of doubles the buffer must hold. */
int32_t three_live_sim_buffer_len(int64_t handle);

/** Adds real time in seconds and returns how many ticks to run now, at most `most`. */
int32_t three_live_sim_advance(int64_t handle, double dt, uint32_t most);

/** Runs one tick. */
int32_t three_live_sim_tick(int64_t handle, double* data, size_t len);

/**
 * Writes where to draw each slot now, between the last two ticks, and returns the number of
 * slots. Each is 12 floats: prefab index + 1 (0 if empty), a number that changes when the slot is
 * reused, position xyz, rotation xyzw, scale xyz.
 */
int32_t three_live_sim_pose(int64_t handle, float* out, size_t len);

/** Puts everything back where it started, and fills the buffer. */
int32_t three_live_sim_reset(int64_t handle, double* data, size_t len);

/** Keeps a copy of the current state, or goes back to it. */
int32_t three_live_sim_save(int64_t handle);
int32_t three_live_sim_restore(int64_t handle, double* data, size_t len);

/** The scene's next random number, from 0 up to but not including 1. */
double three_live_sim_random(int64_t handle);

/**
 * sin, cos, tan, asin, acos, atan, atan2, exp, log, pow (0 to 9), with the same results on every
 * platform.
 */
double three_live_sim_math(uint32_t function, double a, double b);

/**
 * Answers `{"get": "entities"}`, `{"get": "reach", "target": "<name>"}`, or `{"get": "hash"}`
 * with JSON. Returns its length; if that is more than `cap`, call again with more room.
 */
int32_t three_live_sim_inspect(int64_t handle, const uint8_t* request, size_t len, uint8_t* out,
                               size_t cap);

/**
 * The same operations as a table, for script engines that bind functions by name. The format is
 * that of three_live_kernels.h, version 1.
 */
const void* three_live_sim_kernel_table(size_t* count);
uint32_t three_live_sim_kernel_abi_version(void);
void three_live_sim_kernel_free(uint8_t* data, size_t capacity);

/** Frees a scene. Later calls with its handle do nothing. */
int32_t three_live_sim_dispose(int64_t handle);

#ifdef __cplusplus
}
#endif

#endif /* THREE_LIVE_SIM_H_ */
