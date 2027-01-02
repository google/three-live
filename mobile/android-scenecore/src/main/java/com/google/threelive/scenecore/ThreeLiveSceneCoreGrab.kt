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

package com.google.threelive.scenecore

import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.xr.runtime.Session
import androidx.xr.runtime.math.Pose
import androidx.xr.runtime.math.Ray
import androidx.xr.scenecore.AnchorPlacement
import androidx.xr.scenecore.Component
import androidx.xr.scenecore.Entity
import androidx.xr.scenecore.EntityMoveListener
import androidx.xr.scenecore.GltfModelEntity
import androidx.xr.scenecore.InputEvent
import androidx.xr.scenecore.InteractableComponent
import androidx.xr.scenecore.MovableComponent
import androidx.xr.scenecore.PlaneOrientation
import androidx.xr.scenecore.PlaneSemanticType
import androidx.xr.scenecore.SpatialCapability
import androidx.xr.scenecore.scene
import com.google.threelive.SceneCoreComponentApplier
import com.google.threelive.XRLiveNodeTraits
import java.util.function.Consumer

/** Why a grab was canceled. [value] matches `detail.reason` of the web `xr-select-cancel` event. */
enum class ThreeLiveGrabCancelReason(val value: String) {
  /** The system canceled the input that was holding the entity. */
  INPUT_LOST("input-lost"),
  /** The activity paused, or the app can no longer show 3D content. */
  SESSION_HIDDEN("session-hidden"),
  /** The activity was destroyed, or [ThreeLiveSceneCoreGrab.close] was called. */
  SESSION_END("session-end"),
}

/**
 * Receives grabs of entities bound by [ThreeLiveSceneCoreGrab], on the main thread.
 *
 * Every [onGrabStart] is followed by exactly one [onGrabEnd] or [onGrabCancel].
 */
interface ThreeLiveGrabListener {
  fun onGrabStart(entity: Entity, node: XRLiveNodeTraits) {}

  /** [pose] is relative to the parent of [entity]. */
  fun onGrabMove(entity: Entity, node: XRLiveNodeTraits, pose: Pose) {}

  /** The user let go. An entity anchored to a surface now has an `AnchorSpace` as its parent. */
  fun onGrabEnd(entity: Entity, node: XRLiveNodeTraits) {}

  /** The grab was interrupted. The entity stays where it was last moved to. */
  fun onGrabCancel(entity: Entity, node: XRLiveNodeTraits, reason: ThreeLiveGrabCancelReason) {}
}

/**
 * Binds the `grab` trait to Jetpack SceneCore's system-managed [MovableComponent].
 *
 * SceneCore's move listener does not report every way a grab can stop: canceled input, a paused
 * activity and leaving Full Space all go silent. This class watches for those as well and reports
 * them through [ThreeLiveGrabListener.onGrabCancel].
 *
 * `applyTraitsFromGlb` passes the same root entity for every node, so a model moves as a whole. If
 * several nodes are grabbable, the first one is reported.
 *
 * A model whose grabbable node also has an `anchor` trait rests on a matching surface when it is
 * released near one. SceneCore does this, and only for a [GltfModelEntity]. The session needs plane
 * tracking; without it the model moves freely.
 *
 * Create and use it on the main thread, and [close] it when the content goes away.
 */
class ThreeLiveSceneCoreGrab
internal constructor(
  private val session: Session,
  private val lifecycleOwner: LifecycleOwner,
  private val listener: ThreeLiveGrabListener,
  private val attachComponent: (Entity, Component) -> Boolean,
) : SceneCoreComponentApplier<Entity>, AutoCloseable {

  constructor(
    session: Session,
    lifecycleOwner: LifecycleOwner,
    listener: ThreeLiveGrabListener,
  ) : this(session, lifecycleOwner, listener, Entity::addComponent)

  private val grabs = LinkedHashMap<Entity, Grab>()
  private var closed = false

  private val lifecycleObserver =
    object : DefaultLifecycleObserver {
      override fun onPause(owner: LifecycleOwner) =
        cancelAll(ThreeLiveGrabCancelReason.SESSION_HIDDEN)

      // The session disposes the entities itself, so leave their components alone.
      override fun onDestroy(owner: LifecycleOwner) = shutDown(detach = false)
    }

  private val capabilitiesListener =
    Consumer<Set<SpatialCapability>> { capabilities ->
      if (SpatialCapability.SPATIAL_3D_CONTENT !in capabilities) {
        cancelAll(ThreeLiveGrabCancelReason.SESSION_HIDDEN)
      }
    }

  init {
    lifecycleOwner.lifecycle.addObserver(lifecycleObserver)
    session.scene.addSpatialCapabilitiesChangedListener(capabilitiesListener)
  }

  override fun onAttachMovable(entity: Entity, node: XRLiveNodeTraits) {
    check(!closed) { "ThreeLiveSceneCoreGrab is closed" }
    if (entity in grabs) return
    grabs[entity] = Grab(entity, node).also { it.attach() }
  }

  /** Cancels held grabs and makes the entities no longer grabbable. */
  override fun close() = shutDown(detach = true)

  private fun shutDown(detach: Boolean) {
    if (closed) return
    closed = true
    lifecycleOwner.lifecycle.removeObserver(lifecycleObserver)
    session.scene.removeSpatialCapabilitiesChangedListener(capabilitiesListener)
    val leaving = grabs.values.toList()
    grabs.clear()
    for (grab in leaving) {
      if (detach) grab.detach()
      grab.cancel(ThreeLiveGrabCancelReason.SESSION_END)
    }
  }

  private fun cancelAll(reason: ThreeLiveGrabCancelReason) {
    for (grab in grabs.values.toList()) grab.interrupt(reason)
  }

  private inner class Grab(private val entity: Entity, private val node: XRLiveNodeTraits) :
    EntityMoveListener {
    private var held = false
    private var movable: MovableComponent? = null
    private var input: InteractableComponent? = null

    fun attach() {
      // SceneCore throws if any other kind of entity is released near a surface.
      val surfaces = if (entity is GltfModelEntity) anchorPlacement(node.anchor) else null
      val newMovable =
        if (surfaces != null) {
          MovableComponent.createAnchorable(session, setOf(surfaces))
        } else {
          MovableComponent.createSystemMovable(session, scaleInZ = node.scalable)
        }
      newMovable.addMoveListener(this)
      check(attachComponent(entity, newMovable)) { "Could not add MovableComponent" }
      movable = newMovable
      // The move listener drops canceled input, so watch the raw input too.
      try {
        val newInput =
          InteractableComponent.create(session) { event ->
            if (event.action == InputEvent.Action.CANCEL) {
              interrupt(ThreeLiveGrabCancelReason.INPUT_LOST)
            }
          }
        check(attachComponent(entity, newInput)) { "Could not add InteractableComponent" }
        input = newInput
      } catch (t: Throwable) {
        detach()
        throw t
      }
    }

    fun detach() {
      input?.let(entity::removeComponent)
      movable?.let(entity::removeComponent)
      input = null
      movable = null
    }

    /** Reattaching also drops the move that SceneCore still considers in progress. */
    fun interrupt(reason: ThreeLiveGrabCancelReason) {
      if (!held) return
      detach()
      attach()
      cancel(reason)
    }

    fun cancel(reason: ThreeLiveGrabCancelReason) {
      if (!held) return
      held = false
      listener.onGrabCancel(entity, node, reason)
    }

    override fun onMoveStart(
      entity: Entity,
      initialInputRay: Ray,
      initialPose: Pose,
      initialScale: Float,
      initialParent: Entity,
    ) {
      // A second hand starts another move while the first one is still in progress.
      if (held) return
      held = true
      listener.onGrabStart(entity, node)
    }

    override fun onMoveUpdate(
      entity: Entity,
      currentInputRay: Ray,
      currentPose: Pose,
      currentScale: Float,
    ) {
      if (held) listener.onGrabMove(entity, node, currentPose)
    }

    override fun onMoveEnd(
      entity: Entity,
      finalInputRay: Ray,
      finalPose: Pose,
      finalScale: Float,
      updatedParent: Entity?,
    ) {
      if (!held) return
      held = false
      listener.onGrabEnd(entity, node)
    }
  }
}

/** The surfaces that the `anchor` trait value [anchor] allows, or `null` if it names none. */
internal fun anchorPlacement(anchor: String?): AnchorPlacement? =
  when (anchor) {
    "horizontal" -> AnchorPlacement.createForPlanes(setOf(PlaneOrientation.HORIZONTAL))
    "vertical" -> AnchorPlacement.createForPlanes(setOf(PlaneOrientation.VERTICAL))
    "floor" -> onPlanes(PlaneSemanticType.FLOOR)
    "wall" -> onPlanes(PlaneSemanticType.WALL)
    "ceiling" -> onPlanes(PlaneSemanticType.CEILING)
    "table" -> onPlanes(PlaneSemanticType.TABLE)
    else -> null
  }

private fun onPlanes(type: PlaneSemanticType) =
  AnchorPlacement.createForPlanes(anchorablePlaneSemanticTypes = setOf(type))
