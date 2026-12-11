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

import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

/**
 * Phase N4 Semantic Scene Document on Android.
 *
 * Implements the shared JSON host API (`get`, `find`, `describeType`, `listTypes`,
 * `apply`, `undo`, `redo`, `serialize`, `load`, `toScript`) with atomic transactions,
 * stale-revision conflict rejection, acyclic relationship validation, bounded undo/redo,
 * per-document isolation, and full-rebuild script generation.
 */
class SemanticSceneDocument(private var documentId: String = "doc_default") {

  companion object {
    const val MAX_UNDO_DEPTH = 32
    const val MAX_NODES = 1024
  }

  data class FieldSchema(
    val name: String,
    val kind: String,
    val defaultValue: Any,
    val min: Double? = null,
    val max: Double? = null,
    val unit: String? = null,
  )

  data class TypeDefinition(
    val type: String,
    val typeVersion: Int,
    val description: String,
    val fields: List<FieldSchema>,
  )

  private var revision: Int = 0
  private var lightingStale: Boolean = false
  private var nodes: MutableMap<String, JSONObject> = linkedMapOf()
  private val registry: MutableMap<String, TypeDefinition> = linkedMapOf()
  private val undoStack: ArrayDeque<String> = ArrayDeque()
  private val redoStack: ArrayDeque<String> = ArrayDeque()

  init {
    registerType(
      TypeDefinition(
        type = "core.box",
        typeVersion = 1,
        description = "Axis-aligned parametric box primitive",
        fields = listOf(
          FieldSchema("width", "number", 1.0, 0.001, 100.0, "m"),
          FieldSchema("height", "number", 1.0, 0.001, 100.0, "m"),
          FieldSchema("depth", "number", 1.0, 0.001, 100.0, "m"),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "core.cylinder",
        typeVersion = 1,
        description = "Parametric cylinder primitive",
        fields = listOf(
          FieldSchema("radiusTop", "number", 0.5, 0.0, 100.0, "m"),
          FieldSchema("radiusBottom", "number", 0.5, 0.0, 100.0, "m"),
          FieldSchema("height", "number", 1.0, 0.001, 100.0, "m"),
          FieldSchema("radialSegments", "integer", 24, 3.0, 128.0, null),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "core.group",
        typeVersion = 1,
        description = "Semantic grouping node",
        fields = emptyList(),
      )
    )
  }

  fun registerType(def: TypeDefinition) {
    registry[def.type] = def
  }

  fun ownsNode(id: String): Boolean = nodes.containsKey(id)

  val currentRevision: Int
    get() = revision

  /** Executes one JSON host call and returns the JSON response string. */
  fun call(requestJson: String): String {
    val req = try {
      JSONObject(requestJson)
    } catch (e: Exception) {
      return JSONObject().put("ok", false).put("error", "Invalid JSON: ${e.message}").toString()
    }
    return when (val op = req.optString("op", "")) {
      "get" -> {
        val id = if (req.has("id") && !req.isNull("id")) req.getString("id") else null
        val res: Any = if (id != null) nodes[id]?.let { JSONObject(it.toString()) } ?: JSONObject.NULL else currentDocumentJson()
        JSONObject().put("ok", true).put("result", res).toString()
      }
      "find" -> {
        val ty = if (req.has("type") && !req.isNull("type")) req.getString("type") else null
        val layer = if (req.has("layer") && !req.isNull("layer")) req.getString("layer") else null
        val arr = JSONArray()
        for (id in nodes.keys.sorted()) {
          val n = nodes[id]!!
          if (ty != null && n.optString("type") != ty) continue
          if (layer != null && n.optString("layer") != layer) continue
          arr.put(JSONObject(n.toString()))
        }
        JSONObject().put("ok", true).put("result", arr).toString()
      }
      "listTypes" -> {
        val arr = JSONArray()
        for (k in registry.keys.sorted()) arr.put(k)
        JSONObject().put("ok", true).put("result", arr).toString()
      }
      "describeType" -> {
        val def = registry[req.optString("type", "")]
        if (def == null) {
          JSONObject().put("ok", true).put("result", JSONObject.NULL).toString()
        } else {
          val fieldsArr = JSONArray()
          for (f in def.fields) {
            val fo = JSONObject().put("name", f.name).put("kind", f.kind).put("default", f.defaultValue)
            f.min?.let { fo.put("min", it) }
            f.max?.let { fo.put("max", it) }
            f.unit?.let { fo.put("unit", it) }
            fieldsArr.put(fo)
          }
          val out = JSONObject()
            .put("type", def.type)
            .put("typeVersion", def.typeVersion)
            .put("description", def.description)
            .put("fields", fieldsArr)
          JSONObject().put("ok", true).put("result", out).toString()
        }
      }
      "apply" -> applyJson(req).toString()
      "undo" -> {
        if (undoStack.isEmpty()) {
          JSONObject().put("ok", false).put("code", "NOT_FOUND").put("error", "Nothing to undo").toString()
        } else {
          redoStack.addLast(currentDocumentJson().toString())
          restoreFrom(JSONObject(undoStack.removeLast()))
          JSONObject()
            .put("ok", true)
            .put("revision", revision)
            .put("lightingStale", lightingStale)
            .put("changedIds", JSONArray(nodes.keys.sorted()))
            .toString()
        }
      }
      "redo" -> {
        if (redoStack.isEmpty()) {
          JSONObject().put("ok", false).put("code", "NOT_FOUND").put("error", "Nothing to redo").toString()
        } else {
          undoStack.addLast(currentDocumentJson().toString())
          restoreFrom(JSONObject(redoStack.removeLast()))
          JSONObject()
            .put("ok", true)
            .put("revision", revision)
            .put("lightingStale", lightingStale)
            .put("changedIds", JSONArray(nodes.keys.sorted()))
            .toString()
        }
      }
      "serialize" -> JSONObject().put("ok", true).put("json", currentDocumentJson().toString()).toString()
      "load" -> {
        val parsed = try {
          JSONObject(req.optString("json", ""))
        } catch (e: Exception) {
          return JSONObject().put("ok", false).put("code", "VALIDATION_ERROR").put("error", "Invalid JSON").toString()
        }
        if (parsed.optInt("schemaVersion", -1) != 1 || !parsed.has("nodes")) {
          return JSONObject().put("ok", false).put("code", "VALIDATION_ERROR").put("error", "Unsupported schemaVersion").toString()
        }
        val loadedNodes = linkedMapOf<String, JSONObject>()
        val nObj = parsed.getJSONObject("nodes")
        val keys = nObj.keys()
        while (keys.hasNext()) {
          val k = keys.next()
          loadedNodes[k] = JSONObject(nObj.getJSONObject(k).toString())
        }
        val err = checkAcyclic(loadedNodes)
        if (err != null) {
          return JSONObject().put("ok", false).put("code", err.first).put("error", err.second).toString()
        }
        undoStack.clear()
        redoStack.clear()
        restoreFrom(parsed)
        JSONObject()
          .put("ok", true)
          .put("revision", revision)
          .put("lightingStale", lightingStale)
          .put("changedIds", JSONArray(nodes.keys.sorted()))
          .toString()
      }
      "toScript" -> JSONObject().put("ok", true).put("script", toScript()).toString()
      else -> JSONObject().put("ok", false).put("error", "Unknown semantic document op \"$op\"").toString()
    }
  }

  /** Emits a deterministic Three.js script for full-rebuild compilation. */
  fun toScript(): String {
    val lines = mutableListOf("// SemanticDocument \"$documentId\" rev=$revision")
    val ordered = topologicalOrder(nodes)
    val vars = ordered.withIndex().associate { (i, id) -> id to "n_$i" }

    for (id in ordered) {
      val n = nodes[id] ?: continue
      val v = vars[id] ?: continue
      val ty = n.optString("type", "")
      val props = n.optJSONObject("props") ?: JSONObject()
      val mat = n.optJSONObject("material") ?: JSONObject()
      val color = mat.optInt("color", 0x94a3b8)
      val rough = mat.optDouble("roughness", 0.5)
      val metal = mat.optDouble("metalness", 0.1)

      when (ty) {
        "core.box" -> {
          val w = props.optDouble("width", 1.0)
          val h = props.optDouble("height", 1.0)
          val d = props.optDouble("depth", 1.0)
          lines.add("const $v = new THREE.Mesh(new THREE.BoxGeometry($w, $h, $d), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        "core.cylinder" -> {
          val rt = props.optDouble("radiusTop", 0.5)
          val rb = props.optDouble("radiusBottom", 0.5)
          val h = props.optDouble("height", 1.0)
          val segs = props.optInt("radialSegments", 24)
          lines.add("const $v = new THREE.Mesh(new THREE.CylinderGeometry($rt, $rb, $h, $segs), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        else -> lines.add("const $v = new THREE.Group();")
      }
      lines.add("$v.name = ${JSONObject.quote(id)};")
      lines.add("$v.userData = Object.assign($v.userData || {}, {\"semanticId\": ${JSONObject.quote(id)}, \"semanticType\": ${JSONObject.quote(ty)}});")
      val tr = n.optJSONObject("transform")
      if (tr != null) {
        tr.optJSONArray("position")?.takeIf { it.length() == 3 }?.let {
          lines.add("$v.position.set(${it.getDouble(0)}, ${it.getDouble(1)}, ${it.getDouble(2)});")
        }
        tr.optJSONArray("rotation")?.takeIf { it.length() == 3 }?.let {
          lines.add("$v.rotation.set(${it.getDouble(0)}, ${it.getDouble(1)}, ${it.getDouble(2)});")
        }
        tr.optJSONArray("scale")?.takeIf { it.length() == 3 }?.let {
          lines.add("$v.scale.set(${it.getDouble(0)}, ${it.getDouble(1)}, ${it.getDouble(2)});")
        }
      }
      var parentVar: String? = null
      val rels = n.optJSONArray("relationships")
      if (rels != null) {
        for (i in 0 until rels.length()) {
          val r = rels.getJSONObject(i)
          if (r.optString("kind") == "containedBy") {
            parentVar = vars[r.optString("targetId")]
            break
          }
        }
      }
      if (parentVar != null) lines.add("$parentVar.add($v);") else lines.add("scene.add($v);")
    }
    return lines.joinToString("\n")
  }

  private fun applyJson(req: JSONObject): JSONObject {
    if (req.has("baseRevision") && !req.isNull("baseRevision")) {
      val base = req.getInt("baseRevision")
      if (base != revision) {
        return JSONObject()
          .put("ok", false)
          .put("revision", revision)
          .put("code", "CONFLICT")
          .put("error", "Stale baseRevision $base (current revision is $revision)")
      }
    }
    val ops = req.optJSONArray("ops")
    if (ops == null || ops.length() == 0) {
      return JSONObject().put("ok", false).put("revision", revision).put("code", "VALIDATION_ERROR").put("error", "apply requires non-empty ops array")
    }

    val candidate = linkedMapOf<String, JSONObject>()
    for ((k, v) in nodes) candidate[k] = JSONObject(v.toString())
    val changed = sortedSetOf<String>()

    for (i in 0 until ops.length()) {
      val op = ops.getJSONObject(i)
      when (val kind = op.optString("op", "")) {
        "addNode" -> {
          val n = op.optJSONObject("node")
            ?: return JSONObject().put("ok", false).put("code", "VALIDATION_ERROR").put("error", "addNode missing node")
          val id = n.optString("id", "")
          if (id.isEmpty()) return JSONObject().put("ok", false).put("code", "VALIDATION_ERROR").put("error", "addNode requires non-empty id")
          if (candidate.containsKey(id)) return JSONObject().put("ok", false).put("code", "VALIDATION_ERROR").put("error", "Duplicate node id \"$id\"")
          if (candidate.size >= MAX_NODES) return JSONObject().put("ok", false).put("code", "VALIDATION_ERROR").put("error", "Exceeded MAX_NODES")
          val ty = n.optString("type", "")
          val def = registry[ty] ?: return JSONObject().put("ok", false).put("code", "UNKNOWN_TYPE").put("error", "Unknown node type \"$ty\"")
          val rawProps = n.optJSONObject("props") ?: JSONObject()
          val (props, err) = validateProps(def, rawProps)
          if (err != null || props == null) {
            return JSONObject().put("ok", false).put("code", "VALIDATION_ERROR").put("error", err ?: "Invalid props")
          }
          val stored = JSONObject()
            .put("id", id)
            .put("type", def.type)
            .put("typeVersion", def.typeVersion)
            .put("props", props)
          if (n.has("transform")) stored.put("transform", n.get("transform"))
          if (n.has("relationships")) stored.put("relationships", n.get("relationships"))
          if (n.has("material")) stored.put("material", n.get("material"))
          if (n.has("layer")) stored.put("layer", n.get("layer"))
          candidate[id] = stored
          changed.add(id)
        }
        "updateProps" -> {
          val id = op.optString("id", "")
          val existing = candidate[id] ?: return JSONObject().put("ok", false).put("code", "NOT_FOUND").put("error", "Unknown node id \"$id\"")
          val def = registry[existing.optString("type", "")] ?: return JSONObject().put("ok", false).put("code", "UNKNOWN_TYPE").put("error", "Unknown type")
          val merged = JSONObject(existing.getJSONObject("props").toString())
          val patch = op.optJSONObject("props")
          if (patch != null) {
            val pk = patch.keys()
            while (pk.hasNext()) {
              val k = pk.next()
              merged.put(k, patch.get(k))
            }
          }
          val (props, err) = validateProps(def, merged)
          if (err != null || props == null) {
            return JSONObject().put("ok", false).put("code", "VALIDATION_ERROR").put("error", err ?: "Invalid props")
          }
          existing.put("props", props)
          changed.add(id)
        }
        "setTransform" -> {
          val id = op.optString("id", "")
          val existing = candidate[id] ?: return JSONObject().put("ok", false).put("code", "NOT_FOUND").put("error", "Unknown node id \"$id\"")
          existing.put("transform", op.get("transform"))
          changed.add(id)
        }
        "setRelationships" -> {
          val id = op.optString("id", "")
          val existing = candidate[id] ?: return JSONObject().put("ok", false).put("code", "NOT_FOUND").put("error", "Unknown node id \"$id\"")
          existing.put("relationships", op.get("relationships"))
          changed.add(id)
        }
        "removeNode" -> {
          val id = op.optString("id", "")
          if (candidate.remove(id) == null) {
            return JSONObject().put("ok", false).put("code", "NOT_FOUND").put("error", "Unknown node id \"$id\"")
          }
          changed.add(id)
        }
        else -> return JSONObject().put("ok", false).put("code", "VALIDATION_ERROR").put("error", "Unsupported op \"$kind\"")
      }
    }

    val graphErr = checkAcyclic(candidate)
    if (graphErr != null) {
      return JSONObject().put("ok", false).put("revision", revision).put("code", graphErr.first).put("error", graphErr.second)
    }

    undoStack.addLast(currentDocumentJson().toString())
    if (undoStack.size > MAX_UNDO_DEPTH) undoStack.removeFirst()
    redoStack.clear()
    nodes = candidate
    revision += 1
    lightingStale = true
    return JSONObject()
      .put("ok", true)
      .put("revision", revision)
      .put("lightingStale", true)
      .put("changedIds", JSONArray(changed.toList()))
  }

  private fun validateProps(def: TypeDefinition, raw: JSONObject): Pair<JSONObject?, String?> {
    val allowed = def.fields.map { it.name }.toSet()
    val rk = raw.keys()
    while (rk.hasNext()) {
      val k = rk.next()
      if (!allowed.contains(k)) return null to "Unknown property \"$k\" for type \"${def.type}\""
    }
    val out = JSONObject()
    for (f in def.fields) {
      if (!raw.has(f.name) || raw.isNull(f.name)) {
        out.put(f.name, f.defaultValue)
        continue
      }
      if (f.kind == "number" || f.kind == "integer") {
        val rawVal = raw.get(f.name)
        if (rawVal !is Number) return null to "Property \"${f.name}\" must be ${f.kind}"
        val num = rawVal.toDouble()
        if (!num.isFinite()) return null to "Property \"${f.name}\" must be finite"
        val v = if (f.kind == "integer") num.roundToInt().toDouble() else num
        if (f.min != null && v < f.min) return null to "Property \"${f.name}\" ($v) below min ${f.min}"
        if (f.max != null && v > f.max) return null to "Property \"${f.name}\" ($v) above max ${f.max}"
        out.put(f.name, if (f.kind == "integer") v.toInt() else v)
      } else {
        out.put(f.name, raw.get(f.name))
      }
    }
    return out to null
  }

  private fun checkAcyclic(candidate: Map<String, JSONObject>): Pair<String, String>? {
    val state = mutableMapOf<String, Int>()
    fun dfs(id: String): Pair<String, String>? {
      state[id] = 1
      val rels = candidate[id]?.optJSONArray("relationships")
      if (rels != null) {
        for (i in 0 until rels.length()) {
          val r = rels.getJSONObject(i)
          val kind = r.optString("kind", "")
          if (kind == "associatedWith") continue
          val target = r.optString("targetId", "")
          if (!candidate.containsKey(target)) {
            return "VALIDATION_ERROR" to "Node \"$id\" references missing target \"$target\""
          }
          val s = state[target] ?: 0
          if (s == 1) return "CYCLE_ERROR" to "Acyclic relationship cycle detected: \"$id\" -> \"$target\""
          if (s == 0) {
            val err = dfs(target)
            if (err != null) return err
          }
        }
      }
      state[id] = 2
      return null
    }
    for (id in candidate.keys.sorted()) {
      if ((state[id] ?: 0) == 0) {
        val err = dfs(id)
        if (err != null) return err
      }
    }
    return null
  }

  private fun topologicalOrder(map: Map<String, JSONObject>): List<String> {
    val visited = mutableSetOf<String>()
    val out = mutableListOf<String>()
    fun visit(id: String) {
      if (!visited.add(id)) return
      val rels = map[id]?.optJSONArray("relationships")
      if (rels != null) {
        for (i in 0 until rels.length()) {
          val r = rels.getJSONObject(i)
          if (r.optString("kind") != "associatedWith") {
            val t = r.optString("targetId", "")
            if (map.containsKey(t)) visit(t)
          }
        }
      }
      out.add(id)
    }
    for (id in map.keys.sorted()) visit(id)
    return out
  }

  private fun currentDocumentJson(): JSONObject {
    val nObj = JSONObject()
    for (k in nodes.keys.sorted()) nObj.put(k, JSONObject(nodes[k]!!.toString()))
    return JSONObject()
      .put("schemaVersion", 1)
      .put("documentId", documentId)
      .put("revision", revision)
      .put("nodes", nObj)
      .put("lightingStale", lightingStale)
  }

  private fun restoreFrom(obj: JSONObject) {
    if (obj.has("documentId")) documentId = obj.getString("documentId")
    revision = obj.optInt("revision", 0)
    lightingStale = obj.optBoolean("lightingStale", false)
    val next = linkedMapOf<String, JSONObject>()
    val nObj = obj.optJSONObject("nodes")
    if (nObj != null) {
      val keys = nObj.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        next[k] = JSONObject(nObj.getJSONObject(k).toString())
      }
    }
    nodes = next
  }
}
