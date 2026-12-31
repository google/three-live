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

/**
 * Shared multi-pass Direct media/prompt-to-3D build orchestration (asset
 * preparation, compile-repair loop, and visual refinement via
 * `threeLive.capturePhoto`) across Web, Android, and iOS.
 */

import {
  appendEditLog,
  beginSceneCompileWait,
  cancelSceneCompileWait,
  setEditStep,
} from './edit_dispatch.mjs';
import {callDirectMultimodalLlm} from './llm_chat.mjs';
import {
  ARCH_DIRECT_NOTE,
  DEFAULT_ARCH_PROMPT,
  DIRECT_MEDIA_MAX_IMAGE_EDGE,
  DIRECT_MEDIA_REPAIR_TURNS,
  DIRECT_MEDIA_SYSTEM_PROMPT,
  DIRECT_MEDIA_VISUAL_TURNS,
  DIRECT_PROMPT_SYSTEM_PROMPT,
  MAX_DIRECT_MEDIA_FILES,
  MAX_DIRECT_MEDIA_TOTAL_BYTES,
  MAX_DIRECT_PDF_PAGES,
  MAX_DIRECT_RASTER_PARTS,
  extractJsBlockSafe,
  guessMediaMime,
  slugFromPrompt,
  stripYamlFrontmatter,
  writeTextToBlob,
} from './llm_prompts.mjs';
import {isAbortError} from './llm_providers.mjs';
import {pushLocalNavEntry, refreshCurrentLocalNavSnapshot} from './navigation.mjs';
import {
  asStr,
  batch,
  callHost,
  getFetch,
  releaseBlobSafe,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {fitsHostJson, resolveStudioAssetUrl} from './url_utils.mjs';

export async function loadArchSkillGuidance() {
  if (typeof sctx.cachedArchSkillText === 'string') return sctx.cachedArchSkillText;
  try {
    let raw = '';
    const res = await callHost('studio.host.openScene', {
      op: 'readAsset',
      path: 'skills/three-live-architecture.md',
      asBlob: false,
    }).catch(() => null);
    if (res && typeof res.text === 'string') raw = res.text;
    if (!raw && sctx.platform === 'web') {
      const fetchFn = getFetch();
      if (fetchFn) {
        const fr = await fetchFn(resolveStudioAssetUrl('skills/three-live-architecture.md', sctx.baseHref || sctx.href), {cache: 'no-store'});
        if (fr && fr.ok) raw = await fr.text();
      }
    }
    if (!raw) return '';
    const stripped = stripYamlFrontmatter(raw.length > 24000 ? raw.slice(0, 24000) : raw);
    sctx.cachedArchSkillText = stripped.length > 16000 ? stripped.slice(0, 16000) : stripped;
    return sctx.cachedArchSkillText;
  } catch {
    return '';
  }
}

async function prepareDirectMediaParts(items, provider, tempBlobs) {
  const nativePdf = provider === 'gemini' || provider === 'anthropic';
  let fixedPartCount = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const name = asStr(it && it.name, 'file');
    const isPdf = Boolean(it && it.isPdf) || name.toLowerCase().endsWith('.pdf');
    if (!isPdf || nativePdf) fixedPartCount += 1;
  }
  const out = [];
  let rasterBudget = Math.max(0, MAX_DIRECT_RASTER_PARTS - fixedPartCount);
  let totalBytes = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const name = asStr(it && it.name, 'file');
    const blobId = asStr(it && it.blobId, '').trim();
    if (!blobId) throw new Error('Missing file payload for ' + name);
    const sz = Number(it && it.size) || Number(it && it.byteLength) || 0;
    totalBytes += sz;
    if (totalBytes > MAX_DIRECT_MEDIA_TOTAL_BYTES) {
      throw new Error('Direct API attachments exceed the 20 MB limit.');
    }
    const isPdf = Boolean(it && it.isPdf) || name.toLowerCase().endsWith('.pdf');
    if (isPdf) {
      if (nativePdf) {
        if (out.length < MAX_DIRECT_RASTER_PARTS) out.push({blobId, mimeType: 'application/pdf', name});
      } else {
        const remainingSlots = MAX_DIRECT_RASTER_PARTS - out.length;
        const take = Math.min(MAX_DIRECT_PDF_PAGES, rasterBudget, remainingSlots);
        if (take <= 0) {
          appendEditLog('Skipped remaining PDF ' + name + ' (page raster cap reached)');
          continue;
        }
        const rendered = await callHost('studio.host.pdf.renderPages', {
          blobId,
          maxPages: take,
          maxEdge: DIRECT_MEDIA_MAX_IMAGE_EDGE,
        });
        if (!rendered || rendered.unsupported) {
          throw new Error(
            'PDF input via Direct API on Web requires Gemini or Anthropic. Export sheets as PNG/JPG or connect a local Bridge.',
          );
        }
        if (rendered.error) throw new Error(asStr(rendered.error, 'Could not read PDF ' + name));
        const pages = Array.isArray(rendered.pages) ? rendered.pages : [];
        for (let p = 0; p < pages.length; p++) {
          const pg = pages[p];
          const pgId = asStr(pg && pg.blobId, '');
          if (!pgId) continue;
          tempBlobs.push(pgId);
          if (out.length < MAX_DIRECT_RASTER_PARTS) {
            out.push({blobId: pgId, mimeType: asStr(pg.mimeType, 'image/png'), name: name + '#p' + (p + 1)});
          }
        }
        rasterBudget -= pages.length;
      }
      continue;
    }
    if (out.length >= MAX_DIRECT_RASTER_PARTS) {
      appendEditLog('Skipped ' + name + ' (attachment cap reached)');
      continue;
    }
    const mime = guessMediaMime(name, it && it.mimeType);
    const targetMime = mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const resized = await callHost('studio.host.image.prepare', {
      op: 'resize',
      blobId,
      maxEdge: DIRECT_MEDIA_MAX_IMAGE_EDGE,
      mimeType: targetMime,
      quality: 0.88,
      name,
    }).catch(() => null);
    if (resized && resized.blobId) {
      const rid = asStr(resized.blobId, '');
      if (rid && rid !== blobId) tempBlobs.push(rid);
      out.push({blobId: rid || blobId, mimeType: asStr(resized.mimeType, targetMime), name});
    } else if (mime === 'image/gif') {
      throw new Error('Could not convert ' + name + ' (GIF) to PNG. Please export as PNG or JPEG.');
    } else {
      out.push({blobId, mimeType: mime, name});
    }
  }
  return out;
}

export async function compileCandidateScript(code, codeBlobId, scriptName, summary, myGen) {
  let effectiveBlobId = asStr(codeBlobId, '').trim();
  let tempBlobId = '';
  try {
    if (!effectiveBlobId && !fitsHostJson({op: 'executeScript', code, blobId: '', name: scriptName, summary})) {
      tempBlobId = await writeTextToBlob(code, 'text/javascript', scriptName || 'scene.js');
      effectiveBlobId = tempBlobId;
    }
    const payload = {
      op: 'executeScript',
      code: effectiveBlobId ? '' : code,
      blobId: effectiveBlobId,
      name: scriptName,
      summary,
    };
    if (sctx.platform === 'web') {
      const res = await callHost('studio.host.openScene', payload);
      if (myGen !== sctx.directMediaJobGen) return {ok: false, cancelled: true, error: 'Cancelled'};
      if (res && res.ok) return {ok: true, error: ''};
      return {ok: false, error: asStr(res && res.error, 'Script compile error')};
    }
    const wait = beginSceneCompileWait(25000);
    const res = await callHost('studio.host.openScene', payload);
    if (res && res.error) {
      cancelSceneCompileWait(res.error);
      return {ok: false, error: asStr(res.error, 'Script compile error')};
    }
    const settled = await wait;
    if (myGen !== sctx.directMediaJobGen) return {ok: false, cancelled: true, error: 'Cancelled'};
    return settled;
  } finally {
    if (tempBlobId) await releaseBlobSafe(tempBlobId);
  }
}

export async function extractCodeFromReply(reply, tempBlobs) {
  const replyBlobId = asStr(reply && reply.blobId, '').trim();
  const ext = await extractJsBlockSafe({
    text: replyBlobId ? '' : reply && reply.text ? reply.text : '',
    blobId: replyBlobId,
  });
  if (ext.blobId && ext.blobId !== replyBlobId) tempBlobs.push(ext.blobId);
  return {
    code: ext.text || '',
    blobId: ext.blobId || '',
  };
}

async function captureViewportBlob(tempBlobs) {
  try {
    const cap = await callHost('threeLive.capturePhoto', {
      options: {mimeType: 'image/png', scale: 1, maxDimension: 768},
    });
    const rawId = asStr(cap && cap.blobId, '').trim();
    if (!rawId) return '';
    tempBlobs.push(rawId);
    const resized = await callHost('studio.host.image.prepare', {
      op: 'resize',
      blobId: rawId,
      maxEdge: 768,
      mimeType: 'image/png',
      name: 'viewport.png',
    }).catch(() => null);
    if (resized && resized.blobId) {
      const rid = asStr(resized.blobId, '');
      if (rid && rid !== rawId) tempBlobs.push(rid);
      return rid;
    }
    return rawId;
  } catch {
    return '';
  }
}

export async function runDirectMediaBuild(cfg, job, prompt, existingGen) {
  const myGen = typeof existingGen === 'number' ? existingGen : ++sctx.directMediaJobGen;
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  sctx.directMediaAbort = ac;
  const signal = ac ? ac.signal : undefined;
  const tempBlobs = [];
  let snapId = '';
  const items = Array.isArray(job && job.items) ? job.items : [];
  if (job && job.ownsBlobs) {
    for (let i = 0; i < items.length; i++) {
      const bid = asStr(items[i] && items[i].blobId, '').trim();
      if (bid) tempBlobs.push(bid);
    }
  }
  try {
    const workflow = job && job.workflow === 'architecture' ? 'architecture' : 'general';
    const isPromptOnly = Boolean(job && job.isPromptOnly);
    const trimmedPrompt = asStr(prompt, '').trim();
    let mediaParts = [];
    if (isPromptOnly) {
      if (!trimmedPrompt) throw new Error('Describe the 3D scene you want to generate first.');
    } else {
      if (items.length === 0) throw new Error('No reference files selected');
      if (items.length > MAX_DIRECT_MEDIA_FILES) {
        throw new Error('Direct API supports up to ' + MAX_DIRECT_MEDIA_FILES + ' files at once.');
      }
      setEditStep('Preparing ' + items.length + ' reference file' + (items.length === 1 ? '' : 's') + '...', 'running');
      mediaParts = await prepareDirectMediaParts(items, cfg.provider, tempBlobs);
      if (mediaParts.length === 0) throw new Error('Could not extract any pages or images from the selected files.');
      if (myGen !== sctx.directMediaJobGen) return;
    }

    let systemPrompt = isPromptOnly ? DIRECT_PROMPT_SYSTEM_PROMPT : DIRECT_MEDIA_SYSTEM_PROMPT;
    if (workflow === 'architecture') {
      const skillText = await loadArchSkillGuidance();
      if (myGen !== sctx.directMediaJobGen) return;
      if (skillText) {
        systemPrompt += ARCH_DIRECT_NOTE + skillText;
        appendEditLog('Loaded three-live-architecture guide (' + skillText.length + ' chars)');
      }
    }

    const initialUserText = isPromptOnly
      ? trimmedPrompt
      : 'Reference file(s):\n' +
        items.map((e, i) => i + 1 + '. ' + asStr(e && e.name, 'file')).join('\n') +
        '\n\n' +
        (trimmedPrompt ||
          (workflow === 'architecture'
            ? DEFAULT_ARCH_PROMPT
            : 'Build a detailed 3D scene matching these reference file(s).'));

    const label = isPromptOnly
      ? slugFromPrompt(trimmedPrompt)
      : job && job.isSampleAdu
        ? 'pacific_adu'
        : items.length === 1
          ? asStr(items[0].name, 'scene')
          : items.length + '_references';
    const summary = isPromptOnly
      ? (workflow === 'architecture' ? 'Architecture prompt: ' : 'Prompt: ') + trimmedPrompt.slice(0, 56)
      : (workflow === 'architecture' ? 'Architecture draft from ' : 'From ') +
        (items.length === 1 ? asStr(items[0].name, 'file') : items.length + ' files');
    const scriptName = label.replace(/\.[^.]+$/, '') + '.js';

    setEditStep(
      'Generating ' + (workflow === 'architecture' ? 'architecture ' : '') + '3D scene via ' + cfg.label + '...',
      'running',
    );
    const turns = [{role: 'user', text: initialUserText, parts: mediaParts}];
    let reply;
    try {
      reply = await callDirectMultimodalLlm(cfg, systemPrompt, turns, signal);
    } catch (err) {
      if (myGen !== sctx.directMediaJobGen) return;
      if (isAbortError(err)) throw err;
      throw err;
    }
    if (reply && reply.blobId) tempBlobs.push(reply.blobId);
    if (myGen !== sctx.directMediaJobGen) return;
    let extracted = await extractCodeFromReply(reply, tempBlobs);
    if (!extracted.code.trim() && !extracted.blobId) throw new Error('Model returned an empty script');

    await refreshCurrentLocalNavSnapshot();
    const snapRes = await callHost('studio.host.snapshot', {op: 'captureTemp'}).catch(() => null);
    snapId = asStr(snapRes && snapRes.snapId, '');
    await callHost('studio.host.openScene', {op: 'prepareDirectMedia', label, scriptName});
    if (myGen !== sctx.directMediaJobGen) return;

    let compileErr = '';
    for (let attempt = 0; attempt <= DIRECT_MEDIA_REPAIR_TURNS; attempt++) {
      setEditStep(attempt === 0 ? 'Compiling draft...' : 'Repairing compile error...', 'running');
      const compiled = await compileCandidateScript(extracted.code, extracted.blobId, scriptName, summary, myGen);
      if (compiled.cancelled || myGen !== sctx.directMediaJobGen) return;
      if (compiled.ok) {
        compileErr = '';
        break;
      }
      compileErr = asStr(compiled.error, 'Compile error');
      appendEditLog('Compile error: ' + compileErr);
      if (attempt >= DIRECT_MEDIA_REPAIR_TURNS) break;
      const priorAssistant = (reply && reply.text ? reply.text : extracted.code).trim();
      if (!priorAssistant) {
        appendEditLog('Generated script is too large for inline compile repair; skipping repair.');
        break;
      }
      turns.push(
        {role: 'assistant', text: reply && reply.text ? reply.text : extracted.code, parts: []},
        {
          role: 'user',
          text:
            'The script failed to compile with:\n' +
            compileErr +
            '\nFix the error and reply with ONLY the complete corrected ```js code block.',
          parts: [],
        },
      );
      try {
        reply = await callDirectMultimodalLlm(cfg, systemPrompt, turns, signal);
      } catch (rErr) {
        if (myGen !== sctx.directMediaJobGen) return;
        throw rErr;
      }
      if (reply && reply.blobId) tempBlobs.push(reply.blobId);
      if (myGen !== sctx.directMediaJobGen) return;
      const repaired = await extractCodeFromReply(reply, tempBlobs);
      if ((!repaired.code.trim() && !repaired.blobId) || (repaired.code && repaired.code.trim() === extracted.code.trim())) {
        break;
      }
      extracted = repaired;
    }
    if (myGen !== sctx.directMediaJobGen) return;
    if (compileErr) {
      if (snapId) {
        const sid = snapId;
        snapId = '';
        const restored = await callHost('studio.host.snapshot', {op: 'restoreTemp', snapId: sid}).catch(() => null);
        if (myGen === sctx.directMediaJobGen && restored && restored.restored && typeof sreg.syncLifecycleFromRestore === 'function') {
          sreg.syncLifecycleFromRestore(restored);
        }
      }
      throw new Error('Generated script failed to compile: ' + compileErr);
    }
    if (snapId) {
      const sid = snapId;
      snapId = '';
      void callHost('studio.host.snapshot', {op: 'releaseTemp', snapId: sid}).catch(() => {});
    }

    let best = extracted;
    let visualUsed = 0;
    for (let v = 1; v <= DIRECT_MEDIA_VISUAL_TURNS; v++) {
      if (!best.code.trim()) {
        appendEditLog('Generated script is too large for inline visual refinement; skipping.');
        break;
      }
      setEditStep('Visual check ' + v + '/' + DIRECT_MEDIA_VISUAL_TURNS + '...', 'running');
      const shotBlobId = await captureViewportBlob(tempBlobs);
      if (myGen !== sctx.directMediaJobGen) return;
      if (!shotBlobId) break;
      const critiqueText = isPromptOnly
        ? 'Visual refinement pass ' + v + ' of ' + DIRECT_MEDIA_VISUAL_TURNS +
          '. The attached image is the current rendered 3D viewport for the script below. Compare it carefully against the requested scene description for silhouette, proportions, key details, materials, lighting, and camera framing.\nRequested scene:\n' +
          trimmedPrompt +
          '\n\nIf it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\nOtherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n' +
          best.code + '\n```'
        : 'Visual refinement pass ' + v + ' of ' + DIRECT_MEDIA_VISUAL_TURNS +
          '. The last attached image is the current rendered 3D viewport for the script below. Compare it carefully against the original reference file(s) for silhouette, proportions, roof/openings, layout, materials, and camera framing.\nIf it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\nOtherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n' +
          best.code + '\n```';
      setEditStep('Refining scene (' + v + '/' + DIRECT_MEDIA_VISUAL_TURNS + ')...', 'running');
      const turnParts = mediaParts.concat([{blobId: shotBlobId, mimeType: 'image/png', name: 'viewport.png'}]);
      let vReply = null;
      try {
        vReply = await callDirectMultimodalLlm(cfg, systemPrompt, [{role: 'user', text: critiqueText, parts: turnParts}], signal);
      } catch (err) {
        if (myGen !== sctx.directMediaJobGen) return;
        if (isAbortError(err)) throw err;
        appendEditLog('Visual pass ' + v + ' skipped: ' + asStr(err && err.message, String(err)));
        break;
      }
      if (vReply && vReply.blobId) tempBlobs.push(vReply.blobId);
      if (myGen !== sctx.directMediaJobGen) return;
      if (vReply && vReply.text && /^\s*NO_CHANGES\.?\s*$/i.test(vReply.text.slice(0, 64)) && vReply.text.length <= 64) {
        appendEditLog('Visual pass ' + v + ': no changes needed');
        break;
      }
      let cand = await extractCodeFromReply(vReply, tempBlobs);
      if ((!cand.code.trim() && !cand.blobId) || (cand.code && cand.code.trim() === best.code.trim())) break;
      const compiled = await compileCandidateScript(cand.code, cand.blobId, scriptName, summary, myGen);
      if (compiled.cancelled || myGen !== sctx.directMediaJobGen) return;
      let candErr = compiled.ok ? '' : asStr(compiled.error, 'Compile error');
      if (candErr) {
        appendEditLog('Visual pass ' + v + ' compile error: ' + candErr);
        const priorCandText = (vReply && vReply.text ? vReply.text : cand.code).trim();
        if (priorCandText) try {
          const rep = await callDirectMultimodalLlm(
            cfg,
            systemPrompt,
            [
              {role: 'user', text: critiqueText, parts: turnParts},
              {role: 'assistant', text: vReply && vReply.text ? vReply.text : cand.code, parts: []},
              {role: 'user', text: 'That updated script failed to compile with:\n' + candErr + '\nFix it and reply with ONLY the complete ```js code block.', parts: []},
            ],
            signal,
          );
          if (rep && rep.blobId) tempBlobs.push(rep.blobId);
          if (myGen !== sctx.directMediaJobGen) return;
          const fixed = await extractCodeFromReply(rep, tempBlobs);
          if ((fixed.code.trim() || fixed.blobId) && (!fixed.code || fixed.code.trim() !== best.code.trim())) {
            const reComp = await compileCandidateScript(fixed.code, fixed.blobId, scriptName, summary, myGen);
            if (reComp.cancelled || myGen !== sctx.directMediaJobGen) return;
            if (reComp.ok) {
              cand = fixed;
              candErr = '';
            } else {
              candErr = asStr(reComp.error, 'Compile error');
            }
          }
        } catch (repErr) {
          if (myGen !== sctx.directMediaJobGen) return;
          if (isAbortError(repErr)) throw repErr;
          candErr = asStr(repErr && repErr.message, String(repErr));
        }
      }
      if (candErr) {
        await compileCandidateScript(best.code, best.blobId, scriptName, summary, myGen).catch(() => {});
        break;
      }
      best = cand;
      visualUsed = v;
    }
    if (myGen !== sctx.directMediaJobGen) return;

    let finalBlobId = best.blobId || '';
    if (!finalBlobId && !fitsHostJson({op: 'finalizeDirectMedia', code: best.code, blobId: '', label, summary})) {
      finalBlobId = await writeTextToBlob(best.code, 'text/javascript', scriptName || 'scene.js');
      tempBlobs.push(finalBlobId);
      if (myGen !== sctx.directMediaJobGen) return;
    }
    await callHost('studio.host.openScene', {
      op: 'finalizeDirectMedia',
      code: finalBlobId ? '' : best.code,
      blobId: finalBlobId,
      label,
      summary,
    });
    sctx.localOverrideSession = true;
    sctx.loadedDemoId = '';
    batch(() => {
      write('directPendingImage', '');
      write('isEditing', false);
      write('isLoadingModel', false);
      write('promptText', '');
    });
    await pushLocalNavEntry();
    setEditStep(
      'Generated' + (visualUsed > 0 ? ' (' + visualUsed + ' visual pass' + (visualUsed === 1 ? '' : 'es') + ')' : ''),
      'done',
    );
    showToast(
      isPromptOnly
        ? 'Generated 3D scene from prompt'
        : 'Generated 3D scene from ' + (items.length === 1 ? asStr(items[0].name, 'file') : items.length + ' reference files'),
    );
  } catch (err) {
    if (myGen !== sctx.directMediaJobGen) return;
    if (isAbortError(err)) {
      batch(() => {
        write('isEditing', false);
        write('isLoadingModel', false);
      });
    }
    throw err;
  } finally {
    if (sctx.directMediaAbort === ac) sctx.directMediaAbort = null;
    if (snapId) {
      const sid = snapId;
      snapId = '';
      if (myGen === sctx.directMediaJobGen) {
        const restored = await callHost('studio.host.snapshot', {op: 'restoreTemp', snapId: sid}).catch(() => null);
        if (myGen === sctx.directMediaJobGen && restored && restored.restored && typeof sreg.syncLifecycleFromRestore === 'function') {
          sreg.syncLifecycleFromRestore(restored);
        }
      } else {
        await callHost('studio.host.snapshot', {op: 'releaseTemp', snapId: sid}).catch(() => {});
      }
    }
    const seen = new Set();
    for (let i = 0; i < tempBlobs.length; i++) {
      const id = tempBlobs[i];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      await releaseBlobSafe(id);
    }
  }
}

