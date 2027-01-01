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

# Simulation package

**Experimental.** Interfaces may change in any release, so pin an exact version.

An optional package for factories, robotics, training, and games. `core` is a Rust library with
entities, a fixed 60 Hz clock, events, snapshots, seeded random numbers, and physics on
[Rapier](https://rapier.rs). The same code runs on Android and iOS, on the web as WebAssembly, and
in agent tools. It suits visualization and layout planning. It is not accurate enough to certify a
robot cell.

It is separate from Three-Live, which keeps its own basic physics and never loads Rapier.
`scripts/check_simulation_layers.sh` checks that in CI, and that this package contains no game
rules.

## A scene

```json
{
  "prefabs": [
    {"name": "ground", "body": "static",
     "collider": {"shape": "box", "size": [20, 1, 20], "offset": [0, -0.5, 0]}},
    {"name": "walker", "body": "character", "speed": 4, "jumpHeight": 1.2,
     "collider": {"shape": "capsule", "radius": 0.3, "height": 1.4}},
    {"name": "goal", "body": "trigger", "collider": {"shape": "sphere", "radius": 0.5}}
  ],
  "entities": [
    {"prefab": "ground"},
    {"prefab": "walker", "at": [0, 0, 0]},
    {"prefab": "goal", "at": [4, 0, 0], "name": "dock"}
  ]
}
```

- Meters and seconds, Y up, models face +Z, and a prefab's origin is at its feet. A collider without
  an `offset` stands on the origin.
- `body` is `static`, `dynamic`, `character` (at most one), `trigger`, or `none`, which skips
  physics altogether. Entities with `none` move at their velocity.
- An entity can also have a `rotation` (quaternion), a `scale` per axis, and a `source`, such as a
  file and line, which explanations mention.
- Scene options: `gravity` (9.81), `seed`, `capacity` (256), and `fallHeight` (-20).
- Mistakes are reported with what to change. See `core/src/scene.rs` for every field.

## Running it

Each tick reads the input and a list of commands (spawn, remove, place, set velocity), then reports
every entity and what happened: `jump`, `land`, `enter`, `exit`, `fell`, `spawned`.

| From | Use |
| :--- | :--- |
| Rust | `World` in `core/src/world.rs` |
| Kotlin, Swift, C | `core/include/three_live_sim.h`. The caller owns the shared buffer. |
| A script engine in another library | the function table in `core/src/kernels.rs` |
| Web, workers, Node | `web/src/simulation.ts` |

**Ticks are never skipped.** `advance` turns real time into ticks. If a device falls behind, the
extra time is dropped, so the simulation runs slower than real time but reaches the same result.

**Results repeat.** The same scene, seed, inputs, and commands give the same state on every
platform. CI compares state hashes from Linux (x86-64 and ARM), macOS, and WebAssembly.

**Why can't it get there?** `inspect` with `{"get": "reach", "target": "dock"}` compares a
character's jump with the heights and distances on the way:

> 'dock' can't be reached because 'platform' can't be: its top is 2.20 m above 'ground', and the
> highest jump is 1.80 m. Lower it by at least 0.40 m, raise jumpHeight, or add a step in between.

It doesn't look for walls or ceilings, so "reachable" still needs a run to prove it.

## Packages

Published with each Three-Live release after 2.3.0, under the same version number:

| Platform | Package |
| :--- | :--- |
| Web, Node | `three-live-simulation` on npm |
| Android | `com.github.google.three-live:simulation:v<version>` on JitPack |
| iOS, macOS | the `ThreeLiveSimulation` product of `https://github.com/google/three-live.git` |

On the web, load the WebAssembly file that comes with it:

```js
import {Simulation} from 'three-live-simulation';
import url from 'three-live-simulation/three_live_sim.wasm?url'; // Vite; others are similar

const simulation = await Simulation.load(fetch(url));
```

`simulation/build.sh web android ios host` builds them from source.

## Working on it

```bash
cargo test -p three-live-sim-core
cargo build --release -p three-live-sim-core --target wasm32-unknown-unknown
node simulation/web/tests/replay_test.mjs
cargo run --release -p three-live-sim-core --example bench
scripts/check_simulation_layers.sh
```

A change that affects results on purpose needs new hashes in `testdata/replay_hashes.json`.
