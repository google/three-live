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

## Resting on surfaces

If the grabbable node also has an `anchor` trait (`floor`, `wall`, `ceiling`, `table`, `horizontal`
or `vertical`), a model released near a matching surface rests on it. SceneCore finds the surface and
anchors the model there, so the model's entity gets an `AnchorSpace` as its parent.

- Pass a `GltfModelEntity` to `applyTraitsFromGlb`. SceneCore can't anchor other entities, so they
  move freely.
- Turn on `PlaneTrackingMode.HORIZONTAL_AND_VERTICAL` in the session's config, which needs the
  `SCENE_UNDERSTANDING_COARSE` permission. Without it, the model moves freely.

## Resizing with two hands

A model whose grabbable node has `grab: '2-hand'` or a `scale` trait can be resized with two hands,
within `scale.min` and `scale.max` (0.05 to 5 by default). It also moves with the hands, and keeps its
rotation. The grab ends when both hands have let go.

- Pass a `GltfModelEntity` to `applyTraitsFromGlb`. Other entities only move. If their node has a
  `scale` trait, SceneCore also resizes them with distance, outside the trait's range.
- A model that also has an `anchor` trait isn't resized, because SceneCore moves it.

## Limits

- The model moves as a whole, because `applyTraitsFromGlb` passes the same root entity for every
  node.
- Only `grab`, and `anchor` and `scale` on a grabbable node, are handled.

## Build

This module is part of the root Gradle build (`:mobile:android-scenecore`, `compileSdk` 36, requires Gradle 8.14+ / AGP 8.13+):

```bash
./gradlew :mobile:android-scenecore:testReleaseUnitTest :mobile:android-scenecore:assembleRelease
```
