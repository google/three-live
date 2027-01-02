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

package com.google.threelive.robotics

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.DoubleBuffer
import org.json.JSONArray
import org.json.JSONObject

/**
 * Low-level JNI bridge to the shared Rust `three-live-robotics-core` library (`libthree_live_robotics.so`).
 * All kinematics, limit clamping, mimic resolution, and frame math execute in Rust.
 */
object ThreeLiveRoboticsNative {
  const val EXPECTED_ABI_VERSION: Int = 3
  const val OK: Int = 0
  const val TRS_STRIDE: Int = 7

  @Volatile private var loaded: Boolean = false
  @Volatile private var loadError: Throwable? = null

  init {
    try {
      System.loadLibrary("three_live_robotics")
      val abi = nativeAbiVersion()
      if (abi == EXPECTED_ABI_VERSION) {
        loaded = true
      } else {
        loadError = IllegalStateException(
          "three_live_robotics ABI mismatch: expected $EXPECTED_ABI_VERSION, got $abi"
        )
      }
    } catch (t: Throwable) {
      loadError = t
    }
  }

  val isAvailable: Boolean
    get() = loaded

  val unavailableReason: Throwable?
    get() = loadError

  @JvmStatic external fun nativeAbiVersion(): Int

  @JvmStatic external fun nativeCreate(data: ByteArray, errOut: Array<String?>): Long

  @JvmStatic external fun nativeDestroy(handle: Long): Int

  @JvmStatic external fun nativeLayout(handle: Long, outLayout: IntArray): Int

  @JvmStatic external fun nativeMetadataJson(handle: Long): String?

  @JvmStatic external fun nativeSolve(handle: Long, buffer: ByteBuffer, doubleCount: Int): Int

  @JvmStatic
  external fun nativeRecordingCreate(
    modelHandle: Long,
    data: ByteArray,
    errOut: Array<String?>,
  ): Long

  @JvmStatic
  external fun nativeRecordingCreateFromGlb(
    modelHandle: Long,
    glbData: ByteArray,
    errOut: Array<String?>,
  ): Long

  @JvmStatic external fun nativeRecordingDestroy(recHandle: Long): Int

  @JvmStatic external fun nativeRecordingMetadataJson(recHandle: Long): String?

  @JvmStatic
  external fun nativeRecordingSample(
    modelHandle: Long,
    recHandle: Long,
    tNs: Long,
    buffer: ByteBuffer?,
    doubleCount: Int,
    outTrackStatus: ByteArray?,
    outGapInfo: LongArray,
  ): Int
}

data class RobotMimicSpec(
  val joint: String,
  val multiplier: Double,
  val offset: Double,
)

data class RobotRootMeta(
  val id: String,
  val nodeIndex: Int,
  val sourceFormat: String?,
  val sourceFrame: String?,
)

data class RobotJointMeta(
  val id: String,
  val robotId: String,
  val nodeIndex: Int,
  val linkSemanticId: String,
  val kind: String,
  val axis: DoubleArray,
  val lower: Double?,
  val upper: Double?,
  val defaultValue: Double,
  val mimic: RobotMimicSpec?,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is RobotJointMeta) return false
    return id == other.id &&
      robotId == other.robotId &&
      nodeIndex == other.nodeIndex &&
      linkSemanticId == other.linkSemanticId &&
      kind == other.kind &&
      axis.contentEquals(other.axis) &&
      lower == other.lower &&
      upper == other.upper &&
      defaultValue == other.defaultValue &&
      mimic == other.mimic
  }

  override fun hashCode(): Int {
    var result = id.hashCode()
    result = 31 * result + robotId.hashCode()
    result = 31 * result + nodeIndex
    result = 31 * result + linkSemanticId.hashCode()
    result = 31 * result + kind.hashCode()
    result = 31 * result + axis.contentHashCode()
    result = 31 * result + (lower?.hashCode() ?: 0)
    result = 31 * result + (upper?.hashCode() ?: 0)
    result = 31 * result + defaultValue.hashCode()
    result = 31 * result + (mimic?.hashCode() ?: 0)
    return result
  }
}

data class RobotMovableNodeMeta(
  val nodeIndex: Int,
  val jointIndex: Int,
  val jointId: String,
  val robotId: String,
  val linkSemanticId: String,
)

data class RobotLinkMeta(
  val nodeIndex: Int,
  val semanticId: String,
  val robotId: String,
  val parentNodeIndex: Int?,
  val jointIndex: Int?,
)

data class RobotFrameMeta(
  val id: String,
  val robotId: String,
  val linkSemanticId: String,
  val nodeIndex: Int?,
)

data class RobotMetadata(
  val schemaVersion: Int,
  val robots: List<RobotRootMeta>,
  val joints: List<RobotJointMeta>,
  val movableNodes: List<RobotMovableNodeMeta>,
  val links: List<RobotLinkMeta>,
  val frames: List<RobotFrameMeta>,
)

data class RobotPose(
  val translation: DoubleArray,
  val rotation: DoubleArray,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is RobotPose) return false
    return translation.contentEquals(other.translation) &&
      rotation.contentEquals(other.rotation)
  }

  override fun hashCode(): Int {
    var result = translation.contentHashCode()
    result = 31 * result + rotation.contentHashCode()
    return result
  }
}

/**
 * Owns a native Rust `RobotModel` handle and a single reused direct `ByteBuffer` for zero-allocation
 * per-frame FK evaluation via JNI.
 */
class ThreeLiveRoboticsModel private constructor(
  private var handle: Long,
  val metadata: RobotMetadata,
  val jointCount: Int,
  val movableNodeCount: Int,
  val linkCount: Int,
  val frameCount: Int,
  val resolvedJointsOffset: Int,
  val movableLocalTrsOffset: Int,
  val linkWorldTrsOffset: Int,
  val frameWorldTrsOffset: Int,
  val totalDoubles: Int,
) : AutoCloseable {
  val robotCount: Int = metadata.robots.size
  val rootLocalTrsOffset: Int = totalDoubles
  val recordingBufferDoubles: Int = totalDoubles + robotCount * ThreeLiveRoboticsNative.TRS_STRIDE

  private var directBufferDoubles: Int = maxOf(recordingBufferDoubles, 1)
  private var directBytes: ByteBuffer =
    ByteBuffer.allocateDirect(directBufferDoubles * 8).order(ByteOrder.nativeOrder())
  private var doubles: DoubleBuffer = directBytes.asDoubleBuffer()
  @Volatile private var closed = false

  private fun ensureRecordingBufferCapacity(requiredDoubles: Long) {
    require(requiredDoubles <= Int.MAX_VALUE / 8L) {
      "Robotics recording buffer size overflow ($requiredDoubles doubles)"
    }
    val req = requiredDoubles.toInt()
    if (req <= directBufferDoubles) return
    val newCap = maxOf(req, 1)
    directBytes = ByteBuffer.allocateDirect(newCap * 8).order(ByteOrder.nativeOrder())
    doubles = directBytes.asDoubleBuffer()
    directBufferDoubles = newCap
  }

  val movableNodeIndices: IntArray = IntArray(movableNodeCount) { metadata.movableNodes[it].nodeIndex }
  val robotRootNodeIndices: IntArray = IntArray(robotCount) { metadata.robots[it].nodeIndex }

  internal val isClosed: Boolean
    get() = closed

  @Synchronized
  internal fun createRecordingHandle(tlrecBytes: ByteArray): Long {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    val errOut = arrayOfNulls<String>(1)
    val recHandle = ThreeLiveRoboticsNative.nativeRecordingCreate(handle, tlrecBytes, errOut)
    if (recHandle <= 0L) {
      throw IllegalArgumentException(
        "Failed to load robotics recording (code $recHandle): ${errOut[0] ?: "unknown error"}"
      )
    }
    return recHandle
  }

  @Synchronized
  internal fun createEmbeddedRecordingHandleOrNull(glbBytes: ByteArray): Long? {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    val errOut = arrayOfNulls<String>(1)
    val recHandle = ThreeLiveRoboticsNative.nativeRecordingCreateFromGlb(handle, glbBytes, errOut)
    if (recHandle == 0L) return null
    if (recHandle < 0L) {
      throw IllegalArgumentException(
        "Failed to load embedded robotics recording (code $recHandle): ${errOut[0] ?: "unknown error"}"
      )
    }
    return recHandle
  }

  @Synchronized
  internal fun sampleRecordingAtomic(
    recHandle: Long,
    timeNs: Long,
    outTrackStatus: ByteArray,
    outGapInfo: LongArray,
    outCombinedLocalTrs: DoubleArray,
    outResolvedJoints: DoubleArray,
    objectCount: Int = 0,
  ) {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    val safeObjCount = maxOf(objectCount, 0).toLong()
    val objectDoublesLong = safeObjCount * ThreeLiveRoboticsNative.TRS_STRIDE
    val neededDoublesLong = recordingBufferDoubles.toLong() + objectDoublesLong
    ensureRecordingBufferCapacity(neededDoublesLong)
    val objectDoubles = objectDoublesLong.toInt()
    val neededDoubles = neededDoublesLong.toInt()
    val status = ThreeLiveRoboticsNative.nativeRecordingSample(
      handle,
      recHandle,
      timeNs,
      directBytes,
      neededDoubles,
      outTrackStatus,
      outGapInfo,
    )
    if (status != ThreeLiveRoboticsNative.OK) {
      throw IllegalStateException("three_live_robotics_recording_sample failed with status $status")
    }
    val rootDoubles = robotCount * ThreeLiveRoboticsNative.TRS_STRIDE
    val movableDoubles = movableNodeCount * ThreeLiveRoboticsNative.TRS_STRIDE
    require(outCombinedLocalTrs.size >= rootDoubles + movableDoubles + objectDoubles) {
      "outCombinedLocalTrs length ${outCombinedLocalTrs.size} < ${rootDoubles + movableDoubles + objectDoubles}"
    }
    require(outResolvedJoints.size >= jointCount) {
      "outResolvedJoints length ${outResolvedJoints.size} < $jointCount"
    }
    for (i in 0 until rootDoubles) {
      outCombinedLocalTrs[i] = doubles.get(rootLocalTrsOffset + i)
    }
    for (i in 0 until movableDoubles) {
      outCombinedLocalTrs[rootDoubles + i] = doubles.get(movableLocalTrsOffset + i)
    }
    for (i in 0 until objectDoubles) {
      outCombinedLocalTrs[rootDoubles + movableDoubles + i] = doubles.get(recordingBufferDoubles + i)
    }
    for (i in 0 until jointCount) {
      outResolvedJoints[i] = doubles.get(resolvedJointsOffset + i)
    }
  }

  @Synchronized
  fun copyRootLocalTrsInto(dest: DoubleArray, destOffset: Int = 0): Int {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    val count = robotCount * ThreeLiveRoboticsNative.TRS_STRIDE
    require(destOffset >= 0 && destOffset <= dest.size && count <= dest.size - destOffset) {
      "dest range [$destOffset, +$count) out of bounds (${dest.size})"
    }
    for (i in 0 until count) {
      dest[destOffset + i] = doubles.get(rootLocalTrsOffset + i)
    }
    return count
  }

  @Synchronized
  fun copyRootLocalTrs(): DoubleArray {
    val out = DoubleArray(robotCount * ThreeLiveRoboticsNative.TRS_STRIDE)
    copyRootLocalTrsInto(out)
    return out
  }

  @Synchronized
  fun copyMovableLocalTrsInto(dest: DoubleArray, destOffset: Int): Int {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    val count = movableNodeCount * ThreeLiveRoboticsNative.TRS_STRIDE
    require(destOffset >= 0 && destOffset <= dest.size && count <= dest.size - destOffset) {
      "dest range [$destOffset, +$count) out of bounds (${dest.size})"
    }
    for (i in 0 until count) {
      dest[destOffset + i] = doubles.get(movableLocalTrsOffset + i)
    }
    return count
  }

  fun defaultJointValues(): DoubleArray = DoubleArray(jointCount) { metadata.joints[it].defaultValue }

  /**
   * Evaluates forward kinematics for [jointValues] inside the shared Rust core.
   * After returning, read results via [resolvedJoint], [copyMovableLocalTrs], [linkWorldPose],
   * and [frameWorldPose].
   */
  @Synchronized
  fun solve(jointValues: DoubleArray) {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    require(jointValues.size == jointCount) {
      "Expected $jointCount joint values, got ${jointValues.size}"
    }
    for (i in 0 until jointCount) {
      doubles.put(i, jointValues[i])
    }
    val status = ThreeLiveRoboticsNative.nativeSolve(handle, directBytes, totalDoubles)
    if (status != ThreeLiveRoboticsNative.OK) {
      throw IllegalStateException("three_live_robotics_solve failed with status $status")
    }
  }

  @Synchronized
  fun resolvedJoint(index: Int): Double {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    require(index in 0 until jointCount) { "joint index $index out of range 0..<$jointCount" }
    return doubles.get(resolvedJointsOffset + index)
  }

  @Synchronized
  fun resolvedJointsCopy(): DoubleArray {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    return DoubleArray(jointCount) { doubles.get(resolvedJointsOffset + it) }
  }

  /**
   * Copies `[tx, ty, tz, qx, qy, qz, qw] * movableNodeCount` into [dest], which must have length
   * at least `movableNodeCount * 7`.
   */
  @Synchronized
  fun copyMovableLocalTrsInto(dest: DoubleArray): Int {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    val count = movableNodeCount * ThreeLiveRoboticsNative.TRS_STRIDE
    require(dest.size >= count) { "dest size ${dest.size} < required $count" }
    for (i in 0 until count) {
      dest[i] = doubles.get(movableLocalTrsOffset + i)
    }
    return count
  }

  /** Returns a freshly copied `[tx, ty, tz, qx, qy, qz, qw] * movableNodeCount` array. */
  @Synchronized
  fun copyMovableLocalTrs(): DoubleArray {
    val out = DoubleArray(movableNodeCount * ThreeLiveRoboticsNative.TRS_STRIDE)
    copyMovableLocalTrsInto(out)
    return out
  }

  @Synchronized
  fun linkWorldPose(linkIndex: Int): RobotPose {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    require(linkIndex in 0 until linkCount) { "link index $linkIndex out of range 0..<$linkCount" }
    val base = linkWorldTrsOffset + linkIndex * ThreeLiveRoboticsNative.TRS_STRIDE
    return RobotPose(
      translation = doubleArrayOf(doubles.get(base), doubles.get(base + 1), doubles.get(base + 2)),
      rotation = doubleArrayOf(
        doubles.get(base + 3),
        doubles.get(base + 4),
        doubles.get(base + 5),
        doubles.get(base + 6),
      ),
    )
  }

  @Synchronized
  fun frameWorldPose(frameIndex: Int): RobotPose {
    check(!closed) { "ThreeLiveRoboticsModel is closed" }
    require(frameIndex in 0 until frameCount) { "frame index $frameIndex out of range 0..<$frameCount" }
    val base = frameWorldTrsOffset + frameIndex * ThreeLiveRoboticsNative.TRS_STRIDE
    return RobotPose(
      translation = doubleArrayOf(doubles.get(base), doubles.get(base + 1), doubles.get(base + 2)),
      rotation = doubleArrayOf(
        doubles.get(base + 3),
        doubles.get(base + 4),
        doubles.get(base + 5),
        doubles.get(base + 6),
      ),
    )
  }

  @Synchronized
  override fun close() {
    if (!closed && handle > 0L) {
      closed = true
      val h = handle
      handle = 0L
      ThreeLiveRoboticsNative.nativeDestroy(h)
    }
  }

  companion object {
    @JvmStatic
    fun fromBytes(glbOrGltfJsonBytes: ByteArray): ThreeLiveRoboticsModel {
      if (!ThreeLiveRoboticsNative.isAvailable) {
        throw IllegalStateException(
          "libthree_live_robotics.so is not available",
          ThreeLiveRoboticsNative.unavailableReason,
        )
      }
      val errOut = arrayOfNulls<String>(1)
      val handle = ThreeLiveRoboticsNative.nativeCreate(glbOrGltfJsonBytes, errOut)
      if (handle <= 0L) {
        throw IllegalArgumentException(
          "Failed to load robotics model (code $handle): ${errOut[0] ?: "unknown error"}"
        )
      }
      try {
        val layout = IntArray(8)
        val total = ThreeLiveRoboticsNative.nativeLayout(handle, layout)
        if (total < 0) {
          throw IllegalStateException("nativeLayout failed with status $total")
        }
        val metaJson = ThreeLiveRoboticsNative.nativeMetadataJson(handle)
          ?: throw IllegalStateException("nativeMetadataJson returned null")
        val metadata = parseMetadata(metaJson)
        return ThreeLiveRoboticsModel(
          handle = handle,
          metadata = metadata,
          jointCount = layout[0],
          movableNodeCount = layout[1],
          linkCount = layout[2],
          frameCount = layout[3],
          resolvedJointsOffset = layout[4],
          movableLocalTrsOffset = layout[5],
          linkWorldTrsOffset = layout[6],
          frameWorldTrsOffset = layout[7],
          totalDoubles = total,
        )
      } catch (t: Throwable) {
        ThreeLiveRoboticsNative.nativeDestroy(handle)
        throw t
      }
    }

    private fun parseVec3(arr: JSONArray): DoubleArray =
      doubleArrayOf(arr.getDouble(0), arr.getDouble(1), arr.getDouble(2))

    private fun optNullableDouble(obj: JSONObject, key: String): Double? =
      if (obj.has(key) && !obj.isNull(key)) obj.getDouble(key) else null

    private fun optNullableInt(obj: JSONObject, key: String): Int? =
      if (obj.has(key) && !obj.isNull(key)) obj.getInt(key) else null

    private fun optNullableString(obj: JSONObject, key: String): String? =
      if (obj.has(key) && !obj.isNull(key)) obj.getString(key) else null

    internal fun parseMetadata(jsonStr: String): RobotMetadata {
      val root = JSONObject(jsonStr)
      val robotsArr = root.getJSONArray("robots")
      val robots = List(robotsArr.length()) { i ->
        val o = robotsArr.getJSONObject(i)
        RobotRootMeta(
          id = o.getString("id"),
          nodeIndex = o.getInt("nodeIndex"),
          sourceFormat = optNullableString(o, "sourceFormat"),
          sourceFrame = optNullableString(o, "sourceFrame"),
        )
      }
      val jointsArr = root.getJSONArray("joints")
      val joints = List(jointsArr.length()) { i ->
        val o = jointsArr.getJSONObject(i)
        val mimicObj = if (o.has("mimic") && !o.isNull("mimic")) o.getJSONObject("mimic") else null
        RobotJointMeta(
          id = o.getString("id"),
          robotId = o.getString("robotId"),
          nodeIndex = o.getInt("nodeIndex"),
          linkSemanticId = o.getString("linkSemanticId"),
          kind = o.getString("kind"),
          axis = parseVec3(o.getJSONArray("axis")),
          lower = optNullableDouble(o, "lower"),
          upper = optNullableDouble(o, "upper"),
          defaultValue = o.getDouble("defaultValue"),
          mimic = mimicObj?.let {
            RobotMimicSpec(
              joint = it.getString("joint"),
              multiplier = it.getDouble("multiplier"),
              offset = it.getDouble("offset"),
            )
          },
        )
      }
      val movArr = root.getJSONArray("movableNodes")
      val movableNodes = List(movArr.length()) { i ->
        val o = movArr.getJSONObject(i)
        RobotMovableNodeMeta(
          nodeIndex = o.getInt("nodeIndex"),
          jointIndex = o.getInt("jointIndex"),
          jointId = o.getString("jointId"),
          robotId = o.getString("robotId"),
          linkSemanticId = o.getString("linkSemanticId"),
        )
      }
      val linksArr = root.getJSONArray("links")
      val links = List(linksArr.length()) { i ->
        val o = linksArr.getJSONObject(i)
        RobotLinkMeta(
          nodeIndex = o.getInt("nodeIndex"),
          semanticId = o.getString("semanticId"),
          robotId = o.getString("robotId"),
          parentNodeIndex = optNullableInt(o, "parentNodeIndex"),
          jointIndex = optNullableInt(o, "jointIndex"),
        )
      }
      val framesArr = root.getJSONArray("frames")
      val frames = List(framesArr.length()) { i ->
        val o = framesArr.getJSONObject(i)
        RobotFrameMeta(
          id = o.getString("id"),
          robotId = o.getString("robotId"),
          linkSemanticId = o.getString("linkSemanticId"),
          nodeIndex = optNullableInt(o, "nodeIndex"),
        )
      }
      return RobotMetadata(
        schemaVersion = root.getInt("schemaVersion"),
        robots = robots,
        joints = joints,
        movableNodes = movableNodes,
        links = links,
        frames = frames,
      )
    }
  }
}
