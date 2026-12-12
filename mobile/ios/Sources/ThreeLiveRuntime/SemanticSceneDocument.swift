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
    registry["mechanical.spurGear"] = TypeDefinition(
      type: "mechanical.spurGear",
      typeVersion: 1,
      description: "Parametric involute spur gear",
      fields: [
        FieldSchema(name: "teeth", kind: "integer", defaultValue: 20, min: 6, max: 120, unit: nil),
        FieldSchema(name: "module", kind: "number", defaultValue: 0.006, min: 0.001, max: 0.1, unit: "m"),
        FieldSchema(name: "faceWidth", kind: "number", defaultValue: 0.02, min: 0.002, max: 0.5, unit: "m"),
        FieldSchema(name: "boreRadius", kind: "number", defaultValue: 0.01, min: 0, max: 0.5, unit: "m"),
      ]
    )
    registry["architecture.wall"] = TypeDefinition(
      type: "architecture.wall",
      typeVersion: 1,
      description: "Parametric wall hosting openings via hostedBy",
      fields: [
        FieldSchema(name: "length", kind: "number", defaultValue: 4.0, min: 0.3, max: 50, unit: "m"),
        FieldSchema(name: "height", kind: "number", defaultValue: 2.8, min: 0.5, max: 15, unit: "m"),
        FieldSchema(name: "thickness", kind: "number", defaultValue: 0.2, min: 0.05, max: 1.5, unit: "m"),
      ]
    )
    registry["architecture.window"] = TypeDefinition(
      type: "architecture.window",
      typeVersion: 1,
      description: "Parametric window hosted by architecture.wall",
      fields: [
        FieldSchema(name: "width", kind: "number", defaultValue: 1.2192, min: 0.3, max: 6.0, unit: "m"),
        FieldSchema(name: "height", kind: "number", defaultValue: 1.2192, min: 0.3, max: 4.0, unit: "m"),
        FieldSchema(name: "sillHeight", kind: "number", defaultValue: 0.9, min: 0, max: 4.0, unit: "m"),
        FieldSchema(name: "offsetX", kind: "number", defaultValue: 0.0, min: -25, max: 25, unit: "m"),
        FieldSchema(name: "style", kind: "string", defaultValue: "arched", min: nil, max: nil, unit: nil),
        FieldSchema(name: "arch", kind: "string", defaultValue: "semicircular", min: nil, max: nil, unit: nil),
      ]
    )
    registry["interior.cabinet"] = TypeDefinition(
      type: "interior.cabinet",
      typeVersion: 1,
      description: "Parametric kitchen/millwork cabinet",
      fields: [
        FieldSchema(name: "width", kind: "number", defaultValue: 0.8, min: 0.2, max: 2.4, unit: "m"),
        FieldSchema(name: "height", kind: "number", defaultValue: 0.9, min: 0.3, max: 2.6, unit: "m"),
        FieldSchema(name: "depth", kind: "number", defaultValue: 0.6, min: 0.2, max: 1.2, unit: "m"),
        FieldSchema(name: "doors", kind: "integer", defaultValue: 2, min: 0, max: 4, unit: nil),
        FieldSchema(name: "drawers", kind: "integer", defaultValue: 1, min: 0, max: 6, unit: nil),
      ]
    )
    // --- Industrial (Phase G8) ---
    registry["industrial.pump"] = TypeDefinition(
      type: "industrial.pump",
      typeVersion: 1,
      description: "Parametric centrifugal process pump",
      fields: [
        FieldSchema(name: "suctionSize", kind: "string", defaultValue: "DN80", min: nil, max: nil, unit: nil),
        FieldSchema(name: "dischargeSize", kind: "string", defaultValue: "DN50", min: nil, max: nil, unit: nil),
        FieldSchema(name: "motorPowerKw", kind: "number", defaultValue: 7.5, min: 0.5, max: 500, unit: "kW"),
        FieldSchema(name: "casingRadius", kind: "number", defaultValue: 0.18, min: 0.05, max: 1.5, unit: "m"),
      ]
    )
    registry["industrial.valve"] = TypeDefinition(
      type: "industrial.valve",
      typeVersion: 1,
      description: "Parametric process isolation/control valve",
      fields: [
        FieldSchema(name: "kind", kind: "string", defaultValue: "butterfly", min: nil, max: nil, unit: nil),
        FieldSchema(name: "size", kind: "string", defaultValue: "DN50", min: nil, max: nil, unit: nil),
        FieldSchema(name: "openFraction", kind: "number", defaultValue: 0.5, min: 0, max: 1, unit: nil),
        FieldSchema(name: "includeActuator", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
      ]
    )
    registry["industrial.pipeRun"] = TypeDefinition(
      type: "industrial.pipeRun",
      typeVersion: 1,
      description: "Parametric process pipe run whose endpoints follow connected pump/valve frames",
      fields: [
        FieldSchema(name: "size", kind: "string", defaultValue: "DN50", min: nil, max: nil, unit: nil),
        FieldSchema(name: "startPoint", kind: "vec3", defaultValue: [0.0, 0.4, 0.0], min: nil, max: nil, unit: "m"),
        FieldSchema(name: "endPoint", kind: "vec3", defaultValue: [1.5, 0.4, 0.0], min: nil, max: nil, unit: "m"),
        FieldSchema(name: "bendRadius", kind: "number", defaultValue: 0.15, min: 0.02, max: 2.0, unit: "m"),
        FieldSchema(name: "flangedEnds", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
      ]
    )
    registry["industrial.conveyor"] = TypeDefinition(
      type: "industrial.conveyor",
      typeVersion: 1,
      description: "Parametric roller or belt conveyor",
      fields: [
        FieldSchema(name: "kind", kind: "string", defaultValue: "belt", min: nil, max: nil, unit: nil),
        FieldSchema(name: "length", kind: "number", defaultValue: 3.0, min: 0.5, max: 30, unit: "m"),
        FieldSchema(name: "width", kind: "number", defaultValue: 0.6, min: 0.15, max: 3.0, unit: "m"),
        FieldSchema(name: "height", kind: "number", defaultValue: 0.82, min: 0.2, max: 3.0, unit: "m"),
        FieldSchema(name: "sideGuides", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
      ]
    )
    // --- Science (Phase G8) ---
    registry["science.moleculeDataset"] = TypeDefinition(
      type: "science.moleculeDataset",
      typeVersion: 1,
      description: "Molecular dataset anchor holding stable atom IDs shared across representations",
      fields: [
        FieldSchema(name: "preset", kind: "string", defaultValue: "ethanol", min: nil, max: nil, unit: nil),
        FieldSchema(name: "structureId", kind: "string", defaultValue: "MOL-1", min: nil, max: nil, unit: nil),
        FieldSchema(name: "scale", kind: "number", defaultValue: 0.1, min: 0.005, max: 5.0, unit: nil),
      ]
    )
    registry["science.representation"] = TypeDefinition(
      type: "science.representation",
      typeVersion: 1,
      description: "Switchable molecular representation preserving atom IDs",
      fields: [
        FieldSchema(name: "style", kind: "string", defaultValue: "ball-and-stick", min: nil, max: nil, unit: nil),
        FieldSchema(name: "colorScheme", kind: "string", defaultValue: "cpk", min: nil, max: nil, unit: nil),
        FieldSchema(name: "scale", kind: "number", defaultValue: 0.1, min: 0.005, max: 5.0, unit: nil),
      ]
    )
    registry["science.scalarField"] = TypeDefinition(
      type: "science.scalarField",
      typeVersion: 1,
      description: "Parametric 3D scalar isosurface field",
      fields: [
        FieldSchema(name: "preset", kind: "string", defaultValue: "gyroid", min: nil, max: nil, unit: nil),
        FieldSchema(name: "isoLevel", kind: "number", defaultValue: 0.0, min: -10, max: 10, unit: nil),
        FieldSchema(name: "resolution", kind: "integer", defaultValue: 14, min: 8, max: 48, unit: nil),
        FieldSchema(name: "bounds", kind: "number", defaultValue: 1.0, min: 0.1, max: 20, unit: "m"),
        FieldSchema(name: "colormap", kind: "string", defaultValue: "viridis", min: nil, max: nil, unit: nil),
        FieldSchema(name: "unit", kind: "string", defaultValue: "", min: nil, max: nil, unit: nil),
      ]
    )
    // --- Electronics (Phase G8) ---
    registry["electronics.pcbBoard"] = TypeDefinition(
      type: "electronics.pcbBoard",
      typeVersion: 1,
      description: "Parametric FR4 printed circuit board",
      fields: [
        FieldSchema(name: "width", kind: "number", defaultValue: 0.095, min: 0.01, max: 1.0, unit: "m"),
        FieldSchema(name: "depth", kind: "number", defaultValue: 0.07, min: 0.01, max: 1.0, unit: "m"),
        FieldSchema(name: "thickness", kind: "number", defaultValue: 0.0016, min: 0.0004, max: 0.01, unit: "m"),
        FieldSchema(name: "cornerRadius", kind: "number", defaultValue: 0.002, min: 0, max: 0.05, unit: "m"),
      ]
    )
    registry["electronics.connector"] = TypeDefinition(
      type: "electronics.connector",
      typeVersion: 1,
      description: "Parametric PCB connector with designator and net",
      fields: [
        FieldSchema(name: "kind", kind: "string", defaultValue: "jst-xh", min: nil, max: nil, unit: nil),
        FieldSchema(name: "poles", kind: "integer", defaultValue: 4, min: 2, max: 16, unit: nil),
        FieldSchema(name: "designator", kind: "string", defaultValue: "J1", min: nil, max: nil, unit: nil),
        FieldSchema(name: "net", kind: "string", defaultValue: "SIG", min: nil, max: nil, unit: nil),
      ]
    )
    registry["electronics.wire"] = TypeDefinition(
      type: "electronics.wire",
      typeVersion: 1,
      description: "Parametric wire whose endpoints follow connected connectors while preserving net",
      fields: [
        FieldSchema(name: "from", kind: "vec3", defaultValue: [0.0, 0.002, 0.0], min: nil, max: nil, unit: "m"),
        FieldSchema(name: "to", kind: "vec3", defaultValue: [0.03, 0.002, 0.0], min: nil, max: nil, unit: "m"),
        FieldSchema(name: "archHeight", kind: "number", defaultValue: 0.01, min: 0, max: 0.2, unit: "m"),
        FieldSchema(name: "radius", kind: "number", defaultValue: 0.0005, min: 0.0001, max: 0.01, unit: "m"),
        FieldSchema(name: "net", kind: "string", defaultValue: "SIG", min: nil, max: nil, unit: nil),
      ]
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
        let enumVals = Self.enumValuesFor(def.type, f.name)
        var d: [String: Any] = [
          "name": f.name,
          "kind": enumVals != nil ? "enum" : f.kind,
          "default": f.defaultValue,
        ]
        if let lo = f.min { d["min"] = lo }
        if let hi = f.max { d["max"] = hi }
        if let u = f.unit { d["unit"] = u }
        if let vals = enumVals { d["values"] = vals }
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
        let sv = XRJSON.number(obj["schemaVersion"]), Int(sv) == 1,
        let loadedNodes = obj["nodes"] as? [String: [String: Any]]
      else {
        return encodeJson(["ok": false, "code": "VALIDATION_ERROR", "error": "Invalid document JSON"])
      }
      if loadedNodes.count > Self.maxNodes {
        return encodeJson(["ok": false, "code": "VALIDATION_ERROR", "error": "Exceeded maxNodes"])
      }
      var validatedNodes: [String: [String: Any]] = [:]
      for (id, rawNode) in loadedNodes {
        let ty = XRJSON.string(rawNode["type"]) ?? ""
        guard let def = registry[ty] else {
          return encodeJson(["ok": false, "code": "UNKNOWN_TYPE", "error": "Unknown node type \"\(ty)\" on node \"\(id)\""])
        }
        let rawProps = rawNode["props"] as? [String: Any] ?? [:]
        switch validateProps(def, rawProps) {
        case .failure(let err):
          return encodeJson(["ok": false, "code": "VALIDATION_ERROR", "error": err.message])
        case .success(let normProps):
          if let tr = rawNode["transform"], !(tr is NSNull), let err = validateTransform(tr) {
            return encodeJson(["ok": false, "code": "VALIDATION_ERROR", "error": err])
          }
          if let mat = rawNode["material"], !(mat is NSNull), let err = validateMaterial(mat) {
            return encodeJson(["ok": false, "code": "VALIDATION_ERROR", "error": err])
          }
          var copy = rawNode
          copy["id"] = id
          copy["type"] = def.type
          copy["props"] = normProps
          validatedNodes[id] = copy
        }
      }
      if let (code, err) = checkAcyclic(validatedNodes) {
        return encodeJson(["ok": false, "code": code, "error": err])
      }
      undoStack.removeAll()
      redoStack.removeAll()
      var sanitizedDoc = obj
      sanitizedDoc["nodes"] = validatedNodes
      restoreFrom(sanitizedDoc)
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
    var lines = ["// SemanticDocument \"\(Self.sanitizeComment(documentId))\" rev=\(revision)"]
    let ordered = topologicalOrder(nodes)
    var vars: [String: String] = [:]
    for (i, id) in ordered.enumerated() { vars[id] = "n_\(i)" }

    for id in ordered {
      guard let n = nodes[id], let v = vars[id] else { continue }
      let ty = n["type"] as? String ?? ""
      let props = n["props"] as? [String: Any] ?? [:]
      let mat = n["material"] as? [String: Any] ?? [:]
      let (defCol, defRough, defMetal) = Self.defaultMaterialFor(ty)
      let color: String
      if let cStr = XRJSON.string(mat["color"]) {
        color = encodeJsonString(cStr)
      } else if let cNum = XRJSON.number(mat["color"]), cNum.isFinite {
        color = String(Int(cNum))
      } else {
        color = String(defCol)
      }
      let rough = XRJSON.number(mat["roughness"]).flatMap { $0.isFinite ? $0 : nil } ?? defRough
      let metal = XRJSON.number(mat["metalness"]).flatMap { $0.isFinite ? $0 : nil } ?? defMetal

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
      case "mechanical.spurGear":
        let teeth = (props["teeth"] as? NSNumber)?.intValue ?? 20
        let mod = (props["module"] as? NSNumber)?.doubleValue ?? 0.006
        let fw = (props["faceWidth"] as? NSNumber)?.doubleValue ?? 0.02
        let br = (props["boreRadius"] as? NSNumber)?.doubleValue ?? 0.01
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({teeth: \(teeth), module: \(mod), faceWidth: \(fw), boreRadius: \(br)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
      case "architecture.wall":
        let len = (props["length"] as? NSNumber)?.doubleValue ?? 4.0
        let h = (props["height"] as? NSNumber)?.doubleValue ?? 2.8
        let t = (props["thickness"] as? NSNumber)?.doubleValue ?? 0.2
        var openings: [[String: Any]] = []
        for cid in nodes.keys.sorted() {
          guard let cn = nodes[cid],
            let rels = cn["relationships"] as? [[String: Any]],
            rels.contains(where: { ($0["kind"] as? String) == "hostedBy" && ($0["targetId"] as? String) == id })
          else { continue }
          let cp = cn["props"] as? [String: Any] ?? [:]
          var op: [String: Any] = [
            "x": (cp["offsetX"] as? NSNumber)?.doubleValue ?? 0.0,
            "y": (cp["sillHeight"] as? NSNumber)?.doubleValue ?? 0.9,
            "width": (cp["width"] as? NSNumber)?.doubleValue ?? 1.2,
            "height": (cp["height"] as? NSNumber)?.doubleValue ?? 1.2,
          ]
          if let arch = cp["arch"] as? String, arch != "none" { op["arch"] = arch }
          openings.append(op)
        }
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Architecture.WallGeometry({length: \(len), height: \(h), thickness: \(t), openings: \(encodeJson(openings))}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
      case "architecture.window":
        let w = (props["width"] as? NSNumber)?.doubleValue ?? 1.2192
        let h = (props["height"] as? NSNumber)?.doubleValue ?? 1.2192
        let style = props["style"] as? String ?? "arched"
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Architecture.WindowGeometry({width: \(w), height: \(h), style: \(encodeJsonString(style))}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        if let rels = n["relationships"] as? [[String: Any]],
          rels.contains(where: { ($0["kind"] as? String) == "hostedBy" })
        {
          let ox = (props["offsetX"] as? NSNumber)?.doubleValue ?? 0.0
          let sy = (props["sillHeight"] as? NSNumber)?.doubleValue ?? 0.9
          lines.append("\(v).position.set(\(ox), \(sy), 0);")
        }
      case "interior.cabinet":
        let w = (props["width"] as? NSNumber)?.doubleValue ?? 0.8
        let h = (props["height"] as? NSNumber)?.doubleValue ?? 0.9
        let d = (props["depth"] as? NSNumber)?.doubleValue ?? 0.6
        let doors = (props["doors"] as? NSNumber)?.intValue ?? 2
        let drawers = (props["drawers"] as? NSNumber)?.intValue ?? 1
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Interior.CabinetGeometry({width: \(w), height: \(h), depth: \(d), doors: \(doors), drawers: \(drawers)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
      case "industrial.pump":
        let suc = encodeJsonString(props["suctionSize"] as? String ?? "DN80")
        let dis = encodeJsonString(props["dischargeSize"] as? String ?? "DN50")
        let kw = (props["motorPowerKw"] as? NSNumber)?.doubleValue ?? 7.5
        let cr = (props["casingRadius"] as? NSNumber)?.doubleValue ?? 0.18
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Industrial.CentrifugalPumpGeometry({suctionSize: \(suc), dischargeSize: \(dis), motorPowerKw: \(kw), casingRadius: \(cr)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
      case "industrial.valve":
        let kind = encodeJsonString(props["kind"] as? String ?? "butterfly")
        let sz = encodeJsonString(props["size"] as? String ?? "DN50")
        let of = (props["openFraction"] as? NSNumber)?.doubleValue ?? 0.5
        let act = (props["includeActuator"] as? Bool) ?? true
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Industrial.ValveGeometry({kind: \(kind), size: \(sz), openFraction: \(of), includeActuator: \(act)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
      case "industrial.pipeRun":
        let sz = encodeJsonString(props["size"] as? String ?? "DN50")
        let br = XRJSON.number(props["bendRadius"]) ?? 0.15
        let fl = XRJSON.bool(props["flangedEnds"]) ?? true
        var startExpr = encodeJson(props["startPoint"] ?? [0.0, 0.4, 0.0])
        var endExpr = encodeJson(props["endPoint"] ?? [1.5, 0.4, 0.0])
        var hasAttached = false
        var parentVar: String?
        if let rels = n["relationships"] as? [[String: Any]] {
          for r in rels {
            let rk = r["kind"] as? String ?? ""
            if (rk == "containedBy" || rk == "hostedBy"), let tid = r["targetId"] as? String {
              parentVar = vars[tid]
            }
            guard rk == "attachedTo", let tid = r["targetId"] as? String, let tv = vars[tid] else { continue }
            let cf = r["childFrame"] as? String ?? "start"
            if cf == "start" || cf == "inlet" {
              let fk = encodeJsonString(r["parentFrame"] as? String ?? "discharge")
              startExpr = "(() => { scene.updateMatrixWorld(true); \(tv).updateMatrixWorld(true); const _f = \(tv).geometry?.userData?.frames?.[\(fk)] ?? \(tv).userData?.frames?.[\(fk)]; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4(\(tv).matrixWorld); return [_v.x, _v.y, _v.z]; })()"
              hasAttached = true
            } else if cf == "end" || cf == "outlet" {
              let fk = encodeJsonString(r["parentFrame"] as? String ?? "inlet")
              endExpr = "(() => { scene.updateMatrixWorld(true); \(tv).updateMatrixWorld(true); const _f = \(tv).geometry?.userData?.frames?.[\(fk)] ?? \(tv).userData?.frames?.[\(fk)]; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4(\(tv).matrixWorld); return [_v.x, _v.y, _v.z]; })()"
              hasAttached = true
            }
          }
        }
        let l0 = (hasAttached && parentVar != nil)
          ? "(() => { scene.updateMatrixWorld(true); \(parentVar!).updateMatrixWorld(true); const _inv = \(parentVar!).matrixWorld.clone().invert(); const _v = new THREE.Vector3(\(v)_p0[0], \(v)_p0[1], \(v)_p0[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; })()"
          : "\(v)_p0"
        let l1 = (hasAttached && parentVar != nil)
          ? "(() => { scene.updateMatrixWorld(true); \(parentVar!).updateMatrixWorld(true); const _inv = \(parentVar!).matrixWorld.clone().invert(); const _v = new THREE.Vector3(\(v)_p1[0], \(v)_p1[1], \(v)_p1[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; })()"
          : "\(v)_p1"
        lines.append("const \(v)_p0 = \(startExpr);")
        lines.append("const \(v)_p1 = \(endExpr);")
        lines.append("const \(v)_wp = (() => { const a = \(l0), b = \(l1); const dx = Math.abs(b[0]-a[0]), dy = Math.abs(b[1]-a[1]), dz = Math.abs(b[2]-a[2]); const d = (dx>1e-4?1:0)+(dy>1e-4?1:0)+(dz>1e-4?1:0); if (d<=1) return (dx+dy+dz<1e-4)?[a,[a[0]+0.5,a[1],a[2]]]:[a,b]; const m=[a[0],b[1],a[2]]; return (dx>1e-4&&dz>1e-4)?[a,m,[b[0],b[1],a[2]],b]:[a,m,b]; })();")
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Industrial.PipeRunGeometry({size: \(sz), waypoints: \(v)_wp, bendRadius: \(br), flangedEnds: \(fl)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        lines.append("\(v).userData = {endpoints: {start: \(v)_p0, end: \(v)_p1}};")
      case "industrial.conveyor":
        let kind = encodeJsonString(props["kind"] as? String ?? "belt")
        let len = (props["length"] as? NSNumber)?.doubleValue ?? 3.0
        let w = (props["width"] as? NSNumber)?.doubleValue ?? 0.6
        let h = (props["height"] as? NSNumber)?.doubleValue ?? 0.82
        let sg = (props["sideGuides"] as? Bool) ?? true
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Industrial.ConveyorGeometry({kind: \(kind), length: \(len), width: \(w), height: \(h), sideGuides: \(sg)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
      case "science.moleculeDataset":
        let atomIds = extractDatasetAtomIds(n)
        let ud: [String: Any] = [
          "structureId": props["structureId"] as? String ?? "MOL-1",
          "preset": props["preset"] as? String ?? "ethanol",
          "atomIds": atomIds,
        ]
        lines.append("const \(v) = new THREE.Group();")
        lines.append("\(v).userData = \(encodeJson(ud));")
      case "science.representation":
        let style = props["style"] as? String ?? "ball-and-stick"
        let scheme = props["colorScheme"] as? String ?? "cpk"
        let sc = (props["scale"] as? NSNumber)?.doubleValue ?? 0.1
        var dsNode: [String: Any]?
        var dsId: String?
        if let rels = n["relationships"] as? [[String: Any]] {
          for r in rels {
            if let tid = r["targetId"] as? String,
              let cand = nodes[tid],
              (cand["type"] as? String) == "science.moleculeDataset"
            {
              dsNode = cand
              dsId = tid
              break
            }
          }
        }
        let atomIds = dsNode.map { extractDatasetAtomIds($0) } ?? []
        let dsObj = dsNode?["dataset"] as? [String: Any]
        let metaObj: [String: Any] = [
          "style": style,
          "datasetId": dsId ?? NSNull(),
          "atomIds": atomIds,
        ]
        if style == "ribbon" {
          func validVec3(_ raw: Any?) -> [Double]? {
            guard let arr = raw as? [Any], arr.count == 3 else { return nil }
            var nums: [Double] = []
            for el in arr {
              guard let n = XRJSON.number(el), n.isFinite else { return nil }
              nums.append(n)
            }
            return nums
          }
          var pts: [[Double]] = []
          if let ca = dsObj?["caPoints"] as? [Any] {
            pts = ca.compactMap { validVec3($0) }
          }
          if pts.count < 2, let atoms = dsObj?["atoms"] as? [[String: Any]] {
            pts = atoms.compactMap { validVec3($0["position"]) }
          }
          if pts.count < 2 {
            pts = [[-3, 0, 0], [-1.5, 1.2, 0.8], [0, 0.2, 1.6], [1.5, -1.1, 0.8], [3, 0, 0]]
          }
          var opts: [String: Any] = [
            "points": pts,
            "scale": sc,
            "colorScheme": scheme == "cpk" ? "spectrum" : scheme,
          ]
          if let spans = dsObj?["spans"] as? [[String: Any]], !spans.isEmpty {
            opts["spans"] = spans
          }
          lines.append(
            "const \(v) = new THREE.Mesh(new THREE.Science.RibbonGeometry(\(encodeJson(opts))), new THREE.MeshStandardMaterial({color: \(color), vertexColors: true, roughness: \(rough), metalness: \(metal)}));"
          )
          lines.append("\(v).userData = Object.assign(\(v).userData || {}, \(encodeJson(metaObj)));")
        } else {
          var molOpts: [String: Any] = [
            "name": id,
            "style": style,
            "scale": sc,
            "sphereSegments": 10,
          ]
          if let layer = n["layer"] as? String { molOpts["layer"] = layer }
          if let atoms = dsObj?["atoms"] as? [[String: Any]], !atoms.isEmpty {
            molOpts["atoms"] = atoms
            if let bonds = dsObj?["bonds"] { molOpts["bonds"] = bonds }
          } else {
            let dsProps = dsNode?["props"] as? [String: Any]
            molOpts["preset"] = (dsProps?["preset"] as? String) ?? "ethanol"
          }
          lines.append("const \(v)_mat = new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)});")
          lines.append("const \(v) = THREE.Science.createMoleculeGroup(\(encodeJson(molOpts)), {atom: \(v)_mat, bond: \(v)_mat});")
          lines.append("\(v).userData = Object.assign(\(v).userData || {}, \(encodeJson(metaObj)));")
        }
      case "science.scalarField":
        let cm = props["colormap"] as? String ?? "viridis"
        var opts: [String: Any] = [
          "preset": props["preset"] as? String ?? "gyroid",
          "isoLevel": XRJSON.number(props["isoLevel"]) ?? 0.0,
          "resolution": Int(XRJSON.number(props["resolution"]) ?? 14),
          "bounds": XRJSON.number(props["bounds"]) ?? 1.0,
          "colormap": cm,
          "vertexColors": true,
        ]
        var sfMeta: [String: Any] = ["colormap": cm]
        if let u = props["unit"] as? String, !u.isEmpty {
          opts["unit"] = u
          sfMeta["unit"] = u
        }
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Science.IsoSurfaceGeometry(\(encodeJson(opts))), new THREE.MeshStandardMaterial({color: \(color), vertexColors: true, roughness: \(rough), metalness: \(metal)}));"
        )
        lines.append("\(v).userData = \(encodeJson(sfMeta));")
      case "electronics.pcbBoard":
        let w = (props["width"] as? NSNumber)?.doubleValue ?? 0.095
        let d = (props["depth"] as? NSNumber)?.doubleValue ?? 0.07
        let t = (props["thickness"] as? NSNumber)?.doubleValue ?? 0.0016
        let cr = (props["cornerRadius"] as? NSNumber)?.doubleValue ?? 0.002
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Electronics.PcbBoardGeometry({width: \(w), depth: \(d), thickness: \(t), cornerRadius: \(cr)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
      case "electronics.connector":
        let kind = encodeJsonString(props["kind"] as? String ?? "jst-xh")
        let poles = (props["poles"] as? NSNumber)?.intValue ?? 4
        let des = encodeJsonString(props["designator"] as? String ?? "J1")
        let net = encodeJsonString(props["net"] as? String ?? "SIG")
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Electronics.ConnectorGeometry({kind: \(kind), poles: \(poles)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        lines.append("\(v).userData = {designator: \(des), net: \(net)};")
      case "electronics.wire":
        let ah = XRJSON.number(props["archHeight"]) ?? 0.01
        let rad = XRJSON.number(props["radius"]) ?? 0.0005
        let net = encodeJsonString(props["net"] as? String ?? "SIG")
        var fromExpr = encodeJson(props["from"] ?? [0.0, 0.002, 0.0])
        var toExpr = encodeJson(props["to"] ?? [0.03, 0.002, 0.0])
        var hasAttached = false
        var parentVar: String?
        if let rels = n["relationships"] as? [[String: Any]] {
          for r in rels {
            let rk = r["kind"] as? String ?? ""
            if (rk == "containedBy" || rk == "hostedBy"), let tid = r["targetId"] as? String {
              parentVar = vars[tid]
            }
            guard rk == "attachedTo", let tid = r["targetId"] as? String, let tv = vars[tid] else { continue }
            let cf = r["childFrame"] as? String ?? "start"
            let fk = encodeJsonString(r["parentFrame"] as? String ?? "mate")
            let expr = "(() => { scene.updateMatrixWorld(true); \(tv).updateMatrixWorld(true); const _f = \(tv).geometry?.userData?.frames?.[\(fk)] ?? \(tv).userData?.frames?.[\(fk)]; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4(\(tv).matrixWorld); return [_v.x, _v.y, _v.z]; })()"
            if cf == "start" || cf == "from" {
              fromExpr = expr
              hasAttached = true
            } else if cf == "end" || cf == "to" {
              toExpr = expr
              hasAttached = true
            }
          }
        }
        let la = (hasAttached && parentVar != nil)
          ? "(() => { scene.updateMatrixWorld(true); \(parentVar!).updateMatrixWorld(true); const _inv = \(parentVar!).matrixWorld.clone().invert(); const _v = new THREE.Vector3(\(v)_a[0], \(v)_a[1], \(v)_a[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; })()"
          : "\(v)_a"
        let lb = (hasAttached && parentVar != nil)
          ? "(() => { scene.updateMatrixWorld(true); \(parentVar!).updateMatrixWorld(true); const _inv = \(parentVar!).matrixWorld.clone().invert(); const _v = new THREE.Vector3(\(v)_b[0], \(v)_b[1], \(v)_b[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; })()"
          : "\(v)_b"
        lines.append("const \(v)_a = \(fromExpr);")
        lines.append("const \(v)_b = \(toExpr);")
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Electronics.WireHarnessGeometry({from: \(la), to: \(lb), archHeight: \(ah), radius: \(rad)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        lines.append("\(v).userData = {net: \(net), endpoints: {from: \(v)_a, to: \(v)_b}};")
      default:
        lines.append("const \(v) = new THREE.Group();")
      }
      lines.append("\(v).name = \(encodeJsonString(id));")
      var semUd: [String: Any] = ["semanticId": id, "semanticType": ty]
      if let layer = XRJSON.string(n["layer"]) { semUd["layer"] = layer }
      lines.append("\(v).userData = Object.assign(\(v).userData || {}, \(encodeJson(semUd)));")
      let isEndpointRouted = (ty == "industrial.pipeRun" || ty == "electronics.wire")
      let hasAttachedEndpoints =
        isEndpointRouted
        && ((n["relationships"] as? [[String: Any]])?.contains(where: { ($0["kind"] as? String) == "attachedTo" }) ?? false)
      if !hasAttachedEndpoints, let tr = n["transform"] as? [String: Any] {
        if let p = tr["position"] as? [Any], p.count == 3,
          let px = XRJSON.number(p[0]), let py = XRJSON.number(p[1]), let pz = XRJSON.number(p[2])
        {
          lines.append("\(v).position.set(\(px), \(py), \(pz));")
        }
        if let r = tr["rotation"] as? [Any], r.count == 3,
          let rx = XRJSON.number(r[0]), let ry = XRJSON.number(r[1]), let rz = XRJSON.number(r[2])
        {
          lines.append("\(v).rotation.set(\(rx), \(ry), \(rz));")
        }
        if let s = tr["scale"] as? [Any], s.count == 3,
          let sx = XRJSON.number(s[0]), let sy = XRJSON.number(s[1]), let sz = XRJSON.number(s[2])
        {
          lines.append("\(v).scale.set(\(sx), \(sy), \(sz));")
        }
      }
      if !isEndpointRouted,
        let rels = n["relationships"] as? [[String: Any]],
        let att = rels.first(where: { ($0["kind"] as? String) == "attachedTo" }),
        let targetId = att["targetId"] as? String,
        let tv = vars[targetId]
      {
        let cf = encodeJsonString(att["childFrame"] as? String ?? "base")
        let pf = encodeJsonString(att["parentFrame"] as? String ?? "top")
        lines.append("THREE.Frames.attach(\(v), \(cf), \(tv), \(pf));")
      } else if let rels = n["relationships"] as? [[String: Any]],
        let contain = rels.first(where: { ($0["kind"] as? String) == "containedBy" || ($0["kind"] as? String) == "hostedBy" }),
        let targetId = contain["targetId"] as? String,
        let tv = vars[targetId]
      {
        lines.append("\(tv).add(\(v));")
      } else {
        lines.append("scene.add(\(v));")
      }
    }
    return lines
      .joined(separator: "\n")
      .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
      .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
      .replacingOccurrences(of: "</", with: "<\\/")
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
          if let tr = n["transform"], !(tr is NSNull), let err = validateTransform(tr) {
            return ["ok": false, "code": "VALIDATION_ERROR", "error": err]
          }
          if let mat = n["material"], !(mat is NSNull), let err = validateMaterial(mat) {
            return ["ok": false, "code": "VALIDATION_ERROR", "error": err]
          }
          var nodeObj: [String: Any] = [
            "id": id,
            "type": def.type,
            "typeVersion": def.typeVersion,
            "props": props,
          ]
          if let tr = n["transform"], !(tr is NSNull) { nodeObj["transform"] = tr }
          if let rels = n["relationships"], !(rels is NSNull) { nodeObj["relationships"] = rels }
          if let mat = n["material"], !(mat is NSNull) { nodeObj["material"] = mat }
          if let layer = XRJSON.string(n["layer"]) { nodeObj["layer"] = layer }
          if let dataset = n["dataset"], !(dataset is NSNull) { nodeObj["dataset"] = dataset }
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
        if let tr = op["transform"], !(tr is NSNull) {
          if let err = validateTransform(tr) {
            return ["ok": false, "code": "VALIDATION_ERROR", "error": err]
          }
          existing["transform"] = tr
        } else {
          existing.removeValue(forKey: "transform")
        }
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
      case "setMaterial":
        let id = op["id"] as? String ?? ""
        guard var existing = candidate[id] else {
          return ["ok": false, "code": "NOT_FOUND", "error": "Unknown node id \"\(id)\""]
        }
        if let mat = op["material"], !(mat is NSNull) {
          if let err = validateMaterial(mat) {
            return ["ok": false, "code": "VALIDATION_ERROR", "error": err]
          }
          existing["material"] = mat
        } else {
          existing.removeValue(forKey: "material")
        }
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

  private static func enumValuesFor(_ nodeType: String, _ field: String) -> [String]? {
    switch (nodeType, field) {
    case ("architecture.window", "style"):
      return ["fixed", "casement", "double-hung", "arched"]
    case ("architecture.window", "arch"):
      return ["none", "semicircular", "segmental", "pointed"]
    case ("industrial.pump", "suctionSize"),
      ("industrial.pump", "dischargeSize"),
      ("industrial.valve", "size"),
      ("industrial.pipeRun", "size"):
      return ["DN25", "DN40", "DN50", "DN80", "DN100", "DN150", "DN200"]
    case ("industrial.valve", "kind"):
      return ["gate-handwheel", "ball-lever", "butterfly", "pneumatic-control", "check"]
    case ("industrial.conveyor", "kind"):
      return ["roller", "belt"]
    case ("science.moleculeDataset", "preset"):
      return ["water", "methane", "ammonia", "co2", "ethene", "benzene", "ethanol", "cyclohexane", "caffeine"]
    case ("science.representation", "style"):
      return ["ball-and-stick", "space-filling", "licorice", "ribbon"]
    case ("science.representation", "colorScheme"):
      return ["cpk", "secondary", "spectrum"]
    case ("science.scalarField", "preset"):
      return ["gyroid", "schwarz-p", "schwarz-d", "pi-orbital", "sp3-hybrid", "dipole-potential"]
    case ("science.scalarField", "colormap"):
      return ["viridis", "plasma", "turbo", "coolwarm", "plddt", "spectrum"]
    case ("electronics.connector", "kind"):
      return ["usb-c", "usb-a", "rj45", "barrel-jack", "sma", "terminal-block", "hdmi", "microsd", "jst-xh"]
    default:
      return nil
    }
  }

  private static func defaultMaterialFor(_ nodeType: String) -> (Int, Double, Double) {
    switch nodeType {
    case "architecture.wall": return (0xe8e4dc, 0.8, 0.0)
    case "architecture.window": return (0xf8fafc, 0.4, 0.1)
    case "interior.cabinet": return (0xb68b5e, 0.6, 0.05)
    case "industrial.pump": return (0x2563eb, 0.4, 0.65)
    case "industrial.valve": return (0xdc2626, 0.4, 0.6)
    case "industrial.pipeRun": return (0x94a3b8, 0.35, 0.75)
    case "industrial.conveyor": return (0x475569, 0.45, 0.6)
    case "science.representation": return (0xffffff, 0.38, 0.12)
    case "science.scalarField": return (0xffffff, 0.45, 0.1)
    case "electronics.pcbBoard": return (0x15803d, 0.55, 0.15)
    case "electronics.connector": return (0xe2e8f0, 0.45, 0.35)
    case "electronics.wire": return (0xef4444, 0.5, 0.1)
    default: return (0x94a3b8, 0.5, 0.1)
    }
  }

  private static func sanitizeComment(_ s: String) -> String {
    var out = ""
    for scalar in s.unicodeScalars {
      if scalar.value < 0x20 || scalar == "\u{2028}" || scalar == "\u{2029}" {
        out.append(" ")
      } else {
        out.unicodeScalars.append(scalar)
      }
    }
    return out.replacingOccurrences(of: "</", with: "<\\/")
  }

  private func validateTransform(_ raw: Any) -> String? {
    guard let tr = raw as? [String: Any] else { return "transform must be an object" }
    for key in ["position", "rotation", "scale"] {
      if let v = tr[key], !(v is NSNull) {
        guard let arr = v as? [Any], arr.count == 3,
          arr.allSatisfy({ XRJSON.number($0)?.isFinite == true })
        else {
          return "transform.\(key) must be finite [x, y, z]"
        }
      }
    }
    return nil
  }

  private func validateMaterial(_ raw: Any) -> String? {
    guard let m = raw as? [String: Any] else { return "material must be an object" }
    if let c = m["color"], !(c is NSNull) {
      let okNum = XRJSON.number(c)?.isFinite == true
      let okStr = XRJSON.string(c).map({ $0.count <= 64 }) ?? false
      if !okNum && !okStr {
        return "material.color must be a finite number or color string"
      }
    }
    for key in ["roughness", "metalness"] {
      if let v = m[key], !(v is NSNull) {
        guard let n = XRJSON.number(v), n.isFinite, n >= 0.0, n <= 1.0 else {
          return "material.\(key) must be a finite number in [0, 1]"
        }
      }
    }
    return nil
  }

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
        guard let num = XRJSON.number(v), num.isFinite else {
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
      } else if f.kind == "boolean" {
        guard let b = XRJSON.bool(v) else {
          return .failure(ValidationErr(message: "Property \"\(f.name)\" must be boolean"))
        }
        out[f.name] = b
      } else if f.kind == "vec3" {
        guard let rawArr = v as? [Any], rawArr.count == 3 else {
          return .failure(ValidationErr(message: "Property \"\(f.name)\" must be finite [x, y, z]"))
        }
        var nums: [Double] = []
        for elem in rawArr {
          guard let num = XRJSON.number(elem), num.isFinite else {
            return .failure(ValidationErr(message: "Property \"\(f.name)\" must be finite [x, y, z]"))
          }
          nums.append(num)
        }
        out[f.name] = nums
      } else if f.kind == "string" || f.kind == "enum" {
        guard let s = XRJSON.string(v) else {
          return .failure(ValidationErr(message: "Property \"\(f.name)\" must be a string"))
        }
        if let allowed = Self.enumValuesFor(def.type, f.name), !allowed.contains(s) {
          return .failure(ValidationErr(message: "Property \"\(f.name)\" value \"\(s)\" not in allowed enum \(allowed)"))
        }
        out[f.name] = s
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

  private func extractDatasetAtomIds(_ ds: [String: Any]) -> [String] {
    if let dataset = ds["dataset"] as? [String: Any],
      let atoms = dataset["atoms"] as? [[String: Any]],
      !atoms.isEmpty
    {
      return atoms.enumerated().map { idx, a in
        if let id = a["id"] as? String, !id.trimmingCharacters(in: .whitespaces).isEmpty {
          return id
        }
        let ch = a["chain"] as? String ?? "A"
        let rn = a["resName"] as? String ?? "MOL"
        let rs = (a["resSeq"] as? NSNumber)?.intValue ?? 1
        let an = (a["atomName"] as? String) ?? "\(a["element"] as? String ?? "C")\(idx + 1)"
        return "\(ch):\(rn)\(rs):\(an)"
      }
    }
    let props = ds["props"] as? [String: Any]
    let preset = props?["preset"] as? String ?? "ethanol"
    let sid = props?["structureId"] as? String ?? (ds["id"] as? String ?? "MOL-1")
    let counts = ["water": 3, "co2": 3, "ammonia": 4, "methane": 5, "ethene": 6, "benzene": 12, "ethanol": 9, "cyclohexane": 18, "caffeine": 24]
    let count = counts[preset] ?? 9
    return (1...count).map { "\(sid):\(preset):A\($0)" }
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
    var out = "\""
    for scalar in s.unicodeScalars {
      switch scalar {
      case "\\": out.append("\\\\")
      case "\"": out.append("\\\"")
      case "\n": out.append("\\n")
      case "\r": out.append("\\r")
      case "\t": out.append("\\t")
      case "\u{2028}": out.append("\\u2028")
      case "\u{2029}": out.append("\\u2029")
      default:
        if scalar.value < 0x20 {
          out.append(String(format: "\\u%04x", scalar.value))
        } else {
          out.unicodeScalars.append(scalar)
        }
      }
    }
    out.append("\"")
    return out.replacingOccurrences(of: "</", with: "<\\/")
  }
}
