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

package com.google.threelive

import dalvik.annotation.optimization.CriticalNative
import java.lang.ref.PhantomReference
import java.lang.ref.ReferenceQueue
import java.nio.ByteBuffer
import java.util.Collections

/**
 * A scene simulated by the shared Rust core (`compiler/src/sim_core`): rigid bodies, joints,
 * character movement, the follow camera, and trigger zones.
 *
 * Meant for Three-Live's own libraries; apps use `XRSimWorld`. All numbers are exchanged through
 * [buffer], a list of doubles made of a header, one record per body, and the events of the latest
 * step. The constants below give the position of each field and match `compiler/src/sim_core/ffi.rs`.
 * [step] is the only call needed per frame. Not thread-safe.
 */
class ThreeLiveNativeSim
private constructor(
  private var handle: Long,
  /** Number of bodies, in the order they were given to [create]. */
  val bodyCount: Int,
  private val bufferLength: Int,
) {
  /** The shared doubles. The host may write the fields marked "in" at any time between calls. */
  val buffer: ByteBuffer = ThreeLiveNativeLayer.allocateDoubles(bufferLength)

  private val cleanup = Cleanup(this, handle)

  init {
    reset()
    put(HEAD_Y, 1.6)
    put(HEAD_QW, 1.0)
    put(RIGID_BODIES_ENABLED, 1.0)
  }

  /** Reads the double at [index]. */
  fun get(index: Int): Double = buffer.getDouble(index shl 3)

  /** Writes the double at [index]. */
  fun put(index: Int, value: Double) {
    buffer.putDouble(index shl 3, value)
  }

  /** Index of the first double of body [index]. */
  fun bodyAt(index: Int): Int = HEADER_LENGTH + index * BODY_LENGTH

  /** Index of the first double of event [index]. */
  fun eventAt(index: Int): Int = HEADER_LENGTH + bodyCount * BODY_LENGTH + index * EVENT_LENGTH

  /** Advances by [dtSeconds] of real time. Returns the number of events, or a negative error. */
  fun step(dtSeconds: Double): Int = nativeStep(handle, dtSeconds, buffer, bufferLength)

  /** Puts everything back where it started. Returns 0, or a negative error. */
  fun reset(): Int = nativeReset(handle, buffer, bufferLength)

  /** Applies settings: `{characterMode, characterCamera, characterSpeed, characterJump}`. */
  fun configure(json: String): Int = nativeConfigure(handle, json.toByteArray())

  /** Updates the camera fields after a setting or the character's position changed. */
  fun updateCamera(): Int = nativeUpdateCamera(handle, buffer, bufferLength)

  /** Pushes body [index] by an impulse in newton-seconds. Returns whether it can be pushed. */
  fun impulse(index: Int, x: Double, y: Double, z: Double): Boolean =
    nativeImpulse(handle, buffer, bufferLength, index, x, y, z) == 1

  /**
   * Frees the native memory now. Later calls do nothing and return
   * [ThreeLiveNativeLayer.ERR_HANDLE]. Otherwise it is freed some time after this object is no
   * longer used.
   */
  fun dispose() {
    cleanup.run()
    handle = 0
  }

  /** Frees a world whose [ThreeLiveNativeSim] was garbage collected. */
  private class Cleanup(owner: ThreeLiveNativeSim, private val handle: Long) :
    PhantomReference<ThreeLiveNativeSim>(owner, collected) {
    init {
      pending.add(this)
    }

    fun run() {
      if (pending.remove(this)) nativeDispose(handle)
    }
  }

  companion object {
    /** Version of the buffer layout these constants describe. */
    private const val LAYOUT_VERSION = 1L

    const val HEADER_LENGTH: Int = 32
    const val BODY_LENGTH: Int = 40
    const val EVENT_LENGTH: Int = 8

    // Header, in.
    const val MOVE_X: Int = 0
    const val MOVE_Z: Int = 1
    const val SPRINT: Int = 2
    const val JUMP: Int = 3
    const val HEAD_X: Int = 4
    const val HEAD_Y: Int = 5
    const val HEAD_Z: Int = 6
    const val HEAD_QX: Int = 7
    const val HEAD_QY: Int = 8
    const val HEAD_QZ: Int = 9
    const val HEAD_QW: Int = 10
    const val XR_ACTIVE: Int = 11
    const val RIGID_BODIES_ENABLED: Int = 12
    // Header, out.
    const val TIME_MS: Int = 16
    /** Index of the controlled character, or -1. */
    const val CHARACTER: Int = 17
    /** 0 for none, 1 for third person, 2 for first person, 3 for top down. */
    const val CAMERA_MODE: Int = 20
    const val CAMERA_TARGET: Int = 21
    const val CAMERA_PHI: Int = 24
    const val CAMERA_DISTANCE: Int = 25
    const val CAMERA_THETA: Int = 26
    const val GROUNDED: Int = 27
    const val FALL_VELOCITY: Int = 28
    const val ACCUMULATOR: Int = 29
    const val CLIP: Int = 30
    const val CAMERA_ENGAGED: Int = 31

    // Body, in and out.
    const val POS: Int = 0
    const val YAW: Int = 3
    const val ROT: Int = 4
    const val VEL: Int = 8
    const val HIDDEN: Int = 11
    // Body, out.
    const val VIEW_HIDDEN: Int = 12
    const val WORLD_QUAT: Int = 13
    const val SLEEPING: Int = 17
    const val SLEEP_TICKS: Int = 18
    const val ANGULAR_VEL: Int = 19
    const val HAS_STATE: Int = 22
    const val HAS_JOINT: Int = 23
    const val JOINT_TARGET_ANCHOR: Int = 24
    const val JOINT_WORLD_ANCHOR: Int = 27
    const val JOINT_REST_LENGTH: Int = 30
    const val JOINT_ANGLE: Int = 31
    const val JOINT_OMEGA: Int = 32
    const val JOINT_SLIDE_POS: Int = 33
    const val JOINT_SLIDE_VEL: Int = 34
    const val JOINT_OMEGA_VEC: Int = 35

    // Event.
    const val EVENT_KIND: Int = 0
    const val EVENT_BODY: Int = 1
    /** The other body, or -1 for the ground or none, or -2 for the person in the headset. */
    const val EVENT_OTHER: Int = 2
    const val EVENT_VECTOR: Int = 3
    const val EVENT_AMOUNT: Int = 6
    const val EVENT_TIME_MS: Int = 7

    const val KIND_JUMP: Int = 1
    const val KIND_LAND: Int = 2
    const val KIND_COLLISION: Int = 3
    const val KIND_SLEEP: Int = 4
    const val KIND_ZONE_ENTER: Int = 5
    const val KIND_ZONE_EXIT: Int = 6
    const val KIND_CLIP: Int = 7

    private val collected = ReferenceQueue<ThreeLiveNativeSim>()
    private val pending: MutableSet<Cleanup> = Collections.synchronizedSet(HashSet())

    /** Whether the native library is loaded and uses the layout described here. */
    @JvmStatic
    val isAvailable: Boolean by lazy {
      ThreeLiveNativeLayer.isAvailable && nativeLayoutVersion() == LAYOUT_VERSION
    }

    /**
     * Loads a scene of [bodyCount] bodies described as
     * `{"floorY": n, "bodies": [{"name", "xr", "pos", "quat", "center", "half"}]}`. Returns `null`
     * when it can't run here: the library is unavailable, the description is malformed, or the
     * scene uses a frozen feature (`agent`, `integrity`, `spawner`, or `objective`).
     */
    @JvmStatic
    fun create(json: String, bodyCount: Int): ThreeLiveNativeSim? {
      if (!isAvailable) return null
      while (true) (collected.poll() as? Cleanup)?.run() ?: break
      val handle = nativeCreate(json.toByteArray())
      if (handle <= 0) return null
      val length = nativeBufferLength(handle)
      if (length < HEADER_LENGTH + bodyCount * BODY_LENGTH) {
        nativeDispose(handle)
        return null
      }
      return ThreeLiveNativeSim(handle, bodyCount, length)
    }

    @JvmStatic @CriticalNative external fun nativeLayoutVersion(): Long

    @JvmStatic external fun nativeCreate(json: ByteArray): Long

    @JvmStatic external fun nativeBufferLength(handle: Long): Int

    @JvmStatic external fun nativeConfigure(handle: Long, json: ByteArray): Int

    @JvmStatic
    external fun nativeStep(handle: Long, dt: Double, buffer: ByteBuffer, length: Int): Int

    @JvmStatic external fun nativeReset(handle: Long, buffer: ByteBuffer, length: Int): Int

    @JvmStatic external fun nativeUpdateCamera(handle: Long, buffer: ByteBuffer, length: Int): Int

    @JvmStatic
    external fun nativeImpulse(
      handle: Long,
      buffer: ByteBuffer,
      length: Int,
      body: Int,
      x: Double,
      y: Double,
      z: Double,
    ): Int

    @JvmStatic external fun nativeDispose(handle: Long): Int
  }
}
