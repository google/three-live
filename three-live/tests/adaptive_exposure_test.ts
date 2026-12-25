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
  ADAPTIVE_EXPOSURE_DEFAULT_MAX,
  ADAPTIVE_EXPOSURE_DEFAULT_MIN,
  ADAPTIVE_EXPOSURE_DEFAULT_SPEED,
  AdaptiveExposureController,
  computeAnalyticTargetExposure,
  computeTargetExposure,
  computeTrimmedMeanLogLuminance,
  parseExposureValue,
} from '../src/adaptive-exposure';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) passed++;
  else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

function approx(a: number, b: number, eps = 1e-3): boolean {
  return Math.abs(a - b) <= eps;
}

console.log('=== Testing PR 1b: Adaptive Exposure (Eye Adaptation) ===');

// 1. parseExposureValue
assert(parseExposureValue('auto') === 'auto', 'parseExposureValue("auto")');
assert(parseExposureValue(' AUTO ') === 'auto', 'parseExposureValue(" AUTO ")');
assert(parseExposureValue('1.5') === 1.5, 'parseExposureValue("1.5")');
assert(parseExposureValue(0.8) === 0.8, 'parseExposureValue(0.8)');
assert(parseExposureValue(-2) === 0, 'negative exposure clamps to 0');
assert(parseExposureValue('invalid', 1.0) === 1.0, 'invalid exposure -> fallback');

// 2. Trimmed mean log luminance ignores transparent pixels & 5% outliers
const pixels = new Uint8Array(100 * 4);
for (let i = 0; i < 100; i++) {
  if (i < 3) {
    // 3% blinding sun glint outliers
    pixels[i * 4] = 255;
    pixels[i * 4 + 1] = 255;
    pixels[i * 4 + 2] = 255;
    pixels[i * 4 + 3] = 255;
  } else if (i < 6) {
    // 3% pure black outliers
    pixels[i * 4] = 0;
    pixels[i * 4 + 1] = 0;
    pixels[i * 4 + 2] = 0;
    pixels[i * 4 + 3] = 255;
  } else {
    // Mid-grey sRGB (~118 -> ~0.18 linear)
    pixels[i * 4] = 118;
    pixels[i * 4 + 1] = 118;
    pixels[i * 4 + 2] = 118;
    pixels[i * 4 + 3] = 255;
  }
}
const lum = computeTrimmedMeanLogLuminance(pixels, false)!;
assert(lum > 0.16 && lum < 0.21, `trimmed mean log-lum near 0.18 (got ${lum.toFixed(4)})`);

// Transparent-only buffer returns null
const emptyPixels = new Uint8Array(16 * 4);
assert(computeTrimmedMeanLogLuminance(emptyPixels, false) === null, 'transparent buffer -> null');

// 3. Target exposure clamping
assert(
  approx(computeTargetExposure(0.18, 0.35, 2.5), 1.0, 1e-2),
  'middle-grey key luminance maps to exposure 1.0',
);
assert(
  approx(computeTargetExposure(0.001, 0.35, 2.5), 2.5),
  'very dark scene clamps at exposureMax',
);
assert(
  approx(computeTargetExposure(10.0, 0.35, 2.5), 0.35),
  'very bright scene clamps at exposureMin',
);

// 4. Analytic exposure lifts indoors and at dusk
const noonOut = computeAnalyticTargetExposure(1.0, 1.0, 0.35, 2.5);
const indoor = computeAnalyticTargetExposure(1.0, 0.2, 0.35, 2.5);
const duskOut = computeAnalyticTargetExposure(0.25, 1.0, 0.35, 2.5);
assert(indoor > noonOut, 'indoor skyVisibility lifts target exposure');
assert(duskOut > noonOut, 'dusk ambientIntensity lifts target exposure');

// 5. Asymmetric bright/dark adaptation speed & idle-halt settle
const ctrlDark = new AdaptiveExposureController({
  min: ADAPTIVE_EXPOSURE_DEFAULT_MIN,
  max: ADAPTIVE_EXPOSURE_DEFAULT_MAX,
  speed: ADAPTIVE_EXPOSURE_DEFAULT_SPEED,
});
ctrlDark.setMode('auto');
ctrlDark.updateFromLuminance(0.05); // target = 2.5 (dark adaptation: +1.5)
const darkStep = ctrlDark.step(0.1);

const ctrlBright = new AdaptiveExposureController({
  min: ADAPTIVE_EXPOSURE_DEFAULT_MIN,
  max: ADAPTIVE_EXPOSURE_DEFAULT_MAX,
  speed: ADAPTIVE_EXPOSURE_DEFAULT_SPEED,
});
ctrlBright.setMode('auto');
ctrlBright.updateFromLuminance(1.0); // target = 0.35 (bright adaptation)
const brightStep = ctrlBright.step(0.1);

const darkFrac = (darkStep.exposure - 1.0) / (ctrlDark.targetExposure - 1.0);
const brightFrac = (1.0 - brightStep.exposure) / (1.0 - ctrlBright.targetExposure);
assert(
  brightFrac > darkFrac * 1.5,
  `bright adaptation (${brightFrac.toFixed(3)}) runs faster than dark adaptation (${darkFrac.toFixed(3)})`,
);

// Step until settled -> halts cleanly
for (let i = 0; i < 60; i++) ctrlBright.step(0.1);
assert(ctrlBright.settled, 'controller settles to idle halt');
assert(
  approx(ctrlBright.currentExposure, ctrlBright.targetExposure, 1e-4),
  'settled exposure equals target',
);

// Switching back to fixed numeric exposure disables auto
ctrlBright.setMode(1.25);
assert(!ctrlBright.enabled && ctrlBright.currentExposure === 1.25, 'fixed mode disables auto');

// Float32Array HDR linear readback (isFloat=true) preserves HDR luminance > 1.0
const hdr = new Float32Array(16 * 4);
for (let i = 0; i < 16; i++) {
  hdr[i * 4] = 2.0;
  hdr[i * 4 + 1] = 2.0;
  hdr[i * 4 + 2] = 2.0;
  hdr[i * 4 + 3] = 1.0;
}
const hdrLum = computeTrimmedMeanLogLuminance(hdr, true)!;
assert(approx(hdrLum, 2.0, 1e-3), `HDR Float32Array luminance stays 2.0 (got ${hdrLum.toFixed(4)})`);

console.log(`Adaptive Exposure tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
