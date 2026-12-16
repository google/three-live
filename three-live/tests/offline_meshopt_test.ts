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

import {
  CompressionLoaderManager,
  detectCompressionExtensions,
} from '../src/compression-loaders';
import {parseGLB} from '../src/glb-utils';
import {
  decodeMeshoptBufferViews,
  disableOfflineMeshoptDecoder,
  enableOfflineMeshoptDecoder,
  isOfflineMeshoptDecoderEnabled,
  offlineMeshoptDecoder,
} from '../src/meshopt';
import {resolveMeshLayerName} from '../src/plugins/layers';
import {extractMeshesFromGLB, glbToUSDZ} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

// Real 1x2x3 BoxGeometry GLB compressed by `three-live-cli convert --compress meshopt`
// (`KHR_mesh_quantization` + `EXT_meshopt_compression`: TRIANGLES, ATTRIBUTES, OCTAHEDRAL normals).
const RUST_MESHOPT_BOX_GLB_B64 =
  'Z2xURgIAAAB8CQAANAgAAEpTT057ImFjY2Vzc29ycyI6W3siYnVmZmVyVmlldyI6MCwiYnl0ZU9mZnNldCI6MCwiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjM2LCJ0eXBlIjoiU0NBTEFSIn0seyJidWZmZXJWaWV3IjoxLCJieXRlT2Zmc2V0IjowLCJjb21wb25lbnRUeXBlIjo1MTIyLCJjb3VudCI6MjQsIm1heCI6WzEwOTIyLDIxODQ1LDMyNzY3XSwibWluIjpbLTEwOTIyLC0yMTg0NSwtMzI3NjddLCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MiwiYnl0ZU9mZnNldCI6MCwiY29tcG9uZW50VHlwZSI6NTEyMCwiY291bnQiOjI0LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MywiYnl0ZU9mZnNldCI6MCwiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjI0LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMiJ9XSwiYXNzZXQiOnsiZXh0cmFzIjp7ImVudmlyb25tZW50SW50ZW5zaXR5IjoxfSwiZ2VuZXJhdG9yIjoiVGhyZWVMaXZlQ29udmVydCIsInZlcnNpb24iOiIyLjAifSwiYnVmZmVyVmlld3MiOlt7ImJ1ZmZlciI6MSwiYnl0ZUxlbmd0aCI6NzIsImJ5dGVPZmZzZXQiOjAsImV4dGVuc2lvbnMiOnsiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iOnsiYnVmZmVyIjowLCJieXRlTGVuZ3RoIjoyOSwiYnl0ZU9mZnNldCI6MCwiYnl0ZVN0cmlkZSI6MiwiY291bnQiOjM2LCJtb2RlIjoiVFJJQU5HTEVTIn19LCJ0YXJnZXQiOjM0OTYzfSx7ImJ1ZmZlciI6MSwiYnl0ZUxlbmd0aCI6MTkyLCJieXRlT2Zmc2V0Ijo3MiwiYnl0ZVN0cmlkZSI6OCwiZXh0ZW5zaW9ucyI6eyJFWFRfbWVzaG9wdF9jb21wcmVzc2lvbiI6eyJidWZmZXIiOjAsImJ5dGVMZW5ndGgiOjEzNSwiYnl0ZU9mZnNldCI6MzIsImJ5dGVTdHJpZGUiOjgsImNvdW50IjoyNCwibW9kZSI6IkFUVFJJQlVURVMifX0sInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjoxLCJieXRlTGVuZ3RoIjo5NiwiYnl0ZU9mZnNldCI6MjY0LCJieXRlU3RyaWRlIjo0LCJleHRlbnNpb25zIjp7IkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIjp7ImJ1ZmZlciI6MCwiYnl0ZUxlbmd0aCI6NjAsImJ5dGVPZmZzZXQiOjE2OCwiYnl0ZVN0cmlkZSI6NCwiY291bnQiOjI0LCJmaWx0ZXIiOiJPQ1RBSEVEUkFMIiwibW9kZSI6IkFUVFJJQlVURVMifX0sInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjoxLCJieXRlTGVuZ3RoIjo5NiwiYnl0ZU9mZnNldCI6MzYwLCJieXRlU3RyaWRlIjo0LCJleHRlbnNpb25zIjp7IkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIjp7ImJ1ZmZlciI6MCwiYnl0ZUxlbmd0aCI6NjksImJ5dGVPZmZzZXQiOjIyOCwiYnl0ZVN0cmlkZSI6NCwiY291bnQiOjI0LCJtb2RlIjoiQVRUUklCVVRFUyJ9fSwidGFyZ2V0IjozNDk2Mn1dLCJidWZmZXJzIjpbeyJieXRlTGVuZ3RoIjoyOTd9LHsiYnl0ZUxlbmd0aCI6NDU2LCJleHRlbnNpb25zIjp7IkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIjp7ImZhbGxiYWNrIjp0cnVlfX19XSwiZXh0ZW5zaW9uc1JlcXVpcmVkIjpbIktIUl9tZXNoX3F1YW50aXphdGlvbiIsIkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIl0sImV4dGVuc2lvbnNVc2VkIjpbIktIUl9tZXNoX3F1YW50aXphdGlvbiIsIkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIl0sIm1hdGVyaWFscyI6W3siZG91YmxlU2lkZWQiOnRydWUsIm5hbWUiOiIiLCJwYnJNZXRhbGxpY1JvdWdobmVzcyI6eyJiYXNlQ29sb3JGYWN0b3IiOlswLjAzMzEwNDc2NjU2NTE1MjA4NiwwLjEzMjg2ODMyMTU0NDE0NjI3LDAuMzE4NTQ2Nzc4MTE0MzUzNTYsMV0sIm1ldGFsbGljRmFjdG9yIjowLCJyb3VnaG5lc3NGYWN0b3IiOjAuNH19XSwibWVzaGVzIjpbeyJuYW1lIjoiTWVzaG9wdEJveCIsInByaW1pdGl2ZXMiOlt7ImF0dHJpYnV0ZXMiOnsiTk9STUFMIjoyLCJQT1NJVElPTiI6MSwiVEVYQ09PUkRfMCI6M30sImluZGljZXMiOjAsIm1hdGVyaWFsIjowfV19XSwibm9kZXMiOlt7Im1lc2giOjAsIm5hbWUiOiJNZXNob3B0Qm94Iiwic2NhbGUiOlsxLjUsMS41LDEuNV0sInRyYW5zbGF0aW9uIjpbMC4wLDAuMCwwLjBdfV0sInNjZW5lIjowLCJzY2VuZXMiOlt7Im5hbWUiOiJTY2VuZSIsIm5vZGVzIjpbMF19XX0sAQAAQklOAOHwAPAA8ADwAPAA8AAAdodWZ3iphmWJaJgBaQAAAAAAoAUz8/MzqKeop6inqKeop8DAAACopwUz8/MzqqmqqaqpqqmqqcDAAACqqQUMzADAq6yrrAzMAACrrKsFDMwAwKmqqaoMzAAAqaqpCQDAzAwEAwQDBANDBAAAAAAFAIBIBCGSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFbVq6r/fwAAAKAFAMDAAP79wMAAAP4EBQDAAMD+BMAAAAD+AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB/AKAFEhISEhISAAAFEhISEhISAAAFBISEhISEAAAFBISEhISEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';

// Real 6-mesh (BoxA, BoxB, OddConeA, OddConeB, CylA, CylB) GLB compressed with P5a same-stride
// bufferView pooling (24 accessors -> 4 pooled EXT_meshopt_compression BVs, incl. OCTAHEDRAL
// normals, 0xfe 0x00 index reset, and 6-byte odd-count u16 TRIANGLES alignment padding).
const RUST_POOLED_MESHOPT_GLB_B64 =
  'Z2xURgIAAABsGQAAcBQAAEpTT057ImFjY2Vzc29ycyI6W3siYnVmZmVyVmlldyI6MywiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjM2LCJ0eXBlIjoiU0NBTEFSIn0seyJidWZmZXJWaWV3IjoyLCJjb21wb25lbnRUeXBlIjo1MTIyLCJjb3VudCI6MjQsIm1heCI6WzEwOTIyLDIxODQ1LDMyNzY3XSwibWluIjpbLTEwOTIyLC0yMTg0NSwtMzI3NjddLCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MSwiY29tcG9uZW50VHlwZSI6NTEyMCwiY291bnQiOjI0LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MCwiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjI0LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMiJ9LHsiYnVmZmVyVmlldyI6MywiYnl0ZU9mZnNldCI6NzIsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50IjozNiwidHlwZSI6IlNDQUxBUiJ9LHsiYnVmZmVyVmlldyI6MiwiYnl0ZU9mZnNldCI6MTkyLCJjb21wb25lbnRUeXBlIjo1MTIyLCJjb3VudCI6MjQsIm1heCI6WzMyNzY3LDE2Mzg0LDE2Mzg0XSwibWluIjpbLTMyNzY3LC0xNjM4NCwtMTYzODRdLCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MSwiYnl0ZU9mZnNldCI6OTYsImNvbXBvbmVudFR5cGUiOjUxMjAsImNvdW50IjoyNCwibm9ybWFsaXplZCI6dHJ1ZSwidHlwZSI6IlZFQzMifSx7ImJ1ZmZlclZpZXciOjAsImJ5dGVPZmZzZXQiOjk2LCJjb21wb25lbnRUeXBlIjo1MTIzLCJjb3VudCI6MjQsIm5vcm1hbGl6ZWQiOnRydWUsInR5cGUiOiJWRUMyIn0seyJidWZmZXJWaWV3IjozLCJieXRlT2Zmc2V0Ijo1MjgsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50Ijo5LCJ0eXBlIjoiU0NBTEFSIn0seyJidWZmZXJWaWV3IjoyLCJieXRlT2Zmc2V0IjozODQsImNvbXBvbmVudFR5cGUiOjUxMjIsImNvdW50Ijo4LCJtYXgiOlsxODkxOCwzMjc2NywxNjM4NF0sIm1pbiI6Wy0xODkxOCwtMzI3NjcsLTE2Mzg0XSwibm9ybWFsaXplZCI6dHJ1ZSwidHlwZSI6IlZFQzMifSx7ImJ1ZmZlclZpZXciOjEsImJ5dGVPZmZzZXQiOjE5MiwiY29tcG9uZW50VHlwZSI6NTEyMCwiY291bnQiOjgsIm5vcm1hbGl6ZWQiOnRydWUsInR5cGUiOiJWRUMzIn0seyJidWZmZXJWaWV3IjowLCJieXRlT2Zmc2V0IjoxOTIsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50Ijo4LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMiJ9LHsiYnVmZmVyVmlldyI6MywiYnl0ZU9mZnNldCI6NTUyLCJjb21wb25lbnRUeXBlIjo1MTIzLCJjb3VudCI6OSwidHlwZSI6IlNDQUxBUiJ9LHsiYnVmZmVyVmlldyI6MiwiYnl0ZU9mZnNldCI6NDQ4LCJjb21wb25lbnRUeXBlIjo1MTIyLCJjb3VudCI6OCwibWF4IjpbMjI3MDIsMzI3NjcsMTk2NjBdLCJtaW4iOlstMjI3MDIsLTMyNzY3LC0xOTY2MF0sIm5vcm1hbGl6ZWQiOnRydWUsInR5cGUiOiJWRUMzIn0seyJidWZmZXJWaWV3IjoxLCJieXRlT2Zmc2V0IjoyMjQsImNvbXBvbmVudFR5cGUiOjUxMjAsImNvdW50Ijo4LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MCwiYnl0ZU9mZnNldCI6MjI0LCJjb21wb25lbnRUeXBlIjo1MTIzLCJjb3VudCI6OCwibm9ybWFsaXplZCI6dHJ1ZSwidHlwZSI6IlZFQzIifSx7ImJ1ZmZlclZpZXciOjMsImJ5dGVPZmZzZXQiOjE0NCwiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjk2LCJ0eXBlIjoiU0NBTEFSIn0seyJidWZmZXJWaWV3IjoyLCJieXRlT2Zmc2V0Ijo1MTIsImNvbXBvbmVudFR5cGUiOjUxMjIsImNvdW50IjozNCwibWF4IjpbMzI3NjcsMzI3NjcsMzI3NjddLCJtaW4iOlstMzI3NjcsLTMyNzY3LC0zMjc2N10sIm5vcm1hbGl6ZWQiOnRydWUsInR5cGUiOiJWRUMzIn0seyJidWZmZXJWaWV3IjoxLCJieXRlT2Zmc2V0IjoyNTYsImNvbXBvbmVudFR5cGUiOjUxMjAsImNvdW50IjozNCwibm9ybWFsaXplZCI6dHJ1ZSwidHlwZSI6IlZFQzMifSx7ImJ1ZmZlclZpZXciOjAsImJ5dGVPZmZzZXQiOjI1NiwiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjM0LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMiJ9LHsiYnVmZmVyVmlldyI6MywiYnl0ZU9mZnNldCI6MzM2LCJjb21wb25lbnRUeXBlIjo1MTIzLCJjb3VudCI6OTYsInR5cGUiOiJTQ0FMQVIifSx7ImJ1ZmZlclZpZXciOjIsImJ5dGVPZmZzZXQiOjc4NCwiY29tcG9uZW50VHlwZSI6NTEyMiwiY291bnQiOjM0LCJtYXgiOlszMjc2NywzMjc2NywzMjc2N10sIm1pbiI6Wy0zMjc2NywtMzI3NjcsLTMyNzY3XSwibm9ybWFsaXplZCI6dHJ1ZSwidHlwZSI6IlZFQzMifSx7ImJ1ZmZlclZpZXciOjEsImJ5dGVPZmZzZXQiOjM5MiwiY29tcG9uZW50VHlwZSI6NTEyMCwiY291bnQiOjM0LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MCwiYnl0ZU9mZnNldCI6MzkyLCJjb21wb25lbnRUeXBlIjo1MTIzLCJjb3VudCI6MzQsIm5vcm1hbGl6ZWQiOnRydWUsInR5cGUiOiJWRUMyIn1dLCJhc3NldCI6eyJleHRyYXMiOnsiZW52aXJvbm1lbnRJbnRlbnNpdHkiOjF9LCJnZW5lcmF0b3IiOiJUaHJlZUxpdmVDb252ZXJ0IiwidmVyc2lvbiI6IjIuMCJ9LCJidWZmZXJWaWV3cyI6W3siYnVmZmVyIjoxLCJieXRlTGVuZ3RoIjo1MjgsImJ5dGVPZmZzZXQiOjAsImJ5dGVTdHJpZGUiOjQsImV4dGVuc2lvbnMiOnsiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iOnsiYnVmZmVyIjowLCJieXRlTGVuZ3RoIjoyNTMsImJ5dGVPZmZzZXQiOjAsImJ5dGVTdHJpZGUiOjQsImNvdW50IjoxMzIsIm1vZGUiOiJBVFRSSUJVVEVTIn19LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MSwiYnl0ZUxlbmd0aCI6NTI4LCJieXRlT2Zmc2V0Ijo1MjgsImJ5dGVTdHJpZGUiOjQsImV4dGVuc2lvbnMiOnsiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iOnsiYnVmZmVyIjowLCJieXRlTGVuZ3RoIjoyMzgsImJ5dGVPZmZzZXQiOjI1NiwiYnl0ZVN0cmlkZSI6NCwiY291bnQiOjEzMiwiZmlsdGVyIjoiT0NUQUhFRFJBTCIsIm1vZGUiOiJBVFRSSUJVVEVTIn19LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MSwiYnl0ZUxlbmd0aCI6MTA1NiwiYnl0ZU9mZnNldCI6MTA1NiwiYnl0ZVN0cmlkZSI6OCwiZXh0ZW5zaW9ucyI6eyJFWFRfbWVzaG9wdF9jb21wcmVzc2lvbiI6eyJidWZmZXIiOjAsImJ5dGVMZW5ndGgiOjU3NSwiYnl0ZU9mZnNldCI6NDk2LCJieXRlU3RyaWRlIjo4LCJjb3VudCI6MTMyLCJtb2RlIjoiQVRUUklCVVRFUyJ9fSwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjEsImJ5dGVMZW5ndGgiOjU3MCwiYnl0ZU9mZnNldCI6MjExMiwiZXh0ZW5zaW9ucyI6eyJFWFRfbWVzaG9wdF9jb21wcmVzc2lvbiI6eyJidWZmZXIiOjAsImJ5dGVMZW5ndGgiOjE3MywiYnl0ZU9mZnNldCI6MTA3MiwiYnl0ZVN0cmlkZSI6MiwiY291bnQiOjI4NSwibW9kZSI6IlRSSUFOR0xFUyJ9fSwidGFyZ2V0IjozNDk2M31dLCJidWZmZXJzIjpbeyJieXRlTGVuZ3RoIjoxMjQ1fSx7ImJ5dGVMZW5ndGgiOjI2ODIsImV4dGVuc2lvbnMiOnsiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iOnsiZmFsbGJhY2siOnRydWV9fX1dLCJleHRlbnNpb25zUmVxdWlyZWQiOlsiS0hSX21lc2hfcXVhbnRpemF0aW9uIiwiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iXSwiZXh0ZW5zaW9uc1VzZWQiOlsiS0hSX21lc2hfcXVhbnRpemF0aW9uIiwiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iXSwibWF0ZXJpYWxzIjpbeyJkb3VibGVTaWRlZCI6dHJ1ZSwibmFtZSI6IiIsInBick1ldGFsbGljUm91Z2huZXNzIjp7ImJhc2VDb2xvckZhY3RvciI6WzAuMDU3ODA1NDMwMTgzNzkyNjk0LDAuMTg0NDc0OTk0NDkwMDMwMSwwLjQwMTk3Nzc3OTgyMTk0NjYsMV0sIm1ldGFsbGljRmFjdG9yIjowLCJyb3VnaG5lc3NGYWN0b3IiOjAuNH19XSwibWVzaGVzIjpbeyJuYW1lIjoiQm94QSIsInByaW1pdGl2ZXMiOlt7ImF0dHJpYnV0ZXMiOnsiTk9STUFMIjoyLCJQT1NJVElPTiI6MSwiVEVYQ09PUkRfMCI6M30sImluZGljZXMiOjAsIm1hdGVyaWFsIjowfV19LHsibmFtZSI6IkJveEIiLCJwcmltaXRpdmVzIjpbeyJhdHRyaWJ1dGVzIjp7Ik5PUk1BTCI6NiwiUE9TSVRJT04iOjUsIlRFWENPT1JEXzAiOjd9LCJpbmRpY2VzIjo0LCJtYXRlcmlhbCI6MH1dfSx7Im5hbWUiOiJPZGRDb25lQSIsInByaW1pdGl2ZXMiOlt7ImF0dHJpYnV0ZXMiOnsiTk9STUFMIjoxMCwiUE9TSVRJT04iOjksIlRFWENPT1JEXzAiOjExfSwiaW5kaWNlcyI6OCwibWF0ZXJpYWwiOjB9XX0seyJuYW1lIjoiT2RkQ29uZUIiLCJwcmltaXRpdmVzIjpbeyJhdHRyaWJ1dGVzIjp7Ik5PUk1BTCI6MTQsIlBPU0lUSU9OIjoxMywiVEVYQ09PUkRfMCI6MTV9LCJpbmRpY2VzIjoxMiwibWF0ZXJpYWwiOjB9XX0seyJuYW1lIjoiQ3lsQSIsInByaW1pdGl2ZXMiOlt7ImF0dHJpYnV0ZXMiOnsiTk9STUFMIjoxOCwiUE9TSVRJT04iOjE3LCJURVhDT09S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';

// Real P5b static-batched + P5a pooled meshopt GLB emitted by
// `three-live-cli convert --batch-static=merge --compress=meshopt`:
// 2 Walls boxes (one mirrored scale.x=-1) -> Batch_Walls_mat0_0 (node 7),
// 2 Trim boxes -> Batch_Trim_mat1_0 (node 6), and excluded interactive DoorPivot/DoorLeaf
// preserved at original node indices 4 & 5 with pruned `{}` stubs at 0..3.
const RUST_BATCHED_MESHOPT_GLB_B64 =
  'Z2xURgIAAACIFgAALBIAAEpTT057ImFjY2Vzc29ycyI6W3siYnVmZmVyVmlldyI6MywiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjM2LCJ0eXBlIjoiU0NBTEFSIn0seyJidWZmZXJWaWV3Ijo0LCJjb21wb25lbnRUeXBlIjo1MTIyLCJjb3VudCI6MjQsIm1heCI6WzE0NTYzLDMyNzY3LDkxMF0sIm1pbiI6Wy0xNDU2MywtMzI3NjcsLTkxMF0sIm5vcm1hbGl6ZWQiOnRydWUsInR5cGUiOiJWRUMzIn0seyJidWZmZXJWaWV3IjoxLCJjb21wb25lbnRUeXBlIjo1MTIwLCJjb3VudCI6MjQsIm5vcm1hbGl6ZWQiOnRydWUsInR5cGUiOiJWRUMzIn0seyJidWZmZXJWaWV3IjowLCJjb21wb25lbnRUeXBlIjo1MTIzLCJjb3VudCI6MjQsIm5vcm1hbGl6ZWQiOnRydWUsInR5cGUiOiJWRUMyIn0seyJidWZmZXJWaWV3IjoxLCJieXRlT2Zmc2V0Ijo5NiwiY29tcG9uZW50VHlwZSI6NTEyMCwiY291bnQiOjQ4LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MiwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjQ4LCJtYXgiOlsxLjIwMDAwMDA0NzY4MzcxNTgsMC4yMDAwMDAwMDI5ODAyMzIyNCwxLjEwMDAwMDAyMzg0MTg1OF0sIm1pbiI6Wy0xLjIwMDAwMDA0NzY4MzcxNTgsLTEuNDkwMTE2MTQxNTg5MjI2ZS05LDAuODk5OTk5OTc2MTU4MTQyMV0sInR5cGUiOiJWRUMzIn0seyJidWZmZXJWaWV3IjowLCJieXRlT2Zmc2V0Ijo5NiwiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjQ4LCJub3JtYWxpemVkIjp0cnVlLCJ0eXBlIjoiVkVDMiJ9LHsiYnVmZmVyVmlldyI6MywiYnl0ZU9mZnNldCI6NzIsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50Ijo3MiwidHlwZSI6IlNDQUxBUiJ9LHsiYnVmZmVyVmlldyI6MSwiYnl0ZU9mZnNldCI6Mjg4LCJjb21wb25lbnRUeXBlIjo1MTIwLCJjb3VudCI6NDgsIm5vcm1hbGl6ZWQiOnRydWUsInR5cGUiOiJWRUMzIn0seyJidWZmZXJWaWV3IjoyLCJieXRlT2Zmc2V0Ijo1NzYsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijo0OCwibWF4IjpbMi41LDIuMCwwLjEwMDAwMDAwMTQ5MDExNjEyXSwibWluIjpbLTIuNSwwLjAsLTAuMTAwMDAwMDAxNDkwMTE2MTJdLCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6MCwiYnl0ZU9mZnNldCI6Mjg4LCJjb21wb25lbnRUeXBlIjo1MTIzLCJjb3VudCI6NDgsIm5vcm1hbGl6ZWQiOnRydWUsInR5cGUiOiJWRUMyIn0seyJidWZmZXJWaWV3IjozLCJieXRlT2Zmc2V0IjoyMTYsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50Ijo3MiwidHlwZSI6IlNDQUxBUiJ9XSwiYXNzZXQiOnsiZXh0cmFzIjp7ImVudmlyb25tZW50SW50ZW5zaXR5IjoxfSwiZ2VuZXJhdG9yIjoiVGhyZWVMaXZlQ29udmVydCIsInZlcnNpb24iOiIyLjAifSwiYnVmZmVyVmlld3MiOlt7ImJ1ZmZlciI6MSwiYnl0ZUxlbmd0aCI6NDgwLCJieXRlT2Zmc2V0IjowLCJieXRlU3RyaWRlIjo0LCJleHRlbnNpb25zIjp7IkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIjp7ImJ1ZmZlciI6MCwiYnl0ZUxlbmd0aCI6MTY5LCJieXRlT2Zmc2V0IjowLCJieXRlU3RyaWRlIjo0LCJjb3VudCI6MTIwLCJtb2RlIjoiQVRUUklCVVRFUyJ9fSwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjEsImJ5dGVMZW5ndGgiOjQ4MCwiYnl0ZU9mZnNldCI6NDgwLCJieXRlU3RyaWRlIjo0LCJleHRlbnNpb25zIjp7IkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIjp7ImJ1ZmZlciI6MCwiYnl0ZUxlbmd0aCI6MTQ0LCJieXRlT2Zmc2V0IjoxNzIsImJ5dGVTdHJpZGUiOjQsImNvdW50IjoxMjAsImZpbHRlciI6Ik9DVEFIRURSQUwiLCJtb2RlIjoiQVRUUklCVVRFUyJ9fSwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjEsImJ5dGVMZW5ndGgiOjExNTIsImJ5dGVPZmZzZXQiOjk2MCwiYnl0ZVN0cmlkZSI6MTIsImV4dGVuc2lvbnMiOnsiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iOnsiYnVmZmVyIjowLCJieXRlTGVuZ3RoIjo0NzAsImJ5dGVPZmZzZXQiOjMxNiwiYnl0ZVN0cmlkZSI6MTIsImNvdW50Ijo5NiwibW9kZSI6IkFUVFJJQlVURVMifX0sInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjoxLCJieXRlTGVuZ3RoIjozNjAsImJ5dGVPZmZzZXQiOjIxMTIsImV4dGVuc2lvbnMiOnsiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iOnsiYnVmZmVyIjowLCJieXRlTGVuZ3RoIjoxMDYsImJ5dGVPZmZzZXQiOjc4OCwiYnl0ZVN0cmlkZSI6MiwiY291bnQiOjE4MCwibW9kZSI6IlRSSUFOR0xFUyJ9fSwidGFyZ2V0IjozNDk2M30seyJidWZmZXIiOjAsImJ5dGVMZW5ndGgiOjE5MiwiYnl0ZU9mZnNldCI6ODk2LCJieXRlU3RyaWRlIjo4LCJ0YXJnZXQiOjM0OTYyfV0sImJ1ZmZlcnMiOlt7ImJ5dGVMZW5ndGgiOjEwODh9LHsiYnl0ZUxlbmd0aCI6MjQ3MiwiZXh0ZW5zaW9ucyI6eyJFWFRfbWVzaG9wdF9jb21wcmVzc2lvbiI6eyJmYWxsYmFjayI6dHJ1ZX19fV0sImV4dGVuc2lvbnMiOnsiS0hSX2ludGVyYWN0aXZpdHkiOnsiZ3JhcGgiOjAsImdyYXBocyI6W3siZGVjbGFyYXRpb25zIjpbeyJvcCI6InZhcmlhYmxlL2dldCJ9LHsib3AiOiJtYXRoL25vdCJ9LHsib3AiOiJ2YXJpYWJsZS9zZXQifSx7Im9wIjoicG9pbnRlci9zZXQifSx7Im9wIjoicG9pbnRlci9vblNlbGVjdCJ9XSwiZXZlbnRzIjpbXSwibm9kZXMiOlt7ImNvbmZpZ3VyYXRpb24iOnsidmFyaWFibGUiOjB9LCJkZWNsYXJhdGlvbiI6MH0seyJkZWNsYXJhdGlvbiI6MSwidmFsdWVzIjp7ImEiOnsibm9kZSI6MCwic29ja2V0IjoidmFsdWUifX19LHsiY29uZmlndXJhdGlvbiI6eyJ2YXJpYWJsZSI6MH0sImRlY2xhcmF0aW9uIjoyLCJmbG93cyI6eyJvdXQiOnsibm9kZSI6M319LCJ2YWx1ZXMiOnsidmFsdWUiOnsibm9kZSI6MSwic29ja2V0IjoidmFsdWUifX19LHsiY29uZmlndXJhdGlvbiI6eyJwb2ludGVyIjoiL25vZGVzLzQvZXh0ZW5zaW9ucy9LSFJfbm9kZV92aXNpYmlsaXR5L3Zpc2libGUifSwiZGVjbGFyYXRpb24iOjMsInZhbHVlcyI6eyJ2YWx1ZSI6eyJub2RlIjowLCJzb2NrZXQiOiJ2YWx1ZSJ9fX0seyJjb25maWd1cmF0aW9uIjp7Im5vZGVJbmRleCI6NH0sImRlY2xhcmF0aW9uIjo0LCJmbG93cyI6eyJvdXQiOnsibm9kZSI6Mn19fV0sInZhcmlhYmxlcyI6W3siaWQiOiJfX3Zpc180XzAiLCJ0eXBlIjoiYm9vbCIsInZhbHVlIjp0cnVlfV19XX19LCJleHRlbnNpb25zUmVxdWlyZWQiOlsiS0hSX21lc2hfcXVhbnRpemF0aW9uIiwiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iXSwiZXh0ZW5zaW9uc1VzZWQiOlsiS0hSX2ludGVyYWN0aXZpdHkiLCJNT1pfaHVic19jb21wb25lbnRzIiwiQU5EUk9JRF94cl9zY2VuZWNvcmUiLCJLSFJfbm9kZV92aXNpYmlsaXR5IiwiS0hSX21lc2hfcXVhbnRpemF0aW9uIiwiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iXSwibWF0ZXJpYWxzIjpbeyJkb3VibGVTaWRlZCI6dHJ1ZSwibmFtZSI6IiIsInBick1ldGFsbGljUm91Z2huZXNzIjp7ImJhc2VDb2xvckZhY3RvciI6WzAuNTc3NTgwNDQwNDIxNDU3MywwLjUyNzExNTEyNTY5NjkxNTcsMC40NTY0MTEwMjMxNzA2NjU5LDFdLCJtZXRhbGxpY0ZhY3RvciI6MCwicm91Z2huZXNzRmFjdG9yIjowLjd9fSx7ImRvdWJsZVNpZGVkIjp0cnVlLCJuYW1lIjoiIiwicGJyTWV0YWxsaWNSb3VnaG5lc3MiOnsiYmFzZUNvbG9yRmFjdG9yIjpbMC4xMzI4NjgzMjE1NDQxNDYyNywwLjA1NzgwNTQzMDE4Mzc5MjY5NCwwLjAxNTk5NjI5MzM2MTQ0NjI4OCwxXSwibWV0YWxsaWNGYWN0b3IiOjAsInJvdWdobmVzc0ZhY3RvciI6MC41fX1dLCJtZXNoZXMiOlt7Im5hbWUiOiJEb29yTGVhZiIsInByaW1pdGl2ZXMiOlt7ImF0dHJpYnV0ZXMiOnsiTk9STUFMIjoyLCJQT1NJVElPTiI6MSwiVEVYQ09PUkRfMCI6M30sImluZGljZXMiOjAsIm1hdGVyaWFsIjowfV19LHsibmFtZSI6IkJhdGNoX1RyaW1fbWF0MV8wIiwicHJpbWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJOT1JNQUwiOjQsIlBPU0lUSU9OIjo1LCJURVhDT09SRF8wIjo2fSwiaW5kaWNlcyI6NywibWF0ZXJpYWwiOjF9XX0seyJuYW1lIjoiQmF0Y2hfV2FsbHNfbWF0MF8wIiwicHJpbWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJOT1JNQUwiOjgsIlBPU0lUSU9OIjo5LCJURVhDT09SRF8wIjoxMH0sImluZGljZXMiOjExLCJtYXRlcmlhbCI6MH1dfV0sIm5vZGVzIjpbe30se30se30se30seyJjaGlsZHJlbiI6WzVdLCJleHRyYXMiOnsiaW50ZXJhY3Rpdml0eSI6eyJvblNlbGVjdCI6W3siYWN0aW9uIjoidG9nZ2xlVmlzaWJpbGl0eSJ9XX19LCJuYW1lIjoiRG9vclBpdm90IiwidHJhbnNsYXRpb24iOlswLDAsLTFdfSx7Im1lc2giOjAsIm5hbWUiOiJEb29yTGVhZiIsInNjYWxlIjpbMC44OTk5OTk5NzYxNTgxNDIxLDAuODk5OTk5OTc2MTU4MTQyMSwwLjg5OTk5OTk3NjE1ODE0MjFdLCJ0cmFuc2xhdGlvbiI6WzAuMCwwLjg5OTk5OTk3NjE1ODE0MjEsMC4wXX0seyJleHRyYXMiOnsibGF5ZXIiOiJUcmltIiwieHIiOnsibGF5ZXIiOiJUcmltIn19LCJtZXNoIjoxLCJuYW1lIjoiQmF0Y2hfVHJpbV9tYXQxXzAifSx7ImV4dHJhcyI6eyJsYXllciI6IldhbGxzIiwieHIiOnsibGF5ZXIiOiJXYWxscyJ9fSwibWVzaCI6MiwibmFtZSI6IkJhdGNoX1dhbGxzX21hdDBfMCJ9XSwic2NlbmUiOjAsInNjZW5lcyI6W3sibmFtZSI6IlNjZW5lIiwibm9kZXMiOls0LDYsN119XX0gIEAEAABCSU4AoFVVEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISAABVVRISEhISEhISEhISEhISEhISEhISEhISEhISEhISEgAAVVUEhISEhISEhISEhISEhISEhISEhISEhISEhISEhIQAAFVVBISEhISEhISEhISEhISEhISEhISEhISEhISEhISEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKBVVQDAwAD+/cDAwMD+BP7+wADAwP3+BMDAwAD+/v3AwMDA/gT+/sAAwMD9/gTAwMAA/v79wMAAAP0DVVUAwADA/gTAAADA/v4AwMAABP4AwADA/gTAAADA/v4AwMAABP4AwADA/gTAAAAA/gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB/AKBVADPz8zNmZWZlZmVmZWZlwMDz82ZlZmVmZWZl8zPAwGZlZmVmZWbAAAAAZlUAM/PzM2ZlZmVmZWZlZmXAwPPzZmVmZWZlZmXzM8DAZmVmZWZlZsAAAABoVQUz8/MzmZqZmpmamZqZmsDA8/OZmpmamZqZmvMzwMCZmpmamZqZ8/PzM+jAv8C/wL/Av8C/wMAz88C/wL/Av8DzM8DAv8C/wL/Av0QFAADAAP8hkmEhgEDhkv9hIYBAQADAAAAAZkAAwAAAAGhVAAzMAMD/////DMzMzP////////8AwAzM/////8AAAACXVQUMzADA4+Tj5AzMzMzj5OPk4+TjAMAMzOTj5OPMzADAe4B/gH8MzMzMgH+Af4B/gADADMx/gH+AVQAAwMwMzc7NzjPzwMDNzs3Ozc7NzAwz887Nzs3Ozc7NwAAAAM5VAADAzAzLzMvMM/PAwMvMy8zLzMvMDDPzzMvMy8zLzMvAAAAAzFUAAMDMDEtMS0wz88DAS0xLTEtMS8wMM/NMS0xLTEtMS8AAAADMQAXAwMwMA/////8z88DA/////////8wMM/P//////////wAAAAAAAAAAAAAAAAAAAAAAAAAAmpmZv83MzLDNzIw/AADh8ADwAPAA8ADwAPAA/gDwAPAA8ADwAPAA8ADwAPAA8ADwAPAA/gDwAPAA8ADwAPAA/i7/L/8v/y//L/8vAADwNP8CBAEE/wIEAQT/AgQBBP8CBAEE/wIEAQQAdodWZ3iphmWJaJgBaQAAAAAdxwGAjgMAAOM4AYCOAwAA4zj/f44DAAAdx/9/jgMAAOM4AYBy/AAAHccBgHL8AAAdx/9/cvwAAOM4/39y/AAAHcf/f44DAADjOP9/jgMAAOM4/39y/AAAHcf/f3L8AAAdxwGAcvwAAOM4AYBy/AAA4zgBgI4DAAAdxwGAjgMAAOM4AYCOAwAA4zgBgHL8AADjOP9/cvwAAOM4/3+OAwAAHccBgHL8AAAdxwGAjgMAAB3H/3+OAwAAHcf/f3L8AAA=';

function decodeBase64(b64: string): Uint8Array {
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function makeLockedHost() {
  return {
    getAttribute: (k: string) => (k === 'capabilities' ? 'none' : null),
    hasAttribute: (k: string) => k === 'capabilities',
    setAttribute: () => {},
    removeAttribute: () => {},
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({width: 640, height: 480}),
    appendChild: () => {},
    prepend: () => {},
  } as unknown as HTMLElement;
}

function makeMockCanvas() {
  return {
    width: 640,
    height: 480,
    style: {},
    getBoundingClientRect: () => ({width: 640, height: 480}),
    addEventListener: () => {},
    removeEventListener: () => {},
    getContext: () => null,
  } as unknown as HTMLCanvasElement;
}

async function run(): Promise<void> {
  console.log('=== Testing Offline Web EXT_meshopt_compression Decoder ===');

  try {
    // 1. Auto-registration & lifecycle
    assert(
      isOfflineMeshoptDecoderEnabled() &&
        ThreeLiveElement.meshoptDecoder === offlineMeshoptDecoder &&
        offlineMeshoptDecoder.supported,
      'importing three-live/meshopt auto-registers the offline WASM MeshoptDecoder',
    );
    await enableOfflineMeshoptDecoder();
    assert(offlineMeshoptDecoder.isReady, 'offlineMeshoptDecoder.isReady becomes true after ready resolves');

    // 2. KHR_meshopt_compression & EXT_meshopt_compression detection
    {
      const khrUsage = detectCompressionExtensions({
        extensionsUsed: ['KHR_meshopt_compression'],
        extensionsRequired: ['KHR_meshopt_compression'],
      });
      assert(
        khrUsage.usesMeshopt && khrUsage.requiresMeshopt,
        'detectCompressionExtensions recognizes KHR_meshopt_compression alongside EXT_meshopt_compression',
      );
    }

    // 3. Offline ThreeJsView.loadGLB with capabilities="none" (zero network/CDN)
    {
      const glbBytes = decodeBase64(RUST_MESHOPT_BOX_GLB_B64);
      const view = new ThreeJsView(makeLockedHost(), makeMockCanvas(), {autoStart: false} as any);
      await view.loadGLB(glbBytes);
      const active = view.getActiveCompressionLoaders();
      const b = view.bounds;
      const sx = b.max[0] - b.min[0];
      const sy = b.max[1] - b.min[1];
      const sz = b.max[2] - b.min[2];
      assert(
        active.meshopt &&
          view.meshes.length === 1 &&
          Math.abs(sx - 1.0) < 0.02 &&
          Math.abs(sy - 2.0) < 0.02 &&
          Math.abs(sz - 3.0) < 0.02,
        `ThreeJsView decodes Rust-encoded EXT_meshopt_compression GLB offline under capabilities="none" (size=[${sx.toFixed(2)}, ${sy.toFixed(2)}, ${sz.toFixed(2)}])`,
      );
      view.dispose();
    }

    // 4. Offline extractMeshesFromGLB + glbToUSDZ (Quick Look AR path)
    {
      const glbBytes = decodeBase64(RUST_MESHOPT_BOX_GLB_B64);
      const parsed = parseGLB(glbBytes);
      const meshes = extractMeshesFromGLB(parsed);
      assert(
        meshes.length === 1 &&
          meshes[0]!.name === 'MeshoptBox' &&
          meshes[0]!.positions.length === 24 * 3 &&
          meshes[0]!.normals.length === 24 * 3 &&
          meshes[0]!.indices.length === 36,
        `extractMeshesFromGLB decodes meshopt bufferViews offline (verts=${meshes[0]?.positions.length}, tris=${(meshes[0]?.indices.length ?? 0) / 3})`,
      );
      // Verify decoded octahedral normals are unit-length
      const n = meshes[0]!.normals;
      let badNormal = false;
      for (let i = 0; i < n.length; i += 3) {
        const len = Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!);
        if (!Number.isFinite(len) || Math.abs(len - 1.0) > 0.05) badNormal = true;
      }
      assert(!badNormal, 'decoded OCTAHEDRAL meshopt normals are finite unit vectors');

      // Idempotency & fallback buffer / empty extension array cleanup
      assert(
        parsed.gltf.buffers.length === 1 &&
          !parsed.gltf.extensionsUsed?.includes('EXT_meshopt_compression') &&
          !parsed.gltf.extensionsRequired?.includes('EXT_meshopt_compression'),
        'decodeMeshoptBufferViews strips orphaned fallback buffers and meshopt extension entries',
      );
      assert(
        decodeMeshoptBufferViews(parsed.gltf, parsed) === false,
        'decodeMeshoptBufferViews is idempotent once extensions are stripped',
      );

      // Full USDZ transcode from raw compressed GLB bytes
      const usdz = glbToUSDZ(glbBytes);
      assert(
        usdz instanceof Uint8Array &&
          usdz.byteLength > 500 &&
          usdz[0] === 0x50 &&
          usdz[1] === 0x4b,
        `glbToUSDZ produces valid ZIP/USDZ (${usdz.byteLength} B) directly from meshopt-compressed GLB offline`,
      );

      // KHR_meshopt_compression alias + Uint8Array subarray with non-zero byteOffset + mixed uncompressed bufferView
      const parsedKhr = parseGLB(glbBytes);
      for (const bv of parsedKhr.gltf.bufferViews) {
        if (bv.extensions?.EXT_meshopt_compression) {
          bv.extensions = {KHR_meshopt_compression: bv.extensions.EXT_meshopt_compression};
        }
      }
      parsedKhr.gltf.extensionsUsed = ['KHR_meshopt_compression'];
      parsedKhr.gltf.extensionsRequired = ['KHR_meshopt_compression'];
      // Prepend 7 bytes padding + append 5-byte uncompressed bufferView to verify subarray + 4-byte alignment
      const rawBinBytes = new Uint8Array(parsedKhr.bin);
      const paddedBacking = new Uint8Array(7 + rawBinBytes.byteLength + 5);
      paddedBacking.set(rawBinBytes, 7);
      const sentinel = [0xde, 0xad, 0xbe, 0xef, 0x42];
      paddedBacking.set(sentinel, 7 + rawBinBytes.byteLength);
      parsedKhr.gltf.bufferViews.push({
        buffer: 0,
        byteOffset: rawBinBytes.byteLength,
        byteLength: 5,
      });
      const subView = paddedBacking.subarray(7, 7 + rawBinBytes.byteLength + 5);
      parsedKhr.bin = subView as unknown as ArrayBuffer;
      const didDecodeKhr = decodeMeshoptBufferViews(parsedKhr.gltf, parsedKhr);
      const uncompBv = parsedKhr.gltf.bufferViews[parsedKhr.gltf.bufferViews.length - 1];
      const outBytes = new Uint8Array(parsedKhr.bin as ArrayBuffer);
      const copiedSentinel = Array.from(
        outBytes.subarray(uncompBv.byteOffset, uncompBv.byteOffset + 5),
      );
      assert(
        didDecodeKhr &&
          parsedKhr.gltf.extensionsUsed === undefined &&
          parsedKhr.gltf.extensionsRequired === undefined &&
          uncompBv.byteOffset % 4 === 0 &&
          copiedSentinel.join(',') === sentinel.join(','),
        'KHR_meshopt_compression decodes cleanly from non-zero-offset subarray with mixed uncompressed bufferView & deletes empty extension arrays',
      );
    }

    // 4b. P5a pooled multi-mesh EXT_meshopt_compression GLB (non-zero accessor.byteOffset,
    //     OCTAHEDRAL filter, 0xfe 0x00 index reset, and 6-byte odd-count u16 padding)
    {
      const pooledBytes = decodeBase64(RUST_POOLED_MESHOPT_GLB_B64);
      const parsed = parseGLB(pooledBytes);
      const bvs = parsed.gltf.bufferViews;
      const accs = parsed.gltf.accessors;
      assert(
        bvs.length === 4 &&
          accs.length === 24 &&
          bvs.every((bv: any) => {
            const ext = bv.extensions?.EXT_meshopt_compression;
            if (!ext || bv.byteLength !== ext.count * ext.byteStride) return false;
            return bv.target === 34963
              ? bv.byteStride === undefined
              : bv.byteStride === ext.byteStride && bv.byteStride >= 4 && bv.byteStride <= 252 && bv.byteStride % 4 === 0;
          }) &&
          bvs.some((bv: any) => bv.extensions.EXT_meshopt_compression.filter === 'OCTAHEDRAL') &&
          accs.filter((a: any) => (a.byteOffset || 0) > 0).length === 20 &&
          accs.every((a: any) => {
            const off = a.byteOffset || 0;
            const stride = bvs[a.bufferView]?.byteStride;
            return off % 4 === 0 && (stride === undefined || off % stride === 0);
          }),
        `P5a pooled fixture has 24 accessors packed into 4 aligned meshopt BVs (bvs=${bvs.length}, accs=${accs.length})`,
      );
      const extracted = extractMeshesFromGLB(parsed);
      const expectedVerts: Record<string, [number, number]> = {
        BoxA: [24, 36],
        BoxB: [24, 36],
        OddConeA: [8, 9],
        OddConeB: [8, 9],
        CylA: [34, 96],
        CylB: [34, 96],
      };
      const seenNames = new Set<string>();
      let allMatch = extracted.length === 6;
      let badNormal = false;
      for (const m of extracted) {
        seenNames.add(m.name);
        const exp = expectedVerts[m.name];
        if (
          !exp ||
          m.positions.length !== exp[0] * 3 ||
          m.normals.length !== exp[0] * 3 ||
          m.uvs.length !== exp[0] * 2 ||
          m.indices.length !== exp[1]
        ) {
          allMatch = false;
        }
        for (let i = 0; i < m.normals.length; i += 3) {
          const len = Math.hypot(m.normals[i]!, m.normals[i + 1]!, m.normals[i + 2]!);
          if (!Number.isFinite(len) || Math.abs(len - 1.0) > 0.05) badNormal = true;
        }
        for (let i = 0; i < m.indices.length; i++) {
          if (m.indices[i]! >= (exp?.[0] ?? 0)) allMatch = false;
        }
      }
      const oddConeB = extracted.find((m) => m.name === 'OddConeB');
      assert(
        allMatch &&
          seenNames.size === 6 &&
          !badNormal &&
          oddConeB !== undefined &&
          Array.from(oddConeB.indices).join(',') === '4,5,1,5,6,2,6,7,3',
        'extractMeshesFromGLB slices all 6 unique pooled meshopt meshes with exact OddConeB post-pad indices & unit OCTAHEDRAL normals',
      );
      const view = new ThreeJsView(makeLockedHost(), makeMockCanvas(), {autoStart: false} as any);
      await view.loadGLB(pooledBytes);
      const b = view.bounds;
      assert(
        view.meshes.length === 6 &&
          Math.abs(b.min[0] - -0.5) < 0.05 &&
          Math.abs(b.max[0] - 20.6) < 0.05 &&
          Math.abs(b.max[2] - 1.5) < 0.05,
        `ThreeJsView loads 6-mesh pooled meshopt GLB offline with exact world bounds (meshes=${view.meshes.length}, x=[${b.min[0].toFixed(2)}, ${b.max[0].toFixed(2)}], maxZ=${b.max[2].toFixed(2)})`,
      );
      view.dispose();
      const usdz = glbToUSDZ(pooledBytes);
      assert(usdz.byteLength > 1000 && usdz[0] === 0x50 && usdz[1] === 0x4b, 'glbToUSDZ handles pooled multi-mesh meshopt GLB');
    }

    // 4c. P5b static-batched + P5a pooled meshopt GLB (mirrored winding/normals, layer tags,
    //     pruned {} stubs with preserved KHR_interactivity node indices, world bounds, USDZ)
    {
      const batchedBytes = decodeBase64(RUST_BATCHED_MESHOPT_GLB_B64);
      const parsed = parseGLB(batchedBytes);
      const g = parsed.gltf;
      const khrNodes: any[] = g.extensions?.KHR_interactivity?.graphs?.[0]?.nodes ?? [];
      assert(
        g.meshes.length === 3 &&
          g.nodes.length === 8 &&
          g.nodes[4]?.name === 'DoorPivot' &&
          g.nodes[5]?.name === 'DoorLeaf' &&
          Array.isArray(g.scenes?.[0]?.nodes) &&
          g.scenes[0].nodes.join(',') === '4,6,7' &&
          khrNodes.some((n) => n.configuration?.nodeIndex === 4) &&
          khrNodes.some(
            (n) => n.configuration?.pointer === '/nodes/4/extensions/KHR_node_visibility/visible',
          ),
        'P5b batched GLB preserves interactive DoorPivot/DoorLeaf node indices & pruned scene roots',
      );
      const extracted = extractMeshesFromGLB(parsed);
      const walls = extracted.find((m) => m.name === 'Batch_Walls_mat0_0');
      const trim = extracted.find((m) => m.name === 'Batch_Trim_mat1_0');
      const doorPivot = extracted.find((m) => m.name === 'DoorPivot');
      const doorLeaf = doorPivot?.children?.find((c: any) => c.name === 'DoorLeaf');
      let windingOk = walls !== undefined && walls.indices.length === 72;
      if (walls) {
        const p = walls.positions;
        const n = walls.normals;
        for (let t = 0; t < walls.indices.length; t += 3) {
          const i0 = walls.indices[t]! * 3;
          const i1 = walls.indices[t + 1]! * 3;
          const i2 = walls.indices[t + 2]! * 3;
          const e1x = p[i1]! - p[i0]!, e1y = p[i1 + 1]! - p[i0 + 1]!, e1z = p[i1 + 2]! - p[i0 + 2]!;
          const e2x = p[i2]! - p[i0]!, e2y = p[i2 + 1]! - p[i0 + 1]!, e2z = p[i2 + 2]! - p[i0 + 2]!;
          const cx = e1y * e2z - e1z * e2y;
          const cy = e1z * e2x - e1x * e2z;
          const cz = e1x * e2y - e1y * e2x;
          const dot = cx * n[i0]! + cy * n[i0 + 1]! + cz * n[i0 + 2]!;
          if (!(dot > 0)) windingOk = false;
        }
      }
      assert(
        extracted.length === 3 &&
          walls?.positions.length === 48 * 3 &&
          walls?.xrTraits?.layer === 'Walls' &&
          trim?.positions.length === 48 * 3 &&
          trim?.xrTraits?.layer === 'Trim' &&
          doorLeaf?.positions.length === 24 * 3 &&
          windingOk,
        'P5b batched GLB preserves exact merged geometry, mirrored triangle winding/normals, and xrTraits.layer',
      );
      const view = new ThreeJsView(makeLockedHost(), makeMockCanvas(), {autoStart: false} as any);
      await view.loadGLB(batchedBytes);
      const b = view.bounds;
      const viewLayers = view.meshes.map((vm: any) => resolveMeshLayerName(vm, g)).sort();
      assert(
        view.meshes.length === 3 &&
          viewLayers.join(',') === 'DoorPivot,Trim,Walls' &&
          Math.abs(b.min[0] - -2.5) < 0.05 &&
          Math.abs(b.max[0] - 2.5) < 0.05 &&
          Math.abs(b.min[1] - 0.0) < 0.05 &&
          Math.abs(b.max[1] - 2.0) < 0.05 &&
          Math.abs(b.min[2] - -1.025) < 0.05 &&
          Math.abs(b.max[2] - 1.1) < 0.05,
        `ThreeJsView loads P5b batched+meshopt GLB offline with exact layers & world bounds (meshes=${view.meshes.length}, layers=${viewLayers.join(',')}, x=[${b.min[0].toFixed(2)},${b.max[0].toFixed(2)}], z=[${b.min[2].toFixed(2)},${b.max[2].toFixed(2)}])`,
      );
      view.dispose();
      const usdz = glbToUSDZ(batchedBytes);
      assert(
        usdz.byteLength > 1000 && usdz[0] === 0x50 && usdz[1] === 0x4b,
        'glbToUSDZ handles P5b batched+meshopt GLB',
      );
    }

    // 5. Security & spec parameter validation in decodeMeshoptBufferViews
    {
      const rejectCases: Array<{name: string; gltf: any; binLen: number}> = [
        {
          name: 'invalid OCTAHEDRAL stride 12',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 48,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 0,
                    byteLength: 4,
                    byteStride: 12,
                    count: 4,
                    mode: 'ATTRIBUTES',
                    filter: 'OCTAHEDRAL',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
        {
          name: 'TRIANGLES count not multiple of 3',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 8,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 0,
                    byteLength: 4,
                    byteStride: 2,
                    count: 4,
                    mode: 'TRIANGLES',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
        {
          name: 'non-NONE filter on TRIANGLES mode',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 12,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 0,
                    byteLength: 4,
                    byteStride: 4,
                    count: 3,
                    mode: 'TRIANGLES',
                    filter: 'OCTAHEDRAL',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
        {
          name: 'non-numeric null count coercion',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 0,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 0,
                    byteLength: 0,
                    byteStride: 4,
                    count: null,
                    mode: 'ATTRIBUTES',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
        {
          name: 'out-of-bounds compressed slice',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 16,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 100,
                    byteLength: 20,
                    byteStride: 4,
                    count: 4,
                    mode: 'ATTRIBUTES',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
        {
          name: 'memory bomb count * stride > 128 MiB',
          gltf: {
            bufferViews: [
              {
                buffer: 1,
                byteLength: 200_000_000,
                extensions: {
                  EXT_meshopt_compression: {
                    buffer: 0,
                    byteOffset: 0,
                    byteLength: 4,
                    byteStride: 16,
                    count: 10_000_000,
                    mode: 'ATTRIBUTES',
                  },
                },
              },
            ],
          },
          binLen: 16,
        },
      ];
      for (const tc of rejectCases) {
        let threw = false;
        try {
          decodeMeshoptBufferViews(tc.gltf, {bin: new ArrayBuffer(tc.binLen)});
        } catch {
          threw = true;
        }
        assert(threw, `decodeMeshoptBufferViews rejects ${tc.name}`);
      }

      // Valid count === 0 with omitted byteOffset & filter succeeds cleanly
      const zeroGltf: any = {
        buffers: [{byteLength: 0}],
        bufferViews: [
          {
            buffer: 0,
            byteLength: 0,
            extensions: {
              EXT_meshopt_compression: {
                buffer: 0,
                byteLength: 0,
                byteStride: 4,
                count: 0,
                mode: 'ATTRIBUTES',
              },
            },
          },
        ],
      };
      assert(
        decodeMeshoptBufferViews(zeroGltf, {bin: new ArrayBuffer(0)}) === true &&
          zeroGltf.bufferViews[0].byteLength === 0 &&
          !zeroGltf.bufferViews[0].extensions,
        'decodeMeshoptBufferViews handles count === 0 with omitted byteOffset/filter cleanly',
      );
    }

    // 6. Custom host decoder preservation, failed .ready fallback, & disable/enable toggling
    {
      disableOfflineMeshoptDecoder();
      assert(
        !isOfflineMeshoptDecoderEnabled() && ThreeLiveElement.meshoptDecoder === null,
        'disableOfflineMeshoptDecoder unregisters bundled decoder cleanly',
      );
      const custom = {ready: Promise.resolve(), customTag: true};
      ThreeLiveElement.meshoptDecoder = custom;
      await enableOfflineMeshoptDecoder();
      assert(
        ThreeLiveElement.meshoptDecoder === custom,
        'enableOfflineMeshoptDecoder respects existing host meshoptDecoder unless force=true',
      );
      await enableOfflineMeshoptDecoder({force: true});
      assert(
        ThreeLiveElement.meshoptDecoder === offlineMeshoptDecoder,
        'enableOfflineMeshoptDecoder({force: true}) replaces host meshoptDecoder',
      );

      // preload() awaits decoder.ready when not yet ready, skips when already ready
      const mgr = new CompressionLoaderManager();
      let resolved = false;
      ThreeLiveElement.meshoptDecoder = {
        ready: Promise.resolve().then(() => {
          resolved = true;
        }),
      };
      const p = mgr.preload({extensionsRequired: ['EXT_meshopt_compression']}, makeLockedHost());
      assert(p !== null, 'preload awaits pending in-memory meshoptDecoder.ready');
      await p;
      assert(resolved, 'preload resolved in-memory meshoptDecoder.ready without network');

      // Failed .ready on an OPTIONAL extension must NOT wire the broken decoder into GLTFLoader
      let wiredDecoder: unknown = 'UNSET';
      const fakeLoader = {
        setMeshoptDecoder(d: unknown) {
          wiredDecoder = d;
        },
      };
      ThreeLiveElement.meshoptDecoder = {
        supported: true,
        ready: Promise.reject(new Error('CSP blocked wasm')),
      };
      const optGltf = {extensionsUsed: ['EXT_meshopt_compression']};
      await mgr.preload(optGltf, makeLockedHost());
      mgr.prepareForGltf(optGltf, fakeLoader as any, {} as any, makeLockedHost());
      assert(
        wiredDecoder === null && !mgr.hasActiveMeshoptDecoder,
        'failed meshoptDecoder.ready on optional extension skips wiring so fallback buffer loads cleanly',
      );

      // Failed .ready on a REQUIRED extension rejects preload
      let reqRejected = false;
      try {
        await mgr.preload({extensionsRequired: ['KHR_meshopt_compression']}, makeLockedHost());
      } catch {
        reqRejected = true;
      }
      assert(reqRejected, 'failed meshoptDecoder.ready on required KHR_meshopt_compression rejects preload');
      mgr.dispose();
    }
  } finally {
    disableOfflineMeshoptDecoder();
    ThreeLiveElement.meshoptDecoder = null;
  }

  console.log(`=== Offline Meshopt tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
