/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {ROOT_DIR} from './compiler_runner.ts';
import type {
  PromptContextMetadata,
  PromptContextPreset,
  PromptContextSource,
  PromptEntry,
  PromptPair,
  RepairValidationInput,
} from './types.ts';

export const PROMPT_CONTEXT_PRESETS: readonly PromptContextPreset[] = [
  'vanilla',
  'llms-txt',
  'skill',
  'llm-guide',
  'readme',
  'guided',
];

const PRESET_SET = new Set<string>(PROMPT_CONTEXT_PRESETS);

export const VANILLA_SYSTEM_PROMPT = [
  'You are an expert 3D graphics engineer writing procedural Three.js code.',
  'Return ONLY a single valid JavaScript code block (no HTML wrapper, no imports, no markdown explanations).',
  'Assume `THREE`, `scene` (a `THREE.Scene`), and `camera` (a `THREE.PerspectiveCamera`) are already',
  'pre-populated in the global scope, or you may instantiate `const scene = new THREE.Scene()` and',
  '`const camera = new THREE.PerspectiveCamera(...)`.',
].join('\n');

export const HARNESS_OUTPUT_CONTRACT = [
  'Output format requirement: return ONLY a single valid JavaScript code block (no HTML wrapper, no `import` statements, no markdown explanations).',
  'The evaluation harness executes the returned script with `THREE`, `scene`, and `camera` available in scope.',
  'Follow the public `three-live` documentation below.',
].join('\n');

export interface LoadedPromptContext {
  systemPrompt: string;
  metadata: PromptContextMetadata;
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function parseContextPreset(value: string): PromptContextPreset {
  if (!PRESET_SET.has(value)) {
    throw new Error(
      `Unknown --context value "${value}". Expected one of: ${PROMPT_CONTEXT_PRESETS.join(', ')}.`,
    );
  }
  return value as PromptContextPreset;
}

export function resolveContextPreset(
  arm: string,
  explicitContext?: PromptContextPreset | null,
): PromptContextPreset {
  if (explicitContext) {
    return parseContextPreset(explicitContext);
  }
  const baseArm = arm.replace(/_repaired$/, '');
  if (PRESET_SET.has(baseArm)) {
    return baseArm as PromptContextPreset;
  }
  return 'vanilla';
}

export function extractLlmGuideSnippet(markdown: string): string {
  const match = markdown.match(
    /##\s+Copy-Paste System Prompt Snippet for LLMs\s*\r?\n+```markdown\r?\n([\s\S]*?)\r?\n```/,
  );
  if (!match || !match[1].trim()) {
    throw new Error(
      'Could not locate the fenced markdown block under "## Copy-Paste System Prompt Snippet for LLMs" in docs/llm-guide.md.',
    );
  }
  return match[1].trim();
}

export function extractReadmeQuickstart(markdown: string): string {
  const marker = /^##\s+Why Three-Live\b/m;
  const idx = markdown.search(marker);
  return (idx === -1 ? markdown : markdown.slice(0, idx)).trim();
}

function readPublicDoc(
  rootDir: string,
  relPath: string,
  section?: string,
  transform?: (raw: string) => string,
): {content: string; source: PromptContextSource} {
  const fullPath = path.resolve(rootDir, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(
      `Missing public documentation file required for eval context: ${relPath} (looked in ${fullPath}).`,
    );
  }
  const raw = fs.readFileSync(fullPath, 'utf8');
  const content = transform ? transform(raw) : raw.trim();
  return {
    content,
    source: {
      path: relPath,
      ...(section ? {section} : {}),
      sha256: sha256(content),
      bytes: Buffer.byteLength(content, 'utf8'),
    },
  };
}

const contextCache = new Map<string, LoadedPromptContext>();

/**
 * Loads the system prompt for an eval context preset directly from public
 * repository documentation so evals exercise the same docs external users read.
 */
export function loadPromptContext(
  preset: PromptContextPreset,
  rootDir = ROOT_DIR,
): LoadedPromptContext {
  const cacheKey = `${path.resolve(rootDir)}::${preset}`;
  const cached = contextCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  let result: LoadedPromptContext;
  if (preset === 'vanilla') {
    result = {
      systemPrompt: VANILLA_SYSTEM_PROMPT,
      metadata: {preset: 'vanilla', sources: []},
    };
  } else {
    const docs: Array<{content: string; source: PromptContextSource}> = [];
    if (preset === 'llms-txt' || preset === 'guided') {
      docs.push(readPublicDoc(rootDir, 'llms.txt'));
    }
    if (preset === 'skill' || preset === 'guided') {
      docs.push(readPublicDoc(rootDir, 'skills/three-live-authoring/SKILL.md'));
    }
    if (preset === 'llm-guide') {
      docs.push(
        readPublicDoc(
          rootDir,
          'docs/llm-guide.md',
          'copy-paste-system-prompt',
          extractLlmGuideSnippet,
        ),
      );
    }
    if (preset === 'readme') {
      docs.push(
        readPublicDoc(
          rootDir,
          'README.md',
          'overview-quickstarts-install',
          extractReadmeQuickstart,
        ),
      );
    }

    const sections = docs.map(
      ({content, source}) =>
        `--- BEGIN PUBLIC DOC: ${source.path}${source.section ? ` (${source.section})` : ''} ---\n${content}\n--- END PUBLIC DOC: ${source.path} ---`,
    );
    result = {
      systemPrompt: [HARNESS_OUTPUT_CONTRACT, '', ...sections].join('\n\n'),
      metadata: {
        preset,
        sources: docs.map((d) => d.source),
      },
    };
  }

  contextCache.set(cacheKey, result);
  return result;
}

export function buildCodegenPrompts(
  promptEntry: PromptEntry,
  arm: string,
  context?: PromptContextPreset | null,
  rootDir = ROOT_DIR,
): PromptPair {
  const preset = resolveContextPreset(arm, context);
  const {systemPrompt} = loadPromptContext(preset, rootDir);
  const userPrompt = [
    `Task ID: ${promptEntry.id} (${promptEntry.category} - ${promptEntry.title})`,
    '',
    promptEntry.prompt,
    '',
    'Return ONLY the JavaScript source code inside a ```javascript ... ``` block.',
  ].join('\n');
  return {systemPrompt, userPrompt};
}

export function buildRepairPrompts(
  promptEntry: PromptEntry,
  originalCode: string,
  validationReport: RepairValidationInput,
  arm: string,
  context?: PromptContextPreset | null,
  rootDir = ROOT_DIR,
): PromptPair {
  const preset = resolveContextPreset(arm, context);
  const {systemPrompt} = loadPromptContext(preset, rootDir);
  const allDiags = validationReport.diagnostics ?? [];
  const actionableDiags = allDiags.filter((d) => d.severity !== 'info');
  const selectedDiags = actionableDiags.length > 0 ? actionableDiags : allDiags;
  const diagsText = selectedDiags
    .map((d) => {
      const loc = d.line
        ? ` (line ${d.line}${d.column ? `, col ${d.column}` : ''})`
        : '';
      const node = d.node ? ` [node: ${d.node}]` : '';
      const hint = d.hint ? `\n    Hint: ${d.hint}` : '';
      return `- [${d.code}] ${String(d.severity).toUpperCase()}${node}${loc}: ${d.message}${hint}`;
    })
    .join('\n');

  const summaryText = validationReport.summary
    ? `Compiled Meshes: ${validationReport.summary.meshCount} (visible in frustum: ${validationReport.summary.camera.visibleMeshCount}), Lights: ${validationReport.summary.lightCount}`
    : 'Compilation failed to produce a valid scene graph.';

  const simHint =
    validationReport.simEvaluation?.ran &&
    !validationReport.simEvaluation.simActive
      ? `\n- [SIM] TEMPORAL/INTERACTIVE INACTIVE: running 60Hz simulation for ${validationReport.simEvaluation.durationSec}s produced 0 moving bodies, 0 triggered events, and 0 audio cues.`
      : '';

  const ve = validationReport.visualEvaluation;
  const visualHint =
    ve?.ran &&
    (!ve.visualPass || (ve.overallScore ?? 5) < 4.5) &&
    ve.visualCritique
      ? `\n- [VISUAL JUDGE] 4-Up Contact Sheet Score ${ve.overallScore}/5.0 (semanticMatch=${ve.semanticMatch}, spatialCoherence=${ve.spatialCoherence}, cameraFraming=${ve.cameraFraming}, materialAndLighting=${ve.materialAndLighting}): ${ve.visualCritique}`
      : '';

  // Deliberately omit eval-specific diagnostic cheat sheets so --repair
  // measures the actionability of the compiler's own diagnostics and hints.
  const userPrompt = [
    `The Three.js script below was generated for task "${promptEntry.title}":`,
    promptEntry.prompt,
    '',
    'When compiled with `three-live-cli validate`, it produced the following diagnostics:',
    summaryText,
    (diagsText || '(No structured diagnostics)') + simHint + visualHint,
    '',
    'Original JavaScript code:',
    '```javascript',
    originalCode.trim(),
    '```',
    '',
    'Please fix the errors and warnings reported above while preserving the full visual and functional intent of the prompt.',
    'Return ONLY the corrected JavaScript source code inside a ```javascript ... ``` block.',
  ].join('\n');

  return {systemPrompt, userPrompt};
}
