/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional interactive section-plane controller & UI add-on
 * (`three-live/section`, `dist/three-live-section.min.js`).
 */

import {registerPlugin} from './plugin';
import {
  resolveSectionOffset,
  SectionController,
  sectionPlugin,
} from './plugins/section';

export type {
  SectionAxis,
  SectionHostElement,
  SectionState,
} from './plugins/section';

registerPlugin(sectionPlugin);

export {resolveSectionOffset, SectionController, sectionPlugin};
