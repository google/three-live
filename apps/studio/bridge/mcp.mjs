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
 * Zero-dependency Model Context Protocol (MCP) stdio server for the
 * Three-Live Studio Bridge.
 *
 * Lets any already-open coding agent (Antigravity, Claude Code, Codex,
 * Gemini CLI, Cursor, Zed, etc.) read live selection/hit-point/camera context
 * from an open Three-Live Studio browser window (including GitHub Pages) and
 * push live patches or rebuilds back to it over the local Studio bridge.
 */

const SERVER_NAME = 'three-live-studio-bridge';
const SERVER_VERSION = '0.1.0';
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'];
const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:4310';
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

export const MCP_TOOLS = [
  {
    name: 'studio_get_context',
    description:
      'Read the live viewer context from the connected Three-Live Studio window: currently selected mesh names, 3D clicked hitPoint [x, y, z], camera orbit/target/fov, draft prompt text, and active version.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'studio_get_project',
    description:
      'Read the Studio bridge project metadata: title, entry .js file, active .glb model URL, file list, version history, checks, and exports.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'studio_apply_patch',
    description:
      'Apply a fast Tier-1 live scene patch (remove, append, or replace) to the open Studio project, persist it to src/patches.js, snapshot a new version, and broadcast a live reload to Studio.',
    inputSchema: {
      type: 'object',
      properties: {
        op: {
          type: 'string',
          enum: ['remove', 'append', 'replace'],
          description: 'Patch operation type.',
        },
        target: {
          type: 'string',
          description: 'Target node name (for remove or replace).',
        },
        targets: {
          type: 'array',
          items: {type: 'string'},
          description: 'Multiple target node names (for batch remove).',
        },
        parent: {
          type: 'string',
          description: 'Optional parent node name (for append).',
        },
        code: {
          type: 'string',
          description: 'Three.js snippet building the replacement/appended object (for append or replace).',
        },
        summary: {
          type: 'string',
          description: 'Short human-readable summary for the version timeline.',
        },
      },
      required: ['op'],
    },
  },
  {
    name: 'studio_rebuild',
    description:
      'Trigger a project rebuild on the Studio bridge after editing source .js files on disk, run configured checks, create a version snapshot, and push a live reload to any connected Studio viewport.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: {
          type: 'string',
          description: 'Short summary recorded on the new version snapshot.',
        },
        force: {
          type: 'boolean',
          description: 'Force rebuild even if file hashes appear unchanged (default true).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_restore_version',
    description:
      'Restore a previous Studio version snapshot by ID (e.g. "v1") and broadcast the restored model to connected Studio viewports.',
    inputSchema: {
      type: 'object',
      properties: {
        versionId: {
          type: 'string',
          description: 'Version ID from studio_get_project (e.g. "v1", "v2").',
        },
      },
      required: ['versionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_set_camera',
    description:
      'Move the camera of the connected Three-Live Studio viewport without modifying scene geometry (orbit/target or walkthrough eyePosition/yawDeg/pitchDeg/eyeHeight, plus optional vertical fovDeg).',
    inputSchema: {
      type: 'object',
      properties: {
        navigation: {type: 'string', enum: ['orbit', 'walkthrough', 'fly']},
        orbit: {type: 'string', description: 'Camera orbit string, e.g. "35deg 90deg 8.5m".'},
        target: {type: 'string', description: 'Camera target string, e.g. "0m 1.5m 0m".'},
        eyePosition: {type: 'array', items: {type: 'number'}, minItems: 3, maxItems: 3},
        yawDeg: {type: 'number'},
        pitchDeg: {type: 'number'},
        eyeHeight: {type: 'number'},
        fovDeg: {type: 'number', description: 'Vertical field of view in degrees (18-100).'},
        jump: {type: 'boolean', description: 'Skip camera easing when true.'},
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_capture_viewport',
    description:
      'Capture a clean viewport screenshot (default 768px max edge) from the connected Three-Live Studio window to inspect camera framing.',
    inputSchema: {
      type: 'object',
      properties: {
        maxDimension: {type: 'number', description: 'Maximum edge in pixels (128-2048, default 768).'},
      },
      additionalProperties: false,
    },
  },
];

export function normalizeBridgeUrl(raw) {
  const s = String(raw || DEFAULT_BRIDGE_URL).trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw new Error(`Invalid bridge URL "${raw}". Expected http:// or https:// URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported bridge URL protocol "${parsed.protocol}". Expected http: or https:.`);
  }
  return s;
}

export function createStudioMcpHandler(options = {}) {
  const bridgeUrl = normalizeBridgeUrl(options.bridgeUrl || process.env.STUDIO_BRIDGE_URL || DEFAULT_BRIDGE_URL);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  async function callBridge(method, endpoint, body) {
    const init = {
      method,
      headers: {},
    };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetchImpl(`${bridgeUrl}${endpoint}`, init);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Could not reach Three-Live Studio bridge at ${bridgeUrl} (${msg}). ` +
          `Start it with: node apps/studio/bridge/cli.mjs --watch --project .`,
      );
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {raw: text};
    }
    if (!res.ok) {
      const detail = (json && typeof json.error === 'string' && json.error) || `HTTP ${res.status}`;
      throw new Error(`Studio bridge ${method} ${endpoint} failed: ${detail}`);
    }
    return json;
  }

  async function callTool(name, args) {
    const a = args && typeof args === 'object' ? args : {};
    if (name === 'studio_get_context') {
      return await callBridge('GET', '/context');
    }
    if (name === 'studio_get_project') {
      return await callBridge('GET', '/project');
    }
    if (name === 'studio_apply_patch') {
      return await callBridge('POST', '/project/patches', a);
    }
    if (name === 'studio_rebuild') {
      return await callBridge('POST', '/project/rebuild', {
        force: a.force !== false,
        summary: typeof a.summary === 'string' ? a.summary : undefined,
      });
    }
    if (name === 'studio_restore_version') {
      const id = typeof a.versionId === 'string' ? a.versionId.trim() : '';
      if (!id) throw new Error('versionId is required');
      return await callBridge('POST', `/versions/${encodeURIComponent(id)}/restore`, {});
    }
    if (name === 'studio_set_camera') {
      return await callBridge('POST', '/context/camera', a);
    }
    if (name === 'studio_capture_viewport') {
      const maxDimension = Number.isFinite(Number(a.maxDimension)) ? Number(a.maxDimension) : 768;
      return await callBridge('POST', '/context/capture', {maxDimension});
    }
    throw new Error(`Unknown tool "${name}"`);
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return {jsonrpc: '2.0', id: null, error: {code: -32600, message: 'Invalid Request'}};
    }
    const id = msg.id !== undefined ? msg.id : null;
    const method = msg.method;
    const isNotification = msg.id === undefined;

    if (typeof method !== 'string' || !method.trim()) {
      return {jsonrpc: '2.0', id, error: {code: -32600, message: 'Invalid Request'}};
    }

    if (method === 'initialize') {
      if (isNotification) return null;
      const reqVer = msg.params && typeof msg.params.protocolVersion === 'string' ? msg.params.protocolVersion : '';
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(reqVer)
        ? reqVer
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {tools: {}},
          serverInfo: {name: SERVER_NAME, version: SERVER_VERSION},
          instructions:
            'Connected to the local Three-Live Studio bridge. Call studio_get_context to inspect the user’s selected meshes, 3D click coordinates, and camera angle; edit scene files on disk and call studio_rebuild (or studio_apply_patch for fast Tier-1 tweaks) to update the open Studio viewport live.',
        },
      };
    }

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return null;
    }

    if (method === 'ping') {
      return isNotification ? null : {jsonrpc: '2.0', id, result: {}};
    }

    if (method === 'tools/list') {
      return isNotification ? null : {jsonrpc: '2.0', id, result: {tools: MCP_TOOLS}};
    }

    if (method === 'tools/call') {
      const toolName = msg.params && typeof msg.params.name === 'string' ? msg.params.name : '';
      const toolArgs = (msg.params && msg.params.arguments) || {};
      try {
        const data = await callTool(toolName, toolArgs);
        if (isNotification) return null;
        const content = [];
        if (
          toolName === 'studio_capture_viewport' &&
          data &&
          typeof data.imageBase64 === 'string' &&
          data.imageBase64.length > 0
        ) {
          content.push({
            type: 'image',
            data: data.imageBase64,
            mimeType: typeof data.mimeType === 'string' && data.mimeType ? data.mimeType : 'image/png',
          });
          const meta = {width: data.width || 0, height: data.height || 0, fovDeg: data.fovDeg || 0};
          content.push({type: 'text', text: JSON.stringify(meta)});
        } else {
          content.push({type: 'text', text: JSON.stringify(data, null, 2)});
        }
        return {jsonrpc: '2.0', id, result: {content}};
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return isNotification
          ? null
          : {
              jsonrpc: '2.0',
              id,
              result: {
                isError: true,
                content: [{type: 'text', text: message}],
              },
            };
      }
    }

    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: {code: -32601, message: `Method not found: ${method}`},
    };
  }

  return {bridgeUrl, handleMessage};
}

function writeFrame(stdout, framing, payload) {
  const body = JSON.stringify(payload);
  if (framing === 'content-length') {
    const bytes = Buffer.byteLength(body, 'utf8');
    stdout.write(`Content-Length: ${bytes}\r\n\r\n${body}`);
  } else {
    stdout.write(`${body}\n`);
  }
}

export async function runStdioMcpServer(options = {}) {
  const stdin = options.stdin || process.stdin;
  const stdout = options.stdout || process.stdout;
  const {handleMessage} = createStudioMcpHandler(options);

  let buffer = Buffer.alloc(0);
  let pendingChain = Promise.resolve();

  function enqueue(framing, rawText) {
    pendingChain = pendingChain
      .then(async () => {
        let parsed;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          writeFrame(stdout, framing, {
            jsonrpc: '2.0',
            id: null,
            error: {code: -32700, message: 'Parse error'},
          });
          return;
        }
        const reply = await handleMessage(parsed);
        if (reply !== null) {
          writeFrame(stdout, framing, reply);
        }
      })
      .catch(() => {
        // Keep stream loop resilient.
      });
  }

  function drainBuffer() {
    while (buffer.length > 0) {
      // Trim leading CR/LF whitespace between messages.
      let start = 0;
      while (start < buffer.length && (buffer[start] === 0x0d || buffer[start] === 0x0a)) {
        start++;
      }
      if (start > 0) buffer = buffer.subarray(start);
      if (buffer.length === 0) break;

      const firstByte = buffer[0];
      const looksLikeJson = firstByte === 0x7b || firstByte === 0x5b; // '{' or '['
      const firstNl = buffer.indexOf(0x0a);
      const firstLine = (
        firstNl >= 0 ? buffer.subarray(0, firstNl) : buffer.subarray(0, Math.min(buffer.length, 128))
      )
        .toString('ascii')
        .replace(/\r$/, '');
      const isHeaderFramed = !looksLikeJson && /^[A-Za-z0-9-]+:\s*/.test(firstLine);
      const couldBePartialHeader =
        !looksLikeJson && firstNl < 0 && firstLine.length < 128 && /^[A-Za-z0-9-]*$/.test(firstLine);
      if (couldBePartialHeader) break;

      if (isHeaderFramed) {
        const crlfSep = buffer.indexOf('\r\n\r\n');
        const lfSep = buffer.indexOf('\n\n');
        let sepIdx = -1;
        let sepLen = 0;
        if (crlfSep >= 0 && (lfSep < 0 || crlfSep < lfSep)) {
          sepIdx = crlfSep;
          sepLen = 4;
        } else if (lfSep >= 0) {
          sepIdx = lfSep;
          sepLen = 2;
        }
        if (sepIdx < 0) break;
        const headerText = buffer.subarray(0, sepIdx).toString('ascii');
        const m = headerText.match(/(?:^|\r?\n)content-length:\s*(\d+)\s*(?:\r?\n|$)/i);
        if (!m) {
          buffer = buffer.subarray(sepIdx + sepLen);
          continue;
        }
        const len = Number(m[1]);
        if (!Number.isFinite(len) || len < 0 || len > MAX_FRAME_BYTES) {
          buffer = Buffer.alloc(0);
          break;
        }
        const bodyStart = sepIdx + sepLen;
        if (buffer.length < bodyStart + len) break;
        const body = buffer.subarray(bodyStart, bodyStart + len).toString('utf8');
        buffer = buffer.subarray(bodyStart + len);
        enqueue('content-length', body);
      } else {
        if (firstNl < 0) break;
        const line = buffer.subarray(0, firstNl).toString('utf8').trim();
        buffer = buffer.subarray(firstNl + 1);
        if (line) enqueue('newline', line);
      }
    }
  }

  return await new Promise((resolve) => {
    stdin.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      buffer = Buffer.concat([buffer, buf]);
      if (buffer.length > MAX_FRAME_BYTES * 2) {
        buffer = Buffer.alloc(0);
        return;
      }
      drainBuffer();
    });
    stdin.on('end', () => {
      if (buffer.length > 0) {
        const tail = buffer.toString('utf8').trim();
        buffer = Buffer.alloc(0);
        if (tail && !/^[A-Za-z0-9-]+:\s*/.test(tail)) {
          enqueue('newline', tail);
        }
      }
      pendingChain.finally(resolve);
    });
    stdin.resume();
  });
}
