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

#if os(iOS) || os(tvOS)
  import Foundation

  public struct ScenePreset: Identifiable, Sendable {
    public let id: String
    public let name: String
    public let description: String
    public let script: String
  }

  /// Loads the shared preset scripts from `examples/scenes/` (bundled by `project.yml`).
  public enum SampleScenes {
    private struct ManifestEntry: Decodable {
      let id: String
      let file: String
      let name: String
      let description: String?
    }

    public static let presets: [ScenePreset] = {
      guard
        let manifestURL =
          Bundle.main.url(forResource: "manifest", withExtension: "json", subdirectory: "scenes")
          ?? Bundle.main.url(forResource: "manifest", withExtension: "json"),
        let data = try? Data(contentsOf: manifestURL),
        let entries = try? JSONDecoder().decode([ManifestEntry].self, from: data)
      else {
        return []
      }
      let dir = manifestURL.deletingLastPathComponent()
      return entries.compactMap { entry in
        let lowerFile = entry.file.lowercased()
        guard lowerFile.hasSuffix(".js") || lowerFile.hasSuffix(".mjs"),
          let script = try? String(contentsOf: dir.appendingPathComponent(entry.file), encoding: .utf8)
        else { return nil }
        return ScenePreset(
          id: entry.id,
          name: entry.name,
          description: entry.description ?? "",
          script: script
        )
      }
    }()
  }
#endif
