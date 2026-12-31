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

/**
 * Formats a plain-English, title-preserving loading status label from
 * `<three-live>` `progress` events (0..1), avoiding internal GPU jargon once
 * download completes and shader/lighting setup begins.
 */
export function formatLoadingLabel(title, progress) {
  const raw = typeof title === 'string' ? title.trim() : '';
  const name = raw || 'model';
  const p = typeof progress === 'number' && Number.isFinite(progress) ? progress : 0;
  if (p >= 0.94) return 'Preparing ' + name + '…';
  if (p > 0) return 'Loading ' + name + '… ' + Math.round(p * 100) + '%';
  return 'Loading ' + name + '…';
}
