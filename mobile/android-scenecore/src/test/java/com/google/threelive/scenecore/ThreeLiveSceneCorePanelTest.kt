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
import androidx.xr.scenecore.Entity
import androidx.xr.scenecore.MovableComponent
import androidx.xr.scenecore.PanelEntity
import androidx.xr.scenecore.scene
import androidx.xr.scenecore.testing.SceneCoreTestRule
import com.google.threelive.XRLiveSceneCoreHelper
import com.google.threelive.XRSpatialPanelAnchor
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

    assertTrue(panels.unmountPanel("controls"))
    assertFalse(panels.unmountPanel("controls"))
    assertNull(panels.panelEntity("controls"))
    assertEquals(listOf("mount:controls", "update:controls", "update:controls", "unmount:controls"), events)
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
  fun combineAppliersWiresGrabAndPanelTogether() {
    val grab = ThreeLiveSceneCoreGrab(session, activity, object : ThreeLiveGrabListener {})
    val autoPanels =
      ThreeLiveSceneCorePanel(
        session = session,
        lifecycleOwner = activity,
        slotViewFactory = { View(activity) },
      )
    try {
      val combined = ThreeLiveSceneCoreAppliers.combine(grab, autoPanels)
      val glb =
        glb("""{"name":"Part","extras":{"xr":{"grab":"1-hand","spatialSlot":"part-hud"}}}""")
      XRLiveSceneCoreHelper.applyTraitsFromGlb(glb, root, combined)
      idle()
      assertEquals(1, root.getComponentsOfType(MovableComponent::class.java).size)
      assertNotNull(autoPanels.panelEntity("part-hud"))
    } finally {
      autoPanels.close()
      grab.close()
    }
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
