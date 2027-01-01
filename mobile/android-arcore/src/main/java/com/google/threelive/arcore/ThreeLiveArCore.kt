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

import android.app.Activity
import android.content.Context
import com.google.threelive.ThreeLiveAr
import com.google.threelive.ThreeLiveArFactory
import com.google.threelive.ThreeLiveArs
import com.google.threelive.ThreeLiveRenderer
import com.google.threelive.filament.ThreeLiveFilamentRenderer

/** Registers ARCore as the [ThreeLiveArs] implementation. Works with the Filament renderer. */
object ThreeLiveArCore : ThreeLiveArFactory {
  @JvmStatic
  fun install() {
    ThreeLiveArs.register(this)
  }

  override fun isSupported(context: Context, renderer: ThreeLiveRenderer): Boolean =
    renderer is ThreeLiveFilamentRenderer && ThreeLiveArSession.isSupported(context)

  override fun start(
    activity: Activity,
    renderer: ThreeLiveRenderer,
    listener: ThreeLiveAr.Listener,
    fixedScale: Boolean,
    roomLight: Boolean,
    wallPlacement: Boolean,
  ): ThreeLiveAr? {
    val filament =
      renderer as? ThreeLiveFilamentRenderer
        ?: throw UnsupportedOperationException("AR needs the Filament renderer.")
    return ThreeLiveArSession.start(
      activity,
      filament,
      listener,
      fixedScale,
      roomLight,
      wallPlacement,
    )
  }
}
