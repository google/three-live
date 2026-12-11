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

/**
 * Phase N4 Semantic Scene Document on Android (pure Kotlin using [MiniJson], zero `org.json`).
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
  private var nodes: MutableMap<String, MutableMap<String, Any?>> = linkedMapOf()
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
    registerType(
      TypeDefinition(
        type = "mechanical.spurGear",
        typeVersion = 1,
        description = "Parametric involute spur gear",
        fields = listOf(
          FieldSchema("teeth", "integer", 20, 6.0, 120.0, null),
          FieldSchema("module", "number", 0.006, 0.001, 0.1, "m"),
          FieldSchema("faceWidth", "number", 0.02, 0.002, 0.5, "m"),
          FieldSchema("boreRadius", "number", 0.01, 0.0, 0.5, "m"),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "architecture.wall",
        typeVersion = 1,
        description = "Parametric wall hosting openings via hostedBy",
        fields = listOf(
          FieldSchema("length", "number", 4.0, 0.3, 50.0, "m"),
          FieldSchema("height", "number", 2.8, 0.5, 15.0, "m"),
          FieldSchema("thickness", "number", 0.2, 0.05, 1.5, "m"),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "architecture.window",
        typeVersion = 1,
        description = "Parametric window hosted by architecture.wall",
        fields = listOf(
          FieldSchema("width", "number", 1.2192, 0.3, 6.0, "m"),
          FieldSchema("height", "number", 1.2192, 0.3, 4.0, "m"),
          FieldSchema("sillHeight", "number", 0.9, 0.0, 4.0, "m"),
          FieldSchema("offsetX", "number", 0.0, -25.0, 25.0, "m"),
          FieldSchema("style", "string", "arched", null, null, null),
          FieldSchema("arch", "string", "semicircular", null, null, null),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "interior.cabinet",
        typeVersion = 1,
        description = "Parametric kitchen/millwork cabinet",
        fields = listOf(
          FieldSchema("width", "number", 0.8, 0.2, 2.4, "m"),
          FieldSchema("height", "number", 0.9, 0.3, 2.6, "m"),
          FieldSchema("depth", "number", 0.6, 0.2, 1.2, "m"),
          FieldSchema("doors", "integer", 2, 0.0, 4.0, null),
          FieldSchema("drawers", "integer", 1, 0.0, 6.0, null),
        ),
      )
    )
  }

  fun registerType(def: TypeDefinition) {
    registry[def.type] = def
  }

  fun ownsNode(id: String): Boolean = nodes.containsKey(id)

  val currentRevision: Int
    get() = revision

  private fun deepCopyMap(m: Map<String, Any?>): MutableMap<String, Any?> {
    val parsed = MiniJson.parseObjectOrNull(MiniJson.stringify(m)) ?: emptyMap()
    return linkedMapOf<String, Any?>().apply { putAll(parsed) }
  }

  /** Executes one JSON host call and returns the JSON response string. */
  fun call(requestJson: String): String {
    val req = MiniJson.parseObjectOrNull(requestJson)
      ?: return MiniJson.stringify(mapOf("ok" to false, "error" to "Invalid JSON"))
    return when (val op = req["op"] as? String ?: "") {
      "get" -> {
        val id = req["id"] as? String
        val res: Any? = if (id != null) nodes[id]?.let { deepCopyMap(it) } else currentDocumentMap()
        MiniJson.stringify(mapOf("ok" to true, "result" to res))
      }
      "find" -> {
        val ty = req["type"] as? String
        val layer = req["layer"] as? String
        val out = mutableListOf<Map<String, Any?>>()
        for (id in nodes.keys.sorted()) {
          val n = nodes[id]!!
          if (ty != null && n["type"] != ty) continue
          if (layer != null && n["layer"] != layer) continue
          out.add(deepCopyMap(n))
        }
        MiniJson.stringify(mapOf("ok" to true, "result" to out))
      }
      "listTypes" -> MiniJson.stringify(mapOf("ok" to true, "result" to registry.keys.sorted()))
      "describeType" -> {
        val def = registry[req["type"] as? String ?: ""]
        if (def == null) {
          MiniJson.stringify(mapOf("ok" to true, "result" to null))
        } else {
          val fieldsList = def.fields.map { f ->
            linkedMapOf<String, Any?>("name" to f.name, "kind" to f.kind, "default" to f.defaultValue).apply {
              f.min?.let { put("min", it) }
              f.max?.let { put("max", it) }
              f.unit?.let { put("unit", it) }
            }
          }
          MiniJson.stringify(
            mapOf(
              "ok" to true,
              "result" to mapOf(
                "type" to def.type,
                "typeVersion" to def.typeVersion,
                "description" to def.description,
                "fields" to fieldsList,
              ),
            )
          )
        }
      }
      "apply" -> MiniJson.stringify(applyMap(req))
      "undo" -> {
        if (undoStack.isEmpty()) {
          MiniJson.stringify(mapOf("ok" to false, "code" to "NOT_FOUND", "error" to "Nothing to undo"))
        } else {
          redoStack.addLast(MiniJson.stringify(currentDocumentMap()))
          val prev = MiniJson.parseObjectOrNull(undoStack.removeLast()) ?: emptyMap()
          restoreFrom(prev)
          MiniJson.stringify(
            mapOf(
              "ok" to true,
              "revision" to revision,
              "lightingStale" to lightingStale,
              "changedIds" to nodes.keys.sorted(),
            )
          )
        }
      }
      "redo" -> {
        if (redoStack.isEmpty()) {
          MiniJson.stringify(mapOf("ok" to false, "code" to "NOT_FOUND", "error" to "Nothing to redo"))
        } else {
          undoStack.addLast(MiniJson.stringify(currentDocumentMap()))
          val next = MiniJson.parseObjectOrNull(redoStack.removeLast()) ?: emptyMap()
          restoreFrom(next)
          MiniJson.stringify(
            mapOf(
              "ok" to true,
              "revision" to revision,
              "lightingStale" to lightingStale,
              "changedIds" to nodes.keys.sorted(),
            )
          )
        }
      }
      "serialize" -> MiniJson.stringify(mapOf("ok" to true, "json" to MiniJson.stringify(currentDocumentMap())))
      "load" -> {
        val raw = req["json"] as? String ?: ""
        val parsed = MiniJson.parseObjectOrNull(raw)
          ?: return MiniJson.stringify(mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to "Invalid JSON"))
        val sv = (parsed["schemaVersion"] as? Number)?.toInt() ?: -1
        val rawNodes = MiniJson.asMap(parsed["nodes"])
        if (sv != 1 || rawNodes == null) {
          return MiniJson.stringify(mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to "Unsupported schemaVersion"))
        }
        val loaded = linkedMapOf<String, MutableMap<String, Any?>>()
        for ((k, v) in rawNodes) {
          val nm = MiniJson.asMap(v) ?: continue
          loaded[k] = deepCopyMap(nm)
        }
        val err = checkAcyclic(loaded)
        if (err != null) {
          return MiniJson.stringify(mapOf("ok" to false, "code" to err.first, "error" to err.second))
        }
        undoStack.clear()
        redoStack.clear()
        restoreFrom(parsed)
        MiniJson.stringify(
          mapOf(
            "ok" to true,
            "revision" to revision,
            "lightingStale" to lightingStale,
            "changedIds" to nodes.keys.sorted(),
          )
        )
      }
      "toScript" -> MiniJson.stringify(mapOf("ok" to true, "script" to toScript()))
      else -> MiniJson.stringify(mapOf("ok" to false, "error" to "Unknown semantic document op \"$op\""))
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
      val ty = n["type"] as? String ?: ""
      val props = MiniJson.asMap(n["props"]) ?: emptyMap()
      val mat = MiniJson.asMap(n["material"]) ?: emptyMap()
      val color = (mat["color"] as? Number)?.toInt() ?: 0x94a3b8
      val rough = (mat["roughness"] as? Number)?.toDouble() ?: 0.5
      val metal = (mat["metalness"] as? Number)?.toDouble() ?: 0.1

      when (ty) {
        "core.box" -> {
          val w = (props["width"] as? Number)?.toDouble() ?: 1.0
          val h = (props["height"] as? Number)?.toDouble() ?: 1.0
          val d = (props["depth"] as? Number)?.toDouble() ?: 1.0
          lines.add("const $v = new THREE.Mesh(new THREE.BoxGeometry($w, $h, $d), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        "core.cylinder" -> {
          val rt = (props["radiusTop"] as? Number)?.toDouble() ?: 0.5
          val rb = (props["radiusBottom"] as? Number)?.toDouble() ?: 0.5
          val h = (props["height"] as? Number)?.toDouble() ?: 1.0
          val segs = (props["radialSegments"] as? Number)?.toInt() ?: 24
          lines.add("const $v = new THREE.Mesh(new THREE.CylinderGeometry($rt, $rb, $h, $segs), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        "mechanical.spurGear" -> {
          val teeth = (props["teeth"] as? Number)?.toInt() ?: 20
          val mod = (props["module"] as? Number)?.toDouble() ?: 0.006
          val fw = (props["faceWidth"] as? Number)?.toDouble() ?: 0.02
          val br = (props["boreRadius"] as? Number)?.toDouble() ?: 0.01
          lines.add("const $v = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({teeth: $teeth, module: $mod, faceWidth: $fw, boreRadius: $br}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        "architecture.wall" -> {
          val len = (props["length"] as? Number)?.toDouble() ?: 4.0
          val h = (props["height"] as? Number)?.toDouble() ?: 2.8
          val t = (props["thickness"] as? Number)?.toDouble() ?: 0.2
          val openings = mutableListOf<Map<String, Any?>>()
          for (cid in nodes.keys.sorted()) {
            val cn = nodes[cid] ?: continue
            val crels = MiniJson.asList(cn["relationships"]) ?: continue
            val isHosted = crels.any { item ->
              val r = MiniJson.asMap(item)
              r != null && r["kind"] == "hostedBy" && r["targetId"] == id
            }
            if (!isHosted) continue
            val cp = MiniJson.asMap(cn["props"]) ?: emptyMap()
            val op = linkedMapOf<String, Any?>(
              "x" to ((cp["offsetX"] as? Number)?.toDouble() ?: 0.0),
              "y" to ((cp["sillHeight"] as? Number)?.toDouble() ?: 0.9),
              "width" to ((cp["width"] as? Number)?.toDouble() ?: 1.2),
              "height" to ((cp["height"] as? Number)?.toDouble() ?: 1.2),
            )
            val arch = cp["arch"] as? String
            if (arch != null && arch != "none") op["arch"] = arch
            openings.add(op)
          }
          lines.add("const $v = new THREE.Mesh(new THREE.Architecture.WallGeometry({length: $len, height: $h, thickness: $t, openings: ${MiniJson.stringify(openings)}}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        "architecture.window" -> {
          val w = (props["width"] as? Number)?.toDouble() ?: 1.2192
          val h = (props["height"] as? Number)?.toDouble() ?: 1.2192
          val style = MiniJson.stringify(props["style"] as? String ?: "arched")
          lines.add("const $v = new THREE.Mesh(new THREE.Architecture.WindowGeometry({width: $w, height: $h, style: $style}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
          val rels = MiniJson.asList(n["relationships"])
          val isHosted = rels?.any { MiniJson.asMap(it)?.get("kind") == "hostedBy" } == true
          if (isHosted) {
            val ox = (props["offsetX"] as? Number)?.toDouble() ?: 0.0
            val sy = (props["sillHeight"] as? Number)?.toDouble() ?: 0.9
            lines.add("$v.position.set($ox, $sy, 0);")
          }
        }
        "interior.cabinet" -> {
          val w = (props["width"] as? Number)?.toDouble() ?: 0.8
          val h = (props["height"] as? Number)?.toDouble() ?: 0.9
          val d = (props["depth"] as? Number)?.toDouble() ?: 0.6
          val doors = (props["doors"] as? Number)?.toInt() ?: 2
          val drawers = (props["drawers"] as? Number)?.toInt() ?: 1
          lines.add("const $v = new THREE.Mesh(new THREE.Interior.CabinetGeometry({width: $w, height: $h, depth: $d, doors: $doors, drawers: $drawers}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        else -> lines.add("const $v = new THREE.Group();")
      }
      val qId = MiniJson.stringify(id)
      val qTy = MiniJson.stringify(ty)
      lines.add("$v.name = $qId;")
      lines.add("$v.userData = Object.assign($v.userData || {}, {\"semanticId\": $qId, \"semanticType\": $qTy});")
      val tr = MiniJson.asMap(n["transform"])
      if (tr != null) {
        MiniJson.asList(tr["position"])?.takeIf { it.size == 3 }?.let {
          lines.add("$v.position.set(${(it[0] as Number).toDouble()}, ${(it[1] as Number).toDouble()}, ${(it[2] as Number).toDouble()});")
        }
        MiniJson.asList(tr["rotation"])?.takeIf { it.size == 3 }?.let {
          lines.add("$v.rotation.set(${(it[0] as Number).toDouble()}, ${(it[1] as Number).toDouble()}, ${(it[2] as Number).toDouble()});")
        }
        MiniJson.asList(tr["scale"])?.takeIf { it.size == 3 }?.let {
          lines.add("$v.scale.set(${(it[0] as Number).toDouble()}, ${(it[1] as Number).toDouble()}, ${(it[2] as Number).toDouble()});")
        }
      }
      var attachLine: String? = null
      var parentVar: String? = null
      val rels = MiniJson.asList(n["relationships"])
      if (rels != null) {
        for (item in rels) {
          val r = MiniJson.asMap(item) ?: continue
          if (r["kind"] == "attachedTo") {
            val tv = vars[r["targetId"] as? String]
            if (tv != null) {
              val cf = MiniJson.stringify(r["childFrame"] as? String ?: "base")
              val pf = MiniJson.stringify(r["parentFrame"] as? String ?: "top")
              attachLine = "THREE.Frames.attach($v, $cf, $tv, $pf);"
              break
            }
          }
          if (r["kind"] == "containedBy" || r["kind"] == "hostedBy") {
            parentVar = vars[r["targetId"] as? String]
          }
        }
      }
      if (attachLine != null) lines.add(attachLine)
      else if (parentVar != null) lines.add("$parentVar.add($v);")
      else lines.add("scene.add($v);")
    }
    return lines.joinToString("\n")
  }

  private fun applyMap(req: Map<String, Any?>): Map<String, Any?> {
    val baseNum = req["baseRevision"] as? Number
    if (baseNum != null && baseNum.toInt() != revision) {
      return mapOf(
        "ok" to false,
        "revision" to revision,
        "code" to "CONFLICT",
        "error" to "Stale baseRevision ${baseNum.toInt()} (current revision is $revision)",
      )
    }
    val ops = MiniJson.asList(req["ops"])
    if (ops.isNullOrEmpty()) {
      return mapOf("ok" to false, "revision" to revision, "code" to "VALIDATION_ERROR", "error" to "apply requires non-empty ops array")
    }

    val candidate = linkedMapOf<String, MutableMap<String, Any?>>()
    for ((k, v) in nodes) candidate[k] = deepCopyMap(v)
    val changed = sortedSetOf<String>()

    for (rawOp in ops) {
      val op = MiniJson.asMap(rawOp)
        ?: return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to "Invalid op object")
      when (val kind = op["op"] as? String ?: "") {
        "addNode" -> {
          val n = MiniJson.asMap(op["node"])
            ?: return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to "addNode missing node")
          val id = n["id"] as? String ?: ""
          if (id.isEmpty()) return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to "addNode requires non-empty id")
          if (candidate.containsKey(id)) return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to "Duplicate node id \"$id\"")
          if (candidate.size >= MAX_NODES) return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to "Exceeded MAX_NODES")
          val ty = n["type"] as? String ?: ""
          val def = registry[ty] ?: return mapOf("ok" to false, "code" to "UNKNOWN_TYPE", "error" to "Unknown node type \"$ty\"")
          val rawProps = MiniJson.asMap(n["props"]) ?: emptyMap()
          val (props, err) = validateProps(def, rawProps)
          if (err != null || props == null) {
            return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to (err ?: "Invalid props"))
          }
          val stored = linkedMapOf<String, Any?>(
            "id" to id,
            "type" to def.type,
            "typeVersion" to def.typeVersion,
            "props" to props,
          )
          n["transform"]?.let { stored["transform"] = it }
          n["relationships"]?.let { stored["relationships"] = it }
          n["material"]?.let { stored["material"] = it }
          n["layer"]?.let { stored["layer"] = it }
          candidate[id] = stored
          changed.add(id)
        }
        "updateProps" -> {
          val id = op["id"] as? String ?: ""
          val existing = candidate[id] ?: return mapOf("ok" to false, "code" to "NOT_FOUND", "error" to "Unknown node id \"$id\"")
          val def = registry[existing["type"] as? String ?: ""]
            ?: return mapOf("ok" to false, "code" to "UNKNOWN_TYPE", "error" to "Unknown type")
          val merged = linkedMapOf<String, Any?>().apply {
            MiniJson.asMap(existing["props"])?.let { putAll(it) }
            MiniJson.asMap(op["props"])?.let { putAll(it) }
          }
          val (props, err) = validateProps(def, merged)
          if (err != null || props == null) {
            return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to (err ?: "Invalid props"))
          }
          existing["props"] = props
          changed.add(id)
        }
        "setTransform" -> {
          val id = op["id"] as? String ?: ""
          val existing = candidate[id] ?: return mapOf("ok" to false, "code" to "NOT_FOUND", "error" to "Unknown node id \"$id\"")
          existing["transform"] = op["transform"]
          changed.add(id)
        }
        "setRelationships" -> {
          val id = op["id"] as? String ?: ""
          val existing = candidate[id] ?: return mapOf("ok" to false, "code" to "NOT_FOUND", "error" to "Unknown node id \"$id\"")
          existing["relationships"] = op["relationships"]
          changed.add(id)
        }
        "removeNode" -> {
          val id = op["id"] as? String ?: ""
          if (candidate.remove(id) == null) {
            return mapOf("ok" to false, "code" to "NOT_FOUND", "error" to "Unknown node id \"$id\"")
          }
          changed.add(id)
        }
        else -> return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to "Unsupported op \"$kind\"")
      }
    }

    val graphErr = checkAcyclic(candidate)
    if (graphErr != null) {
      return mapOf("ok" to false, "revision" to revision, "code" to graphErr.first, "error" to graphErr.second)
    }

    undoStack.addLast(MiniJson.stringify(currentDocumentMap()))
    if (undoStack.size > MAX_UNDO_DEPTH) undoStack.removeFirst()
    redoStack.clear()
    nodes = candidate
    revision += 1
    lightingStale = true
    return mapOf(
      "ok" to true,
      "revision" to revision,
      "lightingStale" to true,
      "changedIds" to changed.toList(),
    )
  }

  private fun validateProps(def: TypeDefinition, raw: Map<String, Any?>): Pair<Map<String, Any?>?, String?> {
    val allowed = def.fields.map { it.name }.toSet()
    for (k in raw.keys) {
      if (!allowed.contains(k)) return null to "Unknown property \"$k\" for type \"${def.type}\""
    }
    val out = linkedMapOf<String, Any?>()
    for (f in def.fields) {
      val rawVal = raw[f.name]
      if (rawVal == null) {
        out[f.name] = f.defaultValue
        continue
      }
      if (f.kind == "number" || f.kind == "integer") {
        if (rawVal !is Number) return null to "Property \"${f.name}\" must be ${f.kind}"
        val num = rawVal.toDouble()
        if (!num.isFinite()) return null to "Property \"${f.name}\" must be finite"
        val v = if (f.kind == "integer") num.roundToInt().toDouble() else num
        if (f.min != null && v < f.min) return null to "Property \"${f.name}\" ($v) below min ${f.min}"
        if (f.max != null && v > f.max) return null to "Property \"${f.name}\" ($v) above max ${f.max}"
        out[f.name] = if (f.kind == "integer") v.toInt() else v
      } else {
        out[f.name] = rawVal
      }
    }
    return out to null
  }

  private fun checkAcyclic(candidate: Map<String, Map<String, Any?>>): Pair<String, String>? {
    val state = mutableMapOf<String, Int>()
    fun dfs(id: String): Pair<String, String>? {
      state[id] = 1
      val rels = MiniJson.asList(candidate[id]?.get("relationships"))
      if (rels != null) {
        for (item in rels) {
          val r = MiniJson.asMap(item) ?: continue
          val kind = r["kind"] as? String ?: ""
          if (kind == "associatedWith") continue
          val target = r["targetId"] as? String ?: ""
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

  private fun topologicalOrder(map: Map<String, Map<String, Any?>>): List<String> {
    val visited = mutableSetOf<String>()
    val out = mutableListOf<String>()
    fun visit(id: String) {
      if (!visited.add(id)) return
      val rels = MiniJson.asList(map[id]?.get("relationships"))
      if (rels != null) {
        for (item in rels) {
          val r = MiniJson.asMap(item) ?: continue
          if (r["kind"] != "associatedWith") {
            val t = r["targetId"] as? String ?: ""
            if (map.containsKey(t)) visit(t)
          }
        }
      }
      out.add(id)
    }
    for (id in map.keys.sorted()) visit(id)
    return out
  }

  private fun currentDocumentMap(): Map<String, Any?> {
    val sortedNodes = linkedMapOf<String, Any?>()
    for (k in nodes.keys.sorted()) sortedNodes[k] = deepCopyMap(nodes[k]!!)
    return mapOf(
      "schemaVersion" to 1,
      "documentId" to documentId,
      "revision" to revision,
      "nodes" to sortedNodes,
      "lightingStale" to lightingStale,
    )
  }

  private fun restoreFrom(obj: Map<String, Any?>) {
    (obj["documentId"] as? String)?.let { documentId = it }
    revision = (obj["revision"] as? Number)?.toInt() ?: 0
    lightingStale = (obj["lightingStale"] as? Boolean) ?: false
    val next = linkedMapOf<String, MutableMap<String, Any?>>()
    MiniJson.asMap(obj["nodes"])?.forEach { (k, v) ->
      MiniJson.asMap(v)?.let { next[k] = deepCopyMap(it) }
    }
    nodes = next
  }
}
