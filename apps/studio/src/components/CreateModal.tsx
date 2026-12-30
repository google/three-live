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

export function CreateModal({
  createError, createMediaBtnLabel, createMediaBusy, createMediaCanSubmit, createMediaFiles,
  createMediaHint, createMediaMode, createMediaPrompt, createMediaSampleBusy,
  createMediaWorkflow, createModalIntent, createOpenNotice, createPasteBusy, createPasteCode,
  createPasteFilename, createPromptBtnLabel, createPromptBusy, createPromptCanSubmit,
  createPromptHint, createPromptMode, createPromptText, createPromptWorkflow, createQueuedFiles,
  createTab, createUrl, createUrlBusy, files, setCreateError, setCreateMediaPrompt,
  setCreatePasteCode, setCreatePasteFilename, setCreatePromptText, setCreateTab, setCreateUrl,
  onOpenCreateAiSettings,
}) {
  return (
    <Box id="studio_create_overlay" className="studio-modal-overlay">
      <Box
        className="studio-modal-scrim"
        onClick={() => Aether.host('studio.closeCreateDialog')}
      />
      <VStack id="studio_create_modal" className="studio-glass studio-modal-panel">
        <HStack
          className="studio-modal-header">
          <Text className="studio-modal-title">
            {createModalIntent === 'replace' ? 'Replace scene' : 'Create scene'}
          </Text>
          <Button
            id="studio_create_close_btn"
            className="studio-btn studio-chip-btn"
            aria-label="Close create dialog"
            onClick={() => Aether.host('studio.closeCreateDialog')}>
            ×
          </Button>
        </HStack>

        <VStack
          className="studio-scroll studio-modal-body"
         >
          <HStack className="studio-seg-track studio-g-2 studio-w-full">
            <Button
              id="studio_create_tab_prompt"
              className={createTab === 'prompt' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
              disabled={createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy}
              onClick={() => {
                if (createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy) return;
                setCreateTab('prompt');
                setCreateError('');
              }}>
              Prompt ✦
            </Button>
            <Button
              id="studio_create_tab_open"
              className={createTab === 'open' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
              disabled={createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy}
              onClick={() => {
                if (createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy) return;
                setCreateTab('open');
                setCreateError('');
              }}>
              Open
            </Button>
            <Button
              id="studio_create_tab_paste"
              className={createTab === 'paste' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
              disabled={createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy}
              onClick={() => {
                if (createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy) return;
                setCreateTab('paste');
                setCreateError('');
              }}>
              Paste JS
            </Button>
            <Button
              id="studio_create_tab_media"
              className={createTab === 'media' ? 'studio-btn studio-seg-item-active' : 'studio-btn studio-seg-item'}
              disabled={createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy}
              onClick={() => {
                if (createPromptBusy || createUrlBusy || createPasteBusy || createMediaBusy || createMediaSampleBusy) return;
                setCreateTab('media');
                setCreateError('');
              }}>
              Images / PDF
            </Button>
          </HStack>

          {/* Mode 0: Prompt (Text-to-3D) */}
          {createTab === 'prompt' && (
            <VStack className="studio-g-12 studio-w-full">
              <VStack className="studio-g-5 studio-w-full">
                <Text className="studio-label">
                  Workflow
                </Text>
                <HStack className="studio-g-6 studio-wrap studio-items-center">
                  <Button
                    id="studio_create_prompt_workflow_general"
                    className={createPromptWorkflow !== 'architecture' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                    disabled={createPromptBusy}
                    onClick={() => Aether.host('studio.setCreatePromptWorkflow', {workflow: 'general'})}>
                    General
                  </Button>
                  <Button
                    id="studio_create_prompt_workflow_arch"
                    className={createPromptWorkflow === 'architecture' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                    disabled={createPromptBusy}
                    onClick={() => Aether.host('studio.setCreatePromptWorkflow', {workflow: 'architecture'})}>
                    Architecture
                  </Button>
                </HStack>
                {createPromptWorkflow === 'architecture' && (
                  <Text className="studio-caption studio-lh-135">
                    Applies the three-live-architecture guide (meters, closed dimension chains, door &amp; pocket orientation, shadow-free glazing, solar defaults, bookmarks).
                  </Text>
                )}
              </VStack>

              <VStack className="studio-g-6 studio-w-full">
                <Text className="studio-label">
                  Describe a 3D scene
                </Text>
                <textarea
                  id="studio_create_prompt_input"
                  className="studio-input studio-textarea studio-prompt-area"
                  rows={5}
                  wrap="soft"
                  placeholder={
                    createPromptWorkflow === 'architecture'
                      ? 'e.g. A single-story 8m × 5m modern cedar ADU with a shed roof, sliding glass terrace door, and warm oak floors'
                      : 'e.g. A mid-century walnut coffee table with a matte ceramic mug and an open book on a woven rug'
                  }
                  value={createPromptText}
                  onChange={(e) => {
                    setCreatePromptText(e.target.value);
                    setCreateError('');
                  }}
                />
                <HStack className="studio-g-6 studio-wrap studio-items-center studio-w-full">
                  <Text className="studio-caption-dim">Try:</Text>
                  <Button
                    id="studio_create_prompt_chip_table"
                    className="studio-btn studio-chip-btn"
                    disabled={createPromptBusy}
                    onClick={() => {
                      setCreatePromptText('A mid-century walnut coffee table with tapered legs, a matte ceramic espresso cup, and an open hardcover art book on a woven rug.');
                      setCreateError('');
                      Aether.host('studio.setCreatePromptWorkflow', {workflow: 'general'});
                    }}>
                    Coffee table
                  </Button>
                  <Button
                    id="studio_create_prompt_chip_lantern"
                    className="studio-btn studio-chip-btn"
                    disabled={createPromptBusy}
                    onClick={() => {
                      setCreatePromptText('A carved granite Japanese stone lantern on moss and stepping stones in front of a low bamboo fence, with a warm glowing paper core.');
                      setCreateError('');
                      Aether.host('studio.setCreatePromptWorkflow', {workflow: 'general'});
                    }}>
                    Garden lantern
                  </Button>
                  <Button
                    id="studio_create_prompt_chip_adu"
                    className="studio-btn studio-chip-btn"
                    disabled={createPromptBusy}
                    onClick={() => {
                      setCreatePromptText('A single-story 8m x 5m modern backyard ADU with vertical cedar siding, shed roof, sliding glass terrace door, kitchen counter, and warm oak floors.');
                      setCreateError('');
                      Aether.host('studio.setCreatePromptWorkflow', {workflow: 'architecture'});
                    }}>
                    Modern ADU
                  </Button>
                </HStack>
              </VStack>

              {createPromptHint && (
                <HStack
                  className="studio-hint-bar">
                  <Text className="studio-body studio-flex-1 studio-min-w-180 studio-lh-135">
                    {createPromptHint}
                  </Text>
                  {createPromptMode !== 'bridge' && (
                    <Button
                      id="studio_create_prompt_connect_ai_btn"
                      className="studio-btn studio-chip-btn-active"
                      onClick={() =>
                        onOpenCreateAiSettings(
                          createPromptMode === 'offline' ? '' : 'bridge',
                          'create-prompt',
                        )
                      }>
                      {createPromptMode === 'offline' ? 'Connect AI…' : 'Connect Bridge →'}
                    </Button>
                  )}
                </HStack>
              )}

              <HStack className="studio-row-between studio-g-8 studio-w-full">
                <Text className="studio-caption-dim">
                  {createPromptMode === 'bridge'
                    ? 'Runs on connected Bridge agent (⌘↵ / Ctrl+↵)'
                    : 'Generates & refines on-device (⌘↵ / Ctrl+↵)'}
                </Text>
                <Button
                  id="studio_create_prompt_submit_btn"
                  className={createPromptBusy || !createPromptCanSubmit || !createPromptText ? 'studio-btn studio-btn-primary-md studio-btn-primary-md-disabled' : 'studio-btn studio-btn-primary-md'}
                  disabled={createPromptBusy || !createPromptCanSubmit || !createPromptText}
                  onClick={() =>
                    Aether.host('studio.submitCreateFromPrompt', {prompt: createPromptText})
                  }>
                  {createPromptBusy ? 'Starting…' : createPromptBtnLabel}
                </Button>
              </HStack>
            </VStack>
          )}

          {/* Mode 1: Open (.glb, .gltf, .js, linked assets, or URL) */}
          {createTab === 'open' && (
            <VStack className="studio-g-12 studio-w-full">
              <Button
                id="studio_create_pick_open_btn"
                className="studio-dropzone"
                onClick={() => Aether.host('studio.pickCreateFiles', {kind: 'open'})}>
                <VStack className="studio-g-4 studio-items-center studio-w-full">
                  <Text className="studio-subheading-accent">
                    Choose files…
                  </Text>
                  <Text className="studio-body-muted">
                    .glb, .gltf, or .js — select multiple to include linked .bin, textures, or modules
                  </Text>
                </VStack>
              </Button>

              {createQueuedFiles.length > 0 && (
                <VStack className="studio-card studio-g-8 studio-w-full">
                  <HStack className="studio-g-6 studio-wrap studio-items-center studio-w-full">
                    {createQueuedFiles.map((f) => (
                      <HStack
                        key={f.id}
                        className={f.isEntry ? 'studio-file-chip studio-file-chip-entry' : 'studio-file-chip'}>
                        <Text className={f.isEntry ? 'studio-body-sky' : 'studio-body-bright'}>
                          {f.name + (f.isEntry ? ' · entry' : '')}
                        </Text>
                        <Button
                          className="studio-btn studio-btn-tag-remove"
                          aria-label={'Remove ' + f.name}
                          onClick={() => Aether.host('studio.removeCreateFile', {kind: 'open', id: f.id})}>
                          ×
                        </Button>
                      </HStack>
                    ))}
                  </HStack>
                  <HStack className="studio-justify-end studio-w-full">
                    <Button
                      id="studio_create_submit_files_btn"
                      className="studio-btn studio-btn-primary-sm"
                      onClick={() => Aether.host('studio.submitCreateFiles')}>
                      {createQueuedFiles.length === 1
                        ? 'Open (1 file)'
                        : 'Open (' + createQueuedFiles.length + ' files)'}
                    </Button>
                  </HStack>
                </VStack>
              )}

              {createOpenNotice && (
                <Box
                  className="studio-banner-warn">
                  <Text className="studio-body-warn">
                    {createOpenNotice}
                  </Text>
                </Box>
              )}

              <HStack className="studio-g-10 studio-items-center studio-w-full">
                <Box className="studio-divider-h-flex" />
                <Text className="studio-caption-strong-dim">OR</Text>
                <Box className="studio-divider-h-flex" />
              </HStack>

              <VStack className="studio-g-6 studio-w-full">
                <Text className="studio-label">
                  Open from URL
                </Text>
                <HStack className="studio-g-6 studio-items-center studio-w-full">
                  <Box className="studio-grow">
                    <Input
                      id="studio_create_url_input"
                      className="studio-input studio-input-sm"
                      placeholder="https://…/model.glb or scene.js"
                      value={createUrl}
                      onChange={(e) => {
                        setCreateUrl(e.target.value);
                        setCreateError('');
                      }}
                    />
                  </Box>
                  <Button
                    id="studio_create_url_btn"
                    className={createUrlBusy || !createUrl ? 'studio-btn studio-btn-primary-md studio-btn-primary-md-disabled studio-p-8-14' : 'studio-btn studio-btn-primary-md studio-p-8-14'}
                    disabled={createUrlBusy || !createUrl}
                    onClick={() => Aether.host('studio.openFromUrl', {url: createUrl})}>
                    {createUrlBusy ? 'Opening…' : 'Open'}
                  </Button>
                </HStack>
                <Text className="studio-caption-dim">
                  Remote URLs require CORS access. Scripts compile inside a sandbox.
                </Text>
              </VStack>
            </VStack>
          )}

          {/* Mode 2: Paste JS */}
          {createTab === 'paste' && (
            <VStack className="studio-g-10 studio-w-full">
              <HStack className="studio-row-between studio-g-8 studio-w-full">
                <HStack className="studio-grow studio-g-6 studio-items-center">
                  <Text className="studio-body-muted studio-nowrap">
                    Filename
                  </Text>
                  <Box className="studio-w-170">
                    <Input
                      id="studio_create_filename_input"
                      className="studio-input studio-text-action-md"
                      placeholder="scene.js"
                      value={createPasteFilename}
                      onChange={(e) => setCreatePasteFilename(e.target.value)}
                    />
                  </Box>
                </HStack>
                <Button
                  id="studio_create_load_example_btn"
                  className="studio-text-action studio-label-strong-accent"
                  onClick={() => Aether.host('studio.loadStarterScript')}>
                  Load example
                </Button>
              </HStack>

              <textarea
                id="studio_create_paste_input"
                className="studio-input studio-code-textarea studio-paste-area"
                rows={12}
                wrap="off"
                placeholder="Paste a Three.js scene script…"
                value={createPasteCode}
                onChange={(e) => {
                  setCreatePasteCode(e.target.value);
                  setCreateError('');
                }}
              />

              <HStack className="studio-row-between studio-g-8 studio-w-full">
                <Text className="studio-caption-dim">
                  Compiles live on-device (⌘↵ / Ctrl+↵)
                </Text>
                <Button
                  id="studio_create_compile_btn"
                  className={createPasteBusy || !createPasteCode ? 'studio-btn studio-btn-primary-md studio-btn-primary-md-disabled' : 'studio-btn studio-btn-primary-md'}
                  disabled={createPasteBusy || !createPasteCode}
                  onClick={() =>
                    Aether.host('studio.compilePastedScript', {
                      code: createPasteCode,
                      filename: createPasteFilename,
                    })
                  }>
                  {createPasteBusy ? 'Compiling…' : 'Compile & View'}
                </Button>
              </HStack>
            </VStack>
          )}

          {/* Mode 3: From Images / PDF (Advanced) */}
          {createTab === 'media' && (
            <VStack className="studio-g-12 studio-w-full">
              <HStack className="studio-g-8 studio-items-start studio-wrap">
                <Box className="studio-badge-amber studio-mt-2">
                  <Text className="studio-micro-bold-warn">
                    ADVANCED
                  </Text>
                </Box>
                <Text className="studio-body-muted studio-flex-1 studio-min-w-180 studio-lh-135">
                  Builds a 3D model from photos, sketches, or PDF plans. Direct API runs a multi-pass draft with visual refinement; a local Bridge adds MCP tools and full GLB audits.
                </Text>
              </HStack>

              <VStack className="studio-g-5 studio-w-full">
                <Text className="studio-label">
                  Workflow
                </Text>
                <HStack className="studio-g-6 studio-wrap studio-items-center">
                  <Button
                    id="studio_create_workflow_general"
                    className={createMediaWorkflow !== 'architecture' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                    disabled={createMediaBusy || createMediaSampleBusy}
                    onClick={() => Aether.host('studio.setCreateMediaWorkflow', {workflow: 'general'})}>
                    General
                  </Button>
                  <Button
                    id="studio_create_workflow_arch"
                    className={createMediaWorkflow === 'architecture' ? 'studio-btn studio-chip-btn-active' : 'studio-btn studio-chip-btn'}
                    disabled={createMediaBusy || createMediaSampleBusy}
                    onClick={() => Aether.host('studio.setCreateMediaWorkflow', {workflow: 'architecture'})}>
                    Architecture
                  </Button>
                </HStack>
                {createMediaWorkflow === 'architecture' && (
                  <Text className="studio-caption studio-lh-135">
                    Applies the three-live-architecture guide (meters, closed dimension chains, door &amp; pocket orientation, shadow-free glazing, solar defaults, bookmarks).
                  </Text>
                )}
              </VStack>

              <Button
                id="studio_create_pick_media_btn"
                className="studio-dropzone"
                disabled={createMediaBusy || createMediaSampleBusy}
                onClick={() => Aether.host('studio.pickCreateFiles', {kind: 'media'})}>
                <VStack className="studio-g-4 studio-items-center studio-w-full">
                  <Text className="studio-subheading-accent">
                    Choose images or PDFs…
                  </Text>
                  <Text className="studio-body-muted">
                    .png, .jpg, .webp, or .pdf — up to 8 files via Direct API (or unlimited on Bridge)
                  </Text>
                </VStack>
              </Button>

              <HStack className="studio-row-between studio-g-8 studio-wrap studio-w-full">
                <Button
                  id="studio_create_sample_adu_btn"
                  className="studio-btn studio-chip-btn studio-wrap-text"
                  disabled={createMediaBusy || createMediaSampleBusy}
                  onClick={() => Aether.host('studio.loadSampleAduDrawings', {})}>
                  {createMediaSampleBusy ? 'Loading sample…' : 'Try sample ADU drawings (5 sheets)'}
                </Button>
                {createMediaFiles.length > 1 && (
                  <Button
                    id="studio_create_clear_media_btn"
                    className="studio-btn studio-btn-ghost-xs"
                    disabled={createMediaBusy || createMediaSampleBusy}
                    onClick={() => Aether.host('studio.removeCreateFile', {kind: 'media', all: 'true'})}>
                    Clear all ({createMediaFiles.length})
                  </Button>
                )}
              </HStack>

              {createMediaFiles.length > 0 && (
                <HStack className="studio-g-6 studio-wrap studio-items-center studio-w-full">
                  {createMediaFiles.map((f) => (
                    <HStack
                      key={f.id}
                      className="studio-file-chip studio-mw-full studio-box">
                      <Text className="studio-body-bright studio-min-w-0 studio-truncate">
                        {f.sizeLabel ? f.name + ' · ' + f.sizeLabel : f.name}
                      </Text>
                      <Button
                        className="studio-btn studio-btn-tag-remove studio-shrink-0"
                        disabled={createMediaBusy || createMediaSampleBusy}
                        aria-label={'Remove ' + f.name}
                        onClick={() => Aether.host('studio.removeCreateFile', {kind: 'media', id: f.id})}>
                        ×
                      </Button>
                    </HStack>
                  ))}
                </HStack>
              )}

              <VStack className="studio-g-5 studio-w-full">
                <Text className="studio-label">
                  Instructions (optional)
                </Text>
                <Input
                  id="studio_create_media_prompt_input"
                  className="studio-input studio-input-sm"
                  placeholder={
                    createMediaWorkflow === 'architecture'
                      ? 'e.g. Match sheet dimensions, cedar siding, warm oak floors'
                      : 'e.g. Modern chair, matte oak frame, 1:1 scale'
                  }
                  value={createMediaPrompt}
                  onChange={(e) => setCreateMediaPrompt(e.target.value)}
                />
              </VStack>

              {createMediaHint && (
                <HStack
                  className="studio-hint-bar">
                  <Text className="studio-body studio-flex-1 studio-min-w-180 studio-lh-135">
                    {createMediaHint}
                  </Text>
                  {createMediaMode !== 'bridge' && (
                    <Button
                      id="studio_create_connect_ai_btn"
                      className="studio-btn studio-chip-btn-active"
                      onClick={() =>
                        onOpenCreateAiSettings(
                          createMediaMode === 'offline' || createMediaMode === 'direct-pdf-unsupported' ? '' : 'bridge',
                          'create-media',
                        )
                      }>
                      {createMediaMode === 'offline'
                        ? 'Connect AI…'
                        : createMediaMode === 'direct-pdf-unsupported'
                          ? 'Switch Provider…'
                          : 'Connect Bridge →'}
                    </Button>
                  )}
                </HStack>
              )}

              <HStack className="studio-justify-end studio-w-full">
                <Button
                  id="studio_create_media_submit_btn"
                  className={createMediaBusy || createMediaSampleBusy || !createMediaCanSubmit ? 'studio-btn studio-btn-primary-md studio-btn-primary-md-disabled' : 'studio-btn studio-btn-primary-md'}
                  disabled={createMediaBusy || createMediaSampleBusy || !createMediaCanSubmit}
                  onClick={() =>
                    Aether.host('studio.submitCreateFromMedia', {prompt: createMediaPrompt})
                  }>
                  {createMediaBusy ? 'Starting…' : createMediaBtnLabel}
                </Button>
              </HStack>
            </VStack>
          )}

          {createError && (
            <Box
              id="studio_create_error_banner"
              className="studio-banner-err">
              <Text className="studio-body-err-soft">
                {createError}
              </Text>
            </Box>
          )}
        </VStack>
      </VStack>
    </Box>
  );
}
