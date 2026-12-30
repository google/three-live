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

import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import com.google.android.filament.Camera
import com.google.android.filament.Engine
import com.google.android.filament.EntityManager
import com.google.android.filament.IndexBuffer
import com.google.android.filament.Material
import com.google.android.filament.MaterialInstance
import com.google.android.filament.RenderableManager
import com.google.android.filament.Scene
import com.google.android.filament.Stream
import com.google.android.filament.Texture
import com.google.android.filament.TextureSampler
import com.google.android.filament.VertexBuffer
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer

/**
 * AR tracking for [ThreeLiveFilamentRenderer.startAr]. The renderer stays free of any AR
 * dependency; the optional `three-live-arcore` module implements this with ARCore.
 */
interface FilamentArTracker {
  /**
   * Called at the start of every frame. Moves [camera] to the phone's pose, and writes the model's
   * world matrix (column-major, 16 values) to [outModelMatrix].
   *
   * @return `false` while there is nowhere to show the model yet.
   */
  fun onArFrame(camera: Camera, near: Double, far: Double, outModelMatrix: FloatArray): Boolean

  /** Returns `true` to keep a touch from reaching the scene. */
  fun onArTouch(event: MotionEvent): Boolean

  /** The viewport changed size. */
  fun onArViewport(width: Int, height: Int) {}
}

/** Draws the live camera image behind the scene from `HardwareBuffer` frames (API 26+). */
class FilamentArBackground
internal constructor(private val engine: Engine, private val scene: Scene, payload: ByteBuffer) {
  private val material: Material =
    Material.Builder().payload(payload, payload.remaining()).build(engine)
  private val instance: MaterialInstance = material.createInstance()
  private val vertices: VertexBuffer
  private val indices: IndexBuffer
  private val entity = EntityManager.get().create()
  private val mainHandler = Handler(Looper.getMainLooper())
  private var stream: Stream? = null
  private var texture: Texture? = null
  private var visible = false

  init {
    vertices =
      VertexBuffer.Builder()
        .vertexCount(3)
        .bufferCount(2)
        .attribute(
          VertexBuffer.VertexAttribute.POSITION,
          0,
          VertexBuffer.AttributeType.FLOAT2,
        )
        .attribute(VertexBuffer.VertexAttribute.UV0, 1, VertexBuffer.AttributeType.FLOAT2)
        .build(engine)
    vertices.setBufferAt(engine, 0, direct(TRIANGLE_NDC))
    indices =
      IndexBuffer.Builder()
        .indexCount(3)
        .bufferType(IndexBuffer.Builder.IndexType.USHORT)
        .build(engine)
    val idx = ByteBuffer.allocateDirect(6).order(ByteOrder.nativeOrder()).asShortBuffer()
    idx.put(shortArrayOf(0, 1, 2)).rewind()
    indices.setBuffer(engine, idx)
    RenderableManager.Builder(1)
      .geometry(0, RenderableManager.PrimitiveType.TRIANGLES, vertices, indices)
      .material(0, instance)
      .culling(false)
      .castShadows(false)
      .receiveShadows(false)
      .priority(0)
      .build(engine, entity)
  }

  /** Texture coordinates for the three [TRIANGLE_NDC] corners, in the camera image. */
  fun setTextureCoordinates(uvs: FloatArray) {
    vertices.setBufferAt(engine, 1, direct(uvs))
  }

  /** Shows a camera frame. [onReleased] runs on the main thread once the GPU is done with it. */
  fun setImage(hardwareBuffer: Any, width: Int, height: Int, onReleased: () -> Unit) {
    val s =
      stream
        ?: Stream.Builder().width(width).height(height).build(engine).also { created ->
          stream = created
          texture =
            Texture.Builder()
              .sampler(Texture.Sampler.SAMPLER_EXTERNAL)
              .format(Texture.InternalFormat.RGB8)
              .build(engine)
              .also { t ->
                t.setExternalStream(engine, created)
                instance.setParameter(
                  "cameraImage",
                  t,
                  TextureSampler(
                    TextureSampler.MinFilter.LINEAR,
                    TextureSampler.MagFilter.LINEAR,
                    TextureSampler.WrapMode.CLAMP_TO_EDGE,
                  ),
                )
              }
        }
    s.setAcquiredImage(hardwareBuffer, mainHandler, Runnable(onReleased))
    if (!visible) {
      visible = true
      scene.addEntity(entity)
    }
  }

  internal fun destroy() {
    scene.removeEntity(entity)
    engine.renderableManager.destroy(entity)
    EntityManager.get().destroy(entity)
    engine.destroyMaterialInstance(instance)
    engine.destroyMaterial(material)
    texture?.let { engine.destroyTexture(it) }
    stream?.let { engine.destroyStream(it) }
    engine.destroyVertexBuffer(vertices)
    engine.destroyIndexBuffer(indices)
  }

  private fun direct(values: FloatArray): FloatBuffer =
    ByteBuffer.allocateDirect(values.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply {
      put(values)
      rewind()
    }

  companion object {
    /** One triangle covering the screen, as x, y pairs in normalized device coordinates. */
    val TRIANGLE_NDC = floatArrayOf(-1f, -1f, 3f, -1f, -1f, 3f)
    internal const val ASSET = "materials/ar_background.filamat"
  }
}
