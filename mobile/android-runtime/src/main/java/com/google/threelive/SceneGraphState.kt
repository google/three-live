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

package com.google.threelive

/** Material texture slot matching `<model-viewer>` / glTF 2.0 `TextureInfo` slots. */
enum class TextureSlot {
  BASE_COLOR,
  METALLIC_ROUGHNESS,
  NORMAL,
  OCCLUSION,
  EMISSIVE,
}

/** glTF 2.0 sampler + `KHR_texture_transform` state (`<model-viewer>` `Sampler` parity). */
data class SamplerState(
  val name: String = "",
  val minFilter: Int = 9987,
  val magFilter: Int = 9729,
  val wrapS: Int = 10497,
  val wrapT: Int = 10497,
  val rotation: Double = 0.0,
  val scaleU: Double = 1.0,
  val scaleV: Double = 1.0,
  val offsetU: Double = 0.0,
  val offsetV: Double = 0.0,
) {
  /** True when any `KHR_texture_transform` field differs from glTF identity. */
  val hasTextureTransform: Boolean
    get() = rotation != 0.0 || scaleU != 1.0 || scaleV != 1.0 || offsetU != 0.0 || offsetV != 0.0

  fun withMinFilter(filter: Int): SamplerState =
    if (filter in VALID_MIN_FILTERS) copy(minFilter = filter) else this

  fun withMagFilter(filter: Int): SamplerState =
    if (filter in VALID_MAG_FILTERS) copy(magFilter = filter) else this

  fun withWrapS(mode: Int): SamplerState =
    if (mode in VALID_WRAP_MODES) copy(wrapS = mode) else this

  fun withWrapT(mode: Int): SamplerState =
    if (mode in VALID_WRAP_MODES) copy(wrapT = mode) else this

  fun withRotation(radians: Double?): SamplerState =
    copy(rotation = if (radians != null && radians.isFinite()) radians else 0.0)

  fun withScale(u: Double?, v: Double?): SamplerState =
    copy(
      scaleU = if (u != null && u.isFinite()) u else 1.0,
      scaleV = if (v != null && v.isFinite()) v else 1.0,
    )

  fun withOffset(u: Double?, v: Double?): SamplerState =
    copy(
      offsetU = if (u != null && u.isFinite()) u else 0.0,
      offsetV = if (v != null && v.isFinite()) v else 0.0,
    )

  companion object {
    val VALID_MIN_FILTERS: Set<Int> = setOf(9728, 9729, 9984, 9985, 9986, 9987)
    val VALID_MAG_FILTERS: Set<Int> = setOf(9728, 9729)
    val VALID_WRAP_MODES: Set<Int> = setOf(33071, 33648, 10497)
  }
}

/** glTF 2.0 image metadata (`<model-viewer>` `Image` parity). */
data class ImageState(
  val name: String = "",
  val uri: String? = null,
  val bufferView: Int? = null,
  val mimeType: String? = null,
) {
  /** `"external"` when backed by a URI (without `bufferView`), otherwise `"embedded"`. */
  val type: String
    get() = if (uri != null && bufferView == null) "external" else "embedded"
}

/** Texture binding pairing a [SamplerState] and [ImageState] (`<model-viewer>` `Texture` parity). */
data class TextureState(
  val name: String = "",
  val sampler: SamplerState = SamplerState(),
  val source: ImageState = ImageState(),
)

/** Per-material texture slot bindings (`TextureInfo` parity). */
class MaterialTextureSlots(initial: Map<TextureSlot, TextureState> = emptyMap()) {
  private val slots = HashMap<TextureSlot, TextureState>(initial)

  fun texture(slot: TextureSlot): TextureState? = slots[slot]

  fun setTexture(slot: TextureSlot, texture: TextureState?) {
    if (texture == null) slots.remove(slot) else slots[slot] = texture
  }

  fun snapshot(): Map<TextureSlot, TextureState> = HashMap(slots)

  fun copy(): MaterialTextureSlots = MaterialTextureSlots(slots)

  companion object {
    private fun intOrNull(v: Any?): Int? {
      val n = (v as? Number)?.toDouble() ?: return null
      if (!n.isFinite()) return null
      val i = n.toInt()
      return if (i.toDouble() == n) i else null
    }

    /** Parses per-material texture, sampler, image, and `KHR_texture_transform` state from glTF JSON. */
    fun parseFromGltf(
      root: Map<String, Any?>,
      maxMaterials: Int = Int.MAX_VALUE,
    ): MutableList<MaterialTextureSlots> {
      val rawMats = MiniJson.asList(root["materials"]) ?: emptyList()
      val rawTexs = MiniJson.asList(root["textures"]) ?: emptyList()
      val rawSmps = MiniJson.asList(root["samplers"]) ?: emptyList()
      val rawImgs = MiniJson.asList(root["images"]) ?: emptyList()

      fun parseSlot(obj: Map<String, Any?>?): TextureState? {
        if (obj == null) return null
        val texIdx = intOrNull(obj["index"]) ?: return null
        if (texIdx !in rawTexs.indices) return null
        val texObj = MiniJson.asMap(rawTexs[texIdx]) ?: return null

        var sampler = SamplerState()
        val smpIdx = intOrNull(texObj["sampler"])
        if (smpIdx != null && smpIdx in rawSmps.indices) {
          val smpObj = MiniJson.asMap(rawSmps[smpIdx])
          if (smpObj != null) {
            sampler = sampler.copy(name = (smpObj["name"] as? String) ?: "")
            intOrNull(smpObj["minFilter"])?.let { sampler = sampler.withMinFilter(it) }
            intOrNull(smpObj["magFilter"])?.let { sampler = sampler.withMagFilter(it) }
            intOrNull(smpObj["wrapS"])?.let { sampler = sampler.withWrapS(it) }
            intOrNull(smpObj["wrapT"])?.let { sampler = sampler.withWrapT(it) }
          }
        }

        val exts = MiniJson.asMap(obj["extensions"])
        val tf = MiniJson.asMap(exts?.get("KHR_texture_transform"))
        if (tf != null) {
          (tf["rotation"] as? Number)?.toDouble()?.let { sampler = sampler.withRotation(it) }
          val sc = MiniJson.asList(tf["scale"])
          if (sc != null && sc.size >= 2) {
            sampler =
              sampler.withScale(
                (sc[0] as? Number)?.toDouble(),
                (sc[1] as? Number)?.toDouble(),
              )
          }
          val off = MiniJson.asList(tf["offset"])
          if (off != null && off.size >= 2) {
            sampler =
              sampler.withOffset(
                (off[0] as? Number)?.toDouble(),
                (off[1] as? Number)?.toDouble(),
              )
          }
        }

        var image = ImageState()
        val imgIdx = intOrNull(texObj["source"])
        if (imgIdx != null && imgIdx in rawImgs.indices) {
          val imgObj = MiniJson.asMap(rawImgs[imgIdx])
          if (imgObj != null) {
            image =
              ImageState(
                name = (imgObj["name"] as? String) ?: "",
                uri = imgObj["uri"] as? String,
                bufferView = intOrNull(imgObj["bufferView"]),
                mimeType = imgObj["mimeType"] as? String,
              )
          }
        }

        return TextureState(
          name = (texObj["name"] as? String) ?: "",
          sampler = sampler,
          source = image,
        )
      }

      val limit = maxOf(0, minOf(rawMats.size, maxMaterials))
      val out = ArrayList<MaterialTextureSlots>(limit)
      for (i in 0 until limit) {
        val raw = rawMats[i]
        val matSlots = MaterialTextureSlots()
        val m = MiniJson.asMap(raw)
        if (m != null) {
          val pbr = MiniJson.asMap(m["pbrMetallicRoughness"])
          if (pbr != null) {
            matSlots.setTexture(TextureSlot.BASE_COLOR, parseSlot(MiniJson.asMap(pbr["baseColorTexture"])))
            matSlots.setTexture(
              TextureSlot.METALLIC_ROUGHNESS,
              parseSlot(MiniJson.asMap(pbr["metallicRoughnessTexture"])),
            )
          }
          matSlots.setTexture(TextureSlot.NORMAL, parseSlot(MiniJson.asMap(m["normalTexture"])))
          matSlots.setTexture(TextureSlot.OCCLUSION, parseSlot(MiniJson.asMap(m["occlusionTexture"])))
          matSlots.setTexture(TextureSlot.EMISSIVE, parseSlot(MiniJson.asMap(m["emissiveTexture"])))
        }
        out.add(matSlots)
      }
      return out
    }
  }
}
