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
import simd

/// `section-cap` rendering mode (mirrors `resolveSectionCapMode` in `three-live/src/section-plane.ts`).
public enum SectionCapMode: String, Sendable, Equatable, CaseIterable {
  case none
  case solid

  public static func parse(_ raw: String?) -> SectionCapMode {
    let norm = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return norm == "solid" ? .solid : .none
  }
}

/// World-space clipping plane: points with `dot(p, normal) > constant` are cut away.
public struct SectionCapPlane: Sendable, Equatable {
  public var normal: SIMD3<Double>
  public var constant: Double

  public init(normal: SIMD3<Double>, constant: Double) {
    self.normal = normal
    self.constant = constant
  }
}

/// One mesh (or instanced mesh) to slice into poché caps.
public struct SectionCapSource: Sendable {
  public var positions: [Float]
  public var indices: [UInt32]?
  /// Column-major 4x4 world matrix (`nil` = identity).
  public var matrix: [Double]?
  /// Optional per-instance local column-major 4x4 matrices.
  public var instanceMatrices: [[Double]]?

  public init(
    positions: [Float],
    indices: [UInt32]? = nil,
    matrix: [Double]? = nil,
    instanceMatrices: [[Double]]? = nil
  ) {
    self.positions = positions
    self.indices = indices
    self.matrix = matrix
    self.instanceMatrices = instanceMatrices
  }
}

/// Flat cap triangles in world space (normals all equal the unit plane normal).
public struct SectionCapGeometry: Sendable, Equatable {
  public var positions: [Float]
  public var normals: [Float]
  public var indices: [UInt32]
  public var cappedMeshes: Int
  public var skippedMeshes: Int
}

/// Solid poché section-cap builder (cross-platform parity with `three-live/src/section-cap.ts`,
/// `compiler/src/section_cap.rs`, and `SectionCap.kt`).
public enum SectionCapBuilder {
  public static let maxSourceTriangles = 300_000
  public static let maxLoopVertices = 20_000
  public static let maxWork = 50_000_000
  public static let defaultCapColor = SIMD3<Float>(0x6b / 255.0, 0x72 / 255.0, 0x80 / 255.0)

  /// Parses `#rgb` or `#rrggbb` into normalized sRGB `[r, g, b]` in `[0..1]`, or `nil`.
  public static func parseSectionCapColor(_ raw: String?) -> SIMD3<Float>? {
    guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
      trimmed.hasPrefix("#")
    else { return nil }
    let hex = String(trimmed.dropFirst())
    guard hex.count == 3 || hex.count == 6 else { return nil }
    let expanded: String
    if hex.count == 3 {
      expanded = hex.map { "\($0)\($0)" }.joined()
    } else {
      expanded = hex
    }
    guard let n = UInt32(expanded, radix: 16) else { return nil }
    return SIMD3<Float>(
      Float((n >> 16) & 255) / 255.0,
      Float((n >> 8) & 255) / 255.0,
      Float(n & 255) / 255.0
    )
  }

  /// Twice the signed area of a 2D loop (positive = CCW).
  public static func loopArea2(_ loop: [SIMD2<Double>]) -> Double {
    var a = 0.0
    let n = loop.count
    for i in 0..<n {
      let p = loop[i]
      let q = loop[(i + 1) % n]
      a += p.x * q.y - q.x * p.y
    }
    return a
  }

  private static func pointInLoop(_ p: SIMD2<Double>, _ loop: [SIMD2<Double>]) -> Bool {
    var inside = false
    var j = loop.count - 1
    for i in 0..<loop.count {
      let a = loop[i]
      let b = loop[j]
      if (a.y > p.y) != (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x {
        inside.toggle()
      }
      j = i
    }
    return inside
  }

  private static func cross2(_ a: SIMD2<Double>, _ b: SIMD2<Double>, _ c: SIMD2<Double>) -> Double {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  }

  private static func segmentsCross(
    _ a: SIMD2<Double>, _ b: SIMD2<Double>, _ c: SIMD2<Double>, _ d: SIMD2<Double>
  ) -> Bool {
    cross2(c, d, a) * cross2(c, d, b) < 0 && cross2(a, b, c) * cross2(a, b, d) < 0
  }

  private static func bridgeHoles(
    _ outer: [SIMD2<Double>], _ holes: [[SIMD2<Double>]]
  ) -> [SIMD2<Double>] {
    var poly = outer
    let sorted: [(Int, Int)] = holes.enumerated()
      .filter { $0.element.count >= 3 }
      .map { (hi, h) in
        var best = 0
        for i in 1..<h.count where h[i].x > h[best].x { best = i }
        return (hi, best)
      }
      .sorted { holes[$0.0][$0.1].x > holes[$1.0][$1.1].x }
    for (hi, best) in sorted {
      let h = holes[hi]
      let m = h[best]
      let order = poly.indices
        .map { i -> (Int, Double) in
          let d = poly[i] - m
          return (i, d.x * d.x + d.y * d.y)
        }
        .sorted { $0.1 < $1.1 }
      var pick = -1
      for (i, _) in order {
        let p = poly[i]
        var blocked = false
        for k in 0..<poly.count where !blocked {
          let kn = (k + 1) % poly.count
          if k == i || kn == i { continue }
          if segmentsCross(m, p, poly[k], poly[kn]) { blocked = true }
        }
        for (ohi, ob) in sorted where !blocked {
          let other = holes[ohi]
          for k in 0..<other.count where !blocked {
            let kn = (k + 1) % other.count
            if ohi == hi && (k == ob || kn == ob) { continue }
            if segmentsCross(m, p, other[k], other[kn]) { blocked = true }
          }
        }
        if !blocked {
          pick = i
          break
        }
      }
      if pick < 0 { pick = order.first?.0 ?? 0 }
      var nextPoly: [SIMD2<Double>] = []
      nextPoly.reserveCapacity(poly.count + h.count + 2)
      nextPoly.append(contentsOf: poly[0...pick])
      for k in 0...h.count { nextPoly.append(h[(best + k) % h.count]) }
      nextPoly.append(poly[pick])
      if pick + 1 < poly.count { nextPoly.append(contentsOf: poly[(pick + 1)...]) }
      poly = nextPoly
    }
    return poly
  }

  private static func triangulateWithHoles(
    _ outer: [SIMD2<Double>], _ holes: [[SIMD2<Double>]], workLeft: inout Int
  ) -> ([SIMD2<Double>], [Int]) {
    let n0 = outer.count + holes.reduce(0) { $0 + $1.count + 2 }
    workLeft -= n0 * n0 * (holes.count + 1)
    if workLeft < 0 { return ([], []) }
    let verts = bridgeHoles(outer, holes)
    let n = verts.count
    var tris: [Int] = []
    if n < 3 { return (verts, tris) }
    var next = (0..<n).map { ($0 + 1) % n }
    var prev = (0..<n).map { ($0 + n - 1) % n }
    var remaining = n
    var cur = 0
    var fails = 0
    var guardCount = 0
    let maxGuard = n * n + 16
    while remaining > 3 && guardCount < maxGuard {
      guardCount += 1
      let a = prev[cur]
      let b = cur
      let c = next[cur]
      let (pa, pb, pc) = (verts[a], verts[b], verts[c])
      var ear = cross2(pa, pb, pc) > 0
      if ear {
        workLeft -= remaining
        if workLeft < 0 { return ([], []) }
        var k = next[c]
        while k != a {
          let p = verts[k]
          if p != pa && p != pb && p != pc && cross2(pa, pb, p) >= 0 && cross2(pb, pc, p) >= 0
            && cross2(pc, pa, p) >= 0
          {
            ear = false
            break
          }
          k = next[k]
        }
      }
      if ear {
        tris.append(contentsOf: [a, b, c])
        next[a] = c
        prev[c] = a
        remaining -= 1
        cur = c
        fails = 0
      } else {
        cur = next[cur]
        fails += 1
        if fails > remaining {
          let pcIdx = prev[cur]
          let ncIdx = next[cur]
          next[pcIdx] = ncIdx
          prev[ncIdx] = pcIdx
          remaining -= 1
          cur = ncIdx
          fails = 0
        }
      }
    }
    if remaining == 3 {
      let a = prev[cur]
      let c = next[cur]
      if cross2(verts[a], verts[cur], verts[c]) > 0 {
        tris.append(contentsOf: [a, cur, c])
      }
    }
    return (verts, tris)
  }

  /// Chains directed segments into closed simple loops (cancelling opposing shared-seam segments,
  /// peeling dangling open-sheet hairs, isolating connected components, and splitting pinched
  /// multi-branch corners).
  public static func chainSegments(
    _ segs: [(String, String)],
    pts2: [String: SIMD2<Double>]? = nil
  ) -> [[String]]? {
    var out: [String: [String: Int]] = [:]
    var inc: [String: [String: Int]] = [:]
    var indeg: [String: Int] = [:]
    var outdeg: [String: Int] = [:]

    func bump(_ map: inout [String: [String: Int]], _ a: String, _ b: String, _ d: Int) {
      var row = map[a] ?? [:]
      let next = (row[b] ?? 0) + d
      if next <= 0 {
        row.removeValue(forKey: b)
        if row.isEmpty { map.removeValue(forKey: a) } else { map[a] = row }
      } else {
        row[b] = next
        map[a] = row
      }
    }

    func stepEdge(_ a: String, _ b: String, _ d: Int) {
      bump(&out, a, b, d)
      bump(&inc, b, a, d)
      outdeg[a] = (outdeg[a] ?? 0) + d
      indeg[b] = (indeg[b] ?? 0) + d
    }

    for (a, b) in segs {
      if a == b { continue }
      if (out[b]?[a] ?? 0) > 0 {
        stepEdge(b, a, -1)
      } else {
        stepEdge(a, b, 1)
      }
    }
    if out.isEmpty { return nil }

    // Peel dangling open-sheet hairs (inDeg == 0 || outDeg == 0).
    var queue: [String] = []
    var inQ: Set<String> = []
    func enqueue(_ v: String) {
      if !inQ.contains(v) && ((indeg[v] ?? 0) == 0 || (outdeg[v] ?? 0) == 0) {
        inQ.insert(v)
        queue.append(v)
      }
    }
    for v in outdeg.keys { enqueue(v) }
    for v in indeg.keys { enqueue(v) }
    while let v = queue.popLast() {
      inQ.remove(v)
      if let om = out[v] {
        for (u, c) in om {
          stepEdge(v, u, -c)
          enqueue(u)
        }
      }
      if let im = inc[v] {
        for (u, c) in im {
          stepEdge(u, v, -c)
          enqueue(u)
        }
      }
    }
    if out.isEmpty { return nil }

    func pickNext(_ prev: String?, _ cur: String, _ tg: [String: Int]) -> String {
      let keys = tg.keys.sorted()
      let first = keys[0]
      guard keys.count > 1, let pKey = prev, let map2 = pts2,
        let pP = map2[pKey], let pC = map2[cur]
      else { return first }
      let bx = pP.x - pC.x
      let by = pP.y - pC.y
      if bx * bx + by * by < 1e-24 { return first }
      var best = first
      var bestAng = -1.0
      for k in keys {
        guard let pN = map2[k] else { continue }
        let dx = pN.x - pC.x
        let dy = pN.y - pC.y
        if dx * dx + dy * dy < 1e-24 { continue }
        var ang = atan2(bx * dy - by * dx, bx * dx + by * dy)
        if ang <= 0 { ang += 2.0 * Double.pi }
        if ang > bestAng {
          bestAng = ang
          best = k
        }
      }
      return best
    }

    var seen: Set<String> = []
    var loops: [[String]] = []
    for seed in out.keys.sorted() {
      if seen.contains(seed) { continue }
      var comp: [String] = []
      var stk: [String] = [seed]
      seen.insert(seed)
      var ok = true
      while let u = stk.popLast() {
        comp.append(u)
        if (outdeg[u] ?? 0) != (indeg[u] ?? 0) { ok = false }
        if let m = out[u] {
          for v in m.keys where seen.insert(v).inserted { stk.append(v) }
        }
        if let m = inc[u] {
          for v in m.keys where seen.insert(v).inserted { stk.append(v) }
        }
      }
      if !ok { continue }
      for start in comp {
        while out[start] != nil {
          var walk: [String] = [start]
          var pos: [String: Int] = [start: 0]
          var prev: String? = nil
          var cur = start
          var guardCount = comp.count * 8 + 16
          while guardCount > 0 {
            guardCount -= 1
            guard let tg = out[cur], !tg.isEmpty else { break }
            let nxt = pickNext(prev, cur, tg)
            stepEdge(cur, nxt, -1)
            if let hit = pos[nxt] {
              if walk.count - hit >= 3 { loops.append(Array(walk[hit...])) }
              for i in (hit + 1)..<walk.count { pos.removeValue(forKey: walk[i]) }
              walk.removeSubrange((hit + 1)...)
              prev = hit > 0 ? walk[hit - 1] : nil
              cur = nxt
              if hit == 0 && out[cur] == nil { break }
            } else {
              pos[nxt] = walk.count
              walk.append(nxt)
              prev = cur
              cur = nxt
            }
          }
        }
      }
    }
    return loops.isEmpty ? nil : loops
  }

  private static func planeBasis(_ n: SIMD3<Double>) -> (SIMD3<Double>, SIMD3<Double>) {
    let a = abs(n.x) < 0.9 ? SIMD3<Double>(1, 0, 0) : SIMD3<Double>(0, 1, 0)
    let rawU = simd_cross(a, n)
    let ul = max(1e-12, simd_length(rawU))
    let u = rawU / ul
    let v = simd_cross(n, u)
    return (u, v)
  }

  private static func mulMat4(_ a: [Double], _ b: [Double]) -> [Double] {
    var out = [Double](repeating: 0, count: 16)
    for c in 0..<4 {
      let k = c * 4
      for r in 0..<4 {
        out[k + r] = a[r] * b[k] + a[4 + r] * b[k + 1] + a[8 + r] * b[k + 2] + a[12 + r] * b[k + 3]
      }
    }
    return out
  }

  /// Builds flat poché section caps for `sources` cut by `plane`.
  public static func buildSectionCaps(
    sources: [SectionCapSource],
    plane: SectionCapPlane,
    maxSourceTriangles: Int = maxSourceTriangles
  ) -> SectionCapGeometry {
    let nl = simd_length(plane.normal)
    let n = nl > 1e-12 ? plane.normal / nl : SIMD3<Double>(0, 1, 0)
    let c = nl > 1e-12 ? plane.constant / nl : 0.0
    let (bu, bv) = planeBasis(n)

    var outPos: [Float] = []
    var outIdx: [UInt32] = []
    var capped = 0
    var skipped = 0
    var maxSpan = 0.0
    var budget = max(0, maxSourceTriangles)
    var workLeft = maxWork
    let identity: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

    for src in sources {
      let vCount = src.positions.count / 3
      let triCount = (src.indices?.count ?? vCount) / 3
      if vCount == 0 || triCount == 0 { continue }
      let baseMat = (src.matrix != nil && src.matrix!.count >= 16) ? src.matrix! : identity
      let matrices: [[Double]] =
        (src.instanceMatrices != nil && !src.instanceMatrices!.isEmpty)
        ? src.instanceMatrices!.map { mulMat4(baseMat, $0) }
        : [baseMat]

      for m in matrices {
        if triCount > budget {
          skipped += 1
          continue
        }
        var w = [Double](repeating: 0, count: vCount * 3)
        var d = [Double](repeating: 0, count: vCount)
        var lo = SIMD3<Double>(.infinity, .infinity, .infinity)
        var hi = SIMD3<Double>(-.infinity, -.infinity, -.infinity)
        var hasNeg = false
        var hasPos = false
        for i in 0..<vCount {
          let x = Double(src.positions[i * 3])
          let y = Double(src.positions[i * 3 + 1])
          let z = Double(src.positions[i * 3 + 2])
          let wx = m[0] * x + m[4] * y + m[8] * z + m[12]
          let wy = m[1] * x + m[5] * y + m[9] * z + m[13]
          let wz = m[2] * x + m[6] * y + m[10] * z + m[14]
          w[i * 3] = wx
          w[i * 3 + 1] = wy
          w[i * 3 + 2] = wz
          let dist = n.x * wx + n.y * wy + n.z * wz - c
          d[i] = dist
          if dist < 0 { hasNeg = true } else { hasPos = true }
          lo.x = min(lo.x, wx); hi.x = max(hi.x, wx)
          lo.y = min(lo.y, wy); hi.y = max(hi.y, wy)
          lo.z = min(lo.z, wz); hi.z = max(hi.z, wz)
        }
        if !hasNeg || !hasPos { continue }
        budget -= triCount
        let span = max(1e-9, max(hi.x - lo.x, max(hi.y - lo.y, hi.z - lo.z)))
        let q = 1e6 / span
        let q2 = 2e5 / span
        let uRef = simd_dot(lo, bu)
        let vRef = simd_dot(lo, bv)
        let keys: [String] = (0..<vCount).map { i in
          "\(Int64(((w[i * 3] - lo.x) * q).rounded())),\(Int64(((w[i * 3 + 1] - lo.y) * q).rounded())),\(Int64(((w[i * 3 + 2] - lo.z) * q).rounded()))"
        }
        var pts2: [String: SIMD2<Double>] = [:]
        var segs: [(String, String)] = []
        let idx = src.indices
        for t in 0..<triCount {
          let t0 = Int(idx?[t * 3] ?? UInt32(t * 3))
          let t1 = Int(idx?[t * 3 + 1] ?? UInt32(t * 3 + 1))
          let t2 = Int(idx?[t * 3 + 2] ?? UInt32(t * 3 + 2))
          if t0 >= vCount || t1 >= vCount || t2 >= vCount { continue }
          let s0 = d[t0] >= 0
          let s1 = d[t1] >= 0
          let s2 = d[t2] >= 0
          if s0 == s1 && s1 == s2 { continue }
          if keys[t0] == keys[t1] || keys[t1] == keys[t2] || keys[t2] == keys[t0] { continue }
          let tri = [t0, t1, t2]
          var enter = ""
          var exit = ""
          for e in 0..<3 {
            let i = tri[e]
            let j = tri[(e + 1) % 3]
            if (d[i] >= 0) == (d[j] >= 0) { continue }
            let (a, b) = keys[i] < keys[j] ? (i, j) : (j, i)
            let frac = d[a] / (d[a] - d[b])
            let px = w[a * 3] + (w[b * 3] - w[a * 3]) * frac
            let py = w[a * 3 + 1] + (w[b * 3 + 1] - w[a * 3 + 1]) * frac
            let pz = w[a * 3 + 2] + (w[b * 3 + 2] - w[a * 3 + 2]) * frac
            let pu = px * bu.x + py * bu.y + pz * bu.z
            let pv = px * bv.x + py * bv.y + pz * bv.z
            let key = "\(Int64(((pu - uRef) * q2).rounded())),\(Int64(((pv - vRef) * q2).rounded()))"
            if pts2[key] == nil { pts2[key] = SIMD2<Double>(pu, pv) }
            if d[i] < 0 { exit = key } else { enter = key }
          }
          if !enter.isEmpty && !exit.isEmpty && enter != exit { segs.append((enter, exit)) }
        }
        if segs.isEmpty { continue }
        guard let loops = chainSegments(segs, pts2: pts2) else {
          skipped += 1
          continue
        }
        let tol = span * 1e-9
        var loops2: [[SIMD2<Double>]] = []
        var total = 0
        for lk in loops {
          var l2: [SIMD2<Double>] = []
          for k in lk {
            let q2p = pts2[k]!
            if let last = l2.last, abs(last.x - q2p.x) + abs(last.y - q2p.y) <= tol { continue }
            l2.append(q2p)
          }
          while l2.count > 1 && abs(l2[0].x - l2.last!.x) + abs(l2[0].y - l2.last!.y) <= tol {
            l2.removeLast()
          }
          if l2.count >= 3 {
            total += l2.count
            loops2.append(l2)
          }
        }
        if total > maxLoopVertices {
          skipped += 1
          continue
        }
        var areas = loops2.map { loopArea2($0) }
        if areas.reduce(0, +) < 0 {
          loops2 = loops2.map { Array($0.reversed()) }
          areas = areas.map { -$0 }
        }
        let outers = loops2.indices.filter { areas[$0] > 0 }.sorted { areas[$0] < areas[$1] }
        var holesOf: [Int: [Int]] = [:]
        for i in 0..<loops2.count where areas[i] < 0 {
          if let host = outers.first(where: { pointInLoop(loops2[i][0], loops2[$0]) }) {
            holesOf[host, default: []].append(i)
          }
        }
        var any = false
        for o in outers {
          let holeLoops = (holesOf[o] ?? []).map { loops2[$0] }
          let (verts, tris) = triangulateWithHoles(loops2[o], holeLoops, workLeft: &workLeft)
          if tris.isEmpty { continue }
          any = true
          let base = UInt32(outPos.count / 3)
          for pt in verts {
            outPos.append(Float(pt.x * bu.x + pt.y * bv.x + c * n.x))
            outPos.append(Float(pt.x * bu.y + pt.y * bv.y + c * n.y))
            outPos.append(Float(pt.x * bu.z + pt.y * bv.z + c * n.z))
          }
          for t in tris { outIdx.append(base + UInt32(t)) }
        }
        if any {
          capped += 1
          if span > maxSpan { maxSpan = span }
        }
      }
    }

    if !outPos.isEmpty {
      let nudge = max(1e-4, min(2e-3, maxSpan * 1e-5))
      let dx = Float(nudge * n.x)
      let dy = Float(nudge * n.y)
      let dz = Float(nudge * n.z)
      var i = 0
      while i + 2 < outPos.count {
        outPos[i] += dx
        outPos[i + 1] += dy
        outPos[i + 2] += dz
        i += 3
      }
    }
    var normals: [Float] = []
    normals.reserveCapacity(outPos.count)
    for _ in 0..<(outPos.count / 3) {
      normals.append(contentsOf: [Float(n.x), Float(n.y), Float(n.z)])
    }
    return SectionCapGeometry(
      positions: outPos,
      normals: normals,
      indices: outIdx,
      cappedMeshes: capped,
      skippedMeshes: skipped
    )
  }
}
