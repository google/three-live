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
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.google.aetherux.adapter.DeviceHardware
import com.google.aetherux.adapter.PickedFile
import java.net.HttpURLConnection
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.floor
import org.json.JSONObject

/**
 * Native Android host functions for Three-Live Studio (`Aether.host("studio.*")`).
 *
 * Mirrors `src/host_functions/web.ts` for local/remote bridge HTTP+SSE (e.g.
 * `adb reverse tcp:4310 tcp:4310` -> `http://127.0.0.1:4310`), standalone Direct
 * LLM API editing (Tier 1 fast patches via `editPayload`/`editRevision` and
 * Tier 2 `.js` edits compiled by the single-Boa `@aether/three-live` module),
 * and native `OpenDocument` file picking via `DeviceHardware.showFilePicker`.
 */
object AppHostFunctions {
  internal const val PREFS_NAME = "three_live_studio"
  internal const val DEFAULT_BRIDGE_URL = "http://127.0.0.1:4310"
  internal const val HTTP_TIMEOUT_MS = 120_000
  internal const val MAX_SELECTED_MESHES = 50
  internal const val DEFAULT_TIME_OF_DAY = 12.0
  internal const val MAX_LINK_SCRIPT_BYTES = 128 * 1024
  internal const val MAX_LINK_PAYLOAD_CHARS = 64 * 1024
  internal const val PUBLIC_STUDIO_URL = "https://google.github.io/three-live/studio/"
  internal const val PUBLIC_SCENES_BASE_URL = "https://google.github.io/three-live/scenes/"
  internal const val MAX_DIRECT_MEDIA_FILES = 8
  internal const val MAX_DIRECT_MEDIA_TOTAL_BYTES = 20L * 1024L * 1024L
  internal const val MAX_DIRECT_PDF_PAGES = 8
  internal const val MAX_DIRECT_RASTER_PARTS = 16
  internal const val DIRECT_MEDIA_MAX_IMAGE_EDGE = 1600
  internal const val DIRECT_MEDIA_VISUAL_TURNS = 2
  internal const val DIRECT_MEDIA_REPAIR_TURNS = 1
  internal const val SAMPLE_ADU_PROMPT =
    "Build the Pacific ADU from these 5 architectural sheets in meters (+Y up). Match overall footprint, 14° shed roof, door/window schedule (tags, sizes, sills, swings/pocket cavity), kitchen/bath fixtures, interior/exterior finishes, and curated bookmarks."
  internal const val DEFAULT_ARCH_PROMPT =
    "Build an accurate 3D architectural model from these drawing sheet(s) in meters (+Y up). Match overall footprint, roof geometry, door/window schedule (sizes, sills, swings/pocket cavities), interior layout, fixtures, finishes, and curated bookmarks."
  internal const val DIRECT_MEDIA_SYSTEM_PROMPT =
    "You create a complete standalone Three.js scene script for Three-Live matching the supplied reference image(s) or PDF sheet(s). " +
      "Reply with ONLY a single ```js code block (no prose before or after). " +
      "Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). " +
      "No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up). Give meshes clean semantic names."
  internal const val DIRECT_PROMPT_SYSTEM_PROMPT =
    "You create a complete standalone Three.js scene script for Three-Live from the user's text description. " +
      "Reply with ONLY a single ```js code block (no prose before or after). " +
      "Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). " +
      "No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up) with grounded geometry, cohesive PBR materials, balanced lighting, and clean semantic mesh names."
  internal const val DEFAULT_GEMINI_IMAGE_MODEL = "gemini-2.5-flash-image"
  internal const val DEFAULT_OPENAI_IMAGE_MODEL = "gpt-image-1"
  internal const val PHOTOREAL_GEOMETRY_LOCK =
    "Convert this 3D rendering into a photorealistic architectural/product photograph. " +
      "Preserve the EXACT camera angle, perspective, framing, geometry, openings, furniture, " +
      "and object placement — do NOT add, remove, move, or reshape architectural elements or mullions."
  internal val PHOTO_MONTHS =
    listOf(
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    )
  internal val PHOTO_COMPASS_8 = listOf("N", "NE", "E", "SE", "S", "SW", "W", "NW")
  internal val PHOTO_NOISE_NAME_RE =
    Regex(
      "^(?:scene|root|rootnode|node|mesh|object|group|default|defaultmaterial|material|mat|primitive|unnamed|batch)[\\s_#-]*\\d*$",
      RegexOption.IGNORE_CASE,
    )

  internal val defaultDemoScenes =
    listOf(
      DemoScene("espresso", "espresso.js", "thumb-espresso.jpg", "PBR · Product", "Espresso", "Commercial E61 espresso machine with brushed steel body, brew group, and crema stream", listOf("artifact")),
      DemoScene("spheres", "living_room.js", "thumb-spheres.jpg", "Interior · Light", "Living Room", "Minimalist sunlit living room with walnut sofa, coffee table, and fluted ceramic & brass lamp", listOf("living_room", "living-room")),
      DemoScene("cad", "cad_gears.js", "thumb-cad.jpg", "CAD · CSG", "CAD Gears", "CNC-machined planetary gearbox with CSG billet carrier, 16-tooth involute gears, and instanced bolts", listOf("cad_gears", "cad-gears")),
      DemoScene("tsl", "holo_tsl.js", "thumb-tsl.jpg", "Shaders · TSL", "Holo TSL", "Loop-free TSL node materials with procedural Voronoi alloy core and animated Fresnel energy shield", listOf("holo_tsl", "holo-tsl")),
      DemoScene("instanced", "instanced_lattice.js", "thumb-instanced.jpg", "GPU Instancing", "Instanced Lattice", "125-instance hardware GPU crystal lattice around a glowing core", listOf("instanced_lattice", "instanced-lattice"), featured = false),
      DemoScene("pagoda", "pagoda.js", "thumb-pagoda.jpg", "Architecture", "Pagoda", "Traditional five-story timber Japanese pagoda (3.2m tall) with upturned eaves and bronze sorin spire", emptyList(), featured = false),
      DemoScene("ballpit", "ballpit.js", "thumb-ballpit.jpg", "XR · Physics", "Ballpit", "Live physics: tap a ball to toss it, or the table to toss them all", listOf("xr", "ball-pit")),
    )

  internal val providerDefaults =
    mapOf(
      "gemini" to
        ProviderDefault(
          "Gemini",
          "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
          "gemini-2.5-flash",
          true,
        ),
      "openai" to
        ProviderDefault(
          "OpenAI",
          "https://api.openai.com/v1/chat/completions",
          "gpt-4o-mini",
          true,
        ),
      "anthropic" to
        ProviderDefault(
          "Anthropic",
          "https://api.anthropic.com/v1/messages",
          "claude-sonnet-4-20250514",
          true,
        ),
      "openai-compatible" to ProviderDefault("Custom", "", "", false),
    )

  internal val tier2Cues =
    Regex(
      "\\b(move|shift|slide|reposition|relocate|resize|scale\\s+whole|rescale|reshape|restructure|refactor|rewrite|rebuild|regenerate|redesign|re-?layout|layout|multi-?file|from\\s+pdf|from\\s+image|from\\s+plan|floor\\s*plan|entire|whole\\s+scene|all\\s+rooms|all\\s+walls|import|animation|animate|keyframes|interactivity|wireframe|elevation|section)\\b",
      RegexOption.IGNORE_CASE,
    )
  internal val tier1RemoveCues =
    Regex("\\b(remove|delete|hide|erase|strip|drop|clear)\\b", RegexOption.IGNORE_CASE)
  internal val tier1AddCues =
    Regex("\\b(add|place|put|insert|spawn|set\\s+down)\\b", RegexOption.IGNORE_CASE)
  internal val tier1ReplaceCues =
    Regex(
      "\\b(replace|swap|recolor|repaint|paint|tint|change\\s+color|make\\s+.{1,40}\\s+(red|blue|green|white|black|gray|grey|brown|yellow|orange|purple|pink|gold|silver|brass|copper|bronze|chrome|steel|wood|oak|walnut|concrete|asphalt|brick|marble|stone|glass|matte|glossy|darker|lighter|brighter))\\b",
      RegexOption.IGNORE_CASE,
    )

  internal val tier1SystemPrompt =
    listOf(
        "You generate a single compact JSON sub-node patch for a live Three-Live 3D scene.",
        "Reply with ONLY a single JSON object (no markdown prose outside the JSON).",
        "Supported schemas:",
        "1) Remove: {\"op\":\"remove\",\"target\":\"MeshName\",\"summary\":\"short summary\"} (or \"targets\":[\"A\",\"B\"]).",
        "2) Append: {\"op\":\"append\",\"parent\":\"OptionalParent\",\"transform\":{\"translation\":[0,0,0],\"scale\":[1,1,1]},\"code\":\"...\",\"summary\":\"short summary\"}.",
        "3) Replace: {\"op\":\"replace\",\"target\":\"MeshName\",\"preserveTransform\":true,\"preserveTargetName\":true,\"code\":\"...\",\"summary\":\"short summary\"}.",
        "Rules for \"code\": use only pre-defined globals THREE and scene; call scene.add(...) for the new Mesh or Group; no imports, renderer, DOM, network, or timers; meters (+Y up).",
      )
      .joinToString("\n")

  internal val tier2SystemPrompt =
    listOf(
        "You edit a Three.js scene script for Three-Live (compiled to glTF for Web, Android, and iOS).",
        "Reply with the COMPLETE updated script inside a single ```js code block and nothing else.",
        "Use only the pre-defined globals THREE, scene, and camera. No imports, renderer, loaders, DOM, network, or timers. Meters (+Y up).",
      )
      .joinToString("\n")

  internal val createLock = Any()
  internal val createOpenEntries = mutableListOf<QueuedCreateEntry>()
  internal val createMediaEntries = mutableListOf<QueuedCreateEntry>()
  internal val createEntrySeq = AtomicInteger(1)
  internal val pendingCompileSeq = AtomicLong(0L)
  internal val urlLoadGen = AtomicLong(0L)
  internal val scriptCompileStartedAt = AtomicLong(0L)
  internal val pendingCompile = AtomicReference<PendingCompile?>(null)
  @Volatile internal var pendingDirectImageName: String = ""
  @Volatile internal var pendingDirectImageBytes: ByteArray? = null
  @Volatile internal var pendingDirectImageMime: String = "image/png"
  internal val pendingDirectMediaJob = AtomicReference<DirectMediaJob?>(null)
  internal val submitCreateMediaInFlight = AtomicBoolean(false)
  internal val submitCreatePromptInFlight = AtomicBoolean(false)
  internal val sampleAduReqGen = AtomicLong(0L)
  internal val directMediaJobGen = AtomicLong(0L)
  @Volatile internal var cachedArchSkillText: String? = null

  internal val io = Executors.newCachedThreadPool()
  internal val mainHandler = Handler(Looper.getMainLooper())
  internal val initialized = AtomicBoolean(false)
  internal val activeSseConn = AtomicReference<HttpURLConnection?>(null)
  internal val activeEventsConn = AtomicReference<HttpURLConnection?>(null)
  internal val eventsLock = Any()
  internal val eventsGeneration = AtomicLong(0L)
  internal val isRestoringVersion = AtomicBoolean(false)
  @Volatile internal var bridgeCapabilities: Set<String> = emptySet()
  @Volatile internal var bridgePhotorealLabel: String = ""
  @Volatile internal var bridgeCyclesLabel: String = ""
  internal val pendingEdit = AtomicReference<PendingEdit?>(null)
  internal val activeBridgePatchFuture =
    AtomicReference<Future<Result<Map<String, String>>>?>(null)
  internal val localPatchUndoDepth = AtomicInteger(0)
  internal val localNextVersion = AtomicInteger(1)
  internal val localVersions = mutableListOf<LocalVersion>()
  internal var activeLocalBaseCode: String? = null
  internal val activeLocalPatchJsons = mutableListOf<String>()
  internal val queuedReplayPatches = mutableListOf<JSONObject>()
  internal val activeBridgePendingPatches = mutableListOf<String>()
  internal val replayingPatches = AtomicBoolean(false)
  internal val cameraActionRev = AtomicInteger(0)
  internal val photoRevCounter = AtomicInteger(0)
  internal val frameAutoGen = AtomicInteger(0)
  internal val frameUndoPose = AtomicReference<JSONObject?>(null)
  internal val lastWalkPose = AtomicReference<JSONObject?>(null)
  @Volatile internal var lastCameraTarget: String = ""
  @Volatile internal var sceneDefaultTarget: String = ""
  @Volatile internal var lastWalkPitchDeg: Double = Double.NaN
  @Volatile internal var lastCapturedFovDeg: Double = Double.NaN
  internal val silentCaptureLock = Any()
  internal val pendingSilentCaptures = mutableMapOf<Int, Triple<CountDownLatch, AtomicReference<Result<JSONObject>>, Double?>>()
  internal val savedBookmarksLock = Any()
  internal var savedBookmarks: List<JSONObject> = emptyList()
  internal var sceneBookmarkNames: List<String> = emptyList()
  internal val demoCatalog = mutableListOf<DemoScene>()
  internal val photo3dBytes = AtomicReference<ByteArray?>(null)
  internal val photo3dUploadB64 = AtomicReference<String>("")
  internal val photoRealBytes = AtomicReference<ByteArray?>(null)
  internal val photoCaptureGen = AtomicInteger(0)
  internal val photoRenderGen = AtomicInteger(0)
  internal val pendingPhotoOrientation = AtomicReference<String>("landscape")
  internal val pendingPhotoAction = AtomicReference<String>("")
  @Volatile internal var lastViewerMood = ""
  @Volatile internal var lastViewerSolar: JSONObject? = null
  @Volatile internal var activeExplicitSidecar: JSONObject? = null
  @Volatile internal var activeSceneThreeLiveApplied = false
  @Volatile internal var explicitLayersFromBridge = false
  @Volatile internal var loadedDemoId = ""
  @Volatile internal var loadedDemoSource = ""
  @Volatile internal var activeModelConfigUrl = ""
  internal var toastRunnable: Runnable? = null

  internal lateinit var appContext: Context
  internal lateinit var prefs: SharedPreferences


  fun registerAll(app: Context) {
    appContext = app.applicationContext
    prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    registerBootHandlers()
    registerSceneHandlers()
    registerCameraHandlers()
    registerPhotoHandlers()
    registerCreateHandlers()
  }
}
