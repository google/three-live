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

/** Named bundle of pluggable Layer 4 or third-party semantic node types. */
data class SemanticDomainPack(
  val name: String,
  val types: List<SemanticSceneDocument.TypeDefinition>,
)

/**
 * Phase N4 Semantic Scene Document on Android (pure Kotlin using [MiniJson], zero `org.json`).
 *
 * Implements the shared JSON host API (`get`, `find`, `describeType`, `listTypes`,
 * `apply`, `undo`, `redo`, `serialize`, `load`, `toScript`) with atomic transactions,
 * stale-revision conflict rejection, acyclic relationship validation, bounded undo/redo,
 * per-document isolation, and full-rebuild script generation.
 */
class SemanticSceneDocument
@JvmOverloads
constructor(
  private var documentId: String = "doc_default",
  includeRegisteredDomainPacks: Boolean = true,
  domainPacks: List<SemanticDomainPack> = emptyList(),
) {

  companion object {
    const val MAX_UNDO_DEPTH = 32
    const val MAX_NODES = 1024
    const val MAX_DOMAIN_PACKS = 64
    const val MAX_DOMAIN_PACK_NAME_LENGTH = 128

    private val packLock = Any()
    private val globalPacks = mutableListOf<SemanticDomainPack>()

    private fun trimIdentifier(raw: String): String =
      raw.trim { (it.isWhitespace() && it.code !in 0x1C..0x1F) || Character.isSpaceChar(it) || it == '\uFEFF' }

    private fun validateIdentifier(raw: String, label: String): String {
      require(raw.indexOf('\u0000') < 0) { "$label must not contain NUL bytes" }
      val trimmed = trimIdentifier(raw)
      val cp = trimmed.codePointCount(0, trimmed.length)
      require(trimmed.isNotEmpty() && cp <= MAX_DOMAIN_PACK_NAME_LENGTH) {
        "$label must be 1..$MAX_DOMAIN_PACK_NAME_LENGTH characters"
      }
      return trimmed
    }

    private fun copyTypeDef(t: TypeDefinition, typeName: String): TypeDefinition =
      t.copy(
        type = typeName,
        fields = t.fields.map { f -> f.copy(enumValues = f.enumValues?.toList()) },
      )

    private fun normalizePack(pack: SemanticDomainPack): SemanticDomainPack {
      val name = validateIdentifier(pack.name, "SemanticDomainPack.name")
      val seen = mutableSetOf<String>()
      val types =
        pack.types.map { t ->
          val tn = validateIdentifier(t.type, "TypeDefinition.type")
          require(seen.add(tn)) { "SemanticDomainPack '$name': duplicate semantic type '$tn'" }
          copyTypeDef(t, tn)
        }
      return SemanticDomainPack(name = name, types = types)
    }

    /**
     * Atomically validates and registers (or replaces by [SemanticDomainPack.name]) a batch of
     * pluggable semantic domain packs globally. Either all packs are registered or none are.
     */
    @JvmStatic
    fun registerDomainPacks(packs: List<SemanticDomainPack>) {
      val normalized = packs.map { normalizePack(it) }
      synchronized(packLock) {
        val newNames = mutableSetOf<String>()
        for (p in normalized) {
          if (globalPacks.none { it.name == p.name }) newNames.add(p.name)
        }
        require(globalPacks.size + newNames.size <= MAX_DOMAIN_PACKS) {
          "Cannot register ${newNames.size} new semantic domain pack(s): limit of $MAX_DOMAIN_PACKS packs exceeded (currently ${globalPacks.size})"
        }
        for (norm in normalized) {
          val idx = globalPacks.indexOfFirst { it.name == norm.name }
          if (idx >= 0) {
            globalPacks[idx] = norm
          } else {
            globalPacks.add(norm)
          }
        }
      }
    }

    /**
     * Registers (or replaces by [SemanticDomainPack.name]) a pluggable semantic domain pack
     * globally so subsequent [SemanticSceneDocument] instances include it automatically.
     */
    @JvmStatic
    @JvmName("registerGlobalDomainPack")
    fun registerDomainPack(pack: SemanticDomainPack) {
      registerDomainPacks(listOf(pack))
    }

    /** Removes a globally registered semantic domain pack by [name]. */
    @JvmStatic
    fun unregisterDomainPack(name: String): Boolean {
      val trimmed = trimIdentifier(name)
      if (trimmed.isEmpty()) return false
      return synchronized(packLock) { globalPacks.removeAll { it.name == trimmed } }
    }

    /** Clears all globally registered semantic domain packs. */
    @JvmStatic
    fun clearDomainPacks() {
      synchronized(packLock) { globalPacks.clear() }
    }

    /** Names of all globally registered semantic domain packs in registration order. */
    @JvmStatic
    fun getRegisteredDomainPackNames(): List<String> =
      synchronized(packLock) { globalPacks.map { it.name } }

    /** Creates a pure Layer 3 document with only core types (ignores global domain packs). */
    @JvmStatic
    @JvmOverloads
    fun core(documentId: String = "doc_default"): SemanticSceneDocument =
      SemanticSceneDocument(documentId = documentId, includeRegisteredDomainPacks = false)
  }

  data class DefaultMaterial
  @JvmOverloads
  constructor(
    val color: Int = 0x94a3b8,
    val roughness: Double = 0.5,
    val metalness: Double = 0.1,
  )

  class ScriptEmitContext(
    val id: String,
    val node: Map<String, Any?>,
    val props: Map<String, Any?>,
    val varName: String,
    val nodes: Map<String, Map<String, Any?>>,
    val vars: Map<String, String>,
    val color: String,
    val roughness: Double,
    val metalness: Double,
  )

  data class FieldSchema
  @JvmOverloads
  constructor(
    val name: String,
    val kind: String,
    val defaultValue: Any,
    val min: Double? = null,
    val max: Double? = null,
    val unit: String? = null,
    val enumValues: List<String>? = null,
  )

  data class TypeDefinition
  @JvmOverloads
  constructor(
    val type: String,
    val typeVersion: Int,
    val description: String,
    val fields: List<FieldSchema>,
    val defaultMaterial: DefaultMaterial = DefaultMaterial(),
    val endpointRouted: Boolean = false,
    val emitScript: ((ScriptEmitContext) -> List<String>)? = null,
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
        emitScript = { ctx ->
          val w = (ctx.props["width"] as? Number)?.toDouble() ?: 1.0
          val h = (ctx.props["height"] as? Number)?.toDouble() ?: 1.0
          val d = (ctx.props["depth"] as? Number)?.toDouble() ?: 1.0
          listOf(
            "const ${ctx.varName} = new THREE.Mesh(new THREE.BoxGeometry($w, $h, $d), new THREE.MeshStandardMaterial({color: ${ctx.color}, roughness: ${ctx.roughness}, metalness: ${ctx.metalness}}));"
          )
        },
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
        emitScript = { ctx ->
          val rt = (ctx.props["radiusTop"] as? Number)?.toDouble() ?: 0.5
          val rb = (ctx.props["radiusBottom"] as? Number)?.toDouble() ?: 0.5
          val h = (ctx.props["height"] as? Number)?.toDouble() ?: 1.0
          val segs = (ctx.props["radialSegments"] as? Number)?.toInt() ?: 24
          listOf(
            "const ${ctx.varName} = new THREE.Mesh(new THREE.CylinderGeometry($rt, $rb, $h, $segs), new THREE.MeshStandardMaterial({color: ${ctx.color}, roughness: ${ctx.roughness}, metalness: ${ctx.metalness}}));"
          )
        },
      )
    )
    registerType(
      TypeDefinition(
        type = "core.group",
        typeVersion = 1,
        description = "Semantic grouping node",
        fields = emptyList(),
        emitScript = { ctx -> listOf("const ${ctx.varName} = new THREE.Group();") },
      )
    )
    if (includeRegisteredDomainPacks) {
      val snapshot = synchronized(packLock) { globalPacks.toList() }
      for (pack in snapshot) {
        for (def in pack.types) registry[def.type] = def
      }
    }
    for (pack in domainPacks) {
      registerDomainPack(pack)
    }
  }

  /** Registers (or replaces) a semantic node type definition on this document instance. */
  fun registerType(def: TypeDefinition) {
    val tn = validateIdentifier(def.type, "TypeDefinition.type")
    registry[tn] = copyTypeDef(def, tn)
  }

  /** Unregisters a node type definition from this document. Returns `true` if removed. */
  fun unregisterType(typeName: String): Boolean {
    val trimmed = trimIdentifier(typeName)
    if (trimmed.isEmpty()) return false
    return registry.remove(trimmed) != null
  }

  /** Atomically validates and registers all type definitions in [pack] on this document. */
  fun registerDomainPack(pack: SemanticDomainPack) {
    val norm = normalizePack(pack)
    for (def in norm.types) registry[def.type] = def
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
            val isEnum = f.kind == "enum" || (f.kind == "string" && !f.enumValues.isNullOrEmpty())
            linkedMapOf<String, Any?>(
              "name" to f.name,
              "kind" to if (isEnum) "enum" else f.kind,
              "default" to f.defaultValue,
            ).apply {
              f.min?.let { put("min", it) }
              f.max?.let { put("max", it) }
              f.unit?.let { put("unit", it) }
              if (isEnum) put("values", f.enumValues ?: emptyList<String>())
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
      val def = registry[ty]
      val dm = def?.defaultMaterial ?: DefaultMaterial()
      val (defCol, defRough, defMetal) = Triple(dm.color, dm.roughness, dm.metalness)
      val color = when (val c = mat["color"]) {
        is String -> MiniJson.stringify(c)
        is Number -> c.toInt().toString()
        else -> defCol.toString()
      }
      val rough = (mat["roughness"] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: defRough
      val metal = (mat["metalness"] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: defMetal

      val emitter = def?.emitScript
      if (emitter != null) {
        lines.addAll(
          emitter(
            ScriptEmitContext(
              id = id,
              node = n,
              props = props,
              varName = v,
              nodes = nodes,
              vars = vars,
              color = color,
              roughness = rough,
              metalness = metal,
            )
          )
        )
      } else {
        lines.add("const $v = new THREE.Group();")
      }
      val qId = MiniJson.stringify(id)
      val qTy = MiniJson.stringify(ty)
      val layerPart = (n["layer"] as? String)?.let { ", \"layer\": ${MiniJson.stringify(it)}" } ?: ""
      lines.add("$v.name = $qId;")
      lines.add("$v.userData = Object.assign($v.userData || {}, {\"semanticId\": $qId, \"semanticType\": $qTy$layerPart});")
      val isEndpointRouted = def?.endpointRouted == true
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
        val allowedVals = f.enumValues ?: emptyList()
        if ((f.kind == "enum" || allowedVals.isNotEmpty()) && !allowedVals.contains(rawVal)) {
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
