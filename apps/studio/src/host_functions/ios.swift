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

import AetherUXSdk
import Foundation
import Security
import aether_client_core_shared

#if canImport(Compression)
  import Compression
#endif

#if canImport(UIKit)
  import UIKit
#elseif canImport(AppKit)
  import AppKit
#endif

#if canImport(Photos)
  import Photos
#endif

#if canImport(CoreGraphics)
  import CoreGraphics
#endif

#if canImport(PDFKit)
  import PDFKit
#endif

/// Native iOS (and macOS fallback) host functions for Three-Live Studio (`Aether.host("studio.*")`).
///
/// Mirrors `src/host_functions/web.ts` and `src/host_functions/android.kt` for local/remote bridge
/// HTTP+SSE, standalone Direct LLM API editing (Tier 1 fast patches via `editPayload`/`editRevision`
/// and Tier 2 `.js` edits compiled by the single-Boa `@aether/three-live` module), and native
/// document picking via `DeviceHardware.shared.showFilePicker`.
enum AppHostFunctions {
  static func registerAll() {
    StudioHostRuntime.shared.registerAll()
  }
}

final class StudioHostRuntime: @unchecked Sendable {
  static let shared = StudioHostRuntime()

  let suiteName = "com.google.threelive.studio"
  let keychainService = "com.google.threelive.studio"
  let keychainApiKeyAccount = "directApiKey"
  let keychainPhotoApiKeyAccount = "photoApiKey"
  let defaultBridgeUrl = "http://127.0.0.1:4310"
  let maxSelectedMeshes = 50
  let maxLinkScriptBytes = 128 * 1024
  let maxLinkPayloadChars = 64 * 1024
  let publicStudioUrl = "https://google.github.io/three-live/studio/"
  let publicScenesBaseUrl = "https://google.github.io/three-live/scenes/"
  let maxDirectMediaFiles = 8
  let maxDirectMediaTotalBytes = 20 * 1024 * 1024
  let maxDirectPdfPages = 8
  let maxDirectRasterParts = 16
  let directMediaMaxImageEdge = 1600
  let directMediaVisualTurns = 2
  let directMediaRepairTurns = 1
  let sampleAduPrompt =
    "Build the Pacific ADU from these 5 architectural sheets in meters (+Y up). Match overall footprint, 14° shed roof, door/window schedule (tags, sizes, sills, swings/pocket cavity), kitchen/bath fixtures, interior/exterior finishes, and curated bookmarks."
  let defaultArchPrompt =
    "Build an accurate 3D architectural model from these drawing sheet(s) in meters (+Y up). Match overall footprint, roof geometry, door/window schedule (sizes, sills, swings/pocket cavities), interior layout, fixtures, finishes, and curated bookmarks."
  let directMediaSystemPrompt =
    "You create a complete standalone Three.js scene script for Three-Live matching the supplied reference image(s) or PDF sheet(s). "
    + "Reply with ONLY a single ```js code block (no prose before or after). "
    + "Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). "
    + "No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up). Give meshes clean semantic names."
  let directPromptSystemPrompt =
    "You create a complete standalone Three.js scene script for Three-Live from the user's text description. "
    + "Reply with ONLY a single ```js code block (no prose before or after). "
    + "Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). "
    + "No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up) with grounded geometry, cohesive PBR materials, balanced lighting, and clean semantic mesh names."
  let posixLocale = Locale(identifier: "en_US_POSIX")
  var createOpenEntries: [QueuedCreateEntry] = []
  var createMediaEntries: [QueuedCreateEntry] = []
  var createEntrySeq = 1
  var pendingCompileSeq = 0
  var scriptCompileStartedAt: Double = 0
  var pendingCompile: PendingCompile?
  var pendingDirectImageName = ""
  var pendingDirectImageData: Data?
  var pendingDirectImageMime = "image/png"
  var pendingDirectMediaJob: DirectMediaJob?
  var submitCreateMediaInFlight = false
  var submitCreatePromptInFlight = false
  var sampleAduReqGen = 0
  var directMediaJobGen = 0
  var urlLoadGen = 0
  var cachedArchSkillText: String?

  let defaultDemoScenes: [DemoScene] = [
    DemoScene(id: "espresso", file: "espresso.js", thumb: "thumb-espresso.jpg", tag: "PBR · Product", name: "Espresso", description: "Commercial E61 espresso machine with brushed steel body, brew group, and crema stream", aliases: ["artifact"]),
    DemoScene(id: "spheres", file: "living_room.js", thumb: "thumb-spheres.jpg", tag: "Interior · Light", name: "Living Room", description: "Minimalist sunlit living room with walnut sofa, coffee table, and fluted ceramic & brass lamp", aliases: ["living_room", "living-room"]),
    DemoScene(id: "cad", file: "cad_gears.js", thumb: "thumb-cad.jpg", tag: "CAD · CSG", name: "CAD Gears", description: "CNC-machined planetary gearbox with CSG billet carrier, 16-tooth involute gears, and instanced bolts", aliases: ["cad_gears", "cad-gears"]),
    DemoScene(id: "tsl", file: "holo_tsl.js", thumb: "thumb-tsl.jpg", tag: "Shaders · TSL", name: "Holo TSL", description: "Loop-free TSL node materials with procedural Voronoi alloy core and animated Fresnel energy shield", aliases: ["holo_tsl", "holo-tsl"]),
    DemoScene(id: "instanced", file: "instanced_lattice.js", thumb: "thumb-instanced.jpg", tag: "GPU Instancing", name: "Instanced Lattice", description: "125-instance hardware GPU crystal lattice around a glowing core", aliases: ["instanced_lattice", "instanced-lattice"], featured: false),
    DemoScene(id: "pagoda", file: "pagoda.js", thumb: "thumb-pagoda.jpg", tag: "Architecture", name: "Pagoda", description: "Traditional five-story timber Japanese pagoda (3.2m tall) with upturned eaves and bronze sorin spire", aliases: [], featured: false),
    DemoScene(id: "ballpit", file: "ballpit.js", thumb: "thumb-ballpit.jpg", tag: "XR · Physics", name: "Ballpit", description: "Live physics: tap a ball to toss it, or the table to toss them all", aliases: ["xr", "ball-pit"]),
  ]

  let providerDefaults: [String: ProviderDefault] = [
    "gemini": ProviderDefault(
      label: "Gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      model: "gemini-2.5-flash",
      requiresKey: true
    ),
    "openai": ProviderDefault(
      label: "OpenAI",
      endpoint: "https://api.openai.com/v1/chat/completions",
      model: "gpt-4o-mini",
      requiresKey: true
    ),
    "anthropic": ProviderDefault(
      label: "Anthropic",
      endpoint: "https://api.anthropic.com/v1/messages",
      model: "claude-sonnet-4-20250514",
      requiresKey: true
    ),
    "openai-compatible": ProviderDefault(
      label: "Custom",
      endpoint: "",
      model: "",
      requiresKey: false
    ),
  ]

  let tier2Cues = StudioHostRuntime.compileRegex(
    "\\b(move|shift|slide|reposition|relocate|resize|scale\\s+whole|rescale|reshape|restructure|refactor|rewrite|rebuild|regenerate|redesign|re-?layout|layout|multi-?file|from\\s+pdf|from\\s+image|from\\s+plan|floor\\s*plan|entire|whole\\s+scene|all\\s+rooms|all\\s+walls|import|animation|animate|keyframes|interactivity|wireframe|elevation|section)\\b"
  )
  let tier1RemoveCues = StudioHostRuntime.compileRegex(
    "\\b(remove|delete|hide|erase|strip|drop|clear)\\b"
  )
  let tier1AddCues = StudioHostRuntime.compileRegex(
    "\\b(add|place|put|insert|spawn|set\\s+down)\\b"
  )
  let tier1ReplaceCues = StudioHostRuntime.compileRegex(
    "\\b(replace|swap|recolor|repaint|paint|tint|change\\s+color|make\\s+.{1,40}\\s+(red|blue|green|white|black|gray|grey|brown|yellow|orange|purple|pink|gold|silver|brass|copper|bronze|chrome|steel|wood|oak|walnut|concrete|asphalt|brick|marble|stone|glass|matte|glossy|darker|lighter|brighter))\\b"
  )
  let jsonFenceRegex = StudioHostRuntime.compileRegex(
    "```(?:json)?\\s*([\\s\\S]*?)```"
  )
  let jsFenceRegex = StudioHostRuntime.compileRegex(
    "```(?:js|javascript)?\\s*([\\s\\S]*?)```"
  )
  let unsafeFilenameRegex = StudioHostRuntime.compileRegex(
    "[^A-Za-z0-9._-]"
  )

  let tier1SystemPrompt = [
    "You generate a single compact JSON sub-node patch for a live Three-Live 3D scene.",
    "Reply with ONLY a single JSON object (no markdown prose outside the JSON).",
    "Supported schemas:",
    "1) Remove: {\"op\":\"remove\",\"target\":\"MeshName\",\"summary\":\"short summary\"} (or \"targets\":[\"A\",\"B\"]).",
    "2) Append: {\"op\":\"append\",\"parent\":\"OptionalParent\",\"transform\":{\"translation\":[0,0,0],\"scale\":[1,1,1]},\"code\":\"...\",\"summary\":\"short summary\"}.",
    "3) Replace: {\"op\":\"replace\",\"target\":\"MeshName\",\"preserveTransform\":true,\"preserveTargetName\":true,\"code\":\"...\",\"summary\":\"short summary\"}.",
    "Rules for \"code\": use only pre-defined globals THREE and scene; call scene.add(...) for the new Mesh or Group; no imports, renderer, DOM, network, or timers; meters (+Y up).",
  ].joined(separator: "\n")

  let tier2SystemPrompt = [
    "You edit a Three.js scene script for Three-Live (compiled to glTF for Web, Android, and iOS).",
    "Reply with the COMPLETE updated script inside a single ```js code block and nothing else.",
    "Use only the pre-defined globals THREE, scene, and camera. No imports, renderer, loaders, DOM, network, or timers. Meters (+Y up).",
  ].joined(separator: "\n")

  let lock = NSLock()
  var initialized = false
  let defaultGeminiImageModel = "gemini-2.5-flash-image"
  let defaultOpenAiImageModel = "gpt-image-1"
  let photorealGeometryLock =
    "Convert this 3D rendering into a photorealistic architectural/product photograph. "
    + "Preserve the EXACT camera angle, perspective, framing, geometry, openings, furniture, "
    + "and object placement — do NOT add, remove, move, or reshape architectural elements or mullions."
  let photoMonths = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ]
  let photoCompass8 = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
  let photoNoiseNameRe = StudioHostRuntime.compileRegex(
    "^(?:scene|root|rootnode|node|mesh|object|group|default|defaultmaterial|material|mat|primitive|unnamed|batch)[\\s_#-]*\\d*$"
  )

  var activeSseTask: Task<Void, Never>?
  var activeEventsTask: Task<Void, Never>?
  var eventsGeneration = 0
  var isRestoringVersion = false
  var bridgeCapabilities: Set<String> = []
  var bridgePhotorealLabel = ""
  var bridgeCyclesLabel = ""
  var pendingEdit: PendingEdit?
  var activeBridgePatchTask: Task<Result<[String: String], Error>, Never>?
  var localPatchUndoDepth = 0
  var localNextVersion = 1
  var localVersions: [LocalVersion] = []
  var activeLocalBaseCode: String?
  var activeLocalPatchJsons: [String] = []
  var queuedReplayPatchJsons: [String] = []
  var activeBridgePendingPatchJsons: [String] = []
  var replayingPatches = false
  var cameraActionRev = 0
  var photoRevCounter = 0
  var frameAutoGen = 0
  var frameAutoTask: Task<Void, Never>?
  var frameUndoPoseJson: String?
  var lastWalkPoseJson: String?
  var lastCameraTarget: String = ""
  var sceneDefaultTarget: String = ""
  var lastWalkPitchDeg: Double = .nan
  var lastCapturedFovDeg: Double = .nan
  var pendingSilentCaptures: [Int: (CheckedContinuation<String, Error>, Double?)] = [:]
  var savedBookmarks: [[String: Any]] = []
  var sceneBookmarkNames: [String] = []
  var demoCatalog: [DemoScene] = []
  var photo3dBytes: Data?
  var photo3dUploadB64 = ""
  var photoRealBytes: Data?
  var photoCaptureGen = 0
  var photoRenderGen = 0
  var pendingPhotoOrientation = "landscape"
  var pendingPhotoAction = ""
  var lastViewerMood = ""
  var lastViewerSolar: [String: Any]? = nil
  var activeExplicitSidecar: [String: Any]? = nil
  var activeSceneThreeLiveApplied = false
  var explicitLayersFromBridge = false
  var loadedDemoId = ""
  var loadedDemoSource = ""
  var activeModelConfigUrl = ""
  var toastWorkItem: DispatchWorkItem?
  var inMemoryApiKey = ""
  var inMemoryPhotoApiKey = ""

  let defaults: UserDefaults
  let httpSession: URLSession
  let sseSession: URLSession

  private init() {
    self.defaults = UserDefaults(suiteName: suiteName) ?? .standard
    let httpCfg = URLSessionConfiguration.default
    httpCfg.timeoutIntervalForRequest = 120
    httpCfg.timeoutIntervalForResource = 660
    self.httpSession = URLSession(configuration: httpCfg)

    let sseCfg = URLSessionConfiguration.default
    sseCfg.timeoutIntervalForRequest = 600
    sseCfg.timeoutIntervalForResource = 0
    self.sseSession = URLSession(configuration: sseCfg)
  }

  static func compileRegex(_ pattern: String) -> NSRegularExpression {
    // All patterns are static literals checked at authoring time.
    return try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
  }

  let autoFrameSystemPrompt = [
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
  ].joined(separator: "\n")
  var localOverrideSession = false
  var lastViewerExposure: [String: Any]? = nil

  func registerAll() {
    let reg = HostFunctionRegistry.shared
    registerBootHandlers(reg)
    registerSceneHandlers(reg)
    registerCameraHandlers1(reg)
    registerCameraHandlers2(reg)
    registerPhotoHandlers(reg)
    registerCreateHandlers(reg)
  }
}
