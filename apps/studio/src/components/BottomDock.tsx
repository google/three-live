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

export function BottomDock({
  activeBookmark, activeTab, bookmarkNames, contextualTabIcon, contextualTabId,
  contextualTabLabel, contextualTabVisible, drawerOpen, hasSolar, isWalking, isWide, photoMode,
  photoOpen, selectDrawerTab, setDrawerOpen, setFrameOpen, setHistoryOpen, setLayersOpen,
  setSunOpen, setWalkFov, showWalk, sunOpen, walkFov, onClearSelection, onSelectBookmark,
  onSetNavigation, onEnterPhotoMode, onResetCamera,
}) {
  return (
    <HStack
      id="studio_dock"
      className={drawerOpen && isWide
          ? 'studio-pill studio-interactive studio-scroll-x studio-dock-shifted studio-dock-bar'
          : 'studio-pill studio-interactive studio-scroll-x studio-dock-bar'}
     >
      {showWalk ? (
        <HStack
          className="studio-dock-track">
          <Button
            className={!isWalking ? 'studio-btn studio-dock-seg-active' : 'studio-btn studio-dock-seg'}
            onClick={() => onSetNavigation('orbit')}>
            Orbit
          </Button>
          <Button
            className={isWalking ? 'studio-btn studio-dock-seg-active' : 'studio-btn studio-dock-seg'}
            onClick={() => {
              onSetNavigation('walkthrough');
              if (!activeBookmark && bookmarkNames.length > 0) {
                onSelectBookmark(bookmarkNames[0]);
              }
            }}>
            Walk
          </Button>
        </HStack>
      ) : (
        <Button
          className="studio-btn studio-pill-btn-active"
          onClick={() => onSetNavigation('orbit')}>
          Orbit
        </Button>
      )}
      {isWalking && (
        <HStack className="studio-g-6 studio-items-center studio-px-6">
          <Text className="studio-tabular studio-caption">
            {'FOV ' + walkFov + '°'}
          </Text>
          <Box className="studio-w-76">
            <Slider
              min={20}
              max={110}
              step={1}
              value={walkFov}
              aria-label="Walk field of view"
              onInput={(e) => setWalkFov(Number(e.target.value))}
              onChange={(e) => setWalkFov(Number(e.target.value))}
            />
          </Box>
        </HStack>
      )}
      <Box className="studio-divider-v-soft" />
      {hasSolar && (
        <Button
          className={sunOpen ? 'studio-btn studio-pill-btn-active' : 'studio-btn studio-pill-btn'}
          onClick={() => {
            setFrameOpen(false);
            setLayersOpen(false);
            setSunOpen((prev) => !prev);
          }}>
          Sun ▾
        </Button>
      )}
      <Button
        id="studio_photo_btn"
        className={photoMode || photoOpen ? 'studio-btn studio-pill-btn-active' : 'studio-btn studio-pill-btn'}
        onClick={() => onEnterPhotoMode()}>
        Photo
      </Button>
      <Button
        className="studio-btn studio-pill-btn"
        onClick={() => onResetCamera()}>
        Reset
      </Button>
      <Box className="studio-divider-v-soft" />
      {contextualTabVisible && (
        <Button
          className={drawerOpen && activeTab === contextualTabId ? 'studio-btn studio-pill-btn-active' : 'studio-btn studio-pill-btn'}
          onClick={() => {
            if (drawerOpen && activeTab === contextualTabId) {
              setDrawerOpen(false);
            } else {
              setDrawerOpen(true);
              selectDrawerTab(contextualTabId);
            }
          }}>
          {contextualTabIcon ? contextualTabIcon + ' ' + contextualTabLabel : contextualTabLabel}
        </Button>
      )}
      <Button
        className={drawerOpen && activeTab === 'inspect' ? 'studio-btn studio-pill-btn-active' : 'studio-btn studio-pill-btn'}
        onClick={() => {
          if (drawerOpen && activeTab === 'inspect') {
            setDrawerOpen(false);
          } else {
            setDrawerOpen(true);
            selectDrawerTab('inspect');
          }
        }}>
        Inspect
      </Button>
      <Button
        className={drawerOpen && activeTab === 'edit' ? 'studio-btn studio-pill-btn-active' : 'studio-btn studio-pill-btn'}
        onClick={() => {
          if (drawerOpen && activeTab === 'edit') {
            setDrawerOpen(false);
            setHistoryOpen(false);
            onClearSelection();
          } else {
            setDrawerOpen(true);
            selectDrawerTab('edit');
          }
        }}>
        Edit ✦
      </Button>
    </HStack>
  );
}

export function ArPill({arStatus, xrDevice, xrEnterLabel, onActivateAR}) {
  return (
    <Button
      id="studio_ar_pill"
      className="studio-pill studio-interactive studio-btn studio-ar-pill"
      onClick={() => onActivateAR()}>
      {arStatus !== 'off' ? 'Exit AR' : xrDevice === 'headset' ? xrEnterLabel : 'View in AR'}
    </Button>
  );
}

export function ArHint({arStatus}) {
  return (
    <Text id="studio_ar_hint" className="studio-pill studio-ar-hint">
      {arStatus === 'placed'
        ? 'Drag to move, pinch to scale, twist to turn'
        : arStatus === 'ready'
          ? 'Tap to place'
          : 'Move your phone slowly over the floor or a table'}
    </Text>
  );
}
