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

package com.google.threelive

import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong
import kotlin.math.sqrt

/** `section-cap` rendering mode (mirrors `resolveSectionCapMode` in `three-live/src/section-plane.ts`). */
enum class SectionCapMode(val wireName: String) {
  NONE("none"),
  SOLID("solid");

  companion object {
    @JvmStatic
    fun parse(raw: String?): SectionCapMode =
      if (raw?.trim()?.lowercase(Locale.US) == "solid") SOLID else NONE
  }
}

/** World-space clipping plane: points with `dot(p, normal) > constant` are cut away. */
data class SectionCapPlane(val normal: DoubleArray, val constant: Double)

/** One mesh (or instanced mesh) to slice into poché caps. */
class SectionCapSource(
  val positions: FloatArray,
  val indices: IntArray? = null,
  val matrix: DoubleArray? = null,
  val instanceMatrices: List<DoubleArray>? = null,
)

/** Flat cap triangles in world space (normals all equal the unit plane normal). */
class SectionCapGeometry(
  val positions: FloatArray,
  val normals: FloatArray,
  val indices: IntArray,
  val cappedMeshes: Int,
  val skippedMeshes: Int,
)

/**
 * Solid poché section-cap builder (cross-platform parity with `three-live/src/section-cap.ts`,
 * `compiler/src/section_cap.rs`, and `SectionCap.swift`).
 */
object SectionCapBuilder {
  const val MAX_SOURCE_TRIANGLES: Int = 300_000
  const val MAX_LOOP_VERTICES: Int = 20_000
  const val MAX_WORK: Long = 50_000_000L
  @JvmField val DEFAULT_CAP_COLOR: FloatArray = floatArrayOf(0x6b / 255f, 0x72 / 255f, 0x80 / 255f)

  private val HEX_COLOR_RE = Regex("^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")

  /** Parses `#rgb` or `#rrggbb` into normalized sRGB `[r, g, b]` in `[0..1]`, or `null`. */
  @JvmStatic
  fun parseSectionCapColor(raw: String?): FloatArray? {
    val m = raw?.trim()?.let { HEX_COLOR_RE.matchEntire(it) } ?: return null
    val h = m.groupValues[1]
    val hex = if (h.length == 3) "${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}" else h
    val n = hex.toInt(16)
    return floatArrayOf(((n shr 16) and 255) / 255f, ((n shr 8) and 255) / 255f, (n and 255) / 255f)
  }

  /** Twice the signed area of a 2D loop (positive = CCW). */
  @JvmStatic
  fun loopArea2(loop: List<DoubleArray>): Double {
    var a = 0.0
    val n = loop.size
    for (i in 0 until n) {
      val p = loop[i]
      val q = loop[(i + 1) % n]
      a += p[0] * q[1] - q[0] * p[1]
    }
    return a
  }

  private fun pointInLoop(p: DoubleArray, loop: List<DoubleArray>): Boolean {
    var inside = false
    var j = loop.size - 1
    for (i in loop.indices) {
      val a = loop[i]
      val b = loop[j]
      if ((a[1] > p[1]) != (b[1] > p[1]) &&
        p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
      ) {
        inside = !inside
      }
      j = i
    }
    return inside
  }

  private fun cross2(a: DoubleArray, b: DoubleArray, c: DoubleArray): Double =
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

  private fun segmentsCross(a: DoubleArray, b: DoubleArray, c: DoubleArray, d: DoubleArray): Boolean =
    cross2(c, d, a) * cross2(c, d, b) < 0.0 && cross2(a, b, c) * cross2(a, b, d) < 0.0

  private fun bridgeHoles(outer: List<DoubleArray>, holes: List<List<DoubleArray>>): List<DoubleArray> {
    var poly = outer.toMutableList()
    val sorted =
      holes
        .filter { it.size >= 3 }
        .map { h ->
          var best = 0
          for (i in 1 until h.size) if (h[i][0] > h[best][0]) best = i
          h to best
        }
        .sortedByDescending { (h, best) -> h[best][0] }
    for ((h, best) in sorted) {
      val m = h[best]
      val order =
        poly.indices
          .map { i ->
            val dx = poly[i][0] - m[0]
            val dy = poly[i][1] - m[1]
            i to (dx * dx + dy * dy)
          }
          .sortedBy { it.second }
      var pick = -1
      for ((i, _) in order) {
        val p = poly[i]
        var blocked = false
        for (k in poly.indices) {
          if (blocked) break
          val kn = (k + 1) % poly.size
          if (k == i || kn == i) continue
          if (segmentsCross(m, p, poly[k], poly[kn])) blocked = true
        }
        for ((other, ob) in sorted) {
          if (blocked) break
          for (k in other.indices) {
            val kn = (k + 1) % other.size
            if (other === h && (k == ob || kn == ob)) continue
            if (segmentsCross(m, p, other[k], other[kn])) {
              blocked = true
              break
            }
          }
        }
        if (!blocked) {
          pick = i
          break
        }
      }
      if (pick < 0) pick = order.firstOrNull()?.first ?: 0
      val nextPoly = ArrayList<DoubleArray>(poly.size + h.size + 2)
      for (i in 0..pick) nextPoly.add(poly[i])
      for (k in 0..h.size) nextPoly.add(h[(best + k) % h.size])
      nextPoly.add(poly[pick])
      for (i in pick + 1 until poly.size) nextPoly.add(poly[i])
      poly = nextPoly
    }
    return poly
  }

  private class WorkBudget(var left: Long)

  private fun triangulateWithHoles(
    outer: List<DoubleArray>,
    holes: List<List<DoubleArray>>,
    work: WorkBudget,
  ): Pair<List<DoubleArray>, List<Int>> {
    val n0 = outer.size + holes.sumOf { it.size + 2 }
    work.left -= n0.toLong() * n0.toLong() * (holes.size + 1L)
    if (work.left < 0L) return emptyList<DoubleArray>() to emptyList()
    val verts = bridgeHoles(outer, holes)
    val n = verts.size
    val tris = ArrayList<Int>()
    if (n < 3) return verts to tris
    val next = IntArray(n) { (it + 1) % n }
    val prev = IntArray(n) { (it + n - 1) % n }
    var remaining = n
    var cur = 0
    var fails = 0
    var guard = 0
    val maxGuard = n * n + 16
    while (remaining > 3 && guard++ < maxGuard) {
      val a = prev[cur]
      val b = cur
      val c = next[cur]
      val pa = verts[a]
      val pb = verts[b]
      val pc = verts[c]
      var ear = cross2(pa, pb, pc) > 0.0
      if (ear) {
        work.left -= remaining
        if (work.left < 0L) return emptyList<DoubleArray>() to emptyList()
        var k = next[c]
        while (k != a) {
          val p = verts[k]
          val dup =
            (p[0] == pa[0] && p[1] == pa[1]) ||
              (p[0] == pb[0] && p[1] == pb[1]) ||
              (p[0] == pc[0] && p[1] == pc[1])
          if (!dup && cross2(pa, pb, p) >= 0.0 && cross2(pb, pc, p) >= 0.0 && cross2(pc, pa, p) >= 0.0) {
            ear = false
            break
          }
          k = next[k]
        }
      }
      if (ear) {
        tris.add(a)
        tris.add(b)
        tris.add(c)
        next[a] = c
        prev[c] = a
        remaining--
        cur = c
        fails = 0
      } else {
        cur = next[cur]
        if (++fails > remaining) {
          next[prev[cur]] = next[cur]
          prev[next[cur]] = prev[cur]
          remaining--
          cur = next[cur]
          fails = 0
        }
      }
    }
    if (remaining == 3) {
      val a = prev[cur]
      val c = next[cur]
      if (cross2(verts[a], verts[cur], verts[c]) > 0.0) {
        tris.add(a)
        tris.add(cur)
        tris.add(c)
      }
    }
    return verts to tris
  }

  /**
   * Chains directed segments into closed simple loops (cancelling opposing shared-seam segments,
   * peeling dangling open-sheet hairs, isolating connected components, and splitting pinched
   * multi-branch corners).
   */
  @JvmStatic
  @JvmOverloads
  fun chainSegments(
    segs: List<Pair<String, String>>,
    pts2: Map<String, DoubleArray>? = null,
  ): List<List<String>>? {
    val out = LinkedHashMap<String, LinkedHashMap<String, Int>>()
    val inc = LinkedHashMap<String, LinkedHashMap<String, Int>>()
    val indeg = HashMap<String, Int>()
    val outdeg = HashMap<String, Int>()

    fun bump(m: LinkedHashMap<String, LinkedHashMap<String, Int>>, a: String, b: String, d: Int) {
      val row = m[a]
      val next = (row?.get(b) ?: 0) + d
      if (next <= 0) {
        row?.remove(b)
        if (row != null && row.isEmpty()) m.remove(a)
      } else {
        val target = row ?: LinkedHashMap<String, Int>().also { m[a] = it }
        target[b] = next
      }
    }

    fun stepEdge(a: String, b: String, d: Int) {
      bump(out, a, b, d)
      bump(inc, b, a, d)
      outdeg[a] = (outdeg[a] ?: 0) + d
      indeg[b] = (indeg[b] ?: 0) + d
    }

    for ((a, b) in segs) {
      if (a == b) continue
      if ((out[b]?.get(a) ?: 0) > 0) stepEdge(b, a, -1) else stepEdge(a, b, 1)
    }
    if (out.isEmpty()) return null

    // Peel dangling open-sheet hairs (inDeg == 0 || outDeg == 0).
    val queue = ArrayDeque<String>()
    val inQ = HashSet<String>()
    fun enqueue(v: String) {
      if (v !in inQ && ((indeg[v] ?: 0) == 0 || (outdeg[v] ?: 0) == 0)) {
        inQ.add(v)
        queue.addLast(v)
      }
    }
    for (v in outdeg.keys) enqueue(v)
    for (v in indeg.keys) enqueue(v)
    while (queue.isNotEmpty()) {
      val v = queue.removeLast()
      inQ.remove(v)
      out[v]?.entries?.toList()?.forEach { (u, c) ->
        stepEdge(v, u, -c)
        enqueue(u)
      }
      inc[v]?.entries?.toList()?.forEach { (u, c) ->
        stepEdge(u, v, -c)
        enqueue(u)
      }
    }
    if (out.isEmpty()) return null

    fun pickNext(prev: String?, cur: String, tg: LinkedHashMap<String, Int>): String {
      val first = tg.keys.first()
      if (tg.size == 1 || prev == null || pts2 == null) return first
      val pP = pts2[prev] ?: return first
      val pC = pts2[cur] ?: return first
      val bx = pP[0] - pC[0]
      val by = pP[1] - pC[1]
      if (bx * bx + by * by < 1e-24) return first
      var best = first
      var bestAng = -1.0
      for (k in tg.keys) {
        val pN = pts2[k] ?: continue
        val dx = pN[0] - pC[0]
        val dy = pN[1] - pC[1]
        if (dx * dx + dy * dy < 1e-24) continue
        var ang = atan2(bx * dy - by * dx, bx * dx + by * dy)
        if (ang <= 0.0) ang += 2.0 * PI
        if (ang > bestAng) {
          bestAng = ang
          best = k
        }
      }
      return best
    }

    val seen = HashSet<String>()
    val loops = ArrayList<List<String>>()
    for (seed in out.keys.toList()) {
      if (seed in seen) continue
      val comp = ArrayList<String>()
      val stk = ArrayDeque<String>()
      stk.addLast(seed)
      seen.add(seed)
      var ok = true
      while (stk.isNotEmpty()) {
        val u = stk.removeLast()
        comp.add(u)
        if ((outdeg[u] ?: 0) != (indeg[u] ?: 0)) ok = false
        out[u]?.keys?.forEach { v -> if (seen.add(v)) stk.addLast(v) }
        inc[u]?.keys?.forEach { v -> if (seen.add(v)) stk.addLast(v) }
      }
      if (!ok) continue
      for (start in comp) {
        while (out.containsKey(start)) {
          val walk = ArrayList<String>()
          walk.add(start)
          val pos = HashMap<String, Int>()
          pos[start] = 0
          var prev: String? = null
          var cur = start
          var guard = comp.size * 8 + 16
          while (guard-- > 0) {
            val tg = out[cur] ?: break
            if (tg.isEmpty()) break
            val nxt = pickNext(prev, cur, tg)
            stepEdge(cur, nxt, -1)
            val hit = pos[nxt]
            if (hit != null) {
              if (walk.size - hit >= 3) loops.add(walk.subList(hit, walk.size).toList())
              for (i in hit + 1 until walk.size) pos.remove(walk[i])
              while (walk.size > hit + 1) walk.removeAt(walk.size - 1)
              prev = if (hit > 0) walk[hit - 1] else null
              cur = nxt
              if (hit == 0 && !out.containsKey(cur)) break
            } else {
              pos[nxt] = walk.size
              walk.add(nxt)
              prev = cur
              cur = nxt
            }
          }
        }
      }
    }
    return if (loops.isEmpty()) null else loops
  }

  private fun planeBasis(n: DoubleArray): Pair<DoubleArray, DoubleArray> {
    val a = if (abs(n[0]) < 0.9) doubleArrayOf(1.0, 0.0, 0.0) else doubleArrayOf(0.0, 1.0, 0.0)
    val ux = a[1] * n[2] - a[2] * n[1]
    val uy = a[2] * n[0] - a[0] * n[2]
    val uz = a[0] * n[1] - a[1] * n[0]
    val ul = max(1e-12, sqrt(ux * ux + uy * uy + uz * uz))
    val u = doubleArrayOf(ux / ul, uy / ul, uz / ul)
    val v =
      doubleArrayOf(
        n[1] * u[2] - n[2] * u[1],
        n[2] * u[0] - n[0] * u[2],
        n[0] * u[1] - n[1] * u[0],
      )
    return u to v
  }

  private fun mulMat4(a: DoubleArray, b: DoubleArray): DoubleArray {
    val out = DoubleArray(16)
    for (c in 0 until 4) {
      val k = c * 4
      for (r in 0 until 4) {
        out[k + r] = a[r] * b[k] + a[4 + r] * b[k + 1] + a[8 + r] * b[k + 2] + a[12 + r] * b[k + 3]
      }
    }
    return out
  }

  /** Builds flat poché section caps for [sources] cut by [plane]. */
  @JvmStatic
  @JvmOverloads
  fun buildSectionCaps(
    sources: List<SectionCapSource>,
    plane: SectionCapPlane,
    maxSourceTriangles: Int = MAX_SOURCE_TRIANGLES,
  ): SectionCapGeometry {
    val nl = sqrt(plane.normal[0] * plane.normal[0] + plane.normal[1] * plane.normal[1] + plane.normal[2] * plane.normal[2])
    val n =
      if (nl > 1e-12) doubleArrayOf(plane.normal[0] / nl, plane.normal[1] / nl, plane.normal[2] / nl)
      else doubleArrayOf(0.0, 1.0, 0.0)
    val c = if (nl > 1e-12) plane.constant / nl else 0.0
    val (bu, bv) = planeBasis(n)

    val outPos = ArrayList<Float>()
    val outIdx = ArrayList<Int>()
    var capped = 0
    var skipped = 0
    var maxSpan = 0.0
    var budget = max(0, maxSourceTriangles)
    val work = WorkBudget(MAX_WORK)
    val identity =
      doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0)

    for (src in sources) {
      val vCount = src.positions.size / 3
      val triCount = (src.indices?.size ?: vCount) / 3
      if (vCount == 0 || triCount == 0) continue
      val baseMat = if (src.matrix != null && src.matrix.size >= 16) src.matrix else identity
      val matrices =
        if (!src.instanceMatrices.isNullOrEmpty()) src.instanceMatrices.map { mulMat4(baseMat, it) }
        else listOf(baseMat)

      for (m in matrices) {
        if (triCount > budget) {
          skipped++
          continue
        }
        val w = DoubleArray(vCount * 3)
        val d = DoubleArray(vCount)
        val lo = doubleArrayOf(Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY)
        val hi = doubleArrayOf(Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY)
        var hasNeg = false
        var hasPos = false
        for (i in 0 until vCount) {
          val x = src.positions[i * 3].toDouble()
          val y = src.positions[i * 3 + 1].toDouble()
          val z = src.positions[i * 3 + 2].toDouble()
          val wx = m[0] * x + m[4] * y + m[8] * z + m[12]
          val wy = m[1] * x + m[5] * y + m[9] * z + m[13]
          val wz = m[2] * x + m[6] * y + m[10] * z + m[14]
          w[i * 3] = wx
          w[i * 3 + 1] = wy
          w[i * 3 + 2] = wz
          val dist = n[0] * wx + n[1] * wy + n[2] * wz - c
          d[i] = dist
          if (dist < 0.0) hasNeg = true else hasPos = true
          if (wx < lo[0]) lo[0] = wx
          if (wx > hi[0]) hi[0] = wx
          if (wy < lo[1]) lo[1] = wy
          if (wy > hi[1]) hi[1] = wy
          if (wz < lo[2]) lo[2] = wz
          if (wz > hi[2]) hi[2] = wz
        }
        if (!hasNeg || !hasPos) continue
        budget -= triCount
        val span = max(1e-9, max(hi[0] - lo[0], max(hi[1] - lo[1], hi[2] - lo[2])))
        val q = 1e6 / span
        val q2 = 2e5 / span
        val uRef = lo[0] * bu[0] + lo[1] * bu[1] + lo[2] * bu[2]
        val vRef = lo[0] * bv[0] + lo[1] * bv[1] + lo[2] * bv[2]
        val keys =
          Array(vCount) { i ->
            "${((w[i * 3] - lo[0]) * q).roundToLong()},${((w[i * 3 + 1] - lo[1]) * q).roundToLong()},${((w[i * 3 + 2] - lo[2]) * q).roundToLong()}"
          }
        val pts2 = HashMap<String, DoubleArray>()
        val segs = ArrayList<Pair<String, String>>()
        val idx = src.indices
        for (t in 0 until triCount) {
          val t0 = idx?.get(t * 3) ?: (t * 3)
          val t1 = idx?.get(t * 3 + 1) ?: (t * 3 + 1)
          val t2 = idx?.get(t * 3 + 2) ?: (t * 3 + 2)
          if (t0 < 0 || t0 >= vCount || t1 < 0 || t1 >= vCount || t2 < 0 || t2 >= vCount) continue
          val s0 = d[t0] >= 0.0
          val s1 = d[t1] >= 0.0
          val s2 = d[t2] >= 0.0
          if (s0 == s1 && s1 == s2) continue
          if (keys[t0] == keys[t1] || keys[t1] == keys[t2] || keys[t2] == keys[t0]) continue
          val tri = intArrayOf(t0, t1, t2)
          var enter = ""
          var exit = ""
          for (e in 0 until 3) {
            val i = tri[e]
            val j = tri[(e + 1) % 3]
            if ((d[i] >= 0.0) == (d[j] >= 0.0)) continue
            val (a, b) = if (keys[i] < keys[j]) i to j else j to i
            val frac = d[a] / (d[a] - d[b])
            val px = w[a * 3] + (w[b * 3] - w[a * 3]) * frac
            val py = w[a * 3 + 1] + (w[b * 3 + 1] - w[a * 3 + 1]) * frac
            val pz = w[a * 3 + 2] + (w[b * 3 + 2] - w[a * 3 + 2]) * frac
            val pu = px * bu[0] + py * bu[1] + pz * bu[2]
            val pv = px * bv[0] + py * bv[1] + pz * bv[2]
            val key = "${((pu - uRef) * q2).roundToLong()},${((pv - vRef) * q2).roundToLong()}"
            pts2.putIfAbsent(key, doubleArrayOf(pu, pv))
            if (d[i] < 0.0) exit = key else enter = key
          }
          if (enter.isNotEmpty() && exit.isNotEmpty() && enter != exit) segs.add(enter to exit)
        }
        if (segs.isEmpty()) continue
        val loops = chainSegments(segs, pts2)
        if (loops == null) {
          skipped++
          continue
        }
        val tol = span * 1e-9
        val loops2 = ArrayList<List<DoubleArray>>()
        var total = 0
        for (lk in loops) {
          val l2 = ArrayList<DoubleArray>(lk.size)
          for (k in lk) {
            val q2p = pts2[k]!!
            val last = l2.lastOrNull()
            if (last == null || abs(last[0] - q2p[0]) + abs(last[1] - q2p[1]) > tol) l2.add(q2p)
          }
          while (l2.size > 1 && abs(l2[0][0] - l2.last()[0]) + abs(l2[0][1] - l2.last()[1]) <= tol) {
            l2.removeAt(l2.size - 1)
          }
          if (l2.size >= 3) {
            total += l2.size
            loops2.add(l2)
          }
        }
        if (total > MAX_LOOP_VERTICES) {
          skipped++
          continue
        }
        var areas = DoubleArray(loops2.size) { loopArea2(loops2[it]) }
        var normLoops: List<List<DoubleArray>> = loops2
        if (areas.sum() < 0.0) {
          normLoops = loops2.map { it.reversed() }
          areas = DoubleArray(areas.size) { -areas[it] }
        }
        val outers = normLoops.indices.filter { areas[it] > 0.0 }.sortedBy { areas[it] }
        val holesOf = HashMap<Int, MutableList<Int>>()
        for (i in normLoops.indices) {
          if (areas[i] >= 0.0) continue
          val host = outers.firstOrNull { o -> pointInLoop(normLoops[i][0], normLoops[o]) } ?: continue
          holesOf.getOrPut(host) { ArrayList() }.add(i)
        }
        var any = false
        for (o in outers) {
          val holeIds = holesOf[o].orEmpty()
          val (verts, tris) = triangulateWithHoles(normLoops[o], holeIds.map { normLoops[it] }, work)
          if (tris.isEmpty()) continue
          any = true
          val base = outPos.size / 3
          for (pt in verts) {
            outPos.add((pt[0] * bu[0] + pt[1] * bv[0] + c * n[0]).toFloat())
            outPos.add((pt[0] * bu[1] + pt[1] * bv[1] + c * n[1]).toFloat())
            outPos.add((pt[0] * bu[2] + pt[1] * bv[2] + c * n[2]).toFloat())
          }
          for (t in tris) outIdx.add(base + t)
        }
        if (any) {
          capped++
          if (span > maxSpan) maxSpan = span
        }
      }
    }

    val posArr = FloatArray(outPos.size) { outPos[it] }
    if (posArr.isNotEmpty()) {
      val nudge = max(1e-4, min(2e-3, maxSpan * 1e-5))
      val dx = (nudge * n[0]).toFloat()
      val dy = (nudge * n[1]).toFloat()
      val dz = (nudge * n[2]).toFloat()
      var i = 0
      while (i + 2 < posArr.size) {
        posArr[i] += dx
        posArr[i + 1] += dy
        posArr[i + 2] += dz
        i += 3
      }
    }
    val normArr = FloatArray(posArr.size)
    var i = 0
    while (i + 2 < normArr.size) {
      normArr[i] = n[0].toFloat()
      normArr[i + 1] = n[1].toFloat()
      normArr[i + 2] = n[2].toFloat()
      i += 3
    }
    return SectionCapGeometry(posArr, normArr, IntArray(outIdx.size) { outIdx[it] }, capped, skipped)
  }
}
