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

package com.google.threelive.robotics.sample

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.google.threelive.XRLiveRuntimeSession
import com.google.threelive.robotics.RobotJointControls
import com.google.threelive.robotics.RobotLinkSelection
import com.google.threelive.robotics.ThreeLiveRoboticsController
import java.util.Locale

/**
 * Sample Jetpack Compose screen binding a caller-owned [XRLiveRuntimeSession] and
 * [ThreeLiveRoboticsController] (loaded with `examples/robotics/assets/so101.glb`) to a
 * Filament / ARCore viewport and the optional [RobotJointControls] slider sheet.
 *
 * Hoisting `session` and `controller` (e.g. in a ViewModel or remembered state tied to a stable
 * asset key) keeps the live joint pose intact across recompositions and ensures `controller.close()`
 * releases the native Rust handle deterministically when leaving the screen.
 *
 * Build native libraries first with: `bash robotics/build.sh android`, then depend on
 * `implementation(project(":robotics:android"))` in your app module.
 */
@Composable
fun So101RoboticsScreen(
  session: XRLiveRuntimeSession,
  controller: ThreeLiveRoboticsController,
  modifier: Modifier = Modifier,
  viewportContent: @Composable (
    session: XRLiveRuntimeSession,
    onNodeTapped: (Int) -> Unit,
  ) -> Unit,
) {
  var selectedLink by remember(controller) { mutableStateOf<RobotLinkSelection?>(null) }
  var poseRevision by remember(controller) { mutableIntStateOf(0) }

  DisposableEffect(controller) {
    val listener: () -> Unit = { poseRevision++ }
    controller.addPoseListener(listener)
    onDispose { controller.removePoseListener(listener) }
  }

  val tipPose = remember(controller, poseRevision) {
    controller.getFramePoseInRobotSpace("gripperframe")
  }

  Box(modifier = modifier.fillMaxSize()) {
    // Host renders `session` via ThreeLiveFilamentRenderer (desktop orbit or live ARCore anchor).
    // Moving joint sliders batches local TRS updates into `session` -> Filament `TransformManager`.
    viewportContent(session) { tappedNodeIndex ->
      selectedLink = controller.resolveLinkForNode(tappedNodeIndex)
    }

    Column(
      modifier = Modifier
        .align(Alignment.BottomCenter)
        .fillMaxWidth()
        .padding(12.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      if (tipPose != null) {
        Text(
          text = String.format(
            Locale.US,
            "gripperframe (ROS): [%.3f, %.3f, %.3f] m",
            tipPose.translation[0],
            tipPose.translation[1],
            tipPose.translation[2],
          ),
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }

      RobotJointControls(
        controller = controller,
        selectedLink = selectedLink,
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(max = 280.dp),
      )
    }
  }
}
