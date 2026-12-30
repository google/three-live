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

import com.google.ar.core.ArCoreApk.Availability
import org.junit.Assert.assertEquals
import org.junit.Test

class ArSupportTest {
  @Test
  fun offersArWhileArCoreIsStillFindingOut() {
    val offered = Availability.values().filter { ThreeLiveArSession.mayWork(it) }.toSet()
    assertEquals(
      setOf(
        Availability.UNKNOWN_CHECKING,
        Availability.SUPPORTED_NOT_INSTALLED,
        Availability.SUPPORTED_APK_TOO_OLD,
        Availability.SUPPORTED_INSTALLED,
      ),
      offered,
    )
  }
}
