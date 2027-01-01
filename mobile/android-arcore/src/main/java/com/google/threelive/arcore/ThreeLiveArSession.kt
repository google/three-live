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

package com.google.threelive.arcore

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.Surface
import com.google.android.filament.Camera
import com.google.ar.core.Anchor
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Config
import com.google.ar.core.Coordinates2d
import com.google.ar.core.Frame
import com.google.ar.core.HitResult
import com.google.ar.core.LightEstimate
import com.google.ar.core.Plane
import com.google.ar.core.Session
import com.google.ar.core.TrackingState
import com.google.ar.core.exceptions.CameraNotAvailableException
import com.google.ar.core.exceptions.NotYetAvailableException
import com.google.ar.core.exceptions.UnavailableDeviceNotCompatibleException
import com.google.threelive.ThreeLiveAr
import com.google.threelive.filament.FilamentArBackground
import com.google.threelive.filament.FilamentArTracker
import com.google.threelive.filament.ThreeLiveFilamentRenderer
import kotlin.math.atan2
import kotlin.math.hypot

/**
 * Shows a [ThreeLiveFilamentRenderer]'s scene in the room with ARCore: live camera, surface
 * detection, tap to place, drag to move, pinch to scale, twist to turn. Main thread only.
 *
 * Needs Android 8.1 (API 27) and the `CAMERA` permission. Call [pause] and [resume] with the
 * activity, and [stop] to return to normal viewing.
 */
class ThreeLiveArSession
private constructor(
  private val activity: Activity,
  private val renderer: ThreeLiveFilamentRenderer,
  private val session: Session,
  private val listener: ThreeLiveAr.Listener,
  fixedScale: Boolean,
  private val wallPlacement: Boolean,
) : ThreeLiveAr, FilamentArTracker {

  private val placement = ArPlacement(renderer.modelBounds(), fixedScale, wallPlacement)
  private var background: FilamentArBackground? = null
  private var anchor: Anchor? = null
  private var status: ThreeLiveAr.Status? = null
  private var running = false
  private var stopped = false
  private var width = 1
  private var height = 1
  private var rotation = -1
  private var uvsDirty = true
  private var lastTimestamp = 0L
  private var lastLightTimestamp = 0L
  private val projection = FloatArray(16)
  private val projectionD = DoubleArray(16)
  private val cameraMatrix = FloatArray(16)
  private val uvs = FloatArray(6)

  private var downX = 0f
  private var downY = 0f
  private var dragX = 0f
  private var dragY = 0f
  private var dragging = false
  private var multiTouch = false
  private var lastSpan = 0f
  private var lastAngle = 0f

  override fun onArViewport(width: Int, height: Int) {
    this.width = width
    this.height = height
    rotation = -1
  }

  override fun onArFrame(
    camera: Camera,
    near: Double,
    far: Double,
    outModelMatrix: FloatArray,
  ): Boolean {
    if (!running) return placement.matrix(outModelMatrix)
    syncDisplay()
    val frame =
      try {
        session.update()
      } catch (e: CameraNotAvailableException) {
        fail("The camera is not available.")
        return false
      }
    if (frame.timestamp != 0L && frame.timestamp != lastTimestamp) {
      lastTimestamp = frame.timestamp
      showImage(frame)
      matchRoomLight(frame)
    }

    val cam = frame.camera
    if (cam.trackingState != TrackingState.TRACKING) {
      // Keep the last camera and model position; hide the model only before it is placed.
      return placement.placed && placement.matrix(outModelMatrix)
    }
    cam.getProjectionMatrix(projection, 0, near.toFloat(), far.toFloat())
    for (i in 0 until 16) projectionD[i] = projection[i].toDouble()
    camera.setCustomProjection(projectionD, near, far)
    val pose = cam.displayOrientedPose
    pose.toMatrix(cameraMatrix, 0)
    camera.setModelMatrix(cameraMatrix)

    if (!placement.placed) {
      surfaceAt(frame, width * 0.5f, height * 0.5f)?.let {
        placement.preview(it.hitPose.translation, pose.tx(), pose.tz())
      }
      report(if (placement.position == null) ThreeLiveAr.Status.SEARCHING else ThreeLiveAr.Status.READY_TO_PLACE)
    } else if (dragging) {
      surfaceAt(frame, dragX, dragY)?.let {
        setAnchor(it)
        placement.moveTo(it.hitPose.translation)
      }
    } else {
      // ARCore refines anchors as it learns the room.
      anchor
        ?.takeIf { it.trackingState == TrackingState.TRACKING }
        ?.let { placement.moveTo(it.pose.translation) }
    }
    return placement.matrix(outModelMatrix)
  }

  override fun onArTouch(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        downX = event.x
        downY = event.y
        dragging = false
        multiTouch = false
      }
      MotionEvent.ACTION_POINTER_DOWN -> {
        multiTouch = true
        dragging = false
        lastSpan = 0f
      }
      MotionEvent.ACTION_MOVE ->
        if (event.pointerCount >= 2) {
          val dx = event.getX(1) - event.getX(0)
          val dy = event.getY(1) - event.getY(0)
          val span = hypot(dx, dy)
          val angle = atan2(dy, dx)
          if (lastSpan > 4f) placement.pinch(span / lastSpan, angle - lastAngle)
          lastSpan = span
          lastAngle = angle
        } else if (placement.placed && !multiTouch) {
          val slop = DRAG_SLOP_DP * activity.resources.displayMetrics.density
          if (hypot(event.x - downX, event.y - downY) > slop) dragging = true
          dragX = event.x
          dragY = event.y
        }
      MotionEvent.ACTION_UP -> {
        val wasDragging = dragging
        dragging = false
        if (!placement.placed && !multiTouch) {
          if (placement.place()) {
            session.createAnchorAt(placement.position!!)
            report(ThreeLiveAr.Status.PLACED)
          }
          return true
        }
        return wasDragging || multiTouch
      }
      MotionEvent.ACTION_CANCEL -> dragging = false
    }
    // Let taps on a placed model reach the scene.
    return !placement.placed || dragging || multiTouch
  }

  override fun pause() {
    if (!running) return
    running = false
    session.pause()
  }

  override fun resume() {
    if (running || stopped) return
    try {
      session.resume()
      running = true
      rotation = -1
    } catch (e: CameraNotAvailableException) {
      fail("The camera is in use by another app.")
    }
  }

  override fun stop() {
    if (stopped) return
    stopped = true
    pause()
    renderer.stopAr()
    anchor?.detach()
    anchor = null
    session.close()
  }

  private fun fail(message: String) {
    // Not from inside the frame callback: stopping destroys what is being drawn.
    Handler(Looper.getMainLooper()).post {
      if (!stopped) {
        stop()
        listener.onError(message)
      }
    }
    running = false
  }

  private fun report(next: ThreeLiveAr.Status) {
    if (status == next) return
    status = next
    listener.onStatus(next)
  }

  private fun Session.createAnchorAt(point: FloatArray) {
    anchor?.detach()
    anchor = createAnchor(com.google.ar.core.Pose.makeTranslation(point))
  }

  private fun setAnchor(hit: HitResult) {
    anchor?.detach()
    anchor = hit.createAnchor()
  }

  private fun surfaceAt(frame: Frame, x: Float, y: Float): HitResult? {
    val targetType =
      if (wallPlacement) Plane.Type.VERTICAL else Plane.Type.HORIZONTAL_UPWARD_FACING
    return frame.hitTest(x, y).firstOrNull { hit ->
      val plane = hit.trackable as? Plane
      plane != null && plane.type == targetType && plane.isPoseInPolygon(hit.hitPose)
    }
  }

  private fun matchRoomLight(frame: Frame) {
    if (frame.timestamp - lastLightTimestamp < LIGHT_INTERVAL_NS) return
    val light = frame.lightEstimate
    if (light.state != LightEstimate.State.VALID) return
    lastLightTimestamp = frame.timestamp
    renderer.setArLight(
      light.environmentalHdrMainLightDirection,
      light.environmentalHdrMainLightIntensity,
      light.environmentalHdrAmbientSphericalHarmonics,
    )
  }

  private fun syncDisplay() {
    @Suppress("DEPRECATION")
    val now =
      (if (Build.VERSION.SDK_INT >= 30) activity.display else activity.windowManager.defaultDisplay)
        ?.rotation ?: Surface.ROTATION_0
    if (now == rotation) return
    rotation = now
    session.setDisplayGeometry(now, width, height)
    uvsDirty = true
  }

  private fun showImage(frame: Frame) {
    val bg = background ?: return
    if (uvsDirty || frame.hasDisplayGeometryChanged()) {
      uvsDirty = false
      frame.transformCoordinates2d(
        Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES,
        FilamentArBackground.TRIANGLE_NDC,
        Coordinates2d.TEXTURE_NORMALIZED,
        uvs,
      )
      bg.setTextureCoordinates(uvs)
    }
    if (Build.VERSION.SDK_INT < MIN_SDK) return
    try {
      val buffer = frame.hardwareBuffer
      bg.setImage(buffer, buffer.width, buffer.height) { buffer.close() }
    } catch (e: NotYetAvailableException) {
      // The first frames after resuming have no image.
    }
  }

  companion object {
    private const val MIN_SDK = 27
    private const val DRAG_SLOP_DP = 10f
    private const val LIGHT_INTERVAL_NS = 100_000_000L

    /**
     * Whether to offer AR on this phone. Also `true` while ARCore is still finding out, which can
     * take a moment when Google Play Services for AR is missing: [start] then settles it, and
     * offers to install it. Call [checkSupport] when the screen opens to know sooner.
     */
    fun isSupported(context: Context): Boolean =
      Build.VERSION.SDK_INT >= MIN_SDK &&
        mayWork(ArCoreApk.getInstance().checkAvailability(context))

    /** Finds out whether this phone can run AR. [onResult] runs on the main thread. */
    fun checkSupport(context: Context, onResult: (Boolean) -> Unit = {}) {
      val main = Handler(Looper.getMainLooper())
      if (Build.VERSION.SDK_INT < MIN_SDK) {
        main.post { onResult(false) }
        return
      }
      ArCoreApk.getInstance().checkAvailabilityAsync(context.applicationContext) {
        main.post { onResult(mayWork(it)) }
      }
    }

    internal fun mayWork(availability: ArCoreApk.Availability): Boolean =
      availability.isSupported || availability.isTransient

    /**
     * Starts AR.
     *
     * @param roomLight whether to light the model like the room (`xr-environment` on the web)
     * @param wallPlacement whether to detect vertical surfaces (`ar-placement="wall"`)
     * @return the session, or `null` when Google Play Services for AR is being installed first; try
     *   again when the activity resumes.
     * @throws SecurityException without the `CAMERA` permission
     * @throws UnsupportedOperationException when this phone turns out not to support AR
     */
    fun start(
      activity: Activity,
      renderer: ThreeLiveFilamentRenderer,
      listener: ThreeLiveAr.Listener,
      fixedScale: Boolean = false,
      roomLight: Boolean = true,
      wallPlacement: Boolean = false,
    ): ThreeLiveArSession? {
      check(Build.VERSION.SDK_INT >= MIN_SDK) { "AR needs Android 8.1 or newer." }
      if (
        activity.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
      ) {
        throw SecurityException("AR needs the camera permission.")
      }
      val install =
        try {
          ArCoreApk.getInstance().requestInstall(activity, true)
        } catch (e: UnavailableDeviceNotCompatibleException) {
          throw UnsupportedOperationException("This phone does not support AR.", e)
        }
      if (install == ArCoreApk.InstallStatus.INSTALL_REQUESTED) return null
      val session = Session(activity)
      try {
        session.configure(
          Config(session).apply {
            planeFindingMode =
              if (wallPlacement) Config.PlaneFindingMode.VERTICAL
              else Config.PlaneFindingMode.HORIZONTAL
            updateMode = Config.UpdateMode.LATEST_CAMERA_IMAGE
            textureUpdateMode = Config.TextureUpdateMode.EXPOSE_HARDWARE_BUFFER
            focusMode = Config.FocusMode.AUTO
            lightEstimationMode =
              if (roomLight) Config.LightEstimationMode.ENVIRONMENTAL_HDR
              else Config.LightEstimationMode.DISABLED
          }
        )
        val ar =
          ThreeLiveArSession(activity, renderer, session, listener, fixedScale, wallPlacement)
        ar.background = renderer.startAr(ar)
        ar.resume()
        return ar
      } catch (e: Throwable) {
        renderer.stopAr()
        session.close()
        throw e
      }
    }
  }
}
