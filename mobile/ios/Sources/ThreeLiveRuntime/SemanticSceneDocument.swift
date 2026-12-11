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

/// Phase N4 Semantic Scene Document on iOS / visionOS.
///
/// Implements the shared JSON host API (`get`, `find`, `describeType`, `listTypes`,
/// `apply`, `undo`, `redo`, `serialize`, `load`, `toScript`) with atomic transactions,
/// stale-revision conflict rejection, acyclic relationship validation, bounded undo/redo,
/// per-document isolation, and full-rebuild compilation through `ThreeCompiler.compile`.
public final class SemanticSceneDocument {

  public static let maxUndoDepth = 32
  public static let maxNodes = 1024

  public struct FieldSchema {
    public let name: String
    public let kind: String
    public let defaultValue: Any
    public let min: Double?
    public let max: Double?
    public let unit: String?
  }

  public struct TypeDefinition {
    public let type: String
    public let typeVersion: Int
    public let description: String
    public let fields: [FieldSchema]
  }

  private var documentId: String
  private var revision: Int = 0
  private var lightingStale: Bool = false
  private var nodes: [String: [String: Any]] = [:]
  private var registry: [String: TypeDefinition] = [:]
  private var undoStack: [Data] = []
  private var redoStack: [Data] = []

  public init(documentId: String = "doc_default") {
    self.documentId = documentId
    registerCoreTypes()
  }

  private func registerCoreTypes() {
    registry["core.box"] = TypeDefinition(
      type: "core.box",
      typeVersion: 1,
      description: "Axis-aligned parametric box primitive",
      fields: [
        FieldSchema(name: "width", kind: "number", defaultValue: 1.0, min: 0.001, max: 100, unit: "m"),
        FieldSchema(name: "height", kind: "number", defaultValue: 1.0, min: 0.001, max: 100, unit: "m"),
        FieldSchema(name: "depth", kind: "number", defaultValue: 1.0, min: 0.001, max: 100, unit: "m"),
      ]
    )
    registry["core.cylinder"] = TypeDefinition(
      type: "core.cylinder",
      typeVersion: 1,
      description: "Parametric cylinder primitive",
      fields: [
        FieldSchema(name: "radiusTop", kind: "number", defaultValue: 0.5, min: 0, max: 100, unit: "m"),
        FieldSchema(name: "radiusBottom", kind: "number", defaultValue: 0.5, min: 0, max: 100, unit: "m"),
        FieldSchema(name: "height", kind: "number", defaultValue: 1.0, min: 0.001, max: 100, unit: "m"),
        FieldSchema(name: "radialSegments", kind: "integer", defaultValue: 24, min: 3, max: 128, unit: nil),
      ]
    )
    registry["core.group"] = TypeDefinition(
      type: "core.group",
      typeVersion: 1,
      description: "Semantic grouping node",
      fields: []
    )
  }

  public func registerType(_ def: TypeDefinition) {
    registry[def.type] = def
  }

  public func ownsNode(_ id: String) -> Bool {
    nodes[id] != nil
  }

  public var currentRevision: Int { revision }

  /// Executes one JSON protocol call and returns the JSON response string.
  public func call(_ requestJson: String) -> String {
    guard let data = requestJson.data(using: .utf8),
      let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let op = req["op"] as? String
    else {
      return encodeJson(["ok": false, "error": "Invalid JSON request"])
    }

    switch op {
    case "get":
      if let id = req["id"] as? String {
        let res: Any = nodes[id].map { $0 as Any } ?? NSNull()
        return encodeJson(["ok": true, "result": res])
      }
      return encodeJson(["ok": true, "result": currentDocumentObject()])
    case "find":
      let ty = req["type"] as? String
      let layer = req["layer"] as? String
      let found = nodes.keys.sorted().compactMap { id -> [String: Any]? in
        guard let n = nodes[id] else { return nil }
        if let ty, (n["type"] as? String) != ty { return nil }
        if let layer, (n["layer"] as? String) != layer { return nil }
        return n
      }
      return encodeJson(["ok": true, "result": found])
    case "listTypes":
      return encodeJson(["ok": true, "result": registry.keys.sorted()])
    case "describeType":
      let ty = req["type"] as? String ?? ""
      guard let def = registry[ty] else {
        return encodeJson(["ok": true, "result": NSNull()])
      }
      let fields: [[String: Any]] = def.fields.map { f in
        var d: [String: Any] = ["name": f.name, "kind": f.kind, "default": f.defaultValue]
        if let lo = f.min { d["min"] = lo }
        if let hi = f.max { d["max"] = hi }
        if let u = f.unit { d["unit"] = u }
        return d
      }
      return encodeJson([
        "ok": true,
        "result": [
          "type": def.type,
          "typeVersion": def.typeVersion,
          "description": def.description,
          "fields": fields,
        ],
      ])
    case "apply":
      return encodeJson(applyDict(req))
    case "undo":
      guard let prevData = undoStack.popLast(),
        let prev = (try? JSONSerialization.jsonObject(with: prevData)) as? [String: Any]
      else {
        return encodeJson(["ok": false, "code": "NOT_FOUND", "error": "Nothing to undo"])
      }
      if let snap = snapshotData() { redoStack.append(snap) }
      restoreFrom(prev)
      return encodeJson([
        "ok": true,
        "revision": revision,
        "lightingStale": lightingStale,
        "changedIds": nodes.keys.sorted(),
      ])
    case "redo":
      guard let nextData = redoStack.popLast(),
        let next = (try? JSONSerialization.jsonObject(with: nextData)) as? [String: Any]
      else {
        return encodeJson(["ok": false, "code": "NOT_FOUND", "error": "Nothing to redo"])
      }
      if let snap = snapshotData() { undoStack.append(snap) }
      restoreFrom(next)
      return encodeJson([
        "ok": true,
        "revision": revision,
        "lightingStale": lightingStale,
        "changedIds": nodes.keys.sorted(),
      ])
    case "serialize":
      return encodeJson(["ok": true, "json": encodeJson(currentDocumentObject())])
    case "load":
      let raw = req["json"] as? String ?? ""
      guard let d = raw.data(using: .utf8),
        let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
        (obj["schemaVersion"] as? Int) == 1,
        let loadedNodes = obj["nodes"] as? [String: [String: Any]]
      else {
        return encodeJson(["ok": false, "code": "VALIDATION_ERROR", "error": "Invalid document JSON"])
      }
      if let (code, err) = checkAcyclic(loadedNodes) {
        return encodeJson(["ok": false, "code": code, "error": err])
      }
      undoStack.removeAll()
      redoStack.removeAll()
      restoreFrom(obj)
      return encodeJson([
        "ok": true,
        "revision": revision,
        "lightingStale": lightingStale,
        "changedIds": nodes.keys.sorted(),
      ])
    case "toScript":
      return encodeJson(["ok": true, "script": toScript()])
    default:
      return encodeJson(["ok": false, "error": "Unknown semantic document op \"\(op)\""])
    }
  }

  /// Emits a deterministic Three.js script for full-rebuild compilation via `ThreeCompiler.compile`.
  public func toScript() -> String {
    var lines = ["// SemanticDocument \"\(documentId)\" rev=\(revision)"]
    let ordered = topologicalOrder(nodes)
    var vars: [String: String] = [:]
    for (i, id) in ordered.enumerated() { vars[id] = "n_\(i)" }

    for id in ordered {
      guard let n = nodes[id], let v = vars[id] else { continue }
      let ty = n["type"] as? String ?? ""
      let props = n["props"] as? [String: Any] ?? [:]
      let mat = n["material"] as? [String: Any] ?? [:]
      let color = (mat["color"] as? NSNumber)?.intValue ?? 0x94a3b8
      let rough = (mat["roughness"] as? NSNumber)?.doubleValue ?? 0.5
      let metal = (mat["metalness"] as? NSNumber)?.doubleValue ?? 0.1

      switch ty {
      case "core.box":
        let w = (props["width"] as? NSNumber)?.doubleValue ?? 1.0
        let h = (props["height"] as? NSNumber)?.doubleValue ?? 1.0
        let d = (props["depth"] as? NSNumber)?.doubleValue ?? 1.0
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.BoxGeometry(\(w), \(h), \(d)), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
      case "core.cylinder":
        let rt = (props["radiusTop"] as? NSNumber)?.doubleValue ?? 0.5
        let rb = (props["radiusBottom"] as? NSNumber)?.doubleValue ?? 0.5
        let h = (props["height"] as? NSNumber)?.doubleValue ?? 1.0
        let segs = (props["radialSegments"] as? NSNumber)?.intValue ?? 24
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.CylinderGeometry(\(rt), \(rb), \(h), \(segs)), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
      default:
        lines.append("const \(v) = new THREE.Group();")
      }
      lines.append("\(v).name = \(encodeJsonString(id));")
      lines.append("\(v).userData = Object.assign(\(v).userData || {}, {\"semanticId\": \(encodeJsonString(id)), \"semanticType\": \(encodeJsonString(ty))});")
      if let tr = n["transform"] as? [String: Any] {
        if let p = tr["position"] as? [NSNumber], p.count == 3 {
          lines.append("\(v).position.set(\(p[0].doubleValue), \(p[1].doubleValue), \(p[2].doubleValue));")
        }
        if let r = tr["rotation"] as? [NSNumber], r.count == 3 {
          lines.append("\(v).rotation.set(\(r[0].doubleValue), \(r[1].doubleValue), \(r[2].doubleValue));")
        }
        if let s = tr["scale"] as? [NSNumber], s.count == 3 {
          lines.append("\(v).scale.set(\(s[0].doubleValue), \(s[1].doubleValue), \(s[2].doubleValue));")
        }
      }
      if let rels = n["relationships"] as? [[String: Any]],
        let contain = rels.first(where: { ($0["kind"] as? String) == "containedBy" }),
        let targetId = contain["targetId"] as? String,
        let tv = vars[targetId]
      {
        lines.append("\(tv).add(\(v));")
      } else {
        lines.append("scene.add(\(v));")
      }
    }
    return lines.joined(separator: "\n")
  }

  /// Compiles the current semantic document to GLB via `ThreeCompiler.compile`.
  public func compile() async throws -> Data {
    return try await ThreeCompiler.compile(toScript())
  }

  private func applyDict(_ req: [String: Any]) -> [String: Any] {
    if let base = (req["baseRevision"] as? NSNumber)?.intValue, base != revision {
      return [
        "ok": false,
        "revision": revision,
        "code": "CONFLICT",
        "error": "Stale baseRevision \(base) (current revision is \(revision))",
      ]
    }
    guard let ops = req["ops"] as? [[String: Any]], !ops.isEmpty else {
      return ["ok": false, "revision": revision, "code": "VALIDATION_ERROR", "error": "apply requires non-empty ops array"]
    }

    var candidate = nodes
    var changed = Set<String>()

    for op in ops {
      let kind = op["op"] as? String ?? ""
      switch kind {
      case "addNode":
        guard let n = op["node"] as? [String: Any],
          let id = n["id"] as? String, !id.isEmpty
        else {
          return ["ok": false, "code": "VALIDATION_ERROR", "error": "addNode requires non-empty id"]
        }
        if candidate[id] != nil {
          return ["ok": false, "code": "VALIDATION_ERROR", "error": "Duplicate node id \"\(id)\""]
        }
        if candidate.count >= Self.maxNodes {
          return ["ok": false, "code": "VALIDATION_ERROR", "error": "Exceeded maxNodes"]
        }
        let ty = n["type"] as? String ?? ""
        guard let def = registry[ty] else {
          return ["ok": false, "code": "UNKNOWN_TYPE", "error": "Unknown node type \"\(ty)\""]
        }
        let rawProps = n["props"] as? [String: Any] ?? [:]
        switch validateProps(def, rawProps) {
        case .failure(let err):
          return ["ok": false, "code": "VALIDATION_ERROR", "error": err.message]
        case .success(let props):
          var nodeObj: [String: Any] = [
            "id": id,
            "type": def.type,
            "typeVersion": def.typeVersion,
            "props": props,
          ]
          if let tr = n["transform"] { nodeObj["transform"] = tr }
          if let rels = n["relationships"] { nodeObj["relationships"] = rels }
          if let mat = n["material"] { nodeObj["material"] = mat }
          if let layer = n["layer"] { nodeObj["layer"] = layer }
          candidate[id] = nodeObj
          changed.insert(id)
        }
      case "updateProps":
        let id = op["id"] as? String ?? ""
        guard var existing = candidate[id],
          let ty = existing["type"] as? String,
          let def = registry[ty]
        else {
          return ["ok": false, "code": "NOT_FOUND", "error": "Unknown node id \"\(id)\""]
        }
        var merged = existing["props"] as? [String: Any] ?? [:]
        if let patch = op["props"] as? [String: Any] {
          for (k, v) in patch { merged[k] = v }
        }
        switch validateProps(def, merged) {
        case .failure(let err):
          return ["ok": false, "code": "VALIDATION_ERROR", "error": err.message]
        case .success(let props):
          existing["props"] = props
          candidate[id] = existing
          changed.insert(id)
        }
      case "setTransform":
        let id = op["id"] as? String ?? ""
        guard var existing = candidate[id] else {
          return ["ok": false, "code": "NOT_FOUND", "error": "Unknown node id \"\(id)\""]
        }
        existing["transform"] = op["transform"]
        candidate[id] = existing
        changed.insert(id)
      case "setRelationships":
        let id = op["id"] as? String ?? ""
        guard var existing = candidate[id] else {
          return ["ok": false, "code": "NOT_FOUND", "error": "Unknown node id \"\(id)\""]
        }
        existing["relationships"] = op["relationships"]
        candidate[id] = existing
        changed.insert(id)
      case "removeNode":
        let id = op["id"] as? String ?? ""
        guard candidate.removeValue(forKey: id) != nil else {
          return ["ok": false, "code": "NOT_FOUND", "error": "Unknown node id \"\(id)\""]
        }
        changed.insert(id)
      default:
        return ["ok": false, "code": "VALIDATION_ERROR", "error": "Unsupported op \"\(kind)\""]
      }
    }

    if let (code, err) = checkAcyclic(candidate) {
      return ["ok": false, "revision": revision, "code": code, "error": err]
    }

    if let snap = snapshotData() {
      undoStack.append(snap)
      if undoStack.count > Self.maxUndoDepth { undoStack.removeFirst() }
    }
    redoStack.removeAll()
    nodes = candidate
    revision += 1
    lightingStale = true
    return [
      "ok": true,
      "revision": revision,
      "lightingStale": true,
      "changedIds": changed.sorted(),
    ]
  }

  private struct ValidationErr: Error { let message: String }

  private func validateProps(_ def: TypeDefinition, _ raw: [String: Any]) -> Result<[String: Any], ValidationErr> {
    let fieldNames = Set(def.fields.map(\.name))
    for k in raw.keys where !fieldNames.contains(k) {
      return .failure(ValidationErr(message: "Unknown property \"\(k)\" for type \"\(def.type)\""))
    }
    var out: [String: Any] = [:]
    for f in def.fields {
      guard let v = raw[f.name] else {
        out[f.name] = f.defaultValue
        continue
      }
      if f.kind == "number" || f.kind == "integer" {
        guard let num = (v as? NSNumber)?.doubleValue, num.isFinite else {
          return .failure(ValidationErr(message: "Property \"\(f.name)\" must be finite \(f.kind)"))
        }
        let val = f.kind == "integer" ? num.rounded() : num
        if let lo = f.min, val < lo {
          return .failure(ValidationErr(message: "Property \"\(f.name)\" (\(val)) below min \(lo)"))
        }
        if let hi = f.max, val > hi {
          return .failure(ValidationErr(message: "Property \"\(f.name)\" (\(val)) above max \(hi)"))
        }
        out[f.name] = f.kind == "integer" ? Int(val) : val
      } else {
        out[f.name] = v
      }
    }
    return .success(out)
  }

  private func checkAcyclic(_ candidate: [String: [String: Any]]) -> (String, String)? {
    var state: [String: Int] = [:]
    func dfs(_ id: String) -> (String, String)? {
      state[id] = 1
      if let rels = candidate[id]?["relationships"] as? [[String: Any]] {
        for r in rels {
          let kind = r["kind"] as? String ?? ""
          if kind == "associatedWith" { continue }
          let target = r["targetId"] as? String ?? ""
          if candidate[target] == nil {
            return ("VALIDATION_ERROR", "Node \"\(id)\" references missing target \"\(target)\"")
          }
          let s = state[target] ?? 0
          if s == 1 { return ("CYCLE_ERROR", "Acyclic relationship cycle detected: \"\(id)\" -> \"\(target)\"") }
          if s == 0, let err = dfs(target) { return err }
        }
      }
      state[id] = 2
      return nil
    }
    for id in candidate.keys.sorted() where (state[id] ?? 0) == 0 {
      if let err = dfs(id) { return err }
    }
    return nil
  }

  private func topologicalOrder(_ map: [String: [String: Any]]) -> [String] {
    var visited = Set<String>()
    var out: [String] = []
    func visit(_ id: String) {
      guard visited.insert(id).inserted else { return }
      if let rels = map[id]?["relationships"] as? [[String: Any]] {
        for r in rels where (r["kind"] as? String) != "associatedWith" {
          if let t = r["targetId"] as? String, map[t] != nil { visit(t) }
        }
      }
      out.append(id)
    }
    for id in map.keys.sorted() { visit(id) }
    return out
  }

  private func currentDocumentObject() -> [String: Any] {
    [
      "schemaVersion": 1,
      "documentId": documentId,
      "revision": revision,
      "nodes": nodes,
      "lightingStale": lightingStale,
    ]
  }

  private func snapshotData() -> Data? {
    try? JSONSerialization.data(withJSONObject: currentDocumentObject())
  }

  private func restoreFrom(_ obj: [String: Any]) {
    if let id = obj["documentId"] as? String { documentId = id }
    revision = (obj["revision"] as? NSNumber)?.intValue ?? 0
    lightingStale = (obj["lightingStale"] as? Bool) ?? false
    nodes = obj["nodes"] as? [String: [String: Any]] ?? [:]
  }

  private func encodeJson(_ obj: Any) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: obj),
      let s = String(data: data, encoding: .utf8)
    else { return "{\"ok\":false,\"error\":\"Serialization failed\"}" }
    return s
  }

  private func encodeJsonString(_ s: String) -> String {
    let escaped = s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    return "\"\(escaped)\""
  }
}
