// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package com.google.threelive.filament

import android.graphics.Color
import android.view.Surface
import com.google.android.filament.Camera
import com.google.android.filament.ColorGrading
import com.google.android.filament.Engine
import com.google.android.filament.EntityManager
import com.google.android.filament.Filament
import com.google.android.filament.IndirectLight
import com.google.android.filament.LightManager
import com.google.android.filament.Renderer
import com.google.android.filament.SwapChain
import com.google.android.filament.ToneMapper
import com.google.android.filament.Viewport
import com.google.android.filament.gltfio.AssetLoader
import com.google.android.filament.gltfio.FilamentAsset
import com.google.android.filament.gltfio.FilamentInstance
import com.google.android.filament.gltfio.Gltfio
import com.google.android.filament.gltfio.ResourceLoader
import com.google.android.filament.gltfio.UbershaderProvider
import java.nio.Buffer
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.hypot

/**
 * Experimental. Draws many copies of a few GLB models ("prefabs") at the positions it is given each
 * frame. It is separate from the `ThreeLive` view and knows nothing about games or physics.
 *
 * The host owns the surface and the frame loop: call [draw] once per displayed frame, and stop
 * calling it to pause. Make every call, including the constructor, on the same thread.
 *
 * Models are in meters, Y up, facing +Z, with the origin at the feet.
 */
class PrefabRenderer(shadows: Boolean = true) {
  /** One loaded model. The asset's first instance supplies the materials for all the others. */
  private class Prefab(val asset: FilamentAsset, var first: FilamentInstance?) {
    val source: FilamentInstance = first!!
  }

  private class Instance(val root: Int, val renderables: IntArray)

  private val engine: Engine
  private val renderer: Renderer
  private val scene: com.google.android.filament.Scene
  private val view: com.google.android.filament.View
  private val camera: Camera
  private val cameraEntity: Int
  private val sunEntity: Int
  private val colorGrading: ColorGrading
  private val reflections: com.google.android.filament.Texture
  private val indirectLight: IndirectLight
  private val materialProvider: UbershaderProvider
  private val assetLoader: AssetLoader
  private val resourceLoader: ResourceLoader
  private val clearOptions = Renderer.ClearOptions().apply { clear = true }

  private var swapChain: SwapChain? = null
  private var width = 1
  private var height = 1
  private var prefabs = emptyList<Prefab>()
  private val instances = ArrayList<Instance>()
  private var poseScratch = FloatArray(0)
  private val matrix = FloatArray(16)
  private var disposed = false

  init {
    Filament.init()
    Gltfio.init()
    engine = Engine.create()
    // Copies of a prefab share geometry and materials, so Filament can merge their draw calls.
    engine.isAutomaticInstancingEnabled = true
    renderer = engine.createRenderer()
    scene = engine.createScene()
    view = engine.createView()
    cameraEntity = EntityManager.get().create()
    camera = engine.createCamera(cameraEntity)
    camera.setExposure(16f, 1f / 125f, 100f)
    view.camera = camera
    view.scene = scene
    view.setShadowingEnabled(shadows)
    colorGrading =
      ColorGrading.Builder().toneMapper(ToneMapper.PBRNeutralToneMapper()).build(engine)
    view.colorGrading = colorGrading
    setBackground(DEFAULT_SKY)

    sunEntity = EntityManager.get().create()
    LightManager.Builder(LightManager.Type.DIRECTIONAL)
      .color(1f, 1f, 1f)
      .intensity(SUN_LUX)
      .direction(-0.5f, -1.0f, -0.8f)
      .castShadows(true)
      .shadowOptions(
        LightManager.ShadowOptions().apply {
          mapSize = 2048
          shadowFar = SHADOW_FAR
          stable = true
        }
      )
      .build(engine, sunEntity)
    scene.addEntity(sunEntity)

    reflections = ThreeLiveFilamentRenderer.createStudioReflectionCubemap(engine)
    indirectLight =
      IndirectLight.Builder()
        .reflections(reflections)
        .irradiance(2, IRRADIANCE_SH)
        .intensity(AMBIENT_LUX)
        .build(engine)
    scene.indirectLight = indirectLight

    materialProvider = UbershaderProvider(engine)
    assetLoader = AssetLoader(engine, materialProvider, EntityManager.get())
    resourceLoader = ResourceLoader(engine)
  }

  private val host =
    object : PrefabPool.Host {
      override fun create(prefab: Int): Int = createInstance(prefabs[prefab])

      override fun setVisible(instance: Int, visible: Boolean) {
        val renderables = instances[instance].renderables
        if (visible) scene.addEntities(renderables) else scene.removeEntities(renderables)
      }

      override fun place(instance: Int, poses: FloatArray, offset: Int) {
        PrefabPool.writeMatrix(poses, offset, matrix)
        val transforms = engine.transformManager
        transforms.setTransform(transforms.getInstance(instances[instance].root), matrix)
      }
    }
  private var pool = PrefabPool(0, host)

  /**
   * Loads the models, replacing any earlier ones. A model's place in the list is its prefab index.
   * Each must be a self-contained GLB. This blocks while textures decode. If a model can't be read
   * it throws [IllegalArgumentException] and the earlier models stay.
   */
  fun load(prefabs: List<ByteArray>) {
    checkLive()
    val loaded = ArrayList<Prefab>(prefabs.size)
    try {
      prefabs.forEachIndexed { i, glb -> loaded.add(loadPrefab(i, glb)) }
    } catch (e: IllegalArgumentException) {
      destroy(loaded)
      throw e
    }
    clearPrefabs()
    this.prefabs = loaded
    pool = PrefabPool(loaded.size, host)
  }

  /**
   * Sets the surface to draw on. Call this with `null` in `surfaceDestroyed`; it returns once
   * Filament has let go of the old surface.
   */
  fun setSurface(surface: Surface?) {
    checkLive()
    swapChain?.let {
      engine.destroySwapChain(it)
      engine.flushAndWait()
    }
    swapChain = surface?.let { engine.createSwapChain(it) }
  }

  /** Sets the surface size in pixels. */
  fun resize(width: Int, height: Int) {
    checkLive()
    this.width = width.coerceAtLeast(1)
    this.height = height.coerceAtLeast(1)
    view.viewport = Viewport(0, 0, this.width, this.height)
  }

  /** Sets the sky color from an Android color int. Alpha is ignored. */
  fun setBackground(color: Int) {
    checkLive()
    // The tone mapper also runs on the background, so undo it here to get this exact color.
    val linear =
      ThreeLiveFilamentRenderer.srgbToPbrNeutralClearLinear(
        Color.red(color) / 255f,
        Color.green(color) / 255f,
        Color.blue(color) / 255f,
      )
    for (i in 0..2) clearOptions.clearColor[i] = linear[i].toDouble()
    clearOptions.clearColor[3] = 1.0
    renderer.clearOptions = clearOptions
  }

  /**
   * Draws one frame.
   *
   * [poses] holds 12 floats per slot, in native byte order, from the buffer's position to its limit:
   * prefab index + 1 (0 when empty), generation, position xyz, unit quaternion xyzw, and
   * scale xyz (positive). They are drawn as given, without smoothing. The position isn't changed.
   *
   * [camera] is position xyz, look-at target xyz, and vertical field of view in degrees. If a number
   * isn't finite the last view is kept.
   */
  @JvmOverloads
  fun draw(poses: FloatBuffer, camera: FloatArray, frameTimeNanos: Long = System.nanoTime()) {
    val count = poses.remaining()
    if (poseScratch.size < count) poseScratch = FloatArray(maxOf(count, poseScratch.size * 2))
    val start = poses.position()
    poses.get(poseScratch, 0, count)
    // Called on Buffer because FloatBuffer.position(int) doesn't exist on older Android versions.
    (poses as Buffer).position(start)
    draw(poseScratch, count / PrefabPool.STRIDE, camera, frameTimeNanos)
  }

  /** Draws one frame from an array laid out like the buffer above. */
  @JvmOverloads
  fun draw(poses: FloatArray, camera: FloatArray, frameTimeNanos: Long = System.nanoTime()) {
    draw(poses, poses.size / PrefabPool.STRIDE, camera, frameTimeNanos)
  }

  /** Frees everything. The renderer can't be used afterwards. */
  fun dispose() {
    if (disposed) return
    setSurface(null)
    disposed = true
    clearPrefabs()
    resourceLoader.destroy()
    assetLoader.destroy()
    materialProvider.destroyMaterials()
    materialProvider.destroy()
    engine.destroyEntity(sunEntity)
    EntityManager.get().destroy(sunEntity)
    engine.destroyIndirectLight(indirectLight)
    engine.destroyTexture(reflections)
    engine.destroyColorGrading(colorGrading)
    engine.destroyRenderer(renderer)
    engine.destroyView(view)
    engine.destroyScene(scene)
    engine.destroyCameraComponent(cameraEntity)
    EntityManager.get().destroy(cameraEntity)
    engine.destroy()
  }

  private fun checkLive() = check(!disposed) { "PrefabRenderer was disposed" }

  private fun draw(poses: FloatArray, slotCount: Int, camera: FloatArray, frameTimeNanos: Long) {
    checkLive()
    val transforms = engine.transformManager
    transforms.openLocalTransformTransaction()
    try {
      pool.update(poses, slotCount)
    } finally {
      transforms.commitLocalTransformTransaction()
    }
    aimCamera(camera)
    val target = swapChain ?: return
    if (renderer.beginFrame(target, frameTimeNanos)) {
      renderer.render(view)
      renderer.endFrame()
    }
  }

  private fun aimCamera(c: FloatArray) {
    for (i in 0..6) if (!c[i].isFinite()) return
    // Looking straight up or down, "up" on screen is -Z on every platform.
    val vertical = hypot(c[3] - c[0], c[5] - c[2]) < 1e-4f
    camera.lookAt(
      c[0].toDouble(),
      c[1].toDouble(),
      c[2].toDouble(),
      c[3].toDouble(),
      c[4].toDouble(),
      c[5].toDouble(),
      0.0,
      if (vertical) 0.0 else 1.0,
      if (vertical) -1.0 else 0.0,
    )
    camera.setProjection(
      c[6].coerceIn(1f, 170f).toDouble(),
      width.toDouble() / height,
      CAMERA_NEAR,
      CAMERA_FAR,
      Camera.Fov.VERTICAL,
    )
  }

  private fun loadPrefab(index: Int, glb: ByteArray): Prefab {
    checkPrefabGlb(index, glb)
    val buffer = ByteBuffer.allocateDirect(glb.size).order(ByteOrder.nativeOrder())
    buffer.put(glb)
    (buffer as Buffer).rewind()
    val first = arrayOfNulls<FilamentInstance>(1)
    val asset =
      assetLoader.createInstancedAsset(buffer, first)
        ?: throw IllegalArgumentException("Prefab $index: the GLB can't be read")
    if (asset.resourceUris.isNotEmpty()) {
      assetLoader.destroyAsset(asset)
      throw IllegalArgumentException("Prefab $index: external files must be embedded in the GLB")
    }
    // The source data is kept, because gltfio needs it to make more instances later.
    resourceLoader.loadResources(asset)
    return Prefab(asset, first[0])
  }

  /** Uses the instance that came with the asset first, then asks gltfio for more. */
  private fun createInstance(prefab: Prefab): Int {
    val instance =
      prefab.first ?: checkNotNull(assetLoader.createInstance(prefab.asset)) { "Out of memory" }
    prefab.first = null
    instance.animator.updateBoneMatrices()
    val renderableManager = engine.renderableManager
    val entities = instance.entities
    // gltfio gives every instance its own materials, which would stop Filament merging draw calls.
    // Entities are in the same order in every instance.
    if (instance !== prefab.source) {
      val sourceEntities = prefab.source.entities
      for (i in entities.indices) {
        val to = renderableManager.getInstance(entities[i])
        if (to == 0) continue
        val from = renderableManager.getInstance(sourceEntities[i])
        for (p in 0 until renderableManager.getPrimitiveCount(to)) {
          val shared = renderableManager.getMaterialInstanceAt(from, p)
          renderableManager.setMaterialInstanceAt(to, p, shared)
        }
      }
    }
    // Only meshes go in the scene, so lights stored in a model don't add up with every copy.
    val renderables = entities.filter { renderableManager.hasComponent(it) }.toIntArray()
    scene.addEntities(renderables)
    instances.add(Instance(instance.root, renderables))
    return instances.size - 1
  }

  private fun clearPrefabs() {
    for (instance in instances) scene.removeEntities(instance.renderables)
    instances.clear()
    destroy(prefabs)
    prefabs = emptyList()
    pool = PrefabPool(0, host)
  }

  private fun destroy(prefabs: List<Prefab>) {
    resourceLoader.evictResourceData()
    for (prefab in prefabs) assetLoader.destroyAsset(prefab.asset)
  }

  internal companion object {
    /** Same default on web and iOS. */
    private const val DEFAULT_SKY = 0xFF9AD4F5.toInt()

    /** The camera exposure above turns 38,400 lux into 1.0, the unit the web renderer uses. */
    private const val LUX_PER_UNIT = 38_400f
    private const val SUN_LUX = 2f * LUX_PER_UNIT
    private const val AMBIENT_LUX = LUX_PER_UNIT

    /** Measured from the web renderer's sky light: the average, then how much +Y adds. */
    private val IRRADIANCE_SH =
      floatArrayOf(0.43f, 0.43f, 0.43f, 0.24f, 0.24f, 0.24f, 0f, 0f, 0f, 0f, 0f, 0f)

    private const val SHADOW_FAR = 60f
    private const val CAMERA_NEAR = 0.1
    private const val CAMERA_FAR = 500.0

    /** Rejects input that gltfio would draw wrongly without saying so. */
    fun checkPrefabGlb(index: Int, glb: ByteArray) {
      val header = ByteBuffer.wrap(glb).order(ByteOrder.LITTLE_ENDIAN)
      require(glb.size >= 20 && header.getInt(0) == 0x46546C67) { "Prefab $index: not a GLB file" }
      val jsonLength = header.getInt(12)
      require(jsonLength in 0..glb.size - 20) { "Prefab $index: the GLB is cut short" }
      val json = String(glb, 20, jsonLength, Charsets.UTF_8)
      require("\"EXT_mesh_gpu_instancing\"" !in json) {
        "Prefab $index: EXT_mesh_gpu_instancing isn't supported; merge the copies into one mesh"
      }
    }
  }
}
