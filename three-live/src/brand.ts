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
 * @fileoverview Centralized branding, custom element tag names, console log
 * prefixes, Shadow DOM CSS class prefixes, and global registry key constants.
 *
 * Keeping all brand-specific identifiers in this single zero-dependency module
 * allows co-branding or rebranding (e.g. `@google/model-viewer` v5) as a
 * single-file change without hunting across the codebase.
 */

export const BRAND_NAME = 'Three-Live';
export const BRAND_SLUG = 'three-live';

export const PRIMARY_ELEMENT_TAG = 'three-live';
export const MODEL_VIEWER_ELEMENT_TAG = 'model-viewer';

export const LOG_PREFIX = `[${BRAND_NAME}]`;
export const LOG_PREFIX_LOWER = `[${BRAND_SLUG}]`;

export const SHARED_REGISTRY_KEY = '__THREE_LIVE_REGISTRY__';

export const SHADOW_CLASS_PREFIX = 'tl';

export function shadowClass(name: string): string {
  return `${SHADOW_CLASS_PREFIX}-${name}`;
}
