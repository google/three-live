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

import {ctx, rt, showToast, write} from './state.ts';

/** Living room from google/xrblocks (Apache-2.0), 5 MB, fetched only when switched on. */
const ROOM_GLB_URL =
  'https://cdn.jsdelivr.net/gh/xrblocks/assets@5582bd1b2d1a4e19f7ee7093b63a5ee328e974ac/simulator/scenes/XREmulatorsceneV5_livingRoom.glb';

/** Where things stand in that room, in meters, with its floor at y = 0. */
export const ROOM = {
  table: {x: 1.66, y: 0.48, z: -1.29, width: 0.9},
  middle: {x: 1.77, z: -0.17},
  maxWidth: 4.8,
  maxHeight: 2.6,
  center: [1.77, 1.2, -0.17],
  /** Beyond these distances from the center, a surface belongs to a wall. */
  wallX: 2,
  wallZ: 2.8,
  /** Removed to make space for things too big for the coffee table. */
  cleared: ['coffee table', 'Dont leave me side table.009', 'Plane.020', 'Retopo_Cube.077', 'Couch_bake2', 'Retopo_Star.002', 'Skybox_bake'],
};

function loadRoomGlb() {
  if (!ctx.roomGlbPromise) {
    ctx.roomGlbPromise = fetch(ROOM_GLB_URL)
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.arrayBuffer();
      })
      .catch((err) => {
        ctx.roomGlbPromise = null;
        throw err;
      });
  }
  return ctx.roomGlbPromise;
}

/**
 * Opens up the loaded room so it can be seen from any angle: walls and ceiling show only from
 * inside, like a doll's house. `clear` also removes the furniture and the view outside.
 */
function openUpRoom(meshes, clear) {
  const key = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const hidden = clear ? ROOM.cleared.map(key) : [];
  const [cx, cy, cz] = ROOM.center;
  for (const {object3d: mesh} of meshes) {
    const name = key(mesh.name);
    if (hidden.includes(name)) mesh.visible = false;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.side = 0;
    if (!name.startsWith('roombake')) continue;
    // Drop triangles that face away from the middle of the room (the outside of the house).
    const pos = mesh.geometry.attributes.position;
    const index = mesh.geometry.index;
    const e = mesh.matrixWorld.elements;
    const px = mesh.parent ? mesh.parent.matrixWorld.elements : null;
    const at = (i) => {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      return [0, 1, 2].map((k) => e[k] * x + e[4 + k] * y + e[8 + k] * z + e[12 + k] - (px ? px[12 + k] : 0));
    };
    if (!index) continue;
    for (let t = 0; t + 2 < index.count; t += 3) {
      const a = at(index.getX(t));
      const b = at(index.getX(t + 1));
      const c = at(index.getX(t + 2));
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const facing = n[0] * (cx - a[0]) + n[1] * (cy - a[1]) + n[2] * (cz - a[2]);
      // Seen from outside, the edges of planks and beams would be left hanging in the air.
      const square = 0.7 * Math.hypot(n[0], n[1], n[2]);
      const byX = Math.abs(a[0] - cx) > ROOM.wallX && Math.abs(n[0]) >= square;
      const byZ = Math.abs(a[2] - cz) > ROOM.wallZ && Math.abs(n[2]) >= square;
      const longest = Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]));
      const isStrip = Math.hypot(...n) < 0.05 * longest;
      const isEdge = clear && Math.max(a[1], b[1], c[1]) > 0.15 && (isStrip || (!byX && !byZ));
      if (facing < 0 || isEdge) {
        index.setX(t + 1, index.getX(t));
        index.setX(t + 2, index.getX(t));
      }
    }
    index.needsUpdate = true;
  }
}

/**
 * How to fit a model with `bounds` in the room: on the coffee table when it fits there, otherwise on
 * the floor with the furniture cleared. `null` when it is bigger than the room.
 */
export function planRoom(bounds) {
  const {min, max} = bounds;
  const width = Math.max(max[0] - min[0], max[2] - min[2]);
  if (!(width <= ROOM.maxWidth) || max[1] - min[1] > ROOM.maxHeight) return null;
  const cx = (min[0] + max[0]) / 2;
  const cz = (min[2] + max[2]) / 2;
  if (width <= ROOM.table.width) {
    const t = ROOM.table;
    return {offset: [cx - t.x, min[1] - t.y, cz - t.z], clear: false};
  }
  return {offset: [cx - ROOM.middle.x, min[1], cz - ROOM.middle.z], clear: true};
}

export function clearRoomPreview() {
  ctx.roomPreviewSeq++;
  const viewer = rt.viewportElement()?.viewer;
  if (viewer && typeof viewer.setBackdropGLB === 'function') viewer.setBackdropGLB(null);
}

export async function applyRoomPreview() {
  const seq = ++ctx.roomPreviewSeq;
  const plan = planRoom(rt.viewportElement().viewer.bounds);
  if (!plan) {
    write('roomPreview', false);
    showToast('This is bigger than the room, so it does not fit at real size');
    return;
  }
  write('roomPreview', true);
  write('roomBusy', true);
  try {
    const glb = await loadRoomGlb();
    // Switched off, or another scene opened, while the room downloaded.
    if (seq !== ctx.roomPreviewSeq) return;
    const viewer = rt.viewportElement().viewer;
    viewer.setBackdropGLB(glb, plan.offset);
    const deadline = Date.now() + 20000;
    while (!(viewer.backdropMeshes || []).length && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (seq !== ctx.roomPreviewSeq) return;
    }
    openUpRoom(viewer.backdropMeshes || [], plan.clear);
    viewer.requestRender?.();
  } catch (err) {
    if (seq !== ctx.roomPreviewSeq) return;
    write('roomPreview', false);
    showToast('Could not load the room: ' + (err && err.message ? err.message : String(err)));
  } finally {
    if (seq === ctx.roomPreviewSeq) write('roomBusy', false);
  }
}
