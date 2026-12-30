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

import {
  DEFAULT_ARCH_PROMPT,
  DIRECT_MEDIA_REPAIR_TURNS,
  DIRECT_MEDIA_SYSTEM_PROMPT,
  DIRECT_MEDIA_VISUAL_TURNS,
  DIRECT_PROMPT_SYSTEM_PROMPT,
  MAX_DIRECT_MEDIA_FILES,
  MAX_DIRECT_MEDIA_TOTAL_BYTES,
} from './constants.ts';
import {appendEditLog, captureSceneSnapshot, restoreSceneSnapshot, setEditStep} from './history.ts';
import {
  callDirectMultimodalLlm,
  captureViewportBase64Png,
  finalizeDirectMediaScene,
  loadArchSkillGuidance,
  prepareDirectMediaPart,
  prepareViewportForDirectMedia,
} from './llm_client.ts';
import {ctx, showToast} from './state.ts';
import {extractJsBlock, isAbortError, slugFromPrompt} from './utils.ts';

export async function runDirectMediaBuild(cfg, tl, job, prompt) {
  const myGen = ++ctx.directMediaJobGen;
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  ctx.directMediaAbort = ac;
  const signal = ac ? ac.signal : undefined;
  try {
  const items = Array.isArray(job && job.items) ? job.items : [];
  const workflow = job && job.workflow === 'architecture' ? 'architecture' : 'general';
  const isPromptOnly = Boolean(job && job.isPromptOnly);
  const trimmedPrompt = String(prompt || '').trim();
  const mediaParts = [];
  if (isPromptOnly) {
    if (!trimmedPrompt) throw new Error('Describe the 3D scene you want to generate first.');
  } else {
    if (items.length === 0) throw new Error('No reference files selected');
    if (items.length > MAX_DIRECT_MEDIA_FILES) {
      throw new Error('Direct API supports up to ' + MAX_DIRECT_MEDIA_FILES + ' files at once.');
    }
    setEditStep('Preparing ' + items.length + ' reference file' + (items.length === 1 ? '' : 's') + '...', 'running');
    let totalBytes = 0;
    for (const it of items) {
      const part = await prepareDirectMediaPart(it, MAX_DIRECT_MEDIA_TOTAL_BYTES - totalBytes);
      totalBytes += part.rawBytes;
      mediaParts.push(part);
    }
    if (myGen !== ctx.directMediaJobGen) return;
  }

  let systemPrompt = isPromptOnly ? DIRECT_PROMPT_SYSTEM_PROMPT : DIRECT_MEDIA_SYSTEM_PROMPT;
  if (workflow === 'architecture') {
    const skillText = await loadArchSkillGuidance();
    if (myGen !== ctx.directMediaJobGen) return;
    if (skillText) {
      systemPrompt +=
        '\n\nFollow this architectural modeling specification. Note: `CDHelpers` is not preloaded in the Direct browser sandbox, so use native `THREE.Architecture` / `THREE.Interior` / `THREE.Furniture` / `THREE.Landscape` APIs directly and keep dimension-chain checks inline.\n\n' +
        skillText;
      appendEditLog('Loaded three-live-architecture guide (' + skillText.length + ' chars)');
    }
  }

  const initialUserText = isPromptOnly
    ? trimmedPrompt
    : 'Reference file(s):\n' +
      items.map((e, i) => (i + 1) + '. ' + e.name).join('\n') +
      '\n\n' +
      (trimmedPrompt || (workflow === 'architecture' ? DEFAULT_ARCH_PROMPT : 'Build a detailed 3D scene matching these reference file(s).'));

  const label = isPromptOnly
    ? slugFromPrompt(trimmedPrompt)
    : job && job.isSampleAdu
      ? 'pacific_adu'
      : items.length === 1
        ? items[0].name
        : items.length + '_references';
  const summary = isPromptOnly
    ? (workflow === 'architecture' ? 'Architecture prompt: ' : 'Prompt: ') + trimmedPrompt.slice(0, 56)
    : (workflow === 'architecture' ? 'Architecture draft from ' : 'From ') +
      (items.length === 1 ? items[0].name : items.length + ' files');
  const scriptName = label.replace(/\.[^.]+$/, '') + '.js';

  const prevSnap = captureSceneSnapshot();
  setEditStep(
    'Generating ' + (workflow === 'architecture' ? 'architecture ' : '') + '3D scene via ' + cfg.label + '...',
    'running',
  );
  const turns = [{role: 'user', text: initialUserText, parts: mediaParts}];
  let reply;
  try {
    reply = await callDirectMultimodalLlm(cfg, systemPrompt, turns, signal);
  } catch (err) {
    if (myGen !== ctx.directMediaJobGen || isAbortError(err)) return;
    throw err;
  }
  if (myGen !== ctx.directMediaJobGen) return;
  let code = extractJsBlock(reply);
  if (!code) throw new Error('Model returned an empty script');

  await prepareViewportForDirectMedia(tl, label, scriptName);
  if (myGen !== ctx.directMediaJobGen) return;
  if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
  const tryCompile = async (src) => {
    if (typeof tl.executeScript !== 'function') throw new Error('Viewer executeScript unavailable');
    ctx.suppressDirectMediaCompileToast = true;
    try {
      await tl.executeScript(src);
    } finally {
      ctx.suppressDirectMediaCompileToast = false;
    }
  };

  let compileErr = null;
  for (let attempt = 0; attempt <= DIRECT_MEDIA_REPAIR_TURNS; attempt++) {
    setEditStep(attempt === 0 ? 'Compiling draft...' : 'Repairing compile error...', 'running');
    try {
      await tryCompile(code);
      compileErr = null;
      break;
    } catch (err) {
      compileErr = err && err.message ? err.message : String(err);
      appendEditLog('Compile error: ' + compileErr);
      if (attempt >= DIRECT_MEDIA_REPAIR_TURNS) break;
      turns.push(
        {role: 'assistant', text: reply, parts: []},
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
        if (myGen !== ctx.directMediaJobGen || isAbortError(rErr)) return;
        throw rErr;
      }
      if (myGen !== ctx.directMediaJobGen) return;
      const repaired = extractJsBlock(reply);
      if (!repaired || repaired.trim() === code.trim()) break;
      code = repaired;
    }
  }
  if (myGen !== ctx.directMediaJobGen) return;
  if (compileErr) {
    restoreSceneSnapshot(prevSnap);
    throw new Error('Generated script failed to compile: ' + compileErr);
  }

  let bestCode = code;
  let visualUsed = 0;
  for (let v = 1; v <= DIRECT_MEDIA_VISUAL_TURNS; v++) {
    setEditStep('Visual check ' + v + '/' + DIRECT_MEDIA_VISUAL_TURNS + '...', 'running');
    const shotB64 = await captureViewportBase64Png(tl, 768);
    if (myGen !== ctx.directMediaJobGen) return;
    if (!shotB64) break;
    const critiqueText = isPromptOnly
      ? 'Visual refinement pass ' +
        v +
        ' of ' +
        DIRECT_MEDIA_VISUAL_TURNS +
        '. The attached image is the current rendered 3D viewport for the script below. Compare it carefully against the requested scene description for silhouette, proportions, key details, materials, lighting, and camera framing.\nRequested scene:\n' +
        trimmedPrompt +
        '\n\nIf it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n' +
        'Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n' +
        bestCode +
        '\n```'
      : 'Visual refinement pass ' +
        v +
        ' of ' +
        DIRECT_MEDIA_VISUAL_TURNS +
        '. The last attached image is the current rendered 3D viewport for the script below. Compare it carefully against the original reference file(s) for silhouette, proportions, roof/openings, layout, materials, and camera framing.\n' +
        'If it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n' +
        'Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n' +
        bestCode +
        '\n```';
    setEditStep('Refining scene (' + v + '/' + DIRECT_MEDIA_VISUAL_TURNS + ')...', 'running');
    let vReply = '';
    try {
      vReply = await callDirectMultimodalLlm(
        cfg,
        systemPrompt,
        [{role: 'user', text: critiqueText, parts: mediaParts.concat([{name: 'viewport.png', mimeType: 'image/png', base64: shotB64}])}],
        signal,
      );
    } catch (err) {
      if (myGen !== ctx.directMediaJobGen || isAbortError(err)) return;
      appendEditLog('Visual pass ' + v + ' skipped: ' + ((err && err.message) || String(err)));
      break;
    }
    if (myGen !== ctx.directMediaJobGen) return;
    if (/^\s*NO_CHANGES\.?\s*$/i.test(vReply)) {
      appendEditLog('Visual pass ' + v + ': no changes needed');
      break;
    }
    let cand = extractJsBlock(vReply);
    if (!cand || cand.trim() === bestCode.trim()) break;
    let candErr = null;
    try {
      await tryCompile(cand);
    } catch (err) {
      candErr = err && err.message ? err.message : String(err);
      appendEditLog('Visual pass ' + v + ' compile error: ' + candErr);
      try {
        const rep = await callDirectMultimodalLlm(
          cfg,
          systemPrompt,
          [
            {role: 'user', text: critiqueText, parts: mediaParts.concat([{name: 'viewport.png', mimeType: 'image/png', base64: shotB64}])},
            {role: 'assistant', text: vReply, parts: []},
            {
              role: 'user',
              text: 'That updated script failed to compile with:\n' + candErr + '\nFix it and reply with ONLY the complete ```js code block.',
              parts: [],
            },
          ],
          signal,
        );
        if (myGen !== ctx.directMediaJobGen) return;
        const fixed = extractJsBlock(rep);
        if (fixed && fixed.trim() !== bestCode.trim()) {
          await tryCompile(fixed);
          cand = fixed;
          candErr = null;
        }
      } catch (repErr) {
        if (myGen !== ctx.directMediaJobGen || isAbortError(repErr)) return;
        candErr = (repErr && repErr.message) || String(repErr);
      }
    }
    if (candErr) {
      try { await tryCompile(bestCode); } catch { /* keep viewer alive */ }
      break;
    }
    bestCode = cand;
    visualUsed = v;
  }
  if (myGen !== ctx.directMediaJobGen) return;

  finalizeDirectMediaScene(bestCode, label, summary);
  setEditStep(
    'Generated' + (visualUsed > 0 ? ' (' + visualUsed + ' visual pass' + (visualUsed === 1 ? '' : 'es') + ')' : ''),
    'done',
  );
  showToast(
    isPromptOnly
      ? 'Generated 3D scene from prompt'
      : 'Generated 3D scene from ' + (items.length === 1 ? items[0].name : items.length + ' reference files'),
  );
  } catch (err) {
    if (myGen !== ctx.directMediaJobGen || isAbortError(err)) return;
    throw err;
  } finally {
    if (ctx.directMediaAbort === ac) ctx.directMediaAbort = null;
  }
}
