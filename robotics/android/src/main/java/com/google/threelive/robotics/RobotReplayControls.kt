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

package com.google.threelive.robotics

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToLong

private val REPLAY_SPEED_PRESETS = doubleArrayOf(0.25, 0.5, 1.0, 2.0, 4.0)
private const val MAX_VISUAL_GAP_BINS = 256

internal fun formatReplayTime(ns: Long): String {
  val cs = (max(0L, ns) + 5_000_000L) / 10_000_000L
  val m = cs / 6000L
  val s = (cs % 6000L) / 100L
  val f = cs % 100L
  return String.format(Locale.US, "%02d:%02d.%02d", m, s, f)
}

internal fun bucketTimelineGaps(
  gaps: List<RobotTimelineGap>,
  durationNs: Long,
  maxBins: Int = MAX_VISUAL_GAP_BINS,
): List<RobotTimelineGap> {
  if (gaps.isEmpty() || durationNs <= 0L || gaps.size <= maxBins) return gaps
  val bins = ByteArray(maxBins) // 0=none, 1=partial, 2=all
  val d = durationNs.toDouble()
  for (g in gaps) {
    val lo = ((g.startNs.toDouble() / d) * maxBins).toInt().coerceIn(0, maxBins - 1)
    val hi = (kotlin.math.ceil((g.endNs.toDouble() / d) * maxBins).toInt() - 1).coerceIn(lo, maxBins - 1)
    val v: Byte = if (g.kind == RobotTimelineGapKind.ALL) 2 else 1
    for (i in lo..hi) {
      if (v > bins[i]) bins[i] = v
    }
  }
  val out = ArrayList<RobotTimelineGap>()
  var i = 0
  while (i < maxBins) {
    val v = bins[i]
    if (v.toInt() == 0) {
      i++
      continue
    }
    var j = i + 1
    while (j < maxBins && bins[j] == v) j++
    val startNs = (i.toDouble() * d / maxBins.toDouble()).toLong().coerceIn(0L, durationNs)
    val endNs = kotlin.math.ceil(j.toDouble() * d / maxBins.toDouble()).toLong().coerceIn(startNs, durationNs)
    out.add(
      RobotTimelineGap(
        startNs = startNs,
        endNs = endNs,
        kind = if (v.toInt() == 2) RobotTimelineGapKind.ALL else RobotTimelineGapKind.PARTIAL,
      )
    )
    i = j
  }
  return out
}

/**
 * Optional Jetpack Compose transport bar & gap-aware segmented scrubber bound to a
 * [ThreeLiveRoboticsReplayController].
 *
 * Advances playback via `withFrameNanos` strictly while playing (0% idle CPU/GPU when paused),
 * renders explicit gap cutouts on the timeline, auto-pauses when scrubbed, and displays an
 * in-gap status pill whenever the playhead sits in missing data.
 */
@Composable
fun RobotReplayControls(
  controller: ThreeLiveRoboticsReplayController,
  modifier: Modifier = Modifier,
) {
  var state by remember(controller) { mutableStateOf(controller.state) }

  DisposableEffect(controller) {
    val listener: (RobotReplayState) -> Unit = { state = it }
    controller.addStateListener(listener)
    state = controller.state
    onDispose { controller.removeStateListener(listener) }
  }

  val current = state
  val enabled = !controller.isClosed
  val dur = current.durationNs
  val visualGaps = remember(current.metadata.timelineGaps, dur) {
    bucketTimelineGaps(current.metadata.timelineGaps, dur)
  }

  LaunchedEffect(controller, current.playing, dur, enabled) {
    if (!current.playing || dur <= 0L || !enabled) return@LaunchedEffect
    var lastFrameNanos = 0L
    while (!controller.isClosed) {
      withFrameNanos { frameNanos ->
        if (lastFrameNanos != 0L) {
          val dt = frameNanos - lastFrameNanos
          if (dt > 0L) {
            controller.advance(dt)
          }
        }
        lastFrameNanos = frameNanos
      }
    }
  }

  Card(modifier = modifier) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        FilledTonalButton(
          enabled = enabled,
          onClick = {
            if (!controller.isClosed) {
              if (current.playing) controller.pause() else controller.play()
            }
          },
        ) {
          Text(if (current.playing) "Pause" else "Play")
        }

        Text(
          text = "${formatReplayTime(current.currentTimeNs)} / ${formatReplayTime(dur)}",
          style = MaterialTheme.typography.labelMedium,
        )

        Spacer(modifier = Modifier.weight(1f))

        TextButton(
          enabled = enabled,
          onClick = {
            if (!controller.isClosed) {
              val next = REPLAY_SPEED_PRESETS.firstOrNull { it > current.speed + 1e-6 }
                ?: REPLAY_SPEED_PRESETS.first()
              controller.setSpeed(next)
            }
          },
        ) {
          Text(String.format(Locale.US, "%.2gx", current.speed))
        }

        TextButton(
          enabled = enabled,
          onClick = {
            if (!controller.isClosed) controller.setLooping(!current.looping)
          },
        ) {
          Text(
            text = if (current.looping) "Loop: On" else "Loop",
            color = if (current.looping) {
              MaterialTheme.colorScheme.primary
            } else {
              MaterialTheme.colorScheme.onSurfaceVariant
            },
          )
        }
      }

      if (current.isInGap) {
        val gs = current.activeGapStartNs
        val ge = current.activeGapEndNs
        val spanText = if (gs != null && ge != null && ge >= gs) {
          String.format(Locale.US, " (%.2fs)", (ge - gs).toDouble() / 1e9)
        } else {
          ""
        }
        val label = when (current.overallStatus) {
          RobotReplayOverallStatus.PARTIAL_GAP -> "Partial gap$spanText"
          RobotReplayOverallStatus.NO_DATA -> "No data$spanText"
          else -> "Data gap$spanText"
        }
        Text(
          text = label,
          style = MaterialTheme.typography.labelSmall,
          color = Color(0xFFF59E0B),
        )
      }

      // Segmented timeline scrubber with visible gap cutouts.
      val trackColor = MaterialTheme.colorScheme.surfaceVariant
      val fillColor = MaterialTheme.colorScheme.primary
      val gapAllColor = Color(0xFFF59E0B)
      val gapPartialColor = Color(0x99F59E0B)
      val thumbColor = if (current.isInGap) gapAllColor else fillColor

      Canvas(
        modifier = Modifier
          .fillMaxWidth()
          .height(24.dp)
          .pointerInput(controller, dur) {
            detectTapGestures { offset ->
              if (!controller.isClosed && dur > 0L && size.width > 0) {
                controller.pause()
                val frac = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                controller.seekTo((frac * dur.toDouble()).roundToLong())
              }
            }
          }
          .pointerInput(controller, dur) {
            detectHorizontalDragGestures(
              onDragStart = { offset ->
                if (!controller.isClosed && dur > 0L && size.width > 0) {
                  controller.pause()
                  val frac = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                  controller.seekTo((frac * dur.toDouble()).roundToLong())
                }
              },
              onHorizontalDrag = { change, _ ->
                change.consume()
                if (!controller.isClosed && dur > 0L && size.width > 0) {
                  val frac = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                  controller.seekTo((frac * dur.toDouble()).roundToLong())
                }
              },
            )
          },
      ) {
        val barH = 8.dp.toPx()
        val barTop = (size.height - barH) * 0.5f
        val corner = CornerRadius(barH * 0.5f, barH * 0.5f)
        drawRoundRect(
          color = trackColor,
          topLeft = Offset(0f, barTop),
          size = Size(size.width, barH),
          cornerRadius = corner,
        )

        if (dur > 0L) {
          val frac = (current.currentTimeNs.toDouble() / dur.toDouble()).coerceIn(0.0, 1.0).toFloat()
          if (frac > 0f) {
            drawRoundRect(
              color = fillColor,
              topLeft = Offset(0f, barTop),
              size = Size(size.width * frac, barH),
              cornerRadius = corner,
            )
          }

          for (gap in visualGaps) {
            val left = ((gap.startNs.toDouble() / dur.toDouble()).coerceIn(0.0, 1.0).toFloat() * size.width)
              .coerceIn(0f, size.width)
            val right = ((gap.endNs.toDouble() / dur.toDouble()).coerceIn(0.0, 1.0).toFloat() * size.width)
              .coerceIn(left, size.width)
            val w = max(3f, right - left).coerceAtMost(max(0f, size.width - left))
            if (w > 0f) {
              drawRect(
                color = if (gap.kind == RobotTimelineGapKind.ALL) gapAllColor else gapPartialColor,
                topLeft = Offset(left, barTop),
                size = Size(w, barH),
              )
            }
          }

          val thumbX = (frac * size.width).coerceIn(6.dp.toPx(), max(6.dp.toPx(), size.width - 6.dp.toPx()))
          drawCircle(
            color = thumbColor,
            radius = 7.dp.toPx(),
            center = Offset(thumbX, size.height * 0.5f),
          )
        }
      }
    }
  }
}
