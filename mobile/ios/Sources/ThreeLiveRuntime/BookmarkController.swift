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

import Foundation

/// Dedicated controller for named camera bookmarks (`scenes[activeScene].extras.threeLive.bookmarks`).
///
/// Decoupled from `WalkthroughController`: dispatches `.orbit` bookmarks through `onApplyOrbitPose`
/// and `.walk` / `.fly` bookmarks through `walkthroughController?.goToPose(...)`.
public final class BookmarkController {
  private var bookmarks: [CameraBookmark] = []

  /// Index of the currently active bookmark, or `nil` when none is selected.
  public private(set) var activeBookmarkIndex: Int? = nil

  /// Currently active bookmark, or `nil` when `activeBookmarkIndex` is `nil` or out of range.
  public var activeBookmark: CameraBookmark? {
    guard let idx = activeBookmarkIndex, idx >= 0, idx < bookmarks.count else { return nil }
    return bookmarks[idx]
  }

  /// Target walkthrough controller used for `.walk` / `.fly` bookmarks and leaving first-person
  /// mode before applying an `.orbit` bookmark.
  public weak var walkthroughController: WalkthroughController?

  /// Invoked when applying an `.orbit` bookmark. When crossing from `.walkthrough` or `.fly`,
  /// `walkthroughController.setNavigationMode(.orbit)` is called first and `duration` is `0.0`.
  public var onApplyOrbitPose:
    ((_ pose: OrbitBookmarkPose, _ fovDeg: Double?, _ lensShift: Double, _ duration: Double) -> Void)?

  /// Invoked after a bookmark becomes active.
  public var onBookmarkChanged: ((_ index: Int, _ bookmark: CameraBookmark) -> Void)?

  public init(
    session: XRLiveRuntimeSession? = nil,
    walkthroughController: WalkthroughController? = nil
  ) {
    self.walkthroughController = walkthroughController
    if let session {
      syncFromSession(session)
    }
  }

  /// Replaces the bookmark list with `session.cameraBookmarks`, or clears it when `session` is `nil`.
  public func syncFromSession(_ session: XRLiveRuntimeSession?) {
    if let session {
      setBookmarks(session.cameraBookmarks)
    } else {
      clear()
    }
  }

  /// Returns a copy of the current bookmark list.
  public func getBookmarks() -> [CameraBookmark] {
    bookmarks
  }

  /// Replaces the bookmark list, validating, deduplicating case-insensitively (first wins),
  /// and capping at `CameraBookmark.maxBookmarks` (64).
  public func setBookmarks(_ newBookmarks: [CameraBookmark]) {
    var sanitized: [CameraBookmark] = []
    var seen = Set<String>()
    for raw in newBookmarks {
      guard sanitized.count < CameraBookmark.maxBookmarks else { break }
      guard
        let bm = CameraBookmark.normalized(
          name: raw.name,
          mode: raw.mode,
          eye: raw.eye,
          target: raw.target,
          yawDeg: raw.yawDeg,
          pitchDeg: raw.pitchDeg,
          eyeHeight: raw.eyeHeight,
          fovDeg: raw.fovDeg,
          lensShift: raw.lensShift
        )
      else { continue }
      let key = bm.name.lowercased()
      guard !seen.contains(key) else { continue }
      seen.insert(key)
      sanitized.append(bm)
    }
    bookmarks = sanitized
    if let active = activeBookmarkIndex, active >= bookmarks.count {
      activeBookmarkIndex = nil
    }
  }

  /// Removes all bookmarks and clears `activeBookmarkIndex`.
  public func clear() {
    bookmarks = []
    activeBookmarkIndex = nil
  }

  /// Navigates to a named camera bookmark (case-insensitive). Cuts immediately when `duration`
  /// is `<= 0` or non-finite (default `0.0`); positive finite values are clamped to `[0.05, 4.0]`.
  @discardableResult
  public func goToBookmark(named name: String, duration: Double = 0.0) -> Bool {
    let needle = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard let idx = bookmarks.firstIndex(where: { $0.name.lowercased() == needle }) else {
      return false
    }
    return goToBookmark(at: idx, duration: duration)
  }

  /// Navigates to a camera bookmark by 0-based index. Cuts immediately when `duration` is `<= 0`
  /// or non-finite (default `0.0`); positive finite values are clamped to `[0.05, 4.0]`.
  /// Returns `false` if out of range or if a `.walk` / `.fly` bookmark has no `walkthroughController`.
  @discardableResult
  public func goToBookmark(at index: Int, duration: Double = 0.0) -> Bool {
    guard index >= 0, index < bookmarks.count else { return false }
    let bm = bookmarks[index]
    let clampedDuration =
      (duration.isFinite && duration > 0.0) ? max(0.05, min(4.0, duration)) : 0.0

    switch bm.mode {
    case .orbit:
      var crossing = false
      if let wt = walkthroughController, wt.mode != .orbit {
        crossing = true
        wt.setNavigationMode(.orbit)
      }
      let rawShift = (bm.lensShift?.isFinite == true) ? bm.lensShift! : 0.0
      let clampedShift = max(-CameraBookmark.maxLensShift, min(CameraBookmark.maxLensShift, rawShift))
      let shift = (clampedShift == 0.0) ? 0.0 : clampedShift
      onApplyOrbitPose?(bm.toOrbitPose(), bm.fovDeg, shift, crossing ? 0.0 : clampedDuration)
      activeBookmarkIndex = index
      onBookmarkChanged?(index, bm)
      return true

    case .walk, .fly:
      guard let wt = walkthroughController else { return false }
      let targetMode: WalkthroughNavigationMode = (bm.mode == .fly) ? .fly : .walkthrough
      let applied = wt.goToPose(
        eye: bm.eye,
        target: bm.target,
        yawDeg: bm.yawDeg,
        pitchDeg: bm.pitchDeg,
        eyeHeight: bm.eyeHeight,
        fovDeg: bm.fovDeg,
        lensShift: bm.lensShift,
        mode: targetMode,
        duration: clampedDuration
      )
      guard applied else { return false }
      activeBookmarkIndex = index
      onBookmarkChanged?(index, bm)
      return true
    }
  }

  /// Advances to the next bookmark (wrapping around; starts at index `0` when none is active).
  @discardableResult
  public func nextBookmark(duration: Double = 0.0) -> Bool {
    guard !bookmarks.isEmpty else { return false }
    let nextIdx: Int
    if let idx = activeBookmarkIndex {
      nextIdx = (idx + 1) % bookmarks.count
    } else {
      nextIdx = 0
    }
    return goToBookmark(at: nextIdx, duration: duration)
  }

  /// Moves to the previous bookmark (wrapping around; starts at index `count - 1` when none is active).
  @discardableResult
  public func prevBookmark(duration: Double = 0.0) -> Bool {
    guard !bookmarks.isEmpty else { return false }
    let prevIdx: Int
    if let idx = activeBookmarkIndex {
      prevIdx = (idx - 1 + bookmarks.count) % bookmarks.count
    } else {
      prevIdx = bookmarks.count - 1
    }
    return goToBookmark(at: prevIdx, duration: duration)
  }
}
