# Third-Party Notices

This project bundles or depends on the following open-source software:

---

## Three.js (`r171` / `0.171.0`)

- **Project:** https://threejs.org / https://github.com/mrdoob/three.js
- **License:** MIT License
- **Usage:** Headless scene graph, math, geometry, material, animation, light, camera, and curve modules (`three/src/*`, excluding `renderers/`, `audio/`, and `loaders/`) are bundled at build time into the Three-Live authoring compiler.

```text
The MIT License

Copyright © 2010-2024 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

---

## TheRobotStudio SO-ARM100 / SO-101 Robot Model

- **Project:** https://github.com/TheRobotStudio/SO-ARM100
- **License:** Apache License 2.0
- **Usage:** The interactive robotics demo asset at `examples/robotics/assets/so101.glb` is derived from `Simulation/SO101/so101_new_calib.xml` and its STL meshes in `TheRobotStudio/SO-ARM100`, converted to glTF 2.0 with `extras.threeLive.robotics` v1 metadata and lightly simplified for web/mobile streaming.

```text
Copyright TheRobotStudio

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

---

## Rapier, Parry, Nalgebra, Simba, and Glamx

- **Project:** https://rapier.rs / https://github.com/dimforge
- **License:** Apache License 2.0
- **Usage:** Compiled into the optional simulation package only (`simulation/`: `three-live-simulation` on npm, `simulation` on JitPack, and `ThreeLiveSimulation` in Swift). Its other Rust dependencies, listed in `Cargo.lock`, are available under the MIT, Apache 2.0, Zlib, or Unlicense licenses.
