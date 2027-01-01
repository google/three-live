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

import android.app.Activity
import android.content.Context

/** A running AR session that shows a renderer's scene in the room. Main thread only. */
interface ThreeLiveAr {
  /** What the user should do next. */
  enum class Status {
    /** Move the phone so it can find a surface. */
    SEARCHING,
    READY_TO_PLACE,
    PLACED,
  }

  interface Listener {
    fun onStatus(status: Status) {}

    /** The camera stopped working. The session has already ended. */
    fun onError(message: String) {}
  }

  /** Call with the activity's `onPause`. */
  fun pause()

  /** Call with the activity's `onResume`. */
  fun resume()

  /** Ends AR and returns the renderer to normal viewing. */
  fun stop()
}

/** Starts AR sessions. The optional `com.google.threelive:arcore` artifact provides one. */
interface ThreeLiveArFactory {
  /** Whether to offer AR for scenes shown by [renderer] on this phone. */
  fun isSupported(context: Context, renderer: ThreeLiveRenderer): Boolean

  /**
   * Starts AR. Load the scene first: its size decides how it is placed.
   *
   * @param fixedScale keeps the model at its real size (`ar-scale="fixed"`)
   * @param roomLight lights the model like the room (`xr-environment`)
   * @param wallPlacement detects vertical surfaces instead of horizontal ones (`ar-placement="wall"`)
   * @return the session, or `null` when a system component is being installed first; try again when
   *   the activity resumes.
   * @throws SecurityException without the `CAMERA` permission
   * @throws UnsupportedOperationException when this phone turns out not to support AR
   */
  fun start(
    activity: Activity,
    renderer: ThreeLiveRenderer,
    listener: ThreeLiveAr.Listener,
    fixedScale: Boolean = false,
    roomLight: Boolean = true,
    wallPlacement: Boolean = false,
  ): ThreeLiveAr?
}

/** The AR implementation in use, in the same way as [ThreeLiveRenderers]. */
object ThreeLiveArs {
  @Volatile private var factory: ThreeLiveArFactory? = null

  /** Registers [arFactory], replacing any previous one. */
  @JvmStatic
  fun register(arFactory: ThreeLiveArFactory) {
    factory = arFactory
  }

  /** Removes the registered factory. */
  @JvmStatic
  fun clear() {
    factory = null
  }

  /**
   * Returns the registered factory. With none registered, first installs the ARCore one when the
   * `com.google.threelive:arcore` artifact is on the runtime classpath; otherwise returns `null`.
   */
  @JvmStatic
  fun installDefault(): ThreeLiveArFactory? {
    factory?.let {
      return it
    }
    try {
      Class.forName("com.google.threelive.arcore.ThreeLiveArCore").getMethod("install").invoke(null)
    } catch (_: ReflectiveOperationException) {
      // The optional ARCore artifact is not on the runtime classpath.
    }
    return factory
  }
}
