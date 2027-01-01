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

import android.view.View
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.xr.runtime.Session
import androidx.xr.runtime.math.FloatSize2d
import androidx.xr.runtime.math.Pose
import androidx.xr.runtime.math.Quaternion
import androidx.xr.runtime.math.Vector3
import androidx.xr.scenecore.Component
import androidx.xr.scenecore.Entity
import androidx.xr.scenecore.MovableComponent
import androidx.xr.scenecore.PanelEntity
import androidx.xr.scenecore.Space
import androidx.xr.scenecore.scene
import com.google.threelive.SceneCoreComponentApplier
import com.google.threelive.XRLiveNodeTraits
import com.google.threelive.XRSpatialPanelAnchor
import com.google.threelive.XRSpatialPanelBillboard
import com.google.threelive.XRSpatialPanelMath
import com.google.threelive.XRSpatialPanelPose
import com.google.threelive.XRSpatialPanelSpec
import java.util.LinkedHashMap
import kotlin.math.roundToInt

/** Receives spatial panel mount/update/unmount notifications from [ThreeLiveSceneCorePanel]. */
interface ThreeLivePanelListener {
  fun onPanelMounted(spec: XRSpatialPanelSpec, panel: PanelEntity) {}

  fun onPanelUpdated(spec: XRSpatialPanelSpec, panel: PanelEntity) {}

  fun onPanelUnmounted(id: String) {}
}

/**
 * Combines multiple [SceneCoreComponentApplier] adapters (for example [ThreeLiveSceneCoreGrab] and
 * [ThreeLiveSceneCorePanel]) so one `XRLiveSceneCoreHelper.applyTraitsFromGlb` call wires all of
 * them.
 */
object ThreeLiveSceneCoreAppliers {
  fun <EntityT> combine(
    vararg appliers: SceneCoreComponentApplier<EntityT>
  ): SceneCoreComponentApplier<EntityT> =
    object : SceneCoreComponentApplier<EntityT> {
      override fun onAttachMovable(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachMovable(entity, node)
      }

      override fun onAttachAnchor(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachAnchor(entity, node)
      }

      override fun onAttachBillboard(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachBillboard(entity, node)
      }

      override fun onAttachPhysics(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachPhysics(entity, node)
      }

      override fun onAttachResizable(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachResizable(entity, node)
      }

      override fun onAttachFollow(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachFollow(entity, node)
      }

      override fun onAttachOrbit(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachOrbit(entity, node)
      }

      override fun onAttachParticles(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachParticles(entity, node)
      }

      override fun onAttachHoldToAsk(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachHoldToAsk(entity, node)
      }

      override fun onAttachWorldUnderstanding(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachWorldUnderstanding(entity, node)
      }

      override fun onAttachSplat(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachSplat(entity, node)
      }

      override fun onAttachSpatialPanel(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachSpatialPanel(entity, node)
      }

      override fun onAttachSpatialAudio(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachSpatialAudio(entity, node)
      }

      override fun onAttachAudioEmitter(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachAudioEmitter(entity, node)
      }

      override fun onAttachDimensions(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachDimensions(entity, node)
      }

      override fun onAttachSnapTo(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachSnapTo(entity, node)
      }

      override fun onAttachSnapSocket(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachSnapSocket(entity, node)
      }

      override fun onAttachGaze(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachGaze(entity, node)
      }

      override fun onAttachExplode(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachExplode(entity, node)
      }

      override fun onAttachNavigable(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachNavigable(entity, node)
      }

      override fun onAttachBloom(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachBloom(entity, node)
      }

      override fun onAttachOutline(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachOutline(entity, node)
      }

      override fun onAttachIK(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachIK(entity, node)
      }

      override fun onAttachLod(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachLod(entity, node)
      }

      override fun onAttachPlanarMirror(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachPlanarMirror(entity, node)
      }

      override fun onAttachSync(entity: EntityT, node: XRLiveNodeTraits) {
        for (a in appliers) a.onAttachSync(entity, node)
      }
    }
}

/**
 * Bridges `three-live` spatial panels ([XRSpatialPanelSpec] and glTF `spatialSlot` /
 * `ANDROID_xr_scenecore.spatialPanel.slot` traits) to Jetpack SceneCore [PanelEntity] instances.
 *
 * Supports both:
 * 1. Declarative glTF slot binding via [SceneCoreComponentApplier.onAttachSpatialPanel] (paired
 *    with an optional [slotViewFactory] that supplies an Android `View` / `ComposeView` per slot).
 * 2. Programmatic host mounting via [mountPanel], [updatePanel], and [unmountPanel] (used by
 *    higher-level UI frameworks such as AetherUX `<SpatialPanel>` or plain Android XR activities).
 *
 * Create and use on the main thread, and call [close] when the scene tears down.
 */
class ThreeLiveSceneCorePanel
internal constructor(
  private val session: Session,
  private val lifecycleOwner: LifecycleOwner,
  private val slotViewFactory: ((XRSpatialPanelSpec) -> View?)?,
  private val listener: ThreeLivePanelListener?,
  private val attachComponent: (Entity, Component) -> Boolean,
) : SceneCoreComponentApplier<Entity>, AutoCloseable {

  constructor(
    session: Session,
    lifecycleOwner: LifecycleOwner,
    slotViewFactory: ((XRSpatialPanelSpec) -> View?)? = null,
    listener: ThreeLivePanelListener? = null,
  ) : this(session, lifecycleOwner, slotViewFactory, listener, Entity::addComponent)

  private data class MountedPanel(
    var spec: XRSpatialPanelSpec,
    val entity: PanelEntity,
    val view: View,
    var target: PanelTarget?,
    var movable: MovableComponent? = null,
  )

  /** The entity a panel hangs from, and the node's transform under it (`null` for no offset). */
  private data class PanelTarget(val entity: Entity, val entityFromNode: List<Double>? = null)

  private val mounted = LinkedHashMap<String, MountedPanel>()
  private val nodeTargets = LinkedHashMap<String, PanelTarget>()
  private val slotTargets = LinkedHashMap<String, PanelTarget>()
  private var lastHeadPosition: FloatArray? = null
  private var lastHeadOrientation: FloatArray? = null
  private var closed = false

  private val lifecycleObserver =
    object : DefaultLifecycleObserver {
      // The XR session disposes entities when the activity is destroyed; skip manual dispose.
      override fun onDestroy(owner: LifecycleOwner) = shutDown(disposeEntities = false)
    }

  init {
    lifecycleOwner.lifecycle.addObserver(lifecycleObserver)
  }

  /** Registers a scene node's SceneCore [Entity] for [XRSpatialPanelAnchor.Node] anchoring. */
  fun registerNodeEntity(nodeName: String, entity: Entity) {
    check(!closed) { "ThreeLiveSceneCorePanel is closed" }
    val key = nodeName.trim()
    if (key.isEmpty()) return
    nodeTargets[key] = PanelTarget(entity)
    reparentMatchingPanels { it is XRSpatialPanelAnchor.Node && it.name == key }
  }

  /** Registers a slot's SceneCore [Entity] for [XRSpatialPanelAnchor.Slot] anchoring. */
  fun registerSlotEntity(slotName: String, entity: Entity) {
    check(!closed) { "ThreeLiveSceneCorePanel is closed" }
    val key = slotName.trim()
    if (key.isEmpty()) return
    slotTargets[key] = PanelTarget(entity)
    reparentMatchingPanels { it is XRSpatialPanelAnchor.Slot && it.name == key }
  }

  /**
   * Updates the viewer's head pose in `activitySpace` (`position` = `[x, y, z]`, optional
   * `orientation` = `[qx, qy, qz, qw]`) and refreshes any mounted `Head`-anchored or billboarded
   * panels. Movable panels stay where the user put them.
   */
  fun updateHeadPose(position: FloatArray, orientation: FloatArray? = null) {
    check(!closed) { "ThreeLiveSceneCorePanel is closed" }
    if (position.size < 3) return
    lastHeadPosition = position.copyOf(3)
    lastHeadOrientation =
      if (orientation != null && orientation.size >= 4) orientation.copyOf(4) else null
    for (entry in mounted.values.toList()) {
      val needsUpdate =
        entry.spec.anchor is XRSpatialPanelAnchor.Head ||
          entry.spec.billboard != XRSpatialPanelBillboard.NONE
      if (!needsUpdate || entry.spec.movable || entry.target != null) continue
      entry.entity.setPose(toSceneCorePose(entry.spec, target = null))
    }
  }

  override fun onAttachSpatialPanel(entity: Entity, node: XRLiveNodeTraits) {
    check(!closed) { "ThreeLiveSceneCorePanel is closed" }
    val slot = node.spatialSlot?.trim().orEmpty()
    if (slot.isEmpty()) return
    val target = PanelTarget(entity, node.entityFromNode)
    slotTargets[slot] = target
    val nodeName = node.name.trim()
    if (nodeName.isNotEmpty()) {
      nodeTargets[nodeName] = target
    }
    reparentMatchingPanels { anchor ->
      (anchor is XRSpatialPanelAnchor.Slot && anchor.name == slot) ||
        (nodeName.isNotEmpty() && anchor is XRSpatialPanelAnchor.Node && anchor.name == nodeName)
    }

    // If no panel is already mounted for this slot and a factory was supplied, mount automatically.
    val alreadyMountedForSlot =
      slot in mounted ||
        mounted.values.any { (it.spec.anchor as? XRSpatialPanelAnchor.Slot)?.name == slot }
    if (!alreadyMountedForSlot && slotViewFactory != null) {
      val spec =
        XRSpatialPanelSpec(
          id = slot,
          anchor = XRSpatialPanelAnchor.Slot(name = slot),
          movable = node.grabbable,
        )
      val view = slotViewFactory.invoke(spec)
      if (view != null) {
        mountPanel(spec, view)
      }
    }
  }

  /**
   * Mounts [view] as a SceneCore [PanelEntity] positioned and sized according to [spec].
   * If a panel with `spec.id` is already mounted, it is unmounted and disposed first.
   */
  fun mountPanel(spec: XRSpatialPanelSpec, view: View): PanelEntity {
    check(!closed) { "ThreeLiveSceneCorePanel is closed" }
    val clamped = spec.clamped()
    if (clamped.id in mounted) {
      unmountPanel(clamped.id)
    }

    val target = resolveTarget(clamped.anchor)
    val pose = toSceneCorePose(clamped, target)
    val heightMeters = measurePanelHeightMeters(clamped, view)
    val panel =
      PanelEntity.create(
        session = session,
        view = view,
        dimensions = FloatSize2d(clamped.widthMeters, heightMeters),
        name = "three_live_panel_${clamped.id}",
        pose = pose,
        parent = parentOf(target),
      )

    val entry = MountedPanel(spec = clamped, entity = panel, view = view, target = target)
    try {
      if (clamped.movable) {
        val movable = MovableComponent.createSystemMovable(session, scaleInZ = false)
        check(attachComponent(panel, movable)) { "Could not add MovableComponent to PanelEntity" }
        entry.movable = movable
      }
    } catch (t: Throwable) {
      entry.movable?.let(panel::removeComponent)
      panel.dispose()
      throw t
    }

    mounted[clamped.id] = entry
    listener?.onPanelMounted(clamped, panel)
    return panel
  }

  /**
   * Updates an already-mounted panel's size, pose, parent, and movable state.
   *
   * A movable panel keeps the place the user gave it unless its anchor changes.
   */
  fun updatePanel(spec: XRSpatialPanelSpec): Boolean {
    check(!closed) { "ThreeLiveSceneCorePanel is closed" }
    val clamped = spec.clamped()
    val entry = mounted[clamped.id] ?: return false
    val panel = entry.entity

    // Attach MovableComponent BEFORE mutating live entity parent/size/pose so a failed attach
    // leaves the PanelEntity completely unchanged.
    if (clamped.movable && entry.movable == null) {
      val movable = MovableComponent.createSystemMovable(session, scaleInZ = false)
      check(attachComponent(panel, movable)) { "Could not add MovableComponent to PanelEntity" }
      entry.movable = movable
    }

    val target = resolveTarget(clamped.anchor)
    val parent = parentOf(target)
    val parentChanged = panel.parent != parent
    if (parentChanged) {
      panel.parent = parent
    }
    panel.size = FloatSize2d(clamped.widthMeters, measurePanelHeightMeters(clamped, entry.view))
    if (
      !clamped.movable ||
        parentChanged ||
        target != entry.target ||
        clamped.anchor != entry.spec.anchor
    ) {
      panel.setPose(toSceneCorePose(clamped, target))
    }
    entry.target = target

    if (!clamped.movable && entry.movable != null) {
      panel.removeComponent(entry.movable!!)
      entry.movable = null
    }

    entry.spec = clamped
    listener?.onPanelUpdated(clamped, panel)
    return true
  }

  /** Unmounts and disposes the [PanelEntity] with [id]. */
  fun unmountPanel(id: String): Boolean {
    val key = id.trim()
    val entry = mounted.remove(key) ?: return false
    disposePanelSafely(entry)
    listener?.onPanelUnmounted(key)
    return true
  }

  /** Returns the mounted [PanelEntity] for [id], or `null` if not mounted. */
  fun panelEntity(id: String): PanelEntity? = mounted[id.trim()]?.entity

  /**
   * Returns the current pose of the mounted [PanelEntity] for [id] in activity space
   * (`Space.ACTIVITY`), or `null` if not mounted (parity with Web `getSpatialPanelPose(id)`
   * and iOS `XRLiveRealityKitSession.spatialPanelPose(for:)`).
   */
  fun getPanelPose(id: String): XRSpatialPanelPose? {
    val entity = mounted[id.trim()]?.entity ?: return null
    val pose = entity.getPose(Space.ACTIVITY)
    val t = pose.translation
    val r = pose.rotation
    return XRSpatialPanelPose(t.x, t.y, t.z, r.x, r.y, r.z, r.w)
  }

  /** Returns a snapshot of all currently mounted panel specs. */
  fun mountedPanels(): List<XRSpatialPanelSpec> = mounted.values.map { it.spec }

  /** Unmounts and disposes all mounted panels and unregisters lifecycle observers. */
  override fun close() = shutDown(disposeEntities = true)

  private fun disposePanelSafely(entry: MountedPanel) {
    val movable = entry.movable
    entry.movable = null
    try {
      movable?.let(entry.entity::removeComponent)
    } catch (_: IllegalStateException) {
      // Parent glTF entity may already have been disposed by the SceneCore session.
    }
    try {
      entry.entity.dispose()
    } catch (_: IllegalStateException) {
      // Already disposed.
    }
  }

  private fun shutDown(disposeEntities: Boolean) {
    if (closed) return
    closed = true
    lifecycleOwner.lifecycle.removeObserver(lifecycleObserver)
    val leaving = mounted.values.toList()
    mounted.clear()
    nodeTargets.clear()
    slotTargets.clear()
    // Pass 1: dispose every PanelEntity before invoking user callbacks so a throwing listener
    // can never leak remaining native windows/entities.
    if (disposeEntities) {
      for (entry in leaving) {
        disposePanelSafely(entry)
      }
    }
    // Pass 2: notify listener of unmounted panel ids.
    var firstError: Throwable? = null
    for (entry in leaving) {
      try {
        listener?.onPanelUnmounted(entry.spec.id)
      } catch (t: Throwable) {
        if (firstError == null) firstError = t else firstError.addSuppressed(t)
      }
    }
    if (firstError != null) throw firstError
  }

  private fun resolveTarget(anchor: XRSpatialPanelAnchor): PanelTarget? =
    when (anchor) {
      is XRSpatialPanelAnchor.Node -> nodeTargets[anchor.name]
      is XRSpatialPanelAnchor.Slot -> slotTargets[anchor.name]
      is XRSpatialPanelAnchor.Head,
      is XRSpatialPanelAnchor.World -> null
    }

  private fun parentOf(target: PanelTarget?): Entity = target?.entity ?: session.scene.activitySpace

  private fun measurePanelHeightMeters(spec: XRSpatialPanelSpec, view: View): Float {
    // Never invoke view.measure() on an already window-attached view (which would desync
    // SurfaceControlViewHost / ViewRootImpl) or on an unattached ComposeView lacking a recomposer.
    if (view.isAttachedToWindow) {
      val vw = view.width
      val vh = view.height
      if (vw > 0 && vh > 0) {
        return XRSpatialPanelMath.fitPanelHeightMeters(
          widthMeters = spec.widthMeters,
          maxHeightMeters = spec.maxHeightMeters,
          contentWidthPx = vw.toFloat(),
          contentHeightPx = vh.toFloat(),
        )
      }
      return spec.maxHeightMeters
    }
    if (view.javaClass.name.contains("ComposeView")) {
      return spec.maxHeightMeters
    }
    val rawW = spec.widthMeters * spec.dpi
    val rawH = spec.maxHeightMeters * spec.dpi
    val scale = minOf(1f, 2048f / maxOf(1f, rawW, rawH))
    val widthPx = (rawW * scale).roundToInt().coerceAtLeast(1)
    val maxHeightPx = (rawH * scale).roundToInt().coerceAtLeast(1)
    try {
      view.measure(
        View.MeasureSpec.makeMeasureSpec(widthPx, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(maxHeightPx, View.MeasureSpec.AT_MOST),
      )
    } catch (_: Throwable) {
      return spec.maxHeightMeters
    }
    val measuredH = view.measuredHeight
    if (measuredH <= 0 || measuredH >= maxHeightPx) return spec.maxHeightMeters
    return XRSpatialPanelMath.fitPanelHeightMeters(
      widthMeters = spec.widthMeters,
      maxHeightMeters = spec.maxHeightMeters,
      contentWidthPx = widthPx.toFloat(),
      contentHeightPx = measuredH.toFloat(),
    )
  }

  private fun toSceneCorePose(spec: XRSpatialPanelSpec, target: PanelTarget?): Pose {
    val entityFromNode =
      target?.entityFromNode?.takeIf { it.size == 16 }?.let { m -> FloatArray(16) { m[it].toFloat() } }
    val pose =
      XRSpatialPanelMath.computeLocalPose(
        spec = spec,
        targetWorldMatrix = entityFromNode,
        // A panel under a node faces the way the node does, not toward the viewer.
        headPosition = if (target == null) lastHeadPosition else null,
        parentedToTarget = target != null && entityFromNode == null,
        headOrientation = lastHeadOrientation,
        // SceneCore's activitySpace origin is already at eye level (not floor-relative +1.5m).
        defaultHeadY = 0f,
      )
    return Pose(
      Vector3(pose.x, pose.y, pose.z),
      Quaternion(pose.qx, pose.qy, pose.qz, pose.qw),
    )
  }

  private fun reparentMatchingPanels(predicate: (XRSpatialPanelAnchor) -> Boolean) {
    for (entry in mounted.values.toList()) {
      if (predicate(entry.spec.anchor)) {
        val target = resolveTarget(entry.spec.anchor)
        if (entry.target != target) {
          entry.target = target
          entry.entity.parent = parentOf(target)
          entry.entity.setPose(toSceneCorePose(entry.spec, target))
        }
      }
    }
  }
}
