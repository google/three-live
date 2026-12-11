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

/** Summary of a discovered scene layer (mirrors `LayerInfo` in `three-live/src/plugins/layers.ts`). */
data class LayerInfo(
  val name: String,
  val visible: Boolean,
  val meshCount: Int,
)

/**
 * Domain-agnostic named layer visibility controller for [XRLiveRuntimeSession] (cross-platform
 * parity with `three-live/layers`).
 *
 * Discovers layers from:
 * 1. Explicit `extras.layer` / `extras.xr.layer` on a mesh node or its ancestor glTF nodes.
 * 2. Top-level named ancestor node (skipping `__`-prefixed internal nodes).
 * 3. The mesh node's own name.
 */
class LayersController(private val session: XRLiveRuntimeSession) {
  private val layerOrder = ArrayList<String>()
  private val layerNodes = HashMap<String, MutableList<Int>>()
  private val layerVisible = HashMap<String, Boolean>()
  private val initialNodeVisibility = HashMap<Int, Boolean>()
  private var soloed: String? = null

  /** Optional callback invoked whenever layer visibility changes. */
  var onChange: ((List<LayerInfo>) -> Unit)? = null

  init {
    refresh()
  }

  /** Re-indexes layers from the attached [XRLiveRuntimeSession]. */
  fun refresh() {
    layerOrder.clear()
    layerNodes.clear()

    for (i in 0 until session.nodeCount) {
      val name = resolveLayerName(session, i) ?: continue
      if (!initialNodeVisibility.containsKey(i)) {
        initialNodeVisibility[i] = session.isNodeVisible(i)
      }
      var list = layerNodes[name]
      if (list == null) {
        list = ArrayList()
        layerNodes[name] = list
        layerOrder.add(name)
        if (!layerVisible.containsKey(name)) {
          layerVisible[name] = true
        }
      }
      list.add(i)
    }

    val stale = layerVisible.keys.filter { !layerNodes.containsKey(it) }
    for (k in stale) layerVisible.remove(k)
    if (soloed != null && !layerNodes.containsKey(soloed)) {
      soloed = null
    }
    applyVisibility()
  }

  /** Returns all discovered layers in stable scene order. */
  fun getLayers(): List<LayerInfo> =
    layerOrder.map { name ->
      val vis = if (soloed != null) soloed == name else (layerVisible[name] != false)
      LayerInfo(name = name, visible = vis, meshCount = layerNodes[name]?.size ?: 0)
    }

  /** Shows or hides a named layer, clearing any active solo state. Returns `false` if unknown. */
  fun setLayerVisible(name: String, visible: Boolean): Boolean {
    if (!layerNodes.containsKey(name)) return false
    soloed = null
    layerVisible[name] = visible
    applyVisibility()
    onChange?.invoke(getLayers())
    return true
  }

  /** Solos a single layer (hiding all others), or clears solo and restores all layers when `null`/empty. */
  fun soloLayer(name: String?) {
    if (name.isNullOrEmpty()) {
      soloed = null
      for (l in layerOrder) layerVisible[l] = true
    } else if (layerNodes.containsKey(name)) {
      soloed = name
    } else {
      return
    }
    applyVisibility()
    onChange?.invoke(getLayers())
  }

  /** Applies declarative `hidden-layers` (comma-separated) and `solo-layer` attribute values. */
  @JvmOverloads
  fun applyAttributes(hiddenLayers: String? = null, soloLayer: String? = null) {
    if (hiddenLayers != null) {
      val hiddenSet =
        hiddenLayers.split(",").map { it.trim() }.filter { it.isNotEmpty() }.toSet()
      for (name in layerOrder) {
        layerVisible[name] = !hiddenSet.contains(name)
      }
      soloed = null
    }
    if (soloLayer != null) {
      val trimmed = soloLayer.trim()
      if (trimmed.isEmpty()) {
        soloed = null
      } else if (layerNodes.containsKey(trimmed)) {
        soloed = trimmed
      }
    }
    applyVisibility()
    onChange?.invoke(getLayers())
  }

  /** Restores initial mesh visibilities and clears internal state. */
  fun dispose() {
    for (nodes in layerNodes.values) {
      for (idx in nodes) {
        session.setNodeVisible(idx, initialNodeVisibility[idx] ?: true)
      }
    }
    layerOrder.clear()
    layerNodes.clear()
    layerVisible.clear()
    soloed = null
  }

  private fun applyVisibility() {
    for ((name, nodes) in layerNodes) {
      val show = if (soloed != null) soloed == name else (layerVisible[name] != false)
      for (idx in nodes) {
        val baseVis = initialNodeVisibility[idx] ?: true
        session.setNodeVisible(idx, show && baseVis)
      }
    }
  }

  companion object {
    /** Resolves the canonical layer name for [nodeIndex] using the exact web precedence order. */
    @JvmStatic
    fun resolveLayerName(session: XRLiveRuntimeSession, nodeIndex: Int): String? {
      if (nodeIndex !in 0 until session.nodeCount || !session.nodeHasMesh(nodeIndex)) return null
      val rawName = session.nodeName(nodeIndex)?.trim() ?: ""
      if (rawName.startsWith("__")) return null

      var cur = nodeIndex
      var topNamed: String? = null
      var guard = 0
      while (cur in 0 until session.nodeCount && guard++ < 64) {
        val explicit = session.nodeExplicitLayer(cur)
        if (!explicit.isNullOrEmpty()) return explicit
        val n = session.nodeName(cur)?.trim()
        if (!n.isNullOrEmpty() && !n.startsWith("__")) {
          topNamed = n
        }
        cur = session.nodeParentIndex(cur)
      }
      if (topNamed != null) return topNamed
      return rawName.ifEmpty { null }
    }
  }
}
