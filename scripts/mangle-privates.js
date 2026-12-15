/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Sound, self-maintaining TypeScript AST analyzer for esbuild `mangleProps`
 * private property mangling.
 *
 * Instead of a fragile regex or hand-maintained reserved list that drifts as
 * cross-bundle plugin accesses are added, this module parses `three-live/src`,
 * declaration files, scripts, examples, TypeScript's `lib.*.d.ts`, and bundled
 * third-party packages (`three`, `@types/three`, plus all runtime packages
 * reachable from `package.json` and their transitive `dependencies`) to produce:
 *
 *   1. An exact allowlist regex `mangleProps` containing ONLY identifiers
 *      proven to be strictly private (`private` class members / constructor
 *      parameter properties) with zero public/protected/interface/enum/object-key
 *      declarations, zero non-`this` or cross-file accesses, zero string/template
 *      literal references, and zero overlap with JS/DOM/WebGL/WebGPU/WebXR/
 *      Three.js/third-party symbols.
 *   2. A deterministic, frequency-sorted `mangleCache` mapping each allowlisted
 *      name to a collision-proof `$`-prefixed short identifier (`$a`..`$Z`,
 *      `$aa`..`$Z9`, `$aaa`..`$Z99`) verified to never collide with any DOM,
 *      Three.js, third-party, or codebase identifier (protecting custom element
 *      subclasses like `ThreeLiveElement extends HTMLElement` from clobbering
 *      `id`, `dir`, `slot`, `x`, `y`, and avoiding WASM wrapper symbols such as
 *      Draco's `$a`).
 *
 * Every minified browser bundle shares the exact same `mangleCache`, while
 * unminified targets and Boa-embedded bundles (`postMinify: false`) are left
 * untouched. Set `THREE_LIVE_NO_MANGLE_PRIVATES=1` to disable for debugging.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Small belt-and-suspenders reserve list for properties set dynamically or
 * inspected by external tooling even if not currently declared `private`.
 */
const ALWAYS_RESERVE = new Set([
  'xrLightProbe',
  'xrEstimateDirLight',
  '__proto__',
  'constructor',
  'prototype',
]);

/** Build-only devDependencies that are never bundled into browser outputs. */
const BUILD_TOOL_PACKAGES = new Set([
  'esbuild',
  'terser',
  'typescript',
  'three',
  '@types/three',
]);

const FIRST_SUFFIX_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const NEXT_SUFFIX_CHARS =
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
// Use identifier-character lookarounds instead of `\b` because `\w` excludes
// `$` (otherwise `$`-prefixed identifiers like Draco's `$a` are missed).
const ALL_IDENTS_RE =
  /(?<![A-Za-z0-9_$])[A-Za-z_$][A-Za-z0-9_$]+(?![A-Za-z0-9_$])/g;
const DOT_PROP_RE = /\.([A-Za-z_$][A-Za-z0-9_$]{2,})(?![A-Za-z0-9_$])/g;
const BRACKET_PROP_RE = /\[\s*['"`]([A-Za-z_$][A-Za-z0-9_$]{2,})['"`]\s*\]/g;

/** Built bundle copies checked into / copied into `examples/` during builds. */
function isBuiltBundleCopy(filePath) {
  const norm = filePath.replace(/\\/g, '/');
  return /(?:^|\/)three-live(?:-[^/]+)?\.(?:min\.)?(?:js|mjs|cjs)$/.test(norm) ||
      /\.min\.js$/.test(norm);
}

function listFiles(dir, predicate, opts = {}, out = []) {
  const skipDist = opts.skipDist !== false;
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === '.git' ||
          ent.name === 'target' || (skipDist && ent.name === 'dist')) {
        continue;
      }
      listFiles(p, predicate, opts, out);
    } else if (predicate(ent.name, p)) {
      out.push(p);
    }
  }
  return out;
}

function addToMapSet(map, key, value) {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(value);
}

function collectIdentifiersFromText(text, outSet) {
  ALL_IDENTS_RE.lastIndex = 0;
  let m;
  while ((m = ALL_IDENTS_RE.exec(text)) !== null) {
    outSet.add(m[0]);
  }
}

function collectRuntimeBuiltinNames(outSet) {
  const protos = [
    Object.prototype,
    Function.prototype,
    Array.prototype,
    String.prototype,
    Number.prototype,
    Boolean.prototype,
    RegExp.prototype,
    Date.prototype,
    Error.prototype,
    Map.prototype,
    Set.prototype,
    WeakMap.prototype,
    WeakSet.prototype,
    Promise.prototype,
    ArrayBuffer.prototype,
    Uint8Array.prototype,
    Float32Array.prototype,
  ];
  if (typeof EventTarget !== 'undefined' && EventTarget.prototype) {
    protos.push(EventTarget.prototype);
  }
  for (const proto of protos) {
    for (const k of Object.getOwnPropertyNames(proto)) outSet.add(k);
  }
}

function resolvePackageDir(pkgName, searchRoots) {
  for (const base of searchRoots) {
    const direct = path.join(base, 'node_modules', pkgName);
    if (fs.existsSync(path.join(direct, 'package.json'))) return direct;
  }
  try {
    const pkgJson = require.resolve(`${pkgName}/package.json`, {paths: searchRoots});
    return path.dirname(pkgJson);
  } catch (e) {
    return null;
  }
}

/**
 * Auto-discovers third-party packages declared in root (and `three-live/`)
 * `package.json` (`dependencies` + `devDependencies`, excluding build tools)
 * and recursively walks their `dependencies` so transitive bundled libraries
 * (e.g. `three-mesh-bvh`, `@petamoriken/float16`, `fflate`, `oidn-webgpu/dist`)
 * are always scanned.
 */
function discoverThirdPartyPackageDirs(rootDir) {
  const seedNames = new Set();
  for (const pkgPath of [
    path.join(rootDir, 'package.json'),
    path.join(rootDir, 'three-live', 'package.json'),
  ]) {
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      for (const section of [pkg.dependencies, pkg.devDependencies]) {
        if (!section || typeof section !== 'object') continue;
        for (const name of Object.keys(section)) {
          if (!BUILD_TOOL_PACKAGES.has(name)) seedNames.add(name);
        }
      }
    } catch (e) {
      // Ignore malformed package.json
    }
  }

  const visitedDirs = new Set();
  const queue = [];
  for (const name of seedNames) {
    const dir = resolvePackageDir(name, [rootDir]);
    if (dir && !visitedDirs.has(dir)) {
      visitedDirs.add(dir);
      queue.push(dir);
    }
  }

  while (queue.length > 0) {
    const dir = queue.shift();
    const pkgJsonPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      const deps = pkg.dependencies;
      if (!deps || typeof deps !== 'object') continue;
      for (const depName of Object.keys(deps)) {
        if (BUILD_TOOL_PACKAGES.has(depName)) continue;
        const depDir = resolvePackageDir(depName, [dir, rootDir]);
        if (depDir && !visitedDirs.has(depDir)) {
          visitedDirs.add(depDir);
          queue.push(depDir);
        }
      }
    } catch (e) {
      // Ignore malformed nested package.json
    }
  }

  return [...visitedDirs].sort();
}

/**
 * Returns true if actual Three.js JavaScript sources are available for external
 * symbol scanning (`three/build/*.js`, `three/src/`, `three/examples/jsm/`, or
 * `THREE_SRC_DIR`). `@types/three` alone does NOT satisfy this check.
 */
function hasThreeJsFiles(rootDir) {
  const threePkgDir = path.join(rootDir, 'node_modules/three');
  const buildFiles = [
    path.join(threePkgDir, 'build/three.module.js'),
    path.join(threePkgDir, 'build/three.core.js'),
    path.join(threePkgDir, 'build/three.webgpu.js'),
    path.join(threePkgDir, 'build/three.tsl.js'),
  ];
  if (buildFiles.some((f) => fs.existsSync(f))) return true;
  if (fs.existsSync(path.join(threePkgDir, 'src'))) return true;
  if (fs.existsSync(path.join(threePkgDir, 'examples/jsm'))) return true;
  if (process.env.THREE_SRC_DIR &&
      fs.existsSync(path.resolve(process.env.THREE_SRC_DIR))) {
    return true;
  }
  return false;
}

/**
 * Scans TypeScript's `lib.*.d.ts`, `three` (JS & `.d.ts`), and all bundled
 * third-party packages (including their `dist/` outputs and transitive
 * `dependencies`) so we never mangle a JS/DOM/Three.js/dependency property or
 * collide with one when assigning short mangled names.
 *
 * Returns `false` if no actual Three.js JS files could be found (in which case
 * callers skip mangling rather than risking mangling a Three.js internal).
 */
function collectExternalSymbols(rootDir, tsLibDir, outSet) {
  collectRuntimeBuiltinNames(outSet);

  // 1. TypeScript built-in lib.*.d.ts (ES2022, DOM, WebGL, WebGL2, WebGPU, WebXR, CSS, ...)
  if (fs.existsSync(tsLibDir)) {
    for (const name of fs.readdirSync(tsLibDir)) {
      if (name.startsWith('lib.') && name.endsWith('.d.ts')) {
        collectIdentifiersFromText(
            fs.readFileSync(path.join(tsLibDir, name), 'utf8'), outSet);
      }
    }
  }

  // 2. Three.js JS files (official builds, src fallback, examples/jsm, THREE_SRC_DIR)
  let foundThreeJs = false;
  const threePkgDir = path.join(rootDir, 'node_modules/three');
  const threeBuildFiles = [
    path.join(threePkgDir, 'build/three.module.js'),
    path.join(threePkgDir, 'build/three.core.js'),
    path.join(threePkgDir, 'build/three.webgpu.js'),
    path.join(threePkgDir, 'build/three.tsl.js'),
  ];
  let foundThreeBuild = false;
  for (const f of threeBuildFiles) {
    if (fs.existsSync(f)) {
      foundThreeBuild = true;
      foundThreeJs = true;
      collectIdentifiersFromText(fs.readFileSync(f, 'utf8'), outSet);
    }
  }
  const threeSrcFallbackDir = path.join(threePkgDir, 'src');
  if (!foundThreeBuild && fs.existsSync(threeSrcFallbackDir)) {
    const srcJs = listFiles(
        threeSrcFallbackDir, (n) => /\.(?:js|mjs|cjs)$/.test(n), {skipDist: false});
    if (srcJs.length > 0) {
      foundThreeJs = true;
      for (const f of srcJs) {
        collectIdentifiersFromText(fs.readFileSync(f, 'utf8'), outSet);
      }
    }
  }
  const threeJsmDir = path.join(threePkgDir, 'examples/jsm');
  if (fs.existsSync(threeJsmDir)) {
    const jsmFiles = listFiles(
        threeJsmDir, (n) => /\.(?:js|mjs|cjs)$/.test(n), {skipDist: false});
    if (jsmFiles.length > 0) {
      foundThreeJs = true;
      for (const f of jsmFiles) {
        collectIdentifiersFromText(fs.readFileSync(f, 'utf8'), outSet);
      }
    }
  }
  if (process.env.THREE_SRC_DIR) {
    const customThree = path.resolve(process.env.THREE_SRC_DIR);
    if (fs.existsSync(customThree)) {
      const customFiles = listFiles(
          customThree, (n) => /\.(?:js|mjs|cjs)$/.test(n), {skipDist: false});
      if (customFiles.length > 0) {
        foundThreeJs = true;
        for (const f of customFiles) {
          collectIdentifiersFromText(fs.readFileSync(f, 'utf8'), outSet);
        }
      }
    }
  }
  // `@types/three` supplements JS symbols, but never sets `foundThreeJs`.
  const typesThreeDir = path.join(rootDir, 'node_modules/@types/three');
  if (fs.existsSync(typesThreeDir)) {
    for (const f of listFiles(
        typesThreeDir, (n) => n.endsWith('.d.ts'), {skipDist: false})) {
      collectIdentifiersFromText(fs.readFileSync(f, 'utf8'), outSet);
    }
  }

  // 3. Auto-discovered third-party runtime packages + transitive dependencies
  //    (with `skipDist: false` so packages like `oidn-webgpu/dist/` are scanned).
  for (const pkgDir of discoverThirdPartyPackageDirs(rootDir)) {
    for (const f of listFiles(
        pkgDir, (n) => /\.(?:js|mjs|cjs|ts|d\.ts)$/.test(n), {skipDist: false})) {
      collectIdentifiersFromText(fs.readFileSync(f, 'utf8'), outSet);
    }
  }

  return foundThreeJs;
}

/**
 * Lazy generator yielding deterministic, collision-proof `$`-prefixed names:
 *   2-char: `$a`..`$Z` (52),
 *   3-char: `$aa`..`$Z9` (3,224),
 *   4-char: `$aaa`..`$Z99` (199,888).
 * Skips `$0`..`$9` / `$_` / `$$`.
 */
function* generateMangledNames() {
  for (const c1 of FIRST_SUFFIX_CHARS) {
    yield '$' + c1;
  }
  for (const c1 of FIRST_SUFFIX_CHARS) {
    for (const c2 of NEXT_SUFFIX_CHARS) {
      yield '$' + c1 + c2;
    }
  }
  for (const c1 of FIRST_SUFFIX_CHARS) {
    for (const c2 of NEXT_SUFFIX_CHARS) {
      for (const c3 of NEXT_SUFFIX_CHARS) {
        yield '$' + c1 + c2 + c3;
      }
    }
  }
}

function buildCollisionProofCache(sortedNames, reservedOut) {
  const gen = generateMangledNames();
  const mangleCache = Object.create(null);
  for (const orig of sortedNames) {
    let next = gen.next();
    while (!next.done && reservedOut.has(next.value)) {
      next = gen.next();
    }
    if (next.done) {
      throw new Error('Exhausted collision-proof mangled property namespace');
    }
    mangleCache[orig] = next.value;
    reservedOut.add(next.value);
  }
  return mangleCache;
}

function collectBindingIdentifiers(ts, nameNode, outSet) {
  if (!nameNode) return;
  if (ts.isIdentifier(nameNode)) {
    outSet.add(nameNode.text);
  } else if (ts.isObjectBindingPattern(nameNode) ||
             ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) {
      if (ts.isBindingElement(el)) {
        collectBindingIdentifiers(ts, el.name, outSet);
      }
    }
  }
}

/**
 * Analyzes `three-live/src`, `three-live.d.ts`, `examples/`, and `scripts/` and
 * returns a deterministic mangling plan, or `null` when `typescript` or actual
 * Three.js JS files cannot be resolved.
 */
function collectPrivateManglePlan(rootDir) {
  const startedAt = Date.now();
  let tsPath;
  let ts;
  try {
    tsPath = require.resolve('typescript', {paths: [rootDir, __dirname]});
    ts = require(tsPath);
  } catch (e) {
    return null;
  }

  const externalNames = new Set();
  const hasThreeSymbols = collectExternalSymbols(
      rootDir, path.dirname(tsPath), externalNames);
  if (!hasThreeSymbols) {
    return null;
  }

  const threeLiveSrcDir = path.join(rootDir, 'three-live', 'src');

  const srcFiles = listFiles(
      threeLiveSrcDir, (n) => n.endsWith('.ts') && !n.endsWith('.d.ts')).sort();

  const dtsFiles = [
    path.join(rootDir, 'three-live.d.ts'),
    ...listFiles(threeLiveSrcDir, (n) => n.endsWith('.d.ts')),
  ].filter((f) => fs.existsSync(f)).sort();

  const scriptFiles = listFiles(
      path.join(rootDir, 'scripts'),
      (n) => /\.(?:js|mjs|cjs|ts)$/.test(n) && n !== 'mangle-privates.js').sort();

  const exampleFiles = [
    ...listFiles(path.join(rootDir, 'examples'), (n) => /\.(?:html|js|ts|mjs)$/.test(n)),
    ...listFiles(path.join(rootDir, 'three-live', 'examples'), (n) => /\.(?:html|js|ts|mjs)$/.test(n)),
    ...listFiles(threeLiveSrcDir, (n) => n.endsWith('.html')),
  ].filter((f) => !isBuiltBundleCopy(f)).sort();

  const privateDecls = new Map(); // name -> Set<file>
  const nonPrivateDecls = new Set();
  const objectKeys = new Set();
  const srcPropAccesses = new Map(); // name -> Set<file>
  const nonThisAccesses = new Set();
  const srcStringLiterals = new Set();
  const templateDotTokens = new Set();
  const scriptPropAccesses = new Set();
  const scriptStringLiterals = new Set();
  const examplePropTokens = new Set();
  const allCodebaseIdents = new Set();
  const freq = new Map();

  function getPropNameText(nameNode) {
    if (!nameNode) return null;
    if (ts.isIdentifier(nameNode)) return nameNode.text;
    if (ts.isStringLiteral(nameNode) ||
        ts.isNoSubstitutionTemplateLiteral(nameNode)) {
      return nameNode.text;
    }
    return null;
  }

  function hasModifier(node, kind) {
    const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    return Boolean(mods && mods.some((m) => m.kind === kind));
  }

  function scanDotAndBracketRefs(text, outSet) {
    DOT_PROP_RE.lastIndex = 0;
    let m;
    while ((m = DOT_PROP_RE.exec(text)) !== null) outSet.add(m[1]);
    BRACKET_PROP_RE.lastIndex = 0;
    while ((m = BRACKET_PROP_RE.exec(text)) !== null) outSet.add(m[1]);
  }

  function scanTsFile(file, bucket) {
    const text = fs.readFileSync(file, 'utf8');
    if (bucket === 'src' || bucket === 'dts') {
      collectIdentifiersFromText(text, allCodebaseIdents);
    }
    const scriptKind =
        file.endsWith('.ts') || file.endsWith('.mts')
            ? ts.ScriptKind.TS
            : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(
        file, text, ts.ScriptTarget.Latest, true, scriptKind);

    const visit = (node) => {
      if (ts.isPropertyDeclaration(node) || ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)) {
        const parentIsObjLit =
            node.parent && ts.isObjectLiteralExpression(node.parent);
        const name = getPropNameText(node.name);
        if (name) {
          if (parentIsObjLit) {
            if (bucket === 'src') objectKeys.add(name);
            else if (bucket === 'script') scriptPropAccesses.add(name);
          } else if (bucket === 'src' || bucket === 'dts') {
            const hasPrivate = hasModifier(node, ts.SyntaxKind.PrivateKeyword);
            if (hasPrivate && bucket === 'src' && ts.isIdentifier(node.name)) {
              addToMapSet(privateDecls, name, file);
              freq.set(name, (freq.get(name) || 0) + 1);
            } else {
              nonPrivateDecls.add(name);
            }
          }
        }
      } else if (ts.isParameter(node) && node.parent &&
                 ts.isConstructorDeclaration(node.parent) &&
                 (bucket === 'src' || bucket === 'dts')) {
        const mods =
            ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
        if (mods && mods.length > 0) {
          const hasPrivate =
              mods.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword);
          const hasOtherVis = mods.some(
              (m) =>
                  m.kind === ts.SyntaxKind.PublicKeyword ||
                  m.kind === ts.SyntaxKind.ProtectedKeyword ||
                  m.kind === ts.SyntaxKind.ReadonlyKeyword);
          const name = getPropNameText(node.name);
          if (name) {
            if (hasPrivate && bucket === 'src' && ts.isIdentifier(node.name)) {
              addToMapSet(privateDecls, name, file);
              freq.set(name, (freq.get(name) || 0) + 1);
            } else if (hasOtherVis) {
              nonPrivateDecls.add(name);
            }
          }
        }
      } else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
                 (bucket === 'src' || bucket === 'dts') &&
                 hasModifier(node, ts.SyntaxKind.ExportKeyword) &&
                 node.name && ts.isIdentifier(node.name)) {
        nonPrivateDecls.add(node.name.text);
      } else if (ts.isVariableStatement(node) &&
                 (bucket === 'src' || bucket === 'dts') &&
                 hasModifier(node, ts.SyntaxKind.ExportKeyword)) {
        for (const decl of node.declarationList.declarations) {
          collectBindingIdentifiers(ts, decl.name, nonPrivateDecls);
        }
      } else if (ts.isExportSpecifier(node) &&
                 (bucket === 'src' || bucket === 'dts')) {
        if (node.name) nonPrivateDecls.add(node.name.text);
        if (node.propertyName) nonPrivateDecls.add(node.propertyName.text);
      } else if ((ts.isPropertySignature(node) || ts.isMethodSignature(node) ||
                  ts.isEnumMember(node)) &&
                 (bucket === 'src' || bucket === 'dts')) {
        const name = getPropNameText(node.name);
        if (name) nonPrivateDecls.add(name);
      } else if (ts.isPropertyAssignment(node)) {
        const name = getPropNameText(node.name);
        if (name) {
          if (bucket === 'src') objectKeys.add(name);
          else if (bucket === 'script') scriptPropAccesses.add(name);
        }
      } else if (ts.isShorthandPropertyAssignment(node)) {
        if (bucket === 'src') objectKeys.add(node.name.text);
        else if (bucket === 'script') scriptPropAccesses.add(node.name.text);
      } else if (ts.isBindingElement(node) && node.parent &&
                 ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName
            ? getPropNameText(node.propertyName)
            : getPropNameText(node.name);
        if (key) {
          if (bucket === 'src') objectKeys.add(key);
          else if (bucket === 'script') scriptPropAccesses.add(key);
        }
      } else if (ts.isPropertyAccessExpression(node)) {
        const name = node.name.text;
        if (bucket === 'src') {
          addToMapSet(srcPropAccesses, name, file);
          freq.set(name, (freq.get(name) || 0) + 1);
          if (node.expression.kind !== ts.SyntaxKind.ThisKeyword) {
            nonThisAccesses.add(name);
          }
        } else if (bucket === 'script') {
          scriptPropAccesses.add(name);
        }
      } else if (ts.isStringLiteral(node) ||
                 ts.isNoSubstitutionTemplateLiteral(node)) {
        const val = node.text;
        if (IDENT_RE.test(val)) {
          if (bucket === 'src') srcStringLiterals.add(val);
          else if (bucket === 'script') scriptStringLiterals.add(val);
        }
        if (bucket === 'src') {
          scanDotAndBracketRefs(val, templateDotTokens);
        } else if (bucket === 'script') {
          scanDotAndBracketRefs(val, scriptPropAccesses);
        }
      } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) ||
                 ts.isTemplateTail(node)) {
        if (bucket === 'src') {
          scanDotAndBracketRefs(node.text, templateDotTokens);
        } else if (bucket === 'script') {
          scanDotAndBracketRefs(node.text, scriptPropAccesses);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  for (const f of srcFiles) scanTsFile(f, 'src');
  for (const f of dtsFiles) scanTsFile(f, 'dts');
  for (const f of scriptFiles) scanTsFile(f, 'script');
  for (const f of exampleFiles) {
    scanDotAndBracketRefs(fs.readFileSync(f, 'utf8'), examplePropTokens);
  }

  const allowed = [];
  const excluded = Object.create(null);

  for (const [name, declFiles] of privateDecls.entries()) {
    const reasons = [];
    if (name.length <= 2) reasons.push('len<=2');
    if (name.startsWith('__')) reasons.push('dunder');
    if (/^is[A-Z]/.test(name)) reasons.push('threeFlag');
    if (ALWAYS_RESERVE.has(name)) reasons.push('alwaysReserve');
    if (nonPrivateDecls.has(name)) reasons.push('nonPrivate');
    if (objectKeys.has(name)) reasons.push('objectKey');
    if (externalNames.has(name)) reasons.push('externalLib');

    const accessFiles = srcPropAccesses.get(name);
    if (accessFiles) {
      for (const f of accessFiles) {
        if (!declFiles.has(f)) {
          reasons.push('crossFileSrc');
          break;
        }
      }
    }
    if (nonThisAccesses.has(name)) {
      reasons.push('nonThisAccess');
    }
    if (scriptPropAccesses.has(name)) reasons.push('scriptAccess');
    if (examplePropTokens.has(name)) reasons.push('exampleAccess');
    if (srcStringLiterals.has(name) || scriptStringLiterals.has(name) ||
        templateDotTokens.has(name)) {
      reasons.push('stringLit');
    }

    if (reasons.length === 0) {
      allowed.push(name);
    } else {
      excluded[name] = reasons;
    }
  }

  // Deterministic frequency-descending sort so the hottest private members
  // receive 2-character `$a`..`$Z` names (maximizing both raw and gzip wins).
  allowed.sort((a, b) => {
    const df = (freq.get(b) || 0) - (freq.get(a) || 0);
    if (df !== 0) return df;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  const reservedOut = new Set(externalNames);
  for (const id of allCodebaseIdents) reservedOut.add(id);
  const mangleCache = buildCollisionProofCache(allowed, reservedOut);

  const escaped = allowed.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const manglePropsSource =
      escaped.length > 0 ? `^(?:${escaped.join('|')})$` : '^(?!)$';

  return {
    names: allowed,
    mangleProps: new RegExp(manglePropsSource),
    manglePropsSource,
    reserveProps: /^__/,
    mangleCache,
    reservedExternal: externalNames,
    excluded,
    stats: {
      totalCandidates: privateDecls.size,
      allowed: allowed.length,
      excluded: privateDecls.size - allowed.length,
      elapsedMs: Date.now() - startedAt,
    },
  };
}

/**
 * Writes `plan.mangleCache` atomically to a PID-scoped JSON file for the
 * `esbuild` CLI fallback (`--mangle-cache=...`) and schedules cleanup on
 * process exit. Returns the file path or `null` on failure.
 */
function writeMangleCacheFile(rootDir, plan) {
  let tmpPath = null;
  try {
    const json = JSON.stringify(plan.mangleCache);
    const hash = crypto.createHash('sha1').update(json).digest('hex').slice(0, 10);
    const preferredDir = path.join(rootDir, 'node_modules/.cache/three-live');
    let outDir = preferredDir;
    try {
      fs.mkdirSync(outDir, {recursive: true});
    } catch (e) {
      outDir = path.join(os.tmpdir(), 'three-live-mangle-cache');
      fs.mkdirSync(outDir, {recursive: true});
    }
    const cachePath = path.join(outDir, `mangle-cache.${hash}.${process.pid}.json`);
    tmpPath = `${cachePath}.tmp`;
    fs.writeFileSync(tmpPath, json);
    fs.renameSync(tmpPath, cachePath);
    tmpPath = null;
    process.once('exit', () => {
      try { fs.unlinkSync(cachePath); } catch (e) {}
    });
    return cachePath;
  } catch (e) {
    if (tmpPath) {
      try { fs.unlinkSync(tmpPath); } catch (e2) {}
    }
    return null;
  }
}

module.exports = {
  ALWAYS_RESERVE,
  collectPrivateManglePlan,
  hasThreeJsFiles,
  writeMangleCacheFile,
};
