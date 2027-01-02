/*
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package com.google.threelive

import java.util.Locale

/**
 * Manages named camera bookmarks (up to 64, deduplicated case-insensitively) decoupled from
 * [WalkthroughController]. Dispatches orbit bookmarks to [onApplyOrbitPose] and walk/fly bookmarks
 * to [walkthroughController].
 */
class BookmarkController
@JvmOverloads
constructor(
  session: XRLiveRuntimeSession? = null,
  var walkthroughController: WalkthroughController? = null,
) {
  private var bookmarks: List<XRLiveRuntimeSession.CameraBookmark> = emptyList()

  /** 0-based index of the currently active bookmark, or `null` if none has been activated. */
  var activeBookmarkIndex: Int? = null
    private set

  /** Currently active bookmark, or `null` if [activeBookmarkIndex] is `null`. */
  val activeBookmark: XRLiveRuntimeSession.CameraBookmark?
    get() = activeBookmarkIndex?.let { bookmarks.getOrNull(it) }

  /** Invoked to apply an [BookmarkMode.ORBIT] bookmark to the host orbit camera. */
  var onApplyOrbitPose:
    ((pose: OrbitBookmarkPose, fovDeg: Double?, lensShift: Double, duration: Double) -> Unit)? =
    null

  /** Invoked after a bookmark is successfully activated. */
  var onBookmarkChanged: ((index: Int, bookmark: XRLiveRuntimeSession.CameraBookmark) -> Unit)? =
    null

  init {
    if (session != null) {
      syncFromSession(session)
    }
  }

  /** Replaces the bookmark list with `session.cameraBookmarks` (or clears when `null`). */
  fun syncFromSession(session: XRLiveRuntimeSession?) {
    if (session == null) {
      clear()
    } else {
      setBookmarks(session.cameraBookmarks)
    }
  }

  /** Returns the current normalized, deduplicated bookmark list (max 64). */
  fun getBookmarks(): List<XRLiveRuntimeSession.CameraBookmark> = bookmarks

  /** Replaces bookmarks with up to 64 valid, case-insensitively deduplicated entries (first wins). */
  fun setBookmarks(newBookmarks: List<XRLiveRuntimeSession.CameraBookmark>) {
    val maxCount = XRLiveRuntimeSession.CameraBookmark.MAX_BOOKMARKS
    val deduped = ArrayList<XRLiveRuntimeSession.CameraBookmark>(minOf(newBookmarks.size, maxCount))
    val seen = HashSet<String>()
    for (bm in newBookmarks) {
      if (deduped.size >= maxCount) break
      val normalized =
        XRLiveRuntimeSession.CameraBookmark.normalized(
          name = bm.name,
          eye = bm.eye,
          mode = bm.mode,
          target = bm.target,
          yawDeg = bm.yawDeg,
          pitchDeg = bm.pitchDeg,
          eyeHeight = bm.eyeHeight,
          fovDeg = bm.fovDeg,
          lensShift = bm.lensShift,
        ) ?: continue
      if (seen.add(normalized.name.lowercase(Locale.US))) {
        deduped.add(normalized)
      }
    }
    bookmarks = deduped
    val active = activeBookmarkIndex
    if (active != null && active >= bookmarks.size) {
      activeBookmarkIndex = null
    }
  }

  /** Clears all bookmarks and resets [activeBookmarkIndex] to `null`. */
  fun clear() {
    bookmarks = emptyList()
    activeBookmarkIndex = null
  }

  /**
   * Navigates to a named camera bookmark (case-insensitive). Cuts immediately when [duration] is
   * `<= 0` or non-finite; positive values are clamped to `[0.05, 4.0]` seconds. Returns `false` if
   * not found or if a walk/fly bookmark cannot be dispatched.
   */
  @JvmOverloads
  fun goToBookmark(name: String, duration: Double = 0.0): Boolean {
    val needle = name.trim().lowercase(Locale.US)
    if (needle.isEmpty()) return false
    val idx = bookmarks.indexOfFirst { it.name.lowercase(Locale.US) == needle }
    if (idx < 0) return false
    return goToBookmark(idx, duration)
  }

  /**
   * Navigates to a camera bookmark by 0-based index. Cuts immediately when [duration] is `<= 0` or
   * non-finite; positive values are clamped to `[0.05, 4.0]` seconds. Returns `false` if out of
   * range or if a walk/fly bookmark cannot be dispatched.
   */
  @JvmOverloads
  fun goToBookmark(index: Int, duration: Double = 0.0): Boolean {
    if (index !in bookmarks.indices) return false
    val bm = bookmarks[index]
    val clampedDuration =
      if (duration.isFinite() && duration > 0.0) duration.coerceIn(0.05, 4.0) else 0.0
    val wt = walkthroughController
    when (bm.mode) {
      BookmarkMode.ORBIT -> {
        var crossing = false
        if (wt != null && wt.mode != WalkthroughNavigationMode.ORBIT) {
          crossing = true
          wt.setNavigationMode(WalkthroughNavigationMode.ORBIT)
        }
        onApplyOrbitPose?.invoke(
          bm.toOrbitPose(),
          bm.fovDeg,
          bm.lensShift ?: 0.0,
          if (crossing) 0.0 else clampedDuration,
        )
      }
      BookmarkMode.WALK,
      BookmarkMode.FLY -> {
        if (wt == null) return false
        val targetMode =
          if (bm.mode == BookmarkMode.FLY) {
            WalkthroughNavigationMode.FLY
          } else {
            WalkthroughNavigationMode.WALKTHROUGH
          }
        val ok =
          wt.goToPose(
            eyeX = bm.eyeX,
            eyeY = bm.eyeY,
            eyeZ = bm.eyeZ,
            targetX = bm.targetX,
            targetY = bm.targetY,
            targetZ = bm.targetZ,
            yawDeg = bm.yawDeg,
            pitchDeg = bm.pitchDeg,
            eyeHeight = bm.eyeHeight,
            fovDeg = bm.fovDeg,
            lensShift = bm.lensShift,
            mode = targetMode,
            duration = clampedDuration,
          )
        if (!ok) return false
      }
    }
    activeBookmarkIndex = index
    onBookmarkChanged?.invoke(index, bm)
    return true
  }

  /** Navigates to the next bookmark, wrapping from `size - 1` to `0` (starts at `0` if none active). */
  @JvmOverloads
  fun nextBookmark(duration: Double = 0.0): Boolean {
    val n = bookmarks.size
    if (n == 0) return false
    val nextIdx = activeBookmarkIndex?.let { (it + 1) % n } ?: 0
    return goToBookmark(nextIdx, duration)
  }

  /** Navigates to the previous bookmark, wrapping from `0` to `size - 1` (starts at `size - 1` if none active). */
  @JvmOverloads
  fun prevBookmark(duration: Double = 0.0): Boolean {
    val n = bookmarks.size
    if (n == 0) return false
    val prevIdx = activeBookmarkIndex?.let { (it - 1 + n) % n } ?: (n - 1)
    return goToBookmark(prevIdx, duration)
  }
}
