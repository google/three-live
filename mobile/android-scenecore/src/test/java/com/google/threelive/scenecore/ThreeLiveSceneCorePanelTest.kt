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
import android.view.View
import androidx.activity.ComponentActivity
import androidx.xr.runtime.Session
import androidx.xr.runtime.SessionCreateSuccess
import androidx.xr.runtime.math.Pose
import androidx.xr.runtime.math.Vector3
import androidx.xr.scenecore.Entity
import androidx.xr.scenecore.MovableComponent
import androidx.xr.scenecore.PanelEntity
import androidx.xr.scenecore.scene
import androidx.xr.scenecore.testing.SceneCoreTestRule
import com.google.threelive.SceneCoreComponentApplier
import com.google.threelive.XRLiveNodeTraits
import com.google.threelive.XRLiveSceneCoreHelper
import com.google.threelive.XRSpatialPanelAnchor
import com.google.threelive.XRSpatialPanelBillboard
import com.google.threelive.XRSpatialPanelSpec
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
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
class ThreeLiveSceneCorePanelTest {
  @get:Rule val rule = SceneCoreTestRule()

  private val controller = Robolectric.buildActivity(ComponentActivity::class.java)
  private val events = mutableListOf<String>()
  private lateinit var activity: ComponentActivity
  private lateinit var session: Session
  private lateinit var root: Entity
  private lateinit var panels: ThreeLiveSceneCorePanel

  private val listener =
    object : ThreeLivePanelListener {
      override fun onPanelMounted(spec: XRSpatialPanelSpec, panel: PanelEntity) {
        events += "mount:${spec.id}"
      }

      override fun onPanelUpdated(spec: XRSpatialPanelSpec, panel: PanelEntity) {
        events += "update:${spec.id}"
      }

      override fun onPanelUnmounted(id: String) {
        events += "unmount:$id"
      }
    }

  @Before
  fun setUp() {
    controller.setup()
    activity = controller.get()
    val created = runBlocking { Session.create(activity, lifecycleOwner = activity) }
    session = (created as SessionCreateSuccess).session
    root = Entity.create(session, "root", Pose.Identity, session.scene.activitySpace)
    panels = ThreeLiveSceneCorePanel(session, activity, listener = listener)
  }

  @Test
  fun mountUpdateAndUnmountPanelEntity() {
    val spec =
      XRSpatialPanelSpec(
        id = "controls",
        anchor = XRSpatialPanelAnchor.World(x = 0.25f, y = 1.3f, z = -1.1f),
        widthMeters = 0.5f,
        maxHeightMeters = 0.35f,
        movable = false,
      )
    val entity = panels.mountPanel(spec, View(activity))
    idle()

    assertSame(entity, panels.panelEntity("controls"))
    assertEquals(session.scene.activitySpace, entity.parent)
    assertEquals(0.5f, entity.size.width, 1e-4f)
    assertEquals(0.35f, entity.size.height, 1e-4f)
    assertEquals(0.25f, entity.getPose().translation.x, 1e-4f)
    assertEquals(0, entity.getComponentsOfType(MovableComponent::class.java).size)

    assertTrue(
      panels.updatePanel(
        spec.copy(
          anchor = XRSpatialPanelAnchor.World(x = -0.4f, y = 1.5f, z = -0.9f),
          widthMeters = 0.7f,
          maxHeightMeters = 0.45f,
          movable = true,
        )
      )
    )
    idle()
    assertEquals(0.7f, entity.size.width, 1e-4f)
    assertEquals(0.45f, entity.size.height, 1e-4f)
    assertEquals(-0.4f, entity.getPose().translation.x, 1e-4f)
    assertEquals(1, entity.getComponentsOfType(MovableComponent::class.java).size)

    // Toggling movable back off detaches MovableComponent.
    assertTrue(panels.updatePanel(spec.copy(movable = false)))
    assertEquals(0, entity.getComponentsOfType(MovableComponent::class.java).size)

    assertTrue(panels.unmountPanel(" controls "))
    assertFalse(panels.unmountPanel("controls"))
    assertNull(panels.panelEntity("controls"))
    assertEquals(listOf("mount:controls", "update:controls", "update:controls", "unmount:controls"), events)
  }

  @Test
  fun failedMovableAttachOnUpdateLeavesLivePanelUntouched() {
    var allowAttach = true
    val flaky =
      ThreeLiveSceneCorePanel(
        session = session,
        lifecycleOwner = activity,
        slotViewFactory = null,
        listener = listener,
      ) { entity, comp -> if (allowAttach) entity.addComponent(comp) else false }
    try {
      val initial =
        XRSpatialPanelSpec(
          id = "atomic",
          anchor = XRSpatialPanelAnchor.World(x = 0.2f, y = 1.0f, z = -1.0f),
          widthMeters = 0.4f,
          maxHeightMeters = 0.3f,
          movable = false,
        )
      val entity = flaky.mountPanel(initial, View(activity))
      allowAttach = false
      assertThrows(IllegalStateException::class.java) {
        flaky.updatePanel(
          initial.copy(
            anchor = XRSpatialPanelAnchor.World(x = 9.0f, y = 9.0f, z = -9.0f),
            widthMeters = 1.2f,
            movable = true,
          )
        )
      }
      // Live PanelEntity size and pose must remain untouched after failed attach.
      assertEquals(0.4f, entity.size.width, 1e-4f)
      assertEquals(0.2f, entity.getPose().translation.x, 1e-4f)
      assertEquals(0, entity.getComponentsOfType(MovableComponent::class.java).size)
    } finally {
      flaky.close()
    }
  }

  @Test
  fun headAnchorUsesEyeLevelOriginAndUpdateHeadPoseDrivesBillboard() {
    val entity =
      panels.mountPanel(
        XRSpatialPanelSpec(
          id = "hud",
          anchor = XRSpatialPanelAnchor.Head(distance = 1.2f),
          billboard = XRSpatialPanelBillboard.Y,
        ),
        View(activity),
      )
    // activitySpace origin is eye-level (y == 0), NOT floor-relative +1.5m.
    assertEquals(0f, entity.getPose().translation.y, 1e-4f)
    assertEquals(-1.2f, entity.getPose().translation.z, 1e-4f)

    // Moving viewer head updates Head anchor & Y-billboard orientation.
    panels.updateHeadPose(position = floatArrayOf(1.0f, 0.2f, 0.0f))
    assertEquals(1.0f, entity.getPose().translation.x, 1e-4f)
    assertEquals(0.2f, entity.getPose().translation.y, 1e-4f)
  }

  @Test
  fun onAttachSpatialPanelReparentsNodePanelsAndAvoidsDuplicateSlotAutoMount() {
    var factoryCalls = 0
    val autoPanels =
      ThreeLiveSceneCorePanel(
        session = session,
        lifecycleOwner = activity,
        slotViewFactory = {
          factoryCalls++
          View(activity)
        },
      )
    try {
      // Mount a custom-id panel on slot "info-card" AND a Node-anchored panel on "Engine" BEFORE GLB load.
      val customSlotPanel =
        autoPanels.mountPanel(
          XRSpatialPanelSpec(id = "custom-info", anchor = XRSpatialPanelAnchor.Slot("info-card")),
          View(activity),
        )
      val nodePanel =
        autoPanels.mountPanel(
          XRSpatialPanelSpec(id = "engine-node", anchor = XRSpatialPanelAnchor.Node("Engine")),
          View(activity),
        )
      val glb = glb("""{"name":"Engine","extras":{"xr":{"spatialSlot":"info-card"}}}""")
      XRLiveSceneCoreHelper.applyTraitsFromGlb(glb, root, autoPanels)
      idle()

      assertSame(root, customSlotPanel.parent)
      assertSame(root, nodePanel.parent)
      assertEquals(0, factoryCalls)
      assertEquals(2, autoPanels.mountedPanels().size)
    } finally {
      autoPanels.close()
    }
  }

  @Test
  fun gltfSpatialSlotAutoMountsAndParentsToTargetEntity() {
    val autoPanels =
      ThreeLiveSceneCorePanel(
        session = session,
        lifecycleOwner = activity,
        slotViewFactory = { spec -> if (spec.id == "info-card") View(activity) else null },
        listener = listener,
      )
    try {
      val glb =
        glb(
          """{"name":"Engine","extras":{"xr":{"spatialSlot":"info-card","grab":"1-hand"}}}"""
        )
      XRLiveSceneCoreHelper.applyTraitsFromGlb(glb, root, autoPanels)
      idle()

      val panel = autoPanels.panelEntity("info-card")
      assertNotNull(panel)
      assertSame(root, panel!!.parent)
      assertEquals(1, panel.getComponentsOfType(MovableComponent::class.java).size)
    } finally {
      autoPanels.close()
    }
  }

  @Test
  fun lateNodeRegistrationReparentsExistingNodeAnchoredPanel() {
    val panel =
      panels.mountPanel(
        XRSpatialPanelSpec(
          id = "callout",
          anchor = XRSpatialPanelAnchor.Node(name = "Turbine", offsetY = 0.3f),
        ),
        View(activity),
      )
    assertSame(session.scene.activitySpace, panel.parent)

    val turbine = Entity.create(session, "Turbine", Pose.Identity, root)
    panels.registerNodeEntity("Turbine", turbine)
    assertSame(turbine, panel.parent)
    assertEquals(0.3f, panel.getPose().translation.y, 1e-4f)
  }

  @Test
  fun failedMovableAttachRollsBackPanelEntityAndLeavesRegistryClean() {
    val failing =
      ThreeLiveSceneCorePanel(
        session = session,
        lifecycleOwner = activity,
        slotViewFactory = null,
        listener = listener,
      ) { _, _ -> false }
    try {
      assertThrows(IllegalStateException::class.java) {
        failing.mountPanel(
          XRSpatialPanelSpec(
            id = "broken",
            anchor = XRSpatialPanelAnchor.Head(),
            movable = true,
          ),
          View(activity),
        )
      }
      assertNull(failing.panelEntity("broken"))
      assertTrue(failing.mountedPanels().isEmpty())
      assertTrue(events.isEmpty())
    } finally {
      failing.close()
    }
  }

  @Test
  fun combineAppliersWiresGrabPanelAndExtraTraitHooksTogether() {
    val grab = ThreeLiveSceneCoreGrab(session, activity, object : ThreeLiveGrabListener {})
    val autoPanels =
      ThreeLiveSceneCorePanel(
        session = session,
        lifecycleOwner = activity,
        slotViewFactory = { View(activity) },
      )
    val forwardedHooks = mutableListOf<String>()
    val observer =
      object : SceneCoreComponentApplier<Entity> {
        override fun onAttachFollow(entity: Entity, node: XRLiveNodeTraits) {
          forwardedHooks += "follow:${node.name}"
        }

        override fun onAttachOutline(entity: Entity, node: XRLiveNodeTraits) {
          forwardedHooks += "outline:${node.name}"
        }
      }
    try {
      val combined = ThreeLiveSceneCoreAppliers.combine(grab, autoPanels, observer)
      val glb =
        glb(
          """{"name":"Part","extras":{"xr":{"grab":"1-hand","spatialSlot":"part-hud","follow":"head","outline":{"color":"#ff0000"}}}}"""
        )
      XRLiveSceneCoreHelper.applyTraitsFromGlb(glb, root, combined)
      idle()
      assertEquals(1, root.getComponentsOfType(MovableComponent::class.java).size)
      assertNotNull(autoPanels.panelEntity("part-hud"))
      assertTrue("follow:Part" in forwardedHooks)
      assertTrue("outline:Part" in forwardedHooks)
    } finally {
      autoPanels.close()
      grab.close()
    }
  }

  @Test
  fun closeDisposesAllPanelsEvenIfListenerThrows() {
    var notified = 0
    val throwingPanels =
      ThreeLiveSceneCorePanel(
        session = session,
        lifecycleOwner = activity,
        listener =
          object : ThreeLivePanelListener {
            override fun onPanelUnmounted(id: String) {
              notified++
              throw IllegalStateException("boom:$id")
            }
          },
      )
    throwingPanels.mountPanel(XRSpatialPanelSpec("p1", XRSpatialPanelAnchor.Head()), View(activity))
    throwingPanels.mountPanel(XRSpatialPanelSpec("p2", XRSpatialPanelAnchor.Head()), View(activity))
    assertThrows(IllegalStateException::class.java) { throwingPanels.close() }
    assertEquals(2, notified)
    assertTrue(throwingPanels.mountedPanels().isEmpty())
  }

  @Test
  fun movablePanelStaysWhereTheUserPutItUntilItsAnchorChanges() {
    val spec =
      XRSpatialPanelSpec(
        id = "moved",
        anchor = XRSpatialPanelAnchor.World(x = 0f, y = 1f, z = -1f),
        movable = true,
      )
    val entity = panels.mountPanel(spec, View(activity))
    entity.setPose(Pose(Vector3(0.7f, 1.2f, -0.5f)))

    panels.updateHeadPose(position = floatArrayOf(1f, 0f, 0f))
    assertTranslation(0.7f, 1.2f, -0.5f, entity)

    assertTrue(panels.updatePanel(spec.copy(widthMeters = 0.8f)))
    assertEquals(0.8f, entity.size.width, 1e-4f)
    assertTranslation(0.7f, 1.2f, -0.5f, entity)

    val elsewhere = XRSpatialPanelAnchor.World(x = -1f, y = 1f, z = -1f)
    assertTrue(panels.updatePanel(spec.copy(anchor = elsewhere)))
    assertTranslation(-1f, 1f, -1f, entity)
  }

  @Test
  fun slotPanelsSitAtTheirOwnNodes() {
    val glb =
      glb(
        """{"name":"Car","translation":[0,0,2],"scale":[2,2,2],"children":[1,2]},""" +
          """{"name":"Left","translation":[-1,0,0],"extras":{"xr":{"spatialSlot":"left"}}},""" +
          """{"name":"Right","translation":[1,0,0],"rotation":[0,0.70710678,0,0.70710678],""" +
          """"extras":{"xr":{"spatialSlot":"right"}}}"""
      )
    // One panel is mounted before the GLB loads and one after.
    val left =
      panels.mountPanel(
        XRSpatialPanelSpec("l", XRSpatialPanelAnchor.Slot("left")),
        View(activity),
      )
    XRLiveSceneCoreHelper.applyTraitsFromGlb(glb, root, panels)
    val right =
      panels.mountPanel(
        XRSpatialPanelSpec("r", XRSpatialPanelAnchor.Slot("right", offsetZ = 0.5f)),
        View(activity),
      )

    assertSame(root, left.parent)
    assertSame(root, right.parent)
    assertTranslation(-2f, 0f, 2f, left)
    // The offset follows the node's quarter turn about Y and its parent's scale of 2.
    assertTranslation(3f, 0f, 2f, right)
    assertEquals(0.7071f, right.getPose().rotation.y, 1e-3f)

    // A slot entity registered by the app is the node itself, so no offset applies.
    val own = Entity.create(session, "own", Pose.Identity, root)
    panels.registerSlotEntity("left", own)
    assertSame(own, left.parent)
    assertTranslation(0f, 0f, 0f, left)
  }

  @Test
  fun mountPanelAutoFitsCompactViewHeightAndExposesPose() {
    val compactView =
      object : View(activity) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
          val w = MeasureSpec.getSize(widthMeasureSpec)
          setMeasuredDimension(w, (w * 0.5f).toInt())
        }
      }
    val spec =
      XRSpatialPanelSpec(
        id = "compact",
        anchor = XRSpatialPanelAnchor.World(x = 0.2f, y = 1.1f, z = -1.5f),
        widthMeters = 0.48f,
        maxHeightMeters = 0.60f,
        dpi = 1000,
      )
    val entity = panels.mountPanel(spec, compactView)
    assertEquals(0.48f, entity.size.width, 1e-4f)
    assertEquals(0.24f, entity.size.height, 1e-3f)

    val queriedPose = panels.getPanelPose("compact")
    assertNotNull(queriedPose)
    assertEquals(0.2f, queriedPose!!.x, 1e-4f)
    assertEquals(1.1f, queriedPose.y, 1e-4f)
    assertEquals(-1.5f, queriedPose.z, 1e-4f)
    assertNull(panels.getPanelPose("missing"))

    // Slot-anchored panel pose is returned in Space.ACTIVITY (parent world + local offset).
    val slotParent = Entity.create(session, "slotParent", Pose(Vector3(2f, 0.5f, -3f)), root)
    panels.registerSlotEntity("card", slotParent)
    panels.mountPanel(
      XRSpatialPanelSpec(
        id = "slot-card",
        anchor = XRSpatialPanelAnchor.Slot("card", offsetX = 0.5f, offsetY = 0.25f),
      ),
      View(activity),
    )
    val slotPose = panels.getPanelPose("slot-card")
    assertNotNull(slotPose)
    assertEquals(2.5f, slotPose!!.x, 1e-4f)
    assertEquals(0.75f, slotPose.y, 1e-4f)
    assertEquals(-3f, slotPose.z, 1e-4f)
  }

  @Test
  fun closeAndDestroyAreIdempotentAndCleanUpPanels() {
    panels.mountPanel(XRSpatialPanelSpec("a", XRSpatialPanelAnchor.Head()), View(activity))
    panels.close()
    panels.close()
    assertTrue(panels.mountedPanels().isEmpty())
    assertEquals(listOf("mount:a", "unmount:a"), events)

    val second = ThreeLiveSceneCorePanel(session, activity, listener = listener)
    second.mountPanel(XRSpatialPanelSpec("b", XRSpatialPanelAnchor.Head()), View(activity))
    controller.pause().stop().destroy()
    idle()
    assertTrue(second.mountedPanels().isEmpty())
    assertEquals("unmount:b", events.last())
  }

  private fun assertTranslation(x: Float, y: Float, z: Float, entity: Entity) {
    val t = entity.getPose().translation
    assertEquals(x, t.x, 1e-4f)
    assertEquals(y, t.y, 1e-4f)
    assertEquals(z, t.z, 1e-4f)
  }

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
}
