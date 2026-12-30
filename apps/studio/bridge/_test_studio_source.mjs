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

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const DEFAULT_STUDIO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Reads `src/index.tsx` followed by every sorted `.tsx` file under
 * `src/components/`, separated by `// --- <relpath> ---` markers.
 */
export function readStudioJsx(studioRoot = DEFAULT_STUDIO_ROOT) {
  const srcDir = path.join(studioRoot, 'src');
  const parts = [`// --- index.tsx ---\n${fs.readFileSync(path.join(srcDir, 'index.tsx'), 'utf8')}`];
  const compDir = path.join(srcDir, 'components');
  if (fs.existsSync(compDir)) {
    const files = fs
      .readdirSync(compDir)
      .filter((f) => f.endsWith('.tsx'))
      .sort();
    for (const file of files) {
      parts.push(`// --- components/${file} ---\n${fs.readFileSync(path.join(compDir, file), 'utf8')}`);
    }
  }
  return parts.join('\n');
}

/** Reads a single file under `apps/studio/src/` (e.g. `'index.tsx'` or `'components/Drawer.tsx'`). */
export function readStudioFile(relPath, studioRoot = DEFAULT_STUDIO_ROOT) {
  return fs.readFileSync(path.join(studioRoot, 'src', relPath), 'utf8');
}
