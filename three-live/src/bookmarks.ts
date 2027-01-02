/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional mode-aware camera bookmarks controller & `Views`
 * popover add-on (`three-live/bookmarks`, `dist/three-live-bookmarks.min.js`).
 */

import {registerPlugin} from './plugin';
import {
  BookmarksController,
  bookmarksPlugin,
  bookmarkToOrbitPose,
  extractBookmarks,
  MAX_BOOKMARK_NAME_LEN,
  MAX_BOOKMARKS,
  normalizeBookmark,
} from './plugins/bookmarks';

export type {
  BookmarkMode,
  BookmarksHostElement,
  CameraBookmark,
  CameraBookmarkInput,
  OrbitBookmarkPose,
} from './plugins/bookmarks';

registerPlugin(bookmarksPlugin);

export {
  BookmarksController,
  bookmarksPlugin,
  bookmarkToOrbitPose,
  extractBookmarks,
  MAX_BOOKMARK_NAME_LEN,
  MAX_BOOKMARKS,
  normalizeBookmark,
};
