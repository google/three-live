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

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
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
import com.google.threelive.ThreeLiveCameraOptions
import com.google.threelive.ThreeLiveCapabilities
import com.google.threelive.ThreeLiveRuntimeBinding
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

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    ThreeLiveCapabilities.default = ThreeLiveCapabilities.ALL
    setContent {
      MaterialTheme(colorScheme = darkColorScheme()) {
        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
          QuickstartScreen(onInitRenderer = { filamentRenderer = it })
        }
      }
    }
  }

  override fun onDestroy() {
    super.onDestroy()
    filamentRenderer?.dispose()
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun QuickstartScreen(onInitRenderer: (ThreeLiveFilamentRenderer) -> Unit) {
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

  LaunchedEffect(selectedIndex) {
    val preset = presets.getOrNull(selectedIndex) ?: return@LaunchedEffect
    isCompiling = true
    errorText = null
    eventText = null
    lastGlbBytes = null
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
            val bytes = lastGlbBytes ?: return@Button
            val title = presets.getOrNull(selectedIndex)?.name ?: "Three-Live Scene"
            runCatching { SceneViewerHelper.presentAR(context, bytes, title) }
              .onSuccess { launched ->
                if (!launched) {
                  errorText = "Google Play Services for AR is not available on this device."
                }
              }
              .onFailure { errorText = it.localizedMessage ?: "Failed to launch AR Scene Viewer." }
          },
          enabled = !isCompiling && lastGlbBytes != null,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Icon(Icons.Default.ViewInAr, contentDescription = null, modifier = Modifier.size(18.dp))
          Spacer(modifier = Modifier.width(6.dp))
          Text("View in AR")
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
