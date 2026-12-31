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

import {canWebNativeSharePhoto, syncPhotoStageLayout} from './photo.ts';
import {aether} from './state.ts';
import {ensurePngBlob} from './utils.ts';

export const photoHandlers = {
  'studio.host.photo': {
    run: async ({args}) => {
      const a = args || {};
      const op = String(a.op || '');
      if (op === 'viewport') {
        const vw = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1280;
        const vh = typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 800;
        return {width: vw, height: vh, canNativeShare: canWebNativeSharePhoto()};
      }
      if (op === 'syncStage') {
        const pw = a.photoWidth !== undefined ? Number(a.photoWidth) : undefined;
        const ph = a.photoHeight !== undefined ? Number(a.photoHeight) : undefined;
        syncPhotoStageLayout(pw, ph);
        return {ok: true};
      }
      if (op === 'copyImage') {
        const blobId = String(a.blobId || '').trim();
        const blobs = aether() && aether().blobs ? aether().blobs : null;
        if (!blobId || !blobs || typeof blobs.read !== 'function') return {copied: false};
        try {
          if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem !== 'function') {
            return {copied: false};
          }
          const blob = await blobs.read(blobId);
          if (!blob) return {copied: false};
          const pngBlob = await ensurePngBlob(blob);
          await navigator.clipboard.write([new ClipboardItem({'image/png': pngBlob})]);
          return {copied: true};
        } catch {
          return {copied: false};
        }
      }
      if (op === 'silentCapture') {
        return {consumed: false};
      }
      return {ok: false};
    },
  },
};
