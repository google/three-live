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

/** Camera navigation mode associated with a [XRLiveRuntimeSession.CameraBookmark]. */
enum class BookmarkMode {
  ORBIT,
  WALK,
  FLY;

  companion object {
    /** Parses `"orbit"`, `"walk"`, or `"fly"` case-insensitively, or returns `null` if invalid. */
    @JvmStatic
    fun fromWireName(raw: String): BookmarkMode? =
      when (raw.trim().lowercase(java.util.Locale.US)) {
        "orbit" -> ORBIT
        "walk" -> WALK
        "fly" -> FLY
        else -> null
      }
  }
}

/** Orbit target and spherical coordinates derived from a [XRLiveRuntimeSession.CameraBookmark]. */
data class OrbitBookmarkPose(
  val targetX: Double,
  val targetY: Double,
  val targetZ: Double,
  val thetaDeg: Double,
  val phiDeg: Double,
  val distance: Double,
)

/**
 * Pure-Kotlin runtime for a compiled `three-live` scene: executes the root `KHR_interactivity`
 * behavior graph and steps lazy `follow` and `orbit` spatial traits.
 *
 * This is the Android counterpart of `three-live/src/plugins/interactivity.ts` and
 * `xr-live/src/plugins/head-follow.ts` (see `docs/xr-spatial-parity.md`). It uses no Android
 * framework classes so it is JVM-unit-testable; hosts mirror state changes onto Filament or Jetpack
 * XR SceneCore entities through [Listener].
 *
 * All positions are in the glTF scene space of the loaded model; hosts pass head / hand poses in
 * that same space. Follow and orbit write the node's local TRS, converting from scene space through
 * the parent chain when the node is not a root node.
 *
 * The session is not thread-safe; drive it from a single thread (typically the render loop). Public
 * entry points never throw on malformed graphs: invalid nodes are ignored.
 *
 * `event/onStart` runs on [start], or lazily before the first [step], [dispatchSelect],
 * [dispatchHover] or [sendEvent] call when the host never calls [start] explicitly.
 *
 * @param gltfJson the glTF 2.0 JSON document (for example the JSON chunk of a `.glb`).
 * @throws IllegalArgumentException when [gltfJson] is not a JSON object.
 */
class XRLiveRuntimeSession(gltfJson: String) {

  /**
   * Receives state changes produced by the behavior graph and trait stepping.
   *
   * Callbacks run synchronously on the thread driving the session. Do not call back into the
   * session (e.g. [dispatchSelect], [step], [sendEvent]) from a callback; queue such work instead.
   */
  interface Listener {
    /**
     * A node's local TRS changed. The arrays are reused scratch buffers that are only valid for the
     * duration of the callback.
     */
    fun onNodeTransformChanged(
      nodeIndex: Int,
      translation: FloatArray,
      rotation: FloatArray,
      scale: FloatArray,
    ) {}

    /** A node's own `KHR_node_visibility` flag changed (descendants inherit it). */
    fun onVisibilityChanged(nodeIndex: Int, visible: Boolean) {}

    /**
     * A material's PBR factors changed. Arrays are reused scratch buffers valid only during the
     * callback.
     */
    fun onMaterialChanged(
      materialIndex: Int,
      baseColorFactor: FloatArray,
      emissiveFactor: FloatArray,
      metallicFactor: Float,
      roughnessFactor: Float,
    ) {}

    /** A material's `alphaCutoff` changed. */
    fun onAlphaCutoffChanged(materialIndex: Int, alphaCutoff: Float) {}

    /** The graph executed `event/send`; [payloadJson] is a JSON object of the sent values. */
    fun onInteractivityEvent(eventId: String, payloadJson: String) {}

    /**
     * The graph started ([start] = `true`, with the glTF animation index or `-1` and its name) or
     * stopped (`animation/stop`, `animation/resetAt`) animation playback.
     */
    fun onAnimation(start: Boolean, animationIndex: Int, animationName: String?) {}

    /** Clamped forward/reverse animation (`toggleAnimation`) evaluated at [timeSec]. */
    fun onAnimationEvaluate(animationIndex: Int, animationName: String?, timeSec: Double) {}

    /** The active `KHR_materials_variants` variant changed (`null` when reset to default). */
    fun onVariantChanged(variantName: String?) {}

    /** A punctual light's animated `color` or `intensity` changed (`KHR_animation_pointer`). */
    fun onLightChanged(lightIndex: Int, color: FloatArray?, intensity: Float?) {}

    /** A node's morph target weights changed (`weights` channel). */
    fun onMorphWeightsChanged(nodeIndex: Int, weights: FloatArray) {}

    /** A material's `baseColorTexture` `KHR_texture_transform` offset changed (`KHR_animation_pointer`). */
    fun onTextureOffsetChanged(materialIndex: Int, offsetU: Float, offsetV: Float) {}

    /** An `extras.tsl` material's 68-float uniform/time staging buffer changed. */
    fun onTslUniformsChanged(materialIndex: Int, buf68: FloatArray) {}
  }

  /** Snapshot of a node's local transform. */
  class NodeTransform(val translation: FloatArray, val rotation: FloatArray, val scale: FloatArray)

  /** Clamped forward/reverse animation playback state (`toggleAnimation` / `animation/start(clamp=true)`). */
  data class ClampedAnimationState(
    val index: Int,
    val name: String,
    var progress: Double,
    var targetProgress: Double,
    var duration: Double,
    val clipDuration: Double,
    var easing: String,
    var running: Boolean,
    var evaluatedTime: Double,
  )

  /**
   * Named camera bookmark parsed from glTF `scenes[activeScene].extras.threeLive.bookmarks`.
   * Coordinates in [eyeX]/[eyeY]/[eyeZ] and optional [targetX]/[targetY]/[targetZ] are in world
   * meters at the camera eye position.
   */
  data class CameraBookmark(
    val name: String,
    val mode: BookmarkMode = BookmarkMode.ORBIT,
    val eyeX: Double,
    val eyeY: Double,
    val eyeZ: Double,
    val targetX: Double? = null,
    val targetY: Double? = null,
    val targetZ: Double? = null,
    val yawDeg: Double? = null,
    val pitchDeg: Double? = null,
    val eyeHeight: Double? = null,
    val fovDeg: Double? = null,
    val lensShift: Double? = null,
  ) {
    /** Camera eye position `[eyeX, eyeY, eyeZ]` in world meters. */
    val eye: DoubleArray
      get() = doubleArrayOf(eyeX, eyeY, eyeZ)

    /** Optional look-at target `[targetX, targetY, targetZ]` in world meters. */
    val target: DoubleArray?
      get() =
        if (targetX != null && targetY != null && targetZ != null) {
          doubleArrayOf(targetX, targetY, targetZ)
        } else {
          null
        }

    /**
     * Converts this bookmark into an orbit target and spherical offsets. When [target] is absent,
     * derives a target 1.0 m along [yawDeg]/[pitchDeg] if either is present, or `(0, 0, 0)`.
     */
    fun toOrbitPose(): OrbitBookmarkPose {
      val tx: Double
      val ty: Double
      val tz: Double
      if (targetX != null && targetY != null && targetZ != null) {
        tx = targetX
        ty = targetY
        tz = targetZ
      } else if (yawDeg != null || pitchDeg != null) {
        val yaw = Math.toRadians(yawDeg ?: 0.0)
        val pitch = Math.toRadians((pitchDeg ?: 0.0).coerceIn(-MAX_PITCH_DEG, MAX_PITCH_DEG))
        val cp = kotlin.math.cos(pitch)
        val fx = -kotlin.math.sin(yaw) * cp
        val fy = kotlin.math.sin(pitch)
        val fz = -kotlin.math.cos(yaw) * cp
        tx = eyeX + fx
        ty = eyeY + fy
        tz = eyeZ + fz
      } else {
        tx = 0.0
        ty = 0.0
        tz = 0.0
      }
      val ox = eyeX - tx
      val oy = eyeY - ty
      val oz = eyeZ - tz
      val rawDist = kotlin.math.sqrt(ox * ox + oy * oy + oz * oz)
      val distance = kotlin.math.max(0.05, rawDist)
      val thetaDeg: Double
      val phiDeg: Double
      if (rawDist > 1e-6) {
        val rawTheta = Math.toDegrees(kotlin.math.atan2(ox, oz))
        thetaDeg = if (rawTheta == 0.0) 0.0 else rawTheta
        val rawPhi = Math.toDegrees(kotlin.math.acos((oy / rawDist).coerceIn(-1.0, 1.0)))
        phiDeg = if (rawPhi == 0.0) 0.0 else rawPhi
      } else {
        thetaDeg = 0.0
        phiDeg = 90.0
      }
      return OrbitBookmarkPose(tx, ty, tz, thetaDeg, phiDeg, distance)
    }

    companion object {
      const val MAX_BOOKMARKS: Int = 64
      const val MAX_NAME_LENGTH: Int = 120
      const val MAX_PITCH_DEG: Double = 85.0
      const val MIN_EYE_HEIGHT: Double = 0.2
      const val MAX_EYE_HEIGHT: Double = 4.0
      const val MIN_FOV_DEG: Double = 12.0
      const val MAX_FOV_DEG: Double = 110.0
      const val MAX_LENS_SHIFT: Double = 0.35

      /** Validates and normalizes a camera bookmark using the unified `threeLive.bookmarks` contract. */
      @JvmStatic
      @JvmOverloads
      fun normalized(
        name: String,
        eye: DoubleArray?,
        mode: BookmarkMode = BookmarkMode.ORBIT,
        target: DoubleArray? = null,
        yawDeg: Double? = null,
        pitchDeg: Double? = null,
        eyeHeight: Double? = null,
        fovDeg: Double? = null,
        lensShift: Double? = null,
      ): CameraBookmark? {
        val trimmed = name.trim().take(MAX_NAME_LENGTH)
        if (trimmed.isEmpty()) return null
        if (
          eye == null ||
            eye.size != 3 ||
            !eye[0].isFinite() ||
            !eye[1].isFinite() ||
            !eye[2].isFinite()
        ) {
          return null
        }
        val validTarget =
          if (target == null) {
            null
          } else if (
            target.size == 3 &&
              target[0].isFinite() &&
              target[1].isFinite() &&
              target[2].isFinite()
          ) {
            target
          } else {
            return null
          }
        val resolvedYaw = yawDeg?.takeIf { it.isFinite() }?.let { if (it == 0.0) 0.0 else it }
        val resolvedPitch =
          pitchDeg?.takeIf { it.isFinite() }?.coerceIn(-MAX_PITCH_DEG, MAX_PITCH_DEG)?.let {
            if (it == 0.0) 0.0 else it
          }
        val resolvedEyeHeight =
          eyeHeight?.takeIf { it.isFinite() && it > 0.0 }?.coerceIn(MIN_EYE_HEIGHT, MAX_EYE_HEIGHT)
        val resolvedFov =
          fovDeg?.takeIf { it.isFinite() && it > 0.0 }?.coerceIn(MIN_FOV_DEG, MAX_FOV_DEG)
        val resolvedShift =
          lensShift?.takeIf { it.isFinite() }?.coerceIn(-MAX_LENS_SHIFT, MAX_LENS_SHIFT)?.let {
            if (it == 0.0) 0.0 else it
          }
        return CameraBookmark(
          name = trimmed,
          mode = mode,
          eyeX = eye[0],
          eyeY = eye[1],
          eyeZ = eye[2],
          targetX = validTarget?.get(0),
          targetY = validTarget?.get(1),
          targetZ = validTarget?.get(2),
          yawDeg = resolvedYaw,
          pitchDeg = resolvedPitch,
          eyeHeight = resolvedEyeHeight,
          fovDeg = resolvedFov,
          lensShift = resolvedShift,
        )
      }
    }
  }

  /** State-change receiver; may be replaced at any time. */
  var listener: Listener? = null

  /**
   * World matrix (column-major 4x4) of the scene root: renderers that move the whole model (for
   * example a turntable auto-rotate) report it here so world-space features (follow, orbit,
   * handles, paint) line up with what is drawn. Non-finite values are ignored. Default identity.
   */
  var rootTransform: DoubleArray
    get() = root.copyOf()
    set(value) {
      if (value.size < 16 || value.take(16).any { !it.isFinite() }) return
      value.copyInto(root, 0, 0, 16)
      rootIsIdentity = (0 until 16).all { root[it] == if (it % 5 == 0) 1.0 else 0.0 }
    }

  private val root = DoubleArray(16).also { for (k in 0 until 16 step 5) it[k] = 1.0 }
  private var rootIsIdentity = true

  /** Number of glTF nodes. */
  val nodeCount: Int

  /** Number of glTF materials. */
  val materialCount: Int

  /** Number of glTF skins (`gltf.skins.size`, capped at `32`). */
  val skinCount: Int

  /** Total number of joints across all glTF skins. */
  val totalJointCount: Int

  /** Returns the skin index bound to [forNode], or `-1` when unskinned or out of range. */
  fun skinIndex(forNode: Int): Int =
    if (forNode in nodeSkin.indices) nodeSkin[forNode] else -1

  /** Canonical spatial traits of every node that carries them. */
  val traits: List<XRLiveNodeTraits>

  /** `true` when a valid `KHR_interactivity` graph was loaded. */
  val interactivityEnabled: Boolean

  /** Why the behavior graph was rejected (e.g. a safety limit), or `null`. */
  val interactivityError: String?

  /** Ordered list of `KHR_materials_variants` variant names defined on this model. */
  val availableVariants: List<String>
    get() = variantEntries.map { it.name }

  /** Total number of materials including dynamically cloned variant material instances. */
  val totalMaterialCount: Int
    get() = materialCount + clonedMaterials.size

  /** Currently selected `KHR_materials_variants` variant name, or `null` for default. */
  var activeVariantName: String? = null
    private set

  private class VariantMapping(val material: Int, val variants: MutableList<Int>)
  private class VariantEntry(val id: Int, var name: String)
  private class ClonedMaterial(
    var name: String,
    val baseColor: FloatArray,
    /** Effective emission (`emissiveBase` x the clone's `emissiveStrength`). */
    val emissive: FloatArray,
    /** Raw `emissiveFactor` (before `emissiveStrength`). */
    val emissiveBase: FloatArray,
    var metallic: Float,
    var roughness: Float,
    val alphaCutoff: Float,
    val alphaBlend: Boolean,
  )

  private val variantEntries = ArrayList<VariantEntry>()
  private var nextVariantId = 0
  private val clonedMaterials = ArrayList<ClonedMaterial>()
  private data class AuthoredLocalShadowLight(
    val id: Int,
    val nodeIndex: Int,
    val intensity: Double,
    val range: Double,
  )

  private val materialTextureSlots: MutableList<MaterialTextureSlots>
  private val deferredRecipes = LinkedHashMap<Int, DeferredProceduralRecipe>()
  private val materializedProcedural = HashMap<Int, DeferredProceduralMaps>()
  private val materialExtensions: MutableList<MaterialExtensionsState>
  private val authoredLocalShadowLights: List<AuthoredLocalShadowLight>
  private val activeLocalShadowLightIds = HashSet<Int>()
  private var _maxLocalShadowLights: Int = RenderScalePolicy.DEFAULT_MAX_LOCAL_SHADOW_LIGHTS
  private var maxDprOverride: Double? = null
  private var textureAnisotropyOverride: Int? = null
  private var maxLocalShadowLightsOverride: Int? = null
  private var hasMaxActiveLocalLightsOverride: Boolean = false
  private var maxActiveLocalLightsOverride: Int? = null

  /** Active declarative rendering quality preset (parity with `<three-live quality>`). */
  var qualityPreset: QualityPreset = RenderScalePolicy.DEFAULT_QUALITY_PRESET
    private set

  /** Effective maximum device pixel ratio cap (parity with `<three-live max-dpr>`). */
  var maxDpr: Double = RenderScalePolicy.DEFAULT_MAX_DPR
    private set

  /** Effective maximum simultaneous active non-shadow local punctual lights (`null` = unlimited). */
  var maxActiveLocalLights: Int? = RenderScalePolicy.DEFAULT_MAX_ACTIVE_LOCAL_LIGHTS
    private set

  /** Maximum simultaneous shadow-casting local punctual lights (`0..16`, default `4`). */
  val maxLocalShadowLights: Int
    get() = _maxLocalShadowLights

  /** Sets the maximum simultaneous shadow-casting local punctual lights, clamped to `0..16`. */
  fun setMaxLocalShadowLights(count: Int) {
    val clamped = RenderScalePolicy.clampMaxLocalShadowLights(count)
    maxLocalShadowLightsOverride = clamped
    _maxLocalShadowLights = clamped
  }

  /** Clears any explicit [maxLocalShadowLights] override so [qualityPreset] controls it. */
  fun clearMaxLocalShadowLightsOverride() {
    maxLocalShadowLightsOverride = null
    _maxLocalShadowLights =
      getQualityPresetConfig().maxLocalShadowLights ?: RenderScalePolicy.DEFAULT_MAX_LOCAL_SHADOW_LIGHTS
  }

  /** Sets an explicit [maxDpr] override clamped to `[0.5, 4.0]`. */
  fun setMaxDpr(value: Double) {
    val clamped = RenderScalePolicy.clampMaxDpr(value)
    maxDprOverride = clamped
    maxDpr = clamped
  }

  /** Clears any explicit [maxDpr] override so [qualityPreset] controls it. */
  fun clearMaxDprOverride() {
    maxDprOverride = null
    maxDpr = getQualityPresetConfig().maxDpr ?: RenderScalePolicy.DEFAULT_MAX_DPR
  }

  /** Sets an explicit [maxActiveLocalLights] cap (`null` or `< 0` = unlimited, else `[0, 128]`). */
  fun setMaxActiveLocalLights(cap: Int?) {
    val clamped = RenderScalePolicy.clampMaxActiveLocalLights(cap)
    hasMaxActiveLocalLightsOverride = true
    maxActiveLocalLightsOverride = clamped
    maxActiveLocalLights = clamped
  }

  /** Clears any explicit [maxActiveLocalLights] override so [qualityPreset] controls it. */
  fun clearMaxActiveLocalLightsOverride() {
    hasMaxActiveLocalLightsOverride = false
    maxActiveLocalLightsOverride = null
    maxActiveLocalLights = getQualityPresetConfig().maxActiveLocalLights
  }

  /** Returns the resolved configuration table for [qualityPreset]. */
  fun getQualityPresetConfig(): QualityPresetConfig =
    RenderScalePolicy.resolveQualityPresetConfig(qualityPreset)

  /** Parses and applies a declarative quality preset string (`auto|low|medium|high|ultra`). */
  fun setQualityPreset(raw: String) {
    setQualityPreset(RenderScalePolicy.parseQualityPreset(raw))
  }

  /** Applies a declarative [QualityPreset]; explicit per-knob overrides continue to win. */
  fun setQualityPreset(preset: QualityPreset) {
    if (preset == qualityPreset) return
    qualityPreset = preset
    perfQualityPreset = preset.wireName
    val cfg = RenderScalePolicy.resolveQualityPresetConfig(preset)
    maxDpr = maxDprOverride ?: (cfg.maxDpr ?: RenderScalePolicy.DEFAULT_MAX_DPR)
    applyEffectiveTextureAnisotropy(
      textureAnisotropyOverride
        ?: (cfg.textureAnisotropy ?: RenderScalePolicy.DEFAULT_TEXTURE_ANISOTROPY),
    )
    _maxLocalShadowLights =
      maxLocalShadowLightsOverride
        ?: (cfg.maxLocalShadowLights ?: RenderScalePolicy.DEFAULT_MAX_LOCAL_SHADOW_LIGHTS)
    maxActiveLocalLights =
      if (hasMaxActiveLocalLightsOverride) maxActiveLocalLightsOverride else cfg.maxActiveLocalLights
    val res =
      if (cfg.adaptive) {
        adaptiveQuality.setEnabled(true)
        adaptiveQuality.resetToFull(settled = false, reason = "preset-change")
      } else {
        adaptiveQuality.setEnabled(false).copy(settled = false, reason = "preset-change")
      }
    perfQualityTier = res.state.tier
    perfDynamicDprScale = res.state.dprScale
    onQualityChange?.invoke(res)
  }

  private val nodeInstanceCounts: IntArray
  private val nodeHasGpuInstancing: BooleanArray
  private val nodeGpuInstanceCounts: IntArray
  private val meshDefaultMaterials: Array<IntArray>
  private val meshActiveMaterials: Array<IntArray>
  private val meshVariantMappings: Array<Array<MutableList<VariantMapping>>>

  // ---- Scene state ---------------------------------------------------------------------------

  private val translation: DoubleArray
  private val rotation: DoubleArray
  private val scale: DoubleArray
  private val visible: BooleanArray
  private val parent: IntArray
  private val nodeMesh: IntArray
  private val nodeSkin: IntArray
  private val nodeNames: Array<String?>
  private val nodeExplicitLayers: Array<String?>
  private val nodeSanitizedExtrasJson: Array<String?>
  private val nodeInstanceIds: Array<List<String>?>
  private val meshNames: Array<String?>
  private val firstNodeByName = HashMap<String, Int>()
  private val animationNames: Array<String?>
  private val animationClipDurations: DoubleArray
  private val animationSupersededFlags: BooleanArray
  var animationDuration: Double = 0.0
    private set
  val clampedAnimations: MutableMap<String, ClampedAnimationState> = LinkedHashMap()

  fun clampedAnimationProgress(name: String): Double? = clampedAnimations[name]?.progress

  /** Cross-platform hotspot registry (`<model-viewer>` `queryHotspot`/`updateHotspot`/`data-surface`). */
  val hotspots = HotspotRegistry()

  private val _extraModels = ArrayList<ExtraModelSpec>()

  /** Loaded `<extra-model>` entries (`<model-viewer>` v4.4.0 multi-model parity). */
  val extraModels: List<ExtraModelSpec>
    get() = _extraModels.toList()

  /** True when an extra-model transform changed and combined bounds have not been flushed yet. */
  var boundsAndShadowDirty: Boolean = false
    private set

  /** Optional maximum texture dimension for USDZ export (`ar-usdz-max-texture-size`). */
  var arUsdzMaxTextureSize: Int? = null
    private set

  /** Built-in studio IBL mode (`"neutral"` default or `"legacy"`, matching `<model-viewer>`). */
  var studioEnvironmentMode: String = "neutral"
    private set

  /** Updates the built-in studio IBL preset (`"legacy"` or `"neutral"`). */
  fun setStudioEnvironmentMode(mode: String?) {
    studioEnvironmentMode =
      if (mode?.trim()?.equals("legacy", ignoreCase = true) == true) "legacy" else "neutral"
  }

  /** Whether AR environment lighting estimation is requested (`xr-environment`). */
  var xrEnvironment: Boolean = false

  /** Current AR tracking state (`ar-tracking` parity). */
  var arTrackingStatus: ARTrackingStatus = ARTrackingStatus.TRACKING
    private set

  /** Callback invoked on AR tracking state transitions (`tracking` <-> `not-tracking`). */
  var onARTrackingChanged: ((ARTrackingStatus) -> Unit)? = null

  /** Callback invoked when `<extra-model>` entries are added, updated, or removed. */
  var onExtraModelChanged: ((Int, ExtraModelSpec?) -> Unit)? = null

  /** GPU-paced adaptive quality ladder (tiers 0–4, parity with Web `AdaptiveQualityController`). */
  val adaptiveQuality: AdaptiveQualityController = AdaptiveQualityController()

  /** Callback invoked when adaptive quality transitions tiers or settles (`quality-change` parity). */
  var onQualityChange: ((AdaptiveQualityStepResult) -> Unit)? = null

  /** Appends an `<extra-model>` spec and returns its 1-based model index (`0` = primary). */
  fun addExtraModel(spec: ExtraModelSpec): Int {
    _extraModels.add(spec)
    boundsAndShadowDirty = true
    val modelIndex = _extraModels.size
    onExtraModelChanged?.invoke(modelIndex, spec)
    return modelIndex
  }

  /** Removes an `<extra-model>` spec by [id]. */
  fun removeExtraModel(id: String): Boolean {
    val idx = _extraModels.indexOfFirst { it.id == id }
    if (idx < 0) return false
    _extraModels.removeAt(idx)
    boundsAndShadowDirty = true
    onExtraModelChanged?.invoke(idx + 1, null)
    return true
  }

  /**
   * Dynamically updates an `<extra-model>`'s transform/animation/background attributes without
   * synchronously recomputing bounds (marks [boundsAndShadowDirty] = `true`).
   */
  fun updateExtraModel(
    id: String,
    offset: DoubleArray? = null,
    orientation: DoubleArray? = null,
    scale: DoubleArray? = null,
    animationName: String? = null,
    clearAnimationName: Boolean = false,
    background: Boolean? = null,
  ): Boolean {
    val idx = _extraModels.indexOfFirst { it.id == id }
    if (idx < 0) return false
    val cur = _extraModels[idx]
    val next =
      ExtraModelSpec(
        id = cur.id,
        src = cur.src,
        offset = if (offset != null && offset.size >= 3) offset.copyOf(3) else cur.offset.copyOf(),
        orientation =
          if (orientation != null && orientation.size >= 3) orientation.copyOf(3)
          else cur.orientation.copyOf(),
        scale = if (scale != null && scale.size >= 3) scale.copyOf(3) else cur.scale.copyOf(),
        animationName =
          when {
            clearAnimationName -> null
            animationName != null -> animationName
            else -> cur.animationName
          },
        animationDuration = cur.animationDuration,
        background = background ?: cur.background,
        localBoundsMin = cur.localBoundsMin.copyOf(),
        localBoundsMax = cur.localBoundsMax.copyOf(),
      )
    _extraModels[idx] = next
    boundsAndShadowDirty = true
    onExtraModelChanged?.invoke(idx + 1, next)
    return true
  }

  /**
   * Flushes [boundsAndShadowDirty] and returns combined world AABB (`min to max`) across primary
   * and all non-`background` extra models.
   */
  fun combinedBounds(
    primaryMin: DoubleArray,
    primaryMax: DoubleArray,
  ): Pair<DoubleArray, DoubleArray> {
    boundsAndShadowDirty = false
    val lo = doubleArrayOf(primaryMin[0], primaryMin[1], primaryMin[2])
    val hi = doubleArrayOf(primaryMax[0], primaryMax[1], primaryMax[2])
    for (em in _extraModels) {
      if (em.background) continue
      val (emin, emax) = em.worldBounds()
      for (k in 0 until 3) {
        if (emin[k] < lo[k]) lo[k] = emin[k]
        if (emax[k] > hi[k]) hi[k] = emax[k]
      }
    }
    return lo to hi
  }

  /** Longest animation duration across the primary model and all `<extra-model>` entries. */
  val combinedAnimationDuration: Double
    get() {
      var maxDur = animationDuration
      for (em in _extraModels) {
        if (em.animationDuration > maxDur) maxDur = em.animationDuration
      }
      return maxDur
    }

  /** Transforms a hotspot position/normal by the `<extra-model>` transform at [modelIndex] (`1..N`). */
  fun transformHotspot(
    position: DoubleArray,
    normal: DoubleArray,
    modelIndex: Int,
  ): Pair<DoubleArray, DoubleArray> {
    val idx = modelIndex - 1
    if (idx < 0 || idx >= _extraModels.size) return position.copyOf() to normal.copyOf()
    val em = _extraModels[idx]
    return em.transformPoint(position) to em.transformNormal(normal)
  }

  /** Sets `ar-usdz-max-texture-size` (clamped to `>= 16`, or `null` for `'auto'`). */
  fun setARUsdzMaxTextureSize(maxSize: Int?) {
    arUsdzMaxTextureSize = if (maxSize != null) Math.max(16, maxSize) else null
  }

  /**
   * Sets `ar-usdz-max-texture-size` from a `<model-viewer>` string value
   * (`"auto"` / non-numeric / non-finite -> `null`; finite numeric -> clamped `>= 16`).
   */
  fun setARUsdzMaxTextureSize(raw: String) {
    val trimmed = raw.trim()
    if (trimmed.isEmpty() || trimmed.equals("auto", ignoreCase = true)) {
      arUsdzMaxTextureSize = null
      return
    }
    val num = trimmed.toDoubleOrNull()
    arUsdzMaxTextureSize = if (num != null && num.isFinite()) {
      val truncated = if (num >= 0.0) Math.floor(num) else Math.ceil(num)
      Math.max(16, Math.min(truncated, Int.MAX_VALUE.toDouble()).toInt())
    } else {
      null
    }
  }

  /** String representation matching `<model-viewer>` (`"auto"` when uncapped). */
  val arUsdzMaxTextureSizeString: String
    get() = arUsdzMaxTextureSize?.toString() ?: "auto"

  /** Updates AR tracking status and notifies [onARTrackingChanged] on transitions. */
  fun setARTrackingStatus(status: ARTrackingStatus) {
    if (arTrackingStatus == status) return
    arTrackingStatus = status
    onARTrackingChanged?.invoke(status)
  }

  /** Named camera bookmarks parsed from `scenes[scene].extras.threeLive.bookmarks`. */
  val cameraBookmarks: List<CameraBookmark>
  /** Per-room reflection probes parsed from `extras.xr.reflectionProbes`. */
  val reflectionProbes: List<ReflectionProbe>

  /** Returns the winning reflection probe for `cameraPosition`, or `null` outside all probes. */
  fun activeReflectionProbe(cameraPosition: FloatArray?): ReflectionProbe? {
    val idx = ReflectionProbeController.resolveActiveIndex(reflectionProbes, cameraPosition)
    return if (idx in reflectionProbes.indices) reflectionProbes[idx] else null
  }

  /** Explicit non-default `asset.extras.environmentIntensity`, or `null`. */
  val sceneEnvironmentIntensity: Float?
  /** Scene-authored declarative mood catalog (`asset.extras.xr.moods`). */
  val sceneMoods: Map<String, MoodPreset>
  /** Scene-authored distance fog (`scenes[scene].extras.xr.fog`). */
  val fog: FogOptions?
  /** Scene-authored procedural sky & neutral IBL config (`scenes[scene].extras.xr.sky`). */
  val sceneSky: SkyOptions?
  /** Scene-authored geographic solar ephemeris options (`scenes[scene].extras.xr.solar`). */
  val sceneSolar: SolarOptions?

  private val baseColor: DoubleArray
  private val emissive: DoubleArray
  private val emissiveBase: DoubleArray
  private val emissiveStrength: DoubleArray
  private val metallic: DoubleArray
  private val roughness: DoubleArray
  private val alphaCutoff: DoubleArray
  private val materialAlphaBlend: BooleanArray
  private val materialAlphaMask: BooleanArray
  private val materialAlphaOpaque: BooleanArray
  private val materialClearcoat: FloatArray
  private val materialClearcoatRoughness: FloatArray
  private val materialEnvMapIntensity: Array<Float?>
  private val materialNames: Array<String>
  private val tslGraphs: Array<TslValidatedGraph?>
  private val tslBuffers: Array<FloatArray?>
  private val dirtyTsl: BooleanArray
  private var hasAnimatedTsl = false
  private var tslElapsedSec = 0f

  private var perfFrameTimeEmaMs = 0.0
  private var perfRenderSubmitMs = 0.0
  private var perfDpr = 1.0
  private var perfDynamicDprScale = 1.0
  private var perfDrawCalls = 0
  private var perfTriangles = 0
  private var perfTextures = 0
  private var perfGeometries = 0
  private var perfActiveLights = 0
  private var perfShadowCastingLights = 0
  private var perfShadowBakeCount = 0
  private var perfShadowInvalidationCount = 0
  private var perfActiveMirrors = 0
  private var perfQualityTier = 0
  private var perfQualityPreset = "auto"
  private var perfBackend = "filament"

  private val dirtyTransform: BooleanArray
  private val dirtyVisibility: BooleanArray
  private val dirtyMaterial: BooleanArray
  private var anyDirty = false

  // ---- Behavior graph ------------------------------------------------------------------------

  private val gnodes: Array<GNode>
  private val events: Array<String?>
  private val varValues: Array<Any?>
  private val varIds = HashMap<String, Int>()
  private val extraVars = HashMap<Any, Any?>()
  private val outputs: Array<HashMap<String, Any?>?>
  private val visited: BooleanArray
  private var evalDepth = 0
  private val doNCounts = HashMap<Int, Int>()
  private val waitAll = HashMap<Int, HashSet<String>>()
  private val throttles = HashMap<Int, Double>()
  private val multiGates = HashMap<Int, Int>()
  private val tweens = ArrayList<Tween>()
  private val delays = ArrayList<Delay>()
  private var nextDelayId = 1
  private var elapsed = 0.0
  private var eventDepth = 0
  private var started = false
  private var evalCount = 0
  private var evalAborts = 0

  /**
   * Value-socket memo. Spec: output value sockets retain their values until a node with flow
   * sockets executes, so it is cleared before every flow node runs (covers `variable/set` and
   * `pointer/set`).
   */
  private val memo = HashMap<String, Any?>()
  private var forDepth = 0

  // ---- Traits --------------------------------------------------------------------------------

  private class PhysicsBody(
    val nodeIndex: Int,
    val radius: Double,
    val velocity: DoubleArray = DoubleArray(3),
  )

  private val traitByNode = HashMap<Int, XRLiveNodeTraits>()
  private val followers: IntArray
  private val followOptions: Array<XRLazyFollowOptions?>
  private val orbiters: IntArray
  private val billboards: IntArray
  private val ikNodes: IntArray
  private val ikRestOffsets = HashMap<Int, List<DoubleArray>>()
  private val ikRestRotations = HashMap<String, List<DoubleArray>>()
  private val lodNodes: IntArray
  private val cutawayNodes: IntArray
  private val cutawayHidden: BooleanArray
  private val nodeRawCastShadow: Array<Boolean?>
  private val nodeAncestorCastShadow: Array<Boolean?>
  private val nodeRawNoOcclusion: Array<Boolean?>
  private val hasExplicitShadowCaster: Boolean
  private val nodeCastShadow: BooleanArray
  private val lodChildren = HashMap<Int, IntArray>()
  private val lodActiveLevels = HashMap<Int, Int>()
  private val lodForcedLevels = HashMap<Int, Int>()
  private val dynamicBodies: Array<PhysicsBody>
  private val staticColliders: Array<DoubleArray>
  /** Visible occluders (plus invisible collider-only nodes) that hide a body from a tap. */
  private val touchBlockers: Array<DoubleArray>
  private val physicsFloorY: Double
  private var physicsSettledTime = 0.0
  private val touchFrames = ArrayDeque<TouchTargets.Frame>()
  private var touchClock = 0.0
  private var physicsFountainTimer = 0.0
  private var physicsFountainIndex = 0
  private val followStates: Array<FollowState?>
  private val orbitTime: DoubleArray
  private val grabbed: BooleanArray

  // ---- Scratch (allocation-light per-frame paths) --------------------------------------------

  private val sT = FloatArray(3)
  private val sR = FloatArray(4)
  private val sS = FloatArray(3)
  private val sBase = FloatArray(4)
  private val sEmissive = FloatArray(3)
  private val mA = DoubleArray(16)
  private val mB = DoubleArray(16)
  private val mC = DoubleArray(16)
  private val v3a = DoubleArray(3)
  private val v3b = DoubleArray(3)
  private val v3c = DoubleArray(3)
  private val q4a = DoubleArray(4)
  private val q4b = DoubleArray(4)
  private val q4c = DoubleArray(4)
  private val tmpT = DoubleArray(3)
  private val tmpQ = DoubleArray(4)
  private val tmpS = DoubleArray(3)
  private val pqScratch = DoubleArray(4)
  private val lqScratch = DoubleArray(4)
  private val localScratch = DoubleArray(3)

  init {
    val root =
      MiniJson.parseObjectOrNull(gltfJson)
        ?: throw IllegalArgumentException("XRLiveRuntimeSession: glTF JSON is malformed")
    val nodes = MiniJson.asList(root["nodes"]) ?: emptyList()
    val n = nodes.size
    require(n <= MAX_NODES) { "XRLiveRuntimeSession: more than $MAX_NODES nodes" }
    val materials = MiniJson.asList(root["materials"]) ?: emptyList()
    require(materials.size <= MAX_MATERIALS) {
      "XRLiveRuntimeSession: more than $MAX_MATERIALS materials"
    }
    nodeCount = n
    followStates = arrayOfNulls(n)
    orbitTime = DoubleArray(n)
    translation = DoubleArray(n * 3)
    rotation = DoubleArray(n * 4)
    scale = DoubleArray(n * 3)
    visible = BooleanArray(n) { true }
    parent = IntArray(n) { -1 }
    nodeMesh = IntArray(n) { -1 }
    nodeNames = arrayOfNulls(n)
    nodeExplicitLayers = arrayOfNulls(n)
    nodeSanitizedExtrasJson = arrayOfNulls(n)
    nodeInstanceIds = arrayOfNulls(n)
    nodeInstanceCounts = IntArray(n) { 1 }
    nodeHasGpuInstancing = BooleanArray(n)
    nodeGpuInstanceCounts = IntArray(n) { -1 }
    grabbed = BooleanArray(n)
    dirtyTransform = BooleanArray(n)
    dirtyVisibility = BooleanArray(n)
    cutawayHidden = BooleanArray(n)
    val rawSkins = (MiniJson.asList(root["skins"]) ?: emptyList()).take(32)
    skinCount = rawSkins.size
    var jointTotal = 0
    for (sk in rawSkins) {
      val jList = MiniJson.asList(MiniJson.asMap(sk)?.get("joints")) ?: continue
      for (j in jList.take(128)) {
        val ji = intIndex(j)
        if (ji in 0 until n) jointTotal++
      }
    }
    totalJointCount = jointTotal
    nodeSkin = IntArray(n) { -1 }
    val rawAccessorsForInstancing = MiniJson.asList(root["accessors"]) ?: emptyList()
    for (i in 0 until n) {
      rotation[i * 4 + 3] = 1.0
      scale[i * 3] = 1.0
      scale[i * 3 + 1] = 1.0
      scale[i * 3 + 2] = 1.0
      val node = MiniJson.asMap(nodes[i]) ?: continue
      readNodeTrs(i, node)
      val name = node["name"] as? String
      nodeNames[i] = name
      if (name != null && !firstNodeByName.containsKey(name)) firstNodeByName[name] = i
      nodeMesh[i] = intIndex(node["mesh"])
      val si = intIndex(node["skin"])
      if (si in 0 until skinCount) nodeSkin[i] = si
      val nodeExtras = MiniJson.asMap(node["extras"])
      nodeSanitizedExtrasJson[i] = sanitizeSelectionExtrasJson(nodeExtras)
      val rawInstIds = MiniJson.asList(nodeExtras?.get("instanceIds"))
      if (rawInstIds != null && rawInstIds.isNotEmpty()) {
        val cap = Math.min(rawInstIds.size, 10000)
        val parsedIds = ArrayList<String>(cap)
        for (k in 0 until cap) {
          val s = rawInstIds[k] as? String
          parsedIds.add(if (s != null) s.take(128) else "")
        }
        nodeInstanceIds[i] = parsedIds
      }
      val nodeLayerRaw =
        (nodeExtras?.get("layer") as? String)
          ?: (MiniJson.asMap(nodeExtras?.get("xr"))?.get("layer") as? String)
      if (!nodeLayerRaw.isNullOrBlank()) {
        nodeExplicitLayers[i] = nodeLayerRaw.trim()
      }
      val ext = MiniJson.asMap(node["extensions"])
      val vis = MiniJson.asMap(ext?.get("KHR_node_visibility"))?.get("visible") ?: node["visible"]
      if (vis is Boolean) visible[i] = vis
      val instExt = MiniJson.asMap(ext?.get("EXT_mesh_gpu_instancing"))
      if (instExt != null) {
        nodeHasGpuInstancing[i] = true
        val instAttrs = MiniJson.asMap(instExt["attributes"])
        if (instAttrs != null) {
          val accIdx =
            intIndex(instAttrs["TRANSLATION"] ?: instAttrs["ROTATION"] ?: instAttrs["SCALE"])
          val accObj = MiniJson.asMap(rawAccessorsForInstancing.getOrNull(accIdx))
          val cnt = intIndex(accObj?.get("count"))
          if (cnt >= 0) {
            val clamped = cnt.coerceAtMost(10000)
            nodeGpuInstanceCounts[i] = clamped
            if (clamped > 0) {
              nodeInstanceCounts[i] = clamped
            }
          }
        }
      }
      for (c in MiniJson.asList(node["children"]) ?: emptyList()) {
        val ci = intIndex(c)
        if (ci in 0 until n && ci != i) parent[ci] = i
      }
    }
    val rawRootExts = MiniJson.asMap(root["extensions"])
    val rawVariantsExt = MiniJson.asMap(rawRootExts?.get("KHR_materials_variants"))
    val rawVariantList = MiniJson.asList(rawVariantsExt?.get("variants")) ?: emptyList()
    // Keep variant indices aligned with mappings: unnamed variants get a `Variant_<i>` placeholder.
    for ((i, vObj) in rawVariantList.withIndex()) {
      val vName = MiniJson.asMap(vObj)?.get("name") as? String
      variantEntries.add(VariantEntry(i, if (!vName.isNullOrEmpty()) vName else "Variant_$i"))
    }
    nextVariantId = rawVariantList.size

    val parsedBookmarks = ArrayList<CameraBookmark>()
    val seenBookmarkNames = HashSet<String>()
    fun readBookmarkVec3(raw: Any?): DoubleArray? {
      val list = MiniJson.asList(raw) ?: return null
      if (list.size != 3) return null
      val x = (list[0] as? Number)?.toDouble() ?: return null
      val y = (list[1] as? Number)?.toDouble() ?: return null
      val z = (list[2] as? Number)?.toDouble() ?: return null
      if (!x.isFinite() || !y.isFinite() || !z.isFinite()) return null
      return doubleArrayOf(x, y, z)
    }
    val rawScenes = MiniJson.asList(root["scenes"])
    if (!rawScenes.isNullOrEmpty()) {
      val sceneIdx = intIndex(root["scene"]).let { if (it in rawScenes.indices) it else 0 }
      val sceneObj = MiniJson.asMap(rawScenes[sceneIdx])
      val sceneExtras = MiniJson.asMap(sceneObj?.get("extras"))
      val threeLive = MiniJson.asMap(sceneExtras?.get("threeLive"))
      val rawBookmarks = MiniJson.asList(threeLive?.get("bookmarks")) ?: emptyList()
      for (raw in rawBookmarks) {
        if (parsedBookmarks.size >= CameraBookmark.MAX_BOOKMARKS) break
        val bm = MiniJson.asMap(raw) ?: continue
        val rawName = (bm["name"] as? String) ?: continue
        val mode =
          if (!bm.containsKey("mode")) {
            BookmarkMode.ORBIT
          } else {
            val modeStr = bm["mode"] as? String ?: continue
            BookmarkMode.fromWireName(modeStr) ?: continue
          }
        val target =
          if (!bm.containsKey("target")) {
            null
          } else {
            readBookmarkVec3(bm["target"]) ?: continue
          }
        val normalized =
          CameraBookmark.normalized(
            name = rawName,
            eye = readBookmarkVec3(bm["eye"]),
            mode = mode,
            target = target,
            yawDeg = (bm["yawDeg"] as? Number)?.toDouble(),
            pitchDeg = (bm["pitchDeg"] as? Number)?.toDouble(),
            eyeHeight = (bm["eyeHeight"] as? Number)?.toDouble(),
            fovDeg = (bm["fovDeg"] as? Number)?.toDouble(),
            lensShift = (bm["lensShift"] as? Number)?.toDouble(),
          ) ?: continue
        val key = normalized.name.lowercase(java.util.Locale.US)
        if (!seenBookmarkNames.add(key)) continue
        parsedBookmarks.add(normalized)
      }
    }
    cameraBookmarks = parsedBookmarks
    reflectionProbes = ReflectionProbeController.parseFromGltf(root)

    val rawMeshesList = MiniJson.asList(root["meshes"]) ?: emptyList()
    meshDefaultMaterials = Array(rawMeshesList.size) { IntArray(0) }
    meshActiveMaterials = Array(rawMeshesList.size) { IntArray(0) }
    meshVariantMappings = Array(rawMeshesList.size) { emptyArray() }
    for (mi in rawMeshesList.indices) {
      val mObj = MiniJson.asMap(rawMeshesList[mi]) ?: continue
      val prims = MiniJson.asList(mObj["primitives"]) ?: continue
      val defMats = IntArray(prims.size) { -1 }
      val actMats = IntArray(prims.size) { -1 }
      val primMaps = Array(prims.size) { ArrayList<VariantMapping>() as MutableList<VariantMapping> }
      for (pi in prims.indices) {
        val pObj = MiniJson.asMap(prims[pi]) ?: continue
        val matIdx = intIndex(pObj["material"])
        defMats[pi] = matIdx
        actMats[pi] = matIdx
        val pExt = MiniJson.asMap(pObj["extensions"])
        val khrVar = MiniJson.asMap(pExt?.get("KHR_materials_variants"))
        val rawMaps = MiniJson.asList(khrVar?.get("mappings"))
        if (rawMaps != null) {
          for (rm in rawMaps) {
            val rmObj = MiniJson.asMap(rm) ?: continue
            val mTarget = intIndex(rmObj["material"])
            val vIndicesRaw = MiniJson.asList(rmObj["variants"]) ?: continue
            val vIndices = ArrayList<Int>(vIndicesRaw.size)
            for (v in vIndicesRaw) vIndices.add(intIndex(v))
            if (mTarget >= 0) {
              primMaps[pi].add(VariantMapping(mTarget, vIndices))
            }
          }
        }
      }
      meshDefaultMaterials[mi] = defMats
      meshActiveMaterials[mi] = actMats
      meshVariantMappings[mi] = primMaps
    }
    meshNames = rawMeshesList.map { MiniJson.asMap(it)?.get("name") as? String }.toTypedArray()
    val rawAnims = MiniJson.asList(root["animations"]) ?: emptyList()
    animationNames =
      rawAnims.map { MiniJson.asMap(it)?.get("name") as? String }.toTypedArray()
    animationSupersededFlags =
      BooleanArray(rawAnims.size) { ai ->
        MiniJson.asMap(MiniJson.asMap(rawAnims[ai])?.get("extras"))?.get("supersededByInteractivity") ==
          true
      }
    animationClipDurations =
      DoubleArray(rawAnims.size) { ai ->
        val animObj = MiniJson.asMap(rawAnims[ai])
        val samplers = MiniJson.asList(animObj?.get("samplers")) ?: emptyList()
        var clipDur = 0.0
        for (sRaw in samplers) {
          val sObj = MiniJson.asMap(sRaw) ?: continue
          val inputIdx = intIndex(sObj["input"])
          if (inputIdx < 0 || inputIdx >= rawAccessorsForInstancing.size) continue
          val acc = MiniJson.asMap(rawAccessorsForInstancing[inputIdx]) ?: continue
          val maxT = numOr(MiniJson.asList(acc["max"])?.firstOrNull(), 0.0)
          if (maxT.isFinite() && maxT > clipDur) clipDur = maxT
        }
        clipDur
      }
    if (animationClipDurations.isNotEmpty() && animationClipDurations[0] > 0.0) {
      animationDuration = animationClipDurations[0]
    }

    val m = materials.size
    materialCount = m
    val assetExtras = MiniJson.asMap(MiniJson.asMap(root["asset"])?.get("extras"))
    val rawSceneEnv = MiniJson.asFiniteDouble(assetExtras?.get("environmentIntensity"))
    sceneEnvironmentIntensity =
      if (rawSceneEnv != null && kotlin.math.abs(rawSceneEnv - 1.0) > 1e-4) {
        maxOf(0f, rawSceneEnv.toFloat())
      } else {
        null
      }
    val assetXr = MiniJson.asMap(assetExtras?.get("xr"))
    val mergedMoods = LinkedHashMap<String, MoodPreset>()
    MiniJson.asMap(assetXr?.get("moods"))?.let {
      mergedMoods.putAll(DaylightController.parseMoodCatalog(it))
    }
    val allScenes = MiniJson.asList(root["scenes"])
    if (!allScenes.isNullOrEmpty()) {
      val rawSi = (root["scene"] as? Number)?.toDouble()
      val si =
        if (
          rawSi != null &&
            rawSi.isFinite() &&
            rawSi == kotlin.math.floor(rawSi) &&
            rawSi >= 0.0 &&
            rawSi < allScenes.size.toDouble()
        ) {
          rawSi.toInt()
        } else {
          0
        }
      val sXr = MiniJson.asMap(MiniJson.asMap(MiniJson.asMap(allScenes[si])?.get("extras"))?.get("xr"))
      MiniJson.asMap(sXr?.get("moods"))?.let {
        mergedMoods.putAll(DaylightController.parseMoodCatalog(it))
      }
    }
    sceneMoods = mergedMoods
    val envState = SceneEnvironmentState.parseFromGltf(root)
    fog = envState.fog
    sceneSky = envState.sky
    sceneSolar = envState.solar
    baseColor = DoubleArray(m * 4) { 1.0 }
    emissive = DoubleArray(m * 3)
    emissiveBase = DoubleArray(m * 3)
    emissiveStrength = DoubleArray(m) { 1.0 }
    metallic = DoubleArray(m) { 1.0 }
    roughness = DoubleArray(m) { 1.0 }
    alphaCutoff = DoubleArray(m) { 0.5 }
    materialAlphaBlend = BooleanArray(m)
    materialAlphaMask = BooleanArray(m)
    materialAlphaOpaque = BooleanArray(m) { true }
    materialClearcoat = FloatArray(m)
    materialClearcoatRoughness = FloatArray(m)
    materialEnvMapIntensity = arrayOfNulls(m)
    dirtyMaterial = BooleanArray(m)
    materialNames = Array(m) { "" }
    materialTextureSlots = MaterialTextureSlots.parseFromGltf(root, maxMaterials = m)
    while (materialTextureSlots.size < m) materialTextureSlots.add(MaterialTextureSlots())
    for (idx in 0 until materialTextureSlots.size) {
      val rec = materialTextureSlots[idx].deferredProceduralRecipe
      if (rec != null) deferredRecipes[idx] = rec
    }
    materialExtensions = MaterialExtensionsState.parseFromGltf(root, maxMaterials = m)
    while (materialExtensions.size < m) materialExtensions.add(MaterialExtensionsState())
    val parsedLocalShadows = ArrayList<AuthoredLocalShadowLight>()
    val rootExts = MiniJson.asMap(root["extensions"])
    val khrLightsDef = MiniJson.asList(MiniJson.asMap(rootExts?.get("KHR_lights_punctual"))?.get("lights"))
    val rawLightNodes = MiniJson.asList(root["nodes"])
    if (khrLightsDef != null && rawLightNodes != null) {
      var lightOrdinal = 0
      for (ni in rawLightNodes.indices) {
        val ndObj = MiniJson.asMap(rawLightNodes[ni]) ?: continue
        val ndExt = MiniJson.asMap(ndObj["extensions"]) ?: continue
        val lp = MiniJson.asMap(ndExt["KHR_lights_punctual"]) ?: continue
        val rawIdx = (lp["light"] as? Number)?.toDouble() ?: continue
        if (!rawIdx.isFinite()) continue
        val li = rawIdx.toInt()
        if (li.toDouble() != rawIdx || li !in khrLightsDef.indices) continue
        val ld = MiniJson.asMap(khrLightsDef[li]) ?: continue
        val lType = (MiniJson.asString(ld["type"]) ?: "directional").lowercase(java.util.Locale.ROOT)
        if (lType != "directional" && lType != "spot" && lType != "point") continue
        val ldExtras = MiniJson.asMap(ld["extras"])
        val shObj = MiniJson.asMap(ldExtras?.get("shadow"))
        val xrObj = MiniJson.asMap(ldExtras?.get("xr"))
        val casts =
          shObj?.get("cast") == true ||
            ldExtras?.get("castShadow") == true ||
            xrObj?.get("castShadow") == true
        if ((lType == "point" || lType == "spot") && casts) {
          val intensity = maxOf(0.0, numOr(ld["intensity"], 1.0))
          val range = maxOf(0.0, numOr(ld["range"], 0.0))
          parsedLocalShadows.add(
            AuthoredLocalShadowLight(
              id = lightOrdinal,
              nodeIndex = ni,
              intensity = intensity,
              range = range,
            ),
          )
        }
        lightOrdinal++
      }
    }
    authoredLocalShadowLights = parsedLocalShadows
    tslGraphs = arrayOfNulls(m)
    tslBuffers = arrayOfNulls(m)
    dirtyTsl = BooleanArray(m)
    for (i in 0 until m) {
      val mat = MiniJson.asMap(materials[i]) ?: continue
      val mName = MiniJson.asString(mat["name"]) ?: ""
      materialNames[i] = mName
      val pbr = MiniJson.asMap(mat["pbrMetallicRoughness"])
      val bc = MiniJson.asList(pbr?.get("baseColorFactor"))
      if (bc != null) for (k in 0 until 4) baseColor[i * 4 + k] = numOr(bc.getOrNull(k), 1.0)
      metallic[i] = numOr(pbr?.get("metallicFactor"), 1.0)
      roughness[i] = numOr(pbr?.get("roughnessFactor"), 1.0)
      val ef = MiniJson.asList(mat["emissiveFactor"])
      if (ef != null) {
        for (k in 0 until 3) {
          val ev = numOr(ef.getOrNull(k), 0.0)
          emissive[i * 3 + k] = ev
          emissiveBase[i * 3 + k] = ev
        }
      }
      // Single strength store, parsed like `materialExtensions` (matches iOS `parseMaterial`).
      emissiveStrength[i] = materialExtensions[i].emissiveStrength.toDouble()
      // `emissive` always holds the effective (strength-premultiplied) emission, matching what
      // the pointer / interactivity writes store, so listeners see one consistent meaning.
      for (k in 0 until 3) emissive[i * 3 + k] = emissiveBase[i * 3 + k] * emissiveStrength[i]
      alphaCutoff[i] = numOr(mat["alphaCutoff"], 0.5)
      val alphaModeStr = MiniJson.asString(mat["alphaMode"])
      materialAlphaBlend[i] = alphaModeStr == "BLEND"
      materialAlphaMask[i] = alphaModeStr == "MASK"
      materialAlphaOpaque[i] = alphaModeStr == null || alphaModeStr == "OPAQUE"
      materialClearcoat[i] = materialExtensions[i].clearcoatFactor
      materialClearcoatRoughness[i] = materialExtensions[i].clearcoatRoughnessFactor
      val mExtras = MiniJson.asMap(mat["extras"])
      val rawEnvInt = MiniJson.asFiniteDouble(mExtras?.get("envMapIntensity"))
      if (rawEnvInt != null) {
        materialEnvMapIntensity[i] = maxOf(0f, rawEnvInt.toFloat())
      }
      val rawTsl = mExtras?.get(TslMaterialCompiler.EXTRAS_KEY)
      if (rawTsl != null) {
        val g = TslMaterialCompiler.validate(rawTsl, mName.ifEmpty { "Material_$i" })
        if (g != null) {
          tslGraphs[i] = g
          tslBuffers[i] = g.createDefaultBuffer()
          if (g.usesTime) hasAnimatedTsl = true
        }
      }
    }

    val rawCast = arrayOfNulls<Boolean>(n)
    val rawNoOcc = arrayOfNulls<Boolean>(n)
    for (i in 0 until n) {
      val nodeObj = MiniJson.asMap(nodes[i])
      val nodeExtras = MiniJson.asMap(nodeObj?.get("extras"))
      val scExt = MiniJson.asMap(MiniJson.asMap(nodeObj?.get("extensions"))?.get("ANDROID_xr_scenecore"))
      val meshExtras =
        MiniJson.asMap(
          rawMeshesList.getOrNull(nodeMesh[i])?.let { MiniJson.asMap(it)?.get("extras") }
        )
      rawCast[i] =
        GltfSceneIndex.readAuthoredCastShadow(nodeExtras)
          ?: GltfSceneIndex.readAuthoredCastShadow(meshExtras)
      rawNoOcc[i] = GltfSceneIndex.readAuthoredNoOcclusion(nodeExtras, scExt, meshExtras)
    }
    nodeRawCastShadow = rawCast
    nodeRawNoOcclusion = rawNoOcc
    nodeAncestorCastShadow =
      Array(n) { i ->
        var found: Boolean? = null
        var cur = parent[i]
        var depth = 0
        while (cur >= 0 && depth < 64) {
          val pc = rawCast[cur]
          if (pc != null) {
            found = pc
            break
          }
          cur = parent[cur]
          depth++
        }
        found
      }
    hasExplicitShadowCaster =
      (0 until n).any {
        nodeMesh[it] >= 0 &&
          nodeRawCastShadow[it] == true &&
          !isGlassNodeActive(it) &&
          nodeAncestorCastShadow[it] != false
      }
    nodeCastShadow = BooleanArray(n)
    refreshAllNodeCastShadows()

    // Traits.
    traits = XRLiveSceneCoreHelper.parseNodeTraits(root)
    val fl = ArrayList<Int>()
    val ob = ArrayList<Int>()
    val bb = ArrayList<Int>()
    val ikList = ArrayList<Int>()
    val lodList = ArrayList<Int>()
    val dynNodes = ArrayList<Int>()
    followOptions = arrayOfNulls(n)
    for (t in traits) {
      if (t.nodeIndex !in 0 until n) continue
      traitByNode[t.nodeIndex] = t
      val lazy = t.lazyFollow
      if (lazy != null) {
        followOptions[t.nodeIndex] = lazy
        fl.add(t.nodeIndex)
      } else if (t.orbit != null) {
        ob.add(t.nodeIndex)
      } else if (t.physics == "dynamic") {
        dynNodes.add(t.nodeIndex)
      }
      if (!t.billboard.isNullOrEmpty() && t.billboard != "false" && lazy == null) {
        bb.add(t.nodeIndex)
      }
      if (t.ik != null) {
        ikList.add(t.nodeIndex)
      }
      if (t.collider == "only") {
        visible[t.nodeIndex] = false
      }
      if (t.lod != null) {
        val nodeMap = MiniJson.asMap(nodes.getOrNull(t.nodeIndex))
        val msftIds =
          MiniJson.asList(
            MiniJson.asMap(MiniJson.asMap(nodeMap?.get("extensions"))?.get("MSFT_lod"))?.get("ids")
          )
        val rawChildren = msftIds ?: MiniJson.asList(nodeMap?.get("children")) ?: emptyList()
        val chList = ArrayList<Int>(rawChildren.size)
        for (c in rawChildren) {
          val ci = intIndex(c)
          if (ci in 0 until n && ci != t.nodeIndex) chList.add(ci)
        }
        if (chList.isEmpty() && nodeMesh[t.nodeIndex] >= 0) {
          chList.add(t.nodeIndex)
        }
        if (chList.isNotEmpty()) {
          lodList.add(t.nodeIndex)
          lodChildren[t.nodeIndex] = chList.toIntArray()
          lodActiveLevels[t.nodeIndex] = 0
          for ((idx, ci) in chList.withIndex()) {
            visible[ci] = (idx == 0)
          }
        }
      }
    }
    followers = fl.toIntArray()
    orbiters = ob.toIntArray()
    billboards = bb.toIntArray()
    ikNodes = ikList.toIntArray()
    lodNodes = lodList.toIntArray()
    cutawayNodes =
      traits.filter { it.cutaway != null && it.nodeIndex in 0 until n }.map { it.nodeIndex }
        .toIntArray()

    // Parse mesh local bounds from POSITION accessors when dynamic physics is present.
    if (dynNodes.isEmpty()) {
      dynamicBodies = emptyArray()
      staticColliders = emptyArray()
      touchBlockers = emptyArray()
      physicsFloorY = -0.85
    } else {
      val rawMeshes = MiniJson.asList(root["meshes"]) ?: emptyList()
      val rawAccessors = MiniJson.asList(root["accessors"]) ?: emptyList()
      val meshBounds = arrayOfNulls<DoubleArray>(rawMeshes.size)
      for (mi in rawMeshes.indices) {
        val mObj = MiniJson.asMap(rawMeshes[mi]) ?: continue
        val prims = MiniJson.asList(mObj["primitives"]) ?: continue
        var minX = Double.POSITIVE_INFINITY
        var minY = Double.POSITIVE_INFINITY
        var minZ = Double.POSITIVE_INFINITY
        var maxX = Double.NEGATIVE_INFINITY
        var maxY = Double.NEGATIVE_INFINITY
        var maxZ = Double.NEGATIVE_INFINITY
        for (p in prims) {
          val attrs = MiniJson.asMap(MiniJson.asMap(p)?.get("attributes")) ?: continue
          val posAccIdx = intIndex(attrs["POSITION"])
          val acc = MiniJson.asMap(rawAccessors.getOrNull(posAccIdx)) ?: continue
          val compType =
            MiniJson.asFiniteDouble(acc["componentType"])?.takeIf { it == Math.floor(it) }?.toInt()
              ?: 5126
          val isNorm = acc["normalized"] == true
          val mn = MiniJson.asList(acc["min"])
          val mx = MiniJson.asList(acc["max"])
          if (mn != null && mx != null && mn.size >= 3 && mx.size >= 3) {
            val x0 = GltfSceneIndex.denormalizeAccessorValue(numOr(mn[0], 0.0), compType, isNorm)
            val y0 = GltfSceneIndex.denormalizeAccessorValue(numOr(mn[1], 0.0), compType, isNorm)
            val z0 = GltfSceneIndex.denormalizeAccessorValue(numOr(mn[2], 0.0), compType, isNorm)
            val x1 = GltfSceneIndex.denormalizeAccessorValue(numOr(mx[0], 0.0), compType, isNorm)
            val y1 = GltfSceneIndex.denormalizeAccessorValue(numOr(mx[1], 0.0), compType, isNorm)
            val z1 = GltfSceneIndex.denormalizeAccessorValue(numOr(mx[2], 0.0), compType, isNorm)
            minX = Math.min(minX, Math.min(x0, x1))
            minY = Math.min(minY, Math.min(y0, y1))
            minZ = Math.min(minZ, Math.min(z0, z1))
            maxX = Math.max(maxX, Math.max(x0, x1))
            maxY = Math.max(maxY, Math.max(y0, y1))
            maxZ = Math.max(maxZ, Math.max(z0, z1))
          }
        }
        if (minX <= maxX && minY <= maxY && minZ <= maxZ) {
          meshBounds[mi] = doubleArrayOf(minX, minY, minZ, maxX, maxY, maxZ)
        }
      }
      val dynSet = dynNodes.toHashSet()
      dynamicBodies =
        Array(dynNodes.size) { idx ->
          val ni = dynNodes[idx]
          val mb = meshBounds.getOrNull(nodeMesh[ni])
          val localR =
            if (mb != null) {
              Math.max(
                (mb[3] - mb[0]) * 0.5,
                Math.max((mb[4] - mb[1]) * 0.5, (mb[5] - mb[2]) * 0.5),
              )
            } else {
              0.12
            }
          val maxS =
            Math.max(
              Math.abs(scale[ni * 3]),
              Math.max(Math.abs(scale[ni * 3 + 1]), Math.abs(scale[ni * 3 + 2])),
            )
          val r = XRSpatialMath.clampNum(localR * maxS, 0.04, 1.5, 0.12)
          val initVel =
            if (dynNodes.size > 1) {
              val angle = (idx.toDouble() / dynNodes.size) * Math.PI * 2.0
              doubleArrayOf(Math.cos(angle) * 0.85, 1.1 + (idx % 4) * 0.45, Math.sin(angle) * 0.85)
            } else {
              DoubleArray(3)
            }
          PhysicsBody(ni, r, initVel)
        }
      val colliders = ArrayList<DoubleArray>()
      val blockers = ArrayList<DoubleArray>()
      var floorY = -0.85
      for (ni in 0 until n) {
        val t = traitByNode[ni]
        val isColliderOnly = t?.collider == "only"
        if (ni in dynSet || (!visible[ni] && !isColliderOnly)) continue
        // Anything visible hides the body behind it from a finger tap, even
        // when it is not a physics collider (grabbable, moving, or
        // `collider: "false"`); `pointerEvents: "none"` is tap-through.
        val isBlocker = isColliderOnly || t?.pointerEvents != "none"
        val isCollider =
          t?.collider != "false" &&
            t?.orbit == null &&
            t?.lazyFollow == null &&
            t?.billboard.isNullOrEmpty() &&
            t?.grabbable != true
        if (!isBlocker && !isCollider) continue
        val mb = meshBounds.getOrNull(nodeMesh[ni]) ?: continue
        sceneMatrix(ni, mA)
        val aabb =
          doubleArrayOf(
            Double.POSITIVE_INFINITY,
            Double.POSITIVE_INFINITY,
            Double.POSITIVE_INFINITY,
            Double.NEGATIVE_INFINITY,
            Double.NEGATIVE_INFINITY,
            Double.NEGATIVE_INFINITY,
          )
        for (c in 0 until 8) {
          val lx = if (c and 1 == 0) mb[0] else mb[3]
          val ly = if (c and 2 == 0) mb[1] else mb[4]
          val lz = if (c and 4 == 0) mb[2] else mb[5]
          XRSpatialMath.transformPoint(mA, lx, ly, lz, v3a)
          for (k in 0 until 3) {
            aabb[k] = Math.min(aabb[k], v3a[k])
            aabb[3 + k] = Math.max(aabb[3 + k], v3a[k])
          }
        }
        if (isBlocker) blockers.add(aabb)
        if (!isCollider) continue
        val spanX = aabb[3] - aabb[0]
        val spanZ = aabb[5] - aabb[2]
        if (spanX > 1.8 && spanZ > 1.8) {
          floorY = Math.max(floorY, aabb[4])
        } else {
          colliders.add(aabb)
        }
      }
      staticColliders = colliders.toTypedArray()
      touchBlockers = blockers.toTypedArray()
      physicsFloorY = floorY
    }

    // Behavior graph.
    val ext = MiniJson.asMap(MiniJson.asMap(root["extensions"])?.get("KHR_interactivity"))
    val graphs = MiniJson.asList(ext?.get("graphs"))
    val graph =
      if (graphs != null) {
        // Absent `graph` selects 0; an invalid index (e.g. -1) selects no graph (Web/iOS/Rust parity).
        MiniJson.asMap(graphs.getOrNull(intIndex(ext?.get("graph") ?: 0.0)))
      } else {
        ext
      }
    val rawNodes = MiniJson.asList(graph?.get("nodes"))
    val rawVars = MiniJson.asList(graph?.get("variables")) ?: emptyList()
    var error: String? = null
    if (rawNodes == null) {
      error = if (ext == null) null else "KHR_interactivity graph has no nodes"
    } else if (rawNodes.size > MAX_GRAPH_NODES) {
      error = "SecurityError: Exceeds MAX_GRAPH_NODES ($MAX_GRAPH_NODES)"
    } else if (rawVars.size > MAX_VARIABLES) {
      error = "SecurityError: Exceeds MAX_VARIABLES ($MAX_VARIABLES)"
    }
    interactivityError = error
    if (error != null || rawNodes == null) {
      interactivityEnabled = false
      gnodes = emptyArray()
      events = emptyArray()
      varValues = emptyArray()
    } else {
      interactivityEnabled = true
      val decls = MiniJson.asList(graph?.get("declarations")) ?: emptyList()
      gnodes = Array(rawNodes.size) { compileNode(MiniJson.asMap(rawNodes[it]), decls) }
      events =
        (MiniJson.asList(graph?.get("events")) ?: emptyList())
          .map { MiniJson.asMap(it)?.get("id") as? String }
          .toTypedArray()
      varValues = arrayOfNulls(rawVars.size)
      for ((i, rv) in rawVars.withIndex()) {
        val v = MiniJson.asMap(rv) ?: continue
        varValues[i] = toVm(unwrapCfg(v["value"]))
        val id = (v["id"] ?: v["name"]) as? String
        if (id != null && id.isNotEmpty() && id !in FORBIDDEN_SEGMENTS && !varIds.containsKey(id)) {
          varIds[id] = i
        }
      }
    }
    outputs = arrayOfNulls(gnodes.size)
    visited = BooleanArray(gnodes.size)
    if (hasOnTickInteractivity && animationClipDurations.isNotEmpty()) {
      val idx = defaultAutoplayAnimationIndex
      animationDuration = if (idx != null) animationClipDurations[idx] else 0.0
    }
  }

  // =============================================================================================
  // Public API
  // =============================================================================================

  /** Fires every `event/onStart` node. Subsequent calls are no-ops. */
  fun start() {
    if (started) return
    started = true
    guard {
      for (i in gnodes.indices) {
        if (gnodes[i].op == "event/onStart") {
          evalCount = 0
          followFlow(gnodes[i].flows["out"])
        }
      }
      flush()
    }
  }

  private fun ensureStarted() {
    if (!started) start()
  }

  /**
   * Dispatches a select (tap / pinch) on [nodeIndex] to `pointer/onSelect` nodes whose target node
   * is the hit node or one of its ancestors. [hitPoint] optionally provides the world hit point.
   */
  @JvmOverloads
  fun dispatchSelect(nodeIndex: Int, hitPoint: FloatArray? = null) {
    ensureStarted()
    guard {
      dispatchPointer(SELECT_OPS, nodeIndex, hitPoint)
      impulsePhysicsOnSelect(nodeIndex, hitPoint)
      flush()
    }
  }

  /**
   * A tap that hit no mesh, given as a world-space [point] far along the ray under it. It still
   * counts for a dynamic body it only just missed, for example a ball in the air with nothing behind
   * it. Returns whether it did.
   */
  fun dispatchTapMiss(point: FloatArray): Boolean {
    val body = bodyNearTouch(point) ?: return false
    ensureStarted()
    guard {
      toss(body)
      flush()
    }
    return true
  }

  /**
   * Raw hover enter ([hovered] = `true`) or exit on [nodeIndex]: fires every matching
   * `pointer/onHoverIn|Out` node unconditionally. Hosts tracking a single hovering pointer should
   * prefer [setHoveredNode].
   */
  fun dispatchHover(nodeIndex: Int, hovered: Boolean) {
    ensureStarted()
    guard {
      dispatchPointer(if (hovered) HOVER_IN_OPS else HOVER_OUT_OPS, nodeIndex, null)
      flush()
    }
  }

  /** Whether the graph has any `pointer/onHoverIn|Out` trigger (hosts can skip hover picks). */
  val hasHoverTriggers: Boolean by lazy {
    gnodes.any { it.op in HOVER_IN_OPS || it.op in HOVER_OUT_OPS }
  }

  private var hoveredNode = -1

  /**
   * Moves the hovering pointer to glTF node [nodeIndex] (`-1` for none). Each hover trigger tracks
   * whether the pointer is inside its target subtree and fires only when that changes (moving
   * between two children of a targeted group fires nothing); untargeted triggers follow the
   * hovered node itself. All `onHoverOut` triggers fire before any `onHoverIn`. Mirrors Web
   * `InteractivityVM.setHoveredNode` and iOS `XRLiveRuntimeSession.setHoveredNode`.
   */
  fun setHoveredNode(nodeIndex: Int) {
    val next = if (nodeIndex >= 0) nodeIndex else -1
    val prev = hoveredNode
    if (prev == next) return
    hoveredNode = next
    ensureStarted()
    guard {
      val outs = ArrayList<Int>()
      val ins = ArrayList<Int>()
      for (i in gnodes.indices) {
        val op = gnodes[i].op
        val isOut = op in HOVER_OUT_OPS
        if (!isOut && op !in HOVER_IN_OPS) continue
        val tNode = readTriggerNode(i) ?: continue
        val before = hoverKey(tNode, prev)
        val after = hoverKey(tNode, next)
        if (before == after) continue
        if (isOut && before != null) outs.add(i)
        if (!isOut && after != null) ins.add(i)
      }
      for (i in outs) fireHoverTrigger(i, prev)
      for (i in ins) fireHoverTrigger(i, next)
      flush()
    }
  }

  /** Trigger target of hover / select node [i]; `null` when its evaluation aborted. */
  private fun readTriggerNode(i: Int): Any? {
    val node = gnodes[i]
    readCfg(node, "nodeIndex")?.let { return it }
    readCfg(node, "node")?.let { return it }
    evalCount = 0
    memo.clear()
    return try {
      readIn(i, "nodeIndex", null) ?: NO_TARGET
    } catch (e: EvalAbort) {
      evalAborts++
      null
    }
  }

  /** Per-trigger hover key: the target if [h] is in its subtree, [h] if untargeted, else null. */
  private fun hoverKey(tNode: Any, h: Int): Int? {
    if (h < 0) return null
    if (tNode === NO_TARGET) return h
    val d = jsNumber(tNode)
    if (d < 0 || d.isNaN()) return h
    val t = trunc(d).toInt()
    return if (isAncestor(h, t)) t else null
  }

  private fun fireHoverTrigger(i: Int, h: Int) {
    setOut(i, "nodeIndex", h.toDouble())
    followFlow(gnodes[i].flows["out"])
  }

  /**
   * Delivers a custom event to `event/receive` nodes. [payload] values may be numbers, booleans,
   * strings, or numeric arrays / lists; they appear as the receive node's output sockets.
   */
  @JvmOverloads
  fun sendEvent(eventId: String, payload: Map<String, Any?> = emptyMap()) {
    ensureStarted()
    guard {
      val vm = HashMap<String, Any?>()
      for ((k, v) in payload) if (k !in FORBIDDEN_SEGMENTS) vm[k] = toVm(v)
      receiveCustomEvent(eventId, vm)
    }
  }

  /**
   * Advances the session by [dtSeconds]: fires `event/onTick`, advances tweens and delays (VM
   * clamps dt to 0.25 s), then steps lazy follows and orbits (clamped to 0.1 s) using [headPose]
   * and optional [handPoses] keyed `"left"` / `"right"`.
   */
  @JvmOverloads
  fun step(dtSeconds: Double, headPose: XRPose, handPoses: Map<String, XRPose> = emptyMap()) {
    if (isLifecyclePaused) return
    if (dtSeconds.isFinite() && dtSeconds > 0.0 && dtSeconds <= 0.25) {
      val ms = dtSeconds * 1000.0
      perfFrameTimeEmaMs = if (perfFrameTimeEmaMs == 0.0) ms else perfFrameTimeEmaMs * 0.8 + ms * 0.2
    }
    if (!externalAnimationTransportControlled && dtSeconds.isFinite() && dtSeconds > 0.0 && animationDuration > 0.0) {
      val next = animationCurrentTime + Math.min(dtSeconds, 0.25) * animationTimeScale
      val wrapped = next % animationDuration
      animationCurrentTime = if (wrapped < 0.0) wrapped + animationDuration else wrapped
    }
    if (dtSeconds.isFinite() && dtSeconds > 0.0 && clampedAnimations.isNotEmpty()) {
      val clampedDt = Math.min(dtSeconds, 0.25)
      for (st in clampedAnimations.values) {
        if (!st.running) continue
        val stepAmt = clampedDt / Math.max(1e-4, st.duration)
        if (st.targetProgress > st.progress) {
          st.progress = Math.min(st.targetProgress, st.progress + stepAmt)
        } else if (st.targetProgress < st.progress) {
          st.progress = Math.max(st.targetProgress, st.progress - stepAmt)
        }
        if (Math.abs(st.progress - st.targetProgress) <= 1e-6) {
          st.progress = st.targetProgress
          st.running = false
        }
        val eu =
          when (st.easing) {
            "easeInOut" -> st.progress * st.progress * (3.0 - 2.0 * st.progress)
            "easeOut" -> {
              val inv = 1.0 - st.progress
              1.0 - inv * inv
            }
            "easeIn" -> st.progress * st.progress
            else -> st.progress
          }
        st.evaluatedTime = eu * st.clipDuration
        listener?.onAnimationEvaluate(st.index, st.name, st.evaluatedTime)
      }
    }
    ensureStarted()
    guard { tickVm(dtSeconds) }
    guard {
      val dt = XRSpatialMath.clampNum(dtSeconds, 0.0, 0.1, 1.0 / 60)
      for (i in followers) {
        if (grabbed[i]) {
          followStates[i] = null
          continue
        }
        stepFollow(i, followOptions[i] ?: continue, headPose, handPoses, dt)
      }
      for (i in orbiters) {
        if (grabbed[i]) continue
        stepOrbit(i, traitByNode[i]?.orbit ?: continue, headPose, dt)
      }
      for (i in billboards) {
        if (grabbed[i]) continue
        stepBillboard(i, traitByNode[i]?.billboard ?: continue, headPose, dt)
      }
      for (i in ikNodes) {
        stepIK(i, traitByNode[i]?.ik ?: continue, headPose, handPoses)
      }
      for (i in lodNodes) {
        stepLod(i, traitByNode[i]?.lod ?: continue, headPose)
      }
      for (i in cutawayNodes) {
        stepCutaway(i, traitByNode[i]?.cutaway ?: continue, headPose)
      }
      if (dynamicBodies.isNotEmpty()) {
        stepPhysics(dt)
        recordTouchFrame(headPose, dt)
      }
      if (hasAnimatedTsl && dt > 0.0) {
        tslElapsedSec =
          TslMaterialCompiler.safeMod(
            tslElapsedSec + dt.toFloat(),
            TslMaterialCompiler.TIME_PERIOD_SEC,
          )
        for (mi in 0 until materialCount) {
          val g = tslGraphs[mi] ?: continue
          val buf = tslBuffers[mi] ?: continue
          if (g.usesTime) {
            buf[64] = tslElapsedSec
            applyTslCpuFallbackToSession(mi, g, buf)
            dirtyTsl[mi] = true
            anyDirty = true
          }
        }
      }
      // The session timeline already wraps at `animationDuration`; clamp (hold the last key) rather
      // than wrapping pointer tracks a second time at their own duration.
      if (!externalAnimationTransportControlled) {
        pointerAnimPlayer?.apply(animationCurrentTime, pointerAnimSink, loop = false)
      }
      flush()
    }
  }

  /**
   * Overwrites a node's local transform from the host (for example after a SceneCore grab). `null`
   * components are left unchanged. Does not notify [listener].
   */
  @JvmOverloads
  fun setNodeTransform(
    nodeIndex: Int,
    translation: FloatArray? = null,
    rotation: FloatArray? = null,
    scale: FloatArray? = null,
  ) {
    if (nodeIndex !in 0 until nodeCount) return
    if (translation != null && translation.size >= 3) {
      for (k in 0 until 3) this.translation[nodeIndex * 3 + k] = translation[k].toDouble()
    }
    if (rotation != null && rotation.size >= 4) {
      for (k in 0 until 4) q4a[k] = rotation[k].toDouble()
      normalizeQuatInto(q4a)
      for (k in 0 until 4) this.rotation[nodeIndex * 4 + k] = q4a[k]
    }
    if (scale != null && scale.size >= 3) {
      for (k in 0 until 3) this.scale[nodeIndex * 3 + k] = scale[k].toDouble()
    }
  }

  /**
   * Batch-applies local translation + unit quaternion transforms (`[tx, ty, tz, qx, qy, qz, qw]`
   * per entry in [localTrs] starting at [offset]) for the given glTF [nodeIndices], marking dirty
   * transforms and notifying [listener] once via [flush]. Returns the number of nodes updated.
   */
  @JvmOverloads
  fun applyNodeLocalTransforms(
    nodeIndices: IntArray,
    localTrs: DoubleArray,
    offset: Int = 0,
    count: Int = nodeIndices.size,
  ): Int {
    if (count <= 0 || offset < 0 || count > nodeIndices.size) return 0
    if (offset.toLong() + count.toLong() * 7L > localTrs.size.toLong()) return 0
    var applied = 0
    for (i in 0 until count) {
      val ni = nodeIndices[i]
      if (ni !in 0 until nodeCount) continue
      val base = offset + i * 7
      val tx = localTrs[base]
      val ty = localTrs[base + 1]
      val tz = localTrs[base + 2]
      val qx = localTrs[base + 3]
      val qy = localTrs[base + 4]
      val qz = localTrs[base + 5]
      val qw = localTrs[base + 6]
      if (!tx.isFinite() || !ty.isFinite() || !tz.isFinite() ||
        !qx.isFinite() || !qy.isFinite() || !qz.isFinite() || !qw.isFinite()
      ) {
        continue
      }
      this.translation[ni * 3] = tx
      this.translation[ni * 3 + 1] = ty
      this.translation[ni * 3 + 2] = tz
      q4a[0] = qx
      q4a[1] = qy
      q4a[2] = qz
      q4a[3] = qw
      normalizeQuatInto(q4a)
      for (k in 0 until 4) this.rotation[ni * 4 + k] = q4a[k]
      dirtyTransform[ni] = true
      anyDirty = true
      applied++
    }
    if (applied > 0) flush()
    return applied
  }

  /**
   * Sets a node's world-space (rootTransform-aware) position and optional unit quaternion,
   * converting through its parent chain and notifying [listener].
   */
  @JvmOverloads
  fun setNodeWorldPose(nodeIndex: Int, position: DoubleArray, quaternion: DoubleArray? = null) {
    if (nodeIndex !in 0 until nodeCount || position.size < 3) return
    if (position.take(3).any { !it.isFinite() }) return
    if (quaternion != null && (quaternion.size < 4 || quaternion.take(4).any { !it.isFinite() }))
      return
    setWorldPose(nodeIndex, position, quaternion)
    flush()
  }

  /**
   * Sets a node's own `KHR_node_visibility` flag from the host (descendants inherit it), notifying
   * [listener] when it changes.
   */
  fun setNodeVisible(nodeIndex: Int, isVisible: Boolean) {
    if (nodeIndex !in 0 until nodeCount || visible[nodeIndex] == isVisible) return
    visible[nodeIndex] = isVisible
    dirtyVisibility[nodeIndex] = true
    anyDirty = true
    flush()
  }

  /** Returns a copy of material [materialIndex]'s 68-float TSL uniform buffer, or `null`. */
  fun tslUniformBuffer(materialIndex: Int): FloatArray? =
    tslBuffers.getOrNull(materialIndex)?.copyOf()

  /** Validated `extras.tsl` graph on [materialIndex], or `null` when absent. */
  fun tslMaterialGraph(materialIndex: Int): TslValidatedGraph? = tslGraphs.getOrNull(materialIndex)

  /** Scalar convenience overload for [setMaterialUniform]. */
  fun setMaterialUniform(materialName: String, uniformName: String, value: Float): Boolean =
    setMaterialUniform(materialName, uniformName, floatArrayOf(value))

  /**
   * Updates a named `TSL.uniform(initial, name)` on materials matching [materialName] (or `"*"` /
   * `""` for all materials) at 60–120 Hz without recompiling shaders.
   */
  fun setMaterialUniform(materialName: String, uniformName: String, value: FloatArray): Boolean {
    val wildcard = materialName == "*" || materialName.isEmpty()
    var updated = false
    for (mi in 0 until materialCount) {
      if (!wildcard && materialNames[mi] != materialName) continue
      val g = tslGraphs[mi] ?: continue
      val buf = tslBuffers[mi] ?: continue
      val slot = g.uniformSlotByName[uniformName] ?: continue
      val vec4 = TslMaterialCompiler.packUniformVec4(slot.type, value) ?: continue
      val base = slot.slot * 4
      buf[base] = vec4[0]
      buf[base + 1] = vec4[1]
      buf[base + 2] = vec4[2]
      buf[base + 3] = vec4[3]
      applyTslCpuFallbackToSession(mi, g, buf)
      dirtyTsl[mi] = true
      anyDirty = true
      updated = true
    }
    if (updated) flush()
    return updated
  }

  private fun applyTslCpuFallbackToSession(mi: Int, g: TslValidatedGraph, buf: FloatArray) {
    val eval = g.evaluateFallbackFactors(buf)
    eval.baseColor?.let {
      baseColor[mi * 4] = it[0].toDouble()
      baseColor[mi * 4 + 1] = it[1].toDouble()
      baseColor[mi * 4 + 2] = it[2].toDouble()
      dirtyMaterial[mi] = true
    }
    eval.opacity?.let {
      baseColor[mi * 4 + 3] = it.toDouble()
      dirtyMaterial[mi] = true
    }
    eval.emissive?.let {
      emissive[mi * 3] = it[0].toDouble()
      emissive[mi * 3 + 1] = it[1].toDouble()
      emissive[mi * 3 + 2] = it[2].toDouble()
      dirtyMaterial[mi] = true
    }
    eval.roughness?.let {
      roughness[mi] = it.toDouble()
      dirtyMaterial[mi] = true
    }
    eval.metalness?.let {
      metallic[mi] = it.toDouble()
      dirtyMaterial[mi] = true
    }
  }

  /**
   * Predicates consulted before a node becomes grabbed; any `false` refuses the grab (e.g.
   * `shared-room` refuses nodes another peer currently holds).
   */
  val grabGuards: MutableList<(Int) -> Boolean> = java.util.concurrent.CopyOnWriteArrayList()

  /**
   * Marks a node as grabbed by the user; grabbed nodes skip follow / orbit stepping. Returns
   * `false` (and leaves the node ungrabbed) when a [grabGuards] predicate refuses the grab, so
   * hosts should cancel their gesture in that case.
   */
  fun setNodeGrabbed(nodeIndex: Int, isGrabbed: Boolean): Boolean {
    if (nodeIndex !in 0 until nodeCount) return false
    if (isGrabbed && !grabbed[nodeIndex] && grabGuards.any { !it(nodeIndex) }) return false
    grabbed[nodeIndex] = isGrabbed
    return true
  }

  /** Whether [nodeIndex] is currently marked grabbed. */
  fun isNodeGrabbed(nodeIndex: Int): Boolean = nodeIndex in 0 until nodeCount && grabbed[nodeIndex]

  /** Returns a copy of the node's local transform, or `null` for an invalid index. */
  fun nodeTransform(nodeIndex: Int): NodeTransform? {
    if (nodeIndex !in 0 until nodeCount) return null
    return NodeTransform(
      FloatArray(3) { translation[nodeIndex * 3 + it].toFloat() },
      FloatArray(4) { rotation[nodeIndex * 4 + it].toFloat() },
      FloatArray(3) { scale[nodeIndex * 3 + it].toFloat() },
    )
  }

  /** Returns the node's scene-space position (through its parent chain), or `null`. */
  fun nodeWorldPosition(nodeIndex: Int): FloatArray? {
    if (nodeIndex !in 0 until nodeCount) return null
    worldMatrix(nodeIndex, mA)
    return floatArrayOf(mA[12].toFloat(), mA[13].toFloat(), mA[14].toFloat())
  }

  /**
   * Writes the node's scene-space matrix (column-major, through its parent chain including
   * [rootTransform]) into [out]. Returns `false` for an invalid index or a too-small [out].
   */
  fun nodeWorldMatrix(nodeIndex: Int, out: DoubleArray): Boolean {
    if (nodeIndex !in 0 until nodeCount || out.size < 16) return false
    worldMatrix(nodeIndex, out)
    return true
  }

  /**
   * Writes the node's glTF scene-local matrix (column-major, through its parent chain without
   * [rootTransform]) into [out]. Returns `false` for an invalid index or a too-small [out].
   */
  fun nodeSceneMatrix(nodeIndex: Int, out: DoubleArray): Boolean {
    if (nodeIndex !in 0 until nodeCount || out.size < 16) return false
    sceneMatrix(nodeIndex, out)
    return true
  }

  /** Returns the node's own visibility flag (`false` for an invalid index). */
  fun isVisible(nodeIndex: Int): Boolean = nodeIndex in 0 until nodeCount && visible[nodeIndex]

  /** Returns whether the node and all of its ancestors are visible. */
  fun isEffectivelyVisible(nodeIndex: Int): Boolean {
    var cur = nodeIndex
    var d = 0
    while (cur in 0 until nodeCount && d < 128) {
      if (!visible[cur] || cutawayHidden[cur]) return false
      cur = parent[cur]
      d++
    }
    return nodeIndex in 0 until nodeCount
  }

  /** Returns a copy of a material's `baseColorFactor` (RGBA), or `null`. */
  fun materialColor(materialIndex: Int): FloatArray? =
    when {
      materialIndex in 0 until materialCount ->
        FloatArray(4) { baseColor[materialIndex * 4 + it].toFloat() }
      materialIndex in materialCount until totalMaterialCount ->
        clonedMaterials[materialIndex - materialCount].baseColor.copyOf()
      else -> null
    }

  /**
   * Returns a copy of a material's effective emissive RGB (`emissiveFactor` premultiplied by
   * `KHR_materials_emissive_strength`), or `null`.
   */
  fun materialEmissive(materialIndex: Int): FloatArray? =
    when {
      materialIndex in 0 until materialCount ->
        FloatArray(3) { emissive[materialIndex * 3 + it].toFloat() }
      materialIndex in materialCount until totalMaterialCount ->
        clonedMaterials[materialIndex - materialCount].emissive.copyOf()
      else -> null
    }

  /** Returns a material's `metallicFactor`, or `NaN`. */
  fun materialMetallic(materialIndex: Int): Float =
    when {
      materialIndex in 0 until materialCount -> metallic[materialIndex].toFloat()
      materialIndex in materialCount until totalMaterialCount ->
        clonedMaterials[materialIndex - materialCount].metallic
      else -> Float.NaN
    }

  /** Returns a material's `roughnessFactor`, or `NaN`. */
  fun materialRoughness(materialIndex: Int): Float =
    when {
      materialIndex in 0 until materialCount -> roughness[materialIndex].toFloat()
      materialIndex in materialCount until totalMaterialCount ->
        clonedMaterials[materialIndex - materialCount].roughness
      else -> Float.NaN
    }

  /** Returns whether a material uses `alphaMode == "BLEND"`. */
  fun materialAlphaBlend(materialIndex: Int): Boolean =
    when {
      materialIndex in 0 until materialCount -> materialAlphaBlend[materialIndex]
      materialIndex in materialCount until totalMaterialCount ->
        clonedMaterials[materialIndex - materialCount].alphaBlend
      else -> false
    }

  /** Returns a material's `KHR_materials_clearcoat` clearcoat factor (`0` when absent). */
  fun materialClearcoat(materialIndex: Int): Float =
    materialExtensions.getOrNull(materialIndex)?.clearcoatFactor ?: 0f

  /** Returns a material's `KHR_materials_clearcoat` clearcoat roughness factor (`0` when absent). */
  fun materialClearcoatRoughness(materialIndex: Int): Float =
    materialExtensions.getOrNull(materialIndex)?.clearcoatRoughnessFactor ?: 0f

  /** Returns a material's explicit `extras.envMapIntensity`, or `null` when absent. */
  fun materialEnvMapIntensity(materialIndex: Int): Float? =
    if (materialIndex in 0 until materialCount) materialEnvMapIntensity[materialIndex] else null

  /** Returns the GPU instance count of [nodeIndex] (`EXT_mesh_gpu_instancing`), or `1`. */
  fun nodeInstanceCount(nodeIndex: Int): Int =
    if (nodeIndex in 0 until nodeCount) nodeInstanceCounts[nodeIndex] else 0

  /**
   * Returns the currently active 0-based LOD child index for [nodeIndex], `-1` if culled, or `null`
   * if not an LOD node.
   */
  fun activeLodLevel(nodeIndex: Int): Int? = lodActiveLevels[nodeIndex]

  /**
   * Forces [nodeIndex]'s active LOD level to [levelIndex] (`0..N-1`, or `-1` to cull all levels),
   * or clears the override when [levelIndex] is `null`.
   */
  fun forceLodLevel(nodeIndex: Int, levelIndex: Int?) {
    val ch = lodChildren[nodeIndex] ?: return
    if (levelIndex == null) {
      lodForcedLevels.remove(nodeIndex)
      return
    }
    val clamped = if (levelIndex < 0) -1 else Math.min(levelIndex, ch.size - 1)
    lodForcedLevels[nodeIndex] = clamped
    applyLodActiveLevel(nodeIndex, ch, clamped)
    flush()
  }

  /**
   * Honors `cutaway` traits (dollhouse view). When `false`, every cut-away node is shown again; the
   * change is applied on the next [step].
   */
  var cutawayEnabled: Boolean = true

  /** Returns `true` while [nodeIndex] is hidden from the camera by its `cutaway` trait. */
  fun isCutAway(nodeIndex: Int): Boolean =
    nodeIndex in 0 until nodeCount && cutawayHidden[nodeIndex]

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
      cur = parent[cur]
      depth++
    }
    return false
  }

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
    if (mi !in meshActiveMaterials.indices) return false
    val matCount = materialAlphaBlend.size
    for (matIdx in meshActiveMaterials[mi]) {
      if (matIdx !in 0 until matCount) continue
      if (
        materialAlphaMask[matIdx] ||
          materialAlphaBlend[matIdx] ||
          (!materialAlphaOpaque[matIdx] && baseColor[matIdx * 4 + 3] < 0.99) ||
          materialExtensions[matIdx].transmissionFactor > 0.01f
      ) {
        return true
      }
    }
    return false
  }

  private fun isGlassNodeActive(nodeIndex: Int): Boolean {
    if (nodeIndex !in 0 until nodeCount) return false
    val mi = nodeMesh[nodeIndex]
    if (mi !in meshActiveMaterials.indices) return false
    val primMats = meshActiveMaterials[mi]
    if (primMats.isEmpty()) return false
    val matCount = materialAlphaBlend.size
    return primMats.all { matIdx ->
      matIdx in 0 until matCount &&
        (materialAlphaBlend[matIdx] ||
          baseColor[matIdx * 4 + 3] < 0.99 ||
          materialExtensions[matIdx].transmissionFactor > 0.01f)
    }
  }

  private fun refreshAllNodeCastShadows() {
    for (i in 0 until nodeCount) {
      val ownCast = nodeRawCastShadow[i]
      val ancCast = nodeAncestorCastShadow[i]
      nodeCastShadow[i] =
        when {
          ownCast != null -> ownCast
          ancCast == false -> false
          isGlassNodeActive(i) -> false
          ancCast == true -> true
          else -> !hasExplicitShadowCaster
        }
    }
  }

  /**
   * Returns `true` while [nodeIndex] (or an ancestor) is cut away AND authored
   * `cutaway.castShadow = false` so its shadow should be suppressed while hidden.
   */
  fun isCutAwayShadowSuppressed(nodeIndex: Int): Boolean {
    if (nodeIndex !in 0 until nodeCount) return false
    var cur = nodeIndex
    var depth = 0
    while (cur >= 0 && depth < 64) {
      if (cutawayHidden[cur] && traitByNode[cur]?.cutaway?.castShadow == false) {
        return true
      }
      cur = parent[cur]
      depth++
    }
    return false
  }

  /**
   * Base shadow-casting flag for [nodeIndex] (accounts for `extras.shadow.cast`,
   * `extras.castShadow`, transparent/glass materials, and explicit vs auto-caster modes).
   */
  fun baseCastShadow(nodeIndex: Int): Boolean =
    nodeIndex in 0 until nodeCount && nodeCastShadow[nodeIndex]

  /**
   * Effective shadow casting for [nodeIndex], respecting base shadow casting
   * (`extras.shadow.cast`, transparent/glass materials) and `cutaway.castShadow = false`.
   */
  fun effectiveCastShadow(nodeIndex: Int): Boolean =
    baseCastShadow(nodeIndex) && !isCutAwayShadowSuppressed(nodeIndex)

  /**
   * Effective shadow casting for [nodeIndex], respecting base shadow casting, caller override
   * [authoredCastShadow], and `cutaway.castShadow = false`.
   */
  fun effectiveCastShadow(nodeIndex: Int, authoredCastShadow: Boolean): Boolean =
    baseCastShadow(nodeIndex) && authoredCastShadow && !isCutAwayShadowSuppressed(nodeIndex)

  /**
   * Hides [nodeIndex] from the camera while the camera is on the side its world-space outward
   * normal points to (port of `isMeshCutAway()` in `three-view.ts`).
   */
  private fun stepCutaway(nodeIndex: Int, cutaway: XRCutawayTrait, headPose: XRPose) {
    var hide = false
    if (cutawayEnabled) {
      worldMatrix(nodeIndex, mA)
      val nx = cutaway.normal[0]
      val ny = cutaway.normal[1]
      val nz = cutaway.normal[2]
      val wx = mA[0] * nx + mA[4] * ny + mA[8] * nz
      val wy = mA[1] * nx + mA[5] * ny + mA[9] * nz
      val wz = mA[2] * nx + mA[6] * ny + mA[10] * nz
      val ex = headPose.position[0] - mA[12]
      val ey = headPose.position[1] - mA[13]
      val ez = headPose.position[2] - mA[14]
      hide = wx * ex + wy * ey + wz * ez > 0.0
    }
    if (cutawayHidden[nodeIndex] != hide) {
      cutawayHidden[nodeIndex] = hide
      dirtyVisibility[nodeIndex] = true
      anyDirty = true
    }
  }

  private fun stepLod(nodeIndex: Int, lod: XRLodTrait, headPose: XRPose) {
    val ch = lodChildren[nodeIndex] ?: return
    if (ch.isEmpty()) return
    val forced = lodForcedLevels[nodeIndex]
    val nextIdx =
      if (forced != null) {
        forced
      } else {
        worldMatrix(nodeIndex, mA)
        val dx = mA[12] - headPose.position[0]
        val dy = mA[13] - headPose.position[1]
        val dz = mA[14] - headPose.position[2]
        val dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
        val cur = lodActiveLevels[nodeIndex] ?: 0
        val raw =
          LodController.selectLodLevelIndex(
            dist,
            lod.distances,
            lod.cullDistance,
            cur,
            lod.hysteresis,
          )
        if (raw < 0) -1 else Math.min(raw, ch.size - 1)
      }
    applyLodActiveLevel(nodeIndex, ch, nextIdx)
  }

  private fun applyLodActiveLevel(nodeIndex: Int, ch: IntArray, nextIdx: Int) {
    lodActiveLevels[nodeIndex] = nextIdx
    for (k in ch.indices) {
      val ci = ch[k]
      val shouldVis = nextIdx >= 0 && k == nextIdx
      if (visible[ci] != shouldVis) {
        visible[ci] = shouldVis
        dirtyVisibility[ci] = true
        anyDirty = true
      }
    }
  }

  /** Returns the currently active material index for [meshIndex] and [primitiveIndex], or `-1`. */
  fun meshPrimitiveMaterial(meshIndex: Int, primitiveIndex: Int): Int {
    val mats = meshActiveMaterials.getOrNull(meshIndex) ?: return -1
    return if (primitiveIndex in mats.indices) mats[primitiveIndex] else -1
  }

  /**
   * Selects a `KHR_materials_variants` material variant by name, or resets to default when [name]
   * is `null` or `""` (a variant literally named `"default"` is selectable). Returns `true` if the
   * variant was applied.
   */
  fun selectVariant(name: String?): Boolean {
    val isReset = name.isNullOrEmpty()
    val variantId: Int
    if (isReset) {
      variantId = -1
      activeVariantName = null
    } else {
      val entry = variantEntries.firstOrNull { it.name == name } ?: return false
      variantId = entry.id
      activeVariantName = name
    }
    for (mi in meshActiveMaterials.indices) {
      val defMats = meshDefaultMaterials[mi]
      val actMats = meshActiveMaterials[mi]
      val primMaps = meshVariantMappings[mi]
      for (pi in actMats.indices) {
        var target = defMats[pi]
        if (!isReset) {
          for (mp in primMaps[pi]) {
            if (mp.variants.any { it == variantId }) {
              target = mp.material
              break
            }
          }
        }
        actMats[pi] = target
      }
    }
    refreshAllNodeCastShadows()
    listener?.onVariantChanged(activeVariantName)
    return true
  }

  /** Adds a new `KHR_materials_variants` variant name (no-op if empty or already present). */
  fun createVariant(name: String) {
    if (name.isEmpty() || variantEntries.any { it.name == name }) return
    variantEntries.add(VariantEntry(nextVariantId++, name))
  }

  /** Returns `true` if a variant named [name] exists on this model. */
  fun hasVariant(name: String): Boolean = variantEntries.any { it.name == name }

  /** Renames an existing variant (updates [activeVariantName] if active). */
  fun updateVariantName(currentName: String, newName: String) {
    if (newName.isEmpty() || currentName == newName || hasVariant(newName)) return
    val entry = variantEntries.firstOrNull { it.name == currentName } ?: return
    entry.name = newName
    if (activeVariantName == currentName) {
      activeVariantName = newName
      listener?.onVariantChanged(newName)
    }
  }

  /** Removes a variant from the model and all primitive mappings. */
  fun deleteVariant(name: String) {
    val idx = variantEntries.indexOfFirst { it.name == name }
    if (idx < 0) return
    val removedId = variantEntries.removeAt(idx).id
    for (primMaps in meshVariantMappings) {
      for (maps in primMaps) {
        val it = maps.iterator()
        while (it.hasNext()) {
          val mp = it.next()
          mp.variants.removeAll { v -> v == removedId }
          if (mp.variants.isEmpty()) it.remove()
        }
      }
    }
    if (activeVariantName == name) {
      activeVariantName = null
      listener?.onVariantChanged(null)
    }
  }

  /** Maps primitives referencing [materialIndex] to [targetVariantName] (skips already-mapped primitives). */
  fun setMaterialToVariant(materialIndex: Int, targetVariantName: String) {
    if (materialIndex !in 0 until totalMaterialCount) return
    val entry = variantEntries.firstOrNull { it.name == targetVariantName } ?: return
    for (mi in meshDefaultMaterials.indices) {
      for (pi in meshDefaultMaterials[mi].indices) {
        val usesMat =
          meshDefaultMaterials[mi][pi] == materialIndex ||
            meshVariantMappings[mi][pi].any { it.material == materialIndex }
        val alreadyMapped = meshVariantMappings[mi][pi].any { entry.id in it.variants }
        if (!usesMat || alreadyMapped) continue
        val existing = meshVariantMappings[mi][pi].firstOrNull { it.material == materialIndex }
        if (existing != null) existing.variants.add(entry.id)
        else meshVariantMappings[mi][pi].add(VariantMapping(materialIndex, mutableListOf(entry.id)))
      }
    }
  }

  /**
   * Clones [originalMaterialIndex] into a new material instance for [variantName], returning the
   * new material index or `null` if invalid or if every matching primitive already maps [variantName].
   */
  fun createMaterialInstanceForVariant(
    originalMaterialIndex: Int,
    newMaterialName: String,
    variantName: String,
    activateVariant: Boolean = true,
  ): Int? {
    if (originalMaterialIndex !in 0 until totalMaterialCount || variantName.isEmpty()) return null
    var createdIndex: Int? = null
    for (mi in meshDefaultMaterials.indices) {
      for (pi in meshDefaultMaterials[mi].indices) {
        val usesOrig =
          meshDefaultMaterials[mi][pi] == originalMaterialIndex ||
            meshVariantMappings[mi][pi].any { it.material == originalMaterialIndex }
        if (!usesOrig) continue
        val existingEntry = variantEntries.firstOrNull { it.name == variantName }
        if (existingEntry != null && meshVariantMappings[mi][pi].any { existingEntry.id in it.variants }) {
          continue
        }
        if (!hasVariant(variantName)) createVariant(variantName)
        val entry = variantEntries.firstOrNull { it.name == variantName } ?: continue
        val newIdx =
          createdIndex
            ?: run {
              val cloned =
                if (originalMaterialIndex < materialCount) {
                  ClonedMaterial(
                    name = newMaterialName,
                    baseColor = FloatArray(4) { baseColor[originalMaterialIndex * 4 + it].toFloat() },
                    emissive = FloatArray(3) { emissive[originalMaterialIndex * 3 + it].toFloat() },
                    emissiveBase =
                      FloatArray(3) { emissiveBase[originalMaterialIndex * 3 + it].toFloat() },
                    metallic = metallic[originalMaterialIndex].toFloat(),
                    roughness = roughness[originalMaterialIndex].toFloat(),
                    alphaCutoff = alphaCutoff[originalMaterialIndex].toFloat(),
                    alphaBlend = materialAlphaBlend[originalMaterialIndex],
                  )
                } else {
                  val src = clonedMaterials[originalMaterialIndex - materialCount]
                  ClonedMaterial(
                    name = newMaterialName,
                    baseColor = src.baseColor.copyOf(),
                    emissive = src.emissive.copyOf(),
                    emissiveBase = src.emissiveBase.copyOf(),
                    metallic = src.metallic,
                    roughness = src.roughness,
                    alphaCutoff = src.alphaCutoff,
                    alphaBlend = src.alphaBlend,
                  )
                }
              clonedMaterials.add(cloned)
              val clonedSlots =
                materialTextureSlots.getOrNull(originalMaterialIndex)?.copy() ?: MaterialTextureSlots()
              materialTextureSlots.add(clonedSlots)
              val clonedExts =
                materialExtensions.getOrNull(originalMaterialIndex) ?: MaterialExtensionsState()
              materialExtensions.add(clonedExts)
              (materialCount + clonedMaterials.size - 1).also { newIdx ->
                deferredRecipes[originalMaterialIndex]?.let { deferredRecipes[newIdx] = it }
                materializedProcedural[originalMaterialIndex]?.let {
                  materializedProcedural[newIdx] = it
                }
                createdIndex = newIdx
              }
            }
        meshVariantMappings[mi][pi].add(VariantMapping(newIdx, mutableListOf(entry.id)))
      }
    }
    if (activateVariant && createdIndex != null) selectVariant(variantName)
    return createdIndex
  }

  /** Returns `true` if [materialIndex] participates in [variantName]. */
  fun materialHasVariant(materialIndex: Int, variantName: String): Boolean {
    if (materialIndex !in 0 until totalMaterialCount) return false
    val entry = variantEntries.firstOrNull { it.name == variantName } ?: return false
    for (primMaps in meshVariantMappings) {
      for (maps in primMaps) {
        if (maps.any { it.material == materialIndex && entry.id in it.variants }) return true
      }
    }
    return false
  }

  /** Returns `true` if [materialIndex] is currently active on at least one mesh primitive. */
  fun materialIsActive(materialIndex: Int): Boolean {
    if (materialIndex !in 0 until totalMaterialCount) return false
    return meshActiveMaterials.any { prims -> prims.any { it == materialIndex } }
  }

  /** Returns the name of [materialIndex], or `null` when out of range. */
  fun materialName(materialIndex: Int): String? =
    when {
      materialIndex in 0 until materialCount -> materialNames[materialIndex]
      materialIndex in materialCount until totalMaterialCount ->
        clonedMaterials[materialIndex - materialCount].name
      else -> null
    }

  /** Updates the name of [materialIndex]. */
  fun setMaterialName(materialIndex: Int, name: String) {
    when {
      materialIndex in 0 until materialCount -> materialNames[materialIndex] = name
      materialIndex in materialCount until totalMaterialCount ->
        clonedMaterials[materialIndex - materialCount].name = name
    }
  }

  /** Returns the texture slots for [materialIndex], or `null` when out of range. */
  fun materialTextureSlots(materialIndex: Int): MaterialTextureSlots? =
    materialTextureSlots.getOrNull(materialIndex)

  /**
   * Resolves the active `MOZ_lightmap` entry for [materialIndex] under [mood]
   * (`extras.xr.lightMapMoods[mood] ?? baseLightMap`).
   */
  fun activeLightMap(materialIndex: Int, mood: String? = null): LightMapMoodEntry? =
    materialTextureSlots.getOrNull(materialIndex)?.activeLightMap(mood)

  /**
   * Resolves the active `MOZ_lightmap` entry modulated by continuous solar [daylight] state
   * (`sky-ambient` / `electric` / `combined` + `lightMapIntensityScale`).
   */
  fun effectiveLightMap(
    materialIndex: Int,
    mood: String? = null,
    daylight: DaylightState? = null,
    lampsMode: DaylightLampsMode = DaylightLampsMode.AUTO,
  ): LightMapMoodEntry? =
    materialTextureSlots.getOrNull(materialIndex)?.effectiveLightMap(mood, daylight, lampsMode)

  /**
   * Resolves the optional additive `extras.xr.lightMapElectric` entry for [materialIndex]
   * modulated with [LightMapRole.ELECTRIC] under [daylight].
   */
  fun effectiveElectricLightMap(
    materialIndex: Int,
    daylight: DaylightState? = null,
    lampsMode: DaylightLampsMode = DaylightLampsMode.AUTO,
  ): LightMapMoodEntry? =
    materialTextureSlots.getOrNull(materialIndex)?.effectiveElectricLightMap(daylight, lampsMode)

  /**
   * Selects up to [maxLocalShadowLights] authored local shadow lights (`point` / `spot`) nearest
   * to `(camX, camY, camZ)` with 1.25x hysteresis. Never counts directional or non-shadow lights.
   */
  fun activeLocalShadowLightIndices(camX: Double, camY: Double, camZ: Double): List<Int> {
    if (authoredLocalShadowLights.isEmpty()) {
      activeLocalShadowLightIds.clear()
      return emptyList()
    }
    val candidates =
      authoredLocalShadowLights.mapNotNull { entry ->
        if (!isEffectivelyVisible(entry.nodeIndex) || !entry.intensity.isFinite() || entry.intensity <= 0.0) {
          return@mapNotNull null
        }
        val wp = nodeWorldPosition(entry.nodeIndex) ?: return@mapNotNull null
        LocalShadowLightCandidate(
          id = entry.id,
          x = wp[0].toDouble(),
          y = wp[1].toDouble(),
          z = wp[2].toDouble(),
          intensity = entry.intensity,
          range = entry.range,
          isCurrentlyActive = activeLocalShadowLightIds.contains(entry.id),
        )
      }
    val selected =
      RenderScalePolicy.selectNearestLocalShadowLights(
        candidates = candidates,
        camX = camX,
        camY = camY,
        camZ = camZ,
        maxCount = _maxLocalShadowLights,
      )
    activeLocalShadowLightIds.clear()
    activeLocalShadowLightIds.addAll(selected)
    return selected
  }

  /** Returns validated deferred procedural preset recipes keyed by material index. */
  fun deferredProceduralRecipes(): Map<Int, DeferredProceduralRecipe> =
    LinkedHashMap(deferredRecipes)

  /** Returns synthesized RGBA8 procedural maps for [materialIndex], or `null` if not materialized. */
  fun materializedProceduralMaps(materialIndex: Int): DeferredProceduralMaps? =
    materializedProcedural[materialIndex]

  /**
   * Materializes all pending deferred procedural preset recipes via [synthesizer] (e.g. backed by
   * `ThreeLiveKernels` `material_preset`), deduplicating synthesis by canonical
   * [DeferredProceduralRecipe.memoKey] up to [DeferredProceduralRecipe.MAX_DEFERRED_RECIPES],
   * restoring original pre-fallback PBR factors, and sharing the packed ORM [TextureState] across
   * [TextureSlot.METALLIC_ROUGHNESS] and [TextureSlot.OCCLUSION] (`orm.R`).
   * Returns the number of materials newly materialized.
   */
  fun materializeDeferredProceduralTextures(synthesizer: ProceduralPresetSynthesizer): Int {
    if (deferredRecipes.isEmpty()) return 0
    val cache = HashMap<String, DeferredProceduralMaps>()
    var synthBytes = 0L
    for ((idx, maps) in materializedProcedural) {
      val rec = deferredRecipes[idx]
      if (rec != null && !cache.containsKey(rec.memoKey)) {
        cache[rec.memoKey] = maps
        synthBytes += maps.size.toLong() * maps.size.toLong() * 12L
      }
    }
    var hydrated = 0
    for (matIdx in deferredRecipes.keys.sorted()) {
      if (matIdx !in 0 until totalMaterialCount || matIdx !in materialTextureSlots.indices) continue
      if (materializedProcedural.containsKey(matIdx)) continue
      val recipe = deferredRecipes[matIdx] ?: continue
      val slotBox = materialTextureSlots[matIdx]
      val wantBase = "map" in recipe.slots && slotBox.texture(TextureSlot.BASE_COLOR) == null
      val wantNorm = "normalMap" in recipe.slots && slotBox.texture(TextureSlot.NORMAL) == null
      val wantMr =
        ("roughnessMap" in recipe.slots || "metalnessMap" in recipe.slots) &&
          slotBox.texture(TextureSlot.METALLIC_ROUGHNESS) == null
      val wantOcc =
        recipe.expectsOcclusionSlot && slotBox.texture(TextureSlot.OCCLUSION) == null
      if (!(wantBase || wantNorm || wantMr || wantOcc)) continue

      val maps =
        cache[recipe.memoKey]
          ?: run {
            val needBytes = recipe.size.toLong() * recipe.size.toLong() * 12L
            if (
              cache.size >= DeferredProceduralRecipe.MAX_DEFERRED_RECIPES ||
                synthBytes + needBytes > DeferredProceduralRecipe.MAX_DEFERRED_SYNTH_BYTES
            ) {
              return@run null
            }
            val produced = synthesizer.synthesize(recipe) ?: return@run null
            if (produced.size != recipe.size || !produced.isValid) return@run null
            cache[recipe.memoKey] = produced
            synthBytes += needBytes
            produced
          }
          ?: continue

      val sampler =
        SamplerState(
            name = "${recipe.preset}_sampler",
            minFilter = 9987,
            magFilter = 9729,
            wrapS = 10497,
            wrapT = 10497,
            maxAnisotropy = textureAnisotropy,
          )
          .withRotation(recipe.rotation)
          .withScale(recipe.repeat[0], recipe.repeat[1])
          .withOffset(recipe.offset[0], recipe.offset[1])

      fun makeState(role: String): TextureState {
        val uri = "procedural://${recipe.memoKey}/$role"
        return TextureState(
          name = "${recipe.preset}_$role",
          sampler = sampler,
          source = ImageState(name = uri, uri = uri, bufferView = null, mimeType = "image/x-rgba8"),
        )
      }

      if (wantBase) {
        slotBox.setTexture(TextureSlot.BASE_COLOR, makeState("albedo"))
        val r = recipe.baseTint[0].coerceIn(0.0, 1.0)
        val g = recipe.baseTint[1].coerceIn(0.0, 1.0)
        val b = recipe.baseTint[2].coerceIn(0.0, 1.0)
        if (matIdx < materialCount) {
          baseColor[matIdx * 4] = r
          baseColor[matIdx * 4 + 1] = g
          baseColor[matIdx * 4 + 2] = b
        } else {
          val cm = clonedMaterials[matIdx - materialCount]
          cm.baseColor[0] = r.toFloat()
          cm.baseColor[1] = g.toFloat()
          cm.baseColor[2] = b.toFloat()
        }
      }
      if (wantNorm) {
        slotBox.setTexture(TextureSlot.NORMAL, makeState("normal"))
      }
      if (wantMr || wantOcc) {
        // Share the exact same packed ORM texture across METALLIC_ROUGHNESS and OCCLUSION (`orm.R`).
        val ormState = makeState("orm")
        if (wantMr) {
          slotBox.setTexture(TextureSlot.METALLIC_ROUGHNESS, ormState)
          if ("roughnessMap" in recipe.slots) {
            val ro = recipe.baseRoughness.coerceIn(0.0, 1.0)
            if (matIdx < materialCount) {
              roughness[matIdx] = ro
            } else {
              clonedMaterials[matIdx - materialCount].roughness = ro.toFloat()
            }
          }
          if ("metalnessMap" in recipe.slots) {
            val me = recipe.baseMetalness.coerceIn(0.0, 1.0)
            if (matIdx < materialCount) {
              metallic[matIdx] = me
            } else {
              clonedMaterials[matIdx - materialCount].metallic = me.toFloat()
            }
          }
        }
        if (wantOcc) {
          slotBox.setTexture(TextureSlot.OCCLUSION, ormState)
        }
      }
      materializedProcedural[matIdx] = maps
      if (matIdx < materialCount) dirtyMaterial[matIdx] = true
      hydrated++
    }
    return hydrated
  }

  /** Assigns or clears a texture binding on [materialIndex] for [slot]. */
  fun setMaterialTexture(materialIndex: Int, slot: TextureSlot, texture: TextureState?) {
    materialTextureSlots.getOrNull(materialIndex)?.setTexture(slot, texture)
  }

  /** Active default anisotropic texture filtering cap (parity with `<three-live texture-anisotropy>`). */
  var textureAnisotropy: Int = RenderScalePolicy.DEFAULT_TEXTURE_ANISOTROPY
    private set

  /** Updates the anisotropic texture filtering cap (`[1, 16]`) on all loaded material samplers. */
  fun setTextureAnisotropy(value: Int) {
    val clamped = RenderScalePolicy.clampTextureAnisotropy(value)
    textureAnisotropyOverride = clamped
    applyEffectiveTextureAnisotropy(clamped)
  }

  /** Clears any explicit [textureAnisotropy] override so [qualityPreset] controls it. */
  fun clearTextureAnisotropyOverride() {
    textureAnisotropyOverride = null
    applyEffectiveTextureAnisotropy(
      getQualityPresetConfig().textureAnisotropy ?: RenderScalePolicy.DEFAULT_TEXTURE_ANISOTROPY,
    )
  }

  private fun applyEffectiveTextureAnisotropy(value: Int) {
    val clamped = RenderScalePolicy.clampTextureAnisotropy(value)
    textureAnisotropy = clamped
    for (slots in materialTextureSlots) {
      for (slot in TextureSlot.values()) {
        val current = slots.texture(slot) ?: continue
        slots.setTexture(slot, current.copy(sampler = current.sampler.withMaxAnisotropy(clamped)))
      }
    }
  }

  /** Updates the sampler of a bound texture on [materialIndex] for [slot]. */
  fun updateMaterialSampler(
    materialIndex: Int,
    slot: TextureSlot,
    update: (SamplerState) -> SamplerState,
  ) {
    val slots = materialTextureSlots.getOrNull(materialIndex) ?: return
    val current = slots.texture(slot) ?: return
    slots.setTexture(slot, current.copy(sampler = update(current.sampler)))
  }

  /**
   * Updates the RGB `emissiveFactor` of [materialIndex] (the raw factor; the material's
   * `emissiveStrength` still applies) and notifies [listener].
   */
  fun setMaterialEmissiveFactor(materialIndex: Int, r: Float, g: Float, b: Float) {
    if (!r.isFinite() || !g.isFinite() || !b.isFinite()) return
    when {
      materialIndex in 0 until materialCount -> {
        val rd = r.toDouble()
        val gd = g.toDouble()
        val bd = b.toDouble()
        val s = emissiveStrength[materialIndex]
        if (
          emissiveBase[materialIndex * 3] == rd &&
            emissiveBase[materialIndex * 3 + 1] == gd &&
            emissiveBase[materialIndex * 3 + 2] == bd &&
            emissive[materialIndex * 3] == rd * s &&
            emissive[materialIndex * 3 + 1] == gd * s &&
            emissive[materialIndex * 3 + 2] == bd * s
        ) {
          return
        }
        emissiveBase[materialIndex * 3] = rd
        emissiveBase[materialIndex * 3 + 1] = gd
        emissiveBase[materialIndex * 3 + 2] = bd
        emissive[materialIndex * 3] = rd * s
        emissive[materialIndex * 3 + 1] = gd * s
        emissive[materialIndex * 3 + 2] = bd * s
        dirtyMaterial[materialIndex] = true
        anyDirty = true
        flush()
      }
      materialIndex in materialCount until totalMaterialCount -> {
        val c = clonedMaterials[materialIndex - materialCount]
        val s = materialExtensions.getOrNull(materialIndex)?.emissiveStrength ?: 1f
        if (
          c.emissiveBase[0] == r &&
            c.emissiveBase[1] == g &&
            c.emissiveBase[2] == b &&
            c.emissive[0] == r * s &&
            c.emissive[1] == g * s &&
            c.emissive[2] == b * s
        ) {
          return
        }
        c.emissiveBase[0] = r
        c.emissiveBase[1] = g
        c.emissiveBase[2] = b
        c.emissive[0] = r * s
        c.emissive[1] = g * s
        c.emissive[2] = b * s
        listener?.onMaterialChanged(
          materialIndex,
          c.baseColor.copyOf(),
          c.emissive.copyOf(),
          c.metallic,
          c.roughness,
        )
      }
    }
  }

  /** Returns the Khronos PBR Next material extension state for [materialIndex], or `null` if out of range. */
  fun materialExtensions(materialIndex: Int): MaterialExtensionsState? =
    materialExtensions.getOrNull(materialIndex)

  /** Mutates Khronos PBR Next material extension properties for [materialIndex] and notifies [listener]. */
  fun updateMaterialExtensions(
    materialIndex: Int,
    update: (MaterialExtensionsState) -> MaterialExtensionsState,
  ) {
    val cur = materialExtensions.getOrNull(materialIndex) ?: return
    val next = update(cur)
    if (next == cur) return
    materialExtensions[materialIndex] = next
    val strengthChanged = next.emissiveStrength != cur.emissiveStrength
    when {
      materialIndex in 0 until materialCount -> {
        if (strengthChanged) {
          // Single strength store: keep the effective emission = base x strength.
          val s = next.emissiveStrength.toDouble()
          emissiveStrength[materialIndex] = s
          for (k in 0 until 3) {
            emissive[materialIndex * 3 + k] = emissiveBase[materialIndex * 3 + k] * s
          }
        }
        materialClearcoat[materialIndex] = next.clearcoatFactor
        materialClearcoatRoughness[materialIndex] = next.clearcoatRoughnessFactor
        dirtyMaterial[materialIndex] = true
        anyDirty = true
        flush()
      }
      materialIndex in materialCount until totalMaterialCount -> {
        val c = clonedMaterials[materialIndex - materialCount]
        if (strengthChanged) {
          for (k in 0 until 3) c.emissive[k] = c.emissiveBase[k] * next.emissiveStrength
        }
        listener?.onMaterialChanged(
          materialIndex,
          c.baseColor.copyOf(),
          c.emissive.copyOf(),
          c.metallic,
          c.roughness,
        )
      }
    }
  }

  fun setMaterialEmissiveStrength(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withEmissiveStrength(value) }

  fun setMaterialClearcoatFactor(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withClearcoatFactor(value) }

  fun setMaterialClearcoatRoughnessFactor(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withClearcoatRoughnessFactor(value) }

  fun setMaterialClearcoatNormalScale(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withClearcoatNormalScale(value) }

  fun setMaterialIor(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withIor(value) }

  fun setMaterialSheenColorFactor(materialIndex: Int, r: Float, g: Float, b: Float) =
    updateMaterialExtensions(materialIndex) { it.withSheenColorFactor(RgbColor(r, g, b)) }

  fun setMaterialSheenRoughnessFactor(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withSheenRoughnessFactor(value) }

  fun setMaterialTransmissionFactor(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withTransmissionFactor(value) }

  fun setMaterialThicknessFactor(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withThicknessFactor(value) }

  fun setMaterialAttenuationDistance(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withAttenuationDistance(value) }

  fun setMaterialAttenuationColor(materialIndex: Int, r: Float, g: Float, b: Float) =
    updateMaterialExtensions(materialIndex) { it.withAttenuationColor(RgbColor(r, g, b)) }

  fun setMaterialSpecularFactor(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withSpecularFactor(value) }

  fun setMaterialSpecularColorFactor(materialIndex: Int, r: Float, g: Float, b: Float) =
    updateMaterialExtensions(materialIndex) { it.withSpecularColorFactor(RgbColor(r, g, b)) }

  fun setMaterialIridescenceFactor(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withIridescenceFactor(value) }

  fun setMaterialIridescenceIor(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withIridescenceIor(value) }

  fun setMaterialIridescenceThicknessMinimum(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withIridescenceThicknessMinimum(value) }

  fun setMaterialIridescenceThicknessMaximum(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withIridescenceThicknessMaximum(value) }

  fun setMaterialAnisotropyStrength(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withAnisotropyStrength(value) }

  fun setMaterialAnisotropyRotation(materialIndex: Int, value: Float) =
    updateMaterialExtensions(materialIndex) { it.withAnisotropyRotation(value) }

  /**
   * Reads a whitelisted glTF pointer (same rules as the VM). Returns a [Double], [Boolean] or
   * [DoubleArray], or `null` when the pointer is rejected.
   */
  fun readPointer(pointer: String): Any? {
    evalCount = 0
    return parseTarget(pointer)?.let { readTarget(it) }
  }

  /** Returns a material's `alphaCutoff`, or `NaN`. */
  fun materialAlphaCutoff(materialIndex: Int): Float =
    when {
      materialIndex in 0 until materialCount -> alphaCutoff[materialIndex].toFloat()
      materialIndex in materialCount until totalMaterialCount ->
        clonedMaterials[materialIndex - materialCount].alphaCutoff
      else -> Float.NaN
    }

  /** Whether a lazy follower is currently catching up to its target. */
  fun isFollowing(nodeIndex: Int): Boolean = followStates.getOrNull(nodeIndex)?.following ?: false

  /** Returns the glTF name of [nodeIndex], or `null` when unnamed or out of range. */
  fun nodeName(nodeIndex: Int): String? = nodeNames.getOrNull(nodeIndex)

  /** Returns the index of the first node named [name], or `-1`. */
  fun nodeIndexOf(name: String): Int = nodeNames.indexOfFirst { it == name }

  /**
   * Resolves a `selected-meshes` attribute value (single literal mesh name or JSON array of names)
   * into the matching set of node indices in this session.
   */
  fun resolveSelectedNodeIndices(raw: String?): Set<Int> {
    val names = parseSelectedMeshes(raw)
    if (names.isEmpty()) return emptySet()
    val out = LinkedHashSet<Int>(names.size)
    for (name in names) {
      val idx = nodeIndexOf(name)
      if (idx >= 0) out.add(idx)
    }
    return out
  }

  /** Returns the parent node index of [nodeIndex], or `-1` when root or out of range. */
  fun nodeParentIndex(nodeIndex: Int): Int =
    if (nodeIndex in 0 until nodeCount) parent[nodeIndex] else -1

  /** Whether [nodeIndex] references a glTF mesh. */
  fun nodeHasMesh(nodeIndex: Int): Boolean =
    nodeIndex in 0 until nodeCount && nodeMesh[nodeIndex] >= 0

  /** Explicit `extras.layer` (or `extras.xr.layer`) declared on [nodeIndex], if any. */
  fun nodeExplicitLayer(nodeIndex: Int): String? = nodeExplicitLayers.getOrNull(nodeIndex)

  /** Bounded, sanitized selection detail for a picked node (matches Web `HitDetail.extras` + `instanceId`). */
  data class SelectionDetail(
    val nodeIndex: Int,
    val nodeName: String,
    val extrasJson: String? = null,
    val instanceId: Int? = null,
    val instanceTag: String? = null,
  )

  /** Camera projection mode (`PERSPECTIVE` or `ORTHOGRAPHIC`, Phase N10). */
  enum class CameraProjection {
    PERSPECTIVE,
    ORTHOGRAPHIC,
  }

  var cameraProjection: CameraProjection = CameraProjection.PERSPECTIVE
    private set
  var isLifecyclePaused: Boolean = false
    private set
  /** Optional `KHR_animation_pointer` / morph `weights` runtime player attached by [fromGlb]. */
  var pointerAnimPlayer: KhrAnimationPointerPlayer? = null
    internal set

  /**
   * When `true`, an external primary-animation transport (e.g. [ThreeLiveFilamentRenderer] via
   * [ThreeLiveRuntimeBinding]) owns `animationCurrentTime` and invokes [evaluatePointerAnimation]
   * explicitly so `KHR_animation_pointer` tracks stay paused/scrubbed/switched in lockstep.
   */
  var externalAnimationTransportControlled: Boolean = false

  /** Evaluates `KHR_animation_pointer` tracks for [clipIndex] at [timeSec] and flushes changes. */
  fun evaluatePointerAnimation(clipIndex: Int, timeSec: Double) {
    val t = if (timeSec.isFinite()) Math.max(0.0, timeSec) else 0.0
    animationCurrentTime = t
    val target: Any? = if (clipIndex >= 0) clipIndex else null
    if (pointerAnimPlayer?.apply(t, pointerAnimSink, nameOrIndex = target, loop = false) == true) {
      flush()
    }
  }

  private val pointerAnimSink =
    object : KhrAnimationPointerPlayer.Sink {
      override fun setNodeVisibility(nodeIndex: Int, visible: Boolean) {
        if (nodeIndex in 0 until nodeCount && this@XRLiveRuntimeSession.visible[nodeIndex] != visible) {
          this@XRLiveRuntimeSession.visible[nodeIndex] = visible
          dirtyVisibility[nodeIndex] = true
          anyDirty = true
        }
      }

      override fun setMaterialBaseColor(materialIndex: Int, rgba: FloatArray) {
        if (materialIndex !in 0 until materialCount || rgba.size < 4) return
        for (k in 0 until 4) baseColor[materialIndex * 4 + k] = clamp01(rgba[k].toDouble())
        markMaterial(materialIndex)
      }

      override fun setMaterialRoughness(materialIndex: Int, roughness: Float) {
        if (materialIndex !in 0 until materialCount) return
        this@XRLiveRuntimeSession.roughness[materialIndex] = clamp01(roughness.toDouble())
        markMaterial(materialIndex)
      }

      override fun setMaterialMetallic(materialIndex: Int, metallic: Float) {
        if (materialIndex !in 0 until materialCount) return
        this@XRLiveRuntimeSession.metallic[materialIndex] = clamp01(metallic.toDouble())
        markMaterial(materialIndex)
      }

      override fun setMaterialEmissive(materialIndex: Int, rgb: FloatArray) {
        if (materialIndex !in 0 until materialCount || rgb.size < 3) return
        val s = emissiveStrength[materialIndex]
        for (k in 0 until 3) {
          val b = Math.max(0.0, rgb[k].toDouble())
          emissiveBase[materialIndex * 3 + k] = b
          emissive[materialIndex * 3 + k] = b * s
        }
        markMaterial(materialIndex)
      }

      override fun setMaterialEmissiveStrength(materialIndex: Int, strength: Float) {
        if (materialIndex !in 0 until materialCount) return
        val s = Math.max(0.0, strength.toDouble())
        emissiveStrength[materialIndex] = s
        materialExtensions[materialIndex] =
          materialExtensions[materialIndex].withEmissiveStrength(s.toFloat())
        val baseIdx = materialIndex * 3
        for (k in 0 until 3) emissive[baseIdx + k] = emissiveBase[baseIdx + k] * s
        markMaterial(materialIndex)
      }

      override fun setMaterialTextureOffset(materialIndex: Int, u: Float, v: Float) {
        if (materialIndex in 0 until materialCount) {
          listener?.onTextureOffsetChanged(materialIndex, u, v)
        }
      }

      override fun setLightIntensity(lightIndex: Int, intensity: Float) {
        listener?.onLightChanged(lightIndex, null, intensity)
      }

      override fun setLightColor(lightIndex: Int, rgb: FloatArray) {
        listener?.onLightChanged(lightIndex, rgb, null)
      }

      override fun setNodeMorphWeights(nodeIndex: Int, weights: FloatArray) {
        if (nodeIndex in 0 until nodeCount) {
          listener?.onMorphWeightsChanged(nodeIndex, weights)
        }
      }
    }

  var animationCurrentTime: Double = 0.0
    private set
  var animationTimeScale: Double = 1.0
    private set

  /** Number of glTF animation clips declared in `animations[]`. */
  val animationCount: Int
    get() = animationNames.size

  /** Duration in seconds of glTF animation clip [index] (from sampler input accessor `max[0]`). */
  fun animationDurationAt(index: Int): Double =
    if (index in animationClipDurations.indices) animationClipDurations[index] else 0.0

  /** Returns `true` when the loaded `KHR_interactivity` graph contains an `event/onTick` node. */
  val hasOnTickInteractivity: Boolean
    get() = gnodes.any { it.op == "event/onTick" }

  /**
   * Returns `true` when glTF animation clip [index] is marked `extras.supersededByInteractivity`
   * and an active `KHR_interactivity` `event/onTick` graph supersedes it.
   */
  fun isAnimationSupersededByInteractivity(index: Int): Boolean =
    hasOnTickInteractivity &&
      index in animationSupersededFlags.indices &&
      animationSupersededFlags[index]

  /** First non-superseded animation clip index for default autoplay, or `null` if none. */
  val defaultAutoplayAnimationIndex: Int?
    get() = animationNames.indices.firstOrNull { !isAnimationSupersededByInteractivity(it) }

  /** Switches between perspective and orthographic camera projection. */
  fun setCameraProjection(projection: CameraProjection) {
    cameraProjection = projection
  }

  /** Computes orthographic frustum half-height matching perspective framing at [distance] & [fovDeg]. */
  fun orthographicHalfHeight(distance: Double, fovDeg: Double = 45.0): Double {
    val d = if (distance.isFinite()) Math.max(0.01, distance) else 1.0
    val fov = if (fovDeg.isFinite()) Math.min(150.0, Math.max(5.0, fovDeg)) else 45.0
    return Math.max(0.05, d * Math.tan((fov * Math.PI) / 360.0))
  }

  /** Pauses or resumes runtime stepping for app background / offscreen lifecycle. */
  fun setLifecyclePaused(paused: Boolean) {
    isLifecyclePaused = paused
  }

  /** Configures the active animation clip duration in seconds (0 if none). */
  fun setAnimationDuration(seconds: Double) {
    animationDuration = if (seconds.isFinite() && seconds >= 0.0) seconds else 0.0
    if (animationDuration > 0.0 && animationCurrentTime > animationDuration) {
      animationCurrentTime = animationDuration
    }
  }

  /** Deterministically scrubs the animation timeline to [timeSec] seconds. */
  fun setAnimationCurrentTime(timeSec: Double) {
    val t = if (timeSec.isFinite()) Math.max(0.0, timeSec) else 0.0
    animationCurrentTime = if (animationDuration > 0.0) Math.min(animationDuration, t) else t
    if (pointerAnimPlayer?.apply(animationCurrentTime, pointerAnimSink, loop = false) == true) {
      flush()
    }
  }

  /** Sets the animation playback speed multiplier (`[-10, 10]`, default `1`). */
  fun setAnimationTimeScale(scale: Double) {
    animationTimeScale = if (scale.isFinite()) Math.min(10.0, Math.max(-10.0, scale)) else 1.0
  }

  /** Returns sanitized, bounded `extras` map for [nodeIndex], or `null` if absent. */
  fun nodeExtras(nodeIndex: Int): Map<String, Any?>? {
    val json = nodeSanitizedExtrasJson.getOrNull(nodeIndex) ?: return null
    return MiniJson.parseObjectOrNull(json)
  }

  /** Returns structured selection detail (including bounded `extrasJson` and optional [instanceId]) for [nodeIndex]. */
  @JvmOverloads
  fun selectionDetail(nodeIndex: Int, instanceId: Int? = null): SelectionDetail? {
    if (nodeIndex !in 0 until nodeCount) return null
    val name = nodeNames[nodeIndex] ?: "node_$nodeIndex"
    val validInstanceId = if (instanceId != null && instanceId >= 0) instanceId else null
    var tag: String? = null
    if (validInstanceId != null) {
      val arr = nodeInstanceIds.getOrNull(nodeIndex)
      val rawTag = arr?.getOrNull(validInstanceId)
      if (!rawTag.isNullOrEmpty()) tag = rawTag
    }
    return SelectionDetail(
      nodeIndex = nodeIndex,
      nodeName = name,
      extrasJson = nodeSanitizedExtrasJson[nodeIndex],
      instanceId = validInstanceId,
      instanceTag = tag,
    )
  }

  private fun sanitizeSelectionExtrasJson(raw: Map<String, Any?>?): String? {
    if (raw == null || raw.isEmpty()) return null
    val forbidden = setOf("__proto__", "constructor", "prototype")
    var budget = 64
    fun clone(value: Any?, depth: Int): Any? {
      if (budget <= 0 || depth > 6) return null
      return when (value) {
        null -> {
          budget--
          null
        }
        is Boolean -> {
          budget--
          value
        }
        is Number -> {
          budget--
          val d = value.toDouble()
          if (d.isFinite()) value else null
        }
        is String -> {
          budget--
          if (value.length > 512) value.substring(0, 512) else value
        }
        is List<*> -> {
          budget--
          val out = ArrayList<Any?>()
          for (item in value) {
            if (budget <= 0 || out.size >= 32) break
            out.add(clone(item, depth + 1))
          }
          out
        }
        is Map<*, *> -> {
          budget--
          val out = LinkedHashMap<String, Any?>()
          for (key in value.keys.mapNotNull { it as? String }.sorted()) {
            if (budget <= 0) break
            if (key in forbidden || key.startsWith("__tl") || key.length > 128) continue
            out[key] = clone(value[key], depth + 1)
          }
          if (out.isEmpty()) null else out
        }
        else -> null
      }
    }
    @Suppress("UNCHECKED_CAST")
    val cleaned = clone(raw, 0) as? Map<String, Any?> ?: return null
    if (cleaned.isEmpty()) return null
    val json = MiniJson.stringify(cleaned)
    if (json.toByteArray(Charsets.UTF_8).size > 4096) {
      return "{\"_bytes\":${json.toByteArray(Charsets.UTF_8).size},\"_truncated\":true}"
    }
    return json
  }

  /** Local visibility flag of [nodeIndex]. */
  fun isNodeVisible(nodeIndex: Int): Boolean =
    nodeIndex in 0 until nodeCount && visible[nodeIndex]

  /** Number of active tweens (diagnostics). */
  val activeTweenCount: Int
    get() = tweens.size

  /** Number of pending delays (diagnostics). */
  val activeDelayCount: Int
    get() = delays.size

  /** Returns a graph variable by declaration index or id (tests / diagnostics). */
  internal fun variableValue(key: Any): Any? = cloneVal(getVar(normKey(key)))

  // =============================================================================================
  // Graph compilation
  // =============================================================================================

  private class Flow(val node: Int, val socket: String?)

  private class ValueIn(
    val isLink: Boolean,
    val node: Int,
    val socket: String,
    val hasLiteral: Boolean,
    val literal: Any?,
  )

  private class GNode(
    val op: String,
    val config: Map<String, Any?>,
    val values: Map<String, ValueIn>,
    val flows: Map<String, Flow>,
    /** Flow keys sorted as `flow/sequence` visits them. */
    val sequenceKeys: List<String>,
    /** Flow keys sorted lexicographically, as `flow/multiGate` visits them. */
    val gateKeys: List<String>,
    val isEventLike: Boolean,
    /** Pointer configuration without `{param}` templates, pre-validated; `null` if templated. */
    val staticPointer: String?,
  )

  private fun compileNode(raw: Map<String, Any?>?, decls: List<Any?>): GNode {
    if (raw == null) return EMPTY_NODE
    var op = raw["op"] as? String ?: ""
    if (op.isEmpty()) {
      val d = intIndex(raw["declaration"])
      op = (MiniJson.asMap(decls.getOrNull(d))?.get("op") as? String) ?: ""
    }
    val config = MiniJson.asMap(raw["configuration"]) ?: emptyMap()
    val values = LinkedHashMap<String, ValueIn>()
    for ((k, b) in MiniJson.asMap(raw["values"]) ?: emptyMap()) {
      if (values.size >= MAX_SOCKETS_PER_NODE) break
      if (k in FORBIDDEN_SEGMENTS || b == null) continue
      val bm = MiniJson.asMap(b)
      values[k] =
        when {
          bm == null -> ValueIn(false, -1, "value", true, toVm(b))
          bm["node"] is Double ->
            ValueIn(true, intIndex(bm["node"]), (bm["socket"] as? String) ?: "value", false, null)
          bm.containsKey("value") -> ValueIn(false, -1, "value", true, toVm(bm["value"]))
          else -> ValueIn(false, -1, "value", false, null)
        }
    }
    val flows = LinkedHashMap<String, Flow>()
    for ((k, f) in MiniJson.asMap(raw["flows"]) ?: emptyMap()) {
      if (flows.size >= MAX_SOCKETS_PER_NODE) break
      if (k in FORBIDDEN_SEGMENTS) continue
      val fm = MiniJson.asMap(f) ?: continue
      if (fm["node"] !is Double) continue
      flows[k] = Flow(intIndex(fm["node"]), fm["socket"] as? String)
    }
    val seq =
      flows.keys.sortedWith { a, b ->
        val d = jsNumber(a) - jsNumber(b)
        if (d != 0.0 && !d.isNaN()) (if (d < 0) -1 else 1) else a.compareTo(b)
      }
    val isEventLike =
      op.startsWith("event/") ||
        op.startsWith("pointer/on") ||
        op.startsWith("scene/on") ||
        op.startsWith("flow/")
    val ptr = readCfgRaw(config, "pointer") as? String
    val staticPtr =
      if (ptr != null && !ptr.contains('{') && parseSafePointer(ptr) != null) ptr else null
    return GNode(op, config, values, flows, seq, flows.keys.sorted(), isEventLike, staticPtr)
  }

  // =============================================================================================
  // Value helpers (JavaScript semantics of the web VM)
  // =============================================================================================

  private fun readCfg(n: GNode, k: String): Any? = toVm(readCfgRaw(n.config, k))

  private fun cloneVal(v: Any?): Any? = if (v is DoubleArray) v.copyOf() else v

  private fun num(v: Any?, fb: Double = 0.0): Double {
    val d = jsNumber(v)
    return if (d.isFinite()) d else fb
  }

  private fun bool(v: Any?): Boolean =
    when (v) {
      null -> false
      is Boolean -> v
      is Double -> v != 0.0 && !v.isNaN()
      is String -> v.isNotEmpty() && v != "false"
      else -> true
    }

  private fun valEq(a: Any?, b: Any?): Boolean {
    if (a is DoubleArray && b is DoubleArray) {
      if (a.size != b.size) return false
      for (i in a.indices) if (!(Math.abs(a[i] - b[i]) <= 1e-6)) return false
      return true
    }
    if (a is Double && b is Double) return a == b
    if (a == null && b == null) return true
    if (a is Boolean && b is Boolean) return a == b
    if (a is String && b is String) return a == b
    return false
  }

  private fun applyBin(a: Any?, b: Any?, fn: (Double, Double) -> Double): Any? =
    when {
      a is DoubleArray && b is DoubleArray ->
        DoubleArray(Math.min(a.size, b.size)) { fn(numD(a[it]), numD(b[it])) }
      a is DoubleArray -> {
        val y = num(b)
        DoubleArray(a.size) { fn(numD(a[it]), y) }
      }
      b is DoubleArray -> {
        val x = num(a)
        DoubleArray(b.size) { fn(x, numD(b[it])) }
      }
      else -> fn(num(a), num(b))
    }

  private fun applyUn(a: Any?, fn: (Double) -> Double): Any? =
    if (a is DoubleArray) DoubleArray(a.size) { fn(numD(a[it])) } else fn(num(a))

  private fun lerpVal(a: Any?, b: Any?, t: Double, isQuat: Boolean): Any? {
    if (a is Double && b is Double) return a + (b - a) * t
    if (a is DoubleArray && b is DoubleArray) {
      val out =
        DoubleArray(if (isQuat && a.size == 4 && b.size == 4) 4 else Math.min(a.size, b.size))
      lerpInto(out, a, b, t, isQuat)
      return out
    }
    return if (t >= 0.5) b else a
  }

  /** Lerps / slerps arrays [a] -> [b] into [out] (sized by [lerpVal]). */
  private fun lerpInto(
    out: DoubleArray,
    a: DoubleArray,
    b: DoubleArray,
    t: Double,
    isQuat: Boolean,
  ) {
    if (isQuat && a.size == 4 && b.size == 4) {
      normQuat(a, q4b)
      normQuat(b, q4c)
      XRSpatialMath.quatSlerp(out, q4b, q4c, t)
      return
    }
    for (i in out.indices) out[i] = a[i] + (b[i] - a[i]) * t
  }

  private fun normQuat(q: DoubleArray, out: DoubleArray) {
    out[0] = numD(q[0])
    out[1] = numD(q[1])
    out[2] = numD(q[2])
    out[3] = if (q[3].isFinite()) q[3] else 1.0
    normalizeQuatInto(out)
  }

  private fun resolveEventId(ev: Any?): String =
    when (ev) {
      is Double -> {
        val i = intIndex(ev)
        events.getOrNull(i) ?: MiniJson.formatNumber(ev)
      }
      is String ->
        if (ev.isNotEmpty() && ev.all { it in '0'..'9' }) {
          events.getOrNull(ev.toIntOrNull() ?: -1) ?: ev
        } else {
          ev
        }
      else -> ""
    }

  // =============================================================================================
  // Variables
  // =============================================================================================

  private fun normKey(key: Any?): Any? =
    when (key) {
      is Double -> if (key == Math.rint(key) && Math.abs(key) < 1e9) key.toInt() else key
      is Number -> key.toInt()
      else -> key
    }

  private fun getVar(key: Any?): Any? =
    when (key) {
      is Int -> if (key in varValues.indices) varValues[key] else extraVars[key]
      is String -> varIds[key]?.let { varValues[it] } ?: extraVars[key]
      is Double -> extraVars[key]
      else -> null
    }

  private fun setVar(rawKey: Any?, value: Any?) {
    val key = normKey(rawKey)
    val c = cloneVal(value)
    when (key) {
      is Int -> if (key in varValues.indices) varValues[key] = c else putExtra(key, c)
      is String -> {
        if (key in FORBIDDEN_SEGMENTS) return
        val idx = varIds[key]
        if (idx != null) varValues[idx] = c else putExtra(key, c)
      }
      is Double -> putExtra(key, c)
      else -> return
    }
  }

  private fun putExtra(key: Any, v: Any?) {
    if (!extraVars.containsKey(key) && extraVars.size >= MAX_VARIABLES) return
    extraVars[key] = v
  }

  // =============================================================================================
  // Pointers
  // =============================================================================================

  /** Parsed whitelisted pointer target. */
  private class Target(val kind: Int, val index: Int)

  private fun parseTarget(pointer: String): Target? {
    val s = parseSafePointer(pointer) ?: return null
    if (s.size < 3) return null
    if (s[0] == "nodes") {
      val idx = parseIdx(s[1], nodeCount)
      if (idx < 0) return null
      val kind =
        when {
          s.size == 3 && s[2] == "translation" -> K_T
          s.size == 3 && s[2] == "rotation" -> K_R
          s.size == 3 && s[2] == "scale" -> K_S
          s.size == 3 && s[2] == "visible" -> K_VIS
          s.size == 5 &&
            s[2] == "extensions" &&
            s[3] == "KHR_node_visibility" &&
            s[4] == "visible" -> K_VIS
          else -> return null
        }
      return Target(kind, idx)
    }
    if (s[0] == "materials") {
      val idx = parseIdx(s[1], materialCount)
      if (idx < 0) return null
      val kind =
        when {
          s.size == 4 && s[2] == "pbrMetallicRoughness" && s[3] == "baseColorFactor" -> K_BASE
          s.size == 4 && s[2] == "pbrMetallicRoughness" && s[3] == "metallicFactor" -> K_MET
          s.size == 4 && s[2] == "pbrMetallicRoughness" && s[3] == "roughnessFactor" -> K_ROUGH
          s.size == 3 && s[2] == "emissiveFactor" -> K_EMIS
          s.size == 5 &&
            s[2] == "extensions" &&
            s[3] == "KHR_materials_emissive_strength" &&
            s[4] == "emissiveStrength" -> K_EMIS_STR
          s.size == 3 && s[2] == "alphaCutoff" -> K_ALPHA
          else -> return null
        }
      return Target(kind, idx)
    }
    return null
  }

  private fun readTarget(t: Target): Any? {
    val i = t.index
    return when (t.kind) {
      K_T -> DoubleArray(3) { translation[i * 3 + it] }
      K_R -> DoubleArray(4) { rotation[i * 4 + it] }
      K_S -> DoubleArray(3) { scale[i * 3 + it] }
      K_VIS -> visible[i]
      K_BASE -> DoubleArray(4) { baseColor[i * 4 + it] }
      K_MET -> metallic[i]
      K_ROUGH -> roughness[i]
      K_EMIS -> DoubleArray(3) { emissiveBase[i * 3 + it] }
      K_EMIS_STR -> emissiveStrength[i]
      K_ALPHA -> alphaCutoff[i]
      else -> null
    }
  }

  private fun writeTarget(t: Target, value: Any?): Boolean {
    val i = t.index
    when (t.kind) {
      K_T,
      K_S -> {
        if (value !is DoubleArray || value.size < 3) return false
        val arr = if (t.kind == K_T) translation else scale
        val def = if (t.kind == K_T) 0.0 else 1.0
        for (k in 0 until 3) arr[i * 3 + k] = if (value[k].isFinite()) value[k] else def
        markTransform(i)
        return true
      }
      K_R -> {
        if (value !is DoubleArray || value.size < 4) return false
        for (k in 0 until 4) q4a[k] =
          if (value[k].isFinite()) value[k] else if (k == 3) 1.0 else 0.0
        normalizeQuatInto(q4a)
        for (k in 0 until 4) rotation[i * 4 + k] = q4a[k]
        markTransform(i)
        return true
      }
      K_VIS -> {
        val v = bool(value)
        if (visible[i] != v) {
          visible[i] = v
          dirtyVisibility[i] = true
          anyDirty = true
        }
        return true
      }
      K_BASE -> {
        if (value !is DoubleArray || value.size < 3) return false
        for (k in 0 until 3) baseColor[i * 4 + k] = clamp01(numD(value[k], 1.0))
        if (value.size >= 4) baseColor[i * 4 + 3] = clamp01(numD(value[3], 1.0))
        markMaterial(i)
        return true
      }
      K_MET,
      K_ROUGH -> {
        val isM = t.kind == K_MET
        val v = clamp01(num(value, if (isM) 0.0 else 0.5))
        if (isM) metallic[i] = v else roughness[i] = v
        markMaterial(i)
        return true
      }
      K_EMIS -> {
        if (value !is DoubleArray || value.size < 3) return false
        val s = emissiveStrength[i]
        for (k in 0 until 3) {
          val b = Math.max(0.0, numD(value[k]))
          emissiveBase[i * 3 + k] = b
          emissive[i * 3 + k] = b * s
        }
        markMaterial(i)
        return true
      }
      K_EMIS_STR -> {
        val s = Math.max(0.0, num(value, 1.0))
        emissiveStrength[i] = s
        materialExtensions[i] = materialExtensions[i].withEmissiveStrength(s.toFloat())
        for (k in 0 until 3) emissive[i * 3 + k] = emissiveBase[i * 3 + k] * s
        markMaterial(i)
        return true
      }
      K_ALPHA -> {
        alphaCutoff[i] = clamp01(num(value, 0.5))
        markMaterial(i)
        return true
      }
    }
    return false
  }

  private fun markTransform(i: Int) {
    dirtyTransform[i] = true
    anyDirty = true
  }

  private fun markMaterial(i: Int) {
    dirtyMaterial[i] = true
    anyDirty = true
  }

  private fun resolvePtr(nodeIdx: Int, node: GNode): String? {
    node.staticPointer?.let {
      return it
    }
    val raw = readCfgRaw(node.config, "pointer") as? String ?: return null
    if (!raw.startsWith("/")) return null
    val sub =
      TEMPLATE.replace(raw) { m ->
        val param = m.groupValues[1]
        val v = readIn(nodeIdx, param, null) ?: readCfg(node, param)
        val d = jsNumber(v)
        val i = if (d.isFinite()) (if (d < 0) Math.ceil(d) else Math.floor(d)) else Double.NaN
        if (!i.isNaN() && i >= 0 && i <= MAX_SAFE_INTEGER) i.toLong().toString() else "-1"
      }
    return if (parseSafePointer(sub) != null) sub else null
  }

  // =============================================================================================
  // Evaluation
  // =============================================================================================

  private fun readIn(nodeIdx: Int, sock: String, fb: Any?): Any? {
    val b = gnodes.getOrNull(nodeIdx)?.values?.get(sock) ?: return fb
    if (b.isLink) return evalSocket(b.node, b.socket)
    return if (b.hasLiteral) cloneVal(b.literal) ?: fb else fb
  }

  /**
   * Evaluates output [sock] of value node [nodeIdx] (memoized per flow-node execution). Hitting
   * [MAX_EVAL_DEPTH] / [MAX_EVALS_PER_INVOCATION] or a value cycle throws [EvalAbort], which aborts
   * the executing flow node instead of substituting defaults; cap failures are never memoized.
   */
  private fun evalSocket(nodeIdx: Int, sock: String): Any? {
    if (nodeIdx !in gnodes.indices) return null
    val node = gnodes[nodeIdx]
    if (node.isEventLike) return cloneVal(outputs[nodeIdx]?.get(sock))
    val key = "$nodeIdx:$sock"
    if (memo.containsKey(key)) return cloneVal(memo[key])
    if (visited[nodeIdx]) throw EvalAbort("value cycle")
    if (evalDepth >= MAX_EVAL_DEPTH) throw EvalAbort("MAX_EVAL_DEPTH")
    if (++evalCount > MAX_EVALS_PER_INVOCATION) throw EvalAbort("MAX_EVALS_PER_INVOCATION")
    visited[nodeIdx] = true
    evalDepth++
    try {
      val result = evalOp(nodeIdx, node, sock)
      memo[key] = cloneVal(result)
      return result
    } finally {
      visited[nodeIdx] = false
      evalDepth--
    }
  }

  /** Thrown when a value evaluation hits a cap or a value cycle (aborts the flow node). */
  private class EvalAbort(val reason: String) : RuntimeException(reason, null, false, false)

  /** Number of flow nodes aborted because a value evaluation hit a cap or a value cycle. */
  val evalAbortCount: Int
    get() = evalAborts

  private fun evalOp(nodeIdx: Int, node: GNode, sock: String): Any? {
    val op = node.op
    fun inp(name: String, fb: Any? = 0.0): Any? = readIn(nodeIdx, name, fb)
    if (op == "variable/get") {
      val k = readCfg(node, "variable") ?: readCfg(node, "id")
      return if (k is Double || k is String) cloneVal(getVar(normKey(k))) else null
    }
    if (op == "pointer/get") {
      val p = resolvePtr(nodeIdx, node) ?: return null
      return parseTarget(p)?.let { readTarget(it) }
    }
    if (op.startsWith("math/")) {
      val m = op.substring(5)
      UNARY_MATH[m]?.let {
        return applyUn(inp("a"), it)
      }
      BINARY_MATH[m]?.let {
        val dB =
          if (m == "mul" || m == "div" || m == "rem" || m == "mod" || m == "pow") 1.0 else 0.0
        return applyBin(inp("a", if (m == "mul") 1.0 else 0.0), inp("b", dB), it)
      }
      return when (m) {
        "pi" -> Math.PI
        "e" -> Math.E
        "random" -> Math.random()
        "clamp" ->
          applyBin(
            applyBin(inp("a"), inp("b", inp("min", 0.0)), MAX_FN),
            inp("c", inp("max", 1.0)),
            MIN_FN,
          )
        "mix",
        "quatSlerp" ->
          lerpVal(inp("a", 0.0), inp("b", 1.0), num(inp("c", inp("t", 0.5)), 0.5), m == "quatSlerp")
        "dot" -> {
          val a = inp("a")
          val b = inp("b")
          if (a is DoubleArray && b is DoubleArray) {
            var s = 0.0
            for (i in a.indices) s += numZ(a[i]) * numZ(b.getOrElse(i) { 0.0 })
            s
          } else {
            num(a) * num(b)
          }
        }
        "cross" -> {
          val a = inp("a", DoubleArray(3))
          val b = inp("b", DoubleArray(3))
          if (a is DoubleArray && b is DoubleArray) {
            fun g(v: DoubleArray, i: Int) = numZ(v.getOrElse(i) { 0.0 })
            doubleArrayOf(
              g(a, 1) * g(b, 2) - g(a, 2) * g(b, 1),
              g(a, 2) * g(b, 0) - g(a, 0) * g(b, 2),
              g(a, 0) * g(b, 1) - g(a, 1) * g(b, 0),
            )
          } else {
            DoubleArray(3)
          }
        }
        "length" -> {
          val a = inp("a")
          if (a is DoubleArray) hypot(a, null) else Math.abs(num(a))
        }
        "distance" -> {
          val a = inp("a")
          val b = inp("b")
          if (a is DoubleArray && b is DoubleArray) {
            hypot(a, b)
          } else {
            Math.abs(num(a) - num(b))
          }
        }
        "normalize" -> {
          val a = inp("a")
          if (a !is DoubleArray) {
            if (num(a) >= 0) 1.0 else -1.0
          } else {
            val l = hypot(a, null)
            if (l > 1e-8) DoubleArray(a.size) { a[it] / l } else DoubleArray(a.size)
          }
        }
        "quatFromAxisAngle" -> {
          // Spec sockets are `axis` / `angle`; `a` / `b` are legacy aliases.
          val axRaw = inp("axis", inp("a", doubleArrayOf(0.0, 1.0, 0.0)))
          val angle = num(inp("angle", inp("b", 0.0)), 0.0)
          val ax = if (axRaw is DoubleArray && axRaw.size >= 3) numD(axRaw[0], 0.0) else 0.0
          val ay = if (axRaw is DoubleArray && axRaw.size >= 3) numD(axRaw[1], 1.0) else 1.0
          val az = if (axRaw is DoubleArray && axRaw.size >= 3) numD(axRaw[2], 0.0) else 0.0
          val l = Math.sqrt(ax * ax + ay * ay + az * az)
          if (l <= 1e-8) {
            doubleArrayOf(0.0, 0.0, 0.0, 1.0)
          } else {
            val half = angle * 0.5
            val s = Math.sin(half) / l
            doubleArrayOf(ax * s, ay * s, az * s, Math.cos(half))
          }
        }
        "quatMul" -> {
          val a = inp("a", doubleArrayOf(0.0, 0.0, 0.0, 1.0))
          val b = inp("b", doubleArrayOf(0.0, 0.0, 0.0, 1.0))
          val ax = if (a is DoubleArray && a.size >= 4) numD(a[0], 0.0) else 0.0
          val ay = if (a is DoubleArray && a.size >= 4) numD(a[1], 0.0) else 0.0
          val az = if (a is DoubleArray && a.size >= 4) numD(a[2], 0.0) else 0.0
          val aw = if (a is DoubleArray && a.size >= 4) numD(a[3], 1.0) else 1.0
          val bx = if (b is DoubleArray && b.size >= 4) numD(b[0], 0.0) else 0.0
          val by = if (b is DoubleArray && b.size >= 4) numD(b[1], 0.0) else 0.0
          val bz = if (b is DoubleArray && b.size >= 4) numD(b[2], 0.0) else 0.0
          val bw = if (b is DoubleArray && b.size >= 4) numD(b[3], 1.0) else 1.0
          val qx = aw * bx + ax * bw + ay * bz - az * by
          val qy = aw * by - ax * bz + ay * bw + az * bx
          val qz = aw * bz + ax * by - ay * bx + az * bw
          val qw = aw * bw - ax * bx - ay * by - az * bz
          val l = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
          if (l > 1e-8) doubleArrayOf(qx / l, qy / l, qz / l, qw / l)
          else doubleArrayOf(0.0, 0.0, 0.0, 1.0)
        }
        "combine2",
        "combine3",
        "combine4" -> {
          val c = m[7] - '0'
          DoubleArray(c) { num(inp(COMBINE_KEYS[it])) }
        }
        "extract2",
        "extract3",
        "extract4" -> {
          val v = inp("a")
          if (v is DoubleArray) {
            val i =
              when (sock) {
                "0",
                "x" -> 0
                "1",
                "y" -> 1
                "2",
                "z" -> 2
                else -> 3
              }
            v.getOrElse(i) { 0.0 }
          } else {
            0.0
          }
        }
        "eq" -> valEq(inp("a"), inp("b"))
        "ne" -> !valEq(inp("a"), inp("b"))
        "lt" -> num(inp("a")) < num(inp("b"))
        "le" -> num(inp("a")) <= num(inp("b"))
        "gt" -> num(inp("a")) > num(inp("b"))
        "ge" -> num(inp("a")) >= num(inp("b"))
        "isNaN" -> jsNumber(inp("a")).isNaN()
        "isInf" -> jsNumber(inp("a")).isInfinite()
        "and" -> bool(inp("a", false)) && bool(inp("b", false))
        "or" -> bool(inp("a", false)) || bool(inp("b", false))
        "xor" -> bool(inp("a", false)) != bool(inp("b", false))
        "not" -> !bool(inp("a", false))
        "select" -> cloneVal(if (bool(inp("condition", false))) inp("a") else inp("b"))
        else -> null
      }
    }
    return when (op) {
      "type/boolToInt",
      "type/boolToFloat" -> if (bool(inp("a", false))) 1.0 else 0.0
      "type/intToBool",
      "type/floatToBool" -> num(inp("a", 0.0)) != 0.0
      "type/intToFloat" -> num(inp("a", 0.0))
      "type/floatToInt" -> trunc(num(inp("a", 0.0)))
      else -> null
    }
  }

  // =============================================================================================
  // Flow execution
  // =============================================================================================

  private class Tween(
    val key: String,
    val target: Target?,
    val varKey: Any?,
    val from: Any?,
    val to: Any?,
    val dur: Double,
    var elapsed: Double,
    val quat: Boolean,
    val linear: Boolean,
    val done: Flow?,
    /** Reusable interpolation buffer for array tweens. */
    val scratch: DoubleArray?,
  )

  private class Delay(val id: Int, val nodeIdx: Int, var rem: Double, val done: Flow?)

  private class FollowState(val spring: SpringState, var following: Boolean)

  private fun setOut(idx: Int, sock: String, v: Any?) {
    if (sock in FORBIDDEN_SEGMENTS) return
    val rec = outputs[idx] ?: HashMap<String, Any?>().also { outputs[idx] = it }
    rec[sock] = v
  }

  private fun cancelTween(key: String) {
    for (i in tweens.size - 1 downTo 0) if (tweens[i].key == key) tweens.removeAt(i)
  }

  private fun addTween(tw: Tween) {
    cancelTween(tw.key)
    if (tweens.size >= MAX_ACTIVE_TWEENS) tweens.removeAt(0)
    tweens.add(tw)
  }

  private fun makeTween(
    key: String,
    target: Target?,
    varKey: Any?,
    from: Any?,
    to: Any?,
    dur: Double,
    quat: Boolean,
    linear: Boolean,
    done: Flow?,
  ): Tween {
    val scratch =
      if (from is DoubleArray && to is DoubleArray) {
        DoubleArray(if (quat && from.size == 4 && to.size == 4) 4 else Math.min(from.size, to.size))
      } else {
        null
      }
    return Tween(key, target, varKey, from, to, dur, 0.0, quat, linear, done, scratch)
  }

  private fun followFlow(start: Flow?, budget: IntArray = IntArray(1)) {
    if (start == null) return
    // Every top-level flow entry (fresh budget) also gets a fresh evaluation budget.
    if (budget[0] == 0) evalCount = 0
    // Depth-first (spec `flow/sequence`: each output's subgraph completes before the next output
    // fires): a LIFO stack where each node's output flows are pushed in reverse activation order.
    val stack = ArrayList<Flow>()
    stack.add(start)
    while (stack.isNotEmpty() && budget[0] < MAX_STEPS_PER_INVOCATION) {
      budget[0]++
      val cur = stack.removeAt(stack.size - 1)
      if (cur.node !in gnodes.indices) continue
      val nodeIdx = cur.node
      val node = gnodes[nodeIdx]
      memo.clear()
      val inSock = cur.socket ?: "in"
      val pending = ArrayList<Flow>(2)
      fun inp(name: String, fb: Any? = null): Any? = readIn(nodeIdx, name, fb)
      fun enqueue(f: Flow?) {
        if (f != null) pending.add(f)
      }
      fun pushOut(sock: String = "out") = enqueue(node.flows[sock])
      try {
      when (node.op) {
        "flow/branch" -> pushOut(if (bool(inp("condition", false))) "true" else "false")
        "flow/sequence" -> for (k in node.sequenceKeys) pushOut(k)
        "flow/switch" -> {
          val sel = jsString(inp("selection", inp("value", 0.0)))
          enqueue(node.flows[sel] ?: node.flows["default"])
        }
        "flow/for" -> {
          val sIdx = trunc(num(inp("startIndex", 0.0)))
          val eIdx = trunc(num(inp("endIndex", 0.0)))
          val stp = Math.max(1.0, trunc(num(inp("step", 1.0), 1.0)))
          val body = node.flows["body"]
          if (body != null && eIdx > sIdx && forDepth < MAX_FOR_DEPTH) {
            val maxIt =
              Math.min(Math.ceil((eIdx - sIdx) / stp), MAX_STEPS_PER_INVOCATION.toDouble()).toInt()
            var iter = 0
            forDepth++
            try {
              while (iter < maxIt && budget[0] < MAX_STEPS_PER_INVOCATION) {
                setOut(nodeIdx, "index", sIdx + iter * stp)
                // Each iteration is charged by the body's own steps (Web / iOS parity).
                followFlow(body, budget)
                iter++
              }
            } finally {
              forDepth--
            }
          }
          enqueue(node.flows["completed"] ?: node.flows["out"])
        }
        "flow/doN" -> {
          // Read `n` before any write so an aborted evaluation has no side effects.
          val maxC =
            if (inSock == "reset") {
              0.0
            } else {
              trunc(
                num(inp("n", readCfg(node, "stopIterations") ?: readCfg(node, "n") ?: 1.0), 1.0)
              )
            }
          val c = if (inSock == "reset") 0 else (doNCounts[nodeIdx] ?: 0) + 1
          doNCounts[nodeIdx] = c
          setOut(nodeIdx, "currentCount", c.toDouble())
          setOut(nodeIdx, "count", c.toDouble())
          if (inSock != "reset" && c <= maxC) pushOut()
        }
        "flow/multiGate" -> {
          if (inSock == "reset") {
            multiGates[nodeIdx] = 0
          } else {
            val keys = node.gateKeys
            if (keys.isNotEmpty()) {
              val idx =
                if (bool(readCfg(node, "isRandom"))) {
                  (Math.random() * keys.size).toInt()
                } else {
                  multiGates[nodeIdx] ?: 0
                }
              if (idx < keys.size) {
                pushOut(keys[idx])
                multiGates[nodeIdx] =
                  if (readCfg(node, "isLoop") != false) (idx + 1) % keys.size else idx + 1
              }
            }
          }
        }
        "flow/waitAll" -> {
          if (inSock == "reset") {
            waitAll.remove(nodeIdx)
          } else {
            val set = waitAll.getOrPut(nodeIdx) { HashSet() }
            set.add(inSock)
            // Web: max(1, trunc(Number(cfg ?? 2) || 2)).
            var need = jsNumber(readCfg(node, "inputFlows") ?: 2.0)
            if (need == 0.0 || need.isNaN()) need = 2.0
            if (set.size >= Math.max(1.0, trunc(need))) {
              set.clear()
              pushOut("out")
              pushOut("completed")
            }
          }
        }
        "flow/throttle" -> {
          if (inSock == "reset") {
            throttles.remove(nodeIdx)
          } else {
            val dur = Math.max(0.0, num(inp("duration", 0.0)))
            val last = throttles[nodeIdx]
            if (last == null || elapsed - last >= dur) {
              throttles[nodeIdx] = elapsed
              setOut(nodeIdx, "lastRemainingTime", 0.0)
              pushOut()
            } else {
              setOut(nodeIdx, "lastRemainingTime", Math.max(0.0, dur - (elapsed - last)))
            }
          }
        }
        "flow/delay",
        "flow/setDelay" -> {
          if (inSock == "cancel") {
            delays.removeAll { it.nodeIdx == nodeIdx }
            setOut(nodeIdx, "lastDelayIndex", -1.0)
          } else {
            val dur = Math.max(0.0, num(inp("duration", readCfg(node, "duration") ?: 0.0)))
            val done = node.flows["done"] ?: node.flows["out"]
            if (dur <= 0) {
              setOut(nodeIdx, "lastDelayIndex", -1.0)
              enqueue(done)
            } else {
              if (delays.size >= MAX_ACTIVE_DELAYS) delays.removeAt(0)
              val id = nextDelayId++
              setOut(nodeIdx, "lastDelayIndex", id.toDouble())
              delays.add(Delay(id, nodeIdx, dur, done))
              if (
                node.op == "flow/setDelay" &&
                  node.flows["out"] != null &&
                  node.flows["done"] != null
              ) {
                pushOut("out")
              }
            }
          }
        }
        "flow/cancelDelay" -> {
          val dIdx = trunc(num(inp("delayIndex", -1.0), -1.0))
          if (dIdx < 0) delays.clear() else delays.removeAll { it.id.toDouble() == dIdx }
          pushOut()
        }
        "variable/set" -> {
          setVar(readCfg(node, "variable") ?: readCfg(node, "id"), inp("value"))
          pushOut()
        }
        "variable/interpolate" -> {
          val vk = normKey(readCfg(node, "variable") ?: readCfg(node, "id"))
          val target = inp("value", inp("target"))
          val dur = Math.max(0.0, num(inp("duration", readCfg(node, "duration") ?: 0.3), 0.3))
          if (vk != null && target != null) {
            val from = inp("from") ?: getVar(vk) ?: 0.0
            addTween(
              makeTween(
                "var:$vk",
                null,
                vk,
                cloneVal(from),
                cloneVal(target),
                dur,
                false,
                readCfg(node, "easing") == "linear",
                node.flows["done"],
              )
            )
          }
          pushOut()
        }
        "pointer/set" -> {
          val ptr = resolvePtr(nodeIdx, node)
          val v = inp("value")
          if (ptr != null && v != null) {
            cancelTween("ptr:$ptr")
            parseTarget(ptr)?.let { writeTarget(it, v) }
          }
          pushOut()
        }
        "pointer/interpolate" -> {
          val ptr = resolvePtr(nodeIdx, node)
          val target = inp("value", inp("target"))
          val dur = Math.max(0.0, num(inp("duration", readCfg(node, "duration") ?: 0.3), 0.3))
          val tgt = ptr?.let { parseTarget(it) }
          var outFired = false
          if (ptr != null && tgt != null && target != null) {
            val curVal = inp("from") ?: readTarget(tgt)
            if (curVal != null) {
              if (dur <= 0) {
                writeTarget(tgt, target)
                // Spec: `out` fires when started, `done` on completion.
                pushOut()
                pushOut("done")
                outFired = true
              } else {
                addTween(
                  makeTween(
                    "ptr:$ptr",
                    tgt,
                    null,
                    cloneVal(curVal),
                    cloneVal(target),
                    dur,
                    ptr.endsWith("/rotation"),
                    readCfg(node, "easing") == "linear",
                    node.flows["done"],
                  )
                )
              }
            }
          }
          if (!outFired) pushOut()
        }
        "animation/start" -> {
          val ref = inp("animation") ?: readCfg(node, "animation") ?: readCfg(node, "clipName")
          var index = -1
          val name: String? =
            when (ref) {
              is Double -> {
                index = intIndex(ref)
                animationNames.getOrNull(index)
              }
              is String -> ref.also { index = animationNames.indexOf(it) }
              else -> null
            }
          val clipDur =
            if (index in animationClipDurations.indices && animationClipDurations[index] > 0.0) {
              setAnimationDuration(animationClipDurations[index])
              animationClipDurations[index]
            } else if (animationDuration > 0.0) {
              animationDuration
            } else {
              1.0
            }
          val isClamp = readCfg(node, "clamp") == true || inp("clamp") == true
          if (isClamp) {
            val rawSpeed = inp("speed") ?: readCfg(node, "speed")
            val speedVal = if (rawSpeed is Double && rawSpeed.isFinite()) rawSpeed else 1.0
            val rawDur = inp("duration") ?: readCfg(node, "duration")
            val durOverride =
              if (rawDur is Double && rawDur.isFinite() && rawDur > 0.0) rawDur else null
            val easing = (readCfg(node, "easing") as? String)?.takeIf { it.isNotEmpty() } ?: "linear"
            val dir = if (speedVal < 0.0) -1.0 else 1.0
            val speedMag = Math.max(1e-4, Math.abs(speedVal))
            val durSec = Math.max(1e-4, durOverride ?: (clipDur / speedMag))
            val resolvedKey: String? =
              if (index >= 0) {
                name ?: "#$index"
              } else if (animationNames.isEmpty() && name != null) {
                name
              } else {
                null
              }
            if (resolvedKey != null) {
              val existing = clampedAnimations[resolvedKey]
              if (existing != null) {
                existing.targetProgress = if (dir > 0.0) 1.0 else 0.0
                existing.duration = durSec
                existing.easing = easing
                existing.running = true
              } else {
                val startU = if (dir < 0.0) 1.0 else 0.0
                clampedAnimations[resolvedKey] =
                  ClampedAnimationState(
                    index = index,
                    name = resolvedKey,
                    progress = startU,
                    targetProgress = if (dir > 0.0) 1.0 else 0.0,
                    duration = durSec,
                    clipDuration = clipDur,
                    easing = easing,
                    running = true,
                    evaluatedTime = startU * clipDur,
                  )
              }
              val st = clampedAnimations[resolvedKey]
              if (st != null) {
                listener?.onAnimationEvaluate(st.index, st.name, st.evaluatedTime)
              }
            }
          } else {
            val key = name ?: if (index >= 0) "#$index" else "__default__"
            clampedAnimations.remove(key)
            listener?.onAnimation(true, index, name)
          }
          pushOut()
        }
        "animation/stop",
        "animation/resetAt" -> {
          val hadClamped = clampedAnimations.isNotEmpty()
          for (st in clampedAnimations.values) {
            st.running = false
            if (node.op == "animation/resetAt") {
              val t = Math.max(0.0, (inp("time") as? Double)?.takeIf { it.isFinite() } ?: 0.0)
              st.progress = Math.max(0.0, Math.min(1.0, t / Math.max(1e-4, st.clipDuration)))
              st.evaluatedTime = t
              listener?.onAnimationEvaluate(st.index, st.name, t)
            }
          }
          if (node.op == "animation/stop" || !hadClamped) {
            listener?.onAnimation(false, -1, null)
          }
          pushOut()
        }
        "event/send",
        "customEvent/send" -> {
          val id = resolveEventId(readCfg(node, "event") ?: readCfg(node, "id"))
          val payload = LinkedHashMap<String, Any?>()
          for (k in node.values.keys) if (k !in FORBIDDEN_SEGMENTS) payload[k] = inp(k)
          if (id.isNotEmpty()) {
            listener?.onInteractivityEvent(id, MiniJson.stringify(payload))
            receiveCustomEvent(id, payload, budget)
          }
          pushOut()
        }
        else -> pushOut()
      }
      } catch (e: EvalAbort) {
        pending.clear()
        evalAborts++
      }
      // Bounded push: pending work never exceeds the remaining step budget. Keep the *first*
      // `room` outputs (activation order, like the Rust sim), pushed in reverse so output 0 runs
      // first.
      val room = Math.max(0, MAX_STEPS_PER_INVOCATION - budget[0] - stack.size)
      for (i in Math.min(pending.size, room) - 1 downTo 0) stack.add(pending[i])
    }
  }

  private fun dispatchPointer(ops: Set<String>, nIdx: Int, hitPoint: FloatArray?) {
    val mIdx = nodeMesh.getOrElse(nIdx) { -1 }
    val hitMeshName = meshNames.getOrNull(mIdx)
    for (i in gnodes.indices) {
      val node = gnodes[i]
      if (node.op !in ops) continue
      evalCount = 0
      memo.clear()
      val tNode =
        readCfg(node, "nodeIndex")
          ?: readCfg(node, "node")
          ?: try {
            readIn(i, "nodeIndex", null)
          } catch (e: EvalAbort) {
            evalAborts++
            continue
          }
      val tMesh = readCfg(node, "meshName")
      val matches =
        if (tMesh is String && tMesh.isNotEmpty()) {
          hitMeshName == tMesh
        } else {
          val d = jsNumber(tNode)
          if (tNode == null || d < 0 || d.isNaN()) true else isAncestor(nIdx, trunc(d).toInt())
        }
      if (!matches) continue
      setOut(i, "nodeIndex", nIdx.toDouble())
      setOut(i, "meshIndex", mIdx.toDouble())
      if (hitPoint != null && hitPoint.size >= 3) {
        val pt =
          doubleArrayOf(
            numD(hitPoint[0].toDouble()),
            numD(hitPoint[1].toDouble()),
            numD(hitPoint[2].toDouble()),
          )
        setOut(i, "hitPoint", pt)
        setOut(i, "point", pt.copyOf())
        setOut(i, "intersectionPoint", pt.copyOf())
      }
      followFlow(node.flows["out"])
    }
  }

  private fun isAncestor(hitIdx: Int, targetIdx: Int): Boolean {
    var cur = hitIdx
    var d = 0
    while (cur >= 0 && cur < nodeCount && d < 128) {
      if (cur == targetIdx) return true
      cur = parent[cur]
      d++
    }
    return false
  }

  /**
   * Delivers a custom event. Nested deliveries from `event/send` pass the sender's [budget] so a
   * graph cannot fan out exponentially; top-level deliveries ([budget] `null`) start fresh.
   */
  private fun receiveCustomEvent(
    eventId: Any,
    payload: Map<String, Any?>,
    budget: IntArray? = null,
  ) {
    if (eventDepth >= MAX_EVENT_NESTING_DEPTH) return
    eventDepth++
    try {
      val targetId = resolveEventId(eventId)
      val rawId = if (eventId is Double) MiniJson.formatNumber(eventId) else eventId.toString()
      for (i in gnodes.indices) {
        val node = gnodes[i]
        if (node.op != "event/receive" && node.op != "customEvent/receive") continue
        val cfgEv = readCfg(node, "event") ?: readCfg(node, "id")
        if (resolveEventId(cfgEv) != targetId && jsString(cfgEv) != rawId) continue
        for ((k, v) in payload) if (k !in FORBIDDEN_SEGMENTS) setOut(i, k, cloneVal(v))
        if (budget == null) {
          evalCount = 0
          followFlow(node.flows["out"])
        } else {
          if (budget[0] >= MAX_STEPS_PER_INVOCATION) break
          followFlow(node.flows["out"], budget)
        }
      }
      flush()
    } finally {
      eventDepth--
    }
  }

  private fun tickVm(dt: Double) {
    if (!dt.isFinite() || dt < 0) return
    // Only the per-tick delta (integration, tweens, delays) is clamped; elapsed time tracks the
    // real clock (THREE.Clock parity, no drift after hitches).
    val d = Math.min(dt, 0.25)
    elapsed += dt
    for (i in gnodes.indices) {
      val node = gnodes[i]
      if (node.op == "event/onTick") {
        // Spec sockets plus legacy aliases.
        setOut(i, "timeSinceLastTick", d)
        setOut(i, "timeSinceStart", elapsed)
        setOut(i, "timeDelta", d)
        setOut(i, "deltaTime", d)
        setOut(i, "dt", d)
        setOut(i, "timeElapsed", elapsed)
        setOut(i, "elapsedTime", elapsed)
        evalCount = 0
        followFlow(node.flows["out"])
      }
    }
    var doneFlows: ArrayList<Flow>? = null
    for (i in tweens.size - 1 downTo 0) {
      if (i >= tweens.size) continue
      val tw = tweens[i]
      tw.elapsed += d
      val rt = if (tw.dur > 1e-6) clamp01(tw.elapsed / tw.dur) else 1.0
      val et = if (tw.linear) rt else rt * rt * (3 - 2 * rt)
      val cur: Any? =
        if (tw.scratch != null) {
          lerpInto(tw.scratch, tw.from as DoubleArray, tw.to as DoubleArray, et, tw.quat)
          tw.scratch
        } else {
          lerpVal(tw.from, tw.to, et, tw.quat)
        }
      if (tw.target != null) writeTarget(tw.target, cur)
      else if (tw.varKey != null) setVar(tw.varKey, cur)
      if (rt >= 1) {
        tweens.removeAt(i)
        if (tw.done != null) (doneFlows ?: ArrayList<Flow>().also { doneFlows = it }).add(tw.done)
      }
    }
    for (i in delays.size - 1 downTo 0) {
      val dl = delays[i]
      dl.rem -= d
      if (dl.rem <= 0) {
        delays.removeAt(i)
        if (dl.done != null) (doneFlows ?: ArrayList<Flow>().also { doneFlows = it }).add(dl.done)
      }
    }
    doneFlows?.forEach {
      evalCount = 0
      followFlow(it)
    }
    flush()
  }

  // =============================================================================================
  // Follow / orbit
  // =============================================================================================

  private fun stepFollow(
    i: Int,
    options: XRLazyFollowOptions,
    headPose: XRPose,
    handPoses: Map<String, XRPose>,
    dt: Double,
  ) {
    val anchor =
      when (options.mode) {
        "hand-left" -> handPoses["left"]
        "hand-right" -> handPoses["right"]
        else -> headPose
      } ?: return
    worldMatrix(i, mA)
    val target = XRFollowMath.computeFollowTarget(anchor, options, v3a)
    var state = followStates[i]
    if (state == null) {
      // Allocated once per follower (and again only after a grab resets it).
      val spring = SpringState()
      if (options.snapOnStart) {
        target.copyInto(spring.position)
      } else {
        spring.position[0] = mA[12]
        spring.position[1] = mA[13]
        spring.position[2] = mA[14]
      }
      state = FollowState(spring, false)
      followStates[i] = state
    }
    val pos = state.spring.position
    val err = XRSpatialMath.dist3(pos, target)
    if (!state.following) {
      val angle = XRFollowMath.angleFromForwardDeg(anchor, pos)
      val rx = pos[0] - anchor.position[0]
      val ry = pos[1] - anchor.position[1]
      val rz = pos[2] - anchor.position[2]
      val radialErr =
        if (options.mode == "head") Math.abs(Math.sqrt(rx * rx + rz * rz) - options.distance)
        else err
      val verticalErr = Math.abs(ry - options.height)
      val slack = Math.max(0.05, options.distance * 0.35)
      if (angle > options.deadzoneDeg || radialErr > slack || verticalErr > slack)
        state.following = true
    }
    if (state.following) {
      XRFollowMath.stepCriticallyDampedSpring(state.spring, target, options.stiffness, dt)
      val v = state.spring.velocity
      if (XRSpatialMath.dist3(pos, target) < 0.01 && XRSpatialMath.len3(v[0], v[1], v[2]) < 0.01) {
        state.following = false
      }
    }
    if (options.faceUser) {
      v3b[0] = headPose.position[0].toDouble()
      v3b[1] = headPose.position[1].toDouble()
      v3b[2] = headPose.position[2].toDouble()
      XRFollowMath.yawTowards(pos, v3b, q4a)
      setWorldPose(i, pos, q4a)
    } else {
      setWorldPose(i, pos, null)
    }
  }

  private fun stepOrbit(i: Int, options: XROrbitTrait, headPose: XRPose, dt: Double) {
    val center = v3b
    val name = options.targetName
    if (name == null) {
      val tx = options.targetPosition.getOrElse(0) { 0.0 }
      val ty = options.targetPosition.getOrElse(1) { 0.0 }
      val tz = options.targetPosition.getOrElse(2) { 0.0 }
      if (rootIsIdentity) {
        center[0] = tx
        center[1] = ty
        center[2] = tz
      } else {
        XRSpatialMath.transformPoint(root, tx, ty, tz, center)
      }
    } else if (name == "head") {
      for (k in 0 until 3) center[k] = headPose.position[k].toDouble()
    } else {
      val ref = firstNodeByName[name] ?: return
      if (ref == i) return
      worldMatrix(ref, mA)
      center[0] = mA[12]
      center[1] = mA[13]
      center[2] = mA[14]
    }
    val t = orbitTime[i] + dt
    orbitTime[i] = t
    val pos = XRFollowMath.computeOrbitPosition(center, options, t, v3c)
    if (options.faceCenter) {
      XRFollowMath.yawTowards(pos, center, q4a)
      setWorldPose(i, pos, q4a)
    } else {
      setWorldPose(i, pos, null)
    }
  }

  private fun stepBillboard(i: Int, mode: String, headPose: XRPose, dt: Double) {
    worldMatrix(i, mA)
    v3a[0] = mA[12]
    v3a[1] = mA[13]
    v3a[2] = mA[14]
    v3b[0] = headPose.position[0].toDouble()
    v3b[1] = headPose.position[1].toDouble()
    v3b[2] = headPose.position[2].toDouble()
    XRSpatialMath.extractQuaternion(mA, q4a)
    XRFollowMath.billboardTowards(v3a, v3b, mode, q4b)
    val alpha = Math.min(1.0, dt * 10.0)
    XRSpatialMath.quatSlerp(q4c, q4a, q4b, alpha)
    normalizeQuatInto(q4c)
    setWorldPose(i, v3a, q4c)
  }

  private fun readNodeWorldPos(idx: Int): DoubleArray {
    worldMatrix(idx, mA)
    return doubleArrayOf(mA[12], mA[13], mA[14])
  }

  private fun blendSegmentPos(
    parentPos: DoubleArray,
    restChildPos: DoubleArray,
    solvedChildPos: DoubleArray,
    segLen: Double,
    weight: Double,
  ): DoubleArray {
    val w = XRSpatialMath.clampNum(weight, 0.0, 1.0, 1.0)
    val bx = restChildPos[0] + (solvedChildPos[0] - restChildPos[0]) * w
    val by = restChildPos[1] + (solvedChildPos[1] - restChildPos[1]) * w
    val bz = restChildPos[2] + (solvedChildPos[2] - restChildPos[2]) * w
    val dx = bx - parentPos[0]
    val dy = by - parentPos[1]
    val dz = bz - parentPos[2]
    val d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (d > 1e-6 && segLen > 1e-6) {
      val s = segLen / d
      return doubleArrayOf(parentPos[0] + dx * s, parentPos[1] + dy * s, parentPos[2] + dz * s)
    }
    // Rest and solved children mirror each other about the parent, so the lerp collapsed onto it:
    // keep the bone length by following the solved direction.
    val sx = solvedChildPos[0] - parentPos[0]
    val sy = solvedChildPos[1] - parentPos[1]
    val sz = solvedChildPos[2] - parentPos[2]
    val sl = Math.sqrt(sx * sx + sy * sy + sz * sz)
    if (sl > 1e-6 && segLen > 1e-6) {
      val s = segLen / sl
      return doubleArrayOf(parentPos[0] + sx * s, parentPos[1] + sy * s, parentPos[2] + sz * s)
    }
    return doubleArrayOf(bx, by, bz)
  }

  /**
   * Resolves an IK target or pole into world space: a literal scene-space point goes through the
   * scene root; a name resolves to a node, `head`, `hand-left` or `hand-right`. Returns `false`
   * when it cannot be resolved.
   */
  private fun resolveIKPoint(
    literal: List<Double>?,
    name: String?,
    headPose: XRPose,
    handPoses: Map<String, XRPose>,
    out: DoubleArray,
  ): Boolean {
    if (literal != null && literal.size >= 3) {
      if (rootIsIdentity) {
        out[0] = literal[0]
        out[1] = literal[1]
        out[2] = literal[2]
      } else {
        XRSpatialMath.transformPoint(root, literal[0], literal[1], literal[2], out)
      }
      return true
    }
    if (name == null) return false
    val ref = firstNodeByName[name]
    if (ref != null) {
      worldMatrix(ref, mA)
      out[0] = mA[12]
      out[1] = mA[13]
      out[2] = mA[14]
      return true
    }
    val pose =
      when (name) {
        "head" -> headPose
        "hand-left" -> handPoses["left"]
        "hand-right" -> handPoses["right"]
        else -> null
      } ?: return false
    for (k in 0 until 3) out[k] = pose.position[k].toDouble()
    return true
  }

  private fun stepIK(
    nodeIndex: Int,
    ik: XRIKTrait,
    headPose: XRPose,
    handPoses: Map<String, XRPose>,
  ) {
    if (ik.weight <= 0.0) return
    val rootIdx = firstNodeByName[ik.root] ?: return
    val effIdx = firstNodeByName[ik.effector] ?: return
    val midIdx = ik.mid?.let { firstNodeByName[it] }
    val chainIndices =
      if (midIdx != null) intArrayOf(rootIdx, midIdx, effIdx) else intArrayOf(rootIdx, effIdx)

    val targetPos = DoubleArray(3)
    if (!resolveIKPoint(ik.targetPosition, ik.targetName, headPose, handPoses, targetPos)) return

    if (isJointHierarchy(chainIndices)) {
      stepIKHierarchy(nodeIndex, ik, chainIndices, midIdx, targetPos, headPose, handPoses)
      return
    }

    val offsets =
      ikRestOffsets.getOrPut(nodeIndex) {
        val cur = chainIndices.map { readNodeWorldPos(it) }
        val offs = ArrayList<DoubleArray>(cur.size - 1)
        for (k in 0 until cur.size - 1) {
          offs.add(
            doubleArrayOf(
              cur[k + 1][0] - cur[k][0],
              cur[k + 1][1] - cur[k][1],
              cur[k + 1][2] - cur[k][2],
            )
          )
        }
        offs
      }

    val curRoot = readNodeWorldPos(rootIdx)
    val restChain = ArrayList<DoubleArray>(offsets.size + 1)
    val segLengths = DoubleArray(offsets.size)
    restChain.add(curRoot)
    for (k in offsets.indices) {
      val prev = restChain[k]
      val off = offsets[k]
      restChain.add(doubleArrayOf(prev[0] + off[0], prev[1] + off[1], prev[2] + off[2]))
      segLengths[k] = Math.sqrt(off[0] * off[0] + off[1] * off[1] + off[2] * off[2])
    }

    if (ik.solver == "two-bone" && midIdx != null && restChain.size == 3) {
      // The pole goes through the scene root like the target, since joints are in world space.
      val poleArr =
        DoubleArray(3).takeIf { resolveIKPoint(ik.pole, ik.poleName, headPose, handPoses, it) }
      val solved =
        IKSolver.solveTwoBoneIK(restChain[0], restChain[1], restChain[2], targetPos, poleArr)
      val blendedMid =
        blendSegmentPos(restChain[0], restChain[1], solved.midPos, segLengths[0], ik.weight)
      val effRestFromMid =
        doubleArrayOf(
          blendedMid[0] + offsets[1][0],
          blendedMid[1] + offsets[1][1],
          blendedMid[2] + offsets[1][2],
        )
      val solvedEffFromMid =
        doubleArrayOf(
          blendedMid[0] + (solved.effectorPos[0] - solved.midPos[0]),
          blendedMid[1] + (solved.effectorPos[1] - solved.midPos[1]),
          blendedMid[2] + (solved.effectorPos[2] - solved.midPos[2]),
        )
      val blendedEff =
        blendSegmentPos(blendedMid, effRestFromMid, solvedEffFromMid, segLengths[1], ik.weight)
      setWorldPose(midIdx, blendedMid, null)
      setWorldPose(effIdx, blendedEff, null)
    } else {
      val solved = IKSolver.solveFABRIK(restChain, targetPos, ik.iterations, ik.tolerance)
      var parentPos = restChain[0]
      for (k in 1 until chainIndices.size) {
        val off = offsets[k - 1]
        val restFromParent =
          doubleArrayOf(parentPos[0] + off[0], parentPos[1] + off[1], parentPos[2] + off[2])
        val solvedFromParent =
          doubleArrayOf(
            parentPos[0] + (solved.positions[k][0] - solved.positions[k - 1][0]),
            parentPos[1] + (solved.positions[k][1] - solved.positions[k - 1][1]),
            parentPos[2] + (solved.positions[k][2] - solved.positions[k - 1][2]),
          )
        val blended =
          blendSegmentPos(parentPos, restFromParent, solvedFromParent, segLengths[k - 1], ik.weight)
        setWorldPose(chainIndices[k], blended, null)
        parentPos = blended
      }
    }
  }

  /**
   * IK on a proper joint hierarchy (each joint an ancestor of the next): restores the chain's rest
   * local rotations, solves in world space, then rotates each joint so children follow.
   */
  private fun stepIKHierarchy(
    nodeIndex: Int,
    ik: XRIKTrait,
    chainIndices: IntArray,
    midIdx: Int?,
    targetPos: DoubleArray,
    headPose: XRPose,
    handPoses: Map<String, XRPose>,
  ) {
    // Rest local rotations of the chain joints, captured on first use and restored every frame
    // so the solved delta rotations never accumulate. Keyed by the trait node and chain names.
    val cacheKey = "$nodeIndex:${ik.root}>${ik.mid ?: ""}>${ik.effector}"
    val restRotations =
      ikRestRotations.getOrPut(cacheKey) {
        chainIndices.map { idx -> DoubleArray(4) { k -> rotation[idx * 4 + k] } }
      }
    for (j in chainIndices.indices) {
      val idx = chainIndices[j]
      for (k in 0 until 4) rotation[idx * 4 + k] = restRotations[j][k]
      markTransform(idx)
    }

    val restChain = chainIndices.map { readNodeWorldPos(it) }
    val solvedChain: List<DoubleArray> =
      if (ik.solver == "two-bone" && midIdx != null && restChain.size == 3) {
        // The pole goes through the scene root like the target, since joints are in world space.
        val poleArr =
          DoubleArray(3).takeIf { resolveIKPoint(ik.pole, ik.poleName, headPose, handPoses, it) }
        val solved =
          IKSolver.solveTwoBoneIK(restChain[0], restChain[1], restChain[2], targetPos, poleArr)
        listOf(restChain[0], solved.midPos, solved.effectorPos)
      } else {
        IKSolver.solveFABRIK(restChain, targetPos, ik.iterations, ik.tolerance).positions
      }

    // Rotate each joint (root first) by the weighted shortest arc that aligns its bone with the
    // solved bone direction; children (including attached geometry) follow through the hierarchy,
    // so bone lengths are preserved and joints turn instead of sliding.
    val weight = XRSpatialMath.clampNum(ik.weight, 0.0, 1.0, 1.0)
    val identity = doubleArrayOf(0.0, 0.0, 0.0, 1.0)
    for (j in 0 until chainIndices.size - 1) {
      val a = readNodeWorldPos(chainIndices[j])
      val b = readNodeWorldPos(chainIndices[j + 1])
      val cur = unitDir(a, b) ?: continue
      val want = unitDir(solvedChain[j], solvedChain[j + 1]) ?: continue
      val full = IKSolver.quatFromUnitVectors(cur, want)
      val delta = XRSpatialMath.quatSlerp(DoubleArray(4), identity, full, weight)
      worldMatrix(chainIndices[j], mA)
      val worldRot = XRSpatialMath.extractQuaternion(mA, DoubleArray(4))
      val newRot = XRSpatialMath.quatMultiply(delta, worldRot, DoubleArray(4))
      normalizeQuatInto(newRot)
      setWorldPose(chainIndices[j], a, newRot)
    }
  }

  private fun isJointHierarchy(chain: IntArray): Boolean {
    for (k in 1 until chain.size) {
      var p = parent[chain[k]]
      var guard = 0
      while (p >= 0 && p != chain[k - 1] && guard++ < 256) p = parent[p]
      if (p != chain[k - 1]) return false
    }
    return true
  }

  private fun unitDir(a: DoubleArray, b: DoubleArray): DoubleArray? {
    val dx = b[0] - a[0]
    val dy = b[1] - a[1]
    val dz = b[2] - a[2]
    val l = Math.sqrt(dx * dx + dy * dy + dz * dz)
    return if (l > 1e-9) doubleArrayOf(dx / l, dy / l, dz / l) else null
  }

  private fun stepPhysics(dt: Double) {
    val clampedDt = Math.max(0.001, Math.min(0.05, dt))
    val restitution = 0.68
    val friction = 0.25
    val wallBound = 1.55
    var maxSpeedSq = 0.0

    for ((idx, body) in dynamicBodies.withIndex()) {
      val i = body.nodeIndex
      if (grabbed[i] || !isEffectivelyVisible(i)) {
        body.velocity.fill(0.0)
        continue
      }
      var px = translation[i * 3]
      var py = translation[i * 3 + 1]
      var pz = translation[i * 3 + 2]
      val v = body.velocity
      val r = body.radius

      // 1. Semi-implicit Euler gravity integration
      v[1] -= 9.81 * clampedDt
      px += v[0] * clampedDt
      py += v[1] * clampedDt
      pz += v[2] * clampedDt

      // 2. Collide against static scene mesh AABBs / circular pedestals (e.g. Pedestal_Table,
      // Workbench_Pedestal)
      for (box in staticColliders) {
        val spanX = box[3] - box[0]
        val spanZ = box[5] - box[2]
        val isRoundPedestal =
          box[4] > physicsFloorY + 0.12 &&
            spanX > 0.25 &&
            spanX < 2.2 &&
            Math.abs(spanX - spanZ) < 0.05
        var cx = Math.max(box[0], Math.min(box[3], px))
        val cy = Math.max(box[1], Math.min(box[4], py))
        var cz = Math.max(box[2], Math.min(box[5], pz))
        if (isRoundPedestal) {
          val centerX = (box[0] + box[3]) * 0.5
          val centerZ = (box[2] + box[5]) * 0.5
          val rad = spanX * 0.5
          val rdx = px - centerX
          val rdz = pz - centerZ
          val rDist = Math.hypot(rdx, rdz)
          if (rDist > rad && rDist > 1e-5) {
            cx = centerX + (rdx / rDist) * rad
            cz = centerZ + (rdz / rDist) * rad
          } else {
            cx = px
            cz = pz
          }
        }
        val dx = px - cx
        val dy = py - cy
        val dz = pz - cz
        val dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
        if (dist < r) {
          var nx = 0.0
          var ny = 1.0
          var nz = 0.0
          if (dist > 1e-5) {
            nx = dx / dist
            ny = dy / dist
            nz = dz / dist
            px = cx + nx * r
            py = cy + ny * r
            pz = cz + nz * r
          } else {
            py = box[4] + r
          }
          val vDotN = v[0] * nx + v[1] * ny + v[2] * nz
          if (vDotN < 0.0) {
            val j = -(1.0 + restitution) * vDotN
            v[0] += j * nx
            v[1] += j * ny
            v[2] += j * nz
            if (ny > 0.7) {
              v[0] *= 1.0 - friction * clampedDt * 5.0
              v[2] *= 1.0 - friction * clampedDt * 5.0
              if (Math.abs(v[1]) < 0.08) v[1] = 0.0
              if (box[4] > physicsFloorY + 0.12 && v[0] * v[0] + v[2] * v[2] < 0.02) {
                val angle = idx * 2.39996
                v[0] += Math.cos(angle) * 0.35
                v[2] += Math.sin(angle) * 0.35
              }
            }
          }
        }
      }

      // 3. Floor plane & room wall bounce
      if (py - r < physicsFloorY) {
        py = physicsFloorY + r
        if (v[1] < 0.0) {
          v[1] = -v[1] * restitution
          v[0] *= 1.0 - friction * clampedDt * 5.0
          v[2] *= 1.0 - friction * clampedDt * 5.0
          if (Math.abs(v[1]) < 0.08) v[1] = 0.0
        }
      }
      if (px - r < -wallBound) {
        px = -wallBound + r
        if (v[0] < 0.0) v[0] = -v[0] * restitution
      } else if (px + r > wallBound) {
        px = wallBound - r
        if (v[0] > 0.0) v[0] = -v[0] * restitution
      }
      if (pz - r < -wallBound) {
        pz = -wallBound + r
        if (v[2] < 0.0) v[2] = -v[2] * restitution
      } else if (pz + r > wallBound) {
        pz = wallBound - r
        if (v[2] > 0.0) v[2] = -v[2] * restitution
      }

      translation[i * 3] = px
      translation[i * 3 + 1] = py
      translation[i * 3 + 2] = pz

      // Roll sphere rotation quaternion from horizontal velocity
      val horizSpeed = Math.hypot(v[0], v[2])
      if (horizSpeed > 0.03) {
        val halfAngle = 0.5 * (horizSpeed * clampedDt / Math.max(0.04, r))
        val sinH = Math.sin(halfAngle)
        val cosH = Math.cos(halfAngle)
        val ax = v[2] / horizSpeed
        val az = -v[0] / horizSpeed
        val dqx = ax * sinH
        val dqy = 0.0
        val dqz = az * sinH
        val dqw = cosH
        val qx = rotation[i * 4]
        val qy = rotation[i * 4 + 1]
        val qz = rotation[i * 4 + 2]
        val qw = rotation[i * 4 + 3]
        q4a[0] = dqw * qx + dqx * qw + dqy * qz - dqz * qy
        q4a[1] = dqw * qy - dqx * qz + dqy * qw + dqz * qx
        q4a[2] = dqw * qz + dqx * qy - dqy * qx + dqz * qw
        q4a[3] = dqw * qw - dqx * qx - dqy * qy - dqz * qz
        normalizeQuatInto(q4a)
        for (k in 0 until 4) rotation[i * 4 + k] = q4a[k]
      }
      markTransform(i)
    }

    // 4. Resolve sphere-to-sphere elastic collisions
    for (aIdx in dynamicBodies.indices) {
      val a = dynamicBodies[aIdx]
      val ia = a.nodeIndex
      if (grabbed[ia] || !isEffectivelyVisible(ia)) continue
      for (bIdx in aIdx + 1 until dynamicBodies.size) {
        val b = dynamicBodies[bIdx]
        val ib = b.nodeIndex
        if (grabbed[ib] || !isEffectivelyVisible(ib)) continue
        val dx = translation[ib * 3] - translation[ia * 3]
        val dy = translation[ib * 3 + 1] - translation[ia * 3 + 1]
        val dz = translation[ib * 3 + 2] - translation[ia * 3 + 2]
        val dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
        val minDist = a.radius + b.radius
        if (dist > 1e-5 && dist < minDist) {
          val nx = dx / dist
          val ny = dy / dist
          val nz = dz / dist
          val overlap = (minDist - dist) * 0.5
          translation[ia * 3] -= nx * overlap
          translation[ia * 3 + 1] -= ny * overlap
          translation[ia * 3 + 2] -= nz * overlap
          translation[ib * 3] += nx * overlap
          translation[ib * 3 + 1] += ny * overlap
          translation[ib * 3 + 2] += nz * overlap
          val rvx = b.velocity[0] - a.velocity[0]
          val rvy = b.velocity[1] - a.velocity[1]
          val rvz = b.velocity[2] - a.velocity[2]
          val velAlongNormal = rvx * nx + rvy * ny + rvz * nz
          if (velAlongNormal < 0.0) {
            val impulse = -(1.0 + restitution) * velAlongNormal * 0.5
            a.velocity[0] -= impulse * nx
            a.velocity[1] -= impulse * ny
            a.velocity[2] -= impulse * nz
            b.velocity[0] += impulse * nx
            b.velocity[1] += impulse * ny
            b.velocity[2] += impulse * nz
          }
          markTransform(ia)
          markTransform(ib)
        }
      }
      val spSq =
        a.velocity[0] * a.velocity[0] +
          a.velocity[1] * a.velocity[1] +
          a.velocity[2] * a.velocity[2]
      if (spSq > maxSpeedSq) maxSpeedSq = spSq
    }

    // 5. Periodic auto-fountain (matching web Ballpit Lab autoFountain) + settled fountain relaunch
    if (dynamicBodies.size > 1) {
      physicsFountainTimer += clampedDt
      if (elapsed >= 2.2 && physicsFountainTimer >= 1.8) {
        physicsFountainTimer = 0.0
        val pickIdx = physicsFountainIndex % dynamicBodies.size
        physicsFountainIndex++
        val pick = dynamicBodies[pickIdx]
        val pi = pick.nodeIndex
        if (!grabbed[pi] && isEffectivelyVisible(pi)) {
          val angle = (pickIdx * 2.39996) + elapsed
          pick.velocity[0] = -translation[pi * 3] * 0.8 + Math.cos(angle) * 0.45
          pick.velocity[1] = 3.4 + (pickIdx % 4) * 0.45
          pick.velocity[2] = -translation[pi * 3 + 2] * 0.8 + Math.sin(angle) * 0.45
        }
      }
    }
    if (maxSpeedSq < 0.025) {
      physicsSettledTime += clampedDt
      if (physicsSettledTime >= 1.8) {
        physicsSettledTime = 0.0
        fountainLaunchDynamicBodies()
      }
    } else {
      physicsSettledTime = 0.0
    }
  }

  private fun fountainLaunchDynamicBodies() {
    for ((idx, body) in dynamicBodies.withIndex()) {
      val i = body.nodeIndex
      if (grabbed[i]) continue
      val px = translation[i * 3]
      val pz = translation[i * 3 + 2]
      if (dynamicBodies.size == 1) {
        body.velocity[0] = -px * 1.5
        body.velocity[1] = 2.8
        body.velocity[2] = -pz * 1.5
      } else {
        val angle = idx * 2.39996
        body.velocity[0] = -px * 0.85 + Math.cos(angle) * 0.55
        body.velocity[1] = 3.6 + (idx % 5) * 0.38
        body.velocity[2] = -pz * 0.85 + Math.sin(angle) * 0.55
      }
    }
  }

  /**
   * Tapping a dynamic body (or a part inside it) tosses only that body; others move only if it hits
   * them. A tap that just misses a body still counts as touching it. Tapping anything else tosses
   * every body.
   */
  private fun impulsePhysicsOnSelect(nodeIndex: Int, hitPoint: FloatArray?) {
    if (dynamicBodies.isEmpty()) return
    physicsSettledTime = 0.0
    var hitBody: PhysicsBody? = null
    var cur = nodeIndex
    var depth = 0
    while (hitBody == null && cur in parent.indices && depth < 128) {
      hitBody = dynamicBodies.firstOrNull { it.nodeIndex == cur }
      cur = parent[cur]
      depth++
    }
    if (hitBody == null) hitBody = bodyNearTouch(hitPoint)
    if (hitBody == null) {
      fountainLaunchDynamicBodies()
      return
    }
    toss(hitBody)
  }

  private fun toss(body: PhysicsBody) {
    physicsSettledTime = 0.0
    val i = body.nodeIndex
    val angle = i * 2.39996 + elapsed
    body.velocity[0] = -translation[i * 3] * 0.9 + Math.cos(angle) * 0.65
    body.velocity[1] = Math.max(body.velocity[1] + 3.8, 3.8)
    body.velocity[2] = -translation[i * 3 + 2] * 0.9 + Math.sin(angle) * 0.65
  }

  /** Remembers where the eye and the bodies are now, for [bodyNearTouch]. */
  private fun recordTouchFrame(headPose: XRPose, dt: Double) {
    touchClock += dt
    val wallMs = System.nanoTime() / 1_000_000
    TouchTargets.expire(touchFrames, touchClock, wallMs)
    if (headPose.position.size < 3) return
    val eye = worldToScene(headPose.position) ?: return
    val centers =
      DoubleArray(dynamicBodies.size * 3) { translation[dynamicBodies[it / 3].nodeIndex * 3 + it % 3] }
    touchFrames.addLast(TouchTargets.Frame(touchClock, eye, centers, wallMs))
  }

  /** Physics runs in scene space, before the root transform. */
  private fun worldToScene(p: FloatArray): DoubleArray? {
    val inv = DoubleArray(16)
    if (!XRSpatialMath.mat4Invert(root, inv)) return null
    return XRSpatialMath.transformPoint(
      inv,
      p[0].toDouble(),
      p[1].toDouble(),
      p[2].toDouble(),
      DoubleArray(3),
    )
  }

  /** The body a tap at world point [hitPoint] was probably aimed at, or `null`. */
  private fun bodyNearTouch(hitPoint: FloatArray?): PhysicsBody? {
    if (hitPoint == null || hitPoint.size < 3) return null
    // Stepping may have been paused since the frames were recorded; expire
    // them in wall time too, not only by the simulation clock.
    TouchTargets.expire(touchFrames, touchClock, System.nanoTime() / 1_000_000)
    val point = worldToScene(hitPoint) ?: return null
    val i =
      TouchTargets.bodyNear(
        touchFrames,
        point,
        DoubleArray(dynamicBodies.size) { dynamicBodies[it].radius },
        touchBlockers,
      ) {
        val node = dynamicBodies[it].nodeIndex
        !grabbed[node] && isEffectivelyVisible(node)
      }
    return dynamicBodies.getOrNull(i)
  }

  /** Composes the local+ancestor matrix of node [i] without [rootTransform] into [out]. */
  private fun sceneMatrix(i: Int, out: DoubleArray) {
    localMatrix(i, out)
    var cur = parent[i]
    var d = 0
    while (cur >= 0 && d < 128) {
      localMatrix(cur, mB)
      XRSpatialMath.mat4Multiply(mB, out, mC)
      mC.copyInto(out)
      cur = parent[cur]
      d++
    }
  }

  private fun localMatrix(i: Int, out: DoubleArray) {
    for (k in 0 until 3) tmpT[k] = translation[i * 3 + k]
    for (k in 0 until 4) tmpQ[k] = rotation[i * 4 + k]
    for (k in 0 until 3) tmpS[k] = scale[i * 3 + k]
    XRSpatialMath.mat4FromTRS(tmpT, tmpQ, tmpS, out)
  }

  /** Composes the scene-space matrix of node [i] into [out]. */
  private fun worldMatrix(i: Int, out: DoubleArray) {
    localMatrix(i, out)
    var cur = parent[i]
    var d = 0
    while (cur >= 0 && d < 128) {
      localMatrix(cur, mB)
      XRSpatialMath.mat4Multiply(mB, out, mC)
      mC.copyInto(out)
      cur = parent[cur]
      d++
    }
    if (!rootIsIdentity) {
      XRSpatialMath.mat4Multiply(root, out, mC)
      mC.copyInto(out)
    }
  }

  /**
   * Sets node [i] to scene-space position [pos] and (optionally) scene-space rotation [quat],
   * keeping its local scale.
   */
  private fun setWorldPose(i: Int, pos: DoubleArray, quat: DoubleArray?) {
    val p = parent[i]
    if (p < 0 && rootIsIdentity) {
      for (k in 0 until 3) translation[i * 3 + k] = pos[k]
      if (quat != null) for (k in 0 until 4) rotation[i * 4 + k] = quat[k]
    } else {
      // Convert through the parent's world matrix (the scene root for root nodes).
      if (p < 0) root.copyInto(mA) else worldMatrix(p, mA)
      if (!XRSpatialMath.mat4Invert(mA, mB)) return
      val local = XRSpatialMath.transformPoint(mB, pos[0], pos[1], pos[2], localScratch)
      for (k in 0 until 3) translation[i * 3 + k] = local[k]
      if (quat != null) {
        val pq = XRSpatialMath.extractQuaternion(mA, pqScratch)
        pq[0] = -pq[0]
        pq[1] = -pq[1]
        pq[2] = -pq[2]
        val lq = XRSpatialMath.quatMultiply(pq, quat, lqScratch)
        normalizeQuatInto(lq)
        for (k in 0 until 4) rotation[i * 4 + k] = lq[k]
      }
    }
    markTransform(i)
  }

  // =============================================================================================
  // Notification
  // =============================================================================================

  private fun flush() {
    if (!anyDirty) return
    val l = listener
    for (i in 0 until nodeCount) {
      if (dirtyTransform[i]) {
        dirtyTransform[i] = false
        if (l != null) {
          for (k in 0 until 3) sT[k] = translation[i * 3 + k].toFloat()
          for (k in 0 until 4) sR[k] = rotation[i * 4 + k].toFloat()
          for (k in 0 until 3) sS[k] = scale[i * 3 + k].toFloat()
          l.onNodeTransformChanged(i, sT, sR, sS)
        }
      }
      if (dirtyVisibility[i]) {
        dirtyVisibility[i] = false
        l?.onVisibilityChanged(i, visible[i])
      }
    }
    for (i in 0 until materialCount) {
      if (dirtyMaterial[i]) {
        dirtyMaterial[i] = false
        if (l != null) {
          for (k in 0 until 4) sBase[k] = baseColor[i * 4 + k].toFloat()
          for (k in 0 until 3) sEmissive[k] = emissive[i * 3 + k].toFloat()
          l.onMaterialChanged(i, sBase, sEmissive, metallic[i].toFloat(), roughness[i].toFloat())
          l.onAlphaCutoffChanged(i, alphaCutoff[i].toFloat())
        }
      }
      if (dirtyTsl[i]) {
        dirtyTsl[i] = false
        val buf = tslBuffers[i]
        if (l != null && buf != null) {
          l.onTslUniformsChanged(i, buf.copyOf())
        }
      }
    }
    anyDirty = false
  }

  private inline fun guard(block: () -> Unit) {
    try {
      block()
    } catch (e: RuntimeException) {
      // Malformed graphs must never crash the host render loop.
    } catch (e: StackOverflowError) {
      // Defensive: recursion is bounded, but never let a hostile graph kill the render thread.
    } catch (e: OutOfMemoryError) {
      // Allocation sizes are bounded by the graph limits; treat exhaustion as a failed call.
    }
  }

  private fun readNodeTrs(i: Int, node: Map<String, Any?>) {
    val t = MiniJson.asList(node["translation"])
    val r = MiniJson.asList(node["rotation"])
    val s = MiniJson.asList(node["scale"])
    val m = MiniJson.asList(node["matrix"])
    if (t == null && r == null && s == null && m != null && m.size == 16) {
      val mat = DoubleArray(16) { numOr(m[it], if (it % 5 == 0) 1.0 else 0.0) }
      for (k in 0 until 3) translation[i * 3 + k] = mat[12 + k]
      val sc = XRSpatialMath.extractScale(mat)
      val q = XRSpatialMath.extractQuaternion(mat)
      for (k in 0 until 3) scale[i * 3 + k] = sc[k]
      for (k in 0 until 4) rotation[i * 4 + k] = q[k]
      return
    }
    if (t != null) for (k in 0 until 3) translation[i * 3 + k] = numOr(t.getOrNull(k), 0.0)
    if (r != null) {
      for (k in 0 until 4) q4a[k] = numOr(r.getOrNull(k), if (k == 3) 1.0 else 0.0)
      normalizeQuatInto(q4a)
      for (k in 0 until 4) rotation[i * 4 + k] = q4a[k]
    }
    if (s != null) for (k in 0 until 3) scale[i * 3 + k] = numOr(s.getOrNull(k), 1.0)
  }

  /**
   * Feeds a GPU-paced frame duration (ms) into [adaptiveQuality], syncing [getPerfStats]
   * (`qualityTier`, `dynamicDprScale`) and firing [onQualityChange] when the tier or DPR changes.
   */
  fun recordAdaptiveFrame(
    frameMs: Double,
    interactive: Boolean,
    nowSec: Double,
    deviceDpr: Double = 2.0,
    minRenderScale: Double = 0.5,
    hints: AdaptiveEffectHints = AdaptiveEffectHints(),
  ): AdaptiveQualityStepResult {
    val res =
      adaptiveQuality.recordFrame(
        sampleMs = frameMs,
        interactive = interactive,
        nowSec = nowSec,
        baseDpr = deviceDpr,
        minRenderScale = minRenderScale,
        hints = hints,
      )
    perfQualityTier = res.state.tier
    perfDynamicDprScale = res.state.dprScale
    if (res.changed || res.dprChanged) {
      onQualityChange?.invoke(res)
    }
    return res
  }

  /** Restores crisp Tier 0 once the 250 ms idle settle debounce has elapsed without interaction. */
  fun checkAdaptiveSettle(nowSec: Double, interactive: Boolean = false): AdaptiveQualityStepResult {
    val res = adaptiveQuality.settleIfDue(nowSec = nowSec, interactive = interactive)
    perfQualityTier = res.state.tier
    perfDynamicDprScale = res.state.dprScale
    if (res.changed || res.dprChanged) {
      onQualityChange?.invoke(res)
    }
    return res
  }

  /** Enables or disables automatic adaptive quality degradation (disabling restores Tier 0). */
  fun setAdaptiveQualityEnabled(enabled: Boolean) {
    val res = adaptiveQuality.setEnabled(enabled)
    perfQualityTier = res.state.tier
    perfDynamicDprScale = res.state.dprScale
    if (res.changed || res.dprChanged) {
      onQualityChange?.invoke(res)
    }
  }

  /** Returns the effective adaptive quality state (forced to Tier 0 while [capturing] is `true`). */
  fun getAdaptiveQualityState(capturing: Boolean = false): AdaptiveQualityState =
    adaptiveQuality.effectiveState(capturing)

  /** Updates live host renderer telemetry reported by [getPerfStats]. */
  fun updatePerfMetrics(
    frameMs: Double? = null,
    renderSubmitMs: Double? = null,
    dpr: Double? = null,
    dynamicDprScale: Double? = null,
    drawCalls: Int? = null,
    triangles: Int? = null,
    textures: Int? = null,
    geometries: Int? = null,
    activeLights: Int? = null,
    shadowCastingLights: Int? = null,
    shadowBakeCount: Int? = null,
    shadowInvalidationCount: Int? = null,
    activeMirrors: Int? = null,
    qualityTier: Int? = null,
    qualityPreset: String? = null,
    backend: String? = null,
  ) {
    if (frameMs != null && frameMs.isFinite() && frameMs >= 0.0) perfFrameTimeEmaMs = frameMs
    if (renderSubmitMs != null && renderSubmitMs.isFinite() && renderSubmitMs >= 0.0) {
      perfRenderSubmitMs = renderSubmitMs
    }
    if (dpr != null && dpr.isFinite() && dpr > 0.0) perfDpr = dpr
    if (dynamicDprScale != null && dynamicDprScale.isFinite() && dynamicDprScale > 0.0) {
      perfDynamicDprScale = dynamicDprScale
    }
    if (drawCalls != null) perfDrawCalls = Math.max(0, drawCalls)
    if (triangles != null) perfTriangles = Math.max(0, triangles)
    if (textures != null) perfTextures = Math.max(0, textures)
    if (geometries != null) perfGeometries = Math.max(0, geometries)
    if (activeLights != null) perfActiveLights = Math.max(0, activeLights)
    if (shadowCastingLights != null) perfShadowCastingLights = Math.max(0, shadowCastingLights)
    if (shadowBakeCount != null) perfShadowBakeCount = Math.max(0, shadowBakeCount)
    if (shadowInvalidationCount != null) {
      perfShadowInvalidationCount = Math.max(0, shadowInvalidationCount)
    }
    if (activeMirrors != null) perfActiveMirrors = Math.max(0, activeMirrors)
    if (qualityTier != null) perfQualityTier = Math.max(0, qualityTier)
    if (qualityPreset != null) perfQualityPreset = qualityPreset
    if (backend != null) perfBackend = backend
  }

  /** Returns a lightweight snapshot of live performance metrics (Web `getPerfStats()` parity). */
  fun getPerfStats(): PerfStats {
    val fps = if (perfFrameTimeEmaMs > 0.0) 1000.0 / perfFrameTimeEmaMs else 0.0
    return PerfStats(
      fps = fps,
      frameMs = perfFrameTimeEmaMs,
      renderSubmitMs = perfRenderSubmitMs,
      dpr = perfDpr,
      dynamicDprScale = perfDynamicDprScale,
      drawCalls = perfDrawCalls,
      triangles = perfTriangles,
      textures = perfTextures,
      geometries = perfGeometries,
      activeLights = perfActiveLights,
      shadowCastingLights = perfShadowCastingLights,
      shadowBakeCount = perfShadowBakeCount,
      shadowInvalidationCount = perfShadowInvalidationCount,
      activeMirrors = perfActiveMirrors,
      qualityTier = perfQualityTier,
      qualityPreset = perfQualityPreset,
      backend = perfBackend,
    )
  }

  companion object {
    /** Maximum number of selected mesh names retained by [parseSelectedMeshes]. */
    const val MAX_SELECTED_MESHES = 50

    /**
     * Parses a `selected-meshes` attribute value matching Web and iOS: empty/whitespace/null
     * returns empty; a value whose trimmed form starts with `[` is parsed as a JSON array of
     * strings (malformed JSON returns empty); any other value is kept as a single literal mesh
     * name so spaces and commas remain lossless.
     */
    @JvmStatic
    fun parseSelectedMeshes(raw: String?): List<String> {
      if (raw == null) return emptyList()
      val trimmed = raw.trim()
      if (trimmed.isEmpty()) return emptyList()
      if (trimmed.startsWith("[")) {
        val arr = MiniJson.asList(MiniJson.parseOrNull(raw)) ?: return emptyList()
        val out = ArrayList<String>(arr.size.coerceAtMost(MAX_SELECTED_MESHES))
        val seen = HashSet<String>()
        for (item in arr) {
          val s = (item as? String)?.take(200) ?: continue
          if (s.isNotEmpty() && seen.add(s)) {
            out.add(s)
            if (out.size >= MAX_SELECTED_MESHES) break
          }
        }
        return out
      }
      return listOf(raw.take(200))
    }

    /** Maximum number of nodes permitted in a single behavior graph. */
    const val MAX_GRAPH_NODES = 1024

    /** Maximum number of state variables permitted in a single graph. */
    const val MAX_VARIABLES = 256

    /** Maximum synchronous flow steps executed per event invocation. */
    const val MAX_STEPS_PER_INVOCATION = 2048

    /** Maximum concurrent property / variable tweens. */
    const val MAX_ACTIVE_TWEENS = 128

    /** Maximum concurrent scheduled delays. */
    const val MAX_ACTIVE_DELAYS = 64

    /**
     * Maximum value-socket evaluations (memo misses) per top-level invocation. Shared with Web
     * `MAX_EVALS_PER_INVOCATION`, Rust `sim.rs` and iOS.
     */
    const val MAX_EVALS_PER_INVOCATION = 10_000

    /** Maximum nested value-node evaluation depth. Shared with Web, Rust `sim.rs` and iOS. */
    const val MAX_EVAL_DEPTH = 128

    /** Maximum glTF nodes accepted by a session. */
    const val MAX_NODES = 65_536

    /** Maximum glTF materials accepted by a session. */
    const val MAX_MATERIALS = 65_536

    /** Maximum value / flow sockets retained per graph node. */
    const val MAX_SOCKETS_PER_NODE = 64

    private const val MAX_FOR_DEPTH = 8
    private const val MAX_EVENT_NESTING_DEPTH = 16
    private const val MAX_SAFE_INTEGER = 9007199254740991.0

    /** Pointer segments rejected to mirror the web VM's prototype-pollution guard. */
    @JvmField val FORBIDDEN_SEGMENTS: Set<String> = setOf("__proto__", "constructor", "prototype")

    private val SELECT_OPS = setOf("pointer/onSelect", "event/onSelect", "scene/onSelect")
    private val HOVER_IN_OPS = setOf("pointer/onHoverIn", "event/onHoverIn", "scene/onHoverIn")
    private val HOVER_OUT_OPS = setOf("pointer/onHoverOut", "event/onHoverOut", "scene/onHoverOut")
    /** Sentinel: a hover / select trigger without a target node (matches any node). */
    private val NO_TARGET = Any()
    private val COMBINE_KEYS = arrayOf("a", "b", "c", "d")
    private val TEMPLATE = Regex("\\{([a-zA-Z0-9_]+)\\}")

    private const val K_T = 0
    private const val K_R = 1
    private const val K_S = 2
    private const val K_VIS = 3
    private const val K_BASE = 4
    private const val K_MET = 5
    private const val K_ROUGH = 6
    private const val K_EMIS = 7
    private const val K_ALPHA = 8
    private const val K_EMIS_STR = 9

    private val EMPTY_NODE =
      GNode(
        "",
        emptyMap(),
        emptyMap(),
        emptyMap(),
        emptyList(),
        emptyList(),
        isEventLike = false,
        staticPointer = null,
      )

    private val MAX_FN: (Double, Double) -> Double = { x, y -> jsMax(x, y) }
    private val MIN_FN: (Double, Double) -> Double = { x, y -> jsMin(x, y) }

    private val UNARY_MATH: Map<String, (Double) -> Double> =
      mapOf(
        "neg" to { x -> -x },
        "abs" to { x -> Math.abs(x) },
        "sign" to { x -> Math.signum(x) },
        "floor" to { x -> Math.floor(x) },
        "ceil" to { x -> Math.ceil(x) },
        "round" to { x -> Math.floor(x + 0.5) },
        "trunc" to { x -> trunc(x) },
        "fract" to { x -> x - Math.floor(x) },
        "sqrt" to { x -> Math.sqrt(Math.max(0.0, x)) },
        "cbrt" to { x -> Math.cbrt(x) },
        "exp" to { x -> Math.exp(x) },
        "log" to { x -> if (x > 0) Math.log(x) else 0.0 },
        "sin" to { x -> Math.sin(x) },
        "cos" to { x -> Math.cos(x) },
        "tan" to { x -> Math.tan(x) },
        "asin" to { x -> Math.asin(Math.max(-1.0, Math.min(1.0, x))) },
        "acos" to { x -> Math.acos(Math.max(-1.0, Math.min(1.0, x))) },
        "atan" to { x -> Math.atan(x) },
        "rad" to { x -> x * Math.PI / 180 },
        "deg" to { x -> x * 180 / Math.PI },
        "saturate" to { x -> Math.max(0.0, Math.min(1.0, x)) },
      )

    private val BINARY_MATH: Map<String, (Double, Double) -> Double> =
      mapOf(
        "add" to { x, y -> x + y },
        "sub" to { x, y -> x - y },
        "mul" to { x, y -> x * y },
        "div" to { x, y -> if (Math.abs(y) < 1e-12) 0.0 else x / y },
        "rem" to { x, y -> if (Math.abs(y) < 1e-12) 0.0 else x % y },
        "mod" to { x, y -> if (Math.abs(y) < 1e-12) 0.0 else x % y },
        "min" to MIN_FN,
        "max" to MAX_FN,
        "pow" to { x, y -> Math.pow(x, y) },
        "atan2" to { x, y -> Math.atan2(x, y) },
      )

    /** Builds a session from a binary glTF (`.glb`) buffer. */
    @JvmStatic
    fun fromGlb(glb: ByteBuffer): XRLiveRuntimeSession {
      val json =
        XRLiveSceneCoreHelper.extractGlbJsonChunk(glb)
          ?: throw IllegalArgumentException("XRLiveRuntimeSession: not a valid .glb")
      val session = XRLiveRuntimeSession(json)
      // Only drop superseded fallback clips when this session actually runs an onTick graph.
      val ptrPlayer =
        KhrAnimationPointerPlayer.fromGlb(glb, skipSuperseded = session.hasOnTickInteractivity)
      if (ptrPlayer != null) {
        // Apply the pointer tracks of the clip the session autoplays (never another clip's).
        ptrPlayer.defaultAnimIndex = session.defaultAutoplayAnimationIndex ?: -1
        session.pointerAnimPlayer = ptrPlayer
        for (w in ptrPlayer.warnings) {
          try {
            android.util.Log.w("XRLiveRuntimeSession", w)
          } catch (_: Throwable) {
            // Host JVM unit tests use stubbed android.util.Log.
          }
        }
        val pd = ptrPlayer.clipFor()?.duration ?: 0.0
        if (pd > session.animationDuration) {
          session.setAnimationDuration(pd)
        }
      }
      return session
    }

    /**
     * Validates and splits an RFC 6901 JSON pointer, rejecting empty and prototype-pollution
     * segments (port of `parseSafeGltfPointer()`). Returns `null` when rejected.
     */
    @JvmStatic
    fun parseSafePointer(pointer: String): List<String>? {
      if (!pointer.startsWith("/")) return null
      val out = ArrayList<String>(6)
      for (raw in pointer.substring(1).split('/')) {
        val seg = raw.replace("~1", "/").replace("~0", "~")
        if (seg.isEmpty() || seg in FORBIDDEN_SEGMENTS || raw in FORBIDDEN_SEGMENTS) return null
        out.add(seg)
      }
      return out
    }

    private fun parseIdx(seg: String, max: Int): Int {
      if (seg.isEmpty() || seg.length > 9 || !seg.all { it in '0'..'9' }) return -1
      val idx = seg.toInt()
      return if (idx < max) idx else -1
    }

    private fun jsMax(x: Double, y: Double): Double =
      if (x.isNaN() || y.isNaN()) Double.NaN else Math.max(x, y)

    private fun jsMin(x: Double, y: Double): Double =
      if (x.isNaN() || y.isNaN()) Double.NaN else Math.min(x, y)

    private fun trunc(x: Double): Double = if (x < 0) Math.ceil(x) else Math.floor(x)

    private fun clamp01(v: Double): Double = Math.max(0.0, Math.min(1.0, v))

    /**
     * `Math.hypot` over [a] (or over `a - b`), scaled to avoid overflow; `NaN` elements count 0.
     */
    private fun hypot(a: DoubleArray, b: DoubleArray?): Double {
      var max = 0.0
      for (i in a.indices) {
        val v = Math.abs(numZ(a[i]) - if (b != null) numZ(b.getOrElse(i) { 0.0 }) else 0.0)
        if (v > max) max = v
      }
      if (max == 0.0 || max.isInfinite() || max.isNaN()) return max
      var sum = 0.0
      for (i in a.indices) {
        val v = (numZ(a[i]) - if (b != null) numZ(b.getOrElse(i) { 0.0 }) else 0.0) / max
        sum += v * v
      }
      return max * Math.sqrt(sum)
    }

    /** `num()` for an array element: finite value or [fb]. */
    private fun numD(x: Double, fb: Double = 0.0): Double = if (x.isFinite()) x else fb

    /** JavaScript `(x || 0)` for numbers. */
    private fun numZ(x: Double): Double = if (x.isNaN()) 0.0 else x

    private fun numOr(v: Any?, fb: Double): Double {
      val d = (v as? Number)?.toDouble() ?: return fb
      return if (d.isFinite()) d else fb
    }

    /** Integral JSON number -> index, else `-1`. */
    private fun intIndex(v: Any?): Int {
      val d = (v as? Number)?.toDouble() ?: return -1
      return if (d == Math.rint(d) && d >= 0 && d < Int.MAX_VALUE) d.toInt() else -1
    }

    /** JavaScript `Number(v)` for VM values. */
    private fun jsNumber(v: Any?): Double =
      when (v) {
        null -> Double.NaN
        is Double -> v
        is Boolean -> if (v) 1.0 else 0.0
        is String -> {
          val s = v.trim()
          val last = s.lastOrNull()
          when {
            s.isEmpty() -> 0.0
            last == 'd' || last == 'D' || last == 'f' || last == 'F' -> Double.NaN
            else -> s.toDoubleOrNull() ?: Double.NaN
          }
        }
        is DoubleArray -> if (v.isEmpty()) 0.0 else if (v.size == 1) v[0] else Double.NaN
        else -> Double.NaN
      }

    /** JavaScript `String(v)` for VM values. */
    private fun jsString(v: Any?): String =
      when (v) {
        null -> "undefined"
        is Double -> MiniJson.formatNumber(v)
        is Boolean -> v.toString()
        is String -> v
        is DoubleArray -> v.joinToString(",") { MiniJson.formatNumber(it) }
        else -> v.toString()
      }

    /** Unwraps `{value: x}` configuration wrappers and single-element spec-style arrays. */
    private fun unwrapCfg(raw: Any?): Any? {
      val m = MiniJson.asMap(raw)
      val v = if (m != null && m.containsKey("value")) m["value"] else raw
      val l = v as? List<*>
      return if (l != null && l.size == 1 && (l[0] is String || l[0] is Double)) l[0] else v
    }

    private fun readCfgRaw(config: Map<String, Any?>, k: String): Any? =
      if (k in FORBIDDEN_SEGMENTS || !config.containsKey(k)) null else unwrapCfg(config[k])

    /** Converts decoded JSON / host values to VM values. */
    internal fun toVm(v: Any?): Any? =
      when (v) {
        null -> null
        is Double -> v
        is Number -> v.toDouble()
        is Boolean -> v
        is String -> v
        is DoubleArray -> v.copyOf()
        is FloatArray -> DoubleArray(v.size) { v[it].toDouble() }
        is IntArray -> DoubleArray(v.size) { v[it].toDouble() }
        is List<*> ->
          DoubleArray(v.size) {
            when (val e = v[it]) {
              is Number -> e.toDouble()
              is Boolean -> if (e) 1.0 else 0.0
              else -> Double.NaN
            }
          }
        else -> null
      }

    private fun normalizeQuatInto(q: DoubleArray) {
      val l = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3])
      if (l > 1e-8 && l.isFinite()) {
        for (k in 0 until 4) q[k] /= l
      } else {
        q[0] = 0.0
        q[1] = 0.0
        q[2] = 0.0
        q[3] = 1.0
      }
    }
  }
}

/** Lightweight snapshot of live rendering performance metrics (Web `PerfStats` parity). */
data class PerfStats(
  val fps: Double = 0.0,
  val frameMs: Double = 0.0,
  val renderSubmitMs: Double = 0.0,
  val dpr: Double = 1.0,
  val dynamicDprScale: Double = 1.0,
  val drawCalls: Int = 0,
  val triangles: Int = 0,
  val textures: Int = 0,
  val geometries: Int = 0,
  val activeLights: Int = 0,
  val shadowCastingLights: Int = 0,
  val shadowBakeCount: Int = 0,
  val shadowInvalidationCount: Int = 0,
  val activeMirrors: Int = 0,
  val qualityTier: Int = 0,
  val qualityPreset: String = "auto",
  val backend: String = "filament",
)

/** AR tracking state (`<model-viewer>` `ar-tracking` parity). */
enum class ARTrackingStatus(val wireValue: String) {
  TRACKING("tracking"),
  NOT_TRACKING("not-tracking"),
}

/** Declarative `<extra-model>` specification (`<model-viewer>` v4.4.0 multi-model parity). */
class ExtraModelSpec(
  val id: String,
  val src: String,
  offset: DoubleArray = doubleArrayOf(0.0, 0.0, 0.0),
  orientation: DoubleArray = doubleArrayOf(0.0, 0.0, 0.0),
  scale: DoubleArray = doubleArrayOf(1.0, 1.0, 1.0),
  val animationName: String? = null,
  animationDuration: Double = 0.0,
  val background: Boolean = false,
  localBoundsMin: DoubleArray = doubleArrayOf(-0.5, -0.5, -0.5),
  localBoundsMax: DoubleArray = doubleArrayOf(0.5, 0.5, 0.5),
) {
  val offset: DoubleArray = offset.copyOf(3)
  val orientation: DoubleArray = orientation.copyOf(3)
  val scale: DoubleArray = DoubleArray(3) { i -> if (i < scale.size) scale[i] else 1.0 }
  val animationDuration: Double = if (animationDuration.isFinite() && animationDuration > 0.0) animationDuration else 0.0
  val localBoundsMin: DoubleArray = localBoundsMin.copyOf(3)
  val localBoundsMax: DoubleArray = localBoundsMax.copyOf(3)

  /** Quaternion `[x, y, z, w]` matching `<model-viewer>` YXZ Euler (`roll, pitch, yaw`). */
  fun quaternion(): DoubleArray {
    val roll = orientation[0]
    val pitch = orientation[1]
    val yaw = orientation[2]
    val c1 = Math.cos(pitch * 0.5)
    val s1 = Math.sin(pitch * 0.5)
    val c2 = Math.cos(yaw * 0.5)
    val s2 = Math.sin(yaw * 0.5)
    val c3 = Math.cos(roll * 0.5)
    val s3 = Math.sin(roll * 0.5)
    return doubleArrayOf(
      s1 * c2 * c3 + c1 * s2 * s3,
      c1 * s2 * c3 - s1 * c2 * s3,
      c1 * c2 * s3 - s1 * s2 * c3,
      c1 * c2 * c3 + s1 * s2 * s3,
    )
  }

  private fun rotateVec(q: DoubleArray, vx: Double, vy: Double, vz: Double): DoubleArray {
    val qx = q[0]
    val qy = q[1]
    val qz = q[2]
    val qw = q[3]
    val tx = 2.0 * (qy * vz - qz * vy)
    val ty = 2.0 * (qz * vx - qx * vz)
    val tz = 2.0 * (qx * vy - qy * vx)
    return doubleArrayOf(
      vx + qw * tx + (qy * tz - qz * ty),
      vy + qw * ty + (qz * tx - qx * tz),
      vz + qw * tz + (qx * ty - qy * tx),
    )
  }

  fun transformPoint(p: DoubleArray): DoubleArray {
    val q = quaternion()
    val r = rotateVec(q, p[0] * scale[0], p[1] * scale[1], p[2] * scale[2])
    return doubleArrayOf(r[0] + offset[0], r[1] + offset[1], r[2] + offset[2])
  }

  fun transformNormal(n: DoubleArray): DoubleArray {
    val nx = if (Math.abs(scale[0]) > 1e-12) n[0] / scale[0] else n[0]
    val ny = if (Math.abs(scale[1]) > 1e-12) n[1] / scale[1] else n[1]
    val nz = if (Math.abs(scale[2]) > 1e-12) n[2] / scale[2] else n[2]
    val r = rotateVec(quaternion(), nx, ny, nz)
    val len = Math.sqrt(r[0] * r[0] + r[1] * r[1] + r[2] * r[2])
    return if (len > 1e-12) doubleArrayOf(r[0] / len, r[1] / len, r[2] / len) else doubleArrayOf(0.0, 1.0, 0.0)
  }

  fun worldBounds(): Pair<DoubleArray, DoubleArray> {
    val lo = doubleArrayOf(Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY)
    val hi = doubleArrayOf(Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY)
    for (mask in 0 until 8) {
      val corner =
        doubleArrayOf(
          if ((mask and 1) != 0) localBoundsMax[0] else localBoundsMin[0],
          if ((mask and 2) != 0) localBoundsMax[1] else localBoundsMin[1],
          if ((mask and 4) != 0) localBoundsMax[2] else localBoundsMin[2],
        )
      val wp = transformPoint(corner)
      for (k in 0 until 3) {
        if (wp[k] < lo[k]) lo[k] = wp[k]
        if (wp[k] > hi[k]) hi[k] = wp[k]
      }
    }
    return lo to hi
  }
}
