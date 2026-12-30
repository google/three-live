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

export function ViewfinderMatte({vfFrameH, vfFrameW, vfPadX, vfPadY}) {
  return (
    <Box id="studio_viewfinder_matte" className="studio-viewfinder-matte">
      {vfPadY !== '0px' && (
        <Box
          className="studio-viewfinder-bar"
          style={{top: '0px', left: '0px', width: '100%', height: vfPadY}}
        />
      )}
      {vfPadY !== '0px' && (
        <Box
          className="studio-viewfinder-bar"
          style={{bottom: '0px', left: '0px', width: '100%', height: vfPadY}}
        />
      )}
      {vfPadX !== '0px' && (
        <Box
          className="studio-viewfinder-bar"
          style={{top: vfPadY, left: '0px', width: vfPadX, height: vfFrameH}}
        />
      )}
      {vfPadX !== '0px' && (
        <Box
          className="studio-viewfinder-bar"
          style={{top: vfPadY, right: '0px', width: vfPadX, height: vfFrameH}}
        />
      )}
      <Box
        id="studio_viewfinder_frame"
        className="studio-viewfinder-frame"
        style={{top: vfPadY, left: vfPadX, width: vfFrameW, height: vfFrameH}}
      />
    </Box>
  );
}

export function ViewfinderTopBar({
  activeBookmark, frameAutoBusy, frameSaveName, frameSaveOpen, photoBusy, photoOrientation,
  setFrameSaveName, setFrameSaveOpen,
}) {
  const effectivePhotoOrientation = photoOrientation === 'portrait' ? 'portrait' : 'landscape';
  return (
    <HStack
      id="studio_viewfinder_top"
      className="studio-pill studio-interactive studio-scroll-x studio-vf-top"
     >
      <HStack
        id="studio_photo_orientation_toggle"
        className="studio-pill-group">
        <Button
          id="studio_photo_orient_landscape"
          className={effectivePhotoOrientation === 'landscape' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
          disabled={photoBusy || frameAutoBusy}
          aria-label="Landscape 4:3"
          onClick={() => Aether.host('studio.setPhotoOrientation', {orientation: 'landscape'})}>
          4:3
        </Button>
        <Button
          id="studio_photo_orient_portrait"
          className={effectivePhotoOrientation === 'portrait' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
          disabled={photoBusy || frameAutoBusy}
          aria-label="Portrait 3:4"
          onClick={() => Aether.host('studio.setPhotoOrientation', {orientation: 'portrait'})}>
          3:4
        </Button>
      </HStack>
      <Box className="studio-divider-v" />
      {frameSaveOpen ? (
        <HStack className="studio-g-4 studio-items-center">
          <input
            id="studio_frame_save_input"
            type="text"
            className="studio-input studio-input-bm"
            aria-label="Bookmark name"
            placeholder="View name"
            value={frameSaveName}
            onChange={(e) => setFrameSaveName(e.target.value)}
          />
          <Button
            id="studio_frame_save_confirm_btn"
            className="studio-btn studio-chip-btn-active"
            onClick={() => Aether.host('studio.saveBookmarkView', {name: frameSaveName})}>
            Save
          </Button>
          <Button
            id="studio_frame_save_cancel_btn"
            className="studio-btn studio-chip-btn"
            onClick={() => {
              setFrameSaveOpen(false);
              setFrameSaveName('');
            }}>
            Cancel
          </Button>
        </HStack>
      ) : (
        <HStack className="studio-g-4 studio-items-center">
          {activeBookmark ? (
            <Button
              id="studio_frame_update_bm_btn"
              className="studio-btn studio-pill-btn"
              onClick={() => Aether.host('studio.saveBookmarkView', {name: activeBookmark})}>
              {'Update "' + activeBookmark + '"'}
            </Button>
          ) : null}
          <Button
            id="studio_frame_save_as_btn"
            className="studio-btn studio-pill-btn"
            onClick={() => {
              setFrameSaveName('');
              setFrameSaveOpen(true);
            }}>
            {activeBookmark ? 'Save as…' : 'Save view'}
          </Button>
        </HStack>
      )}
      <Box className="studio-divider-v" />
      <Button
        id="studio_viewfinder_exit_btn"
        className="studio-btn studio-pill-btn"
        aria-label="Exit photo mode"
        onClick={() => Aether.host('studio.exitPhotoMode')}>
        Exit
      </Button>
    </HStack>
  );
}

export function ViewfinderFrameControls({
  cutawayMode, frameAutoBusy, frameAutoError, frameAutoStatus, frameEyeHeight, frameIsLevel,
  frameLensMm, frameOpen, hasModel, hiddenMeshList, isWalking, photoMode, photoOpen,
  popoverBottom, selections, setFrameOpen,
}) {
  const frameHasSelection = selections.length > 0;
  const frameTargetLabel = selections.length > 0 ? selections[selections.length - 1].mesh : '';
  const frameStatusLabel =
    (frameIsLevel ? 'Level' : 'Tilted') + (frameLensMm > 0 ? ' · ' + frameLensMm + 'mm' : '');
  const hiddenMeshCount = hiddenMeshList.length;
  return (
    <>
      {photoMode && !photoOpen && frameAutoBusy && (
        <Box
          id="studio_frame_auto_status"
          className="studio-pill studio-vf-status"
          style={{bottom: popoverBottom}}>
          <Text className="studio-label-strong-accent">
            {frameAutoStatus || 'Auto-framing…'}
          </Text>
        </Box>
      )}

      {photoMode && !photoOpen && frameAutoError && !frameAutoBusy && (
        <HStack
          id="studio_frame_auto_error"
          className="studio-interactive studio-vf-error"
          style={{bottom: popoverBottom}}>
          <Text className="studio-body-err-soft studio-flex-1 studio-min-w-160">
            {frameAutoError}
          </Text>
          <HStack className="studio-g-6 studio-items-center">
            <Button
              id="studio_frame_error_settings_btn"
              type="button"
              className="studio-btn studio-chip-btn"
              onClick={() => Aether.host('studio.openAutoFrameAiSettings')}>
              AI Settings
            </Button>
            <Button
              id="studio_frame_error_dismiss_btn"
              type="button"
              className="studio-btn studio-chip-btn"
              aria-label="Dismiss auto-frame error"
              onClick={() => Aether.host('studio.dismissFrameError')}>
              ✕
            </Button>
          </HStack>
        </HStack>
      )}

      {/* Camera Adjust Popover (deterministic architectural framing tools inside Photo viewfinder) */}
      {photoMode && !photoOpen && hasModel && frameOpen && (
        <VStack
          id="studio_frame_popover"
          className="studio-glass studio-interactive studio-dock-popover"
          style={{bottom: popoverBottom}}>
          <HStack className="studio-row-between studio-w-full">
            <VStack className="studio-g-2">
              <Text className="studio-subheading">
                {'Adjust · ' + frameStatusLabel}
              </Text>
              <Text className="studio-caption">
                Vertical walls, lens focal length & foreground framing
              </Text>
            </VStack>
            <Button
              id="studio_frame_close_btn"
              className="studio-btn studio-chip-btn"
              aria-label="Close frame controls"
              onClick={() => setFrameOpen(false)}>
              ✕
            </Button>
          </HStack>

          <HStack className="studio-g-4 studio-wrap studio-items-center studio-w-full">
            <Button
              id="studio_frame_level_btn"
              className={frameIsLevel ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
              onClick={() => Aether.host('studio.levelCamera')}>
              Level 90°
            </Button>
            <Box className="studio-divider-v-sm" />
            <Button
              id="studio_frame_lens_18"
              className={frameLensMm === 18 ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
              onClick={() => Aether.host('studio.setLensMm', {mm: 18})}>
              18mm
            </Button>
            <Button
              id="studio_frame_lens_24"
              className={frameLensMm === 24 ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
              onClick={() => Aether.host('studio.setLensMm', {mm: 24})}>
              24mm
            </Button>
            <Button
              id="studio_frame_lens_35"
              className={frameLensMm === 35 ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
              onClick={() => Aether.host('studio.setLensMm', {mm: 35})}>
              35mm
            </Button>
            <Button
              id="studio_frame_lens_50"
              className={frameLensMm === 50 ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
              onClick={() => Aether.host('studio.setLensMm', {mm: 50})}>
              50mm
            </Button>
          </HStack>

          {isWalking && (
            <HStack className="studio-g-6 studio-wrap studio-items-center studio-w-full">
              <Text className="studio-caption">Height</Text>
              <Button
                id="studio_frame_height_interior"
                className={Math.abs(frameEyeHeight - 1.25) < 0.05 ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                onClick={() => Aether.host('studio.setEyeHeight', {meters: 1.25})}>
                Interior 1.25m
              </Button>
              <Button
                id="studio_frame_height_eye"
                className={Math.abs(frameEyeHeight - 1.65) < 0.05 ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                onClick={() => Aether.host('studio.setEyeHeight', {meters: 1.65})}>
                Eye 1.65m
              </Button>
            </HStack>
          )}

          <HStack className="studio-row-between studio-g-6 studio-w-full studio-wrap">
            {frameHasSelection ? (
              <Text
                className="studio-caption-bright studio-truncate studio-flex-1 studio-min-w-80">
                {'Target: ' + frameTargetLabel}
              </Text>
            ) : (
              <Text className="studio-caption-dim studio-flex-1">
                Click a wall or window to center or square up
              </Text>
            )}
            {frameHasSelection && (
              <HStack className="studio-g-4 studio-items-center">
                <Button
                  id="studio_frame_center_btn"
                  className="studio-btn studio-chip-btn"
                  onClick={() => Aether.host('studio.centerOnSelection')}>
                  Center
                </Button>
                <Button
                  id="studio_frame_square_btn"
                  className="studio-btn studio-chip-btn"
                  onClick={() => Aether.host('studio.squareUpSelection')}>
                  Square up
                </Button>
              </HStack>
            )}
          </HStack>

          <HStack className="studio-g-4 studio-wrap studio-items-center studio-w-full">
            <Button
              id="studio_frame_cutaway_btn"
              className={cutawayMode === 'auto' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
              onClick={() => Aether.host('studio.toggleCutaway')}>
              {cutawayMode === 'auto' ? 'Cutaway: On' : 'Cutaway: Off'}
            </Button>
            {frameHasSelection && (
              <Button
                id="studio_frame_hide_sel_btn"
                className="studio-btn studio-chip-btn"
                onClick={() => Aether.host('studio.hideSelectedMeshes')}>
                Hide selected
              </Button>
            )}
            {hiddenMeshCount > 0 && (
              <Button
                id="studio_frame_restore_hidden_btn"
                className="studio-btn studio-chip-btn-active"
                onClick={() => Aether.host('studio.restoreHiddenMeshes')}>
                {'Restore hidden (' + hiddenMeshCount + ')'}
              </Button>
            )}
          </HStack>
        </VStack>
      )}
    </>
  );
}

export function ViewfinderBottomBar({
  canRenderCycles, frameAutoBusy, frameHasUndo, frameOpen, hasSolar, photoBusy,
  photoCanNativeShare, photoPendingSource, photoRendering, setFrameOpen, setSunOpen, sunOpen,
}) {
  return (
    <HStack
      id="studio_viewfinder_bar"
      className="studio-pill studio-interactive studio-scroll-x studio-dock-bar"
     >
      <Button
        id="studio_frame_auto_btn"
        className={frameAutoBusy ? 'studio-btn studio-pill-btn-active' : 'studio-btn studio-pill-btn'}
        disabled={photoBusy || frameAutoBusy}
        onClick={() => Aether.host('studio.autoFrameShot')}>
        {frameAutoBusy ? 'Framing…' : 'Auto-frame ✦'}
      </Button>
      {frameAutoBusy && (
        <Button
          id="studio_frame_auto_cancel_btn"
          className="studio-btn studio-pill-btn"
          onClick={() => Aether.host('studio.cancelAutoFrame')}>
          Cancel
        </Button>
      )}
      {!frameAutoBusy && frameHasUndo && (
        <Button
          id="studio_frame_undo_btn"
          className="studio-btn studio-pill-btn"
          disabled={photoBusy}
          onClick={() => Aether.host('studio.undoFrame')}>
          Undo
        </Button>
      )}
      <Button
        id="studio_frame_btn"
        className={frameOpen ? 'studio-btn studio-pill-btn-active' : 'studio-btn studio-pill-btn'}
        disabled={photoBusy || frameAutoBusy}
        onClick={() => {
          setSunOpen(false);
          setFrameOpen((prev) => !prev);
        }}>
        Adjust ▾
      </Button>
      {hasSolar && (
        <Button
          className={sunOpen ? 'studio-btn studio-pill-btn-active' : 'studio-btn studio-pill-btn'}
          disabled={photoBusy || frameAutoBusy}
          onClick={() => {
            setFrameOpen(false);
            setSunOpen((prev) => !prev);
          }}>
          Sun ▾
        </Button>
      )}
      <Box className="studio-divider-v" />
      <Button
        id="studio_vf_make_photoreal"
        className={photoBusy || photoRendering ? 'studio-btn studio-btn-vf-primary studio-btn-primary-busy' : 'studio-btn studio-btn-vf-primary'}
        disabled={photoBusy || photoRendering || frameAutoBusy}
        onClick={() => Aether.host('studio.shootPhoto', {action: 'photoreal'})}>
        {photoRendering && photoPendingSource !== 'cycles' ? 'Rendering...' : 'Make Photoreal ✦'}
      </Button>
      {canRenderCycles && (
        <Button
          id="studio_vf_render_cycles"
          className="studio-btn studio-pill-btn"
          disabled={photoBusy || photoRendering || frameAutoBusy}
          onClick={() => Aether.host('studio.shootPhoto', {action: 'cycles'})}>
          {photoRendering && photoPendingSource === 'cycles' ? 'Rendering...' : 'Render Cycles'}
        </Button>
      )}
      <Button
        className="studio-btn studio-pill-btn"
        disabled={photoBusy || frameAutoBusy}
        onClick={() => Aether.host('studio.shootPhoto', {action: 'share'})}>
        {photoCanNativeShare ? 'Share' : 'Copy'}
      </Button>
      <Button
        id="studio_vf_save_btn"
        className="studio-btn studio-pill-btn"
        disabled={photoBusy || frameAutoBusy}
        onClick={() => Aether.host('studio.shootPhoto', {action: 'save'})}>
        {photoBusy ? 'Saving…' : 'Save 3D'}
      </Button>
    </HStack>
  );
}
