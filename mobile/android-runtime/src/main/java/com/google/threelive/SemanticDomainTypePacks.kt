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

import com.google.threelive.SemanticSceneDocument.DefaultMaterial
import com.google.threelive.SemanticSceneDocument.FieldSchema
import com.google.threelive.SemanticSceneDocument.TypeDefinition

/**
 * Layer 4 pluggable semantic domain-type packs for the first-party parametric kits (`mechanical`,
 * `architecture`, `interior`, `industrial`, `science`, `landscape`, `furniture`).
 *
 * Kept separate from [SemanticSceneDocument] (Layer 3) so core semantic document storage,
 * transactions, and script generation have zero static dependency on domain kits.
 */
object SemanticDomainTypePacks {
  private val PIPE_SIZES = listOf("DN25", "DN40", "DN50", "DN80", "DN100", "DN150", "DN200")

  /** Mechanical domain kit semantic pack (`mechanical.spurGear`). */
  @JvmField
  val mechanical: SemanticDomainPack =
    SemanticDomainPack(
      name = "mechanical",
      types = listOf(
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
        defaultMaterial = DefaultMaterial(),
        endpointRouted = false,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val props = ctx.props
        val v = ctx.varName
        val color = ctx.color
        val rough = ctx.roughness
        val metal = ctx.metalness
          val teeth = (props["teeth"] as? Number)?.toInt() ?: 20
          val mod = (props["module"] as? Number)?.toDouble() ?: 0.006
          val fw = (props["faceWidth"] as? Number)?.toDouble() ?: 0.02
          val br = (props["boreRadius"] as? Number)?.toDouble() ?: 0.01
          lines.add("const $v = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({teeth: $teeth, module: $mod, faceWidth: $fw, boreRadius: $br}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        lines
      },
      ),
      ),
    )

  /** Architecture domain kit semantic pack (`architecture.wall`, `architecture.window`). */
  @JvmField
  val architecture: SemanticDomainPack =
    SemanticDomainPack(
      name = "architecture",
      types = listOf(
      TypeDefinition(
        type = "architecture.wall",
        typeVersion = 1,
        description = "Parametric wall hosting openings via hostedBy",
        fields = listOf(
          FieldSchema("length", "number", 4.0, 0.3, 50.0, "m"),
          FieldSchema("height", "number", 2.8, 0.5, 15.0, "m"),
          FieldSchema("thickness", "number", 0.2, 0.05, 1.5, "m"),
        ),
        defaultMaterial = DefaultMaterial(0xe8e4dc, 0.8, 0.0),
        endpointRouted = false,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val id = ctx.id
        val props = ctx.props
        val v = ctx.varName
        val nodes = ctx.nodes
        val color = ctx.color
        val rough = ctx.roughness
        val metal = ctx.metalness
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
        lines
      },
      ),
      TypeDefinition(
        type = "architecture.window",
        typeVersion = 1,
        description = "Parametric window hosted by architecture.wall",
        fields = listOf(
          FieldSchema("width", "number", 1.2192, 0.3, 6.0, "m"),
          FieldSchema("height", "number", 1.2192, 0.3, 4.0, "m"),
          FieldSchema("sillHeight", "number", 0.9, 0.0, 4.0, "m"),
          FieldSchema("offsetX", "number", 0.0, -25.0, 25.0, "m"),
          FieldSchema("style", "string", "arched", null, null, null, enumValues = listOf("fixed", "casement", "double-hung", "arched")),
          FieldSchema("arch", "string", "semicircular", null, null, null, enumValues = listOf("none", "semicircular", "segmental", "pointed")),
        ),
        defaultMaterial = DefaultMaterial(0xf8fafc, 0.4, 0.1),
        endpointRouted = false,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val n = ctx.node
        val props = ctx.props
        val v = ctx.varName
        val color = ctx.color
        val rough = ctx.roughness
        val metal = ctx.metalness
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
        lines
      },
      ),
      ),
    )

  /** Interior domain kit semantic pack (`interior.cabinet`). */
  @JvmField
  val interior: SemanticDomainPack =
    SemanticDomainPack(
      name = "interior",
      types = listOf(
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
        defaultMaterial = DefaultMaterial(0xb68b5e, 0.6, 0.05),
        endpointRouted = false,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val props = ctx.props
        val v = ctx.varName
        val color = ctx.color
        val rough = ctx.roughness
        val metal = ctx.metalness
          val w = (props["width"] as? Number)?.toDouble() ?: 0.8
          val h = (props["height"] as? Number)?.toDouble() ?: 0.9
          val d = (props["depth"] as? Number)?.toDouble() ?: 0.6
          val doors = (props["doors"] as? Number)?.toInt() ?: 2
          val drawers = (props["drawers"] as? Number)?.toInt() ?: 1
          lines.add("const $v = new THREE.Mesh(new THREE.Interior.CabinetGeometry({width: $w, height: $h, depth: $d, doors: $doors, drawers: $drawers}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        lines
      },
      ),
      ),
    )

  /** Industrial domain kit semantic pack (`industrial.pump`, `valve`, `pipeRun`, `conveyor`). */
  @JvmField
  val industrial: SemanticDomainPack =
    SemanticDomainPack(
      name = "industrial",
      types = listOf(
      TypeDefinition(
        type = "industrial.pump",
        typeVersion = 1,
        description = "Parametric centrifugal process pump",
        fields = listOf(
          FieldSchema("suctionSize", "string", "DN80", enumValues = PIPE_SIZES),
          FieldSchema("dischargeSize", "string", "DN50", enumValues = PIPE_SIZES),
          FieldSchema("motorPowerKw", "number", 7.5, 0.5, 500.0, "kW"),
          FieldSchema("casingRadius", "number", 0.18, 0.05, 1.5, "m"),
        ),
        defaultMaterial = DefaultMaterial(0x2563eb, 0.4, 0.65),
        endpointRouted = false,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val props = ctx.props
        val v = ctx.varName
        val color = ctx.color
        val rough = ctx.roughness
        val metal = ctx.metalness
          val suc = MiniJson.stringify(props["suctionSize"] as? String ?: "DN80")
          val dis = MiniJson.stringify(props["dischargeSize"] as? String ?: "DN50")
          val kw = (props["motorPowerKw"] as? Number)?.toDouble() ?: 7.5
          val cr = (props["casingRadius"] as? Number)?.toDouble() ?: 0.18
          lines.add("const $v = new THREE.Mesh(new THREE.Industrial.CentrifugalPumpGeometry({suctionSize: $suc, dischargeSize: $dis, motorPowerKw: $kw, casingRadius: $cr}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        lines
      },
      ),
      TypeDefinition(
        type = "industrial.valve",
        typeVersion = 1,
        description = "Parametric process isolation/control valve",
        fields = listOf(
          FieldSchema("kind", "string", "butterfly", enumValues = listOf("gate-handwheel", "ball-lever", "butterfly", "pneumatic-control", "check")),
          FieldSchema("size", "string", "DN50", enumValues = PIPE_SIZES),
          FieldSchema("openFraction", "number", 0.5, 0.0, 1.0),
          FieldSchema("includeActuator", "boolean", true),
        ),
        defaultMaterial = DefaultMaterial(0xdc2626, 0.4, 0.6),
        endpointRouted = false,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val props = ctx.props
        val v = ctx.varName
        val color = ctx.color
        val rough = ctx.roughness
        val metal = ctx.metalness
          val kind = MiniJson.stringify(props["kind"] as? String ?: "butterfly")
          val sz = MiniJson.stringify(props["size"] as? String ?: "DN50")
          val of = (props["openFraction"] as? Number)?.toDouble() ?: 0.5
          val act = (props["includeActuator"] as? Boolean) ?: true
          lines.add("const $v = new THREE.Mesh(new THREE.Industrial.ValveGeometry({kind: $kind, size: $sz, openFraction: $of, includeActuator: $act}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        lines
      },
      ),
      TypeDefinition(
        type = "industrial.pipeRun",
        typeVersion = 1,
        description = "Parametric process pipe run whose endpoints follow connected pump/valve frames",
        fields = listOf(
          FieldSchema("size", "string", "DN50", enumValues = PIPE_SIZES),
          FieldSchema("startPoint", "vec3", listOf(0.0, 0.4, 0.0), unit = "m"),
          FieldSchema("endPoint", "vec3", listOf(1.5, 0.4, 0.0), unit = "m"),
          FieldSchema("bendRadius", "number", 0.15, 0.02, 2.0, "m"),
          FieldSchema("flangedEnds", "boolean", true),
        ),
        defaultMaterial = DefaultMaterial(0x94a3b8, 0.35, 0.75),
        endpointRouted = true,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val n = ctx.node
        val props = ctx.props
        val v = ctx.varName
        val vars = ctx.vars
        val color = ctx.color
        val rough = ctx.roughness
        val metal = ctx.metalness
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
        lines
      },
      ),
      TypeDefinition(
        type = "industrial.conveyor",
        typeVersion = 1,
        description = "Parametric roller or belt conveyor",
        fields = listOf(
          FieldSchema("kind", "string", "belt", enumValues = listOf("roller", "belt")),
          FieldSchema("length", "number", 3.0, 0.5, 30.0, "m"),
          FieldSchema("width", "number", 0.6, 0.15, 3.0, "m"),
          FieldSchema("height", "number", 0.82, 0.2, 3.0, "m"),
          FieldSchema("sideGuides", "boolean", true),
        ),
        defaultMaterial = DefaultMaterial(0x475569, 0.45, 0.6),
        endpointRouted = false,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val props = ctx.props
        val v = ctx.varName
        val color = ctx.color
        val rough = ctx.roughness
        val metal = ctx.metalness
          val kind = MiniJson.stringify(props["kind"] as? String ?: "belt")
          val len = (props["length"] as? Number)?.toDouble() ?: 3.0
          val w = (props["width"] as? Number)?.toDouble() ?: 0.6
          val h = (props["height"] as? Number)?.toDouble() ?: 0.82
          val sg = (props["sideGuides"] as? Boolean) ?: true
          lines.add("const $v = new THREE.Mesh(new THREE.Industrial.ConveyorGeometry({kind: $kind, length: $len, width: $w, height: $h, sideGuides: $sg}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));")
        lines
      },
      ),
      ),
    )

  /** Science domain kit semantic pack (`science.moleculeDataset`, `representation`, `scalarField`). */
  @JvmField
  val science: SemanticDomainPack =
    SemanticDomainPack(
      name = "science",
      types = listOf(
      TypeDefinition(
        type = "science.moleculeDataset",
        typeVersion = 1,
        description = "Molecular dataset anchor holding stable atom IDs shared across representations",
        fields = listOf(
          FieldSchema("preset", "string", "ethanol", enumValues = listOf("water", "methane", "ammonia", "co2", "ethene", "benzene", "ethanol", "cyclohexane", "caffeine")),
          FieldSchema("structureId", "string", "MOL-1"),
          FieldSchema("scale", "number", 0.1, 0.005, 5.0),
        ),
        defaultMaterial = DefaultMaterial(),
        endpointRouted = false,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val n = ctx.node
        val props = ctx.props
        val v = ctx.varName
          val atomIds = extractDatasetAtomIds(n)
          val ud = linkedMapOf<String, Any?>(
            "structureId" to (props["structureId"] as? String ?: "MOL-1"),
            "preset" to (props["preset"] as? String ?: "ethanol"),
            "atomIds" to atomIds,
          )
          lines.add("const $v = new THREE.Group();")
          lines.add("$v.userData = ${MiniJson.stringify(ud)};")
        lines
      },
      ),
      TypeDefinition(
        type = "science.representation",
        typeVersion = 1,
        description = "Switchable molecular representation preserving atom IDs",
        fields = listOf(
          FieldSchema("style", "string", "ball-and-stick", enumValues = listOf("ball-and-stick", "space-filling", "licorice", "ribbon")),
          FieldSchema("colorScheme", "string", "cpk", enumValues = listOf("cpk", "secondary", "spectrum")),
          FieldSchema("scale", "number", 0.1, 0.005, 5.0),
        ),
        defaultMaterial = DefaultMaterial(0xffffff, 0.38, 0.12),
        endpointRouted = false,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val id = ctx.id
        val n = ctx.node
        val props = ctx.props
        val v = ctx.varName
        val nodes = ctx.nodes
        val color = ctx.color
        val rough = ctx.roughness
        val metal = ctx.metalness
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
            if (dsObj != null && atoms != null && atoms.isNotEmpty()) {
              molOpts["atoms"] = atoms
              dsObj["bonds"]?.let { molOpts["bonds"] = it }
            } else {
              val dsProps = dsNode?.let { MiniJson.asMap(it["props"]) }
              molOpts["preset"] = (dsProps?.get("preset") as? String) ?: "ethanol"
            }
            lines.add("const ${v}_mat = new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal});")
            lines.add("const $v = THREE.Science.createMoleculeGroup(${MiniJson.stringify(molOpts)}, {atom: ${v}_mat, bond: ${v}_mat});")
            lines.add("$v.userData = Object.assign($v.userData || {}, ${MiniJson.stringify(metaObj)});")
          }
        lines
      },
      ),
      TypeDefinition(
        type = "science.scalarField",
        typeVersion = 1,
        description = "Parametric 3D scalar isosurface field",
        fields = listOf(
          FieldSchema("preset", "string", "gyroid", enumValues = listOf("gyroid", "schwarz-p", "schwarz-d", "pi-orbital", "sp3-hybrid", "dipole-potential")),
          FieldSchema("isoLevel", "number", 0.0, -10.0, 10.0),
          FieldSchema("resolution", "integer", 14, 8.0, 48.0),
          FieldSchema("bounds", "number", 1.0, 0.1, 20.0, "m"),
          FieldSchema("colormap", "string", "viridis", enumValues = listOf("viridis", "plasma", "turbo", "coolwarm", "plddt", "spectrum")),
          FieldSchema("unit", "string", ""),
        ),
        defaultMaterial = DefaultMaterial(0xffffff, 0.45, 0.1),
        endpointRouted = false,
        emitScript = { ctx ->
        val lines = mutableListOf<String>()
        val props = ctx.props
        val v = ctx.varName
        val color = ctx.color
        val rough = ctx.roughness
        val metal = ctx.metalness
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
        lines
      },
      ),
      ),
    )

  /** Landscape domain kit semantic pack (`landscape.tree`, `landscape.plantPatch`, `landscape.terrain`). */
  @JvmField
  val landscape: SemanticDomainPack =
    SemanticDomainPack(
      name = "landscape",
      types = listOf(
        TypeDefinition(
          type = "landscape.tree",
          typeVersion = 1,
          description = "Parametric seeded tree with instanced foliage (THREE.Landscape.createTree)",
          fields = listOf(
            FieldSchema(
              "habit",
              "string",
              "spreading",
              enumValues = listOf("spreading", "oval", "columnar", "conifer", "multi-stem", "palm"),
            ),
            FieldSchema("height", "number", 8.0, 0.8, 40.0, "m"),
            FieldSchema("spread", "number", 7.0, 0.3, 40.0, "m"),
            FieldSchema("trunkDiameter", "number", 0.45, 0.03, 3.0, "m"),
            FieldSchema("seed", "integer", 1, 1.0, 1000000.0, null),
            FieldSchema("detail", "string", "medium", enumValues = listOf("low", "medium", "high")),
            FieldSchema("foliage", "boolean", true),
          ),
          defaultMaterial = DefaultMaterial(0x496d38, 0.78, 0.0),
          endpointRouted = false,
          emitScript = { ctx ->
            val props = ctx.props
            val v = ctx.varName
            val opts = linkedMapOf<String, Any?>(
              "habit" to (props["habit"] as? String ?: "spreading"),
              "height" to ((props["height"] as? Number)?.toDouble() ?: 8.0),
              "spread" to ((props["spread"] as? Number)?.toDouble() ?: 7.0),
              "trunkDiameter" to ((props["trunkDiameter"] as? Number)?.toDouble() ?: 0.45),
              "seed" to ((props["seed"] as? Number)?.toInt() ?: 1),
              "detail" to (props["detail"] as? String ?: "medium"),
              "foliage" to ((props["foliage"] as? Boolean) ?: true),
            )
            listOf("const $v = THREE.Landscape.createTree(${MiniJson.stringify(opts)});")
          },
        ),
        TypeDefinition(
          type = "landscape.plantPatch",
          typeVersion = 1,
          description = "Parametric instanced plant patch (THREE.Landscape.createPlantPatch)",
          fields = listOf(
            FieldSchema(
              "kind",
              "string",
              "shrub",
              enumValues = listOf("shrub", "grass", "fern", "groundcover"),
            ),
            FieldSchema("radius", "number", 1.5, 0.15, 50.0, "m"),
            FieldSchema("height", "number", 0.85, 0.03, 6.0, "m"),
            FieldSchema("spread", "number", 1.0, 0.05, 6.0, "m"),
            FieldSchema("count", "integer", 8, 1.0, 1024.0, null),
            FieldSchema("seed", "integer", 1, 1.0, 1000000.0, null),
            FieldSchema("detail", "string", "medium", enumValues = listOf("low", "medium", "high")),
          ),
          defaultMaterial = DefaultMaterial(0x47733a, 0.8, 0.0),
          endpointRouted = false,
          emitScript = { ctx ->
            val props = ctx.props
            val v = ctx.varName
            val opts = linkedMapOf<String, Any?>(
              "kind" to (props["kind"] as? String ?: "shrub"),
              "radius" to ((props["radius"] as? Number)?.toDouble() ?: 1.5),
              "height" to ((props["height"] as? Number)?.toDouble() ?: 0.85),
              "spread" to ((props["spread"] as? Number)?.toDouble() ?: 1.0),
              "count" to ((props["count"] as? Number)?.toInt() ?: 8),
              "seed" to ((props["seed"] as? Number)?.toInt() ?: 1),
              "detail" to (props["detail"] as? String ?: "medium"),
            )
            listOf("const $v = THREE.Landscape.createPlantPatch(${MiniJson.stringify(opts)});")
          },
        ),
        TypeDefinition(
          type = "landscape.terrain",
          typeVersion = 1,
          description = "Parametric walkable terrain heightfield (THREE.Landscape.TerrainGeometry)",
          fields = listOf(
            FieldSchema("width", "number", 20.0, 0.5, 500.0, "m"),
            FieldSchema("depth", "number", 20.0, 0.5, 500.0, "m"),
            FieldSchema("segmentsX", "integer", 24, 1.0, 128.0, null),
            FieldSchema("segmentsZ", "integer", 24, 1.0, 128.0, null),
            FieldSchema("skirtDepth", "number", 0.6, 0.0, 50.0, "m"),
            FieldSchema("uvScale", "number", 2.0, 0.05, 100.0, "m"),
            FieldSchema("detail", "string", "medium", enumValues = listOf("low", "medium", "high")),
          ),
          defaultMaterial = DefaultMaterial(0x5c7a3e, 0.92, 0.0),
          endpointRouted = false,
          emitScript = { ctx ->
            val props = ctx.props
            val v = ctx.varName
            val color = ctx.color
            val rough = ctx.roughness
            val metal = ctx.metalness
            val opts = linkedMapOf<String, Any?>(
              "width" to ((props["width"] as? Number)?.toDouble() ?: 20.0),
              "depth" to ((props["depth"] as? Number)?.toDouble() ?: 20.0),
              "segmentsX" to ((props["segmentsX"] as? Number)?.toInt() ?: 24),
              "segmentsZ" to ((props["segmentsZ"] as? Number)?.toInt() ?: 24),
              "skirtDepth" to ((props["skirtDepth"] as? Number)?.toDouble() ?: 0.6),
              "uvScale" to ((props["uvScale"] as? Number)?.toDouble() ?: 2.0),
              "detail" to (props["detail"] as? String ?: "medium"),
            )
            listOf(
              "const $v = new THREE.Mesh(new THREE.Landscape.TerrainGeometry(${MiniJson.stringify(opts)}), new THREE.MeshStandardMaterial({color: $color, roughness: $rough, metalness: $metal}));"
            )
          },
        ),
      ),
    )

  /** Furniture domain kit semantic pack (12 `furniture.*` types). */
  @JvmField
  val furniture: SemanticDomainPack = run {
    val detailEnum = listOf("low", "medium", "high")
    val caseBases = listOf("legs", "tapered-legs", "sled", "plinth", "floating")
    val caseFronts = listOf("slab", "shaker", "fluted", "slatted", "glass", "recessed-pull")
    val caseHw = listOf("none", "knob", "bar", "edge", "recessed")

    fun meshType(
      type: String,
      ctor: String,
      description: String,
      defaultMat: DefaultMaterial,
      fields: List<FieldSchema>,
      buildOpts: (Map<String, Any?>) -> LinkedHashMap<String, Any?>,
    ): TypeDefinition =
      TypeDefinition(
        type = type,
        typeVersion = 1,
        description = description,
        fields = fields,
        defaultMaterial = defaultMat,
        endpointRouted = false,
        emitScript = { ctx ->
          val v = ctx.varName
          val opts = buildOpts(ctx.props)
          listOf(
            "const ${v}_g = new THREE.Furniture.$ctor(${MiniJson.stringify(opts)});",
            "const $v = new THREE.Mesh(${v}_g, THREE.Furniture.materials(${v}_g));",
          )
        },
      )

    SemanticDomainPack(
      name = "furniture",
      types = listOf(
        meshType(
          "furniture.sofa", "SofaGeometry",
          "Parametric sofa / sectional / daybed (THREE.Furniture.SofaGeometry)",
          DefaultMaterial(0xd8d1c4, 0.90, 0.0),
          listOf(
            FieldSchema("seats", "integer", 3, 1.0, 4.0),
            FieldSchema("width", "number", 2.18, 0.72, 4.2, "m"),
            FieldSchema("depth", "number", 0.92, 0.65, 1.35, "m"),
            FieldSchema("height", "number", 0.82, 0.55, 1.15, "m"),
            FieldSchema("shape", "string", "straight", enumValues = listOf("straight", "l-left", "l-right", "daybed")),
            FieldSchema("arms", "string", "track", enumValues = listOf("track", "rolled", "sloped", "none")),
            FieldSchema("back", "string", "cushioned", enumValues = listOf("cushioned", "tight", "tufted", "low")),
            FieldSchema("legs", "string", "tapered", enumValues = listOf("tapered", "straight", "sled", "plinth")),
            FieldSchema("throwPillows", "integer", 2, 0.0, 4.0),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "seats" to ((p["seats"] as? Number)?.toInt() ?: 3),
            "width" to ((p["width"] as? Number)?.toDouble() ?: 2.18),
            "depth" to ((p["depth"] as? Number)?.toDouble() ?: 0.92),
            "height" to ((p["height"] as? Number)?.toDouble() ?: 0.82),
            "shape" to (p["shape"] as? String ?: "straight"),
            "arms" to (p["arms"] as? String ?: "track"),
            "back" to (p["back"] as? String ?: "cushioned"),
            "legs" to (p["legs"] as? String ?: "tapered"),
            "throwPillows" to ((p["throwPillows"] as? Number)?.toInt() ?: 2),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        meshType(
          "furniture.loungeChair", "LoungeChairGeometry",
          "Parametric armchair, accent lounge chair, or chaise lounger (THREE.Furniture.LoungeChairGeometry)",
          DefaultMaterial(0xd8d1c4, 0.88, 0.0),
          listOf(
            FieldSchema("type", "string", "armchair", enumValues = listOf("armchair", "accent", "chaise")),
            FieldSchema("width", "number", 0.84, 0.58, 1.25, "m"),
            FieldSchema("depth", "number", 0.86, 0.65, 2.35, "m"),
            FieldSchema("height", "number", 0.82, 0.55, 1.12, "m"),
            FieldSchema("arms", "string", "track", enumValues = listOf("track", "wood-open", "sloped", "none")),
            FieldSchema("legs", "string", "tapered", enumValues = listOf("tapered", "straight", "sled", "swivel")),
            FieldSchema("reclineDeg", "number", 14.0, 6.0, 65.0, "deg"),
            FieldSchema("ottoman", "boolean", false),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "type" to (p["type"] as? String ?: "armchair"),
            "width" to ((p["width"] as? Number)?.toDouble() ?: 0.84),
            "depth" to ((p["depth"] as? Number)?.toDouble() ?: 0.86),
            "height" to ((p["height"] as? Number)?.toDouble() ?: 0.82),
            "arms" to (p["arms"] as? String ?: "track"),
            "legs" to (p["legs"] as? String ?: "tapered"),
            "reclineDeg" to ((p["reclineDeg"] as? Number)?.toDouble() ?: 14.0),
            "ottoman" to ((p["ottoman"] as? Boolean) ?: false),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        meshType(
          "furniture.bed", "BedGeometry",
          "Parametric bed with platform/panel/upholstered/canopy frame and bedding (THREE.Furniture.BedGeometry)",
          DefaultMaterial(0xebe8e1, 0.92, 0.0),
          listOf(
            FieldSchema("size", "string", "queen", enumValues = listOf("twin", "full", "queen", "king", "cal-king")),
            FieldSchema("frame", "string", "platform", enumValues = listOf("platform", "panel", "upholstered", "canopy")),
            FieldSchema("headboard", "string", "panel", enumValues = listOf("panel", "upholstered", "slatted", "tufted", "wingback", "none")),
            FieldSchema("legs", "string", "recessed", enumValues = listOf("recessed", "tapered", "straight", "plinth")),
            FieldSchema("headboardHeight", "number", 1.12, 0.65, 2.4, "m"),
            FieldSchema("footboard", "boolean", false),
            FieldSchema("bedding", "boolean", true),
            FieldSchema("pillows", "integer", 2, 0.0, 4.0),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "size" to (p["size"] as? String ?: "queen"),
            "frame" to (p["frame"] as? String ?: "platform"),
            "headboard" to (p["headboard"] as? String ?: "panel"),
            "legs" to (p["legs"] as? String ?: "recessed"),
            "headboardHeight" to ((p["headboardHeight"] as? Number)?.toDouble() ?: 1.12),
            "footboard" to ((p["footboard"] as? Boolean) ?: false),
            "bedding" to ((p["bedding"] as? Boolean) ?: true),
            "pillows" to ((p["pillows"] as? Number)?.toInt() ?: 2),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        meshType(
          "furniture.nightstand", "NightstandGeometry",
          "Parametric bedside table / nightstand with top anchor frame (THREE.Furniture.NightstandGeometry)",
          DefaultMaterial(0xc8ae88, 0.54, 0.0),
          listOf(
            FieldSchema("width", "number", 0.56, 0.32, 0.95, "m"),
            FieldSchema("depth", "number", 0.44, 0.28, 0.70, "m"),
            FieldSchema("height", "number", 0.56, 0.35, 0.85, "m"),
            FieldSchema("storage", "string", "two-drawer", enumValues = listOf("drawer", "two-drawer", "drawer-shelf", "open-shelf", "door")),
            FieldSchema("base", "string", "tapered-legs", enumValues = caseBases),
            FieldSchema("frontStyle", "string", "slab", enumValues = caseFronts),
            FieldSchema("hardware", "string", "bar", enumValues = caseHw),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "width" to ((p["width"] as? Number)?.toDouble() ?: 0.56),
            "depth" to ((p["depth"] as? Number)?.toDouble() ?: 0.44),
            "height" to ((p["height"] as? Number)?.toDouble() ?: 0.56),
            "storage" to (p["storage"] as? String ?: "two-drawer"),
            "base" to (p["base"] as? String ?: "tapered-legs"),
            "frontStyle" to (p["frontStyle"] as? String ?: "slab"),
            "hardware" to (p["hardware"] as? String ?: "bar"),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        meshType(
          "furniture.table", "TableGeometry",
          "Parametric dining, coffee, side, or console table (THREE.Furniture.TableGeometry)",
          DefaultMaterial(0x7a573e, 0.48, 0.0),
          listOf(
            FieldSchema("width", "number", 1.80, 0.30, 4.20, "m"),
            FieldSchema("depth", "number", 0.95, 0.25, 2.20, "m"),
            FieldSchema("height", "number", 0.75, 0.26, 1.15, "m"),
            FieldSchema("topShape", "string", "rectangle", enumValues = listOf("rectangle", "round", "oval", "racetrack")),
            FieldSchema("base", "string", "four-leg", enumValues = listOf("four-leg", "tapered-leg", "pedestal", "double-pedestal", "trestle", "sled", "drum")),
            FieldSchema("apron", "boolean", true),
            FieldSchema("lowerShelf", "boolean", false),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "width" to ((p["width"] as? Number)?.toDouble() ?: 1.80),
            "depth" to ((p["depth"] as? Number)?.toDouble() ?: 0.95),
            "height" to ((p["height"] as? Number)?.toDouble() ?: 0.75),
            "topShape" to (p["topShape"] as? String ?: "rectangle"),
            "base" to (p["base"] as? String ?: "four-leg"),
            "apron" to ((p["apron"] as? Boolean) ?: true),
            "lowerShelf" to ((p["lowerShelf"] as? Boolean) ?: false),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        meshType(
          "furniture.chair", "ChairGeometry",
          "Parametric dining or swivel/caster desk chair (THREE.Furniture.ChairGeometry)",
          DefaultMaterial(0xc8ae88, 0.56, 0.0),
          listOf(
            FieldSchema("width", "number", 0.48, 0.36, 0.72, "m"),
            FieldSchema("depth", "number", 0.52, 0.38, 0.72, "m"),
            FieldSchema("height", "number", 0.82, 0.62, 1.18, "m"),
            FieldSchema("base", "string", "four-leg", enumValues = listOf("four-leg", "tapered-leg", "cantilever", "sled", "swivel", "caster-5star")),
            FieldSchema("back", "string", "crest", enumValues = listOf("crest", "spindle", "slat", "solid", "wishbone", "mesh")),
            FieldSchema("arms", "string", "none", enumValues = listOf("none", "open", "closed", "t-arm")),
            FieldSchema("seat", "string", "upholstered", enumValues = listOf("upholstered", "wood", "molded")),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "width" to ((p["width"] as? Number)?.toDouble() ?: 0.48),
            "depth" to ((p["depth"] as? Number)?.toDouble() ?: 0.52),
            "height" to ((p["height"] as? Number)?.toDouble() ?: 0.82),
            "base" to (p["base"] as? String ?: "four-leg"),
            "back" to (p["back"] as? String ?: "crest"),
            "arms" to (p["arms"] as? String ?: "none"),
            "seat" to (p["seat"] as? String ?: "upholstered"),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        meshType(
          "furniture.desk", "DeskGeometry",
          "Parametric work desk (panel, four-leg, trestle, pedestal, standing) (THREE.Furniture.DeskGeometry)",
          DefaultMaterial(0x7a573e, 0.50, 0.0),
          listOf(
            FieldSchema("width", "number", 1.50, 0.80, 2.60, "m"),
            FieldSchema("depth", "number", 0.74, 0.48, 1.15, "m"),
            FieldSchema("height", "number", 0.75, 0.64, 1.25, "m"),
            FieldSchema("base", "string", "panel", enumValues = listOf("four-leg", "panel", "trestle", "sled", "pedestal-left", "pedestal-right", "pedestal-both", "standing")),
            FieldSchema("drawers", "integer", 0, 0.0, 3.0),
            FieldSchema("modestyPanel", "boolean", false),
            FieldSchema("returnSide", "string", "none", enumValues = listOf("none", "left", "right")),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "width" to ((p["width"] as? Number)?.toDouble() ?: 1.50),
            "depth" to ((p["depth"] as? Number)?.toDouble() ?: 0.74),
            "height" to ((p["height"] as? Number)?.toDouble() ?: 0.75),
            "base" to (p["base"] as? String ?: "panel"),
            "drawers" to ((p["drawers"] as? Number)?.toInt() ?: 0),
            "modestyPanel" to ((p["modestyPanel"] as? Boolean) ?: false),
            "returnSide" to (p["returnSide"] as? String ?: "none"),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        meshType(
          "furniture.stool", "StoolGeometry",
          "Parametric counter, bar, or low stool (THREE.Furniture.StoolGeometry)",
          DefaultMaterial(0x525964, 0.40, 0.50),
          listOf(
            FieldSchema("height", "number", 0.66, 0.36, 0.90, "m"),
            FieldSchema("base", "string", "pedestal", enumValues = listOf("pedestal", "four-leg", "tapered-leg", "sled")),
            FieldSchema("seatShape", "string", "round", enumValues = listOf("round", "saddle", "square")),
            FieldSchema("back", "string", "low", enumValues = listOf("none", "low", "mid")),
            FieldSchema("footrest", "string", "ring", enumValues = listOf("ring", "rail", "none")),
            FieldSchema("cushion", "boolean", true),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "height" to ((p["height"] as? Number)?.toDouble() ?: 0.66),
            "base" to (p["base"] as? String ?: "pedestal"),
            "seatShape" to (p["seatShape"] as? String ?: "round"),
            "back" to (p["back"] as? String ?: "low"),
            "footrest" to (p["footrest"] as? String ?: "ring"),
            "cushion" to ((p["cushion"] as? Boolean) ?: true),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        meshType(
          "furniture.credenza", "CredenzaGeometry",
          "Parametric credenza / sideboard / media console (THREE.Furniture.CredenzaGeometry)",
          DefaultMaterial(0xc8ae88, 0.54, 0.0),
          listOf(
            FieldSchema("width", "number", 1.80, 0.90, 3.20, "m"),
            FieldSchema("depth", "number", 0.46, 0.30, 0.68, "m"),
            FieldSchema("height", "number", 0.76, 0.45, 1.05, "m"),
            FieldSchema("bays", "integer", 3, 2.0, 6.0),
            FieldSchema("layout", "string", "doors", enumValues = listOf("doors", "drawers", "doors-center-drawers", "doors-open-shelf")),
            FieldSchema("base", "string", "tapered-legs", enumValues = caseBases),
            FieldSchema("frontStyle", "string", "fluted", enumValues = caseFronts),
            FieldSchema("hardware", "string", "bar", enumValues = caseHw),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "width" to ((p["width"] as? Number)?.toDouble() ?: 1.80),
            "depth" to ((p["depth"] as? Number)?.toDouble() ?: 0.46),
            "height" to ((p["height"] as? Number)?.toDouble() ?: 0.76),
            "bays" to ((p["bays"] as? Number)?.toInt() ?: 3),
            "layout" to (p["layout"] as? String ?: "doors"),
            "base" to (p["base"] as? String ?: "tapered-legs"),
            "frontStyle" to (p["frontStyle"] as? String ?: "fluted"),
            "hardware" to (p["hardware"] as? String ?: "bar"),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        meshType(
          "furniture.rug", "RugGeometry",
          "Parametric grounded walkable area rug (THREE.Furniture.RugGeometry)",
          DefaultMaterial(0x9a8f80, 0.96, 0.0),
          listOf(
            FieldSchema("width", "number", 2.40, 0.50, 8.00, "m"),
            FieldSchema("depth", "number", 1.70, 0.40, 8.00, "m"),
            FieldSchema("thickness", "number", 0.016, 0.005, 0.045, "m"),
            FieldSchema("shape", "string", "rectangle", enumValues = listOf("rectangle", "round", "oval", "runner")),
            FieldSchema("border", "boolean", true),
            FieldSchema("fringe", "boolean", false),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "width" to ((p["width"] as? Number)?.toDouble() ?: 2.40),
            "depth" to ((p["depth"] as? Number)?.toDouble() ?: 1.70),
            "thickness" to ((p["thickness"] as? Number)?.toDouble() ?: 0.016),
            "shape" to (p["shape"] as? String ?: "rectangle"),
            "border" to ((p["border"] as? Boolean) ?: true),
            "fringe" to ((p["fringe"] as? Boolean) ?: false),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        meshType(
          "furniture.lamp", "LampGeometry",
          "Parametric freestanding table, floor, arc, or desk lamp (THREE.Furniture.LampGeometry)",
          DefaultMaterial(0xfbf5e8, 0.65, 0.0),
          listOf(
            FieldSchema("mount", "string", "table", enumValues = listOf("table", "floor", "arc", "desk")),
            FieldSchema("height", "number", 0.56, 0.24, 2.60, "m"),
            FieldSchema("shadeRadius", "number", 0.16, 0.055, 0.42, "m"),
            FieldSchema("shade", "string", "drum", enumValues = listOf("drum", "empire", "dome", "globe", "lantern", "cone", "cylinder")),
            FieldSchema("base", "string", "ceramic-vase", enumValues = listOf("ceramic-vase", "column", "tripod", "weighted-disc", "block")),
            FieldSchema("lit", "boolean", true),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
        ) { p ->
          linkedMapOf(
            "mount" to (p["mount"] as? String ?: "table"),
            "height" to ((p["height"] as? Number)?.toDouble() ?: 0.56),
            "shadeRadius" to ((p["shadeRadius"] as? Number)?.toDouble() ?: 0.16),
            "shade" to (p["shade"] as? String ?: "drum"),
            "base" to (p["base"] as? String ?: "ceramic-vase"),
            "lit" to ((p["lit"] as? Boolean) ?: true),
            "detail" to (p["detail"] as? String ?: "medium"),
          )
        },
        TypeDefinition(
          type = "furniture.planter",
          typeVersion = 1,
          description = "Parametric planter container delegating optional foliage to THREE.Landscape (THREE.Furniture.createPlanter)",
          fields = listOf(
            FieldSchema("diameter", "number", 0.38, 0.14, 1.40, "m"),
            FieldSchema("height", "number", 0.42, 0.14, 1.20, "m"),
            FieldSchema("shape", "string", "cylinder", enumValues = listOf("cylinder", "tapered", "bowl", "cube", "trough", "fluted")),
            FieldSchema("stand", "string", "none", enumValues = listOf("none", "wood-cross", "metal-ring", "legs")),
            FieldSchema("saucer", "boolean", false),
            FieldSchema("soil", "boolean", true),
            FieldSchema("plant", "string", "none", enumValues = listOf("none", "shrub", "fern", "grass", "groundcover", "asset")),
            FieldSchema("detail", "string", "medium", enumValues = detailEnum),
          ),
          defaultMaterial = DefaultMaterial(0xe5e3dc, 0.44, 0.0),
          endpointRouted = false,
          emitScript = { ctx ->
            val p = ctx.props
            val v = ctx.varName
            val plant = p["plant"] as? String ?: "none"
            val opts = linkedMapOf<String, Any?>(
              "diameter" to ((p["diameter"] as? Number)?.toDouble() ?: 0.38),
              "height" to ((p["height"] as? Number)?.toDouble() ?: 0.42),
              "shape" to (p["shape"] as? String ?: "cylinder"),
              "stand" to (p["stand"] as? String ?: "none"),
              "saucer" to ((p["saucer"] as? Boolean) ?: false),
              "soil" to ((p["soil"] as? Boolean) ?: true),
              "detail" to (p["detail"] as? String ?: "medium"),
            )
            if (plant != "none") {
              opts["plant"] = plant
              listOf("const $v = THREE.Furniture.createPlanter(${MiniJson.stringify(opts)});")
            } else {
              listOf(
                "const ${v}_g = new THREE.Furniture.PlanterGeometry(${MiniJson.stringify(opts)});",
                "const $v = new THREE.Mesh(${v}_g, THREE.Furniture.materials(${v}_g));",
              )
            }
          },
        ),
      ),
    )
  }

  /** All seven first-party Layer 4 semantic domain-type packs. */
  @JvmField
  val all: List<SemanticDomainPack> =
    java.util.Collections.unmodifiableList(
      listOf(mechanical, architecture, interior, industrial, science, landscape, furniture)
    )

  /** Registers all seven first-party Layer 4 domain packs onto a single [SemanticSceneDocument]. */
  @JvmStatic
  fun registerAll(document: SemanticSceneDocument) {
    for (pack in all) document.registerDomainPack(pack)
  }

  /**
   * Atomically registers all seven first-party Layer 4 domain packs globally so subsequent
   * `SemanticSceneDocument(documentId)` instances include them automatically.
   */
  @JvmStatic
  fun registerAllAsDefaults() {
    SemanticSceneDocument.registerDomainPacks(all)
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
}
