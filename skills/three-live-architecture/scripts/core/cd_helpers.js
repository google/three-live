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

// Slim, project-agnostic architectural authoring helpers for three-live scenes.
// Pure ES5/ES6 compatible with both Node and Boa sandbox compilers.
//
// Use native THREE.Architecture primitives for everything already built in:
//   - Door orientation:  THREE.Architecture.resolveDoorOrientation(...)
//   - Pocket cavity:     THREE.Architecture.checkPocketCavity(...) (delegated below when loaded)
//   - Recessed coves:    THREE.Architecture.createCeilingGroup(...) / createRecessedCove(...)
//   - Stair rise/run:    THREE.Architecture.codeStairSpec(...)
//
// `checkPocketCavity` delegates to `THREE.Architecture.checkPocketCavity` inside a `three-live`
// compiler realm and keeps a pure-JS fallback for standalone Node scripts.

const CDHelpers = (() => {
  const DIRS = {
    '+x': [1, 0], '-x': [-1, 0], e: [1, 0], east: [1, 0], w: [-1, 0], west: [-1, 0],
    '+z': [0, 1], '-z': [0, -1], s: [0, 1], south: [0, 1], n: [0, -1], north: [0, -1],
  };

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function readXZ(v, label) {
    if (!Array.isArray(v) || (v.length !== 2 && v.length !== 3)) {
      throw new Error(`[CDHelpers] Invalid XZ vector for ${label}: ${JSON.stringify(v)}`);
    }
    const x = v[0];
    const z = v.length === 3 ? v[2] : v[1];
    if (!isNum(x) || !isNum(z)) {
      throw new Error(`[CDHelpers] Non-finite XZ vector for ${label}: ${JSON.stringify(v)}`);
    }
    return [x, z];
  }

  function normDir2(d, label) {
    let v;
    if (typeof d === 'string') {
      const k = d.trim().toLowerCase();
      v = Object.prototype.hasOwnProperty.call(DIRS, k) ? DIRS[k] : undefined;
      if (!v) throw new Error(`[CDHelpers] Invalid direction for ${label}: ${JSON.stringify(d)}`);
    } else {
      v = readXZ(d, label);
    }
    const len = Math.hypot(v[0], v[1]);
    if (!isNum(len) || len < 1e-6) throw new Error(`[CDHelpers] Zero-length direction for ${label}`);
    return [v[0] / len, v[1] / len];
  }

  /**
   * Assert a dimension chain closes to `expectedMeters` within `tolMeters` (default 6.4 mm / 1/4").
   * Returns `{ sum, err, offsets }` where `offsets[0] === 0`.
   */
  function assertClosedChain(name, segments, expectedMeters, tolMeters) {
    const tol = tolMeters === undefined ? 0.0064 : tolMeters;
    if (!isNum(tol) || tol < 0) {
      throw new Error(`[CDHelpers] Chain '${name}' tolMeters must be a non-negative finite number`);
    }
    if (!Array.isArray(segments) || !isNum(expectedMeters)) {
      throw new Error(`[CDHelpers] Chain '${name}' requires a segment array and finite expectedMeters`);
    }
    let sum = 0;
    const offsets = [0];
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const m = typeof s === 'number' ? s : (s && typeof s === 'object' ? s.m : NaN);
      if (!isNum(m) || m < 0) {
        throw new Error(`[CDHelpers] Chain '${name}' segment ${i} invalid: ${JSON.stringify(s)}`);
      }
      sum += m;
      offsets.push(sum);
    }
    const err = sum - expectedMeters;
    if (Math.abs(err) > tol) {
      throw new Error(
        `[CDHelpers] Dimension chain '${name}' failed to close: sum=${sum.toFixed(4)}m ` +
        `expected=${expectedMeters.toFixed(4)}m diff=${(err * 1000).toFixed(1)}mm > ${(tol * 1000).toFixed(1)}mm`
      );
    }
    return { sum, err, offsets };
  }

  /**
   * Validate that a pocket door has enough solid host-wall length, thickness, and clearance
   * from adjacent openings on the chosen world-space `slideToward` side.
   * Accepts 2D `[x, z]` or 3D `[x, y, z]` `wallStart`/`wallEnd` (matching `resolveDoorOrientation`).
   */
  function checkPocketCavity(opts) {
    if (
      typeof THREE !== 'undefined' &&
      THREE &&
      THREE.Architecture &&
      typeof THREE.Architecture.checkPocketCavity === 'function'
    ) {
      return THREE.Architecture.checkPocketCavity(opts);
    }
    if (!opts || typeof opts !== 'object') {
      throw new Error('[CDHelpers] checkPocketCavity requires an options object');
    }
    const label = typeof opts.name === 'string' && opts.name.trim() ? opts.name.trim() : 'pocket_door';
    const ws = readXZ(opts.wallStart, `${label}.wallStart`);
    const we = readXZ(opts.wallEnd, `${label}.wallEnd`);
    const dx = we[0] - ws[0];
    const dz = we[1] - ws[1];
    const wallLen = Math.hypot(dx, dz);
    if (!isNum(wallLen) || wallLen < 1e-6) throw new Error(`[CDHelpers] Pocket door '${label}': zero-length wall`);
    const tx = dx / wallLen;
    const tz = dz / wallLen;
    const want = normDir2(opts.slideToward, `${label}.slideToward`);
    const dot = want[0] * tx + want[1] * tz;
    if (!isNum(dot) || Math.abs(dot) < 0.9) {
      throw new Error(`[CDHelpers] Pocket door '${label}': slideToward not aligned with wall (dot=${dot.toFixed(2)})`);
    }
    const o0 = opts.openingDistFromStart;
    const ow = opts.openingWidth;
    if (!isNum(o0) || !isNum(ow) || ow <= 0 || o0 < -1e-6 || o0 + ow > wallLen + 1e-6) {
      throw new Error(`[CDHelpers] Pocket door '${label}': opening [${o0}, ${Number(o0) + Number(ow)}] outside wall [0, ${wallLen.toFixed(3)}]`);
    }
    const frac = opts.pocketFraction === undefined ? 0.98 : opts.pocketFraction;
    if (!isNum(frac) || frac <= 0) {
      throw new Error(`[CDHelpers] Pocket door '${label}': invalid pocketFraction ${opts.pocketFraction}`);
    }
    const need = ow * frac;
    const o1 = o0 + ow;
    const p0 = dot > 0 ? o1 : o0 - need;
    const p1 = dot > 0 ? o1 + need : o0;
    const avail = Math.max(0, dot > 0 ? wallLen - o1 : o0) || 0;
    const issues = [];
    if (avail + 0.01 < need) {
      issues.push(`needs ${(need * 1000).toFixed(0)}mm of solid wall, only ${(avail * 1000).toFixed(0)}mm available`);
    }
    if (opts.otherOpenings !== undefined) {
      if (!Array.isArray(opts.otherOpenings)) {
        throw new Error(`[CDHelpers] Pocket door '${label}': otherOpenings must be an array`);
      }
      for (let i = 0; i < opts.otherOpenings.length; i++) {
        const other = opts.otherOpenings[i];
        const a0 = other && typeof other === 'object' ? other.start : NaN;
        const aw = other && typeof other === 'object' ? other.width : NaN;
        if (!isNum(a0) || !isNum(aw) || aw <= 0) {
          throw new Error(`[CDHelpers] Pocket door '${label}': invalid otherOpenings[${i}]`);
        }
        const a1 = a0 + aw;
        if (Math.min(p1, a1) - Math.max(p0, a0) > 0.005) {
          issues.push(`pocket [${p0.toFixed(2)}..${p1.toFixed(2)}] overlaps '${other.name || i}' [${a0.toFixed(2)}..${a1.toFixed(2)}]`);
        }
      }
    }
    const minThk = opts.minWallThickness === undefined ? 0.105 : opts.minWallThickness;
    if (!isNum(minThk) || minThk < 0) {
      throw new Error(`[CDHelpers] Pocket door '${label}': invalid minWallThickness ${opts.minWallThickness}`);
    }
    if (opts.wallThickness !== undefined) {
      if (!isNum(opts.wallThickness) || opts.wallThickness <= 0) {
        throw new Error(`[CDHelpers] Pocket door '${label}': invalid wallThickness ${opts.wallThickness}`);
      }
      if (opts.wallThickness < minThk) {
        issues.push(`wallThickness ${(opts.wallThickness * 1000).toFixed(0)}mm < ${(minThk * 1000).toFixed(0)}mm minimum`);
      }
    }
    if (issues.length && opts.strict !== false) {
      throw new Error(`[CDHelpers] Pocket door '${label}' cavity error: ${issues.join('; ')}`);
    }
    return { ok: issues.length === 0, slideSide: dot > 0 ? 'right' : 'left', availM: avail, needM: need, issues };
  }

  /**
   * Return `{ yBot, yTop, height }` overlapping floor and ceiling by `embedM` (default 3 mm)
   * to prevent hairline air gaps at perpendicular joins.
   */
  function seatWallVertically(name, floorTopY, ceilingBotY, embedM) {
    const e = embedM === undefined ? 0.003 : embedM;
    if (!isNum(floorTopY) || !isNum(ceilingBotY) || !(ceilingBotY > floorTopY)) {
      throw new Error(`[CDHelpers] Wall '${name}': ceilingBotY (${ceilingBotY}) must exceed floorTopY (${floorTopY})`);
    }
    if (!isNum(e) || e < 0) {
      throw new Error(`[CDHelpers] Wall '${name}': embedM must be a non-negative finite number`);
    }
    return { yBot: floorTopY - e, yTop: ceilingBotY + e, height: (ceilingBotY - floorTopY) + 2 * e };
  }

  /**
   * Place only fixtures explicitly cited with `{ tag, sheetRef, pos: [x, y, z] }` from the RCP.
   */
  function placeVerifiedFixtures(fixtureList, placeFn) {
    if (!Array.isArray(fixtureList) || typeof placeFn !== 'function') {
      throw new Error('[CDHelpers] placeVerifiedFixtures expects (fixtureArray, placeFn)');
    }
    const placed = [];
    for (let i = 0; i < fixtureList.length; i++) {
      const fx = fixtureList[i];
      const okTag = fx && typeof fx.tag === 'string' && fx.tag.trim().length > 0;
      const okRef = fx && typeof fx.sheetRef === 'string' && fx.sheetRef.trim().length > 0;
      const okPos = fx && Array.isArray(fx.pos) && fx.pos.length === 3 && fx.pos.every(isNum);
      if (!okTag || !okRef || !okPos) {
        throw new Error(`[CDHelpers] Uncited fixture at index ${i}: requires { tag, sheetRef, pos:[x,y,z] }`);
      }
      placed.push(placeFn(fx, i));
    }
    return placed;
  }

  return { assertClosedChain, checkPocketCavity, seatWallVertically, placeVerifiedFixtures };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = CDHelpers;
}
