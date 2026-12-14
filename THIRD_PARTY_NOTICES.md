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

## Path tracer bundles (`three-live-pathtracer-webgpu.min.js`, `three-live-pathtracer-webgl.min.js`)

The opt-in Web path tracer backend bundles include the following MIT-licensed
packages (full license text identical to the MIT License above, with the
copyright lines below):

| Package | Version | Bundle | Copyright |
| --- | --- | --- | --- |
| [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer) | `0.0.31` | WebGPU | Copyright (c) 2021 Garrett Johnson |
| [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer) | `0.0.28` | WebGL | Copyright (c) 2021 Garrett Johnson |
| [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | `0.10.1` | WebGPU, WebGL | Copyright (c) 2018 Garrett Johnson |
| [oidn-webgpu](https://github.com/pissang/oidn-webgpu) | `0.6.2` | WebGPU | Copyright (c) 2024 pissang |
| [@petamoriken/float16](https://github.com/petamoriken/float16) (via oidn-webgpu) | `3.9.3` | WebGPU | Copyright (c) 2017-2025 Kenta Moriuchi |

Both backend bundles also inline three-mesh-bvh's pre-built BVH worker script
(`generateMeshBVH.bundled.worker.js`, three-mesh-bvh `0.10.1` with three.js
`r185` included; both MIT, copyrights above), started from a Blob URL.

`oidn-webgpu`'s TZA weight-file parser (`lib/tza.js`, bundled in the WebGPU
backend) is derived from Intel Open Image Denoise: Copyright 2018 Intel
Corporation, licensed under the Apache License, Version 2.0
(https://www.apache.org/licenses/LICENSE-2.0).

## Open Image Denoise weights (fetched at runtime, not bundled)

- **Project:** https://github.com/RenderKit/oidn-weights (npm mirror `oidn-weights@2.3.0-1`)
- **License:** Apache License 2.0 (Intel® Open Image Denoise weights)
- **Usage:** When a WebGPU photo is denoised, `rt_hdr_alb_nrm.tza` is downloaded
  from jsDelivr (or a host-configured URL), verified against a pinned SHA-256,
  and used by `oidn-webgpu`. The weights are not redistributed in this package.
