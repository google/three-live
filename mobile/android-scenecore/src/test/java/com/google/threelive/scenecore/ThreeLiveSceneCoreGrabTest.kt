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

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.xr.runtime.Session
import androidx.xr.runtime.SessionCreateSuccess
import androidx.xr.runtime.math.Pose
import androidx.xr.runtime.math.Quaternion
import androidx.xr.runtime.math.Ray
import androidx.xr.runtime.math.Vector3
import androidx.xr.scenecore.AnchorPlacement
import androidx.xr.scenecore.Entity
import androidx.xr.scenecore.GltfModel
import androidx.xr.scenecore.GltfModelEntity
import androidx.xr.scenecore.InputEvent
import androidx.xr.scenecore.InteractableComponent
import androidx.xr.scenecore.MovableComponent
import androidx.xr.scenecore.PlaneOrientation
import androidx.xr.scenecore.PlaneSemanticType
import androidx.xr.scenecore.scene
import androidx.xr.scenecore.testing.InteractableComponentTester
import androidx.xr.scenecore.testing.MovableComponentTester
import androidx.xr.scenecore.testing.SceneCoreTestRule
import com.google.threelive.XRLiveNodeTraits
import com.google.threelive.XRLiveSceneCoreHelper
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Paths
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ThreeLiveSceneCoreGrabTest {
  @get:Rule val rule = SceneCoreTestRule()

  private val controller = Robolectric.buildActivity(ComponentActivity::class.java)
  private val events = mutableListOf<String>()
  private val ray = Ray(Vector3.Zero, Vector3.Forward)
  private lateinit var session: Session
  private lateinit var root: Entity
  private lateinit var grab: ThreeLiveSceneCoreGrab
  private var onStart: () -> Unit = {}
  private var onCancel: () -> Unit = {}

  private val listener =
    object : ThreeLiveGrabListener {
      override fun onGrabStart(entity: Entity, node: XRLiveNodeTraits) {
        events += "start ${node.name}"
        onStart()
      }

      override fun onGrabMove(entity: Entity, node: XRLiveNodeTraits, pose: Pose) {
        events += "move ${pose.translation.x}"
      }

      override fun onGrabEnd(entity: Entity, node: XRLiveNodeTraits) {
        events += "end"
      }

      override fun onGrabCancel(
        entity: Entity,
        node: XRLiveNodeTraits,
        reason: ThreeLiveGrabCancelReason,
      ) {
        events += "cancel ${reason.value}"
        onCancel()
      }
    }

  @Before
  fun setUp() {
    controller.setup()
    val activity = controller.get()
    val created = runBlocking { Session.create(activity, lifecycleOwner = activity) }
    session = (created as SessionCreateSuccess).session
    root = Entity.create(session, "root", Pose.Identity, session.scene.activitySpace)
    grab = ThreeLiveSceneCoreGrab(session, activity, listener)
  }

  @Test
  fun releaseEndsTheGrab() {
    bind("""{"name":"Box","extras":{"xr":{"grab":"1-hand"}}}""")
    hand().run {
      start()
      triggerOnMoveUpdate(ray, at(0.5f), Vector3.One)
      triggerOnMoveEnd(ray, at(0.5f), Vector3.One)
    }
    idle()
    assertEquals(listOf("start Box", "move 0.5", "end"), events)
  }

  @Test
  fun onlyGrabbableNodesAreBoundAndTheRootIsBoundOnce() {
    bind("""{"name":"Label","extras":{"xr":{"billboard":"spherical"}}}""")
    assertEquals(0, root.getComponentsOfType(MovableComponent::class.java).size)

    bind(
      """{"name":"A","extras":{"xr":{"grab":"1-hand"}}},{"name":"B","extras":{"xr":{"grab":"1-hand"}}}"""
    )
    assertEquals(1, root.getComponentsOfType(MovableComponent::class.java).size)
    hand().start()
    assertEquals(listOf("start A"), events)
  }

  @Test
  fun scaleInZFollowsTheScaleTrait() {
    bind(BOX)
    assertTrue(hand().isSystemMovable)
    assertFalse(hand().isScaleInZ)
    grab.close()

    grab = ThreeLiveSceneCoreGrab(session, controller.get(), listener)
    bind("""{"name":"Box","extras":{"xr":{"grab":"2-hand","scale":{"min":0.5,"max":2}}}}""")
    assertTrue(hand().isScaleInZ)
  }

  @Test
  fun onlyModelsWithTheAnchorTraitAreAnchorable() {
    val model = runBlocking { GltfModel.create(session, Paths.get("models/box.glb")) }
    val group = root
    root = GltfModelEntity.create(session, model, parent = group)
    bind(ON_TABLE)
    assertTrue(hand().isAnchorable)
    // An interrupted grab gets a new component, which has to be anchorable too.
    hand().start()
    input(InputEvent.Action.CANCEL)
    assertTrue(hand().isAnchorable)

    root = GltfModelEntity.create(session, model, parent = group)
    bind(BOX)
    assertFalse(hand().isAnchorable)

    // SceneCore throws if a plain entity is released near a surface.
    root = group
    bind(ON_TABLE)
    assertFalse(hand().isAnchorable)
    assertTrue(hand().isSystemMovable)
  }

  @Test
  fun anchorTraitValuesSelectSurfaces() {
    val labels = PlaneSemanticType.ALL
    val expected =
      mapOf(
        "horizontal" to AnchorPlacement.createForPlanes(setOf(PlaneOrientation.HORIZONTAL), labels),
        "vertical" to AnchorPlacement.createForPlanes(setOf(PlaneOrientation.VERTICAL), labels),
        "floor" to surface(PlaneSemanticType.FLOOR),
        "wall" to surface(PlaneSemanticType.WALL),
        "ceiling" to surface(PlaneSemanticType.CEILING),
        "table" to surface(PlaneSemanticType.TABLE),
      )
    for ((value, placement) in expected) assertEquals(value, placement, anchorPlacement(value))
    assertNull(anchorPlacement(null))
    assertNull(anchorPlacement("none"))
  }

  @Test
  fun twoHandsResizeAndMoveAModelUntilBothLetGo() {
    bindModel(RESIZABLE)
    val move = hand()
    assertFalse(move.isSystemMovable)
    root.setPose(at(1f))
    press(LEFT, -0.1f)
    move.start()
    press(RIGHT, 0.1f)
    drag(RIGHT, 0.2f)
    assertEquals(1.5f, root.getScale(), 1e-4f)
    assertEquals(1.05f, root.getPose().translation.x, 1e-4f)
    // SceneCore's own proposal, which jumps between the hands.
    move.triggerOnMoveUpdate(ray, at(9f), Vector3.One)
    idle()
    assertEquals(1.05f, root.getPose().translation.x, 1e-4f)
    // The trait's range.
    drag(RIGHT, 5f)
    assertEquals(2f, root.getScale(), 1e-4f)
    drag(RIGHT, -0.1f)
    assertEquals(0.5f, root.getScale(), 1e-4f)
    drag(RIGHT, 0.1f)

    release(LEFT, -0.1f)
    move.triggerOnMoveEnd(ray, at(9f), Vector3.One)
    idle()
    drag(RIGHT, 3f)
    assertFalse("end" in events)
    release(RIGHT, 3f)
    assertEquals(1, events.count { it == "start Box" })
    assertEquals("end", events.last())
    assertEquals(1f, root.getScale(), 1e-4f)
    assertEquals(1f, root.getPose().translation.x, 1e-4f)
  }

  @Test
  fun oneHandMovesAResizableModel() {
    bindModel(RESIZABLE)
    press(RIGHT, 0f)
    val move = hand()
    move.start()
    move.triggerOnMoveUpdate(ray, at(0.5f), Vector3.One)
    idle()
    assertEquals(0.5f, root.getPose().translation.x, 1e-4f)
    release(RIGHT, 0.6f)
    move.triggerOnMoveEnd(ray, at(0.6f), Vector3.One)
    idle()
    assertEquals(0.6f, root.getPose().translation.x, 1e-4f)
    assertEquals(1f, root.getScale(), 1e-4f)
    assertEquals(listOf("start Box", "move 0.5", "end"), events)
  }

  @Test
  fun gazeResizesByTheAngleBetweenTheHands() {
    bindModel(RESIZABLE)
    root.setPose(Pose(Vector3(0f, 0f, -2f), Quaternion.Identity))
    fun gaze(pointer: InputEvent.Pointer, action: InputEvent.Action, x: Float) =
      input(action, pointer, InputEvent.Source.GAZE_AND_GESTURE, direction = Vector3(x, 0f, -1f))
    gaze(LEFT, InputEvent.Action.DOWN, -0.1f)
    gaze(RIGHT, InputEvent.Action.DOWN, 0.1f)
    gaze(LEFT, InputEvent.Action.MOVE, -0.15f)
    gaze(RIGHT, InputEvent.Action.MOVE, 0.15f)
    assertEquals(1.5f, root.getScale(), 0.02f)
    assertEquals(0f, root.getPose().translation.x, 1e-4f)
  }

  @Test
  fun handsThatStartTogetherDoNotMakeTheSizeJump() {
    bindModel(RESIZABLE)
    press(LEFT, 0f)
    press(RIGHT, 0f)
    drag(RIGHT, 0.01f)
    assertEquals(1.2f, root.getScale(), 1e-4f)
  }

  @Test
  fun canceledInputDuringATwoHandGrabCancelsOnce() {
    bindModel(RESIZABLE)
    press(LEFT, -0.1f)
    press(RIGHT, 0.1f)
    input(InputEvent.Action.CANCEL, RIGHT)
    drag(LEFT, -0.5f)
    release(LEFT, -0.5f)
    assertEquals(listOf("start Box", "cancel input-lost"), events)
    assertEquals(1f, root.getScale(), 1e-4f)
  }

  @Test
  fun closingWhenATwoHandGrabStartsIsSafe() {
    onStart = { grab.close() }
    bindModel(RESIZABLE)
    press(LEFT, -0.1f)
    press(RIGHT, 0.1f)
    assertEquals(listOf("start Box", "cancel session-end"), events)
    assertEquals(0, root.getComponentsOfType(MovableComponent::class.java).size)
  }

  @Test
  fun onlyModelsThatAllowItAreResized() {
    for (nodes in listOf(BOX, ON_TABLE.replace("1-hand", "2-hand"))) {
      bindModel(nodes)
      press(LEFT, -0.1f)
      press(RIGHT, 0.1f)
      drag(RIGHT, 0.5f)
      assertEquals(nodes, 1f, root.getScale(), 1e-4f)
    }
    bindModel(BOX.replace("1-hand", "2-hand"))
    press(LEFT, -0.1f)
    press(RIGHT, 0.1f)
    drag(RIGHT, 5f)
    assertEquals("default range", 5f, root.getScale(), 1e-4f)
  }

  @Test
  fun aSecondHandDoesNotStartAnotherGrab() {
    bind(BOX)
    val hands = listOf(hand(), hand())
    hands.forEach { it.start() }
    hands.forEach { it.triggerOnMoveEnd(ray, at(0f), Vector3.One) }
    idle()
    assertEquals(listOf("start Box", "end"), events)
  }

  @Test
  fun canceledInputCancelsOnceAndTheEntityCanBeGrabbedAgain() {
    bind(BOX)
    hand().start()
    val interrupted = root.getComponentsOfType(MovableComponent::class.java).single()
    input(InputEvent.Action.CANCEL)
    input(InputEvent.Action.CANCEL)
    assertEquals(listOf("start Box", "cancel input-lost"), events)
    // A new component, so that SceneCore stops the move it still considers in progress.
    assertNotSame(interrupted, root.getComponentsOfType(MovableComponent::class.java).single())

    hand().run {
      start()
      triggerOnMoveEnd(ray, at(0f), Vector3.One)
    }
    idle()
    assertEquals(listOf("start Box", "end"), events.drop(2))
  }

  @Test
  fun canceledInputWithoutAGrabIsNotReported() {
    bind(BOX)
    input(InputEvent.Action.CANCEL)
    assertEquals(emptyList<String>(), events)
  }

  @Test
  fun pausingCancelsAndTheEntityCanBeGrabbedAfterResuming() {
    bind(BOX)
    hand().start()
    controller.pause()
    idle()
    assertEquals(listOf("start Box", "cancel session-hidden"), events)
    controller.resume()
    hand().start()
    assertEquals("start Box", events.last())
  }

  @Test
  fun leavingFullSpaceCancels() {
    bind(BOX)
    hand().start()
    session.scene.requestHomeSpace()
    idle()
    assertEquals(listOf("start Box", "cancel session-hidden"), events)
  }

  @Test
  fun closingCancelsAndRemovesTheComponents() {
    bind(BOX)
    hand().start()
    grab.close()
    grab.close()
    assertEquals(listOf("start Box", "cancel session-end"), events)
    assertEquals(0, root.getComponentsOfType(MovableComponent::class.java).size)
    assertEquals(0, root.getComponentsOfType(InteractableComponent::class.java).size)
  }

  @Test
  fun closingFromTheListenerIsSafe() {
    bind(BOX)
    hand().start()
    onCancel = grab::close
    input(InputEvent.Action.CANCEL)
    assertEquals(listOf("start Box", "cancel input-lost"), events)
    assertEquals(0, root.getComponentsOfType(MovableComponent::class.java).size)
  }

  @Test
  fun destroyingTheActivityReportsOneCancel() {
    bind(BOX)
    hand().start()
    controller.pause().stop().destroy()
    idle()
    assertEquals(listOf("start Box", "cancel session-hidden"), events)
  }

  @Test
  fun failedInteractableAttachRollsBackMovableComponent() {
    val failingGrab =
      ThreeLiveSceneCoreGrab(session, controller.get(), listener) { entity, component ->
        if (component is InteractableComponent) false else entity.addComponent(component)
      }
    try {
      assertThrows(IllegalStateException::class.java) {
        XRLiveSceneCoreHelper.applyTraitsFromGlb(glb(BOX), root, failingGrab)
      }
      assertEquals(0, root.getComponentsOfType(MovableComponent::class.java).size)
      assertEquals(0, root.getComponentsOfType(InteractableComponent::class.java).size)
    } finally {
      failingGrab.close()
    }
  }

  private fun bind(nodes: String) {
    XRLiveSceneCoreHelper.applyTraitsFromGlb(glb(nodes), root, grab)
    idle()
  }

  /** Binds [nodes] to a new model. */
  private fun bindModel(nodes: String) {
    val model = runBlocking { GltfModel.create(session, Paths.get("models/box.glb")) }
    root = GltfModelEntity.create(session, model, parent = session.scene.activitySpace)
    bind(nodes)
  }

  private fun surface(type: PlaneSemanticType) =
    AnchorPlacement.createForPlanes(PlaneOrientation.ALL, setOf(type))

  private fun hand(): MovableComponentTester =
    rule.createTester(root.getComponentsOfType(MovableComponent::class.java).single())

  private fun MovableComponentTester.start() {
    triggerOnMoveStart(ray, root.getPose(), Vector3.One, checkNotNull(root.parent))
    idle()
  }

  private fun press(hand: InputEvent.Pointer, x: Float) =
    input(InputEvent.Action.DOWN, hand, origin = Vector3(x, 0f, 0f))

  private fun drag(hand: InputEvent.Pointer, x: Float) =
    input(InputEvent.Action.MOVE, hand, origin = Vector3(x, 0f, 0f))

  private fun release(hand: InputEvent.Pointer, x: Float) =
    input(InputEvent.Action.UP, hand, origin = Vector3(x, 0f, 0f))

  private fun input(
    action: InputEvent.Action,
    hand: InputEvent.Pointer = RIGHT,
    source: InputEvent.Source = InputEvent.Source.HANDS,
    origin: Vector3 = Vector3.Zero,
    direction: Vector3 = Vector3.Forward,
  ) {
    val component = root.getComponentsOfType(InteractableComponent::class.java).single()
    rule
      .createTester<InteractableComponentTester>(component)
      .triggerOnInputEvent(
        InputEvent(
          source = source,
          pointerType = hand,
          timestamp = 0,
          origin = origin,
          direction = direction,
          action = action,
        )
      )
    idle()
  }

  private fun at(x: Float) = Pose(Vector3(x, 0f, 0f), Quaternion.Identity)

  private fun idle() = shadowOf(Looper.getMainLooper()).idle()

  private fun glb(nodes: String): ByteBuffer {
    val json = """{"asset":{"version":"2.0"},"nodes":[$nodes]}""".toByteArray()
    val padded = (json.size + 3) and -4
    val out = ByteBuffer.allocateDirect(20 + padded).order(ByteOrder.LITTLE_ENDIAN)
    out.putInt(0x46546C67).putInt(2).putInt(20 + padded)
    out.putInt(padded).putInt(0x4E4F534A).put(json)
    while (out.hasRemaining()) out.put(0x20)
    out.rewind()
    return out
  }

  private companion object {
    const val BOX = """{"name":"Box","extras":{"xr":{"grab":"1-hand"}}}"""
    const val RESIZABLE =
      """{"name":"Box","extras":{"xr":{"grab":"2-hand","scale":{"min":0.5,"max":2}}}}"""
    val LEFT = InputEvent.Pointer.LEFT
    val RIGHT = InputEvent.Pointer.RIGHT
    const val ON_TABLE =
      """{"name":"Lamp","extras":{"xr":{"grab":"1-hand","anchor":"table"}}}"""
  }
}
