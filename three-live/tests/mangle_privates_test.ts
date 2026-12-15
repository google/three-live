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

import * as fs from 'fs';
import {createRequire} from 'module';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
    console.log(`   ✅ [PASS] ${msg}`);
  } else {
    failed++;
    console.error(`   ❌ [FAIL] ${msg}`);
  }
}

function findRepoRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'scripts', 'mangle-privates.js'))
    ) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  return process.cwd();
}

function collectDomInterfaceProps(ts: any, tsPath: string): Set<string> {
  const out = new Set<string>();
  const domDts = path.join(path.dirname(tsPath), 'lib.dom.d.ts');
  if (!fs.existsSync(domDts)) return out;
  const targets = new Set([
    'HTMLElement',
    'Element',
    'Node',
    'EventTarget',
    'ElementCSSInlineStyle',
    'ElementContentEditable',
    'HTMLOrSVGElement',
    'ARIAMixin',
  ]);
  const text = fs.readFileSync(domDts, 'utf8');
  const sf = ts.createSourceFile(
    domDts,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const visit = (node: any) => {
    if (ts.isInterfaceDeclaration(node) && targets.has(node.name.text)) {
      for (const m of node.members) {
        if (m.name && ts.isIdentifier(m.name)) out.add(m.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

async function main(): Promise<void> {
  console.log('=== Testing AST-Verified Private Property Mangling ===');

  const root = findRepoRoot();
  const req = createRequire(path.join(root, 'package.json'));
  const {collectPrivateManglePlan, ALWAYS_RESERVE} = req(
    path.join(root, 'scripts', 'mangle-privates.js'),
  );

  // 1. AST analyzer plan generation & determinism
  const plan = collectPrivateManglePlan(root);
  assert(plan !== null, 'collectPrivateManglePlan() returns a valid plan');
  if (!plan) process.exit(1);

  const plan2 = collectPrivateManglePlan(root);
  assert(
    JSON.stringify(plan.mangleCache) === JSON.stringify(plan2.mangleCache) &&
      plan.manglePropsSource === plan2.manglePropsSource,
    'AST mangle plan and mangleCache are 100% deterministic across runs',
  );
  assert(
    plan.names.length >= 500,
    `allowlist covers substantial private surface (${plan.names.length} identifiers, ${plan.stats.excluded} excluded)`,
  );

  const allowedSet = new Set<string>(plan.names);
  const mangledValues = Object.values(plan.mangleCache) as string[];
  const uniqueMangled = new Set<string>(mangledValues);
  assert(
    uniqueMangled.size === plan.names.length,
    `mangleCache mapping is strictly bijective (${uniqueMangled.size} unique short names)`,
  );
  assert(
    mangledValues.every((v) => /^\$[A-Za-z][A-Za-z0-9]{0,1}$/.test(v)),
    'all mangled output names use collision-proof $a..$Z / $aa..$Z9 namespace (<= 3 chars, no $0-$9/$$/$_)',
  );

  // 1b. P0.1 regression: $-prefixed identifiers from Draco / three / third-party
  //     packages MUST be captured in reservedExternal and NEVER emitted in mangleCache.
  const reservedExt: Set<string> = plan.reservedExternal;
  const dollarExtFound = ['$a', '$b', '$c', '$n', '$r', '$s', '$t'].filter((k) =>
    reservedExt.has(k),
  );
  assert(
    dollarExtFound.length >= 5 && reservedExt.has('$a'),
    `captures $-prefixed external identifiers including Draco "$a" (${dollarExtFound.join(', ')})`,
  );
  const extOutputCollisions = mangledValues.filter((v) => reservedExt.has(v));
  assert(
    extOutputCollisions.length === 0,
    `mangleCache values never collide with reservedExternal $-prefixed symbols (collisions: ${extOutputCollisions.join(', ') || 'none'})`,
  );

  // 1c. Synthetic fixture regression tests for P0.1 ($a reservation),
  //     P0.2 (unconditional single-file non-this exclusion + export defense),
  //     P0.3 (@types/three-only returns null; node_modules/*/dist & transitive
  //     deps scanned), and P1.2 (.cjs scripts object keys & destructuring).
  {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-mangle-reg-'));
    try {
      // Fixture A: @types/three alone (no JS files) must return null
      const typesOnlyDir = path.join(tmpBase, 'types-only');
      fs.mkdirSync(path.join(typesOnlyDir, 'three-live', 'src'), {recursive: true});
      fs.mkdirSync(path.join(typesOnlyDir, 'node_modules', '@types', 'three'), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(typesOnlyDir, 'node_modules', '@types', 'three', 'index.d.ts'),
        'export class Object3D { position: any; }\n',
      );
      fs.writeFileSync(
        path.join(typesOnlyDir, 'three-live', 'src', 'a.ts'),
        'export class Foo { private bar = 1; run() { return this.bar; } }\n',
      );
      const prevThreeSrc = process.env.THREE_SRC_DIR;
      delete process.env.THREE_SRC_DIR;
      try {
        assert(
          collectPrivateManglePlan(typesOnlyDir) === null,
          'P0.3: @types/three alone (without Three.js JS files) safely skips mangling',
        );
      } finally {
        if (prevThreeSrc !== undefined) process.env.THREE_SRC_DIR = prevThreeSrc;
      }

      // Fixture B: single-file non-this access, exported symbol names,
      //            node_modules/*/dist + transitive dep, scripts/*.cjs object/destructuring
      const fixDir = path.join(tmpBase, 'soundness');
      fs.mkdirSync(path.join(fixDir, 'three-live', 'src'), {recursive: true});
      fs.mkdirSync(path.join(fixDir, 'scripts'), {recursive: true});
      fs.mkdirSync(path.join(fixDir, 'node_modules', 'three', 'build'), {
        recursive: true,
      });
      fs.mkdirSync(path.join(fixDir, 'node_modules', 'dep-a', 'dist'), {
        recursive: true,
      });
      fs.mkdirSync(path.join(fixDir, 'node_modules', 'dep-b'), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(fixDir, 'package.json'),
        JSON.stringify({dependencies: {'dep-a': '1.0.0'}}),
      );
      fs.writeFileSync(
        path.join(fixDir, 'node_modules', 'three', 'build', 'three.module.js'),
        'export const $a = 1; export const $b = 2;\n',
      );
      fs.writeFileSync(
        path.join(fixDir, 'node_modules', 'dep-a', 'package.json'),
        JSON.stringify({name: 'dep-a', dependencies: {'dep-b': '1.0.0'}}),
      );
      fs.writeFileSync(
        path.join(fixDir, 'node_modules', 'dep-a', 'dist', 'bundle.js'),
        'const $c = 3; export const distPkgSecret = $c;\n',
      );
      fs.writeFileSync(
        path.join(fixDir, 'node_modules', 'dep-b', 'package.json'),
        JSON.stringify({name: 'dep-b'}),
      );
      fs.writeFileSync(
        path.join(fixDir, 'node_modules', 'dep-b', 'index.js'),
        'export const transDepSecret = 4;\n',
      );
      fs.writeFileSync(
        path.join(fixDir, 'scripts', 'helper.cjs'),
        'const cfg = { scriptObjKey: 1 }; const { scriptDestructured } = cfg; module.exports = { cfg, scriptDestructured };\n',
      );
      fs.writeFileSync(
        path.join(fixDir, 'three-live', 'src', 'sample.ts'),
        [
          'export const exportedConstName = 1;',
          'export function exportedFnName() { return 2; }',
          'export class Sample {',
          '  private onlyThisProp = 10;',
          '  private secretProp = 20;',
          '  private exportedConstName = 30;',
          '  private exportedFnName = 40;',
          '  private distPkgSecret = 50;',
          '  private transDepSecret = 60;',
          '  private scriptObjKey = 70;',
          '  private scriptDestructured = 80;',
          '  run(otherObj: any) {',
          '    return this.onlyThisProp + this.secretProp + otherObj.secretProp +',
          '      this.exportedConstName + this.exportedFnName + this.distPkgSecret +',
          '      this.transDepSecret + this.scriptObjKey + this.scriptDestructured;',
          '  }',
          '}',
        ].join('\n'),
      );

      const synPlan = collectPrivateManglePlan(fixDir);
      assert(synPlan !== null, 'synthetic soundness fixture produces a valid plan');
      if (synPlan) {
        assert(
          synPlan.names.length === 1 && synPlan.names[0] === 'onlyThisProp',
          `synthetic fixture allows ONLY "onlyThisProp" (got: ${synPlan.names.join(', ')})`,
        );
        assert(
          synPlan.excluded.secretProp?.includes('nonThisAccess'),
          'P0.2: single-file non-this access (otherObj.secretProp) excludes "secretProp"',
        );
        assert(
          synPlan.excluded.exportedConstName?.includes('nonPrivate') &&
            synPlan.excluded.exportedFnName?.includes('nonPrivate'),
          'P0.2: exported const/function names are excluded via nonPrivateDecls',
        );
        assert(
          synPlan.excluded.distPkgSecret?.includes('externalLib') &&
            synPlan.excluded.transDepSecret?.includes('externalLib'),
          'P0.3: scans node_modules/*/dist/ and transitive dependencies',
        );
        assert(
          synPlan.excluded.scriptObjKey?.includes('scriptAccess') &&
            synPlan.excluded.scriptDestructured?.includes('scriptAccess'),
          'P1.2: scans .cjs scripts object literal keys and destructuring bindings',
        );
        assert(
          synPlan.mangleCache.onlyThisProp === '$d',
          `P0.1: skips reserved $a, $b, $c from three & dep-a/dist -> assigns "$d" (got ${synPlan.mangleCache.onlyThisProp})`,
        );
      }
    } finally {
      fs.rmSync(tmpBase, {recursive: true, force: true});
    }
  }

  // 2. Public, protected, interface, object-key, string-literal, and flag exclusions
  for (const pub of [
    'src',
    'cameraOrbit',
    'model',
    'render',
    'dispose',
    'bounds',
    'scene',
    'camera',
    'controls',
    'shadowIntensity',
    'exposure',
    'variantName',
    'animationName',
    'autoplay',
    'paused',
    'isMesh',
    'isTexture',
    'isLightProbe',
    'isModelLoaded',
    '__proto__',
    'constructor',
  ]) {
    assert(
      !allowedSet.has(pub) && !plan.mangleProps.test(pub),
      `excludes public/interface/flag/builtin name "${pub}"`,
    );
  }

  // 3. Cross-bundle private fields accessed across files (view-xr-hosts.ts,
  //    webgpu-pass-context.ts, script-host.ts, plugins/walkthrough.ts,
  //    plugins/pathtracer.ts, xr/plugins/exploded-view.ts, mirrors.ts, etc.)
  const crossBundleFields = [
    '_clearColor',
    '_sandboxLimits',
    'backendReady',
    'beginLoad',
    'cameraProjection',
    'currDistance',
    'currPhi',
    'currTheta',
    'customTarget',
    'destroyed',
    'followActive',
    'hotspotSlots',
    'initialDistance',
    'initialPhi',
    'loadModelWithLimits',
    'meshObjects',
    'modelRoot',
    'orthoCamera',
    'planarMirrors',
    'renderer',
    'scriptHandle',
    'stepXRAnimations',
    'targetDistance',
    'targetPhi',
    'targetTheta',
    'trackLoad',
    'traitSystem',
    'updateCameraTransform',
    'updateTurntableMatrix',
    'viewer',
    'xrLightProbe',
    'xrEstimateDirLight',
    'clampDistance',
    'clampPhi',
  ];
  const leakedCross = crossBundleFields.filter(
    (k) => allowedSet.has(k) || plan.mangleProps.test(k),
  );
  assert(
    leakedCross.length === 0,
    `excludes all ${crossBundleFields.length} known cross-bundle private fields (leaked: ${leakedCross.join(', ') || 'none'})`,
  );

  // String-literal referenced private names & E2E script template-literal accesses must stay unmangled
  for (const strRef of [
    'uMVP',
    'uMV',
    'uUseAniso',
    'uAntialias',
    'collision',
    'gravity',
    'reticle',
    'getOrCreateARAnchor',
    'customSkyboxTexture',
    'groundedSkybox',
  ]) {
    assert(
      !allowedSet.has(strRef) && !plan.mangleProps.test(strRef),
      `excludes string/template-referenced private name "${strRef}"`,
    );
  }
  for (const r of ALWAYS_RESERVE) {
    assert(
      !allowedSet.has(r) && !plan.mangleProps.test(r),
      `excludes ALWAYS_RESERVE entry "${r}"`,
    );
  }

  // 4. Zero DOM & Three.js prototype collisions
  const tsPath = req.resolve('typescript');
  const ts = req(tsPath);
  const domProps = collectDomInterfaceProps(ts, tsPath);
  assert(domProps.size > 150, `collected ${domProps.size} DOM HTMLElement/Element/Node/EventTarget properties from lib.dom.d.ts`);

  const domInputCollisions = plan.names.filter((n: string) => domProps.has(n));
  const domOutputCollisions = mangledValues.filter((v) => domProps.has(v));
  assert(
    domInputCollisions.length === 0 && domOutputCollisions.length === 0,
    `zero collisions with HTMLElement/Element/Node/EventTarget properties (in=${domInputCollisions.length}, out=${domOutputCollisions.length})`,
  );

  const THREE = req('three');
  const threeProtoProps = new Set<string>();
  for (const ctor of [
    THREE.Object3D,
    THREE.Mesh,
    THREE.Material,
    THREE.MeshStandardMaterial,
    THREE.BufferGeometry,
    THREE.Vector3,
    THREE.Quaternion,
    THREE.Euler,
    THREE.Color,
    THREE.Texture,
    THREE.PerspectiveCamera,
    THREE.Scene,
    THREE.WebGLRenderer,
  ]) {
    if (ctor?.prototype) {
      for (const k of Object.getOwnPropertyNames(ctor.prototype)) {
        threeProtoProps.add(k);
      }
    }
  }
  const threeInputCollisions = plan.names.filter((n: string) =>
    threeProtoProps.has(n),
  );
  const threeOutputCollisions = mangledValues.filter((v) =>
    threeProtoProps.has(v),
  );
  assert(
    threeInputCollisions.length === 0 && threeOutputCollisions.length === 0,
    `zero collisions with THREE.* prototype properties (${threeProtoProps.size} checked)`,
  );

  // 5. Built bundle verification (when built bundles exist)
  const viewerMinPath = path.join(root, 'dist', 'three-live-viewer.min.js');
  const bundlerMjsPath = path.join(
    root,
    'three-live',
    'dist',
    'three-live-viewer.bundler.mjs',
  );
  const compilerMinPath = path.join(
    root,
    'dist',
    'three-live-compiler-bundle.min.js',
  );

  if (
    process.env.THREE_LIVE_NO_MANGLE_PRIVATES !== '1' &&
    fs.existsSync(viewerMinPath) &&
    fs.existsSync(bundlerMjsPath)
  ) {
    const viewerCode = fs.readFileSync(viewerMinPath, 'utf8');
    const bundlerCode = fs.readFileSync(bundlerMjsPath, 'utf8');

    // Confirm allowlisted viewer private names were actually mangled
    const expectedMangled = [
      'posterEl',
      'userAdjustedDistance',
      'customEnvTarget',
      'studioKeyLight',
    ].filter((n) => allowedSet.has(n));
    for (const name of expectedMangled) {
      const shortName = plan.mangleCache[name];
      assert(
        !viewerCode.includes(`.${name}`) &&
          !bundlerCode.includes(`.${name}`) &&
          viewerCode.includes(`.${shortName}`) &&
          bundlerCode.includes(`.${shortName}`),
        `built viewer & bundler mangle private "${name}" -> "${shortName}"`,
      );
    }

    // Confirm cross-bundle fields stay unmangled in built viewer
    for (const kept of ['modelRoot', 'currDistance', '_clearColor', '_sandboxLimits']) {
      assert(
        viewerCode.includes(`.${kept}`) || viewerCode.includes(`${kept}=`),
        `built viewer preserves cross-bundle field "${kept}"`,
      );
    }

    // Confirm Boa-embedded compiler bundle was NOT mangled (postMinify: false)
    if (fs.existsSync(compilerMinPath)) {
      const compilerCode = fs.readFileSync(compilerMinPath, 'utf8');
      const firstMangled = plan.mangleCache[plan.names[0]];
      assert(
        !compilerCode.includes(`.${firstMangled}=`) &&
          !compilerCode.includes(`this.${firstMangled}`),
        `Boa-embedded dist/three-live-compiler-bundle.min.js is not private-mangled (no ${firstMangled})`,
      );
    }

    // 6. Built-IIFE late-load composition smoke test with mangled bundles:
    //    viewer + lighting + postprocessing + mirrors + studio + xr + sim + assets + pathtracer + explode + walkthrough + three-live
    const iifeSequence = [
      'dist/three-live-viewer.min.js',
      'dist/three-live-lighting.min.js',
      'dist/three-live-postprocessing.min.js',
      'dist/three-live-mirrors.min.js',
      'dist/three-live-interactivity.min.js',
      'dist/three-live-studio.min.js',
      'dist/three-live-xr.min.js',
      'dist/three-live-sim.min.js',
      'dist/three-live-assets.min.js',
      'dist/three-live-pathtracer.min.js',
      'dist/three-live-explode.min.js',
      'dist/three-live-walkthrough.min.js',
      'dist/three-live.min.js',
    ];
    const missingIife = iifeSequence.filter(
      (rel) => !fs.existsSync(path.join(root, rel)),
    );
    assert(
      missingIife.length === 0,
      `all ${iifeSequence.length} IIFE composition bundles exist in dist/ (missing: ${missingIife.join(', ') || 'none'})`,
    );

    if (missingIife.length === 0) {
      const registeredElements = new Map<string, any>();
      class MockHTMLElement {
        private __attrs = new Map<string, string>();
        style: Record<string, string> = {};
        id = '';
        dir = '';
        slot = '';
        title = '';
        hidden = false;
        isConnected = false;
        getAttribute(k: string) {
          return this.__attrs.has(k) ? this.__attrs.get(k)! : null;
        }
        setAttribute(k: string, v: string) {
          this.__attrs.set(k, String(v));
        }
        removeAttribute(k: string) {
          this.__attrs.delete(k);
        }
        hasAttribute(k: string) {
          return this.__attrs.has(k);
        }
        addEventListener() {}
        removeEventListener() {}
        dispatchEvent() {
          return true;
        }
        attachShadow() {
          return {
            innerHTML: '',
            appendChild() {},
            querySelector() {
              return null;
            },
            querySelectorAll() {
              return [];
            },
          };
        }
        querySelector() {
          return null;
        }
        querySelectorAll() {
          return [];
        }
      }

      const sandbox: Record<string, any> = {
        console,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        queueMicrotask,
        URL,
        Blob,
        TextEncoder,
        TextDecoder,
        AbortController,
        AbortSignal,
        Event,
        CustomEvent:
          typeof CustomEvent !== 'undefined'
            ? CustomEvent
            : class CustomEvent {
                type: string;
                detail: any;
                constructor(type: string, init?: any) {
                  this.type = type;
                  this.detail = init?.detail;
                }
              },
        HTMLElement: MockHTMLElement,
        Element: MockHTMLElement,
        Node: MockHTMLElement,
        customElements: {
          get: (tag: string) => registeredElements.get(tag),
          define: (tag: string, ctor: any) => registeredElements.set(tag, ctor),
        },
        document: {
          querySelectorAll: () => [],
          createElement: () => new MockHTMLElement(),
          head: {appendChild() {}},
          addEventListener() {},
          removeEventListener() {},
        },
        navigator: {userAgent: 'NodeTest'},
        location: {href: 'https://three-live.local/', origin: 'https://three-live.local'},
        performance: {now: () => Date.now()},
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        addEventListener() {},
        removeEventListener() {},
        matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {}}),
      };
      sandbox.window = sandbox;
      sandbox.self = sandbox;
      sandbox.globalThis = sandbox;

      const ctx = vm.createContext(sandbox);
      let compositionErr: unknown = null;
      try {
        for (const rel of iifeSequence) {
          const src = fs.readFileSync(path.join(root, rel), 'utf8');
          vm.runInContext(src, ctx, {filename: rel});
        }
      } catch (err) {
        compositionErr = err;
      }
      assert(
        compositionErr === null,
        `late-load IIFE composition (viewer + mirrors + lighting + postprocessing + interactivity + studio + xr + sim + assets + pathtracer + explode + walkthrough + three-live) executes with 0 errors${compositionErr ? ': ' + String(compositionErr) : ''}`,
      );

      assert(
        registeredElements.has('three-live') &&
          registeredElements.has('model-viewer') &&
          registeredElements.has('extra-model'),
        'composed IIFE registers <three-live>, <model-viewer>, and <extra-model>',
      );

      const reg = sandbox.__THREE_LIVE_REGISTRY__;
      assert(
        typeof reg?.createPlanarMirrorController === 'function' &&
          typeof reg?.createPostProcessingController === 'function' &&
          typeof reg?.lightingRuntimeHost?.applyDaylight === 'function' &&
          typeof reg?.interactivityTrsSync?.syncClips === 'function' &&
          typeof reg?.xrViewHost?.renderXRView === 'function' &&
          typeof reg?.syntheticMeshHost?.sync === 'function' &&
          typeof reg?.stereoViewHost?.renderStereo === 'function' &&
          typeof reg?.followHost?.follow === 'function' &&
          typeof reg?.scriptHost?.executeScript === 'function' &&
          typeof reg?.assetHook?.isResolved === 'function',
        'late-load IIFE composition wires all 10 shared registry hooks cleanly across mangled bundles',
      );

      const pluginNames = (reg?.plugins || []).map((p: any) => p.name);
      for (const pName of ['khr-interactivity', 'pathtracer', 'xr-live-exploded-view', 'three-live-walkthrough']) {
        const count = pluginNames.filter((n: string) => n === pName).length;
        assert(
          pName === 'khr-interactivity' ? count === 1 : count >= 1,
          `late-load plugin "${pName}" registered ${pName === 'khr-interactivity' ? 'exactly once' : ''} in shared registry (count=${count})`,
        );
      }

      // Instantiate mangled ThreeLiveElement and verify zero DOM property clobbering
      const ElCtor = registeredElements.get('three-live');
      const el = new ElCtor();
      el.id = 'test-el-id';
      el.dir = 'ltr';
      el.slot = 'main';
      el.title = 'hello';
      el.src = 'https://example.com/model.glb';
      assert(
        el.id === 'test-el-id' &&
          el.dir === 'ltr' &&
          el.slot === 'main' &&
          el.title === 'hello' &&
          el.src === 'https://example.com/model.glb' &&
          el.arUsdzMaxTextureSize === 'auto',
        'instantiated mangled ThreeLiveElement preserves DOM properties (id/dir/slot/title) and public API',
      );

      const ownKeys = Object.getOwnPropertyNames(el);
      const mangledOnInstance = ownKeys.filter((k) => /^\$[A-Za-z]/.test(k));
      const domClobber = mangledOnInstance.filter((k) => domProps.has(k));
      assert(
        mangledOnInstance.length > 10 && domClobber.length === 0,
        `mangled ThreeLiveElement instance has ${mangledOnInstance.length} $-prefixed private fields and 0 DOM prototype collisions`,
      );

      // Verify scriptHost cross-bundle _sandboxLimits interaction on mangled element
      el.sandboxLimits = 'strict';
      const limits = el.sandboxLimits;
      assert(
        limits && typeof limits.maxVertices === 'number' && limits.maxVertices > 0,
        'cross-bundle scriptHost resolves _sandboxLimits on mangled ThreeLiveElement',
      );
    }
  }

  console.log(
    `Private property mangling tests: ${passed} passed, ${failed} failed`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
