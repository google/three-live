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

import com.google.threelive.ThreeLiveNativeSim as Sim

/**
 * Runs an [XRSimWorld] on the shared Rust core instead of the Kotlin systems.
 *
 * Used when [XRSimWorld.useRustCore] is on and the scene has no steering agents, spawners,
 * objectives, or hits. If the host turns one of those on later, [handOver] moves the running scene
 * to the Kotlin code. The Rust buffer holds the state of every body; [XRSimWorld.Body] reads from it
 * on demand, so a frame allocates nothing for bodies that nobody looks at.
 */
internal class XRSimCore
private constructor(private val world: XRSimWorld, private val sim: Sim, bodies: List<XRSimWorld.Body>) {
  /** One body's place in the buffer. Shared with [XRSimWorld.Body]. */
  class Link(val sim: Sim, val index: Int) {
    val at: Int = sim.bodyAt(index)
    /** Changes whenever Rust writes new values, so that bodies know to read them again. */
    var version = 0

    fun read(field: Int, out: DoubleArray): DoubleArray {
      for (i in out.indices) out[i] = sim.get(at + field + i)
      return out
    }

    fun write(field: Int, values: DoubleArray) {
      for (i in values.indices) sim.put(at + field + i, values[i])
    }
  }

  private val bodies = bodies.toTypedArray()
  private val links = Array(bodies.size) { Link(sim, it) }
  /** Keys of what each zone holds, only needed by [handOver]. */
  private val occupants = HashMap<XRSimWorld.Body, MutableSet<String>>()
  private val position = DoubleArray(3)
  private val rotation = DoubleArray(4)
  private var resets = 0

  private var mode: String? = null
  private var camera: String? = null
  private var speed: Double? = null
  private var jump: Double? = null

  init {
    for (i in this.bodies.indices) this.bodies[i].attach(links[i])
  }

  private fun flag(on: Boolean) = if (on) 1.0 else 0.0

  /** Sends host settings to Rust when they have changed. */
  private fun configure(): Boolean {
    if (
      mode == world.characterMode &&
        camera == world.characterCamera &&
        speed == world.characterSpeed &&
        jump == world.characterJump
    ) {
      return false
    }
    mode = world.characterMode
    camera = world.characterCamera
    speed = world.characterSpeed
    jump = world.characterJump
    sim.configure(
      MiniJson.stringify(
        mapOf(
          "characterMode" to mode,
          "characterCamera" to camera,
          "characterSpeed" to speed?.takeIf { it.isFinite() },
          "characterJump" to jump?.takeIf { it.isFinite() },
        )
      )
    )
    return true
  }

  /** Runs one frame. Returns `false` if the native code failed and the world must be handed over. */
  fun step(dtSeconds: Double): Boolean {
    configure()
    for (b in bodies) b.push()
    val head = world.headPose
    sim.put(Sim.MOVE_X, world.moveX)
    sim.put(Sim.MOVE_Z, world.moveZ)
    sim.put(Sim.SPRINT, flag(world.sprint))
    sim.put(Sim.JUMP, flag(world.jumpQueued))
    for (i in 0 until 3) sim.put(Sim.HEAD_X + i, head.position[i].toDouble())
    for (i in 0 until 4) sim.put(Sim.HEAD_QX + i, head.quaternion[i].toDouble())
    sim.put(Sim.XR_ACTIVE, flag(world.xrActive))
    sim.put(Sim.RIGID_BODIES_ENABLED, flag(world.rigidBodyEnabled))
    val before = world.timeMs
    val events = sim.step(dtSeconds)
    if (events < 0) return false
    for (l in links) l.version++
    world.jumpQueued = sim.get(Sim.JUMP) != 0.0
    val character = sim.get(Sim.CHARACTER).toInt()
    world.character = bodies.getOrNull(character)
    deliver(before, sim.get(Sim.TIME_MS), events)
    return true
  }

  /** Passes on events in order, running per-step sound cues between the fixed steps. */
  private fun deliver(before: Double, after: Double, events: Int) {
    val steps = Math.round((after - before) / (XRSimWorld.STEP * 1000)).toInt()
    val resetsBefore = resets
    var next = 0
    for (s in 1..steps) {
      val now = if (s == steps) after else before + s * XRSimWorld.STEP * 1000
      world.timeMs = now
      while (next < events && sim.get(sim.eventAt(next) + Sim.EVENT_TIME_MS) <= now + 1e-6) {
        deliver(sim.eventAt(next++))
        // The listener restarted the scene, so the remaining events are about the old run.
        if (resets != resetsBefore) return
      }
      SynthAudio.step(world, XRSimWorld.STEP)
    }
  }

  private fun deliver(at: Int) {
    val body = bodies[sim.get(at + Sim.EVENT_BODY).toInt()]
    val otherIndex = sim.get(at + Sim.EVENT_OTHER).toInt()
    val other = bodies.getOrNull(otherIndex)
    val amount = sim.get(at + Sim.EVENT_AMOUNT)
    fun vector() = List(3) { sim.get(at + Sim.EVENT_VECTOR + it) }
    when (val kind = sim.get(at + Sim.EVENT_KIND).toInt()) {
      Sim.KIND_JUMP ->
        world.emit("characterjump", mapOf("nodeId" to body.name, "position" to vector()), body)
      Sim.KIND_LAND ->
        world.emit(
          "characterland",
          mapOf("nodeId" to body.name, "position" to vector(), "fallSpeed" to amount),
          body,
        )
      Sim.KIND_COLLISION ->
        world.emit(
          "xrcollision",
          mapOf(
            "nodeId" to body.name,
            "otherId" to (other?.name ?: "ground"),
            "speed" to amount,
            "normal" to vector(),
          ),
          body,
          other,
        )
      Sim.KIND_SLEEP ->
        world.emit("xrsleep", mapOf("nodeId" to body.name, "position" to vector()), body)
      Sim.KIND_ZONE_ENTER,
      Sim.KIND_ZONE_EXIT -> {
        val enter = kind == Sim.KIND_ZONE_ENTER
        val inside = occupants.getOrPut(body) { HashSet() }
        val key = other?.key ?: "user"
        if (enter) inside.add(key) else inside.remove(key)
        world.emit(
          if (enter) "xrzoneenter" else "xrzoneexit",
          mapOf(
            "zoneId" to body.name,
            "nodeId" to (other?.name ?: "user"),
            "group" to GROUPS.getOrElse(amount.toInt()) { "" },
          ),
          body,
          other,
        )
      }
      Sim.KIND_CLIP ->
        body.traits.character?.clips?.get(XRSimTraits.CLIP_STATES[amount.toInt()])?.let {
          world.listener?.onCharacterClip(it)
        }
    }
  }

  /** Writes changed poses and visibility to the session, given the scene root if it has moved. */
  fun applyBodies(place: (DoubleArray, DoubleArray) -> Unit) {
    val session = world.session
    for (i in bodies.indices) {
      val b = bodies[i]
      val at = links[i].at
      b.viewHidden = sim.get(at + Sim.VIEW_HIDDEN) != 0.0
      val last = b.lastWritten ?: continue
      var moved = false
      for (k in 0 until 8) {
        val v = sim.get(at + k)
        if (last[k] != v) {
          last[k] = v
          moved = true
        }
      }
      if (moved) {
        links[i].read(Sim.POS, position)
        links[i].read(Sim.WORLD_QUAT, rotation)
        place(position, rotation)
        session.setNodeWorldPose(b.nodeIndex, position, rotation)
      }
      val visible = !b.hidden && !b.viewHidden
      if (b.lastVisible != visible) {
        session.setNodeVisible(b.nodeIndex, visible)
        b.lastVisible = visible
      }
    }
  }

  fun reset() {
    sim.reset()
    resets++
    occupants.clear()
    for (l in links) l.version++
  }

  fun impulse(body: XRSimWorld.Body, impulse: DoubleArray): Boolean {
    val i = bodies.indexOf(body)
    if (i < 0 || impulse.size < 3) return false
    body.push()
    val pushed = sim.impulse(i, impulse[0], impulse[1], impulse[2])
    links[i].version++
    return pushed
  }

  fun isSleeping(body: XRSimWorld.Body): Boolean {
    val i = bodies.indexOf(body)
    return i >= 0 && sim.get(links[i].at + Sim.SLEEPING) != 0.0
  }

  fun cameraRig(): CharacterController.CameraRig? {
    val changed = configure()
    val character = world.character
    if (changed || (character != null && character.isTouched())) {
      character?.push()
      sim.updateCamera()
    }
    val mode = CAMERA_MODES.getOrNull(sim.get(Sim.CAMERA_MODE).toInt()) ?: return null
    return CharacterController.CameraRig(
      mode,
      DoubleArray(3) { sim.get(Sim.CAMERA_TARGET + it) },
      sim.get(Sim.CAMERA_PHI),
      sim.get(Sim.CAMERA_DISTANCE),
      sim.get(Sim.CAMERA_THETA),
    )
  }

  /** Moves the running scene to the Kotlin systems, which carry on from the same state. */
  fun handOver() {
    for (i in bodies.indices) {
      val b = bodies[i]
      val l = links[i]
      b.detach()
      if (sim.get(l.at + Sim.HAS_STATE) != 0.0) {
        RigidBodyPhysics.restore(
          b,
          RigidBodyPhysics.BodyState(
            initialized = true,
            angVel = l.read(Sim.ANGULAR_VEL, DoubleArray(3)),
            sleeping = sim.get(l.at + Sim.SLEEPING) != 0.0,
            sleepTicks = sim.get(l.at + Sim.SLEEP_TICKS).toInt(),
          ),
        )
      }
      if (sim.get(l.at + Sim.HAS_JOINT) != 0.0) {
        RigidBodyPhysics.restore(
          b,
          RigidBodyPhysics.JointState(
            initialized = true,
            targetLocalAnchor = l.read(Sim.JOINT_TARGET_ANCHOR, DoubleArray(3)),
            worldAnchor = l.read(Sim.JOINT_WORLD_ANCHOR, DoubleArray(3)),
            restLen = sim.get(l.at + Sim.JOINT_REST_LENGTH),
            angle = sim.get(l.at + Sim.JOINT_ANGLE),
            omega = sim.get(l.at + Sim.JOINT_OMEGA),
            slidePos = sim.get(l.at + Sim.JOINT_SLIDE_POS),
            slideVel = sim.get(l.at + Sim.JOINT_SLIDE_VEL),
            omegaVec = l.read(Sim.JOINT_OMEGA_VEC, DoubleArray(3)),
          ),
        )
      }
    }
    world.character?.let {
      CharacterController.restore(
        world,
        it,
        grounded = sim.get(Sim.GROUNDED) != 0.0,
        vy = sim.get(Sim.FALL_VELOCITY),
        clip = XRSimTraits.CLIP_STATES.getOrNull(sim.get(Sim.CLIP).toInt()),
        cameraEngaged = sim.get(Sim.CAMERA_ENGAGED) != 0.0,
      )
    }
    HitZones.restore(world, occupants)
    world.accumulator = sim.get(Sim.ACCUMULATOR)
    sim.dispose()
  }

  companion object {
    private val GROUPS = listOf("neutral", "character", "physics", "user")
    private val CAMERA_MODES = listOf(null, "third-person", "first-person", "top-down")

    /** Whether the host has turned on a feature that only the Kotlin code has. */
    fun needsKotlin(world: XRSimWorld): Boolean =
      HitZones.mode(world) != "off" || Objectives.enabled(world)

    /** Loads [world] into Rust, or returns `null` when it has to stay on the Kotlin code. */
    fun create(world: XRSimWorld, settings: Map<XRSimWorld.Body, Any?>): XRSimCore? {
      if (!Sim.isAvailable || needsKotlin(world)) return null
      val bodies = world.bodies.toList()
      val json =
        MiniJson.stringify(
          mapOf(
            "floorY" to world.floorY,
            "bodies" to
              bodies.map {
                mapOf(
                  "name" to it.name,
                  "xr" to settings[it],
                  "pos" to it.initPos.toList(),
                  "quat" to it.initQuat.toList(),
                  "center" to it.center.toList(),
                  "half" to it.half.toList(),
                )
              },
          )
        )
      return Sim.create(json, bodies.size)?.let { XRSimCore(world, it, bodies) }
    }
  }
}
