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

import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Sanitized display-safe defaults parsed from `scenes[scene].extras.threeLive`. */
data class ThreeLiveSceneExtra(
  val title: String? = null,
  val subtitle: String? = null,
  val cameraOptions: ThreeLiveSceneCameraOptions? = null,
  val viewer: Map<String, Any>? = null,
)

/** Shadow map configuration parsed from `KHR_lights_punctual` `extras.shadow`. */
data class GltfShadowSpec(
  val cast: Boolean,
  val mapSize: Int,
  val bias: Float,
  val normalBias: Float,
  val radius: Float,
  val lightSize: Float = 0.15f,
  /**
   * Non-null only when `extras.shadow.normalBias` was explicitly authored (`> 0`); `null` enables
   * texel-scaled bounded auto biasing (ignoring omitted or untouched Three.js default `0`).
   */
  val explicitNormalBias: Float? = null,
)

/** Punctual light parsed from `KHR_lights_punctual` (or `asset.extras.lights`). */
class GltfPunctualLight(
  val nodeIndex: Int,
  val name: String?,
  val type: String,
  val color: FloatArray,
  val intensity: Float,
  val range: Float,
  val innerConeAngle: Float,
  val outerConeAngle: Float,
  val shadow: GltfShadowSpec?,
  val lightIndex: Int = -1,
  val rectWidth: Float? = null,
  val rectHeight: Float? = null,
  val role: String? = null,
  val decay: Float? = null,
  val moodOverrides: Map<String, MoodLightOverride> = emptyMap(),
)

/**
 * Read-only index of a glTF document's node hierarchy, meshes and materials, used by renderers to
 * map glTF indices onto their own scene objects.
 *
 * Construction never throws on malformed content: invalid references become `-1` / empty, child
 * links that would form a cycle or give a node two parents are dropped, and counts are capped.
 */
class GltfSceneIndex
@JvmOverloads
constructor(
  gltfJson: String,
  glbBin: ByteArray? = null,
) {
  /** Node names (`null` when absent). */
  val nodeNames: List<String?>

  /** Children of every node, in glTF order. */
  val children: List<IntArray>

  /** Parent of every node, or `-1` for roots. */
  val parents: IntArray

  /** Mesh index of every node, or `-1`. */
  val nodeMesh: IntArray

  /** Skin index of every node, or `-1`. */
  val nodeSkin: IntArray

  /** Number of glTF skins (`gltf.skins.size`, capped at `32`). */
  val skinCount: Int

  /** Joint count per glTF skin (each capped at `128`). */
  val skinJointCounts: IntArray

  /** Sum of joint counts across all skins in the document. */
  val totalJointCount: Int

  /** Mesh names (`null` when absent). */
  val meshNames: List<String?>

  /** Material index of every primitive of every mesh (`-1` for the default material). */
  val meshPrimitiveMaterials: List<IntArray>

  /**
   * Local bounds of every mesh (`[minX, minY, minZ, maxX, maxY, maxZ]`, the union of its
   * primitives' `POSITION` accessor `min` / `max`), or `null` when the GLB does not declare them.
   */
  val meshBounds: List<DoubleArray?>

  /** Root nodes of the default scene (or every parentless node when there is no scene). */
  val sceneRoots: IntArray

  /** Animation names (`null` when absent). */
  val animationNames: List<String?>

  /** Per-animation flag set when `extras.supersededByInteractivity == true` and `KHR_interactivity` has `event/onTick`. */
  val animationSupersededByInteractivity: List<Boolean>

  /** Material `baseColorFactor` RGBA values (defaults to `[1, 1, 1, 1]`). */
  val materialBaseColors: List<FloatArray>

  /** Material `emissiveFactor` RGB values (defaults to `[0, 0, 0]`). */
  val materialEmissive: List<FloatArray>

  /** Material `KHR_materials_emissive_strength.emissiveStrength` values (defaults to `1`). */
  val materialEmissiveStrength: FloatArray

  /** Effective emissive RGB of material [m]: `emissiveFactor * emissiveStrength`. */
  fun materialEffectiveEmissive(m: Int): FloatArray {
    val e = materialEmissive.getOrNull(m) ?: return floatArrayOf(0f, 0f, 0f)
    val s = materialEmissiveStrength.getOrElse(m) { 1f }
    return floatArrayOf(e[0] * s, e[1] * s, e[2] * s)
  }

  /** Material `metallicFactor` values (defaults to `1`). */
  val materialMetallic: FloatArray

  /** Material `roughnessFactor` values (defaults to `1`). */
  val materialRoughness: FloatArray

  /** Material names (`""` when absent). */
  val materialNames: List<String>

  /** Whether material `i` uses `alphaMode == "BLEND"`. */
  val materialAlphaBlend: BooleanArray

  /** Whether material `i` uses `alphaMode == "MASK"`. */
  val materialAlphaMask: BooleanArray

  /** Whether material `i` sets `doubleSided == true`. */
  val materialDoubleSided: BooleanArray

  /** `KHR_materials_clearcoat` clearcoat factor per material (`0` when absent). */
  val materialClearcoat: FloatArray

  /** `KHR_materials_clearcoat` clearcoat roughness factor per material (`0` when absent). */
  val materialClearcoatRoughness: FloatArray

  /** Optional explicit per-material `extras.envMapIntensity` (`null` when absent). */
  val materialEnvMapIntensity: Array<Float?>

  /** Explicit non-default `asset.extras.environmentIntensity`, or `null`. */
  val sceneEnvironmentIntensity: Float?
  /** Scene-authored declarative mood catalog (`asset.extras.xr.moods`). */
  val sceneMoods: Map<String, MoodPreset>
  /** Scene-authored `scenes[scene].extras.threeLive` defaults (strictly allowlisted). */
  val sceneThreeLive: ThreeLiveSceneExtra?
  /** Scene-authored camera option defaults (`scenes[scene].extras.threeLive.cameraOptions`). */
  val sceneCameraOptions: ThreeLiveSceneCameraOptions?
  /** Scene-authored bloom options (`scenes[scene].extras.xr.bloom`). */
  val sceneBloom: XRBloomTrait?
  /** Scene-authored distance fog (`scenes[scene].extras.xr.fog`). */
  val sceneFog: FogOptions?
  /** Scene-authored procedural sky & neutral IBL config (`scenes[scene].extras.xr.sky`). */
  val sceneSky: SkyOptions?
  /** Scene-authored geographic solar ephemeris options (`scenes[scene].extras.xr.solar`). */
  val sceneSolar: SolarOptions?
  /** Parsed material texture slots including `MOZ_lightmap`, `lightMapMoods`, and `lightMapRole`. */
  val materialTextureSlots: List<MaterialTextureSlots>

  /** True when `asset.generator == "ThreeLiveConvert"` (retains balanced diffuse IBL). */
  val isAuthoredAsset: Boolean

  /** Validated `extras.tsl` graphs per material (`null` when absent or invalid). */
  val materialTslGraphs: List<TslValidatedGraph?>

  /** Whether node `i` has an explicit `extras.shadow` override in the GLB. */
  val nodeHasExplicitShadow: BooleanArray

  /** Effective shadow-casting flag for node `i` (accounts for explicit and auto-caster modes). */
  val nodeCastShadow: BooleanArray

  /** Effective shadow-receiving flag for node `i` (defaults to `true` unless opted out). */
  val nodeReceiveShadow: BooleanArray

  /** Whether node `i` opts out of auto-framing / explode bounds (`boundsIgnore: true`). */
  val nodeBoundsIgnore: BooleanArray

  private val nodeRawNoOcclusion: Array<Boolean?>
  private val nodeHasGpuInstancing: BooleanArray
  private val nodeGpuInstanceCounts: IntArray
  private val nodeInstanceMatrices: Array<List<DoubleArray>?>
  private val materialAlphaOpaque: BooleanArray
  private val materialTransmissive: BooleanArray
  private val materialGlass: BooleanArray
  private val nodeOwnVisible: BooleanArray
  private val nodeLocalMatrices: List<DoubleArray>
  private val nodeColliderMode: Array<String?>
  private val nodeNavigableMode: Array<String?>
  /** True when any non-internal node in the scene explicitly opts in as walkable. */
  val hasExplicitWalkable: Boolean
  private val nodeInteractKind: Array<String?>
  private val meshTriangles: List<Pair<FloatArray, IntArray?>?>
  private val meshCollisionBvhs: Array<PlanarMirrorOcclusionBvh?>

  /** Punctual lights declared via `KHR_lights_punctual` (or `asset.extras.lights`). */
  val punctualLights: List<GltfPunctualLight>

  /** Number of textures declaring `KHR_texture_basisu` (KTX2). */
  val ktx2TextureCount: Int
  /** Number of textures declaring `EXT_texture_webp` (WebP). */
  val webpTextureCount: Int

  init {
    val root = MiniJson.parseObjectOrNull(gltfJson) ?: emptyMap()
    val nodes = (MiniJson.asList(root["nodes"]) ?: emptyList()).take(MAX_NODES)
    val meshes = (MiniJson.asList(root["meshes"]) ?: emptyList()).take(MAX_NODES)
    val materials = (MiniJson.asList(root["materials"]) ?: emptyList()).take(MAX_NODES)
    val skins = (MiniJson.asList(root["skins"]) ?: emptyList()).take(MAX_SKINS)
    val n = nodes.size
    nodeNames = nodes.map { MiniJson.asString(MiniJson.asMap(it)?.get("name")) }
    nodeMesh = IntArray(n) { index(MiniJson.asMap(nodes[it])?.get("mesh"), meshes.size) }
    nodeSkin = IntArray(n) { index(MiniJson.asMap(nodes[it])?.get("skin"), skins.size) }
    skinCount = skins.size
    skinJointCounts =
      IntArray(skins.size) { si ->
        val rawJoints = MiniJson.asList(MiniJson.asMap(skins[si])?.get("joints")) ?: emptyList()
        rawJoints.take(MAX_BONES_PER_SKIN).count { index(it, n) >= 0 }
      }
    totalJointCount = skinJointCounts.sum()
    nodeBoundsIgnore =
      BooleanArray(n) { i ->
        val node = MiniJson.asMap(nodes[i])
        val extras = MiniJson.asMap(node?.get("extras"))
        val xr = MiniJson.asMap(extras?.get("xr"))
        val sc = MiniJson.asMap(MiniJson.asMap(node?.get("extensions"))?.get("ANDROID_xr_scenecore"))
        val mExtras = MiniJson.asMap(meshes.getOrNull(nodeMesh[i])?.let { MiniJson.asMap(it)?.get("extras") })
        extras?.get("boundsIgnore") == true ||
          xr?.get("boundsIgnore") == true ||
          sc?.get("boundsIgnore") == true ||
          mExtras?.get("boundsIgnore") == true ||
          MiniJson.asMap(mExtras?.get("xr"))?.get("boundsIgnore") == true
      }
    nodeRawNoOcclusion =
      Array(n) { i ->
        val node = MiniJson.asMap(nodes[i])
        val extras = MiniJson.asMap(node?.get("extras"))
        val sc = MiniJson.asMap(MiniJson.asMap(node?.get("extensions"))?.get("ANDROID_xr_scenecore"))
        val mExtras = MiniJson.asMap(meshes.getOrNull(nodeMesh[i])?.let { MiniJson.asMap(it)?.get("extras") })
        readAuthoredNoOcclusion(extras, sc, mExtras)
      }
    val rawAccessorsInit = MiniJson.asList(root["accessors"]) ?: emptyList()
    nodeHasGpuInstancing = BooleanArray(n)
    nodeGpuInstanceCounts = IntArray(n) { -1 }
    for (i in 0 until n) {
      val node = MiniJson.asMap(nodes[i])
      val instExt = MiniJson.asMap(MiniJson.asMap(node?.get("extensions"))?.get("EXT_mesh_gpu_instancing"))
      if (instExt != null) {
        nodeHasGpuInstancing[i] = true
        val instAttrs = MiniJson.asMap(instExt["attributes"])
        val accIdx = index(instAttrs?.get("TRANSLATION") ?: instAttrs?.get("ROTATION") ?: instAttrs?.get("SCALE"), rawAccessorsInit.size)
        if (accIdx >= 0) {
          val accObj = MiniJson.asMap(rawAccessorsInit[accIdx])
          val rawCnt = (accObj?.get("count") as? Number)?.toDouble()
          if (rawCnt != null && rawCnt.isFinite() && rawCnt >= 0.0 && rawCnt == Math.floor(rawCnt)) {
            nodeGpuInstanceCounts[i] = rawCnt.toInt().coerceAtMost(10000)
          }
        }
      }
    }
    nodeOwnVisible =
      BooleanArray(n) { i ->
        val node = MiniJson.asMap(nodes[i])
        val khrVis = MiniJson.asMap(MiniJson.asMap(node?.get("extensions"))?.get("KHR_node_visibility"))
        node?.get("visible") != false && khrVis?.get("visible") != false
      }
    nodeColliderMode =
      Array(n) { i ->
        val node = MiniJson.asMap(nodes[i])
        val extras = MiniJson.asMap(node?.get("extras"))
        val xr = MiniJson.asMap(extras?.get("xr"))
        val sc = MiniJson.asMap(MiniJson.asMap(node?.get("extensions"))?.get("ANDROID_xr_scenecore"))
        XRLiveSceneCoreHelper.parseCollider(xr?.get("collider") ?: sc?.get("collider") ?: extras?.get("collider"))
      }
    nodeInteractKind =
      Array(n) { i ->
        val node = MiniJson.asMap(nodes[i])
        val extras = MiniJson.asMap(node?.get("extras"))
        val xr = MiniJson.asMap(extras?.get("xr"))
        val sc = MiniJson.asMap(MiniJson.asMap(node?.get("extensions"))?.get("ANDROID_xr_scenecore"))
        XRLiveSceneCoreHelper.parseInteract(xr?.get("interact") ?: sc?.get("interact"))
      }
    nodeLocalMatrices =
      List(n) { i ->
        val node = MiniJson.asMap(nodes[i])
        val rawMat = MiniJson.asList(node?.get("matrix"))
        if (rawMat != null && rawMat.size >= 16) {
          val m = DoubleArray(16) { k -> MiniJson.asFiniteDouble(rawMat[k]) ?: (if (k % 5 == 0) 1.0 else 0.0) }
          m
        } else {
          val tr = MiniJson.asList(node?.get("translation"))
          val rt = MiniJson.asList(node?.get("rotation"))
          val sc = MiniJson.asList(node?.get("scale"))
          XRSpatialMath.mat4FromTRS(
            doubleArrayOf(
              MiniJson.asFiniteDouble(tr?.getOrNull(0)) ?: 0.0,
              MiniJson.asFiniteDouble(tr?.getOrNull(1)) ?: 0.0,
              MiniJson.asFiniteDouble(tr?.getOrNull(2)) ?: 0.0,
            ),
            doubleArrayOf(
              MiniJson.asFiniteDouble(rt?.getOrNull(0)) ?: 0.0,
              MiniJson.asFiniteDouble(rt?.getOrNull(1)) ?: 0.0,
              MiniJson.asFiniteDouble(rt?.getOrNull(2)) ?: 0.0,
              MiniJson.asFiniteDouble(rt?.getOrNull(3)) ?: 1.0,
            ),
            doubleArrayOf(
              MiniJson.asFiniteDouble(sc?.getOrNull(0)) ?: 1.0,
              MiniJson.asFiniteDouble(sc?.getOrNull(1)) ?: 1.0,
              MiniJson.asFiniteDouble(sc?.getOrNull(2)) ?: 1.0,
            ),
          )
        }
      }
    parents = IntArray(n) { -1 }
    val kids = Array(n) { ArrayList<Int>() }
    for (i in 0 until n) {
      val list = MiniJson.asList(MiniJson.asMap(nodes[i])?.get("children")) ?: continue
      for (c in list) {
        val ci = index(c, n)
        // A node may have one parent, and never itself or an ancestor (no cycles).
        if (ci < 0 || ci == i || parents[ci] != -1 || isAncestorOrSelf(ci, i)) continue
        parents[ci] = i
        kids[i].add(ci)
      }
    }
    children = kids.map { it.toIntArray() }
    val ownNavigable =
      Array(n) { i ->
        val node = MiniJson.asMap(nodes[i])
        val extras = MiniJson.asMap(node?.get("extras"))
        val sc = MiniJson.asMap(MiniJson.asMap(node?.get("extensions"))?.get("ANDROID_xr_scenecore"))
        val mExtras = MiniJson.asMap(meshes.getOrNull(nodeMesh[i])?.let { MiniJson.asMap(it)?.get("extras") })
        XRLiveSceneCoreHelper.extractNodeNavigable(extras, sc, mExtras)
      }
    nodeNavigableMode =
      Array(n) { i ->
        var cur = i
        var depth = 0
        var resolved: String? = null
        while (cur in 0 until n && depth < 64) {
          val nav = ownNavigable[cur]
          if (nav != null) {
            resolved = nav
            break
          }
          cur = parents[cur]
          depth++
        }
        resolved
      }
    hasExplicitWalkable =
      (0 until n).any { i ->
        val nm = nodeNames[i]
        (nm == null || !nm.startsWith("__")) &&
          (nodeMesh[i] >= 0 || children[i].isEmpty()) &&
          nodeNavigableMode[i] == "walkable"
      }
    meshNames = meshes.map { MiniJson.asString(MiniJson.asMap(it)?.get("name")) }
    meshPrimitiveMaterials = meshes.map { m ->
      val prims = MiniJson.asList(MiniJson.asMap(m)?.get("primitives")) ?: emptyList()
      IntArray(prims.size) { p -> index(MiniJson.asMap(prims[p])?.get("material"), Int.MAX_VALUE) }
    }
    val accessors = MiniJson.asList(root["accessors"]) ?: emptyList()
    meshBounds = meshes.map { m ->
      var out: DoubleArray? = null
      for (prim in MiniJson.asList(MiniJson.asMap(m)?.get("primitives")) ?: emptyList()) {
        val attrs = MiniJson.asMap(MiniJson.asMap(prim)?.get("attributes")) ?: continue
        val acc =
          MiniJson.asMap(accessors.getOrNull(index(attrs["POSITION"], accessors.size))) ?: continue
        val compType =
          MiniJson.asFiniteDouble(acc["componentType"])?.takeIf { it == Math.floor(it) }?.toInt()
            ?: 5126
        val isNorm = acc["normalized"] == true
        val lo = MiniJson.asList(acc["min"])?.mapNotNull { MiniJson.asFiniteDouble(it) } ?: continue
        val hi = MiniJson.asList(acc["max"])?.mapNotNull { MiniJson.asFiniteDouble(it) } ?: continue
        if (lo.size < 3 || hi.size < 3) continue
        val x0 = denormalizeAccessorValue(lo[0], compType, isNorm)
        val y0 = denormalizeAccessorValue(lo[1], compType, isNorm)
        val z0 = denormalizeAccessorValue(lo[2], compType, isNorm)
        val x1 = denormalizeAccessorValue(hi[0], compType, isNorm)
        val y1 = denormalizeAccessorValue(hi[1], compType, isNorm)
        val z1 = denormalizeAccessorValue(hi[2], compType, isNorm)
        val dLo = doubleArrayOf(minOf(x0, x1), minOf(y0, y1), minOf(z0, z1))
        val dHi = doubleArrayOf(maxOf(x0, x1), maxOf(y0, y1), maxOf(z0, z1))
        val b = out ?: doubleArrayOf(dLo[0], dLo[1], dLo[2], dHi[0], dHi[1], dHi[2]).also { out = it }
        for (k in 0 until 3) {
          b[k] = minOf(b[k], dLo[k])
          b[3 + k] = maxOf(b[3 + k], dHi[k])
        }
      }
      out
    }
    val scenes = MiniJson.asList(root["scenes"]) ?: emptyList()
    val sceneIdx =
      index(root["scene"], scenes.size).let { if (it < 0 && scenes.isNotEmpty()) 0 else it }
    val activeSceneMap = MiniJson.asMap(scenes.getOrNull(sceneIdx))
    val declaredRoots =
      MiniJson.asList(activeSceneMap?.get("nodes"))
        ?.map { index(it, n) }
        ?.filter { it >= 0 && parents[it] == -1 }
        ?.distinct()
    sceneRoots = (declaredRoots ?: (0 until n).filter { parents[it] == -1 }).toIntArray()
    val activeSceneExtras = MiniJson.asMap(activeSceneMap?.get("extras"))
    val rawThreeLive = MiniJson.asMap(activeSceneExtras?.get("threeLive"))
    var parsedThreeLive: ThreeLiveSceneExtra? = null
    var parsedCamOpts: ThreeLiveSceneCameraOptions? = null
    if (rawThreeLive != null) {
      val forbidden = setOf("__proto__", "constructor", "prototype")
      fun trimNonEmpty(v: Any?): String? = MiniJson.asString(v)?.trim()?.ifEmpty { null }
      val tlTitle = trimNonEmpty(rawThreeLive["title"])?.take(120)
      val tlSubtitle = trimNonEmpty(rawThreeLive["subtitle"])?.take(200)
      val rawCamOpts = MiniJson.asMap(rawThreeLive["cameraOptions"])
      if (rawCamOpts != null) {
        val parsed =
          ThreeLiveSceneCameraOptions(
            cameraTarget = trimNonEmpty(rawCamOpts["cameraTarget"]),
            minCameraOrbit = trimNonEmpty(rawCamOpts["minCameraOrbit"]),
            maxCameraOrbit = trimNonEmpty(rawCamOpts["maxCameraOrbit"]),
            autoRotate = rawCamOpts["autoRotate"] as? Boolean,
            rotationPerSecond = trimNonEmpty(rawCamOpts["rotationPerSecond"]),
            cameraControls = rawCamOpts["cameraControls"] as? Boolean,
            disablePan = rawCamOpts["disablePan"] as? Boolean,
            disableZoom = rawCamOpts["disableZoom"] as? Boolean,
            cameraOrbit = trimNonEmpty(rawCamOpts["cameraOrbit"]),
            fieldOfView = trimNonEmpty(rawCamOpts["fieldOfView"]),
            minFieldOfView = trimNonEmpty(rawCamOpts["minFieldOfView"]),
            maxFieldOfView = trimNonEmpty(rawCamOpts["maxFieldOfView"]),
          )
        if (parsed != ThreeLiveSceneCameraOptions()) {
          parsedCamOpts = parsed
        }
      }
      val rawViewer = MiniJson.asMap(rawThreeLive["viewer"])
      val viewer = LinkedHashMap<String, Any>()
      if (rawViewer != null) {
        val allowedAttrKeys = listOf(
          "shadowMaps", "shadowIntensity", "shadowSoftness", "shadowMapSize",
          "ambientOcclusion", "ambientOcclusionIntensity", "ambientOcclusionRadius",
          "ambientOcclusionQuality", "screenSpaceContactShadows",
          "screenSpaceContactShadowDistance", "screenSpaceContactShadowIntensity",
          "bloomThreshold", "bloomRadius", "exposureMin", "exposureMax", "exposureSpeed",
          "daylightLamps", "sky", "skyClouds", "iblNeutrality", "fog", "mood", "quality",
          "maxActiveLocalLights", "maxLocalShadowLights", "autoOpenDoors", "dragLook",
          "hoverRing", "collision", "collisionMaxMeshTris", "interactDistance",
          "minFieldOfView", "maxFieldOfView",
        )
        val positiveKeys = setOf("exposureMin", "exposureMax", "exposureSpeed")
        for (k in allowedAttrKeys) {
          if (k in forbidden) continue
          val v = rawViewer[k] ?: continue
          if (k in positiveKeys) {
            (v as? Number)?.toDouble()?.takeIf { it.isFinite() && it > 0.0 }?.let { viewer[k] = it }
            continue
          }
          when (v) {
            is Boolean -> viewer[k] = v
            is Number -> v.toDouble().takeIf { it.isFinite() }?.let { viewer[k] = it }
            is String -> v.trim().ifEmpty { null }?.let { viewer[k] = it }
          }
        }
        trimNonEmpty(rawViewer["renderer"])?.lowercase()?.let { r ->
          if (r == "webgl2" || r == "webgpu" || r == "auto") viewer["renderer"] = r
        }
        (rawViewer["autoplay"] as? Boolean)?.let { viewer["autoplay"] = it }
        when (val ev = rawViewer["exposure"]) {
          is Number -> ev.toDouble().takeIf { it.isFinite() }?.let { viewer["exposure"] = maxOf(0.0, it) }
          is String -> if (ev.trim().equals("auto", ignoreCase = true)) viewer["exposure"] = "auto"
        }
        trimNonEmpty(rawViewer["toneMapping"])?.let { viewer["toneMapping"] = it }
        (rawViewer["bloom"] as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let { viewer["bloom"] = it }
        val rawSolar = MiniJson.asMap(rawViewer["solar"])
        if (rawSolar != null) {
          val solar = LinkedHashMap<String, Double>()
          for (sk in listOf("latitude", "longitude", "northYawDeg")) {
            (rawSolar[sk] as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let { solar[sk] = it }
          }
          if (solar.isNotEmpty()) viewer["solar"] = solar
        }
      }
      val vMinFov = viewer["minFieldOfView"]?.let { if (it is String || it is Number) it.toString() else null }
      val vMaxFov = viewer["maxFieldOfView"]?.let { if (it is String || it is Number) it.toString() else null }
      if ((vMinFov != null && parsedCamOpts?.minFieldOfView == null) ||
        (vMaxFov != null && parsedCamOpts?.maxFieldOfView == null)
      ) {
        val base = parsedCamOpts ?: ThreeLiveSceneCameraOptions()
        parsedCamOpts = base.copy(
          minFieldOfView = base.minFieldOfView ?: vMinFov,
          maxFieldOfView = base.maxFieldOfView ?: vMaxFov,
        )
      }
      val viewerOpt = if (viewer.isNotEmpty()) viewer else null
      if (tlTitle != null || tlSubtitle != null || parsedCamOpts != null || viewerOpt != null) {
        parsedThreeLive = ThreeLiveSceneExtra(
          title = tlTitle,
          subtitle = tlSubtitle,
          cameraOptions = parsedCamOpts,
          viewer = viewerOpt,
        )
      }
    }
    sceneThreeLive = parsedThreeLive
    sceneCameraOptions = parsedCamOpts
    val activeSceneXrForBloom = MiniJson.asMap(activeSceneExtras?.get("xr"))
    val assetXrForBloom = MiniJson.asMap(MiniJson.asMap(MiniJson.asMap(root["asset"])?.get("extras"))?.get("xr"))
    val rawSceneBloom =
      if (activeSceneXrForBloom?.containsKey("bloom") == true) {
        activeSceneXrForBloom["bloom"]
      } else {
        assetXrForBloom?.get("bloom")
      }
    sceneBloom = parseSceneBloom(rawSceneBloom)
    val rawAnimsList = MiniJson.asList(root["animations"]) ?: emptyList()
    animationNames =
      rawAnimsList.map {
        MiniJson.asString(MiniJson.asMap(it)?.get("name"))
      }
    val hasOnTickInteractivity = run {
      val inter = MiniJson.asMap(MiniJson.asMap(root["extensions"])?.get("KHR_interactivity"))
      val graphs = MiniJson.asList(inter?.get("graphs"))
      val graph =
        if (graphs != null) {
          // Same selection rule as XRLiveRuntimeSession: absent -> 0, invalid -> no graph.
          val rawGi = inter?.get("graph")
          val gd = (rawGi as? Number)?.toDouble()
          val gi =
            when {
              rawGi == null -> 0
              gd != null && gd == Math.rint(gd) && gd >= 0 && gd < Int.MAX_VALUE -> gd.toInt()
              else -> -1
            }
          MiniJson.asMap(graphs.getOrNull(gi))
        } else {
          inter
        }
      val gNodes = MiniJson.asList(graph?.get("nodes")) ?: emptyList()
      val gDecls = MiniJson.asList(graph?.get("declarations")) ?: emptyList()
      val gVarCount = MiniJson.asList(graph?.get("variables"))?.size ?: 0
      // A graph XRLiveRuntimeSession rejects never runs, so it cannot supersede fallback clips.
      val loadable =
        gNodes.size <= XRLiveRuntimeSession.MAX_GRAPH_NODES &&
          gVarCount <= XRLiveRuntimeSession.MAX_VARIABLES
      loadable && gNodes.any { rawGn ->
        val gn = MiniJson.asMap(rawGn)
        val directOp = MiniJson.asString(gn?.get("op"))
        val op =
          directOp
            ?: (gn?.get("declaration") as? Number)?.toInt()?.let { di ->
              MiniJson.asString(MiniJson.asMap(gDecls.getOrNull(di))?.get("op"))
            }
        op == "event/onTick"
      }
    }
    animationSupersededByInteractivity =
      rawAnimsList.map {
        hasOnTickInteractivity &&
          MiniJson.asMap(MiniJson.asMap(it)?.get("extras"))?.get("supersededByInteractivity") ==
            true
      }
    val baseColors = ArrayList<FloatArray>(materials.size)
    val emissives = ArrayList<FloatArray>(materials.size)
    val emissiveStrengths = FloatArray(materials.size) { 1f }
    val metallics = FloatArray(materials.size) { 1f }
    val roughnesses = FloatArray(materials.size) { 1f }
    val matNames = ArrayList<String>(materials.size)
    val matBlend = BooleanArray(materials.size)
    val matMask = BooleanArray(materials.size)
    val matOpaque = BooleanArray(materials.size) { true }
    val matTransmissive = BooleanArray(materials.size)
    val matGlass = BooleanArray(materials.size)
    val matDoubleSided = BooleanArray(materials.size)
    val matClearcoat = FloatArray(materials.size)
    val matClearcoatRoughness = FloatArray(materials.size)
    val matEnvMapIntensity = arrayOfNulls<Float>(materials.size)
    val matTsl = ArrayList<TslValidatedGraph?>(materials.size)
    val rootAsset = MiniJson.asMap(root["asset"])
    isAuthoredAsset = MiniJson.asString(rootAsset?.get("generator")) == "ThreeLiveConvert"
    val rootAssetExtras = MiniJson.asMap(rootAsset?.get("extras"))
    val rawSceneEnv = MiniJson.asFiniteDouble(rootAssetExtras?.get("environmentIntensity"))
    sceneEnvironmentIntensity =
      if (rawSceneEnv != null && kotlin.math.abs(rawSceneEnv - 1.0) > 1e-4) {
        maxOf(0f, rawSceneEnv.toFloat())
      } else {
        null
      }
    val rootAssetXr = MiniJson.asMap(rootAssetExtras?.get("xr"))
    val mergedMoods = LinkedHashMap<String, MoodPreset>()
    MiniJson.asMap(rootAssetXr?.get("moods"))?.let {
      mergedMoods.putAll(DaylightController.parseMoodCatalog(it))
    }
    MiniJson.asMap(MiniJson.asMap(activeSceneExtras?.get("xr"))?.get("moods"))?.let {
      mergedMoods.putAll(DaylightController.parseMoodCatalog(it))
    }
    sceneMoods = mergedMoods
    val envState = SceneEnvironmentState.parseFromGltf(root)
    sceneFog = envState.fog
    sceneSky = envState.sky
    sceneSolar = envState.solar
    materialTextureSlots = MaterialTextureSlots.parseFromGltf(root, maxMaterials = materials.size)
    for (mIdx in materials.indices) {
      val m = MiniJson.asMap(materials[mIdx])
      val matName = MiniJson.asString(m?.get("name")) ?: ""
      matNames.add(matName)
      val alphaModeStr = MiniJson.asString(m?.get("alphaMode"))
      matBlend[mIdx] = alphaModeStr == "BLEND"
      matMask[mIdx] = alphaModeStr == "MASK"
      matOpaque[mIdx] = alphaModeStr == null || alphaModeStr == "OPAQUE"
      matDoubleSided[mIdx] = (m?.get("doubleSided") as? Boolean) == true
      val pbr = MiniJson.asMap(m?.get("pbrMetallicRoughness"))
      val bc = MiniJson.asList(pbr?.get("baseColorFactor"))
      baseColors.add(
        floatArrayOf(
          finiteFloat(bc?.getOrNull(0), 1f),
          finiteFloat(bc?.getOrNull(1), 1f),
          finiteFloat(bc?.getOrNull(2), 1f),
          finiteFloat(bc?.getOrNull(3), 1f),
        )
      )
      val em = MiniJson.asList(m?.get("emissiveFactor"))
      emissives.add(
        floatArrayOf(
          finiteFloat(em?.getOrNull(0), 0f),
          finiteFloat(em?.getOrNull(1), 0f),
          finiteFloat(em?.getOrNull(2), 0f),
        )
      )
      metallics[mIdx] = finiteFloat(pbr?.get("metallicFactor"), 1f)
      roughnesses[mIdx] = finiteFloat(pbr?.get("roughnessFactor"), 1f)
      val mExts = MiniJson.asMap(m?.get("extensions"))
      val emStrExt = MiniJson.asMap(mExts?.get("KHR_materials_emissive_strength"))
      emissiveStrengths[mIdx] = maxOf(0f, finiteFloat(emStrExt?.get("emissiveStrength"), 1f))
      val ccExt = MiniJson.asMap(mExts?.get("KHR_materials_clearcoat"))
      if (ccExt != null) {
        matClearcoat[mIdx] = maxOf(0f, finiteFloat(ccExt["clearcoatFactor"], 0f))
        matClearcoatRoughness[mIdx] = maxOf(0f, finiteFloat(ccExt["clearcoatRoughnessFactor"], 0f))
      }
      val txExt = MiniJson.asMap(mExts?.get("KHR_materials_transmission"))
      val txFactor = finiteFloat(txExt?.get("transmissionFactor"), 0f)
      matTransmissive[mIdx] = txFactor > 0.01f
      matGlass[mIdx] = matBlend[mIdx] || baseColors[mIdx][3] < 0.99f || txFactor > 0.01f
      val extras = MiniJson.asMap(m?.get("extras"))
      val rawEnvInt = MiniJson.asFiniteDouble(extras?.get("envMapIntensity"))
      if (rawEnvInt != null) {
        matEnvMapIntensity[mIdx] = maxOf(0f, rawEnvInt.toFloat())
      }
      val rawTsl = extras?.get(TslMaterialCompiler.EXTRAS_KEY)
      matTsl.add(
        if (rawTsl != null) {
          TslMaterialCompiler.validate(rawTsl, matName.ifEmpty { "Material_$mIdx" })
        } else {
          null
        }
      )
    }
    materialBaseColors = baseColors
    materialEmissive = emissives
    materialEmissiveStrength = emissiveStrengths
    materialMetallic = metallics
    materialRoughness = roughnesses
    materialNames = matNames
    materialAlphaBlend = matBlend
    materialAlphaMask = matMask
    materialAlphaOpaque = matOpaque
    materialTransmissive = matTransmissive
    materialGlass = matGlass
    materialDoubleSided = matDoubleSided
    materialClearcoat = matClearcoat
    materialClearcoatRoughness = matClearcoatRoughness
    materialEnvMapIntensity = matEnvMapIntensity
    materialTslGraphs = matTsl

    val rawCast = arrayOfNulls<Boolean>(n)
    val rawReceive = arrayOfNulls<Boolean>(n)
    for (i in 0 until n) {
      val extras = MiniJson.asMap(MiniJson.asMap(nodes[i])?.get("extras"))
      val meshExtras =
        MiniJson.asMap(meshes.getOrNull(nodeMesh[i])?.let { MiniJson.asMap(it)?.get("extras") })
      rawCast[i] = readAuthoredCastShadow(extras) ?: readAuthoredCastShadow(meshExtras)
      rawReceive[i] = readAuthoredReceiveShadow(extras) ?: readAuthoredReceiveShadow(meshExtras)
    }
    val isGlassNode =
      BooleanArray(n) { i ->
        val meshIdx = nodeMesh[i]
        if (meshIdx in meshPrimitiveMaterials.indices) {
          val primMats = meshPrimitiveMaterials[meshIdx]
          primMats.isNotEmpty() && primMats.all { mi -> mi in matGlass.indices && matGlass[mi] }
        } else {
          false
        }
      }
    val ancCast =
      Array<Boolean?>(n) { i ->
        var found: Boolean? = null
        var cur = parents[i]
        var depth = 0
        while (cur >= 0 && depth < 64) {
          val pc = rawCast[cur]
          if (pc != null) {
            found = pc
            break
          }
          cur = parents[cur]
          depth++
        }
        found
      }
    val hasExplicitCaster =
      (0 until n).any {
        nodeMesh[it] >= 0 && rawCast[it] == true && !isGlassNode[it] && ancCast[it] != false
      }
    nodeHasExplicitShadow = BooleanArray(n) { rawCast[it] != null || rawReceive[it] != null }
    nodeCastShadow =
      BooleanArray(n) { i ->
        when {
          rawCast[i] != null -> rawCast[i] == true
          ancCast[i] == false -> false
          isGlassNode[i] -> false
          ancCast[i] == true -> true
          else -> !hasExplicitCaster
        }
      }
    nodeReceiveShadow = BooleanArray(n) { rawReceive[it] ?: true }

    val parsedLights = ArrayList<GltfPunctualLight>()
    val rootExts = MiniJson.asMap(root["extensions"])
    val khrRoot = MiniJson.asMap(rootExts?.get("KHR_lights_punctual"))
    val khrDefs = MiniJson.asList(khrRoot?.get("lights"))
    if (!khrDefs.isNullOrEmpty()) {
      for (i in 0 until n) {
        val nodeExts = MiniJson.asMap(MiniJson.asMap(nodes[i])?.get("extensions"))
        val khrNode = MiniJson.asMap(nodeExts?.get("KHR_lights_punctual")) ?: continue
        val lIdx = index(khrNode["light"], khrDefs.size)
        if (lIdx < 0) continue
        val def = MiniJson.asMap(khrDefs[lIdx]) ?: continue
        val lType = MiniJson.asString(def["type"]) ?: "directional"
        if (lType != "directional" && lType != "spot" && lType != "point") continue
        val col = MiniJson.asList(def["color"])
        val spot = MiniJson.asMap(def["spot"])
        val outerCone =
          finiteFloat(spot?.get("outerConeAngle"), (Math.PI / 3.0).toFloat())
            .coerceIn(0.01f, (Math.PI / 2.0).toFloat())
        val innerCone = finiteFloat(spot?.get("innerConeAngle"), 0f).coerceIn(0f, outerCone)
        val defExtras = MiniJson.asMap(def["extras"])
        val rawShObj = MiniJson.asMap(defExtras?.get("shadow"))
        val castAlias =
          defExtras?.get("castShadow") == true ||
            MiniJson.asMap(defExtras?.get("xr"))?.get("castShadow") == true
        val shObj =
          when {
            rawShObj != null && rawShObj["cast"] == null && castAlias -> rawShObj + ("cast" to true)
            rawShObj != null -> rawShObj
            castAlias -> mapOf("cast" to true)
            else -> null
          }
        val raObj = MiniJson.asMap(defExtras?.get("rectAreaLight"))
        val raW =
          MiniJson.asFiniteDouble(raObj?.get("width"))?.takeIf { it > 0.0 }?.toFloat()
        val raH =
          MiniJson.asFiniteDouble(raObj?.get("height"))?.takeIf { it > 0.0 }?.toFloat()
        val lDecay =
          MiniJson.asFiniteDouble(defExtras?.get("decay"))
            ?.takeIf { it >= 0.0 }
            ?.coerceAtMost(4.0)
            ?.toFloat()
        val nodeXr = MiniJson.asMap(MiniJson.asMap(MiniJson.asMap(nodes[i])?.get("extras"))?.get("xr"))
        val defXr = MiniJson.asMap(defExtras?.get("xr"))
        val lRole =
          DaylightController.parseLightRoleFromXR(defXr)
            ?: DaylightController.parseLightRoleFromXR(nodeXr)
        val lMoods = LinkedHashMap<String, MoodLightOverride>()
        lMoods.putAll(DaylightController.parseLightMoodOverridesFromXR(nodeXr))
        lMoods.putAll(DaylightController.parseLightMoodOverridesFromXR(defXr))
        parsedLights.add(
          GltfPunctualLight(
            nodeIndex = i,
            name = MiniJson.asString(def["name"]) ?: nodeNames[i],
            type = lType,
            color =
              floatArrayOf(
                finiteFloat(col?.getOrNull(0), 1f),
                finiteFloat(col?.getOrNull(1), 1f),
                finiteFloat(col?.getOrNull(2), 1f),
              ),
            intensity = finiteFloat(def["intensity"], 1f).coerceAtLeast(0f),
            range = finiteFloat(def["range"], 0f).coerceAtLeast(0f),
            innerConeAngle = innerCone,
            outerConeAngle = outerCone,
            shadow = parseShadowSpec(shObj),
            lightIndex = lIdx,
            rectWidth = raW,
            rectHeight = raH,
            role = lRole,
            decay = lDecay,
            moodOverrides = lMoods,
          )
        )
      }
    }
    if (parsedLights.isEmpty()) {
      val assetExtras = MiniJson.asMap(MiniJson.asMap(root["asset"])?.get("extras"))
      val rawExtrasLights = MiniJson.asList(assetExtras?.get("lights")) ?: emptyList()
      for (entry in rawExtrasLights) {
        val l = MiniJson.asMap(entry) ?: continue
        val lType = MiniJson.asString(l["type"]) ?: continue
        if (lType != "directional" && lType != "spot" && lType != "point") continue
        val col = MiniJson.asList(l["color"])
        val rawShObj = MiniJson.asMap(l["shadow"])
        val castAlias =
          l["castShadow"] == true ||
            MiniJson.asMap(l["xr"])?.get("castShadow") == true
        val shObj =
          when {
            rawShObj != null && rawShObj["cast"] == null && castAlias -> rawShObj + ("cast" to true)
            rawShObj != null -> rawShObj
            castAlias -> mapOf("cast" to true)
            else -> null
          }
        val raObj = MiniJson.asMap(l["rectAreaLight"])
        val raW =
          MiniJson.asFiniteDouble(raObj?.get("width"))?.takeIf { it > 0.0 }?.toFloat()
        val raH =
          MiniJson.asFiniteDouble(raObj?.get("height"))?.takeIf { it > 0.0 }?.toFloat()
        val outerCone =
          finiteFloat(l["outerConeAngle"], (Math.PI / 3.0).toFloat())
            .coerceIn(0.01f, (Math.PI / 2.0).toFloat())
        val innerCone = finiteFloat(l["innerConeAngle"], 0f).coerceIn(0f, outerCone)
        val lDecay =
          MiniJson.asFiniteDouble(l["decay"])
            ?.takeIf { it >= 0.0 }
            ?.coerceAtMost(4.0)
            ?.toFloat()
        val lXr = MiniJson.asMap(MiniJson.asMap(l["extras"])?.get("xr"))
        val lRole =
          DaylightController.parseLightRoleFromXR(l)
            ?: DaylightController.parseLightRoleFromXR(lXr)
        val lMoods = LinkedHashMap<String, MoodLightOverride>()
        lMoods.putAll(DaylightController.parseLightMoodOverridesFromXR(lXr))
        for (mk in listOf("moods", "moodOverrides", "mood_overrides")) {
          lMoods.putAll(DaylightController.parseLightMoodOverrides(l[mk]))
        }
        parsedLights.add(
          GltfPunctualLight(
            nodeIndex = -1,
            name = MiniJson.asString(l["name"]),
            type = lType,
            color =
              floatArrayOf(
                finiteFloat(col?.getOrNull(0), 1f),
                finiteFloat(col?.getOrNull(1), 1f),
                finiteFloat(col?.getOrNull(2), 1f),
              ),
            intensity = finiteFloat(l["intensity"], 1f).coerceAtLeast(0f),
            range = finiteFloat(l["range"], 0f).coerceAtLeast(0f),
            innerConeAngle = innerCone,
            outerConeAngle = outerCone,
            shadow = parseShadowSpec(shObj),
            rectWidth = raW,
            rectHeight = raH,
            role = lRole,
            decay = lDecay,
            moodOverrides = lMoods,
          )
        )
      }
    }
    punctualLights = parsedLights
    val rawTextures = (MiniJson.asList(root["textures"]) ?: emptyList()).take(MAX_NODES)
    ktx2TextureCount =
      rawTextures.count {
        MiniJson.asMap(MiniJson.asMap(MiniJson.asMap(it)?.get("extensions"))?.get("KHR_texture_basisu")) !=
          null
      }
    webpTextureCount =
      rawTextures.count {
        MiniJson.asMap(MiniJson.asMap(MiniJson.asMap(it)?.get("extensions"))?.get("EXT_texture_webp")) !=
          null
      }
    val rawBufferViews =
      if (glbBin != null) (MiniJson.asList(root["bufferViews"]) ?: emptyList()).take(MAX_NODES)
      else emptyList()
    val rawBuffers =
      if (glbBin != null) (MiniJson.asList(root["buffers"]) ?: emptyList()).take(MAX_NODES)
      else emptyList()
    meshTriangles =
      if (glbBin != null) {
        extractMeshTriangles(meshes, accessors, rawBufferViews, rawBuffers, glbBin)
      } else {
        List(meshes.size) { null }
      }
    nodeInstanceMatrices =
      if (glbBin != null) {
        extractInstanceMatrices(
          nodes,
          nodeHasGpuInstancing,
          nodeGpuInstanceCounts,
          accessors,
          rawBufferViews,
          rawBuffers,
          glbBin,
        )
      } else {
        arrayOfNulls(n)
      }
    meshCollisionBvhs = arrayOfNulls(meshes.size)
  }

  /** Number of nodes. */
  val nodeCount: Int
    get() = nodeNames.size

  /** The glTF mesh name of [nodeIndex]'s mesh (what web events report as `mesh`), or `null`. */
  fun meshNameOfNode(nodeIndex: Int): String? =
    meshNames.getOrNull(nodeMesh.getOrElse(nodeIndex) { -1 })

  /** Material indices used by [nodeIndex]'s mesh primitives (empty for mesh-less nodes). */
  fun materialsOfNode(nodeIndex: Int): IntArray =
    meshPrimitiveMaterials.getOrNull(nodeMesh.getOrElse(nodeIndex) { -1 }) ?: IntArray(0)

  /** [nodeIndex] and all its descendants, pre-order. */
  fun subtree(nodeIndex: Int): IntArray {
    if (nodeIndex !in 0 until nodeCount) return IntArray(0)
    val out = ArrayList<Int>()
    val stack = ArrayDeque<Int>()
    stack.addLast(nodeIndex)
    while (stack.isNotEmpty()) {
      val i = stack.removeLast()
      out.add(i)
      val c = children[i]
      for (k in c.indices.reversed()) stack.addLast(c[k])
    }
    return out.toIntArray()
  }

  /**
   * Maps every glTF node to a renderer entity by walking both hierarchies from the roots. Siblings
   * are paired by position when the counts and names agree, otherwise by name, so renderers that
   * reorder or drop nodes still map what they can.
   *
   * @param rootEntities the renderer's top-level entities for the scene roots, in order.
   * @param childrenOf returns an entity's children in order.
   * @param nameOf returns an entity's name (or `null`).
   * @return the entity for each node, or [noEntity] when unmatched.
   */
  fun matchEntities(
    rootEntities: IntArray,
    childrenOf: (Int) -> IntArray,
    nameOf: (Int) -> String?,
    noEntity: Int = 0,
  ): IntArray {
    val out = IntArray(nodeCount) { noEntity }
    val stack = ArrayDeque<Pair<IntArray, IntArray>>()
    stack.addLast(sceneRoots to rootEntities)
    var visited = 0
    while (stack.isNotEmpty() && visited <= nodeCount) {
      val (nodeList, entityList) = stack.removeLast()
      for ((node, entity) in pairSiblings(nodeList, entityList, nameOf)) {
        if (out[node] != noEntity) continue
        out[node] = entity
        visited++
        stack.addLast(children[node] to childrenOf(entity))
      }
    }
    return out
  }

  private fun pairSiblings(
    nodeList: IntArray,
    entityList: IntArray,
    nameOf: (Int) -> String?,
  ): List<Pair<Int, Int>> {
    val sameShape =
      nodeList.size == entityList.size &&
        nodeList.indices.all { k ->
          val a = nodeNames[nodeList[k]]
          val b = nameOf(entityList[k])
          a == null || b == null || a == b
        }
    if (sameShape) return nodeList.indices.map { nodeList[it] to entityList[it] }
    val used = BooleanArray(entityList.size)
    val pairs = ArrayList<Pair<Int, Int>>()
    for (node in nodeList) {
      val name = nodeNames[node] ?: continue
      val k =
        entityList.indices.firstOrNull { !used[it] && nameOf(entityList[it]) == name } ?: continue
      used[k] = true
      pairs.add(node to entityList[k])
    }
    return pairs
  }

  /** Returns `true` when [node] or any of its ancestors sets `boundsIgnore: true`. */
  fun isNodeBoundsIgnored(node: Int): Boolean {
    var cur = node
    var depth = 0
    while (cur in 0 until nodeCount && depth < 64) {
      if (nodeBoundsIgnore[cur]) return true
      cur = parents[cur]
      depth++
    }
    return false
  }

  /**
   * Resolves `extras.noOcclusion` / `extras.xr.noOcclusion` on [nodeIndex] walking up to 64
   * ancestors (an explicit child `false` overrides an ancestor `true`, matching Web/Rust/iOS).
   */
  fun isNodeNoOcclusion(nodeIndex: Int): Boolean {
    var cur = nodeIndex
    var depth = 0
    while (cur in 0 until nodeCount && depth < 64) {
      val explicit = nodeRawNoOcclusion[cur]
      if (explicit != null) return explicit
      cur = parents[cur]
      depth++
    }
    return false
  }

  /** Returns `true` when [nodeIndex] declares `EXT_mesh_gpu_instancing`. */
  fun isNodeGpuInstanced(nodeIndex: Int): Boolean =
    nodeIndex in 0 until nodeCount && nodeHasGpuInstancing[nodeIndex]

  /**
   * Returns decoded local `EXT_mesh_gpu_instancing` TRS column-major 4x4 matrices (`1..64`
   * instances) for [nodeIndex], or `null` when un-instanced, outside the 64-instance cap, or backed
   * by missing/malformed buffer data.
   */
  fun gpuInstanceMatricesForNode(nodeIndex: Int): List<DoubleArray>? =
    if (nodeIndex in nodeInstanceMatrices.indices) nodeInstanceMatrices[nodeIndex] else null

  /**
   * Returns `true` when [nodeIndex] uses `EXT_mesh_gpu_instancing` and represents foliage,
   * cutout, translucent, or dense scatter geometry (`MASK`/`BLEND`, non-OPAQUE alpha < 0.99,
   * transmission > 0.01, or instance count == 0 / > 64), matching Web/Rust/iOS.
   */
  fun isNodeInstancedFoliage(nodeIndex: Int): Boolean {
    if (nodeIndex !in 0 until nodeCount || !nodeHasGpuInstancing[nodeIndex]) return false
    // Cross-platform 64-instance cap (Web/Rust/iOS/Android).
    val cnt = nodeGpuInstanceCounts[nodeIndex]
    if (cnt == 0 || cnt > 64) return true
    val mi = nodeMesh[nodeIndex]
    if (mi !in meshPrimitiveMaterials.indices) return false
    for (matIdx in meshPrimitiveMaterials[mi]) {
      if (matIdx !in materialAlphaMask.indices) continue
      if (
        materialAlphaMask[matIdx] ||
          materialAlphaBlend[matIdx] ||
          (!materialAlphaOpaque[matIdx] && materialBaseColors[matIdx][3] < 0.99f) ||
          materialTransmissive[matIdx]
      ) {
        return true
      }
    }
    return false
  }

  /**
   * Returns `true` when [nodeIndex] has at least one opaque primitive material for mirror
   * occlusion. Per glTF 2.0, `baseColorFactor[3]` is ignored when `alphaMode` is `"OPAQUE"`.
   */
  fun isNodeMirrorOccluderOpaque(nodeIndex: Int): Boolean {
    if (nodeIndex !in 0 until nodeCount) return true
    val mi = nodeMesh[nodeIndex]
    if (mi !in meshPrimitiveMaterials.indices) return true
    val mats = meshPrimitiveMaterials[mi]
    if (mats.isEmpty()) return true
    return mats.any { matIdx ->
      if (matIdx !in materialAlphaBlend.indices) {
        true
      } else {
        val translucent =
          materialAlphaBlend[matIdx] ||
            (!materialAlphaOpaque[matIdx] && materialBaseColors[matIdx][3] < 0.99f) ||
            materialTransmissive[matIdx]
        !translucent
      }
    }
  }

  /** Returns `true` when any primitive material of [nodeIndex] sets `doubleSided: true`. */
  fun isNodeDoubleSided(nodeIndex: Int): Boolean {
    if (nodeIndex !in 0 until nodeCount) return false
    val mi = nodeMesh[nodeIndex]
    if (mi !in meshPrimitiveMaterials.indices) return false
    return meshPrimitiveMaterials[mi].any { matIdx ->
      matIdx in materialDoubleSided.indices && materialDoubleSided[matIdx]
    }
  }

  /** Returns `true` when node [nodeIndex] has not opted out of collision (`xr.collider != "false"`). */
  fun isNodeColliderEnabled(nodeIndex: Int): Boolean =
    nodeIndex in nodeColliderMode.indices && nodeColliderMode[nodeIndex] != "false"

  /** Returns `true` when node [nodeIndex] declares `xr.collider` as `"only"` / `"proxy"` / `"invisible"`. */
  fun isNodeColliderOnly(nodeIndex: Int): Boolean =
    nodeIndex in nodeColliderMode.indices && nodeColliderMode[nodeIndex] == "only"

  /** Canonical `xr.collider` mode for [nodeIndex] (`"false"`, `"true"`, `"box"`, `"capsule"`, `"only"`), or `null`. */
  fun colliderModeOfNode(nodeIndex: Int): String? = nodeColliderMode.getOrNull(nodeIndex)

  /** Explicit `xr.navigable` hint for [nodeIndex] (`true` = walkable, `false` = blocked, `null` = auto slope). */
  fun navigableHintOfNode(nodeIndex: Int): Boolean? =
    when (nodeNavigableMode.getOrNull(nodeIndex)) {
      "walkable" -> true
      "blocked" -> false
      else -> null
    }

  /** Returns `true` when [nodeIndex] and all of its ancestors are visible in the static glTF hierarchy. */
  fun isNodeEffectivelyVisible(nodeIndex: Int): Boolean {
    if (nodeIndex !in 0 until nodeCount) return false
    var cur = nodeIndex
    var depth = 0
    while (cur >= 0 && depth < 64) {
      if (!nodeOwnVisible[cur]) return false
      cur = parents[cur]
      depth++
    }
    return true
  }

  /** Returns `true` when node [nodeIndex] is not marked `navigable: false | "blocked"` (physics rule). */
  fun isNodeWalkable(nodeIndex: Int): Boolean =
    nodeIndex in nodeNavigableMode.indices && nodeNavigableMode[nodeIndex] != "blocked"

  /** Returns `true` when node [nodeIndex] resolves (own or inherited) to `"walkable"`. */
  fun isNodeExplicitWalkable(nodeIndex: Int): Boolean =
    nodeIndex in nodeNavigableMode.indices && nodeNavigableMode[nodeIndex] == "walkable"

  /**
   * Returns `true` when [nodeIndex] qualifies as a tap-to-glide / hover walkable surface:
   * if [hasExplicitWalkable] is `true`, only nodes resolving to `"walkable"` (own or inherited)
   * return `true`; otherwise all non-blocked nodes return `true`.
   */
  fun isNodeGlideWalkable(nodeIndex: Int): Boolean {
    if (nodeIndex !in nodeNavigableMode.indices) return false
    val nav = nodeNavigableMode[nodeIndex]
    if (nav == "blocked") return false
    return if (hasExplicitWalkable) nav == "walkable" else true
  }

  /** Returns `true` when node [nodeIndex] declares a canonical `xr.interact` kind. */
  fun isNodeInteractive(nodeIndex: Int): Boolean =
    nodeIndex in nodeInteractKind.indices && nodeInteractKind[nodeIndex] != null

  /** Returns `true` when node [nodeIndex] declares `xr.interact == "door"`. */
  fun isNodeDoor(nodeIndex: Int): Boolean =
    nodeIndex in nodeInteractKind.indices && nodeInteractKind[nodeIndex] == "door"

  /**
   * Decoded local-space triangle positions (and optional index array) for [nodeIndex]'s glTF mesh
   * when constructed from a binary `.glb`, or `null` when unavailable.
   */
  fun meshTrianglesForNode(nodeIndex: Int): Pair<FloatArray, IntArray?>? {
    val mi = nodeMesh.getOrElse(nodeIndex) { -1 }
    return meshTriangles.getOrNull(mi)
  }

  /**
   * Lazily builds and caches a local-space 8-bin SAH BVH ([PlanarMirrorOcclusionBvh]) per glTF
   * mesh index for exact walkthrough triangle collision.
   */
  fun collisionBvhForNode(nodeIndex: Int): PlanarMirrorOcclusionBvh? {
    val mi = nodeMesh.getOrElse(nodeIndex) { -1 }
    if (mi !in meshCollisionBvhs.indices) return null
    meshCollisionBvhs[mi]?.let { return it }
    val tri = meshTriangles.getOrNull(mi) ?: return null
    val bvh = PlanarMirrorOcclusionBvh(tri.first, tri.second)
    if (bvh.triCount <= 0) return null
    meshCollisionBvhs[mi] = bvh
    return bvh
  }

  /**
   * Computes the column-major 4x4 world matrix of [nodeIndex] through its full ancestor chain.
   * Returns `null` when [nodeIndex] is invalid or hidden (unless [includeHidden] is `true`).
   */
  @JvmOverloads
  fun computeNodeWorldMatrix(nodeIndex: Int, includeHidden: Boolean = false): DoubleArray? {
    if (nodeIndex !in 0 until nodeCount) return null
    val chain = IntArray(64)
    var cur = nodeIndex
    var depth = 0
    while (cur >= 0 && depth < chain.size) {
      if (!includeHidden && !nodeOwnVisible[cur]) return null
      chain[depth++] = cur
      cur = parents[cur]
    }
    var world =
      doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0)
    for (k in depth - 1 downTo 0) {
      world = XRSpatialMath.mat4Multiply(world, nodeLocalMatrices[chain[k]], DoubleArray(16))
    }
    return world
  }

  /**
   * Computes the world-space AABB `[minX, minY, minZ, maxX, maxY, maxZ]` of [nodeIndex] by
   * transforming its de-normalized [meshBounds] through the full ancestor local-matrix chain
   * (applying any `KHR_mesh_quantization` center/scale transform). Returns `null` when the node
   * has no mesh bounds or is hidden (unless [includeHidden] is `true`).
   */
  @JvmOverloads
  fun computeNodeWorldBounds(nodeIndex: Int, includeHidden: Boolean = false): DoubleArray? {
    if (nodeIndex !in 0 until nodeCount) return null
    val mb = meshBounds.getOrNull(nodeMesh[nodeIndex]) ?: return null
    val world = computeNodeWorldMatrix(nodeIndex, includeHidden = includeHidden) ?: return null
    val wb = SpatialMeasure.computeWorldBounds(mb.copyOfRange(0, 3), mb.copyOfRange(3, 6), world)
    return doubleArrayOf(wb.min[0], wb.min[1], wb.min[2], wb.max[0], wb.max[1], wb.max[2])
  }

  /**
   * Computes the world-space AABB `(min, max)` of all visible mesh nodes excluding `boundsIgnore`
   * (with an all-visible fallback), matching Web (`three-js-view.ts`) and iOS
   * (`XRLiveRuntimeSession.sceneBoundingBox`). Returns `null` when no visible mesh declares
   * `POSITION` accessor bounds.
   */
  fun computeSceneBoundingBox(): Pair<DoubleArray, DoubleArray>? {
    var minX = Double.POSITIVE_INFINITY
    var minY = Double.POSITIVE_INFINITY
    var minZ = Double.POSITIVE_INFINITY
    var maxX = Double.NEGATIVE_INFINITY
    var maxY = Double.NEGATIVE_INFINITY
    var maxZ = Double.NEGATIVE_INFINITY
    var allMinX = Double.POSITIVE_INFINITY
    var allMinY = Double.POSITIVE_INFINITY
    var allMinZ = Double.POSITIVE_INFINITY
    var allMaxX = Double.NEGATIVE_INFINITY
    var allMaxY = Double.NEGATIVE_INFINITY
    var allMaxZ = Double.NEGATIVE_INFINITY
    val chain = IntArray(64)
    for (i in 0 until nodeCount) {
      val mb = meshBounds.getOrNull(nodeMesh[i]) ?: continue
      var cur = i
      var depth = 0
      var vis = true
      var ignored = false
      while (cur >= 0 && depth < chain.size) {
        if (!nodeOwnVisible[cur]) {
          vis = false
          break
        }
        if (nodeBoundsIgnore[cur]) ignored = true
        chain[depth++] = cur
        cur = parents[cur]
      }
      if (!vis) continue
      var world = doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0)
      for (k in depth - 1 downTo 0) {
        world = XRSpatialMath.mat4Multiply(world, nodeLocalMatrices[chain[k]], DoubleArray(16))
      }
      val wb = SpatialMeasure.computeWorldBounds(mb.copyOfRange(0, 3), mb.copyOfRange(3, 6), world)
      allMinX = minOf(allMinX, wb.min[0])
      allMinY = minOf(allMinY, wb.min[1])
      allMinZ = minOf(allMinZ, wb.min[2])
      allMaxX = maxOf(allMaxX, wb.max[0])
      allMaxY = maxOf(allMaxY, wb.max[1])
      allMaxZ = maxOf(allMaxZ, wb.max[2])
      if (!ignored) {
        minX = minOf(minX, wb.min[0])
        minY = minOf(minY, wb.min[1])
        minZ = minOf(minZ, wb.min[2])
        maxX = maxOf(maxX, wb.max[0])
        maxY = maxOf(maxY, wb.max[1])
        maxZ = maxOf(maxZ, wb.max[2])
      }
    }
    if (!minX.isFinite() && allMinX.isFinite()) {
      minX = allMinX
      minY = allMinY
      minZ = allMinZ
      maxX = allMaxX
      maxY = allMaxY
      maxZ = allMaxZ
    }
    if (!minX.isFinite()) return null
    return doubleArrayOf(minX, minY, minZ) to doubleArrayOf(maxX, maxY, maxZ)
  }

  /**
   * Computes the world-space bounding sphere `(center, radius)` of all visible mesh nodes excluding
   * `boundsIgnore` (with an all-visible fallback), matching Web (`three-view.ts`) and iOS
   * (`XRLiveRuntimeSession.sceneBounds`). Returns `null` when no visible mesh declares `POSITION`
   * accessor bounds.
   */
  fun computeSceneBounds(): Pair<DoubleArray, Double>? {
    val (minPt, maxPt) = computeSceneBoundingBox() ?: return null
    val center =
      doubleArrayOf(
        (minPt[0] + maxPt[0]) * 0.5,
        (minPt[1] + maxPt[1]) * 0.5,
        (minPt[2] + maxPt[2]) * 0.5,
      )
    val radius =
      Math.max(0.5, XRSpatialMath.len3(maxPt[0] - minPt[0], maxPt[1] - minPt[1], maxPt[2] - minPt[2]) * 0.5)
    return center to radius
  }

  /**
   * Computes `<model-viewer>`'s `idealAspect` (`ModelScene.updateFraming`) from the transformed
   * bounding-box corners of all visible mesh nodes (excluding `boundsIgnore`, with an all-visible
   * fallback). Returns `null` when no visible mesh declares `POSITION` accessor bounds.
   */
  @JvmOverloads
  fun computeIdealAspect(
    target: DoubleArray? = null,
    radius: Double? = null,
    framedFovDeg: Double = OrbitCameraState.DEFAULT_FOV_DEG,
  ): Double? {
    val corners = ArrayList<Double>()
    val allCorners = ArrayList<Double>()
    var minX = Double.POSITIVE_INFINITY
    var minY = Double.POSITIVE_INFINITY
    var minZ = Double.POSITIVE_INFINITY
    var maxX = Double.NEGATIVE_INFINITY
    var maxY = Double.NEGATIVE_INFINITY
    var maxZ = Double.NEGATIVE_INFINITY
    var allMinX = Double.POSITIVE_INFINITY
    var allMinY = Double.POSITIVE_INFINITY
    var allMinZ = Double.POSITIVE_INFINITY
    var allMaxX = Double.NEGATIVE_INFINITY
    var allMaxY = Double.NEGATIVE_INFINITY
    var allMaxZ = Double.NEGATIVE_INFINITY
    val chain = IntArray(64)
    for (i in 0 until nodeCount) {
      val mb = meshBounds.getOrNull(nodeMesh[i]) ?: continue
      var cur = i
      var depth = 0
      var vis = true
      var ignored = false
      while (cur >= 0 && depth < chain.size) {
        if (!nodeOwnVisible[cur]) {
          vis = false
          break
        }
        if (nodeBoundsIgnore[cur]) ignored = true
        chain[depth++] = cur
        cur = parents[cur]
      }
      if (!vis) continue
      var world =
        doubleArrayOf(
          1.0, 0.0, 0.0, 0.0,
          0.0, 1.0, 0.0, 0.0,
          0.0, 0.0, 1.0, 0.0,
          0.0, 0.0, 0.0, 1.0,
        )
      for (k in depth - 1 downTo 0) {
        world = XRSpatialMath.mat4Multiply(world, nodeLocalMatrices[chain[k]], DoubleArray(16))
      }
      for (c in 0 until 8) {
        val lx = if ((c and 1) != 0) mb[3] else mb[0]
        val ly = if ((c and 2) != 0) mb[4] else mb[1]
        val lz = if ((c and 4) != 0) mb[5] else mb[2]
        val wx = world[0] * lx + world[4] * ly + world[8] * lz + world[12]
        val wy = world[1] * lx + world[5] * ly + world[9] * lz + world[13]
        val wz = world[2] * lx + world[6] * ly + world[10] * lz + world[14]
        if (!wx.isFinite() || !wy.isFinite() || !wz.isFinite()) continue
        allCorners.add(wx)
        allCorners.add(wy)
        allCorners.add(wz)
        allMinX = minOf(allMinX, wx)
        allMinY = minOf(allMinY, wy)
        allMinZ = minOf(allMinZ, wz)
        allMaxX = maxOf(allMaxX, wx)
        allMaxY = maxOf(allMaxY, wy)
        allMaxZ = maxOf(allMaxZ, wz)
        if (!ignored) {
          corners.add(wx)
          corners.add(wy)
          corners.add(wz)
          minX = minOf(minX, wx)
          minY = minOf(minY, wy)
          minZ = minOf(minZ, wz)
          maxX = maxOf(maxX, wx)
          maxY = maxOf(maxY, wy)
          maxZ = maxOf(maxZ, wz)
        }
      }
    }
    val pts = if (corners.isNotEmpty()) corners else allCorners
    if (pts.isEmpty()) return null
    val bMinX = if (corners.isNotEmpty()) minX else allMinX
    val bMinY = if (corners.isNotEmpty()) minY else allMinY
    val bMinZ = if (corners.isNotEmpty()) minZ else allMinZ
    val bMaxX = if (corners.isNotEmpty()) maxX else allMaxX
    val bMaxY = if (corners.isNotEmpty()) maxY else allMaxY
    val bMaxZ = if (corners.isNotEmpty()) maxZ else allMaxZ
    val hasTarget =
      target != null &&
        target.size >= 3 &&
        target[0].isFinite() &&
        target[1].isFinite() &&
        target[2].isFinite()
    val fc =
      if (target != null && hasTarget) doubleArrayOf(target[0], target[1], target[2])
      else doubleArrayOf((bMinX + bMaxX) * 0.5, (bMinY + bMaxY) * 0.5, (bMinZ + bMaxZ) * 0.5)
    val pointArray = DoubleArray(pts.size) { pts[it] }
    var maxDist = 0.0
    var j = 0
    while (j + 2 < pointArray.size) {
      val d =
        XRSpatialMath.len3(
          pointArray[j] - fc[0],
          pointArray[j + 1] - fc[1],
          pointArray[j + 2] - fc[2],
        )
      if (d > maxDist) maxDist = d
      j += 3
    }
    val defaultR =
      if (hasTarget) Math.max(0.5, maxDist)
      else Math.max(0.5, XRSpatialMath.len3(bMaxX - bMinX, bMaxY - bMinY, bMaxZ - bMinZ) * 0.5)
    val r =
      if (radius != null && radius.isFinite() && radius > 1e-6) Math.max(radius, maxDist)
      else defaultR
    return OrbitCameraState.computeIdealAspect(pointArray, fc, r, framedFovDeg)
  }

  private fun isAncestorOrSelf(candidate: Int, node: Int): Boolean {
    var cur = node
    var depth = 0
    while (cur >= 0 && depth <= MAX_NODES) {
      if (cur == candidate) return true
      cur = parents[cur]
      depth++
    }
    return false
  }

  companion object {
    /** Upper bound on indexed nodes / meshes (matches the native compiler's node cap order). */
    const val MAX_NODES: Int = 65_536
    /** Upper bound on skins per scene (matches `MAX_SKINS_PER_SCENE`). */
    const val MAX_SKINS: Int = 32
    /** Upper bound on joints per skin (matches `MAX_BONES_PER_SKIN`). */
    const val MAX_BONES_PER_SKIN: Int = 128

    /**
     * De-normalizes a glTF 2.0 (§3.7.2.1) integer accessor value (e.g. `KHR_mesh_quantization`
     * `accessor.min`/`max` when `normalized == true`).
     */
    @JvmStatic
    fun denormalizeAccessorValue(value: Double, componentType: Int, normalized: Boolean): Double {
      if (!normalized) return value
      return when (componentType) {
        5120 -> maxOf(value / 127.0, -1.0)    // BYTE (Int8)
        5121 -> value / 255.0                  // UNSIGNED_BYTE (Uint8)
        5122 -> maxOf(value / 32767.0, -1.0)   // SHORT (Int16)
        5123 -> value / 65535.0                // UNSIGNED_SHORT (Uint16)
        5125 -> value / 4_294_967_295.0        // UNSIGNED_INT (Uint32)
        else -> value
      }
    }

    /** Builds an index from a binary glTF, or `null` when [glb] is not a valid `.glb`. */
    @JvmStatic
    fun fromGlb(glb: ByteBuffer): GltfSceneIndex? {
      val json = XRLiveSceneCoreHelper.extractGlbJsonChunk(glb) ?: return null
      val bin = XRLiveSceneCoreHelper.extractGlbBinaryChunk(glb)
      return GltfSceneIndex(json, bin)
    }

    private const val MAX_TRIANGLES_PER_MESH = 500_000
    private const val MAX_VERTICES_PER_MESH = MAX_TRIANGLES_PER_MESH * 3

    private fun exactInt(v: Any?): Int? {
      val d = MiniJson.asFiniteDouble(v) ?: return null
      if (d != Math.floor(d) || d < Int.MIN_VALUE.toDouble() || d > Int.MAX_VALUE.toDouble()) {
        return null
      }
      return d.toInt()
    }

    private fun exactNonNegInt(v: Any?): Int? {
      val n = exactInt(v) ?: return null
      return if (n >= 0) n else null
    }

    private fun optionalExactInt(map: Map<String, Any?>, key: String, defaultValue: Int = 0): Int? {
      val raw = map[key] ?: return defaultValue
      return exactNonNegInt(raw)
    }

    private fun growFloatArray(buf: FloatArray, minSize: Int): FloatArray {
      if (minSize <= buf.size) return buf
      var cap = if (buf.isEmpty()) 256 else buf.size
      while (cap < minSize) cap = if (cap <= Int.MAX_VALUE / 2) cap * 2 else minSize
      return buf.copyOf(cap)
    }

    private fun growIntArray(buf: IntArray, minSize: Int): IntArray {
      if (minSize <= buf.size) return buf
      var cap = if (buf.isEmpty()) 256 else buf.size
      while (cap < minSize) cap = if (cap <= Int.MAX_VALUE / 2) cap * 2 else minSize
      return buf.copyOf(cap)
    }

    private fun extractMeshTriangles(
      meshes: List<Any?>,
      accessors: List<Any?>,
      bufferViews: List<Any?>,
      buffers: List<Any?>,
      bin: ByteArray,
    ): List<Pair<FloatArray, IntArray?>?> {
      if (meshes.isEmpty() || accessors.isEmpty() || bufferViews.isEmpty() || bin.isEmpty()) {
        return List(meshes.size) { null }
      }
      val buf0 = MiniJson.asMap(buffers.firstOrNull())
      val binBuffer0Valid =
        if (buf0 == null || buf0["uri"] != null) {
          false
        } else {
          val exts = MiniJson.asMap(buf0["extensions"])
          val isFallback =
            MiniJson.asMap(exts?.get("EXT_meshopt_compression"))?.get("fallback") == true ||
              MiniJson.asMap(exts?.get("KHR_meshopt_compression"))?.get("fallback") == true
          !isFallback
        }
      val decodedBvs = HashMap<Int, Pair<ByteArray, Int>>()

      fun resolveBufferView(bvIdx: Int): Pair<ByteArray, Int>? {
        val bv = MiniJson.asMap(bufferViews.getOrNull(bvIdx)) ?: return null
        decodedBvs[bvIdx]?.let { return it }
        val declaredStride = optionalExactInt(bv, "byteStride") ?: return null
        val exts = MiniJson.asMap(bv["extensions"])
        val mopt =
          MiniJson.asMap(exts?.get("EXT_meshopt_compression"))
            ?: MiniJson.asMap(exts?.get("KHR_meshopt_compression"))
        if (mopt != null) {
          if (!binBuffer0Valid) return null
          val bufIdx = optionalExactInt(mopt, "buffer") ?: return null
          val mOff = optionalExactInt(mopt, "byteOffset") ?: return null
          val mLen = exactNonNegInt(mopt["byteLength"]) ?: return null
          val mStride = exactNonNegInt(mopt["byteStride"]) ?: return null
          val mCount = exactNonNegInt(mopt["count"]) ?: return null
          val mMode = MiniJson.asString(mopt["mode"]) ?: return null
          val rawFilter = mopt["filter"]
          val mFilter =
            if (rawFilter == null) "NONE" else (MiniJson.asString(rawFilter) ?: return null)
          if (bufIdx != 0 || mStride <= 0 || mLen > bin.size || mOff > bin.size - mLen) return null
          val slice = bin.copyOfRange(mOff, mOff + mLen)
          val decoded =
            try {
              MeshoptDecoder.decodeBuffer(slice, mCount, mStride, mMode, mFilter)
            } catch (_: Throwable) {
              return null
            }
          val entry = decoded to (if (declaredStride > 0) declaredStride else mStride)
          decodedBvs[bvIdx] = entry
          return entry
        }
        if (!binBuffer0Valid) return null
        val bufIdx = optionalExactInt(bv, "buffer") ?: return null
        val off = optionalExactInt(bv, "byteOffset") ?: return null
        val len = exactNonNegInt(bv["byteLength"]) ?: return null
        if (bufIdx != 0 || len > bin.size || off > bin.size - len) return null
        val slice = bin.copyOfRange(off, off + len)
        val entry = slice to declaredStride
        decodedBvs[bvIdx] = entry
        return entry
      }

      fun readPositions(accIdx: Int): FloatArray? {
        val acc = MiniJson.asMap(accessors.getOrNull(accIdx)) ?: return null
        if (acc["sparse"] != null || MiniJson.asString(acc["type"]) != "VEC3") return null
        val compType = exactNonNegInt(acc["componentType"]) ?: return null
        val count = exactNonNegInt(acc["count"]) ?: return null
        if (count <= 0 || count > MAX_VERTICES_PER_MESH) return null
        val bvIdx = exactNonNegInt(acc["bufferView"]) ?: return null
        val (data, bvStride) = resolveBufferView(bvIdx) ?: return null
        val compSize =
          when (compType) {
            5120, 5121 -> 1
            5122, 5123 -> 2
            5126 -> 4
            else -> return null
          }
        val elemBytes = 3 * compSize
        val stride = if (bvStride > 0) bvStride else elemBytes
        if (stride < elemBytes || stride > 4096) return null
        val accOff = optionalExactInt(acc, "byteOffset") ?: return null
        val lastEnd = accOff.toLong() + (count - 1).toLong() * stride.toLong() + elemBytes.toLong()
        if (lastEnd > data.size.toLong()) return null
        val normalized = acc["normalized"] == true
        val buf = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        val out = FloatArray(count * 3)
        for (i in 0 until count) {
          val baseOff = accOff + i * stride
          for (c in 0 until 3) {
            val o = baseOff + c * compSize
            val valF =
              when (compType) {
                5126 -> buf.getFloat(o)
                5120 -> denormalizeAccessorValue(buf.get(o).toDouble(), 5120, normalized).toFloat()
                5121 -> denormalizeAccessorValue((buf.get(o).toInt() and 0xFF).toDouble(), 5121, normalized).toFloat()
                5122 -> denormalizeAccessorValue(buf.getShort(o).toDouble(), 5122, normalized).toFloat()
                5123 -> denormalizeAccessorValue((buf.getShort(o).toInt() and 0xFFFF).toDouble(), 5123, normalized).toFloat()
                else -> return null
              }
            if (!valF.isFinite()) return null
            out[i * 3 + c] = valF
          }
        }
        return out
      }

      fun readIndices(accIdx: Int): IntArray? {
        val acc = MiniJson.asMap(accessors.getOrNull(accIdx)) ?: return null
        if (acc["sparse"] != null || MiniJson.asString(acc["type"]) != "SCALAR" || acc["normalized"] == true) {
          return null
        }
        val compType = exactNonNegInt(acc["componentType"]) ?: return null
        val count = exactNonNegInt(acc["count"]) ?: return null
        if (count < 3 || count > MAX_TRIANGLES_PER_MESH * 3) return null
        val bvIdx = exactNonNegInt(acc["bufferView"]) ?: return null
        val (data, bvStride) = resolveBufferView(bvIdx) ?: return null
        val compSize =
          when (compType) {
            5121 -> 1
            5123 -> 2
            5125 -> 4
            else -> return null
          }
        val stride = if (bvStride > 0) bvStride else compSize
        if (stride < compSize || stride > 4096) return null
        val accOff = optionalExactInt(acc, "byteOffset") ?: return null
        val lastEnd = accOff.toLong() + (count - 1).toLong() * stride.toLong() + compSize.toLong()
        if (lastEnd > data.size.toLong()) return null
        val buf = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        val out = IntArray(count)
        for (i in 0 until count) {
          val o = accOff + i * stride
          out[i] =
            when (compType) {
              5121 -> buf.get(o).toInt() and 0xFF
              5123 -> buf.getShort(o).toInt() and 0xFFFF
              5125 -> buf.getInt(o)
              else -> return null
            }
        }
        return out
      }

      return meshes.map { rawMesh ->
        val prims = MiniJson.asList(MiniJson.asMap(rawMesh)?.get("primitives"))
        if (prims.isNullOrEmpty()) return@map null
        var posBuf = FloatArray(0)
        var posLen = 0
        var idxBuf = IntArray(0)
        var idxLen = 0
        val posAccBase = HashMap<Int, Int>()
        val posAccVertCount = HashMap<Int, Int>()
        var mergedVertCount = 0
        var totalTris = 0
        var meshComplete = true
        var fastResult: Pair<FloatArray, IntArray?>? = null

        for (rawPrim in prims) {
          val prim = MiniJson.asMap(rawPrim)
          if (prim == null) {
            meshComplete = false
            break
          }
          val mode = optionalExactInt(prim, "mode", defaultValue = 4)
          if (mode == null) {
            meshComplete = false
            break
          }
          // Skip non-surface primitives (POINTS=0, LINES=1, LINE_LOOP=2, LINE_STRIP=3).
          if (mode == 0 || mode == 1 || mode == 2 || mode == 3) continue
          // Any other non-TRIANGLES surface primitive (e.g. TRIANGLE_STRIP/FAN) forces box fallback.
          if (mode != 4) {
            meshComplete = false
            break
          }
          val primExts = MiniJson.asMap(prim["extensions"])
          if (primExts != null && primExts["KHR_draco_mesh_compression"] != null) {
            meshComplete = false
            break
          }
          val attrs = MiniJson.asMap(prim["attributes"])
          val posAcc = attrs?.let { exactNonNegInt(it["POSITION"]) }
          if (posAcc == null) {
            meshComplete = false
            break
          }
          val rawIdx = prim["indices"]
          val idxAcc: Int?
          if (rawIdx == null) {
            idxAcc = null
          } else {
            val parsedIdx = exactNonNegInt(rawIdx)
            if (parsedIdx == null) {
              meshComplete = false
              break
            }
            idxAcc = parsedIdx
          }

          val existingBase = posAccBase[posAcc]
          val decodedPos: FloatArray?
          val baseVert: Int
          val vertCount: Int
          if (existingBase != null) {
            decodedPos = null
            baseVert = existingBase
            vertCount = posAccVertCount[posAcc] ?: 0
          } else {
            val positions = readPositions(posAcc)
            if (positions == null) {
              meshComplete = false
              break
            }
            val vc = positions.size / 3
            if (vc < 3 || vc > MAX_VERTICES_PER_MESH - mergedVertCount) {
              meshComplete = false
              break
            }
            decodedPos = positions
            baseVert = mergedVertCount
            vertCount = vc
          }

          if (idxAcc != null) {
            val indices = readIndices(idxAcc)
            if (indices == null) {
              meshComplete = false
              break
            }
            val triCount = indices.size / 3
            if (triCount <= 0 || triCount > MAX_TRIANGLES_PER_MESH - totalTris) {
              meshComplete = false
              break
            }
            val usedIdxCount = triCount * 3
            var indicesValid = true
            for (k in 0 until usedIdxCount) {
              if (indices[k] !in 0 until vertCount) {
                indicesValid = false
                break
              }
            }
            if (!indicesValid) {
              meshComplete = false
              break
            }
            if (prims.size == 1 && decodedPos != null) {
              val trimmedIdx = if (indices.size == usedIdxCount) indices else indices.copyOf(usedIdxCount)
              fastResult = decodedPos to trimmedIdx
              mergedVertCount += vertCount
              posAccBase[posAcc] = baseVert
              posAccVertCount[posAcc] = vertCount
              totalTris += triCount
            } else {
              if (decodedPos != null) {
                posBuf = growFloatArray(posBuf, posLen + decodedPos.size)
                System.arraycopy(decodedPos, 0, posBuf, posLen, decodedPos.size)
                posLen += decodedPos.size
                mergedVertCount += vertCount
                posAccBase[posAcc] = baseVert
                posAccVertCount[posAcc] = vertCount
              }
              idxBuf = growIntArray(idxBuf, idxLen + usedIdxCount)
              for (k in 0 until usedIdxCount) {
                idxBuf[idxLen + k] = baseVert + indices[k]
              }
              idxLen += usedIdxCount
              totalTris += triCount
            }
          } else {
            val triCount = vertCount / 3
            if (triCount <= 0 || triCount > MAX_TRIANGLES_PER_MESH - totalTris) {
              meshComplete = false
              break
            }
            if (prims.size == 1 && decodedPos != null) {
              val usedFloats = triCount * 9
              val trimmedPos = if (decodedPos.size == usedFloats) decodedPos else decodedPos.copyOf(usedFloats)
              fastResult = trimmedPos to null
              mergedVertCount += vertCount
              posAccBase[posAcc] = baseVert
              posAccVertCount[posAcc] = vertCount
              totalTris += triCount
            } else {
              if (decodedPos != null) {
                posBuf = growFloatArray(posBuf, posLen + decodedPos.size)
                System.arraycopy(decodedPos, 0, posBuf, posLen, decodedPos.size)
                posLen += decodedPos.size
                mergedVertCount += vertCount
                posAccBase[posAcc] = baseVert
                posAccVertCount[posAcc] = vertCount
              }
              val usedIdxCount = triCount * 3
              idxBuf = growIntArray(idxBuf, idxLen + usedIdxCount)
              for (k in 0 until usedIdxCount) {
                idxBuf[idxLen + k] = baseVert + k
              }
              idxLen += usedIdxCount
              totalTris += triCount
            }
          }
        }
        if (!meshComplete || totalTris <= 0) {
          null
        } else if (fastResult != null) {
          fastResult
        } else {
          val posArr = if (posLen == posBuf.size) posBuf else posBuf.copyOf(posLen)
          val idxArr =
            if (idxLen == 0) {
              null
            } else if (idxLen == idxBuf.size) {
              idxBuf
            } else {
              idxBuf.copyOf(idxLen)
            }
          posArr to idxArr
        }
      }
    }

    private fun extractInstanceMatrices(
      nodes: List<Any?>,
      nodeHasGpuInstancing: BooleanArray,
      nodeGpuInstanceCounts: IntArray,
      accessors: List<Any?>,
      bufferViews: List<Any?>,
      buffers: List<Any?>,
      bin: ByteArray,
    ): Array<List<DoubleArray>?> {
      val result = arrayOfNulls<List<DoubleArray>>(nodes.size)
      if (nodes.isEmpty() || accessors.isEmpty() || bufferViews.isEmpty() || bin.isEmpty()) {
        return result
      }
      val buf0 = MiniJson.asMap(buffers.firstOrNull())
      val binBuffer0Valid =
        if (buf0 == null || buf0["uri"] != null) {
          false
        } else {
          val exts = MiniJson.asMap(buf0["extensions"])
          val isFallback =
            MiniJson.asMap(exts?.get("EXT_meshopt_compression"))?.get("fallback") == true ||
              MiniJson.asMap(exts?.get("KHR_meshopt_compression"))?.get("fallback") == true
          !isFallback
        }
      val decodedBvs = HashMap<Int, Pair<ByteArray, Int>>()

      fun resolveBufferView(bvIdx: Int): Pair<ByteArray, Int>? {
        val bv = MiniJson.asMap(bufferViews.getOrNull(bvIdx)) ?: return null
        decodedBvs[bvIdx]?.let { return it }
        val declaredStride = optionalExactInt(bv, "byteStride") ?: return null
        val exts = MiniJson.asMap(bv["extensions"])
        val mopt =
          MiniJson.asMap(exts?.get("EXT_meshopt_compression"))
            ?: MiniJson.asMap(exts?.get("KHR_meshopt_compression"))
        if (mopt != null) {
          if (!binBuffer0Valid) return null
          val bufIdx = optionalExactInt(mopt, "buffer") ?: return null
          val mOff = optionalExactInt(mopt, "byteOffset") ?: return null
          val mLen = exactNonNegInt(mopt["byteLength"]) ?: return null
          val mStride = exactNonNegInt(mopt["byteStride"]) ?: return null
          val mCount = exactNonNegInt(mopt["count"]) ?: return null
          val mMode = MiniJson.asString(mopt["mode"]) ?: return null
          val rawFilter = mopt["filter"]
          val mFilter =
            if (rawFilter == null) "NONE" else (MiniJson.asString(rawFilter) ?: return null)
          if (bufIdx != 0 || mStride <= 0 || mLen > bin.size || mOff > bin.size - mLen) return null
          val slice = bin.copyOfRange(mOff, mOff + mLen)
          val decoded =
            try {
              MeshoptDecoder.decodeBuffer(slice, mCount, mStride, mMode, mFilter)
            } catch (_: Throwable) {
              return null
            }
          val entry = decoded to (if (declaredStride > 0) declaredStride else mStride)
          decodedBvs[bvIdx] = entry
          return entry
        }
        if (!binBuffer0Valid) return null
        val bufIdx = optionalExactInt(bv, "buffer") ?: return null
        val off = optionalExactInt(bv, "byteOffset") ?: return null
        val len = exactNonNegInt(bv["byteLength"]) ?: return null
        if (bufIdx != 0 || len > bin.size || off > bin.size - len) return null
        val slice = bin.copyOfRange(off, off + len)
        val entry = slice to declaredStride
        decodedBvs[bvIdx] = entry
        return entry
      }

      fun readInstVec(accIdx: Int, expectedType: String, comps: Int): DoubleArray? {
        val acc = MiniJson.asMap(accessors.getOrNull(accIdx)) ?: return null
        if (acc["sparse"] != null || MiniJson.asString(acc["type"]) != expectedType) return null
        val compType = exactNonNegInt(acc["componentType"]) ?: return null
        val count = exactNonNegInt(acc["count"]) ?: return null
        if (count <= 0 || count > 64) return null
        val bvIdx = exactNonNegInt(acc["bufferView"]) ?: return null
        val (data, bvStride) = resolveBufferView(bvIdx) ?: return null
        val compSize =
          when (compType) {
            5120, 5121 -> 1
            5122, 5123 -> 2
            5126 -> 4
            else -> return null
          }
        val elemBytes = comps * compSize
        val stride = if (bvStride > 0) bvStride else elemBytes
        if (stride < elemBytes || stride > 4096) return null
        val accOff = optionalExactInt(acc, "byteOffset") ?: return null
        val lastEnd = accOff.toLong() + (count - 1).toLong() * stride.toLong() + elemBytes.toLong()
        if (lastEnd > data.size.toLong()) return null
        val normalized = acc["normalized"] == true
        val buf = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        val out = DoubleArray(count * comps)
        for (i in 0 until count) {
          val baseOff = accOff + i * stride
          for (c in 0 until comps) {
            val o = baseOff + c * compSize
            val v =
              when (compType) {
                5126 -> buf.getFloat(o).toDouble()
                5120 -> denormalizeAccessorValue(buf.get(o).toDouble(), 5120, normalized)
                5121 -> denormalizeAccessorValue((buf.get(o).toInt() and 0xFF).toDouble(), 5121, normalized)
                5122 -> denormalizeAccessorValue(buf.getShort(o).toDouble(), 5122, normalized)
                5123 -> denormalizeAccessorValue((buf.getShort(o).toInt() and 0xFFFF).toDouble(), 5123, normalized)
                else -> return null
              }
            if (!v.isFinite()) return null
            out[i * comps + c] = v
          }
        }
        return out
      }

      for (i in nodes.indices) {
        if (!nodeHasGpuInstancing[i]) continue
        val cntHint = nodeGpuInstanceCounts[i]
        if (cntHint == 0 || cntHint > 64) continue
        val node = MiniJson.asMap(nodes[i]) ?: continue
        val exts = MiniJson.asMap(node["extensions"]) ?: continue
        val instExt = MiniJson.asMap(exts["EXT_mesh_gpu_instancing"]) ?: continue
        val instAttrs = MiniJson.asMap(instExt["attributes"]) ?: continue
        val hasT = instAttrs["TRANSLATION"] != null
        val hasR = instAttrs["ROTATION"] != null
        val hasS = instAttrs["SCALE"] != null
        if (!hasT && !hasR && !hasS) continue

        var tVals: DoubleArray? = null
        var rVals: DoubleArray? = null
        var sVals: DoubleArray? = null
        var instCount = -1
        var ok = true

        if (hasT) {
          val ai = exactNonNegInt(instAttrs["TRANSLATION"])
          val vals = if (ai != null) readInstVec(ai, "VEC3", 3) else null
          if (vals == null) {
            ok = false
          } else {
            tVals = vals
            instCount = vals.size / 3
          }
        }
        if (ok && hasR) {
          val ai = exactNonNegInt(instAttrs["ROTATION"])
          val vals = if (ai != null) readInstVec(ai, "VEC4", 4) else null
          val c = if (vals != null) vals.size / 4 else -1
          if (vals == null || (instCount >= 0 && instCount != c)) {
            ok = false
          } else {
            rVals = vals
            instCount = c
          }
        }
        if (ok && hasS) {
          val ai = exactNonNegInt(instAttrs["SCALE"])
          val vals = if (ai != null) readInstVec(ai, "VEC3", 3) else null
          val c = if (vals != null) vals.size / 3 else -1
          if (vals == null || (instCount >= 0 && instCount != c)) {
            ok = false
          } else {
            sVals = vals
            instCount = c
          }
        }
        if (!ok || instCount <= 0 || instCount > 64) continue

        val mats = ArrayList<DoubleArray>(instCount)
        for (k in 0 until instCount) {
          val tx = if (tVals != null) tVals[k * 3] else 0.0
          val ty = if (tVals != null) tVals[k * 3 + 1] else 0.0
          val tz = if (tVals != null) tVals[k * 3 + 2] else 0.0
          var qx = if (rVals != null) rVals[k * 4] else 0.0
          var qy = if (rVals != null) rVals[k * 4 + 1] else 0.0
          var qz = if (rVals != null) rVals[k * 4 + 2] else 0.0
          var qw = if (rVals != null) rVals[k * 4 + 3] else 1.0
          val qLen = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
          if (qLen > 1e-8) {
            qx /= qLen; qy /= qLen; qz /= qLen; qw /= qLen
          } else {
            qx = 0.0; qy = 0.0; qz = 0.0; qw = 1.0
          }
          val sx = if (sVals != null) sVals[k * 3] else 1.0
          val sy = if (sVals != null) sVals[k * 3 + 1] else 1.0
          val sz = if (sVals != null) sVals[k * 3 + 2] else 1.0
          val xx = qx * qx; val yy = qy * qy; val zz = qz * qz
          val xy = qx * qy; val xz = qx * qz; val yz = qy * qz
          val wx = qw * qx; val wy = qw * qy; val wz = qw * qz
          mats.add(
            doubleArrayOf(
              (1.0 - 2.0 * (yy + zz)) * sx, (2.0 * (xy + wz)) * sx, (2.0 * (xz - wy)) * sx, 0.0,
              (2.0 * (xy - wz)) * sy, (1.0 - 2.0 * (xx + zz)) * sy, (2.0 * (yz + wx)) * sy, 0.0,
              (2.0 * (xz + wy)) * sz, (2.0 * (yz - wx)) * sz, (1.0 - 2.0 * (xx + yy)) * sz, 0.0,
              tx, ty, tz, 1.0,
            )
          )
        }
        result[i] = mats
      }
      return result
    }

    private fun parseSceneBloom(raw: Any?): XRBloomTrait? {
      if (raw == null || raw == false) return null
      if (raw == true) {
        return XRBloomTrait(enabled = true, strength = 0.35, threshold = 0.85, radius = 0.4)
      }
      if (raw is Number) {
        val s = raw.toDouble()
        return if (s.isFinite() && s > 0.0) {
          XRBloomTrait(
            enabled = true,
            strength = s.coerceIn(0.0, 5.0),
            threshold = 0.85,
            radius = 0.4,
          )
        } else {
          null
        }
      }
      val m = MiniJson.asMap(raw) ?: return null
      if (m["enabled"] == false) return null
      val s = MiniJson.asFiniteDouble(m["strength"] ?: m["intensity"]) ?: 0.35
      if (s <= 0.0) return null
      val th = (MiniJson.asFiniteDouble(m["threshold"]) ?: 0.85).coerceIn(0.0, 4.0)
      val rad = (MiniJson.asFiniteDouble(m["radius"]) ?: 0.4).coerceIn(0.0, 2.0)
      return XRBloomTrait(
        enabled = true,
        strength = s.coerceIn(0.0, 5.0),
        threshold = th,
        radius = rad,
      )
    }

    private fun index(v: Any?, size: Int): Int {
      val d = v as? Double ?: return -1
      if (!d.isFinite() || d < 0 || d != Math.floor(d) || d >= size.toDouble()) return -1
      return d.toInt()
    }

    private fun finiteFloat(v: Any?, fallback: Float): Float {
      val d = v as? Double ?: return fallback
      return if (d.isFinite()) d.toFloat() else fallback
    }

    internal fun readAuthoredNoOcclusion(
      nodeExtras: Map<String, Any?>?,
      scExt: Map<String, Any?>?,
      meshExtras: Map<String, Any?>?,
    ): Boolean? {
      (nodeExtras?.get("noOcclusion") as? Boolean)?.let { return it }
      (MiniJson.asMap(nodeExtras?.get("xr"))?.get("noOcclusion") as? Boolean)?.let { return it }
      (scExt?.get("noOcclusion") as? Boolean)?.let { return it }
      (meshExtras?.get("noOcclusion") as? Boolean)?.let { return it }
      (MiniJson.asMap(meshExtras?.get("xr"))?.get("noOcclusion") as? Boolean)?.let { return it }
      return null
    }

    internal fun readAuthoredCastShadow(extras: Map<String, Any?>?): Boolean? {
      if (extras == null) return null
      val sh = MiniJson.asMap(extras["shadow"])
      (sh?.get("cast") as? Boolean)?.let { return it }
      (extras["castShadow"] as? Boolean)?.let { return it }
      val xr = MiniJson.asMap(extras["xr"])
      if (xr != null) {
        (MiniJson.asMap(xr["shadow"])?.get("cast") as? Boolean)?.let { return it }
        (xr["castShadow"] as? Boolean)?.let { return it }
      }
      return null
    }

    internal fun readAuthoredReceiveShadow(extras: Map<String, Any?>?): Boolean? {
      if (extras == null) return null
      val sh = MiniJson.asMap(extras["shadow"])
      (sh?.get("receive") as? Boolean)?.let { return it }
      (extras["receiveShadow"] as? Boolean)?.let { return it }
      val xr = MiniJson.asMap(extras["xr"])
      if (xr != null) {
        (MiniJson.asMap(xr["shadow"])?.get("receive") as? Boolean)?.let { return it }
        (xr["receiveShadow"] as? Boolean)?.let { return it }
      }
      return null
    }

    private fun parseShadowSpec(shObj: Map<String, Any?>?): GltfShadowSpec? {
      if (shObj == null || shObj["cast"] != true) return null
      val rawSize = finiteFloat(shObj["mapSize"] ?: shObj["map_size"], 1024f).toInt()
      val mapSize =
        when {
          rawSize <= 384 -> 256
          rawSize <= 768 -> 512
          rawSize <= 1536 -> 1024
          else -> 2048
        }
      val bias = finiteFloat(shObj["bias"], -0.0005f).coerceIn(-0.05f, 0.05f)
      val rawNb = (shObj["normalBias"] ?: shObj["normal_bias"])
        .let { it as? Number }
        ?.toFloat()
        ?.takeIf { it.isFinite() }
      val maxNb = RenderScalePolicy.MAX_EXPLICIT_SHADOW_NORMAL_BIAS
      // Three.js `LightShadow` defaults `normalBias` to 0; treat only finite `> 0` as explicit.
      val explicitNormalBias = rawNb?.takeIf { it > 0f }?.coerceIn(0f, maxNb)
      val normalBias = (rawNb ?: 0.015f).coerceIn(0f, maxNb)
      val radius = finiteFloat(shObj["radius"], 1.5f).coerceIn(0f, 8f)
      val lightSize =
        finiteFloat(shObj["lightSize"] ?: shObj["light_size"], 0.15f).coerceIn(0.01f, 5f)
      return GltfShadowSpec(
        cast = true,
        mapSize = mapSize,
        bias = bias,
        normalBias = normalBias,
        radius = radius,
        lightSize = lightSize,
        explicitNormalBias = explicitNormalBias,
      )
    }
  }
}
