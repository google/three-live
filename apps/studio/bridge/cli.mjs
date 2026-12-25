#!/usr/bin/env node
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

import os from 'node:os';
import {createBridgeServer} from './server.mjs';
import {runStdioMcpServer} from './mcp.mjs';

const HELP = `Usage:
  three-live-studio [options]
  three-live-studio mcp [--url http://127.0.0.1:4310]

Start the local HTTP/SSE bridge for Three-Live Studio, or run the stdio MCP
server so an already-open coding agent (Antigravity, Claude Code, Codex,
Gemini CLI) can read live selection/camera context and push live reloads.

Options:
  --project <dir>               Project directory (default: current directory)
  --entry <file>                Entry .js scene file relative to project dir
  --model <file>                Prebuilt .glb file relative to project dir
  --title <text>                Project title shown in Studio
  --subtitle <text>             Project subtitle shown in Studio
  --config <file>               Optional studio.json config (auto-loaded from project dir)
  --camera-orbit <str>          Initial camera-orbit (e.g. "120deg 88.5deg 23.1m")
  --camera-target <str>         Initial camera-target (e.g. "3.5m 3.2m 0.5m")
  --field-of-view <str>         Initial field-of-view (e.g. "38deg")
  --min-camera-orbit <str>      Minimum camera-orbit clamp
  --max-camera-orbit <str>      Maximum camera-orbit clamp
  --host <host>                 Bind address (default: 127.0.0.1)
  --port <port>                 Bind port (default: 4310)
  --serve-static <dir>          Serve built Studio static bundle at /
  --runner <name>               none | antigravity | claude-code | codex | gemini-cli | custom
  --agent-cmd <cmd>             Shell command when using --runner custom
  --agent-label <text>          Display label for a custom agent runner
  --watch                       Watch project files and live-reload connected Studio clients
  --cli-bin <path>              Path to three-live-cli binary
  --build-cmd <cmd>             Custom build command (overrides three-live-cli convert)
  --check-cmd <cmd>             Optional post-build check command
  --engine <boa|node>           Compiler JS engine (default: node)
  --limits-profile <profile>    strict | web | studio (default: studio)
  --procedural-textures <mode>  defer | embed (default: defer)
  --compress <mode>             none | quantize | meshopt (default: none)
  --batch-static <mode>         off | merge | preserve-ids (default: off)
  --asset-dir <dir>             Approved external GLB asset directory
  --export <label=path>         Extra export download entry (repeatable)
  --photoreal-provider <name>   Optional photoreal proxy provider (gemini | openai)
  --photoreal-model <name>      Optional photoreal image model override
  --photoreal-key <key>         Optional photoreal API key (or STUDIO_PHOTOREAL_API_KEY env)
  --photoreal-cmd <cmd>         Optional custom shell command for photoreal image rendering
  --photoreal-label <text>      Optional display label for --photoreal-cmd
  --frame-cmd <cmd>             Optional custom shell command for AI auto-framing
  --blender-bin <path>          Optional Blender binary for on-demand Cycles still rendering
  --cycles-cmd <cmd>            Optional custom shell command for Cycles still rendering
  --cycles-label <text>         Optional display label for Cycles rendering (default: Blender Cycles)
  --cors-origin <origin>        Allow cross-origin requests from <origin> (comma-separated or *)
  -h, --help                    Show this help text

MCP Subcommand Options:
  --url <bridge-url>            Running Studio bridge URL (default: http://127.0.0.1:4310)
`;

function parseArgs(argv) {
  const opts = {
    mode: 'serve',
    host: '127.0.0.1',
    port: 4310,
    exports: [],
  };
  let start = 0;
  if (argv[0] === 'mcp') {
    opts.mode = 'mcp';
    start = 1;
  }
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--watch') {
      opts.watch = true;
      continue;
    }
    if (arg === '--no-watch') {
      opts.watch = false;
      continue;
    }
    const eq = arg.indexOf('=');
    let flag = arg;
    let val;
    if (eq > 0 && arg.startsWith('--')) {
      flag = arg.slice(0, eq);
      val = arg.slice(eq + 1);
    } else if (arg.startsWith('--')) {
      val = argv[++i];
      if (val === undefined) throw new Error(`Missing value for ${flag}`);
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
    switch (flag) {
      case '--url': opts.bridgeUrl = val; break;
      case '--project': opts.projectDir = val; break;
      case '--entry': opts.entry = val; break;
      case '--model': opts.model = val; break;
      case '--title': opts.title = val; break;
      case '--subtitle': opts.subtitle = val; break;
      case '--config': opts.config = val; break;
      case '--camera-orbit': opts.cameraOrbit = val; break;
      case '--camera-target': opts.cameraTarget = val; break;
      case '--field-of-view': opts.fieldOfView = val; break;
      case '--min-camera-orbit': opts.minCameraOrbit = val; break;
      case '--max-camera-orbit': opts.maxCameraOrbit = val; break;
      case '--host': opts.host = val; break;
      case '--port':
        opts.port = Number(val);
        if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
          throw new Error(`Invalid port: ${val}`);
        }
        break;
      case '--serve-static': opts.serveStatic = val; break;
      case '--runner': opts.runner = val; break;
      case '--agent-cmd': opts.agentCmd = val; break;
      case '--agent-label': opts.agentLabel = val; break;
      case '--cli-bin': opts.cliBin = val; break;
      case '--build-cmd': opts.buildCmd = val; break;
      case '--check-cmd': opts.checkCmd = val; break;
      case '--engine': opts.engine = val; break;
      case '--limits-profile': opts.limitsProfile = val; break;
      case '--procedural-textures': opts.proceduralTextures = val; break;
      case '--compress': opts.compress = val; break;
      case '--batch-static': opts.batchStatic = val; break;
      case '--asset-dir': opts.assetDir = val; break;
      case '--photoreal-provider': opts.photorealProvider = val; break;
      case '--photoreal-model': opts.photorealModel = val; break;
      case '--photoreal-key': opts.photorealApiKey = val; break;
      case '--photoreal-cmd': opts.photorealCmd = val; break;
      case '--photoreal-label': opts.photorealLabel = val; break;
      case '--frame-cmd': opts.frameCmd = val; break;
      case '--blender-bin': opts.blenderBin = val; break;
      case '--cycles-cmd': opts.cyclesCmd = val; break;
      case '--cycles-label': opts.cyclesLabel = val; break;
      case '--cors-origin': opts.corsOrigin = val; break;
      case '--export': {
        const sep = val.indexOf('=');
        if (sep <= 0) {
          opts.exports.push({label: val, path: val});
        } else {
          opts.exports.push({label: val.slice(0, sep), path: val.slice(sep + 1)});
        }
        break;
      }
      default:
        throw new Error(`Unknown flag: ${flag}`);
    }
  }
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n\n${HELP}`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write(HELP);
    return;
  }

  if (opts.mode === 'mcp') {
    runStdioMcpServer({bridgeUrl: opts.bridgeUrl}).catch((err) => {
      process.stderr.write(`MCP server error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
    return;
  }

  const bridge = createBridgeServer(opts);
  bridge.server.listen(opts.port, opts.host, () => {
    const addr = bridge.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : opts.port;
    const displayHost = opts.host === '0.0.0.0' ? os.hostname() : opts.host;
    const effectiveCors =
      Array.isArray(bridge.corsOrigins) && bridge.corsOrigins.length
        ? bridge.corsOrigins.join(', ')
        : opts.corsOrigin || '';
    process.stdout.write(
      `Three-Live Studio bridge listening on http://${displayHost}:${port}/\n` +
        `  project: ${bridge.projectDir}\n` +
        `  runner:  ${bridge.runner.id}${bridge.runner.label ? ` (${bridge.runner.label})` : ''}\n` +
        (bridge.watch ? `  watch:   enabled (auto-rebuild + live reload)\n` : '') +
        (effectiveCors ? `  cors:    ${effectiveCors} (PNA enabled)\n` : '') +
        (opts.serveStatic ? `  static:  ${opts.serveStatic}\n` : ''),
    );
  });

  const shutdown = () => {
    bridge.close();
    if (typeof bridge.server.closeAllConnections === 'function') {
      bridge.server.closeAllConnections();
    }
    bridge.server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
