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
import aether_client_core_shared

/// Thin iOS/macOS host primitives (`studio.host.*`) for Three-Live Studio.
///
/// All orchestration, bridge HTTP+SSE, direct LLM edits, media-to-3D, camera
/// framing, bookmarks, and history live in shared `apps/studio/src/lib/*.mjs`.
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
  let publicScenesBaseUrl = "https://google.github.io/three-live/scenes/"
  let posixLocale = Locale(identifier: "en_US_POSIX")

  let defaultDemoScenes: [DemoScene] = [
    DemoScene(id: "espresso", file: "espresso.js", thumb: "thumb-espresso.jpg", tag: "PBR · Variants", name: "Espresso", description: "Commercial E61 espresso machine with 4 switchable PBR finishes, brew group, and crema stream", aliases: ["artifact"]),
    DemoScene(id: "guest_house", file: "guest_house.js", thumb: "thumb-guest-house.jpg", tag: "Architecture · Solar", name: "Guest House", description: "Modernist backyard guest house with cedar siding, furnished interior, and solar daylight", aliases: ["guest-house", "guesthouse"]),
    DemoScene(id: "robot_arm", file: "so101.glb", thumb: "thumb-robot-arm.jpg", tag: "Robotics · Replay", name: "SO-101 Robot Arm", description: "Articulated 6-DOF SO-101 arm with live joint sliders, FK pose inspector, and gap-aware .tlrec pick-and-place replay", aliases: ["so101", "so-101", "robot-arm", "robotarm", "robot"], recording: "so101_pick_demo.tlrec", cameraOrbit: "42deg 68deg auto"),
    DemoScene(id: "protein", file: "protein.js", thumb: "thumb-protein.jpg", tag: "Science · Molecular", name: "Protein Complex", description: "80-residue folded ribbon protein with bound small-molecule ligand and hydrogen bonds", aliases: ["protein-complex", "molecule"]),
    DemoScene(id: "spheres", file: "living_room.js", thumb: "thumb-spheres.jpg", tag: "Interior · Light", name: "Living Room", description: "Minimalist sunlit living room with walnut sofa, coffee table, and fluted ceramic & brass lamp", aliases: ["living_room", "living-room"], featured: false),
    DemoScene(id: "cad", file: "cad_gears.js", thumb: "thumb-cad.jpg", tag: "CAD · Animated", name: "CAD Gears", description: "Animated CNC-machined planetary gearbox with 2 motion clips, CSG billet carrier, and 16-tooth involute gears", aliases: ["cad_gears", "cad-gears"], autoplay: true),
    DemoScene(id: "tsl", file: "holo_tsl.js", thumb: "thumb-tsl.jpg", tag: "Shaders · TSL", name: "Holo TSL", description: "Loop-free TSL node materials with procedural Voronoi alloy core and animated Fresnel energy shield", aliases: ["holo_tsl", "holo-tsl"]),
    DemoScene(id: "instanced", file: "instanced_lattice.js", thumb: "thumb-instanced.jpg", tag: "GPU Instancing", name: "Instanced Lattice", description: "125-instance hardware GPU crystal lattice around a glowing core", aliases: ["instanced_lattice", "instanced-lattice"], featured: false),
    DemoScene(id: "pagoda", file: "pagoda.js", thumb: "thumb-pagoda.jpg", tag: "Architecture", name: "Pagoda", description: "Traditional five-story timber Japanese pagoda (3.2m tall) with upturned eaves and bronze sorin spire", aliases: [], featured: false),
    DemoScene(id: "ballpit", file: "ballpit.js", thumb: "thumb-ballpit.jpg", tag: "XR · Physics", name: "Ballpit", description: "Live physics: tap a ball to toss it, or the table to toss them all", aliases: ["xr", "ball-pit"]),
  ]

  let lock = NSLock()
  var initialized = false
  var localOverrideSession = false
  weak var activeStateStore: StateStore?
  var navSnapshots: [Int: SceneSnapshot] = [:]
  var tempSnapshots: [String: SceneSnapshot] = [:]
  var tempSnapOrder: [String] = []
  var tempSnapSeq = 0
  var pendingCompileSeq = 0
  var scriptCompileStartedAt: Double = 0
  var pendingCompile: PendingCompile?
  var pendingRawGlbThreeLiveJson: String?
  var hostOpenedScene = false
  var userTouchedMood = false
  var userTouchedView = false
  var isRestoringVersion = false
  var localPatchUndoDepth = 0
  var localNextVersion = 1
  var localVersions: [LocalVersion] = []
  var activeLocalBaseCode: String?
  var activeLocalPatchJsons: [String] = []
  var queuedReplayPatchJsons: [String] = []
  var activeBridgePendingPatchJsons: [String] = []
  var cameraActionRev = 0
  var lastCameraTarget = ""
  var sceneDefaultTarget = ""
  var lastWalkPitchDeg: Double = .nan
  var savedBookmarks: [[String: Any]] = []
  var sceneBookmarkNames: [String] = []
  var demoCatalog: [DemoScene] = []
  var lastViewerMood = ""
  var lastViewerSolar: [String: Any]? = nil
  var lastViewerExposure: [String: Any]? = nil
  var lastViewerConfigJson: String? = nil
  var activeExplicitSidecar: [String: Any]? = nil
  var activeSceneThreeLiveApplied = false
  var explicitLayersFromBridge = false
  var loadedDemoId = ""
  var loadedDemoSource = ""
  var activeModelConfigUrl = ""
  var activeDirectSource = ""
  var toastWorkItem: DispatchWorkItem?
  var inMemoryApiKey = ""
  var inMemoryPhotoApiKey = ""

  let defaults: UserDefaults
  let httpSession: URLSession

  private init() {
    self.defaults = UserDefaults(suiteName: suiteName) ?? .standard
    let httpCfg = URLSessionConfiguration.default
    httpCfg.timeoutIntervalForRequest = 30
    httpCfg.timeoutIntervalForResource = 60
    self.httpSession = URLSession(configuration: httpCfg)
  }

  func registerAll() {
    let reg = HostFunctionRegistry.shared
    registerHostPrimitives(reg)
    registerViewportHandlers(reg)
    registerMediaPrimitives(reg)
    registerTextAndPdfPrimitives(reg)
  }
}
