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

import kotlin.math.floor

/** Options for `<model-viewer>` / `<three-live>` `appendAnimation(name, options)`. */
data class AppendAnimationOptions(
  val repetitions: Int? = null,
  val pingpong: Boolean = false,
  val weight: Double = 1.0,
  val timeScale: Double = 1.0,
  val fadeDurationSec: Double = 0.0,
  val warpDurationSec: Double = 0.0,
  val relativeWarp: Boolean = true,
  val startTimeSec: Double? = null,
  val stop: Boolean = false,
  val clampWhenFinished: Boolean = true,
) {
  val clampedRepetitions: Int? = repetitions?.coerceAtLeast(1)
  val clampedWeight: Double = if (weight.isFinite()) weight.coerceIn(0.0, 1.0) else 1.0
  val clampedTimeScale: Double = if (timeScale.isFinite()) maxOf(0.0, timeScale) else 1.0
  val clampedFadeSec: Double = if (fadeDurationSec.isFinite()) maxOf(0.0, fadeDurationSec) else 0.0
  val clampedWarpSec: Double = if (warpDurationSec.isFinite()) maxOf(0.0, warpDurationSec) else 0.0
  val clampedStartTimeSec: Double? =
    startTimeSec?.takeIf { it.isFinite() }?.let { maxOf(0.0, it) }
}

/** Options for `<model-viewer>` / `<three-live>` `detachAnimation(name, options)`. */
data class DetachAnimationOptions(
  val fadeDurationSec: Double = 1.5,
) {
  val clampedFadeSec: Double = if (fadeDurationSec.isFinite()) maxOf(0.0, fadeDurationSec) else 1.5
}

/** Clip descriptor registered with [AnimationBlendController]. */
data class AnimationClipDescriptor(
  val name: String,
  val durationSec: Double,
)

/** Active blended animation layer managed by [AnimationBlendController]. */
data class AppendedAnimationLayer(
  val name: String,
  val clipIndex: Int,
  val durationSec: Double,
  var weight: Double,
  var effectiveWeight: Double,
  var timeScale: Double,
  var targetTimeScale: Double,
  var warpStartTimeScale: Double,
  var warpDurationSec: Double,
  var warpElapsedSec: Double,
  var timeSec: Double,
  var repetitions: Int?,
  var completedLoops: Int,
  var pingpong: Boolean,
  var fadeInDurationSec: Double,
  var fadeOutDurationSec: Double,
  var fadeElapsedSec: Double,
  var fadeStartWeight: Double,
  var fadingOut: Boolean,
  var clampWhenFinished: Boolean,
  var clamped: Boolean,
)

/**
 * Cross-platform animation blending controller matching `<model-viewer>` v4.4.0
 * `appendAnimation()`, `detachAnimation()`, and `appendedAnimations`.
 */
class AnimationBlendController {
  private val clips = ArrayList<AnimationClipDescriptor>()
  private val mutableLayers = ArrayList<AppendedAnimationLayer>()

  var primaryAnimationName: String? = null
    private set

  var isPaused: Boolean = true
    private set

  /** Snapshot of all live layers (including layers currently fading out or clamped). */
  val layers: List<AppendedAnimationLayer>
    get() = mutableLayers.toList()

  /** Names of currently active (non-detaching, non-clamped) appended animations. */
  val appendedAnimations: List<String>
    get() = mutableLayers.filter { !it.fadingOut && !it.clamped }.map { it.name }

  /** Replaces available clips for a newly loaded model and clears blended layers. */
  fun setAvailableClips(newClips: List<AnimationClipDescriptor>) {
    clips.clear()
    clips.addAll(newClips)
    clear()
  }

  /** Sets the primary `animation-name` and removes any matching blended layer to prevent collision. */
  fun setPrimaryAnimation(name: String?) {
    primaryAnimationName = name
    if (name != null) {
      mutableLayers.removeAll { it.name == name }
    }
  }

  /** Clears all appended animation layers (e.g. on `src` change or disposal). */
  fun clear() {
    mutableLayers.clear()
    isPaused = true
  }

  /** Pauses or resumes blended playback. */
  fun setPaused(paused: Boolean) {
    isPaused = paused
  }

  /** Blends [name] on top of the primary animation. Returns `true` if a valid clip was appended. */
  fun appendAnimation(
    name: String,
    options: AppendAnimationOptions = AppendAnimationOptions(),
  ): Boolean {
    if (name.isEmpty() || name == primaryAnimationName) return false
    val clipIdx = clips.indexOfLast { it.name == name }
    if (clipIdx < 0) return false
    val clip = clips[clipIdx]
    val dur = if (clip.durationSec.isFinite()) maxOf(0.0, clip.durationSec) else 0.0
    val startT = options.clampedStartTimeSec?.let { if (dur > 0.0) minOf(dur, it) else it }

    val existing = mutableLayers.firstOrNull { it.name == name }
    if (existing != null) {
      val prevScale = existing.timeScale
      if (options.stop || existing.clamped) {
        existing.timeSec = 0.0
        existing.completedLoops = 0
        existing.clamped = false
      }
      if (startT != null) existing.timeSec = startT
      existing.weight = options.clampedWeight
      existing.targetTimeScale = options.clampedTimeScale
      if (options.clampedWarpSec > 0.0) {
        existing.warpStartTimeScale = if (options.relativeWarp) prevScale else 0.0
        existing.timeScale = existing.warpStartTimeScale
        existing.warpDurationSec = options.clampedWarpSec
        existing.warpElapsedSec = 0.0
      } else {
        existing.timeScale = options.clampedTimeScale
        existing.warpStartTimeScale = options.clampedTimeScale
        existing.warpDurationSec = 0.0
        existing.warpElapsedSec = 0.0
      }
      existing.repetitions = options.clampedRepetitions?.let { existing.completedLoops + it }
      existing.pingpong = options.pingpong
      existing.clampWhenFinished = options.clampWhenFinished
      existing.fadingOut = false
      existing.fadeOutDurationSec = 0.0
      if (options.clampedFadeSec > 0.0) {
        existing.fadeInDurationSec = options.clampedFadeSec
        existing.fadeElapsedSec = 0.0
        existing.fadeStartWeight = 0.0
        existing.effectiveWeight = 0.0
      } else {
        existing.fadeInDurationSec = 0.0
        existing.effectiveWeight = options.clampedWeight
      }
    } else {
      val initW = if (options.clampedFadeSec > 0.0) 0.0 else options.clampedWeight
      val warpStart =
        if (options.clampedWarpSec > 0.0) (if (options.relativeWarp) 1.0 else 0.0)
        else options.clampedTimeScale
      mutableLayers.add(
        AppendedAnimationLayer(
          name = name,
          clipIndex = clipIdx,
          durationSec = dur,
          weight = options.clampedWeight,
          effectiveWeight = initW,
          timeScale = warpStart,
          targetTimeScale = options.clampedTimeScale,
          warpStartTimeScale = warpStart,
          warpDurationSec = options.clampedWarpSec,
          warpElapsedSec = 0.0,
          timeSec = startT ?: 0.0,
          repetitions = options.clampedRepetitions,
          completedLoops = 0,
          pingpong = options.pingpong,
          fadeInDurationSec = options.clampedFadeSec,
          fadeOutDurationSec = 0.0,
          fadeElapsedSec = 0.0,
          fadeStartWeight = 0.0,
          fadingOut = false,
          clampWhenFinished = options.clampWhenFinished,
          clamped = false,
        )
      )
    }
    isPaused = false
    return true
  }

  /** Detaches a blended animation clip, optionally fading it out over [options]. */
  fun detachAnimation(
    name: String,
    options: DetachAnimationOptions = DetachAnimationOptions(),
  ): Boolean {
    if (name.isEmpty() || name == primaryAnimationName) return false
    if (clips.none { it.name == name }) return false
    val idx = mutableLayers.indexOfFirst { it.name == name }
    if (idx < 0) return false
    if (options.clampedFadeSec > 0.0) {
      val layer = mutableLayers[idx]
      layer.fadingOut = true
      layer.fadeOutDurationSec = options.clampedFadeSec
      layer.fadeElapsedSec = 0.0
      layer.fadeStartWeight = layer.effectiveWeight
      isPaused = false
    } else {
      mutableLayers.removeAt(idx)
    }
    return true
  }

  /**
   * Advances all active blended animation layers by [dtSec] seconds.
   * Returns names of repetition-limited layers that finished on this step.
   */
  fun step(dtSec: Double): List<String> {
    if (isPaused || !dtSec.isFinite() || dtSec <= 0.0 || mutableLayers.isEmpty()) {
      return emptyList()
    }
    val finished = ArrayList<String>()
    val it = mutableLayers.iterator()
    while (it.hasNext()) {
      val layer = it.next()
      if (layer.warpDurationSec > 0.0 && layer.warpElapsedSec < layer.warpDurationSec) {
        layer.warpElapsedSec += dtSec
        val wp = (layer.warpElapsedSec / layer.warpDurationSec).coerceIn(0.0, 1.0)
        layer.timeScale =
          layer.warpStartTimeScale + (layer.targetTimeScale - layer.warpStartTimeScale) * wp
      }

      if (!layer.clamped) {
        layer.timeSec += dtSec * layer.timeScale
      }

      if (layer.fadingOut) {
        layer.fadeElapsedSec += dtSec
        val p =
          if (layer.fadeOutDurationSec > 0.0) {
            (layer.fadeElapsedSec / layer.fadeOutDurationSec).coerceIn(0.0, 1.0)
          } else {
            1.0
          }
        layer.effectiveWeight = layer.fadeStartWeight * (1.0 - p)
        if (p >= 1.0) {
          it.remove()
          continue
        }
      } else if (layer.fadeInDurationSec > 0.0 && layer.fadeElapsedSec < layer.fadeInDurationSec) {
        layer.fadeElapsedSec += dtSec
        val p = (layer.fadeElapsedSec / layer.fadeInDurationSec).coerceIn(0.0, 1.0)
        layer.effectiveWeight = layer.weight * p
      } else {
        layer.effectiveWeight = layer.weight
      }

      val maxReps = layer.repetitions
      if (!layer.fadingOut && !layer.clamped && layer.durationSec > 1e-6 && maxReps != null) {
        val totalDur = layer.durationSec * maxReps
        if (layer.timeSec >= totalDur) {
          layer.completedLoops = maxReps
          finished.add(layer.name)
          if (layer.clampWhenFinished) {
            layer.timeSec = layer.durationSec
            layer.clamped = true
          } else {
            it.remove()
          }
          continue
        }
        layer.completedLoops = floor(layer.timeSec / layer.durationSec).toInt()
      } else if (!layer.clamped && layer.durationSec > 1e-6) {
        layer.completedLoops = floor(layer.timeSec / layer.durationSec).toInt()
      }
    }
    return finished
  }

  companion object {
    /** Returns the normalized playback timestamp in `[0, duration]` (accounting for pingpong & clamping). */
    @JvmStatic
    fun sampleTimeSec(layer: AppendedAnimationLayer): Double {
      if (layer.durationSec <= 1e-6) return 0.0
      if (layer.clamped) {
        return if (layer.pingpong && (layer.completedLoops and 1) == 0) 0.0 else layer.durationSec
      }
      val loopIdx = floor(layer.timeSec / layer.durationSec).toInt()
      val rem = layer.timeSec % layer.durationSec
      return if (layer.pingpong && (loopIdx and 1) == 1) layer.durationSec - rem else rem
    }
  }
}

/** Immutable snapshot of glTF animation transport state (Web `<three-live>` parity). */
data class ThreeLiveAnimationSnapshot(
  val names: List<String> = emptyList(),
  val durationsSec: List<Double> = emptyList(),
  val activeIndex: Int = -1,
  val activeName: String = "",
  val playing: Boolean = false,
  val currentTimeSec: Double = 0.0,
  val durationSec: Double = 0.0,
  val speed: Double = 1.0,
  val looping: Boolean = true,
)

/**
 * Deterministic glTF primary-animation transport state machine shared by Android Filament and
 * mirrored in Swift (`XRAnimationTransportController`) for Web/Android/iOS playback parity.
 */
class AnimationTransportController {
  private var clips: List<AnimationClipDescriptor> = emptyList()
  var activeIndex: Int = -1
    private set
  var playing: Boolean = false
    private set
  var currentTimeSec: Double = 0.0
    private set
  var speed: Double = 1.0
    private set
  var looping: Boolean = true
    private set

  val durationSec: Double
    get() = clips.getOrNull(activeIndex)?.durationSec ?: 0.0

  fun setClips(
    clips: List<AnimationClipDescriptor>,
    defaultIndex: Int = 0,
    autoPlay: Boolean = false,
  ) {
    this.clips =
      clips.map { c ->
        val dur = if (c.durationSec.isFinite() && c.durationSec > 0.0) c.durationSec else 0.0
        AnimationClipDescriptor(c.name, dur)
      }
    this.activeIndex =
      when {
        this.clips.isEmpty() -> -1
        defaultIndex in this.clips.indices -> defaultIndex
        else -> 0
      }
    this.playing = autoPlay && this.activeIndex >= 0
    this.currentTimeSec = 0.0
    this.speed = 1.0
    this.looping = true
  }

  fun selectClip(index: Int, autoPlay: Boolean? = null): Boolean {
    if (index !in clips.indices) return false
    activeIndex = index
    currentTimeSec = 0.0
    if (autoPlay != null) playing = autoPlay
    return true
  }

  fun selectClip(name: String, autoPlay: Boolean? = null): Boolean {
    val idx = clips.indexOfFirst { it.name == name }
    return if (idx >= 0) selectClip(idx, autoPlay) else false
  }

  fun setPlaying(playing: Boolean) {
    if (!playing) {
      this.playing = false
      return
    }
    if (clips.isEmpty()) return
    if (activeIndex !in clips.indices) activeIndex = 0
    val dur = durationSec
    if (!looping && dur > 1e-6 && currentTimeSec >= dur - 1e-4) {
      currentTimeSec = 0.0
    }
    this.playing = true
  }

  /** Sets playback speed multiplier for transport UI presets (`[0.1, 4.0]`, default `1.0`). */
  fun setSpeed(speed: Double) {
    this.speed = if (speed.isFinite()) speed.coerceIn(0.1, 4.0) else 1.0
  }

  fun setLoop(looping: Boolean) {
    this.looping = looping
  }

  fun seek(timeSec: Double) {
    if (clips.isEmpty()) {
      currentTimeSec = 0.0
      return
    }
    if (activeIndex !in clips.indices) activeIndex = 0
    val dur = durationSec
    val clamped = if (timeSec.isFinite()) maxOf(0.0, timeSec) else 0.0
    currentTimeSec = if (dur > 1e-6) minOf(dur, clamped) else 0.0
  }

  /**
   * Advances transport time by `dtSec * speed`. Returns `true` when pose evaluation is needed
   * (returns `false` when paused or empty so idle frames do zero work).
   */
  fun step(dtSec: Double): Boolean {
    if (!playing || activeIndex !in clips.indices || !dtSec.isFinite() || dtSec <= 0.0) return false
    val dur = durationSec
    if (dur <= 1e-6) {
      currentTimeSec = 0.0
      if (!looping) playing = false
      return true
    }
    val delta = dtSec * speed
    var next = currentTimeSec + delta
    if (!next.isFinite()) return false
    if (looping) {
      next = ((next % dur) + dur) % dur
    } else if (next >= dur) {
      next = dur
      playing = false
    }
    currentTimeSec = next
    return true
  }

  fun snapshot(): ThreeLiveAnimationSnapshot =
    ThreeLiveAnimationSnapshot(
      names = clips.map { it.name },
      durationsSec = clips.map { it.durationSec },
      activeIndex = activeIndex,
      activeName = clips.getOrNull(activeIndex)?.name ?: "",
      playing = playing,
      currentTimeSec = currentTimeSec,
      durationSec = durationSec,
      speed = speed,
      looping = looping,
    )
}
