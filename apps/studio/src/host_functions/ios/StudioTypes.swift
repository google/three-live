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

import Foundation
import aether_client_core_shared

struct StudioError: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}

struct LocalVersion: Sendable {
  let id: String
  let label: String
  let parentId: String?
  let summary: String
  let kind: String  // "code" | "patch"
  let code: String?
  let baseCode: String?
  let patchJsons: [String]
}

struct DemoScene: Sendable {
  let id: String
  let file: String
  let thumb: String
  let tag: String
  let name: String
  let description: String
  let aliases: [String]
  let featured: Bool
  let recording: String
  let cameraOrbit: String
  let cameraTarget: String
  let autoplay: Bool
  init(
    id: String, file: String, thumb: String, tag: String, name: String, description: String,
    aliases: [String], featured: Bool = true, recording: String = "",
    cameraOrbit: String = "", cameraTarget: String = "", autoplay: Bool = false
  ) {
    self.id = id
    self.file = file
    self.thumb = thumb
    self.tag = tag
    self.name = name
    self.description = description
    self.aliases = aliases
    self.featured = featured
    self.recording = recording
    self.cameraOrbit = cameraOrbit
    self.cameraTarget = cameraTarget
    self.autoplay = autoplay
  }
}

struct SceneSnapshot: Sendable {
  let hasModel: Bool
  let modelUrl: String
  let inlineCode: String
  let activeDirectSource: String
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
  let explicitLayersFromBridge: Bool
  let lastViewerSolarJson: String?
  let lastViewerMood: String
  let lastViewerConfigJson: String?
  let savedLocalVersions: [LocalVersion]
  let savedLocalNextVersion: Int
  let savedLocalPatchUndoDepth: Int
  let savedActiveLocalBaseCode: String?
  let savedActiveLocalPatchJsons: [String]
  let savedQueuedReplayPatchJsons: [String]
  let savedActiveBridgePendingPatchJsons: [String]
  let stateStrings: [String: String]
}

struct PendingCompile {
  let kind: String
  let prev: SceneSnapshot
  let name: String
  let pushHistory: Bool
  let nextCode: String
  let pendingUrlUpdateJson: String?
  let timeoutTask: Task<Void, Never>?
  let token: Int
}

/// Transfers `StateStore` (backed by Rust `RwLock`/`Mutex`) across concurrency boundaries cleanly
/// under both Swift 5 and Swift 6 strict concurrency checking.
final class StoreBox: @unchecked Sendable {
  let store: StateStore
  init(_ store: StateStore) { self.store = store }
}
