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
import java.nio.charset.StandardCharsets

/** Normalized `orbit` trait (see `parseOrbit()` in `xr-trait-schema.ts`). */
data class XROrbitTrait(
  /** Named target node (or `"head"`), or `null` when [targetPosition] is used. */
  val targetName: String? = null,
  /** Literal scene-space orbit center, used when [targetName] is `null`. */
  val targetPosition: List<Double> = listOf(0.0, 0.0, 0.0),
  val radius: Double = 0.5,
  /** Angular speed in radians per second. */
  val speed: Double = 0.5,
  val height: Double = 0.0,
  val phase: Double = 0.0,
  val faceCenter: Boolean = false,
)

/** Normalized manipulation `handles` trait. */
data class XRHandlesTrait(
  /** `"y"` (pedestal yaw handle enabled) or `"none"`. */
  val rotateAxis: String = "y",
  val minScale: Double = 0.1,
  val maxScale: Double = 10.0,
)

/** Normalized `particles` trait. */
data class XRParticlesTrait(
  /** One of `rain`, `snow`, `sparks`, `confetti`. */
  val preset: String = "rain",
  val count: Int = 600,
  /** Emitter volume size (x, y, z) in meters. */
  val area: List<Double> = listOf(2.0, 2.0, 2.0),
  val speed: Double = 1.0,
)

/** Normalized `holdToAsk` trait. */
data class XRHoldToAskTrait(val prompt: String = "What is this?", val holdMs: Double = 600.0)

/** Normalized `worldUnderstanding` trait. */
data class XRWorldUnderstandingTrait(
  val planes: Boolean = true,
  val meshes: Boolean = false,
  val reticle: Boolean = false,
  val objects: Boolean = false,
)

/** Normalized spatial `audio` trait. */
data class XRSpatialAudioTrait(
  val src: String,
  val refDistance: Double = 1.0,
  val loop: Boolean = false,
)

/** Normalized 3D positional/directional `audioEmitter` trait (`spatial-audio`). */
data class XRAudioEmitterTrait(
  val preset: String? = null,
  val src: String? = null,
  val type: String = "positional",
  val volume: Double = 0.6,
  val pitch: Double = 1.0,
  val loop: Boolean = true,
  val autoplay: Boolean = true,
  val distanceModel: String = "inverse",
  val refDistance: Double = 1.0,
  val maxDistance: Double = 25.0,
  val rolloffFactor: Double = 1.0,
  val coneInnerAngle: Double = 360.0,
  val coneOuterAngle: Double = 360.0,
  val coneOuterGain: Double = 0.0,
  val playOnSelect: Boolean = false,
)

/** Authored point-to-point dimension callout with extension lines. */
data class XRDimensionPointSpec(
  val from: List<Double>,
  val to: List<Double>,
  val label: String? = null,
  val offset: Double? = null,
  val unit: String? = null,
  val scale: Double? = null,
)

/** Normalized `dimensions` trait (`spatial-measure`). */
data class XRDimensionsTrait(
  val enabled: Boolean = true,
  /** One of `m`, `cm`, `mm`, `um`, `nm`, `angstrom`, `in`, `ft-in`, `auto`. */
  val unit: String = "auto",
  /** Subset of `["x", "y", "z"]` in canonical order (may be empty when [points] is non-empty). */
  val axes: List<String> = listOf("x", "y", "z"),
  val color: String = "#38bdf8",
  val showOnSelect: Boolean = false,
  /** Display-to-source scale multiplier applied to scene meters before formatting (default `1`). */
  val scale: Double = 1.0,
  /** Optional authored point-to-point dimension callouts in node-local space. */
  val points: List<XRDimensionPointSpec> = emptyList(),
)

/** Normalized `snapTo` trait (`magnetic-snap`). */
data class XRSnapToTrait(
  /** Cartesian grid step `(x, y, z)` in meters, or `null` when grid snapping is disabled. */
  val grid: List<Double>? = null,
  val angleDeg: Double = 0.0,
  /** One of `none`, `floor`, `wall`, `ceiling`, `any`. */
  val surface: String = "none",
  val socketTag: String = "",
  val radius: Double = 0.15,
)

/** Normalized `snapSocket` trait (`magnetic-snap`). */
data class XRSnapSocketTrait(
  val tag: String,
  val radius: Double = 0.15,
  val alignRotation: Boolean = true,
  val highlightColor: String = "#22c55e",
)

/** Normalized `gaze` trait (`gaze-dwell`). */
data class XRGazeTrait(
  val enabled: Boolean = true,
  val dwellMs: Int = 1200,
  val repeat: Boolean = false,
  /** `"select"` or `"ask"`. */
  val action: String = "select",
)

/**
 * Normalized `cutaway` trait: the node hides from the camera (dollhouse view) while the camera is
 * on the side its outward [normal] points to.
 */
data class XRCutawayTrait(
  /** Unit outward normal `(x, y, z)` in node-local space. */
  val normal: List<Double>,
  /** Whether the node keeps casting shadows while cut away (default `true`). */
  val castShadow: Boolean = true,
)

/** Normalized `explode` trait (`exploded-view`). */
data class XRExplodeTrait(
  val enabled: Boolean = true,
  /**
   * Unit direction `(x, y, z)` in node/parent space, or `null` for automatic radial/axial
   * direction.
   */
  val direction: List<Double>? = null,
  val distance: Double = 0.35,
  val layer: Int = 1,
  val leaderLine: Boolean = true,
)

/** Normalized `anchor` persistence metadata (`persistent-anchors`). */
data class XRAnchorPersistTrait(val id: String? = null, val persist: Boolean = true)

/** Normalized `bloom` post-processing trait (`postprocessing`). */
data class XRBloomTrait(
  val enabled: Boolean = true,
  val strength: Double = 0.35,
  val threshold: Double = 0.8,
  val radius: Double = 0.5,
)

/** Normalized silhouette `outline` trait (`postprocessing`). */
data class XROutlineTrait(
  val enabled: Boolean = true,
  val color: String = "#38bdf8",
  val thickness: Double = 3.0,
  val pulse: Boolean = false,
)

/**
 * Shared selection-highlight and outline resolver matching Web `postprocessing-core.ts` and
 * `ThreeJsView.setSelectedMeshes`. Pure Kotlin so JVM unit tests verify exact cross-platform rules
 * without requiring an EGL / Filament context.
 */
object XRLiveOutlineResolver {
  /** Emissive tint applied to selected meshes (`ThreeJsView.setSelectedMeshes` parity). */
  val SELECTION_EMISSIVE: FloatArray = floatArrayOf(0.15f, 0.35f, 0.60f)

  private val STAGING_PREFIXES = listOf("ground", "floor", "stage", "backdrop", "sky", "grid")
  private val HEX_RE = Regex("^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
  private val BOX_EDGES =
    intArrayOf(
      0, 1, 1, 3, 3, 2, 2, 0,
      4, 5, 5, 7, 7, 6, 6, 4,
      0, 4, 1, 5, 2, 6, 3, 7,
    )
  private val BAR_TRIS =
    intArrayOf(
      0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6,
      3, 0, 4, 3, 4, 7,
      0, 3, 2, 0, 2, 1,
      4, 5, 6, 4, 6, 7,
    )

  /** Parses `#rgb` / `#rrggbb` into sRGB RGBA floats in `[0..1]`. */
  fun parseHexRgba(hex: String?, fallback: FloatArray = floatArrayOf(0.22f, 0.74f, 0.97f, 1f)): FloatArray {
    val clean = hex?.trim()?.removePrefix("#").orEmpty()
    if (clean.length == 3) {
      val r = clean[0].digitToIntOrNull(16) ?: return fallback.copyOf()
      val g = clean[1].digitToIntOrNull(16) ?: return fallback.copyOf()
      val b = clean[2].digitToIntOrNull(16) ?: return fallback.copyOf()
      return floatArrayOf((r * 17) / 255f, (g * 17) / 255f, (b * 17) / 255f, 1f)
    }
    if (clean.length == 6) {
      val r = clean.substring(0, 2).toIntOrNull(16) ?: return fallback.copyOf()
      val g = clean.substring(2, 4).toIntOrNull(16) ?: return fallback.copyOf()
      val b = clean.substring(4, 6).toIntOrNull(16) ?: return fallback.copyOf()
      return floatArrayOf(r / 255f, g / 255f, b / 255f, 1f)
    }
    return fallback.copyOf()
  }

  /** Whether [raw] explicitly suppresses all outlines (`"false"`, `"0"`, `"none"`, `"off"`). */
  fun isExplicitlyDisabled(raw: String?): Boolean {
    val lower = raw?.trim()?.lowercase().orEmpty()
    return lower == "false" || lower == "0" || lower == "none" || lower == "off"
  }

  /** Parses host `<three-live outline="...">` attribute with fallback [defaultColor]. */
  fun parseHostOutlineAttribute(raw: String?, defaultColor: String = "#38bdf8"): XROutlineTrait? {
    val trimmed = raw?.trim().orEmpty()
    if (trimmed.isEmpty() || isExplicitlyDisabled(trimmed)) return null
    var color = if (HEX_RE.matches(defaultColor.trim())) defaultColor.trim() else "#38bdf8"
    var thickness = 3.0
    var pulse = false
    for (tok in trimmed.split(Regex("\\s+"))) {
      val lower = tok.lowercase()
      when {
        lower == "true" || lower == "on" -> Unit
        lower == "pulse" -> pulse = true
        HEX_RE.matches(tok) -> color = tok
        else -> tok.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }?.let {
          thickness = it.coerceIn(0.5, 20.0)
        }
      }
    }
    return XROutlineTrait(enabled = true, color = color, thickness = thickness, pulse = pulse)
  }

  /** Staging/helper mesh names excluded from whole-scene host `outline` (mirrors Web). */
  fun isHostOutlineStagingMesh(name: String?): Boolean {
    val lower = name?.trim()?.lowercase().orEmpty()
    if (lower.isEmpty() || lower.startsWith("__")) return true
    return STAGING_PREFIXES.any { p -> lower == p || lower.startsWith("${p}_") || lower.startsWith("$p-") }
  }

  /** Resolves the effective [XROutlineTrait] for a single node (exact Web `postprocessing-core.ts` parity). */
  fun resolveNodeOutline(
    nodeName: String?,
    traitOutline: XROutlineTrait?,
    isSelected: Boolean,
    anySelected: Boolean,
    outlineSpec: String? = null,
    outlineSelected: Boolean = false,
    outlineColor: String = "#38bdf8",
  ): XROutlineTrait? {
    if (isExplicitlyDisabled(outlineSpec)) return null
    if (traitOutline != null && traitOutline.enabled) return traitOutline
    val safeColor = if (HEX_RE.matches(outlineColor.trim())) outlineColor.trim() else "#38bdf8"
    val hostTrait = parseHostOutlineAttribute(outlineSpec, safeColor)
    if (anySelected) {
      if (!isSelected) return null
      if (hostTrait != null) return hostTrait
      if (outlineSelected) {
        return XROutlineTrait(enabled = true, color = safeColor, thickness = 3.0, pulse = false)
      }
      return null
    }
    if (hostTrait != null) {
      return if (isHostOutlineStagingMesh(nodeName)) null else hostTrait
    }
    return null
  }

  /**
   * Builds 12 oriented bounding-box edge bars in world space from local [meshBounds]
   * (`[minX, minY, minZ, maxX, maxY, maxZ]`) transformed by 4x4 column-major [worldMatrix].
   */
  fun buildSelectionOutlineBoxGeometry(
    meshBounds: DoubleArray,
    worldMatrix: DoubleArray,
    thicknessPx: Double = 3.0,
  ): Pair<FloatArray, IntArray>? {
    if (meshBounds.size < 6 || worldMatrix.size < 16) return null
    val corners = Array(8) { DoubleArray(3) }
    var ci = 0
    for (dx in 0..1) {
      val x = if (dx == 0) meshBounds[0] else meshBounds[3]
      for (dy in 0..1) {
        val y = if (dy == 0) meshBounds[1] else meshBounds[4]
        for (dz in 0..1) {
          val z = if (dz == 0) meshBounds[2] else meshBounds[5]
          XRSpatialMath.transformPoint(worldMatrix, x, y, z, corners[ci++])
        }
      }
    }
    val diag =
      Math.sqrt(
        (corners[7][0] - corners[0][0]).let { it * it } +
          (corners[7][1] - corners[0][1]).let { it * it } +
          (corners[7][2] - corners[0][2]).let { it * it }
      )
    if (!diag.isFinite() || diag < 1e-6) return null
    val scale = (thicknessPx.coerceIn(0.5, 20.0) / 3.0)
    val halfW = (diag * 0.008 * scale).coerceIn(0.003, 0.06)
    val pos = FloatArray(12 * 8 * 3)
    val idxArr = IntArray(12 * 36)
    var vp = 0
    var ip = 0
    val signs =
      arrayOf(
        doubleArrayOf(-1.0, -1.0),
        doubleArrayOf(1.0, -1.0),
        doubleArrayOf(1.0, 1.0),
        doubleArrayOf(-1.0, 1.0),
      )
    for (e in 0 until 12) {
      val a = corners[BOX_EDGES[e * 2]]
      val c = corners[BOX_EDGES[e * 2 + 1]]
      val ex = c[0] - a[0]
      val ey = c[1] - a[1]
      val ez = c[2] - a[2]
      val elen = Math.sqrt(ex * ex + ey * ey + ez * ez)
      if (elen < 1e-6) continue
      val ux = ex / elen
      val uy = ey / elen
      val uz = ez / elen
      var rx = -uz
      var ry = 0.0
      var rz = ux
      var rlen = Math.sqrt(rx * rx + rz * rz)
      if (rlen < 1e-4) {
        rx = 1.0
        ry = 0.0
        rz = 0.0
        rlen = 1.0
      }
      rx = (rx / rlen) * halfW
      rz = (rz / rlen) * halfW
      val bx = uy * rz - uz * ry
      val by = uz * rx - ux * rz
      val bz = ux * ry - uy * rx
      val blen = Math.sqrt(bx * bx + by * by + bz * bz).coerceAtLeast(1e-6)
      val sx = (bx / blen) * halfW
      val sy = (by / blen) * halfW
      val sz = (bz / blen) * halfW
      val baseV = vp / 3
      for (ep in arrayOf(a, c)) {
        for (sg in signs) {
          pos[vp++] = (ep[0] + rx * sg[0] + sx * sg[1]).toFloat()
          pos[vp++] = (ep[1] + ry * sg[0] + sy * sg[1]).toFloat()
          pos[vp++] = (ep[2] + rz * sg[0] + sz * sg[1]).toFloat()
        }
      }
      for (t in BAR_TRIS) idxArr[ip++] = baseV + t
    }
    if (ip == 0) return null
    return pos.copyOf(vp) to idxArr.copyOf(ip)
  }
}

/** Normalized inverse-kinematics `ik` trait (`userData.xr.ik`). */
data class XRIKTrait(
  val root: String,
  val mid: String? = null,
  val effector: String,
  /** Named target node or controller, or `null` when [targetPosition] is used. */
  val targetName: String? = null,
  /** Literal target position `(x, y, z)`, or `null` when [targetName] is used. */
  val targetPosition: List<Double>? = null,
  /** Literal scene-space pole position `(x, y, z)`, or `null`. */
  val pole: List<Double>? = null,
  /** Named pole node (resolved like [targetName]), or `null` when [pole] is used. */
  val poleName: String? = null,
  /** `"two-bone"` or `"fabrik"`. */
  val solver: String = "two-bone",
  val iterations: Int = 8,
  val tolerance: Double = 1e-3,
  val weight: Double = 1.0,
)

/** One distance threshold level in an [XRLodTrait] (`userData.xr.lod`). */
data class XRLodLevel(val distance: Double, val ratio: Double? = null)

/** Normalized distance-based Level-of-Detail `lod` trait (`userData.xr.lod` / `MSFT_lod`). */
data class XRLodTrait(
  val enabled: Boolean = true,
  val distances: List<Double> = listOf(0.0, 3.0, 8.0),
  val levels: List<XRLodLevel> =
    listOf(XRLodLevel(0.0, 1.0), XRLodLevel(3.0, 0.5), XRLodLevel(8.0, 0.25)),
  val cullDistance: Double? = null,
  val hysteresis: Double = 0.05,
)

/** Normalized lazy-follow spatial options (see `parseLazyFollow()` in `xr-trait-schema.ts`). */
data class XRLazyFollowOptions(
  /** `head`, `hand-left` or `hand-right`. */
  val mode: String = "head",
  val distance: Double = 1.0,
  val deadzoneDeg: Double = 15.0,
  val stiffness: Double = 6.0,
  val height: Double = -0.1,
  val faceUser: Boolean = true,
  val snapOnStart: Boolean = true,
)

/** Normalized `userData.xr.lighting` options for daylight-dependent fixtures. */
data class XRLightingTrait(
  val role: String = "interior-lamp",
  val duskThreshold: Double = 10.0,
  val fadeWidth: Double = 12.0,
  val emissivePeak: Double = 2.5,
  val targetMesh: String? = null,
)

/** Normalized `userData.xr.planarMirror` options for opt-in real-time planar reflections. */
data class XRPlanarMirrorTrait(
  val resolution: Int = 512,
  val roughness: Double = 0.04,
  val maxDistance: Double = 8.0,
  val normal: List<Double> = listOf(0.0, 0.0, 1.0),
  val tint: String = "#ffffff",
  val samples: Int = 4,
  val clipBias: Double = 0.003,
  val maxBounces: Int = 1,
  val dirtyThreshold: Double = 0.002,
  val anisotropy: Int = 4,
  val fallbackColor: String? = null,
  val occlusionCheck: Boolean = false,
)

/**
 * Declarative spatial traits parsed from a compiled `.glb` node's `extras.xr` and
 * `extensions.ANDROID_xr_scenecore` metadata.
 *
 * All numeric values are clamped exactly as `normalizeXRTraits()` in
 * `three-live/src/xr-trait-schema.ts` does, so a scene behaves identically on every platform.
 */
data class XRLiveNodeTraits(
  val nodeIndex: Int,
  val name: String,
  val grabbable: Boolean = false,
  val scalable: Boolean = false,
  val billboard: String? = null,
  val anchor: String? = null,
  /** Follow anchor (`head`, `hand-left`, `hand-right`) for both eager and lazy follows. */
  val follow: String? = null,
  val physics: String? = null,
  /** `1-hand` or `2-hand` when grabbable. */
  val grabMode: String? = null,
  /** Uniform scale limits from the `scale` trait (web `XRTraitSystem` defaults when absent). */
  val minScale: Double = 0.05,
  val maxScale: Double = 5.0,
  /** `true` for object-valued (lazy HUD) follows; eager string follows are `false`. */
  val followLazy: Boolean = false,
  val followDistance: Double = 1.0,
  val followDeadzoneDeg: Double = 15.0,
  val followStiffness: Double = 6.0,
  val followHeight: Double = -0.1,
  val followFaceUser: Boolean = true,
  val followSnapOnStart: Boolean = true,
  val orbit: XROrbitTrait? = null,
  val handles: XRHandlesTrait? = null,
  val particles: XRParticlesTrait? = null,
  val holdToAsk: XRHoldToAskTrait? = null,
  val worldUnderstanding: XRWorldUnderstandingTrait? = null,
  val splatUrl: String? = null,
  val spatialSlot: String? = null,
  val audio: XRSpatialAudioTrait? = null,
  val audioEmitter: XRAudioEmitterTrait? = null,
  val dimensions: XRDimensionsTrait? = null,
  val snapTo: XRSnapToTrait? = null,
  val snapSocket: XRSnapSocketTrait? = null,
  val gaze: XRGazeTrait? = null,
  val explode: XRExplodeTrait? = null,
  val cutaway: XRCutawayTrait? = null,
  /** Excludes this node from auto-framing, AR scale, and explode radius. */
  val boundsIgnore: Boolean = false,
  /**
   * Collision proxy mode (`"false"`, `"true"`, `"box"`, `"capsule"`, or `"only"` for an
   * invisible collision proxy excluded from rendering).
   */
  val collider: String? = null,
  /** Static/dynamic mobility classification (`"static"` or `"dynamic"`). */
  val mobility: String? = null,
  /** Physical time-of-day & dusk lamp switching metadata (`userData.xr.lighting`). */
  val lighting: XRLightingTrait? = null,
  /** Opt-in real-time off-axis planar mirror metadata (`userData.xr.planarMirror`). */
  val planarMirror: XRPlanarMirrorTrait? = null,
  val anchorPersist: XRAnchorPersistTrait? = null,
  val bloom: XRBloomTrait? = null,
  val outline: XROutlineTrait? = null,
  val ik: XRIKTrait? = null,
  val lod: XRLodTrait? = null,
  /** `"walkable"` or `"blocked"` when authored via `navigable`. */
  val navigable: String? = null,
  /**
   * Walkthrough interaction kind (`"door"`, `"window"`, `"drawer"`, or `"elevator"`) from
   * `userData.xr.interact` on kit rigs; hosts use it to build `WalkthroughBoxCollider`s. Other
   * values parse to `null`.
   */
  val interact: String? = null,
  /** Explicit multi-user `shared-room` transform sync flag (`null` inherits grabbable default). */
  val sync: Boolean? = null,
  /** `"none"` when the node must not receive pointer events. */
  val pointerEvents: String? = null,
  /** Canonical XR trait schema version (defaults to 1). */
  val schemaVersion: Int = 1,
  /**
   * The node's column-major transform relative to the entity a [SceneCoreComponentApplier] hook
   * receives. [XRLiveSceneCoreHelper.applyTraitsFromGlb] sets it, because it passes the scene's root
   * entity for every node. `null` means the entity is the node itself.
   */
  val entityFromNode: List<Double>? = null,
) {
  /** Binary-compatible constructor matching the original 8-parameter signature. */
  constructor(
    nodeIndex: Int,
    name: String,
    grabbable: Boolean,
    scalable: Boolean,
    billboard: String?,
    anchor: String?,
    follow: String?,
    physics: String?,
  ) : this(
    nodeIndex,
    name,
    grabbable,
    scalable,
    billboard,
    anchor,
    follow,
    physics,
    grabMode = null,
  )

  /** Lazy-follow options when [followLazy] is set, otherwise `null`. */
  val lazyFollow: XRLazyFollowOptions?
    get() =
      if (!followLazy || follow == null) {
        null
      } else {
        XRLazyFollowOptions(
          mode = follow,
          distance = followDistance,
          deadzoneDeg = followDeadzoneDeg,
          stiffness = followStiffness,
          height = followHeight,
          faceUser = followFaceUser,
          snapOnStart = followSnapOnStart,
        )
      }
}

/**
 * Callback interface for attaching native Android XR Jetpack SceneCore (`androidx.xr.scenecore`) or
 * Filament components (`MovableComponent`, `AnchorEntity`, etc.) to loaded entities.
 *
 * Every hook has an empty default body so implementations only override what they support.
 */
interface SceneCoreComponentApplier<EntityT> {
  fun onAttachMovable(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachAnchor(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachBillboard(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachPhysics(entity: EntityT, node: XRLiveNodeTraits) {}

  /** Manipulation handles (`ResizableComponent`); see [XRLiveNodeTraits.handles]. */
  fun onAttachResizable(entity: EntityT, node: XRLiveNodeTraits) {}

  /** Eager (string) or lazy (object) follow; see [XRLiveNodeTraits.followLazy]. */
  fun onAttachFollow(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachOrbit(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachParticles(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachHoldToAsk(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachWorldUnderstanding(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachSplat(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachSpatialPanel(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachSpatialAudio(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachAudioEmitter(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachDimensions(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachSnapTo(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachSnapSocket(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachGaze(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachExplode(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachNavigable(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachBloom(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachOutline(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachIK(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachLod(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachPlanarMirror(entity: EntityT, node: XRLiveNodeTraits) {}

  fun onAttachSync(entity: EntityT, node: XRLiveNodeTraits) {}
}

/**
 * Zero-dependency parser and adapter that extracts `userData.xr` / `ANDROID_xr_scenecore` traits
 * from a compiled `.glb` binary buffer and binds them to native Android XR Jetpack SceneCore or
 * Filament entities.
 */
object XRLiveSceneCoreHelper {

  private const val GLB_MAGIC = 0x46546C67 // "glTF"
  private const val CHUNK_TYPE_JSON = 0x4E4F534A // "JSON"
  private const val CHUNK_TYPE_BIN = 0x004E4942 // "BIN\0"

  /** Largest accepted GLB JSON chunk (checked before allocating). */
  const val MAX_JSON_CHUNK_BYTES = 32 * 1024 * 1024

  /** Largest accepted GLB binary (`BIN`) chunk (checked before allocating). */
  const val MAX_BIN_CHUNK_BYTES = 256 * 1024 * 1024

  /** Hard cap on particles per emitter (mirrors `MAX_PARTICLES_PER_EMITTER`). */
  const val MAX_PARTICLES_PER_EMITTER = 2000

  /** Maximum characters of a hold-to-ask prompt (mirrors `MAX_PROMPT_CHARS`). */
  const val MAX_PROMPT_CHARS = 4000

  private val ANCHORS = setOf("horizontal", "vertical", "floor", "wall", "ceiling", "table")
  private val FORBIDDEN_ANCHOR_IDS = setOf("__proto__", "constructor", "prototype")
  private val BILLBOARDS = setOf("capsule", "cylindrical", "spherical")
  private val DIM_UNITS = setOf("m", "cm", "mm", "um", "nm", "angstrom", "in", "ft-in", "auto")
  private val ALL_AXES = listOf("x", "y", "z")
  private val SNAP_SURFACES = setOf("none", "floor", "wall", "ceiling", "any")
  private val HEX_COLOR = Regex("^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
  private val PARTICLE_DEFAULT_COUNTS =
    mapOf("rain" to 600, "snow" to 400, "sparks" to 300, "confetti" to 300)

  /** Extracts the UTF-8 JSON chunk string from a binary glTF 2.0 (`.glb`) [ByteBuffer]. */
  @JvmStatic
  fun extractGlbJsonChunk(glb: ByteBuffer): String? {
    val buf = glb.duplicate().order(ByteOrder.LITTLE_ENDIAN)
    buf.rewind()
    if (buf.remaining() < 20) return null
    val magic = buf.int
    val version = buf.int
    val totalLen = buf.int
    if (magic != GLB_MAGIC || version != 2 || totalLen < 20) return null

    val chunkLen = buf.int
    val chunkType = buf.int
    if (
      chunkType != CHUNK_TYPE_JSON ||
        chunkLen <= 0 ||
        chunkLen > MAX_JSON_CHUNK_BYTES ||
        chunkLen > buf.remaining()
    ) {
      return null
    }
    val bytes = ByteArray(chunkLen)
    buf.get(bytes)
    return String(bytes, StandardCharsets.UTF_8).trim()
  }

  /** Extracts the raw binary (`BIN`) chunk bytes from a binary glTF 2.0 (`.glb`) [ByteBuffer]. */
  @JvmStatic
  fun extractGlbBinaryChunk(glb: ByteBuffer): ByteArray? {
    val buf = glb.duplicate().order(ByteOrder.LITTLE_ENDIAN)
    buf.rewind()
    if (buf.remaining() < 20) return null
    val magic = buf.int
    val version = buf.int
    val totalLen = buf.int
    if (magic != GLB_MAGIC || version != 2 || totalLen < 20) return null

    while (buf.remaining() >= 8) {
      val chunkLen = buf.int
      val chunkType = buf.int
      if (chunkLen < 0 || chunkLen > buf.remaining()) return null
      if (chunkType == CHUNK_TYPE_BIN) {
        if (chunkLen == 0 || chunkLen > MAX_BIN_CHUNK_BYTES) return null
        val bytes = ByteArray(chunkLen)
        buf.get(bytes)
        return bytes
      }
      buf.position(buf.position() + chunkLen)
    }
    return null
  }

  /**
   * Parses `XRLiveNodeTraits` from each node in a compiled `.glb` buffer that carries `extras.xr`
   * or `ANDROID_xr_scenecore` metadata.
   */
  @JvmStatic
  fun extractNodeTraits(glb: ByteBuffer): List<XRLiveNodeTraits> {
    val json = extractGlbJsonChunk(glb) ?: return emptyList()
    return parseNodeTraitsFromGltfJson(json)
  }

  /**
   * Parses `XRLiveNodeTraits` from a glTF 2.0 JSON string without requiring external JSON libraries
   * so the Android client library stays zero-dependency.
   *
   * The document is decoded with [MiniJson] and every trait is re-normalized (clamped) with the
   * canonical schema. When the JSON is malformed a lenient legacy scanner is used as a fallback.
   */
  @JvmStatic
  fun parseNodeTraitsFromGltfJson(json: String): List<XRLiveNodeTraits> {
    val root =
      MiniJson.parseObjectOrNull(json)
        ?: return if (json.length > MiniJson.DEFAULT_MAX_CHARS) emptyList()
        else parseNodeTraitsLegacy(json)
    return parseNodeTraits(root)
  }

  /** Parses node traits from an already-decoded glTF root object. */
  @JvmStatic
  fun parseNodeTraits(root: Map<String, Any?>): List<XRLiveNodeTraits> {
    val nodes = MiniJson.asList(root["nodes"]) ?: return emptyList()
    val meshes = MiniJson.asList(root["meshes"])
    val khrAudioRoot = MiniJson.asMap(MiniJson.asMap(root["extensions"])?.get("KHR_audio_emitter"))
    val results = ArrayList<XRLiveNodeTraits>()
    for ((idx, raw) in nodes.withIndex()) {
      val node = MiniJson.asMap(raw) ?: continue
      val extras = MiniJson.asMap(node["extras"])
      val topBoundsIgnore = extras?.get("boundsIgnore") == true
      val topCollider = extras?.get("collider")
      val rawXr = MiniJson.asMap(extras?.get("xr"))
      val extMap = MiniJson.asMap(node["extensions"])
      val sc = MiniJson.asMap(extMap?.get("ANDROID_xr_scenecore"))
      val msftLod = MiniJson.asMap(extMap?.get("MSFT_lod"))
      val khrAudioMap = extractKhrAudioEmitterMap(khrAudioRoot, node)
      val meshIdx = (node["mesh"] as? Number)?.toInt() ?: -1
      val meshExtras =
        if (meshes != null && meshIdx in meshes.indices) {
          MiniJson.asMap(MiniJson.asMap(meshes[meshIdx])?.get("extras"))
        } else {
          null
        }
      val resolvedNav = extractNodeNavigable(extras, sc, meshExtras)
      if (
        rawXr == null &&
          sc == null &&
          khrAudioMap == null &&
          msftLod == null &&
          !topBoundsIgnore &&
          topCollider == null &&
          resolvedNav == null
      )
        continue
      val xr =
        if (
          (khrAudioMap != null && rawXr?.get("audioEmitter") == null) ||
            (msftLod != null && rawXr?.get("lod") == null) ||
            (topBoundsIgnore && rawXr?.get("boundsIgnore") == null) ||
            (topCollider != null && rawXr?.get("collider") == null)
        ) {
          val merged = LinkedHashMap<String, Any?>()
          if (rawXr != null) merged.putAll(rawXr)
          if (khrAudioMap != null && merged["audioEmitter"] == null) {
            merged["audioEmitter"] = khrAudioMap
          }
          if (msftLod != null && merged["lod"] == null) {
            merged["lod"] = true
          }
          if (topBoundsIgnore && merged["boundsIgnore"] == null) {
            merged["boundsIgnore"] = true
          }
          if (topCollider != null && merged["collider"] == null) {
            merged["collider"] = topCollider
          }
          merged
        } else {
          rawXr ?: emptyMap()
        }
      val name = MiniJson.asString(node["name"]) ?: "Node_$idx"
      results.add(buildTraits(idx, name, xr, sc ?: emptyMap(), resolvedNav))
    }
    return results
  }

  private fun extractKhrAudioEmitterMap(
    khrAudioRoot: Map<String, Any?>?,
    node: Map<String, Any?>,
  ): Map<String, Any?>? {
    if (khrAudioRoot == null) return null
    val nodeExt =
      MiniJson.asMap(MiniJson.asMap(node["extensions"])?.get("KHR_audio_emitter")) ?: return null
    val emitterIdx = (nodeExt["emitter"] as? Number)?.toInt() ?: return null
    val emitters = MiniJson.asList(khrAudioRoot["emitters"]) ?: return null
    val emitterDef = MiniJson.asMap(emitters.getOrNull(emitterIdx)) ?: return null
    val sources = MiniJson.asList(khrAudioRoot["sources"]) ?: emptyList()
    val clips = MiniJson.asList(khrAudioRoot["audio"]) ?: emptyList()
    val srcIndices = MiniJson.asList(emitterDef["sources"]) ?: emptyList()
    val firstSourceIdx = (srcIndices.firstOrNull() as? Number)?.toInt()
    val firstSource =
      if (firstSourceIdx != null) MiniJson.asMap(sources.getOrNull(firstSourceIdx)) else null
    val clipIdx = (firstSource?.get("audio") as? Number)?.toInt()
    val clipDef = if (clipIdx != null) MiniJson.asMap(clips.getOrNull(clipIdx)) else null
    val extras = MiniJson.asMap(firstSource?.get("extras"))
    val pos = MiniJson.asMap(emitterDef["positional"])
    val out = LinkedHashMap<String, Any?>()
    if (extras?.get("preset") != null) out["preset"] = extras["preset"]
    if (extras?.get("pitch") != null) out["pitch"] = extras["pitch"]
    if (clipDef?.get("uri") != null) out["src"] = clipDef["uri"]
    if (emitterDef["type"] != null) out["type"] = emitterDef["type"]
    val vol = emitterDef["gain"] ?: firstSource?.get("gain")
    if (vol != null) out["volume"] = vol
    if (firstSource?.get("loop") != null) out["loop"] = firstSource["loop"]
    if (firstSource?.get("autoPlay") != null) out["autoplay"] = firstSource["autoPlay"]
    if (pos != null) {
      if (pos["distanceModel"] != null) out["distanceModel"] = pos["distanceModel"]
      if (pos["refDistance"] != null) out["refDistance"] = pos["refDistance"]
      if (pos["maxDistance"] != null) out["maxDistance"] = pos["maxDistance"]
      if (pos["rolloffFactor"] != null) out["rolloffFactor"] = pos["rolloffFactor"]
      val innerRad = (pos["coneInnerAngle"] as? Number)?.toDouble()
      if (innerRad != null && innerRad.isFinite())
        out["coneInnerAngle"] = innerRad * 180.0 / Math.PI
      val outerRad = (pos["coneOuterAngle"] as? Number)?.toDouble()
      if (outerRad != null && outerRad.isFinite())
        out["coneOuterAngle"] = outerRad * 180.0 / Math.PI
      if (pos["coneOuterGain"] != null) out["coneOuterGain"] = pos["coneOuterGain"]
    }
    return if (out.isEmpty()) null else out
  }

  /**
   * Extracts spatial traits from [glb] and invokes [applier] hooks for [rootEntity].
   *
   * Every hook receives [rootEntity], with the node's place under it in
   * [XRLiveNodeTraits.entityFromNode].
   */
  @JvmStatic
  fun <EntityT> applyTraitsFromGlb(
    glb: ByteBuffer,
    rootEntity: EntityT,
    applier: SceneCoreComponentApplier<EntityT>,
  ): List<XRLiveNodeTraits> {
    val json = extractGlbJsonChunk(glb) ?: return emptyList()
    val root = MiniJson.parseObjectOrNull(json)
    val traitsList = if (root != null) parseNodeTraits(root) else parseNodeTraitsFromGltfJson(json)
    val nodes = MiniJson.asList(root?.get("nodes")).orEmpty()
    val parentOf = if (traitsList.isEmpty()) emptyMap() else parentIndices(nodes)
    for (trait in traitsList) {
      val matrix = AssetResolver.sceneMatrix(nodes, parentOf, trait.nodeIndex).toList()
      val placed =
        if (matrix.all { it.isFinite() }) trait.copy(entityFromNode = matrix) else trait
      applyTraits(placed, rootEntity, applier)
    }
    return traitsList
  }

  private fun parentIndices(nodes: List<Any?>): Map<Int, Int> {
    val parentOf = HashMap<Int, Int>()
    for ((parent, raw) in nodes.withIndex()) {
      for (child in MiniJson.asList(MiniJson.asMap(raw)?.get("children")).orEmpty()) {
        val index = (child as? Number)?.toInt() ?: continue
        if (index !in parentOf) parentOf[index] = parent
      }
    }
    return parentOf
  }

  /** Invokes every [applier] hook relevant to [trait] on [entity]. */
  @JvmStatic
  fun <EntityT> applyTraits(
    trait: XRLiveNodeTraits,
    entity: EntityT,
    applier: SceneCoreComponentApplier<EntityT>,
  ) {
    if (trait.grabbable) {
      applier.onAttachMovable(entity, trait)
    }
    if (!trait.anchor.isNullOrEmpty() && trait.anchor != "none" || trait.anchorPersist != null) {
      applier.onAttachAnchor(entity, trait)
    }
    if (!trait.billboard.isNullOrEmpty() && trait.billboard != "false") {
      applier.onAttachBillboard(entity, trait)
    }
    if (!trait.physics.isNullOrEmpty() && trait.physics != "none") {
      applier.onAttachPhysics(entity, trait)
    }
    if (trait.handles != null) applier.onAttachResizable(entity, trait)
    if (trait.follow != null) applier.onAttachFollow(entity, trait)
    if (trait.orbit != null) applier.onAttachOrbit(entity, trait)
    if (trait.particles != null) applier.onAttachParticles(entity, trait)
    if (trait.holdToAsk != null) applier.onAttachHoldToAsk(entity, trait)
    if (trait.worldUnderstanding != null) applier.onAttachWorldUnderstanding(entity, trait)
    if (trait.splatUrl != null) applier.onAttachSplat(entity, trait)
    if (trait.spatialSlot != null) applier.onAttachSpatialPanel(entity, trait)
    if (trait.audio != null) applier.onAttachSpatialAudio(entity, trait)
    if (trait.audioEmitter != null) applier.onAttachAudioEmitter(entity, trait)
    if (trait.dimensions != null) applier.onAttachDimensions(entity, trait)
    if (trait.snapTo != null) applier.onAttachSnapTo(entity, trait)
    if (trait.snapSocket != null) applier.onAttachSnapSocket(entity, trait)
    if (trait.gaze != null) applier.onAttachGaze(entity, trait)
    if (trait.explode != null) applier.onAttachExplode(entity, trait)
    if (trait.navigable != null) applier.onAttachNavigable(entity, trait)
    if (trait.bloom != null) applier.onAttachBloom(entity, trait)
    if (trait.outline != null) applier.onAttachOutline(entity, trait)
    if (trait.ik != null) applier.onAttachIK(entity, trait)
    if (trait.lod != null) applier.onAttachLod(entity, trait)
    if (trait.planarMirror != null) applier.onAttachPlanarMirror(entity, trait)
    if (trait.sync == true) applier.onAttachSync(entity, trait)
  }

  /**
   * Returns the root `extensions.KHR_interactivity` object of a compiled `.glb`, re-serialized as
   * compact JSON, or `null` when absent or malformed.
   */
  @JvmStatic
  fun extractInteractivityGraphJson(glb: ByteBuffer): String? {
    val json = extractGlbJsonChunk(glb) ?: return null
    return extractInteractivityGraphJsonFromGltf(json)
  }

  /** Same as [extractInteractivityGraphJson] for an already-extracted glTF JSON string. */
  @JvmStatic
  fun extractInteractivityGraphJsonFromGltf(gltfJson: String): String? =
    extractInteractivityExtension(gltfJson)?.let { MiniJson.stringify(it) }

  /** Returns the decoded root `extensions.KHR_interactivity` object, or `null`. */
  @JvmStatic
  fun extractInteractivityExtension(gltfJson: String): Map<String, Any?>? {
    val root = MiniJson.parseObjectOrNull(gltfJson) ?: return null
    return MiniJson.asMap(MiniJson.asMap(root["extensions"])?.get("KHR_interactivity"))
  }

  // ---------------------------------------------------------------------------------------------
  // Canonical normalization (port of xr-trait-schema.ts).
  // ---------------------------------------------------------------------------------------------

  /** Clamps [v] into `[lo, hi]`, mapping non-numeric / non-finite values to [fallback]. */
  @JvmStatic
  fun clampNum(v: Any?, lo: Double, hi: Double, fallback: Double): Double {
    val n = (v as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: fallback
    return Math.max(lo, Math.min(hi, n))
  }

  private fun shortString(v: Any?, max: Int = 256): String? {
    val s = v as? String ?: return null
    if (s.isEmpty()) return null
    return if (s.length > max) s.substring(0, max) else s
  }

  private fun finiteVec3(v: Any?): List<Double>? {
    val l = v as? List<*> ?: return null
    if (l.size < 3) return null
    val out = ArrayList<Double>(3)
    for (i in 0 until 3) {
      val d = (l[i] as? Number)?.toDouble() ?: return null
      if (!d.isFinite()) return null
      out.add(d)
    }
    return out
  }

  /** Port of `parseLazyFollow()`; returns `null` for string-valued or disabled follows. */
  @JvmStatic
  fun parseLazyFollow(raw: Any?): XRLazyFollowOptions? {
    val r = MiniJson.asMap(raw) ?: return null
    if (r["lazy"] == false) return null
    val m = r["mode"]
    val mode = if (m == "hand-left" || m == "hand-right") m as String else "head"
    val isHand = mode != "head"
    return XRLazyFollowOptions(
      mode = mode,
      distance = clampNum(r["distance"], 0.1, 10.0, if (isHand) 0.15 else 1.0),
      deadzoneDeg = clampNum(r["deadzoneDeg"], 0.0, 90.0, if (isHand) 0.0 else 15.0),
      stiffness = clampNum(r["stiffness"], 0.5, 40.0, 6.0),
      height = clampNum(r["height"], -2.0, 2.0, if (isHand) 0.12 else -0.1),
      faceUser = r["faceUser"] != false,
      snapOnStart = r["snapOnStart"] != false,
    )
  }

  /** Port of `parseOrbit()`. */
  @JvmStatic
  fun parseOrbit(raw: Any?): XROrbitTrait? {
    val r = MiniJson.asMap(raw) ?: return null
    val t = r["target"]
    val vec = finiteVec3(t)
    val name = if (vec == null && t is String && t.isNotEmpty() && t.length <= 256) t else null
    return XROrbitTrait(
      targetName = name,
      targetPosition = vec ?: listOf(0.0, 0.0, 0.0),
      radius = clampNum(r["radius"], 0.01, 50.0, 0.5),
      speed = clampNum(r["speed"], -20.0, 20.0, 0.5),
      height = clampNum(r["height"], -10.0, 10.0, 0.0),
      phase = clampNum(r["phase"], -1e6, 1e6, 0.0),
      faceCenter = r["faceCenter"] == true,
    )
  }

  private fun truthy(v: Any?): Boolean =
    when (v) {
      null -> false
      is Boolean -> v
      is Double -> v != 0.0 && !v.isNaN()
      is Number -> v.toDouble() != 0.0
      is String -> v.isNotEmpty()
      else -> true
    }

  /** Port of `parseHandles()`. */
  @JvmStatic
  fun parseHandles(raw: Any?): XRHandlesTrait? {
    if (!truthy(raw)) return null
    val r = MiniJson.asMap(raw) ?: emptyMap()
    val minScale = clampNum(r["minScale"], 0.001, 1000.0, 0.1)
    val maxScale = clampNum(r["maxScale"], minScale, 1000.0, Math.max(minScale, 10.0))
    return XRHandlesTrait(
      rotateAxis = if (r["rotateAxis"] == "none") "none" else "y",
      minScale = minScale,
      maxScale = maxScale,
    )
  }

  /** Port of `parseParticles()`. */
  @JvmStatic
  fun parseParticles(raw: Any?): XRParticlesTrait? {
    val r = MiniJson.asMap(raw) ?: return null
    val p = r["preset"]
    val preset = if (p == "snow" || p == "sparks" || p == "confetti") p as String else "rain"
    val a = r["area"]
    val vec = finiteVec3(a)
    val area =
      when {
        vec != null -> vec.map { clampNum(it, 0.05, 50.0, 2.0) }
        a is Number -> List(3) { clampNum(a, 0.05, 50.0, 2.0) }
        else -> listOf(2.0, 2.0, 2.0)
      }
    val count =
      jsRound(
        clampNum(
          r["count"],
          1.0,
          MAX_PARTICLES_PER_EMITTER.toDouble(),
          PARTICLE_DEFAULT_COUNTS.getValue(preset).toDouble(),
        )
      )
    return XRParticlesTrait(
      preset = preset,
      count = count.toInt(),
      area = area,
      speed = clampNum(r["speed"], 0.05, 10.0, 1.0),
    )
  }

  /** Port of `parseHoldToAsk()`. */
  @JvmStatic
  fun parseHoldToAsk(raw: Any?): XRHoldToAskTrait? {
    if (!truthy(raw)) return null
    val r = MiniJson.asMap(raw) ?: emptyMap()
    return XRHoldToAskTrait(
      prompt = shortString(r["prompt"], MAX_PROMPT_CHARS) ?: "What is this?",
      holdMs = clampNum(r["holdMs"], 100.0, 5000.0, 600.0),
    )
  }

  /** Port of `parseWorldUnderstanding()`. */
  @JvmStatic
  fun parseWorldUnderstanding(raw: Any?): XRWorldUnderstandingTrait? {
    if (!truthy(raw)) return null
    val r = MiniJson.asMap(raw) ?: emptyMap()
    return XRWorldUnderstandingTrait(
      planes = r["planes"] != false,
      meshes = r["meshes"] == true,
      reticle = r["reticle"] == true,
      objects = r["objects"] == true,
    )
  }

  private val SAFE_HTTPS = Regex("^https://[^/]", RegexOption.IGNORE_CASE)
  private val URL_SCHEME = Regex("^[a-z][a-z0-9+.-]*:", RegexOption.IGNORE_CASE)

  /**
   * Port of `safeMediaUrl()`: returns [raw] (trimmed) when it is an `https:` URL or a plain
   * relative path (no `..`, `\`, `%`, whitespace / control characters, scheme, or protocol-relative
   * `//`), else `null`. Hosts must apply this before fetching any media.
   */
  @JvmStatic
  fun safeMediaUrl(raw: Any?): String? {
    val url = shortString(raw, 4096)?.trim() ?: return null
    if (url.isEmpty()) return null
    for (c in url) if (c.code <= 0x20 || c == '\\' || c == '%') return null
    if (SAFE_HTTPS.containsMatchIn(url)) return url
    if (url.startsWith("//") || URL_SCHEME.containsMatchIn(url)) return null
    return if (url.split('/', '?', '#').contains("..")) null else url
  }

  /** Port of `parseSpatialAudio()`. */
  @JvmStatic
  fun parseSpatialAudio(raw: Any?): XRSpatialAudioTrait? {
    if (raw is String) {
      val src = safeMediaUrl(raw) ?: return null
      return XRSpatialAudioTrait(src)
    }
    val r = MiniJson.asMap(raw) ?: return null
    val src = safeMediaUrl(r["src"]) ?: return null
    return XRSpatialAudioTrait(
      src = src,
      refDistance = clampNum(r["refDistance"], 0.01, 1000.0, 1.0),
      loop = r["loop"] == true,
    )
  }

  private val AMBIENT_SOUND_PRESET_SET =
    setOf("hum", "reactor", "wind", "beacon", "geiger", "chimeLoop", "machinery", "water")
  private val ONE_SHOT_AUDIO_PRESET_SET =
    setOf(
      "confirm",
      "error",
      "alarm",
      "warning",
      "pickup",
      "jump",
      "beam",
      "impact",
      "burst",
      "powerup",
      "step",
      "pass",
      "fail",
    )

  private fun isAudioPresetName(s: String?): Boolean =
    s != null && (s in AMBIENT_SOUND_PRESET_SET || s in ONE_SHOT_AUDIO_PRESET_SET)

  /** Port of `parseAudioEmitter()`. */
  @JvmStatic
  fun parseAudioEmitter(raw: Any?): XRAudioEmitterTrait? {
    if (raw == null || raw == false) return null
    val r: Map<String, Any?> =
      when (raw) {
        is String -> {
          val trimmed = raw.trim()
          if (trimmed.isEmpty()) return null
          if (isAudioPresetName(trimmed)) mapOf("preset" to trimmed) else mapOf("src" to trimmed)
        }
        else -> MiniJson.asMap(raw) ?: return null
      }
    if (r["enabled"] == false) return null
    val rawPreset = shortString(r["preset"], 32)?.trim()
    val preset = if (isAudioPresetName(rawPreset)) rawPreset else null
    val src = safeMediaUrl(r["src"] ?: r["url"] ?: r["uri"])
    if (preset == null && src == null) return null
    val isAmbient = preset == null || preset in AMBIENT_SOUND_PRESET_SET
    val type = if (r["type"] == "global" || r["positional"] == false) "global" else "positional"
    val volume = clampNum(r["volume"] ?: r["gain"], 0.0, 2.0, 0.6)
    val pitch = clampNum(r["pitch"] ?: r["playbackRate"], 0.25, 4.0, 1.0)
    val loop = (r["loop"] as? Boolean) ?: isAmbient
    val autoplay = (r["autoplay"] as? Boolean) ?: (r["autoPlay"] as? Boolean) ?: true
    val distanceModel =
      when (r["distanceModel"] as? String) {
        "linear",
        "exponential" -> r["distanceModel"] as String
        else -> "inverse"
      }
    val refDistance = clampNum(r["refDistance"], 0.05, 100.0, 1.0)
    val maxDistance =
      clampNum(r["maxDistance"], refDistance, 500.0, kotlin.math.max(refDistance, 25.0))
    val rolloffFactor = clampNum(r["rolloffFactor"], 0.0, 10.0, 1.0)
    val coneInnerAngle = clampNum(r["coneInnerAngle"], 0.0, 360.0, 360.0)
    val coneOuterAngle =
      clampNum(r["coneOuterAngle"], coneInnerAngle, 360.0, kotlin.math.max(coneInnerAngle, 360.0))
    val coneOuterGain = clampNum(r["coneOuterGain"], 0.0, 1.0, 0.0)
    val playOnSelect = r["playOnSelect"] == true || r["playOnTap"] == true
    return XRAudioEmitterTrait(
      preset = preset,
      src = src,
      type = type,
      volume = volume,
      pitch = pitch,
      loop = loop,
      autoplay = autoplay,
      distanceModel = distanceModel,
      refDistance = refDistance,
      maxDistance = maxDistance,
      rolloffFactor = rolloffFactor,
      coneInnerAngle = coneInnerAngle,
      coneOuterAngle = coneOuterAngle,
      coneOuterGain = coneOuterGain,
      playOnSelect = playOnSelect,
    )
  }

  /** Port of `safeHexColor()`. */
  @JvmStatic
  fun safeHexColor(raw: Any?, fallback: String): String {
    val s = shortString(raw, 16)?.trim() ?: return fallback
    val m = HEX_COLOR.matchEntire(s) ?: return fallback
    return "#${m.groupValues[1].lowercase()}"
  }

  /** Port of `parseDimensions()`. */
  @JvmStatic
  fun parseDimensions(raw: Any?): XRDimensionsTrait? {
    if (!truthy(raw) || raw is List<*>) return null
    val r = MiniJson.asMap(raw)
    if (r != null && r["enabled"] == false) return null
    val u = r?.get("unit")
    val unit = if (u is String && u in DIM_UNITS) u else "auto"
    val rawScale = (r?.get("scale") ?: r?.get("sourceScale")) as? Number
    val scale =
      if (rawScale != null && rawScale.toDouble().isFinite() && rawScale.toDouble() > 0.0) {
        Math.max(1e-12, Math.min(1e12, rawScale.toDouble()))
      } else {
        1.0
      }
    val points = ArrayList<XRDimensionPointSpec>()
    val rawPoints = r?.get("points") as? List<*>
    if (rawPoints != null) {
      for (item in rawPoints) {
        if (points.size >= 16) break
        val p = MiniJson.asMap(item) ?: continue
        val from = finiteVec3(p["from"]) ?: continue
        val to = finiteVec3(p["to"]) ?: continue
        val label = shortString(p["label"], 64)
        val rawOff = p["offset"] as? Number
        val offset =
          if (rawOff != null && rawOff.toDouble().isFinite()) {
            Math.max(0.005, Math.min(5.0, rawOff.toDouble()))
          } else null
        val pUnitRaw = p["unit"] as? String
        val pUnit = if (pUnitRaw != null && pUnitRaw in DIM_UNITS) pUnitRaw else null
        val rawPScale = (p["scale"] ?: p["sourceScale"]) as? Number
        val pScale =
          if (rawPScale != null && rawPScale.toDouble().isFinite() && rawPScale.toDouble() > 0.0) {
            Math.max(1e-12, Math.min(1e12, rawPScale.toDouble()))
          } else null
        points.add(XRDimensionPointSpec(from, to, label, offset, pUnit, pScale))
      }
    }
    val rawAxes = r?.get("axes")
    val axisSet =
      when (rawAxes) {
        is List<*> -> rawAxes.filterIsInstance<String>().toSet()
        is String -> rawAxes.map { it.toString() }.toSet()
        else -> emptySet()
      }
    val filteredAxes = ALL_AXES.filter { it in axisSet }
    val axes =
      when {
        filteredAxes.isNotEmpty() -> filteredAxes
        points.isNotEmpty() -> emptyList()
        else -> ALL_AXES
      }
    return XRDimensionsTrait(
      enabled = true,
      unit = unit,
      axes = axes,
      color = safeHexColor(r?.get("color"), "#38bdf8"),
      showOnSelect = r?.get("showOnSelect") == true,
      scale = scale,
      points = points,
    )
  }

  /** Port of `parseSnapTo()`. */
  @JvmStatic
  fun parseSnapTo(raw: Any?): XRSnapToTrait? {
    if (!truthy(raw)) return null
    val r = MiniJson.asMap(raw) ?: emptyMap()
    val g = r["grid"]
    val vec = finiteVec3(g)
    val grid =
      when {
        vec != null -> vec.map { clampNum(it, 0.001, 100.0, 0.1) }
        g is Number && g.toDouble().isFinite() && g.toDouble() > 0.0 ->
          List(3) { clampNum(g, 0.001, 100.0, 0.1) }
        else -> null
      }
    val surf = r["surface"]
    return XRSnapToTrait(
      grid = grid,
      angleDeg = clampNum(r["angleDeg"], 0.0, 180.0, 0.0),
      surface = if (surf is String && surf in SNAP_SURFACES) surf else "none",
      socketTag = shortString(r["socketTag"], 128) ?: "",
      radius = clampNum(r["radius"], 0.01, 2.0, 0.15),
    )
  }

  /** Port of `parseSnapSocket()`. */
  @JvmStatic
  fun parseSnapSocket(raw: Any?): XRSnapSocketTrait? {
    if (raw is String) {
      val tag = shortString(raw, 128) ?: return null
      return XRSnapSocketTrait(tag = tag)
    }
    val r = MiniJson.asMap(raw) ?: return null
    val tag = shortString(r["tag"], 128) ?: return null
    return XRSnapSocketTrait(
      tag = tag,
      radius = clampNum(r["radius"], 0.01, 2.0, 0.15),
      alignRotation = r["alignRotation"] != false,
      highlightColor = safeHexColor(r["highlightColor"], "#22c55e"),
    )
  }

  /** Port of `parseGaze()`. */
  @JvmStatic
  fun parseGaze(raw: Any?): XRGazeTrait? {
    if (!truthy(raw)) return null
    val r = MiniJson.asMap(raw)
    if (r != null && r["enabled"] == false) return null
    val act = r?.get("action")
    return XRGazeTrait(
      enabled = true,
      dwellMs = jsRound(clampNum(r?.get("dwellMs"), 250.0, 10000.0, 1200.0)).toInt(),
      repeat = r?.get("repeat") == true,
      action = if (act == "ask") "ask" else "select",
    )
  }

  /** Port of `parseCutaway()`: `[nx, ny, nz]` or `{normal: [nx, ny, nz], castShadow?: boolean}`. */
  @JvmStatic
  fun parseCutaway(raw: Any?): XRCutawayTrait? {
    if (!truthy(raw)) return null
    val r = MiniJson.asMap(raw)
    if (r != null && r["enabled"] == false) return null
    val n = finiteVec3(r?.get("normal") ?: raw) ?: return null
    val len = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2])
    if (len < 1e-8) return null
    return XRCutawayTrait(
      normal = listOf(n[0] / len, n[1] / len, n[2] / len),
      castShadow = r?.get("castShadow") != false,
    )
  }

  /** Port of `parseExplode()`. */
  @JvmStatic
  fun parseExplode(raw: Any?): XRExplodeTrait? {
    if (!truthy(raw)) return null
    val r = MiniJson.asMap(raw)
    if (r != null && r["enabled"] == false) return null
    val rawDir = finiteVec3(r?.get("direction"))
    var direction: List<Double>? = null
    if (rawDir != null) {
      val len = Math.sqrt(rawDir[0] * rawDir[0] + rawDir[1] * rawDir[1] + rawDir[2] * rawDir[2])
      if (len > 1e-8) {
        direction = listOf(rawDir[0] / len, rawDir[1] / len, rawDir[2] / len)
      }
    }
    return XRExplodeTrait(
      enabled = true,
      direction = direction,
      distance = clampNum(r?.get("distance"), 0.0, 10.0, 0.35),
      layer = jsRound(clampNum(r?.get("layer"), 1.0, 10.0, 1.0)).toInt(),
      leaderLine = r?.get("leaderLine") != false,
    )
  }

  /** Sanitizes an `anchor.id` or persistence key. */
  @JvmStatic
  fun safeAnchorId(raw: Any?): String? {
    val s =
      (raw as? String)?.trim()?.let { if (it.length > 128) it.substring(0, 128) else it }
        ?: return null
    if (s.isEmpty() || s in FORBIDDEN_ANCHOR_IDS) return null
    for (c in s) if (c.code <= 0x1F || c.code == 0x7F) return null
    return s
  }

  /** Port of `parseAnchorPersist()`. */
  @JvmStatic
  fun parseAnchorPersist(raw: Any?): XRAnchorPersistTrait? {
    val r = MiniJson.asMap(raw) ?: return null
    if (r["persist"] == false) return null
    val id = safeAnchorId(r["id"])
    if (r["persist"] != true && id == null) return null
    return XRAnchorPersistTrait(id = id, persist = true)
  }

  /** Canonical `userData.xr.interact` kinds (the web walkthrough's specific classifications). */
  @JvmStatic val INTERACT_KINDS: List<String> = listOf("door", "window", "drawer", "elevator")

  /**
   * Port of `parseInteract()`: case-insensitive canonical kind, otherwise `null` (the web
   * walkthrough still treats other truthy values as a generic interactive target).
   */
  @JvmStatic
  fun parseInteract(raw: Any?): String? {
    val k = (raw as? String)?.trim()?.lowercase(java.util.Locale.US) ?: return null
    return if (k in INTERACT_KINDS) k else null
  }

  /** Port of `parseNavigable()`. */
  @JvmStatic
  fun parseNavigable(raw: Any?): String? {
    if (raw == true) return "walkable"
    if (raw == false) return "blocked"
    if (raw is String) {
      val s = raw.trim().lowercase(java.util.Locale.ROOT)
      if (s == "walkable" || s == "blocked") return s
      return null
    }
    val m = MiniJson.asMap(raw)?.get("mode")
    if (m == true) return "walkable"
    if (m == false) return "blocked"
    if (m is String) {
      val s = m.trim().lowercase(java.util.Locale.ROOT)
      if (s == "walkable" || s == "blocked") return s
    }
    return null
  }

  /** Extracts canonical navigable (`"walkable"` | `"blocked"`) from an `extras` map. */
  @JvmStatic
  fun extractMetaNavigable(meta: Map<String, Any?>?): String? {
    if (meta == null) return null
    val xr = MiniJson.asMap(meta["xr"])
    val xrWt = MiniJson.asMap(xr?.get("walkthrough"))
    val topWt = MiniJson.asMap(meta["walkthrough"])
    return parseNavigable(meta["walkable"])
      ?: parseNavigable(xr?.get("walkable"))
      ?: parseNavigable(xr?.get("navigable"))
      ?: parseNavigable(meta["navigable"])
      ?: parseNavigable(xrWt?.get("walkable"))
      ?: parseNavigable(xrWt?.get("navigable"))
      ?: parseNavigable(topWt?.get("walkable"))
      ?: parseNavigable(topWt?.get("navigable"))
  }

  /** Extracts canonical navigable for a glTF node with exact cross-platform precedence. */
  @JvmStatic
  fun extractNodeNavigable(
    nodeExtras: Map<String, Any?>?,
    sc: Map<String, Any?>?,
    meshExtras: Map<String, Any?>?,
  ): String? =
    extractMetaNavigable(nodeExtras)
      ?: parseNavigable(sc?.get("navigable"))
      ?: parseNavigable(sc?.get("walkable"))
      ?: extractMetaNavigable(meshExtras)

  /** Port of `parseBloomTrait()`. */
  @JvmStatic
  fun parseBloom(raw: Any?): XRBloomTrait? {
    if (raw == null || raw == false) return null
    if (raw is Number) {
      val v = raw.toDouble()
      if (!v.isFinite() || v <= 0.0) return null
      return XRBloomTrait(enabled = true, strength = clampNum(v, 0.0, 5.0, 0.35))
    }
    if (raw == true) return XRBloomTrait()
    val r = MiniJson.asMap(raw) ?: return null
    if (r["enabled"] == false) return null
    val strength = clampNum(r["strength"] ?: r["intensity"], 0.0, 5.0, 0.35)
    if (strength <= 0.0) return null
    return XRBloomTrait(
      enabled = true,
      strength = strength,
      threshold = clampNum(r["threshold"], 0.0, 4.0, 0.8),
      radius = clampNum(r["radius"], 0.0, 2.0, 0.5),
    )
  }

  /** Port of `parseOutlineTrait()`. */
  @JvmStatic
  fun parseOutline(raw: Any?): XROutlineTrait? {
    if (!truthy(raw)) return null
    if (raw is String) {
      return XROutlineTrait(enabled = true, color = safeHexColor(raw, "#38bdf8"))
    }
    if (raw == true) return XROutlineTrait()
    val r = MiniJson.asMap(raw) ?: return null
    if (r["enabled"] == false) return null
    val rawT = r["thickness"] ?: r["width"]
    val rawTNum = (rawT as? Number)?.toDouble()
    return XROutlineTrait(
      enabled = true,
      color = safeHexColor(r["color"], "#38bdf8"),
      // Pixels; metre-sized values (< 0.25, e.g. the documented 0.025) are converted like web/iOS.
      thickness =
        clampNum(
          if (rawTNum != null && rawTNum > 0.0 && rawTNum < 0.25) maxOf(1.5, rawTNum * 140.0)
          else rawT,
          0.5,
          20.0,
          3.0,
        ),
      pulse = r["pulse"] == true,
    )
  }

  /** Port of `parseIKTrait()`. */
  @JvmStatic
  fun parseIK(raw: Any?): XRIKTrait? {
    val r = MiniJson.asMap(raw) ?: return null
    if (r["enabled"] == false) return null
    val root = safeAnchorId(r["root"]) ?: return null
    val effector = safeAnchorId(r["effector"]) ?: return null
    val mid = safeAnchorId(r["mid"])
    val rawTarget = r["target"]
    val targetVec = finiteVec3(rawTarget)?.map { clampNum(it, -1000.0, 1000.0, 0.0) }
    val targetName = if (targetVec == null) safeAnchorId(rawTarget) else null
    if (targetVec == null && targetName == null) return null
    // `pole` is a scene-space point or a node name; `poleTarget` is accepted as an alias.
    val rawPole = r["pole"] ?: r["poleTarget"]
    val poleVec = finiteVec3(rawPole)?.map { clampNum(it, -1000.0, 1000.0, 0.0) }
    val poleName = if (poleVec == null) safeAnchorId(rawPole) else null
    val solverRaw = r["solver"]
    val solver =
      when (solverRaw) {
        "fabrik" -> "fabrik"
        "two-bone" -> "two-bone"
        else -> if (mid != null) "two-bone" else "fabrik"
      }
    return XRIKTrait(
      root = root,
      mid = mid,
      effector = effector,
      targetName = targetName,
      targetPosition = targetVec,
      pole = poleVec,
      poleName = poleName,
      solver = solver,
      iterations = jsRound(clampNum(r["iterations"], 1.0, 32.0, 8.0)).toInt(),
      tolerance = clampNum(r["tolerance"], 1e-5, 0.1, 1e-3),
      weight = clampNum(r["weight"], 0.0, 1.0, 1.0),
    )
  }

  private val DEFAULT_LOD_DISTANCES = listOf(0.0, 3.0, 8.0)
  private val DEFAULT_LOD_RATIOS = listOf(1.0, 0.5, 0.25, 0.125)

  /** Port of `selectLodLevelIndex()`. */
  @JvmStatic
  @JvmOverloads
  fun selectLodLevelIndex(
    distance: Double,
    distances: List<Double>,
    cullDistance: Double? = null,
    currentLevel: Int = -1,
    hysteresis: Double = 0.0,
  ): Int =
    LodController.selectLodLevelIndex(distance, distances, cullDistance, currentLevel, hysteresis)

  /** Port of `parseLod()`. */
  @JvmStatic
  fun parseLod(raw: Any?): XRLodTrait? {
    if (!truthy(raw)) return null
    if (raw == true) {
      return XRLodTrait()
    }
    if (raw is List<*>) {
      val parsed = ArrayList<Double>()
      val count = Math.min(raw.size, 8)
      for (i in 0 until count) {
        val n = (raw[i] as? Number)?.toDouble()
        if (n != null && n.isFinite() && n >= 0.0) {
          parsed.add(clampNum(n, 0.0, 500.0, 0.0))
        }
      }
      if (parsed.isEmpty()) return null
      parsed.sort()
      val levels = parsed.mapIndexed { idx, dist ->
        val r =
          if (idx < DEFAULT_LOD_RATIOS.size) DEFAULT_LOD_RATIOS[idx]
          else Math.max(0.05, Math.pow(0.5, idx.toDouble()))
        XRLodLevel(distance = dist, ratio = r)
      }
      return XRLodTrait(
        enabled = true,
        distances = parsed,
        levels = levels,
        cullDistance = null,
        hysteresis = 0.05,
      )
    }
    val r = MiniJson.asMap(raw) ?: return null
    if (r["enabled"] == false) return null

    var levels = ArrayList<XRLodLevel>()
    var distances = ArrayList<Double>()
    val rawLevels = r["levels"] as? List<*>
    val rawDists = (r["distances"] ?: r["thresholds"]) as? List<*>

    if (rawLevels != null && rawLevels.isNotEmpty()) {
      val count = Math.min(rawLevels.size, 8)
      for (i in 0 until count) {
        val item = rawLevels[i]
        if (item is Number) {
          val d = item.toDouble()
          if (d.isFinite() && d >= 0.0) {
            val cd = clampNum(d, 0.0, 500.0, 0.0)
            val defR =
              if (i < DEFAULT_LOD_RATIOS.size) DEFAULT_LOD_RATIOS[i]
              else Math.max(0.05, Math.pow(0.5, i.toDouble()))
            levels.add(XRLodLevel(distance = cd, ratio = defR))
          }
        } else {
          val obj = MiniJson.asMap(item) ?: continue
          val dRaw = obj["distance"] ?: obj["threshold"]
          val d =
            if (dRaw is Number && dRaw.toDouble().isFinite() && dRaw.toDouble() >= 0.0) {
              clampNum(dRaw.toDouble(), 0.0, 500.0, 0.0)
            } else if (i < DEFAULT_LOD_DISTANCES.size) {
              DEFAULT_LOD_DISTANCES[i]
            } else {
              i * 5.0
            }
          val ratioRaw = obj["ratio"] ?: obj["decimate"]
          val defR =
            if (i < DEFAULT_LOD_RATIOS.size) DEFAULT_LOD_RATIOS[i]
            else Math.max(0.05, Math.pow(0.5, i.toDouble()))
          val ratio =
            if (ratioRaw is Number && ratioRaw.toDouble().isFinite()) {
              clampNum(ratioRaw.toDouble(), 0.05, 1.0, defR)
            } else {
              defR
            }
          levels.add(XRLodLevel(distance = d, ratio = ratio))
        }
      }
      levels.sortBy { it.distance }
      distances = ArrayList(levels.map { it.distance })
    } else if (rawDists != null && rawDists.isNotEmpty()) {
      val count = Math.min(rawDists.size, 8)
      for (i in 0 until count) {
        val n = (rawDists[i] as? Number)?.toDouble()
        if (n != null && n.isFinite() && n >= 0.0) {
          distances.add(clampNum(n, 0.0, 500.0, 0.0))
        }
      }
      distances.sort()
      levels =
        ArrayList(
          distances.mapIndexed { idx, dist ->
            val defR =
              if (idx < DEFAULT_LOD_RATIOS.size) DEFAULT_LOD_RATIOS[idx]
              else Math.max(0.05, Math.pow(0.5, idx.toDouble()))
            XRLodLevel(distance = dist, ratio = defR)
          }
        )
    }

    if (distances.isEmpty()) {
      distances = ArrayList(DEFAULT_LOD_DISTANCES)
      levels = ArrayList(listOf(XRLodLevel(0.0, 1.0), XRLodLevel(3.0, 0.5), XRLodLevel(8.0, 0.25)))
    }

    val hysteresis = clampNum(r["hysteresis"], 0.0, 0.5, 0.05)
    val cullRaw = (r["cullDistance"] ?: r["cull"] ?: r["maxDistance"]) as? Number
    val cullDistance =
      if (cullRaw != null && cullRaw.toDouble().isFinite() && cullRaw.toDouble() > 0.0) {
        val maxD = distances.lastOrNull() ?: 8.0
        clampNum(cullRaw.toDouble(), Math.max(0.5, maxD + 0.5), 1000.0, maxD + 10.0)
      } else {
        null
      }

    return XRLodTrait(
      enabled = true,
      distances = distances,
      levels = levels,
      cullDistance = cullDistance,
      hysteresis = hysteresis,
    )
  }

  /**
   * Evaluates the canonical PBR tone-mapping curve (`neutral`, `aces`, `agx`, `reinhard`, `none`),
   * matching `evaluateToneMapping()` in `three-view.ts`.
   */
  @JvmStatic
  fun evaluateToneMapping(
    rIn: Double,
    gIn: Double,
    bIn: Double,
    mode: String,
    exposure: Double = 1.0,
  ): DoubleArray {
    val exp = if (exposure.isFinite()) Math.max(0.0, exposure) else 1.0
    var r = Math.max(0.0, (if (rIn.isFinite()) rIn else 0.0) * exp)
    var g = Math.max(0.0, (if (gIn.isFinite()) gIn else 0.0) * exp)
    var b = Math.max(0.0, (if (bIn.isFinite()) bIn else 0.0) * exp)
    fun clamp01(v: Double): Double = v.coerceIn(0.0, 1.0)
    when (mode.lowercase()) {
      "none" -> return doubleArrayOf(clamp01(r), clamp01(g), clamp01(b))
      "reinhard" -> return doubleArrayOf(r / (r + 1.0), g / (g + 1.0), b / (b + 1.0))
      "aces" -> {
        fun aces(x: Double): Double {
          val c = x * 0.6
          return clamp01((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14))
        }
        return doubleArrayOf(aces(r), aces(g), aces(b))
      }
      "agx" -> {
        val ir = 0.84247906 * r + 0.0784336 * g + 0.07922375 * b
        val ig = 0.04232824 * r + 0.87846864 * g + 0.07916613 * b
        val ib = 0.04237565 * r + 0.0784336 * g + 0.87914297 * b
        fun sig(v: Double): Double {
          val ev = clamp01((Math.log(Math.max(v, 1e-6)) / Math.log(2.0) + 12.47393) / 16.5)
          val x2 = ev * ev
          val x4 = x2 * x2
          return 15.5 * x4 * x2 - 40.14 * x4 * ev + 31.96 * x4 - 6.868 * x2 * ev +
            0.4298 * x2 +
            0.1191 * ev - 0.00232
        }
        val sr = sig(ir)
        val sg = sig(ig)
        val sb = sig(ib)
        val or = 1.196879 * sr - 0.09802088 * sg - 0.09902974 * sb
        val og = -0.05289685 * sr + 1.15190313 * sg - 0.09896118 * sb
        val ob = -0.05297164 * sr - 0.09804345 * sg + 1.15107367 * sb
        return doubleArrayOf(
          clamp01(Math.pow(Math.max(or, 0.0), 2.2)),
          clamp01(Math.pow(Math.max(og, 0.0), 2.2)),
          clamp01(Math.pow(Math.max(ob, 0.0), 2.2)),
        )
      }
      else -> {
        val startCompression = 0.76
        val desaturation = 0.15
        val x = Math.min(r, Math.min(g, b))
        val offset = if (x < 0.08) x - 6.25 * x * x else 0.04
        r -= offset
        g -= offset
        b -= offset
        val peak = Math.max(r, Math.max(g, b))
        if (peak < startCompression) {
          return doubleArrayOf(clamp01(r), clamp01(g), clamp01(b))
        }
        val d = 1.0 - startCompression
        val newPeak = 1.0 - (d * d) / (peak + d - startCompression)
        val scale = newPeak / peak
        r *= scale
        g *= scale
        b *= scale
        val gt = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0)
        return doubleArrayOf(
          clamp01(r + (newPeak - r) * gt),
          clamp01(g + (newPeak - g) * gt),
          clamp01(b + (newPeak - b) * gt),
        )
      }
    }
  }

  /** JavaScript `Math.round` (half rounds toward +infinity). */
  private fun jsRound(v: Double): Double = Math.floor(v + 0.5)

  /**
   * Builds the canonical trait set for one node. `extras.xr` ([xr]) is authoritative (it is the
   * authored bag merged with `normalizeXRTraits()` output); `ANDROID_xr_scenecore` ([sc]) fills
   * gaps for files that only carry the component map.
   */
  private fun buildTraits(
    idx: Int,
    name: String,
    xr: Map<String, Any?>,
    sc: Map<String, Any?>,
    resolvedNav: String? = null,
  ): XRLiveNodeTraits {
    val traitList = (xr["traits"] as? List<*>) ?: emptyList<Any?>()
    fun has(t: String) = traitList.contains(t)
    val interactable = MiniJson.asMap(sc["interactable"])
    val movable = MiniJson.asMap(sc["movable"])

    // grab
    val grabRaw = xr["grab"]
    var grabMode: String? =
      when {
        grabRaw == "1-hand" || grabRaw == "2-hand" -> grabRaw as String
        grabRaw == true || xr["grabbable"] == true || has("grab") -> "2-hand"
        else -> null
      }
    if (grabMode == null && (movable?.get("systemMovable") == true || interactable != null)) {
      val m = interactable?.get("mode")
      grabMode = if (m == "1-hand" || m == "2-hand") m as String else "2-hand"
    }

    // scale
    val scaleRaw = xr["scale"] ?: xr["scalable"]
    var scalable = false
    var minScale = 0.05
    var maxScale = 5.0
    if (truthy(scaleRaw) || has("scale")) {
      // `scale: false` deliberately wins over a legacy `scalable: true`.
      val s = MiniJson.asMap(scaleRaw) ?: emptyMap()
      minScale = clampNum(s["min"], 0.001, 1000.0, 0.05)
      maxScale = clampNum(s["max"], minScale, 1000.0, Math.max(minScale, 5.0))
      scalable = true
    } else if (scaleRaw == null && movable?.get("scaleInZ") == true) {
      minScale = clampNum(movable["minScale"], 0.001, 1000.0, 0.05)
      maxScale = clampNum(movable["maxScale"], minScale, 1000.0, Math.max(minScale, 5.0))
      scalable = true
    }

    // billboard
    val bb = xr["billboard"]
    val billboard =
      when {
        bb is String && bb in BILLBOARDS -> bb
        bb == true || has("billboard") -> "capsule"
        else ->
          (MiniJson.asMap(sc["billboard"])?.get("mode") as? String)?.takeIf { it in BILLBOARDS }
      }

    // follow
    var follow: String? = null
    var lazy: XRLazyFollowOptions? = null
    val f = xr["follow"]
    val fMap = MiniJson.asMap(f)
    if (f is String && f.isNotEmpty()) {
      follow = if (f == "hand-left" || f == "hand-right") f else "head"
    } else if (fMap != null && fMap["lazy"] == false) {
      // `{lazy: false}` objects are eager spring follows.
      val m = fMap["mode"]
      follow = if (m == "hand-left" || m == "hand-right") m as String else "head"
    } else if (f != null) {
      lazy = parseLazyFollow(f)
    } else {
      val scf = MiniJson.asMap(sc["follow"])
      if (scf != null) {
        if (scf["lazy"] == true) {
          // The SceneCore component names the anchor `target`; the schema calls it `mode`.
          lazy = parseLazyFollow(scf + ("mode" to scf["target"]))
        } else {
          val t = scf["target"]
          follow = if (t == "hand-left" || t == "hand-right") t as String else "head"
        }
      }
    }
    if (lazy != null) follow = lazy.mode
    val lz = lazy ?: XRLazyFollowOptions()

    // anchor
    val anchorRaw = xr["anchor"]
    val anchorObj = MiniJson.asMap(anchorRaw)
    val scAnchor = MiniJson.asMap(sc["anchor"])
    val anchor =
      when {
        anchorRaw is String && anchorRaw in ANCHORS -> anchorRaw
        anchorObj != null -> (anchorObj["target"] as? String)?.takeIf { it in ANCHORS }
        scAnchor != null ->
          (scAnchor["semanticType"] as? String)?.lowercase()?.takeIf { it in ANCHORS }
            ?: (scAnchor["planeType"] as? String)?.lowercase()?.takeIf { it in ANCHORS }
        else -> null
      }
    val anchorPersist =
      parseAnchorPersist(anchorRaw)
        ?: parseAnchorPersist(xr["anchorPersist"])
        ?: parseAnchorPersist(scAnchor)

    // physics
    val ph = xr["physics"] ?: MiniJson.asMap(sc["rigidbody"])?.get("type")
    val physics = if (ph == "dynamic" || ph == "static") ph as String else null

    val splat =
      safeMediaUrl(xr["splatUrl"]) ?: safeMediaUrl(MiniJson.asMap(sc["splat"])?.get("url"))
    val slot =
      shortString(xr["spatialSlot"]) ?: shortString(MiniJson.asMap(sc["spatialPanel"])?.get("slot"))

    return XRLiveNodeTraits(
      nodeIndex = idx,
      name = name,
      grabbable = grabMode != null,
      scalable = scalable,
      billboard = billboard,
      anchor = anchor,
      follow = follow,
      physics = physics,
      grabMode = grabMode,
      minScale = minScale,
      maxScale = maxScale,
      followLazy = lazy != null,
      followDistance = lz.distance,
      followDeadzoneDeg = lz.deadzoneDeg,
      followStiffness = lz.stiffness,
      followHeight = lz.height,
      followFaceUser = lz.faceUser,
      followSnapOnStart = lz.snapOnStart,
      orbit = parseOrbit(xr["orbit"] ?: sc["orbit"]),
      handles = parseHandles(xr["handles"] ?: sc["resizable"]),
      particles = parseParticles(xr["particles"] ?: sc["particles"]),
      holdToAsk = parseHoldToAsk(xr["holdToAsk"] ?: sc["holdToAsk"]),
      worldUnderstanding =
        parseWorldUnderstanding(xr["worldUnderstanding"] ?: sc["worldUnderstanding"]),
      splatUrl = splat,
      spatialSlot = slot,
      audio =
        (xr["audio"] ?: sc["spatialAudio"])?.let { raw ->
          if (raw is String && isAudioPresetName(raw.trim())) null else parseSpatialAudio(raw)
        },
      audioEmitter =
        parseAudioEmitter(
          xr["audioEmitter"]
            ?: xr["spatialAudio"]
            ?: sc["audioEmitter"]
            ?: xr["audio"]?.takeIf { raw ->
              val m = MiniJson.asMap(raw)
              (raw is String && isAudioPresetName(raw.trim())) ||
                (m != null &&
                  ("preset" in m ||
                    "distanceModel" in m ||
                    "coneInnerAngle" in m ||
                    "maxDistance" in m ||
                    "volume" in m))
            }
        ),
      dimensions = parseDimensions(xr["dimensions"] ?: sc["dimensions"]),
      snapTo = parseSnapTo(xr["snapTo"] ?: sc["snapTo"]),
      snapSocket = parseSnapSocket(xr["snapSocket"] ?: sc["snapSocket"]),
      gaze = parseGaze(xr["gaze"] ?: sc["gaze"]),
      explode = parseExplode(xr["explode"] ?: sc["explode"]),
      cutaway = parseCutaway(xr["cutaway"] ?: sc["cutaway"]),
      boundsIgnore = xr["boundsIgnore"] == true || sc["boundsIgnore"] == true,
      collider = parseCollider(xr["collider"] ?: sc["collider"]),
      mobility = parseMobility(xr["mobility"] ?: sc["mobility"]),
      lighting = parseLightingFromXR(xr, sc),
      planarMirror = parsePlanarMirror(xr["planarMirror"] ?: sc["planarMirror"]),
      anchorPersist = anchorPersist,
      bloom = parseBloom(xr["bloom"] ?: sc["bloom"]),
      outline = parseOutline(xr["outline"] ?: sc["outline"]),
      ik = parseIK(xr["ik"] ?: sc["ik"]),
      lod = parseLod(xr["lod"] ?: sc["lod"]),
      navigable =
        resolvedNav
          ?: parseNavigable(xr["walkable"])
          ?: parseNavigable(xr["navigable"])
          ?: parseNavigable(MiniJson.asMap(xr["walkthrough"])?.get("walkable"))
          ?: parseNavigable(MiniJson.asMap(xr["walkthrough"])?.get("navigable"))
          ?: parseNavigable(sc["navigable"])
          ?: parseNavigable(sc["walkable"]),
      interact = parseInteract(xr["interact"]),
      sync = (xr["sync"] as? Boolean) ?: (MiniJson.asMap(sc["sync"])?.get("enabled") as? Boolean),
      pointerEvents = if (xr["pointerEvents"] == "none") "none" else null,
      schemaVersion =
        ((sc["schemaVersion"] ?: xr["schemaVersion"]) as? Number)?.toInt()?.takeIf { it >= 1 } ?: 1,
    )
  }

  @JvmStatic
  fun parseCollider(raw: Any?): String? {
    return when (raw) {
      is Boolean -> if (raw) "true" else "false"
      is String ->
        when (raw.trim().lowercase(java.util.Locale.US)) {
          "false", "none", "off" -> "false"
          "true", "mesh" -> "true"
          "box", "obb" -> "box"
          "capsule" -> "capsule"
          "only", "proxy", "invisible" -> "only"
          else -> null
        }
      else -> null
    }
  }

  private fun parseMobility(raw: Any?): String? {
    val s = (raw as? String)?.trim()?.lowercase() ?: return null
    return if (s == "static" || s == "dynamic") s else null
  }

  /**
   * Resolves effective node mobility (`"static"` or `"dynamic"`), honoring explicit
   * `traits.mobility` and otherwise inferring `"dynamic"` from interactive/physics traits.
   */
  @JvmStatic
  fun inferMobility(
    traits: XRLiveNodeTraits?,
    hasAnimation: Boolean = false,
    hasSkin: Boolean = false,
  ): String {
    if (traits?.mobility != null) return traits.mobility
    if (hasAnimation || hasSkin) return "dynamic"
    if (
      traits != null &&
        (traits.grabbable ||
          traits.follow != null ||
          traits.orbit != null ||
          traits.physics == "dynamic")
    ) {
      return "dynamic"
    }
    return "static"
  }

  private fun normalizeLightingRole(raw: Any?): String? {
    val s = (raw as? String)?.trim()?.lowercase() ?: return null
    return when (s) {
      "interior", "interior-lamp", "interior_lamp" -> "interior-lamp"
      "exterior", "exterior-night", "exterior_night", "exterior-lamp", "exterior_lamp" ->
        "exterior-lamp"
      "task" -> "task"
      "accent" -> "accent"
      "sun" -> "sun"
      else -> null
    }
  }

  private fun defaultLightingParams(role: String): Triple<Double, Double, Double> =
    when (role) {
      "interior-lamp" -> Triple(10.0, 12.0, 2.5)
      "exterior-lamp" -> Triple(2.0, 8.0, 3.0)
      "task" -> Triple(16.0, 10.0, 2.0)
      "accent" -> Triple(6.0, 12.0, 1.8)
      "sun" -> Triple(0.0, 12.0, 0.0)
      else -> Triple(10.0, 12.0, 2.5)
    }

  private fun parseLighting(raw: Any?): XRLightingTrait? {
    val m = MiniJson.asMap(raw) ?: return null
    val role = normalizeLightingRole(m["role"]) ?: "interior-lamp"
    val (defaultDusk, defaultFade, defaultPeak) = defaultLightingParams(role)
    val duskThreshold = clampNum(m["duskThreshold"], -30.0, 45.0, defaultDusk)
    val fadeWidth = clampNum(m["fadeWidth"], 0.5, 45.0, defaultFade)
    val emissivePeak = clampNum(m["emissivePeak"], 0.0, 20.0, defaultPeak)
    val targetMesh =
      (m["targetMesh"] as? String)?.takeIf { it.isNotEmpty() }?.take(256)
    return XRLightingTrait(
      role = role,
      duskThreshold = duskThreshold,
      fadeWidth = fadeWidth,
      emissivePeak = emissivePeak,
      targetMesh = targetMesh,
    )
  }

  private fun parseLightingFromXR(
    xr: Map<String, Any?>,
    sc: Map<String, Any?>,
  ): XRLightingTrait? {
    parseLighting(xr["lighting"] ?: sc["lighting"])?.let { return it }
    val role =
      normalizeLightingRole(xr["lightRole"] ?: sc["lightRole"])
        ?: normalizeLightingRole(xr["emissiveRole"] ?: sc["emissiveRole"])
        ?: normalizeLightingRole(xr["role"] ?: sc["role"])
        ?: return null
    val (defaultDusk, defaultFade, defaultPeak) = defaultLightingParams(role)
    val duskThreshold = clampNum(xr["duskThreshold"] ?: sc["duskThreshold"], -30.0, 45.0, defaultDusk)
    val fadeWidth = clampNum(xr["fadeWidth"] ?: sc["fadeWidth"], 0.5, 45.0, defaultFade)
    val emissivePeak = clampNum(xr["emissivePeak"] ?: sc["emissivePeak"], 0.0, 20.0, defaultPeak)
    val targetMesh =
      ((xr["targetMesh"] ?: sc["targetMesh"]) as? String)?.takeIf { it.isNotEmpty() }?.take(256)
    return XRLightingTrait(
      role = role,
      duskThreshold = duskThreshold,
      fadeWidth = fadeWidth,
      emissivePeak = emissivePeak,
      targetMesh = targetMesh,
    )
  }

  /** Parses `userData.xr.planarMirror` (`true` or `{ resolution, roughness, maxDistance, ... }`). */
  @JvmStatic
  fun parsePlanarMirror(raw: Any?): XRPlanarMirrorTrait? {
    if (raw == null || raw == false) return null
    if (raw == true) return XRPlanarMirrorTrait()
    val r = MiniJson.asMap(raw) ?: return null
    if (r["enabled"] == false) return null
    var normal = listOf(0.0, 0.0, 1.0)
    val n = finiteVec3(r["normal"])
    if (n != null) {
      val len = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2])
      if (len > 1e-6) {
        normal = listOf(n[0] / len, n[1] / len, n[2] / len)
      }
    }
    return XRPlanarMirrorTrait(
      resolution = Math.round(clampNum(r["resolution"], 64.0, 2048.0, 512.0)).toInt(),
      roughness = clampNum(r["roughness"], 0.0, 1.0, 0.04),
      maxDistance = clampNum(r["maxDistance"], 0.5, 100.0, 8.0),
      normal = normal,
      tint = safeHexColor(r["tint"], "#ffffff"),
      samples = Math.round(clampNum(r["samples"], 0.0, 8.0, 4.0)).toInt(),
      clipBias = clampNum(r["clipBias"], 0.0, 0.1, 0.003),
      maxBounces = Math.round(clampNum(r["maxBounces"], 1.0, 2.0, 1.0)).toInt(),
      dirtyThreshold = clampNum(r["dirtyThreshold"], 0.0, 0.5, 0.002),
      anisotropy = Math.round(clampNum(r["anisotropy"], 1.0, 16.0, 4.0)).toInt(),
      fallbackColor = safeHexColor(r["fallbackColor"], "").ifEmpty { null },
      occlusionCheck = r["occlusionCheck"] == true,
    )
  }

  // ---------------------------------------------------------------------------------------------
  // Legacy lenient scanner, used only when the JSON document fails strict parsing.
  // ---------------------------------------------------------------------------------------------

  private fun parseNodeTraitsLegacy(json: String): List<XRLiveNodeTraits> {
    // `"nodes"` also appears under `scenes` as an array of indices; the node
    // definitions are the occurrence whose array holds objects.
    var arrayContent: String? = null
    var searchFrom = 0
    while (arrayContent == null) {
      val nodesStart = json.indexOf("\"nodes\"", searchFrom)
      if (nodesStart < 0) return emptyList()
      val arrayOpen = json.indexOf('[', nodesStart)
      if (arrayOpen < 0) return emptyList()
      val block = extractBalancedBlock(json, arrayOpen, '[', ']') ?: return emptyList()
      if (block.drop(1).trimStart().startsWith("{")) {
        arrayContent = block
      } else {
        searchFrom = arrayOpen + 1
      }
    }

    val results = mutableListOf<XRLiveNodeTraits>()
    var cursor = 0
    var nodeIdx = 0
    while (cursor < arrayContent.length) {
      val objStart = arrayContent.indexOf('{', cursor)
      if (objStart < 0) break
      val nodeObj = extractBalancedBlock(arrayContent, objStart, '{', '}') ?: break
      cursor = objStart + nodeObj.length

      if (nodeObj.contains("\"xr\"") || nodeObj.contains("\"ANDROID_xr_scenecore\"")) {
        val topLevelNode = stripNestedObjects(nodeObj)
        val name = extractJsonStringField(topLevelNode, "name") ?: "Node_$nodeIdx"
        val xrSub = extractSubObject(nodeObj, "xr") ?: ""
        val sceneCoreSub = extractSubObject(nodeObj, "ANDROID_xr_scenecore") ?: ""
        val xrBlock =
          if (xrSub.isNotEmpty() || sceneCoreSub.isNotEmpty()) "$xrSub $sceneCoreSub" else nodeObj
        val grabbable =
          extractJsonBoolField(xrBlock, "grabbable") ||
            extractJsonBoolField(xrBlock, "systemMovable") ||
            hasJsonArrayStringItem(xrBlock, "traits", "grab")
        val scalable =
          extractJsonBoolField(xrBlock, "scalable") ||
            extractJsonBoolField(xrBlock, "scaleInZ") ||
            hasJsonArrayStringItem(xrBlock, "traits", "scale")
        val billboard =
          extractJsonStringField(xrBlock, "billboard")
            ?: extractJsonStringField(extractSubObject(xrBlock, "billboard") ?: "", "mode")
            ?: if (
              extractJsonBoolField(xrBlock, "billboard") ||
                hasJsonArrayStringItem(xrBlock, "traits", "billboard")
            ) {
              "capsule"
            } else {
              null
            }
        val anchor =
          extractJsonStringField(xrBlock, "anchor")
            ?: extractJsonStringField(xrBlock, "planeType")?.lowercase()
        val follow = extractJsonStringField(xrBlock, "follow")
        val physics = extractJsonStringField(xrBlock, "physics")
        val pointerEvents = extractJsonStringField(xrBlock, "pointerEvents")

        results.add(
          XRLiveNodeTraits(
            nodeIndex = nodeIdx,
            name = name,
            grabbable = grabbable,
            scalable = scalable,
            billboard = billboard,
            anchor = anchor,
            follow = follow,
            physics = physics,
            pointerEvents = pointerEvents,
          )
        )
      }
      nodeIdx++
    }
    return results
  }

  private fun extractBalancedBlock(
    src: String,
    openIdx: Int,
    openChar: Char,
    closeChar: Char,
  ): String? {
    var depth = 0
    var inString = false
    var escaped = false
    for (i in openIdx until src.length) {
      val ch = src[i]
      if (escaped) {
        escaped = false
        continue
      }
      if (ch == '\\' && inString) {
        escaped = true
        continue
      }
      if (ch == '"') {
        inString = !inString
        continue
      }
      if (!inString) {
        if (ch == openChar) {
          depth++
        } else if (ch == closeChar) {
          depth--
          if (depth == 0) {
            return src.substring(openIdx, i + 1)
          }
        }
      }
    }
    return null
  }

  private fun stripNestedObjects(nodeObj: String): String {
    val sb = StringBuilder()
    var depth = 0
    var inString = false
    var escaped = false
    for (i in nodeObj.indices) {
      val ch = nodeObj[i]
      if (escaped) {
        if (depth <= 1) sb.append(ch)
        escaped = false
        continue
      }
      if (ch == '\\' && inString) {
        if (depth <= 1) sb.append(ch)
        escaped = true
        continue
      }
      if (ch == '"') {
        inString = !inString
      }
      if (!inString) {
        if (ch == '{') {
          depth++
          if (depth > 1) continue
        } else if (ch == '}') {
          if (depth > 1) {
            depth--
            continue
          }
          depth--
        }
      }
      if (depth <= 1) {
        sb.append(ch)
      }
    }
    return sb.toString()
  }

  private fun extractSubObject(src: String, key: String): String? {
    val keyPattern = Regex("\"$key\"\\s*:\\s*\\{")
    val match = keyPattern.find(src) ?: return null
    val braceIdx = src.indexOf('{', match.range.first)
    if (braceIdx < 0) return null
    return extractBalancedBlock(src, braceIdx, '{', '}')
  }

  private fun extractJsonStringField(obj: String, key: String): String? {
    val pattern = Regex("\"$key\"\\s*:\\s*\"([^\"]+)\"")
    return pattern.find(obj)?.groupValues?.getOrNull(1)
  }

  private fun extractJsonBoolField(obj: String, key: String): Boolean {
    val pattern = Regex("\"$key\"\\s*:\\s*(true|false)")
    return pattern.find(obj)?.groupValues?.getOrNull(1) == "true"
  }

  private fun hasJsonArrayStringItem(obj: String, arrayKey: String, item: String): Boolean {
    val keyPattern = Regex("\"$arrayKey\"\\s*:\\s*\\[")
    val match = keyPattern.find(obj) ?: return false
    val bracketIdx = obj.indexOf('[', match.range.first)
    if (bracketIdx < 0) return false
    val arrBlock = extractBalancedBlock(obj, bracketIdx, '[', ']') ?: return false
    return Regex("\"${Regex.escape(item)}\"").containsMatchIn(arrBlock)
  }
}
