/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {execFile, execFileSync} from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  analyzeThreeSymbols,
  GENUINE_TL103_LOADER_CONTROL_SYMBOLS,
  stripJsComments,
} from './symbols.ts';
import type {
  BinaryMetadata,
  BinaryMode,
  CliOptions,
  CompilerValidateReport,
  MisclassifiedTl103Entry,
  PromptEntry,
  ScriptEvalResult,
  SimEvaluation,
  SimRawReport,
} from './types.ts';
import {
  analyzeAndCompressQuadPng,
  evaluateVisualQuality,
  runCompilerRender,
} from './visual_judge.ts';

function resolveRootDir(): string {
  const scriptDir =
    typeof __dirname === 'string'
      ? __dirname
      : process.argv[1]
        ? path.dirname(path.resolve(process.argv[1]))
        : process.cwd();
  const candidates = [
    ...(process.env['THREE_LIVE_ROOT_DIR']
      ? [process.env['THREE_LIVE_ROOT_DIR']]
      : []),
    path.resolve(scriptDir, '..', '..', '..'),
    path.resolve(scriptDir, '..', '..'),
    path.resolve(scriptDir, '..'),
    process.cwd(),
    path.resolve(process.cwd(), '..'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'evals', 'prompts', 'prompts_100.json'))) {
      return c;
    }
  }
  return process.cwd();
}

export const ROOT_DIR = resolveRootDir();
export const EVALS_DIR = path.join(ROOT_DIR, 'evals');
export const DEFAULT_PROMPTS_PATH = path.join(
  EVALS_DIR,
  'prompts',
  'prompts_100.json',
);
export const FIXTURE_PROMPT_FILES = ['fixtures_n2.json', 'fixtures_n11.json'] as const;
export const ASSETS_DIR = path.join(EVALS_DIR, 'assets');
export const SCRIPTS_DIR = path.join(EVALS_DIR, 'scripts');
export const RESULTS_DIR = path.join(EVALS_DIR, 'results');

/**
 * Unifies the Phase N2 (3) and Phase N11 (8) domain fixture prompt definitions
 * into the canonical 9-fixture evaluation suite (`M1, N1, A1, M2, I1, I2, S1, S2, N2`).
 */
export function loadFixturePrompts(rootDir = ROOT_DIR): PromptEntry[] {
  const promptsDir = path.join(rootDir, 'evals', 'prompts');
  const out: PromptEntry[] = [];
  const seen = new Set<string>();
  for (const file of FIXTURE_PROMPT_FILES) {
    const p = path.join(promptsDir, file);
    if (!fs.existsSync(p)) continue;
    const entries = JSON.parse(fs.readFileSync(p, 'utf8')) as PromptEntry[];
    for (const entry of entries) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push(entry);
    }
  }
  return out;
}

/**
 * Measures compiled GLB and USDZ byte sizes for a script via `three-live-cli convert`.
 */
export async function measureCompiledAssetSizes(
  binPath: string,
  scriptPath: string,
  assetDir?: string,
): Promise<{glbBytes: number | null; usdzBytes: number | null}> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'three-live-eval-sizes-'));
  const glbPath = path.join(tmpDir, 'out.glb');
  const usdzPath = path.join(tmpDir, 'out.usdz');
  const extraArgs = assetDir && fs.existsSync(assetDir) ? ['--asset-dir', assetDir] : [];
  const runConvert = (outPath: string): Promise<number | null> =>
    new Promise((resolve) => {
      execFile(
        binPath,
        ['convert', scriptPath, '-o', outPath, ...extraArgs],
        {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024},
        (err) => {
          if (err || !fs.existsSync(outPath)) {
            resolve(null);
            return;
          }
          try {
            resolve(fs.statSync(outPath).size);
          } catch {
            resolve(null);
          }
        },
      );
    });
  try {
    const [glbBytes, usdzBytes] = await Promise.all([
      runConvert(glbPath),
      runConvert(usdzPath),
    ]);
    return {glbBytes, usdzBytes};
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

/**
 * Locates the local `three-live-cli` binary across Cargo build outputs and platform caches.
 */
export function findCompilerBinary(rootDir = ROOT_DIR): string | null {
  const isWin = os.platform() === 'win32';
  const binName = isWin ? 'three-live-cli.exe' : 'three-live-cli';
  const candidates = [
    process.env.THREE_LIVE_CLI_BIN ?? '',
    path.join(rootDir, 'compiler', 'target', 'release', binName),
    path.join(rootDir, 'compiler', 'target', 'debug', binName),
    path.join(rootDir, 'target', 'release', binName),
    path.join(rootDir, 'target', 'debug', binName),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return p;
    }
  }
  return null;
}

export interface ResolvedCompilerBinary {
  binPath: string;
  metadata: BinaryMetadata;
  cleanup: () => void;
}

export function parseBinaryMode(value: string): BinaryMode {
  if (value !== 'local' && value !== 'published') {
    throw new Error(`Unknown --binary value "${value}". Expected "local" or "published".`);
  }
  return value;
}

function readPackageVersion(pkgJsonPath: string): string | null {
  try {
    if (!fs.existsSync(pkgJsonPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {version?: unknown};
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

/**
 * Resolves the `three-live-cli` binary according to `--binary=local|published`
 * or an explicit `--binary-path`. In `published` mode, installs `three-live`
 * into an isolated temporary directory without ambient GitHub tokens so the
 * external unauthenticated npm + GitHub Release download path is exercised.
 */
export function resolveCompilerBinary(options: {
  binary: BinaryMode;
  binaryPath?: string | null;
  pkgVersion?: string;
  rootDir?: string;
}): ResolvedCompilerBinary {
  const rootDir = options.rootDir ?? ROOT_DIR;
  if (options.binaryPath) {
    const resolved = path.resolve(options.binaryPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Specified --binary-path does not exist: ${resolved}`);
    }
    return {
      binPath: resolved,
      metadata: {
        mode: options.binary,
        path: resolved,
        packageVersion:
          readPackageVersion(path.join(rootDir, 'three-live', 'package.json')) ??
          readPackageVersion(path.join(rootDir, 'package.json')),
      },
      cleanup: () => {},
    };
  }

  if (options.binary === 'local') {
    const binPath = findCompilerBinary(rootDir);
    if (!binPath) {
      throw new Error(
        'Could not find local `three-live-cli` binary.\n' +
          'Build it first with: cargo build --release --manifest-path compiler/Cargo.toml --bin three-live-cli\n' +
          'Or run against the published release with: --binary=published',
      );
    }
    return {
      binPath,
      metadata: {
        mode: 'local',
        path: binPath,
        packageVersion:
          readPackageVersion(path.join(rootDir, 'three-live', 'package.json')) ??
          readPackageVersion(path.join(rootDir, 'package.json')),
      },
      cleanup: () => {},
    };
  }

  const requestedVersion = (options.pkgVersion ?? 'latest').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(requestedVersion)) {
    throw new Error(`Invalid --pkg-version "${requestedVersion}".`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'three-live-eval-published-'));
  const cleanup = () => {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  };
  try {
    const tmpHome = path.join(tmpDir, 'home');
    const tmpCache = path.join(tmpDir, 'npm-cache');
    fs.mkdirSync(tmpHome, {recursive: true});
    fs.mkdirSync(tmpCache, {recursive: true});

    const isolatedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      XDG_CACHE_HOME: path.join(tmpHome, '.cache'),
      NPM_CONFIG_CACHE: tmpCache,
    };
    delete isolatedEnv.GITHUB_TOKEN;
    delete isolatedEnv.GH_TOKEN;
    delete isolatedEnv.THREE_LIVE_CLI_BIN;

    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    console.log(
      `[evals] Installing published three-live@${requestedVersion} into isolated dir (${tmpDir})...`,
    );
    execFileSync(
      npmCmd,
      ['install', '--no-audit', '--no-fund', '--no-save', `three-live@${requestedVersion}`],
      {cwd: tmpDir, env: isolatedEnv, stdio: ['ignore', 'pipe', 'pipe']},
    );

    const installedPkgDir = path.join(tmpDir, 'node_modules', 'three-live');
    const installedVersion = readPackageVersion(path.join(installedPkgDir, 'package.json'));
    const launcherPath = path.join(installedPkgDir, 'dist', 'three-live-cli.js');
    if (!fs.existsSync(launcherPath)) {
      throw new Error(`Published package missing CLI launcher at ${launcherPath}`);
    }

    // Trigger the launcher's first-run GitHub Release download before querying --locate-only.
    execFileSync(process.execPath, [launcherPath, '--help'], {
      cwd: tmpDir,
      env: isolatedEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const locateOut = execFileSync(process.execPath, [launcherPath, '--locate-only'], {
      cwd: tmpDir,
      env: isolatedEnv,
      encoding: 'utf8',
    });
    const locateJson = JSON.parse(locateOut) as {resolvedBinary?: string};
    const resolvedBinary = locateJson.resolvedBinary;
    if (!resolvedBinary || !fs.existsSync(resolvedBinary)) {
      throw new Error(
        `Published CLI launcher did not resolve a valid binary: ${locateOut.trim()}`,
      );
    }

    return {
      binPath: resolvedBinary,
      metadata: {
        mode: 'published',
        path: resolvedBinary,
        packageVersion: installedVersion,
        requestedVersion,
      },
      cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/**
 * Runs `three-live-cli validate --json <scriptPath>` and parses the structured report.
 */
export function runCompilerValidate(
  binPath: string,
  scriptPath: string,
): Promise<CompilerValidateReport> {
  return new Promise((resolve) => {
    execFile(
      binPath,
      ['validate', '--json', scriptPath],
      {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024},
      (err, rawStdout, rawStderr) => {
        const stdout = (rawStdout || '').trim();
        const stderr = (rawStderr || '').trim();
        let report: CompilerValidateReport | null = null;
        if (stdout) {
          try {
            report = JSON.parse(stdout) as CompilerValidateReport;
          } catch {
            const firstBrace = stdout.indexOf('{');
            const lastBrace = stdout.lastIndexOf('}');
            if (firstBrace !== -1 && lastBrace > firstBrace) {
              try {
                report = JSON.parse(
                  stdout.slice(firstBrace, lastBrace + 1),
                ) as CompilerValidateReport;
              } catch {
                // Ignore parse error
              }
            }
          }
        }

        if (!report) {
          report = {
            valid: false,
            input: scriptPath,
            executionTimeMs: 0,
            summary: null,
            nodes: [],
            diagnostics: [
              {
                code: 'TL100',
                severity: 'error',
                message:
                  stderr ||
                  stdout ||
                  (err ? err.message : 'Compiler exited without output'),
              },
            ],
          };
        }
        resolve(report);
      },
    );
  });
}

/**
 * Categories that require temporal/interactive verification via `three-live-cli sim`.
 */
export const SIM_CATEGORIES = new Set<string>([
  'instancing_animation_ik',
  'spatial_xr_sim',
]);

/**
 * Default scripted user/agent action sequence for `three-live-cli sim`.
 */
export const DEFAULT_SIM_ACTIONS = JSON.stringify([
  {at: 0.2, type: 'select'},
  {at: 0.4, type: 'explode', factor: 1.0},
  {
    at: 0.2,
    type: 'moveCharacter',
    dx: -0.4,
    dz: -1.0,
    duration: 1.5,
    jump: true,
  },
]);

/**
 * Runs `three-live-cli sim <scriptPath> --duration 2.0 --actions ... --json`
 * and computes temporal & interactive simulation metrics.
 */
export function runCompilerSim(
  binPath: string,
  scriptPath: string,
  durationSec = 2.0,
): Promise<SimEvaluation> {
  return new Promise((resolve) => {
    execFile(
      binPath,
      [
        'sim',
        scriptPath,
        '--duration',
        String(durationSec),
        '--actions',
        DEFAULT_SIM_ACTIONS,
        '--json',
      ],
      {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024},
      (err, rawStdout) => {
        const stdout = (rawStdout || '').trim();
        let simReport: SimRawReport | null = null;
        if (stdout) {
          try {
            simReport = JSON.parse(stdout) as SimRawReport;
          } catch {
            const firstBrace = stdout.indexOf('{');
            const lastBrace = stdout.lastIndexOf('}');
            if (firstBrace !== -1 && lastBrace > firstBrace) {
              try {
                simReport = JSON.parse(
                  stdout.slice(firstBrace, lastBrace + 1),
                ) as SimRawReport;
              } catch {
                // Ignore parse error
              }
            }
          }
        }
        if (!simReport || err) {
          resolve({
            ran: true,
            durationSec,
            ticksSimulated: 0,
            movedBodies: 0,
            totalBodies: 0,
            triggeredEvents: [],
            completedObjectives: [],
            audioCuesFired: [],
            score: 0,
            scenarioState: 'error',
            simActive: false,
          });
          return;
        }
        const bodies = Array.isArray(simReport.bodies) ? simReport.bodies : [];
        let movedBodies = 0;
        for (const b of bodies) {
          const t0 = b.initialTranslation ?? [0, 0, 0];
          const t1 = b.finalTranslation ?? [0, 0, 0];
          const r0 = b.initialRotation ?? [0, 0, 0, 1];
          const r1 = b.finalRotation ?? [0, 0, 0, 1];
          const s0 = b.initialScale ?? [1, 1, 1];
          const s1 = b.finalScale ?? [1, 1, 1];
          const dt = Math.hypot(t1[0] - t0[0], t1[1] - t0[1], t1[2] - t0[2]);
          const dr = Math.hypot(
            r1[0] - r0[0],
            r1[1] - r0[1],
            r1[2] - r0[2],
            r1[3] - r0[3],
          );
          const ds = Math.hypot(s1[0] - s0[0], s1[1] - s0[1], s1[2] - s0[2]);
          if (dt > 1e-4 || dr > 1e-4 || ds > 1e-4) {
            movedBodies++;
          }
        }
        const triggeredEvents = Array.isArray(simReport.triggeredEvents)
          ? simReport.triggeredEvents
          : [];
        const completedObjectives = Array.isArray(simReport.completedObjectives)
          ? simReport.completedObjectives
          : [];
        const audioCuesFired = Array.isArray(simReport.audioCuesFired)
          ? simReport.audioCuesFired
          : [];
        const simActive = Boolean(
          movedBodies > 0 ||
            triggeredEvents.length > 0 ||
            completedObjectives.length > 0 ||
            audioCuesFired.length > 0,
        );
        resolve({
          ran: true,
          durationSec: simReport.durationSec ?? durationSec,
          ticksSimulated: simReport.ticksSimulated ?? 0,
          movedBodies,
          totalBodies: bodies.length,
          triggeredEvents,
          completedObjectives,
          audioCuesFired,
          score: simReport.score ?? 0,
          scenarioState: simReport.scenarioState ?? 'running',
          simActive,
        });
      },
    );
  });
}

/**
 * Evaluates a single script file and combines static symbol analysis with
 * runtime compiler diagnostics, spatial framing metrics, 60Hz temporal/interactive simulation,
 * and optional 4-up quad contact sheet visual evaluation.
 */
export async function evaluateSingleScript(
  binPath: string,
  scriptPath: string,
  promptEntry: PromptEntry | null,
  evalOpts: Partial<CliOptions> = {},
): Promise<ScriptEvalResult> {
  const code = fs.readFileSync(scriptPath, 'utf8');
  const symbolAnalysis = analyzeThreeSymbols(code);
  const report = await runCompilerValidate(binPath, scriptPath);
  const diagnostics = report.diagnostics ?? [];

  const noopDrops: string[] = [];
  const degradedWarnings: string[] = [];
  const misclassifiedTl103: MisclassifiedTl103Entry[] = [];
  let boxGeometryFallbackCount = 0;

  for (const d of diagnostics) {
    const msg = d.message || '';
    if (
      msg.includes(
        'unsupported geometry is unsupported; degraded to BoxGeometry',
      )
    ) {
      boxGeometryFallbackCount++;
    }
    const threeMatch =
      msg.match(
        /THREE\.([A-Za-z0-9_]+)\s+is\s+unsupported;\s+degraded\s+to\s+no-op\s+proxy/,
      ) ||
      msg.match(/THREE\.([A-Za-z0-9_]+)\s+is\s+(?:not\s+available|unknown)/);
    if (threeMatch) {
      const sym = threeMatch[1];
      noopDrops.push(sym);
      if (
        d.code === 'TL103' &&
        !GENUINE_TL103_LOADER_CONTROL_SYMBOLS.has(sym)
      ) {
        misclassifiedTl103.push({
          symbol: sym,
          code: d.code,
          message: msg,
          hint: d.hint ?? '',
        });
      }
    } else if (
      msg.includes('is unsupported; degraded to') ||
      d.code === 'TL112' ||
      d.code === 'TL113' ||
      d.code === 'TL114'
    ) {
      degradedWarnings.push(msg);
    }
  }

  const summary = report.summary ?? null;
  const meshCount = summary ? summary.meshCount : 0;
  const visibleMeshCount = summary?.camera
    ? summary.camera.visibleMeshCount
    : 0;
  const compileSucceeded = Boolean(report.valid && meshCount > 0);
  const frustumVisibilityRatio =
    meshCount > 0 ? visibleMeshCount / meshCount : 0;

  const cleanCode = stripJsComments(code);
  const declaresLexicalScene =
    /\b(?:const|let)\s+scene\s*=\s*new\s+THREE\.Scene\b/.test(cleanCode);
  const lexicalSceneShadowed = Boolean(
    declaresLexicalScene &&
      meshCount === 0 &&
      diagnostics.some(
        (d) => d.code === 'TL301' && (d.message || '').includes('0 meshes'),
      ),
  );

  const expectedFeatures = promptEntry?.expectedFeatures ?? [];
  const matchedExpectedFeatures = expectedFeatures.filter((feat) =>
    code.includes(feat),
  );

  const diagCodes = diagnostics.map((d) => d.code);
  const errorCodes = diagnostics
    .filter((d) => d.severity === 'error')
    .map((d) => d.code);
  const warningCodes = diagnostics
    .filter((d) => d.severity !== 'error')
    .map((d) => d.code);

  const hasDropsOrFallbacks =
    noopDrops.length > 0 ||
    boxGeometryFallbackCount > 0 ||
    symbolAnalysis.degradedAliases.length > 0 ||
    symbolAnalysis.unsupportedClasses.length > 0;

  const category = promptEntry ? promptEntry.category : 'custom';
  const shouldRunSim =
    compileSucceeded &&
    evalOpts.sim !== false &&
    (Boolean(evalOpts.simAll) || SIM_CATEGORIES.has(category));
  const simEvaluation: SimEvaluation = shouldRunSim
    ? await runCompilerSim(binPath, scriptPath)
    : {ran: false, simActive: null};

  const id = promptEntry ? promptEntry.id : path.basename(scriptPath, '.js');
  const sourceBytes = Buffer.byteLength(code, 'utf8');
  const estimatedTokens = Math.ceil(sourceBytes / 4);
  const expectedNodes = promptEntry?.expectedNodes ?? [];
  const actualNodeNames = new Set<string>(
    (Array.isArray(report.nodes) ? report.nodes : [])
      .map((n) => (n && typeof n === 'object' ? (n as {name?: unknown}).name : undefined))
      .filter((name): name is string => typeof name === 'string'),
  );
  const missingExpectedNodes = expectedNodes.filter((n) => !actualNodeNames.has(n));

  let glbBytes: number | null = null;
  let usdzBytes: number | null = null;
  if (compileSucceeded && evalOpts.measureAssets) {
    const sizes = await measureCompiledAssetSizes(binPath, scriptPath, ASSETS_DIR);
    glbBytes = sizes.glbBytes;
    usdzBytes = sizes.usdzBytes;
  }

  const baseResult: ScriptEvalResult = {
    id,
    category,
    title: promptEntry ? promptEntry.title : path.basename(scriptPath),
    scriptPath: path.relative(ROOT_DIR, scriptPath).split(path.sep).join('/'),
    valid: Boolean(report.valid),
    compileSucceeded,
    cleanCompileNoDrops: Boolean(
      compileSucceeded && !hasDropsOrFallbacks && errorCodes.length === 0,
    ),
    executionTimeMs: report.executionTimeMs || 0,
    meshCount,
    visibleMeshCount,
    frustumVisibilityRatio: Number(frustumVisibilityRatio.toFixed(3)),
    vertexCount: summary ? summary.vertexCount : 0,
    indexCount: summary ? summary.indexCount : 0,
    materialCount: summary ? summary.materialCount : 0,
    lightCount: summary ? summary.lightCount : 0,
    hasInteractivity: Boolean(summary?.hasInteractivity),
    worldBounds: summary?.worldBounds ?? null,
    expectedFeatures,
    matchedExpectedFeatures,
    symbolAnalysis,
    runtimeDrops: {
      noopDrops: Array.from(new Set(noopDrops)),
      boxGeometryFallbackCount,
      degradedWarnings,
      misclassifiedTl103,
      lexicalSceneShadowed,
    },
    simEvaluation,
    visualEvaluation: {ran: false, visualPass: null},
    diagnosticCodes: diagCodes,
    errorCodes,
    warningCodes,
    diagnostics,
    sourceBytes,
    estimatedTokens,
    glbBytes,
    usdzBytes,
    expectedNodesCount: expectedNodes.length,
    missingExpectedNodes,
  };

  if (compileSucceeded && (evalOpts.render || evalOpts.judge)) {
    const armName = evalOpts.currentArm || evalOpts.arm || 'smoke';
    const baseOutDir = evalOpts.outDir ?? RESULTS_DIR;
    const outPngPath = path.join(baseOutDir, 'renders', armName, `${id}.png`);
    const assetArgs = fs.existsSync(ASSETS_DIR) ? ['--asset-dir', ASSETS_DIR] : [];
    if (evalOpts.overwrite || !fs.existsSync(outPngPath)) {
      await runCompilerRender(
        binPath,
        scriptPath,
        outPngPath,
        evalOpts.renderWidth ?? 640,
        evalOpts.renderHeight ?? 640,
        assetArgs,
      );
    }
    if (evalOpts.suite === 'fixtures') {
      const secPng = path.join(baseOutDir, 'renders', armName, `${id}_section.png`);
      const expPng = path.join(baseOutDir, 'renders', armName, `${id}_exploded.png`);
      const [secOk, expOk] = await Promise.all([
        runCompilerRender(binPath, scriptPath, secPng, 512, 512, [
          '--view=iso',
          '--clip-y',
          '1.2',
          ...assetArgs,
        ]),
        runCompilerRender(binPath, scriptPath, expPng, 512, 512, [
          '--view=iso',
          '--explode',
          '0.65',
          ...assetArgs,
        ]),
      ]);
      baseResult.sectionRenderOk = secOk;
      baseResult.explodeRenderOk = expOk;
    }
    if (evalOpts.judge) {
      baseResult.visualEvaluation = await evaluateVisualQuality(
        outPngPath,
        promptEntry,
        baseResult,
        evalOpts,
        ROOT_DIR,
      );
    } else {
      analyzeAndCompressQuadPng(outPngPath);
    }
  } else if (!compileSucceeded && evalOpts.judge) {
    baseResult.visualEvaluation = {
      ran: true,
      visualPass: false,
      semanticMatch: 1,
      spatialCoherence: 1,
      cameraFraming: 1,
      materialAndLighting: 1,
      overallScore: 1.0,
      visualCritique:
        'Script failed compilation and produced no rendered 4-up contact sheet.',
    };
  }

  return baseResult;
}
