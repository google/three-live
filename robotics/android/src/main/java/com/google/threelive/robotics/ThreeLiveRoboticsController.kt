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

data class RobotJointState(
  val id: String,
  val robotId: String,
  val linkSemanticId: String,
  val kind: String,
  val value: Double,
  val defaultValue: Double,
  val lower: Double?,
  val upper: Double?,
  val mimic: RobotMimicSpec?,
)

data class RobotLinkSelection(
  val link: RobotLinkMeta,
  val joint: RobotJointState?,
  val frames: List<RobotFrameMeta>,
)

/**
 * Thin Android controller that connects the shared Rust kinematics core ([ThreeLiveRoboticsModel])
 * to a Three-Live [XRLiveRuntimeSession] (Filament / ARCore / SceneCore).
 */
class ThreeLiveRoboticsController(
  private val session: XRLiveRuntimeSession,
  glbOrGltfJsonBytes: ByteArray,
) : AutoCloseable {
  val model: ThreeLiveRoboticsModel = ThreeLiveRoboticsModel.fromBytes(glbOrGltfJsonBytes)
  private val jointValues: DoubleArray = model.defaultJointValues()
  private val localTrsScratch =
    DoubleArray(model.movableNodeCount * ThreeLiveRoboticsNative.TRS_STRIDE)
  private val jointIndexById: Map<String, Int>
  private val frameIndexById: Map<String, Int>
  private val robotRootNodeById: Map<String, Int>
  private val linkByNodeIndex: Map<Int, RobotLinkMeta>
  private val poseListeners = CopyOnWriteArrayList<() -> Unit>()
  @Volatile private var closed = false

  init {
    try {
      val jMap = LinkedHashMap<String, Int>()
      model.metadata.joints.forEachIndexed { idx, j ->
        if (!jMap.containsKey(j.id)) jMap[j.id] = idx
        jMap["${j.robotId}/${j.id}"] = idx
      }
      jointIndexById = jMap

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

      val lMap = LinkedHashMap<Int, RobotLinkMeta>()
      for (link in model.metadata.links) {
        lMap[link.nodeIndex] = link
      }
      linkByNodeIndex = lMap

      solveAndApply()
    } catch (t: Throwable) {
      closed = true
      model.close()
      throw t
    }
  }

  val joints: List<RobotJointState>
    @Synchronized
    get() = model.metadata.joints.mapIndexed { i, j ->
      RobotJointState(
        id = j.id,
        robotId = j.robotId,
        linkSemanticId = j.linkSemanticId,
        kind = j.kind,
        value = jointValues[i],
        defaultValue = j.defaultValue,
        lower = j.lower,
        upper = j.upper,
        mimic = j.mimic,
      )
    }

  val frames: List<RobotFrameMeta>
    get() = model.metadata.frames

  val links: List<RobotLinkMeta>
    get() = model.metadata.links

  fun addPoseListener(listener: () -> Unit) {
    poseListeners.add(listener)
  }

  fun removePoseListener(listener: () -> Unit) {
    poseListeners.remove(listener)
  }

  @Synchronized
  fun setJoint(id: String, value: Double): Boolean {
    if (closed || !value.isFinite()) return false
    val idx = jointIndexById[id] ?: return false
    jointValues[idx] = value
    solveAndApply()
    return true
  }

  @Synchronized
  fun setJoints(values: Map<String, Double>): Boolean {
    if (closed) return false
    var changed = false
    for ((id, v) in values) {
      if (!v.isFinite()) continue
      val idx = jointIndexById[id] ?: continue
      jointValues[idx] = v
      changed = true
    }
    if (changed) solveAndApply()
    return changed
  }

  @Synchronized
  fun setJoints(values: DoubleArray): Boolean {
    if (closed || values.size != jointValues.size || values.any { !it.isFinite() }) return false
    values.copyInto(jointValues)
    solveAndApply()
    return true
  }

  @Synchronized
  fun resetPose() {
    if (closed) return
    val defaults = model.defaultJointValues()
    defaults.copyInto(jointValues)
    solveAndApply()
  }

  /** Returns the named frame's pose in glTF scene space (`Y-up`). */
  fun getFramePose(frameId: String): RobotPose? {
    if (closed) return null
    val idx = frameIndexById[frameId] ?: return null
    return model.frameWorldPose(idx)
  }

  /**
   * Returns the named frame's pose in its robot's native base-root coordinate frame
   * (e.g. ROS REP-103 `Z-up`), matching `worldPoseToRobotSpace` on Web.
   */
  fun getFramePoseInRobotSpace(frameId: String): RobotPose? {
    if (closed) return null
    val idx = frameIndexById[frameId] ?: return null
    val meta = model.metadata.frames[idx]
    val world = model.frameWorldPose(idx)
    val rootNi = robotRootNodeById[meta.robotId] ?: return world
    val m = DoubleArray(16)
    if (!session.nodeSceneMatrix(rootNi, m)) return world
    return transformWorldPoseToNodeSpace(m, world)
  }

  /** Walks from a picked glTF [nodeIndex] up its parent chain to the nearest `robotics.link`. */
  fun resolveLinkForNode(nodeIndex: Int): RobotLinkSelection? {
    var cur = nodeIndex
    var guard = 0
    while (cur >= 0 && guard++ < 256) {
      val link = linkByNodeIndex[cur]
      if (link != null) {
        val currentJoints = joints
        val driving = link.jointIndex?.let { currentJoints.getOrNull(it) }
        val attachedFrames = model.metadata.frames.filter {
          it.robotId == link.robotId && it.linkSemanticId == link.semanticId
        }
        return RobotLinkSelection(link = link, joint = driving, frames = attachedFrames)
      }
      cur = session.nodeParentIndex(cur)
    }
    return null
  }

  private fun solveAndApply() {
    model.solve(jointValues)
    for (i in jointValues.indices) {
      jointValues[i] = model.resolvedJoint(i)
    }
    if (model.movableNodeCount > 0) {
      model.copyMovableLocalTrsInto(localTrsScratch)
      session.applyNodeLocalTransforms(model.movableNodeIndices, localTrsScratch)
    }
    for (listener in poseListeners) {
      listener()
    }
  }

  @Synchronized
  override fun close() {
    if (closed) return
    closed = true
    poseListeners.clear()
    model.close()
  }

  companion object {
    internal fun transformWorldPoseToNodeSpace(rootMatColMajor: DoubleArray, world: RobotPose): RobotPose {
      val sx = kotlin.math.hypot(kotlin.math.hypot(rootMatColMajor[0], rootMatColMajor[1]), rootMatColMajor[2])
      val sy = kotlin.math.hypot(kotlin.math.hypot(rootMatColMajor[4], rootMatColMajor[5]), rootMatColMajor[6])
      val sz = kotlin.math.hypot(kotlin.math.hypot(rootMatColMajor[8], rootMatColMajor[9]), rootMatColMajor[10])
      val scale = (sx + sy + sz) / 3.0
      if (!scale.isFinite() || scale <= 1e-12) return world
      val r00 = rootMatColMajor[0] / sx
      val r10 = rootMatColMajor[1] / sx
      val r20 = rootMatColMajor[2] / sx
      val r01 = rootMatColMajor[4] / sy
      val r11 = rootMatColMajor[5] / sy
      val r21 = rootMatColMajor[6] / sy
      val r02 = rootMatColMajor[8] / sz
      val r12 = rootMatColMajor[9] / sz
      val r22 = rootMatColMajor[10] / sz
      val rq = mat3ColsToQuat(r00, r10, r20, r01, r11, r21, r02, r12, r22)
      val invQ = doubleArrayOf(-rq[0], -rq[1], -rq[2], rq[3])
      val dx = (world.translation[0] - rootMatColMajor[12]) / scale
      val dy = (world.translation[1] - rootMatColMajor[13]) / scale
      val dz = (world.translation[2] - rootMatColMajor[14]) / scale
      val t = quatRotate(invQ, dx, dy, dz)
      val q = quatNormalize(quatMul(invQ, world.rotation))
      return RobotPose(translation = t, rotation = q)
    }

    private fun mat3ColsToQuat(
      m00: Double, m10: Double, m20: Double,
      m01: Double, m11: Double, m21: Double,
      m02: Double, m12: Double, m22: Double,
    ): DoubleArray {
      val tr = m00 + m11 + m22
      val q = when {
        tr > 0.0 -> {
          val s = kotlin.math.sqrt(tr + 1.0) * 2.0
          doubleArrayOf((m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s)
        }
        m00 > m11 && m00 > m22 -> {
          val s = kotlin.math.sqrt(maxOf(1e-18, 1.0 + m00 - m11 - m22)) * 2.0
          doubleArrayOf(0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s)
        }
        m11 > m22 -> {
          val s = kotlin.math.sqrt(maxOf(1e-18, 1.0 + m11 - m00 - m22)) * 2.0
          doubleArrayOf((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s)
        }
        else -> {
          val s = kotlin.math.sqrt(maxOf(1e-18, 1.0 + m22 - m00 - m11)) * 2.0
          doubleArrayOf((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s)
        }
      }
      return quatNormalize(q)
    }

    private fun quatMul(a: DoubleArray, b: DoubleArray): DoubleArray = doubleArrayOf(
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    )

    private fun quatNormalize(q: DoubleArray): DoubleArray {
      val l = kotlin.math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3])
      return if (l > 1e-12 && l.isFinite()) {
        doubleArrayOf(q[0] / l, q[1] / l, q[2] / l, q[3] / l)
      } else {
        doubleArrayOf(0.0, 0.0, 0.0, 1.0)
      }
    }

    private fun quatRotate(q: DoubleArray, vx: Double, vy: Double, vz: Double): DoubleArray {
      val qx = q[0]; val qy = q[1]; val qz = q[2]; val qw = q[3]
      val tx = 2.0 * (qy * vz - qz * vy)
      val ty = 2.0 * (qz * vx - qx * vz)
      val tz = 2.0 * (qx * vy - qy * vx)
      return doubleArrayOf(
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
      )
    }
  }
}
