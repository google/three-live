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

/// Reference-typed JSON object (mirrors JS / Kotlin mutable maps so in-place edits propagate).
final class SEObj {
  var d: [String: Any]
  init(_ d: [String: Any] = [:]) { self.d = d }
  subscript(_ k: String) -> Any? {
    get { d[k] }
    set { d[k] = newValue }
  }
  func has(_ k: String) -> Bool { d[k] != nil }
  func remove(_ k: String) { d.removeValue(forKey: k) }
}

/// Reference-typed JSON array.
final class SEArr {
  var a: [Any]
  init(_ a: [Any] = []) { self.a = a }
  var count: Int { a.count }
  func at(_ i: Int) -> Any? { i >= 0 && i < a.count ? a[i] : nil }
}

/// Line-by-line port of the Web `three-live/src/plugins/edits.ts` scene edit algorithm (Swift
/// counterpart of Android `SceneEditCore.kt`). Error strings are identical to Web.
enum SceneEditCore {
  static let maxBytes = 64 * 1024 * 1024
  static let maxJsonBytes = 4 * 1024 * 1024

  private static func khrMat(_ s: String) -> [String] {
    s.split(separator: " ").map { "KHR_materials_\($0)" }
  }

  static let allowedReplacementExtensions: Set<String> = Set(
    khrMat("unlit clearcoat transmission ior volume specular sheen") + [
      "KHR_mesh_quantization", "KHR_node_visibility", "KHR_texture_transform",
      "EXT_meshopt_compression", "KHR_meshopt_compression",
    ])

  static let safeTargetNodeExtensions: Set<String> = [
    "KHR_node_visibility", "ANDROID_xr_scenecore", "MOZ_hubs_components",
  ]

  static let supportedBaseExtensions: Set<String> = allowedReplacementExtensions
    .union(safeTargetNodeExtensions)
    .union(khrMat("emissive_strength iridescence anisotropy dispersion variants"))
    .union([
      "KHR_texture_transform", "KHR_lights_punctual", "KHR_audio_emitter", "KHR_interactivity",
      "KHR_animation_pointer", "EXT_mesh_gpu_instancing", "MSFT_lod",
    ])

  private static let forbiddenPtrSegments: Set<String> = ["__proto__", "constructor", "prototype"]
  private static let indexLeafSegments: Set<String> = Set(
    "mesh skin camera children material indices bufferView source sampler".split(separator: " ")
      .map(String.init))

  static func err(_ m: String) -> SceneEditError { .invalidEdit(m) }

  final class Doc {
    var gltf: SEObj
    var bin: Data
    init(_ gltf: SEObj, _ bin: Data) {
      self.gltf = gltf
      self.bin = bin
    }
  }

  // MARK: - JSON helpers

  static func obj(_ v: Any?) -> SEObj? { v as? SEObj }
  static func arr(_ v: Any?) -> SEArr? { v as? SEArr }

  static func num(_ v: Any?) -> Double? {
    if v is Bool { return nil }
    if let d = v as? Double { return d }
    if let i = v as? Int { return Double(i) }
    return nil
  }

  /// JS `Number.isInteger` + safe `Int` conversion (never traps).
  static func int(_ v: Any?) -> Int? {
    guard let d = num(v), d.isFinite, d == d.rounded(), abs(d) <= 9.0e15 else { return nil }
    return Int(d)
  }

  static func isNull(_ v: Any?) -> Bool { v == nil || v is NSNull }

  static func fromFoundation(_ v: Any) -> Any {
    if let b = XRJSON.bool(v) { return b }
    if let n = XRJSON.number(v) { return n }
    if let s = v as? String { return s }
    if let dict = v as? [String: Any] {
      var out: [String: Any] = [:]
      for (k, x) in dict { out[k] = fromFoundation(x) }
      return SEObj(out)
    }
    if let a = v as? [Any] { return SEArr(a.map { fromFoundation($0) }) }
    return NSNull()
  }

  static func toFoundation(_ v: Any) throws -> Any {
    if let o = v as? SEObj {
      var out: [String: Any] = [:]
      for (k, x) in o.d { out[k] = try toFoundation(x) }
      return out
    }
    if let a = v as? SEArr { return try a.a.map { try toFoundation($0) } }
    if let b = v as? Bool { return b }
    if let d = num(v) {
      guard d.isFinite else { throw err("Edit produced a non-finite number") }
      if d == d.rounded(), abs(d) < 1e15 { return Int(d) }
      return d
    }
    return v
  }

  static func clone(_ v: Any) -> Any {
    if let o = v as? SEObj {
      var out: [String: Any] = [:]
      for (k, x) in o.d { out[k] = clone(x) }
      return SEObj(out)
    }
    if let a = v as? SEArr { return SEArr(a.a.map { clone($0) }) }
    return v
  }

  static func cloneObj(_ o: SEObj) -> SEObj { clone(o) as! SEObj }

  static func list(_ g: SEObj, _ key: String) -> SEArr {
    if let a = arr(g[key]) { return a }
    let a = SEArr()
    g[key] = a
    return a
  }

  static func nodesOf(_ g: SEObj) -> [Any] { arr(g["nodes"])?.a ?? [] }

  static func nodeAt(_ g: SEObj, _ i: Int) throws -> SEObj {
    guard let n = obj(arr(g["nodes"])?.at(i)) else { throw err("Invalid node reference") }
    return n
  }

  static func children(_ n: SEObj?) -> [Any] { arr(n?["children"])?.a ?? [] }

  static func meshoptExt(_ holder: Any?) -> SEObj? {
    guard let ext = obj(obj(holder)?["extensions"]) else { return nil }
    return obj(ext["KHR_meshopt_compression"]) ?? obj(ext["EXT_meshopt_compression"])
  }

  /// JS `o[k] = v` where `undefined` drops the key on serialization.
  static func put(_ o: SEObj, _ k: String, _ v: Int?) {
    if let v = v { o[k] = Double(v) } else { o.remove(k) }
  }

  static func ints(_ xs: [Int]) -> SEArr { SEArr(xs.map { Double($0) }) }

  // MARK: - GLB container

  private static func u32(_ b: [UInt8], _ at: Int) -> UInt64 {
    UInt64(b[at]) | UInt64(b[at + 1]) << 8 | UInt64(b[at + 2]) << 16 | UInt64(b[at + 3]) << 24
  }

  static func unpack(_ data: Data) throws -> Doc {
    let b = [UInt8](data)
    guard b.count >= 20, u32(b, 0) == 0x4654_6c67, u32(b, 4) == 2 else {
      throw err("Invalid GLB header")
    }
    let totalLen = u32(b, 8)
    let jsonLen = u32(b, 12)
    guard totalLen <= UInt64(b.count), u32(b, 16) == 0x4e4f_534a, 20 + jsonLen <= totalLen else {
      throw err("Invalid GLB JSON chunk")
    }
    if jsonLen > UInt64(maxJsonBytes) { throw err("Edit document exceeds storage limit") }
    let jl = Int(jsonLen)
    let parsed: Any
    do {
      parsed = try JSONSerialization.jsonObject(with: Data(b[20..<(20 + jl)]))
    } catch {
      throw err("Invalid GLB JSON chunk")
    }
    guard parsed is [String: Any], let gltf = fromFoundation(parsed) as? SEObj else {
      throw err("Invalid GLB JSON chunk")
    }
    var bin = Data()
    let bh = 20 + jsonLen
    if bh + 8 <= totalLen, u32(b, Int(bh) + 4) == 0x004e_4942 {
      let bl = u32(b, Int(bh))
      if bh + 8 + bl > totalLen { throw err("Truncated GLB BIN") }
      if bl > UInt64(maxBytes) { throw err("Edit document exceeds storage limit") }
      bin = Data(b[(Int(bh) + 8)..<(Int(bh) + 8 + Int(bl))])
    }
    return Doc(gltf, bin)
  }

  static func pack(_ doc: Doc) throws -> Data {
    let json = try toFoundation(doc.gltf)
    var jsonBytes = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
    if jsonBytes.count > maxJsonBytes || doc.bin.count > maxBytes {
      throw err("Edit document exceeds storage limit")
    }
    while jsonBytes.count % 4 != 0 { jsonBytes.append(0x20) }
    var binBytes = doc.bin
    while binBytes.count % 4 != 0 { binBytes.append(0) }
    let hasBin = !binBytes.isEmpty
    let totalLen = 12 + 8 + jsonBytes.count + (hasBin ? 8 + binBytes.count : 0)
    var out = Data(capacity: totalLen)
    func put32(_ v: Int) {
      let u = UInt32(truncatingIfNeeded: v)
      out.append(contentsOf: [
        UInt8(u & 0xff), UInt8((u >> 8) & 0xff), UInt8((u >> 16) & 0xff), UInt8((u >> 24) & 0xff),
      ])
    }
    put32(0x4654_6C67)
    put32(2)
    put32(totalLen)
    put32(jsonBytes.count)
    put32(0x4E4F_534A)
    out.append(jsonBytes)
    if hasBin {
      put32(binBytes.count)
      put32(0x004E_4942)
      out.append(binBytes)
    }
    return out
  }

  // MARK: - Validation

  private static func checkExtObj(_ holder: Any?) throws {
    guard let h = obj(holder), let ext = h["extensions"] else { return }
    if ext is SEArr { throw err("Invalid extensions container") }
    guard let m = obj(ext) else { return }
    for k in m.d.keys.sorted() where !supportedBaseExtensions.contains(k) {
      throw err("Unsupported extension \"\(k)\"")
    }
  }

  static func visitMatTextures(_ v: Any?, _ fn: (SEObj) throws -> Void) rethrows {
    guard let m = obj(v) else { return }
    for k in m.d.keys.sorted() {
      guard let cm = obj(m[k]) else { continue }
      if k.hasSuffix("Texture"), num(cm["index"]) != nil { try fn(cm) }
      try visitMatTextures(cm, fn)
    }
  }

  static func assertSupportedBaseExtensions(_ g: SEObj) throws {
    for k in (arr(g["extensionsUsed"])?.a ?? []) + (arr(g["extensionsRequired"])?.a ?? []) {
      guard let s = k as? String, supportedBaseExtensions.contains(s) else {
        throw err("Unsupported extension \"\((k as? String) ?? String(describing: k))\"")
      }
    }
    try checkExtObj(g)
    for key in [
      "scenes", "nodes", "meshes", "materials", "textures", "samplers", "images", "accessors",
      "bufferViews", "buffers", "skins", "cameras", "animations",
    ] {
      for item in arr(g[key])?.a ?? [] { try checkExtObj(item) }
    }
    for m in arr(g["meshes"])?.a ?? [] {
      for p in arr(obj(m)?["primitives"])?.a ?? [] { try checkExtObj(p) }
    }
    for m in arr(g["materials"])?.a ?? [] { try visitMatTextures(m) { try checkExtObj($0) } }
    for a in arr(g["animations"])?.a ?? [] {
      for s in arr(obj(a)?["samplers"])?.a ?? [] { try checkExtObj(s) }
      for c in arr(obj(a)?["channels"])?.a ?? [] {
        try checkExtObj(c)
        try checkExtObj(obj(c)?["target"])
      }
    }
  }

  static func attachedNodes(_ g: SEObj) -> Set<Int>? {
    guard let scenes = arr(g["scenes"]), scenes.count > 0 else { return nil }
    let nodes = nodesOf(g)
    var out = Set<Int>()
    var pending: [Any] = []
    for s in scenes.a { pending.append(contentsOf: arr(obj(s)?["nodes"])?.a ?? []) }
    while let raw = pending.popLast() {
      guard let i = int(raw), !out.contains(i), i >= 0, i < nodes.count, let n = obj(nodes[i])
      else { continue }
      out.insert(i)
      pending.append(contentsOf: children(n))
    }
    return out
  }

  static func resolveTargets(_ g: SEObj, _ names: [String]) throws -> [Int] {
    if names.isEmpty || names.contains(where: { $0.trimmingCharacters(in: .whitespaces).isEmpty }) {
      throw err("An edit needs named targets")
    }
    let nodes = nodesOf(g)
    let attached = attachedNodes(g)
    var out: [Int] = []
    for name in names {
      var found = nodes.indices.filter { (obj(nodes[$0])?["name"] as? String) == name }
      if let attached = attached {
        let live = found.filter { attached.contains($0) }
        if !live.isEmpty { found = live }
      }
      if found.count != 1 { throw err("Target \"\(name)\" is absent or ambiguous") }
      if !out.contains(found[0]) { out.append(found[0]) }
    }
    return out
  }

  /// Stack-order walk (matches Web `collectDescendants` Set iteration order).
  static func collectDescendants(_ g: SEObj, _ roots: [Int]) throws -> [Int] {
    let nodes = nodesOf(g)
    var seen = Set<Int>()
    var out: [Int] = []
    var pending: [Any] = roots.map { Double($0) }
    while let raw = pending.popLast() {
      guard let i = int(raw) else { throw err("Invalid node reference") }
      if seen.contains(i) { continue }
      guard i >= 0, i < nodes.count, let n = obj(nodes[i]) else {
        throw err("Invalid node reference")
      }
      seen.insert(i)
      out.append(i)
      pending.append(contentsOf: children(n))
    }
    return out
  }

  // MARK: - Bounds

  struct Bounds {
    var min: [Double]
    var max: [Double]
    var size: [Double] { (0..<3).map { max[$0] - min[$0] } }
  }

  private static let componentSize: [Int: Int] = [
    5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4,
  ]

  private static func le16(_ b: [UInt8], _ o: Int) -> UInt16 { UInt16(b[o]) | UInt16(b[o + 1]) << 8 }
  private static func le32(_ b: [UInt8], _ o: Int) -> UInt32 {
    UInt32(b[o]) | UInt32(b[o + 1]) << 8 | UInt32(b[o + 2]) << 16 | UInt32(b[o + 3]) << 24
  }

  /// Random-access POSITION reader (no full-array allocation).
  private struct PosReader {
    let count: Int
    let get: (Int, Int) -> Double
  }

  private static func readPositions(_ g: SEObj, _ bin: [UInt8], _ accAny: Any?) throws -> PosReader? {
    guard let acc = obj(accAny), let bvIdx = int(acc["bufferView"]),
      let bv = obj(arr(g["bufferViews"])?.at(bvIdx))
    else { return nil }
    guard let count = int(acc["count"] ?? 0.0), count > 0 else { return nil }
    let ct = int(acc["componentType"] ?? 5126.0) ?? 5126
    guard let size = componentSize[ct] else {
      throw err("glTF accessor has unsupported componentType \(ct)")
    }
    let elem = size * 3
    let bs = int(bv["byteStride"]) ?? 0
    let stride = bs > 0 ? bs : elem
    let baseD = (num(bv["byteOffset"]) ?? 0) + (num(acc["byteOffset"]) ?? 0)
    let lastD: Double = baseD + Double(count - 1) * Double(stride) + Double(elem)
    if baseD != baseD.rounded() || baseD < 0 || stride < elem || lastD > Double(bin.count) {
      throw err("glTF accessor reads past the end of the binary buffer (\(bin.count) bytes)")
    }
    let base = Int(baseD)
    let norm = (acc["normalized"] as? Bool) == true
    return PosReader(count: count) { i, c in
      let o = base + i * stride + c * size
      var v: Double
      switch ct {
      case 5126: v = Double(Float(bitPattern: le32(bin, o)))
      case 5120:
        v = Double(Int8(bitPattern: bin[o]))
        if norm { v = Swift.max(v / 127, -1) }
      case 5121:
        v = Double(bin[o])
        if norm { v /= 255 }
      case 5122:
        v = Double(Int16(bitPattern: le16(bin, o)))
        if norm { v = Swift.max(v / 32767, -1) }
      case 5123:
        v = Double(le16(bin, o))
        if norm { v /= 65535 }
      default:
        v = Double(le32(bin, o))
        if norm { v /= 4_294_967_295 }
      }
      return v
    }
  }

  private static func readPrimitiveIndices(
    _ g: SEObj, _ bin: [UInt8], _ idxIndex: Int, _ vertexCount: Int
  ) throws -> [Int] {
    let acc = obj(arr(g["accessors"])?.at(idxIndex))
    let bv = obj(arr(g["bufferViews"])?.at(int(acc?["bufferView"]) ?? -1))
    guard let acc = acc, let bv = bv, isNull(acc["sparse"]), meshoptExt(bv) == nil,
      (acc["normalized"] as? Bool) != true,
      isNull(acc["type"]) || (acc["type"] as? String) == "SCALAR"
    else { throw err("Invalid or compressed index accessor") }
    let count = int(acc["count"] ?? 0.0) ?? -1
    let ct = int(acc["componentType"]) ?? 0
    let size = ct == 5121 ? 1 : ct == 5123 ? 2 : ct == 5125 ? 4 : 0
    let bs = int(bv["byteStride"]) ?? 0
    let stride = bs > 0 ? bs : size
    let baseD = (num(bv["byteOffset"]) ?? 0) + (num(acc["byteOffset"]) ?? 0)
    if size == 0 || count <= 0 || baseD != baseD.rounded() || baseD < 0 || stride < size
      || baseD + Double(count - 1) * Double(stride) + Double(size) > Double(bin.count)
    {
      throw err("Invalid index accessor range")
    }
    let base = Int(baseD)
    var out = [Int](repeating: 0, count: count)
    for i in 0..<count {
      let o = base + i * stride
      let v: Int = ct == 5121 ? Int(bin[o]) : ct == 5123 ? Int(le16(bin, o)) : Int(le32(bin, o))
      if v >= vertexCount { throw err("Vertex index out of bounds") }
      out[i] = v
    }
    return out
  }

  /// JS-like TRS read: absent -> default, malformed components -> NaN (Web parity).
  private static func vec(_ n: SEObj, _ key: String, _ len: Int) -> [Double]? {
    guard let v = n[key], !(v is NSNull) else { return nil }
    let l = arr(v)
    return (0..<len).map { num(l?.at($0)) ?? .nan }
  }

  static func trsMatrix(_ t: [Double]?, _ q: [Double]?, _ s: [Double]?) -> [Double] {
    let x = q?[0] ?? 0, y = q?[1] ?? 0, z = q?[2] ?? 0, w = q?[3] ?? 1
    let sx = s?[0] ?? 1, sy = s?[1] ?? 1, sz = s?[2] ?? 1
    var m = [Double](repeating: 0, count: 16)
    m[0] = (1 - 2 * (y * y + z * z)) * sx
    m[1] = 2 * (x * y + z * w) * sx
    m[2] = 2 * (x * z - y * w) * sx
    m[4] = 2 * (x * y - z * w) * sy
    m[5] = (1 - 2 * (x * x + z * z)) * sy
    m[6] = 2 * (y * z + x * w) * sy
    m[8] = 2 * (x * z + y * w) * sz
    m[9] = 2 * (y * z - x * w) * sz
    m[10] = (1 - 2 * (x * x + y * y)) * sz
    m[12] = t?[0] ?? 0
    m[13] = t?[1] ?? 0
    m[14] = t?[2] ?? 0
    m[15] = 1
    return m
  }

  static func mulMat4(_ a: [Double], _ b: [Double]) -> [Double] {
    var out = [Double](repeating: 0, count: 16)
    for col in 0..<4 {
      for row in 0..<4 {
        var v = 0.0
        for k in 0..<4 { v += a[k * 4 + row] * b[col * 4 + k] }
        out[col * 4 + row] = v
      }
    }
    return out
  }

  static func localMatrix(_ n: SEObj) -> [Double] {
    if let m = arr(n["matrix"]), m.count == 16 { return m.a.map { num($0) ?? .nan } }
    return trsMatrix(vec(n, "translation", 3), vec(n, "rotation", 4), vec(n, "scale", 3))
  }

  /// Port of Web `resolveNodeWorldMatrices` (active scene roots, then orphans; depth <= 128).
  static func worldMatrices(_ g: SEObj) throws -> [[Double]] {
    let nodes = nodesOf(g)
    let count = nodes.count
    let identity: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    var out = [[Double]](repeating: identity, count: count)
    if count == 0 { return out }
    var childIdx = Set<Int>()
    for n in nodes { for c in children(obj(n)) { if let i = int(c) { childIdx.insert(i) } } }
    var visited = Set<Int>()
    // Iterative DFS (depth-limited like Web) to avoid recursion limits.
    func compute(_ root: Int) throws {
      var stack: [(Int, [Double]?, Int)] = [(root, nil, 0)]
      while let (i, parent, depth) = stack.popLast() {
        if depth > 128 || i < 0 || i >= count || visited.contains(i) { continue }
        visited.insert(i)
        guard let n = obj(nodes[i]) else { continue }
        let local = localMatrix(n)
        out[i] = parent.map { mulMat4($0, local) } ?? local
        for c in children(n).reversed() {
          if let ci = int(c) { stack.append((ci, out[i], depth + 1)) }
        }
      }
    }
    var roots: [Int] = []
    let active = obj(arr(g["scenes"])?.at(int(g["scene"] ?? 0.0) ?? -1))
    if let activeNodes = arr(active?["nodes"]) {
      for r in activeNodes.a { if let i = int(r) { roots.append(i) } }
    } else {
      for i in 0..<count where !childIdx.contains(i) { roots.append(i) }
    }
    for r in roots { try compute(r) }
    for i in 0..<count where !childIdx.contains(i) && !roots.contains(i) { try compute(i) }
    return out
  }

  static func computeSubtreeBounds(_ doc: Doc, _ roots: [Int]) throws -> Bounds {
    let g = doc.gltf
    let bin = [UInt8](doc.bin)
    let matrices = try worldMatrices(g)
    var mn = [Double](repeating: .infinity, count: 3)
    var mx = [Double](repeating: -.infinity, count: 3)
    for i in try collectDescendants(g, roots) {
      let node = try nodeAt(g, i)
      if obj(node["extensions"])?.has("EXT_mesh_gpu_instancing") == true || node.has("skin") {
        throw err("Bounds constraints on skinned or instanced targets need an explicit adapter")
      }
      guard let mesh = obj(arr(g["meshes"])?.at(int(node["mesh"]) ?? -1)) else { continue }
      for pAny in arr(mesh["primitives"])?.a ?? [] {
        guard let p = obj(pAny) else { continue }
        let accessor = obj(
          arr(g["accessors"])?.at(int(obj(p["attributes"])?["POSITION"]) ?? -1))
        if !isNull(accessor?["sparse"])
          || meshoptExt(arr(g["bufferViews"])?.at(int(accessor?["bufferView"]) ?? -1)) != nil
        {
          throw err("Compressed or sparse bounds need decoded bufferViews")
        }
        guard let positions = try readPositions(g, bin, accessor) else {
          throw err("Target has no readable positions")
        }
        let vertCount = positions.count
        var indices: [Int]? = nil
        if p.has("indices") {
          indices = try readPrimitiveIndices(g, bin, int(p["indices"]) ?? -1, vertCount)
        }
        var seen: [Bool]? = indices != nil ? [Bool](repeating: false, count: vertCount) : nil
        let drawCount = indices?.count ?? vertCount
        let m = matrices[i]
        for k in 0..<drawCount {
          let vi = indices?[k] ?? k
          if seen != nil {
            if seen![vi] { continue }
            seen![vi] = true
          }
          let px = positions.get(vi, 0)
          let py = positions.get(vi, 1)
          let pz = positions.get(vi, 2)
          for axis in 0..<3 {
            var v: Double = m[12 + axis]
            v += m[axis] * px
            v += m[4 + axis] * py
            v += m[8 + axis] * pz
            if !v.isFinite || !Float(v).isFinite { throw err("Target transform is not representable") }
            mn[axis] = Swift.min(mn[axis], v)
            mx[axis] = Swift.max(mx[axis], v)
          }
        }
      }
    }
    if !mn[0].isFinite { throw err("Target has no geometry") }
    return Bounds(min: mn, max: mx)
  }

  // MARK: - Compaction

  @discardableResult
  private static func compactList(_ g: SEObj, _ key: String, _ live: Set<Int>) -> [Int: Int] {
    var remap: [Int: Int] = [:]
    guard let src = arr(g[key]) else { return remap }
    var out: [Any] = []
    for i in src.a.indices where live.contains(i) {
      remap[i] = out.count
      out.append(src.a[i])
    }
    if out.isEmpty { g.remove(key) } else { g[key] = SEArr(out) }
    return remap
  }

  private struct DynamicRef {}
  private struct Undefined {}

  /// True when `v` (any JSON value) contains an object key `key` at any depth.
  static func hasKey(_ v: Any?, _ key: String) -> Bool {
    if let o = obj(v) { return o.has(key) || o.d.values.contains { hasKey($0, key) } }
    if let a = arr(v) { return a.a.contains { hasKey($0, key) } }
    return false
  }

  /// Port of Web `compactGltfDocument`. Returns the node remap.
  @discardableResult
  static func compactGltfDocument(_ doc: Doc, replacedTargets: Set<Int> = []) throws -> [Int: Int] {
    let g = doc.gltf
    var sceneRoots: [Int] = []
    for s in arr(g["scenes"])?.a ?? [] {
      for r in arr(obj(s)?["nodes"])?.a ?? [] {
        guard let i = int(r) else { throw err("Invalid node reference") }
        sceneRoots.append(i)
      }
    }
    var liveNodes = Set(try collectDescendants(g, sceneRoots))
    var queue = Array(liveNodes)
    while let ni = queue.popLast() {
      let nd = obj(arr(g["nodes"])?.at(ni))
      let skin = obj(arr(g["skins"])?.at(int(nd?["skin"]) ?? -1))
      var extra: [Any] = []
      if let skin = skin {
        extra.append(contentsOf: arr(skin["joints"])?.a ?? [])
        if let sk = skin["skeleton"] { extra.append(sk) }
      }
      extra.append(contentsOf: arr(obj(obj(nd?["extensions"])?["MSFT_lod"])?["ids"])?.a ?? [])
      for j in extra {
        guard let ji = int(j) else { continue }
        for d in try collectDescendants(g, [ji]) where !liveNodes.contains(d) {
          liveNodes.insert(d)
          queue.append(d)
        }
      }
    }

    let nodeCount = arr(g["nodes"])?.count ?? 0
    let nodeMap = compactList(g, "nodes", liveNodes)
    if nodeMap.count != nodeCount && (arr(g["nodes"])?.a ?? []).contains(where: { hasKey($0, "__mhc_link_type") }) {
      throw err("Unsupported MOZ_hubs_components node link")
    }
    for s in arr(g["scenes"])?.a ?? [] {
      guard let sm = obj(s), let sn = arr(sm["nodes"]) else { continue }
      sm["nodes"] = ints(sn.a.compactMap { int($0).flatMap { nodeMap[$0] } })
    }
    let nodes = arr(g["nodes"])?.a ?? []
    for nAny in nodes {
      guard let n = obj(nAny) else { continue }
      if n.has("children") {
        let ch = try children(n).map { c -> Int in
          guard let v = nodeMap[int(c) ?? -1] else { throw err("Invalid node reference") }
          return v
        }
        if ch.isEmpty { n.remove("children") } else { n["children"] = ints(ch) }
      }
      if let lod = obj(obj(n["extensions"])?["MSFT_lod"]), let ids = arr(lod["ids"]) {
        lod["ids"] = ints(
          try ids.a.map { c -> Int in
            guard let v = nodeMap[int(c) ?? -1] else { throw err("Detached MSFT_lod node") }
            return v
          })
      }
    }
    if let extras = obj(obj(g["asset"])?["extras"]), let lights = arr(extras["lights"]) {
      extras["lights"] = SEArr(
        lights.a.filter { lAny in
          guard let l = obj(lAny), let ni = num(l["nodeIndex"]) else { return true }
          guard let next = nodeMap[int(ni) ?? -1] else { return false }
          l["nodeIndex"] = Double(next)
          return true
        })
    }

    var animMap: [Int: Int] = [:]
    if let anims = arr(g["animations"]) {
      var kept: [Any] = []
      for (oldIdx, aAny) in anims.a.enumerated() {
        guard let anim = obj(aAny) else { continue }
        let chs = (arr(anim["channels"])?.a ?? []).filter { c in
          let t = obj(obj(c)?["target"])
          return !(t?.has("node") ?? false) || nodeMap[int(t?["node"]) ?? -1] != nil
        }
        if chs.isEmpty { continue }
        var liveS = Set<Int>()
        for c in chs {
          guard let cm = obj(c) else { continue }
          if let t = obj(cm["target"]), t.has("node") { put(t, "node", nodeMap[int(t["node"]) ?? -1]) }
          if let s = int(cm["sampler"]) { liveS.insert(s) }
        }
        let sm = compactList(anim, "samplers", liveS)
        for c in chs {
          guard let cm = obj(c), let s = int(cm["sampler"]) else { continue }
          put(cm, "sampler", sm[s])
        }
        anim["channels"] = SEArr(chs)
        animMap[oldIdx] = kept.count
        kept.append(anim)
      }
      if kept.isEmpty { g.remove("animations") } else { g["animations"] = SEArr(kept) }
    }

    var liveSkins = Set<Int>(), liveCams = Set<Int>(), liveMeshes = Set<Int>()
    for nAny in nodes {
      guard let n = obj(nAny) else { continue }
      if let v = int(n["skin"]) { liveSkins.insert(v) }
      if let v = int(n["camera"]) { liveCams.insert(v) }
      if let v = int(n["mesh"]) { liveMeshes.insert(v) }
    }
    let skinMap = compactList(g, "skins", liveSkins)
    let camMap = compactList(g, "cameras", liveCams)
    let meshMap = compactList(g, "meshes", liveMeshes)
    for nAny in nodes {
      guard let n = obj(nAny) else { continue }
      if n.has("skin") { put(n, "skin", skinMap[int(n["skin"]) ?? -1]) }
      if n.has("camera") { put(n, "camera", camMap[int(n["camera"]) ?? -1]) }
      if n.has("mesh") { put(n, "mesh", meshMap[int(n["mesh"]) ?? -1]) }
    }
    for skAny in arr(g["skins"])?.a ?? [] {
      guard let sk = obj(skAny) else { continue }
      if let j = arr(sk["joints"]) {
        sk["joints"] = SEArr(j.a.map { x -> Any in nodeMap[int(x) ?? -1].map { Double($0) } ?? NSNull() })
      }
      if sk.has("skeleton") { put(sk, "skeleton", nodeMap[int(sk["skeleton"]) ?? -1]) }
    }

    var liveMats = Set<Int>(), liveAccs = Set<Int>()
    var matMap: [Int: Int]? = nil
    var accMap: [Int: Int]? = nil
    func ref(_ o: SEObj?, _ k: String, _ isMat: Bool, _ map: [Int: Int]?) {
      guard let o = o, let v = num(o[k]) else { return }
      if let map = map {
        put(o, k, map[int(v) ?? -1])
      } else if let i = int(v) {
        if isMat { liveMats.insert(i) } else { liveAccs.insert(i) }
      }
    }
    func visitMeshAndAnimRefs() {
      for sk in arr(g["skins"])?.a ?? [] { ref(obj(sk), "inverseBindMatrices", false, accMap) }
      for a in arr(g["animations"])?.a ?? [] {
        for s in arr(obj(a)?["samplers"])?.a ?? [] {
          ref(obj(s), "input", false, accMap)
          ref(obj(s), "output", false, accMap)
        }
      }
      for nAny in nodes {
        if let ia = obj(obj(obj(obj(nAny)?["extensions"])?["EXT_mesh_gpu_instancing"])?["attributes"]) {
          for k in ia.d.keys.sorted() { ref(ia, k, false, accMap) }
        }
      }
      for m in arr(g["meshes"])?.a ?? [] {
        for pAny in arr(obj(m)?["primitives"])?.a ?? [] {
          guard let p = obj(pAny) else { continue }
          ref(p, "material", true, matMap)
          ref(p, "indices", false, accMap)
          for a in [p["attributes"] as Any] + (arr(p["targets"])?.a ?? []) {
            guard let am = obj(a) else { continue }
            for k in am.d.keys.sorted() { ref(am, k, false, accMap) }
          }
          for vm in arr(obj(obj(p["extensions"])?["KHR_materials_variants"])?["mappings"])?.a ?? [] {
            ref(obj(vm), "material", true, matMap)
          }
        }
      }
    }
    visitMeshAndAnimRefs()
    // Material-level MSFT_lod: lower LODs stay live with their highest LOD.
    func lodIds(_ mi: Int) -> [Any] {
      arr(obj(obj(obj(arr(g["materials"])?.at(mi))?["extensions"])?["MSFT_lod"])?["ids"])?.a ?? []
    }
    var matQueue = Array(liveMats)
    while let mi = matQueue.popLast() {
      for id in lodIds(mi) {
        if let i = int(id), !liveMats.contains(i) {
          liveMats.insert(i)
          matQueue.append(i)
        }
      }
    }
    matMap = compactList(g, "materials", liveMats)
    accMap = compactList(g, "accessors", liveAccs)
    visitMeshAndAnimRefs()
    for m in arr(g["materials"])?.a ?? [] {
      guard let lod = obj(obj(obj(m)?["extensions"])?["MSFT_lod"]), let ids = arr(lod["ids"]) else { continue }
      lod["ids"] = ints(
        try ids.a.map { c -> Int in
          guard let v = matMap?[int(c) ?? -1] else { throw err("Detached MSFT_lod material") }
          return v
        })
    }

    var liveTexs = Set<Int>()
    for m in arr(g["materials"])?.a ?? [] {
      visitMatTextures(m) { t in if let i = int(t["index"]) { liveTexs.insert(i) } }
    }
    let texMap = compactList(g, "textures", liveTexs)
    for m in arr(g["materials"])?.a ?? [] {
      visitMatTextures(m) { t in put(t, "index", texMap[int(t["index"]) ?? -1]) }
    }

    var liveSamps = Set<Int>(), liveImgs = Set<Int>()
    for tAny in arr(g["textures"])?.a ?? [] {
      guard let t = obj(tAny) else { continue }
      if let v = int(t["sampler"]) { liveSamps.insert(v) }
      if let v = int(t["source"]) { liveImgs.insert(v) }
    }
    let sampMap = compactList(g, "samplers", liveSamps)
    let imgMap = compactList(g, "images", liveImgs)
    for tAny in arr(g["textures"])?.a ?? [] {
      guard let t = obj(tAny) else { continue }
      if t.has("sampler") { put(t, "sampler", sampMap[int(t["sampler"]) ?? -1]) }
      if t.has("source") { put(t, "source", imgMap[int(t["source"]) ?? -1]) }
    }

    var liveBvs = Set<Int>()
    var bvMap: [Int: Int]? = nil
    func bvRef(_ o: SEObj?) {
      guard let o = o, let v = num(o["bufferView"]) else { return }
      if let map = bvMap { put(o, "bufferView", map[int(v) ?? -1]) } else if let i = int(v) { liveBvs.insert(i) }
    }
    func visitBvRefs() {
      for aAny in arr(g["accessors"])?.a ?? [] {
        guard let a = obj(aAny) else { continue }
        bvRef(a)
        bvRef(obj(obj(a["sparse"])?["indices"]))
        bvRef(obj(obj(a["sparse"])?["values"]))
      }
      for im in arr(g["images"])?.a ?? [] { bvRef(obj(im)) }
      for au in arr(obj(obj(g["extensions"])?["KHR_audio_emitter"])?["audio"])?.a ?? [] { bvRef(obj(au)) }
    }
    visitBvRefs()
    bvMap = compactList(g, "bufferViews", liveBvs)
    visitBvRefs()

    let ptrMaps: [String: [Int: Int]] = [
      "nodes": nodeMap, "meshes": meshMap, "materials": matMap ?? [:], "textures": texMap,
      "images": imgMap, "samplers": sampMap, "skins": skinMap, "cameras": camMap,
      "animations": animMap, "accessors": accMap ?? [:], "bufferViews": bvMap ?? [:],
    ]

    func remapSlot(_ bag: SEObj?, _ key: String, _ fn: (Any?) throws -> Any?) throws -> Bool {
      guard let bag = bag, bag.has(key) else { return false }
      let raw = bag[key]
      if let ro = obj(raw) {
        if ro.has("node") { throw err("Dynamic interactivity reference cannot be remapped") }
        if !ro.has("value") { throw err("Invalid interactivity binding") }
        let v = ro["value"]
        if let va = arr(v), va.count == 1 {
          va.a[0] = try fn(va.a[0]) ?? NSNull()
        } else {
          ro["value"] = try fn(v) ?? NSNull()
        }
        return true
      }
      bag[key] = try fn(raw) ?? NSNull()
      return true
    }

    func isDigits(_ s: String) -> Bool { !s.isEmpty && s.allSatisfy { $0 >= "0" && $0 <= "9" } }

    func remapPointer(_ ptr: Any?, _ tplNode: SEObj?) throws -> String {
      guard let p = ptr as? String, p.hasPrefix("/") else { throw err("Invalid glTF pointer") }
      var segs = String(p.dropFirst()).components(separatedBy: "/")
      if segs.count < 2 { throw err("Invalid glTF pointer") }
      for (si, seg) in segs.enumerated() {
        let unesc = seg.replacingOccurrences(of: "~1", with: "/").replacingOccurrences(of: "~0", with: "~")
        if unesc.isEmpty || forbiddenPtrSegments.contains(unesc) || forbiddenPtrSegments.contains(seg)
          || (si >= 2 && indexLeafSegments.contains(unesc))
        {
          throw err("Unsupported glTF pointer segment")
        }
      }
      if segs[0] == "extensions" {
        let lightCount =
          arr(obj(obj(g["extensions"])?["KHR_lights_punctual"])?["lights"])?.count ?? 0
        if segs[1] == "KHR_lights_punctual", segs.count > 3, segs[2] == "lights", isDigits(segs[3]),
          segs[3].count < 10, let li = Int(segs[3]), li < lightCount
        {
          return p
        }
        throw err("Unsupported extension pointer")
      }
      guard let map = ptrMaps[segs[0]] else { throw err("Unsupported pointer root \"\(segs[0])\"") }
      func checkReplacedNodeProp(_ oldIdx: Int) throws {
        let s2 = segs.count > 2 ? segs[2] : ""
        let s3 = segs.count > 3 ? segs[3] : ""
        if segs[0] == "nodes" && replacedTargets.contains(oldIdx)
          && !(s2 == "translation" || s2 == "rotation" || s2 == "scale" || s2 == "visible"
            || (s2 == "extensions" && s3 == "KHR_node_visibility"))
        {
          throw err("Pointer targets replaced node payload")
        }
      }
      func mapCollectionIdx(_ v: Any?) throws -> Any? {
        guard let i = int(v) else { throw err("Invalid pointer index") }
        guard let next = map[i] else { throw err("Edit detaches resource referenced by pointer") }
        try checkReplacedNodeProp(i)
        return Double(next)
      }
      if isDigits(segs[1]) {
        let idx: Double = segs[1].count < 16 ? (Double(segs[1]) ?? -1) : -1
        let mapped = try mapCollectionIdx(idx)
        segs[1] = String(int(mapped) ?? 0)
        return "/" + segs.joined(separator: "/")
      }
      if let tplNode = tplNode, segs[1].hasPrefix("{"), segs[1].hasSuffix("}"), segs[1].count > 2 {
        let param = String(segs[1].dropFirst().dropLast())
        if param.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) && $0.isASCII || $0 == "_" }) {
          let inVals = try remapSlot(obj(tplNode["values"]), param, mapCollectionIdx)
          let inCfg = try remapSlot(obj(tplNode["configuration"]), param, mapCollectionIdx)
          if !inVals && !inCfg { throw err("Unbound interactivity pointer template") }
          return p
        }
      }
      throw err("Unremappable glTF pointer")
    }

    for aAny in arr(g["animations"])?.a ?? [] {
      for chAny in arr(obj(aAny)?["channels"])?.a ?? [] {
        let target = obj(obj(chAny)?["target"])
        if let kp = obj(obj(target?["extensions"])?["KHR_animation_pointer"]) {
          kp["pointer"] = try remapPointer(kp["pointer"], nil)
        } else if (target?["path"] as? String) == "pointer" {
          throw err("Invalid KHR_animation_pointer channel")
        }
      }
    }

    if let gExt = obj(g["extensions"]), gExt.has("KHR_interactivity") {
      let ext = obj(gExt["KHR_interactivity"])
      let graphs: [Any]
      if let gs = arr(ext?["graphs"]) {
        graphs = gs.a
      } else if let e = ext, arr(e["nodes"]) != nil {
        graphs = [e]
      } else {
        throw err("Invalid KHR_interactivity extension")
      }
      let selectRe = try NSRegularExpression(pattern: "^(pointer|event|scene)/on(Select|HoverIn|HoverOut)$")
      let animRe = try NSRegularExpression(pattern: "^animation/(start|stop|stopAt|resetAt)$")
      let okRe = try NSRegularExpression(
        pattern: "^(flow/|math/|type/|variable/|(customE|e)vent/(onStart|onTick|send|receive)$|debug/log$)")
      func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
      }
      for grAny in graphs {
        let gr = obj(grAny)
        let decls = arr(gr?["declarations"])?.a ?? []
        guard let gnodes = arr(gr?["nodes"]) else { throw err("Invalid KHR_interactivity graph") }
        for gnAny in gnodes.a {
          guard let gn = obj(gnAny) else { throw err("Invalid KHR_interactivity node") }
          if let vals = obj(gn["values"]) {
            for k in vals.d.keys.sorted() {
              guard let sv = obj(vals[k]) else { continue }
              let sock = sv["socket"] as? String
              if num(sv["node"]) != nil
                && (sock == "nodeIndex" || sock == "meshIndex" || sock == "hitNodeIndex")
              {
                throw err("Dynamic interactivity nodeIndex output cannot be remapped")
              }
            }
          }
          // JS: `gn.op || (typeof gn.declaration === 'number' ? decls[gn.declaration]?.op : '')`.
          var op = (gn["op"] as? String) ?? ""
          if op.isEmpty, num(gn["declaration"]) != nil {
            let di = int(gn["declaration"]) ?? -1
            let decl: Any? = di >= 0 && di < decls.count ? decls[di] : nil
            op = (obj(decl)?["op"] as? String) ?? "undefined"
          }
          if op == "pointer/get" || op == "pointer/set" || op == "pointer/interpolate" {
            let cOk = try remapSlot(obj(gn["configuration"]), "pointer") { try remapPointer($0, gn) }
            let vOk = try remapSlot(obj(gn["values"]), "pointer") { try remapPointer($0, gn) }
            if !cOk && !vOk { throw err("Missing interactivity pointer") }
          } else if matches(selectRe, op) {
            let mapHitNode: (Any?) throws -> Any? = { v in
              if isNull(v) { return v }
              guard let i = int(v) else { throw err("Invalid interactivity nodeIndex") }
              if i < 0 { return Double(i) }
              guard let next = nodeMap[i] else {
                throw err("Edit detaches node referenced by KHR_interactivity")
              }
              return Double(next)
            }
            for k in ["nodeIndex", "node"] {
              _ = try remapSlot(obj(gn["configuration"]), k, mapHitNode)
              _ = try remapSlot(obj(gn["values"]), k, mapHitNode)
            }
          } else if matches(animRe, op) {
            let mapAnim: (Any?) throws -> Any? = { v in
              if isNull(v) { return v }
              if let s = v as? String {
                if !(arr(g["animations"])?.a ?? []).contains(where: { (obj($0)?["name"] as? String) == s }) {
                  throw err("Edit detaches animation referenced by KHR_interactivity")
                }
                return s
              }
              guard let i = int(v) else { throw err("Invalid interactivity animation") }
              guard let next = animMap[i] else {
                throw err("Edit detaches animation referenced by KHR_interactivity")
              }
              return Double(next)
            }
            _ = try remapSlot(obj(gn["configuration"]), "animation", mapAnim)
            _ = try remapSlot(obj(gn["values"]), "animation", mapAnim)
          } else if !matches(okRe, op) {
            throw err("Unsupported KHR_interactivity op \"\(op)\"")
          }
        }
      }
    }

    // Repack BIN (meshopt fallback bufferViews move to buffer 1).
    let src = [UInt8](doc.bin)
    var slices: [(Int, Int, Int)] = []
    var len = 0
    var fbLen = 0
    var fbExt: String? = nil
    var usedExt = false
    var usedKhr = false
    func rangeOk(_ off: Double, _ bl: Double) -> Bool {
      off == off.rounded() && bl == bl.rounded() && off >= 0 && bl >= 0 && off + bl <= Double(src.count)
    }
    for bvAny in arr(g["bufferViews"])?.a ?? [] {
      guard let bv = obj(bvAny) else { throw err("Invalid bufferView byte range") }
      if let mExt = meshoptExt(bv) {
        if (num(mExt["buffer"]) ?? 0) != 0 { throw err("Unsupported meshopt buffer") }
        let off = num(mExt["byteOffset"]) ?? 0
        let bl = num(mExt["byteLength"]) ?? 0
        if !rangeOk(off, bl) { throw err("Invalid meshopt byte range") }
        let isKhr = obj(bv["extensions"])?.has("KHR_meshopt_compression") == true
        if isKhr { usedKhr = true } else { usedExt = true }
        len = (len + 3) & ~3
        mExt["buffer"] = 0.0
        mExt["byteOffset"] = Double(len)
        slices.append((Int(off), Int(bl), len))
        len += Int(bl)
        if (num(bv["buffer"]) ?? 0) != 0 {
          fbExt = isKhr ? "KHR_meshopt_compression" : "EXT_meshopt_compression"
          fbLen = (fbLen + 3) & ~3
          bv["buffer"] = 1.0
          bv["byteOffset"] = Double(fbLen)
          guard let bvl = int(bv["byteLength"] ?? 0.0), bvl >= 0, bvl <= maxBytes else {
            throw err("Invalid bufferView byte range")
          }
          fbLen += bvl
        } else {
          bv["buffer"] = 0.0
          bv["byteOffset"] = 0.0
        }
      } else {
        if (num(bv["buffer"]) ?? 0) != 0 { throw err("Unsupported buffer reference") }
        let off = num(bv["byteOffset"]) ?? 0
        let bl = num(bv["byteLength"]) ?? 0
        if !rangeOk(off, bl) { throw err("Invalid bufferView byte range") }
        len = (len + 3) & ~3
        bv["buffer"] = 0.0
        bv["byteOffset"] = Double(len)
        slices.append((Int(off), Int(bl), len))
        len += Int(bl)
      }
      if len > maxBytes || fbLen > maxBytes { throw err("Edit document exceeds storage limit") }
    }
    let total = (len + 3) & ~3
    var packed = [UInt8](repeating: 0, count: total)
    for (o, l, d) in slices where l > 0 {
      packed.replaceSubrange(d..<(d + l), with: src[o..<(o + l)])
    }
    doc.bin = Data(packed)
    if total > 0 || fbLen > 0 {
      var buffers: [Any] = [SEObj(["byteLength": Double(total)])]
      if fbLen > 0, let fbExt = fbExt {
        buffers.append(
          SEObj([
            "byteLength": Double((fbLen + 3) & ~3),
            "extensions": SEObj([fbExt: SEObj(["fallback": true])]),
          ]))
      }
      g["buffers"] = SEArr(buffers)
    } else {
      g.remove("buffers")
    }
    for field in ["extensionsUsed", "extensionsRequired"] {
      guard let l = arr(g[field]) else { continue }
      let kept = l.a.filter { e in
        let s = e as? String
        return (s != "EXT_meshopt_compression" || usedExt) && (s != "KHR_meshopt_compression" || usedKhr)
      }
      if kept.isEmpty { g.remove(field) } else { g[field] = SEArr(kept) }
    }
    return nodeMap
  }

  // MARK: - Materials

  static func firstMaterial(_ g: SEObj, _ roots: [Int]) throws -> SEObj {
    for i in try collectDescendants(g, roots) {
      let mesh = obj(arr(g["meshes"])?.at(int(try nodeAt(g, i)["mesh"]) ?? -1))
      if let primitive = obj(arr(mesh?["primitives"])?.at(0)) {
        return obj(arr(g["materials"])?.at(int(primitive["material"]) ?? -1)) ?? SEObj()
      }
    }
    throw err("Material target has no primitives")
  }

  private static func nums(_ v: Any?, _ fallback: [Double]) -> [Double] {
    guard let a = arr(v) else { return fallback }
    return a.a.map { num($0) ?? .nan }
  }

  static func sameMaterialProps(_ a: SEObj, _ b: SEObj) -> Bool {
    func pick(_ m: SEObj) -> [[Double]] {
      var out: [[Double]] = []
      if let p = obj(m["pbrMetallicRoughness"]) {
        out.append(nums(p["baseColorFactor"], [1, 1, 1, 1]))
        out.append([num(p["metallicFactor"]) ?? 1, num(p["roughnessFactor"]) ?? 1])
      } else {
        out.append([.infinity])
      }
      out.append(nums(m["emissiveFactor"], [0, 0, 0]))
      return out
    }
    let alphaA = (a["alphaMode"] as? String) ?? "OPAQUE"
    let alphaB = (b["alphaMode"] as? String) ?? "OPAQUE"
    let dsA = (a["doubleSided"] as? Bool) == true
    let dsB = (b["doubleSided"] as? Bool) == true
    return pick(a) == pick(b) && alphaA == alphaB && dsA == dsB
  }

  // MARK: - Guards

  static func assertSafeEditSubtree(_ g: SEObj, _ affected: Set<Int>, _ allowAnimatedRoots: Set<Int>) throws {
    let nodes = nodesOf(g)
    var bad = affected.contains { i in
      guard let n = obj(nodes[i]) else { return true }
      return n.has("skin")
        || (obj(n["extensions"])?.d.keys.contains { !safeTargetNodeExtensions.contains($0) } ?? false)
    }
    if !bad {
      bad = nodes.indices.contains { ni in
        if affected.contains(ni) { return false }
        let ids = arr(obj(obj(obj(nodes[ni])?["extensions"])?["MSFT_lod"])?["ids"])?.a ?? []
        return ids.contains { int($0).map { affected.contains($0) } ?? false }
      }
    }
    if !bad {
      for a in arr(g["animations"])?.a ?? [] {
        for ch in arr(obj(a)?["channels"])?.a ?? [] {
          let t = obj(obj(ch)?["target"])
          guard let tn = int(t?["node"]) else { continue }
          if (affected.contains(tn) && !allowAnimatedRoots.contains(tn))
            || (allowAnimatedRoots.contains(tn) && (t?["path"] as? String) == "weights")
          {
            bad = true
          }
        }
      }
    }
    if bad { throw err("Skinned, instanced, LOD, or animated targets unsupported") }
  }

  static func assertNoOverlap(_ g: SEObj, _ selected: [Int]) throws {
    for i in selected {
      for j in selected where j != i {
        if try collectDescendants(g, [j]).contains(i) { throw err("Overlapping edit targets") }
      }
    }
  }

  static func assertReplacementSupported(_ g: SEObj, _ r: SEObj) throws {
    let disallowed = (arr(r["nodes"])?.a ?? []).contains { nAny in
      guard let n = obj(nAny) else { return false }
      return n.has("skin")
        || (obj(n["extensions"])?.d.keys.contains { $0 != "KHR_node_visibility" } ?? false)
    }
    let used = (arr(r["extensionsUsed"])?.a ?? []) + (arr(r["extensionsRequired"])?.a ?? [])
    if used.contains(where: { !allowedReplacementExtensions.contains(($0 as? String) ?? "") })
      || !isNull(r["extensions"])
      || (arr(r["skins"])?.count ?? 0) > 0 || (arr(r["animations"])?.count ?? 0) > 0
      || (arr(r["cameras"])?.count ?? 0) > 0 || disallowed
    {
      throw err("Unsupported replacement features")
    }
    func badBufs(_ v: Any?) -> Bool {
      (arr(v)?.a ?? []).enumerated().contains { i, b in
        !isNull(obj(b)?["uri"]) || (i > 0 && (meshoptExt(b)?["fallback"] as? Bool) != true)
      }
    }
    if badBufs(g["buffers"]) || badBufs(r["buffers"]) {
      throw err("Edits require a single embedded binary buffer")
    }
  }

  static func activeSceneHasMesh(_ g: SEObj) -> Bool {
    let scene = obj(arr(g["scenes"])?.at(int(g["scene"] ?? 0.0) ?? -1))
    var seen = Set<Int>()
    var pending = arr(scene?["nodes"])?.a ?? []
    let nodes = nodesOf(g)
    while let raw = pending.popLast() {
      guard let i = int(raw), !seen.contains(i), i >= 0, i < nodes.count, let n = obj(nodes[i])
      else { continue }
      seen.insert(i)
      if n.has("mesh") { return true }
      pending.append(contentsOf: children(n))
    }
    return false
  }

  /// Fail-closed scan: no interactivity/animation pointer may reach `nodes`.
  static func assertNodesUnreferenced(_ g: SEObj, _ nodes: Set<Int>) throws {
    enum Ref {
      case index(Int)
      case dynamic
    }
    func ptrNode(_ p: Any?) -> Ref? {
      guard let s = p as? String, s.hasPrefix("/nodes/") else { return nil }
      let seg = String(s.dropFirst(7)).components(separatedBy: "/")[0]
      if seg.isEmpty { return nil }
      if seg.allSatisfy({ $0 >= "0" && $0 <= "9" }) {
        if seg.count < 16, let i = Int(seg) { return .index(i) }
        return .dynamic
      }
      return .dynamic
    }
    for a in arr(g["animations"])?.a ?? [] {
      for ch in arr(obj(a)?["channels"])?.a ?? [] {
        let ptr = obj(obj(obj(obj(ch)?["target"])?["extensions"])?["KHR_animation_pointer"])?["pointer"]
        switch ptrNode(ptr) {
        case .dynamic?: throw err("Edit detaches node referenced by KHR_animation_pointer")
        case .index(let i)? where nodes.contains(i):
          throw err("Edit detaches node referenced by KHR_animation_pointer")
        default: break
        }
      }
    }
    guard let gExt = obj(g["extensions"]), gExt.has("KHR_interactivity") else { return }
    let ext = obj(gExt["KHR_interactivity"])
    let graphs: [Any]
    if let gs = arr(ext?["graphs"]) {
      graphs = gs.a
    } else if let e = ext, arr(e["nodes"]) != nil {
      graphs = [e]
    } else {
      throw err("Invalid KHR_interactivity extension")
    }
    func slotValue(_ bag: SEObj?, _ key: String) -> Any {
      guard let bag = bag, bag.has(key) else { return Undefined() }
      let raw = bag[key]
      if let ro = obj(raw) {
        if ro.has("node") { return DynamicRef() }
        if !ro.has("value") { return Undefined() }
        let v = ro["value"]
        if let va = arr(v), va.count == 1 { return va.a[0] }
        return v ?? NSNull()
      }
      if let ra = arr(raw), ra.count == 1 { return ra.a[0] }
      return raw ?? NSNull()
    }
    for grAny in graphs {
      guard let gnodes = arr(obj(grAny)?["nodes"]) else { throw err("Invalid KHR_interactivity graph") }
      for gnAny in gnodes.a {
        guard let gn = obj(gnAny) else { continue }
        for bag in [obj(gn["configuration"]), obj(gn["values"])] {
          guard let bag = bag else { continue }
          for key in bag.d.keys.sorted() {
            let v = slotValue(bag, key)
            if key == "nodeIndex" || key == "node", num(v) != nil {
              if let i = int(v), nodes.contains(i) {
                throw err("Edit detaches node referenced by KHR_interactivity")
              }
              continue
            }
            guard let ref = ptrNode(v) else { continue }
            if case .index(let i) = ref {
              if nodes.contains(i) { throw err("Edit detaches node referenced by KHR_interactivity") }
              continue
            }
            var bound: [Any] = [DynamicRef()]
            if let s = v as? String, s.hasPrefix("/nodes/{"),
              let close = s.dropFirst(8).firstIndex(of: "}")
            {
              let param = String(s[s.index(s.startIndex, offsetBy: 8)..<close])
              if !param.isEmpty,
                param.unicodeScalars.allSatisfy({
                  ($0.isASCII && CharacterSet.alphanumerics.contains($0)) || $0 == "_"
                })
              {
                bound = [slotValue(obj(gn["values"]), param), slotValue(obj(gn["configuration"]), param)]
              }
            }
            let known = bound.filter { !($0 is Undefined) }
            let ok =
              !known.isEmpty
              && known.allSatisfy { b in
                guard num(b) != nil, let i = int(b) else { return false }
                return !nodes.contains(i)
              }
            if !ok {
              throw err("Edit may detach node referenced by a dynamic KHR_interactivity pointer")
            }
          }
        }
      }
    }
  }

  // MARK: - Merge

  private static let mergeFields = [
    "bufferViews", "accessors", "images", "samplers", "textures", "materials", "meshes", "nodes",
  ]

  static func assertBufferViewRanges(_ doc: Doc) throws {
    for bvAny in arr(doc.gltf["bufferViews"])?.a ?? [] {
      guard let bv = obj(bvAny) else { throw err("Invalid bufferView byte range") }
      let mExt = meshoptExt(bv)
      if mExt == nil && (num(bv["buffer"]) ?? 0) != 0 { continue }
      let holder = mExt ?? bv
      let off = num(holder["byteOffset"]) ?? 0
      let bl = num(holder["byteLength"]) ?? 0
      if off != off.rounded() || bl != bl.rounded() || off < 0 || bl < 0
        || off + bl > Double(doc.bin.count)
      {
        throw err(mExt != nil ? "Invalid meshopt byte range" : "Invalid bufferView byte range")
      }
    }
  }

  static func mergeReplacementResources(_ base: Doc, _ candidate: Doc) throws -> [String: Int] {
    let g = base.gltf
    let r = candidate.gltf
    var offset: [String: Int] = [:]
    for f in mergeFields {
      offset[f] = list(g, f).count
      _ = list(r, f)
    }
    let byteOffset = (base.bin.count + 3) & ~3
    if byteOffset + candidate.bin.count > maxBytes { throw err("Merged edit exceeds storage limit") }
    try assertBufferViewRanges(candidate)
    func shift(_ o: SEObj?, _ k: String, _ by: Int) throws {
      guard let o = o, o.has(k) else { return }
      guard let v = int(o[k]) else { throw err("Invalid replacement reference") }
      o[k] = Double(v + by)
    }
    for bvAny in list(r, "bufferViews").a {
      guard let bv = obj(bvAny) else { throw err("Invalid bufferView byte range") }
      if let mExt = meshoptExt(bv) {
        if (num(mExt["buffer"]) ?? 0) != 0 { throw err("Unsupported meshopt buffer") }
        mExt["buffer"] = 0.0
        mExt["byteOffset"] = (num(mExt["byteOffset"]) ?? 0) + Double(byteOffset)
      } else {
        if (num(bv["buffer"]) ?? 0) != 0 { throw err("Unsupported buffer reference") }
        bv["buffer"] = 0.0
        bv["byteOffset"] = (num(bv["byteOffset"]) ?? 0) + Double(byteOffset)
      }
    }
    let bvOff = offset["bufferViews"]!
    for aAny in list(r, "accessors").a {
      guard let a = obj(aAny) else { continue }
      try shift(a, "bufferView", bvOff)
      if let sp = obj(a["sparse"]) {
        for part in ["indices", "values"] {
          guard let pm = obj(sp[part]) else { throw err("Invalid replacement reference") }
          try shift(pm, "bufferView", bvOff)
        }
      }
    }
    for im in list(r, "images").a { try shift(obj(im), "bufferView", bvOff) }
    for tAny in list(r, "textures").a {
      guard let t = obj(tAny) else { continue }
      try shift(t, "source", offset["images"]!)
      try shift(t, "sampler", offset["samplers"]!)
      if !isNull(t["extensions"]) {
        throw err("Replacement texture extensions require an explicit adapter")
      }
    }
    for m in list(r, "materials").a {
      try visitMatTextures(m) { t in try shift(t, "index", offset["textures"]!) }
    }
    for mAny in list(r, "meshes").a {
      for pAny in arr(obj(mAny)?["primitives"])?.a ?? [] {
        guard let p = obj(pAny) else { continue }
        if !isNull(p["extensions"]) {
          throw err("Replacement primitive extensions require an explicit adapter")
        }
        for attrs in [p["attributes"] as Any] + (arr(p["targets"])?.a ?? []) {
          guard let am = obj(attrs) else { continue }
          for k in am.d.keys.sorted() { try shift(am, k, offset["accessors"]!) }
        }
        try shift(p, "indices", offset["accessors"]!)
        try shift(p, "material", offset["materials"]!)
      }
    }
    for nAny in list(r, "nodes").a {
      guard let n = obj(nAny) else { continue }
      try shift(n, "mesh", offset["meshes"]!)
      if n.has("children") {
        n["children"] = ints(
          try children(n).map { c -> Int in
            guard let v = int(c) else { throw err("Invalid node reference") }
            return v + offset["nodes"]!
          })
      }
    }
    for f in mergeFields { list(g, f).a.append(contentsOf: list(r, f).a) }
    for key in ["extensionsUsed", "extensionsRequired"] {
      guard let add = arr(r[key]), add.count > 0 else { continue }
      var merged = arr(g[key])?.a ?? []
      for e in add.a where !merged.contains(where: { ($0 as? String) == (e as? String) }) {
        merged.append(e)
      }
      g[key] = SEArr(merged)
    }
    var bytes = base.bin
    while bytes.count < byteOffset { bytes.append(0) }
    bytes.append(candidate.bin)
    base.bin = bytes
    g["buffers"] = SEArr([SEObj(["byteLength": Double(bytes.count)])])
    return offset
  }

  // MARK: - Transforms

  private static func finite(_ v: [Double]?, _ n: Int) -> Bool {
    guard let v = v else { return false }
    return v.count == n && v.allSatisfy { $0.isFinite }
  }

  static func isDecomposable(_ m: [Double]) -> Bool {
    if abs(m[3]) > 1e-6 || abs(m[7]) > 1e-6 || abs(m[11]) > 1e-6 || abs(m[15] - 1) > 1e-6 {
      return false
    }
    func dot(_ a: Int, _ b: Int) -> Double {
      var v: Double = 0
      for k in 0..<3 { v += m[a * 4 + k] * m[b * 4 + k] }
      return v
    }
    for a in 0..<3 {
      for b in (a + 1)..<3 {
        let la: Double = dot(a, a).squareRoot()
        let lb: Double = dot(b, b).squareRoot()
        if abs(dot(a, b)) > 1e-5 * Swift.max(la * lb, 1e-12) { return false }
      }
    }
    return true
  }

  static func validateTransform(_ t: SceneEditTransform?) throws -> SceneEditTransform? {
    guard let t = t else { return nil }
    switch t {
    case .matrix(let m):
      if !finite(m, 16) { throw err("transform.matrix must be 16 finite numbers") }
      if !isDecomposable(m) {
        throw err("transform.matrix must be an affine TRS matrix (no shear or projection)")
      }
      return t
    case .trs(let tr, let rot, let sc):
      if let tr = tr, !finite(tr, 3) { throw err("transform.translation must be 3 finite numbers") }
      var nrot: [Double]? = nil
      if let rot = rot {
        if !finite(rot, 4) { throw err("transform.rotation must be 4 finite numbers") }
        let len = (rot[0] * rot[0] + rot[1] * rot[1] + rot[2] * rot[2] + rot[3] * rot[3]).squareRoot()
        if abs(len - 1) > 1e-3 { throw err("transform.rotation must be a unit quaternion") }
        nrot = rot.map { $0 / len }
      }
      if let sc = sc, !finite(sc, 3) { throw err("transform.scale must be 3 finite numbers") }
      if tr == nil && nrot == nil && sc == nil { return nil }
      return .trs(translation: tr, rotation: nrot, scale: sc)
    }
  }

  private static func json(_ v: [Double]) -> SEArr { SEArr(v.map { $0 as Any }) }

  static func applyAppendTransform(_ node: SEObj, _ t: SceneEditTransform) throws {
    let hasOwn = ["matrix", "translation", "rotation", "scale"].contains { node.has($0) }
    if !hasOwn {
      switch t {
      case .matrix(let m): node["matrix"] = json(m)
      case .trs(let tr, let rot, let sc):
        if let tr = tr { node["translation"] = json(tr) }
        if let rot = rot { node["rotation"] = json(rot) }
        if let sc = sc { node["scale"] = json(sc) }
      }
      return
    }
    if case .trs(let tr?, nil, nil) = t, !node.has("matrix") {
      let own = vec(node, "translation", 3) ?? [0, 0, 0]
      let sum = (0..<3).map { tr[$0] + own[$0] }
      if !sum.allSatisfy({ $0.isFinite }) { throw err("Appended transform is not representable") }
      node["translation"] = json(sum)
      return
    }
    let tm: [Double]
    switch t {
    case .matrix(let m): tm = m
    case .trs(let tr, let rot, let sc): tm = trsMatrix(tr, rot, sc)
    }
    let m = mulMat4(tm, localMatrix(node))
    if !m.allSatisfy({ $0.isFinite }) { throw err("Appended transform is not representable") }
    if !isDecomposable(m) {
      throw err("Appended transform would shear the appended root (non-uniform scale on a rotated root)")
    }
    node["matrix"] = json(m)
    node.remove("translation")
    node.remove("rotation")
    node.remove("scale")
  }
}
