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

export function readSceneThreeLiveFromViewport(el, extraJson) {
  let raw = null;
  if (el && el.sceneThreeLive && typeof el.sceneThreeLive === 'object') {
    raw = el.sceneThreeLive;
  } else if (el) {
    try {
      const loaded = typeof el.getLoadedModel === 'function' ? el.getLoadedModel() : el.currentModel;
      const gltf = loaded && typeof loaded === 'object' ? loaded.gltf : null;
      const scenes = gltf && Array.isArray(gltf.scenes) ? gltf.scenes : null;
      const idx =
        typeof gltf?.scene === 'number' && scenes && gltf.scene >= 0 && gltf.scene < scenes.length
          ? gltf.scene
          : 0;
      const cand = scenes && scenes[idx] && scenes[idx].extras && scenes[idx].extras.threeLive;
      if (cand && typeof cand === 'object') raw = cand;
    } catch {
      // Ignore malformed loaded model handles.
    }
  }
  if (!raw && typeof extraJson === 'string' && extraJson.trim()) {
    try {
      const parsed = JSON.parse(extraJson);
      if (parsed && typeof parsed === 'object') raw = parsed;
    } catch {
      // Ignore invalid JSON.
    }
  }
  return raw && typeof raw === 'object' ? raw : null;
}
