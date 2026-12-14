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
/// (`mechanical`, `architecture`, `interior`, `industrial`, `science`, `landscape`, `furniture`).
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

  /// Furniture domain kit semantic pack (12 `furniture.*` types).
  public static let furniture: SemanticDomainPack = {
    let detailEnum = ["low", "medium", "high"]
    let caseBases = ["legs", "tapered-legs", "sled", "plinth", "floating"]
    let caseFronts = ["slab", "shaker", "fluted", "slatted", "glass", "recessed-pull"]
    let caseHw = ["none", "knob", "bar", "edge", "recessed"]

    func meshType(
      _ type: String,
      _ ctor: String,
      _ description: String,
      _ defaultMat: DefaultMaterial,
      _ fields: [FieldSchema],
      _ buildOpts: @escaping ([String: Any]) -> [String: Any]
    ) -> TypeDefinition {
      TypeDefinition(
        type: type,
        typeVersion: 1,
        description: description,
        fields: fields,
        defaultMaterial: defaultMat,
        endpointRouted: false,
        emitScript: { ctx in
          let v = ctx.varName
          let opts = buildOpts(ctx.props)
          return [
            "const \(v)_g = new THREE.Furniture.\(ctor)(\(SemanticSceneDocument.encodeJson(opts)));",
            "const \(v) = new THREE.Mesh(\(v)_g, THREE.Furniture.materials(\(v)_g));",
          ]
        }
      )
    }

    return SemanticDomainPack(
      name: "furniture",
      types: [
        meshType(
          "furniture.sofa", "SofaGeometry",
          "Parametric sofa / sectional / daybed (THREE.Furniture.SofaGeometry)",
          DefaultMaterial(color: 0xd8d1c4, roughness: 0.90, metalness: 0.0),
          [
            FieldSchema(name: "seats", kind: "integer", defaultValue: 3, min: 1, max: 4, unit: nil),
            FieldSchema(name: "width", kind: "number", defaultValue: 2.18, min: 0.72, max: 4.2, unit: "m"),
            FieldSchema(name: "depth", kind: "number", defaultValue: 0.92, min: 0.65, max: 1.35, unit: "m"),
            FieldSchema(name: "height", kind: "number", defaultValue: 0.82, min: 0.55, max: 1.15, unit: "m"),
            FieldSchema(name: "shape", kind: "string", defaultValue: "straight", min: nil, max: nil, unit: nil, enumValues: ["straight", "l-left", "l-right", "daybed"]),
            FieldSchema(name: "arms", kind: "string", defaultValue: "track", min: nil, max: nil, unit: nil, enumValues: ["track", "rolled", "sloped", "none"]),
            FieldSchema(name: "back", kind: "string", defaultValue: "cushioned", min: nil, max: nil, unit: nil, enumValues: ["cushioned", "tight", "tufted", "low"]),
            FieldSchema(name: "legs", kind: "string", defaultValue: "tapered", min: nil, max: nil, unit: nil, enumValues: ["tapered", "straight", "sled", "plinth"]),
            FieldSchema(name: "throwPillows", kind: "integer", defaultValue: 2, min: 0, max: 4, unit: nil),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "seats": Int(XRJSON.number(p["seats"]) ?? 3),
            "width": XRJSON.number(p["width"]) ?? 2.18,
            "depth": XRJSON.number(p["depth"]) ?? 0.92,
            "height": XRJSON.number(p["height"]) ?? 0.82,
            "shape": p["shape"] as? String ?? "straight",
            "arms": p["arms"] as? String ?? "track",
            "back": p["back"] as? String ?? "cushioned",
            "legs": p["legs"] as? String ?? "tapered",
            "throwPillows": Int(XRJSON.number(p["throwPillows"]) ?? 2),
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        meshType(
          "furniture.loungeChair", "LoungeChairGeometry",
          "Parametric armchair, accent lounge chair, or chaise lounger (THREE.Furniture.LoungeChairGeometry)",
          DefaultMaterial(color: 0xd8d1c4, roughness: 0.88, metalness: 0.0),
          [
            FieldSchema(name: "type", kind: "string", defaultValue: "armchair", min: nil, max: nil, unit: nil, enumValues: ["armchair", "accent", "chaise"]),
            FieldSchema(name: "width", kind: "number", defaultValue: 0.84, min: 0.58, max: 1.25, unit: "m"),
            FieldSchema(name: "depth", kind: "number", defaultValue: 0.86, min: 0.65, max: 2.35, unit: "m"),
            FieldSchema(name: "height", kind: "number", defaultValue: 0.82, min: 0.55, max: 1.12, unit: "m"),
            FieldSchema(name: "arms", kind: "string", defaultValue: "track", min: nil, max: nil, unit: nil, enumValues: ["track", "wood-open", "sloped", "none"]),
            FieldSchema(name: "legs", kind: "string", defaultValue: "tapered", min: nil, max: nil, unit: nil, enumValues: ["tapered", "straight", "sled", "swivel"]),
            FieldSchema(name: "reclineDeg", kind: "number", defaultValue: 14.0, min: 6.0, max: 65.0, unit: "deg"),
            FieldSchema(name: "ottoman", kind: "boolean", defaultValue: false, min: nil, max: nil, unit: nil),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "type": p["type"] as? String ?? "armchair",
            "width": XRJSON.number(p["width"]) ?? 0.84,
            "depth": XRJSON.number(p["depth"]) ?? 0.86,
            "height": XRJSON.number(p["height"]) ?? 0.82,
            "arms": p["arms"] as? String ?? "track",
            "legs": p["legs"] as? String ?? "tapered",
            "reclineDeg": XRJSON.number(p["reclineDeg"]) ?? 14.0,
            "ottoman": XRJSON.bool(p["ottoman"]) ?? false,
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        meshType(
          "furniture.bed", "BedGeometry",
          "Parametric bed with platform/panel/upholstered/canopy frame and bedding (THREE.Furniture.BedGeometry)",
          DefaultMaterial(color: 0xebe8e1, roughness: 0.92, metalness: 0.0),
          [
            FieldSchema(name: "size", kind: "string", defaultValue: "queen", min: nil, max: nil, unit: nil, enumValues: ["twin", "full", "queen", "king", "cal-king"]),
            FieldSchema(name: "frame", kind: "string", defaultValue: "platform", min: nil, max: nil, unit: nil, enumValues: ["platform", "panel", "upholstered", "canopy"]),
            FieldSchema(name: "headboard", kind: "string", defaultValue: "panel", min: nil, max: nil, unit: nil, enumValues: ["panel", "upholstered", "slatted", "tufted", "wingback", "none"]),
            FieldSchema(name: "legs", kind: "string", defaultValue: "recessed", min: nil, max: nil, unit: nil, enumValues: ["recessed", "tapered", "straight", "plinth"]),
            FieldSchema(name: "headboardHeight", kind: "number", defaultValue: 1.12, min: 0.65, max: 2.4, unit: "m"),
            FieldSchema(name: "footboard", kind: "boolean", defaultValue: false, min: nil, max: nil, unit: nil),
            FieldSchema(name: "bedding", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
            FieldSchema(name: "pillows", kind: "integer", defaultValue: 2, min: 0, max: 4, unit: nil),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "size": p["size"] as? String ?? "queen",
            "frame": p["frame"] as? String ?? "platform",
            "headboard": p["headboard"] as? String ?? "panel",
            "legs": p["legs"] as? String ?? "recessed",
            "headboardHeight": XRJSON.number(p["headboardHeight"]) ?? 1.12,
            "footboard": XRJSON.bool(p["footboard"]) ?? false,
            "bedding": XRJSON.bool(p["bedding"]) ?? true,
            "pillows": Int(XRJSON.number(p["pillows"]) ?? 2),
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        meshType(
          "furniture.nightstand", "NightstandGeometry",
          "Parametric bedside table / nightstand with top anchor frame (THREE.Furniture.NightstandGeometry)",
          DefaultMaterial(color: 0xc8ae88, roughness: 0.54, metalness: 0.0),
          [
            FieldSchema(name: "width", kind: "number", defaultValue: 0.56, min: 0.32, max: 0.95, unit: "m"),
            FieldSchema(name: "depth", kind: "number", defaultValue: 0.44, min: 0.28, max: 0.70, unit: "m"),
            FieldSchema(name: "height", kind: "number", defaultValue: 0.56, min: 0.35, max: 0.85, unit: "m"),
            FieldSchema(name: "storage", kind: "string", defaultValue: "two-drawer", min: nil, max: nil, unit: nil, enumValues: ["drawer", "two-drawer", "drawer-shelf", "open-shelf", "door"]),
            FieldSchema(name: "base", kind: "string", defaultValue: "tapered-legs", min: nil, max: nil, unit: nil, enumValues: caseBases),
            FieldSchema(name: "frontStyle", kind: "string", defaultValue: "slab", min: nil, max: nil, unit: nil, enumValues: caseFronts),
            FieldSchema(name: "hardware", kind: "string", defaultValue: "bar", min: nil, max: nil, unit: nil, enumValues: caseHw),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "width": XRJSON.number(p["width"]) ?? 0.56,
            "depth": XRJSON.number(p["depth"]) ?? 0.44,
            "height": XRJSON.number(p["height"]) ?? 0.56,
            "storage": p["storage"] as? String ?? "two-drawer",
            "base": p["base"] as? String ?? "tapered-legs",
            "frontStyle": p["frontStyle"] as? String ?? "slab",
            "hardware": p["hardware"] as? String ?? "bar",
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        meshType(
          "furniture.table", "TableGeometry",
          "Parametric dining, coffee, side, or console table (THREE.Furniture.TableGeometry)",
          DefaultMaterial(color: 0x7a573e, roughness: 0.48, metalness: 0.0),
          [
            FieldSchema(name: "width", kind: "number", defaultValue: 1.80, min: 0.30, max: 4.20, unit: "m"),
            FieldSchema(name: "depth", kind: "number", defaultValue: 0.95, min: 0.25, max: 2.20, unit: "m"),
            FieldSchema(name: "height", kind: "number", defaultValue: 0.75, min: 0.26, max: 1.15, unit: "m"),
            FieldSchema(name: "topShape", kind: "string", defaultValue: "rectangle", min: nil, max: nil, unit: nil, enumValues: ["rectangle", "round", "oval", "racetrack"]),
            FieldSchema(name: "base", kind: "string", defaultValue: "four-leg", min: nil, max: nil, unit: nil, enumValues: ["four-leg", "tapered-leg", "pedestal", "double-pedestal", "trestle", "sled", "drum"]),
            FieldSchema(name: "apron", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
            FieldSchema(name: "lowerShelf", kind: "boolean", defaultValue: false, min: nil, max: nil, unit: nil),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "width": XRJSON.number(p["width"]) ?? 1.80,
            "depth": XRJSON.number(p["depth"]) ?? 0.95,
            "height": XRJSON.number(p["height"]) ?? 0.75,
            "topShape": p["topShape"] as? String ?? "rectangle",
            "base": p["base"] as? String ?? "four-leg",
            "apron": XRJSON.bool(p["apron"]) ?? true,
            "lowerShelf": XRJSON.bool(p["lowerShelf"]) ?? false,
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        meshType(
          "furniture.chair", "ChairGeometry",
          "Parametric dining or swivel/caster desk chair (THREE.Furniture.ChairGeometry)",
          DefaultMaterial(color: 0xc8ae88, roughness: 0.56, metalness: 0.0),
          [
            FieldSchema(name: "width", kind: "number", defaultValue: 0.48, min: 0.36, max: 0.72, unit: "m"),
            FieldSchema(name: "depth", kind: "number", defaultValue: 0.52, min: 0.38, max: 0.72, unit: "m"),
            FieldSchema(name: "height", kind: "number", defaultValue: 0.82, min: 0.62, max: 1.18, unit: "m"),
            FieldSchema(name: "base", kind: "string", defaultValue: "four-leg", min: nil, max: nil, unit: nil, enumValues: ["four-leg", "tapered-leg", "cantilever", "sled", "swivel", "caster-5star"]),
            FieldSchema(name: "back", kind: "string", defaultValue: "crest", min: nil, max: nil, unit: nil, enumValues: ["crest", "spindle", "slat", "solid", "wishbone", "mesh"]),
            FieldSchema(name: "arms", kind: "string", defaultValue: "none", min: nil, max: nil, unit: nil, enumValues: ["none", "open", "closed", "t-arm"]),
            FieldSchema(name: "seat", kind: "string", defaultValue: "upholstered", min: nil, max: nil, unit: nil, enumValues: ["upholstered", "wood", "molded"]),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "width": XRJSON.number(p["width"]) ?? 0.48,
            "depth": XRJSON.number(p["depth"]) ?? 0.52,
            "height": XRJSON.number(p["height"]) ?? 0.82,
            "base": p["base"] as? String ?? "four-leg",
            "back": p["back"] as? String ?? "crest",
            "arms": p["arms"] as? String ?? "none",
            "seat": p["seat"] as? String ?? "upholstered",
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        meshType(
          "furniture.desk", "DeskGeometry",
          "Parametric work desk (panel, four-leg, trestle, pedestal, standing) (THREE.Furniture.DeskGeometry)",
          DefaultMaterial(color: 0x7a573e, roughness: 0.50, metalness: 0.0),
          [
            FieldSchema(name: "width", kind: "number", defaultValue: 1.50, min: 0.80, max: 2.60, unit: "m"),
            FieldSchema(name: "depth", kind: "number", defaultValue: 0.74, min: 0.48, max: 1.15, unit: "m"),
            FieldSchema(name: "height", kind: "number", defaultValue: 0.75, min: 0.64, max: 1.25, unit: "m"),
            FieldSchema(name: "base", kind: "string", defaultValue: "panel", min: nil, max: nil, unit: nil, enumValues: ["four-leg", "panel", "trestle", "sled", "pedestal-left", "pedestal-right", "pedestal-both", "standing"]),
            FieldSchema(name: "drawers", kind: "integer", defaultValue: 0, min: 0, max: 3, unit: nil),
            FieldSchema(name: "modestyPanel", kind: "boolean", defaultValue: false, min: nil, max: nil, unit: nil),
            FieldSchema(name: "returnSide", kind: "string", defaultValue: "none", min: nil, max: nil, unit: nil, enumValues: ["none", "left", "right"]),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "width": XRJSON.number(p["width"]) ?? 1.50,
            "depth": XRJSON.number(p["depth"]) ?? 0.74,
            "height": XRJSON.number(p["height"]) ?? 0.75,
            "base": p["base"] as? String ?? "panel",
            "drawers": Int(XRJSON.number(p["drawers"]) ?? 0),
            "modestyPanel": XRJSON.bool(p["modestyPanel"]) ?? false,
            "returnSide": p["returnSide"] as? String ?? "none",
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        meshType(
          "furniture.stool", "StoolGeometry",
          "Parametric counter, bar, or low stool (THREE.Furniture.StoolGeometry)",
          DefaultMaterial(color: 0x525964, roughness: 0.40, metalness: 0.50),
          [
            FieldSchema(name: "height", kind: "number", defaultValue: 0.66, min: 0.36, max: 0.90, unit: "m"),
            FieldSchema(name: "base", kind: "string", defaultValue: "pedestal", min: nil, max: nil, unit: nil, enumValues: ["pedestal", "four-leg", "tapered-leg", "sled"]),
            FieldSchema(name: "seatShape", kind: "string", defaultValue: "round", min: nil, max: nil, unit: nil, enumValues: ["round", "saddle", "square"]),
            FieldSchema(name: "back", kind: "string", defaultValue: "low", min: nil, max: nil, unit: nil, enumValues: ["none", "low", "mid"]),
            FieldSchema(name: "footrest", kind: "string", defaultValue: "ring", min: nil, max: nil, unit: nil, enumValues: ["ring", "rail", "none"]),
            FieldSchema(name: "cushion", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "height": XRJSON.number(p["height"]) ?? 0.66,
            "base": p["base"] as? String ?? "pedestal",
            "seatShape": p["seatShape"] as? String ?? "round",
            "back": p["back"] as? String ?? "low",
            "footrest": p["footrest"] as? String ?? "ring",
            "cushion": XRJSON.bool(p["cushion"]) ?? true,
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        meshType(
          "furniture.credenza", "CredenzaGeometry",
          "Parametric credenza / sideboard / media console (THREE.Furniture.CredenzaGeometry)",
          DefaultMaterial(color: 0xc8ae88, roughness: 0.54, metalness: 0.0),
          [
            FieldSchema(name: "width", kind: "number", defaultValue: 1.80, min: 0.90, max: 3.20, unit: "m"),
            FieldSchema(name: "depth", kind: "number", defaultValue: 0.46, min: 0.30, max: 0.68, unit: "m"),
            FieldSchema(name: "height", kind: "number", defaultValue: 0.76, min: 0.45, max: 1.05, unit: "m"),
            FieldSchema(name: "bays", kind: "integer", defaultValue: 3, min: 2, max: 6, unit: nil),
            FieldSchema(name: "layout", kind: "string", defaultValue: "doors", min: nil, max: nil, unit: nil, enumValues: ["doors", "drawers", "doors-center-drawers", "doors-open-shelf"]),
            FieldSchema(name: "base", kind: "string", defaultValue: "tapered-legs", min: nil, max: nil, unit: nil, enumValues: caseBases),
            FieldSchema(name: "frontStyle", kind: "string", defaultValue: "fluted", min: nil, max: nil, unit: nil, enumValues: caseFronts),
            FieldSchema(name: "hardware", kind: "string", defaultValue: "bar", min: nil, max: nil, unit: nil, enumValues: caseHw),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "width": XRJSON.number(p["width"]) ?? 1.80,
            "depth": XRJSON.number(p["depth"]) ?? 0.46,
            "height": XRJSON.number(p["height"]) ?? 0.76,
            "bays": Int(XRJSON.number(p["bays"]) ?? 3),
            "layout": p["layout"] as? String ?? "doors",
            "base": p["base"] as? String ?? "tapered-legs",
            "frontStyle": p["frontStyle"] as? String ?? "fluted",
            "hardware": p["hardware"] as? String ?? "bar",
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        meshType(
          "furniture.rug", "RugGeometry",
          "Parametric grounded walkable area rug (THREE.Furniture.RugGeometry)",
          DefaultMaterial(color: 0x9a8f80, roughness: 0.96, metalness: 0.0),
          [
            FieldSchema(name: "width", kind: "number", defaultValue: 2.40, min: 0.50, max: 8.00, unit: "m"),
            FieldSchema(name: "depth", kind: "number", defaultValue: 1.70, min: 0.40, max: 8.00, unit: "m"),
            FieldSchema(name: "thickness", kind: "number", defaultValue: 0.016, min: 0.005, max: 0.045, unit: "m"),
            FieldSchema(name: "shape", kind: "string", defaultValue: "rectangle", min: nil, max: nil, unit: nil, enumValues: ["rectangle", "round", "oval", "runner"]),
            FieldSchema(name: "border", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
            FieldSchema(name: "fringe", kind: "boolean", defaultValue: false, min: nil, max: nil, unit: nil),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "width": XRJSON.number(p["width"]) ?? 2.40,
            "depth": XRJSON.number(p["depth"]) ?? 1.70,
            "thickness": XRJSON.number(p["thickness"]) ?? 0.016,
            "shape": p["shape"] as? String ?? "rectangle",
            "border": XRJSON.bool(p["border"]) ?? true,
            "fringe": XRJSON.bool(p["fringe"]) ?? false,
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        meshType(
          "furniture.lamp", "LampGeometry",
          "Parametric freestanding table, floor, arc, or desk lamp (THREE.Furniture.LampGeometry)",
          DefaultMaterial(color: 0xfbf5e8, roughness: 0.65, metalness: 0.0),
          [
            FieldSchema(name: "mount", kind: "string", defaultValue: "table", min: nil, max: nil, unit: nil, enumValues: ["table", "floor", "arc", "desk"]),
            FieldSchema(name: "height", kind: "number", defaultValue: 0.56, min: 0.24, max: 2.60, unit: "m"),
            FieldSchema(name: "shadeRadius", kind: "number", defaultValue: 0.16, min: 0.055, max: 0.42, unit: "m"),
            FieldSchema(name: "shade", kind: "string", defaultValue: "drum", min: nil, max: nil, unit: nil, enumValues: ["drum", "empire", "dome", "globe", "lantern", "cone", "cylinder"]),
            FieldSchema(name: "base", kind: "string", defaultValue: "ceramic-vase", min: nil, max: nil, unit: nil, enumValues: ["ceramic-vase", "column", "tripod", "weighted-disc", "block"]),
            FieldSchema(name: "lit", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ]
        ) { p in
          [
            "mount": p["mount"] as? String ?? "table",
            "height": XRJSON.number(p["height"]) ?? 0.56,
            "shadeRadius": XRJSON.number(p["shadeRadius"]) ?? 0.16,
            "shade": p["shade"] as? String ?? "drum",
            "base": p["base"] as? String ?? "ceramic-vase",
            "lit": XRJSON.bool(p["lit"]) ?? true,
            "detail": p["detail"] as? String ?? "medium",
          ]
        },
        TypeDefinition(
          type: "furniture.planter",
          typeVersion: 1,
          description: "Parametric planter container delegating optional foliage to THREE.Landscape (THREE.Furniture.createPlanter)",
          fields: [
            FieldSchema(name: "diameter", kind: "number", defaultValue: 0.38, min: 0.14, max: 1.40, unit: "m"),
            FieldSchema(name: "height", kind: "number", defaultValue: 0.42, min: 0.14, max: 1.20, unit: "m"),
            FieldSchema(name: "shape", kind: "string", defaultValue: "cylinder", min: nil, max: nil, unit: nil, enumValues: ["cylinder", "tapered", "bowl", "cube", "trough", "fluted"]),
            FieldSchema(name: "stand", kind: "string", defaultValue: "none", min: nil, max: nil, unit: nil, enumValues: ["none", "wood-cross", "metal-ring", "legs"]),
            FieldSchema(name: "saucer", kind: "boolean", defaultValue: false, min: nil, max: nil, unit: nil),
            FieldSchema(name: "soil", kind: "boolean", defaultValue: true, min: nil, max: nil, unit: nil),
            FieldSchema(name: "plant", kind: "string", defaultValue: "none", min: nil, max: nil, unit: nil, enumValues: ["none", "shrub", "fern", "grass", "groundcover", "asset"]),
            FieldSchema(name: "detail", kind: "string", defaultValue: "medium", min: nil, max: nil, unit: nil, enumValues: detailEnum),
          ],
          defaultMaterial: DefaultMaterial(color: 0xe5e3dc, roughness: 0.44, metalness: 0.0),
          endpointRouted: false,
          emitScript: { ctx in
            let p = ctx.props
            let v = ctx.varName
            let plant = p["plant"] as? String ?? "none"
            var opts: [String: Any] = [
              "diameter": XRJSON.number(p["diameter"]) ?? 0.38,
              "height": XRJSON.number(p["height"]) ?? 0.42,
              "shape": p["shape"] as? String ?? "cylinder",
              "stand": p["stand"] as? String ?? "none",
              "saucer": XRJSON.bool(p["saucer"]) ?? false,
              "soil": XRJSON.bool(p["soil"]) ?? true,
              "detail": p["detail"] as? String ?? "medium",
            ]
            if plant != "none" {
              opts["plant"] = plant
              return ["const \(v) = THREE.Furniture.createPlanter(\(SemanticSceneDocument.encodeJson(opts)));"]
            }
            return [
              "const \(v)_g = new THREE.Furniture.PlanterGeometry(\(SemanticSceneDocument.encodeJson(opts)));",
              "const \(v) = new THREE.Mesh(\(v)_g, THREE.Furniture.materials(\(v)_g));",
            ]
          }
        ),
      ]
    )
  }()

  /// All seven first-party Layer 4 semantic domain-type packs.
  public static let all: [SemanticDomainPack] = [
    mechanical,
    architecture,
    interior,
    industrial,
    science,
    landscape,
    furniture,
  ]

  /// Registers all seven first-party Layer 4 semantic domain packs onto a single document instance.
  public static func registerAll(into document: SemanticSceneDocument) {
    for pack in all {
      do {
        try document.registerDomainPack(pack)
      } catch {
        preconditionFailure("Invalid built-in semantic domain pack '\(pack.name)': \(error)")
      }
    }
  }

  /// Atomically registers all seven first-party Layer 4 semantic domain packs globally so subsequent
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
