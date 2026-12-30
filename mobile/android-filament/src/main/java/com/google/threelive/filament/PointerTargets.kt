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
package com.google.threelive.filament

import com.google.threelive.XRLiveNodeTraits

/** Which nodes taps and pointer rays can hit: `userData.xr.pointerEvents: 'none'` lets them through. */
internal class PointerTargets(traits: List<XRLiveNodeTraits>) {
  private val passThrough =
    traits.filter { it.pointerEvents == "none" }.mapTo(HashSet()) { it.nodeIndex }

  fun accepts(node: Int): Boolean = node !in passThrough

  /**
   * Nearest hit as (node, distance), or `null`. [distance] returns how far along the ray an entity
   * is hit, given the closest hit so far, or `null` for a miss.
   */
  fun nearest(
    entityToNode: Map<Int, Int>,
    distance: (entity: Int, node: Int, maxDist: Double) -> Double?,
  ): Pair<Int, Double>? {
    var best = Double.POSITIVE_INFINITY
    var bestNode = -1
    for ((entity, node) in entityToNode) {
      if (!accepts(node)) continue
      val t = distance(entity, node, best) ?: continue
      if (t < best) {
        best = t
        bestNode = node
      }
    }
    return if (bestNode < 0) null else bestNode to best
  }
}
