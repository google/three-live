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

private struct StudioError: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}

private struct ProviderDefault: Sendable {
  let label: String
  let endpoint: String
  let model: String
  let requiresKey: Bool
}

private struct LocalVersion: Sendable {
  let id: String
  let label: String
  let parentId: String?
  let summary: String
  let kind: String  // "code" | "patch"
  let code: String?
  let baseCode: String?
  let patchJsons: [String]
}

private struct DemoScene: Sendable {
  let id: String
  let file: String
  let thumb: String
  let tag: String
  let name: String
  let description: String
  let aliases: [String]
  let featured: Bool
  init(
    id: String, file: String, thumb: String, tag: String, name: String, description: String,
    aliases: [String], featured: Bool = true
  ) {
    self.id = id
    self.file = file
    self.thumb = thumb
    self.tag = tag
    self.name = name
    self.description = description
    self.aliases = aliases
    self.featured = featured
  }
}

private struct QueuedCreateEntry: Sendable {
  let id: String
  let name: String
  let uri: String
  let isPdf: Bool
  var isEntry: Bool = false
  var sizeBytes: Int64 = 0
  var isSampleAdu: Bool = false
}

private struct DirectMediaPart: Sendable {
  let mimeType: String
  let base64: String
  var label: String = ""
}

private struct DirectMediaTurn: Sendable {
  let role: String
  let text: String
  var parts: [DirectMediaPart] = []
}

private struct DirectMediaItem: Sendable {
  let name: String
  let data: Data
  let isPdf: Bool
}

private struct DirectMediaJob: Sendable {
  let items: [DirectMediaItem]
  let workflow: String
  var isSampleAdu: Bool = false
  var isPromptOnly: Bool = false
}

private struct SceneSnapshot: Sendable {
  let hasModel: Bool
  let modelUrl: String
  let inlineCode: String
  let entryFile: String
  let modelFile: String
  let modelBytesLabel: String
  let title: String
  let subtitle: String
  let activeDemoId: String
  let canShareLink: Bool
  let compileMsLabel: String
  let loadedDemoId: String
  let loadedDemoSource: String
  let modelConfigUrl: String
  let localOverride: Bool
  let savedLocalVersions: [LocalVersion]
  let savedLocalNextVersion: Int
  let savedLocalPatchUndoDepth: Int
  let savedActiveLocalBaseCode: String?
  let savedActiveLocalPatchJsons: [String]
  let savedQueuedReplayPatchJsons: [String]
  let savedActiveBridgePendingPatchJsons: [String]
  let stateStrings: [String: String]
}

private struct PendingCompile {
  let kind: String
  let prev: SceneSnapshot
  let name: String
  let pushHistory: Bool
  let nextCode: String
  let timeoutTask: Task<Void, Never>?
  let token: Int
  let directMediaWaiter: CheckedContinuation<String?, Never>?
}

/// Transfers `StateStore` (backed by Rust `RwLock`/`Mutex`) across concurrency boundaries cleanly
/// under both Swift 5 and Swift 6 strict concurrency checking.
private final class StoreBox: @unchecked Sendable {
  let store: StateStore
  init(_ store: StateStore) { self.store = store }
}

private final class PendingEdit: @unchecked Sendable {
  let revision: Int
  let continuation: CheckedContinuation<[String: String], Error>
  var timeoutTask: Task<Void, Never>?

  init(revision: Int, continuation: CheckedContinuation<[String: String], Error>) {
    self.revision = revision
    self.continuation = continuation
  }
}

private final class StudioHostRuntime: @unchecked Sendable {
  static let shared = StudioHostRuntime()

  private let suiteName = "com.google.threelive.studio"
  private let keychainService = "com.google.threelive.studio"
  private let keychainApiKeyAccount = "directApiKey"
  private let keychainPhotoApiKeyAccount = "photoApiKey"
  private let defaultBridgeUrl = "http://127.0.0.1:4310"
  private let maxSelectedMeshes = 50
  private let maxLinkScriptBytes = 128 * 1024
  private let maxLinkPayloadChars = 64 * 1024
  private let publicStudioUrl = "https://google.github.io/three-live/studio/"
  private let publicScenesBaseUrl = "https://google.github.io/three-live/scenes/"
  private let maxDirectMediaFiles = 8
  private let maxDirectMediaTotalBytes = 20 * 1024 * 1024
  private let maxDirectPdfPages = 8
  private let maxDirectRasterParts = 16
  private let directMediaMaxImageEdge = 1600
  private let directMediaVisualTurns = 2
  private let directMediaRepairTurns = 1
  private let sampleAduPrompt =
    "Build the Pacific ADU from these 5 architectural sheets in meters (+Y up). Match overall footprint, 14° shed roof, door/window schedule (tags, sizes, sills, swings/pocket cavity), kitchen/bath fixtures, interior/exterior finishes, and curated bookmarks."
  private let defaultArchPrompt =
    "Build an accurate 3D architectural model from these drawing sheet(s) in meters (+Y up). Match overall footprint, roof geometry, door/window schedule (sizes, sills, swings/pocket cavities), interior layout, fixtures, finishes, and curated bookmarks."
  private let directMediaSystemPrompt =
    "You create a complete standalone Three.js scene script for Three-Live matching the supplied reference image(s) or PDF sheet(s). "
    + "Reply with ONLY a single ```js code block (no prose before or after). "
    + "Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). "
    + "No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up). Give meshes clean semantic names."
  private let directPromptSystemPrompt =
    "You create a complete standalone Three.js scene script for Three-Live from the user's text description. "
    + "Reply with ONLY a single ```js code block (no prose before or after). "
    + "Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). "
    + "No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up) with grounded geometry, cohesive PBR materials, balanced lighting, and clean semantic mesh names."
  private let posixLocale = Locale(identifier: "en_US_POSIX")
  private var createOpenEntries: [QueuedCreateEntry] = []
  private var createMediaEntries: [QueuedCreateEntry] = []
  private var createEntrySeq = 1
  private var pendingCompileSeq = 0
  private var scriptCompileStartedAt: Double = 0
  private var pendingCompile: PendingCompile?
  private var pendingDirectImageName = ""
  private var pendingDirectImageData: Data?
  private var pendingDirectImageMime = "image/png"
  private var pendingDirectMediaJob: DirectMediaJob?
  private var submitCreateMediaInFlight = false
  private var submitCreatePromptInFlight = false
  private var sampleAduReqGen = 0
  private var directMediaJobGen = 0
  private var urlLoadGen = 0
  private var cachedArchSkillText: String?

  private let defaultDemoScenes: [DemoScene] = [
    DemoScene(id: "espresso", file: "espresso.js", thumb: "thumb-espresso.jpg", tag: "PBR · Product", name: "Espresso", description: "Commercial E61 espresso machine with brushed steel body, brew group, and crema stream", aliases: ["artifact"]),
    DemoScene(id: "spheres", file: "living_room.js", thumb: "thumb-spheres.jpg", tag: "Interior · Light", name: "Living Room", description: "Minimalist sunlit living room with walnut sofa, coffee table, and fluted ceramic & brass lamp", aliases: ["living_room", "living-room"]),
    DemoScene(id: "cad", file: "cad_gears.js", thumb: "thumb-cad.jpg", tag: "CAD · CSG", name: "CAD Gears", description: "CNC-machined planetary gearbox with CSG billet carrier, 16-tooth involute gears, and instanced bolts", aliases: ["cad_gears", "cad-gears"]),
    DemoScene(id: "tsl", file: "holo_tsl.js", thumb: "thumb-tsl.jpg", tag: "Shaders · TSL", name: "Holo TSL", description: "Loop-free TSL node materials with procedural Voronoi alloy core and animated Fresnel energy shield", aliases: ["holo_tsl", "holo-tsl"]),
    DemoScene(id: "instanced", file: "instanced_lattice.js", thumb: "thumb-instanced.jpg", tag: "GPU Instancing", name: "Instanced Lattice", description: "125-instance hardware GPU crystal lattice around a glowing core", aliases: ["instanced_lattice", "instanced-lattice"], featured: false),
    DemoScene(id: "pagoda", file: "pagoda.js", thumb: "thumb-pagoda.jpg", tag: "Architecture", name: "Pagoda", description: "Traditional five-story timber Japanese pagoda (3.2m tall) with upturned eaves and bronze sorin spire", aliases: [], featured: false),
    DemoScene(id: "ballpit", file: "ballpit.js", thumb: "thumb-ballpit.jpg", tag: "XR · Physics", name: "Ballpit", description: "Live physics: tap a ball to toss it, or the table to toss them all", aliases: ["xr", "ball-pit"]),
  ]

  private let providerDefaults: [String: ProviderDefault] = [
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

  private let tier2Cues = StudioHostRuntime.compileRegex(
    "\\b(move|shift|slide|reposition|relocate|resize|scale\\s+whole|rescale|reshape|restructure|refactor|rewrite|rebuild|regenerate|redesign|re-?layout|layout|multi-?file|from\\s+pdf|from\\s+image|from\\s+plan|floor\\s*plan|entire|whole\\s+scene|all\\s+rooms|all\\s+walls|import|animation|animate|keyframes|interactivity|wireframe|elevation|section)\\b"
  )
  private let tier1RemoveCues = StudioHostRuntime.compileRegex(
    "\\b(remove|delete|hide|erase|strip|drop|clear)\\b"
  )
  private let tier1AddCues = StudioHostRuntime.compileRegex(
    "\\b(add|place|put|insert|spawn|set\\s+down)\\b"
  )
  private let tier1ReplaceCues = StudioHostRuntime.compileRegex(
    "\\b(replace|swap|recolor|repaint|paint|tint|change\\s+color|make\\s+.{1,40}\\s+(red|blue|green|white|black|gray|grey|brown|yellow|orange|purple|pink|gold|silver|brass|copper|bronze|chrome|steel|wood|oak|walnut|concrete|asphalt|brick|marble|stone|glass|matte|glossy|darker|lighter|brighter))\\b"
  )
  private let jsonFenceRegex = StudioHostRuntime.compileRegex(
    "```(?:json)?\\s*([\\s\\S]*?)```"
  )
  private let jsFenceRegex = StudioHostRuntime.compileRegex(
    "```(?:js|javascript)?\\s*([\\s\\S]*?)```"
  )
  private let unsafeFilenameRegex = StudioHostRuntime.compileRegex(
    "[^A-Za-z0-9._-]"
  )

  private let tier1SystemPrompt = [
    "You generate a single compact JSON sub-node patch for a live Three-Live 3D scene.",
    "Reply with ONLY a single JSON object (no markdown prose outside the JSON).",
    "Supported schemas:",
    "1) Remove: {\"op\":\"remove\",\"target\":\"MeshName\",\"summary\":\"short summary\"} (or \"targets\":[\"A\",\"B\"]).",
    "2) Append: {\"op\":\"append\",\"parent\":\"OptionalParent\",\"transform\":{\"translation\":[0,0,0],\"scale\":[1,1,1]},\"code\":\"...\",\"summary\":\"short summary\"}.",
    "3) Replace: {\"op\":\"replace\",\"target\":\"MeshName\",\"preserveTransform\":true,\"preserveTargetName\":true,\"code\":\"...\",\"summary\":\"short summary\"}.",
    "Rules for \"code\": use only pre-defined globals THREE and scene; call scene.add(...) for the new Mesh or Group; no imports, renderer, DOM, network, or timers; meters (+Y up).",
  ].joined(separator: "\n")

  private let tier2SystemPrompt = [
    "You edit a Three.js scene script for Three-Live (compiled to glTF for Web, Android, and iOS).",
    "Reply with the COMPLETE updated script inside a single ```js code block and nothing else.",
    "Use only the pre-defined globals THREE, scene, and camera. No imports, renderer, loaders, DOM, network, or timers. Meters (+Y up).",
  ].joined(separator: "\n")

  private let lock = NSLock()
  private var initialized = false
  private let defaultGeminiImageModel = "gemini-2.5-flash-image"
  private let defaultOpenAiImageModel = "gpt-image-1"
  private let photorealGeometryLock =
    "Convert this 3D rendering into a photorealistic architectural/product photograph. "
    + "Preserve the EXACT camera angle, perspective, framing, geometry, openings, furniture, "
    + "and object placement — do NOT add, remove, move, or reshape architectural elements or mullions."
  private let photorealTextOnlyReason =
    "Edit backend handles 3D code edits, not image generation — Copy Scene Prompt for any image tool, "
    + "or configure Image AI in Settings for 1-click rendering."
  private let photoMonths = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ]
  private let photoCompass8 = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
  private let photoNoiseNameRe = StudioHostRuntime.compileRegex(
    "^(?:scene|root|rootnode|node|mesh|object|group|default|defaultmaterial|material|mat|primitive|unnamed|batch)[\\s_#-]*\\d*$"
  )

  private var activeSseTask: Task<Void, Never>?
  private var activeEventsTask: Task<Void, Never>?
  private var eventsGeneration = 0
  private var isRestoringVersion = false
  private var bridgeCapabilities: Set<String> = []
  private var bridgePhotorealLabel = ""
  private var bridgeCyclesLabel = ""
  private var pendingEdit: PendingEdit?
  private var activeBridgePatchTask: Task<Result<[String: String], Error>, Never>?
  private var localPatchUndoDepth = 0
  private var localNextVersion = 1
  private var localVersions: [LocalVersion] = []
  private var activeLocalBaseCode: String?
  private var activeLocalPatchJsons: [String] = []
  private var queuedReplayPatchJsons: [String] = []
  private var activeBridgePendingPatchJsons: [String] = []
  private var replayingPatches = false
  private var cameraActionRev = 0
  private var photoRevCounter = 0
  private var frameAutoGen = 0
  private var frameAutoTask: Task<Void, Never>?
  private var frameUndoPoseJson: String?
  private var lastWalkPoseJson: String?
  private var lastCameraTarget: String = ""
  private var sceneDefaultTarget: String = ""
  private var lastWalkPitchDeg: Double = .nan
  private var lastCapturedFovDeg: Double = .nan
  private var pendingSilentCaptures: [Int: (CheckedContinuation<String, Error>, Double?)] = [:]
  private var savedBookmarks: [[String: Any]] = []
  private var sceneBookmarkNames: [String] = []
  private var demoCatalog: [DemoScene] = []
  private var photo3dBytes: Data?
  private var photo3dUploadB64 = ""
  private var photoRealBytes: Data?
  private var photoCaptureGen = 0
  private var photoRenderGen = 0
  private var pendingPhotoOrientation = "landscape"
  private var pendingPhotoAction = ""
  private var lastViewerMood = ""
  private var lastViewerSolar: [String: Any]? = nil
  private var activeExplicitSidecar: [String: Any]? = nil
  private var activeSceneThreeLiveApplied = false
  private var loadedDemoId = ""
  private var loadedDemoSource = ""
  private var activeModelConfigUrl = ""
  private var toastWorkItem: DispatchWorkItem?
  private var inMemoryApiKey = ""
  private var inMemoryPhotoApiKey = ""

  private let defaults: UserDefaults
  private let httpSession: URLSession
  private let sseSession: URLSession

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

  private static func compileRegex(_ pattern: String) -> NSRegularExpression {
    // All patterns are static literals checked at authoring time.
    return try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
  }

  func registerAll() {
    let reg = HostFunctionRegistry.shared

    reg.register("studio.init") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let shouldInit = lock.withLock { () -> Bool in
        if initialized { return false }
        initialized = true
        return true
      }
      guard shouldInit else { return nil }

      let savedUrl = prefString("bridgeUrl", defaultBridgeUrl)
      let savedMode = prefString("backendMode", "bridge")
      let savedSetupRunner = normalizeSetupRunner(prefString("bridgeSetupRunner", "antigravity"))
      let savedProvider = prefString("directProvider", "gemini")
      let savedEndpoint = prefString("directEndpoint", "")
      let savedModel = prefString("directModel", "gemini-2.5-flash")
      let savedImageModel = prefString("directImageModel", "")
      let savedKey = readApiKey()
      let savedPhotoProvider = normalizePhotoProvider(prefString("photoProvider", ""))
      let savedPhotoImageModel = prefString("photoImageModel", "")
      let savedPhotoApiKey = readPhotoApiKey()
      let savedSpeed = prefString("editSpeedMode", "auto")
      #if os(iOS)
        let arAvailable = "true"
      #else
        let arAvailable = "false"
      #endif

      postState(box) { [self] s in
        s.setState(key: "bridgeUrl", value: savedUrl)
        s.setState(key: "backendMode", value: savedMode)
        s.setState(key: "bridgeSetupRunner", value: savedSetupRunner)
        s.setState(key: "bridgeSetupCmd", value: buildBridgeSetupCmd(savedSetupRunner))
        s.setState(key: "bridgeMcpCmd", value: buildBridgeMcpCmd(savedUrl))
        s.setState(key: "bridgeOriginHint", value: "")
        s.setState(key: "directProvider", value: savedProvider)
        s.setState(key: "directEndpoint", value: savedEndpoint)
        s.setState(key: "directModel", value: savedModel)
        s.setState(key: "directImageModel", value: savedImageModel)
        s.setState(key: "directApiKey", value: savedKey)
        s.setState(key: "photoProvider", value: savedPhotoProvider)
        s.setState(key: "photoImageModel", value: savedPhotoImageModel)
        s.setState(key: "photoApiKey", value: savedPhotoApiKey)
        s.setState(key: "editSpeedMode", value: savedSpeed)
        s.setState(key: "arAvailable", value: arAvailable)
        s.setState(key: "photoCanNativeShare", value: "true")
        s.setState(key: "solarDate", value: self.localIsoDate())
        s.setState(key: "solarTz", value: String(self.localTzOffsetHours()))
        s.setState(key: "timeOfDayLabel", value: formatHour(readDouble(s, "timeOfDay", 12.0)))
        updateBackendStatus(s)
        syncPhotoStageLayoutOnMain(s, photoWidth: 0, photoHeight: 0)
      }
      Task {
        let demos = self.loadDemoManifest()
        let json = self.serializeDemos(demos.filter { $0.featured })
        if savedMode != "offline" {
          let connectTask = Task { await self.connectBridge(box, rawUrl: savedUrl, silent: true) }
          await withTaskGroup(of: Void.self) { group in
            group.addTask { await connectTask.value }
            group.addTask { try? await Task.sleep(nanoseconds: 600_000_000) }
            await group.next()
            group.cancelAll()
          }
        }
        self.postState(box) { s in
          s.setState(key: "demoScenes", value: json)
          s.setState(key: "appReady", value: "true")
          self.syncCreateMediaCapability(s)
        }
      }
      return nil
    }

    reg.register("studio.connect") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let url = call.args["url"] ?? readStr(rawStore, "bridgeUrl", defaultBridgeUrl)
      Task { await self.connectBridge(box, rawUrl: url, silent: false) }
      return nil
    }

    reg.register("studio.setBridgeUrl") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let raw = call.args["url"] ?? ""
      let box = StoreBox(rawStore)
      postState(box) { [self] s in
        s.setState(key: "bridgeUrl", value: raw)
        s.setState(key: "bridgeMcpCmd", value: buildBridgeMcpCmd(raw))
      }
      return nil
    }

    reg.register("studio.selectBridgeRunner") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let runner = normalizeSetupRunner(call.args["runner"] ?? "antigravity")
      defaults.set(runner, forKey: "bridgeSetupRunner")
      let url = readStr(rawStore, "bridgeUrl", defaultBridgeUrl)
      postState(box) { [self] s in
        s.setState(key: "bridgeSetupRunner", value: runner)
        s.setState(key: "bridgeSetupCmd", value: buildBridgeSetupCmd(runner))
        s.setState(key: "bridgeMcpCmd", value: buildBridgeMcpCmd(url))
      }
      return nil
    }

    reg.register("studio.copyBridgeCommand") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let which = call.args["which"] ?? "bridge"
      let text =
        which == "mcp"
        ? buildBridgeMcpCmd(readStr(rawStore, "bridgeUrl", defaultBridgeUrl))
        : buildBridgeSetupCmd(readStr(rawStore, "bridgeSetupRunner", "antigravity"))
      guard !text.isEmpty else { return nil }
      copyToClipboard(box, text: text, toast: which == "mcp" ? "Copied MCP command" : "Copied bridge command")
      return nil
    }

    reg.register("studio.setBackendMode") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let raw = call.args["mode"] ?? ""
      let mode = raw.isEmpty ? "bridge" : raw
      defaults.set(mode, forKey: "backendMode")
      if mode == "offline" {
        stopProjectEvents()
      } else if mode == "bridge" && readBool(rawStore, "bridgeConnected", false) {
        let base = normalizeBaseUrl(readStr(rawStore, "bridgeUrl", defaultBridgeUrl))
        if !base.isEmpty { startProjectEvents(box, base: base) }
      }
      postState(box) { [self] s in
        s.setState(key: "backendModalTab", value: "")
        s.setState(key: "backendMode", value: mode)
        updateBackendStatus(s)
      }
      return nil
    }

    reg.register("studio.selectDirectProvider") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let provider = normalizeProvider(call.args["provider"] ?? "gemini")
      let def = providerDefault(for: provider)
      postState(box) { [self] s in
        s.setState(key: "directProvider", value: provider)
        s.setState(key: "directModel", value: def.model)
        s.setState(key: "directImageModel", value: "")
        if provider != "openai-compatible" {
          s.setState(key: "directEndpoint", value: "")
        }
        updateBackendStatus(s)
      }
      return nil
    }

    reg.register("studio.saveDirectSettings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let provider = normalizeProvider(readStr(rawStore, "directProvider", "gemini"))
      let endpoint = readStr(rawStore, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
      if !endpoint.isEmpty && !isAllowedDirectEndpoint(endpoint) {
        showToast(box, "Endpoint must be https:// or http://localhost")
        return nil
      }
      let def = providerDefault(for: provider)
      let model = readStr(rawStore, "directModel", def.model)
      let imageModel = readStr(rawStore, "directImageModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let apiKey = readStr(rawStore, "directApiKey", "")
      defaults.set(provider, forKey: "directProvider")
      defaults.set(endpoint, forKey: "directEndpoint")
      defaults.set(model, forKey: "directModel")
      defaults.set(imageModel, forKey: "directImageModel")
      defaults.set("direct", forKey: "backendMode")
      saveApiKey(apiKey)
      postState(box) { [self] s in
        let wasAutoFrame = readStr(s, "backendModalContext", "") == "auto-frame"
        let modalCtx = readStr(s, "backendModalContext", "")
        let wasCreateAi = modalCtx == "create-media" || modalCtx == "create-prompt"
        let directReady = isDirectReady(s)
        s.setState(key: "directProvider", value: provider)
        s.setState(key: "backendMode", value: "direct")
        s.setState(key: "backendModalTab", value: "")
        s.setState(key: "backendModalNotice", value: "")
        s.setState(key: "backendModalContext", value: "")
        s.setState(key: "photoError", value: "")
        updateBackendStatus(s)
        if readBool(s, "photoOpen", false) || readBool(s, "photoMode", false) {
          if readBool(s, "photoCanPhotoreal", false) || (wasAutoFrame && directReady) {
            s.setState(key: "backendModalOpen", value: "false")
          }
          if wasAutoFrame && directReady {
            s.setState(key: "frameAutoError", value: "")
          }
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
        } else if (wasAutoFrame || wasCreateAi) && directReady {
          if wasAutoFrame { s.setState(key: "frameAutoError", value: "") }
          s.setState(key: "backendModalOpen", value: "false")
        }
        showToast(
          box,
          (wasAutoFrame && directReady)
            ? "Saved Direct API settings — ready for Auto-frame"
            : "Saved Direct API settings locally"
        )
      }
      return nil
    }

    reg.register("studio.selectPhotoProvider") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let norm = normalizePhotoProvider(call.args["provider"] ?? "gemini")
      let provider = norm.isEmpty ? "gemini" : norm
      defaults.set(provider, forKey: "photoProvider")
      postState(box) { [self] s in
        s.setState(key: "photoProvider", value: provider)
        s.setState(key: "photoImageModel", value: "")
        updateBackendStatus(s)
      }
      return nil
    }

    reg.register("studio.savePhotoAiSettings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let key = readStr(rawStore, "photoApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let model = readStr(rawStore, "photoImageModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let directProv = normalizeProvider(readStr(rawStore, "directProvider", "gemini"))
      let rawProv = normalizePhotoProvider(readStr(rawStore, "photoProvider", ""))
      let provider = key.isEmpty ? "" : (rawProv.isEmpty ? (directProv == "openai" ? "openai" : "gemini") : rawProv)
      defaults.set(provider, forKey: "photoProvider")
      defaults.set(model, forKey: "photoImageModel")
      savePhotoApiKey(key)
      // Preserve `backendMode` so saving Image AI settings never disrupts the Edit pane.
      postState(box) { [self] s in
        s.setState(key: "photoProvider", value: provider)
        s.setState(key: "photoError", value: "")
        updateBackendStatus(s)
        if readBool(s, "photoOpen", false) || readBool(s, "photoMode", false) {
          if readBool(s, "photoCanPhotoreal", false) {
            s.setState(key: "backendModalTab", value: "")
            s.setState(key: "backendModalNotice", value: "")
            s.setState(key: "backendModalContext", value: "")
            s.setState(key: "backendModalOpen", value: "false")
          }
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
        }
      }
      showToast(box, key.isEmpty ? "Cleared dedicated Photo Image AI key" : "Saved Photo Image AI settings locally")
      return nil
    }

    reg.register("studio.setEditSpeedMode") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let raw = (call.args["mode"] ?? "auto").lowercased()
      let mode = (raw == "fast" || raw == "full") ? raw : "auto"
      defaults.set(mode, forKey: "editSpeedMode")
      postState(box) { s in s.setState(key: "editSpeedMode", value: mode) }
      return nil
    }

    reg.register("studio.clearPendingImage") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      lock.withLock {
        pendingDirectImageName = ""
        pendingDirectImageData = nil
        pendingDirectMediaJob = nil
      }
      postState(StoreBox(rawStore)) { s in s.setState(key: "directPendingImage", value: "") }
      return nil
    }

    reg.register("studio.pickFiles") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let mode = call.args["mode"] ?? "all"
      let mimes: [String]
      switch mode {
      case "model":
        mimes = ["model/gltf-binary", "model/gltf+json", ".glb", ".gltf", ".js", ".mjs", ".bin", "text/javascript", "image/*"]
      case "source":
        mimes = ["text/javascript", "application/javascript", ".js", ".mjs"]
      case "reference":
        mimes = ["application/pdf", "image/*"]
      default:
        mimes = ["*/*"]
      }
      let options = FilePickerOptions(mimeTypes: mimes, multiple: true)
      DeviceHardware.shared.showFilePicker(options: options) { [self] files in
        guard let files else {
          showToast(box, "File picker unavailable")
          return
        }
        guard !files.isEmpty else { return }
        let items = files.map { ($0.name, $0.uri) }
        Task { _ = await self.handlePickedItems(box, items: items) }
      }
      return nil
    }

    reg.register("studio.sendEdit") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let prompt = readStr(rawStore, "promptText", "").trimmingCharacters(in: .whitespacesAndNewlines)
      if prompt.isEmpty || readBool(rawStore, "isEditing", false) { return nil }
      let mode = readStr(rawStore, "backendMode", "bridge")
      let connected = readBool(rawStore, "bridgeConnected", false)
      let bridgeActive = isBridgeProjectActive(rawStore)
      let speedMode = readStr(rawStore, "editSpeedMode", "auto")
      let selectionsJson = readStr(rawStore, "selections", "[]")
      if mode == "direct" {
        Task {
          await self.runDirectEdit(
            box, prompt: prompt, selectionsJson: selectionsJson, speedMode: speedMode)
        }
        return nil
      }
      if mode != "bridge" || !bridgeActive {
        postState(box) { s in s.setState(key: "backendModalOpen", value: "true") }
        showToast(
          box,
          (connected && !bridgeActive)
            ? "Demo scenes are local — switch to Direct API to edit, or reopen your Bridge project."
            : "Connect a bridge, configure Direct API, or use Copy Prompt.")
        return nil
      }
      Task {
        await self.runBridgeEdit(
          box, prompt: prompt, selectionsJson: selectionsJson, speedMode: speedMode)
      }
      return nil
    }

    reg.register("studio.onEditResult") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      if let depth = parseArgInt(call.args["undoDepth"]), depth >= 0 {
        lock.withLock { localPatchUndoDepth = depth }
        postState(box) { [self] s in
          let versions = parseJsonArray(readStr(s, "versions", "[]"))
          let canUndo = !resolveUndoTargetId(versions).isEmpty || depth > 0
          s.setState(key: "canUndo", value: canUndo ? "true" : "false")
        }
      }
      let waiter = lock.withLock { () -> PendingEdit? in
        let current = pendingEdit
        pendingEdit = nil
        return current
      }
      if let waiter {
        waiter.timeoutTask?.cancel()
        waiter.continuation.resume(returning: call.args)
      } else {
        let op = call.args["op"] ?? ""
        if !op.isEmpty && op != "undo" {
          if parseArgBool(call.args["applied"]) {
            showToast(box, "Patch applied (\(op))")
          } else if let err = call.args["error"], !err.isEmpty {
            reportPatchFailure(box, prefix: "Patch error", message: err)
          }
        }
      }
      return nil
    }

    reg.register("studio.restoreVersion") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      cancelActiveDirectMediaBuild(box, resetEditing: true)
      postState(box) { s in s.setState(key: "historyOpen", value: "false") }
      guard let versionId = call.args["versionId"], !versionId.isEmpty else { return nil }
      Task { await self.restoreVersion(box, versionId: versionId) }
      return nil
    }

    reg.register("studio.undoVersion") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      postState(box) { s in s.setState(key: "historyOpen", value: "false") }
      Task {
        let versions = self.parseJsonArray(self.readStr(box.store, "versions", "[]"))
        let targetId = self.resolveUndoTargetId(versions)
        if !targetId.isEmpty {
          await self.restoreVersion(box, versionId: targetId)
          return
        }
        if !self.isBridgeProjectActive(box.store)
          && self.lock.withLock({ self.localPatchUndoDepth > 0 })
        {
          if (try? await self.dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}")) != nil {
            self.showToast(box, "Undid last patch")
          }
        }
      }
      return nil
    }

    reg.register("studio.copyPrompt") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let text = buildCopyPrompt(rawStore)
      guard !text.isEmpty else { return nil }
      Task { @MainActor in
        #if canImport(UIKit)
          UIPasteboard.general.string = text
        #elseif canImport(AppKit)
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(text, forType: .string)
        #endif
      }
      showToast(box, "Copied context prompt")
      return nil
    }

    reg.register("studio.openUrl") { call in
      guard let raw = call.args["url"]?.trimmingCharacters(in: .whitespacesAndNewlines),
        raw.lowercased().hasPrefix("https://") || raw.lowercased().hasPrefix("http://"),
        let url = URL(string: raw)
      else { return nil }
      Task { @MainActor in
        #if canImport(UIKit)
          UIApplication.shared.open(url, options: [:], completionHandler: nil)
        #elseif canImport(AppKit)
          NSWorkspace.shared.open(url)
        #endif
      }
      return nil
    }

    reg.register("studio.onSceneLoaded") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let layers = parseStringArray(call.args["layerNamesJson"]).filter { !$0.hasPrefix("Batch_") }
      let bookmarks = parseStringArray(call.args["bookmarkNamesJson"])
      let rawSceneTarget = (call.args["cameraTarget"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let solarRaw = (call.args["solarMetaJson"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let meshCount = parseArgInt(call.args["meshCount"])
      let triCount = parseArgInt(call.args["triCount"])
      let hasWalkable = parseArgBool(call.args["hasWalkable"])
      let hasSolar = parseArgBool(call.args["hasSolar"])
      let threeLiveRaw = (call.args["threeLiveJson"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let threeLiveFallback: [String: Any]? =
        (!threeLiveRaw.isEmpty && threeLiveRaw != "{}")
        ? sanitizeSceneThreeLiveToSidecar(parseJsonObject(threeLiveRaw))
        : nil

      postState(box) { [self] s in
        let (shouldApplyThreeLive, explicit) = self.lock.withLock { () -> (Bool, [String: Any]?) in
          if self.activeSceneThreeLiveApplied { return (false, nil) }
          self.activeSceneThreeLiveApplied = true
          return (true, self.activeExplicitSidecar)
        }
        if shouldApplyThreeLive, let threeLiveFallback,
          let merged = mergeSidecarOverGlbDefaults(threeLiveFallback, explicit)
        {
          applySidecarState(s, sidecar: merged)
        }
        lock.withLock {
          if frameParseTargetMeters(rawSceneTarget) != nil {
            sceneDefaultTarget = rawSceneTarget
            lastCameraTarget = rawSceneTarget
          }
          lastWalkPitchDeg = .nan
        }
        let useBridgeLayers = readBool(s, "explicitLayersFromBridge", false)
        let effectiveLayers =
          useBridgeLayers ? parseStringArray(readStr(s, "layerNames", "[]")) : layers
        let hidden = parseStringArray(readStr(s, "hiddenLayerList", "[]"))
        let soloCur = readStr(s, "soloLayer", "")
        let filter = readStr(s, "layerFilter", "")
        if let mc = meshCount, mc > 0 { s.setState(key: "meshCount", value: String(mc)) }
        if let tc = triCount, tc > 0 { s.setState(key: "triCount", value: String(tc)) }
        s.setState(key: "hasWalkable", value: hasWalkable ? "true" : "false")
        let loadedBms =
          !bookmarks.isEmpty
          ? bookmarks
          : (self.isBridgeProjectActive(s) ? self.lock.withLock { self.sceneBookmarkNames } : [])
        let activeSaved =
          self.isBridgeProjectActive(s)
          ? self.lock.withLock { self.savedBookmarks }
          : self.loadLocalSavedBookmarks(s)
        s.setState(key: "viewerBookmarkName", value: "")
        self.syncBookmarkState(s, sceneList: loadedBms, savedList: activeSaved)
        applyLayerState(s, layers: effectiveLayers, hidden: hidden, solo: soloCur, filter: filter)
        let hadSolar = readBool(s, "hasSolar", false)
        let fallbackSolar = self.lock.withLock { self.lastViewerSolar }
        if hasSolar, !solarRaw.isEmpty, solarRaw != "{}",
          let solar = parseJsonObject(solarRaw)
        {
          applySolarMeta(s, solar: solar, preserveUserTime: hadSolar)
        } else if let fallbackSolar, self.sidecarFiniteNumber(fallbackSolar["latitude"]) != nil {
          applySolarMeta(s, solar: fallbackSolar, preserveUserTime: hadSolar)
        } else if !hadSolar {
          s.setState(key: "hasSolar", value: "false")
          s.setState(key: "timeOfDayExpr", value: "")
          let curMood = readStr(s, "viewMood", "").trimmingCharacters(in: .whitespacesAndNewlines)
          if isNumericMood(curMood) {
            s.setState(key: "viewMood", value: self.lock.withLock { self.lastViewerMood })
          }
        }
        s.setState(key: "isLoadingModel", value: "false")
        let started = self.lock.withLock { () -> Double in
          let v = self.scriptCompileStartedAt
          self.scriptCompileStartedAt = 0
          return v
        }
        let isUrlPending = self.lock.withLock { self.pendingCompile?.kind == "url" }
        var elapsedLabel = ""
        if started > 0 && (!readStr(s, "inlineCode", "").isEmpty || !isUrlPending) {
          let ms = max(1, Int(((Date().timeIntervalSince1970 - started) * 1000.0).rounded()))
          elapsedLabel = ms >= 1000 ? String(format: "%.1f s", Double(ms) / 1000.0) : "\(ms) ms"
          s.setState(key: "compileMsLabel", value: elapsedLabel)
        }
        self.completePendingCompileOnMain(box, store: s, elapsedLabel: elapsedLabel)
      }

      let toReplay = lock.withLock { () -> [String] in
        if queuedReplayPatchJsons.isEmpty || replayingPatches { return [] }
        replayingPatches = true
        let copy = queuedReplayPatchJsons
        queuedReplayPatchJsons.removeAll()
        return copy
      }
      if !toReplay.isEmpty {
        Task {
          var replayErr: String?
          defer { self.lock.withLock { self.replayingPatches = false } }
          for patchJson in toReplay {
            guard var obj = self.parseJsonObject(patchJson) else {
              replayErr = "Invalid saved patch JSON"
              break
            }
            obj["autoAccept"] = true
            let payloadStr = self.stringifyJson(obj)
            do {
              let receipt = try await self.dispatchSceneEdit(box, payloadJson: payloadStr)
              if !self.parseArgBool(receipt["applied"]) {
                let err = receipt["error"] ?? ""
                replayErr = err.isEmpty ? "Failed to apply saved patch" : err
                break
              }
            } catch {
              replayErr = error.localizedDescription
              break
            }
          }
          if let err = replayErr, !err.isEmpty {
            self.reportPatchFailure(box, prefix: "Patch replay failed", message: err)
          }
        }
      }
      return nil
    }

    reg.register("studio.onMeshClick") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      if readStr(rawStore, "spatialMeasure", "none") == "tape" {
        return nil
      }
      let canSelect =
        (readBool(rawStore, "drawerOpen", false) && readStr(rawStore, "activeTab", "edit") == "edit")
        || readBool(rawStore, "frameOpen", false)
        || readBool(rawStore, "photoMode", false)
      if !canSelect {
        applySelection(box, selections: [])
        return nil
      }
      let mesh = (call.args["mesh"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if mesh.isEmpty {
        applySelection(box, selections: [])
        return nil
      }
      let hitX = sanitizeFinite(Double(call.args["hitX"] ?? "") ?? 0.0)
      let hitY = sanitizeFinite(Double(call.args["hitY"] ?? "") ?? 0.0)
      let hitZ = sanitizeFinite(Double(call.args["hitZ"] ?? "") ?? 0.0)
      let hitNX = sanitizeFinite(Double(call.args["hitNX"] ?? "") ?? 0.0)
      let hitNY = sanitizeFinite(Double(call.args["hitNY"] ?? "") ?? 0.0)
      let hitNZ = sanitizeFinite(Double(call.args["hitNZ"] ?? "") ?? 0.0)
      let nodeIndex = parseArgInt(call.args["nodeIndex"]) ?? -1
      let prev = parseJsonArray(readStr(rawStore, "selections", "[]"))
      var next: [[String: Any]] = []
      let isSameSingle =
        prev.count == 1 && (prev.first as? [String: Any])?["mesh"] as? String == mesh
      if !isSameSingle {
        next.append([
          "mesh": mesh,
          "nodeIndex": nodeIndex,
          "hitX": hitX,
          "hitY": hitY,
          "hitZ": hitZ,
          "hitNX": hitNX,
          "hitNY": hitNY,
          "hitNZ": hitNZ,
          "coordsLabel": String(format: "%.2f, %.2f, %.2f", locale: posixLocale, hitX, hitY, hitZ),
        ])
      }
      applySelection(box, selections: next)
      return nil
    }

    reg.register("studio.clearSelection") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      applySelection(StoreBox(rawStore), selections: [])
      return nil
    }

    reg.register("studio.removeSelection") { [self] call in
      guard let rawStore = call.stateStore, let mesh = call.args["mesh"] else { return nil }
      let prev = parseJsonArray(readStr(rawStore, "selections", "[]"))
      let next = prev.compactMap { $0 as? [String: Any] }.filter { ($0["mesh"] as? String) != mesh }
      applySelection(StoreBox(rawStore), selections: next)
      return nil
    }

    reg.register("studio.toggleLayer") { [self] call in
      guard let rawStore = call.stateStore, let name = call.args["name"] else { return nil }
      postState(StoreBox(rawStore)) { [self] s in
        let layers = parseStringArray(readStr(s, "layerNames", "[]"))
        guard layers.contains(name) else { return }
        let solo = readStr(s, "soloLayer", "")
        let nextHidden: [String]
        if !solo.isEmpty && layers.contains(solo) {
          nextHidden = (name == solo) ? layers : layers.filter { $0 != solo && $0 != name }
        } else {
          var hidden = Set(parseStringArray(readStr(s, "hiddenLayerList", "[]")))
          if hidden.remove(name) == nil { hidden.insert(name) }
          nextHidden = Array(hidden)
        }
        let filter = readStr(s, "layerFilter", "")
        applyLayerState(s, layers: layers, hidden: nextHidden, solo: "", filter: filter)
      }
      return nil
    }

    reg.register("studio.soloLayer") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let name = (call.args["name"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      postState(StoreBox(rawStore)) { [self] s in
        let layers = parseStringArray(readStr(s, "layerNames", "[]"))
        let hidden = parseStringArray(readStr(s, "hiddenLayerList", "[]"))
        let cur = readStr(s, "soloLayer", "")
        let nextSolo: String
        if name.isEmpty || cur == name {
          nextSolo = ""
        } else if layers.contains(name) {
          nextSolo = name
        } else {
          nextSolo = cur
        }
        let filter = readStr(s, "layerFilter", "")
        applyLayerState(s, layers: layers, hidden: hidden, solo: nextSolo, filter: filter)
      }
      return nil
    }

    reg.register("studio.showAllLayers") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      postState(StoreBox(rawStore)) { [self] s in
        let layers = parseStringArray(readStr(s, "layerNames", "[]"))
        let filter = readStr(s, "layerFilter", "")
        applyLayerState(s, layers: layers, hidden: [], solo: "", filter: filter)
      }
      return nil
    }

    reg.register("studio.hideAllLayers") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      postState(StoreBox(rawStore)) { [self] s in
        let layers = parseStringArray(readStr(s, "layerNames", "[]"))
        let filter = readStr(s, "layerFilter", "")
        applyLayerState(s, layers: layers, hidden: layers, solo: "", filter: filter)
      }
      return nil
    }

    reg.register("studio.setLayerFilter") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let query = call.args["query"] ?? ""
      postState(StoreBox(rawStore)) { [self] s in
        let layers = parseStringArray(readStr(s, "layerNames", "[]"))
        let hidden = parseStringArray(readStr(s, "hiddenLayerList", "[]"))
        let solo = readStr(s, "soloLayer", "")
        applyLayerState(s, layers: layers, hidden: hidden, solo: solo, filter: query)
      }
      return nil
    }

    reg.register("studio.setTimeOfDay") { [self] call in
      guard let rawStore = call.stateStore,
        let raw = Double(call.args["hour"] ?? ""), raw.isFinite
      else { return nil }
      let h = max(0.0, min(24.0, raw))
      let mood = normalizeSolarMood(call.args["mood"])
      postState(StoreBox(rawStore)) { [self] s in
        let prevMood = readStr(s, "viewMood", "").trimmingCharacters(in: .whitespacesAndNewlines)
        s.setState(key: "timeOfDay", value: String(h))
        s.setState(key: "timeOfDayLabel", value: formatHour(h))
        if !mood.isEmpty {
          s.setState(key: "timeOfDayExpr", value: mood)
          s.setState(key: "viewMood", value: mood)
        } else {
          let hourStr = String(h)
          s.setState(key: "timeOfDayExpr", value: hourStr)
          if !prevMood.isEmpty {
            s.setState(key: "viewMood", value: hourStr)
          }
        }
      }
      return nil
    }

    reg.register("studio.setSolarDate") { [self] call in
      guard let rawStore = call.stateStore,
        let raw = call.args["date"]?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty
      else { return nil }
      postState(StoreBox(rawStore)) { [self] s in
        let lat = readDouble(s, "solarLatitude", 37.8)
        let lon = readDouble(s, "solarLongitude", -122.25)
        let tz = readDouble(s, "solarTz", self.localTzOffsetHours())
        let (sr, ss) = computeSunHours(latDeg: lat, lonDeg: lon, tz: tz, isoDate: raw)
        s.setState(key: "solarDate", value: raw)
        s.setState(key: "sunriseHour", value: String(sr))
        s.setState(key: "sunsetHour", value: String(ss))
        s.setState(key: "sunriseLabel", value: formatHour(sr))
        s.setState(key: "sunsetLabel", value: formatHour(ss))
      }
      return nil
    }

    reg.register("studio.onCameraChange") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let orbit = call.args["orbit"] ?? ""
      let target = (call.args["target"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let phi = (Double(call.args["phi"] ?? "")).flatMap { $0.isFinite ? $0 : nil }
      let pitchDeg = (Double(call.args["pitchDeg"] ?? "")).flatMap { $0.isFinite ? $0 : nil }
      postState(StoreBox(rawStore)) { [self] s in
        let nav = readStr(s, "navigation", "orbit")
        if (nav == "walkthrough" || nav == "fly"), let p = pitchDeg {
          lock.withLock { lastWalkPitchDeg = p }
          s.setState(key: "frameIsLevel", value: abs(p) <= 0.75 ? "true" : "false")
          return
        }
        if frameParseTargetMeters(target) != nil {
          lock.withLock { lastCameraTarget = target }
        }
        if !orbit.isEmpty { s.setState(key: "lastCameraOrbit", value: orbit) }
        let leveled = phi.map { abs($0 - 90.0) <= 0.75 } ?? (!orbit.isEmpty ? frameIsLevelOrbit(orbit) : readBool(s, "frameIsLevel", false))
        s.setState(key: "frameIsLevel", value: leveled ? "true" : "false")
      }
      return nil
    }

    reg.register("studio.setNavigation") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let raw = call.args["mode"] ?? "orbit"
      let mode = (raw == "walkthrough" || raw == "fly") ? raw : "orbit"
      postState(StoreBox(rawStore)) { [self] s in
        lock.withLock { lastWalkPitchDeg = .nan }
        s.setState(key: "navigation", value: mode)
        s.setState(key: "cameraLensShift", value: "0")
        if mode == "orbit" {
          s.setState(key: "fieldOfView", value: readStr(s, "defaultFieldOfView", ""))
        }
      }
      return nil
    }

    reg.register("studio.levelCamera") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      postState(StoreBox(rawStore)) { [self] s in
        let nav = readStr(s, "navigation", "orbit")
        s.setState(key: "viewerBookmarkName", value: "")
        if nav == "walkthrough" || nav == "fly" {
          let pitch = lock.withLock { lastWalkPitchDeg }
          if pitch.isFinite {
            let wf = readDouble(s, "walkFov", 70.0)
            let fov = (wf >= 12.0 && wf <= 110.0) ? wf : 70.0
            let existingShift = readDouble(s, "cameraLensShift", 0.0)
            let res = frameTiltToLensShift(pitchDeg: pitch, fovDeg: fov, existingShift: existingShift)
            s.setState(key: "cameraLensShift", value: String(res.shift))
            lock.withLock { lastWalkPitchDeg = 0.0 }
          }
          emitCameraAction(s, ["level": true, "jump": true])
          s.setState(key: "frameIsLevel", value: "true")
          return
        }
        let cur = readStr(s, "lastCameraOrbit", "")
        let curOrbit = cur.isEmpty ? readStr(s, "pinnedCameraOrbit", "") : cur
        let trackedTarget = lock.withLock { lastCameraTarget }
        let curTarget = trackedTarget.isEmpty ? readStr(s, "pinnedCameraTarget", "") : trackedTarget
        if let po = frameParseOrbit(curOrbit), abs(po.phi - 90.0) > 0.75 {
          if let pt = frameParseTargetMeters(curTarget), let radiusM = frameParseMeters(po.radius), radiusM > 0.001 {
            let fov = frameParseAngleDeg(readStr(s, "fieldOfView", "")).map { max(12.0, min(110.0, $0)) } ?? 30.0
            let existingShift = readDouble(s, "cameraLensShift", 0.0)
            let res = frameTiltToLensShift(pitchDeg: po.phi - 90.0, fovDeg: fov, existingShift: existingShift)
            let dRad = res.absorbedDeltaDeg * Double.pi / 180.0
            let nextRadius = max(0.01, radiusM * cos(dRad))
            let nextTargetY = pt.y - radiusM * sin(dRad)
            let nextOrbit = String(format: "%.2fdeg 90deg %.4fm", locale: posixLocale, po.theta, nextRadius)
            let nextTarget = String(format: "%.4fm %.4fm %.4fm", locale: posixLocale, pt.x, nextTargetY, pt.z)
            s.setState(key: "cameraLensShift", value: String(res.shift))
            s.setState(key: "pinnedCameraOrbit", value: nextOrbit)
            s.setState(key: "lastCameraOrbit", value: nextOrbit)
            s.setState(key: "pinnedCameraTarget", value: nextTarget)
            lock.withLock { lastCameraTarget = nextTarget }
            s.setState(key: "frameIsLevel", value: "true")
            emitCameraAction(s, ["level": true, "orbit": nextOrbit, "target": nextTarget, "jump": true])
            return
          }
          let leveled = frameLevelOrbit(curOrbit)
          s.setState(key: "cameraLensShift", value: "0")
          s.setState(key: "pinnedCameraOrbit", value: leveled)
          s.setState(key: "lastCameraOrbit", value: leveled)
          s.setState(key: "frameIsLevel", value: "true")
          emitCameraAction(s, ["level": true, "orbit": leveled])
          return
        }
        let leveled = frameLevelOrbit(curOrbit)
        s.setState(key: "pinnedCameraOrbit", value: leveled)
        s.setState(key: "lastCameraOrbit", value: leveled)
        s.setState(key: "frameIsLevel", value: "true")
        emitCameraAction(s, ["level": true, "orbit": leveled])
      }
      return nil
    }

    reg.register("studio.setLensMm") { [self] call in
      guard let rawStore = call.stateStore,
        let mm = Double(call.args["mm"] ?? ""), mm.isFinite, mm > 0
      else { return nil }
      let deg = max(12, min(100, Int((2.0 * atan(12.0 / mm) * 180.0 / Double.pi).rounded())))
      postState(StoreBox(rawStore)) { [self] s in
        let nav = readStr(s, "navigation", "orbit")
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "maxFieldOfView", value: "100deg")
        s.setState(key: "frameLensMm", value: String(Int(mm.rounded())))
        if nav == "walkthrough" || nav == "fly" {
          s.setState(key: "walkFov", value: String(deg))
        } else {
          s.setState(key: "fieldOfView", value: "\(deg)deg")
        }
      }
      return nil
    }

    reg.register("studio.setEyeHeight") { [self] call in
      guard let rawStore = call.stateStore,
        let raw = Double(call.args["meters"] ?? ""), raw.isFinite
      else { return nil }
      let meters = max(0.4, min(4.0, raw))
      postState(StoreBox(rawStore)) { [self] s in
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "frameEyeHeight", value: String(meters))
        emitCameraAction(s, ["eyeHeight": meters])
      }
      return nil
    }

    reg.register("studio.centerOnSelection") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let sels = parseJsonArray(readStr(rawStore, "selections", "[]"))
      guard let sel = sels.last as? [String: Any] else { return nil }
      let hx = (sel["hitX"] as? NSNumber)?.doubleValue ?? 0.0
      let hy = (sel["hitY"] as? NSNumber)?.doubleValue ?? 0.0
      let hz = (sel["hitZ"] as? NSNumber)?.doubleValue ?? 0.0
      let target = String(format: "%.4fm %.4fm %.4fm", locale: posixLocale, hx, hy, hz)
      let rawMesh = (sel["mesh"] as? String) ?? ""
      let meshName = rawMesh.isEmpty ? "selection" : rawMesh
      postState(box) { [self] s in
        let cur = readStr(s, "lastCameraOrbit", "")
        let curOrbit = cur.isEmpty ? readStr(s, "pinnedCameraOrbit", "") : cur
        let orbit = readBool(s, "frameIsLevel", false) ? frameLevelOrbit(curOrbit) : curOrbit
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "navigation", value: "orbit")
        s.setState(key: "pinnedCameraTarget", value: target)
        lock.withLock {
          lastCameraTarget = target
          lastWalkPitchDeg = .nan
        }
        if !orbit.isEmpty { s.setState(key: "pinnedCameraOrbit", value: orbit) }
        var act: [String: Any] = ["target": target]
        if !orbit.isEmpty { act["orbit"] = orbit }
        emitCameraAction(s, act)
      }
      showToast(box, "Centered on \(meshName)")
      return nil
    }

    reg.register("studio.squareUpSelection") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let sels = parseJsonArray(readStr(rawStore, "selections", "[]"))
      guard let sel = sels.last as? [String: Any] else { return nil }
      let hx = (sel["hitX"] as? NSNumber)?.doubleValue ?? 0.0
      let hy = (sel["hitY"] as? NSNumber)?.doubleValue ?? 0.0
      let hz = (sel["hitZ"] as? NSNumber)?.doubleValue ?? 0.0
      let nx = (sel["hitNX"] as? NSNumber)?.doubleValue ?? 0.0
      let nz = (sel["hitNZ"] as? NSNumber)?.doubleValue ?? 0.0
      let target = String(format: "%.4fm %.4fm %.4fm", locale: posixLocale, hx, hy, hz)
      let rawMesh = (sel["mesh"] as? String) ?? ""
      let meshName = rawMesh.isEmpty ? "surface" : rawMesh
      let cur = readStr(rawStore, "lastCameraOrbit", "")
      let curOrbit = cur.isEmpty ? readStr(rawStore, "pinnedCameraOrbit", "") : cur
      let radius = frameParseOrbit(curOrbit)?.radius ?? "auto"
      let hasNormal = nx.isFinite && nz.isFinite && hypot(nx, nz) >= 0.15
      let nextOrbit =
        hasNormal
        ? String(format: "%.2fdeg 90deg %@", locale: posixLocale, atan2(nx, nz) * 180.0 / Double.pi, radius)
        : frameLevelOrbit(curOrbit)
      postState(box) { [self] s in
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "navigation", value: "orbit")
        s.setState(key: "pinnedCameraTarget", value: target)
        lock.withLock {
          lastCameraTarget = target
          lastWalkPitchDeg = .nan
        }
        s.setState(key: "pinnedCameraOrbit", value: nextOrbit)
        s.setState(key: "lastCameraOrbit", value: nextOrbit)
        s.setState(key: "frameIsLevel", value: "true")
        emitCameraAction(s, ["target": target, "orbit": nextOrbit, "level": true])
      }
      showToast(box, hasNormal ? "Squared up to \(meshName)" : "Surface normal unavailable — centered & leveled")
      return nil
    }

    reg.register("studio.onBookmarkChange") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let name = call.args["name"] ?? ""
      let rawShift = Double(call.args["lensShift"] ?? "").flatMap { $0.isFinite ? $0 : nil }
      postState(StoreBox(rawStore)) { s in
        s.setState(key: "activeBookmark", value: name)
        if let sh = rawShift {
          s.setState(key: "cameraLensShift", value: String(max(-0.35, min(0.35, sh))))
        }
      }
      return nil
    }

    reg.register("studio.selectBookmark") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let name = (call.args["name"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !name.isEmpty else { return nil }
      let match = lock.withLock {
        savedBookmarks.first { (($0["name"] as? String) ?? "").lowercased() == name.lowercased() }
      }
      let matchJson = match.map { stringifyJson($0) }
      postState(StoreBox(rawStore)) { [self] s in
        s.setState(key: "activeBookmark", value: name)
        guard let mj = matchJson, let m = parseJsonObject(mj) else {
          lock.withLock { lastWalkPitchDeg = .nan }
          s.setState(key: "viewerBookmarkName", value: name)
          s.setState(key: "cameraLensShift", value: "0")
          return
        }
        s.setState(key: "viewerBookmarkName", value: "")
        let rawNavStr = (m["navigation"] as? String) ?? ""
        let rawNav = rawNavStr.isEmpty ? "orbit" : rawNavStr
        let orbit = (m["orbit"] as? String) ?? ""
        let target = (m["target"] as? String) ?? ""
        let hasEyePos = ((m["eyePosition"] as? [Any])?.count ?? 0) >= 3
        let nav = ((rawNav == "walkthrough" || rawNav == "fly") && !hasEyePos && !orbit.isEmpty) ? "orbit" : rawNav
        s.setState(key: "navigation", value: nav)
        if !orbit.isEmpty {
          s.setState(key: "pinnedCameraOrbit", value: orbit)
          s.setState(key: "frameIsLevel", value: frameIsLevelOrbit(orbit) ? "true" : "false")
        }
        if !target.isEmpty { s.setState(key: "pinnedCameraTarget", value: target) }
        let matchPitch = (m["pitchDeg"] as? NSNumber)?.doubleValue
        lock.withLock {
          if !target.isEmpty { lastCameraTarget = target }
          lastWalkPitchDeg = (matchPitch != nil && matchPitch!.isFinite) ? matchPitch! : .nan
        }
        if let fov = (m["fovDeg"] as? NSNumber)?.doubleValue, fov.isFinite {
          s.setState(key: "maxFieldOfView", value: "100deg")
          if nav == "walkthrough" || nav == "fly" {
            s.setState(key: "walkFov", value: String(Int(fov.rounded())))
          } else {
            s.setState(key: "fieldOfView", value: "\(fov)deg")
          }
        }
        if let eh = (m["eyeHeight"] as? NSNumber)?.doubleValue, eh.isFinite {
          s.setState(key: "frameEyeHeight", value: String(eh))
        }
        let rawShift = (m["lensShift"] as? NSNumber)?.doubleValue
        let sh = (rawShift != nil && rawShift!.isFinite) ? max(-0.35, min(0.35, rawShift!)) : 0.0
        s.setState(key: "cameraLensShift", value: String(sh))
        var act: [String: Any] = ["jump": true]
        if !orbit.isEmpty { act["orbit"] = orbit }
        if !target.isEmpty { act["target"] = target }
        if let ep = m["eyePosition"] { act["eyePosition"] = ep }
        if let yaw = m["yawDeg"] { act["yawDeg"] = yaw }
        if let pitch = m["pitchDeg"] { act["pitchDeg"] = pitch }
        if let eh = m["eyeHeight"] { act["eyeHeight"] = eh }
        emitCameraAction(s, act)
      }
      return nil
    }

    reg.register("studio.saveBookmarkView") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let name = String(
        (call.args["name"] ?? "")
          .components(separatedBy: .whitespacesAndNewlines)
          .filter { !$0.isEmpty }
          .joined(separator: " ")
          .prefix(80))
      guard !name.isEmpty else {
        showToast(box, "Enter a name to save this view")
        return nil
      }
      let nav = readStr(rawStore, "navigation", "orbit")
      let cur = readStr(rawStore, "lastCameraOrbit", "")
      let orbit = cur.isEmpty ? readStr(rawStore, "pinnedCameraOrbit", "") : cur
      let target = readStr(rawStore, "pinnedCameraTarget", "")
      let fov: Double? =
        (nav == "walkthrough" || nav == "fly")
        ? readDouble(rawStore, "walkFov", 70.0)
        : Double(readStr(rawStore, "fieldOfView", "").replacingOccurrences(of: "deg", with: "").trimmingCharacters(in: .whitespaces))
      var entry: [String: Any] = ["name": name, "navigation": nav]
      if !orbit.isEmpty { entry["orbit"] = orbit }
      if !target.isEmpty { entry["target"] = target }
      if let f = fov, f.isFinite, f >= 12.0, f <= 110.0 { entry["fovDeg"] = f }
      if nav == "walkthrough" || nav == "fly" {
        entry["eyeHeight"] = readDouble(rawStore, "frameEyeHeight", 1.65)
      }
      let sh = readDouble(rawStore, "cameraLensShift", 0.0)
      if sh.isFinite && abs(sh) > 1e-4 { entry["lensShift"] = max(-0.35, min(0.35, sh)) }
      let existed = lock.withLock {
        mergeBookmarkNameList(sceneList: sceneBookmarkNames, savedList: savedBookmarks)
          .contains { $0.lowercased() == name.lowercased() }
      }
      if isBridgeProjectActive(rawStore) {
        let base = normalizeBaseUrl(readStr(rawStore, "bridgeUrl", ""))
        let body = (try? JSONSerialization.data(withJSONObject: entry)) ?? Data()
        Task { [self] in
          do {
            let (code, respStr) = try await httpRequest(
              method: "POST",
              urlStr: apiUrl(base, "/project/bookmarks"),
              headers: ["Content-Type": "application/json"],
              body: body)
            guard let parsed = parseJsonObject(respStr), (200...299).contains(code),
              jsonBool(parsed["ok"])
            else {
              let msg = (parseJsonObject(respStr)?["error"] as? String) ?? "Failed to save view"
              showToast(box, "Save view failed: \(msg)")
              return
            }
            let list = (parsed["savedBookmarks"] as? [Any])?.compactMap { $0 as? [String: Any] } ?? []
            let listJson = stringifyJson(list)
            postState(box) { [self] s in
              let decoded = parseJsonArray(listJson).compactMap { $0 as? [String: Any] }
              let sc = self.lock.withLock { self.sceneBookmarkNames }
              self.syncBookmarkState(s, sceneList: sc, savedList: decoded)
              s.setState(key: "activeBookmark", value: name)
              s.setState(key: "viewerBookmarkName", value: "")
              s.setState(key: "frameSaveOpen", value: "false")
              s.setState(key: "frameSaveName", value: "")
            }
            showToast(box, (existed ? "Updated \"" : "Saved \"") + name + "\"")
          } catch {
            showToast(box, "Save view failed: \(error.localizedDescription)")
          }
        }
        return nil
      }
      let nextJson: String = lock.withLock {
        var curList = savedBookmarks
        if let idx = curList.firstIndex(where: { (($0["name"] as? String) ?? "").lowercased() == name.lowercased() }) {
          curList[idx] = entry
        } else {
          curList.append(entry)
        }
        if curList.count > 64 { curList = Array(curList.suffix(64)) }
        savedBookmarks = curList
        return stringifyJson(curList)
      }
      defaults.set(nextJson, forKey: bookmarkStorageKey(rawStore))
      postState(box) { [self] s in
        let decoded = parseJsonArray(nextJson).compactMap { $0 as? [String: Any] }
        let sc = self.lock.withLock { self.sceneBookmarkNames }
        self.syncBookmarkState(s, sceneList: sc, savedList: decoded)
        s.setState(key: "activeBookmark", value: name)
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "frameSaveOpen", value: "false")
        s.setState(key: "frameSaveName", value: "")
      }
      showToast(box, (existed ? "Updated \"" : "Saved \"") + name + "\"")
      return nil
    }

    reg.register("studio.autoFrameShot") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      if !readBool(rawStore, "hasModel", false) || readBool(rawStore, "frameAutoBusy", false) { return nil }
      let useBridge = isBridgeProjectActive(rawStore) && lock.withLock { bridgeCapabilities.contains("auto-frame") }
      let useDirect = isDirectReady(rawStore)
      if !useBridge && !useDirect {
        postState(box) { [self] s in
          s.setState(key: "frameAutoError", value: "Connect a Direct API key or bridge --frame-cmd in AI Settings to use Auto-frame.")
          if readBool(s, "photoOpen", false) {
            syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
          }
          openAutoFrameBackendModal(s)
        }
        return nil
      }
      let nav0 = readStr(rawStore, "navigation", "orbit")
      let curOrbit0 = readStr(rawStore, "lastCameraOrbit", "")
      var undo: [String: Any] = [
        "navigation": nav0,
        "orbit": curOrbit0.isEmpty ? readStr(rawStore, "pinnedCameraOrbit", "") : curOrbit0,
        "target": readStr(rawStore, "pinnedCameraTarget", ""),
        "fieldOfView": readStr(rawStore, "fieldOfView", ""),
        "maxFieldOfView": readStr(rawStore, "maxFieldOfView", ""),
        "walkFov": readInt(rawStore, "walkFov", 70),
        "eyeHeight": readDouble(rawStore, "frameEyeHeight", 1.65),
        "cameraLensShift": readDouble(rawStore, "cameraLensShift", 0.0),
        "frameLensMm": readInt(rawStore, "frameLensMm", 0),
        "frameIsLevel": readBool(rawStore, "frameIsLevel", false),
        "activeBookmark": readStr(rawStore, "activeBookmark", ""),
      ]
      if nav0 == "walkthrough" || nav0 == "fly",
        let wpStr = lock.withLock({ lastWalkPoseJson }),
        let wp = parseJsonObject(wpStr)
      {
        if let ep = wp["eyePosition"] as? [Any], ep.count >= 3 { undo["eyePosition"] = ep }
        if let yaw = (wp["yawDeg"] as? NSNumber)?.doubleValue, yaw.isFinite { undo["yawDeg"] = yaw }
        if let pitch = (wp["pitchDeg"] as? NSNumber)?.doubleValue, pitch.isFinite { undo["pitchDeg"] = pitch }
        if let eh = (wp["eyeHeight"] as? NSNumber)?.doubleValue, eh.isFinite { undo["eyeHeight"] = eh }
      }
      let undoStr = stringifyJson(undo)
      let (gen, prevTask) = lock.withLock { () -> (Int, Task<Void, Never>?) in
        frameAutoGen += 1
        frameUndoPoseJson = undoStr
        let prev = frameAutoTask
        frameAutoTask = nil
        return (frameAutoGen, prev)
      }
      prevTask?.cancel()
      postState(box) { [self] s in
        s.setState(key: "frameAutoBusy", value: "true")
        s.setState(key: "frameAutoError", value: "")
        s.setState(key: "frameAutoStatus", value: "Step 1/4 · Inspecting scene…")
        s.setState(key: "frameHasUndo", value: "true")
        if readBool(s, "photoMode", false) {
          s.setState(key: "frameOpen", value: "false")
          s.setState(key: "sunOpen", value: "false")
        }
        if readBool(s, "photoOpen", false) {
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
        }
      }
      let task = Task { [self] in
        let rawOrient = readStr(box.store, "photoOrientation", "")
        let vp = await MainActor.run { currentViewportPointsOnMain() }
        let orient = normalizePhotoOrientation(rawOrient, viewportWidth: vp.width, viewportHeight: vp.height)
        let aspectRatio = orient == "portrait" ? "3:4" : "4:3"
        let targetAspect = orient == "portrait" ? (3.0 / 4.0) : (4.0 / 3.0)
        var history: [String] = []
        var summaryJson: String?
        var appliedAny = false
        var appliedOnLastStep = false
        var lastNote = ""
        var hadError = false
        do {
          for step in 1...4 {
            if Task.isCancelled || lock.withLock({ frameAutoGen != gen }) { return }
            postState(box) { s in s.setState(key: "frameAutoStatus", value: "Step \(step)/4 · Capturing view…") }
            let snapJson = try await captureSilentSnapshot(box, maxDimension: 768, targetAspect: targetAspect)
            guard let snap = parseJsonObject(snapJson) else { throw StudioError("Invalid capture payload") }
            if Task.isCancelled || lock.withLock({ frameAutoGen != gen }) { return }
            if step == 1 && (nav0 == "walkthrough" || nav0 == "fly"),
              let wp = snap["walkPose"] as? [String: Any]
            {
              lock.withLock {
                guard frameAutoGen == gen, let curStr = frameUndoPoseJson, var updated = parseJsonObject(curStr) else { return }
                if let ep = wp["eyePosition"] as? [Any], ep.count >= 3 { updated["eyePosition"] = ep }
                if let yaw = (wp["yawDeg"] as? NSNumber)?.doubleValue, yaw.isFinite { updated["yawDeg"] = yaw }
                if let pitch = (wp["pitchDeg"] as? NSNumber)?.doubleValue, pitch.isFinite { updated["pitchDeg"] = pitch }
                if let eh = (wp["eyeHeight"] as? NSNumber)?.doubleValue, eh.isFinite { updated["eyeHeight"] = eh }
                frameUndoPoseJson = stringifyJson(updated)
              }
            }
            if summaryJson == nil {
              summaryJson = await fetchAutoFrameSceneSummaryJson(box)
              if Task.isCancelled || lock.withLock({ frameAutoGen != gen }) { return }
            }
            let nav = readStr(box.store, "navigation", "orbit")
            let co = readStr(box.store, "lastCameraOrbit", "")
            let curOrbit = co.isEmpty ? readStr(box.store, "pinnedCameraOrbit", "") : co
            let curTarget = readStr(box.store, "pinnedCameraTarget", "")
            let sels = parseJsonArray(readStr(box.store, "selections", "[]")).compactMap { ($0 as? [String: Any])?["mesh"] as? String }.prefix(8)
            let summaryObj: Any = summaryJson.flatMap { parseJsonObject($0) } ?? NSNull()
            postState(box) { s in s.setState(key: "frameAutoStatus", value: "Step \(step)/4 · Evaluating framing…") }
            let b64 = (snap["imageBase64"] as? String) ?? ""
            let mime = (snap["mimeType"] as? String) ?? "image/png"
            let fov = (snap["fovDeg"] as? NSNumber)?.doubleValue ?? 30.0
            let proposal: [String: Any]
            if useBridge {
              let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
              let reqObj: [String: Any] = [
                "imageBase64": b64,
                "mimeType": mime,
                "step": step,
                "maxSteps": 4,
                "navigation": nav,
                "orbit": curOrbit,
                "target": curTarget,
                "fovDeg": fov,
                "orientation": orient,
                "aspectRatio": aspectRatio,
                "activeBookmark": readStr(box.store, "activeBookmark", ""),
                "selection": Array(sels),
                "history": history,
                "sceneSummary": summaryObj,
              ]
              let body = try JSONSerialization.data(withJSONObject: reqObj)
              let (code, text) = try await httpRequest(method: "POST", urlStr: apiUrl(base, "/project/frame"), headers: ["Content-Type": "application/json"], body: body)
              guard let parsed = parseJsonObject(text), (200...299).contains(code), jsonBool(parsed["ok"]),
                let prop = parsed["proposal"] as? [String: Any]
              else {
                throw StudioError((parseJsonObject(text)?["error"] as? String) ?? "Auto-frame HTTP \(code)")
              }
              proposal = try parseAutoFrameJsonObj(prop)
            } else {
              let ctx: [String: Any] = [
                "step": step,
                "maxSteps": 4,
                "navigation": nav,
                "orbit": curOrbit,
                "target": curTarget,
                "fovDeg": fov,
                "orientation": orient,
                "aspectRatio": aspectRatio,
                "activeBookmark": readStr(box.store, "activeBookmark", ""),
                "selection": Array(sels),
                "previousCritiques": Array(history.suffix(4)),
                "sceneSummary": summaryObj,
              ]
              let userText = "Evaluate the attached viewport screenshot and return the next camera JSON:\n" + stringifyJson(ctx)
              let respText = try await callDirectVisionAutoFrame(box, imageBase64: b64, mimeType: mime, userText: userText)
              proposal = try parseAutoFrameText(respText)
            }
            if Task.isCancelled || lock.withLock({ frameAutoGen != gen }) { return }
            let done = (proposal["done"] as? Bool) ?? false
            if proposal["orbit"] != nil || proposal["target"] != nil || proposal["eyePosition"] != nil || proposal["fovDeg"] != nil {
              var copy = proposal
              copy["jump"] = true
              applyCameraRelay(box, rawJson: stringifyJson(copy))
              appliedAny = true
              appliedOnLastStep = true
            } else {
              appliedOnLastStep = false
            }
            let rawCrit = (proposal["critique"] as? String) ?? ""
            let note = rawCrit.isEmpty ? (done ? "Framing complete" : "Adjusted camera") : rawCrit
            lastNote = note
            history.append(note)
            postState(box) { s in s.setState(key: "frameAutoStatus", value: note) }
            if done { break }
            try await Task.sleep(nanoseconds: 350_000_000)
            appliedOnLastStep = false
          }
        } catch {
          if Task.isCancelled || lock.withLock({ frameAutoGen != gen }) { return }
          hadError = true
          let msg = String(error.localizedDescription.prefix(220))
          postState(box) { [self] s in
            s.setState(key: "frameAutoError", value: msg)
            s.setState(key: "frameAutoStatus", value: "")
            if readBool(s, "photoOpen", false) {
              syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
            }
          }
        }
        if lock.withLock({ frameAutoGen == gen }) {
          lock.withLock {
            frameAutoTask = nil
            if !appliedAny { frameUndoPoseJson = nil }
          }
          await postStateAsync(box) { s in
            s.setState(key: "frameAutoBusy", value: "false")
            if !appliedAny { s.setState(key: "frameHasUndo", value: "false") }
          }
          if !hadError {
            if appliedAny && readBool(box.store, "photoOpen", false) {
              if appliedOnLastStep { try? await Task.sleep(nanoseconds: 150_000_000) }
              if !Task.isCancelled && lock.withLock({ frameAutoGen == gen }) && readBool(box.store, "photoOpen", false) {
                startPhotoCapture(box, orientationOverride: orient)
              }
            } else if !appliedAny {
              showToast(box, lastNote.isEmpty ? "Framing already looks balanced" : lastNote)
            }
          }
        }
      }
      lock.withLock { if frameAutoGen == gen { frameAutoTask = task } }
      return nil
    }

    reg.register("studio.cancelAutoFrame") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let prev = lock.withLock { () -> Task<Void, Never>? in
        frameAutoGen += 1
        let t = frameAutoTask
        frameAutoTask = nil
        return t
      }
      prev?.cancel()
      postState(StoreBox(rawStore)) { s in
        s.setState(key: "frameAutoBusy", value: "false")
        s.setState(key: "frameAutoStatus", value: "Auto-frame canceled")
      }
      return nil
    }

    reg.register("studio.undoFrame") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let prevJson = lock.withLock { () -> String? in
        let j = frameUndoPoseJson
        frameUndoPoseJson = nil
        return j
      }
      guard let pj = prevJson else { return nil }
      let box = StoreBox(rawStore)
      postState(box) { [self] s in
        guard let prev = parseJsonObject(pj) else { return }
        s.setState(key: "viewerBookmarkName", value: "")
        let rawNav = (prev["navigation"] as? String) ?? ""
        let prevNav = rawNav.isEmpty ? "orbit" : rawNav
        let orbit = (prev["orbit"] as? String) ?? ""
        let target = (prev["target"] as? String) ?? ""
        s.setState(key: "navigation", value: prevNav)
        s.setState(key: "pinnedCameraOrbit", value: orbit)
        s.setState(key: "lastCameraOrbit", value: orbit)
        s.setState(key: "pinnedCameraTarget", value: target)
        let defFallback = readStr(s, "defaultCameraTarget", "")
        let prevPitch = (prev["pitchDeg"] as? NSNumber)?.doubleValue
        lock.withLock {
          lastCameraTarget = !target.isEmpty ? target : (!defFallback.isEmpty ? defFallback : sceneDefaultTarget)
          lastWalkPitchDeg = (prevPitch != nil && prevPitch!.isFinite) ? prevPitch! : .nan
        }
        s.setState(key: "fieldOfView", value: (prev["fieldOfView"] as? String) ?? "")
        s.setState(key: "maxFieldOfView", value: (prev["maxFieldOfView"] as? String) ?? "")
        s.setState(key: "walkFov", value: String((prev["walkFov"] as? NSNumber)?.intValue ?? 70))
        s.setState(key: "frameEyeHeight", value: String((prev["eyeHeight"] as? NSNumber)?.doubleValue ?? 1.65))
        s.setState(key: "cameraLensShift", value: String((prev["cameraLensShift"] as? NSNumber)?.doubleValue ?? 0.0))
        s.setState(key: "frameLensMm", value: String((prev["frameLensMm"] as? NSNumber)?.intValue ?? 0))
        s.setState(key: "frameIsLevel", value: jsonBool(prev["frameIsLevel"]) ? "true" : "false")
        s.setState(key: "activeBookmark", value: (prev["activeBookmark"] as? String) ?? "")
        s.setState(key: "frameHasUndo", value: "false")
        s.setState(key: "frameAutoStatus", value: "Restored previous view")
        s.setState(key: "frameAutoError", value: "")
        let eyeArr = (prev["eyePosition"] as? [Any]).flatMap { $0.count >= 3 ? $0 : nil }
        let isWalk = prevNav == "walkthrough" || prevNav == "fly"
        if !orbit.isEmpty || !target.isEmpty || (isWalk && eyeArr != nil) {
          var act: [String: Any] = ["jump": true]
          if !orbit.isEmpty { act["orbit"] = orbit }
          if !target.isEmpty { act["target"] = target }
          if isWalk {
            if let ep = eyeArr { act["eyePosition"] = ep }
            if let yaw = (prev["yawDeg"] as? NSNumber)?.doubleValue, yaw.isFinite { act["yawDeg"] = yaw }
            if let pitch = (prev["pitchDeg"] as? NSNumber)?.doubleValue, pitch.isFinite { act["pitchDeg"] = pitch }
            if let eh = (prev["eyeHeight"] as? NSNumber)?.doubleValue, eh.isFinite { act["eyeHeight"] = eh }
          }
          emitCameraAction(s, act)
        }
        if readBool(s, "photoOpen", false) {
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
          Task { [self] in
            try? await Task.sleep(nanoseconds: 150_000_000)
            if readBool(box.store, "photoOpen", false) {
              startPhotoCapture(box, orientationOverride: nil)
            }
          }
        }
      }
      return nil
    }

    reg.register("studio.dismissFrameError") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      postState(StoreBox(rawStore)) { [self] s in
        s.setState(key: "frameAutoError", value: "")
        if readBool(s, "photoOpen", false) {
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
        }
      }
      return nil
    }

    reg.register("studio.toggleCutaway") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      postState(StoreBox(rawStore)) { [self] s in
        let next = readStr(s, "cutawayMode", "auto") == "off" ? "auto" : "off"
        s.setState(key: "cutawayMode", value: next)
      }
      return nil
    }

    reg.register("studio.hideSelectedMeshes") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let sels = parseJsonArray(readStr(rawStore, "selections", "[]"))
      guard !sels.isEmpty else { return nil }
      var cur = parseStringArray(readStr(rawStore, "hiddenMeshList", "[]"))
      var seen = Set(cur)
      var added = 0
      for item in sels {
        let name = ((item as? [String: Any])?["mesh"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !name.isEmpty && seen.insert(name).inserted {
          cur.append(name)
          added += 1
        }
      }
      guard added > 0 else { return nil }
      let encoded = stringifyJson(cur)
      applySelection(box, selections: [])
      postState(box) { s in
        s.setState(key: "hiddenMeshList", value: encoded)
        s.setState(key: "hiddenMeshesStr", value: encoded)
      }
      showToast(box, "Hid \(added) " + (added == 1 ? "mesh" : "meshes"))
      return nil
    }

    reg.register("studio.restoreHiddenMeshes") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let cur = parseStringArray(readStr(rawStore, "hiddenMeshList", "[]"))
      guard !cur.isEmpty else { return nil }
      postState(box) { s in
        s.setState(key: "hiddenMeshList", value: "[]")
        s.setState(key: "hiddenMeshesStr", value: "")
      }
      showToast(box, "Restored hidden meshes")
      return nil
    }

    reg.register("studio.resetCamera") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      applySelection(box, selections: [])
      postState(box) { [self] s in
        let defOrbit = readStr(s, "defaultCameraOrbit", "")
        let defTarget = readStr(s, "defaultCameraTarget", "")
        let defFov = readStr(s, "defaultFieldOfView", "")
        let defMinFov = readStr(s, "defaultMinFieldOfView", "")
        let defMaxFov = readStr(s, "defaultMaxFieldOfView", "")
        s.setState(key: "navigation", value: "orbit")
        s.setState(key: "pinnedCameraOrbit", value: defOrbit)
        s.setState(key: "pinnedCameraTarget", value: defTarget)
        lock.withLock {
          lastCameraTarget = defTarget.isEmpty ? sceneDefaultTarget : defTarget
          lastWalkPitchDeg = .nan
        }
        s.setState(key: "minFieldOfView", value: defMinFov)
        s.setState(key: "maxFieldOfView", value: defMaxFov)
        s.setState(key: "fieldOfView", value: defFov)
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "hiddenMeshList", value: "[]")
        s.setState(key: "hiddenMeshesStr", value: "")
        s.setState(key: "frameLensMm", value: "0")
        s.setState(key: "frameIsLevel", value: "false")
        s.setState(key: "cameraResetKey", value: String(readInt(s, "cameraResetKey", 0) + 1))
      }
      return nil
    }

    reg.register("studio.loadDemo") { [self] call in
      guard let rawStore = call.stateStore,
        let id = call.args["id"]?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty
      else { return nil }
      let box = StoreBox(rawStore)
      cancelActiveDirectMediaBuild(box, resetEditing: true)
      Task { await self.loadDemoById(box, id: id) }
      return nil
    }

    reg.register("studio.setViewOption") { [self] call in
      guard let rawStore = call.stateStore, let key = call.args["key"] else { return nil }
      let raw = call.args["value"] ?? ""
      let box = StoreBox(rawStore)
      switch key {
      case "autoRotate":
        let next = parseArgBool(raw)
        postState(box) { [self] s in
          if next && readStr(s, "navigation", "orbit") == "walkthrough" {
            s.setState(key: "navigation", value: "orbit")
          }
          s.setState(key: "autoRotate", value: next ? "true" : "false")
        }
      case "exposure":
        guard let v = Double(raw), v.isFinite else { return nil }
        let clamped = max(0.4, min(2.5, v))
        let label = String(format: "%.2f", locale: posixLocale, clamped)
        postState(box) { s in
          s.setState(key: "viewExposureAuto", value: "false")
          s.setState(key: "viewExposure", value: String(clamped))
          s.setState(key: "viewExposureAttr", value: String(clamped))
          s.setState(key: "viewExposureLabel", value: label)
        }
      case "exposureAuto":
        let next = parseArgBool(raw)
        postState(box) { [self] s in
          let curRaw = Double(readStr(s, "viewExposure", "1.0")) ?? 1.0
          let cur = curRaw.isFinite ? max(0.0, curRaw) : 1.0
          let label = next ? "Auto" : String(format: "%.2f", locale: posixLocale, cur)
          s.setState(key: "viewExposureAuto", value: next ? "true" : "false")
          s.setState(key: "viewExposureAttr", value: next ? "auto" : String(cur))
          s.setState(key: "viewExposureLabel", value: label)
        }
      case "toneMapping":
        let tm = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard tm == "neutral" || tm == "aces" || tm == "agx" || tm == "reinhard" else { return nil }
        postState(box) { s in s.setState(key: "viewToneMapping", value: tm) }
      case "bloom":
        guard let v = Double(raw), v.isFinite else { return nil }
        let clamped = max(0.0, min(1.0, v))
        let label = String(format: "%.2f", locale: posixLocale, clamped)
        postState(box) { s in
          s.setState(key: "viewBloom", value: String(clamped))
          s.setState(key: "viewBloomLabel", value: label)
        }
      case "explode":
        guard let v = Double(raw), v.isFinite else { return nil }
        let clamped = max(0.0, min(1.0, v))
        let pct = Int((clamped * 100.0).rounded())
        postState(box) { s in
          s.setState(key: "explode", value: String(clamped))
          s.setState(key: "explodeLabel", value: "\(pct)%")
        }
      case "sectionAxis":
        let axis = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard axis == "none" || axis == "x" || axis == "y" || axis == "z" else { return nil }
        postState(box) { [self] s in
          s.setState(key: "sectionAxis", value: axis)
          s.setState(key: "sectionOffset", value: "0.5")
          s.setState(key: "sectionOffsetLabel", value: "50%")
          if axis == "none" {
            s.setState(key: "sectionFlipped", value: "false")
            s.setState(key: "sectionPlane", value: "none")
          } else {
            let flipped = readBool(s, "sectionFlipped", false)
            let signed = flipped ? "-\(axis)" : axis
            s.setState(key: "sectionPlane", value: signed)
          }
        }
      case "sectionOffset":
        guard let v = Double(raw), v.isFinite else { return nil }
        let clamped = max(0.0, min(1.0, v))
        let axis = readStr(rawStore, "sectionAxis", "none")
        guard axis == "x" || axis == "y" || axis == "z" else { return nil }
        let flipped = readBool(rawStore, "sectionFlipped", false)
        let signed = flipped ? "-\(axis)" : axis
        let meters = (clamped - 0.5) * 10.0
        let spec =
          abs(clamped - 0.5) < 0.005
          ? signed
          : String(format: "%@:%.2f", locale: posixLocale, signed, meters)
        let pct = Int((clamped * 100.0).rounded())
        postState(box) { s in
          s.setState(key: "sectionOffset", value: String(clamped))
          s.setState(key: "sectionOffsetLabel", value: "\(pct)%")
          s.setState(key: "sectionPlane", value: spec)
        }
      case "sectionFlip":
        let nextFlipped = parseArgBool(raw)
        postState(box) { [self] s in
          s.setState(key: "sectionFlipped", value: nextFlipped ? "true" : "false")
          let axis = readStr(s, "sectionAxis", "none")
          if axis == "x" || axis == "y" || axis == "z" {
            let offset = readDouble(s, "sectionOffset", 0.5)
            let signed = nextFlipped ? "-\(axis)" : axis
            let meters = (offset - 0.5) * 10.0
            let spec =
              abs(offset - 0.5) < 0.005
              ? signed
              : String(format: "%@:%.2f", locale: posixLocale, signed, meters)
            s.setState(key: "sectionPlane", value: spec)
          }
        }
      case "sectionCap":
        let rawNorm = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let norm: String
        switch rawNorm {
        case "solid", "true", "1": norm = "solid"
        case "none", "false", "0": norm = "none"
        default: return nil
        }
        postState(box) { s in
          s.setState(key: "sectionCap", value: norm)
        }
      case "spatialMeasure":
        let mode = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard mode == "none" || mode == "bounds" || mode == "tape" else { return nil }
        let readout = (mode == "bounds") ? "Bounds overlay active" : ""
        postState(box) { s in
          s.setState(key: "spatialMeasure", value: mode)
          s.setState(key: "measureReadout", value: readout)
        }
        if mode == "tape" {
          showToast(box, "Tape measure: tap two points on the model")
        } else if mode == "bounds" {
          showToast(box, "Bounds dimensions enabled")
        }
      default:
        break
      }
      return nil
    }

    reg.register("studio.clearMeasure") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      postState(box) { [self] s in
        s.setState(key: "measureReadout", value: "")
        s.setState(key: "measureClearRevision", value: String(readInt(s, "measureClearRevision", 0) + 1))
      }
      showToast(box, "Measurements cleared")
      return nil
    }

    reg.register("studio.onMeasureStart") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      if readStr(rawStore, "spatialMeasure", "none") == "tape" {
        postState(box) { s in s.setState(key: "measureReadout", value: "Point 1 set — tap second point") }
        showToast(box, "Point 1 set — tap a second point to measure")
      }
      return nil
    }

    reg.register("studio.onMeasureComplete") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let formatted = (call.args["formatted"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let meters = Double(call.args["distanceMeters"] ?? "")
      let label: String
      if !formatted.isEmpty {
        label = formatted
      } else if let m = meters, m.isFinite {
        label =
          m < 1.0
          ? String(format: "%.1f cm", locale: posixLocale, m * 100.0)
          : String(format: "%.2f m", locale: posixLocale, m)
      } else {
        label = ""
      }
      if !label.isEmpty {
        postState(box) { s in s.setState(key: "measureReadout", value: "Last: \(label)") }
        showToast(box, "Measured: \(label)")
      }
      return nil
    }

    reg.register("studio.resetView") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      applySelection(box, selections: [])
      postState(box) { [self] s in
        let savedViewerExposure = lock.withLock { lastViewerExposure }
        resetViewState(s)
        if let savedViewerExposure = savedViewerExposure {
          applyViewerExposure(s, viewer: savedViewerExposure)
        }
        let defOrbit = readStr(s, "defaultCameraOrbit", "")
        let defTarget = readStr(s, "defaultCameraTarget", "")
        let defFov = readStr(s, "defaultFieldOfView", "")
        let defMinFov = readStr(s, "defaultMinFieldOfView", "")
        let defMaxFov = readStr(s, "defaultMaxFieldOfView", "")
        s.setState(key: "navigation", value: "orbit")
        s.setState(key: "pinnedCameraOrbit", value: defOrbit)
        s.setState(key: "pinnedCameraTarget", value: defTarget)
        lock.withLock {
          lastCameraTarget = defTarget.isEmpty ? sceneDefaultTarget : defTarget
          lastWalkPitchDeg = .nan
        }
        s.setState(key: "minFieldOfView", value: defMinFov)
        s.setState(key: "maxFieldOfView", value: defMaxFov)
        s.setState(key: "fieldOfView", value: defFov)
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "hiddenMeshList", value: "[]")
        s.setState(key: "hiddenMeshesStr", value: "")
        s.setState(key: "frameLensMm", value: "0")
        s.setState(key: "frameIsLevel", value: "false")
        s.setState(key: "cameraResetKey", value: String(readInt(s, "cameraResetKey", 0) + 1))
      }
      return nil
    }

    reg.register("studio.closeProject") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      cancelActiveDirectMediaBuild(box, resetEditing: true)
      lock.withLock {
        pendingDirectImageName = ""
        pendingDirectImageData = nil
      }
      let cancelledFrame = lock.withLock { () -> Task<Void, Never>? in
        localOverrideSession = false
        frameAutoGen += 1
        frameUndoPoseJson = nil
        lastWalkPoseJson = nil
        let ft = frameAutoTask
        frameAutoTask = nil
        sceneBookmarkNames.removeAll()
        savedBookmarks.removeAll()
        return ft
      }
      cancelledFrame?.cancel()
      postState(box) { s in
        s.setState(key: "frameOpen", value: "false")
        s.setState(key: "frameAutoBusy", value: "false")
        s.setState(key: "frameAutoStatus", value: "")
        s.setState(key: "frameAutoError", value: "")
        s.setState(key: "frameHasUndo", value: "false")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "hiddenMeshList", value: "[]")
        s.setState(key: "hiddenMeshesStr", value: "")
        s.setState(key: "savedBookmarkCount", value: "0")
      }
      lock.withLock {
        queuedReplayPatchJsons.removeAll()
        activeBridgePendingPatchJsons.removeAll()
        localVersions.removeAll()
        localPatchUndoDepth = 0
        lastViewerMood = ""
        loadedDemoId = ""
        loadedDemoSource = ""
        activeModelConfigUrl = ""
        activeExplicitSidecar = nil
        activeSceneThreeLiveApplied = false
        scriptCompileStartedAt = 0
      }
      _ = clearPendingCompile()
      applySelection(box, selections: [])
      postState(box) { [self] s in
        resetViewState(s)
        clearCameraState(s)
        s.setState(key: "hasModel", value: "false")
        s.setState(key: "isLoadingModel", value: "false")
        s.setState(key: "modelUrl", value: "")
        s.setState(key: "inlineCode", value: "")
        s.setState(key: "compileMsLabel", value: "")
        s.setState(key: "scriptModalOpen", value: "false")
        s.setState(key: "scriptModalError", value: "")
        s.setState(key: "scriptModalDiskChanged", value: "false")
        s.setState(key: "activeDemoId", value: "")
        s.setState(key: "title", value: "Three-Live Studio")
        s.setState(key: "subtitle", value: "")
        s.setState(key: "entryFile", value: "")
        s.setState(key: "modelFile", value: "")
        s.setState(key: "modelBytesLabel", value: "0 B")
        s.setState(key: "meshCount", value: "0")
        s.setState(key: "triCount", value: "0")
        s.setState(key: "drawerOpen", value: "false")
        s.setState(key: "historyOpen", value: "false")
        s.setState(key: "layersOpen", value: "false")
        s.setState(key: "sunOpen", value: "false")
        s.setState(key: "frameOpen", value: "false")
        s.setState(key: "frameSaveOpen", value: "false")
        s.setState(key: "photoMode", value: "false")
        s.setState(key: "photoOpen", value: "false")
        s.setState(key: "navigation", value: "orbit")
        s.setState(key: "activeBookmark", value: "")
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "hiddenMeshList", value: "[]")
        s.setState(key: "hiddenMeshesStr", value: "")
        s.setState(key: "hasSolar", value: "false")
        s.setState(key: "timeOfDayExpr", value: "")
        s.setState(key: "viewMood", value: "")
        s.setState(key: "hasWalkable", value: "false")
        s.setState(key: "hasBookmarks", value: "false")
        s.setState(key: "bookmarkNames", value: "[]")
        s.setState(key: "hasChecks", value: "false")
        s.setState(key: "checksSummary", value: "")
        s.setState(key: "checksItems", value: "[]")
        s.setState(key: "files", value: "[]")
        s.setState(key: "refFiles", value: "[]")
        s.setState(key: "sourceFiles", value: "[]")
        s.setState(key: "exportsList", value: "[]")
        s.setState(key: "extraExportsList", value: "[]")
        s.setState(key: "primaryGlbExportUrl", value: "")
        s.setState(key: "primaryGlbSizeLabel", value: "")
        s.setState(key: "canShareLink", value: "false")
        s.setState(key: "versions", value: "[]")
        s.setState(key: "historyItems", value: "[]")
        s.setState(key: "activeVersionId", value: "")
        s.setState(key: "activeVersionLabel", value: "")
        s.setState(key: "canUndo", value: "false")
        s.setState(key: "explicitLayersFromBridge", value: "false")
        applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
        updateBackendStatus(s)
      }
      return nil
    }

    reg.register("studio.reopenBridgeProject") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let url = readStr(rawStore, "bridgeUrl", defaultBridgeUrl)
      Task { await self.connectBridge(box, rawUrl: url, silent: false) }
      return nil
    }

    reg.register("studio.exportModel") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let format = (call.args["format"] ?? "glb").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if !readBool(rawStore, "hasModel", false) {
        showToast(box, "Open a model before exporting")
        return nil
      }
      if format == "js" {
        let entry = readStr(rawStore, "entryFile", "")
        Task { await self.exportCurrentScript(box, entry: entry) }
        return nil
      }
      if isBridgeProjectActive(rawStore) {
        let exports = parseJsonArray(readStr(rawStore, "exportsList", "[]"))
        var matchUrl = ""
        for item in exports {
          guard let ex = item as? [String: Any] else { continue }
          let fn = jsonString(ex["filename"]).lowercased()
          if fn.hasSuffix(".\(format)") {
            matchUrl = jsonString(ex["url"])
            break
          }
        }
        if matchUrl.isEmpty && format == "glb" {
          matchUrl = readStr(rawStore, "modelUrl", "")
        }
        if matchUrl.lowercased().hasPrefix("http://") || matchUrl.lowercased().hasPrefix("https://"),
          let url = URL(string: matchUrl)
        {
          Task { @MainActor in
            #if canImport(UIKit)
              UIApplication.shared.open(url, options: [:], completionHandler: nil)
            #elseif canImport(AppKit)
              NSWorkspace.shared.open(url)
            #endif
          }
          return nil
        }
      }
      showToast(box, "Connect a bridge to export .\(format) on iOS")
      return nil
    }

    reg.register("studio.shareLink") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let activeDemo = readStr(rawStore, "activeDemoId", "")
      let code = readStr(rawStore, "inlineCode", "")
      let (demoId, demoSrc, undoDepth) = lock.withLock {
        (loadedDemoId, loadedDemoSource, localPatchUndoDepth)
      }
      if !demoId.isEmpty && activeDemo == demoId && code == demoSrc && undoDepth == 0 {
        let url = "\(publicStudioUrl)#p=\(encodePathSegment(demoId))"
        copyToClipboard(box, text: url, toast: "Copied demo link")
        return nil
      }
      func encodeAndCopy(_ source: String) {
        if source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          showToast(box, "Share link works for single-file .js scenes and demos (export .glb to share binary models)")
          return
        }
        let rawBytes = Data(source.utf8)
        if rawBytes.count > maxLinkScriptBytes {
          showToast(box, "Scene exceeds 128 KB link limit")
          return
        }
        let encoded: String
        if let deflated = deflateRawBase64Url(rawBytes) {
          encoded = "z:\(deflated)"
        } else {
          let b64 = rawBytes.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
          encoded = "b:\(b64)"
        }
        if encoded.count > maxLinkPayloadChars {
          showToast(box, "Scene is too large for a URL link")
          return
        }
        let msg = undoDepth > 0 ? "Copied share link (fast patches are not included)" : "Copied share link"
        copyToClipboard(box, text: "\(publicStudioUrl)#s=\(encoded)", toast: msg)
      }
      if !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        encodeAndCopy(code)
        return nil
      }
      let entryFile = readStr(rawStore, "entryFile", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let connected = isBridgeProjectActive(rawStore)
      let sourceArr = parseJsonArray(readStr(rawStore, "sourceFiles", "[]")).compactMap { $0 as? [String: Any] }
      if connected && canShareBridgeEntry(entryFile, sourceFiles: sourceArr) {
        let base = normalizeBaseUrl(readStr(rawStore, "bridgeUrl", ""))
        let relPath = entryFile.replacingOccurrences(of: "\\", with: "/")
          .split(separator: "/")
          .map { encodePathSegment(String($0)) }
          .joined(separator: "/")
        Task { [self] in
          do {
            let (status, body) = try await httpRequest(
              method: "GET",
              urlStr: apiUrl(base, "/files/\(relPath)")
            )
            if (200..<300).contains(status), !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
              encodeAndCopy(body)
            } else {
              showToast(box, "Could not load \(entryFile) from bridge")
            }
          } catch {
            showToast(box, "Could not load \(entryFile) from bridge")
          }
        }
        return nil
      }
      let remoteModelUrl = readStr(rawStore, "modelUrl", "")
      let configUrl = lock.withLock { activeModelConfigUrl }
      if let remoteShare = buildShareableModelUrl(modelUrl: remoteModelUrl, configUrl: configUrl) {
        copyToClipboard(box, text: remoteShare, toast: "Copied share link")
        return nil
      }
      showToast(box, "Share link works for single-file .js scenes, demos, and https:// model URLs (export .glb to share local files)")
      return nil
    }

    reg.register("studio.activateAR") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      showToast(StoreBox(rawStore), "Use the AR button in the viewport to launch Quick Look")
      return nil
    }

    reg.register("studio.enterPhotoMode") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      guard readBool(rawStore, "hasModel", false) else {
        showToast(box, "Open a model before opening Photo mode")
        return nil
      }
      postState(box) { [self] s in
        let vp = currentViewportPointsOnMain()
        let orient = normalizePhotoOrientation(
          readStr(s, "photoOrientation", ""),
          viewportWidth: vp.width,
          viewportHeight: vp.height
        )
        s.setState(key: "photoMode", value: "true")
        s.setState(key: "photoOpen", value: "false")
        s.setState(key: "photoOrientation", value: orient)
        s.setState(key: "photoCanNativeShare", value: "true")
        s.setState(key: "layersOpen", value: "false")
        s.setState(key: "sunOpen", value: "false")
        s.setState(key: "frameOpen", value: "false")
        s.setState(key: "frameSaveOpen", value: "false")
        s.setState(key: "frameAutoError", value: "")
        s.setState(key: "photoError", value: "")
        updateBackendStatus(s)
        syncPhotoStageLayoutOnMain(s, photoWidth: 0, photoHeight: 0)
      }
      return nil
    }

    reg.register("studio.reframePhoto") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      lock.withLock {
        photoCaptureGen += 1
        photoRenderGen += 1
        pendingPhotoAction = ""
      }
      postState(box) { [self] s in
        s.setState(key: "photoRendering", value: "false")
        s.setState(key: "photoBusy", value: "false")
        s.setState(key: "photoOpen", value: "false")
        s.setState(key: "photoError", value: "")
        syncPhotoStageLayoutOnMain(s, photoWidth: 0, photoHeight: 0)
      }
      return nil
    }

    reg.register("studio.exitPhotoMode") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let prevTask = lock.withLock { () -> Task<Void, Never>? in
        frameAutoGen += 1
        photoCaptureGen += 1
        photoRenderGen += 1
        pendingPhotoAction = ""
        let t = frameAutoTask
        frameAutoTask = nil
        return t
      }
      prevTask?.cancel()
      let keepSel = readBool(rawStore, "drawerOpen", false) && readStr(rawStore, "activeTab", "edit") == "edit"
      if !keepSel { applySelection(box, selections: []) }
      postState(box) { s in
        s.setState(key: "photoMode", value: "false")
        s.setState(key: "photoOpen", value: "false")
        s.setState(key: "photoBusy", value: "false")
        s.setState(key: "photoRendering", value: "false")
        s.setState(key: "photoError", value: "")
        s.setState(key: "frameOpen", value: "false")
        s.setState(key: "frameSaveOpen", value: "false")
        s.setState(key: "sunOpen", value: "false")
        s.setState(key: "frameAutoBusy", value: "false")
        s.setState(key: "frameAutoError", value: "")
        s.setState(key: "frameAutoStatus", value: "")
      }
      return nil
    }

    reg.register("studio.shootPhoto") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      guard readBool(rawStore, "hasModel", false) else {
        showToast(box, "Open a model before capturing a photo")
        return nil
      }
      if readBool(rawStore, "photoBusy", false)
        || readBool(rawStore, "photoRendering", false)
        || readBool(rawStore, "frameAutoBusy", false)
      {
        return nil
      }
      let action = (call.args["action"] ?? "photoreal").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if action == "photoreal" {
        let cap = resolvePhotoCapability(rawStore)
        if !cap.canPhotoreal {
          if readStr(rawStore, "backendMode", "bridge").trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "offline" {
            showToast(box, "Switch out of Offline mode in AI settings to render photoreal")
          }
          postState(box) { [self] s in
            s.setState(key: "backendModalTab", value: "")
            s.setState(key: "backendModalNotice", value: "")
            s.setState(key: "backendModalContext", value: "")
            s.setState(key: "photoSettingsOpen", value: "true")
            s.setState(key: "backendModalOpen", value: "true")
            updateBackendStatus(s)
          }
          return nil
        }
      }
      if action == "cycles" {
        let connected = readBool(rawStore, "bridgeConnected", false)
        let hasCap = lock.withLock { bridgeCapabilities.contains("cycles") }
        if !connected || !hasCap {
          showToast(box, "Start the local bridge with --blender-bin blender to render with Cycles")
          return nil
        }
        if !isBridgeProjectActive(rawStore) {
          showToast(box, "Cycles rendering requires an active bridge project")
          return nil
        }
      }
      applySelection(box, selections: [])
      lock.withLock { pendingPhotoAction = action }
      postState(box) { s in
        s.setState(key: "frameOpen", value: "false")
        s.setState(key: "frameSaveOpen", value: "false")
        s.setState(key: "sunOpen", value: "false")
        s.setState(key: "frameAutoError", value: "")
      }
      startPhotoCapture(box, orientationOverride: nil, openOverlay: action == "photoreal" || action == "cycles")
      return nil
    }

    reg.register("studio.capturePhoto") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      lock.withLock { pendingPhotoAction = "" }
      startPhotoCapture(StoreBox(rawStore), orientationOverride: nil, openOverlay: true)
      return nil
    }

    reg.register("studio.setPhotoOrientation") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let rawOverride = call.args["orientation"]
      postState(box) { [self] s in
        let vp = currentViewportPointsOnMain()
        let next = normalizePhotoOrientation(
          rawOverride ?? readStr(s, "photoOrientation", ""),
          viewportWidth: vp.width,
          viewportHeight: vp.height
        )
        if readStr(s, "photoOrientation", "") == next &&
          readBool(s, "photoOpen", false) &&
          !readBool(s, "photoBusy", false)
        {
          return
        }
        if readBool(s, "photoOpen", false) && readBool(s, "hasModel", false) {
          lock.withLock { pendingPhotoAction = "" }
          startPhotoCaptureOnMain(s, orientation: next, openOverlay: true)
        } else {
          s.setState(key: "photoOrientation", value: next)
          syncPhotoStageLayoutOnMain(s, photoWidth: 0, photoHeight: 0)
        }
      }
      return nil
    }

    reg.register("studio.onPhotoCaptured") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let rev = Int(Double(call.args["revision"] ?? "") ?? -1)
      let silentEntry = lock.withLock { pendingSilentCaptures.removeValue(forKey: rev) }
      if let (cont, silentAspect) = silentEntry {
        let err = (call.args["error"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let fp = (call.args["filePath"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let rawFov = Double(call.args["fovDeg"] ?? "") ?? 30.0
        let wpRaw = (call.args["walkPoseJson"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !wpRaw.isEmpty, let wp = parseJsonObject(wpRaw), let ep = wp["eyePosition"] as? [Any], ep.count >= 3 {
          lock.withLock { lastWalkPoseJson = wpRaw }
        }
        Task { [self] in
          do {
            if !err.isEmpty { throw StudioError(err) }
            guard !fp.isEmpty else { throw StudioError("Empty capture path") }
            let rawData = try Data(contentsOf: URL(fileURLWithPath: fp))
            let effectiveData =
              (silentAspect.flatMap { $0 > 0 ? cropPngToAspect(rawData, targetAspect: $0) : nil }) ?? rawData
            let (w, h, scaledPng, _) = try processCapturedImage(effectiveData, previewMaxEdge: 768, uploadMaxEdge: 768)
            var payload: [String: Any] = [
              "imageBase64": scaledPng.base64EncodedString(),
              "mimeType": "image/png",
              "width": w,
              "height": h,
              "fovDeg": rawFov,
            ]
            if !wpRaw.isEmpty, let wp = parseJsonObject(wpRaw), let ep = wp["eyePosition"] as? [Any], ep.count >= 3 {
              payload["walkPose"] = wp
            }
            cont.resume(returning: stringifyJson(payload))
          } catch {
            cont.resume(throwing: error)
          }
        }
        return nil
      }
      let (gen, targetOrient) = lock.withLock { (photoCaptureGen, pendingPhotoOrientation) }
      let targetAspect = targetOrient == "portrait" ? (3.0 / 4.0) : (4.0 / 3.0)
      let err = (call.args["error"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if !err.isEmpty {
        lock.withLock { pendingPhotoAction = "" }
        postState(box) { s in
          s.setState(key: "photoBusy", value: "false")
          if readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty {
            s.setState(key: "photoOpen", value: "false")
          }
        }
        showToast(box, "Photo capture failed: \(err)")
        return nil
      }
      let filePath = (call.args["filePath"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !filePath.isEmpty else {
        lock.withLock { pendingPhotoAction = "" }
        postState(box) { s in
          s.setState(key: "photoBusy", value: "false")
          if readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty {
            s.setState(key: "photoOpen", value: "false")
          }
        }
        return nil
      }
      let rawFov = Double(call.args["fovDeg"] ?? "")
      let wpRaw = (call.args["walkPoseJson"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let validWp: String? =
        (!wpRaw.isEmpty && (parseJsonObject(wpRaw)?["eyePosition"] as? [Any])?.count ?? 0 >= 3) ? wpRaw : nil
      lock.withLock {
        lastCapturedFovDeg = (rawFov.map { $0.isFinite && $0 > 0 } == true) ? (rawFov ?? .nan) : .nan
        lastWalkPoseJson = validWp
      }
      let visibleNames = parseStringArray(call.args["visibleNamesJson"])
      Task { [self] in
        do {
          let fileUrl = URL(fileURLWithPath: filePath)
          let rawData = try Data(contentsOf: fileUrl)
          let effectiveData = cropPngToAspect(rawData, targetAspect: targetAspect) ?? rawData
          let (width, height, previewPng, uploadPng) = try processCapturedImage(effectiveData)
          guard lock.withLock({ photoCaptureGen }) == gen else { return }
          lock.withLock {
            photo3dBytes = effectiveData
            photo3dUploadB64 = uploadPng.base64EncodedString()
          }
          let previewDataUrl = "data:image/png;base64,\(previewPng.base64EncodedString())"
          let nav = readStr(box.store, "navigation", "orbit")
          let rawFieldFov = Double(
            readStr(box.store, "fieldOfView", "")
              .replacingOccurrences(of: "deg", with: "", options: .caseInsensitive)
              .trimmingCharacters(in: .whitespacesAndNewlines)
          )
          let fov: Double
          if let f = rawFov, f.isFinite, f > 0 {
            fov = f
          } else if nav == "walkthrough" {
            fov = readDouble(box.store, "walkFov", 70.0)
          } else if let f = rawFieldFov, f.isFinite, f > 0 {
            fov = f
          } else {
            fov = 30.0
          }
          let namesForPrompt =
            !visibleNames.isEmpty ? visibleNames : parseStringArray(box.store.getState(key: "layerNames"))
          let curViewMood = readStr(box.store, "viewMood", "").trimmingCharacters(in: .whitespacesAndNewlines)
          let mood = (!curViewMood.isEmpty && !isNumericMood(curViewMood)) ? curViewMood : lock.withLock { lastViewerMood }
          let scenePrompt = buildPhotorealScenePrompt(
            title: readStr(box.store, "title", ""),
            subtitle: readStr(box.store, "subtitle", ""),
            fovDeg: fov,
            navigation: nav,
            bookmarkName: readStr(box.store, "activeBookmark", ""),
            hasSolar: readBool(box.store, "hasSolar", false),
            solarDate: readStr(box.store, "solarDate", ""),
            timeOfDay: readDouble(box.store, "timeOfDay", 12.0),
            solarLatitude: readDouble(box.store, "solarLatitude", 37.8),
            solarLongitude: readDouble(box.store, "solarLongitude", -122.25),
            solarTz: readDouble(box.store, "solarTz", localTzOffsetHours()),
            mood: mood,
            visibleNames: namesForPrompt
          )
          postState(box) { [self] s in
            s.setState(key: "photo3dDataUrl", value: previewDataUrl)
            s.setState(key: "photoWidth", value: String(width))
            s.setState(key: "photoHeight", value: String(height))
            syncPhotoStageLayoutOnMain(s, photoWidth: width, photoHeight: height)
            s.setState(key: "photoScenePrompt", value: scenePrompt)
            s.setState(key: "photoCanNativeShare", value: "true")
            s.setState(key: "photoBusy", value: "false")
            let action = lock.withLock { () -> String in
              let a = pendingPhotoAction
              pendingPhotoAction = ""
              return a
            }
            if action == "photoreal" {
              runPhotorealRender(box, promptOverride: scenePrompt, tweakOverride: "")
            } else if action == "cycles" {
              runCyclesRender(box, samplesOverride: nil)
            } else if action == "save" {
              let filename = formatPhotoFilename(readStr(s, "title", "scene"), variant: "3d")
              Task { [self] in await savePhotoToLibraryOrFiles(box, filename: filename, pngBytes: effectiveData) }
            } else if action == "share" {
              let filename = formatPhotoFilename(readStr(s, "title", "scene"), variant: "3d")
              Task { @MainActor [self] in presentPhotoShareSheet(box, filename: filename, pngBytes: effectiveData) }
            }
          }
        } catch {
          guard lock.withLock({ photoCaptureGen }) == gen else { return }
          lock.withLock { pendingPhotoAction = "" }
          postState(box) { s in
            s.setState(key: "photoBusy", value: "false")
            if readBool(s, "photoMode", false) && readStr(s, "photo3dDataUrl", "").isEmpty {
              s.setState(key: "photoOpen", value: "false")
            }
          }
          showToast(box, "Photo capture failed: \(error.localizedDescription)")
        }
      }
      return nil
    }

    reg.register("studio.photorealRender") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      runPhotorealRender(StoreBox(rawStore), promptOverride: call.args["prompt"], tweakOverride: call.args["tweak"])
      return nil
    }

    reg.register("studio.renderCycles") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      runCyclesRender(StoreBox(rawStore), samplesOverride: call.args["samples"].flatMap(Int.init))
      return nil
    }

    reg.register("studio.savePhoto") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let requested = (call.args["variant"] ?? "3d").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let (bytes, useReal) = lock.withLock { () -> (Data?, Bool) in
        if requested == "photoreal", let real = photoRealBytes { return (real, true) }
        return (photo3dBytes, false)
      }
      guard let pngBytes = bytes, !pngBytes.isEmpty else {
        showToast(box, "No photo to save")
        return nil
      }
      let variantTag = useReal ? (readStr(rawStore, "photoRenderSource", "") == "cycles" ? "cycles" : "photoreal") : "3d"
      let filename = formatPhotoFilename(readStr(rawStore, "title", "scene"), variant: variantTag)
      Task { [self] in
        await savePhotoToLibraryOrFiles(box, filename: filename, pngBytes: pngBytes)
      }
      return nil
    }

    reg.register("studio.sharePhoto") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let requested = (call.args["variant"] ?? "3d").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let (bytes, useReal) = lock.withLock { () -> (Data?, Bool) in
        if requested == "photoreal", let real = photoRealBytes { return (real, true) }
        return (photo3dBytes, false)
      }
      guard let pngBytes = bytes, !pngBytes.isEmpty else {
        showToast(box, "No photo to share")
        return nil
      }
      let variantTag = useReal ? (readStr(rawStore, "photoRenderSource", "") == "cycles" ? "cycles" : "photoreal") : "3d"
      let filename = formatPhotoFilename(readStr(rawStore, "title", "scene"), variant: variantTag)
      Task { @MainActor [self] in
        presentPhotoShareSheet(box, filename: filename, pngBytes: pngBytes)
      }
      return nil
    }

    reg.register("studio.openPhotoAiSettings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      // Reuse the single AI Backend dialog on top of Photo Preview without
      // closing the captured photo or changing the Edit pane's `backendMode`.
      postState(box) { [self] s in
        s.setState(key: "backendModalTab", value: "")
        s.setState(key: "backendModalNotice", value: "")
        s.setState(key: "backendModalContext", value: "")
        s.setState(key: "photoSettingsOpen", value: "true")
        s.setState(key: "backendModalOpen", value: "true")
        updateBackendStatus(s)
      }
      return nil
    }

    reg.register("studio.openAutoFrameAiSettings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      // Open the single AI Backend dialog without changing live or persisted
      // `backendMode` (so dismissing preserves Bridge/Offline).
      postState(box) { [self] s in openAutoFrameBackendModal(s) }
      return nil
    }

    reg.register("studio.dismissPhotoError") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      postState(box) { [self] s in
        s.setState(key: "photoError", value: "")
        s.setState(key: "photoErrorSource", value: "")
        if readBool(s, "photoOpen", false) {
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
        }
      }
      return nil
    }

    reg.register("studio.openCreateDialog") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let intent = call.args["intent"] == "replace" ? "replace" : "create"
      let rawTab = call.args["tab"] ?? "open"
      let tab = (rawTab == "prompt" || rawTab == "paste" || rawTab == "media") ? rawTab : "open"
      lock.withLock {
        sampleAduReqGen += 1
        createOpenEntries.removeAll()
        createMediaEntries.removeAll()
      }
      postState(box) { [self] s in
        s.setState(key: "createModalIntent", value: intent)
        s.setState(key: "createTab", value: tab)
        s.setState(key: "createQueuedFiles", value: "[]")
        s.setState(key: "createOpenNotice", value: "")
        s.setState(key: "createUrl", value: "")
        s.setState(key: "createUrlBusy", value: "false")
        s.setState(key: "createError", value: "")
        s.setState(key: "createPasteBusy", value: "false")
        s.setState(key: "createMediaFiles", value: "[]")
        s.setState(key: "createMediaPrompt", value: "")
        s.setState(key: "createMediaWorkflow", value: "general")
        s.setState(key: "createMediaSampleBusy", value: "false")
        s.setState(key: "createMediaBusy", value: "false")
        s.setState(key: "createPromptText", value: "")
        s.setState(key: "createPromptWorkflow", value: "general")
        s.setState(key: "createPromptBusy", value: "false")
        s.setState(key: "historyOpen", value: "false")
        s.setState(key: "layersOpen", value: "false")
        s.setState(key: "sunOpen", value: "false")
        s.setState(key: "createModalOpen", value: "true")
        syncCreateMediaCapability(s)
      }
      return nil
    }

    reg.register("studio.closeCreateDialog") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      closeCreateDialog(StoreBox(rawStore))
      return nil
    }

    reg.register("studio.pickCreateFiles") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let kind = call.args["kind"] ?? "open"
      let mimes =
        kind == "media"
        ? ["image/*", "application/pdf", ".png", ".jpg", ".jpeg", ".webp", ".pdf"]
        : ["model/gltf-binary", "model/gltf+json", ".glb", ".gltf", ".js", ".mjs", ".bin", ".ktx2", "image/*", "*/*"]
      let options = FilePickerOptions(mimeTypes: mimes, multiple: true)
      DeviceHardware.shared.showFilePicker(options: options) { [self] files in
        guard let files else {
          showToast(box, "File picker unavailable")
          return
        }
        guard !files.isEmpty else { return }
        postState(box) { s in s.setState(key: "createError", value: "") }
        let items = files.map { ($0.name, $0.uri) }
        if kind == "media" {
          queueCreateMediaItems(box, items: items)
        } else {
          Task { await self.handleCreateOpenPicked(box, items: items) }
        }
      }
      return nil
    }

    reg.register("studio.removeCreateFile") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      if readBool(rawStore, "createMediaBusy", false) { return nil }
      let box = StoreBox(rawStore)
      let kind = call.args["kind"] ?? "open"
      if kind == "media" && parseArgBool(call.args["all"]) {
        lock.withLock {
          sampleAduReqGen += 1
          createMediaEntries.removeAll()
        }
        postState(box) { s in s.setState(key: "createMediaSampleBusy", value: "false") }
        syncCreateMediaUi(box)
        return nil
      }
      guard let id = call.args["id"], !id.isEmpty else { return nil }
      lock.withLock {
        if kind == "media" {
          createMediaEntries.removeAll { $0.id == id }
        } else {
          createOpenEntries.removeAll { $0.id == id }
        }
      }
      if kind == "media" { syncCreateMediaUi(box) } else { syncCreateOpenUi(box) }
      return nil
    }

    reg.register("studio.setCreateMediaWorkflow") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      if readBool(rawStore, "createMediaBusy", false) { return nil }
      let box = StoreBox(rawStore)
      let raw = (call.args["workflow"] ?? "general").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let wf = raw == "architecture" ? "architecture" : "general"
      postState(box) { [self] s in
        s.setState(key: "createMediaWorkflow", value: wf)
        syncCreateMediaCapability(s)
      }
      return nil
    }

    reg.register("studio.loadSampleAduDrawings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let reqGen = lock.withLock { () -> Int in
        sampleAduReqGen += 1
        return sampleAduReqGen
      }
      postState(box) { s in
        s.setState(key: "createMediaSampleBusy", value: "true")
        s.setState(key: "createError", value: "")
      }
      Task { [self] in
        do {
          guard
            let manifestUrl = Bundle.main.url(
              forResource: "manifest", withExtension: "json", subdirectory: "samples/pacific-adu"
            ),
            let manifestData = try? Data(contentsOf: manifestUrl),
            let manifestText = String(data: manifestData, encoding: .utf8),
            let manifest = parseJsonObject(manifestText)
          else {
            throw StudioError("Sample ADU drawings are not bundled in this build.")
          }
          let sheets = (manifest["sheets"] as? [Any]) ?? []
          guard !sheets.isEmpty else {
            throw StudioError("Sample ADU manifest contains no sheets.")
          }
          var loaded: [(name: String, uri: String, sizeBytes: Int64)] = []
          for item in sheets {
            guard let sh = item as? [String: Any] else { continue }
            let fname = jsonString(sh["file"]).trimmingCharacters(in: .whitespacesAndNewlines)
            if fname.isEmpty || fname == "." || fname.contains("/") || fname.contains("\\") || fname.contains("..") { continue }
            let ns = fname as NSString
            let stem = ns.deletingPathExtension
            let ext = ns.pathExtension
            guard
              let imgUrl = Bundle.main.url(
                forResource: stem, withExtension: ext.isEmpty ? nil : ext, subdirectory: "samples/pacific-adu"
              )
            else {
              throw StudioError("Failed to load sample sheet \(fname)")
            }
            let attrs = try? FileManager.default.attributesOfItem(atPath: imgUrl.path)
            let sz = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
            loaded.append((fname, imgUrl.absoluteString, sz))
          }
          guard !loaded.isEmpty else {
            throw StudioError("Sample ADU manifest contains no valid sheets.")
          }
          let newEntries = lock.withLock { () -> [QueuedCreateEntry]? in
            guard reqGen == sampleAduReqGen else { return nil }
            let built = loaded.map { f in
              let rec = QueuedCreateEntry(
                id: "cm_\(createEntrySeq)", name: f.name, uri: f.uri, isPdf: false, sizeBytes: f.sizeBytes, isSampleAdu: true
              )
              createEntrySeq += 1
              return rec
            }
            createMediaEntries = built
            return built
          }
          guard let newEntries else { return }
          let filesArr: [[String: Any]] = newEntries.map { e in
            ["id": e.id, "name": e.name, "sizeLabel": e.sizeBytes > 0 ? formatBytes(e.sizeBytes) : "", "isPdf": false]
          }
          let filesJson = stringifyJson(filesArr)
          await postStateAsync(box) { [self] s in
            guard lock.withLock({ reqGen == sampleAduReqGen }) else { return }
            s.setState(key: "createMediaFiles", value: filesJson)
            s.setState(key: "createMediaWorkflow", value: "architecture")
            if readStr(s, "createMediaPrompt", "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
              s.setState(key: "createMediaPrompt", value: sampleAduPrompt)
            }
            s.setState(key: "createMediaSampleBusy", value: "false")
            syncCreateMediaCapability(s)
          }
          if lock.withLock({ reqGen == sampleAduReqGen }) {
            showToast(box, "Loaded \(loaded.count) Pacific ADU sample sheets (Architecture mode)")
          }
        } catch {
          postState(box) { [self] s in
            guard lock.withLock({ reqGen == sampleAduReqGen }) else { return }
            s.setState(key: "createMediaSampleBusy", value: "false")
            s.setState(key: "createError", value: error.localizedDescription)
          }
        }
      }
      return nil
    }

    reg.register("studio.submitCreateFiles") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let snapshot = lock.withLock { createOpenEntries }
      guard !snapshot.isEmpty else { return nil }
      let hasEntry = snapshot.contains {
        let l = $0.name.lowercased()
        return l.hasSuffix(".glb") || l.hasSuffix(".gltf") || l.hasSuffix(".js") || l.hasSuffix(".mjs")
      }
      if !hasEntry {
        postState(box) { s in s.setState(key: "createError", value: "Add a .glb, .gltf, or .js file as the scene entry.") }
        return nil
      }
      let entryName = snapshot.first(where: { $0.isEntry })?.name ?? ""
      let items = snapshot.map { ($0.name, $0.uri) }
      cancelActiveDirectMediaBuild(box, resetEditing: true)
      Task {
        let useBridge = self.isCreateOpenUsingBridge(box.store)
        let ok = await self.handlePickedItems(box, items: items, entryName: entryName, forceLocal: !useBridge)
        if ok {
          self.lock.withLock { self.createOpenEntries.removeAll() }
          self.postState(box) { s in
            s.setState(key: "createQueuedFiles", value: "[]")
            s.setState(key: "createOpenNotice", value: "")
            s.setState(key: "createModalOpen", value: "false")
          }
        }
      }
      return nil
    }

    reg.register("studio.openFromUrl") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let raw = (call.args["url"] ?? readStr(rawStore, "createUrl", "")).trimmingCharacters(in: .whitespacesAndNewlines)
      guard !raw.isEmpty else {
        postState(box) { s in s.setState(key: "createError", value: "Enter a .glb, .gltf, or .js URL") }
        return nil
      }
      postState(box) { s in
        s.setState(key: "createUrl", value: raw)
        s.setState(key: "createUrlBusy", value: "true")
        s.setState(key: "createError", value: "")
      }
      cancelActiveDirectMediaBuild(box, resetEditing: true)
      Task { await self.openSceneFromUrl(box, raw: raw) }
      return nil
    }

    reg.register("studio.loadStarterScript") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      Task {
        let existing = self.lock.withLock { self.demoCatalog }
        let list = existing.isEmpty ? self.loadDemoManifest() : existing
        guard let preset = list.first(where: { $0.id == "espresso" }) ?? list.first(where: { $0.featured }) ?? list.first else {
          self.postState(box) { s in s.setState(key: "createError", value: "No example scenes are available") }
          return
        }
        guard let code = await self.readDemoSource(preset) else {
          self.postState(box) { s in s.setState(key: "createError", value: "Could not load \(preset.file)") }
          return
        }
        self.postState(box) { s in
          s.setState(key: "createPasteFilename", value: preset.file)
          s.setState(key: "createPasteCode", value: code)
          s.setState(key: "createError", value: "")
        }
      }
      return nil
    }

    reg.register("studio.compilePastedScript") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let argCode = call.args["code"] ?? ""
      let code = argCode.isEmpty ? readStr(rawStore, "createPasteCode", "") : argCode
      guard !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        postState(box) { s in s.setState(key: "createError", value: "Paste a Three.js script first") }
        return nil
      }
      let rawName = (call.args["filename"] ?? readStr(rawStore, "createPasteFilename", "scene.js"))
        .trimmingCharacters(in: .whitespacesAndNewlines)
      let cleanName = rawName.isEmpty ? "scene.js" : rawName
      let lower = cleanName.lowercased()
      let filename = (lower.hasSuffix(".js") || lower.hasSuffix(".mjs")) ? cleanName : "\(cleanName).js"
      postState(box) { s in
        s.setState(key: "createPasteFilename", value: filename)
        s.setState(key: "createPasteCode", value: code)
        s.setState(key: "createPasteBusy", value: "true")
        s.setState(key: "createError", value: "")
      }
      cancelActiveDirectMediaBuild(box, resetEditing: true)
      Task { await self.compilePastedScript(box, filename: filename, code: code) }
      return nil
    }

    reg.register("studio.setCreatePromptWorkflow") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      if readBool(rawStore, "createPromptBusy", false) { return nil }
      let box = StoreBox(rawStore)
      let raw = (call.args["workflow"] ?? "general").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let wf = raw == "architecture" ? "architecture" : "general"
      postState(box) { [self] s in
        s.setState(key: "createPromptWorkflow", value: wf)
        syncCreateMediaCapability(s)
      }
      return nil
    }

    reg.register("studio.openCreateAiSettings") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let mode = call.args["mode"] ?? ""
      let ctx = call.args["context"] == "create-prompt" ? "create-prompt" : "create-media"
      postState(StoreBox(rawStore)) { s in
        s.setState(key: "photoSettingsOpen", value: "false")
        s.setState(key: "bridgeSetupOpen", value: mode == "bridge" ? "true" : "false")
        s.setState(key: "backendModalTab", value: mode == "bridge" ? "bridge" : "")
        s.setState(key: "backendModalContext", value: ctx)
        s.setState(
          key: "backendModalNotice",
          value: ctx == "create-prompt"
            ? "Configure a Direct API key for multi-pass text-to-3D generation with visual refinement, or connect a local Bridge + AI runner for full MCP + GLB builds."
            : "Configure a Direct API key for multi-image and PDF drafts (up to 8 files) with 2 visual refinement passes, or connect a local Bridge + AI runner for full MCP reconstruction and GLB audits."
        )
        s.setState(key: "backendModalOpen", value: "true")
      }
      return nil
    }

    reg.register("studio.submitCreateFromPrompt") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let prompt = (call.args["prompt"] ?? readStr(rawStore, "createPromptText", "")).trimmingCharacters(in: .whitespacesAndNewlines)
      Task { await self.submitCreateFromPrompt(box, userPrompt: prompt) }
      return nil
    }

    reg.register("studio.submitCreateFromMedia") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let prompt = (call.args["prompt"] ?? readStr(rawStore, "createMediaPrompt", "")).trimmingCharacters(in: .whitespacesAndNewlines)
      Task { await self.submitCreateFromMedia(box, userPrompt: prompt) }
      return nil
    }

    reg.register("studio.openScriptModal") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let requested = (call.args["path"] ?? readStr(rawStore, "entryFile", "")).trimmingCharacters(in: .whitespacesAndNewlines)
      let bridgeActive = isBridgeProjectActive(rawStore)
      let bridgeScript = bridgeActive && !requested.isEmpty
      postState(box) { [self] s in
        s.setState(key: "scriptModalPath", value: requested.isEmpty ? "scene.js" : requested)
        s.setState(key: "scriptModalIsBridge", value: bridgeScript ? "true" : "false")
        s.setState(key: "scriptModalDiskChanged", value: "false")
        s.setState(key: "scriptModalError", value: "")
        s.setState(key: "scriptModalBusy", value: "false")
        s.setState(key: "scriptModalOpen", value: "true")
        if bridgeActive && !requested.isEmpty {
          s.setState(key: "scriptModalLoading", value: "true")
        } else {
          let code = readStr(s, "inlineCode", "")
          s.setState(key: "scriptModalCode", value: code)
          s.setState(key: "scriptModalOriginal", value: code)
          s.setState(key: "scriptModalLoading", value: "false")
        }
      }
      if bridgeActive && !requested.isEmpty {
        Task { await self.fetchBridgeScriptIntoModal(box, relPath: requested, reload: false) }
      }
      return nil
    }

    reg.register("studio.closeScriptModal") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      closeScriptModal(StoreBox(rawStore))
      return nil
    }

    reg.register("studio.copyScript") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let code = call.args["code"] ?? readStr(rawStore, "scriptModalCode", "")
      copyToClipboard(StoreBox(rawStore), text: code, toast: "Copied script")
      return nil
    }

    reg.register("studio.downloadScript") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let code = call.args["code"] ?? readStr(rawStore, "scriptModalCode", "")
      let rawName = ((call.args["filename"] ?? readStr(rawStore, "scriptModalPath", "scene.js")) as NSString).lastPathComponent
      let fn = rawName.isEmpty ? "scene.js" : rawName
      Task { @MainActor in self.presentFileShareSheet(box, filename: fn, data: Data(code.utf8), isText: true) }
      return nil
    }

    reg.register("studio.revertScript") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      postState(StoreBox(rawStore)) { [self] s in
        s.setState(key: "scriptModalCode", value: readStr(s, "scriptModalOriginal", ""))
        s.setState(key: "scriptModalError", value: "")
        s.setState(key: "scriptModalDiskChanged", value: "false")
      }
      return nil
    }

    reg.register("studio.reloadScriptFromDisk") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let target = readStr(rawStore, "scriptModalPath", "").isEmpty ? readStr(rawStore, "entryFile", "") : readStr(rawStore, "scriptModalPath", "")
      guard isBridgeProjectActive(rawStore), !target.isEmpty else { return nil }
      postState(box) { s in
        s.setState(key: "scriptModalLoading", value: "true")
        s.setState(key: "scriptModalError", value: "")
      }
      Task { await self.fetchBridgeScriptIntoModal(box, relPath: target, reload: true) }
      return nil
    }

    reg.register("studio.recompileScript") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      let argCode = call.args["code"] ?? ""
      let code = argCode.isEmpty ? readStr(rawStore, "scriptModalCode", "") : argCode
      let argPath = (call.args["path"] ?? readStr(rawStore, "scriptModalPath", "")).trimmingCharacters(in: .whitespacesAndNewlines)
      let entry = readStr(rawStore, "entryFile", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let target = !argPath.isEmpty ? argPath : (!entry.isEmpty ? entry : "scene.js")
      guard !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        postState(box) { s in s.setState(key: "scriptModalError", value: "Script is empty") }
        return nil
      }
      postState(box) { s in
        s.setState(key: "scriptModalCode", value: code)
        s.setState(key: "scriptModalBusy", value: "true")
        s.setState(key: "scriptModalError", value: "")
      }
      Task { await self.recompileScript(box, target: target, code: code) }
      return nil
    }

    reg.register("studio.onSceneError") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let msg = (call.args["message"] ?? "Failed to load scene").trimmingCharacters(in: .whitespacesAndNewlines)
      handleSceneCompileError(StoreBox(rawStore), message: msg)
      return nil
    }
  }

  private func formatPhotorealError(_ raw: String?) -> String {
    var detail = (raw ?? "")
      .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    for prefix in [
      "^(?:Photoreal render failed:\\s*)+",
      "^(?:Photoreal command failed:\\s*)+",
      "^(?:Photoreal agent reported failure:\\s*)+",
    ] {
      detail = detail.replacingOccurrences(
        of: prefix, with: "", options: [.regularExpression, .caseInsensitive]
      )
    }
    detail = detail.trimmingCharacters(in: .whitespacesAndNewlines)
    if detail.isEmpty {
      return "Photoreal render failed. Retry or check your backend in AI Settings."
    }
    if detail.count > 200 {
      detail = String(detail.prefix(197)).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }
    let low = detail.lowercased()
    func matches(_ pattern: String) -> Bool {
      low.range(of: pattern, options: .regularExpression) != nil
    }
    let hint: String
    if matches("\\b503\\b|no capacity|overloaded|unavailable|temporarily busy|try again later") {
      hint = "Image backend is temporarily busy. Retry shortly or switch backends in AI Settings."
    } else if matches("\\b429\\b|rate limit|quota|resource exhausted") {
      hint = "Image backend rate limit or quota reached. Retry shortly or switch backends in AI Settings."
    } else if matches("\\b401\\b|\\b403\\b|unauthorized|forbidden|invalid api key|api key not valid|authentication") {
      hint = "Image AI authentication failed. Check your API key in AI Settings."
    } else if matches("\\b501\\b|not configured") {
      hint = "Photoreal rendering is not configured. Connect an image backend in AI Settings."
    } else if matches("timed out|timeout|\\b504\\b|\\b408\\b|exit code 124") {
      hint = "Photoreal render timed out. Retry or switch backends in AI Settings."
    } else if matches("failed to fetch|networkerror|econnrefused|unreachable|could not connect|offline") {
      hint = "Could not reach the image backend. Check your connection or AI Settings."
    } else {
      return "Photoreal render failed: \(detail)"
    }
    return "\(hint) (\(detail))"
  }

  private func runPhotorealRender(_ box: StoreBox, promptOverride: String?, tweakOverride: String?) {
    if readBool(box.store, "photoRendering", false) { return }
    let uploadB64 = lock.withLock { photo3dUploadB64 }
    guard !uploadB64.isEmpty else {
      showToast(box, "Capture a 3D photo first")
      return
    }
    let cap = resolvePhotoCapability(box.store)
    guard cap.canPhotoreal else {
      if readStr(box.store, "backendMode", "bridge").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        == "offline"
      {
        showToast(box, "Switch out of Offline mode in AI settings to render photoreal")
      }
      postState(box) { [self] s in
        s.setState(key: "backendModalTab", value: "")
        s.setState(key: "backendModalNotice", value: "")
        s.setState(key: "backendModalContext", value: "")
        s.setState(key: "photoSettingsOpen", value: "true")
        s.setState(key: "backendModalOpen", value: "true")
        updateBackendStatus(s)
      }
      return
    }
    let basePrompt = (promptOverride ?? readStr(box.store, "photoScenePrompt", ""))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let tweak = (tweakOverride ?? readStr(box.store, "photoTweak", ""))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let fullPrompt = appendPhotoPromptTweak(basePrompt, tweak)
    let gen = lock.withLock { () -> Int in
      photoRenderGen += 1
      return photoRenderGen
    }
    postState(box) { [self] s in
      s.setState(key: "photoRendering", value: "true")
      s.setState(key: "photoPendingSource", value: "photoreal")
      s.setState(key: "photoError", value: "")
      s.setState(key: "photoErrorSource", value: "")
      if readBool(s, "photoOpen", false) {
        syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
      }
    }
    Task { [self] in
      do {
        let rawImgData: Data
        if cap.provider == "gemini" {
          rawImgData = try await callDirectGeminiPhotoreal(box.store, uploadB64: uploadB64, fullPrompt: fullPrompt)
        } else if cap.provider == "openai" {
          rawImgData = try await callDirectOpenAiPhotoreal(box.store, uploadB64: uploadB64, fullPrompt: fullPrompt)
        } else if cap.provider == "bridge" {
          let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", defaultBridgeUrl))
          let payload: [String: Any] = [
            "imageBase64": uploadB64,
            "mimeType": "image/png",
            "prompt": basePrompt,
            "tweak": tweak,
          ]
          let body = try JSONSerialization.data(withJSONObject: payload)
          let (code, text) = try await httpRequest(
            method: "POST",
            urlStr: apiUrl(base, "/project/photoreal"),
            headers: ["Content-Type": "application/json"],
            body: body
          )
          let json = parseJsonObject(text)
          guard (200..<300).contains(code),
            let b64 = json?["imageBase64"] as? String,
            let decoded = Data(base64Encoded: b64)
          else {
            let errMsg = jsonString(json?["error"], "Bridge HTTP \(code)")
            throw StudioError(errMsg)
          }
          rawImgData = decoded
        } else {
          throw StudioError("Unsupported photoreal provider")
        }
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let (_, _, previewPng, fullPng) = try processCapturedImage(rawImgData, uploadMaxEdge: 4096)
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let previewDataUrl = "data:image/png;base64,\(previewPng.base64EncodedString())"
        postState(box) { [self] s in
          guard lock.withLock({ photoRenderGen }) == gen else { return }
          lock.withLock { photoRealBytes = fullPng }
          s.setState(key: "photoRealDataUrl", value: previewDataUrl)
          s.setState(key: "photoRenderSource", value: "photoreal")
          s.setState(key: "photoPendingSource", value: "")
          s.setState(key: "photoViewMode", value: "split")
          s.setState(key: "photoSplitPct", value: "50")
          s.setState(key: "photoRendering", value: "false")
          s.setState(key: "photoError", value: "")
          s.setState(key: "photoErrorSource", value: "")
          syncPhotoStageLayoutOnMain(
            s,
            photoWidth: readInt(s, "photoWidth", 0),
            photoHeight: readInt(s, "photoHeight", 0)
          )
          showToast(box, "Photoreal render ready")
        }
      } catch {
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let friendly = formatPhotorealError(error.localizedDescription)
        postState(box) { [self] s in
          guard lock.withLock({ photoRenderGen }) == gen else { return }
          s.setState(key: "photoRendering", value: "false")
          s.setState(key: "photoPendingSource", value: "")
          s.setState(key: "photoError", value: friendly)
          s.setState(key: "photoErrorSource", value: "photoreal")
          if readBool(s, "photoOpen", false) {
            syncPhotoStageLayoutOnMain(
              s,
              photoWidth: readInt(s, "photoWidth", 0),
              photoHeight: readInt(s, "photoHeight", 0)
            )
          } else {
            showToast(box, friendly)
          }
        }
      }
    }
  }

  private func runCyclesRender(_ box: StoreBox, samplesOverride: Int?) {
    if readBool(box.store, "photoRendering", false) { return }
    let connected = readBool(box.store, "bridgeConnected", false)
    let hasCap = lock.withLock { bridgeCapabilities.contains("cycles") }
    guard connected && hasCap else {
      showToast(box, "Start the local bridge with --blender-bin blender to render with Cycles")
      return
    }
    guard isBridgeProjectActive(box.store) else {
      showToast(box, "Cycles rendering requires an active bridge project")
      return
    }
    let vp = currentViewportPointsOnMain()
    let orient = normalizePhotoOrientation(
      readStr(box.store, "photoOrientation", ""),
      viewportWidth: vp.width > 0 ? vp.width : 390.0,
      viewportHeight: vp.height > 0 ? vp.height : 844.0
    )
    let portrait = orient == "portrait"
    let width = portrait ? 960 : 1280
    let height = portrait ? 1280 : 960
    let samples = max(1, min(512, samplesOverride ?? 64))
    let nav = readStr(box.store, "navigation", "orbit")
    let (capFov, trackedTarget, walkPoseStr, fallbackMood) = lock.withLock {
      (lastCapturedFovDeg, lastCameraTarget, lastWalkPoseJson, lastViewerMood)
    }
    let fovStr = (nav == "walkthrough" || nav == "fly")
      ? readStr(box.store, "walkFov", "70")
      : readStr(box.store, "fieldOfView", "")
    let parsedFov = Double(
      fovStr.replacingOccurrences(of: "deg", with: "", options: .caseInsensitive)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    )
    let fovDeg: Double
    if capFov.isFinite && capFov > 0 {
      fovDeg = capFov
    } else if let pf = parsedFov, pf.isFinite && pf > 0 {
      fovDeg = pf
    } else if nav == "walkthrough" || nav == "fly" {
      fovDeg = 70.0
    } else {
      fovDeg = 30.0
    }
    let rawShift = Double(readStr(box.store, "cameraLensShift", "0").trimmingCharacters(in: .whitespacesAndNewlines))
    let lensShiftY = (rawShift.map { $0.isFinite } == true) ? (rawShift ?? 0.0) : 0.0
    let lastOrbit = readStr(box.store, "lastCameraOrbit", "")
    let orbit = lastOrbit.isEmpty ? readStr(box.store, "pinnedCameraOrbit", "") : lastOrbit
    let targetStr = trackedTarget.isEmpty ? readStr(box.store, "pinnedCameraTarget", "") : trackedTarget
    let curMood = readStr(box.store, "viewMood", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let mood = (!curMood.isEmpty && !isNumericMood(curMood)) ? curMood : fallbackMood
    var payload: [String: Any] = [
      "width": width,
      "height": height,
      "samples": samples,
      "fovDeg": fovDeg,
      "lensShiftY": lensShiftY,
      "orbit": orbit,
      "targetStr": targetStr,
      "mood": mood,
      "timeoutMs": 180_000,
    ]
    if readBool(box.store, "hasSolar", false),
      let tod = Double(readStr(box.store, "timeOfDay", "12").trimmingCharacters(in: .whitespacesAndNewlines)),
      tod.isFinite
    {
      payload["timeOfDay"] = tod
    }
    if let expNum = Double(readStr(box.store, "viewExposure", "1.0").trimmingCharacters(in: .whitespacesAndNewlines)),
      expNum.isFinite, expNum > 0
    {
      payload["exposure"] = expNum
    }
    if (nav == "walkthrough" || nav == "fly"),
      let wpStr = walkPoseStr,
      let wp = parseJsonObject(wpStr),
      let ep = wp["eyePosition"] as? [Any],
      ep.count >= 3,
      let ex = (ep[0] as? NSNumber)?.doubleValue,
      let ey = (ep[1] as? NSNumber)?.doubleValue,
      let ez = (ep[2] as? NSNumber)?.doubleValue,
      let yawDeg = (wp["yawDeg"] as? NSNumber)?.doubleValue,
      let pitchDeg = (wp["pitchDeg"] as? NSNumber)?.doubleValue,
      ex.isFinite && ey.isFinite && ez.isFinite && yawDeg.isFinite && pitchDeg.isFinite
    {
      let yaw = yawDeg * Double.pi / 180.0
      let pitch = pitchDeg * Double.pi / 180.0
      let cp = cos(pitch)
      payload["position"] = [ex, ey, ez]
      payload["target"] = [
        ex - sin(yaw) * cp * 5.0,
        ey + sin(pitch) * 5.0,
        ez - cos(yaw) * cp * 5.0,
      ]
    }
    let bodyData: Data
    do {
      bodyData = try JSONSerialization.data(withJSONObject: payload)
    } catch {
      showToast(box, "Could not encode Cycles request")
      return
    }
    let gen = lock.withLock { () -> Int in
      photoRenderGen += 1
      return photoRenderGen
    }
    postState(box) { [self] s in
      s.setState(key: "photoRendering", value: "true")
      s.setState(key: "photoPendingSource", value: "cycles")
      s.setState(key: "photoError", value: "")
      s.setState(key: "photoErrorSource", value: "")
      if readBool(s, "photoOpen", false) {
        syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
      }
    }
    Task { [self] in
      do {
        let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", defaultBridgeUrl))
        let (code, text) = try await httpRequest(
          method: "POST",
          urlStr: apiUrl(base, "/project/render-cycles"),
          headers: ["Content-Type": "application/json"],
          body: bodyData,
          timeoutInterval: 210
        )
        let json = parseJsonObject(text)
        guard (200..<300).contains(code),
          let b64 = json?["imageBase64"] as? String,
          let decoded = Data(base64Encoded: b64)
        else {
          throw StudioError(jsonString(json?["error"], "Bridge HTTP \(code)"))
        }
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let (_, _, previewPng, fullPng) = try processCapturedImage(decoded, uploadMaxEdge: 4096)
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let previewDataUrl = "data:image/png;base64,\(previewPng.base64EncodedString())"
        postState(box) { [self] s in
          guard lock.withLock({ photoRenderGen }) == gen else { return }
          lock.withLock { photoRealBytes = fullPng }
          s.setState(key: "photoRealDataUrl", value: previewDataUrl)
          s.setState(key: "photoRenderSource", value: "cycles")
          s.setState(key: "photoPendingSource", value: "")
          s.setState(key: "photoViewMode", value: "split")
          s.setState(key: "photoSplitPct", value: "50")
          s.setState(key: "photoRendering", value: "false")
          s.setState(key: "photoError", value: "")
          s.setState(key: "photoErrorSource", value: "")
          syncPhotoStageLayoutOnMain(
            s,
            photoWidth: readInt(s, "photoWidth", 0),
            photoHeight: readInt(s, "photoHeight", 0)
          )
          showToast(box, "Cycles render ready")
        }
      } catch {
        guard lock.withLock({ photoRenderGen }) == gen else { return }
        let msg = error.localizedDescription
        postState(box) { [self] s in
          guard lock.withLock({ photoRenderGen }) == gen else { return }
          s.setState(key: "photoRendering", value: "false")
          s.setState(key: "photoPendingSource", value: "")
          s.setState(key: "photoError", value: msg)
          s.setState(key: "photoErrorSource", value: "cycles")
          if readBool(s, "photoOpen", false) {
            syncPhotoStageLayoutOnMain(
              s,
              photoWidth: readInt(s, "photoWidth", 0),
              photoHeight: readInt(s, "photoHeight", 0)
            )
          } else {
            showToast(box, msg)
          }
        }
      }
    }
  }

  // MARK: - Preferences & Keychain

  private func prefString(_ key: String, _ fallback: String) -> String {
    defaults.string(forKey: key) ?? fallback
  }

  private func readApiKey() -> String {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: keychainApiKeyAccount,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecSuccess, let data = item as? Data,
      let str = String(data: data, encoding: .utf8)
    {
      lock.withLock { inMemoryApiKey = str }
      return str
    }
    return lock.withLock { inMemoryApiKey }
  }

  private func saveApiKey(_ key: String) {
    lock.withLock { inMemoryApiKey = key }
    let baseQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: keychainApiKeyAccount,
    ]
    SecItemDelete(baseQuery as CFDictionary)
    guard !key.isEmpty, let data = key.data(using: .utf8) else { return }
    var addQuery = baseQuery
    addQuery[kSecValueData as String] = data
    addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    _ = SecItemAdd(addQuery as CFDictionary, nil)
  }

  private func readPhotoApiKey() -> String {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: keychainPhotoApiKeyAccount,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecSuccess, let data = item as? Data,
      let str = String(data: data, encoding: .utf8)
    {
      lock.withLock { inMemoryPhotoApiKey = str }
      return str
    }
    return lock.withLock { inMemoryPhotoApiKey }
  }

  private func savePhotoApiKey(_ key: String) {
    lock.withLock { inMemoryPhotoApiKey = key }
    let baseQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: keychainPhotoApiKeyAccount,
    ]
    SecItemDelete(baseQuery as CFDictionary)
    guard !key.isEmpty, let data = key.data(using: .utf8) else { return }
    var addQuery = baseQuery
    addQuery[kSecValueData as String] = data
    addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    _ = SecItemAdd(addQuery as CFDictionary, nil)
  }

  // MARK: - StateStore & JSON helpers

  private func postState(_ box: StoreBox, _ block: @escaping @Sendable (StateStore) -> Void) {
    if Thread.isMainThread {
      block(box.store)
      NotificationCenter.default.post(name: RuntimeEnv.stateStorePatchTrigger, object: nil)
    } else {
      DispatchQueue.main.async {
        block(box.store)
        NotificationCenter.default.post(name: RuntimeEnv.stateStorePatchTrigger, object: nil)
      }
    }
  }

  private func postStateAsync(_ box: StoreBox, _ block: @escaping @Sendable (StateStore) -> Void)
    async
  {
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
      DispatchQueue.main.async {
        block(box.store)
        NotificationCenter.default.post(name: RuntimeEnv.stateStorePatchTrigger, object: nil)
        cont.resume()
      }
    }
  }

  private func readStr(_ store: StateStore, _ key: String, _ fallback: String) -> String {
    store.getState(key: key) ?? fallback
  }

  private func readBool(_ store: StateStore, _ key: String, _ fallback: Bool) -> Bool {
    switch store.getState(key: key)?.lowercased() {
    case "true", "1": return true
    case "false", "0": return false
    default: return fallback
    }
  }

  private func readInt(_ store: StateStore, _ key: String, _ fallback: Int) -> Int {
    parseArgInt(store.getState(key: key)) ?? fallback
  }

  private func readDouble(_ store: StateStore, _ key: String, _ fallback: Double) -> Double {
    guard let s = store.getState(key: key), let v = Double(s), v.isFinite else { return fallback }
    return v
  }

  private func parseArgBool(_ raw: String?) -> Bool {
    guard let r = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else {
      return false
    }
    return r == "true" || r == "1"
  }

  private func parseArgInt(_ raw: String?) -> Int? {
    guard let r = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !r.isEmpty else {
      return nil
    }
    if let i = Int(r) { return i }
    if let d = Double(r), d.isFinite { return Int(d) }
    return nil
  }

  private func sanitizeFinite(_ v: Double) -> Double { v.isFinite ? v : 0.0 }

  private func jsonBool(_ any: Any?) -> Bool {
    if let num = any as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() {
      return num.boolValue
    }
    if let b = any as? Bool { return b }
    if let s = any as? String { return parseArgBool(s) }
    return false
  }

  private func jsonInt(_ any: Any?, _ fallback: Int = 0) -> Int {
    if let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() {
      return num.intValue
    }
    if let s = any as? String, let i = parseArgInt(s) { return i }
    return fallback
  }

  private func jsonInt64(_ any: Any?, _ fallback: Int64 = 0) -> Int64 {
    if let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() {
      return num.int64Value
    }
    if let s = any as? String, let i = Int64(s) { return i }
    return fallback
  }

  private func jsonDouble(_ any: Any?, _ fallback: Double = 0.0) -> Double {
    if let num = any as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() {
      let v = num.doubleValue
      return v.isFinite ? v : fallback
    }
    if let s = any as? String, let v = Double(s), v.isFinite { return v }
    return fallback
  }

  private func jsonString(_ any: Any?, _ fallback: String = "") -> String {
    if let s = any as? String { return s }
    return fallback
  }

  private func parseJsonObject(_ raw: String) -> [String: Any]? {
    guard let data = raw.data(using: .utf8),
      let obj = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any]
    else { return nil }
    return obj
  }

  private func parseJsonArray(_ raw: String) -> [Any] {
    guard let data = raw.data(using: .utf8),
      let arr = try? JSONSerialization.jsonObject(with: data, options: []) as? [Any]
    else { return [] }
    return arr
  }

  private func parseStringArray(_ raw: String?) -> [String] {
    guard let raw, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
    return parseJsonArray(raw).compactMap { ($0 as? String).flatMap { $0.isEmpty ? nil : $0 } }
  }

  private func stringifyJson(_ obj: Any) -> String {
    guard JSONSerialization.isValidJSONObject(obj),
      let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
      let str = String(data: data, encoding: .utf8)
    else {
      return obj is [Any] ? "[]" : "{}"
    }
    return str
  }

  private func activeVersionIndex(_ versions: [Any]) -> Int {
    for (idx, entry) in versions.enumerated() {
      if let obj = entry as? [String: Any], jsonBool(obj["active"]) { return idx }
    }
    return -1
  }

  private func resolveUndoTargetId(_ versions: [Any]) -> String {
    let idx = activeVersionIndex(versions)
    guard idx >= 0, let cur = versions[idx] as? [String: Any] else { return "" }
    if cur.keys.contains("parentId") {
      if let rawParent = cur["parentId"] as? String {
        let trimmed = rawParent.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty,
          versions.contains(where: { ($0 as? [String: Any])?["id"] as? String == trimmed })
        {
          return trimmed
        }
      }
      return ""
    }
    if idx > 0, let prev = versions[idx - 1] as? [String: Any],
      let prevId = prev["id"] as? String, !prevId.isEmpty
    {
      return prevId
    }
    return ""
  }

  private func frameParseAngleDeg(_ tok: String) -> Double? {
    let s = tok.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.isEmpty || s == "auto" { return nil }
    if s.hasSuffix("rad") {
      return Double(s.dropLast(3)).map { $0 * 180.0 / Double.pi }
    }
    let stripped = s.hasSuffix("deg") ? String(s.dropLast(3)) : s
    return Double(stripped)
  }

  private func frameParseOrbit(_ raw: String) -> (theta: Double, phi: Double, radius: String)? {
    let parts = raw.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    guard parts.count >= 2,
      let theta = frameParseAngleDeg(parts[0]),
      let phi = frameParseAngleDeg(parts[1])
    else { return nil }
    return (theta, phi, parts.count >= 3 ? parts[2] : "auto")
  }

  private func frameIsLevelOrbit(_ raw: String) -> Bool {
    guard let p = frameParseOrbit(raw) else { return false }
    return abs(p.phi - 90.0) <= 0.75
  }

  private func frameLevelOrbit(_ raw: String) -> String {
    let p = frameParseOrbit(raw)
    let theta = p?.theta ?? 0.0
    let radius = p?.radius ?? "auto"
    return String(format: "%.2fdeg 90deg %@", locale: posixLocale, theta, radius)
  }

  private func frameParseMeters(_ tok: String) -> Double? {
    let s = tok.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.isEmpty || s == "auto" || s.hasSuffix("%") || s.hasSuffix("cm") || s.hasSuffix("mm") { return nil }
    let num = s.hasSuffix("m") ? String(s.dropLast(1)) : s
    guard !num.isEmpty, let v = Double(num), v.isFinite else { return nil }
    return v
  }

  private func frameParseTargetMeters(_ raw: String) -> (x: Double, y: Double, z: Double)? {
    let parts = raw.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    guard parts.count >= 3,
      let x = frameParseMeters(parts[0]),
      let y = frameParseMeters(parts[1]),
      let z = frameParseMeters(parts[2])
    else { return nil }
    return (x, y, z)
  }

  private func frameTiltToLensShift(pitchDeg: Double, fovDeg: Double, existingShift: Double = 0.0) -> (shift: Double, absorbedDeltaDeg: Double) {
    let maxShift = 0.35
    let s0 = existingShift.isFinite ? max(-maxShift, min(maxShift, existingShift)) : 0.0
    guard pitchDeg.isFinite else { return (s0 == 0.0 ? 0.0 : s0, 0.0) }
    let pitch = max(-85.0, min(85.0, pitchDeg))
    if abs(pitch) <= 0.75 { return (s0 == 0.0 ? 0.0 : s0, 0.0) }
    let fov = (fovDeg.isFinite && fovDeg > 0.0) ? max(12.0, min(110.0, fovDeg)) : 30.0
    let denom = 2.0 * tan(fov * Double.pi / 360.0)
    let basePitchRad = atan(s0 * denom)
    let totalPitchDeg = max(-85.0, min(85.0, pitch + basePitchRad * 180.0 / Double.pi))
    let rawShift = tan(totalPitchDeg * Double.pi / 180.0) / denom
    var shift = max(-maxShift, min(maxShift, rawShift))
    if abs(shift) <= 1e-4 { shift = 0.0 }
    shift = (shift * 10000.0).rounded() / 10000.0
    if shift == 0.0 { shift = 0.0 }
    let newPitchRad = atan(shift * denom)
    let absorbedDeltaDeg = (newPitchRad - basePitchRad) * 180.0 / Double.pi
    return (shift, absorbedDeltaDeg)
  }

  private func emitCameraAction(_ s: StateStore, _ payload: [String: Any]) {
    let rev = lock.withLock { () -> Int in
      cameraActionRev += 1
      return cameraActionRev
    }
    var copy = payload
    copy["rev"] = rev
    s.setState(key: "cameraAction", value: stringifyJson(copy))
  }

  private func bookmarkStorageKey(_ s: StateStore) -> String {
    let mf = readStr(s, "modelFile", "")
    let tt = readStr(s, "title", "")
    let id = mf.isEmpty ? (tt.isEmpty ? "default" : tt) : mf
    return "bookmarks." + String(id.prefix(80))
  }

  private func loadLocalSavedBookmarks(_ s: StateStore) -> [[String: Any]] {
    guard let raw = defaults.string(forKey: bookmarkStorageKey(s)), !raw.isEmpty else { return [] }
    return parseJsonArray(raw).compactMap { obj in
      guard let d = obj as? [String: Any], let n = d["name"] as? String, !n.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
      return d
    }
  }

  private func mergeBookmarkNameList(sceneList: [String], savedList: [[String: Any]]) -> [String] {
    var out: [String] = []
    var seen: Set<String> = []
    for r in sceneList {
      let s = r.trimmingCharacters(in: .whitespacesAndNewlines)
      let k = s.lowercased()
      if !s.isEmpty && seen.insert(k).inserted { out.append(s) }
    }
    for d in savedList {
      let s = ((d["name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let k = s.lowercased()
      if !s.isEmpty && seen.insert(k).inserted { out.append(s) }
    }
    return out
  }

  private func syncBookmarkState(_ s: StateStore, sceneList: [String], savedList: [[String: Any]]) {
    let merged = lock.withLock { () -> [String] in
      sceneBookmarkNames = sceneList
      savedBookmarks = savedList
      return mergeBookmarkNameList(sceneList: sceneList, savedList: savedList)
    }
    s.setState(key: "hasBookmarks", value: merged.isEmpty ? "false" : "true")
    s.setState(key: "bookmarkNames", value: stringifyJson(merged))
    s.setState(key: "savedBookmarkCount", value: String(savedList.count))
  }

  private func nextPhotoCaptureRev(_ s: StateStore) -> Int {
    let cur = readInt(s, "photoCaptureRevision", 0)
    return lock.withLock { () -> Int in
      photoRevCounter = max(photoRevCounter, cur) + 1
      return photoRevCounter
    }
  }

  private let autoFrameSystemPrompt = [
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

  private func sanitizeCameraRelayObj(_ raw: [String: Any]) -> [String: Any] {
    var out: [String: Any] = [:]
    let nav = ((raw["navigation"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if nav == "orbit" || nav == "walkthrough" || nav == "fly" { out["navigation"] = nav }
    let orbitRaw = String(((raw["orbit"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
    if !orbitRaw.isEmpty, let p = frameParseOrbit(orbitRaw) {
      let phi = max(1.0, min(179.0, p.phi))
      var r = p.radius
      if r.hasSuffix("m") {
        if let rv = Double(r.dropLast(1)), rv.isFinite {
          r = String(format: "%.3fm", locale: posixLocale, max(0.1, min(5000.0, rv)))
        } else {
          r = ""
        }
      }
      if !r.isEmpty { out["orbit"] = String(format: "%.2fdeg %.2fdeg %@", locale: posixLocale, p.theta, phi, r) }
    }
    let targetRaw = ((raw["target"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if !targetRaw.isEmpty {
      let parts = targetRaw.split(whereSeparator: { $0.isWhitespace }).map(String.init)
      if parts.count >= 3,
        let x = Double(parts[0].replacingOccurrences(of: "m", with: "", options: .caseInsensitive)),
        let y = Double(parts[1].replacingOccurrences(of: "m", with: "", options: .caseInsensitive)),
        let z = Double(parts[2].replacingOccurrences(of: "m", with: "", options: .caseInsensitive)),
        x.isFinite, y.isFinite, z.isFinite
      {
        out["target"] = String(format: "%.4fm %.4fm %.4fm", locale: posixLocale, x, y, z)
      }
    }
    if let arr = raw["eyePosition"] as? [Any], arr.count >= 3,
      let ex = (arr[0] as? NSNumber)?.doubleValue,
      let ey = (arr[1] as? NSNumber)?.doubleValue,
      let ez = (arr[2] as? NSNumber)?.doubleValue,
      ex.isFinite, ey.isFinite, ez.isFinite
    {
      out["eyePosition"] = [ex, ey, ez]
    }
    if let v = (raw["yawDeg"] as? NSNumber)?.doubleValue, v.isFinite { out["yawDeg"] = v }
    if let v = (raw["pitchDeg"] as? NSNumber)?.doubleValue, v.isFinite { out["pitchDeg"] = max(-85.0, min(85.0, v)) }
    if let v = (raw["eyeHeight"] as? NSNumber)?.doubleValue, v.isFinite { out["eyeHeight"] = max(0.4, min(4.0, v)) }
    if let v = (raw["fovDeg"] as? NSNumber)?.doubleValue, v.isFinite { out["fovDeg"] = max(18.0, min(100.0, v)) }
    if let j = raw["jump"] as? Bool { out["jump"] = j }
    return out
  }

  private func parseAutoFrameJsonObj(_ obj: [String: Any]) throws -> [String: Any] {
    var out = sanitizeCameraRelayObj(obj)
    let done = jsonBool(obj["done"])
    out["done"] = done
    let crit = ((obj["critique"] as? String) ?? "")
      .components(separatedBy: .whitespacesAndNewlines)
      .filter { !$0.isEmpty }
      .joined(separator: " ")
    out["critique"] = String(crit.prefix(160))
    if !done && out["orbit"] == nil && out["target"] == nil && out["eyePosition"] == nil && out["fovDeg"] == nil {
      throw StudioError("Auto-frame response contained no camera adjustment")
    }
    return out
  }

  private func parseAutoFrameText(_ raw: String) throws -> [String: Any] {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if let fenced = firstCapture(jsonFenceRegex, in: s) { s = fenced.trimmingCharacters(in: .whitespacesAndNewlines) }
    if let first = s.firstIndex(of: "{"), let last = s.lastIndex(of: "}"), first < last {
      s = String(s[first...last])
    }
    guard let obj = parseJsonObject(s) else { throw StudioError("Auto-frame model returned invalid JSON") }
    return try parseAutoFrameJsonObj(obj)
  }

  private func applyCameraRelay(_ box: StoreBox, rawJson: String) {
    postState(box) { [self] s in
      guard let raw = parseJsonObject(rawJson) else { return }
      let cam = sanitizeCameraRelayObj(raw)
      if cam.isEmpty { return }
      s.setState(key: "viewerBookmarkName", value: "")
      let orbit = (cam["orbit"] as? String) ?? ""
      let target = (cam["target"] as? String) ?? ""
      let resetsShift =
        !orbit.isEmpty || !target.isEmpty || cam["eyePosition"] != nil || cam["pitchDeg"] != nil || cam["navigation"] != nil
      if resetsShift { s.setState(key: "cameraLensShift", value: "0") }
      let nav = (cam["navigation"] as? String) ?? readStr(s, "navigation", "orbit")
      if cam["navigation"] != nil { s.setState(key: "navigation", value: nav) }
      if !orbit.isEmpty {
        s.setState(key: "pinnedCameraOrbit", value: orbit)
        s.setState(key: "lastCameraOrbit", value: orbit)
        s.setState(key: "frameIsLevel", value: frameIsLevelOrbit(orbit) ? "true" : "false")
      }
      if !target.isEmpty { s.setState(key: "pinnedCameraTarget", value: target) }
      let relayPitch = (cam["pitchDeg"] as? NSNumber)?.doubleValue
      lock.withLock {
        if !target.isEmpty { lastCameraTarget = target }
        if let p = relayPitch, p.isFinite { lastWalkPitchDeg = p }
        else if resetsShift { lastWalkPitchDeg = .nan }
      }
      if let fov = (cam["fovDeg"] as? NSNumber)?.doubleValue {
        s.setState(key: "maxFieldOfView", value: "100deg")
        if nav == "walkthrough" || nav == "fly" { s.setState(key: "walkFov", value: String(Int(fov.rounded()))) }
        else { s.setState(key: "fieldOfView", value: "\(fov)deg") }
      }
      if let eh = (cam["eyeHeight"] as? NSNumber)?.doubleValue { s.setState(key: "frameEyeHeight", value: String(eh)) }
      if !orbit.isEmpty || !target.isEmpty || cam["eyePosition"] != nil || cam["eyeHeight"] != nil || cam["jump"] != nil {
        var act: [String: Any] = ["jump": (cam["jump"] as? Bool) ?? true]
        if !orbit.isEmpty { act["orbit"] = orbit }
        if !target.isEmpty { act["target"] = target }
        if let ep = cam["eyePosition"] { act["eyePosition"] = ep }
        if let y = cam["yawDeg"] { act["yawDeg"] = y }
        if let p = cam["pitchDeg"] { act["pitchDeg"] = p }
        if let eh = cam["eyeHeight"] { act["eyeHeight"] = eh }
        emitCameraAction(s, act)
      }
    }
  }

  private func captureSilentSnapshot(
    _ box: StoreBox,
    maxDimension: Int,
    targetAspect: Double? = nil
  ) async throws -> String {
    let rev = nextPhotoCaptureRev(box.store)
    return try await withCheckedThrowingContinuation { cont in
      lock.withLock { pendingSilentCaptures[rev] = (cont, targetAspect) }
      postState(box) { s in
        s.setState(key: "photoCaptureOptions", value: "{\"scale\":1,\"maxDimension\":\(maxDimension),\"mimeType\":\"image/png\"}")
        s.setState(key: "photoCaptureRevision", value: String(rev))
      }
      Task { [self] in
        try? await Task.sleep(nanoseconds: 12_000_000_000)
        if let (expired, _) = lock.withLock({ pendingSilentCaptures.removeValue(forKey: rev) }) {
          expired.resume(throwing: StudioError("Timed out capturing viewport frame"))
        }
      }
    }
  }

  private func handleBridgeCaptureRequest(_ box: StoreBox, base: String, reqId: String, maxDim: Int) async {
    let url = apiUrl(base, "/context/capture-result/\(reqId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? reqId)")
    let bodyStr: String
    do {
      bodyStr = try await captureSilentSnapshot(box, maxDimension: maxDim)
    } catch {
      bodyStr = stringifyJson(["error": error.localizedDescription])
    }
    _ = try? await httpRequest(method: "POST", urlStr: url, headers: ["Content-Type": "application/json"], body: bodyStr.data(using: .utf8))
  }

  private func fetchAutoFrameSceneSummaryJson(_ box: StoreBox) async -> String {
    if isBridgeProjectActive(box.store) {
      let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
      if let (code, text) = try? await httpRequest(method: "GET", urlStr: apiUrl(base, "/project/scene-summary")),
        (200...299).contains(code),
        let obj = parseJsonObject(text),
        jsonBool(obj["ok"])
      {
        return stringifyJson(["bounds": obj["bounds"] ?? NSNull(), "items": obj["items"] ?? []])
      }
    }
    let layers = parseStringArray(readStr(box.store, "layerNames", "[]")).prefix(64).map { ["name": $0] }
    return stringifyJson(["bounds": NSNull(), "items": layers])
  }

  private func callDirectVisionAutoFrame(_ box: StoreBox, imageBase64: String, mimeType: String, userText: String) async throws -> String {
    let store = box.store
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let def = providerDefault(for: provider)
    let rawEndpoint = readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let endpoint = rawEndpoint.isEmpty ? def.endpoint : rawEndpoint
    let rawModel = readStr(store, "directModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let model = rawModel.isEmpty ? def.model : rawModel
    let key = readStr(store, "directApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard isAllowedDirectEndpoint(endpoint) else { throw StudioError("Endpoint must be https:// or http://localhost") }
    if provider == "anthropic" {
      var headers = ["Content-Type": "application/json", "anthropic-version": "2023-06-01"]
      if !key.isEmpty { headers["x-api-key"] = key }
      let body: [String: Any] = [
        "model": model.isEmpty ? "claude-sonnet-4-20250514" : model,
        "max_tokens": 512,
        "system": autoFrameSystemPrompt,
        "messages": [[
          "role": "user",
          "content": [
            ["type": "image", "source": ["type": "base64", "media_type": mimeType, "data": imageBase64]],
            ["type": "text", "text": userText],
          ],
        ]],
      ]
      let (code, text) = try await httpRequest(method: "POST", urlStr: endpoint, headers: headers, body: try JSONSerialization.data(withJSONObject: body))
      guard (200..<300).contains(code) else { throw StudioError("Anthropic HTTP \(code): \(String(text.prefix(200)))") }
      let blocks = (parseJsonObject(text)?["content"] as? [Any]) ?? []
      return blocks.compactMap { b -> String? in
        guard let obj = b as? [String: Any], (obj["type"] as? String) == "text" else { return nil }
        return obj["text"] as? String
      }.joined()
    }
    var headers = ["Content-Type": "application/json"]
    if !key.isEmpty { headers["Authorization"] = "Bearer \(key)" }
    var body: [String: Any] = [
      "temperature": 0.2,
      "stream": false,
      "messages": [
        ["role": "system", "content": autoFrameSystemPrompt],
        [
          "role": "user",
          "content": [
            ["type": "text", "text": userText],
            ["type": "image_url", "image_url": ["url": "data:\(mimeType);base64,\(imageBase64)"]],
          ],
        ],
      ],
    ]
    if !model.isEmpty { body["model"] = model }
    let (code, text) = try await httpRequest(method: "POST", urlStr: endpoint, headers: headers, body: try JSONSerialization.data(withJSONObject: body))
    guard (200..<300).contains(code) else { throw StudioError("LLM HTTP \(code): \(String(text.prefix(200)))") }
    let first = ((parseJsonObject(text)?["choices"] as? [Any])?.first) as? [String: Any]
    return jsonString((first?["message"] as? [String: Any])?["content"])
  }

  private func showToast(_ box: StoreBox, _ msg: String) {
    DispatchQueue.main.async { [self] in
      let prev = lock.withLock { () -> DispatchWorkItem? in
        let old = toastWorkItem
        toastWorkItem = nil
        return old
      }
      prev?.cancel()
      box.store.setState(key: "toastMessage", value: msg)
      NotificationCenter.default.post(name: RuntimeEnv.stateStorePatchTrigger, object: nil)
      if !msg.isEmpty {
        let item = DispatchWorkItem {
          box.store.setState(key: "toastMessage", value: "")
          NotificationCenter.default.post(name: RuntimeEnv.stateStorePatchTrigger, object: nil)
        }
        lock.withLock { toastWorkItem = item }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.6, execute: item)
      }
    }
  }

  // MARK: - URL, provider & formatting helpers

  private func normalizeBaseUrl(_ raw: String) -> String {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    while s.hasSuffix("/") { s.removeLast() }
    return s
  }

  private func apiUrl(_ base: String, _ endpoint: String) -> String {
    let lower = endpoint.lowercased()
    if lower.hasPrefix("http://") || lower.hasPrefix("https://") { return endpoint }
    let b = normalizeBaseUrl(base)
    let p = endpoint.hasPrefix("/") ? endpoint : "/\(endpoint)"
    return b.isEmpty ? p : "\(b)\(p)"
  }

  private func encodePathSegment(_ seg: String) -> String {
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/")
    return seg.addingPercentEncoding(withAllowedCharacters: allowed) ?? seg
  }

  private func normalizeProvider(_ raw: String) -> String {
    switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "gemini": return "gemini"
    case "openai": return "openai"
    case "anthropic": return "anthropic"
    case "openai-compatible", "custom": return "openai-compatible"
    default: return "gemini"
    }
  }

  private func providerDefault(for provider: String) -> ProviderDefault {
    providerDefaults[provider] ?? providerDefaults["gemini"]!
  }

  private func isLoopbackUrl(_ raw: String) -> Bool {
    guard let comps = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
      let h = comps.host?.lowercased()
    else { return false }
    return h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "[::1]"
      || h.hasSuffix(".localhost")
  }

  private func isAllowedDirectEndpoint(_ raw: String) -> Bool {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let comps = URLComponents(string: trimmed),
      let scheme = comps.scheme?.lowercased()
    else { return false }
    return scheme == "https" || (scheme == "http" && isLoopbackUrl(trimmed))
  }

  private func isShareableRemoteModelUrl(_ raw: String) -> Bool {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let comps = URLComponents(string: trimmed),
      let scheme = comps.scheme?.lowercased()
    else { return false }
    return scheme == "https" && !isLoopbackUrl(trimmed)
  }

  private func encodeQueryValue(_ value: String) -> String {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_.!~*'()"))
    return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
  }

  private func buildShareableModelUrl(modelUrl: String, configUrl: String) -> String? {
    let trimmed = modelUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    guard isShareableRemoteModelUrl(trimmed) else { return nil }
    var url = "\(publicStudioUrl)?model=\(encodeQueryValue(trimmed))"
    let cfg = configUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    if isShareableRemoteModelUrl(cfg) {
      url += "&config=\(encodeQueryValue(cfg))"
    }
    return url
  }

  private func isDirectReady(_ store: StateStore) -> Bool {
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let def = providerDefault(for: provider)
    let configured = readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let endpoint = configured.isEmpty ? def.endpoint : configured
    let key = readStr(store, "directApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    if endpoint.isEmpty || !isAllowedDirectEndpoint(endpoint) { return false }
    if def.requiresKey && key.isEmpty { return false }
    return true
  }

  private func normalizeSetupRunner(_ raw: String) -> String {
    let r = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    switch r {
    case "antigravity", "agy": return "antigravity"
    case "claude-code", "claude": return "claude-code"
    case "codex": return "codex"
    case "gemini-cli", "gemini": return "gemini-cli"
    case "watch": return "watch"
    case "custom": return "custom"
    default: return "antigravity"
    }
  }

  private func buildBridgeSetupCmd(_ runnerRaw: String) -> String {
    let runner = normalizeSetupRunner(runnerRaw)
    switch runner {
    case "watch":
      return "node apps/studio/bridge/cli.mjs --watch --project ."
    case "custom":
      return "node apps/studio/bridge/cli.mjs --runner custom --agent-cmd \"<cmd>\" --project ."
    default:
      return "node apps/studio/bridge/cli.mjs --runner \(runner) --project ."
    }
  }

  private func buildBridgeMcpCmd(_ rawUrl: String) -> String {
    let base = normalizeBaseUrl(rawUrl)
    if !base.isEmpty && base != defaultBridgeUrl {
      return "node apps/studio/bridge/cli.mjs mcp --url \(base)"
    }
    return "node apps/studio/bridge/cli.mjs mcp"
  }

  private func stopProjectEvents() {
    let prev = lock.withLock { () -> Task<Void, Never>? in
      eventsGeneration += 1
      let t = activeEventsTask
      activeEventsTask = nil
      return t
    }
    prev?.cancel()
  }

  private func reportPatchFailure(_ box: StoreBox, prefix: String, message: String?) {
    let raw = (message ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let msg = raw.isEmpty ? "Fast patch was rejected by viewer" : raw
    postState(box) { s in s.setState(key: "editError", value: "\(prefix): \(msg)") }
    showToast(box, "\(prefix): \(msg)")
  }

  private func applyGlbOnlyLiveUpdate(_ box: StoreBox, ev: [String: Any], projObj: [String: Any]) async {
    let reason = jsonString(ev["reason"])
    if reason == "patch" && !jsonBool(ev["rebuilt"]), var patchObj = ev["patch"] as? [String: Any] {
      patchObj["autoAccept"] = true
      do {
        let r = try await dispatchSceneEdit(box, payloadJson: stringifyJson(patchObj))
        if !parseArgBool(r["applied"]) {
          reportPatchFailure(box, prefix: "Patch error", message: r["error"])
        }
      } catch {
        reportPatchFailure(box, prefix: "Patch error", message: error.localizedDescription)
      }
    } else if reason == "restore" {
      while lock.withLock({ localPatchUndoDepth }) > 0 {
        guard let r = try? await dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}"),
          parseArgBool(r["applied"])
        else { break }
      }
      if let pending = projObj["pendingPatches"] as? [Any] {
        for rawPatch in pending {
          guard var p = rawPatch as? [String: Any] else { continue }
          p["autoAccept"] = true
          do {
            let r = try await dispatchSceneEdit(box, payloadJson: stringifyJson(p))
            if !parseArgBool(r["applied"]) {
              reportPatchFailure(box, prefix: "Patch replay failed", message: r["error"])
              break
            }
          } catch {
            reportPatchFailure(box, prefix: "Patch replay failed", message: error.localizedDescription)
            break
          }
        }
      }
    }
  }

  private func startProjectEvents(_ box: StoreBox, base: String) {
    let (gen, prev, hasEvents) = lock.withLock { () -> (Int, Task<Void, Never>?, Bool) in
      eventsGeneration += 1
      let g = eventsGeneration
      let t = activeEventsTask
      activeEventsTask = nil
      return (g, t, bridgeCapabilities.contains("events"))
    }
    prev?.cancel()
    guard hasEvents, let url = URL(string: apiUrl(base, "/events")) else { return }
    let task = Task { [self] in
      guard lock.withLock({ eventsGeneration == gen }) else { return }
      var req = URLRequest(url: url)
      req.httpMethod = "GET"
      req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
      req.cachePolicy = .reloadIgnoringLocalCacheData
      do {
        let (bytes, response) = try await sseSession.bytes(for: req)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
          return
        }
        for try await line in bytes.lines {
          if Task.isCancelled || !lock.withLock({ eventsGeneration == gen }) { break }
          guard line.hasPrefix("data:") else { continue }
          let payload = String(line.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
          guard let ev = parseJsonObject(payload) else { continue }
          let evType = jsonString(ev["type"])
          if evType == "project_updated", let projObj = ev["project"] as? [String: Any] {
            if readBool(box.store, "isEditing", false) || lock.withLock({ isRestoringVersion }) { continue }
            if !readBool(box.store, "hasModel", false) || !isBridgeProjectActive(box.store) { continue }
            let nextVer = jsonString(ev["versionId"], jsonString(projObj["activeVersionId"]))
            let curVer = readStr(box.store, "activeVersionId", "")
            let rawGlb = jsonString(projObj["glbUrl"])
            let nextUrl = rawGlb.isEmpty ? "" : apiUrl(base, rawGlb)
            let curUrl = readStr(box.store, "modelUrl", "")
            if !nextVer.isEmpty && nextVer == curVer && nextUrl == curUrl { continue }
            let projJson = stringifyJson(projObj)
            applyProject(box, projectJson: projJson, base: base, preserveView: true)
            if readBool(box.store, "scriptModalOpen", false) && readBool(box.store, "scriptModalIsBridge", false) {
              Task { await self.notifyScriptModalDiskChange(box, base: base) }
            }
            if !curUrl.isEmpty && nextUrl == curUrl {
              await applyGlbOnlyLiveUpdate(box, ev: ev, projObj: projObj)
            }
            let summary = jsonString(ev["summary"], nextVer.isEmpty ? "Scene reloaded" : "Updated \(nextVer)")
            showToast(box, "Live reload · \(summary)")
          } else if evType == "camera", let camObj = ev["camera"] as? [String: Any] {
            if !isBridgeProjectActive(box.store) || !readBool(box.store, "hasModel", false) { continue }
            applyCameraRelay(box, rawJson: stringifyJson(camObj))
          } else if evType == "capture_request" {
            if !isBridgeProjectActive(box.store) || !readBool(box.store, "hasModel", false) { continue }
            let reqId = jsonString(ev["requestId"])
            if !reqId.isEmpty {
              let maxDim = max(128, min(2048, (ev["maxDimension"] as? NSNumber)?.intValue ?? 768))
              Task { [self] in await handleBridgeCaptureRequest(box, base: base, reqId: reqId, maxDim: maxDim) }
            }
          } else if evType == "bookmarks", let arr = ev["savedBookmarks"] as? [Any] {
            if !isBridgeProjectActive(box.store) { continue }
            let listJson = stringifyJson(arr)
            postState(box) { [self] s in
              let decoded = parseJsonArray(listJson).compactMap { $0 as? [String: Any] }
              let sc = self.lock.withLock { self.sceneBookmarkNames }
              self.syncBookmarkState(s, sceneList: sc, savedList: decoded)
            }
          } else if evType == "watch_error" {
            let msg = jsonString(ev["message"])
            if !msg.isEmpty { showToast(box, "Watch build failed: \(msg)") }
          }
        }
      } catch {
        // Ignore stream cancellation or disconnect.
      }
    }
    let stillCurrent = lock.withLock { () -> Bool in
      guard eventsGeneration == gen else { return false }
      activeEventsTask = task
      return true
    }
    if !stillCurrent { task.cancel() }
  }

  private var localOverrideSession = false

  private func isBridgeProjectActive(_ store: StateStore) -> Bool {
    guard readBool(store, "bridgeConnected", false) else { return false }
    guard readStr(store, "activeDemoId", "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return false
    }
    return lock.withLock { !localOverrideSession }
  }

  private func syncBridgeContext(_ box: StoreBox, selections: [[String: Any]]) {
    guard isBridgeProjectActive(box.store), readBool(box.store, "hasModel", false) else { return }
    let hasCtx = lock.withLock { bridgeCapabilities.contains("context") }
    guard hasCtx else { return }
    let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
    guard !base.isEmpty else { return }
    let names = selections.compactMap { ($0["mesh"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    var payload: [String: Any] = [
      "selection": names,
      "prompt": readStr(box.store, "promptText", ""),
    ]
    if let last = selections.last,
      let hx = last["hitX"] as? Double,
      let hy = last["hitY"] as? Double,
      let hz = last["hitZ"] as? Double,
      hx.isFinite, hy.isFinite, hz.isFinite
    {
      payload["hitPoint"] = [hx, hy, hz]
    }
    var cam: [String: Any] = [:]
    let orbit = readStr(box.store, "lastCameraOrbit", "")
    if !orbit.isEmpty { cam["orbit"] = orbit }
    let nav = readStr(box.store, "navigation", "orbit")
    if !nav.isEmpty { cam["navigation"] = nav }
    let bm = readStr(box.store, "activeBookmark", "")
    if !bm.isEmpty { cam["bookmark"] = bm }
    if !cam.isEmpty { payload["camera"] = cam }
    guard let body = try? JSONSerialization.data(withJSONObject: payload) else { return }
    Task { [self] in
      _ = try? await httpRequest(
        method: "POST",
        urlStr: apiUrl(base, "/context"),
        headers: ["Content-Type": "application/json"],
        body: body)
    }
  }

  private struct PhotoCapability {
    let canPhotoreal: Bool
    let state: String
    let reason: String
    let provider: String
    let model: String
    let backendLabel: String
  }

  private func normalizePhotoProvider(_ raw: String) -> String {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s == "gemini" || s == "openai" { return s }
    return ""
  }

  private func resolvePhotoDirectCredentials(_ store: StateStore, provider: String) -> (apiKey: String, imageModel: String, allowDirectEndpoint: Bool) {
    let dProv = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let dKey = readStr(store, "directApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let dImgModel = readStr(store, "directImageModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let pProv = normalizePhotoProvider(readStr(store, "photoProvider", ""))
    let pKey = readStr(store, "photoApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let pImgModel = readStr(store, "photoImageModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let usingDedicatedKey = !pKey.isEmpty && (pProv.isEmpty || pProv == provider)
    let effKey = usingDedicatedKey ? pKey : (dProv == provider ? dKey : "")
    let defaultModel = provider == "openai" ? defaultOpenAiImageModel : defaultGeminiImageModel
    let applyDedicatedModel = pProv.isEmpty || pProv == provider
    let effModel = (applyDedicatedModel && !pImgModel.isEmpty) ? pImgModel : (dProv == provider && !dImgModel.isEmpty ? dImgModel : defaultModel)
    return (effKey, effModel, !usingDedicatedKey && dProv == provider)
  }

  private func currentViewportPointsOnMain() -> (width: Double, height: Double) {
    #if canImport(UIKit)
      return MainActor.assumeIsolated {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let bounds =
          scenes.flatMap(\.windows).first(where: \.isKeyWindow)?.bounds
          ?? scenes.flatMap(\.windows).first?.bounds
          ?? UIScreen.main.bounds
        return (Double(bounds.width), Double(bounds.height))
      }
    #elseif canImport(AppKit)
      return MainActor.assumeIsolated {
        let size = NSScreen.main?.visibleFrame.size ?? CGSize(width: 1280, height: 800)
        return (Double(size.width), Double(size.height))
      }
    #else
      return (390.0, 844.0)
    #endif
  }

  private func syncPhotoStageLayoutOnMain(_ store: StateStore, photoWidth: Int, photoHeight: Int) {
    let vp = currentViewportPointsOnMain()
    let vw = vp.width > 0 ? vp.width : 390.0
    let vh = vp.height > 0 ? vp.height : 844.0
    let compact = vw < 640.0 || vh < 560.0
    let pw = photoWidth > 0 ? Double(photoWidth) : vw
    let ph = photoHeight > 0 ? Double(photoHeight) : vh
    let aspect = max(0.25, min(4.0, pw / ph))
    let hasExtraRow =
      (!readStr(store, "photoRealDataUrl", "").isEmpty && readStr(store, "photoRenderSource", "") != "cycles") ||
      !readStr(store, "photoError", "").isEmpty ||
      !readStr(store, "frameAutoError", "").isEmpty
    let chromeH = compact ? (hasExtraRow ? 184.0 : 124.0) : (hasExtraRow ? 188.0 : 128.0)
    let availW = compact ? max(120.0, floor(vw - 24.0)) : max(360.0, floor(min(vw * 0.92, 1280.0) - 44.0))
    let availH = compact ? max(80.0, floor(vh - chromeH)) : max(240.0, floor(vh * 0.92 - chromeH))
    var stageW = availW
    var stageH = stageW / aspect
    if stageH > availH {
      stageH = availH
      stageW = stageH * aspect
    }
    let minStage = compact ? 80 : 160
    let finalW = max(minStage, min(Int(availW), Int(stageW.rounded())))
    let finalH = max(minStage, min(Int(availH), Int(stageH.rounded())))
    store.setState(key: "photoStageW", value: "\(finalW)px")
    store.setState(key: "photoStageH", value: "\(finalH)px")
    let orient = normalizePhotoOrientation(
      readStr(store, "photoOrientation", ""),
      viewportWidth: vw,
      viewportHeight: vh
    )
    let vfAspect = orient == "portrait" ? (3.0 / 4.0) : (4.0 / 3.0)
    var vfW = vw
    var vfH = vh
    if vw / vh > vfAspect {
      vfW = max(1.0, min(vw, (vh * vfAspect).rounded()))
    } else if vw / vh < vfAspect {
      vfH = max(1.0, min(vh, (vw / vfAspect).rounded()))
    }
    let vfWi = Int(vfW.rounded())
    let vfHi = Int(vfH.rounded())
    let vfX = max(0, (Int(vw.rounded()) - vfWi) / 2)
    let vfY = max(0, (Int(vh.rounded()) - vfHi) / 2)
    store.setState(key: "vfPadX", value: "\(vfX)px")
    store.setState(key: "vfPadY", value: "\(vfY)px")
    store.setState(key: "vfFrameW", value: "\(vfWi)px")
    store.setState(key: "vfFrameH", value: "\(vfHi)px")
  }

  private func resolvePhotoCapability(_ store: StateStore) -> PhotoCapability {
    let mode = readStr(store, "backendMode", "bridge").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let connected = readBool(store, "bridgeConnected", false)
    let editAgent = readStr(store, "bridgeAgent", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let dProv = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let dDef = providerDefault(for: dProv)
    let configuredEp = readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let endpoint = configuredEp.isEmpty ? dDef.endpoint : configuredEp
    let dKey = readStr(store, "directApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let dImgModel = readStr(store, "directImageModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let pProv = normalizePhotoProvider(readStr(store, "photoProvider", ""))
    let pKey = readStr(store, "photoApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let pImgModel = readStr(store, "photoImageModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let (caps, bridgeLabel) = lock.withLock { (bridgeCapabilities, bridgePhotorealLabel) }

    if mode == "bridge" && connected && caps.contains("photoreal") {
      return PhotoCapability(
        canPhotoreal: true,
        state: "ready",
        reason: "",
        provider: "bridge",
        model: bridgeLabel,
        backendLabel: bridgeLabel.isEmpty ? "Bridge Photoreal" : "Bridge · \(bridgeLabel)"
      )
    }

    if mode != "offline" {
      if !pKey.isEmpty {
        let effProv = !pProv.isEmpty ? pProv : ((dProv == "gemini" || dProv == "openai") ? dProv : "gemini")
        let defaultModel = effProv == "openai" ? defaultOpenAiImageModel : defaultGeminiImageModel
        let model = !pImgModel.isEmpty ? pImgModel : ((effProv == dProv && !dImgModel.isEmpty) ? dImgModel : defaultModel)
        let provName = effProv == "openai" ? "OpenAI" : "Gemini"
        return PhotoCapability(
          canPhotoreal: true,
          state: "ready",
          reason: "",
          provider: effProv,
          model: model,
          backendLabel: "\(provName) · \(model)"
        )
      }
      if (dProv == "gemini" || dProv == "openai") && !dKey.isEmpty {
        let defaultModel = dProv == "openai" ? defaultOpenAiImageModel : defaultGeminiImageModel
        let applyDedicatedModel = pProv.isEmpty || pProv == dProv
        let model = (applyDedicatedModel && !pImgModel.isEmpty) ? pImgModel : (!dImgModel.isEmpty ? dImgModel : defaultModel)
        let provName = dProv == "openai" ? "OpenAI" : "Gemini"
        return PhotoCapability(
          canPhotoreal: true,
          state: "ready",
          reason: "",
          provider: dProv,
          model: model,
          backendLabel: "\(provName) · \(model)"
        )
      }
    }

    if mode == "bridge" && connected {
      let agentName = editAgent.isEmpty ? "Studio Bridge" : editAgent
      return PhotoCapability(
        canPhotoreal: false,
        state: "text-only",
        reason: "Edit pane uses \(agentName) (3D code edits, not image generation) — Copy Scene Prompt for any image tool, or configure Image AI in Settings.",
        provider: "bridge",
        model: "",
        backendLabel: ""
      )
    }

    if mode == "direct" {
      if (dProv == "anthropic" && !dKey.isEmpty) || (dProv == "openai-compatible" && !endpoint.isEmpty) {
        let label = dProv == "anthropic" ? "Anthropic" : "Custom"
        return PhotoCapability(
          canPhotoreal: false,
          state: "text-only",
          reason: "Edit provider (\(label)) is text-only — Copy Scene Prompt for any image tool, or configure Image AI in Settings.",
          provider: dProv,
          model: "",
          backendLabel: ""
        )
      }
      return PhotoCapability(canPhotoreal: false, state: "offline", reason: "", provider: dProv, model: "", backendLabel: "")
    }

    return PhotoCapability(canPhotoreal: false, state: "offline", reason: "", provider: "", model: "", backendLabel: "")
  }

  private func updateBackendStatus(_ store: StateStore) {
    let mode = readStr(store, "backendMode", "bridge")
    let connected = readBool(store, "bridgeConnected", false)
    let agent = readStr(store, "bridgeAgent", "")
    let liveWatch = readBool(store, "bridgeLiveWatch", false)
    let url = normalizeBaseUrl(readStr(store, "bridgeUrl", ""))
    if mode == "direct" {
      let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
      let label = providerDefault(for: provider).label
      let ready = isDirectReady(store)
      store.setState(key: "backendDotColor", value: ready ? "#38bdf8" : "#94a3b8")
      store.setState(
        key: "backendStatusLabel", value: ready ? "Direct · \(label)" : "Direct API (setup)")
    } else if mode == "offline" {
      store.setState(key: "backendDotColor", value: "#94a3b8")
      store.setState(key: "backendStatusLabel", value: "Offline")
    } else if connected {
      let remote = !url.isEmpty && !isLoopbackUrl(url)
      let activeLabel = !agent.isEmpty ? agent : (liveWatch ? "Live Watch" : "")
      store.setState(key: "backendDotColor", value: activeLabel.isEmpty ? "#f59e0b" : "#22c55e")
      let label: String
      if activeLabel.isEmpty {
        label = "Bridge (no agent)"
      } else {
        label = remote ? "Remote · \(activeLabel)" : "Local · \(activeLabel)"
      }
      store.setState(key: "backendStatusLabel", value: label)
    } else {
      store.setState(key: "backendDotColor", value: "#94a3b8")
      store.setState(key: "backendStatusLabel", value: "Offline")
    }
    let cap = resolvePhotoCapability(store)
    let (hasAgentCap, hasPhotorealCap, hasAutoFrameCap, hasCyclesCap, cyclesLbl) = lock.withLock {
      (
        bridgeCapabilities.contains("coding-agent"),
        bridgeCapabilities.contains("photoreal"),
        bridgeCapabilities.contains("auto-frame"),
        bridgeCapabilities.contains("cycles"),
        bridgeCyclesLabel
      )
    }
    let hasCycles = connected && hasCyclesCap
    store.setState(key: "bridgeHasAgent", value: (connected && (hasAgentCap || !agent.isEmpty || liveWatch)) ? "true" : "false")
    store.setState(key: "bridgeHasPhotoreal", value: (connected && hasPhotorealCap) ? "true" : "false")
    store.setState(key: "bridgeHasAutoFrame", value: (connected && hasAutoFrameCap) ? "true" : "false")
    store.setState(key: "bridgeHasCycles", value: hasCycles ? "true" : "false")
    store.setState(key: "canRenderCycles", value: (hasCycles && isBridgeProjectActive(store)) ? "true" : "false")
    store.setState(key: "bridgeCyclesLabel", value: (hasCycles && !cyclesLbl.isEmpty) ? cyclesLbl : "Blender Cycles")
    store.setState(key: "photoCanPhotoreal", value: cap.canPhotoreal ? "true" : "false")
    store.setState(key: "photoAiState", value: cap.state)
    store.setState(key: "photoBackendLabel", value: cap.backendLabel)
    store.setState(key: "photoCapabilityReason", value: cap.reason)
    if readBool(store, "photoOpen", false) {
      syncPhotoStageLayoutOnMain(
        store,
        photoWidth: readInt(store, "photoWidth", 0),
        photoHeight: readInt(store, "photoHeight", 0)
      )
    }
    syncCreateMediaCapability(store)
  }

  private func applySelection(_ box: StoreBox, selections: [[String: Any]]) {
    var names: [String] = []
    for item in selections {
      guard let raw = item["mesh"] as? String else { continue }
      let m = String(raw.prefix(200))
      if !m.isEmpty && !names.contains(m) { names.append(m) }
      if names.count >= maxSelectedMeshes { break }
    }
    let encoded: String
    if names.isEmpty {
      encoded = ""
    } else if names.count == 1
      && !names[0].trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("[")
    {
      encoded = names[0]
    } else {
      encoded = stringifyJson(names)
    }
    let selectionsJson = stringifyJson(selections)
    postState(box) { s in
      s.setState(key: "selections", value: selectionsJson)
      s.setState(key: "selectedMeshes", value: encoded)
    }
    syncBridgeContext(box, selections: selections)
  }

  private func buildLayerRowsJson(
    _ layers: [String],
    hidden: [String],
    solo: String,
    filter: String = ""
  ) -> String {
    let hiddenSet = Set(hidden)
    let q = filter.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    var rows: [[String: Any]] = []
    for name in layers {
      if !q.isEmpty && !name.lowercased().contains(q) { continue }
      let isHidden = !solo.isEmpty ? (solo != name) : hiddenSet.contains(name)
      rows.append(["name": name, "hidden": isHidden, "solo": solo == name])
    }
    return stringifyJson(rows)
  }

  private func applyLayerState(
    _ s: StateStore,
    layers: [String],
    hidden: [String],
    solo: String,
    filter: String
  ) {
    let list = layers.filter { !$0.isEmpty }
    let layerSet = Set(list)
    var seenHidden = Set<String>()
    var cleanHidden: [String] = []
    for h in hidden where layerSet.contains(h) && !seenHidden.contains(h) {
      seenHidden.insert(h)
      cleanHidden.append(h)
    }
    let cleanSolo = layerSet.contains(solo) ? solo : ""
    let visibleCount = !cleanSolo.isEmpty ? 1 : max(0, list.count - cleanHidden.count)
    let hiddenCount = max(0, list.count - visibleCount)
    s.setState(key: "layerNames", value: stringifyJson(list))
    s.setState(key: "hiddenLayerList", value: stringifyJson(cleanHidden))
    s.setState(key: "hiddenLayersStr", value: cleanHidden.joined(separator: ","))
    s.setState(key: "soloLayer", value: cleanSolo)
    s.setState(key: "layerFilter", value: filter)
    s.setState(key: "visibleLayerCount", value: String(visibleCount))
    s.setState(key: "hiddenLayerCount", value: String(hiddenCount))
    s.setState(key: "layerRows", value: buildLayerRowsJson(list, hidden: cleanHidden, solo: cleanSolo, filter: filter))
    if list.isEmpty {
      s.setState(key: "layersOpen", value: "false")
    }
  }

  private func formatBytes(_ bytes: Int64) -> String {
    if bytes < 1024 { return "\(bytes) B" }
    if bytes < 1024 * 1024 {
      return String(format: "%.1f KB", locale: posixLocale, Double(bytes) / 1024.0)
    }
    return String(format: "%.2f MB", locale: posixLocale, Double(bytes) / (1024.0 * 1024.0))
  }

  private func formatHour(_ h: Double) -> String {
    let clamped = (h.truncatingRemainder(dividingBy: 24.0) + 24.0).truncatingRemainder(dividingBy: 24.0)
    let hh = Int(floor(clamped))
    let mm = Int(((clamped - Double(hh)) * 60.0).rounded())
    let fh = (mm == 60) ? (hh + 1) % 24 : hh
    let fm = (mm == 60) ? 0 : mm
    return String(format: "%02d:%02d", locale: posixLocale, fh, fm)
  }

  private func computeSunHours(latDeg: Double, lonDeg: Double, tz: Double, isoDate: String) -> (
    Double, Double
  ) {
    let lat = max(-89.0, min(89.0, latDeg))
    var doy = 172
    let parts = isoDate.split(separator: "-")
    if parts.count == 3, let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]) {
      var cal = Calendar(identifier: .gregorian)
      cal.timeZone = TimeZone(secondsFromGMT: 0) ?? .current
      let comps = DateComponents(year: y, month: m, day: d)
      if let date = cal.date(from: comps), let ord = cal.ordinality(of: .day, in: .year, for: date) {
        doy = ord
      }
    }
    let rad = Double.pi / 180.0
    let decl = 23.44 * rad * sin((2.0 * Double.pi / 365.0) * Double(doy - 81))
    let cosH = max(
      -1.0,
      min(
        1.0,
        -tan(lat * rad) * tan(decl) - 0.0145 / (cos(lat * rad) * cos(decl))
      ))
    let halfDay = (acos(cosH) / rad) / 15.0
    let noon = 12.0 + (tz * 15.0 - lonDeg) / 15.0
    return (max(0.5, min(11.5, noon - halfDay)), max(12.5, min(23.5, noon + halfDay)))
  }

  private func localIsoDate() -> String {
    let c = Calendar.current.dateComponents([.year, .month, .day], from: Date())
    return String(
      format: "%04d-%02d-%02d",
      locale: posixLocale,
      c.year ?? 2026,
      c.month ?? 1,
      c.day ?? 1)
  }

  private func localTzOffsetHours() -> Double {
    Double(TimeZone.current.secondsFromGMT()) / 3600.0
  }

  private func applySolarMeta(_ store: StateStore, solar: [String: Any], preserveUserTime: Bool) {
    guard solar["latitude"] != nil else { return }
    let lat = jsonDouble(solar["latitude"], .nan)
    guard lat.isFinite else { return }
    let lon = jsonDouble(solar["longitude"], 0.0)
    let rawTz: Double
    if let v = solar["tzOffsetHours"], !(v is NSNull) {
      rawTz = jsonDouble(v, localTzOffsetHours())
    } else if let v = solar["tz"], !(v is NSNull) {
      rawTz = jsonDouble(v, localTzOffsetHours())
    } else {
      rawTz = localTzOffsetHours()
    }
    let fallbackTz = rawTz.isFinite ? rawTz : localTzOffsetHours()
    let tz = preserveUserTime ? readDouble(store, "solarTz", fallbackTz) : fallbackTz
    let north =
      solar["northYawDeg"] != nil
      ? jsonDouble(solar["northYawDeg"], 0.0) : jsonDouble(solar["northYaw"], 0.0)
    let solarDate = jsonString(solar["date"], "").trimmingCharacters(in: .whitespacesAndNewlines)
    let fallbackDate = solarDate.isEmpty ? localIsoDate() : solarDate
    let curDate = preserveUserTime
      ? readStr(store, "solarDate", fallbackDate).trimmingCharacters(in: .whitespacesAndNewlines)
      : fallbackDate
    let dateStr = curDate.isEmpty ? fallbackDate : curDate
    let rawTod = (solar["timeOfDay"] is NSNull) ? 12.0 : jsonDouble(solar["timeOfDay"], 12.0)
    let fallbackTod = rawTod.isFinite ? rawTod : 12.0
    let tod = preserveUserTime ? readDouble(store, "timeOfDay", fallbackTod) : fallbackTod
    let (sr, ss) = computeSunHours(latDeg: lat, lonDeg: lon, tz: tz, isoDate: dateStr)
    store.setState(key: "hasSolar", value: "true")
    store.setState(key: "solarLatitude", value: String(lat))
    store.setState(key: "solarLongitude", value: String(lon))
    store.setState(key: "solarTz", value: String(tz))
    store.setState(key: "northYaw", value: String(north))
    store.setState(key: "solarDate", value: dateStr)
    let prevExpr = preserveUserTime
      ? readStr(store, "timeOfDayExpr", "").trimmingCharacters(in: .whitespacesAndNewlines)
      : ""
    store.setState(key: "timeOfDay", value: String(tod))
    store.setState(key: "timeOfDayExpr", value: prevExpr.isEmpty ? String(tod) : prevExpr)
    store.setState(key: "timeOfDayLabel", value: formatHour(tod))
    store.setState(key: "sunriseHour", value: String(sr))
    store.setState(key: "sunsetHour", value: String(ss))
    store.setState(key: "sunriseLabel", value: formatHour(sr))
    store.setState(key: "sunsetLabel", value: formatHour(ss))
    let sign = tz >= 0 ? "+" : ""
    store.setState(
      key: "solarSummaryText",
      value: String(
        format: "%.3f, %.3f · UTC%@%.1f · North %.1f deg",
        locale: posixLocale, lat, lon, sign, tz, north))
  }

  // MARK: - HTTP & bridge sync

  private func httpRequest(
    method: String,
    urlStr: String,
    headers: [String: String] = [:],
    body: Data? = nil,
    timeoutInterval: TimeInterval = 120
  ) async throws -> (Int, String) {
    guard let url = URL(string: urlStr) else {
      throw StudioError("Invalid URL: \(urlStr)")
    }
    var req = URLRequest(url: url)
    req.httpMethod = method
    req.cachePolicy = .reloadIgnoringLocalCacheData
    req.timeoutInterval = timeoutInterval
    for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
    req.httpBody = body
    let (data, response) = try await httpSession.data(for: req)
    let code = (response as? HTTPURLResponse)?.statusCode ?? 0
    let text = String(data: data, encoding: .utf8) ?? ""
    return (code, text)
  }

  private func connectBridge(_ box: StoreBox, rawUrl: String, silent: Bool) async {
    let base = normalizeBaseUrl(rawUrl)
    defaults.set(base, forKey: "bridgeUrl")
    await postStateAsync(box) { [self] s in
      s.setState(key: "bridgeUrl", value: base)
      s.setState(key: "bridgeMcpCmd", value: buildBridgeMcpCmd(base))
    }
    guard !base.isEmpty else { return }
    do {
      let (code, text) = try await httpRequest(method: "GET", urlStr: apiUrl(base, "/health"))
      guard (200..<300).contains(code) else { throw StudioError("HTTP \(code)") }
      guard let health = parseJsonObject(text), jsonBool(health["ok"]) else {
        throw StudioError("Unexpected health response")
      }
      let caps = Set(
        ((health["capabilities"] as? [Any]) ?? []).compactMap {
          ($0 as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        }.filter { !$0.isEmpty }
      )
      let photoMeta = health["photoreal"] as? [String: Any]
      let pLabel = jsonString(photoMeta?["label"], jsonString(photoMeta?["model"], jsonString(photoMeta?["provider"])))
        .trimmingCharacters(in: .whitespacesAndNewlines)
      let cyclesMeta = health["cycles"] as? [String: Any]
      let cLabel = jsonString(cyclesMeta?["label"], jsonString(cyclesMeta?["provider"]))
        .trimmingCharacters(in: .whitespacesAndNewlines)
      lock.withLock {
        bridgeCapabilities = caps
        bridgePhotorealLabel = pLabel
        bridgeCyclesLabel = cLabel
      }
      let liveWatch = jsonBool(health["watch"]) || caps.contains("live-watch")
      let preserveDirect = silent && readStr(box.store, "backendMode", "bridge") == "direct"
      let runner = jsonString(health["runner"], "none")
      let agent = jsonString(health["agent"], "")
      await postStateAsync(box) { [self] s in
        s.setState(key: "bridgeConnected", value: "true")
        s.setState(key: "bridgeRunner", value: runner)
        s.setState(key: "bridgeAgent", value: agent)
        s.setState(key: "bridgeLiveWatch", value: liveWatch ? "true" : "false")
        if !preserveDirect { s.setState(key: "backendMode", value: "bridge") }
        s.setState(key: "bridgeError", value: "")
        if caps.contains("auto-frame") && readStr(s, "backendModalContext", "") == "auto-frame" {
          s.setState(key: "backendModalNotice", value: "")
          s.setState(key: "backendModalContext", value: "")
          s.setState(key: "frameAutoError", value: "")
        }
        let hasRunner = caps.contains("coding-agent") || !agent.isEmpty
        let modalCtx = readStr(s, "backendModalContext", "")
        if hasRunner && (modalCtx == "create-media" || modalCtx == "create-prompt") {
          s.setState(key: "backendModalNotice", value: "")
          s.setState(key: "backendModalContext", value: "")
          s.setState(key: "backendModalOpen", value: "false")
        }
        updateBackendStatus(s)
      }
      if !preserveDirect { defaults.set("bridge", forKey: "backendMode") }
      startProjectEvents(box, base: base)
      let currentSels = parseJsonArray(readStr(box.store, "selections", "[]")).compactMap { $0 as? [String: Any] }
      syncBridgeContext(box, selections: currentSels)
      if !readBool(box.store, "createModalOpen", false) {
        let (pCode, pText) = try await httpRequest(method: "GET", urlStr: apiUrl(base, "/project"))
        if (200..<300).contains(pCode) {
          applyProject(box, projectJson: pText, base: base, preserveView: false)
        }
      }
      if !silent {
        let label = !agent.isEmpty ? agent : (liveWatch ? "Studio Live Watch" : "Studio bridge")
        showToast(box, "Connected to \(label)")
      }
    } catch {
      stopProjectEvents()
      lock.withLock {
        bridgeCapabilities = []
        bridgePhotorealLabel = ""
        bridgeCyclesLabel = ""
      }
      let msg = error.localizedDescription
      postState(box) { [self] s in
        s.setState(key: "bridgeConnected", value: "false")
        s.setState(key: "bridgeRunner", value: "none")
        s.setState(key: "bridgeAgent", value: "")
        s.setState(key: "bridgeLiveWatch", value: "false")
        if !silent { s.setState(key: "bridgeError", value: "Could not reach bridge: \(msg)") }
        updateBackendStatus(s)
      }
    }
  }

  private func formatVersionDisplayLabel(_ label: String, _ summary: String) -> String {
    let base = label.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanSummary = summary
      .components(separatedBy: .whitespacesAndNewlines)
      .filter { !$0.isEmpty }
      .joined(separator: " ")
    if cleanSummary.isEmpty || cleanSummary == base { return base }
    return base.isEmpty ? cleanSummary : "\(base) · \(cleanSummary)"
  }

  private func buildHistoryState(_ versions: [[String: Any]], activeVersionId: String) -> (
    historyItemsJson: String, activeVersionLabel: String
  ) {
    var items: [[String: Any]] = []
    var activeLabel = ""
    for v in versions.reversed() {
      let id = jsonString(v["id"])
      let rawLabel = jsonString(v["label"], id)
      let label = rawLabel.isEmpty ? id : rawLabel
      let summary = jsonString(v["summary"])
      let displayLabel = formatVersionDisplayLabel(label, summary)
      let active = jsonBool(v["active"])
      if active && activeLabel.isEmpty { activeLabel = displayLabel }
      items.append([
        "id": id,
        "label": label,
        "summary": summary,
        "displayLabel": displayLabel,
        "active": active,
      ])
    }
    if activeLabel.isEmpty && !activeVersionId.isEmpty {
      if let hit = items.first(where: { jsonString($0["id"]) == activeVersionId }) {
        activeLabel = jsonString(hit["displayLabel"], activeVersionId)
      } else {
        activeLabel = activeVersionId
      }
    }
    if activeLabel.isEmpty, let first = items.first {
      activeLabel = jsonString(first["displayLabel"])
    }
    return (stringifyJson(items), activeLabel)
  }

  private func canShareBridgeEntry(_ entryFile: String, sourceFiles: [[String: Any]]) -> Bool {
    let lower = entryFile.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if lower.isEmpty || (!lower.hasSuffix(".js") && !lower.hasSuffix(".mjs")) { return false }
    let nonPatchCount = sourceFiles.filter { item in
      jsonString(item["path"]).replacingOccurrences(of: "\\", with: "/") != "src/patches.js"
    }.count
    return nonPatchCount <= 1
  }

  private func deflateRawBase64Url(_ data: Data) -> String? {
    #if canImport(Compression)
      var cap = max(64, data.count + 64)
      for _ in 0..<4 {
        var dst = Data(count: cap)
        let written: Int = data.withUnsafeBytes { srcRaw in
          dst.withUnsafeMutableBytes { dstRaw in
            guard let srcPtr = srcRaw.bindMemory(to: UInt8.self).baseAddress,
                  let dstPtr = dstRaw.bindMemory(to: UInt8.self).baseAddress else { return 0 }
            return compression_encode_buffer(dstPtr, cap, srcPtr, data.count, nil, COMPRESSION_ZLIB)
          }
        }
        if written > 0 {
          dst.count = written
          return dst.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        }
        cap *= 2
      }
      return nil
    #else
      return nil
    #endif
  }

  private func buildProjectLists(_ project: [String: Any], base: String) -> (
    filesJson: String, refFilesJson: String, sourceFilesJson: String,
    exportsJson: String, extraExportsJson: String, primaryGlbUrl: String, primaryGlbSize: String,
    versionsJson: String, historyItemsJson: String,
    activeVersionLabel: String, canUndoByVersion: Bool, canShareBridge: Bool
  ) {
    var files: [[String: Any]] = []
    var refFiles: [[String: Any]] = []
    var sourceFiles: [[String: Any]] = []
    for raw in (project["files"] as? [Any]) ?? [] {
      guard let f = raw as? [String: Any] else { continue }
      let bytes = jsonInt64(f["bytes"], 0)
      let kind = jsonString(f["kind"], "other")
      let item: [String: Any] = [
        "path": jsonString(f["path"]),
        "name": jsonString(f["name"]),
        "kind": kind,
        "bytes": bytes,
        "sizeLabel": formatBytes(bytes),
        "url": apiUrl(base, jsonString(f["url"])),
      ]
      files.append(item)
      if kind == "reference" { refFiles.append(item) }
      if kind == "source" { sourceFiles.append(item) }
    }

    var exports: [[String: Any]] = []
    var extraExports: [[String: Any]] = []
    var primaryGlbUrl = ""
    var primaryGlbSize = formatBytes(jsonInt64(project["modelBytes"], 0))
    for raw in (project["exports"] as? [Any]) ?? [] {
      guard let ex = raw as? [String: Any] else { continue }
      let id = jsonString(ex["id"])
      let sizeLabel = formatBytes(jsonInt64(ex["bytes"], 0))
      let url = apiUrl(base, jsonString(ex["url"]))
      let item: [String: Any] = [
        "id": id,
        "label": jsonString(ex["label"]),
        "filename": jsonString(ex["filename"]),
        "sizeLabel": sizeLabel,
        "url": url,
      ]
      exports.append(item)
      if id == "primary" {
        primaryGlbUrl = url
        primaryGlbSize = sizeLabel
      } else {
        extraExports.append(item)
      }
    }

    let rawVersions = (project["versions"] as? [Any]) ?? []
    var versions: [[String: Any]] = []
    for (idx, raw) in rawVersions.enumerated() {
      guard let v = raw as? [String: Any] else { continue }
      let active = jsonBool(v["active"])
      let id = jsonString(v["id"])
      let label = jsonString(v["label"], id)
      let glb = jsonString(v["glbUrl"])
      let parentVal: Any
      if v.keys.contains("parentId") {
        let p = jsonString(v["parentId"]).trimmingCharacters(in: .whitespacesAndNewlines)
        if p.isEmpty {
          parentVal = NSNull()
        } else {
          parentVal = p
        }
      } else if idx > 0, let prev = rawVersions[idx - 1] as? [String: Any] {
        let prevId = jsonString(prev["id"])
        if prevId.isEmpty {
          parentVal = NSNull()
        } else {
          parentVal = prevId
        }
      } else {
        parentVal = NSNull()
      }
      versions.append([
        "id": id,
        "label": label.isEmpty ? id : label,
        "parentId": parentVal,
        "summary": jsonString(v["summary"]),
        "glbUrl": glb.isEmpty ? "" : apiUrl(base, glb),
        "active": active,
      ])
    }

    let canUndoByVersion = !resolveUndoTargetId(versions).isEmpty
    let canShareBridge = canShareBridgeEntry(jsonString(project["entryFile"]), sourceFiles: sourceFiles)
    let historyState = buildHistoryState(versions, activeVersionId: jsonString(project["activeVersionId"]))
    return (
      stringifyJson(files), stringifyJson(refFiles), stringifyJson(sourceFiles),
      stringifyJson(exports), stringifyJson(extraExports), primaryGlbUrl, primaryGlbSize,
      stringifyJson(versions), historyState.historyItemsJson,
      historyState.activeVersionLabel, canUndoByVersion, canShareBridge
    )
  }

  private func applyProject(_ box: StoreBox, projectJson: String, base: String, preserveView: Bool) {
    postState(box) { [self] s in
      guard let project = parseJsonObject(projectJson) else { return }
      let lists = buildProjectLists(project, base: base)
      let rawGlb = jsonString(project["glbUrl"])
      let resolvedGlb = rawGlb.isEmpty ? "" : apiUrl(base, rawGlb)
      let prevUrl = readStr(s, "modelUrl", "")
      let title = jsonString(project["title"], "Three-Live Studio")
      let undoDepth = lock.withLock { localPatchUndoDepth }
      let viewerMood = jsonString((project["viewer"] as? [String: Any])?["mood"]).trimmingCharacters(in: .whitespacesAndNewlines)
      lock.withLock {
        localOverrideSession = false
        lastViewerMood = viewerMood
        loadedDemoId = ""
        loadedDemoSource = ""
        activeModelConfigUrl = ""
      }
      let camCfg = project["camera"] as? [String: Any]
      let viewerCfg = project["viewer"] as? [String: Any]
      if !preserveView {
        resetViewState(s)
        var explicitSidecar: [String: Any] = [:]
        let rawProjTitle = jsonString(project["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
        if !rawProjTitle.isEmpty { explicitSidecar["title"] = rawProjTitle }
        let rawProjSubtitle = jsonString(project["subtitle"]).trimmingCharacters(in: .whitespacesAndNewlines)
        if !rawProjSubtitle.isEmpty { explicitSidecar["subtitle"] = rawProjSubtitle }
        if let camCfg {
          var camStrings: [String: String] = [:]
          for (k, v) in camCfg {
            if let sVal = v as? String {
              let t = sVal.trimmingCharacters(in: .whitespacesAndNewlines)
              if !t.isEmpty { camStrings[k] = t }
            } else if let nVal = sidecarFiniteNumber(v) {
              camStrings[k] = String(nVal)
            }
          }
          if !camStrings.isEmpty { explicitSidecar["camera"] = camStrings }
        }
        if let viewerCfg, !viewerCfg.isEmpty { explicitSidecar["viewer"] = viewerCfg }
        lock.withLock {
          activeExplicitSidecar = explicitSidecar.isEmpty ? nil : explicitSidecar
          activeSceneThreeLiveApplied = false
          if let vSolar = viewerCfg?["solar"] as? [String: Any],
             sidecarFiniteNumber(vSolar["latitude"]) != nil {
            lastViewerSolar = vSolar
          } else {
            lastViewerSolar = nil
          }
        }
        s.setState(key: "viewMood", value: viewerMood)
        s.setState(key: "timeOfDayExpr", value: "")
        applyViewerExposure(s, viewer: viewerCfg)
      }
      if !preserveView || viewerCfg != nil {
        applyViewerAmbientOcclusion(s, viewer: viewerCfg)
      }

      let effectiveTitle = title.isEmpty ? "Three-Live Studio" : title
      s.setState(key: "title", value: effectiveTitle)
      s.setState(key: "subtitle", value: jsonString(project["subtitle"]))
      s.setState(key: "reopenBridgeTitle", value: effectiveTitle)
      s.setState(key: "activeDemoId", value: "")
      s.setState(key: "entryFile", value: jsonString(project["entryFile"]))
      s.setState(key: "modelFile", value: jsonString(project["modelFile"]))
      s.setState(key: "modelBytesLabel", value: formatBytes(jsonInt64(project["modelBytes"], 0)))
      s.setState(key: "compileMsLabel", value: "")
      lock.withLock { scriptCompileStartedAt = 0 }
      let mc = jsonInt(project["meshCount"], 0)
      if mc > 0 { s.setState(key: "meshCount", value: String(mc)) }
      let tc = jsonInt(project["triCount"], 0)
      if tc > 0 { s.setState(key: "triCount", value: String(tc)) }
      s.setState(key: "files", value: lists.filesJson)
      s.setState(key: "refFiles", value: lists.refFilesJson)
      s.setState(key: "sourceFiles", value: lists.sourceFilesJson)
      s.setState(key: "exportsList", value: lists.exportsJson)
      s.setState(key: "extraExportsList", value: lists.extraExportsJson)
      s.setState(key: "primaryGlbExportUrl", value: lists.primaryGlbUrl)
      s.setState(key: "primaryGlbSizeLabel", value: lists.primaryGlbSize)
      s.setState(key: "canShareLink", value: lists.canShareBridge ? "true" : "false")
      s.setState(key: "versions", value: lists.versionsJson)
      s.setState(key: "historyItems", value: lists.historyItemsJson)
      s.setState(key: "activeVersionId", value: jsonString(project["activeVersionId"]))
      s.setState(key: "activeVersionLabel", value: lists.activeVersionLabel)
      s.setState(key: "historyOpen", value: "false")
      s.setState(key: "canUndo", value: (lists.canUndoByVersion || undoDepth > 0) ? "true" : "false")

      if let checks = project["checks"] as? [String: Any] {
        s.setState(key: "hasChecks", value: "true")
        s.setState(key: "checksOk", value: jsonBool(checks["ok"]) ? "true" : "false")
        s.setState(key: "checksSummary", value: jsonString(checks["summary"]))
        s.setState(
          key: "checksItems", value: stringifyJson((checks["items"] as? [Any]) ?? []))
      } else if !preserveView {
        s.setState(key: "hasChecks", value: "false")
        s.setState(key: "checksSummary", value: "")
        s.setState(key: "checksItems", value: "[]")
      }

      if jsonBool(project["hasSolar"]), let solar = project["solar"] as? [String: Any] {
        applySolarMeta(s, solar: solar, preserveUserTime: preserveView)
      } else if !preserveView && resolvedGlb.isEmpty {
        s.setState(key: "hasSolar", value: "false")
      }

      let projNames = (project["bookmarkNames"] as? [Any])?.compactMap { ($0 as? String).flatMap { $0.isEmpty ? nil : $0 } }
      let projSaved = (project["savedBookmarks"] as? [Any])?.compactMap { $0 as? [String: Any] }
      if !(projNames ?? []).isEmpty || !(projSaved ?? []).isEmpty {
        syncBookmarkState(
          s,
          sceneList: projNames ?? [],
          savedList: projSaved ?? self.lock.withLock { self.savedBookmarks })
      } else if !preserveView {
        syncBookmarkState(s, sceneList: [], savedList: [])
      }

      if let layersRaw = project["layerNames"] as? [Any], !layersRaw.isEmpty {
        let list = layersRaw.compactMap { ($0 as? String).flatMap { $0.isEmpty ? nil : $0 } }
        let hidden = preserveView ? parseStringArray(readStr(s, "hiddenLayerList", "[]")) : []
        let solo = preserveView ? readStr(s, "soloLayer", "") : ""
        let filter = preserveView ? readStr(s, "layerFilter", "") : ""
        s.setState(key: "explicitLayersFromBridge", value: "true")
        applyLayerState(s, layers: list, hidden: hidden, solo: solo, filter: filter)
      } else if !preserveView {
        s.setState(key: "explicitLayersFromBridge", value: "false")
        applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
      }

      if !preserveView {
        let cam = project["camera"] as? [String: Any]
        let orbit = jsonString(cam?["orbit"])
        let target = jsonString(cam?["target"])
        let fov = jsonString(cam?["fieldOfView"])
        let (minFov, maxFov) = resolveDefaultFovBounds(cam: cam, viewer: viewerCfg)
        s.setState(key: "defaultCameraOrbit", value: orbit)
        s.setState(key: "defaultCameraTarget", value: target)
        lock.withLock {
          sceneDefaultTarget = target
          lastCameraTarget = target
          lastWalkPitchDeg = .nan
        }
        s.setState(key: "defaultMinFieldOfView", value: minFov)
        s.setState(key: "defaultMaxFieldOfView", value: maxFov)
        s.setState(key: "defaultFieldOfView", value: fov)
        s.setState(key: "minFieldOfView", value: minFov)
        s.setState(key: "maxFieldOfView", value: maxFov)
        s.setState(key: "fieldOfView", value: fov)
        s.setState(key: "minCameraOrbit", value: jsonString(cam?["minOrbit"]))
        s.setState(key: "maxCameraOrbit", value: jsonString(cam?["maxOrbit"]))
        if !orbit.isEmpty { s.setState(key: "pinnedCameraOrbit", value: orbit) }
        if !target.isEmpty { s.setState(key: "pinnedCameraTarget", value: target) }
      }

      if !resolvedGlb.isEmpty {
        let currentPending = ((project["pendingPatches"] as? [Any]) ?? []).compactMap { entry -> String? in
          guard let obj = entry as? [String: Any] else { return nil }
          return stringifyJson(obj)
        }
        if prevUrl != resolvedGlb {
          lock.withLock {
            localPatchUndoDepth = 0
            queuedReplayPatchJsons = currentPending
            activeBridgePendingPatchJsons = currentPending
          }
          s.setState(key: "isLoadingModel", value: "true")
          let prefix = preserveView ? "Updating " : "Loading "
          s.setState(
            key: "loadingLabel",
            value: "\(prefix)\(title.isEmpty ? "model" : title)...")
        } else {
          lock.withLock { activeBridgePendingPatchJsons = currentPending }
        }
        s.setState(key: "inlineCode", value: "")
        s.setState(key: "modelUrl", value: resolvedGlb)
        s.setState(key: "hasModel", value: "true")
      } else if readStr(s, "inlineCode", "").isEmpty {
        s.setState(key: "isLoadingModel", value: "false")
        s.setState(key: "hasModel", value: "false")
      }
      updateBackendStatus(s)
    }
  }

  private func applyPatchProjectMetadata(_ box: StoreBox, projectJson: String, base: String) {
    postState(box) { [self] s in
      guard let project = parseJsonObject(projectJson) else { return }
      let lists = buildProjectLists(project, base: base)
      let currentPending = ((project["pendingPatches"] as? [Any]) ?? []).compactMap { entry -> String? in
        guard let obj = entry as? [String: Any] else { return nil }
        return stringifyJson(obj)
      }
      let undoDepth = lock.withLock { () -> Int in
        activeBridgePendingPatchJsons = currentPending
        return localPatchUndoDepth
      }
      let nextTitle = jsonString(project["title"])
      if !nextTitle.isEmpty { s.setState(key: "reopenBridgeTitle", value: nextTitle) }
      s.setState(key: "entryFile", value: jsonString(project["entryFile"]))
      s.setState(key: "modelFile", value: jsonString(project["modelFile"]))
      s.setState(key: "modelBytesLabel", value: formatBytes(jsonInt64(project["modelBytes"], 0)))
      s.setState(key: "compileMsLabel", value: "")
      lock.withLock { scriptCompileStartedAt = 0 }
      let mc = jsonInt(project["meshCount"], 0)
      if mc > 0 { s.setState(key: "meshCount", value: String(mc)) }
      let tc = jsonInt(project["triCount"], 0)
      if tc > 0 { s.setState(key: "triCount", value: String(tc)) }
      s.setState(key: "files", value: lists.filesJson)
      s.setState(key: "refFiles", value: lists.refFilesJson)
      s.setState(key: "sourceFiles", value: lists.sourceFilesJson)
      s.setState(key: "exportsList", value: lists.exportsJson)
      s.setState(key: "extraExportsList", value: lists.extraExportsJson)
      s.setState(key: "primaryGlbExportUrl", value: lists.primaryGlbUrl)
      s.setState(key: "primaryGlbSizeLabel", value: lists.primaryGlbSize)
      s.setState(key: "canShareLink", value: lists.canShareBridge ? "true" : "false")
      s.setState(key: "versions", value: lists.versionsJson)
      s.setState(key: "historyItems", value: lists.historyItemsJson)
      s.setState(key: "activeVersionId", value: jsonString(project["activeVersionId"]))
      s.setState(key: "activeVersionLabel", value: lists.activeVersionLabel)
      s.setState(key: "historyOpen", value: "false")
      s.setState(key: "canUndo", value: (lists.canUndoByVersion || undoDepth > 0) ? "true" : "false")
    }
  }

  // MARK: - File picking

  private func queryPickedFileSizeBytes(_ uriStr: String) -> Int64 {
    guard let url = URL(string: uriStr), url.isFileURL else { return 0 }
    let accessed = url.startAccessingSecurityScopedResource()
    defer { if accessed { url.stopAccessingSecurityScopedResource() } }
    let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
    return (attrs?[.size] as? NSNumber)?.int64Value ?? 0
  }

  private func readPickedFileBytes(_ uriStr: String, maxBytes: Int = Int.max) throws -> Data {
    guard let url = URL(string: uriStr), url.isFileURL else {
      throw StudioError("Unsupported file URI")
    }
    let accessed = url.startAccessingSecurityScopedResource()
    defer { if accessed { url.stopAccessingSecurityScopedResource() } }
    if maxBytes < Int.max,
      let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
      let sz = (attrs[.size] as? NSNumber)?.int64Value,
      sz > Int64(maxBytes)
    {
      throw StudioError("File exceeds the maximum allowed size (\(formatBytes(Int64(maxBytes)))).")
    }
    let data = try Data(contentsOf: url)
    if data.count > maxBytes {
      throw StudioError("File exceeds the maximum allowed size (\(formatBytes(Int64(maxBytes)))).")
    }
    return data
  }

  private func handlePickedFiles(_ box: StoreBox, files: [AetherUXSdk.PickedFile]) async {
    _ = await handlePickedItems(box, items: files.map { ($0.name, $0.uri) })
  }

  private func handlePickedItems(
    _ box: StoreBox,
    items: [(name: String, uri: String)],
    entryName: String = "",
    forceBridge: Bool = false,
    forceLocal: Bool = false,
    forceKind: String? = nil,
    skipRebuild: Bool = false,
    skipApplyProject: Bool = false
  ) async -> Bool {
    guard !items.isEmpty else { return false }
    let connected = forceLocal ? false : (forceBridge ? readBool(box.store, "bridgeConnected", false) : isBridgeProjectActive(box.store))
    let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
    let isJs: (String) -> Bool = { n in let l = n.lowercased(); return l.hasSuffix(".js") || l.hasSuffix(".mjs") }
    let isModel: (String) -> Bool = { n in let l = n.lowercased(); return l.hasSuffix(".glb") || l.hasSuffix(".gltf") }
    let isMedia: (String) -> Bool = { n in
      let l = n.lowercased()
      return l.hasSuffix(".png") || l.hasSuffix(".jpg") || l.hasSuffix(".jpeg") || l.hasSuffix(".webp") || l.hasSuffix(".gif") || l.hasSuffix(".pdf")
    }
    if connected {
      let models = items.filter { isModel($0.name) }
      let scripts = items.filter { isJs($0.name) }
      let hasModelInBatch = !models.isEmpty
      let primaryJsName =
        (!entryName.isEmpty ? scripts.first(where: { $0.name == entryName })?.name : nil)
        ?? pickPrimaryJsName(box.store, names: scripts.map { $0.name })
      let primaryModelName = models.last?.name
      let primaryName = primaryModelName ?? primaryJsName
      var ordered: [(name: String, uri: String)] = []
      var primaryItem: (name: String, uri: String)?
      for it in items {
        if primaryItem == nil, let pn = primaryName, it.name == pn {
          primaryItem = it
        } else {
          ordered.append(it)
        }
      }
      if let primaryItem { ordered.append(primaryItem) }
      var lastProjectJson: String?
      for (idx, f) in ordered.enumerated() {
        let name = f.name.isEmpty ? "upload.bin" : f.name
        let kind = forceKind ?? (isModel(name) ? "model" : (isJs(name) ? "source" : (hasModelInBatch ? "asset" : "reference")))
        let isPrimary = (primaryItem != nil && idx == ordered.count - 1)
        let isLast = (idx == ordered.count - 1)
        showToast(box, "Uploading \(name)...")
        let bytes: Data
        do {
          bytes = try readPickedFileBytes(f.uri)
        } catch {
          let msg = "Read failed: \(error.localizedDescription)"
          showToast(box, msg)
          postState(box) { [self] s in if readBool(s, "createModalOpen", false) { s.setState(key: "createError", value: msg) } }
          return false
        }
        let shouldRebuild = !skipRebuild && isLast && isJs(name) && isPrimary
        var headers = [
          "Content-Type": "application/octet-stream",
          "X-File-Name": name,
          "X-File-Kind": kind,
          "X-File-Activate": (isPrimary || (primaryItem == nil && (isModel(name) || isJs(name)))) ? "1" : "0",
        ]
        if isLast && ordered.count > 1 {
          let joined = ordered.map { $0.name }.joined(separator: ", ")
          headers["X-File-Summary"] = String("Uploaded \(joined)".prefix(72))
        }
        let endpoint = "/project/files" + (shouldRebuild ? "?rebuild=1" : "")
        do {
          let (code, text) = try await httpRequest(method: "POST", urlStr: apiUrl(base, endpoint), headers: headers, body: bytes)
          guard (200..<300).contains(code) else {
            let errMsg = jsonString(parseJsonObject(text)?["error"])
            let msg = errMsg.isEmpty ? "HTTP \(code)" : errMsg
            showToast(box, "Upload failed: \(msg)")
            postState(box) { [self] s in if readBool(s, "createModalOpen", false) { s.setState(key: "createError", value: msg) } }
            return false
          }
          if let parsed = parseJsonObject(text), let proj = parsed["project"] as? [String: Any] {
            lastProjectJson = stringifyJson(proj)
          }
        } catch {
          let msg = error.localizedDescription
          showToast(box, "Upload failed: \(msg)")
          postState(box) { [self] s in if readBool(s, "createModalOpen", false) { s.setState(key: "createError", value: msg) } }
          return false
        }
      }
      if let lastProjectJson, !skipApplyProject {
        applyProject(box, projectJson: lastProjectJson, base: base, preserveView: false)
        showToast(box, "Uploaded \(items.map { $0.name }.joined(separator: ", "))")
      }
      return true
    }

    let models = items.filter { isModel($0.name) }
    let scripts = items.filter { isJs($0.name) }
    if let primaryModel = models.last {
      if primaryModel.name.lowercased().hasSuffix(".gltf") {
        let msg = "Offline .gltf files aren't supported on iOS yet — export as .glb or connect a local Bridge."
        showToast(box, msg)
        postState(box) { [self] s in if readBool(s, "createModalOpen", false) { s.setState(key: "createError", value: msg) } }
        return false
      }
      let caches =
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        ?? FileManager.default.temporaryDirectory
      let stamp = Int64(Date().timeIntervalSince1970 * 1000.0)
      let dir = caches.appendingPathComponent("studio_models/\(stamp)", isDirectory: true)
      do {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var primaryUrl: URL?
        var primaryName = "model.glb"
        var totalBytes: Int64 = 0
        for f in items {
          let rawBase = (f.name as NSString).lastPathComponent
          let ns = rawBase as NSString
          let rawSafe = unsafeFilenameRegex.stringByReplacingMatches(
            in: rawBase, options: [], range: NSRange(location: 0, length: ns.length), withTemplate: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines)
          let safeName = (rawSafe.isEmpty || rawSafe == "." || rawSafe == "..") ? "asset.bin" : rawSafe
          let bytes = try readPickedFileBytes(f.uri)
          let outUrl = dir.appendingPathComponent(safeName)
          try bytes.write(to: outUrl, options: .atomic)
          totalBytes += Int64(bytes.count)
          if f.name == primaryModel.name && f.uri == primaryModel.uri {
            primaryUrl = outUrl
            primaryName = rawBase.isEmpty ? "model.glb" : rawBase
          }
        }
        guard let outUrl = primaryUrl else { return false }
        lock.withLock { localOverrideSession = true }
        openLocalModelFile(box, uriStr: outUrl.absoluteString, name: primaryName, sizeLabel: formatBytes(totalBytes), silentLoading: false)
        showToast(box, items.count > 1 ? "Opened \(primaryName) with \(items.count - 1) linked asset(s)" : "Opened \(primaryName) locally")
        return true
      } catch {
        let msg = "Could not save model: \(error.localizedDescription)"
        showToast(box, msg)
        postState(box) { [self] s in if readBool(s, "createModalOpen", false) { s.setState(key: "createError", value: msg) } }
        return false
      }
    }

    if !scripts.isEmpty {
      lock.withLock { localOverrideSession = true }
      let chosenName = (!entryName.isEmpty ? scripts.first(where: { $0.name == entryName })?.name : nil)
        ?? pickPrimaryJsName(box.store, names: scripts.map { $0.name })
      let chosen = scripts.first(where: { $0.name == chosenName }) ?? scripts[0]
      let name = chosen.name.isEmpty ? "scene.js" : chosen.name
      do {
        let bytes = try readPickedFileBytes(chosen.uri)
        let text = String(decoding: bytes, as: UTF8.self)
        openLocalScriptFile(box, name: name, text: text, summary: "Initial script", silentLoading: false)
        showToast(box, scripts.count > 1 ? "Loaded \(name) (multi-file .js imports require a local bridge)" : "Loaded \(name) locally")
        return true
      } catch {
        showToast(box, "Could not read \(name): \(error.localizedDescription)")
        return false
      }
    }

    let media = items.filter { isMedia($0.name) }
    if !media.isEmpty {
      queueCreateMediaItems(box, items: media)
      postState(box) { [self] s in
        s.setState(key: "createModalIntent", value: readBool(s, "hasModel", false) ? "replace" : "create")
        s.setState(key: "createTab", value: "media")
        s.setState(key: "createError", value: "")
        s.setState(key: "createModalOpen", value: "true")
      }
      return true
    }

    showToast(box, "Unsupported file: \(items[0].name)")
    return false
  }

  private func stripExtension(_ name: String, suffixes: [String]) -> String {
    let lower = name.lowercased()
    for s in suffixes where lower.hasSuffix(s) {
      return String(name.dropLast(s.count))
    }
    return name
  }

  // MARK: - Local version history

  private func syncLocalVersionsUi(_ box: StoreBox, activeId: String) {
    let (arr, undoDepth) = lock.withLock { () -> ([[String: Any]], Int) in
      var out: [[String: Any]] = []
      for v in localVersions {
        let parentVal: Any
        if let pid = v.parentId {
          parentVal = pid
        } else {
          parentVal = NSNull()
        }
        out.append([
          "id": v.id,
          "label": v.label,
          "parentId": parentVal,
          "summary": v.summary,
          "glbUrl": "",
          "active": v.id == activeId,
        ])
      }
      return (out, localPatchUndoDepth)
    }
    let versionsJson = stringifyJson(arr)
    let historyState = buildHistoryState(arr, activeVersionId: activeId)
    let canUndo = !resolveUndoTargetId(arr).isEmpty || undoDepth > 0
    postState(box) { s in
      s.setState(key: "versions", value: versionsJson)
      s.setState(key: "historyItems", value: historyState.historyItemsJson)
      s.setState(key: "activeVersionId", value: activeId)
      s.setState(key: "activeVersionLabel", value: historyState.activeVersionLabel)
      s.setState(key: "historyOpen", value: "false")
      s.setState(key: "canUndo", value: canUndo ? "true" : "false")
    }
  }

  private func resetLocalVersions(_ box: StoreBox, kind: String, code: String?, summary: String) {
    let id = lock.withLock { () -> String in
      localNextVersion = 1
      localPatchUndoDepth = 0
      localVersions.removeAll()
      activeLocalBaseCode = code
      activeLocalPatchJsons = []
      let nextId = "v\(localNextVersion)"
      localNextVersion += 1
      localVersions.append(
        LocalVersion(
          id: nextId,
          label: nextId,
          parentId: nil,
          summary: summary,
          kind: kind,
          code: code,
          baseCode: code,
          patchJsons: []))
      return nextId
    }
    syncLocalVersionsUi(box, activeId: id)
  }

  private func pushLocalVersion(
    _ box: StoreBox, kind: String, code: String?, summary: String, patchJson: String? = nil
  ) {
    let curId = readStr(box.store, "activeVersionId", "")
    let id = lock.withLock { () -> String in
      if localVersions.isEmpty {
        localNextVersion = 1
        let rootId = "v\(localNextVersion)"
        localNextVersion += 1
        let rootBase = kind == "code" ? code : nil
        localVersions.append(
          LocalVersion(
            id: rootId,
            label: rootId,
            parentId: nil,
            summary: kind == "code" ? String(summary.prefix(72)) : "Initial model",
            kind: kind,
            code: rootBase,
            baseCode: rootBase,
            patchJsons: []))
        if kind == "patch", let patchJson {
          let nextId = "v\(localNextVersion)"
          localNextVersion += 1
          localVersions.append(
            LocalVersion(
              id: nextId,
              label: nextId,
              parentId: rootId,
              summary: String(summary.prefix(72)),
              kind: "patch",
              code: nil,
              baseCode: rootBase,
              patchJsons: [patchJson]))
          activeLocalBaseCode = rootBase
          activeLocalPatchJsons = [patchJson]
          return nextId
        }
        activeLocalBaseCode = rootBase
        activeLocalPatchJsons = []
        return rootId
      }
      let parent = localVersions.first(where: { $0.id == curId }) ?? localVersions.last
      let nextId = "v\(localNextVersion)"
      localNextVersion += 1
      let baseCode: String?
      var patches: [String]
      if kind == "code" {
        baseCode = code
        patches = []
      } else {
        baseCode = parent?.baseCode
        patches = parent?.patchJsons ?? []
        if let patchJson { patches.append(patchJson) }
      }
      localVersions.append(
        LocalVersion(
          id: nextId,
          label: nextId,
          parentId: parent?.id,
          summary: String(summary.prefix(72)),
          kind: kind,
          code: kind == "code" ? baseCode : nil,
          baseCode: baseCode,
          patchJsons: patches))
      activeLocalBaseCode = baseCode
      activeLocalPatchJsons = patches
      return nextId
    }
    syncLocalVersionsUi(box, activeId: id)
  }

  // MARK: - Scene edits & Direct LLM

  private func setEditStep(_ box: StoreBox, _ message: String, status: String) {
    postState(box) { [self] s in
      var steps = parseJsonArray(readStr(s, "editSteps", "[]")).compactMap { $0 as? [String: Any] }
      for i in steps.indices {
        if (steps[i]["status"] as? String) == "running" { steps[i]["status"] = "done" }
      }
      let stamp = Int64(Date().timeIntervalSince1970 * 1000.0)
      steps.append(["id": "\(steps.count + 1)-\(stamp)", "message": message, "status": status])
      s.setState(key: "editSteps", value: stringifyJson(steps))
    }
  }

  private func dispatchSceneEdit(_ box: StoreBox, payloadJson: String) async throws -> [String:
    String]
  {
    let rev = readInt(box.store, "editRevision", 0) + 1
    return try await withCheckedThrowingContinuation {
      (cont: CheckedContinuation<[String: String], Error>) in
      let waiter = PendingEdit(revision: rev, continuation: cont)
      waiter.timeoutTask = Task { [weak self, weak waiter] in
        try? await Task.sleep(nanoseconds: 30_000_000_000)
        guard let self, let waiter else { return }
        let expired = self.lock.withLock { () -> Bool in
          guard self.pendingEdit === waiter else { return false }
          self.pendingEdit = nil
          return true
        }
        if expired {
          waiter.continuation.resume(
            throwing: StudioError("Timed out waiting for viewer edit receipt"))
        }
      }
      let displaced = lock.withLock { () -> PendingEdit? in
        let prev = pendingEdit
        pendingEdit = waiter
        return prev
      }
      if let displaced {
        displaced.timeoutTask?.cancel()
        displaced.continuation.resume(throwing: StudioError("Superseded by newer edit"))
      }
      postState(box) { s in
        s.setState(key: "editPayload", value: payloadJson)
        s.setState(key: "editRevision", value: String(rev))
      }
    }
  }

  private func regexMatches(_ regex: NSRegularExpression, in text: String) -> Bool {
    let ns = text as NSString
    return regex.firstMatch(in: text, options: [], range: NSRange(location: 0, length: ns.length))
      != nil
  }

  private func firstCapture(_ regex: NSRegularExpression, in text: String) -> String? {
    let ns = text as NSString
    guard
      let match = regex.firstMatch(
        in: text, options: [], range: NSRange(location: 0, length: ns.length)),
      match.numberOfRanges > 1
    else { return nil }
    let r = match.range(at: 1)
    guard r.location != NSNotFound else { return nil }
    return ns.substring(with: r)
  }

  private func classifyEditTier(prompt: String, selectionCount: Int, mode: String, hasSource: Bool)
    -> String
  {
    let norm = mode.lowercased()
    if norm == "fast" || norm == "patch" { return "tier1" }
    if norm == "full" { return "tier2" }
    if !hasSource { return "tier1" }
    let hasSel = selectionCount > 0
    if regexMatches(tier2Cues, in: prompt) { return "tier2" }
    if hasSel && regexMatches(tier1RemoveCues, in: prompt) { return "tier1" }
    if hasSel && regexMatches(tier1ReplaceCues, in: prompt) { return "tier1" }
    if regexMatches(tier1AddCues, in: prompt) && prompt.count <= 200 { return "tier1" }
    return "tier2"
  }

  private func callDirectLlm(_ box: StoreBox, systemPrompt: String, userPrompt: String)
    async throws -> String
  {
    let store = box.store
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let def = providerDefault(for: provider)
    let rawEndpoint = readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let endpoint = rawEndpoint.isEmpty ? def.endpoint : rawEndpoint
    let rawModel = readStr(store, "directModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let model = rawModel.isEmpty ? def.model : rawModel
    let key = readStr(store, "directApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard isAllowedDirectEndpoint(endpoint) else {
      throw StudioError("Endpoint must be https:// or http://localhost")
    }
    if provider == "anthropic" {
      var headers = [
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
      ]
      if !key.isEmpty { headers["x-api-key"] = key }
      let body: [String: Any] = [
        "model": model.isEmpty ? "claude-sonnet-4-20250514" : model,
        "max_tokens": 8192,
        "system": systemPrompt,
        "messages": [["role": "user", "content": userPrompt]],
      ]
      let bodyData = try JSONSerialization.data(withJSONObject: body)
      let (code, text) = try await httpRequest(
        method: "POST", urlStr: endpoint, headers: headers, body: bodyData)
      guard (200..<300).contains(code) else {
        throw StudioError("Anthropic HTTP \(code): \(String(text.prefix(240)))")
      }
      let parsed = parseJsonObject(text) ?? [:]
      let blocks = (parsed["content"] as? [Any]) ?? []
      return blocks.compactMap { b -> String? in
        guard let obj = b as? [String: Any], (obj["type"] as? String) == "text" else { return nil }
        return obj["text"] as? String
      }.joined()
    }

    var headers = ["Content-Type": "application/json"]
    if !key.isEmpty { headers["Authorization"] = "Bearer \(key)" }
    var body: [String: Any] = [
      "temperature": 0.2,
      "stream": false,
      "messages": [
        ["role": "system", "content": systemPrompt],
        ["role": "user", "content": userPrompt],
      ],
    ]
    if !model.isEmpty { body["model"] = model }
    let bodyData = try JSONSerialization.data(withJSONObject: body)
    let (code, text) = try await httpRequest(
      method: "POST", urlStr: endpoint, headers: headers, body: bodyData)
    guard (200..<300).contains(code) else {
      throw StudioError("LLM HTTP \(code): \(String(text.prefix(240)))")
    }
    let parsed = parseJsonObject(text) ?? [:]
    let choices = (parsed["choices"] as? [Any]) ?? []
    let first = choices.first as? [String: Any]
    let message = first?["message"] as? [String: Any]
    return jsonString(message?["content"])
  }

  private func parsePatchJson(_ raw: String) throws -> [String: Any] {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if let fenced = firstCapture(jsonFenceRegex, in: s) {
      s = fenced.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if let first = s.firstIndex(of: "{"), let last = s.lastIndex(of: "}"), first < last {
      s = String(s[first...last])
    }
    guard var obj = parseJsonObject(s) else {
      throw StudioError("Model did not return a JSON patch object")
    }
    let op = jsonString(obj["op"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard op == "remove" || op == "append" || op == "replace" else {
      throw StudioError("Unsupported patch op: \(op)")
    }
    obj["op"] = op
    return obj
  }

  private func extractJsBlock(_ raw: String) -> String {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if let fenced = firstCapture(jsFenceRegex, in: s) {
      return fenced.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if let re = try? NSRegularExpression(pattern: "^```(?:js|javascript|mjs)?\\s*\\r?\\n([\\s\\S]*)$", options: [.caseInsensitive]),
      let m = re.firstMatch(in: s, range: NSRange(s.startIndex..<s.endIndex, in: s)),
      m.numberOfRanges > 1,
      let r = Range(m.range(at: 1), in: s)
    {
      return String(s[r]).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    return s
  }

  private func resolveAnthropicMaxTokens(_ model: String) -> Int {
    let m = model.lowercased()
    let range = NSRange(m.startIndex..<m.endIndex, in: m)
    if let re3 = try? NSRegularExpression(pattern: "^claude-3-(?:opus|sonnet|haiku)(?:[-@]|$)"),
      re3.firstMatch(in: m, range: range) != nil
    {
      return 4096
    }
    if let re35 = try? NSRegularExpression(pattern: "^claude-3[.-]5"),
      re35.firstMatch(in: m, range: range) != nil
    {
      return 8192
    }
    return 12000
  }

  private func cancelActiveDirectMediaBuild(_ box: StoreBox, resetEditing: Bool = true) {
    let hadJob = lock.withLock { () -> Bool in
      directMediaJobGen += 1
      let had = pendingDirectMediaJob != nil
      pendingDirectMediaJob = nil
      return had
    }
    let hadCompile = clearPendingCompile(onlyKind: "direct-media", reason: "Cancelled") != nil
    if resetEditing && (hadJob || hadCompile || readBool(box.store, "isEditing", false)) {
      postState(box) { [self] s in
        let nonePending = lock.withLock { pendingDirectImageData == nil && pendingDirectMediaJob == nil }
        if nonePending { s.setState(key: "directPendingImage", value: "") }
        s.setState(key: "isEditing", value: "false")
        s.setState(key: "isLoadingModel", value: "false")
      }
    }
  }

  private func appendEditLog(_ box: StoreBox, _ msg: String) {
    let trimmed = msg.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    postState(box) { [self] s in
      var arr = parseJsonArray(readStr(s, "editLogs", "[]")).compactMap { $0 as? String }
      arr.append(trimmed)
      if arr.count > 16 { arr.removeFirst(arr.count - 16) }
      s.setState(key: "editLogs", value: stringifyJson(arr))
    }
  }

  private func stripYamlFrontmatter(_ raw: String) -> String {
    guard let re = try? NSRegularExpression(pattern: "^---\\r?\\n[\\s\\S]*?\\r?\\n---\\r?\\n*") else {
      return raw.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    let range = NSRange(raw.startIndex..<raw.endIndex, in: raw)
    return re.stringByReplacingMatches(in: raw, range: range, withTemplate: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private func loadArchSkillGuidance() -> String {
    if let cached = lock.withLock({ cachedArchSkillText }) { return cached }
    guard
      let url = Bundle.main.url(forResource: "three-live-architecture", withExtension: "md", subdirectory: "skills"),
      let data = try? Data(contentsOf: url),
      let text = String(data: data, encoding: .utf8)
    else {
      return ""
    }
    let stripped = stripYamlFrontmatter(text)
    let capped = stripped.count > 16000 ? String(stripped.prefix(16000)) : stripped
    if !capped.isEmpty { lock.withLock { cachedArchSkillText = capped } }
    return capped
  }

  private func guessMediaMime(_ name: String) -> String {
    let low = name.lowercased()
    if low.hasSuffix(".pdf") { return "application/pdf" }
    if low.hasSuffix(".jpg") || low.hasSuffix(".jpeg") { return "image/jpeg" }
    if low.hasSuffix(".webp") { return "image/webp" }
    if low.hasSuffix(".gif") { return "image/gif" }
    return "image/png"
  }

  private func rasterizePdfToParts(_ data: Data, label: String, maxPages: Int) throws -> [DirectMediaPart] {
    guard maxPages > 0 else { return [] }
    #if canImport(PDFKit) && canImport(CoreGraphics)
      guard let doc = PDFDocument(data: data) else {
        throw StudioError("Could not read PDF \(label)")
      }
      let count = min(doc.pageCount, maxPages)
      var out: [DirectMediaPart] = []
      out.reserveCapacity(count)
      let colorSpace = CGColorSpaceCreateDeviceRGB()
      let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
      for i in 0..<count {
        guard let page = doc.page(at: i) else { continue }
        let box = page.bounds(for: .mediaBox)
        let rotated = abs(page.rotation) % 180 != 0
        let bw = max(1.0, Double(rotated ? box.height : box.width))
        let bh = max(1.0, Double(rotated ? box.width : box.height))
        let scale = min(2.0, Double(directMediaMaxImageEdge) / max(bw, bh))
        let w = max(1, Int((bw * scale).rounded()))
        let h = max(1, Int((bh * scale).rounded()))
        guard
          let ctx = CGContext(
            data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
            space: colorSpace, bitmapInfo: bitmapInfo
          )
        else { continue }
        ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        ctx.scaleBy(x: CGFloat(w) / CGFloat(bw), y: CGFloat(h) / CGFloat(bh))
        ctx.concatenate(page.transform(for: .mediaBox))
        page.draw(with: .mediaBox, to: ctx)
        guard let cg = ctx.makeImage() else { continue }
        #if canImport(UIKit)
          let png = UIImage(cgImage: cg).pngData()
        #elseif canImport(AppKit)
          let png = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:])
        #else
          let png: Data? = nil
        #endif
        if let png, !png.isEmpty {
          out.append(DirectMediaPart(mimeType: "image/png", base64: png.base64EncodedString(), label: "\(label)#p\(i + 1)"))
        }
      }
      return out
    #else
      throw StudioError("PDF rasterization is unavailable on this platform; switch to Gemini/Anthropic or use PNG/JPG.")
    #endif
  }

  private func prepareDirectMediaParts(_ box: StoreBox, _ items: [DirectMediaItem], provider: String) throws -> [DirectMediaPart] {
    let nativePdf = provider == "gemini" || provider == "anthropic"
    var out: [DirectMediaPart] = []
    var rasterBudget = maxDirectRasterParts
    for it in items {
      guard !it.data.isEmpty else { throw StudioError("File \(it.name) is empty.") }
      if it.isPdf {
        if nativePdf {
          out.append(DirectMediaPart(mimeType: "application/pdf", base64: it.data.base64EncodedString(), label: it.name))
        } else {
          let take = min(maxDirectPdfPages, rasterBudget)
          if take <= 0 {
            appendEditLog(box, "Skipped remaining PDF \(it.name) (16-page raster cap reached)")
            continue
          }
          let pages = try rasterizePdfToParts(it.data, label: it.name, maxPages: take)
          rasterBudget -= pages.count
          out.append(contentsOf: pages)
        }
      } else {
        let mime = guessMediaMime(it.name)
        #if canImport(UIKit)
          if let image = UIImage(data: it.data) {
            let pxW = image.size.width * image.scale
            let pxH = image.size.height * image.scale
            if max(pxW, pxH) <= CGFloat(directMediaMaxImageEdge)
              && (mime == "image/png" || mime == "image/jpeg" || mime == "image/webp")
            {
              out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
            } else if let scaled = renderScaledPng(image: image, maxEdge: CGFloat(directMediaMaxImageEdge)) {
              out.append(DirectMediaPart(mimeType: "image/png", base64: scaled.base64EncodedString(), label: it.name))
            } else {
              out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
            }
            continue
          }
        #elseif canImport(AppKit)
          if let image = NSImage(data: it.data),
            let tiff = image.tiffRepresentation,
            let rep = NSBitmapImageRep(data: tiff)
          {
            let pxW = rep.pixelsWide
            let pxH = rep.pixelsHigh
            if max(pxW, pxH) <= directMediaMaxImageEdge
              && (mime == "image/png" || mime == "image/jpeg" || mime == "image/webp")
            {
              out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
            } else if let cg = rep.cgImage {
              let scale = min(1.0, Double(directMediaMaxImageEdge) / Double(max(1, max(pxW, pxH))))
              let nw = max(1, Int((Double(pxW) * scale).rounded()))
              let nh = max(1, Int((Double(pxH) * scale).rounded()))
              if let ctx = CGContext(
                data: nil, width: nw, height: nh, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              ) {
                ctx.interpolationQuality = .high
                ctx.draw(cg, in: CGRect(x: 0, y: 0, width: nw, height: nh))
                if let outCg = ctx.makeImage(),
                  let png = NSBitmapImageRep(cgImage: outCg).representation(using: .png, properties: [:])
                {
                  out.append(DirectMediaPart(mimeType: "image/png", base64: png.base64EncodedString(), label: it.name))
                  continue
                }
              }
              out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
            } else {
              out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
            }
            continue
          }
        #endif
        out.append(DirectMediaPart(mimeType: mime, base64: it.data.base64EncodedString(), label: it.name))
      }
    }
    return out
  }

  private func compileAndAwaitDirectMedia(
    _ box: StoreBox,
    prevSnap: SceneSnapshot,
    scriptName: String,
    code: String,
    summary: String
  ) async -> String? {
    await withCheckedContinuation { cont in
      _ = beginPendingCompile(box, kind: "direct-media", prev: prevSnap, name: scriptName, pushHistory: false, nextCode: code, waiter: cont)
      openLocalScriptFile(box, name: scriptName, text: code, summary: summary, silentLoading: true)
    }
  }

  private func promptToSlug(_ prompt: String) -> String {
    let stop: Set<String> = ["a", "an", "the", "of", "with", "in", "on", "and", "to", "for"]
    let cleaned = prompt.lowercased().replacingOccurrences(of: "[^a-z0-9\\s]+", with: " ", options: .regularExpression)
    let words = cleaned.split(whereSeparator: { $0.isWhitespace }).map(String.init).filter { !stop.contains($0) }.prefix(4)
    var slug = String(words.joined(separator: "_").prefix(28))
    while slug.hasSuffix("_") { slug.removeLast() }
    return slug.isEmpty ? "prompt_scene" : slug
  }

  private func runDirectMediaBuild(_ box: StoreBox, job: DirectMediaJob, prompt: String) async throws {
    let myGen = lock.withLock { () -> Int in
      directMediaJobGen += 1
      return directMediaJobGen
    }
    let items = job.items
    let workflow = job.workflow == "architecture" ? "architecture" : "general"
    let isPromptOnly = job.isPromptOnly
    let trimmedPrompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    let provider = normalizeProvider(readStr(box.store, "directProvider", "gemini"))
    let labelName = providerDefault(for: provider).label

    let mediaParts: [DirectMediaPart]
    if isPromptOnly {
      guard !trimmedPrompt.isEmpty else { throw StudioError("Describe the 3D scene you want to generate first.") }
      mediaParts = []
    } else {
      guard !items.isEmpty else { throw StudioError("No reference files selected") }
      guard items.count <= maxDirectMediaFiles else {
        throw StudioError("Direct API supports up to \(maxDirectMediaFiles) files at once.")
      }
      let totalBytes = items.reduce(0) { $0 + $1.data.count }
      guard totalBytes <= maxDirectMediaTotalBytes else {
        throw StudioError("Direct API attachments exceed the 20 MB limit.")
      }
      setEditStep(box, "Preparing \(items.count) reference file\(items.count == 1 ? "" : "s")...", status: "running")
      let prepared = try prepareDirectMediaParts(box, items, provider: provider)
      guard !prepared.isEmpty else {
        throw StudioError("Could not extract any pages or images from the selected files.")
      }
      guard lock.withLock({ myGen == directMediaJobGen }) else { return }
      mediaParts = prepared
    }

    var systemPrompt = isPromptOnly ? directPromptSystemPrompt : directMediaSystemPrompt
    if workflow == "architecture" {
      let skillText = loadArchSkillGuidance()
      if !skillText.isEmpty {
        systemPrompt +=
          "\n\nFollow this architectural modeling specification. Note: `CDHelpers` is not preloaded in the Direct sandbox, so use native `THREE.Architecture` / `THREE.Interior` / `THREE.Furniture` / `THREE.Landscape` APIs directly and keep dimension-chain checks inline.\n\n\(skillText)"
        appendEditLog(box, "Loaded three-live-architecture guide (\(skillText.count) chars)")
      }
    }

    let initialUserText: String
    if isPromptOnly {
      initialUserText = trimmedPrompt
    } else {
      let fileList = items.enumerated().map { "\($0.offset + 1). \($0.element.name)" }.joined(separator: "\n")
      initialUserText =
        "Reference file(s):\n\(fileList)\n\n"
        + (trimmedPrompt.isEmpty
          ? (workflow == "architecture" ? defaultArchPrompt : "Build a detailed 3D scene matching these reference file(s).")
          : trimmedPrompt)
    }
    let stem: String
    if isPromptOnly {
      stem = promptToSlug(trimmedPrompt)
    } else if job.isSampleAdu {
      stem = "pacific_adu"
    } else if items.count == 1 {
      let s = (items[0].name as NSString).deletingPathExtension
      stem = s.isEmpty ? "scene" : s
    } else {
      stem = "\(items.count)_references"
    }
    let scriptName = "\(stem).js"
    let summary =
      isPromptOnly
      ? (workflow == "architecture" ? "Architecture prompt: " : "Prompt: ") + String(trimmedPrompt.prefix(56))
      : (workflow == "architecture" ? "Architecture draft from " : "From ") + (items.count == 1 ? items[0].name : "\(items.count) files")

    let prevSnap = captureSceneSnapshot(box.store)
    lock.withLock { localOverrideSession = true }
    setEditStep(box, "Generating \(workflow == "architecture" ? "architecture " : "")3D scene via \(labelName)...", status: "running")
    var turns = [DirectMediaTurn(role: "user", text: initialUserText, parts: mediaParts)]
    var reply = try await callDirectMultimodalLlm(box, systemPrompt: systemPrompt, turns: turns)
    guard lock.withLock({ myGen == directMediaJobGen }) else { return }
    var code = extractJsBlock(reply)
    guard !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw StudioError("Model returned an empty script")
    }

    var compileErr: String?
    for attempt in 0...directMediaRepairTurns {
      setEditStep(box, attempt == 0 ? "Compiling draft..." : "Repairing compile error...", status: "running")
      compileErr = await compileAndAwaitDirectMedia(box, prevSnap: prevSnap, scriptName: scriptName, code: code, summary: summary)
      guard lock.withLock({ myGen == directMediaJobGen }) else { return }
      if compileErr == nil { break }
      if compileErr == "Cancelled" { return }
      appendEditLog(box, "Compile error: \(compileErr ?? "")")
      if attempt >= directMediaRepairTurns { break }
      turns.append(DirectMediaTurn(role: "assistant", text: reply))
      turns.append(
        DirectMediaTurn(
          role: "user",
          text: "The script failed to compile with:\n\(compileErr ?? "")\nFix the error and reply with ONLY the complete corrected ```js code block."
        )
      )
      reply = try await callDirectMultimodalLlm(box, systemPrompt: systemPrompt, turns: turns)
      guard lock.withLock({ myGen == directMediaJobGen }) else { return }
      let repaired = extractJsBlock(reply)
      let trimmedRep = repaired.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmedRep.isEmpty || trimmedRep == code.trimmingCharacters(in: .whitespacesAndNewlines) { break }
      code = repaired
    }
    guard lock.withLock({ myGen == directMediaJobGen }) else { return }
    if let compileErr {
      postState(box) { [self] s in restoreSceneSnapshot(s, snap: prevSnap) }
      throw StudioError("Generated script failed to compile: \(compileErr)")
    }

    var bestCode = code
    var visualUsed = 0
    for v in 1...directMediaVisualTurns {
      setEditStep(box, "Visual check \(v)/\(directMediaVisualTurns)...", status: "running")
      let shotJson = try? await captureSilentSnapshot(box, maxDimension: 768)
      let shotB64 = shotJson.map { jsonString(parseJsonObject($0)?["imageBase64"]) } ?? ""
      guard lock.withLock({ myGen == directMediaJobGen }) else { return }
      if shotB64.isEmpty { break }
      let critiqueText =
        isPromptOnly
        ? "Visual refinement pass \(v) of \(directMediaVisualTurns). The attached image is the current rendered 3D viewport for the script below. Compare it carefully against the requested scene description for silhouette, proportions, key details, materials, lighting, and camera framing.\nRequested scene:\n\(trimmedPrompt)\n\n"
          + "If it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n"
          + "Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n\(bestCode)\n```"
        : "Visual refinement pass \(v) of \(directMediaVisualTurns). The last attached image is the current rendered 3D viewport for the script below. Compare it carefully against the original reference file(s) for silhouette, proportions, roof/openings, layout, materials, and camera framing.\n"
          + "If it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n"
          + "Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n\(bestCode)\n```"
      setEditStep(box, "Refining scene (\(v)/\(directMediaVisualTurns))...", status: "running")
      let vParts = mediaParts + [DirectMediaPart(mimeType: "image/png", base64: shotB64, label: "viewport.png")]
      let vReply: String
      do {
        vReply = try await callDirectMultimodalLlm(
          box, systemPrompt: systemPrompt, turns: [DirectMediaTurn(role: "user", text: critiqueText, parts: vParts)]
        )
      } catch {
        if lock.withLock({ myGen == directMediaJobGen }) {
          appendEditLog(box, "Visual pass \(v) skipped: \(error.localizedDescription)")
        }
        break
      }
      guard lock.withLock({ myGen == directMediaJobGen }) else { return }
      let trimmedReply = vReply.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmedReply.uppercased() == "NO_CHANGES" || trimmedReply.uppercased() == "NO_CHANGES." {
        appendEditLog(box, "Visual pass \(v): no changes needed")
        break
      }
      var cand = extractJsBlock(vReply)
      if cand.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || cand.trimmingCharacters(in: .whitespacesAndNewlines) == bestCode.trimmingCharacters(in: .whitespacesAndNewlines)
      {
        break
      }
      var candErr = await compileAndAwaitDirectMedia(box, prevSnap: prevSnap, scriptName: scriptName, code: cand, summary: summary)
      guard lock.withLock({ myGen == directMediaJobGen }), candErr != "Cancelled" else { return }
      if let err = candErr {
        appendEditLog(box, "Visual pass \(v) compile error: \(err)")
        if let repReply = try? await callDirectMultimodalLlm(
          box,
          systemPrompt: systemPrompt,
          turns: [
            DirectMediaTurn(role: "user", text: critiqueText, parts: vParts),
            DirectMediaTurn(role: "assistant", text: vReply),
            DirectMediaTurn(
              role: "user",
              text: "That updated script failed to compile with:\n\(err)\nFix it and reply with ONLY the complete ```js code block."
            ),
          ]
        ) {
          guard lock.withLock({ myGen == directMediaJobGen }) else { return }
          let fixed = extractJsBlock(repReply)
          if !fixed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && fixed.trimmingCharacters(in: .whitespacesAndNewlines) != bestCode.trimmingCharacters(in: .whitespacesAndNewlines)
          {
            let fixedErr = await compileAndAwaitDirectMedia(box, prevSnap: prevSnap, scriptName: scriptName, code: fixed, summary: summary)
            guard lock.withLock({ myGen == directMediaJobGen }) else { return }
            if fixedErr == nil {
              cand = fixed
              candErr = nil
            }
          }
        }
      }
      if candErr != nil {
        _ = await compileAndAwaitDirectMedia(box, prevSnap: prevSnap, scriptName: scriptName, code: bestCode, summary: summary)
        break
      }
      bestCode = cand
      visualUsed = v
    }
    guard lock.withLock({ myGen == directMediaJobGen }) else { return }

    let suffix = visualUsed > 0 ? " (\(visualUsed) visual pass\(visualUsed == 1 ? "" : "es"))" : ""
    setEditStep(box, "Generated\(suffix)", status: "done")
    postState(box) { s in
      s.setState(key: "directPendingImage", value: "")
      s.setState(key: "isEditing", value: "false")
      s.setState(key: "isLoadingModel", value: "false")
      s.setState(key: "promptText", value: "")
    }
    showToast(
      box,
      isPromptOnly
        ? "Generated 3D scene from prompt"
        : "Generated 3D scene from \(items.count == 1 ? items[0].name : "\(items.count) reference files")"
    )
  }

  private func runDirectEdit(
    _ box: StoreBox, prompt: String, selectionsJson: String, speedMode: String, mediaJobOverride: DirectMediaJob? = nil
  ) async {
    guard isDirectReady(box.store) else {
      postState(box) { s in s.setState(key: "backendModalOpen", value: "true") }
      showToast(box, "Configure Direct API provider and key first.")
      return
    }
    await postStateAsync(box) { s in
      s.setState(key: "isEditing", value: "true")
      s.setState(key: "editError", value: "")
      s.setState(key: "editSteps", value: "[]")
      s.setState(key: "editLogs", value: "[]")
    }
    do {
      let mediaJob = mediaJobOverride ?? lock.withLock { () -> DirectMediaJob? in
        let j = pendingDirectMediaJob
        pendingDirectMediaJob = nil
        return j
      }
      cancelActiveDirectMediaBuild(box, resetEditing: false)
      if let mediaJob {
        do {
          try await runDirectMediaBuild(box, job: mediaJob, prompt: prompt)
        } catch {
          postState(box) { [self] s in
            let nonePending = lock.withLock { pendingDirectImageData == nil && pendingDirectMediaJob == nil }
            if nonePending { s.setState(key: "directPendingImage", value: "") }
            s.setState(key: "isLoadingModel", value: "false")
          }
          throw error
        }
        return
      }
      let (pendingImgName, pendingImgData, pendingImgMime) = lock.withLock {
        (pendingDirectImageName, pendingDirectImageData, pendingDirectImageMime)
      }
      if let imgData = pendingImgData, !pendingImgName.isEmpty {
        setEditStep(box, "Generating 3D scene from \(pendingImgName)...", status: "running")
        let imgSys =
          "You create a complete standalone Three.js scene script for Three-Live matching the reference image. "
          + "Reply with ONLY a single ```js code block. Use only pre-defined globals THREE, scene, and camera. "
          + "No imports, renderer, loaders, DOM, network, or timers. Meters (+Y up)."
        let reply = try await callDirectVisionLlm(
          box, systemPrompt: imgSys, userPrompt: prompt,
          imageBase64: imgData.base64EncodedString(), mimeType: pendingImgMime)
        let generated = extractJsBlock(reply)
        guard !generated.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
          throw StudioError("Model returned empty script")
        }
        lock.withLock {
          pendingDirectImageName = ""
          pendingDirectImageData = nil
          localOverrideSession = true
        }
        let stem = (pendingImgName as NSString).deletingPathExtension
        let scriptName = (stem.isEmpty ? pendingImgName : stem) + ".js"
        openLocalScriptFile(box, name: scriptName, text: generated, summary: "From \(pendingImgName)", silentLoading: false)
        setEditStep(box, "Generated from image", status: "done")
        postState(box) { s in
          s.setState(key: "directPendingImage", value: "")
          s.setState(key: "isEditing", value: "false")
          s.setState(key: "promptText", value: "")
        }
        showToast(box, "Generated 3D scene from \(pendingImgName)")
        return
      }
      let selections = parseJsonArray(selectionsJson).compactMap { $0 as? [String: Any] }
      var source = readStr(box.store, "inlineCode", "")
      let connected = isBridgeProjectActive(box.store)
      let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
      if source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && connected {
        let entry = readStr(box.store, "entryFile", "")
        if !entry.isEmpty {
          let enc = entry.split(separator: "/").map { encodePathSegment(String($0)) }.joined(
            separator: "/")
          if let (c, t) = try? await httpRequest(method: "GET", urlStr: apiUrl(base, "/files/\(enc)")),
            (200..<300).contains(c)
          {
            source = t
          }
        }
      }

      let hasSource = !source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      let hasModel = readBool(box.store, "hasModel", false)
      let tier = classifyEditTier(
        prompt: prompt, selectionCount: selections.count, mode: speedMode, hasSource: hasSource)

      if tier == "tier1" && hasModel {
        setEditStep(box, "Planning fast patch...", status: "running")
        let selText = selections.map { o in
          String(
            format: "- %@ at (%.3f, %.3f, %.3f)",
            locale: posixLocale,
            jsonString(o["mesh"]),
            jsonDouble(o["hitX"]),
            jsonDouble(o["hitY"]),
            jsonDouble(o["hitZ"]))
        }.joined(separator: "\n")
        let userMsg =
          "Request: \(prompt)\n\n" + (selText.isEmpty ? "No mesh selected." : "Selected meshes:\n\(selText)\n")

        var patch: [String: Any]?
        var patchErr: Error?
        do {
          let reply = try await callDirectLlm(
            box, systemPrompt: tier1SystemPrompt, userPrompt: userMsg)
          patch = try parsePatchJson(reply)
        } catch {
          patchErr = error
        }

        if let patch {
          let op = jsonString(patch["op"])
          setEditStep(box, "Applying \(op) patch...", status: "running")
          var payload = patch
          payload["autoAccept"] = true
          let receipt = try await dispatchSceneEdit(box, payloadJson: stringifyJson(payload))
          if parseArgBool(receipt["applied"]) {
            let depth = parseArgInt(receipt["undoDepth"])
            lock.withLock {
              if let depth, depth >= 0 {
                localPatchUndoDepth = depth
              } else {
                localPatchUndoDepth += 1
              }
            }
            let summary = jsonString(patch["summary"], String(prompt.prefix(64)))
            let cleanSummary = summary.isEmpty ? String(prompt.prefix(64)) : summary
            if connected {
              setEditStep(box, "Saving patch snapshot...", status: "running")
              var saveBody = patch
              saveBody["summary"] = cleanSummary
              var synced = false
              if let bodyData = try? JSONSerialization.data(withJSONObject: saveBody),
                let (pCode, pText) = try? await httpRequest(
                  method: "POST",
                  urlStr: apiUrl(base, "/project/patches"),
                  headers: ["Content-Type": "application/json"],
                  body: bodyData),
                (200..<300).contains(pCode),
                let parsed = parseJsonObject(pText),
                let proj = parsed["project"] as? [String: Any]
              {
                applyPatchProjectMetadata(box, projectJson: stringifyJson(proj), base: base)
                synced = true
              }
              if !synced {
                let d = lock.withLock { localPatchUndoDepth }
                postState(box) { [self] s in
                  let versions = parseJsonArray(readStr(s, "versions", "[]"))
                  let canUndo = !resolveUndoTargetId(versions).isEmpty || d > 0
                  s.setState(key: "canUndo", value: canUndo ? "true" : "false")
                }
              }
            } else {
              pushLocalVersion(
                box, kind: "patch", code: nil, summary: cleanSummary,
                patchJson: stringifyJson(patch))
            }

            if op == "remove" {
              var removed = Set<String>()
              let single = jsonString(patch["target"])
              if !single.isEmpty { removed.insert(single) }
              if let targets = patch["targets"] as? [Any] {
                for t in targets {
                  let ts = jsonString(t)
                  if !ts.isEmpty { removed.insert(ts) }
                }
              }
              if !removed.isEmpty {
                let cur = parseJsonArray(readStr(box.store, "selections", "[]")).compactMap {
                  $0 as? [String: Any]
                }
                let rem = cur.filter { !removed.contains(jsonString($0["mesh"])) }
                applySelection(box, selections: rem)
              }
            }
            setEditStep(box, "Applied fast patch", status: "done")
            postState(box) { s in
              s.setState(key: "isEditing", value: "false")
              s.setState(key: "promptText", value: "")
            }
            showToast(box, "Fast patch applied")
            return
          }
          patchErr = StudioError(
            receipt["error"].flatMap { $0.isEmpty ? nil : $0 } ?? "Fast patch rejected")
        }
        if speedMode == "fast" || !hasSource {
          throw patchErr ?? StudioError("Fast patch failed")
        }
        setEditStep(box, "Falling back to full edit...", status: "running")
      }

      guard hasSource else {
        throw StudioError("Open a .js script for full edits, or switch Speed to Fast.")
      }
      setEditStep(box, "Editing scene script...", status: "running")
      let selNames = selections.compactMap { ($0["mesh"] as? String).flatMap { $0.isEmpty ? nil : $0 } }
      var userMsg = ""
      if !selNames.isEmpty { userMsg += "Selected meshes: \(selNames.joined(separator: ", "))\n\n" }
      userMsg += "Instruction: \(prompt)\n\nCurrent script:\n```js\n\(source)\n```"
      let reply = try await callDirectLlm(
        box, systemPrompt: tier2SystemPrompt, userPrompt: userMsg)
      let updated = extractJsBlock(reply)
      guard !updated.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        throw StudioError("Model returned an empty script")
      }
      lock.withLock { localPatchUndoDepth = 0 }
      var syncedToBridge = false
      if connected {
        setEditStep(box, "Saving updated script to bridge...", status: "running")
        let entryRaw = readStr(box.store, "entryFile", "").trimmingCharacters(in: .whitespacesAndNewlines)
        let targetPath = entryRaw.isEmpty ? "scene.js" : entryRaw
        let targetName = (targetPath as NSString).lastPathComponent
        let filePayload: [String: Any] = [
          "rebuild": true,
          "summary": String(prompt.prefix(72)),
          "files": [
            [
              "path": targetPath,
              "name": targetName.isEmpty ? "scene.js" : targetName,
              "kind": "source",
              "content": updated,
              "activate": true,
            ]
          ],
        ]
        if let bodyData = try? JSONSerialization.data(withJSONObject: filePayload),
          let (upCode, upText) = try? await httpRequest(
            method: "POST",
            urlStr: apiUrl(base, "/project/files?rebuild=1"),
            headers: ["Content-Type": "application/json"],
            body: bodyData),
          (200..<300).contains(upCode),
          let parsed = parseJsonObject(upText),
          let proj = parsed["project"] as? [String: Any]
        {
          applyProject(box, projectJson: stringifyJson(proj), base: base, preserveView: true)
          Task { await self.notifyScriptModalDiskChange(box, base: base) }
          syncedToBridge = true
        }
      } else {
        if lock.withLock({ localVersions.isEmpty }) {
          resetLocalVersions(box, kind: "code", code: source, summary: "Initial script")
        }
        pushLocalVersion(box, kind: "code", code: updated, summary: String(prompt.prefix(64)))
      }
      if !syncedToBridge {
        postState(box) { s in
          s.setState(key: "modelUrl", value: "")
          s.setState(key: "inlineCode", value: updated)
          s.setState(key: "hasModel", value: "true")
          s.setState(key: "isEditing", value: "false")
          s.setState(key: "promptText", value: "")
        }
      } else {
        postState(box) { s in
          s.setState(key: "hasModel", value: "true")
          s.setState(key: "isEditing", value: "false")
          s.setState(key: "promptText", value: "")
        }
      }
      setEditStep(box, "Updated scene", status: "done")
      showToast(
        box,
        connected && !syncedToBridge
          ? "Scene updated locally (bridge rebuild unavailable)"
          : "Scene updated")
    } catch {
      let msg = error.localizedDescription
      setEditStep(box, "Failed", status: "error")
      postState(box) { s in
        s.setState(key: "isEditing", value: "false")
        s.setState(key: "editError", value: msg)
      }
    }
  }

  private func runBridgeEdit(
    _ box: StoreBox, prompt: String, selectionsJson: String, speedMode: String
  ) async {
    cancelActiveDirectMediaBuild(box, resetEditing: true)
    let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
    let selections = parseJsonArray(selectionsJson)
    let first = selections.first as? [String: Any]
    let hitPoint: Any
    if let first {
      hitPoint = [
        "x": jsonDouble(first["hitX"]),
        "y": jsonDouble(first["hitY"]),
        "z": jsonDouble(first["hitZ"]),
      ]
    } else {
      hitPoint = NSNull()
    }
    let bodyObj: [String: Any] = [
      "prompt": prompt,
      "selection": selections,
      "hitPoint": hitPoint,
      "camera": [
        "orbit": readStr(box.store, "lastCameraOrbit", ""),
        "navigation": readStr(box.store, "navigation", "orbit"),
        "bookmark": readStr(box.store, "activeBookmark", ""),
      ],
      "mode": speedMode == "fast" ? "patch" : speedMode,
    ]
    let bodyData: Data
    do {
      bodyData = try JSONSerialization.data(withJSONObject: bodyObj)
    } catch {
      let msg = error.localizedDescription
      postState(box) { s in s.setState(key: "editError", value: msg) }
      return
    }
    let (prevTask, prevPatchTask) = lock.withLock {
      () -> (Task<Void, Never>?, Task<Result<[String: String], Error>, Never>?) in
      let old = activeSseTask
      let oldPatch = activeBridgePatchTask
      activeSseTask = nil
      activeBridgePatchTask = nil
      return (old, oldPatch)
    }
    prevTask?.cancel()
    prevPatchTask?.cancel()

    await postStateAsync(box) { [self] s in
      s.setState(key: "isEditing", value: "true")
      s.setState(key: "editError", value: "")
      s.setState(
        key: "editSteps",
        value: stringifyJson([["id": "0", "message": "Starting edit...", "status": "running"]]))
      s.setState(key: "editLogs", value: "[]")
    }

    let task = Task { [self] in
      do {
        let (code, text) = try await httpRequest(
          method: "POST",
          urlStr: apiUrl(base, "/edit"),
          headers: ["Content-Type": "application/json"],
          body: bodyData)
        let data = parseJsonObject(text)
        guard (200..<300).contains(code), let data else {
          throw StudioError(jsonString(data?["error"], "HTTP \(code)"))
        }
        let streamPath = jsonString(data["streamUrl"])
        guard let streamUrl = URL(string: apiUrl(base, streamPath)) else {
          throw StudioError("Invalid streamUrl")
        }
        var req = URLRequest(url: streamUrl)
        req.httpMethod = "GET"
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        req.cachePolicy = .reloadIgnoringLocalCacheData
        let (bytes, response) = try await sseSession.bytes(for: req)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
          throw StudioError("SSE HTTP \(http.statusCode)")
        }
        var lastSeq = 0
        for try await line in bytes.lines {
          if Task.isCancelled { break }
          guard line.hasPrefix("data:") else { continue }
          let payload = String(line.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
          guard let ev = parseJsonObject(payload) else { continue }
          let seq = jsonInt(ev["seq"], 0)
          if seq > 0 {
            if seq <= lastSeq { continue }
            lastSeq = seq
          }
          await handleSseEvent(box, ev: ev, base: base)
          let t = jsonString(ev["type"])
          if t == "ready" || t == "error" { break }
        }
      } catch is CancellationError {
        // Superseded by a newer edit.
      } catch {
        let msg = error.localizedDescription
        postState(box) { [self] s in
          s.setState(key: "isEditing", value: "false")
          s.setState(key: "editError", value: msg)
          s.setState(
            key: "editSteps",
            value: stringifyJson([["id": "err", "message": "Failed", "status": "error"]]))
        }
      }
      lock.withLock {
        if activeSseTask?.isCancelled == false && !Task.isCancelled {
          activeSseTask = nil
        }
      }
    }
    lock.withLock { activeSseTask = task }
    await task.value
  }

  private func handleSseEvent(_ box: StoreBox, ev: [String: Any], base: String) async {
    switch jsonString(ev["type"]) {
    case "status":
      setEditStep(box, jsonString(ev["message"], "Working..."), status: "running")
    case "log":
      let line = jsonString(ev["line"])
      postState(box) { [self] s in
        var logs = parseStringArray(readStr(s, "editLogs", "[]"))
        logs.append(line)
        if logs.count > 10 { logs.removeFirst(logs.count - 10) }
        s.setState(key: "editLogs", value: stringifyJson(logs))
      }
    case "patch":
      guard let payload = ev["payload"] else { return }
      let str: String?
      if var dict = payload as? [String: Any] {
        if dict["autoAccept"] == nil { dict["autoAccept"] = true }
        str = stringifyJson(dict)
      } else if let s = payload as? String {
        if var dict = parseJsonObject(s) {
          if dict["autoAccept"] == nil { dict["autoAccept"] = true }
          str = stringifyJson(dict)
        } else {
          str = nil
        }
      } else {
        str = stringifyJson(payload)
      }
      let task = Task<Result<[String: String], Error>, Never> { [self] in
        guard let str else {
          return .failure(StudioError("Invalid patch payload from bridge"))
        }
        do {
          return .success(try await self.dispatchSceneEdit(box, payloadJson: str))
        } catch {
          return .failure(error)
        }
      }
      let prevPatch = lock.withLock { () -> Task<Result<[String: String], Error>, Never>? in
        let old = activeBridgePatchTask
        activeBridgePatchTask = task
        return old
      }
      prevPatch?.cancel()
    case "ready":
      let prevModelUrl = readStr(box.store, "modelUrl", "")
      let proj = ev["project"] as? [String: Any]
      let rawNextGlb = proj.map { jsonString($0["glbUrl"]) } ?? ""
      let nextGlbUrl = rawNextGlb.isEmpty ? "" : apiUrl(base, rawNextGlb)
      if let proj {
        applyProject(box, projectJson: stringifyJson(proj), base: base, preserveView: true)
      }
      let patchTask = lock.withLock { () -> Task<Result<[String: String], Error>, Never>? in
        let t = activeBridgePatchTask
        activeBridgePatchTask = nil
        return t
      }
      let expectsLivePatch =
        patchTask != nil &&
        (jsonBool(ev["fastPatch"]) || nextGlbUrl.isEmpty || nextGlbUrl == prevModelUrl)
      if expectsLivePatch, let patchTask {
        setEditStep(box, "Applying fast patch...", status: "running")
        let outcome = await patchTask.value
        let receipt = try? outcome.get()
        if let receipt, parseArgBool(receipt["applied"]) {
          let message = jsonString(ev["message"], "Applied fast patch")
          setEditStep(box, message, status: "done")
          postState(box) { s in
            s.setState(key: "isEditing", value: "false")
            s.setState(key: "editError", value: "")
            s.setState(key: "promptText", value: "")
          }
          showToast(box, message.isEmpty ? "Applied fast patch" : message)
        } else {
          let errFromReceipt = (receipt?["error"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
          let errFromTask: String
          if case .failure(let err) = outcome {
            errFromTask = err.localizedDescription
          } else {
            errFromTask = ""
          }
          let errMsg =
            !errFromReceipt.isEmpty
            ? errFromReceipt
            : (!errFromTask.isEmpty ? errFromTask : "Fast patch was rejected by viewer")
          setEditStep(box, "Patch failed", status: "error")
          postState(box) { s in
            s.setState(key: "isEditing", value: "false")
            s.setState(key: "editError", value: "Patch error: \(errMsg)")
          }
          showToast(box, "Patch error: \(errMsg)")
        }
      } else {
        let message = jsonString(ev["message"], "Updated")
        setEditStep(box, message, status: "done")
        postState(box) { s in
          s.setState(key: "isEditing", value: "false")
          s.setState(key: "editError", value: "")
          s.setState(key: "promptText", value: "")
        }
        showToast(box, message.isEmpty ? "Scene updated" : message)
      }
    case "error":
      let prevPatch = lock.withLock { () -> Task<Result<[String: String], Error>, Never>? in
        let old = activeBridgePatchTask
        activeBridgePatchTask = nil
        return old
      }
      prevPatch?.cancel()
      let message = jsonString(ev["message"], "Edit failed")
      setEditStep(box, "Failed", status: "error")
      postState(box) { s in
        s.setState(key: "isEditing", value: "false")
        s.setState(key: "editError", value: message)
      }
    default:
      break
    }
  }

  // MARK: - Version restore & copy prompt

  private func restoreVersion(_ box: StoreBox, versionId: String) async {
    if !isBridgeProjectActive(box.store) {
      let snap = lock.withLock { () -> (LocalVersion?, String?, [String], Int) in
        let rec = localVersions.first(where: { $0.id == versionId })
        return (rec, activeLocalBaseCode, activeLocalPatchJsons, localPatchUndoDepth)
      }
      guard let rec = snap.0 else { return }
      let prevBase = snap.1
      let prevKeys = snap.2
      let depth = snap.3
      let targetKeys = rec.patchJsons
      let sameBase = (rec.baseCode == prevBase)
      func isPrefix(_ shorter: [String], _ longer: [String]) -> Bool {
        shorter.count <= longer.count && zip(shorter, longer).allSatisfy(==)
      }
      func reloadBaseAndReplay(_ targetCode: String) async {
        lock.withLock {
          localPatchUndoDepth = 0
          queuedReplayPatchJsons = targetKeys
        }
        let currentCode = readStr(box.store, "inlineCode", "")
        if currentCode == targetCode {
          // Force ThreeLiveView's loadedKey ("code:\(code.hashValue)") to change and recompile.
          await postStateAsync(box) { s in s.setState(key: "inlineCode", value: "") }
          try? await Task.sleep(nanoseconds: 16_000_000)
          await postStateAsync(box) { s in s.setState(key: "inlineCode", value: targetCode) }
        } else {
          await postStateAsync(box) { s in s.setState(key: "inlineCode", value: targetCode) }
        }
      }
      func replayPatchJson(_ patchJson: String) async -> Bool {
        guard var obj = parseJsonObject(patchJson) else { return false }
        obj["autoAccept"] = true
        guard let r = try? await dispatchSceneEdit(box, payloadJson: stringifyJson(obj)),
          parseArgBool(r["applied"])
        else { return false }
        return true
      }

      if sameBase {
        if isPrefix(targetKeys, prevKeys) && depth >= prevKeys.count - targetKeys.count {
          for _ in 0..<(prevKeys.count - targetKeys.count) {
            _ = try? await dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}")
          }
        } else if isPrefix(prevKeys, targetKeys) && depth == prevKeys.count {
          for idx in prevKeys.count..<targetKeys.count {
            if !(await replayPatchJson(targetKeys[idx])) { break }
          }
        } else if depth >= prevKeys.count {
          while lock.withLock({ localPatchUndoDepth }) > 0 {
            guard let r = try? await dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}"),
              parseArgBool(r["applied"])
            else { break }
          }
          for patchJson in targetKeys {
            if !(await replayPatchJson(patchJson)) { break }
          }
        } else if let targetCode = rec.baseCode {
          await reloadBaseAndReplay(targetCode)
        }
      } else if let targetCode = rec.baseCode {
        await reloadBaseAndReplay(targetCode)
      }
      lock.withLock {
        activeLocalBaseCode = rec.baseCode
        activeLocalPatchJsons = targetKeys
      }
      syncLocalVersionsUi(box, activeId: rec.id)
      showToast(box, "Restored \(rec.id)")
      return
    }

    let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
    let prevUrl = readStr(box.store, "modelUrl", "")
    lock.withLock { isRestoringVersion = true }
    defer { lock.withLock { isRestoringVersion = false } }
    do {
      let enc = encodePathSegment(versionId)
      let (code, text) = try await httpRequest(
        method: "POST", urlStr: apiUrl(base, "/versions/\(enc)/restore"))
      let data = parseJsonObject(text)
      guard (200..<300).contains(code), let data else {
        throw StudioError(jsonString(data?["error"], "HTTP \(code)"))
      }
      if let proj = data["project"] as? [String: Any] {
        let rawNext = jsonString(proj["glbUrl"])
        let nextUrl = rawNext.isEmpty ? "" : apiUrl(base, rawNext)
        var replayErr: String?
        if nextUrl == prevUrl {
          let targetList = ((proj["pendingPatches"] as? [Any]) ?? []).compactMap { $0 as? [String: Any] }
          let targetKeys = targetList.map { stringifyJson($0) }
          let (prevKeys, depth) = lock.withLock { (activeBridgePendingPatchJsons, localPatchUndoDepth) }
          func isPrefix(_ shorter: [String], _ longer: [String]) -> Bool {
            shorter.count <= longer.count && zip(shorter, longer).allSatisfy(==)
          }
          if isPrefix(targetKeys, prevKeys) && depth >= prevKeys.count - targetKeys.count {
            for _ in 0..<(prevKeys.count - targetKeys.count) {
              _ = try? await dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}")
            }
          } else if isPrefix(prevKeys, targetKeys) && depth == prevKeys.count {
            for idx in prevKeys.count..<targetList.count {
              var p = targetList[idx]
              p["autoAccept"] = true
              do {
                let r = try await dispatchSceneEdit(box, payloadJson: stringifyJson(p))
                if !parseArgBool(r["applied"]) {
                  let err = r["error"] ?? ""
                  replayErr = err.isEmpty ? "Failed to apply saved patch" : err
                  break
                }
              } catch {
                replayErr = error.localizedDescription
                break
              }
            }
          } else {
            while lock.withLock({ localPatchUndoDepth }) > 0 {
              guard let r = try? await dispatchSceneEdit(box, payloadJson: "{\"op\":\"undo\"}"),
                parseArgBool(r["applied"])
              else { break }
            }
            for rawPatch in targetList {
              var p = rawPatch
              p["autoAccept"] = true
              do {
                let r = try await dispatchSceneEdit(box, payloadJson: stringifyJson(p))
                if !parseArgBool(r["applied"]) {
                  let err = r["error"] ?? ""
                  replayErr = err.isEmpty ? "Failed to apply saved patch" : err
                  break
                }
              } catch {
                replayErr = error.localizedDescription
                break
              }
            }
          }
        }
        applyProject(box, projectJson: stringifyJson(proj), base: base, preserveView: true)
        if let err = replayErr, !err.isEmpty {
          reportPatchFailure(box, prefix: "Patch replay failed", message: err)
          return
        }
      }
      showToast(box, "Restored \(versionId)")
    } catch {
      showToast(box, "Restore failed: \(error.localizedDescription)")
    }
  }

  private func buildCopyPrompt(_ store: StateStore) -> String {
    var lines: [String] = []
    let prompt = readStr(store, "promptText", "").trimmingCharacters(in: .whitespacesAndNewlines)
    if !prompt.isEmpty { lines.append(prompt) }
    let sels = parseJsonArray(readStr(store, "selections", "[]")).compactMap { $0 as? [String: Any] }
    if !sels.isEmpty {
      lines.append("")
      lines.append("Target meshes:")
      for s in sels {
        lines.append(
          String(
            format: "- @%@ (%.3f, %.3f, %.3f)",
            locale: posixLocale,
            jsonString(s["mesh"]),
            jsonDouble(s["hitX"]),
            jsonDouble(s["hitY"]),
            jsonDouble(s["hitZ"])))
      }
    }
    var camParts = ["mode=\(readStr(store, "navigation", "orbit"))"]
    let orbit = readStr(store, "lastCameraOrbit", "")
    if !orbit.isEmpty { camParts.append("orbit=\(orbit)") }
    let bookmark = readStr(store, "activeBookmark", "")
    if !bookmark.isEmpty { camParts.append("bookmark=\(bookmark)") }
    lines.append("")
    lines.append("Camera: \(camParts.joined(separator: ", "))")
    return lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private func normalizeSolarMood(_ raw: String?) -> String {
    let s = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.isEmpty || s == "off" || s == "none" || s == "false" || isNumericMood(s) { return "" }
    guard s.count <= 32, let first = s.first, first >= "a", first <= "z" else { return "" }
    return s.allSatisfy { ($0 >= "a" && $0 <= "z") || ($0 >= "0" && $0 <= "9") || $0 == "_" || $0 == "-" } ? s : ""
  }

  private func isNumericMood(_ raw: String?) -> Bool {
    let s = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !s.isEmpty else { return false }
    var idx = s.startIndex
    if s[idx] == "-" { idx = s.index(after: idx) }
    guard idx < s.endIndex else { return false }
    var sawDot = false
    var sawDigitBefore = false
    var sawDigitAfter = false
    while idx < s.endIndex {
      let ch = s[idx]
      if ch >= "0" && ch <= "9" {
        if sawDot { sawDigitAfter = true } else { sawDigitBefore = true }
      } else if ch == "." && !sawDot {
        sawDot = true
      } else {
        return false
      }
      idx = s.index(after: idx)
    }
    return sawDigitBefore && (!sawDot || sawDigitAfter)
  }

  private func applyViewerAmbientOcclusion(_ s: StateStore, viewer: [String: Any]?) {
    let rawMode = jsonString(viewer?["ambientOcclusion"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let mode = (rawMode == "gtao" || rawMode == "bake" || rawMode == "auto" || rawMode == "off") ? rawMode : "off"
    let rawInt = viewer?["ambientOcclusionIntensity"]
    let intVal: Double?
    if let n = rawInt as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() {
      intVal = n.doubleValue.isFinite ? n.doubleValue : nil
    } else if let str = rawInt as? String, let d = Double(str.trimmingCharacters(in: .whitespacesAndNewlines)), d.isFinite {
      intVal = d
    } else {
      intVal = nil
    }
    let intensity = intVal.map { String(max(0.0, min(2.0, $0))) } ?? ""
    let rawRad = viewer?["ambientOcclusionRadius"]
    let radVal: Double?
    if let n = rawRad as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() {
      radVal = (n.doubleValue.isFinite && n.doubleValue > 0) ? n.doubleValue : nil
    } else if let str = rawRad as? String {
      let t = str.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if t.isEmpty || t == "auto" {
        radVal = nil
      } else {
        let stripped = t.hasSuffix("m") ? String(t.dropLast()) : t
        if let d = Double(stripped), d.isFinite, d > 0 {
          radVal = d
        } else {
          radVal = nil
        }
      }
    } else {
      radVal = nil
    }
    let radius = radVal.map { String(max(0.05, min(10.0, $0))) } ?? ""
    let rawQ = jsonString(viewer?["ambientOcclusionQuality"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let quality = (rawQ == "low" || rawQ == "medium" || rawQ == "high") ? rawQ : "auto"
    s.setState(key: "viewAmbientOcclusion", value: mode)
    s.setState(key: "viewAmbientOcclusionIntensity", value: intensity)
    s.setState(key: "viewAmbientOcclusionRadius", value: radius)
    s.setState(key: "viewAmbientOcclusionQuality", value: quality)
  }

  private var lastViewerExposure: [String: Any]? = nil

  private func parsePositiveDecimalBound(_ raw: Any?) -> Double? {
    if let bv = sidecarFiniteNumber(raw) {
      return bv > 0 ? bv : nil
    }
    if let bs = raw as? String {
      let s = bs.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !s.isEmpty, s.range(of: #"^(?:\d+(?:\.\d*)?|\.\d+)$"#, options: .regularExpression) != nil,
            let bv = Double(s), bv.isFinite, bv > 0
      else { return nil }
      return bv
    }
    return nil
  }

  private func applyViewerExposure(_ s: StateStore, viewer: [String: Any]?) {
    guard let viewer = viewer else {
      lock.withLock { lastViewerExposure = nil }
      return
    }
    var snap: [String: Any] = [:]
    if let expStr = viewer["exposure"] as? String,
       expStr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "auto" {
      snap["exposure"] = "auto"
      s.setState(key: "viewExposureAuto", value: "true")
      s.setState(key: "viewExposureAttr", value: "auto")
      s.setState(key: "viewExposureLabel", value: "Auto")
    } else if let exp = sidecarFiniteNumber(viewer["exposure"]) {
      let clamped = max(0.0, exp)
      snap["exposure"] = clamped
      s.setState(key: "viewExposureAuto", value: "false")
      s.setState(key: "viewExposure", value: String(clamped))
      s.setState(key: "viewExposureAttr", value: String(clamped))
      s.setState(key: "viewExposureLabel", value: String(format: "%.2f", locale: posixLocale, clamped))
    }
    for (k, stateKey) in [
      ("exposureMin", "viewExposureMin"),
      ("exposureMax", "viewExposureMax"),
      ("exposureSpeed", "viewExposureSpeed"),
    ] {
      if let bv = parsePositiveDecimalBound(viewer[k]) {
        snap[k] = bv
        s.setState(key: stateKey, value: String(bv))
      } else {
        s.setState(key: stateKey, value: "")
      }
    }
    lock.withLock { lastViewerExposure = snap.isEmpty ? nil : snap }
  }

  private func resetViewState(_ s: StateStore) {
    lock.withLock {
      lastViewerExposure = nil
      lastViewerSolar = nil
    }
    s.setState(key: "autoRotate", value: "false")
    s.setState(key: "viewAmbientOcclusion", value: "off")
    s.setState(key: "viewAmbientOcclusionIntensity", value: "")
    s.setState(key: "viewAmbientOcclusionRadius", value: "")
    s.setState(key: "viewAmbientOcclusionQuality", value: "auto")
    s.setState(key: "viewExposure", value: "1.0")
    s.setState(key: "viewExposureAuto", value: "false")
    s.setState(key: "viewExposureAttr", value: "1.0")
    s.setState(key: "viewExposureLabel", value: "1.00")
    s.setState(key: "viewExposureMin", value: "")
    s.setState(key: "viewExposureMax", value: "")
    s.setState(key: "viewExposureSpeed", value: "")
    s.setState(key: "viewToneMapping", value: "neutral")
    s.setState(key: "viewBloom", value: "0")
    s.setState(key: "viewBloomLabel", value: "0.00")
    s.setState(key: "explode", value: "0")
    s.setState(key: "explodeLabel", value: "0%")
    s.setState(key: "sectionAxis", value: "none")
    s.setState(key: "sectionOffset", value: "0.5")
    s.setState(key: "sectionOffsetLabel", value: "50%")
    s.setState(key: "sectionFlipped", value: "false")
    s.setState(key: "sectionCap", value: "solid")
    s.setState(key: "sectionPlane", value: "none")
    s.setState(key: "spatialMeasure", value: "none")
    s.setState(key: "measureReadout", value: "")
    s.setState(key: "xrDepth", value: "none")
    s.setState(key: "xrHands", value: "none")
  }

  private func copyToClipboard(_ box: StoreBox, text: String, toast: String) {
    Task { @MainActor in
      #if canImport(UIKit)
        UIPasteboard.general.string = text
      #elseif canImport(AppKit)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
      #endif
    }
    showToast(box, toast)
  }

  private func loadDemoManifest() -> [DemoScene] {
    var parsed: [DemoScene] = []
    if let url = Bundle.main.url(forResource: "manifest", withExtension: "json", subdirectory: "scenes"),
      let data = try? Data(contentsOf: url),
      let raw = String(data: data, encoding: .utf8)
    {
      for item in parseJsonArray(raw) {
        guard let o = item as? [String: Any] else { continue }
        let id = jsonString(o["id"]).trimmingCharacters(in: .whitespacesAndNewlines)
        let file = jsonString(o["file"]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !file.isEmpty else { continue }
        let name = jsonString(o["name"], id)
        let desc = jsonString(o["description"])
        let thumb = jsonString(o["thumb"])
        let tag = jsonString(o["tag"])
        let aliases = ((o["aliases"] as? [Any]) ?? []).compactMap { $0 as? String }
        let featured = (o["featured"] as? Bool) ?? true
        parsed.append(
          DemoScene(
            id: id,
            file: file,
            thumb: thumb,
            tag: tag,
            name: name.isEmpty ? id : name,
            description: desc,
            aliases: aliases,
            featured: featured
          )
        )
      }
    }
    let list = parsed.isEmpty ? defaultDemoScenes : parsed
    lock.withLock { demoCatalog = list }
    return list
  }

  private func resolveDemoThumbUrl(_ thumb: String) -> String {
    let trimmed = thumb.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return "" }
    let nsThumb = trimmed as NSString
    if let url = Bundle.main.url(
      forResource: nsThumb.deletingPathExtension,
      withExtension: nsThumb.pathExtension,
      subdirectory: "scenes"),
      let data = try? Data(contentsOf: url),
      !data.isEmpty
    {
      return "data:image/jpeg;base64," + data.base64EncodedString()
    }
    return publicScenesBaseUrl + encodePathSegment(trimmed)
  }

  private func serializeDemos(_ demos: [DemoScene]) -> String {
    let arr: [[String: Any]] = demos.map { d in
      [
        "id": d.id,
        "file": d.file,
        "thumb": d.thumb,
        "thumbUrl": resolveDemoThumbUrl(d.thumb),
        "tag": d.tag,
        "name": d.name,
        "description": d.description,
        "aliases": d.aliases,
      ]
    }
    return stringifyJson(arr)
  }

  private func clearCameraState(_ s: StateStore) {
    lock.withLock {
      lastCameraTarget = ""
      sceneDefaultTarget = ""
      lastWalkPitchDeg = .nan
    }
    s.setState(key: "defaultCameraOrbit", value: "")
    s.setState(key: "defaultCameraTarget", value: "")
    s.setState(key: "defaultMinFieldOfView", value: "")
    s.setState(key: "defaultMaxFieldOfView", value: "")
    s.setState(key: "defaultFieldOfView", value: "")
    s.setState(key: "pinnedCameraOrbit", value: "")
    s.setState(key: "pinnedCameraTarget", value: "")
    s.setState(key: "minFieldOfView", value: "")
    s.setState(key: "maxFieldOfView", value: "")
    s.setState(key: "fieldOfView", value: "")
    s.setState(key: "minCameraOrbit", value: "")
    s.setState(key: "maxCameraOrbit", value: "")
  }

  @discardableResult
  private func loadDemoById(_ box: StoreBox, id: String) async -> Bool {
    let existing = lock.withLock { demoCatalog }
    let list = existing.isEmpty ? loadDemoManifest() : existing
    guard let preset = list.first(where: { $0.id == id || $0.aliases.contains(id) }) else {
      showToast(box, "Unknown demo \"\(id)\"")
      return false
    }
    guard let code = await readDemoSource(preset) else {
      showToast(box, "Failed to load \(preset.name)")
      return false
    }
    lock.withLock { scriptCompileStartedAt = Date().timeIntervalSince1970 }
    lock.withLock {
      queuedReplayPatchJsons.removeAll()
      activeBridgePendingPatchJsons.removeAll()
      lastViewerMood = ""
      loadedDemoId = preset.id
      loadedDemoSource = code
      activeModelConfigUrl = ""
      activeExplicitSidecar = nil
      activeSceneThreeLiveApplied = false
    }
    resetLocalVersions(box, kind: "code", code: code, summary: "Demo: \(preset.name)")
    applySelection(box, selections: [])
    let sameCode = readStr(box.store, "inlineCode", "") == code
    postState(box) { [self] s in
      resetViewState(s)
      clearCameraState(s)
      s.setState(key: "viewExposure", value: "1.15")
      s.setState(key: "viewExposureAuto", value: "false")
      s.setState(key: "viewExposureAttr", value: "1.15")
      s.setState(key: "viewExposureLabel", value: "1.15")
      s.setState(key: "viewToneMapping", value: "aces")
      s.setState(key: "modelUrl", value: "")
      s.setState(key: "inlineCode", value: sameCode ? "" : code)
      s.setState(key: "entryFile", value: preset.file)
      s.setState(key: "modelFile", value: "")
      s.setState(key: "modelBytesLabel", value: "")
      s.setState(key: "title", value: preset.name)
      s.setState(key: "subtitle", value: preset.description)
      s.setState(key: "activeDemoId", value: preset.id)
      s.setState(key: "hasModel", value: "true")
      s.setState(key: "files", value: "[]")
      s.setState(key: "refFiles", value: "[]")
      s.setState(key: "sourceFiles", value: "[]")
      s.setState(key: "exportsList", value: "[]")
      s.setState(key: "extraExportsList", value: "[]")
      s.setState(key: "primaryGlbExportUrl", value: "")
      s.setState(key: "primaryGlbSizeLabel", value: "")
      s.setState(key: "canShareLink", value: "true")
      s.setState(key: "isLoadingModel", value: "true")
      s.setState(key: "loadingLabel", value: "Loading \(preset.name)...")
      s.setState(key: "explicitLayersFromBridge", value: "false")
      applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
      s.setState(key: "hasChecks", value: "false")
      s.setState(key: "checksSummary", value: "")
      s.setState(key: "checksItems", value: "[]")
      s.setState(key: "hasSolar", value: "false")
      s.setState(key: "timeOfDayExpr", value: "")
      s.setState(key: "viewMood", value: "")
      s.setState(key: "hasWalkable", value: "false")
      s.setState(key: "hasBookmarks", value: "false")
      s.setState(key: "bookmarkNames", value: "[]")
      s.setState(key: "navigation", value: "orbit")
      s.setState(key: "activeBookmark", value: "")
      s.setState(key: "viewerBookmarkName", value: "")
      s.setState(key: "cameraLensShift", value: "0")
      s.setState(key: "hiddenMeshList", value: "[]")
      s.setState(key: "hiddenMeshesStr", value: "")
      updateBackendStatus(s)
    }
    if sameCode {
      try? await Task.sleep(nanoseconds: 16_000_000)
      postState(box) { s in s.setState(key: "inlineCode", value: code) }
    }
    showToast(box, "Loaded \(preset.name)")
    return true
  }

  // MARK: - Photo Preview & AI Photoreal Helpers

  private func formatTime12h(_ hour: Double) -> String {
    let clamped = max(0.0, min(24.0, hour))
    let totalMin = Int((clamped * 60.0).rounded()) % (24 * 60)
    let h24 = totalMin / 60
    let min = totalMin % 60
    let suffix = h24 >= 12 ? "PM" : "AM"
    let h12 = (h24 % 12 == 0) ? 12 : (h24 % 12)
    return String(format: "%d:%02d %@", locale: posixLocale, h12, min, suffix)
  }

  private func formatSolarDateHuman(_ dateStr: String) -> String {
    let trimmed = dateStr.trimmingCharacters(in: .whitespacesAndNewlines)
    let parts = trimmed.split(separator: "-")
    guard parts.count == 3, let mon = Int(parts[1]), let day = Int(parts[2]),
      (1...12).contains(mon), (1...31).contains(day)
    else { return trimmed }
    return "\(photoMonths[mon - 1]) \(day)"
  }

  private func computeSolarPosition(
    latitude: Double,
    longitude: Double,
    tzOffsetHours: Double,
    dateStr: String,
    timeOfDay: Double
  ) -> (elevationDeg: Double, azimuthDeg: Double, compass: String) {
    var doy = 172
    let parts = dateStr.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "-")
    if parts.count == 3, let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]) {
      var cal = Calendar(identifier: .gregorian)
      cal.timeZone = TimeZone(secondsFromGMT: 0) ?? .current
      if let dt = cal.date(from: DateComponents(year: y, month: m, day: d)),
        let ord = cal.ordinality(of: .day, in: .year, for: dt)
      {
        doy = max(1, min(366, ord))
      }
    }
    let deg2rad = Double.pi / 180.0
    let rad2deg = 180.0 / Double.pi
    let gamma = (2.0 * Double.pi * Double(doy - 1)) / 365.0
    let eqTimeMin =
      229.18
      * (0.000075
        + 0.001868 * cos(gamma)
        - 0.032077 * sin(gamma)
        - 0.014615 * cos(2.0 * gamma)
        - 0.040849 * sin(2.0 * gamma))
    let decl =
      0.006918
      - 0.399912 * cos(gamma)
      + 0.070257 * sin(gamma)
      - 0.006758 * cos(2.0 * gamma)
      + 0.000907 * sin(2.0 * gamma)
      - 0.002697 * cos(3.0 * gamma)
      + 0.00148 * sin(3.0 * gamma)
    let trueSolarMin = timeOfDay * 60.0 + eqTimeMin + 4.0 * longitude - 60.0 * tzOffsetHours
    let haDeg = trueSolarMin / 4.0 - 180.0
    let ha = haDeg * deg2rad
    let latRad = latitude * deg2rad
    let sinEl = max(-1.0, min(1.0, sin(latRad) * sin(decl) + cos(latRad) * cos(decl) * cos(ha)))
    let elRad = asin(sinEl)
    let elevationDeg = elRad * rad2deg
    let cosEl = max(1e-6, cos(elRad))
    let cosAz = (sin(decl) - sin(latRad) * sinEl) / (max(1e-6, cos(latRad)) * cosEl)
    let azBase = acos(max(-1.0, min(1.0, cosAz))) * rad2deg
    let azimuthDeg = (haDeg > 0.0 ? (360.0 - azBase) : azBase).truncatingRemainder(dividingBy: 360.0)
    let compassIdx = ((Int((azimuthDeg / 45.0).rounded()) % 8) + 8) % 8
    return (elevationDeg, azimuthDeg, photoCompass8[compassIdx])
  }

  private func formatSolarLightingCue(
    hasSolar: Bool,
    solarDate: String,
    timeOfDay: Double,
    solarLatitude: Double,
    solarLongitude: Double,
    solarTz: Double,
    mood: String
  ) -> String {
    let cleanMood = mood.trimmingCharacters(in: .whitespacesAndNewlines)
    if !hasSolar {
      if !cleanMood.isEmpty {
        return "\(cleanMood) lighting with natural physically-based shadows and reflections"
      }
      return "natural architectural/studio daylight with realistic soft shadows and physically-based material reflections"
    }
    let dateLabel = formatSolarDateHuman(solarDate)
    let timeLabel = formatTime12h(timeOfDay)
    let pos = computeSolarPosition(
      latitude: solarLatitude,
      longitude: solarLongitude,
      tzOffsetHours: solarTz,
      dateStr: solarDate,
      timeOfDay: timeOfDay
    )
    let prefix = dateLabel.isEmpty ? timeLabel : "\(dateLabel), \(timeLabel)"
    let skyPart: String
    if pos.elevationDeg > 1.0 {
      skyPart = "sun \(Int(pos.elevationDeg.rounded()))° \(pos.compass)"
    } else if pos.elevationDeg >= -6.0 {
      let phase = timeOfDay < 12.0 ? "dawn" : "dusk"
      skyPart = "\(phase) civil twilight with warm interior/exterior fixtures"
    } else {
      skyPart = "night sky with warm illuminated interior/exterior fixtures"
    }
    return cleanMood.isEmpty ? "\(prefix), \(skyPart)" : "\(prefix), \(skyPart), mood: \(cleanMood)"
  }

  private func matchesRegex(_ re: NSRegularExpression, _ s: String) -> Bool {
    let range = NSRange(s.startIndex..<s.endIndex, in: s)
    return re.firstMatch(in: s, options: [], range: range) != nil
  }

  private func humanizeSceneCue(_ raw: String) -> String {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.isEmpty || s.hasPrefix("__") || s.lowercased().hasPrefix("batch_") { return "" }
    if matchesRegex(photoNoiseNameRe, s) { return "" }
    var cleaned = s.replacingOccurrences(of: "(?:[_\\s#-]+)?\\d+$", with: "", options: .regularExpression)
    cleaned = cleaned.replacingOccurrences(of: "([a-z0-9])([A-Z])", with: "$1 $2", options: .regularExpression)
    cleaned = cleaned.replacingOccurrences(of: "[_-]+", with: " ", options: .regularExpression)
    cleaned = cleaned.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    if cleaned.count < 2 || matchesRegex(photoNoiseNameRe, cleaned) { return "" }
    return cleaned
  }

  private func dedupeSceneCues(_ rawNames: [String], maxCount: Int = 20) -> [String] {
    let cap = max(1, min(25, maxCount))
    var out: [String] = []
    var seen: Set<String> = []
    for raw in rawNames {
      if out.count >= cap { break }
      let h = humanizeSceneCue(raw)
      if h.isEmpty || seen.contains(h) { continue }
      seen.insert(h)
      out.append(h)
    }
    return out
  }

  private func formatCameraLensCue(fovDeg: Double, navigation: String, bookmarkName: String) -> String {
    let nav = navigation.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let isWalk = nav == "walkthrough" || nav == "fly"
    let fov = (fovDeg.isFinite && fovDeg >= 10.0 && fovDeg <= 130.0) ? fovDeg : (isWalk ? 70.0 : 30.0)
    let lens: String
    if fov <= 45.0 {
      let mm = Int((24.0 / (2.0 * tan(fov * Double.pi / 360.0))).rounded())
      lens = "~\(mm)mm architectural"
    } else if fov >= 60.0 {
      let mm = max(16, min(28, Int((36.0 / (2.0 * tan(fov * Double.pi / 360.0))).rounded())))
      lens = "~\(mm)mm wide interior"
    } else {
      let mm = Int((24.0 / (2.0 * tan(fov * Double.pi / 360.0))).rounded())
      lens = "~\(mm)mm standard"
    }
    let viewMode = isWalk ? "eye-level walkthrough" : "orbit overview"
    let bm = bookmarkName.trimmingCharacters(in: .whitespacesAndNewlines)
    let base = "\(viewMode), \(Int(fov.rounded()))° FOV (\(lens))"
    return bm.isEmpty ? base : "\(base), active view: \"\(bm)\""
  }

  private func buildPhotorealScenePrompt(
    title: String,
    subtitle: String,
    fovDeg: Double,
    navigation: String,
    bookmarkName: String,
    hasSolar: Bool,
    solarDate: String,
    timeOfDay: Double,
    solarLatitude: Double,
    solarLongitude: Double,
    solarTz: Double,
    mood: String,
    visibleNames: [String]
  ) -> String {
    var lines = [photorealGeometryLock, ""]
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanSub = subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
    if !cleanTitle.isEmpty && cleanTitle.lowercased() != "three-live studio" {
      lines.append("Subject: \(cleanSub.isEmpty ? cleanTitle : "\(cleanTitle) (\(cleanSub))").")
    }
    lines.append("Camera: \(formatCameraLensCue(fovDeg: fovDeg, navigation: navigation, bookmarkName: bookmarkName)).")
    lines.append(
      "Lighting: \(formatSolarLightingCue(hasSolar: hasSolar, solarDate: solarDate, timeOfDay: timeOfDay, solarLatitude: solarLatitude, solarLongitude: solarLongitude, solarTz: solarTz, mood: mood))."
    )
    let cues = dedupeSceneCues(visibleNames, maxCount: 20)
    if !cues.isEmpty {
      lines.append("Visible elements & materials: \(cues.joined(separator: ", ")).")
    }
    lines.append(
      "Keep window glazing, mullions, trims, proportions, and sightlines strictly faithful to the source render "
        + "while upgrading surface micro-texture, global illumination, soft contact shadows, glass reflections, and foliage realism."
    )
    return lines.joined(separator: "\n")
  }

  private func appendPhotoPromptTweak(_ basePrompt: String, _ tweak: String) -> String {
    let base = basePrompt.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanTweak = tweak.trimmingCharacters(in: .whitespacesAndNewlines)
    if cleanTweak.isEmpty { return base }
    return base.isEmpty ? "USER TWEAKS:\n\(cleanTweak)" : "\(base)\n\nUSER TWEAKS:\n\(cleanTweak)"
  }

  private func formatPhotoFilename(_ sceneTitle: String, variant: String) -> String {
    let raw = sceneTitle.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let slugRaw = raw.replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
      .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    let slug = slugRaw.isEmpty ? "scene" : String(slugRaw.prefix(48))
    let c = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: Date())
    let stamp = String(
      format: "%04d%02d%02d_%02d%02d",
      locale: posixLocale,
      c.year ?? 2026,
      c.month ?? 1,
      c.day ?? 1,
      c.hour ?? 0,
      c.minute ?? 0
    )
    let suffix: String
    switch variant.lowercased() {
    case "photoreal": suffix = "_photoreal"
    case "cycles": suffix = "_cycles"
    default: suffix = ""
    }
    return "\(slug)_\(stamp)\(suffix).png"
  }

  private func normalizePhotoOrientation(_ raw: String, viewportWidth: Double, viewportHeight: Double) -> String {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s == "portrait" || s == "3:4" { return "portrait" }
    if s == "landscape" || s == "4:3" { return "landscape" }
    let vw = viewportWidth > 0 ? viewportWidth : 390.0
    let vh = viewportHeight > 0 ? viewportHeight : 844.0
    return vh > vw ? "portrait" : "landscape"
  }

  private func openAutoFrameBackendModal(_ store: StateStore) {
    let connected = readBool(store, "bridgeConnected", false)
    let bridgeActive = isBridgeProjectActive(store)
    let tab = (connected && bridgeActive) ? "bridge" : "direct"
    let notice: String
    if connected && bridgeActive {
      notice = "Auto-frame needs a vision backend. Restart your bridge with --frame-cmd, or switch to Direct API to add a key."
    } else if connected {
      notice = "Auto-frame uses Direct API on local or demo scenes. Add a key below, or reopen your bridge project."
    } else {
      notice = "Auto-frame needs a vision backend. Add a Direct API key below, or connect a bridge started with --frame-cmd."
    }
    store.setState(key: "photoSettingsOpen", value: "false")
    store.setState(key: "bridgeSetupOpen", value: "false")
    store.setState(key: "backendModalTab", value: tab)
    store.setState(key: "backendModalNotice", value: notice)
    store.setState(key: "backendModalContext", value: "auto-frame")
    store.setState(key: "backendModalOpen", value: "true")
    updateBackendStatus(store)
  }

  private func startPhotoCapture(_ box: StoreBox, orientationOverride: String?, openOverlay: Bool = true) {
    postState(box) { [self] s in
      guard readBool(s, "hasModel", false) else {
        showToast(box, "Open a model before capturing a photo")
        return
      }
      let vp = currentViewportPointsOnMain()
      let orient = normalizePhotoOrientation(
        orientationOverride ?? readStr(s, "photoOrientation", ""),
        viewportWidth: vp.width,
        viewportHeight: vp.height
      )
      startPhotoCaptureOnMain(s, orientation: orient, openOverlay: openOverlay)
    }
  }

  private func startPhotoCaptureOnMain(_ s: StateStore, orientation orient: String, openOverlay: Bool = true) {
    let targetW = orient == "portrait" ? 1440 : 1920
    let targetH = orient == "portrait" ? 1920 : 1440
    lock.withLock {
      photoCaptureGen += 1
      photoRenderGen += 1
      pendingPhotoOrientation = orient
      photoRealBytes = nil
    }
    let nextRev = nextPhotoCaptureRev(s)
    updateBackendStatus(s)
    syncPhotoStageLayoutOnMain(s, photoWidth: targetW, photoHeight: targetH)
    if openOverlay { s.setState(key: "photoOpen", value: "true") }
    s.setState(key: "photoBusy", value: "true")
    s.setState(key: "photoRendering", value: "false")
    s.setState(key: "photoError", value: "")
    s.setState(key: "photoTweak", value: "")
    s.setState(key: "photoViewMode", value: "3d")
    s.setState(key: "photoSplitPct", value: "50")
    lock.withLock { lastCapturedFovDeg = .nan }
    s.setState(key: "photoRealDataUrl", value: "")
    s.setState(key: "photoRenderSource", value: "")
    s.setState(key: "photoPendingSource", value: "")
    s.setState(key: "photoErrorSource", value: "")
    s.setState(key: "photoOrientation", value: orient)
    s.setState(key: "photoWidth", value: String(targetW))
    s.setState(key: "photoHeight", value: String(targetH))
    s.setState(key: "photoCanNativeShare", value: "true")
    s.setState(key: "photoCaptureOptions", value: "{\"scale\":2,\"maxDimension\":2048}")
    s.setState(key: "photoCaptureRevision", value: String(nextRev))
  }

  private func computeCenterCropRect(srcWidth: Int, srcHeight: Int, targetAspect: Double) -> (x: Int, y: Int, width: Int, height: Int) {
    let sw = max(1, srcWidth)
    let sh = max(1, srcHeight)
    let srcAspect = Double(sw) / Double(sh)
    var cw = sw
    var ch = sh
    if srcAspect > targetAspect {
      cw = max(1, min(sw, Int((Double(sh) * targetAspect).rounded())))
    } else if srcAspect < targetAspect {
      ch = max(1, min(sh, Int((Double(sw) / targetAspect).rounded())))
    }
    if cw > 2 && cw % 2 == 1 { cw -= 1 }
    if ch > 2 && ch % 2 == 1 { ch -= 1 }
    let x = max(0, (sw - cw) / 2)
    let y = max(0, (sh - ch) / 2)
    return (x, y, cw, ch)
  }

  private func cropPngToAspect(_ data: Data, targetAspect: Double) -> Data? {
    guard targetAspect > 0 else { return nil }
    #if canImport(UIKit)
      guard let image = UIImage(data: data) else { return nil }
      let sw = Int((image.size.width * image.scale).rounded())
      let sh = Int((image.size.height * image.scale).rounded())
      let rect = computeCenterCropRect(srcWidth: sw, srcHeight: sh, targetAspect: targetAspect)
      if rect.width == sw && rect.height == sh { return nil }
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1.0
      format.opaque = false
      let renderer = UIGraphicsImageRenderer(size: CGSize(width: rect.width, height: rect.height), format: format)
      return renderer.pngData { _ in
        image.draw(in: CGRect(x: -rect.x, y: -rect.y, width: sw, height: sh))
      }
    #elseif canImport(AppKit)
      guard let image = NSImage(data: data),
        let tiff = image.tiffRepresentation,
        let rep = NSBitmapImageRep(data: tiff)
      else { return nil }
      let sw = rep.pixelsWide
      let sh = rep.pixelsHigh
      let rect = computeCenterCropRect(srcWidth: sw, srcHeight: sh, targetAspect: targetAspect)
      if rect.width == sw && rect.height == sh { return nil }
      guard let dstRep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: rect.width,
        pixelsHigh: rect.height,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
      ), let ctx = NSGraphicsContext(bitmapImageRep: dstRep) else { return nil }
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = ctx
      image.draw(
        in: NSRect(x: -rect.x, y: -rect.y, width: sw, height: sh),
        from: .zero,
        operation: .copy,
        fraction: 1.0
      )
      NSGraphicsContext.restoreGraphicsState()
      return dstRep.representation(using: .png, properties: [:])
    #else
      return nil
    #endif
  }

  private func processCapturedImage(
    _ data: Data,
    previewMaxEdge: Double = 1024,
    uploadMaxEdge: Double = 1600
  ) throws -> (width: Int, height: Int, previewPng: Data, uploadPng: Data) {
    #if canImport(UIKit)
      guard let image = UIImage(data: data) else {
        throw StudioError("Could not decode PNG image")
      }
      let pxW = Int((image.size.width * image.scale).rounded())
      let pxH = Int((image.size.height * image.scale).rounded())
      let previewPng = renderScaledPng(image: image, maxEdge: CGFloat(previewMaxEdge)) ?? data
      let uploadPng = renderScaledPng(image: image, maxEdge: CGFloat(uploadMaxEdge)) ?? data
      return (max(1, pxW), max(1, pxH), previewPng, uploadPng)
    #elseif canImport(AppKit)
      guard let image = NSImage(data: data),
        let tiff = image.tiffRepresentation,
        let rep = NSBitmapImageRep(data: tiff)
      else {
        throw StudioError("Could not decode PNG image")
      }
      let png = rep.representation(using: .png, properties: [:]) ?? data
      return (max(1, rep.pixelsWide), max(1, rep.pixelsHigh), png, png)
    #else
      return (1, 1, data, data)
    #endif
  }

  #if canImport(UIKit)
    private func renderScaledPng(image: UIImage, maxEdge: CGFloat) -> Data? {
      let srcW = max(1, image.size.width * image.scale)
      let srcH = max(1, image.size.height * image.scale)
      let largest = max(srcW, srcH)
      let factor = largest > maxEdge ? (maxEdge / largest) : 1.0
      let dstSize = CGSize(width: max(1, (srcW * factor).rounded()), height: max(1, (srcH * factor).rounded()))
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1.0
      format.opaque = false
      let renderer = UIGraphicsImageRenderer(size: dstSize, format: format)
      return renderer.pngData { _ in
        image.draw(in: CGRect(origin: .zero, size: dstSize))
      }
    }
  #endif

  private func resolveGeminiImageEndpoint(
    _ store: StateStore,
    modelOverride: String = "",
    allowDirectEndpoint: Bool = false
  ) -> String {
    let creds = resolvePhotoDirectCredentials(store, provider: "gemini")
    let rawModel = modelOverride.isEmpty ? creds.imageModel : modelOverride
    let model = rawModel.lowercased().hasPrefix("models/") ? String(rawModel.dropFirst(7)) : rawModel
    let encModel = encodePathSegment(model)
    let custom = allowDirectEndpoint ? readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines) : ""
    if let re = try? NSRegularExpression(pattern: ":generateContent(?:\\?|$)", options: [.caseInsensitive]),
      re.firstMatch(in: custom, range: NSRange(custom.startIndex..<custom.endIndex, in: custom)) != nil
    {
      if !modelOverride.isEmpty,
        let mRe = try? NSRegularExpression(pattern: "/models/[^/?:]+:generateContent", options: [.caseInsensitive])
      {
        return mRe.stringByReplacingMatches(
          in: custom,
          range: NSRange(custom.startIndex..<custom.endIndex, in: custom),
          withTemplate: NSRegularExpression.escapedTemplate(for: "/models/\(encModel):generateContent")
        )
      }
      return custom
    }
    if !custom.isEmpty, let u = URL(string: custom), let scheme = u.scheme, let host = u.host {
      let port = u.port.map { ":\($0)" } ?? ""
      var prefix = u.path
      while prefix.hasSuffix("/") { prefix.removeLast() }
      let pRange = NSRange(prefix.startIndex..<prefix.endIndex, in: prefix)
      if let v1Re = try? NSRegularExpression(pattern: "/v1beta(?:/|$)", options: [.caseInsensitive]),
        let m = v1Re.firstMatch(in: prefix, range: pRange),
        let r = Range(m.range, in: prefix)
      {
        prefix = String(prefix[..<r.lowerBound])
      } else if let oaRe = try? NSRegularExpression(pattern: "/openai(?:/|$)", options: [.caseInsensitive]),
        let m = oaRe.firstMatch(in: prefix, range: pRange),
        let r = Range(m.range, in: prefix)
      {
        prefix = String(prefix[..<r.lowerBound])
      } else if prefix.lowercased().hasSuffix("/chat/completions") {
        prefix = String(prefix.dropLast("/chat/completions".count))
      }
      return "\(scheme)://\(host)\(port)\(prefix)/v1beta/models/\(encModel):generateContent"
    }
    return "https://generativelanguage.googleapis.com/v1beta/models/\(encModel):generateContent"
  }

  private func resolveOpenAiImageEditEndpoint(_ store: StateStore, allowDirectEndpoint: Bool = false) -> String {
    let custom = allowDirectEndpoint ? readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines) : ""
    if custom.lowercased().contains("/images/edits") { return custom }
    if !custom.isEmpty, let u = URL(string: custom), let scheme = u.scheme, let host = u.host {
      let port = u.port.map { ":\($0)" } ?? ""
      return "\(scheme)://\(host)\(port)/v1/images/edits"
    }
    return "https://api.openai.com/v1/images/edits"
  }

  private func callDirectGeminiPhotoreal(
    _ store: StateStore,
    uploadB64: String,
    fullPrompt: String
  ) async throws -> Data {
    let creds = resolvePhotoDirectCredentials(store, provider: "gemini")
    let key = creds.apiKey
    guard !key.isEmpty else { throw StudioError("Gemini API key required") }
    let url = resolveGeminiImageEndpoint(
      store,
      modelOverride: creds.imageModel,
      allowDirectEndpoint: creds.allowDirectEndpoint
    )
    guard isAllowedDirectEndpoint(url) else { throw StudioError("Endpoint must be https:// or http://localhost") }
    let payload: [String: Any] = [
      "contents": [
        [
          "parts": [
            ["text": fullPrompt],
            ["inlineData": ["mimeType": "image/png", "data": uploadB64]],
          ]
        ]
      ],
      "generationConfig": [
        "responseModalities": ["IMAGE", "TEXT"]
      ],
    ]
    let body = try JSONSerialization.data(withJSONObject: payload)
    let (code, text) = try await httpRequest(
      method: "POST",
      urlStr: url,
      headers: ["Content-Type": "application/json", "x-goog-api-key": key],
      body: body
    )
    let json = parseJsonObject(text)
    guard (200..<300).contains(code) else {
      let errMsg = jsonString((json?["error"] as? [String: Any])?["message"], String(text.prefix(240)))
      throw StudioError("Gemini HTTP \(code): \(errMsg)")
    }
    if let candidates = json?["candidates"] as? [[String: Any]] {
      for cand in candidates {
        if let content = cand["content"] as? [String: Any],
          let parts = content["parts"] as? [[String: Any]]
        {
          for part in parts {
            let inline = (part["inlineData"] as? [String: Any]) ?? (part["inline_data"] as? [String: Any])
            if let b64 = inline?["data"] as? String, let decoded = Data(base64Encoded: b64) {
              return decoded
            }
          }
        }
      }
    }
    throw StudioError("Gemini returned no image data")
  }

  private func callDirectOpenAiPhotoreal(
    _ store: StateStore,
    uploadB64: String,
    fullPrompt: String
  ) async throws -> Data {
    let creds = resolvePhotoDirectCredentials(store, provider: "openai")
    let key = creds.apiKey
    guard !key.isEmpty else { throw StudioError("OpenAI API key required") }
    let url = resolveOpenAiImageEditEndpoint(store, allowDirectEndpoint: creds.allowDirectEndpoint)
    guard isAllowedDirectEndpoint(url) else { throw StudioError("Endpoint must be https:// or http://localhost") }
    let model = creds.imageModel
    guard let imageBytes = Data(base64Encoded: uploadB64) else {
      throw StudioError("Invalid base64 capture")
    }
    let boundary = "----ThreeLivePhoto\(Int(Date().timeIntervalSince1970 * 1000))"
    var body = Data()
    func appendField(_ name: String, _ value: String) {
      body.append(Data("--\(boundary)\r\n".utf8))
      body.append(Data("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n".utf8))
      body.append(Data("\(value)\r\n".utf8))
    }
    appendField("model", model)
    appendField("prompt", fullPrompt)
    body.append(Data("--\(boundary)\r\n".utf8))
    body.append(Data("Content-Disposition: form-data; name=\"image\"; filename=\"scene.png\"\r\n".utf8))
    body.append(Data("Content-Type: image/png\r\n\r\n".utf8))
    body.append(imageBytes)
    body.append(Data("\r\n--\(boundary)--\r\n".utf8))
    let (code, text) = try await httpRequest(
      method: "POST",
      urlStr: url,
      headers: [
        "Authorization": "Bearer \(key)",
        "Content-Type": "multipart/form-data; boundary=\(boundary)",
      ],
      body: body
    )
    let json = parseJsonObject(text)
    guard (200..<300).contains(code) else {
      let errMsg = jsonString((json?["error"] as? [String: Any])?["message"], String(text.prefix(240)))
      throw StudioError("OpenAI HTTP \(code): \(errMsg)")
    }
    if let dataArr = json?["data"] as? [[String: Any]], let first = dataArr.first {
      if let b64 = first["b64_json"] as? String, let decoded = Data(base64Encoded: b64) {
        return decoded
      }
      if let imgUrlStr = first["url"] as? String, let imgUrl = URL(string: imgUrlStr) {
        let (imgData, resp) = try await httpSession.data(from: imgUrl)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
          throw StudioError("Failed to fetch output image: HTTP \(status)")
        }
        return imgData
      }
    }
    throw StudioError("OpenAI returned no image data")
  }

  private func savePhotoToLibraryOrFiles(_ box: StoreBox, filename: String, pngBytes: Data) async {
    #if os(iOS) && canImport(Photos)
      let hasUsageDesc = Bundle.main.object(forInfoDictionaryKey: "NSPhotoLibraryAddUsageDescription") != nil
      if hasUsageDesc {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        if status == .authorized || status == .limited {
          do {
            try await PHPhotoLibrary.shared().performChanges {
              let req = PHAssetCreationRequest.forAsset()
              let opts = PHAssetResourceCreationOptions()
              opts.originalFilename = filename
              req.addResource(with: .photo, data: pngBytes, options: opts)
            }
            showToast(box, "Saved \(filename) to Photos")
            return
          } catch {
            // Fall through to Files fallback.
          }
        }
      }
    #endif
    do {
      let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
        ?? FileManager.default.temporaryDirectory
      let folder = docs.appendingPathComponent("Three-Live Studio", isDirectory: true)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let dest = folder.appendingPathComponent(filename)
      try pngBytes.write(to: dest, options: .atomic)
      showToast(box, "Saved \(filename) to Files")
    } catch {
      showToast(box, "Save failed: \(error.localizedDescription)")
    }
  }

  private func readDemoSource(_ preset: DemoScene) async -> String? {
    let nsFile = preset.file as NSString
    if let url = Bundle.main.url(
      forResource: nsFile.deletingPathExtension,
      withExtension: nsFile.pathExtension,
      subdirectory: "scenes"),
      let data = try? Data(contentsOf: url)
    {
      return String(decoding: data, as: UTF8.self)
    }
    let urlStr = publicScenesBaseUrl + encodePathSegment(preset.file)
    if let (status, body) = try? await httpRequest(method: "GET", urlStr: urlStr),
      (200..<300).contains(status)
    {
      return body
    }
    return nil
  }

  private func pickPrimaryJsName(_ store: StateStore, names: [String]) -> String? {
    guard !names.isEmpty else { return nil }
    let cur = (readStr(store, "entryFile", "") as NSString).lastPathComponent.lowercased()
    if !cur.isEmpty, let hit = names.first(where: { $0.lowercased() == cur }) { return hit }
    for pref in ["scene.js", "index.js", "main.js", "scene.mjs", "index.mjs"] {
      if let hit = names.first(where: { $0.lowercased() == pref }) { return hit }
    }
    return names[0]
  }

  private func deriveSidecarUrl(_ modelUrl: String) -> String? {
    let trimmed = modelUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, var comps = URLComponents(string: trimmed) else { return nil }
    let scheme = comps.scheme?.lowercased() ?? ""
    guard scheme == "http" || scheme == "https" else { return nil }
    let p = comps.percentEncodedPath
    let lower = p.lowercased()
    let suffixes = [".gltf", ".glb", ".mjs", ".js"]
    guard let matched = suffixes.first(where: { lower.hasSuffix($0) }) else { return nil }
    let stemEnd = p.index(p.endIndex, offsetBy: -matched.count)
    let stem = String(p[..<stemEnd])
    let lastSeg = stem.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? ""
    guard !lastSeg.isEmpty else { return nil }
    comps.percentEncodedPath = stem + ".studio.json"
    comps.percentEncodedQuery = nil
    comps.percentEncodedFragment = nil
    return comps.string
  }

  private func sidecarFiniteNumber(_ any: Any?) -> Double? {
    guard let n = any as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    let d = n.doubleValue
    return d.isFinite ? d : nil
  }

  private func sanitizeSidecarConfig(_ raw: [String: Any]?) -> [String: Any]? {
    guard let raw else { return nil }
    let forbidden: Set<String> = ["__proto__", "constructor", "prototype"]
    var out: [String: Any] = [:]
    if let t = (raw["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
      out["title"] = String(t.prefix(120))
    }
    if let s = (raw["subtitle"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
      out["subtitle"] = String(s.prefix(200))
    }
    if let rawCam = raw["camera"] as? [String: Any] {
      var cam: [String: String] = [:]
      for k in ["orbit", "target", "fieldOfView", "minFieldOfView", "maxFieldOfView", "minOrbit", "maxOrbit"] where !forbidden.contains(k) {
        if let v = (rawCam[k] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty {
          cam[k] = v
        }
      }
      if !cam.isEmpty { out["camera"] = cam }
    }
    if let rawViewer = raw["viewer"] as? [String: Any] {
      var viewer: [String: Any] = [:]
      let allowedAttrKeys = [
        "shadowMaps", "shadowIntensity", "shadowSoftness", "shadowMapSize",
        "ambientOcclusion", "ambientOcclusionIntensity", "ambientOcclusionRadius", "ambientOcclusionQuality",
        "screenSpaceContactShadows", "screenSpaceContactShadowDistance", "screenSpaceContactShadowIntensity",
        "bloomThreshold", "bloomRadius", "exposureMin", "exposureMax", "exposureSpeed", "daylightLamps", "sky", "skyClouds", "iblNeutrality",
        "fog", "mood", "quality", "maxActiveLocalLights", "maxLocalShadowLights",
        "autoOpenDoors", "dragLook", "hoverRing", "collision", "collisionMaxMeshTris",
        "interactDistance", "minFieldOfView", "maxFieldOfView",
      ]
      for k in allowedAttrKeys where !forbidden.contains(k) {
        guard let v = rawViewer[k] else { continue }
        if k == "exposureMin" || k == "exposureMax" || k == "exposureSpeed" {
          if let bv = sidecarFiniteNumber(v), bv > 0 { viewer[k] = bv }
          continue
        }
        if let str = v as? String {
          let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
          if !trimmed.isEmpty { viewer[k] = trimmed }
        } else if let n = v as? NSNumber {
          if CFGetTypeID(n) == CFBooleanGetTypeID() {
            viewer[k] = n.boolValue
          } else if n.doubleValue.isFinite {
            viewer[k] = n.doubleValue
          }
        }
      }
      if let r = (rawViewer["renderer"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
         r == "webgl2" || r == "webgpu" || r == "auto" {
        viewer["renderer"] = r
      }
      if let n = rawViewer["autoplay"] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() {
        viewer["autoplay"] = n.boolValue
      }
      if let exp = sidecarFiniteNumber(rawViewer["exposure"]) {
        viewer["exposure"] = max(0.0, exp)
      } else if let expStr = rawViewer["exposure"] as? String,
                expStr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "auto" {
        viewer["exposure"] = "auto"
      }
      if let tm = (rawViewer["toneMapping"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !tm.isEmpty {
        viewer["toneMapping"] = tm
      }
      if let bloom = sidecarFiniteNumber(rawViewer["bloom"]) {
        viewer["bloom"] = bloom
      }
      if let rawSolar = rawViewer["solar"] as? [String: Any] {
        var solar: [String: Double] = [:]
        for sk in ["latitude", "longitude", "northYawDeg"] where !forbidden.contains(sk) {
          if let sv = sidecarFiniteNumber(rawSolar[sk]) {
            solar[sk] = sv
          }
        }
        if !solar.isEmpty { viewer["solar"] = solar }
      }
      if !viewer.isEmpty { out["viewer"] = viewer }
    }
    return out.isEmpty ? nil : out
  }

  private func fetchModelSidecarConfig(_ modelUrl: String, explicitConfigUrl: String? = nil) async -> [String: Any]? {
    let explicit = explicitConfigUrl?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let resolvedSidecarUrl: String?
    if !explicit.isEmpty {
      guard let u = URL(string: explicit), u.path.lowercased().hasSuffix(".json") else { return nil }
      resolvedSidecarUrl = explicit
    } else {
      resolvedSidecarUrl = deriveSidecarUrl(modelUrl)
    }
    guard let sidecarUrlStr = resolvedSidecarUrl,
          let url = URL(string: sidecarUrlStr),
          let scheme = url.scheme?.lowercased(),
          scheme == "https" || (scheme == "http" && isLoopbackUrl(sidecarUrlStr))
    else { return nil }
    let maxBytes = 64 * 1024
    var req = URLRequest(url: url)
    req.httpMethod = "GET"
    req.timeoutInterval = 8.0
    req.cachePolicy = isLoopbackUrl(sidecarUrlStr) ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy
    req.httpShouldHandleCookies = false
    do {
      let (data, response) = try await httpSession.data(for: req)
      guard let http = response as? HTTPURLResponse,
            (200..<300).contains(http.statusCode),
            http.expectedContentLength <= Int64(maxBytes),
            data.count <= maxBytes
      else { return nil }
      let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any]
      return sanitizeSidecarConfig(obj)
    } catch {
      return nil
    }
  }

  private func resolveDefaultFovBounds(cam: [String: Any]?, viewer: [String: Any]?) -> (String, String) {
    func pick(_ key: String) -> String {
      let fromCam = jsonString(cam?[key]).trimmingCharacters(in: .whitespacesAndNewlines)
      if !fromCam.isEmpty { return fromCam }
      guard let raw = viewer?[key] else { return "" }
      if let s = raw as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
      if let n = sidecarFiniteNumber(raw) { return String(n) }
      return ""
    }
    return (pick("minFieldOfView"), pick("maxFieldOfView"))
  }

  private func sanitizeSceneThreeLiveToSidecar(_ raw: [String: Any]?) -> [String: Any]? {
    guard let raw else { return nil }
    var adapted: [String: Any] = [:]
    if let t = raw["title"] { adapted["title"] = t }
    if let s = raw["subtitle"] { adapted["subtitle"] = s }
    if let v = raw["viewer"] { adapted["viewer"] = v }
    if let co = raw["cameraOptions"] as? [String: Any] {
      var cam: [String: Any] = [:]
      if let v = co["cameraOrbit"] { cam["orbit"] = v }
      if let v = co["cameraTarget"] { cam["target"] = v }
      if let v = co["fieldOfView"] { cam["fieldOfView"] = v }
      if let v = co["minFieldOfView"] { cam["minFieldOfView"] = v }
      if let v = co["maxFieldOfView"] { cam["maxFieldOfView"] = v }
      if let v = co["minCameraOrbit"] { cam["minOrbit"] = v }
      if let v = co["maxCameraOrbit"] { cam["maxOrbit"] = v }
      adapted["camera"] = cam
    }
    return sanitizeSidecarConfig(adapted)
  }

  private func mergeSidecarOverGlbDefaults(_ glbDefaults: [String: Any]?, _ sidecar: [String: Any]?) -> [String: Any]? {
    guard let glbDefaults else { return sidecar }
    guard let sidecar else { return glbDefaults }
    var merged = glbDefaults
    if let t = sidecar["title"] { merged["title"] = t }
    if let s = sidecar["subtitle"] { merged["subtitle"] = s }
    if let sCam = sidecar["camera"] as? [String: String] {
      var gCam = (merged["camera"] as? [String: String]) ?? [:]
      for (k, v) in sCam { gCam[k] = v }
      merged["camera"] = gCam
    }
    if let sViewer = sidecar["viewer"] as? [String: Any] {
      var gViewer = (merged["viewer"] as? [String: Any]) ?? [:]
      for (k, v) in sViewer { gViewer[k] = v }
      merged["viewer"] = gViewer
    }
    return merged.isEmpty ? nil : merged
  }

  private func readGlbUInt32LE(_ data: Data, _ offset: Int) -> Int {
    guard offset >= 0, offset + 4 <= data.count else { return 0 }
    return Int(data[offset])
      | (Int(data[offset + 1]) << 8)
      | (Int(data[offset + 2]) << 16)
      | (Int(data[offset + 3]) << 24)
  }

  private func parseGlbThreeLiveFromHeaderData(_ data: Data) -> [String: Any]? {
    guard data.count >= 20 else { return nil }
    let magic = readGlbUInt32LE(data, 0)
    let chunkLen = readGlbUInt32LE(data, 12)
    let chunkType = readGlbUInt32LE(data, 16)
    let maxJsonBytes = 4 * 1024 * 1024
    guard magic == 0x46546C67, chunkType == 0x4E4F534A,
          chunkLen > 0, chunkLen <= maxJsonBytes,
          20 + chunkLen <= data.count
    else { return nil }
    let jsonData = data.subdata(in: 20..<(20 + chunkLen))
    guard let root = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any],
          let scenes = root["scenes"] as? [[String: Any]], !scenes.isEmpty
    else { return nil }
    let rawIdx = (root["scene"] as? Int) ?? 0
    let idx = (rawIdx >= 0 && rawIdx < scenes.count) ? rawIdx : 0
    guard let extras = scenes[idx]["extras"] as? [String: Any],
          let tl = extras["threeLive"] as? [String: Any]
    else { return nil }
    return sanitizeSceneThreeLiveToSidecar(tl)
  }

  private func readGlbThreeLiveFromFileUri(_ uriStr: String) -> [String: Any]? {
    guard let url = URL(string: uriStr), url.isFileURL else { return nil }
    guard let fh = try? FileHandle(forReadingFrom: url) else { return nil }
    defer { try? fh.close() }
    guard let header = try? fh.read(upToCount: 20), header.count == 20 else { return nil }
    let magic = readGlbUInt32LE(header, 0)
    let chunkLen = readGlbUInt32LE(header, 12)
    let chunkType = readGlbUInt32LE(header, 16)
    let maxJsonBytes = 4 * 1024 * 1024
    guard magic == 0x46546C67, chunkType == 0x4E4F534A, chunkLen > 0, chunkLen <= maxJsonBytes else {
      return nil
    }
    guard let body = try? fh.read(upToCount: chunkLen), body.count == chunkLen else { return nil }
    var combined = header
    combined.append(body)
    return parseGlbThreeLiveFromHeaderData(combined)
  }

  private func readGlbThreeLiveFromUrl(_ urlStr: String) async -> [String: Any]? {
    guard let url = URL(string: urlStr),
          let scheme = url.scheme?.lowercased(),
          scheme == "https" || (scheme == "http" && isLoopbackUrl(urlStr))
    else { return nil }
    let maxJsonBytes = 4 * 1024 * 1024
    let initialEnd = 262_143
    func fetchRange(_ endByte: Int) async -> Data? {
      var req = URLRequest(url: url)
      req.httpMethod = "GET"
      req.timeoutInterval = 8.0
      req.cachePolicy = isLoopbackUrl(urlStr) ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy
      req.httpShouldHandleCookies = false
      req.setValue("bytes=0-\(endByte)", forHTTPHeaderField: "Range")
      guard let (data, response) = try? await httpSession.data(for: req),
            let http = response as? HTTPURLResponse,
            http.statusCode == 206 || (http.statusCode == 200 && data.count <= 20 + maxJsonBytes)
      else { return nil }
      return data
    }
    guard let first = await fetchRange(initialEnd), first.count >= 20 else { return nil }
    if let parsed = parseGlbThreeLiveFromHeaderData(first) { return parsed }
    let magic = readGlbUInt32LE(first, 0)
    let chunkLen = readGlbUInt32LE(first, 12)
    let chunkType = readGlbUInt32LE(first, 16)
    guard magic == 0x46546C67, chunkType == 0x4E4F534A,
          chunkLen > first.count - 20, chunkLen <= maxJsonBytes
    else { return nil }
    guard let full = await fetchRange(20 + chunkLen - 1) else { return nil }
    return parseGlbThreeLiveFromHeaderData(full)
  }

  private func applySidecarState(_ s: StateStore, sidecar: [String: Any]?) {
    guard let sidecar else { return }
    let scTitle = jsonString(sidecar["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
    if !scTitle.isEmpty { s.setState(key: "title", value: scTitle) }
    let scSub = jsonString(sidecar["subtitle"]).trimmingCharacters(in: .whitespacesAndNewlines)
    if !scSub.isEmpty { s.setState(key: "subtitle", value: scSub) }
    let cam = sidecar["camera"] as? [String: String]
    let viewer = sidecar["viewer"] as? [String: Any]
    let (minFov, maxFov) = resolveDefaultFovBounds(cam: cam, viewer: viewer)
    if !minFov.isEmpty {
      s.setState(key: "defaultMinFieldOfView", value: minFov)
      s.setState(key: "minFieldOfView", value: minFov)
    }
    if !maxFov.isEmpty {
      s.setState(key: "defaultMaxFieldOfView", value: maxFov)
      s.setState(key: "maxFieldOfView", value: maxFov)
    }
    if let cam {
      let orbit = cam["orbit"] ?? ""
      let target = cam["target"] ?? ""
      let fov = cam["fieldOfView"] ?? ""
      let minOrbit = cam["minOrbit"] ?? ""
      let maxOrbit = cam["maxOrbit"] ?? ""
      if !orbit.isEmpty {
        s.setState(key: "defaultCameraOrbit", value: orbit)
        s.setState(key: "pinnedCameraOrbit", value: orbit)
      }
      if !target.isEmpty {
        lock.withLock {
          sceneDefaultTarget = target
          lastCameraTarget = target
          lastWalkPitchDeg = .nan
        }
        s.setState(key: "defaultCameraTarget", value: target)
        s.setState(key: "pinnedCameraTarget", value: target)
      }
      if !fov.isEmpty {
        s.setState(key: "defaultFieldOfView", value: fov)
        s.setState(key: "fieldOfView", value: fov)
      }
      if !minOrbit.isEmpty { s.setState(key: "minCameraOrbit", value: minOrbit) }
      if !maxOrbit.isEmpty { s.setState(key: "maxCameraOrbit", value: maxOrbit) }
    }
    if let viewer {
      applyViewerExposure(s, viewer: viewer)
      let tm = jsonString(viewer["toneMapping"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if tm == "neutral" || tm == "aces" || tm == "agx" || tm == "reinhard" {
        s.setState(key: "viewToneMapping", value: tm)
      }
      if let bloom = sidecarFiniteNumber(viewer["bloom"]), bloom >= 0 {
        s.setState(key: "viewBloom", value: String(bloom))
        s.setState(key: "viewBloomLabel", value: String(format: "%.2f", locale: posixLocale, bloom))
      }
      let mood = jsonString(viewer["mood"]).trimmingCharacters(in: .whitespacesAndNewlines)
      if !mood.isEmpty {
        lock.withLock { lastViewerMood = mood }
        s.setState(key: "viewMood", value: mood)
      }
      applyViewerAmbientOcclusion(s, viewer: viewer)
      if let solar = viewer["solar"] as? [String: Double] {
        if let lat = solar["latitude"] {
          lock.withLock { lastViewerSolar = solar }
          s.setState(key: "solarLatitude", value: String(lat))
        }
        if let lon = solar["longitude"] { s.setState(key: "solarLongitude", value: String(lon)) }
        if let yaw = solar["northYawDeg"] { s.setState(key: "northYaw", value: String(yaw)) }
      }
    }
  }

  private func openLocalScriptFile(
    _ box: StoreBox, name: String, text: String, summary: String, silentLoading: Bool,
    sidecar: [String: Any]? = nil
  ) {
    lock.withLock {
      loadedDemoId = ""
      loadedDemoSource = ""
      activeModelConfigUrl = ""
      lastViewerMood = ""
      activeExplicitSidecar = sidecar
      activeSceneThreeLiveApplied = false
      scriptCompileStartedAt = Date().timeIntervalSince1970
    }
    resetLocalVersions(box, kind: "code", code: text, summary: summary)
    applySelection(box, selections: [])
    let title = (sidecar?["title"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      ?? stripExtension(name, suffixes: [".mjs", ".js"])
    let subtitle = (sidecar?["subtitle"] as? String) ?? ""
    let same = readStr(box.store, "inlineCode", "") == text
    postState(box) { [self] s in
      resetViewState(s)
      clearCameraState(s)
      s.setState(key: "viewMood", value: "")
      s.setState(key: "timeOfDayExpr", value: "")
      applySidecarState(s, sidecar: sidecar)
      s.setState(key: "modelUrl", value: "")
      s.setState(key: "inlineCode", value: same ? "" : text)
      s.setState(key: "entryFile", value: name)
      s.setState(key: "modelFile", value: "")
      s.setState(key: "modelBytesLabel", value: "")
      s.setState(key: "compileMsLabel", value: "")
      s.setState(key: "title", value: title)
      s.setState(key: "subtitle", value: subtitle)
      s.setState(key: "activeDemoId", value: "")
      s.setState(key: "hasModel", value: "true")
      s.setState(key: "files", value: "[]")
      s.setState(key: "refFiles", value: "[]")
      s.setState(key: "sourceFiles", value: "[]")
      s.setState(key: "exportsList", value: "[]")
      s.setState(key: "extraExportsList", value: "[]")
      s.setState(key: "primaryGlbExportUrl", value: "")
      s.setState(key: "primaryGlbSizeLabel", value: "")
      s.setState(key: "canShareLink", value: "true")
      s.setState(key: "explicitLayersFromBridge", value: "false")
      applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
      s.setState(key: "hasChecks", value: "false")
      s.setState(key: "checksSummary", value: "")
      s.setState(key: "checksItems", value: "[]")
      s.setState(key: "hasSolar", value: "false")
      s.setState(key: "hasWalkable", value: "false")
      s.setState(key: "hasBookmarks", value: "false")
      s.setState(key: "bookmarkNames", value: "[]")
      s.setState(key: "navigation", value: "orbit")
      s.setState(key: "activeBookmark", value: "")
      s.setState(key: "viewerBookmarkName", value: "")
      s.setState(key: "cameraLensShift", value: "0")
      s.setState(key: "hiddenMeshList", value: "[]")
      s.setState(key: "hiddenMeshesStr", value: "")
      if !silentLoading {
        s.setState(key: "isLoadingModel", value: "true")
        s.setState(key: "loadingLabel", value: "Compiling \(name)...")
      }
      updateBackendStatus(s)
    }
    if same {
      Task {
        try? await Task.sleep(nanoseconds: 16_000_000)
        self.postState(box) { s in s.setState(key: "inlineCode", value: text) }
      }
    }
  }

  private func openLocalModelFile(
    _ box: StoreBox, uriStr: String, name: String, sizeLabel: String, silentLoading: Bool,
    sidecar: [String: Any]? = nil, configUrl: String = ""
  ) {
    let trimmedCfg = configUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    lock.withLock {
      loadedDemoId = ""
      loadedDemoSource = ""
      activeModelConfigUrl = isShareableRemoteModelUrl(trimmedCfg) ? trimmedCfg : ""
      lastViewerMood = ""
      activeExplicitSidecar = sidecar
      activeSceneThreeLiveApplied = false
      scriptCompileStartedAt = 0
    }
    resetLocalVersions(box, kind: "patch", code: nil, summary: "Initial model")
    applySelection(box, selections: [])
    let effectiveSidecar: [String: Any]? = uriStr.lowercased().hasPrefix("file://")
      ? mergeSidecarOverGlbDefaults(readGlbThreeLiveFromFileUri(uriStr), sidecar)
      : sidecar
    let title = (effectiveSidecar?["title"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      ?? stripExtension(name, suffixes: [".gltf", ".glb"])
    let subtitle = (effectiveSidecar?["subtitle"] as? String) ?? ""
    postState(box) { [self] s in
      resetViewState(s)
      clearCameraState(s)
      s.setState(key: "viewMood", value: "")
      s.setState(key: "timeOfDayExpr", value: "")
      applySidecarState(s, sidecar: effectiveSidecar)
      s.setState(key: "inlineCode", value: "")
      s.setState(key: "modelUrl", value: uriStr)
      s.setState(key: "entryFile", value: "")
      s.setState(key: "modelFile", value: name)
      s.setState(key: "modelBytesLabel", value: sizeLabel)
      s.setState(key: "compileMsLabel", value: "")
      s.setState(key: "title", value: title)
      s.setState(key: "subtitle", value: subtitle)
      s.setState(key: "activeDemoId", value: "")
      s.setState(key: "hasModel", value: "true")
      s.setState(key: "files", value: "[]")
      s.setState(key: "refFiles", value: "[]")
      s.setState(key: "sourceFiles", value: "[]")
      s.setState(key: "exportsList", value: "[]")
      s.setState(key: "extraExportsList", value: "[]")
      s.setState(key: "primaryGlbExportUrl", value: "")
      s.setState(key: "primaryGlbSizeLabel", value: sizeLabel)
      s.setState(key: "canShareLink", value: isShareableRemoteModelUrl(uriStr) ? "true" : "false")
      s.setState(key: "explicitLayersFromBridge", value: "false")
      applyLayerState(s, layers: [], hidden: [], solo: "", filter: "")
      s.setState(key: "hasChecks", value: "false")
      s.setState(key: "checksSummary", value: "")
      s.setState(key: "checksItems", value: "[]")
      s.setState(key: "hasSolar", value: "false")
      s.setState(key: "hasWalkable", value: "false")
      s.setState(key: "hasBookmarks", value: "false")
      s.setState(key: "bookmarkNames", value: "[]")
      s.setState(key: "navigation", value: "orbit")
      s.setState(key: "activeBookmark", value: "")
      s.setState(key: "viewerBookmarkName", value: "")
      s.setState(key: "cameraLensShift", value: "0")
      s.setState(key: "hiddenMeshList", value: "[]")
      s.setState(key: "hiddenMeshesStr", value: "")
      if !silentLoading {
        s.setState(key: "isLoadingModel", value: "true")
        s.setState(key: "loadingLabel", value: "Loading \(name)...")
      }
      updateBackendStatus(s)
    }
  }

  private func isCreateOpenUsingBridge(_ store: StateStore) -> Bool {
    isBridgeProjectActive(store)
      && (readBool(store, "hasModel", false)
        || readStr(store, "reopenBridgeTitle", "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
  }

  private func handleCreateOpenPicked(_ box: StoreBox, items: [(name: String, uri: String)]) async {
    let wasEmpty = lock.withLock { createOpenEntries.isEmpty }
    if wasEmpty && items.count == 1 {
      let lower = items[0].name.lowercased()
      if lower.hasSuffix(".glb") || lower.hasSuffix(".js") || lower.hasSuffix(".mjs") {
        let useBridge = isCreateOpenUsingBridge(box.store)
        if await handlePickedItems(box, items: items, forceLocal: !useBridge) {
          postState(box) { s in s.setState(key: "createModalOpen", value: "false") }
        }
        return
      }
    }
    lock.withLock {
      for f in items {
        let name = f.name.isEmpty ? "file" : f.name
        let rec = QueuedCreateEntry(id: "co_\(createEntrySeq)", name: name, uri: f.uri, isPdf: false)
        createEntrySeq += 1
        if let idx = createOpenEntries.firstIndex(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }) {
          createOpenEntries[idx] = rec
        } else {
          createOpenEntries.append(rec)
        }
      }
    }
    syncCreateOpenUi(box)
  }

  private func syncCreateOpenUi(_ box: StoreBox) {
    let snapshot = lock.withLock { createOpenEntries }
    let models = snapshot.filter { let l = $0.name.lowercased(); return l.hasSuffix(".glb") || l.hasSuffix(".gltf") }
    let scripts = snapshot.filter { let l = $0.name.lowercased(); return l.hasSuffix(".js") || l.hasSuffix(".mjs") }
    let primaryName = models.last?.name ?? pickPrimaryJsName(box.store, names: scripts.map { $0.name })
    var arr: [[String: Any]] = []
    lock.withLock {
      for i in createOpenEntries.indices {
        createOpenEntries[i].isEntry = (primaryName != nil && createOpenEntries[i].name == primaryName && createOpenEntries.count > 1)
        let e = createOpenEntries[i]
        arr.append(["id": e.id, "name": e.name, "sizeLabel": "", "isEntry": e.isEntry])
      }
    }
    let notice: String
    if scripts.count > 1 && !isCreateOpenUsingBridge(box.store) {
      notice = "Single .js compiles locally; multi-file .js imports require a connected local Bridge."
    } else if models.isEmpty && scripts.isEmpty && !snapshot.isEmpty {
      notice = "Add a .glb, .gltf, or .js file as the scene entry."
    } else {
      notice = ""
    }
    let json = stringifyJson(arr)
    postState(box) { s in
      s.setState(key: "createQueuedFiles", value: json)
      s.setState(key: "createOpenNotice", value: notice)
    }
  }

  private func queueCreateMediaItems(_ box: StoreBox, items: [(name: String, uri: String)]) {
    let sized = items.map { ($0.name, $0.uri, queryPickedFileSizeBytes($0.uri)) }
    lock.withLock {
      for (rawName, uri, sz) in sized {
        let name = rawName.isEmpty ? "file" : rawName
        let rec = QueuedCreateEntry(id: "cm_\(createEntrySeq)", name: name, uri: uri, isPdf: name.lowercased().hasSuffix(".pdf"), sizeBytes: sz)
        createEntrySeq += 1
        if let idx = createMediaEntries.firstIndex(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }) {
          createMediaEntries[idx] = rec
        } else {
          createMediaEntries.append(rec)
        }
      }
    }
    syncCreateMediaUi(box)
  }

  private func syncCreateMediaUi(_ box: StoreBox) {
    let arr: [[String: Any]] = lock.withLock {
      createMediaEntries.map { [self] e in
        let szLabel = e.sizeBytes > 0 ? formatBytes(e.sizeBytes) : ""
        return ["id": e.id, "name": e.name, "sizeLabel": szLabel, "isPdf": e.isPdf]
      }
    }
    let json = stringifyJson(arr)
    postState(box) { [self] s in
      s.setState(key: "createMediaFiles", value: json)
      syncCreateMediaCapability(s)
    }
  }

  private func computeCreateMediaCapability(_ store: StateStore) -> (mode: String, hint: String, btnLabel: String, canSubmit: Bool) {
    let connected = readBool(store, "bridgeConnected", false)
    let agent = readStr(store, "bridgeAgent", "")
    let (hasAgentCap, count, hasPdf, totalBytes) = lock.withLock {
      (
        bridgeCapabilities.contains("coding-agent"),
        createMediaEntries.count,
        createMediaEntries.contains(where: { $0.isPdf }),
        createMediaEntries.reduce(Int64(0)) { $0 + $1.sizeBytes }
      )
    }
    let bridgeHasRunner = connected && (hasAgentCap || !agent.isEmpty)
    let mode = readStr(store, "backendMode", "bridge")
    let directReady = mode == "direct" && isDirectReady(store)
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    if bridgeHasRunner {
      return ("bridge", "", "Build 3D Scene", count > 0)
    }
    if directReady {
      if count == 0 {
        return (
          "direct-ok",
          "Direct API supports up to \(maxDirectMediaFiles) images or PDFs (pages rasterized automatically for OpenAI/custom) with \(directMediaVisualTurns) visual refinement passes. For full MCP + GLB audit builds, connect a local Bridge.",
          "Generate Draft",
          false
        )
      }
      if count > maxDirectMediaFiles {
        return (
          "direct-limit",
          "Direct API supports up to \(maxDirectMediaFiles) files at once (currently \(count)). Remove extra files or connect a local Bridge.",
          "Generate Draft",
          false
        )
      }
      if totalBytes > Int64(maxDirectMediaTotalBytes) {
        return (
          "direct-limit",
          "Direct API attachments exceed the 20 MB limit. Remove a file or connect a local Bridge.",
          "Generate Draft",
          false
        )
      }
      let hint =
        (hasPdf && provider != "gemini" && provider != "anthropic")
        ? "Uses Direct API (rasterizing up to \(maxDirectPdfPages) PDF pages per file + up to \(directMediaVisualTurns) visual refinement passes). For full MCP reconstruction, connect a local Bridge."
        : "Uses Direct API for a multi-pass draft (compile repair + up to \(directMediaVisualTurns) visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge."
      return ("direct-ok", hint, "Generate Draft", true)
    }
    return (
      "offline",
      "Connect a Direct API key (up to \(maxDirectMediaFiles) images/PDFs with visual refinement) or a local Bridge + AI runner (full MCP reconstruction).",
      "Build 3D Scene",
      false
    )
  }

  private func computeCreatePromptCapability(_ store: StateStore) -> (mode: String, hint: String, btnLabel: String, canSubmit: Bool) {
    let connected = readBool(store, "bridgeConnected", false)
    let agent = readStr(store, "bridgeAgent", "")
    let hasAgentCap = lock.withLock { bridgeCapabilities.contains("coding-agent") }
    let bridgeHasRunner = connected && (hasAgentCap || !agent.isEmpty)
    let mode = readStr(store, "backendMode", "bridge")
    let directReady = mode == "direct" && isDirectReady(store)
    if mode == "direct" && directReady {
      return (
        "direct-ok",
        "Uses Direct API for a multi-pass 3D build (compile repair + up to \(directMediaVisualTurns) visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge.",
        "Generate 3D Scene",
        true
      )
    }
    if mode != "offline" && bridgeHasRunner {
      return ("bridge", "", "Build 3D Scene", true)
    }
    return (
      "offline",
      "Connect a Direct API key (multi-pass text-to-3D with visual refinement) or a local Bridge + AI runner (full MCP + GLB builds).",
      "Generate 3D Scene",
      false
    )
  }

  private func syncCreateMediaCapability(_ store: StateStore) {
    let cap = computeCreateMediaCapability(store)
    store.setState(key: "createMediaMode", value: cap.mode)
    store.setState(key: "createMediaHint", value: cap.hint)
    store.setState(key: "createMediaBtnLabel", value: cap.btnLabel)
    store.setState(key: "createMediaCanSubmit", value: cap.canSubmit ? "true" : "false")
    let pCap = computeCreatePromptCapability(store)
    store.setState(key: "createPromptMode", value: pCap.mode)
    store.setState(key: "createPromptHint", value: pCap.hint)
    store.setState(key: "createPromptBtnLabel", value: pCap.btnLabel)
    store.setState(key: "createPromptCanSubmit", value: pCap.canSubmit ? "true" : "false")
  }

  private static let snapshotStateKeys: [String] = [
    "versions", "historyItems", "activeVersionId", "activeVersionLabel", "canUndo",
    "files", "refFiles", "sourceFiles", "exportsList", "extraExportsList",
    "primaryGlbExportUrl", "primaryGlbSizeLabel", "explicitLayersFromBridge",
    "layerNames", "hiddenLayerList", "hiddenLayersStr", "soloLayer", "layerFilter",
    "visibleLayerCount", "hiddenLayerCount", "layerRows", "layersOpen",
    "hasChecks", "checksSummary", "checksItems", "hasSolar", "hasWalkable",
    "hasBookmarks", "bookmarkNames", "navigation", "activeBookmark", "viewerBookmarkName",
    "cameraLensShift", "hiddenMeshList", "hiddenMeshesStr", "meshCount", "triCount",
  ]

  private func captureSceneSnapshot(_ store: StateStore) -> SceneSnapshot {
    let locked = lock.withLock {
      (
        loadedDemoId, loadedDemoSource, localOverrideSession,
        localVersions, localNextVersion, localPatchUndoDepth,
        activeLocalBaseCode, activeLocalPatchJsons, queuedReplayPatchJsons,
        activeBridgePendingPatchJsons, activeModelConfigUrl
      )
    }
    var savedState: [String: String] = [:]
    savedState.reserveCapacity(Self.snapshotStateKeys.count)
    for k in Self.snapshotStateKeys {
      savedState[k] = readStr(store, k, "")
    }
    return SceneSnapshot(
      hasModel: readBool(store, "hasModel", false),
      modelUrl: readStr(store, "modelUrl", ""),
      inlineCode: readStr(store, "inlineCode", ""),
      entryFile: readStr(store, "entryFile", ""),
      modelFile: readStr(store, "modelFile", ""),
      modelBytesLabel: readStr(store, "modelBytesLabel", "0 B"),
      title: readStr(store, "title", "Three-Live Studio"),
      subtitle: readStr(store, "subtitle", ""),
      activeDemoId: readStr(store, "activeDemoId", ""),
      canShareLink: readBool(store, "canShareLink", false),
      compileMsLabel: readStr(store, "compileMsLabel", ""),
      loadedDemoId: locked.0,
      loadedDemoSource: locked.1,
      modelConfigUrl: locked.10,
      localOverride: locked.2,
      savedLocalVersions: locked.3,
      savedLocalNextVersion: locked.4,
      savedLocalPatchUndoDepth: locked.5,
      savedActiveLocalBaseCode: locked.6,
      savedActiveLocalPatchJsons: locked.7,
      savedQueuedReplayPatchJsons: locked.8,
      savedActiveBridgePendingPatchJsons: locked.9,
      stateStrings: savedState
    )
  }

  private func restoreSceneSnapshot(_ s: StateStore, snap: SceneSnapshot) {
    lock.withLock {
      loadedDemoId = snap.loadedDemoId
      loadedDemoSource = snap.loadedDemoSource
      activeModelConfigUrl = snap.modelConfigUrl
      localOverrideSession = snap.localOverride
      activeSceneThreeLiveApplied = true
      localVersions = snap.savedLocalVersions
      localNextVersion = snap.savedLocalNextVersion
      localPatchUndoDepth = snap.savedLocalPatchUndoDepth
      activeLocalBaseCode = snap.savedActiveLocalBaseCode
      activeLocalPatchJsons = snap.savedActiveLocalPatchJsons
      queuedReplayPatchJsons = snap.savedQueuedReplayPatchJsons
      activeBridgePendingPatchJsons = snap.savedActiveBridgePendingPatchJsons
    }
    for (k, v) in snap.stateStrings {
      s.setState(key: k, value: v)
    }
    s.setState(key: "hasModel", value: snap.hasModel ? "true" : "false")
    s.setState(key: "modelUrl", value: snap.modelUrl)
    s.setState(key: "inlineCode", value: snap.inlineCode)
    s.setState(key: "entryFile", value: snap.entryFile)
    s.setState(key: "modelFile", value: snap.modelFile)
    s.setState(key: "modelBytesLabel", value: snap.modelBytesLabel)
    s.setState(key: "title", value: snap.title)
    s.setState(key: "subtitle", value: snap.subtitle)
    s.setState(key: "activeDemoId", value: snap.activeDemoId)
    s.setState(key: "canShareLink", value: snap.canShareLink ? "true" : "false")
    s.setState(key: "compileMsLabel", value: snap.compileMsLabel)
    s.setState(key: "isLoadingModel", value: "false")
    updateBackendStatus(s)
  }

  private func clearPendingCompile(
    expectedToken: Int = 0,
    onlyKind: String? = nil,
    reason: String? = "Cancelled"
  ) -> PendingCompile? {
    let prev = lock.withLock { () -> PendingCompile? in
      guard let cur = pendingCompile else { return nil }
      if expectedToken != 0 && cur.token != expectedToken { return nil }
      if let onlyKind, cur.kind != onlyKind { return nil }
      pendingCompile = nil
      return cur
    }
    if let prev {
      prev.timeoutTask?.cancel()
      prev.directMediaWaiter?.resume(returning: reason)
    }
    return prev
  }

  @discardableResult
  private func beginPendingCompile(
    _ box: StoreBox,
    kind: String,
    prev: SceneSnapshot,
    name: String,
    pushHistory: Bool,
    nextCode: String = "",
    waiter: CheckedContinuation<String?, Never>? = nil
  ) -> Int {
    let (token, displaced) = lock.withLock { () -> (Int, PendingCompile?) in
      pendingCompileSeq += 1
      let tok = pendingCompileSeq
      let timeout = Task {
        try? await Task.sleep(nanoseconds: 20_000_000_000)
        guard !Task.isCancelled else { return }
        self.handleSceneCompileError(box, message: "Timed out while loading \(name)", expectedToken: tok)
      }
      let old = pendingCompile
      pendingCompile = PendingCompile(
        kind: kind, prev: prev, name: name, pushHistory: pushHistory, nextCode: nextCode,
        timeoutTask: timeout, token: tok, directMediaWaiter: waiter
      )
      return (tok, old)
    }
    if let displaced {
      displaced.timeoutTask?.cancel()
      displaced.directMediaWaiter?.resume(returning: "Cancelled")
    }
    return token
  }

  private func completePendingCompileOnMain(_ box: StoreBox, store s: StateStore, elapsedLabel: String) {
    guard let pc = clearPendingCompile(reason: nil) else { return }
    if pc.kind == "paste" || pc.kind == "url" {
      s.setState(key: "createPasteBusy", value: "false")
      s.setState(key: "createUrlBusy", value: "false")
      s.setState(key: "createError", value: "")
      s.setState(key: "createModalOpen", value: "false")
      s.setState(key: "isLoadingModel", value: "false")
      let msg = pc.kind == "paste"
        ? "Compiled \(pc.name)" + (elapsedLabel.isEmpty ? "" : " in \(elapsedLabel)")
        : "Opened \(pc.name)"
      showToast(box, msg)
    } else if pc.kind == "script" {
      let baseName = (pc.name as NSString).lastPathComponent
      if pc.pushHistory && !pc.nextCode.isEmpty {
        pushLocalVersion(box, kind: "code", code: pc.nextCode, summary: "Edited \(baseName)")
      }
      s.setState(key: "scriptModalOriginal", value: pc.nextCode.isEmpty ? readStr(s, "scriptModalCode", "") : pc.nextCode)
      s.setState(key: "scriptModalDiskChanged", value: "false")
      s.setState(key: "scriptModalBusy", value: "false")
      s.setState(key: "scriptModalError", value: "")
      s.setState(key: "scriptModalOpen", value: "false")
      s.setState(key: "isLoadingModel", value: "false")
      showToast(box, "Recompiled \(baseName)" + (elapsedLabel.isEmpty ? "" : " in \(elapsedLabel)"))
    }
  }

  private func handleSceneCompileError(_ box: StoreBox, message: String, expectedToken: Int = 0) {
    let msg = message.isEmpty ? "Scene error" : message
    let pc = clearPendingCompile(expectedToken: expectedToken, reason: msg)
    if expectedToken != 0 && pc == nil { return }
    lock.withLock { scriptCompileStartedAt = 0 }
    if pc?.kind == "direct-media" { return }
    postState(box) { [self] s in
      if let pc {
        restoreSceneSnapshot(s, snap: pc.prev)
        if pc.kind == "paste" || pc.kind == "url" {
          s.setState(key: "createPasteBusy", value: "false")
          s.setState(key: "createUrlBusy", value: "false")
          s.setState(key: "createError", value: msg)
          s.setState(key: "createModalOpen", value: "true")
        } else if pc.kind == "script" {
          s.setState(key: "scriptModalBusy", value: "false")
          s.setState(key: "scriptModalError", value: msg)
          s.setState(key: "scriptModalOpen", value: "true")
        }
        return
      }
      s.setState(key: "isLoadingModel", value: "false")
      if readBool(s, "scriptModalOpen", false) {
        s.setState(key: "scriptModalError", value: msg)
      } else if readBool(s, "createModalOpen", false) {
        s.setState(key: "createError", value: msg)
      } else {
        showToast(box, "Scene error: \(msg)")
      }
    }
  }

  private func closeCreateDialog(_ box: StoreBox) {
    let pending = lock.withLock { () -> (String, Int)? in
      sampleAduReqGen += 1
      createMediaEntries.removeAll()
      return pendingCompile.map { ($0.kind, $0.token) }
    }
    let restore =
      (pending != nil && (pending!.0 == "paste" || pending!.0 == "url"))
      ? clearPendingCompile(expectedToken: pending!.1)?.prev : nil
    postState(box) { [self] s in
      if let restore { restoreSceneSnapshot(s, snap: restore) }
      s.setState(key: "createModalOpen", value: "false")
      s.setState(key: "createUrlBusy", value: "false")
      s.setState(key: "createPasteBusy", value: "false")
      s.setState(key: "createMediaFiles", value: "[]")
      s.setState(key: "createMediaPrompt", value: "")
      s.setState(key: "createMediaWorkflow", value: "general")
      s.setState(key: "createMediaSampleBusy", value: "false")
      s.setState(key: "createMediaBusy", value: "false")
      s.setState(key: "createPromptText", value: "")
      s.setState(key: "createPromptWorkflow", value: "general")
      s.setState(key: "createPromptBusy", value: "false")
      s.setState(key: "createError", value: "")
    }
  }

  private func closeScriptModal(_ box: StoreBox) {
    let kind = lock.withLock { pendingCompile?.kind }
    let restore = kind == "script" ? clearPendingCompile()?.prev : nil
    postState(box) { [self] s in
      if let restore { restoreSceneSnapshot(s, snap: restore) }
      s.setState(key: "scriptModalOpen", value: "false")
      s.setState(key: "scriptModalBusy", value: "false")
      s.setState(key: "scriptModalError", value: "")
      s.setState(key: "scriptModalDiskChanged", value: "false")
    }
  }

  private func decodeBase64Url(_ raw: String) -> Data? {
    var s = raw.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while s.count % 4 != 0 { s.append("=") }
    return Data(base64Encoded: s)
  }

  private func inflateRaw(_ data: Data, maxBytes: Int) -> Data? {
    #if canImport(Compression)
      let ceiling = maxBytes + 1
      var cap = min(ceiling, max(256, data.count * 4))
      while true {
        var dst = Data(count: cap)
        let written: Int = data.withUnsafeBytes { srcRaw in
          dst.withUnsafeMutableBytes { dstRaw in
            guard let srcPtr = srcRaw.bindMemory(to: UInt8.self).baseAddress,
                  let dstPtr = dstRaw.bindMemory(to: UInt8.self).baseAddress else { return 0 }
            return compression_decode_buffer(dstPtr, cap, srcPtr, data.count, nil, COMPRESSION_ZLIB)
          }
        }
        if written == 0 { return nil }
        if written < cap {
          if written > maxBytes { return nil }
          dst.count = written
          return dst
        }
        if cap >= ceiling { return nil }
        cap = min(ceiling, cap * 2)
      }
    #else
      return nil
    #endif
  }

  private func openSceneFromUrl(_ box: StoreBox, raw: String) async {
    let gen = lock.withLock { () -> Int in
      urlLoadGen += 1
      return urlLoadGen
    }
    do {
      if let hashIdx = raw.firstIndex(of: "#") {
        let frag = String(raw[raw.index(after: hashIdx)...])
        for part in frag.split(separator: "&") {
          let kv = part.split(separator: "=", maxSplits: 1)
          guard kv.count == 2 else { continue }
          let k = String(kv[0])
          let v = String(kv[1]).removingPercentEncoding ?? String(kv[1])
          if k == "s" && !v.isEmpty {
            guard v.count <= maxLinkPayloadChars else {
              throw StudioError("Shared scene link is too large")
            }
            let decoded: Data?
            if v.hasPrefix("z:"), let rawBytes = decodeBase64Url(String(v.dropFirst(2))) {
              decoded = inflateRaw(rawBytes, maxBytes: maxLinkScriptBytes)
            } else if v.hasPrefix("b:") {
              decoded = decodeBase64Url(String(v.dropFirst(2)))
            } else {
              throw StudioError("Unsupported scene link encoding")
            }
            guard let data = decoded, data.count <= maxLinkScriptBytes else {
              throw StudioError("Could not decode shared scene link")
            }
            let code = String(decoding: data, as: UTF8.self)
            let prevSnap = captureSceneSnapshot(box.store)
            lock.withLock { localOverrideSession = true }
            beginPendingCompile(box, kind: "url", prev: prevSnap, name: "shared.js", pushHistory: false)
            openLocalScriptFile(box, name: "shared.js", text: code, summary: "Shared link", silentLoading: true)
            return
          }
          if k == "p" && !v.isEmpty {
            let ok = await loadDemoById(box, id: v)
            postState(box) { s in
              s.setState(key: "createUrlBusy", value: "false")
              if ok {
                s.setState(key: "createModalOpen", value: "false")
              } else {
                s.setState(key: "createError", value: "Unknown demo \"\(v)\"")
              }
            }
            return
          }
        }
      }
      let queryItems = URLComponents(string: raw)?.queryItems
      let queryDemo = queryItems?.first(where: { $0.name == "demo" })?.value?
        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let queryModel = queryItems?.first(where: { $0.name == "model" })?.value?
        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let explicitConfig = queryItems?.first(where: { $0.name == "config" })?.value?
        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if queryModel.isEmpty && !queryDemo.isEmpty {
        let ok = await loadDemoById(box, id: queryDemo)
        postState(box) { s in
          s.setState(key: "createUrlBusy", value: "false")
          if ok {
            s.setState(key: "createModalOpen", value: "false")
          } else {
            s.setState(key: "createError", value: "Unknown demo \"\(queryDemo)\"")
          }
        }
        return
      }
      let targetRaw = queryModel.isEmpty ? raw : queryModel
      guard let url = URL(string: targetRaw), let scheme = url.scheme?.lowercased() else {
        throw StudioError("Invalid URL")
      }
      guard scheme == "https" || (scheme == "http" && isLoopbackUrl(targetRaw)) else {
        throw StudioError("URL must use https:// or http://localhost")
      }
      let path = url.path
      let lower = path.lowercased()
      let name = (path as NSString).lastPathComponent.isEmpty ? "model.glb" : (path as NSString).lastPathComponent
      if lower.hasSuffix(".gltf") {
        throw StudioError("Direct .gltf URLs aren't supported on iOS yet — use .glb or connect a local Bridge.")
      } else if lower.hasSuffix(".glb") {
        let sidecar = await fetchModelSidecarConfig(targetRaw, explicitConfigUrl: explicitConfig)
        guard gen == lock.withLock({ urlLoadGen }) else { return }
        let glbDefaults = await readGlbThreeLiveFromUrl(targetRaw)
        guard gen == lock.withLock({ urlLoadGen }) else { return }
        let mergedConfig = mergeSidecarOverGlbDefaults(glbDefaults, sidecar)
        let prevSnap = captureSceneSnapshot(box.store)
        lock.withLock { localOverrideSession = true }
        beginPendingCompile(box, kind: "url", prev: prevSnap, name: name, pushHistory: false)
        openLocalModelFile(box, uriStr: targetRaw, name: name, sizeLabel: "", silentLoading: true, sidecar: mergedConfig, configUrl: explicitConfig)
      } else if lower.hasSuffix(".js") || lower.hasSuffix(".mjs") {
        let (code, body) = try await httpRequest(method: "GET", urlStr: targetRaw)
        guard (200..<300).contains(code) else { throw StudioError("HTTP \(code)") }
        let sidecar = await fetchModelSidecarConfig(targetRaw, explicitConfigUrl: explicitConfig)
        guard gen == lock.withLock({ urlLoadGen }) else { return }
        let prevSnap = captureSceneSnapshot(box.store)
        lock.withLock { localOverrideSession = true }
        beginPendingCompile(box, kind: "url", prev: prevSnap, name: name, pushHistory: false)
        openLocalScriptFile(box, name: name, text: body, summary: "URL scene", silentLoading: true, sidecar: sidecar)
      } else {
        throw StudioError("Unsupported URL (expected .glb, .gltf, or .js)")
      }
    } catch {
      _ = clearPendingCompile()
      postState(box) { s in
        s.setState(key: "createUrlBusy", value: "false")
        s.setState(key: "createError", value: error.localizedDescription)
      }
    }
  }

  private func compilePastedScript(_ box: StoreBox, filename: String, code: String) async {
    if isBridgeProjectActive(box.store) && readStr(box.store, "createModalIntent", "create") == "replace" {
      let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
      let payload: [String: Any] = ["path": filename, "content": code, "rebuild": true, "summary": "Pasted \(filename)"]
      do {
        let body = try JSONSerialization.data(withJSONObject: payload)
        let (status, text) = try await httpRequest(method: "POST", urlStr: apiUrl(base, "/project/files"), headers: ["Content-Type": "application/json"], body: body)
        let parsed = parseJsonObject(text)
        guard (200..<300).contains(status) else {
          let err = jsonString(parsed?["error"])
          throw StudioError(err.isEmpty ? "HTTP \(status)" : err)
        }
        if let proj = parsed?["project"] as? [String: Any] {
          applyProject(box, projectJson: stringifyJson(proj), base: base, preserveView: false)
        }
        postState(box) { s in
          s.setState(key: "createPasteBusy", value: "false")
          s.setState(key: "createModalOpen", value: "false")
        }
        showToast(box, "Saved & compiled \(filename)")
      } catch {
        postState(box) { s in
          s.setState(key: "createPasteBusy", value: "false")
          s.setState(key: "createError", value: error.localizedDescription)
        }
      }
      return
    }
    let prevSnap = captureSceneSnapshot(box.store)
    lock.withLock { localOverrideSession = true }
    beginPendingCompile(box, kind: "paste", prev: prevSnap, name: filename, pushHistory: false)
    openLocalScriptFile(box, name: filename, text: code, summary: "Pasted script", silentLoading: true)
  }

  private func submitCreateFromMedia(_ box: StoreBox, userPrompt: String) async {
    let acquired = lock.withLock { () -> Bool in
      guard !submitCreateMediaInFlight else { return false }
      submitCreateMediaInFlight = true
      return true
    }
    guard acquired else { return }
    var bridgePromptToRun: String?
    var directRun: (prompt: String, job: DirectMediaJob)?
    do {
      defer { lock.withLock { submitCreateMediaInFlight = false } }
      guard !readBool(box.store, "createMediaSampleBusy", false) else { return }
      if readBool(box.store, "isEditing", false) {
        postState(box) { s in s.setState(key: "createError", value: "An AI build or edit is already running. Wait for it to finish first.") }
        return
      }
      let items = lock.withLock { createMediaEntries }
      guard !items.isEmpty else { return }
      let cap = computeCreateMediaCapability(box.store)
      guard cap.canSubmit else { return }
      let workflow = readStr(box.store, "createMediaWorkflow", "general") == "architecture" ? "architecture" : "general"
      lock.withLock { sampleAduReqGen += 1 }
      postState(box) { s in
        s.setState(key: "createMediaSampleBusy", value: "false")
        s.setState(key: "createMediaBusy", value: "true")
        s.setState(key: "createError", value: "")
      }
      if cap.mode == "bridge" {
        let ok = await handlePickedItems(
          box, items: items.map { ($0.name, $0.uri) }, forceBridge: true, forceKind: "reference",
          skipRebuild: true, skipApplyProject: true)
        guard ok else { throw StudioError("Failed to upload reference files") }
        let names = items.map { "references/\($0.name)" }.joined(separator: ", ")
        let archNote =
          workflow == "architecture"
          ? "\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks)."
          : ""
        let fullPrompt =
          "Construct a 3D Three-Live scene from the uploaded reference file(s): \(names). "
          + "Use the available MCP/validation tools to inspect and verify geometry and proportions."
          + archNote
          + (userPrompt.isEmpty ? "" : "\n\nUser instructions: \(userPrompt)")
        lock.withLock {
          createMediaEntries.removeAll()
          localOverrideSession = false
          loadedDemoId = ""
          loadedDemoSource = ""
        }
        postState(box) { s in
          s.setState(key: "activeDemoId", value: "")
          s.setState(key: "createMediaFiles", value: "[]")
          s.setState(key: "createMediaPrompt", value: "")
          s.setState(key: "createMediaWorkflow", value: "general")
          s.setState(key: "createMediaBusy", value: "false")
          s.setState(key: "createModalOpen", value: "false")
          s.setState(key: "drawerOpen", value: "true")
          s.setState(key: "activeTab", value: "edit")
        }
        bridgePromptToRun = fullPrompt
      } else if cap.mode == "direct-ok" {
        var loaded: [DirectMediaItem] = []
        var totalBytes = 0
        for it in items {
          let remaining = maxDirectMediaTotalBytes - totalBytes
          let data = try readPickedFileBytes(it.uri, maxBytes: remaining)
          guard !data.isEmpty else { throw StudioError("File \(it.name) is empty.") }
          totalBytes += data.count
          loaded.append(DirectMediaItem(name: it.name, data: data, isPdf: it.isPdf))
        }
        let isSampleAdu = items.allSatisfy { $0.isSampleAdu }
        let job = DirectMediaJob(items: loaded, workflow: workflow, isSampleAdu: isSampleAdu)
        let badge = items.count == 1 ? items[0].name : "\(items.count) files"
        let fallbackPrompt =
          workflow == "architecture"
          ? (isSampleAdu ? sampleAduPrompt : defaultArchPrompt)
          : "Build a detailed 3D scene matching \(items.count == 1 ? "this reference image." : "these reference files.")"
        lock.withLock {
          pendingDirectImageName = ""
          pendingDirectImageData = nil
          pendingDirectMediaJob = nil
          createMediaEntries.removeAll()
        }
        postState(box) { s in
          s.setState(key: "directPendingImage", value: badge)
          s.setState(key: "createMediaFiles", value: "[]")
          s.setState(key: "createMediaPrompt", value: "")
          s.setState(key: "createMediaWorkflow", value: "general")
          s.setState(key: "createMediaBusy", value: "false")
          s.setState(key: "createModalOpen", value: "false")
          s.setState(key: "drawerOpen", value: "true")
          s.setState(key: "activeTab", value: "edit")
        }
        directRun = (userPrompt.isEmpty ? fallbackPrompt : userPrompt, job)
      } else {
        throw StudioError("Configure a Direct API key or connect a local Bridge first.")
      }
    } catch {
      postState(box) { s in
        s.setState(key: "createMediaBusy", value: "false")
        s.setState(key: "createError", value: error.localizedDescription)
      }
    }
    if let p = bridgePromptToRun {
      await runBridgeEdit(box, prompt: p, selectionsJson: "[]", speedMode: "full")
    } else if let d = directRun {
      await runDirectEdit(box, prompt: d.prompt, selectionsJson: "[]", speedMode: "full", mediaJobOverride: d.job)
    }
  }

  private func submitCreateFromPrompt(_ box: StoreBox, userPrompt: String) async {
    let acquired = lock.withLock { () -> Bool in
      guard !submitCreatePromptInFlight else { return false }
      submitCreatePromptInFlight = true
      return true
    }
    guard acquired else { return }
    var bridgePromptToRun: String?
    var directRun: (prompt: String, job: DirectMediaJob)?
    do {
      defer { lock.withLock { submitCreatePromptInFlight = false } }
      if readBool(box.store, "isEditing", false) {
        postState(box) { s in s.setState(key: "createError", value: "An AI build or edit is already running. Wait for it to finish first.") }
        return
      }
      let trimmed = userPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty else {
        postState(box) { s in s.setState(key: "createError", value: "Describe the 3D scene you want to generate first.") }
        return
      }
      let cap = computeCreatePromptCapability(box.store)
      guard cap.canSubmit && cap.mode != "offline" else {
        postState(box) { [self] s in
          syncCreateMediaCapability(s)
          s.setState(key: "createError", value: "Configure a Direct API key or connect a local Bridge first.")
        }
        return
      }
      let workflow = readStr(box.store, "createPromptWorkflow", "general") == "architecture" ? "architecture" : "general"
      postState(box) { [self] s in
        syncCreateMediaCapability(s)
        s.setState(key: "createPromptText", value: trimmed)
        s.setState(key: "createPromptBusy", value: "true")
        s.setState(key: "createError", value: "")
      }
      if cap.mode == "bridge" {
        let archNote =
          workflow == "architecture"
          ? "\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks)."
          : ""
        let fullPrompt =
          "Create a new 3D Three-Live scene from scratch matching the prompt below. Replace the active scene entry cleanly and use the available MCP/validation tools to inspect and verify geometry, proportions, and lighting."
          + archNote
          + "\n\nPrompt: \(trimmed)"
        lock.withLock {
          localOverrideSession = false
          loadedDemoId = ""
          loadedDemoSource = ""
        }
        postState(box) { s in
          s.setState(key: "activeDemoId", value: "")
          s.setState(key: "createPromptText", value: "")
          s.setState(key: "createPromptWorkflow", value: "general")
          s.setState(key: "createPromptBusy", value: "false")
          s.setState(key: "createModalOpen", value: "false")
          s.setState(key: "drawerOpen", value: "true")
          s.setState(key: "activeTab", value: "edit")
        }
        bridgePromptToRun = fullPrompt
      } else if cap.mode == "direct-ok" {
        let job = DirectMediaJob(items: [], workflow: workflow, isSampleAdu: false, isPromptOnly: true)
        lock.withLock {
          pendingDirectImageName = ""
          pendingDirectImageData = nil
          pendingDirectMediaJob = nil
        }
        postState(box) { s in
          s.setState(key: "directPendingImage", value: "")
          s.setState(key: "createPromptText", value: "")
          s.setState(key: "createPromptWorkflow", value: "general")
          s.setState(key: "createPromptBusy", value: "false")
          s.setState(key: "createModalOpen", value: "false")
          s.setState(key: "drawerOpen", value: "true")
          s.setState(key: "activeTab", value: "edit")
        }
        directRun = (trimmed, job)
      } else {
        throw StudioError("Configure a Direct API key or connect a local Bridge first.")
      }
    } catch {
      postState(box) { s in
        s.setState(key: "createPromptBusy", value: "false")
        s.setState(key: "createError", value: error.localizedDescription)
      }
    }
    if let p = bridgePromptToRun {
      await runBridgeEdit(box, prompt: p, selectionsJson: "[]", speedMode: "full")
    } else if let d = directRun {
      await runDirectEdit(box, prompt: d.prompt, selectionsJson: "[]", speedMode: "full", mediaJobOverride: d.job)
    }
  }

  private func callDirectVisionLlm(
    _ box: StoreBox, systemPrompt: String, userPrompt: String, imageBase64: String, mimeType: String
  ) async throws -> String {
    try await callDirectMultimodalLlm(
      box,
      systemPrompt: systemPrompt,
      turns: [DirectMediaTurn(role: "user", text: userPrompt, parts: [DirectMediaPart(mimeType: mimeType, base64: imageBase64)])]
    )
  }

  private func callDirectMultimodalLlm(
    _ box: StoreBox, systemPrompt: String, turns: [DirectMediaTurn]
  ) async throws -> String {
    let store = box.store
    let provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
    let def = providerDefault(for: provider)
    let rawEndpoint = readStr(store, "directEndpoint", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let endpoint = rawEndpoint.isEmpty ? def.endpoint : rawEndpoint
    let rawModel = readStr(store, "directModel", "").trimmingCharacters(in: .whitespacesAndNewlines)
    let model = rawModel.isEmpty ? def.model : rawModel
    let key = readStr(store, "directApiKey", "").trimmingCharacters(in: .whitespacesAndNewlines)
    if provider == "gemini" {
      guard !key.isEmpty else { throw StudioError("Gemini API key required") }
      let url = resolveGeminiImageEndpoint(store, modelOverride: model, allowDirectEndpoint: true)
      guard isAllowedDirectEndpoint(url) else { throw StudioError("Endpoint must be https:// or http://localhost") }
      var contents: [[String: Any]] = []
      for t in turns {
        var parts: [[String: Any]] = []
        for p in t.parts {
          parts.append(["inlineData": ["mimeType": p.mimeType, "data": p.base64]])
        }
        if !t.text.isEmpty { parts.append(["text": t.text]) }
        if !parts.isEmpty {
          contents.append(["role": t.role == "assistant" ? "model" : "user", "parts": parts])
        }
      }
      let body: [String: Any] = [
        "systemInstruction": ["parts": [["text": systemPrompt]]],
        "contents": contents,
        "generationConfig": ["temperature": 0.2],
      ]
      let headers = ["Content-Type": "application/json", "x-goog-api-key": key]
      let (code, text) = try await httpRequest(method: "POST", urlStr: url, headers: headers, body: try JSONSerialization.data(withJSONObject: body))
      guard (200..<300).contains(code) else { throw StudioError("Gemini HTTP \(code): \(String(text.prefix(240)))") }
      let root = parseJsonObject(text)
      let blockReason = jsonString((root?["promptFeedback"] as? [String: Any])?["blockReason"])
      if !blockReason.isEmpty && blockReason != "BLOCK_REASON_UNSPECIFIED" {
        throw StudioError("Gemini blocked the request (\(blockReason)).")
      }
      let first = ((root?["candidates"] as? [Any])?.first as? [String: Any])
      let finishReason = jsonString(first?["finishReason"])
      if ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].contains(finishReason) {
        throw StudioError("Gemini stopped generating (\(finishReason)).")
      }
      let outParts = ((first?["content"] as? [String: Any])?["parts"] as? [Any]) ?? []
      let outText = outParts.compactMap { item -> String? in
        guard let p = item as? [String: Any] else { return nil }
        if (p["thought"] as? Bool) == true { return nil }
        return p["text"] as? String
      }.joined()
      if outText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && finishReason == "MAX_TOKENS" {
        throw StudioError("Gemini hit the output token limit before producing code.")
      }
      return outText
    }
    guard isAllowedDirectEndpoint(endpoint) else { throw StudioError("Endpoint must be https:// or http://localhost") }
    if provider == "anthropic" {
      var headers = ["Content-Type": "application/json", "anthropic-version": "2023-06-01"]
      if !key.isEmpty { headers["x-api-key"] = key }
      var messages: [[String: Any]] = []
      for t in turns {
        var content: [[String: Any]] = []
        for p in t.parts {
          let blockType = p.mimeType == "application/pdf" ? "document" : "image"
          content.append(["type": blockType, "source": ["type": "base64", "media_type": p.mimeType, "data": p.base64]])
        }
        if !t.text.isEmpty { content.append(["type": "text", "text": t.text]) }
        messages.append(["role": t.role == "assistant" ? "assistant" : "user", "content": content])
      }
      let resolvedModel = model.isEmpty ? "claude-sonnet-4-20250514" : model
      let body: [String: Any] = [
        "model": resolvedModel,
        "max_tokens": resolveAnthropicMaxTokens(resolvedModel),
        "system": systemPrompt,
        "messages": messages,
      ]
      let (code, text) = try await httpRequest(method: "POST", urlStr: endpoint, headers: headers, body: try JSONSerialization.data(withJSONObject: body))
      guard (200..<300).contains(code) else { throw StudioError("Anthropic HTTP \(code): \(String(text.prefix(240)))") }
      let blocks = (parseJsonObject(text)?["content"] as? [Any]) ?? []
      return blocks.compactMap { ($0 as? [String: Any]).flatMap { ($0["type"] as? String) == "text" ? ($0["text"] as? String) : nil } }.joined()
    }
    var headers = ["Content-Type": "application/json"]
    if !key.isEmpty { headers["Authorization"] = "Bearer \(key)" }
    var messages: [[String: Any]] = [["role": "system", "content": systemPrompt]]
    for t in turns {
      let role = t.role == "assistant" ? "assistant" : "user"
      if t.parts.isEmpty {
        messages.append(["role": role, "content": t.text])
      } else {
        var content: [[String: Any]] = []
        if !t.text.isEmpty { content.append(["type": "text", "text": t.text]) }
        for p in t.parts {
          content.append(["type": "image_url", "image_url": ["url": "data:\(p.mimeType);base64,\(p.base64)"]])
        }
        messages.append(["role": role, "content": content])
      }
    }
    var body: [String: Any] = ["temperature": 0.2, "stream": false, "messages": messages]
    if !model.isEmpty { body["model"] = model }
    let (code, text) = try await httpRequest(method: "POST", urlStr: endpoint, headers: headers, body: try JSONSerialization.data(withJSONObject: body))
    guard (200..<300).contains(code) else { throw StudioError("LLM HTTP \(code): \(String(text.prefix(240)))") }
    let first = ((parseJsonObject(text)?["choices"] as? [Any])?.first as? [String: Any])
    return jsonString((first?["message"] as? [String: Any])?["content"])
  }

  private func fetchBridgeScriptIntoModal(_ box: StoreBox, relPath: String, reload: Bool) async {
    let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
    let enc = relPath.replacingOccurrences(of: "\\", with: "/").split(separator: "/").map { encodePathSegment(String($0)) }.joined(separator: "/")
    do {
      let (status, text) = try await httpRequest(method: "GET", urlStr: apiUrl(base, "/files/\(enc)"))
      guard (200..<300).contains(status) else { throw StudioError("HTTP \(status)") }
      postState(box) { s in
        s.setState(key: "scriptModalCode", value: text)
        s.setState(key: "scriptModalOriginal", value: text)
        s.setState(key: "scriptModalDiskChanged", value: "false")
        s.setState(key: "scriptModalLoading", value: "false")
      }
    } catch {
      postState(box) { s in
        if !reload {
          s.setState(key: "scriptModalCode", value: "")
          s.setState(key: "scriptModalOriginal", value: "")
        }
        s.setState(key: "scriptModalLoading", value: "false")
        s.setState(key: "scriptModalError", value: (reload ? "Reload failed: " : "Failed to load \(relPath): ") + error.localizedDescription)
      }
    }
  }

  private func notifyScriptModalDiskChange(_ box: StoreBox, base: String) async {
    let p = readStr(box.store, "scriptModalPath", "")
    let target = p.isEmpty ? readStr(box.store, "entryFile", "") : p
    guard !target.isEmpty else { return }
    let enc = target.replacingOccurrences(of: "\\", with: "/").split(separator: "/").map { encodePathSegment(String($0)) }.joined(separator: "/")
    guard let (status, text) = try? await httpRequest(method: "GET", urlStr: apiUrl(base, "/files/\(enc)")), (200..<300).contains(status) else { return }
    postState(box) { [self] s in
      guard readBool(s, "scriptModalOpen", false) else { return }
      let orig = readStr(s, "scriptModalOriginal", "")
      let cur = readStr(s, "scriptModalCode", "")
      guard text != orig else { return }
      if cur == orig {
        s.setState(key: "scriptModalCode", value: text)
        s.setState(key: "scriptModalOriginal", value: text)
        s.setState(key: "scriptModalDiskChanged", value: "false")
      } else {
        s.setState(key: "scriptModalDiskChanged", value: "true")
      }
    }
  }

  private func recompileScript(_ box: StoreBox, target: String, code: String) async {
    let baseName = (target as NSString).lastPathComponent
    if isBridgeProjectActive(box.store) {
      let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
      let entry = readStr(box.store, "entryFile", "").trimmingCharacters(in: .whitespacesAndNewlines)
      let isEntry = !entry.isEmpty
        ? entry.replacingOccurrences(of: "\\", with: "/") == target.replacingOccurrences(of: "\\", with: "/")
        : readStr(box.store, "modelFile", "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      let payload: [String: Any] = ["path": target, "content": code, "activate": isEntry, "rebuild": true, "summary": "Edited \(baseName)"]
      do {
        let body = try JSONSerialization.data(withJSONObject: payload)
        let (status, text) = try await httpRequest(method: "POST", urlStr: apiUrl(base, "/project/files"), headers: ["Content-Type": "application/json"], body: body)
        let parsed = parseJsonObject(text)
        guard (200..<300).contains(status) else {
          let err = jsonString(parsed?["error"])
          throw StudioError(err.isEmpty ? "HTTP \(status)" : err)
        }
        if let proj = parsed?["project"] as? [String: Any] {
          applyProject(box, projectJson: stringifyJson(proj), base: base, preserveView: true)
        }
        postState(box) { s in
          s.setState(key: "scriptModalOriginal", value: code)
          s.setState(key: "scriptModalDiskChanged", value: "false")
          s.setState(key: "scriptModalBusy", value: "false")
          s.setState(key: "scriptModalOpen", value: "false")
        }
        showToast(box, "Saved & recompiled \(baseName)")
      } catch {
        postState(box) { s in
          s.setState(key: "scriptModalBusy", value: "false")
          s.setState(key: "scriptModalError", value: error.localizedDescription)
        }
      }
      return
    }
    let prev = captureSceneSnapshot(box.store)
    beginPendingCompile(box, kind: "script", prev: prev, name: target, pushHistory: true, nextCode: code)
    lock.withLock { scriptCompileStartedAt = Date().timeIntervalSince1970 }
    let same = readStr(box.store, "inlineCode", "") == code
    postState(box) { s in
      s.setState(key: "modelUrl", value: "")
      s.setState(key: "inlineCode", value: same ? "" : code)
      s.setState(key: "entryFile", value: target)
      s.setState(key: "modelFile", value: "")
      s.setState(key: "canShareLink", value: "true")
    }
    if same {
      try? await Task.sleep(nanoseconds: 16_000_000)
      postState(box) { s in s.setState(key: "inlineCode", value: code) }
    }
  }

  private func exportCurrentScript(_ box: StoreBox, entry: String) async {
    var code = readStr(box.store, "inlineCode", "")
    if code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && isBridgeProjectActive(box.store) && !entry.isEmpty {
      let base = normalizeBaseUrl(readStr(box.store, "bridgeUrl", ""))
      let enc = entry.replacingOccurrences(of: "\\", with: "/").split(separator: "/").map { encodePathSegment(String($0)) }.joined(separator: "/")
      if let (status, text) = try? await httpRequest(method: "GET", urlStr: apiUrl(base, "/files/\(enc)")), (200..<300).contains(status) {
        code = text
      }
    }
    guard !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      showToast(box, "No scene script available")
      return
    }
    let rawName = (entry as NSString).lastPathComponent
    let fn = rawName.isEmpty ? "scene.js" : rawName
    await MainActor.run { self.presentFileShareSheet(box, filename: fn, data: Data(code.utf8), isText: true) }
  }

  @MainActor
  private func presentPhotoShareSheet(_ box: StoreBox, filename: String, pngBytes: Data) {
    presentFileShareSheet(box, filename: filename, data: pngBytes, isText: false)
  }

  @MainActor
  private func presentFileShareSheet(_ box: StoreBox, filename: String, data: Data, isText: Bool) {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      isText ? "studio_scripts" : "studio_photos", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let fileUrl = dir.appendingPathComponent(filename)
      try data.write(to: fileUrl, options: .atomic)
      #if canImport(UIKit)
        let activity = UIActivityViewController(activityItems: [fileUrl], applicationActivities: nil)
        guard let root = topViewController() else {
          showToast(box, isText ? "Saved temporary script: \(filename)" : "Saved temporary photo: \(filename)")
          return
        }
        if let pop = activity.popoverPresentationController {
          pop.sourceView = root.view
          pop.sourceRect = CGRect(x: root.view.bounds.midX, y: root.view.bounds.midY, width: 1, height: 1)
          pop.permittedArrowDirections = []
        }
        root.present(activity, animated: true)
      #elseif canImport(AppKit)
        let pb = NSPasteboard.general
        pb.clearContents()
        if isText {
          pb.setString(String(decoding: data, as: UTF8.self), forType: .string)
          showToast(box, "Copied \(filename) to clipboard")
        } else {
          pb.setData(data, forType: .png)
          showToast(box, "Copied PNG to clipboard")
        }
      #endif
    } catch {
      showToast(box, "Share failed: \(error.localizedDescription)")
    }
  }

  #if canImport(UIKit)
    @MainActor
    private func topViewController() -> UIViewController? {
      let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
      let window =
        scenes.flatMap(\.windows).first(where: \.isKeyWindow)
        ?? scenes.flatMap(\.windows).first
      var top = window?.rootViewController
      while let presented = top?.presentedViewController {
        top = presented
      }
      return top
    }
  #endif
}
