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
 * Shared UI action state transitions, toast scheduling, and clipboard copy
 * helpers for Web, Android, and iOS.
 */

export const DEFAULT_TOAST_MS = 3600;
export const MAX_TOAST_MS = 10000;

export function computeToastDurationMs(msg) {
  const text = msg == null ? '' : String(msg).trim();
  if (!text) return 0;
  const words = text.split(/\s+/).length;
  return Math.max(DEFAULT_TOAST_MS, Math.min(MAX_TOAST_MS, 2200 + words * 380));
}

let toastTimerId = null;

export function clearScheduledToast() {
  if (toastTimerId !== null && typeof clearTimeout === 'function') {
    clearTimeout(toastTimerId);
  }
  toastTimerId = null;
}

export function scheduleToast(msg, ms, getToast, setToast) {
  const text = msg == null ? '' : String(msg);
  clearScheduledToast();
  setToast(text);
  const delay = typeof ms === 'number' && ms > 0 ? ms : computeToastDurationMs(text);
  if (text && delay > 0 && typeof setTimeout === 'function') {
    toastTimerId = setTimeout(() => {
      toastTimerId = null;
      const cur = getToast();
      if ((cur == null ? '' : String(cur)) === text) setToast('');
    }, delay);
  }
}

export function isWebEnvironment() {
  return typeof document === 'object' && document !== null;
}

export function computeCreateAiSettingsState(rawMode, rawContext, isWeb) {
  const mode = String(rawMode || '');
  const ctx = String(rawContext || '') === 'create-prompt' ? 'create-prompt' : 'create-media';
  const notice =
    ctx === 'create-prompt'
      ? 'Configure a Direct API key for multi-pass text-to-3D generation with visual refinement, or connect a local Bridge + AI runner for full MCP + GLB builds.'
      : isWeb
        ? 'Configure a Direct API key for multi-image drafts (plus native PDFs on Gemini/Anthropic) with 2 visual refinement passes, or connect a local Bridge + AI runner for full MCP reconstruction and GLB audits.'
        : 'Configure a Direct API key for multi-image and PDF drafts (up to 8 files) with 2 visual refinement passes, or connect a local Bridge + AI runner for full MCP reconstruction and GLB audits.';
  return {
    photoSettingsOpen: false,
    bridgeSetupOpen: mode === 'bridge',
    backendModalTab: mode === 'bridge' ? 'bridge' : '',
    backendModalContext: ctx,
    backendModalNotice: notice,
    backendModalOpen: true,
  };
}

export function computeRevertScriptState(scriptModalOriginal) {
  return {
    scriptModalCode: scriptModalOriginal == null ? '' : String(scriptModalOriginal),
    scriptModalError: '',
    scriptModalDiskChanged: false,
  };
}

export function computeBridgeCommandCopy(rawWhich, bridgeSetupCmd, bridgeMcpCmd) {
  const which = String(rawWhich || 'bridge');
  const text = String((which === 'mcp' ? bridgeMcpCmd : bridgeSetupCmd) || '');
  if (!text) return null;
  return {
    text,
    okToast: which === 'mcp' ? 'Copied MCP command' : 'Copied bridge command',
    errToast: 'Could not write to clipboard',
  };
}

export function copyTextWithToast(text, okToast, errToast, onToast) {
  const payload = String(text ?? '');
  try {
    let result;
    if (typeof Aether !== 'undefined' && Aether && Aether.clipboard && typeof Aether.clipboard.writeText === 'function') {
      result = Aether.clipboard.writeText(payload);
    } else if (typeof navigator !== 'undefined' && navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      result = navigator.clipboard.writeText(payload);
    } else {
      onToast(errToast);
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(
        () => onToast(okToast),
        () => onToast(errToast),
      );
    } else {
      onToast(okToast);
    }
  } catch {
    onToast(errToast);
  }
}
