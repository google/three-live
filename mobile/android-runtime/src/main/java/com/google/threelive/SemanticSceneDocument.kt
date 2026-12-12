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
    // --- Industrial (Phase G8) ---
    registerType(
      TypeDefinition(
        type = "industrial.pump",
        typeVersion = 1,
        description = "Parametric centrifugal process pump",
        fields = listOf(
          FieldSchema("suctionSize", "string", "DN80"),
          FieldSchema("dischargeSize", "string", "DN50"),
          FieldSchema("motorPowerKw", "number", 7.5, 0.5, 500.0, "kW"),
          FieldSchema("casingRadius", "number", 0.18, 0.05, 1.5, "m"),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "industrial.valve",
        typeVersion = 1,
        description = "Parametric process isolation/control valve",
        fields = listOf(
          FieldSchema("kind", "string", "butterfly"),
          FieldSchema("size", "string", "DN50"),
          FieldSchema("openFraction", "number", 0.5, 0.0, 1.0),
          FieldSchema("includeActuator", "boolean", true),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "industrial.pipeRun",
        typeVersion = 1,
        description = "Parametric process pipe run whose endpoints follow connected pump/valve frames",
        fields = listOf(
          FieldSchema("size", "string", "DN50"),
          FieldSchema("startPoint", "vec3", listOf(0.0, 0.4, 0.0), unit = "m"),
          FieldSchema("endPoint", "vec3", listOf(1.5, 0.4, 0.0), unit = "m"),
          FieldSchema("bendRadius", "number", 0.15, 0.02, 2.0, "m"),
          FieldSchema("flangedEnds", "boolean", true),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "industrial.conveyor",
        typeVersion = 1,
        description = "Parametric roller or belt conveyor",
        fields = listOf(
          FieldSchema("kind", "string", "belt"),
          FieldSchema("length", "number", 3.0, 0.5, 30.0, "m"),
          FieldSchema("width", "number", 0.6, 0.15, 3.0, "m"),
          FieldSchema("height", "number", 0.82, 0.2, 3.0, "m"),
          FieldSchema("sideGuides", "boolean", true),
        ),
      )
    )
    // --- Science (Phase G8) ---
    registerType(
      TypeDefinition(
        type = "science.moleculeDataset",
        typeVersion = 1,
        description = "Molecular dataset anchor holding stable atom IDs shared across representations",
        fields = listOf(
          FieldSchema("preset", "string", "ethanol"),
          FieldSchema("structureId", "string", "MOL-1"),
          FieldSchema("scale", "number", 0.1, 0.005, 5.0),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "science.representation",
        typeVersion = 1,
        description = "Switchable molecular representation preserving atom IDs",
        fields = listOf(
          FieldSchema("style", "string", "ball-and-stick"),
          FieldSchema("colorScheme", "string", "cpk"),
          FieldSchema("scale", "number", 0.1, 0.005, 5.0),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "science.scalarField",
        typeVersion = 1,
        description = "Parametric 3D scalar isosurface field",
        fields = listOf(
          FieldSchema("preset", "string", "gyroid"),
          FieldSchema("isoLevel", "number", 0.0, -10.0, 10.0),
          FieldSchema("resolution", "integer", 14, 8.0, 48.0),
          FieldSchema("bounds", "number", 1.0, 0.1, 20.0, "m"),
          FieldSchema("colormap", "string", "viridis"),
          FieldSchema("unit", "string", ""),
        ),
      )
    )
    // --- Electronics (Phase G8) ---
    registerType(
      TypeDefinition(
        type = "electronics.pcbBoard",
        typeVersion = 1,
        description = "Parametric FR4 printed circuit board",
        fields = listOf(
          FieldSchema("width", "number", 0.095, 0.01, 1.0, "m"),
          FieldSchema("depth", "number", 0.07, 0.01, 1.0, "m"),
          FieldSchema("thickness", "number", 0.0016, 0.0004, 0.01, "m"),
          FieldSchema("cornerRadius", "number", 0.002, 0.0, 0.05, "m"),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "electronics.connector",
        typeVersion = 1,
        description = "Parametric PCB connector with designator and net",
        fields = listOf(
          FieldSchema("kind", "string", "jst-xh"),
          FieldSchema("poles", "integer", 4, 2.0, 16.0),
          FieldSchema("designator", "string", "J1"),
          FieldSchema("net", "string", "SIG"),
        ),
      )
    )
    registerType(
      TypeDefinition(
        type = "electronics.wire",
        typeVersion = 1,
        description = "Parametric wire whose endpoints follow connected connectors while preserving net",
        fields = listOf(
          FieldSchema("from", "vec3", listOf(0.0, 0.002, 0.0), unit = "m"),
          FieldSchema("to", "vec3", listOf(0.03, 0.002, 0.0), unit = "m"),
          FieldSchema("archHeight", "number", 0.01, 0.0, 0.2, "m"),
          FieldSchema("radius", "number", 0.0005, 0.0001, 0.01, "m"),
          FieldSchema("net", "string", "SIG"),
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
            val enumVals = enumValuesFor(def.type, f.name)
            linkedMapOf<String, Any?>(
              "name" to f.name,
              "kind" to if (enumVals != null) "enum" else f.kind,
              "default" to f.defaultValue,
            ).apply {
              f.min?.let { put("min", it) }
              f.max?.let { put("max", it) }
              f.unit?.let { put("unit", it) }
              enumVals?.let { put("values", it) }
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
        if (rawNodes.size > MAX_NODES) {
          return MiniJson.stringify(mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to "Exceeded MAX_NODES"))
        }
        val loaded = linkedMapOf<String, MutableMap<String, Any?>>()
        for ((k, v) in rawNodes) {
          val nm = MiniJson.asMap(v)
            ?: return MiniJson.stringify(mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to "Invalid node \"$k\""))
          val ty = nm["type"] as? String ?: ""
          val def = registry[ty]
            ?: return MiniJson.stringify(mapOf("ok" to false, "code" to "UNKNOWN_TYPE", "error" to "Unknown node type \"$ty\" on node \"$k\""))
          val (normProps, propErr) = validateProps(def, MiniJson.asMap(nm["props"]) ?: emptyMap())
          if (propErr != null || normProps == null) {
            return MiniJson.stringify(mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to (propErr ?: "Invalid props")))
          }
          nm["transform"]?.let { tr ->
            validateTransform(tr)?.let { err ->
              return MiniJson.stringify(mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to err))
            }
          }
          nm["material"]?.let { mat ->
            validateMaterial(mat)?.let { err ->
              return MiniJson.stringify(mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to err))
            }
          }
          val copy = deepCopyMap(nm)
          copy["id"] = k
          copy["type"] = def.type
          copy["props"] = normProps
          loaded[k] = copy
        }
        val err = checkAcyclic(loaded)
        if (err != null) {
          return MiniJson.stringify(mapOf("ok" to false, "code" to err.first, "error" to err.second))
        }
        undoStack.clear()
        redoStack.clear()
        val sanitized = deepCopyMap(parsed)
        sanitized["nodes"] = loaded
        restoreFrom(sanitized)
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
    val lines = mutableListOf("// SemanticDocument \"${sanitizeComment(documentId)}\" rev=$revision")
    val ordered = topologicalOrder(nodes)
    val vars = ordered.withIndex().associate { (i, id) -> id to "n_$i" }

    for (id in ordered) {
      val n = nodes[id] ?: continue
      val v = vars[id] ?: continue
      val ty = n["type"] as? String ?: ""
      val props = MiniJson.asMap(n["props"]) ?: emptyMap()
      val mat = MiniJson.asMap(n["material"]) ?: emptyMap()
      val (defCol, defRough, defMetal) = defaultMaterialFor(ty)
      val color = when (val c = mat["color"]) {
        is String -> MiniJson.stringify(c)
        is Number -> c.toInt().toString()
        else -> defCol.toString()
      }
      val rough = (mat["roughness"] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: defRough
      val metal = (mat["metalness"] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: defMetal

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
        "industrial.pump" -> {
          val suc = MiniJson.stringify(props["suctionSize"] as? String ?: "DN80")
          val dis = MiniJson.stringify(props["dischargeSize"] as? String ?: "DN50")
          val kw = (props["motorPowerKw"] as? Number)?.toDouble() ?: 7.5
          val cr = (props["casingRadius"] as? Number)?.toDouble() ?: 0.18
          lines.add("const $v = new THREE.Mesh(new THREE.Industrial.CentrifugalPumpGeometry({suctionSize: $suc, dischargeSize: $dis, motorPowerKw: $kw, casingRadius: $cr}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        "industrial.valve" -> {
          val kind = MiniJson.stringify(props["kind"] as? String ?: "butterfly")
          val sz = MiniJson.stringify(props["size"] as? String ?: "DN50")
          val of = (props["openFraction"] as? Number)?.toDouble() ?: 0.5
          val act = (props["includeActuator"] as? Boolean) ?: true
          lines.add("const $v = new THREE.Mesh(new THREE.Industrial.ValveGeometry({kind: $kind, size: $sz, openFraction: $of, includeActuator: $act}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        "industrial.pipeRun" -> {
          val sz = MiniJson.stringify(props["size"] as? String ?: "DN50")
          val br = (props["bendRadius"] as? Number)?.toDouble() ?: 0.15
          val fl = (props["flangedEnds"] as? Boolean) ?: true
          var startExpr = MiniJson.stringify(props["startPoint"] ?: listOf(0.0, 0.4, 0.0))
          var endExpr = MiniJson.stringify(props["endPoint"] ?: listOf(1.5, 0.4, 0.0))
          var hasAttached = false
          var parentVar: String? = null
          val rels = MiniJson.asList(n["relationships"])
          if (rels != null) {
            for (item in rels) {
              val r = MiniJson.asMap(item) ?: continue
              val rk = r["kind"] as? String ?: ""
              val tid = r["targetId"] as? String ?: continue
              if (rk == "containedBy" || rk == "hostedBy") {
                parentVar = vars[tid]
                continue
              }
              if (rk != "attachedTo") continue
              val tv = vars[tid] ?: continue
              val cf = r["childFrame"] as? String ?: "start"
              if (cf == "start" || cf == "inlet") {
                val fk = MiniJson.stringify(r["parentFrame"] as? String ?: "discharge")
                startExpr = "(() => { scene.updateMatrixWorld(true); $tv.updateMatrixWorld(true); const _f = $tv.geometry?.userData?.frames?.[$fk] ?? $tv.userData?.frames?.[$fk]; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4($tv.matrixWorld); return [_v.x, _v.y, _v.z]; })()"
                hasAttached = true
              } else if (cf == "end" || cf == "outlet") {
                val fk = MiniJson.stringify(r["parentFrame"] as? String ?: "inlet")
                endExpr = "(() => { scene.updateMatrixWorld(true); $tv.updateMatrixWorld(true); const _f = $tv.geometry?.userData?.frames?.[$fk] ?? $tv.userData?.frames?.[$fk]; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4($tv.matrixWorld); return [_v.x, _v.y, _v.z]; })()"
                hasAttached = true
              }
            }
          }
          val l0 = if (hasAttached && parentVar != null) {
            "(() => { scene.updateMatrixWorld(true); $parentVar.updateMatrixWorld(true); const _inv = $parentVar.matrixWorld.clone().invert(); const _v = new THREE.Vector3(${v}_p0[0], ${v}_p0[1], ${v}_p0[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; })()"
          } else "${v}_p0"
          val l1 = if (hasAttached && parentVar != null) {
            "(() => { scene.updateMatrixWorld(true); $parentVar.updateMatrixWorld(true); const _inv = $parentVar.matrixWorld.clone().invert(); const _v = new THREE.Vector3(${v}_p1[0], ${v}_p1[1], ${v}_p1[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; })()"
          } else "${v}_p1"
          lines.add("const ${v}_p0 = $startExpr;")
          lines.add("const ${v}_p1 = $endExpr;")
          lines.add("const ${v}_wp = (() => { const a = $l0, b = $l1; const dx = Math.abs(b[0]-a[0]), dy = Math.abs(b[1]-a[1]), dz = Math.abs(b[2]-a[2]); const d = (dx>1e-4?1:0)+(dy>1e-4?1:0)+(dz>1e-4?1:0); if (d<=1) return (dx+dy+dz<1e-4)?[a,[a[0]+0.5,a[1],a[2]]]:[a,b]; const m=[a[0],b[1],a[2]]; return (dx>1e-4&&dz>1e-4)?[a,m,[b[0],b[1],a[2]],b]:[a,m,b]; })();")
          lines.add("const $v = new THREE.Mesh(new THREE.Industrial.PipeRunGeometry({size: $sz, waypoints: ${v}_wp, bendRadius: $br, flangedEnds: $fl}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
          lines.add("$v.userData = {endpoints: {start: ${v}_p0, end: ${v}_p1}};")
        }
        "industrial.conveyor" -> {
          val kind = MiniJson.stringify(props["kind"] as? String ?: "belt")
          val len = (props["length"] as? Number)?.toDouble() ?: 3.0
          val w = (props["width"] as? Number)?.toDouble() ?: 0.6
          val h = (props["height"] as? Number)?.toDouble() ?: 0.82
          val sg = (props["sideGuides"] as? Boolean) ?: true
          lines.add("const $v = new THREE.Mesh(new THREE.Industrial.ConveyorGeometry({kind: $kind, length: $len, width: $w, height: $h, sideGuides: $sg}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        "science.moleculeDataset" -> {
          val atomIds = extractDatasetAtomIds(n)
          val ud = linkedMapOf<String, Any?>(
            "structureId" to (props["structureId"] as? String ?: "MOL-1"),
            "preset" to (props["preset"] as? String ?: "ethanol"),
            "atomIds" to atomIds,
          )
          lines.add("const $v = new THREE.Group();")
          lines.add("$v.userData = ${MiniJson.stringify(ud)};")
        }
        "science.representation" -> {
          val style = props["style"] as? String ?: "ball-and-stick"
          val scheme = props["colorScheme"] as? String ?: "cpk"
          val sc = (props["scale"] as? Number)?.toDouble() ?: 0.1
          var dsNode: Map<String, Any?>? = null
          var dsId: String? = null
          val rels = MiniJson.asList(n["relationships"])
          if (rels != null) {
            for (item in rels) {
              val r = MiniJson.asMap(item) ?: continue
              val tid = r["targetId"] as? String ?: continue
              val cand = nodes[tid]
              if (cand != null && cand["type"] == "science.moleculeDataset") {
                dsNode = cand
                dsId = tid
                break
              }
            }
          }
          val atomIds = if (dsNode != null) extractDatasetAtomIds(dsNode) else emptyList()
          val dsObj = dsNode?.let { MiniJson.asMap(it["dataset"]) }
          val metaObj = linkedMapOf<String, Any?>(
            "style" to style,
            "datasetId" to dsId,
            "atomIds" to atomIds,
          )
          if (style == "ribbon") {
            fun validVec3(raw: Any?): List<Double>? {
              val arr = MiniJson.asList(raw) ?: return null
              if (arr.size != 3) return null
              val x = (arr[0] as? Number)?.toDouble() ?: return null
              val y = (arr[1] as? Number)?.toDouble() ?: return null
              val z = (arr[2] as? Number)?.toDouble() ?: return null
              if (!x.isFinite() || !y.isFinite() || !z.isFinite()) return null
              return listOf(x, y, z)
            }
            val pts = mutableListOf<List<Double>>()
            val caList = dsObj?.let { MiniJson.asList(it["caPoints"]) }
            if (caList != null) {
              for (p in caList) validVec3(p)?.let { pts.add(it) }
            }
            if (pts.size < 2) {
              pts.clear()
              val atoms = dsObj?.let { MiniJson.asList(it["atoms"]) }
              if (atoms != null) {
                for (a in atoms) {
                  val pos = MiniJson.asMap(a)?.get("position")
                  validVec3(pos)?.let { pts.add(it) }
                }
              }
            }
            if (pts.size < 2) {
              pts.clear()
              pts.addAll(
                listOf(
                  listOf(-3.0, 0.0, 0.0),
                  listOf(-1.5, 1.2, 0.8),
                  listOf(0.0, 0.2, 1.6),
                  listOf(1.5, -1.1, 0.8),
                  listOf(3.0, 0.0, 0.0),
                )
              )
            }
            val opts = linkedMapOf<String, Any?>(
              "points" to pts,
              "scale" to sc,
              "colorScheme" to if (scheme == "cpk") "spectrum" else scheme,
            )
            val spans = dsObj?.let { MiniJson.asList(it["spans"]) }
            if (spans != null && spans.isNotEmpty()) opts["spans"] = spans
            lines.add("const $v = new THREE.Mesh(new THREE.Science.RibbonGeometry(${MiniJson.stringify(opts)}), new THREE.MeshStandardMaterial({color: $color, vertexColors: true, roughness: $rough, metalness: $metal}));")
            lines.add("$v.userData = Object.assign($v.userData || {}, ${MiniJson.stringify(metaObj)});")
          } else {
            val molOpts = linkedMapOf<String, Any?>(
              "name" to id,
              "style" to style,
              "scale" to sc,
              "sphereSegments" to 10,
            )
            (n["layer"] as? String)?.let { molOpts["layer"] = it }
            val atoms = dsObj?.let { MiniJson.asList(it["atoms"]) }
            if (atoms != null && atoms.isNotEmpty()) {
              molOpts["atoms"] = atoms
              dsObj?.get("bonds")?.let { molOpts["bonds"] = it }
            } else {
              val dsProps = dsNode?.let { MiniJson.asMap(it["props"]) }
              molOpts["preset"] = (dsProps?.get("preset") as? String) ?: "ethanol"
            }
            lines.add("const ${v}_mat = new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal});")
            lines.add("const $v = THREE.Science.createMoleculeGroup(${MiniJson.stringify(molOpts)}, {atom: ${v}_mat, bond: ${v}_mat});")
            lines.add("$v.userData = Object.assign($v.userData || {}, ${MiniJson.stringify(metaObj)});")
          }
        }
        "science.scalarField" -> {
          val cm = props["colormap"] as? String ?: "viridis"
          val opts = linkedMapOf<String, Any?>(
            "preset" to (props["preset"] as? String ?: "gyroid"),
            "isoLevel" to ((props["isoLevel"] as? Number)?.toDouble() ?: 0.0),
            "resolution" to ((props["resolution"] as? Number)?.toInt() ?: 14),
            "bounds" to ((props["bounds"] as? Number)?.toDouble() ?: 1.0),
            "colormap" to cm,
            "vertexColors" to true,
          )
          val sfMeta = linkedMapOf<String, Any?>("colormap" to cm)
          val u = props["unit"] as? String
          if (!u.isNullOrEmpty()) {
            opts["unit"] = u
            sfMeta["unit"] = u
          }
          lines.add("const $v = new THREE.Mesh(new THREE.Science.IsoSurfaceGeometry(${MiniJson.stringify(opts)}), new THREE.MeshStandardMaterial({color: $color, vertexColors: true, roughness: $rough, metalness: $metal}));")
          lines.add("$v.userData = ${MiniJson.stringify(sfMeta)};")
        }
        "electronics.pcbBoard" -> {
          val w = (props["width"] as? Number)?.toDouble() ?: 0.095
          val d = (props["depth"] as? Number)?.toDouble() ?: 0.07
          val t = (props["thickness"] as? Number)?.toDouble() ?: 0.0016
          val cr = (props["cornerRadius"] as? Number)?.toDouble() ?: 0.002
          lines.add("const $v = new THREE.Mesh(new THREE.Electronics.PcbBoardGeometry({width: $w, depth: $d, thickness: $t, cornerRadius: $cr}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        }
        "electronics.connector" -> {
          val kind = MiniJson.stringify(props["kind"] as? String ?: "jst-xh")
          val poles = (props["poles"] as? Number)?.toInt() ?: 4
          val des = MiniJson.stringify(props["designator"] as? String ?: "J1")
          val net = MiniJson.stringify(props["net"] as? String ?: "SIG")
          lines.add("const $v = new THREE.Mesh(new THREE.Electronics.ConnectorGeometry({kind: $kind, poles: $poles}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
          lines.add("$v.userData = {designator: $des, net: $net};")
        }
        "electronics.wire" -> {
          val ah = (props["archHeight"] as? Number)?.toDouble() ?: 0.01
          val rad = (props["radius"] as? Number)?.toDouble() ?: 0.0005
          val net = MiniJson.stringify(props["net"] as? String ?: "SIG")
          var fromExpr = MiniJson.stringify(props["from"] ?: listOf(0.0, 0.002, 0.0))
          var toExpr = MiniJson.stringify(props["to"] ?: listOf(0.03, 0.002, 0.0))
          var hasAttached = false
          var parentVar: String? = null
          val rels = MiniJson.asList(n["relationships"])
          if (rels != null) {
            for (item in rels) {
              val r = MiniJson.asMap(item) ?: continue
              val rk = r["kind"] as? String ?: ""
              val tid = r["targetId"] as? String ?: continue
              if (rk == "containedBy" || rk == "hostedBy") {
                parentVar = vars[tid]
                continue
              }
              if (rk != "attachedTo") continue
              val tv = vars[tid] ?: continue
              val cf = r["childFrame"] as? String ?: "start"
              val fk = MiniJson.stringify(r["parentFrame"] as? String ?: "mate")
              val expr = "(() => { scene.updateMatrixWorld(true); $tv.updateMatrixWorld(true); const _f = $tv.geometry?.userData?.frames?.[$fk] ?? $tv.userData?.frames?.[$fk]; const _v = _f ? new THREE.Vector3(_f.position[0], _f.position[1], _f.position[2]) : new THREE.Vector3(0, 0, 0); _v.applyMatrix4($tv.matrixWorld); return [_v.x, _v.y, _v.z]; })()"
              if (cf == "start" || cf == "from") {
                fromExpr = expr
                hasAttached = true
              } else if (cf == "end" || cf == "to") {
                toExpr = expr
                hasAttached = true
              }
            }
          }
          val la = if (hasAttached && parentVar != null) {
            "(() => { scene.updateMatrixWorld(true); $parentVar.updateMatrixWorld(true); const _inv = $parentVar.matrixWorld.clone().invert(); const _v = new THREE.Vector3(${v}_a[0], ${v}_a[1], ${v}_a[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; })()"
          } else "${v}_a"
          val lb = if (hasAttached && parentVar != null) {
            "(() => { scene.updateMatrixWorld(true); $parentVar.updateMatrixWorld(true); const _inv = $parentVar.matrixWorld.clone().invert(); const _v = new THREE.Vector3(${v}_b[0], ${v}_b[1], ${v}_b[2]).applyMatrix4(_inv); return [_v.x, _v.y, _v.z]; })()"
          } else "${v}_b"
          lines.add("const ${v}_a = $fromExpr;")
          lines.add("const ${v}_b = $toExpr;")
          lines.add("const $v = new THREE.Mesh(new THREE.Electronics.WireHarnessGeometry({from: $la, to: $lb, archHeight: $ah, radius: $rad}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
          lines.add("$v.userData = {net: $net, endpoints: {from: ${v}_a, to: ${v}_b}};")
        }
        else -> lines.add("const $v = new THREE.Group();")
      }
      val qId = MiniJson.stringify(id)
      val qTy = MiniJson.stringify(ty)
      val layerPart = (n["layer"] as? String)?.let { ", \"layer\": ${MiniJson.stringify(it)}" } ?: ""
      lines.add("$v.name = $qId;")
      lines.add("$v.userData = Object.assign($v.userData || {}, {\"semanticId\": $qId, \"semanticType\": $qTy$layerPart});")
      val isEndpointRouted = ty == "industrial.pipeRun" || ty == "electronics.wire"
      val hasAttachedEndpoints = isEndpointRouted &&
        (MiniJson.asList(n["relationships"])?.any { MiniJson.asMap(it)?.get("kind") == "attachedTo" } == true)
      val tr = MiniJson.asMap(n["transform"])
      if (!hasAttachedEndpoints && tr != null) {
        MiniJson.asList(tr["position"])?.takeIf { it.size == 3 }?.let { arr ->
          val x = (arr[0] as? Number)?.toDouble()
          val y = (arr[1] as? Number)?.toDouble()
          val z = (arr[2] as? Number)?.toDouble()
          if (x != null && y != null && z != null) lines.add("$v.position.set($x, $y, $z);")
        }
        MiniJson.asList(tr["rotation"])?.takeIf { it.size == 3 }?.let { arr ->
          val x = (arr[0] as? Number)?.toDouble()
          val y = (arr[1] as? Number)?.toDouble()
          val z = (arr[2] as? Number)?.toDouble()
          if (x != null && y != null && z != null) lines.add("$v.rotation.set($x, $y, $z);")
        }
        MiniJson.asList(tr["scale"])?.takeIf { it.size == 3 }?.let { arr ->
          val x = (arr[0] as? Number)?.toDouble()
          val y = (arr[1] as? Number)?.toDouble()
          val z = (arr[2] as? Number)?.toDouble()
          if (x != null && y != null && z != null) lines.add("$v.scale.set($x, $y, $z);")
        }
      }
      var attachLine: String? = null
      var parentVar: String? = null
      val rels = MiniJson.asList(n["relationships"])
      if (rels != null) {
        for (item in rels) {
          val r = MiniJson.asMap(item) ?: continue
          if (!isEndpointRouted && r["kind"] == "attachedTo") {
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
    return lines
      .joinToString("\n")
      .replace("\u2028", "\\u2028")
      .replace("\u2029", "\\u2029")
      .replace("</", "<\\/")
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
          n["transform"]?.let { tr ->
            validateTransform(tr)?.let { errMsg ->
              return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to errMsg)
            }
          }
          n["material"]?.let { mat ->
            validateMaterial(mat)?.let { errMsg ->
              return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to errMsg)
            }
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
          (n["layer"] as? String)?.let { stored["layer"] = it }
          n["dataset"]?.let { stored["dataset"] = it }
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
          val tr = op["transform"]
          if (tr != null) {
            validateTransform(tr)?.let { errMsg ->
              return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to errMsg)
            }
            existing["transform"] = tr
          } else {
            existing.remove("transform")
          }
          changed.add(id)
        }
        "setRelationships" -> {
          val id = op["id"] as? String ?: ""
          val existing = candidate[id] ?: return mapOf("ok" to false, "code" to "NOT_FOUND", "error" to "Unknown node id \"$id\"")
          existing["relationships"] = op["relationships"]
          changed.add(id)
        }
        "setMaterial" -> {
          val id = op["id"] as? String ?: ""
          val existing = candidate[id] ?: return mapOf("ok" to false, "code" to "NOT_FOUND", "error" to "Unknown node id \"$id\"")
          val mat = op["material"]
          if (mat != null) {
            validateMaterial(mat)?.let { errMsg ->
              return mapOf("ok" to false, "code" to "VALIDATION_ERROR", "error" to errMsg)
            }
            existing["material"] = mat
          } else {
            existing.remove("material")
          }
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

  private fun enumValuesFor(nodeType: String, field: String): List<String>? =
    when (nodeType to field) {
      "architecture.window" to "style" -> listOf("fixed", "casement", "double-hung", "arched")
      "architecture.window" to "arch" -> listOf("none", "semicircular", "segmental", "pointed")
      "industrial.pump" to "suctionSize",
      "industrial.pump" to "dischargeSize",
      "industrial.valve" to "size",
      "industrial.pipeRun" to "size" -> listOf("DN25", "DN40", "DN50", "DN80", "DN100", "DN150", "DN200")
      "industrial.valve" to "kind" -> listOf("gate-handwheel", "ball-lever", "butterfly", "pneumatic-control", "check")
      "industrial.conveyor" to "kind" -> listOf("roller", "belt")
      "science.moleculeDataset" to "preset" ->
        listOf("water", "methane", "ammonia", "co2", "ethene", "benzene", "ethanol", "cyclohexane", "caffeine")
      "science.representation" to "style" -> listOf("ball-and-stick", "space-filling", "licorice", "ribbon")
      "science.representation" to "colorScheme" -> listOf("cpk", "secondary", "spectrum")
      "science.scalarField" to "preset" ->
        listOf("gyroid", "schwarz-p", "schwarz-d", "pi-orbital", "sp3-hybrid", "dipole-potential")
      "science.scalarField" to "colormap" ->
        listOf("viridis", "plasma", "turbo", "coolwarm", "plddt", "spectrum")
      "electronics.connector" to "kind" ->
        listOf("usb-c", "usb-a", "rj45", "barrel-jack", "sma", "terminal-block", "hdmi", "microsd", "jst-xh")
      else -> null
    }

  private fun defaultMaterialFor(nodeType: String): Triple<Int, Double, Double> =
    when (nodeType) {
      "architecture.wall" -> Triple(0xe8e4dc, 0.8, 0.0)
      "architecture.window" -> Triple(0xf8fafc, 0.4, 0.1)
      "interior.cabinet" -> Triple(0xb68b5e, 0.6, 0.05)
      "industrial.pump" -> Triple(0x2563eb, 0.4, 0.65)
      "industrial.valve" -> Triple(0xdc2626, 0.4, 0.6)
      "industrial.pipeRun" -> Triple(0x94a3b8, 0.35, 0.75)
      "industrial.conveyor" -> Triple(0x475569, 0.45, 0.6)
      "science.representation" -> Triple(0xffffff, 0.38, 0.12)
      "science.scalarField" -> Triple(0xffffff, 0.45, 0.1)
      "electronics.pcbBoard" -> Triple(0x15803d, 0.55, 0.15)
      "electronics.connector" -> Triple(0xe2e8f0, 0.45, 0.35)
      "electronics.wire" -> Triple(0xef4444, 0.5, 0.1)
      else -> Triple(0x94a3b8, 0.5, 0.1)
    }

  private fun sanitizeComment(s: String): String {
    val sb = StringBuilder(s.length)
    for (ch in s) {
      if (ch.code < 0x20 || ch == '\u2028' || ch == '\u2029') sb.append(' ')
      else sb.append(ch)
    }
    return sb.toString().replace("</", "<\\/")
  }

  private fun validateTransform(raw: Any): String? {
    val tr = MiniJson.asMap(raw) ?: return "transform must be an object"
    for (key in listOf("position", "rotation", "scale")) {
      val v = tr[key] ?: continue
      val arr = MiniJson.asList(v)
      if (arr == null || arr.size != 3 || arr.any { it !is Number || !it.toDouble().isFinite() }) {
        return "transform.$key must be finite [x, y, z]"
      }
    }
    return null
  }

  private fun validateMaterial(raw: Any): String? {
    val m = MiniJson.asMap(raw) ?: return "material must be an object"
    val c = m["color"]
    if (c != null) {
      val okNum = c is Number && c.toDouble().isFinite()
      val okStr = c is String && c.length <= 64
      if (!okNum && !okStr) return "material.color must be a finite number or color string"
    }
    for (key in listOf("roughness", "metalness")) {
      val v = m[key] ?: continue
      val n = (v as? Number)?.toDouble()
      if (n == null || !n.isFinite() || n < 0.0 || n > 1.0) {
        return "material.$key must be a finite number in [0, 1]"
      }
    }
    return null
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
      } else if (f.kind == "boolean") {
        if (rawVal !is Boolean) return null to "Property \"${f.name}\" must be boolean"
        out[f.name] = rawVal
      } else if (f.kind == "vec3") {
        val arr = MiniJson.asList(rawVal)
        if (arr == null || arr.size != 3 || arr.any { it !is Number || !it.toDouble().isFinite() }) {
          return null to "Property \"${f.name}\" must be finite [x, y, z]"
        }
        out[f.name] = arr.map { (it as Number).toDouble() }
      } else if (f.kind == "string" || f.kind == "enum") {
        if (rawVal !is String) return null to "Property \"${f.name}\" must be a string"
        val allowedVals = enumValuesFor(def.type, f.name)
        if (allowedVals != null && !allowedVals.contains(rawVal)) {
          return null to "Property \"${f.name}\" value \"$rawVal\" not in allowed enum $allowedVals"
        }
        out[f.name] = rawVal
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

  private fun extractDatasetAtomIds(ds: Map<String, Any?>): List<String> {
    val dataset = MiniJson.asMap(ds["dataset"])
    val atoms = dataset?.let { MiniJson.asList(it["atoms"]) }
    if (atoms != null && atoms.isNotEmpty()) {
      return atoms.mapIndexed { idx, item ->
        val a = MiniJson.asMap(item) ?: emptyMap()
        val id = a["id"] as? String
        if (id != null && id.trim().isNotEmpty()) {
          id
        } else {
          val ch = a["chain"] as? String ?: "A"
          val rn = a["resName"] as? String ?: "MOL"
          val rs = (a["resSeq"] as? Number)?.toInt() ?: 1
          val an = (a["atomName"] as? String) ?: "${a["element"] as? String ?: "C"}${idx + 1}"
          "$ch:$rn$rs:$an"
        }
      }
    }
    val props = MiniJson.asMap(ds["props"])
    val preset = props?.get("preset") as? String ?: "ethanol"
    val sid = props?.get("structureId") as? String ?: (ds["id"] as? String ?: "MOL-1")
    val counts = mapOf(
      "water" to 3,
      "co2" to 3,
      "ammonia" to 4,
      "methane" to 5,
      "ethene" to 6,
      "benzene" to 12,
      "ethanol" to 9,
      "cyclohexane" to 18,
      "caffeine" to 24,
    )
    val count = counts[preset] ?: 9
    return (1..count).map { "$sid:$preset:A$it" }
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
