/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Cross-bundle registry hosts for `ThreeJsView` features that are
 * unreachable from the lean `three-live-viewer` bundle:
 * - Dynamic XR / plugin synthetic meshes (`syntheticMeshHost`)
 * - WebXR per-eye rendering, SH light probe & directional light estimate (`xrViewHost`)
 * - Desktop Side-by-Side stereo rendering & picking (`stereoViewHost`)
 * - Character follow camera (`followHost`)
 * - Script-driven incremental mesh transforms (`updateMeshTransforms`)
 *
 * Intentionally imports ZERO modules from `'three'` so opt-in XR / sim /
 * spatial bundles stay tiny and reuse the viewer's own `THREE` constructors.
 */

import {
  mat4Create,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
} from './math';
import {
  getRegisteredPlugins,
  getSharedRegistry,
  type FollowCameraHost,
  type StereoViewHost,
  type SyntheticMeshHost,
  type XRViewHost,
} from './plugin';

const DEFAULT_PHI = (75 * Math.PI) / 180;

// ---- 1. Synthetic Mesh Host ----

interface SyntheticMeshRecord {
  // tslint:disable-next-line:no-any
  obj: any;
  // tslint:disable-next-line:no-any
  geo: any;
  // tslint:disable-next-line:no-any
  mat: any;
  // tslint:disable-next-line:no-any
  tex: any | null;
  isInstanced: boolean;
  isUnlit: boolean;
  capacity: number;
  lastPositions: ArrayLike<number> | null;
  lastIndices: ArrayLike<number> | null;
  lastTranslations: ArrayLike<number> | null;
  lastCanvas: HTMLCanvasElement | null;
}

interface SyntheticViewerState {
  map: Map<object, SyntheticMeshRecord>;
  // tslint:disable-next-line:no-any
  localRoot: any | null;
  // tslint:disable-next-line:no-any
  worldRoot: any | null;
}

const synthStates = /*#__PURE__*/ new WeakMap<object, SyntheticViewerState>();

function getSynthState(viewer: object): SyntheticViewerState {
  let st = synthStates.get(viewer);
  if (!st) {
    st = {map: new Map(), localRoot: null, worldRoot: null};
    synthStates.set(viewer, st);
  }
  return st;
}

function disposeSyntheticRecord(rec: SyntheticMeshRecord): void {
  rec.obj.parent?.remove(rec.obj);
  rec.geo.dispose();
  rec.mat.dispose();
  rec.tex?.dispose();
}

const syntheticMeshHostImpl: SyntheticMeshHost = {
  sync(viewer, entry, seen, eyePos, T) {
    const prim = entry?.primitives?.[0];
    if (!prim?.positions) return;
    seen.add(entry);

    const st = getSynthState(viewer);
    const hasVerts =
      prim.positions.length > 0 &&
      (!prim.indices || prim.indices.length > 0);
    if (entry.visible === false || !hasVerts) {
      const existingRec = st.map.get(entry);
      if (existingRec) existingRec.obj.visible = false;
      return;
    }

    if (!st.localRoot && viewer.modelRoot) {
      st.localRoot = new T.Group();
      st.localRoot.name = '__three_live_synthetic_local__';
      viewer.modelRoot.add(st.localRoot);
    } else if (st.localRoot && viewer.modelRoot && st.localRoot.parent !== viewer.modelRoot) {
      viewer.modelRoot.add(st.localRoot);
    }
    if (!st.worldRoot && viewer.scene) {
      st.worldRoot = new T.Group();
      st.worldRoot.name = '__three_live_world_space__';
      viewer.scene.add(st.worldRoot);
    }

    const translations = prim.translations as Float32Array | undefined;
    const instCount =
      translations && typeof prim.instanceCount === 'number'
        ? Math.max(0, Math.min(prim.instanceCount, Math.floor(translations.length / 3)))
        : 0;
    const wantInstanced = Boolean(translations && instCount > 0);
    const wantUnlit = Boolean(prim.unlit && T.MeshBasicMaterial);
    const wantAlwaysOnTop = Boolean(prim.alwaysOnTop);

    let rec = st.map.get(entry);
    if (
      rec &&
      (rec.isInstanced !== wantInstanced ||
        rec.isUnlit !== wantUnlit ||
        (wantInstanced && instCount > rec.capacity))
    ) {
      disposeSyntheticRecord(rec);
      st.map.delete(entry);
      rec = undefined;
    }

    if (!rec) {
      const geo = new T.BufferGeometry();
      const mat = wantUnlit
        ? new T.MeshBasicMaterial({
            color: 0xffffff,
            fog: false,
            side: prim.doubleSided === true ? T.DoubleSide : T.FrontSide,
          })
        : new T.MeshStandardMaterial({
            color: 0xffffff,
            metalness: prim.metallic ?? 0,
            roughness: prim.roughness ?? 0.6,
            side: prim.doubleSided === true ? T.DoubleSide : T.FrontSide,
          });
      if (wantAlwaysOnTop) {
        mat.depthTest = false;
        mat.depthWrite = false;
      }
      const capacity = wantInstanced ? Math.max(instCount, 1) : 0;
      const obj = wantInstanced
        ? new T.InstancedMesh(geo, mat, capacity)
        : new T.Mesh(geo, mat);
      obj.name = entry.name || 'synthetic_mesh';
      obj.matrixAutoUpdate = false;
      obj.frustumCulled = false;
      if (wantUnlit || wantAlwaysOnTop) obj.userData.__tlNoAO = true;
      if (wantAlwaysOnTop) obj.renderOrder = 999;
      rec = {
        obj,
        geo,
        mat,
        tex: null,
        isInstanced: wantInstanced,
        isUnlit: wantUnlit,
        capacity,
        lastPositions: null,
        lastIndices: null,
        lastTranslations: null,
        lastCanvas: null,
      };
      st.map.set(entry, rec);
    }

    const wantWorld =
      entry.worldSpace === true || entry.name === '__xr_reticle__';
    const targetParent = wantWorld ? st.worldRoot : st.localRoot;
    if (targetParent && rec.obj.parent !== targetParent) {
      targetParent.add(rec.obj);
    }

    const dirty = Boolean(prim._threeDirty);
    const geoChanged =
      dirty ||
      rec.lastPositions !== prim.positions ||
      rec.lastIndices !== prim.indices;
    if (dirty || rec.lastPositions !== prim.positions) {
      const setAttr = (name: string, src: ArrayLike<number>, itemSize: number) => {
        const arr = src instanceof Float32Array ? src : new Float32Array(src);
        const existing = rec!.geo.getAttribute(name);
        if (existing && existing.array === arr) {
          existing.needsUpdate = true;
        } else {
          rec!.geo.setAttribute(name, new T.BufferAttribute(arr, itemSize));
        }
      };
      setAttr('position', prim.positions, 3);
      if (prim.normals) setAttr('normal', prim.normals, 3);
      if (prim.uvs) setAttr('uv', prim.uvs, 2);
      rec.lastPositions = prim.positions;
    }

    if (dirty || rec.lastIndices !== prim.indices) {
      if (prim.indices) {
        const idxArr =
          prim.indices instanceof Uint16Array ||
          prim.indices instanceof Uint32Array
            ? prim.indices
            : new Uint32Array(prim.indices);
        rec.geo.setIndex(new T.BufferAttribute(idxArr, 1));
      } else {
        rec.geo.setIndex(null);
      }
      rec.lastIndices = prim.indices;
    }

    if (!prim.normals && (geoChanged || !rec.geo.getAttribute('normal'))) {
      rec.geo.computeVertexNormals();
    }

    if (wantInstanced && translations) {
      const inst = rec.obj;
      inst.count = instCount;
      if (dirty || rec.lastTranslations !== translations) {
        const arr = inst.instanceMatrix.array as Float32Array;
        for (let i = 0; i < instCount; i++) {
          const b = i * 16;
          const t = i * 3;
          arr[b] = 1; arr[b + 1] = 0; arr[b + 2] = 0; arr[b + 3] = 0;
          arr[b + 4] = 0; arr[b + 5] = 1; arr[b + 6] = 0; arr[b + 7] = 0;
          arr[b + 8] = 0; arr[b + 9] = 0; arr[b + 10] = 1; arr[b + 11] = 0;
          arr[b + 12] = translations[t];
          arr[b + 13] = translations[t + 1];
          arr[b + 14] = translations[t + 2];
          arr[b + 15] = 1;
        }
        inst.instanceMatrix.needsUpdate = true;
        rec.lastTranslations = translations;
      }
    }
    prim._threeDirty = false;

    const bc = prim.baseColor;
    const ef = prim.emissiveFactor;
    if (Array.isArray(bc) && bc.length >= 3) {
      if (rec.isUnlit && Array.isArray(ef) && ef.length >= 3) {
        rec.mat.color.setRGB(
          Math.min(1, Math.max(bc[0], ef[0])),
          Math.min(1, Math.max(bc[1], ef[1])),
          Math.min(1, Math.max(bc[2], ef[2])),
        );
      } else {
        rec.mat.color.setRGB(bc[0], bc[1], bc[2]);
      }
      const alpha = bc.length >= 4 ? bc[3] : 1;
      rec.mat.opacity = alpha;
      const isBlend = prim.alphaMode === 'BLEND' || alpha < 0.999;
      if (rec.mat.transparent !== isBlend) {
        rec.mat.transparent = isBlend;
        rec.mat.depthWrite = wantAlwaysOnTop ? false : prim.alphaMode !== 'BLEND';
        rec.mat.needsUpdate = true;
      }
    }
    if (!rec.isUnlit) {
      if (Array.isArray(ef) && ef.length >= 3) {
        rec.mat.emissive.setRGB(ef[0], ef[1], ef[2]);
      }
      rec.mat.metalness = prim.metallic ?? 0;
      rec.mat.roughness = prim.roughness ?? 0.6;
    }
    if (rec.mat.depthTest !== !wantAlwaysOnTop) {
      rec.mat.depthTest = !wantAlwaysOnTop;
      if (wantAlwaysOnTop) rec.mat.depthWrite = false;
      rec.mat.needsUpdate = true;
    }
    rec.obj.renderOrder = wantAlwaysOnTop ? 999 : 0;

    const spatialCanvas = entry.spatialCanvas as HTMLCanvasElement | undefined;
    if (spatialCanvas) {
      if (rec.lastCanvas !== spatialCanvas) {
        rec.tex?.dispose();
        rec.tex = new T.CanvasTexture(spatialCanvas);
        rec.tex.colorSpace = T.SRGBColorSpace;
        rec.tex.minFilter = T.LinearFilter;
        rec.tex.magFilter = T.LinearFilter;
        rec.mat.map = rec.tex;
        if (!rec.isUnlit) rec.mat.emissiveMap = rec.tex;
        rec.mat.needsUpdate = true;
        rec.lastCanvas = spatialCanvas;
      }
      if (!rec.isUnlit) {
        rec.mat.emissive.setRGB(
          Math.max(ef?.[0] ?? 0, 0.45),
          Math.max(ef?.[1] ?? 0, 0.45),
          Math.max(ef?.[2] ?? 0, 0.45),
        );
      }
      if (entry.spatialCanvasDirty && rec.tex) {
        rec.tex.needsUpdate = true;
        entry.spatialCanvasDirty = false;
      }
    }

    const matSrc =
      wantWorld &&
      entry.worldMatrix instanceof Float32Array &&
      entry.worldMatrix.length === 16
        ? entry.worldMatrix
        : entry.transform;
    if (matSrc instanceof Float32Array && matSrc.length === 16) {
      rec.obj.matrix.fromArray(matSrc);
    } else {
      rec.obj.matrix.identity();
    }
    rec.obj.matrixWorldNeedsUpdate = true;

    let vis = entry.visible !== false;
    if (vis && viewer.cutawayEnabled) {
      const worldMat = wantWorld
        ? matSrc
        : mat4Multiply(
            viewer.tmpMat4C.elements,
            viewer.modelRootMatrix,
            entry.transform ?? viewer.modelRootMatrix,
          );
      if (
        worldMat &&
        T.isMeshCutAway?.(entry, worldMat, eyePos[0], eyePos[1], eyePos[2])
      ) {
        vis = false;
      }
    }
    rec.obj.visible = vis;
  },

  prune(viewer, seen) {
    const st = synthStates.get(viewer);
    if (!st || st.map.size === 0) return false;
    let changed = false;
    for (const [entry, rec] of st.map.entries()) {
      if (!seen || !seen.has(entry)) {
        disposeSyntheticRecord(rec);
        st.map.delete(entry);
        changed = true;
      }
    }
    return changed;
  },

  clear(viewer) {
    const st = synthStates.get(viewer);
    if (!st) return;
    for (const rec of st.map.values()) {
      disposeSyntheticRecord(rec);
    }
    st.map.clear();
  },

  getObject(viewer, entry) {
    return synthStates.get(viewer)?.map.get(entry)?.obj;
  },
};

export function installSyntheticMeshHost(): void {
  const reg = getSharedRegistry();
  if (!reg.syntheticMeshHost) {
    reg.syntheticMeshHost = syntheticMeshHostImpl;
  }
}

// ---- 2. WebXR View Host ----

interface XRViewerState {
  // tslint:disable-next-line:no-any
  xrCamera: any | null;
  // tslint:disable-next-line:no-any
  xrEstimateDirLight: any | null;
  // tslint:disable-next-line:no-any
  xrLightProbe: any | null;
  // tslint:disable-next-line:no-any
  target: any | null;
}

const xrViewerStates = /*#__PURE__*/ new WeakMap<object, XRViewerState>();

/**
 * Render target wrapping the WebXR layer's framebuffer (`viewer.xrLayer`).
 * Binding that framebuffer by hand is not enough: Three.js rebinds the canvas
 * whenever it resets state, bakes shadows, or tone maps.
 */
// tslint:disable-next-line:no-any
function acquireXRTarget(viewer: any, T: any): any {
  const layer = viewer.xrLayer;
  const r = viewer.renderer;
  const RT = T.WebGLRenderTarget;
  if (!layer?.framebuffer || !RT || !r) return null;
  const w = layer.framebufferWidth;
  const h = layer.framebufferHeight;
  if (!(w > 0 && h > 0)) return null;
  const st = getXRState(viewer);
  if (st.target && (st.target.width !== w || st.target.height !== h)) {
    st.target.dispose?.();
    st.target = null;
  }
  if (!st.target) {
    st.target = new RT(w, h, {colorSpace: r.outputColorSpace, stencilBuffer: false});
    // Tone map and encode sRGB as if drawing to the screen.
    st.target.isXRRenderTarget = true;
    st.target._isOpaqueFramebuffer = true;
    st.target._hasExternalTextures = false;
  }
  return st.target;
}

function getXRState(viewer: object): XRViewerState {
  let st = xrViewerStates.get(viewer);
  if (!st) {
    st = {xrCamera: null, xrEstimateDirLight: null, xrLightProbe: null, target: null};
    xrViewerStates.set(viewer, st);
  }
  return st;
}

const xrViewHostImpl: XRViewHost = {
  renderXRView(
    viewer,
    xrView,
    placementMatrix,
    _isPlaced,
    viewport,
    isAR = true,
    viewIndex = 0,
  ) {
    if (viewer.onBeforeRenderXRView) {
      viewer.onBeforeRenderXRView(xrView);
    }
    const viewMatrix = xrView?.transform?.inverse?.matrix || viewer.viewMatrix;
    const projMatrix = xrView?.projectionMatrix || viewer.projMatrix;
    const pos = xrView?.transform?.position;
    const eyePos: [number, number, number] = pos
      ? [pos.x, pos.y, pos.z]
      : [0, 1.6, 0];
    if (placementMatrix && viewer.modelRootMatrix) {
      viewer.modelRootMatrix.set(placementMatrix);
    }
    viewer.render({
      viewMatrix,
      projMatrix,
      eyePos,
      viewport,
      eye: (xrView?.eye as 'left' | 'right' | 'none') || 'none',
      clear: viewIndex > 0 ? false : xrView?.eye !== 'right',
      isAR,
    });
  },

  setXRSessionActive(viewer, active) {
    const wasActive = viewer.xrSessionActive;
    viewer.xrSessionActive = Boolean(active);
    if (wasActive && !viewer.xrSessionActive) {
      viewer.updateTurntableMatrix?.();
      try {
        viewer.render();
      } catch {
        // Never throw when a post-session redraw fails (e.g. lost context).
      }
    }
  },

  stepXRUpdate(viewer, dtSec = 1 / 60) {
    viewer.stepXRAnimations?.(dtSec);
    for (const plugin of getRegisteredPlugins()) {
      plugin.onUpdate?.(viewer, dtSec);
    }
  },

  syncXRLights(viewer, T) {
    const lights = viewer.lights;
    const dirLight = Array.isArray(lights)
      ? lights.find(
          (l: {type?: string; worldSpace?: boolean}) =>
            l && l.type === 'directional' && l.worldSpace,
        )
      : null;
    const st = getXRState(viewer);
    if (dirLight && Array.isArray(dirLight.direction)) {
      if (!st.xrEstimateDirLight && viewer.scene) {
        st.xrEstimateDirLight = new T.DirectionalLight(0xffffff, 1.0);
        viewer.scene.add(st.xrEstimateDirLight);
      }
      const l = st.xrEstimateDirLight;
      if (!l) return;
      l.visible = true;
      l.position.set(
        dirLight.direction[0] ?? 0.5,
        dirLight.direction[1] ?? 1.0,
        dirLight.direction[2] ?? 0.8,
      );
      if (Array.isArray(dirLight.color)) {
        l.color.setRGB(
          dirLight.color[0] ?? 1,
          dirLight.color[1] ?? 1,
          dirLight.color[2] ?? 1,
        );
      }
      l.intensity = dirLight.intensity ?? 1.0;
    } else if (st.xrEstimateDirLight) {
      st.xrEstimateDirLight.visible = false;
    }
  },

  setEnvironmentSH(viewer, shCoeffs, T) {
    const st = getXRState(viewer);
    if (!shCoeffs || shCoeffs.length < 27) {
      if (st.xrLightProbe) st.xrLightProbe.visible = false;
      return;
    }
    if (!st.xrLightProbe) {
      // Use real `THREE.LightProbe` on `WebGPURenderer` (whose node light
      // dispatch keys on `LightProbe.prototype._lightNode`), falling back to a
      // duck-typed WebGL2 probe so `three-live-viewer` keeps `LightProbe`
      // tree-shaken out.
      const ProbeCtor = getSharedRegistry().webgpuLightProbeCtor;
      const probe = ProbeCtor ? new ProbeCtor() : new T.Light(0xffffff, 1.0);
      if (!ProbeCtor) {
        probe.isLightProbe = true;
        probe.type = 'LightProbe';
        probe.sh = {
          coefficients: Array.from({length: 9}, () => new T.Vector3()),
        };
      }
      probe.visible = false;
      st.xrLightProbe = probe;
      viewer.xrLightProbe = probe;
      viewer.scene?.add(probe);
    }
    const coeffs = st.xrLightProbe.sh.coefficients;
    for (let i = 0; i < 9; i++) {
      coeffs[i].set(
        Number(shCoeffs[i * 3]) || 0,
        Number(shCoeffs[i * 3 + 1]) || 0,
        Number(shCoeffs[i * 3 + 2]) || 0,
      );
    }
    st.xrLightProbe.intensity = 1.0;
    st.xrLightProbe.visible = true;
  },

  beginOverride(viewer, xrOverride, activeView, activeProj, vpX, vpY, vpW, vpH, T) {
    const st = getXRState(viewer);
    if (!st.xrCamera) {
      st.xrCamera = new T.PerspectiveCamera();
      st.xrCamera.matrixAutoUpdate = false;
    }
    const cam = st.xrCamera;
    cam.matrixWorldInverse.fromArray(activeView);
    cam.matrixWorld.copy(cam.matrixWorldInverse).invert();
    cam.matrix.copy(cam.matrixWorld);
    cam.projectionMatrix.fromArray(activeProj);
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();

    const prevAutoClear = viewer.renderer.autoClear;
    const prevBg = viewer.scene.background;
    const pr = viewer.renderer.getPixelRatio?.() || 1;

    const cssX = vpX / pr;
    const cssY = vpY / pr;
    const cssW = vpW / pr;
    const cssH = vpH / pr;
    const r = viewer.renderer;
    const target = acquireXRTarget(viewer, T);
    const usesOutputTarget = Boolean(target && r.setOutputRenderTarget && r.backend?.setXRTarget);
    if (target) {
      target.viewport.set(vpX, vpY, vpW, vpH);
      target.scissor.set(vpX, vpY, vpW, vpH);
      target.scissorTest = true;
      if (usesOutputTarget) {
        r.backend.setXRTarget(viewer.xrLayer.framebuffer);
        r.setOutputRenderTarget(target);
      } else {
        r.setRenderTargetFramebuffer?.(target, viewer.xrLayer.framebuffer);
      }
    } else {
      r.setViewport?.(cssX, cssY, cssW, cssH);
      r.setScissor?.(cssX, cssY, cssW, cssH);
      r.setScissorTest?.(true);
    }

    if (xrOverride.clear === false) {
      viewer.renderer.autoClear = false;
    } else if (xrOverride.isAR) {
      viewer.scene.background = null;
      viewer.renderer.setClearColor?.(viewer.tmpColor.setRGB(0, 0, 0), 0);
    }

    return {
      renderCam: cam,
      renderTarget: usesOutputTarget ? null : target,
      restore() {
        if (usesOutputTarget) {
          r.setOutputRenderTarget(null);
          r.backend.setXRTarget(null);
        } else if (target) {
          r.setRenderTarget?.(null);
        }
        viewer.renderer.autoClear = prevAutoClear;
        viewer.scene.background = prevBg;
        if (xrOverride.isAR) {
          viewer.renderer.setClearColor?.(
            viewer.tmpColor.setRGB(
              viewer._clearColor[0],
              viewer._clearColor[1],
              viewer._clearColor[2],
            ),
            viewer._clearColor[3],
          );
        }
        if (!target) viewer.renderer.setScissorTest?.(false);
      },
    };
  },
};

export function installXRViewHost(): void {
  const reg = getSharedRegistry();
  if (!reg.xrViewHost) {
    reg.xrViewHost = xrViewHostImpl;
  }
}

// ---- 3. Desktop Side-by-Side Stereo Host ----

const stereoViewHostImpl: StereoViewHost = {
  mapPickX(viewer, canvasX, fullW) {
    if (!viewer.stereoSBS || viewer.xrSessionActive || fullW < 2) return canvasX;
    const halfW = Math.floor(fullW * 0.5);
    const inRight = canvasX >= halfW;
    const localX = inRight ? canvasX - halfW : canvasX;
    const eyeW = inRight ? fullW - halfW : halfW;
    return fullW * 0.25 + (localX / Math.max(1, eyeW)) * (fullW * 0.5);
  },

  renderStereo(viewer) {
    const fullW = Math.max(2, viewer.canvas?.width || 2);
    const fullH = Math.max(1, viewer.canvas?.height || 1);
    const halfW = Math.max(1, Math.floor(fullW * 0.5));
    const rightW = Math.max(1, fullW - halfW);
    const radius = viewer.bounds?.radius ?? 1;
    const farPlane =
      (viewer.backdropMeshes?.length ?? 0) > 0
        ? Math.max(radius * 20, 120)
        : Math.max(radius * 20, 10);
    const c = viewer.followTarget ?? viewer.customTarget ?? viewer.bounds?.center ?? [0, 0, 0];
    const theta = viewer.currTheta ?? 0;
    const phi = viewer.currPhi ?? DEFAULT_PHI;
    const dist = viewer.currDistance ?? 2.5;
    const sinPhi = dist * Math.sin(phi);
    const baseEyeX = c[0] + sinPhi * Math.sin(theta);
    const baseEyeY = c[1] + dist * Math.cos(phi);
    const baseEyeZ = c[2] + sinPhi * Math.cos(theta);
    const rightVecX = Math.cos(theta);
    const rightVecZ = -Math.sin(theta);
    const halfIpd = 0.032;
    const fovRad =
      typeof viewer.fovDeg === 'number'
        ? (viewer.fovDeg * Math.PI) / 180
        : (viewer.fov ?? Math.PI / 4);
    for (const s of [-1, 1] as const) {
      const eyeProj = mat4Create();
      const eyeView = mat4Create();
      const eyeW = s < 0 ? halfW : rightW;
      const eyePos: [number, number, number] = [
        baseEyeX + s * rightVecX * halfIpd,
        baseEyeY,
        baseEyeZ + s * rightVecZ * halfIpd,
      ];
      mat4Perspective(eyeProj, fovRad, eyeW / fullH, 0.1, farPlane);
      mat4LookAt(
        eyeView,
        eyePos,
        [
          c[0] + s * rightVecX * halfIpd * 0.25,
          c[1],
          c[2] + s * rightVecZ * halfIpd * 0.25,
        ],
        [0, 1, 0],
      );
      viewer.render({
        viewMatrix: eyeView,
        projMatrix: eyeProj,
        eyePos,
        viewport: [s < 0 ? 0 : halfW, 0, eyeW, fullH],
        eye: s < 0 ? 'left' : 'right',
        clear: s < 0,
        isAR: false,
      });
    }
    const pr = viewer.renderer?.getPixelRatio?.() || 1;
    viewer.renderer?.setScissorTest?.(false);
    viewer.renderer?.setViewport?.(0, 0, fullW / pr, fullH / pr);
    viewer.gl?.viewport?.(0, 0, fullW, fullH);
    return true;
  },
};

export function installStereoViewHost(): void {
  const reg = getSharedRegistry();
  if (!reg.stereoViewHost) {
    reg.stereoViewHost = stereoViewHostImpl;
  }
}

// ---- 4. Follow Camera Host ----

const followNodeNames = /*#__PURE__*/ new WeakMap<object, string | null>();

function readObjectWorldPos(
  // tslint:disable-next-line:no-any
  m: any,
): [number, number, number] {
  m.updateWorldMatrix?.(true, false);
  const e = m.matrixWorld?.elements;
  return e ? [e[12], e[13], e[14]] : [0, 0, 0];
}

const followHostImpl: FollowCameraHost = {
  follow(viewer, target) {
    if (
      Array.isArray(target) &&
      target.length >= 3 &&
      Number.isFinite(target[0] + target[1] + target[2])
    ) {
      followNodeNames.set(viewer, null);
      viewer.followTarget = [target[0], target[1], target[2]];
      return;
    }
    if (typeof target === 'string' && target.length > 0) {
      followNodeNames.set(viewer, target);
      const m = viewer.meshObjects?.find((obj: {name?: string}) => obj.name === target);
      if (m) {
        viewer.followTarget = readObjectWorldPos(m);
        viewer.updateCameraTransform?.();
      }
      return;
    }
    followNodeNames.set(viewer, null);
    viewer.followTarget = null;
    if (viewer.followActive) {
      viewer.followActive = false;
      viewer.targetPhi = viewer.clampPhi(viewer.initialPhi);
      viewer.targetDistance = viewer.clampDistance(viewer.initialDistance);
    }
  },

  frameFollow(viewer, polarDeg, distanceMeters, thetaDeg) {
    if (
      polarDeg === undefined &&
      distanceMeters === undefined &&
      thetaDeg === undefined
    ) {
      const nodeName = followNodeNames.get(viewer);
      if (!nodeName) return;
      const m = viewer.meshObjects?.find((obj: {name?: string}) => obj.name === nodeName);
      if (!m) return;
      viewer.followTarget = readObjectWorldPos(m);
      viewer.updateCameraTransform?.();
      return;
    }
    viewer.followActive = true;
    viewer.autoRotate = false;
    viewer.turntableRotation = 0;
    viewer.updateTurntableMatrix?.();
    const k = Math.PI / 180;
    if (thetaDeg !== undefined && Number.isFinite(thetaDeg)) {
      viewer.targetTheta = viewer.clampTheta(thetaDeg * k);
    }
    if (polarDeg !== undefined && Number.isFinite(polarDeg)) {
      viewer.targetPhi = viewer.clampPhi(polarDeg * k);
    }
    if (distanceMeters !== undefined && Number.isFinite(distanceMeters)) {
      viewer.targetDistance = Math.max(
        0.01,
        Math.min(viewer.maxDistanceLimit ?? 1e4, distanceMeters),
      );
    }
  },
};

export function installFollowHost(): void {
  const reg = getSharedRegistry();
  if (!reg.followHost) {
    reg.followHost = followHostImpl;
  }
}

/** Installs XR / stereo / synthetic-mesh hosts for `ThreeJsView`. */
export function installViewXRHosts(): void {
  installSyntheticMeshHost();
  installXRViewHost();
  installStereoViewHost();
}

// ---- 5. Script-Driven Incremental Mesh Transforms ----

// tslint:disable-next-line:no-any
export function applyMeshTransforms(viewer: any, transforms: any): void {
  if (!viewer || !transforms) return;
  const entries = Array.isArray(transforms)
    ? transforms
    : Object.entries(transforms).map(([k, v]) => ({
        ...(v as Record<string, unknown>),
        name: k,
      }));
  for (const item of entries) {
    const mesh =
      typeof item.meshIndex === 'number'
        ? (viewer.meshes?.[item.meshIndex]?.object3d ??
          viewer.meshObjects?.[item.meshIndex])
        : viewer.meshObjects?.find((m: {name?: string}) => m.name === item.name);
    if (!mesh) continue;
    if (Array.isArray(item.position) && item.position.length === 3) {
      mesh.position.set(item.position[0], item.position[1], item.position[2]);
    }
    if (Array.isArray(item.rotation) && item.rotation.length === 3) {
      mesh.rotation.set(item.rotation[0], item.rotation[1], item.rotation[2]);
    }
    if (Array.isArray(item.scale) && item.scale.length === 3) {
      mesh.scale.set(item.scale[0], item.scale[1], item.scale[2]);
    }
    if (Array.isArray(item.matrix) && item.matrix.length === 16) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.fromArray(item.matrix);
    }
  }
  viewer.syncWorldMatrices?.();
  viewer.invalidateShadowMap?.();
  viewer.opts?.onAnimationFrame?.();
}

export function installMeshTransformsHost(): void {
  const reg = getSharedRegistry();
  if (!reg.updateMeshTransforms) {
    reg.updateMeshTransforms = applyMeshTransforms;
  }
}
