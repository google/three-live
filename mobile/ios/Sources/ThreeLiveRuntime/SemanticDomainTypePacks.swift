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

/// Layer 4 pluggable semantic domain-type packs for the first-party parametric kits
/// (`mechanical`, `architecture`, `interior`, `industrial`, `science`, `landscape`).
///
/// Kept separate from `SemanticSceneDocument` (Layer 3) so core semantic document storage,
/// transactions, and script generation have zero static dependency on domain kits.
public enum SemanticDomainTypePacks {
  private typealias FieldSchema = SemanticSceneDocument.FieldSchema
  private typealias TypeDefinition = SemanticSceneDocument.TypeDefinition
  private typealias DefaultMaterial = SemanticSceneDocument.DefaultMaterial

  private static let pipeSizes = ["DN25", "DN40", "DN50", "DN80", "DN100", "DN150", "DN200"]

  /// Mechanical domain kit semantic pack (`mechanical.spurGear`).
  public static let mechanical = SemanticDomainPack(
    name: "mechanical",
    types: [
    TypeDefinition(
      type: "mechanical.spurGear",
      typeVersion: 1,
      description: "Parametric involute spur gear",
      fields: [
        FieldSchema(name: "teeth", kind: "integer", defaultValue: 20, min: 6, max: 120, unit: nil),
        FieldSchema(name: "module", kind: "number", defaultValue: 0.006, min: 0.001, max: 0.1, unit: "m"),
        FieldSchema(name: "faceWidth", kind: "number", defaultValue: 0.02, min: 0.002, max: 0.5, unit: "m"),
        FieldSchema(name: "boreRadius", kind: "number", defaultValue: 0.01, min: 0, max: 0.5, unit: "m"),
      ],
      defaultMaterial: DefaultMaterial.standard,
      endpointRouted: false,
      emitScript: { ctx in
        var lines: [String] = []
        let props = ctx.props
        let v = ctx.varName
        let color = ctx.color
        let rough = ctx.roughness
        let metal = ctx.metalness
        let teeth = (props["teeth"] as? NSNumber)?.intValue ?? 20
        let mod = (props["module"] as? NSNumber)?.doubleValue ?? 0.006
        let fw = (props["faceWidth"] as? NSNumber)?.doubleValue ?? 0.02
        let br = (props["boreRadius"] as? NSNumber)?.doubleValue ?? 0.01
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({teeth: \(teeth), module: \(mod), faceWidth: \(fw), boreRadius: \(br)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        return lines
      }
    ),
    ]
  )

  /// Architecture domain kit semantic pack (`architecture.wall`, `architecture.window`).
  public static let architecture = SemanticDomainPack(
    name: "architecture",
    types: [
    TypeDefinition(
      type: "architecture.wall",
      typeVersion: 1,
      description: "Parametric wall hosting openings via hostedBy",
      fields: [
        FieldSchema(name: "length", kind: "number", defaultValue: 4.0, min: 0.3, max: 50, unit: "m"),
        FieldSchema(name: "height", kind: "number", defaultValue: 2.8, min: 0.5, max: 15, unit: "m"),
        FieldSchema(name: "thickness", kind: "number", defaultValue: 0.2, min: 0.05, max: 1.5, unit: "m"),
      ],
      defaultMaterial: DefaultMaterial(color: 0xe8e4dc, roughness: 0.8, metalness: 0.0),
      endpointRouted: false,
      emitScript: { ctx in
        var lines: [String] = []
        let id = ctx.id
        let props = ctx.props
        let v = ctx.varName
        let nodes = ctx.nodes
        let color = ctx.color
        let rough = ctx.roughness
        let metal = ctx.metalness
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
          "const \(v) = new THREE.Mesh(new THREE.Architecture.WallGeometry({length: \(len), height: \(h), thickness: \(t), openings: \(SemanticSceneDocument.encodeJson(openings))}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        return lines
      }
    ),
    TypeDefinition(
      type: "architecture.window",
      typeVersion: 1,
      description: "Parametric window hosted by architecture.wall",
      fields: [
        FieldSchema(name: "width", kind: "number", defaultValue: 1.2192, min: 0.3, max: 6.0, unit: "m"),
        FieldSchema(name: "height", kind: "number", defaultValue: 1.2192, min: 0.3, max: 4.0, unit: "m"),
        FieldSchema(name: "sillHeight", kind: "number", defaultValue: 0.9, min: 0, max: 4.0, unit: "m"),
        FieldSchema(name: "offsetX", kind: "number", defaultValue: 0.0, min: -25, max: 25, unit: "m"),
        FieldSchema(name: "style", kind: "string", defaultValue: "arched", min: nil, max: nil, unit: nil, enumValues: ["fixed", "casement", "double-hung", "arched"]),
        FieldSchema(name: "arch", kind: "string", defaultValue: "semicircular", min: nil, max: nil, unit: nil, enumValues: ["none", "semicircular", "segmental", "pointed"]),
      ],
      defaultMaterial: DefaultMaterial(color: 0xf8fafc, roughness: 0.4, metalness: 0.1),
      endpointRouted: false,
      emitScript: { ctx in
        var lines: [String] = []
        let n = ctx.node
        let props = ctx.props
        let v = ctx.varName
        let color = ctx.color
        let rough = ctx.roughness
        let metal = ctx.metalness
        let w = (props["width"] as? NSNumber)?.doubleValue ?? 1.2192
        let h = (props["height"] as? NSNumber)?.doubleValue ?? 1.2192
        let style = props["style"] as? String ?? "arched"
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Architecture.WindowGeometry({width: \(w), height: \(h), style: \(SemanticSceneDocument.encodeJsonString(style))}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        if let rels = n["relationships"] as? [[String: Any]],
          rels.contains(where: { ($0["kind"] as? String) == "hostedBy" })
        {
          let ox = (props["offsetX"] as? NSNumber)?.doubleValue ?? 0.0
          let sy = (props["sillHeight"] as? NSNumber)?.doubleValue ?? 0.9
          lines.append("\(v).position.set(\(ox), \(sy), 0);")
        }
        return lines
      }
    ),
    ]
  )

  /// Interior domain kit semantic pack (`interior.cabinet`).
  public static let interior = SemanticDomainPack(
    name: "interior",
    types: [
    TypeDefinition(
      type: "interior.cabinet",
      typeVersion: 1,
      description: "Parametric kitchen/millwork cabinet",
      fields: [
        FieldSchema(name: "width", kind: "number", defaultValue: 0.8, min: 0.2, max: 2.4, unit: "m"),
        FieldSchema(name: "height", kind: "number", defaultValue: 0.9, min: 0.3, max: 2.6, unit: "m"),
        FieldSchema(name: "depth", kind: "number", defaultValue: 0.6, min: 0.2, max: 1.2, unit: "m"),
        FieldSchema(name: "doors", kind: "integer", defaultValue: 2, min: 0, max: 4, unit: nil),
        FieldSchema(name: "drawers", kind: "integer", defaultValue: 1, min: 0, max: 6, unit: nil),
      ],
      defaultMaterial: DefaultMaterial(color: 0xb68b5e, roughness: 0.6, metalness: 0.05),
      endpointRouted: false,
      emitScript: { ctx in
        var lines: [String] = []
        let props = ctx.props
        let v = ctx.varName
        let color = ctx.color
        let rough = ctx.roughness
        let metal = ctx.metalness
        let w = (props["width"] as? NSNumber)?.doubleValue ?? 0.8
        let h = (props["height"] as? NSNumber)?.doubleValue ?? 0.9
        let d = (props["depth"] as? NSNumber)?.doubleValue ?? 0.6
        let doors = (props["doors"] as? NSNumber)?.intValue ?? 2
        let drawers = (props["drawers"] as? NSNumber)?.intValue ?? 1
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Interior.CabinetGeometry({width: \(w), height: \(h), depth: \(d), doors: \(doors), drawers: \(drawers)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        return lines
      }
    ),
    ]
  )

  /// Industrial domain kit semantic pack (`industrial.pump`, `valve`, `pipeRun`, `conveyor`).
  public static let industrial = SemanticDomainPack(
    name: "industrial",
    types: [
    TypeDefinition(
      type: "industrial.pump",
      typeVersion: 1,
      description: "Parametric centrifugal process pump",
      fields: [
        FieldSchema(name: "suctionSize", kind: "string", defaultValue: "DN80", min: nil, max: nil, unit: nil, enumValues: pipeSizes),
        FieldSchema(name: "dischargeSize", kind: "string", defaultValue: "DN50", min: nil, max: nil, unit: nil, enumValues: pipeSizes),
        FieldSchema(name: "motorPowerKw", kind: "number", defaultValue: 7.5, min: 0.5, max: 500, unit: "kW"),
        FieldSchema(name: "casingRadius", kind: "number", defaultValue: 0.18, min: 0.05, max: 1.5, unit: "m"),
      ],
      defaultMaterial: DefaultMaterial(color: 0x2563eb, roughness: 0.4, metalness: 0.65),
      endpointRouted: false,
      emitScript: { ctx in
        var lines: [String] = []
        let props = ctx.props
        let v = ctx.varName
        let color = ctx.color
        let rough = ctx.roughness
        let metal = ctx.metalness
        let suc = SemanticSceneDocument.encodeJsonString(props["suctionSize"] as? String ?? "DN80")
        let dis = SemanticSceneDocument.encodeJsonString(props["dischargeSize"] as? String ?? "DN50")
        let kw = (props["motorPowerKw"] as? NSNumber)?.doubleValue ?? 7.5
        let cr = (props["casingRadius"] as? NSNumber)?.doubleValue ?? 0.18
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Industrial.CentrifugalPumpGeometry({suctionSize: \(suc), dischargeSize: \(dis), motorPowerKw: \(kw), casingRadius: \(cr)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        return lines
      }
    ),
    TypeDefinition(
      type: "industrial.valve",
      typeVersion: 1,
      description: "Parametric process isolation/control valve",
      fields: [
        FieldSchema(name: "kind", kind: "string", defaultValue: "butterfly", min: nil, max: nil, unit: nil, enumValues: ["gate-handwheel", "ball-lever", "butterfly", "pneumatic-control", "check"]),
        FieldSchema(name: "size", kind: "string", defaultValue: "DN50", min: nil, max: nil, unit: nil, enumValues: pipeSizes),
        FieldSchema(name: "openFraction", kind: "number", defaultValue: 0.5, min: 0, max: 1, unit: nil),
        FieldSchema(name: "includeActuator", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
      ],
      defaultMaterial: DefaultMaterial(color: 0xdc2626, roughness: 0.4, metalness: 0.6),
      endpointRouted: false,
      emitScript: { ctx in
        var lines: [String] = []
        let props = ctx.props
        let v = ctx.varName
        let color = ctx.color
        let rough = ctx.roughness
        let metal = ctx.metalness
        let kind = SemanticSceneDocument.encodeJsonString(props["kind"] as? String ?? "butterfly")
        let sz = SemanticSceneDocument.encodeJsonString(props["size"] as? String ?? "DN50")
        let of = (props["openFraction"] as? NSNumber)?.doubleValue ?? 0.5
        let act = (props["includeActuator"] as? Bool) ?? true
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Industrial.ValveGeometry({kind: \(kind), size: \(sz), openFraction: \(of), includeActuator: \(act)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        return lines
      }
    ),
    TypeDefinition(
      type: "industrial.pipeRun",
      typeVersion: 1,
      description: "Parametric process pipe run whose endpoints follow connected pump/valve frames",
      fields: [
        FieldSchema(name: "size", kind: "string", defaultValue: "DN50", min: nil, max: nil, unit: nil, enumValues: pipeSizes),
        FieldSchema(name: "startPoint", kind: "vec3", defaultValue: [0.0, 0.4, 0.0], min: nil, max: nil, unit: "m"),
        FieldSchema(name: "endPoint", kind: "vec3", defaultValue: [1.5, 0.4, 0.0], min: nil, max: nil, unit: "m"),
        FieldSchema(name: "bendRadius", kind: "number", defaultValue: 0.15, min: 0.02, max: 2.0, unit: "m"),
        FieldSchema(name: "flangedEnds", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
      ],
      defaultMaterial: DefaultMaterial(color: 0x94a3b8, roughness: 0.35, metalness: 0.75),
      endpointRouted: true,
      emitScript: { ctx in
        var lines: [String] = []
        let n = ctx.node
        let props = ctx.props
        let v = ctx.varName
        let vars = ctx.vars
        let color = ctx.color
        let rough = ctx.roughness
        let metal = ctx.metalness
        let sz = SemanticSceneDocument.encodeJsonString(props["size"] as? String ?? "DN50")
        let br = XRJSON.number(props["bendRadius"]) ?? 0.15
        let fl = XRJSON.bool(props["flangedEnds"]) ?? true
        var startExpr = SemanticSceneDocument.encodeJson(props["startPoint"] ?? [0.0, 0.4, 0.0])
        var endExpr = SemanticSceneDocument.encodeJson(props["endPoint"] ?? [1.5, 0.4, 0.0])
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
              let fk = SemanticSceneDocument.encodeJsonString(r["parentFrame"] as? String ?? "discharge")
              startExpr = "(() => { scene.updateMatrixWorld(true); \(tv).updateMatrixWorld(true); const _f = \(tv).geometry?.userData?.frames?.[\(fk)] ?? \(tv).userData?.frames?.[\(fk)]; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4(\(tv).matrixWorld); return [_v.x, _v.y, _v.z]; })()"
              hasAttached = true
            } else if cf == "end" || cf == "outlet" {
              let fk = SemanticSceneDocument.encodeJsonString(r["parentFrame"] as? String ?? "inlet")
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
        return lines
      }
    ),
    TypeDefinition(
      type: "industrial.conveyor",
      typeVersion: 1,
      description: "Parametric roller or belt conveyor",
      fields: [
        FieldSchema(name: "kind", kind: "string", defaultValue: "belt", min: nil, max: nil, unit: nil, enumValues: ["roller", "belt"]),
        FieldSchema(name: "length", kind: "number", defaultValue: 3.0, min: 0.5, max: 30, unit: "m"),
        FieldSchema(name: "width", kind: "number", defaultValue: 0.6, min: 0.15, max: 3.0, unit: "m"),
        FieldSchema(name: "height", kind: "number", defaultValue: 0.82, min: 0.2, max: 3.0, unit: "m"),
        FieldSchema(name: "sideGuides", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
      ],
      defaultMaterial: DefaultMaterial(color: 0x475569, roughness: 0.45, metalness: 0.6),
      endpointRouted: false,
      emitScript: { ctx in
        var lines: [String] = []
        let props = ctx.props
        let v = ctx.varName
        let color = ctx.color
        let rough = ctx.roughness
        let metal = ctx.metalness
        let kind = SemanticSceneDocument.encodeJsonString(props["kind"] as? String ?? "belt")
        let len = (props["length"] as? NSNumber)?.doubleValue ?? 3.0
        let w = (props["width"] as? NSNumber)?.doubleValue ?? 0.6
        let h = (props["height"] as? NSNumber)?.doubleValue ?? 0.82
        let sg = (props["sideGuides"] as? Bool) ?? true
        lines.append(
          "const \(v) = new THREE.Mesh(new THREE.Industrial.ConveyorGeometry({kind: \(kind), length: \(len), width: \(w), height: \(h), sideGuides: \(sg)}), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
        )
        return lines
      }
    ),
    ]
  )

  /// Science domain kit semantic pack (`science.moleculeDataset`, `representation`, `scalarField`).
  public static let science = SemanticDomainPack(
    name: "science",
    types: [
    TypeDefinition(
      type: "science.moleculeDataset",
      typeVersion: 1,
      description: "Molecular dataset anchor holding stable atom IDs shared across representations",
      fields: [
        FieldSchema(name: "preset", kind: "string", defaultValue: "ethanol", min: nil, max: nil, unit: nil, enumValues: ["water", "methane", "ammonia", "co2", "ethene", "benzene", "ethanol", "cyclohexane", "caffeine"]),
        FieldSchema(name: "structureId", kind: "string", defaultValue: "MOL-1", min: nil, max: nil, unit: nil),
        FieldSchema(name: "scale", kind: "number", defaultValue: 0.1, min: 0.005, max: 5.0, unit: nil),
      ],
      defaultMaterial: DefaultMaterial.standard,
      endpointRouted: false,
      emitScript: { ctx in
        var lines: [String] = []
        let n = ctx.node
        let props = ctx.props
        let v = ctx.varName
        let atomIds = SemanticDomainTypePacks.extractDatasetAtomIds(n)
        let ud: [String: Any] = [
          "structureId": props["structureId"] as? String ?? "MOL-1",
          "preset": props["preset"] as? String ?? "ethanol",
          "atomIds": atomIds,
        ]
        lines.append("const \(v) = new THREE.Group();")
        lines.append("\(v).userData = \(SemanticSceneDocument.encodeJson(ud));")
        return lines
      }
    ),
    TypeDefinition(
      type: "science.representation",
      typeVersion: 1,
      description: "Switchable molecular representation preserving atom IDs",
      fields: [
        FieldSchema(name: "style", kind: "string", defaultValue: "ball-and-stick", min: nil, max: nil, unit: nil, enumValues: ["ball-and-stick", "space-filling", "licorice", "ribbon"]),
        FieldSchema(name: "colorScheme", kind: "string", defaultValue: "cpk", min: nil, max: nil, unit: nil, enumValues: ["cpk", "secondary", "spectrum"]),
        FieldSchema(name: "scale", kind: "number", defaultValue: 0.1, min: 0.005, max: 5.0, unit: nil),
      ],
      defaultMaterial: DefaultMaterial(color: 0xffffff, roughness: 0.38, metalness: 0.12),
      endpointRouted: false,
      emitScript: { ctx in
        var lines: [String] = []
        let id = ctx.id
        let n = ctx.node
        let props = ctx.props
        let v = ctx.varName
        let nodes = ctx.nodes
        let color = ctx.color
        let rough = ctx.roughness
        let metal = ctx.metalness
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
        let atomIds = dsNode.map { SemanticDomainTypePacks.extractDatasetAtomIds($0) } ?? []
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
            "const \(v) = new THREE.Mesh(new THREE.Science.RibbonGeometry(\(SemanticSceneDocument.encodeJson(opts))), new THREE.MeshStandardMaterial({color: \(color), vertexColors: true, roughness: \(rough), metalness: \(metal)}));"
          )
          lines.append("\(v).userData = Object.assign(\(v).userData || {}, \(SemanticSceneDocument.encodeJson(metaObj)));")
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
          lines.append("const \(v) = THREE.Science.createMoleculeGroup(\(SemanticSceneDocument.encodeJson(molOpts)), {atom: \(v)_mat, bond: \(v)_mat});")
          lines.append("\(v).userData = Object.assign(\(v).userData || {}, \(SemanticSceneDocument.encodeJson(metaObj)));")
        }
        return lines
      }
    ),
    TypeDefinition(
      type: "science.scalarField",
      typeVersion: 1,
      description: "Parametric 3D scalar isosurface field",
      fields: [
        FieldSchema(name: "preset", kind: "string", defaultValue: "gyroid", min: nil, max: nil, unit: nil, enumValues: ["gyroid", "schwarz-p", "schwarz-d", "pi-orbital", "sp3-hybrid", "dipole-potential"]),
        FieldSchema(name: "isoLevel", kind: "number", defaultValue: 0.0, min: -10, max: 10, unit: nil),
        FieldSchema(name: "resolution", kind: "integer", defaultValue: 14, min: 8, max: 48, unit: nil),
        FieldSchema(name: "bounds", kind: "number", defaultValue: 1.0, min: 0.1, max: 20, unit: "m"),
        FieldSchema(name: "colormap", kind: "string", defaultValue: "viridis", min: nil, max: nil, unit: nil, enumValues: ["viridis", "plasma", "turbo", "coolwarm", "plddt", "spectrum"]),
        FieldSchema(name: "unit", kind: "string", defaultValue: "", min: nil, max: nil, unit: nil),
      ],
      defaultMaterial: DefaultMaterial(color: 0xffffff, roughness: 0.45, metalness: 0.1),
      endpointRouted: false,
      emitScript: { ctx in
        var lines: [String] = []
        let props = ctx.props
        let v = ctx.varName
        let color = ctx.color
        let rough = ctx.roughness
        let metal = ctx.metalness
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
          "const \(v) = new THREE.Mesh(new THREE.Science.IsoSurfaceGeometry(\(SemanticSceneDocument.encodeJson(opts))), new THREE.MeshStandardMaterial({color: \(color), vertexColors: true, roughness: \(rough), metalness: \(metal)}));"
        )
        lines.append("\(v).userData = \(SemanticSceneDocument.encodeJson(sfMeta));")
        return lines
      }
    ),
    ]
  )

  /// Landscape domain kit semantic pack (`landscape.tree`, `landscape.plantPatch`, `landscape.terrain`).
  public static let landscape = SemanticDomainPack(
    name: "landscape",
    types: [
      TypeDefinition(
        type: "landscape.tree",
        typeVersion: 1,
        description: "Parametric seeded tree with instanced foliage (THREE.Landscape.createTree)",
        fields: [
          FieldSchema(
            name: "habit",
            kind: "string",
            defaultValue: "spreading",
            min: nil,
            max: nil,
            unit: nil,
            enumValues: ["spreading", "oval", "columnar", "conifer", "multi-stem", "palm"]
          ),
          FieldSchema(name: "height", kind: "number", defaultValue: 8.0, min: 0.8, max: 40.0, unit: "m"),
          FieldSchema(name: "spread", kind: "number", defaultValue: 7.0, min: 0.3, max: 40.0, unit: "m"),
          FieldSchema(name: "trunkDiameter", kind: "number", defaultValue: 0.45, min: 0.03, max: 3.0, unit: "m"),
          FieldSchema(name: "seed", kind: "integer", defaultValue: 1, min: 1, max: 1000000, unit: nil),
          FieldSchema(
            name: "detail",
            kind: "string",
            defaultValue: "medium",
            min: nil,
            max: nil,
            unit: nil,
            enumValues: ["low", "medium", "high"]
          ),
          FieldSchema(name: "foliage", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
        ],
        defaultMaterial: DefaultMaterial(color: 0x496d38, roughness: 0.78, metalness: 0.0),
        endpointRouted: false,
        emitScript: { ctx in
          let props = ctx.props
          let v = ctx.varName
          let opts: [String: Any] = [
            "habit": props["habit"] as? String ?? "spreading",
            "height": XRJSON.number(props["height"]) ?? 8.0,
            "spread": XRJSON.number(props["spread"]) ?? 7.0,
            "trunkDiameter": XRJSON.number(props["trunkDiameter"]) ?? 0.45,
            "seed": Int(XRJSON.number(props["seed"]) ?? 1),
            "detail": props["detail"] as? String ?? "medium",
            "foliage": XRJSON.bool(props["foliage"]) ?? true,
          ]
          return ["const \(v) = THREE.Landscape.createTree(\(SemanticSceneDocument.encodeJson(opts)));"]
        }
      ),
      TypeDefinition(
        type: "landscape.plantPatch",
        typeVersion: 1,
        description: "Parametric instanced plant patch (THREE.Landscape.createPlantPatch)",
        fields: [
          FieldSchema(
            name: "kind",
            kind: "string",
            defaultValue: "shrub",
            min: nil,
            max: nil,
            unit: nil,
            enumValues: ["shrub", "grass", "fern", "groundcover"]
          ),
          FieldSchema(name: "radius", kind: "number", defaultValue: 1.5, min: 0.15, max: 50.0, unit: "m"),
          FieldSchema(name: "height", kind: "number", defaultValue: 0.85, min: 0.03, max: 6.0, unit: "m"),
          FieldSchema(name: "spread", kind: "number", defaultValue: 1.0, min: 0.05, max: 6.0, unit: "m"),
          FieldSchema(name: "count", kind: "integer", defaultValue: 8, min: 1, max: 1024, unit: nil),
          FieldSchema(name: "seed", kind: "integer", defaultValue: 1, min: 1, max: 1000000, unit: nil),
          FieldSchema(
            name: "detail",
            kind: "string",
            defaultValue: "medium",
            min: nil,
            max: nil,
            unit: nil,
            enumValues: ["low", "medium", "high"]
          ),
        ],
        defaultMaterial: DefaultMaterial(color: 0x47733a, roughness: 0.8, metalness: 0.0),
        endpointRouted: false,
        emitScript: { ctx in
          let props = ctx.props
          let v = ctx.varName
          let opts: [String: Any] = [
            "kind": props["kind"] as? String ?? "shrub",
            "radius": XRJSON.number(props["radius"]) ?? 1.5,
            "height": XRJSON.number(props["height"]) ?? 0.85,
            "spread": XRJSON.number(props["spread"]) ?? 1.0,
            "count": Int(XRJSON.number(props["count"]) ?? 8),
            "seed": Int(XRJSON.number(props["seed"]) ?? 1),
            "detail": props["detail"] as? String ?? "medium",
          ]
          return ["const \(v) = THREE.Landscape.createPlantPatch(\(SemanticSceneDocument.encodeJson(opts)));"]
        }
      ),
      TypeDefinition(
        type: "landscape.terrain",
        typeVersion: 1,
        description: "Parametric walkable terrain heightfield (THREE.Landscape.TerrainGeometry)",
        fields: [
          FieldSchema(name: "width", kind: "number", defaultValue: 20.0, min: 0.5, max: 500.0, unit: "m"),
          FieldSchema(name: "depth", kind: "number", defaultValue: 20.0, min: 0.5, max: 500.0, unit: "m"),
          FieldSchema(name: "segmentsX", kind: "integer", defaultValue: 24, min: 1, max: 128, unit: nil),
          FieldSchema(name: "segmentsZ", kind: "integer", defaultValue: 24, min: 1, max: 128, unit: nil),
          FieldSchema(name: "skirtDepth", kind: "number", defaultValue: 0.6, min: 0.0, max: 50.0, unit: "m"),
          FieldSchema(name: "uvScale", kind: "number", defaultValue: 2.0, min: 0.05, max: 100.0, unit: "m"),
          FieldSchema(
            name: "detail",
            kind: "string",
            defaultValue: "medium",
            min: nil,
            max: nil,
            unit: nil,
            enumValues: ["low", "medium", "high"]
          ),
        ],
        defaultMaterial: DefaultMaterial(color: 0x5c7a3e, roughness: 0.92, metalness: 0.0),
        endpointRouted: false,
        emitScript: { ctx in
          let props = ctx.props
          let v = ctx.varName
          let color = ctx.color
          let rough = ctx.roughness
          let metal = ctx.metalness
          let opts: [String: Any] = [
            "width": XRJSON.number(props["width"]) ?? 20.0,
            "depth": XRJSON.number(props["depth"]) ?? 20.0,
            "segmentsX": Int(XRJSON.number(props["segmentsX"]) ?? 24),
            "segmentsZ": Int(XRJSON.number(props["segmentsZ"]) ?? 24),
            "skirtDepth": XRJSON.number(props["skirtDepth"]) ?? 0.6,
            "uvScale": XRJSON.number(props["uvScale"]) ?? 2.0,
            "detail": props["detail"] as? String ?? "medium",
          ]
          return [
            "const \(v) = new THREE.Mesh(new THREE.Landscape.TerrainGeometry(\(SemanticSceneDocument.encodeJson(opts))), new THREE.MeshStandardMaterial({color: \(color), roughness: \(rough), metalness: \(metal)}));"
          ]
        }
      ),
    ]
  )

  /// All six first-party Layer 4 semantic domain-type packs.
  public static let all: [SemanticDomainPack] = [
    mechanical,
    architecture,
    interior,
    industrial,
    science,
    landscape,
  ]

  /// Registers all six first-party Layer 4 semantic domain packs onto a single document instance.
  public static func registerAll(into document: SemanticSceneDocument) {
    for pack in all {
      do {
        try document.registerDomainPack(pack)
      } catch {
        preconditionFailure("Invalid built-in semantic domain pack '\(pack.name)': \(error)")
      }
    }
  }

  /// Atomically registers all six first-party Layer 4 semantic domain packs globally so subsequent
  /// `SemanticSceneDocument(documentId:)` instances include them automatically.
  public static func registerAllAsDefaults() throws {
    try SemanticSceneDocument.registerDomainPacks(all)
  }

  private static func extractDatasetAtomIds(_ ds: [String: Any]) -> [String] {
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
}
