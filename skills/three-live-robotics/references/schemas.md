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

# Robotics GLB (`extras.threeLive.robotics` v1) & `.tlrec` v1 Schemas

## 1. Coordinate Convention

- Robot internals remain in native right-handed **ROS REP-103 / MuJoCo Z-up** (`+X` forward, `+Y` left, `+Z` up).
- One root node (`extras.semanticType = "robotics.robot"`) carries the rigid ROS Z-up → glTF Y-up rotation quaternion `[-0.5, -0.5, -0.5, 0.5]` (`--front-axis z`, default; ROS `+X` → glTF `+Z`, `+Y` → `+X`, `+Z` → `+Y`). Standard glTF viewers show the robot upright with zero plugins.
- `extras.threeLive.robotics.sourceFrame`: `"ros-rep103"`. Binding a `ros-rep103` `basePoseTrack` to a robot root declaring any other `sourceFrame` is rejected on every platform.

## 2. GLB Node Metadata (`extras.threeLive.robotics` v1)

- **Robot root:** `extras.semanticType = "robotics.robot"`, `extras.semanticId = "<robot_id>"`, `extras.threeLive.robotics = { "version": 1, "sourceFormat": "urdf"|"mjcf", "sourceFrame": "ros-rep103" }`.
- **Link + Joint (`nodes[i]`):**
  - Child of parent link in `nodes[].children`; node TRS is the zero-pose joint origin.
  - `extras.semanticType = "robotics.link"`, `extras.semanticId = "<link_name>"`.
  - Visual children carry `extras.layer = "visual"`; optional collision children carry `extras.layer = "collision"` with `KHR_node_visibility: { visible: false }`.
  - `extras.threeLive.robotics.joint`:
    - `id`: unique non-empty string within the robot.
    - `kind`: `"fixed" | "revolute" | "continuous" | "prismatic"`.
    - `axis`: unit `[x, y, z]` in joint local frame (omitted for `"fixed"`).
    - `lower`, `upper`: finite bounds (`lower <= upper`, radians for `revolute`, meters for `prismatic`; omitted for `continuous` / `fixed`).
    - `default`: optional initial value (defaults to `0`, clamped when bounded).
    - `mimic`: optional `{ "joint": "<driver_id>", "multiplier": 1, "offset": 0 }` (acyclic; mimic joints always follow their driver during both posing and replay).
- **Named frames (`tool0`, `gripperframe`, MuJoCo `<site>`s):**
  - Child node with `extras.semanticType = "robotics.frame"` and `extras.threeLive.robotics = { "version": 1, "frame": true }` (also mirrored into parent link's `extras.frames`).

## 3. Embedded Recording Pointer (GLB `BIN` chunk)

```json
{
  "scenes": [
    {
      "extras": {
        "threeLive": {
          "robotics": {
            "recording": {
              "version": 1,
              "bufferView": 42,
              "byteLength": 8320
            }
          }
        }
      }
    }
  ]
}
```

- `bufferViews[42]` must reference inline GLB `buffer: 0` (no `uri`), be 4-byte aligned (8-byte aligned when emitted by `three-live-robotics mcap convert --embed-into`), and contain a complete `.tlrec` v1 binary container.

## 4. `.tlrec` v1 Binary Recording Container

### Fixed 16-Byte Header (little-endian)

| Offset | Type | Value |
| :--- | :--- | :--- |
| `0..4` | `[u8; 4]` | Magic `"TLRC"` |
| `4..6` | `u16` | Container version (`1`) |
| `6..8` | `u16` | Flags (`0`) |
| `8..12` | `u32` | `header_len` (UTF-8 JSON header, space-padded to 8-byte multiple, `<= 4 MiB`) |
| `12..16` | `u32` | `payload_len` (binary payload, zero-padded to 8-byte multiple; total file `<= 64 MiB`) |

### JSON Header

- `version`: `1`
- `sourceFormat`: non-empty string (`"ros2-mcap"`, `"safari-mcap"`, `"synthetic"`, ...)
- `startTimeNs`: optional canonical signed decimal `i64` string (Unix epoch nanoseconds)
- `durationNs`: `u64` (`<= 2^53 - 1` for exact JS `Number` parity)
- `metadata`: optional `{ taskId?, taskInstruction?, fixedFrame?, originOffsetRos?: [x, y, z] }`
- `timeTables`: array of `{ count, byteOffset, gaps: [[startNs, endNs], ...] }` pointing to strictly increasing `u64` nanosecond timestamps in payload (8-byte aligned).
- `jointTracks`: array of `{ jointId, timeTable, interpolation: "linear"|"step", valueType: "f32"|"f64", byteOffset }` (8-byte aligned). Multi-robot disambiguation uses `<robotId>/<jointId>`.
- `basePoseTracks`: array of `{ robotId, frame: "ros-rep103", timeTable, interpolation: "linear"|"step", byteOffset }` storing packed 7×`f64` (`[tx, ty, tz, qx, qy, qz, qw]`, 56 bytes/sample, 8-byte aligned). `"*"` binds to the sole robot on single-robot GLBs.
- `timelineGaps`: sorted disjoint `[{ startNs, endNs, kind: "all"|"partial" }]`.

## 5. Stateless Evaluation & Gap Semantics

Evaluation at any timestamp `t_ns` (clamped to `[0, durationNs]`) is a pure `O(log N)` function of `(recording, model, t_ns)`:

- **Before first sample (`t < ts[0]`):** track status = `no_data` (holds model default / identity base).
- **Exact sample (`t == ts[i]`):** track status = `valid` (returns `vals[i]`).
- **Between adjacent non-gap samples (`ts[i] < t < ts[i+1]`, `!gap_after[i]`):** track status = `valid` (`linear` scalar lerp / quaternion shortest-arc SLERP, or `step` holds `vals[i]`).
- **Inside explicit interior gap (`gap_after[i]`) or after last sample (`t > ts.last()`):** track status = `gap` — holds previous valid sample `vals[i]` without interpolating across missing data.
- **Overall status across bound tracks:** `valid` (all valid), `partial_gap` (mix of valid and gap/no_data), `all_gap` (0 valid, >=1 holding across a gap), `no_data` (0 valid, 0 holding across a gap, or 0 bound tracks).
- **Active gap:** matches the enclosing merged `timelineGaps` interval (`Partial` vs `All`), never an unmerged outer hull across staggered tracks.
