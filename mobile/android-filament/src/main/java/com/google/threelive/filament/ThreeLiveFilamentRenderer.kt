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

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Choreographer
import android.view.GestureDetector
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import com.google.android.filament.Box
import com.google.android.filament.Camera
import com.google.android.filament.ColorGrading
import com.google.android.filament.Engine
import com.google.android.filament.EntityManager
import com.google.android.filament.Filament
import com.google.android.filament.IndexBuffer
import com.google.android.filament.IndirectLight
import com.google.android.filament.LightManager
import com.google.android.filament.Material
import com.google.android.filament.MaterialInstance
import com.google.android.filament.RenderableManager
import com.google.android.filament.Renderer
import com.google.threelive.RenderScalePolicy
import com.google.android.filament.Scene
import com.google.android.filament.Skybox
import com.google.android.filament.SwapChain
import com.google.android.filament.Texture
import com.google.android.filament.TextureSampler
import com.google.android.filament.ToneMapper
import com.google.android.filament.VertexBuffer
import com.google.android.filament.Viewport
import com.google.android.filament.gltfio.AssetLoader
import com.google.android.filament.gltfio.FilamentAsset
import com.google.android.filament.gltfio.FilamentInstance
import com.google.android.filament.gltfio.Gltfio
import com.google.android.filament.gltfio.ResourceLoader
import com.google.android.filament.gltfio.UbershaderProvider
import com.google.threelive.AnimationBlendController
import com.google.threelive.AnimationClipDescriptor
import com.google.threelive.AnimationCrossfade
import com.google.threelive.AnimationTransportController
import com.google.threelive.AppendAnimationOptions
import com.google.threelive.CapturedFrame
import com.google.threelive.DetachAnimationOptions
import com.google.threelive.GltfSceneIndex
import com.google.threelive.LightMapMoodEntry
import com.google.threelive.MaterialPickResult
import com.google.threelive.MaterialPicker
import com.google.threelive.MiniJson
import com.google.threelive.OrbitCameraState
import com.google.threelive.OrbitKeyboardController
import com.google.threelive.PlanarMirrorOccluderCullMode
import com.google.threelive.SplatParser
import com.google.threelive.ThreeLiveAnimationSnapshot
import com.google.threelive.ThreeLiveCameraOptions
import com.google.threelive.ThreeLiveSceneCameraOptions
import com.google.threelive.ThreeLivePick
import com.google.threelive.ThreeLivePointer
import com.google.threelive.ThreeLiveRenderer
import com.google.threelive.ThreeLiveRendererListener
import com.google.threelive.TslMaterialCompiler
import com.google.threelive.TslValidatedGraph
import com.google.threelive.XRLiveSceneCoreHelper
import com.google.threelive.XRProjectedScreenPoint
import com.google.threelive.XRSpatialMath
import com.google.threelive.XRSpatialPanelMath
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors

/**
 * [ThreeLiveRenderer] backed by Filament and gltfio.
 *
 * Renders the loaded GLB with an orbit camera matching the web viewer, maps glTF nodes to gltfio
 * entities for runtime transform / visibility / material changes, plays glTF animations, picks with
 * `View.pick`, and draws dynamic meshes for spatial features. Every method must be called on the
 * main thread (Filament is not thread-safe).
 */
class ThreeLiveFilamentRenderer(context: Context) : ThreeLiveRenderer {

  override var listener: ThreeLiveRendererListener? = null

  /** The orbit camera model (exposed for hosts that drive the camera themselves). */
  val orbit: OrbitCameraState = OrbitCameraState()
  val orbitKeyboard: OrbitKeyboardController = OrbitKeyboardController()

  /** Uniform scale multiplier applied to the loaded glTF model root (e.g. for AR scale presets). */
  var modelScale: Float = 1.0f

  /** Active tone-mapping mode (`"neutral"`, `"aces"`, `"agx"`, `"reinhard"`, or `"none"`). */
  var toneMappingMode: String = "neutral"
    private set

  /** Active host exposure multiplier (parity with `<three-live exposure>`, default `1.0`). */
  var exposure: Float = 1.0f
    private set

  /** Active depth shadow-map mode (`"auto"`, `"pcf"`, `"pcss"`, or `"off"`). */
  var shadowMapsMode: String = "auto"
    private set

  /** Active ambient-occlusion mode (`"off"`, `"gtao"`, `"bake"`, or `"auto"`). */
  var ambientOcclusionMode: String = "off"
    private set

  private var aoIntensity: Float = 1.0f
  private var aoRadius: Float = 0.3f
  private var aoQuality: String = "medium"
  private var hasExplicitAoQuality: Boolean = false
  /** Active screen-space contact-shadow mode (`"off"`, `"on"`, or `"auto"`). */
  var contactShadowsMode: String = "off"
    private set
  private var contactShadowDistance: Float = 0.3f
  private var contactShadowIntensity: Float = 0.55f
  private var hasExplicitBloom: Boolean = false
  private var maxDprOverride: Float? = null
  private var textureAnisotropyOverride: Int? = null
  private var maxLocalShadowLightsOverride: Int? = null
  private var adaptiveQualityState: com.google.threelive.AdaptiveQualityState =
    com.google.threelive.AdaptiveQualityState.FULL
  private var lastDynResScale: Float = -1f

  /** Active declarative rendering quality preset (parity with `<three-live quality>`). */
  var qualityPreset: com.google.threelive.QualityPreset = RenderScalePolicy.DEFAULT_QUALITY_PRESET
    private set

  /** Maximum device pixel ratio cap (parity with `<three-live max-dpr>`, default `2.0`). */
  var maxDpr: Float = RenderScalePolicy.DEFAULT_MAX_DPR.toFloat()
    private set

  /** Maximum sampler anisotropy cap (parity with `<three-live texture-anisotropy>`, default `8`). */
  var textureAnisotropy: Int = RenderScalePolicy.DEFAULT_TEXTURE_ANISOTROPY
    private set

  /** Last host clear color (sRGB), re-applied when the tone mapper changes. */
  private var lastClearSrgb: FloatArray? = null

  private val appContext = context.applicationContext
  private val engine: Engine
  private val renderer: Renderer
  private val scene: Scene
  private val filamentView: com.google.android.filament.View
  private var colorGrading: ColorGrading
  private val camera: Camera
  private val sunEntity: Int
  private val fillLightEntity: Int
  private val studioCubemap: Texture
  private val indirectLight: IndirectLight
  val adaptiveExposureController: com.google.threelive.AdaptiveExposureController =
    com.google.threelive.AdaptiveExposureController()
  val daylightController: com.google.threelive.DaylightController =
    com.google.threelive.DaylightController()
  private var daylightSkybox: Skybox? = null
  private var daylightSkyTexture: Texture? = null
  private val materialProvider: UbershaderProvider
  private val assetLoader: AssetLoader
  private val resourceLoader: ResourceLoader

  private var surfaceView: SurfaceView? = null
  private var swapChain: SwapChain? = null
  private var viewportWidth = 1
  private var viewportHeight = 1

  private var asset: FilamentAsset? = null
  private var sceneIndex: GltfSceneIndex? = null
  private var sceneBoundsMin: FloatArray? = null
  private var sceneBoundsMax: FloatArray? = null
  private var nodeEntities = IntArray(0)
  private val entityToNode = HashMap<Int, Int>()
  private var pointerTargets = PointerTargets(emptyList())
  private val hiddenEntities = HashSet<Int>()
  private val cutawayShadowSuppressed = HashSet<Int>()
  private var baseCastShadowByNode = BooleanArray(0)
  private var materialInstances: Array<MutableList<MaterialInstance>> = emptyArray()
  private val ownedTslMaterials = ArrayList<Material>()
  private val ownedTslInstances = ArrayList<MaterialInstance>()
  private var tslGraphsByIndex: Array<TslValidatedGraph?> = emptyArray()
  private var tslBuffersByIndex: Array<FloatArray?> = emptyArray()
  private var tslUsesFilamat: BooleanArray = BooleanArray(0)
  private var tslElapsedSec = 0f

  /** Whether [asset] was loaded instanced (and keeps its source data) for sim spawners. */
  private var instancedAsset = false

  /** A copy of a template node's subtree, from an extra gltfio instance of [asset]. */
  private class SimInstance(
    val template: Int,
    val entity: Int,
    val subtree: IntArray,
    val scale: FloatArray,
  ) {
    var visible = false
  }

  private val simInstances = HashMap<Int, SimInstance>()
  /** Removed instances kept for reuse (gltfio cannot destroy a single instance). */
  private val freeSimInstances = HashMap<Int, ArrayList<SimInstance>>()
  private var nextSimInstanceId = 1
  /** Original material instances of renderables showing the hit flash. */
  private val flashed = HashMap<Int, Array<MaterialInstance>>()

  private var playingAnimation: Int? = null
  /** Set by [setFallbackClipsSuperseded] while a live onTick graph supersedes fallback clips. */
  private var fallbackClipsSuperseded = false
  private var boneMatricesDirty = false
  private var animationTime = 0.0
  /** `animation-crossfade-duration` in milliseconds (default 300). */
  var animationCrossfadeDurationMs: Long = AnimationCrossfade.DEFAULT_MS
  private var fadeFromAnimation = -1
  private var fadeFromTime = 0.0
  private var fadeElapsedMs = 0.0
  private val animationBlend = AnimationBlendController()
  private val animationTransport = AnimationTransportController()
  private var transportExplicitlyControlled = false

  private val dynamicMeshes = HashMap<Int, DynamicMesh>()
  private var nextDynamicId = 1
  private var arSurfacePreviewEnabled = false
  private var arSurfaceGroundY = -0.95f
  private var arGridMeshId = -1
  private var arReticleMeshId = -1
  private var templateAsset: FilamentAsset? = null
  private var templateMaterial: MaterialInstance? = null
  private var overlayTemplateAsset: FilamentAsset? = null
  private var overlayTemplateMaterial: MaterialInstance? = null
  private var splatTemplateAsset: FilamentAsset? = null
  private var splatTemplateMaterial: MaterialInstance? = null
  private var compiledSplatMaterial: Material? = null
  private var gaussianTexture: Texture? = null
  private val hasFilamatAsset: Boolean =
    try {
      appContext.assets.open(SPLAT_FILAMAT_ASSET).close()
      true
    } catch (e: Throwable) {
      false
    }

  override val supportsGpuSplats: Boolean
    get() = hasFilamatAsset

  private val choreographer = Choreographer.getInstance()
  private val mainHandler = Handler(Looper.getMainLooper())
  private var lastFrameNanos = 0L
  private var pointerDown = false
  private var disposed = false

  private var pendingCapture: Pair<Int, (CapturedFrame?) -> Unit>? = null
  private var pendingPhotoCapture:
    Pair<com.google.threelive.CapturePhotoOptions, (com.google.threelive.CapturedPhoto?) -> Unit>? =
    null
  private var captureInFlight = false
  private val encoder = Executors.newSingleThreadExecutor { r ->
    Thread(r, "three-live-capture").apply { isDaemon = true }
  }
  private val cameraWorld = FloatArray(16)
  private val projScratch = DoubleArray(16)
  private val viewScratchD = DoubleArray(16)
  private val vpScratchD = DoubleArray(16)
  private val vpScratchF = FloatArray(16)
  private val nodeWorldScratchF = FloatArray(16)
  private val eye = DoubleArray(3)
  private val target = DoubleArray(3)
  private val rootMatrix = FloatArray(16)
  private val scratch16 = FloatArray(16)
  private val localShadowWorldXf = FloatArray(16)
  private var _maxLocalShadowLights: Int = RenderScalePolicy.DEFAULT_MAX_LOCAL_SHADOW_LIGHTS
  private val activeLocalShadowLightNodes = HashSet<Int>()
  private var lastLocalShadowCamPos: DoubleArray? = null

  /** Maximum simultaneous shadow-casting local punctual lights (`0..16`, default `4`). */
  val maxLocalShadowLights: Int
    get() = _maxLocalShadowLights

  /** Sets the maximum simultaneous shadow-casting local lights (`0..16`, default `4`). */
  fun setMaxLocalShadowLights(count: Int) {
    val next = RenderScalePolicy.clampMaxLocalShadowLights(count)
    maxLocalShadowLightsOverride = next
    if (next == _maxLocalShadowLights) return
    _maxLocalShadowLights = next
    lastLocalShadowCamPos = null
    if (!disposed) {
      applyShadowLightState()
    }
  }

  private val frameCallback =
    object : Choreographer.FrameCallback {
      override fun doFrame(frameTimeNanos: Long) {
        renderFrame(frameTimeNanos)
      }
    }

  init {
    Filament.init()
    Gltfio.init()
    engine = Engine.create()
    renderer = engine.createRenderer()
    scene = engine.createScene()
    filamentView = engine.createView()
    camera = engine.createCamera(engine.entityManager.create())
    filamentView.camera = camera
    filamentView.scene = scene
    colorGrading =
      ColorGrading.Builder().toneMapper(ToneMapper.PBRNeutralToneMapper()).build(engine)
    filamentView.colorGrading = colorGrading
    setClearColor(null)

    // Key directional light matching Web's default key light from (+0.5, +1.0, +0.8).
    sunEntity = EntityManager.get().create()
    LightManager.Builder(LightManager.Type.DIRECTIONAL)
      .color(1f, 0.99f, 0.97f)
      .intensity(SUN_LUX)
      .direction(-0.5f, -1.0f, -0.8f)
      .castShadows(true)
      .build(engine, sunEntity)
    scene.addEntity(sunEntity)

    // Cool studio fill light matching Web's studio fill lobe from (-0.85, +0.45, -0.35).
    fillLightEntity = EntityManager.get().create()
    LightManager.Builder(LightManager.Type.DIRECTIONAL)
      .color(0.85f, 0.92f, 1.0f)
      .intensity(FILL_LUX)
      .direction(0.85f, -0.45f, 0.35f)
      .castShadows(false)
      .build(engine, fillLightEntity)
    scene.addEntity(fillLightEntity)

    // Procedural studio reflection cubemap + 2-band SH sky/ground hemisphere irradiance matching
    // three-view.ts's getStudioRadiance(R, roughness) and envDiffuse gradient.
    studioCubemap = createStudioReflectionCubemap(engine)
    indirectLight =
      IndirectLight.Builder()
        .reflections(studioCubemap)
        .irradiance(2, STUDIO_IRRADIANCE_SH)
        .intensity(AMBIENT_LUX)
        .build(engine)
    scene.indirectLight = indirectLight

    materialProvider = UbershaderProvider(engine)
    assetLoader = AssetLoader(engine, materialProvider, EntityManager.get())
    resourceLoader = ResourceLoader(engine)
  }

  @SuppressLint("ClickableViewAccessibility")
  override fun createView(context: Context): View {
    surfaceView?.let {
      return it
    }
    val sv = SurfaceView(context)
    sv.holder.addCallback(
      object : SurfaceHolder.Callback {
        override fun surfaceCreated(holder: SurfaceHolder) {
          if (disposed) return
          swapChain?.let { engine.destroySwapChain(it) }
          swapChain = engine.createSwapChain(holder.surface)
          lastFrameNanos = 0L
          choreographer.postFrameCallback(frameCallback)
        }

        override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
          viewportWidth = width.coerceAtLeast(1)
          viewportHeight = height.coerceAtLeast(1)
          filamentView.viewport = Viewport(0, 0, viewportWidth, viewportHeight)
          arTracker?.onArViewport(viewportWidth, viewportHeight)
        }

        override fun surfaceDestroyed(holder: SurfaceHolder) {
          choreographer.removeFrameCallback(frameCallback)
          pendingCapture?.second?.invoke(null)
          pendingCapture = null
          pendingPhotoCapture?.second?.invoke(null)
          pendingPhotoCapture = null
          swapChain?.let {
            engine.destroySwapChain(it)
            // The surface is gone once this returns, so wait for Filament to release it.
            engine.flushAndWait()
          }
          swapChain = null
        }
      }
    )
    sv.isFocusable = true
    sv.isFocusableInTouchMode = true
    sv.setOnTouchListener(TouchHandler(context))
    sv.setOnHoverListener(HoverHandler())
    sv.setOnKeyListener { _, _, ev -> handleKeyEvent(ev) }
    sv.onFocusChangeListener = View.OnFocusChangeListener { _, hasFocus ->
      if (!hasFocus) orbitKeyboard.clearKeys()
    }
    surfaceView = sv
    return sv
  }

  /**
   * Handles hardware-keyboard Orbit camera shortcuts (`WASD + Q/E`, `Shift+DPAD`, `DPAD`, `+/-`,
   * `R`/`Home`) while ignoring `Meta`/`Ctrl` modifier combos.
   */
  fun handleKeyEvent(event: KeyEvent): Boolean {
    if (disposed) return false
    val action = event.action
    if (action != KeyEvent.ACTION_DOWN && action != KeyEvent.ACTION_UP) return false
    return orbitKeyboard.handleAndroidKeyCode(
      keyCode = event.keyCode,
      down = action == KeyEvent.ACTION_DOWN,
      shift = event.isShiftPressed,
      alt = event.isAltPressed,
      ctrl = event.isCtrlPressed,
      meta = event.isMetaPressed,
      orbit = orbit,
      viewHeightPx = viewportHeight.toDouble(),
      nowMs = SystemClock.uptimeMillis(),
    )
  }

  private var cameraLensShift: Float = 0.0f
  private val probeIndirectLights = LinkedHashMap<String, IndirectLight>()
  private var activeReflectionProbeIndex: Int = -1
  private var activeReflectionProbeId: String? = null
  /** Invoked whenever [updateActiveReflectionProbe] enters, leaves, or switches rooms. */
  var onActiveReflectionProbeChanged: ((com.google.threelive.ReflectionProbe?) -> Unit)? = null

  private fun applyActiveIndirectLight() {
    if (disposed) return
    val active = activeReflectionProbeId?.let { probeIndirectLights[it] } ?: indirectLight
    if (active !== indirectLight) active.intensity = indirectLight.intensity
    scene.indirectLight = active
  }

  /** Registers or removes a host-supplied [IndirectLight] for a reflection probe id. */
  fun setReflectionProbeIndirectLight(id: String, light: IndirectLight?) {
    if (light == null) probeIndirectLights.remove(id) else probeIndirectLights[id] = light
    if (activeReflectionProbeId == id) applyActiveIndirectLight()
  }

  /** Removes all registered host-supplied probe [IndirectLight]s without destroying them. */
  fun clearReflectionProbeIndirectLights() {
    probeIndirectLights.clear()
    activeReflectionProbeIndex = -1
    activeReflectionProbeId = null
    if (!disposed) scene.indirectLight = indirectLight
  }

  /** Evaluates the active probe for [cameraPosition] and swaps [scene.indirectLight] when supplied. */
  fun updateActiveReflectionProbe(
    probes: List<com.google.threelive.ReflectionProbe>,
    cameraPosition: FloatArray?,
  ): com.google.threelive.ReflectionProbe? {
    val idx = com.google.threelive.ReflectionProbeController.resolveActiveIndex(probes, cameraPosition)
    val next = if (idx in probes.indices) probes[idx] else null
    if (idx != activeReflectionProbeIndex || next?.id != activeReflectionProbeId) {
      activeReflectionProbeIndex = idx
      activeReflectionProbeId = next?.id
      applyActiveIndirectLight()
      onActiveReflectionProbeChanged?.invoke(next)
    }
    return next
  }

  /** Immediately clears the loaded scene and dynamic meshes so the viewport renders blank. */
  override fun clear() {
    if (disposed) return
    cameraLensShift = 0.0f
    lastSkyProbeNanos = 0L
    cachedSkyVisibility = 1.0
    clearReflectionProbeIndirectLights()
    envBalancedMaterials.clear()
    lightBaselines.clear()
    baselineBloom = null
    if (adaptiveQualityState != com.google.threelive.AdaptiveQualityState.FULL) {
      applyAdaptiveQualityState(com.google.threelive.AdaptiveQualityState.FULL)
    }
    applyFilamentBloom(null)
    daylightController.setSkyOptions(null)
    daylightController.setSolarOptions(null)
    daylightController.setFogOptions(null)
    applyFilamentFog(null)
    if (!daylightController.isActive && (daylightSkybox != null || daylightSkyTexture != null)) {
      scene.skybox = null
      daylightSkybox?.let { engine.destroySkybox(it) }
      daylightSkybox = null
      daylightSkyTexture?.let { engine.destroyTexture(it) }
      daylightSkyTexture = null
    }
    destroyAsset()
    clearDynamicMeshes()
    orbit.reset()
  }

  override fun load(glb: ByteBuffer) {
    if (disposed) return
    lastSkyProbeNanos = 0L
    cachedSkyVisibility = 1.0
    clearReflectionProbeIndirectLights()
    destroyAsset()
    clearDynamicMeshes()
    orbit.reset()
    val index = GltfSceneIndex.fromGlb(glb) ?: return
    val src = glb.duplicate()
    src.rewind()
    // Scenes with `xr-live-sim` spawners load instanced and keep their source data so spawned
    // copies share GPU buffers and textures with the template (gltfio requires both).
    instancedAsset = hasSimSpawners(glb)
    val loaded =
      (if (instancedAsset) {
        assetLoader.createInstancedAsset(src, arrayOfNulls<FilamentInstance>(1))
      } else {
        assetLoader.createAsset(src)
      }) ?: return
    resourceLoader.loadResources(loaded)
    scene.addEntities(loaded.entities)
    asset = loaded
    sceneIndex = index
    boneMatricesDirty = index.skinCount > 0
    mapNodes(loaded, index)
    if (!instancedAsset) loaded.releaseSourceData()

    applySceneLoadCamera(orbit, hostCameraOptions, index.sceneCameraOptions)
    val customBox = index.computeSceneBoundingBox()
    if (customBox != null) {
      val (bMin, bMax) = customBox
      sceneBoundsMin = floatArrayOf(bMin[0].toFloat(), bMin[1].toFloat(), bMin[2].toFloat())
      sceneBoundsMax = floatArrayOf(bMax[0].toFloat(), bMax[1].toFloat(), bMax[2].toFloat())
    } else {
      val box = loaded.boundingBox
      val c = box.center
      val h = box.halfExtent
      sceneBoundsMin = floatArrayOf(c[0] - h[0], c[1] - h[1], c[2] - h[2])
      sceneBoundsMax = floatArrayOf(c[0] + h[0], c[1] + h[1], c[2] + h[2])
    }
    val customBounds = if (index.nodeBoundsIgnore.any { it }) index.computeSceneBounds() else null
    if (customBounds != null) {
      orbit.setBounds(customBounds.first, customBounds.second)
    } else {
      val box = loaded.boundingBox
      val c = box.center
      val h = box.halfExtent
      val radius = Math.sqrt((h[0] * h[0] + h[1] * h[1] + h[2] * h[2]).toDouble())
      orbit.setBounds(doubleArrayOf(c[0].toDouble(), c[1].toDouble(), c[2].toDouble()), radius)
    }
    // Re-apply directional shadow sizing & bounded normalBias using the loaded scene bounds.
    applyShadowLightState()
    val idealAspect =
      index.computeIdealAspect(
        target = if (orbit.hasCustomTarget) orbit.turntablePivot else null,
        radius = orbit.framingRadius,
        framedFovDeg = orbit.framedFieldOfViewDeg,
      )
        ?: run {
          val h = loaded.boundingBox.halfExtent
          OrbitCameraState.computeIdealAspectFromBox(
            h[0].toDouble(),
            h[1].toDouble(),
            h[2].toDouble(),
            orbit.framingRadius,
            framedFovDeg = orbit.framedFieldOfViewDeg,
          )
        }
    orbit.setIdealAspect(idealAspect)
    val animCount = loaded.instance?.animator?.animationCount ?: 0
    val anim = loaded.instance?.animator
    val clipDescriptors =
      (0 until animCount).map { i ->
        val raw = index.animationNames.getOrNull(i)
        val clipName = if (!raw.isNullOrBlank()) raw else "animation_$i"
        val dur = anim?.getAnimationDuration(i)?.toDouble() ?: 0.0
        AnimationClipDescriptor(clipName, dur)
      }
    animationBlend.setAvailableClips(clipDescriptors)
    val firstAutoplayIdx = (0 until animCount).firstOrNull { i -> !isClipSuperseded(i) }
    animationBlend.setPrimaryAnimation(firstAutoplayIdx?.let { clipDescriptors.getOrNull(it)?.name })
    animationTransport.setClips(
      clipDescriptors,
      defaultIndex = firstAutoplayIdx ?: 0,
      autoPlay = firstAutoplayIdx != null,
    )
    transportExplicitlyControlled = false
    // Autoplay every clip; superseded fallback clips are skipped per frame in advanceAnimation()
    // only while a live onTick graph runs (see setFallbackClipsSuperseded).
    playingAnimation = if (animCount > 0) -1 else null
    animationTime = 0.0
    applyPostprocessingTraits(glb)
    if (arSurfacePreviewEnabled) {
      attachArSurfacePreviewMeshes(arSurfaceGroundY)
    }
  }

  /**
   * Configures Filament's [ColorGrading] tone mapper (`"neutral"`, `"aces"`, `"agx"`, `"reinhard"`,
   * or `"none"`).
   */
  override fun setToneMapping(mode: String) {
    if (disposed) return
    val normalized = normalizeToneMappingMode(mode)
    toneMappingMode = normalized
    val prev = colorGrading
    colorGrading = ColorGrading.Builder().toneMapper(toneMapperFor(normalized)).build(engine)
    filamentView.colorGrading = colorGrading
    engine.destroyColorGrading(prev)
    // The clear color is pre-inverted through the active curve; recompute it for the new mode.
    setClearColor(lastClearSrgb)
  }

  /** Sets vertical architectural lens shift (`[-0.35, 0.35]`). */
  override fun setCameraLensShift(shiftY: Float) {
    if (disposed) return
    cameraLensShift = if (shiftY.isFinite()) shiftY.coerceIn(-0.35f, 0.35f) else 0.0f
  }

  /** Sets the host exposure multiplier (`<three-live exposure>`), layered with active mood exposure. */
  override fun setExposure(exposure: Float) {
    if (disposed) return
    this.exposure = if (exposure.isFinite()) exposure.coerceIn(0.05f, 4.0f) else 1.0f
    if (!adaptiveExposureController.enabled) {
      adaptiveExposureController.setFixedExposure(this.exposure.toDouble())
      val eff = resolveEffectiveExposure(this.exposure, daylightController.evaluate()?.exposure)
      camera.setExposure(16f, 1f / 125f, 100f * eff)
    }
  }

  private val lightBaselines = HashMap<Int, com.google.threelive.LightBaseline>()
  private var baselineBloom: com.google.threelive.XRBloomTrait? = null
  private var hostBloomDisabled: Boolean = false

  private fun effectiveBloom(): com.google.threelive.XRBloomTrait? {
    if (hostBloomDisabled) return null
    if (!hasExplicitBloom && RenderScalePolicy.resolveQualityPresetConfig(qualityPreset).bloom == false) {
      return null
    }
    return daylightController.effectiveBloomOptions(baselineBloom)
  }

  private fun applyFilamentBloom(bloom: com.google.threelive.XRBloomTrait?) {
    if (disposed) return
    val rawStrength = bloom?.strength?.takeIf { it.isFinite() }?.toFloat() ?: 0f
    val isOn = !adaptiveQualityState.skipBloom && bloom != null && bloom.enabled && rawStrength > 0f
    filamentView.bloomOptions =
      com.google.android.filament.View.BloomOptions().apply {
        this.enabled = isOn
        this.strength = if (isOn) rawStrength.coerceIn(0f, 1f) else 0f
      }
  }

  /** Configures baseline Filament post-processing bloom (layered with active mood `bloom`). */
  fun setBloomOptions(enabled: Boolean, strength: Float = 0.35f) {
    if (disposed) return
    val s = if (strength.isFinite()) strength.coerceIn(0f, 5f) else 0f
    val isExplicitDisable = !enabled || s <= 0f
    hasExplicitBloom = true
    hostBloomDisabled = isExplicitDisable
    baselineBloom =
      if (!isExplicitDisable) {
        com.google.threelive.XRBloomTrait(enabled = true, strength = s.toDouble())
      } else {
        null
      }
    applyFilamentBloom(effectiveBloom())
  }

  private fun applyFilamentFog(fog: com.google.threelive.FogOptions?) {
    if (disposed) return
    val opts = com.google.android.filament.View.FogOptions()
    if (fog == null) {
      opts.enabled = false
    } else {
      opts.enabled = true
      // Filament multiplies `color * IBL` when `fogColorFromIbl` is enabled; use white to avoid double-tinting.
      opts.color =
        if (fog.autoMatchHorizon) {
          floatArrayOf(1f, 1f, 1f)
        } else {
          com.google.threelive.DaylightController.parseMoodColor(fog.color)
            ?: floatArrayOf(0.71f, 0.81f, 0.89f)
        }
      opts.maximumOpacity = 1.0f
      opts.heightFalloff = 0f
      opts.fogColorFromIbl = fog.autoMatchHorizon
      val farD: Double
      if (fog.type == com.google.threelive.FogType.EXP2) {
        val densD = (fog.density?.takeIf { it.isFinite() }?.toDouble() ?: 0.01).coerceIn(0.0, 10.0)
        opts.distance = 0f
        opts.density = densD.toFloat()
        farD = if (densD > 1e-6) (4.0 / densD).coerceAtMost(1e5) else 1e5
      } else {
        val nearD = (fog.near?.takeIf { it.isFinite() }?.toDouble() ?: 10.0).coerceIn(0.0, 1e6)
        farD =
          (fog.far?.takeIf { it.isFinite() }?.toDouble() ?: kotlin.math.max(nearD + 1.0, 100.0))
            .coerceIn(0.0, 1e6)
            .coerceAtLeast(nearD + 0.01)
        val span = (farD - nearD).coerceAtLeast(0.01)
        opts.distance = nearD.toFloat()
        opts.density = (2.5 / span).coerceIn(0.0001, 10.0).toFloat()
      }
      // Prevent Filament's default +Infinity cutoff from fogging the skybox.
      opts.cutOffDistance = kotlin.math.max(1e5f, (farD * 100.0).coerceAtMost(1e7).toFloat())
    }
    filamentView.fogOptions = opts
  }

  /**
   * Configures Filament's baseline distance fog from cross-platform `FogOptions` (`null` disables),
   * layered with any active mood `fog` override.
   */
  fun setFogOptions(fog: com.google.threelive.FogOptions?) {
    if (disposed) return
    daylightController.setFogOptions(fog)
    applyFilamentFog(daylightController.effectiveFogOptions())
  }

  /**
   * Configures Filament's depth shadow-map mode (`"auto"`, `"pcf"`, `"pcss"`, or `"off"`).
   * `"pcss"` switches Filament's view shadow type to `ShadowType.PCSS` so each shadow-casting
   * light's `shadowBulbRadius` (derived from `extras.shadow.lightSize`) produces contact-hardening
   * soft penumbrae.
   */
  override fun setShadowMaps(mode: String) {
    if (disposed) return
    val normalized = normalizeShadowMapsMode(mode)
    shadowMapsMode = normalized
    filamentView.setShadowingEnabled(normalized != "off")
    filamentView.setShadowType(
      if (normalized == "pcss") {
        com.google.android.filament.View.ShadowType.PCSS
      } else {
        com.google.android.filament.View.ShadowType.PCF
      }
    )
    applyShadowLightState()
    syncNodeCastShadows()
  }

  /**
   * Configures Filament's native screen-space ambient occlusion pass (`"off"`, `"gtao"`, `"bake"`,
   * or `"auto"`). Modes `"gtao"` and `"auto"` enable Filament's SSAO/GTAO pass; `"off"` and
   * `"bake"` disable screen-space AO (baked vertex AO is rendered directly via `COLOR_0`).
   */
  override fun setAmbientOcclusion(
    mode: String,
    intensity: Float,
    radius: Float,
    quality: String,
  ) {
    if (disposed) return
    ambientOcclusionMode = normalizeAmbientOcclusionMode(mode)
    aoIntensity = intensity
    aoRadius = radius
    val qNorm = quality.trim().lowercase(java.util.Locale.ROOT)
    hasExplicitAoQuality = qNorm == "low" || qNorm == "medium" || qNorm == "high"
    aoQuality = if (hasExplicitAoQuality) qNorm else "medium"
    applyAmbientOcclusionOptions()
    if (contactShadowsMode != "off") {
      applyShadowLightState()
    }
  }

  /**
   * Configures Filament's native screen-space directional contact shadows (`"off"`, `"on"`, or
   * `"auto"`). Applied to shadow-casting directional lights via `LightManager.ShadowOptions`.
   */
  override fun setScreenSpaceContactShadows(
    mode: String,
    distance: Float,
    intensity: Float,
  ) {
    if (disposed) return
    contactShadowsMode = normalizeScreenSpaceContactShadowsMode(mode)
    contactShadowDistance =
      (if (distance.isFinite()) distance else 0.3f).coerceIn(0.05f, 2.0f)
    contactShadowIntensity =
      (if (intensity.isFinite()) intensity else 0.55f).coerceIn(0f, 1f)
    applyShadowLightState()
  }

  /** Clears any explicit AO quality override so the active [qualityPreset] controls it. */
  fun clearAmbientOcclusionQualityOverride() {
    hasExplicitAoQuality = false
    aoQuality = "medium"
    if (!disposed && ambientOcclusionMode != "off") {
      applyAmbientOcclusionOptions()
    }
    if (!disposed && contactShadowsMode != "off") {
      applyShadowLightState()
    }
  }

  private fun effectiveAoQuality(): String {
    val presetAo = RenderScalePolicy.resolveQualityPresetConfig(qualityPreset).aoQuality
    return if (hasExplicitAoQuality) {
      aoQuality
    } else if (presetAo != null && presetAo != com.google.threelive.QualityPresetAoQuality.OFF) {
      presetAo.wireName
    } else {
      aoQuality
    }
  }

  private fun isContactShadowsActive(): Boolean {
    if (contactShadowsMode != "on" && contactShadowsMode != "auto") return false
    if (contactShadowIntensity <= 0f) return false
    if (adaptiveQualityState.aoMode == com.google.threelive.AdaptiveAoMode.SKIP) return false
    if (contactShadowsMode == "on") return true
    val presetAo = RenderScalePolicy.resolveQualityPresetConfig(qualityPreset).aoQuality
    return hasExplicitAoQuality || presetAo != com.google.threelive.QualityPresetAoQuality.OFF
  }

  private fun applyAmbientOcclusionOptions() {
    val presetAo = RenderScalePolicy.resolveQualityPresetConfig(qualityPreset).aoQuality
    val effQuality = effectiveAoQuality()
    val opts = buildAmbientOcclusionOptions(ambientOcclusionMode, aoIntensity, aoRadius, effQuality)
    if (!hasExplicitAoQuality && presetAo == com.google.threelive.QualityPresetAoQuality.OFF) {
      opts.enabled = false
      opts.bentNormals = false
    }
    when (adaptiveQualityState.aoMode) {
      com.google.threelive.AdaptiveAoMode.SKIP -> {
        opts.enabled = false
        opts.bentNormals = false
      }
      // Filament AmbientOcclusionOptions.resolution only accepts 0.5f or 1.0f.
      com.google.threelive.AdaptiveAoMode.HALF,
      com.google.threelive.AdaptiveAoMode.QUARTER -> {
        opts.resolution = 0.5f
      }
      com.google.threelive.AdaptiveAoMode.FULL -> {}
    }
    filamentView.ambientOcclusionOptions = opts
  }

  private fun applyDynamicResolutionOptions(force: Boolean = false) {
    val density = appContext.resources.displayMetrics.density.toDouble().coerceAtLeast(1.0)
    val baseScale = RenderScalePolicy.renderScaleFactor(density, maxDpr.toDouble())
    val dprScale =
      if (adaptiveQualityState.dprScale.isFinite() && adaptiveQualityState.dprScale > 0.0) {
        adaptiveQualityState.dprScale
      } else {
        1.0
      }
    val scale = (baseScale * dprScale).coerceIn(0.25, 1.0).toFloat()
    if (!force && kotlin.math.abs(scale - lastDynResScale) < 1e-4f) return
    lastDynResScale = scale
    val dyn = com.google.android.filament.View.DynamicResolutionOptions()
    dyn.enabled = scale < 0.999f
    dyn.minScale = scale
    dyn.maxScale = scale
    filamentView.dynamicResolutionOptions = dyn
  }

  /**
   * Configures the maximum device pixel ratio cap (parity with `<three-live max-dpr>`).
   * Applies Filament `DynamicResolutionOptions` when `maxDpr` is lower than display density.
   */
  fun setMaxDpr(value: Float) {
    val clamped = RenderScalePolicy.clampMaxDpr(value.toDouble()).toFloat()
    maxDprOverride = clamped
    maxDpr = clamped
    applyDynamicResolutionOptions(force = true)
  }

  /** Parses and applies a declarative `quality` preset string (`auto|low|medium|high|ultra`). */
  fun setQualityPreset(raw: String) {
    setQualityPreset(RenderScalePolicy.parseQualityPreset(raw))
  }

  /**
   * Applies a declarative [com.google.threelive.QualityPreset] (parity with `<three-live quality>`),
   * updating non-overridden `maxDpr`, `textureAnisotropy`, `maxLocalShadowLights`, AO, and bloom.
   */
  fun setQualityPreset(preset: com.google.threelive.QualityPreset) {
    if (preset == qualityPreset) return
    qualityPreset = preset
    val cfg = RenderScalePolicy.resolveQualityPresetConfig(preset)
    adaptiveQualityState = com.google.threelive.AdaptiveQualityState.FULL
    maxDpr = maxDprOverride ?: (cfg.maxDpr?.toFloat() ?: RenderScalePolicy.DEFAULT_MAX_DPR.toFloat())
    textureAnisotropy =
      textureAnisotropyOverride
        ?: (cfg.textureAnisotropy ?: RenderScalePolicy.DEFAULT_TEXTURE_ANISOTROPY)
    val nextShadows =
      maxLocalShadowLightsOverride
        ?: (cfg.maxLocalShadowLights ?: RenderScalePolicy.DEFAULT_MAX_LOCAL_SHADOW_LIGHTS)
    val shadowsChanged = nextShadows != _maxLocalShadowLights
    _maxLocalShadowLights = nextShadows
    if (disposed) return
    applyDynamicResolutionOptions()
    if (ambientOcclusionMode != "off") {
      applyAmbientOcclusionOptions()
    }
    applyFilamentBloom(effectiveBloom())
    if (shadowsChanged || contactShadowsMode != "off") {
      lastLocalShadowCamPos = null
      applyShadowLightState()
    }
  }

  /**
   * Applies an [com.google.threelive.AdaptiveQualityState] from the adaptive quality ladder:
   * toggles AO resolution/enabled and bloom without touching dynamic resolution on Tiers 1–2.
   */
  fun applyAdaptiveQualityState(state: com.google.threelive.AdaptiveQualityState) {
    if (disposed || state == adaptiveQualityState) return
    val prev = adaptiveQualityState
    adaptiveQualityState = state
    if (kotlin.math.abs(state.dprScale - prev.dprScale) > 1e-4) {
      applyDynamicResolutionOptions()
    }
    if (state.aoMode != prev.aoMode) {
      if (ambientOcclusionMode != "off") {
        applyAmbientOcclusionOptions()
      }
      val prevSkip = prev.aoMode == com.google.threelive.AdaptiveAoMode.SKIP
      val nextSkip = state.aoMode == com.google.threelive.AdaptiveAoMode.SKIP
      if (contactShadowsMode != "off" && prevSkip != nextSkip) {
        applyShadowLightState()
      }
    }
    if (state.skipBloom != prev.skipBloom) {
      applyFilamentBloom(effectiveBloom())
    }
  }

  /**
   * Configures the maximum anisotropic texture filtering cap (`[1, 16]`, default `8`, parity with
   * `<three-live texture-anisotropy>`).
   */
  fun setTextureAnisotropy(value: Int) {
    val clamped = RenderScalePolicy.clampTextureAnisotropy(value)
    textureAnisotropyOverride = clamped
    textureAnisotropy = clamped
  }

  /** Builds a Filament [TextureSampler] with clamped anisotropy on mipmapped linear filters. */
  internal fun createTextureSampler(
    minFilter: TextureSampler.MinFilter = TextureSampler.MinFilter.LINEAR_MIPMAP_LINEAR,
    magFilter: TextureSampler.MagFilter = TextureSampler.MagFilter.LINEAR,
    wrapMode: TextureSampler.WrapMode = TextureSampler.WrapMode.REPEAT,
    deviceMaxAnisotropy: Int = RenderScalePolicy.MAX_TEXTURE_ANISOTROPY,
  ): TextureSampler {
    val sampler = TextureSampler(minFilter, magFilter, wrapMode)
    val glMin =
      when (minFilter) {
        TextureSampler.MinFilter.NEAREST -> 9728
        TextureSampler.MinFilter.LINEAR -> 9729
        TextureSampler.MinFilter.NEAREST_MIPMAP_NEAREST -> 9984
        TextureSampler.MinFilter.LINEAR_MIPMAP_NEAREST -> 9985
        TextureSampler.MinFilter.NEAREST_MIPMAP_LINEAR -> 9986
        TextureSampler.MinFilter.LINEAR_MIPMAP_LINEAR -> 9987
      }
    val glMag = if (magFilter == TextureSampler.MagFilter.LINEAR) 9729 else 9728
    sampler.setAnisotropy(
      RenderScalePolicy.filamentAnisotropy(textureAnisotropy, glMin, glMag, deviceMaxAnisotropy)
    )
    return sampler
  }

  private var nodeLightingTraits: Map<Int, com.google.threelive.XRLightingTrait> = emptyMap()
  private var lightingFixtures: List<Pair<String, com.google.threelive.XRLightingTrait>> = emptyList()
  private val daylightEmissiveMaterials = HashSet<Int>()

  private fun applyPostprocessingTraits(glb: ByteBuffer) {
    val traits =
      try {
        XRLiveSceneCoreHelper.extractNodeTraits(glb.duplicate().order(ByteOrder.LITTLE_ENDIAN))
      } catch (e: RuntimeException) {
        emptyList()
      }
    // Fail open when traits are missing or unreadable (matching iOS/Web and other traits below).
    pointerTargets = PointerTargets(traits)
    val lMap = HashMap<Int, com.google.threelive.XRLightingTrait>()
    val oMap = HashMap<Int, com.google.threelive.XROutlineTrait>()
    val fixtures = ArrayList<Pair<String, com.google.threelive.XRLightingTrait>>()
    for (t in traits) {
      t.outline?.takeIf { it.enabled }?.let { oMap[t.nodeIndex] = it }
      val lt = t.lighting ?: continue
      lMap[t.nodeIndex] = lt
      if (t.name.isNotEmpty() || lt.targetMesh != null) {
        fixtures.add(t.name to lt)
      }
    }
    nodeLightingTraits = lMap
    nodeOutlineTraits = oMap
    lightingFixtures = fixtures
    daylightEmissiveMaterials.clear()
    val bloomTrait =
      (listOfNotNull(sceneIndex?.sceneBloom) + traits.mapNotNull { it.bloom })
        .filter { it.enabled && it.strength > 0.0 }
        .maxByOrNull { it.strength }
    baselineBloom = bloomTrait
    applyFilamentBloom(effectiveBloom())
    if (daylightController.isActive) {
      applyDaylight()
    }
    applySelectionAndOutlines()
  }

  private var hostCameraOptions: ThreeLiveCameraOptions? = null

  override fun setCameraOptions(options: ThreeLiveCameraOptions) {
    val prev = hostCameraOptions
    hostCameraOptions = options
    applyHostCameraOptionsUpdate(orbit, prev, options, sceneIndex?.sceneCameraOptions)
    orbit.snap()
  }

  override fun resetCamera() {
    if (disposed) return
    orbit.resetCamera()
  }

  override fun setClearColor(rgba: FloatArray?) {
    if (disposed) return
    lastClearSrgb = rgba?.copyOf()
    // sRGB #0B1220 by default, Web's dark studio backdrop.
    val srgb = rgba?.takeIf { it.size >= 3 } ?: floatArrayOf(0.0431f, 0.0706f, 0.1255f, 1f)
    val linearRgb = clearLinearFor(toneMappingMode, srgb[0], srgb[1], srgb[2])
    renderer.clearOptions =
      Renderer.ClearOptions().apply {
        clear = true
        // Pre-tonemapped linear HDR so the active tone mapper + sRGB OETF outputs `srgb`.
        clearColor =
          doubleArrayOf(
            linearRgb[0].toDouble(),
            linearRgb[1].toDouble(),
            linearRgb[2].toDouble(),
            srgb.getOrElse(3) { 1f }.toDouble(),
          )
      }
  }

  override fun setNodeTransform(
    nodeIndex: Int,
    translation: FloatArray,
    rotation: FloatArray,
    scale: FloatArray,
  ) {
    val entity = nodeEntities.getOrElse(nodeIndex) { 0 }
    if (entity == 0) return
    val tm = engine.transformManager
    val ti = tm.getInstance(entity)
    if (ti == 0) return
    tm.setTransform(ti, composeTrs(translation, rotation, scale, scratch16))
    if ((sceneIndex?.skinCount ?: 0) > 0) boneMatricesDirty = true
  }

  override fun setNodeVisible(nodeIndex: Int, visible: Boolean) {
    val entity = nodeEntities.getOrElse(nodeIndex) { 0 }
    if (entity == 0) return
    val rm = engine.renderableManager
    val ri = rm.getInstance(entity)
    if (visible) hiddenEntities.remove(entity) else hiddenEntities.add(entity)
    if (ri != 0) rm.setLayerMask(ri, 0xFF, if (visible) VISIBLE_LAYER else 0)
  }

  override fun setNodeBaseCastShadow(nodeIndex: Int, baseCastShadow: Boolean) {
    val index = sceneIndex ?: return
    if (nodeIndex !in 0 until index.nodeCount) return
    if (baseCastShadowByNode.size != index.nodeCount) {
      baseCastShadowByNode = index.nodeCastShadow.copyOf()
    }
    baseCastShadowByNode[nodeIndex] = baseCastShadow
    val entity = nodeEntities.getOrElse(nodeIndex) { 0 }
    if (entity == 0) return
    val ri = engine.renderableManager.getInstance(entity)
    if (ri != 0) {
      engine.renderableManager.setCastShadows(
        ri,
        shadowMapsMode != "off" && baseCastShadow && !cutawayShadowSuppressed.contains(nodeIndex),
      )
    }
  }

  override fun setNodeCastShadow(nodeIndex: Int, castShadow: Boolean) {
    val index = sceneIndex ?: return
    if (nodeIndex !in 0 until index.nodeCount) return
    val baseCast =
      if (nodeIndex in baseCastShadowByNode.indices) {
        baseCastShadowByNode[nodeIndex]
      } else {
        index.nodeCastShadow[nodeIndex]
      }
    val effective = shadowMapsMode != "off" && baseCast && castShadow
    if (baseCast && !castShadow) {
      cutawayShadowSuppressed.add(nodeIndex)
    } else {
      cutawayShadowSuppressed.remove(nodeIndex)
    }
    val entity = nodeEntities.getOrElse(nodeIndex) { 0 }
    if (entity == 0) return
    val ri = engine.renderableManager.getInstance(entity)
    if (ri != 0) engine.renderableManager.setCastShadows(ri, effective)
  }

  private fun syncNodeCastShadows() {
    val index = sceneIndex ?: return
    val rm = engine.renderableManager
    val shadowsOn = shadowMapsMode != "off"
    for (node in 0 until index.nodeCount) {
      val entity = nodeEntities.getOrElse(node) { 0 }
      if (entity == 0) continue
      val ri = rm.getInstance(entity)
      if (ri == 0) continue
      val baseCast =
        if (node in baseCastShadowByNode.indices) {
          baseCastShadowByNode[node]
        } else {
          index.nodeCastShadow[node]
        }
      rm.setCastShadows(
        ri,
        shadowsOn && baseCast && !cutawayShadowSuppressed.contains(node),
      )
    }
  }

  override fun setMaterialFactors(
    materialIndex: Int,
    baseColorFactor: FloatArray,
    emissiveFactor: FloatArray,
    metallicFactor: Float,
    roughnessFactor: Float,
  ) {
    val r = srgbToLinear(baseColorFactor.getOrElse(0) { 1f })
    val g = srgbToLinear(baseColorFactor.getOrElse(1) { 1f })
    val b = srgbToLinear(baseColorFactor.getOrElse(2) { 1f })
    val a = baseColorFactor.getOrElse(3) { 1f }.coerceIn(0f, 1f)
    val e0 = emissiveFactor.getOrElse(0) { 0f }.coerceAtLeast(0f)
    val e1 = emissiveFactor.getOrElse(1) { 0f }.coerceAtLeast(0f)
    val e2 = emissiveFactor.getOrElse(2) { 0f }.coerceAtLeast(0f)
    val eScale = maxOf(1f, e0, e1, e2)
    val er = srgbToLinear(e0 / eScale) * eScale
    val eg = srgbToLinear(e1 / eScale) * eScale
    val eb = srgbToLinear(e2 / eScale) * eScale
    // [emissiveFactor] is the effective (KHR_materials_emissive_strength-premultiplied) emission,
    // so neutralize gltfio's separate `emissiveStrength` parameter to avoid applying it twice.
    val calMetallic = effectiveMetallic(metallicFactor)
    val calRoughness = roughnessFactor.coerceIn(0.04f, 1f)
    for (mi in materialInstances.getOrNull(materialIndex) ?: return) {
      val m = mi.material
      if (m.hasParameter("baseColorFactor") && baseColorFactor.size >= 4) {
        mi.setParameter("baseColorFactor", r, g, b, a)
      }
      if (m.hasParameter("emissiveFactor") && emissiveFactor.size >= 3) {
        mi.setParameter("emissiveFactor", er, eg, eb)
        if (m.hasParameter("emissiveStrength")) mi.setParameter("emissiveStrength", 1f)
      }
      if (m.hasParameter("metallicFactor")) mi.setParameter("metallicFactor", calMetallic)
      if (m.hasParameter("roughnessFactor")) mi.setParameter("roughnessFactor", calRoughness)
    }
  }

  override fun setMaterialAlphaCutoff(materialIndex: Int, alphaCutoff: Float) {
    for (mi in materialInstances.getOrNull(materialIndex) ?: return) {
      if (mi.material.blendingMode == Material.BlendingMode.MASKED) mi.setMaskThreshold(alphaCutoff)
    }
  }

  override fun setLightProperties(lightIndex: Int, color: FloatArray?, intensity: Float?) {
    if (disposed || lightIndex < 0) return
    val lights = sceneIndex?.punctualLights ?: return
    val lm = engine.lightManager
    for (pl in lights) {
      if (pl.lightIndex != lightIndex) continue
      val entity = nodeEntities.getOrElse(pl.nodeIndex) { 0 }
      if (entity == 0) continue
      val li = lm.getInstance(entity)
      if (li == 0) continue
      if (color != null && color.size >= 3) {
        lm.setColor(li, srgbToLinear(color[0]), srgbToLinear(color[1]), srgbToLinear(color[2]))
      }
      if (intensity != null && intensity.isFinite()) {
        lm.setIntensity(li, filamentLightIntensity(pl.type, intensity.coerceAtLeast(0f)))
      }
    }
  }

  override fun setMorphWeights(nodeIndex: Int, weights: FloatArray) {
    if (disposed || weights.isEmpty()) return
    val entity = nodeEntities.getOrElse(nodeIndex) { 0 }
    if (entity == 0) return
    val rm = engine.renderableManager
    val ri = rm.getInstance(entity)
    if (ri != 0) {
      rm.setMorphWeights(ri, weights, 0)
    }
  }

  override fun setMaterialTextureOffset(materialIndex: Int, offsetU: Float, offsetV: Float) {
    if (disposed || !offsetU.isFinite() || !offsetV.isFinite()) return
    val mat3 = floatArrayOf(1f, 0f, 0f, 0f, 1f, 0f, offsetU, offsetV, 1f)
    for (mi in materialInstances.getOrNull(materialIndex) ?: return) {
      if (mi.material.hasParameter("baseColorUvMatrix")) {
        mi.setParameter("baseColorUvMatrix", MaterialInstance.FloatElement.MAT3, mat3, 0, 1)
      }
    }
  }

  override fun setMaterialTslUniforms(materialIndex: Int, buf68: FloatArray) {
    if (disposed || materialIndex !in tslBuffersByIndex.indices || buf68.size < 65) return
    val dst = tslBuffersByIndex[materialIndex] ?: return
    buf68.copyInto(dst, 0, 0, minOf(dst.size, buf68.size))
    tslElapsedSec = dst[64]
    applyTslBufferToMaterial(materialIndex, dst)
  }

  override fun setMaterialUniform(
    materialName: String,
    uniformName: String,
    value: FloatArray,
  ): Boolean {
    if (disposed) return false
    val idx = sceneIndex ?: return false
    val wildcard = materialName == "*" || materialName.isEmpty()
    var updated = false
    for (m in tslGraphsByIndex.indices) {
      if (!wildcard && idx.materialNames.getOrNull(m) != materialName) continue
      val g = tslGraphsByIndex[m] ?: continue
      val buf = tslBuffersByIndex[m] ?: continue
      val slot = g.uniformSlotByName[uniformName] ?: continue
      val vec4 = TslMaterialCompiler.packUniformVec4(slot.type, value) ?: continue
      val b = slot.slot * 4
      buf[b] = vec4[0]
      buf[b + 1] = vec4[1]
      buf[b + 2] = vec4[2]
      buf[b + 3] = vec4[3]
      applyTslBufferToMaterial(m, buf)
      updated = true
    }
    return updated
  }

  private fun applyTslBufferToMaterial(materialIndex: Int, buf68: FloatArray) {
    val g = tslGraphsByIndex.getOrNull(materialIndex) ?: return
    if (tslUsesFilamat.getOrElse(materialIndex) { false }) {
      for (mi in materialInstances.getOrNull(materialIndex) ?: return) {
        TslFilamatBridge.bindUniformBuffer(mi, buf68)
      }
      return
    }
    val idx = sceneIndex ?: return
    val eval = g.evaluateFallbackFactors(buf68)
    val baseBc = idx.materialBaseColors.getOrElse(materialIndex) { floatArrayOf(1f, 1f, 1f, 1f) }
    val bc =
      floatArrayOf(
        eval.baseColor?.get(0) ?: baseBc[0],
        eval.baseColor?.get(1) ?: baseBc[1],
        eval.baseColor?.get(2) ?: baseBc[2],
        eval.opacity ?: baseBc[3],
      )
    val em = eval.emissive ?: idx.materialEffectiveEmissive(materialIndex)
    val met = eval.metalness ?: idx.materialMetallic.getOrElse(materialIndex) { 1f }
    val rgh = eval.roughness ?: idx.materialRoughness.getOrElse(materialIndex) { 1f }
    setMaterialFactors(materialIndex, bc, em, met, rgh)
  }

  override fun sceneRootMatrix(out: FloatArray): Boolean =
    resolveSceneRootMatrix(
      hasAsset = asset != null,
      isArActive = arTracker != null,
      arPlaced = arPlaced,
      arModelMatrix = arModelMatrix,
      modelScale = modelScale,
      out = out,
    ) { orbitOut ->
      orbit.modelRootMatrix(orbitOut)
    }

  override fun cameraMatrices(world: FloatArray, projection: FloatArray): Boolean {
    if (disposed || world.size < 16 || projection.size < 16 || viewportWidth <= 0) return false
    // Not rendered yet: the camera matrix is written on the first frame.
    if (cameraWorld[15] == 0f) return false
    System.arraycopy(cameraWorld, 0, world, 0, 16)
    val m = camera.getProjectionMatrix(projScratch)
    for (i in 0 until 16) projection[i] = m[i].toFloat()
    return true
  }

  private val clampedAnimationTimes = LinkedHashMap<Int, Double>()

  override fun playAnimation(animationIndex: Int) {
    val count = asset?.instance?.animator?.animationCount ?: 0
    if (animationIndex >= count) return
    if (animationIndex >= 0) {
      clampedAnimationTimes.remove(animationIndex)
    } else {
      clampedAnimationTimes.clear()
    }
    val prev = playingAnimation
    fadeFromAnimation =
      if (prev != null && prev >= 0 && prev != animationIndex && animationCrossfadeDurationMs > 0) prev
      else -1
    fadeFromTime = animationTime
    fadeElapsedMs = 0.0
    playingAnimation = animationIndex
    animationTime = 0.0
    transportExplicitlyControlled = false
    if (animationIndex >= 0) {
      animationTransport.selectClip(animationIndex, autoPlay = true)
    } else {
      animationTransport.setPlaying(true)
    }
    val primaryName =
      if (animationIndex >= 0) {
        val raw = sceneIndex?.animationNames?.getOrNull(animationIndex)
        if (!raw.isNullOrBlank()) raw else "animation_$animationIndex"
      } else {
        null
      }
    animationBlend.setPrimaryAnimation(primaryName)
  }

  override fun setFallbackClipsSuperseded(superseded: Boolean) {
    fallbackClipsSuperseded = superseded
    if (!transportExplicitlyControlled) {
      val animCount = asset?.instance?.animator?.animationCount ?: 0
      if (animCount > 0) {
        val firstAutoplayIdx = (0 until animCount).firstOrNull { i -> !isClipSuperseded(i) }
        if (firstAutoplayIdx != null) {
          animationTransport.selectClip(firstAutoplayIdx, autoPlay = playingAnimation != null)
        } else {
          animationTransport.setPlaying(false)
        }
      }
    }
  }

  private fun isClipSuperseded(i: Int): Boolean =
    fallbackClipsSuperseded &&
      sceneIndex?.animationSupersededByInteractivity?.getOrElse(i) { false } == true

  override fun stopAnimation() {
    playingAnimation = null
    clampedAnimationTimes.clear()
    animationBlend.clear()
    animationTransport.setPlaying(false)
  }

  override fun evaluateAnimation(animationIndex: Int, timeSec: Double) {
    val animator = asset?.instance?.animator ?: return
    val count = animator.animationCount
    if (animationIndex < 0 || animationIndex >= count || !timeSec.isFinite()) return
    val t = Math.max(0.0, timeSec)
    clampedAnimationTimes[animationIndex] = t
    if (playingAnimation == animationIndex) {
      playingAnimation = null
    }
    if (transportExplicitlyControlled && animationTransport.activeIndex == animationIndex) {
      animationTransport.setPlaying(false)
    }
    animator.applyAnimation(animationIndex, t.toFloat())
    animator.updateBoneMatrices()
    boneMatricesDirty = false
  }

  private fun ensureTransportControlSynced() {
    if (transportExplicitlyControlled) return
    val dur = animationTransport.durationSec
    val liveT = if (dur > 1e-6) ((animationTime % dur) + dur) % dur else maxOf(0.0, animationTime)
    animationTransport.seek(liveT)
    val activeIdx = animationTransport.activeIndex
    val livePlaying =
      playingAnimation != null &&
        activeIdx >= 0 &&
        !(playingAnimation == -1 && isClipSuperseded(activeIdx))
    animationTransport.setPlaying(livePlaying)
    fadeFromAnimation = -1
    transportExplicitlyControlled = true
  }

  private fun applyTransportPoseNow() {
    val animator = asset?.instance?.animator ?: return
    val idx = animationTransport.activeIndex
    if (idx !in 0 until animator.animationCount) return
    val t = animationTransport.currentTimeSec
    animationTime = t
    animator.applyAnimation(idx, t.toFloat())
    animator.updateBoneMatrices()
    boneMatricesDirty = false
  }

  override fun getAnimationPlaybackState(): ThreeLiveAnimationSnapshot {
    if (disposed) return ThreeLiveAnimationSnapshot()
    if (!transportExplicitlyControlled) {
      val snap = animationTransport.snapshot()
      val dur = snap.durationSec
      val activeSuperseded =
        playingAnimation == -1 && snap.activeIndex >= 0 && isClipSuperseded(snap.activeIndex)
      val livePlaying = playingAnimation != null && snap.names.isNotEmpty() && !activeSuperseded
      val liveT = if (dur > 1e-6) ((animationTime % dur) + dur) % dur else 0.0
      return snap.copy(playing = livePlaying, currentTimeSec = liveT)
    }
    return animationTransport.snapshot()
  }

  override fun selectAnimation(animationIndex: Int, autoPlay: Boolean?): Boolean {
    if (disposed) return false
    if (!transportExplicitlyControlled && autoPlay == null) ensureTransportControlSynced()
    if (!animationTransport.selectClip(animationIndex, autoPlay)) return false
    transportExplicitlyControlled = true
    clampedAnimationTimes.clear()
    fadeFromAnimation = -1
    playingAnimation = if (animationTransport.playing) animationTransport.activeIndex else null
    val raw = sceneIndex?.animationNames?.getOrNull(animationIndex)
    val primaryName = if (!raw.isNullOrBlank()) raw else "animation_$animationIndex"
    animationBlend.setPrimaryAnimation(primaryName)
    applyTransportPoseNow()
    return true
  }

  override fun selectAnimation(name: String, autoPlay: Boolean?): Boolean {
    if (disposed) return false
    val idx = animationTransport.snapshot().names.indexOf(name)
    return if (idx >= 0) selectAnimation(idx, autoPlay) else false
  }

  override fun setAnimationPlaying(playing: Boolean) {
    if (disposed) return
    ensureTransportControlSynced()
    animationTransport.setPlaying(playing)
    clampedAnimationTimes.clear()
    fadeFromAnimation = -1
    playingAnimation =
      if (animationTransport.playing && animationTransport.activeIndex >= 0) animationTransport.activeIndex
      else null
    if (playing) applyTransportPoseNow()
  }

  override fun setAnimationSpeed(speed: Double) {
    if (disposed) return
    ensureTransportControlSynced()
    animationTransport.setSpeed(speed)
  }

  override fun setAnimationLoop(looping: Boolean) {
    if (disposed) return
    ensureTransportControlSynced()
    animationTransport.setLoop(looping)
  }

  override fun seekAnimation(timeSec: Double) {
    if (disposed) return
    ensureTransportControlSynced()
    animationTransport.seek(timeSec)
    clampedAnimationTimes.clear()
    fadeFromAnimation = -1
    playingAnimation =
      if (animationTransport.playing && animationTransport.activeIndex >= 0) animationTransport.activeIndex
      else null
    applyTransportPoseNow()
  }

  /** Names of currently appended (blended) animation clips (`<model-viewer>` parity). */
  val appendedAnimations: List<String>
    get() = animationBlend.appendedAnimations

  /** Blends an additional animation clip on top of the active animation (`<model-viewer>` parity). */
  fun appendAnimation(
    name: String,
    options: AppendAnimationOptions = AppendAnimationOptions(),
  ): Boolean = animationBlend.appendAnimation(name, options)

  /** Detaches a previously appended animation clip (`<model-viewer>` parity). */
  fun detachAnimation(
    name: String,
    options: DetachAnimationOptions = DetachAnimationOptions(),
  ): Boolean = animationBlend.detachAnimation(name, options)

  /** Resolves the glTF material for a picked node (`<model-viewer>` `materialFromPoint` parity). */
  fun materialFromNode(nodeIndex: Int, primitiveIndex: Int = 0): MaterialPickResult? {
    val idx = sceneIndex ?: return null
    return MaterialPicker.materialFromHit(nodeIndex, primitiveIndex, idx)
  }

  override fun addDynamicMesh(
    positions: FloatArray,
    normals: FloatArray?,
    indices: IntArray,
    color: FloatArray,
  ): Int = addDynamicMesh(positions, normals, indices, color, alwaysOnTop = false)

  override fun addDynamicMesh(
    positions: FloatArray,
    normals: FloatArray?,
    indices: IntArray,
    color: FloatArray,
    alwaysOnTop: Boolean,
  ): Int {
    if (disposed) return -1
    val material =
      if (alwaysOnTop) (overlayDynamicMaterial() ?: dynamicMaterial()) else dynamicMaterial()
    if (material == null) return -1
    val mi =
      MaterialInstance.duplicate(
        material,
        if (alwaysOnTop) "three-live-dynamic-overlay" else "three-live-dynamic",
      )
    setColor(mi, color)
    if (alwaysOnTop) {
      mi.setDepthCulling(false)
      mi.setDepthWrite(false)
    }
    val entity = EntityManager.get().create()
    val mesh = DynamicMesh(entity, mi)
    if (!uploadGeometry(mesh, positions, indices, create = true, alwaysOnTop = alwaysOnTop)) {
      engine.destroyMaterialInstance(mi)
      EntityManager.get().destroy(entity)
      return -1
    }
    scene.addEntity(entity)
    val id = nextDynamicId++
    dynamicMeshes[id] = mesh
    return id
  }

  override fun updateDynamicMesh(
    meshId: Int,
    positions: FloatArray,
    normals: FloatArray?,
    indices: IntArray,
  ) {
    val mesh = dynamicMeshes[meshId] ?: return
    uploadGeometry(mesh, positions, indices, create = false)
  }

  override fun setDynamicMeshTransform(meshId: Int, matrix: FloatArray) {
    val mesh = dynamicMeshes[meshId] ?: return
    if (matrix.size < 16) return
    val tm = engine.transformManager
    if (!tm.hasComponent(mesh.entity)) tm.create(mesh.entity)
    tm.setTransform(tm.getInstance(mesh.entity), matrix)
  }

  override fun setDynamicMeshColor(meshId: Int, color: FloatArray) {
    dynamicMeshes[meshId]?.let { setColor(it.material, color) }
  }

  override fun removeDynamicMesh(meshId: Int) {
    dynamicMeshes.remove(meshId)?.let { destroyDynamicMesh(it) }
  }

  override fun addSplatMesh(
    positions: FloatArray,
    uvs: FloatArray,
    colors: ByteArray,
    indices: IntArray,
  ): Int {
    if (disposed) return -1
    val material = splatMaterial() ?: return -1
    val mi = MaterialInstance.duplicate(material, "three-live-splat")
    mi.setDepthWrite(false)
    val entity = EntityManager.get().create()
    val mesh = DynamicMesh(entity, mi)
    if (!uploadSplatGeometry(mesh, positions, uvs, colors, indices, create = true)) {
      engine.destroyMaterialInstance(mi)
      EntityManager.get().destroy(entity)
      return -1
    }
    scene.addEntity(entity)
    val id = nextDynamicId++
    dynamicMeshes[id] = mesh
    return id
  }

  override fun updateSplatMesh(
    meshId: Int,
    positions: FloatArray,
    uvs: FloatArray,
    colors: ByteArray,
    indices: IntArray,
  ) {
    val mesh = dynamicMeshes[meshId] ?: return
    val unused = uploadSplatGeometry(mesh, positions, uvs, colors, indices, create = false)
  }

  override fun updateSplatMeshIndices(meshId: Int, indices: IntArray) {
    val mesh = dynamicMeshes[meshId] ?: return
    val vb = mesh.vertexBuffer ?: return
    val indexCount = indices.size - indices.size % 3
    if (indexCount <= 0) return
    val vertexCount = vb.vertexCount
    if (indices.any { it < 0 || it >= vertexCount }) return
    val ibuf = ByteBuffer.allocateDirect(indexCount * 4).order(ByteOrder.nativeOrder())
    ibuf.asIntBuffer().put(indices, 0, indexCount)
    val existingIb = mesh.indexBuffer
    if (existingIb != null && existingIb.indexCount == indexCount) {
      existingIb.setBuffer(engine, ibuf)
      return
    }
    val ib =
      IndexBuffer.Builder()
        .indexCount(indexCount)
        .bufferType(IndexBuffer.Builder.IndexType.UINT)
        .build(engine)
    ib.setBuffer(engine, ibuf)
    val rm = engine.renderableManager
    val ri = rm.getInstance(mesh.entity)
    if (ri != 0) {
      rm.setGeometryAt(ri, 0, RenderableManager.PrimitiveType.TRIANGLES, vb, ib, 0, indexCount)
    }
    existingIb?.let { engine.destroyIndexBuffer(it) }
    mesh.indexBuffer = ib
  }

  override fun setArSurfacePreviewEnabled(enabled: Boolean, groundY: Float) {
    if (disposed) return
    arSurfacePreviewEnabled = enabled
    arSurfaceGroundY = groundY
    detachArSurfacePreviewMeshes()
    if (enabled) {
      attachArSurfacePreviewMeshes(groundY)
    }
  }

  private fun detachArSurfacePreviewMeshes() {
    if (arGridMeshId >= 0) {
      removeDynamicMesh(arGridMeshId)
      arGridMeshId = -1
    }
    if (arReticleMeshId >= 0) {
      removeDynamicMesh(arReticleMeshId)
      arReticleMeshId = -1
    }
  }

  private fun attachArSurfacePreviewMeshes(groundY: Float) {
    val (gridPos, gridIdx) =
      com.google.threelive.ThreeLiveArSurfaceGeometry.buildFloorGridGeometry(
        y = groundY - 0.01f,
        halfExtent = 2.0f,
        divisions = 8,
      )
    arGridMeshId =
      addDynamicMesh(
        positions = gridPos,
        normals = null,
        indices = gridIdx,
        color = com.google.threelive.ThreeLiveArSurfaceGeometry.DEFAULT_GRID_COLOR,
      )
    val (retPos, retIdx) =
      com.google.threelive.ThreeLiveArSurfaceGeometry.buildReticleGeometry(
        y = groundY,
        innerRadius = 0.52f,
        outerRadius = 0.60f,
      )
    arReticleMeshId =
      addDynamicMesh(
        positions = retPos,
        normals = null,
        indices = retIdx,
        color = com.google.threelive.ThreeLiveArSurfaceGeometry.DEFAULT_RETICLE_COLOR,
      )
  }

  override fun dispose() {
    if (disposed) return
    stopAr()
    disposed = true
    orbitKeyboard.clearKeys()
    choreographer.removeFrameCallback(frameCallback)
    listener = null
    onActiveReflectionProbeChanged = null
    probeIndirectLights.clear()
    activeReflectionProbeIndex = -1
    activeReflectionProbeId = null
    scene.indirectLight = null
    pendingCapture?.second?.invoke(null)
    pendingCapture = null
    pendingPhotoCapture?.second?.invoke(null)
    pendingPhotoCapture = null
    encoder.shutdown()
    clearDynamicMeshes()
    destroyAsset()
    templateAsset?.let {
      resourceLoader.evictResourceData()
      assetLoader.destroyAsset(it)
    }
    templateAsset = null
    templateMaterial = null
    overlayTemplateAsset?.let {
      resourceLoader.evictResourceData()
      assetLoader.destroyAsset(it)
    }
    overlayTemplateAsset = null
    overlayTemplateMaterial = null
    splatTemplateAsset?.let {
      resourceLoader.evictResourceData()
      assetLoader.destroyAsset(it)
    }
    splatTemplateAsset = null
    if (compiledSplatMaterial != null) {
      splatTemplateMaterial?.let { engine.destroyMaterialInstance(it) }
    }
    splatTemplateMaterial = null
    compiledSplatMaterial?.let { engine.destroyMaterial(it) }
    compiledSplatMaterial = null
    gaussianTexture?.let { engine.destroyTexture(it) }
    gaussianTexture = null
    resourceLoader.destroy()
    assetLoader.destroy()
    materialProvider.destroyMaterials()
    materialProvider.destroy()
    scene.removeEntity(sunEntity)
    engine.lightManager.destroy(sunEntity)
    EntityManager.get().destroy(sunEntity)
    scene.removeEntity(fillLightEntity)
    engine.lightManager.destroy(fillLightEntity)
    EntityManager.get().destroy(fillLightEntity)
    scene.skybox = null
    daylightSkybox?.let { engine.destroySkybox(it) }
    daylightSkybox = null
    daylightSkyTexture?.let { engine.destroyTexture(it) }
    daylightSkyTexture = null
    engine.destroyIndirectLight(indirectLight)
    engine.destroyTexture(studioCubemap)
    swapChain?.let { engine.destroySwapChain(it) }
    swapChain = null
    engine.flushAndWait()
    engine.destroyRenderer(renderer)
    engine.destroyView(filamentView)
    engine.destroyColorGrading(colorGrading)
    engine.destroyScene(scene)
    engine.destroyCameraComponent(camera.entity)
    EntityManager.get().destroy(camera.entity)
    engine.destroy()
    surfaceView = null
  }

  // ---- xr-live-sim ------------------------------------------------------------------------------

  /** Whether the GLB declares any `extras.xr.spawner` node. */
  private fun hasSimSpawners(glb: ByteBuffer): Boolean {
    val json =
      try {
        XRLiveSceneCoreHelper.extractGlbJsonChunk(glb.duplicate().order(ByteOrder.LITTLE_ENDIAN))
      } catch (e: RuntimeException) {
        null
      } ?: return false
    val root = MiniJson.parseObjectOrNull(json) ?: return false
    return MiniJson.asList(root["nodes"]).orEmpty().any { n ->
      val xr = MiniJson.asMap(MiniJson.asMap(MiniJson.asMap(n)?.get("extras"))?.get("xr"))
      xr?.get("spawner") != null
    }
  }

  /** [entity] and every descendant entity. */
  private fun subtreeOf(entity: Int): IntArray {
    val tm = engine.transformManager
    val out = ArrayList<Int>()
    val stack = ArrayDeque<Int>()
    stack.add(entity)
    while (stack.isNotEmpty() && out.size < MAX_SUBTREE) {
      val e = stack.removeLast()
      out += e
      val ti = tm.getInstance(e)
      if (ti == 0) continue
      tm.getChildren(ti, IntArray(tm.getChildCount(ti))).forEach { stack.add(it) }
    }
    return out.toIntArray()
  }

  /** World scale of [entity] relative to the asset root (product of local transforms). */
  private fun scaleUnderRoot(entity: Int, root: Int): FloatArray {
    val tm = engine.transformManager
    var m = DoubleArray(16).also { for (k in 0 until 16 step 5) it[k] = 1.0 }
    var e = entity
    var depth = 0
    val local = FloatArray(16)
    while (e != 0 && e != root && depth < MAX_DEPTH) {
      val ti = tm.getInstance(e)
      if (ti == 0) break
      tm.getTransform(ti, local)
      val l = DoubleArray(16) { local[it].toDouble() }
      m = com.google.threelive.XRSpatialMath.mat4Multiply(l, m, DoubleArray(16))
      e = tm.getParent(ti)
      depth++
    }
    val s = com.google.threelive.XRSpatialMath.extractScale(m)
    return floatArrayOf(s[0].toFloat(), s[1].toFloat(), s[2].toFloat())
  }

  private fun setSubtreeLayer(subtree: IntArray, visible: Boolean) {
    val rm = engine.renderableManager
    for (e in subtree) {
      val ri = rm.getInstance(e)
      if (ri != 0) rm.setLayerMask(ri, 0xFF, if (visible) VISIBLE_LAYER else 0)
    }
  }

  override fun instantiateNode(templateNodeIndex: Int): Int {
    if (disposed || !instancedAsset) return -1
    val a = asset ?: return -1
    val template = nodeEntities.getOrElse(templateNodeIndex) { 0 }
    if (template == 0) return -1
    val inst =
      freeSimInstances[templateNodeIndex]?.removeLastOrNull()
        ?: run {
          if (simInstances.size + freeSimInstances.values.sumOf { it.size } >= MAX_SIM_INSTANCES) {
            return -1
          }
          val primary = a.instance?.entities ?: return -1
          val k = primary.indexOf(template)
          if (k < 0) return -1
          val copy = assetLoader.createInstance(a) ?: return -1
          val entity = copy.entities.getOrNull(k) ?: return -1
          val tm = engine.transformManager
          val ti = tm.getInstance(entity)
          val rootTi = tm.getInstance(a.root)
          if (ti == 0 || rootTi == 0) return -1
          // Re-parent the copy under the scene root so poses are scene-space like glTF nodes.
          tm.setParent(ti, rootTi)
          val subtree = subtreeOf(entity)
          scene.addEntities(subtree)
          SimInstance(templateNodeIndex, entity, subtree, scaleUnderRoot(template, a.root))
        }
    inst.visible = false
    setSubtreeLayer(inst.subtree, false)
    val id = nextSimInstanceId++
    simInstances[id] = inst
    return id
  }

  override fun setInstancePose(instanceId: Int, position: FloatArray, rotation: FloatArray) {
    val inst = simInstances[instanceId] ?: return
    if (position.size < 3 || rotation.size < 4) return
    val tm = engine.transformManager
    val ti = tm.getInstance(inst.entity)
    if (ti != 0) tm.setTransform(ti, composeTrs(position, rotation, inst.scale, scratch16))
  }

  override fun setInstanceVisible(instanceId: Int, visible: Boolean) {
    val inst = simInstances[instanceId] ?: return
    if (inst.visible == visible) return
    inst.visible = visible
    setSubtreeLayer(inst.subtree, visible)
  }

  override fun removeInstance(instanceId: Int) {
    val inst = simInstances.remove(instanceId) ?: return
    setFlash(inst.subtree, false)
    inst.visible = false
    setSubtreeLayer(inst.subtree, false)
    freeSimInstances.getOrPut(inst.template) { ArrayList() }.add(inst)
  }

  private var nodeOutlineTraits: Map<Int, com.google.threelive.XROutlineTrait> = emptyMap()
  private var selectedNodeIndices: Set<Int> = emptySet()
  private var hostOutlineSpec: String = ""
  private var hostOutlineSelected: Boolean = false
  private var hostOutlineColor: String = "#38bdf8"
  private val selectionHighlights = HashMap<Int, Array<MaterialInstance>>()
  private val selectionOutlineMeshIds = ArrayList<Int>()

  override fun setSelectedNodes(nodeIndices: IntArray) {
    if (disposed) return
    val next = nodeIndices.filter { it >= 0 }.toSet()
    if (next == selectedNodeIndices && selectionHighlights.isNotEmpty() == next.isNotEmpty()) return
    selectedNodeIndices = next
    applySelectionAndOutlines()
  }

  override fun setOutlineOptions(
    outlineSpec: String,
    outlineSelected: Boolean,
    outlineColor: String,
  ) {
    if (disposed) return
    hostOutlineSpec = outlineSpec
    hostOutlineSelected = outlineSelected
    hostOutlineColor = outlineColor.ifBlank { "#38bdf8" }
    rebuildSelectionOutlines()
  }

  private fun applySelectionAndOutlines() {
    restoreAllSelectionHighlights()
    if (selectedNodeIndices.isNotEmpty()) {
      val rm = engine.renderableManager
      val selRgb = com.google.threelive.XRLiveOutlineResolver.SELECTION_EMISSIVE
      for (nodeIdx in selectedNodeIndices) {
        val rootEntity = nodeEntities.getOrElse(nodeIdx) { 0 }
        if (rootEntity == 0) continue
        for (e in subtreeOf(rootEntity)) {
          if (flashed.containsKey(e) || selectionHighlights.containsKey(e)) continue
          val ri = rm.getInstance(e)
          if (ri == 0) continue
          val count = rm.getPrimitiveCount(ri)
          val originals = Array(count) { rm.getMaterialInstanceAt(ri, it) }
          for (p in 0 until count) {
            val dup = MaterialInstance.duplicate(originals[p], "three-live-selected")
            if (dup.material.hasParameter("emissiveFactor")) {
              dup.setParameter("emissiveFactor", selRgb[0], selRgb[1], selRgb[2])
            }
            rm.setMaterialInstanceAt(ri, p, dup)
          }
          selectionHighlights[e] = originals
        }
      }
    }
    rebuildSelectionOutlines()
  }

  private fun restoreAllSelectionHighlights() {
    if (selectionHighlights.isEmpty()) return
    val rm = engine.renderableManager
    for ((e, originals) in selectionHighlights) {
      val ri = rm.getInstance(e)
      if (ri != 0) {
        for (p in originals.indices) {
          val dup = rm.getMaterialInstanceAt(ri, p)
          rm.setMaterialInstanceAt(ri, p, originals[p])
          if (dup !== originals[p]) engine.destroyMaterialInstance(dup)
        }
      }
    }
    selectionHighlights.clear()
  }

  private fun clearSelectionOutlines() {
    for (id in selectionOutlineMeshIds) {
      removeDynamicMesh(id)
    }
    selectionOutlineMeshIds.clear()
  }

  private fun rebuildSelectionOutlines() {
    clearSelectionOutlines()
    val idx = sceneIndex ?: return
    val tm = engine.transformManager
    val worldF = FloatArray(16)
    val worldD = DoubleArray(16)
    val anySel = selectedNodeIndices.isNotEmpty()
    for (nodeIdx in 0 until idx.nodeCount) {
      val meshIdx = idx.nodeMesh.getOrElse(nodeIdx) { -1 }
      if (meshIdx < 0) continue
      val mb = idx.meshBounds.getOrNull(meshIdx) ?: continue
      val outline =
        com.google.threelive.XRLiveOutlineResolver.resolveNodeOutline(
          nodeName = idx.nodeNames.getOrNull(nodeIdx),
          traitOutline = nodeOutlineTraits[nodeIdx],
          isSelected = nodeIdx in selectedNodeIndices,
          anySelected = anySel,
          outlineSpec = hostOutlineSpec,
          outlineSelected = hostOutlineSelected,
          outlineColor = hostOutlineColor,
        ) ?: continue
      val entity = nodeEntities.getOrElse(nodeIdx) { 0 }
      if (entity == 0) continue
      val ti = tm.getInstance(entity)
      if (ti == 0) continue
      tm.getWorldTransform(ti, worldF)
      for (k in 0 until 16) worldD[k] = worldF[k].toDouble()
      val geom =
        com.google.threelive.XRLiveOutlineResolver.buildSelectionOutlineBoxGeometry(
          mb,
          worldD,
          outline.thickness,
        ) ?: continue
      val rgba = com.google.threelive.XRLiveOutlineResolver.parseHexRgba(outline.color)
      val id = addDynamicMesh(geom.first, null, geom.second, rgba, alwaysOnTop = false)
      if (id >= 0) selectionOutlineMeshIds.add(id)
    }
  }

  override fun setNodeFlash(nodeIndex: Int, on: Boolean) {
    val entity = nodeEntities.getOrElse(nodeIndex) { 0 }
    if (entity != 0) setFlash(subtreeOf(entity), on)
  }

  override fun setInstanceFlash(instanceId: Int, on: Boolean) {
    simInstances[instanceId]?.let { setFlash(it.subtree, on) }
  }

  /**
   * Swaps the renderables of [entities] to red-emissive duplicates of their materials ([on]), or
   * back. Duplicates keep textures and factors, and other nodes sharing a material are unaffected.
   */
  private fun setFlash(entities: IntArray, on: Boolean) {
    val rm = engine.renderableManager
    for (e in entities) {
      val ri = rm.getInstance(e)
      if (ri == 0) continue
      if (on) {
        if (flashed.containsKey(e)) continue
        selectionHighlights.remove(e)?.let { saved ->
          for (p in saved.indices) {
            val selDup = rm.getMaterialInstanceAt(ri, p)
            rm.setMaterialInstanceAt(ri, p, saved[p])
            if (selDup !== saved[p]) engine.destroyMaterialInstance(selDup)
          }
        }
        val count = rm.getPrimitiveCount(ri)
        val originals = Array(count) { rm.getMaterialInstanceAt(ri, it) }
        for (p in 0 until count) {
          val dup = MaterialInstance.duplicate(originals[p], "xr-sim-flash")
          if (dup.material.hasParameter("emissiveFactor")) {
            dup.setParameter(
              "emissiveFactor",
              FLASH_EMISSIVE[0],
              FLASH_EMISSIVE[1],
              FLASH_EMISSIVE[2],
            )
          }
          rm.setMaterialInstanceAt(ri, p, dup)
        }
        flashed[e] = originals
      } else {
        val originals = flashed.remove(e) ?: continue
        for (p in originals.indices) {
          val dup = rm.getMaterialInstanceAt(ri, p)
          rm.setMaterialInstanceAt(ri, p, originals[p])
          if (dup !== originals[p]) engine.destroyMaterialInstance(dup)
        }
      }
    }
  }

  private fun restoreAllFlashes() {
    if (flashed.isEmpty()) return
    setFlash(flashed.keys.toIntArray(), false)
    flashed.clear()
  }

  override fun setCameraFollow(
    target: DoubleArray?,
    polarDeg: Double,
    distance: Double,
    reframe: Boolean,
  ) {
    setCameraFollow(target, polarDeg, distance, reframe, Double.NaN)
  }

  override fun setCameraFollow(
    target: DoubleArray?,
    polarDeg: Double,
    distance: Double,
    reframe: Boolean,
    thetaDeg: Double,
  ) {
    orbit.follow(target)
    if (target != null && reframe) orbit.frameFollow(polarDeg, distance, thetaDeg)
  }

  /** Spawned instance owning [entity] (itself or an ancestor), or `-1`. */
  private fun instanceOfEntity(entity: Int): Int {
    if (simInstances.isEmpty()) return -1
    val tm = engine.transformManager
    var e = entity
    var depth = 0
    while (e != 0 && depth < MAX_DEPTH) {
      for ((id, inst) in simInstances) if (inst.entity == e) return id
      val ti = tm.getInstance(e)
      if (ti == 0) return -1
      e = tm.getParent(ti)
      depth++
    }
    return -1
  }

  // ---- AR ----

  private var arTracker: FilamentArTracker? = null
  private var arBackground: FilamentArBackground? = null
  private val arModelMatrix = FloatArray(16)
  private var arPlaced = false
  private var arLight: FilamentArLight? = null
  private var arIndirectLight: IndirectLight? = null

  /** Whether an AR session is drawing the camera behind the scene. */
  val isArActive: Boolean
    get() = arTracker != null

  /**
   * Hands the camera, the model's placement, and touches to [tracker], and draws the camera feed it
   * sends to the returned [FilamentArBackground]. Call [stopAr] to return to orbit viewing.
   */
  fun startAr(tracker: FilamentArTracker): FilamentArBackground {
    check(!disposed) { "Renderer is disposed" }
    stopAr()
    val bytes = appContext.assets.open(FilamentArBackground.ASSET).use { it.readBytes() }
    val payload =
      ByteBuffer.allocateDirect(bytes.size).order(ByteOrder.nativeOrder()).apply {
        put(bytes)
        rewind()
      }
    val background = FilamentArBackground(engine, scene, payload)
    arBackground = background
    arPlaced = false
    arModelMatrix.fill(0f)
    arTracker = tracker
    scene.skybox = null
    tracker.onArViewport(viewportWidth, viewportHeight)
    return background
  }

  /**
   * Lights the model like the room, from an AR system's estimate: the direction of and linear RGB
   * intensity of the main light, and nine RGB spherical harmonics coefficients of the room's
   * radiance. A few calls per second are enough; estimates are smoothed. Ignored outside AR and for
   * scenes with a time of day, which bring their own light.
   *
   * Scenes with their own lights keep them, and take only the ambient light from the room.
   */
  fun setArLight(towardLight: FloatArray, intensity: FloatArray, ambientSh: FloatArray) {
    if (disposed || arTracker == null || daylightController.evaluate() != null) return
    val light = arLight ?: FilamentArLight().also { arLight = it }
    if (!light.update(towardLight, intensity, ambientSh, AR_LIGHT_BLEND)) return
    if (studioLightsEnabled(sceneIndex?.punctualLights?.any { it.intensity > 0f } == true, false)) {
      val lm = engine.lightManager
      val sun = lm.getInstance(sunEntity)
      if (sun != 0) {
        lm.setDirection(sun, light.direction[0], light.direction[1], light.direction[2])
        lm.setColor(sun, light.color[0], light.color[1], light.color[2])
        lm.setIntensity(sun, filamentLightIntensity("directional", light.intensity))
      }
      val fill = lm.getInstance(fillLightEntity)
      if (fill != 0) lm.setIntensity(fill, 0f)
    }
    val next =
      IndirectLight.Builder()
        .reflections(studioCubemap)
        .irradiance(3, light.irradiance)
        .intensity(AMBIENT_LUX * light.ambientScale)
        .build(engine)
    scene.indirectLight = next
    arIndirectLight?.let { engine.destroyIndirectLight(it) }
    arIndirectLight = next
  }

  /** Ends AR and restores the orbit camera, the backdrop, the lights, and the model's position. */
  fun stopAr() {
    if (arTracker == null) return
    arTracker = null
    arPlaced = false
    arModelMatrix.fill(0f)
    arBackground?.destroy()
    arBackground = null
    scene.skybox = daylightSkybox
    arLight = null
    arIndirectLight?.let {
      applyActiveIndirectLight()
      engine.destroyIndirectLight(it)
      arIndirectLight = null
      applyDaylight()
    }
  }

  /** The loaded model's box as center x, y, z then half-size x, y, z, or `null` with no model. */
  fun modelBounds(): FloatArray? = asset?.boundingBox?.let { it.center + it.halfExtent }

  // ---- Frame loop ------------------------------------------------------------------------------

  private fun renderFrame(frameTimeNanos: Long) {
    if (disposed) return
    choreographer.postFrameCallback(frameCallback)
    val dt = if (lastFrameNanos == 0L) 0.0 else (frameTimeNanos - lastFrameNanos) / 1e9
    lastFrameNanos = frameTimeNanos

    val nowMs = SystemClock.uptimeMillis()
    orbitKeyboard.step(dt, orbit, viewportHeight.toDouble(), nowMs)
    orbit.step(dt, nowMs, pointerDown)?.let { listener?.onCameraChange(it) }
    asset?.let { a ->
      val tm = engine.transformManager
      val ri = tm.getInstance(a.root)
      if (ri != 0) {
        orbit.modelRootMatrix(rootMatrix)
        val s = modelScale
        if (s.isFinite() && s > 0f && kotlin.math.abs(s - 1f) > 1e-4f) {
          rootMatrix[0] *= s
          rootMatrix[1] *= s
          rootMatrix[2] *= s
          rootMatrix[4] *= s
          rootMatrix[5] *= s
          rootMatrix[6] *= s
          rootMatrix[8] *= s
          rootMatrix[9] *= s
          rootMatrix[10] *= s
        }
        tm.setTransform(ri, rootMatrix)
      }
    }
    orbit.eye(eye)
    orbit.target(target)
    val aspect = if (viewportHeight > 0) viewportWidth.toDouble() / viewportHeight else 1.0
    val far = Math.max(orbit.boundsRadius * 20, 100.0)
    val near = 0.05
    // In AR the tracker moves the camera. When it loses track for a moment it leaves the camera
    // where it was, so the model must not jump to the orbit view.
    if (arTracker == null) {
      camera.lookAt(eye[0], eye[1], eye[2], target[0], target[1], target[2], 0.0, 1.0, 0.0)
      val fovDeg = orbit.effectiveFieldOfViewDeg(aspect)
      val shift = cameraLensShift.toDouble()
      if (kotlin.math.abs(shift) > 1e-4) {
        val halfH = near * kotlin.math.tan(Math.toRadians(fovDeg) * 0.5)
        val halfW = halfH * aspect
        camera.setProjection(
          Camera.Projection.PERSPECTIVE,
          -halfW,
          halfW,
          halfH * (-1.0 + 2.0 * shift),
          halfH * (1.0 + 2.0 * shift),
          near,
          far,
        )
      } else {
        camera.setProjection(fovDeg, aspect, near, far, Camera.Fov.VERTICAL)
      }
    }
    arTracker?.let { ar ->
      val placed = ar.onArFrame(camera, near, far, arModelMatrix)
      arPlaced = placed
      asset?.let { a ->
        val ri = engine.transformManager.getInstance(a.root)
        // Shrink to nothing until there is somewhere to put the model.
        if (!placed) {
          arModelMatrix.fill(0f)
          arModelMatrix[0] = 1e-5f
          arModelMatrix[5] = 1e-5f
          arModelMatrix[10] = 1e-5f
          arModelMatrix[13] = -1000f
          arModelMatrix[15] = 1f
        }
        if (ri != 0) engine.transformManager.setTransform(ri, arModelMatrix)
      }
    }
    camera.getModelMatrix(cameraWorld)
    if (shadowMapsMode != "off") {
      val idx = sceneIndex
      if (idx != null) {
        var hasLocalCaster = false
        for (pl in idx.punctualLights) {
          if ((pl.type == "point" || pl.type == "spot") && pl.shadow?.cast == true) {
            hasLocalCaster = true
            break
          }
        }
        if (hasLocalCaster) {
          val prev = lastLocalShadowCamPos
          val moved =
            if (prev == null) {
              true
            } else {
              val dx = eye[0] - prev[0]
              val dy = eye[1] - prev[1]
              val dz = eye[2] - prev[2]
              val d2 = dx * dx + dy * dy + dz * dz
              d2.isFinite() && d2 > 0.01
            }
          if (moved) {
            val nextLocal =
              computeActiveLocalShadowNodes(
                index = idx,
                timeOfDayActive = daylightController.isActive,
                camX = eye[0],
                camY = eye[1],
                camZ = eye[2],
              )
            lastLocalShadowCamPos = doubleArrayOf(eye[0], eye[1], eye[2])
            if (nextLocal.size != activeLocalShadowLightNodes.size ||
                !activeLocalShadowLightNodes.containsAll(nextLocal)
            ) {
              applyShadowLightState()
            }
          }
        }
      }
    }

    advanceAnimation(dt)
    if (dt > 0.0 && tslGraphsByIndex.any { it?.usesTime == true }) {
      tslElapsedSec =
        TslMaterialCompiler.safeMod(
          tslElapsedSec + dt.toFloat(),
          TslMaterialCompiler.TIME_PERIOD_SEC,
        )
      for (m in tslGraphsByIndex.indices) {
        val g = tslGraphsByIndex[m] ?: continue
        val buf = tslBuffersByIndex[m] ?: continue
        if (g.usesTime) {
          buf[64] = tslElapsedSec
          applyTslBufferToMaterial(m, buf)
        }
      }
    }
    listener?.onFrame(dt, cameraWorld)
    if (boneMatricesDirty) {
      asset?.instance?.animator?.updateBoneMatrices()
      boneMatricesDirty = false
    }

    val sc = swapChain ?: return
    if (renderer.beginFrame(sc, frameTimeNanos)) {
      renderer.render(filamentView)
      val cap = pendingCapture
      if (cap != null) {
        pendingCapture = null
        readFrame(cap.first, cap.second)
      } else {
        pendingPhotoCapture?.let { (opts, callback) ->
          pendingPhotoCapture = null
          readPhoto(opts, callback)
        }
      }
      renderer.endFrame()
    }
  }

  override fun captureFrame(maxEdge: Int, callback: (CapturedFrame?) -> Unit) {
    mainHandler.post {
      if (
        disposed ||
          swapChain == null ||
          captureInFlight ||
          pendingCapture != null ||
          pendingPhotoCapture != null
      ) {
        callback(null)
      } else {
        pendingCapture = maxEdge to callback
      }
    }
  }

  /**
   * Captures the next rendered swapchain frame encoded in [options.format] (PNG/JPEG/WebP) at
   * dimensions resolved via [com.google.threelive.PhotoCaptureDimensions.resolve] (clamped to even
   * dims <= `min(maxDimension, 4096)`). Note: reads from the active swapchain surface resolution.
   */
  override fun capturePhoto(
    options: com.google.threelive.CapturePhotoOptions,
    callback: (com.google.threelive.CapturedPhoto?) -> Unit,
  ) {
    mainHandler.post {
      if (
        disposed ||
          swapChain == null ||
          captureInFlight ||
          pendingCapture != null ||
          pendingPhotoCapture != null
      ) {
        callback(null)
      } else {
        pendingPhotoCapture = options to callback
      }
    }
  }

  private fun readPhoto(
    options: com.google.threelive.CapturePhotoOptions,
    callback: (com.google.threelive.CapturedPhoto?) -> Unit,
  ) {
    val w = viewportWidth
    val h = viewportHeight
    val byteCount = w.toLong() * h.toLong() * 4L
    if (w <= 0 || h <= 0 || byteCount <= 0L || byteCount > Int.MAX_VALUE.toLong()) {
      callback(null)
      return
    }
    val pixels =
      try {
        ByteBuffer.allocateDirect(byteCount.toInt())
      } catch (_: RuntimeException) {
        callback(null)
        return
      } catch (_: OutOfMemoryError) {
        callback(null)
        return
      }
    captureInFlight = true
    val descriptor =
      Texture.PixelBufferDescriptor(
        pixels,
        Texture.Format.RGBA,
        Texture.Type.UBYTE,
        1,
        0,
        0,
        w,
        mainHandler,
      ) {
        captureInFlight = false
        if (disposed || encoder.isShutdown) {
          callback(null)
        } else {
          try {
            encoder.execute { callback(encodePhoto(pixels, w, h, options)) }
          } catch (_: java.util.concurrent.RejectedExecutionException) {
            callback(null)
          }
        }
      }
    try {
      renderer.readPixels(0, 0, w, h, descriptor)
    } catch (e: RuntimeException) {
      captureInFlight = false
      callback(null)
    }
  }

  /**
   * Reads back the frame just rendered (inside beginFrame / endFrame) and encodes it off-thread.
   */
  private fun readFrame(maxEdge: Int, callback: (CapturedFrame?) -> Unit) {
    val w = viewportWidth
    val h = viewportHeight
    val world = cameraWorld.copyOf()
    val proj =
      camera.getProjectionMatrix(DoubleArray(16)).let { m -> FloatArray(16) { m[it].toFloat() } }
    val pixels = ByteBuffer.allocateDirect(w * h * 4)
    captureInFlight = true
    val descriptor =
      Texture.PixelBufferDescriptor(
        pixels,
        Texture.Format.RGBA,
        Texture.Type.UBYTE,
        1,
        0,
        0,
        w,
        mainHandler,
      ) {
        captureInFlight = false
        encoder.execute { callback(encodeJpeg(pixels, w, h, maxEdge, world, proj)) }
      }
    try {
      renderer.readPixels(0, 0, w, h, descriptor)
    } catch (e: RuntimeException) {
      captureInFlight = false
      callback(null)
    }
  }

  private fun advanceAnimation(dt: Double) {
    val hasBlends = animationBlend.layers.isNotEmpty()
    if (transportExplicitlyControlled) {
      val stepped = animationTransport.step(dt)
      if (!stepped && !hasBlends && clampedAnimationTimes.isEmpty() && !boneMatricesDirty) return
      val animator = asset?.instance?.animator ?: return
      val count = animator.animationCount
      val idx = animationTransport.activeIndex
      var basePoseApplied = false
      if (idx in 0 until count) {
        animationTime = animationTransport.currentTimeSec
        animator.applyAnimation(idx, animationTime.toFloat())
        basePoseApplied = true
      }
      if (!animationTransport.playing) {
        playingAnimation = null
      }
      if (hasBlends) {
        animationBlend.step(dt)
        for (layer in animationBlend.layers) {
          if (layer.clipIndex in 0 until count && layer.effectiveWeight > 1e-4) {
            val sampleT = AnimationBlendController.sampleTimeSec(layer).toFloat()
            if (!basePoseApplied) {
              if (layer.effectiveWeight >= 0.999) {
                animator.applyAnimation(layer.clipIndex, sampleT)
              } else {
                animator.applyAnimation(layer.clipIndex, 0f)
                val alpha = (1.0 - layer.effectiveWeight).coerceIn(0.0, 1.0).toFloat()
                animator.applyCrossFade(layer.clipIndex, sampleT, alpha)
              }
              basePoseApplied = true
            } else {
              val alpha = (1.0 - layer.effectiveWeight).coerceIn(0.0, 1.0).toFloat()
              animator.applyCrossFade(layer.clipIndex, sampleT, alpha)
            }
          }
        }
      }
      if (clampedAnimationTimes.isNotEmpty()) {
        for ((cIdx, cTime) in clampedAnimationTimes) {
          if (cIdx in 0 until count) animator.applyAnimation(cIdx, cTime.toFloat())
        }
      }
      animator.updateBoneMatrices()
      boneMatricesDirty = false
      return
    }
    val index = playingAnimation
    if (index == null && !hasBlends && clampedAnimationTimes.isEmpty() && !boneMatricesDirty) return
    val animator = asset?.instance?.animator ?: return
    val count = animator.animationCount
    val blendedIndices =
      if (index != null && index < 0 && hasBlends) {
        animationBlend.layers.mapTo(HashSet()) { it.clipIndex }
      } else {
        emptySet<Int>()
      }
    var basePoseApplied = false
    if (index != null) {
      animationTime += dt
      if (index < 0) {
        for (i in 0 until count) {
          if (i !in blendedIndices && !isClipSuperseded(i)) {
            applyLooped(animator, i)
            basePoseApplied = true
          }
        }
      } else if (index < count) {
        applyLooped(animator, index)
        basePoseApplied = true
        val from = fadeFromAnimation
        if (from in 0 until count) {
          fadeFromTime += dt
          fadeElapsedMs += dt * 1000
          val alpha = AnimationCrossfade.weight(fadeElapsedMs, animationCrossfadeDurationMs)
          val d = animator.getAnimationDuration(from).toDouble()
          val t = if (d > 1e-6) fadeFromTime % d else 0.0
          animator.applyCrossFade(from, t.toFloat(), alpha.toFloat())
          if (alpha >= 1.0) fadeFromAnimation = -1
        }
      }
    }
    if (hasBlends) {
      animationBlend.step(dt)
      for (layer in animationBlend.layers) {
        if (layer.clipIndex in 0 until count && layer.effectiveWeight > 1e-4) {
          val sampleT = AnimationBlendController.sampleTimeSec(layer).toFloat()
          if (!basePoseApplied) {
            if (layer.effectiveWeight >= 0.999) {
              animator.applyAnimation(layer.clipIndex, sampleT)
            } else {
              animator.applyAnimation(layer.clipIndex, 0f)
              val alpha = (1.0 - layer.effectiveWeight).coerceIn(0.0, 1.0).toFloat()
              animator.applyCrossFade(layer.clipIndex, sampleT, alpha)
            }
            basePoseApplied = true
          } else {
            // Filament applyCrossFade lerps (1 - alpha) * prevAnim + alpha * currentPose.
            val alpha = (1.0 - layer.effectiveWeight).coerceIn(0.0, 1.0).toFloat()
            animator.applyCrossFade(layer.clipIndex, sampleT, alpha)
          }
        }
      }
    }
    if (clampedAnimationTimes.isNotEmpty()) {
      for ((cIdx, cTime) in clampedAnimationTimes) {
        if (cIdx in 0 until count) {
          animator.applyAnimation(cIdx, cTime.toFloat())
        }
      }
    }
    animator.updateBoneMatrices()
    boneMatricesDirty = false
  }

  private fun applyLooped(animator: com.google.android.filament.gltfio.Animator, i: Int) {
    val d = animator.getAnimationDuration(i).toDouble()
    val t = if (d > 1e-6) animationTime % d else 0.0
    animator.applyAnimation(i, t.toFloat())
  }

  // ---- Node mapping and picking
  // ------------------------------------------------------------------

  private fun mapNodes(loaded: FilamentAsset, index: GltfSceneIndex) {
    val tm = engine.transformManager
    val nameByEntity = HashMap<Int, String>()
    for (name in index.nodeNames) {
      if (name.isNullOrEmpty()) continue
      val ents = loaded.getEntitiesByName(name)
      for (e in ents) {
        if (e != 0) nameByEntity[e] = name
      }
    }
    val childrenOf = { e: Int ->
      val ti = tm.getInstance(e)
      if (ti == 0) {
        IntArray(0)
      } else {
        // TransformManager stores children as an intrusive linked list with push_front order,
        // so reversing restores the original glTF node order.
        tm.getChildren(ti, IntArray(tm.getChildCount(ti))).apply { reverse() }
      }
    }
    // In gltfio AssetLoader, loaded.root has a single child: loaded.instance.root, whose
    // children are the actual glTF scene root nodes.
    val instanceRoot = loaded.instance?.root ?: 0
    val instanceKids = if (instanceRoot != 0) childrenOf(instanceRoot) else IntArray(0)
    val rootKids = if (instanceKids.isNotEmpty()) instanceKids else childrenOf(loaded.root)
    nodeEntities =
      index.matchEntities(rootKids, childrenOf, { nameByEntity[it] ?: loaded.getName(it) })
    for (node in 0 until index.nodeCount) {
      if (nodeEntities[node] == 0) {
        val name = index.nodeNames[node]
        if (!name.isNullOrEmpty()) {
          nodeEntities[node] = loaded.getFirstEntityByName(name)
        }
      }
    }
    entityToNode.clear()
    for ((node, e) in nodeEntities.withIndex()) if (e != 0) entityToNode[e] = node

    val rm = engine.renderableManager
    val matCount = MAX_MATERIALS.coerceAtMost(materialCountOf(index))
    val lists = Array(matCount) { ArrayList<MaterialInstance>() }
    tslGraphsByIndex = Array(matCount) { index.materialTslGraphs.getOrNull(it) }
    tslBuffersByIndex = Array(matCount) { tslGraphsByIndex[it]?.createDefaultBuffer() }
    tslUsesFilamat = BooleanArray(matCount)
    tslElapsedSec = 0f

    val compiledFilamatByMat = arrayOfNulls<MaterialInstance>(matCount)
    for (m in 0 until matCount) {
      val g = tslGraphsByIndex[m] ?: continue
      val compiled =
        TslFilamatBridge.compileOrLoadMaterial(
          context = appContext,
          engine = engine,
          graph = g,
          isTransparent = index.materialAlphaBlend.getOrElse(m) { false },
          doubleSided = index.materialDoubleSided.getOrElse(m) { false },
          baseColor = index.materialBaseColors.getOrElse(m) { floatArrayOf(1f, 1f, 1f, 1f) },
          emissive = index.materialEffectiveEmissive(m),
          roughness = index.materialRoughness.getOrElse(m) { 0.5f },
          metallic = index.materialMetallic.getOrElse(m) { 0f },
        )
      if (compiled != null) {
        ownedTslMaterials.add(compiled)
        val mi = compiled.createInstance()
        ownedTslInstances.add(mi)
        tslBuffersByIndex[m]?.let { TslFilamatBridge.bindUniformBuffer(mi, it) }
        compiledFilamatByMat[m] = mi
        tslUsesFilamat[m] = true
      }
    }

    cutawayShadowSuppressed.clear()
    baseCastShadowByNode = index.nodeCastShadow.copyOf()
    val shadowsOn = shadowMapsMode != "off"
    for (node in 0 until index.nodeCount) {
      val ri = rm.getInstance(nodeEntities[node].takeIf { it != 0 } ?: continue)
      if (ri == 0) continue
      rm.setCastShadows(ri, shadowsOn && index.nodeCastShadow[node])
      rm.setReceiveShadows(ri, index.nodeReceiveShadow[node])
      val mats = index.materialsOfNode(node)
      for (p in 0 until minOf(rm.getPrimitiveCount(ri), mats.size)) {
        val m = mats[p]
        if (m in lists.indices) {
          val overrideMi = compiledFilamatByMat[m]
          if (overrideMi != null) {
            rm.setMaterialInstanceAt(ri, p, overrideMi)
            if (lists[m].none { it === overrideMi }) lists[m].add(overrideMi)
          } else {
            val mi = rm.getMaterialInstanceAt(ri, p)
            if (lists[m].none { it === mi }) lists[m].add(mi)
          }
        }
      }
    }
    @Suppress("UNCHECKED_CAST")
    materialInstances = lists as Array<MutableList<MaterialInstance>>
    for (m in 0 until minOf(materialInstances.size, index.materialBaseColors.size)) {
      val buf = tslBuffersByIndex.getOrNull(m)
      if (buf != null) {
        applyTslBufferToMaterial(m, buf)
      } else {
        setMaterialFactors(
          materialIndex = m,
          baseColorFactor = index.materialBaseColors[m],
          emissiveFactor = index.materialEffectiveEmissive(m),
          metallicFactor = index.materialMetallic[m],
          roughnessFactor = index.materialRoughness[m],
        )
      }
    }

    envBalancedMaterials.clear()
    lightBaselines.clear()
    baselineBloom = index.sceneBloom
    daylightController.setSceneMoods(index.sceneMoods)
    daylightController.setSkyOptions(index.sceneSky)
    daylightController.setSolarOptions(index.sceneSolar)
    setFogOptions(index.sceneFog)
    applyDaylight()
  }

  private fun applyLightShadowOptions(
    lm: LightManager,
    lightInstance: Int,
    mapSize: Int,
    constantBias: Float,
    normalBias: Float,
    lightSize: Float,
    isDirectional: Boolean = false,
    shadowCascades: Int = 1,
    cascadeSplitPositions: FloatArray? = null,
    shadowFar: Float = 0f,
    stable: Boolean = false,
  ) {
    val csOn = isDirectional && isContactShadowsActive()
    val opts =
      buildLightShadowOptions(
        mapSize = mapSize,
        constantBias = constantBias,
        normalBias = normalBias,
        lightSize = lightSize,
        screenSpaceContactShadows = csOn,
        contactShadowDistance = contactShadowDistance,
        contactShadowSteps = if (effectiveAoQuality() == "high") 12 else 8,
        shadowCascades = if (isDirectional) shadowCascades else 1,
        cascadeSplitPositions = if (isDirectional) cascadeSplitPositions else null,
        shadowFar = if (isDirectional) shadowFar else 0f,
        stable = isDirectional && stable,
      )
    runCatching {
      lm.javaClass
        .getMethod(
          "setShadowOptions",
          Int::class.javaPrimitiveType,
          LightManager.ShadowOptions::class.java,
        )
        .invoke(lm, lightInstance, opts)
    }
  }

  private fun computeActiveLocalShadowNodes(
    index: GltfSceneIndex,
    timeOfDayActive: Boolean,
    camX: Double,
    camY: Double,
    camZ: Double,
  ): List<Int> {
    if (_maxLocalShadowLights <= 0) return emptyList()
    val tm = engine.transformManager
    val localCandidates = ArrayList<com.google.threelive.LocalShadowLightCandidate>()
    for (pl in index.punctualLights) {
      if (pl.shadow?.cast != true || (pl.type != "point" && pl.type != "spot")) continue
      val entity = nodeEntities.getOrElse(pl.nodeIndex) { 0 }
      if (entity == 0 || entity in hiddenEntities) continue
      val baseline =
        lightBaselines.getOrPut(pl.nodeIndex) {
          com.google.threelive.LightBaseline(
            intensity = pl.intensity,
            color =
              if (pl.color.size >= 3) floatArrayOf(pl.color[0], pl.color[1], pl.color[2])
              else floatArrayOf(1f, 1f, 1f),
            decay = pl.decay,
          )
        }
      val effIntensity =
        if (timeOfDayActive) {
          val trait = nodeLightingTraits[pl.nodeIndex]
          val effRole = pl.role ?: trait?.role
          daylightController
            .resolveLight(
              baseline = baseline,
              role = effRole,
              perLightMoods = pl.moodOverrides,
              trait = trait,
              isLamp = effRole != "sun",
            )
            .intensity
            .toDouble()
        } else {
          baseline.intensity.toDouble()
        }
      if (!effIntensity.isFinite() || effIntensity <= 0.0) continue
      val ti = tm.getInstance(entity)
      var wx = 0.0
      var wy = 0.0
      var wz = 0.0
      if (ti != 0) {
        tm.getWorldTransform(ti, localShadowWorldXf)
        wx = localShadowWorldXf[12].toDouble()
        wy = localShadowWorldXf[13].toDouble()
        wz = localShadowWorldXf[14].toDouble()
      }
      localCandidates.add(
        com.google.threelive.LocalShadowLightCandidate(
          id = pl.nodeIndex,
          x = wx,
          y = wy,
          z = wz,
          intensity = effIntensity,
          range = pl.range.toDouble(),
          isCurrentlyActive = activeLocalShadowLightNodes.contains(pl.nodeIndex),
        ),
      )
    }
    return RenderScalePolicy.selectNearestLocalShadowLights(
      candidates = localCandidates,
      camX = camX,
      camY = camY,
      camZ = camZ,
      maxCount = _maxLocalShadowLights,
    )
  }

  private fun applyShadowLightState() {
    val lm = engine.lightManager
    val shadowsDisabled = shadowMapsMode == "off"
    val index = sceneIndex
    val hasScenePunctualLights = index?.punctualLights?.any { it.intensity > 0f } == true
    val timeOfDayActive = daylightController.isActive
    val useStudioLights = studioLightsEnabled(hasScenePunctualLights, timeOfDayActive)
    val shadowLightNodeSet = HashSet<Int>()
    if (!shadowsDisabled && index != null) {
      orbit.eye(eye)
      var dirShadowCount = 0
      for (pl in index.punctualLights) {
        if (pl.shadow?.cast == true && pl.type == "directional" && dirShadowCount < 4) {
          val muted =
            timeOfDayActive &&
              daylightController.shouldMuteAuthoredDirectional(
                lightType = pl.type,
                role = pl.role,
                perLightMoods = pl.moodOverrides,
                trait = nodeLightingTraits[pl.nodeIndex],
              )
          if (!muted) {
            shadowLightNodeSet.add(pl.nodeIndex)
            dirShadowCount++
          }
        }
      }
      val chosenLocal =
        computeActiveLocalShadowNodes(
          index = index,
          timeOfDayActive = timeOfDayActive,
          camX = eye[0],
          camY = eye[1],
          camZ = eye[2],
        )
      activeLocalShadowLightNodes.clear()
      activeLocalShadowLightNodes.addAll(chosenLocal)
      shadowLightNodeSet.addAll(chosenLocal)
      lastLocalShadowCamPos = doubleArrayOf(eye[0], eye[1], eye[2])
    } else {
      activeLocalShadowLightNodes.clear()
    }
    val shadowLights =
      if (shadowLightNodeSet.isEmpty() || index == null) {
        emptyList()
      } else {
        index.punctualLights.filter { it.shadow?.cast == true && shadowLightNodeSet.contains(it.nodeIndex) }
      }
    val sunInstance = lm.getInstance(sunEntity)
    val fillInstance = lm.getInstance(fillLightEntity)
    if (!timeOfDayActive) {
      if (sunInstance != 0) {
        lm.setIntensity(sunInstance, if (useStudioLights) SUN_LUX else 0f)
      }
      if (fillInstance != 0) {
        lm.setIntensity(fillInstance, if (useStudioLights) FILL_LUX else 0f)
      }
    }
    val daylightSunActive =
      if (timeOfDayActive) {
        com.google.threelive.DaylightController.isDirectionalSunActive(
          daylightController.evaluate()?.sunIntensity ?: 0f
        )
      } else {
        false
      }
    if (sunInstance != 0) {
      val sunCasts =
        sunShadowCasterEnabled(
          shadowsDisabled = shadowsDisabled,
          timeOfDayActive = timeOfDayActive,
          hasScenePunctualLights = hasScenePunctualLights,
          hasExplicitShadowCasters = shadowLights.isNotEmpty(),
          daylightSunActive = daylightSunActive,
        )
      lm.setShadowCaster(sunInstance, sunCasts)
      val sceneRadius =
        orbit.framingRadius.takeIf { it.isFinite() && it > 0.0 }?.toFloat() ?: 1f
      val bMin = sceneBoundsMin ?: floatArrayOf(-sceneRadius, -sceneRadius, -sceneRadius)
      val bMax = sceneBoundsMax ?: floatArrayOf(sceneRadius, sceneRadius, sceneRadius)
      if (sunCasts) {
        val sunMapSize = if (sceneRadius > 8f) 2048 else 1024
        val sunToLight =
          if (timeOfDayActive) {
            daylightController.evaluate()?.lightDirection ?: floatArrayOf(0.5f, 1.0f, 0.8f)
          } else {
            floatArrayOf(0.5f, 1.0f, 0.8f)
          }
        val sunTight =
          RenderScalePolicy.computeTightDirectionalShadowBounds(
            boundsMin = bMin,
            boundsMax = bMax,
            lightDirection = sunToLight,
            minHalfExtent = 0.5f,
          )
        val sunCascades = RenderScalePolicy.computeFilamentShadowCascades(sunTight.halfExtent)
        val sunNormalBiasTexels =
          RenderScalePolicy.computeFilamentTexelNormalBias(
            frustumHalfExtent = sunTight.halfExtent,
            mapSize = sunMapSize,
            explicitNormalBias = null,
          )
        applyLightShadowOptions(
          lm = lm,
          lightInstance = sunInstance,
          mapSize = sunMapSize,
          constantBias = 0.001f,
          normalBias = sunNormalBiasTexels,
          lightSize = 0.15f,
          isDirectional = true,
          shadowCascades = sunCascades,
          cascadeSplitPositions =
            if (sunCascades > 1) floatArrayOf(RenderScalePolicy.FILAMENT_TWO_CASCADE_SPLIT) else null,
          shadowFar = RenderScalePolicy.computeFilamentShadowFar(sunTight),
          stable = sunCascades > 1,
        )
      }
    }
    if (index == null) return
    for (pl in index.punctualLights) {
      val entity = nodeEntities.getOrElse(pl.nodeIndex) { 0 }
      if (entity == 0) continue
      val li = lm.getInstance(entity)
      if (li == 0) continue
      val baseline =
        lightBaselines.getOrPut(pl.nodeIndex) {
          com.google.threelive.LightBaseline(
            intensity = pl.intensity,
            color =
              if (pl.color.size >= 3) floatArrayOf(pl.color[0], pl.color[1], pl.color[2])
              else floatArrayOf(1f, 1f, 1f),
            decay = pl.decay,
          )
        }
      val trait = nodeLightingTraits[pl.nodeIndex]
      val resolved =
        if (timeOfDayActive) {
          val effRole = pl.role?.trim()?.takeIf { it.isNotEmpty() } ?: trait?.role
          if (
            daylightController.shouldMuteAuthoredDirectional(
              lightType = pl.type,
              role = effRole,
              perLightMoods = pl.moodOverrides,
              trait = trait,
            )
          ) {
            com.google.threelive.ResolvedLightState(
              intensity = 0f,
              color = baseline.color,
              decay = baseline.decay,
            )
          } else {
            val isSun = effRole == "sun"
            val isLamp = !isSun && (pl.type == "point" || pl.type == "spot" || trait != null)
            daylightController.resolveLight(
              baseline = baseline,
              role = effRole,
              perLightMoods = pl.moodOverrides,
              trait = trait,
              isLamp = isLamp,
            )
          }
        } else {
          com.google.threelive.ResolvedLightState(
            intensity = baseline.intensity,
            color = baseline.color,
            decay = baseline.decay,
          )
        }
      val rCol = resolved.color
      lm.setColor(
        li,
        if (rCol.size > 0 && rCol[0].isFinite()) rCol[0] else 1f,
        if (rCol.size > 1 && rCol[1].isFinite()) rCol[1] else 1f,
        if (rCol.size > 2 && rCol[2].isFinite()) rCol[2] else 1f,
      )
      // Calibrate Three.js KHR_lights_punctual intensities against Filament's Sunny-16 exposure.
      val effInt = if (resolved.intensity.isFinite()) resolved.intensity.coerceAtLeast(0f) else 0f
      lm.setIntensity(li, filamentLightIntensity(pl.type, effInt))
      if (pl.range > 0f && (pl.type == "point" || pl.type == "spot")) {
        val decScale =
          resolved.decay?.takeIf { it.isFinite() }?.let { dec ->
            Math.pow(2.0, (2.0 - dec.coerceIn(0f, 4f)).toDouble()).toFloat().coerceIn(0.35f, 2.5f)
          } ?: 1f
        lm.setFalloff(li, pl.range * decScale)
      }
      val sh = pl.shadow
      val isCaster =
        !shadowsDisabled && sh?.cast == true && shadowLights.any { it.nodeIndex == pl.nodeIndex }
      lm.setShadowCaster(li, isCaster)
      if (isCaster && sh != null) {
        val clampedMapSize = sh.mapSize.coerceIn(256, 2048)
        var dirCascades = 1
        var dirShadowFar = 0f
        val normalBiasTexels =
          if (pl.type == "directional") {
            val sceneRadius =
              orbit.framingRadius.takeIf { it.isFinite() && it > 0.0 }?.toFloat() ?: 1f
            val bMin = sceneBoundsMin ?: floatArrayOf(-sceneRadius, -sceneRadius, -sceneRadius)
            val bMax = sceneBoundsMax ?: floatArrayOf(sceneRadius, sceneRadius, sceneRadius)
            val tm = engine.transformManager
            val ti = tm.getInstance(entity)
            val toLight =
              if (ti != 0) {
                tm.getWorldTransform(ti, localShadowWorldXf)
                // glTF KHR_lights_punctual directional lights shine along local -Z (+Z points toward light).
                floatArrayOf(localShadowWorldXf[8], localShadowWorldXf[9], localShadowWorldXf[10])
              } else {
                floatArrayOf(0.5f, 0.7f, 0.5f)
              }
            val tight =
              RenderScalePolicy.computeTightDirectionalShadowBounds(
                boundsMin = bMin,
                boundsMax = bMax,
                lightDirection = toLight,
                minHalfExtent = 0.25f,
              )
            dirCascades = RenderScalePolicy.computeFilamentShadowCascades(tight.halfExtent)
            dirShadowFar = RenderScalePolicy.computeFilamentShadowFar(tight)
            RenderScalePolicy.computeFilamentTexelNormalBias(
              frustumHalfExtent = tight.halfExtent,
              mapSize = clampedMapSize,
              explicitNormalBias = sh.explicitNormalBias,
            )
          } else {
            sh.normalBias.coerceIn(0f, 1.0f)
          }
        applyLightShadowOptions(
          lm = lm,
          lightInstance = li,
          mapSize = clampedMapSize,
          constantBias = sh.bias,
          normalBias = normalBiasTexels,
          lightSize = sh.lightSize,
          isDirectional = pl.type == "directional",
          shadowCascades = dirCascades,
          cascadeSplitPositions =
            if (dirCascades > 1) floatArrayOf(RenderScalePolicy.FILAMENT_TWO_CASCADE_SPLIT) else null,
          shadowFar = dirShadowFar,
          stable = dirCascades > 1,
        )
      }
    }
  }

  private fun materialCountOf(index: GltfSceneIndex): Int =
    maxOf(
      index.materialBaseColors.size,
      (index.meshPrimitiveMaterials.maxOfOrNull { mats -> mats.maxOrNull() ?: -1 } ?: -1) + 1,
    )

  /** Nearest glTF node owning [entity] (the entity itself or an ancestor), or `-1`. */
  private fun nodeOfEntity(entity: Int): Int {
    val tm = engine.transformManager
    var e = entity
    var depth = 0
    while (e != 0 && depth < MAX_DEPTH) {
      entityToNode[e]?.let {
        return it
      }
      val ti = tm.getInstance(e)
      if (ti == 0) return -1
      e = tm.getParent(ti)
      depth++
    }
    return -1
  }

  private fun pick(xPx: Float, yPx: Float, onResult: (ThreeLivePick?) -> Unit) {
    if (asset == null || swapChain == null) {
      onResult(null)
      return
    }
    if (arTracker != null) {
      // Filament's pick also sees the camera picture drawn behind the scene, which hides the model
      // from it. The ray does not; the pick is still needed for spawned instances.
      val origin = DoubleArray(3)
      val dir = DoubleArray(3)
      ray(xPx, yPx, origin, dir)
      raycastBounds(origin, dir)?.let {
        onResult(it)
        return
      }
    }
    // Filament's viewport origin is bottom-left.
    val x = xPx.toInt().coerceIn(0, viewportWidth - 1)
    val y = (viewportHeight - 1 - yPx.toInt()).coerceIn(0, viewportHeight - 1)
    filamentView.pick(x, y, mainHandler) { result ->
      if (!disposed) {
        val node = nodeOfEntity(result.renderable)
        val instance = if (node < 0) instanceOfEntity(result.renderable) else -1
        onResult(
          if (node < 0 && instance < 0) {
            null
          } else if (!pointerTargets.accepts(node)) {
            // Filament reports only the front-most object, so look behind this one with a ray.
            val origin = DoubleArray(3)
            val dir = DoubleArray(3)
            ray(xPx, yPx, origin, dir)
            raycastBounds(origin, dir)
          } else {
            ThreeLivePick(node, hitPointForEntity(xPx, yPx, result.renderable, node), instance)
          }
        )
      }
    }
  }

  /**
   * Exact world-space raycast hit distance against [node]'s cached triangle BVH transformed by
   * [entity]'s current Filament world matrix, or `null` when unavailable or missed.
   */
  private fun hitDistanceOnMesh(
    origin: DoubleArray,
    unitDir: DoubleArray,
    entity: Int,
    node: Int,
    maxDist: Double,
  ): Double? {
    val bvh = sceneIndex?.collisionBvhForNode(node) ?: return null
    val tm = engine.transformManager
    val ti = tm.getInstance(entity)
    if (ti == 0) return null
    val worldF = tm.getWorldTransform(ti, FloatArray(16))
    val world = DoubleArray(16) { worldF[it].toDouble() }
    val invWorld = DoubleArray(16)
    if (!XRSpatialMath.mat4Invert(world, invWorld)) return null
    val lo = XRSpatialMath.transformPoint(invWorld, origin[0], origin[1], origin[2], DoubleArray(3))
    val lf =
      XRSpatialMath.transformPoint(
        invWorld,
        origin[0] + unitDir[0],
        origin[1] + unitDir[1],
        origin[2] + unitDir[2],
        DoubleArray(3),
      )
    val ldX = lf[0] - lo[0]
    val ldY = lf[1] - lo[1]
    val ldZ = lf[2] - lo[2]
    val hit =
      bvh.raycastClosest(
        lo[0],
        lo[1],
        lo[2],
        ldX,
        ldY,
        ldZ,
        tMin = 1e-4,
        tMax = maxDist,
        cull = PlanarMirrorOccluderCullMode.DOUBLE,
      ) ?: return null
    return hit.distance
  }

  /**
   * World hit point for a picked renderable: prefers exact mesh triangle BVH intersection and
   * falls back to the renderable's world AABB entry when triangle geometry is unavailable.
   */
  private fun hitPointForEntity(xPx: Float, yPx: Float, entity: Int, node: Int): FloatArray? {
    val origin = DoubleArray(3)
    val dir = DoubleArray(3)
    ray(xPx, yPx, origin, dir)
    val unitDir = XRSpatialMath.normalizeRayDir(dir) ?: dir
    if (node >= 0) {
      val tMesh = hitDistanceOnMesh(origin, unitDir, entity, node, 1e6)
      if (tMesh != null) {
        return floatArrayOf(
          (origin[0] + unitDir[0] * tMesh).toFloat(),
          (origin[1] + unitDir[1] * tMesh).toFloat(),
          (origin[2] + unitDir[2] * tMesh).toFloat(),
        )
      }
    }
    val box = worldBounds(entity) ?: return null
    val t = rayBoxEntry(origin, unitDir, box) ?: return null
    return floatArrayOf(
      (origin[0] + unitDir[0] * t).toFloat(),
      (origin[1] + unitDir[1] * t).toFloat(),
      (origin[2] + unitDir[2] * t).toFloat(),
    )
  }

  /**
   * Synchronous scene raycast using world AABBs for broad-phase culling and cached triangle BVHs
   * for exact surface hits (falling back to world AABB when triangle geometry is unavailable).
   * Nodes with `userData.xr.pointerEvents: 'none'` are skipped.
   */
  private fun raycastBounds(origin: DoubleArray, dir: DoubleArray): ThreeLivePick? {
    val unitDir = XRSpatialMath.normalizeRayDir(dir.copyOf()) ?: return null
    val (bestNode, best) =
      pointerTargets.nearest(entityToNode) { entity, node, maxDist ->
        val boxT = worldBounds(entity)?.let { rayBoxEntry(origin, unitDir, it) }
        when {
          boxT == null || boxT >= maxDist -> null
          sceneIndex?.collisionBvhForNode(node) != null ->
            hitDistanceOnMesh(origin, unitDir, entity, node, maxDist)
          else -> boxT
        }
      } ?: return null
    return ThreeLivePick(
      bestNode,
      floatArrayOf(
        (origin[0] + unitDir[0] * best).toFloat(),
        (origin[1] + unitDir[1] * best).toFloat(),
        (origin[2] + unitDir[2] * best).toFloat(),
      ),
    )
  }

  /** World AABB (min xyz, max xyz) of a visible renderable entity, or `null`. */
  private fun worldBounds(entity: Int): DoubleArray? {
    val rm = engine.renderableManager
    val ri = rm.getInstance(entity)
    if (ri == 0 || entity in hiddenEntities) return null
    val tm = engine.transformManager
    val ti = tm.getInstance(entity)
    if (ti == 0) return null
    val box = rm.getAxisAlignedBoundingBox(ri, Box())
    val world = tm.getWorldTransform(ti, FloatArray(16))
    val c = box.center
    val h = box.halfExtent
    val out =
      doubleArrayOf(
        Double.MAX_VALUE,
        Double.MAX_VALUE,
        Double.MAX_VALUE,
        -Double.MAX_VALUE,
        -Double.MAX_VALUE,
        -Double.MAX_VALUE,
      )
    for (corner in 0 until 8) {
      val lx = c[0] + if (corner and 1 == 0) -h[0] else h[0]
      val ly = c[1] + if (corner and 2 == 0) -h[1] else h[1]
      val lz = c[2] + if (corner and 4 == 0) -h[2] else h[2]
      for (k in 0 until 3) {
        val w = (world[k] * lx + world[4 + k] * ly + world[8 + k] * lz + world[12 + k]).toDouble()
        out[k] = minOf(out[k], w)
        out[3 + k] = maxOf(out[3 + k], w)
      }
    }
    return out
  }

  private fun ray(xPx: Float, yPx: Float, origin: DoubleArray, dir: DoubleArray) {
    val ndcX = 2.0 * xPx / viewportWidth - 1.0
    val ndcY = 1.0 - 2.0 * yPx / viewportHeight
    if (arTracker != null && cameraWorld[15] != 0f) {
      // In AR the phone is the camera, not the orbit.
      cameraRay(ndcX, ndcY, cameraWorld, camera.getProjectionMatrix(projScratch), origin, dir)
      return
    }
    orbit.viewportRay(ndcX, ndcY, viewportWidth.toDouble() / viewportHeight, origin, dir)
  }

  private fun pointerAt(xPx: Float, yPx: Float): ThreeLivePointer {
    val origin = DoubleArray(3)
    val dir = DoubleArray(3)
    ray(xPx, yPx, origin, dir)
    return ThreeLivePointer(origin, dir, raycastBounds(origin, dir))
  }

  /**
   * Projects a named glTF scene node (plus optional node-local offset in meters) onto 2D viewport
   * pixel coordinates (top-left origin). Returns `null` when no asset or matching node is loaded.
   *
   * Parity with Web `<three-live>.projectNodeToScreen(nodeName, offset)` and iOS/visionOS
   * `XRSpatialPanelMath.projectWorldPoint`.
   */
  override fun projectNodeToScreen(
    nodeName: String,
    offsetX: Float,
    offsetY: Float,
    offsetZ: Float,
  ): XRProjectedScreenPoint? {
    if (disposed || cameraWorld[15] == 0f) return null
    val loaded = asset ?: return null
    val trimmed = nodeName.trim()
    if (trimmed.isEmpty() || viewportWidth <= 0 || viewportHeight <= 0) return null
    val entity = loaded.getFirstEntityByName(trimmed)
    if (entity == 0) return null
    val tm = engine.transformManager
    val ti = tm.getInstance(entity)
    if (ti == 0) return null

    val nodeWorld = tm.getWorldTransform(ti, nodeWorldScratchF)
    val wx = nodeWorld[0] * offsetX + nodeWorld[4] * offsetY + nodeWorld[8] * offsetZ + nodeWorld[12]
    val wy = nodeWorld[1] * offsetX + nodeWorld[5] * offsetY + nodeWorld[9] * offsetZ + nodeWorld[13]
    val wz = nodeWorld[2] * offsetX + nodeWorld[6] * offsetY + nodeWorld[10] * offsetZ + nodeWorld[14]

    val viewD = camera.getViewMatrix(viewScratchD)
    // Use Filament's OpenGL [-1, +1] finite-far culling projection matrix so NDC Z matches
    // Web (`-1` near .. `+1` far) and far-plane clipping stays active.
    val projD = camera.getCullingProjectionMatrix(projScratch)
    val vpD = XRSpatialMath.mat4Multiply(projD, viewD, vpScratchD)
    for (i in 0 until 16) vpScratchF[i] = vpD[i].toFloat()
    return XRSpatialPanelMath.projectWorldPoint(
      wx,
      wy,
      wz,
      vpScratchF,
      viewportWidth.toFloat(),
      viewportHeight.toFloat(),
    )
  }

  // ---- Dynamic meshes ---------------------------------------------------------------------------

  private class DynamicMesh(val entity: Int, val material: MaterialInstance) {
    var vertexBuffer: VertexBuffer? = null
    var indexBuffer: IndexBuffer? = null
  }

  /**
   * The unlit material used for dynamic meshes: gltfio's own unlit ubershader instance, taken from
   * a one-triangle template asset so every sampler and parameter is initialized by gltfio.
   */
  private fun dynamicMaterial(): MaterialInstance? {
    templateMaterial?.let {
      return it
    }
    val template = assetLoader.createAsset(DynamicMeshTemplate.glb()) ?: return null
    resourceLoader.loadResources(template)
    template.releaseSourceData()
    templateAsset = template
    templateMaterial = template.instance.materialInstances.firstOrNull()
    return templateMaterial
  }

  /**
   * Blended unlit material template for `alwaysOnTop` measurement overlays so Filament draws them
   * after opaque and transparent scene geometry with depth culling disabled.
   */
  private fun overlayDynamicMaterial(): MaterialInstance? {
    overlayTemplateMaterial?.let {
      return it
    }
    val template = assetLoader.createAsset(DynamicMeshTemplate.overlayGlb()) ?: return null
    resourceLoader.loadResources(template)
    template.releaseSourceData()
    overlayTemplateAsset = template
    overlayTemplateMaterial = template.instance.materialInstances.firstOrNull()
    return overlayTemplateMaterial
  }

  /**
   * Unlit, alpha-blended material for Gaussian splats. Loads the compiled `materials/splat.filamat`
   * GPU billboard material when packaged in assets, falling back to
   * `DynamicMeshTemplate.splatGlb()`
   * + a 64x64 radial Gaussian falloff `baseColorMap` texture otherwise.
   */
  private fun splatMaterial(): MaterialInstance? {
    splatTemplateMaterial?.let {
      return it
    }
    if (hasFilamatAsset) {
      try {
        val bytes = appContext.assets.open(SPLAT_FILAMAT_ASSET).use { it.readBytes() }
        val buf =
          ByteBuffer.allocateDirect(bytes.size).order(ByteOrder.nativeOrder()).apply {
            put(bytes)
            rewind()
          }
        val mat = Material.Builder().payload(buf, buf.remaining()).build(engine)
        val mi = mat.createInstance()
        if (mat.hasParameter("gpuBillboard")) {
          mi.setParameter("gpuBillboard", 1.0f)
        }
        mi.setDepthWrite(false)
        compiledSplatMaterial = mat
        splatTemplateMaterial = mi
        return mi
      } catch (e: Throwable) {
        // Fall back to the ubershader template if the asset cannot be loaded.
      }
    }
    val template = assetLoader.createAsset(DynamicMeshTemplate.splatGlb()) ?: return null
    resourceLoader.loadResources(template)
    template.releaseSourceData()
    val mi = template.instance.materialInstances.firstOrNull() ?: return null
    val texSize = 64
    val tex =
      Texture.Builder()
        .width(texSize)
        .height(texSize)
        .levels(1)
        .sampler(Texture.Sampler.SAMPLER_2D)
        .format(Texture.InternalFormat.RGBA8)
        .build(engine)
    tex.setImage(
      engine,
      0,
      Texture.PixelBufferDescriptor(
        SplatParser.gaussianFalloffRgba(texSize),
        Texture.Format.RGBA,
        Texture.Type.UBYTE,
      ),
    )
    if (mi.material.hasParameter("baseColorMap")) {
      val sampler =
        createTextureSampler(
          TextureSampler.MinFilter.LINEAR,
          TextureSampler.MagFilter.LINEAR,
          TextureSampler.WrapMode.CLAMP_TO_EDGE,
        )
      mi.setParameter("baseColorMap", tex, sampler)
    }
    mi.setDepthWrite(false)
    splatTemplateAsset = template
    splatTemplateMaterial = mi
    gaussianTexture = tex
    return mi
  }

  private fun uploadSplatGeometry(
    mesh: DynamicMesh,
    positions: FloatArray,
    uvs: FloatArray,
    colors: ByteArray,
    indices: IntArray,
    create: Boolean,
  ): Boolean {
    val vertexCount = positions.size / 3
    val indexCount = indices.size - indices.size % 3
    if (vertexCount == 0 || indexCount == 0 || vertexCount > MAX_SPLAT_VERTICES) return false
    if (uvs.size < vertexCount * 2 || colors.size < vertexCount * 4) return false
    if (indices.any { it < 0 || it >= vertexCount }) return false

    val vb =
      VertexBuffer.Builder()
        .vertexCount(vertexCount)
        .bufferCount(3)
        .attribute(
          VertexBuffer.VertexAttribute.POSITION,
          0,
          VertexBuffer.AttributeType.FLOAT3,
          0,
          12,
        )
        .attribute(VertexBuffer.VertexAttribute.UV0, 1, VertexBuffer.AttributeType.FLOAT2, 0, 8)
        .attribute(VertexBuffer.VertexAttribute.COLOR, 2, VertexBuffer.AttributeType.UBYTE4, 0, 4)
        .normalized(VertexBuffer.VertexAttribute.COLOR)
        .build(engine)
    vb.setBufferAt(engine, 0, floatBuffer(positions, vertexCount * 3))
    vb.setBufferAt(engine, 1, floatBuffer(uvs, vertexCount * 2))
    val cbuf = ByteBuffer.allocateDirect(vertexCount * 4).order(ByteOrder.nativeOrder())
    cbuf.put(colors, 0, vertexCount * 4).rewind()
    vb.setBufferAt(engine, 2, cbuf)
    val ib =
      IndexBuffer.Builder()
        .indexCount(indexCount)
        .bufferType(IndexBuffer.Builder.IndexType.UINT)
        .build(engine)
    val ibuf = ByteBuffer.allocateDirect(indexCount * 4).order(ByteOrder.nativeOrder())
    ibuf.asIntBuffer().put(indices, 0, indexCount)
    ib.setBuffer(engine, ibuf)

    val bounds = boundsOf(positions, vertexCount)
    val rm = engine.renderableManager
    if (create) {
      RenderableManager.Builder(1)
        .boundingBox(bounds)
        .geometry(0, RenderableManager.PrimitiveType.TRIANGLES, vb, ib, 0, indexCount)
        .material(0, mesh.material)
        .culling(false)
        .castShadows(false)
        .receiveShadows(false)
        .priority(7)
        .build(engine, mesh.entity)
    } else {
      val ri = rm.getInstance(mesh.entity)
      rm.setGeometryAt(ri, 0, RenderableManager.PrimitiveType.TRIANGLES, vb, ib, 0, indexCount)
      rm.setAxisAlignedBoundingBox(ri, bounds)
    }
    mesh.vertexBuffer?.let { engine.destroyVertexBuffer(it) }
    mesh.indexBuffer?.let { engine.destroyIndexBuffer(it) }
    mesh.vertexBuffer = vb
    mesh.indexBuffer = ib
    return true
  }

  private fun uploadGeometry(
    mesh: DynamicMesh,
    positions: FloatArray,
    indices: IntArray,
    create: Boolean,
    alwaysOnTop: Boolean = false,
  ): Boolean {
    val vertexCount = positions.size / 3
    val indexCount = indices.size - indices.size % 3
    if (vertexCount == 0 || indexCount == 0 || vertexCount > MAX_DYNAMIC_VERTICES) return false
    if (indices.any { it < 0 || it >= vertexCount }) return false

    val vb =
      VertexBuffer.Builder()
        .vertexCount(vertexCount)
        .bufferCount(3)
        .attribute(
          VertexBuffer.VertexAttribute.POSITION,
          0,
          VertexBuffer.AttributeType.FLOAT3,
          0,
          12,
        )
        .attribute(VertexBuffer.VertexAttribute.UV0, 1, VertexBuffer.AttributeType.FLOAT2, 0, 8)
        .attribute(VertexBuffer.VertexAttribute.COLOR, 2, VertexBuffer.AttributeType.FLOAT4, 0, 16)
        .build(engine)
    vb.setBufferAt(engine, 0, floatBuffer(positions, vertexCount * 3))
    vb.setBufferAt(engine, 1, floatBuffer(FloatArray(vertexCount * 2), vertexCount * 2))
    vb.setBufferAt(engine, 2, floatBuffer(FloatArray(vertexCount * 4) { 1f }, vertexCount * 4))
    val ib =
      IndexBuffer.Builder()
        .indexCount(indexCount)
        .bufferType(IndexBuffer.Builder.IndexType.UINT)
        .build(engine)
    val ibuf = ByteBuffer.allocateDirect(indexCount * 4).order(ByteOrder.nativeOrder())
    ibuf.asIntBuffer().put(indices, 0, indexCount)
    ib.setBuffer(engine, ibuf)

    val bounds = boundsOf(positions, vertexCount)
    val rm = engine.renderableManager
    if (create) {
      val builder =
        RenderableManager.Builder(1)
          .boundingBox(bounds)
          .geometry(0, RenderableManager.PrimitiveType.TRIANGLES, vb, ib, 0, indexCount)
          .material(0, mesh.material)
          .culling(false)
          .castShadows(false)
      if (alwaysOnTop) {
        builder
          .receiveShadows(false)
          .priority(7)
          .globalBlendOrderEnabled(0, true)
          .blendOrder(0, 0x7fff)
      }
      builder.build(engine, mesh.entity)
    } else {
      val ri = rm.getInstance(mesh.entity)
      rm.setGeometryAt(ri, 0, RenderableManager.PrimitiveType.TRIANGLES, vb, ib, 0, indexCount)
      rm.setAxisAlignedBoundingBox(ri, bounds)
    }
    mesh.vertexBuffer?.let { engine.destroyVertexBuffer(it) }
    mesh.indexBuffer?.let { engine.destroyIndexBuffer(it) }
    mesh.vertexBuffer = vb
    mesh.indexBuffer = ib
    return true
  }

  private fun destroyDynamicMesh(mesh: DynamicMesh) {
    scene.removeEntity(mesh.entity)
    engine.renderableManager.destroy(mesh.entity)
    engine.transformManager.destroy(mesh.entity)
    EntityManager.get().destroy(mesh.entity)
    mesh.vertexBuffer?.let { engine.destroyVertexBuffer(it) }
    mesh.indexBuffer?.let { engine.destroyIndexBuffer(it) }
    engine.destroyMaterialInstance(mesh.material)
  }

  private fun clearDynamicMeshes() {
    for (mesh in dynamicMeshes.values) destroyDynamicMesh(mesh)
    dynamicMeshes.clear()
  }

  private fun destroyAsset() {
    animationBlend.clear()
    animationTransport.setClips(emptyList())
    transportExplicitlyControlled = false
    playingAnimation = null
    animationTime = 0.0
    fadeFromAnimation = -1
    clampedAnimationTimes.clear()
    restoreAllFlashes()
    restoreAllSelectionHighlights()
    clearSelectionOutlines()
    nodeOutlineTraits = emptyMap()
    for (inst in simInstances.values + freeSimInstances.values.flatten()) {
      scene.removeEntities(inst.subtree)
    }
    simInstances.clear()
    freeSimInstances.clear()
    instancedAsset = false
    asset?.let {
      scene.removeEntities(it.entities)
      resourceLoader.evictResourceData()
      assetLoader.destroyAsset(it)
    }
    for (mi in ownedTslInstances) {
      try {
        engine.destroyMaterialInstance(mi)
      } catch (_: Throwable) {}
    }
    ownedTslInstances.clear()
    for (m in ownedTslMaterials) {
      try {
        engine.destroyMaterial(m)
      } catch (_: Throwable) {}
    }
    ownedTslMaterials.clear()
    tslGraphsByIndex = emptyArray()
    tslBuffersByIndex = emptyArray()
    tslUsesFilamat = BooleanArray(0)
    val timeOfDayActive = daylightController.isActive
    val daylightSunActive =
      if (timeOfDayActive) {
        com.google.threelive.DaylightController.isDirectionalSunActive(
          daylightController.evaluate()?.sunIntensity ?: 0f
        )
      } else {
        false
      }
    val sunInstance = engine.lightManager.getInstance(sunEntity)
    if (sunInstance != 0) {
      if (!timeOfDayActive) {
        engine.lightManager.setColor(sunInstance, 1f, 0.99f, 0.97f)
        engine.lightManager.setIntensity(sunInstance, SUN_LUX)
        engine.lightManager.setDirection(sunInstance, -0.5f, -1.0f, -0.8f)
      }
      engine.lightManager.setShadowCaster(
        sunInstance,
        sunShadowCasterEnabled(
          shadowsDisabled = shadowMapsMode == "off",
          timeOfDayActive = timeOfDayActive,
          hasScenePunctualLights = false,
          hasExplicitShadowCasters = false,
          daylightSunActive = daylightSunActive,
        ),
      )
    }
    val fillInstance = engine.lightManager.getInstance(fillLightEntity)
    if (fillInstance != 0 && !timeOfDayActive) {
      engine.lightManager.setIntensity(fillInstance, FILL_LUX)
    }
    asset = null
    sceneIndex = null
    sceneBoundsMin = null
    sceneBoundsMax = null
    activeLocalShadowLightNodes.clear()
    lastLocalShadowCamPos = null
    boneMatricesDirty = false
    nodeEntities = IntArray(0)
    entityToNode.clear()
    hiddenEntities.clear()
    cutawayShadowSuppressed.clear()
    baseCastShadowByNode = BooleanArray(0)
    materialInstances = emptyArray()
    nodeLightingTraits = emptyMap()
    lightingFixtures = emptyList()
    lightBaselines.clear()
    baselineBloom = null
    daylightEmissiveMaterials.clear()
  }

  // ---- Touch input -----------------------------------------------------------------------------

  /** Orbit drag, pinch zoom, tap pick, long press, and pointer capture for spatial features. */
  /**
   * Mouse / stylus hover: picks throttled to ~30 Hz (plus one trailing pick at the last throttled
   * position, so a final move off a node is never dropped), reported through
   * [ThreeLiveRendererListener.onHover]. Skipped entirely when the listener does not want hover.
   */
  private inner class HoverHandler : View.OnHoverListener {
    private var lastPickMs = 0L
    private var exitSeq = 0
    private var pendingX = 0f
    private var pendingY = 0f
    private var trailingScheduled = false
    private val trailingPick = Runnable {
      trailingScheduled = false
      if (!disposed) pickAt(pendingX, pendingY)
    }

    private fun pickAt(x: Float, y: Float) {
      lastPickMs = SystemClock.uptimeMillis()
      val seq = exitSeq
      pick(x, y) { hit -> if (seq == exitSeq && !disposed) listener?.onHover(hit) }
    }

    override fun onHover(v: View, event: MotionEvent): Boolean {
      if (disposed) return false
      when (event.actionMasked) {
        MotionEvent.ACTION_HOVER_ENTER,
        MotionEvent.ACTION_HOVER_MOVE -> {
          if (listener?.wantsHover() != true) return false
          val wait = 33 - (SystemClock.uptimeMillis() - lastPickMs)
          if (wait <= 0) {
            mainHandler.removeCallbacks(trailingPick)
            trailingScheduled = false
            pickAt(event.x, event.y)
          } else {
            pendingX = event.x
            pendingY = event.y
            if (!trailingScheduled) {
              trailingScheduled = true
              mainHandler.postDelayed(trailingPick, wait)
            }
          }
        }
        MotionEvent.ACTION_HOVER_EXIT -> {
          exitSeq++
          mainHandler.removeCallbacks(trailingPick)
          trailingScheduled = false
          listener?.onHover(null)
        }
      }
      return false
    }
  }

  /** What was under the finger when it landed, and a point far along the ray under it. */
  private class Tap(val pick: ThreeLivePick?, val rayPoint: FloatArray)

  private inner class TouchHandler(context: Context) : View.OnTouchListener {
    private var lastX = 0f
    private var lastY = 0f
    /** Two-finger focal point for `<model-viewer>`-style pan (NaN until two pointers are down). */
    private var lastFocusX = Float.NaN
    private var lastFocusY = Float.NaN
    private var captured = false
    private var longPressPick: ThreeLivePick? = null

    private val tapPicks = TouchDownPicks<Tap>()

    private val scale =
      ScaleGestureDetector(
        context,
        object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
          override fun onScale(detector: ScaleGestureDetector): Boolean {
            orbit.pinch(detector.scaleFactor.toDouble(), SystemClock.uptimeMillis())
            return true
          }
        },
      )

    private val gestures =
      GestureDetector(
        context,
        object : GestureDetector.SimpleOnGestureListener() {
          override fun onDown(e: MotionEvent): Boolean {
            val id = tapPicks.begin()
            val origin = DoubleArray(3)
            val dir = DoubleArray(3)
            ray(e.x, e.y, origin, dir)
            val far = FloatArray(3) { (origin[it] + dir[it] * TAP_MISS_DISTANCE).toFloat() }
            pick(e.x, e.y) { hit -> tapPicks.resolve(id, Tap(hit, far)) }
            return true
          }

          override fun onSingleTapUp(e: MotionEvent): Boolean {
            if (captured) return false
            orbit.touch(SystemClock.uptimeMillis())
            tapPicks.onTap { tap ->
              if (tap?.pick != null) listener?.onPick(tap.pick)
              else if (tap != null) listener?.onTapMiss(tap.rayPoint)
            }
            return true
          }

          override fun onLongPress(e: MotionEvent) {
            if (captured) return
            pick(e.x, e.y) { hit ->
              if (hit != null) {
                longPressPick = hit
                listener?.onLongPress(hit, true)
              }
            }
          }
        },
      )

    override fun onTouch(v: View, event: MotionEvent): Boolean {
      if (disposed) return false
      if (arTracker?.onArTouch(event) == true) {
        // Drop any tap or long press in progress: the touch belongs to placement now.
        val cancel = MotionEvent.obtain(event).apply { action = MotionEvent.ACTION_CANCEL }
        gestures.onTouchEvent(cancel)
        cancel.recycle()
        pointerDown = false
        captured = false
        return true
      }
      if (arTracker != null) {
        // Taps still select, but nothing may orbit the camera the phone is holding.
        gestures.onTouchEvent(event)
        return true
      }
      scale.onTouchEvent(event)
      gestures.onTouchEvent(event)
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          if (!v.hasFocus()) v.requestFocus()
          pointerDown = true
          lastX = event.x
          lastY = event.y
          captured = listener?.onPointerDown(pointerAt(event.x, event.y)) == true
        }
        MotionEvent.ACTION_POINTER_DOWN,
        MotionEvent.ACTION_POINTER_UP -> {
          // The focal point jumps when a finger joins or leaves; restart the pan from here.
          lastFocusX = Float.NaN
          if (event.actionMasked == MotionEvent.ACTION_POINTER_UP && event.pointerCount == 2) {
            val rem = if (event.actionIndex == 0) 1 else 0
            lastX = event.getX(rem)
            lastY = event.getY(rem)
          }
          if (event.actionMasked == MotionEvent.ACTION_POINTER_DOWN && captured) {
            listener?.onPointerUp(pointerAt(event.x, event.y))
            captured = false
          }
        }
        MotionEvent.ACTION_MOVE -> {
          if (captured) {
            listener?.onPointerMove(pointerAt(event.x, event.y))
          } else if (event.pointerCount == 1 && !scale.isInProgress) {
            orbit.drag(
              (event.x - lastX).toDouble(),
              (event.y - lastY).toDouble(),
              SystemClock.uptimeMillis(),
            )
          } else if (event.pointerCount >= 2) {
            var fx = 0f
            var fy = 0f
            for (i in 0 until event.pointerCount) {
              fx += event.getX(i)
              fy += event.getY(i)
            }
            fx /= event.pointerCount
            fy /= event.pointerCount
            if (!lastFocusX.isNaN()) {
              orbit.pan(
                (fx - lastFocusX).toDouble(),
                (fy - lastFocusY).toDouble(),
                v.height.toDouble(),
                SystemClock.uptimeMillis(),
              )
            }
            lastFocusX = fx
            lastFocusY = fy
          }
          lastX = event.x
          lastY = event.y
        }
        MotionEvent.ACTION_UP,
        MotionEvent.ACTION_CANCEL -> {
          lastFocusX = Float.NaN
          if (captured) listener?.onPointerUp(pointerAt(event.x, event.y))
          captured = false
          pointerDown = false
          longPressPick?.let { listener?.onLongPress(it, false) }
          longPressPick = null
          orbit.touch(SystemClock.uptimeMillis())
        }
      }
      return true
    }
  }

  /** Configures adaptive eye exposure (`exposure="auto"`) and applies EV100 to Filament camera. */
  fun setAutoExposure(
    enabled: Boolean,
    minExposure: Double? = null,
    maxExposure: Double? = null,
    speed: Double? = null,
  ) {
    adaptiveExposureController.configure(minExposure, maxExposure, speed)
    adaptiveExposureController.setAuto(enabled)
  }

  private var lastSkyProbeNanos: Long = 0L
  private var cachedSkyVisibility: Double = 1.0

  /**
   * Probes sky visibility using 5 upward rays against loaded mesh world-space AABBs, returning
   * `0.0` (enclosed indoor room) to `1.0` (open sky).
   */
  fun sampleSkyVisibility(cameraPosition: FloatArray, maxDistance: Float = 50f): Double {
    if (disposed || cameraPosition.size < 3 || nodeEntities.isEmpty()) return 1.0
    val rm = engine.renderableManager
    val tm = engine.transformManager
    val box = Box()
    val xf = FloatArray(16)
    val aabbs = ArrayList<FloatArray>()
    for (entity in nodeEntities) {
      if (hiddenEntities.contains(entity)) continue
      val ri = rm.getInstance(entity)
      if (ri == 0) continue
      rm.getAxisAlignedBoundingBox(ri, box)
      val c = box.center
      val h = box.halfExtent
      val ti = tm.getInstance(entity)
      if (ti != 0) {
        tm.getWorldTransform(ti, xf)
        val wx = xf[0] * c[0] + xf[4] * c[1] + xf[8] * c[2] + xf[12]
        val wy = xf[1] * c[0] + xf[5] * c[1] + xf[9] * c[2] + xf[13]
        val wz = xf[2] * c[0] + xf[6] * c[1] + xf[10] * c[2] + xf[14]
        val hx = kotlin.math.abs(xf[0]) * h[0] + kotlin.math.abs(xf[4]) * h[1] + kotlin.math.abs(xf[8]) * h[2]
        val hy = kotlin.math.abs(xf[1]) * h[0] + kotlin.math.abs(xf[5]) * h[1] + kotlin.math.abs(xf[9]) * h[2]
        val hz = kotlin.math.abs(xf[2]) * h[0] + kotlin.math.abs(xf[6]) * h[1] + kotlin.math.abs(xf[10]) * h[2]
        aabbs.add(floatArrayOf(wx - hx, wy - hy, wz - hz, wx + hx, wy + hy, wz + hz))
      } else {
        aabbs.add(
          floatArrayOf(c[0] - h[0], c[1] - h[1], c[2] - h[2], c[0] + h[0], c[1] + h[1], c[2] + h[2])
        )
      }
    }
    return com.google.threelive.AdaptiveExposureController.estimateSkyVisibilityAgainstBoxes(
      cameraPosition,
      aabbs,
      maxDistance,
    )
  }

  /** Steps adaptive exposure by `dtSec` and updates Filament camera sensitivity. */
  fun stepAdaptiveExposure(dtSec: Double, cameraPosition: FloatArray? = null) {
    if (disposed || !adaptiveExposureController.enabled) return
    if (cameraPosition != null && cameraPosition.size >= 3) {
      val now = System.nanoTime()
      if (now - lastSkyProbeNanos >= 200_000_000L) {
        lastSkyProbeNanos = now
        cachedSkyVisibility = sampleSkyVisibility(cameraPosition)
      }
      val ambient = daylightController.evaluate()?.ambientIntensity?.toDouble() ?: 1.0
      adaptiveExposureController.updateAnalytic(ambient, cachedSkyVisibility)
    }
    val exp = adaptiveExposureController.step(dtSec).toFloat().coerceAtLeast(0.05f)
    camera.setExposure(16f, 1f / 125f, 100f * exp)
  }

  /** Sets `time-of-day` (`0..24`, preset name, or `"off"`) and updates Filament lighting. */
  fun setTimeOfDay(value: String?) {
    daylightController.setTimeOfDay(value)
    applyDaylight()
  }

  /** Sets declarative `mood` (named preset, scene-authored mood, JSON object, or `"off"`). */
  fun setMood(value: String?) {
    daylightController.setMood(value)
    applyDaylight()
  }

  /** Sets declarative `mood` directly from a [com.google.threelive.MoodPreset]. */
  fun setMood(preset: com.google.threelive.MoodPreset?) {
    daylightController.setMood(preset)
    applyDaylight()
  }

  /** Sets `sun-azimuth` (`0..360` degrees) and refreshes Filament directional sun if active. */
  fun setSunAzimuth(deg: Double) {
    daylightController.setSunAzimuth(deg)
    if (daylightController.isActive) applyDaylight()
  }

  /** Sets `daylight-lamps` (`"auto"`, `"all-punctual"`, `"on"`, `"off"`). */
  fun setDaylightLamps(mode: String?) {
    daylightController.setDaylightLamps(mode)
    if (daylightController.isActive) applyDaylight()
  }

  /** Sets procedural sky / neutral IBL options (`extras.xr.sky`) and refreshes Filament daylight. */
  fun setSkyOptions(opts: com.google.threelive.SkyOptions?) {
    daylightController.setSkyOptions(opts)
    applyDaylight()
  }

  /** Sets geographic solar ephemeris options (`extras.xr.solar`) and refreshes Filament daylight. */
  fun setSolarOptions(opts: com.google.threelive.SolarOptions?) {
    daylightController.setSolarOptions(opts)
    applyDaylight()
  }

  /**
   * Sets a symbolic solar event shortcut (e.g. `"sunset"`, `"golden-hour"`, `"blue-hour"`),
   * re-solved automatically on subsequent [setSolarOptions] calls, and refreshes Filament daylight.
   */
  fun setTimeOfDayEvent(event: String?) {
    daylightController.setTimeOfDayEvent(event)
    applyDaylight()
  }

  /**
   * Resolves the active `MOZ_lightmap` entry modulated by [daylightController]'s continuous solar
   * state (`sky-ambient` / `electric` / `combined` + `lightMapIntensityScale`).
   * Parity with `XRLiveRealityKitSession.effectiveLightMap(forMaterial:mood:)`.
   */
  fun effectiveLightMap(materialIndex: Int, mood: String? = null): LightMapMoodEntry? {
    val slot = sceneIndex?.materialTextureSlots?.getOrNull(materialIndex) ?: return null
    val state = daylightController.evaluate()
    val mode = daylightController.activeMood?.daylightLamps ?: daylightController.daylightLamps
    val effMood = daylightController.effectiveLightMapMood(mood)
    return slot.effectiveLightMap(mood = effMood, daylight = state, lampsMode = mode)
  }

  /**
   * Resolves the optional additive `extras.xr.lightMapElectric` entry modulated with
   * [LightMapRole.ELECTRIC] under [daylightController]'s continuous solar state.
   * Parity with `XRLiveRealityKitSession.effectiveElectricLightMap(forMaterial:)`.
   */
  fun effectiveElectricLightMap(materialIndex: Int): LightMapMoodEntry? {
    val slot = sceneIndex?.materialTextureSlots?.getOrNull(materialIndex) ?: return null
    val state = daylightController.evaluate()
    val mode = daylightController.activeMood?.daylightLamps ?: daylightController.daylightLamps
    return slot.effectiveElectricLightMap(daylight = state, lampsMode = mode)
  }

  /** Applies the current `DaylightController` solar/sky state to Filament lights and IBL. */
  fun applyDaylight() {
    if (disposed) return
    val lm = engine.lightManager
    val sunInst = lm.getInstance(sunEntity)
    val fillInst = lm.getInstance(fillLightEntity)
    val state = daylightController.evaluate()
    if (state == null) {
      val useStudioLights =
        studioLightsEnabled(sceneIndex?.punctualLights?.any { it.intensity > 0f } == true, false)
      if (sunInst != 0) {
        lm.setColor(sunInst, 1f, 0.99f, 0.97f)
        lm.setIntensity(sunInst, if (useStudioLights) SUN_LUX else 0f)
        lm.setDirection(sunInst, -0.5f, -1.0f, -0.8f)
      }
      if (fillInst != 0) {
        lm.setColor(fillInst, 0.85f, 0.92f, 1.0f)
        lm.setIntensity(fillInst, if (useStudioLights) FILL_LUX else 0f)
      }
      val sceneEnv = sceneIndex?.sceneEnvironmentIntensity ?: 1f
      indirectLight.intensity = AMBIENT_LUX * sceneEnv
      applyActiveIndirectLight()
      scene.skybox = null
      daylightSkybox?.let { engine.destroySkybox(it) }
      daylightSkybox = null
      daylightSkyTexture?.let { engine.destroyTexture(it) }
      daylightSkyTexture = null
      if (!adaptiveExposureController.enabled) {
        camera.setExposure(16f, 1f / 125f, 100f * resolveEffectiveExposure(this.exposure, null))
      }
      applyMaterialEnvBalance(null)
      applyDaylightEmissives(false)
      applyFilamentFog(daylightController.effectiveFogOptions())
      applyFilamentBloom(effectiveBloom())
      applyShadowLightState()
      return
    }
    if (!adaptiveExposureController.enabled) {
      val eff = resolveEffectiveExposure(this.exposure, state.exposure)
      camera.setExposure(16f, 1f / 125f, 100f * eff)
    }
    if (sunInst != 0) {
      val sunActive =
        com.google.threelive.DaylightController.isDirectionalSunActive(state.sunIntensity)
      lm.setColor(sunInst, state.sunColor[0], state.sunColor[1], state.sunColor[2])
      lm.setIntensity(sunInst, if (sunActive) SUN_LUX * (state.sunIntensity / 2.8f) else 0f)
      lm.setDirection(
        sunInst,
        -state.lightDirection[0],
        -state.lightDirection[1],
        -state.lightDirection[2],
      )
    }
    val skyOpts = daylightController.effectiveSkyOptions()
    if (fillInst != 0) {
      val neut = skyOpts?.iblNeutrality?.takeIf { it.isFinite() }?.toDouble() ?: 0.0
      if (neut > 0.0) {
        val nr =
          com.google.threelive.DaylightController.neutralizeSkyRgb(
            state.skyZenithColor[0].toDouble(),
            state.skyZenithColor[1].toDouble(),
            state.skyZenithColor[2].toDouble(),
            neut,
          )
        lm.setColor(fillInst, nr[0].toFloat(), nr[1].toFloat(), nr[2].toFloat())
      } else {
        lm.setColor(
          fillInst,
          state.skyZenithColor[0],
          state.skyZenithColor[1],
          state.skyZenithColor[2],
        )
      }
      lm.setIntensity(fillInst, FILL_LUX * (state.hemisphereIntensity / 0.9f))
    }
    indirectLight.intensity = AMBIENT_LUX * state.ambientIntensity
    applyActiveIndirectLight()
    val existingTex = daylightSkyTexture
    val existingSkybox = daylightSkybox
    if (
      shouldReuseDaylightSkyCubemap(existingTex != null, existingSkybox != null) &&
        existingTex != null &&
        existingSkybox != null
    ) {
      uploadDaylightSkyCubemap(engine, existingTex, state, skyOpts)
      if (scene.skybox !== existingSkybox) scene.skybox = existingSkybox
    } else {
      val nextTex = createDaylightSkyCubemap(engine, state, skyOpts)
      val nextSkybox = Skybox.Builder().environment(nextTex).build(engine)
      scene.skybox = nextSkybox
      existingSkybox?.let { engine.destroySkybox(it) }
      existingTex?.let { engine.destroyTexture(it) }
      daylightSkybox = nextSkybox
      daylightSkyTexture = nextTex
    }
    applyMaterialEnvBalance(state.ambientIntensity, state.glassEnvAttenuation)
    applyDaylightEmissives(true)
    applyFilamentFog(daylightController.effectiveFogOptions())
    applyFilamentBloom(effectiveBloom())
    applyShadowLightState()
    syncNodeCastShadows()
  }

  private fun applyDaylightEmissives(active: Boolean) {
    val index = sceneIndex ?: return
    val targets =
      if (active && lightingFixtures.isNotEmpty()) {
        daylightController.computeTargetMeshEmissives(lightingFixtures)
      } else {
        emptyMap()
      }
    val updatedMats = HashSet<Int>()
    if (targets.isNotEmpty()) {
      for (node in 0 until index.nodeCount) {
        val name = index.nodeNames.getOrNull(node) ?: continue
        val boost = targets[name] ?: continue
        for (m in index.materialsOfNode(node)) {
          if (m !in index.materialEmissive.indices) continue
          val orig = index.materialEffectiveEmissive(m)
          val er = (if (orig[0] > 1e-4f) orig[0] else 1f) * boost
          val eg = (if (orig[1] > 1e-4f) orig[1] else 0.9f) * boost
          val eb = (if (orig[2] > 1e-4f) orig[2] else 0.7f) * boost
          for (mi in materialInstances.getOrNull(m) ?: continue) {
            if (mi.material.hasParameter("emissiveFactor")) {
              mi.setParameter("emissiveFactor", er, eg, eb)
            }
          }
          updatedMats.add(m)
        }
      }
    }
    for (m in daylightEmissiveMaterials) {
      if (m in updatedMats) continue
      if (m !in index.materialEmissive.indices) continue
      val orig = index.materialEffectiveEmissive(m)
      for (mi in materialInstances.getOrNull(m) ?: continue) {
        if (mi.material.hasParameter("emissiveFactor")) {
          mi.setParameter("emissiveFactor", orig[0], orig[1], orig[2])
        }
      }
    }
    daylightEmissiveMaterials.clear()
    daylightEmissiveMaterials.addAll(updatedMats)
  }

  private val envBalancedMaterials = HashSet<Int>()

  /**
   * Balances per-material clearcoat and specular reflection parameters on Filament
   * `MaterialInstance`s for glossy clearcoat glass and explicit `extras.envMapIntensity`
   * overrides, dimming reflections smoothly at dusk/night in daylight mode.
   */
  private fun applyMaterialEnvBalance(
    daylightAmbientIntensity: Float?,
    glassEnvAttenuation: Float = 1.0f,
  ) {
    val index = sceneIndex ?: return
    val hasSceneLights = index.punctualLights.any { it.intensity > 0f }
    val defaultDielec: Float? =
      if (hasSceneLights) 0.32f else if (index.isAuthoredAsset) 0.56f else null
    val dielecEnv: Float? =
      if (daylightAmbientIntensity == null && index.sceneEnvironmentIntensity == null) {
        defaultDielec
      } else {
        null
      }
    val sceneEnv = daylightAmbientIntensity ?: index.sceneEnvironmentIntensity ?: 1f
    for (m in materialInstances.indices) {
      val explicitEnv = index.materialEnvMapIntensity.getOrNull(m)
      val clearcoat = index.materialClearcoat.getOrElse(m) { 0f }
      val alphaBlend = index.materialAlphaBlend.getOrElse(m) { false }
      if (explicitEnv == null && clearcoat <= 0f && !alphaBlend) continue
      val targetEnv =
        com.google.threelive.DaylightController.evaluateMaterialEnvIntensity(
          transparent = alphaBlend,
          metallic = index.materialMetallic.getOrElse(m) { 0f },
          roughness = index.materialRoughness.getOrElse(m) { 1f },
          clearcoat = clearcoat,
          explicitEnvMapIntensity = explicitEnv,
          dielecEnv = dielecEnv,
          daylightAmbientIntensity = daylightAmbientIntensity,
          glassEnvAttenuation = glassEnvAttenuation,
        )
      if (targetEnv != null) {
        envBalancedMaterials.add(m)
      } else if (!envBalancedMaterials.remove(m)) {
        // Material was never decoupled (e.g. frosted/plain transparent glass): leave untouched.
        continue
      }
      val ccRough = index.materialClearcoatRoughness.getOrElse(m) { 0f }.coerceIn(0f, 1f)
      val effClearcoat: Float
      val effSpecular: Float
      if (targetEnv != null) {
        val factors =
          com.google.threelive.DaylightController.evaluateGlassReflectionFactors(
            clearcoat = clearcoat,
            targetEnvIntensity = targetEnv,
            sceneEnvIntensity = sceneEnv,
            daylightAmbientIntensity = daylightAmbientIntensity,
          )
        effClearcoat = factors[0]
        effSpecular = factors[1]
      } else {
        effClearcoat = clearcoat.coerceIn(0f, 1f)
        effSpecular = 0.5f
      }
      for (mi in materialInstances[m]) {
        val mat = mi.material
        if (clearcoat > 0f) {
          if (mat.hasParameter("clearCoatFactor")) mi.setParameter("clearCoatFactor", effClearcoat)
          if (mat.hasParameter("clearCoatRoughnessFactor")) {
            mi.setParameter("clearCoatRoughnessFactor", ccRough)
          }
        }
        if (mat.hasParameter("reflectance")) mi.setParameter("reflectance", effSpecular)
        if (mat.hasParameter("specularStrength")) mi.setParameter("specularStrength", effSpecular)
      }
    }
  }

  companion object {
    private const val SUN_LUX = 90_000f
    private const val FILL_LUX = 28_000f
    private const val AMBIENT_LUX = 38_400f

    /** Share of each new room light estimate that is blended in. */
    private const val AR_LIGHT_BLEND = 0.25f
    private const val STUDIO_METALLIC_SCALE = 0.38f
    private const val STUDIO_CUBEMAP_SIZE = 32
    private const val STUDIO_CUBEMAP_LEVELS = 6
    private const val VISIBLE_LAYER = 0x01
    private const val MAX_DEPTH = 256
    private const val MAX_SUBTREE = 4096
    /** Matches `XRSimWorld.MAX_INSTANCES`. */
    private const val MAX_SIM_INSTANCES = 128
    /** Linear emissive used for the 120 ms `xr-live-sim` hit flash (web tints toward red). */
    private val FLASH_EMISSIVE = floatArrayOf(1.0f, 0.25f, 0.25f)
    private const val MAX_MATERIALS = 4096
    private const val MAX_DYNAMIC_VERTICES = 1_000_000
    private const val MAX_SPLAT_VERTICES = SplatParser.MAX_SPLATS * 4
    internal const val SPLAT_FILAMAT_ASSET = "materials/splat.filamat"

    // 2-band Spherical Harmonics matching three-view.ts's uAmbientColor + envDiffuse * 0.5
    // sky-to-ground hemisphere gradient in linear space (band 0 L00, band 1 L1-1/Y, L10/Z, L11/X).
    private val STUDIO_IRRADIANCE_SH =
      floatArrayOf(0.20f, 0.21f, 0.23f, 0.08f, 0.085f, 0.095f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f)

    private const val JPEG_QUALITY = 60

    /**
     * Returns whether default studio key/fill directional lights should be active.
     * Matches Web `ThreeJsView` (`studioLights.visible = !hasSceneLights`) and iOS
     * `XRLiveRuntimeSession.usesDefaultStudioLights`: when the loaded glTF defines
     * `KHR_lights_punctual` lights, suppress default studio key/fill lights (keeping IBL)
     * so authored punctual lights are never double-lit.
     */
    internal fun studioLightsEnabled(
      hasScenePunctualLights: Boolean,
      timeOfDayActive: Boolean,
    ): Boolean = !hasScenePunctualLights && !timeOfDayActive

    /** Returns whether the Filament sun entity should cast shadows. */
    internal fun sunShadowCasterEnabled(
      shadowsDisabled: Boolean,
      timeOfDayActive: Boolean,
      hasScenePunctualLights: Boolean,
      hasExplicitShadowCasters: Boolean,
      daylightSunActive: Boolean = true,
    ): Boolean =
      !shadowsDisabled &&
        ((timeOfDayActive && daylightSunActive) ||
          (!timeOfDayActive && !hasScenePunctualLights && !hasExplicitShadowCasters))

    /**
     * Scales Three.js-authored `KHR_lights_punctual` intensities into Filament's Sunny-16
     * physical exposure scale (`SUN_LUX = 90_000` for Three.js directional `1.8`). Values
     * already authored in physical lux/candela (`> 1000`) pass through unchanged.
     */
    internal fun filamentLightIntensity(type: String, gltfIntensity: Float): Float {
      if (!gltfIntensity.isFinite() || gltfIntensity <= 0f) return 0f
      if (gltfIntensity > 1000f) return gltfIntensity
      val scale = if (type == "directional") 50_000f else 25_000f
      return gltfIntensity * scale
    }

    /** Converts an sRGB channel in `[0, 1]` to linear RGB (IEC 61966-2-1). */
    internal fun srgbToLinear(c: Float): Float {
      if (!c.isFinite()) return 0f
      val v = c.coerceIn(0f, 1f)
      return if (v <= 0.04045f) {
        v / 12.92f
      } else {
        Math.pow(((v + 0.055) / 1.055), 2.4).toFloat()
      }
    }

    /** Converts a linear RGB channel in `[0, 1]` to sRGB (IEC 61966-2-1). */
    internal fun linearToSrgb(c: Float): Float {
      if (!c.isFinite()) return 0f
      val v = c.coerceIn(0f, 1f)
      return if (v <= 0.0031308f) {
        v * 12.92f
      } else {
        (1.055 * Math.pow(v.toDouble(), 1.0 / 2.4) - 0.055).toFloat()
      }
    }

    /**
     * Evaluates the Khronos PBR Neutral tone mapper (`ToneMapper.PBRNeutralToneMapper`) in linear
     * RGB space.
     */
    internal fun pbrNeutralToneMap(
      r: Float,
      g: Float,
      b: Float,
      out: FloatArray = FloatArray(3),
    ): FloatArray {
      val startCompression = 0.8f - 0.04f
      val desaturation = 0.15f
      val x = minOf(r, g, b)
      val offset = if (x < 0.08f) x - 6.25f * x * x else 0.04f
      var cR = r - offset
      var cG = g - offset
      var cB = b - offset
      val peak = maxOf(cR, cG, cB)
      if (peak < startCompression) {
        out[0] = cR
        out[1] = cG
        out[2] = cB
        return out
      }
      val d = 1f - startCompression
      val newPeak = 1f - (d * d) / (peak + d - startCompression)
      val scale = newPeak / peak
      cR *= scale
      cG *= scale
      cB *= scale
      val gMix = 1f - 1f / (desaturation * (peak - newPeak) + 1f)
      val oneMinusG = 1f - gMix
      out[0] = cR * oneMinusG + newPeak * gMix
      out[1] = cG * oneMinusG + newPeak * gMix
      out[2] = cB * oneMinusG + newPeak * gMix
      return out
    }

    /**
     * Converts a target display sRGB color in `[0, 1]` to the pre-tonemapped linear HDR clear color
     * expected by `Renderer.ClearOptions.clearColor` when `ColorGrading` uses
     * `ToneMapper.PBRNeutralToneMapper()`.
     *
     * Because Filament runs its full-frame color-grading pass (PBR Neutral tone mapping + linear to
     * sRGB OETF) over the cleared background buffer, passing raw `srgbToLinear(c)` causes light
     * backgrounds (such as `#f8fafc` where linear channels exceed `0.76`) to be compressed by the
     * shoulder roll-off and darkened by ~5%. Inverting the PBR Neutral curve ensures the final
     * post-tonemapped sRGB pixels match Web's CSS/WebGL background color.
     */
    internal fun srgbToPbrNeutralClearLinear(
      rSrgb: Float,
      gSrgb: Float,
      bSrgb: Float,
      out: FloatArray = FloatArray(3),
    ): FloatArray {
      var yR = srgbToLinear(rSrgb)
      var yG = srgbToLinear(gSrgb)
      var yB = srgbToLinear(bSrgb)

      val startCompression = 0.8f - 0.04f
      val d = 1f - startCompression
      val desaturation = 0.15f

      val rawPeak = maxOf(yR, yG, yB)
      val cR: Float
      val cG: Float
      val cB: Float
      if (rawPeak >= startCompression) {
        val newPeak = rawPeak.coerceAtMost(0.9995f)
        if (rawPeak > newPeak) {
          val clampScale = newPeak / rawPeak
          yR *= clampScale
          yG *= clampScale
          yB *= clampScale
        }
        val peak = startCompression - d + (d * d) / (1f - newPeak)
        val g = 1f - 1f / (desaturation * (peak - newPeak) + 1f)
        val invOneMinusG = 1f / (1f - g)
        val scale = peak / newPeak
        cR = (((yR - g * newPeak) * invOneMinusG) * scale).coerceAtLeast(0f)
        cG = (((yG - g * newPeak) * invOneMinusG) * scale).coerceAtLeast(0f)
        cB = (((yB - g * newPeak) * invOneMinusG) * scale).coerceAtLeast(0f)
      } else {
        cR = yR
        cG = yG
        cB = yB
      }

      val xPrime = minOf(cR, cG, cB).coerceAtLeast(0f)
      val offset =
        if (xPrime >= 0.04f) {
          0.04f
        } else {
          0.4f * Math.sqrt(xPrime.toDouble()).toFloat() - xPrime
        }
      out[0] = cR + offset
      out[1] = cG + offset
      out[2] = cB + offset
      return out
    }

    private val TONE_MAPPING_MODES = setOf("neutral", "aces", "agx", "reinhard", "none")
    private val SHADOW_MAPS_MODES = setOf("auto", "pcf", "pcss", "off")
    private val AMBIENT_OCCLUSION_MODES = setOf("off", "gtao", "bake", "auto")
    private val AMBIENT_OCCLUSION_QUALITIES = setOf("low", "medium", "high")
    private val SCREEN_SPACE_CONTACT_SHADOW_MODES = setOf("off", "on", "auto")

    /** Lowercases and trims [mode]; unknown values fall back to `"off"` (matches web). */
    internal fun normalizeScreenSpaceContactShadowsMode(mode: String?): String {
      if (mode == null) return "off"
      val m = mode.trim().lowercase()
      if (m.isEmpty()) return "on"
      return if (m in SCREEN_SPACE_CONTACT_SHADOW_MODES) m else "off"
    }

    /** Builds Filament `LightManager.ShadowOptions`, including optional CSM cascades and contact shadows. */
    @JvmStatic
    @JvmOverloads
    fun buildLightShadowOptions(
      mapSize: Int,
      constantBias: Float,
      normalBias: Float,
      lightSize: Float,
      screenSpaceContactShadows: Boolean = false,
      contactShadowDistance: Float = 0.3f,
      contactShadowSteps: Int = 8,
      shadowCascades: Int = 1,
      cascadeSplitPositions: FloatArray? = null,
      shadowFar: Float = 0f,
      stable: Boolean = false,
    ): LightManager.ShadowOptions =
      LightManager.ShadowOptions().apply {
        this.mapSize = mapSize.coerceIn(256, 2048)
        val clampedCascades = shadowCascades.coerceIn(1, 4)
        this.shadowCascades = clampedCascades
        if (clampedCascades > 1 && cascadeSplitPositions != null && cascadeSplitPositions.isNotEmpty()) {
          // Filament JNI expects a 3-element cascadeSplitPositions array; overwrite in place.
          for (i in 0 until minOf(this.cascadeSplitPositions.size, cascadeSplitPositions.size)) {
            this.cascadeSplitPositions[i] = cascadeSplitPositions[i].coerceIn(0.01f, 0.99f)
          }
        }
        if (shadowFar.isFinite() && shadowFar > 0f) {
          this.shadowFar = shadowFar.coerceIn(1f, 500f)
        }
        this.stable = stable
        this.constantBias = kotlin.math.abs(constantBias).coerceIn(0.0001f, 0.05f)
        this.normalBias = normalBias.coerceIn(0f, 2f)
        this.shadowBulbRadius = shadowBulbRadiusFor(lightSize)
        this.screenSpaceContactShadows = screenSpaceContactShadows
        if (screenSpaceContactShadows) {
          this.maxShadowDistance =
            (if (contactShadowDistance.isFinite()) contactShadowDistance else 0.3f)
              .coerceIn(0.05f, 2.0f)
          this.stepCount = contactShadowSteps.coerceIn(4, 16)
        }
      }

    /** Lowercases and trims [mode]; unknown values fall back to `"auto"` (matches web). */
    internal fun normalizeShadowMapsMode(mode: String): String {
      val m = mode.trim().lowercase()
      return if (m in SHADOW_MAPS_MODES) m else "auto"
    }

    /** Lowercases and trims [mode]; unknown values fall back to `"off"` (matches web). */
    /**
     * Maps `ambient-occlusion*` attributes onto Filament's native screen-space AO. `"gtao"` and
     * `"auto"` use Filament's GTAO (Filament >= 1.59), matching Web's GTAO; `"off"` and `"bake"`
     * disable screen-space AO (baked vertex AO is rendered directly via `COLOR_0`). Quality maps
     * to GTAO slice/step counts and AO buffer resolution (half-res except `"high"`, for mobile).
     */
    @JvmStatic
    fun buildAmbientOcclusionOptions(
      mode: String,
      intensity: Float,
      radius: Float,
      quality: String,
    ): com.google.android.filament.View.AmbientOcclusionOptions {
      val normalizedMode = normalizeAmbientOcclusionMode(mode)
      val normalizedQuality = normalizeAmbientOcclusionQuality(quality)
      val clampedIntensity = (if (intensity.isFinite()) intensity else 1.0f).coerceIn(0f, 2f)
      val clampedRadius = (if (radius.isFinite()) radius else 0.3f).coerceIn(0.05f, 1.5f)
      val enabled = (normalizedMode == "gtao" || normalizedMode == "auto") && clampedIntensity > 0f
      return com.google.android.filament.View.AmbientOcclusionOptions().apply {
        this.enabled = enabled
        this.aoType = com.google.android.filament.View.AmbientOcclusionOptions.AmbientOcclusionType.GTAO
        this.radius = clampedRadius
        this.intensity = clampedIntensity
        this.quality =
          when (normalizedQuality) {
            "low" -> com.google.android.filament.View.QualityLevel.LOW
            "high" -> com.google.android.filament.View.QualityLevel.HIGH
            else -> com.google.android.filament.View.QualityLevel.MEDIUM
          }
        this.lowPassFilter = com.google.android.filament.View.QualityLevel.HIGH
        this.upsampling =
          if (normalizedQuality == "high") {
            com.google.android.filament.View.QualityLevel.HIGH
          } else {
            com.google.android.filament.View.QualityLevel.LOW
          }
        this.resolution = if (normalizedQuality == "high") 1.0f else 0.5f
        this.bentNormals = enabled
        this.gtaoSampleSliceCount =
          when (normalizedQuality) {
            "low" -> 2
            "high" -> 6
            else -> 4
          }
        this.gtaoSampleStepsPerSlice = if (normalizedQuality == "high") 4 else 3
      }
    }

    internal fun normalizeAmbientOcclusionMode(mode: String): String {
      val m = mode.trim().lowercase()
      return if (m in AMBIENT_OCCLUSION_MODES) m else "off"
    }

    /** Lowercases and trims [quality]; unknown values fall back to `"medium"`. */
    internal fun normalizeAmbientOcclusionQuality(quality: String): String {
      val q = quality.trim().lowercase()
      return if (q in AMBIENT_OCCLUSION_QUALITIES) q else "medium"
    }

    /**
     * Converts schema `shadow.lightSize` (`[0.01, 5.0]`, default `0.15`) to Filament's
     * `LightManager.ShadowOptions.shadowBulbRadius` in meters (`[0.005, 2.5]`, default `0.075`),
     * matching the USDZ `inputs:radius = clamp(lightSize * 0.5, 0.005, 2.5)` convention.
     */
    internal fun shadowBulbRadiusFor(lightSize: Float): Float {
      val ls = if (lightSize.isFinite()) lightSize.coerceIn(0.01f, 5f) else 0.15f
      return (ls * 0.5f).coerceIn(0.005f, 2.5f)
    }

    /**
     * `ToneMapper.Generic(contrast, midGrayIn, midGrayOut, hdrMax)` parameters approximating
     * Reinhard `x / (1 + x)` (web's `reinhard`). With contrast 1, Filament's curve is
     * `outputScale * x / (x + inputScale)`; mapping mid-gray 0.18 to 0.18 / 1.18 with a large
     * `hdrMax` gives `inputScale ≈ outputScale ≈ 1.001`, within 0.001 of Reinhard. (`hdrMax = 1`
     * with `midGrayIn = midGrayOut = 1` makes Filament divide 0 by 0 and renders NaN.)
     */
    internal val REINHARD_GENERIC_PARAMS = floatArrayOf(1.0f, 0.18f, 0.18f / 1.18f, 1000f)

    /** Lowercases and trims [mode]; unknown values fall back to `"neutral"` (matches web). */
    internal fun normalizeToneMappingMode(mode: String): String {
      val m = mode.trim().lowercase()
      return if (m in TONE_MAPPING_MODES) m else "neutral"
    }

    internal fun toneMapperKindFor(mode: String): ToneMapperKind =
      when (normalizeToneMappingMode(mode)) {
        // Unboosted ACES matches web's Narkowicz fit (`ACESLegacy` adds a 1/0.6 brightness boost).
        "aces" -> ToneMapperKind.ACES
        "agx" -> ToneMapperKind.AGX
        "reinhard" -> ToneMapperKind.GENERIC_REINHARD
        "none" -> ToneMapperKind.LINEAR
        else -> ToneMapperKind.PBR_NEUTRAL
      }

    /** Builds the Filament [ToneMapper] for a tone-mapping mode (needs the native library). */
    internal fun toneMapperFor(mode: String): ToneMapper =
      when (toneMapperKindFor(mode)) {
        ToneMapperKind.ACES -> ToneMapper.ACES()
        ToneMapperKind.AGX -> ToneMapper.Agx()
        ToneMapperKind.GENERIC_REINHARD ->
          REINHARD_GENERIC_PARAMS.let { ToneMapper.Generic(it[0], it[1], it[2], it[3]) }
        ToneMapperKind.LINEAR -> ToneMapper.Linear()
        ToneMapperKind.PBR_NEUTRAL -> ToneMapper.PBRNeutralToneMapper()
      }

    /**
     * Pre-tonemapped linear clear color that the tone mapper for [mode] maps back to the display
     * sRGB color `(rSrgb, gSrgb, bSrgb)`. PBR Neutral and Reinhard are inverted exactly; `none` is
     * plain sRGB to linear; ACES and AgX have no cheap inverse and use sRGB to linear as an
     * approximation.
     */
    internal fun clearLinearFor(
      mode: String,
      rSrgb: Float,
      gSrgb: Float,
      bSrgb: Float,
      out: FloatArray = FloatArray(3),
    ): FloatArray {
      when (toneMapperKindFor(mode)) {
        ToneMapperKind.PBR_NEUTRAL -> return srgbToPbrNeutralClearLinear(rSrgb, gSrgb, bSrgb, out)
        ToneMapperKind.GENERIC_REINHARD -> {
          // Inverse of y = x / (1 + x), capped so near-white stays finite.
          fun inv(c: Float): Float {
            val y = srgbToLinear(c).coerceAtMost(0.999f)
            return y / (1f - y)
          }
          out[0] = inv(rSrgb)
          out[1] = inv(gSrgb)
          out[2] = inv(bSrgb)
        }
        else -> {
          out[0] = srgbToLinear(rSrgb)
          out[1] = srgbToLinear(gSrgb)
          out[2] = srgbToLinear(bSrgb)
        }
      }
      return out
    }

    /**
     * Calibrates glTF `metallicFactor` so high-metalness materials retain diffuse body color
     * matching Web's shader (`directLight += (base.rgb * NdotL * 0.75 + spec)`), while still
     * exhibiting crisp specular reflections from the procedural studio cubemap.
     */
    internal fun effectiveMetallic(metallic: Float): Float {
      if (!metallic.isFinite()) return 0f
      return (metallic.coerceIn(0f, 1f) * STUDIO_METALLIC_SCALE).coerceIn(0f, 1f)
    }

    /** Converts a non-negative finite float to IEEE 754 binary16 (half-precision float) bits. */
    internal fun floatToHalf(f: Float): Short {
      if (!f.isFinite() || f <= 0f) return 0
      val bits = java.lang.Float.floatToRawIntBits(f)
      val exp = ((bits ushr 23) and 0xFF) - 127 + 15
      val mant = bits and 0x7FFFFF
      return when {
        exp <= 0 -> 0
        exp >= 31 -> ((30 shl 10) or 0x3FF).toShort()
        else -> ((exp shl 10) or (mant ushr 13)).toShort()
      }
    }

    /**
     * Evaluates the procedural 3-light studio environment radiance from `three-view.ts`
     * (`getStudioRadiance(R, roughness)`) in linear RGB for reflection direction `(rx, ry, rz)`.
     */
    internal fun studioRadianceLinear(
      rx: Float,
      ry: Float,
      rz: Float,
      roughness: Float,
      out: FloatArray,
    ): FloatArray {
      val len = Math.sqrt((rx * rx + ry * ry + rz * rz).toDouble()).toFloat().coerceAtLeast(1e-6f)
      val dx = rx / len
      val dy = ry / len
      val dz = rz / len
      val r = roughness.coerceIn(0f, 1f)

      // Key lobe: normalize(0.0, 1.0, 0.35)
      val kLen = Math.sqrt(1.0 + 0.35 * 0.35).toFloat()
      val kDot = maxOf(0f, dy * (1f / kLen) + dz * (0.35f / kLen))
      val kExp = 96f + (1.5f - 96f) * r
      val kAmp = 2.4f + (0.5f - 2.4f) * r
      val ki = Math.pow(kDot.toDouble(), kExp.toDouble()).toFloat() * kAmp

      // Fill lobe: normalize(-0.85, 0.45, -0.35)
      val fLen = Math.sqrt(0.85 * 0.85 + 0.45 * 0.45 + 0.35 * 0.35).toFloat()
      val fDot = maxOf(0f, dx * (-0.85f / fLen) + dy * (0.45f / fLen) + dz * (-0.35f / fLen))
      val fExp = 36f + (1.2f - 36f) * r
      val fAmp = 1.3f + (0.35f - 1.3f) * r
      val fi = Math.pow(fDot.toDouble(), fExp.toDouble()).toFloat() * fAmp

      // Horizon rim
      val rimBase = (1f - Math.abs(dy)).coerceIn(0f, 1f)
      val ri = Math.pow(rimBase.toDouble(), 3.5).toFloat() * (0.55f + (0.22f - 0.55f) * r)

      // Sky-ground gradient in linear RGB
      val t = (dy * 0.5f + 0.5f).coerceIn(0f, 1f)
      val agR = 0.005f + (0.20f - 0.005f) * t
      val agG = 0.005f + (0.215f - 0.005f) * t
      val agB = 0.007f + (0.26f - 0.007f) * t

      out[0] = agR + 1.0f * ki + 0.70f * fi + 0.40f * ri
      out[1] = agG + 0.96f * ki + 0.83f * fi + 0.48f * ri
      out[2] = agB + 0.88f * ki + 1.0f * fi + 0.68f * ri
      return out
    }

    /** Builds a 6-face RGBA16F (`HALF`) cubemap buffer for one mip [size] and [roughness]. */
    internal fun buildStudioCubemapLevelBuffer(size: Int, roughness: Float): ByteBuffer {
      val s = size.coerceAtLeast(1)
      val buf = ByteBuffer.allocateDirect(6 * s * s * 8).order(ByteOrder.nativeOrder())
      val shorts = buf.asShortBuffer()
      val rad = FloatArray(3)
      val oneHalf = floatToHalf(1f)
      for (face in 0 until 6) {
        for (y in 0 until s) {
          val v = 2f * ((y + 0.5f) / s) - 1f
          for (x in 0 until s) {
            val u = 2f * ((x + 0.5f) / s) - 1f
            val rx: Float
            val ry: Float
            val rz: Float
            when (face) {
              0 -> {
                rx = 1f
                ry = -v
                rz = -u
              } // +X
              1 -> {
                rx = -1f
                ry = -v
                rz = u
              } // -X
              2 -> {
                rx = u
                ry = 1f
                rz = v
              } // +Y
              3 -> {
                rx = u
                ry = -1f
                rz = -v
              } // -Y
              4 -> {
                rx = u
                ry = -v
                rz = 1f
              } // +Z
              else -> {
                rx = -u
                ry = -v
                rz = -1f
              } // -Z
            }
            studioRadianceLinear(rx, ry, rz, roughness, rad)
            shorts.put(floatToHalf(rad[0]))
            shorts.put(floatToHalf(rad[1]))
            shorts.put(floatToHalf(rad[2]))
            shorts.put(oneHalf)
          }
        }
      }
      buf.rewind()
      return buf
    }

    /**
     * Computes the byte offsets for each of the 6 cubemap faces at mip [size] (`RGBA` `HALF` = 8
     * bytes/texel).
     */
    internal fun studioCubemapFaceOffsets(size: Int): IntArray {
      val s = size.coerceAtLeast(1)
      val faceBytes = s * s * 8
      return IntArray(6) { face -> face * faceBytes }
    }

    /**
     * Uploads one tightly packed 6-face `RGBA` `HALF` mip level of a cubemap (faces stored as
     * consecutive layers, matching [studioCubemapFaceOffsets]).
     *
     * Filament >= 1.70 removed the `faceOffsets` cubemap overload, leaving the 3D-region
     * `setImage`. Its JNI wrapper (`nSetImage3D`) shifts the region height by `level` a second
     * time when sizing the buffer, so a full-face upload at `level > 0` under-sizes the
     * descriptor and trips `FTexture::setImage`'s buffer-size precondition. Level 0 is unaffected
     * and goes up in one call; other levels upload one row at a time (a 1-texel-high region is
     * immune to the double shift).
     */
    internal fun uploadCubemapLevel(
      engine: Engine,
      texture: Texture,
      level: Int,
      buf: ByteBuffer,
      size: Int,
    ) {
      val s = size.coerceAtLeast(1)
      if (level == 0) {
        texture.setImage(
          engine,
          0,
          0,
          0,
          0,
          s,
          s,
          6,
          Texture.PixelBufferDescriptor(buf, Texture.Format.RGBA, Texture.Type.HALF),
        )
        return
      }
      val rowBytes = s * 8
      val faceBytes = s * rowBytes
      for (face in 0 until 6) {
        for (y in 0 until s) {
          val row = buf.duplicate()
          row.position(face * faceBytes + y * rowBytes)
          row.limit(face * faceBytes + (y + 1) * rowBytes)
          texture.setImage(
            engine,
            level,
            0,
            y,
            face,
            s,
            1,
            1,
            Texture.PixelBufferDescriptor(
              row.slice().order(ByteOrder.nativeOrder()),
              Texture.Format.RGBA,
              Texture.Type.HALF,
            ),
          )
        }
      }
    }

    @Suppress("DEPRECATION")
    internal fun createStudioReflectionCubemap(engine: Engine): Texture {
      val baseSize = STUDIO_CUBEMAP_SIZE
      val levels = STUDIO_CUBEMAP_LEVELS
      val texture =
        Texture.Builder()
          .width(baseSize)
          .height(baseSize)
          .levels(levels)
          .sampler(Texture.Sampler.SAMPLER_CUBEMAP)
          .format(Texture.InternalFormat.RGBA16F)
          .build(engine)
      for (level in 0 until levels) {
        val size = (baseSize shr level).coerceAtLeast(1)
        val roughness = if (levels > 1) level.toFloat() / (levels - 1).toFloat() else 0f
        val buf = buildStudioCubemapLevelBuffer(size, roughness)
        uploadCubemapLevel(engine, texture, level, buf, size)
      }
      return texture
    }

    /**
     * Returns true when an existing daylight sky cubemap texture and skybox can be updated
     * in-place instead of destroying and recreating GPU resources on every time-of-day scrub.
     */
    internal fun shouldReuseDaylightSkyCubemap(hasTexture: Boolean, hasSkybox: Boolean): Boolean =
      hasTexture && hasSkybox

    /**
     * Allocates a fresh direct RGBA16F cubemap buffer for the current daylight sky state (6 faces).
     * A fresh buffer is allocated per upload so Filament's asynchronous JNI upload thread never
     * races with subsequent CPU writes.
     */
    internal fun buildDaylightSkyCubemapBuffer(
      size: Int,
      state: com.google.threelive.DaylightState,
      sky: com.google.threelive.SkyOptions? = null,
    ): ByteBuffer {
      val s = size.coerceAtLeast(1)
      val buf = ByteBuffer.allocateDirect(6 * s * s * 8).order(ByteOrder.nativeOrder())
      val shorts = buf.asShortBuffer()
      val oneHalf = floatToHalf(1f)
      for (face in 0 until 6) {
        for (y in 0 until s) {
          val v = (2f * (y + 0.5f) / s) - 1f
          for (x in 0 until s) {
            val u = (2f * (x + 0.5f) / s) - 1f
            val rx: Float
            val ry: Float
            val rz: Float
            when (face) {
              0 -> {
                rx = 1f
                ry = -v
                rz = -u
              }
              1 -> {
                rx = -1f
                ry = -v
                rz = u
              }
              2 -> {
                rx = u
                ry = 1f
                rz = v
              }
              3 -> {
                rx = u
                ry = -1f
                rz = -v
              }
              4 -> {
                rx = u
                ry = -v
                rz = 1f
              }
              else -> {
                rx = -u
                ry = -v
                rz = -1f
              }
            }
            val rgb =
              com.google.threelive.DaylightController.evaluateSkyDomeColor(
                rx.toDouble(),
                ry.toDouble(),
                rz.toDouble(),
                state,
                sky,
              )
            shorts.put(floatToHalf(rgb[0]))
            shorts.put(floatToHalf(rgb[1]))
            shorts.put(floatToHalf(rgb[2]))
            shorts.put(oneHalf)
          }
        }
      }
      buf.rewind()
      return buf
    }

    private fun uploadDaylightSkyCubemap(
      engine: Engine,
      texture: Texture,
      state: com.google.threelive.DaylightState,
      sky: com.google.threelive.SkyOptions? = null,
    ) {
      val size = STUDIO_CUBEMAP_SIZE
      val buf = buildDaylightSkyCubemapBuffer(size, state, sky)
      uploadCubemapLevel(engine, texture, 0, buf, size)
    }

    @Suppress("DEPRECATION")
    private fun createDaylightSkyCubemap(
      engine: Engine,
      state: com.google.threelive.DaylightState,
      sky: com.google.threelive.SkyOptions? = null,
    ): Texture {
      val size = STUDIO_CUBEMAP_SIZE
      val texture =
        Texture.Builder()
          .width(size)
          .height(size)
          .levels(1)
          .sampler(Texture.Sampler.SAMPLER_CUBEMAP)
          .format(Texture.InternalFormat.RGBA16F)
          .build(engine)
      uploadDaylightSkyCubemap(engine, texture, state, sky)
      return texture
    }

    /** RGBA (bottom-up, as read back from GL) → downscaled, upright JPEG; `null` on failure. */
    private fun encodeJpeg(
      pixels: ByteBuffer,
      w: Int,
      h: Int,
      maxEdge: Int,
      world: FloatArray,
      proj: FloatArray,
    ): CapturedFrame? {
      return try {
        pixels.rewind()
        val src = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        src.copyPixelsFromBuffer(pixels)
        val size = com.google.threelive.gemini.RendererFrameSource.fitWithin(w, h, maxEdge)
        val m = Matrix()
        m.postScale(size[0].toFloat() / w, -size[1].toFloat() / h)
        val upright = Bitmap.createBitmap(src, 0, 0, w, h, m, true)
        val out = ByteArrayOutputStream()
        upright.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)
        if (upright !== src) upright.recycle()
        src.recycle()
        CapturedFrame(out.toByteArray(), size[0], size[1], world, proj, System.currentTimeMillis())
      } catch (e: RuntimeException) {
        null
      } catch (e: OutOfMemoryError) {
        null
      }
    }

    /** RGBA (bottom-up from GL) -> upright encoded photo at resolved clamped even dimensions. */
    private fun encodePhoto(
      pixels: ByteBuffer,
      w: Int,
      h: Int,
      options: com.google.threelive.CapturePhotoOptions,
    ): com.google.threelive.CapturedPhoto? {
      var src: Bitmap? = null
      var upright: Bitmap? = null
      return try {
        pixels.rewind()
        val srcBmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        src = srcBmp
        srcBmp.copyPixelsFromBuffer(pixels)
        val size =
          com.google.threelive.PhotoCaptureDimensions.resolve(
            baseWidth = w,
            baseHeight = h,
            scale = options.scale,
            width = options.width,
            height = options.height,
            maxDimension = options.maxDimension,
            deviceMax = com.google.threelive.PhotoCaptureDimensions.MAX_DIMENSION,
          )
        val outW = size[0]
        val outH = size[1]
        val dstBmp = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
        upright = dstBmp
        val m = Matrix()
        m.postScale(outW.toFloat() / w, -outH.toFloat() / h)
        m.postTranslate(0f, outH.toFloat())
        Canvas(dstBmp).drawBitmap(srcBmp, m, Paint(Paint.FILTER_BITMAP_FLAG))
        val out = ByteArrayOutputStream()
        val q = com.google.threelive.PhotoCaptureDimensions.clampQuality(options.quality)
        val qPct = Math.round(q * 100.0).toInt().coerceIn(0, 100)
        val compressFmt =
          when (options.format) {
            com.google.threelive.CapturePhotoFormat.PNG -> Bitmap.CompressFormat.PNG
            com.google.threelive.CapturePhotoFormat.JPEG -> Bitmap.CompressFormat.JPEG
            com.google.threelive.CapturePhotoFormat.WEBP ->
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Bitmap.CompressFormat.WEBP_LOSSY
              } else {
                @Suppress("DEPRECATION") Bitmap.CompressFormat.WEBP
              }
          }
        val ok =
          dstBmp.compress(
            compressFmt,
            if (options.format == com.google.threelive.CapturePhotoFormat.PNG) 100 else qPct,
            out,
          )
        if (!ok) null
        else com.google.threelive.CapturedPhoto(out.toByteArray(), options.format.mimeType, outW, outH)
      } catch (e: RuntimeException) {
        null
      } catch (e: OutOfMemoryError) {
        null
      } finally {
        if (upright != null && upright !== src) upright.recycle()
        src?.recycle()
      }
    }

    private fun floatBuffer(values: FloatArray, count: Int): ByteBuffer {
      val b = ByteBuffer.allocateDirect(count * 4).order(ByteOrder.nativeOrder())
      b.asFloatBuffer().put(values, 0, count)
      return b
    }

    private fun setColor(mi: MaterialInstance, color: FloatArray) {
      if (color.size >= 4 && mi.material.hasParameter("baseColorFactor")) {
        mi.setParameter(
          "baseColorFactor",
          srgbToLinear(color[0]),
          srgbToLinear(color[1]),
          srgbToLinear(color[2]),
          color[3].coerceIn(0f, 1f),
        )
      }
    }

    private fun boundsOf(positions: FloatArray, vertexCount: Int): Box {
      val lo = floatArrayOf(Float.MAX_VALUE, Float.MAX_VALUE, Float.MAX_VALUE)
      val hi = floatArrayOf(-Float.MAX_VALUE, -Float.MAX_VALUE, -Float.MAX_VALUE)
      for (i in 0 until vertexCount) {
        for (k in 0 until 3) {
          val v = positions[i * 3 + k]
          if (v.isFinite()) {
            lo[k] = minOf(lo[k], v)
            hi[k] = maxOf(hi[k], v)
          }
        }
      }
      for (k in 0 until 3) {
        if (lo[k] > hi[k]) {
          lo[k] = 0f
          hi[k] = 0f
        }
      }
      return Box(
        (lo[0] + hi[0]) / 2,
        (lo[1] + hi[1]) / 2,
        (lo[2] + hi[2]) / 2,
        (hi[0] - lo[0]) / 2 + 1e-3f,
        (hi[1] - lo[1]) / 2 + 1e-3f,
        (hi[2] - lo[2]) / 2 + 1e-3f,
      )
    }

    /** Column-major TRS matrix (translation, quaternion xyzw, scale). */
    internal fun composeTrs(
      t: FloatArray,
      q: FloatArray,
      s: FloatArray,
      out: FloatArray,
    ): FloatArray {
      val x = q.getOrElse(0) { 0f }
      val y = q.getOrElse(1) { 0f }
      val z = q.getOrElse(2) { 0f }
      val w = q.getOrElse(3) { 1f }
      val sx = s.getOrElse(0) { 1f }
      val sy = s.getOrElse(1) { 1f }
      val sz = s.getOrElse(2) { 1f }
      out[0] = (1 - 2 * (y * y + z * z)) * sx
      out[1] = (2 * (x * y + z * w)) * sx
      out[2] = (2 * (x * z - y * w)) * sx
      out[3] = 0f
      out[4] = (2 * (x * y - z * w)) * sy
      out[5] = (1 - 2 * (x * x + z * z)) * sy
      out[6] = (2 * (y * z + x * w)) * sy
      out[7] = 0f
      out[8] = (2 * (x * z + y * w)) * sz
      out[9] = (2 * (y * z - x * w)) * sz
      out[10] = (1 - 2 * (x * x + y * y)) * sz
      out[11] = 0f
      out[12] = t.getOrElse(0) { 0f }
      out[13] = t.getOrElse(1) { 0f }
      out[14] = t.getOrElse(2) { 0f }
      out[15] = 1f
      return out
    }

    /** Resets [orbit] and applies merged host + scene camera options for a newly loaded scene. */
    internal fun applySceneLoadCamera(
      orbit: OrbitCameraState,
      hostOptions: ThreeLiveCameraOptions?,
      sceneOptions: ThreeLiveSceneCameraOptions?,
    ) {
      orbit.reset()
      val effective = sceneOptions?.applyAsDefaults(hostOptions) ?: hostOptions
      orbit.applyOptions(effective ?: ThreeLiveCameraOptions())
    }

    /**
     * Applies a host [ThreeLiveCameraOptions] update to an active [orbit], converting any
     * previously host-set FOV/limit overrides cleared back to `null` into `"auto"` so defaults are
     * restored.
     */
    internal fun applyHostCameraOptionsUpdate(
      orbit: OrbitCameraState,
      prevHost: ThreeLiveCameraOptions?,
      nextHost: ThreeLiveCameraOptions,
      sceneOptions: ThreeLiveSceneCameraOptions?,
    ) {
      val merged = sceneOptions?.applyAsDefaults(nextHost) ?: nextHost
      val effective =
        if (
          prevHost != null &&
            ((prevHost.fieldOfView != null && merged.fieldOfView == null) ||
              (prevHost.minFieldOfView != null && merged.minFieldOfView == null) ||
              (prevHost.maxFieldOfView != null && merged.maxFieldOfView == null))
        ) {
          merged.copy(
            fieldOfView = merged.fieldOfView ?: if (prevHost.fieldOfView != null) "auto" else null,
            minFieldOfView =
              merged.minFieldOfView ?: if (prevHost.minFieldOfView != null) "auto" else null,
            maxFieldOfView =
              merged.maxFieldOfView ?: if (prevHost.maxFieldOfView != null) "auto" else null,
          )
        } else {
          merged
        }
      orbit.applyOptions(effective)
    }

    /** Resolves effective Filament exposure multiplier from host `exposure` and optional mood override. */
    internal fun resolveEffectiveExposure(hostExposure: Float, moodExposure: Float?): Float {
      val host = if (hostExposure.isFinite()) hostExposure.coerceIn(0.05f, 4.0f) else 1.0f
      val mood = moodExposure?.takeIf { it.isFinite() }?.coerceIn(0.1f, 4.0f) ?: 1.0f
      return (host * mood).coerceIn(0.05f, 4.0f)
    }

    /** How far along the ray a tap that hit nothing is reported, in world units. */
    private const val TAP_MISS_DISTANCE = 100.0

    /** Ray through a viewport point for any camera, from its world and projection matrices. */
    internal fun cameraRay(
      ndcX: Double,
      ndcY: Double,
      world: FloatArray,
      projection: DoubleArray,
      origin: DoubleArray,
      dir: DoubleArray,
    ) {
      val x = (ndcX + projection[8]) / projection[0]
      val y = (ndcY + projection[9]) / projection[5]
      for (k in 0 until 3) {
        origin[k] = world[12 + k].toDouble()
        dir[k] = world[k] * x + world[4 + k] * y - world[8 + k]
      }
      XRSpatialMath.normalizeRayDir(dir)?.copyInto(dir)
    }

    /** Slab test: distance along the ray to where it enters [box] (min xyz, max xyz), or `null`. */
    internal fun rayBoxEntry(origin: DoubleArray, dir: DoubleArray, box: DoubleArray): Double? {
      var tMin = 0.0
      var tMax = Double.POSITIVE_INFINITY
      for (k in 0 until 3) {
        val d = dir[k]
        if (Math.abs(d) < 1e-12) {
          if (origin[k] < box[k] || origin[k] > box[3 + k]) return null
        } else {
          var t1 = (box[k] - origin[k]) / d
          var t2 = (box[3 + k] - origin[k]) / d
          if (t1 > t2) {
            val tmp = t1
            t1 = t2
            t2 = tmp
          }
          tMin = maxOf(tMin, t1)
          tMax = minOf(tMax, t2)
          if (tMin > tMax) return null
        }
      }
      return tMin
    }

    /**
     * Resolves the scene-root matrix written into [out] for [sceneRootMatrix]:
     * - Returns `false` if no asset is loaded, [out] has fewer than 16 floats, or AR is active
     *   before the model has been placed on a real surface.
     * - While AR is active and placed, copies [arModelMatrix] directly (matching `a.root`).
     * - Otherwise computes the orbit root matrix and applies positive finite [modelScale].
     */
    internal fun resolveSceneRootMatrix(
      hasAsset: Boolean,
      isArActive: Boolean,
      arPlaced: Boolean,
      arModelMatrix: FloatArray,
      modelScale: Float,
      out: FloatArray,
      writeOrbitRoot: (FloatArray) -> Unit,
    ): Boolean {
      if (!hasAsset || out.size < 16) return false
      if (isArActive) {
        if (!arPlaced || arModelMatrix.size < 16) return false
        System.arraycopy(arModelMatrix, 0, out, 0, 16)
        return true
      }
      // Turntable after `orientation` / `scale` (OrbitCameraState.modelRootMatrix).
      writeOrbitRoot(out)
      val s = modelScale
      if (s.isFinite() && s > 0f && kotlin.math.abs(s - 1f) > 1e-4f) {
        out[0] *= s
        out[1] *= s
        out[2] *= s
        out[4] *= s
        out[5] *= s
        out[6] *= s
        out[8] *= s
        out[9] *= s
        out[10] *= s
      }
      return true
    }
  }
}

/** Filament tone mapper selected for each normalized tone-mapping mode. */
internal enum class ToneMapperKind {
  PBR_NEUTRAL,
  ACES,
  AGX,
  GENERIC_REINHARD,
  LINEAR,
}
