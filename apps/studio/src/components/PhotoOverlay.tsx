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

export function PhotoOverlay({
  bridgeCyclesLabel, canRenderCycles, closePhotoPreview, frameAutoBusy, photo3dDataUrl,
  photoBackendLabel, photoBusy, photoCanNativeShare, photoCanPhotoreal, photoError,
  photoErrorSource, photoHeight, photoMode, photoOrientation, photoPendingSource,
  photoRealDataUrl, photoRenderSource, photoRendering, photoScenePrompt, photoSplitPct,
  photoStageH, photoStageW, photoTweak, photoViewMode, photoWidth, setPhotoSplitPct,
  setPhotoTweak, setPhotoViewMode,
}) {
  const photoHasReal = Boolean(photoRealDataUrl);
  const photoActiveVariant = photoHasReal && photoViewMode !== '3d' ? 'photoreal' : '3d';
  const photoDimsLabel = photoWidth > 0 && photoHeight > 0 ? photoWidth + ' × ' + photoHeight : '';
  const photoSaveLabel = !photoHasReal
    ? 'Save'
    : photoActiveVariant === 'photoreal'
      ? photoRenderSource === 'cycles'
        ? 'Save Cycles'
        : 'Save Photoreal'
      : 'Save 3D';
  const effectivePhotoOrientation = photoOrientation === 'portrait' ? 'portrait' : 'landscape';
  return (
    <Box id="studio_photo_overlay" className="studio-photo-overlay">
      <Box
        className="studio-photo-scrim"
        onClick={() =>
          photoMode ? Aether.host('studio.reframePhoto') : Aether.host('studio.exitPhotoMode')
        }
      />
      <VStack className="studio-photo-panel studio-scroll">
        {/* Minimal Header: Reframe button, 3D Capture badge or 3D | Split | Photoreal, dimensions, close */}
        <HStack className="studio-row-between studio-g-8 studio-w-full">
          <HStack className="studio-g-8 studio-items-center studio-wrap">
            {photoMode && (
              <Button
                id="studio_photo_reframe_btn"
                className="studio-btn studio-chip-btn"
                disabled={photoBusy}
                onClick={() => Aether.host('studio.reframePhoto')}>
                ← Reframe
              </Button>
            )}
            <Text className="studio-heading">
              Photo
            </Text>
            {!photoHasReal && (
              <Box
                className="studio-photo-badge">
                <Text className="studio-caption-strong-bright">
                  3D Capture
                </Text>
              </Box>
            )}
            {photoHasReal && (
              <HStack
                className="studio-pill-group">
                <Button
                  className={photoViewMode === '3d' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => setPhotoViewMode('3d')}>
                  3D
                </Button>
                <Button
                  className={photoViewMode === 'split' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => setPhotoViewMode('split')}>
                  Split
                </Button>
                <Button
                  className={photoViewMode === 'photoreal' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                  onClick={() => setPhotoViewMode('photoreal')}>
                  {photoRenderSource === 'cycles' ? 'Cycles' : 'Photoreal'}
                </Button>
              </HStack>
            )}
            {photoDimsLabel && (
              <Text
                className="studio-photo-desktop-meta studio-caption"
               >
                {photoDimsLabel}
              </Text>
            )}
          </HStack>
          <Button
            className="studio-btn studio-chip-btn"
            aria-label="Close photo preview"
            onClick={closePhotoPreview}>
            ×
          </Button>
        </HStack>

        {/* Preview / Comparison Stage (exact captured screen aspect ratio) */}
        <Box className="studio-photo-stage">
          {photoBusy ? (
            <Box
              className="studio-photo-stage-center"
              style={{width: photoStageW, height: photoStageH}}>
              <Text className="studio-body-md">
                Capturing photo...
              </Text>
            </Box>
          ) : photoHasReal && photoViewMode === 'split' ? (
            <Box
              className="studio-photo-split studio-photo-split-frame"
              style={{width: photoStageW, height: photoStageH}}>
              <Image
                src={photoRealDataUrl}
                alt="AI photoreal render"
                className="studio-photo-split-img"
                style={{width: photoStageW, height: photoStageH, objectFit: 'cover'}}
              />
              <Box
                className="studio-photo-split-clip"
                style={{width: photoSplitPct + '%', height: photoStageH}}>
                <Image
                  src={photo3dDataUrl}
                  alt="3D viewport capture"
                  className="studio-photo-split-img"
                  style={{width: photoStageW, height: photoStageH, objectFit: 'cover'}}
                />
              </Box>
              <Box
                className="studio-photo-split-line"
                style={{left: photoSplitPct + '%'}}
              />
              <Box
                className="studio-split-handle studio-photo-split-knob"
                style={{left: photoSplitPct + '%'}}>
                <Text className="studio-caption-bold">
                  ◂▸
                </Text>
              </Box>
              <Box
                className="studio-photo-split-tag studio-left-8">
                <Text className="studio-caption-strong-light">3D</Text>
              </Box>
              <Box
                className="studio-photo-split-tag studio-right-8">
                <Text className="studio-caption-strong-accent">
                  {photoRenderSource === 'cycles'
                    ? bridgeCyclesLabel || 'Blender Cycles'
                    : photoBackendLabel
                      ? 'Photoreal · ' + photoBackendLabel
                      : 'Photoreal'}
                </Text>
              </Box>
              <Box
                className="studio-split-slider-wrap studio-photo-split-slider-overlay"
               >
                <Slider
                  className="studio-split-slider"
                  min={0}
                  max={100}
                  step={1}
                  value={photoSplitPct}
                  aria-label="Before and after split comparison"
                  onChange={(e) => setPhotoSplitPct(Number(e.target.value))}
                />
              </Box>
            </Box>
          ) : photoHasReal && photoViewMode === 'photoreal' ? (
            <Image
              src={photoRealDataUrl}
              alt="AI photoreal render"
              className="studio-photo-single-img"
              style={{width: photoStageW, height: photoStageH, objectFit: 'contain'}}
            />
          ) : photo3dDataUrl ? (
            <Image
              src={photo3dDataUrl}
              alt="3D viewport photo"
              className="studio-photo-single-img"
              style={{width: photoStageW, height: photoStageH, objectFit: 'contain'}}
            />
          ) : (
            <Box
              className="studio-photo-stage-center"
              style={{width: photoStageW, height: photoStageH}}>
              <Text className="studio-body-md">
                No photo captured yet
              </Text>
            </Box>
          )}

          {photoRendering && (
            <Box
              className="studio-pill studio-photo-busy-pill"
             >
              <Text className="studio-label-strong-accent">
                {photoPendingSource === 'cycles' ? 'Rendering with Cycles...' : 'Rendering photoreal...'}
              </Text>
            </Box>
          )}
        </Box>

        {/* Actionable inline Photoreal error banner */}
        {photoError && (
          <HStack
            id="studio_photo_error_banner"
            className="studio-banner-err-row">
            <Text className="studio-body-err-soft studio-flex-1 studio-min-w-180">
              {photoError}
            </Text>
            <HStack className="studio-g-6 studio-items-center">
              <Button
                id="studio_photo_error_retry_btn"
                type="button"
                className="studio-btn studio-btn-danger-retry"
                disabled={photoRendering || photoBusy || !photo3dDataUrl}
                onClick={() => {
                  if (photoErrorSource === 'cycles') {
                    Aether.host('studio.renderCycles');
                  } else {
                    Aether.host('studio.photorealRender', {
                      tweak: photoTweak,
                      prompt: photoScenePrompt,
                    });
                  }
                }}>
                Retry
              </Button>
              {photoErrorSource !== 'cycles' && (
                <Button
                  id="studio_photo_error_settings_btn"
                  type="button"
                  className="studio-btn studio-chip-btn"
                  onClick={() => Aether.host('studio.openPhotoAiSettings')}>
                  AI Settings
                </Button>
              )}
              <Button
                id="studio_photo_error_dismiss_btn"
                type="button"
                className="studio-btn studio-chip-btn"
                aria-label="Dismiss photoreal error"
                onClick={() => Aether.host('studio.dismissPhotoError')}>
                ✕
              </Button>
            </HStack>
          </HStack>
        )}

        {/* Post-render Refinement Row (shown ONLY after an AI Photoreal render exists) */}
        {photoHasReal && photoRenderSource !== 'cycles' && (
          <form
            className="studio-w-full"
            onSubmit={(e) => {
              e.preventDefault();
              Aether.host('studio.photorealRender', {
                tweak: photoTweak,
                prompt: photoScenePrompt,
              });
            }}>
            <HStack className="studio-g-8 studio-items-center studio-w-full">
              <Box className="studio-grow">
                <Input
                  id="studio_photo_tweak_input"
                  className="studio-input"
                  aria-label="Photoreal tweaks"
                  placeholder="Optional tweaks (e.g. warmer dusk, light rain)..."
                  value={photoTweak}
                  onChange={(e) => setPhotoTweak(e.target.value)}
                  onSubmit={() =>
                    Aether.host('studio.photorealRender', {
                      tweak: photoTweak,
                      prompt: photoScenePrompt,
                    })
                  }
                />
              </Box>
              <Button
                type="button"
                className={photoRendering ? 'studio-btn studio-btn-primary studio-nowrap studio-p-8-14 studio-btn-primary-busy' : 'studio-btn studio-btn-primary studio-nowrap studio-p-8-14'}
                disabled={photoRendering || photoBusy || frameAutoBusy || !photo3dDataUrl}
                onClick={() =>
                  Aether.host('studio.photorealRender', {
                    tweak: photoTweak,
                    prompt: photoScenePrompt,
                  })
                }>
                {photoRendering ? 'Rendering...' : 'Re-render ✦'}
              </Button>
            </HStack>
          </form>
        )}

        {/* Bottom Action Bar: 1-click Make Photoreal (pre-render) + Share & Save */}
        <HStack
          className="studio-photo-footer">
          <HStack className="studio-g-8 studio-items-center studio-wrap">
            {(!photoHasReal || photoRenderSource === 'cycles') && (
              <Button
                id="studio_photo_make_photoreal"
                className={photoRendering && photoPendingSource !== 'cycles' ? 'studio-btn studio-btn-primary studio-nowrap studio-btn-primary-busy' : 'studio-btn studio-btn-primary studio-nowrap'}
                disabled={photoRendering || photoBusy || !photo3dDataUrl}
                onClick={() => {
                  if (photoCanPhotoreal) {
                    Aether.host('studio.photorealRender', {
                      tweak: '',
                      prompt: photoScenePrompt,
                    });
                  } else {
                    Aether.host('studio.openPhotoAiSettings');
                  }
                }}>
                {photoRendering && photoPendingSource !== 'cycles' ? 'Rendering...' : 'Make Photoreal ✦'}
              </Button>
            )}
            {photoHasReal && (
              <Text
                className="studio-photo-desktop-meta studio-caption"
               >
                {photoActiveVariant === 'photoreal'
                  ? photoRenderSource === 'cycles'
                    ? bridgeCyclesLabel || 'Blender Cycles'
                    : photoBackendLabel
                      ? 'AI Photoreal · ' + photoBackendLabel
                      : 'AI Photoreal'
                  : '3D Capture'}
              </Text>
            )}
            {canRenderCycles && (
              <Button
                id="studio_photo_render_cycles"
                className="studio-btn studio-chip-btn"
                disabled={photoRendering || photoBusy || !photo3dDataUrl}
                onClick={() => Aether.host('studio.renderCycles')}>
                {photoRendering && photoPendingSource === 'cycles' ? 'Rendering...' : 'Render Cycles'}
              </Button>
            )}
          </HStack>
          <HStack className="studio-g-8 studio-items-center">
            <Button
              className="studio-btn studio-chip-btn"
              disabled={photoBusy || frameAutoBusy || !photo3dDataUrl}
              onClick={() => Aether.host('studio.sharePhoto', {variant: photoActiveVariant})}>
              {photoCanNativeShare ? 'Share' : 'Copy'}
            </Button>
            <Button
              id="studio_photo_save_btn"
              className="studio-btn studio-btn-secondary"
              disabled={photoBusy || frameAutoBusy || !photo3dDataUrl}
              onClick={() => Aether.host('studio.savePhoto', {variant: photoActiveVariant})}>
              {photoSaveLabel}
            </Button>
          </HStack>
        </HStack>
      </VStack>
    </Box>
  );
}
