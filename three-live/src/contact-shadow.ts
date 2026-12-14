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
 * @fileoverview Baked ultra-soft studio contact shadow catcher for `ThreeJsView`.
 *
 * Implements `<model-viewer>`-style `shadow-intensity` and `shadow-softness`
 * grounding shadows:
 * - Renders `modelRoot` from below into a 256x256 `WebGLRenderTarget` with an
 *   orthographic height-attenuated depth shader (so contact points touching the
 *   floor cast crisp dark shadows while raised parts fall off smoothly).
 * - Applies a 2-pass separable Gaussian blur scaled by `shadowSoftness`.
 * - Renders the shadow catcher plane in an isolated `THREE.Scene` (with
 *   `depthTest: true`, `depthWrite: false`, `FrontSide`) so `viewer.scene`
 *   stays 100% pure for `three-gpu-pathtracer`, raycasting, and bounds.
 * - Zero per-frame bake cost on static models (even during turntable
 *   `auto-rotate`, since the catcher inherits `modelRoot.matrixWorld`).
 */

import type * as THREE from 'three';
import {
  ClampToEdgeWrapping as _T_ClampToEdgeWrapping,
  Color as _T_Color,
  DoubleSide as _T_DoubleSide,
  FrontSide as _T_FrontSide,
  Group as _T_Group,
  LinearFilter as _T_LinearFilter,
  Matrix4 as _T_Matrix4,
  Mesh as _T_Mesh,
  NoBlending as _T_NoBlending,
  NoColorSpace as _T_NoColorSpace,
  OrthographicCamera as _T_OrthographicCamera,
  PlaneGeometry as _T_PlaneGeometry,
  Scene as _T_Scene,
  ShaderMaterial as _T_ShaderMaterial,
  Vector2 as _T_Vector2,
  Vector3 as _T_Vector3,
  Vector4 as _T_Vector4,
  WebGLRenderTarget as _T_WebGLRenderTarget,
} from 'three';
const THREE = {
  ClampToEdgeWrapping: _T_ClampToEdgeWrapping,
  Color: _T_Color,
  DoubleSide: _T_DoubleSide,
  FrontSide: _T_FrontSide,
  Group: _T_Group,
  LinearFilter: _T_LinearFilter,
  Matrix4: _T_Matrix4,
  Mesh: _T_Mesh,
  NoBlending: _T_NoBlending,
  NoColorSpace: _T_NoColorSpace,
  OrthographicCamera: _T_OrthographicCamera,
  PlaneGeometry: _T_PlaneGeometry,
  Scene: _T_Scene,
  ShaderMaterial: _T_ShaderMaterial,
  Vector2: _T_Vector2,
  Vector3: _T_Vector3,
  Vector4: _T_Vector4,
  WebGLRenderTarget: _T_WebGLRenderTarget,
};

import {
  getSharedRegistry,
  type WebGPUContactShadowMaterials,
  type WebGPUNodeShaderProvider,
} from './plugin';

const SHADOW_RT_SIZE = 256;

const VS_DEPTH = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
void main() {
  vec3 transformed = position;
  #include <skinbase_vertex>
  #include <skinning_vertex>
  #ifdef USE_INSTANCING
    vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(transformed, 1.0);
  #else
    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
  #endif
  gl_Position = projectionMatrix * mvPosition;
}
`;

const FS_DEPTH = /* glsl */ `
precision highp float;
void main() {
  // gl_FragCoord.z is 0 at the floor (near) and 1 at the top of the model (far).
  float contact = clamp(1.0 - gl_FragCoord.z, 0.0, 1.0);
  float alpha = pow(contact, 1.35);
  gl_FragColor = vec4(0.0, 0.0, 0.0, alpha);
}
`;

const VS_QUAD = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FS_BLUR = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDir;
void main() {
  // 9-tap separable Gaussian kernel
  vec4 sum = texture2D(uTex, vUv) * 0.2270270270;
  sum += texture2D(uTex, vUv + uDir * 1.3846153846) * 0.3162162162;
  sum += texture2D(uTex, vUv - uDir * 1.3846153846) * 0.3162162162;
  sum += texture2D(uTex, vUv + uDir * 3.2307692308) * 0.0702702703;
  sum += texture2D(uTex, vUv - uDir * 3.2307692308) * 0.0702702703;
  gl_FragColor = sum;
}
`;

const VS_CATCHER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FS_CATCHER = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uShadowTex;
uniform float uOpacity;
void main() {
  // Flip V to match bottom-up orthographic projection (+Z -> +V_cam vs -Z -> +V_plane).
  vec2 sampleUv = vec2(vUv.x, 1.0 - vUv.y);
  float a = texture2D(uShadowTex, sampleUv).a;
  // Smooth radial edge fade so blurred shadows never clip sharply at plane bounds.
  vec2 edge = abs(vUv - 0.5);
  float fade = 1.0 - smoothstep(0.36, 0.495, max(edge.x, edge.y));
  float outAlpha = clamp(a * fade * uOpacity, 0.0, 0.92);
  if (outAlpha < 0.002) discard;
  gl_FragColor = vec4(0.0, 0.0, 0.0, outAlpha);
}
`;

export interface ContactShadowBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly center: readonly [number, number, number];
  readonly radius: number;
}

/**
 * Pure helper computing the orthographic shadow plane footprint, depth span,
 * and opacity from model bounds and `<three-live shadow-intensity / shadow-softness>`.
 */
export function computeContactShadowLayout(
  bounds: ContactShadowBounds,
  intensity: number,
  softness: number,
): {
  centerX: number;
  floorY: number;
  centerZ: number;
  halfWidth: number;
  halfDepth: number;
  cameraHeight: number;
  opacity: number;
  blurRadiusPx: number;
} {
  const spanX = Math.max(0.05, bounds.max[0] - bounds.min[0]);
  const spanY = Math.max(0.05, bounds.max[1] - bounds.min[1]);
  const spanZ = Math.max(0.05, bounds.max[2] - bounds.min[2]);
  const clampedSoftness = Math.max(0, Math.min(1, Number.isFinite(softness) ? softness : 0.5));
  const clampedIntensity = Math.max(0, Math.min(2, Number.isFinite(intensity) ? intensity : 0));
  // Expand footprint generously so soft blurred shadows never clip at edges.
  const pad = Math.max(bounds.radius * (0.45 + clampedSoftness * 0.45), 0.15);
  const halfWidth = spanX * 0.5 + pad;
  const halfDepth = spanZ * 0.5 + pad;
  const cameraHeight = Math.max(0.25, spanY * 1.15);
  const opacity = Math.min(0.9, clampedIntensity * 0.52);
  const blurRadiusPx = 0.35 + clampedSoftness * 2.65;
  return {
    centerX: (bounds.min[0] + bounds.max[0]) * 0.5,
    floorY: bounds.min[1] - Math.max(0.001, bounds.radius * 0.002),
    centerZ: (bounds.min[2] + bounds.max[2]) * 0.5,
    halfWidth,
    halfDepth,
    cameraHeight,
    opacity,
    blurRadiusPx,
  };
}

/**
 * Manages a lazy-allocated, baked studio contact shadow catcher for `ThreeJsView`.
 */
export class StudioContactShadow {
  private intensity = 0;
  private softness = 0.5;
  private dirty = true;
  private bakeCount = 0;
  private lastBakeMs = 0;

  private readonly shadowScene = new THREE.Scene();
  private readonly shadowAnchor = new THREE.Group();
  private readonly shadowCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 2);

  private rtA: THREE.WebGLRenderTarget | null = null;
  private rtB: THREE.WebGLRenderTarget | null = null;
  private depthMat: THREE.Material | null = null;
  private blurMat: THREE.ShaderMaterial | null = null;
  private blurScene: THREE.Scene | null = null;
  private blurCamera: THREE.OrthographicCamera | null = null;
  private blurGeo: THREE.PlaneGeometry | null = null;
  private blurMesh: THREE.Mesh | null = null;

  private catcherGeo: THREE.PlaneGeometry | null = null;
  private catcherMat: THREE.Material | null = null;
  private catcherMesh: THREE.Mesh | null = null;
  private webgpuMats: WebGPUContactShadowMaterials | null = null;
  private allocatedForWebGPU = false;

  constructor() {
    this.shadowAnchor.matrixAutoUpdate = false;
    this.shadowScene.add(this.shadowAnchor);
  }

  /** Number of GPU shadow bakes performed so far (0 when disabled/idle). */
  public get totalBakeCount(): number {
    return this.bakeCount;
  }

  public get isEnabled(): boolean {
    return this.intensity > 0;
  }

  public setParams(intensity: number, softness?: number): void {
    const nextI = Math.max(0, Math.min(2, Number.isFinite(intensity) ? intensity : 0));
    const nextS =
      softness !== undefined
        ? Math.max(0, Math.min(1, Number.isFinite(softness) ? softness : 0.5))
        : this.softness;
    const softnessChanged = Math.abs(nextS - this.softness) > 1e-4;
    const enabledChanged = (nextI > 0) !== (this.intensity > 0);
    this.intensity = nextI;
    this.softness = nextS;
    if (this.webgpuMats) {
      this.webgpuMats.setCatcherOpacity(Math.min(0.9, this.intensity * 0.52));
    } else if (this.catcherMat && (this.catcherMat as THREE.ShaderMaterial).uniforms) {
      (this.catcherMat as THREE.ShaderMaterial).uniforms['uOpacity'].value = Math.min(0.9, this.intensity * 0.52);
    }
    if (softnessChanged || enabledChanged) {
      this.dirty = true;
    }
  }

  /** Marks the baked shadow texture stale so the next rendered frame rebakes it. */
  public invalidate(): void {
    this.dirty = true;
  }

  /**
   * Re-bakes the contact shadow texture if dirty, then renders the shadow
   * catcher plane into the currently bound framebuffer/viewport.
   */
  public render(
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    rootScene: THREE.Scene,
    modelRoot: THREE.Object3D,
    bounds: ContactShadowBounds,
    hasMeshes: boolean,
    isAR: boolean,
    isAnimating = false,
  ): boolean {
    if (this.intensity <= 0 || isAR || !hasMeshes) {
      return false;
    }

    const layout = computeContactShadowLayout(bounds, this.intensity, this.softness);

    if (
      typeof renderer.setRenderTarget !== 'function' ||
      typeof renderer.getRenderTarget !== 'function'
    ) {
      return false;
    }

    const isWebGPU = Boolean(
      (renderer as {isWebGPURenderer?: boolean}).isWebGPURenderer,
    );
    const webgpuProvider: WebGPUNodeShaderProvider | undefined = isWebGPU
      ? getSharedRegistry().webgpuNodeShaderProvider
      : undefined;
    if (isWebGPU && !webgpuProvider) {
      return false;
    }

    if (this.rtA && this.allocatedForWebGPU !== isWebGPU) {
      this.dispose();
    }

    this.ensureResources(webgpuProvider);
    if (
      !this.rtA ||
      !this.rtB ||
      !this.depthMat ||
      (!this.blurMat && !this.webgpuMats) ||
      !this.blurScene ||
      !this.blurCamera ||
      !this.catcherMesh ||
      !this.catcherMat
    ) {
      return false;
    }

    // Position the shadow catcher in modelRoot local space so turntable rotation
    // moves the shadow for free with zero rebakes.
    this.shadowAnchor.matrix.copy(modelRoot.matrixWorld);
    this.shadowAnchor.matrixWorldNeedsUpdate = true;
    this.catcherMesh.position.set(layout.centerX, layout.floorY, layout.centerZ);
    this.catcherMesh.scale.set(layout.halfWidth * 2, layout.halfDepth * 2, 1);
    this.shadowAnchor.updateMatrixWorld(true);
    if (this.webgpuMats) {
      this.webgpuMats.setCatcherOpacity(layout.opacity);
    } else {
      (this.catcherMat as THREE.ShaderMaterial).uniforms['uOpacity'].value = layout.opacity;
    }

    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const shouldBake =
      this.dirty && (!isAnimating || this.bakeCount === 0 || nowMs - this.lastBakeMs >= 50);

    if (shouldBake) {
      this.bake(renderer, rootScene, modelRoot, layout);
      this.dirty = false;
      this.bakeCount++;
      this.lastBakeMs = nowMs;
    }

    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      renderer.render(this.shadowScene, camera);
    } finally {
      renderer.autoClear = prevAutoClear;
    }
    return true;
  }

  public dispose(): void {
    this.rtA?.dispose();
    this.rtA = null;
    this.rtB?.dispose();
    this.rtB = null;
    if (this.webgpuMats) {
      this.webgpuMats.dispose();
      this.webgpuMats = null;
      this.depthMat = null;
      this.catcherMat = null;
    } else {
      this.depthMat?.dispose();
      this.depthMat = null;
      this.blurMat?.dispose();
      this.blurMat = null;
      this.catcherMat?.dispose();
      this.catcherMat = null;
    }
    this.blurGeo?.dispose();
    this.blurGeo = null;
    this.blurMesh = null;
    this.blurScene = null;
    this.blurCamera = null;
    if (this.catcherMesh) {
      this.shadowAnchor.remove(this.catcherMesh);
      this.catcherMesh = null;
    }
    this.catcherGeo?.dispose();
    this.catcherGeo = null;
    this.allocatedForWebGPU = false;
    this.dirty = true;
  }

  private ensureResources(webgpuProvider?: WebGPUNodeShaderProvider): void {
    if (this.rtA) return;
    this.allocatedForWebGPU = Boolean(webgpuProvider);

    const rtOpts: THREE.RenderTargetOptions = {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: true,
      stencilBuffer: false,
    };
    this.rtA = new THREE.WebGLRenderTarget(SHADOW_RT_SIZE, SHADOW_RT_SIZE, rtOpts);
    this.rtA.texture.colorSpace = THREE.NoColorSpace;
    this.rtB = new THREE.WebGLRenderTarget(SHADOW_RT_SIZE, SHADOW_RT_SIZE, {
      ...rtOpts,
      depthBuffer: false,
    });
    this.rtB.texture.colorSpace = THREE.NoColorSpace;

    this.blurScene = new THREE.Scene();
    this.blurCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.blurGeo = new THREE.PlaneGeometry(2, 2);
    this.catcherGeo = new THREE.PlaneGeometry(1, 1);

    if (webgpuProvider) {
      const mats = webgpuProvider.createContactShadowMaterials(
        this.rtA.texture,
        this.rtB.texture,
        Math.min(0.9, this.intensity * 0.52),
      );
      this.webgpuMats = mats;
      this.depthMat = mats.depthMat as THREE.Material;
      this.catcherMat = mats.catcherMat as THREE.Material;
      this.blurMesh = new THREE.Mesh(
        this.blurGeo,
        mats.blurMatsH[0] as THREE.Material,
      );
    } else {
      this.depthMat = new THREE.ShaderMaterial({
        vertexShader: VS_DEPTH,
        fragmentShader: FS_DEPTH,
        side: THREE.DoubleSide,
        depthTest: true,
        depthWrite: true,
      });

      this.blurMat = new THREE.ShaderMaterial({
        vertexShader: VS_QUAD,
        fragmentShader: FS_BLUR,
        uniforms: {
          uTex: {value: null},
          uDir: {value: new THREE.Vector2(1 / SHADOW_RT_SIZE, 0)},
        },
        depthTest: false,
        depthWrite: false,
        blending: THREE.NoBlending,
      });
      this.blurMesh = new THREE.Mesh(this.blurGeo, this.blurMat);

      this.catcherMat = new THREE.ShaderMaterial({
        vertexShader: VS_CATCHER,
        fragmentShader: FS_CATCHER,
        uniforms: {
          uShadowTex: {value: this.rtA.texture},
          uOpacity: {value: Math.min(0.9, this.intensity * 0.52)},
        },
        transparent: true,
        depthTest: true,
        depthWrite: false,
        side: THREE.FrontSide,
      });
    }

    this.blurMesh.frustumCulled = false;
    this.blurScene.add(this.blurMesh);

    this.catcherMesh = new THREE.Mesh(this.catcherGeo, this.catcherMat);
    this.catcherMesh.rotation.x = -Math.PI / 2;
    this.catcherMesh.frustumCulled = false;
    this.shadowAnchor.add(this.catcherMesh);
  }

  private bake(
    renderer: THREE.WebGLRenderer,
    rootScene: THREE.Scene,
    modelRoot: THREE.Object3D,
    layout: ReturnType<typeof computeContactShadowLayout>,
  ): void {
    if (
      !this.rtA ||
      !this.rtB ||
      !this.depthMat ||
      (!this.blurMat && !this.webgpuMats) ||
      !this.blurMesh ||
      !this.blurScene ||
      !this.blurCamera
    ) {
      return;
    }

    // Configure orthographic camera in modelRoot's world frame looking straight UP (+Y)
    this.shadowCamera.left = -layout.halfWidth;
    this.shadowCamera.right = layout.halfWidth;
    this.shadowCamera.top = layout.halfDepth;
    this.shadowCamera.bottom = -layout.halfDepth;
    this.shadowCamera.near = 0.001;
    this.shadowCamera.far = layout.cameraHeight;
    this.shadowCamera.updateProjectionMatrix();

    // Build camera transform in modelRoot local space, then transform by modelRoot.matrixWorld
    const localCamPos = new THREE.Vector3(layout.centerX, layout.floorY, layout.centerZ);
    const localCamTarget = new THREE.Vector3(
      layout.centerX,
      layout.floorY + layout.cameraHeight,
      layout.centerZ,
    );
    const localCamUp = new THREE.Vector3(0, 0, 1);
    const localMat = new THREE.Matrix4().lookAt(localCamPos, localCamTarget, localCamUp);
    localMat.setPosition(localCamPos);
    this.shadowCamera.matrixAutoUpdate = false;
    this.shadowCamera.matrix.multiplyMatrices(modelRoot.matrixWorld, localMat);
    this.shadowCamera.matrixWorld.copy(this.shadowCamera.matrix);
    this.shadowCamera.matrixWorldNeedsUpdate = false;
    this.shadowCamera.matrixWorldInverse.copy(this.shadowCamera.matrixWorld).invert();

    // Temporarily hide non-modelRoot siblings and `boundsIgnore` children (e.g.
    // `<extra-model background>`) during depth bake.
    const hiddenSiblings: Array<{obj: THREE.Object3D; prev: boolean}> = [];
    for (const child of rootScene.children) {
      if (child !== modelRoot && child.visible) {
        hiddenSiblings.push({obj: child, prev: child.visible});
        child.visible = false;
      }
    }
    for (const child of modelRoot.children) {
      // tslint:disable-next-line:no-any
      const ud = child.userData as any;
      if (child.visible && (ud?.boundsIgnore === true || ud?.xr?.boundsIgnore === true)) {
        hiddenSiblings.push({obj: child, prev: child.visible});
        child.visible = false;
      }
    }

    const prevOverride = rootScene.overrideMaterial;
    const prevBg = rootScene.background;
    const prevTarget = renderer.getRenderTarget?.() ?? null;
    const prevViewport = new THREE.Vector4();
    renderer.getViewport?.(prevViewport);
    const prevScissor = new THREE.Vector4();
    renderer.getScissor?.(prevScissor);
    const prevScissorTest = renderer.getScissorTest?.() ?? false;
    const prevClearColor = new THREE.Color();
    renderer.getClearColor?.(prevClearColor);
    const prevClearAlpha = renderer.getClearAlpha?.() ?? 0;
    const prevAutoClear = renderer.autoClear;
    const prevShadowEnabled = renderer.shadowMap.enabled;

    try {
      rootScene.overrideMaterial = this.depthMat;
      rootScene.background = null;
      renderer.shadowMap.enabled = false;
      renderer.setScissorTest?.(false);
      renderer.setClearColor?.(0x000000, 0);
      renderer.autoClear = true;

      // 1. Depth capture into rtA
      renderer.setRenderTarget(this.rtA);
      renderer.clear?.();
      renderer.render(rootScene, this.shadowCamera);

      // 2. Two separable Gaussian blur passes (softness scales sample radius)
      rootScene.overrideMaterial = prevOverride;
      const step = layout.blurRadiusPx / SHADOW_RT_SIZE;
      const passes = this.softness > 0.35 ? 2 : 1;
      for (let p = 0; p < passes; p++) {
        const s = step * (p === 0 ? 1.0 : 0.65);
        if (this.webgpuMats) {
          this.webgpuMats.setBlurStep(p, s);
          // Horizontal: rtA -> rtB
          this.blurMesh.material = this.webgpuMats.blurMatsH[p] as THREE.Material;
          renderer.setRenderTarget(this.rtB);
          renderer.render(this.blurScene, this.blurCamera);

          // Vertical: rtB -> rtA
          this.blurMesh.material = this.webgpuMats.blurMatsV[p] as THREE.Material;
          renderer.setRenderTarget(this.rtA);
          renderer.render(this.blurScene, this.blurCamera);
        } else if (this.blurMat) {
          // Horizontal: rtA -> rtB
          this.blurMat.uniforms['uTex'].value = this.rtA.texture;
          (this.blurMat.uniforms['uDir'].value as THREE.Vector2).set(s, 0);
          renderer.setRenderTarget(this.rtB);
          renderer.render(this.blurScene, this.blurCamera);

          // Vertical: rtB -> rtA
          this.blurMat.uniforms['uTex'].value = this.rtB.texture;
          (this.blurMat.uniforms['uDir'].value as THREE.Vector2).set(0, s);
          renderer.setRenderTarget(this.rtA);
          renderer.render(this.blurScene, this.blurCamera);
        }
      }
    } finally {
      rootScene.overrideMaterial = prevOverride;
      rootScene.background = prevBg;
      for (const h of hiddenSiblings) {
        h.obj.visible = h.prev;
      }
      renderer.shadowMap.enabled = prevShadowEnabled;
      renderer.setClearColor?.(prevClearColor, prevClearAlpha);
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(prevTarget);
      if (typeof renderer.setViewport === 'function' && prevViewport.z > 0 && prevViewport.w > 0) {
        renderer.setViewport(prevViewport);
      }
      if (typeof renderer.setScissor === 'function' && prevScissorTest) {
        renderer.setScissor(prevScissor);
      }
      renderer.setScissorTest?.(prevScissorTest);
    }
  }
}
