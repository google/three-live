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
  CLEARCOAT,
  CLEARCOAT_ROUGHNESS,
  CLEARCOAT_NORMAL,
  SHEEN_COLOR,
  SHEEN_ROUGHNESS,
  TRANSMISSION,
  THICKNESS,
  SPECULAR,
  SPECULAR_COLOR,
  IRIDESCENCE,
  IRIDESCENCE_THICKNESS,
  ANISOTROPY,
  LIGHT_MAP,
}

/**
 * Semantic role for a baked `MOZ_lightmap` during continuous solar scrubbing.
 * Mirrors `LightMapRole` in `constants.ts`, `compiler/src/scene.rs`, and `XRSceneGraph.swift`.
 */
enum class LightMapRole(val wireName: String) {
  COMBINED("combined"),
  SKY_AMBIENT("sky-ambient"),
  ELECTRIC("electric");

  companion object {
    /** Strictly parses `extras.xr.lightMapRole` (`"sky-ambient" | "electric" | "combined"`). */
    fun tryParse(raw: String?): LightMapRole? {
      if (raw == null) return null
      val low = raw.trim().lowercase(java.util.Locale.ROOT)
      val sb = StringBuilder()
      var prevDash = false
      for (ch in low) {
        if (ch.isWhitespace() || ch == '_' || ch == '-') {
          if (!prevDash && sb.isNotEmpty()) {
            sb.append('-')
            prevDash = true
          }
        } else {
          sb.append(ch)
          prevDash = false
        }
      }
      if (sb.endsWith('-')) sb.deleteCharAt(sb.length - 1)
      return when (sb.toString()) {
        "sky-ambient", "skyambient" -> SKY_AMBIENT
        "electric" -> ELECTRIC
        "combined" -> COMBINED
        else -> null
      }
    }

    /** Parses `extras.xr.lightMapRole`, defaulting to [COMBINED]. */
    fun parse(raw: String?): LightMapRole = tryParse(raw) ?: COMBINED
  }
}

/** Resolved `MOZ_lightmap` or `extras.xr.lightMapMoods[mood]` texture binding. */
data class LightMapMoodEntry(
  val texture: TextureState,
  val texCoord: Int = 1,
  val intensity: Double = 1.0,
  val role: LightMapRole = LightMapRole.COMBINED,
)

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
  val maxAnisotropy: Int = RenderScalePolicy.DEFAULT_TEXTURE_ANISOTROPY,
) {
  /** True when any `KHR_texture_transform` field differs from glTF identity. */
  val hasTextureTransform: Boolean
    get() = rotation != 0.0 || scaleU != 1.0 || scaleV != 1.0 || offsetU != 0.0 || offsetV != 0.0

  /** Returns a copy with [maxAnisotropy] clamped to `[1, 16]` (ignores `<= 0`). */
  fun withMaxAnisotropy(value: Int): SamplerState =
    if (value > 0) copy(maxAnisotropy = RenderScalePolicy.clampTextureAnisotropy(value)) else this

  /** Effective anisotropy (`1` for nearest / non-mipmapped samplers, else clamped to `[1, deviceMax]`). */
  fun effectiveAnisotropy(deviceMax: Int = RenderScalePolicy.MAX_TEXTURE_ANISOTROPY): Int =
    if (RenderScalePolicy.isAnisotropyEligibleSampler(minFilter, magFilter)) {
      RenderScalePolicy.effectiveTextureAnisotropy(maxAnisotropy, deviceMax)
    } else {
      1
    }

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

/** Texture binding pairing a [SamplerState], [ImageState], and glTF UV set (`texCoord`). */
data class TextureState(
  val name: String = "",
  val sampler: SamplerState = SamplerState(),
  val source: ImageState = ImageState(),
  val texCoord: Int = 0,
)

/** Per-material texture slot bindings (`TextureInfo` + `MOZ_lightmap` parity). */
class MaterialTextureSlots(
  initial: Map<TextureSlot, TextureState> = emptyMap(),
  /** Validated deferred procedural preset recipe (`extras.xr.material.deferred == true`), if any. */
  var deferredProceduralRecipe: DeferredProceduralRecipe? = null,
) {
  private val slots = HashMap<TextureSlot, TextureState>(initial)
  private val _lightMapMoods = LinkedHashMap<String, LightMapMoodEntry>()

  var lightMapIntensity: Double = 1.0
  var lightMapTexCoord: Int = 1
  var lightMapRole: LightMapRole = LightMapRole.COMBINED
  /** Optional additive electric lightmap (`extras.xr.lightMapElectric`), modulated with [LightMapRole.ELECTRIC]. */
  var lightMapElectric: LightMapMoodEntry? = null
  val lightMapMoods: Map<String, LightMapMoodEntry>
    get() = LinkedHashMap(_lightMapMoods)

  private fun isSafeMoodKey(key: String): Boolean =
    key.isNotEmpty() && key != "__proto__" && key != "constructor" && key != "prototype"

  private fun sanitizeMoodEntry(entry: LightMapMoodEntry): LightMapMoodEntry =
    LightMapMoodEntry(
      texture = entry.texture,
      texCoord = maxOf(0, entry.texCoord),
      intensity = if (entry.intensity.isFinite()) maxOf(0.0, entry.intensity) else 1.0,
      role = if (entry.role != LightMapRole.COMBINED) entry.role else lightMapRole,
    )

  fun putLightMapMood(mood: String, entry: LightMapMoodEntry) {
    if (isSafeMoodKey(mood)) _lightMapMoods[mood] = sanitizeMoodEntry(entry)
  }

  private fun lookupLightMapMood(key: String): LightMapMoodEntry? {
    if (!isSafeMoodKey(key)) return null
    _lightMapMoods[key]?.let { return sanitizeMoodEntry(it) }
    val lower = key.lowercase(java.util.Locale.ROOT)
    return _lightMapMoods.keys
      .sorted()
      .firstOrNull { it.lowercase(java.util.Locale.ROOT) == lower }
      ?.let { hit -> _lightMapMoods[hit]?.let { sanitizeMoodEntry(it) } }
  }

  /**
   * Resolves the active lightmap entry for `mood`, falling back to base `MOZ_lightmap`
   * when `mood` is null, empty, `"off"`, `"none"`, `"false"`, or unlisted.
   */
  fun activeLightMap(mood: String? = null): LightMapMoodEntry? {
    val key = mood?.trim().orEmpty()
    val lower = key.lowercase(java.util.Locale.ROOT)
    if (key.isNotEmpty() && lower != "off" && lower != "none" && lower != "false") {
      lookupLightMapMood(key)?.let { return it }
    }
    val base = slots[TextureSlot.LIGHT_MAP] ?: return null
    val safeInt = if (lightMapIntensity.isFinite()) maxOf(0.0, lightMapIntensity) else 1.0
    return LightMapMoodEntry(
      texture = base,
      texCoord = maxOf(0, lightMapTexCoord),
      intensity = safeInt,
      role = lightMapRole,
    )
  }

  /**
   * Resolves the active lightmap entry modulated by a continuous [DaylightState]
   * (`sky-ambient` / `electric` / `combined` + `lightMapIntensityScale`).
   * When [daylight] is present and [mood] is null, empty, or a numeric hour (not `"off"`/`"none"`/
   * `"false"` or an explicit named mood), selects the first matching solar phase candidate from
   * [DaylightController.inferSolarLightMapMoods].
   * Returns the unscaled active entry when [daylight] is `null`.
   */
  fun effectiveLightMap(
    mood: String? = null,
    daylight: DaylightState? = null,
    lampsMode: DaylightLampsMode = DaylightLampsMode.AUTO,
  ): LightMapMoodEntry? {
    val key = mood?.trim().orEmpty()
    val lower = key.lowercase(java.util.Locale.ROOT)
    val isExplicitOff = lower == "off" || lower == "none" || lower == "false"
    val isNumeric = key.isNotEmpty() && key.toDoubleOrNull()?.isFinite() == true
    val inferred =
      if (daylight != null && !isExplicitOff && (key.isEmpty() || isNumeric)) {
        DaylightController.inferSolarLightMapMoods(daylight.elevationDeg, daylight.hour)
          .firstNotNullOfOrNull { lookupLightMapMood(it) }
      } else {
        null
      }
    val entry = inferred ?: activeLightMap(mood) ?: return null
    if (daylight == null) return entry
    val scaled =
      DaylightController.computeEffectiveLightmapIntensity(
        baseIntensity = entry.intensity,
        role = entry.role,
        skyAmbientFactor = daylight.skyAmbientFactor.toDouble(),
        autoLampFactor = daylight.autoLampFactor.toDouble(),
        daylightLampsMode = lampsMode,
        moodScale = daylight.lightMapIntensityScale.toDouble(),
      )
    return entry.copy(intensity = scaled)
  }

  /**
   * Resolves the optional additive `extras.xr.lightMapElectric` entry modulated with
   * [LightMapRole.ELECTRIC] under a continuous [DaylightState].
   * Returns the unscaled entry (sanitized, role = [LightMapRole.ELECTRIC]) when [daylight] is `null`.
   */
  fun effectiveElectricLightMap(
    daylight: DaylightState? = null,
    lampsMode: DaylightLampsMode = DaylightLampsMode.AUTO,
  ): LightMapMoodEntry? {
    val raw = lightMapElectric ?: return null
    val entry =
      LightMapMoodEntry(
        texture = raw.texture,
        texCoord = maxOf(0, raw.texCoord),
        intensity = if (raw.intensity.isFinite()) maxOf(0.0, raw.intensity) else 1.0,
        role = LightMapRole.ELECTRIC,
      )
    if (daylight == null) return entry
    val scaled =
      DaylightController.computeEffectiveLightmapIntensity(
        baseIntensity = entry.intensity,
        role = LightMapRole.ELECTRIC,
        skyAmbientFactor = daylight.skyAmbientFactor.toDouble(),
        autoLampFactor = daylight.autoLampFactor.toDouble(),
        daylightLampsMode = lampsMode,
        moodScale = daylight.lightMapIntensityScale.toDouble(),
      )
    return entry.copy(intensity = scaled)
  }

  fun texture(slot: TextureSlot): TextureState? = slots[slot]

  fun setTexture(slot: TextureSlot, texture: TextureState?) {
    if (texture == null) slots.remove(slot) else slots[slot] = texture
  }

  fun snapshot(): Map<TextureSlot, TextureState> = HashMap(slots)

  fun copy(): MaterialTextureSlots {
    val dup = MaterialTextureSlots(slots, deferredProceduralRecipe)
    dup.lightMapIntensity = lightMapIntensity
    dup.lightMapTexCoord = lightMapTexCoord
    dup.lightMapRole = lightMapRole
    dup.lightMapElectric = lightMapElectric
    dup._lightMapMoods.putAll(_lightMapMoods)
    return dup
  }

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

      fun parseSlot(obj: Map<String, Any?>?, defaultTexCoord: Int = 0): TextureState? {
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
        val xtTc = intOrNull(tf?.get("texCoord"))?.takeIf { it >= 0 }
        val baseTc = intOrNull(obj["texCoord"])?.takeIf { it >= 0 }
        val slotTexCoord = xtTc ?: baseTc ?: defaultTexCoord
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
        val texExts = MiniJson.asMap(texObj["extensions"])
        val extImgIdx =
          intOrNull(MiniJson.asMap(texExts?.get("EXT_texture_webp"))?.get("source"))
            ?: intOrNull(MiniJson.asMap(texExts?.get("KHR_texture_basisu"))?.get("source"))
        val imgIdx =
          extImgIdx?.takeIf { it in rawImgs.indices } ?: intOrNull(texObj["source"])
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
          texCoord = slotTexCoord,
        )
      }

      val matsWithTexCoord1 = HashSet<Int>()
      for (rawMesh in MiniJson.asList(root["meshes"]) ?: emptyList()) {
        val meshObj = MiniJson.asMap(rawMesh) ?: continue
        for (rawPrim in MiniJson.asList(meshObj["primitives"]) ?: emptyList()) {
          val primObj = MiniJson.asMap(rawPrim) ?: continue
          val attrs = MiniJson.asMap(primObj["attributes"]) ?: continue
          if (attrs["TEXCOORD_1"] != null) {
            val mi = intOrNull(primObj["material"])
            if (mi != null && mi >= 0) matsWithTexCoord1.add(mi)
          }
        }
      }

      val limit = maxOf(0, minOf(rawMats.size, maxMaterials))
      val out = ArrayList<MaterialTextureSlots>(limit)
      for (i in 0 until limit) {
        val raw = rawMats[i]
        val matSlots = MaterialTextureSlots()
        val defaultLmTc = if (matsWithTexCoord1.contains(i)) 1 else 0
        matSlots.lightMapTexCoord = defaultLmTc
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
          val exts = MiniJson.asMap(m["extensions"])
          if (exts != null) {
            MiniJson.asMap(exts["KHR_materials_clearcoat"])?.let { cc ->
              matSlots.setTexture(TextureSlot.CLEARCOAT, parseSlot(MiniJson.asMap(cc["clearcoatTexture"])))
              matSlots.setTexture(
                TextureSlot.CLEARCOAT_ROUGHNESS,
                parseSlot(MiniJson.asMap(cc["clearcoatRoughnessTexture"])),
              )
              matSlots.setTexture(
                TextureSlot.CLEARCOAT_NORMAL,
                parseSlot(MiniJson.asMap(cc["clearcoatNormalTexture"])),
              )
            }
            MiniJson.asMap(exts["KHR_materials_sheen"])?.let { sh ->
              matSlots.setTexture(TextureSlot.SHEEN_COLOR, parseSlot(MiniJson.asMap(sh["sheenColorTexture"])))
              matSlots.setTexture(
                TextureSlot.SHEEN_ROUGHNESS,
                parseSlot(MiniJson.asMap(sh["sheenRoughnessTexture"])),
              )
            }
            MiniJson.asMap(exts["KHR_materials_transmission"])?.let { tr ->
              matSlots.setTexture(
                TextureSlot.TRANSMISSION,
                parseSlot(MiniJson.asMap(tr["transmissionTexture"])),
              )
            }
            MiniJson.asMap(exts["KHR_materials_volume"])?.let { vol ->
              matSlots.setTexture(TextureSlot.THICKNESS, parseSlot(MiniJson.asMap(vol["thicknessTexture"])))
            }
            MiniJson.asMap(exts["KHR_materials_specular"])?.let { sp ->
              matSlots.setTexture(TextureSlot.SPECULAR, parseSlot(MiniJson.asMap(sp["specularTexture"])))
              matSlots.setTexture(
                TextureSlot.SPECULAR_COLOR,
                parseSlot(MiniJson.asMap(sp["specularColorTexture"])),
              )
            }
            MiniJson.asMap(exts["KHR_materials_iridescence"])?.let { ir ->
              matSlots.setTexture(
                TextureSlot.IRIDESCENCE,
                parseSlot(MiniJson.asMap(ir["iridescenceTexture"])),
              )
              matSlots.setTexture(
                TextureSlot.IRIDESCENCE_THICKNESS,
                parseSlot(MiniJson.asMap(ir["iridescenceThicknessTexture"])),
              )
            }
            MiniJson.asMap(exts["KHR_materials_anisotropy"])?.let { an ->
              matSlots.setTexture(
                TextureSlot.ANISOTROPY,
                parseSlot(MiniJson.asMap(an["anisotropyTexture"])),
              )
            }
            MiniJson.asMap(exts["MOZ_lightmap"])?.let { lm ->
              val lmTex = parseSlot(lm, defaultTexCoord = defaultLmTc)
              if (lmTex != null) {
                matSlots.setTexture(TextureSlot.LIGHT_MAP, lmTex)
                matSlots.lightMapTexCoord = lmTex.texCoord
                val rawInt = (lm["intensity"] as? Number)?.toDouble()
                matSlots.lightMapIntensity =
                  if (rawInt != null && rawInt.isFinite()) maxOf(0.0, rawInt) else 1.0
              }
            }
          }
          val extras = MiniJson.asMap(m["extras"])
          val xr = MiniJson.asMap(extras?.get("xr"))
          matSlots.lightMapRole =
            LightMapRole.parse((xr?.get("lightMapRole") ?: xr?.get("light_map_role")) as? String)
          val moodsObj = MiniJson.asMap(xr?.get("lightMapMoods"))
          if (moodsObj != null) {
            var count = 0
            for (moodName in moodsObj.keys.sorted()) {
              if (
                count >= 16 ||
                  moodName.isEmpty() ||
                  moodName == "__proto__" ||
                  moodName == "constructor" ||
                  moodName == "prototype"
              ) {
                continue
              }
              val mDef = MiniJson.asMap(moodsObj[moodName]) ?: continue
              val mTex = parseSlot(mDef, defaultTexCoord = defaultLmTc) ?: continue
              val tc = mTex.texCoord
              val rawInt = (mDef["intensity"] as? Number)?.toDouble()
              val intensity =
                if (rawInt != null && rawInt.isFinite()) maxOf(0.0, rawInt)
                else matSlots.lightMapIntensity
              matSlots.putLightMapMood(
                moodName,
                LightMapMoodEntry(texture = mTex, texCoord = tc, intensity = intensity),
              )
              count++
            }
          }
          MiniJson.asMap(xr?.get("lightMapElectric"))?.let { elDef ->
            val elTex = parseSlot(elDef, defaultTexCoord = defaultLmTc)
            if (elTex != null) {
              val rawInt = (elDef["intensity"] as? Number)?.toDouble()
              val intensity =
                if (rawInt != null && rawInt.isFinite()) maxOf(0.0, rawInt) else 1.0
              matSlots.lightMapElectric =
                LightMapMoodEntry(
                  texture = elTex,
                  texCoord = elTex.texCoord,
                  intensity = intensity,
                  role = LightMapRole.ELECTRIC,
                )
            }
          }
          matSlots.deferredProceduralRecipe =
            DeferredProceduralRecipe.parse(MiniJson.asMap(m["extras"]))
        }
        out.add(matSlots)
      }
      return out
    }
  }
}

/** Linear RGB triple for glTF 2.0 material extension color factors. */
data class RgbColor(val r: Float = 0f, val g: Float = 0f, val b: Float = 0f) {
  fun isFinite(): Boolean = r.isFinite() && g.isFinite() && b.isFinite()

  fun toFloatArray(): FloatArray = floatArrayOf(r, g, b)
}

/** Khronos PBR Next material extension scalar and color properties (`<model-viewer>` `Material` parity). */
data class MaterialExtensionsState(
  val emissiveStrength: Float = 1f,
  val clearcoatFactor: Float = 0f,
  val clearcoatRoughnessFactor: Float = 0f,
  val clearcoatNormalScale: Float = 1f,
  val ior: Float = 1.5f,
  val sheenColorFactor: RgbColor = RgbColor(0f, 0f, 0f),
  val sheenRoughnessFactor: Float = 0f,
  val transmissionFactor: Float = 0f,
  val thicknessFactor: Float = 0f,
  val attenuationDistance: Float = Float.POSITIVE_INFINITY,
  val attenuationColor: RgbColor = RgbColor(1f, 1f, 1f),
  val specularFactor: Float = 1f,
  val specularColorFactor: RgbColor = RgbColor(1f, 1f, 1f),
  val iridescenceFactor: Float = 0f,
  val iridescenceIor: Float = 1.3f,
  val iridescenceThicknessMinimum: Float = 100f,
  val iridescenceThicknessMaximum: Float = 400f,
  val anisotropyStrength: Float = 0f,
  val anisotropyRotation: Float = 0f,
) {
  fun withEmissiveStrength(value: Float): MaterialExtensionsState =
    if (value.isFinite() && value >= 0f) copy(emissiveStrength = value) else this

  fun withClearcoatFactor(value: Float): MaterialExtensionsState =
    if (value.isFinite()) copy(clearcoatFactor = value.coerceIn(0f, 1f)) else this

  fun withClearcoatRoughnessFactor(value: Float): MaterialExtensionsState =
    if (value.isFinite()) copy(clearcoatRoughnessFactor = value.coerceIn(0f, 1f)) else this

  fun withClearcoatNormalScale(value: Float): MaterialExtensionsState =
    if (value.isFinite()) copy(clearcoatNormalScale = value) else this

  fun withIor(value: Float): MaterialExtensionsState =
    if (value.isFinite() && value >= 0f) copy(ior = value) else this

  fun withSheenColorFactor(rgb: RgbColor): MaterialExtensionsState =
    if (rgb.isFinite()) copy(sheenColorFactor = rgb) else this

  fun withSheenRoughnessFactor(value: Float): MaterialExtensionsState =
    if (value.isFinite()) copy(sheenRoughnessFactor = value.coerceIn(0f, 1f)) else this

  fun withTransmissionFactor(value: Float): MaterialExtensionsState =
    if (value.isFinite()) copy(transmissionFactor = value.coerceIn(0f, 1f)) else this

  fun withThicknessFactor(value: Float): MaterialExtensionsState =
    if (value.isFinite() && value >= 0f) copy(thicknessFactor = value) else this

  fun withAttenuationDistance(value: Float): MaterialExtensionsState =
    if (!value.isNaN() && value > 0f) copy(attenuationDistance = value) else this

  fun withAttenuationColor(rgb: RgbColor): MaterialExtensionsState =
    if (rgb.isFinite()) copy(attenuationColor = rgb) else this

  fun withSpecularFactor(value: Float): MaterialExtensionsState =
    if (value.isFinite()) copy(specularFactor = value.coerceIn(0f, 1f)) else this

  fun withSpecularColorFactor(rgb: RgbColor): MaterialExtensionsState =
    if (rgb.isFinite()) copy(specularColorFactor = rgb) else this

  fun withIridescenceFactor(value: Float): MaterialExtensionsState =
    if (value.isFinite()) copy(iridescenceFactor = value.coerceIn(0f, 1f)) else this

  fun withIridescenceIor(value: Float): MaterialExtensionsState =
    if (value.isFinite() && value >= 0f) copy(iridescenceIor = value) else this

  fun withIridescenceThicknessMinimum(value: Float): MaterialExtensionsState =
    if (value.isFinite() && value >= 0f) copy(iridescenceThicknessMinimum = value) else this

  fun withIridescenceThicknessMaximum(value: Float): MaterialExtensionsState =
    if (value.isFinite() && value >= 0f) copy(iridescenceThicknessMaximum = value) else this

  fun withAnisotropyStrength(value: Float): MaterialExtensionsState =
    if (value.isFinite()) copy(anisotropyStrength = value.coerceIn(0f, 1f)) else this

  fun withAnisotropyRotation(value: Float): MaterialExtensionsState =
    if (value.isFinite()) copy(anisotropyRotation = value) else this

  companion object {
    private fun numFloat(v: Any?): Float? {
      val d = (v as? Number)?.toDouble() ?: return null
      return if (d.isFinite()) d.toFloat() else null
    }

    private fun parseRgb(raw: Any?, fallback: RgbColor): RgbColor {
      val list = MiniJson.asList(raw) ?: return fallback
      if (list.size < 3) return fallback
      val r = numFloat(list[0]) ?: return fallback
      val g = numFloat(list[1]) ?: return fallback
      val b = numFloat(list[2]) ?: return fallback
      return RgbColor(r, g, b)
    }

    /** Parses all 9 Khronos PBR Next material extensions from a single glTF material object. */
    fun parseMaterial(mat: Map<String, Any?>): MaterialExtensionsState {
      var state = MaterialExtensionsState()
      val exts = MiniJson.asMap(mat["extensions"]) ?: return state
      MiniJson.asMap(exts["KHR_materials_emissive_strength"])?.let { es ->
        numFloat(es["emissiveStrength"])?.let { state = state.withEmissiveStrength(it) }
      }
      MiniJson.asMap(exts["KHR_materials_clearcoat"])?.let { cc ->
        numFloat(cc["clearcoatFactor"])?.let { state = state.withClearcoatFactor(it) }
        numFloat(cc["clearcoatRoughnessFactor"])?.let { state = state.withClearcoatRoughnessFactor(it) }
        MiniJson.asMap(cc["clearcoatNormalTexture"])?.let { nt ->
          numFloat(nt["scale"])?.let { state = state.withClearcoatNormalScale(it) }
        }
      }
      MiniJson.asMap(exts["KHR_materials_ior"])?.let { iorExt ->
        numFloat(iorExt["ior"])?.let { state = state.withIor(it) }
      }
      MiniJson.asMap(exts["KHR_materials_sheen"])?.let { sh ->
        state = state.withSheenColorFactor(parseRgb(sh["sheenColorFactor"], state.sheenColorFactor))
        numFloat(sh["sheenRoughnessFactor"])?.let { state = state.withSheenRoughnessFactor(it) }
      }
      MiniJson.asMap(exts["KHR_materials_transmission"])?.let { tr ->
        numFloat(tr["transmissionFactor"])?.let { state = state.withTransmissionFactor(it) }
      }
      MiniJson.asMap(exts["KHR_materials_volume"])?.let { vol ->
        numFloat(vol["thicknessFactor"])?.let { state = state.withThicknessFactor(it) }
        numFloat(vol["attenuationDistance"])?.let { state = state.withAttenuationDistance(it) }
        state = state.withAttenuationColor(parseRgb(vol["attenuationColor"], state.attenuationColor))
      }
      MiniJson.asMap(exts["KHR_materials_specular"])?.let { sp ->
        numFloat(sp["specularFactor"])?.let { state = state.withSpecularFactor(it) }
        state =
          state.withSpecularColorFactor(parseRgb(sp["specularColorFactor"], state.specularColorFactor))
      }
      MiniJson.asMap(exts["KHR_materials_iridescence"])?.let { ir ->
        numFloat(ir["iridescenceFactor"])?.let { state = state.withIridescenceFactor(it) }
        numFloat(ir["iridescenceIor"])?.let { state = state.withIridescenceIor(it) }
        numFloat(ir["iridescenceThicknessMinimum"])?.let {
          state = state.withIridescenceThicknessMinimum(it)
        }
        numFloat(ir["iridescenceThicknessMaximum"])?.let {
          state = state.withIridescenceThicknessMaximum(it)
        }
      }
      MiniJson.asMap(exts["KHR_materials_anisotropy"])?.let { an ->
        numFloat(an["anisotropyStrength"])?.let { state = state.withAnisotropyStrength(it) }
        numFloat(an["anisotropyRotation"])?.let { state = state.withAnisotropyRotation(it) }
      }
      return state
    }

    /** Parses all 9 Khronos PBR Next material extensions across the glTF `materials` array. */
    fun parseFromGltf(
      root: Map<String, Any?>,
      maxMaterials: Int = Int.MAX_VALUE,
    ): MutableList<MaterialExtensionsState> {
      val rawMats = MiniJson.asList(root["materials"]) ?: emptyList()
      val limit = maxOf(0, minOf(rawMats.size, maxMaterials))
      val out = ArrayList<MaterialExtensionsState>(limit)
      for (i in 0 until limit) {
        val m = MiniJson.asMap(rawMats[i])
        out.add(if (m != null) parseMaterial(m) else MaterialExtensionsState())
      }
      return out
    }
  }
}

/**
 * Scene-level atmosphere metadata (`fog`, `sky`, `solar`) parsed from `scenes[scene].extras.xr`
 * (falling back to `asset.extras.xr`).
 */
data class SceneEnvironmentState(
  val fog: FogOptions? = null,
  val sky: SkyOptions? = null,
  val solar: SolarOptions? = null,
) {
  companion object {
    fun parseFromGltf(root: Map<String, Any?>): SceneEnvironmentState {
      val scenes = MiniJson.asList(root["scenes"])
      val sceneXr =
        if (!scenes.isNullOrEmpty()) {
          val rawIdx = (root["scene"] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: 0.0
          val idx = rawIdx.coerceIn(0.0, (scenes.size - 1).toDouble()).toInt()
          MiniJson.asMap(MiniJson.asMap(MiniJson.asMap(scenes[idx])?.get("extras"))?.get("xr"))
        } else {
          null
        }
      val assetXr =
        MiniJson.asMap(MiniJson.asMap(MiniJson.asMap(root["asset"])?.get("extras"))?.get("xr"))
      return SceneEnvironmentState(
        fog = DaylightController.parseFogFromXR(sceneXr) ?: DaylightController.parseFogFromXR(assetXr),
        sky = DaylightController.parseSkyFromXR(sceneXr) ?: DaylightController.parseSkyFromXR(assetXr),
        solar =
          DaylightController.parseSolarFromXR(sceneXr)
            ?: DaylightController.parseSolarFromXR(assetXr),
      )
    }
  }
}
