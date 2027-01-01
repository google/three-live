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

# Prefab renderers (experimental)

Draws many copies of a few models ("prefabs") at positions you pass each frame. Use it when your own code, such as a game or a simulation, decides where things are. It is separate from `<three-live>` and runs no scripts. The API may change in any release.

| Platform | Class | Models | Package |
| :--- | :--- | :--- | :--- |
| Web (WebGL2) | `PrefabView` | GLB | `three-live/prefabs`, or `three-live-prefabs.min.js` (global `ThreeLivePrefabs`) |
| Android (Filament) | `PrefabRenderer` | GLB | `com.google.threelive:filament` |
| iOS, macOS, tvOS 26 (RealityKit) | `PrefabRenderer` | USDZ | `ThreeLiveRuntime` |

RealityKit can't read GLB, so convert iOS models when you build your app: `three-live-cli convert model.glb -o model.usdz`. visionOS isn't supported.

## Input

**Models** are in meters, Y up, facing +Z, with the origin at the feet. A model's place in the list you load is its prefab index. Loading again replaces all of them. If a model fails to load, the earlier ones stay.

**Poses** are 32-bit floats, 12 per slot:

| Float | Meaning |
| :--- | :--- |
| 0 | Prefab index + 1, or 0 if the slot is empty |
| 1 | Generation: change it when a different object takes over the slot. Not used yet. |
| 2–4 | Position x, y, z |
| 5–8 | Rotation as a unit quaternion x, y, z, w |
| 9–11 | Scale x, y, z. Must be positive. |

Poses are drawn exactly as given, so smooth them first if you need to. The number of slots can change every frame. A slot isn't drawn if its prefab index is unknown or one of its numbers isn't finite.

**Camera** is 7 floats: position x, y, z, the point to look at x, y, z, and the vertical field of view in degrees. When the camera looks straight down, -Z is at the top of the screen. It draws from 0.1 m to 500 m away.

## Web

```js
import {PrefabView} from 'three-live/prefabs';

const view = new PrefabView(canvas);
view.resize(canvas.clientWidth, canvas.clientHeight, devicePixelRatio);
await view.load([heroGlb, gemGlb]); // ArrayBuffer or Uint8Array

const poses = new Float32Array([
  1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, // heroGlb at the origin
  2, 1, 2, 0, 0, 0, 0, 0, 1, 1, 1, 1, // gemGlb, 2 m to the right
]);
requestAnimationFrame(function frame() {
  view.draw(poses, [0, 5, 9, 0, 0.5, 0, 45]);
  requestAnimationFrame(frame);
});
```

`snapshot()` draws the last frame again and returns it as a PNG data URL. Options are `shadows`, `antialias`, and `preserveDrawingBuffer`. The bundle includes its own copy of three.js.

## Android

```kotlin
val renderer = PrefabRenderer()
renderer.load(listOf(heroGlb, gemGlb)) // ByteArray

// In your SurfaceHolder.Callback:
override fun surfaceCreated(holder: SurfaceHolder) = renderer.setSurface(holder.surface)
override fun surfaceChanged(holder: SurfaceHolder, format: Int, w: Int, h: Int) = renderer.resize(w, h)
override fun surfaceDestroyed(holder: SurfaceHolder) = renderer.setSurface(null)

// In your Choreographer callback:
renderer.draw(poses, camera, frameTimeNanos) // FloatBuffer or FloatArray, and a FloatArray
```

Make every call on the same thread. `load` blocks while textures decode.

## iOS

```swift
let renderer = PrefabRenderer()
container.addSubview(renderer.view)
renderer.view.frame = container.bounds
try await renderer.load(contentsOf: [heroUSDZ, gemUSDZ])

// In your CADisplayLink callback. Use UnsafeBufferPointer<Float> or [Float].
renderer.draw(poses: poses, camera: camera)
```

RealityKit renders on its own display loop. If you stop calling `draw`, the picture freezes but the GPU keeps working. Remove `view` from its window to stop it.

## Everywhere

- `setBackground` sets the sky color, and `dispose` frees everything.
- To pause on web and Android, stop calling `draw`.
- There is one directional light, a soft studio environment, and one shadow. Pass `shadows: false` to turn the shadow off. The lights are matched between web and Android by calculation. RealityKit uses its own environment, so colors differ a little there.
- Animations aren't played. Lights stored in a GLB are ignored.
- A GLB must contain its textures and buffers, and can't use `EXT_mesh_gpu_instancing`. On web it also can't use Draco, meshopt, or KTX2 compression.
- All copies of a mesh are one draw call on web. Filament and RealityKit decide for themselves when to merge copies.
