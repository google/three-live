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

import Foundation

/// Summary of a discovered scene layer (mirrors `LayerInfo` in `three-live/src/plugins/layers.ts`).
public struct LayerInfo: Sendable, Equatable {
  public var name: String
  public var visible: Bool
  public var meshCount: Int

  public init(name: String, visible: Bool, meshCount: Int) {
    self.name = name
    self.visible = visible
    self.meshCount = meshCount
  }
}

/// Domain-agnostic named layer visibility controller for `XRLiveRuntimeSession`
/// (cross-platform parity with `three-live/layers`).
///
/// Discovers layers from:
/// 1. Explicit `extras.layer` / `extras.xr.layer` on a mesh node or its ancestor glTF nodes.
/// 2. Top-level named ancestor node (skipping `__`-prefixed internal nodes).
/// 3. The mesh node's own name.
public final class LayersController {
  private let session: XRLiveRuntimeSession
  private var layerOrder: [String] = []
  private var layerNodes: [String: [Int]] = [:]
  private var layerVisible: [String: Bool] = [:]
  private var initialNodeVisibility: [Int: Bool] = [:]
  private var soloed: String?
  private var hiddenParts: Set<Int> = []
  private var isolatedParts: Set<Int>?

  /// Optional callback invoked whenever layer visibility changes.
  public var onChange: (([LayerInfo]) -> Void)?

  public init(session: XRLiveRuntimeSession) {
    self.session = session
    refresh()
  }

  /// Resolves the canonical layer name for `nodeIndex` using the exact web precedence order.
  public static func resolveLayerName(session: XRLiveRuntimeSession, nodeIndex: Int) -> String? {
    guard nodeIndex >= 0, nodeIndex < session.nodeCount, session.hasMesh(at: nodeIndex) else {
      return nil
    }
    let rawName = (session.nodeName(at: nodeIndex) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if rawName.hasPrefix("__") { return nil }

    var cur: Int? = nodeIndex
    var topNamed: String?
    var guardCount = 0
    while let idx = cur, idx >= 0, idx < session.nodeCount, guardCount < 64 {
      guardCount += 1
      if let explicit = session.explicitLayer(at: idx), !explicit.isEmpty {
        return explicit
      }
      if let n = session.nodeName(at: idx)?.trimmingCharacters(in: .whitespacesAndNewlines),
        !n.isEmpty, !n.hasPrefix("__")
      {
        topNamed = n
      }
      cur = session.parentIndex(of: idx)
    }
    if let top = topNamed { return top }
    return rawName.isEmpty ? nil : rawName
  }

  /// Re-indexes layers from the attached `XRLiveRuntimeSession`.
  public func refresh() {
    layerOrder.removeAll()
    layerNodes.removeAll()

    for i in 0..<session.nodeCount {
      guard let name = Self.resolveLayerName(session: session, nodeIndex: i) else { continue }
      if initialNodeVisibility[i] == nil {
        initialNodeVisibility[i] = session.isNodeVisible(at: i)
      }
      if layerNodes[name] == nil {
        layerNodes[name] = []
        layerOrder.append(name)
        if layerVisible[name] == nil {
          layerVisible[name] = true
        }
      }
      layerNodes[name]?.append(i)
    }

    for key in Array(layerVisible.keys) where layerNodes[key] == nil {
      layerVisible.removeValue(forKey: key)
    }
    if let s = soloed, layerNodes[s] == nil {
      soloed = nil
    }
    applyVisibility()
  }

  /// Returns all discovered layers in stable scene order.
  public func getLayers() -> [LayerInfo] {
    layerOrder.map { name in
      let vis = soloed != nil ? (soloed == name) : (layerVisible[name] ?? true)
      return LayerInfo(name: name, visible: vis, meshCount: layerNodes[name]?.count ?? 0)
    }
  }

  /// Shows or hides a named layer, clearing any active solo state. Returns `false` if unknown.
  @discardableResult
  public func setLayerVisible(_ name: String, _ visible: Bool) -> Bool {
    guard layerNodes[name] != nil else { return false }
    soloed = nil
    layerVisible[name] = visible
    applyVisibility()
    onChange?(getLayers())
    return true
  }

  /// Solos a single layer (hiding all others), or clears solo and restores all layers when `nil`/empty.
  public func soloLayer(_ name: String?) {
    if let n = name, !n.isEmpty {
      guard layerNodes[n] != nil else { return }
      soloed = n
    } else {
      soloed = nil
      for l in layerOrder { layerVisible[l] = true }
    }
    applyVisibility()
    onChange?(getLayers())
  }

  /// Applies declarative `hidden-layers` (comma-separated) and `solo-layer` attribute values.
  public func applyAttributes(hiddenLayers: String? = nil, soloLayer soloRaw: String? = nil) {
    if let raw = hiddenLayers {
      let hiddenSet = Set(
        raw.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
          .filter { !$0.isEmpty }
      )
      for name in layerOrder {
        layerVisible[name] = !hiddenSet.contains(name)
      }
      soloed = nil
    }
    if let sRaw = soloRaw {
      let trimmed = sRaw.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmed.isEmpty {
        soloed = nil
      } else if layerNodes[trimmed] != nil {
        soloed = trimmed
      }
    }
    applyVisibility()
    onChange?(getLayers())
  }

  /// Restores initial mesh visibilities and clears internal state.
  public func dispose() {
    for nodes in layerNodes.values {
      for idx in nodes {
        _ = session.setNodeVisible(idx, initialNodeVisibility[idx] ?? true)
      }
    }
    layerOrder.removeAll()
    layerNodes.removeAll()
    layerVisible.removeAll()
    soloed = nil
    hiddenParts.removeAll()
    isolatedParts = nil
  }

  private func matchingNodes(named name: String) -> [Int] {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return [] }
    var out: [Int] = []
    for nodes in layerNodes.values {
      for idx in nodes where session.nodeName(at: idx)?.trimmingCharacters(in: .whitespacesAndNewlines) == trimmed {
        out.append(idx)
      }
    }
    return out
  }

  private func matchingNodes(index: Int) -> [Int] {
    for nodes in layerNodes.values where nodes.contains(index) {
      return [index]
    }
    return []
  }

  /// Hides an individual part by node name without affecting siblings or layer state.
  @discardableResult
  public func hidePart(named name: String) -> Bool {
    let matches = matchingNodes(named: name)
    guard !matches.isEmpty else { return false }
    for idx in matches { hiddenParts.insert(idx) }
    applyVisibility()
    onChange?(getLayers())
    return true
  }

  /// Hides an individual part by glTF node index without affecting siblings or layer state.
  @discardableResult
  public func hidePart(nodeIndex: Int) -> Bool {
    let matches = matchingNodes(index: nodeIndex)
    guard !matches.isEmpty else { return false }
    for idx in matches { hiddenParts.insert(idx) }
    applyVisibility()
    onChange?(getLayers())
    return true
  }

  /// Restores visibility of a previously hidden part by node name.
  @discardableResult
  public func showPart(named name: String) -> Bool {
    let matches = matchingNodes(named: name)
    guard !matches.isEmpty else { return false }
    for idx in matches {
      hiddenParts.remove(idx)
      if isolatedParts != nil { isolatedParts?.insert(idx) }
    }
    applyVisibility()
    onChange?(getLayers())
    return true
  }

  /// Restores visibility of a previously hidden part by glTF node index.
  @discardableResult
  public func showPart(nodeIndex: Int) -> Bool {
    let matches = matchingNodes(index: nodeIndex)
    guard !matches.isEmpty else { return false }
    for idx in matches {
      hiddenParts.remove(idx)
      if isolatedParts != nil { isolatedParts?.insert(idx) }
    }
    applyVisibility()
    onChange?(getLayers())
    return true
  }

  /// Isolates one or more parts by node name (or restores all parts when empty).
  @discardableResult
  public func isolateParts(names: [String]) -> Bool {
    if names.isEmpty {
      restoreParts()
      return true
    }
    var matched: Set<Int> = []
    for name in names {
      for idx in matchingNodes(named: name) { matched.insert(idx) }
    }
    guard !matched.isEmpty else { return false }
    isolatedParts = matched
    for idx in matched { hiddenParts.remove(idx) }
    applyVisibility()
    onChange?(getLayers())
    return true
  }

  /// Isolates a single part by node name (or restores all parts when `nil`/empty).
  @discardableResult
  public func isolatePart(named name: String?) -> Bool {
    guard let n = name, !n.isEmpty else {
      restoreParts()
      return true
    }
    return isolateParts(names: [n])
  }

  /// Isolates one or more parts by glTF node index (or restores all parts when empty).
  @discardableResult
  public func isolateParts(nodeIndices: [Int]) -> Bool {
    if nodeIndices.isEmpty {
      restoreParts()
      return true
    }
    var matched: Set<Int> = []
    for idx in nodeIndices {
      for m in matchingNodes(index: idx) { matched.insert(m) }
    }
    guard !matched.isEmpty else { return false }
    isolatedParts = matched
    for idx in matched { hiddenParts.remove(idx) }
    applyVisibility()
    onChange?(getLayers())
    return true
  }

  /// Clears all part-level hides and isolation, restoring exact layer + initial visibility.
  public func restoreParts() {
    hiddenParts.removeAll()
    isolatedParts = nil
    applyVisibility()
    onChange?(getLayers())
  }

  private func applyVisibility() {
    for (name, nodes) in layerNodes {
      let showLayer = soloed != nil ? (soloed == name) : (layerVisible[name] ?? true)
      for idx in nodes {
        let baseVis = initialNodeVisibility[idx] ?? true
        let partAllowed = !hiddenParts.contains(idx) && (isolatedParts == nil || isolatedParts!.contains(idx))
        _ = session.setNodeVisible(idx, showLayer && partAllowed && baseVis)
      }
    }
  }
}
