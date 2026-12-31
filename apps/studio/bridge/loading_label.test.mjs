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

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {formatLoadingLabel} from '../src/lib/loading_label.mjs';

const STUDIO_SRC = path.resolve(import.meta.dirname, '../src');

test('formatLoadingLabel formats plain-English, title-preserving progress without GPU jargon', () => {
  assert.equal(formatLoadingLabel('Open Reach', 0), 'Loading Open Reach…');
  assert.equal(formatLoadingLabel('Open Reach', 0.42), 'Loading Open Reach… 42%');
  assert.equal(formatLoadingLabel('Open Reach', 0.93), 'Loading Open Reach… 93%');
  assert.equal(formatLoadingLabel('Open Reach', 0.94), 'Preparing Open Reach…');
  assert.equal(formatLoadingLabel('Open Reach', 1), 'Preparing Open Reach…');
  assert.equal(formatLoadingLabel('', 0.98), 'Preparing model…');
  assert.equal(formatLoadingLabel(null, 0.5), 'Loading model… 50%');
});

test('Studio loading UX removes GPU jargon and stays consistent across Web, Android, and iOS', () => {
  const bootTs = fs.readFileSync(path.join(STUDIO_SRC, 'host_functions/web/boot.ts'), 'utf8');
  const openSceneTs = fs.readFileSync(path.join(STUDIO_SRC, 'host_functions/web/open_scene.ts'), 'utf8');
  const indexTsx = fs.readFileSync(path.join(STUDIO_SRC, 'index.tsx'), 'utf8');
  const androidKt = fs.readFileSync(path.join(STUDIO_SRC, 'host_functions/android/SidecarAndDemos1.kt'), 'utf8');
  const iosSwift = fs.readFileSync(path.join(STUDIO_SRC, 'host_functions/ios/StudioSidecarAndDemos1.swift'), 'utf8');

  assert.doesNotMatch(bootTs, /Hydrating textures/i);
  assert.doesNotMatch(openSceneTs, /Hydrating textures/i);
  assert.doesNotMatch(indexTsx, /Hydrating textures/i);
  assert.match(indexTsx, /<ActivityIndicator\s+size="small"\s+className="studio-loading-spinner"/);
  // Curtain must unmount when loaded (pointer-events: none is Web-only in AetherUX,
  // so keeping a full-screen background node mounted blocks iOS 3D viewport touches).
  assert.match(indexTsx, /\{\(\s*!appReady\s*\|\|\s*isLoadingModel\)\s*&&\s*\(\s*<Box\s+id="studio_loading_curtain"/);
  assert.doesNotMatch(indexTsx, /studio-loading-curtain-hidden/);
  assert.match(androidKt, /"Preparing \$name…"/);
  assert.match(androidKt, /"Loading \$displayTitle…"/);
  assert.match(iosSwift, /"Preparing \\\(name\)…"/);
  assert.match(iosSwift, /"Loading \\\(title\)…"/);
});
