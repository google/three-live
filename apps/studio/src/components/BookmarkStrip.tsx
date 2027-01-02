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

export function BookmarkStrip({
  activeBookmark, bookmarkNames, drawerOpen, isWide, photoMode, shiftedAboveReplay, onSelectBookmark,
}) {
  const shifted = !photoMode && drawerOpen && isWide;
  const baseClass = shifted
    ? 'studio-pill studio-interactive studio-scroll-x studio-dock-shifted studio-bookmark-strip'
    : 'studio-pill studio-interactive studio-scroll-x studio-bookmark-strip';
  return (
    <HStack
      className={shiftedAboveReplay ? baseClass + ' studio-bookmark-strip-above-replay' : baseClass}
     >
      {bookmarkNames.map((bm) => (
        <Button
          key={bm}
          className={activeBookmark === bm ? 'studio-btn studio-pill-btn-active' : 'studio-btn studio-pill-btn'}
          onClick={() => onSelectBookmark(bm)}>
          {bm}
        </Button>
      ))}
    </HStack>
  );
}
