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

export function ProjectTab({
  canShareLink, checksExpanded, checksItems, checksOk, checksSummary, compileMsLabel, entryFile,
  extraExportsList, hasChecks, hasModel, inlineCode, meshCount, modelBytesLabel, modelFile,
  phoneQr, phoneQrNote, phoneQrOpen, primaryGlbSizeLabel, refFiles, setChecksExpanded, sourceFiles,
  subtitle, title, triCount, xrDevice, onCloseProject, onOpenCreateDialog, onOpenOnPhone,
  onOpenScriptModal, onShareLink, onExportModel, onOpenUrl, onPickFiles,
}) {
  const hasScriptSource = Boolean(entryFile || inlineCode);
  const isBridgeScript = Boolean(entryFile && modelFile);
  const isGltfOnly = !hasScriptSource && /\.gltf$/i.test(modelFile);
  const sceneBadge = isBridgeScript ? 'JS → GLB' : hasScriptSource ? 'JS' : isGltfOnly ? 'GLTF' : 'GLB';
  const scenePrimaryName = entryFile || modelFile || title || 'Untitled scene';
  const hasModelBytes = Boolean(modelBytesLabel && modelBytesLabel !== '0 B');
  const sceneMetaLine = isBridgeScript
    ? 'Compiles to ' +
      modelFile +
      (hasModelBytes ? ' (' + modelBytesLabel + ')' : '') +
      ' · ' +
      meshCount +
      ' meshes · ' +
      triCount +
      ' tris'
    : hasScriptSource
      ? meshCount + ' meshes · ' + triCount + ' tris' + (compileMsLabel ? ' · ' + compileMsLabel : '')
      : (hasModelBytes ? modelBytesLabel + ' · ' : '') + meshCount + ' meshes · ' + triCount + ' tris';
  return (
    <ScrollView
      className="studio-scroll studio-tab-scroll"
     >
      <VStack className="studio-tab-stack">
        {/* Unified Scene Card (.glb / .gltf / .js / Bridge .js -> .glb) */}
        <VStack id="studio_scene_card" className="studio-card studio-g-8 studio-w-full">
          <HStack className="studio-row-between studio-w-full">
            <Text className="studio-section-label">
              SCENE
            </Text>
            <Button
              id="studio_replace_scene_btn"
              className="studio-text-action studio-text-action-accent"
              onClick={() =>
                onOpenCreateDialog({
                  intent: hasModel ? 'replace' : 'create',
                  tab: 'open',
                })
              }>
              {hasModel ? 'Replace' : 'Open'}
            </Button>
          </HStack>

          {!hasModel ? (
            <Text className="studio-body-md">
              No scene loaded
            </Text>
          ) : (
            <VStack className="studio-g-6 studio-w-full">
              <HStack
                className="studio-row-between studio-g-8 studio-w-full">
                <HStack className="studio-grow studio-g-6 studio-items-center">
                  <Text
                    className="studio-subheading studio-min-w-0 studio-truncate">
                    {scenePrimaryName}
                  </Text>
                  <Box className={hasScriptSource ? 'studio-badge' : 'studio-badge-muted'}>
                    <Text
                      className={hasScriptSource ? 'studio-micro-bold studio-c-accent' : 'studio-micro-bold studio-c-slate'}>
                      {sceneBadge}
                    </Text>
                  </Box>
                </HStack>
                {hasScriptSource && (
                  <Button
                    className="studio-btn studio-chip-btn"
                    onClick={() => onOpenScriptModal({path: entryFile})}>
                    View JS
                  </Button>
                )}
              </HStack>

              {subtitle && (
                <Text className="studio-caption studio-c-slate studio-wrap-text">
                  {subtitle}
                </Text>
              )}

              <Text className="studio-tabular studio-caption">
                {sceneMetaLine}
              </Text>

              {!hasScriptSource && (
                <Text className="studio-caption-dim studio-lh-135">
                  {(isGltfOnly ? 'glTF mesh' : 'Binary mesh') + ' — use Replace to open or paste a .js script.'}
                </Text>
              )}

              {hasScriptSource && sourceFiles.length > 1 && (
                <VStack className="studio-g-3 studio-w-full studio-pt-6">
                  <Box className="studio-divider-h studio-mb-4" />
                  {sourceFiles.map((f) => (
                    <Button
                      key={f.path}
                      className="studio-btn studio-list-row studio-list-row-btn"
                      onClick={() => onOpenScriptModal({path: f.path})}>
                      <HStack className="studio-grow studio-g-6 studio-items-center">
                        <Text
                          className={f.path === entryFile ? 'studio-body-ice studio-min-w-0 studio-truncate studio-fw-600' : 'studio-body studio-min-w-0 studio-truncate studio-fw-400'}>
                          {f.path}
                        </Text>
                        {f.path === entryFile && (
                          <Text className="studio-micro-strong-accent studio-nowrap">
                            entry
                          </Text>
                        )}
                      </HStack>
                      <Text className="studio-tabular studio-caption-dim studio-nowrap">
                        {f.sizeLabel}
                      </Text>
                    </Button>
                  ))}
                </VStack>
              )}
            </VStack>
          )}
        </VStack>

        {/* Export & Share (clean borderless rows, zero duplicate GLB chips) */}
        {hasModel && (
          <VStack className="studio-card studio-g-6 studio-w-full">
            <Text className="studio-section-label">
              EXPORT &amp; SHARE
            </Text>
            <VStack className="studio-g-2 studio-w-full">
              {hasScriptSource && (
                <HStack
                  className="studio-list-row studio-list-row-pad"
                 >
                  <VStack className="studio-grow studio-g-1">
                    <Text className="studio-label-bright">
                      Scene script (.js)
                    </Text>
                    <Text className="studio-caption-dim">
                      {entryFile || 'scene.js'}
                    </Text>
                  </VStack>
                  <Button
                    className="studio-text-action studio-text-action-accent"
                    onClick={() => onExportModel('js')}>
                    Download
                  </Button>
                </HStack>
              )}

              <HStack
                className="studio-list-row studio-list-row-pad"
               >
                <VStack className="studio-grow studio-g-1">
                  <Text className="studio-label-bright">
                    glTF Binary (.glb)
                  </Text>
                  <Text className="studio-tabular studio-caption-dim">
                    {primaryGlbSizeLabel ? 'Web & 3D · ' + primaryGlbSizeLabel : 'Web & 3D standard'}
                  </Text>
                </VStack>
                <Button
                  className="studio-text-action studio-text-action-accent"
                  onClick={() => onExportModel('glb')}>
                  Download
                </Button>
              </HStack>

              <HStack
                className="studio-list-row studio-list-row-pad"
               >
                <VStack className="studio-grow studio-g-1">
                  <Text className="studio-label-bright">
                    USDZ (.usdz)
                  </Text>
                  <Text className="studio-caption-dim">
                    Apple AR &amp; Quick Look
                  </Text>
                </VStack>
                <Button
                  className="studio-text-action studio-text-action-accent"
                  onClick={() => onExportModel('usdz')}>
                  Export
                </Button>
              </HStack>

              {extraExportsList.map((ex) => (
                <HStack
                  key={ex.id}
                  className="studio-list-row studio-list-row-pad"
                 >
                  <VStack className="studio-grow studio-g-1">
                    <Text
                      className="studio-label-bright studio-truncate">
                      {ex.label}
                    </Text>
                    <Text className="studio-tabular studio-caption-dim">
                      {ex.filename + (ex.sizeLabel ? ' · ' + ex.sizeLabel : '')}
                    </Text>
                  </VStack>
                  <Button
                    className="studio-text-action studio-text-action-accent"
                    onClick={() =>
                      onOpenUrl({url: ex.url, download: true, filename: ex.filename})
                    }>
                    Download
                  </Button>
                </HStack>
              ))}

              {canShareLink && (
                <VStack className="studio-g-4 studio-w-full studio-pt-4">
                  <Box className="studio-divider-h" />
                  <HStack
                    className="studio-list-row studio-list-row-pad"
                   >
                    <VStack className="studio-grow studio-g-1">
                      <Text className="studio-label-bright">
                        Share link
                      </Text>
                      <Text className="studio-caption-dim">
                        Copy self-contained scene URL
                      </Text>
                    </VStack>
                    <Button
                      className="studio-text-action studio-text-action-accent"
                      onClick={() => onShareLink()}>
                      Copy
                    </Button>
                  </HStack>
                </VStack>
              )}

              {xrDevice === 'desktop' && (
                <VStack className="studio-g-6 studio-w-full studio-pt-4">
                  <Box className="studio-divider-h" />
                  <HStack
                    className="studio-list-row studio-list-row-pad"
                   >
                    <VStack className="studio-grow studio-g-1">
                      <Text className="studio-label-bright">
                        Open on your phone
                      </Text>
                      <Text className="studio-caption-dim">
                        Scan QR code to view on mobile
                      </Text>
                    </VStack>
                    <Button
                      className="studio-text-action studio-text-action-accent"
                      aria-expanded={phoneQrOpen}
                      onClick={() => onOpenOnPhone()}>
                      {phoneQrOpen ? 'Hide code' : 'Show QR'}
                    </Button>
                  </HStack>
                  {phoneQrOpen && (
                    <VStack className="studio-card studio-g-10 studio-items-center studio-w-full">
                      {phoneQr && (
                        <Image
                          src={phoneQr}
                          alt="QR code that opens this scene in Studio on your phone"
                          className="studio-qr-img"
                        />
                      )}
                      <Text className="studio-body studio-lh-145">{phoneQrNote}</Text>
                    </VStack>
                  )}
                </VStack>
              )}
            </VStack>
          </VStack>
        )}

        {/* Reference Files (PDFs & images for AI edits) */}
        <VStack className="studio-card studio-g-6 studio-w-full">
          <HStack className="studio-row-between studio-w-full">
            <Text className="studio-section-label">
              REFERENCE FILES
            </Text>
            <Button
              className="studio-text-action studio-text-action-link"
              onClick={() => onPickFiles({mode: 'reference'})}>
              + Add Files
            </Button>
          </HStack>
          {refFiles.length === 0 ? (
            <Text className="studio-body-dim">
              Drop PDFs or images anywhere to attach.
            </Text>
          ) : (
            <VStack className="studio-g-2 studio-w-full">
              {refFiles.map((f) => (
                <HStack
                  key={f.path}
                  className="studio-list-row studio-list-row-tight"
                 >
                  <Text
                    className="studio-body-bright studio-grow studio-truncate">
                    {f.name}
                  </Text>
                  <Text className="studio-tabular studio-caption-dim">
                    {f.sizeLabel}
                  </Text>
                  <Button
                    className="studio-text-action"
                    onClick={() => onOpenUrl({url: f.url})}>
                    Open
                  </Button>
                </HStack>
              ))}
            </VStack>
          )}
        </VStack>

        {/* Optional Generic Checks Badge (shown only when bridge returns checks) */}
        {hasChecks && (
          <VStack className="studio-card studio-g-6 studio-w-full">
            <HStack className="studio-row-between studio-w-full">
              <Text className="studio-section-label">
                CHECKS
              </Text>
              <Button
                className={checksOk ? 'studio-text-action studio-text-action-ok' : 'studio-text-action studio-text-action-err'}
                onClick={() => setChecksExpanded((prev) => !prev)}>
                {checksSummary + (checksExpanded ? ' ▴' : ' ▾')}
              </Button>
            </HStack>
            {checksExpanded && (
              <VStack className="studio-g-2 studio-w-full">
                {checksItems.map((it) => (
                  <VStack
                    key={it.name}
                    className="studio-list-row studio-list-row-col"
                   >
                    <HStack className="studio-row-between studio-w-full">
                      <Text className="studio-body-bright">
                        {it.name}
                      </Text>
                      <Text className={it.status === 'PASS' ? 'studio-caption-strong-ok' : 'studio-caption-strong-err'}>
                        {it.status}
                      </Text>
                    </HStack>
                    {it.detail && (
                      <Text className="studio-caption">
                        {it.detail}
                      </Text>
                    )}
                  </VStack>
                ))}
              </VStack>
            )}
          </VStack>
        )}

        {/* Close Project action (separated at bottom to avoid misclicks) */}
        {hasModel && (
          <VStack className="studio-pt-4 studio-g-8 studio-w-full">
            <Button
              id="studio_close_project_btn"
              className="studio-btn-danger-subtle"
              onClick={() => onCloseProject()}>
              Close project
            </Button>
            <HStack className="studio-justify-end studio-w-full">
              <a
                href="https://google.github.io/three-live/"
                target="_self"
                className="studio-text-action studio-text-action-muted">
                Three-Live Home
              </a>
            </HStack>
          </VStack>
        )}
      </VStack>
    </ScrollView>
  );
}
