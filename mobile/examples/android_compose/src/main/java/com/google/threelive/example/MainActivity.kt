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

package com.google.threelive.example

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ViewInAr
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.google.threelive.ThreeCompiler
import com.google.threelive.ThreeLiveAr
import com.google.threelive.ThreeLiveCameraOptions
import com.google.threelive.ThreeLiveCapabilities
import com.google.threelive.ThreeLiveRuntimeBinding
import com.google.threelive.arcore.ThreeLiveArSession
import com.google.threelive.filament.ThreeLiveFilamentRenderer
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Minimal, zero-Aether Android SDK quickstart: compiles shared Three.js preset scenes on device to
 * GLB, renders them in Google Filament with orbit/tap interactivity, and hands off to ARCore Scene
 * Viewer in one tap. For the full interactive editor, see `apps/studio/`.
 */
class MainActivity : ComponentActivity() {
  private var filamentRenderer: ThreeLiveFilamentRenderer? = null
  internal var arSession: ThreeLiveArSession? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    ThreeLiveCapabilities.default = ThreeLiveCapabilities.ALL
    setContent {
      MaterialTheme(colorScheme = darkColorScheme()) {
        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
          QuickstartScreen(activity = this, onInitRenderer = { filamentRenderer = it })
        }
      }
    }
  }

  override fun onResume() {
    super.onResume()
    arSession?.resume()
  }

  override fun onPause() {
    arSession?.pause()
    super.onPause()
  }

  override fun onDestroy() {
    super.onDestroy()
    arSession?.stop()
    arSession = null
    filamentRenderer?.dispose()
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun QuickstartScreen(
  activity: MainActivity,
  onInitRenderer: (ThreeLiveFilamentRenderer) -> Unit,
) {
  val context = LocalContext.current
  val presets = remember { SampleScenes.load(context) }
  var selectedIndex by remember { mutableIntStateOf(0) }
  var isCompiling by remember { mutableStateOf(false) }
  var statusText by remember { mutableStateOf<String?>(null) }
  var eventText by remember { mutableStateOf<String?>(null) }
  var errorText by remember { mutableStateOf<String?>(null) }
  var lastGlbBytes by remember { mutableStateOf<ByteArray?>(null) }

  val renderer = remember {
    ThreeLiveFilamentRenderer(context)
      .apply {
        setCameraOptions(ThreeLiveCameraOptions(autoRotate = true, autoRotateDelayMs = 800L))
      }
      .also(onInitRenderer)
  }
  var binding by remember { mutableStateOf<ThreeLiveRuntimeBinding?>(null) }
  DisposableEffect(Unit) { onDispose { binding?.dispose() } }

  var arStatus by remember { mutableStateOf<ThreeLiveAr.Status?>(null) }
  fun stopAr() {
    activity.arSession?.stop()
    activity.arSession = null
    arStatus = null
  }
  // Phones without ARCore tracking support can still try Scene Viewer.
  fun openSceneViewer() {
    val bytes = lastGlbBytes ?: return
    val title = presets.getOrNull(selectedIndex)?.name ?: "Three-Live Scene"
    val launched = runCatching { SceneViewerHelper.presentAR(context, bytes, title) }
    if (launched.getOrDefault(false) != true) errorText = "AR is not available on this phone."
  }
  LaunchedEffect(Unit) { ThreeLiveArSession.checkSupport(context) }
  fun startAr() {
    errorText = null
    try {
      activity.arSession =
        ThreeLiveArSession.start(
          activity,
          renderer,
          object : ThreeLiveAr.Listener {
            override fun onStatus(status: ThreeLiveAr.Status) {
              arStatus = status
            }

            override fun onError(message: String) {
              stopAr()
              errorText = message
            }
          },
        )
      if (activity.arSession == null) {
        errorText = "Once Google Play Services for AR is installed, tap View in AR again."
      } else if (arStatus == null) {
        arStatus = ThreeLiveAr.Status.SEARCHING
      }
    } catch (e: UnsupportedOperationException) {
      openSceneViewer()
    } catch (e: Exception) {
      errorText = "AR could not start: ${e.localizedMessage ?: e.javaClass.simpleName}"
    }
  }
  val cameraPermission =
    rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
      if (granted) startAr() else errorText = "AR needs the camera."
    }

  LaunchedEffect(selectedIndex) {
    val preset = presets.getOrNull(selectedIndex) ?: return@LaunchedEffect
    isCompiling = true
    errorText = null
    eventText = null
    lastGlbBytes = null
    stopAr()
    binding?.dispose()
    binding = null
    renderer.clear()

    try {
      val startNanos = System.nanoTime()
      val compiled = ThreeCompiler.compile(preset.script)
      val elapsedNanos = System.nanoTime() - startNanos
      val glbBytes = compiled.use { glb ->
        val copy = glb.toByteArray()
        withContext(Dispatchers.Main.immediate) {
          renderer.setCameraOptions(
            ThreeLiveCameraOptions(
              cameraOrbit = "auto auto auto",
              autoRotate = true,
              autoRotateDelayMs = 800L,
            )
          )
          renderer.load(glb.byteBuffer.duplicate())
          binding =
            ThreeLiveRuntimeBinding(renderer, glb.byteBuffer.duplicate()).apply {
              callbacks =
                object : ThreeLiveRuntimeBinding.Callbacks {
                  override fun onMeshClick(
                    nodeIndex: Int,
                    nodeName: String?,
                    meshName: String?,
                    point: FloatArray?,
                  ) {
                    eventText = "Tapped ${nodeName ?: meshName ?: "node $nodeIndex"}"
                  }

                  override fun onInteractivityEvent(eventId: String, payloadJson: String) {
                    eventText = "Event '$eventId'"
                  }
                }
            }
        }
        copy
      }
      lastGlbBytes = glbBytes
      statusText =
        String.format(Locale.US, "%.1f ms • %.1f KB GLB", elapsedNanos / 1e6, glbBytes.size / 1024.0)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      errorText = e.localizedMessage ?: e.message ?: "Compilation failed"
    } finally {
      isCompiling = false
    }
  }

  Scaffold(topBar = { TopAppBar(title = { Text("Three-Live Quickstart") }) }) { padding ->
    Column(modifier = Modifier.fillMaxSize().padding(padding)) {
      Box(modifier = Modifier.fillMaxWidth().weight(1f).background(Color(0xFF0B1220))) {
        AndroidView(modifier = Modifier.fillMaxSize(), factory = { renderer.createView(it) })
        if (isCompiling) {
          CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
        }
        statusText?.let { HudPill(it, Modifier.align(Alignment.TopStart).padding(12.dp)) }
        arStatus?.let {
          HudPill(
            when (it) {
              ThreeLiveAr.Status.SEARCHING -> "Move your phone slowly over the floor or a table"
              ThreeLiveAr.Status.READY_TO_PLACE -> "Tap to place"
              ThreeLiveAr.Status.PLACED -> "Drag to move • Pinch to scale • Twist to turn"
            },
            Modifier.align(Alignment.TopCenter).padding(top = 48.dp),
          )
        }
        eventText?.let { HudPill(it, Modifier.align(Alignment.BottomStart).padding(12.dp)) }
      }

      Column(
        modifier = Modifier.fillMaxWidth().padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          presets.forEachIndexed { index, preset ->
            FilterChip(
              selected = index == selectedIndex,
              onClick = { selectedIndex = index },
              label = { Text(preset.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
            )
          }
        }

        errorText?.let { msg ->
          Text(
            text = msg,
            color = MaterialTheme.colorScheme.error,
            style = MaterialTheme.typography.bodySmall,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
          )
        }

        Button(
          onClick = {
            when {
              arStatus != null -> stopAr()
              !ThreeLiveArSession.isSupported(context) -> openSceneViewer()
              context.checkSelfPermission(Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED -> startAr()
              else -> cameraPermission.launch(Manifest.permission.CAMERA)
            }
          },
          enabled = !isCompiling && lastGlbBytes != null,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Icon(Icons.Default.ViewInAr, contentDescription = null, modifier = Modifier.size(18.dp))
          Spacer(modifier = Modifier.width(6.dp))
          Text(if (arStatus != null) "Exit AR" else "View in AR")
        }
      }
    }
  }
}

@Composable
private fun HudPill(text: String, modifier: Modifier = Modifier) {
  Surface(
    modifier = modifier,
    shape = RoundedCornerShape(16.dp),
    color = Color(0xFF0F172A).copy(alpha = 0.85f),
  ) {
    Text(
      text = text,
      modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
      style = MaterialTheme.typography.labelSmall,
      fontFamily = FontFamily.Monospace,
      color = Color.White,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}
