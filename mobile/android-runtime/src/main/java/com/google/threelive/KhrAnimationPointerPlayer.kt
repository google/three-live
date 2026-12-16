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

/**
 * Runtime evaluator for glTF 2.0 `KHR_animation_pointer` channels (visibility, PBR material
 * factors, emissive strength, baseColorTexture UV offset, punctual light intensity/color) and morph
 * target `weights` channels.
 *
 * Matches Web (`khr-animation-pointer.ts`), iOS (`KhrAnimationPointerPlayer.swift`), and Rust
 * (`glb.rs`/`sim.rs`) interpolation semantics (`STEP`, `LINEAR`, `CUBICSPLINE`).
 */
/**
 * [warnings] lists lossy-parse diagnostics (e.g. TL114 morph weight truncation
 * beyond [MAX_MORPH_WEIGHTS] targets) so hosts can surface them.
 */
class KhrAnimationPointerPlayer
internal constructor(val clips: List<Clip>, val warnings: List<String> = emptyList()) {

  enum class Interpolation {
    STEP,
    LINEAR,
    CUBICSPLINE,
  }

  enum class ChannelKind {
    NODE_VISIBILITY,
    MAT_BASE_COLOR,
    MAT_ROUGHNESS,
    MAT_METALLIC,
    MAT_EMISSIVE,
    MAT_EMISSIVE_STRENGTH,
    MAT_BASE_TEX_OFFSET,
    LIGHT_INTENSITY,
    LIGHT_COLOR,
    NODE_MORPH_WEIGHTS,
  }

  class Channel(
    val pointer: String,
    val kind: ChannelKind,
    val targetIndex: Int,
    val components: Int,
    val interpolation: Interpolation,
    val times: FloatArray,
    val values: FloatArray,
  )

  /**
   * A pointer clip. [duration] spans ALL channels of the source glTF animation (TRS / weights
   * included) so pointer tracks hold their last value until the whole clip ends. [animIndex] is
   * the source index in `gltf.animations` (`-1` when unknown).
   */
  class Clip(
    val name: String,
    val duration: Double,
    val channels: List<Channel>,
    val animIndex: Int = -1,
  )

  /** Sink receiving evaluated channel updates during [apply]. */
  interface Sink {
    fun setNodeVisibility(nodeIndex: Int, visible: Boolean) {}

    fun setMaterialBaseColor(materialIndex: Int, rgba: FloatArray) {}

    fun setMaterialRoughness(materialIndex: Int, roughness: Float) {}

    fun setMaterialMetallic(materialIndex: Int, metallic: Float) {}

    fun setMaterialEmissive(materialIndex: Int, rgb: FloatArray) {}

    fun setMaterialEmissiveStrength(materialIndex: Int, strength: Float) {}

    fun setMaterialTextureOffset(materialIndex: Int, u: Float, v: Float) {}

    fun setLightIntensity(lightIndex: Int, intensity: Float) {}

    fun setLightColor(lightIndex: Int, rgb: FloatArray) {}

    fun setNodeMorphWeights(nodeIndex: Int, weights: FloatArray) {}
  }

  val maxDuration: Double = clips.maxOfOrNull { it.duration } ?: 0.0

  private var scratch = FloatArray(16)

  /**
   * glTF animation index applied when [apply] is called without a clip name / index (the clip the
   * host autoplays). `null` falls back to the first parsed pointer clip.
   */
  var defaultAnimIndex: Int? = null

  private fun clipForAnimIndex(ai: Int): Clip? {
    for ((i, c) in clips.withIndex()) {
      if ((if (c.animIndex >= 0) c.animIndex else i) == ai) return c
    }
    return null
  }

  /**
   * Resolves the pointer clip for a glTF animation index ([Int]) or name ([String]). Returns `null`
   * (apply nothing) when that animation has no pointer channels instead of falling back to another
   * animation's tracks.
   */
  fun clipFor(nameOrIndex: Any? = null): Clip? {
    if (clips.isEmpty()) return null
    return when (nameOrIndex) {
      is Int -> clipForAnimIndex(nameOrIndex)
      is String ->
        if (nameOrIndex.isNotEmpty()) {
          clips.firstOrNull { it.name == nameOrIndex }
            ?: nameOrIndex.toIntOrNull()?.takeIf { it >= 0 }?.let { clipForAnimIndex(it) }
        } else {
          defaultClip()
        }
      else -> defaultClip()
    }
  }

  private fun defaultClip(): Clip? {
    val d = defaultAnimIndex
    return if (d != null) clipForAnimIndex(d) else clips.firstOrNull()
  }

  /**
   * Evaluates the selected clip at [timeSec] and emits updates to [sink]. When [loop] is true
   * (default playback), times wrap modulo clip duration; when false (deterministic scrubbing),
   * times clamp to `[0, duration]` so scrubbing to `duration` evaluates the end frame cleanly.
   */
  fun apply(timeSec: Double, sink: Sink, nameOrIndex: Any? = null, loop: Boolean = true): Boolean {
    val clip = clipFor(nameOrIndex) ?: return false
    val t =
      if (clip.duration > 1e-6 && timeSec.isFinite()) {
        if (loop) {
          val m = timeSec % clip.duration
          (if (m < 0.0) m + clip.duration else m).toFloat()
        } else {
          timeSec.coerceIn(0.0, clip.duration).toFloat()
        }
      } else {
        0f
      }
    var changed = false
    for (ch in clip.channels) {
      if (scratch.size < ch.components) {
        scratch = FloatArray(ch.components)
      }
      evaluateChannel(ch, t, scratch)
      when (ch.kind) {
        ChannelKind.NODE_VISIBILITY -> {
          sink.setNodeVisibility(ch.targetIndex, scratch[0] >= 0.5f)
          changed = true
        }
        ChannelKind.MAT_BASE_COLOR -> {
          sink.setMaterialBaseColor(
            ch.targetIndex,
            floatArrayOf(scratch[0], scratch[1], scratch[2], scratch[3].coerceIn(0f, 1f)),
          )
          changed = true
        }
        ChannelKind.MAT_ROUGHNESS -> {
          sink.setMaterialRoughness(ch.targetIndex, scratch[0].coerceIn(0f, 1f))
          changed = true
        }
        ChannelKind.MAT_METALLIC -> {
          sink.setMaterialMetallic(ch.targetIndex, scratch[0].coerceIn(0f, 1f))
          changed = true
        }
        ChannelKind.MAT_EMISSIVE -> {
          sink.setMaterialEmissive(
            ch.targetIndex,
            floatArrayOf(
              scratch[0].coerceAtLeast(0f),
              scratch[1].coerceAtLeast(0f),
              scratch[2].coerceAtLeast(0f),
            ),
          )
          changed = true
        }
        ChannelKind.MAT_EMISSIVE_STRENGTH -> {
          sink.setMaterialEmissiveStrength(ch.targetIndex, scratch[0].coerceAtLeast(0f))
          changed = true
        }
        ChannelKind.MAT_BASE_TEX_OFFSET -> {
          sink.setMaterialTextureOffset(ch.targetIndex, scratch[0], scratch[1])
          changed = true
        }
        ChannelKind.LIGHT_INTENSITY -> {
          sink.setLightIntensity(ch.targetIndex, scratch[0].coerceAtLeast(0f))
          changed = true
        }
        ChannelKind.LIGHT_COLOR -> {
          sink.setLightColor(
            ch.targetIndex,
            floatArrayOf(
              scratch[0].coerceIn(0f, 1f),
              scratch[1].coerceIn(0f, 1f),
              scratch[2].coerceIn(0f, 1f),
            ),
          )
          changed = true
        }
        ChannelKind.NODE_MORPH_WEIGHTS -> {
          sink.setNodeMorphWeights(ch.targetIndex, scratch.copyOf(ch.components))
          changed = true
        }
      }
    }
    return changed
  }

  companion object {
    private const val GLB_MAGIC = 0x46546C67
    private const val CHUNK_JSON = 0x4E4F534A
    private const val CHUNK_BIN = 0x004E4942
    private const val MAX_CHANNELS = 512
    private const val MAX_KEYFRAMES = 16384
    const val MAX_MORPH_WEIGHTS = 16
    private const val MAX_RAW_MORPH_TARGETS = 256

    private fun asInt(v: Any?): Int? {
      val d = MiniJson.asFiniteDouble(v) ?: return null
      if (d != Math.rint(d) || d < Int.MIN_VALUE.toDouble() || d > Int.MAX_VALUE.toDouble()) {
        return null
      }
      return d.toInt()
    }

    /** Evaluates a single [Channel] at [timeSec] into [out] (`out.size >= ch.components`). */
    @JvmStatic
    fun evaluateChannel(ch: Channel, timeSec: Float, out: FloatArray) {
      val n = ch.times.size
      val c = ch.components
      val isCubic = ch.interpolation == Interpolation.CUBICSPLINE
      fun valAt(k: Int, comp: Int): Float = ch.values[(if (isCubic) k * 3 + 1 else k) * c + comp]
      val safeT = if (timeSec.isFinite()) timeSec else 0f
      if (n <= 1 || safeT <= ch.times[0]) {
        for (j in 0 until c) out[j] = valAt(0, j)
        return
      }
      if (safeT >= ch.times[n - 1]) {
        for (j in 0 until c) out[j] = valAt(n - 1, j)
        return
      }
      var lo = 0
      var hi = n - 1
      while (lo + 1 < hi) {
        val mid = (lo + hi) ushr 1
        if (ch.times[mid] <= safeT) lo = mid else hi = mid
      }
      if (ch.interpolation == Interpolation.STEP) {
        for (j in 0 until c) out[j] = valAt(lo, j)
        return
      }
      val dt = ch.times[hi] - ch.times[lo]
      val s = if (dt > 1e-7f) ((safeT - ch.times[lo]) / dt).coerceIn(0f, 1f) else 0f
      if (!isCubic) {
        for (j in 0 until c) {
          val v0 = valAt(lo, j)
          out[j] = v0 + (valAt(hi, j) - v0) * s
        }
        return
      }
      val s2 = s * s
      val s3 = s2 * s
      val h00 = 2f * s3 - 3f * s2 + 1f
      val h10 = s3 - 2f * s2 + s
      val h01 = -2f * s3 + 3f * s2
      val h11 = s3 - s2
      for (j in 0 until c) {
        val v0 = ch.values[(lo * 3 + 1) * c + j]
        val outTan = ch.values[(lo * 3 + 2) * c + j]
        val inTan = ch.values[(hi * 3) * c + j]
        val v1 = ch.values[(hi * 3 + 1) * c + j]
        val v = h00 * v0 + h10 * dt * outTan + h01 * v1 + h11 * dt * inTan
        out[j] = if (v.isFinite()) v else v0
      }
    }

    private fun hasOnTickInteractivity(root: Map<String, Any?>): Boolean {
      val exts = MiniJson.asMap(root["extensions"]) ?: return false
      val inter = MiniJson.asMap(exts["KHR_interactivity"]) ?: return false
      val graphs = MiniJson.asList(inter["graphs"])
      val graph =
        if (graphs != null) {
          // Absent -> graph 0; an invalid index (e.g. -1, 1.5) selects no graph (session parity).
          val gi = inter["graph"]?.let { asInt(it) ?: -1 } ?: 0
          MiniJson.asMap(graphs.getOrNull(gi))
        } else {
          inter
        } ?: return false
      val nodes = MiniJson.asList(graph["nodes"]) ?: return false
      // A graph the session rejects never runs, so it cannot supersede fallback clips.
      if (nodes.size > XRLiveRuntimeSession.MAX_GRAPH_NODES) return false
      if ((MiniJson.asList(graph["variables"])?.size ?: 0) > XRLiveRuntimeSession.MAX_VARIABLES) {
        return false
      }
      val decls = MiniJson.asList(graph["declarations"]) ?: emptyList()
      for (rawNode in nodes) {
        val node = MiniJson.asMap(rawNode) ?: continue
        val directOp = MiniJson.asString(node["op"])
        val op =
          directOp
            ?: asInt(node["declaration"])?.let { di ->
              MiniJson.asString(MiniJson.asMap(decls.getOrNull(di))?.get("op"))
            }
        if (op == "event/onTick") return true
      }
      return false
    }

    /**
     * Parses `KHR_animation_pointer` and morph `weights` channels from a binary `.glb` buffer.
     * When [skipSuperseded] is true, clips marked `extras.supersededByInteractivity` are dropped
     * if the file carries a (loadable) `event/onTick` graph; pass the live session state.
     */
    @JvmStatic
    @JvmOverloads
    fun fromGlb(glb: ByteBuffer, skipSuperseded: Boolean = true): KhrAnimationPointerPlayer? {
      val buf = glb.duplicate().order(ByteOrder.LITTLE_ENDIAN)
      buf.rewind()
      if (buf.remaining() < 20) return null
      if (buf.int != GLB_MAGIC || buf.int != 2) return null
      val totalLen = buf.int
      if (totalLen < 20) return null

      var jsonStr: String? = null
      var binBytes: ByteArray? = null
      while (buf.remaining() >= 8) {
        val chunkLen = buf.int
        val chunkType = buf.int
        if (chunkLen < 0 || chunkLen > buf.remaining()) break
        when (chunkType) {
          CHUNK_JSON -> {
            val bytes = ByteArray(chunkLen)
            buf.get(bytes)
            jsonStr = String(bytes, StandardCharsets.UTF_8).trim()
          }
          CHUNK_BIN -> {
            val bytes = ByteArray(chunkLen)
            buf.get(bytes)
            binBytes = bytes
          }
          else -> buf.position(buf.position() + chunkLen)
        }
      }
      val json = jsonStr ?: return null
      val bin = binBytes ?: return null
      return fromGltf(json, bin, skipSuperseded)
    }

    /** Parses `KHR_animation_pointer` and morph `weights` channels from glTF JSON + BIN bytes. */
    @JvmStatic
    @JvmOverloads
    fun fromGltf(
      gltfJson: String,
      bin: ByteArray,
      skipSuperseded: Boolean = true,
    ): KhrAnimationPointerPlayer? {
      val root = MiniJson.parseObjectOrNull(gltfJson) ?: return null
      val anims = MiniJson.asList(root["animations"]) ?: return null
      if (anims.isEmpty()) return null
      val hasOnTick = skipSuperseded && hasOnTickInteractivity(root)
      val accessors = MiniJson.asList(root["accessors"]) ?: return null
      val bufferViews = MiniJson.asList(root["bufferViews"]) ?: return null
      val nodes = MiniJson.asList(root["nodes"]) ?: emptyList()
      val meshes = MiniJson.asList(root["meshes"]) ?: emptyList()
      val binBuf = ByteBuffer.wrap(bin).order(ByteOrder.LITTLE_ENDIAN)

      val clips = ArrayList<Clip>()
      val warnings = ArrayList<String>()
      var totalChannels = 0
      for ((ai, rawAnim) in anims.withIndex()) {
        val anim = MiniJson.asMap(rawAnim) ?: continue
        if (hasOnTick && MiniJson.asMap(anim["extras"])?.get("supersededByInteractivity") == true) {
          continue
        }
        val rawChannels = MiniJson.asList(anim["channels"]) ?: continue
        val rawSamplers = MiniJson.asList(anim["samplers"]) ?: continue
        val channels = ArrayList<Channel>()
        var duration = 0.0
        for (rawCh in rawChannels) {
          val ch = MiniJson.asMap(rawCh) ?: continue
          val sampIdx = asInt(ch["sampler"]) ?: continue
          val samp = MiniJson.asMap(rawSamplers.getOrNull(sampIdx)) ?: continue
          val inIdx = asInt(samp["input"]) ?: continue
          val outIdx = asInt(samp["output"]) ?: continue
          val target = MiniJson.asMap(ch["target"]) ?: continue
          val path = MiniJson.asString(target["path"]) ?: continue
          // Every channel (TRS included) extends the clip so pointer tracks don't wrap early.
          val endT = samplerEndTime(accessors, bufferViews, binBuf, inIdx)
          if (endT > duration) duration = endT
          if (totalChannels >= MAX_CHANNELS) continue

          val kind: ChannelKind
          val targetIndex: Int
          val comps: Int
          val rawWeightsStride: Int
          val expectedOutAccComps: Int
          val pointerStr: String

          if (path == "pointer") {
            val ext = MiniJson.asMap(MiniJson.asMap(target["extensions"])?.get("KHR_animation_pointer"))
            val ptr = MiniJson.asString(ext?.get("pointer")) ?: continue
            val parsed = parsePointer(ptr) ?: continue
            kind = parsed.first
            targetIndex = parsed.second
            comps = parsed.third
            rawWeightsStride = comps
            expectedOutAccComps = comps
            pointerStr = ptr
          } else if (path == "weights") {
            val nIdx = asInt(target["node"]) ?: continue
            val nodeMap = MiniJson.asMap(nodes.getOrNull(nIdx)) ?: continue
            val mIdx = asInt(nodeMap["mesh"]) ?: continue
            val meshMap = MiniJson.asMap(meshes.getOrNull(mIdx)) ?: continue
            val prims = MiniJson.asList(meshMap["primitives"]) ?: continue
            val p0 = MiniJson.asMap(prims.firstOrNull()) ?: continue
            val rawTargetCount = MiniJson.asList(p0["targets"])?.size ?: 0
            if (rawTargetCount <= 0 || rawTargetCount > MAX_RAW_MORPH_TARGETS) continue
            kind = ChannelKind.NODE_MORPH_WEIGHTS
            targetIndex = nIdx
            if (rawTargetCount > MAX_MORPH_WEIGHTS) {
              val msg =
                "TL114: node $nIdx has $rawTargetCount morph targets; only the first " +
                  "$MAX_MORPH_WEIGHTS animated weights are applied"
              if (!warnings.contains(msg)) warnings.add(msg)
            }
            comps = rawTargetCount.coerceAtMost(MAX_MORPH_WEIGHTS)
            rawWeightsStride = rawTargetCount
            expectedOutAccComps = 1
            pointerStr = "/nodes/$nIdx/weights"
          } else {
            continue
          }

          val times = readFloatAccessor(accessors, bufferViews, binBuf, inIdx, expectedComps = 1, maxElements = MAX_KEYFRAMES)
            ?: continue
          if (times.isEmpty() || !isMonotonic(times)) continue
          val interp =
            when (MiniJson.asString(samp["interpolation"])) {
              "STEP" -> Interpolation.STEP
              "CUBICSPLINE" -> Interpolation.CUBICSPLINE
              else -> Interpolation.LINEAR
            }
          val cubicMul = if (interp == Interpolation.CUBICSPLINE) 3L else 1L
          val maxOutElemsLong = times.size.toLong() * rawWeightsStride.toLong() * cubicMul
          if (maxOutElemsLong <= 0L || maxOutElemsLong > MAX_KEYFRAMES.toLong() * MAX_RAW_MORPH_TARGETS.toLong() * 3L) {
            continue
          }
          val rawValues =
            readFloatAccessor(
              accessors,
              bufferViews,
              binBuf,
              outIdx,
              expectedComps = expectedOutAccComps,
              maxElements = maxOutElemsLong.toInt().coerceAtLeast(MAX_KEYFRAMES * 4),
            ) ?: continue
          if (rawValues.size.toLong() < maxOutElemsLong) continue
          val values =
            if (kind == ChannelKind.NODE_MORPH_WEIGHTS && rawWeightsStride > comps) {
              val frames = times.size * cubicMul.toInt()
              val packed = FloatArray(frames * comps)
              for (f in 0 until frames) {
                val srcBase = f * rawWeightsStride
                val dstBase = f * comps
                for (k in 0 until comps) packed[dstBase + k] = rawValues[srcBase + k]
              }
              packed
            } else {
              rawValues
            }
          val lastT = times[times.size - 1].toDouble()
          if (lastT.isFinite() && lastT > duration) duration = lastT
          channels.add(Channel(pointerStr, kind, targetIndex, comps, interp, times, values))
          totalChannels++
        }
        if (channels.isNotEmpty()) {
          // Matches renderer / GLTFLoader default clip naming (`animation_<index>`).
          val name = MiniJson.asString(anim["name"])?.takeIf { it.isNotEmpty() } ?: "animation_$ai"
          clips.add(Clip(name, duration, channels, ai))
        }
      }
      return if (clips.isEmpty()) null else KhrAnimationPointerPlayer(clips, warnings)
    }

    /** End time of a sampler input accessor (`max[0]`, else its last keyframe). */
    private fun samplerEndTime(
      accessors: List<Any?>,
      bufferViews: List<Any?>,
      bin: ByteBuffer,
      inIdx: Int,
    ): Double {
      val acc = MiniJson.asMap(accessors.getOrNull(inIdx)) ?: return 0.0
      val mx = MiniJson.asFiniteDouble(MiniJson.asList(acc["max"])?.firstOrNull())
      if (mx != null) return Math.max(0.0, mx)
      val times =
        readFloatAccessor(accessors, bufferViews, bin, inIdx, expectedComps = 1, maxElements = MAX_KEYFRAMES)
          ?: return 0.0
      val last = times.lastOrNull()?.toDouble() ?: return 0.0
      return if (last.isFinite()) Math.max(0.0, last) else 0.0
    }

    private fun isMonotonic(times: FloatArray): Boolean {
      var prev = Float.NEGATIVE_INFINITY
      for (t in times) {
        if (!t.isFinite() || t < prev) return false
        prev = t
      }
      return true
    }

    private fun parsePointer(ptr: String): Triple<ChannelKind, Int, Int>? {
      val segs = XRLiveRuntimeSession.parseSafePointer(ptr) ?: return null
      if (segs.size == 5 &&
        segs[0] == "nodes" &&
        segs[2] == "extensions" &&
        segs[3] == "KHR_node_visibility" &&
        segs[4] == "visible"
      ) {
        val idx = segs[1].toIntOrNull() ?: return null
        return if (idx >= 0) Triple(ChannelKind.NODE_VISIBILITY, idx, 1) else null
      }
      if (segs.size >= 3 && segs[0] == "materials") {
        val idx = segs[1].toIntOrNull() ?: return null
        if (idx < 0) return null
        val rest = segs.drop(2).joinToString("/")
        return when (rest) {
          "pbrMetallicRoughness/baseColorFactor" -> Triple(ChannelKind.MAT_BASE_COLOR, idx, 4)
          "pbrMetallicRoughness/roughnessFactor" -> Triple(ChannelKind.MAT_ROUGHNESS, idx, 1)
          "pbrMetallicRoughness/metallicFactor" -> Triple(ChannelKind.MAT_METALLIC, idx, 1)
          "emissiveFactor" -> Triple(ChannelKind.MAT_EMISSIVE, idx, 3)
          "extensions/KHR_materials_emissive_strength/emissiveStrength" ->
            Triple(ChannelKind.MAT_EMISSIVE_STRENGTH, idx, 1)
          "pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/offset" ->
            Triple(ChannelKind.MAT_BASE_TEX_OFFSET, idx, 2)
          else -> null
        }
      }
      if (segs.size == 5 &&
        segs[0] == "extensions" &&
        segs[1] == "KHR_lights_punctual" &&
        segs[2] == "lights"
      ) {
        val idx = segs[3].toIntOrNull() ?: return null
        if (idx < 0) return null
        return when (segs[4]) {
          "intensity" -> Triple(ChannelKind.LIGHT_INTENSITY, idx, 1)
          "color" -> Triple(ChannelKind.LIGHT_COLOR, idx, 3)
          else -> null
        }
      }
      return null
    }

    private fun readFloatAccessor(
      accessors: List<Any?>,
      bufferViews: List<Any?>,
      bin: ByteBuffer,
      accIdx: Int,
      expectedComps: Int,
      maxElements: Int,
    ): FloatArray? {
      val acc = MiniJson.asMap(accessors.getOrNull(accIdx)) ?: return null
      val bvIdx = asInt(acc["bufferView"]) ?: return null
      val bv = MiniJson.asMap(bufferViews.getOrNull(bvIdx)) ?: return null
      val bufIdx = asInt(bv["buffer"]) ?: 0
      if (bufIdx != 0) return null
      val count = asInt(acc["count"]) ?: return null
      if (count <= 0) return null
      val comps =
        when (MiniJson.asString(acc["type"])) {
          "SCALAR" -> 1
          "VEC2" -> 2
          "VEC3" -> 3
          "VEC4" -> 4
          else -> return null
        }
      if (comps != expectedComps) return null
      val totalFloats = count.toLong() * comps.toLong()
      if (totalFloats <= 0L || totalFloats > maxElements.toLong()) return null
      val ct = asInt(acc["componentType"]) ?: return null
      val bpe =
        when (ct) {
          5126 -> 4
          5122, 5123 -> 2
          5120, 5121 -> 1
          else -> return null
        }
      val elemBytes = (comps * bpe).toLong()
      val bvOff = (asInt(bv["byteOffset"]) ?: 0).toLong()
      val bvLen = (asInt(bv["byteLength"]) ?: return null).toLong()
      val accOff = (asInt(acc["byteOffset"]) ?: 0).toLong()
      if (bvOff < 0L || bvLen <= 0L || accOff < 0L) return null
      val rawStride = if (bv.containsKey("byteStride")) asInt(bv["byteStride"]) ?: return null else (comps * bpe)
      val stride = rawStride.toLong()
      if (stride < elemBytes) return null
      val binLimit = bin.limit().toLong()
      val bvEnd = bvOff + bvLen
      if (bvEnd > binLimit) return null
      val relEnd = accOff + (count.toLong() - 1L) * stride + elemBytes
      if (relEnd > bvLen) return null
      val base = bvOff + accOff
      if (base + (count.toLong() - 1L) * stride + elemBytes > binLimit) return null

      val norm = acc["normalized"] == true
      val out = FloatArray(totalFloats.toInt())
      for (i in 0 until count) {
        val row = (base + i.toLong() * stride).toInt()
        for (c in 0 until comps) {
          val off = row + c * bpe
          val v =
            when (ct) {
              5126 -> bin.getFloat(off)
              5121 -> {
                val u = bin.get(off).toInt() and 0xFF
                if (norm) u / 255f else u.toFloat()
              }
              5120 -> {
                val s = bin.get(off).toInt()
                if (norm) (s / 127f).coerceAtLeast(-1f) else s.toFloat()
              }
              5123 -> {
                val u = bin.getShort(off).toInt() and 0xFFFF
                if (norm) u / 65535f else u.toFloat()
              }
              5122 -> {
                val s = bin.getShort(off).toInt()
                if (norm) (s / 32767f).coerceAtLeast(-1f) else s.toFloat()
              }
              else -> 0f
            }
          out[i * comps + c] = if (v.isFinite()) v else 0f
        }
      }
      return out
    }
  }
}
