/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {execFileSync} from 'child_process';
import * as fs from 'fs';
import {createRequire} from 'module';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import {
  aggregateResults,
  analyzeAndCompressQuadPng,
  analyzeThreeSymbols,
  buildCodegenPrompts,
  buildRepairPrompts,
  extractJsCode,
  formatMarkdownReport,
  HARNESS_OUTPUT_CONTRACT,
  loadFixturePrompts,
  loadPromptContext,
  makePngChunk,
  parseCliArgs,
  PROMPT_CONTEXT_PRESETS,
  resolveCompilerBinary,
  resolveContextPreset,
  ROOT_DIR,
} from '../src/index.ts';
import type {PromptEntry, ScriptEvalResult} from '../src/types.ts';

function assert(cond: boolean, message: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
  console.log(`   ✅ [PASS] ${message}`);
}

function runEvalsHarnessTests(): void {
  console.log('=== Running Evals TypeScript Suite Unit Tests ===');

  // 1. CLI Argument Parsing
  const opts = parseCliArgs([
    '--arm=guided',
    '--render',
    '--judge',
    '--repair',
    '--ids=cad_01,org_06',
    '--limit=5',
    '--compare=vanilla,guided',
  ]);
  assert(
    opts.arm === 'guided' &&
      opts.armExplicit === true &&
      opts.render === true &&
      opts.judge === true &&
      opts.repair === true &&
      opts.ids !== null &&
      opts.ids.has('cad_01') &&
      opts.ids.has('org_06') &&
      opts.limit === 5 &&
      opts.compare?.join(',') === 'vanilla,guided',
    'parseCliArgs parses --arm, --render, --judge, --repair, --ids, --limit, and --compare',
  );

  // A previous run cached both scripts. Prompt order and filename order differ.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'three-live-selection-'));
  try {
    const prompts = path.join(root, 'evals', 'prompts');
    const scripts = path.join(root, 'evals', 'scripts', 'vanilla');
    fs.mkdirSync(prompts, {recursive: true});
    fs.mkdirSync(scripts, {recursive: true});
    const entries = ['cad_01', 'anim_01'].map((id) => ({id, category: 'test', title: id}));
    fs.writeFileSync(path.join(prompts, 'prompts_100.json'), JSON.stringify(entries));
    for (const {id} of entries) {
      fs.writeFileSync(path.join(scripts, `${id}.js`), '// cached script');
    }
    // Use Node as the CLI so "validate --json <path>" runs this local stub.
    fs.writeFileSync(path.join(root, 'validate'), 'console.log(JSON.stringify({valid: false}))');
    // Node 20 cannot execute TypeScript directly. Keep esbuild out of the test bundle.
    const esbuild = createRequire(path.join(ROOT_DIR, 'package.json'))('esbuild');
    const cliPath = path.join(root, 'run_evals.cjs');
    esbuild.buildSync({
      entryPoints: [path.join(ROOT_DIR, 'evals', 'run_evals.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: cliPath,
    });
    execFileSync(
      process.execPath,
      [cliPath, '--generate', '--cmd=unused', '--limit=1'],
      {
        cwd: root,
        env: {...process.env, THREE_LIVE_ROOT_DIR: root, THREE_LIVE_CLI_BIN: process.execPath},
      },
    );
    const file = path.join(root, 'evals', 'results', 'summary_vanilla.json');
    const {items} = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert(
      items.length === 1 && items[0].id === 'cad_01',
      '--generate --limit evaluates the selected prompt even when another cached file sorts first',
    );

    // Reuse the arm with a smaller prompt file. anim_01 no longer has a category.
    const subset = path.join(prompts, 'subset.json');
    fs.writeFileSync(subset, JSON.stringify([entries[0]]));
    execFileSync(
      process.execPath,
      [cliPath, '--arm=vanilla', `--prompts=${subset}`, '--category=test', '--limit=1'],
      {
        cwd: root,
        env: {...process.env, THREE_LIVE_ROOT_DIR: root, THREE_LIVE_CLI_BIN: process.execPath},
      },
    );
    const filtered = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert(
      filtered.items.length === 1 && filtered.items[0].id === 'cad_01',
      '--category excludes cached scripts missing from the current prompts before applying --limit',
    );

    // Only one script compiles at first. Its peer joins the sim after repair.
    const repaired = scripts + '_repaired';
    fs.mkdirSync(repaired);
    fs.writeFileSync(path.join(repaired, 'cad_01.js'), '// cached repair');
    fs.writeFileSync(
      path.join(root, 'validate'),
      `const file = process.argv.at(-1);
       const valid = file.endsWith('anim_01.js') || file.includes('vanilla_repaired');
       console.log(JSON.stringify({valid, summary: {meshCount: 1}}));`,
    );
    fs.writeFileSync(
      path.join(root, 'sim'),
      'console.log(JSON.stringify({triggeredEvents: ["hit"]}))',
    );
    const output = execFileSync(
      process.execPath,
      [cliPath, '--arm=vanilla', '--sim-all', '--repair'],
      {
        cwd: root,
        env: {...process.env, THREE_LIVE_ROOT_DIR: root, THREE_LIVE_CLI_BIN: process.execPath},
        encoding: 'utf8',
      },
    );
    const report = fs.readFileSync(path.join(root, 'evals', 'results', 'report_vanilla.md'), 'utf8');
    const {repairComparison} = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert(
      repairComparison.simEvaluatedCount === 1 &&
        repairComparison.afterSimEvaluatedCount === 2 &&
        output.includes('1/1 -> 2/2') &&
        report.includes('100.0% (1/1) -> **100.0% (2/2)**'),
      'repair rates use the number of simulations run in each pass',
    );
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }

  const binOpts = parseCliArgs(['--binary=published', '--pkg-version=2.2.2', '--binary-path=/tmp/fake-cli']);
  const binSpOpts = parseCliArgs(['--binary', 'local', '--pkg-version', 'latest']);
  let badBinThrew = false;
  try {
    parseCliArgs(['--binary=remote']);
  } catch {
    badBinThrew = true;
  }
  let badPkgVerThrew = false;
  try {
    resolveCompilerBinary({binary: 'published', pkgVersion: '../evil'});
  } catch {
    badPkgVerThrew = true;
  }
  let missingBinPathThrew = false;
  try {
    resolveCompilerBinary({binary: 'local', binaryPath: '/nonexistent/three-live-cli'});
  } catch {
    missingBinPathThrew = true;
  }
  const resolvedSelf = resolveCompilerBinary({
    binary: 'local',
    binaryPath: process.execPath,
    rootDir: ROOT_DIR,
  });
  resolvedSelf.cleanup();
  assert(
    opts.binary === 'local' &&
      opts.pkgVersion === 'latest' &&
      binOpts.binary === 'published' &&
      binOpts.pkgVersion === '2.2.2' &&
      binOpts.binaryPath === path.resolve('/tmp/fake-cli') &&
      binSpOpts.binary === 'local' &&
      badBinThrew &&
      badPkgVerThrew &&
      missingBinPathThrew &&
      resolvedSelf.binPath === path.resolve(process.execPath) &&
      resolvedSelf.metadata.mode === 'local',
    'parseCliArgs and resolveCompilerBinary handle --binary, --pkg-version, --binary-path, and reject invalid inputs',
  );

  // 2. Markdown Code Fence Extraction
  const rawMd = [
    'Here is your Three.js code:',
    '```javascript',
    'const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));',
    'scene.add(box);',
    '```',
  ].join('\n');
  const extracted = extractJsCode(rawMd);
  assert(
    extracted.includes('new THREE.BoxGeometry(1, 1, 1)') && !extracted.includes('```'),
    'extractJsCode strips markdown fences and extracts JavaScript body',
  );

  // 3. Symbol Taxonomy Analysis (ignoring commented-out code)
  const symInfo = analyzeThreeSymbols(`
    // new THREE.GLTFLoader() in a comment should be ignored
    const m = new THREE.Mesh(
      new THREE.LatheGeometry([], 16),
      new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide })
    );
    const h = new THREE.HemisphereLight(0xffffff, 0x222222, 0.6);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xffaa00 }));
    const r = new THREE.RectAreaLight(0xffffff, 1.0);
    const rc = new THREE.Raycaster();
    const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    const clip = new THREE.AnimationClip('spin', 1.0, []);
    const toon = new THREE.MeshToonMaterial({ color: 0x00ff88 });
    const mode = THREE.LoopRepeat;
    const g = new THREE.Mechanical.SpurGearGeometry();
    const f = THREE.Frames.attach;
  `);
  assert(
    symInfo.supported.includes('LatheGeometry') &&
      symInfo.supported.includes('DoubleSide') &&
      symInfo.supported.includes('HemisphereLight') &&
      symInfo.supported.includes('Sprite') &&
      symInfo.supported.includes('SpriteMaterial') &&
      symInfo.supported.includes('Raycaster') &&
      symInfo.supported.includes('OrthographicCamera') &&
      symInfo.supported.includes('AnimationClip') &&
      symInfo.supported.includes('MeshToonMaterial') &&
      symInfo.supported.includes('LoopRepeat') &&
      symInfo.supported.includes('Mechanical') &&
      symInfo.supported.includes('Frames') &&
      symInfo.degradedAliases.length === 1 &&
      symInfo.degradedAliases[0].symbol === 'RectAreaLight' &&
      symInfo.unsupportedClasses.length === 0 &&
      symInfo.unsupportedConstants.length === 0,
    'analyzeThreeSymbols classifies real headless r171 symbols, degraded aliases, and ignores comments',
  );

  // 4. Prompt Builders (Codegen + 1-Turn Repair with Sim & Visual Judge feedback)
  const samplePrompt: PromptEntry = {
    id: 'cad_06',
    category: 'hard_surface_cad',
    title: 'Jet Engine Exhaust Nozzle',
    prompt: 'Create a jet engine variable exhaust nozzle with 12 overlapping petals.',
    expectedFeatures: ['CylinderGeometry', 'MeshStandardMaterial'],
  };
  const codegenPrompts = buildCodegenPrompts(samplePrompt, 'guided');
  const guidedCtx = loadPromptContext('guided', ROOT_DIR);
  const llmsCtx = loadPromptContext('llms-txt', ROOT_DIR);
  const skillCtx = loadPromptContext('skill', ROOT_DIR);
  const guideCtx = loadPromptContext('llm-guide', ROOT_DIR);
  const readmeCtx = loadPromptContext('readme', ROOT_DIR);
  const vanillaCtx = loadPromptContext('vanilla', ROOT_DIR);
  const explicitCtxOpts = parseCliArgs(['--arm=exp_1', '--context=llm-guide']);
  const explicitCtxSpOpts = parseCliArgs(['--arm=exp_2', '--context', 'skill']);
  let unknownCtxThrew = false;
  try {
    parseCliArgs(['--context=bogus']);
  } catch {
    unknownCtxThrew = true;
  }
  assert(
    codegenPrompts.systemPrompt.startsWith(HARNESS_OUTPUT_CONTRACT) &&
      codegenPrompts.systemPrompt.includes('BEGIN PUBLIC DOC: llms.txt') &&
      codegenPrompts.systemPrompt.includes('BEGIN PUBLIC DOC: skills/three-live-authoring/SKILL.md') &&
      !codegenPrompts.systemPrompt.includes('CRITICAL `three-live` COMPILER RULES') &&
      codegenPrompts.userPrompt.includes('cad_06') &&
      guidedCtx.metadata.sources.length === 2 &&
      guidedCtx.metadata.sources.every((s) => /^[0-9a-f]{64}$/.test(s.sha256) && s.bytes > 0) &&
      llmsCtx.metadata.sources.length === 1 &&
      skillCtx.metadata.sources.length === 1 &&
      guideCtx.systemPrompt.includes('three-live') &&
      guideCtx.metadata.sources[0].section === 'copy-paste-system-prompt' &&
      readmeCtx.metadata.sources[0].section === 'overview-quickstarts-install' &&
      !readmeCtx.systemPrompt.includes('## Why Three-Live') &&
      vanillaCtx.metadata.sources.length === 0 &&
      PROMPT_CONTEXT_PRESETS.length === 6 &&
      resolveContextPreset('llms-txt_repaired') === 'llms-txt' &&
      resolveContextPreset('custom_arm', 'readme') === 'readme' &&
      explicitCtxOpts.context === 'llm-guide' &&
      explicitCtxSpOpts.context === 'skill' &&
      unknownCtxThrew,
    'buildCodegenPrompts and loadPromptContext load real public docs with SHA-256 hashes (no hardcoded cheat sheet)',
  );

  const repairPrompts = buildRepairPrompts(
    samplePrompt,
    'const m = new THREE.Mesh();',
    {
      valid: true,
      summary: {meshCount: 4, lightCount: 2, camera: {visibleMeshCount: 3}},
      simEvaluation: {ran: true, durationSec: 2.0, simActive: false},
      visualEvaluation: {
        ran: true,
        visualPass: false,
        semanticMatch: 4,
        spatialCoherence: 4,
        cameraFraming: 2,
        materialAndLighting: 4,
        overallScore: 3.5,
        visualCritique: 'Pull camera back.',
      },
      diagnostics: [
        {
          code: 'TL303',
          severity: 'warning',
          message: '1 of 4 meshes outside camera frustum',
          hint: 'Pull camera back',
        },
      ],
    },
    'guided',
  );
  assert(
    repairPrompts.userPrompt.includes('[TL303]') &&
      repairPrompts.userPrompt.includes('Hint: Pull camera back') &&
      repairPrompts.userPrompt.includes('[SIM] TEMPORAL/INTERACTIVE INACTIVE') &&
      repairPrompts.userPrompt.includes('[VISUAL JUDGE] 4-Up Contact Sheet Score 3.5/5.0') &&
      !repairPrompts.userPrompt.includes('For [TL102]') &&
      !repairPrompts.userPrompt.includes('For [TL205]') &&
      !repairPrompts.userPrompt.includes('For [TL501]'),
    'buildRepairPrompts embeds compiler diagnostics without hardcoded TL* repair cheat sheets',
  );

  // 5. 4-Up PNG Compression & Raster Analysis
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'three-live-evals-test-'));
  const tmpPng = path.join(tmpDir, 'quad_test.png');
  const w = 128;
  const h = 128;
  const stride = 1 + w * 4;
  const rawScanlines = Buffer.alloc(h * stride, 0);
  for (let y = 0; y < h; y++) {
    rawScanlines[y * stride] = 0; // filter = 0
    for (let x = 0; x < w; x++) {
      const idx = y * stride + 1 + x * 4;
      // Draw bright orangelit block in center of each of the 4 quadrants
      const qx = x % (w >> 1);
      const qy = y % (h >> 1);
      if (qx >= 18 && qx <= 46 && qy >= 32 && qy <= 52) {
        rawScanlines[idx] = 220;
        rawScanlines[idx + 1] = 140;
        rawScanlines[idx + 2] = 60;
        rawScanlines[idx + 3] = 255;
      } else {
        rawScanlines[idx] = 18;
        rawScanlines[idx + 1] = 26;
        rawScanlines[idx + 2] = 44;
        rawScanlines[idx + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const uncompressedIdat = zlib.deflateSync(rawScanlines, {level: 0});
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  fs.writeFileSync(
    tmpPng,
    Buffer.concat([
      pngSig,
      makePngChunk('IHDR', ihdr),
      makePngChunk('IDAT', uncompressedIdat),
      makePngChunk('IEND', Buffer.alloc(0)),
    ]),
  );
  const sizeBefore = fs.statSync(tmpPng).size;
  const rasterStats = analyzeAndCompressQuadPng(tmpPng);
  const sizeAfter = fs.statSync(tmpPng).size;
  fs.rmSync(tmpDir, {recursive: true, force: true});

  assert(
    rasterStats !== null &&
      rasterStats.width === w &&
      rasterStats.height === h &&
      rasterStats.camera.occupancy > 0.05 &&
      rasterStats.iso.occupancy > 0.05 &&
      sizeAfter < sizeBefore,
    `analyzeAndCompressQuadPng extracts 4-quadrant occupancy and shrinks store-block PNG (${sizeBefore} B -> ${sizeAfter} B)`,
  );

  // 6. Summary Aggregation & Markdown Report Formatting
  const mockItem: ScriptEvalResult = {
    id: 'cad_06',
    category: 'hard_surface_cad',
    title: 'Jet Engine Exhaust Nozzle',
    scriptPath: 'evals/scripts/guided/cad_06.js',
    valid: true,
    compileSucceeded: true,
    cleanCompileNoDrops: true,
    executionTimeMs: 42.5,
    meshCount: 26,
    visibleMeshCount: 26,
    frustumVisibilityRatio: 1.0,
    vertexCount: 2048,
    indexCount: 6144,
    materialCount: 4,
    lightCount: 3,
    hasInteractivity: false,
    worldBounds: {min: [-0.8, 0, -0.8], max: [0.8, 1.2, 0.8]},
    expectedFeatures: ['CylinderGeometry'],
    matchedExpectedFeatures: ['CylinderGeometry'],
    symbolAnalysis: symInfo,
    runtimeDrops: {
      noopDrops: [],
      boxGeometryFallbackCount: 0,
      degradedWarnings: [],
      misclassifiedTl103: [],
      lexicalSceneShadowed: false,
    },
    simEvaluation: {ran: false, simActive: null},
    visualEvaluation: {
      ran: true,
      visualPass: true,
      semanticMatch: 5,
      spatialCoherence: 5,
      cameraFraming: 5,
      materialAndLighting: 5,
      overallScore: 5.0,
    },
    diagnosticCodes: [],
    errorCodes: [],
    warningCodes: [],
    diagnostics: [],
  };

  const summary = aggregateResults('guided', [mockItem], null, {
    promptContext: guidedCtx.metadata,
    binary: {mode: 'published', path: '/tmp/three-live-cli', packageVersion: '2.2.2'},
  });
  const md = formatMarkdownReport(summary);
  assert(
    summary.compileSuccessRate === 1 &&
      summary.visualSummary.visualPassRate === 1 &&
      summary.visualSummary.meanOverallScore === 5.0 &&
      summary.promptContext?.preset === 'guided' &&
      summary.binary?.mode === 'published' &&
      md.includes('- **CLI Binary:** `published` (v2.2.2, `/tmp/three-live-cli`)') &&
      md.includes('- **Prompt Context:** `guided`') &&
      md.includes('4-Up Contact Sheet Visual Judge Pass Rate'),
    'aggregateResults and formatMarkdownReport compute strongly-typed visual, prompt context, binary, and compiler metrics',
  );

  // 7. Phase G8 Unified 9-Fixture Suite CLI & Loader
  const fixOptsEq = parseCliArgs(['--suite=fixtures', '--out-dir=evals/baselines']);
  const fixOptsSp = parseCliArgs(['--suite', 'fixtures', '--no-measure-assets']);
  const fixOptsGen = parseCliArgs(['--suite=fixtures', '--generate']);
  let unknownSuiteThrew = false;
  try {
    parseCliArgs(['--suite=typo']);
  } catch {
    unknownSuiteThrew = true;
  }
  let badArmThrew = false;
  try {
    parseCliArgs(['--arm=../escape']);
  } catch {
    badArmThrew = true;
  }
  assert(
    fixOptsEq.suite === 'fixtures' &&
      fixOptsEq.arm === 'fixtures' &&
      fixOptsEq.measureAssets === true &&
      fixOptsEq.outDir !== null &&
      fixOptsEq.outDir.endsWith(path.join('evals', 'baselines')) &&
      fixOptsSp.suite === 'fixtures' &&
      fixOptsSp.measureAssets === false &&
      fixOptsGen.arm === 'fixtures_gen' &&
      unknownSuiteThrew &&
      badArmThrew,
    'parseCliArgs supports --suite=fixtures, --suite fixtures, --generate isolation, and rejects unknown suites or traversal arms',
  );

  const fixturePrompts = loadFixturePrompts(ROOT_DIR);
  const expectedFixtureIds = ['M1', 'N1', 'A1', 'M2', 'I1', 'I2', 'S1', 'S2', 'N2', 'L1', 'F1'];
  const actualFixtureIds = fixturePrompts.map((p) => p.id);
  assert(
    fixturePrompts.length === 11 &&
      expectedFixtureIds.every((id) => actualFixtureIds.includes(id)) &&
      fixturePrompts.every(
        (p) => typeof p.fixture === 'string' && fs.existsSync(path.resolve(ROOT_DIR, p.fixture)),
      ),
    `loadFixturePrompts unifies all 11 N2+N11 fixtures (${actualFixtureIds.join(', ')}) with existing .js files`,
  );

  const fixtureMock: ScriptEvalResult = {
    ...mockItem,
    id: 'A1',
    category: 'architecture',
    sourceBytes: 12000,
    estimatedTokens: 3000,
    glbBytes: 42000,
    usdzBytes: 68000,
    expectedNodesCount: 11,
    missingExpectedNodes: [],
  };
  const fixMd = formatMarkdownReport(aggregateResults('fixtures', [fixtureMock]));
  assert(
    fixMd.includes('## Fixture Baseline Metrics') &&
      fixMd.includes('| `A1` | `architecture` | 42.5 | 12000 | 3000 | 42000 | 68000 | 11/11 |'),
    'formatMarkdownReport renders fixture baseline table with compile time, source/tokens, GLB/USDZ bytes, and expected nodes',
  );

  console.log('=== All Evals TypeScript Suite Unit Tests Passed ===\n');
}

runEvalsHarnessTests();
