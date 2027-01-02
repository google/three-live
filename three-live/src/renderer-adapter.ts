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
 * @fileoverview Renderer-agnostic web scene renderer interface and factory
 * registry used by `<three-live>` (`ThreeLiveElement`) and portable plugins.
 *
 * Keeps scene compilation, validation, sandboxing, and portable interaction
 * independent of whether WebGL2 rendering is backed by `ThreeView` or
 * upstream `THREE.WebGLRenderer` (`ThreeJsView`).
 */

import type {
  AnimationClip,
  CameraDetail,
  GLBData,
  HitDetail,
  HostSceneLimits,
  OrbitLimits,
  ToneMappingMode,
  ViewOptions,
} from './glb-utils';
import {getSharedRegistry} from './plugin';

export interface RendererMeshRef {
  name: string;
  nodeIndex: number;
  visible?: boolean;
  /** Optional Three.js Object3D reference when backed by `ThreeJsView`. */
  object3d?: unknown;
  /**
   * Set when the node's mesh has several materials: `object3d` is then the
   * owning group, and these are its `THREE.Mesh` children, in the same order as
   * `primitives`.
   */
  meshParts?: unknown[];
}

/** Returns the `THREE.Mesh` objects that draw a `viewer.meshes` entry. */
// tslint:disable-next-line:no-any Mesh records are heterogeneous.
export function entryMeshes(entry: any): any[] {
  return entry?.meshParts ?? (entry?.object3d ? [entry.object3d] : []);
}

export interface RendererBounds {
  min: [number, number, number];
  max: [number, number, number];
  center: [number, number, number];
  radius: number;
}

/**
 * Common interface satisfied by both `ThreeView` (custom WebGL2) and
 * `ThreeJsView` (upstream `THREE.WebGLRenderer` + `GLTFLoader`).
 */
export interface WebSceneRenderer {
  readonly backendName?: string;
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  opts: ViewOptions;
  // tslint:disable-next-line:no-any
  gltf: any;
  // tslint:disable-next-line:no-any
  meshes: any[];
  bounds: RendererBounds;
  animations: AnimationClip[];
  worldMatrices: Float32Array[];
  initialNodeTransforms: Array<{
    translation: [number, number, number];
    rotation: [number, number, number, number];
    scale: [number, number, number];
  }>;
  cutawayEnabled: boolean;
  turntableRotation: number;

  loadGLB(data: ArrayBuffer | Uint8Array, limits?: HostSceneLimits): Promise<void> | void;
  loadGLBData(glbData: GLBData, limits?: HostSceneLimits): Promise<void> | void;
  clearScene(): void;
  resize(): void;
  render(): void;
  requestRender?(): void;
  stepFrame(dtSec?: number): void;
  start?(): void;
  stop?(): void;
  destroy(): void;
  dispose(): void;
  whenTexturesReady(): Promise<void>;

  // Camera & orbit
  setCamera(
    thetaDeg?: number,
    phiDeg?: number,
    distance?: number,
    zoom?: number,
  ): void;
  setInitialCamera(
    thetaDeg?: number,
    phiDeg?: number,
    distance?: number,
    zoom?: number,
  ): void;
  getCameraOrbit(): {
    theta: number;
    phi: number;
    radius: number;
    toString(): string;
  };
  getCameraTarget(): {
    x: number;
    y: number;
    z: number;
    toString(): string;
  };
  setTarget(
    x: number | [number, number, number] | null,
    y?: number,
    z?: number,
  ): void;
  clearTarget(): void;
  fitCameraToBounds(fill?: number): void;
  computeFitDistance(fill?: number): number;
  pan?(dx: number, dy: number): void;
  nudgeCamera?(dThetaDeg: number, dPhiDeg: number, distanceScale?: number): void;
  resetCamera(): void;
  jumpCameraToGoal(opts?: {render?: boolean}): void;
  setFieldOfView(fovDeg: number): void;
  getFieldOfView(): number;
  setCameraFitFill(fill: number | null): void;
  getCameraFitFill(): number | null;
  setOrbitLimits(limits: OrbitLimits): void;
  getOrbitLimits(): OrbitLimits;
  setAutoRotate(enabled: boolean): void;
  getAutoRotate(): boolean;
  setAutoRotateSpeed(radPerSec: number): void;
  setAutoRotateDelay(ms: number): void;
  setInteractive(interactive: boolean): void;
  projectPointToScreen(
    worldPos: [number, number, number],
  ): {x: number; y: number; visible: boolean} | null;

  // Picking & selection
  raycastFromScreenPoint(clientX: number, clientY: number): HitDetail | null;
  setSelectedMeshes(meshNames: readonly string[]): void;
  getSelectedMeshes(): string[];

  // Animations, variants & transforms
  getAvailableAnimations(): string[];
  playAnimation(
    name?: string,
    options?: {
      repetitions?: number;
      pingpong?: boolean;
      speed?: number;
      clamp?: boolean;
      duration?: number;
      easing?: 'linear' | 'easeInOut' | 'easeOut' | 'easeIn';
    },
  ): void;
  pauseAnimation(): void;
  setAnimationName(name: string | null): void;
  setAutoplay(enabled: boolean): void;
  evaluateAnimation(timeSec: number): void;
  getAvailableVariants(): string[];
  getVariantName(): string | null;
  selectVariant(name: string | null): boolean | void;
  getModelMaterials(): Array<{
    name: string;
    index: number;
    baseColorFactor?: number[];
    metallicFactor?: number;
    roughnessFactor?: number;
  }>;
  // tslint:disable-next-line:no-any
  getModel?(): any;
  // tslint:disable-next-line:no-any
  updateMeshTransforms?(transforms: any): void;

  // Appearance & lighting
  setExposure(exposure: number | 'auto'): void;
  getExposure(): number;
  setAdaptiveExposureConfig?(config: {
    min?: number;
    max?: number;
    speed?: number;
  }): void;
  isAdaptiveExposureEnabled?(): boolean;
  setTimeOfDay?(value: string | number | null): void;
  getTimeOfDay?(): number | null;
  setMood?(value: string | number | Record<string, unknown> | null): void;
  getMood?(): string | null;
  getAvailableMoods?(): string[];
  setSunAzimuth?(deg: number): void;
  getSunAzimuth?(): number;
  setDaylightLamps?(mode: 'auto' | 'all-punctual' | 'on' | 'off'): void;
  getDaylightLamps?(): 'auto' | 'all-punctual' | 'on' | 'off';
  setSkyConfig?(patch: Record<string, unknown>): void;
  setFog?(value: string | Record<string, unknown> | null): void;
  // tslint:disable-next-line:no-any
  getFog?(): any | null;
  setToneMapping(mode: ToneMappingMode | string): void;
  getToneMapping(): ToneMappingMode;
  setShadow(intensity: number, softness?: number): void;
  getShadowIntensity(): number;
  getShadowSoftness(): number;
  setMaxLocalShadowLights?(maxCount: number | null): void;
  getMaxLocalShadowLights?(): number;
  setQualityPreset?(preset: import('./adaptive-quality').QualityPreset | string | null | undefined): void;
  getQualityPreset?(): import('./adaptive-quality').QualityPreset;
  getQualityPresetConfig?(): import('./adaptive-quality').QualityPresetConfig;
  setMaxActiveLocalLights?(cap: number | null | undefined): void;
  getMaxActiveLocalLights?(): number | null;
  setEnvironmentImage(
    src: string | HTMLImageElement | ImageBitmap | null,
  ): Promise<void> | void;
  clearEnvironmentCache?(): void;
  setSkyboxImage(
    src: string | HTMLImageElement | ImageBitmap | null,
  ): Promise<void>;
  setClearColor(rgba: [number, number, number, number]): void;
  setMaxDpr(maxDpr: number | null): void;
  setTextureAnisotropy?(anisotropy: number | null): void;
  resetTurntableRotation(): void;
}

export type WebRendererFactory = (
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  opts: ViewOptions,
) => WebSceneRenderer;

function getRendererFactoriesMap(): Map<string, WebRendererFactory> {
  const reg = getSharedRegistry();
  if (!reg.rendererFactories) {
    reg.rendererFactories = new Map<string, WebRendererFactory>();
  }
  return reg.rendererFactories as Map<string, WebRendererFactory>;
}

/** Registers a named web renderer backend (e.g. `'threejs'`, `'webgpu'`). */
export function registerWebRendererFactory(
  name: string,
  factory: WebRendererFactory,
): void {
  getRendererFactoriesMap().set(name.trim().toLowerCase(), factory);
}

/** Looks up a registered web renderer backend by name. */
export function getWebRendererFactory(
  name: string,
): WebRendererFactory | undefined {
  return getRendererFactoriesMap().get(name.trim().toLowerCase());
}

/** Clears registered renderer factories (test helper). */
export function clearWebRendererFactories(): void {
  getRendererFactoriesMap().clear();
}

export type {CameraDetail, GLBData, HitDetail, HostSceneLimits, OrbitLimits, ToneMappingMode, ViewOptions};
