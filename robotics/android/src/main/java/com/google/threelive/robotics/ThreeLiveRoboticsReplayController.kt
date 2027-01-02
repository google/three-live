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

import com.google.threelive.XRLiveRuntimeSession
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.math.floor
import org.json.JSONArray
import org.json.JSONObject

enum class RobotTrackStatus(val code: Int) {
  VALID(0),
  GAP(1),
  NO_DATA(2),
  UNTRACKED(3);

  companion object {
    fun fromCode(code: Int): RobotTrackStatus = when (code) {
      0 -> VALID
      1 -> GAP
      2 -> NO_DATA
      else -> UNTRACKED
    }
  }
}

enum class RobotReplayOverallStatus(val code: Long) {
  VALID(0L),
  PARTIAL_GAP(1L),
  ALL_GAP(2L),
  NO_DATA(3L);

  companion object {
    fun fromCode(code: Long): RobotReplayOverallStatus = when (code) {
      0L -> VALID
      1L -> PARTIAL_GAP
      2L -> ALL_GAP
      else -> NO_DATA
    }
  }
}

enum class RobotTimelineGapKind {
  ALL,
  PARTIAL,
}

data class RobotTimelineGap(
  val startNs: Long,
  val endNs: Long,
  val kind: RobotTimelineGapKind,
)

data class RobotRecordingExtraMetadata(
  val taskId: String? = null,
  val taskInstruction: String? = null,
  val fixedFrame: String? = null,
  val originOffsetRos: DoubleArray? = null,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is RobotRecordingExtraMetadata) return false
    return taskId == other.taskId &&
      taskInstruction == other.taskInstruction &&
      fixedFrame == other.fixedFrame &&
      (originOffsetRos?.contentEquals(other.originOffsetRos) ?: (other.originOffsetRos == null))
  }

  override fun hashCode(): Int {
    var r = taskId?.hashCode() ?: 0
    r = 31 * r + (taskInstruction?.hashCode() ?: 0)
    r = 31 * r + (fixedFrame?.hashCode() ?: 0)
    r = 31 * r + (originOffsetRos?.contentHashCode() ?: 0)
    return r
  }
}

data class RobotBoundRecordingMetadata(
  val schemaVersion: Int,
  val sourceFormat: String,
  val startTimeNs: String?,
  val durationNs: Long,
  val metadata: RobotRecordingExtraMetadata,
  val boundJointIndices: List<Int>,
  val boundRobotIndices: List<Int>,
  val boundObjectNodeIndices: List<Int> = emptyList(),
  val boundObjectIds: List<String> = emptyList(),
  val boundObjectDefaultTrs: List<DoubleArray> = emptyList(),
  val ignoredMimicJointIds: List<String>,
  val unmatchedJointIds: List<String>,
  val unmatchedRobotIds: List<String>,
  val unmatchedObjectIds: List<String> = emptyList(),
  val timelineGaps: List<RobotTimelineGap>,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is RobotBoundRecordingMetadata) return false
    return schemaVersion == other.schemaVersion &&
      sourceFormat == other.sourceFormat &&
      startTimeNs == other.startTimeNs &&
      durationNs == other.durationNs &&
      metadata == other.metadata &&
      boundJointIndices == other.boundJointIndices &&
      boundRobotIndices == other.boundRobotIndices &&
      boundObjectNodeIndices == other.boundObjectNodeIndices &&
      boundObjectIds == other.boundObjectIds &&
      boundObjectDefaultTrs.size == other.boundObjectDefaultTrs.size &&
      boundObjectDefaultTrs.indices.all { boundObjectDefaultTrs[it].contentEquals(other.boundObjectDefaultTrs[it]) } &&
      ignoredMimicJointIds == other.ignoredMimicJointIds &&
      unmatchedJointIds == other.unmatchedJointIds &&
      unmatchedRobotIds == other.unmatchedRobotIds &&
      unmatchedObjectIds == other.unmatchedObjectIds &&
      timelineGaps == other.timelineGaps
  }

  override fun hashCode(): Int {
    var r = schemaVersion
    r = 31 * r + sourceFormat.hashCode()
    r = 31 * r + (startTimeNs?.hashCode() ?: 0)
    r = 31 * r + durationNs.hashCode()
    r = 31 * r + metadata.hashCode()
    r = 31 * r + boundJointIndices.hashCode()
    r = 31 * r + boundRobotIndices.hashCode()
    r = 31 * r + boundObjectNodeIndices.hashCode()
    r = 31 * r + boundObjectIds.hashCode()
    r = 31 * r + boundObjectDefaultTrs.fold(0) { acc, a -> 31 * acc + a.contentHashCode() }
    r = 31 * r + ignoredMimicJointIds.hashCode()
    r = 31 * r + unmatchedJointIds.hashCode()
    r = 31 * r + unmatchedRobotIds.hashCode()
    r = 31 * r + unmatchedObjectIds.hashCode()
    r = 31 * r + timelineGaps.hashCode()
    return r
  }
}

data class RobotReplayState(
  val playing: Boolean,
  val currentTimeNs: Long,
  val durationNs: Long,
  val speed: Double,
  val looping: Boolean,
  val overallStatus: RobotReplayOverallStatus,
  val activeGapStartNs: Long?,
  val activeGapEndNs: Long?,
  val jointStatuses: List<RobotTrackStatus>,
  val robotBaseStatuses: List<RobotTrackStatus>,
  val objectStatuses: List<RobotTrackStatus> = emptyList(),
  val resolvedJoints: DoubleArray,
  val metadata: RobotBoundRecordingMetadata,
) {
  val isInGap: Boolean
    get() = overallStatus != RobotReplayOverallStatus.VALID

  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is RobotReplayState) return false
    return playing == other.playing &&
      currentTimeNs == other.currentTimeNs &&
      durationNs == other.durationNs &&
      speed == other.speed &&
      looping == other.looping &&
      overallStatus == other.overallStatus &&
      activeGapStartNs == other.activeGapStartNs &&
      activeGapEndNs == other.activeGapEndNs &&
      jointStatuses == other.jointStatuses &&
      robotBaseStatuses == other.robotBaseStatuses &&
      objectStatuses == other.objectStatuses &&
      resolvedJoints.contentEquals(other.resolvedJoints) &&
      metadata == other.metadata
  }

  override fun hashCode(): Int {
    var r = playing.hashCode()
    r = 31 * r + currentTimeNs.hashCode()
    r = 31 * r + durationNs.hashCode()
    r = 31 * r + speed.hashCode()
    r = 31 * r + looping.hashCode()
    r = 31 * r + overallStatus.hashCode()
    r = 31 * r + (activeGapStartNs?.hashCode() ?: 0)
    r = 31 * r + (activeGapEndNs?.hashCode() ?: 0)
    r = 31 * r + jointStatuses.hashCode()
    r = 31 * r + robotBaseStatuses.hashCode()
    r = 31 * r + objectStatuses.hashCode()
    r = 31 * r + resolvedJoints.contentHashCode()
    r = 31 * r + metadata.hashCode()
    return r
  }
}

/**
 * Owns a native Rust `BoundRecording` handle bound to a [ThreeLiveRoboticsModel].
 */
class ThreeLiveRoboticsRecording private constructor(
  private var handle: Long,
  val metadata: RobotBoundRecordingMetadata,
) : AutoCloseable {
  @Volatile private var closed = false

  val durationNs: Long
    get() = metadata.durationNs

  @Synchronized
  internal fun nativeHandle(): Long {
    check(!closed && handle > 0L) { "ThreeLiveRoboticsRecording is closed" }
    return handle
  }

  @Synchronized
  override fun close() {
    if (!closed && handle > 0L) {
      closed = true
      val h = handle
      handle = 0L
      ThreeLiveRoboticsNative.nativeRecordingDestroy(h)
    }
  }

  companion object {
    @JvmStatic
    fun fromBytes(
      model: ThreeLiveRoboticsModel,
      tlrecBytes: ByteArray,
    ): ThreeLiveRoboticsRecording {
      val recHandle = model.createRecordingHandle(tlrecBytes)
      return fromHandle(recHandle)
    }

    @JvmStatic
    fun fromEmbeddedGlbOrNull(
      model: ThreeLiveRoboticsModel,
      glbBytes: ByteArray,
    ): ThreeLiveRoboticsRecording? {
      val recHandle = model.createEmbeddedRecordingHandleOrNull(glbBytes) ?: return null
      return fromHandle(recHandle)
    }

    private fun fromHandle(recHandle: Long): ThreeLiveRoboticsRecording {
      try {
        val metaJson = ThreeLiveRoboticsNative.nativeRecordingMetadataJson(recHandle)
          ?: throw IllegalStateException("nativeRecordingMetadataJson returned null")
        return ThreeLiveRoboticsRecording(recHandle, parseBoundMetadata(metaJson))
      } catch (t: Throwable) {
        ThreeLiveRoboticsNative.nativeRecordingDestroy(recHandle)
        throw t
      }
    }

    private fun optStringOrNull(obj: JSONObject, key: String): String? =
      if (obj.has(key) && !obj.isNull(key)) obj.getString(key) else null

    private fun parseIntList(arr: JSONArray?): List<Int> =
      if (arr == null) emptyList() else List(arr.length()) { arr.getInt(it) }

    private fun parseStringList(arr: JSONArray?): List<String> =
      if (arr == null) emptyList() else List(arr.length()) { arr.getString(it) }

    internal fun parseBoundMetadata(jsonStr: String): RobotBoundRecordingMetadata {
      val root = JSONObject(jsonStr)
      val metaObj = root.optJSONObject("metadata")
      val originArr = metaObj?.optJSONArray("originOffsetRos")
      val origin = if (originArr != null && originArr.length() == 3) {
        doubleArrayOf(originArr.getDouble(0), originArr.getDouble(1), originArr.getDouble(2))
      } else {
        null
      }
      val extra = RobotRecordingExtraMetadata(
        taskId = metaObj?.let { optStringOrNull(it, "taskId") },
        taskInstruction = metaObj?.let { optStringOrNull(it, "taskInstruction") },
        fixedFrame = metaObj?.let { optStringOrNull(it, "fixedFrame") },
        originOffsetRos = origin,
      )
      val gapsArr = root.optJSONArray("timelineGaps")
      val gaps = if (gapsArr == null) {
        emptyList()
      } else {
        List(gapsArr.length()) { i ->
          val g = gapsArr.getJSONObject(i)
          val kind = if (g.getString("kind") == "all") {
            RobotTimelineGapKind.ALL
          } else {
            RobotTimelineGapKind.PARTIAL
          }
          RobotTimelineGap(
            startNs = g.getLong("startNs"),
            endNs = g.getLong("endNs"),
            kind = kind,
          )
        }
      }
      val defTrsArr = root.optJSONArray("boundObjectDefaultTrs")
      val defTrs = if (defTrsArr == null) {
        emptyList()
      } else {
        List(defTrsArr.length()) { i ->
          val a = defTrsArr.getJSONArray(i)
          DoubleArray(a.length()) { j -> a.getDouble(j) }
        }
      }
      return RobotBoundRecordingMetadata(
        schemaVersion = root.getInt("schemaVersion"),
        sourceFormat = root.getString("sourceFormat"),
        startTimeNs = optStringOrNull(root, "startTimeNs"),
        durationNs = root.getLong("durationNs"),
        metadata = extra,
        boundJointIndices = parseIntList(root.optJSONArray("boundJointIndices")),
        boundRobotIndices = parseIntList(root.optJSONArray("boundRobotIndices")),
        boundObjectNodeIndices = parseIntList(root.optJSONArray("boundObjectNodeIndices")),
        boundObjectIds = parseStringList(root.optJSONArray("boundObjectIds")),
        boundObjectDefaultTrs = defTrs,
        ignoredMimicJointIds = parseStringList(root.optJSONArray("ignoredMimicJointIds")),
        unmatchedJointIds = parseStringList(root.optJSONArray("unmatchedJointIds")),
        unmatchedRobotIds = parseStringList(root.optJSONArray("unmatchedRobotIds")),
        unmatchedObjectIds = parseStringList(root.optJSONArray("unmatchedObjectIds")),
        timelineGaps = gaps,
      )
    }
  }
}

/**
 * Deterministic Android replay controller connecting the shared Rust recording sampler
 * ([ThreeLiveRoboticsRecording] + [ThreeLiveRoboticsModel]) to [XRLiveRuntimeSession]
 * (Filament / ARCore / SceneCore).
 *
 * Applies both robot base-root local TRS (for `/tf` mobile robots) and movable link local TRS
 * in a single batched `session.applyNodeLocalTransforms(...)` call per frame.
 */
class ThreeLiveRoboticsReplayController private constructor(
  private val session: XRLiveRuntimeSession,
  val model: ThreeLiveRoboticsModel,
  private val ownsModel: Boolean,
  val recording: ThreeLiveRoboticsRecording,
) : AutoCloseable {
  companion object {
    const val MIN_SPEED: Double = 0.0625
    const val MAX_SPEED: Double = 16.0
    private const val MAX_SAFE_TIME_NS: Long = 9_007_199_254_740_991L

    /** Creates a replay controller from a robot GLB and a standalone `.tlrec` sidecar. */
    @JvmStatic
    fun fromTlrec(
      session: XRLiveRuntimeSession,
      glbOrGltfJsonBytes: ByteArray,
      tlrecBytes: ByteArray,
    ): ThreeLiveRoboticsReplayController {
      val model = ThreeLiveRoboticsModel.fromBytes(glbOrGltfJsonBytes)
      val rec = try {
        ThreeLiveRoboticsRecording.fromBytes(model, tlrecBytes)
      } catch (t: Throwable) {
        model.close()
        throw t
      }
      return ThreeLiveRoboticsReplayController(session, model, ownsModel = true, recording = rec)
    }

    /** Creates a replay controller from a robot GLB with an embedded `.tlrec` recording, or `null` if none. */
    @JvmStatic
    fun fromEmbeddedGlbOrNull(
      session: XRLiveRuntimeSession,
      glbBytes: ByteArray,
    ): ThreeLiveRoboticsReplayController? {
      val model = ThreeLiveRoboticsModel.fromBytes(glbBytes)
      val rec = try {
        ThreeLiveRoboticsRecording.fromEmbeddedGlbOrNull(model, glbBytes)
      } catch (t: Throwable) {
        model.close()
        throw t
      }
      if (rec == null) {
        model.close()
        return null
      }
      return ThreeLiveRoboticsReplayController(session, model, ownsModel = true, recording = rec)
    }

    /** Binds a `.tlrec` recording to an already-loaded [ThreeLiveRoboticsModel]. */
    @JvmStatic
    fun attach(
      session: XRLiveRuntimeSession,
      model: ThreeLiveRoboticsModel,
      tlrecBytes: ByteArray,
    ): ThreeLiveRoboticsReplayController {
      val rec = ThreeLiveRoboticsRecording.fromBytes(model, tlrecBytes)
      return ThreeLiveRoboticsReplayController(session, model, ownsModel = false, recording = rec)
    }
  }

  private val durationNs: Long = recording.durationNs.coerceIn(0L, MAX_SAFE_TIME_NS)
  private var currentTimeNs: Long = 0L
  private var fracNs: Double = 0.0
  private var playing: Boolean = false
  private var speed: Double = 1.0
  private var looping: Boolean = false
  @Volatile private var closed: Boolean = false

  private val boundObjectNodeIndices: IntArray = recording.metadata.boundObjectNodeIndices.toIntArray()
  private val boundObjectCount: Int = boundObjectNodeIndices.size
  private val trackStatusScratch = ByteArray(model.jointCount + model.robotCount + boundObjectCount)
  private val gapInfoScratch = LongArray(3)
  private val combinedNodeIndices: IntArray =
    IntArray(model.robotCount + model.movableNodeCount + boundObjectCount)
  private val combinedLocalTrsScratch =
    DoubleArray(combinedNodeIndices.size * ThreeLiveRoboticsNative.TRS_STRIDE)
  private val frameIndexById: Map<String, Int>
  private val robotRootNodeById: Map<String, Int>
  private val stateListeners = CopyOnWriteArrayList<(RobotReplayState) -> Unit>()
  @Volatile private var currentState: RobotReplayState

  init {
    try {
      model.robotRootNodeIndices.copyInto(combinedNodeIndices, destinationOffset = 0)
      model.movableNodeIndices.copyInto(combinedNodeIndices, destinationOffset = model.robotCount)
      boundObjectNodeIndices.copyInto(
        combinedNodeIndices,
        destinationOffset = model.robotCount + model.movableNodeCount,
      )
      val fMap = LinkedHashMap<String, Int>()
      model.metadata.frames.forEachIndexed { idx, f ->
        if (!fMap.containsKey(f.id)) fMap[f.id] = idx
        fMap["${f.robotId}/${f.id}"] = idx
      }
      frameIndexById = fMap
      val rMap = LinkedHashMap<String, Int>()
      for (r in model.metadata.robots) {
        rMap[r.id] = r.nodeIndex
      }
      robotRootNodeById = rMap
      currentState = sampleAndApplyLocked(0L)
    } catch (t: Throwable) {
      closed = true
      recording.close()
      if (ownsModel) model.close()
      throw t
    }
  }

  val state: RobotReplayState
    get() = currentState

  val isClosed: Boolean
    get() = closed

  fun addStateListener(listener: (RobotReplayState) -> Unit) {
    if (!closed) stateListeners.add(listener)
  }

  fun removeStateListener(listener: (RobotReplayState) -> Unit) {
    stateListeners.remove(listener)
  }

  fun play(): RobotReplayState {
    val snap = synchronized(this) {
      check(!closed) { "ThreeLiveRoboticsReplayController is closed" }
      val restarted = durationNs > 0L && currentTimeNs >= durationNs
      if (restarted) {
        currentTimeNs = 0L
        fracNs = 0.0
      }
      playing = true
      currentState = if (restarted) {
        sampleAndApplyLocked(0L)
      } else {
        currentState.copy(playing = true)
      }
      currentState
    }
    notifyListeners(snap)
    return snap
  }

  fun pause(): RobotReplayState {
    val snap = synchronized(this) {
      if (closed || !playing) return currentState
      playing = false
      currentState = currentState.copy(playing = false)
      currentState
    }
    notifyListeners(snap)
    return snap
  }

  fun seekTo(timeNs: Long): RobotReplayState {
    val snap = synchronized(this) {
      check(!closed) { "ThreeLiveRoboticsReplayController is closed" }
      val clamped = timeNs.coerceIn(0L, durationNs)
      currentTimeNs = clamped
      fracNs = 0.0
      currentState = sampleAndApplyLocked(clamped)
      currentState
    }
    notifyListeners(snap)
    return snap
  }

  fun setSpeed(newSpeed: Double): RobotReplayState {
    val snap = synchronized(this) {
      check(!closed) { "ThreeLiveRoboticsReplayController is closed" }
      require(newSpeed.isFinite() && newSpeed > 0.0) { "playback speed must be finite and positive" }
      speed = newSpeed.coerceIn(MIN_SPEED, MAX_SPEED)
      currentState = currentState.copy(speed = speed)
      currentState
    }
    notifyListeners(snap)
    return snap
  }

  fun setLooping(loop: Boolean): RobotReplayState {
    val snap = synchronized(this) {
      check(!closed) { "ThreeLiveRoboticsReplayController is closed" }
      looping = loop
      currentState = currentState.copy(looping = looping)
      currentState
    }
    notifyListeners(snap)
    return snap
  }

  /**
   * Advances playback by [dtNanos] nanoseconds of wall time (driven by Compose `withFrameNanos`
   * or `Choreographer`). Does nothing while paused.
   */
  fun advance(dtNanos: Long): RobotReplayState {
    var changed = false
    val snap = synchronized(this) {
      if (closed || !playing || dtNanos <= 0L) return currentState
      val prevT = currentTimeNs
      val wasPlaying = playing

      if (durationNs == 0L) {
        if (!looping) playing = false
        currentTimeNs = 0L
        fracNs = 0.0
      } else {
        val scaled = dtNanos.toDouble() * speed + fracNs
        val stepNs = when {
          !scaled.isFinite() || scaled <= 0.0 -> {
            fracNs = 0.0
            0L
          }
          scaled >= MAX_SAFE_TIME_NS.toDouble() -> {
            fracNs = 0.0
            MAX_SAFE_TIME_NS
          }
          else -> {
            val whole = floor(scaled)
            fracNs = scaled - whole
            whole.toLong()
          }
        }
        val next = if (currentTimeNs > Long.MAX_VALUE - stepNs) Long.MAX_VALUE else currentTimeNs + stepNs
        if (next >= durationNs) {
          if (looping) {
            currentTimeNs = next % durationNs
          } else {
            currentTimeNs = durationNs
            fracNs = 0.0
            playing = false
          }
        } else {
          currentTimeNs = next
        }
      }

      if (currentTimeNs != prevT || playing != wasPlaying) {
        currentState = sampleAndApplyLocked(currentTimeNs)
        changed = true
      }
      currentState
    }
    if (changed) notifyListeners(snap)
    return snap
  }

  /** Returns the named frame's latest world pose in glTF scene space (`Y-up`). */
  fun getFramePose(frameId: String): RobotPose? {
    if (closed) return null
    val idx = frameIndexById[frameId] ?: return null
    return model.frameWorldPose(idx)
  }

  /**
   * Returns the named frame's latest pose in its robot's native base-root coordinate frame
   * (e.g. ROS REP-103 `Z-up`), matching `getFramePoseInRobotSpace` on iOS and Web.
   */
  fun getFramePoseInRobotSpace(frameId: String): RobotPose? {
    if (closed) return null
    val idx = frameIndexById[frameId] ?: return null
    val meta = model.metadata.frames[idx]
    val world = model.frameWorldPose(idx)
    val rootNi = robotRootNodeById[meta.robotId] ?: return world
    val m = DoubleArray(16)
    if (!session.nodeSceneMatrix(rootNi, m)) return world
    return ThreeLiveRoboticsController.transformWorldPoseToNodeSpace(m, world)
  }

  /**
   * Restores all bound scene object nodes to their original glTF bind-pose local TRS.
   * Does not pause active playback; the next `advance()` will overwrite transforms if playing.
   */
  fun resetBoundObjects() {
    synchronized(this) {
      if (closed || boundObjectCount == 0) return
      val defaults = recording.metadata.boundObjectDefaultTrs
      if (defaults.size != boundObjectCount || defaults.any { it.size != ThreeLiveRoboticsNative.TRS_STRIDE }) return
      val trs = DoubleArray(boundObjectCount * ThreeLiveRoboticsNative.TRS_STRIDE)
      for (i in 0 until boundObjectCount) {
        defaults[i].copyInto(trs, destinationOffset = i * ThreeLiveRoboticsNative.TRS_STRIDE)
      }
      session.applyNodeLocalTransforms(boundObjectNodeIndices, trs)
    }
  }

  private fun sampleAndApplyLocked(tNs: Long): RobotReplayState {
    val resolvedJoints = DoubleArray(model.jointCount)
    model.sampleRecordingAtomic(
      recording.nativeHandle(),
      tNs,
      trackStatusScratch,
      gapInfoScratch,
      combinedLocalTrsScratch,
      resolvedJoints,
      boundObjectCount,
    )
    if (combinedNodeIndices.isNotEmpty()) {
      session.applyNodeLocalTransforms(combinedNodeIndices, combinedLocalTrsScratch)
    }
    val overall = RobotReplayOverallStatus.fromCode(gapInfoScratch[0])
    val gapStart = if (gapInfoScratch[1] == -1L) null else gapInfoScratch[1]
    val gapEnd = if (gapInfoScratch[2] == -1L) null else gapInfoScratch[2]
    val jStatuses = List(model.jointCount) { i ->
      RobotTrackStatus.fromCode(trackStatusScratch[i].toInt() and 0xFF)
    }
    val bStatuses = List(model.robotCount) { i ->
      RobotTrackStatus.fromCode(trackStatusScratch[model.jointCount + i].toInt() and 0xFF)
    }
    val oStatuses = List(boundObjectCount) { i ->
      RobotTrackStatus.fromCode(
        trackStatusScratch[model.jointCount + model.robotCount + i].toInt() and 0xFF
      )
    }
    return RobotReplayState(
      playing = playing,
      currentTimeNs = tNs,
      durationNs = durationNs,
      speed = speed,
      looping = looping,
      overallStatus = overall,
      activeGapStartNs = gapStart,
      activeGapEndNs = gapEnd,
      jointStatuses = jStatuses,
      robotBaseStatuses = bStatuses,
      objectStatuses = oStatuses,
      resolvedJoints = resolvedJoints,
      metadata = recording.metadata,
    )
  }

  private fun notifyListeners(snapshot: RobotReplayState) {
    for (listener in stateListeners) {
      listener(snapshot)
    }
  }

  override fun close() {
    val toNotify: Pair<RobotReplayState, List<(RobotReplayState) -> Unit>>? = synchronized(this) {
      if (closed) return
      closed = true
      val wasPlaying = playing
      playing = false
      if (wasPlaying) {
        currentState = currentState.copy(playing = false)
      }
      val snap = currentState
      val listeners = stateListeners.toList()
      stateListeners.clear()
      recording.close()
      if (ownsModel) {
        model.close()
      }
      if (wasPlaying && listeners.isNotEmpty()) snap to listeners else null
    }
    if (toNotify != null) {
      val (snap, listeners) = toNotify
      for (listener in listeners) {
        listener(snap)
      }
    }
  }
}
