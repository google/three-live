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

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import com.google.aetherux.adapter.DeviceHardware
import com.google.aetherux.adapter.FilePickerOptions
import com.google.aetherux.adapter.PickedFile
import com.google.aetherux.render.HostFunctionCall
import com.google.aetherux.render.HostFunctionRegistry
import com.google.aetherux.render.StateStore
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.Deflater
import java.util.zip.Inflater
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.asin
import kotlin.math.atan
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.tan
import org.json.JSONArray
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
  private const val PREFS_NAME = "three_live_studio"
  private const val DEFAULT_BRIDGE_URL = "http://127.0.0.1:4310"
  private const val HTTP_TIMEOUT_MS = 120_000
  private const val MAX_SELECTED_MESHES = 50
  private const val DEFAULT_TIME_OF_DAY = 12.0
  private const val MAX_LINK_SCRIPT_BYTES = 128 * 1024
  private const val MAX_LINK_PAYLOAD_CHARS = 64 * 1024
  private const val PUBLIC_STUDIO_URL = "https://google.github.io/three-live/studio/"
  private const val PUBLIC_SCENES_BASE_URL = "https://google.github.io/three-live/scenes/"
  private const val MAX_DIRECT_MEDIA_FILES = 8
  private const val MAX_DIRECT_MEDIA_TOTAL_BYTES = 20L * 1024L * 1024L
  private const val MAX_DIRECT_PDF_PAGES = 8
  private const val MAX_DIRECT_RASTER_PARTS = 16
  private const val DIRECT_MEDIA_MAX_IMAGE_EDGE = 1600
  private const val DIRECT_MEDIA_VISUAL_TURNS = 2
  private const val DIRECT_MEDIA_REPAIR_TURNS = 1
  private const val SAMPLE_ADU_PROMPT =
    "Build the Pacific ADU from these 5 architectural sheets in meters (+Y up). Match overall footprint, 14° shed roof, door/window schedule (tags, sizes, sills, swings/pocket cavity), kitchen/bath fixtures, interior/exterior finishes, and curated bookmarks."
  private const val DEFAULT_ARCH_PROMPT =
    "Build an accurate 3D architectural model from these drawing sheet(s) in meters (+Y up). Match overall footprint, roof geometry, door/window schedule (sizes, sills, swings/pocket cavities), interior layout, fixtures, finishes, and curated bookmarks."
  private const val DIRECT_MEDIA_SYSTEM_PROMPT =
    "You create a complete standalone Three.js scene script for Three-Live matching the supplied reference image(s) or PDF sheet(s). " +
      "Reply with ONLY a single ```js code block (no prose before or after). " +
      "Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). " +
      "No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up). Give meshes clean semantic names."
  private const val DIRECT_PROMPT_SYSTEM_PROMPT =
    "You create a complete standalone Three.js scene script for Three-Live from the user's text description. " +
      "Reply with ONLY a single ```js code block (no prose before or after). " +
      "Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). " +
      "No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up) with grounded geometry, cohesive PBR materials, balanced lighting, and clean semantic mesh names."
  private const val DEFAULT_GEMINI_IMAGE_MODEL = "gemini-2.5-flash-image"
  private const val DEFAULT_OPENAI_IMAGE_MODEL = "gpt-image-1"
  private const val PHOTOREAL_GEOMETRY_LOCK =
    "Convert this 3D rendering into a photorealistic architectural/product photograph. " +
      "Preserve the EXACT camera angle, perspective, framing, geometry, openings, furniture, " +
      "and object placement — do NOT add, remove, move, or reshape architectural elements or mullions."
  private const val PHOTOREAL_TEXT_ONLY_REASON =
    "Edit backend handles 3D code edits, not image generation — Copy Scene Prompt for any image tool, " +
      "or configure Image AI in Settings for 1-click rendering."
  private val PHOTO_MONTHS =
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
  private val PHOTO_COMPASS_8 = listOf("N", "NE", "E", "SE", "S", "SW", "W", "NW")
  private val PHOTO_NOISE_NAME_RE =
    Regex(
      "^(?:scene|root|rootnode|node|mesh|object|group|default|defaultmaterial|material|mat|primitive|unnamed|batch)[\\s_#-]*\\d*$",
      RegexOption.IGNORE_CASE,
    )

  private data class DemoScene(
    val id: String,
    val file: String,
    val thumb: String,
    val tag: String,
    val name: String,
    val description: String,
    val aliases: List<String>,
    val featured: Boolean = true,
  )

  private val defaultDemoScenes =
    listOf(
      DemoScene("espresso", "espresso.js", "thumb-espresso.jpg", "PBR · Product", "Espresso", "Commercial E61 espresso machine with brushed steel body, brew group, and crema stream", listOf("artifact")),
      DemoScene("spheres", "living_room.js", "thumb-spheres.jpg", "Interior · Light", "Living Room", "Minimalist sunlit living room with walnut sofa, coffee table, and fluted ceramic & brass lamp", listOf("living_room", "living-room")),
      DemoScene("cad", "cad_gears.js", "thumb-cad.jpg", "CAD · CSG", "CAD Gears", "CNC-machined planetary gearbox with CSG billet carrier, 16-tooth involute gears, and instanced bolts", listOf("cad_gears", "cad-gears")),
      DemoScene("tsl", "holo_tsl.js", "thumb-tsl.jpg", "Shaders · TSL", "Holo TSL", "Loop-free TSL node materials with procedural Voronoi alloy core and animated Fresnel energy shield", listOf("holo_tsl", "holo-tsl")),
      DemoScene("instanced", "instanced_lattice.js", "thumb-instanced.jpg", "GPU Instancing", "Instanced Lattice", "125-instance hardware GPU crystal lattice around a glowing core", listOf("instanced_lattice", "instanced-lattice"), featured = false),
      DemoScene("pagoda", "pagoda.js", "thumb-pagoda.jpg", "Architecture", "Pagoda", "Traditional five-story timber Japanese pagoda (3.2m tall) with upturned eaves and bronze sorin spire", emptyList(), featured = false),
      DemoScene("ballpit", "ballpit.js", "thumb-ballpit.jpg", "XR · Physics", "Ballpit", "Live physics: tap a ball to toss it, or the table to toss them all", listOf("xr", "ball-pit")),
    )

  private data class ProviderDefault(
    val label: String,
    val endpoint: String,
    val model: String,
    val requiresKey: Boolean,
  )

  private val providerDefaults =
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

  private val tier2Cues =
    Regex(
      "\\b(move|shift|slide|reposition|relocate|resize|scale\\s+whole|rescale|reshape|restructure|refactor|rewrite|rebuild|regenerate|redesign|re-?layout|layout|multi-?file|from\\s+pdf|from\\s+image|from\\s+plan|floor\\s*plan|entire|whole\\s+scene|all\\s+rooms|all\\s+walls|import|animation|animate|keyframes|interactivity|wireframe|elevation|section)\\b",
      RegexOption.IGNORE_CASE,
    )
  private val tier1RemoveCues =
    Regex("\\b(remove|delete|hide|erase|strip|drop|clear)\\b", RegexOption.IGNORE_CASE)
  private val tier1AddCues =
    Regex("\\b(add|place|put|insert|spawn|set\\s+down)\\b", RegexOption.IGNORE_CASE)
  private val tier1ReplaceCues =
    Regex(
      "\\b(replace|swap|recolor|repaint|paint|tint|change\\s+color|make\\s+.{1,40}\\s+(red|blue|green|white|black|gray|grey|brown|yellow|orange|purple|pink|gold|silver|brass|copper|bronze|chrome|steel|wood|oak|walnut|concrete|asphalt|brick|marble|stone|glass|matte|glossy|darker|lighter|brighter))\\b",
      RegexOption.IGNORE_CASE,
    )

  private val tier1SystemPrompt =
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

  private val tier2SystemPrompt =
    listOf(
        "You edit a Three.js scene script for Three-Live (compiled to glTF for Web, Android, and iOS).",
        "Reply with the COMPLETE updated script inside a single ```js code block and nothing else.",
        "Use only the pre-defined globals THREE, scene, and camera. No imports, renderer, loaders, DOM, network, or timers. Meters (+Y up).",
      )
      .joinToString("\n")

  private data class LocalVersion(
    val id: String,
    val label: String,
    val parentId: String?,
    val summary: String,
    val kind: String, // "code" | "patch"
    val code: String? = null,
    val baseCode: String? = null,
    val patchJsons: List<String> = emptyList(),
  )

  private class PendingEdit(val revision: Int) {
    val latch = CountDownLatch(1)
    @Volatile var receipt: Map<String, String> = emptyMap()
  }

  private data class QueuedCreateEntry(
    val id: String,
    val name: String,
    val uri: String,
    val picked: PickedFile,
    val isPdf: Boolean = false,
    var isEntry: Boolean = false,
    val sizeBytes: Long = 0L,
    val isSampleAdu: Boolean = false,
  )

  private data class DirectMediaPart(val mimeType: String, val base64: String, val label: String = "")

  private data class DirectMediaTurn(val role: String, val text: String, val parts: List<DirectMediaPart> = emptyList())

  private data class DirectMediaItem(val name: String, val bytes: ByteArray, val isPdf: Boolean)

  private data class DirectMediaJob(
    val items: List<DirectMediaItem>,
    val workflow: String,
    val isSampleAdu: Boolean = false,
    val isPromptOnly: Boolean = false,
  )

  private data class SceneSnapshot(
    val hasModel: Boolean,
    val modelUrl: String,
    val inlineCode: String,
    val entryFile: String,
    val modelFile: String,
    val modelBytesLabel: String,
    val title: String,
    val subtitle: String,
    val activeDemoId: String,
    val canShareLink: Boolean,
    val compileMsLabel: String,
    val loadedDemoId: String,
    val loadedDemoSource: String,
    val modelConfigUrl: String = "",
    val localOverride: Boolean,
    val savedLocalVersions: List<LocalVersion>,
    val savedLocalNextVersion: Int,
    val savedLocalPatchUndoDepth: Int,
    val savedActiveLocalBaseCode: String?,
    val savedActiveLocalPatchJsons: List<String>,
    val savedQueuedReplayPatches: List<JSONObject>,
    val savedActiveBridgePendingPatches: List<String>,
    val stateStrings: Map<String, String>,
  )

  private data class PendingCompile(
    val kind: String,
    val prev: SceneSnapshot,
    val name: String,
    val pushHistory: Boolean,
    val nextCode: String = "",
    val timeoutTask: Runnable? = null,
    val token: Long = 0L,
    val directMediaWaiter: Pair<CountDownLatch, AtomicReference<String?>>? = null,
  )

  private val createLock = Any()
  private val createOpenEntries = mutableListOf<QueuedCreateEntry>()
  private val createMediaEntries = mutableListOf<QueuedCreateEntry>()
  private val createEntrySeq = AtomicInteger(1)
  private val pendingCompileSeq = AtomicLong(0L)
  private val urlLoadGen = AtomicLong(0L)
  private val scriptCompileStartedAt = AtomicLong(0L)
  private val pendingCompile = AtomicReference<PendingCompile?>(null)
  @Volatile private var pendingDirectImageName: String = ""
  @Volatile private var pendingDirectImageBytes: ByteArray? = null
  @Volatile private var pendingDirectImageMime: String = "image/png"
  private val pendingDirectMediaJob = AtomicReference<DirectMediaJob?>(null)
  private val submitCreateMediaInFlight = AtomicBoolean(false)
  private val submitCreatePromptInFlight = AtomicBoolean(false)
  private val sampleAduReqGen = AtomicLong(0L)
  private val directMediaJobGen = AtomicLong(0L)
  @Volatile private var cachedArchSkillText: String? = null

  private val io = Executors.newCachedThreadPool()
  private val mainHandler = Handler(Looper.getMainLooper())
  private val initialized = AtomicBoolean(false)
  private val activeSseConn = AtomicReference<HttpURLConnection?>(null)
  private val activeEventsConn = AtomicReference<HttpURLConnection?>(null)
  private val eventsLock = Any()
  private val eventsGeneration = AtomicLong(0L)
  private val isRestoringVersion = AtomicBoolean(false)
  @Volatile private var bridgeCapabilities: Set<String> = emptySet()
  @Volatile private var bridgePhotorealLabel: String = ""
  @Volatile private var bridgeCyclesLabel: String = ""
  private val pendingEdit = AtomicReference<PendingEdit?>(null)
  private val activeBridgePatchFuture =
    AtomicReference<Future<Result<Map<String, String>>>?>(null)
  private val localPatchUndoDepth = AtomicInteger(0)
  private val localNextVersion = AtomicInteger(1)
  private val localVersions = mutableListOf<LocalVersion>()
  private var activeLocalBaseCode: String? = null
  private val activeLocalPatchJsons = mutableListOf<String>()
  private val queuedReplayPatches = mutableListOf<JSONObject>()
  private val activeBridgePendingPatches = mutableListOf<String>()
  private val replayingPatches = AtomicBoolean(false)
  private val cameraActionRev = AtomicInteger(0)
  private val photoRevCounter = AtomicInteger(0)
  private val frameAutoGen = AtomicInteger(0)
  private val frameUndoPose = AtomicReference<JSONObject?>(null)
  private val lastWalkPose = AtomicReference<JSONObject?>(null)
  @Volatile private var lastCameraTarget: String = ""
  @Volatile private var sceneDefaultTarget: String = ""
  @Volatile private var lastWalkPitchDeg: Double = Double.NaN
  @Volatile private var lastCapturedFovDeg: Double = Double.NaN
  private val silentCaptureLock = Any()
  private val pendingSilentCaptures = mutableMapOf<Int, Triple<CountDownLatch, AtomicReference<Result<JSONObject>>, Double?>>()
  private val savedBookmarksLock = Any()
  private var savedBookmarks: List<JSONObject> = emptyList()
  private var sceneBookmarkNames: List<String> = emptyList()
  private val demoCatalog = mutableListOf<DemoScene>()
  private val photo3dBytes = AtomicReference<ByteArray?>(null)
  private val photo3dUploadB64 = AtomicReference<String>("")
  private val photoRealBytes = AtomicReference<ByteArray?>(null)
  private val photoCaptureGen = AtomicInteger(0)
  private val photoRenderGen = AtomicInteger(0)
  private val pendingPhotoOrientation = AtomicReference<String>("landscape")
  private val pendingPhotoAction = AtomicReference<String>("")
  @Volatile private var lastViewerMood = ""
  @Volatile private var lastViewerSolar: JSONObject? = null
  @Volatile private var activeExplicitSidecar: JSONObject? = null
  @Volatile private var activeSceneThreeLiveApplied = false
  @Volatile private var loadedDemoId = ""
  @Volatile private var loadedDemoSource = ""
  @Volatile private var activeModelConfigUrl = ""
  private var toastRunnable: Runnable? = null

  private lateinit var appContext: Context
  private lateinit var prefs: SharedPreferences

  fun registerAll(app: Context) {
    appContext = app.applicationContext
    prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    HostFunctionRegistry.register("studio.init") { call ->
      val store = call.stateStore ?: return@register null
      if (!initialized.compareAndSet(false, true)) return@register null
      val savedUrl = prefs.getString("bridgeUrl", DEFAULT_BRIDGE_URL) ?: DEFAULT_BRIDGE_URL
      val savedMode = prefs.getString("backendMode", "bridge") ?: "bridge"
      val savedSetupRunner = normalizeSetupRunner(prefs.getString("bridgeSetupRunner", "antigravity") ?: "antigravity")
      postState(store) {
        it.setState("bridgeUrl", savedUrl)
        it.setState("backendMode", savedMode)
        it.setState("bridgeSetupRunner", savedSetupRunner)
        it.setState("bridgeSetupCmd", buildBridgeSetupCmd(savedSetupRunner))
        it.setState("bridgeMcpCmd", buildBridgeMcpCmd(savedUrl))
        it.setState("bridgeOriginHint", "")
        it.setState("directProvider", prefs.getString("directProvider", "gemini") ?: "gemini")
        it.setState("directEndpoint", prefs.getString("directEndpoint", "") ?: "")
        it.setState(
          "directModel",
          prefs.getString("directModel", "gemini-2.5-flash") ?: "gemini-2.5-flash",
        )
        it.setState("directImageModel", prefs.getString("directImageModel", "") ?: "")
        it.setState("directApiKey", prefs.getString("directApiKey", "") ?: "")
        val savedPhotoProv = normalizePhotoProvider(prefs.getString("photoProvider", "") ?: "")
        it.setState("photoProvider", savedPhotoProv)
        it.setState("photoImageModel", prefs.getString("photoImageModel", "") ?: "")
        it.setState("photoApiKey", prefs.getString("photoApiKey", "") ?: "")
        it.setState("editSpeedMode", prefs.getString("editSpeedMode", "auto") ?: "auto")
        it.setState("arAvailable", "true")
        it.setState("photoCanNativeShare", "true")
        it.setState("solarDate", localIsoDate())
        it.setState("solarTz", localTzOffsetHours().toString())
        it.setState("timeOfDayLabel", formatHour(readDouble(it, "timeOfDay", DEFAULT_TIME_OF_DAY)))
        updateBackendStatus(it)
        syncPhotoStageLayout(it, 0, 0)
      }
      val bridgeLatch = CountDownLatch(if (savedMode != "offline") 1 else 0)
      if (savedMode != "offline") {
        io.execute {
          try {
            connectBridge(store, savedUrl, silent = true)
          } finally {
            bridgeLatch.countDown()
          }
        }
      }
      io.execute {
        val demos = loadDemoManifest()
        runCatching { bridgeLatch.await(600, TimeUnit.MILLISECONDS) }
        postState(store) {
          it.setState("demoScenes", serializeDemos(demos.filter { d -> d.featured }))
          it.setState("appReady", "true")
          syncCreateMediaCapability(it)
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.connect") { call ->
      val store = call.stateStore ?: return@register null
      val url = call.args["url"] ?: readStr(store, "bridgeUrl", DEFAULT_BRIDGE_URL)
      io.execute { connectBridge(store, url, silent = false) }
      null
    }

    HostFunctionRegistry.register("studio.setBridgeUrl") { call ->
      val store = call.stateStore ?: return@register null
      val raw = call.args["url"] ?: ""
      postState(store) {
        it.setState("bridgeUrl", raw)
        it.setState("bridgeMcpCmd", buildBridgeMcpCmd(raw))
      }
      null
    }

    HostFunctionRegistry.register("studio.selectBridgeRunner") { call ->
      val store = call.stateStore ?: return@register null
      val runner = normalizeSetupRunner(call.args["runner"] ?: "antigravity")
      prefs.edit().putString("bridgeSetupRunner", runner).apply()
      val url = readStr(store, "bridgeUrl", DEFAULT_BRIDGE_URL)
      postState(store) {
        it.setState("bridgeSetupRunner", runner)
        it.setState("bridgeSetupCmd", buildBridgeSetupCmd(runner))
        it.setState("bridgeMcpCmd", buildBridgeMcpCmd(url))
      }
      null
    }

    HostFunctionRegistry.register("studio.copyBridgeCommand") { call ->
      val store = call.stateStore ?: return@register null
      val which = call.args["which"] ?: "bridge"
      val text =
        if (which == "mcp") buildBridgeMcpCmd(readStr(store, "bridgeUrl", DEFAULT_BRIDGE_URL))
        else buildBridgeSetupCmd(readStr(store, "bridgeSetupRunner", "antigravity"))
      if (text.isNotEmpty()) {
        copyToClipboard(
          store,
          text,
          if (which == "mcp") "Copied MCP command" else "Copied bridge command",
        )
      }
      null
    }

    HostFunctionRegistry.register("studio.setBackendMode") { call ->
      val store = call.stateStore ?: return@register null
      val mode = call.args["mode"]?.ifEmpty { "bridge" } ?: "bridge"
      prefs.edit().putString("backendMode", mode).apply()
      if (mode == "offline") {
        stopProjectEvents()
      } else if (mode == "bridge" && readBool(store, "bridgeConnected", false)) {
        val base = normalizeBaseUrl(readStr(store, "bridgeUrl", DEFAULT_BRIDGE_URL))
        if (base.isNotEmpty()) startProjectEvents(store, base)
      }
      postState(store) {
        it.setState("backendModalTab", "")
        it.setState("backendMode", mode)
        updateBackendStatus(it)
      }
      null
    }

    HostFunctionRegistry.register("studio.selectDirectProvider") { call ->
      val store = call.stateStore ?: return@register null
      val provider = normalizeProvider(call.args["provider"] ?: "gemini")
      val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
      postState(store) {
        it.setState("directProvider", provider)
        it.setState("directModel", def.model)
        it.setState("directImageModel", "")
        if (provider != "openai-compatible") it.setState("directEndpoint", "")
        updateBackendStatus(it)
      }
      null
    }

    HostFunctionRegistry.register("studio.saveDirectSettings") { call ->
      val store = call.stateStore ?: return@register null
      val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
      val endpoint = readStr(store, "directEndpoint", "").trim()
      if (endpoint.isNotEmpty() && !isAllowedDirectEndpoint(endpoint)) {
        showToast(store, "Endpoint must be https:// or http://localhost")
        return@register null
      }
      val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
      val model = readStr(store, "directModel", def.model)
      val imageModel = readStr(store, "directImageModel", "").trim()
      val apiKey = readStr(store, "directApiKey", "")
      prefs
        .edit()
        .putString("directProvider", provider)
        .putString("directEndpoint", endpoint)
        .putString("directModel", model)
        .putString("directImageModel", imageModel)
        .putString("directApiKey", apiKey)
        .putString("backendMode", "direct")
        .apply()
      postState(store) {
        val wasAutoFrame = readStr(it, "backendModalContext", "") == "auto-frame"
        val modalCtx = readStr(it, "backendModalContext", "")
        val wasCreateAi = modalCtx == "create-media" || modalCtx == "create-prompt"
        val directReady = isDirectReady(it)
        it.setState("directProvider", provider)
        it.setState("backendMode", "direct")
        it.setState("backendModalTab", "")
        it.setState("backendModalNotice", "")
        it.setState("backendModalContext", "")
        it.setState("photoError", "")
        updateBackendStatus(it)
        if (readBool(it, "photoOpen", false) || readBool(it, "photoMode", false)) {
          if (readBool(it, "photoCanPhotoreal", false) || (wasAutoFrame && directReady)) {
            it.setState("backendModalOpen", "false")
          }
          if (wasAutoFrame && directReady) {
            it.setState("frameAutoError", "")
          }
          syncPhotoStageLayout(it, readInt(it, "photoWidth", 0), readInt(it, "photoHeight", 0))
        } else if ((wasAutoFrame || wasCreateAi) && directReady) {
          if (wasAutoFrame) it.setState("frameAutoError", "")
          it.setState("backendModalOpen", "false")
        }
        showToast(
          it,
          if (wasAutoFrame && directReady) "Saved Direct API settings — ready for Auto-frame"
          else "Saved Direct API settings locally",
        )
      }
      null
    }

    HostFunctionRegistry.register("studio.selectPhotoProvider") { call ->
      val store = call.stateStore ?: return@register null
      val provider = normalizePhotoProvider(call.args["provider"] ?: "gemini").ifEmpty { "gemini" }
      prefs.edit().putString("photoProvider", provider).apply()
      postState(store) {
        it.setState("photoProvider", provider)
        it.setState("photoImageModel", "")
        updateBackendStatus(it)
      }
      null
    }

    HostFunctionRegistry.register("studio.savePhotoAiSettings") { call ->
      val store = call.stateStore ?: return@register null
      val key = readStr(store, "photoApiKey", "").trim()
      val model = readStr(store, "photoImageModel", "").trim()
      val directProv = normalizeProvider(readStr(store, "directProvider", "gemini"))
      val rawProv = normalizePhotoProvider(readStr(store, "photoProvider", ""))
      val provider = if (key.isNotEmpty()) rawProv.ifEmpty { if (directProv == "openai") "openai" else "gemini" } else ""
      prefs
        .edit()
        .putString("photoProvider", provider)
        .putString("photoImageModel", model)
        .putString("photoApiKey", key)
        .apply()
      // Preserve `backendMode` so saving Image AI settings never disrupts the Edit pane.
      postState(store) {
        it.setState("photoProvider", provider)
        it.setState("photoError", "")
        updateBackendStatus(it)
        if (readBool(it, "photoOpen", false) || readBool(it, "photoMode", false)) {
          if (readBool(it, "photoCanPhotoreal", false)) {
            it.setState("backendModalTab", "")
            it.setState("backendModalNotice", "")
            it.setState("backendModalContext", "")
            it.setState("backendModalOpen", "false")
          }
          syncPhotoStageLayout(it, readInt(it, "photoWidth", 0), readInt(it, "photoHeight", 0))
        }
      }
      showToast(
        store,
        if (key.isNotEmpty()) "Saved Photo Image AI settings locally"
        else "Cleared dedicated Photo Image AI key",
      )
      null
    }

    HostFunctionRegistry.register("studio.setEditSpeedMode") { call ->
      val store = call.stateStore ?: return@register null
      val raw = (call.args["mode"] ?: "auto").lowercase(Locale.US)
      val mode = if (raw == "fast" || raw == "full") raw else "auto"
      prefs.edit().putString("editSpeedMode", mode).apply()
      postState(store) { it.setState("editSpeedMode", mode) }
      null
    }

    HostFunctionRegistry.register("studio.clearPendingImage") { call ->
      val store = call.stateStore ?: return@register null
      pendingDirectImageName = ""
      pendingDirectImageBytes = null
      pendingDirectMediaJob.set(null)
      postState(store) { it.setState("directPendingImage", "") }
      null
    }

    HostFunctionRegistry.register("studio.pickFiles") { call ->
      val store = call.stateStore ?: return@register null
      val mode = call.args["mode"] ?: "all"
      val mimes =
        when (mode) {
          "model" -> listOf("model/gltf-binary", "model/gltf+json", "text/javascript", "application/javascript", "application/octet-stream", "image/*")
          "source" -> listOf("text/javascript", "application/javascript", "text/plain")
          "reference" -> listOf("application/pdf", "image/*")
          else -> listOf("*/*")
        }
      mainHandler.post {
        DeviceHardware.showFilePicker(FilePickerOptions(mimes, multiple = true)) { files
          ->
          if (files == null) {
            showToast(store, "File picker unavailable")
          } else if (files.isNotEmpty()) {
            io.execute { handlePickedFiles(store, files) }
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.sendEdit") { call ->
      val store = call.stateStore ?: return@register null
      val prompt = readStr(store, "promptText", "").trim()
      if (prompt.isEmpty() || readBool(store, "isEditing", false)) return@register null
      val mode = readStr(store, "backendMode", "bridge")
      val connected = readBool(store, "bridgeConnected", false)
      val bridgeActive = isBridgeProjectActive(store)
      val speedMode = readStr(store, "editSpeedMode", "auto")
      val selections = readJsonArray(store, "selections")
      if (mode == "direct") {
        io.execute { runDirectEdit(store, prompt, selections, speedMode) }
        return@register null
      }
      if (mode != "bridge" || !bridgeActive) {
        postState(store) { it.setState("backendModalOpen", "true") }
        showToast(
          store,
          if (connected && !bridgeActive)
            "Demo scenes are local — switch to Direct API to edit, or reopen your Bridge project."
          else
            "Connect a bridge, configure Direct API, or use Copy Prompt.",
        )
        return@register null
      }
      io.execute { runBridgeEdit(store, prompt, selections, speedMode) }
      null
    }

    HostFunctionRegistry.register("studio.onEditResult") { call ->
      val store = call.stateStore ?: return@register null
      val depth = call.args["undoDepth"]?.toIntOrNull() ?: call.args["undoDepth"]?.toDoubleOrNull()?.toInt()
      if (depth != null && depth >= 0) {
        localPatchUndoDepth.set(depth)
        postState(store) { s ->
          val canUndo = resolveUndoTargetId(readJsonArray(s, "versions")).isNotEmpty() || depth > 0
          s.setState("canUndo", canUndo.toString())
        }
      }
      val pending = pendingEdit.getAndSet(null)
      if (pending != null) {
        pending.receipt = call.args
        pending.latch.countDown()
      } else {
        val op = call.args["op"] ?: ""
        if (op.isNotEmpty() && op != "undo") {
          if (call.args["applied"] == "true") showToast(store, "Patch applied ($op)")
          else
            call.args["error"]
              ?.takeIf { it.isNotEmpty() }
              ?.let { reportPatchFailure(store, "Patch error", it) }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.restoreVersion") { call ->
      val store = call.stateStore ?: return@register null
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      postState(store) { it.setState("historyOpen", "false") }
      val versionId = call.args["versionId"] ?: return@register null
      io.execute { restoreVersion(store, versionId) }
      null
    }

    HostFunctionRegistry.register("studio.undoVersion") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { it.setState("historyOpen", "false") }
      io.execute {
        val versions = readJsonArray(store, "versions")
        val targetId = resolveUndoTargetId(versions)
        if (targetId.isNotEmpty()) {
          restoreVersion(store, targetId)
          return@execute
        }
        if (!isBridgeProjectActive(store) && localPatchUndoDepth.get() > 0) {
          val ok = runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }.isSuccess
          if (ok) showToast(store, "Undid last patch")
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.copyPrompt") { call ->
      val store = call.stateStore ?: return@register null
      val text = buildCopyPrompt(store)
      if (text.isEmpty()) return@register null
      val cm = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      if (cm != null) {
        cm.setPrimaryClip(ClipData.newPlainText("Three-Live Studio Prompt", text))
        showToast(store, "Copied context prompt")
      }
      null
    }

    HostFunctionRegistry.register("studio.openUrl") { call ->
      val url = call.args["url"]?.trim() ?: return@register null
      if (!url.startsWith("https://") && !url.startsWith("http://")) return@register null
      runCatching {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        appContext.startActivity(intent)
      }
      null
    }

    HostFunctionRegistry.register("studio.onSceneLoaded") { call ->
      val store = call.stateStore ?: return@register null
      val layers = parseStringArray(call.args["layerNamesJson"]).filterNot { it.startsWith("Batch_") }
      val bookmarks = parseStringArray(call.args["bookmarkNamesJson"])
      val rawSceneTarget = (call.args["cameraTarget"] ?: "").trim()
      val solarJson = call.args["solarMetaJson"]
      val solar =
        if (!solarJson.isNullOrBlank() && solarJson != "{}") runCatching { JSONObject(solarJson) }.getOrNull()
        else null
      val rawThreeLiveJson = call.args["threeLiveJson"]?.trim().orEmpty()
      val threeLiveFallback =
        if (rawThreeLiveJson.isNotEmpty() && rawThreeLiveJson != "{}") {
          runCatching { sanitizeSceneThreeLiveToSidecar(JSONObject(rawThreeLiveJson)) }.getOrNull()
        } else null
      postState(store) { s ->
        if (!activeSceneThreeLiveApplied) {
          activeSceneThreeLiveApplied = true
          if (threeLiveFallback != null) {
            val merged = mergeSidecarOverGlbDefaults(threeLiveFallback, activeExplicitSidecar)
            if (merged != null) applySidecarState(s, merged)
          }
        }
        if (frameParseTargetMeters(rawSceneTarget) != null) {
          sceneDefaultTarget = rawSceneTarget
          lastCameraTarget = rawSceneTarget
        }
        lastWalkPitchDeg = Double.NaN
        val useBridgeLayers = readBool(s, "explicitLayersFromBridge", false)
        val effectiveLayers =
          if (useBridgeLayers) parseStringArray(readStr(s, "layerNames", "[]")) else layers
        val hidden = parseStringArray(readStr(s, "hiddenLayerList", "[]"))
        val soloCur = readStr(s, "soloLayer", "")
        val filter = readStr(s, "layerFilter", "")
        call.args["meshCount"]?.toIntOrNull()?.takeIf { it > 0 }?.let { s.setState("meshCount", it.toString()) }
        call.args["triCount"]?.toIntOrNull()?.takeIf { it > 0 }?.let { s.setState("triCount", it.toString()) }
        s.setState("hasWalkable", (call.args["hasWalkable"] == "true").toString())
        val loadedBms =
          if (bookmarks.isNotEmpty()) bookmarks
          else if (isBridgeProjectActive(s)) synchronized(savedBookmarksLock) { sceneBookmarkNames }
          else emptyList()
        val activeSaved =
          if (isBridgeProjectActive(s)) synchronized(savedBookmarksLock) { savedBookmarks }
          else loadLocalSavedBookmarks(s)
        s.setState("viewerBookmarkName", "")
        syncBookmarkState(s, loadedBms, activeSaved)
        applyLayerState(s, effectiveLayers, hidden, soloCur, filter)
        val hadSolar = readBool(s, "hasSolar", false)
        val fallbackSolar = lastViewerSolar
        if (call.args["hasSolar"] == "true" && solar != null) {
          applySolarMeta(s, solar, preserveUserTime = hadSolar)
        } else if (
          fallbackSolar != null &&
            (fallbackSolar.opt("latitude") as? Number)?.toDouble()?.isFinite() == true
        ) {
          applySolarMeta(s, fallbackSolar, preserveUserTime = hadSolar)
        } else if (!hadSolar) {
          s.setState("hasSolar", "false")
          s.setState("timeOfDayExpr", "")
          val curMood = readStr(s, "viewMood", "").trim()
          if (isNumericMood(curMood)) s.setState("viewMood", lastViewerMood)
        }
        s.setState("isLoadingModel", "false")
        val started = scriptCompileStartedAt.getAndSet(0L)
        val elapsedLabel =
          if (started > 0L && (readStr(s, "inlineCode", "").isNotEmpty() || pendingCompile.get()?.kind != "url")) {
            val ms = (System.currentTimeMillis() - started).coerceAtLeast(1L)
            if (ms >= 1000L) String.format(Locale.US, "%.1f s", ms / 1000.0) else "$ms ms"
          } else ""
        if (elapsedLabel.isNotEmpty()) s.setState("compileMsLabel", elapsedLabel)
        completePendingCompileOnMain(s, elapsedLabel)
      }
      val toReplay = synchronized(queuedReplayPatches) {
        if (queuedReplayPatches.isEmpty()) emptyList()
        else queuedReplayPatches.toList().also { queuedReplayPatches.clear() }
      }
      if (toReplay.isNotEmpty() && replayingPatches.compareAndSet(false, true)) {
        io.execute {
          var replayErr: String? = null
          try {
            for (patch in toReplay) {
              val payload = JSONObject(patch.toString()).put("autoAccept", true)
              val res = runCatching { dispatchSceneEdit(store, payload) }
              val receipt = res.getOrNull()
              if (receipt == null || receipt["applied"] != "true") {
                replayErr =
                  receipt?.get("error")?.takeIf { it.isNotEmpty() }
                    ?: res.exceptionOrNull()?.message
                    ?: "Failed to apply saved patch"
                break
              }
            }
          } finally {
            replayingPatches.set(false)
          }
          if (!replayErr.isNullOrEmpty()) {
            reportPatchFailure(store, "Patch replay failed", replayErr)
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.onMeshClick") { call ->
      val store = call.stateStore ?: return@register null
      if (readStr(store, "spatialMeasure", "none") == "tape") {
        return@register null
      }
      val canSelect =
        (readBool(store, "drawerOpen", false) && readStr(store, "activeTab", "edit") == "edit") ||
          readBool(store, "frameOpen", false) ||
          readBool(store, "photoMode", false)
      if (!canSelect) {
        applySelection(store, JSONArray())
        return@register null
      }
      val mesh = call.args["mesh"]?.trim() ?: ""
      if (mesh.isEmpty()) {
        applySelection(store, JSONArray())
        return@register null
      }
      val hitX = call.args["hitX"]?.toDoubleOrNull() ?: 0.0
      val hitY = call.args["hitY"]?.toDoubleOrNull() ?: 0.0
      val hitZ = call.args["hitZ"]?.toDoubleOrNull() ?: 0.0
      val hitNX = call.args["hitNX"]?.toDoubleOrNull() ?: 0.0
      val hitNY = call.args["hitNY"]?.toDoubleOrNull() ?: 0.0
      val hitNZ = call.args["hitNZ"]?.toDoubleOrNull() ?: 0.0
      val nodeIndex = call.args["nodeIndex"]?.toIntOrNull() ?: -1
      val prev = readJsonArray(store, "selections")
      val next = JSONArray()
      if (!(prev.length() == 1 && prev.optJSONObject(0)?.optString("mesh") == mesh)) {
        next.put(
          JSONObject()
            .put("mesh", mesh)
            .put("nodeIndex", nodeIndex)
            .put("hitX", hitX)
            .put("hitY", hitY)
            .put("hitZ", hitZ)
            .put("hitNX", hitNX)
            .put("hitNY", hitNY)
            .put("hitNZ", hitNZ)
            .put("coordsLabel", String.format(Locale.US, "%.2f, %.2f, %.2f", hitX, hitY, hitZ))
        )
      }
      applySelection(store, next)
      null
    }

    HostFunctionRegistry.register("studio.clearSelection") { call ->
      call.stateStore?.let { applySelection(it, JSONArray()) }
      null
    }

    HostFunctionRegistry.register("studio.removeSelection") { call ->
      val store = call.stateStore ?: return@register null
      val mesh = call.args["mesh"] ?: return@register null
      val prev = readJsonArray(store, "selections")
      val next = JSONArray()
      for (i in 0 until prev.length()) {
        val obj = prev.optJSONObject(i) ?: continue
        if (obj.optString("mesh") != mesh) next.put(obj)
      }
      applySelection(store, next)
      null
    }

    HostFunctionRegistry.register("studio.toggleLayer") { call ->
      val store = call.stateStore ?: return@register null
      val name = call.args["name"] ?: return@register null
      postState(store) { s ->
        val layers = parseStringArray(readStr(s, "layerNames", "[]"))
        if (name !in layers) return@postState
        val solo = readStr(s, "soloLayer", "")
        val nextHidden =
          if (solo.isNotEmpty() && solo in layers) {
            if (name == solo) layers.toList() else layers.filter { it != solo && it != name }
          } else {
            val hidden = parseStringArray(readStr(s, "hiddenLayerList", "[]")).toMutableSet()
            if (!hidden.remove(name)) hidden.add(name)
            hidden.toList()
          }
        val filter = readStr(s, "layerFilter", "")
        applyLayerState(s, layers, nextHidden, "", filter)
      }
      null
    }

    HostFunctionRegistry.register("studio.soloLayer") { call ->
      val store = call.stateStore ?: return@register null
      val name = (call.args["name"] ?: "").trim()
      postState(store) { s ->
        val layers = parseStringArray(readStr(s, "layerNames", "[]"))
        val hidden = parseStringArray(readStr(s, "hiddenLayerList", "[]"))
        val cur = readStr(s, "soloLayer", "")
        val nextSolo = when {
          name.isEmpty() || cur == name -> ""
          name in layers -> name
          else -> cur
        }
        val filter = readStr(s, "layerFilter", "")
        applyLayerState(s, layers, hidden, nextSolo, filter)
      }
      null
    }

    HostFunctionRegistry.register("studio.showAllLayers") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { s ->
        val layers = parseStringArray(readStr(s, "layerNames", "[]"))
        val filter = readStr(s, "layerFilter", "")
        applyLayerState(s, layers, emptyList(), "", filter)
      }
      null
    }

    HostFunctionRegistry.register("studio.hideAllLayers") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { s ->
        val layers = parseStringArray(readStr(s, "layerNames", "[]"))
        val filter = readStr(s, "layerFilter", "")
        applyLayerState(s, layers, layers.toList(), "", filter)
      }
      null
    }

    HostFunctionRegistry.register("studio.setLayerFilter") { call ->
      val store = call.stateStore ?: return@register null
      val query = call.args["query"] ?: ""
      postState(store) { s ->
        val layers = parseStringArray(readStr(s, "layerNames", "[]"))
        val hidden = parseStringArray(readStr(s, "hiddenLayerList", "[]"))
        val solo = readStr(s, "soloLayer", "")
        applyLayerState(s, layers, hidden, solo, query)
      }
      null
    }

    HostFunctionRegistry.register("studio.setTimeOfDay") { call ->
      val store = call.stateStore ?: return@register null
      val raw = call.args["hour"]?.toDoubleOrNull() ?: return@register null
      val h = max(0.0, min(24.0, raw))
      val mood = normalizeSolarMood(call.args["mood"])
      postState(store) {
        val prevMood = readStr(it, "viewMood", "").trim()
        it.setState("timeOfDay", h.toString())
        it.setState("timeOfDayLabel", formatHour(h))
        if (mood.isNotEmpty()) {
          it.setState("timeOfDayExpr", mood)
          it.setState("viewMood", mood)
        } else {
          val hourStr = h.toString()
          it.setState("timeOfDayExpr", hourStr)
          if (prevMood.isNotEmpty()) it.setState("viewMood", hourStr)
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.setSolarDate") { call ->
      val store = call.stateStore ?: return@register null
      val dateStr = call.args["date"]?.trim()?.takeIf { it.isNotEmpty() } ?: return@register null
      postState(store) { s ->
        val lat = readDouble(s, "solarLatitude", 37.8)
        val lon = readDouble(s, "solarLongitude", -122.25)
        val tz = readDouble(s, "solarTz", localTzOffsetHours())
        val (sr, ss) = computeSunHours(lat, lon, tz, dateStr)
        s.setState("solarDate", dateStr)
        s.setState("sunriseHour", sr.toString())
        s.setState("sunsetHour", ss.toString())
        s.setState("sunriseLabel", formatHour(sr))
        s.setState("sunsetLabel", formatHour(ss))
      }
      null
    }

    HostFunctionRegistry.register("studio.onCameraChange") { call ->
      val store = call.stateStore ?: return@register null
      val orbit = call.args["orbit"] ?: ""
      val target = (call.args["target"] ?: "").trim()
      val phi = call.args["phi"]?.toDoubleOrNull()?.takeIf { it.isFinite() }
      val pitchDeg = call.args["pitchDeg"]?.toDoubleOrNull()?.takeIf { it.isFinite() }
      postState(store) { s ->
        val nav = readStr(s, "navigation", "orbit")
        if ((nav == "walkthrough" || nav == "fly") && pitchDeg != null) {
          lastWalkPitchDeg = pitchDeg
          s.setState("frameIsLevel", (abs(pitchDeg) <= 0.75).toString())
          return@postState
        }
        if (frameParseTargetMeters(target) != null) lastCameraTarget = target
        if (orbit.isNotEmpty()) s.setState("lastCameraOrbit", orbit)
        val leveled =
          if (phi != null) abs(phi - 90.0) <= 0.75
          else if (orbit.isNotEmpty()) frameIsLevelOrbit(orbit)
          else readBool(s, "frameIsLevel", false)
        s.setState("frameIsLevel", leveled.toString())
      }
      null
    }

    HostFunctionRegistry.register("studio.setNavigation") { call ->
      val store = call.stateStore ?: return@register null
      val raw = call.args["mode"] ?: "orbit"
      val mode = if (raw == "walkthrough" || raw == "fly") raw else "orbit"
      postState(store) { s ->
        lastWalkPitchDeg = Double.NaN
        s.setState("navigation", mode)
        s.setState("cameraLensShift", "0")
        if (mode == "orbit") s.setState("fieldOfView", readStr(s, "defaultFieldOfView", ""))
      }
      null
    }

    HostFunctionRegistry.register("studio.levelCamera") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { s ->
        val nav = readStr(s, "navigation", "orbit")
        s.setState("viewerBookmarkName", "")
        if (nav == "walkthrough" || nav == "fly") {
          val pitch = lastWalkPitchDeg
          if (pitch.isFinite()) {
            val fov = readDouble(s, "walkFov", 70.0).takeIf { it in 12.0..110.0 } ?: 70.0
            val existingShift = readDouble(s, "cameraLensShift", 0.0)
            val (shift, _) = frameTiltToLensShift(pitch, fov, existingShift)
            s.setState("cameraLensShift", shift.toString())
            lastWalkPitchDeg = 0.0
          }
          emitCameraAction(s, JSONObject().put("level", true).put("jump", true))
          s.setState("frameIsLevel", "true")
          return@postState
        }
        val curOrbit = readStr(s, "lastCameraOrbit", "").ifEmpty { readStr(s, "pinnedCameraOrbit", "") }
        val curTarget = lastCameraTarget.ifEmpty { readStr(s, "pinnedCameraTarget", "") }
        val parsedOrbit = frameParseOrbit(curOrbit)
        if (parsedOrbit != null && abs(parsedOrbit.second - 90.0) > 0.75) {
          val parsedTarget = frameParseTargetMeters(curTarget)
          val radiusM = frameParseMeters(parsedOrbit.third)
          if (parsedTarget != null && radiusM != null && radiusM > 0.001) {
            val fov = frameParseAngleDeg(readStr(s, "fieldOfView", ""))?.coerceIn(12.0, 110.0) ?: 30.0
            val existingShift = readDouble(s, "cameraLensShift", 0.0)
            val (shift, absorbedDeltaDeg) = frameTiltToLensShift(parsedOrbit.second - 90.0, fov, existingShift)
            val dRad = absorbedDeltaDeg * PI / 180.0
            val nextRadius = max(0.01, radiusM * cos(dRad))
            val nextTargetY = parsedTarget.second - radiusM * sin(dRad)
            val nextOrbit = String.format(Locale.US, "%.2fdeg 90deg %.4fm", parsedOrbit.first, nextRadius)
            val nextTarget =
              String.format(Locale.US, "%.4fm %.4fm %.4fm", parsedTarget.first, nextTargetY, parsedTarget.third)
            s.setState("cameraLensShift", shift.toString())
            s.setState("pinnedCameraOrbit", nextOrbit)
            s.setState("lastCameraOrbit", nextOrbit)
            s.setState("pinnedCameraTarget", nextTarget)
            lastCameraTarget = nextTarget
            s.setState("frameIsLevel", "true")
            emitCameraAction(
              s,
              JSONObject().put("level", true).put("orbit", nextOrbit).put("target", nextTarget).put("jump", true),
            )
            return@postState
          }
          val leveled = frameLevelOrbit(curOrbit)
          s.setState("cameraLensShift", "0")
          s.setState("pinnedCameraOrbit", leveled)
          s.setState("lastCameraOrbit", leveled)
          s.setState("frameIsLevel", "true")
          emitCameraAction(s, JSONObject().put("level", true).put("orbit", leveled))
          return@postState
        }
        val leveled = frameLevelOrbit(curOrbit)
        s.setState("pinnedCameraOrbit", leveled)
        s.setState("lastCameraOrbit", leveled)
        s.setState("frameIsLevel", "true")
        emitCameraAction(s, JSONObject().put("level", true).put("orbit", leveled))
      }
      null
    }

    HostFunctionRegistry.register("studio.setLensMm") { call ->
      val store = call.stateStore ?: return@register null
      val mm = call.args["mm"]?.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 } ?: return@register null
      val deg = (2.0 * atan(12.0 / mm) * 180.0 / PI).roundToInt().coerceIn(12, 100)
      postState(store) { s ->
        val nav = readStr(s, "navigation", "orbit")
        s.setState("viewerBookmarkName", "")
        s.setState("maxFieldOfView", "100deg")
        s.setState("frameLensMm", mm.roundToInt().toString())
        if (nav == "walkthrough" || nav == "fly") {
          s.setState("walkFov", deg.toString())
        } else {
          s.setState("fieldOfView", "${deg}deg")
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.setEyeHeight") { call ->
      val store = call.stateStore ?: return@register null
      val raw = call.args["meters"]?.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@register null
      val meters = raw.coerceIn(0.4, 4.0)
      postState(store) { s ->
        s.setState("viewerBookmarkName", "")
        s.setState("frameEyeHeight", meters.toString())
        emitCameraAction(s, JSONObject().put("eyeHeight", meters))
      }
      null
    }

    HostFunctionRegistry.register("studio.centerOnSelection") { call ->
      val store = call.stateStore ?: return@register null
      val sels = readJsonArray(store, "selections")
      if (sels.length() == 0) return@register null
      val sel = sels.optJSONObject(sels.length() - 1) ?: return@register null
      val target =
        String.format(
          Locale.US,
          "%.4fm %.4fm %.4fm",
          sel.optDouble("hitX", 0.0),
          sel.optDouble("hitY", 0.0),
          sel.optDouble("hitZ", 0.0),
        )
      val meshName = sel.optString("mesh", "selection").ifEmpty { "selection" }
      postState(store) { s ->
        val curOrbit = readStr(s, "lastCameraOrbit", "").ifEmpty { readStr(s, "pinnedCameraOrbit", "") }
        val orbit = if (readBool(s, "frameIsLevel", false)) frameLevelOrbit(curOrbit) else curOrbit
        s.setState("viewerBookmarkName", "")
        s.setState("cameraLensShift", "0")
        s.setState("navigation", "orbit")
        s.setState("pinnedCameraTarget", target)
        lastCameraTarget = target
        lastWalkPitchDeg = Double.NaN
        if (orbit.isNotEmpty()) s.setState("pinnedCameraOrbit", orbit)
        val act = JSONObject().put("target", target)
        if (orbit.isNotEmpty()) act.put("orbit", orbit)
        emitCameraAction(s, act)
      }
      showToast(store, "Centered on $meshName")
      null
    }

    HostFunctionRegistry.register("studio.squareUpSelection") { call ->
      val store = call.stateStore ?: return@register null
      val sels = readJsonArray(store, "selections")
      if (sels.length() == 0) return@register null
      val sel = sels.optJSONObject(sels.length() - 1) ?: return@register null
      val target =
        String.format(
          Locale.US,
          "%.4fm %.4fm %.4fm",
          sel.optDouble("hitX", 0.0),
          sel.optDouble("hitY", 0.0),
          sel.optDouble("hitZ", 0.0),
        )
      val nx = sel.optDouble("hitNX", 0.0)
      val nz = sel.optDouble("hitNZ", 0.0)
      val meshName = sel.optString("mesh", "surface").ifEmpty { "surface" }
      val curOrbit = readStr(store, "lastCameraOrbit", "").ifEmpty { readStr(store, "pinnedCameraOrbit", "") }
      val radius = frameParseOrbit(curOrbit)?.third ?: "auto"
      val hasNormal = nx.isFinite() && nz.isFinite() && hypot(nx, nz) >= 0.15
      val nextOrbit =
        if (hasNormal) String.format(Locale.US, "%.2fdeg 90deg %s", atan2(nx, nz) * 180.0 / PI, radius)
        else frameLevelOrbit(curOrbit)
      postState(store) { s ->
        s.setState("viewerBookmarkName", "")
        s.setState("cameraLensShift", "0")
        s.setState("navigation", "orbit")
        s.setState("pinnedCameraTarget", target)
        lastCameraTarget = target
        lastWalkPitchDeg = Double.NaN
        s.setState("pinnedCameraOrbit", nextOrbit)
        s.setState("lastCameraOrbit", nextOrbit)
        s.setState("frameIsLevel", "true")
        emitCameraAction(s, JSONObject().put("target", target).put("orbit", nextOrbit).put("level", true))
      }
      showToast(
        store,
        if (hasNormal) "Squared up to $meshName" else "Surface normal unavailable — centered & leveled",
      )
      null
    }

    HostFunctionRegistry.register("studio.onBookmarkChange") { call ->
      val store = call.stateStore ?: return@register null
      val name = call.args["name"] ?: ""
      val rawShift = call.args["lensShift"]?.toDoubleOrNull()?.takeIf { it.isFinite() }
      postState(store) { s ->
        s.setState("activeBookmark", name)
        if (rawShift != null) {
          s.setState("cameraLensShift", rawShift.coerceIn(-0.35, 0.35).toString())
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.selectBookmark") { call ->
      val store = call.stateStore ?: return@register null
      val name = (call.args["name"] ?: "").trim()
      if (name.isEmpty()) return@register null
      val match = synchronized(savedBookmarksLock) {
        savedBookmarks.firstOrNull { it.optString("name").equals(name, ignoreCase = true) }
      }
      postState(store) { s ->
        s.setState("activeBookmark", name)
        if (match == null) {
          lastWalkPitchDeg = Double.NaN
          s.setState("viewerBookmarkName", name)
          s.setState("cameraLensShift", "0")
          return@postState
        }
        s.setState("viewerBookmarkName", "")
        val rawNav = match.optString("navigation", "orbit").ifEmpty { "orbit" }
        val orbit = match.optString("orbit", "")
        val target = match.optString("target", "")
        val hasEyePos = (match.optJSONArray("eyePosition")?.length() ?: 0) >= 3
        val nav =
          if ((rawNav == "walkthrough" || rawNav == "fly") && !hasEyePos && orbit.isNotEmpty()) "orbit"
          else rawNav
        s.setState("navigation", nav)
        if (orbit.isNotEmpty()) {
          s.setState("pinnedCameraOrbit", orbit)
          s.setState("frameIsLevel", frameIsLevelOrbit(orbit).toString())
        }
        if (target.isNotEmpty()) {
          s.setState("pinnedCameraTarget", target)
          lastCameraTarget = target
        }
        lastWalkPitchDeg =
          if (match.has("pitchDeg") && !match.isNull("pitchDeg")) match.optDouble("pitchDeg", Double.NaN)
          else Double.NaN
        if (match.has("fovDeg")) {
          val fov = match.optDouble("fovDeg", Double.NaN)
          if (fov.isFinite()) {
            s.setState("maxFieldOfView", "100deg")
            if (nav == "walkthrough" || nav == "fly") s.setState("walkFov", fov.roundToInt().toString())
            else s.setState("fieldOfView", "${fov}deg")
          }
        }
        if (match.has("eyeHeight")) {
          val eh = match.optDouble("eyeHeight", Double.NaN)
          if (eh.isFinite()) s.setState("frameEyeHeight", eh.toString())
        }
        val rawShift = if (match.has("lensShift") && !match.isNull("lensShift")) match.optDouble("lensShift", Double.NaN) else Double.NaN
        val sh = if (rawShift.isFinite()) rawShift.coerceIn(-0.35, 0.35) else 0.0
        s.setState("cameraLensShift", sh.toString())
        val isWalk = nav == "walkthrough" || nav == "fly"
        val act = JSONObject().put("jump", true)
        if (!isWalk || !hasEyePos) {
          if (orbit.isNotEmpty()) act.put("orbit", orbit)
          if (target.isNotEmpty()) act.put("target", target)
        }
        match.optJSONArray("eyePosition")?.let { act.put("eyePosition", it) }
        if (match.has("yawDeg")) act.put("yawDeg", match.optDouble("yawDeg"))
        if (match.has("pitchDeg")) act.put("pitchDeg", match.optDouble("pitchDeg"))
        if (match.has("eyeHeight")) act.put("eyeHeight", match.optDouble("eyeHeight"))
        emitCameraAction(s, act)
      }
      null
    }

    HostFunctionRegistry.register("studio.saveBookmarkView") { call ->
      val store = call.stateStore ?: return@register null
      val name = (call.args["name"] ?: "").replace(Regex("\\s+"), " ").trim().take(80)
      if (name.isEmpty()) {
        showToast(store, "Enter a name to save this view")
        return@register null
      }
      val nav = readStr(store, "navigation", "orbit")
      val orbit = readStr(store, "lastCameraOrbit", "").ifEmpty { readStr(store, "pinnedCameraOrbit", "") }
      val target = readStr(store, "pinnedCameraTarget", "")
      val fov =
        if (nav == "walkthrough" || nav == "fly") readDouble(store, "walkFov", 70.0)
        else readStr(store, "fieldOfView", "").removeSuffix("deg").trim().toDoubleOrNull()
      val entry = JSONObject().put("name", name).put("navigation", nav)
      if (orbit.isNotEmpty()) entry.put("orbit", orbit)
      if (target.isNotEmpty()) entry.put("target", target)
      if (fov != null && fov.isFinite() && fov in 12.0..110.0) entry.put("fovDeg", fov)
      if (nav == "walkthrough" || nav == "fly") {
        entry.put("eyeHeight", readDouble(store, "frameEyeHeight", 1.65))
      }
      val sh = readDouble(store, "cameraLensShift", 0.0)
      if (sh.isFinite() && abs(sh) > 1e-4) entry.put("lensShift", sh.coerceIn(-0.35, 0.35))
      val existed = synchronized(savedBookmarksLock) {
        mergeBookmarkNameList(sceneBookmarkNames, savedBookmarks).any { it.equals(name, ignoreCase = true) }
      }
      if (isBridgeProjectActive(store)) {
        val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
        io.execute {
          runCatching {
            val (code, body) =
              httpRequest(
                "POST",
                apiUrl(base, "/project/bookmarks"),
                mapOf("Content-Type" to "application/json"),
                entry.toString().toByteArray(StandardCharsets.UTF_8),
              )
            val parsed = JSONObject(body)
            if (code !in 200..299 || !parsed.optBoolean("ok", false)) {
              throw IllegalStateException(parsed.optString("error", "Failed to save view"))
            }
            val arr = parsed.optJSONArray("savedBookmarks") ?: JSONArray()
            val list = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
            postState(store) { s ->
              syncBookmarkState(s, synchronized(savedBookmarksLock) { sceneBookmarkNames }, list)
              s.setState("activeBookmark", name)
              s.setState("viewerBookmarkName", "")
              s.setState("frameSaveOpen", "false")
              s.setState("frameSaveName", "")
            }
            showToast(store, (if (existed) "Updated \"" else "Saved \"") + name + "\"")
          }.onFailure { err ->
            showToast(store, "Save view failed: " + (err.message ?: err.toString()))
          }
        }
        return@register null
      }
      val next = synchronized(savedBookmarksLock) {
        val cur = savedBookmarks.toMutableList()
        val idx = cur.indexOfFirst { it.optString("name").equals(name, ignoreCase = true) }
        if (idx >= 0) cur[idx] = entry else cur.add(entry)
        cur.takeLast(64)
      }
      val arr = JSONArray()
      next.forEach { arr.put(it) }
      prefs.edit().putString(bookmarkStorageKey(store), arr.toString()).apply()
      postState(store) { s ->
        syncBookmarkState(s, synchronized(savedBookmarksLock) { sceneBookmarkNames }, next)
        s.setState("activeBookmark", name)
        s.setState("viewerBookmarkName", "")
        s.setState("frameSaveOpen", "false")
        s.setState("frameSaveName", "")
      }
      showToast(store, (if (existed) "Updated \"" else "Saved \"") + name + "\"")
      null
    }

    HostFunctionRegistry.register("studio.autoFrameShot") { call ->
      val store = call.stateStore ?: return@register null
      if (!readBool(store, "hasModel", false) || readBool(store, "frameAutoBusy", false)) return@register null
      val useBridge = isBridgeProjectActive(store) && bridgeCapabilities.contains("auto-frame")
      val useDirect = isDirectReady(store)
      if (!useBridge && !useDirect) {
        postState(store) { s ->
          s.setState("frameAutoError", "Connect a Direct API key or bridge --frame-cmd in AI Settings to use Auto-frame.")
          if (readBool(s, "photoOpen", false)) {
            syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
          }
          openAutoFrameBackendModal(s)
        }
        return@register null
      }
      val orient = resolvePhotoOrientation(store, null)
      val aspectRatio = if (orient == "portrait") "3:4" else "4:3"
      val targetAspect = if (orient == "portrait") 3.0 / 4.0 else 4.0 / 3.0
      val gen = frameAutoGen.incrementAndGet()
      val nav0 = readStr(store, "navigation", "orbit")
      val undo = JSONObject()
        .put("navigation", nav0)
        .put("orbit", readStr(store, "lastCameraOrbit", "").ifEmpty { readStr(store, "pinnedCameraOrbit", "") })
        .put("target", readStr(store, "pinnedCameraTarget", ""))
        .put("fieldOfView", readStr(store, "fieldOfView", ""))
        .put("maxFieldOfView", readStr(store, "maxFieldOfView", ""))
        .put("walkFov", readInt(store, "walkFov", 70))
        .put("eyeHeight", readDouble(store, "frameEyeHeight", 1.65))
        .put("cameraLensShift", readDouble(store, "cameraLensShift", 0.0))
        .put("frameLensMm", readInt(store, "frameLensMm", 0))
        .put("frameIsLevel", readBool(store, "frameIsLevel", false))
        .put("activeBookmark", readStr(store, "activeBookmark", ""))
      if (nav0 == "walkthrough" || nav0 == "fly") {
        lastWalkPose.get()?.let { wp ->
          wp.optJSONArray("eyePosition")?.takeIf { it.length() >= 3 }?.let { undo.put("eyePosition", JSONArray(it.toString())) }
          if (wp.has("yawDeg") && !wp.isNull("yawDeg")) undo.put("yawDeg", wp.optDouble("yawDeg"))
          if (wp.has("pitchDeg") && !wp.isNull("pitchDeg")) undo.put("pitchDeg", wp.optDouble("pitchDeg"))
          if (wp.has("eyeHeight") && !wp.isNull("eyeHeight")) undo.put("eyeHeight", wp.optDouble("eyeHeight"))
        }
      }
      frameUndoPose.set(undo)
      postState(store) { s ->
        s.setState("frameAutoBusy", "true")
        s.setState("frameAutoError", "")
        s.setState("frameAutoStatus", "Step 1/4 · Inspecting scene…")
        s.setState("frameHasUndo", "true")
        if (readBool(s, "photoMode", false)) {
          s.setState("frameOpen", "false")
          s.setState("sunOpen", "false")
        }
        if (readBool(s, "photoOpen", false)) {
          syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
        }
      }
      io.execute {
        val history = mutableListOf<String>()
        var sceneSummary: JSONObject? = null
        var appliedAny = false
        var appliedOnLastStep = false
        var lastNote = ""
        var hadError = false
        try {
          for (step in 1..4) {
            if (gen != frameAutoGen.get()) return@execute
            postState(store) { it.setState("frameAutoStatus", "Step $step/4 · Capturing view…") }
            val snap = captureSilentSnapshotBlocking(store, 768, targetAspect)
            if (gen != frameAutoGen.get()) return@execute
            if (step == 1 && (nav0 == "walkthrough" || nav0 == "fly")) {
              snap.optJSONObject("walkPose")?.let { wp ->
                val curUndo = frameUndoPose.get()
                if (curUndo != null) {
                  val updated = JSONObject(curUndo.toString())
                  wp.optJSONArray("eyePosition")?.takeIf { it.length() >= 3 }?.let { updated.put("eyePosition", JSONArray(it.toString())) }
                  if (wp.has("yawDeg") && !wp.isNull("yawDeg")) updated.put("yawDeg", wp.optDouble("yawDeg"))
                  if (wp.has("pitchDeg") && !wp.isNull("pitchDeg")) updated.put("pitchDeg", wp.optDouble("pitchDeg"))
                  if (wp.has("eyeHeight") && !wp.isNull("eyeHeight")) updated.put("eyeHeight", wp.optDouble("eyeHeight"))
                  frameUndoPose.compareAndSet(curUndo, updated)
                }
              }
            }
            if (sceneSummary == null) {
              sceneSummary = fetchAutoFrameSceneSummary(store)
              if (gen != frameAutoGen.get()) return@execute
            }
            val nav = readStr(store, "navigation", "orbit")
            val curOrbit = readStr(store, "lastCameraOrbit", "").ifEmpty { readStr(store, "pinnedCameraOrbit", "") }
            val curTarget = readStr(store, "pinnedCameraTarget", "")
            val selsArr = readJsonArray(store, "selections")
            val sels = JSONArray()
            for (i in 0 until min(8, selsArr.length())) {
              selsArr.optJSONObject(i)?.optString("mesh", "")?.takeIf { it.isNotEmpty() }?.let { sels.put(it) }
            }
            postState(store) { it.setState("frameAutoStatus", "Step $step/4 · Evaluating framing…") }
            val proposal =
              if (useBridge) {
                val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
                val reqObj = JSONObject()
                  .put("imageBase64", snap.optString("imageBase64"))
                  .put("mimeType", snap.optString("mimeType", "image/png"))
                  .put("step", step)
                  .put("maxSteps", 4)
                  .put("navigation", nav)
                  .put("orbit", curOrbit)
                  .put("target", curTarget)
                  .put("fovDeg", snap.optDouble("fovDeg", 30.0))
                  .put("orientation", orient)
                  .put("aspectRatio", aspectRatio)
                  .put("activeBookmark", readStr(store, "activeBookmark", ""))
                  .put("selection", sels)
                  .put("history", JSONArray(history))
                  .put("sceneSummary", sceneSummary ?: JSONObject.NULL)
                val (code, body) = httpRequest(
                  "POST",
                  apiUrl(base, "/project/frame"),
                  mapOf("Content-Type" to "application/json"),
                  reqObj.toString().toByteArray(StandardCharsets.UTF_8),
                )
                val parsed = JSONObject(body)
                if (code !in 200..299 || !parsed.optBoolean("ok", false)) {
                  error(parsed.optString("error", "Auto-frame HTTP $code"))
                }
                parseAutoFrameJsonObj(parsed.optJSONObject("proposal") ?: error("Missing proposal"))
              } else {
                val ctx = JSONObject()
                  .put("step", step)
                  .put("maxSteps", 4)
                  .put("navigation", nav)
                  .put("orbit", curOrbit)
                  .put("target", curTarget)
                  .put("fovDeg", snap.optDouble("fovDeg", 30.0))
                  .put("orientation", orient)
                  .put("aspectRatio", aspectRatio)
                  .put("activeBookmark", readStr(store, "activeBookmark", ""))
                  .put("selection", sels)
                  .put("previousCritiques", JSONArray(history.takeLast(4)))
                  .put("sceneSummary", sceneSummary ?: JSONObject.NULL)
                val userText = "Evaluate the attached viewport screenshot and return the next camera JSON:\n$ctx"
                callDirectVisionAutoFrame(store, snap.optString("imageBase64"), snap.optString("mimeType", "image/png"), userText)
              }
            if (gen != frameAutoGen.get()) return@execute
            val done = proposal.optBoolean("done", false)
            if (proposal.has("orbit") || proposal.has("target") || proposal.has("eyePosition") || proposal.has("fovDeg")) {
              val copy = JSONObject(proposal.toString()).put("jump", true)
              applyCameraRelay(store, copy)
              appliedAny = true
              appliedOnLastStep = true
            } else {
              appliedOnLastStep = false
            }
            val note = proposal.optString("critique", "").ifEmpty { if (done) "Framing complete" else "Adjusted camera" }
            lastNote = note
            history.add(note)
            postState(store) { it.setState("frameAutoStatus", note) }
            if (done) break
            Thread.sleep(350L)
            appliedOnLastStep = false
          }
        } catch (err: Exception) {
          if (gen != frameAutoGen.get()) return@execute
          hadError = true
          val msg = (err.message ?: err.toString()).take(220)
          postState(store) { s ->
            s.setState("frameAutoError", msg)
            s.setState("frameAutoStatus", "")
            if (readBool(s, "photoOpen", false)) {
              syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
            }
          }
        } finally {
          if (gen == frameAutoGen.get()) {
            if (!appliedAny) frameUndoPose.set(null)
            postState(store) { s ->
              s.setState("frameAutoBusy", "false")
              if (!appliedAny) s.setState("frameHasUndo", "false")
            }
          }
        }
        if (gen == frameAutoGen.get() && !hadError) {
          if (appliedAny && readBool(store, "photoOpen", false)) {
            if (appliedOnLastStep) Thread.sleep(150L)
            if (gen == frameAutoGen.get() && readBool(store, "photoOpen", false)) {
              startPhotoCapture(store, orient)
            }
          } else if (!appliedAny) {
            showToast(store, lastNote.ifEmpty { "Framing already looks balanced" })
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.cancelAutoFrame") { call ->
      val store = call.stateStore ?: return@register null
      frameAutoGen.incrementAndGet()
      postState(store) { s ->
        s.setState("frameAutoBusy", "false")
        s.setState("frameAutoStatus", "Auto-frame canceled")
      }
      null
    }

    HostFunctionRegistry.register("studio.undoFrame") { call ->
      val store = call.stateStore ?: return@register null
      val prev = frameUndoPose.getAndSet(null) ?: return@register null
      postState(store) { s ->
        s.setState("viewerBookmarkName", "")
        val prevNav = prev.optString("navigation", "orbit").ifEmpty { "orbit" }
        val orbit = prev.optString("orbit", "")
        val target = prev.optString("target", "")
        s.setState("navigation", prevNav)
        s.setState("pinnedCameraOrbit", orbit)
        s.setState("lastCameraOrbit", orbit)
        s.setState("pinnedCameraTarget", target)
        lastCameraTarget = target.ifEmpty { readStr(s, "defaultCameraTarget", "") }.ifEmpty { sceneDefaultTarget }
        lastWalkPitchDeg =
          if (prev.has("pitchDeg") && !prev.isNull("pitchDeg")) prev.optDouble("pitchDeg", Double.NaN)
          else Double.NaN
        s.setState("fieldOfView", prev.optString("fieldOfView", ""))
        s.setState("maxFieldOfView", prev.optString("maxFieldOfView", ""))
        s.setState("walkFov", prev.optInt("walkFov", 70).toString())
        s.setState("frameEyeHeight", prev.optDouble("eyeHeight", 1.65).toString())
        s.setState("cameraLensShift", prev.optDouble("cameraLensShift", 0.0).toString())
        s.setState("frameLensMm", prev.optInt("frameLensMm", 0).toString())
        s.setState("frameIsLevel", prev.optBoolean("frameIsLevel", false).toString())
        s.setState("activeBookmark", prev.optString("activeBookmark", ""))
        s.setState("frameHasUndo", "false")
        s.setState("frameAutoStatus", "Restored previous view")
        s.setState("frameAutoError", "")
        val eyeArr = prev.optJSONArray("eyePosition")?.takeIf { it.length() >= 3 }
        val isWalk = prevNav == "walkthrough" || prevNav == "fly"
        if (orbit.isNotEmpty() || target.isNotEmpty() || (isWalk && eyeArr != null)) {
          val act = JSONObject().put("jump", true)
          if (!isWalk || eyeArr == null) {
            if (orbit.isNotEmpty()) act.put("orbit", orbit)
            if (target.isNotEmpty()) act.put("target", target)
          }
          if (isWalk) {
            if (eyeArr != null) act.put("eyePosition", JSONArray(eyeArr.toString()))
            if (prev.has("yawDeg") && !prev.isNull("yawDeg")) act.put("yawDeg", prev.optDouble("yawDeg"))
            if (prev.has("pitchDeg") && !prev.isNull("pitchDeg")) act.put("pitchDeg", prev.optDouble("pitchDeg"))
            if (prev.has("eyeHeight") && !prev.isNull("eyeHeight")) act.put("eyeHeight", prev.optDouble("eyeHeight"))
          }
          emitCameraAction(s, act)
        }
        if (readBool(s, "photoOpen", false)) {
          syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
          io.execute {
            runCatching { Thread.sleep(150L) }
            if (readBool(store, "photoOpen", false)) startPhotoCapture(store, null)
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.dismissFrameError") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { s ->
        s.setState("frameAutoError", "")
        if (readBool(s, "photoOpen", false)) {
          syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.toggleCutaway") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { s ->
        val next = if (readStr(s, "cutawayMode", "auto") == "off") "auto" else "off"
        s.setState("cutawayMode", next)
      }
      null
    }

    HostFunctionRegistry.register("studio.hideSelectedMeshes") { call ->
      val store = call.stateStore ?: return@register null
      val sels = readJsonArray(store, "selections")
      if (sels.length() == 0) return@register null
      val cur = parseStringArray(readStr(store, "hiddenMeshList", "[]")).toMutableList()
      val seen = cur.toMutableSet()
      var added = 0
      for (i in 0 until sels.length()) {
        val name = sels.optJSONObject(i)?.optString("mesh", "")?.trim().orEmpty()
        if (name.isNotEmpty() && seen.add(name)) {
          cur.add(name)
          added += 1
        }
      }
      if (added == 0) return@register null
      val encoded = JSONArray(cur).toString()
      applySelection(store, JSONArray())
      postState(store) { s ->
        s.setState("hiddenMeshList", encoded)
        s.setState("hiddenMeshesStr", encoded)
      }
      showToast(store, "Hid $added " + if (added == 1) "mesh" else "meshes")
      null
    }

    HostFunctionRegistry.register("studio.restoreHiddenMeshes") { call ->
      val store = call.stateStore ?: return@register null
      val cur = parseStringArray(readStr(store, "hiddenMeshList", "[]"))
      if (cur.isEmpty()) return@register null
      postState(store) { s ->
        s.setState("hiddenMeshList", "[]")
        s.setState("hiddenMeshesStr", "")
      }
      showToast(store, "Restored hidden meshes")
      null
    }

    HostFunctionRegistry.register("studio.resetCamera") { call ->
      val store = call.stateStore ?: return@register null
      applySelection(store, JSONArray())
      postState(store) { s ->
        val defOrbit = readStr(s, "defaultCameraOrbit", "")
        val defTarget = readStr(s, "defaultCameraTarget", "")
        val defFov = readStr(s, "defaultFieldOfView", "")
        val defMinFov = readStr(s, "defaultMinFieldOfView", "")
        val defMaxFov = readStr(s, "defaultMaxFieldOfView", "")
        s.setState("navigation", "orbit")
        s.setState("pinnedCameraOrbit", defOrbit)
        s.setState("pinnedCameraTarget", defTarget)
        lastCameraTarget = defTarget.ifEmpty { sceneDefaultTarget }
        lastWalkPitchDeg = Double.NaN
        s.setState("minFieldOfView", defMinFov)
        s.setState("maxFieldOfView", defMaxFov)
        s.setState("fieldOfView", defFov)
        s.setState("viewerBookmarkName", "")
        s.setState("cameraLensShift", "0")
        s.setState("hiddenMeshList", "[]")
        s.setState("hiddenMeshesStr", "")
        s.setState("frameLensMm", "0")
        s.setState("frameIsLevel", "false")
        s.setState("cameraResetKey", (readInt(s, "cameraResetKey", 0) + 1).toString())
      }
      null
    }

    HostFunctionRegistry.register("studio.loadDemo") { call ->
      val store = call.stateStore ?: return@register null
      val id = call.args["id"]?.trim()?.takeIf { it.isNotEmpty() } ?: return@register null
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      io.execute { loadDemoById(store, id) }
      null
    }

    HostFunctionRegistry.register("studio.setViewOption") { call ->
      val store = call.stateStore ?: return@register null
      val key = call.args["key"] ?: return@register null
      val raw = call.args["value"] ?: ""
      when (key) {
        "autoRotate" -> {
          val next = raw.equals("true", ignoreCase = true) || raw == "1"
          postState(store) {
            if (next && readStr(it, "navigation", "orbit") == "walkthrough") {
              it.setState("navigation", "orbit")
            }
            it.setState("autoRotate", next.toString())
          }
        }
        "exposure" -> {
          val v = raw.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@register null
          val clamped = max(0.4, min(2.5, v))
          postState(store) {
            it.setState("viewExposureAuto", "false")
            it.setState("viewExposure", clamped.toString())
            it.setState("viewExposureAttr", clamped.toString())
            it.setState("viewExposureLabel", String.format(Locale.US, "%.2f", clamped))
          }
        }
        "exposureAuto" -> {
          val next = raw.equals("true", ignoreCase = true) || raw == "1"
          postState(store) {
            val cur = readStr(it, "viewExposure", "1.0").toDoubleOrNull()?.takeIf { d -> d.isFinite() }?.coerceAtLeast(0.0) ?: 1.0
            it.setState("viewExposureAuto", next.toString())
            it.setState("viewExposureAttr", if (next) "auto" else cur.toString())
            it.setState("viewExposureLabel", if (next) "Auto" else String.format(Locale.US, "%.2f", cur))
          }
        }
        "toneMapping" -> {
          val s = raw.trim().lowercase(Locale.US)
          if (s != "neutral" && s != "aces" && s != "agx" && s != "reinhard") return@register null
          postState(store) { it.setState("viewToneMapping", s) }
        }
        "bloom" -> {
          val v = raw.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@register null
          val clamped = max(0.0, min(1.0, v))
          postState(store) {
            it.setState("viewBloom", clamped.toString())
            it.setState("viewBloomLabel", String.format(Locale.US, "%.2f", clamped))
          }
        }
        "explode" -> {
          val v = raw.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@register null
          val clamped = max(0.0, min(1.0, v))
          postState(store) {
            it.setState("explode", clamped.toString())
            it.setState("explodeLabel", "${(clamped * 100.0).roundToInt()}%")
          }
        }
        "sectionAxis" -> {
          val axis = raw.trim().lowercase(Locale.US)
          if (axis != "none" && axis != "x" && axis != "y" && axis != "z") return@register null
          postState(store) {
            it.setState("sectionAxis", axis)
            it.setState("sectionOffset", "0.5")
            it.setState("sectionOffsetLabel", "50%")
            if (axis == "none") {
              it.setState("sectionFlipped", "false")
              it.setState("sectionPlane", "none")
            } else {
              val flipped = readBool(it, "sectionFlipped", false)
              val signed = if (flipped) "-$axis" else axis
              it.setState("sectionPlane", signed)
            }
          }
        }
        "sectionOffset" -> {
          val v = raw.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@register null
          val clamped = max(0.0, min(1.0, v))
          val axis = readStr(store, "sectionAxis", "none")
          if (axis != "x" && axis != "y" && axis != "z") return@register null
          val flipped = readBool(store, "sectionFlipped", false)
          val signed = if (flipped) "-$axis" else axis
          val meters = (clamped - 0.5) * 10.0
          val spec =
            if (kotlin.math.abs(clamped - 0.5) < 0.005) signed
            else String.format(Locale.US, "%s:%.2f", signed, meters)
          postState(store) {
            it.setState("sectionOffset", clamped.toString())
            it.setState("sectionOffsetLabel", "${(clamped * 100.0).roundToInt()}%")
            it.setState("sectionPlane", spec)
          }
        }
        "sectionFlip" -> {
          val nextFlipped = raw.equals("true", ignoreCase = true) || raw == "1"
          postState(store) {
            it.setState("sectionFlipped", nextFlipped.toString())
            val axis = readStr(it, "sectionAxis", "none")
            if (axis == "x" || axis == "y" || axis == "z") {
              val offset = readDouble(it, "sectionOffset", 0.5)
              val signed = if (nextFlipped) "-$axis" else axis
              val meters = (offset - 0.5) * 10.0
              val spec =
                if (kotlin.math.abs(offset - 0.5) < 0.005) signed
                else String.format(Locale.US, "%s:%.2f", signed, meters)
              it.setState("sectionPlane", spec)
            }
          }
        }
        "sectionCap" -> {
          val norm =
            when (raw.trim().lowercase(Locale.US)) {
              "solid", "true", "1" -> "solid"
              "none", "false", "0" -> "none"
              else -> return@register null
            }
          postState(store) { it.setState("sectionCap", norm) }
        }
        "spatialMeasure" -> {
          val mode = raw.trim().lowercase(Locale.US)
          if (mode != "none" && mode != "bounds" && mode != "tape") return@register null
          val readout = if (mode == "bounds") "Bounds overlay active" else ""
          postState(store) {
            it.setState("spatialMeasure", mode)
            it.setState("measureReadout", readout)
          }
          if (mode == "tape") {
            showToast(store, "Tape measure: tap two points on the model")
          } else if (mode == "bounds") {
            showToast(store, "Bounds dimensions enabled")
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.clearMeasure") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) {
        it.setState("measureReadout", "")
        it.setState("measureClearRevision", (readInt(it, "measureClearRevision", 0) + 1).toString())
      }
      showToast(store, "Measurements cleared")
      null
    }

    HostFunctionRegistry.register("studio.onMeasureStart") { call ->
      val store = call.stateStore ?: return@register null
      if (readStr(store, "spatialMeasure", "none") == "tape") {
        postState(store) { it.setState("measureReadout", "Point 1 set — tap second point") }
        showToast(store, "Point 1 set — tap a second point to measure")
      }
      null
    }

    HostFunctionRegistry.register("studio.onMeasureComplete") { call ->
      val store = call.stateStore ?: return@register null
      val formatted = call.args["formatted"]?.trim().orEmpty()
      val meters = call.args["distanceMeters"]?.toDoubleOrNull()
      val label =
        formatted.ifEmpty {
          if (meters != null && meters.isFinite()) {
            if (meters < 1.0) String.format(Locale.US, "%.1f cm", meters * 100.0)
            else String.format(Locale.US, "%.2f m", meters)
          } else ""
        }
      if (label.isNotEmpty()) {
        postState(store) { it.setState("measureReadout", "Last: $label") }
        showToast(store, "Measured: $label")
      }
      null
    }

    HostFunctionRegistry.register("studio.resetView") { call ->
      val store = call.stateStore ?: return@register null
      applySelection(store, JSONArray())
      postState(store) { s ->
        val savedViewerExposure = lastViewerExposure
        resetViewState(s)
        if (savedViewerExposure != null) {
          applyViewerExposure(s, savedViewerExposure)
        }
        val defOrbit = readStr(s, "defaultCameraOrbit", "")
        val defTarget = readStr(s, "defaultCameraTarget", "")
        val defFov = readStr(s, "defaultFieldOfView", "")
        val defMinFov = readStr(s, "defaultMinFieldOfView", "")
        val defMaxFov = readStr(s, "defaultMaxFieldOfView", "")
        s.setState("navigation", "orbit")
        s.setState("pinnedCameraOrbit", defOrbit)
        s.setState("pinnedCameraTarget", defTarget)
        lastCameraTarget = defTarget.ifEmpty { sceneDefaultTarget }
        lastWalkPitchDeg = Double.NaN
        s.setState("minFieldOfView", defMinFov)
        s.setState("maxFieldOfView", defMaxFov)
        s.setState("fieldOfView", defFov)
        s.setState("viewerBookmarkName", "")
        s.setState("cameraLensShift", "0")
        s.setState("hiddenMeshList", "[]")
        s.setState("hiddenMeshesStr", "")
        s.setState("frameLensMm", "0")
        s.setState("frameIsLevel", "false")
        s.setState("cameraResetKey", (readInt(s, "cameraResetKey", 0) + 1).toString())
      }
      null
    }

    HostFunctionRegistry.register("studio.closeProject") { call ->
      val store = call.stateStore ?: return@register null
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      pendingDirectImageName = ""
      pendingDirectImageBytes = null
      localOverrideSession.set(false)
      frameAutoGen.incrementAndGet()
      frameUndoPose.set(null)
      lastWalkPose.set(null)
      postState(store) { s ->
        s.setState("frameOpen", "false")
        s.setState("frameAutoBusy", "false")
        s.setState("frameAutoStatus", "")
        s.setState("frameAutoError", "")
        s.setState("frameHasUndo", "false")
        s.setState("cameraLensShift", "0")
        s.setState("hiddenMeshList", "[]")
        s.setState("hiddenMeshesStr", "")
        s.setState("savedBookmarkCount", "0")
      }
      synchronized(savedBookmarksLock) {
        sceneBookmarkNames = emptyList()
        savedBookmarks = emptyList()
      }
      synchronized(queuedReplayPatches) { queuedReplayPatches.clear() }
      synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.clear() }
      synchronized(localVersions) {
        localVersions.clear()
      }
      localPatchUndoDepth.set(0)
      lastViewerMood = ""
      loadedDemoId = ""
      loadedDemoSource = ""
      activeModelConfigUrl = ""
      activeExplicitSidecar = null
      activeSceneThreeLiveApplied = false
      clearPendingCompile()
      scriptCompileStartedAt.set(0L)
      applySelection(store, JSONArray())
      postState(store) { s ->
        resetViewState(s)
        clearCameraState(s)
        s.setState("hasModel", "false")
        s.setState("isLoadingModel", "false")
        s.setState("modelUrl", "")
        s.setState("inlineCode", "")
        s.setState("compileMsLabel", "")
        s.setState("scriptModalOpen", "false")
        s.setState("scriptModalError", "")
        s.setState("scriptModalDiskChanged", "false")
        s.setState("activeDemoId", "")
        s.setState("title", "Three-Live Studio")
        s.setState("subtitle", "")
        s.setState("entryFile", "")
        s.setState("modelFile", "")
        s.setState("modelBytesLabel", "0 B")
        s.setState("meshCount", "0")
        s.setState("triCount", "0")
        s.setState("drawerOpen", "false")
        s.setState("historyOpen", "false")
        s.setState("layersOpen", "false")
        s.setState("sunOpen", "false")
        s.setState("frameOpen", "false")
        s.setState("frameSaveOpen", "false")
        s.setState("photoMode", "false")
        s.setState("photoOpen", "false")
        s.setState("navigation", "orbit")
        s.setState("activeBookmark", "")
        s.setState("viewerBookmarkName", "")
        s.setState("cameraLensShift", "0")
        s.setState("hiddenMeshList", "[]")
        s.setState("hiddenMeshesStr", "")
        s.setState("hasSolar", "false")
        s.setState("timeOfDayExpr", "")
        s.setState("viewMood", "")
        s.setState("hasWalkable", "false")
        s.setState("hasBookmarks", "false")
        s.setState("bookmarkNames", "[]")
        s.setState("hasChecks", "false")
        s.setState("checksSummary", "")
        s.setState("checksItems", "[]")
        s.setState("files", "[]")
        s.setState("refFiles", "[]")
        s.setState("sourceFiles", "[]")
        s.setState("exportsList", "[]")
        s.setState("extraExportsList", "[]")
        s.setState("primaryGlbExportUrl", "")
        s.setState("primaryGlbSizeLabel", "")
        s.setState("canShareLink", "false")
        s.setState("versions", "[]")
        s.setState("historyItems", "[]")
        s.setState("activeVersionId", "")
        s.setState("activeVersionLabel", "")
        s.setState("canUndo", "false")
        s.setState("explicitLayersFromBridge", "false")
        applyLayerState(s, emptyList(), emptyList(), "", "")
        updateBackendStatus(s)
      }
      null
    }

    HostFunctionRegistry.register("studio.reopenBridgeProject") { call ->
      val store = call.stateStore ?: return@register null
      val url = readStr(store, "bridgeUrl", DEFAULT_BRIDGE_URL)
      io.execute { connectBridge(store, url, silent = false) }
      null
    }

    HostFunctionRegistry.register("studio.exportModel") { call ->
      val store = call.stateStore ?: return@register null
      val format = (call.args["format"] ?: "glb").trim().lowercase(Locale.US)
      if (!readBool(store, "hasModel", false)) {
        showToast(store, "Open a model before exporting")
        return@register null
      }
      if (format == "js") {
        io.execute { exportCurrentScript(store, readStr(store, "entryFile", "")) }
        return@register null
      }
      if (isBridgeProjectActive(store)) {
        val exports = readJsonArray(store, "exportsList")
        var matchUrl = ""
        for (i in 0 until exports.length()) {
          val ex = exports.optJSONObject(i) ?: continue
          val fn = ex.optString("filename", "").lowercase(Locale.US)
          if (fn.endsWith(".$format")) {
            matchUrl = ex.optString("url", "")
            break
          }
        }
        if (matchUrl.isEmpty() && format == "glb") {
          matchUrl = readStr(store, "modelUrl", "")
        }
        if (matchUrl.startsWith("http://") || matchUrl.startsWith("https://")) {
          runCatching {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(matchUrl)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            appContext.startActivity(intent)
          }
          return@register null
        }
      }
      showToast(store, "Connect a bridge to export .${format} on Android")
      null
    }

    HostFunctionRegistry.register("studio.shareLink") { call ->
      val store = call.stateStore ?: return@register null
      val activeDemo = readStr(store, "activeDemoId", "")
      val code = readStr(store, "inlineCode", "")
      if (loadedDemoId.isNotEmpty() && activeDemo == loadedDemoId && code == loadedDemoSource && localPatchUndoDepth.get() == 0) {
        val url = "${PUBLIC_STUDIO_URL}#p=${URLEncoder.encode(loadedDemoId, "UTF-8")}"
        copyToClipboard(store, url, "Copied demo link")
        return@register null
      }
      fun encodeAndCopy(source: String) {
        if (source.isBlank()) {
          showToast(store, "Share link works for single-file .js scenes and demos (export .glb to share binary models)")
          return
        }
        val rawBytes = source.toByteArray(StandardCharsets.UTF_8)
        if (rawBytes.size > MAX_LINK_SCRIPT_BYTES) {
          showToast(store, "Scene exceeds 128 KB link limit")
          return
        }
        val encoded = runCatching { "z:" + deflateRawBase64Url(rawBytes) }.getOrNull()
        if (encoded == null || encoded.length > MAX_LINK_PAYLOAD_CHARS) {
          showToast(store, "Scene is too large for a URL link")
          return
        }
        val msg =
          if (localPatchUndoDepth.get() > 0) "Copied share link (fast patches are not included)"
          else "Copied share link"
        copyToClipboard(store, "${PUBLIC_STUDIO_URL}#s=$encoded", msg)
      }
      if (code.isNotBlank()) {
        encodeAndCopy(code)
        return@register null
      }
      val entryFile = readStr(store, "entryFile", "").trim()
      val connected = isBridgeProjectActive(store)
      val sourceArr = runCatching { JSONArray(readStr(store, "sourceFiles", "[]")) }.getOrDefault(JSONArray())
      if (connected && canShareBridgeEntry(entryFile, sourceArr)) {
        val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
        val relPath = entryFile.replace("\\", "/").split("/").joinToString("/") {
          URLEncoder.encode(it, "UTF-8").replace("+", "%20")
        }
        io.execute {
          val (status, body) = runCatching { httpRequest("GET", apiUrl(base, "/files/$relPath")) }
            .getOrDefault(0 to "")
          if (status in 200..299 && body.isNotBlank()) {
            encodeAndCopy(body)
          } else {
            showToast(store, "Could not load $entryFile from bridge")
          }
        }
        return@register null
      }
      val remoteShare = buildShareableModelUrl(readStr(store, "modelUrl", ""))
      if (remoteShare != null) {
        copyToClipboard(store, remoteShare, "Copied share link")
        return@register null
      }
      showToast(store, "Share link works for single-file .js scenes, demos, and https:// model URLs (export .glb to share local files)")
      null
    }

    HostFunctionRegistry.register("studio.activateAR") { call ->
      val store = call.stateStore ?: return@register null
      showToast(store, "Use the AR button in the viewport to launch Scene Viewer")
      null
    }

    HostFunctionRegistry.register("studio.enterPhotoMode") { call ->
      val store = call.stateStore ?: return@register null
      if (!readBool(store, "hasModel", false)) {
        showToast(store, "Open a model before opening Photo mode")
        return@register null
      }
      val orient = resolvePhotoOrientation(store, null)
      postState(store) { s ->
        s.setState("photoMode", "true")
        s.setState("photoOpen", "false")
        s.setState("photoOrientation", orient)
        s.setState("photoCanNativeShare", "true")
        s.setState("layersOpen", "false")
        s.setState("sunOpen", "false")
        s.setState("frameOpen", "false")
        s.setState("frameSaveOpen", "false")
        s.setState("frameAutoError", "")
        s.setState("photoError", "")
        updateBackendStatus(s)
        syncPhotoStageLayout(s, 0, 0)
      }
      null
    }

    HostFunctionRegistry.register("studio.reframePhoto") { call ->
      val store = call.stateStore ?: return@register null
      photoCaptureGen.incrementAndGet()
      photoRenderGen.incrementAndGet()
      pendingPhotoAction.set("")
      postState(store) { s ->
        s.setState("photoRendering", "false")
        s.setState("photoBusy", "false")
        s.setState("photoOpen", "false")
        s.setState("photoError", "")
        syncPhotoStageLayout(s, 0, 0)
      }
      null
    }

    HostFunctionRegistry.register("studio.exitPhotoMode") { call ->
      val store = call.stateStore ?: return@register null
      frameAutoGen.incrementAndGet()
      photoCaptureGen.incrementAndGet()
      photoRenderGen.incrementAndGet()
      pendingPhotoAction.set("")
      val keepSel = readBool(store, "drawerOpen", false) && readStr(store, "activeTab", "edit") == "edit"
      if (!keepSel) applySelection(store, JSONArray())
      postState(store) { s ->
        s.setState("photoMode", "false")
        s.setState("photoOpen", "false")
        s.setState("photoBusy", "false")
        s.setState("photoRendering", "false")
        s.setState("photoError", "")
        s.setState("frameOpen", "false")
        s.setState("frameSaveOpen", "false")
        s.setState("sunOpen", "false")
        s.setState("frameAutoBusy", "false")
        s.setState("frameAutoError", "")
        s.setState("frameAutoStatus", "")
      }
      null
    }

    HostFunctionRegistry.register("studio.shootPhoto") { call ->
      val store = call.stateStore ?: return@register null
      if (!readBool(store, "hasModel", false)) {
        showToast(store, "Open a model before capturing a photo")
        return@register null
      }
      if (readBool(store, "photoBusy", false) ||
        readBool(store, "photoRendering", false) ||
        readBool(store, "frameAutoBusy", false)
      ) {
        return@register null
      }
      val action = (call.args["action"] ?: "photoreal").trim().lowercase(Locale.US)
      if (action == "photoreal") {
        val cap = resolvePhotoCapability(store)
        if (!cap.canPhotoreal) {
          if (readStr(store, "backendMode", "bridge").trim().lowercase(Locale.US) == "offline") {
            showToast(store, "Switch out of Offline mode in AI settings to render photoreal")
          }
          postState(store) { s ->
            s.setState("backendModalTab", "")
            s.setState("backendModalNotice", "")
            s.setState("backendModalContext", "")
            s.setState("photoSettingsOpen", "true")
            s.setState("backendModalOpen", "true")
            updateBackendStatus(s)
          }
          return@register null
        }
      }
      if (action == "cycles") {
        if (!readBool(store, "bridgeConnected", false) || !bridgeCapabilities.contains("cycles")) {
          showToast(store, "Start the local bridge with --blender-bin blender to render with Cycles")
          return@register null
        }
        if (!isBridgeProjectActive(store)) {
          showToast(store, "Cycles rendering requires an active bridge project")
          return@register null
        }
      }
      applySelection(store, JSONArray())
      postState(store) { s ->
        s.setState("frameOpen", "false")
        s.setState("frameSaveOpen", "false")
        s.setState("sunOpen", "false")
        s.setState("frameAutoError", "")
      }
      pendingPhotoAction.set(action)
      startPhotoCapture(store, null, openOverlay = (action == "photoreal" || action == "cycles"))
      null
    }

    HostFunctionRegistry.register("studio.capturePhoto") { call ->
      val store = call.stateStore ?: return@register null
      pendingPhotoAction.set("")
      startPhotoCapture(store, null, openOverlay = true)
      null
    }

    HostFunctionRegistry.register("studio.setPhotoOrientation") { call ->
      val store = call.stateStore ?: return@register null
      val next = resolvePhotoOrientation(store, call.args["orientation"])
      if (readStr(store, "photoOrientation", "") == next &&
        readBool(store, "photoOpen", false) &&
        !readBool(store, "photoBusy", false)
      ) {
        return@register null
      }
      if (readBool(store, "photoOpen", false) && readBool(store, "hasModel", false)) {
        pendingPhotoAction.set("")
        startPhotoCapture(store, next, openOverlay = true)
      } else {
        postState(store) { s ->
          s.setState("photoOrientation", next)
          syncPhotoStageLayout(s, 0, 0)
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.onPhotoCaptured") { call ->
      val store = call.stateStore ?: return@register null
      val rev = call.args["revision"]?.toDoubleOrNull()?.toInt() ?: -1
      val silentWaiter = synchronized(silentCaptureLock) { pendingSilentCaptures.remove(rev) }
      if (silentWaiter != null) {
        val (latch, slot, silentAspect) = silentWaiter
        val err = call.args["error"]?.trim().orEmpty()
        val fp = call.args["filePath"]?.trim().orEmpty()
        val rawFov = call.args["fovDeg"]?.toDoubleOrNull() ?: 30.0
        val wpRaw = call.args["walkPoseJson"]?.trim().orEmpty()
        val parsedWp =
          if (wpRaw.isNotEmpty()) runCatching { JSONObject(wpRaw) }.getOrNull()?.takeIf { it.optJSONArray("eyePosition")?.length() ?: 0 >= 3 }
          else null
        if (parsedWp != null) lastWalkPose.set(parsedWp)
        io.execute {
          val res = runCatching {
            if (err.isNotEmpty()) error(err)
            if (fp.isEmpty()) error("Empty capture path")
            val rawBytes = File(fp).readBytes()
            val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size) ?: error("Decode failed")
            val bmp =
              if (silentAspect != null && silentAspect > 0.0) {
                cropBitmapToAspect(decoded, rawBytes, silentAspect).first
              } else {
                decoded
              }
            val w = bmp.width
            val h = bmp.height
            val png = encodeScaledPng(bmp, 768)
            bmp.recycle()
            val out = JSONObject()
              .put("imageBase64", Base64.encodeToString(png, Base64.NO_WRAP))
              .put("mimeType", "image/png")
              .put("width", w)
              .put("height", h)
              .put("fovDeg", rawFov)
            if (parsedWp != null) out.put("walkPose", parsedWp)
            out
          }
          slot.set(res)
          latch.countDown()
        }
        return@register null
      }
      val gen = photoCaptureGen.get()
      val targetOrient = pendingPhotoOrientation.get()
      val targetAspect = if (targetOrient == "portrait") 3.0 / 4.0 else 4.0 / 3.0
      val err = call.args["error"]?.trim().orEmpty()
      if (err.isNotEmpty()) {
        pendingPhotoAction.set("")
        postState(store) { s ->
          s.setState("photoBusy", "false")
          if (readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty()) {
            s.setState("photoOpen", "false")
          }
        }
        showToast(store, "Photo capture failed: $err")
        return@register null
      }
      val filePath = call.args["filePath"]?.trim().orEmpty()
      if (filePath.isEmpty()) {
        pendingPhotoAction.set("")
        postState(store) { s ->
          s.setState("photoBusy", "false")
          if (readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty()) {
            s.setState("photoOpen", "false")
          }
        }
        return@register null
      }
      val rawFov = call.args["fovDeg"]?.toDoubleOrNull()
      lastCapturedFovDeg = if (rawFov != null && rawFov.isFinite() && rawFov > 0.0) rawFov else Double.NaN
      val wpRaw = call.args["walkPoseJson"]?.trim().orEmpty()
      val parsedWp =
        if (wpRaw.isNotEmpty()) runCatching { JSONObject(wpRaw) }.getOrNull()?.takeIf { it.optJSONArray("eyePosition")?.length() ?: 0 >= 3 }
        else null
      lastWalkPose.set(parsedWp)
      val visibleNames = parseStringArray(call.args["visibleNamesJson"])
      io.execute {
        runCatching {
            val file = File(filePath)
            if (!file.exists()) error("Captured photo file missing")
            val rawBytes = file.readBytes()
            val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size)
              ?: error("Could not decode captured PNG")
            val (bmp, fullBytes) = cropBitmapToAspect(decoded, rawBytes, targetAspect)
            val width = bmp.width
            val height = bmp.height
            val previewBytes = encodeScaledPng(bmp, 1024)
            val uploadBytes = encodeScaledPng(bmp, 1600)
            bmp.recycle()
            if (gen != photoCaptureGen.get()) return@execute
            photo3dBytes.set(fullBytes)
            photo3dUploadB64.set(Base64.encodeToString(uploadBytes, Base64.NO_WRAP))
            val previewDataUrl = "data:image/png;base64," + Base64.encodeToString(previewBytes, Base64.NO_WRAP)
            val nav = readStr(store, "navigation", "orbit")
            val rawFieldFov = readStr(store, "fieldOfView", "").replace("deg", "", ignoreCase = true).trim().toDoubleOrNull()
            val fov =
              when {
                rawFov != null && rawFov.isFinite() && rawFov > 0.0 -> rawFov
                nav == "walkthrough" -> readDouble(store, "walkFov", 70.0)
                rawFieldFov != null && rawFieldFov > 0.0 -> rawFieldFov
                else -> 30.0
              }
            val namesForPrompt =
              if (visibleNames.isNotEmpty()) visibleNames
              else parseStringArray(store.getState("layerNames"))
            val scenePrompt =
              buildPhotorealScenePrompt(
                title = readStr(store, "title", ""),
                subtitle = readStr(store, "subtitle", ""),
                fovDeg = fov,
                navigation = nav,
                bookmarkName = readStr(store, "activeBookmark", ""),
                hasSolar = readBool(store, "hasSolar", false),
                solarDate = readStr(store, "solarDate", ""),
                timeOfDay = readDouble(store, "timeOfDay", DEFAULT_TIME_OF_DAY),
                solarLatitude = readDouble(store, "solarLatitude", 37.8),
                solarLongitude = readDouble(store, "solarLongitude", -122.25),
                solarTz = readDouble(store, "solarTz", localTzOffsetHours()),
                mood = readStr(store, "viewMood", "").trim().takeIf { it.isNotEmpty() && !isNumericMood(it) } ?: lastViewerMood,
                visibleNames = namesForPrompt,
              )
            postState(store) { s ->
              s.setState("photo3dDataUrl", previewDataUrl)
              s.setState("photoWidth", width.toString())
              s.setState("photoHeight", height.toString())
              syncPhotoStageLayout(s, width, height)
              s.setState("photoScenePrompt", scenePrompt)
              s.setState("photoCanNativeShare", "true")
              s.setState("photoBusy", "false")
              val action = pendingPhotoAction.getAndSet("")
              when (action) {
                "photoreal" -> runPhotorealRender(s, scenePrompt, "")
                "cycles" -> runCyclesRender(s, null)
                "save" -> performSavePhoto(s, false, fullBytes)
                "share" -> performSharePhoto(s, false, fullBytes)
              }
            }
          }
          .onFailure { e ->
            if (gen != photoCaptureGen.get()) return@onFailure
            pendingPhotoAction.set("")
            postState(store) { s ->
              s.setState("photoBusy", "false")
              if (readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty()) {
                s.setState("photoOpen", "false")
              }
            }
            showToast(store, "Photo capture failed: ${e.message ?: e}")
          }
      }
      null
    }

    HostFunctionRegistry.register("studio.photorealRender") { call ->
      val store = call.stateStore ?: return@register null
      runPhotorealRender(store, call.args["prompt"], call.args["tweak"])
      null
    }

    HostFunctionRegistry.register("studio.renderCycles") { call ->
      val store = call.stateStore ?: return@register null
      runCyclesRender(store, call.args["samples"]?.toIntOrNull())
      null
    }

    HostFunctionRegistry.register("studio.savePhoto") { call ->
      val store = call.stateStore ?: return@register null
      val requested = (call.args["variant"] ?: "3d").trim().lowercase(Locale.US)
      val realBytes = photoRealBytes.get()
      val useReal = requested == "photoreal" && realBytes != null
      val bytes = if (useReal) realBytes else photo3dBytes.get()
      if (bytes == null || bytes.isEmpty()) {
        showToast(store, "No photo to save")
        return@register null
      }
      performSavePhoto(store, useReal, bytes)
      null
    }

    HostFunctionRegistry.register("studio.sharePhoto") { call ->
      val store = call.stateStore ?: return@register null
      val requested = (call.args["variant"] ?: "3d").trim().lowercase(Locale.US)
      val realBytes = photoRealBytes.get()
      val useReal = requested == "photoreal" && realBytes != null
      val bytes = if (useReal) realBytes else photo3dBytes.get()
      if (bytes == null || bytes.isEmpty()) {
        showToast(store, "No photo to share")
        return@register null
      }
      performSharePhoto(store, useReal, bytes)
      null
    }

    HostFunctionRegistry.register("studio.openPhotoAiSettings") { call ->
      val store = call.stateStore ?: return@register null
      // Reuse the single AI Backend dialog on top of Photo Preview without
      // closing the captured photo or changing the Edit pane's `backendMode`.
      postState(store) { s ->
        s.setState("backendModalTab", "")
        s.setState("backendModalNotice", "")
        s.setState("backendModalContext", "")
        s.setState("photoSettingsOpen", "true")
        s.setState("backendModalOpen", "true")
        updateBackendStatus(s)
      }
      null
    }

    HostFunctionRegistry.register("studio.openAutoFrameAiSettings") { call ->
      val store = call.stateStore ?: return@register null
      // Open the single AI Backend dialog without changing live or persisted
      // `backendMode` (so dismissing preserves Bridge/Offline).
      postState(store) { s -> openAutoFrameBackendModal(s) }
      null
    }

    HostFunctionRegistry.register("studio.dismissPhotoError") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { s ->
        s.setState("photoError", "")
        s.setState("photoErrorSource", "")
        if (readBool(s, "photoOpen", false)) {
          syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.openCreateDialog") { call ->
      val store = call.stateStore ?: return@register null
      val intent = if (call.args["intent"] == "replace") "replace" else "create"
      val rawTab = call.args["tab"] ?: "open"
      val tab = if (rawTab == "prompt" || rawTab == "paste" || rawTab == "media") rawTab else "open"
      sampleAduReqGen.incrementAndGet()
      synchronized(createLock) {
        createOpenEntries.clear()
        createMediaEntries.clear()
      }
      postState(store) { s ->
        s.setState("createModalIntent", intent)
        s.setState("createTab", tab)
        s.setState("createQueuedFiles", "[]")
        s.setState("createOpenNotice", "")
        s.setState("createUrl", "")
        s.setState("createUrlBusy", "false")
        s.setState("createError", "")
        s.setState("createPasteBusy", "false")
        s.setState("createMediaFiles", "[]")
        s.setState("createMediaPrompt", "")
        s.setState("createMediaWorkflow", "general")
        s.setState("createMediaSampleBusy", "false")
        s.setState("createMediaBusy", "false")
        s.setState("createPromptText", "")
        s.setState("createPromptWorkflow", "general")
        s.setState("createPromptBusy", "false")
        s.setState("historyOpen", "false")
        s.setState("layersOpen", "false")
        s.setState("sunOpen", "false")
        s.setState("createModalOpen", "true")
        syncCreateMediaCapability(s)
      }
      null
    }

    HostFunctionRegistry.register("studio.closeCreateDialog") { call ->
      val store = call.stateStore ?: return@register null
      closeCreateDialog(store)
      null
    }

    HostFunctionRegistry.register("studio.pickCreateFiles") { call ->
      val store = call.stateStore ?: return@register null
      val kind = call.args["kind"] ?: "open"
      val mimes =
        if (kind == "media") listOf("image/*", "application/pdf")
        else listOf("model/gltf-binary", "model/gltf+json", "text/javascript", "application/javascript", "application/octet-stream", "image/*", "*/*")
      mainHandler.post {
        DeviceHardware.showFilePicker(FilePickerOptions(mimes, multiple = true)) { files ->
          if (files == null) {
            showToast(store, "File picker unavailable")
            return@showFilePicker
          }
          if (files.isEmpty()) return@showFilePicker
          postState(store) { it.setState("createError", "") }
          if (kind == "media") {
            queueCreateMediaFiles(store, files)
          } else {
            io.execute { handleCreateOpenPicked(store, files) }
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.removeCreateFile") { call ->
      val store = call.stateStore ?: return@register null
      if (readBool(store, "createMediaBusy", false)) return@register null
      val kind = call.args["kind"] ?: "open"
      if (kind == "media" && call.args["all"] == "true") {
        sampleAduReqGen.incrementAndGet()
        synchronized(createLock) { createMediaEntries.clear() }
        postState(store) { it.setState("createMediaSampleBusy", "false") }
        syncCreateMediaUi(store)
        return@register null
      }
      val id = call.args["id"] ?: return@register null
      synchronized(createLock) {
        if (kind == "media") createMediaEntries.removeAll { it.id == id }
        else createOpenEntries.removeAll { it.id == id }
      }
      if (kind == "media") syncCreateMediaUi(store) else syncCreateOpenUi(store)
      null
    }

    HostFunctionRegistry.register("studio.setCreateMediaWorkflow") { call ->
      val store = call.stateStore ?: return@register null
      if (readBool(store, "createMediaBusy", false)) return@register null
      val raw = (call.args["workflow"] ?: "general").trim().lowercase(Locale.US)
      val wf = if (raw == "architecture") "architecture" else "general"
      postState(store) { s ->
        s.setState("createMediaWorkflow", wf)
        syncCreateMediaCapability(s)
      }
      null
    }

    HostFunctionRegistry.register("studio.loadSampleAduDrawings") { call ->
      val store = call.stateStore ?: return@register null
      val reqGen = sampleAduReqGen.incrementAndGet()
      postState(store) { s ->
        s.setState("createMediaSampleBusy", "true")
        s.setState("createError", "")
      }
      io.execute {
        runCatching {
            val raw =
              runCatching {
                  appContext.assets.open("samples/pacific-adu/manifest.json").bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
                }
                .getOrNull() ?: error("Sample ADU drawings are not bundled in this build.")
            val manifest = JSONObject(raw)
            val sheets = manifest.optJSONArray("sheets") ?: error("Sample ADU manifest contains no sheets.")
            val outDir = File(appContext.cacheDir, "samples/pacific-adu").apply { mkdirs() }
            val outDirCanon = outDir.canonicalPath + File.separator
            val loaded = mutableListOf<QueuedCreateEntry>()
            for (i in 0 until sheets.length()) {
              val sh = sheets.optJSONObject(i) ?: continue
              val fname = sh.optString("file", "").trim()
              if (fname.isEmpty() || fname == "." || fname.contains("/") || fname.contains("\\") || fname.contains("..")) continue
              val dest = File(outDir, fname)
              if (!dest.canonicalPath.startsWith(outDirCanon)) continue
              val bytes = appContext.assets.open("samples/pacific-adu/$fname").use { it.readBytes() }
              dest.writeBytes(bytes)
              val uri = Uri.fromFile(dest).toString()
              loaded.add(
                QueuedCreateEntry(
                  id = "cm_${createEntrySeq.getAndIncrement()}",
                  name = fname,
                  uri = uri,
                  picked = PickedFile(uri, fname),
                  isPdf = false,
                  sizeBytes = bytes.size.toLong(),
                  isSampleAdu = true,
                )
              )
            }
            if (loaded.isEmpty()) error("Sample ADU manifest contains no valid sheets.")
            val accepted =
              synchronized(createLock) {
                if (reqGen != sampleAduReqGen.get()) return@synchronized false
                createMediaEntries.clear()
                createMediaEntries.addAll(loaded)
                true
              }
            if (!accepted) return@execute
            val filesJson = JSONArray().apply {
              for (e in loaded) {
                put(JSONObject().put("id", e.id).put("name", e.name).put("sizeLabel", formatBytes(e.sizeBytes)).put("isPdf", false))
              }
            }.toString()
            postState(store) { s ->
              if (reqGen != sampleAduReqGen.get()) return@postState
              s.setState("createMediaFiles", filesJson)
              s.setState("createMediaWorkflow", "architecture")
              if (readStr(s, "createMediaPrompt", "").trim().isEmpty()) {
                s.setState("createMediaPrompt", SAMPLE_ADU_PROMPT)
              }
              s.setState("createMediaSampleBusy", "false")
              syncCreateMediaCapability(s)
              showToast(s, "Loaded ${loaded.size} Pacific ADU sample sheets (Architecture mode)")
            }
          }
          .onFailure { err ->
            if (reqGen != sampleAduReqGen.get()) return@onFailure
            postState(store) { s ->
              if (reqGen != sampleAduReqGen.get()) return@postState
              s.setState("createMediaSampleBusy", "false")
              s.setState("createError", err.message ?: err.toString())
            }
          }
      }
      null
    }

    HostFunctionRegistry.register("studio.submitCreateFiles") { call ->
      val store = call.stateStore ?: return@register null
      val snapshot = synchronized(createLock) { createOpenEntries.toList() }
      if (snapshot.isEmpty()) return@register null
      val hasEntry = snapshot.any {
        val l = it.name.lowercase(Locale.US)
        l.endsWith(".glb") || l.endsWith(".gltf") || l.endsWith(".js") || l.endsWith(".mjs")
      }
      if (!hasEntry) {
        postState(store) { it.setState("createError", "Add a .glb, .gltf, or .js file as the scene entry.") }
        return@register null
      }
      val entryName = snapshot.firstOrNull { it.isEntry }?.name ?: ""
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      io.execute {
        val picked = snapshot.map { it.picked }
        val ok = handlePickedFiles(store, picked, entryName = entryName, forceLocal = !isCreateOpenUsingBridge(store))
        if (ok) {
          synchronized(createLock) { createOpenEntries.clear() }
          postState(store) { s ->
            s.setState("createQueuedFiles", "[]")
            s.setState("createOpenNotice", "")
            s.setState("createModalOpen", "false")
          }
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.openFromUrl") { call ->
      val store = call.stateStore ?: return@register null
      val raw = (call.args["url"] ?: readStr(store, "createUrl", "")).trim()
      if (raw.isEmpty()) {
        postState(store) { it.setState("createError", "Enter a .glb, .gltf, or .js URL") }
        return@register null
      }
      postState(store) { s ->
        s.setState("createUrl", raw)
        s.setState("createUrlBusy", "true")
        s.setState("createError", "")
      }
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      io.execute { openSceneFromUrl(store, raw) }
      null
    }

    HostFunctionRegistry.register("studio.loadStarterScript") { call ->
      val store = call.stateStore ?: return@register null
      io.execute {
        val list = synchronized(demoCatalog) { demoCatalog.toList() }.ifEmpty { loadDemoManifest() }
        val preset = list.firstOrNull { it.id == "espresso" } ?: list.firstOrNull { it.featured } ?: list.firstOrNull()
        if (preset == null) {
          postState(store) { it.setState("createError", "No example scenes are available") }
          return@execute
        }
        val code = readDemoSource(preset)
        if (code == null) {
          postState(store) { it.setState("createError", "Could not load ${preset.file}") }
          return@execute
        }
        postState(store) { s ->
          s.setState("createPasteFilename", preset.file)
          s.setState("createPasteCode", code)
          s.setState("createError", "")
        }
      }
      null
    }

    HostFunctionRegistry.register("studio.compilePastedScript") { call ->
      val store = call.stateStore ?: return@register null
      val code = call.args["code"]?.takeIf { it.isNotEmpty() } ?: readStr(store, "createPasteCode", "")
      if (code.isBlank()) {
        postState(store) { it.setState("createError", "Paste a Three.js script first") }
        return@register null
      }
      val rawName = (call.args["filename"] ?: readStr(store, "createPasteFilename", "scene.js")).trim().ifEmpty { "scene.js" }
      val filename = if (rawName.lowercase(Locale.US).endsWith(".js") || rawName.lowercase(Locale.US).endsWith(".mjs")) rawName else "$rawName.js"
      postState(store) { s ->
        s.setState("createPasteFilename", filename)
        s.setState("createPasteCode", code)
        s.setState("createPasteBusy", "true")
        s.setState("createError", "")
      }
      cancelActiveDirectMediaBuild(store, resetEditing = true)
      io.execute { compilePastedScript(store, filename, code) }
      null
    }

    HostFunctionRegistry.register("studio.setCreatePromptWorkflow") { call ->
      val store = call.stateStore ?: return@register null
      if (readBool(store, "createPromptBusy", false)) return@register null
      val raw = (call.args["workflow"] ?: "general").trim().lowercase(Locale.US)
      val wf = if (raw == "architecture") "architecture" else "general"
      postState(store) { s ->
        s.setState("createPromptWorkflow", wf)
        syncCreateMediaCapability(s)
      }
      null
    }

    HostFunctionRegistry.register("studio.openCreateAiSettings") { call ->
      val store = call.stateStore ?: return@register null
      val mode = call.args["mode"] ?: ""
      val ctx = if (call.args["context"] == "create-prompt") "create-prompt" else "create-media"
      postState(store) { s ->
        s.setState("photoSettingsOpen", "false")
        s.setState("bridgeSetupOpen", if (mode == "bridge") "true" else "false")
        s.setState("backendModalTab", if (mode == "bridge") "bridge" else "")
        s.setState("backendModalContext", ctx)
        s.setState(
          "backendModalNotice",
          if (ctx == "create-prompt") {
            "Configure a Direct API key for multi-pass text-to-3D generation with visual refinement, or connect a local Bridge + AI runner for full MCP + GLB builds."
          } else {
            "Configure a Direct API key for multi-image and PDF drafts (up to 8 files) with 2 visual refinement passes, or connect a local Bridge + AI runner for full MCP reconstruction and GLB audits."
          },
        )
        s.setState("backendModalOpen", "true")
      }
      null
    }

    HostFunctionRegistry.register("studio.submitCreateFromPrompt") { call ->
      val store = call.stateStore ?: return@register null
      val prompt = (call.args["prompt"] ?: readStr(store, "createPromptText", "")).trim()
      io.execute { submitCreateFromPrompt(store, prompt) }
      null
    }

    HostFunctionRegistry.register("studio.submitCreateFromMedia") { call ->
      val store = call.stateStore ?: return@register null
      val prompt = (call.args["prompt"] ?: readStr(store, "createMediaPrompt", "")).trim()
      io.execute { submitCreateFromMedia(store, prompt) }
      null
    }

    HostFunctionRegistry.register("studio.openScriptModal") { call ->
      val store = call.stateStore ?: return@register null
      val requested = (call.args["path"] ?: readStr(store, "entryFile", "")).trim()
      val bridgeActive = isBridgeProjectActive(store)
      val bridgeScript = bridgeActive && requested.isNotEmpty()
      postState(store) { s ->
        s.setState("scriptModalPath", requested.ifEmpty { "scene.js" })
        s.setState("scriptModalIsBridge", bridgeScript.toString())
        s.setState("scriptModalDiskChanged", "false")
        s.setState("scriptModalError", "")
        s.setState("scriptModalBusy", "false")
        s.setState("scriptModalOpen", "true")
        if (bridgeActive && requested.isNotEmpty()) {
          s.setState("scriptModalLoading", "true")
        } else {
          val code = readStr(s, "inlineCode", "")
          s.setState("scriptModalCode", code)
          s.setState("scriptModalOriginal", code)
          s.setState("scriptModalLoading", "false")
        }
      }
      if (bridgeActive && requested.isNotEmpty()) {
        io.execute { fetchBridgeScriptIntoModal(store, requested, reload = false) }
      }
      null
    }

    HostFunctionRegistry.register("studio.closeScriptModal") { call ->
      val store = call.stateStore ?: return@register null
      closeScriptModal(store)
      null
    }

    HostFunctionRegistry.register("studio.copyScript") { call ->
      val store = call.stateStore ?: return@register null
      val code = call.args["code"] ?: readStr(store, "scriptModalCode", "")
      copyToClipboard(store, code, "Copied script")
      null
    }

    HostFunctionRegistry.register("studio.downloadScript") { call ->
      val store = call.stateStore ?: return@register null
      val code = call.args["code"] ?: readStr(store, "scriptModalCode", "")
      val rawName = (call.args["filename"] ?: readStr(store, "scriptModalPath", "scene.js")).substringAfterLast('/').ifBlank { "scene.js" }
      io.execute { shareTextScript(store, code, rawName) }
      null
    }

    HostFunctionRegistry.register("studio.revertScript") { call ->
      val store = call.stateStore ?: return@register null
      postState(store) { s ->
        s.setState("scriptModalCode", readStr(s, "scriptModalOriginal", ""))
        s.setState("scriptModalError", "")
        s.setState("scriptModalDiskChanged", "false")
      }
      null
    }

    HostFunctionRegistry.register("studio.reloadScriptFromDisk") { call ->
      val store = call.stateStore ?: return@register null
      val target = readStr(store, "scriptModalPath", "").ifEmpty { readStr(store, "entryFile", "") }
      if (!isBridgeProjectActive(store) || target.isEmpty()) return@register null
      postState(store) { s ->
        s.setState("scriptModalLoading", "true")
        s.setState("scriptModalError", "")
      }
      io.execute { fetchBridgeScriptIntoModal(store, target, reload = true) }
      null
    }

    HostFunctionRegistry.register("studio.recompileScript") { call ->
      val store = call.stateStore ?: return@register null
      val code = call.args["code"]?.takeIf { it.isNotEmpty() } ?: readStr(store, "scriptModalCode", "")
      val target = (call.args["path"] ?: readStr(store, "scriptModalPath", "")).trim().ifEmpty {
        readStr(store, "entryFile", "").ifEmpty { "scene.js" }
      }
      if (code.isBlank()) {
        postState(store) { it.setState("scriptModalError", "Script is empty") }
        return@register null
      }
      postState(store) { s ->
        s.setState("scriptModalCode", code)
        s.setState("scriptModalBusy", "true")
        s.setState("scriptModalError", "")
      }
      io.execute { recompileScript(store, target, code) }
      null
    }

    HostFunctionRegistry.register("studio.onSceneError") { call ->
      val store = call.stateStore ?: return@register null
      val msg = (call.args["message"] ?: "Failed to load scene").trim()
      handleSceneCompileError(store, msg)
      null
    }
  }

  private fun formatPhotorealError(raw: String?): String {
    var detail =
      (raw ?: "")
        .replace(Regex("\\s+"), " ")
        .trim()
        .replace(Regex("^(?:Photoreal render failed:\\s*)+", RegexOption.IGNORE_CASE), "")
        .replace(Regex("^(?:Photoreal command failed:\\s*)+", RegexOption.IGNORE_CASE), "")
        .replace(Regex("^(?:Photoreal agent reported failure:\\s*)+", RegexOption.IGNORE_CASE), "")
        .trim()
    if (detail.isEmpty()) {
      return "Photoreal render failed. Retry or check your backend in AI Settings."
    }
    if (detail.length > 200) detail = detail.substring(0, 197).trimEnd() + "…"
    val low = detail.lowercase(Locale.US)
    val hint =
      when {
        Regex("\\b503\\b|no capacity|overloaded|unavailable|temporarily busy|try again later").containsMatchIn(low) ->
          "Image backend is temporarily busy. Retry shortly or switch backends in AI Settings."
        Regex("\\b429\\b|rate limit|quota|resource exhausted").containsMatchIn(low) ->
          "Image backend rate limit or quota reached. Retry shortly or switch backends in AI Settings."
        Regex("\\b401\\b|\\b403\\b|unauthorized|forbidden|invalid api key|api key not valid|authentication").containsMatchIn(low) ->
          "Image AI authentication failed. Check your API key in AI Settings."
        Regex("\\b501\\b|not configured").containsMatchIn(low) ->
          "Photoreal rendering is not configured. Connect an image backend in AI Settings."
        Regex("timed out|timeout|\\b504\\b|\\b408\\b|exit code 124").containsMatchIn(low) ->
          "Photoreal render timed out. Retry or switch backends in AI Settings."
        Regex("failed to fetch|networkerror|econnrefused|unreachable|could not connect|offline").containsMatchIn(low) ->
          "Could not reach the image backend. Check your connection or AI Settings."
        else -> return "Photoreal render failed: $detail"
      }
    return "$hint ($detail)"
  }

  private fun runPhotorealRender(store: StateStore, promptOverride: String?, tweakOverride: String?) {
    if (readBool(store, "photoRendering", false)) return
    val uploadB64 = photo3dUploadB64.get()
    if (uploadB64.isEmpty()) {
      showToast(store, "Capture a 3D photo first")
      return
    }
    val cap = resolvePhotoCapability(store)
    if (!cap.canPhotoreal) {
      if (readStr(store, "backendMode", "bridge").trim().lowercase(Locale.US) == "offline") {
        showToast(store, "Switch out of Offline mode in AI settings to render photoreal")
      }
      postState(store) { s ->
        s.setState("backendModalTab", "")
        s.setState("backendModalNotice", "")
        s.setState("backendModalContext", "")
        s.setState("photoSettingsOpen", "true")
        s.setState("backendModalOpen", "true")
        updateBackendStatus(s)
      }
      return
    }
    val basePrompt = (promptOverride ?: readStr(store, "photoScenePrompt", "")).trim()
    val tweak = (tweakOverride ?: readStr(store, "photoTweak", "")).trim()
    val fullPrompt = appendPhotoPromptTweak(basePrompt, tweak)
    val gen = photoRenderGen.incrementAndGet()
    postState(store) { s ->
      s.setState("photoRendering", "true")
      s.setState("photoPendingSource", "photoreal")
      s.setState("photoError", "")
      s.setState("photoErrorSource", "")
      if (readBool(s, "photoOpen", false)) {
        syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
      }
    }
    io.execute {
      runCatching {
          val rawImageBytes =
            when (cap.provider) {
              "gemini" -> callDirectGeminiPhotoreal(store, uploadB64, fullPrompt)
              "openai" -> callDirectOpenAiPhotoreal(store, uploadB64, fullPrompt)
              "bridge" -> {
                val base = normalizeBaseUrl(readStr(store, "bridgeUrl", DEFAULT_BRIDGE_URL))
                val body =
                  JSONObject()
                    .put("imageBase64", uploadB64)
                    .put("mimeType", "image/png")
                    .put("prompt", basePrompt)
                    .put("tweak", tweak)
                    .toString()
                    .toByteArray(StandardCharsets.UTF_8)
                val (code, text) =
                  httpRequest(
                    "POST",
                    apiUrl(base, "/project/photoreal"),
                    mapOf("Content-Type" to "application/json"),
                    body,
                  )
                val json = runCatching { JSONObject(text) }.getOrNull()
                if (code !in 200..299 || json == null || json.optString("imageBase64").isEmpty()) {
                  error(json?.optString("error")?.ifEmpty { null } ?: "Bridge HTTP $code")
                }
                Base64.decode(json.optString("imageBase64"), Base64.DEFAULT)
              }
              else -> error("Unsupported photoreal provider")
            }
          if (gen != photoRenderGen.get()) return@execute
          val bmp = BitmapFactory.decodeByteArray(rawImageBytes, 0, rawImageBytes.size)
            ?: error("Image model returned unreadable image")
          val pngBytes = encodeScaledPng(bmp, 4096)
          val previewBytes = encodeScaledPng(bmp, 1024)
          bmp.recycle()
          if (gen != photoRenderGen.get()) return@execute
          val previewDataUrl = "data:image/png;base64," + Base64.encodeToString(previewBytes, Base64.NO_WRAP)
          postState(store) { s ->
            if (gen != photoRenderGen.get()) return@postState
            photoRealBytes.set(pngBytes)
            s.setState("photoRealDataUrl", previewDataUrl)
            s.setState("photoRenderSource", "photoreal")
            s.setState("photoPendingSource", "")
            s.setState("photoViewMode", "split")
            s.setState("photoSplitPct", "50")
            s.setState("photoRendering", "false")
            s.setState("photoError", "")
            s.setState("photoErrorSource", "")
            syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
            showToast(s, "Photoreal render ready")
          }
        }
        .onFailure { e ->
          if (gen != photoRenderGen.get()) return@onFailure
          val friendly = formatPhotorealError(e.message ?: e.toString())
          postState(store) { s ->
            if (gen != photoRenderGen.get()) return@postState
            s.setState("photoRendering", "false")
            s.setState("photoPendingSource", "")
            s.setState("photoError", friendly)
            s.setState("photoErrorSource", "photoreal")
            if (readBool(s, "photoOpen", false)) {
              syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
            } else {
              showToast(s, friendly)
            }
          }
        }
    }
  }

  private fun runCyclesRender(store: StateStore, samplesOverride: Int?) {
    if (readBool(store, "photoRendering", false)) return
    if (!readBool(store, "bridgeConnected", false) || !bridgeCapabilities.contains("cycles")) {
      showToast(store, "Start the local bridge with --blender-bin blender to render with Cycles")
      return
    }
    if (!isBridgeProjectActive(store)) {
      showToast(store, "Cycles rendering requires an active bridge project")
      return
    }
    val portrait = resolvePhotoOrientation(store, null).equals("portrait", ignoreCase = true)
    val width = if (portrait) 960 else 1280
    val height = if (portrait) 1280 else 960
    val samples = (samplesOverride ?: 64).coerceIn(1, 512)
    val nav = readStr(store, "navigation", "orbit")
    val capFov = lastCapturedFovDeg
    val fovStr = if (nav == "walkthrough" || nav == "fly") readStr(store, "walkFov", "70") else readStr(store, "fieldOfView", "")
    val parsedFov = fovStr.replace("deg", "", ignoreCase = true).trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
    val fovDeg =
      when {
        capFov.isFinite() && capFov > 0.0 -> capFov
        parsedFov != null -> parsedFov
        nav == "walkthrough" || nav == "fly" -> 70.0
        else -> 30.0
      }
    val lensShiftY = readStr(store, "cameraLensShift", "0").trim().toDoubleOrNull()?.takeIf { it.isFinite() } ?: 0.0
    val orbit = readStr(store, "lastCameraOrbit", "").ifEmpty { readStr(store, "pinnedCameraOrbit", "") }
    val targetStr = lastCameraTarget.ifEmpty { readStr(store, "pinnedCameraTarget", "") }
    val curMood = readStr(store, "viewMood", "").trim()
    val mood = if (curMood.isNotEmpty() && !isNumericMood(curMood)) curMood else lastViewerMood
    val expNum = readStr(store, "viewExposure", "1.0").trim().toDoubleOrNull()
    val payload =
      JSONObject()
        .put("width", width)
        .put("height", height)
        .put("samples", samples)
        .put("fovDeg", fovDeg)
        .put("lensShiftY", lensShiftY)
        .put("orbit", orbit)
        .put("targetStr", targetStr)
        .put("mood", mood)
        .put("timeoutMs", 180_000)
    if (readBool(store, "hasSolar", false)) {
      val tod = readStr(store, "timeOfDay", "12").trim().toDoubleOrNull()
      if (tod != null && tod.isFinite()) payload.put("timeOfDay", tod)
    }
    if (expNum != null && expNum.isFinite() && expNum > 0.0) payload.put("exposure", expNum)
    if (nav == "walkthrough" || nav == "fly") {
      lastWalkPose.get()?.let { wp ->
        val ep = wp.optJSONArray("eyePosition")
        val yawDeg = wp.optDouble("yawDeg", Double.NaN)
        val pitchDeg = wp.optDouble("pitchDeg", Double.NaN)
        if (ep != null && ep.length() >= 3 && yawDeg.isFinite() && pitchDeg.isFinite()) {
          val ex = ep.optDouble(0, Double.NaN)
          val ey = ep.optDouble(1, Double.NaN)
          val ez = ep.optDouble(2, Double.NaN)
          if (ex.isFinite() && ey.isFinite() && ez.isFinite()) {
            val yaw = Math.toRadians(yawDeg)
            val pitch = Math.toRadians(pitchDeg)
            val cp = Math.cos(pitch)
            payload.put("position", JSONArray().put(ex).put(ey).put(ez))
            payload.put(
              "target",
              JSONArray()
                .put(ex - Math.sin(yaw) * cp * 5.0)
                .put(ey + Math.sin(pitch) * 5.0)
                .put(ez - Math.cos(yaw) * cp * 5.0),
            )
          }
        }
      }
    }
    val gen = photoRenderGen.incrementAndGet()
    postState(store) { s ->
      s.setState("photoRendering", "true")
      s.setState("photoPendingSource", "cycles")
      s.setState("photoError", "")
      s.setState("photoErrorSource", "")
      if (readBool(s, "photoOpen", false)) {
        syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
      }
    }
    val bodyBytes = payload.toString().toByteArray(StandardCharsets.UTF_8)
    io.execute {
      runCatching {
          val base = normalizeBaseUrl(readStr(store, "bridgeUrl", DEFAULT_BRIDGE_URL))
          val (code, text) =
            httpRequest(
              "POST",
              apiUrl(base, "/project/render-cycles"),
              mapOf("Content-Type" to "application/json"),
              bodyBytes,
              readTimeoutMs = 210_000,
            )
          val json = runCatching { JSONObject(text) }.getOrNull()
          if (code !in 200..299 || json == null || json.optString("imageBase64").isEmpty()) {
            error(json?.optString("error")?.ifEmpty { null } ?: "Bridge HTTP $code")
          }
          val rawBytes = Base64.decode(json.optString("imageBase64"), Base64.DEFAULT)
          if (gen != photoRenderGen.get()) return@execute
          val bmp = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size)
            ?: error("Cycles renderer returned unreadable image")
          val pngBytes = encodeScaledPng(bmp, 4096)
          val previewBytes = encodeScaledPng(bmp, 1024)
          bmp.recycle()
          if (gen != photoRenderGen.get()) return@execute
          val previewDataUrl = "data:image/png;base64," + Base64.encodeToString(previewBytes, Base64.NO_WRAP)
          postState(store) { s ->
            if (gen != photoRenderGen.get()) return@postState
            photoRealBytes.set(pngBytes)
            s.setState("photoRealDataUrl", previewDataUrl)
            s.setState("photoRenderSource", "cycles")
            s.setState("photoPendingSource", "")
            s.setState("photoViewMode", "split")
            s.setState("photoSplitPct", "50")
            s.setState("photoRendering", "false")
            s.setState("photoError", "")
            s.setState("photoErrorSource", "")
            syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
            showToast(s, "Cycles render ready")
          }
        }
        .onFailure { e ->
          if (gen != photoRenderGen.get()) return@onFailure
          val msg = e.message ?: e.toString()
          postState(store) { s ->
            if (gen != photoRenderGen.get()) return@postState
            s.setState("photoRendering", "false")
            s.setState("photoPendingSource", "")
            s.setState("photoError", msg)
            s.setState("photoErrorSource", "cycles")
            if (readBool(s, "photoOpen", false)) {
              syncPhotoStageLayout(s, readInt(s, "photoWidth", 0), readInt(s, "photoHeight", 0))
            } else {
              showToast(s, msg)
            }
          }
        }
    }
  }

  private fun postState(store: StateStore, block: (StateStore) -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) block(store)
    else mainHandler.post { block(store) }
  }

  private fun readStr(store: StateStore, key: String, fallback: String): String =
    store.getState(key) ?: fallback

  private fun readBool(store: StateStore, key: String, fallback: Boolean): Boolean =
    when (store.getState(key)?.lowercase(Locale.US)) {
      "true", "1" -> true
      "false", "0" -> false
      else -> fallback
    }

  private fun readInt(store: StateStore, key: String, fallback: Int): Int =
    store.getState(key)?.toIntOrNull() ?: fallback

  private fun readDouble(store: StateStore, key: String, fallback: Double): Double =
    store.getState(key)?.toDoubleOrNull() ?: fallback

  private fun activeVersionIndex(versions: JSONArray): Int {
    for (i in 0 until versions.length()) {
      if (versions.optJSONObject(i)?.optBoolean("active") == true) return i
    }
    return -1
  }

  private fun resolveUndoTargetId(versions: JSONArray): String {
    val idx = activeVersionIndex(versions)
    if (idx < 0) return ""
    val cur = versions.optJSONObject(idx) ?: return ""
    if (cur.has("parentId")) {
      if (!cur.isNull("parentId")) {
        val explicitParent = cur.optString("parentId", "").trim()
        if (explicitParent.isNotEmpty()) {
          for (i in 0 until versions.length()) {
            if (versions.optJSONObject(i)?.optString("id") == explicitParent) {
              return explicitParent
            }
          }
        }
      }
      return ""
    }
    if (idx > 0) {
      return versions.optJSONObject(idx - 1)?.optString("id", "") ?: ""
    }
    return ""
  }

  private fun formatVersionDisplayLabel(label: String, summary: String): String {
    val base = label.trim()
    val cleanSummary = summary.trim().replace(Regex("\\s+"), " ")
    if (cleanSummary.isEmpty() || cleanSummary == base) return base
    return if (base.isNotEmpty()) "$base · $cleanSummary" else cleanSummary
  }

  private fun buildHistoryState(versions: JSONArray, activeVersionId: String): Pair<JSONArray, String> {
    val items = JSONArray()
    var activeLabel = ""
    for (i in versions.length() - 1 downTo 0) {
      val v = versions.optJSONObject(i) ?: continue
      val id = v.optString("id", "")
      val label = v.optString("label", id).ifEmpty { id }
      val summary = v.optString("summary", "")
      val displayLabel = formatVersionDisplayLabel(label, summary)
      val active = v.optBoolean("active")
      if (active && activeLabel.isEmpty()) activeLabel = displayLabel
      items.put(
        JSONObject()
          .put("id", id)
          .put("label", label)
          .put("summary", summary)
          .put("displayLabel", displayLabel)
          .put("active", active)
      )
    }
    if (activeLabel.isEmpty() && activeVersionId.isNotEmpty()) {
      for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        if (item.optString("id") == activeVersionId) {
          activeLabel = item.optString("displayLabel", activeVersionId)
          break
        }
      }
      if (activeLabel.isEmpty()) activeLabel = activeVersionId
    }
    if (activeLabel.isEmpty() && items.length() > 0) {
      activeLabel = items.optJSONObject(0)?.optString("displayLabel", "") ?: ""
    }
    return items to activeLabel
  }

  private fun readJsonArray(store: StateStore, key: String): JSONArray =
    runCatching { JSONArray(store.getState(key) ?: "[]") }.getOrElse { JSONArray() }

  private fun parseStringArray(raw: String?): List<String> {
    if (raw.isNullOrBlank()) return emptyList()
    return runCatching {
        val arr = JSONArray(raw)
        (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotEmpty() } }
      }
      .getOrDefault(emptyList())
  }

  private fun frameParseAngleDeg(tok: String): Double? {
    val s = tok.trim().lowercase(Locale.US)
    if (s.isEmpty() || s == "auto") return null
    return if (s.endsWith("rad")) s.dropLast(3).toDoubleOrNull()?.let { it * 180.0 / PI }
    else s.removeSuffix("deg").toDoubleOrNull()
  }

  private fun frameParseOrbit(raw: String): Triple<Double, Double, String>? {
    val parts = raw.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (parts.size < 2) return null
    val theta = frameParseAngleDeg(parts[0]) ?: return null
    val phi = frameParseAngleDeg(parts[1]) ?: return null
    return Triple(theta, phi, parts.getOrElse(2) { "auto" })
  }

  private fun frameIsLevelOrbit(raw: String): Boolean {
    val p = frameParseOrbit(raw) ?: return false
    return abs(p.second - 90.0) <= 0.75
  }

  private fun frameLevelOrbit(raw: String): String {
    val p = frameParseOrbit(raw)
    val theta = p?.first ?: 0.0
    val radius = p?.third ?: "auto"
    return String.format(Locale.US, "%.2fdeg 90deg %s", theta, radius)
  }

  private fun frameParseMeters(tok: String): Double? {
    val s = tok.trim().lowercase(Locale.US)
    if (s.isEmpty() || s == "auto" || s.endsWith("%") || s.endsWith("cm") || s.endsWith("mm")) return null
    val num = if (s.endsWith("m")) s.dropLast(1) else s
    return if (num.isEmpty()) null else num.toDoubleOrNull()?.takeIf { it.isFinite() }
  }

  private fun frameParseTargetMeters(raw: String): Triple<Double, Double, Double>? {
    val parts = raw.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (parts.size < 3) return null
    val x = frameParseMeters(parts[0]) ?: return null
    val y = frameParseMeters(parts[1]) ?: return null
    val z = frameParseMeters(parts[2]) ?: return null
    return Triple(x, y, z)
  }

  private fun frameTiltToLensShift(pitchDeg: Double, fovDeg: Double, existingShift: Double = 0.0): Pair<Double, Double> {
    val maxShift = 0.35
    val s0 = if (existingShift.isFinite()) existingShift.coerceIn(-maxShift, maxShift) else 0.0
    if (!pitchDeg.isFinite()) return Pair(if (s0 == 0.0) 0.0 else s0, 0.0)
    val pitch = pitchDeg.coerceIn(-85.0, 85.0)
    if (abs(pitch) <= 0.75) return Pair(if (s0 == 0.0) 0.0 else s0, 0.0)
    val fov = if (fovDeg.isFinite() && fovDeg > 0.0) fovDeg.coerceIn(12.0, 110.0) else 30.0
    val denom = 2.0 * tan(fov * PI / 360.0)
    val basePitchRad = atan(s0 * denom)
    val totalPitchDeg = (pitch + basePitchRad * 180.0 / PI).coerceIn(-85.0, 85.0)
    val rawShift = tan(totalPitchDeg * PI / 180.0) / denom
    var shift = rawShift.coerceIn(-maxShift, maxShift)
    if (abs(shift) <= 1e-4) shift = 0.0
    shift = (shift * 10000.0).roundToInt() / 10000.0
    if (shift == 0.0) shift = 0.0
    val newPitchRad = atan(shift * denom)
    val absorbedDeltaDeg = (newPitchRad - basePitchRad) * 180.0 / PI
    return Pair(shift, absorbedDeltaDeg)
  }

  private fun emitCameraAction(store: StateStore, payload: JSONObject) {
    payload.put("rev", cameraActionRev.incrementAndGet())
    store.setState("cameraAction", payload.toString())
  }

  private fun bookmarkStorageKey(store: StateStore): String {
    val id =
      readStr(store, "modelFile", "")
        .ifEmpty { readStr(store, "title", "") }
        .ifEmpty { "default" }
        .take(80)
    return "bookmarks.$id"
  }

  private fun loadLocalSavedBookmarks(store: StateStore): List<JSONObject> {
    val raw = prefs.getString(bookmarkStorageKey(store), "") ?: ""
    if (raw.isBlank()) return emptyList()
    return runCatching {
      val arr = JSONArray(raw)
      (0 until arr.length()).mapNotNull { i ->
        arr.optJSONObject(i)?.takeIf { it.optString("name").isNotBlank() }
      }
    }.getOrDefault(emptyList())
  }

  private fun mergeBookmarkNameList(sceneList: List<String>, savedList: List<JSONObject>): List<String> {
    val out = mutableListOf<String>()
    val seen = mutableSetOf<String>()
    for (r in sceneList) {
      val s = r.trim()
      if (s.isNotEmpty() && seen.add(s.lowercase(Locale.US))) out.add(s)
    }
    for (obj in savedList) {
      val s = obj.optString("name", "").trim()
      if (s.isNotEmpty() && seen.add(s.lowercase(Locale.US))) out.add(s)
    }
    return out
  }

  private fun syncBookmarkState(store: StateStore, sceneList: List<String>, savedList: List<JSONObject>) {
    val merged = synchronized(savedBookmarksLock) {
      sceneBookmarkNames = sceneList.toList()
      savedBookmarks = savedList.toList()
      mergeBookmarkNameList(sceneBookmarkNames, savedBookmarks)
    }
    store.setState("hasBookmarks", merged.isNotEmpty().toString())
    store.setState("bookmarkNames", JSONArray(merged).toString())
    store.setState("savedBookmarkCount", savedList.size.toString())
  }

  private fun nextPhotoCaptureRev(store: StateStore): Int {
    val cur = readInt(store, "photoCaptureRevision", 0)
    return photoRevCounter.updateAndGet { prev -> max(prev, cur) + 1 }
  }

  private val autoFrameSystemPrompt =
    listOf(
        "You are an architectural photographer adjusting ONLY the virtual camera of a live 3D scene.",
        "Never ask to edit, add, remove, or move 3D geometry.",
        "Compose for the attached screenshot's exact aspect ratio (4:3 landscape or 3:4 portrait).",
        "Apply these 6 framing rules:",
        "1. Vertical lines: keep walls vertical (orbit phi=90deg, walkthrough pitchDeg=0) unless framing an elevated exterior overview.",
        "2. Clear foreground: step around, widen, or slightly reposition so pendants, columns, doorframes, or trunks do not block the focal subject.",
        "3. Clean symmetry or two-point angle: either square up cleanly to a centered opening/wall or hold a confident 25-40deg two-point corner composition.",
        "4. Natural focal length: pick vertical fovDeg (36x24mm full-frame) between 24 and 72 (typically 38-67 for interiors, 27-53 for exteriors).",
        "5. Balanced headroom & ground: leave breathing room above roof/ceiling and grounded floor below; do not clip the hero subject.",
        "6. Minimal displacement: refine the current vantage rather than jumping to the opposite side unless completely blocked.",
        "Reply with ONLY one JSON object (no markdown prose):",
        "{\"done\":boolean,\"navigation\":\"orbit\"|\"walkthrough\",\"orbit\":\"thetaDeg phiDeg radiusM\",\"target\":\"xM yM zM\",\"eyePosition\":[x,y,z],\"yawDeg\":number,\"pitchDeg\":number,\"eyeHeight\":number,\"fovDeg\":number,\"critique\":\"short 1-line note\"}",
        "Omit unused pose fields. Set done=true once framing satisfies all 6 rules.",
      )
      .joinToString("\n")

  private fun sanitizeCameraRelayObj(raw: JSONObject): JSONObject {
    val out = JSONObject()
    val nav = raw.optString("navigation", "").trim().lowercase(Locale.US)
    if (nav == "orbit" || nav == "walkthrough" || nav == "fly") out.put("navigation", nav)
    val orbitRaw = raw.optString("orbit", "").trim().take(120)
    if (orbitRaw.isNotEmpty()) {
      val p = frameParseOrbit(orbitRaw)
      if (p != null) {
        val phi = p.second.coerceIn(1.0, 179.0)
        var r = p.third
        if (r.endsWith("m")) {
          val rv = r.dropLast(1).toDoubleOrNull()
          r = if (rv != null && rv.isFinite()) String.format(Locale.US, "%.3fm", rv.coerceIn(0.1, 5000.0)) else ""
        }
        if (r.isNotEmpty()) out.put("orbit", String.format(Locale.US, "%.2fdeg %.2fdeg %s", p.first, phi, r))
      }
    }
    val targetRaw = raw.optString("target", "").trim()
    if (targetRaw.isNotEmpty()) {
      val parts = targetRaw.split(Regex("\\s+")).filter { it.isNotEmpty() }
      if (parts.size >= 3) {
        val x = parts[0].removeSuffix("m").removeSuffix("M").toDoubleOrNull()
        val y = parts[1].removeSuffix("m").removeSuffix("M").toDoubleOrNull()
        val z = parts[2].removeSuffix("m").removeSuffix("M").toDoubleOrNull()
        if (x != null && y != null && z != null && x.isFinite() && y.isFinite() && z.isFinite()) {
          out.put("target", String.format(Locale.US, "%.4fm %.4fm %.4fm", x, y, z))
        }
      }
    }
    raw.optJSONArray("eyePosition")?.takeIf { it.length() >= 3 }?.let { arr ->
      val ex = arr.optDouble(0, Double.NaN)
      val ey = arr.optDouble(1, Double.NaN)
      val ez = arr.optDouble(2, Double.NaN)
      if (ex.isFinite() && ey.isFinite() && ez.isFinite()) {
        out.put("eyePosition", JSONArray().put(ex).put(ey).put(ez))
      }
    }
    if (raw.has("yawDeg") && !raw.isNull("yawDeg")) raw.optDouble("yawDeg", Double.NaN).takeIf { it.isFinite() }?.let { out.put("yawDeg", it) }
    if (raw.has("pitchDeg") && !raw.isNull("pitchDeg")) raw.optDouble("pitchDeg", Double.NaN).takeIf { it.isFinite() }?.let { out.put("pitchDeg", it.coerceIn(-85.0, 85.0)) }
    if (raw.has("eyeHeight") && !raw.isNull("eyeHeight")) raw.optDouble("eyeHeight", Double.NaN).takeIf { it.isFinite() }?.let { out.put("eyeHeight", it.coerceIn(0.4, 4.0)) }
    if (raw.has("fovDeg") && !raw.isNull("fovDeg")) raw.optDouble("fovDeg", Double.NaN).takeIf { it.isFinite() }?.let { out.put("fovDeg", it.coerceIn(18.0, 100.0)) }
    if (raw.has("jump") && !raw.isNull("jump")) out.put("jump", raw.optBoolean("jump", true))
    return out
  }

  private fun parseAutoFrameJsonObj(obj: JSONObject): JSONObject {
    val out = sanitizeCameraRelayObj(obj)
    val done = obj.optBoolean("done", false)
    out.put("done", done)
    out.put("critique", optNullableString(obj, "critique").replace(Regex("\\s+"), " ").trim().take(160))
    if (!done && !out.has("orbit") && !out.has("target") && !out.has("eyePosition") && !out.has("fovDeg")) {
      error("Auto-frame response contained no camera adjustment")
    }
    return out
  }

  private fun parseAutoFrameText(raw: String): JSONObject {
    var s = raw.trim()
    Regex("```(?:json)?\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE).find(s)?.let { s = it.groupValues[1].trim() }
    val first = s.indexOf('{')
    val last = s.lastIndexOf('}')
    if (first >= 0 && last > first) s = s.substring(first, last + 1)
    return parseAutoFrameJsonObj(JSONObject(s))
  }

  private fun applyCameraRelay(store: StateStore, raw: JSONObject) {
    val cam = sanitizeCameraRelayObj(raw)
    if (cam.length() == 0) return
    postState(store) { s ->
      s.setState("viewerBookmarkName", "")
      val orbit = cam.optString("orbit", "")
      val target = cam.optString("target", "")
      val resetsShift =
        orbit.isNotEmpty() || target.isNotEmpty() || cam.has("eyePosition") || cam.has("pitchDeg") || cam.has("navigation")
      if (resetsShift) s.setState("cameraLensShift", "0")
      val nav = cam.optString("navigation", "").ifEmpty { readStr(s, "navigation", "orbit") }
      if (cam.has("navigation")) s.setState("navigation", nav)
      if (orbit.isNotEmpty()) {
        s.setState("pinnedCameraOrbit", orbit)
        s.setState("lastCameraOrbit", orbit)
        s.setState("frameIsLevel", frameIsLevelOrbit(orbit).toString())
      }
      if (target.isNotEmpty()) {
        s.setState("pinnedCameraTarget", target)
        lastCameraTarget = target
      }
      if (cam.has("pitchDeg")) lastWalkPitchDeg = cam.optDouble("pitchDeg", Double.NaN)
      else if (resetsShift) lastWalkPitchDeg = Double.NaN
      if (cam.has("fovDeg")) {
        val fov = cam.optDouble("fovDeg")
        s.setState("maxFieldOfView", "100deg")
        if (nav == "walkthrough" || nav == "fly") s.setState("walkFov", fov.roundToInt().toString())
        else s.setState("fieldOfView", "${fov}deg")
      }
      if (cam.has("eyeHeight")) s.setState("frameEyeHeight", cam.optDouble("eyeHeight").toString())
      if (orbit.isNotEmpty() || target.isNotEmpty() || cam.has("eyePosition") || cam.has("eyeHeight") || cam.has("jump")) {
        val isWalk = nav == "walkthrough" || nav == "fly"
        val act = JSONObject().put("jump", cam.optBoolean("jump", true))
        if (!isWalk || !cam.has("eyePosition")) {
          if (orbit.isNotEmpty()) act.put("orbit", orbit)
          if (target.isNotEmpty()) act.put("target", target)
        }
        cam.optJSONArray("eyePosition")?.let { act.put("eyePosition", it) }
        if (cam.has("yawDeg")) act.put("yawDeg", cam.optDouble("yawDeg"))
        if (cam.has("pitchDeg")) act.put("pitchDeg", cam.optDouble("pitchDeg"))
        if (cam.has("eyeHeight")) act.put("eyeHeight", cam.optDouble("eyeHeight"))
        emitCameraAction(s, act)
      }
    }
  }

  private fun captureSilentSnapshotBlocking(
    store: StateStore,
    maxDimension: Int,
    targetAspect: Double? = null,
  ): JSONObject {
    val rev = nextPhotoCaptureRev(store)
    val latch = CountDownLatch(1)
    val slot = AtomicReference<Result<JSONObject>>(Result.failure(IllegalStateException("Capture timed out")))
    synchronized(silentCaptureLock) { pendingSilentCaptures[rev] = Triple(latch, slot, targetAspect) }
    postState(store) { s ->
      s.setState("photoCaptureOptions", "{\"scale\":1,\"maxDimension\":$maxDimension,\"mimeType\":\"image/png\"}")
      s.setState("photoCaptureRevision", rev.toString())
    }
    val ok = latch.await(12, TimeUnit.SECONDS)
    if (!ok) {
      synchronized(silentCaptureLock) { pendingSilentCaptures.remove(rev) }
      error("Timed out capturing viewport frame")
    }
    return slot.get().getOrThrow()
  }

  private fun handleBridgeCaptureRequest(store: StateStore, base: String, reqId: String, maxDim: Int) {
    val url = apiUrl(base, "/context/capture-result/${Uri.encode(reqId)}")
    val body = runCatching { captureSilentSnapshotBlocking(store, maxDim) }.fold(
      onSuccess = { it },
      onFailure = { JSONObject().put("error", it.message ?: it.toString()) },
    )
    runCatching {
      httpRequest("POST", url, mapOf("Content-Type" to "application/json"), body.toString().toByteArray(StandardCharsets.UTF_8))
    }
  }

  private fun fetchAutoFrameSceneSummary(store: StateStore): JSONObject? {
    if (isBridgeProjectActive(store)) {
      val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
      runCatching {
        val (code, text) = httpRequest("GET", apiUrl(base, "/project/scene-summary"))
        if (code in 200..299) {
          val obj = JSONObject(text)
          if (obj.optBoolean("ok", false)) return JSONObject().put("bounds", obj.opt("bounds") ?: JSONObject.NULL).put("items", obj.optJSONArray("items") ?: JSONArray())
        }
      }
    }
    val layers = parseStringArray(readStr(store, "layerNames", "[]"))
    val items = JSONArray()
    layers.take(64).forEach { items.put(JSONObject().put("name", it)) }
    return JSONObject().put("bounds", JSONObject.NULL).put("items", items)
  }

  private fun callDirectVisionAutoFrame(store: StateStore, imageBase64: String, mimeType: String, userText: String): JSONObject {
    val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
    val endpoint = readStr(store, "directEndpoint", "").trim().ifEmpty { def.endpoint }
    val model = readStr(store, "directModel", "").trim().ifEmpty { def.model }
    val key = readStr(store, "directApiKey", "").trim()
    if (!isAllowedDirectEndpoint(endpoint)) error("Endpoint must be https:// or http://localhost")
    if (provider == "anthropic") {
      val headers = mutableMapOf("Content-Type" to "application/json", "anthropic-version" to "2023-06-01")
      if (key.isNotEmpty()) headers["x-api-key"] = key
      val content = JSONArray()
        .put(JSONObject().put("type", "image").put("source", JSONObject().put("type", "base64").put("media_type", mimeType).put("data", imageBase64)))
        .put(JSONObject().put("type", "text").put("text", userText))
      val body = JSONObject()
        .put("model", model.ifEmpty { "claude-sonnet-4-20250514" })
        .put("max_tokens", 512)
        .put("system", autoFrameSystemPrompt)
        .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", content)))
      val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
      if (code !in 200..299) error("Anthropic HTTP $code: ${text.take(200)}")
      val arr = JSONObject(text).optJSONArray("content") ?: JSONArray()
      val out = buildString {
        for (i in 0 until arr.length()) {
          val b = arr.optJSONObject(i) ?: continue
          if (b.optString("type") == "text") append(b.optString("text"))
        }
      }
      return parseAutoFrameText(out)
    }
    val headers = mutableMapOf("Content-Type" to "application/json")
    if (key.isNotEmpty()) headers["Authorization"] = "Bearer $key"
    val userContent = JSONArray()
      .put(JSONObject().put("type", "text").put("text", userText))
      .put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", "data:$mimeType;base64,$imageBase64")))
    val body = JSONObject()
      .put("temperature", 0.2)
      .put("stream", false)
      .put(
        "messages",
        JSONArray()
          .put(JSONObject().put("role", "system").put("content", autoFrameSystemPrompt))
          .put(JSONObject().put("role", "user").put("content", userContent)),
      )
    if (model.isNotEmpty()) body.put("model", model)
    val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
    if (code !in 200..299) error("LLM HTTP $code: ${text.take(200)}")
    val out = JSONObject(text).optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")?.optString("content", "") ?: ""
    return parseAutoFrameText(out)
  }

  private fun showToast(store: StateStore, msg: String) {
    mainHandler.post {
      toastRunnable?.let { mainHandler.removeCallbacks(it) }
      store.setState("toastMessage", msg)
      if (msg.isNotEmpty()) {
        val r = Runnable { store.setState("toastMessage", "") }
        toastRunnable = r
        mainHandler.postDelayed(r, 3600L)
      }
    }
  }

  private fun normalizeBaseUrl(raw: String): String = raw.trim().trimEnd('/')

  private fun apiUrl(base: String, endpoint: String): String {
    if (endpoint.startsWith("http://") || endpoint.startsWith("https://")) return endpoint
    val b = normalizeBaseUrl(base)
    val p = if (endpoint.startsWith("/")) endpoint else "/$endpoint"
    return if (b.isNotEmpty()) "$b$p" else p
  }

  private fun normalizeProvider(raw: String): String =
    when (raw.trim().lowercase(Locale.US)) {
      "gemini", "openai", "anthropic", "openai-compatible" -> raw.trim().lowercase(Locale.US)
      "custom" -> "openai-compatible"
      else -> "gemini"
    }

  private fun isLoopbackUrl(raw: String): Boolean =
    runCatching {
        val h = URL(raw).host.lowercase(Locale.US)
        h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "[::1]" || h.endsWith(".localhost")
      }
      .getOrDefault(false)

  private fun isAllowedDirectEndpoint(raw: String): Boolean =
    runCatching {
        val u = URL(raw.trim())
        u.protocol == "https" || (u.protocol == "http" && isLoopbackUrl(u.toString()))
      }
      .getOrDefault(false)

  private fun isShareableRemoteModelUrl(raw: String): Boolean =
    runCatching {
        val u = URL(raw.trim())
        u.protocol.equals("https", ignoreCase = true) && !isLoopbackUrl(u.toString())
      }
      .getOrDefault(false)

  private fun buildShareableModelUrl(modelUrl: String, configUrl: String = activeModelConfigUrl): String? {
    val trimmed = modelUrl.trim()
    if (!isShareableRemoteModelUrl(trimmed)) return null
    val encModel = URLEncoder.encode(trimmed, "UTF-8").replace("+", "%20")
    val cfg = configUrl.trim()
    return if (isShareableRemoteModelUrl(cfg)) {
      val encCfg = URLEncoder.encode(cfg, "UTF-8").replace("+", "%20")
      "${PUBLIC_STUDIO_URL}?model=$encModel&config=$encCfg"
    } else {
      "${PUBLIC_STUDIO_URL}?model=$encModel"
    }
  }

  private fun isDirectReady(store: StateStore): Boolean {
    val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
    val endpoint = readStr(store, "directEndpoint", "").trim().ifEmpty { def.endpoint }
    val key = readStr(store, "directApiKey", "").trim()
    if (endpoint.isEmpty() || !isAllowedDirectEndpoint(endpoint)) return false
    if (def.requiresKey && key.isEmpty()) return false
    return true
  }

  private fun optNullableString(obj: JSONObject, key: String, fallback: String = ""): String =
    if (obj.isNull(key)) fallback else obj.optString(key, fallback)

  private fun normalizeSetupRunner(raw: String): String =
    when (raw.trim().lowercase(Locale.US)) {
      "antigravity", "agy" -> "antigravity"
      "claude-code", "claude" -> "claude-code"
      "codex" -> "codex"
      "gemini-cli", "gemini" -> "gemini-cli"
      "watch" -> "watch"
      "custom" -> "custom"
      else -> "antigravity"
    }

  private fun buildBridgeSetupCmd(runnerRaw: String): String =
    when (val runner = normalizeSetupRunner(runnerRaw)) {
      "watch" -> "node apps/studio/bridge/cli.mjs --watch --project ."
      "custom" -> "node apps/studio/bridge/cli.mjs --runner custom --agent-cmd \"<cmd>\" --project ."
      else -> "node apps/studio/bridge/cli.mjs --runner $runner --project ."
    }

  private fun buildBridgeMcpCmd(rawUrl: String): String {
    val base = normalizeBaseUrl(rawUrl)
    return if (base.isNotEmpty() && base != DEFAULT_BRIDGE_URL) {
      "node apps/studio/bridge/cli.mjs mcp --url $base"
    } else {
      "node apps/studio/bridge/cli.mjs mcp"
    }
  }

  private fun stopProjectEvents() {
    val prev = synchronized(eventsLock) {
      eventsGeneration.incrementAndGet()
      activeEventsConn.getAndSet(null)
    }
    prev?.let { runCatching { it.disconnect() } }
  }

  private fun reportPatchFailure(store: StateStore, prefix: String, errMsg: String?) {
    val msg = errMsg?.takeIf { it.isNotEmpty() } ?: "Fast patch was rejected by viewer"
    postState(store) { it.setState("editError", "$prefix: $msg") }
    showToast(store, "$prefix: $msg")
  }

  private fun applyGlbOnlyLiveUpdate(store: StateStore, ev: JSONObject, proj: JSONObject) {
    val reason = optNullableString(ev, "reason")
    if (reason == "patch" && !ev.optBoolean("rebuilt", false)) {
      val patch = ev.optJSONObject("patch") ?: return
      val res = runCatching { dispatchSceneEdit(store, JSONObject(patch.toString()).put("autoAccept", true)) }
      val r = res.getOrNull()
      if (r == null || r["applied"] != "true") {
        reportPatchFailure(
          store,
          "Patch error",
          r?.get("error")?.takeIf { it.isNotEmpty() } ?: res.exceptionOrNull()?.message,
        )
      }
    } else if (reason == "restore") {
      while (localPatchUndoDepth.get() > 0) {
        val r = runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }.getOrNull()
        if (r == null || r["applied"] != "true") break
      }
      val pending = proj.optJSONArray("pendingPatches") ?: return
      for (i in 0 until pending.length()) {
        val p = pending.optJSONObject(i) ?: continue
        val res =
          runCatching { dispatchSceneEdit(store, JSONObject(p.toString()).put("autoAccept", true)) }
        val r = res.getOrNull()
        if (r == null || r["applied"] != "true") {
          reportPatchFailure(
            store,
            "Patch replay failed",
            r?.get("error")?.takeIf { it.isNotEmpty() } ?: res.exceptionOrNull()?.message,
          )
          break
        }
      }
    }
  }

  private fun startProjectEvents(store: StateStore, base: String) {
    val (gen, prev) = synchronized(eventsLock) {
      val g = eventsGeneration.incrementAndGet()
      Pair(g, activeEventsConn.getAndSet(null))
    }
    prev?.let { runCatching { it.disconnect() } }
    if (!bridgeCapabilities.contains("events")) return
    io.execute {
      if (eventsGeneration.get() != gen) return@execute
      var conn: HttpURLConnection? = null
      try {
        conn = (URL(apiUrl(base, "/events")).openConnection() as HttpURLConnection).apply {
          requestMethod = "GET"
          connectTimeout = 8000
          readTimeout = 0
          setRequestProperty("Accept", "text/event-stream")
          setRequestProperty("Cache-Control", "no-cache")
        }
        val registered = synchronized(eventsLock) {
          if (eventsGeneration.get() != gen) {
            false
          } else {
            activeEventsConn.getAndSet(conn)?.let { runCatching { it.disconnect() } }
            true
          }
        }
        if (!registered) {
          runCatching { conn.disconnect() }
          return@execute
        }
        if (conn.responseCode !in 200..299) return@execute
        conn.inputStream.bufferedReader(StandardCharsets.UTF_8).use { reader ->
          while (eventsGeneration.get() == gen && activeEventsConn.get() === conn) {
            val line = reader.readLine() ?: break
            if (!line.startsWith("data:")) continue
            val payload = line.removePrefix("data:").trim()
            val ev = runCatching { JSONObject(payload) }.getOrNull() ?: continue
            val evType = optNullableString(ev, "type")
            if (evType == "project_updated") {
              if (readBool(store, "isEditing", false) || isRestoringVersion.get()) continue
              if (!readBool(store, "hasModel", false) || !isBridgeProjectActive(store)) continue
              val proj = ev.optJSONObject("project") ?: continue
              val nextVer = optNullableString(ev, "versionId", optNullableString(proj, "activeVersionId"))
              val curVer = readStr(store, "activeVersionId", "")
              val rawGlb = optNullableString(proj, "glbUrl")
              val nextUrl = if (rawGlb.isNotEmpty()) apiUrl(base, rawGlb) else ""
              val curUrl = readStr(store, "modelUrl", "")
              if (nextVer.isNotEmpty() && nextVer == curVer && nextUrl == curUrl) continue
              applyProject(store, proj, base, preserveView = true)
              if (readBool(store, "scriptModalOpen", false) && readBool(store, "scriptModalIsBridge", false)) {
                io.execute { notifyScriptModalDiskChange(store, base) }
              }
              if (curUrl.isNotEmpty() && nextUrl == curUrl) {
                applyGlbOnlyLiveUpdate(store, ev, proj)
              }
              val summary =
                optNullableString(ev, "summary", if (nextVer.isNotEmpty()) "Updated $nextVer" else "Scene reloaded")
              showToast(store, "Live reload · $summary")
            } else if (evType == "camera") {
              if (!isBridgeProjectActive(store) || !readBool(store, "hasModel", false)) continue
              ev.optJSONObject("camera")?.let { applyCameraRelay(store, it) }
            } else if (evType == "capture_request") {
              if (!isBridgeProjectActive(store) || !readBool(store, "hasModel", false)) continue
              val reqId = optNullableString(ev, "requestId")
              if (reqId.isNotEmpty()) {
                val maxDim = ev.optInt("maxDimension", 768).coerceIn(128, 2048)
                io.execute { handleBridgeCaptureRequest(store, base, reqId, maxDim) }
              }
            } else if (evType == "bookmarks") {
              if (!isBridgeProjectActive(store)) continue
              val arr = ev.optJSONArray("savedBookmarks") ?: continue
              val list = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
              postState(store) { s ->
                syncBookmarkState(s, synchronized(savedBookmarksLock) { sceneBookmarkNames }, list)
              }
            } else if (evType == "watch_error") {
              val msg = optNullableString(ev, "message")
              if (msg.isNotEmpty()) showToast(store, "Watch build failed: $msg")
            }
          }
        }
      } catch (_: Throwable) {
        // Ignore disconnect on cancel/shutdown.
      } finally {
        if (conn != null) {
          activeEventsConn.compareAndSet(conn, null)
          runCatching { conn.disconnect() }
        }
      }
    }
  }

  private val localOverrideSession = AtomicBoolean(false)

  private fun isBridgeProjectActive(store: StateStore): Boolean =
    readBool(store, "bridgeConnected", false) &&
      readStr(store, "activeDemoId", "").isBlank() &&
      !localOverrideSession.get()

  private fun syncBridgeContext(store: StateStore, selections: JSONArray) {
    if (!isBridgeProjectActive(store) || !readBool(store, "hasModel", false) || !bridgeCapabilities.contains("context")) return
    val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    if (base.isEmpty()) return
    val names = JSONArray()
    var lastHit: JSONArray? = null
    for (i in 0 until selections.length()) {
      val obj = selections.optJSONObject(i) ?: continue
      val mesh = obj.optString("mesh", "").trim()
      if (mesh.isNotEmpty()) names.put(mesh)
      val hx = obj.optDouble("hitX", Double.NaN)
      val hy = obj.optDouble("hitY", Double.NaN)
      val hz = obj.optDouble("hitZ", Double.NaN)
      if (hx.isFinite() && hy.isFinite() && hz.isFinite()) {
        lastHit = JSONArray().put(hx).put(hy).put(hz)
      }
    }
    val payload = JSONObject().put("selection", names).put("prompt", readStr(store, "promptText", ""))
    if (lastHit != null) payload.put("hitPoint", lastHit)
    val cam = JSONObject()
    val orbit = readStr(store, "lastCameraOrbit", "")
    if (orbit.isNotEmpty()) cam.put("orbit", orbit)
    val nav = readStr(store, "navigation", "orbit")
    if (nav.isNotEmpty()) cam.put("navigation", nav)
    val bm = readStr(store, "activeBookmark", "")
    if (bm.isNotEmpty()) cam.put("bookmark", bm)
    if (cam.length() > 0) payload.put("camera", cam)
    val bytes = payload.toString().toByteArray(StandardCharsets.UTF_8)
    io.execute {
      runCatching {
        httpRequest("POST", apiUrl(base, "/context"), mapOf("Content-Type" to "application/json"), bytes)
      }
    }
  }

  private data class PhotoCapability(
    val canPhotoreal: Boolean,
    val state: String,
    val reason: String,
    val provider: String,
    val model: String,
    val backendLabel: String,
  )

  private fun normalizePhotoProvider(raw: String): String {
    val s = raw.trim().lowercase(Locale.US)
    return if (s == "gemini" || s == "openai") s else ""
  }

  private data class PhotoDirectCredentials(
    val apiKey: String,
    val imageModel: String,
    val allowDirectEndpoint: Boolean,
  )

  private fun resolvePhotoDirectCredentials(store: StateStore, provider: String): PhotoDirectCredentials {
    val dProv = normalizeProvider(readStr(store, "directProvider", "gemini"))
    val dKey = readStr(store, "directApiKey", "").trim()
    val dImgModel = readStr(store, "directImageModel", "").trim()
    val pProv = normalizePhotoProvider(readStr(store, "photoProvider", ""))
    val pKey = readStr(store, "photoApiKey", "").trim()
    val pImgModel = readStr(store, "photoImageModel", "").trim()
    val usingDedicatedKey = pKey.isNotEmpty() && (pProv.isEmpty() || pProv == provider)
    val effKey = if (usingDedicatedKey) pKey else if (dProv == provider) dKey else ""
    val defaultModel = if (provider == "openai") DEFAULT_OPENAI_IMAGE_MODEL else DEFAULT_GEMINI_IMAGE_MODEL
    val applyDedicatedModel = pProv.isEmpty() || pProv == provider
    val effModel =
      (if (applyDedicatedModel) pImgModel else "").ifEmpty {
        if (dProv == provider && dImgModel.isNotEmpty()) dImgModel else defaultModel
      }
    return PhotoDirectCredentials(
      apiKey = effKey,
      imageModel = effModel,
      allowDirectEndpoint = !usingDedicatedKey && dProv == provider,
    )
  }

  private fun syncPhotoStageLayout(store: StateStore, photoWidth: Int, photoHeight: Int) {
    val dm = appContext.resources.displayMetrics
    val density = if (dm.density > 0f) dm.density.toDouble() else 1.0
    val vw = if (dm.widthPixels > 0) dm.widthPixels.toDouble() / density else 390.0
    val vh = if (dm.heightPixels > 0) dm.heightPixels.toDouble() / density else 844.0
    val compact = vw < 640.0 || vh < 560.0
    val pw = if (photoWidth > 0) photoWidth.toDouble() else vw
    val ph = if (photoHeight > 0) photoHeight.toDouble() else vh
    val aspect = max(0.25, min(4.0, pw / ph))
    val hasExtraRow =
      (readStr(store, "photoRealDataUrl", "").isNotEmpty() && readStr(store, "photoRenderSource", "") != "cycles") ||
        readStr(store, "photoError", "").isNotEmpty() ||
        readStr(store, "frameAutoError", "").isNotEmpty()
    val chromeH = if (compact) (if (hasExtraRow) 184.0 else 124.0) else (if (hasExtraRow) 188.0 else 128.0)
    val availW = if (compact) max(120.0, floor(vw - 24.0)) else max(360.0, floor(min(vw * 0.92, 1280.0) - 44.0))
    val availH = if (compact) max(80.0, floor(vh - chromeH)) else max(240.0, floor(vh * 0.92 - chromeH))
    var stageW = availW
    var stageH = stageW / aspect
    if (stageH > availH) {
      stageH = availH
      stageW = stageH * aspect
    }
    val minStage = if (compact) 80 else 160
    val finalW = max(minStage, min(availW.toInt(), stageW.roundToInt()))
    val finalH = max(minStage, min(availH.toInt(), stageH.roundToInt()))
    store.setState("photoStageW", "${finalW}px")
    store.setState("photoStageH", "${finalH}px")
    val orient = resolvePhotoOrientation(store, null)
    val vfAspect = if (orient == "portrait") 3.0 / 4.0 else 4.0 / 3.0
    var vfW = vw
    var vfH = vh
    if (vw / vh > vfAspect) vfW = max(1.0, min(vw, (vh * vfAspect).roundToInt().toDouble()))
    else if (vw / vh < vfAspect) vfH = max(1.0, min(vh, (vw / vfAspect).roundToInt().toDouble()))
    val vfWi = vfW.roundToInt()
    val vfHi = vfH.roundToInt()
    val vfX = max(0, (vw.roundToInt() - vfWi) / 2)
    val vfY = max(0, (vh.roundToInt() - vfHi) / 2)
    store.setState("vfPadX", "${vfX}px")
    store.setState("vfPadY", "${vfY}px")
    store.setState("vfFrameW", "${vfWi}px")
    store.setState("vfFrameH", "${vfHi}px")
  }

  private fun resolvePhotoCapability(store: StateStore): PhotoCapability {
    val mode = readStr(store, "backendMode", "bridge").trim().lowercase(Locale.US)
    val connected = readBool(store, "bridgeConnected", false)
    val editAgent = readStr(store, "bridgeAgent", "").trim()
    val dProv = normalizeProvider(readStr(store, "directProvider", "gemini"))
    val dDef = providerDefaults[dProv] ?: providerDefaults.getValue("gemini")
    val endpoint = readStr(store, "directEndpoint", "").trim().ifEmpty { dDef.endpoint }
    val dKey = readStr(store, "directApiKey", "").trim()
    val dImgModel = readStr(store, "directImageModel", "").trim()
    val pProv = normalizePhotoProvider(readStr(store, "photoProvider", ""))
    val pKey = readStr(store, "photoApiKey", "").trim()
    val pImgModel = readStr(store, "photoImageModel", "").trim()

    if (mode == "bridge" && connected && "photoreal" in bridgeCapabilities) {
      val bLabel = bridgePhotorealLabel
      return PhotoCapability(
        canPhotoreal = true,
        state = "ready",
        reason = "",
        provider = "bridge",
        model = bLabel,
        backendLabel = if (bLabel.isNotEmpty()) "Bridge · $bLabel" else "Bridge Photoreal",
      )
    }

    if (mode != "offline") {
      if (pKey.isNotEmpty()) {
        val effProv =
          pProv.ifEmpty { if (dProv == "gemini" || dProv == "openai") dProv else "gemini" }
        val defaultModel = if (effProv == "openai") DEFAULT_OPENAI_IMAGE_MODEL else DEFAULT_GEMINI_IMAGE_MODEL
        val model =
          pImgModel.ifEmpty {
            if (effProv == dProv && dImgModel.isNotEmpty()) dImgModel else defaultModel
          }
        val provName = if (effProv == "openai") "OpenAI" else "Gemini"
        return PhotoCapability(
          canPhotoreal = true,
          state = "ready",
          reason = "",
          provider = effProv,
          model = model,
          backendLabel = "$provName · $model",
        )
      }
      if ((dProv == "gemini" || dProv == "openai") && dKey.isNotEmpty()) {
        val defaultModel = if (dProv == "openai") DEFAULT_OPENAI_IMAGE_MODEL else DEFAULT_GEMINI_IMAGE_MODEL
        val model =
          (if (pProv.isEmpty() || pProv == dProv) pImgModel else "").ifEmpty {
            dImgModel.ifEmpty { defaultModel }
          }
        val provName = if (dProv == "openai") "OpenAI" else "Gemini"
        return PhotoCapability(
          canPhotoreal = true,
          state = "ready",
          reason = "",
          provider = dProv,
          model = model,
          backendLabel = "$provName · $model",
        )
      }
    }

    if (mode == "bridge" && connected) {
      val agentName = editAgent.ifEmpty { "Studio Bridge" }
      return PhotoCapability(
        canPhotoreal = false,
        state = "text-only",
        reason =
          "Edit pane uses $agentName (3D code edits, not image generation) — Copy Scene Prompt for any image tool, or configure Image AI in Settings.",
        provider = "bridge",
        model = "",
        backendLabel = "",
      )
    }

    if (mode == "direct") {
      if ((dProv == "anthropic" && dKey.isNotEmpty()) || (dProv == "openai-compatible" && endpoint.isNotEmpty())) {
        val label = if (dProv == "anthropic") "Anthropic" else "Custom"
        return PhotoCapability(
          canPhotoreal = false,
          state = "text-only",
          reason =
            "Edit provider ($label) is text-only — Copy Scene Prompt for any image tool, or configure Image AI in Settings.",
          provider = dProv,
          model = "",
          backendLabel = "",
        )
      }
      return PhotoCapability(false, "offline", "", dProv, "", "")
    }

    return PhotoCapability(false, "offline", "", "", "", "")
  }

  private fun updateBackendStatus(store: StateStore) {
    val mode = readStr(store, "backendMode", "bridge")
    val connected = readBool(store, "bridgeConnected", false)
    val agent = readStr(store, "bridgeAgent", "")
    val liveWatch = readBool(store, "bridgeLiveWatch", false)
    val url = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    when {
      mode == "direct" -> {
        val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
        val label = providerDefaults[provider]?.label ?: "Custom"
        val ready = isDirectReady(store)
        store.setState("backendDotColor", if (ready) "#38bdf8" else "#94a3b8")
        store.setState("backendStatusLabel", if (ready) "Direct · $label" else "Direct API (setup)")
      }
      mode == "offline" -> {
        store.setState("backendDotColor", "#94a3b8")
        store.setState("backendStatusLabel", "Offline")
      }
      connected -> {
        val remote = url.isNotEmpty() && !isLoopbackUrl(url)
        val activeLabel = agent.ifEmpty { if (liveWatch) "Live Watch" else "" }
        store.setState("backendDotColor", if (activeLabel.isNotEmpty()) "#22c55e" else "#f59e0b")
        store.setState(
          "backendStatusLabel",
          if (activeLabel.isNotEmpty()) (if (remote) "Remote · $activeLabel" else "Local · $activeLabel")
          else "Bridge (no agent)",
        )
      }
      else -> {
        store.setState("backendDotColor", "#94a3b8")
        store.setState("backendStatusLabel", "Offline")
      }
    }
    val cap = resolvePhotoCapability(store)
    val hasAgent = connected && (bridgeCapabilities.contains("coding-agent") || agent.isNotEmpty() || liveWatch)
    val hasPhotoreal = connected && bridgeCapabilities.contains("photoreal")
    val hasAutoFrame = connected && bridgeCapabilities.contains("auto-frame")
    val hasCycles = connected && bridgeCapabilities.contains("cycles")
    store.setState("bridgeHasAgent", if (hasAgent) "true" else "false")
    store.setState("bridgeHasPhotoreal", if (hasPhotoreal) "true" else "false")
    store.setState("bridgeHasAutoFrame", if (hasAutoFrame) "true" else "false")
    store.setState("bridgeHasCycles", if (hasCycles) "true" else "false")
    store.setState("canRenderCycles", if (hasCycles && isBridgeProjectActive(store)) "true" else "false")
    store.setState("bridgeCyclesLabel", if (hasCycles) bridgeCyclesLabel.ifEmpty { "Blender Cycles" } else "Blender Cycles")
    store.setState("photoCanPhotoreal", if (cap.canPhotoreal) "true" else "false")
    store.setState("photoAiState", cap.state)
    store.setState("photoBackendLabel", cap.backendLabel)
    store.setState("photoCapabilityReason", cap.reason)
    if (readBool(store, "photoOpen", false)) {
      syncPhotoStageLayout(store, readInt(store, "photoWidth", 0), readInt(store, "photoHeight", 0))
    }
    syncCreateMediaCapability(store)
  }

  private fun applySelection(store: StateStore, selections: JSONArray) {
    val names = mutableListOf<String>()
    for (i in 0 until selections.length()) {
      val m = selections.optJSONObject(i)?.optString("mesh")?.take(200) ?: continue
      if (m.isNotEmpty() && m !in names) names.add(m)
      if (names.size >= MAX_SELECTED_MESHES) break
    }
    val encoded =
      when {
        names.isEmpty() -> ""
        names.size == 1 && !names[0].trimStart().startsWith("[") -> names[0]
        else -> JSONArray(names).toString()
      }
    postState(store) {
      it.setState("selections", selections.toString())
      it.setState("selectedMeshes", encoded)
    }
    syncBridgeContext(store, selections)
  }

  private fun buildLayerRowsJson(
    layers: List<String>,
    hidden: List<String>,
    solo: String,
    filter: String = "",
  ): String {
    val hiddenSet = hidden.toSet()
    val q = filter.trim().lowercase(Locale.US)
    val arr = JSONArray()
    for (name in layers) {
      if (q.isNotEmpty() && !name.lowercase(Locale.US).contains(q)) continue
      val isHidden = if (solo.isNotEmpty()) solo != name else name in hiddenSet
      arr.put(JSONObject().put("name", name).put("hidden", isHidden).put("solo", solo == name))
    }
    return arr.toString()
  }

  private fun applyLayerState(
    s: StateStore,
    layers: List<String>,
    hidden: List<String>,
    solo: String,
    filter: String,
  ) {
    val list = layers.filter { it.isNotEmpty() }
    val layerSet = list.toSet()
    val cleanHidden = LinkedHashSet<String>()
    for (h in hidden) {
      if (h in layerSet) cleanHidden.add(h)
    }
    val hiddenList = cleanHidden.toList()
    val cleanSolo = if (solo in layerSet) solo else ""
    val visibleCount = if (cleanSolo.isNotEmpty()) 1 else max(0, list.size - hiddenList.size)
    val hiddenCount = max(0, list.size - visibleCount)
    s.setState("layerNames", JSONArray(list).toString())
    s.setState("hiddenLayerList", JSONArray(hiddenList).toString())
    s.setState("hiddenLayersStr", hiddenList.joinToString(","))
    s.setState("soloLayer", cleanSolo)
    s.setState("layerFilter", filter)
    s.setState("visibleLayerCount", visibleCount.toString())
    s.setState("hiddenLayerCount", hiddenCount.toString())
    s.setState("layerRows", buildLayerRowsJson(list, hiddenList, cleanSolo, filter))
    if (list.isEmpty()) {
      s.setState("layersOpen", "false")
    }
  }

  private fun formatBytes(bytes: Long): String =
    when {
      bytes < 1024L -> "$bytes B"
      bytes < 1024L * 1024L -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
      else -> String.format(Locale.US, "%.2f MB", bytes / (1024.0 * 1024.0))
    }

  private fun formatHour(h: Double): String {
    val clamped = ((h % 24.0) + 24.0) % 24.0
    val hh = floor(clamped).toInt()
    val mm = ((clamped - hh) * 60.0).roundToInt()
    val fh = if (mm == 60) (hh + 1) % 24 else hh
    val fm = if (mm == 60) 0 else mm
    return String.format(Locale.US, "%02d:%02d", fh, fm)
  }

  private fun computeSunHours(latDeg: Double, lonDeg: Double, tz: Double, isoDate: String): Pair<Double, Double> {
    val lat = max(-89.0, min(89.0, latDeg))
    val parts = isoDate.split("-")
    val doy =
      if (parts.size == 3) {
        runCatching { java.time.LocalDate.of(parts[0].toInt(), parts[1].toInt(), parts[2].toInt()).dayOfYear }
          .getOrDefault(172)
      } else 172
    val rad = Math.PI / 180.0
    val decl = 23.44 * rad * sin((2.0 * Math.PI / 365.0) * (doy - 81))
    val cosH = max(-1.0, min(1.0, -kotlin.math.tan(lat * rad) * kotlin.math.tan(decl) - 0.0145 / (cos(lat * rad) * cos(decl))))
    val halfDay = (acos(cosH) / rad) / 15.0
    val noon = 12.0 + (tz * 15.0 - lonDeg) / 15.0
    return Pair(max(0.5, min(11.5, noon - halfDay)), max(12.5, min(23.5, noon + halfDay)))
  }

  private fun localIsoDate(): String {
    val c = Calendar.getInstance()
    return String.format(
      Locale.US,
      "%04d-%02d-%02d",
      c.get(Calendar.YEAR),
      c.get(Calendar.MONTH) + 1,
      c.get(Calendar.DAY_OF_MONTH),
    )
  }

  private fun localTzOffsetHours(): Double =
    TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 3600000.0

  private fun applySolarMeta(store: StateStore, solar: JSONObject, preserveUserTime: Boolean) {
    if (!solar.has("latitude")) return
    val lat = solar.optDouble("latitude", Double.NaN)
    if (lat.isNaN()) return
    val lon = solar.optDouble("longitude", 0.0)
    val fallbackTz =
      when {
        solar.has("tzOffsetHours") && !solar.isNull("tzOffsetHours") ->
          solar.optDouble("tzOffsetHours", localTzOffsetHours())
        solar.has("tz") && !solar.isNull("tz") -> solar.optDouble("tz", localTzOffsetHours())
        else -> localTzOffsetHours()
      }.let { if (it.isFinite()) it else localTzOffsetHours() }
    val tz = if (preserveUserTime) readDouble(store, "solarTz", fallbackTz) else fallbackTz
    val north = if (solar.has("northYawDeg")) solar.optDouble("northYawDeg", 0.0) else solar.optDouble("northYaw", 0.0)
    val authoredDate = if (solar.has("date") && !solar.isNull("date")) solar.optString("date", "").trim() else ""
    val fallbackDate = authoredDate.ifEmpty { localIsoDate() }
    val dateStr =
      if (preserveUserTime) readStr(store, "solarDate", fallbackDate).trim().ifEmpty { fallbackDate }
      else fallbackDate
    val rawTod =
      if (solar.has("timeOfDay") && !solar.isNull("timeOfDay"))
        solar.optDouble("timeOfDay", DEFAULT_TIME_OF_DAY)
      else DEFAULT_TIME_OF_DAY
    val fallbackTod = if (rawTod.isFinite()) rawTod else DEFAULT_TIME_OF_DAY
    val tod = if (preserveUserTime) readDouble(store, "timeOfDay", fallbackTod) else fallbackTod
    val (sr, ss) = computeSunHours(lat, lon, tz, dateStr)
    store.setState("hasSolar", "true")
    store.setState("solarLatitude", lat.toString())
    store.setState("solarLongitude", lon.toString())
    store.setState("solarTz", tz.toString())
    store.setState("northYaw", north.toString())
    store.setState("solarDate", dateStr)
    val prevExpr = if (preserveUserTime) readStr(store, "timeOfDayExpr", "").trim() else ""
    store.setState("timeOfDay", tod.toString())
    store.setState("timeOfDayExpr", prevExpr.ifEmpty { tod.toString() })
    store.setState("timeOfDayLabel", formatHour(tod))
    store.setState("sunriseHour", sr.toString())
    store.setState("sunsetHour", ss.toString())
    store.setState("sunriseLabel", formatHour(sr))
    store.setState("sunsetLabel", formatHour(ss))
    val sign = if (tz >= 0) "+" else ""
    store.setState(
      "solarSummaryText",
      String.format(Locale.US, "%.3f, %.3f · UTC%s%.1f · North %.1f deg", lat, lon, sign, tz, north),
    )
  }

  private fun httpRequest(
    method: String,
    urlStr: String,
    headers: Map<String, String> = emptyMap(),
    body: ByteArray? = null,
    readTimeoutMs: Int = HTTP_TIMEOUT_MS,
  ): Pair<Int, String> {
    val conn = URL(urlStr).openConnection() as HttpURLConnection
    conn.requestMethod = method
    conn.connectTimeout = 15_000
    conn.readTimeout = readTimeoutMs
    for ((k, v) in headers) conn.setRequestProperty(k, v)
    if (body != null) {
      conn.doOutput = true
      conn.outputStream.use { it.write(body) }
    }
    return try {
      val code = conn.responseCode
      val stream = if (code in 200..299) conn.inputStream else conn.errorStream
      val text = stream?.bufferedReader(StandardCharsets.UTF_8)?.use { it.readText() } ?: ""
      Pair(code, text)
    } finally {
      conn.disconnect()
    }
  }

  private fun connectBridge(store: StateStore, rawUrl: String, silent: Boolean) {
    val base = normalizeBaseUrl(rawUrl)
    prefs.edit().putString("bridgeUrl", base).apply()
    postState(store) {
      it.setState("bridgeUrl", base)
      it.setState("bridgeMcpCmd", buildBridgeMcpCmd(base))
    }
    if (base.isEmpty()) return
    runCatching {
        val (code, text) = httpRequest("GET", apiUrl(base, "/health"))
        if (code !in 200..299) error("HTTP $code")
        val health = JSONObject(text)
        if (!health.optBoolean("ok")) error("Unexpected health response")
        val capsArr = health.optJSONArray("capabilities")
        val caps = buildSet {
          if (capsArr != null) {
            for (i in 0 until capsArr.length()) {
              val c = capsArr.optString(i, "")
              if (c.isNotEmpty()) add(c)
            }
          }
        }
        bridgeCapabilities = caps
        val photoMeta = health.optJSONObject("photoreal")
        bridgePhotorealLabel =
          photoMeta?.let {
            optNullableString(it, "label", optNullableString(it, "model", optNullableString(it, "provider")))
              .trim()
          } ?: ""
        val cyclesMeta = health.optJSONObject("cycles")
        bridgeCyclesLabel =
          cyclesMeta?.let { optNullableString(it, "label", optNullableString(it, "provider")).trim() } ?: ""
        val liveWatch = health.optBoolean("watch", false) || caps.contains("live-watch")
        val preserveDirect = silent && readStr(store, "backendMode", "bridge") == "direct"
        val runner = optNullableString(health, "runner", "none")
        val agent = optNullableString(health, "agent", "")
        postState(store) { s ->
          s.setState("bridgeConnected", "true")
          s.setState("bridgeRunner", runner)
          s.setState("bridgeAgent", agent)
          s.setState("bridgeLiveWatch", if (liveWatch) "true" else "false")
          if (!preserveDirect) s.setState("backendMode", "bridge")
          s.setState("bridgeError", "")
          if (caps.contains("auto-frame") && readStr(s, "backendModalContext", "") == "auto-frame") {
            s.setState("backendModalNotice", "")
            s.setState("backendModalContext", "")
            s.setState("frameAutoError", "")
          }
          val hasRunner = caps.contains("coding-agent") || agent.isNotEmpty()
          val modalCtx = readStr(s, "backendModalContext", "")
          if (hasRunner && (modalCtx == "create-media" || modalCtx == "create-prompt")) {
            s.setState("backendModalNotice", "")
            s.setState("backendModalContext", "")
            s.setState("backendModalOpen", "false")
          }
          updateBackendStatus(s)
        }
        if (!preserveDirect) prefs.edit().putString("backendMode", "bridge").apply()
        startProjectEvents(store, base)
        syncBridgeContext(store, readJsonArray(store, "selections"))
        if (!readBool(store, "createModalOpen", false)) {
          val (pCode, pText) = httpRequest("GET", apiUrl(base, "/project"))
          if (pCode in 200..299) {
            applyProject(store, JSONObject(pText), base, preserveView = false)
          }
        }
        if (!silent) {
          val label = agent.ifEmpty { if (liveWatch) "Studio Live Watch" else "Studio bridge" }
          showToast(store, "Connected to $label")
        }
      }
      .onFailure { err ->
        stopProjectEvents()
        bridgeCapabilities = emptySet()
        bridgePhotorealLabel = ""
        bridgeCyclesLabel = ""
        postState(store) { s ->
          s.setState("bridgeConnected", "false")
          s.setState("bridgeRunner", "none")
          s.setState("bridgeAgent", "")
          s.setState("bridgeLiveWatch", "false")
          if (!silent) s.setState("bridgeError", "Could not reach bridge: ${err.message ?: err}")
          updateBackendStatus(s)
        }
      }
  }

  private fun applyProject(store: StateStore, project: JSONObject, base: String, preserveView: Boolean) {
    lastViewerMood = project.optJSONObject("viewer")?.optString("mood", "")?.trim() ?: ""
    val files = JSONArray()
    val refFiles = JSONArray()
    val sourceFiles = JSONArray()
    val rawFiles = project.optJSONArray("files") ?: JSONArray()
    for (i in 0 until rawFiles.length()) {
      val f = rawFiles.optJSONObject(i) ?: continue
      val bytes = f.optLong("bytes", 0L)
      val kind = f.optString("kind", "other")
      val item =
        JSONObject()
          .put("path", f.optString("path"))
          .put("name", f.optString("name"))
          .put("kind", kind)
          .put("bytes", bytes)
          .put("sizeLabel", formatBytes(bytes))
          .put("url", apiUrl(base, f.optString("url")))
      files.put(item)
      if (kind == "reference") refFiles.put(item)
      if (kind == "source") sourceFiles.put(item)
    }
    val exports = JSONArray()
    val extraExports = JSONArray()
    var primaryGlbUrl = ""
    var primaryGlbSize = formatBytes(project.optLong("modelBytes", 0L))
    val rawExports = project.optJSONArray("exports") ?: JSONArray()
    for (i in 0 until rawExports.length()) {
      val ex = rawExports.optJSONObject(i) ?: continue
      val id = ex.optString("id")
      val sizeLabel = formatBytes(ex.optLong("bytes", 0L))
      val resolvedUrl = apiUrl(base, ex.optString("url"))
      val item =
        JSONObject()
          .put("id", id)
          .put("label", ex.optString("label"))
          .put("filename", ex.optString("filename"))
          .put("sizeLabel", sizeLabel)
          .put("url", resolvedUrl)
      exports.put(item)
      if (id == "primary") {
        primaryGlbUrl = resolvedUrl
        primaryGlbSize = sizeLabel
      } else {
        extraExports.put(item)
      }
    }
    val versions = JSONArray()
    val rawVersions = project.optJSONArray("versions") ?: JSONArray()
    for (i in 0 until rawVersions.length()) {
      val v = rawVersions.optJSONObject(i) ?: continue
      val active = v.optBoolean("active")
      val glb = v.optString("glbUrl", "")
      val parentVal: Any =
        if (v.has("parentId")) {
          if (v.isNull("parentId")) JSONObject.NULL
          else v.optString("parentId", "").trim().ifEmpty { JSONObject.NULL }
        } else if (i > 0) {
          rawVersions.optJSONObject(i - 1)?.optString("id", "")?.ifEmpty { null } ?: JSONObject.NULL
        } else {
          JSONObject.NULL
        }
      versions.put(
        JSONObject()
          .put("id", v.optString("id"))
          .put("label", v.optString("label", v.optString("id")))
          .put("parentId", parentVal)
          .put("summary", v.optString("summary", ""))
          .put("glbUrl", if (glb.isNotEmpty()) apiUrl(base, glb) else "")
          .put("active", active)
      )
    }
    val canUndoByVersion = resolveUndoTargetId(versions).isNotEmpty()
    val rawGlb = project.optString("glbUrl", "")
    val resolvedGlb = if (rawGlb.isNotEmpty()) apiUrl(base, rawGlb) else ""
    val cam = project.optJSONObject("camera")
    postState(store) { s ->
      val prevUrl = readStr(s, "modelUrl", "")
      localOverrideSession.set(false)
      loadedDemoId = ""
      loadedDemoSource = ""
      activeModelConfigUrl = ""
      if (!preserveView) resetViewState(s)
      val viewerCfg = project.optJSONObject("viewer")
      if (!preserveView) {
        val explicitSidecar = JSONObject()
        val rawProjTitle = (project.opt("title") as? String)?.trim().orEmpty()
        if (rawProjTitle.isNotEmpty()) explicitSidecar.put("title", rawProjTitle)
        val rawProjSubtitle = (project.opt("subtitle") as? String)?.trim().orEmpty()
        if (rawProjSubtitle.isNotEmpty()) explicitSidecar.put("subtitle", rawProjSubtitle)
        if (cam != null && cam.length() > 0) explicitSidecar.put("camera", cam)
        if (viewerCfg != null && viewerCfg.length() > 0) explicitSidecar.put("viewer", viewerCfg)
        activeExplicitSidecar = if (explicitSidecar.length() > 0) explicitSidecar else null
        activeSceneThreeLiveApplied = false
        val vSolar = viewerCfg?.optJSONObject("solar")
        lastViewerSolar =
          if (vSolar != null && (vSolar.opt("latitude") as? Number)?.toDouble()?.isFinite() == true) {
            vSolar
          } else null
        s.setState("viewMood", lastViewerMood)
        s.setState("timeOfDayExpr", "")
        applyViewerExposure(s, viewerCfg)
      }
      if (!preserveView || viewerCfg != null) {
        applyViewerAmbientOcclusion(s, viewerCfg)
      }
      val projectTitle = project.optString("title", "Three-Live Studio")
      s.setState("title", projectTitle)
      s.setState("subtitle", project.optString("subtitle", ""))
      s.setState("reopenBridgeTitle", projectTitle)
      s.setState("activeDemoId", "")
      s.setState("entryFile", project.optString("entryFile", ""))
      s.setState("modelFile", project.optString("modelFile", ""))
      s.setState("modelBytesLabel", formatBytes(project.optLong("modelBytes", 0L)))
      s.setState("compileMsLabel", "")
      scriptCompileStartedAt.set(0L)
      project.optInt("meshCount", 0).takeIf { it > 0 }?.let { s.setState("meshCount", it.toString()) }
      project.optInt("triCount", 0).takeIf { it > 0 }?.let { s.setState("triCount", it.toString()) }
      s.setState("files", files.toString())
      s.setState("refFiles", refFiles.toString())
      s.setState("sourceFiles", sourceFiles.toString())
      s.setState("exportsList", exports.toString())
      s.setState("extraExportsList", extraExports.toString())
      s.setState("primaryGlbExportUrl", primaryGlbUrl)
      s.setState("primaryGlbSizeLabel", primaryGlbSize)
      s.setState("canShareLink", canShareBridgeEntry(project.optString("entryFile", ""), sourceFiles).toString())
      val activeVersionId = project.optString("activeVersionId", "")
      val (historyItems, activeVersionLabel) = buildHistoryState(versions, activeVersionId)
      s.setState("versions", versions.toString())
      s.setState("historyItems", historyItems.toString())
      s.setState("activeVersionId", activeVersionId)
      s.setState("activeVersionLabel", activeVersionLabel)
      s.setState("historyOpen", "false")
      s.setState("canUndo", (canUndoByVersion || localPatchUndoDepth.get() > 0).toString())
      val checks = project.optJSONObject("checks")
      if (checks != null) {
        s.setState("hasChecks", "true")
        s.setState("checksOk", checks.optBoolean("ok").toString())
        s.setState("checksSummary", checks.optString("summary", ""))
        s.setState("checksItems", (checks.optJSONArray("items") ?: JSONArray()).toString())
      } else if (!preserveView) {
        s.setState("hasChecks", "false")
        s.setState("checksSummary", "")
        s.setState("checksItems", "[]")
      }
      val solar = project.optJSONObject("solar")
      if (project.optBoolean("hasSolar") && solar != null) {
        applySolarMeta(s, solar, preserveView)
      } else if (!preserveView && resolvedGlb.isEmpty()) {
        s.setState("hasSolar", "false")
      }
      val bms = project.optJSONArray("bookmarkNames")
      val savedArr = project.optJSONArray("savedBookmarks")
      val projSaved = savedArr?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it) } }
      val projNames = bms?.let { a -> (0 until a.length()).mapNotNull { a.optString(it).takeIf { n -> n.isNotEmpty() } } }
      if (!projNames.isNullOrEmpty() || !projSaved.isNullOrEmpty()) {
        syncBookmarkState(
          s,
          projNames ?: emptyList(),
          projSaved ?: synchronized(savedBookmarksLock) { savedBookmarks },
        )
      } else if (!preserveView) {
        syncBookmarkState(s, emptyList(), emptyList())
      }
      val layersArr = project.optJSONArray("layerNames")
      if (layersArr != null && layersArr.length() > 0) {
        val list = (0 until layersArr.length()).map { layersArr.optString(it) }.filter { it.isNotEmpty() }
        val hidden = if (preserveView) parseStringArray(readStr(s, "hiddenLayerList", "[]")) else emptyList()
        val solo = if (preserveView) readStr(s, "soloLayer", "") else ""
        val filter = if (preserveView) readStr(s, "layerFilter", "") else ""
        s.setState("explicitLayersFromBridge", "true")
        applyLayerState(s, list, hidden, solo, filter)
      } else if (!preserveView) {
        s.setState("explicitLayersFromBridge", "false")
        applyLayerState(s, emptyList(), emptyList(), "", "")
      }
      if (!preserveView) {
        val orbit = cam?.optString("orbit", "") ?: ""
        val target = cam?.optString("target", "") ?: ""
        val fov = cam?.optString("fieldOfView", "") ?: ""
        val (minFov, maxFov) = resolveDefaultFovBounds(cam, viewerCfg)
        s.setState("defaultCameraOrbit", orbit)
        s.setState("defaultCameraTarget", target)
        sceneDefaultTarget = target
        lastCameraTarget = target
        lastWalkPitchDeg = Double.NaN
        s.setState("defaultMinFieldOfView", minFov)
        s.setState("defaultMaxFieldOfView", maxFov)
        s.setState("defaultFieldOfView", fov)
        s.setState("minFieldOfView", minFov)
        s.setState("maxFieldOfView", maxFov)
        s.setState("fieldOfView", fov)
        s.setState("minCameraOrbit", cam?.optString("minOrbit", "") ?: "")
        s.setState("maxCameraOrbit", cam?.optString("maxOrbit", "") ?: "")
        if (orbit.isNotEmpty()) s.setState("pinnedCameraOrbit", orbit)
        if (target.isNotEmpty()) s.setState("pinnedCameraTarget", target)
      }
      if (resolvedGlb.isNotEmpty()) {
        if (prevUrl != resolvedGlb) {
          localPatchUndoDepth.set(0)
          val pending = project.optJSONArray("pendingPatches")
          synchronized(queuedReplayPatches) {
            queuedReplayPatches.clear()
            if (pending != null) {
              for (i in 0 until pending.length()) {
                pending.optJSONObject(i)?.let { queuedReplayPatches.add(it) }
              }
            }
          }
          s.setState("isLoadingModel", "true")
          s.setState("loadingLabel", (if (preserveView) "Updating " else "Loading ") + project.optString("title", "model") + "...")
        }
        val currentPending = project.optJSONArray("pendingPatches")
        synchronized(activeBridgePendingPatches) {
          activeBridgePendingPatches.clear()
          if (currentPending != null) {
            for (i in 0 until currentPending.length()) {
              currentPending.optJSONObject(i)?.let { activeBridgePendingPatches.add(it.toString()) }
            }
          }
        }
        s.setState("inlineCode", "")
        s.setState("modelUrl", resolvedGlb)
        s.setState("hasModel", "true")
      } else if (readStr(s, "inlineCode", "").isEmpty()) {
        s.setState("isLoadingModel", "false")
        s.setState("hasModel", "false")
      }
      updateBackendStatus(s)
    }
  }

  private fun applyPatchProjectMetadata(store: StateStore, project: JSONObject, base: String) {
    val files = JSONArray()
    val refFiles = JSONArray()
    val sourceFiles = JSONArray()
    val rawFiles = project.optJSONArray("files") ?: JSONArray()
    for (i in 0 until rawFiles.length()) {
      val f = rawFiles.optJSONObject(i) ?: continue
      val bytes = f.optLong("bytes", 0L)
      val kind = f.optString("kind", "other")
      val item =
        JSONObject()
          .put("path", f.optString("path"))
          .put("name", f.optString("name"))
          .put("kind", kind)
          .put("bytes", bytes)
          .put("sizeLabel", formatBytes(bytes))
          .put("url", apiUrl(base, f.optString("url")))
      files.put(item)
      if (kind == "reference") refFiles.put(item)
      if (kind == "source") sourceFiles.put(item)
    }
    val exports = JSONArray()
    val extraExports = JSONArray()
    var primaryGlbUrl = ""
    var primaryGlbSize = formatBytes(project.optLong("modelBytes", 0L))
    val rawExports = project.optJSONArray("exports") ?: JSONArray()
    for (i in 0 until rawExports.length()) {
      val ex = rawExports.optJSONObject(i) ?: continue
      val id = ex.optString("id")
      val sizeLabel = formatBytes(ex.optLong("bytes", 0L))
      val resolvedUrl = apiUrl(base, ex.optString("url"))
      val item =
        JSONObject()
          .put("id", id)
          .put("label", ex.optString("label"))
          .put("filename", ex.optString("filename"))
          .put("sizeLabel", sizeLabel)
          .put("url", resolvedUrl)
      exports.put(item)
      if (id == "primary") {
        primaryGlbUrl = resolvedUrl
        primaryGlbSize = sizeLabel
      } else {
        extraExports.put(item)
      }
    }
    val versions = JSONArray()
    val rawVersions = project.optJSONArray("versions") ?: JSONArray()
    for (i in 0 until rawVersions.length()) {
      val v = rawVersions.optJSONObject(i) ?: continue
      val active = v.optBoolean("active")
      val glb = v.optString("glbUrl", "")
      val parentVal: Any =
        if (v.has("parentId")) {
          if (v.isNull("parentId")) JSONObject.NULL
          else v.optString("parentId", "").trim().ifEmpty { JSONObject.NULL }
        } else if (i > 0) {
          rawVersions.optJSONObject(i - 1)?.optString("id", "")?.ifEmpty { null } ?: JSONObject.NULL
        } else {
          JSONObject.NULL
        }
      versions.put(
        JSONObject()
          .put("id", v.optString("id"))
          .put("label", v.optString("label", v.optString("id")))
          .put("parentId", parentVal)
          .put("summary", v.optString("summary", ""))
          .put("glbUrl", if (glb.isNotEmpty()) apiUrl(base, glb) else "")
          .put("active", active)
      )
    }
    val currentPending = project.optJSONArray("pendingPatches")
    synchronized(activeBridgePendingPatches) {
      activeBridgePendingPatches.clear()
      if (currentPending != null) {
        for (i in 0 until currentPending.length()) {
          currentPending.optJSONObject(i)?.let { activeBridgePendingPatches.add(it.toString()) }
        }
      }
    }
    val canUndoByVersion = resolveUndoTargetId(versions).isNotEmpty()
    val entryFileStr = project.optString("entryFile", "")
    val canShareBridge = canShareBridgeEntry(entryFileStr, sourceFiles)
    postState(store) { s ->
      val nextTitle = project.optString("title", "")
      if (nextTitle.isNotEmpty()) s.setState("reopenBridgeTitle", nextTitle)
      s.setState("entryFile", entryFileStr)
      s.setState("modelFile", project.optString("modelFile", ""))
      s.setState("modelBytesLabel", formatBytes(project.optLong("modelBytes", 0L)))
      project.optInt("meshCount", 0).takeIf { it > 0 }?.let { s.setState("meshCount", it.toString()) }
      project.optInt("triCount", 0).takeIf { it > 0 }?.let { s.setState("triCount", it.toString()) }
      s.setState("files", files.toString())
      s.setState("refFiles", refFiles.toString())
      s.setState("sourceFiles", sourceFiles.toString())
      s.setState("exportsList", exports.toString())
      s.setState("extraExportsList", extraExports.toString())
      s.setState("primaryGlbExportUrl", primaryGlbUrl)
      s.setState("primaryGlbSizeLabel", primaryGlbSize)
      s.setState("canShareLink", canShareBridge.toString())
      val activeVersionId = project.optString("activeVersionId", "")
      val (historyItems, activeVersionLabel) = buildHistoryState(versions, activeVersionId)
      s.setState("versions", versions.toString())
      s.setState("historyItems", historyItems.toString())
      s.setState("activeVersionId", activeVersionId)
      s.setState("activeVersionLabel", activeVersionLabel)
      s.setState("historyOpen", "false")
      s.setState("canUndo", (canUndoByVersion || localPatchUndoDepth.get() > 0).toString())
    }
  }

  private fun canShareBridgeEntry(entryFile: String, sourceFiles: JSONArray): Boolean {
    val trimmed = entryFile.trim().lowercase(Locale.US)
    if (trimmed.isEmpty() || (!trimmed.endsWith(".js") && !trimmed.endsWith(".mjs"))) return false
    var nonPatchCount = 0
    for (i in 0 until sourceFiles.length()) {
      val pathStr = sourceFiles.optJSONObject(i)?.optString("path", "")?.replace("\\", "/") ?: ""
      if (pathStr != "src/patches.js") nonPatchCount++
    }
    return nonPatchCount <= 1
  }

  private fun isAllowedSampleFile(file: File): Boolean {
    val allowedDir = File(appContext.cacheDir, "samples/pacific-adu").canonicalPath + File.separator
    return file.canonicalPath.startsWith(allowedDir)
  }

  private fun queryUriSizeBytes(uriStr: String): Long {
    val uri = Uri.parse(uriStr)
    val scheme = uri.scheme?.lowercase(Locale.US) ?: ""
    if (scheme == "file") {
      val path = uri.path ?: return 0L
      val f = File(path)
      return if (runCatching { isAllowedSampleFile(f) }.getOrDefault(false)) f.length() else 0L
    }
    if (scheme != "content") return 0L
    runCatching {
      appContext.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
        val idx = c.getColumnIndex(OpenableColumns.SIZE)
        if (idx >= 0 && c.moveToFirst() && !c.isNull(idx)) {
          val sz = c.getLong(idx)
          if (sz >= 0L) return sz
        }
      }
    }
    return runCatching {
      appContext.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd -> max(0L, afd.length) } ?: 0L
    }.getOrDefault(0L)
  }

  private fun readUriBytes(uriStr: String, maxBytes: Long = Long.MAX_VALUE): ByteArray {
    val uri = Uri.parse(uriStr)
    val scheme = uri.scheme?.lowercase(Locale.US) ?: ""
    val stream =
      when (scheme) {
        "file" -> {
          val path = uri.path ?: error("Empty file path")
          val f = File(path)
          if (!isAllowedSampleFile(f)) error("Unsupported file URI")
          val len = f.length()
          if (len > maxBytes) error("File exceeds the maximum allowed size (${formatBytes(maxBytes)}).")
          f.inputStream()
        }
        "content" -> appContext.contentResolver.openInputStream(uri) ?: error("Unable to open $uriStr")
        else -> error("Unsupported URI scheme")
      }
    return stream.use { input ->
      val out = ByteArrayOutputStream()
      val buf = ByteArray(64 * 1024)
      var total = 0L
      while (true) {
        val n = input.read(buf)
        if (n < 0) break
        total += n.toLong()
        if (total > maxBytes) error("File exceeds the maximum allowed size (${formatBytes(maxBytes)}).")
        out.write(buf, 0, n)
      }
      out.toByteArray()
    }
  }

  private fun handlePickedFiles(
    store: StateStore,
    files: List<PickedFile>,
    entryName: String = "",
    forceBridge: Boolean = false,
    forceLocal: Boolean = false,
    forceKind: String? = null,
    skipRebuild: Boolean = false,
    skipApplyProject: Boolean = false,
  ): Boolean {
    if (files.isEmpty()) return false
    val connected =
      if (forceLocal) false
      else if (forceBridge) readBool(store, "bridgeConnected", false)
      else isBridgeProjectActive(store)
    val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    fun isJs(n: String) = n.lowercase(Locale.US).let { it.endsWith(".js") || it.endsWith(".mjs") }
    fun isModel(n: String) = n.lowercase(Locale.US).let { it.endsWith(".glb") || it.endsWith(".gltf") }
    fun isMedia(n: String) = n.lowercase(Locale.US).let {
      it.endsWith(".png") || it.endsWith(".jpg") || it.endsWith(".jpeg") || it.endsWith(".webp") || it.endsWith(".gif") || it.endsWith(".pdf")
    }
    if (connected) {
      val models = files.filter { isModel(it.name) }
      val scripts = files.filter { isJs(it.name) }
      val hasModelInBatch = models.isNotEmpty()
      val primaryJs =
        if (entryName.isNotEmpty()) scripts.firstOrNull { it.name == entryName } ?: pickPrimaryJsName(store, scripts)
        else pickPrimaryJsName(store, scripts)
      val primaryModel = models.lastOrNull()
      val primary = primaryModel ?: primaryJs
      val ordered = if (primary != null) files.filter { it !== primary } + primary else files
      var lastProject: JSONObject? = null
      for ((idx, f) in ordered.withIndex()) {
        val name = f.name.ifEmpty { "upload.bin" }
        val kind =
          forceKind
            ?: when {
              isModel(name) -> "model"
              isJs(name) -> "source"
              hasModelInBatch -> "asset"
              else -> "reference"
            }
        val isPrimary = f === primary
        val isLast = idx == ordered.lastIndex
        showToast(store, "Uploading $name...")
        val bytes = runCatching { readUriBytes(f.uri) }.getOrElse {
          val msg = "Read failed: ${it.message}"
          showToast(store, msg)
          postState(store) { s -> if (readBool(s, "createModalOpen", false)) s.setState("createError", msg) }
          return false
        }
        val shouldRebuild = !skipRebuild && isLast && isJs(name) && isPrimary
        val headers =
          mutableMapOf(
            "Content-Type" to "application/octet-stream",
            "X-File-Name" to name,
            "X-File-Kind" to kind,
            "X-File-Activate" to if (isPrimary || (primary == null && (isModel(name) || isJs(name)))) "1" else "0",
          )
        if (isLast && ordered.size > 1) {
          headers["X-File-Summary"] = ("Uploaded " + ordered.joinToString(", ") { it.name }).take(72)
        }
        val url = apiUrl(base, "/project/files" + if (shouldRebuild) "?rebuild=1" else "")
        val (code, text) = httpRequest("POST", url, headers, bytes)
        if (code !in 200..299) {
          val errMsg = runCatching { JSONObject(text).optString("error") }.getOrNull()?.takeIf { it.isNotBlank() } ?: "HTTP $code"
          showToast(store, "Upload failed: $errMsg")
          postState(store) { s -> if (readBool(s, "createModalOpen", false)) s.setState("createError", errMsg) }
          return false
        }
        lastProject = runCatching { JSONObject(text).optJSONObject("project") }.getOrNull() ?: lastProject
      }
      if (lastProject != null && !skipApplyProject) {
        applyProject(store, lastProject, base, preserveView = false)
        showToast(store, "Uploaded ${files.joinToString(", ") { it.name }}")
      }
      return true
    }

    val models = files.filter { isModel(it.name) }
    val scripts = files.filter { isJs(it.name) }
    if (models.isNotEmpty()) {
      val primaryModel = models.last()
      if (primaryModel.name.lowercase(Locale.US).endsWith(".gltf")) {
        val msg = "Offline .gltf files aren't supported on Android yet — export as .glb or connect a local Bridge."
        showToast(store, msg)
        postState(store) { s -> if (readBool(s, "createModalOpen", false)) s.setState("createError", msg) }
        return false
      }
      val staged = runCatching {
        val stageDir = File(appContext.cacheDir, "studio_models/${System.currentTimeMillis()}").apply { mkdirs() }
        var primaryOut: File? = null
        var primaryName = "model.glb"
        var totalBytes = 0L
        for (f in files) {
          val name = f.name.ifEmpty { "asset.bin" }.substringAfterLast('/').substringAfterLast('\\')
          val bytes = readUriBytes(f.uri)
          val rawSafe = name.replace(Regex("[^A-Za-z0-9._ -]"), "_").trim()
          val safeName = if (rawSafe.isEmpty() || rawSafe == "." || rawSafe == "..") "asset.bin" else rawSafe
          val out = File(stageDir, safeName)
          out.writeBytes(bytes)
          totalBytes += bytes.size.toLong()
          if (f === primaryModel) {
            primaryOut = out
            primaryName = name
          }
        }
        Triple(primaryOut ?: error("Missing model file"), primaryName, totalBytes)
      }.getOrElse {
        val msg = "Could not open model: ${it.message}"
        showToast(store, msg)
        postState(store) { s -> if (readBool(s, "createModalOpen", false)) s.setState("createError", msg) }
        return false
      }
      val (outFile, primaryName, totalBytes) = staged
      localOverrideSession.set(true)
      openLocalModelFile(store, Uri.fromFile(outFile).toString(), primaryName, formatBytes(totalBytes), silentLoading = false)
      showToast(
        store,
        if (files.size > 1) "Opened $primaryName with ${files.size - 1} linked asset(s)" else "Opened $primaryName locally",
      )
      return true
    }

    if (scripts.isNotEmpty()) {
      localOverrideSession.set(true)
      val primary =
        (if (entryName.isNotEmpty()) scripts.firstOrNull { it.name == entryName } else null)
          ?: pickPrimaryJsName(store, scripts)
          ?: scripts.first()
      val name = primary.name.ifEmpty { "scene.js" }
      val bytes = runCatching { readUriBytes(primary.uri) }.getOrElse {
        showToast(store, "Could not read $name: ${it.message}")
        return false
      }
      val text = String(bytes, StandardCharsets.UTF_8)
      openLocalScriptFile(store, name, text, "Initial script", silentLoading = false)
      showToast(
        store,
        if (scripts.size > 1) "Loaded $name (multi-file .js imports require a local bridge)" else "Loaded $name locally",
      )
      return true
    }

    val media = files.filter { isMedia(it.name) }
    if (media.isNotEmpty()) {
      queueCreateMediaFiles(store, media)
      postState(store) { s ->
        s.setState("createModalIntent", if (readBool(s, "hasModel", false)) "replace" else "create")
        s.setState("createTab", "media")
        s.setState("createError", "")
        s.setState("createModalOpen", "true")
      }
      return true
    }
    showToast(store, "Unsupported file: ${files.first().name}")
    return false
  }

  private fun syncLocalVersionsUi(store: StateStore, activeId: String) {
    val arr = JSONArray()
    synchronized(localVersions) {
      localVersions.forEach { v ->
        arr.put(
          JSONObject()
            .put("id", v.id)
            .put("label", v.label)
            .put("parentId", v.parentId ?: JSONObject.NULL)
            .put("summary", v.summary)
            .put("glbUrl", "")
            .put("active", v.id == activeId)
        )
      }
    }
    val (historyItems, activeVersionLabel) = buildHistoryState(arr, activeId)
    val canUndo = resolveUndoTargetId(arr).isNotEmpty() || localPatchUndoDepth.get() > 0
    postState(store) { s ->
      s.setState("versions", arr.toString())
      s.setState("historyItems", historyItems.toString())
      s.setState("activeVersionId", activeId)
      s.setState("activeVersionLabel", activeVersionLabel)
      s.setState("historyOpen", "false")
      s.setState("canUndo", canUndo.toString())
    }
  }

  private fun resetLocalVersions(store: StateStore, kind: String, code: String?, summary: String) {
    val id: String
    synchronized(localVersions) {
      localNextVersion.set(1)
      localPatchUndoDepth.set(0)
      localVersions.clear()
      activeLocalBaseCode = code
      activeLocalPatchJsons.clear()
      id = "v${localNextVersion.getAndIncrement()}"
      localVersions.add(
        LocalVersion(
          id = id,
          label = id,
          parentId = null,
          summary = summary,
          kind = kind,
          code = code,
          baseCode = code,
          patchJsons = emptyList(),
        )
      )
    }
    syncLocalVersionsUi(store, id)
  }

  private fun pushLocalVersion(
    store: StateStore,
    kind: String,
    code: String?,
    summary: String,
    patchJson: String? = null,
  ) {
    val id: String
    synchronized(localVersions) {
      if (localVersions.isEmpty()) {
        localNextVersion.set(1)
        val rootId = "v${localNextVersion.getAndIncrement()}"
        val rootBase = if (kind == "code") code else null
        localVersions.add(
          LocalVersion(
            id = rootId,
            label = rootId,
            parentId = null,
            summary = if (kind == "code") summary.take(72) else "Initial model",
            kind = kind,
            code = rootBase,
            baseCode = rootBase,
            patchJsons = emptyList(),
          )
        )
        if (kind == "patch" && patchJson != null) {
          id = "v${localNextVersion.getAndIncrement()}"
          localVersions.add(
            LocalVersion(
              id = id,
              label = id,
              parentId = rootId,
              summary = summary.take(72),
              kind = "patch",
              code = null,
              baseCode = rootBase,
              patchJsons = listOf(patchJson),
            )
          )
          activeLocalBaseCode = rootBase
          activeLocalPatchJsons.clear()
          activeLocalPatchJsons.add(patchJson)
        } else {
          id = rootId
          activeLocalBaseCode = rootBase
          activeLocalPatchJsons.clear()
        }
      } else {
        val curId = readStr(store, "activeVersionId", "")
        val parent = localVersions.firstOrNull { it.id == curId } ?: localVersions.lastOrNull()
        id = "v${localNextVersion.getAndIncrement()}"
        val baseCode = if (kind == "code") code else parent?.baseCode
        val patches =
          if (kind == "code") emptyList()
          else buildList {
            parent?.patchJsons?.let { addAll(it) }
            if (patchJson != null) add(patchJson)
          }
        localVersions.add(
          LocalVersion(
            id = id,
            label = id,
            parentId = parent?.id,
            summary = summary.take(72),
            kind = kind,
            code = if (kind == "code") baseCode else null,
            baseCode = baseCode,
            patchJsons = patches,
          )
        )
        activeLocalBaseCode = baseCode
        activeLocalPatchJsons.clear()
        activeLocalPatchJsons.addAll(patches)
      }
    }
    syncLocalVersionsUi(store, id)
  }

  private fun setEditStep(store: StateStore, message: String, status: String) {
    postState(store) { s ->
      val steps = readJsonArray(s, "editSteps")
      for (i in 0 until steps.length()) {
        val obj = steps.optJSONObject(i) ?: continue
        if (obj.optString("status") == "running") obj.put("status", "done")
      }
      steps.put(JSONObject().put("id", "${steps.length() + 1}-${System.currentTimeMillis()}").put("message", message).put("status", status))
      s.setState("editSteps", steps.toString())
    }
  }

  private fun dispatchSceneEdit(store: StateStore, payload: JSONObject): Map<String, String> {
    val rev = readInt(store, "editRevision", 0) + 1
    val waiter = PendingEdit(rev)
    pendingEdit.set(waiter)
    postState(store) { s ->
      s.setState("editPayload", payload.toString())
      s.setState("editRevision", rev.toString())
    }
    if (!waiter.latch.await(30, TimeUnit.SECONDS)) {
      pendingEdit.compareAndSet(waiter, null)
      error("Timed out waiting for viewer edit receipt")
    }
    return waiter.receipt
  }

  private fun classifyEditTier(prompt: String, selections: JSONArray, mode: String, hasSource: Boolean): String {
    val norm = mode.lowercase(Locale.US)
    if (norm == "fast" || norm == "patch") return "tier1"
    if (norm == "full") return "tier2"
    if (!hasSource) return "tier1"
    val hasSel = selections.length() > 0
    if (tier2Cues.containsMatchIn(prompt)) return "tier2"
    if (hasSel && tier1RemoveCues.containsMatchIn(prompt)) return "tier1"
    if (hasSel && tier1ReplaceCues.containsMatchIn(prompt)) return "tier1"
    if (tier1AddCues.containsMatchIn(prompt) && prompt.length <= 200) return "tier1"
    return "tier2"
  }

  private fun callDirectLlm(store: StateStore, systemPrompt: String, userPrompt: String): String {
    val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
    val endpoint = readStr(store, "directEndpoint", "").trim().ifEmpty { def.endpoint }
    val model = readStr(store, "directModel", "").trim().ifEmpty { def.model }
    val key = readStr(store, "directApiKey", "").trim()
    if (!isAllowedDirectEndpoint(endpoint)) error("Endpoint must be https:// or http://localhost")
    if (provider == "anthropic") {
      val headers = mutableMapOf("Content-Type" to "application/json", "anthropic-version" to "2023-06-01")
      if (key.isNotEmpty()) headers["x-api-key"] = key
      val body = JSONObject()
        .put("model", model.ifEmpty { "claude-sonnet-4-20250514" })
        .put("max_tokens", 8192)
        .put("system", systemPrompt)
        .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", userPrompt)))
      val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
      if (code !in 200..299) error("Anthropic HTTP $code: ${text.take(240)}")
      val arr = JSONObject(text).optJSONArray("content") ?: JSONArray()
      return buildString {
        for (i in 0 until arr.length()) {
          val b = arr.optJSONObject(i) ?: continue
          if (b.optString("type") == "text") append(b.optString("text"))
        }
      }
    }
    val headers = mutableMapOf("Content-Type" to "application/json")
    if (key.isNotEmpty()) headers["Authorization"] = "Bearer $key"
    val body = JSONObject()
      .put("temperature", 0.2)
      .put("stream", false)
      .put(
        "messages",
        JSONArray()
          .put(JSONObject().put("role", "system").put("content", systemPrompt))
          .put(JSONObject().put("role", "user").put("content", userPrompt)),
      )
    if (model.isNotEmpty()) body.put("model", model)
    val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
    if (code !in 200..299) error("LLM HTTP $code: ${text.take(240)}")
    val choices = JSONObject(text).optJSONArray("choices")
    return choices?.optJSONObject(0)?.optJSONObject("message")?.optString("content", "") ?: ""
  }

  private fun parsePatchJson(raw: String): JSONObject {
    var s = raw.trim()
    Regex("```(?:json)?\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE).find(s)?.let { s = it.groupValues[1].trim() }
    val first = s.indexOf('{')
    val last = s.lastIndexOf('}')
    if (first >= 0 && last > first) s = s.substring(first, last + 1)
    val obj = JSONObject(s)
    val op = obj.optString("op").trim().lowercase(Locale.US)
    if (op != "remove" && op != "append" && op != "replace") error("Unsupported patch op: $op")
    obj.put("op", op)
    return obj
  }

  private fun extractJsBlock(raw: String): String {
    val s = raw.trim()
    val match = Regex("```(?:js|javascript|mjs)?\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE).find(s)
    if (match != null) return match.groupValues[1].trim()
    val open = Regex("^```(?:js|javascript|mjs)?\\s*\\r?\\n([\\s\\S]*)$", RegexOption.IGNORE_CASE).find(s)
    return open?.groupValues?.get(1)?.trim() ?: s
  }

  private fun resolveAnthropicMaxTokens(model: String): Int {
    val m = model.lowercase(Locale.US)
    if (Regex("^claude-3-(?:opus|sonnet|haiku)(?:[-@]|$)").containsMatchIn(m)) return 4096
    if (Regex("^claude-3[.-]5").containsMatchIn(m)) return 8192
    return 12000
  }

  private fun cancelActiveDirectMediaBuild(store: StateStore, resetEditing: Boolean = true) {
    directMediaJobGen.incrementAndGet()
    val hadJob = pendingDirectMediaJob.getAndSet(null) != null
    val hadCompile = clearPendingCompile(onlyKind = "direct-media", reason = "Cancelled") != null
    if (resetEditing && (hadJob || hadCompile || readBool(store, "isEditing", false))) {
      postState(store) { s ->
        if (pendingDirectImageBytes == null && pendingDirectMediaJob.get() == null) {
          s.setState("directPendingImage", "")
        }
        s.setState("isEditing", "false")
        s.setState("isLoadingModel", "false")
      }
    }
  }

  private fun appendEditLog(store: StateStore, msg: String) {
    if (msg.isBlank()) return
    postState(store) { s ->
      val arr = readJsonArray(s, "editLogs")
      arr.put(msg)
      while (arr.length() > 16) arr.remove(0)
      s.setState("editLogs", arr.toString())
    }
  }

  private fun stripYamlFrontmatter(raw: String): String =
    raw.replaceFirst(Regex("^---\\r?\\n[\\s\\S]*?\\r?\\n---\\r?\\n*"), "").trim()

  private fun loadArchSkillGuidance(): String {
    cachedArchSkillText?.let { return it }
    val loaded =
      runCatching {
          val text =
            appContext.assets.open("skills/three-live-architecture.md").bufferedReader(StandardCharsets.UTF_8).use {
              it.readText()
            }
          val stripped = stripYamlFrontmatter(text)
          if (stripped.length > 16000) stripped.substring(0, 16000) else stripped
        }
        .getOrNull() ?: ""
    if (loaded.isNotEmpty()) cachedArchSkillText = loaded
    return loaded
  }

  private fun guessMediaMime(name: String): String {
    val low = name.lowercase(Locale.US)
    return when {
      low.endsWith(".pdf") -> "application/pdf"
      low.endsWith(".jpg") || low.endsWith(".jpeg") -> "image/jpeg"
      low.endsWith(".webp") -> "image/webp"
      low.endsWith(".gif") -> "image/gif"
      else -> "image/png"
    }
  }

  private fun rasterizePdfToParts(bytes: ByteArray, label: String, maxPages: Int): List<DirectMediaPart> {
    if (maxPages <= 0) return emptyList()
    val tmp = File.createTempFile("studio_pdf_", ".pdf", appContext.cacheDir)
    try {
      tmp.writeBytes(bytes)
      ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
        PdfRenderer(pfd).use { renderer ->
          val count = min(renderer.pageCount, maxPages)
          val out = ArrayList<DirectMediaPart>(count)
          for (i in 0 until count) {
            renderer.openPage(i).use { page ->
              val pw = max(1, page.width)
              val ph = max(1, page.height)
              val scale = min(2.0f, DIRECT_MEDIA_MAX_IMAGE_EDGE.toFloat() / max(pw, ph).toFloat())
              val rw = max(1, (pw * scale).roundToInt())
              val rh = max(1, (ph * scale).roundToInt())
              val bmp = Bitmap.createBitmap(rw, rh, Bitmap.Config.ARGB_8888)
              try {
                Canvas(bmp).drawColor(Color.WHITE)
                page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                val png = encodeScaledPng(bmp, DIRECT_MEDIA_MAX_IMAGE_EDGE)
                out.add(DirectMediaPart("image/png", Base64.encodeToString(png, Base64.NO_WRAP), "${label}#p${i + 1}"))
              } finally {
                bmp.recycle()
              }
            }
          }
          return out
        }
      }
    } finally {
      tmp.delete()
    }
  }

  private fun decodeSubsampledBitmap(bytes: ByteArray, maxEdge: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    var longest = max(bounds.outWidth, bounds.outHeight)
    while (longest / (sample * 2) >= maxEdge) sample *= 2
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
  }

  private fun prepareDirectMediaParts(store: StateStore, items: List<DirectMediaItem>, provider: String): List<DirectMediaPart> {
    val nativePdf = provider == "gemini" || provider == "anthropic"
    val out = mutableListOf<DirectMediaPart>()
    var rasterBudget = MAX_DIRECT_RASTER_PARTS
    for (it in items) {
      if (it.bytes.isEmpty()) error("File ${it.name} is empty.")
      if (it.isPdf) {
        if (nativePdf) {
          out.add(DirectMediaPart("application/pdf", Base64.encodeToString(it.bytes, Base64.NO_WRAP), it.name))
        } else {
          val take = min(MAX_DIRECT_PDF_PAGES, rasterBudget)
          if (take <= 0) {
            appendEditLog(store, "Skipped remaining PDF ${it.name} (16-page raster cap reached)")
            continue
          }
          val pages = rasterizePdfToParts(it.bytes, it.name, take)
          rasterBudget -= pages.size
          out.addAll(pages)
        }
      } else {
        val mime = guessMediaMime(it.name)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(it.bytes, 0, it.bytes.size, bounds)
        val origLargest = max(bounds.outWidth, bounds.outHeight)
        if (origLargest in 1..DIRECT_MEDIA_MAX_IMAGE_EDGE && (mime == "image/png" || mime == "image/jpeg" || mime == "image/webp")) {
          out.add(DirectMediaPart(mime, Base64.encodeToString(it.bytes, Base64.NO_WRAP), it.name))
        } else {
          val bmp = decodeSubsampledBitmap(it.bytes, DIRECT_MEDIA_MAX_IMAGE_EDGE)
          if (bmp != null) {
            try {
              val png = encodeScaledPng(bmp, DIRECT_MEDIA_MAX_IMAGE_EDGE)
              out.add(DirectMediaPart("image/png", Base64.encodeToString(png, Base64.NO_WRAP), it.name))
            } finally {
              bmp.recycle()
            }
          } else if (mime == "image/gif") {
            error("Could not convert ${it.name} (GIF) to PNG. Please export as PNG or JPEG.")
          } else {
            out.add(DirectMediaPart(mime, Base64.encodeToString(it.bytes, Base64.NO_WRAP), it.name))
          }
        }
      }
    }
    return out
  }

  private fun compileAndAwaitDirectMedia(
    store: StateStore,
    prevSnap: SceneSnapshot,
    scriptName: String,
    code: String,
    summary: String,
  ): String? {
    val latch = CountDownLatch(1)
    val slot = AtomicReference<String?>("Timed out while compiling $scriptName")
    val waiter = latch to slot
    val token = beginPendingCompile(store, "direct-media", prevSnap, scriptName, false, code, waiter = waiter)
    openLocalScriptFile(store, scriptName, code, summary, silentLoading = true)
    val ok = latch.await(25, TimeUnit.SECONDS)
    if (!ok) {
      clearPendingCompile(expectedToken = token, reason = "Timed out while compiling $scriptName")
      return "Timed out while compiling $scriptName"
    }
    return slot.get()
  }

  private fun promptToSlug(prompt: String): String {
    val stop = setOf("a", "an", "the", "of", "with", "in", "on", "and", "to", "for")
    val words =
      prompt
        .lowercase(Locale.US)
        .replace(Regex("[^a-z0-9\\s]+"), " ")
        .trim()
        .split(Regex("\\s+"))
        .filter { it.isNotEmpty() && it !in stop }
        .take(4)
    val slug = words.joinToString("_").take(28).trimEnd('_')
    return slug.ifEmpty { "prompt_scene" }
  }

  private fun runDirectMediaBuild(store: StateStore, job: DirectMediaJob, prompt: String) {
    val myGen = directMediaJobGen.incrementAndGet()
    val items = job.items
    val workflow = if (job.workflow == "architecture") "architecture" else "general"
    val isPromptOnly = job.isPromptOnly
    val trimmedPrompt = prompt.trim()
    val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    val labelName = (providerDefaults[provider] ?: providerDefaults.getValue("gemini")).label

    val mediaParts: List<DirectMediaPart> =
      if (isPromptOnly) {
        if (trimmedPrompt.isEmpty()) error("Describe the 3D scene you want to generate first.")
        emptyList()
      } else {
        if (items.isEmpty()) error("No reference files selected")
        if (items.size > MAX_DIRECT_MEDIA_FILES) error("Direct API supports up to $MAX_DIRECT_MEDIA_FILES files at once.")
        val totalBytes = items.sumOf { it.bytes.size.toLong() }
        if (totalBytes > MAX_DIRECT_MEDIA_TOTAL_BYTES) error("Direct API attachments exceed the 20 MB limit.")
        setEditStep(store, "Preparing ${items.size} reference file${if (items.size == 1) "" else "s"}...", "running")
        val prepared = prepareDirectMediaParts(store, items, provider)
        if (prepared.isEmpty()) error("Could not extract any pages or images from the selected files.")
        if (myGen != directMediaJobGen.get()) return
        prepared
      }

    var systemPrompt = if (isPromptOnly) DIRECT_PROMPT_SYSTEM_PROMPT else DIRECT_MEDIA_SYSTEM_PROMPT
    if (workflow == "architecture") {
      val skillText = loadArchSkillGuidance()
      if (skillText.isNotEmpty()) {
        systemPrompt +=
          "\n\nFollow this architectural modeling specification. Note: `CDHelpers` is not preloaded in the Direct sandbox, so use native `THREE.Architecture` / `THREE.Interior` / `THREE.Furniture` / `THREE.Landscape` APIs directly and keep dimension-chain checks inline.\n\n$skillText"
        appendEditLog(store, "Loaded three-live-architecture guide (${skillText.length} chars)")
      }
    }

    val initialUserText =
      if (isPromptOnly) {
        trimmedPrompt
      } else {
        val fileList = items.mapIndexed { idx, it -> "${idx + 1}. ${it.name}" }.joinToString("\n")
        "Reference file(s):\n$fileList\n\n" +
          trimmedPrompt.ifBlank { if (workflow == "architecture") DEFAULT_ARCH_PROMPT else "Build a detailed 3D scene matching these reference file(s)." }
      }
    val stem =
      when {
        isPromptOnly -> promptToSlug(trimmedPrompt)
        job.isSampleAdu -> "pacific_adu"
        items.size == 1 -> items[0].name.substringBeforeLast('.', items[0].name).ifEmpty { "scene" }
        else -> "${items.size}_references"
      }
    val scriptName = "$stem.js"
    val summary =
      if (isPromptOnly) {
        (if (workflow == "architecture") "Architecture prompt: " else "Prompt: ") + trimmedPrompt.take(56)
      } else {
        (if (workflow == "architecture") "Architecture draft from " else "From ") + (if (items.size == 1) items[0].name else "${items.size} files")
      }

    val prevSnap = captureSceneSnapshot(store)
    localOverrideSession.set(true)
    setEditStep(store, "Generating ${if (workflow == "architecture") "architecture " else ""}3D scene via $labelName...", "running")
    val turns = mutableListOf(DirectMediaTurn("user", initialUserText, mediaParts))
    var reply = callDirectMultimodalLlm(store, systemPrompt, turns)
    if (myGen != directMediaJobGen.get()) return
    var code = extractJsBlock(reply)
    if (code.isBlank()) error("Model returned an empty script")

    var compileErr: String? = null
    for (attempt in 0..DIRECT_MEDIA_REPAIR_TURNS) {
      setEditStep(store, if (attempt == 0) "Compiling draft..." else "Repairing compile error...", "running")
      compileErr = compileAndAwaitDirectMedia(store, prevSnap, scriptName, code, summary)
      if (myGen != directMediaJobGen.get()) return
      if (compileErr == null) break
      if (compileErr == "Cancelled") return
      appendEditLog(store, "Compile error: $compileErr")
      if (attempt >= DIRECT_MEDIA_REPAIR_TURNS) break
      turns.add(DirectMediaTurn("assistant", reply))
      turns.add(
        DirectMediaTurn(
          "user",
          "The script failed to compile with:\n$compileErr\nFix the error and reply with ONLY the complete corrected ```js code block.",
        )
      )
      reply = callDirectMultimodalLlm(store, systemPrompt, turns)
      if (myGen != directMediaJobGen.get()) return
      val repaired = extractJsBlock(reply)
      if (repaired.isBlank() || repaired.trim() == code.trim()) break
      code = repaired
    }
    if (myGen != directMediaJobGen.get()) return
    if (compileErr != null) {
      postState(store) { s -> restoreSceneSnapshot(s, prevSnap) }
      error("Generated script failed to compile: $compileErr")
    }

    var bestCode = code
    var visualUsed = 0
    for (v in 1..DIRECT_MEDIA_VISUAL_TURNS) {
      setEditStep(store, "Visual check $v/$DIRECT_MEDIA_VISUAL_TURNS...", "running")
      val shotB64 =
        runCatching { captureSilentSnapshotBlocking(store, 768).optString("imageBase64", "") }.getOrDefault("")
      if (myGen != directMediaJobGen.get()) return
      if (shotB64.isEmpty()) break
      val critiqueText =
        if (isPromptOnly) {
          "Visual refinement pass $v of $DIRECT_MEDIA_VISUAL_TURNS. The attached image is the current rendered 3D viewport for the script below. Compare it carefully against the requested scene description for silhouette, proportions, key details, materials, lighting, and camera framing.\nRequested scene:\n$trimmedPrompt\n\n" +
            "If it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n" +
            "Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n$bestCode\n```"
        } else {
          "Visual refinement pass $v of $DIRECT_MEDIA_VISUAL_TURNS. The last attached image is the current rendered 3D viewport for the script below. Compare it carefully against the original reference file(s) for silhouette, proportions, roof/openings, layout, materials, and camera framing.\n" +
            "If it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n" +
            "Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n$bestCode\n```"
        }
      setEditStep(store, "Refining scene ($v/$DIRECT_MEDIA_VISUAL_TURNS)...", "running")
      val vParts = mediaParts + DirectMediaPart("image/png", shotB64, "viewport.png")
      val vReply =
        runCatching { callDirectMultimodalLlm(store, systemPrompt, listOf(DirectMediaTurn("user", critiqueText, vParts))) }
          .onFailure { err ->
            if (myGen == directMediaJobGen.get()) {
              appendEditLog(store, "Visual pass $v skipped: ${err.message ?: err}")
            }
          }
          .getOrNull() ?: break
      if (myGen != directMediaJobGen.get()) return
      if (Regex("^\\s*NO_CHANGES\\.?\\s*$", RegexOption.IGNORE_CASE).containsMatchIn(vReply)) {
        appendEditLog(store, "Visual pass $v: no changes needed")
        break
      }
      var cand = extractJsBlock(vReply)
      if (cand.isBlank() || cand.trim() == bestCode.trim()) break
      var candErr = compileAndAwaitDirectMedia(store, prevSnap, scriptName, cand, summary)
      if (myGen != directMediaJobGen.get() || candErr == "Cancelled") return
      if (candErr != null) {
        appendEditLog(store, "Visual pass $v compile error: $candErr")
        val repReply =
          runCatching {
              callDirectMultimodalLlm(
                store,
                systemPrompt,
                listOf(
                  DirectMediaTurn("user", critiqueText, vParts),
                  DirectMediaTurn("assistant", vReply),
                  DirectMediaTurn(
                    "user",
                    "That updated script failed to compile with:\n$candErr\nFix it and reply with ONLY the complete ```js code block.",
                  ),
                ),
              )
            }
            .getOrNull()
        if (myGen != directMediaJobGen.get()) return
        val fixed = repReply?.let { extractJsBlock(it) }.orEmpty()
        if (fixed.isNotBlank() && fixed.trim() != bestCode.trim()) {
          val fixedErr = compileAndAwaitDirectMedia(store, prevSnap, scriptName, fixed, summary)
          if (myGen != directMediaJobGen.get()) return
          if (fixedErr == null) {
            cand = fixed
            candErr = null
          }
        }
      }
      if (candErr != null) {
        runCatching { compileAndAwaitDirectMedia(store, prevSnap, scriptName, bestCode, summary) }
        break
      }
      bestCode = cand
      visualUsed = v
    }
    if (myGen != directMediaJobGen.get()) return

    val suffix = if (visualUsed > 0) " ($visualUsed visual pass${if (visualUsed == 1) "" else "es"})" else ""
    setEditStep(store, "Generated$suffix", "done")
    postState(store) { s ->
      s.setState("directPendingImage", "")
      s.setState("isEditing", "false")
      s.setState("isLoadingModel", "false")
      s.setState("promptText", "")
    }
    showToast(
      store,
      if (isPromptOnly) "Generated 3D scene from prompt"
      else "Generated 3D scene from ${if (items.size == 1) items[0].name else "${items.size} reference files"}",
    )
  }

  private fun runDirectEdit(store: StateStore, prompt: String, selections: JSONArray, speedMode: String, mediaJobOverride: DirectMediaJob? = null) {
    if (!isDirectReady(store)) {
      postState(store) { it.setState("backendModalOpen", "true") }
      showToast(store, "Configure Direct API provider and key first.")
      return
    }
    postState(store) { s ->
      s.setState("isEditing", "true")
      s.setState("editError", "")
      s.setState("editSteps", "[]")
      s.setState("editLogs", "[]")
    }
    runCatching {
        val mediaJob = mediaJobOverride ?: pendingDirectMediaJob.getAndSet(null)
        cancelActiveDirectMediaBuild(store, resetEditing = false)
        if (mediaJob != null) {
          try {
            runDirectMediaBuild(store, mediaJob, prompt)
          } catch (e: Throwable) {
            postState(store) { s ->
              if (pendingDirectImageBytes == null && pendingDirectMediaJob.get() == null) {
                s.setState("directPendingImage", "")
              }
              s.setState("isLoadingModel", "false")
            }
            throw e
          }
          return
        }
        val imgBytes = pendingDirectImageBytes
        val imgName = pendingDirectImageName
        if (imgBytes != null && imgName.isNotEmpty()) {
          setEditStep(store, "Generating 3D scene from $imgName...", "running")
          val imgSys =
            "You create a complete standalone Three.js scene script for Three-Live matching the reference image. " +
              "Reply with ONLY a single ```js code block. Use only pre-defined globals THREE, scene, and camera. " +
              "No imports, renderer, loaders, DOM, network, or timers. Meters (+Y up)."
          val b64 = Base64.encodeToString(imgBytes, Base64.NO_WRAP)
          val reply = callDirectVisionLlm(store, imgSys, prompt, b64, pendingDirectImageMime)
          val generated = extractJsBlock(reply)
          if (generated.isBlank()) error("Model returned empty script")
          pendingDirectImageBytes = null
          pendingDirectImageName = ""
          val scriptName = imgName.substringBeforeLast('.', imgName) + ".js"
          localOverrideSession.set(true)
          openLocalScriptFile(store, scriptName, generated, "From $imgName", silentLoading = false)
          setEditStep(store, "Generated from image", "done")
          postState(store) { s ->
            s.setState("directPendingImage", "")
            s.setState("isEditing", "false")
            s.setState("promptText", "")
          }
          showToast(store, "Generated 3D scene from $imgName")
          return
        }
        var source = readStr(store, "inlineCode", "")
        val connected = isBridgeProjectActive(store)
        val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
        if (source.isBlank() && connected) {
          val entry = readStr(store, "entryFile", "")
          if (entry.isNotEmpty()) {
            val enc = entry.split("/").joinToString("/") { URLEncoder.encode(it, "UTF-8") }
            val (c, t) = httpRequest("GET", apiUrl(base, "/files/$enc"))
            if (c in 200..299) source = t
          }
        }
        val hasSource = source.isNotBlank()
        val hasModel = readBool(store, "hasModel", false)
        val tier = classifyEditTier(prompt, selections, speedMode, hasSource)
        if (tier == "tier1" && hasModel) {
          setEditStep(store, "Planning fast patch...", "running")
          val selText = buildString {
            for (i in 0 until selections.length()) {
              val o = selections.optJSONObject(i) ?: continue
              append(String.format(Locale.US, "- %s at (%.3f, %.3f, %.3f)\n", o.optString("mesh"), o.optDouble("hitX"), o.optDouble("hitY"), o.optDouble("hitZ")))
            }
          }
          val userMsg = "Request: $prompt\n\n" + if (selText.isNotEmpty()) "Selected meshes:\n$selText" else "No mesh selected."
          val patchResult = runCatching { parsePatchJson(callDirectLlm(store, tier1SystemPrompt, userMsg)) }
          val patch = patchResult.getOrNull()
          var patchErr = patchResult.exceptionOrNull()
          if (patch != null) {
            setEditStep(store, "Applying ${patch.optString("op")} patch...", "running")
            val payload = JSONObject(patch.toString()).put("autoAccept", true)
            val receipt = dispatchSceneEdit(store, payload)
            if (receipt["applied"] == "true") {
              val depth =
                receipt["undoDepth"]?.toIntOrNull()
                  ?: receipt["undoDepth"]?.toDoubleOrNull()?.toInt()
              if (depth != null && depth >= 0) localPatchUndoDepth.set(depth)
              else localPatchUndoDepth.incrementAndGet()
              val summary = patch.optString("summary", prompt.take(64))
              if (connected) {
                setEditStep(store, "Saving patch snapshot...", "running")
                var synced = false
                runCatching {
                  val (pCode, pText) =
                    httpRequest(
                      "POST",
                      apiUrl(base, "/project/patches"),
                      mapOf("Content-Type" to "application/json"),
                      JSONObject(patch.toString()).put("summary", summary).toString().toByteArray(StandardCharsets.UTF_8),
                    )
                  if (pCode in 200..299) {
                    val proj = JSONObject(pText).optJSONObject("project")
                    if (proj != null) {
                      applyPatchProjectMetadata(store, proj, base)
                      synced = true
                    }
                  }
                }
                if (!synced) {
                  postState(store) { s ->
                    val canUndo =
                      resolveUndoTargetId(readJsonArray(s, "versions")).isNotEmpty() || localPatchUndoDepth.get() > 0
                    s.setState("canUndo", canUndo.toString())
                  }
                }
              } else {
                pushLocalVersion(store, "patch", null, summary, patch.toString())
              }
              if (patch.optString("op") == "remove") {
                val removed = mutableSetOf<String>()
                patch.optString("target", "").takeIf { it.isNotEmpty() }?.let { removed.add(it) }
                patch.optJSONArray("targets")?.let { arr -> for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotEmpty() }?.let { removed.add(it) } }
                if (removed.isNotEmpty()) {
                  val cur = readJsonArray(store, "selections")
                  val rem = JSONArray()
                  for (i in 0 until cur.length()) {
                    val o = cur.optJSONObject(i) ?: continue
                    if (o.optString("mesh") !in removed) rem.put(o)
                  }
                  applySelection(store, rem)
                }
              }
              setEditStep(store, "Applied fast patch", "done")
              postState(store) {
                it.setState("isEditing", "false")
                it.setState("promptText", "")
              }
              showToast(store, "Fast patch applied")
              return@runCatching
            }
            patchErr = IllegalStateException(receipt["error"] ?: "Fast patch rejected")
          }
          if (speedMode == "fast" || !hasSource) throw patchErr ?: IllegalStateException("Fast patch failed")
          setEditStep(store, "Falling back to full edit...", "running")
        }
        if (!hasSource) error("Open a .js script for full edits, or switch Speed to Fast.")
        setEditStep(store, "Editing scene script...", "running")
        val selNames = (0 until selections.length()).mapNotNull { selections.optJSONObject(it)?.optString("mesh") }
        val userMsg = buildString {
          if (selNames.isNotEmpty()) append("Selected meshes: ${selNames.joinToString(", ")}\n\n")
          append("Instruction: $prompt\n\nCurrent script:\n```js\n$source\n```")
        }
        val updated = extractJsBlock(callDirectLlm(store, tier2SystemPrompt, userMsg))
        if (updated.isBlank()) error("Model returned an empty script")
        localPatchUndoDepth.set(0)
        var syncedToBridge = false
        if (connected) {
          setEditStep(store, "Saving updated script to bridge...", "running")
          val targetPath = readStr(store, "entryFile", "").trim().ifEmpty { "scene.js" }
          val targetName = targetPath.substringAfterLast('/').ifEmpty { "scene.js" }
          runCatching {
            val payload =
              JSONObject()
                .put("rebuild", true)
                .put("summary", prompt.take(72))
                .put(
                  "files",
                  JSONArray()
                    .put(
                      JSONObject()
                        .put("path", targetPath)
                        .put("name", targetName)
                        .put("kind", "source")
                        .put("content", updated)
                        .put("activate", true)
                    ),
                )
            val (upCode, upText) =
              httpRequest(
                "POST",
                apiUrl(base, "/project/files?rebuild=1"),
                mapOf("Content-Type" to "application/json"),
                payload.toString().toByteArray(StandardCharsets.UTF_8),
              )
            if (upCode in 200..299) {
              val proj = JSONObject(upText).optJSONObject("project")
              if (proj != null) {
                applyProject(store, proj, base, preserveView = true)
                if (readBool(store, "scriptModalOpen", false) && readBool(store, "scriptModalIsBridge", false)) {
                  io.execute { notifyScriptModalDiskChange(store, base) }
                }
                syncedToBridge = true
              }
            }
          }
        } else {
          if (synchronized(localVersions) { localVersions.isEmpty() }) {
            resetLocalVersions(store, "code", source, "Initial script")
          }
          pushLocalVersion(store, "code", updated, prompt.take(64))
        }
        if (!syncedToBridge) {
          postState(store) { s ->
            s.setState("modelUrl", "")
            s.setState("inlineCode", updated)
            s.setState("hasModel", "true")
            s.setState("isEditing", "false")
            s.setState("promptText", "")
          }
        } else {
          postState(store) { s ->
            s.setState("hasModel", "true")
            s.setState("isEditing", "false")
            s.setState("promptText", "")
          }
        }
        setEditStep(store, "Updated scene", "done")
        showToast(
          store,
          if (connected && !syncedToBridge) "Scene updated locally (bridge rebuild unavailable)"
          else "Scene updated",
        )
      }
      .onFailure { err ->
        setEditStep(store, "Failed", "error")
        postState(store) {
          it.setState("isEditing", "false")
          it.setState("editError", err.message ?: err.toString())
        }
      }
  }

  private fun runBridgeEdit(store: StateStore, prompt: String, selections: JSONArray, speedMode: String) {
    cancelActiveDirectMediaBuild(store, resetEditing = true)
    val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    val first = selections.optJSONObject(0)
    val body = JSONObject()
      .put("prompt", prompt)
      .put("selection", selections)
      .put(
        "hitPoint",
        if (first != null) JSONObject().put("x", first.optDouble("hitX")).put("y", first.optDouble("hitY")).put("z", first.optDouble("hitZ"))
        else JSONObject.NULL,
      )
      .put(
        "camera",
        JSONObject()
          .put("orbit", readStr(store, "lastCameraOrbit", ""))
          .put("navigation", readStr(store, "navigation", "orbit"))
          .put("bookmark", readStr(store, "activeBookmark", "")),
      )
      .put("mode", if (speedMode == "fast") "patch" else speedMode)

    activeSseConn.getAndSet(null)?.disconnect()
    activeBridgePatchFuture.getAndSet(null)?.cancel(false)
    postState(store) { s ->
      s.setState("isEditing", "true")
      s.setState("editError", "")
      s.setState("editSteps", JSONArray().put(JSONObject().put("id", "0").put("message", "Starting edit...").put("status", "running")).toString())
      s.setState("editLogs", "[]")
    }
    runCatching {
        val (code, text) = httpRequest("POST", apiUrl(base, "/edit"), mapOf("Content-Type" to "application/json"), body.toString().toByteArray(StandardCharsets.UTF_8))
        val data = runCatching { JSONObject(text) }.getOrNull()
        if (code !in 200..299 || data == null) error(data?.optString("error") ?: "HTTP $code")
        val streamUrl = apiUrl(base, data.optString("streamUrl"))
        val conn = (URL(streamUrl).openConnection() as HttpURLConnection).apply {
          requestMethod = "GET"
          setRequestProperty("Accept", "text/event-stream")
          connectTimeout = 15_000
          readTimeout = 0
        }
        activeSseConn.set(conn)
        var lastSeq = 0
        try {
          BufferedReader(InputStreamReader(conn.inputStream, StandardCharsets.UTF_8)).use { reader ->
            while (true) {
              val line = reader.readLine() ?: break
              if (!line.startsWith("data:")) continue
              val payload = line.removePrefix("data:").trim()
              val ev = runCatching { JSONObject(payload) }.getOrNull() ?: continue
              val seq = ev.optInt("seq", 0)
              if (seq > 0) {
                if (seq <= lastSeq) continue
                lastSeq = seq
              }
              handleSseEvent(store, ev, base)
              val t = ev.optString("type")
              if (t == "ready" || t == "error") break
            }
          }
        } finally {
          activeSseConn.compareAndSet(conn, null)
          conn.disconnect()
        }
      }
      .onFailure { err ->
        postState(store) { s ->
          s.setState("isEditing", "false")
          s.setState("editError", err.message ?: err.toString())
          s.setState("editSteps", JSONArray().put(JSONObject().put("id", "err").put("message", "Failed").put("status", "error")).toString())
        }
      }
  }

  private fun handleSseEvent(store: StateStore, ev: JSONObject, base: String) {
    when (ev.optString("type")) {
      "status" -> setEditStep(store, ev.optString("message", "Working..."), "running")
      "log" -> postState(store) { s ->
        val logs = parseStringArray(readStr(s, "editLogs", "[]")).toMutableList()
        logs.add(ev.optString("line", ""))
        while (logs.size > 10) logs.removeAt(0)
        s.setState("editLogs", JSONArray(logs).toString())
      }
      "patch" -> {
        val payload = ev.opt("payload") ?: return
        val obj =
          runCatching {
              val parsed = if (payload is JSONObject) JSONObject(payload.toString()) else JSONObject(payload.toString())
              if (!parsed.has("autoAccept")) parsed.put("autoAccept", true)
              parsed
            }
            .getOrNull()
        val future =
          io.submit(
            Callable<Result<Map<String, String>>> {
              if (obj == null) Result.failure(IllegalArgumentException("Invalid patch payload from bridge"))
              else runCatching { dispatchSceneEdit(store, obj) }
            },
          )
        activeBridgePatchFuture.getAndSet(future)?.cancel(false)
      }
      "ready" -> {
        val prevModelUrl = readStr(store, "modelUrl", "")
        val proj = ev.optJSONObject("project")
        val rawNextGlb = proj?.let { optNullableString(it, "glbUrl") } ?: ""
        val nextGlbUrl = if (rawNextGlb.isNotEmpty()) apiUrl(base, rawNextGlb) else ""
        proj?.let { applyProject(store, it, base, preserveView = true) }
        val patchFuture = activeBridgePatchFuture.getAndSet(null)
        val expectsLivePatch =
          patchFuture != null &&
            (ev.optBoolean("fastPatch", false) || nextGlbUrl.isEmpty() || nextGlbUrl == prevModelUrl)
        if (expectsLivePatch) {
          setEditStep(store, "Applying fast patch...", "running")
          val outcome = runCatching { patchFuture.get() }.getOrElse { Result.failure(it) }
          val receipt = outcome.getOrNull()
          if (receipt != null && receipt["applied"] == "true") {
            val msg = ev.optString("message", "Applied fast patch")
            setEditStep(store, msg, "done")
            postState(store) {
              it.setState("isEditing", "false")
              it.setState("editError", "")
              it.setState("promptText", "")
            }
            showToast(store, msg)
          } else {
            val errMsg =
              receipt?.get("error")?.takeIf { it.isNotEmpty() }
                ?: outcome.exceptionOrNull()?.message
                ?: "Fast patch was rejected by viewer"
            setEditStep(store, "Patch failed", "error")
            postState(store) {
              it.setState("isEditing", "false")
              it.setState("editError", "Patch error: $errMsg")
            }
            showToast(store, "Patch error: $errMsg")
          }
        } else {
          setEditStep(store, ev.optString("message", "Updated"), "done")
          postState(store) {
            it.setState("isEditing", "false")
            it.setState("editError", "")
            it.setState("promptText", "")
          }
          showToast(store, ev.optString("message", "Scene updated"))
        }
      }
      "error" -> {
        activeBridgePatchFuture.getAndSet(null)?.cancel(false)
        setEditStep(store, "Failed", "error")
        postState(store) {
          it.setState("isEditing", "false")
          it.setState("editError", ev.optString("message", "Edit failed"))
        }
      }
    }
  }

  private fun restoreVersion(store: StateStore, versionId: String) {
    if (!isBridgeProjectActive(store)) {
      val rec: LocalVersion?
      val prevBase: String?
      val prevKeys: List<String>
      synchronized(localVersions) {
        rec = localVersions.firstOrNull { it.id == versionId }
        prevBase = activeLocalBaseCode
        prevKeys = activeLocalPatchJsons.toList()
      }
      if (rec == null) return
      val targetKeys = rec.patchJsons
      val sameBase = rec.baseCode == prevBase
      fun isPrefix(shorter: List<String>, longer: List<String>): Boolean =
        shorter.size <= longer.size && shorter.indices.all { shorter[it] == longer[it] }
      fun reloadBaseAndReplay(targetCode: String) {
        localPatchUndoDepth.set(0)
        synchronized(queuedReplayPatches) {
          queuedReplayPatches.clear()
          for (raw in targetKeys) {
            runCatching { JSONObject(raw) }.getOrNull()?.let { queuedReplayPatches.add(it) }
          }
        }
        val currentCode = readStr(store, "inlineCode", "")
        if (currentCode == targetCode) {
          // Force Compose's LaunchedEffect(config.code) to re-run when inlineCode is unchanged.
          postState(store) { it.setState("inlineCode", "") }
          mainHandler.postDelayed({ store.setState("inlineCode", targetCode) }, 16L)
        } else {
          postState(store) { it.setState("inlineCode", targetCode) }
        }
      }
      fun replayPatchJson(raw: String): Boolean {
        val obj = runCatching { JSONObject(raw).put("autoAccept", true) }.getOrNull() ?: return false
        val r = runCatching { dispatchSceneEdit(store, obj) }.getOrNull()
        return r != null && r["applied"] == "true"
      }

      if (sameBase) {
        val depth = localPatchUndoDepth.get()
        if (isPrefix(targetKeys, prevKeys) && depth >= prevKeys.size - targetKeys.size) {
          repeat(prevKeys.size - targetKeys.size) {
            runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }
          }
        } else if (isPrefix(prevKeys, targetKeys) && depth == prevKeys.size) {
          for (i in prevKeys.size until targetKeys.size) {
            if (!replayPatchJson(targetKeys[i])) break
          }
        } else if (depth >= prevKeys.size) {
          while (localPatchUndoDepth.get() > 0) {
            val r = runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }.getOrNull()
            if (r == null || r["applied"] != "true") break
          }
          for (raw in targetKeys) {
            if (!replayPatchJson(raw)) break
          }
        } else if (rec.baseCode != null) {
          reloadBaseAndReplay(rec.baseCode)
        }
      } else if (rec.baseCode != null) {
        reloadBaseAndReplay(rec.baseCode)
      }
      synchronized(localVersions) {
        activeLocalBaseCode = rec.baseCode
        activeLocalPatchJsons.clear()
        activeLocalPatchJsons.addAll(targetKeys)
      }
      syncLocalVersionsUi(store, rec.id)
      showToast(store, "Restored ${rec.id}")
      return
    }
    val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    val prevUrl = readStr(store, "modelUrl", "")
    isRestoringVersion.set(true)
    try {
      runCatching {
        val enc = URLEncoder.encode(versionId, "UTF-8")
        val (code, text) = httpRequest("POST", apiUrl(base, "/versions/$enc/restore"))
        val data = JSONObject(text)
        if (code !in 200..299) error(optNullableString(data, "error", "HTTP $code"))
        val proj = data.optJSONObject("project")
        if (proj != null) {
          val rawNext = optNullableString(proj, "glbUrl")
          val nextUrl = if (rawNext.isNotEmpty()) apiUrl(base, rawNext) else ""
          var replayErr: String? = null
          if (nextUrl == prevUrl) {
            val pending = proj.optJSONArray("pendingPatches")
            val targetList = buildList {
              if (pending != null) {
                for (i in 0 until pending.length()) {
                  pending.optJSONObject(i)?.let { add(it) }
                }
              }
            }
            val targetKeys = targetList.map { it.toString() }
            val prevKeys = synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.toList() }
            fun isPrefix(shorter: List<String>, longer: List<String>): Boolean =
              shorter.size <= longer.size && shorter.indices.all { shorter[it] == longer[it] }
            if (isPrefix(targetKeys, prevKeys) && localPatchUndoDepth.get() >= prevKeys.size - targetKeys.size) {
              repeat(prevKeys.size - targetKeys.size) {
                runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }
              }
            } else if (isPrefix(prevKeys, targetKeys) && localPatchUndoDepth.get() == prevKeys.size) {
              for (i in prevKeys.size until targetList.size) {
                val res = runCatching { dispatchSceneEdit(store, JSONObject(targetList[i].toString()).put("autoAccept", true)) }
                val r = res.getOrNull()
                if (r == null || r["applied"] != "true") {
                  replayErr = r?.get("error")?.takeIf { it.isNotEmpty() } ?: res.exceptionOrNull()?.message ?: "Failed to apply saved patch"
                  break
                }
              }
            } else {
              while (localPatchUndoDepth.get() > 0) {
                val r = runCatching { dispatchSceneEdit(store, JSONObject().put("op", "undo")) }.getOrNull()
                if (r == null || r["applied"] != "true") break
              }
              for (p in targetList) {
                val res = runCatching { dispatchSceneEdit(store, JSONObject(p.toString()).put("autoAccept", true)) }
                val r = res.getOrNull()
                if (r == null || r["applied"] != "true") {
                  replayErr = r?.get("error")?.takeIf { it.isNotEmpty() } ?: res.exceptionOrNull()?.message ?: "Failed to apply saved patch"
                  break
                }
              }
            }
          }
          applyProject(store, proj, base, preserveView = true)
          if (!replayErr.isNullOrEmpty()) {
            reportPatchFailure(store, "Patch replay failed", replayErr)
          } else {
            showToast(store, "Restored $versionId")
          }
        } else {
          showToast(store, "Restored $versionId")
        }
      }
      .onFailure { showToast(store, "Restore failed: ${it.message}") }
    } finally {
      isRestoringVersion.set(false)
    }
  }

  private fun buildCopyPrompt(store: StateStore): String {
    val lines = mutableListOf<String>()
    val prompt = readStr(store, "promptText", "").trim()
    if (prompt.isNotEmpty()) lines.add(prompt)
    val sels = readJsonArray(store, "selections")
    if (sels.length() > 0) {
      lines.add("")
      lines.add("Target meshes:")
      for (i in 0 until sels.length()) {
        val s = sels.optJSONObject(i) ?: continue
        lines.add(String.format(Locale.US, "- @%s (%.3f, %.3f, %.3f)", s.optString("mesh"), s.optDouble("hitX"), s.optDouble("hitY"), s.optDouble("hitZ")))
      }
    }
    val camParts = mutableListOf("mode=${readStr(store, "navigation", "orbit")}")
    readStr(store, "lastCameraOrbit", "").takeIf { it.isNotEmpty() }?.let { camParts.add("orbit=$it") }
    readStr(store, "activeBookmark", "").takeIf { it.isNotEmpty() }?.let { camParts.add("bookmark=$it") }
    lines.add("")
    lines.add("Camera: ${camParts.joinToString(", ")}")
    return lines.joinToString("\n").trim()
  }

  private fun normalizeSolarMood(raw: String?): String {
    val s = raw?.trim()?.lowercase(Locale.US) ?: ""
    if (s.isEmpty() || s == "off" || s == "none" || s == "false" || isNumericMood(s)) return ""
    return if (Regex("^[a-z][a-z0-9_-]{0,31}$").matches(s)) s else ""
  }

  private fun isNumericMood(raw: String?): Boolean {
    val s = raw?.trim() ?: ""
    return s.isNotEmpty() && Regex("^-?\\d+(\\.\\d+)?$").matches(s)
  }

  private fun applyViewerAmbientOcclusion(s: StateStore, viewer: JSONObject?) {
    val rawMode = viewer?.optString("ambientOcclusion", "")?.trim()?.lowercase(Locale.US) ?: ""
    val mode =
      if (rawMode == "gtao" || rawMode == "bake" || rawMode == "auto" || rawMode == "off") {
        rawMode
      } else {
        "off"
      }
    val rawInt = viewer?.opt("ambientOcclusionIntensity")
    val intVal =
      when (rawInt) {
        is Number -> rawInt.toDouble()
        is String -> rawInt.trim().toDoubleOrNull()
        else -> null
      }?.takeIf { it.isFinite() }
    val intensity = intVal?.let { max(0.0, min(2.0, it)).toString() } ?: ""
    val rawRad = viewer?.opt("ambientOcclusionRadius")
    val radVal =
      when (rawRad) {
        is Number -> rawRad.toDouble()
        is String -> {
          val t = rawRad.trim().lowercase(Locale.US)
          if (t.isEmpty() || t == "auto") null else t.removeSuffix("m").toDoubleOrNull()
        }
        else -> null
      }?.takeIf { it.isFinite() && it > 0.0 }
    val radius = radVal?.let { max(0.05, min(10.0, it)).toString() } ?: ""
    val rawQ = viewer?.optString("ambientOcclusionQuality", "")?.trim()?.lowercase(Locale.US) ?: ""
    val quality = if (rawQ == "low" || rawQ == "medium" || rawQ == "high") rawQ else "auto"
    s.setState("viewAmbientOcclusion", mode)
    s.setState("viewAmbientOcclusionIntensity", intensity)
    s.setState("viewAmbientOcclusionRadius", radius)
    s.setState("viewAmbientOcclusionQuality", quality)
  }

  @Volatile private var lastViewerExposure: JSONObject? = null

  private fun parsePositiveDecimalBound(raw: Any?): Double? {
    return when (raw) {
      is Number -> raw.toDouble().takeIf { it.isFinite() && it > 0.0 }
      is String -> {
        val s = raw.trim()
        if (!Regex("^(?:\\d+(?:\\.\\d*)?|\\.\\d+)$").matches(s)) null
        else s.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
      }
      else -> null
    }
  }

  private fun applyViewerExposure(s: StateStore, viewer: JSONObject?) {
    if (viewer == null) {
      lastViewerExposure = null
      return
    }
    val snap = JSONObject()
    if (viewer.has("exposure") && !viewer.isNull("exposure")) {
      when (val ev = viewer.opt("exposure")) {
        is String -> if (ev.trim().equals("auto", ignoreCase = true)) {
          snap.put("exposure", "auto")
          s.setState("viewExposureAuto", "true")
          s.setState("viewExposureAttr", "auto")
          s.setState("viewExposureLabel", "Auto")
        }
        is Number -> ev.toDouble().takeIf { it.isFinite() }?.let { exp ->
          val clamped = max(0.0, exp)
          snap.put("exposure", clamped)
          s.setState("viewExposureAuto", "false")
          s.setState("viewExposure", clamped.toString())
          s.setState("viewExposureAttr", clamped.toString())
          s.setState("viewExposureLabel", String.format(Locale.US, "%.2f", clamped))
        }
      }
    }
    for ((k, stateKey) in listOf(
      "exposureMin" to "viewExposureMin",
      "exposureMax" to "viewExposureMax",
      "exposureSpeed" to "viewExposureSpeed",
    )) {
      val bv = if (viewer.has(k) && !viewer.isNull(k)) parsePositiveDecimalBound(viewer.opt(k)) else null
      if (bv != null) {
        snap.put(k, bv)
        s.setState(stateKey, bv.toString())
      } else {
        s.setState(stateKey, "")
      }
    }
    lastViewerExposure = if (snap.length() > 0) snap else null
  }

  private fun resetViewState(s: StateStore) {
    lastViewerExposure = null
    lastViewerSolar = null
    s.setState("autoRotate", "false")
    s.setState("viewAmbientOcclusion", "off")
    s.setState("viewAmbientOcclusionIntensity", "")
    s.setState("viewAmbientOcclusionRadius", "")
    s.setState("viewAmbientOcclusionQuality", "auto")
    s.setState("viewExposure", "1.0")
    s.setState("viewExposureAuto", "false")
    s.setState("viewExposureAttr", "1.0")
    s.setState("viewExposureLabel", "1.00")
    s.setState("viewExposureMin", "")
    s.setState("viewExposureMax", "")
    s.setState("viewExposureSpeed", "")
    s.setState("viewToneMapping", "neutral")
    s.setState("viewBloom", "0")
    s.setState("viewBloomLabel", "0.00")
    s.setState("explode", "0")
    s.setState("explodeLabel", "0%")
    s.setState("sectionAxis", "none")
    s.setState("sectionOffset", "0.5")
    s.setState("sectionOffsetLabel", "50%")
    s.setState("sectionFlipped", "false")
    s.setState("sectionCap", "solid")
    s.setState("sectionPlane", "none")
    s.setState("spatialMeasure", "none")
    s.setState("measureReadout", "")
    s.setState("xrDepth", "none")
    s.setState("xrHands", "none")
  }

  private fun copyToClipboard(store: StateStore, text: String, toast: String) {
    mainHandler.post {
      val cm = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      if (cm != null) {
        cm.setPrimaryClip(ClipData.newPlainText("Three-Live Studio", text))
        showToast(store, toast)
      } else {
        showToast(store, "Clipboard unavailable")
      }
    }
  }

  private fun deflateRawBase64Url(input: ByteArray): String {
    val deflater = Deflater(Deflater.DEFAULT_COMPRESSION, true)
    return try {
      deflater.setInput(input)
      deflater.finish()
      val out = ByteArrayOutputStream()
      val buf = ByteArray(4096)
      while (!deflater.finished()) {
        val n = deflater.deflate(buf)
        if (n <= 0) break
        out.write(buf, 0, n)
      }
      Base64.encodeToString(out.toByteArray(), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    } finally {
      deflater.end()
    }
  }

  private fun loadDemoManifest(): List<DemoScene> {
    val parsed =
      runCatching {
          val raw = appContext.assets.open("scenes/manifest.json").bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
          val arr = JSONArray(raw)
          buildList {
            for (i in 0 until arr.length()) {
              val o = arr.optJSONObject(i) ?: continue
              val id = o.optString("id", "").trim()
              val file = o.optString("file", "").trim()
              if (id.isEmpty() || file.isEmpty()) continue
              val aliases = parseStringArray(o.optJSONArray("aliases")?.toString())
              add(
                DemoScene(
                  id,
                  file,
                  o.optString("thumb", ""),
                  o.optString("tag", ""),
                  o.optString("name", id),
                  o.optString("description", ""),
                  aliases,
                  featured = o.optBoolean("featured", true),
                )
              )
            }
          }
        }
        .getOrNull()
        ?.takeIf { it.isNotEmpty() }
    val list = parsed ?: defaultDemoScenes
    synchronized(demoCatalog) {
      demoCatalog.clear()
      demoCatalog.addAll(list)
    }
    return list
  }

  private fun resolveDemoThumbUrl(thumb: String): String {
    if (thumb.isBlank()) return ""
    val localDataUri =
      runCatching {
          val bytes = appContext.assets.open("scenes/$thumb").use { it.readBytes() }
          if (bytes.isEmpty()) null else "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
        }
        .getOrNull()
    return localDataUri ?: (PUBLIC_SCENES_BASE_URL + URLEncoder.encode(thumb, "UTF-8"))
  }

  private fun serializeDemos(demos: List<DemoScene>): String {
    val arr = JSONArray()
    for (d in demos) {
      arr.put(
        JSONObject()
          .put("id", d.id)
          .put("file", d.file)
          .put("thumb", d.thumb)
          .put("thumbUrl", resolveDemoThumbUrl(d.thumb))
          .put("tag", d.tag)
          .put("name", d.name)
          .put("description", d.description)
          .put("aliases", JSONArray(d.aliases))
      )
    }
    return arr.toString()
  }

  private fun clearCameraState(s: StateStore) {
    lastCameraTarget = ""
    sceneDefaultTarget = ""
    lastWalkPitchDeg = Double.NaN
    s.setState("defaultCameraOrbit", "")
    s.setState("defaultCameraTarget", "")
    s.setState("defaultMinFieldOfView", "")
    s.setState("defaultMaxFieldOfView", "")
    s.setState("defaultFieldOfView", "")
    s.setState("pinnedCameraOrbit", "")
    s.setState("pinnedCameraTarget", "")
    s.setState("minFieldOfView", "")
    s.setState("maxFieldOfView", "")
    s.setState("fieldOfView", "")
    s.setState("minCameraOrbit", "")
    s.setState("maxCameraOrbit", "")
  }

  private fun loadDemoById(store: StateStore, id: String): Boolean {
    val list = synchronized(demoCatalog) { demoCatalog.toList() }.ifEmpty { loadDemoManifest() }
    val preset = list.firstOrNull { it.id == id || id in it.aliases }
    if (preset == null) {
      showToast(store, "Unknown demo \"$id\"")
      return false
    }
    val code = readDemoSource(preset)
    if (code == null) {
      showToast(store, "Failed to load ${preset.name}")
      return false
    }
    scriptCompileStartedAt.set(System.currentTimeMillis())
    synchronized(queuedReplayPatches) { queuedReplayPatches.clear() }
    synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.clear() }
    lastViewerMood = ""
    loadedDemoId = preset.id
    loadedDemoSource = code
    activeModelConfigUrl = ""
    activeExplicitSidecar = null
    activeSceneThreeLiveApplied = false
    resetLocalVersions(store, "code", code, "Demo: ${preset.name}")
    applySelection(store, JSONArray())
    val sameCode = readStr(store, "inlineCode", "") == code
    postState(store) { s ->
      resetViewState(s)
      clearCameraState(s)
      s.setState("viewExposure", "1.15")
      s.setState("viewExposureAuto", "false")
      s.setState("viewExposureAttr", "1.15")
      s.setState("viewExposureLabel", "1.15")
      s.setState("viewToneMapping", "aces")
      s.setState("modelUrl", "")
      s.setState("inlineCode", if (sameCode) "" else code)
      s.setState("entryFile", preset.file)
      s.setState("modelFile", "")
      s.setState("modelBytesLabel", "")
      s.setState("title", preset.name)
      s.setState("subtitle", preset.description)
      s.setState("activeDemoId", preset.id)
      s.setState("hasModel", "true")
      s.setState("files", "[]")
      s.setState("refFiles", "[]")
      s.setState("sourceFiles", "[]")
      s.setState("exportsList", "[]")
      s.setState("extraExportsList", "[]")
      s.setState("primaryGlbExportUrl", "")
      s.setState("primaryGlbSizeLabel", "")
      s.setState("canShareLink", "true")
      s.setState("isLoadingModel", "true")
      s.setState("loadingLabel", "Loading ${preset.name}...")
      s.setState("explicitLayersFromBridge", "false")
      applyLayerState(s, emptyList(), emptyList(), "", "")
      s.setState("hasChecks", "false")
      s.setState("checksSummary", "")
      s.setState("checksItems", "[]")
      s.setState("hasSolar", "false")
      s.setState("timeOfDayExpr", "")
      s.setState("viewMood", "")
      s.setState("hasWalkable", "false")
      s.setState("hasBookmarks", "false")
      s.setState("bookmarkNames", "[]")
      s.setState("navigation", "orbit")
      s.setState("activeBookmark", "")
      s.setState("viewerBookmarkName", "")
      s.setState("cameraLensShift", "0")
      s.setState("hiddenMeshList", "[]")
      s.setState("hiddenMeshesStr", "")
      updateBackendStatus(s)
    }
    if (sameCode) {
      mainHandler.postDelayed({ store.setState("inlineCode", code) }, 16L)
    }
    showToast(store, "Loaded ${preset.name}")
    return true
  }

  private fun formatTime12h(hour: Double): String {
    val clamped = max(0.0, min(24.0, hour))
    val totalMin = (clamped * 60.0).roundToInt() % (24 * 60)
    val h24 = totalMin / 60
    val min = totalMin % 60
    val suffix = if (h24 >= 12) "PM" else "AM"
    val h12 = if (h24 % 12 == 0) 12 else h24 % 12
    return String.format(Locale.US, "%d:%02d %s", h12, min, suffix)
  }

  private fun formatSolarDateHuman(dateStr: String): String {
    val m = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$").matchEntire(dateStr.trim()) ?: return dateStr.trim()
    val mon = m.groupValues[2].toIntOrNull() ?: return dateStr.trim()
    val day = m.groupValues[3].toIntOrNull() ?: return dateStr.trim()
    if (mon !in 1..12 || day !in 1..31) return dateStr.trim()
    return "${PHOTO_MONTHS[mon - 1]} $day"
  }

  private fun computeSolarPosition(
    latitude: Double,
    longitude: Double,
    tzOffsetHours: Double,
    dateStr: String,
    timeOfDay: Double,
  ): Triple<Double, Double, String> {
    var dayOfYear = 172
    val m = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$").matchEntire(dateStr.trim())
    if (m != null) {
      val cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"))
      cal.set(m.groupValues[1].toInt(), m.groupValues[2].toInt() - 1, m.groupValues[3].toInt())
      dayOfYear = max(1, min(366, cal.get(Calendar.DAY_OF_YEAR)))
    }
    val deg2rad = Math.PI / 180.0
    val rad2deg = 180.0 / Math.PI
    val gamma = (2.0 * Math.PI * (dayOfYear - 1)) / 365.0
    val eqTimeMin =
      229.18 *
        (0.000075 +
          0.001868 * cos(gamma) -
          0.032077 * sin(gamma) -
          0.014615 * cos(2.0 * gamma) -
          0.040849 * sin(2.0 * gamma))
    val decl =
      0.006918 -
        0.399912 * cos(gamma) +
        0.070257 * sin(gamma) -
        0.006758 * cos(2.0 * gamma) +
        0.000907 * sin(2.0 * gamma) -
        0.002697 * cos(3.0 * gamma) +
        0.00148 * sin(3.0 * gamma)
    val trueSolarMin = timeOfDay * 60.0 + eqTimeMin + 4.0 * longitude - 60.0 * tzOffsetHours
    val haDeg = trueSolarMin / 4.0 - 180.0
    val ha = haDeg * deg2rad
    val latRad = latitude * deg2rad
    val sinEl = max(-1.0, min(1.0, sin(latRad) * sin(decl) + cos(latRad) * cos(decl) * cos(ha)))
    val elRad = asin(sinEl)
    val elevationDeg = elRad * rad2deg
    val cosEl = max(1e-6, cos(elRad))
    val cosAz = (sin(decl) - sin(latRad) * sinEl) / (max(1e-6, cos(latRad)) * cosEl)
    val azBase = acos(max(-1.0, min(1.0, cosAz))) * rad2deg
    val azimuthDeg = if (haDeg > 0.0) (360.0 - azBase) % 360.0 else azBase % 360.0
    val compass = PHOTO_COMPASS_8[((azimuthDeg / 45.0).roundToInt() % 8 + 8) % 8]
    return Triple(elevationDeg, azimuthDeg, compass)
  }

  private fun formatSolarLightingCue(
    hasSolar: Boolean,
    solarDate: String,
    timeOfDay: Double,
    solarLatitude: Double,
    solarLongitude: Double,
    solarTz: Double,
    mood: String,
  ): String {
    val cleanMood = mood.trim()
    if (!hasSolar) {
      return if (cleanMood.isNotEmpty()) {
        "$cleanMood lighting with natural physically-based shadows and reflections"
      } else {
        "natural architectural/studio daylight with realistic soft shadows and physically-based material reflections"
      }
    }
    val dateLabel = formatSolarDateHuman(solarDate)
    val timeLabel = formatTime12h(timeOfDay)
    val (elevationDeg, _, compass) =
      computeSolarPosition(solarLatitude, solarLongitude, solarTz, solarDate, timeOfDay)
    val prefix = if (dateLabel.isNotEmpty()) "$dateLabel, $timeLabel" else timeLabel
    val skyPart =
      when {
        elevationDeg > 1.0 -> "sun ${elevationDeg.roundToInt()}° $compass"
        elevationDeg >= -6.0 ->
          "${if (timeOfDay < 12.0) "dawn" else "dusk"} civil twilight with warm interior/exterior fixtures"
        else -> "night sky with warm illuminated interior/exterior fixtures"
      }
    return if (cleanMood.isNotEmpty()) "$prefix, $skyPart, mood: $cleanMood" else "$prefix, $skyPart"
  }

  private fun humanizeSceneCue(raw: String): String {
    val s = raw.trim()
    if (s.isEmpty() || s.startsWith("__") || s.startsWith("Batch_", ignoreCase = true)) return ""
    if (PHOTO_NOISE_NAME_RE.matches(s)) return ""
    val cleaned =
      s.replace(Regex("(?:[_\\s#-]+)?\\d+$"), "")
        .replace(Regex("([a-z0-9])([A-Z])"), "$1 $2")
        .replace(Regex("[_-]+"), " ")
        .replace(Regex("\\s+"), " ")
        .trim()
        .lowercase(Locale.US)
    if (cleaned.length < 2 || PHOTO_NOISE_NAME_RE.matches(cleaned)) return ""
    return cleaned
  }

  private fun dedupeSceneCues(rawNames: List<String>, maxCount: Int = 20): List<String> {
    val cap = max(1, min(25, maxCount))
    val out = mutableListOf<String>()
    val seen = LinkedHashSet<String>()
    for (raw in rawNames) {
      if (out.size >= cap) break
      val h = humanizeSceneCue(raw)
      if (h.isEmpty() || !seen.add(h)) continue
      out.add(h)
    }
    return out
  }

  private fun formatCameraLensCue(fovDeg: Double, navigation: String, bookmarkName: String): String {
    val nav = navigation.trim().lowercase(Locale.US)
    val isWalk = nav == "walkthrough" || nav == "fly"
    val fov = if (fovDeg.isFinite() && fovDeg in 10.0..130.0) fovDeg else if (isWalk) 70.0 else 30.0
    val lens =
      when {
        fov <= 45.0 -> "~${(24.0 / (2.0 * tan(fov * Math.PI / 360.0))).roundToInt()}mm architectural"
        fov >= 60.0 -> {
          val mm = max(16, min(28, (36.0 / (2.0 * tan(fov * Math.PI / 360.0))).roundToInt()))
          "~${mm}mm wide interior"
        }
        else -> "~${(24.0 / (2.0 * tan(fov * Math.PI / 360.0))).roundToInt()}mm standard"
      }
    val viewMode = if (isWalk) "eye-level walkthrough" else "orbit overview"
    val bm = bookmarkName.trim()
    val base = "$viewMode, ${fov.roundToInt()}° FOV ($lens)"
    return if (bm.isNotEmpty()) "$base, active view: \"$bm\"" else base
  }

  private fun buildPhotorealScenePrompt(
    title: String,
    subtitle: String,
    fovDeg: Double,
    navigation: String,
    bookmarkName: String,
    hasSolar: Boolean,
    solarDate: String,
    timeOfDay: Double,
    solarLatitude: Double,
    solarLongitude: Double,
    solarTz: Double,
    mood: String,
    visibleNames: List<String>,
  ): String {
    val lines = mutableListOf(PHOTOREAL_GEOMETRY_LOCK, "")
    val cleanTitle = title.trim()
    val cleanSub = subtitle.trim()
    if (cleanTitle.isNotEmpty() && !cleanTitle.equals("Three-Live Studio", ignoreCase = true)) {
      lines.add("Subject: ${if (cleanSub.isNotEmpty()) "$cleanTitle ($cleanSub)" else cleanTitle}.")
    }
    lines.add("Camera: ${formatCameraLensCue(fovDeg, navigation, bookmarkName)}.")
    lines.add(
      "Lighting: ${formatSolarLightingCue(hasSolar, solarDate, timeOfDay, solarLatitude, solarLongitude, solarTz, mood)}."
    )
    val cues = dedupeSceneCues(visibleNames, 20)
    if (cues.isNotEmpty()) {
      lines.add("Visible elements & materials: ${cues.joinToString(", ")}.")
    }
    lines.add(
      "Keep window glazing, mullions, trims, proportions, and sightlines strictly faithful to the source render " +
        "while upgrading surface micro-texture, global illumination, soft contact shadows, glass reflections, and foliage realism."
    )
    return lines.joinToString("\n")
  }

  private fun appendPhotoPromptTweak(basePrompt: String, tweak: String): String {
    val base = basePrompt.trim()
    val cleanTweak = tweak.trim()
    if (cleanTweak.isEmpty()) return base
    return if (base.isNotEmpty()) "$base\n\nUSER TWEAKS:\n$cleanTweak" else "USER TWEAKS:\n$cleanTweak"
  }

  private fun formatPhotoFilename(sceneTitle: String, variant: String): String {
    val slug =
      sceneTitle
        .trim()
        .lowercase(Locale.US)
        .replace(Regex("[^a-z0-9]+"), "-")
        .trim('-')
        .take(48)
        .ifEmpty { "scene" }
    val cal = Calendar.getInstance()
    val stamp =
      String.format(
        Locale.US,
        "%04d%02d%02d_%02d%02d",
        cal.get(Calendar.YEAR),
        cal.get(Calendar.MONTH) + 1,
        cal.get(Calendar.DAY_OF_MONTH),
        cal.get(Calendar.HOUR_OF_DAY),
        cal.get(Calendar.MINUTE),
      )
    val suffix =
      when (variant.lowercase(Locale.US)) {
        "photoreal" -> "_photoreal"
        "cycles" -> "_cycles"
        else -> ""
      }
    return "${slug}_${stamp}${suffix}.png"
  }

  private fun resolvePhotoOrientation(store: StateStore, override: String?): String {
    val raw = (override ?: readStr(store, "photoOrientation", "")).trim().lowercase(Locale.US)
    if (raw == "portrait" || raw == "3:4") return "portrait"
    if (raw == "landscape" || raw == "4:3") return "landscape"
    val dm = appContext.resources.displayMetrics
    val vw = if (dm.widthPixels > 0) dm.widthPixels else 390
    val vh = if (dm.heightPixels > 0) dm.heightPixels else 844
    return if (vh > vw) "portrait" else "landscape"
  }

  private fun openAutoFrameBackendModal(store: StateStore) {
    val connected = readBool(store, "bridgeConnected", false)
    val bridgeActive = isBridgeProjectActive(store)
    val tab = if (connected && bridgeActive) "bridge" else "direct"
    val notice =
      when {
        connected && bridgeActive ->
          "Auto-frame needs a vision backend. Restart your bridge with --frame-cmd, or switch to Direct API to add a key."
        connected ->
          "Auto-frame uses Direct API on local or demo scenes. Add a key below, or reopen your bridge project."
        else ->
          "Auto-frame needs a vision backend. Add a Direct API key below, or connect a bridge started with --frame-cmd."
      }
    store.setState("photoSettingsOpen", "false")
    store.setState("bridgeSetupOpen", "false")
    store.setState("backendModalTab", tab)
    store.setState("backendModalNotice", notice)
    store.setState("backendModalContext", "auto-frame")
    store.setState("backendModalOpen", "true")
    updateBackendStatus(store)
  }

  private fun performSavePhoto(store: StateStore, useReal: Boolean, bytes: ByteArray) {
    val variantTag = if (useReal) (if (readStr(store, "photoRenderSource", "") == "cycles") "cycles" else "photoreal") else "3d"
    val filename = formatPhotoFilename(readStr(store, "title", "scene"), variantTag)
    io.execute {
      runCatching {
          val savedUri = savePngToGallery(filename, bytes)
          if (savedUri == null) error("Could not save to Pictures")
          showToast(store, "Saved $filename to Photos")
        }
        .onFailure { e -> showToast(store, "Save failed: ${e.message ?: e}") }
    }
  }

  private fun readDemoSource(preset: DemoScene): String? =
    runCatching {
        appContext.assets.open("scenes/${preset.file}").bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
      }
      .getOrNull()
      ?: runCatching {
        val (status, body) = httpRequest("GET", PUBLIC_SCENES_BASE_URL + URLEncoder.encode(preset.file, "UTF-8"))
        if (status in 200..299) body else null
      }
      .getOrNull()

  private fun pickPrimaryJsName(store: StateStore, items: List<PickedFile>): PickedFile? {
    if (items.isEmpty()) return null
    val cur = readStr(store, "entryFile", "").substringAfterLast('/').lowercase(Locale.US)
    if (cur.isNotEmpty()) items.firstOrNull { it.name.lowercase(Locale.US) == cur }?.let { return it }
    for (pref in listOf("scene.js", "index.js", "main.js", "scene.mjs", "index.mjs")) {
      items.firstOrNull { it.name.lowercase(Locale.US) == pref }?.let { return it }
    }
    return items.first()
  }

  private fun deriveSidecarUrl(modelUrl: String): String? {
    val trimmed = modelUrl.trim()
    if (trimmed.isEmpty()) return null
    return runCatching {
      val u = URL(trimmed)
      val proto = u.protocol.lowercase(Locale.US)
      if (proto != "http" && proto != "https") return null
      val path = u.path ?: ""
      if (!Regex("[^/]+\\.(glb|gltf|m?js)$", RegexOption.IGNORE_CASE).containsMatchIn(path)) return null
      val nextPath = path.replace(Regex("\\.(glb|gltf|m?js)$", RegexOption.IGNORE_CASE), ".studio.json")
      URL(proto, u.host, u.port, nextPath).toExternalForm()
    }.getOrNull()
  }

  private fun sanitizeSidecarConfig(raw: JSONObject?): JSONObject? {
    if (raw == null) return null
    val out = JSONObject()
    val forbidden = setOf("__proto__", "constructor", "prototype")
    val rawTitle = if (raw.has("title") && !raw.isNull("title")) raw.opt("title") as? String else null
    rawTitle?.trim()?.take(120)?.takeIf { it.isNotEmpty() }?.let { out.put("title", it) }
    val rawSub = if (raw.has("subtitle") && !raw.isNull("subtitle")) raw.opt("subtitle") as? String else null
    rawSub?.trim()?.take(200)?.takeIf { it.isNotEmpty() }?.let { out.put("subtitle", it) }

    val rawCam = if (raw.has("camera")) raw.optJSONObject("camera") else null
    if (rawCam != null) {
      val cam = JSONObject()
      for (k in listOf("orbit", "target", "fieldOfView", "minFieldOfView", "maxFieldOfView", "minOrbit", "maxOrbit")) {
        if (k in forbidden || !rawCam.has(k) || rawCam.isNull(k)) continue
        val v = (rawCam.opt(k) as? String)?.trim()
        if (!v.isNullOrEmpty()) cam.put(k, v)
      }
      if (cam.length() > 0) out.put("camera", cam)
    }

    val rawViewer = if (raw.has("viewer")) raw.optJSONObject("viewer") else null
    if (rawViewer != null) {
      val viewer = JSONObject()
      val allowedAttrKeys = listOf(
        "shadowMaps", "shadowIntensity", "shadowSoftness", "shadowMapSize",
        "ambientOcclusion", "ambientOcclusionIntensity", "ambientOcclusionRadius", "ambientOcclusionQuality",
        "screenSpaceContactShadows", "screenSpaceContactShadowDistance", "screenSpaceContactShadowIntensity",
        "bloomThreshold", "bloomRadius", "exposureMin", "exposureMax", "exposureSpeed", "daylightLamps", "sky", "skyClouds", "iblNeutrality",
        "fog", "mood", "quality", "maxActiveLocalLights", "maxLocalShadowLights",
        "autoOpenDoors", "dragLook", "hoverRing", "collision", "collisionMaxMeshTris",
        "interactDistance", "minFieldOfView", "maxFieldOfView",
      )
      for (k in allowedAttrKeys) {
        if (k in forbidden || !rawViewer.has(k) || rawViewer.isNull(k)) continue
        if (k == "exposureMin" || k == "exposureMax" || k == "exposureSpeed") {
          (rawViewer.opt(k) as? Number)?.toDouble()?.takeIf { it.isFinite() && it > 0.0 }?.let {
            viewer.put(k, it)
          }
          continue
        }
        when (val v = rawViewer.opt(k)) {
          is String -> v.trim().takeIf { it.isNotEmpty() }?.let { viewer.put(k, it) }
          is Boolean -> viewer.put(k, v)
          is Number -> v.toDouble().takeIf { it.isFinite() }?.let { viewer.put(k, v) }
        }
      }
      if (rawViewer.has("renderer") && !rawViewer.isNull("renderer")) {
        val r = (rawViewer.opt("renderer") as? String)?.trim()?.lowercase(Locale.US)
        if (r == "webgl2" || r == "webgpu" || r == "auto") viewer.put("renderer", r)
      }
      if (rawViewer.has("autoplay") && !rawViewer.isNull("autoplay")) {
        (rawViewer.opt("autoplay") as? Boolean)?.let { viewer.put("autoplay", it) }
      }
      if (rawViewer.has("exposure") && !rawViewer.isNull("exposure")) {
        when (val ev = rawViewer.opt("exposure")) {
          is Number -> ev.toDouble().takeIf { it.isFinite() }?.let { viewer.put("exposure", max(0.0, it)) }
          is String -> if (ev.trim().equals("auto", ignoreCase = true)) viewer.put("exposure", "auto")
        }
      }
      if (rawViewer.has("toneMapping") && !rawViewer.isNull("toneMapping")) {
        (rawViewer.opt("toneMapping") as? String)?.trim()?.takeIf { it.isNotEmpty() }?.let { viewer.put("toneMapping", it) }
      }
      if (rawViewer.has("bloom") && !rawViewer.isNull("bloom")) {
        (rawViewer.opt("bloom") as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let { viewer.put("bloom", it) }
      }
      val rawSolar = if (rawViewer.has("solar")) rawViewer.optJSONObject("solar") else null
      if (rawSolar != null) {
        val solar = JSONObject()
        for (sk in listOf("latitude", "longitude", "northYawDeg")) {
          if (sk in forbidden || !rawSolar.has(sk) || rawSolar.isNull(sk)) continue
          (rawSolar.opt(sk) as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let { solar.put(sk, it) }
        }
        if (solar.length() > 0) viewer.put("solar", solar)
      }
      if (viewer.length() > 0) out.put("viewer", viewer)
    }
    return if (out.length() > 0) out else null
  }

  private fun fetchModelSidecarConfig(modelUrl: String, explicitConfigUrl: String? = null): JSONObject? {
    val sidecarUrl =
      explicitConfigUrl?.trim()?.takeIf { it.isNotEmpty() }?.let { rawCfg ->
        val path = runCatching { URL(rawCfg).path.lowercase(Locale.US) }.getOrNull() ?: return null
        if (!path.endsWith(".json")) return null
        rawCfg
      } ?: deriveSidecarUrl(modelUrl) ?: return null
    val scheme = runCatching { URL(sidecarUrl).protocol.lowercase(Locale.US) }.getOrNull() ?: return null
    if (scheme != "https" && !(scheme == "http" && isLoopbackUrl(sidecarUrl))) return null
    val maxBytes = 64 * 1024
    val timeoutMs = 8_000
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(sidecarUrl).openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = timeoutMs
        readTimeout = timeoutMs
        useCaches = !isLoopbackUrl(sidecarUrl)
      }
      if (conn.responseCode !in 200..299) return null
      val contentLen = conn.contentLengthLong
      if (contentLen > maxBytes) return null
      val baos = ByteArrayOutputStream()
      val buf = ByteArray(4096)
      conn.inputStream.use { stream ->
        var total = 0
        while (true) {
          val n = stream.read(buf)
          if (n <= 0) break
          total += n
          if (total > maxBytes) return null
          baos.write(buf, 0, n)
        }
      }
      val parsed = JSONObject(String(baos.toByteArray(), StandardCharsets.UTF_8))
      sanitizeSidecarConfig(parsed)
    } catch (_: Throwable) {
      null
    } finally {
      conn?.disconnect()
    }
  }

  private fun resolveDefaultFovBounds(cam: JSONObject?, viewer: JSONObject?): Pair<String, String> {
    fun pick(key: String): String {
      val fromCam = cam?.optString(key, "")?.trim().orEmpty()
      if (fromCam.isNotEmpty()) return fromCam
      val raw = if (viewer != null && viewer.has(key) && !viewer.isNull(key)) viewer.opt(key) else null
      return when (raw) {
        is String -> raw.trim()
        is Number -> raw.toDouble().takeIf { it.isFinite() }?.toString().orEmpty()
        else -> ""
      }
    }
    return pick("minFieldOfView") to pick("maxFieldOfView")
  }

  private fun sanitizeSceneThreeLiveToSidecar(raw: JSONObject?): JSONObject? {
    if (raw == null) return null
    val adapted = JSONObject()
    if (raw.has("title")) adapted.put("title", raw.opt("title"))
    if (raw.has("subtitle")) adapted.put("subtitle", raw.opt("subtitle"))
    if (raw.has("viewer")) adapted.put("viewer", raw.opt("viewer"))
    val co = raw.optJSONObject("cameraOptions")
    if (co != null) {
      val cam = JSONObject()
      if (co.has("cameraOrbit")) cam.put("orbit", co.opt("cameraOrbit"))
      if (co.has("cameraTarget")) cam.put("target", co.opt("cameraTarget"))
      if (co.has("fieldOfView")) cam.put("fieldOfView", co.opt("fieldOfView"))
      if (co.has("minFieldOfView")) cam.put("minFieldOfView", co.opt("minFieldOfView"))
      if (co.has("maxFieldOfView")) cam.put("maxFieldOfView", co.opt("maxFieldOfView"))
      if (co.has("minCameraOrbit")) cam.put("minOrbit", co.opt("minCameraOrbit"))
      if (co.has("maxCameraOrbit")) cam.put("maxOrbit", co.opt("maxCameraOrbit"))
      adapted.put("camera", cam)
    }
    return sanitizeSidecarConfig(adapted)
  }

  private fun mergeSidecarOverGlbDefaults(glbDefaults: JSONObject?, sidecar: JSONObject?): JSONObject? {
    if (glbDefaults == null) return sidecar
    if (sidecar == null) return glbDefaults
    val merged = JSONObject(glbDefaults.toString())
    if (sidecar.has("title")) merged.put("title", sidecar.opt("title"))
    if (sidecar.has("subtitle")) merged.put("subtitle", sidecar.opt("subtitle"))
    val gCam = merged.optJSONObject("camera") ?: JSONObject()
    val sCam = sidecar.optJSONObject("camera")
    if (sCam != null) {
      val keys = sCam.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        gCam.put(k, sCam.opt(k))
      }
    }
    if (gCam.length() > 0) merged.put("camera", gCam)
    val gViewer = merged.optJSONObject("viewer") ?: JSONObject()
    val sViewer = sidecar.optJSONObject("viewer")
    if (sViewer != null) {
      val keys = sViewer.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        gViewer.put(k, sViewer.opt(k))
      }
    }
    if (gViewer.length() > 0) merged.put("viewer", gViewer)
    return if (merged.length() > 0) merged else null
  }

  private fun readExactBytes(stream: InputStream, count: Int): ByteArray? {
    val out = ByteArray(count)
    var off = 0
    while (off < count) {
      val n = stream.read(out, off, count - off)
      if (n <= 0) return null
      off += n
    }
    return out
  }

  private fun readGlbThreeLiveFromStream(stream: InputStream): JSONObject? {
    val (parsed, _) = readGlbThreeLiveFromStreamWithNeeded(stream)
    return parsed
  }

  private fun readGlbThreeLiveFromStreamWithNeeded(stream: InputStream): Pair<JSONObject?, Int> {
    val header = readExactBytes(stream, 20) ?: return null to 0
    val bb = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
    val magic = bb.getInt(0)
    val chunkLen = bb.getInt(12)
    val chunkType = bb.getInt(16)
    val maxJsonBytes = 4 * 1024 * 1024
    if (magic != 0x46546C67 || chunkType != 0x4E4F534A || chunkLen <= 0 || chunkLen > maxJsonBytes) {
      return null to 0
    }
    val jsonBytes = readExactBytes(stream, chunkLen) ?: return null to (20 + chunkLen)
    val root = runCatching { JSONObject(String(jsonBytes, StandardCharsets.UTF_8)) }.getOrNull() ?: return null to 0
    val scenes = root.optJSONArray("scenes") ?: return null to 0
    if (scenes.length() == 0) return null to 0
    val rawIdx = root.optInt("scene", 0)
    val idx = if (rawIdx in 0 until scenes.length()) rawIdx else 0
    val tl = scenes.optJSONObject(idx)?.optJSONObject("extras")?.optJSONObject("threeLive") ?: return null to 0
    return sanitizeSceneThreeLiveToSidecar(tl) to 0
  }

  private fun readGlbThreeLiveFromUrl(urlStr: String): JSONObject? {
    val scheme = runCatching { URL(urlStr).protocol.lowercase(Locale.US) }.getOrNull() ?: return null
    if (scheme != "https" && !(scheme == "http" && isLoopbackUrl(urlStr))) return null
    fun fetchRange(endByte: Int): Triple<Int, JSONObject?, Int> {
      var conn: HttpURLConnection? = null
      return try {
        conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
          requestMethod = "GET"
          connectTimeout = 8_000
          readTimeout = 8_000
          useCaches = !isLoopbackUrl(urlStr)
          setRequestProperty("Range", "bytes=0-$endByte")
        }
        val code = conn.responseCode
        if (code !in 200..299) return Triple(code, null, 0)
        val (parsed, needed) = conn.inputStream.use { readGlbThreeLiveFromStreamWithNeeded(it) }
        Triple(code, parsed, needed)
      } catch (_: Throwable) {
        Triple(0, null, 0)
      } finally {
        conn?.disconnect()
      }
    }
    val initialEnd = 262_143
    val (code, first, needed) = fetchRange(initialEnd)
    if (first != null) return first
    if (code == 206 && needed > initialEnd + 1 && needed <= 20 + 4 * 1024 * 1024) {
      return fetchRange(needed - 1).second
    }
    return null
  }

  private fun readGlbThreeLiveFromFileUri(uriStr: String): JSONObject? {
    val parsed = runCatching { Uri.parse(uriStr) }.getOrNull() ?: return null
    val scheme = (parsed.scheme ?: "").lowercase(Locale.US)
    return try {
      when (scheme) {
        "file" -> {
          val path = parsed.path ?: return null
          FileInputStream(File(path)).use { readGlbThreeLiveFromStream(it) }
        }
        "content" -> appContext.contentResolver.openInputStream(parsed)?.use { readGlbThreeLiveFromStream(it) }
        else -> null
      }
    } catch (_: Throwable) {
      null
    }
  }

  private fun applySidecarState(s: StateStore, sidecar: JSONObject?) {
    if (sidecar == null) return
    val scTitle = sidecar.optString("title", "").trim()
    if (scTitle.isNotEmpty()) s.setState("title", scTitle)
    val scSub = sidecar.optString("subtitle", "").trim()
    if (scSub.isNotEmpty()) s.setState("subtitle", scSub)
    val cam = sidecar.optJSONObject("camera")
    val viewer = sidecar.optJSONObject("viewer")
    val (minFov, maxFov) = resolveDefaultFovBounds(cam, viewer)
    if (minFov.isNotEmpty()) {
      s.setState("defaultMinFieldOfView", minFov)
      s.setState("minFieldOfView", minFov)
    }
    if (maxFov.isNotEmpty()) {
      s.setState("defaultMaxFieldOfView", maxFov)
      s.setState("maxFieldOfView", maxFov)
    }
    if (cam != null) {
      val orbit = cam.optString("orbit", "")
      val target = cam.optString("target", "")
      val fov = cam.optString("fieldOfView", "")
      val minOrbit = cam.optString("minOrbit", "")
      val maxOrbit = cam.optString("maxOrbit", "")
      if (orbit.isNotEmpty()) {
        s.setState("defaultCameraOrbit", orbit)
        s.setState("pinnedCameraOrbit", orbit)
      }
      if (target.isNotEmpty()) {
        sceneDefaultTarget = target
        lastCameraTarget = target
        lastWalkPitchDeg = Double.NaN
        s.setState("defaultCameraTarget", target)
        s.setState("pinnedCameraTarget", target)
      }
      if (fov.isNotEmpty()) {
        s.setState("defaultFieldOfView", fov)
        s.setState("fieldOfView", fov)
      }
      if (minOrbit.isNotEmpty()) s.setState("minCameraOrbit", minOrbit)
      if (maxOrbit.isNotEmpty()) s.setState("maxCameraOrbit", maxOrbit)
    }
    if (viewer != null) {
      applyViewerExposure(s, viewer)
      val tm = viewer.optString("toneMapping", "").trim().lowercase(Locale.US)
      if (tm == "neutral" || tm == "aces" || tm == "agx" || tm == "reinhard") {
        s.setState("viewToneMapping", tm)
      }
      if (viewer.has("bloom")) {
        val bloom = (viewer.opt("bloom") as? Number)?.toDouble()?.takeIf { it.isFinite() && it >= 0.0 }
        if (bloom != null) {
          s.setState("viewBloom", bloom.toString())
          s.setState("viewBloomLabel", String.format(Locale.US, "%.2f", bloom))
        }
      }
      val mood = viewer.optString("mood", "").trim()
      if (mood.isNotEmpty()) {
        lastViewerMood = mood
        s.setState("viewMood", mood)
      }
      applyViewerAmbientOcclusion(s, viewer)
      val solar = viewer.optJSONObject("solar")
      if (solar != null) {
        val lat = (solar.opt("latitude") as? Number)?.toDouble()?.takeIf { it.isFinite() }
        if (lat != null) {
          lastViewerSolar = solar
          s.setState("solarLatitude", lat.toString())
        }
        (solar.opt("longitude") as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let {
          s.setState("solarLongitude", it.toString())
        }
        (solar.opt("northYawDeg") as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let {
          s.setState("northYaw", it.toString())
        }
      }
    }
  }

  private fun openLocalScriptFile(store: StateStore, name: String, text: String, summary: String, silentLoading: Boolean, sidecar: JSONObject? = null) {
    loadedDemoId = ""
    loadedDemoSource = ""
    activeModelConfigUrl = ""
    lastViewerMood = ""
    activeExplicitSidecar = sidecar
    activeSceneThreeLiveApplied = false
    scriptCompileStartedAt.set(System.currentTimeMillis())
    resetLocalVersions(store, "code", text, summary)
    applySelection(store, JSONArray())
    val same = readStr(store, "inlineCode", "") == text
    postState(store) { s ->
      resetViewState(s)
      clearCameraState(s)
      s.setState("viewMood", "")
      s.setState("timeOfDayExpr", "")
      applySidecarState(s, sidecar)
      s.setState("modelUrl", "")
      s.setState("inlineCode", if (same) "" else text)
      s.setState("entryFile", name)
      s.setState("modelFile", "")
      s.setState("modelBytesLabel", "")
      s.setState("compileMsLabel", "")
      s.setState("title", sidecar?.optString("title", "")?.takeIf { it.isNotBlank() } ?: name.replace(Regex("\\.m?js$", RegexOption.IGNORE_CASE), ""))
      s.setState("subtitle", sidecar?.optString("subtitle", "") ?: "")
      s.setState("activeDemoId", "")
      s.setState("hasModel", "true")
      s.setState("files", "[]")
      s.setState("refFiles", "[]")
      s.setState("sourceFiles", "[]")
      s.setState("exportsList", "[]")
      s.setState("extraExportsList", "[]")
      s.setState("primaryGlbExportUrl", "")
      s.setState("primaryGlbSizeLabel", "")
      s.setState("canShareLink", "true")
      s.setState("explicitLayersFromBridge", "false")
      applyLayerState(s, emptyList(), emptyList(), "", "")
      s.setState("hasChecks", "false")
      s.setState("checksSummary", "")
      s.setState("checksItems", "[]")
      s.setState("hasSolar", "false")
      s.setState("hasWalkable", "false")
      s.setState("hasBookmarks", "false")
      s.setState("bookmarkNames", "[]")
      s.setState("navigation", "orbit")
      s.setState("activeBookmark", "")
      s.setState("viewerBookmarkName", "")
      s.setState("cameraLensShift", "0")
      s.setState("hiddenMeshList", "[]")
      s.setState("hiddenMeshesStr", "")
      if (!silentLoading) {
        s.setState("isLoadingModel", "true")
        s.setState("loadingLabel", "Compiling $name...")
      }
      updateBackendStatus(s)
    }
    if (same) {
      mainHandler.postDelayed({ postState(store) { it.setState("inlineCode", text) } }, 16L)
    }
  }

  private fun openLocalModelFile(store: StateStore, uriStr: String, name: String, sizeLabel: String, silentLoading: Boolean, sidecar: JSONObject? = null, configUrl: String = "") {
    scriptCompileStartedAt.set(0L)
    loadedDemoId = ""
    loadedDemoSource = ""
    activeModelConfigUrl = if (isShareableRemoteModelUrl(configUrl)) configUrl.trim() else ""
    lastViewerMood = ""
    resetLocalVersions(store, "patch", null, "Initial model")
    applySelection(store, JSONArray())
    val effectiveSidecar =
      if (uriStr.startsWith("file://", ignoreCase = true) || uriStr.startsWith("content://", ignoreCase = true)) {
        mergeSidecarOverGlbDefaults(readGlbThreeLiveFromFileUri(uriStr), sidecar)
      } else {
        sidecar
      }
    activeExplicitSidecar = sidecar
    activeSceneThreeLiveApplied = false
    postState(store) { s ->
      resetViewState(s)
      clearCameraState(s)
      s.setState("viewMood", "")
      s.setState("timeOfDayExpr", "")
      applySidecarState(s, effectiveSidecar)
      s.setState("inlineCode", "")
      s.setState("modelUrl", uriStr)
      s.setState("entryFile", "")
      s.setState("modelFile", name)
      s.setState("modelBytesLabel", sizeLabel)
      s.setState("compileMsLabel", "")
      s.setState("title", effectiveSidecar?.optString("title", "")?.takeIf { it.isNotBlank() } ?: name.replace(Regex("\\.gl(b|tf)$", RegexOption.IGNORE_CASE), ""))
      s.setState("subtitle", effectiveSidecar?.optString("subtitle", "") ?: "")
      s.setState("activeDemoId", "")
      s.setState("hasModel", "true")
      s.setState("files", "[]")
      s.setState("refFiles", "[]")
      s.setState("sourceFiles", "[]")
      s.setState("exportsList", "[]")
      s.setState("extraExportsList", "[]")
      s.setState("primaryGlbExportUrl", "")
      s.setState("primaryGlbSizeLabel", sizeLabel)
      s.setState("canShareLink", isShareableRemoteModelUrl(uriStr).toString())
      s.setState("explicitLayersFromBridge", "false")
      applyLayerState(s, emptyList(), emptyList(), "", "")
      s.setState("hasChecks", "false")
      s.setState("checksSummary", "")
      s.setState("checksItems", "[]")
      s.setState("hasSolar", "false")
      s.setState("hasWalkable", "false")
      s.setState("hasBookmarks", "false")
      s.setState("bookmarkNames", "[]")
      s.setState("navigation", "orbit")
      s.setState("activeBookmark", "")
      s.setState("viewerBookmarkName", "")
      s.setState("cameraLensShift", "0")
      s.setState("hiddenMeshList", "[]")
      s.setState("hiddenMeshesStr", "")
      if (!silentLoading) {
        s.setState("isLoadingModel", "true")
        s.setState("loadingLabel", "Loading $name...")
      }
      updateBackendStatus(s)
    }
  }

  private fun isCreateOpenUsingBridge(store: StateStore): Boolean =
    isBridgeProjectActive(store) &&
      (readBool(store, "hasModel", false) || readStr(store, "reopenBridgeTitle", "").trim().isEmpty())

  private fun handleCreateOpenPicked(store: StateStore, files: List<PickedFile>) {
    val wasEmpty = synchronized(createLock) { createOpenEntries.isEmpty() }
    if (wasEmpty && files.size == 1) {
      val lower = files[0].name.lowercase(Locale.US)
      if (lower.endsWith(".glb") || lower.endsWith(".js") || lower.endsWith(".mjs")) {
        if (handlePickedFiles(store, files, forceLocal = !isCreateOpenUsingBridge(store))) {
          postState(store) { it.setState("createModalOpen", "false") }
        }
        return
      }
    }
    synchronized(createLock) {
      for (f in files) {
        val name = f.name.ifEmpty { "file" }
        val idx = createOpenEntries.indexOfFirst { it.name.equals(name, ignoreCase = true) }
        val rec = QueuedCreateEntry("co_${createEntrySeq.getAndIncrement()}", name, f.uri, f)
        if (idx >= 0) createOpenEntries[idx] = rec else createOpenEntries.add(rec)
      }
    }
    syncCreateOpenUi(store)
  }

  private fun syncCreateOpenUi(store: StateStore) {
    val snapshot = synchronized(createLock) { createOpenEntries.toList() }
    val models = snapshot.filter { it.name.lowercase(Locale.US).let { l -> l.endsWith(".glb") || l.endsWith(".gltf") } }
    val scripts = snapshot.filter { it.name.lowercase(Locale.US).let { l -> l.endsWith(".js") || l.endsWith(".mjs") } }
    val primaryName = models.lastOrNull()?.name ?: pickPrimaryJsName(store, scripts.map { it.picked })?.name
    val arr = JSONArray()
    synchronized(createLock) {
      for (e in createOpenEntries) {
        e.isEntry = primaryName != null && e.name == primaryName && createOpenEntries.size > 1
        arr.put(JSONObject().put("id", e.id).put("name", e.name).put("sizeLabel", "").put("isEntry", e.isEntry))
      }
    }
    val notice =
      when {
        scripts.size > 1 && !isCreateOpenUsingBridge(store) ->
          "Single .js compiles locally; multi-file .js imports require a connected local Bridge."
        models.isEmpty() && scripts.isEmpty() && snapshot.isNotEmpty() ->
          "Add a .glb, .gltf, or .js file as the scene entry."
        else -> ""
      }
    postState(store) { s ->
      s.setState("createQueuedFiles", arr.toString())
      s.setState("createOpenNotice", notice)
    }
  }

  private fun queueCreateMediaFiles(store: StateStore, files: List<PickedFile>) {
    io.execute {
      val sized = files.map { it to queryUriSizeBytes(it.uri) }
      synchronized(createLock) {
        for ((f, sz) in sized) {
          val name = f.name.ifEmpty { "file" }
          val isPdf = name.lowercase(Locale.US).endsWith(".pdf")
          val idx = createMediaEntries.indexOfFirst { it.name.equals(name, ignoreCase = true) }
          val rec = QueuedCreateEntry("cm_${createEntrySeq.getAndIncrement()}", name, f.uri, f, isPdf = isPdf, sizeBytes = sz)
          if (idx >= 0) createMediaEntries[idx] = rec else createMediaEntries.add(rec)
        }
      }
      syncCreateMediaUi(store)
    }
  }

  private fun syncCreateMediaUi(store: StateStore) {
    val arr = JSONArray()
    synchronized(createLock) {
      for (e in createMediaEntries) {
        val szLabel = if (e.sizeBytes > 0L) formatBytes(e.sizeBytes) else ""
        arr.put(JSONObject().put("id", e.id).put("name", e.name).put("sizeLabel", szLabel).put("isPdf", e.isPdf))
      }
    }
    postState(store) { s ->
      s.setState("createMediaFiles", arr.toString())
      syncCreateMediaCapability(s)
    }
  }

  private fun syncCreateMediaCapability(store: StateStore) {
    val connected = readBool(store, "bridgeConnected", false)
    val agent = readStr(store, "bridgeAgent", "")
    val bridgeHasRunner = connected && (bridgeCapabilities.contains("coding-agent") || agent.isNotEmpty())
    val mode = readStr(store, "backendMode", "bridge")
    val directReady = mode == "direct" && isDirectReady(store)
    val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    val (count, hasPdf, totalBytes) =
      synchronized(createLock) {
        Triple(createMediaEntries.size, createMediaEntries.any { it.isPdf }, createMediaEntries.sumOf { it.sizeBytes })
      }
    val mediaMode: String
    val hint: String
    val btnLabel: String
    val canSubmit: Boolean
    if (bridgeHasRunner) {
      mediaMode = "bridge"
      hint = ""
      btnLabel = "Build 3D Scene"
      canSubmit = count > 0
    } else if (directReady) {
      btnLabel = "Generate Draft"
      if (count == 0) {
        mediaMode = "direct-ok"
        hint = "Direct API supports up to $MAX_DIRECT_MEDIA_FILES images or PDFs (pages rasterized automatically for OpenAI/custom) with $DIRECT_MEDIA_VISUAL_TURNS visual refinement passes. For full MCP + GLB audit builds, connect a local Bridge."
        canSubmit = false
      } else if (count > MAX_DIRECT_MEDIA_FILES) {
        mediaMode = "direct-limit"
        hint = "Direct API supports up to $MAX_DIRECT_MEDIA_FILES files at once (currently $count). Remove extra files or connect a local Bridge."
        canSubmit = false
      } else if (totalBytes > MAX_DIRECT_MEDIA_TOTAL_BYTES) {
        mediaMode = "direct-limit"
        hint = "Direct API attachments exceed the 20 MB limit. Remove a file or connect a local Bridge."
        canSubmit = false
      } else {
        mediaMode = "direct-ok"
        hint =
          if (hasPdf && provider != "gemini" && provider != "anthropic") {
            "Uses Direct API (rasterizing up to $MAX_DIRECT_PDF_PAGES PDF pages per file + up to $DIRECT_MEDIA_VISUAL_TURNS visual refinement passes). For full MCP reconstruction, connect a local Bridge."
          } else {
            "Uses Direct API for a multi-pass draft (compile repair + up to $DIRECT_MEDIA_VISUAL_TURNS visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge."
          }
        canSubmit = true
      }
    } else {
      mediaMode = "offline"
      hint = "Connect a Direct API key (up to $MAX_DIRECT_MEDIA_FILES images/PDFs with visual refinement) or a local Bridge + AI runner (full MCP reconstruction)."
      btnLabel = "Build 3D Scene"
      canSubmit = false
    }
    store.setState("createMediaMode", mediaMode)
    store.setState("createMediaHint", hint)
    store.setState("createMediaBtnLabel", btnLabel)
    store.setState("createMediaCanSubmit", canSubmit.toString())
    val promptMode: String
    val promptHint: String
    val promptBtnLabel: String
    val promptCanSubmit: Boolean
    if (mode == "direct" && directReady) {
      promptMode = "direct-ok"
      promptHint = "Uses Direct API for a multi-pass 3D build (compile repair + up to $DIRECT_MEDIA_VISUAL_TURNS visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge."
      promptBtnLabel = "Generate 3D Scene"
      promptCanSubmit = true
    } else if (mode != "offline" && bridgeHasRunner) {
      promptMode = "bridge"
      promptHint = ""
      promptBtnLabel = "Build 3D Scene"
      promptCanSubmit = true
    } else {
      promptMode = "offline"
      promptHint = "Connect a Direct API key (multi-pass text-to-3D with visual refinement) or a local Bridge + AI runner (full MCP + GLB builds)."
      promptBtnLabel = "Generate 3D Scene"
      promptCanSubmit = false
    }
    store.setState("createPromptMode", promptMode)
    store.setState("createPromptHint", promptHint)
    store.setState("createPromptBtnLabel", promptBtnLabel)
    store.setState("createPromptCanSubmit", promptCanSubmit.toString())
  }

  private val snapshotStateKeys =
    listOf(
      "versions", "historyItems", "activeVersionId", "activeVersionLabel", "canUndo",
      "files", "refFiles", "sourceFiles", "exportsList", "extraExportsList",
      "primaryGlbExportUrl", "primaryGlbSizeLabel", "explicitLayersFromBridge",
      "layerNames", "hiddenLayerList", "hiddenLayersStr", "soloLayer", "layerFilter",
      "visibleLayerCount", "hiddenLayerCount", "layerRows", "layersOpen",
      "hasChecks", "checksSummary", "checksItems", "hasSolar", "hasWalkable",
      "hasBookmarks", "bookmarkNames", "navigation", "activeBookmark", "viewerBookmarkName",
      "cameraLensShift", "hiddenMeshList", "hiddenMeshesStr", "meshCount", "triCount",
    )

  private fun captureSceneSnapshot(store: StateStore): SceneSnapshot {
    val savedVers = synchronized(localVersions) { localVersions.toList() }
    val savedPatches = synchronized(activeLocalPatchJsons) { activeLocalPatchJsons.toList() }
    val savedQueued = synchronized(queuedReplayPatches) { queuedReplayPatches.toList() }
    val savedBridgePatches = synchronized(activeBridgePendingPatches) { activeBridgePendingPatches.toList() }
    val savedState = snapshotStateKeys.associateWith { readStr(store, it, "") }
    return SceneSnapshot(
      hasModel = readBool(store, "hasModel", false),
      modelUrl = readStr(store, "modelUrl", ""),
      inlineCode = readStr(store, "inlineCode", ""),
      entryFile = readStr(store, "entryFile", ""),
      modelFile = readStr(store, "modelFile", ""),
      modelBytesLabel = readStr(store, "modelBytesLabel", "0 B"),
      title = readStr(store, "title", "Three-Live Studio"),
      subtitle = readStr(store, "subtitle", ""),
      activeDemoId = readStr(store, "activeDemoId", ""),
      canShareLink = readBool(store, "canShareLink", false),
      compileMsLabel = readStr(store, "compileMsLabel", ""),
      loadedDemoId = loadedDemoId,
      loadedDemoSource = loadedDemoSource,
      modelConfigUrl = activeModelConfigUrl,
      localOverride = localOverrideSession.get(),
      savedLocalVersions = savedVers,
      savedLocalNextVersion = localNextVersion.get(),
      savedLocalPatchUndoDepth = localPatchUndoDepth.get(),
      savedActiveLocalBaseCode = activeLocalBaseCode,
      savedActiveLocalPatchJsons = savedPatches,
      savedQueuedReplayPatches = savedQueued,
      savedActiveBridgePendingPatches = savedBridgePatches,
      stateStrings = savedState,
    )
  }

  private fun restoreSceneSnapshot(s: StateStore, snap: SceneSnapshot) {
    loadedDemoId = snap.loadedDemoId
    loadedDemoSource = snap.loadedDemoSource
    activeModelConfigUrl = snap.modelConfigUrl
    localOverrideSession.set(snap.localOverride)
    activeSceneThreeLiveApplied = true
    synchronized(localVersions) {
      localVersions.clear()
      localVersions.addAll(snap.savedLocalVersions)
    }
    localNextVersion.set(snap.savedLocalNextVersion)
    localPatchUndoDepth.set(snap.savedLocalPatchUndoDepth)
    activeLocalBaseCode = snap.savedActiveLocalBaseCode
    synchronized(activeLocalPatchJsons) {
      activeLocalPatchJsons.clear()
      activeLocalPatchJsons.addAll(snap.savedActiveLocalPatchJsons)
    }
    synchronized(queuedReplayPatches) {
      queuedReplayPatches.clear()
      queuedReplayPatches.addAll(snap.savedQueuedReplayPatches)
    }
    synchronized(activeBridgePendingPatches) {
      activeBridgePendingPatches.clear()
      activeBridgePendingPatches.addAll(snap.savedActiveBridgePendingPatches)
    }
    for ((k, v) in snap.stateStrings) {
      s.setState(k, v)
    }
    s.setState("hasModel", snap.hasModel.toString())
    s.setState("modelUrl", snap.modelUrl)
    s.setState("inlineCode", snap.inlineCode)
    s.setState("entryFile", snap.entryFile)
    s.setState("modelFile", snap.modelFile)
    s.setState("modelBytesLabel", snap.modelBytesLabel)
    s.setState("title", snap.title)
    s.setState("subtitle", snap.subtitle)
    s.setState("activeDemoId", snap.activeDemoId)
    s.setState("canShareLink", snap.canShareLink.toString())
    s.setState("compileMsLabel", snap.compileMsLabel)
    s.setState("isLoadingModel", "false")
    updateBackendStatus(s)
  }

  private fun finishPendingCompile(pc: PendingCompile, reason: String?) {
    pc.timeoutTask?.let { mainHandler.removeCallbacks(it) }
    pc.directMediaWaiter?.let { (latch, slot) ->
      slot.set(reason)
      latch.countDown()
    }
  }

  private fun clearPendingCompile(
    expectedToken: Long = 0L,
    onlyKind: String? = null,
    reason: String? = "Cancelled",
  ): PendingCompile? {
    while (true) {
      val cur = pendingCompile.get() ?: return null
      if (expectedToken != 0L && cur.token != expectedToken) return null
      if (onlyKind != null && cur.kind != onlyKind) return null
      if (pendingCompile.compareAndSet(cur, null)) {
        finishPendingCompile(cur, reason)
        return cur
      }
    }
  }

  private fun beginPendingCompile(
    store: StateStore,
    kind: String,
    prev: SceneSnapshot,
    name: String,
    pushHistory: Boolean,
    nextCode: String = "",
    waiter: Pair<CountDownLatch, AtomicReference<String?>>? = null,
  ): Long {
    val token = pendingCompileSeq.incrementAndGet()
    val timeout = Runnable { handleSceneCompileError(store, "Timed out while loading $name", expectedToken = token) }
    val next = PendingCompile(kind, prev, name, pushHistory, nextCode, timeout, token, waiter)
    val displaced = pendingCompile.getAndSet(next)
    if (displaced != null) finishPendingCompile(displaced, "Cancelled")
    mainHandler.postDelayed(timeout, 20_000L)
    return token
  }

  private fun completePendingCompileOnMain(s: StateStore, elapsedLabel: String) {
    val pc = clearPendingCompile(reason = null) ?: return
    if (pc.kind == "paste" || pc.kind == "url") {
      s.setState("createPasteBusy", "false")
      s.setState("createUrlBusy", "false")
      s.setState("createError", "")
      s.setState("createModalOpen", "false")
      s.setState("isLoadingModel", "false")
      val msg =
        if (pc.kind == "paste") "Compiled ${pc.name}" + if (elapsedLabel.isNotEmpty()) " in $elapsedLabel" else ""
        else "Opened ${pc.name}"
      showToast(s, msg)
    } else if (pc.kind == "script") {
      if (pc.pushHistory && pc.nextCode.isNotEmpty()) {
        val baseName = pc.name.substringAfterLast('/')
        pushLocalVersion(s, "code", pc.nextCode, "Edited $baseName")
      }
      s.setState("scriptModalOriginal", pc.nextCode.ifEmpty { readStr(s, "scriptModalCode", "") })
      s.setState("scriptModalDiskChanged", "false")
      s.setState("scriptModalBusy", "false")
      s.setState("scriptModalError", "")
      s.setState("scriptModalOpen", "false")
      s.setState("isLoadingModel", "false")
      showToast(s, "Recompiled ${pc.name.substringAfterLast('/')}" + if (elapsedLabel.isNotEmpty()) " in $elapsedLabel" else "")
    }
  }

  private fun handleSceneCompileError(store: StateStore, message: String, expectedToken: Long = 0L) {
    val msg = message.ifBlank { "Scene error" }
    val pc = clearPendingCompile(expectedToken = expectedToken, reason = msg)
    if (expectedToken != 0L && pc == null) return
    scriptCompileStartedAt.set(0L)
    if (pc?.kind == "direct-media") return
    postState(store) { s ->
      if (pc != null) {
        restoreSceneSnapshot(s, pc.prev)
        if (pc.kind == "paste" || pc.kind == "url") {
          s.setState("createPasteBusy", "false")
          s.setState("createUrlBusy", "false")
          s.setState("createError", msg)
          s.setState("createModalOpen", "true")
        } else if (pc.kind == "script") {
          s.setState("scriptModalBusy", "false")
          s.setState("scriptModalError", msg)
          s.setState("scriptModalOpen", "true")
        }
        return@postState
      }
      s.setState("isLoadingModel", "false")
      when {
        readBool(s, "scriptModalOpen", false) -> s.setState("scriptModalError", msg)
        readBool(s, "createModalOpen", false) -> s.setState("createError", msg)
        else -> showToast(s, "Scene error: $msg")
      }
    }
  }

  private fun closeCreateDialog(store: StateStore) {
    sampleAduReqGen.incrementAndGet()
    val cur = pendingCompile.get()
    val restore = if (cur != null && (cur.kind == "paste" || cur.kind == "url")) clearPendingCompile(expectedToken = cur.token)?.prev else null
    synchronized(createLock) { createMediaEntries.clear() }
    postState(store) { s ->
      if (restore != null) restoreSceneSnapshot(s, restore)
      s.setState("createModalOpen", "false")
      s.setState("createUrlBusy", "false")
      s.setState("createPasteBusy", "false")
      s.setState("createMediaFiles", "[]")
      s.setState("createMediaPrompt", "")
      s.setState("createMediaWorkflow", "general")
      s.setState("createMediaSampleBusy", "false")
      s.setState("createMediaBusy", "false")
      s.setState("createPromptText", "")
      s.setState("createPromptWorkflow", "general")
      s.setState("createPromptBusy", "false")
      s.setState("createError", "")
    }
  }

  private fun closeScriptModal(store: StateStore) {
    val cur = pendingCompile.get()
    val restore = if (cur != null && cur.kind == "script") clearPendingCompile()?.prev else null
    postState(store) { s ->
      if (restore != null) restoreSceneSnapshot(s, restore)
      s.setState("scriptModalOpen", "false")
      s.setState("scriptModalBusy", "false")
      s.setState("scriptModalError", "")
      s.setState("scriptModalDiskChanged", "false")
    }
  }

  private fun inflateRaw(input: ByteArray, maxBytes: Int = MAX_LINK_SCRIPT_BYTES): ByteArray {
    val inflater = Inflater(true)
    return try {
      inflater.setInput(input)
      val out = ByteArrayOutputStream()
      val buf = ByteArray(4096)
      while (!inflater.finished()) {
        val n = inflater.inflate(buf)
        if (n == 0) {
          if (inflater.needsInput() || inflater.needsDictionary()) {
            error("Truncated or invalid shared scene link")
          }
        } else {
          if (out.size() + n > maxBytes) {
            error("Shared scene link exceeds size limit")
          }
          out.write(buf, 0, n)
        }
      }
      out.toByteArray()
    } finally {
      inflater.end()
    }
  }

  private fun openSceneFromUrl(store: StateStore, raw: String) {
    val gen = urlLoadGen.incrementAndGet()
    runCatching {
        val hashIdx = raw.indexOf('#')
        if (hashIdx >= 0) {
          val frag = raw.substring(hashIdx + 1)
          for (part in frag.split('&')) {
            val eq = part.indexOf('=')
            if (eq <= 0) continue
            val k = part.substring(0, eq)
            val v = URLDecoder.decode(part.substring(eq + 1), "UTF-8")
            if (k == "s" && v.isNotEmpty()) {
              if (v.length > MAX_LINK_PAYLOAD_CHARS) error("Shared scene link is too large")
              val decodedBytes =
                if (v.startsWith("z:")) inflateRaw(Base64.decode(v.substring(2), Base64.URL_SAFE), MAX_LINK_SCRIPT_BYTES)
                else if (v.startsWith("b:")) {
                  val b = Base64.decode(v.substring(2), Base64.URL_SAFE)
                  if (b.size > MAX_LINK_SCRIPT_BYTES) error("Shared scene link exceeds size limit")
                  b
                }
                else error("Unsupported scene link encoding")
              val code = String(decodedBytes, StandardCharsets.UTF_8)
              val prevSnap = captureSceneSnapshot(store)
              localOverrideSession.set(true)
              beginPendingCompile(store, "url", prevSnap, "shared.js", false)
              openLocalScriptFile(store, "shared.js", code, "Shared link", silentLoading = true)
              return
            }
            if (k == "p" && v.isNotEmpty()) {
              val ok = loadDemoById(store, v)
              postState(store) { s ->
                s.setState("createUrlBusy", "false")
                if (ok) {
                  s.setState("createModalOpen", "false")
                } else {
                  s.setState("createError", "Unknown demo \"$v\"")
                }
              }
              return
            }
          }
        }
        val outerUri = Uri.parse(raw)
        val queryDemo = outerUri.getQueryParameter("demo")?.trim().orEmpty()
        val queryModel = outerUri.getQueryParameter("model")?.trim().orEmpty()
        val explicitConfig = outerUri.getQueryParameter("config")?.trim().orEmpty()
        if (queryModel.isEmpty() && queryDemo.isNotEmpty()) {
          val ok = loadDemoById(store, queryDemo)
          postState(store) { s ->
            s.setState("createUrlBusy", "false")
            if (ok) {
              s.setState("createModalOpen", "false")
            } else {
              s.setState("createError", "Unknown demo \"$queryDemo\"")
            }
          }
          return
        }
        val targetRaw = if (queryModel.isNotEmpty()) queryModel else raw
        val uri = Uri.parse(targetRaw)
        val scheme = (uri.scheme ?: "").lowercase(Locale.US)
        if (scheme != "https" && !(scheme == "http" && isLoopbackUrl(targetRaw))) {
          error("URL must use https:// or http://localhost")
        }
        val path = uri.path ?: ""
        val lower = path.lowercase(Locale.US)
        val name = path.substringAfterLast('/').ifBlank { "model.glb" }
        when {
          lower.endsWith(".gltf") -> {
            error("Direct .gltf URLs aren't supported on Android yet — use .glb or connect a local Bridge.")
          }
          lower.endsWith(".glb") -> {
            val sidecar = fetchModelSidecarConfig(targetRaw, explicitConfig)
            if (gen != urlLoadGen.get()) return
            val glbDefaults = readGlbThreeLiveFromUrl(targetRaw)
            if (gen != urlLoadGen.get()) return
            val mergedConfig = mergeSidecarOverGlbDefaults(glbDefaults, sidecar)
            val prevSnap = captureSceneSnapshot(store)
            localOverrideSession.set(true)
            beginPendingCompile(store, "url", prevSnap, name, false)
            openLocalModelFile(store, targetRaw, name, "", silentLoading = true, sidecar = mergedConfig, configUrl = explicitConfig)
          }
          lower.endsWith(".js") || lower.endsWith(".mjs") -> {
            val (code, body) = httpRequest("GET", targetRaw)
            if (code !in 200..299) error("HTTP $code")
            val sidecar = fetchModelSidecarConfig(targetRaw, explicitConfig)
            if (gen != urlLoadGen.get()) return
            val prevSnap = captureSceneSnapshot(store)
            localOverrideSession.set(true)
            beginPendingCompile(store, "url", prevSnap, name, false)
            openLocalScriptFile(store, name, body, "URL scene", silentLoading = true, sidecar = sidecar)
          }
          else -> error("Unsupported URL (expected .glb or .js)")
        }
      }
      .onFailure { err ->
        clearPendingCompile()
        postState(store) { s ->
          s.setState("createUrlBusy", "false")
          s.setState("createError", err.message ?: err.toString())
        }
      }
  }

  private fun compilePastedScript(store: StateStore, filename: String, code: String) {
    if (isBridgeProjectActive(store) && readStr(store, "createModalIntent", "create") == "replace") {
      val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
      val body = JSONObject().put("path", filename).put("content", code).put("rebuild", true).put("summary", "Pasted $filename")
      runCatching {
          val (status, text) = httpRequest("POST", apiUrl(base, "/project/files"), mapOf("Content-Type" to "application/json"), body.toString().toByteArray(StandardCharsets.UTF_8))
          val json = runCatching { JSONObject(text) }.getOrNull()
          if (status !in 200..299) error(json?.optString("error")?.takeIf { it.isNotBlank() } ?: "HTTP $status")
          json?.optJSONObject("project")?.let { applyProject(store, it, base, preserveView = false) }
          postState(store) { s ->
            s.setState("createPasteBusy", "false")
            s.setState("createModalOpen", "false")
          }
          showToast(store, "Saved & compiled $filename")
        }
        .onFailure { err ->
          postState(store) { s ->
            s.setState("createPasteBusy", "false")
            s.setState("createError", err.message ?: err.toString())
          }
        }
      return
    }
    val prevSnap = captureSceneSnapshot(store)
    localOverrideSession.set(true)
    beginPendingCompile(store, "paste", prevSnap, filename, false)
    openLocalScriptFile(store, filename, code, "Pasted script", silentLoading = true)
  }

  private fun submitCreateFromMedia(store: StateStore, userPrompt: String) {
    if (!submitCreateMediaInFlight.compareAndSet(false, true)) return
    var nextAction: (() -> Unit)? = null
    try {
      if (readBool(store, "createMediaSampleBusy", false)) return
      if (readBool(store, "isEditing", false)) {
        postState(store) { it.setState("createError", "An AI build or edit is already running. Wait for it to finish first.") }
        return
      }
      val items = synchronized(createLock) { createMediaEntries.toList() }
      if (items.isEmpty()) return
      val connected = readBool(store, "bridgeConnected", false)
      val agent = readStr(store, "bridgeAgent", "")
      val bridgeHasRunner = connected && (bridgeCapabilities.contains("coding-agent") || agent.isNotEmpty())
      val backendMode = readStr(store, "backendMode", "bridge")
      val directReady = backendMode == "direct" && isDirectReady(store)
      val knownTotal = items.sumOf { it.sizeBytes }
      val workflow = if (readStr(store, "createMediaWorkflow", "general") == "architecture") "architecture" else "general"
      val mode =
        when {
          bridgeHasRunner -> "bridge"
          directReady && items.size <= MAX_DIRECT_MEDIA_FILES && knownTotal <= MAX_DIRECT_MEDIA_TOTAL_BYTES -> "direct-ok"
          else -> "offline"
        }
      if (mode == "offline") return
      sampleAduReqGen.incrementAndGet()
      postState(store) { s ->
        syncCreateMediaCapability(s)
        s.setState("createMediaSampleBusy", "false")
        s.setState("createMediaBusy", "true")
        s.setState("createError", "")
      }
      runCatching {
          if (mode == "bridge") {
            val picked = items.map { it.picked }
            val ok = handlePickedFiles(store, picked, forceBridge = true, forceKind = "reference", skipRebuild = true, skipApplyProject = true)
            if (!ok) error("Failed to upload reference files")
            val names = items.joinToString(", ") { "references/${it.name}" }
            val archNote =
              if (workflow == "architecture") {
                "\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks)."
              } else ""
            val fullPrompt =
              "Construct a 3D Three-Live scene from the uploaded reference file(s): $names. " +
                "Use the available MCP/validation tools to inspect and verify geometry and proportions." +
                archNote +
                if (userPrompt.isNotEmpty()) "\n\nUser instructions: $userPrompt" else ""
            synchronized(createLock) { createMediaEntries.clear() }
            localOverrideSession.set(false)
            loadedDemoId = ""
            loadedDemoSource = ""
            postState(store) { s ->
              s.setState("activeDemoId", "")
              s.setState("createMediaFiles", "[]")
              s.setState("createMediaPrompt", "")
              s.setState("createMediaWorkflow", "general")
              s.setState("createMediaBusy", "false")
              s.setState("createModalOpen", "false")
              s.setState("drawerOpen", "true")
              s.setState("activeTab", "edit")
            }
            nextAction = { runBridgeEdit(store, fullPrompt, JSONArray(), "full") }
            return@runCatching
          }
          if (mode == "direct-ok") {
            val loaded = mutableListOf<DirectMediaItem>()
            var totalBytes = 0L
            for (it in items) {
              val remaining = MAX_DIRECT_MEDIA_TOTAL_BYTES - totalBytes
              val bytes = readUriBytes(it.uri, maxBytes = remaining)
              if (bytes.isEmpty()) error("File ${it.name} is empty.")
              totalBytes += bytes.size.toLong()
              loaded.add(DirectMediaItem(it.name, bytes, it.isPdf))
            }
            val isSampleAdu = items.all { it.isSampleAdu }
            val job = DirectMediaJob(loaded, workflow, isSampleAdu)
            pendingDirectImageName = ""
            pendingDirectImageBytes = null
            pendingDirectMediaJob.set(null)
            val badge = if (items.size == 1) items[0].name else "${items.size} files"
            val fallbackPrompt =
              if (workflow == "architecture") (if (isSampleAdu) SAMPLE_ADU_PROMPT else DEFAULT_ARCH_PROMPT)
              else "Build a detailed 3D scene matching ${if (items.size == 1) "this reference image." else "these reference files."}"
            synchronized(createLock) { createMediaEntries.clear() }
            postState(store) { s ->
              s.setState("directPendingImage", badge)
              s.setState("createMediaFiles", "[]")
              s.setState("createMediaPrompt", "")
              s.setState("createMediaWorkflow", "general")
              s.setState("createMediaBusy", "false")
              s.setState("createModalOpen", "false")
              s.setState("drawerOpen", "true")
              s.setState("activeTab", "edit")
            }
            nextAction = { runDirectEdit(store, userPrompt.ifEmpty { fallbackPrompt }, JSONArray(), "full", mediaJobOverride = job) }
            return@runCatching
          }
          error("Configure a Direct API key or connect a local Bridge first.")
        }
        .onFailure { err ->
          postState(store) { s ->
            s.setState("createMediaBusy", "false")
            s.setState("createError", err.message ?: err.toString())
          }
        }
    } finally {
      submitCreateMediaInFlight.set(false)
    }
    nextAction?.invoke()
  }

  private fun submitCreateFromPrompt(store: StateStore, userPrompt: String) {
    if (!submitCreatePromptInFlight.compareAndSet(false, true)) return
    var nextAction: (() -> Unit)? = null
    try {
      if (readBool(store, "isEditing", false)) {
        postState(store) { it.setState("createError", "An AI build or edit is already running. Wait for it to finish first.") }
        return
      }
      val trimmed = userPrompt.trim()
      if (trimmed.isEmpty()) {
        postState(store) { it.setState("createError", "Describe the 3D scene you want to generate first.") }
        return
      }
      val connected = readBool(store, "bridgeConnected", false)
      val agent = readStr(store, "bridgeAgent", "")
      val bridgeHasRunner = connected && (bridgeCapabilities.contains("coding-agent") || agent.isNotEmpty())
      val backendMode = readStr(store, "backendMode", "bridge")
      val directReady = backendMode == "direct" && isDirectReady(store)
      val workflow = if (readStr(store, "createPromptWorkflow", "general") == "architecture") "architecture" else "general"
      val mode =
        when {
          backendMode == "direct" && directReady -> "direct-ok"
          backendMode != "offline" && bridgeHasRunner -> "bridge"
          else -> "offline"
        }
      if (mode == "offline") {
        postState(store) { s ->
          syncCreateMediaCapability(s)
          s.setState("createError", "Configure a Direct API key or connect a local Bridge first.")
        }
        return
      }
      postState(store) { s ->
        syncCreateMediaCapability(s)
        s.setState("createPromptText", trimmed)
        s.setState("createPromptBusy", "true")
        s.setState("createError", "")
      }
      runCatching {
          if (mode == "bridge") {
            val archNote =
              if (workflow == "architecture") {
                "\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks)."
              } else ""
            val fullPrompt =
              "Create a new 3D Three-Live scene from scratch matching the prompt below. Replace the active scene entry cleanly and use the available MCP/validation tools to inspect and verify geometry, proportions, and lighting." +
                archNote +
                "\n\nPrompt: $trimmed"
            localOverrideSession.set(false)
            loadedDemoId = ""
            loadedDemoSource = ""
            postState(store) { s ->
              s.setState("activeDemoId", "")
              s.setState("createPromptText", "")
              s.setState("createPromptWorkflow", "general")
              s.setState("createPromptBusy", "false")
              s.setState("createModalOpen", "false")
              s.setState("drawerOpen", "true")
              s.setState("activeTab", "edit")
            }
            nextAction = { runBridgeEdit(store, fullPrompt, JSONArray(), "full") }
            return@runCatching
          }
          if (mode == "direct-ok") {
            val job = DirectMediaJob(items = emptyList(), workflow = workflow, isSampleAdu = false, isPromptOnly = true)
            pendingDirectImageName = ""
            pendingDirectImageBytes = null
            pendingDirectMediaJob.set(null)
            postState(store) { s ->
              s.setState("directPendingImage", "")
              s.setState("createPromptText", "")
              s.setState("createPromptWorkflow", "general")
              s.setState("createPromptBusy", "false")
              s.setState("createModalOpen", "false")
              s.setState("drawerOpen", "true")
              s.setState("activeTab", "edit")
            }
            nextAction = { runDirectEdit(store, trimmed, JSONArray(), "full", mediaJobOverride = job) }
            return@runCatching
          }
          error("Configure a Direct API key or connect a local Bridge first.")
        }
        .onFailure { err ->
          postState(store) { s ->
            s.setState("createPromptBusy", "false")
            s.setState("createError", err.message ?: err.toString())
          }
        }
    } finally {
      submitCreatePromptInFlight.set(false)
    }
    nextAction?.invoke()
  }

  private fun callDirectVisionLlm(store: StateStore, systemPrompt: String, userPrompt: String, imageBase64: String, mimeType: String): String =
    callDirectMultimodalLlm(store, systemPrompt, listOf(DirectMediaTurn("user", userPrompt, listOf(DirectMediaPart(mimeType, imageBase64)))))

  private fun resolveGeminiModelEndpoint(store: StateStore, modelOverride: String, allowDirectEndpoint: Boolean): String {
    val rawModel = modelOverride.trim().ifEmpty { providerDefaults.getValue("gemini").model }
    val model = rawModel.replaceFirst(Regex("^models/", RegexOption.IGNORE_CASE), "")
    val encModel = Uri.encode(model)
    val custom = if (allowDirectEndpoint) readStr(store, "directEndpoint", "").trim() else ""
    if (Regex(":generateContent(?:\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(custom)) {
      return if (modelOverride.trim().isNotEmpty()) {
        custom.replace(
          Regex("/models/[^/?:]+:generateContent", RegexOption.IGNORE_CASE),
          Regex.escapeReplacement("/models/$encModel:generateContent"),
        )
      } else custom
    }
    if (custom.isNotEmpty()) {
      val resolved = runCatching {
        val u = URL(custom)
        val port = if (u.port > 0) ":${u.port}" else ""
        val origin = "${u.protocol}://${u.host}$port"
        var prefix = (u.path ?: "").trimEnd('/')
        val v1Idx = Regex("/v1beta(?:/|$)", RegexOption.IGNORE_CASE).find(prefix)?.range?.first ?: -1
        val oaIdx = Regex("/openai(?:/|$)", RegexOption.IGNORE_CASE).find(prefix)?.range?.first ?: -1
        prefix =
          when {
            v1Idx >= 0 -> prefix.substring(0, v1Idx)
            oaIdx >= 0 -> prefix.substring(0, oaIdx)
            else -> prefix.replace(Regex("/chat/completions$", RegexOption.IGNORE_CASE), "")
          }
        "$origin$prefix/v1beta/models/$encModel:generateContent"
      }.getOrNull()
      if (resolved != null) return resolved
    }
    return "https://generativelanguage.googleapis.com/v1beta/models/$encModel:generateContent"
  }

  private fun callDirectMultimodalLlm(store: StateStore, systemPrompt: String, turns: List<DirectMediaTurn>): String {
    val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
    val endpoint = readStr(store, "directEndpoint", "").trim().ifEmpty { def.endpoint }
    val model = readStr(store, "directModel", "").trim().ifEmpty { def.model }
    val key = readStr(store, "directApiKey", "").trim()
    if (provider == "gemini") {
      if (key.isEmpty()) error("Gemini API key required")
      val url = resolveGeminiModelEndpoint(store, model, allowDirectEndpoint = true)
      if (!isAllowedDirectEndpoint(url)) error("Endpoint must be https:// or http://localhost")
      val contents = JSONArray()
      for (t in turns) {
        val parts = JSONArray()
        for (p in t.parts) {
          parts.put(JSONObject().put("inlineData", JSONObject().put("mimeType", p.mimeType).put("data", p.base64)))
        }
        if (t.text.isNotEmpty()) parts.put(JSONObject().put("text", t.text))
        if (parts.length() > 0) {
          contents.put(JSONObject().put("role", if (t.role == "assistant") "model" else "user").put("parts", parts))
        }
      }
      val body =
        JSONObject()
          .put("systemInstruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", systemPrompt))))
          .put("contents", contents)
          .put("generationConfig", JSONObject().put("temperature", 0.2))
      val headers = mapOf("Content-Type" to "application/json", "x-goog-api-key" to key)
      val (code, text) = httpRequest("POST", url, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
      if (code !in 200..299) error("Gemini HTTP $code: ${text.take(240)}")
      val root = JSONObject(text)
      val blockReason = root.optJSONObject("promptFeedback")?.optString("blockReason", "").orEmpty()
      if (blockReason.isNotEmpty() && blockReason != "BLOCK_REASON_UNSPECIFIED") {
        error("Gemini blocked the request ($blockReason).")
      }
      val cands = root.optJSONArray("candidates") ?: JSONArray()
      val firstCand = cands.optJSONObject(0)
      val finishReason = firstCand?.optString("finishReason", "").orEmpty()
      if (finishReason in setOf("SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII")) {
        error("Gemini stopped generating ($finishReason).")
      }
      val outParts = firstCand?.optJSONObject("content")?.optJSONArray("parts") ?: JSONArray()
      val outText = buildString {
        for (i in 0 until outParts.length()) {
          val p = outParts.optJSONObject(i) ?: continue
          if (!p.optBoolean("thought", false)) append(p.optString("text", ""))
        }
      }
      if (outText.isBlank() && finishReason == "MAX_TOKENS") {
        error("Gemini hit the output token limit before producing code.")
      }
      return outText
    }
    if (!isAllowedDirectEndpoint(endpoint)) error("Endpoint must be https:// or http://localhost")
    if (provider == "anthropic") {
      val headers = mutableMapOf("Content-Type" to "application/json", "anthropic-version" to "2023-06-01")
      if (key.isNotEmpty()) headers["x-api-key"] = key
      val messages = JSONArray()
      for (t in turns) {
        val content = JSONArray()
        for (p in t.parts) {
          val blockType = if (p.mimeType == "application/pdf") "document" else "image"
          content.put(
            JSONObject()
              .put("type", blockType)
              .put("source", JSONObject().put("type", "base64").put("media_type", p.mimeType).put("data", p.base64))
          )
        }
        if (t.text.isNotEmpty()) content.put(JSONObject().put("type", "text").put("text", t.text))
        messages.put(JSONObject().put("role", if (t.role == "assistant") "assistant" else "user").put("content", content))
      }
      val resolvedModel = model.ifEmpty { "claude-sonnet-4-20250514" }
      val body =
        JSONObject()
          .put("model", resolvedModel)
          .put("max_tokens", resolveAnthropicMaxTokens(resolvedModel))
          .put("system", systemPrompt)
          .put("messages", messages)
      val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
      if (code !in 200..299) error("Anthropic HTTP $code: ${text.take(240)}")
      val arr = JSONObject(text).optJSONArray("content") ?: JSONArray()
      return buildString {
        for (i in 0 until arr.length()) {
          val b = arr.optJSONObject(i) ?: continue
          if (b.optString("type") == "text") append(b.optString("text"))
        }
      }
    }
    val headers = mutableMapOf("Content-Type" to "application/json")
    if (key.isNotEmpty()) headers["Authorization"] = "Bearer $key"
    val messages = JSONArray().put(JSONObject().put("role", "system").put("content", systemPrompt))
    for (t in turns) {
      val role = if (t.role == "assistant") "assistant" else "user"
      if (t.parts.isEmpty()) {
        messages.put(JSONObject().put("role", role).put("content", t.text))
      } else {
        val content = JSONArray()
        if (t.text.isNotEmpty()) content.put(JSONObject().put("type", "text").put("text", t.text))
        for (p in t.parts) {
          content.put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", "data:${p.mimeType};base64,${p.base64}")))
        }
        messages.put(JSONObject().put("role", role).put("content", content))
      }
    }
    val body = JSONObject().put("temperature", 0.2).put("stream", false).put("messages", messages)
    if (model.isNotEmpty()) body.put("model", model)
    val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
    if (code !in 200..299) error("LLM HTTP $code: ${text.take(240)}")
    val choices = JSONObject(text).optJSONArray("choices")
    return choices?.optJSONObject(0)?.optJSONObject("message")?.optString("content", "") ?: ""
  }

  private fun fetchBridgeScriptIntoModal(store: StateStore, relPath: String, reload: Boolean) {
    val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    val enc = relPath.replace("\\", "/").split("/").joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
    runCatching {
        val (status, text) = httpRequest("GET", apiUrl(base, "/files/$enc"))
        if (status !in 200..299) error("HTTP $status")
        postState(store) { s ->
          s.setState("scriptModalCode", text)
          s.setState("scriptModalOriginal", text)
          s.setState("scriptModalDiskChanged", "false")
          s.setState("scriptModalLoading", "false")
        }
      }
      .onFailure { err ->
        postState(store) { s ->
          if (!reload) {
            s.setState("scriptModalCode", "")
            s.setState("scriptModalOriginal", "")
          }
          s.setState("scriptModalLoading", "false")
          s.setState("scriptModalError", (if (reload) "Reload failed: " else "Failed to load $relPath: ") + (err.message ?: err))
        }
      }
  }

  private fun notifyScriptModalDiskChange(store: StateStore, base: String) {
    val target = readStr(store, "scriptModalPath", "").ifEmpty { readStr(store, "entryFile", "") }
    if (target.isEmpty()) return
    val enc = target.replace("\\", "/").split("/").joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
    val (status, text) = runCatching { httpRequest("GET", apiUrl(base, "/files/$enc")) }.getOrNull() ?: return
    if (status !in 200..299) return
    postState(store) { s ->
      if (!readBool(s, "scriptModalOpen", false)) return@postState
      val orig = readStr(s, "scriptModalOriginal", "")
      val cur = readStr(s, "scriptModalCode", "")
      if (text == orig) return@postState
      if (cur == orig) {
        s.setState("scriptModalCode", text)
        s.setState("scriptModalOriginal", text)
        s.setState("scriptModalDiskChanged", "false")
      } else {
        s.setState("scriptModalDiskChanged", "true")
      }
    }
  }

  private fun recompileScript(store: StateStore, target: String, code: String) {
    val baseName = target.substringAfterLast('/')
    if (isBridgeProjectActive(store)) {
      val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
      val entry = readStr(store, "entryFile", "").trim()
      val isEntry =
        if (entry.isNotEmpty()) entry.replace("\\", "/") == target.replace("\\", "/")
        else readStr(store, "modelFile", "").trim().isEmpty()
      val body = JSONObject().put("path", target).put("content", code).put("activate", isEntry).put("rebuild", true).put("summary", "Edited $baseName")
      runCatching {
          val (status, text) = httpRequest("POST", apiUrl(base, "/project/files"), mapOf("Content-Type" to "application/json"), body.toString().toByteArray(StandardCharsets.UTF_8))
          val json = runCatching { JSONObject(text) }.getOrNull()
          if (status !in 200..299) error(json?.optString("error")?.takeIf { it.isNotBlank() } ?: "HTTP $status")
          json?.optJSONObject("project")?.let { applyProject(store, it, base, preserveView = true) }
          postState(store) { s ->
            s.setState("scriptModalOriginal", code)
            s.setState("scriptModalDiskChanged", "false")
            s.setState("scriptModalBusy", "false")
            s.setState("scriptModalOpen", "false")
          }
          showToast(store, "Saved & recompiled $baseName")
        }
        .onFailure { err ->
          postState(store) { s ->
            s.setState("scriptModalBusy", "false")
            s.setState("scriptModalError", err.message ?: err.toString())
          }
        }
      return
    }
    val prev = captureSceneSnapshot(store)
    beginPendingCompile(store, "script", prev, target, true, code)
    scriptCompileStartedAt.set(System.currentTimeMillis())
    val same = readStr(store, "inlineCode", "") == code
    postState(store) { s ->
      s.setState("modelUrl", "")
      s.setState("inlineCode", if (same) "" else code)
      s.setState("entryFile", target)
      s.setState("modelFile", "")
      s.setState("canShareLink", "true")
    }
    if (same) {
      mainHandler.postDelayed({ postState(store) { it.setState("inlineCode", code) } }, 16L)
    }
  }

  private fun exportCurrentScript(store: StateStore, entry: String) {
    var code = readStr(store, "inlineCode", "")
    if (code.isBlank() && isBridgeProjectActive(store) && entry.isNotBlank()) {
      val base = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
      val enc = entry.replace("\\", "/").split("/").joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
      val (status, text) = runCatching { httpRequest("GET", apiUrl(base, "/files/$enc")) }.getOrNull() ?: (0 to "")
      if (status in 200..299) code = text
    }
    if (code.isBlank()) {
      showToast(store, "No scene script available")
      return
    }
    shareTextScript(store, code, entry.substringAfterLast('/').ifBlank { "scene.js" })
  }

  private fun shareTextScript(store: StateStore, code: String, filename: String) {
    runCatching {
        val shareDir = File(appContext.cacheDir, "studio_scripts").apply { mkdirs() }
        val shareFile = File(shareDir, filename)
        shareFile.writeBytes(code.toByteArray(StandardCharsets.UTF_8))
        val shareUri =
          runCatching {
              val fpClass = Class.forName("androidx.core.content.FileProvider")
              val getUri =
                fpClass.getMethod("getUriForFile", Context::class.java, String::class.java, File::class.java)
              getUri.invoke(null, appContext, "${appContext.packageName}.fileprovider", shareFile) as? Uri
            }
            .getOrNull()
        mainHandler.post {
          val send =
            if (shareUri != null) {
              Intent(Intent.ACTION_SEND).apply {
                type = "text/javascript"
                putExtra(Intent.EXTRA_STREAM, shareUri)
                putExtra(Intent.EXTRA_SUBJECT, filename)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
              }
            } else {
              Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, filename)
                putExtra(Intent.EXTRA_TEXT, code)
              }
            }
          val chooser = Intent.createChooser(send, "Export $filename").apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }
          appContext.startActivity(chooser)
        }
      }
      .onFailure { copyToClipboard(store, code, "Copied $filename to clipboard") }
  }

  private fun performSharePhoto(store: StateStore, useReal: Boolean, bytes: ByteArray) {
    val variantTag = if (useReal) (if (readStr(store, "photoRenderSource", "") == "cycles") "cycles" else "photoreal") else "3d"
    val filename = formatPhotoFilename(readStr(store, "title", "scene"), variantTag)
    val title = readStr(store, "title", "Three-Live Studio")
    io.execute {
      runCatching {
          val shareUri = resolveShareablePhotoUri(filename, bytes) ?: error("Could not prepare share URI")
          mainHandler.post {
            runCatching {
                val send =
                  Intent(Intent.ACTION_SEND).apply {
                    type = "image/png"
                    putExtra(Intent.EXTRA_STREAM, shareUri)
                    putExtra(Intent.EXTRA_SUBJECT, title)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                  }
                val chooser =
                  Intent.createChooser(send, "Share Photo").apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                  }
                appContext.startActivity(chooser)
              }
              .onFailure { e -> showToast(store, "Share failed: ${e.message ?: e}") }
          }
        }
        .onFailure { e -> showToast(store, "Share failed: ${e.message ?: e}") }
    }
  }

  private fun startPhotoCapture(store: StateStore, orientationOverride: String?, openOverlay: Boolean = true) {
    if (!readBool(store, "hasModel", false)) {
      showToast(store, "Open a model before capturing a photo")
      return
    }
    val orient = resolvePhotoOrientation(store, orientationOverride)
    val targetW = if (orient == "portrait") 1440 else 1920
    val targetH = if (orient == "portrait") 1920 else 1440
    photoCaptureGen.incrementAndGet()
    photoRenderGen.incrementAndGet()
    pendingPhotoOrientation.set(orient)
    photoRealBytes.set(null)
    val nextRev = nextPhotoCaptureRev(store)
    postState(store) { s ->
      updateBackendStatus(s)
      syncPhotoStageLayout(s, targetW, targetH)
      if (openOverlay) s.setState("photoOpen", "true")
      s.setState("photoBusy", "true")
      s.setState("photoRendering", "false")
      s.setState("photoError", "")
      s.setState("photoTweak", "")
      s.setState("photoViewMode", "3d")
      s.setState("photoSplitPct", "50")
      lastCapturedFovDeg = Double.NaN
      s.setState("photoRealDataUrl", "")
      s.setState("photoRenderSource", "")
      s.setState("photoPendingSource", "")
      s.setState("photoErrorSource", "")
      s.setState("photoOrientation", orient)
      s.setState("photoWidth", targetW.toString())
      s.setState("photoHeight", targetH.toString())
      s.setState("photoCanNativeShare", "true")
      s.setState("photoCaptureOptions", "{\"scale\":2,\"maxDimension\":2048}")
      s.setState("photoCaptureRevision", nextRev.toString())
    }
  }

  private fun cropBitmapToAspect(src: Bitmap, rawBytes: ByteArray, targetAspect: Double): Pair<Bitmap, ByteArray> {
    val sw = max(1, src.width)
    val sh = max(1, src.height)
    val srcAspect = sw.toDouble() / sh.toDouble()
    var cw = sw
    var ch = sh
    if (srcAspect > targetAspect) {
      cw = max(1, min(sw, (sh * targetAspect).roundToInt()))
    } else if (srcAspect < targetAspect) {
      ch = max(1, min(sh, (sw / targetAspect).roundToInt()))
    }
    if (cw > 2 && cw % 2 == 1) cw -= 1
    if (ch > 2 && ch % 2 == 1) ch -= 1
    if (cw == sw && ch == sh) return src to rawBytes
    val x = max(0, (sw - cw) / 2)
    val y = max(0, (sh - ch) / 2)
    val cropped = Bitmap.createBitmap(src, x, y, cw, ch)
    if (cropped !== src) src.recycle()
    val out = ByteArrayOutputStream()
    cropped.compress(Bitmap.CompressFormat.PNG, 100, out)
    return cropped to out.toByteArray()
  }

  private fun encodeScaledPng(bmp: Bitmap, maxEdge: Int): ByteArray {
    val w = max(1, bmp.width)
    val h = max(1, bmp.height)
    val largest = max(w, h)
    val target =
      if (largest > maxEdge) {
        val scale = maxEdge.toFloat() / largest.toFloat()
        Bitmap.createScaledBitmap(bmp, max(1, (w * scale).roundToInt()), max(1, (h * scale).roundToInt()), true)
      } else {
        bmp
      }
    val out = ByteArrayOutputStream()
    target.compress(Bitmap.CompressFormat.PNG, 100, out)
    if (target !== bmp) target.recycle()
    return out.toByteArray()
  }

  private fun resolveGeminiImageEndpoint(store: StateStore, creds: PhotoDirectCredentials): String {
    val model = creds.imageModel
    val custom = if (creds.allowDirectEndpoint) readStr(store, "directEndpoint", "").trim() else ""
    if (custom.contains(":generateContent", ignoreCase = true)) return custom
    if (custom.isNotEmpty()) {
      val origin = runCatching {
        val u = URL(custom)
        val port = if (u.port > 0) ":${u.port}" else ""
        "${u.protocol}://${u.host}$port"
      }.getOrNull()
      if (origin != null) {
        return "$origin/v1beta/models/${URLEncoder.encode(model, "UTF-8")}:generateContent"
      }
    }
    return "https://generativelanguage.googleapis.com/v1beta/models/${URLEncoder.encode(model, "UTF-8")}:generateContent"
  }

  private fun resolveOpenAiImageEditEndpoint(store: StateStore, creds: PhotoDirectCredentials): String {
    val custom = if (creds.allowDirectEndpoint) readStr(store, "directEndpoint", "").trim() else ""
    if (custom.contains("/images/edits", ignoreCase = true)) return custom
    if (custom.isNotEmpty()) {
      val origin = runCatching {
        val u = URL(custom)
        val port = if (u.port > 0) ":${u.port}" else ""
        "${u.protocol}://${u.host}$port"
      }.getOrNull()
      if (origin != null) return "$origin/v1/images/edits"
    }
    return "https://api.openai.com/v1/images/edits"
  }

  private fun callDirectGeminiPhotoreal(store: StateStore, uploadB64: String, fullPrompt: String): ByteArray {
    val creds = resolvePhotoDirectCredentials(store, "gemini")
    val key = creds.apiKey
    if (key.isEmpty()) error("Gemini API key required")
    val url = resolveGeminiImageEndpoint(store, creds)
    if (!isAllowedDirectEndpoint(url)) error("Endpoint must be https:// or http://localhost")
    val parts =
      JSONArray()
        .put(JSONObject().put("text", fullPrompt))
        .put(JSONObject().put("inlineData", JSONObject().put("mimeType", "image/png").put("data", uploadB64)))
    val body =
      JSONObject()
        .put("contents", JSONArray().put(JSONObject().put("parts", parts)))
        .put("generationConfig", JSONObject().put("responseModalities", JSONArray().put("IMAGE").put("TEXT")))
        .toString()
        .toByteArray(StandardCharsets.UTF_8)
    val (code, text) =
      httpRequest("POST", url, mapOf("Content-Type" to "application/json", "x-goog-api-key" to key), body)
    val json = runCatching { JSONObject(text) }.getOrNull()
    if (code !in 200..299) {
      val msg = json?.optJSONObject("error")?.optString("message")?.ifEmpty { null } ?: text.take(240)
      error("Gemini HTTP $code: $msg")
    }
    val candidates = json?.optJSONArray("candidates") ?: JSONArray()
    for (i in 0 until candidates.length()) {
      val cParts = candidates.optJSONObject(i)?.optJSONObject("content")?.optJSONArray("parts") ?: continue
      for (j in 0 until cParts.length()) {
        val p = cParts.optJSONObject(j) ?: continue
        val inline = p.optJSONObject("inlineData") ?: p.optJSONObject("inline_data") ?: continue
        val data = inline.optString("data", "")
        if (data.isNotEmpty()) return Base64.decode(data, Base64.DEFAULT)
      }
    }
    error("Gemini returned no image data")
  }

  private fun callDirectOpenAiPhotoreal(store: StateStore, uploadB64: String, fullPrompt: String): ByteArray {
    val creds = resolvePhotoDirectCredentials(store, "openai")
    val key = creds.apiKey
    val model = creds.imageModel
    if (key.isEmpty()) error("OpenAI API key required")
    val url = resolveOpenAiImageEditEndpoint(store, creds)
    if (!isAllowedDirectEndpoint(url)) error("Endpoint must be https:// or http://localhost")
    val boundary = "----ThreeLivePhoto${System.currentTimeMillis()}"
    val imageBytes = Base64.decode(uploadB64, Base64.DEFAULT)
    val body =
      ByteArrayOutputStream().apply {
        fun writeField(name: String, value: String) {
          write("--$boundary\r\n".toByteArray(StandardCharsets.UTF_8))
          write("Content-Disposition: form-data; name=\"$name\"\r\n\r\n".toByteArray(StandardCharsets.UTF_8))
          write(value.toByteArray(StandardCharsets.UTF_8))
          write("\r\n".toByteArray(StandardCharsets.UTF_8))
        }
        writeField("model", model)
        writeField("prompt", fullPrompt)
        write("--$boundary\r\n".toByteArray(StandardCharsets.UTF_8))
        write("Content-Disposition: form-data; name=\"image\"; filename=\"scene.png\"\r\n".toByteArray(StandardCharsets.UTF_8))
        write("Content-Type: image/png\r\n\r\n".toByteArray(StandardCharsets.UTF_8))
        write(imageBytes)
        write("\r\n--$boundary--\r\n".toByteArray(StandardCharsets.UTF_8))
      }.toByteArray()
    val (code, text) =
      httpRequest(
        "POST",
        url,
        mapOf(
          "Authorization" to "Bearer $key",
          "Content-Type" to "multipart/form-data; boundary=$boundary",
        ),
        body,
      )
    val json = runCatching { JSONObject(text) }.getOrNull()
    if (code !in 200..299) {
      val msg = json?.optJSONObject("error")?.optString("message")?.ifEmpty { null } ?: text.take(240)
      error("OpenAI HTTP $code: $msg")
    }
    val item = json?.optJSONArray("data")?.optJSONObject(0)
    val b64 = item?.optString("b64_json", "").orEmpty()
    if (b64.isNotEmpty()) return Base64.decode(b64, Base64.DEFAULT)
    val imgUrl = item?.optString("url", "").orEmpty()
    if (imgUrl.isNotEmpty()) {
      val conn = URL(imgUrl).openConnection() as HttpURLConnection
      conn.connectTimeout = 15_000
      conn.readTimeout = HTTP_TIMEOUT_MS
      return try {
        if (conn.responseCode !in 200..299) error("Failed to fetch output image: HTTP ${conn.responseCode}")
        conn.inputStream.use { it.readBytes() }
      } finally {
        conn.disconnect()
      }
    }
    error("OpenAI returned no image data")
  }

  private fun savePngToGallery(filename: String, pngBytes: ByteArray): Uri? {
    val resolver = appContext.contentResolver
    val values =
      ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, filename)
        put(MediaStore.Images.Media.MIME_TYPE, "image/png")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Three-Live Studio")
          put(MediaStore.Images.Media.IS_PENDING, 1)
        }
      }
    val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return null
    return try {
      resolver.openOutputStream(uri)?.use { it.write(pngBytes) } ?: error("Unable to open MediaStore stream")
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
        resolver.update(uri, done, null, null)
      }
      uri
    } catch (e: Throwable) {
      runCatching { resolver.delete(uri, null, null) }
      throw e
    }
  }

  private fun resolveShareablePhotoUri(filename: String, pngBytes: ByteArray): Uri? {
    val shareDir = File(appContext.cacheDir, "studio_photos").apply { mkdirs() }
    val shareFile = File(shareDir, filename)
    shareFile.writeBytes(pngBytes)
    val providerUri =
      runCatching {
          val fpClass = Class.forName("androidx.core.content.FileProvider")
          val getUri =
            fpClass.getMethod("getUriForFile", Context::class.java, String::class.java, File::class.java)
          getUri.invoke(null, appContext, "${appContext.packageName}.fileprovider", shareFile) as? Uri
        }
        .getOrNull()
    if (providerUri != null) return providerUri
    return savePngToGallery(filename, pngBytes)
  }
}
