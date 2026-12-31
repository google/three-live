<!--
Copyright 2026 Google LLC

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
-->

# Three-Live SceneCore adapter (Android XR)

Makes models with a `grab` trait movable in
[Jetpack SceneCore](https://developer.android.com/jetpack/androidx/releases/xr-scenecore),
and tells your app how each grab ended.

```kotlin
import androidx.xr.scenecore.Entity
import com.google.threelive.XRLiveNodeTraits
import com.google.threelive.XRLiveSceneCoreHelper
import com.google.threelive.scenecore.ThreeLiveGrabCancelReason
import com.google.threelive.scenecore.ThreeLiveGrabListener
import com.google.threelive.scenecore.ThreeLiveSceneCoreGrab

val grab = ThreeLiveSceneCoreGrab(xrSession, activity, object : ThreeLiveGrabListener {
    override fun onGrabEnd(entity: Entity, node: XRLiveNodeTraits) { /* the user let go */ }
    override fun onGrabCancel(entity: Entity, node: XRLiveNodeTraits, reason: ThreeLiveGrabCancelReason) {
        /* interrupted: reason.value is input-lost, session-hidden or session-end */
    }
})
XRLiveSceneCoreHelper.applyTraitsFromGlb(glb.byteBuffer, modelEntity, grab)

// When the content goes away:
grab.close()
```

The reasons match `xr-select-cancel` on the web.

## Limits

- The model moves as a whole, because `applyTraitsFromGlb` passes the same root entity for every
  node.
- Only the `grab` trait is handled. `scale` limits are not applied.
- It is not published to Maven yet.

## Build

This is a standalone Gradle build, because SceneCore 1.0.1 needs `compileSdk` 36 and AGP 8.9.1 or
newer. It needs Gradle 8.13 or newer and does not affect the other Android modules.

```bash
gradle -p mobile/android-scenecore testReleaseUnitTest assembleRelease
```
