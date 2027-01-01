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
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.google.threelive.XRLiveRuntimeSession
import com.google.threelive.robotics.RobotReplayControls
import com.google.threelive.robotics.ThreeLiveRoboticsReplayController
import java.util.Locale

/**
 * Sample Jetpack Compose screen binding a caller-owned [XRLiveRuntimeSession] and
 * [ThreeLiveRoboticsReplayController] (loaded with `examples/robotics/assets/so101.glb` +
 * `so101_pick_demo.tlrec` or an `--embed-into` GLB) to a Filament / ARCore viewport and the
 * optional [RobotReplayControls] gap-aware transport bar.
 *
 * Hoist `session` and `controller` (e.g. in a ViewModel) so playback state survives recomposition
 * and `controller.close()` releases native Rust handles deterministically when leaving the screen.
 */
@Composable
fun So101ReplayScreen(
  session: XRLiveRuntimeSession,
  controller: ThreeLiveRoboticsReplayController,
  modifier: Modifier = Modifier,
  viewportContent: @Composable (session: XRLiveRuntimeSession) -> Unit,
) {
  var replayState by remember(controller) { mutableStateOf(controller.state) }

  DisposableEffect(controller) {
    val listener = { next: com.google.threelive.robotics.RobotReplayState -> replayState = next }
    controller.addStateListener(listener)
    replayState = controller.state
    onDispose { controller.removeStateListener(listener) }
  }

  val tipPose = remember(controller, replayState) {
    controller.getFramePoseInRobotSpace("gripperframe")
  }

  Box(modifier = modifier.fillMaxSize()) {
    // Host renders `session` via ThreeLiveFilamentRenderer (desktop orbit or live ARCore anchor).
    // Playback applies both robot root (mobile /tf) and movable link local TRS in one batch.
    viewportContent(session)

    Column(
      modifier = Modifier
        .align(Alignment.BottomCenter)
        .fillMaxWidth()
        .padding(12.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      if (tipPose != null) {
        val statusText = when (replayState.overallStatus) {
          com.google.threelive.robotics.RobotReplayOverallStatus.VALID -> "LIVE"
          com.google.threelive.robotics.RobotReplayOverallStatus.NO_DATA -> "NO DATA (bind pose)"
          com.google.threelive.robotics.RobotReplayOverallStatus.PARTIAL_GAP -> "PARTIAL GAP"
          com.google.threelive.robotics.RobotReplayOverallStatus.ALL_GAP -> "GAP (holding last pose)"
        }
        Text(
          text = String.format(
            Locale.US,
            "gripperframe (ROS): [%.3f, %.3f, %.3f] m · %s",
            tipPose.translation[0],
            tipPose.translation[1],
            tipPose.translation[2],
            statusText,
          ),
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }

      RobotReplayControls(
        controller = controller,
        modifier = Modifier.fillMaxWidth(),
      )
    }
  }
}
