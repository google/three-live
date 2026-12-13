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

/// Errors thrown when registering an invalid semantic domain-type pack.
public enum SemanticDomainPackError: Error, LocalizedError, Equatable {
  case invalidIdentifier(String)
  case limitExceeded(String)

  public var errorDescription: String? {
    switch self {
    case .invalidIdentifier(let msg), .limitExceeded(let msg):
      return msg
    }
  }
}

/// Named bundle of pluggable Layer 4 or third-party semantic node types.
public struct SemanticDomainPack: @unchecked Sendable {
  public let name: String
  public let types: [SemanticSceneDocument.TypeDefinition]

  public init(name: String, types: [SemanticSceneDocument.TypeDefinition]) {
    self.name = name
    self.types = types
  }
}

/// Phase N4 Semantic Scene Document on iOS / visionOS.
///
/// Implements the shared JSON host API (`get`, `find`, `describeType`, `listTypes`,
/// `apply`, `undo`, `redo`, `serialize`, `load`, `toScript`) with atomic transactions,
/// stale-revision conflict rejection, acyclic relationship validation, bounded undo/redo,
/// per-document isolation, and full-rebuild compilation through `ThreeCompiler.compile`.
public final class SemanticSceneDocument {

  public static let maxUndoDepth = 32
  public static let maxNodes = 1024
  public static let maxDomainPacks = 64
  public static let maxDomainPackNameLength = 128

  public struct DefaultMaterial: Sendable, Equatable {
    public static let standard = DefaultMaterial(color: 0x94a3b8, roughness: 0.5, metalness: 0.1)
    public let color: Int
    public let roughness: Double
    public let metalness: Double

    public init(color: Int = 0x94a3b8, roughness: Double = 0.5, metalness: Double = 0.1) {
      self.color = color
      self.roughness = roughness
      self.metalness = metalness
    }
  }

  public struct ScriptEmitContext: @unchecked Sendable {
    public let id: String
    public let node: [String: Any]
    public let props: [String: Any]
    public let varName: String
    public let nodes: [String: [String: Any]]
    public let vars: [String: String]
    public let color: String
    public let roughness: Double
    public let metalness: Double

    public init(
      id: String,
      node: [String: Any],
      props: [String: Any],
      varName: String,
      nodes: [String: [String: Any]],
      vars: [String: String],
      color: String,
      roughness: Double,
      metalness: Double
    ) {
      self.id = id
      self.node = node
      self.props = props
      self.varName = varName
      self.nodes = nodes
      self.vars = vars
      self.color = color
      self.roughness = roughness
      self.metalness = metalness
    }
  }

  public struct FieldSchema: @unchecked Sendable {
    public let name: String
    public let kind: String
    public let defaultValue: Any
    public let min: Double?
    public let max: Double?
    public let unit: String?
    public let enumValues: [String]?

    public init(
      name: String,
      kind: String,
      defaultValue: Any,
      min: Double? = nil,
      max: Double? = nil,
      unit: String? = nil,
      enumValues: [String]? = nil
    ) {
      self.name = name
      self.kind = kind
      self.defaultValue = defaultValue
      self.min = min
      self.max = max
      self.unit = unit
      self.enumValues = enumValues
    }
  }

  public struct TypeDefinition: @unchecked Sendable {
    public let type: String
    public let typeVersion: Int
    public let description: String
    public let fields: [FieldSchema]
    public let defaultMaterial: DefaultMaterial
    public let endpointRouted: Bool
    public let emitScript: (@Sendable (ScriptEmitContext) -> [String])?

    public init(
      type: String,
      typeVersion: Int,
      description: String,
      fields: [FieldSchema],
      defaultMaterial: DefaultMaterial = .standard,
      endpointRouted: Bool = false,
      emitScript: (@Sendable (ScriptEmitContext) -> [String])? = nil
    ) {
      self.type = type
      self.typeVersion = typeVersion
      self.description = description
      self.fields = fields
      self.defaultMaterial = defaultMaterial
      self.endpointRouted = endpointRouted
      self.emitScript = emitScript
    }
  }

  private final class GlobalPackRegistry: @unchecked Sendable {
    static let shared = GlobalPackRegistry()
    private let lock = NSLock()
    private var packs: [SemanticDomainPack] = []

    func registerAll(_ newPacks: [SemanticDomainPack]) throws {
      let normalized = try newPacks.map { try SemanticSceneDocument.normalizePack($0) }
      lock.lock()
      defer { lock.unlock() }
      var newNames = Set<String>()
      for p in normalized {
        if !packs.contains(where: { $0.name == p.name }) {
          newNames.insert(p.name)
        }
      }
      guard packs.count + newNames.count <= SemanticSceneDocument.maxDomainPacks else {
        throw SemanticDomainPackError.limitExceeded(
          "Cannot register \(newNames.count) new semantic domain pack(s): limit of \(SemanticSceneDocument.maxDomainPacks) packs exceeded (currently \(packs.count))"
        )
      }
      for p in normalized {
        if let idx = packs.firstIndex(where: { $0.name == p.name }) {
          packs[idx] = p
        } else {
          packs.append(p)
        }
      }
    }

    func unregister(named name: String) -> Bool {
      let trimmed = SemanticSceneDocument.trimIdentifier(name)
      guard !trimmed.isEmpty else { return false }
      lock.lock()
      defer { lock.unlock() }
      let before = packs.count
      packs.removeAll(where: { $0.name == trimmed })
      return packs.count != before
    }

    func clear() {
      lock.lock()
      defer { lock.unlock() }
      packs.removeAll()
    }

    func snapshot() -> [SemanticDomainPack] {
      lock.lock()
      defer { lock.unlock() }
      return packs
    }
  }

  private static let identifierTrimChars =
    CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}"))

  private static func trimIdentifier(_ raw: String) -> String {
    raw.trimmingCharacters(in: identifierTrimChars)
  }

  private static func validateIdentifier(_ raw: String, label: String) throws -> String {
    guard !raw.utf8.contains(0) else {
      throw SemanticDomainPackError.invalidIdentifier("\(label) must not contain NUL bytes")
    }
    let trimmed = trimIdentifier(raw)
    guard !trimmed.isEmpty, trimmed.unicodeScalars.count <= maxDomainPackNameLength else {
      throw SemanticDomainPackError.invalidIdentifier(
        "\(label) must be 1..\(maxDomainPackNameLength) characters"
      )
    }
    return trimmed
  }

  private static func normalizePack(_ pack: SemanticDomainPack) throws -> SemanticDomainPack {
    let name = try validateIdentifier(pack.name, label: "SemanticDomainPack.name")
    var seen = Set<String>()
    var normalized: [TypeDefinition] = []
    normalized.reserveCapacity(pack.types.count)
    for t in pack.types {
      let tn = try validateIdentifier(t.type, label: "TypeDefinition.type")
      guard seen.insert(tn).inserted else {
        throw SemanticDomainPackError.invalidIdentifier(
          "SemanticDomainPack '\(name)': duplicate semantic type '\(tn)'"
        )
      }
      if tn == t.type {
        normalized.append(t)
      } else {
        normalized.append(
          TypeDefinition(
            type: tn,
            typeVersion: t.typeVersion,
            description: t.description,
            fields: t.fields,
            defaultMaterial: t.defaultMaterial,
            endpointRouted: t.endpointRouted,
            emitScript: t.emitScript
          )
        )
      }
    }
    return SemanticDomainPack(name: name, types: normalized)
  }

  /// Atomically validates and registers (or replaces by name) a batch of pluggable semantic domain
  /// packs globally. Either all packs are registered or none are.
  public static func registerDomainPacks(_ packs: [SemanticDomainPack]) throws {
    try GlobalPackRegistry.shared.registerAll(packs)
  }

  /// Registers (or replaces by name) a pluggable semantic domain pack globally so subsequent
  /// `SemanticSceneDocument(documentId:)` instances include it automatically.
  public static func registerDomainPack(_ pack: SemanticDomainPack) throws {
    try GlobalPackRegistry.shared.registerAll([pack])
  }

  /// Removes a globally registered semantic domain pack by name.
  @discardableResult
  public static func unregisterDomainPack(named name: String) -> Bool {
    GlobalPackRegistry.shared.unregister(named: name)
  }

  /// Clears all globally registered semantic domain packs.
  public static func clearDomainPacks() {
    GlobalPackRegistry.shared.clear()
  }

  /// Names of all globally registered semantic domain packs in registration order.
  public static var registeredDomainPackNames: [String] {
    GlobalPackRegistry.shared.snapshot().map(\.name)
  }

  /// Creates a pure Layer 3 document containing only core types (ignores global domain packs).
  public static func core(documentId: String = "doc_default") -> SemanticSceneDocument {
    SemanticSceneDocument(documentId: documentId, includeRegisteredDomainPacks: false)
  }

  private var documentId: String
  private var revision: Int = 0
  private var lightingStale: Bool = false
  private var nodes: [String: [String: Any]] = [:]
  private var registry: [String: TypeDefinition] = [:]
  private var undoStack: [Data] = []
  private var redoStack: [Data] = []

  public init(
    documentId: String = "doc_default",
    includeRegisteredDomainPacks: Bool = true
  ) {
    self.documentId = documentId
    registerCoreTypes()
    if includeRegisteredDomainPacks {
      for pack in GlobalPackRegistry.shared.snapshot() {
        for def in pack.types { registry[def.type] = def }
      }
    }
  }

  /// Creates a document with core types, optionally globally registered packs, and the explicit
  /// `domainPacks` (throwing if any pack name or type name is invalid).
  public convenience init(
    documentId: String = "doc_default",
    includeRegisteredDomainPacks: Bool = true,
    domainPacks: [SemanticDomainPack]
  ) throws {
    self.init(
      documentId: documentId,
      includeRegisteredDomainPacks: includeRegisteredDomainPacks
    )
    for pack in domainPacks {
      try registerDomainPack(pack)
    }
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
      ],
      emitScript: { ctx in
        let w = (ctx.props["width"] as? NSNumber)?.doubleValue ?? 1.0
        let h = (ctx.props["height"] as? NSNumber)?.doubleValue ?? 1.0
        let d = (ctx.props["depth"] as? NSNumber)?.doubleValue ?? 1.0
        return [
          "const \(ctx.varName) = new THREE.Mesh(new THREE.BoxGeometry(\(w), \(h), \(d)), new THREE.MeshStandardMaterial({color: \(ctx.color), roughness: \(ctx.roughness), metalness: \(ctx.metalness)}));"
        ]
      }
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
      ],
      emitScript: { ctx in
        let rt = (ctx.props["radiusTop"] as? NSNumber)?.doubleValue ?? 0.5
        let rb = (ctx.props["radiusBottom"] as? NSNumber)?.doubleValue ?? 0.5
        let h = (ctx.props["height"] as? NSNumber)?.doubleValue ?? 1.0
        let segs = (ctx.props["radialSegments"] as? NSNumber)?.intValue ?? 24
        return [
          "const \(ctx.varName) = new THREE.Mesh(new THREE.CylinderGeometry(\(rt), \(rb), \(h), \(segs)), new THREE.MeshStandardMaterial({color: \(ctx.color), roughness: \(ctx.roughness), metalness: \(ctx.metalness)}));"
        ]
      }
    )
    registry["core.group"] = TypeDefinition(
      type: "core.group",
      typeVersion: 1,
      description: "Semantic grouping node",
      fields: [],
      emitScript: { ctx in
        ["const \(ctx.varName) = new THREE.Group();"]
      }
    )
  }

  /// Registers (or replaces) a semantic node type definition on this document instance.
  public func registerType(_ def: TypeDefinition) throws {
    let tn = try Self.validateIdentifier(def.type, label: "TypeDefinition.type")
    if tn == def.type {
      registry[tn] = def
    } else {
      registry[tn] = TypeDefinition(
        type: tn,
        typeVersion: def.typeVersion,
        description: def.description,
        fields: def.fields,
        defaultMaterial: def.defaultMaterial,
        endpointRouted: def.endpointRouted,
        emitScript: def.emitScript
      )
    }
  }

  /// Unregisters a node type definition from this document. Returns `true` if removed.
  @discardableResult
  public func unregisterType(_ typeName: String) -> Bool {
    let trimmed = Self.trimIdentifier(typeName)
    guard !trimmed.isEmpty else { return false }
    return registry.removeValue(forKey: trimmed) != nil
  }

  /// Atomically validates and registers all type definitions in `pack` on this document.
  public func registerDomainPack(_ pack: SemanticDomainPack) throws {
    let norm = try Self.normalizePack(pack)
    for def in norm.types {
      registry[def.type] = def
    }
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
        let isEnum = f.kind == "enum" || (f.kind == "string" && (f.enumValues?.isEmpty == false))
        var d: [String: Any] = [
          "name": f.name,
          "kind": isEnum ? "enum" : f.kind,
          "default": f.defaultValue,
        ]
        if let lo = f.min { d["min"] = lo }
        if let hi = f.max { d["max"] = hi }
        if let u = f.unit { d["unit"] = u }
        if isEnum { d["values"] = f.enumValues ?? [] }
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
      let def = registry[ty]
      let dm = def?.defaultMaterial ?? .standard
      let (defCol, defRough, defMetal) = (dm.color, dm.roughness, dm.metalness)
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

      if let emitter = def?.emitScript {
        let ctx = ScriptEmitContext(
          id: id,
          node: n,
          props: props,
          varName: v,
          nodes: nodes,
          vars: vars,
          color: color,
          roughness: rough,
          metalness: metal
        )
        lines.append(contentsOf: emitter(ctx))
      } else {
        lines.append("const \(v) = new THREE.Group();")
      }
      lines.append("\(v).name = \(encodeJsonString(id));")
      var semUd: [String: Any] = ["semanticId": id, "semanticType": ty]
      if let layer = XRJSON.string(n["layer"]) { semUd["layer"] = layer }
      lines.append("\(v).userData = Object.assign(\(v).userData || {}, \(encodeJson(semUd)));")
      let isEndpointRouted = def?.endpointRouted ?? false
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
        let allowed = f.enumValues ?? []
        if (f.kind == "enum" || !allowed.isEmpty) && !allowed.contains(s) {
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

  private func encodeJson(_ obj: Any) -> String { Self.encodeJson(obj) }

  public static func encodeJson(_ obj: Any) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: obj),
      let s = String(data: data, encoding: .utf8)
    else { return "{\"ok\":false,\"error\":\"Serialization failed\"}" }
    return s
  }

  private func encodeJsonString(_ s: String) -> String { Self.encodeJsonString(s) }

  public static func encodeJsonString(_ s: String) -> String {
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
