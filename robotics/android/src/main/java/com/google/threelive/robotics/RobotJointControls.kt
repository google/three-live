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

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.util.Locale
import kotlin.math.PI

private fun formatJointValue(kind: String, value: Double): String =
  if (kind == "prismatic") {
    String.format(Locale.US, "%.1f mm", value * 1000.0)
  } else {
    String.format(Locale.US, "%.1f°", value * 180.0 / PI)
  }

/**
 * Optional Jetpack Compose joint-slider panel bound to a [ThreeLiveRoboticsController].
 * Displays degrees for revolute/continuous joints, millimeters for prismatic joints, read-only
 * mimic readouts, Reset, and an optional selected-link badge.
 */
@Composable
fun RobotJointControls(
  controller: ThreeLiveRoboticsController,
  selectedLink: RobotLinkSelection? = null,
  modifier: Modifier = Modifier,
) {
  var revision by remember(controller) { mutableIntStateOf(0) }
  DisposableEffect(controller) {
    val listener: () -> Unit = { revision++ }
    controller.addPoseListener(listener)
    onDispose { controller.removePoseListener(listener) }
  }
  val joints = remember(controller, revision) { controller.joints }

  Card(modifier = modifier) {
    Column(
      modifier = Modifier
        .padding(12.dp)
        .verticalScroll(rememberScrollState()),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = "Joints (${joints.size})",
          style = MaterialTheme.typography.titleSmall,
        )
        TextButton(onClick = { controller.resetPose() }) {
          Text("Reset")
        }
      }

      if (selectedLink != null) {
        val jInfo = selectedLink.joint?.let { " · joint: ${it.id}" } ?: ""
        Text(
          text = "Selected link: ${selectedLink.link.semanticId}$jInfo",
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.primary,
        )
      }

      for (j in joints) {
        val key = "${j.robotId}/${j.id}"
        val valueText = if (j.mimic != null) {
          "${formatJointValue(j.kind, j.value)} (mimic)"
        } else {
          formatJointValue(j.kind, j.value)
        }
        Column(modifier = Modifier.fillMaxWidth()) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
          ) {
            Text(text = j.id, style = MaterialTheme.typography.labelMedium)
            Text(text = valueText, style = MaterialTheme.typography.labelSmall)
          }
          if (j.mimic == null) {
            val lo = (j.lower ?: -PI).toFloat()
            val hi = (j.upper ?: PI).toFloat()
            if (lo.isFinite() && hi.isFinite() && hi > lo) {
              Slider(
                value = j.value.toFloat().coerceIn(lo, hi),
                onValueChange = { controller.setJoint(key, it.toDouble()) },
                valueRange = lo..hi,
                modifier = Modifier.fillMaxWidth(),
              )
            }
          }
        }
      }
    }
  }
}
