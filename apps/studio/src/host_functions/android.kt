// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package com.google.aetherux.app.host

import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import com.google.aetherux.render.StateStore
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject

/**
 * Thin Android host primitives (`studio.host.*`) for Three-Live Studio.
 *
 * All orchestration, bridge HTTP+SSE, direct LLM edits, media-to-3D, camera
 * framing, bookmarks, and history live in shared `apps/studio/src/lib/` modules.
 */
object AppHostFunctions {
  internal const val PREFS_NAME = "three_live_studio"
  internal const val DEFAULT_BRIDGE_URL = "http://127.0.0.1:4310"
  internal const val MAX_SELECTED_MESHES = 50
  internal const val MAX_LINK_SCRIPT_BYTES = 128 * 1024
  internal const val PUBLIC_SCENES_BASE_URL = "https://google.github.io/three-live/scenes/"

  internal val defaultDemoScenes =
    listOf(
      DemoScene("espresso", "espresso.js", "thumb-espresso.jpg", "PBR · Variants", "Espresso", "Commercial E61 espresso machine with 4 switchable PBR finishes, brew group, and crema stream", listOf("artifact")),
      DemoScene("guest_house", "guest_house.js", "thumb-guest-house.jpg", "Architecture · Solar", "Guest House", "Modernist backyard guest house with cedar siding, furnished interior, and solar daylight", listOf("guest-house", "guesthouse")),
      DemoScene("robot_arm", "so101.glb", "thumb-robot-arm.jpg", "Robotics · Replay", "SO-101 Robot Arm", "Articulated 6-DOF SO-101 arm with live joint sliders, FK pose inspector, and gap-aware .tlrec pick-and-place replay", listOf("so101", "so-101", "robot-arm", "robotarm", "robot"), recording = "so101_pick_demo.tlrec", cameraOrbit = "42deg 68deg auto"),
      DemoScene("protein", "protein.js", "thumb-protein.jpg", "Science · Molecular", "Protein Complex", "80-residue folded ribbon protein with bound small-molecule ligand and hydrogen bonds", listOf("protein-complex", "molecule")),
      DemoScene("spheres", "living_room.js", "thumb-spheres.jpg", "Interior · Light", "Living Room", "Minimalist sunlit living room with walnut sofa, coffee table, and fluted ceramic & brass lamp", listOf("living_room", "living-room"), featured = false),
      DemoScene("cad", "cad_gears.js", "thumb-cad.jpg", "CAD · Animated", "CAD Gears", "Animated CNC-machined planetary gearbox with 2 motion clips, CSG billet carrier, and 16-tooth involute gears", listOf("cad_gears", "cad-gears"), autoplay = true),
      DemoScene("tsl", "holo_tsl.js", "thumb-tsl.jpg", "Shaders · TSL", "Holo TSL", "Loop-free TSL node materials with procedural Voronoi alloy core and animated Fresnel energy shield", listOf("holo_tsl", "holo-tsl")),
      DemoScene("instanced", "instanced_lattice.js", "thumb-instanced.jpg", "GPU Instancing", "Instanced Lattice", "125-instance hardware GPU crystal lattice around a glowing core", listOf("instanced_lattice", "instanced-lattice"), featured = false),
      DemoScene("pagoda", "pagoda.js", "thumb-pagoda.jpg", "Architecture", "Pagoda", "Traditional five-story timber Japanese pagoda (3.2m tall) with upturned eaves and bronze sorin spire", emptyList(), featured = false),
      DemoScene("ballpit", "ballpit.js", "thumb-ballpit.jpg", "XR · Physics", "Ballpit", "Live physics: tap a ball to toss it, or the table to toss them all", listOf("xr", "ball-pit")),
    )

  internal val io = Executors.newCachedThreadPool()
  internal val mainHandler = Handler(Looper.getMainLooper())
  internal val initialized = AtomicBoolean(false)
  internal val localOverrideSession = AtomicBoolean(false)
  internal val activeStateStore = AtomicReference<WeakReference<StateStore>?>(null)
  internal val snapshotsLock = Any()
  internal val navSnapshots = mutableMapOf<Int, SceneSnapshot>()
  internal val tempSnapshots = mutableMapOf<String, SceneSnapshot>()
  internal val tempSnapSeq = AtomicInteger(0)
  internal val pendingRawGlbThreeLive = AtomicReference<JSONObject?>(null)
  internal val pendingCompileSeq = AtomicLong(0L)
  internal val scriptCompileStartedAt = AtomicLong(0L)
  internal val pendingCompile = AtomicReference<PendingCompile?>(null)
  internal val isRestoringVersion = AtomicBoolean(false)
  internal val localPatchUndoDepth = AtomicInteger(0)
  internal val localNextVersion = AtomicInteger(1)
  internal val localVersions = mutableListOf<LocalVersion>()
  internal var activeLocalBaseCode: String? = null
  internal val activeLocalPatchJsons = mutableListOf<String>()
  internal val queuedReplayPatches = mutableListOf<JSONObject>()
  internal val activeBridgePendingPatches = mutableListOf<String>()
  internal val cameraActionRev = AtomicInteger(0)
  internal val savedBookmarksLock = Any()
  internal var savedBookmarks: List<JSONObject> = emptyList()
  internal var sceneBookmarkNames: List<String> = emptyList()
  internal val demoCatalog = mutableListOf<DemoScene>()

  @Volatile internal var hostOpenedScene = false
  @Volatile internal var userTouchedMood = false
  @Volatile internal var userTouchedView = false
  @Volatile internal var lastCameraTarget: String = ""
  @Volatile internal var sceneDefaultTarget: String = ""
  @Volatile internal var lastWalkPitchDeg: Double = Double.NaN
  @Volatile internal var lastViewerMood = ""
  @Volatile internal var lastViewerSolar: JSONObject? = null
  @Volatile internal var lastViewerConfigJson: String? = null
  @Volatile internal var activeExplicitSidecar: JSONObject? = null
  @Volatile internal var activeSceneThreeLiveApplied = false
  @Volatile internal var explicitLayersFromBridge = false
  @Volatile internal var loadedDemoId = ""
  @Volatile internal var loadedDemoSource = ""
  @Volatile internal var activeModelConfigUrl = ""
  @Volatile internal var activeDirectSource = ""
  internal var toastRunnable: Runnable? = null

  internal lateinit var appContext: Context
  internal lateinit var prefs: SharedPreferences

  fun registerAll(app: Context) {
    appContext = app.applicationContext
    prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    registerHostPrimitives()
    registerViewportHandlers()
    registerMediaPrimitives()
    registerTextAndPdfPrimitives()
  }
}
